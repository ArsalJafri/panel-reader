import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, fromFixture, page } from './fixtures/extract-helpers.js';
import { findPages } from '../public/js/extract/pages.js';
import { parse } from './fixtures/extract-helpers.js';

const URL_ = 'https://site.example.com/manga/iron-tide/chapter-3/';
const srcs = (body, head, url = URL_) => extract(page(body, head), url).pages.map((p) => p.src);
const run = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1)).join('\n');
const cdn = (n) => `https://cdn.example.com/t/3/${n}.jpg`;
const pagesUpTo = (n) => Array.from({ length: n }, (_, i) => cdn(i + 1));

test('madara: padded data-src addresses, without the logo, advert or related covers', () => {
  const chapter = fromFixture('synthetic-madara-chapter');
  assert.equal(chapter.pages.length, 8);
  assert.equal(chapter.pages[0].src, 'https://cdn.example.com/manga_abc123/0012/01.webp');
  assert.equal(chapter.pages[7].src, 'https://cdn.example.com/manga_abc123/0012/08.webp');
});

test('ts reader: the image list comes out of the script, first server only', () => {
  const chapter = fromFixture('synthetic-ts-chapter');
  assert.equal(chapter.pages.length, 6);
  assert.equal(chapter.pages[0].src, 'https://cdn.example.com/glass/s2-07/001.jpg');
  assert.equal(chapter.pages[5].src, 'https://cdn.example.com/glass/s2-07/006.jpg');
});

for (const name of ['data-src', 'data-lazy-src', 'data-original', 'data-url']) {
  test(`${name} wins over a placeholder src`, () => {
    const body = run(4, (n) => `<img src="data:image/gif;base64,R0lGOD" ${name}=" ${cdn(n)} ">`);
    assert.deepEqual(srcs(body), pagesUpTo(4));
  });
}

test('srcset: the largest version, also when addresses hold commas', () => {
  const body = run(3, (n) => `<img src="/s.gif" srcset="https://cdn.example.com/w_300,q_80/${n}.jpg 300w, https://cdn.example.com/w_900,q_80/${n}.jpg 900w">`);
  assert.deepEqual(srcs(body), [1, 2, 3].map((n) => `https://cdn.example.com/w_900,q_80/${n}.jpg`));
});

test('relative addresses follow the page, or its base element', () => {
  const body = run(3, (n) => `<img src="img/${n}.jpg">`);
  assert.equal(srcs(body)[0], 'https://site.example.com/manga/iron-tide/chapter-3/img/1.jpg');
  assert.equal(srcs(body, '<base href="//static.example.com/x/">')[0], 'https://static.example.com/x/img/1.jpg');
});

test('pages inside noscript, once each', () => {
  const body = `<div>${run(4, (n) => `<img class="lazy" src="data:image/png;base64,AA"><noscript><img src="${cdn(n)}"></noscript>`)}</div>`;
  assert.deepEqual(srcs(body), pagesUpTo(4));
  const both = run(4, (n) => `<img data-src="${cdn(n)}"><noscript><img src="${cdn(n)}"></noscript>`);
  assert.deepEqual(srcs(both), pagesUpTo(4));
});

test('noscript kept as plain text by the parser', () => {
  const doc = parse(page(`<div class="reader">${run(3, () => '<noscript></noscript>')}</div>`));
  [...doc.querySelectorAll('noscript')].forEach((el, i) => { el.textContent = `<img src="${cdn(i + 1)}">`; });
  assert.deepEqual(findPages(doc, URL_, URL_, parse).map((p) => p.src), pagesUpTo(3));
});

test('decoys around and between the pages are dropped', () => {
  const body = `
    <header><img src="/logo.png" width="900" height="900"></header>
    <div class="entry">
      ${run(3, (n) => `<img src="${cdn(n)}">`)}
      <a href="https://shop.example.net/"><img src="https://ads.example.net/summer.jpg" width="300" height="250"></a>
      <img src="https://cdn.example.com/spacer.gif" width="1" height="1">
      ${run(3, (n) => `<img src="${cdn(n + 3)}">`)}
      <img src="/img/avatar-2.png" width="64" height="64">
    </div>
    <div class="related-posts">${run(4, (n) => `<img src="https://cdn.example.com/covers/${n}.jpg" width="600" height="900">`)}</div>
    <div class="grid">${run(4, (n) => `<a href="/manga/other-${n}/"><img src="https://cdn.example.com/c/cover${n}.jpg"></a>`)}</div>`;
  assert.deepEqual(srcs(body), pagesUpTo(6));
});

test('a strip of thumbnails beside the pages is not read as pages', () => {
  const body = `<div class="reader">${run(5, (n) => `<img src="${cdn(n)}">`)}</div>
    <div class="thumbs">${run(5, (n) => `<img src="https://cdn.example.com/thumbs/${n}.jpg">`)}</div>`;
  assert.deepEqual(srcs(body), pagesUpTo(5));
});

