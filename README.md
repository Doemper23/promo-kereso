# Promó-kereső

Webapp, amely egy megadott webáruházhoz (pl. `notino.hu`) összegyűjti a neten található kupon-, promó- és
kedvezménykódokat, és megbízhatóság szerint rangsorolja őket.

Node.js ≥ 20, külső függőség nélkül.

## Indítás

```bash
npm start            # http://localhost:3000
npm test             # egység- és folyamattesztek, hálózat nélkül
```

Közvetlen link is működik: `http://localhost:3000/?site=notino.hu`.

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

| változó | alapérték | jelentés |
|---|---|---|
| `BRAVE_API_KEY` | – | Brave Search API-kulcs. **Erősen ajánlott**, lásd lent. |
| `DISABLE_DUCKDUCKGO` | – | `1` esetén kikapcsolja a kulcs nélküli DuckDuckGo-keresést |
| `PORT` | `3000` | |
| `DEADLINE_MS` | `20000` | egy keresés teljes időkerete |
| `MAX_PAGES` | `18` | legfeljebb ennyi külső oldalt tölt le keresésenként |
| `CACHE_MINUTES` | `30` | eredmény-gyorsítótár domainenként (`fresh=1` mellőzi) |
| `RATE_PER_MIN` | `10` | új (nem gyorsítótárazott) keresés IP-címenként percenként |
| `ALLOW_PRIVATE_HOSTS` | – | csak teszteléshez: engedi a belső címeket |

### Miért kell API-kulcs?

Kulcs nélkül a webes keresés a DuckDuckGo HTML-felületét olvassa. Ezt automatizált forgalomnál gyakran blokkolják,
ilyenkor a keresés csak az 1–2. pont forrásaira támaszkodik, és ezt a felület figyelmeztetésben jelzi. A Brave Search API
stabil. Az árazását és az ingyenes keretét a beállítás előtt ellenőrizd a Brave oldalán, mert ez változhat.

## API

`GET /api/search?site=<domain vagy URL>[&site_pages=0][&aggregators=0][&web=0][&fresh=1]`

```json
{
  "site": { "domain": "pelda.hu", "brand": "pelda", "origin": "https://www.pelda.hu" },
  "results": [{
    "code": "BLACK20", "score": 9.1, "confidence": "magas", "discount": "-20%",
    "expiry": "2026-12-31", "expired": false, "official": true, "sourceCount": 2,
    "sources": ["https://www.pelda.hu/", "…"], "contexts": [{ "text": "…", "url": "…" }]
  }],
  "sources": [{ "url": "…", "kind": "site|aggregator|search", "ok": true, "found": 3, "error": null }],
  "warnings": ["…"],
  "tookMs": 4210,
  "cached": false
}
```

## Biztonság

- **SSRF-védelem:** minden letöltés előtt (az átirányítások minden lépésénél is) DNS-feloldás, és nem kér le belső
  vagy privát címet (127/8, 10/8, 192.168/16, 169.254/16 stb.). Ismert korlát: DNS-rebinding ellen nem véd teljesen.
  Ha a szerver HTTP-proxy mögött fut, és nincs saját DNS-feloldása, a védelem minden kérést elutasít.
- Méretkorlát (1,5 MB/oldal), időkorlát (8 mp/oldal), csak szöveges tartalom.
- A frontend minden külső szöveget `textContent`-ként szúr be (nincs `innerHTML`), a linkek csak `http(s)`-ek.

## Korlátok

- A kódok érvényességét a program nem ellenőrzi (ehhez a bolt pénztárát kellene végigjárni). A bizonyossági szint
  becslés.
- JavaScripttel betöltött tartalmat nem lát (nincs fej nélküli böngésző).
- A nagy kuponoldalak egy része (pl. a RetailMeNot) botvédelmet használ, ezért ezek a források gyakran hibával térnek
  vissza. Ez várható viselkedés, nem állítja le a keresést.

## Felépítés

```
server.js          HTTP-szerver: statikus fájlok, /api/search, gyorsítótár, rate limit
lib/site.js        bemenet normalizálása (domain, márka, origin)
lib/net.js         biztonságos letöltés (SSRF, átirányítás, karakterkódolás, korlátok)
lib/search.js      Brave API és DuckDuckGo HTML kereső
lib/extract.js     kódjelöltek kinyerése, kedvezmény és lejárat felismerése
lib/engine.js      a teljes folyamat és a pontozás
public/            frontend (vanilla JS, világos és sötét téma, mobilbarát)
test/              node:test tesztek
```
