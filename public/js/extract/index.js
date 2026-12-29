import { findChapters } from './chapters.js';
import { clean, meta } from './dom.js';
import { findSeriesLink, findTurn } from './links.js';
import { makeLabel, parseBareUrl, parseUrl } from './number.js';
import { findPages } from './pages.js';
import { guessReading } from './reading.js';
import { findCover, isChallenge, whyUnreadable } from './reason.js';
import { scriptPages } from './scripts.js';
import { chapterName, readTitles, titleOfChapterPage, titleOfSeriesPage } from './titles.js';
import { LinkError, baseOf, canonicalUrl, isHome, isWebtoon, normalizeUrl, resolve, sameSite, urlKey, withoutHash } from './url.js';

export { LinkError, guessReading, normalizeUrl };

const browserParse = (html) => new DOMParser().parseFromString(html, 'text/html');

/** Pages from the markup, or from a script when the markup shows only some of them. */
function choosePages(doc, url, base, parse) {
  const shown = findPages(doc, url, base, parse);
  const listed = scriptPages(doc, base);
  if (listed.length <= shown.length) return shown;
  const inList = new Set(listed.map((page) => page.src));
  if (!shown.every((page) => inList.has(page.src))) return shown;
  const sizes = new Map(shown.map((page) => [page.src, page]));
  return listed.map((page) => sizes.get(page.src) ?? page);
}

/** A plain number in the address is a chapter number only when the neighbours count on from it. */
function bareNumber(url, turns) {
  const own = parseBareUrl(url);
  const near = turns.map((turn) => turn && parseBareUrl(turn));
  const counts = near.some((other) => other && own && other.series === own.series && Math.abs(other.number - own.number) <= 2);
  return counts ? own.number : null;
}

/** A home page that shows the latest chapter says which one it is in its og:url. */
function ownUrl(doc, pageUrl) {
  const stated = resolve(meta(doc, 'og:url'), pageUrl);
  const names = isHome(pageUrl) && stated && sameSite(stated, pageUrl) && (parseUrl(stated) || parseBareUrl(stated));
  return withoutHash(names ? stated : pageUrl);
}

function read(html, pageUrl, parse) {
  const doc = parse(html);
  const url = ownUrl(doc, pageUrl);
  const base = baseOf(doc, url);
  const titles = readTitles(doc);
  const documentTitle = clean(`${titles.page} ${titles.social}`);

  const page = {
    url, kind: 'unreadable', seriesTitle: '', seriesUrl: null, label: '', number: null,
    coverUrl: null, pages: [], chapters: [], prevUrl: null, nextUrl: null, reason: null,
  };
  if (isChallenge(doc)) return { page: { ...page, reason: 'challenge' }, documentTitle };

  const pages = choosePages(doc, url, base, parse);
  const chapters = findChapters(doc, url, base);
  const coverOf = (seriesTitle) => findCover(doc, (href) => resolve(href, base), seriesTitle);

  const fromUrl = parseUrl(url);
  const listsItself = chapters.some((chapter) => urlKey(chapter.url) === urlKey(url));
  if (!fromUrl && !listsItself && chapters.length) {
    const seriesTitle = titleOfSeriesPage(titles, url);
    const own = canonicalUrl(doc, url);
    return {
      page: {
        ...page, url: own, kind: 'series', seriesTitle, seriesUrl: own, label: seriesTitle, chapters,
        coverUrl: coverOf(seriesTitle),
      },
      documentTitle,
    };
  }

  let seriesTitle = titleOfChapterPage(titles, url, '');
  const link = findSeriesLink(doc, url, base, seriesTitle);
  if (link?.text) seriesTitle = titleOfChapterPage(titles, url, link.text);
  page.seriesTitle = seriesTitle;
  page.coverUrl = coverOf(seriesTitle);
  page.seriesUrl = link?.url ?? null;

  // A menu of chapters may start with a link to the series itself.
  const chaptersOnly = chapters.filter((chapter) => !link || urlKey(chapter.url) !== urlKey(link.url));
  const position = chaptersOnly.findIndex((chapter) => urlKey(chapter.url) === urlKey(url));
  page.chapters = chaptersOnly;
  page.prevUrl = findTurn(doc, url, base, 'prev', page.seriesUrl) ?? chaptersOnly[position - 1]?.url ?? null;
  page.nextUrl = findTurn(doc, url, base, 'next', page.seriesUrl) ?? chaptersOnly[position + 1]?.url ?? null;

  const { mark, title } = chapterName(titles, seriesTitle);
  const listed = chaptersOnly[position];
  const number = mark?.number ?? fromUrl?.number ?? listed?.number ?? bareNumber(url, [page.prevUrl, page.nextUrl]);
  const word = mark?.word ?? fromUrl?.word ?? '';
  page.number = number;
  page.label = makeLabel({ word: number == null ? '' : word, number, part: mark?.part, title }) || listed?.label || seriesTitle;

  // One or two pictures on a page that nothing marks as a chapter are a cover or an article.
  const isChapter = number != null || page.prevUrl || page.nextUrl || pages.length >= 3;
  if (pages.length && isChapter) Object.assign(page, { kind: 'chapter', pages });
  else page.reason = whyUnreadable(doc, url);
  return { page, documentTitle, sure: link?.sure ?? false };
}

