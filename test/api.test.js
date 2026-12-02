// Az API-kezelő (ugyanaz fut Cloudflare-en is): aláírás, továbbítás, biztonsági fejlécek.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleApi, _internal } from '../src/api.js';

const env = { SIGNING_SECRET: 'teszt-titok', DISABLE_DUCKDUCKGO: '1' };
const get = (path, e = env) => handleApi(new Request(`http://x${path}`), e);
let base;
let srv;

before(async () => {
  srv = http.createServer((req, res) => {
    if (req.url === '/r') return res.writeHead(302, { location: '/oldal' }).end();
    if (req.url === '/oldal') {
      res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-2' });
      return res.end(Buffer.from('<script>alert(1)</script>K\xf3d: \xd5Z10', 'latin1'));
    }
    if (req.url === '/nagy') return res.writeHead(200, { 'content-type': 'text/html' }).end('x'.repeat(2_000_000));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

async function signed(url) {
  const exp = String(Math.floor(Date.now() / 1000) + 60);
  const sig = await _internal.sign(await _internal.hmacKey(env), url, exp);
  return `/api/fetch?${new URLSearchParams({ url, exp, sig })}`;
}

test('plan: aláírt célok, hibás bemenet', async () => {
  const r = await get('/api/plan?site=www.pelda.hu&web=0&aggregators=0');
  assert.equal(r.status, 200);
  const plan = await r.json();
  assert.equal(plan.site.domain, 'pelda.hu');
  assert.ok(plan.targets.length >= 1 && plan.targets.every((t) => t.sig && t.exp));
  assert.equal((await get('/api/plan?site=localhost')).status, 400);
});

test('fetch: aláírás nélkül / hamisítva / lejárva 403', async () => {
  const plan = await (await get('/api/plan?site=www.pelda.hu&web=0&aggregators=0')).json();
  const t = plan.targets[0];
  assert.equal((await get(`/api/fetch?url=${encodeURIComponent(t.url)}`)).status, 403);
  const forged = new URLSearchParams({ url: 'https://masik.hu/', exp: t.exp, sig: t.sig });
  assert.equal((await get(`/api/fetch?${forged}`)).status, 403);
  const old = new URLSearchParams({ url: t.url, exp: '1000', sig: t.sig });
  assert.equal((await get(`/api/fetch?${old}`)).status, 403);
  // másik titokkal aláírt kérés sem megy át
  assert.equal((await get(`/api/fetch?${new URLSearchParams({ url: t.url, exp: t.exp, sig: t.sig })}`, { SIGNING_SECRET: 'mas' })).status, 403);
});

test('fetch: belső cím tiltva, ha nincs külön engedélyezve', async () => {
  const r = await get(await signed(`${base}/oldal`));
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /belső/);
});

test('fetch: átirányítás, karakterkódolás és biztonsági fejlécek', async () => {
  const r = await get(await signed(`${base}/r`), { ...env, ALLOW_PRIVATE_HOSTS: '1' });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/plain; charset=iso-8859-2');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  assert.equal(r.headers.get('x-final-url'), `${base}/oldal`);
  const { decodeBody } = await import('../public/lib/decode.js');
  const text = decodeBody(new Uint8Array(await r.arrayBuffer()), r.headers.get('x-upstream-type'));
  assert.match(text, /Kód: ŐZ10/);
});

test('fetch: méretkorlát', async () => {
  const r = await get(await signed(`${base}/nagy`), { ...env, ALLOW_PRIVATE_HOSTS: '1' });
  assert.equal((await r.arrayBuffer()).byteLength, 1_500_000);
});
