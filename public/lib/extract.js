// Kódjelöltek kinyerése HTML-ből és sima szövegből.
// Tiszta függvények, hálózat nélkül: a teszt ezeket közvetlenül hívja.

// Kulcsszavak, amelyek után / körül kód szokott állni (HU + EN + DE).
const KEYWORDS = [
  'kuponkód', 'kupon kód', 'kuponkóddal', 'kuponkódot', 'kedvezménykód', 'kedvezménykóddal', 'kedvezménykódot',
  'promóciós kód', 'promóciós kóddal', 'promókód', 'promo kód', 'promokód', 'kupon', 'kód', 'kóddal', 'kódot',
  'kódra', 'használd', 'beváltható',
  'promo code', 'promocode', 'coupon code', 'discount code', 'voucher code', 'voucher', 'coupon', 'code',
  'use code', 'enter code', 'gutschein', 'gutscheincode', 'rabattcode',
];
// A közelségi szabályhoz csak egyértelmű kuponszavak (a puszta "kód" / "code" túl általános).
const COUPON_KW_RE = [
  'kuponkód', 'kuponkóddal', 'kuponkódot', 'kedvezménykód', 'kedvezménykóddal', 'kedvezménykódot',
  'promóciós kód', 'promókód', 'promokód', 'kupon', 'kuponnal', 'promo code', 'promocode', 'coupon code',
  'discount code', 'voucher', 'coupon', 'use code', 'enter code', 'gutschein', 'gutscheincode', 'rabattcode',
].map((k) => k.replace(/ /g, '\\s+')).join('|');

const KW_RE = KEYWORDS.sort((a, b) => b.length - a.length)
  .map((k) => k.replace(/ /g, '\\s+'))
  .join('|');

// Gyakori szavak és technikai rövidítések, amelyek kódnak látszanak, de nem azok.
const STOPWORDS = new Set(
  `HTML CSS JSON HTTP HTTPS WWW API URL FAQ USD EUR HUF GBP CHF PLN CZK RON VAT AFA ÁFA COVID
   OK NEW SALE FREE OFF CODE CODES PROMO PROMOS COUPON COUPONS KUPON KUPONOK KUPONKOD KOD KÓD DEAL DEALS
   SHOW COPY GET BEST TOP SHOP STORE ONLINE ACTIVE VERIFIED EXPIRED EXCLUSIVE SAVE SAVINGS DISCOUNT
   VOUCHER VOUCHERS REVEAL CLICK HERE MORE LESS LOGIN SIGNUP NEWSLETTER EMAIL CART CHECKOUT ORDER
   BLACK FRIDAY CYBER MONDAY XMAS ÚJ AKCIÓ AKCIO AKCIÓK LEÁRAZÁS KEDVEZMÉNY KEDVEZMENY INGYENES
   NONE NULL TRUE FALSE UNDEFINED UTF ISO GMT UTC CET CEST PDF PNG JPG JPEG GIF SVG WEBP MP4 MP3
   H264 H265 HDR 4K 1080P 720P USB HDMI LED LCD SSD HDD RAM CPU GPU WIFI GDPR ASZF ÁSZF COOKIE COOKIES
   SKU EAN ISBN GTIN NAN CTA SEO UX UI ID IDS`.split(/\s+/),
);

const QUOTE = `"'„“”«»‚‘’\``;

// Ha a "kód" / "code" előtt ilyen szó áll, az nem kuponkód (termékkód, rendelésszám, irányítószám…).
const NOT_COUPON_BEFORE =
  /(?:termék|cikk|gyártói|modell|azonosító|rendelés|nyomkövetési|csomag|irányító|posta|hiba|szín|ean|qr|vonal|biztonsági|ellenőrző|megerősítő|aktiváló|forrás|product|item|article|model|order|tracking|zip|postal|post|error|status|source|country|currency|language|color|colour|bar|security|verification|confirmation|activation|access|promo-?video|embed|html|css|java|python)(?:i|ed|em|eid|ünk|é|e|s|ja|je)?[\s-]*$/iu;

