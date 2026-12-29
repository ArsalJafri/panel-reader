import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../public/js/error.js';
import { createVisitorLibrary } from '../public/js/visitor.js';
import { daysLeft } from '../public/js/views/messages.js';

const DAY = 24 * 60 * 60 * 1000;
const chapter = (n) => ({ url: `https://a.example/one/${n}`, label: `Chapter ${n}`, number: n });
const fresh = (name = 'one', extra = {}) => ({
  sourceUrl: `https://a.example/${name}`, title: name, coverUrl: `https://a.example/${name}.jpg`,
  mode: 'spread', direction: 'rtl', chapters: [chapter(1), chapter(2)], ...extra,
});
const pickOf = (id, extra = {}) => ({ id, ...fresh(id), offset: 0, chapterCount: 2, at: chapter(2), ...extra });
const listed = ({ chapters, ...pick }) => pick;

/** A browser: one record, read and written the way deviceStore does. Passes last seven days. */
function open(browser = { data: null, now: Date.UTC(2026, 5, 1), asked: [] }) {
  const store = {
    read: async () => structuredClone(browser.data),
    update: async (change) => { browser.data = structuredClone(change(structuredClone(browser.data))); },
  };
  const time = () => new Date(browser.now += 1000).toISOString();
  const askPass = async (url) => {
    browser.asked.push(url);
    if (browser.refuse) throw new ApiError(browser.refuse, 429);
    return `${browser.now + 7 * DAY}|${browser.site ?? 'a.example'}|signature`;
  };
  return { browser, library: createVisitorLibrary({ store, time, askPass }) };
}

test('a series is kept, refreshed and changed, and is there on the next visit', async () => {
  const { browser, library } = open();
  assert.deepEqual(await library.list([]), []);
  const saved = await library.save(fresh());
  assert.match(saved.id, /^[0-9a-f]{16}$/);
  assert.deepEqual([saved.offset, saved.last, saved.chapterCount, saved.progress], [0, null, 2, []]);
  assert.equal(saved.pass, undefined, 'the pass is nobody else’s business');
  await library.change(saved.id, { mode: 'strip', title: 'Mine' });
  const again = await library.save(fresh('one', { coverUrl: null, chapters: [], mode: 'spread' }));
  assert.deepEqual([again.id, again.title, again.mode, again.coverUrl, again.chapters.length],
    [saved.id, 'Mine', 'strip', saved.coverUrl, 2]);
  assert.deepEqual(browser.asked, [fresh().sourceUrl], 'a refresh is not a new link');
  assert.deepEqual(await open(browser).library.get(saved.id), again);
});

test('three series fit, and removing one makes room', async () => {
  const { browser, library } = open();
  const [first] = await Promise.all(['one', 'two', 'three'].map((name) => library.save(fresh(name))));
  await assert.rejects(library.save(fresh('four')), { code: 'slots-full' });
  assert.equal(browser.asked.length, 3, 'no new link is used up');
  await library.remove(first.id);
  await library.save(fresh('four'));
  assert.equal((await library.list([])).length, 3);
});

test('tabs that add at the same moment still share three places', async () => {
  const { library } = open();
  const names = ['one', 'two', 'three', 'four', 'five'];
  const results = await Promise.allSettled(names.map((name) => library.save(fresh(name))));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 3);
  assert.equal((await library.list([])).length, 3);
});

test('a link the server refuses is not kept', async () => {
  const { browser, library } = open();
  browser.refuse = 'links-used';
  await assert.rejects(library.save(fresh()), { code: 'links-used' });
  assert.deepEqual(await library.list([]), []);
});

test('after seven days a series is gone and its place is free', async () => {
  const { browser, library } = open();
  const { id, until } = await library.save(fresh());
  assert.equal(daysLeft(until, browser.now), '7 days left');
  browser.now += 5.5 * DAY;
  assert.equal(daysLeft(until, browser.now), '2 days left');
  browser.now += DAY;
  assert.equal(daysLeft(until, browser.now), 'Last day');
  assert.ok(await library.get(id));
  browser.now += DAY;
  assert.equal(await library.get(id), null);
  assert.deepEqual([await library.list([]), await library.passes()], [[], []]);
  await assert.rejects(library.progress(id, { chapterUrl: 'x', page: 0, pageCount: 1 }), { code: 'not-found' });
  assert.deepEqual(browser.data.series, []);
});

