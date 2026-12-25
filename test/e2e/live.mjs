// Checks the deployed site with real links: node test/e2e/live.mjs <address>
// Pages, images and the app come from there; the library is a throwaway one on this computer,
// because the one there is somebody's own.
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';
import { createApp } from '../../server/app.js';
import { loadConfig, projectRoot } from '../../server/config.js';

const { passcode } = loadConfig();
const base = process.argv[2];
const output = join(projectRoot, 'test/output');
const browser = await chromium.launch({ channel: 'chrome' });
const desktop = { viewport: { width: 1440, height: 900 } };
const { defaultBrowserType, ...phone } = devices['iPhone 13'];

const dataDir = await mkdtemp(join(tmpdir(), 'panel-reader-live-'));
const library = createApp({ passcode: 'only-for-this-check-run', dataDir });
library.listen(0, '127.0.0.1');
await once(library, 'listening');
const own = `http://127.0.0.1:${library.address().port}`;
const signedIn = await fetch(`${own}/api/session`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"passcode":"only-for-this-check-run"}',
});
const cookie = signedIn.headers.get('set-cookie').split(';')[0];

async function keepLibraryHere(context) {
  await context.route(/\/api\/(series|export|import)/, async (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    const answer = await fetch(own + pathname + search, {
      method: request.method(), headers: { cookie, 'content-type': 'application/json' }, body: request.postData() ?? undefined,
    });
    await route.fulfill({
      status: answer.status, headers: Object.fromEntries(answer.headers), body: Buffer.from(await answer.arrayBuffer()),
    });
  });
  // The id of the library there would make the app put this one's copy into it.
  await context.route(/\/api\/(page|session)/, async (route) => {
    const response = await route.fetch();
    const { 'x-library': theirs, ...headers } = response.headers();
    await route.fulfill({ response, headers });
  });
}

async function visit(name, link, options, expected) {
  const context = await browser.newContext(options);
  await keepLibraryHere(context);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.setDefaultTimeout(25_000);
  // The library here is open already, so the app never asks. Pages and images there still need it.
  const entered = await context.request.post(`${base}/api/session`, { data: { passcode }, timeout: 60_000 });
  if (!entered.ok()) throw new Error(`signing in answered ${entered.status()}`);
  await page.goto(`${base}/`);
  await page.getByText('Paste a link').first().waitFor();
  const started = Date.now();
  await page.getByRole('textbox').first().fill(link);
  await page.keyboard.press('Enter');
  const found = await expected(page);
  const took = ((Date.now() - started) / 1000).toFixed(1);
  await page.screenshot({ path: join(output, `live-${name}.png`) });
  return `${name}: ${found} in ${took} s${problems.length ? `, PROBLEMS ${problems}` : ''}`;
}

const firstPage = async (page) => {
  await page.waitForFunction(() => [...document.querySelectorAll('.reader img')]
    .some((img) => img.naturalWidth > 300), null, { timeout: 25_000 });
  return 'first page shown';
};
const scrolled = async (page) => {
  await firstPage(page);
  const at = () => Number(new URL(page.url()).searchParams.get('p') ?? 1);
  await page.evaluate(() => document.querySelector('.reader-scroll').scrollBy(0, 4000));
  await page.waitForFunction(() => Number(new URLSearchParams(location.search).get('p')) > 3, null, { timeout: 10_000 });
  await page.waitForTimeout(2500);
  return `strip scrolled to page ${at()}`;
};
const text = (pattern) => async (page) => {
  const found = page.getByText(pattern).first();
  await found.waitFor({ timeout: 25_000 });
  return `"${await found.innerText()}"`;
};

const results = await Promise.allSettled([
  visit('chapter', 'https://readkagura.com/manga/kagurabachi-chapter-1-mission/', desktop, firstPage),
  visit('series', 'https://readkagura.com/', desktop, text(/^\d+ chapters$/)),
  visit('phone', 'https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html', phone, firstPage),
  visit('manhwa', 'https://www.webtoons.com/en/action/hero-killer/episode-1/viewer?title_no=2745&episode_no=1', phone, scrolled),
  visit('dead-link', 'https://no-such-site.invalid/chapter-1', desktop, text(/did not answer/)),
]);
for (const { status, value, reason } of results) {
  if (status === 'rejected') process.exitCode = 1;
  console.log(status === 'fulfilled' ? value : `FAILED ${String(reason).split('\n')[0]}`);
}
await browser.close();
library.close();
library.closeAllConnections();
await rm(dataDir, { recursive: true, force: true });
