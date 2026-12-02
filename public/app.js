import { runPlan } from './lib/engine.js';
import { decodeBody } from './lib/decode.js';

const $ = (s) => document.querySelector(s);
const form = $('#form');
const input = $('#site');
const btn = $('#go');
const statusEl = $('#status');
const warnEl = $('#warnings');
const resultsEl = $('#results');
const sourcesEl = $('#sources');
const sourceList = $('#source-list');
const recentEl = $('#recent');

const RECENT_KEY = 'promo-kereso:recent';

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) n.append(c);
  return n;
}

function loadRecent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? [];
  } catch {
    return [];
  }
}
function saveRecent(domain) {
  try {
    const list = [domain, ...loadRecent().filter((d) => d !== domain)].slice(0, 8);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {}
  renderRecent();
}
function renderRecent() {
  const list = loadRecent();
  recentEl.hidden = !list.length;
  recentEl.replaceChildren(
    ...list.map((d) => el('button', { type: 'button', onclick: () => { input.value = d; form.requestSubmit(); } }, d)),
  );
}

function highlight(text, code) {
  const frag = document.createDocumentFragment();
  const i = text.toUpperCase().indexOf(code.toUpperCase());
  if (i < 0) {
    frag.append(text);
    return frag;
  }
  frag.append(text.slice(0, i), el('mark', {}, text.slice(i, i + code.length)), text.slice(i + code.length));
  return frag;
}

function hostOf(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
}

function safeHref(u) {
  return /^https?:\/\//i.test(u) ? u : '#';
}

function renderResult(r) {
  const copyBtn = el('button', { class: 'copy', type: 'button' }, 'Másolás');
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(r.code);
      copyBtn.textContent = 'Másolva ✓';
    } catch {
      copyBtn.textContent = 'Nem sikerült';
    }
    setTimeout(() => (copyBtn.textContent = 'Másolás'), 1500);
  });

  const tags = [el('span', { class: `tag ${r.confidence}`, title: `pontszám: ${r.score}` }, `${r.confidence} bizonyosság`)];
  if (r.discount) tags.push(el('span', { class: 'tag neutral' }, r.discount));
  if (r.official) tags.push(el('span', { class: 'tag neutral' }, 'az oldalon'));
  if (r.expiry) tags.push(el('span', { class: 'tag neutral' }, `${r.expired ? 'lejárt' : 'lejár'}: ${r.expiry}`));
  tags.push(el('span', { class: 'tag neutral' }, `${r.sourceCount} forrás`));

  const ctx = r.contexts[0];
  return el(
    'article',
    { class: `card${r.expired ? ' expired' : ''}` },
    el('div', { class: 'head' }, el('span', { class: 'code' }, r.code), copyBtn, el('div', { class: 'tags' }, tags)),
    ctx ? el('p', { class: 'ctx' }, highlight(ctx.text, r.code)) : null,
    el(
      'div',
      { class: 'links' },
      r.sources.slice(0, 4).flatMap((u, i) => [
        i ? ' · ' : '',
        el('a', { href: safeHref(u), target: '_blank', rel: 'noopener noreferrer nofollow' }, hostOf(u)),
      ]),
    ),
  );
}

function renderSources(sources) {
  sourcesEl.hidden = !sources.length;
  const label = { site: 'saját oldal', aggregator: 'kuponoldal', search: 'keresési találat' };
  sourceList.replaceChildren(
    ...sources.map((s) =>
      el(
        'li',
        {},
        el('span', { class: s.ok ? 'ok' : 'bad' }, s.ok ? '✓ ' : '✗ '),
        el('a', { href: safeHref(s.url), target: '_blank', rel: 'noopener noreferrer nofollow' }, s.url),
        ` (${label[s.kind] ?? s.kind}${s.ok ? `, ${s.found} jelölt` : ''}${s.error ? `, ${s.error}` : ''}${s.note ? `, ${s.note}` : ''})`,
      ),
    ),
  );
}

let current = null; // a futó keresés AbortControllere

