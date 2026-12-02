// A teljes folyamat hálózat nélkül: álkereső + álletöltő.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCodes } from '../src/engine.js';

const PAGES = {
  'https://www.pelda.hu/': `<html><title>Pelda</title><body>
      <div class="banner">Csak ma: -20% mindenre a <b>BLACK20</b> kóddal!</div></body></html>`,
  'https://kuponoldal.hu/pelda-hu': `<html><body><h1>Pelda.hu kuponkódok</h1>
      <div data-code="BLACK20">Mutasd</div> 20% kedvezmény
      <div data-code="PELDA500">Mutasd</div> 500 Ft kedvezmény, lejár: 2020.01.31
      <p>Más boltok: Kód: MASIK30</p></body></html>`,
  'https://blog.hu/cikk': `<html><body>Pelda.hu kedvezménykód: SPRING15 – 15% ingyenes szállítással.</body></html>`,
  'https://idegen.hu/x': `<html><body>Kuponkód: IDEGEN50 egy teljesen más bolthoz.</body></html>`,
};

const fakeFetch = async ({ url }) => {
  if (PAGES[url] != null) return { url, status: 200, body: PAGES[url] };
  return { url, status: 404, body: '' };
};

const fakeProvider = {
  name: 'fake',
  search: async () => [
    { url: 'https://kuponoldal.hu/pelda-hu', title: 'Pelda kuponok', snippet: 'Pelda.hu: használd a BLACK20 kódot' },
    { url: 'https://blog.hu/cikk', title: 'Cikk', snippet: '' },
    { url: 'https://idegen.hu/x', title: 'X', snippet: '' },
    { url: 'https://www.youtube.com/watch?v=1', title: 'videó', snippet: '' },
  ],
};

test('összesítés, rangsor, idegen oldal kiszűrése', async () => {
  const out = await findCodes('https://www.pelda.hu', {
    providers: [fakeProvider],
    fetchPage: fakeFetch,
    includeAggregators: false,
    deadlineMs: 5000,
  });

  const byCode = Object.fromEntries(out.results.map((r) => [r.code, r]));
  assert.equal(out.results[0].code, 'BLACK20', JSON.stringify(out.results.map((r) => [r.code, r.score])));
  assert.equal(byCode.BLACK20.confidence, 'magas');
  assert.equal(byCode.BLACK20.official, true);
  assert.equal(byCode.BLACK20.discount, '-20%');
  assert.ok(byCode.BLACK20.sourceCount >= 2);

  assert.ok(byCode.SPRING15, 'blogból is jön kód');
  assert.ok(byCode.PELDA500?.expired, 'a lejárt kódot jelöli');
  assert.ok(!byCode.IDEGEN50, 'a boltot nem említő oldal kódja kimarad');
  assert.ok(!out.sources.some((s) => s.url.includes('youtube')), 'a videóoldalt nem tölti le');
  assert.ok(out.sources.find((s) => s.url === 'https://idegen.hu/x').note);
});

test('üres kereső esetén figyelmeztet', async () => {
  const out = await findCodes('www.pelda.hu', {
    providers: [{ name: 'duckduckgo', search: async () => { throw new Error('HTTP 403'); } }],
    fetchPage: fakeFetch,
    includeAggregators: false,
  });
  assert.ok(out.warnings.some((w) => w.includes('duckduckgo') && w.includes('403')));
  assert.equal(out.results[0].code, 'BLACK20');
});

test('szomszédos kódok kedvezménye és lejárata nem keveredik', async () => {
  const body =
    '<p>Pelda.hu kuponok</p><p>Kuponkód: ELSO10 – 10% kedvezmény, lejárt: 2020.01.31. Ez egy hosszabb leírás, ami elválasztja a két ajánlatot egymástól rendesen.</p>' +
    '<p>Kuponkód: MASODIK500 – 500 Ft kedvezmény minden rendelésnél.</p>';
  const out = await findCodes('www.pelda.hu', {
    providers: [],
    includeSearch: false,
    includeAggregators: false,
    fetchPage: async ({ url }) => ({ url, status: url === 'https://www.pelda.hu/' ? 200 : 404, body }),
  });
  const by = Object.fromEntries(out.results.map((r) => [r.code, r]));
  assert.equal(by.ELSO10.discount, '-10%');
  assert.equal(by.ELSO10.expired, true);
  assert.equal(by.MASODIK500.discount, '-500 Ft');
  assert.equal(by.MASODIK500.expired, false);
});