test('the place is kept, the newest reading wins and finished stays finished', async () => {
  const { library } = open();
  const { id } = await library.save(fresh());
  const at = (hour) => `2026-07-01T0${hour}:00:00.000Z`;
  await library.progress(id, { chapterUrl: chapter(1).url, page: 9, pageCount: 10, updatedAt: at(1) });
  await library.progress(id, { chapterUrl: chapter(1).url, page: 3, pageCount: 10, updatedAt: at(3) });
  const late = await library.progress(id, { chapterUrl: chapter(1).url, page: 5, pageCount: 10, updatedAt: at(2) });
  assert.deepEqual(late.last, { chapterUrl: chapter(1).url, page: 3, pageCount: 10, finished: true, updatedAt: at(3) });
});

test('the owner’s series come first, take no place and never run out', async () => {
  const { browser, library } = open();
  const pick = pickOf('aaaa');
  await library.savePick(pick);
  await Promise.all(['one', 'two', 'three'].map((name) => library.save(fresh(name))));
  await library.progress('aaaa', { chapterUrl: chapter(1).url, page: 3, pageCount: 9 });
  browser.now += 30 * DAY;
  const list = await library.list([listed(pickOf('bbbb')), listed(pick)]);
  assert.deepEqual(list.map(({ id, pick: isPick, last }) => [id, isPick, last?.page]), [['bbbb', true, undefined], ['aaaa', true, 3]]);
  assert.deepEqual(list[1].at, chapter(2), 'where the owner is, beside where the visitor is');
});

test('opening one again keeps the visitor’s place and settings, and takes new chapters', async () => {
  const { library } = open();
  await library.savePick(pickOf('aaaa'));
  await library.progress('aaaa', { chapterUrl: chapter(1).url, page: 3, pageCount: 9 });
  await library.change('aaaa', { mode: 'strip' });
  const again = await library.savePick(pickOf('aaaa', { title: 'Renamed', at: chapter(3), chapters: [1, 2, 3].map(chapter) }));
  assert.deepEqual([again.mode, again.title, again.last.page, again.chapters.length, again.at.number], ['strip', 'Renamed', 3, 3, 3]);
});

test('a series the owner took down goes, but not when the owner’s list could not be had', async () => {
  const { library } = open();
  await library.savePick(pickOf('aaaa'));
  assert.deepEqual(await library.list(null), []);
  assert.ok(await library.get('aaaa'));
  await library.list([]);
  assert.equal(await library.get('aaaa'), null);
});

test('a library that cannot be read is never shown as empty', async () => {
  const broken = async () => { throw new Error('denied'); };
  const library = createVisitorLibrary({ store: { read: broken, update: broken }, time: () => new Date().toISOString() });
  await assert.rejects(library.list([]), { code: 'library-closed' });
  await assert.rejects(library.save(fresh()), { code: 'library-closed' });
});

test('chapters from another site bring one more pass, once', async () => {
  const { browser, library } = open();
  const { id } = await library.save(fresh());
  const more = [chapter(1), chapter(2), { url: 'https://b.example/3', label: '3', number: 3 }];
  browser.refuse = 'links-used';
  await assert.rejects(library.save(fresh('one', { chapters: more })), { code: 'links-used' });
  assert.equal((await library.get(id)).chapters.length, 2, 'without a pass they could not be read');
  browser.refuse = null;
  browser.site = 'b.example';
  assert.equal((await library.save(fresh('one', { chapters: more }))).chapters.length, 3);
  await library.save(fresh('one', { chapters: more }));
  assert.deepEqual(browser.asked.slice(2), ['https://b.example/3']);
  assert.equal((await library.passes()).length, 2);
  assert.equal((await library.get(id)).morePasses, undefined);
  assert.equal((await library.list([])).length, 1);
});
