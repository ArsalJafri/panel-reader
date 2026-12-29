// Drives the whole app in the installed Chrome. No request leaves this computer: pages come
// from the fixtures and every comic image is drawn here. Screenshots go to test/output/.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  ['https://xkcd.com/archive/', await fixture('xkcd-series')],
  ['https://comics.example.com/series/glass-harbor/', await fixture('synthetic-ts-series')],
]);

const drawing = (width, height, text) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <rect width="100%" height="100%" fill="#f4f1ea"/><rect x="24" y="24" width="${width - 48}" height="${height - 48}" fill="none" stroke="#222" stroke-width="6"/>
  <text x="50%" y="50%" font-family="sans-serif" font-size="150" text-anchor="middle" fill="#222">${text}</text></svg>`;

async function startServer(port = 0, vault = undefined) {
  const dataDir = await mkdtemp(join(tmpdir(), 'panel-reader-e2e-'));
  const server = createApp({
    passcode,
    dataDir,
    vault,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async (url) => {
      if (pages.has(url)) return new Response(pages.get(url), { headers: { 'content-type': 'text/html; charset=utf-8' } });
      return new Response('', { status: 404 });
    },
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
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

/** Opens a link as a visitor, or as the owner. */
async function paste(page, base, link, { asOwner = false } = {}) {
  await page.goto(asOwner ? `${base}/#key=${passcode}` : `${base}/`);
  if (asOwner) await page.getByRole('button', { name: 'Sign out' }).waitFor();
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
      await paste(page, server.base, chapterOne, { asOwner: true });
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
      await paste(page, server.base, chapterOne);
      await page.waitForURL(/\/read\?/);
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
      await page.reload();
      await page.getByText('kept in this browser only').waitFor();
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

  async 'a series link opens 146 chapters, and a refused image leads to its own page'() {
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
      await page.getByText('Page 1 didn’t load').waitFor();
      assert.equal(await page.getByRole('link', { name: 'Open the original page' }).getAttribute('href'), chapterOne);
      await page.waitForTimeout(400);
      await shot(page, 'reader-refused-image');
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a wiped server gets the library back while reading on a phone'() {
    let server = await startServer();
    const { defaultBrowserType, ...phone } = devices['iPhone 13'];
    const { page, problems, context } = await visit(phone);
    try {
      await paste(page, server.base, chapterOne, { asOwner: true });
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
      await paste(before.page, server.base, chapterOne, { asOwner: true });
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

  async 'the owner and a visitor in one browser keep their own libraries'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 1440, height: 900 } });
    const pepper = 'https://www.peppercarrot.com/en/webcomics/peppercarrot.html';
    const kagura = page.getByRole('link', { name: 'Kagurabachi' }).first();
    try {
      await page.goto(`${server.base}/`);
      await page.getByText('Nothing filed yet').waitFor();
      await shot(page, 'visitor-first-visit');
      await paste(page, server.base, chapterOne);
      await page.waitForURL(/\/read\?/);

      await page.goto(`${server.base}/owner`);
      await page.getByLabel('Passcode').fill('not it');
      await page.getByRole('button', { name: 'Open' }).click();
      await page.getByRole('alert').filter({ hasText: /\w/ }).waitFor();
      await page.waitForTimeout(400);
      await shot(page, 'passcode-wrong');
      await page.getByLabel('Passcode').fill(passcode);
      await page.getByRole('button', { name: 'Open' }).click();
      await page.getByText('Nothing filed yet').waitFor();
      await page.getByRole('textbox').first().fill(pepper);
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/s\//);

      await page.goto(`${server.base}/`);
      await page.getByRole('button', { name: 'Sign out' }).waitFor();
      assert.equal(await kagura.count(), 0, 'the owner does not get what a visitor filed');
      await page.getByRole('button', { name: 'Sign out' }).click();
      await kagura.waitFor();
      assert.equal(await page.getByRole('link', { name: 'Pepper&Carrot' }).count(), 0, 'nor the visitor what the owner filed');
      assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 0);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a visitor reads what the owner reads, and the owner’s place stays'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ viewport: { width: 1440, height: 900 } });
    const json = { 'content-type': 'application/json' };
    try {
      const entered = await fetch(`${server.base}/api/session`, { method: 'POST', headers: json, body: JSON.stringify({ passcode }) });
      const cookie = entered.headers.get('set-cookie').split(';')[0];
      const owner = async (method, path, body) => (await fetch(server.base + path, { method, headers: { ...json, cookie }, body: body && JSON.stringify(body) }));
      const { id } = await (await owner('POST', '/api/series', {
        sourceUrl: 'https://readkagura.com/', title: 'Kagurabachi', coverUrl: 'https://readkagura.com/cover.jpg', mode: 'spread', direction: 'rtl',
        chapters: [{ url: chapterOne, label: 'Chapter 1: Mission', number: 1 }, { url: 'https://readkagura.com/manga/kagurabachi-chapter-2-heaps/', label: 'Chapter 2: Heaps', number: 2 }],
      })).json();
      await owner('PUT', `/api/series/${id}/progress`, { chapterUrl: chapterOne, page: 40, pageCount: 52 });
      const before = await (await owner('GET', `/api/series/${id}`)).json();

      await page.goto(`${server.base}/`);
      await page.getByRole('heading', { name: 'What I am currently reading' }).waitFor();
      await page.getByText('I am on Chapter 1').waitFor();
      await page.getByText('3 of 3 free').waitFor();
      assert.equal(await page.getByRole('button', { name: /^Remove / }).count(), 0);
      await page.waitForTimeout(900);
      await shot(page, 'visitor-shelf');
      await page.getByRole('link', { name: /^Start reading/ }).first().click();
      await until(page, 1);
      await page.locator('.reader img').first().waitFor();
      await page.keyboard.press('ArrowLeft');
      await until(page, 2);
      await page.waitForTimeout(1500);
      await page.goto(`${server.base}/`);
      await page.getByText('Page 2 of 52').waitFor();
      await page.getByText('3 of 3 free').waitFor();
      await page.goto(`${server.base}/s/${id}`);
      await page.getByText('Continue').first().waitFor();
      assert.equal(await page.getByRole('button', { name: 'Remove from library' }).count(), 0);
      await paste(page, server.base, 'https://readkagura.com/');
      await page.getByText('That link already exists! 144 new chapters added.').waitFor();
      await page.getByRole('heading', { name: '146 chapters' }).waitFor();
      await page.waitForTimeout(500);
      await shot(page, 'already-exists');
      await page.goto(`${server.base}/`);
      await page.getByText('3 of 3 free').waitFor();
      assert.deepEqual(await (await owner('GET', `/api/series/${id}`)).json(), before);
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
  },

  async 'a visitor has three places and three new links a day, in a private window too'() {
    const server = await startServer();
    const { defaultBrowserType, ...phone } = devices['iPhone 13'];
    const { page, problems, context } = await visit(phone);
    let other;
    try {
      for (const link of ['https://readkagura.com/', 'https://www.peppercarrot.com/en/webcomics/peppercarrot.html', 'https://xkcd.com/archive/']) {
        await paste(page, server.base, link);
        await page.waitForURL(/\/s\//);
      }
      await paste(page, server.base, 'https://comics.example.com/series/glass-harbor/');
      await page.getByText('You can keep 3 series here.').waitFor();
      await page.getByText('0 of 3 free').waitFor();
      assert.equal(await page.getByText('7 days left').count(), 3);
      await page.waitForTimeout(900);
      await page.screenshot({ path: join(output, 'phone-three-links.png'), fullPage: true });
      await page.getByRole('button', { name: /^Remove / }).first().click();
      await page.getByText('1 of 3 free').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('textbox').first().fill('https://comics.example.com/series/glass-harbor/');
      await page.getByRole('textbox').first().press('Enter');
      await page.getByText('That was the third new link today.').waitFor();
      other = await visit(phone);
      await paste(other.page, server.base, 'https://comics.example.com/series/glass-harbor/');
      await other.page.getByText('That was the third new link today.').waitFor();
      assert.deepEqual([...problems, ...other.problems], []);
    } finally { await context.close(); await other?.context.close(); await server.stop(); }
  },

  async 'a WEBTOON link says why it does not open'() {
    const server = await startServer();
    const { page, problems, context } = await visit({ ...devices['iPhone 13'], defaultBrowserType: undefined });
    try {
      await paste(page, server.base, 'https://www.webtoons.com/en/action/hero-killer/list?title_no=2745');
      await page.getByText('We cannot open WEBTOON links yet.').waitFor();
      await page.waitForTimeout(400);
      await shot(page, 'phone-webtoon');
      assert.deepEqual(problems, []);
    } finally { await context.close(); await server.stop(); }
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
