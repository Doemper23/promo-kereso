// Zajszűrés: egy tipikus webshop-főoldal ne adjon hamis kódokat, a valódi kupon viszont maradjon meg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCodes } from '../src/engine.js';
import { extractFromText } from '../public/lib/extract.js';
import { defaultProviders } from '../src/search.js';

const SHOP_HOME = `<html><body>
  <nav>Akciók Kuponok Black Friday</nav>
  <div class="card"><span class="badge">-30%</span> MSI GeForce RTX4070 SUPER 12GB videokártya <s>289 990 Ft</s> 199 990 Ft</div>
  <div class="card"><span class="badge">-15%</span> Samsung Galaxy S24 128GB, A55 5G, Xiaomi 14T – kuponnal is vásárolható</div>
  <div class="card"><span class="badge">-25%</span> Lenovo IdeaPad 5 82XD0041HV notebook</div>
  <div class="card">Termékkód: KB4589XYZ · Cikkszám: 100234</div>
  <p>Rendelésed kódja: ORD20261202 – Product code: ZX9000 – Tracking code: 1Z999AA10123456784</p>
  <p>Black Friday: minden kuponkód beváltható a kosárban.</p>
  <div class="promo">Csak most: <b>BLACK15</b> kuponkóddal extra 15% kedvezmény!</div>
</body></html>`;

test('webshop-főoldal: csak a valódi kupon marad', async () => {
  const out = await findCodes('www.bolt.hu', {
    providers: [],
    includeSearch: false,
    fetchPage: async ({ url }) => ({ url, status: url === 'https://www.bolt.hu/' ? 200 : 404, body: SHOP_HOME }),
  });
  assert.deepEqual(out.results.map((r) => r.code), ['BLACK15']);
  assert.equal(out.results[0].discount, '-15%');
});

test('kulcsszó előtti "termék / product / order / tracking" kizárja a kódot', () => {
  const t = 'Product code: ZX9000. Order code: ABC12345. Tracking code: TRK55512. Promo code: SAVE20';
  assert.deepEqual([...new Set(extractFromText(t).map((c) => c.code))], ['SAVE20']);
});

test('kulcsszavas rövid kód megmarad, közelségi rövid típusnév nem', () => {
  assert.ok(extractFromText('Kuponkód: BF20').some((c) => c.code === 'BF20'));
  assert.ok(!extractFromText('Galaxy S24 most kuponnal olcsóbb').some((c) => c.code === 'S24'));
});

test('idegen oldalon csak közelségi jel egy forrásból nem elég', async () => {
  const page = '<p>Bolt.hu ajánlat: kuponnal olcsóbb a ZK4471 csomag.</p>';
  const out = await findCodes('www.bolt.hu', {
    providers: [{ name: 'x', search: async () => [{ url: 'https://blog.hu/a', title: 'Bolt.hu', snippet: '' }] }],
    includeSite: false,
    fetchPage: async ({ url }) => ({ url, status: 200, body: page }),
  });
  assert.equal(out.results.length, 0);
});

test('Serper: kérés formátuma és válasz feldolgozása', async () => {
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return new Response(
      JSON.stringify({
        organic: [{ title: 'Bolt <b>kuponkód</b>', link: 'https://kupon.hu/bolt', snippet: 'Használd a BOLT10 kódot' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const providers = defaultProviders({ SERPER_API_KEY: 'k' });
    assert.deepEqual(providers.map((p) => p.name), ['serper'], 'kulcsos kereső mellett nincs DuckDuckGo');
    const r = await providers[0].search('bolt.hu kuponkód', {});
    assert.equal(sent.url, 'https://google.serper.dev/search');
    assert.equal(sent.init.headers['x-api-key'], 'k');
    assert.deepEqual(JSON.parse(sent.init.body), { q: 'bolt.hu kuponkód', gl: 'hu', hl: 'hu', num: 10 });
    assert.deepEqual(r, [{ url: 'https://kupon.hu/bolt', title: 'Bolt kuponkód', snippet: 'Használd a BOLT10 kódot' }]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(defaultProviders({}).map((p) => p.name), ['duckduckgo']);
});

test('"első rendelésre" típusú mondatból a valódi kód nem esik ki', () => {
  for (const t of ['Első rendelésre kuponkód: WELCOME10', 'Termékekre érvényes kuponkód: TERMEK15', 'Rendelésedhez használd a kódot: HELLO10']) {
    const found = extractFromText(t).map((c) => c.code);
    assert.equal(found.length > 0, true, t);
  }
  assert.equal(extractFromText('Rendelési kód: RK123456').length, 0);
  assert.equal(extractFromText('Rendelésed kódja: RK123456 – kuponkódot a kosárban adhatsz meg').length, 0);
});

test('Tavily: kérés formátuma és válasz feldolgozása', async () => {
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return new Response(
      JSON.stringify({ results: [{ title: 'Bolt kuponok', url: 'https://kupon.hu/bolt', content: 'Kuponkód: BOLT10 – 10% kedvezmény' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const providers = defaultProviders({ TAVILY_API_KEY: 'tvly-x' });
    assert.deepEqual(providers.map((p) => p.name), ['tavily']);
    const r = await providers[0].search('bolt.hu kuponkód', {});
    assert.equal(sent.url, 'https://api.tavily.com/search');
    assert.equal(sent.init.headers.authorization, 'Bearer tvly-x');
    assert.deepEqual(JSON.parse(sent.init.body), { query: 'bolt.hu kuponkód', search_depth: 'basic', max_results: 10 });
    assert.deepEqual(r, [{ url: 'https://kupon.hu/bolt', title: 'Bolt kuponok', snippet: 'Kuponkód: BOLT10 – 10% kedvezmény' }]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
