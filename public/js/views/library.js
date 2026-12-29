import * as api from '../api.js';
import * as extract from '../extract/index.js';
import { crossIcon, cutout, h, mark, meter, setMeter, trouble, waiting } from './dom.js';
import { cover } from './cover.js';
import { createDiscard } from './discard.js';
import { divider, titleSize } from './divider.js';
import { openPasted } from './open.js';
import { appMessage, count, daysLeft, KEPT, linkMessage, STEPS } from './messages.js';
import { chapterName, continueTarget, isMidway, seriesFraction } from './progress.js';
import { linkIn, readerPath, seriesPath } from './routes.js';
import { SLOTS } from '../visitor.js';

const EXAMPLE = 'https://www.peppercarrot.com/en/webcomics/peppercarrot.html';

// Outlives the view, so a link pasted just before the passcode screen is still there after it.
let draft = '';
// Series already fetched in full, by id. A summary names neither the chapter nor its place.
const details = new Map();
const discard = createDiscard({ remove: api.removeSeries });

export function mountLibrary(root, { signal, navigate, saver, notice, onSignOut }) {
  const opener = buildOpener({ signal, navigate });
  const shelf = h('section', { class: 'shelf', 'aria-label': 'Library' });
  const note = h('p', { class: 'footer-note', role: 'status' }, notice ?? '');
  const exportLink = h('button', { class: 'quiet', type: 'button', onclick: takeOut }, 'Export library');
  const signOutButton = h('button', {
    class: 'quiet', type: 'button', hidden: true, 'aria-describedby': 'sign-out-help', onclick: signOut,
  }, 'Sign out');
  const importButton = h('button', { class: 'quiet', type: 'button', onclick: () => file.click() }, 'Import library');
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: bringIn });
  let isVisitor = false;
  const keptNote = h('p', { class: 'footer-small', id: 'sign-out-help' });
  root.append(
    h('div', { class: 'sunburst', 'aria-hidden': 'true' }),
    h('header', { class: 'top' }, h('a', { class: 'home', href: '/' }, mark(), 'Panel Reader')),
    h('main', { class: 'library' }, opener.node, shelf),
    footer());

  async function load() {
    shelf.replaceChildren(waiting('Opening the library'));
    try {
      await Promise.all([saver.settled(), discard.finish()]);
      const { series, kept, hasPicks } = await api.listLibrary(signal);
      isVisitor = kept === 'browser';
      if (hasPicks === false) note.textContent = 'What I am currently reading cannot be shown right now.';
      keptNote.textContent = KEPT[kept];
      signOutButton.hidden = isVisitor;
      importButton.hidden = isVisitor;
      keptNote.classList.toggle('is-trouble', kept === 'failing');
      draw(series, { entering: true });
    } catch (error) {
      if (signal.aborted || error.code === 'signed-out') return;
      shelf.replaceChildren(trouble(appMessage(error),
        h('button', { class: 'button', type: 'button', onclick: load }, 'Try again')));
    }
  }

  function draw(list, { entering = false } = {}) {
    const remove = (series) => takeOff(series, list);
    if (!list.length) shelf.replaceChildren(emptyBox(opener.start));
    else if (isVisitor) shelf.replaceChildren(...visitorShelf(list, signal, remove, opener.focus));
    else shelf.replaceChildren(box(list, signal, remove));
    shelf.classList.toggle('is-entering', entering);
    exportLink.hidden = isVisitor || !list.length;
  }

  function takeOff(series, list) {
    const undo = h('button', {
      class: 'button', type: 'button',
      onclick: () => {
        if (!discard.undo()) return;
        bar.remove();
        draw(list);
        shelf.querySelector(`[data-discard="${series.id}"]`)?.focus({ preventScroll: true });
      },
    }, 'Undo');
    const bar = h('div', { class: 'undo' }, h('p', { role: 'status' }, `Removed ${series.title}`), undo);
    note.textContent = '';
    discard.start(series.id, (error) => {
      bar.remove();
      if (!error || signal.aborted || error.status === 404) return;
      note.textContent = `${series.title} was not removed. ${appMessage(error).what}`;
      load();
    });
    draw(list.filter(({ id }) => id !== series.id));
    root.append(bar);
    undo.focus({ preventScroll: true });
  }
  signal.addEventListener('abort', () => discard.finish());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') discard.finish();
  }, { signal });

  function footer() {
    return h('footer', { class: 'footer' },
      note,
      h('div', { class: 'footer-actions' },
        exportLink,
        importButton,
        file,
        signOutButton),
      keptNote);
  }

  async function takeOut() {
    try {
      const address = URL.createObjectURL(new Blob([await api.exportLibrary()], { type: 'application/json' }));
      h('a', { href: address, download: `panel-reader-${new Date().toISOString().slice(0, 10)}.json` }).click();
      setTimeout(() => URL.revokeObjectURL(address), 60_000);
    } catch (error) {
      if (!signal.aborted) note.textContent = `Not exported. ${appMessage(error).what}`;
    }
  }

  async function signOut() {
    try {
      await onSignOut();
    } catch (error) {
      if (!signal.aborted) note.textContent = `Not signed out. ${appMessage(error).what}`;
    }
  }

  async function bringIn({ target }) {
    const [file] = target.files;
    target.value = '';
    if (!file) return;
    note.textContent = 'Importing';
    try {
      const { imported } = await api.importLibrary(await file.text());
      details.clear();
      note.textContent = `${count(imported, 'series', 'series')} imported.`;
      load();
    } catch (error) {
      note.textContent = error.status >= 400 && error.status < 500
        ? 'That file is not a Panel Reader library. Choose a file made with Export library.'
        : appMessage(error).what;
    }
  }

  const pasteAnywhere = (event) => {
    if (event.target.closest?.('input, textarea')) return;
    const link = linkIn(event.clipboardData?.getData('text') ?? '');
    if (link) opener.start(link);
  };
  document.addEventListener('paste', pasteAnywhere, { signal });
  return load();
}

