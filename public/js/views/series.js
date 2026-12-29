import * as api from '../api.js';
import * as extract from '../extract/index.js';
import { checkIcon, chevronIcon, choice, h, mark, meter, outIcon, outLink, trouble, waiting } from './dom.js';
import { divider, titleSize } from './divider.js';
import { appMessage, count, daysLeft, linkMessage, refreshMessage } from './messages.js';
import { chapterName, chapterRows, continueTarget, filterRows, isMidway, pageFraction, seriesFraction } from './progress.js';
import { refreshSeries } from './open.js';
import { hostOf, readerPath } from './routes.js';

const CHUNK = 50;
const ORDER_KEY = 'panel-reader.order';

export async function mountSeries(root, { route, signal, navigate, saver, setTitle }) {
  const main = h('main', { class: 'series' }, waiting('Opening the series'));
  root.append(
    h('header', { class: 'top' }, h('a', { class: 'home', href: '/', 'data-back': '/' }, mark(), 'Library')),
    main);
  let series;

  try {
    await saver.settled();
    series = await api.getSeries(route.id, signal);
  } catch (error) {
    if (signal.aborted || error.code === 'signed-out') return;
    main.replaceChildren(unavailable(error, () => navigate(location.pathname, { replace: true })));
    return;
  }

  const head = h('div', { class: 'series-head' });
  const card = h('div');
  const list = chapterList(() => series, refresh);
  head.append(card, settings());
  main.replaceChildren(head, list.node);
  drawCard();

  function drawCard() {
    setTitle(series.title);
    const target = continueTarget(series);
    const entry = target.chapter && series.progress.find(({ chapterUrl }) => chapterUrl === target.chapter.url);
    const begun = isMidway(entry);
    const name = target.chapter && chapterName(target.chapter);
    const text = {
      empty: 'No chapters were found. Look again, or open the series at its source.',
      new: count(series.chapters.length, 'chapter'),
      reading: name,
      done: `All ${count(series.chapters.length, 'chapter')} read`,
    }[target.state];
    const action = { new: 'Start reading', reading: 'Continue' }[target.state];
    card.replaceChildren(divider({
      series,
      title: h('h1', { class: `title-${titleSize(series.title)}`, tabindex: '-1' }, series.title),
      children: [
        h('p', { class: 'front-chapter' }, text),
        begun && h('p', null, `Page ${entry.page + 1} of ${entry.pageCount}`),
        series.until && h('p', null, daysLeft(series.until, Date.parse(api.time()))),
        meter(seriesFraction(series, target)),
        h('div', { class: 'actions' },
          action && h('a', { class: 'button', href: readerPath(series.id, target.chapter.url, target.page) }, action),
          outLink(series.sourceUrl, { class: 'source' }, h('span', null, hostOf(series.sourceUrl) || 'Source'), outIcon())),
      ],
    }));
  }

  async function refresh(say) {
    const before = series.chapters.length;
    say('Looking for new chapters');
    try {
      const updated = await refreshSeries(series, { api, extract, signal });
      if (!updated) {
        say('The site showed no chapters this time. The list is unchanged.');
        return;
      }
      series = updated;
      drawCard();
      list.draw();
      say(refreshMessage(before, series.chapters.length));
    } catch (error) {
      if (signal.aborted || error.code === 'signed-out') return;
      const { what, todo } = linkMessage(error);
      say(`${what} ${todo}`, true);
    }
  }

  /* Settings */

  function settings() {
    const status = h('p', { class: 'settings-status', role: 'status' });
    const layout = h('div', { class: 'settings-reading' });
    const drawLayout = () => layout.replaceChildren(
      choice({
        label: 'Layout', name: 'mode', value: series.mode,
        options: [['spread', 'Pages'], ['strip', 'Scroll']],
        onchange: (mode) => change({ mode }),
      }),
      series.mode === 'spread' ? choice({
        label: 'Reading direction', name: 'direction', value: series.direction,
        options: [['ltr', 'Left to right'], ['rtl', 'Right to left']],
        onchange: (direction) => change({ direction }),
      }) : '');

    async function change(changes) {
      const focused = document.activeElement?.value;
      const before = series;
      series = { ...series, ...changes };
      status.textContent = '';
      drawLayout();
      layout.querySelector(`input[value="${focused}"]`)?.focus();
      try {
        const saved = await api.changeSeries(series.id, changes);
        series = { ...series, ...pick(saved, Object.keys(changes)) };
        status.textContent = 'Saved.';
      } catch (error) {
        if (signal.aborted) return;
        series = before;
        drawLayout();
        status.textContent = `Not saved. ${appMessage(error).what}`;
      }
    }
    drawLayout();

    return h('details', { class: 'settings', open: matchMedia('(min-width: 720px)').matches },
      h('summary', null, 'Series settings', chevronIcon()),
      h('div', { class: 'settings-body' }, layout, status, !series.pick && rename(), !series.pick && remove()));
  }

  function rename() {
    const input = h('input', { class: 'field', id: 'name', type: 'text', value: series.title, autocomplete: 'off' });
    const status = h('p', { class: 'settings-status', role: 'status' });
    return h('form', {
      class: 'rename',
      novalidate: true,
      onsubmit: async (event) => {
        event.preventDefault();
        const title = input.value.trim();
        if (!title) {
          status.textContent = 'Give the series a name.';
          return;
        }
        try {
          series = { ...series, title: (await api.changeSeries(series.id, { title })).title };
          drawCard();
          status.textContent = 'Renamed.';
        } catch (error) {
          if (!signal.aborted) status.textContent = `Not renamed. ${appMessage(error).what}`;
        }
      },
    },
    h('label', { for: 'name' }, 'Name'),
    h('div', { class: 'field-row' }, input, h('button', { class: 'button button-line', type: 'submit' }, 'Rename')),
    status);
  }

  function remove() {
    const node = h('div', { class: 'remove' });
    const ask = h('button', { class: 'quiet quiet-trouble', type: 'button', onclick: confirm }, 'Remove from library');
    function confirm() {
      const status = h('p', { role: 'alert' });
      const keep = h('button', {
        class: 'button button-line', type: 'button',
        onclick: () => { node.replaceChildren(ask); ask.focus(); },
      }, 'Keep it');
      const go = h('button', {
        class: 'button button-trouble', type: 'button',
        onclick: async () => {
          go.disabled = true;
          try {
            await api.removeSeries(series.id);
            navigate('/', { replace: true, notice: `${series.title} was removed.` });
          } catch (error) {
            if (signal.aborted) return;
            go.disabled = false;
            status.textContent = `Not removed. ${appMessage(error).what}`;
          }
        },
      }, 'Remove');
      node.replaceChildren(
        h('p', { id: 'remove-question' }, `Remove ${series.title} and your place in it?`),
        h('div', { class: 'actions', role: 'group', 'aria-labelledby': 'remove-question' }, go, keep),
        status);
      keep.focus();
    }
    node.append(ask);
    return node;
  }
}

