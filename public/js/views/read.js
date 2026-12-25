import * as api from '../api.js';
import * as extract from '../extract/index.js';
import { createReader } from '../reader/index.js';
import { h, trouble, waiting } from './dom.js';
import { unavailable } from './series.js';
import { chapterName, readerStart } from './progress.js';
import { readerPath, seriesPath } from './routes.js';

export function mountRead(root, { route, signal, navigate, replaceUrl, leave, saver, setTitle }) {
  let reader = null;

  async function open() {
    root.replaceChildren(h('main', { class: 'before-reader' }, waiting('Opening the chapter')));
    let series;
    try {
      await saver.settled();
      series = await api.getSeries(route.id, signal);
    } catch (error) {
      if (signal.aborted || error.code === 'signed-out') return;
      root.replaceChildren(h('main', { class: 'before-reader' }, unavailable(error, open)));
      return;
    }
    const start = readerStart(series, route);
    if (!start) {
      root.replaceChildren(h('main', { class: 'before-reader' }, trouble(
        { what: `${series.title} has no chapters yet.`, todo: 'Look for new ones on its page.' },
        h('a', { class: 'button', href: seriesPath(series.id) }, 'Go to the series'))));
      return;
    }
    show(series, start.chapterUrl, start.page);

    const stage = h('div', { class: 'reader-stage' });
    root.replaceChildren(stage);
    reader = createReader(stage, {
      series,
      chapterUrl: start.chapterUrl,
      startPage: start.page,
      loadChapter: (url) => extract.loadChapter(url, { fetchPage: (address) => api.fetchPage(address, signal) }),
      imageUrl: api.imageUrl,
      onChapter: (chapterUrl) => show(series, chapterUrl, 0),
      onProgress: ({ chapterUrl, page, pageCount }) => {
        show(series, chapterUrl, page);
        saver.save(series.id, { chapterUrl, page, pageCount });
      },
      onSettings: (changes) => { api.changeSeries(series.id, changes).catch(() => {}); },
      onExit: () => leave(seriesPath(series.id)),
    });
  }

  /** Keeps the address on the current page without adding steps for Back to walk through. */
  function show(series, chapterUrl, page) {
    // The reader may report once more while it is being destroyed; by then the address is not ours.
    if (signal.aborted) return;
    replaceUrl(readerPath(series.id, chapterUrl, page));
    const chapter = series.chapters.find(({ url }) => url === chapterUrl);
    setTitle(chapter ? `${chapterName(chapter)}, ${series.title}` : series.title);
  }

  open();
  return () => reader?.destroy();
}
