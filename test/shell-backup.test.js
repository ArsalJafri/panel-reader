import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, RestoreError } from '../public/js/backup.js';
import { createClock } from '../public/js/clock.js';

const entry = (page, updatedAt = '2026-01-01T00:00:00.000Z') =>
  ({ chapterUrl: 'https://a.example/1', page, pageCount: 20, finished: false, updatedAt });
const oneSeries = (id = 'one', ...progress) => ({ id, title: id, chapters: [], progress, last: progress[0] ?? null });
const pause = () => new Promise((done) => { setTimeout(done, 5); });

/** A server that can be wiped, and that answers a little late, as real ones do. */
function fakeServer(library = 'first', series = []) {
  const server = {
    library, series, requests: [], importStatus: 200,
    wipe(next) {
      server.library = next;
      server.series = [];
    },
    imports: () => server.requests.filter((line) => line === 'POST /api/import').length,
    async request(path, { method = 'GET', body } = {}) {
      server.requests.push(`${method} ${path}`);
      const answer = answerTo(method, path, body);
      await pause();
      return answer;
    },
  };
  const reply = (status, value) => new Response(status === 204 ? null : JSON.stringify(value),
    { status, headers: { 'x-library': server.library } });
  function answerTo(method, path, body) {
    const id = /^\/api\/series\/([^/]+)/.exec(path)?.[1];
    const known = server.series.find((one) => one.id === id);
    if (path === '/api/import') {
      if (server.importStatus !== 200) return reply(server.importStatus, { error: 'server-error' });
      for (const one of body.series) if (!server.series.some((other) => other.id === one.id)) server.series.push(one);
      return reply(200, { imported: body.series.length });
    }
    if (path === '/api/export') return reply(200, { version: 1, series: server.series });
    if (path === '/api/series' && method === 'GET') return reply(200, { series: server.series });
    if (path === '/api/series') {
      server.series.push(body);
      return reply(201, body);
    }
    if (path.startsWith('/api/page')) return reply(200, 'page');
    if (!known) return reply(404, { error: 'not-found' });
    if (method === 'DELETE') server.series = server.series.filter((one) => one !== known);
    if (path.endsWith('/progress')) known.last = body;
    return method === 'GET' ? reply(200, known) : reply(204);
  }
  return server;
}

function fakeStore(copy = null) {
  const store = {
    copy,
    read: async () => structuredClone(store.copy),
    update: async (change) => { store.copy = structuredClone(change(store.copy)); },
  };
  return store;
}
const copyOf = (library, ...series) => ({ library, data: { version: 1, series } });
const setUp = (server, store) => createBackup({ request: server.request, store, time: () => '2026-06-01T00:00:00.000Z' });
const titles = async (response) => (await response.json()).series.map(({ title }) => title);
const idsIn = (store) => store.copy.data.series.map(({ id }) => id);

test('a first visit makes a copy and imports nothing', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  assert.deepEqual(await titles(await setUp(server, store).send('/api/series')), ['one']);
  await pause(); await pause();
  assert.equal(server.imports(), 0);
  assert.equal(store.copy.library, 'first');
  assert.deepEqual(idsIn(store), ['one']);
});

test('a wiped server gets the library back before the answer is seen', async () => {
  const server = fakeServer('second');
  const store = fakeStore(copyOf('first', oneSeries()));
  assert.deepEqual(await titles(await setUp(server, store).send('/api/series')), ['one']);
  assert.equal(server.imports(), 1);
  assert.equal(store.copy.library, 'second');
});

test('requests made together share one restore, and none sees the empty library', async () => {
  const server = fakeServer('second');
  const backup = setUp(server, fakeStore(copyOf('first', oneSeries())));
  const answers = await Promise.all([
    backup.send('/api/series'), backup.send('/api/series/one'), backup.send('/api/series'),
    backup.send('/api/series/one/progress', { method: 'PUT', body: entry(3) }),
  ]);
  assert.deepEqual(answers.map(({ status }) => status), [200, 200, 200, 204]);
  assert.deepEqual(await titles(answers[0]), ['one']);
  assert.deepEqual(await titles(answers[2]), ['one']);
  assert.equal(server.imports(), 1);
});

