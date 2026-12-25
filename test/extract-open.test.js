import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeFetch, page, urlOf } from './fixtures/extract-helpers.js';
import { LinkError, guessReading, loadChapter, normalizeUrl, openLink } from '../public/js/extract/index.js';

const CHAPTERS = {
  'kagura-chapter': ['kagura-series', 146],
  'peppercarrot-chapter': ['peppercarrot-series', 39],
  'xkcd-chapter': ['xkcd-series', 3340],
  'synthetic-madara-chapter': ['synthetic-madara-series', 9],
  'synthetic-ts-chapter': ['synthetic-ts-series', 9],
  'synthetic-paged-chapter': ['synthetic-paged-series', 40],
};

for (const [chapterName, [seriesName, count]] of Object.entries(CHAPTERS)) {
  test(`${chapterName}: the chapter link and the series link give one series`, async () => {
    const fromChapter = await openLink(urlOf(chapterName), fakeFetch());
    const fromSeries = await openLink(urlOf(seriesName), fakeFetch());
    assert.equal(fromSeries.chapter, null);
    assert.equal(fromChapter.series.sourceUrl, fromSeries.series.sourceUrl);
    assert.equal(fromChapter.series.sourceUrl, urlOf(seriesName));
    assert.equal(fromChapter.series.title, fromSeries.series.title);
    assert.equal(fromChapter.series.direction, fromSeries.series.direction);
    assert.equal(fromChapter.series.chapters.length, count);
    assert.deepEqual(fromChapter.series.chapters, fromSeries.series.chapters);
    assert.ok(fromChapter.series.chapters.some((c) => c.url === fromChapter.chapter.url), 'the opened chapter is in the list');
    assert.deepEqual(Object.keys(fromChapter.series).sort(), ['chapters', 'coverUrl', 'direction', 'mode', 'sourceUrl', 'title']);
  });
}

test('the address variants of one page agree', async () => {
  for (const link of ['readkagura.com', 'http://readkagura.com/#top', 'https://readkagura.com/?utm_source=x']) {
    const tools = fakeFetch({ 'http://readkagura.com/': undefined });
    const fetchPage = (url) => tools.fetchPage(url.replace('http:', 'https:').split('?')[0]).then((r) => ({ ...r, finalUrl: r.finalUrl + (new URL(url).search) }));
    const { series } = await openLink(link, { ...tools, fetchPage });
    assert.equal(series.sourceUrl, 'https://readkagura.com/', link);
  }
});

const SERIES = 'https://site.example.com/manga/iron-tide/';
const reader = [1, 2, 3].map((n) => `<img src="https://cdn.example.com/${n}.jpg">`).join('');
const chapterPage = (n, extra = '') => page(`<h1>Iron Tide Chapter ${n}</h1><a href="${SERIES}">Iron Tide</a>
  <div class="reader">${reader}</div><a class="prev" href="${SERIES}chapter-${n - 1}/">Prev</a><a class="next" href="${SERIES}chapter-${n + 1}/">Next</a>${extra}`);
const oneChapter = [{ url: `${SERIES}chapter-5/`, label: 'Chapter 5', number: 5 }];

test('a series page that loads its list separately: one chapter, neighbours still work', async () => {
  const tools = fakeFetch({
    [`${SERIES}chapter-5/`]: chapterPage(5),
    [SERIES]: page('<h1>Iron Tide</h1><div id="manga-chapters-holder"></div><script src="/a.js"></script>'),
  });
  const { series, chapter } = await openLink(`${SERIES}chapter-5/`, tools);
  assert.deepEqual(series.chapters, oneChapter);
  assert.equal(series.sourceUrl, SERIES);
  assert.equal(chapter.prevUrl, `${SERIES}chapter-4/`);
  assert.equal(chapter.nextUrl, `${SERIES}chapter-6/`);
  await assert.rejects(openLink(SERIES, tools), { name: 'LinkError', reason: 'needs-javascript' });
});

test('a series page that cannot be fetched does not stop the chapter', async () => {
  const { series, chapter } = await openLink(`${SERIES}chapter-5/`, fakeFetch({ [`${SERIES}chapter-5/`]: chapterPage(5) }));
  assert.equal(chapter.pages.length, 3);
  assert.deepEqual(series.chapters, oneChapter);
  assert.equal(series.sourceUrl, SERIES);
});

test('a chapter missing from the list is put in its place', async () => {
  const items = [7, 6, 4, 3].map((n) => `<li><a href="${SERIES}chapter-${n}/">Chapter ${n}</a></li>`).join('');
  const { series } = await openLink(`${SERIES}chapter-5/`, fakeFetch({
    [`${SERIES}chapter-5/`]: chapterPage(5), [SERIES]: page(`<h1>Iron Tide</h1><ul>${items}</ul>`),
  }));
  assert.deepEqual(series.chapters.map((c) => c.number), [3, 4, 5, 6, 7]);
});

