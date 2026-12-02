// Böngészőben és szerveren is futó rész: a letöltött oldalak feldolgozása és a pontozás.
// Hálózatot nem használ közvetlenül, a letöltést a hívó adja át (fetchPage).

import { extractFromHtml, detectDiscount, detectExpiry } from './extract.js';

const WEIGHT = { attribute: 4, json: 3, keyword: 3, snippet: 2.5, nearby: 1.5 };
const KIND_BONUS = { site: 2, aggregator: 0.5, search: 0, snippet: 0 };

export function mentions(text, site) {
  const t = text.toLowerCase();
  return t.includes(site.domain) || t.includes(site.brand.toLowerCase());
}

/**
 * Letölti és feldolgozza a terv oldalait.
 * @param plan {site, targets: [{url, kind, title, sig?}], snippetHits: [...]}
 * @param opts {fetchPage(target, {signal}) -> {url, status, body}, concurrency, deadlineMs, onProgress}
 */
export async function runPlan(plan, opts) {
  const { site } = plan;
  const { fetchPage, concurrency = 5, deadlineMs = 25000, onProgress, signal } = opts;
  const hits = [...(plan.snippetHits ?? [])];
  const sources = [];
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('határidő')), deadlineMs);
  const onOuterAbort = () => deadline.abort(signal.reason);
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  let done = 0;

  try {
    await mapLimit(plan.targets, concurrency, async (t) => {
      const src = { url: t.url, kind: t.kind, title: t.title ?? null, ok: false, found: 0 };
      sources.push(src);
      if (deadline.signal.aborted) {
        src.error = 'kimaradt (időkorlát)';
      } else {
        try {
          const res = await fetchPage(t, { signal: deadline.signal });
          src.status = res.status;
          if (res.status >= 400) {
            src.error = `HTTP ${res.status}`;
          } else {
            const { candidates, text } = extractFromHtml(res.body, site);
            src.ok = true;
            src.title ??= /<title[^>]*>([^<]{0,140})/i.exec(res.body)?.[1]?.trim() ?? null;
            // Idegen oldalon csak akkor számítanak a kódok, ha az oldal említi a boltot.
            const relevant = t.kind === 'site' || mentions(text.slice(0, 200_000), site);
            if (!relevant) src.note = 'nem említi az oldalt';
            // A bolt saját oldalán (akciós címkék, terméknevek) a puszta közelség túl sok zajt ad.
            const kept = t.kind === 'site' ? candidates.filter((c) => c.evidence !== 'nearby') : candidates;
            for (const c of kept) hits.push({ ...c, kind: t.kind, url: res.url, relevant });
            src.found = kept.length;
          }
        } catch (e) {
          src.error = e?.message || String(e);
        }
      }
      done++;
      onProgress?.({ done, total: plan.targets.length, results: score(hits, site), sources });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
  return { results: score(hits, site), sources };
}

export function score(hits, site, today = new Date().toISOString().slice(0, 10)) {
  const byCode = new Map();
  for (const h of hits) {
    if (!h.relevant) continue;
    const key = h.code.toUpperCase();
    const e = byCode.get(key) ?? { variants: new Map(), perSource: new Map(), contexts: [], kinds: new Set(), strong: false };
    if (h.evidence !== 'nearby') e.strong = true;
    e.variants.set(h.code, (e.variants.get(h.code) ?? 0) + 1);
    const w = WEIGHT[h.evidence] + KIND_BONUS[h.kind] + (mentions(h.context, site) ? 1 : 0);
    e.perSource.set(h.url, Math.max(e.perSource.get(h.url) ?? 0, w));
    e.kinds.add(h.kind);
    if (e.contexts.length < 3 && !e.contexts.some((c) => c.text === h.context)) {
      e.contexts.push({ text: h.context, url: h.url });
    }
    byCode.set(key, e);
  }

  const results = [];
  for (const [, e] of byCode) {
    // Csak közelségi jel egyetlen forrásból: valószínűleg zaj.
    if (!e.strong && e.perSource.size < 2) continue;
    const code = [...e.variants.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const weights = [...e.perSource.values()].sort((a, b) => b - a);
    // A legerősebb forrás teljes súllyal, a további független források csökkenő súllyal.
    let s = weights.reduce((acc, w, i) => acc + w * (i === 0 ? 1 : 0.6 / i), 0);
    // Csak a kód közvetlen környezete számít, hogy a szomszédos kódok adatai ne keveredjenek.
    const near = e.contexts.map((c) => localWindow(c.text, code)).join(' ');
    const discount = e.contexts.map((c) => nearestDiscount(c.text, code)).find(Boolean) ?? null;
    const expiry = detectExpiry(near);
    const expired = Boolean(expiry && expiry < today);
    if (discount) s += 1;
    if (expired) s -= 2;
    results.push({
      code,
      score: Math.round(s * 10) / 10,
      confidence: s >= 8 ? 'magas' : s >= 4.5 ? 'közepes' : 'alacsony',
      discount,
      expiry,
      expired,
      official: e.kinds.has('site'),
      sourceCount: e.perSource.size,
      sources: [...e.perSource.keys()],
      contexts: e.contexts,
    });
  }
  return results.filter((r) => r.score >= 2.5).sort((a, b) => b.score - a.score).slice(0, 40);
}

function nearestDiscount(ctx, code) {
  const i = ctx.toUpperCase().indexOf(code.toUpperCase());
  const center = i < 0 ? ctx.length / 2 : i + code.length / 2;
  const from = Math.max(0, Math.floor(center - 80));
  return detectDiscount(ctx.slice(from, Math.ceil(center + 80)), center - from);
}

function localWindow(ctx, code, radius = 60) {
  let i = ctx.toUpperCase().indexOf(code.toUpperCase());
  if (i < 0) i = Math.floor(ctx.length / 2);
  return ctx.slice(Math.max(0, i - radius), i + code.length + radius);
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}
