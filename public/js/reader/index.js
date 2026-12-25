import { h } from './dom.js';
import { createChapterCache, neighbours } from './chapters.js';
import { createControls } from './controls.js';
import { createFullscreen } from './panels.js';
import { createImageStore } from './images.js';
import { createProgress } from './progress.js';
import { createSpreadView } from './spread-view.js';
import { createStripView } from './strip-view.js';
import { chapterCard, failedState, loadingState } from './cards.js';
import { enoughToJudge, looksLikeStrip } from './layout.js';

const NEAR_END = 5; // pages left when the next chapter starts loading
const FIRST_IMAGES = 3;

/** See docs/CONTRACT.md for the options. */
export function createReader(root, options) {
  const { series, imageUrl } = options;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const chapters = series.chapters ?? [];
  const cache = createChapterCache(options.loadChapter);
  const progress = createProgress(options.onProgress ?? (() => {}));

  const ground = h('div', { class: 'reader-ground' });
  const el = h('div', { class: 'reader', tabindex: '-1' }, ground);
  root.append(el);

  const settings = {
    mode: series.mode === 'strip' ? 'strip' : 'spread',
    direction: series.direction === 'rtl' ? 'rtl' : 'ltr',
    offset: series.offset ? 1 : 0,
  };
  // A series nobody has read yet may have been filed under the wrong layout, since image
  // shapes are only certain once loaded. Judged once, and never when its settings were changed.
  let judgeLayout = settings.mode === 'spread' && series.progress?.length === 0
    && series.changedAt === series.addedAt;
  let visit = 0; // goes up with every chapter opened, so late answers can tell they are late
  let chapter = null; // {url, label, links, store}, only once its pages are known
  let opening = null; // {url, label, links} meanwhile
  let ahead = null; // {url, store}: first images of the next chapter
  let place = { pages: [], card: null };
  let size = { width: 0, height: 0 };

  const fullscreen = createFullscreen(el, signal, () => refresh());
  const controls = createControls({
    root: el,
    signal,
    series: { ...series, chapters },
    fullscreen,
    on: {
      exit,
      pick: (page) => pick(page),
      step: (dir) => crossTo(dir, 0, 0),
      openChapter: (url) => openChapter(url),
      settings: changeSettings,
    },
  });

  const viewOptions = { host: el, signal, onShow, onCross, onMiddleTap: () => controls.toggle() };
  const views = { spread: createSpreadView(viewOptions), strip: createStripView(viewOptions) };
  const view = () => views[settings.mode];

  // ------------------------------------------------------------ chapters

  /** `at` is a page, or 'end' to arrive from the chapter after it. `dir` is the way the
      reader is moving, for the arriving animation. */
  async function openChapter(url, at = 0, dir = 0, isFirst = false) {
    progress.flush();
    visit += 1;
    const mine = visit;
    view().close();
    chapter?.store.dispose();
    chapter = null;
    if (ahead && ahead.url !== url) dropAhead();

    const links = neighbours(chapters, url);
    opening = { url, links, label: links.current?.label ?? '' };
    place = { pages: [], card: null };
    ground.replaceChildren(loadingState(opening.label));
    controls.pin(true, 250);
    refresh();

    let page;
    try {
      page = await cache.get(url);
    } catch (error) {
      if (mine === visit) fail(url, at, dir, isFirst, error?.reason);
      return;
    }
    if (mine !== visit) return;
    if (!page.pages?.length) {
      fail(url, at, dir, isFirst, page.reason ?? 'no-images');
      return;
    }

    const store = (ahead?.url === url && ahead.store)
      || createImageStore({ pages: page.pages, chapterUrl: url, imageUrl });
    store.onLoad = checkLayout;
    ahead = null;
    chapter = {
      url,
      store,
      links: neighbours(chapters, url, page),
      label: opening.label || page.label || 'this chapter',
    };
    opening = null;
    ground.replaceChildren(view().el);
    controls.pin(false);
    showChapter(at === 'end' ? store.count - 1 : at, at === 'end' ? -1 : dir);
    checkLayout();
    if (!isFirst) options.onChapter?.(url);
  }

  function showChapter(page, dir = 0) {
    const { links, label, store } = chapter;
    view().configure(settings);
    view().resize(size);
    view().open({
      store,
      hasPrev: Boolean(links.prev),
      hasNext: Boolean(links.next),
      card: (side) => chapterCard(side, {
        label,
        link: side === 'end' ? links.next : links.prev,
        onGo: () => onCross(side === 'end' ? 1 : -1),
        onExit: exit,
      }),
    }, page, dir);
  }

  function fail(url, at, dir, isFirst, reason) {
    controls.pin(true);
    ground.replaceChildren(failedState({
      label: opening.label,
      reason,
      url,
      onRetry: () => openChapter(url, at, dir, isFirst),
      onExit: exit,
    }));
  }

  function crossTo(dir, at, turnDir) {
    const link = (chapter ?? opening)?.links[dir > 0 ? 'next' : 'prev'];
    if (link) openChapter(link.url, at, turnDir);
  }

  function onCross(dir) {
    crossTo(dir, dir > 0 ? 0 : 'end', dir);
  }

  /** Near the end: fetch the next chapter and its first images. */
  async function prepareNext() {
    const url = chapter.links.next?.url;
    if (!url || ahead) return;
    const mine = visit;
    const slot = { url, store: null };
    ahead = slot;
    try {
      const page = await cache.get(url);
      if (mine !== visit || ahead !== slot || !page.pages?.length) return;
      slot.store = createImageStore({ pages: page.pages, chapterUrl: url, imageUrl });
      slot.store.want([...page.pages.keys()].slice(0, FIRST_IMAGES), 0);
    } catch {
      // Not worth interrupting the reader; opening the chapter tries again and reports.
    }
  }

  function dropAhead() {
    ahead?.store?.dispose();
    ahead = null;
  }

  // ------------------------------------------------------------- reading

  function onShow(next) {
    place = next;
    const { count } = chapter.store;
    const page = furthest();
    progress.set({ chapterUrl: chapter.url, page, pageCount: count });
    refresh();
    if (place.card) controls.announce(place.card === 'end' ? `End of ${chapter.label}` : `Before ${chapter.label}`);
    else controls.announce(`${chapter.label}, page ${pageText()} of ${count}`);
    if (page >= count - NEAR_END) prepareNext();
  }

  function furthest() {
    if (place.card) return place.card === 'end' ? chapter.store.count - 1 : 0;
    return place.pages[place.pages.length - 1];
  }

  const pageText = () => (place.pages.length > 1
    ? place.pages.map((page) => page + 1).join('–') : String(furthest() + 1));

  function refresh() {
    const at = chapter ?? opening;
    if (!at) return;
    const reading = chapter && (place.pages.length || place.card);
    controls.update({
      ...settings,
      rtl: settings.mode === 'spread' && settings.direction === 'rtl',
      perView: view().perView(),
      fullscreen: fullscreen.isOn(),
      chapterUrl: at.url,
      label: at.label,
      links: at.links,
      count: reading ? chapter.store.count : 0,
      page: reading ? furthest() : 0,
      text: reading ? pageText() : '',
    });
  }

  function pick(page) {
    if (!chapter) return;
    // Stepping back by one from the second page of a spread means the spread before it.
    if (place.pages.includes(page) && page < furthest()) view().turn(-1);
    else view().goTo(page);
  }

  function checkLayout() {
    if (!judgeLayout || !enoughToJudge(chapter.store.natural)) return;
    judgeLayout = false;
    if (looksLikeStrip(chapter.store.natural)) changeSettings({ mode: 'strip' });
  }

  function changeSettings(change) {
    if (change.mode) judgeLayout = false;
    const page = place.card ? furthest() : place.pages[0];
    const old = view();
    Object.assign(settings, change);
    if (chapter) {
      if (change.mode) {
        old.close();
        ground.replaceChildren(view().el);
        showChapter(page);
      } else view().configure(settings);
    }
    refresh();
    options.onSettings?.(change);
  }

  function exit() {
    progress.flush();
    options.onExit?.();
  }

  // ---------------------------------------------------------------- keys

  function onKey(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const { repeat, target } = event;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === 'Escape') {
      event.preventDefault();
      if (!controls.closePanel() && !view().resetZoom() && !controls.hide()) exit();
      return;
    }
    // Panels keep their own keys, and a focused button keeps the ones that press it.
    if (controls.owns(target)) return;
    if ((key === ' ' || key === 'Enter') && target.closest?.('button, a')) return;

    if (key === 'f' && !repeat) fullscreen.toggle();
    else if (key === 'm' && !repeat) controls.toggle();
    else if (chapter && !read(key, event)) return;
    else if (!chapter) return;
    event.preventDefault();
  }

  function read(key, { shiftKey, repeat }) {
    const paged = settings.mode === 'spread';
    const right = paged && settings.direction === 'rtl' ? -1 : 1;
    switch (key) {
      case 'ArrowRight': view().turn(right, { repeat }); break;
      case 'ArrowLeft': view().turn(-right, { repeat }); break;
      case 'ArrowDown': view().nudge(1, { repeat }); break;
      case 'ArrowUp': view().nudge(-1, { repeat }); break;
      case ' ': view().turn(shiftKey ? -1 : 1, { repeat }); break;
      case 'PageDown': view().turn(1, { repeat }); break;
      case 'PageUp': view().turn(-1, { repeat }); break;
      case 'Home': view().goTo(0); break;
      case 'End': view().goTo(chapter.store.count - 1, true); break;
      default: return false;
    }
    return true;
  }

  // ----------------------------------------------------------- lifecycle

  document.addEventListener('keydown', onKey, { signal });
  window.addEventListener('pagehide', progress.flush, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') progress.flush();
  }, { signal });

  const measure = () => {
    const { clientWidth: width, clientHeight: height } = el;
    if (!width || !height || (width === size.width && height === size.height)) return;
    size = { width, height };
    view().resize(size);
    refresh();
  };
  const observer = new ResizeObserver(measure);
  observer.observe(el);
  measure();

  el.focus({ preventScroll: true });
  openChapter(options.chapterUrl, options.startPage ?? 0, 0, true);

  return {
    destroy() {
      if (signal.aborted) return;
      visit += 1;
      progress.flush();
      lifetime.abort();
      observer.disconnect();
      views.spread.close();
      views.strip.close();
      chapter?.store.dispose();
      dropAhead();
      controls.destroy();
      fullscreen.exit();
      el.remove();
    },
  };
}