/* Opening a link */

function buildOpener({ signal, navigate }) {
  let work = null;
  const input = h('input', {
    id: 'link', class: 'field', type: 'text', inputmode: 'url', autocomplete: 'off', autocapitalize: 'none',
    spellcheck: 'false', enterkeyhint: 'go', placeholder: 'https://', value: draft,
    'aria-describedby': 'link-help',
    oninput: () => { draft = input.value; },
    onpaste: (event) => {
      const link = linkIn(event.clipboardData?.getData('text') ?? '');
      if (!link || work) return;
      event.preventDefault();
      start(link);
    },
  });
  const button = h('button', { class: 'button', type: 'submit' }, 'Open');
  const help = h('div', { class: 'opener-help', id: 'link-help' });
  const hint = () => h('p', null, 'A chapter opens straight away. A series opens its list of chapters.',
    api.isSignedIn() ? '' : ` You can keep ${SLOTS} series here, for 7 days each.`);
  help.append(hint());

  const node = h('form', { class: 'opener', novalidate: true, onsubmit: submit },
    h('h1', null, h('label', { for: 'link' }, cutout('Paste a link'), h('span', null, 'to start reading'))),
    h('div', { class: 'field-row' }, input, button),
    help);

  function submit(event) {
    event.preventDefault();
    if (work) {
      work.abort();
      return;
    }
    if (input.value.trim()) start(input.value);
    else input.focus();
  }

  function busy(on) {
    input.readOnly = on;
    button.textContent = on ? 'Cancel' : 'Open';
    button.classList.toggle('button-line', on);
    node.classList.toggle('is-working', on);
  }

  async function start(text) {
    if (work) return;
    input.value = text;
    draft = text;
    const own = new AbortController();
    work = own;
    const stop = AbortSignal.any([signal, own.signal]);
    const step = h('p', { role: 'status', class: 'step' });
    help.replaceChildren(step);
    busy(true);
    try {
      await discard.finish(); // it may be this very series
      const { path, notice } = await openPasted(text, {
        api,
        extract,
        signal: stop,
        onStep: (name) => { step.textContent = STEPS[name]; },
      });
      stop.throwIfAborted();
      draft = '';
      navigate(path, { tell: notice });
    } catch (error) {
      if (signal.aborted) return;
      busy(false);
      if (own.signal.aborted) help.replaceChildren(hint());
      else {
        help.replaceChildren(trouble(linkMessage(error)));
        input.focus({ preventScroll: true });
      }
    } finally {
      work = null;
    }
  }

  return {
    node,
    start,
    focus() {
      window.scrollTo(0, 0);
      input.focus({ preventScroll: true });
    },
  };
}

