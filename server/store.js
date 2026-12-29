import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Step n brings a database from version n to n + 1. Add steps at the end; never edit one. */
const migrations = [`
  CREATE TABLE series (
    id TEXT PRIMARY KEY,
    source_url TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    cover_url TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('spread', 'strip')),
    direction TEXT NOT NULL CHECK (direction IN ('rtl', 'ltr')),
    "offset" INTEGER NOT NULL CHECK ("offset" IN (0, 1)),
    added_at TEXT NOT NULL,
    last_read_at TEXT
  ) STRICT;

  CREATE TABLE chapters (
    series_id TEXT NOT NULL REFERENCES series (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    url TEXT NOT NULL,
    label TEXT NOT NULL,
    number REAL,
    PRIMARY KEY (series_id, position)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE progress (
    series_id TEXT NOT NULL REFERENCES series (id) ON DELETE CASCADE,
    chapter_url TEXT NOT NULL,
    page INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    finished INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (series_id, chapter_url)
  ) STRICT;

  CREATE INDEX progress_by_time ON progress (series_id, updated_at);
`, `
  CREATE TABLE library (id TEXT NOT NULL) STRICT;
  INSERT INTO library VALUES (lower(hex(randomblob(8))));
`, `
  ALTER TABLE series ADD COLUMN changed_at TEXT NOT NULL DEFAULT '';
  UPDATE series SET changed_at = added_at;
  CREATE TABLE removed (source_url TEXT PRIMARY KEY, removed_at TEXT NOT NULL) STRICT;
`];

/** When anyone last did anything with a series, to weigh against its removal. */
const lastActive = ({ addedAt, changedAt, lastReadAt }) => [addedAt, changedAt, lastReadAt ?? ''].sort().at(-1);

const selectSummary = `
  SELECT s.*, (SELECT count(*) FROM chapters WHERE series_id = s.id) AS chapter_count,
         p.chapter_url, p.page, p.page_count, p.finished, p.updated_at
  FROM series s
  LEFT JOIN progress p ON p.rowid = (
    SELECT rowid FROM progress WHERE series_id = s.id ORDER BY updated_at DESC LIMIT 1)`;

const toProgress = (row) => ({
  chapterUrl: row.chapter_url,
  page: row.page,
  pageCount: row.page_count,
  finished: row.finished === 1,
  updatedAt: row.updated_at,
});

const toSummary = (row) => ({
  id: row.id,
  sourceUrl: row.source_url,
  title: row.title,
  coverUrl: row.cover_url,
  mode: row.mode,
  direction: row.direction,
  offset: row.offset,
  chapterCount: row.chapter_count,
  addedAt: row.added_at,
  changedAt: row.changed_at,
  lastReadAt: row.last_read_at,
  last: row.chapter_url === null ? null : toProgress(row),
});

/** The same link always gets the same id, so links survive a wiped and restored server. */
const idFor = (sourceUrl) => createHash('sha256').update(sourceUrl).digest('hex').slice(0, 16);

function migrate(db) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > migrations.length) {
    throw new Error('The library was written by a newer version of Panel Reader.');
  }
  for (let step = version; step < migrations.length; step += 1) {
    db.exec(`BEGIN; ${migrations[step]} PRAGMA user_version = ${step + 1}; COMMIT;`);
  }
}