test('an empty answer that arrives after the restore is asked for again', async () => {
  const server = fakeServer('second');
  let release;
  const held = new Promise((done) => { release = done; });
  let first = true;
  const request = async (path, options) => {
    const answer = await server.request(path, options);
    if (first) {
      first = false;
      await held;
    }
    return answer;
  };
  const backup = createBackup({ request, store: fakeStore(copyOf('first', oneSeries())) });
  const slow = backup.send('/api/series');
  await backup.send('/api/series');
  release();
  assert.deepEqual(await titles(await slow), ['one']);
  assert.equal(server.imports(), 1);
});

test('a failed import keeps the copy, shows no empty library, and is tried again', async () => {
  const server = fakeServer('second');
  server.importStatus = 500;
  const store = fakeStore(copyOf('first', oneSeries()));
  const backup = setUp(server, store);
  await assert.rejects(backup.send('/api/series'), RestoreError);
  await pause(); await pause();
  assert.deepEqual(store.copy, copyOf('first', oneSeries()));

  server.importStatus = 200;
  assert.deepEqual(await titles(await backup.send('/api/series')), ['one']);
  assert.equal(store.copy.library, 'second');
});

test('a wipe while reading: the progress save is repeated and nothing is lost', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series/one');
  await pause(); await pause();

  server.wipe('second');
  backup.progressed('one', entry(7));
  const saved = await backup.send('/api/series/one/progress', { method: 'PUT', body: entry(7) });
  assert.equal(saved.status, 204);
  assert.equal(server.series[0].last.page, 7);

  server.wipe('third');
  const again = await backup.send('/api/series/one/progress', { method: 'PUT', body: entry(8) });
  assert.equal(again.status, 204);
  assert.equal(server.imports(), 2);
});

test('a page of another site is not held up by a restore', async () => {
  const server = fakeServer('second');
  server.importStatus = 500;
  const backup = setUp(server, fakeStore(copyOf('first', oneSeries())));
  assert.equal((await backup.send('/api/page?url=x')).status, 200);
  await pause();
  assert.equal(server.requests.filter((line) => line.startsWith('GET /api/page')).length, 1);
});

test('progress goes into the copy, before the server has it', async () => {
  const server = fakeServer('first', [oneSeries('one', entry(1)), oneSeries('two')]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  backup.progressed('one', { chapterUrl: 'https://a.example/1', page: 19, pageCount: 20, updatedAt: '2026-06-01T00:00:00.000Z' });
  await backup.write();
  const [one] = store.copy.data.series;
  assert.equal(one.progress.length, 1);
  assert.deepEqual([one.last.page, one.last.finished, one.last.updatedAt], [19, true, '2026-06-01T00:00:00.000Z']);
  backup.progressed('one', { chapterUrl: 'https://a.example/1', page: 2, pageCount: 20, updatedAt: '2026-06-01T00:00:01.000Z' });
  await backup.write();
  assert.equal(store.copy.data.series[0].last.finished, true);
});

test('added, changed and removed series reach the copy at once', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  await backup.saved(oneSeries('two'));
  await backup.saved({ ...oneSeries('one'), title: 'Renamed' });
  assert.deepEqual(store.copy.data.series.map(({ title }) => title).sort(), ['Renamed', 'two']);
  await backup.removed('one');
  assert.deepEqual(idsIn(store), ['two']);
});

test('a change made while an export is on its way is kept', async () => {
  const server = fakeServer('first', [oneSeries('one', entry(1))]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  backup.progressed('one', entry(9, '2026-06-01T00:00:00.000Z'));
  await pause(); await pause();
  await backup.write();
  assert.equal(store.copy.data.series[0].last.page, 9);
});

test('a copy that belongs to another server is never replaced by an export', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  server.wipe('second');
  await backup.refresh();
  assert.equal(store.copy.library, 'first');
  assert.deepEqual(idsIn(store), ['one']);
});

test('another tab that restored first is noticed, and nothing is imported twice', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const [here, there] = [setUp(server, store), setUp(server, store)];
  await here.send('/api/series');
  await there.send('/api/series');
  await pause(); await pause();
  server.wipe('second');
  await there.send('/api/series');
  assert.deepEqual(await titles(await here.send('/api/series')), ['one']);
  assert.equal(server.imports(), 1);
});

