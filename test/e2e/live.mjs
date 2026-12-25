// Checks the deployed site with real links: node test/e2e/live.mjs <address>
// It leaves test series in the server's library until the server next restarts.
import { join } from 'node:path';
import { chromium, devices } from 'playwright-core';
import { loadConfig, projectRoot } from '../../server/config.js';

const { passcode } = loadConfig();
const base = process.argv[2];
const output = join(projectRoot, 'test/output');
const browser = await chromium.launch({ channel: 'chrome' });
const desktop = { viewport: { width: 1440, height: 900 } };
const { defaultBrowserType, ...phone } = devices['iPhone 13'];

async function visit(name, link, options, expected) {
  const page = await (await browser.newContext(options)).newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto(`${base}/`);
  await page.getByLabel('Passcode').fill(passcode);
  await page.getByRole('button', { name: 'Open' }).click();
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
  await page.evaluate(() => {
    const all = [...document.querySelectorAll('.reader *')];
    all.find((el) => el.scrollHeight > el.clientHeight * 3 && getComputedStyle(el).overflowY !== 'visible').scrollBy(0, 4000);
  });
  await page.waitForFunction(() => Number(new URLSearchParams(location.search).get('p')) > 3);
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
