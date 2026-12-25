import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, load, page, urlOf } from './fixtures/extract-helpers.js';

const URL_ = 'https://site.example.com/manga/iron-tide/chapter-3/';
const why = (body, head = '', url = URL_) => {
  const found = extract(page(body, head), url);
  return found.kind === 'unreadable' ? found.reason : found.kind;
};
const reader = [1, 2, 3, 4].map((n) => `<img src="https://cdn.example.com/${n}.jpg">`).join('');
const prose = '<p>Some words about nothing in particular.</p>'.repeat(20);

test('bot checks', () => {
  assert.equal(why('<div id="x"></div><script>window._cf_chl_opt = {}</script>', '<title>Just a moment...</title>'), 'challenge');
  assert.equal(why('<div class="cf-turnstile"></div><p>Confirm you are human</p>'), 'challenge');
  assert.equal(why('<h1>DDoS-Guard</h1>', '<title>DDoS-Guard</title>'), 'challenge');
});

test('near misses: a readable page with a captcha, or a chapter titled like a check', () => {
  assert.equal(why(`${reader}<div class="g-recaptcha"></div><script src="/cdn-cgi/challenge-platform/x.js"></script>`), 'chapter');
  assert.equal(why(reader, '<title>One More Step - Chapter 3</title>'), 'chapter');
});

test('login walls', () => {
  assert.equal(why('<form><input name="u"><input type="password"></form>'), 'login');
  assert.equal(why(`${prose}<p>You must be logged in to read this chapter.</p>`), 'login');
  assert.equal(why('<p>This chapter is locked. Buy it for 5 coins.</p><script></script>'), 'login');
  assert.equal(why('<p>Welcome</p>', '', 'https://site.example.com/login?next=/x'), 'login');
});

test('near misses: an ordinary log in link or pop-up is not a wall', () => {
  assert.equal(why(`<a href="/login">Log in</a>${reader}<p>Log in to comment</p>`), 'chapter');
  assert.equal(why(`${reader}<form><input type="password"></form>`), 'chapter');
  assert.equal(why('<a href="/login">Log in</a><div class="modal"><input type="password"></div><div id="readerarea"></div><script>x()</script>'), 'needs-javascript');
  assert.equal(extract(load('kagura-chapter'), urlOf('kagura-chapter')).kind, 'chapter');
});

test('pages built by scripts', () => {
  assert.equal(why('<div id="app"></div><script src="/app.js"></script>', '', 'https://site.example.com/x'), 'needs-javascript');
  assert.equal(why(`<noscript>Please enable JavaScript to read.</noscript>${prose}`, '', 'https://site.example.com/x'), 'needs-javascript');
});

test('scrambled or encoded image lists are not decoded', () => {
  const list = Buffer.from(JSON.stringify(['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg'])).toString('base64');
  assert.equal(why(`<div id="reader"></div><script>var pages = decrypt("${list}")</script>`), 'needs-javascript');
});

test('a chapter whose images are missing is not mistaken for a series', () => {
  const options = [1, 2, 3, 4].map((n) => `<option value="/manga/iron-tide/chapter-${n}/">Chapter ${n}</option>`).join('');
  const found = extract(page(`<select>${options}</select><div id="readerarea"></div><script>x()</script>`), URL_);
  assert.equal(found.kind, 'unreadable');
  assert.equal(found.reason, 'needs-javascript');
  assert.equal(found.chapters.length, 4);
});

test('pages with nothing to read', () => {
  assert.equal(why(prose, '', 'https://site.example.com/about'), 'no-images');
  assert.equal(why(`${prose}<img src="/team.jpg" width="900" height="600">`, '', 'https://site.example.com/about'), 'no-images');
  assert.equal(why('', '', 'https://site.example.com/about'), 'no-images');
  assert.equal(extract('', 'https://site.example.com/about').reason, 'no-images');
  assert.equal(extract('{"error":true}', 'https://site.example.com/about').reason, 'no-images');
});
