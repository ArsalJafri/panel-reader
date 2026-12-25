import { clean, meta, names, textOf } from './dom.js';
import { segments } from './url.js';
import { parseText, parseUrl, trimEdges } from './number.js';

const GENERIC = /^(comics?|web ?comics?|manga|manhwa|manhua|webtoons?|series|titles?|archives?|(all )?(chapters?|episodes?)( list)?|home( ?page)?|library|index|read(er)?|latest( updates?)?|page \d+|\d+)$/i;
const SEPARATOR = /\s+[-–—|»•·:]\s+|\s*\|\s*/;
const TAIL = /\s+(?:(?:manga|manhwa|manhua|webtoon|comics?)\s+)?(?:read\s+)?online(?:\s+(?:for\s+)?free)?$|\s+(?:manga|manhwa|manhua)$/i;

export const isGeneric = (text) => GENERIC.test(clean(text).replace(/[:.!]+$/, ''));

/** "Read Kagurabachi Manga Online" is really "Kagurabachi". */
export function cleanTitle(text) {
  let title = trimEdges(text);
  const shorter = title.replace(TAIL, '');
  if (/^read\s/i.test(title) && (shorter !== title || /\b(manga|manhwa|manhua)\b/i.test(title))) {
    title = shorter.replace(/^read\s+/i, '');
  } else title = shorter;
  return trimEdges(title);
}

export const slugify = (text) => clean(text).toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

function headings(doc) {
  const found = [];
  for (const h1 of doc.querySelectorAll('h1')) {
    const inHeader = names(h1).some((name) => /(^|-)(site|logo)(-|$)/.test(name)) || h1.closest('header')?.parentElement?.tagName === 'BODY';
    if (inHeader) continue;
    const copy = h1.cloneNode(true);
    for (const el of copy.querySelectorAll('[class*="badge"], script, style')) el.remove();
    if (textOf(copy)) found.push(textOf(copy));
  }
  return found;
}

/** The words a page uses for itself, most precise first. */
export function readTitles(doc) {
  const site = meta(doc, 'og:site_name');
  // Not doc.title: that is computed by the browser and missing in some parsers.
  const page = textOf(doc.querySelector('head title') ?? doc.querySelector('title'));
  return { headings: headings(doc), social: meta(doc, 'og:title'), page, site };
}

/** Drops the site's own name from either end of a page title. */
function withoutSite(text, site) {
  if (!site || text === site) return text;
  if (text.endsWith(site)) return trimEdges(text.slice(0, -site.length));
  if (text.startsWith(site) && /^\s*[-–—|:»]/.test(text.slice(site.length))) return trimEdges(text.slice(site.length));
  return text;
}

const titleCase = (slug) => slug.replace(/[-_]+/g, ' ').trim().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());

export function titleOfSeriesPage(titles, url) {
  const { site, social, page } = titles;
  for (const heading of titles.headings) {
    if (heading !== site && !isGeneric(heading)) return cleanTitle(parseText(heading)?.before || heading);
  }
  for (const text of [social, page]) {
    const own = withoutSite(text, site).split(SEPARATOR).find((part) => part && !isGeneric(part));
    if (!own) continue;
    // "xkcd - A webcomic of ...": the site is the series and the rest is its motto.
    const named = segments(url).some((part) => part.toLowerCase().includes(slugify(own)));
    if (site && text.startsWith(site) && !named) return cleanTitle(site);
    return cleanTitle(parseText(own)?.before || own);
  }
  return cleanTitle(site);
}

export function titleOfChapterPage(titles, url, seriesLinkText) {
  const { site } = titles;
  const texts = [...titles.headings, titles.social, titles.page].filter(Boolean);
  for (const text of texts) {
    const before = cleanTitle(parseText(text)?.before ?? '');
    if (before && !isGeneric(before) && before !== site) return before;
  }
  if (seriesLinkText && !isGeneric(seriesLinkText)) return cleanTitle(seriesLinkText);

  const slug = parseUrl(url)?.series.split('?')[0].split('/').at(-1) ?? '';
  if (slug) {
    const named = texts.flatMap((text) => text.split(SEPARATOR)).find((part) => slugify(cleanTitle(part)) === slug);
    if (named) return cleanTitle(named);
  }
  if (site) return cleanTitle(site);
  if (slug && !isGeneric(slug)) return titleCase(slug);
  const plain = texts.find((text) => !isGeneric(text));
  return plain ? cleanTitle(plain.split(SEPARATOR)[0]) : new URL(url).hostname.replace(/^www\./, '');
}

/** @returns {{mark: ReturnType<typeof parseText>, title:string}} what the chapter is called */
export function chapterName(titles, seriesTitle) {
  const same = (text) => slugify(cleanTitle(text)) === slugify(seriesTitle) || slugify(text) === slugify(titles.site);
  const sources = [...titles.headings, ...[titles.social, titles.page].map((text) => withoutSite(text, titles.site))];
  for (const text of sources) {
    const mark = parseText(text);
    if (!mark) continue;
    const parts = mark.after.split(SEPARATOR).filter((part) => part && !same(part) && !/\b(read|online)\b/i.test(part));
    // A heading holds only the chapter's own name. A page title may go on with the site's.
    const title = titles.headings.includes(text) ? parts.join(' - ') : parts[0] ?? '';
    return { mark, title };
  }
  const own = sources.find((text) => text && !same(text) && !isGeneric(text)) ?? '';
  return { mark: null, title: own.split(SEPARATOR).find((part) => part && !same(part)) ?? '' };
}

export const isIndexSlug = (href) => isGeneric((segments(href).at(-1) ?? '').replace(/\.\w+$/, ''));
