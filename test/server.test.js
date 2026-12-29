import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createApp } from '../server/app.js';
import { createAllowance } from '../server/limit.js';
import { pinnedFetch } from '../server/outbound.js';
import { createUsage } from '../server/usage.js';

const passcode = 'correct-horse-battery-staple';
const publicAddress = { address: '93.184.216.34', family: 4 };
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(500, 7)]);

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'panel-reader-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A signed-in client for a fresh app. */
async function start(t, options = {}) {
  const dataDir = options.dataDir ?? await tempDir(t);
  const port = await listen(t, createApp({ passcode, dataDir, ...options }));
  const base = `http://127.0.0.1:${port}`;
  const signIn = (guess, headers = {}) => fetch(`${base}/api/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ passcode: guess }),
  });
  const cookie = (await signIn(passcode)).headers.get('set-cookie').split(';')[0];
  const call = (method, path, body, headers = {}) => fetch(base + path, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { base, port, cookie, signIn, call };
}

/**
 * An app whose names all resolve to a public address, while the real transport is pointed at
 * a local server. `hops` records what the app was about to connect to.
 */
async function startWithSite(t, handler, options = {}) {
  const sitePort = await listen(t, http.createServer(handler));
  const hops = [];
  const app = await start(t, {
    lookup: async () => [publicAddress],
    fetch: (url, init) => {
      hops.push({ url, addresses: init.addresses });
      return pinnedFetch(url, { ...init, addresses: [{ address: '127.0.0.1', family: 4 }] });
    },
    ...options,
  });
  const site = `http://comics.test:${sitePort}`;
  const get = (url) => app.call('GET', `/api/page?url=${encodeURIComponent(url)}`);
  return { ...app, site, hops, page: (url) => get(url) };
}

async function fails(response, status, code) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error: code });
}

const chapter = (n) => ({ url: `https://comics.test/c/${n}`, label: `Chapter ${n}`, number: n });
const newSeries = (extra = {}) => ({
  sourceUrl: 'https://comics.test/heaps', title: 'Heaps', coverUrl: 'https://comics.test/cover.jpg',
  mode: 'spread', direction: 'rtl', chapters: [chapter(1), chapter(2)], ...extra,
});

// Sessions

test('the cookie is strict, lasts a year and is Secure only over HTTPS', async (t) => {
  const { signIn } = await start(t);
  const plain = (await signIn(passcode)).headers.get('set-cookie');
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=31536000']) assert.ok(plain.includes(part), part);
  assert.ok(!plain.includes('Secure'));
  const secure = await signIn(passcode, { 'x-forwarded-proto': 'https' });
  assert.ok(secure.headers.get('set-cookie').includes('; Secure'));
});

test('everything but reading a page needs the cookie', async (t) => {
  const { base, cookie, call } = await start(t);
  for (const [method, path] of [
    ['GET', '/api/session'], ['DELETE', '/api/session'],
    ['GET', '/api/image?url=https://a.test/'], ['GET', '/api/series'], ['POST', '/api/series'],
    ['GET', '/api/series/1'], ['PATCH', '/api/series/1'], ['DELETE', '/api/series/1'],
    ['PUT', '/api/series/1/progress'], ['GET', '/api/export'], ['POST', '/api/import'], ['GET', '/api/nothing'],
  ]) {
    assert.equal((await fetch(base + path, { method })).status, 401, `${method} ${path}`);
  }
  const forged = [cookie.slice(0, -2) + 'xx', 'panel-reader=', 'panel-reader=9999999999.', cookie.replace(/=\d/, '=2')];
  for (const value of forged) {
    assert.equal((await fetch(`${base}/api/session`, { headers: { cookie: value } })).status, 401, value);
  }
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { ok: true });
  assert.deepEqual(await (await call('GET', '/api/session')).json(), { ok: true });
  await fails(await call('GET', '/api/nothing'), 404, 'not-found');
  await fails(await call('PUT', '/api/series'), 405, 'method-not-allowed');
});

