/**
 * What a visitor reads, kept in this browser and nowhere else: up to three series of their own,
 * each for as long as its pass lasts, and their place in the series the owner shows. The answers
 * look like those of server/store.js, which keeps the owner's library.
 */
import { ApiError } from './error.js';
import { sameSite } from './extract/url.js';

export const SLOTS = 3;

const empty = { series: [] };
const newer = (a, b) => ((a ?? '') > (b ?? '') ? a : b);
const newestFirst = (a, b) => (a.updatedAt < b.updatedAt ? 1 : -1);
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))]
  .map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** A pass reads "<until>|<host>|<signature>", see server/pass.js. */
export const untilOf = (pass) => Number(pass.split('|')[0]);
export const covers = (pass, url, now) =>
  untilOf(pass) > now && sameSite(`https://${pass.split('|')[1]}`, url);

const summary = ({ chapters, progress, pass, morePasses, ...rest }) => ({
  ...rest, chapterCount: chapters.length, last: progress[0] ?? null, ...(pass ? { until: untilOf(pass) } : {}),
});
const whole = (series) => ({ ...summary(series), chapters: series.chapters, progress: series.progress });
const longer = (a, b) => (b.length >= a.length ? b : a);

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

/**
 * @param {object} parts
 * @param {object} parts.store see deviceStore in backup.js
 * @param {() => string} parts.time now, by the server's clock
 * @param {(url:string) => Promise<string>} parts.askPass a pass to keep a new link, or throws
 */
export function createVisitorLibrary({ store, time, askPass }) {
  const now = () => Date.parse(time());
  /** Whatever has run out is gone from here on, and really deleted with the next change. */
  const current = (data) => {
    const series = (data ?? empty).series.filter(({ pick, pass }) => pick || untilOf(pass) > now());
    return { series };
  };
  // What cannot be read must never look like nothing.
  const closed = () => { throw new ApiError('library-closed'); };
  const read = async () => current(await store.read().catch(closed)).series;
  const update = (apply) => store.update((data) => ({ series: apply(current(data).series) })).catch(closed);

  /** Changes one series and gives it back in full, or throws when it is not there. */
  async function change(id, apply) {
    let changed = null;
    await update((list) => list.map((series) => {
      if (series.id !== id) return series;
      changed = apply(series);
      return changed;
    }));
    if (!changed) throw new ApiError('not-found', 404);
    return whole(changed);
  }

  const own = (list) => list.filter(({ pick }) => !pick);

  return {
    /** The owner's picks with this visitor's place in them, then the visitor's own series. */
    async list(picks) {
      const list = await read();
      const recent = (series) => newer(series.addedAt, series.lastReadAt);
      const mine = own(list).toSorted((a, b) => (recent(a) < recent(b) ? 1 : -1)).map(summary);
      if (!picks) return mine;
      const kept = new Set(picks.map(({ id }) => id));
      const isGone = ({ pick, id }) => pick && !kept.has(id);
      if (list.some(isGone)) await update((latest) => latest.filter((series) => !isGone(series)));
      const known = new Map(list.map((series) => [series.id, series]));
      return [...picks.map((pick) => ({
        ...pick, pick: true, last: known.get(pick.id)?.progress[0] ?? null,
      })), ...mine];
    },

    async get(id) {
      const found = (await read()).find((series) => series.id === id);
      return found ? whole(found) : null;
    },

    passes: async () => (await read()).flatMap(({ pass, morePasses = [] }) => [...(pass ? [pass] : []), ...morePasses]),

    /** Files a series of the owner's here, so that the visitor has a place of their own in it. */
    async savePick(pick) {
      let saved;
      await update((list) => {
        const known = list.find(({ id }) => id === pick.id);
        saved = {
          ...pick, lastReadAt: null, progress: [], ...known,
          title: pick.title, coverUrl: pick.coverUrl, at: pick.at, pick: true,
          chapters: longer(known?.chapters ?? [], pick.chapters),
        };
        return [saved, ...list.filter((series) => series !== known)];
      });
      return whole(saved);
    },

    /** Adds a series when there is room, or refreshes the one with the same sourceUrl. */
    async save(input) {
      const isSame = ({ sourceUrl }) => sourceUrl === input.sourceUrl;
      const hasRoom = (list) => own(list).length < SLOTS;
      const list = await read();
      const existing = list.find(isSame);
      let pass = null;
      if (!existing) {
        if (!hasRoom(list)) throw new ApiError('slots-full');
        pass = await askPass(input.sourceUrl);
      } else {
        // Chapters found on another site need a pass for that site, which is a new link too.
        const elsewhere = input.chapters.find(({ url }) => !sameSite(url, existing.sourceUrl)
          && !(existing.morePasses ?? []).some((held) => covers(held, url, now())));
        if (elsewhere) pass = await askPass(elsewhere.url);
      }
      let saved = null;
      await update((latest) => {
        const known = latest.find(isSame);
        if (known) {
          saved = {
            ...known,
            ...(existing && pass ? { morePasses: [...known.morePasses ?? [], pass] } : {}),
            coverUrl: input.coverUrl ?? known.coverUrl,
            chapters: input.chapters.length ? input.chapters : known.chapters,
          };
        } else if (pass && hasRoom(latest)) {     // another tab may have been quicker
          saved = {
            id: newId(), sourceUrl: input.sourceUrl, title: input.title, coverUrl: input.coverUrl ?? null,
            mode: input.mode, direction: input.direction, offset: input.offset ?? 0, pass,
            addedAt: time(), lastReadAt: null, chapters: input.chapters, progress: [],
          };
        } else return latest;
        return [saved, ...latest.filter((series) => series !== known)];
      });
      if (!saved) throw new ApiError('slots-full');
      return whole(saved);
    },

    /** Any of title, coverUrl, mode, direction and offset. */
    change: (id, settings) => change(id, (series) => ({ ...series, ...settings })),

    progress: (id, { chapterUrl, page, pageCount, updatedAt = time() }) => change(id, (series) =>
      withProgress(series, { chapterUrl, page, pageCount, finished: page === pageCount - 1, updatedAt })),

    async remove(id) {
      let gone = false;
      await update((list) => list.filter((series) => {
        if (series.id !== id) return true;
        gone = true;
        return false;
      }));
      if (!gone) throw new ApiError('not-found', 404);
    },
  };
}
