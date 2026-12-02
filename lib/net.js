// Biztonságos letöltés: időkorlát, méretkorlát, kézi átirányítás-követés,
// és SSRF-védelem (belső / privát címekre nem kérünk le semmit).

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 promo-kereso/0.1';

export function isPrivateAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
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
  if (v === 6) {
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
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new Error('belső cím');
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error('belső cím');
  }
}

function decode(buf, contentType) {
  const m = /charset=([\w-]+)/i.exec(contentType || '');
  let charset = m?.[1];
  if (!charset) {
    const head = new TextDecoder('latin1').decode(buf.subarray(0, 2048));
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

/**
 * Letölt egy oldalt szövegként.
 * @returns {Promise<{url: string, status: number, body: string, contentType: string}>}
 */
export async function fetchText(url, opts = {}) {
  const {
    timeoutMs = 8000,
    maxBytes = 1_500_000,
    headers = {},
    allowPrivate = process.env.ALLOW_PRIVATE_HOSTS === '1',
    signal,
  } = opts;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('időtúllépés')), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let current = new URL(url);
    for (let hop = 0; hop < 5; hop++) {
      if (!/^https?:$/.test(current.protocol)) throw new Error('nem http(s) cím');
      await assertPublicHost(current.hostname, allowPrivate);

      const res = await fetch(current, {
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
          'accept-language': 'hu-HU,hu;q=0.9,en;q=0.8',
          ...headers,
        },
      });

      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        current = new URL(res.headers.get('location'), current);
        await res.body?.cancel();
        continue;
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType && !/text|html|json|xml/i.test(contentType)) {
        await res.body?.cancel();
        throw new Error(`nem szöveges tartalom (${contentType})`);
      }

      const chunks = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > maxBytes) {
          chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
          break;
        }
        chunks.push(chunk);
      }
      const body = decode(Buffer.concat(chunks), contentType);
      return { url: current.href, status: res.status, body, contentType };
    }
    throw new Error('túl sok átirányítás');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