test('signing out clears the cookie, and a new passcode ends old sessions', async (t) => {
  const dataDir = await tempDir(t);
  const { call, cookie } = await start(t, { dataDir });
  const out = await call('DELETE', '/api/session');
  assert.equal(out.status, 204);
  assert.match(out.headers.get('set-cookie'), /^panel-reader=; .*Max-Age=0/);

  const port = await listen(t, createApp({ passcode: 'another-long-passcode', dataDir }));
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/session`, { headers: { cookie } })).status, 401);
});

test('wrong guesses are slowed down whatever address they claim', async (t) => {
  const { signIn, call } = await start(t);
  for (let i = 0; i < 10; i += 1) {
    await fails(await signIn('nope', { 'x-forwarded-for': `1.2.3.${i}` }), 401, 'wrong-passcode');
  }
  const slowed = await signIn('nope', { 'x-forwarded-for': '9.9.9.9' });
  assert.ok(Number(slowed.headers.get('retry-after')) >= 1);
  await fails(slowed, 429, 'slow-down');
  assert.equal((await signIn(passcode)).status, 200, 'a stranger guessing must not keep the owner out');
  assert.equal((await call('GET', '/api/session')).status, 200);
});

test('changes need JSON and must not come from a foreign page', async (t) => {
  const { base, port, call, signIn } = await start(t);
  await fails(await call('POST', '/api/series', newSeries(), { 'content-type': 'text/plain' }), 415, 'json-required');
  for (const origin of ['https://evil.test', 'null', `http://127.0.0.1:${port + 1}`]) {
    await fails(await call('POST', '/api/series', newSeries(), { origin }), 403, 'foreign-origin');
    await fails(await call('DELETE', '/api/session', undefined, { origin }), 403, 'foreign-origin');
    await fails(await signIn(passcode, { origin }), 403, 'foreign-origin');
  }
  assert.equal((await call('POST', '/api/series', newSeries(), { origin: base })).status, 201);
  const proxied = { origin: 'https://panel-reader.test', 'x-forwarded-host': 'panel-reader.test' };
  assert.equal((await call('POST', '/api/series', newSeries(), proxied)).status, 200);
});

// Pages

test('a page arrives as plain text with its own charset and final address', async (t) => {
  const shiftJis = Buffer.concat([Buffer.from('<meta charset="Shift_JIS"><title>'), Buffer.from([0x96, 0x9f, 0x89, 0xe6])]);
  let seen;
  const { page, site, hops } = await startWithSite(t, (req, res) => {
    seen = req.headers;
    if (req.url === '/old') res.writeHead(302, { location: '/new#top', 'set-cookie': 'a=b' }).end();
    else res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'a=b', 'x-other': '1' }).end(shiftJis);
  });
  const response = await page(`${site}/old`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=shift_jis');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-final-url'), `${site}/new`);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('x-other'), null);
  const body = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(body, shiftJis);
  assert.ok(new TextDecoder('shift_jis').decode(body).endsWith('漫画'));
  assert.match(seen['user-agent'], /Mozilla/);
  assert.equal(seen.cookie, undefined);
  assert.deepEqual(hops.map((hop) => hop.addresses), [[publicAddress], [publicAddress]]);
});

test('compressed pages are unpacked', async (t) => {
  const html = `<p>${'pages '.repeat(1000)}`;
  const packers = {
    gzip: zlib.gzipSync, br: zlib.brotliCompressSync, deflate: zlib.deflateSync, raw: zlib.deflateRawSync,
  };
  const { page, site } = await startWithSite(t, (req, res) => {
    const name = req.url.slice(1);
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': name === 'raw' ? 'deflate' : name });
    res.end(packers[name](html));
  });
  for (const name of Object.keys(packers)) assert.equal(await (await page(`${site}/${name}`)).text(), html, name);
});

test('page size is limited, also after unpacking', async (t) => {
  const tooBig = Buffer.alloc(8 * 1024 * 1024 + 1, 'a');
  const { page, site } = await startWithSite(t, (req, res) => {
    if (req.url === '/bomb') res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync(tooBig));
    else if (req.url === '/fits') res.end(tooBig.subarray(1));
    else res.end(tooBig);
  });
  await fails(await page(`${site}/plain`), 424, 'unreachable');
  await fails(await page(`${site}/bomb`), 424, 'unreachable');
  assert.equal((await page(`${site}/fits`)).status, 200);
});

test('answers from the site become the agreed errors', async (t) => {
  const { page, site } = await startWithSite(t, (req, res) => {
    if (req.url === '/hangup') req.socket.destroy();
    else if (req.url === '/cut') { res.writeHead(200, { 'content-length': 100 }); res.write('x'); setTimeout(() => res.destroy(), 20); }
    else if (req.url === '/pdf') res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF');
    else res.writeHead(Number(req.url.slice(1))).end();
  });
  for (const status of [404, 410]) await fails(await page(`${site}/${status}`), 404, 'not-found');
  for (const status of [401, 403, 429, 503]) await fails(await page(`${site}/${status}`), 403, 'blocked');
  for (const path of ['500', 'hangup', 'cut']) await fails(await page(`${site}/${path}`), 424, 'unreachable');
  await fails(await page(`${site}/pdf`), 400, 'bad-link');
});

