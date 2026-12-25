// Adds up the usage lines Render still has: npm run usage
import { execFileSync } from 'node:child_process';

const log = execFileSync('render', [
  'logs', '-r', 'srv-dcms3gl6e07s73dt033g', '--text', 'usage', '--limit', '1000', '--output', 'text', '--confirm',
], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });

const totals = new Map();
for (const [, found] of log.matchAll(/usage (\{.*?\})/g)) {
  const { site, pages, images, bytes } = JSON.parse(found);
  const total = totals.get(site) ?? { pages: 0, images: 0, MB: 0 };
  totals.set(site, { pages: total.pages + pages, images: total.images + images, MB: total.MB + bytes / 1e6 });
}
if (!totals.size) console.log('No usage in the log yet.');
else console.table(Object.fromEntries([...totals].sort(([, a], [, b]) => b.MB - a.MB)
  .map(([site, total]) => [site, { ...total, MB: Number(total.MB.toFixed(2)) }])));
