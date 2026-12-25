import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, fromFixture, page } from './fixtures/extract-helpers.js';
import { parseText, parseUrl } from '../public/js/extract/number.js';
import { cleanTitle } from '../public/js/extract/titles.js';

const SERIES = 'https://site.example.com/manga/iron-tide/';
const list = (entries, base = SERIES) => page(`<h1>Iron Tide</h1><ul>${entries.map(([slug, text]) => `<li><a href="${base}${slug}">${text}</a></li>`).join('')}</ul>`);
const labels = (html, url = SERIES) => extract(html, url).chapters.map((c) => c.label);

test('numbers in text', () => {
  const number = (text) => parseText(text)?.number;
  assert.equal(number('Chapter 10.5'), 10.5);
  assert.equal(number('Ch. 12'), 12);
  assert.equal(number('Ch.012 raw'), 12);
  assert.equal(number('Episode 3'), 3);
  assert.equal(number('Issue #7'), 7);
  assert.equal(number('Vol 2 Chapter 7'), 7);
  assert.deepEqual(parseText('Iron Tide Vol. 2 Chapter 7: Low Water'), {
    before: 'Iron Tide', word: 'Chapter', number: 7, part: { name: 'Vol.', number: 2 }, after: 'Low Water',
  });
  for (const text of ['Chapters', 'Launch 12', 'March 3, 2024', 'Epic 4', 'All chapters 1-20', '12 followers']) {
    assert.equal(parseText(text), null, text);
  }
});

test('numbers and series in addresses', () => {
  const read = (path) => {
    const found = parseUrl(`https://a.example.com${path}`);
    return found && [found.number, found.series];
  };
  assert.deepEqual(read('/manga/iron-tide-chapter-112-5/'), [112.5, '/manga/iron-tide']);
  assert.deepEqual(read('/iron-tide-chapter-2-5-days-later/'), [2, '/iron-tide']);
  assert.deepEqual(read('/manga/iron-tide/chapter-7'), [7, '/manga/iron-tide']);
  assert.deepEqual(read('/manga/iron-tide/vol-2/chapter-7/'), [7, '/manga/iron-tide']);
  assert.deepEqual(read('/manga/iron_tide/v02/c007/1.html'), [7, '/manga/iron_tide']);
  assert.deepEqual(read('/en/webcomic/ep01_Potion-of-Flight.html'), [1, '/en/webcomic']);
  assert.deepEqual(read('/title/88-iron-tide/4512-ch-9'), [9, '/title/88-iron-tide']);
  assert.deepEqual(read('/viewer?title_no=95&episode_no=3'), [3, '/viewer?title_no=95']);
  for (const path of ['/tag/chapter-1/', '/search-12', '/manga/iron-tide/', '/launch-4', '/chapters/']) assert.equal(read(path), null, path);
});

test('madara list: numeric order, half chapters, prologue first, no dates or other series', () => {
  const series = fromFixture('synthetic-madara-series');
  assert.equal(series.kind, 'series');
  assert.equal(series.seriesTitle, 'Iron Tide');
  assert.deepEqual(series.chapters.map((c) => c.label), [
    'Prologue', 'Chapter 1', 'Chapter 2', 'Chapter 9', 'Chapter 10', 'Chapter 10.5', 'Chapter 11', 'Chapter 12: Low Water', 'Chapter 13',
  ]);
  assert.equal(series.coverUrl, 'https://manhwa.example.com/uploads/iron-tide-193x278.jpg');
});

test('ts list: chapter addresses that do not sit under the series address', () => {
  const series = fromFixture('synthetic-ts-series');
  assert.equal(series.seriesTitle, 'Glass Harbor');
  assert.deepEqual(series.chapters.map((c) => c.label), [1, 2, 3, 4, 5, 5.5, 6, 7, 8].map((n) => `Chapter ${n}`));
});

test('a list already oldest first stays that way', () => {
  assert.deepEqual(labels(list([['chapter-1', 'Ch. 1'], ['chapter-2', 'Ch. 2'], ['chapter-10', 'Ch. 10']])), ['Chapter 1', 'Chapter 2', 'Chapter 10']);
});

test('seasons that restart at 1 follow each other, volumes that count on do not split', () => {
  const seasons = [['s2-ep-2', 'S2 Ep. 2'], ['s2-ep-1', 'S2 Ep. 1'], ['ep-2', 'Ep. 2'], ['ep-1', 'Ep. 1']];
  assert.deepEqual(labels(list(seasons)), ['Episode 1', 'Episode 2', 'Season 2 Episode 1', 'Season 2 Episode 2']);
  const volumes = [['chapter-8', 'Chapter 8'], ['chapter-7', 'Vol 2 Chapter 7'], ['chapter-6', 'Vol 1 Chapter 6']];
  assert.deepEqual(labels(list(volumes)), ['Vol. 1 Chapter 6', 'Vol. 2 Chapter 7', 'Chapter 8']);
});

