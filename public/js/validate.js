/** What a library may hold. Checked by the server, and by the browser for a visitor's library. */

export class InvalidInput extends Error {
  constructor() {
    super('bad-request');
    this.status = 400;
    this.code = 'bad-request';
  }
}

const maxText = 1000;
const maxUrl = 4096;
const maxRows = 10_000;
const maxPages = 10_000;
const isoTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

const ensure = (ok) => {
  if (!ok) throw new InvalidInput();
};

function object(value) {
  ensure(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value;
}

function list(value, check) {
  ensure(Array.isArray(value) && value.length <= maxRows);
  return value.map(check);
}

function text(value) {
  ensure(typeof value === 'string' && !value.includes('\0'));
  return value.slice(0, maxText).trim();
}

function title(value) {
  const result = text(value);
  ensure(result);
  return result;
}

function link(value) {
  ensure(typeof value === 'string' && value.length <= maxUrl);
  ensure(URL.canParse(value));
  const url = new URL(value);
  ensure(/^https?:$/.test(url.protocol) && !url.username && !url.password);
  ensure(url.href.length <= maxUrl); // encoding makes it longer, and an export must import again
  return url.href;
}

function integer(value, min, max) {
  ensure(Number.isInteger(value) && value >= min && value <= max);
  return value;
}

function time(value) {
  ensure(typeof value === 'string' && isoTime.test(value) && !Number.isNaN(Date.parse(value)));
  return new Date(value).toISOString();
}

const optional = (check) => (value) => (value === null || value === undefined ? null : check(value));

const oneOf = (...allowed) => (value) => {
  ensure(allowed.includes(value));
  return value;
};

const settings = {
  title,
  coverUrl: optional(link),
  mode: oneOf('spread', 'strip'),
  direction: oneOf('rtl', 'ltr'),
  offset: oneOf(0, 1),
};

const number = optional((value) => {
  ensure(Number.isFinite(value));
  return value;
});

function chapters(value) {
  const seen = new Set();
  return list(value, (item) => {
    const { url, label, number: position } = object(item);
    return { url: link(url), label: text(label), number: number(position) };
  }).filter(({ url }) => !seen.has(url) && seen.add(url));
}

export function newSeries(value) {
  const input = object(value);
  return {
    sourceUrl: link(input.sourceUrl),
    title: settings.title(input.title),
    coverUrl: settings.coverUrl(input.coverUrl),
    mode: settings.mode(input.mode),
    direction: settings.direction(input.direction),
    offset: settings.offset(input.offset ?? 0),
    chapters: chapters(input.chapters),
  };
}

export function seriesPatch(value) {
  const input = object(value);
  return Object.fromEntries(Object.entries(settings)
    .filter(([name]) => Object.hasOwn(input, name))
    .map(([name, check]) => [name, check(input[name])]));
}

export function progress(value) {
  const input = object(value);
  const pageCount = integer(input.pageCount, 1, maxPages);
  return {
    chapterUrl: link(input.chapterUrl),
    page: integer(input.page, 0, pageCount - 1),
    pageCount,
    updatedAt: optional(time)(input.updatedAt),
  };
}

/** The whole file is checked before anything is stored, so a bad one changes nothing. */
export function library(value) {
  const input = object(value);
  ensure(input.version === 1);
  const series = list(input.series, (item) => ({
    ...newSeries(item),
    addedAt: time(item.addedAt),
    changedAt: time(item.changedAt ?? item.addedAt),
    lastReadAt: optional(time)(item.lastReadAt),
    progress: list(item.progress, (entry) => {
      const { finished, updatedAt } = object(entry);
      return { ...progress(entry), finished: oneOf(true, false)(finished), updatedAt: time(updatedAt) };
    }),
  }));
  const removed = list(input.removed ?? [], (item) => ({
    sourceUrl: link(object(item).sourceUrl), removedAt: time(item.removedAt),
  }));
  return { series, removed };
}
