// A felhasználó által megadott oldal (domain vagy URL) normalizálása.

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);

export function normalizeSite(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new SiteError('Adj meg egy weboldalt (pl. notino.hu).');
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new SiteError('Érvénytelen cím.');
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.') || /^[\d.]+$/.test(host)) {
    throw new SiteError('Domain nevet adj meg (pl. pelda.hu), IP-cím nem megengedett.');
  }

  const domain = host.replace(/^www\./, '');
  const labels = domain.split('.');
  let brandIdx = labels.length - 2;
  if (labels.length >= 3 && SECOND_LEVEL.has(labels.at(-2)) && labels.at(-1).length === 2) {
    brandIdx = labels.length - 3;
  }
  const brand = labels[Math.max(0, brandIdx)];

  return { domain, brand, origin: `https://${host}` };
}

export class SiteError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SiteError';
    this.status = 400;
  }
}
