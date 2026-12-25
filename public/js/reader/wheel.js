/* Turns the stream of wheel events from a horizontal trackpad swipe into single turns.
   Momentum keeps events coming for up to a second after the fingers lift, so a turn locks
   until the stream stops, or fades and then clearly picks up again. */

const THRESHOLD = 40;
const QUIET_MS = 180;
const MIN_GAP_MS = 220;

export function createWheelSwipe() {
  let last = -Infinity;
  let sum = 0;
  let turnedAt = null;
  let peak = 0;
  let floor = Infinity;

  /** Returns the sign of deltaX when this event completes a swipe, else 0. */
  return function feed(deltaX, deltaY, time) {
    if (time - last > QUIET_MS) { sum = 0; turnedAt = null; }
    last = time;
    const size = Math.abs(deltaX);

    if (turnedAt !== null) {
      peak = Math.max(peak, size);
      const fading = size < peak * 0.6 || floor < Infinity;
      if (fading) floor = Math.min(floor, size);
      const again = fading && size > floor * 2 + 12 && time - turnedAt > MIN_GAP_MS;
      if (!again) return 0;
      sum = 0;
      turnedAt = null;
    }

    if (size <= Math.abs(deltaY)) return 0;
    if (Math.sign(deltaX) !== Math.sign(sum)) sum = 0;
    sum += deltaX;
    if (Math.abs(sum) < THRESHOLD) return 0;
    turnedAt = time;
    peak = size;
    floor = Infinity;
    return Math.sign(sum);
  };
}