test('a silent or endless site is given up on', async (t) => {
  const { page, site } = await startWithSite(t, (req, res) => {
    if (req.url === '/drip') {
      const timer = setInterval(() => res.write('x'), 20);
      res.on('close', () => clearInterval(timer));
    }
  }, { timeoutMs: 200 });
  await fails(await page(`${site}/silent`), 424, 'unreachable');
  await fails(await page(`${site}/drip`), 424, 'unreachable');
});

// Private networks

test('links that are not plain web links are refused', async (t) => {
  const { page, call, hops } = await startWithSite(t, (req, res) => res.end());
  for (const link of [
    '', 'nonsense', 'ftp://comics.test/', 'file:///etc/passwd', 'data:text/html,x', 'javascript:1',
    'http://user:pass@comics.test/', `https://comics.test/${'a'.repeat(5000)}`,
  ]) {
    await fails(await page(link), 400, 'bad-link');
  }
  await fails(await call('GET', '/api/page'), 400, 'bad-link');
  assert.equal(hops.length, 0);
});

test('private hosts are refused before any connection', async (t) => {
  const { page, hops } = await startWithSite(t, (req, res) => res.end('x'));
  for (const host of [
    '127.0.0.1', '2130706433', '0177.0.0.1', '0x7f.1', '0', '10.1.2.3', '169.254.169.254', '100.64.0.1',
    '[::1]', '[::]', '[fd00:ec2::254]', '[fe80::1]', '[::ffff:127.0.0.1]', '[64:ff9b::a9fe:a9fe]',
  ]) {
    await fails(await page(`http://${host}/`), 400, 'bad-link');
  }
  assert.equal(hops.length, 0);
});

test('names are refused when any of their addresses is private', async (t) => {
  const answers = {
    'inside.test': [{ address: '192.168.1.1', family: 4 }],
    'mixed.test': [publicAddress, { address: '127.0.0.1', family: 4 }],
    'mixed6.test': [publicAddress, { address: '::ffff:10.0.0.1', family: 6 }],
  };
  const { page, hops } = await startWithSite(t, (req, res) => res.end(), {
    lookup: async (host) => {
      if (!answers[host]) throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
      return answers[host];
    },
  });
  for (const host of Object.keys(answers)) await fails(await page(`https://${host}/`), 400, 'bad-link');
  await fails(await page('https://missing.test/'), 424, 'unreachable');
  assert.equal(hops.length, 0);
});

test('every redirect is checked again', async (t) => {
  let reachedInside = false;
  const { page, site, hops } = await startWithSite(t, (req, res) => {
    const target = decodeURIComponent(req.url.slice(1));
    if (req.url === '/secret') reachedInside = true;
    res.writeHead(302, { location: target }).end();
  }, {
    lookup: async (host) => [host === 'rebound.test' ? { address: '127.0.0.1', family: 4 } : publicAddress],
  });
  for (const target of [
    'http://127.0.0.1/secret', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/secret',
    'http://rebound.test/secret', '//10.0.0.1/secret', 'file:///etc/passwd',
  ]) {
    hops.length = 0;
    await fails(await page(`${site}/${encodeURIComponent(target)}`), 400, 'bad-link');
    assert.equal(hops.length, 1, 'only the first hop was made');
  }
  assert.equal(reachedInside, false);
});

test('the real transport connects to the checked address and nothing else', async (t) => {
  // The name does not exist, so an answer proves that the given address was used.
  const port = await listen(t, http.createServer((req, res) => res.end(req.headers.host)));
  const { body } = await pinnedFetch(`http://no-such-name.invalid:${port}/`, {
    headers: {}, timeoutMs: 1000, addresses: [{ address: '127.0.0.1', family: 4 }],
  });
  let text = '';
  for await (const chunk of body) text += chunk;
  assert.equal(text, `no-such-name.invalid:${port}`);
});

test('five redirects are followed, a sixth is not', async (t) => {
  const { page, site } = await startWithSite(t, (req, res) => {
    const left = Number(req.url.slice(1));
    if (left) res.writeHead(302, { location: `/${left - 1}` }).end();
    else res.end('done');
  });
  assert.equal(await (await page(`${site}/5`)).text(), 'done');
  await fails(await page(`${site}/6`), 424, 'unreachable');
});

test('a redirect to an unescaped UTF-8 path is understood', async (t) => {
  const { page, site } = await startWithSite(t, (req, res) => {
    if (req.url === '/') res.writeHead(301, { location: Buffer.from('/漫画').toString('latin1') }).end();
    else res.end(decodeURIComponent(req.url));
  });
  assert.equal(await (await page(`${site}/`)).text(), '/漫画');
});

