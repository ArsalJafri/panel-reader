import { h, reducedMotion } from './dom.js';
import { createSlot } from './slot.js';
import { createTaps } from './taps.js';
import { trackPointers, trackSafariPinch, wheelPixels } from './pointer.js';
import { createWheelSwipe } from './wheel.js';
import { UNZOOMED, TAP_ZOOM, clampView, isZoomed, wheelZoom, zoomAt } from './zoom.js';
import {
  buildSpreads, fitSpread, isDouble, pagesPerView, ratioOf, spreadOf, stepFrom, tapZone, typicalRatio,
} from './layout.js';

const AHEAD = 3;
const BEHIND = 1;
const NUDGE = 0.045; // how far a tapped turn travels, as part of the screen
const FLICK = 0.35; // px per ms

/** Pages side by side. One "sheet" per spread; only the one on screen and its two
    neighbours are in the DOM. */
export function createSpreadView({ host, signal, onShow, onCross, onMiddleTap }) {
  const [duration, easing] = turnTiming(host);
  const stage = h('div', { class: 'reader-stage' });
  let screen = { width: 0, height: 0 };
  let rtl = false;
  let offset = 0;
  let chapter = null; // {store, hasPrev, hasNext, card(side)}
  let here = { pages: [], card: null };
  let sheets = new Map();
  let leaving = null;
  let running = [];
  let view = UNZOOMED;

  // ------------------------------------------------------------- layout

  const spreads = () => buildSpreads(chapter.store.sizes, {
    perView: pagesPerView(screen.width, screen.height), offset,
  });

  function placeAt(list, index) {
    if (index < 0) return chapter.hasPrev ? { pages: [], card: 'start' } : null;
    if (index >= list.length) return { pages: [], card: 'end' };
    return { pages: list[index], card: null };
  }

  const keyOf = (place) => place.card ?? place.pages.join('-');
  const beside = (dir) => placeAt(spreads(), stepFrom(spreads(), here, dir));

  function sheetFor(place) {
    const key = keyOf(place);
    const existing = sheets.get(key);
    if (existing) return existing;
    const slots = place.pages.map((page) => createSlot(page, chapter.store));
    const inner = h('div', { class: 'reader-zoom' }, ...slots.map((slot) => slot.el),
      place.card && chapter.card(place.card));
    const sheet = { key, slots, inner, el: h('div', { class: 'reader-sheet' }, inner), frame: null };
    return sheet;
  }

  function fit(sheet) {
    if (!sheet.slots.length) return;
    const { sizes } = chapter.store;
    const guess = typicalRatio(sizes.filter((size) => !isDouble(size)));
    const ratios = sheet.slots.map((slot) => ratioOf(sizes[slot.index], guess));
    const { boxes, frame } = fitSpread(ratios, screen.width, screen.height, rtl);
    sheet.slots.forEach((slot, i) => slot.place(boxes[i]));
    sheet.frame = frame;
  }

  /** Brings the DOM in line with `here`. */
  function render() {
    const next = new Map();
    for (const place of [here, beside(1), beside(-1)]) {
      if (!place || next.has(keyOf(place))) continue;
      const sheet = sheetFor(place);
      next.set(sheet.key, sheet);
    }
    for (const sheet of sheets.values()) {
      if (next.get(sheet.key) !== sheet && sheet !== leaving) sheet.el.remove();
    }
    sheets = next;
    for (const sheet of sheets.values()) {
      if (!sheet.el.isConnected) stage.append(sheet.el);
      sheet.slots.forEach((slot) => slot.render());
      fit(sheet);
      const current = sheet.key === keyOf(here);
      sheet.el.classList.toggle('is-here', current);
      sheet.el.inert = !current;
    }
    applyZoom();
  }

  const current = () => sheets.get(keyOf(here));

  function loadAround() {
    const list = spreads();
    let at = here.card === 'end' ? list.length : here.card === 'start' ? -1 : spreadOf(list, here.pages[0]);
    const wanted = [...here.pages];
    for (let i = 1; i <= AHEAD; i += 1) wanted.push(...(list[at + i] ?? []));
    for (let i = 1; i <= BEHIND; i += 1) wanted.push(...(list[at - i] ?? []));
    chapter.store.want(wanted, Math.max(1, here.pages.length));
  }

  function show(place) {
    here = place;
    view = UNZOOMED;
    loadAround();
    render();
    onShow(here);
  }

  /** After pairing changed: stay on the page that was being read. */
  function rehome() {
    if (!here.card) {
      const list = spreads();
      here = placeAt(list, spreadOf(list, here.pages[0]));
    }
  }

  function onImage(index, resized) {
    if (resized && here.pages.length === 2 && here.pages.some((p) => isDouble(chapter.store.sizes[p]))) {
      settle();
      rehome();
      loadAround();
      render();
      onShow(here);
      return;
    }
    if (resized) {
      loadAround();
      render();
    } else for (const sheet of sheets.values()) sheet.slots.forEach((s) => s.index === index && s.render());
  }

  // ------------------------------------------------------------- turning

  const sideOf = (dir) => (rtl ? -dir : dir);

  /** Jump to the end state of whatever is moving. */
  function settle() {
    running.forEach((animation) => animation.cancel());
    running = [];
    for (const sheet of sheets.values()) {
      sheet.el.style.transform = '';
      sheet.el.classList.remove('is-moving');
    }
    if (leaving) {
      leaving.el.classList.remove('is-moving');
      if (sheets.get(leaving.key) !== leaving) leaving.el.remove();
      leaving = null;
    }
  }

  function animate(moves) {
    if (reducedMotion()) { settle(); return; }
    running = moves.map(([sheet, from, to]) => {
      sheet.el.classList.add('is-moving');
      sheet.el.style.transform = '';
      return sheet.el.animate([from, to].map(({ x, opacity = 1 }) => (
        { transform: `translate3d(${x}px, 0, 0)`, opacity }
      )), { duration, easing, fill: 'both' });
    });
    const batch = running;
    Promise.all(batch.map((a) => a.finished)).then(() => {
      if (running === batch) settle();
    }, () => {});
  }

  function moveTo(place, dir, draggedFrom = null) {
    const old = current();
    leaving = old;
    show(place);
    const incoming = current();
    if (incoming === old) { leaving = null; return; }
    const side = sideOf(dir);
    if (draggedFrom === null) {
      const step = side * Math.min(60, screen.width * NUDGE);
      animate([[old, { x: 0 }, { x: -step, opacity: 0 }], [incoming, { x: step, opacity: 0 }, { x: 0 }]]);
    } else {
      const { width } = screen;
      animate([[old, { x: draggedFrom }, { x: -side * width }],
        [incoming, { x: draggedFrom + side * width }, { x: 0 }]]);
    }
  }

  function turn(dir, { repeat = false, draggedFrom = null } = {}) {
    if (!chapter) return;
    settle();
    const leavingChapter = (here.card === 'end' && dir > 0) || (here.card === 'start' && dir < 0);
    if (leavingChapter) {
      if (!repeat) onCross(dir);
      return;
    }
    const place = beside(dir);
    if (place) moveTo(place, dir, draggedFrom);
    else if (draggedFrom === null) bump(dir);
  }

  /** Nothing further this way: lean a little and come back. */
  function bump(dir) {
    if (reducedMotion()) return;
    const x = -sideOf(dir) * 14;
    running = [current().el.animate(
      [{ transform: 'none' }, { transform: `translate3d(${x}px, 0, 0)` }, { transform: 'none' }],
      { duration, easing: 'ease-out' },
    )];
  }

  // -------------------------------------------------------------- swipe

  const dirOfDrag = (dx) => (dx === 0 ? 0 : -Math.sign(dx) * (rtl ? -1 : 1));

  function swipe(dx) {
    if (!chapter) return null; // it changed under the finger
    const dir = dirOfDrag(dx);
    const neighbour = dir ? beside(dir) : null;
    // On a card, one more swipe outwards leaves the chapter; there is no sheet to pull in.
    const outwards = here.card === (dir > 0 ? 'end' : 'start');
    const crosses = outwards && (dir > 0 ? chapter.hasNext : chapter.hasPrev);
    const free = outwards ? crosses : Boolean(neighbour);
    const x = free ? dx : dx * 0.25;
    for (const sheet of sheets.values()) {
      const isHere = sheet === current();
      const isNext = free && !crosses && sheet.key === keyOf(neighbour);
      sheet.el.classList.toggle('is-moving', isHere || isNext);
      if (isHere) sheet.el.style.transform = `translate3d(${x}px, 0, 0)`;
      else if (isNext) sheet.el.style.transform = `translate3d(${x + sideOf(dir) * screen.width}px, 0, 0)`;
      else sheet.el.style.transform = '';
    }
    return { x, dir, neighbour: free && !crosses ? sheets.get(keyOf(neighbour)) : null, free };
  }

  function endSwipe(dx, velocity) {
    const state = swipe(dx);
    if (!state) return;
    const { x, dir, neighbour, free } = state;
    const flicked = Math.abs(velocity) > FLICK && Math.sign(velocity) === Math.sign(dx);
    const reversed = Math.abs(velocity) > FLICK && !flicked;
    if (free && !reversed && (flicked || Math.abs(dx) > screen.width * 0.25)) {
      turn(dir, { draggedFrom: x });
      return;
    }
    const home = [[current(), { x }, { x: 0 }]];
    const far = sideOf(dir) * screen.width;
    if (neighbour) home.push([neighbour, { x: x + far }, { x: far }]);
    animate(home);
  }

  // --------------------------------------------------------------- zoom

  function applyZoom() {
    for (const sheet of sheets.values()) {
      sheet.inner.style.transform = sheet === current() && isZoomed(view)
        ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})` : '';
    }
    stage.classList.toggle('is-zoomed', isZoomed(view));
  }

  function zoomBy(factor, from, to = from) {
    const sheet = current();
    if (!sheet?.frame) return;
    if (running.length) settle();
    view = zoomAt(view, view.scale * factor, from, sheet.frame, screen, to);
    applyZoom();
  }

  function zoomSmoothly(next) {
    const sheet = current();
    const before = sheet.inner.style.transform || 'none';
    view = next;
    applyZoom();
    if (reducedMotion()) return;
    sheet.inner.animate([{ transform: before }, { transform: sheet.inner.style.transform || 'none' }],
      { duration, easing });
  }

  function resetZoom() {
    if (!isZoomed(view)) return false;
    zoomSmoothly(UNZOOMED);
    return true;
  }

  function pan(dx, dy) {
    if (!isZoomed(view)) return;
    view = clampView({ ...view, x: view.x + dx, y: view.y + dy }, current().frame, screen);
    applyZoom();
  }

  // -------------------------------------------------------------- input

  const taps = createTaps({
    isInstant: ({ x }) => !isZoomed(view) && tapZone(x, screen.width, rtl) !== 0,
    onTap({ x }) {
      const zone = isZoomed(view) ? 0 : tapZone(x, screen.width, rtl);
      if (zone) turn(zone);
      else onMiddleTap();
    },
    onDoubleTap(point) {
      const sheet = current();
      if (resetZoom() || !sheet?.frame) return;
      settle();
      zoomSmoothly(zoomAt(view, TAP_ZOOM, point, sheet.frame, screen));
    },
  });

  trackPointers(stage, signal, {
    isZoomed: () => isZoomed(view),
    onTap: (point) => chapter && taps.tap(point),
    onPan: pan,
    onSwipeStart: settle,
    onSwipe: swipe,
    onSwipeEnd: endSwipe,
    onPinch: zoomBy,
    onPinchEnd: () => { if (view.scale < 1.08) resetZoom(); },
  });
  trackSafariPinch(stage, signal, zoomBy);

  const feedWheel = createWheelSwipe();
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    if (!chapter) return;
    const { dx, dy } = wheelPixels(event);
    const rect = stage.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) {
      zoomBy(wheelZoom(dy), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    } else if (isZoomed(view)) pan(-dx, -dy);
    else {
      const side = feedWheel(dx, dy, event.timeStamp);
      if (side) turn(sideOf(side));
    }
  }, { passive: false, signal });

  return {
    el: stage,
    resetZoom,
    turn,

    open(next, page, dir = 0) {
      chapter = next;
      chapter.store.listen(onImage);
      const list = spreads();
      const place = placeAt(list, spreadOf(list, Math.min(Math.max(0, page), chapter.store.count - 1)));
      show(place);
      if (dir && !reducedMotion()) {
        const x = sideOf(dir) * Math.min(60, screen.width * NUDGE);
        animate([[current(), { x, opacity: 0 }, { x: 0 }]]);
      }
    },

    goTo(page) {
      settle();
      const list = spreads();
      show(placeAt(list, spreadOf(list, page)));
    },

    /** Moves by a small step for the up and down arrows; here that is a page turn. */
    nudge: turn,

    configure(options) {
      rtl = options.direction === 'rtl';
      offset = options.offset;
      if (chapter) this.resize(screen);
    },

    resize(size) {
      screen = size;
      if (!chapter) return;
      settle();
      rehome();
      show(here);
    },

    perView: () => pagesPerView(screen.width, screen.height),

    close() {
      if (!chapter) return;
      settle();
      taps.cancel();
      chapter = null;
      sheets = new Map();
      view = UNZOOMED;
      stage.classList.remove('is-zoomed');
      stage.replaceChildren();
    },
  };
}

/** Reads the shared --turn token, e.g. "260ms cubic-bezier(...)". */
function turnTiming(el) {
  const [, time, curve] = /^\s*([\d.]+)ms\s+(.+?)\s*$/.exec(getComputedStyle(el).getPropertyValue('--turn')) ?? [];
  return [Number(time) || 260, curve || 'ease-out'];
}
