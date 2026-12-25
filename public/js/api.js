/** Everything that talks to the server. The only file that calls fetch. */
import { createBackup, deviceStore } from './backup.js';
import { createClock } from './clock.js';

export class ApiError extends Error {
  /** @param {string} code the server's error code, or 'offline' / 'server-error' / 'signed-out' */
  constructor(code, status = 0) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.reason = code;
    this.status = status;
  }
}

let signedOut = () => {};
/** Called whenever a request that matters to the reader is answered with 401. */
export function onSignedOut(handler) { signedOut = handler; }

export const pageUrl = (url) => `/api/page?${new URLSearchParams({ url })}`;
export const imageUrl = (src, from) =>
  `/api/image?${new URLSearchParams(from ? { url: src, from } : { url: src })}`;

const seriesUrl = (id) => `/api/series/${encodeURIComponent(id)}`;

const WAKING = 90_000;   // a sleeping free server takes about a minute to answer
const SLOW = 3000;
const PAUSE = 2000;

const clock = createClock();
/** Now, by the server's clock. */
export const { time } = clock;

const backup = createBackup({ request, store: deviceStore(), time });

/**
 * One request, and for reads as many as a waking server needs: its host answers 502 to 504, or
 * the browser gives up on the connection first. A failure at once is no sleeping server.
 */
async function request(path, { method = 'GET', body, signal, keepalive } = {}) {
  const started = Date.now();
  const mayRepeat = () => method === 'GET' && Date.now() - started < WAKING;
  for (;;) {
    let response = null;
    try {
      response = await fetch(path, {
        method,
        signal,
        keepalive,
        credentials: 'same-origin',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const waited = Date.now() - started > SLOW;
      if (!waited || !mayRepeat() || globalThis.navigator?.onLine === false) throw new ApiError('offline');
    }
    clock.hear(response?.headers.get('date'));
    if (response && !(isGateway(response) && mayRepeat())) return response;
    await new Promise((done) => { setTimeout(done, PAUSE); });
    signal?.throwIfAborted();
  }
}

/** An error of the host in front of the app; the app's own errors are JSON. */
function isGateway({ status, headers }) {
  return status >= 502 && status <= 504 && !headers.get('content-type')?.startsWith('application/json');
}

async function send(path, { quiet, ...options } = {}) {
  const response = await backup.send(path, options);
  if (response.ok) return response;
  const code = await response.json().then((data) => data?.error, () => null);
  if (response.status === 401 && !quiet) {
    signedOut();
    throw new ApiError('signed-out', 401);
  }
  throw new ApiError(typeof code === 'string' ? code : 'server-error', response.status);
}

const json = async (path, options) => (await send(path, options)).json();

export async function signIn(passcode) {
  await send('/api/session', { method: 'POST', body: { passcode }, quiet: true });
  backup.restart();
}
/** Also forgets this device's copy, since the device may be shared. */
export async function signOut() {
  await send('/api/session', { method: 'DELETE', quiet: true });
  await backup.forget();
}

/** The page fetcher handed to the extraction code. */
export async function fetchPage(url, signal) {
  const response = await send(pageUrl(url), { signal });
  return {
    html: decode(await response.arrayBuffer(), response.headers.get('content-type')),
    finalUrl: response.headers.get('x-final-url') || url,
  };
}

/** The server passes the source's bytes and charset through; response.text() would assume UTF-8. */
function decode(bytes, contentType) {
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType ?? '')?.[1] ?? 'utf-8';
  let decoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder(); // a charset name no browser knows
  }
  return decoder.decode(bytes);
}

/** {series, kept}: kept is 'saved', 'failing', or 'none' when only devices hold a copy. */
export const listLibrary = (signal) => json('/api/series', { signal });
export const listSeries = async (signal) => (await listLibrary(signal)).series;
export const getSeries = (id, signal) => json(seriesUrl(id), { signal });

export async function saveSeries(series, signal) {
  // Asks the browser not to clear this device's copy when it runs short of space.
  globalThis.navigator?.storage?.persist?.().catch(() => {});
  const saved = await json('/api/series', { method: 'POST', body: series, signal });
  backup.saved(saved);
  return saved;
}
export async function changeSeries(id, changes) {
  const saved = await json(seriesUrl(id), { method: 'PATCH', body: changes });
  backup.saved(saved);
  return saved;
}
export async function removeSeries(id) {
  // Sent while the page is being hidden, there may be no later moment to note it here.
  const hidden = globalThis.document?.visibilityState === 'hidden';
  if (hidden) backup.removed(id);
  await send(seriesUrl(id), { method: 'DELETE', keepalive: true });
  if (!hidden) backup.removed(id);
}

/** The whole library as the text of the file to download. */
export const exportLibrary = async () => (await send('/api/export')).text();
export async function importLibrary(text) {
  const result = await json('/api/import', { method: 'POST', body: text });
  backup.refresh();
  return result;
}

/** keepalive lets the last save outlive the page; quiet because it must never interrupt reading. */
export function putProgress(id, progress) {
  backup.progressed(id, progress);
  // Sent while the page is being hidden, there may be no later moment to write it.
  if (globalThis.document?.visibilityState === 'hidden') backup.write();
  return send(`${seriesUrl(id)}/progress`, { method: 'PUT', body: progress, keepalive: true, quiet: true });
}

/** For when the page is being hidden and may not come back. */
export const keepCopy = () => backup.write();
