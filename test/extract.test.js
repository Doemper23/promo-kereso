import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromHtml, extractFromText, isPlausibleCode, detectDiscount, detectExpiry, htmlToText } from '../public/lib/extract.js';
import { normalizeSite } from '../public/lib/site.js';
import { parseDuckDuckGoHtml } from '../src/search.js';
import { isPrivateAddress } from '../src/net.js';

const codes = (list) => [...new Set(list.map((c) => c.code))];

test('normalizeSite: domain, márka, origin', () => {
  assert.deepEqual(normalizeSite('https://www.Notino.hu/akciok?x=1'), { domain: 'notino.hu', brand: 'notino', origin: 'https://www.notino.hu' });
  assert.equal(normalizeSite('shop.example.co.uk').brand, 'example');
  assert.throws(() => normalizeSite('localhost'));
  assert.throws(() => normalizeSite('127.0.0.1'));
  assert.throws(() => normalizeSite(''));
});

test('magyar kulcsszavas minták', () => {
  const t = 'Most a NYAR20 kóddal 20% kedvezmény jár! Kuponkód: „WELCOME10” – érvényes 2026.12.31-ig. Kód nélkül is ingyenes a szállítás.';
  const found = codes(extractFromText(t, { brand: 'pelda' }));
  assert.ok(found.includes('NYAR20'), found.join());
  assert.ok(found.includes('WELCOME10'), found.join());
  assert.ok(!found.includes('nélkül'));
});

test('angol minták és kisbetűs, számot tartalmazó kód', () => {
  const t = 'Use code SAVE15 at checkout. Promo code: spring25 gives 25% off. The code below is great.';
  const found = codes(extractFromText(t));
  assert.ok(found.includes('SAVE15'));
  assert.ok(found.includes('spring25'));
  assert.ok(!found.includes('below'));
});

test('data-attribútum és JSON kulcs', () => {
  const html = `
    <div class="coupon" data-clipboard-text="BF2026">Másold ki</div>
    <script>window.__S = {"promoCode":"XMAS-30","code":"en","coupon_code":"FREESHIP"}</script>`;
  const { candidates } = extractFromHtml(html, { brand: 'pelda' });
  const found = codes(candidates);
  assert.ok(found.includes('BF2026'));
  assert.ok(found.includes('XMAS-30'));
  assert.ok(found.includes('FREESHIP'));
  assert.ok(!found.includes('en'));
});

test('zaj kiszűrése: stopszavak, márkanév, évszám, ár, hash', () => {
  assert.equal(isPlausibleCode('COUPON'), false);
  assert.equal(isPlausibleCode('NOTINO', { brand: 'notino' }), false);
  assert.equal(isPlausibleCode('2026'), false);
  assert.equal(isPlausibleCode('19990'), false);
  assert.equal(isPlausibleCode('a3f9c2e1b4d5f6a7b8'), false);
  assert.equal(isPlausibleCode('kedvezmény'), false);
  assert.equal(isPlausibleCode('addToCart'), false);
  assert.equal(isPlausibleCode('VIP15'), true);
  assert.equal(isPlausibleCode('123456', { evidence: 'attribute' }), true);
});

test('script és style tartalma nem kerül a szövegbe', () => {
  const t = htmlToText('<p>Kód:&nbsp;<b>TEST10</b></p><script>var CODE1234 = 1</script><style>.X99{}</style>');
  assert.equal(t, 'Kód: TEST10');
});

test('kedvezmény és lejárat felismerése', () => {
  assert.equal(detectDiscount('akár -15 % kedvezmény'), '-15%');
  assert.equal(detectDiscount('2 000 Ft kedvezmény'), '-2 000 Ft');
  assert.equal(detectDiscount('10€ off'), '-10 €');
  assert.equal(detectDiscount('ingyenes szállítás minden rendelésnél'), 'ingyenes szállítás');
  assert.equal(detectExpiry('érvényes 2026. 12. 31-ig'), '2026-12-31');
  assert.equal(detectExpiry('expires 12/31/2026'), null); // hónap > 12 → amerikai formátumot nem találgatunk
  assert.equal(detectExpiry('lejár: 31/12/2026'), '2026-12-31');
});

test('DuckDuckGo HTML feldolgozása', () => {
  const html = `
    <div class="result results_links"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fkupon.hu%2Fpelda&amp;rut=x">Pelda <b>kuponkód</b></a>
    <a class="result__snippet" href="#">Használd a <b>PELDA10</b> kódot!</a></div>
    <div class="result result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Hirdetés</a></div>`;
  const r = parseDuckDuckGoHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].url, 'https://kupon.hu/pelda');
  assert.equal(r[0].title, 'Pelda kuponkód');
  assert.match(r[0].snippet, /PELDA10/);
});

test('privát címek felismerése (SSRF-védelem)', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('ékezetes szó belsejéből nem vág ki kódot', () => {
  const found = codes(extractFromText('Az ŐSZ20 kóddal és a KÓD: ÁRNYÉK10 ajánlattal, kuponkód: TÉL5'));
  for (const bad of ['SZ20', 'RNY', 'T', 'L5']) assert.ok(!found.includes(bad), found.join());
});

test('attribútumos kód környezete: a kód a helyén, a legközelebbi kedvezmény', () => {
  const html =
    '<p>20% kedvezmény</p><button data-code="ELSO20">Mutasd</button><p>' + 'x '.repeat(80) + '</p>' +
    '<p>500 Ft kedvezmény</p><button data-code="MASIK500">Mutasd</button>';
  const { candidates } = extractFromHtml(html);
  const masik = candidates.find((c) => c.code === 'MASIK500');
  assert.match(masik.context, /500 Ft kedvezmény MASIK500 Mutasd/);
  assert.equal(detectDiscount(masik.context, masik.context.indexOf('MASIK500')), '-500 Ft');
});

test('kódba ágyazott szám nem kedvezmény', () => {
  assert.equal(detectDiscount('PELDA500 500 Ft'), '-500 Ft');
  assert.equal(detectDiscount('SAVE10% nélkül'), null);
  assert.equal(detectDiscount('ABC25 €'), null);
});
