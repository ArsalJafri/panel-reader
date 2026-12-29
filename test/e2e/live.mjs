// Checks the deployed site with real links: node test/e2e/live.mjs <address>
// It comes as a visitor, whose library is gone with the browser, so the owner's is never touched.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';
import { projectRoot } from '../../server/config.js';

const base = process.argv[2];
const output = join(projectRoot, 'test/output');
const browser = await chromium.launch({ channel: 'chrome' });
const desktop = { viewport: { width: 1440, height: 900 } };
const { defaultBrowserType, ...phone } = devices['iPhone 13'];

await mkdir(output, { recursive: true });

async function visit(name, link, options, expected) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.setDefaultTimeout(25_000);
  await page.goto(`${base}/`);
  await page.getByText('Paste a link').first().waitFor({ timeout: 90_000 }); // it may have to wake up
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
const text = (pattern) => async (page) => {
  const found = page.getByText(pattern).first();
  await found.waitFor({ timeout: 25_000 });
  return `"${await found.innerText()}"`;
};

const results = await Promise.allSettled([
  visit('chapter', 'https://readkagura.com/manga/kagurabachi-chapter-1-mission/', desktop, firstPage),
  visit('series', 'https://readkagura.com/', desktop, text(/^\d+ chapters$/)),
  visit('phone', 'https://www.peppercarrot.com/en/webcomic/ep01_Potion-of-Flight.html', phone, firstPage),
  visit('webtoon', 'https://www.webtoons.com/en/action/hero-killer/episode-1/viewer?title_no=2745&episode_no=1', phone, text(/cannot open WEBTOON/)),
  visit('dead-link', 'https://no-such-site.invalid/chapter-1', desktop, text(/did not answer/)),
]);
for (const { status, value, reason } of results) {
  if (status === 'rejected') process.exitCode = 1;
  console.log(status === 'fulfilled' ? value : `FAILED ${String(reason).split('\n')[0]}`);
}
await browser.close();
