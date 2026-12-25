/**
 * The free server loses its disk whenever it sleeps, restarts or is deployed. So this device
 * keeps {library, data}: the id of the server its copy belongs to, and the last export. When an
 * answer carries another id, the copy is imported there before anyone sees the empty library.
 *
 * The rule that protects the copy: it is only ever replaced from the server it belongs to.
 */

const PROGRESS_PAUSE = 5000;
const TRIES = 3;

export class RestoreError extends Error {
  constructor(cause) {
    super('restore-failed', { cause });
    this.name = 'RestoreError';
    this.code = 'restore-failed';
    this.reason = 'restore-failed';
  }
}

const holdsSomething = (copy) => Boolean(copy?.data?.series?.length || copy?.data?.removed?.length);
const applyAll = (changes, data) => changes.reduce((result, apply) => apply(result), data);
const newestFirst = (a, b) => (a.updatedAt < b.updatedAt ? 1 : -1);

/** The exported series, with progress this device kept but could never deliver put back in. */
function withUndelivered(exported, copied) {
  return exported.map((series) => {
    const mine = copied.find(({ id }) => id === series.id)?.progress ?? [];
    const newer = mine.filter((entry) => {
      const theirs = series.progress.find(({ chapterUrl }) => chapterUrl === entry.chapterUrl);
      return !theirs || (entry.updatedAt > theirs.updatedAt && entry.page !== theirs.page);
    });
    if (!newer.length) return series;
    const others = series.progress.filter(({ chapterUrl }) => !newer.some((entry) => entry.chapterUrl === chapterUrl));
    const progress = [...newer, ...others].sort(newestFirst);
    return { ...series, progress, last: progress[0], lastReadAt: progress[0].updatedAt };
  });
}

const emptyLibrary = () => ({ version: 1, series: [], removed: [] });

/**
 * @param {object} parts
 * @param {(path:string, options?:object) => Promise<Response>} parts.request plain request, no restoring
 * @param {{read:()=>Promise<object|null>, update:(change:(copy:object|null)=>object|null)=>Promise<void>}} parts.store
 *   `update` reads, changes and writes in one transaction, so two tabs do not undo each other
 * @param {() => string} parts.time now, by the server's clock
 */
