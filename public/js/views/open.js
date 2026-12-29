/** From a pasted link to the address to go to. Collaborators are passed in, so tests need no network. */
import { readerPath, sameUrl, seriesPath } from './routes.js';
import { existsMessage } from './messages.js';
import { prepareSave, resumePage, sameTitle } from './progress.js';

/**
 * A link to a series that is there already, by its address or its title, brings that series the
 * chapters it does not have yet instead of filing it twice.
 *
 * @param {string} input
 * @param {{api:object, extract:{normalizeUrl:Function, openLink:Function}, onStep:(step:string)=>void, signal?:AbortSignal}} tools
 * @returns {Promise<{path:string, notice:string|null}>} a path in the app, and what to say there
 */
export async function openPasted(input, { api, extract, onStep, signal }) {
  const url = extract.normalizeUrl(input);
  onStep('fetching');

  const known = await api.listSeries(signal);
  const listed = known.find((series) => sameUrl(series.sourceUrl, url));
  const current = known.find(({ last }) => last && sameUrl(last.chapterUrl, url));
  let existing = listed ?? current;
  try {
    const { series, chapter } = await extract.openLink(url, { fetchPage: fetchWithSteps(api, onStep, signal) });
    signal?.throwIfAborted();
    onStep('saving');
    existing ??= known.find((entry) => sameUrl(entry.sourceUrl, series.sourceUrl))
      ?? known.find((entry) => sameTitle(entry.title, series.title));
    const before = existing ? await api.getSeries(existing.id, signal) : null;
    const saved = await api.saveSeries(prepareSave(series, before, chapter), signal);
    return {
      path: pathTo(saved, chapter),
      notice: before && existsMessage(saved.chapters.length - before.chapters.length),
    };
  } catch (error) {
    if (!existing || signal?.aborted || error.code === 'signed-out') throw error;
    // What is there can still be read, even when nothing can be added to it now.
    const path = existing === current && !listed
      ? readerPath(current.id, current.last.chapterUrl, resumePage({ progress: [current.last] }, current.last.chapterUrl))
      : seriesPath(existing.id);
    return { path, notice: existsMessage(null) };
  }
}

/** To the chapter that was pasted, as the series has it, or to the series. */
function pathTo(series, chapter) {
  const opened = chapter && (series.chapters.find((entry) => sameUrl(entry.url, chapter.url))
    ?? series.chapters.find(({ number }) => number !== null && number === chapter.number));
  return opened ? readerPath(series.id, opened.url, resumePage(series, opened.url)) : seriesPath(series.id);
}

/** Looks at the source again. Resolves to the updated series, or null when no chapters were found. */
export async function refreshSeries(series, { api, extract, signal }) {
  const { series: fresh } = await extract.openLink(series.sourceUrl, {
    fetchPage: (url) => api.fetchPage(url, signal),
  });
  signal?.throwIfAborted();
  if (!fresh.chapters.length) return null;
  return api.saveSeries(prepareSave(fresh, series), signal);
}

function fetchWithSteps(api, onStep, signal) {
  return async (url) => {
    await api.tryLink(url, signal);
    const page = await api.fetchPage(url, signal);
    onStep('chapters');
    return page;
  };
}
