import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { extractPage } from '../../public/js/extract/index.js';

export const parse = (html) => parseHTML(html).document;

export const FIXTURES = {
  'https://readkagura.com/manga/kagurabachi-chapter-1-mission/': 'kagura-chapter',
  'https://readkagura.com/': 'kagura-series',
  'https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html': 'peppercarrot-chapter',
  'https://www.peppercarrot.com/en/webcomics/peppercarrot.html': 'peppercarrot-series',
  'https://xkcd.com/1190/': 'xkcd-chapter',
  'https://xkcd.com/archive/': 'xkcd-series',
  'https://manhwa.example.com/manga/iron-tide/chapter-12/': 'synthetic-madara-chapter',
  'https://manhwa.example.com/manga/iron-tide/': 'synthetic-madara-series',
  'https://comics.example.com/glass-harbor-chapter-7/': 'synthetic-ts-chapter',
  'https://comics.example.com/series/glass-harbor/': 'synthetic-ts-series',
  'https://toons.example.com/en/action/night-shift/episode-40/viewer?title_no=9&episode_no=40': 'synthetic-paged-chapter',
  'https://toons.example.com/en/action/night-shift/list?title_no=9': 'synthetic-paged-series',
};

export const urlOf = (name) => Object.keys(FIXTURES).find((url) => FIXTURES[url] === name);
export const load = (name) => readFileSync(new URL(`./${name}.html`, import.meta.url), 'utf8');
export const extract = (html, url) => extractPage(html, url, { parse });
export const fromFixture = (name) => extract(load(name), urlOf(name));

/** Stands in for the server: fixtures only, with the redirect xkcd really makes. */
export function fakeFetch(extra = {}) {
  const asked = [];
  const fetchPage = async (url) => {
    asked.push(url);
    if (extra[url] instanceof Error) throw extra[url];
    if (extra[url]) return { html: extra[url], finalUrl: url };
    const finalUrl = FIXTURES[url] ? url : `${url}/`;
    if (!FIXTURES[finalUrl]) throw Object.assign(new Error('not-found'), { code: 'not-found' });
    return { html: load(FIXTURES[finalUrl]), finalUrl };
  };
  return { fetchPage, parse, asked };
}

export const page = (body, head = '') => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;