/* The shelf */

/** What the owner is reading, and beside it the places for the visitor's own links. */
function visitorShelf(list, signal, takeOff, onPaste) {
  const picks = list.filter(({ pick }) => pick);
  const own = list.filter(({ pick }) => !pick);
  const free = SLOTS - own.length;
  const updates = [];
  const places = h('ul', { class: 'box box-own' },
    own.map((series) => h('li', { class: 'slot' }, slot(series, updates, takeOff))),
    Array.from({ length: free }, () => h('li', { class: 'slot' },
      h('button', { class: 'vacant', type: 'button', onclick: onPaste }, 'Paste a link'))));
  fillIn(own, updates, signal);
  return [
    picks.length > 0 && h('h2', { class: 'shelf-title' }, 'What I am currently reading'),
    picks.length > 0 && box(picks, signal, takeOff),
    h('h2', { class: 'shelf-title' }, 'Try your own link', h('small', null, `${free} of ${SLOTS} free`)),
    places,
  ].filter(Boolean);
}

function box(list, signal, takeOff) {
  const [first, ...rest] = list;
  const updates = [];
  const node = h('ul', { class: `box ${rest.length >= 4 ? 'box-full' : 'box-few'}` },
    h('li', { class: 'front' }, front(first, updates), first.pick ? '' : discardButton(first, takeOff)),
    rest.map((series) => h('li', { class: 'slot' }, slot(series, updates, takeOff))));
  [...node.children].forEach((item, i) => item.style.setProperty('--i', String(i)));
  fillIn(list, updates, signal);
  return node;
}

const discardButton = (series, takeOff) => h('button', {
  class: 'discard', type: 'button', 'data-discard': series.id,
  'aria-label': `Remove ${series.title}`, title: 'Remove', onclick: () => takeOff(series),
}, crossIcon());

function front(series, updates) {
  const chapter = h('p', { class: 'front-chapter' });
  const place = h('p', { class: 'front-place' });
  const bar = meter(0);
  const go = h('a', { class: 'button', href: readerPath(series.id) }, series.last ? 'Continue' : 'Start reading');
  const show = (full) => {
    const words = describe(series, full);
    chapter.textContent = words.chapter;
    place.textContent = [words.page, words.place].filter(Boolean).join(', ').replace(/^p/, 'P');
    go.textContent = words.action;
    go.setAttribute('href', words.href);
    go.setAttribute('aria-label', `${words.action}, ${series.title}`);
    setMeter(bar, words.fraction);
  };
  show(details.get(series.id));
  updates.push(show);
  return divider({
    series,
    title: h('h2', { class: `title-${titleSize(series.title)}` },
      h('a', { href: seriesPath(series.id) }, series.title)),
    coverLink: seriesPath(series.id),
    children: [chapter, place, bar, h('div', { class: 'actions' },
      go, h('a', { class: 'button button-plain', href: seriesPath(series.id) }, 'Chapters'))],
  });
}