test('an "archive" page of something else is not taken for the series', async () => {
  const url = 'https://site.example.com/iron-tide-chapter-5/';
  const html = page(`<h1>Iron Tide Chapter 5</h1><a href="/archive/">Archive</a><div class="reader">${reader}</div>`);
  const other = page(`<h1>Salt Road</h1>${[1, 2, 3].map((n) => `<a href="/salt-road-chapter-${n}/">Chapter ${n}</a>`).join('')}`);
  const { series } = await openLink(url, fakeFetch({ [url]: html, 'https://site.example.com/archive/': other }));
  assert.equal(series.sourceUrl, url);
  assert.equal(series.title, 'Iron Tide');
  assert.equal(series.chapters.length, 1);
});

test('loadChapter keeps the address it was asked for', async () => {
  const fetchPage = async () => ({ html: chapterPage(5), finalUrl: `${SERIES}chapter-5/?from=redirect` });
  const chapter = await loadChapter(`${SERIES}chapter-5`, { ...fakeFetch(), fetchPage });
  assert.equal(chapter.url, `${SERIES}chapter-5`);
  assert.equal(chapter.pages.length, 3);
  assert.equal(chapter.nextUrl, `${SERIES}chapter-6/`);
});

test('failures become a LinkError with the server\'s reason', async () => {
  const failing = (error) => ({ ...fakeFetch(), fetchPage: async () => { throw error; } });
  for (const reason of ['not-found', 'blocked', 'unreachable', 'bad-link']) {
    const error = Object.assign(new Error(reason), { code: reason });
    await assert.rejects(loadChapter(SERIES, failing(error)), (e) => e instanceof LinkError && e.reason === reason && e.url === SERIES);
  }
  await assert.rejects(loadChapter(SERIES, failing(new TypeError('x'))), { reason: 'unreachable' });
  await assert.rejects(loadChapter(urlOf('kagura-series'), fakeFetch()), { reason: 'no-images' });
});

test('being signed out, offline or cancelled is not the link\'s fault', async () => {
  for (const error of [Object.assign(new Error('x'), { code: 'signed-out' }), new DOMException('x', 'AbortError')]) {
    await assert.rejects(openLink(SERIES, { ...fakeFetch(), fetchPage: async () => { throw error; } }), (e) => e === error);
  }
});

test('normalizeUrl', () => {
  assert.equal(normalizeUrl('  xkcd.com/1190#comic '), 'https://xkcd.com/1190');
  assert.equal(normalizeUrl('//xkcd.com/1/'), 'https://xkcd.com/1/');
  assert.equal(normalizeUrl('http://example.com:8080/a?b=c'), 'http://example.com:8080/a?b=c');
  assert.equal(normalizeUrl('example.com:8080/a'), 'https://example.com:8080/a');
  for (const bad of ['', '   ', 'hello', 'two words.com', 'ftp://example.com/', 'javascript:alert(1)', 'mailto:a@example.com', undefined]) {
    assert.throws(() => normalizeUrl(bad), { name: 'LinkError', reason: 'bad-link' }, String(bad));
  }
});

test('guessReading', () => {
  const pages = (width, height, n = 5) => Array.from({ length: n }, () => ({ src: 'x', width, height }));
  const guess = (input) => Object.values(guessReading({ pages: [], url: '', title: '', ...input })).join(' ');
  assert.equal(guess({ pages: pages(784, 1145), url: 'https://a.example.com/manga/x' }), 'spread rtl');
  assert.equal(guess({ title: 'Kagurabachi Manga Online' }), 'spread rtl');
  assert.equal(guess({ pages: pages(1000, 1540), url: 'https://a.example.com/comic/x' }), 'spread ltr');
  assert.equal(guess({ pages: pages(800, 5000) }), 'strip ltr');
  for (const word of ['manhwa', 'Manhua', 'webtoons']) assert.equal(guess({ url: `https://${word}.example.com/x` }), 'strip ltr');
  assert.equal(guess({ pages: pages(null, null), url: 'https://a.example.com/x' }), 'spread ltr', 'unknown sizes say nothing');
  assert.equal(guess({ pages: [...pages(784, 1145), ...pages(784, 9000, 1)] }), 'spread ltr', 'one tall page is not a strip');
  assert.equal(guess({ url: 'https://a.example.com/doujin/x' }), 'spread ltr', 'only the words in the spec count');
});

test('a series page that lists ten at a time still gives the whole list, with clean labels', async () => {
  const options = fakeFetch();
  const { series } = await openLink(urlOf('synthetic-paged-series'), options);
  assert.deepEqual(series.chapters.map(({ number }) => number), Array.from({ length: 40 }, (_, i) => i + 1));
  assert.equal(options.asked.length, 2, 'one extra page is enough');

  const alone = fakeFetch({ [urlOf('synthetic-paged-chapter')]: Object.assign(new Error('x'), { code: 'blocked' }) });
  const partial = await openLink(urlOf('synthetic-paged-series'), alone);
  assert.deepEqual(partial.series.chapters.map(({ label }) => label), ['Episode 1', ...Array.from({ length: 10 }, (_, i) => `Episode ${i + 31}`)]);
});