export function createBackup({ request, store, time, later = setTimeout }) {
  let library = null;     // the server this device's copy belongs to, once known
  let restores = 0;       // goes up with every restore, so older answers can be told apart
  let adopting = null;
  let changes = [];       // made here, not yet written to the store
  let writing = null;
  let exporting = null;   // {missed, again} while an export is on its way
  let complete = false;   // whether a full export has been kept during this visit

  /** A request whose answer is never the empty library of a wiped server. */
  async function send(path, options = {}) {
    const { method = 'GET' } = options;
    // A page of another site says nothing about the library, so reading it never waits for one.
    const aboutLibrary = !path.startsWith('/api/page');
    for (let tries = 1; ; tries += 1) {
      const began = restores;
      const response = await request(path, options);
      const id = response.headers.get('x-library');
      if (!id) return response;
      if (!aboutLibrary) {
        settle(id, began).catch(() => {});
        return response;
      }
      const repeatable = method === 'GET' || response.status === 404 || path.endsWith('/progress');
      let restored;
      try {
        restored = await settle(id, began);
      } catch (error) {
        if (repeatable) throw new RestoreError(error);
        return response;
      }
      if (!complete && !exporting) refresh();
      if (!restored || !repeatable) return response;
      if (tries === TRIES) throw new RestoreError();
    }
  }

  /** Makes sure the server with this id has the library. True when it did not when asked. */
  async function settle(id, began) {
    if (restores === began && id !== library) {
      adopting ??= adopt(id).finally(() => { adopting = null; });
      await adopting;
    }
    return restores > began;
  }

  async function adopt(id) {
    await write();
    // Unreadable storage counts as no copy; keep() still leaves alone whatever it holds.
    const copy = await store.read().catch(() => null);
    if (copy?.library === id) {
      // Either the first answer of this visit, or another tab has just restored this server.
      if (library) restores += 1;
      library = id;
    } else if (holdsSomething(copy)) {
      const response = await request('/api/import', { method: 'POST', body: copy.data });
      if (!response.ok) throw new Error(`import answered ${response.status}`);
      const at = response.headers.get('x-library') ?? id;
      await keep((latest) => latest && { ...latest, library: at });
      library = at;
      restores += 1;
    } else {
      await keep((latest) => (holdsSomething(latest) ? latest : { library: id, data: emptyLibrary() }));
      library = id;
    }
    complete = false;
  }

  /** Replaces the copy with a full export, with whatever changed here meanwhile put on top. */
  async function refresh() {
    if (exporting) {
      exporting.again = true;
      return;
    }
    const from = library;
    complete = false;
    exporting = { missed: [...changes], again: false };
    try {
      const response = await request('/api/export');
      if (response.ok && response.headers.get('x-library') === from) {
        const data = await response.json();
        const copy = await store.read().catch(() => null);
        const whole = withUndelivered(data.series, copy?.library === from ? copy.data.series : []);
        const undelivered = whole.filter((series, i) => series !== data.series[i]);
        if (undelivered.length) {
          await request('/api/import', { method: 'POST', body: { ...data, series: undelivered } });
        }
        const kept = applyAll(exporting.missed, { ...data, series: whole });
        await store.update((latest) =>
          (latest?.library === from && library === from ? { library: from, data: kept } : latest));
        complete = true;
      }
    } catch {
      // The copy stays as it was, and the next request tries again.
    }
    const { again } = exporting;
    exporting = null;
    if (again) await refresh();
  }

  function change(apply, pause = 0) {
    changes.push(apply);
    exporting?.missed.push(apply);
    if (!pause) return write();
    writing ??= later(write, pause);
    return null;
  }

  async function write() {
    if (writing !== null) clearTimeout(writing);
    writing = null;
    if (!changes.length) return;
    const batch = changes;
    changes = [];
    let missing = false;
    await keep((copy) => {
      missing = !copy;
      return copy && { ...copy, data: applyAll(batch, copy.data) };
    });
    // Another tab signed out and took the copy along. The next answer starts a new one.
    if (missing) restart();
  }

  function restart() {
    library = null;
    complete = false;
  }

  /** Storage may be full or switched off. Reading goes on without a copy then. */
  const keep = (update) => store.update(update).catch(() => {});

  return {
    send,
    /** After an import, which changes more than its answer tells. */
    refresh,
    /** Writes what is still waiting, for when the page is being hidden. */
    write,
    /** After signing in, when another tab may have deleted the copy. */
    restart,

    saved(series) {
      return change((data) => ({ ...data, series: [series, ...data.series.filter(({ id }) => id !== series.id)] }));
    },
    removed(seriesId) {
      const removedAt = time();
      return change((data) => {
        const gone = data.series.find(({ id }) => id === String(seriesId));
        if (!gone) return data;
        return {
          ...data,
          series: data.series.filter((series) => series !== gone),
          removed: [{ sourceUrl: gone.sourceUrl, removedAt }, ...data.removed ?? []],
        };
      });
    },
    /** Kept before the server has it: a page closed on a wiped server has no other record. */
    progressed(seriesId, { chapterUrl, page, pageCount, updatedAt }) {
      return change((data) => ({ ...data, series: data.series.map((series) => {
        if (series.id !== String(seriesId)) return series;
        const known = series.progress.find((entry) => entry.chapterUrl === chapterUrl);
        if (known && known.updatedAt >= updatedAt) return series; // a late retry
        const entry = {
          chapterUrl, page, pageCount, finished: Boolean(known?.finished) || page === pageCount - 1, updatedAt,
        };
        const progress = [entry, ...series.progress.filter((other) => other !== known)].sort(newestFirst);
        return { ...series, progress, last: progress[0], lastReadAt: progress[0].updatedAt };
      }) }), PROGRESS_PAUSE);
    },

    /** For signing out: nothing about the library stays on this device. */
    async forget() {
      changes = [];
      restart();
      await store.update(() => null);
    },
  };
}

/** One record in IndexedDB. Without IndexedDB there is simply no copy. */
export function deviceStore(name = 'panel-reader') {
  let opening = null;

  function open() {
    opening ??= new Promise((resolve, reject) => {
      const asked = indexedDB.open(name, 1);
      asked.onupgradeneeded = () => asked.result.createObjectStore('copy');
      asked.onsuccess = () => resolve(asked.result);
      asked.onerror = () => reject(asked.error);
    });
    opening.catch(() => { opening = null; });
    return opening;
  }

  async function run(mode, work) {
    if (!globalThis.indexedDB) return null;
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('copy', mode);
      let result = null;
      work(transaction.objectStore('copy'), (value) => { result = value; });
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  return {
    read: () => run('readonly', (records, done) => {
      records.get('library').onsuccess = ({ target }) => done(target.result ?? null);
    }),
    update: (change) => run('readwrite', (records) => {
      records.get('library').onsuccess = ({ target }) => {
        const before = target.result ?? null;
        const after = change(before);
        if (after === null) records.delete('library');
        else if (after !== before) records.put(after, 'library');
      };
    }),
  };
}
