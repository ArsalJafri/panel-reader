import { resolve } from './url.js';

const IMAGE = /\.(jpe?g|png|webp|avif|gif|bmp)(?=$|[?#&/:])/i;
const MENTIONS_IMAGE = /\.(jpe?g|png|webp|avif|gif|bmp)\b/i;
const NOT_PAGES = /(^|[/_.-])(logo|icons?|avatars?|banners?|thumbs?|thumbnails?|sprites?|emoji)([/_.-]|$)/i;
const STRINGS = /\[\s*(?:"(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")*|'(?:[^'\\]|\\.)*'(?:\s*,\s*'(?:[^'\\]|\\.)*')*)\s*,?\s*\]/g;
const URL_FIELDS = ['url', 'src', 'image', 'img', 'image_url', 'imageUrl', 'path', 'link', 'u'];
/** Larger object lists than this are page state, not a list of pages. */
const MAX_LIST = 500_000;

function unquote(source) {
  if (source[0] === '"') return JSON.parse(source);
  return JSON.parse(`"${source.slice(1, -1).replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`);
}

function parseStrings(source) {
  try {
    return source.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g).map(unquote);
  } catch {
    return [];
  }
}

/** The text of the array starting at `start`, or null when it does not close. */
function balanced(text, start) {
  let depth = 0;
  let inString = false;
  const end = Math.min(text.length, start + MAX_LIST);
  for (let i = start; i < end; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

function* objectLists(text) {
  for (const match of text.matchAll(/\[\s*\{\s*"/g)) {
    const source = balanced(text, match.index);
    if (!source || !MENTIONS_IMAGE.test(source)) continue;
    try {
      yield JSON.parse(source);
    } catch {
      // Script code, not data.
    }
  }
}

const size = (value) => (Number(value) > 0 ? Number(value) : null);

function toPage(item, base) {
  const entry = typeof item === 'string' ? { url: item } : item ?? {};
  const field = URL_FIELDS.find((name) => typeof entry[name] === 'string' && IMAGE.test(entry[name]));
  const text = field && entry[field].trim();
  // A bare file name needs a folder that only the page's own code knows.
  if (!text || !/^(https?:\/)?\//i.test(text) || NOT_PAGES.test(text)) return null;
  const src = resolve(text, base);
  const [width, height] = [size(entry.width ?? entry.w), size(entry.height ?? entry.h)];
  return src && { src, width: width && height ? width : null, height: width && height ? height : null };
}

/** The longest plain list of image addresses written into the page's scripts. Reads text only. */
export function scriptPages(doc, base) {
  let best = [];
  for (const el of doc.querySelectorAll('script:not([src])')) {
    const text = el.textContent;
    if (/ld\+json/.test(el.getAttribute('type') ?? '') || !MENTIONS_IMAGE.test(text)) continue;
    const lists = [...text.matchAll(STRINGS)].map((match) => ({
      items: parseStrings(match[0]),
      named: /["']?(images|pages|chapter_?images)["']?\s*[:=]\s*$/i.test(text.slice(Math.max(0, match.index - 40), match.index)),
    }));
    for (const items of objectLists(text)) lists.push({ items, named: false });

    for (const { items, named } of lists) {
      const pages = items.map((item) => toPage(item, base));
      if (pages.length <= best.length || pages.includes(null)) continue;
      if (pages.length > 1 || named) best = pages;
    }
  }
  const seen = new Set();
  return best.filter(({ src }) => !seen.has(src) && seen.add(src));
}
