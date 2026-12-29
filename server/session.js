import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.js';
import { Limit } from './limit.js';

const cookieName = 'panel-reader';
const lifetimeSeconds = 365 * 24 * 60 * 60;

const sameSecret = (a, b) => timingSafeEqual(
  createHash('sha256').update(a).digest(),
  createHash('sha256').update(b).digest(),
);

/**
 * Wrong guesses are counted for everyone together: a caller can invent its own address, so a
 * limit per address would limit nobody.
 */
export function createSessions(passcode, { limit = new Limit({ burst: 10, refillMs: 6000 }), now = Date.now } = {}) {
  // Derived from the passcode, so a new passcode signs every device out. scrypt, so that a
  // stolen cookie is no shortcut to guessing the passcode.
  const key = scryptSync(passcode, 'panel-reader-session', 32);
  const sign = (issued) => createHmac('sha256', key).update(issued).digest('base64url');

  const cookie = (req, value, maxAge) => {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0].trim();
    const secure = req.socket.encrypted || proto === 'https' ? '; Secure' : '';
    return `${cookieName}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
  };

  return {
    isSignedIn(req) {
      const ours = (req.headers.cookie ?? '').split(';').map((pair) => pair.trim().split('='))
        .filter(([name]) => name === cookieName);
      // A browser sends one. Checking hundreds would let a stranger spend our time.
      return ours.slice(0, 4).some(([, value = '']) => {
        const [issued, signature = ''] = value.split('.');
        if (!sameSecret(signature, sign(issued))) return false;
        const age = now() / 1000 - Number(issued);
        return age > -300 && age < lifetimeSeconds;
      });
    },

    /** Returns the cookie to set, or throws. */
    signIn(req, guess) {
      // The limit holds back wrong guesses only, or a stranger could keep the owner out.
      if (typeof guess !== 'string' || !sameSecret(guess, passcode)) {
        limit.check();
        limit.count();
        throw new HttpError(401, 'wrong-passcode');
      }
      const issued = String(Math.floor(now() / 1000));
      return cookie(req, `${issued}.${sign(issued)}`, lifetimeSeconds);
    },

    signOut: (req) => cookie(req, '', 0),
  };
}