// "<valami> kód:" / "<valami> code:" közvetlenül a token előtt.
const LABEL_BEFORE = /(?:kód|kódja|kódod|code|szám|száma|number|nr\.?|no\.?)\s*[:：#]?\s*$/iu;

// Típus- és modellnév-jellegű tokenek (RTX4070, S24, A55, ROG-X13, 4K, 5G...).
const MODEL_LIKE =
  /^(?:RTX|GTX|RX|GT|SM|DDR\d?|LPDDR\d?|PCIE|USB|HDMI|IP|HD|UHD|QLED|OLED|MK|GEN|V|WI-?FI)\d|^[A-Z]{1,2}\d{1,3}$|^\d{1,3}[A-Z]{1,2}$/;

export function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/td|\/button|\/span|\/a)\b[^>]*>/gi, ' $& ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', bdquo: '„', ldquo: '“', rdquo: '”' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Eldönti, hogy egy token lehet-e valódi kód. */
export function isPlausibleCode(code, { evidence, brand } = {}) {
  if (!code) return false;
  const strong = evidence === 'attribute' || evidence === 'json';
  const min = strong ? 3 : 4;
  if (code.length < min || code.length > 24) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*[A-Za-z0-9]$/.test(code)) return false;

  const up = code.toUpperCase();
  if (STOPWORDS.has(up)) return false;
  if (brand && up === brand.toUpperCase().replace(/[^A-Z0-9]/g, '')) return false;

  const hasDigit = /\d/.test(code);
  const hasLetter = /[A-Za-z]/.test(code);
  const isUpper = code === up;

  if (!hasLetter) {
    // Csak számjegy: ár, telefonszám, irányítószám... csak erős jelnél fogadjuk el.
    if (!strong || code.length < 5) return false;
  }
  // Évszám / dátum / méret jellegű tokenek.
  if (/^(19|20)\d{2}$/.test(code) || /^\d+(px|em|rem|ms|kg|g|ml|l|cm|mm|gb|mb|tb|hz|w)$/i.test(code)) return false;
  // Hash / azonosító jellegű hosszú hexa.
  if (code.length >= 16 && /^[a-f0-9-]+$/i.test(code) && hasDigit) return false;
  // Kis- vagy vegyes betűs, szám nélküli token gyenge jelnél valószínűleg sima szó.
  if (!strong && !isUpper && !hasDigit) return false;
  // Modell- és típusnevek gyenge jelnél nem kódok.
  if (evidence === 'nearby' && MODEL_LIKE.test(up)) return false;
  // CamelCase azonosítók (pl. "addToCart") gyenge jelnél nem kódok.
  if (!strong && /[a-z][A-Z]/.test(code) && !hasDigit) return false;
  return true;
}

const DISCOUNT_PATTERNS = [
  [/(?:-|–|−)?\s?(?<![A-Za-z0-9])(\d{1,2})\s?%/g, (m) => `-${m[1]}%`],
  [/(?<![A-Za-z0-9.,])(\d{1,3}(?:[ .]\d{3})+|\d{3,6})\s?(?:Ft|HUF)\b/gi, (m) => `-${m[1].replace(/\./g, ' ')} Ft`],
  [/(?:€|EUR)\s?(\d+(?:[.,]\d+)?)|(?<![A-Za-z0-9.,])(\d+(?:[.,]\d+)?)\s?(?:€|EUR)(?![A-Za-z])/g, (m) => `-${m[1] ?? m[2]} €`],
  [/\$\s?(\d+(?:\.\d+)?)/g, (m) => `-$${m[1]}`],
  [/ingyenes\s+(?:szállítás|kiszállítás)|free\s+shipping|gratis\s*versand|kostenlose?r?\s+versand/gi, () => 'ingyenes szállítás'],
];

/** Kedvezmény a szövegben; ha pos adott, az ahhoz legközelebbi előfordulás. */
export function detectDiscount(text, pos = null) {
  const t = text || '';
  let best = null;
  for (const [re, fmt] of DISCOUNT_PATTERNS) {
    for (const m of t.matchAll(re)) {
      const d = pos == null ? 0 : Math.abs(m.index + m[0].length / 2 - pos);
      if (!best || d < best.d) best = { d, value: fmt(m) };
      if (pos == null) break;
    }
    if (pos == null && best) return best.value;
  }
  return best?.value ?? null;
}

export function detectExpiry(text) {
  const t = text || '';
  let m = /(20\d{2})\s?[.\-/]\s?(\d{1,2})\s?[.\-/]\s?(\d{1,2})/.exec(t);
  if (m) return iso(m[1], m[2], m[3]);
  m = /(\d{1,2})[./](\d{1,2})[./](20\d{2})/.exec(t);
  if (m) return iso(m[3], m[2], m[1]);
  return null;
}

