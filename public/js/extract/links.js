import { inTaxonomy, parseBareUrl, parseUrl } from './number.js';
import { isGeneric, isIndexSlug, slugify } from './titles.js';
import { isHome, resolve, sameSite, segments, urlKey, withoutHash } from './url.js';
import { labelOf, names, textOf } from './dom.js';

const TURN = {
  prev: {
    text: /^[\s«‹<←|]*(prev|previous)([\s:]+(chapter|episode|issue|comic|chap|ep)\b.*)?[\s«‹<←]*$/i,
    name: /(^|[-_])(prev|previous)([-_]?(btn|button|link|page|chap(ter)?|post))?$/,
    script: /["']?prevUrl["']?\s*:\s*("(?:[^"\\]|\\.)*")/,
  },
  next: {
    text: /^[\s»›>→|]*next([\s:]+(chapter|episode|issue|comic|chap|ep)\b.*)?[\s»›>→]*$/i,
    name: /(^|[-_])next([-_]?(btn|button|link|page|chap(ter)?|post))?$/,
    script: /["']?nextUrl["']?\s*:\s*("(?:[^"\\]|\\.)*")/,
  },
};

const LIST_PAGE = /^(all|view all|see all)?\s*((chapter|episode|comic|issue)s?\s+(list|index|archive)|archives?|table of contents)$|^(all|view all|see all) (chapters|episodes|comics|issues|thumbnails)$/i;

/** An unnumbered chapter such as a prologue sits beside its numbered ones. */
function inSeries(href, series) {
  const path = `/${segments(href).join('/')}`;
  return path !== series && path.startsWith(series);
}

/** Previous or next chapter; null when the link is dead or leads out of the series. */
export function findTurn(doc, url, base, direction, seriesUrl) {
  const { text, name, script } = TURN[direction];
  const current = parseUrl(url);

  const accept = (href) => {
    const target = resolve(href, base);
    if (!target || !sameSite(target, url) || urlKey(target) === urlKey(url)) return null;
    if (seriesUrl && urlKey(target) === urlKey(seriesUrl)) return null;
    const other = parseUrl(target);
    if (current && other && other.series !== current.series) return null;
    if (current && !other && (current.opaque || !inSeries(target, current.series))) return null;
    if (parseBareUrl(url) && !other && !parseBareUrl(target)) return null;
    return withoutHash(target);
  };

  const links = [...doc.querySelectorAll('a[href]')];
  const rels = [...doc.querySelectorAll('a[rel][href], link[rel][href]')]
    .filter((el) => el.getAttribute('rel').toLowerCase().split(/\s+/).includes(direction));
  const byText = links.filter((el) => text.test(labelOf(el)));
  const byName = links.filter((el) => [...names(el), ...(el.parentElement ? names(el.parentElement) : [])].some((n) => name.test(n)));
  for (const el of [...rels, ...byText, ...byName]) {
    const target = accept(el.getAttribute('href'));
    if (target) return target;
  }

  for (const el of doc.querySelectorAll('script')) {
    const match = script.exec(el.textContent);
    if (!match) continue;
    try {
      const target = accept(JSON.parse(match[1]));
      if (target) return target;
    } catch {
      // Not a JSON string after all.
    }
  }
  return null;
}

/**
 * The page that lists the chapters. `sure` is false when it was found by its wording alone, so
 * the caller should check that it lists this chapter before trusting it.
 * @returns {null|{url:string, text:string, sure:boolean}}
 */
export function findSeriesLink(doc, url, base, seriesTitle) {
  const here = urlKey(url);
  const links = [...doc.querySelectorAll('a[href]')]
    .map((el) => ({ el, text: textOf(el), url: resolve(el.getAttribute('href'), base) }))
    .filter((link) => link.url && sameSite(link.url, url) && urlKey(link.url) !== here)
    .filter((link) => !parseUrl(link.url) && !inTaxonomy(link.url))
    .map((link) => ({ ...link, url: withoutHash(link.url) }));
  // Several links lead to the same page; the one that says a name is the useful one.
  const pick = (test, sure) => {
    const hits = links.filter(test);
    if (!hits.length) return null;
    const same = hits.filter((link) => urlKey(link.url) === urlKey(hits[0].url));
    const named = same.find((link) => link.text && !isGeneric(link.text) && !LIST_PAGE.test(link.text));
    return { url: hits[0].url, text: named?.text ?? '', sure };
  };

  const series = parseUrl(url)?.series.split('?')[0] ?? '';
  const slug = series.split('/').at(-1);
  const lastPart = (href) => (segments(href).at(-1) ?? '').replace(/\.\w+$/, '');
  const inTrail = (el) => el.closest('[class*="breadcrumb"], [itemtype*="BreadcrumbList"], [aria-label*="readcrumb"]');
  const titled = (link) => seriesTitle && slugify(link.text) === slugify(seriesTitle);

  return (
    pick((link) => slug && !isGeneric(slug) && `/${segments(link.url).join('/')}` === series, true)
    ?? pick((link) => slug && !isGeneric(slug) && lastPart(link.url) === slug, true)
    ?? pick((link) => inTrail(link.el) && !isHome(link.url) && !isGeneric(link.text) && !isIndexSlug(link.url), true)
    ?? pick((link) => titled(link) && !isHome(link.url), true)
    ?? pick((link) => LIST_PAGE.test(labelOf(link.el)), false)
    ?? pick((link) => titled(link) && isHome(link.url), false)
  );
}