/** The library. Expects input that public/js/validate.js has already checked. */
export function openStore(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'panel-reader.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  migrate(db);

  const sql = {
    all: db.prepare(`${selectSummary}
      ORDER BY max(s.added_at, coalesce(s.last_read_at, '')) DESC, s.rowid DESC`),
    one: db.prepare(`${selectSummary} WHERE s.id = ?`),
    idBySource: db.prepare('SELECT id FROM series WHERE source_url = ?'),
    insert: db.prepare(`INSERT INTO series
      (id, source_url, title, cover_url, mode, direction, "offset", added_at, changed_at, last_read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    refresh: db.prepare('UPDATE series SET cover_url = coalesce(?, cover_url) WHERE id = ?'),
    settings: db.prepare(`UPDATE series
      SET title = ?, cover_url = ?, mode = ?, direction = ?, "offset" = ?, changed_at = ? WHERE id = ?`),
    mergeTimes: db.prepare(`UPDATE series SET added_at = max(added_at, ?),
      last_read_at = nullif(max(coalesce(last_read_at, ''), coalesce(?, '')), '') WHERE id = ?`),
    touch: db.prepare(`UPDATE series SET last_read_at = max(coalesce(last_read_at, ''), ?) WHERE id = ?`),
    remove: db.prepare('DELETE FROM series WHERE id = ?'),
    chapters: db.prepare('SELECT url, label, number FROM chapters WHERE series_id = ? ORDER BY position'),
    clearChapters: db.prepare('DELETE FROM chapters WHERE series_id = ?'),
    addChapter: db.prepare('INSERT INTO chapters (series_id, position, url, label, number) VALUES (?, ?, ?, ?, ?)'),
    progress: db.prepare('SELECT * FROM progress WHERE series_id = ? ORDER BY updated_at DESC, rowid'),
    removals: db.prepare('SELECT source_url, removed_at FROM removed ORDER BY removed_at DESC LIMIT 5000'),
    removalOf: db.prepare('SELECT removed_at FROM removed WHERE source_url = ?'),
    noteRemoval: db.prepare(`INSERT INTO removed (source_url, removed_at) VALUES (?, ?)
      ON CONFLICT DO UPDATE SET removed_at = max(removed_at, excluded.removed_at)`),
    mergeProgress: db.prepare(`INSERT INTO progress
      (series_id, chapter_url, page, page_count, finished, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET
        page = iif(excluded.updated_at > updated_at, excluded.page, page),
        page_count = iif(excluded.updated_at > updated_at, excluded.page_count, page_count),
        finished = max(finished, excluded.finished),
        updated_at = max(updated_at, excluded.updated_at)`),
  };

  // Never the same time twice, so "most recent" has one answer even for two quick writes.
  let latest = 0;
  const now = () => {
    latest = Math.max(Date.now(), latest + 1);
    return new Date(latest).toISOString();
  };

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function setChapters(id, chapters) {
    sql.clearChapters.run(id);
    chapters.forEach(({ url, label, number }, i) => sql.addChapter.run(id, i, url, label, number));
  }

  function insert(series, { addedAt, changedAt, lastReadAt }) {
    const id = idFor(series.sourceUrl);
    sql.insert.run(id, series.sourceUrl, series.title, series.coverUrl, series.mode,
      series.direction, series.offset, addedAt, changedAt, lastReadAt);
    setChapters(id, series.chapters);
    return id;
  }

  function get(id) {
    const row = sql.one.get(id);
    return row ? {
      ...toSummary(row),
      chapters: sql.chapters.all(id).map((chapter) => ({ ...chapter })),
      progress: sql.progress.all(id).map(toProgress),
    } : null;
  }

  return {
    /** Made with the database: a different id means this is not the library a device knew. */
    libraryId: db.prepare('SELECT id FROM library').get().id,

    get,

    list: () => sql.all.all().map(toSummary),

    /** Adds a series, or refreshes the one with the same sourceUrl. */
    save(series) {
      return transaction(() => {
        const known = sql.idBySource.get(series.sourceUrl);
        if (!known) {
          const at = now();
          const id = insert(series, { addedAt: at, changedAt: at, lastReadAt: null });
          return { series: get(id), created: true };
        }
        sql.refresh.run(series.coverUrl, known.id);
        // A page whose chapter list could not be found must not wipe the list we have.
        if (series.chapters.length) setChapters(known.id, series.chapters);
        return { series: get(known.id), created: false };
      });
    },

    update(id, patch) {
      return transaction(() => {
        const current = get(id);
        if (!current) return null;
        const { title, coverUrl, mode, direction, offset } = { ...current, ...patch };
        sql.settings.run(title, coverUrl, mode, direction, offset, now(), id);
        return get(id);
      });
    },

    remove(id) {
      return transaction(() => {
        const current = sql.one.get(id);
        if (!current) return false;
        sql.noteRemoval.run(current.source_url, now());
        return sql.remove.run(id).changes > 0;
      });
    },

    /** `updatedAt` is when the page was read, which may be long before it could be sent. */
    saveProgress(id, { chapterUrl, page, pageCount, updatedAt }) {
      return transaction(() => {
        const arrived = now();
        const at = updatedAt && updatedAt < arrived ? updatedAt : arrived;
        if (!sql.touch.run(at, id).changes) return false;
        sql.mergeProgress.run(id, chapterUrl, page, pageCount, Number(page === pageCount - 1), at);
        return true;
      });
    },

    exportAll: () => transaction(() => ({
      series: sql.all.all().map(({ id }) => get(id)),
      removed: sql.removals.all().map((row) => ({ sourceUrl: row.source_url, removedAt: row.removed_at })),
    })),

    /** Merges by sourceUrl. Of progress, settings and removals, whichever is newer wins. */
    importAll({ series: list, removed }) {
      transaction(() => {
        for (const { sourceUrl, removedAt } of removed) {
          sql.noteRemoval.run(sourceUrl, removedAt);
          const id = sql.idBySource.get(sourceUrl)?.id;
          if (id && lastActive(toSummary(sql.one.get(id))) <= removedAt) sql.remove.run(id);
        }
        for (const series of list) {
          if (lastActive(series) <= (sql.removalOf.get(series.sourceUrl)?.removed_at ?? '')) continue;
          const known = sql.idBySource.get(series.sourceUrl);
          const id = known?.id ?? insert(series, series);
          if (known) {
            if (series.changedAt > sql.one.get(id).changed_at) {
              sql.settings.run(series.title, series.coverUrl, series.mode, series.direction, series.offset, series.changedAt, id);
            }
            sql.mergeTimes.run(series.addedAt, series.lastReadAt, id);
            if (series.chapters.length > sql.chapters.all(id).length) setChapters(id, series.chapters);
          }
          for (const p of series.progress) {
            sql.mergeProgress.run(id, p.chapterUrl, p.page, p.pageCount, Number(p.finished), p.updatedAt);
          }
        }
      });
      return list.length;
    },

    close: () => db.close(),
  };
}
