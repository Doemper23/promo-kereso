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

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const site = input.value.trim();
  if (!site) return;

  const params = new URLSearchParams({ site });
  if (!$('#opt-site').checked) params.set('site_pages', '0');
  if (!$('#opt-agg').checked) params.set('aggregators', '0');
  if (!$('#opt-web').checked) params.set('web', '0');
  if ($('#opt-fresh').checked) params.set('fresh', '1');

  btn.disabled = true;
  statusEl.hidden = false;
  statusEl.textContent = 'Keresés folyamatban… (akár 20 másodperc is lehet)';
  warnEl.hidden = true;
  resultsEl.replaceChildren();
  sourcesEl.hidden = true;

  try {
    const res = await fetch(`/api/search?${params}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    saveRecent(data.site.domain);
    const ok = data.sources.filter((s) => s.ok).length;
    statusEl.textContent =
      `${data.site.domain}: ${data.results.length} kódjelölt, ${ok}/${data.sources.length} forrásból, ` +
      `${(data.tookMs / 1000).toFixed(1)} mp${data.cached ? ' (gyorsítótárból)' : ''}.`;

    if (data.warnings.length) {
      warnEl.hidden = false;
      warnEl.replaceChildren(...data.warnings.map((w) => el('p', {}, w)));
    }

    resultsEl.replaceChildren(
      ...(data.results.length
        ? data.results.map(renderResult)
        : [el('p', { class: 'empty' }, 'Nem találtam kódot. Próbáld később, vagy kapcsold be a webes keresést API-kulccsal.')]),
    );
    renderSources(data.sources);
  } catch (e) {
    statusEl.textContent = `Hiba: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
});

renderRecent();
const q = new URLSearchParams(location.search).get('site');
if (q) {
  input.value = q;
  form.requestSubmit();
}
