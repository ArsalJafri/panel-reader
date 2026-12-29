/** Where the reader is, what comes next, and what a refreshed series should keep. No DOM. */
import { slugify } from '../extract/titles.js';
import { sameSite } from '../extract/url.js';
import { sameUrl } from './routes.js';

const progressOf = (series, chapterUrl) =>
  series.progress?.find((entry) => entry.chapterUrl === chapterUrl)
  ?? series.progress?.find((entry) => sameUrl(entry.chapterUrl, chapterUrl))
  ?? null;

/** `finished` stays set when a chapter is read again, so where the reader stands is asked apart. */
const atEnd = ({ page, pageCount }) => page >= pageCount - 1;
/** Whether a progress entry has a page worth going back to. */
export const isMidway = (entry) => Boolean(entry) && !atEnd(entry);

/** The 0-based page to open a chapter at: where it was left, or the start once read to the end. */
export function resumePage(series, chapterUrl) {
  const entry = progressOf(series, chapterUrl);
  return isMidway(entry) ? entry.page : 0;
}

/**
 * What Continue does.
 * state: 'empty' no chapters, 'new' nothing read, 'reading' resume or move on, 'done' all read
 * index is the chapter's place in the list, -1 when the list no longer has it.
 */
export function continueTarget(series) {
  const { chapters, last } = series;
  if (!last) {
    return chapters.length
      ? { state: 'new', chapter: chapters[0], page: 0, index: 0 }
      : { state: 'empty', chapter: null, page: 0, index: -1 };
  }
  const index = chapters.findIndex((chapter) => sameUrl(chapter.url, last.chapterUrl));
  if (!atEnd(last) || index < 0) {
    const chapter = chapters[index] ?? { url: last.chapterUrl, label: '', number: null };
    return { state: 'reading', chapter, page: atEnd(last) ? 0 : last.page, index };
  }
  const next = chapters[index + 1];
  return next
    ? { state: 'reading', chapter: next, page: resumePage(series, next.url), index: index + 1 }
    : { state: 'done', chapter: chapters[index], page: 0, index };
}

/** How far through the whole series, 0 to 1. */
export function seriesFraction(series, target = continueTarget(series)) {
  const count = series.chapters.length;
  if (target.state === 'done') return 1;
  if (!count || target.index < 0 || target.state === 'new') return 0;
  return (target.index + pageFraction(progressOf(series, target.chapter.url))) / count;
}

export function pageFraction(entry) {
  if (!entry) return 0;
  if (entry.finished) return 1;
  return entry.pageCount > 0 ? Math.min(1, (entry.page + 1) / entry.pageCount) : 0;
}

/** Where the reader route starts, given what the URL says. Null when there is nothing to open. */
export function readerStart(series, { chapterUrl, startPage }) {
  if (!chapterUrl) {
    const { chapter, page } = continueTarget(series);
    return chapter && { chapterUrl: chapter.url, page };
  }
  return { chapterUrl, page: startPage ?? resumePage(series, chapterUrl) };
}

/** Each chapter with 'read' | 'reading' | 'unread' and its progress entry, in list order. */
export function chapterRows(series) {
  const entries = new Map(series.progress.map((entry) => [entry.chapterUrl, entry]));
  return series.chapters.map((chapter) => {
    const entry = entries.get(chapter.url) ?? null;
    return { chapter, entry, state: !entry ? 'unread' : entry.finished ? 'read' : 'reading' };
  });
}

