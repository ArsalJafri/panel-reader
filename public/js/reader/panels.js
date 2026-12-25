import { h } from './dom.js';
import { sameUrl } from './chapters.js';

function choices(legend, name, options, value, onPick) {
  return h('fieldset', { class: 'reader-choice' },
    h('legend', { text: legend }),
    h('div', { class: 'reader-choice-row' }, ...options.map(([key, text]) => h('label', {},
      h('input', {
        type: 'radio', name, value: key, checked: key === value, onchange: () => onPick(key),
      }),
      h('span', { text })))));
}

const fullscreenElement = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
const canFullscreen = (el) => Boolean(document.fullscreenEnabled ?? document.webkitFullscreenEnabled)
  && Boolean(el.requestFullscreen ?? el.webkitRequestFullscreen);

export function createFullscreen(el, signal, onChange) {
  for (const type of ['fullscreenchange', 'webkitfullscreenchange']) {
    document.addEventListener(type, onChange, { signal });
  }
  const isOn = () => fullscreenElement() === el;
  const leave = () => (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
  return {
    supported: canFullscreen(el),
    isOn,
    toggle() {
      if (!canFullscreen(el)) return;
      const change = isOn() ? leave() : (el.requestFullscreen ?? el.webkitRequestFullscreen).call(el);
      change?.catch?.(() => {}); // the browser may refuse; nothing changes then
    },
    exit() { if (isOn()) leave()?.catch?.(() => {}); },
  };
}

export function settingsPanel({ mode, direction, offset, perView }, fullscreen, onChange) {
  const spread = mode === 'spread';
  return [
    choices('Layout', 'reader-mode', [['spread', 'Pages'], ['strip', 'Scroll']], mode,
      (value) => onChange({ mode: value })),
    spread && choices('Direction', 'reader-direction', [['rtl', 'Right to left'], ['ltr', 'Left to right']],
      direction, (value) => onChange({ direction: value })),
    spread && h('label', { class: 'reader-check' },
      h('input', {
        type: 'checkbox',
        checked: Boolean(offset),
        onchange: (event) => onChange({ offset: event.target.checked ? 1 : 0 }),
      }),
      h('span', {},
        h('span', { text: 'Shift pairing by one page' }),
        perView === 1 && h('small', { text: 'Shows when two pages fit side by side' }))),
    fullscreen.supported && h('button', {
      type: 'button',
      class: 'reader-button',
      text: fullscreen.isOn() ? 'Leave full screen' : 'Full screen',
      onclick: () => fullscreen.toggle(),
    }),
  ].filter(Boolean);
}

export function chapterList(chapters, currentUrl, onPick) {
  return h('ol', { class: 'reader-chapters' }, ...chapters.map((chapter) => {
    const current = sameUrl(chapter.url, currentUrl);
    return h('li', {}, h('button', {
      type: 'button',
      'aria-current': current ? 'true' : null,
      text: chapter.label || chapter.url,
      onclick: () => onPick(chapter.url),
    }));
  }));
}
