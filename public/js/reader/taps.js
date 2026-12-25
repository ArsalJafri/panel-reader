/* Tells single taps from double taps. A tap that `isInstant` claims (the page-turning edges)
   acts at once, because waiting to see whether a second one follows would make every turn
   feel late, and quick taps there mean "turn twice". */

const DOUBLE_MS = 260;
const DOUBLE_PX = 40;

export function createTaps({ isInstant, onTap, onDoubleTap }) {
  let waiting = null;

  function cancel() {
    if (waiting) clearTimeout(waiting.timer);
    waiting = null;
  }

  return {
    cancel,
    tap(point) {
      if (waiting && Math.hypot(point.x - waiting.point.x, point.y - waiting.point.y) < DOUBLE_PX) {
        cancel();
        onDoubleTap(point);
        return;
      }
      cancel();
      if (isInstant(point)) {
        onTap(point);
        return;
      }
      waiting = {
        point,
        timer: setTimeout(() => { waiting = null; onTap(point); }, DOUBLE_MS),
      };
    },
  };
}
