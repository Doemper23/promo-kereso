// A keresés teljes folyamata: források összegyűjtése → letöltés → kinyerés → pontozás.

import { normalizeSite } from './site.js';
import { fetchText } from './net.js';
import { extractFromHtml, extractFromText, detectDiscount, detectExpiry } from './extract.js';
import { defaultProviders } from './search.js';

// Az oldal saját aloldalai, ahol akciós kód szokott lenni.
const SITE_PATHS = ['/', '/akciok', '/kuponok', '/promo', '/sale', '/deals'];

// Kuponoldalak, amelyek URL-je a domainből képezhető. Sok közülük botvédelmet használ,
// ezért ezek a hibák várhatók és nem állítják le a keresést.
const AGGREGATORS = [
  (d) => `https://couponfollow.com/site/${d}`,
  (d) => `https://www.retailmenot.com/view/${d}`,
  (d) => `https://www.dealspotr.com/promo-codes/${d}`,
];

const QUERIES = [
  (s) => `${s.domain} kuponkód`,
  (s) => `${s.brand} kedvezménykód ${new Date().getFullYear()}`,
  (s) => `${s.domain} promo code`,
  (s) => `${s.domain} coupon code`,
];

// Olyan oldalak, ahonnan HTML-letöltéssel nem jön kód (videó, közösségi média).
const SKIP_HOSTS = /(^|\.)(youtube\.com|youtu\.be|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|pinterest\.\w+|linkedin\.com)$/i;

const WEIGHT = { attribute: 4, json: 3, keyword: 3, snippet: 2.5, nearby: 1.5 };
const KIND_BONUS = { site: 2, aggregator: 0.5, search: 0, snippet: 0 };

export async function findCodes(input, opts = {}) {
  const started = Date.now();
  const site = normalizeSite(input);
  const {
    providers = defaultProviders(),
    fetchPage = fetchText,
    deadlineMs = Number(process.env.DEADLINE_MS) || 20000,
    maxPages = Number(process.env.MAX_PAGES) || 18,
    concurrency = 6,
    includeSite = true,
    includeAggregators = true,
    includeSearch = true,
  } = opts;

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('határidő')), deadlineMs);
  const sources = []; // { url, kind, title, status, ok, error, found }
  const warnings = [];
  const hits = []; // { code, evidence, context, kind, url, relevant }

  try {
    // 1) Keresési találatok (és a találati kivonatok, amelyekben gyakran már ott a kód).
    const targets = [];
    if (includeSite) {
      for (const p of SITE_PATHS) targets.push({ url: site.origin + p, kind: 'site' });
    }
    if (includeAggregators) {
      for (const tpl of AGGREGATORS) targets.push({ url: tpl(site.domain), kind: 'aggregator' });
    }

    if (includeSearch) {
      if (!providers.length) warnings.push('Nincs bekapcsolt webkereső.');
      const searchBudget = new AbortController();
      const searchTimer = setTimeout(() => searchBudget.abort(new Error('keresési időkorlát')), Math.min(deadlineMs * 0.4, 7000));
      const jobs = providers.flatMap((p) =>
        QUERIES.map((q) => q(site)).map(async (query) => {
          try {
            return { provider: p.name, query, results: await p.search(query, { signal: searchBudget.signal }) };
          } catch (e) {
            return { provider: p.name, query, results: [], error: e.message };
          }
        }),
      );
      const done = await Promise.all(jobs);
      clearTimeout(searchTimer);

      const perProvider = new Map();
      for (const r of done) {
        const agg = perProvider.get(r.provider) ?? { results: 0, errors: [] };
        agg.results += r.results.length;
        if (r.error) agg.errors.push(r.error);
        perProvider.set(r.provider, agg);

        for (const item of r.results) {
          let host;
          try {
            host = new URL(item.url).hostname;
          } catch {
            continue;
          }
          if (SKIP_HOSTS.test(host) || /\.pdf($|\?)/i.test(item.url)) continue;
          targets.push({ url: item.url, kind: 'search', title: item.title });
          if (item.snippet) {
            const relevant = mentions(item.title + ' ' + item.snippet, site);
            for (const c of extractFromText(item.snippet, site)) {
              hits.push({ ...c, evidence: c.evidence === 'nearby' ? 'nearby' : 'snippet', kind: 'snippet', url: item.url, relevant });
            }
          }
        }
      }
      for (const [name, a] of perProvider) {
        if (!a.results) {
          warnings.push(
            `${name}: nem adott találatot${a.errors.length ? ` (${[...new Set(a.errors)].join('; ')})` : ''}.` +
              (name === 'duckduckgo' ? ' A kulcs nélküli keresést gyakran blokkolják; Brave API-kulccsal megbízhatóbb.' : ''),
          );
        }
      }
    }

    // 2) Letöltés: duplikátumok kiszűrése, hosztonként legfeljebb 2 oldal (a saját oldalnál több).
    const seen = new Set();
    const perHost = new Map();
    const queue = [];
    for (const t of targets) {
      const key = t.url.replace(/#.*$/, '').replace(/\/$/, '');
      if (seen.has(key)) continue;
      seen.add(key);
      const host = new URL(t.url).hostname;
      const n = perHost.get(host) ?? 0;
      if (t.kind !== 'site' && n >= 2) continue;
      perHost.set(host, n + 1);
      queue.push(t);
    }
    const toFetch = queue.slice(0, maxPages + (includeSite ? SITE_PATHS.length : 0));

    await mapLimit(toFetch, concurrency, async (t) => {
      const src = { url: t.url, kind: t.kind, title: t.title ?? null, ok: false, found: 0 };
      sources.push(src);
      if (deadline.signal.aborted) {
        src.error = 'kimaradt (időkorlát)';
        return;
      }
      try {
        const res = await fetchPage(t.url, { signal: deadline.signal });
        src.status = res.status;
        if (res.status >= 400) {
          src.error = `HTTP ${res.status}`;
          return;
        }
        const { candidates, text } = extractFromHtml(res.body, site);
        src.ok = true;
        src.title ??= /<title[^>]*>([^<]{0,140})/i.exec(res.body)?.[1]?.trim() ?? null;
        // Idegen oldalon csak akkor számítanak a kódok, ha az oldal említi a boltot.
        const relevant = t.kind === 'site' || mentions(text.slice(0, 200_000), site);
        if (!relevant) src.note = 'nem említi az oldalt';
        for (const c of candidates) hits.push({ ...c, kind: t.kind, url: res.url, relevant });
        src.found = candidates.length;
      } catch (e) {
        src.error = e?.message || String(e);
      }
    });
  } finally {
    clearTimeout(timer);
  }

  return {
    site,
    results: score(hits, site),
    sources,
    warnings,
    tookMs: Date.now() - started,
  };
}

