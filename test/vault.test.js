import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { fakeGitHub } from './fake-github.js';

const passcode = 'correct-horse-battery-staple';
const heaps = 'https://comics.test/heaps';
const chapterUrl = 'https://comics.test/c/1';
const newSeries = (sourceUrl = heaps, title = 'Heaps') => ({
  sourceUrl, title, coverUrl: null, mode: 'spread', direction: 'rtl', chapters: [{ url: chapterUrl, label: 'One', number: 1 }],
});

/** A server on an empty disk, as after every sleep of the host, and a browser that knows nothing. */
async function boot(t, vault) {
  const dataDir = await mkdtemp(join(tmpdir(), 'panel-reader-vault-'));
  const server = createApp({ passcode, dataDir, vault });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const signedIn = await fetch(`${base}/api/session`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode }),
  });
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  let stopped = false;
  const app = {
    call: (method, path, body) => fetch(base + path, {
      method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    }),
    list: async () => (await app.call('GET', '/api/series')).json(),
    async stop() {
      if (stopped) return;
      stopped = true;
      server.close();
      server.closeAllConnections();
      await new Promise((done) => { setTimeout(done, 40); });
      await rm(dataDir, { recursive: true, force: true });
    },
  };
  t.after(app.stop);
  return app;
}

async function until(check) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((done) => { setTimeout(done, 5); });
  }
  assert.fail('it never happened');
}
const quiet = (t) => t.mock.method(console, 'error', () => {});

test('a restart brings back series and place for a browser that kept nothing', async (t) => {
  const github = fakeGitHub();
  const first = await boot(t, github.place());
  const { id } = await (await first.call('POST', '/api/series', newSeries())).json();
  await first.call('PUT', `/api/series/${id}/progress`, { chapterUrl, page: 7, pageCount: 20 });
  await until(() => github.library().series[0]?.progress[0]?.page === 7);
  await first.stop();

  const second = await boot(t, github.place());
  const { series, kept } = await second.list();
  assert.equal(kept, 'saved');
  assert.deepEqual(series.map(({ title, last }) => [title, last.page]), [['Heaps', 7]]);
});

test('what was not saved yet is saved when the server is told to stop', async (t) => {
  const github = fakeGitHub();
  const app = await boot(t, github.place({ delayMs: 60_000 }));
  await app.call('POST', '/api/series', newSeries());
  assert.equal(github.saves, 0);
  await app.stop();
  assert.equal(github.library().series.length, 1);
});

test('a removed series stays removed after a restart', async (t) => {
  const github = fakeGitHub();
  const first = await boot(t, github.place());
  const { id } = await (await first.call('POST', '/api/series', newSeries())).json();
  await until(() => github.library().series.length === 1);
  await first.call('DELETE', `/api/series/${id}`);
  await until(() => github.library().series.length === 0);
  await first.stop();
  const second = await boot(t, github.place());
  assert.deepEqual((await second.list()).series, []);
});

test('two servers during a deploy lose nothing of each other', async (t) => {
  const github = fakeGitHub();
  const old = await boot(t, github.place({ delayMs: 60_000 }));
  const next = await boot(t, github.place({ delayMs: 60_000 }));
  await old.list();
  await next.list();
  await old.call('POST', '/api/series', newSeries());
  await next.call('POST', '/api/series', newSeries('https://comics.test/other', 'Other'));
  await old.stop();
  await next.stop();
  assert.deepEqual(github.library().series.map(({ title }) => title).sort(), ['Heaps', 'Other']);
});

test('what the old server saves as it stops shows up on the new one by itself', async (t) => {
  const github = fakeGitHub();
  const old = await boot(t, github.place({ delayMs: 60_000 }));
  await old.call('POST', '/api/series', newSeries());
  const next = await boot(t, github.place({ delayMs: 150 }));
  assert.equal((await next.list()).series.length, 0, 'it has read the file already');
  await old.stop();
  await until(async () => (await next.list()).series.length === 1);
});

test('an unreachable or refused library is never shown as empty, nor overwritten', async (t) => {
  quiet(t);
  const github = fakeGitHub();
  const first = await boot(t, github.place());
  await first.call('POST', '/api/series', newSeries());
  await first.stop();
  const before = github.bytes;

  for (const extra of [{ token: 'expired' }, { repo: 'me/elsewhere' }]) {
    const app = await boot(t, github.place(extra));
    for (const [method, path, body] of [['GET', '/api/series'], ['POST', '/api/series', newSeries()], ['GET', '/api/export']]) {
      const response = await app.call(method, path, body);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: 'library-unreachable' });
      assert.equal(response.headers.get('x-library'), null, 'a device must not take it for a wiped server');
    }
    await app.stop();
  }

  github.down = true;
  const app = await boot(t, github.place());
  assert.equal((await app.call('GET', '/api/series')).status, 503);
  assert.equal((await app.call('GET', '/api/session')).status, 200, 'signing in still works');
  github.down = false;
  assert.equal((await app.list()).series.length, 1, 'and it recovers by itself');
  assert.equal(github.bytes, before);
});

test('a save that fails is told, and made up for later', async (t) => {
  quiet(t);
  const github = fakeGitHub();
  const app = await boot(t, github.place());
  await app.list();
  github.down = true;
  await app.call('POST', '/api/series', newSeries());
  await until(async () => (await app.list()).kept === 'failing');
  github.down = false;
  await until(async () => (await app.list()).kept === 'saved');
  assert.equal(github.library().series.length, 1);
});

test('the same library put back by a device is not saved again', async (t) => {
  const github = fakeGitHub();
  const first = await boot(t, github.place());
  await first.call('POST', '/api/series', newSeries());
  await until(() => github.saves === 1);
  await first.stop();
  const second = await boot(t, github.place());
  await second.call('POST', '/api/import', await (await second.call('GET', '/api/export')).json());
  await new Promise((done) => { setTimeout(done, 50); });
  assert.equal(github.saves, 1);
});

test('the log says whose key cannot see which repository', async (t) => {
  const log = quiet(t);
  const app = await boot(t, fakeGitHub().place({ repo: 'me/elsewhere' }));
  await app.call('GET', '/api/series');
  assert.match(String(log.mock.calls.at(-1).arguments[0]), /404 to GET\. The key belongs to me and does not see the repository me\/elsewhere/);
});

test('the key is never logged', async (t) => {
  const log = quiet(t);
  const app = await boot(t, fakeGitHub().place({ token: 'very-secret' }));
  await app.call('GET', '/api/series');
  assert.ok(log.mock.callCount() > 0);
  assert.ok(!JSON.stringify(log.mock.calls.map((call) => call.arguments)).includes('very-secret'));
});

test('without a place the library stays on the server, and says so', async (t) => {
  const app = await boot(t);
  assert.equal((await app.list()).kept, 'none');
});

test('repository and key are set together', () => {
  const PASSCODE = 'x'.repeat(16);
  assert.equal(readConfig({ PASSCODE }).vault, undefined);
  assert.throws(() => readConfig({ PASSCODE, LIBRARY_REPO: 'me/library' }), /go together/);
  assert.throws(() => readConfig({ PASSCODE, LIBRARY_TOKEN: 'key' }), /go together/);
  assert.throws(() => readConfig({ PASSCODE, LIBRARY_REPO: 'https://github.com/me/library', LIBRARY_TOKEN: 'key' }), /owner\/name/);
  assert.deepEqual(readConfig({ PASSCODE, LIBRARY_REPO: 'me/library', LIBRARY_TOKEN: 'key' }).vault,
    { repo: 'me/library', token: 'key' });
});
