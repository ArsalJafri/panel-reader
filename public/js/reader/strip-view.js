import { h } from './dom.js';
import { createSlot } from './slot.js';
import { createTaps } from './taps.js';
import { createGlide } from './glide.js';
import { trackPointers, trackSafariPinch, wheelPixels } from './pointer.js';
import { wheelZoom } from './zoom.js';
import {
  columnWidth, currentPage, pageAt, pickAnchor, pointIn, stripLayout, yOf,
} from './layout.js';

const LEAD = 180; // height of the card that leads back to the previous chapter
const SCREENS_AHEAD = 3;
const SCREENS_BEHIND = 1.5;
const MAX_SCALE = 3;
const TAP_SCALE = 2;

/** One continuous column. Every page has reserved space; only pages near the screen have
    elements. Zooming widens the column, so panning is ordinary scrolling. */
export function createStripView({ host, signal, onShow, onCross, onMiddleTap }) {
  const column = h('div', { class: 'reader-strip' });
  const scroller = h('div', { class: 'reader-scroll' }, column);
  const glide = createGlide(scroller);
  let screen = { width: 0, height: 0 };
  let chapter = null;
  let tops = [0];
  let left = 0;
  let scale = 1;
  let slots = new Map();
  let head = null;
  let tail = null;
  let shown = -1;
  // Where the reader was put, held until they scroll themselves: {page, end}.
  let pin = null;
  let expected = 0;
  let frame = 0;
  let scrolledAt = 0;

  const lead = () => (chapter.hasPrev ? LEAD : 0);
  const tailHeight = () => Math.max(300, Math.round(screen.height * 0.6));
  const isLoaded = (index) => chapter.store.status(index) === 'ready';

  function scrollTo(y) {
    scroller.scrollTop = y;
    expected = scroller.scrollTop;
  }

  function pinnedY() {
    return pin.end
      ? Math.max(tops[0], tops[pin.page + 1] - screen.height)
      : tops[pin.page];
  }

  /** Measures again and puts back whatever `anchor` says was at `atY` on screen. */
  function layout(anchor, atY = 0) {
    const width = Math.round(columnWidth(screen.width) * scale);
    const full = Math.max(screen.width, width);
    left = Math.round((full - width) / 2);
    tops = stripLayout(chapter.store.sizes, width, lead());
    column.style.width = `${full}px`;
    column.style.height = `${tops[tops.length - 1] + tailHeight()}px`;
    tail.style.top = `${tops[tops.length - 1]}px`;
    tail.style.height = `${tailHeight()}px`;
    for (const card of [head, tail]) if (card) card.style.width = `${screen.width}px`;
    for (const slot of slots.values()) place(slot, width);

    const before = scroller.scrollTop;
    const target = pin ? pinnedY() : anchor ? yOf(tops, anchor) - atY : before;
    if (Math.abs(target - before) >= 0.5) {
      scrollTo(target);
      glide.shift(target - before);
    }
    update();
  }

  function place(slot, width = Math.round(columnWidth(screen.width) * scale)) {
    slot.place({ left, top: tops[slot.index], width, height: tops[slot.index + 1] - tops[slot.index] });
  }

  /** Mounts what is near the screen, asks for its images, and reports the current page. */
  function update() {
    if (!chapter) return;
    const { count } = chapter.store;
    const y = scroller.scrollTop;
    const { height } = screen;
    const first = pageAt(tops, y);
    const last = pageAt(tops, y + height);
    const from = Math.min(first, pageAt(tops, y - height * SCREENS_BEHIND));
    const to = Math.min(count - 1, Math.max(last + 2, pageAt(tops, y + height * (1 + SCREENS_AHEAD))));

    const wanted = [];
    for (let i = first; i <= to; i += 1) wanted.push(i);
    for (let i = first - 1; i >= from; i -= 1) wanted.push(i);
    for (const [index, slot] of slots) {
      if (index < from || index > to) { slot.el.remove(); slots.delete(index); }
    }
    chapter.store.want(wanted, last - first + 1);
    for (const index of wanted) {
      if (slots.has(index)) continue;
      const slot = createSlot(index, chapter.store);
      place(slot);
      slots.set(index, slot);
      column.append(slot.el);
    }

    const page = pin ? pin.page : currentPage(tops, y, height);
    if (page !== shown) {
      shown = page;
      onShow({ pages: [page], card: null });
    }
  }

  function onImage(index, resized) {
    if (!resized) { slots.get(index)?.render(); return; }
    // This page counts as not loaded yet: its box is about to change shape.
    const anchor = pickAnchor(tops, scroller.scrollTop, screen.height, (i) => i !== index && isLoaded(i));
    slots.get(index)?.render();
    layout(anchor);
  }

  scroller.addEventListener('scroll', () => {
    if (!chapter) return;
    scrolledAt = performance.now();
    if (Math.abs(scroller.scrollTop - expected) > 2) pin = null;
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
  }, { passive: true, signal });
  scroller.addEventListener('pointerdown', () => glide.stop(), { signal });

  // --------------------------------------------------------------- zoom

  function setScale(next, point) {
    const wanted = Math.min(MAX_SCALE, Math.max(1, next));
    if (!chapter || wanted === scale) return;
    glide.stop();
    const anchor = pointIn(tops, scroller.scrollTop + point.y);
    const oldWidth = columnWidth(screen.width) * scale;
    const across = (scroller.scrollLeft + point.x - left) / oldWidth;
    scale = wanted;
    pin = null;
    scroller.classList.toggle('is-zoomed', scale > 1);
    layout(anchor, point.y);
    scroller.scrollLeft = left + across * columnWidth(screen.width) * scale - point.x;
  }

  function resetZoom() {
    if (scale === 1) return false;
    setScale(1, { x: screen.width / 2, y: screen.height / 2 });
    return true;
  }

  const taps = createTaps({
    isInstant: () => false,
    onTap: onMiddleTap,
    onDoubleTap: (point) => { if (!resetZoom()) setScale(TAP_SCALE, point); },
  });

  trackPointers(scroller, signal, {
    // Touch pans by native scrolling; this is for dragging with a mouse.
    isZoomed: () => scale > 1,
    onTap: (point) => {
      // A tap that only stops a fling is not a tap.
      if (chapter && performance.now() - scrolledAt > 120) taps.tap(point);
    },
    onPan: (dx, dy) => scroller.scrollBy(-dx, -dy),
  });

  const pinch = { size: 0, x: 0, y: 0 };
  function readPinch({ touches: [a, b] }) {
    const rect = scroller.getBoundingClientRect();
    return {
      size: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      x: (a.clientX + b.clientX) / 2 - rect.left,
      y: (a.clientY + b.clientY) / 2 - rect.top,
    };
  }
  scroller.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 2) return;
    event.preventDefault();
    Object.assign(pinch, readPinch(event));
  }, { passive: false, signal });
  scroller.addEventListener('touchmove', (event) => {
    if (event.touches.length !== 2 || !pinch.size) return;
    if (event.cancelable) event.preventDefault();
    const now = readPinch(event);
    setScale(scale * (now.size / pinch.size), pinch);
    scroller.scrollBy(pinch.x - now.x, pinch.y - now.y);
    Object.assign(pinch, now);
  }, { passive: false, signal });
  trackSafariPinch(scroller, signal, (factor, point) => setScale(scale * factor, point));
  scroller.addEventListener('wheel', (event) => {
    glide.stop();
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const rect = scroller.getBoundingClientRect();
    setScale(scale * wheelZoom(wheelPixels(event).dy),
      { x: event.clientX - rect.left, y: event.clientY - rect.top });
  }, { passive: false, signal });

  // ------------------------------------------------------------- moving

  function advance(distance, dir, repeat) {
    const max = scroller.scrollHeight - scroller.clientHeight;
    const y = glide.heading();
    if (dir > 0 ? y >= max - 2 : y <= 2) {
      if (!repeat) onCross(dir);
      return;
    }
    glide.by(dir * distance);
  }

  function goTo(page, end = false) {
    glide.stop();
    pin = { page, end };
    scrollTo(pinnedY());
    update();
  }

  return {
    el: scroller,
    resetZoom,
    goTo,
    perView: () => 1,
    turn: (dir, { repeat = false } = {}) => advance(screen.height * 0.85, dir, repeat),
    nudge: (dir, { repeat = false } = {}) => advance(screen.height * (repeat ? 0.08 : 0.16), dir, repeat),

    /** `end` puts the bottom of the page at the bottom of the screen. */
    open(next, page, dir = 0) {
      chapter = next;
      chapter.store.listen(onImage);
      head = chapter.hasPrev ? chapter.card('start') : null;
      tail = chapter.card('end');
      if (head) { head.style.top = '0px'; head.style.height = `${LEAD}px`; }
      column.replaceChildren(...[head, tail].filter(Boolean));
      shown = -1;
      pin = { page: Math.min(Math.max(0, page), chapter.store.count - 1), end: dir < 0 };
      layout();
    },

    configure() {},

    resize(size) {
      const anchor = chapter ? pointIn(tops, scroller.scrollTop) : null;
      screen = size;
      if (chapter) layout(anchor);
    },

    close() {
      if (!chapter) return;
      glide.stop();
      taps.cancel();
      cancelAnimationFrame(frame);
      frame = 0;
      chapter = null;
      slots = new Map();
      scale = 1;
      scroller.classList.remove('is-zoomed');
      column.replaceChildren();
    },
  };
}