function iso(y, mo, d) {
  const M = Number(mo);
  const D = Number(d);
  if (M < 1 || M > 12 || D < 1 || D > 31) return null;
  return `${y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
}

function contextAround(text, idx, len, radius = 110) {
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + len + radius);
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

function cleanToken(tok) {
  return tok.replace(new RegExp(`^[${QUOTE}]+|[${QUOTE}.,;:!?)\\]-]+$`, 'g'), '');
}

/** Szövegből nyer ki jelölteket (kulcsszó utáni / előtti / közeli tokenek). */
export function extractFromText(text, { brand } = {}) {
  const out = [];
  const push = (code, evidence, idx) => {
    code = cleanToken(code);
    if (!isPlausibleCode(code, { evidence, brand })) return;
    const ctx = contextAround(text, idx, code.length);
    out.push({ code, evidence, context: ctx });
  };

  // 1) "kód: ABC123", "use code ABC123", "kuponkód „NYAR20”"
  const after = new RegExp(
    `(?:^|[^\\p{L}])(?:${KW_RE})(?:[\\s:：=\\-–—(]|\\b(?:is|a|az|be|here|ist|lautet)\\b)*[${QUOTE}]?([A-Za-z0-9][A-Za-z0-9_-]{2,24})(?![\\p{L}])`,
    'giu',
  );
  for (const m of text.matchAll(after)) {
    const lead = text.slice(Math.max(0, m.index - 25), m.index + 1);
    if (NOT_COUPON_BEFORE.test(lead)) continue;
    push(m[1], 'keyword', m.index + m[0].length - m[1].length);
  }

  // 2) "a NYAR20 kóddal", "WELCOME10 kuponkóddal", "SAVE10 code"
  const before = new RegExp(
    `[${QUOTE}]?(?<![\\p{L}\\d_-])([A-Z0-9][A-Z0-9_-]{3,24})[${QUOTE}]?\\s+(?:kóddal|kuponkóddal|kedvezménykóddal|kódot|kuponkódot|kód|code|kuponnal)(?![\\p{L}])`,
    'gu',
  );
  for (const m of text.matchAll(before)) push(m[1], 'keyword', m.index);

  // 3) Nagybetűs, számot tartalmazó tokenek kulcsszó közelében.
  const token = /(?<![\p{L}\d_-])(?=[A-Z0-9_-]*\d)(?=[A-Z0-9_-]*[A-Z])[A-Z0-9][A-Z0-9_-]{3,19}(?![\p{L}\d_-])/gu;
  const kwNear = new RegExp(`(?:^|[^\\p{L}])(?:${COUPON_KW_RE})(?![\\p{L}])`, 'iu');
  for (const m of text.matchAll(token)) {
    if (MODEL_LIKE.test(m[0])) continue;
    // "Product code: X", "Rendelésed kódja: X" – nem kupon, akkor sem, ha a közelben kuponszó áll.
    const pre = text.slice(Math.max(0, m.index - 40), m.index);
    if (LABEL_BEFORE.test(pre) && NOT_COUPON_BEFORE.test(pre.replace(LABEL_BEFORE, ''))) continue;
    const win = text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 70);
    if (kwNear.test(win)) push(m[0], 'nearby', m.index);
  }
  return out;
}

/** HTML-ből nyer ki jelölteket: data-attribútumok, JSON-kulcsok, majd a látható szöveg. */
export function extractFromHtml(html, { brand } = {}) {
  const out = [];
  const src = String(html);
  let text = null;
  // A kód köré a látható szöveget tesszük, a kódot pedig a pontos helyére (az attribútum helyére).
  const ctxFromHtml = (start, end, code) => {
    // A félbevágott címkéket levágjuk, hogy ne kerüljön HTML-töredék a szövegbe.
    const pre = htmlToText(src.slice(Math.max(0, start - 800), start).replace(/^[^<]*>/, '').replace(/<[^>]*$/, ''));
    const post = htmlToText(src.slice(end, end + 800).replace(/^[^<]*>/, '').replace(/<[^>]*$/, ''));
    const a = pre.length > 130 ? `…${pre.slice(-130)}` : pre;
    const b = post.length > 130 ? `${post.slice(0, 130)}…` : post;
    return `${a} ${code} ${b}`.trim();
  };

  const attr =
    /\bdata-(?:clipboard-text|code|coupon(?:-code)?|couponcode|promo(?:-code)?|promocode|voucher(?:-code)?|discount-code|copy)\s*=\s*["']([^"'<>]{3,30})["']/gi;
  for (const m of src.matchAll(attr)) {
    const code = cleanToken(decodeEntities(m[1]).trim());
    if (isPlausibleCode(code, { evidence: 'attribute', brand })) {
      out.push({ code, evidence: 'attribute', context: ctxFromHtml(m.index, m.index + m[0].length, code) });
    }
  }

  const json =
    /["'](?:code|couponCode|coupon_code|promoCode|promo_code|voucherCode|voucher_code|discountCode|discount_code)["']\s*:\s*["']([^"'\\]{3,30})["']/g;
  for (const m of src.matchAll(json)) {
    const code = cleanToken(m[1].trim());
    // A "code" kulcs gyakran mást is jelöl (ország, nyelv, hibakód) – csak kódszerű értéket fogadunk el.
    if (!/\d/.test(code) && code !== code.toUpperCase()) continue;
    if (/^[A-Z]{2,3}$/.test(code)) continue;
    if (isPlausibleCode(code, { evidence: 'json', brand })) {
      out.push({ code, evidence: 'json', context: ctxFromHtml(m.index, m.index + m[0].length, code) });
    }
  }

  text = htmlToText(src);
  out.push(...extractFromText(text, { brand }));
  return { candidates: out, text };
}
