import { h, isWebUrl } from './dom.js';

/** The place of one page: its image, a quiet stand-in while it loads, or a failure panel. */
export function createSlot(index, store) {
  const el = h('div', { class: 'reader-slot' });
  let shows = null;

  function render() {
    const status = store.status(index);
    const image = store.image(index);
    const next = status === 'ready' ? image : status === 'failed' ? 'failed' : 'waiting';
    if (next === shows) return;
    shows = next;
    if (next === 'failed') el.replaceChildren(failure());
    else if (next === 'waiting') el.replaceChildren(h('span', { class: 'reader-waiting', text: index + 1 }));
    // When pairing shifts, a page can be in the spread on screen and in the one beside it.
    else el.replaceChildren(image.parentNode?.isConnected ? image.cloneNode() : image);
  }

  const failure = () => h('div', { class: 'reader-broken' }, h('div', {},
    h('p', { text: `Page ${index + 1} didn’t load` }),
    h('div', { class: 'reader-actions' },
      h('button', { type: 'button', class: 'reader-button', text: 'Try again', onclick: () => store.retry(index) }),
      // Some sites show their images on their own pages only.
      isWebUrl(store.chapterUrl) && h('a', {
        class: 'reader-button', href: store.chapterUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open the original page',
      }))));

  render();
  return {
    el,
    index,
    render,
    place({ left, top, width, height }) {
      Object.assign(el.style, {
        left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
      });
    },
  };
}
