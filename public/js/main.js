import * as api from './api.js';
import { h, mark, trouble } from './views/dom.js';
import { mountLibrary } from './views/library.js';
import { mountPasscode } from './views/passcode.js';
import { mountRead } from './views/read.js';
import { mountSeries } from './views/series.js';
import { createSaver } from './views/progress.js';
import { keyInHash, parseRoute } from './views/routes.js';

const app = document.getElementById('app');
const saver = createSaver(api.putProgress, api.time);
const scrolls = new Map();

let current = null;       // { controller, cleanup }
let shownKey = null;      // the history entry on screen; on popstate history.state is already the next
let locked = false;

/* Every history entry holds { key, from }: key finds its scroll position again, and from is the
   path in the app it was reached from, so that leaving can go back instead of piling up entries. */
const entry = () => history.state ?? {};
const here = () => location.pathname + location.search;
const newKey = () => crypto.randomUUID?.() ?? String(Math.random());

function leaveView() {
  if (!current) return;
  const { controller, cleanup } = current;
  current = null;
  controller.abort();
  cleanup?.();
}

function open(mount, context, { scrollTo = 0, name }) {
  leaveView();
  const root = h('div', { class: `view view-${name}` });
  const controller = new AbortController();
  const view = { controller, cleanup: null };
  current = view;
  app.replaceChildren(root);
  window.scrollTo(0, 0);
  const result = mount(root, { ...context, signal: controller.signal });
  if (typeof result === 'function') view.cleanup = result;
  else result?.then(() => {
    if (!controller.signal.aborted && scrollTo) window.scrollTo(0, scrollTo);
  });
  return root;
}

/** Where the owner signs in. Visitors never need it, so nothing links here. */
const mountOwner = (root, { navigate: go }) =>
  mountPasscode(root, { onOpen: () => go('/', { replace: true }), canLeave: true });

const views = { library: mountLibrary, owner: mountOwner, series: mountSeries, reader: mountRead, lost: mountLost };

function render({ scrollTo, notice, focus } = {}) {
  locked = false;
  if (!entry().key) history.replaceState({ key: newKey(), from: null }, '');
  shownKey = entry().key;
  const route = parseRoute(location);
  setTitle(null);
  const root = open(views[route.name], {
    route, navigate, replaceUrl, leave, saver, notice, setTitle, onSignOut,
  }, { scrollTo, name: route.name });
  if (focus) {
    root.tabIndex = -1;
    root.focus({ preventScroll: true });
  }
}

/** Draws the next view and slashes the dark away from it. It can be used from the first moment. */
function turnTo(options, { still = false } = {}) {
  render(options);
  if (still || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelector('.slash')?.remove();
  const slash = h('div', { class: 'slash', 'aria-hidden': 'true', onanimationend: ({ pseudoElement }) => {
    if (pseudoElement === '::before') slash.remove();
  } });
  document.body.append(slash);
}

function setTitle(text) {
  document.title = text ? `${text} · Panel Reader` : 'Panel Reader';
}

function rememberScroll() {
  if (shownKey && !locked) scrolls.set(shownKey, window.scrollY);
}

/** `notice` is for the library's own line, `tell` shows for a moment above any view. */
function navigate(path, { replace = false, notice, tell } = {}) {
  rememberScroll();
  if (replace) history.replaceState({ ...entry(), key: newKey() }, '', path);
  else history.pushState({ key: newKey(), from: here() }, '', path);
  turnTo({ notice, focus: true });
  if (tell) showToast(tell);
}

const TOAST = 6000;
function showToast(text) {
  document.querySelector('.toast')?.remove();
  const toast = h('div', { class: 'undo toast', role: 'status' }, h('p', null, text));
  document.body.append(toast);
  setTimeout(() => toast.remove(), TOAST);
}

const replaceUrl = (path) => history.replaceState(entry(), '', path);

/** Back to where this view was opened from, or to `fallback` when it was opened by its address. */
function leave(fallback) {
  if (entry().from) history.back();
  else navigate(fallback, { replace: true });
}

function mountLost(root) {
  root.append(
    h('header', { class: 'top' }, h('a', { class: 'home', href: '/' }, mark(), 'Library')),
    h('main', { class: 'series' }, trouble(
      { what: 'There is nothing at this address.', todo: null },
      h('a', { class: 'button', href: '/' }, 'Go to the library'))));
}

/* The owner's passcode */

function lock(error) {
  if (locked && !error) return;
  rememberScroll();
  locked = true;
  setTitle(null);
  // The address stays as it is, so signing in renders the same place again.
  open(mountPasscode, { error, onOpen: reopen, canLeave: !api.isSignedIn() }, { name: 'passcode' });
}

function reopen() {
  saver.retry();
  render({ scrollTo: scrolls.get(entry().key), focus: true });
}

async function onSignOut() {
  await api.signOut();
  navigate('/', { replace: true, notice: 'Signed out.' });
}

async function useKey(passcode) {
  history.replaceState(history.state, '', here());
  try {
    await api.signIn(passcode);
    reopen();
  } catch (error) {
    lock(error);
  }
}

/* Start */

api.onSignedOut(() => lock());
history.scrollRestoration = 'manual';

window.addEventListener('popstate', (event) => {
  if (keyInHash(location.hash)) return;
  rememberScroll();
  // Swiping back on a phone already moves the page.
  turnTo({ scrollTo: scrolls.get(entry().key), focus: true }, { still: event.hasUAVisualTransition });
});
window.addEventListener('hashchange', () => {
  const key = keyInHash(location.hash);
  if (key) useKey(key);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') api.keepCopy();
});
window.addEventListener('pagehide', () => api.keepCopy());
window.addEventListener('online', () => saver.retry());

document.addEventListener('click', (event) => {
  const link = event.target.closest?.('a[href]');
  if (!link || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
  event.preventDefault();
  const path = link.pathname + link.search;
  if (link.dataset.back && entry().from === link.dataset.back) history.back();
  else if (path !== here()) navigate(path);
});

await api.start();
const key = keyInHash(location.hash);
if (key) useKey(key);
else render();