test('the same chapter listed twice appears once', () => {
  const html = list([['chapter-2', ''], ['chapter-2/', 'Chapter 2: Heaps'], ['chapter-2#comments', '4 comments'], ['chapter-1', 'Chapter 1']]);
  assert.deepEqual(labels(html), ['Chapter 1', 'Chapter 2: Heaps']);
});

test('addresses that hold only ids: the text gives the number, the place gives the series', () => {
  const html = page(`<h1>Iron Tide</h1>
    <ul class="chapters">${[3, 2, 1].map((n) => `<li><a href="/chapter/9${n}771">Chapter ${n}</a></li>`).join('')}</ul>
    <div class="hot"><p><a href="/chapter/55555">Chapter 88</a></p></div>`);
  assert.deepEqual(labels(html, 'https://site.example.com/title/4411'), ['Chapter 1', 'Chapter 2', 'Chapter 3']);
});

test('a home page of many series is not one series', () => {
  const html = page(['a-one', 'b-two', 'c-three', 'd-four'].map((s) => `<div><a href="/${s}-chapter-1/">Chapter 1</a><a href="/${s}-chapter-2/">Chapter 2</a></div>`).join(''));
  const home = extract(html, 'https://site.example.com/');
  assert.equal(home.kind, 'unreadable');
  assert.equal(home.reason, 'no-images');
});

test('neighbours: dead, foreign and series links are refused', () => {
  const turn = (body, url = `${SERIES}chapter-1/`) => {
    const { prevUrl, nextUrl } = extract(page(`<h1>Iron Tide Chapter 1</h1>${body}`), url);
    return [prevUrl, nextUrl];
  };
  assert.deepEqual(turn(`<a rel="prev" href="#">Prev</a><a rel="next" href="javascript:void(0)">Next</a>`), [null, null]);
  assert.deepEqual(turn(`<a href="${SERIES}">Previous</a><a href="${SERIES}chapter-2/">Next Chapter »</a>`), [null, `${SERIES}chapter-2/`]);
  assert.deepEqual(turn('<a rel="prev" href="/manga/salt-road/chapter-9/">Salt Road</a><a rel="next" href="../chapter-2/">Next</a>'), [null, `${SERIES}chapter-2/`]);
  assert.deepEqual(turn('<a href="/news/next-week/">Next week on the blog</a>'), [null, null]);
});

test('neighbours can come from a full chapter menu', () => {
  const options = [1, 2, 3].map((n) => `<option value="${SERIES}chapter-${n}/">Chapter ${n}</option>`).join('');
  const chapter = extract(page(`<h1>Iron Tide Chapter 2</h1><select>${options}</select>`), `${SERIES}chapter-2`);
  assert.equal(chapter.chapters.length, 3);
  assert.equal(chapter.prevUrl, `${SERIES}chapter-1/`);
  assert.equal(chapter.nextUrl, `${SERIES}chapter-3/`);
});

test('ts reader: neighbours come from the script', () => {
  const chapter = fromFixture('synthetic-ts-chapter');
  assert.equal(chapter.prevUrl, 'https://comics.example.com/glass-harbor-chapter-6/');
  assert.equal(chapter.nextUrl, null);
  assert.equal(chapter.seriesUrl, 'https://comics.example.com/series/glass-harbor/');
});

test('series titles lose the site and its slogans', () => {
  assert.equal(cleanTitle('Kagurabachi Manga Online'), 'Kagurabachi');
  assert.equal(cleanTitle('Read Iron Tide Manhwa Online Free'), 'Iron Tide');
  assert.equal(cleanTitle('Read or Die'), 'Read or Die');
  assert.equal(cleanTitle('Comic Girls'), 'Comic Girls');
  const title = (head, body, url = `${SERIES}chapter-4/`) => extract(page(body, head), url).seriesTitle;
  const site = '<meta property="og:site_name" content="Example Scans">';
  assert.equal(title(`<title>Iron Tide Chapter 4 - Example Scans</title>${site}`, ''), 'Iron Tide');
  assert.equal(title(`<title>Chapter 4 - Iron Tide | Example Scans</title>${site}`, '<h1>Chapter 4</h1>'), 'Iron Tide');
  assert.equal(title('<title>Chapter 4</title>', ''), 'Iron Tide');
  assert.equal(title(`<title>Example Scans | Iron Tide</title>${site}`, `<a href="${SERIES}chapter-1">Chapter 1</a>`, SERIES), 'Iron Tide');
});

test('chapter labels leave out the series and the site', () => {
  const label = (h1, title = '') => extract(page(`<h1>${h1}</h1>`, `<title>${title}</title>`), `${SERIES}chapter-4/`).label;
  assert.equal(label('Iron Tide Ch. 4 – Low Water'), 'Chapter 4: Low Water');
  assert.equal(label('Iron Tide - Chapter 4'), 'Chapter 4');
  assert.equal(label('Chapter 4 - Iron Tide'), 'Chapter 4');
  assert.equal(label('Iron Tide'), 'Chapter 4');
});
