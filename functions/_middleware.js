// domapp.link – jelszavas kapu (Cloudflare Pages Function, functions/_middleware.js).
// Minden appban ugyanez a fájl; az appot és a titkot a Pages-projekt környezeti változói adják:
//   GATE_APP    – az app kulcsa a public.app_gates táblában (pl. "tig")
//   GATE_SECRET – véletlen titok a belépési süti aláírásához (secret)
// A jelszó a Supabase-ben van (bcrypt), és a domapp.link fogaskerék-oldalán állítható – ki is kapcsolható.
// Ha az appnak nincs jelszava (app_gate_version = 0), a kapu mindenkit átenged.
// Jelszócsere / be- vagy kikapcsolás legfeljebb ~1 percen belül érvényesül.
// Forrás: Doemper23/domapp, gate/_middleware.js – módosítás után minden appba ugyanígy kell bemásolni.

const SUPABASE_URL = 'https://yykrimvaagjqqovkdjfo.supabase.co';
// Nyilvános, böngészőbe való kulcs (az írást/olvasást az RLS és a függvények védik).
const SUPABASE_KEY = 'sb_publishable_K60mdX2e28vrwhjC7bgtDA_Dfn7NrY2';
const COOKIE_DAYS = 30;
const VERSION_CACHE_SECONDS = 60;
// Ha a Supabase épp nem érhető el, ennyi ideig használjuk az utolsó ismert állapotot.
const STALE_SECONDS = 86400;
// Ezek belépés nélkül is elérhetők (a böngésző süti nélkül kéri le őket, és nem titkosak).
const PUBLIC_PATHS = [/^\/manifest\.webmanifest$/, /^\/favicon\.(svg|ico|png)$/, /^\/icons\//, /^\/robots\.txt$/, /^\/apple-touch-icon/];

const enc = new TextEncoder();

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function rpc(name, args, base = SUPABASE_URL) {
  const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`rpc ${name}: ${res.status}`);
  return res.json();
}

const versionKey = (app) => new Request(`https://gate-cache.domapp.link/v/${encodeURIComponent(app)}`);
const staleKey = (app) => new Request(`https://gate-cache.domapp.link/s/${encodeURIComponent(app)}`);

async function rememberVersion(app, v) {
  await Promise.all([
    caches.default.put(versionKey(app), new Response(String(v), { headers: { 'Cache-Control': `max-age=${VERSION_CACHE_SECONDS}` } })),
    caches.default.put(staleKey(app), new Response(String(v), { headers: { 'Cache-Control': `max-age=${STALE_SECONDS}` } })),
  ]);
}

// Az utolsó ismert verzió (Supabase-kiesés esetére); undefined, ha nincs.
async function staleVersion(app) {
  const hit = await caches.default.match(staleKey(app)).catch(() => null);
  return hit ? Number(await hit.text()) : undefined;
}

// A jelszó verziója (0 = nincs jelszó), legfeljebb VERSION_CACHE_SECONDS-ig gyorsítótárazva; fresh=true: mindenképp lekéri.
async function currentVersion(app, base, fresh = false) {
  if (!fresh) {
    const hit = await caches.default.match(versionKey(app));
    if (hit) return Number(await hit.text());
  }
  const raw = await rpc('app_gate_version', { p_app: app }, base);
  // null: az app nincs a táblában – zárva marad (-2 sosem egyezik süti-verzióval).
  const v = raw === null ? -2 : Number(raw);
  await rememberVersion(app, v);
  return v;
}

