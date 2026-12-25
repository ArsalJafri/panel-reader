/** The drawn cover for a series without a picture: a title set to fit, over an empty comic page
 *  whose panels are laid out from the title, so each series keeps its own. No DOM. */

const WIDTH = 88;        // room for the title, in hundredths of the cover's width
const LINE = 0.94;

/** Rough width of text in Barlow Condensed, in ems. Full-width scripts take a whole em. */
function ems(text) {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code >= 0x1100 && !(code >= 0x1e00 && code <= 0x2bff)) width += 1.02;
    else if (/[ilIj.,'!:;| ]/.test(char)) width += 0.25;
    else if (/[mwMW@]/.test(char)) width += 0.7;
    else if (/[A-Z0-9]/.test(char)) width += 0.5;
    else width += 0.45;
  }
  return width;
}

function linesAt(words, size) {
  const room = WIDTH / size;
  let lines = 1;
  let used = 0;
  for (const word of words) {
    const width = ems(word);
    if (width > room) {
      lines += Math.ceil(width / room) - (used ? 0 : 1);
      used = width % room;
    } else if (used && used + 0.25 + width > room) {
      lines += 1;
      used = width;
    } else {
      used += (used ? 0.25 : 0) + width;
    }
  }
  return lines;
}

/**
 * The largest type at which the title fits its zone, and how tall it then stands.
 * Both in hundredths of the cover's width.
 */
export function fitTitle(title, height = 74) {
  const words = title.trim().split(/\s+/);
  const longest = Math.max(...words.map(ems));
  for (let size = 34; size > 9; size -= 1) {
    const tall = linesAt(words, size) * size * LINE;
    if (longest * size <= WIDTH && tall <= height) return { size, tall };
  }
  return { size: 9, tall: height };
}

export function hash(text) {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.codePointAt(0), 16777619);
  return value >>> 0;
}

/**
 * Panels as polygons in a 100 by `height` box: two to four tiers, each cut into one to three
 * panels by slanted gutters. Exactly one panel is solid and one is toned.
 */
export function panelPage(title, height) {
  let seed = hash(title);
  const next = (n) => {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9 >>> 0;
    return (seed >>> 8) % n;
  };
  const gutter = 2.6;
  const tiers = height < 60 ? 2 : height < 95 ? 2 + next(2) : 3 + next(2);
  const weights = Array.from({ length: tiers }, () => 3 + next(4));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const room = height - gutter * (tiers - 1);
  const panels = [];
  let top = 0;
  let previous = 0;
  for (const weight of weights) {
    const bottom = top + room * weight / total;
    let cuts = 1 + next(3);
    if (cuts === previous) cuts = cuts % 3 + 1;
    previous = cuts;
    let left = [0, 0];
    for (let i = 1; i <= cuts; i += 1) {
      const middle = 100 * i / cuts + (i < cuts ? next(17) - 8 : 0);
      const lean = i < cuts ? next(9) - 4 : 0;
      const right = i < cuts ? [middle + lean, middle - lean] : [100, 100];
      const inset = i < cuts ? gutter / 2 : 0;
      panels.push({
        points: [[left[0], top], [right[0] - inset, top], [right[1] - inset, bottom], [left[1], bottom]],
        fill: 'open',
      });
      left = [right[0] + inset, right[1] + inset];
    }
    top = bottom + gutter;
  }
  const solid = next(panels.length);
  panels[solid].fill = 'solid';
  if (panels.length > 1) panels[(solid + 1 + next(panels.length - 1)) % panels.length].fill = 'tone';
  return panels;
}
