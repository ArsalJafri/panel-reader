import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSpreads, columnWidth, currentPage, enoughToJudge, fitSpread, looksLikeStrip, pageAt, pagesPerView, pickAnchor, pointIn,
  scrubPage, spreadOf, stepFrom, stripLayout, tapZone, typicalRatio, yOf,
} from '../public/js/reader/layout.js';

const S = { width: 800, height: 1200 };
const D = { width: 1600, height: 1200 };
const U = { width: null, height: null };
const single = (n) => Array(n).fill(S);

test('cover alone, then pairs, last page alone when left over', () => {
  assert.deepEqual(buildSpreads(single(6)), [[0], [1, 2], [3, 4], [5]]);
  assert.deepEqual(buildSpreads(single(5)), [[0], [1, 2], [3, 4]]);
  assert.deepEqual(buildSpreads([]), []);
  assert.deepEqual(buildSpreads(single(1)), [[0]]);
});

test('offset pairs the first two pages', () => {
  assert.deepEqual(buildSpreads(single(5), { offset: 1 }), [[0, 1], [2, 3], [4]]);
});

test('double pages stand alone and pairing restarts after them', () => {
  assert.deepEqual(buildSpreads([S, S, D, S, S, S]), [[0], [1], [2], [3, 4], [5]]);
  assert.deepEqual(buildSpreads([D, S, S], { offset: 1 }), [[0], [1, 2]]);
  assert.deepEqual(buildSpreads([S, S, S, D], { offset: 1 }), [[0, 1], [2], [3]]);
});

test('a square page is not a double, an unknown one is treated as single', () => {
  assert.deepEqual(buildSpreads([S, { width: 900, height: 900 }, S]), [[0], [1, 2]]);
  assert.deepEqual(buildSpreads([U, U, U]), [[0], [1, 2]]);
});

test('one page per view', () => {
  assert.deepEqual(buildSpreads([S, D, S], { perView: 1, offset: 1 }), [[0], [1], [2]]);
});

test('every page appears exactly once, in order, for any mix', () => {
  for (let mask = 0; mask < 256; mask += 1) {
    const sizes = Array.from({ length: 8 }, (_, i) => (mask & (1 << i) ? D : S));
    for (const offset of [0, 1]) {
      const spreads = buildSpreads(sizes, { offset });
      assert.deepEqual(spreads.flat(), [0, 1, 2, 3, 4, 5, 6, 7]);
      for (const spread of spreads) if (spread.length === 2) assert.ok(spread.every((i) => sizes[i] === S));
    }
  }
});

test('two pages on wide screens only', () => {
  assert.equal(pagesPerView(1440, 900), 2);
  assert.equal(pagesPerView(1180, 820), 2);
  assert.equal(pagesPerView(844, 390), 2);
  assert.equal(pagesPerView(820, 1180), 1);
  assert.equal(pagesPerView(390, 844), 1);
  assert.equal(pagesPerView(500, 400), 1);
});

test('stepping goes through cards at both ends', () => {
  const spreads = buildSpreads(single(5));
  assert.equal(stepFrom(spreads, { pages: [0] }, 1), 1);
  assert.equal(stepFrom(spreads, { pages: [0] }, -1), -1);
  assert.equal(stepFrom(spreads, { pages: [3, 4] }, 1), 3);
  assert.equal(stepFrom(spreads, { card: 'end' }, -1), 2);
  assert.equal(stepFrom(spreads, { card: 'end' }, 1), 3);
  assert.equal(stepFrom(spreads, { card: 'start' }, 1), 0);
  assert.equal(stepFrom(spreads, { card: 'start' }, -1), -1);
});

test('stepping never skips a page when pairing shifted under the reader', () => {
  // Shown as [3,4]; page 1 has since turned out to be double, so pairs now start at 2.
  const spreads = buildSpreads([S, D, S, S, S, S]);
  assert.deepEqual(spreads, [[0], [1], [2, 3], [4, 5]]);
  assert.ok(spreads[stepFrom(spreads, { pages: [3, 4] }, 1)].includes(5));
  assert.ok(spreads[stepFrom(spreads, { pages: [3, 4] }, -1)].includes(2));
});

test('the page being read survives re-pairing', () => {
  const before = buildSpreads([U, U, U, U, U]);
  const after = buildSpreads([S, S, D, S, S]);
  const page = before[1][0];
  assert.ok(after[spreadOf(after, page)].includes(page));
});

