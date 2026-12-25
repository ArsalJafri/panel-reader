import { segments } from './url.js';
import { clean } from './dom.js';

const WORDS = {
  chapter: 'Chapter', chap: 'Chapter', ch: 'Chapter',
  episode: 'Episode', ep: 'Episode',
  issue: 'Issue',
  chapitre: 'Chapitre', capitulo: 'Capítulo', 'capítulo': 'Capítulo',
};
const WORD = Object.keys(WORDS).join('|');

const TEXT_MARK = new RegExp(`(?<![\\p{L}\\d])(${WORD})\\s*[.:#_-]?\\s*#?(\\d+(?:[.,]\\d+)?)(?!\\d)`, 'iu');
const PART_MARK = /(?<![\p{L}\d])(vol(?:ume)?|season|s)\s*\.?\s*(\d+)(?=[\s,:.\-–—]|$)[\s,:.\-–—]*$/iu;
const EDGE = /^[\s:;,.|\-–—]+|[\s:;,|\-–—]+$/g;

export const trimEdges = (text) => clean(text).replace(EDGE, '');

/**
 * Splits "Kagurabachi, Vol 2 Chapter 7 – Heaps" into its parts, or returns null when the text
 * names no chapter.
 * @returns {null|{before:string, word:string, number:number, part:null|{name:string, number:number}, after:string}}
 */
export function parseText(input) {
  const text = clean(input);
  const match = TEXT_MARK.exec(text);
  if (!match) return null;
  let before = text.slice(0, match.index);
  let part = null;
  const volume = PART_MARK.exec(before);
  if (volume) {
    before = before.slice(0, volume.index);
    part = { name: /^v/i.test(volume[1]) ? 'Vol.' : 'Season', number: Number(volume[2]) };
  }
  return {
    before: trimEdges(before),
    word: WORDS[match[1].toLowerCase()],
    number: Number(match[2].replace(',', '.')),
    part,
    after: trimEdges(text.slice(match.index + match[0].length)),
  };
}

const SLUG_MARK = new RegExp(`^(?:(.*?)[-_. ])??(${WORD})[-_. ]?(\\d+)(?:[-_.](\\d))?(?:\\.(?:html?|php|aspx?))?(?:[-_. ](.*))?$`, 'iu');
const SHORT_MARK = /^c(\d+)(?:[.-](\d))?$/i;
const PART_SLUG = /(^|[-_. ])(?:vol(?:ume)?|v|season|s)[-_. ]?\d+$/i;
const ONLY_ID = /^(\d+|[\da-f]{8,}|[\da-f-]{36})$/i;
const TAXONOMY = /^(tags?|category|categories|genres?|authors?|artists?|search|page|feed)$/i;

const cut = (text, pattern) => text.replace(pattern, '').replace(/[-_. ]+$/, '');

export const inTaxonomy = (href) => segments(href).slice(0, -1).some((part) => TAXONOMY.test(part));

/**
 * Reads the chapter out of an address. `series` is what remains without the chapter, so two
 * chapters of one series share it. `opaque` means the number is an internal id, and `series`
 * says nothing because every series on the site shares it.
 * @returns {null|{number:number|null, word:string, series:string, opaque:boolean}}
 */
export function parseUrl(href) {
  if (inTaxonomy(href)) return null;
  const parts = segments(href);

  for (let i = parts.length - 1; i >= 0; i--) {
    const before = parts.slice(0, i);
    const dropVolume = () => {
      if (before.length && cut(before.at(-1), PART_SLUG) === '') before.pop();
    };

    const slug = SLUG_MARK.exec(parts[i]);
    if (slug) {
      const [, prefix = '', word, whole, tenth, rest] = slug;
      const name = cut(prefix, PART_SLUG);
      dropVolume();
      if (name && !ONLY_ID.test(name)) before.push(name);
      // "chapter-112-5" is 112.5, but "chapter-2-5-days" is chapter 2.
      const number = Number(tenth && !rest ? `${whole}.${tenth}` : whole);
      return { number, word: WORDS[word.toLowerCase()], series: `/${before.join('/')}`, opaque: false };
    }

    const short = SHORT_MARK.exec(parts[i]);
    if (short && before.length) {
      dropVolume();
      const number = Number(short[2] ? `${short[1]}.${short[2]}` : short[1]);
      return { number, word: 'Chapter', series: `/${before.join('/')}`, opaque: false };
    }

    const word = WORDS[parts[i].toLowerCase()];
    if (word && parts[i + 1]) {
      const next = parts[i + 1];
      const small = /^\d{1,4}(\.\d)?$/.test(next);
      if (!small && !ONLY_ID.test(next)) continue;
      return {
        number: small ? Number(next) : null,
        word,
        series: `/${before.join('/')}`,
        opaque: before.length === 0 || (!small && before.length < 2),
      };
    }
  }

  const { searchParams, pathname } = new URL(href);
  for (const name of ['chapter', 'episode', 'episode_no', 'ch', 'ep']) {
    const value = searchParams.get(name);
    if (!/^\d+(\.\d+)?$/.test(value ?? '')) continue;
    const rest = [...searchParams].filter(([key]) => key !== name && key !== 'page').sort();
    return {
      number: Number(value),
      word: name.startsWith('e') ? 'Episode' : 'Chapter',
      series: `${pathname}?${new URLSearchParams(rest)}`,
      opaque: false,
    };
  }
  return null;
}

/** For sites that number their pages plainly, such as /1190/. */
export function parseBareUrl(href) {
  if (inTaxonomy(href)) return null;
  const parts = segments(href);
  const last = parts.pop();
  if (!/^\d+$/.test(last ?? '')) return null;
  return { number: Number(last), series: `/${parts.join('/')}` };
}

export function makeLabel({ word, number, part, title }) {
  const head = [part && `${part.name} ${part.number}`, word, number].filter((x) => x != null && x !== '').join(' ');
  return head && title ? `${head}: ${title}` : head || title || '';
}
