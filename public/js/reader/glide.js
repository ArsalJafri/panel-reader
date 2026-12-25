import { reducedMotion } from './dom.js';

/** Eased scrolling for the keyboard. Repeated presses extend the same movement instead of
    restarting it, and `shift` keeps it on course when content above changes height. */
export function createGlide(scroller) {
  let target = 0;
  let at = 0;
  let frame = 0;
  let last = 0;

  function step(time) {
    const elapsed = Math.min(50, time - last);
    last = time;
    at += (target - at) * (1 - Math.exp(-elapsed / 70));
    if (Math.abs(target - at) < 0.5) at = target;
    scroller.scrollTop = at;
    frame = at === target ? 0 : requestAnimationFrame(step);
  }

  const stop = () => { cancelAnimationFrame(frame); frame = 0; };

  return {
    stop,
    /** Where the scroller is, or is on its way to. */
    heading: () => (frame ? target : scroller.scrollTop),
    by(delta) {
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (!frame) { at = scroller.scrollTop; target = at; }
      target = Math.max(0, Math.min(max, target + delta));
      if (reducedMotion()) { stop(); scroller.scrollTop = target; return; }
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    },
    shift(delta) { at += delta; target += delta; },
  };
}
