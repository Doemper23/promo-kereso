// Helyi / saját szerveres futtatás, külső függőség nélkül.
// Statikus fájlok a public/ mappából, az /api/* kéréseket a közös kezelő (src/api.js) kapja,
// ugyanúgy, mint a Cloudflare Pages Function.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './src/api.js';
import { setHostResolver } from './src/net.js';

// Node-ban a DNS-feloldással ellenőrizzük, hogy a cél nem belső cím-e (SSRF-védelem).
setHostResolver(async (host) => (await lookup(host, { all: true })).map((a) => a.address));

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

async function serveStatic(res, pathname) {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC, rel === '/' || rel === '\\' ? 'index.html' : rel);
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('Tiltott');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Nem található');
  }
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', req.socket.remoteAddress ?? '');
  const response = await handleApi(new Request(url, { method: req.method, headers }), process.env);

  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return res.end();
  try {
    for await (const chunk of response.body) res.write(chunk);
  } catch {
    // a kliens bontotta a kapcsolatot, vagy a forrás megszakadt
  }
  res.end();
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, () => {
    console.log(`Promó-kereső: http://localhost:${PORT}`);
    if (!process.env.BRAVE_API_KEY) {
      console.log('Megjegyzés: BRAVE_API_KEY nincs beállítva, csak a kulcs nélküli DuckDuckGo-keresés fut.');
    }
  });
}
