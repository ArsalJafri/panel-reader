import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createChapterCache, neighbours, sameUrl } from '../public/js/reader/chapters.js';
import { createProgress } from '../public/js/reader/progress.js';
import { createWheelSwipe } from '../public/js/reader/wheel.js';
import { UNZOOMED, clampView, zoomAt } from '../public/js/reader/zoom.js';

const list = ['1', '2', '3'].map((n) => ({ url: `https://a.test/${n}/`, label: `Chapter ${n}` }));

test('neighbours come from the list, whatever the page links say', () => {
  const { current, prev, next } = neighbours(list, 'https://a.test/2', { prevUrl: 'https://a.test/9' });
  assert.equal(current.label, 'Chapter 2');
  assert.equal(prev.label, 'Chapter 1');
  assert.equal(next.label, 'Chapter 3');
});

test('at the edge of the list the page links take over', () => {
  const page = { url: 'https://a.test/3/', prevUrl: null, nextUrl: 'https://a.test/4/' };
  assert.deepEqual(neighbours(list, 'https://a.test/3/', page).next, { url: 'https://a.test/4/', label: '' });
  assert.equal(neighbours(list, 'https://a.test/3/').next, null);
});

test('links that wrap around or point at the page itself are ignored', () => {
  assert.equal(neighbours(list, 'https://a.test/3/', { nextUrl: 'https://a.test/1/' }).next, null);
  assert.equal(neighbours(list, 'https://a.test/3/', { nextUrl: 'https://a.test/3#x' }).next, null);
});

test('a chapter missing from the list uses its links, with labels where known', () => {
  const { current, prev, next } = neighbours(list, 'https://a.test/2.5', {
    prevUrl: 'https://a.test/2', nextUrl: 'https://a.test/3',
  });
  assert.equal(current, null);
  assert.equal(prev.label, 'Chapter 2');
  assert.equal(next.label, 'Chapter 3');
});

test('addresses compare without fragment or trailing slash, but with their query', () => {
  assert.ok(sameUrl('https://a.test/x/', 'https://a.test/x#top'));
  assert.ok(!sameUrl('https://a.test/x?c=1', 'https://a.test/x?c=2'));
  assert.ok(!sameUrl(null, null));
});

test('chapter cache shares a request, forgets failures and stays small', async () => {
  let calls = 0;
  let broken = true;
  const cache = createChapterCache(async (url) => {
    calls += 1;
    if (broken) throw new Error(url);
    return url;
  }, 2);
  await assert.rejects(Promise.all([cache.get('a'), cache.get('a')]));
  assert.equal(calls, 1);
  broken = false;
  assert.equal(await cache.get('a'), 'a');
  await cache.get('b');
  await cache.get('c');
  assert.equal(calls, 4);
  await cache.get('a');
  assert.equal(calls, 5);
});

test('progress waits, sends only the latest, and flushes at once when asked', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const sent = [];
    const progress = createProgress((value) => sent.push(value.page));
    const at = (page) => ({ chapterUrl: 'c', page, pageCount: 9 });
    progress.set(at(1));
    progress.set(at(2));
    mock.timers.tick(900);
    assert.deepEqual(sent, []);
    mock.timers.tick(200);
    assert.deepEqual(sent, [2]);
    progress.set(at(3));
    progress.flush();
    progress.flush();
    mock.timers.tick(5000);
    assert.deepEqual(sent, [2, 3]);
    progress.set(at(3));
    progress.flush();
    assert.deepEqual(sent, [2, 3]);
  } finally {
    mock.timers.reset();
  }
});

/** Feeds sizes 16ms apart and returns the turns. */
function swipes(feed, sizes, from = 0) {
  return sizes.map((x, i) => feed(x, 0, from + i * 16)).filter(Boolean);
}
const flick = [2, 8, 20, 40, 60, 70, 62, 50, 40, 32, 25, 20, 16, 12, 9, 7, 5, 4, 3, 2, 2, 1, 1, 1];

test('one trackpad swipe with its momentum is one turn', () => {
  assert.deepEqual(swipes(createWheelSwipe(), flick), [1]);
  assert.deepEqual(swipes(createWheelSwipe(), flick.map((x) => -x)), [-1]);
});

test('a second swipe counts, during the momentum of the first or after a pause', () => {
  const feed = createWheelSwipe();
  assert.deepEqual(swipes(feed, [...flick, ...flick]), [1, 1]);
  assert.deepEqual(swipes(feed, flick, 5000), [1]);
});

test('vertical scrolling never turns', () => {
  const feed = createWheelSwipe();
  assert.ok(flick.every((y, i) => feed(y / 3, y, i * 16) === 0));
});

const frame = { left: 100, top: 0, width: 600, height: 900 };
const screen = { width: 800, height: 900 };

test('zooming keeps the chosen point still', () => {
  const point = { x: 400, y: 450 };
  const view = zoomAt(UNZOOMED, 2.5, point, frame, screen);
  assert.equal(400 * view.scale + view.x, 400);
  assert.equal(450 * view.scale + view.y, 450);
});

test('panning stops at the page edges and a narrow axis stays centred', () => {
  const view = clampView({ scale: 2, x: 9999, y: -9999 }, frame, screen);
  assert.equal(frame.left * 2 + view.x, 0);
  assert.equal(frame.height * 2 + view.y, screen.height);
  const slim = clampView({ scale: 1.2, x: 300, y: 0 }, { ...frame, left: 300, width: 200 }, screen);
  assert.equal(300 * 1.2 + slim.x, (800 - 240) / 2);
});

test('zooming back out ends exactly unzoomed', () => {
  const near = zoomAt(UNZOOMED, 3, { x: 10, y: 10 }, frame, screen);
  assert.deepEqual(zoomAt(near, 0.5, { x: 700, y: 800 }, frame, screen), UNZOOMED);
});

test('where the list leaves chapters out, the links on the page fill the gap', () => {
  const gappy = [1, 285, 286].map((number) => ({ url: `https://a.test/${number}`, label: `Episode ${number}`, number }));
  const page = { url: 'https://a.test/1', nextUrl: 'https://a.test/2' };
  assert.equal(neighbours(gappy, 'https://a.test/1', page).next.url, 'https://a.test/2');
  assert.equal(neighbours(gappy, 'https://a.test/1').next.number, 285);
  const later = { url: 'https://a.test/285', prevUrl: 'https://a.test/284', nextUrl: 'https://a.test/elsewhere' };
  assert.equal(neighbours(gappy, 'https://a.test/285', later).prev.url, 'https://a.test/284');
  assert.equal(neighbours(gappy, 'https://a.test/285', later).next.number, 286);
});
