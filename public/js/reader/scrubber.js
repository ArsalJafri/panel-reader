import { h } from './dom.js';
import { scrubPage } from './layout.js';

/** Page scrubber. The range input carries the semantics; pointers are handled here, so that
    pressing anywhere on the track works the same in every browser. Moving is only
    committed on release, which keeps a drag across a long chapter from loading all of it. */
export function createScrubber({ signal, onPick, onBusy }) {
  const input = h('input', { type: 'range', min: 1, step: 1, 'aria-label': 'Page' });
  const bubble = h('output', { class: 'reader-bubble', 'aria-hidden': 'true' });
  const track = h('div', { class: 'reader-track' },
    h('div', { class: 'reader-track-fill' }), h('div', { class: 'reader-thumb' }), bubble);
  const el = h('div', { class: 'reader-scrubber' }, input, track);
  let count = 1;
  let page = 0;
  let rtl = false;
  let dragging = false;

  function draw(at, text) {
    input.value = at + 1;
    input.setAttribute('aria-valuetext', text);
    bubble.textContent = at + 1;
    el.style.setProperty('--at', count > 1 ? at / (count - 1) : 1);
  }

  const pageUnder = (event) => {
    const rect = track.getBoundingClientRect();
    return scrubPage(event.clientX - rect.left, rect.width, count, rtl);
  };

  let picked = 0;
  function drag(event) {
    picked = pageUnder(event);
    draw(picked, `Page ${picked + 1} of ${count}`);
  }
  function release(commit) {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('is-dragging');
    onBusy(false);
    if (commit) onPick(picked);
    else draw(page, `Page ${page + 1} of ${count}`);
  }

  el.addEventListener('pointerdown', (event) => {
    if (count < 2 || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    dragging = true;
    el.classList.add('is-dragging');
    onBusy(true);
    drag(event);
  }, { signal });
  el.addEventListener('pointermove', (event) => { if (dragging) drag(event); }, { signal });
  el.addEventListener('pointerup', () => release(true), { signal });
  el.addEventListener('pointercancel', () => release(false), { signal });
  // Only assistive technology gets here: keys are handled by the reader itself.
  input.addEventListener('input', () => onPick(Number(input.value) - 1), { signal });

  return {
    el,
    update(state) {
      ({ count, page, rtl } = state);
      input.max = count;
      input.disabled = count < 2;
      el.dir = rtl ? 'rtl' : 'ltr';
      if (!dragging) draw(page, state.text);
    },
  };
}
