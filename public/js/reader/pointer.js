/* Raw input to intentions. Points are relative to the element. */

const SLOP = 8;
const TAP_MS = 500;
const CONTROLS = 'button, a, input, label';

const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** handlers: onTap(point), isZoomed(), onPan(dx, dy), and where the element takes all touch
    itself: onSwipeStart(), onSwipe(dx), onSwipeEnd(dx, velocity), onPinch(factor, from, to),
    onPinchEnd(). velocity is px per ms. */
export function trackPointers(el, signal, handlers) {
  const down = new Map();
  let mode = null; // 'press' | 'swipe' | 'pan' | 'pinch' | 'spent'
  let start = null;
  let trail = [];

  const pointOf = (event) => {
    const rect = el.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  function onDown(event) {
    if (event.target.closest(CONTROLS)) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = pointOf(event);
    down.set(event.pointerId, point);
    if (down.size === 1) {
      mode = 'press';
      start = { point, time: event.timeStamp, touch: event.pointerType !== 'mouse' };
      trail = [{ x: point.x, time: event.timeStamp }];
    } else if (down.size === 2 && handlers.onPinch) {
      if (mode === 'swipe') handlers.onSwipeEnd(0, 0);
      mode = 'pinch';
    }
  }

  function onMove(event) {
    const before = down.get(event.pointerId);
    if (!before) return;
    const point = pointOf(event);

    if (mode === 'pinch' && down.size === 2) {
      const [a, b] = [...down.values()];
      down.set(event.pointerId, point);
      const [c, d] = [...down.values()];
      handlers.onPinch(distance(c, d) / Math.max(1, distance(a, b)), middle(a, b), middle(c, d));
      return;
    }
    down.set(event.pointerId, point);

    const dx = point.x - start.point.x;
    const dy = point.y - start.point.y;
    if (mode === 'press' && Math.hypot(dx, dy) > SLOP) {
      if (handlers.isZoomed()) mode = 'pan';
      else if (start.touch && handlers.onSwipe && Math.abs(dx) > Math.abs(dy)) {
        mode = 'swipe';
        handlers.onSwipeStart();
      } else mode = 'spent';
      if (mode !== 'spent') el.setPointerCapture(event.pointerId);
    }
    if (mode === 'pan') handlers.onPan(point.x - before.x, point.y - before.y);
    if (mode === 'swipe') {
      trail.push({ x: point.x, time: event.timeStamp });
      while (trail.length > 2 && event.timeStamp - trail[0].time > 100) trail.shift();
      handlers.onSwipe(dx);
    }
  }

  function onEnd(event) {
    if (!down.has(event.pointerId)) return;
    const point = pointOf(event);
    const cancelled = event.type === 'pointercancel';
    down.delete(event.pointerId);

    if (mode === 'pinch') {
      // The finger that stays down carries on as a pan.
      if (down.size === 1) mode = 'pan';
      handlers.onPinchEnd();
    } else if (mode === 'swipe') {
      const span = Math.max(1, event.timeStamp - trail[0].time);
      const speed = (point.x - trail[0].x) / span;
      handlers.onSwipeEnd(cancelled ? 0 : point.x - start.point.x, cancelled ? 0 : speed);
      mode = null;
    } else if (mode === 'press' && !cancelled && event.timeStamp - start.time < TAP_MS) {
      handlers.onTap(point);
    }
    if (down.size === 0) mode = null;
  }

  el.addEventListener('pointerdown', onDown, { signal });
  el.addEventListener('pointermove', onMove, { signal });
  el.addEventListener('pointerup', onEnd, { signal });
  el.addEventListener('pointercancel', onEnd, { signal });
}

/** Trackpad pinches. Chrome and Firefox report them as ctrl+wheel, Safari on a Mac as
    gesture events (which iOS also fires alongside touches, where they are only silenced). */
export function trackSafariPinch(el, signal, onZoom) {
  const touch = 'ontouchstart' in window;
  let last = 1;
  el.addEventListener('gesturestart', (event) => { event.preventDefault(); last = 1; }, { signal });
  el.addEventListener('gesturechange', (event) => {
    event.preventDefault();
    if (touch) return;
    const rect = el.getBoundingClientRect();
    onZoom(event.scale / last, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    last = event.scale;
  }, { signal });
}

/** Wheel deltas in pixels, whatever unit the browser used. */
export function wheelPixels(event) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
  return { dx: event.deltaX * unit, dy: event.deltaY * unit };
}