// Library

test('a series is created, refreshed, changed and deleted', async (t) => {
  const { call } = await start(t);
  const created = await call('POST', '/api/series', newSeries());
  assert.equal(created.status, 201);
  const series = await created.json();
  assert.deepEqual(series, {
    ...newSeries(), id: series.id, offset: 0, chapterCount: 2, addedAt: series.addedAt, changedAt: series.addedAt,
    lastReadAt: null, last: null, progress: [],
  });
  const path = `/api/series/${series.id}`;

  const changed = await (await call('PATCH', path, { mode: 'strip', direction: 'ltr', offset: 1 })).json();
  assert.deepEqual([changed.mode, changed.direction, changed.offset, changed.title], ['strip', 'ltr', 1, 'Heaps']);
  assert.equal((await call('PUT', `${path}/progress`, { chapterUrl: chapter(1).url, page: 3, pageCount: 9 })).status, 204);

  const again = await call('POST', '/api/series', newSeries({ title: 'Heaps!', chapters: [chapter(1), chapter(2), chapter(2), chapter(3)] }));
  assert.equal(again.status, 200);
  const refreshed = await again.json();
  assert.equal(refreshed.id, series.id);
  assert.deepEqual([refreshed.title, refreshed.mode, refreshed.offset, refreshed.chapterCount], ['Heaps', 'strip', 1, 3]);
  assert.equal(refreshed.last.page, 3);

  const empty = await (await call('POST', '/api/series', newSeries({ chapters: [], coverUrl: null }))).json();
  assert.equal(empty.chapterCount, 3);
  assert.equal(empty.coverUrl, newSeries().coverUrl);

  assert.deepEqual(await (await call('GET', path)).json(), empty);
  assert.equal((await call('DELETE', path)).status, 204);
  for (const [method, suffix, body] of [
    ['GET', ''], ['DELETE', ''], ['PATCH', '', {}], ['PUT', '/progress', { chapterUrl: 'https://a.test/', page: 0, pageCount: 1 }],
  ]) await fails(await call(method, path + suffix, body), 404, 'not-found');
  assert.deepEqual(await (await call('GET', '/api/series')).json(), { series: [], kept: 'none' });
});

test('the list starts with what was read or added last', async (t) => {
  const { call } = await start(t);
  const ids = {};
  for (const title of ['A', 'B', 'C']) {
    const input = newSeries({ title, sourceUrl: `https://comics.test/${title}` });
    ids[title] = (await (await call('POST', '/api/series', input)).json()).id;
  }
  const list = async () => (await (await call('GET', '/api/series')).json()).series;
  assert.deepEqual((await list()).map((s) => s.title), ['C', 'B', 'A']);
  for (const n of [1, 2]) {
    await call('PUT', `/api/series/${ids.A}/progress`, { chapterUrl: chapter(n).url, page: n, pageCount: 5 });
  }
  const [first, ...rest] = await list();
  assert.deepEqual(rest.map((s) => s.title), ['C', 'B']);
  assert.equal(first.title, 'A');
  assert.equal(first.last.chapterUrl, chapter(2).url);
  assert.equal(first.lastReadAt, first.last.updatedAt);
  assert.equal(first.chapters, undefined);
});

test('a finished chapter stays finished when read again', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('POST', '/api/series', newSeries())).json();
  const read = async (page) => {
    await call('PUT', `/api/series/${id}/progress`, { chapterUrl: chapter(1).url, page, pageCount: 5 });
    const { page: saved, finished } = (await (await call('GET', `/api/series/${id}`)).json()).last;
    return [saved, finished];
  };
  assert.deepEqual(await read(3), [3, false]);
  assert.deepEqual(await read(4), [4, true]);
  assert.deepEqual(await read(0), [0, true]);
});