async function fetchPage(t, { signal }) {
  const qs = new URLSearchParams({ url: t.url, exp: t.exp, sig: t.sig });
  const r = await fetch(`/api/fetch?${qs}`, { signal });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  const bytes = new Uint8Array(await r.arrayBuffer());
  return {
    url: r.headers.get('x-final-url') || t.url,
    status: Number(r.headers.get('x-upstream-status')) || 200,
    body: decodeBody(bytes, r.headers.get('x-upstream-type')),
  };
}

let showLow = false; // az alacsony bizonyosságú találatok alapból rejtve

function renderResults(results, finished) {
  const main = results.filter((r) => r.confidence !== 'alacsony');
  const low = results.filter((r) => r.confidence === 'alacsony');
  const nodes = main.map(renderResult);
  if (low.length) {
    if (showLow) nodes.push(...low.map(renderResult));
    nodes.push(
      el(
        'button',
        {
          type: 'button',
          class: 'more',
          onclick: () => {
            showLow = !showLow;
            renderResults(results, finished);
          },
        },
        showLow ? 'Alacsony bizonyosságú találatok elrejtése' : `${low.length} alacsony bizonyosságú találat mutatása`,
      ),
    );
  }
  if (!main.length && finished) {
    nodes.unshift(
      el(
        'p',
        { class: 'empty' },
        low.length
          ? 'Biztos találat nincs, csak bizonytalan jelöltek.'
          : 'Nem találtam kódot. Lehet, hogy most nincs nyilvános kód ehhez az oldalhoz.',
      ),
    );
  }
  resultsEl.replaceChildren(...nodes);
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const site = input.value.trim();
  if (!site) return;

  current?.abort();
  showLow = false;
  const ctrl = (current = new AbortController());
  const params = new URLSearchParams({ site });
  if (!$('#opt-site').checked) params.set('site_pages', '0');
  if (!$('#opt-web').checked) params.set('web', '0');
  if ($('#opt-fresh').checked) params.set('fresh', '1');

  const started = performance.now();
  btn.disabled = true;
  statusEl.hidden = false;
  statusEl.textContent = 'Keresés a weben…';
  warnEl.hidden = true;
  resultsEl.replaceChildren();
  sourcesEl.hidden = true;

  try {
    const res = await fetch(`/api/plan?${params}`, { signal: ctrl.signal });
    const plan = await res.json();
    if (!res.ok) throw new Error(plan.error || `HTTP ${res.status}`);
    saveRecent(plan.site.domain);

    if (plan.warnings.length) {
      warnEl.hidden = false;
      warnEl.replaceChildren(...plan.warnings.map((w) => el('p', {}, w)));
    }

    let pending = null;
    const { results, sources } = await runPlan(plan, {
      fetchPage,
      signal: ctrl.signal,
      concurrency: 5,
      deadlineMs: 30000,
      onProgress: (p) => {
        statusEl.textContent = `Oldalak átnézése: ${p.done}/${p.total} · eddig ${p.results.length} kódjelölt`;
        pending = p.results;
        requestAnimationFrame(() => {
          if (pending && current === ctrl) renderResults(pending, false);
          pending = null;
        });
      },
    });
    if (current !== ctrl) return;

    const ok = sources.filter((s) => s.ok).length;
    statusEl.textContent =
      `${plan.site.domain}: ${results.filter((r) => r.confidence !== 'alacsony').length} kód ` +
      `(+${results.filter((r) => r.confidence === 'alacsony').length} bizonytalan), ${ok}/${sources.length} forrásból, ` +
      `${((performance.now() - started) / 1000).toFixed(1)} mp${plan.cached ? ' (keresési találatok gyorsítótárból)' : ''}.`;
    renderResults(results, true);
    renderSources(sources);
  } catch (e) {
    if (current === ctrl) statusEl.textContent = `Hiba: ${e.message}`;
  } finally {
    if (current === ctrl) btn.disabled = false;
  }
});

renderRecent();
const q = new URLSearchParams(location.search).get('site');
if (q) {
  input.value = q;
  form.requestSubmit();
}