test('an emptied library stays empty', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  await backup.send('/api/series/one', { method: 'DELETE' });
  await backup.removed('one');
  server.wipe('second');
  assert.deepEqual(await titles(await backup.send('/api/series')), []);
});

test('forgetting leaves nothing, even with an export on its way', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await backup.forget();
  await pause(); await pause();
  assert.equal(store.copy, null);
});

test('storage that does not work never gets in the way', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const broken = async () => { throw new Error('storage is off'); };
  const backup = setUp(server, { read: broken, update: broken });
  assert.deepEqual(await titles(await backup.send('/api/series')), ['one']);
  assert.deepEqual(await titles(await backup.send('/api/series')), ['one']);
  assert.equal(server.imports(), 0);
});

test('progress the server never received survives an export and is sent again', async () => {
  const server = fakeServer('first', [oneSeries('one', entry(3))]);
  const store = fakeStore(copyOf('first', oneSeries('one', entry(12, '2026-02-01T00:00:00.000Z'))));
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause(); await pause();
  assert.equal(store.copy.data.series[0].progress[0].page, 12);
  assert.equal(server.imports(), 1);
});

test('older progress in the copy gives way to the server, and a removed series stays removed', async () => {
  const server = fakeServer('first', [oneSeries('one', entry(12, '2026-02-01T00:00:00.000Z'))]);
  const store = fakeStore(copyOf('first', oneSeries('one', entry(3)), oneSeries('gone', entry(5))));
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause(); await pause();
  assert.equal(store.copy.data.series[0].progress[0].page, 12);
  assert.deepEqual(idsIn(store), ['one']);
  assert.equal(server.imports(), 0);
});

test('a tab whose copy was deleted by another tab signing out makes a new one', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  store.copy = null;
  backup.restart();
  await backup.send('/api/series');
  await pause(); await pause();
  assert.deepEqual(idsIn(store), ['one']);

  store.copy = null;                       // and also without signing in again
  await backup.saved(oneSeries('two'));
  await backup.send('/api/series');
  await pause(); await pause();
  assert.deepEqual(idsIn(store), ['one']);
});

test('a late retry does not replace newer reading in the copy', async () => {
  const server = fakeServer('first', [oneSeries('one', entry(12, '2026-02-01T00:00:00.000Z'))]);
  const store = fakeStore();
  const backup = setUp(server, store);
  await backup.send('/api/series');
  await pause(); await pause();
  backup.progressed('one', entry(3));
  await backup.write();
  assert.equal(store.copy.data.series[0].last.page, 12);
});

test('an export that failed is asked for again', async () => {
  const server = fakeServer('first', [oneSeries()]);
  const store = fakeStore();
  let failing = false;
  const backup = createBackup({
    store,
    time: () => '2026-06-01T00:00:00.000Z',
    request: (path, options) => {
      if (failing && path === '/api/export') throw new Error('offline');
      return server.request(path, options);
    },
  });
  await backup.send('/api/series');
  await pause(); await pause();
  server.series.push(oneSeries('imported'));
  failing = true;
  await backup.refresh();
  failing = false;
  await backup.send('/api/series');
  await pause(); await pause();
  assert.deepEqual(idsIn(store), ['one', 'imported']);
});

test('the time follows the server, whatever this device thinks', () => {
  let device = Date.UTC(2026, 0, 1, 12);
  const clock = createClock(() => device);
  clock.hear('Thu, 01 Jan 2026 11:00:00 GMT');
  assert.equal(clock.time(), '2026-01-01T11:00:00.500Z');
  assert.equal(clock.time(), '2026-01-01T11:00:00.501Z');
  device += 60_000;
  clock.hear('Thu, 01 Jan 2026 11:01:01 GMT');   // within a second or two is only rounding
  assert.equal(clock.time(), '2026-01-01T11:01:00.500Z');
  clock.hear(null);
  assert.equal(clock.time(), '2026-01-01T11:01:00.501Z');
});
