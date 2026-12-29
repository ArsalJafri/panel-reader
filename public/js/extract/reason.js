import { clean, meta, noiseTest, textOf } from './dom.js';
import { slugify } from './titles.js';
import { segments } from './url.js';
import { parseUrl } from './number.js';

const CHALLENGE_TITLE = /^(just a moment|attention required|ddos-guard|checking your browser|one more step|verify(ing)? you are human|access denied)/i;
const LOGIN_TEXT = /(log ?in|sign ?in|log ?ged in|signed in|register|subscribe|purchase|buy|unlock)\b.{0,40}\b(to|before|in order to) (read|view|continue|access|see|unlock)|(must|need to|have to|please) (be )?(log|sign|logged|signed) ?in\b|(chapter|episode|content) is (locked|premium|for members|for subscribers)|unlock (this|the) (chapter|episode)/i;

function visibleText(doc) {
  const copy = doc.querySelector('body')?.cloneNode(true);
  if (!copy) return '';
  for (const el of copy.querySelectorAll('script, style, noscript, template')) el.remove();
  return clean(copy.textContent);
}

const scripts = (doc) => [...doc.querySelectorAll('script')];

/** The page is a bot check and not a chapter that happens to have such a title. */
export function isChallenge(doc) {
  const title = textOf(doc.querySelector('title'));
  return (CHALLENGE_TITLE.test(title) && doc.querySelectorAll('img').length < 3) || scripts(doc).some((el) => el.textContent.includes('_cf_chl_opt'));
}

/** Why a page without any readable images cannot be read. */
export function whyUnreadable(doc, url) {
  const text = visibleText(doc);
  const captcha = doc.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile, #challenge-form, [id*="captcha"]');
  if (isChallenge(doc) || (captcha && text.length < 600 && !doc.querySelector('input[type="password"]'))) return 'challenge';

  const loginAddress = segments(url).some((part) => /^(log-?in|sign-?in|wp-login\.php|auth)$/i.test(part));
  const inNoise = noiseTest();
  const inPopup = (el) => inNoise(el) || el.closest('[class*="modal"], [class*="popup"], [class*="dropdown"], [role="dialog"], [hidden]');
  const form = [...doc.querySelectorAll('input[type="password"]')].some((el) => !inPopup(el));
  if (loginAddress || form || LOGIN_TEXT.test(text)) return 'login';

  const wantsScript = [...doc.querySelectorAll('noscript')].some((el) => /(enable|requires?|turn on)\b.{0,30}javascript|javascript.{0,40}(enabled?|required|disabled)/i.test(el.textContent));
  const appShell = text.length < 200 && scripts(doc).length > 0;
  const placeholders = '#readerarea, #reader, .reader, #viewer, .viewer, .reading-content, [id*="chapter"], [class*="chapter"]';
  const emptyReader = scripts(doc).length > 0 && doc.querySelector(placeholders) !== null;
  const knownChapter = Boolean(parseUrl(url)) && scripts(doc).length > 0;
  return wantsScript || appShell || emptyReader || knownChapter ? 'needs-javascript' : 'no-images';
}

/**
 * A cover worth showing: not the site's logo. A picture that the page itself shows as the cover
 * of this series comes first. og:image is made for sharing, and may not load anywhere else.
 */
export function findCover(doc, resolveHref, seriesTitle) {
  const usable = (href) => {
    const src = resolveHref(href);
    return src && !/(logo|favicon|icon|avatar|default|placeholder)[^/]*$|\.svg$/i.test(src) ? src : null;
  };
  const named = [...doc.querySelectorAll('img[alt]')]
    .filter((img) => seriesTitle && slugify(img.getAttribute('alt')) === slugify(seriesTitle))
    .map((img) => usable(img.getAttribute('data-src') ?? img.getAttribute('src')))
    .find((src) => src && /[/_-]covers?[/_.-]/i.test(new URL(src).pathname));
  if (named) return named;
  const shared = usable(meta(doc, 'og:image'));
  if (shared) return shared;
  const img = doc.querySelector('.summary_image img, .thumb img, img[class*="cover"], [class*="cover"] img');
  return img ? usable(img.getAttribute('data-src') ?? img.getAttribute('data-lazy-src') ?? img.getAttribute('src')) : null;
}
