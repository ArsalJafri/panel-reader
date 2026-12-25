import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, fromFixture, load, urlOf } from './fixtures/extract-helpers.js';

const file = (src) => src.split('/').at(-1);

test('kagurabachi chapter: every page, true sizes, no invented page 2', () => {
  const chapter = fromFixture('kagura-chapter');
  assert.equal(chapter.kind, 'chapter');
  assert.equal(chapter.pages.length, 52);
  const expected = ['01.jpg', ...Array.from({ length: 51 }, (_, i) => `${String(i + 3).padStart(2, '0')}.jpg`)];
  assert.deepEqual(chapter.pages.map((p) => file(p.src)), expected);
  assert.match(chapter.pages[0].src, /^https:\/\/blogger\.googleusercontent\.com\/img\/b\/R29vZ2xl\/AVvXsEh57Knk.*\/s1600\/01\.jpg$/);
  assert.match(chapter.pages[51].src, /AVvXsEg5wycl.*\/s1600\/53\.jpg$/);
  assert.deepEqual([chapter.pages[0].width, chapter.pages[0].height], [784, 1145]);
  const wide = chapter.pages.filter((p) => p.width > p.height);
  assert.deepEqual(wide.map((p) => [file(p.src), p.width, p.height]), [
    ['03.jpg', 1568, 1145], ['48.jpg', 1568, 1145], ['49.jpg', 1568, 1145],
  ]);
});

test('kagurabachi chapter: names and neighbours', () => {
  const chapter = fromFixture('kagura-chapter');
  assert.equal(chapter.seriesTitle, 'Kagurabachi');
  assert.equal(chapter.label, 'Chapter 1: Mission');
  assert.equal(chapter.number, 1);
  assert.equal(chapter.seriesUrl, 'https://readkagura.com/');
  assert.equal(chapter.prevUrl, null);
  assert.equal(chapter.nextUrl, 'https://readkagura.com/manga/kagurabachi-chapter-2-heaps/');
  assert.deepEqual(chapter.chapters, [], 'the "latest chapters" box is not the chapter list');
  assert.equal(chapter.reason, null);
});

test('kagurabachi series: 143 chapters and three half chapters, oldest first', () => {
  const series = fromFixture('kagura-series');
  assert.equal(series.kind, 'series');
  assert.equal(series.seriesTitle, 'Kagurabachi');
  assert.deepEqual(series.pages, []);
  assert.equal(series.chapters.length, 146);
  const numbers = series.chapters.map((c) => c.number);
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  assert.deepEqual(numbers.filter((n) => !Number.isInteger(n)), [58.5, 92.5, 112.5]);
  assert.deepEqual(numbers.filter(Number.isInteger), Array.from({ length: 143 }, (_, i) => i + 1));
  assert.deepEqual(series.chapters.slice(0, 3).map((c) => c.label), ['Chapter 1: Mission', 'Chapter 2: Heaps', 'Chapter 3']);
  assert.deepEqual(series.chapters.at(-1), {
    url: 'https://readkagura.com/manga/kagurabachi-chapter-143/', label: 'Chapter 143', number: 143,
  });
});

test('pepper and carrot chapter: five pages out of 56 images', () => {
  const chapter = fromFixture('peppercarrot-chapter');
  assert.equal(chapter.kind, 'chapter');
  const folder = 'https://www.peppercarrot.com/0_sources/ep01_Potion-of-Flight/low-res/en_Pepper-and-Carrot_by-David-Revoy_';
  assert.deepEqual(chapter.pages, [0, 1, 2, 3, 4].map((n) => ({ src: `${folder}E01P0${n}.jpg`, width: null, height: null })));
  assert.equal(chapter.seriesTitle, 'Pepper&Carrot');
  assert.equal(chapter.label, 'Episode 1: The Potion of Flight');
  assert.equal(chapter.seriesUrl, 'https://www.peppercarrot.com/en/webcomics/peppercarrot.html');
  assert.equal(chapter.prevUrl, null, 'the previous link is a dead "#"');
  assert.equal(chapter.nextUrl, 'https://www.peppercarrot.com/en/webcomic/ep02_Rainbow-potions.html');
  assert.deepEqual(chapter.chapters, [], 'translations and versions of one episode are not chapters');
});

test('pepper and carrot series: 39 episodes, one language', () => {
  const series = fromFixture('peppercarrot-series');
  assert.equal(series.kind, 'series');
  assert.equal(series.seriesTitle, 'Pepper&Carrot');
  assert.deepEqual(series.chapters.map((c) => c.number), Array.from({ length: 39 }, (_, i) => i + 1));
  assert.ok(series.chapters.every((c) => c.url.startsWith('https://www.peppercarrot.com/en/webcomic/ep')));
  assert.equal(series.chapters[0].label, 'Episode 1: The Potion of Flight');
  assert.equal(series.chapters[38].label, 'Episode 39: The Tavern');
});

test('xkcd: one image, protocol-relative, relative neighbours', () => {
  const comic = fromFixture('xkcd-chapter');
  assert.equal(comic.kind, 'chapter');
  assert.deepEqual(comic.pages, [{ src: 'https://imgs.xkcd.com/comics/time.png', width: null, height: null }]);
  assert.equal(comic.seriesTitle, 'xkcd');
  assert.equal(comic.label, '1190: Time');
  assert.equal(comic.number, 1190);
  assert.equal(comic.prevUrl, 'https://xkcd.com/1189/');
  assert.equal(comic.nextUrl, 'https://xkcd.com/1191/');
  assert.equal(comic.seriesUrl, 'https://xkcd.com/archive');
});

test('xkcd archive: every comic once', () => {
  const series = fromFixture('xkcd-series');
  assert.equal(series.kind, 'series');
  assert.equal(series.seriesTitle, 'xkcd');
  const linked = new Set(load('xkcd-series').match(/href="\/\d+\/"/g));
  assert.equal(linked.size, 3340);
  assert.equal(series.chapters.length, 3340);
  assert.deepEqual(series.chapters[0], { url: 'https://xkcd.com/1/', label: '1: Barrel - Part 1', number: 1 });
  assert.equal(series.chapters.at(-1).label, '3341: Observatory');
  assert.ok(!series.chapters.some((c) => c.number === 404), 'there is no comic 404');
  assert.equal(series.chapters.find((c) => c.number === 1258).label, '1258: First', 'a title that reads like a button');
});

test('a home page that shows the latest comic is that comic', () => {
  const html = load('xkcd-chapter')
    .replace('</head>', '<meta property="og:url" content="https://xkcd.com/1190/"></head>');
  const comic = extract(html, 'https://xkcd.com/');
  assert.equal(comic.url, 'https://xkcd.com/1190/');
  assert.equal(comic.label, '1190: Time');
});

test('the page is never changed or run', () => {
  const url = urlOf('kagura-chapter');
  assert.deepEqual(extract(load('kagura-chapter'), url), extract(load('kagura-chapter'), url));
  extract('<html><body><script>globalThis.ranPageScript = true</script></body></html>', url);
  assert.equal(globalThis.ranPageScript, undefined);
});
