# Promó-kereső

Webapp, amely egy megadott webáruházhoz (pl. `notino.hu`) összegyűjti a neten található kupon-, promó- és
kedvezménykódokat, és megbízhatóság szerint rangsorolja őket.

Node.js ≥ 20, külső függőség nélkül.

**Élő cím:** https://promo.domapp.link (Cloudflare Pages, `promo-kereso` projekt, GitHubhoz kötve.
**Az élesítés = push a `main` ágra.**)

## Indítás helyben

```bash
npm start            # http://localhost:3000 (Node-szerver, ugyanaz az API, mint Cloudflare-en)
npm test             # egység-, API- és folyamattesztek, külső hálózat nélkül
npx wrangler pages dev   # ugyanez a Cloudflare-futtatókörnyezetben (workerd)
```

Közvetlen link is működik: `https://promo.domapp.link/?site=notino.hu`.

## Felépítés: mi fut hol?

Ingyenes Cloudflare-csomagon egy Function kérésenként kb. 10 ms CPU-időt kaphat, egy oldal feldolgozása viszont
3–8 ms. Ezért a munka meg van osztva:

1. **`GET /api/plan?site=…`** (szerver): webes keresés, és az átnézendő oldalak listája. Minden oldalhoz HMAC-aláírás
   tartozik (15 percig érvényes). Az eredmény 30 percig gyorsítótárban marad.
2. **`GET /api/fetch?url=…&exp=…&sig=…`** (szerver): egyetlen aláírt oldal továbbítása, bájtszámlálással, 1,5 MB-os
   korláttal. Ehhez szinte nem kell CPU. Aláírás nélkül nem működik, így nyílt proxyként nem használható.
3. **Böngésző** (`public/lib/`): kódkinyerés és pontozás. Az eredmények menet közben frissülnek.

A Node-szerver (`server.js`) és a Cloudflare Function (`functions/api/[[path]].js`) ugyanazt a kezelőt hívja
(`src/api.js`).

## Hogyan keres?

1. **Az oldal saját aloldalai**: `/`, `/akciok`, `/kuponok`, `/promo`, `/sale`, `/deals` (bannerek, kódok).
2. **Kuponoldalak**, amelyek URL-je a domainből képezhető: CouponFollow, RetailMeNot, Dealspotr.
3. **Webes keresés** négy lekérdezéssel (`<domain> kuponkód`, `<márka> kedvezménykód <év>`, `promo code`,
   `coupon code`). A találati kivonatokat és a talált oldalakat is feldolgozza.

A kinyerés jelei, erősség szerint csökkenő sorrendben:

| jel | példa |
|---|---|
| `data-*` attribútum | `data-clipboard-text="BF2026"`, `data-code`, `data-coupon` … |
| JSON-kulcs a forrásban | `"promoCode":"XMAS-30"` |
| kulcsszó előtte/utána | `Kuponkód: „NYAR20”`, `a WELCOME10 kóddal`, `use code SAVE15` |
| kulcsszó közelében álló nagybetűs, számot tartalmazó token | `… -20% … BLACK20 …` |

**Pontozás:** a legerősebb forrás teljes súllyal számít, minden további független forrás csökkenő súllyal.
Plusz pont jár, ha a kód a bolt saját oldalán szerepel, ha a környezete említi a boltot, vagy ha kedvezmény
(`-20%`, `2 000 Ft`, `ingyenes szállítás`) áll mellette. Mínusz pont jár a lejárt dátumért. Idegen oldalak kódjai csak
akkor számítanak, ha az oldal említi a boltot. Stoplista szűri a gyakori szavakat, a márkanevet, az évszámokat, az árakat
és a hash-eket.

## Beállítások (környezeti változók)

Cloudflare-en a Pages-projekt beállításai között (Settings → Variables and Secrets), helyben környezeti változóként.