/** "12" finds 12, then 12.5, 120, 1200; anything else is looked for in the label. */
export function filterRows(rows, query) {
  const wanted = query.trim().toLowerCase().replace(/^#/, '');
  if (!wanted) return rows;
  if (!/^\d+(\.\d*)?$/.test(wanted)) {
    return rows.filter(({ chapter }) => chapter.label.toLowerCase().includes(wanted));
  }
  const exact = [];
  const starting = [];
  for (const row of rows) {
    const { number, label } = row.chapter;
    const text = number === null ? /\d+(\.\d+)?/.exec(label)?.[0] ?? '' : String(number);
    if (text === wanted) exact.push(row);
    else if (text.startsWith(wanted)) starting.push(row);
  }
  return [...exact, ...starting];
}

/** A short name for where the full label would not fit: "Episode 5" of "Episode 5: The Storm". */
export function chapterName({ number, label }) {
  if (number == null) return label || 'this chapter';
  if (!label) return `Chapter ${number}`;
  const start = /^\p{L}+\.? *#?(\d+(?:\.\d+)?)(?![\d.]*\d)/u.exec(label);
  if (start && Number(start[1]) === number) return start[0];
  return label.includes(String(number)) ? `Chapter ${number}` : label;
}

/** Whether two titles name one series, give or take case and punctuation. */
export const sameTitle = (a, b) => slugify(a) !== '' && slugify(a) === slugify(b);

/** Adds the numbered chapters whose number the list does not have, each in its place. */
function withMissing(chapters, others) {
  return others.reduce((list, chapter) => {
    const { url, label, number } = chapter;
    if (number == null || list.some((entry) => entry.number === number || sameUrl(entry.url, url))) return list;
    const after = list.findIndex((entry) => entry.number != null && entry.number > number);
    return list.toSpliced(after < 0 ? list.length : after, 0, { url, label, number });
  }, chapters);
}

/**
 * What to post for a freshly read series. The server overwrites cover and chapters, so a
 * known cover and chapters the site left out this time are carried over here. When the same
 * series was read somewhere else, it stays what it is and only gets the chapters it lacks.
 */
export function prepareSave(fresh, existing, opened) {
  if (existing && !sameUrl(existing.sourceUrl, fresh.sourceUrl)) {
    return {
      ...fresh,
      sourceUrl: existing.sourceUrl,
      coverUrl: existing.coverUrl ?? fresh.coverUrl,
      chapters: withMissing(existing.chapters, [...fresh.chapters, ...(opened ? [opened] : [])]),
    };
  }
  let chapters = fresh.chapters;
  if (existing && chapters.length < existing.chapters.length) {
    // A chapter that came from another site before is not a second one.
    const isKnown = (c) => existing.chapters.some((old) => sameUrl(old.url, c.url)
      || (c.number != null && old.number === c.number && !sameSite(old.url, c.url)));
    const unseen = chapters.filter((c) => !isKnown(c));
    chapters = [...existing.chapters, ...unseen];
  }
  if (opened && !chapters.some((chapter) => sameUrl(chapter.url, opened.url))) {
    chapters = [...chapters, { url: opened.url, label: opened.label, number: opened.number }];
  }
  if (!existing) return { ...fresh, chapters };
  return {
    ...fresh,
    sourceUrl: existing.sourceUrl,
    coverUrl: fresh.coverUrl ?? existing.coverUrl,
    chapters,
  };
}

/**
 * Sends progress at once and keeps what failed for a later try. Each entry carries the time it was
 * read, so one that arrives late never replaces newer reading, from here or another device.
 */
export function createSaver(put, time) {
  const unsaved = new Map();
  const running = new Set();

  function track(promise) {
    running.add(promise);
    promise.finally(() => running.delete(promise));
    return promise;
  }

  async function attempt(key) {
    const waiting = unsaved.get(key);
    try {
      await put(waiting.id, waiting.progress);
      if (unsaved.get(key) === waiting) unsaved.delete(key);
      return true;
    } catch {
      return false;
    }
  }

  async function retry() {
    for (const key of [...unsaved.keys()]) {
      if (unsaved.has(key) && !await attempt(key)) return;
    }
  }

  return {
    save(id, progress) {
      const key = `${id} ${progress.chapterUrl}`;
      unsaved.set(key, { id, progress: { ...progress, updatedAt: time() } });
      return track(attempt(key).then((saved) => {
        if (saved && unsaved.size && running.size <= 1) return retry();
      }));
    },
    retry: () => track(retry()),
    /** Resolves once nothing is being sent, so a list loaded next is up to date. Waits 2 s at most. */
    settled: () => running.size
      ? Promise.race([Promise.allSettled([...running]), new Promise((done) => { setTimeout(done, 2000); })])
      : Promise.resolve(),
  };
}
