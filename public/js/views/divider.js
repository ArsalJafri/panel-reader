import { h } from './dom.js';
import { cover } from './cover.js';

/** A divider pulled to the front: its tab carries the title, its card the cover and the state. */
export function divider({ series, title, coverLink, children, className = '' }) {
  const picture = cover(series, { eager: true });
  return h('article', { class: `divider ${className}` },
    h('div', { class: 'divider-tab tab' }, title),
    h('div', { class: 'divider-card on-board' },
      coverLink ? h('a', { class: 'divider-cover', href: coverLink, tabindex: '-1', 'aria-hidden': 'true' }, picture)
        : h('div', { class: 'divider-cover' }, picture),
      h('div', { class: 'divider-text' }, children)));
}

/** Titles run from "Berserk" to a full sentence; the tab steps its type down to match. */
export const titleSize = (title) => (title.length > 48 ? 'long' : title.length > 24 ? 'medium' : 'short');