export function unavailable(error, retry) {
  const missing = error.status === 404;
  return trouble(appMessage(error),
    missing
      ? h('a', { class: 'button', href: '/' }, 'Go to the library')
      : h('button', { class: 'button', type: 'button', onclick: retry }, 'Try again'));
}

/* Chapters */

function chapterList(current, refresh) {
  let order = stored();
  let query = '';
  const heading = h('h2', null);
  const status = h('p', { class: 'chapters-status', role: 'status' });
  const items = h('div', { class: 'chapters-list' });
  const filter = h('input', {
    class: 'field', id: 'filter', type: 'search', inputmode: 'text', autocomplete: 'off', placeholder: 'Chapter number',
    'aria-label': 'Find a chapter',
    oninput: () => { query = filter.value; draw(); },
  });
  const look = h('button', {
    class: 'quiet', type: 'button', 'aria-label': 'Look for new chapters',
    onclick: async () => {
      look.disabled = true;
      await refresh((text, bad) => {
        status.textContent = text;
        status.classList.toggle('is-trouble', Boolean(bad));
      });
      look.disabled = false;
    },
  }, 'Look for new');
  const jump = h('button', { class: 'quiet', type: 'button', onclick: toPlace });
  const tools = h('div', { class: 'chapters-tools' }, filter, choice({
    label: 'Order', hideLabel: true, name: 'order', value: order,
    options: [['oldest', 'Oldest first'], ['newest', 'Newest first']],
    onchange: (value) => {
      order = value;
      store(value);
      draw();
    },
  }));

  function toPlace() {
    if (query) {
      query = '';
      filter.value = '';
      draw();
    }
    const link = items.querySelector('[data-place]');
    link.scrollIntoView({ block: 'center' });
    link.focus({ preventScroll: true });
  }

  function draw() {
    const series = current();
    const rows = chapterRows(series);
    const place = continueTarget(series);
    jump.textContent = place.chapter?.number != null ? `Go to ${place.chapter.number}` : 'Go to your place';
    jump.hidden = place.state !== 'reading' || place.index < 8;
    heading.textContent = count(rows.length, 'chapter');
    tools.hidden = rows.length < 2;
    let shown = filterRows(rows, query);
    if (order === 'newest' && !query.trim()) shown = shown.toReversed();
    if (!shown.length) {
      items.replaceChildren(h('p', { class: 'chapters-none' },
        rows.length ? `No chapter matches “${query.trim()}”.` : 'Nothing to read here yet.'));
      return;
    }
    // Chunks skip layout and paint while off screen, which keeps thousands of rows cheap.
    const chunks = [];
    for (let start = 0; start < shown.length; start += CHUNK) {
      const part = shown.slice(start, start + CHUNK);
      const chunk = h('ul', null, part.map((row) => chapterRow(series.id, row, row.chapter === place.chapter)));
      chunk.style.setProperty('--rows', String(part.length));
      chunks.push(chunk);
    }
    items.replaceChildren(...chunks);
  }

  draw();
  return {
    node: h('section', { class: 'chapters' },
      h('div', { class: 'chapters-head' }, heading, jump, look), status, tools, items),
    draw,
  };
}

function chapterRow(id, { chapter, entry, state }, isPlace) {
  const label = chapter.label || chapterName(chapter);
  return h('li', null, h('a', { class: `chapter is-${state}`, href: readerPath(id, chapter.url), title: label, 'data-place': isPlace },
    h('span', { class: 'chapter-label' }, label),
    state === 'read' && h('span', { class: 'chapter-state' }, h('span', { class: 'unseen' }, 'Read'), checkIcon()),
    state === 'reading' && h('span', { class: 'chapter-state' }, `Page ${entry.page + 1} of ${entry.pageCount}`),
    state === 'reading' && meter(pageFraction(entry))));
}

const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from[key]]));

function stored() {
  try {
    return localStorage.getItem(ORDER_KEY) === 'newest' ? 'newest' : 'oldest';
  } catch {
    return 'oldest';
  }
}
function store(value) {
  try {
    localStorage.setItem(ORDER_KEY, value);
  } catch {
    // Storage can be off; the choice then lasts for this visit only.
  }
}