/** @returns {Extracted} see docs/CONTRACT.md */
export function extractPage(html, url, { parse = browserParse } = {}) {
  return read(html, url, parse).page;
}

const REASONS = new Set(['bad-link', 'not-found', 'blocked', 'unreachable']);

async function fetchAndRead(url, { fetchPage, parse = browserParse }) {
  if (isWebtoon(url)) throw new LinkError('webtoon', url);
  let response;
  try {
    response = await fetchPage(url);
  } catch (error) {
    const code = error?.reason ?? error?.code;
    if (REASONS.has(code)) throw new LinkError(code, url);
    // Being offline, signed out or cancelled says nothing about the link, so it passes through.
    if (code || error?.name === 'AbortError') throw error;
    throw new LinkError('unreachable', url);
  }
  return read(response.html, response.finalUrl || url, parse);
}

export async function loadChapter(link, options = {}) {
  const url = normalizeUrl(link);
  const { page } = await fetchAndRead(url, options);
  if (page.kind !== 'chapter') throw new LinkError(page.reason ?? 'no-images', url);
  // The address asked for is the one progress is saved under, even after a redirect.
  return { ...page, url };
}

/** The chapter list, in order, with the opened chapter in it exactly once. */
function withChapter(chapters, chapter) {
  if (chapters.some((item) => urlKey(item.url) === urlKey(chapter.url))) return chapters;
  const own = { url: chapter.url, label: chapter.label, number: chapter.number };
  const after = chapter.number == null ? -1 : chapters.findIndex((item) => item.number != null && item.number > chapter.number);
  return after < 0 ? [...chapters, own] : chapters.toSpliced(after, 0, own);
}

const sameSeries = (list, chapter) => {
  const series = parseUrl(chapter.url);
  return list.some(({ url }) => urlKey(url) === urlKey(chapter.url)
    || (series && !series.opaque && series.series.length > 1 && parseUrl(url)?.series === series.series));
};

/** Sites with long lists show one part at a time, which leaves most numbers out. */
function looksPartial(chapters) {
  const numbers = new Set(chapters.map(({ number }) => number).filter((number) => number != null));
  return numbers.size > 1 && numbers.size < 0.6 * Math.max(...numbers);
}

/** A chapter page often has the whole list, in a menu, where the series page has only a part. */
async function wholeList(chapters, options) {
  if (!looksPartial(chapters)) return chapters;
  try {
    const { page } = await fetchAndRead(chapters.at(-1).url, options);
    const known = new Set(page.chapters.map(({ url }) => urlKey(url)));
    return chapters.every(({ url }) => known.has(urlKey(url))) ? page.chapters : chapters;
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    return chapters;
  }
}

export async function openLink(link, options = {}) {
  const opened = await fetchAndRead(normalizeUrl(link), options);
  const { page } = opened;
  if (page.kind === 'unreadable') throw new LinkError(page.reason, page.url);
  if (page.kind === 'series') {
    const guess = guessReading({ pages: [], url: page.url, title: opened.documentTitle });
    const chapters = await wholeList(page.chapters, options);
    return {
      series: { sourceUrl: page.url, title: page.seriesTitle, coverUrl: page.coverUrl, ...guess, chapters },
      chapter: null,
    };
  }

  // The series page is read even when the chapter page has a list: that list may be partial,
  // and the series must be stored under the same address as when its own link is pasted.
  let listing = null;
  if (page.seriesUrl) {
    try {
      const found = await fetchAndRead(page.seriesUrl, options);
      if (found.page.kind === 'series' && sameSeries(found.page.chapters, page)) listing = found;
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
    }
  }

  const longest = [listing?.page.chapters ?? [], page.chapters].sort((a, b) => b.length - a.length)[0];
  const chapters = withChapter(longest, page);
  // The list's spelling of an address wins, so that looking a chapter up by address works.
  const spelling = new Map(chapters.map((item) => [urlKey(item.url), item.url]));
  const spell = (url) => url && (spelling.get(urlKey(url)) ?? url);
  const at = chapters.findIndex((item) => urlKey(item.url) === urlKey(page.url));
  const chapter = {
    ...page,
    url: spell(page.url),
    seriesTitle: listing?.page.seriesTitle || page.seriesTitle,
    prevUrl: spell(page.prevUrl) ?? chapters[at - 1]?.url ?? null,
    nextUrl: spell(page.nextUrl) ?? chapters[at + 1]?.url ?? null,
  };

  const sourceUrl = listing?.page.url ?? (opened.sure ? page.seriesUrl : chapter.url);
  const title = clean(`${opened.documentTitle} ${listing?.documentTitle ?? ''}`);
  const series = {
    sourceUrl,
    title: chapter.seriesTitle,
    coverUrl: listing?.page.coverUrl ?? page.coverUrl,
    ...guessReading({ pages: page.pages, url: `${page.url} ${sourceUrl}`, title }),
    chapters,
  };
  return { series, chapter };
}
