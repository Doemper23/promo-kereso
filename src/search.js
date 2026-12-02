// Webkereső-szolgáltatók. Mindegyik { url, title, snippet } listát ad vissza.
//  - Tavily (TAVILY_API_KEY), Serper / Google (SERPER_API_KEY), Brave (BRAVE_API_KEY): kulcsos, stabil.
//    Ha több kulcs is be van állítva, mindegyik fut, és a találatok összeadódnak.
//  - DuckDuckGo HTML: kulcs nélkül megy, de botvédelem miatt bármikor üres eredményt adhat.

import { fetchText } from './net.js';
import { decodeEntities } from '../public/lib/extract.js';

export async function braveSearch(query, { apiKey, count = 10, signal } = {}) {
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(count));
  const res = await fetchText(url.href, {
    signal,
    headers: { accept: 'application/json', 'x-subscription-token': apiKey },
  });
  if (res.status !== 200) throw new Error(`Brave HTTP ${res.status}`);
  const data = JSON.parse(res.body);
  return (data.web?.results ?? []).map((r) => ({
    url: r.url,
    title: stripTags(r.title ?? ''),
    snippet: stripTags([r.description, ...(r.extra_snippets ?? [])].filter(Boolean).join(' … ')),
  }));
}

// Tavily: a találatokhoz az oldal szövegéből vett hosszabb részletet ad (content), abban gyakran ott a kód.
export async function tavilySearch(query, { apiKey, signal } = {}) {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: 10 }),
  });
  if (res.status !== 200) throw new Error(`Tavily HTTP ${res.status}`);
  const data = await res.json();
  return (data.results ?? []).map((r) => ({
    url: r.url,
    title: stripTags(r.title ?? ''),
    snippet: stripTags(String(r.content ?? '').slice(0, 2000)),
  }));
}

export async function serperSearch(query, { apiKey, signal } = {}) {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ q: query, gl: 'hu', hl: 'hu', num: 10 }),
  });
  if (res.status !== 200) throw new Error(`Serper HTTP ${res.status}`);
  const data = await res.json();
  return (data.organic ?? []).map((r) => ({
    url: r.link,
    title: stripTags(r.title ?? ''),
    snippet: stripTags([r.snippet, ...(r.sitelinks ?? []).map((l) => l.title)].filter(Boolean).join(' … ')),
  }));
}

export async function duckDuckGoSearch(query, { signal } = {}) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=hu-hu`;
  const res = await fetchText(url, { signal });
  if (res.status !== 200) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  return parseDuckDuckGoHtml(res.body);
}

export function parseDuckDuckGoHtml(html) {
  const results = [];
  const blocks = html.split(/class="result\b/).slice(1);
  for (const b of blocks) {
    const a = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    if (!a) continue;
    let href = decodeEntities(a[1]);
    const uddg = /[?&]uddg=([^&]+)/.exec(href);
    if (uddg) href = decodeURIComponent(uddg[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    if (!/^https?:\/\//.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue; // hirdetés
    const snip = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(b);
    results.push({ url: href, title: stripTags(a[2]), snippet: stripTags(snip?.[1] ?? '') });
  }
  return results;
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/** A környezeti változók alapján választ szolgáltatót. */
export function defaultProviders(env = {}) {
  const providers = [];
  if (env.TAVILY_API_KEY) {
    providers.push({ name: 'tavily', search: (q, o) => tavilySearch(q, { ...o, apiKey: env.TAVILY_API_KEY }) });
  }
  if (env.SERPER_API_KEY) {
    providers.push({ name: 'serper', search: (q, o) => serperSearch(q, { ...o, apiKey: env.SERPER_API_KEY }) });
  }
  if (env.BRAVE_API_KEY) {
    providers.push({ name: 'brave', search: (q, o) => braveSearch(q, { ...o, apiKey: env.BRAVE_API_KEY }) });
  }
  // Ha van kulcsos kereső, a (gyakran blokkolt) DuckDuckGo csak lassítana és figyelmeztetést adna.
  if (!providers.length && env.DISABLE_DUCKDUCKGO !== '1') {
    providers.push({ name: 'duckduckgo', search: duckDuckGoSearch });
  }
  return providers;
}
