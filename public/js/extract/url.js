export class LinkError extends Error {
  constructor(reason, url) {
    super(`${reason}: ${url}`);
    this.name = 'LinkError';
    this.reason = reason;
    this.url = url;
  }
}

const TRACKING = /^(utm_\w+|fbclid|gclid|ref|ref_src)$/i;

export function normalizeUrl(input) {
  const text = String(input ?? '').trim();
  let url;
  try {
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d+(\/|$)/.test(text);
    url = new URL(hasScheme ? text : `https://${text.replace(/^\/+/, '')}`);
  } catch {
    throw new LinkError('bad-link', text);
  }
  const validHost = url.hostname.includes('.') || url.hostname.startsWith('[');
  if (!/^https?:$/.test(url.protocol) || !validHost) throw new LinkError('bad-link', text);
  url.hash = '';
  return url.href;
}

/** Absolute http(s) URL, or null for dead links such as "#" and "javascript:". */
export function resolve(href, base) {
  const text = (href ?? '').trim();
  if (!text || text.startsWith('#')) return null;
  try {
    const url = new URL(text, base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** A parsed document has no usable base of its own, so work it out from the page URL. */
export function baseOf(doc, url) {
  return resolve(doc.querySelector('base[href]')?.getAttribute('href'), url) ?? url;
}

export function withoutHash(url) {
  return url.split('#')[0];
}

const bareHost = (url) => url.hostname.toLowerCase().replace(/^www\./, '');

/** WEBTOON's images load on its own pages only, so there is nothing to show here. */
export const isWebtoon = (href) => /(^|\.)webtoons\.com$/.test(bareHost(new URL(href)));

/** Two URLs with the same key are the same page. */
export function urlKey(href) {
  const url = new URL(href);
  const query = [...url.searchParams].filter(([name]) => !TRACKING.test(name)).sort();
  const path = url.pathname.replace(/\/+$/, '');
  return bareHost(url) + path + (query.length ? `?${new URLSearchParams(query)}` : '');
}

export function sameSite(a, b) {
  const [x, y] = [bareHost(new URL(a)), bareHost(new URL(b))];
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

export function segments(href) {
  return new URL(href).pathname.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

export const isHome = (href) => segments(href).length === 0 && !new URL(href).search;

/**
 * The address a series is stored under. The page's own canonical link is trusted only when it
 * names the same path, because some sites point every page's canonical link at the home page.
 */
export function canonicalUrl(doc, url) {
  const link = doc.querySelector('link[rel="canonical"]')?.getAttribute('href');
  const canonical = resolve(link, baseOf(doc, url));
  const samePath = (a, b) => urlKey(a).split('?')[0] === urlKey(b).split('?')[0];
  if (canonical && !new URL(url).search && samePath(canonical, url)) return withoutHash(canonical);

  const clean = new URL(withoutHash(url));
  for (const name of [...clean.searchParams.keys()]) {
    if (TRACKING.test(name)) clean.searchParams.delete(name);
  }
  return clean.href;
}