test('pages touch at the spine, share a height and never overflow', () => {
  for (const [w, h] of [[1440, 900], [1181, 820], [844, 390], [777, 701]]) {
    for (const ratios of [[1.5, 1.5], [1.47, 1.41], [1.5], [0.7], [12, 1.5]]) {
      const { boxes: ltr, frame } = fitSpread(ratios, w, h);
      const { boxes: rtl } = fitSpread(ratios, w, h, true);
      for (const box of [...ltr, ...rtl]) {
        assert.ok(box.left >= 0 && box.top >= 0);
        assert.ok(box.left + box.width <= w && box.top + box.height <= h);
        assert.ok(Object.values(box).every(Number.isInteger));
      }
      assert.ok(frame.height === h || frame.width === w, 'fills one dimension exactly');
      if (ratios.length === 2) {
        assert.equal(ltr[0].left + ltr[0].width, ltr[1].left);
        assert.equal(rtl[1].left + rtl[1].width, rtl[0].left);
        assert.equal(ltr[0].height, ltr[1].height);
      }
    }
  }
});

test('tap zones mirror in right-to-left', () => {
  assert.equal(tapZone(20, 390), -1);
  assert.equal(tapZone(20, 390, true), 1);
  assert.equal(tapZone(370, 390, true), -1);
  assert.equal(tapZone(195, 390, true), 0);
  assert.equal(tapZone(500, 1440), 0);
});

test('scrubber maps both directions and clamps', () => {
  assert.equal(scrubPage(0, 100, 11), 0);
  assert.equal(scrubPage(100, 100, 11), 10);
  assert.equal(scrubPage(0, 100, 11, true), 10);
  assert.equal(scrubPage(-50, 100, 11, true), 10);
  assert.equal(scrubPage(500, 100, 11), 10);
  assert.equal(scrubPage(10, 0, 1), 0);
});

test('strip pages touch and rounding does not drift', () => {
  const sizes = Array(300).fill({ width: 799, height: 1133 });
  const tops = stripLayout(sizes, 390);
  assert.equal(tops.length, 301);
  assert.ok(tops.every(Number.isInteger));
  assert.ok(Math.abs(tops[300] - 300 * 390 * (1133 / 799)) <= 1);
});

test('unknown strip pages take the typical shape of the known ones', () => {
  const sizes = [{ width: 100, height: 300 }, U, { width: 100, height: 300 }, { width: 100, height: 900 }];
  assert.equal(typicalRatio(sizes), 3);
  assert.deepEqual(stripLayout(sizes, 100, 50), [50, 350, 650, 950, 1850]);
  assert.equal(typicalRatio([U]), 1.5);
});

test('position lookup clamps at both ends', () => {
  const tops = [100, 200, 500, 600];
  assert.equal(pageAt(tops, 0), 0);
  assert.equal(pageAt(tops, 199), 0);
  assert.equal(pageAt(tops, 200), 1);
  assert.equal(pageAt(tops, 9999), 2);
});

test('the last page counts once its end is on screen, however short it is', () => {
  const tops = [0, 1000, 2000, 2050];
  assert.equal(currentPage(tops, 0, 800), 0);
  assert.equal(currentPage(tops, 1000, 800), 1);
  assert.equal(currentPage(tops, 1250, 800), 2);
});

test('a point in the strip survives relayout, over pages and over cards', () => {
  const before = [100, 300, 700];
  const after = [100, 900, 1700];
  for (const [y, expected] of [[200, 500], [500, 1300], [40, 40], [750, 1750]]) {
    assert.equal(yOf(after, pointIn(before, y)), expected);
  }
});

test('the anchor is the first visible page that has its image', () => {
  const before = [0, 1000, 2000, 3000];
  const after = [0, 1800, 2800, 3800]; // page 0 grew by 800
  const anchor = pickAnchor(before, 900, 800, (i) => i === 1);
  assert.equal(yOf(after, anchor), 1700); // page 1 stays 100px below the top edge
  const nothingLoaded = pickAnchor(before, 1000, 800, () => false);
  assert.equal(yOf(after, nothingLoaded), 1800);
});

test('column is full width on phones and tablets, capped on desktop', () => {
  assert.equal(columnWidth(390), 390);
  assert.equal(columnWidth(820), 820);
  assert.equal(columnWidth(1440), 820);
});

const tall = { width: 800, height: 2400 };

test('layout is judged only once three images have loaded, or all of a shorter chapter', () => {
  assert.equal(enoughToJudge([tall, tall, null, null]), false);
  assert.equal(enoughToJudge([tall, null, tall, tall]), true);
  assert.equal(enoughToJudge([tall, null]), false);
  assert.equal(enoughToJudge([tall]), true);
  assert.equal(enoughToJudge([]), false);
});

test('strips are recognised by their median shape, exactly twice as tall included', () => {
  assert.equal(looksLikeStrip([tall, tall, S, null]), true);
  assert.equal(looksLikeStrip([tall, S, S]), false);
  assert.equal(looksLikeStrip([S, S, D]), false);
  assert.equal(looksLikeStrip([{ width: 800, height: 1600 }]), true);
  assert.equal(looksLikeStrip([{ width: 800, height: 1599 }]), false);
  assert.equal(looksLikeStrip([tall, null, S, null]), true); // median of 3 and 1.5
});
