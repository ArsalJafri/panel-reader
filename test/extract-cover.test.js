import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, page } from './fixtures/extract-helpers.js';
import { openLink } from '../public/js/extract/index.js';

const url = 'https://toons.example.com/comics/the-tides-machinations';
const list = [1, 2, 3].map((n) => `<a href="${url}/chapter/${n}">Chapter ${n}</a>`).join('');
const share = '<meta property="og:image" content="https://toons.example.com/og/comics/tides.jpg">';
const cdn = 'https://cdn.example.com/images';
const coverOf = (images, head = share) => extract(page(`<h1>The Tide's Machinations</h1>${images}${list}`, head), url).coverUrl;

// The markup of a site whose og:image is refused to every other page, seen on 2026-12-29.
test('the cover on the page comes before the picture made for sharing', () => {
  assert.equal(coverOf(`
    <img src="/images/logo.webp" alt="Toons" class="object-cover">
    <img src="${cdn}/banners/tides.jpg" alt="The Tide's Machinations" class="w-full object-cover">
    <img src="${cdn}/covers/tides.3ba589-400.webp" alt="The Tide’s Machinations" class="w-full object-cover">
    <img src="${cdn}/covers/another.a4d950-400.webp" alt="Another Series">`), `${cdn}/covers/tides.3ba589-400.webp`);
});

test('without a cover that names the series, the picture for sharing is used', () => {
  assert.equal(coverOf(`<img src="${cdn}/covers/another-400.webp" alt="Another Series">`), 'https://toons.example.com/og/comics/tides.jpg');
});

test('a WEBTOON link is refused before anything is fetched', async () => {
  const fetchPage = () => assert.fail('nothing should be fetched');
  for (const link of ['https://www.webtoons.com/en/action/x/list?title_no=1', 'm.webtoons.com/en/x']) {
    await assert.rejects(openLink(link, { fetchPage }), { name: 'LinkError', reason: 'webtoon' });
  }
  await assert.rejects(openLink('https://notwebtoons.com/x', {
    fetchPage: async () => { throw Object.assign(new Error(), { code: 'not-found' }); },
  }), { reason: 'not-found' });
});
