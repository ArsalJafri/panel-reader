import { resolve, sameSite, segments, urlKey, withoutHash } from './url.js';
import { ancestors, clean, names, noiseTest } from './dom.js';
import { makeLabel, parseBareUrl, parseText, parseUrl, trimEdges } from './number.js';

/** Words on buttons that lead to a chapter without naming it. */
const BUTTON = /^(read|start|continue|first|last|latest|newest|next|prev(ious)?|new|view|open|go)( (now|here|online|reading|first|last|latest|chapter|episode|more|(from )?the beginning))*$/i;
const EXTRA_CLASS = /(^|[-_])(date|time|views?|badge|new|up|likes?|release)([-_]|$)/;
const TRAILING_DATE = /[\s,|(-]*(\p{L}{3,9}\.? \d{1,2},? \d{4}|\d{1,2} \p{L}{3,9} \d{4}|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d+ (sec|second|min|minute|hour|day|week|month|year)s? ago)\)?$/iu;

function linkText(el) {
  const parts = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) parts.push(child.textContent);
      else if (child.nodeType === 1 && !names(child).some((name) => EXTRA_CLASS.test(name))) {
        parts.push(' ');
        walk(child);
        parts.push(' ');
      }
    }
  };
  walk(el);
  return clean(parts.join('')).replace(TRAILING_DATE, '');
}

/** Every link and drop-down option that leads somewhere on this site, in document order. */
function collect(doc, url, base) {
  const inNoise = noiseTest();
  const links = [];
  for (const el of doc.querySelectorAll('a[href], option')) {
    const option = el.tagName === 'OPTION';
    const value = el.getAttribute('value') ?? '';
    const href = option ? el.getAttribute('data-redirect') ?? (value.includes('/') ? value : null) : el.getAttribute('href');
    const target = resolve(href, base);
    if (!target || !sameSite(target, url)) continue;
    links.push({
      el,
      index: links.length,
      url: withoutHash(target),
      key: urlKey(target),
      text: linkText(el),
      noisy: !option && inNoise(el.parentElement),
    });
  }
  return links;
}

/** On sites whose addresses do not name the series, links are told apart by where they sit. */
function place(el) {
  const path = [];
  for (const node of ancestors(el)) {
    if (path.push(node.tagName + (node.getAttribute('class') ?? '').trim().split(/\s+/)[0]) === 4) break;
  }
  return path.join('>');
}

function read(link) {
  const fromText = parseText(link.text);
  const fromUrl = parseUrl(link.url);
  if (!fromUrl) return null;
  return {
    ...link,
    group: fromUrl.opaque ? `${fromUrl.series} ${place(link.el)}` : fromUrl.series,
    number: fromText?.number ?? fromUrl.number ?? plainNumber(link.text),
    word: fromText?.word ?? fromUrl.word,
    part: fromText?.part ?? null,
    title: fromText ? withoutEcho(fromText.after, fromText.number) : titleFrom(link.text, fromUrl.number),
    named: Boolean(fromText),
  };
}

