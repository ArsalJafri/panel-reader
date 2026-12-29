import { h, isWebUrl } from './dom.js';

/** The quiet page past either end of a chapter. */
export function chapterCard(side, { label, link, onGo, onExit }) {
  const atEnd = side === 'end';
  const heading = link ? link.label : 'No more chapters yet';
  return h('div', { class: `reader-card is-${side}` },
    h('p', { class: 'reader-card-note', text: atEnd ? `End of ${label}` : `Before ${label}` }),
    heading && h('h2', { class: 'reader-card-title', text: heading }),
    link
      ? h('button', {
        type: 'button',
        class: atEnd ? 'reader-button is-main' : 'reader-button',
        text: atEnd ? 'Next chapter' : 'Previous chapter',
        onclick: onGo,
      })
      : h('button', { type: 'button', class: 'reader-button', text: 'Back to the series', onclick: onExit }));
}

const REASONS = {
  'no-images': 'The page opened, but there are no comic pages on it.',
  'needs-javascript': 'This site only draws its pages with JavaScript, which Panel Reader can’t run.',
  login: 'This site wants a sign-in before it shows the chapter.',
  challenge: 'This site is checking for bots and didn’t let Panel Reader in.',
  'bad-link': 'The link to this chapter isn’t a web address Panel Reader can open.',
  'not-found': 'The site says this page doesn’t exist.',
  blocked: 'The site refused to send the page.',
  'no-pass': 'This link has run out. Paste it again to keep reading.',
  'library-unreachable': 'This series can’t be reached right now. Try again in a moment.',
  webtoon: 'WEBTOON shows its images on its own pages only.',
  'slow-down': 'That was a lot of chapters at once. Wait a few seconds, then try again.',
  'busy-today': 'This free reader has fetched all it may for today. Try again tomorrow.',
  unreachable: 'The site didn’t answer. It may be down, or you may be offline.',
};

export function loadingState(label) {
  return h('div', { class: 'reader-state is-loading', role: 'status' },
    h('p', { text: label ? `Opening ${label}` : 'Opening the chapter' }),
    h('div', { class: 'reader-loading-bar' }));
}

export function failedState({ label, reason, url, onRetry, onExit }) {
  return h('div', { class: 'reader-state is-failed', role: 'alert' },
    h('h2', { class: 'reader-card-title', text: label ? `${label} didn’t open` : 'This chapter didn’t open' }),
    h('p', { text: REASONS[reason] ?? 'Something went wrong while opening the page.' }),
    h('div', { class: 'reader-actions' },
      h('button', { type: 'button', class: 'reader-button is-main', text: 'Try again', onclick: onRetry }),
      isWebUrl(url) && h('a', {
        class: 'reader-button',
        href: url,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: 'Open the original page',
      }),
      h('button', { type: 'button', class: 'reader-button', text: 'Back', onclick: onExit })));
}
