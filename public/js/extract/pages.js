import { parseUrl } from './number.js';
import { ancestors, names, noiseTest } from './dom.js';
import { resolve, sameSite, urlKey } from './url.js';

const LAZY = ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'data-lazy', 'data-cfsrc', 'data-original-src'];
const LAZY_SETS = ['data-srcset', 'data-lazy-srcset'];
const IMAGE_FILE = /\.(jpe?g|png|webp|avif|gif|bmp|jfif)$/i;

const DECOY_WORD = /^(logo|icons?|ico|favicon|avatars?|gravatar|banners?|ads?|advert\w*|sponsors?|thumbs?|thumbnails?|emojis?|smil(ey|ies)|spinner|loading|loader|spacer|blank|pixel|placeholder|badges?|buttons?|btn|captcha|qr|qrcode|discord|patreon|paypal|kofi|donate|facebook|twitter)$/;
const DECOY_FOLDER = /^(thumbs?|thumbnails?|avatars?|emojis?|icons?|logos?|ads?|smilies|banners?)$/;
const READER_NAME = /(^|[-_])(reader|readerarea|reading|viewer|comics?|webcomic|comicpage|chapter|webtoon|manga|strip)([-_]|$)|page-break|^pages?$/;

const words = (text) => text.toLowerCase().split(/[^a-z0-9]+/);

/** The largest entry of a srcset. */
function fromSet(value) {
  const entries = (value ?? '').split(/,\s+|(?<=\s[\d.]+[wx]),/).map((entry) => entry.trim().split(/\s+/));
  const usable = entries.filter(([src]) => src && !src.startsWith('data:'));
  usable.sort((a, b) => (parseFloat(b[1]) || 0) - (parseFloat(a[1]) || 0));
  return usable[0]?.[0] ?? null;
}

/** The real address of an image, preferring lazy-load attributes over a placeholder src. */
function sourceOf(img, base) {
  const get = (name) => img.getAttribute(name);
  const looksLikeUrl = (text) => text && /[/.]/.test(text) && !text.trim().startsWith('data:');
  const lazy = LAZY_SETS.map((name) => fromSet(get(name))).find(looksLikeUrl) ?? LAZY.map(get).find(looksLikeUrl);
  const found = lazy ?? fromSet(get('srcset')) ?? get('src');
  const src = looksLikeUrl(found) ? resolve(found, base) : null;
  return src && { src, lazy: Boolean(lazy) };
}

function number(value) {
  return /^\s*\d+(\.\d+)?(px)?\s*$/.test(value ?? '') ? parseFloat(value) || null : null;
}

/** Sizes count only as a pair. "true" sizes describe the file, the others how it is shown. */
function sizeOf(img, lazy) {
  const pair = (w, h) => {
    const [width, height] = [number(img.getAttribute(w)), number(img.getAttribute(h))];
    return width && height ? { width, height } : null;
  };
  const real = pair('data-original-width', 'data-original-height');
  const shown = pair('width', 'height') ?? pair('data-width', 'data-height');
  // A 1x1 size beside a lazy address belongs to the placeholder.
  const usable = shown && !(lazy && shown.width <= 2) ? shown : null;
  return real ? { ...real, real: true } : { ...(usable ?? { width: null, height: null }), real: false };
}

const fileOf = (src) => new URL(src).pathname.split('/').at(-1);
const shapeOf = (src) => (/\d/.test(fileOf(src)) ? `${new URL(src).host}/${fileOf(src).replace(/\d+/g, '#')}` : null);

function tally(items, keyOf) {
  const counts = new Map();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  return counts;
}

function linkScore(img, url, base) {
  const link = img.closest('a[href]');
  const target = resolve(link?.getAttribute('href'), base);
  if (!target || IMAGE_FILE.test(new URL(target).pathname) || urlKey(target) === urlKey(url)) return 0;
  if (!sameSite(target, url)) return -1;
  // Many webcomics link the page to the next one, so only a different chapter list counts.
  const rel = (link.getAttribute('rel') ?? '').toLowerCase();
  return /next|prev/.test(rel) || (parseUrl(url) && parseUrl(target)?.series === parseUrl(url).series) ? 0 : -3;
}

