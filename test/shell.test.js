import test from 'node:test';
import assert from 'node:assert/strict';
import { hostOf, isWebUrl, keyInHash, linkIn, parseRoute, readerPath, sameUrl, seriesPath } from '../public/js/views/routes.js';
import {
  chapterName, chapterRows, continueTarget, createSaver, filterRows, pageFraction, prepareSave, readerStart,
  resumePage, seriesFraction,
} from '../public/js/views/progress.js';
import { appMessage, count, linkMessage, passcodeMessage, refreshMessage } from '../public/js/views/messages.js';
import { fitTitle, panelPage } from '../public/js/views/covertype.js';

const link = (n) => `https://comics.example/one/${n}`;
const chapter = (n) => ({ url: link(n), label: `Chapter ${n}`, number: n });
const progress = (n, page, pageCount = 20) =>
  ({ chapterUrl: link(n), page, pageCount, finished: page === pageCount - 1, updatedAt: '2026-01-01T00:00:00Z' });
function series(chapterCount, ...entries) {
  return {
    id: '7', sourceUrl: 'https://comics.example/one', title: 'One', coverUrl: null,
    chapters: Array.from({ length: chapterCount }, (_, i) => chapter(i + 1)),
    progress: entries, last: entries.at(-1) ?? null,
  };
}

/* Routes */

test('reader addresses survive a round trip, chapter links with queries included', () => {
  const chapterUrl = 'https://a.example/read?id=5&ch=12#top';
  const path = readerPath('a b/c', chapterUrl, 4);
  const url = new URL(path, 'https://app.example');
  assert.equal(url.searchParams.get('p'), '5');
  assert.deepEqual(parseRoute(url), { name: 'reader', id: 'a b/c', chapterUrl, startPage: 4 });
});

test('reader addresses may leave out the page or the chapter', () => {
  assert.equal(readerPath(3), '/s/3/read');
  assert.deepEqual(parseRoute({ pathname: '/s/3/read', search: '' }),
    { name: 'reader', id: '3', chapterUrl: null, startPage: null });
  const { startPage } = parseRoute(new URL(readerPath(3, link(1)), 'https://app.example'));
  assert.equal(startPage, null);
});

test('a page that is not a positive number is ignored', () => {
  for (const p of ['0', '-2', 'x', '']) {
    assert.equal(parseRoute({ pathname: '/s/3/read', search: `?c=x&p=${p}` }).startPage, null);
  }
});

test('library, series and unknown addresses', () => {
  assert.equal(parseRoute({ pathname: '/' }).name, 'library');
  assert.deepEqual(parseRoute({ pathname: seriesPath('3') }), { name: 'series', id: '3' });
  assert.equal(parseRoute({ pathname: '/nope' }).name, 'lost');
  assert.equal(parseRoute({ pathname: '/s/%E0%A4%A' }).id, '%E0%A4%A');
});

test('the passcode is read from #key= only', () => {
  assert.equal(keyInHash('#key=open%20sesame'), 'open sesame');
  assert.equal(keyInHash('#key=50%'), '50%');
  assert.equal(keyInHash('#key='), null);
  assert.equal(keyInHash('#other'), null);
});

test('pasted text gives up its link', () => {
  assert.equal(linkIn('  https://xkcd.com/1/ '), 'https://xkcd.com/1/');
  assert.equal(linkIn('Read this: https://a.example/ch/2 now'), 'https://a.example/ch/2');
  assert.equal(linkIn('xkcd.com/1'), 'https://xkcd.com/1');
  for (const text of ['', 'hello', 'two words.com', 'javascript:alert(1)', 'me@example.com']) {
    assert.equal(linkIn(text), null, text);
  }
});

test('only web addresses count as links out', () => {
  assert.ok(isWebUrl('http://a.example'));
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', '/local', '', null]) assert.ok(!isWebUrl(bad));
  assert.equal(hostOf('https://www.a.example/x'), 'a.example');
  assert.equal(hostOf('nonsense'), '');
});

test('links are the same give or take http, www, a final slash and a fragment, not the query', () => {
  assert.ok(sameUrl('http://www.a.example/x/', 'https://a.example/x#p'));
  assert.ok(!sameUrl('https://a.example/x?ch=1', 'https://a.example/x?ch=2'));
});

