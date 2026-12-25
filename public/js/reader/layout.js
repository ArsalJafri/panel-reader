/* Pure layout for both reading modes. No DOM in here.
   A size is {width, height}, either of which is null until the image has loaded. */

const DEFAULT_RATIO = 1.5;
const COLUMN_MAX = 820;
const FULL_BLEED_BELOW = 960;

const isKnown = (size) => size?.width > 0 && size?.height > 0;

/** Wider than tall: a double page drawn as one image. */
export const isDouble = (size) => isKnown(size) && size.width > size.height;

/** Median height / width of the sizes known so far, used to stand in for the others. */
export function typicalRatio(sizes, fallback = DEFAULT_RATIO) {
  const known = sizes.filter(isKnown).map((s) => s.height / s.width).sort((a, b) => a - b);
  return known.length ? known[known.length >> 1] : fallback;
}

export const ratioOf = (size, fallback = DEFAULT_RATIO) =>
  isKnown(size) ? size.height / size.width : fallback;

/** Whether enough images have loaded to tell the layout from their shape. `natural` has one
    entry per page, null until its image has loaded. */
export const enoughToJudge = (natural) =>
  natural.length > 0 && natural.filter(isKnown).length >= Math.min(3, natural.length);

/** Pages typically at least twice as tall as wide are slices of a vertical strip. */
export function looksLikeStrip(natural) {
  const ratios = natural.filter(isKnown).map((s) => s.height / s.width).sort((a, b) => a - b);
  const mid = ratios.length >> 1;
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return median >= 2;
}

// ---------------------------------------------------------------- spreads

/** Two pages wherever the screen is wide; on a short wide phone they are no smaller than one. */
export const pagesPerView = (width, height) => (width >= 600 && width > height ? 2 : 1);

/** Page indexes grouped into spreads, in reading order. */
export function buildSpreads(sizes, { perView = 2, offset = 0 } = {}) {
  const spreads = [];
  let i = 0;
  while (i < sizes.length) {
    const alone = perView === 1
      || (i === 0 && !offset)
      || i + 1 >= sizes.length
      || isDouble(sizes[i])
      || isDouble(sizes[i + 1]);
    spreads.push(alone ? [i] : [i, i + 1]);
    i += alone ? 1 : 2;
  }
  return spreads;
}

export const spreadOf = (spreads, page) => spreads.findIndex((s) => s.includes(page));

/** Where one turn leads, worked out from the pages on screen rather than a spread number, so
    that nothing is skipped when pairing has changed since they were laid out.
    `pages` is empty on the card before the first page or after the last one.
    Returns a spread index, -1 before the first page, spreads.length after the last. */
export function stepFrom(spreads, { pages = [], card = null }, dir) {
  if (card === 'end') return dir < 0 ? spreads.length - 1 : spreads.length;
  if (card === 'start') return dir > 0 ? 0 : -1;
  const target = dir > 0 ? pages[pages.length - 1] + 1 : pages[0] - 1;
  if (target < 0) return -1;
  const found = spreadOf(spreads, target);
  return found < 0 ? spreads.length : found;
}

/** Largest boxes that fit, pages at one height and touching at the spine. `ratios` and the
    returned boxes are in reading order. Edges are whole pixels, rounded from the running
    total, so no seam shows at the spine or down the side of a phone. */
export function fitSpread(ratios, width, height, rtl = false) {
  const across = ratios.reduce((sum, r) => sum + 1 / r, 0);
  const exact = Math.min(height, width / across);
  const tall = Math.round(exact);
  let run = 0;
  const edges = ratios.map((r) => Math.round(run += exact / r));
  const widths = edges.map((edge, i) => edge - (edges[i - 1] ?? 0));
  const total = edges[edges.length - 1];
  const left = Math.floor((width - total) / 2);
  const top = Math.floor((height - tall) / 2);
  let x = rtl ? left + total : left;
  const boxes = widths.map((w) => {
    if (rtl) x -= w;
    const box = { left: x, top, width: w, height: tall };
    if (!rtl) x += w;
    return box;
  });
  return { boxes, frame: { left, top, width: total, height: tall } };
}

/** 1 forward, -1 back, 0 the middle. */
export function tapZone(x, width, rtl = false) {
  const edge = Math.min(width * 0.3, 340);
  const side = x < edge ? -1 : x > width - edge ? 1 : 0;
  return side && rtl ? -side : side;
}

/** Page under a point on the scrubber. */
export function scrubPage(x, width, count, rtl = false) {
  const part = Math.min(1, Math.max(0, width > 0 ? x / width : 0));
  return Math.round((rtl ? 1 - part : part) * (count - 1));
}

// ------------------------------------------------------------------ strip

export const columnWidth = (width) => (width < FULL_BLEED_BELOW ? width : COLUMN_MAX);

/** tops[i] is where page i starts, tops[count] where the last one ends. Edges are rounded
    from the running total, so neighbours always touch and errors never add up. */
export function stripLayout(sizes, width, start = 0) {
  const ratio = typicalRatio(sizes);
  const tops = [start];
  let y = start;
  for (const size of sizes) {
    y += width * ratioOf(size, ratio);
    tops.push(Math.round(y));
  }
  return tops;
}

/** The page at height y, clamped to the first and last. */
export function pageAt(tops, y) {
  let low = 0;
  let high = tops.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (tops[mid] <= y) low = mid;
    else high = mid - 1;
  }
  return Math.max(0, low);
}

/** The page being read: the one at 40% of the screen, or the last once its end is in view. */
export function currentPage(tops, scrollTop, viewHeight) {
  const count = tops.length - 1;
  if (scrollTop + viewHeight >= tops[count] - 2) return count - 1;
  return pageAt(tops, scrollTop + viewHeight * 0.4);
}

/** A point in the strip as page + fraction of that page, which survives any relayout. */
export function pointIn(tops, y) {
  const page = pageAt(tops, y);
  const height = tops[page + 1] - tops[page];
  // Outside the pages (over a card) the distance stays in pixels.
  if (y < tops[page]) return { page, part: 0, extra: y - tops[page] };
  if (y > tops[page + 1]) return { page, part: 1, extra: y - tops[page + 1] };
  return { page, part: height ? (y - tops[page]) / height : 0, extra: 0 };
}

export const yOf = (tops, { page, part, extra }) =>
  tops[page] + part * (tops[page + 1] - tops[page]) + extra;

/** What must not move on screen while sizes change: the first visible page whose image is
    already there, else whatever sits at the top edge. */
export function pickAnchor(tops, scrollTop, viewHeight, isLoaded) {
  const first = pageAt(tops, scrollTop);
  for (let i = first; i < tops.length - 1 && tops[i] < scrollTop + viewHeight; i += 1) {
    if (isLoaded(i) && tops[i + 1] > scrollTop) {
      return i === first ? pointIn(tops, scrollTop) : { page: i, part: 0, extra: scrollTop - tops[i] };
    }
  }
  return pointIn(tops, scrollTop);
}
