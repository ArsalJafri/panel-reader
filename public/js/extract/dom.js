export const clean = (text) => (text ?? '').replace(/[\s\u00a0]+/g, ' ').trim();

export const textOf = (el) => clean(el?.textContent);

/** What a link says, falling back to the words an icon-only link carries. */
export const labelOf = (el) => textOf(el) || clean(
  el.getAttribute('aria-label') || el.getAttribute('title') || el.querySelector('img[alt]')?.getAttribute('alt'),
);

export function meta(doc, name) {
  const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
  return clean(el?.getAttribute('content'));
}

export const names = (el) =>
  `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`.toLowerCase().split(/\s+/).filter(Boolean);

export function* ancestors(el) {
  for (let node = el.parentElement; node; node = node.parentElement) yield node;
}

const NOISE_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);
const NOISE_NAME = /^(masthead|header|footer)$|(^|[-_])(nav|navigation|navbar|menu|langmenu|sidebar|related|recommend(ed|ations?)?|popular|trending|comments?|respond|share|social|breadcrumbs?|ads?|advert\w*|sponsor\w*|promo)([-_]|$)/;
// Such as has-sidebar or sidebar-hidden: they describe the page around the block.
const LAYOUT_NAME = /^(has|no|with)[-_]|[-_](hidden|none|off)$/;

function isNoise(el) {
  if (NOISE_TAGS.has(el.tagName)) return true;
  if (el.tagName === 'BODY' || el.tagName === 'HTML') return false;
  if (!names(el).some((name) => NOISE_NAME.test(name) && !LAYOUT_NAME.test(name))) return false;
  // A wrapper around the page heading is the page itself, whatever its class says.
  return !el.querySelector('h1');
}

/** Returns a test for "sits in a menu, sidebar, footer, related or advert block". */
export function noiseTest() {
  const seen = new Map();
  return function inNoise(el) {
    if (!el) return false;
    if (!seen.has(el)) seen.set(el, isNoise(el) || inNoise(el.parentElement));
    return seen.get(el);
  };
}
