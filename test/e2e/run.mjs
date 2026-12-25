// Drives the whole app in the installed Chrome. No request leaves this computer: pages come
// from the fixtures and every comic image is drawn here. Screenshots go to test/output/.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { chromium, devices } from 'playwright-core';
import { createApp } from '../../server/app.js';
import { fakeGitHub } from '../fake-github.js';

const passcode = 'only-for-this-test-run';
const output = new URL('../output/', import.meta.url).pathname;
const fixture = (name) => readFile(new URL(`../fixtures/${name}.html`, import.meta.url));
const chapterOne = 'https://readkagura.com/manga/kagurabachi-chapter-1-mission/';
const pages = new Map([
  [chapterOne, await fixture('kagura-chapter')],
  ['https://readkagura.com/manga/kagurabachi-chapter-2-heaps/', await fixture('kagura-chapter')],
  ['https://readkagura.com/', await fixture('kagura-series')],
  ['https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html', await fixture('peppercarrot-chapter')],
  ['https://www.peppercarrot.com/en/webcomics/peppercarrot.html', await fixture('peppercarrot-series')],
]);

const drawing = (width, height, text) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#f4f1ea"/><rect x="24" y="24" width="${width - 48}" height="${height - 48}" fill="none" stroke="#222" stroke-width="6"/>
  <text x="50%" y="50%" font-family="sans-serif" font-size="150" text-anchor="middle" fill="#222">${text}</text></svg>`;

/** A valid grey PNG, for the images that arrive through the server. */
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 0xaa);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

async function startServer(port = 0, vault = undefined) {
  const dataDir = await mkdtemp(join(tmpdir(), 'panel-reader-e2e-'));
  const proxied = [];
  const server = createApp({
    passcode,
    dataDir,
    vault,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async (url) => {
      if (pages.has(url)) return new Response(pages.get(url), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      if (/\.(jpe?g|png)$/i.test(url)) {
        proxied.push(url);
        return new Response(png(784, 1145), { headers: { 'content-type': 'image/png' } });
      }
      return new Response('', { status: 404 });
    },
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    proxied,
    port: server.address().port,
    base: `http://127.0.0.1:${server.address().port}`,
    async stop() {
      server.close();
      server.closeAllConnections();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

const browser = await chromium.launch({ channel: 'chrome' });

async function visit(options, { refuse = () => false } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (refuse(name)) return route.abort();
    const wide = ['03.jpg', '48.jpg', '49.jpg'].includes(name);
    return route.fulfill({ contentType: 'image/svg+xml', body: drawing(wide ? 1568 : 784, 1145, name.replace(/\..*/, '')) });
  });
  return { context, page, problems };
}

const pageInAddress = (page) => Number(new URL(page.url()).searchParams.get('p'));
const until = (page, number) => page.waitForFunction(
  (wanted) => Number(new URLSearchParams(location.search).get('p')) === wanted, number);
const shot = (page, name) => page.screenshot({ path: join(output, `${name}.png`) });

async function paste(page, base, link) {
  await page.goto(`${base}/#key=${passcode}`);
  await page.getByRole('textbox').first().fill(link);
  await page.keyboard.press('Enter');
}

