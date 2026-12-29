/** URLs of the app, both ways. No DOM. */

export function parseRoute({ pathname, search = '' }) {
  if (pathname === '/') return { name: 'library' };
  if (pathname === '/owner') return { name: 'owner' };
  const match = /^\/s\/([^/]+)(\/read)?\/?$/.exec(pathname);
  if (!match) return { name: 'lost' };
  const id = decode(match[1]);
  if (!match[2]) return { name: 'series', id };
  const query = new URLSearchParams(search);
  const page = Number.parseInt(query.get('p') ?? '', 10);
  return {
    name: 'reader',
    id,
    chapterUrl: query.get('c') || null,
    startPage: page >= 1 ? page - 1 : null,
  };
}

export const seriesPath = (id) => `/s/${encodeURIComponent(id)}`;

/** Without a chapter the reader resumes; without a page it opens the chapter where it was left. */
export function readerPath(id, chapterUrl, page) {
  const query = new URLSearchParams();
  if (chapterUrl) query.set('c', chapterUrl);
  if (chapterUrl && page != null) query.set('p', String(page + 1));
  return `${seriesPath(id)}/read${query.size ? `?${query}` : ''}`;
}

/** The passcode in an address like /#key=1234, or null. */
export function keyInHash(hash) {
  const match = /^#key=(.+)$/.exec(hash);
  return match ? decode(match[1]) : null;
}

/** The first web link in pasted text, or null. Accepts a bare address such as xkcd.com/1. */
export function linkIn(text) {
  const trimmed = text.trim();
  const found = /https?:\/\/[^\s<>"]+/i.exec(trimmed)?.[0]
    ?? (/^[^\s/@:]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(trimmed) ? `https://${trimmed}` : null);
  return found && isWebUrl(found) ? found : null;
}

export function isWebUrl(value) {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Whether two links lead to the same page, give or take http, www, a final slash and #. */
export function sameUrl(a, b) {
  return a === b || plain(a) === plain(b);
}

function plain(value) {
  try {
    const url = new URL(value);
    return url.host.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '') + url.search;
  } catch {
    return value;
  }
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