/* Progress */

test('Continue starts a new series at its first chapter', () => {
  const { state, chapter: at, page } = continueTarget(series(3));
  assert.deepEqual([state, at.number, page], ['new', 1, 0]);
  assert.equal(continueTarget(series(0)).state, 'empty');
});

test('Continue resumes the page inside a chapter', () => {
  const target = continueTarget(series(3, progress(1, 19), progress(2, 7)));
  assert.deepEqual([target.state, target.chapter.number, target.page], ['reading', 2, 7]);
});

test('Continue moves on after a finished chapter, to where that one was left', () => {
  const target = continueTarget(series(3, progress(2, 4), progress(1, 19)));
  assert.deepEqual([target.chapter.number, target.page], [2, 4]);
});

test('Continue has nothing left after the last chapter', () => {
  const read = series(2, progress(2, 19));
  assert.equal(continueTarget(read).state, 'done');
  assert.equal(seriesFraction(read), 1);
});

test('Continue still works when the list no longer has the chapter', () => {
  const target = continueTarget(series(2, progress(9, 3)));
  assert.deepEqual([target.state, target.chapter.url, target.page, target.index], ['reading', link(9), 3, -1]);
  assert.equal(seriesFraction(series(2, progress(9, 3))), 0);
});

test('fractions', () => {
  assert.equal(seriesFraction(series(4, progress(3, 9))), 0.625);
  assert.equal(pageFraction({ page: 0, pageCount: 0, finished: false }), 0);
  assert.equal(pageFraction(null), 0);
});

test('the reader starts where the address says, else where the chapter was left', () => {
  const s = series(3, progress(1, 19), progress(2, 7));
  assert.deepEqual(readerStart(s, { chapterUrl: link(2), startPage: 2 }), { chapterUrl: link(2), page: 2 });
  assert.deepEqual(readerStart(s, { chapterUrl: link(2), startPage: null }), { chapterUrl: link(2), page: 7 });
  assert.deepEqual(readerStart(s, { chapterUrl: null, startPage: null }), { chapterUrl: link(2), page: 7 });
  assert.equal(readerStart(series(0), { chapterUrl: null, startPage: null }), null);
  assert.equal(resumePage(s, link(1)), 0);
});

test('chapters are read, in progress or unread', () => {
  const states = chapterRows(series(3, progress(1, 19), progress(2, 7))).map(({ state }) => state);
  assert.deepEqual(states, ['read', 'reading', 'unread']);
});

test('a number finds that chapter first, then those starting with it', () => {
  const numbers = (query) => filterRows(chapterRows(series(130)), query).map((row) => row.chapter.number);
  assert.deepEqual(numbers('12'), [12, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129]);
  assert.equal(numbers('').length, 130);
  assert.deepEqual(numbers('999'), []);
});

test('words are looked for in labels, and numbers in the label of a chapter without one', () => {
  const rows = [{ chapter: { label: 'Extra: The Beach', number: null } }, { chapter: { label: 'Episode 5', number: null } }];
  assert.deepEqual(filterRows(rows, 'beach'), [rows[0]]);
  assert.deepEqual(filterRows(rows, '5'), [rows[1]]);
});

test('short chapter names', () => {
  assert.equal(chapterName({ number: 2, label: 'Chapter 2: Heaps' }), 'Chapter 2');
  assert.equal(chapterName({ number: 5, label: 'Episode 5: The Storm of 1905' }), 'Episode 5');
  assert.equal(chapterName({ number: 58.5, label: 'Chapter 58.5' }), 'Chapter 58.5');
  assert.equal(chapterName({ number: 12, label: 'Volume 2 Chapter 12' }), 'Chapter 12');
  assert.equal(chapterName({ number: 614, label: 'Woodpecker' }), 'Woodpecker');
  assert.equal(chapterName({ number: null, label: 'Prologue' }), 'Prologue');
  assert.equal(chapterName({ number: 0, label: '' }), 'Chapter 0');
  assert.equal(chapterName({ number: null, label: '' }), 'this chapter');
});

