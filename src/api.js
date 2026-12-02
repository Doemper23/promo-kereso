// Szabványos Request → Response kezelő. Ugyanez fut a Node-szerverben és a Cloudflare Pages Functionben.
//
//   GET /api/plan?site=…   webes keresés + az átnézendő oldalak listája, mindegyikhez aláírással
//   GET /api/fetch?url=…&exp=…&sig=…   egy aláírt oldal továbbítása (méret- és időkorláttal)
//   GET /api/health
//
// A feldolgozás (kódkinyerés, pontozás) a böngészőben fut, így egy kérés CPU-ideje kicsi marad.

import { buildPlan } from './plan.js';
import { defaultProviders } from './search.js';
import { safeFetch } from './net.js';
import { SiteError, normalizeSite } from '../public/lib/site.js';

const MAX_PAGE_BYTES = 1_500_000;
const FETCH_TIMEOUT_MS = 8000;
const SIG_TTL_S = 15 * 60;
const PLAN_CACHE_S = 30 * 60;

const memCache = new Map(); // tartalék gyorsítótár, ha nincs Cache API (Node)
const hitsByIp = new Map();
let fallbackSecret = null;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers },
  });
}

async function hmacKey(env) {
  let secret = env.SIGNING_SECRET;
  if (!secret) {
    // Helyi futtatáshoz: folyamatonként véletlen kulcs. Élesben a SIGNING_SECRET kötelező,
    // különben a különböző Worker-példányok nem fogadják el egymás aláírását.
    fallbackSecret ??= crypto.getRandomValues(new Uint8Array(32));
    secret = fallbackSecret;
  }
  const raw = typeof secret === 'string' ? new TextEncoder().encode(secret) : secret;
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sign(key, url, exp) {
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${url}\n${exp}`)));
}

async function verify(key, url, exp, sig) {
  if (!sig || !/^\d+$/.test(exp || '') || Number(exp) < Date.now() / 1000) return false;
  const expected = await sign(key, url, exp);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

function rateLimited(ip, perMin) {
  const now = Date.now();
  const list = (hitsByIp.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hitsByIp.set(ip, list);
  if (hitsByIp.size > 5000) hitsByIp.clear();
  return list.length > perMin;
}

async function cacheGet(key) {
  const cache = globalThis.caches?.default;
  if (cache) {
    const hit = await cache.match(key);
    return hit ? hit.json() : null;
  }
  const e = memCache.get(key);
  return e && Date.now() - e.at < PLAN_CACHE_S * 1000 ? e.data : null;
}

async function cachePut(key, data, waitUntil) {
  const cache = globalThis.caches?.default;
  if (cache) {
    const p = cache.put(key, json(200, data, { 'cache-control': `public, max-age=${PLAN_CACHE_S}` }));
    waitUntil ? waitUntil(p) : await p;
    return;
  }
  if (memCache.size > 500) memCache.clear();
  memCache.set(key, { at: Date.now(), data });
}

async function handlePlan(request, url, env, ctx) {
  let site;
  try {
    site = normalizeSite(url.searchParams.get('site'));
  } catch (e) {
    return json(400, { error: e.message });
  }
  const opts = {
    includeSite: url.searchParams.get('site_pages') !== '0',
    includeAggregators: url.searchParams.get('aggregators') !== '0',
    includeSearch: url.searchParams.get('web') !== '0',
  };
  const cacheKey = `https://cache.promo-kereso/plan/${site.domain}/${+opts.includeSite}${+opts.includeAggregators}${+opts.includeSearch}`;
  const fresh = url.searchParams.get('fresh') === '1';

  let plan = fresh ? null : await cacheGet(cacheKey);
  const cached = Boolean(plan);
  if (!plan) {
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'helyi';
    if (rateLimited(ip, Number(env.RATE_PER_MIN) || 10)) return json(429, { error: 'Túl sok keresés. Várj egy percet.' });
    plan = await buildPlan(site.domain, {
      ...opts,
      providers: defaultProviders(env),
      maxPages: Number(env.MAX_PAGES) || 18,
    });
    plan.createdAt = new Date().toISOString();
    await cachePut(cacheKey, plan, ctx?.waitUntil?.bind(ctx));
  }

  // Az aláírás mindig friss, a gyorsítótárból jövő tervnél is.
  const key = await hmacKey(env);
  const exp = String(Math.floor(Date.now() / 1000) + SIG_TTL_S);
  const targets = await Promise.all(plan.targets.map(async (t) => ({ ...t, exp, sig: await sign(key, t.url, exp) })));
  return json(200, { ...plan, targets, cached }, { 'cache-control': 'no-store' });
}

async function handleFetch(url, env) {
  const target = url.searchParams.get('url');
  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  if (!target || !(await verify(await hmacKey(env), target, exp, sig))) {
    return json(403, { error: 'Érvénytelen vagy lejárt aláírás. Indítsd újra a keresést.' });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('időtúllépés')), FETCH_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await safeFetch(target, { signal: ctrl.signal, allowPrivate: env.ALLOW_PRIVATE_HOSTS === '1' });
  } catch (e) {
    clearTimeout(timer);
    return json(502, { error: e?.message || String(e) });
  }

  // A törzset bájtszámlálással továbbítjuk, a korlát fölött levágjuk. Ez szinte nem használ CPU-t.
  let sent = 0;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      const room = MAX_PAGE_BYTES - sent;
      if (room <= 0) return controller.terminate();
      controller.enqueue(chunk.length > room ? chunk.subarray(0, room) : chunk);
      sent += Math.min(chunk.length, room);
      if (sent >= MAX_PAGE_BYTES) controller.terminate();
    },
    flush() {
      clearTimeout(timer);
    },
  });
  const body = upstream.res.body ? upstream.res.body.pipeThrough(limiter) : null;

  const charset = /charset=["']?([\w-]+)/i.exec(upstream.contentType)?.[1];
  return new Response(body, {
    status: 200,
    headers: {
      // Szövegként adjuk vissza, hogy az idegen HTML soha ne fusson a mi domainünkön.
      'content-type': `text/plain; charset=${charset || 'utf-8'}`,
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'x-upstream-status': String(upstream.res.status),
      'x-upstream-type': upstream.contentType,
      'x-final-url': upstream.finalUrl,
      'cache-control': 'private, max-age=600',
    },
  });
}

export async function handleApi(request, env = {}, ctx) {
  const url = new URL(request.url);
  if (request.method !== 'GET') return json(405, { error: 'Csak GET' });
  try {
    switch (url.pathname) {
      case '/api/plan':
        return await handlePlan(request, url, env, ctx);
      case '/api/fetch':
        return await handleFetch(url, env);
      case '/api/health':
        return json(200, { ok: true, search: defaultProviders(env).map((p) => p.name) });
      default:
        return json(404, { error: 'Nincs ilyen végpont.' });
    }
  } catch (e) {
    if (e instanceof SiteError) return json(400, { error: e.message });
    console.error(e);
    return json(500, { error: 'Belső hiba.' });
  }
}

// Csak a tesztekhez.
export const _internal = { sign, hmacKey };
