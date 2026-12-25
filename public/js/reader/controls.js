import { h, icon, setIcon } from './dom.js';
import { createScrubber } from './scrubber.js';
import { chapterList, settingsPanel } from './panels.js';

const HIDE_AFTER = 3500;
const EDGE = 84; // px from the top or bottom where the mouse brings the bars up

const iconButton = (name, label, onclick) =>
  h('button', { type: 'button', class: 'reader-icon', 'aria-label': label, title: label, onclick }, icon(name));

/** Top and bottom bars and their two panels. `on` holds the reader's actions. */
export function createControls({ root, signal, series, fullscreen, on }) {
  let state = null;
  let shown = false;
  let pinned = false; // stays up while a chapter opens or has failed
  let hovering = false;
  let scrubbing = false;
  let timer = null;
  let pinTimer = null;
  let shownBefore = false;
  let panel = null; // {name, el, opener}

  // ---------------------------------------------------------------- bars

  const label = h('p', { class: 'reader-label' });
  const back = iconButton('back', 'Back to the series', on.exit);
  const top = h('header', { class: 'reader-bar reader-top' }, back,
    h('div', { class: 'reader-heading' }, h('h1', { class: 'reader-title', text: series.title }), label));

  const scrubber = createScrubber({
    signal,
    onPick: on.pick,
    onBusy(busy) { scrubbing = busy; keepUp(); },
  });
  const count = h('p', { class: 'reader-count' });
  const older = iconButton('skipLeft', 'Previous chapter', () => on.step(-1));
  const newer = iconButton('skipRight', 'Next chapter', () => on.step(1));
  const list = h('button', { type: 'button', class: 'reader-tool', 'aria-expanded': 'false', onclick: () => togglePanel('chapters') },
    icon('list'), h('span', { text: 'Chapters' }));
  const gear = h('button', { type: 'button', class: 'reader-tool', 'aria-expanded': 'false', onclick: () => togglePanel('settings') },
    icon('sliders'), h('span', { text: 'Settings' }));
  const line = h('div', { class: 'reader-line' }, older, scrubber.el, newer);
  const bottom = h('footer', { class: 'reader-bar reader-bottom' }, line, count,
    h('div', { class: 'reader-tools' }, list, gear));

  const summon = h('button', { type: 'button', class: 'reader-summon', text: 'Show controls', onclick: () => { show(); back.focus(); } });
  const live = h('p', { class: 'reader-live', 'aria-live': 'polite' });
  root.prepend(summon);
  root.append(top, bottom, live);
  for (const bar of [top, bottom]) bar.inert = true;

  // ---------------------------------------------------- showing and hiding

  const inUse = () => pinned || panel || scrubbing || hovering
    || [top, bottom].some((bar) => bar.querySelector(':focus-visible'));

  function keepUp() {
    clearTimeout(timer);
    if (!shown) return;
    timer = setTimeout(() => (inUse() ? keepUp() : hide()), HIDE_AFTER);
  }

  function setShown(value) {
    shown = value;
    root.classList.toggle('has-controls', value);
    for (const bar of [top, bottom]) bar.inert = !value;
    summon.hidden = value;
    clearTimeout(timer);
  }

  function show() {
    if (!shown) setShown(true);
    keepUp();
  }

  function hide() {
    if (!shown || pinned) return false;
    closePanel();
    const hadFocus = top.contains(document.activeElement) || bottom.contains(document.activeElement);
    setShown(false);
    hovering = false;
    if (hadFocus) root.focus({ preventScroll: true });
    return true;
  }

  root.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    const { top: y, height } = root.getBoundingClientRect();
    const at = event.clientY - y;
    if (at < EDGE || at > height - EDGE) show();
  }, { signal });
  for (const bar of [top, bottom]) {
    bar.addEventListener('pointerenter', (event) => { hovering = event.pointerType === 'mouse'; }, { signal });
    bar.addEventListener('pointerleave', () => { hovering = false; keepUp(); }, { signal });
    bar.addEventListener('click', keepUp, { signal });
  }

  // -------------------------------------------------------------- panels

  function fillPanel() {
    if (panel.name === 'chapters') {
      panel.body.replaceChildren(chapterList(series.chapters, state.chapterUrl, (url) => {
        closePanel();
        on.openChapter(url);
      }));
    } else panel.body.replaceChildren(...settingsPanel(state, fullscreen, on.settings));
  }

  function togglePanel(name) {
    const same = panel?.name === name;
    closePanel();
    if (same) return;
    const title = name === 'chapters' ? 'Chapters' : 'Settings';
    const body = h('div', { class: 'reader-panel-body' });
    const el = h('section', { class: `reader-panel is-${name}`, role: 'dialog', 'aria-label': title },
      h('header', { class: 'reader-panel-head' }, h('h2', { text: title }), iconButton('close', 'Close', closePanel)),
      body);
    panel = { name, el, body, opener: name === 'chapters' ? list : gear };
    panel.opener.setAttribute('aria-expanded', 'true');
    fillPanel();
    root.insertBefore(el, bottom);
    const target = body.querySelector('[aria-current], input:checked') ?? body.querySelector('button, input');
    target?.focus({ preventScroll: true });
    // Centre the current chapter without moving anything outside the list.
    if (name === 'chapters' && target) {
      body.scrollTop = target.offsetTop - (body.clientHeight - target.offsetHeight) / 2;
    }
    keepUp();
  }

  function closePanel() {
    if (!panel) return false;
    const { el, opener } = panel;
    const hadFocus = el.contains(document.activeElement);
    panel = null;
    el.remove();
    opener.setAttribute('aria-expanded', 'false');
    if (hadFocus) opener.focus({ preventScroll: true });
    keepUp();
    return true;
  }

  /** Redraw an open panel in place, keeping focus on the same control. */
  function refreshPanel() {
    if (!panel) return;
    const inputs = () => [...panel.body.querySelectorAll('input, button')];
    const { activeElement } = document;
    const same = panel.body.contains(activeElement) && activeElement;
    fillPanel();
    if (!same) return;
    const twin = inputs().find((el) => el.type === same.type && el.name === same.name && el.value === same.value);
    twin?.focus({ preventScroll: true });
  }

  // -------------------------------------------------------------- update

  let spoken = null;
  function announce(text) {
    clearTimeout(spoken);
    spoken = setTimeout(() => { live.textContent = text; }, 500);
  }

  return {
    show,
    hide,
    closePanel,
    isShown: () => shown,
    owns: (target) => Boolean(panel?.el.contains(target)),
    toggle: () => { if (!closePanel() && !hide()) show(); },

    /** Hold the bars up while there is no page to look at. Released, they go back to how
        they were. The delay keeps them from flashing up when a chapter opens quickly. */
    pin(value, delay = 0) {
      clearTimeout(pinTimer);
      if (value && !pinned) shownBefore = shown;
      pinned = value;
      if (value) pinTimer = setTimeout(show, delay);
      else if (shownBefore) keepUp();
      else hide();
    },

    announce,

    update(next) {
      const before = state;
      state = next;
      const { rtl, links } = next;
      label.textContent = next.label;
      count.textContent = next.count ? `${next.text} / ${next.count}` : '';
      root.classList.toggle('is-idle', !next.count);
      if (next.count) {
        scrubber.update({
          count: next.count, page: next.page, rtl, text: `Page ${next.text} of ${next.count}`,
        });
      }
      line.classList.toggle('is-rtl', rtl);
      if (before?.rtl !== rtl) {
        setIcon(older, rtl ? 'skipRight' : 'skipLeft');
        setIcon(newer, rtl ? 'skipLeft' : 'skipRight');
      }
      older.disabled = !links.prev;
      newer.disabled = !links.next;
      list.hidden = !series.chapters.length;
      const changed = !before || ['mode', 'direction', 'offset', 'perView', 'chapterUrl', 'fullscreen']
        .some((key) => before[key] !== next[key]);
      if (changed) refreshPanel();
    },

    destroy() {
      clearTimeout(timer);
      clearTimeout(pinTimer);
      clearTimeout(spoken);
    },
  };
}