function readCookie(request, name) {
  const all = request.headers.get('Cookie') || '';
  for (const part of all.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

function safeNext(value) {
  // Csak saját útvonalra engedünk vissza (nyitott átirányítás ellen).
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function loginPage(label, next, message, status = 401, showBack = true) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!doctype html><html lang="hu"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${esc(label)} – belépés</title>
<style>
:root{--bg:#f4f1ec;--fg:#1b1820;--muted:#6d6773;--card:#fff;--line:#ddd6ce;--err:#b4232f;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#121014;--fg:#f1edf3;--muted:#9a93a0;--card:#1c1a20;--line:#2e2a33;--err:#ff8a94;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:16px/1.4 ui-rounded,"SF Pro Rounded",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px 16px}
form{width:100%;max-width:340px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:28px 24px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.brand{font-size:13px;color:var(--muted);margin:0 0 4px}.brand b{color:var(--fg)}
h1{font-size:22px;margin:0 0 18px;letter-spacing:-.02em}
label{display:block;font-size:13px;color:var(--muted);margin-bottom:6px}
input{width:100%;font:inherit;font-size:18px;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
input:focus{outline:2px solid #7c3aed;outline-offset:1px}
button{margin-top:14px;width:100%;font:inherit;font-weight:700;padding:12px;border:0;border-radius:12px;color:#fff;cursor:pointer;
background:linear-gradient(90deg,#3b82f6,#7c3aed)}
.err{color:var(--err);font-size:14px;margin:12px 0 0}
.back{display:block;text-align:center;margin-top:16px;font-size:13px;color:var(--muted)}
</style></head><body>
<form method="post" action="/__gate/login">
<p class="brand"><b>domapp</b>.link</p>
<h1>${esc(label)}</h1>
<label for="pw">Jelszó</label>
<input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
<input type="hidden" name="next" value="${esc(next)}">
<button type="submit">Belépés</button>
${message ? `<p class="err" role="alert">${esc(message)}</p>` : ''}
${showBack ? '<a class="back" href="https://domapp.link/">← Vissza az appokhoz</a>' : ''}
</form></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    },
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const app = env.GATE_APP;
  const secret = env.GATE_SECRET;
  if (!app || !secret) return new Response('A jelszavas védelem nincs beállítva.', { status: 503 });

  const url = new URL(request.url);
  const cookieName = `domapp_gate_${app}`;
  const label = env.GATE_LABEL || app;
  // Magán az indítólapon (GATE_APP=home) nincs „Vissza az appokhoz” link.
  const showBack = app !== 'home';
  const page = (next, message, status) => loginPage(label, next, message, status, showBack);
  // Csak helyi teszthez: hamis Supabase címe (élesben nincs beállítva).
  const sbBase = env.GATE_TEST_SUPABASE_URL || SUPABASE_URL;

  if (PUBLIC_PATHS.some((re) => re.test(url.pathname))) return next();

  if (url.pathname === '/__gate/logout') {
    return new Response(null, {
      status: 302,
      headers: { Location: '/', 'Set-Cookie': `${cookieName}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
    });
  }

  if (url.pathname === '/__gate/login' && request.method === 'POST') {
    const form = await request.formData();
    const password = String(form.get('password') || '');
    const target = safeNext(String(form.get('next') || '/'));
    let version;
    try {
      version = await rpc('app_gate_check', { p_app: app, p_password: password }, sbBase);
    } catch {
      return page(target, 'A belépés most nem érhető el, próbáld újra később.', 503);
    }
    if (version === -1) return page(target, 'Túl sok hibás próbálkozás. Próbáld újra 15 perc múlva.', 429);
    if (version === 0) {
      // Időközben kikapcsolták a jelszót: nincs mit ellenőrizni.
      await rememberVersion(app, 0).catch(() => {});
      return new Response(null, { status: 303, headers: { Location: target, 'Cache-Control': 'no-store' } });
    }
    if (!version) return page(target, 'Hibás jelszó.', 401);
    // A friss verzió a gyorsítótárba kerül: így jelszócsere után a régi belépések azonnal érvénytelenek.
    await rememberVersion(app, version).catch(() => {});
    const exp = Math.floor(Date.now() / 1000) + COOKIE_DAYS * 86400;
    const sig = await hmac(secret, `${app}|${version}|${exp}`);
    return new Response(null, {
      status: 303,
      headers: {
        Location: target,
        'Set-Cookie': `${cookieName}=${exp}.${version}.${sig}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`,
        'Cache-Control': 'no-store',
      },
    });
  }

  // Az app jelenlegi állapota: 0 = nincs jelszó, >0 = jelszó verziója, undefined = nem tudjuk.
  let current;
  try {
    current = await currentVersion(app, sbBase);
  } catch {
    current = await staleVersion(app);
  }
  if (current === 0) return next();

  // Érvényes belépési süti?
  const raw = readCookie(request, cookieName);
  const [expStr, verStr, sig] = raw.split('.');
  const exp = Number(expStr);
  if (raw && exp > Date.now() / 1000 && sig) {
    const expected = await hmac(secret, `${app}|${verStr}|${expStr}`);
    if (safeEqual(sig, expected)) {
      const ver = Number(verStr);
      if (current === undefined) return next(); // a jelszótár nem érhető el: az aláírt süti elég
      // Újabb a süti, mint a gyorsítótárban lévő verzió (épp most cserélték a jelszót): friss lekérés.
      if (ver > current) current = await currentVersion(app, sbBase, true).catch(() => current);
      if (ver === current) return next();
    }
  }

  // Nincs belépve: oldallekérésre a belépő oldal, minden másra 401.
  const wantsHtml = request.method === 'GET' && (request.headers.get('Accept') || '').includes('text/html');
  if (wantsHtml) return page(url.pathname + url.search, '');
  return new Response('Belépés szükséges.', { status: 401, headers: { 'Cache-Control': 'no-store' } });
}