function slot(series, updates, takeOff) {
  const action = h('span', { class: 'wall-action' });
  const place = h('span', { class: 'wall-place' });
  const bar = meter(0);
  const left = series.until && h('span', { class: 'wall-left' }, daysLeft(series.until, Date.parse(api.time())));
  const wall = h('a', { class: 'wall', href: readerPath(series.id) }, bar, action, place, left);
  const show = (full) => {
    const words = describe(series, full);
    action.textContent = words.action;
    place.textContent = [words.chapter, words.page].filter(Boolean).join(', ');
    wall.setAttribute('href', words.href);
    wall.setAttribute('aria-label', `${words.action} ${series.title}. ${place.textContent}`);
    setMeter(bar, words.fraction);
  };
  show(details.get(series.id));
  updates.push(show);
  return [
    h('div', { class: 'slot-poster' },
      h('a', { class: 'slot-divider', href: seriesPath(series.id), title: series.title },
        h('h2', { class: 'tab' }, h('span', null, series.title)),
        h('div', { class: 'slot-card' }, cover(series))),
      series.pick ? '' : discardButton(series, takeOff)),
    wall,
  ];
}

/** The words for a series: from its summary alone, or in full once its chapters are known. */
function describe(summary, full) {
  const chapters = count(summary.chapterCount, 'chapter');
  const { last } = summary;
  if (!last) {
    return {
      action: summary.chapterCount ? 'Start reading' : 'Open',
      href: summary.chapterCount ? readerPath(summary.id) : seriesPath(summary.id),
      chapter: summary.at ? `I am on ${chapterName(summary.at)}` : summary.chapterCount ? chapters : 'No chapters found yet',
      page: '', place: '', fraction: 0,
    };
  }
  if (!full || full.last?.updatedAt !== last.updatedAt) {
    return {
      action: 'Continue', href: readerPath(summary.id), chapter: '',
      page: isMidway(last) ? pageText(last) : '', place: chapters, fraction: 0,
    };
  }
  const target = continueTarget(full);
  const fraction = seriesFraction(full, target);
  if (target.state === 'done') {
    return {
      action: 'See chapters', href: seriesPath(summary.id),
      chapter: `All ${chapters} read`, page: '', place: '', fraction,
    };
  }
  const entry = full.progress.find(({ chapterUrl }) => chapterUrl === target.chapter.url);
  return {
    action: 'Continue',
    href: readerPath(summary.id, target.chapter.url, target.page),
    chapter: chapterName(target.chapter),
    page: isMidway(entry) ? pageText(entry) : '',
    place: target.index >= 0 ? after(full.chapters.length - target.index - 1) : '',
    fraction,
  };
}

const after = (left) => (left ? `${count(left, 'more chapter')} after this` : 'the last chapter so far');
const pageText = ({ page, pageCount }) => `page ${page + 1} of ${pageCount}`;

/** Fetches the series being read a few at a time and completes their words in place. */
async function fillIn(list, updates, signal) {
  const queue = list.map((summary, index) => ({ summary, show: updates[index] }))
    .filter(({ summary: { id, last, chapterCount } }) => {
      const had = details.get(id);
      return last && !(had?.last?.updatedAt === last.updatedAt && had.chapters.length === chapterCount);
    });
  const worker = async () => {
    for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
      try {
        const full = await api.getSeries(next.summary.id, signal);
        details.set(full.id, full);
        next.show(full);
      } catch {
        // The summary's own words stay up, and Continue still works from them.
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function emptyBox(start) {
  return h('div', { class: 'divider empty' },
    h('div', { class: 'divider-tab tab' }, h('h2', { class: 'title-short' }, 'Nothing filed yet')),
    h('div', { class: 'divider-card on-board' },
      h('div', { class: 'divider-text' },
        h('p', null, 'Find a comic, manga or manhwa in your browser, copy its address and paste it above. It is then kept here for you, with the page you are on.'),
        h('p', null, 'To see how it works, open Pepper&Carrot, a free comic by David Revoy.'),
        h('div', { class: 'actions' },
          h('button', { class: 'button', type: 'button', onclick: () => { window.scrollTo(0, 0); start(EXAMPLE); } },
            'Open Pepper&Carrot')))));
}