| változó | jelentés |
|---|---|
| `SIGNING_SECRET` | **Élesben kötelező** (titok). Ezzel készül a `/api/fetch` aláírása. Helyben véletlen kulcs készül helyette. |
| `BRAVE_API_KEY` | Brave Search API-kulcs (titok). **Erősen ajánlott**, lásd lent. |
| `DISABLE_DUCKDUCKGO` | `1` esetén kikapcsolja a kulcs nélküli DuckDuckGo-keresést |
| `MAX_PAGES` | legfeljebb ennyi külső oldal keresésenként (alapérték: 18) |
| `RATE_PER_MIN` | új (nem gyorsítótárazott) keresés IP-címenként percenként, példányonként (alapérték: 10) |
| `ALLOW_PRIVATE_HOSTS` | csak teszteléshez: engedi a belső címeket |
| `PORT` | csak a Node-szervernél (alapérték: 3000) |

### Miért kell API-kulcs?

Kulcs nélkül a webes keresés a DuckDuckGo HTML-felületét olvassa. Ezt automatizált forgalomnál gyakran blokkolják,
ilyenkor a keresés csak az 1–2. pont forrásaira támaszkodik, és ezt a felület figyelmeztetésben jelzi. A Brave Search API
stabil. Az árazását és az ingyenes keretét a beállítás előtt ellenőrizd a Brave oldalán, mert ez változhat.

## Biztonság

- **SSRF-védelem:** csak `http(s)`, IP-címet és `localhost`-ot nem fogad el. Az átirányítások minden lépését
  ellenőrzi. Node-ban a DNS-feloldás eredményét is (privát tartományok: 127/8, 10/8, 192.168/16, 169.254/16 stb.).
  Cloudflare-ről belső hálózat amúgy sem érhető el. Ismert korlát: Node-ban a DNS-rebinding ellen nem véd teljesen.
- **A `/api/fetch` csak aláírt URL-t tölt le**, és `text/plain` + `CSP: sandbox` fejléccel adja vissza, hogy idegen
  HTML soha ne fusson a mi domainünkön.
- Méretkorlát (1,5 MB/oldal), időkorlát (8 mp/oldal), csak szöveges tartalom.
- A rate limit Cloudflare-en példányonként számol, ezért csak hozzávetőleges.
- A frontend minden külső szöveget `textContent`-ként szúr be (nincs `innerHTML`), a linkek csak `http(s)`-ek.

## Korlátok

- A kódok érvényességét a program nem ellenőrzi (ehhez a bolt pénztárát kellene végigjárni). A bizonyossági szint
  becslés.
- JavaScripttel betöltött tartalmat nem lát (nincs fej nélküli böngésző).
- A nagy kuponoldalak egy része (pl. a RetailMeNot) botvédelmet használ, ezért ezek a források gyakran hibával térnek
  vissza. Ez várható viselkedés, nem állítja le a keresést.

## Fájlok

```
public/              frontend (statikus, Cloudflare Pages kimeneti mappa)
  app.js             felület, élő frissítés
  lib/extract.js     kódjelöltek kinyerése, kedvezmény és lejárat felismerése
  lib/engine.js      oldalak feldolgozása és pontozás (böngészőben és Node-ban is)
  lib/site.js        bemenet normalizálása (domain, márka, origin)
  lib/decode.js      karakterkódolás
src/                 szerveroldal (Node és Cloudflare Workers is)
  api.js             /api/plan, /api/fetch, aláírás, gyorsítótár, rate limit
  plan.js            webes keresés, az átnézendő oldalak listája
  search.js          Brave API és DuckDuckGo HTML kereső
  net.js             biztonságos letöltés (SSRF, átirányítás, korlátok)
  engine.js          teljes keresés egy hívásban (tesztekhez)
functions/api/       Cloudflare Pages Function → src/api.js
server.js            Node-szerver → src/api.js
wrangler.toml        Cloudflare Pages beállítás
test/                node:test tesztek
```