test('a refresh keeps the cover, the address and chapters the site left out', () => {
  const old = { ...series(5), coverUrl: 'https://a.example/c.jpg' };
  const fresh = { sourceUrl: 'http://www.comics.example/one/', title: 'One', coverUrl: null, chapters: [chapter(5), chapter(6)] };
  const saved = prepareSave(fresh, old);
  assert.equal(saved.sourceUrl, old.sourceUrl);
  assert.equal(saved.coverUrl, old.coverUrl);
  assert.deepEqual(saved.chapters.map(({ number }) => number), [1, 2, 3, 4, 5, 6]);
});

test('an opened chapter is always in the saved list', () => {
  const opened = { ...chapter(1), pages: [] };
  const saved = prepareSave({ title: 'One', chapters: [] }, null, opened);
  assert.deepEqual(saved.chapters, [chapter(1)]);
});

test('failed progress is sent again with the time it was read', async () => {
  const sent = [];
  let online = false;
  let clock = 0;
  const saver = createSaver(async (id, entry) => {
    if (!online) throw new Error('offline');
    sent.push([entry.chapterUrl, entry.updatedAt]);
  }, () => `time ${clock += 1}`);
  await saver.save('7', progress(1, 19));
  await saver.save('7', progress(2, 0));
  online = true;
  await saver.save('7', progress(2, 1));
  assert.deepEqual(sent, [[link(2), 'time 3'], [link(1), 'time 1']]);
  await saver.retry();
  assert.equal(sent.length, 2);
});

test('a finished chapter being read again resumes inside it', () => {
  const again = { ...progress(1, 4), finished: true };
  const target = continueTarget(series(3, again));
  assert.deepEqual([target.chapter.number, target.page], [1, 4]);
  assert.equal(resumePage(series(3, again), link(1)), 4);
  assert.equal(chapterRows(series(3, again))[0].state, 'read');
});

/* Words */

test('every link error has its own words', () => {
  const reasons = ['no-images', 'needs-javascript', 'login', 'challenge', 'bad-link', 'not-found', 'blocked', 'unreachable', 'offline'];
  const said = new Set(reasons.map((reason) => linkMessage({ reason }).what));
  assert.equal(said.size, reasons.length);
  assert.ok(reasons.every((reason) => linkMessage({ reason }).todo));
  assert.equal(linkMessage(new TypeError('x')).what, 'Panel Reader ran into a problem.');
});

test('the same code means different things for a link and for the library', () => {
  assert.notEqual(linkMessage({ reason: 'not-found' }).what, appMessage({ reason: 'not-found' }).what);
  assert.match(passcodeMessage({ reason: 'slow-down' }), /Wait/);
  assert.match(passcodeMessage({ reason: 'wrong-passcode' }), /not right/);
});

test('counts', () => {
  assert.equal(count(1, 'chapter'), '1 chapter');
  assert.equal(count(3180, 'chapter'), '3,180 chapters');
  assert.equal(refreshMessage(10, 12), '2 new chapters found.');
  assert.equal(refreshMessage(10, 10), 'No new chapters.');
});

/* Drawn covers */

test('titles are set smaller the longer they are, within bounds', () => {
  const sizes = ['Moon', 'The Beginning After the Beginning', 'A very long title that goes on and on '.repeat(3)]
    .map((title) => fitTitle(title).size);
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2] && sizes[2] >= 9);
  assert.ok(fitTitle('夜の図書館').size < fitTitle('Moons').size);
  assert.ok(fitTitle('').size > 0);
});

test('a title always gets the same page of panels, inside its box', () => {
  assert.deepEqual(panelPage('Moon', 80), panelPage('Moon', 80));
  assert.notDeepEqual(panelPage('Moon', 80), panelPage('Sun', 80));
  for (const title of ['Moon', 'Sun', 'Harbour Lights', '夜']) {
    const panels = panelPage(title, 110);
    assert.equal(panels.filter(({ fill }) => fill === 'solid').length, 1);
    for (const [x, y] of panels.flatMap(({ points }) => points)) {
      assert.ok(x >= 0 && x <= 100 && y >= 0 && y <= 110.001);
    }
  }
});
