import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { library as checkLibrary } from '../public/js/validate.js';
import { createVisitorLibrary } from '../public/js/visitor.js';
import { openStore } from '../server/store.js';

const chapter = (n) => ({ url: `https://a.example/one/${n}`, label: `Chapter ${n}`, number: n });
const fresh = (name = 'one', extra = {}) => ({
  sourceUrl: `https://a.example/${name}`, title: name, coverUrl: `https://a.example/${name}.jpg`,
  mode: 'spread', direction: 'rtl', chapters: [chapter(1), chapter(2)], ...extra,
});

/** A browser: one record, read and written the way deviceStore does. */
function open(browser = { data: null }) {
  const store = {
    read: async () => structuredClone(browser.data),
    update: async (change) => { browser.data = structuredClone(change(structuredClone(browser.data))); },
  };
  let now = Date.UTC(2026, 5, 1);
  const time = () => new Date(now += 1000).toISOString();
  return { browser, library: createVisitorLibrary({ store, time }) };
}

test('a series is filed, refreshed and changed, and is there on the next visit', async () => {
  const { browser, library } = open();
  assert.deepEqual(await library.list(), []);
  const saved = await library.save(fresh());
  assert.match(saved.id, /^[0-9a-f]{16}$/);
  assert.deepEqual([saved.offset, saved.last, saved.chapterCount, saved.progress], [0, null, 2, []]);
  await library.change(saved.id, { mode: 'strip', title: 'Mine' });
  const again = await library.save(fresh('one', { coverUrl: null, chapters: [], mode: 'spread' }));
  assert.deepEqual([again.id, again.title, again.mode, again.coverUrl, again.chapters.length],
    [saved.id, 'Mine', 'strip', saved.coverUrl, 2]);
  assert.deepEqual(await open(browser).library.get(saved.id), again);
});

test('the place is kept, the newest reading wins and finished stays finished', async () => {
  const { library } = open();
  const { id } = await library.save(fresh());
  const at = (hour) => `2026-07-01T0${hour}:00:00.000Z`;
  await library.progress(id, { chapterUrl: chapter(1).url, page: 9, pageCount: 10, updatedAt: at(1) });
  await library.progress(id, { chapterUrl: chapter(1).url, page: 3, pageCount: 10, updatedAt: at(3) });
  const late = await library.progress(id, { chapterUrl: chapter(1).url, page: 5, pageCount: 10, updatedAt: at(2) });
  assert.deepEqual(late.last, { chapterUrl: chapter(1).url, page: 3, pageCount: 10, finished: true, updatedAt: at(3) });
  assert.equal(late.lastReadAt, at(3));
});

test('what was read or added last comes first', async () => {
  const { library } = open();
  const one = await library.save(fresh('one'));
  await library.save(fresh('two'));
  assert.deepEqual((await library.list()).map(({ title }) => title), ['two', 'one']);
  await library.progress(one.id, { chapterUrl: chapter(1).url, page: 0, pageCount: 5 });
  const list = await library.list();
  assert.deepEqual(list.map(({ title }) => title), ['one', 'two']);
  assert.equal(list[0].chapters, undefined, 'a summary');
});

test('a removed series is gone, and an older file does not bring it back', async () => {
  const { library } = open();
  const { id } = await library.save(fresh());
  const file = await library.exportAll();
  await library.remove(id);
  for (const act of [library.get(id), library.remove(id), library.change(id, {}), library.progress(id, {})]) {
    await assert.rejects(act, { code: 'not-found', status: 404 });
  }
  await library.importAll(file);
  assert.deepEqual(await library.list(), []);
  await library.save(fresh());
  assert.equal((await library.list()).length, 1, 'but it can be added again');
});

test('a library that cannot be read is never shown as empty', async () => {
  const broken = async () => { throw new Error('denied'); };
  const library = createVisitorLibrary({ store: { read: broken, update: broken }, time: () => '' });
  await assert.rejects(library.list(), { code: 'library-closed' });
  await assert.rejects(library.save(fresh()), { code: 'library-closed' });
});

test('a file that is not a library changes nothing', async () => {
  const { browser, library } = open();
  await library.save(fresh());
  const before = structuredClone(browser.data);
  for (const text of ['', 'null', '{"version":2,"series":[]}', '{"version":1,"series":[{}]}']) {
    await assert.rejects(library.importAll(text), { status: 400 });
  }
  assert.deepEqual(browser.data, before);
});

test('a file merges the same way here and on the server', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'panel-reader-'));
  const store = openStore(dataDir);
  t.after(() => { store.close(); return rm(dataDir, { recursive: true, force: true }); });
  const { library } = open();
  const day = (n) => `2026-02-0${n}T00:00:00.000Z`;
  const entry = (n, page, on, finished = false) =>
    ({ chapterUrl: chapter(n).url, page, pageCount: 10, finished, updatedAt: day(on) });
  const kept = (name, on, extra = {}) => ({
    ...fresh(name), offset: 0, addedAt: day(on), changedAt: day(on), lastReadAt: null, progress: [], ...extra,
  });
  const files = [
    { version: 1, removed: [], series: [
      kept('one', 1, { lastReadAt: day(3), progress: [entry(1, 9, 2, true), entry(2, 4, 3)] }), kept('two', 1), kept('three', 1)] },
    { version: 1, removed: [{ sourceUrl: fresh('two').sourceUrl, removedAt: day(5) }], series: [
      kept('one', 2, {
        title: 'Renamed', mode: 'strip', lastReadAt: day(4), chapters: [chapter(1), chapter(2), chapter(3)],
        progress: [entry(1, 2, 4), entry(2, 1, 1)],
      })] },
    { version: 1, removed: [{ sourceUrl: fresh('three').sourceUrl, removedAt: day(2) }], series: [
      kept('two', 4), kept('three', 6, { chapters: [] })] },
  ];
  const bare = (text) => {
    const { series, removed } = JSON.parse(text);
    const by = (a, b) => a.sourceUrl.localeCompare(b.sourceUrl);
    return { series: series.map(({ id, ...rest }) => rest).sort(by), removed: removed.sort(by) };
  };
  for (const file of files) {
    store.importAll(checkLibrary(file));
    await library.importAll(JSON.stringify(file));
    assert.deepEqual(bare(await library.exportAll()), bare(JSON.stringify(store.exportAll())));
  }
  const moved = open().library;
  await moved.importAll(JSON.stringify({ version: 1, ...store.exportAll() }));
  assert.deepEqual(bare(await moved.exportAll()), bare(JSON.stringify(store.exportAll())), 'the whole library moves over');
});