test('bad input is refused', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('POST', '/api/series', newSeries())).json();
  const bad = (method, path, body) => call(method, path, body).then((r) => fails(r, 400, 'bad-request'));
  for (const extra of [
    { sourceUrl: 'javascript:alert(1)' }, { sourceUrl: 5 }, { title: '' }, { title: 'a\0b' }, { sourceUrl: `https://a.test/${'\u00e9'.repeat(1000)}` }, { title: null },
    { coverUrl: 'data:image/png,x' }, { mode: 'scroll' }, { direction: 'up' }, { offset: 2 }, { chapters: null },
    { chapters: [{ ...chapter(1), url: 'ftp://a.test' }] }, { chapters: [{ ...chapter(1), number: '1' }] },
    { chapters: Array.from({ length: 10_001 }, (_, i) => chapter(i)) },
  ]) await bad('POST', '/api/series', newSeries(extra));
  for (const body of ['{', 'null', '[]', '"x"']) await bad('POST', '/api/series', body);
  for (const body of [{ title: ' ' }, { mode: null }, { offset: true }, { coverUrl: 'x' }]) await bad('PATCH', `/api/series/${id}`, body);
  for (const extra of [{ page: -1 }, { page: 5 }, { page: 1.5 }, { page: '1' }, { pageCount: 0 }, { chapterUrl: 'x' }]) {
    await bad('PUT', `/api/series/${id}/progress`, { chapterUrl: chapter(1).url, page: 0, pageCount: 5, ...extra });
  }
  await fails(await call('POST', '/api/series', `"${'x'.repeat(4 * 1024 * 1024)}"`), 413, 'too-large');
  await fails(await call('POST', '/api/import', `"${'x'.repeat(20 * 1024 * 1024)}"`), 413, 'too-large');
  await bad('POST', '/api/import', `"${'x'.repeat(5 * 1024 * 1024)}"`);
});

test('ten thousand chapters are fine', async (t) => {
  const { call } = await start(t);
  const chapters = Array.from({ length: 10_000 }, (_, i) => chapter(i));
  const saved = await (await call('POST', '/api/series', newSeries({ chapters }))).json();
  assert.deepEqual(saved.chapters, chapters);
});

test('the library moves to another server through export and import', async (t) => {
  const [from, to] = [await start(t), await start(t)];
  const { id } = await (await from.call('POST', '/api/series', newSeries())).json();
  await from.call('POST', '/api/series', newSeries({ sourceUrl: 'https://comics.test/other', coverUrl: null }));
  await from.call('PATCH', `/api/series/${id}`, { offset: 1 });
  await from.call('PUT', `/api/series/${id}/progress`, { chapterUrl: chapter(1).url, page: 4, pageCount: 5 });

  const download = await from.call('GET', '/api/export');
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="panel-reader-[\d-]+\.json"$/);
  const file = await download.json();
  assert.equal(file.version, 1);

  const withoutIds = ({ series }) => series.map(({ id: _, ...rest }) => rest);
  for (let i = 0; i < 2; i += 1) { // the second time changes nothing
    assert.deepEqual(await (await to.call('POST', '/api/import', file)).json(), { imported: 2 });
    assert.deepEqual(withoutIds(await (await to.call('GET', '/api/export')).json()), withoutIds(file));
  }
});

test('on import the newer progress wins and finished is kept', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('POST', '/api/series', newSeries())).json();
  for (const n of [1, 2]) await call('PUT', `/api/series/${id}/progress`, { chapterUrl: chapter(n).url, page: 2, pageCount: 9 });
  const file = await (await call('GET', '/api/export')).json();
  const [series] = file.series;
  Object.assign(series, { title: 'Other', mode: 'strip', lastReadAt: '2099-01-01T00:00:00.000Z' });
  const entry = (n) => series.progress.find((p) => p.chapterUrl === chapter(n).url);
  Object.assign(entry(1), { page: 5, updatedAt: '2099-01-01T00:00:00Z' });
  Object.assign(entry(2), { page: 8, finished: true, updatedAt: '2020-01-01T00:00:00.000Z' });
  await call('POST', '/api/import', file);

  const merged = await (await call('GET', `/api/series/${id}`)).json();
  const result = (n) => merged.progress.find((p) => p.chapterUrl === chapter(n).url);
  assert.deepEqual([result(1).page, result(1).updatedAt], [5, '2099-01-01T00:00:00.000Z']);
  assert.deepEqual([result(2).page, result(2).finished], [2, true]);
  assert.deepEqual([merged.title, merged.mode, merged.lastReadAt], ['Heaps', 'spread', '2099-01-01T00:00:00.000Z']);
});

test('a malformed import changes nothing', async (t) => {
  const { call } = await start(t);
  await call('POST', '/api/series', newSeries());
  const before = await (await call('GET', '/api/export')).json();
  const good = { ...before.series[0], sourceUrl: 'https://comics.test/new' };
  for (const file of [
    { series: [good] }, { version: 2, series: [good] }, { version: 1 }, [],
    { version: 1, series: [good, { ...good, mode: 'x' }] },
    { version: 1, series: [good, { ...good, addedAt: 'yesterday' }] },
    { version: 1, series: [good, { ...good, progress: [{ chapterUrl: 'https://a.test/', page: 9, pageCount: 2 }] }] },
  ]) await fails(await call('POST', '/api/import', file), 400, 'bad-request');
  assert.deepEqual(await (await call('GET', '/api/export')).json(), before);
});