test('a series whose own name sounds like a decoy still opens', () => {
  const body = `<div class="reading-content">${run(6, (n) => `<img data-src="https://cdn.example.com/x/the-banner-saga-${n}.jpg">`)}</div>`;
  assert.equal(srcs(body).length, 6);
});

test('unnumbered pages keep document order', () => {
  const names = ['zeta', 'alpha', 'mu', 'beta'];
  const body = `<article>${names.map((n) => `<p><img src="https://cdn.example.com/h/${n}.jpg" width="800" height="1200"></p>`).join('')}</article>`;
  assert.deepEqual(srcs(body), names.map((n) => `https://cdn.example.com/h/${n}.jpg`));
});

test('pages in differing wrappers are all kept', () => {
  const body = `<div class="entry-content"><p><img src="${cdn(1)}"></p><div><a href="${cdn(2)}"><img src="${cdn(2)}"></a></div><figure><img src="${cdn(3)}"></figure></div>`;
  assert.deepEqual(srcs(body), pagesUpTo(3));
});

test('very short webtoon slices in a run are kept', () => {
  const heights = [1280, 1280, 220, 1280];
  const body = `<div class="viewer">${heights.map((h, i) => `<img src="${cdn(i + 1)}" width="800" height="${h}">`).join('')}</div>`;
  assert.deepEqual(srcs(body), pagesUpTo(4));
});

test('a webcomic page that links to the next page is a page', () => {
  const chapter = extract(page(`<div id="comic"><a rel="next" href="/comic/12"><img src="/strips/a.png"></a></div>`), 'https://strip.example.com/comic/11');
  assert.equal(chapter.kind, 'chapter');
  assert.equal(chapter.number, 11);
  assert.deepEqual(chapter.pages.map((p) => p.src), ['https://strip.example.com/strips/a.png']);
});

test('sizes count only as a pair', () => {
  const chapter = extract(page(`<div class="reader">
    <img src="${cdn(1)}" width="800"><img src="${cdn(2)}" width="100%" height="auto"><img src="${cdn(3)}" width="800" height="1200"></div>`), URL_);
  assert.deepEqual(chapter.pages.map((p) => [p.width, p.height]), [[null, null], [null, null], [800, 1200]]);
});

const inScript = (code) => srcs(`<div id="reader"></div><script>${code}</script>`);

test('script lists: plain arrays, single quotes and objects with sizes', () => {
  const list = pagesUpTo(4);
  assert.deepEqual(inScript(`var chapterImages = ${JSON.stringify(list)};`), list);
  assert.deepEqual(inScript(`var p = [${list.map((s) => `'${s}'`).join(', ')},];`), list);
  assert.deepEqual(inScript(`window.__DATA__ = {"tags":["a","b"],"pages":${JSON.stringify(list.map((url) => ({ url, width: 800, height: 1200 })))}}`), list);
  assert.deepEqual(inScript(`load({"images":["//cdn.example.com/one.jpg"]})`), ['https://cdn.example.com/one.jpg']);
});

test('script lists that are not pages are left alone', () => {
  assert.deepEqual(inScript('var a = ["001.jpg","002.jpg"]'), [], 'bare names need a folder nobody stated');
  assert.deepEqual(inScript('var a = ["/thumbs/1.jpg","/thumbs/2.jpg"]'), []);
  assert.deepEqual(inScript('var a = ["https://x.example.com/a.js","https://x.example.com/b.css"]'), []);
  const body = `<div class="reader">${run(5, (n) => `<img src="${cdn(n)}">`)}</div>
    <script>var covers = ${JSON.stringify(Array.from({ length: 9 }, (_, i) => `https://cdn.example.com/covers/${i}.jpg`))}</script>`;
  assert.deepEqual(srcs(body), pagesUpTo(5));
});

test('a script list completes a page that shows only its first images', () => {
  const body = `<div class="reader">${run(2, (n) => `<img src="${cdn(n)}" width="800" height="1200">`)}</div><script>var i = ${JSON.stringify(pagesUpTo(7))}</script>`;
  const chapter = extract(page(body), URL_);
  assert.deepEqual(chapter.pages.map((p) => p.src), pagesUpTo(7));
  assert.equal(chapter.pages[0].width, 800);
});

test('a column that says its sidebar is hidden is not a sidebar', () => {
  const images = [1, 2, 3, 4].map((n) => `<div class="page-break"><img src=" https://cdn.example.net/uploads/7/${n}f3bb874d4a3_1.webp" class="wp-manga-chapter-img"></div>`).join('');
  const column = (name) => extract(page(`<div class="main-col ${name}"><div class="reading-content">${images}</div></div>`),
    'https://toons.example.com/manga/iron-tide/chapter-1/').pages.length;
  assert.equal(column('sidebar-hidden'), 4);
  assert.equal(column('sidebar'), 0);
});
