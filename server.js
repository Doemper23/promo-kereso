// Nulla függőségű HTTP-szerver: statikus frontend + /api/search végpont.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCodes } from './lib/engine.js';
import { SiteError, normalizeSite } from './lib/site.js';

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const CACHE_MS = Number(process.env.CACHE_MINUTES ?? 30) * 60_000;
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN) || 10;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const cache = new Map(); // domain|opciók -> { at, data }
const inflight = new Map();
const hitsByIp = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const list = (hitsByIp.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hitsByIp.set(ip, list);
  return list.length > RATE_PER_MIN;
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function handleSearch(req, res, url) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
  const opts = {
    includeSite: url.searchParams.get('site_pages') !== '0',
    includeAggregators: url.searchParams.get('aggregators') !== '0',
    includeSearch: url.searchParams.get('web') !== '0',
  };

  let site;
  try {
    site = normalizeSite(url.searchParams.get('site'));
  } catch (e) {
    return send(res, 400, { error: e.message });
  }

  const key = `${site.domain}|${opts.includeSite}|${opts.includeAggregators}|${opts.includeSearch}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS && url.searchParams.get('fresh') !== '1') {
    return send(res, 200, { ...cached.data, cached: true, cachedAt: new Date(cached.at).toISOString() });
  }
  if (rateLimited(ip)) return send(res, 429, { error: 'Túl sok keresés. Várj egy percet.' });

  try {
    let p = inflight.get(key);
    if (!p) {
      p = findCodes(site.domain, opts).finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    const data = await p;
    cache.set(key, { at: Date.now(), data });
    send(res, 200, { ...data, cached: false });
  } catch (e) {
    if (e instanceof SiteError) return send(res, 400, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Belső hiba a keresés közben.' });
  }
}

async function serveStatic(res, pathname) {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC, rel === '/' || rel === '\\' ? 'index.html' : rel);
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Tiltott');
  try {
    const body = await readFile(file);
    send(res, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  } catch {
    send(res, 404, 'Nem található');
  }
}

export const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Csak GET');
  if (url.pathname === '/api/search') return handleSearch(req, res, url);
  if (url.pathname === '/api/health') return send(res, 200, { ok: true });
  return serveStatic(res, url.pathname);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`Promó-kereső: http://localhost:${PORT}`);
    if (!process.env.BRAVE_API_KEY) {
      console.log('Megjegyzés: BRAVE_API_KEY nincs beállítva, csak a kulcs nélküli DuckDuckGo-keresés fut.');
    }
  });
}
