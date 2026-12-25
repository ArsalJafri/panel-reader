const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** A printed page is about 1.5 times as tall as it is wide; a webtoon slice is far taller. */
const TALL = 2;

export function guessReading({ pages = [], url = '', title = '' }) {
  const words = `${url} ${title}`.toLowerCase();
  const shapes = pages.filter((p) => p.width && p.height).map((p) => p.height / p.width);
  const tall = shapes.length > 0 && median(shapes) >= TALL;
  if (tall || /manhwa|manhua|webtoon/.test(words)) return { mode: 'strip', direction: 'ltr' };
  return { mode: 'spread', direction: words.includes('manga') ? 'rtl' : 'ltr' };
}
