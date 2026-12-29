import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';
import * as validate from '../public/js/validate.js';

const tries = 3;

/** The id git gives a file with these bytes. GitHub wants it to know what a save replaces. */
const blobId = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

/**
 * Keeps the library in a file of a private GitHub repository, since the host loses its disk and
 * a private window loses the device's copy. The file must exist: GitHub answers 404 for a missing
 * file and for a key that may not see it alike, and the second must never pass for an empty library.
 *
 * @param {object} store see openStore
 * @param {{repo:string, token:string, fetch?:Function, delayMs?:number}} [place] without it nothing is kept
 * @param {(text:string) => void} [log]
 */
export function createVault(store, place, log = console.error) {
  if (!place) return { state: () => 'none', isReady: () => true, async ready() {}, changed() {}, async flush() {} };

  const { repo, token, fetch = globalThis.fetch, delayMs = 60_000 } = place;
  let kept = null;       // id of the file as last read or written; null until it has been read
  let loading = null;
  let saving = null;
  let timer = null;
  let failing = false;
  let alone = false;     // whether the server before this one can no longer be saving

  const request = (path, method = 'GET', body = undefined) => fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      accept: method === 'GET' ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'panel-reader',
      'x-github-api-version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });

  /** GitHub says 404 for a wrong name, a missing file and a key without access alike. */
  async function whyMissing() {
    const user = await request('/user');
    const owner = user.ok ? (await user.json()).login : `nobody (${user.status})`;
    const seen = (await request(`/repos/${repo}`)).ok;
    return `. The key belongs to ${owner} and ${seen ? 'sees' : 'does not see'} the repository ${repo}`;
  }

  async function ask(method, body) {
    const response = await request(`/repos/${repo}/contents/library.json`, method, body);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok && !(method === 'PUT' && response.status === 409)) {
      const why = response.status === 404 ? await whyMissing().catch(() => '') : '';
      throw new Error(`GitHub answered ${response.status} to ${method}${why}`);
    }
    return { conflict: response.status === 409, bytes };
  }

  /** Merges, so it also serves when another server saved in the meantime. */
  async function load() {
    const { bytes } = await ask('GET');
    store.importAll(validate.library(JSON.parse(bytes.toString('utf8'))));
    kept = blobId(bytes);
  }

  async function save() {
    if (!alone) {
      await load();
      alone = true;
    }
    for (let i = 0; i < tries; i += 1) {
      const bytes = Buffer.from(JSON.stringify({ version: 1, ...store.exportAll() }));
      if (blobId(bytes) === kept) return;
      const { conflict } = await ask('PUT', {
        message: 'Save the library', content: bytes.toString('base64'), sha: kept,
      });
      if (!conflict) {
        kept = blobId(bytes);
        return;
      }
      await load();
    }
    throw new Error('the file kept changing');
  }

  function changed() {
    timer ??= setTimeout(flush, delayMs).unref();
  }

  async function flush() {
    if (saving) {
      await saving;
      return timer ? flush() : undefined;
    }
    clearTimeout(timer);
    timer = null;
    if (!kept) return undefined;         // nothing can have changed before the library was read
    saving = save().then(
      () => { failing = false; },
      (error) => {
        failing = true;
        log(`The library was not saved: ${error.message}`);
        changed();
      },
    );
    await saving;
    saving = null;
    return undefined;
  }

  return {
    /** What the reader should know: 'saved', or 'failing' while the last save did not get through. */
    state: () => (failing ? 'failing' : 'saved'),
    isReady: () => kept !== null,
    /** Until the library has been read, an empty one must not be shown in its place. */
    async ready() {
      if (kept) return;
      loading ??= load().finally(() => { loading = null; });
      try {
        await loading;
        changed(); // the server before this one may save as it stops, after this one has read
      } catch (error) {
        log(`The library could not be read: ${error.message}`);
        throw new HttpError(503, 'library-unreachable');
      }
    },
    changed,
    flush,
  };
}