const scenarios = {
  async 'a series is taken off the shelf, brought back, and taken off for good'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ ...devices['iPhone 13'], defaultBrowserType: undefined });
    const first = page.getByRole('button', { name: /^Remove / });
    const listed = () => page.evaluate(async () => (await (await fetch('/api/series')).json()).series.length);
    try {
      await paste(page, server.base, chapterOne);
      await page.locator('.reader img').first().waitFor();
      await page.goto(`${server.base}/`);
      await first.click();
      await page.getByText('Nothing filed yet').waitFor();
      await page.waitForTimeout(400);
      await shot(page, 'removed-undo');
      assert.equal(await listed(), 1, 'the server is not told yet');
      await page.getByRole('button', { name: 'Undo' }).click();
      await page.getByText('Continue').first().waitFor();
      await first.click();
      await page.getByText('Nothing filed yet').waitFor();
      const told = page.waitForResponse((response) => response.request().method() === 'DELETE');
      await page.goto(`${server.base}/nowhere`);       // leaving makes it final
      await told.catch(() => {});
      await page.goto(`${server.base}/`);
      await page.getByText('Nothing filed yet').waitFor();
      assert.equal(await listed(), 0);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a chapter link opens a right-to-left spread and is remembered'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${server.base}/`);
      await page.getByLabel('Passcode').fill('not it');
      await page.getByRole('button', { name: 'Open' }).click();
      await page.getByRole('alert').filter({ hasText: /\w/ }).waitFor();
      await shot(page, 'passcode-wrong');
      await paste(page, server.base, chapterOne);
      await page.waitForURL(/\/read\?/);
      assert.ok(!page.url().includes('key='));
      await page.locator('.reader img').first().waitFor();
      await page.keyboard.press('ArrowLeft');          // forward in a manga; 03 is a double page
      await until(page, 2);
      await page.waitForTimeout(500);
      await shot(page, 'reader-double-page');
      await page.keyboard.press('ArrowLeft');
      await until(page, 4);
      await page.waitForTimeout(500);
      await shot(page, 'reader-spread');
      await page.waitForTimeout(1300);                 // the reader saves after a second
      await page.goBack();
      await page.getByText('Continue').first().waitFor();
      await shot(page, 'library');
      await page.getByText('Continue').first().click();
      await until(page, 4);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'the last page leads on to the next chapter'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 1440, height: 900 } });
    try {
      await paste(page, server.base, chapterOne);
      await page.locator('.reader img').first().waitFor();
      await page.keyboard.press('End');
      await until(page, 52);
      await page.keyboard.press('ArrowLeft');
      await page.getByRole('button', { name: 'Next chapter' }).filter({ hasText: 'Next chapter' }).waitFor();
      await page.waitForTimeout(400);
      await shot(page, 'reader-end-card');
      await page.keyboard.press('ArrowLeft');
      await page.waitForURL(/chapter-2-heaps/);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a series link opens 146 chapters, and a refused image comes through the server'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 820, height: 1180 } }, { refuse: (name) => name === '01.jpg' });
    try {
      await paste(page, server.base, 'readkagura.com');
      await page.waitForURL(/\/s\/[0-9a-f]{16}$/);
      await page.getByText('Mission').first().waitFor();
      await shot(page, 'series');
      assert.ok(/\b146\b/.test(await page.locator('main').innerText()), 'the page says 146 chapters');
      await page.getByText('Start reading').first().click();
      await page.waitForURL(/\/read/);
      await page.waitForFunction(() => [...document.querySelectorAll('.reader img')]
        .some((img) => img.src.includes('/api/image') && img.naturalWidth === 784));
      assert.equal(server.proxied.length, 1);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a wiped server gets the library back while reading on a phone'() {
    let server = await startServer();
    const { defaultBrowserType, ...phone } = devices['iPhone 13'];
    const { page, problems, context } = await visit(phone);
    try {
      await paste(page, server.base, chapterOne);
      await page.locator('.reader img').first().waitFor();
      const { width, height } = page.viewportSize();
      await page.touchscreen.tap(width * 0.08, height / 2);
      await until(page, 2);
      await page.waitForTimeout(1500);
      const { port } = server;
      await server.stop();
      server = await startServer(port);
      await page.touchscreen.tap(width * 0.08, height / 2);
      await until(page, 3);
      await page.touchscreen.tap(width / 2, height / 2);
      await page.waitForTimeout(500);
      await shot(page, 'phone-controls');
      await page.waitForTimeout(1300);
      await page.goto(`${server.base}/`);
      await page.getByText('Kagurabachi').first().waitFor();
      await shot(page, 'phone-library');
      await page.getByText('Continue').first().click();
      await until(page, 3);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a restarted server and a new private window still have the library and the place'() {
    const github = fakeGitHub();
    const { defaultBrowserType, ...phone } = devices['iPhone 13'];
    let server = await startServer(0, github.place());
    const before = await visit(phone);
    let after;
    try {
      await paste(before.page, server.base, chapterOne);
      await before.page.locator('.reader img').first().waitFor();
      const { width, height } = before.page.viewportSize();
      await before.page.touchscreen.tap(width * 0.08, height / 2);
      await until(before.page, 2);
      await before.page.waitForTimeout(1500);
      await before.context.close();                    // closing a private window deletes everything
      await server.stop();
      server = await startServer(0, github.place());
      after = await visit(phone);
      await after.page.goto(`${server.base}/#key=${passcode}`);
      await after.page.getByText('Kagurabachi').first().waitFor();
      await after.page.getByText('saved in your private GitHub repository').scrollIntoViewIfNeeded();
      await after.page.waitForTimeout(500);
      await shot(after.page, 'phone-new-private-window');
      await after.page.getByText('Continue').first().click();
      await until(after.page, 2);
      assert.deepEqual([...before.problems, ...after.problems], []);
    } finally { await before.context.close(); await after?.context.close(); await server.stop(); }
  },

  async 'a comic without declared sizes reads left to right, and scrolls when asked'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 1440, height: 900 } });
    try {
      await paste(page, server.base, 'https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html');
      await page.locator('.reader img').first().waitFor();
      await page.keyboard.press('ArrowRight');
      await until(page, 3);                            // pages 2 and 3 side by side
      await page.keyboard.press('m');
      await page.getByRole('button', { name: 'Settings' }).click();
      await shot(page, 'reader-settings');
      await page.getByRole('radio', { name: 'Scroll' }).click();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      assert.ok([2, 3].includes(pageInAddress(page)), 'changing the layout keeps the page');
      await page.mouse.move(720, 450);
      for (let i = 0; i < 6; i += 1) { await page.mouse.wheel(0, 600); await page.waitForTimeout(60); }
      await page.waitForFunction(() => Number(new URLSearchParams(location.search).get('p')) > 3);
      await shot(page, 'reader-scroll');
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },
};

await mkdir(output, { recursive: true });
const results = await Promise.all(Object.entries(scenarios).map(async ([name, run]) => {
  try {
    await run();
    return `ok      ${name}`;
  } catch (error) {
    process.exitCode = 1;
    return `FAILED  ${name}\n${error.stack}`;
  }
}));
console.log(results.join('\n'));
await browser.close();
