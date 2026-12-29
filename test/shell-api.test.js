import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../public/js/api.js';
import { openPasted, refreshSeries } from '../public/js/views/open.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  api.keepCopy();
  globalThis.fetch = realFetch;
  api.onSignedOut(() => {});
});
/** Until then everyone is a visitor, whose library never leaves the browser. */
async function signIn() {
  answer(200, '{"ok":true}');
  await api.signIn('x');
}
const answer = (status, body, headers) => { globalThis.fetch = async () => new Response(body, { status, headers }); };

test('addresses are encoded', () => {
  assert.equal(api.pageUrl('https://a.example/?q=é'), '/api/page?url=https%3A%2F%2Fa.example%2F%3Fq%3D%C3%A9');
});

test('a Shift_JIS page is decoded by its charset', async () => {
  const bytes = new Uint8Array([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]); // 日本語
  answer(200, bytes, { 'content-type': 'text/plain; charset=Shift_JIS', 'x-final-url': 'https://a.example/final' });
  assert.deepEqual(await api.fetchPage('https://a.example/'), { html: '日本語', finalUrl: 'https://a.example/final' });
});

test('a page without a charset, or with an unknown one, is read as UTF-8', async () => {
  for (const type of ['text/plain', 'text/plain; charset=nonsense']) {
    answer(200, new TextEncoder().encode('日本語'), { 'content-type': type });
    assert.equal((await api.fetchPage('https://a.example/')).html, '日本語');
  }
});

test('the error code of the server becomes the reason', async () => {
  await signIn();
  answer(403, '{"error":"blocked"}');
  await assert.rejects(api.fetchPage('https://a.example/'), { reason: 'blocked', status: 403 });
  answer(500, '<html>oops</html>');
  await assert.rejects(api.listSeries(), { reason: 'server-error' });
  globalThis.fetch = async () => { throw new TypeError('network'); };
  await assert.rejects(api.listSeries(), { reason: 'offline' });
});

test('401 asks for the passcode, except from signing in and from saving progress', async () => {
  await signIn();
  let asked = 0;
  api.onSignedOut(() => { asked += 1; });
  answer(401, '{"error":"wrong-passcode"}');
  await assert.rejects(api.signIn('x'), { reason: 'wrong-passcode' });
  await assert.rejects(api.putProgress('1', {}));
  assert.equal(asked, 0);
  await assert.rejects(api.listSeries(), { reason: 'signed-out' });
  assert.equal(asked, 1);
});

test('progress is sent with keepalive', async () => {
  await signIn();
  let sent;
  globalThis.fetch = async (url, options) => {
    sent = { url, ...options };
    return new Response(null, { status: 204 });
  };
  const saving = api.putProgress('a/b', { chapterUrl: 'x', page: 1, pageCount: 2 });
  assert.ok(sent, 'sent at once, since a page being closed gets no second chance');
  await saving;
  assert.equal(sent.url, '/api/series/a%2Fb/progress');
  assert.equal(sent.keepalive, true);
  assert.equal(sent.method, 'PUT');
});

/* Opening links, with everything outside faked */

const chapters = [1, 2, 3].map((n) => ({ url: `https://a.example/one/${n}`, label: `Chapter ${n}`, number: n }));
const fresh = { sourceUrl: 'https://a.example/one', title: 'One', coverUrl: null, mode: 'spread', direction: 'rtl', chapters };

function tools({ known = [], chapter = null } = {}) {
  const calls = [];
  const steps = [];
  return {
    calls,
    steps,
    onStep: (step) => steps.push(step),
    extract: {
      normalizeUrl: (url) => url,
      openLink: async (url, { fetchPage }) => {
        await fetchPage(url);
        return { series: fresh, chapter };
      },
    },
    api: {
      listSeries: async () => known,
      tryLink: async () => {},
      getSeries: async (id) => known.find((series) => series.id === id),
      fetchPage: async (url) => { calls.push(`page ${url}`); return { html: '', finalUrl: url }; },
      saveSeries: async (series) => {
        calls.push('save');
        return { id: '9', progress: [], ...known.find((entry) => entry.sourceUrl === series.sourceUrl), ...series };
      },
    },
  };
}
const last = { chapterUrl: chapters[1].url, page: 4, pageCount: 20, finished: false };
const filed = { id: '3', ...fresh, last, progress: [last] };

test('a new series link is saved and leads to its page', async () => {
  const kit = tools();
  assert.equal(await openPasted(fresh.sourceUrl, kit), '/s/9');
  assert.deepEqual(kit.steps, ['fetching', 'chapters', 'saving']);
});

test('a new chapter link leads to the reader at that chapter', async () => {
  const path = await openPasted(chapters[2].url, tools({ chapter: { ...chapters[2], pages: [] } }));
  assert.equal(path, '/s/9/read?c=https%3A%2F%2Fa.example%2Fone%2F3&p=1');
});

test('a series already filed opens without fetching anything', async () => {
  const kit = tools({ known: [filed] });
  assert.equal(await openPasted('http://www.a.example/one/', kit), '/s/3');
  assert.deepEqual(kit.calls, []);
});

test('the chapter being read resumes at its page', async () => {
  const kit = tools({ known: [filed] });
  assert.match(await openPasted(chapters[1].url, kit), /^\/s\/3\/read\?c=.*&p=5$/);
  assert.deepEqual(kit.calls, []);
});

test('another chapter of a filed series updates that series', async () => {
  const kit = tools({ known: [filed], chapter: { ...chapters[0], pages: [] } });
  assert.match(await openPasted(chapters[0].url, kit), /^\/s\/3\/read\?c=.*1&p=1$/);
});

test('a refresh that finds no chapters saves nothing', async () => {
  const kit = tools();
  kit.extract.openLink = async () => ({ series: { ...fresh, chapters: [] }, chapter: null });
  assert.equal(await refreshSeries(filed, kit), null);
  assert.deepEqual(kit.calls, []);
});