/** Evidence for and against one image being a comic page. A page scores 1 or more. */
function score(item, { url, base, shapes, inNoise }) {
  const { img, src, lazy, width, height, real } = item;
  if (/\.svg$/i.test(fileOf(src))) return -9;
  let total = 1;

  if (inNoise(img.parentElement)) total -= 5;
  const near = [...ancestors(img)].slice(0, 4).filter((el) => el.tagName !== 'BODY' && el.tagName !== 'HTML');
  if (near.some((el) => names(el).some((name) => READER_NAME.test(name))) || names(img).some((name) => READER_NAME.test(name))) total += 2;

  const folders = new URL(src).pathname.toLowerCase().split('/').slice(0, -1);
  if (words(fileOf(src)).some((word) => DECOY_WORD.test(word)) || folders.some((name) => DECOY_FOLDER.test(name))) total -= 4;
  const own = [...names(img), ...near.slice(0, 2).flatMap(names)].flatMap((name) => name.split(/[-_]/));
  if (own.some((word) => DECOY_WORD.test(word) && word !== 'loading' && word !== 'placeholder')) total -= 4;

  if (width && height) {
    if (Math.max(width, height) <= 200) total -= 6;
    else if (!real && width >= 3 * height && height <= 250) total -= 3;
    else if ((width >= 500 && height >= 500) || height >= 700) total += 3;
  }
  if ((shapes.get(shapeOf(src)) ?? 0) >= 3 && shapeOf(src)) total += 2;
  if (lazy) total += 1;
  if (/\.gif$/i.test(fileOf(src))) total -= 1;
  return total + linkScore(img, url, base);
}

/** The smallest element that holds nearly all the evidence. */
function mainContainer(items) {
  const totals = new Map();
  for (const { img, points } of items) {
    for (const el of ancestors(img)) totals.set(el, (totals.get(el) ?? 0) + points);
  }
  const all = items.reduce((sum, { points }) => sum + points, 0);
  let best = null;
  for (const [el, points] of totals) {
    if (points >= 0.8 * all && (!best || best.contains(el))) best = el;
  }
  return best;
}

/** In a run from one host, a lone unnumbered image from elsewhere is an advert. */
function withoutStrays(items, shapes) {
  const hosts = tally(items, ({ src }) => new URL(src).host);
  const common = [...hosts].find(([, count]) => items.length >= 4 && count >= 0.75 * items.length)?.[0];
  if (!common) return items;
  return items.filter(({ src }) => new URL(src).host === common || (shapes.get(shapeOf(src)) ?? 0) >= 3);
}

function imagesOf(doc, parse) {
  const found = [];
  for (const el of doc.querySelectorAll('img, noscript')) {
    if (el.tagName === 'IMG') found.push(el);
    // Some parsers keep <noscript> as plain text.
    else if (!el.querySelector('*') && /<img\s/i.test(el.textContent)) {
      const holder = parse(`<!DOCTYPE html><html><body>${el.textContent}</body></html>`);
      for (const img of holder.querySelectorAll('img')) found.push({ img, at: el });
    }
  }
  return found;
}

/** @returns {{src:string, width:number|null, height:number|null}[]} the comic pages, in order */
export function findPages(doc, url, base, parse) {
  const seen = new Map();
  const items = [];
  for (const found of imagesOf(doc, parse)) {
    // An image read out of <noscript> text is judged by where that element stands.
    const img = found.img ? graft(found) : found;
    const source = sourceOf(img, base);
    if (!source) continue;
    const item = { img, ...source, ...sizeOf(img, source.lazy) };
    const known = seen.get(item.src);
    if (known) {
      if (!known.width && item.width) Object.assign(known, { width: item.width, height: item.height, real: item.real });
      continue;
    }
    seen.set(item.src, item);
    items.push(item);
  }

  const shapes = tally(items, ({ src }) => shapeOf(src));
  const context = { url, base, shapes, inNoise: noiseTest() };
  const likely = items.map((item) => ({ ...item, points: score(item, context) })).filter(({ points }) => points > 0);
  const main = mainContainer(likely);
  const run = withoutStrays(likely.filter(({ img }) => main?.contains(img)), shapes);
  return run.map(({ src, width, height }) => ({ src, width, height }));
}

function graft({ img, at }) {
  const copy = at.ownerDocument.importNode(img, true);
  at.replaceWith(copy, at);
  return copy;
}
