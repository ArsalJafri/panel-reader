/**
 * The library of a visitor, who has no account: kept in this browser and nowhere else. It gives
 * the answers and follows the merge rules of server/store.js, which keeps the owner's.
 */
import { ApiError } from './error.js';
import { InvalidInput, library as checkLibrary } from './validate.js';

const maxRemoved = 5000;
const empty = { version: 1, series: [], removed: [] };
const newer = (a, b) => ((a ?? '') > (b ?? '') ? a : b);
const newestFirst = (a, b) => (a.updatedAt < b.updatedAt ? 1 : -1);
const lastActive = ({ addedAt, changedAt, lastReadAt }) => [addedAt, changedAt, lastReadAt ?? ''].sort().at(-1);
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))]
  .map((byte) => byte.toString(16).padStart(2, '0')).join('');

const summary = ({ chapters, progress, ...rest }) => ({ ...rest, chapterCount: chapters.length, last: progress[0] ?? null });
const whole = (series) => ({ ...summary(series), chapters: series.chapters, progress: series.progress });

function withProgress(series, entry) {
  const known = series.progress.find(({ chapterUrl }) => chapterUrl === entry.chapterUrl);
  const latest = !known || entry.updatedAt > known.updatedAt ? entry : known;
  const merged = { ...latest, finished: entry.finished || Boolean(known?.finished) };
  return {
    ...series,
    lastReadAt: newer(series.lastReadAt, entry.updatedAt),
    progress: [merged, ...series.progress.filter((other) => other !== known)].sort(newestFirst),
  };
}

const withRemoval = (removed, { sourceUrl, removedAt }) => {
  const known = removed.find((entry) => entry.sourceUrl === sourceUrl);
  return [{ sourceUrl, removedAt: newer(removedAt, known?.removedAt) }, ...removed.filter((entry) => entry !== known)]
    .slice(0, maxRemoved);
};

function mergeSeries(known, series) {
  const settings = known && series.changedAt <= known.changedAt ? known : series;
  const merged = {
    ...settings,
    id: known?.id ?? newId(),
    sourceUrl: series.sourceUrl,
    addedAt: newer(series.addedAt, known?.addedAt),
    lastReadAt: newer(series.lastReadAt, known?.lastReadAt) ?? null,
    chapters: series.chapters.length > (known?.chapters.length ?? -1) ? series.chapters : known.chapters,
    progress: known?.progress ?? [],
  };
  return series.progress.reduce(withProgress, merged);
}

/**
 * @param {object} parts
 * @param {object} parts.store see deviceStore in backup.js
 * @param {() => string} parts.time now, by the server's clock
 */
export function createVisitorLibrary({ store, time }) {
  // A library that cannot be read must never look like an empty one.
  const closed = () => { throw new ApiError('library-closed'); };
  const read = async () => (await store.read().catch(closed)) ?? empty;
  const update = (apply) => store.update((data) => apply(data ?? empty)).catch(closed);

  /** Changes one series and gives it back in full, or throws when it is not there. */
  async function change(id, apply) {
    let changed = null;
    await update((data) => {
      const known = data.series.find((series) => series.id === id);
      if (!known) return data;
      changed = apply(known);
      return { ...data, series: data.series.map((series) => (series === known ? changed : series)) };
    });
    if (!changed) throw new ApiError('not-found', 404);
    return whole(changed);
  }

  return {
    async list() {
      const recent = (series) => newer(series.addedAt, series.lastReadAt);
      return (await read()).series.toSorted((a, b) => (recent(a) < recent(b) ? 1 : -1)).map(summary);
    },

    async get(id) {
      const found = (await read()).series.find((series) => series.id === id);
      if (!found) throw new ApiError('not-found', 404);
      return whole(found);
    },

    /** Adds a series, or refreshes cover and chapters of the one with the same sourceUrl. */
    async save(input) {
      let saved;
      await update((data) => {
        const known = data.series.find(({ sourceUrl }) => sourceUrl === input.sourceUrl);
        const at = time();
        saved = known
          ? {
            ...known,
            coverUrl: input.coverUrl ?? known.coverUrl,
            chapters: input.chapters.length ? input.chapters : known.chapters,
          }
          : {
            id: newId(), sourceUrl: input.sourceUrl, title: input.title, coverUrl: input.coverUrl ?? null,
            mode: input.mode, direction: input.direction, offset: input.offset ?? 0,
            addedAt: at, changedAt: at, lastReadAt: null, chapters: input.chapters, progress: [],
          };
        return { ...data, series: [saved, ...data.series.filter((series) => series !== known)] };
      });
      return whole(saved);
    },

    /** Any of title, coverUrl, mode, direction and offset. */
    change: (id, settings) => change(id, (series) => ({ ...series, ...settings, changedAt: time() })),

    progress: (id, { chapterUrl, page, pageCount, updatedAt = time() }) => change(id, (series) =>
      withProgress(series, { chapterUrl, page, pageCount, finished: page === pageCount - 1, updatedAt })),

    async remove(id) {
      let gone;
      await update((data) => {
        gone = data.series.find((series) => series.id === id);
        return gone ? {
          ...data,
          series: data.series.filter((series) => series !== gone),
          removed: withRemoval(data.removed, { sourceUrl: gone.sourceUrl, removedAt: time() }),
        } : data;
      });
      if (!gone) throw new ApiError('not-found', 404);
    },

    /** The whole library as the text of a file, in the format of the server's export. */
    async exportAll() {
      const data = await read();
      return JSON.stringify({ ...data, series: data.series.map(whole) });
    },

    /** Merges by sourceUrl. Of progress, settings and removals, whichever is newer wins. */
    async importAll(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new InvalidInput();
      }
      const incoming = checkLibrary(parsed);
      await update((data) => {
        const removed = incoming.removed.reduce(withRemoval, data.removed);
        const removedAt = new Map(removed.map((entry) => [entry.sourceUrl, entry.removedAt]));
        const stays = (series) => lastActive(series) > (removedAt.get(series.sourceUrl) ?? '');
        const merged = new Map(data.series.filter(stays).map((series) => [series.sourceUrl, series]));
        for (const series of incoming.series.filter(stays)) {
          merged.set(series.sourceUrl, mergeSeries(merged.get(series.sourceUrl), series));
        }
        return { ...data, series: [...merged.values()], removed };
      });
      return { imported: incoming.series.length };
    },
  };
}