function mentions(text, site) {
  const t = text.toLowerCase();
  return t.includes(site.domain) || t.includes(site.brand.toLowerCase());
}

export function score(hits, site) {
  const byCode = new Map();
  for (const h of hits) {
    if (!h.relevant) continue;
    const key = h.code.toUpperCase();
    const e = byCode.get(key) ?? { variants: new Map(), perSource: new Map(), contexts: [], kinds: new Set() };
    e.variants.set(h.code, (e.variants.get(h.code) ?? 0) + 1);
    const ctxHasBrand = mentions(h.context, site);
    const w = WEIGHT[h.evidence] + KIND_BONUS[h.kind] + (ctxHasBrand ? 1 : 0);
    e.perSource.set(h.url, Math.max(e.perSource.get(h.url) ?? 0, w));
    e.kinds.add(h.kind);
    if (e.contexts.length < 3 && !e.contexts.some((c) => c.text === h.context)) {
      e.contexts.push({ text: h.context, url: h.url });
    }
    byCode.set(key, e);
  }

  const results = [];
  for (const [, e] of byCode) {
    const weights = [...e.perSource.values()].sort((a, b) => b - a);
    // A legerősebb forrás teljes súllyal, a további független források csökkenő súllyal.
    let s = weights.reduce((acc, w, i) => acc + w * (i === 0 ? 1 : 0.6 / i), 0);
    // Csak a kód közvetlen környezete számít, hogy a szomszédos kódok adatai ne keveredjenek.
    const allCtx = e.contexts.map((c) => localWindow(c.text, code0(e))).join(' ');
    const discount = detectDiscount(allCtx);
    const expiry = detectExpiry(allCtx);
    if (discount) s += 1;
    if (expiry && expiry < new Date().toISOString().slice(0, 10)) s -= 2;
    const code = code0(e);
    results.push({
      code,
      score: Math.round(s * 10) / 10,
      confidence: s >= 8 ? 'magas' : s >= 4.5 ? 'közepes' : 'alacsony',
      discount,
      expiry,
      expired: Boolean(expiry && expiry < new Date().toISOString().slice(0, 10)),
      official: e.kinds.has('site'),
      sourceCount: e.perSource.size,
      sources: [...e.perSource.keys()],
      contexts: e.contexts,
    });
  }
  return results.filter((r) => r.score >= 2.5).sort((a, b) => b.score - a.score).slice(0, 40);
}

function code0(e) {
  return [...e.variants.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function localWindow(ctx, code, radius = 60) {
  let i = ctx.toUpperCase().indexOf(code.toUpperCase());
  if (i < 0) i = Math.floor(ctx.length / 2);
  return ctx.slice(Math.max(0, i - radius), i + code.length + radius);
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}
