// Biztonságos letöltés Node-ban és Cloudflare Workersben is: időkorlát, méretkorlát,
// kézi átirányítás-követés, és SSRF-védelem (belső / privát címre nem kér le semmit).
//
// A DNS-alapú ellenőrzéshez a futtatókörnyezet ad feloldót (setHostResolver). Node-ban a
// server.js állítja be. Cloudflare Workersben nincs rá szükség, mert onnan privát
// hálózat nem érhető el.

import { decodeBody } from '../public/lib/decode.js';

export { decodeBody };

export const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 promo-kereso/0.2';

let resolveHost = null; // async (hostname) => string[]
export function setHostResolver(fn) {
  resolveHost = fn;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isPrivateAddress(ip) {
  const m = IPV4.exec(ip);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (ip.includes(':')) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(s);
  }
  return true;
}

async function assertPublicHost(hostname, allowPrivate) {
  if (allowPrivate) return;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error('belső cím');
  }
  const literal = IPV4.test(host) || host.includes(':');
  if (!literal && !resolveHost) return;
  const addrs = literal ? [host] : await resolveHost(host);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error('belső cím');
}

/**
 * Kér egy oldalt, követi az átirányításokat, és visszaadja a végső választ (a törzset nem olvassa).
 * Csak szöveges tartalmat enged át.
 */
export async function safeFetch(url, opts = {}) {
  const { headers = {}, allowPrivate = false, signal } = opts;
  let current = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    if (!/^https?:$/.test(current.protocol)) throw new Error('nem http(s) cím');
    if (current.username || current.password) throw new Error('jelszavas cím nem megengedett');
    await assertPublicHost(current.hostname, allowPrivate);

    const res = await fetch(current.href, {
      redirect: 'manual',
      signal,
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
        'accept-language': 'hu-HU,hu;q=0.9,en;q=0.8',
        ...headers,
      },
    });

    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel();
      current = new URL(loc, current);
      continue;
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType && !/text|html|json|xml/i.test(contentType)) {
      await res.body?.cancel();
      throw new Error(`nem szöveges tartalom (${contentType.split(';')[0]})`);
    }
    return { res, finalUrl: current.href, contentType };
  }
  throw new Error('túl sok átirányítás');
}

/** A törzset legfeljebb maxBytes hosszan olvassa be. */
export async function readLimited(body, maxBytes) {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = maxBytes - size;
      chunks.push(value.length > room ? value.subarray(0, room) : value);
      size += Math.min(value.length, room);
      if (size >= maxBytes) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** Letölt egy oldalt szövegként. */
export async function fetchText(url, opts = {}) {
  const { timeoutMs = 8000, maxBytes = 1_500_000, signal } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('időtúllépés')), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const { res, finalUrl, contentType } = await safeFetch(url, { ...opts, signal: ctrl.signal });
    const body = decodeBody(await readLimited(res.body, maxBytes), contentType);
    return { url: finalUrl, status: res.status, body, contentType };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