// Files

async function startWithFiles(t) {
  const dir = await tempDir(t);
  const publicDir = join(dir, 'public');
  await mkdir(join(publicDir, 'js'), { recursive: true });
  await writeFile(join(dir, 'secret.txt'), 'secret');
  await mkdir(join(dir, 'public-other'));
  await writeFile(join(dir, 'public-other', 'secret.txt'), 'secret');
  await writeFile(join(publicDir, '.hidden.txt'), 'secret');
  await writeFile(join(publicDir, 'index.html'), '<title>home</title>');
  await writeFile(join(publicDir, 'js', 'main.js'), 'export {};');
  return start(t, { publicDir });
}

test('files are served with type, policy and ETag', async (t) => {
  const { base } = await startWithFiles(t);
  const script = await fetch(`${base}/js/main.js?v=1`);
  assert.equal(await script.text(), 'export {};');
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');

  const headers = { 'if-none-match': script.headers.get('etag') };
  const same = await fetch(`${base}/js/main.js`, { headers });
  assert.equal(same.status, 304);
  assert.equal(await same.text(), '');

  const head = await fetch(`${base}/js/main.js`, { method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(await head.text(), '');

  const home = await fetch(`${base}/`);
  const policy = home.headers.get('content-security-policy');
  assert.match(policy, /script-src 'self'.*img-src \* data: blob:.*connect-src 'self'.*frame-ancestors 'none'/);
  assert.ok(!policy.includes('unsafe'));
  assert.equal(home.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(home.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
});

test('any other path gets index.html, and nothing outside public is reachable', async (t) => {
  const { port, base } = await startWithFiles(t);
  for (const path of ['/s/abc', '/s/abc/read?c=https://a.test/x.png&p=2', '/missing.js', '/js', '/js/']) {
    assert.equal(await (await fetch(base + path)).text(), '<title>home</title>', path);
  }
  // Sent raw, because fetch tidies the path up before sending it.
  const raw = (path) => new Promise((resolve, reject) => {
    http.get({ port, path }, async (res) => {
      let body = '';
      for await (const chunk of res) body += chunk;
      resolve(body);
    }).on('error', reject);
  });
  for (const path of [
    '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/js/../../secret.txt', '/..%5csecret.txt',
    '/../public-other/secret.txt', '/%2e%2e%2fpublic-other%2fsecret.txt', '//etc/hosts', '/.hidden.txt', '/js/main.js%00.txt',
  ]) assert.equal(await raw(path), '<title>home</title>', path);
  assert.equal((await fetch(`${base}/%zz`)).status, 400);
});

test('a library put back on a wiped server keeps its links, settings and place', async (t) => {
  const before = await start(t);
  const { id } = await (await before.call('POST', '/api/series', newSeries())).json();
  const path = `/api/series/${id}`;
  await before.call('PATCH', path, { title: 'My name for it', mode: 'strip' });
  await before.call('PUT', `${path}/progress`, { chapterUrl: newSeries().chapters[0].url, page: 3, pageCount: 9 });
  const copy = await before.call('GET', '/api/export');
  const saved = await copy.json();

  const after = await start(t);
  const missing = await after.call('GET', path);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('x-library'), /^[0-9a-f]{16}$/);
  assert.notEqual(missing.headers.get('x-library'), copy.headers.get('x-library'));

  assert.equal((await after.call('POST', '/api/import', saved)).status, 200);
  assert.deepEqual(await (await after.call('GET', path)).json(), saved.series[0]);
});

test('the library id survives a restart and is not told to strangers', async (t) => {
  const dataDir = await tempDir(t);
  const first = await start(t, { dataDir });
  const second = await start(t, { dataDir });
  const idOf = async (app) => (await app.call('GET', '/api/session')).headers.get('x-library');
  assert.equal(await idOf(first), await idOf(second));
  assert.equal((await fetch(`${first.base}/api/session`)).headers.get('x-library'), null);
});

test('progress sent late does not replace newer reading', async (t) => {
  const { call } = await start(t);
  const { id } = await (await call('POST', '/api/series', newSeries())).json();
  const put = (n, page, updatedAt) => call('PUT', `/api/series/${id}/progress`, { chapterUrl: chapter(n).url, page, pageCount: 20, updatedAt });
  await put(1, 18, '2026-05-01T10:00:00.000Z');
  await put(2, 4, '2026-05-01T11:00:00.000Z');
  assert.equal((await put(1, 5, '2026-05-01T09:00:00.000Z')).status, 204);
  const { last, progress, lastReadAt } = await (await call('GET', `/api/series/${id}`)).json();
  assert.deepEqual([last.chapterUrl, last.page, lastReadAt], [chapter(2).url, 4, '2026-05-01T11:00:00.000Z']);
  assert.equal(progress.find(({ chapterUrl }) => chapterUrl === chapter(1).url).page, 18);

  await put(1, 7, '2999-01-01T00:00:00.000Z');
  assert.ok((await (await call('GET', `/api/series/${id}`)).json()).last.updatedAt <= new Date(Date.now() + 1000).toISOString());
});

test('after a wipe an older device neither undoes settings nor brings back what was removed', async (t) => {
  const before = await start(t);
  const make = async (title) => (await (await before.call('POST', '/api/series', newSeries({ title, sourceUrl: `https://comics.test/${title}` }))).json()).id;
  const [x, y] = [await make('x'), await make('y')];
  const old = await (await before.call('GET', '/api/export')).json();
  await before.call('DELETE', `/api/series/${x}`);
  await before.call('PATCH', `/api/series/${y}`, { title: 'Better name', mode: 'strip' });
  const recent = await (await before.call('GET', '/api/export')).json();

  for (const order of [[old, recent], [recent, old]]) {
    const after = await start(t);
    for (const copy of order) assert.equal((await after.call('POST', '/api/import', copy)).status, 200);
    const { series } = await (await after.call('GET', '/api/series')).json();
    assert.deepEqual(series.map(({ title, mode }) => [title, mode]), [['Better name', 'strip']]);
    const back = await (await after.call('POST', '/api/series', newSeries({ title: 'x', sourceUrl: 'https://comics.test/x' }))).json();
    await after.call('POST', '/api/import', recent);
    assert.equal((await after.call('GET', `/api/series/${back.id}`)).status, 200, 'adding it again counts');
  }
});

test('whatever is accepted can be exported and imported again', async (t) => {
  const { call } = await start(t);
  const long = newSeries({ title: 't'.repeat(3000), chapters: [{ ...chapter(1), label: 'l'.repeat(3000) }] });
  assert.equal((await call('POST', '/api/series', long)).status, 201);
  const copy = await (await call('GET', '/api/export')).json();
  assert.equal((await (await start(t)).call('POST', '/api/import', copy)).status, 200);
});

test('what is sent for each site is logged, without saying what was read', async (t) => {
  const lines = [];
  const usage = createUsage({ write: (line) => lines.push(line) });
  const { page, site } = await startWithSite(t, (req, res) => {
    if (req.url === '/gone') res.writeHead(404).end();
    else res.setHeader('content-type', 'text/html').end('<p>twelve</p>'.repeat(1000));
  }, { usage });
  let sent = 0;
  for (const path of ['secret-chapter', 'secret-chapter', 'gone']) {
    const response = await page(`${site}/${path}`);
    if (response.ok) sent += Number(response.headers.get('content-length'));
    await response.arrayBuffer();
  }
  usage.flush();
  assert.deepEqual(lines.map((line) => JSON.parse(line.replace(/^usage /, ''))), [
    { site: 'comics.test', pages: 2, bytes: sent },
  ]);
  assert.ok(sent < 1000, 'pages are sent compressed');
  assert.ok(!lines.join().includes('secret'));
  usage.flush();
  assert.equal(lines.length, 1, 'nothing is counted twice');
});

// Visitors

const read = (base, url, headers = {}) => fetch(`${base}/api/page?url=${encodeURIComponent(url)}`, { headers });
const askLink = (base, body, headers = {}) => fetch(`${base}/api/links`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const passFor = async (base, url, headers) => (await (await askLink(base, { url, keep: true }, headers)).json()).pass;

test('a visitor reads the site a pass is for and no other, and learns nothing of the library', async (t) => {
  const { base, site } = await startWithSite(t, (req, res) => res.end('<p>hello</p>'));
  await fails(await read(base, site), 403, 'no-pass');
  const pass = await passFor(base, site);
  const response = await read(base, `${site}/chapter/2`, { 'x-pass': pass });
  assert.equal(await response.text(), '<p>hello</p>');
  assert.equal(response.headers.get('x-library'), null);
  await fails(await read(base, 'https://other.test/', { 'x-pass': pass }), 403, 'no-pass');
  const [until, host, signature] = pass.split('|');
  assert.ok(Math.abs(Number(until) - Date.now() - 7 * 24 * 60 * 60 * 1000) < 5000);
  for (const forged of [`${Number(until) + 1}|${host}|${signature}`, `${until}|other.test|${signature}`, `${until}|${host}|`, 'x', '||']) {
    await fails(await read(base, host === 'x' ? site : 'https://other.test/', { 'x-pass': forged }), 403, 'no-pass');
    await fails(await read(base, site, { 'x-pass': forged }), 403, 'no-pass');
  }
});

test('three new links a day for one connection, whatever window or header', async (t) => {
  const { base, site } = await startWithSite(t, (req, res) => res.end('x'));
  const from = (address, more) => ({ 'cf-connecting-ip': address, ...more });
  for (let i = 0; i < 3; i += 1) assert.equal((await askLink(base, { url: site, keep: true }, from('1.1.1.1'))).status, 200);
  await fails(await askLink(base, { url: site, keep: true }, from('1.1.1.1', { 'x-forwarded-for': '7.7.7.7' })), 429, 'links-used');
  assert.equal((await askLink(base, { url: site, keep: true }, from('2.2.2.2'))).status, 200);
  for (let i = 0; i < 10; i += 1) assert.equal((await askLink(base, { url: site }, from('1.1.1.1'))).status, 200, 'looking is not keeping');
  await fails(await askLink(base, { url: site }, from('1.1.1.1')), 429, 'tries-used');
  await fails(await askLink(base, { url: 'nonsense' }), 400, 'bad-link');
  await fails(await askLink(base, { url: site }, { origin: 'https://evil.test' }), 403, 'foreign-origin');
});

test('visitors see what the owner reads, without when or which page, and cannot change it', async (t) => {
  const { base, call, site } = await startWithSite(t, (req, res) => res.end('x'));
  const make = async (name) => (await (await call('POST', '/api/series', newSeries({ sourceUrl: `${site}/${name}`, title: name }))).json()).id;
  const reading = await make('reading');
  const unread = await make('unread');
  await fails(await read(base, site), 403, 'no-pass');
  await call('PUT', `/api/series/${reading}/progress`, { chapterUrl: chapter(2).url, page: 4, pageCount: 20 });
  const { series } = await (await fetch(`${base}/api/picks`)).json();
  assert.deepEqual(series.map(({ title }) => title), ['reading']);
  assert.deepEqual(series[0].at, chapter(2));
  const keys = ['at', 'chapterCount', 'coverUrl', 'direction', 'id', 'mode', 'offset', 'sourceUrl', 'title'];
  assert.deepEqual(Object.keys(series[0]).sort(), keys);
  const full = await (await fetch(`${base}/api/picks/${reading}`)).json();
  assert.deepEqual(Object.keys(full).sort(), [...keys, 'chapters'].sort());
  assert.equal(full.chapters.length, 2);
  await fails(await fetch(`${base}/api/picks/${unread}`), 404, 'not-found');
  for (const [method, path] of [['PUT', `/api/series/${reading}/progress`], ['DELETE', `/api/series/${reading}`], ['DELETE', `/api/picks/${reading}`]]) {
    assert.equal((await fetch(base + path, { method })).status, 401, `${method} ${path}`);
  }
  assert.equal((await read(base, `${site}/c/1`)).status, 200, 'its site needs no pass');
});

test('visitors wait once they ask too much, the owner does not', async (t) => {
  const { base, site, page } = await startWithSite(t, (req, res) => res.end('x'.repeat(100)), {
    allowance: createAllowance({ burst: 2 }),
  });
  const pass = await passFor(base, site);
  const visit = (address) => read(base, site, { 'x-pass': pass, 'x-forwarded-for': address });
  for (let i = 0; i < 2; i += 1) assert.equal((await visit('1.1.1.1')).status, 200);
  await fails(await visit('1.1.1.1'), 429, 'slow-down');
  assert.equal((await visit('2.2.2.2, 1.1.1.1')).status, 200, 'another visitor is not held up');
  assert.equal((await page(site)).status, 200);
});

test('when the day is used up visitors stop, the owner goes on', async (t) => {
  const { base, site, page } = await startWithSite(t, (req, res) => res.end('x'), {
    allowance: createAllowance({ bytesPerDay: 1 }),
  });
  const pass = await passFor(base, site);
  assert.equal((await read(base, site, { 'x-pass': pass })).status, 200);
  await fails(await read(base, site, { 'x-pass': pass }), 429, 'busy-today');
  await fails(await askLink(base, { url: site }), 429, 'busy-today');
  assert.equal((await page(site)).status, 200);
});
