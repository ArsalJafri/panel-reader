/** From a pasted link to the address to go to. Collaborators are passed in, so tests need no network. */
import { readerPath, sameUrl, seriesPath } from './routes.js';
import { prepareSave, resumePage } from './progress.js';

/**
 * @param {string} input
 * @param {{api:object, extract:{normalizeUrl:Function, openLink:Function}, onStep:(step:string)=>void, signal?:AbortSignal}} tools
 * @returns {Promise<string>} a path in the app
 */
export async function openPasted(input, { api, extract, onStep, signal }) {
  const url = extract.normalizeUrl(input);
  onStep('fetching');

  const known = await api.listSeries(signal);
  const listed = known.find((series) => sameUrl(series.sourceUrl, url));
  if (listed) return seriesPath(listed.id);
  const current = known.find(({ last }) => last && sameUrl(last.chapterUrl, url));
  if (current) {
    const { chapterUrl } = current.last;
    return readerPath(current.id, chapterUrl, resumePage({ progress: [current.last] }, chapterUrl));
  }

  const { series, chapter } = await extract.openLink(url, { fetchPage: fetchWithSteps(api, onStep, signal) });
  signal?.throwIfAborted();
  onStep('saving');
  const match = known.find((entry) => sameUrl(entry.sourceUrl, series.sourceUrl));
  const existing = match ? await api.getSeries(match.id, signal) : null;
  const saved = await api.saveSeries(prepareSave(series, existing, chapter), signal);
  if (!chapter) return seriesPath(saved.id);
  const opened = saved.chapters.find((entry) => sameUrl(entry.url, chapter.url)) ?? chapter;
  return readerPath(saved.id, opened.url, resumePage(saved, opened.url));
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
