// Szerveroldali első lépés: webes keresés és az átnézendő oldalak listája.
// Kevés CPU-t használ, ezért Cloudflare Functionben is elfér a kérésenkénti keretben.

import { normalizeSite } from '../public/lib/site.js';
import { extractFromText } from '../public/lib/extract.js';
import { mentions } from '../public/lib/engine.js';

// Az oldal saját aloldalai, ahol akciós kód szokott lenni.
export const SITE_PATHS = ['/', '/akciok', '/kuponok', '/promo', '/sale', '/deals'];

// Kuponoldalak, amelyek URL-je a domainből képezhető. Sok közülük botvédelmet használ,
// ezért ezek hibái várhatók, és nem állítják le a keresést.
const AGGREGATORS = [
  (d) => `https://couponfollow.com/site/${d}`,
  (d) => `https://www.retailmenot.com/view/${d}`,
  (d) => `https://www.dealspotr.com/promo-codes/${d}`,
];

const QUERIES = [
  (s) => `${s.domain} kuponkód`,
  (s) => `${s.brand} kedvezménykód ${new Date().getFullYear()}`,
  (s) => `${s.domain} promo code`,
  (s) => `${s.domain} coupon code`,
];

// Olyan oldalak, ahonnan HTML-letöltéssel nem jön kód (videó, közösségi média).
const SKIP_HOSTS =
  /(^|\.)(youtube\.com|youtu\.be|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com|pinterest\.\w+|linkedin\.com)$/i;

export async function buildPlan(input, opts = {}) {
  const site = normalizeSite(input);
  const {
    providers = [],
    includeSite = true,
    includeAggregators = true,
    includeSearch = true,
    maxPages = 18,
    searchTimeoutMs = 7000,
  } = opts;

  const candidates = [];
  const snippetHits = [];
  const warnings = [];

  if (includeSite) for (const p of SITE_PATHS) candidates.push({ url: site.origin + p, kind: 'site' });
  if (includeAggregators) for (const tpl of AGGREGATORS) candidates.push({ url: tpl(site.domain), kind: 'aggregator' });

  if (includeSearch) {
    if (!providers.length) warnings.push('Nincs bekapcsolt webkereső.');
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(new Error('keresési időkorlát')), searchTimeoutMs);
    const done = await Promise.all(
      providers.flatMap((p) =>
        QUERIES.map((q) => q(site)).map(async (query) => {
          try {
            return { provider: p.name, results: await p.search(query, { signal: budget.signal }) };
          } catch (e) {
            return { provider: p.name, results: [], error: e?.message || String(e) };
          }
        }),
      ),
    );
    clearTimeout(timer);

    const perProvider = new Map();
    for (const r of done) {
      const agg = perProvider.get(r.provider) ?? { results: 0, errors: new Set() };
      agg.results += r.results.length;
      if (r.error) agg.errors.add(r.error);
      perProvider.set(r.provider, agg);

      for (const item of r.results) {
        let host;
        try {
          host = new URL(item.url).hostname;
        } catch {
          continue;
        }
        if (SKIP_HOSTS.test(host) || /\.pdf($|\?)/i.test(item.url)) continue;
        candidates.push({ url: item.url, kind: 'search', title: item.title });
        if (item.snippet) {
          const relevant = mentions(`${item.title} ${item.snippet}`, site);
          for (const c of extractFromText(item.snippet, site)) {
            snippetHits.push({
              ...c,
              evidence: c.evidence === 'nearby' ? 'nearby' : 'snippet',
              kind: 'snippet',
              url: item.url,
              relevant,
            });
          }
        }
      }
    }
    for (const [name, a] of perProvider) {
      if (!a.results) {
        warnings.push(
          `${name}: nem adott találatot${a.errors.size ? ` (${[...a.errors].join('; ')})` : ''}.` +
            (name === 'duckduckgo' ? ' A kulcs nélküli keresést gyakran blokkolják, Brave API-kulccsal megbízhatóbb.' : ''),
        );
      }
    }
  }

  // Duplikátumok kiszűrése; idegen hosztonként legfeljebb 2 oldal.
  const seen = new Set();
  const perHost = new Map();
  const targets = [];
  let external = 0;
  for (const t of candidates) {
    const key = t.url.replace(/#.*$/, '').replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    if (t.kind !== 'site') {
      const host = new URL(t.url).hostname;
      const n = perHost.get(host) ?? 0;
      if (n >= 2 || external >= maxPages) continue;
      perHost.set(host, n + 1);
      external++;
    }
    targets.push(t);
  }

  return { site, targets, snippetHits, warnings };
}
