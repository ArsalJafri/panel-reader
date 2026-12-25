import { h, svg } from './dom.js';
import { imageUrl } from '../api.js';
import { isWebUrl } from './routes.js';
import { fitTitle, hash, panelPage } from './covertype.js';

/**
 * The picture straight from its site, else through the server, else a drawn cover. A picture
 * wider than tall is a banner: it becomes the top of a drawn cover instead of being cropped.
 */
export function cover(series, { eager = false } = {}) {
  const box = h('div', { class: 'cover' });
  if (!series.coverUrl || !isWebUrl(series.coverUrl)) {
    box.append(drawnCover(series.title));
    return box;
  }
  const image = h('img', {
    alt: '',
    referrerpolicy: 'no-referrer',
    loading: eager ? 'eager' : 'lazy',
    decoding: 'async',
  });
  let viaServer = false;
  const next = () => {
    if (viaServer) box.replaceChildren(drawnCover(series.title));
    else {
      viaServer = true;
      image.src = imageUrl(series.coverUrl, series.sourceUrl);
    }
  };
  image.addEventListener('error', next);
  image.addEventListener('load', () => {
    if (image.naturalWidth < 40) next();
    else if (image.naturalWidth > image.naturalHeight * 1.1) {
      box.replaceChildren(drawnCover(series.title, image));
    }
  });
  image.src = series.coverUrl;
  box.append(image);
  return box;
}

// The cover is 100 by 150 units, with a margin of 6 all round and between its parts.
function drawnCover(title, banner) {
  const drawn = h('div', { class: `drawn drawn-${hash(title) % 3}`, 'aria-hidden': 'true' });
  const top = banner ? Math.min(90, 100 * banner.naturalHeight / banner.naturalWidth) + 6 : 6;
  const { size, tall } = fitTitle(title, banner ? 126 - top : 74);
  const name = h('span', { class: 'drawn-title' }, title);
  name.style.setProperty('--fit', `${size}cqi`);
  if (banner) {
    banner.classList.add('drawn-banner');
    drawn.append(banner);
  }
  drawn.append(name);
  const left = 150 - top - tall - 0.2 * size - 12;
  if (left > 24) drawn.append(panels(title, left / 0.88));
  return drawn;
}

function panels(title, height) {
  return svg('svg', { class: 'drawn-panels', viewBox: `-1 -1 102 ${Math.round(height + 2)}` },
    ...panelPage(title, height).map(({ points, fill }) => svg('polygon', {
      class: `panel-${fill}`,
      points: points.map((point) => point.map((value) => value.toFixed(1)).join(',')).join(' '),
    })));
}
