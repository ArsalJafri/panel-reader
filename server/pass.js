import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const day = 24 * 60 * 60 * 1000;
export const keepMs = 7 * day;
export const tryMs = 10 * 60 * 1000;

const hostOf = (url) => new URL(url).host.replace(/^www\./, '');

/** Whether two addresses belong to one site, give or take a subdomain. */
export function sameSite(a, b) {
  const [x, y] = [hostOf(a), hostOf(b)];
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/**
 * What lets a visitor read one site until a certain time. It says so itself and is signed, so
 * nothing about visitors has to be stored: "<until>|<host>|<signature>", until in milliseconds.
 */
export function createPasses(passcode, { now = Date.now } = {}) {
  const key = scryptSync(passcode, 'panel-reader-pass', 32);
  const sign = (text) => createHmac('sha256', key).update(text).digest();

  return {
    issue(url, lasts) {
      const text = `${now() + lasts}|${hostOf(url)}`;
      return `${text}|${sign(text).toString('base64url')}`;
    },
    covers(pass, url) {
      const [until, host, signature] = String(pass ?? '').split('|');
      const given = Buffer.from(signature ?? '', 'base64url');
      const right = sign(`${until}|${host}`);
      return given.length === right.length && timingSafeEqual(given, right)
        && Number(until) > now() && sameSite(`https://${host}`, url);
    },
  };
}