const plainNumber = (text) => (/^#?\d+(\.\d+)?$/.test(text) ? Number(text.replace('#', '')) : null);

/** "#12" after "Episode 12" only says it again. */
const withoutEcho = (title, number) => (plainNumber(title) === number ? '' : title);

function titleFrom(text, number) {
  if (BUTTON.test(text)) return '';
  const lead = /^#?(\d+(?:\.\d+)?)(?![\d\p{L}])/u.exec(text);
  return trimEdges(lead && Number(lead[1]) === number ? text.slice(lead[0].length) : text);
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

const slug = (text) => text.toLowerCase().replace(/\.\w+$/, '').replace(/^\d+[-_.]|[-_.]\d+$/g, '');

/** Does "/manga/solo-leveling" belong to the page at .../solo-leveling-123/ ? */
function belongsTo(series, url) {
  const own = slug(segments(url).at(-1) ?? '');
  const theirs = slug(series.split(/[? ]/)[0].split('/').at(-1));
  if (own.length < 3 || theirs.length < 3) return own !== '' && own === theirs;
  return own === theirs || own.startsWith(`${theirs}-`) || theirs.startsWith(`${own}-`);
}

const countPages = (items) => new Set(items.map((item) => item.key)).size;

function pickGroup(marked, url) {
  const here = urlKey(url);
  const current = parseUrl(url);
  const groups = [...groupBy(marked, (item) => item.group)].map(([series, items]) => {
    const quiet = items.filter((item) => !item.noisy);
    return { series, items: quiet.length ? quiet : items };
  });

  if (current) {
    // A chapter page often shows a few recent chapters. Only a list holding this one is a list.
    // Several links with one number are versions of a chapter, not a list.
    const own = groups.filter(({ items }) => items.some((item) => item.key === here && !item.noisy)
      && new Set(items.map((item) => item.number)).size > 1);
    return own.sort((a, b) => countPages(b.items) - countPages(a.items))[0] ?? null;
  }

  const matching = groups.filter(({ series }) => belongsTo(series, url));
  const pool = matching.length ? matching : groups;
  const best = pool.sort((a, b) => countPages(b.items) - countPages(a.items))[0];
  if (!best || matching.length) return best ?? null;
  // Without a name to go by, one series has to dominate, or this is a page of many series.
  const count = countPages(best.items);
  return count >= 2 && count >= 0.6 * countPages(marked) ? best : null;
}

/** Prologues, notices and the like: same list, same series, no number in the name. */
function unnumbered(links, chapters, series, url) {
  if (series.length < 3 || series.includes(' ') || series.includes('?')) return [];
  const known = new Set(chapters.map((item) => item.key));
  const holder = [...ancestors(chapters[0].el)].find(
    (node) => chapters.filter((item) => node.contains(item.el)).length >= 0.8 * chapters.length,
  );
  // The same address with another query is another part of this list, not a chapter.
  const here = segments(url).join('/');
  const prefix = new RegExp(`^${series.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_/][^/]+$`);
  return links
    .filter((link) => !known.has(link.key) && !link.noisy && link.text && !BUTTON.test(link.text))
    .filter((link) => segments(link.url).join('/') !== here)
    .filter((link) => prefix.test(`/${segments(link.url).join('/')}`) && holder?.contains(link.el))
    .map((link) => ({ ...link, number: null, word: '', part: null, title: link.text, named: true }));
}

/** One entry per page, keeping the copy whose text says the most. */
function mergeCopies(items) {
  const byKey = new Map();
  for (const item of items) {
    const known = byKey.get(item.key);
    if (!known) byKey.set(item.key, { ...item });
    else if ((item.named && !known.named) || (item.named === known.named && !known.title && item.title)) {
      Object.assign(known, { ...item, url: known.url });
    }
  }
  return [...byKey.values()];
}

/** Oldest first. Numbers decide; list position settles ties and places unnumbered entries. */
function order(items) {
  const numbered = items.filter((item) => item.number != null);
  let falls = 0;
  for (let i = 1; i < numbered.length; i++) falls += Math.sign(numbered[i - 1].number - numbered[i].number);
  const listed = falls > 0 ? [...items].reverse() : [...items];

  // Seasons may each start again at 1. Then the season counts before the number.
  const partOf = (item) => item.part?.number ?? 1;
  const partsByNumber = groupBy(numbered, (item) => item.number);
  const restarts = [...partsByNumber.values()].some((same) => new Set(same.map(partOf)).size > 1);
  const compare = (a, b) => (restarts ? partOf(a) - partOf(b) : 0) || a.number - b.number;

  const result = listed.filter((item) => item.number != null).sort(compare);
  listed.forEach((item, i) => {
    if (item.number == null) result.splice(i === 0 ? 0 : result.indexOf(listed[i - 1]) + 1, 0, item);
  });
  return result;
}

function finish(items) {
  const seen = new Set();
  const chapters = [];
  for (const item of order(mergeCopies(items))) {
    const label = makeLabel(item) || item.text || item.url;
    if (seen.has(label)) continue;
    seen.add(label);
    chapters.push({ url: item.url, label, number: item.number });
  }
  return chapters;
}

/** A long run of /1/, /2/, /3/ links with titles, as on xkcd's archive page. */
function bareList(links, url) {
  const bare = links
    .map((link) => ({ ...link, ...parseBareUrl(link.url) }))
    // A link reading "2" to /page-of-something/2 is pagination, not a title.
    .filter((link) => link.series && !link.noisy && link.text && plainNumber(link.text) !== link.number);
  const best = [...groupBy(bare, (link) => link.series).values()].sort((a, b) => b.length - a.length)[0] ?? [];
  if (countPages(best) < 10) return [];
  if (parseBareUrl(url) && !best.some((link) => link.key === urlKey(url))) return [];

  // Numbers with large gaps are internal ids: good for ordering, meaningless to a reader.
  const values = best.map((link) => link.number);
  const span = values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b));
  const counted = span < 1.5 * countPages(best);
  const items = best.map((link) => ({ ...link, word: '', part: null, title: titleFrom(link.text, link.number) }));
  const chapters = finish(mergeCopies(items).map((item) => ({ ...item, title: item.title || item.text })));
  return counted ? chapters : chapters.map((c) => ({ ...c, label: c.label.replace(/^\d+: /, ''), number: null }));
}

/** @returns {{url:string, label:string, number:number|null}[]} */
export function findChapters(doc, url, base) {
  const links = collect(doc, url, base);
  const marked = links.map(read).filter(Boolean);
  const group = pickGroup(marked, url);
  if (group) return finish([...group.items, ...unnumbered(links, group.items, group.series, url)].sort((a, b) => a.index - b.index));
  return parseUrl(url) ? [] : bareList(links, url);
}
