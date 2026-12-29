import http from 'node:http';
import { join } from 'node:path';
import { connectionOf } from './address.js';
import { projectRoot } from './config.js';
import { HttpError, badRequest, notFound } from './errors.js';
import { createAllowance } from './limit.js';
import { parseLink } from './outbound.js';
import { createPasses, keepMs, sameSite, tryMs } from './pass.js';
import { sendPage } from './proxy.js';
import { createSessions } from './session.js';
import { sendStatic } from './static.js';
import { openStore } from './store.js';
import { createUsage } from './usage.js';
import { createVault } from './vault.js';
import * as validate from './validate.js';

const megabyte = 1024 * 1024;
const bodyLimits = { session: 4096, link: 8192, import: 20 * megabyte, other: 4 * megabyte };

const commonHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
  'cross-origin-resource-policy': 'same-origin',
};

function sendJson(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...headers,
  }).end(body);
}

const sendNothing = (res, headers = {}) => res.writeHead(204, { 'cache-control': 'no-store', ...headers }).end();

async function readJson(req, limit) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'json-required');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume(); // so that the answer still reaches a client that is busy sending
      throw new HttpError(413, 'too-large', { connection: 'close' });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw badRequest();
  }
}

/**
 * Who is asking, as the proxy in front of this server says. Cloudflare, which stands before the
 * host, sets the first of these itself. A visitor can write into the second.
 */
const visitorOf = (req) => connectionOf(req.headers['cf-connecting-ip']
  ?? req.headers['x-forwarded-for']?.split(',')[0].trim() ?? req.socket.remoteAddress);

/** What visitors see of a series the owner is reading: the chapter, but not when or which page. */
function asPick({ id, sourceUrl, title, coverUrl, mode, direction, offset, chapterCount, chapters, last }) {
  const at = chapters.find(({ url }) => url === last.chapterUrl) ?? null;
  return { id, sourceUrl, title, coverUrl, mode, direction, offset, chapterCount, chapters, at };
}

/** Behind a proxy the public name may arrive as X-Forwarded-Host. A foreign page cannot set it. */
function isForeign(req) {
  const { origin, host, 'x-forwarded-host': forwarded } = req.headers;
  if (origin === undefined) return false;
  const from = URL.parse(origin)?.host;
  return !from || (from !== host && from !== forwarded);
}

/**
 * @param {object} options
 * @param {string} options.passcode
 * @param {string} options.dataDir
 * @param {Function} [options.fetch]   one request without redirects, see pinnedFetch
 * @param {Function} [options.lookup]  (host, {all:true}) => Promise<[{address, family}]>
 * @param {string} [options.publicDir]
 * @param {number} [options.timeoutMs] limit for outbound requests
 * @param {object} [options.usage] see createUsage
 * @param {object} [options.allowance] what visitors may fetch, see createAllowance
 * @param {object} [options.vault] where the library is kept for good, see createVault
 * @returns {http.Server}
 */
export function createApp({
  passcode, dataDir, fetch, lookup, publicDir = join(projectRoot, 'public'), timeoutMs = 20_000,
  usage = createUsage(), allowance = createAllowance(), vault: place,
}) {
  const store = openStore(dataDir);
  const vault = createVault(store, place);
  vault.ready().catch(() => {}); // the first request for the library asks again
  const sessions = createSessions(passcode);
  const passes = createPasses(passcode);
  const outbound = { fetch, lookup, timeoutMs, usage };

  const found = (value) => {
    if (!value) throw notFound();
    return value;
  };

  const isPicked = ({ last }) => last !== null;
  const isPickedSite = (url) => store.list().some((series) => isPicked(series) && sameSite(series.sourceUrl, url));

  /** For anyone. The owner's library is only ever read here, never changed. */
  const openRoutes = {
    'GET /api/health': ({ res }) => sendJson(res, 200, { ok: true }),
    'POST /api/session': async ({ req, res }) => {
      const body = await readJson(req, bodyLimits.session);
      sendJson(res, 200, { ok: true }, { 'set-cookie': sessions.signIn(req, body?.passcode) });
    },
    'GET /api/picks': async ({ res }) => {
      await vault.ready();
      const series = store.list().filter(isPicked).map(({ id }) => asPick(store.get(id)));
      sendJson(res, 200, { series: series.map(({ chapters, ...rest }) => rest) });
    },
    'GET /api/picks/:id': async ({ res, id }) => {
      await vault.ready();
      const series = found(store.get(id));
      sendJson(res, 200, asPick(found(isPicked(series) && series)));
    },
    'POST /api/links': async ({ req, res }) => {
      const body = await readJson(req, bodyLimits.link);
      const url = parseLink(body?.url);
      if (body.keep === true) allowance.keepLink(visitorOf(req));
      else allowance.tryLink(visitorOf(req));
      sendJson(res, 200, { pass: passes.issue(url, body.keep === true ? keepMs : tryMs) });
    },
  };

  const routes = {
    'GET /api/session': ({ res }) => sendJson(res, 200, { ok: true }),
    'DELETE /api/session': ({ req, res }) => sendNothing(res, { 'set-cookie': sessions.signOut(req) }),
    'GET /api/page': async ({ req, res, query, signedIn }) => {
      if (!signedIn) {
        const url = parseLink(query.get('url'));
        if (!passes.covers(req.headers['x-pass'], url)) {
          await vault.ready();
          if (!isPickedSite(url)) throw new HttpError(403, 'no-pass');
        }
        allowance.page(visitorOf(req));
      }
      allowance.spend(await sendPage(req, res, query, outbound));
    },
    'GET /api/series': ({ res }) => sendJson(res, 200, { series: store.list(), kept: vault.state() }),
    'POST /api/series': async ({ req, res }) => {
      const input = validate.newSeries(await readJson(req, bodyLimits.other));
      const { series, created } = store.save(input);
      sendJson(res, created ? 201 : 200, series);
    },
    'GET /api/series/:id': ({ res, id }) => sendJson(res, 200, found(store.get(id))),
    'PATCH /api/series/:id': async ({ req, res, id }) => {
      const patch = validate.seriesPatch(await readJson(req, bodyLimits.other));
      sendJson(res, 200, found(store.update(id, patch)));
    },
    'DELETE /api/series/:id': ({ res, id }) => {
      found(store.remove(id));
      sendNothing(res);
    },
    'PUT /api/series/:id/progress': async ({ req, res, id }) => {
      const input = validate.progress(await readJson(req, bodyLimits.other));
      found(store.saveProgress(id, input));
      sendNothing(res);
    },
    'GET /api/export': ({ res }) => {
      const day = new Date().toISOString().slice(0, 10);
      sendJson(res, 200, { version: 1, ...store.exportAll() }, {
        'content-disposition': `attachment; filename="panel-reader-${day}.json"`,
      });
    },
    'POST /api/import': async ({ req, res }) => {
      const library = validate.library(await readJson(req, bodyLimits.import));
      sendJson(res, 200, { imported: store.importAll(library) });
    },
  };

  async function handleApi(req, res, path, query) {
    if (!['GET', 'HEAD'].includes(req.method) && isForeign(req)) throw new HttpError(403, 'foreign-origin');
    const id = path.match(/^\/api\/(?:series|picks)\/([^/]+)/)?.[1];
    const pattern = path.replace(/^(\/api\/(?:series|picks)\/)[^/]+/, '$1:id');
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const key = `${method} ${pattern}`;

    if (Object.hasOwn(openRoutes, key)) return openRoutes[key]({ req, res, id });
    // Anyone may read. The library here is the owner's; a visitor's stays in their browser.
    const signedIn = sessions.isSignedIn(req);
    if (!signedIn && key !== 'GET /api/page') throw new HttpError(401, 'signed-out');
    const context = { req, res, query, id, signedIn };
    const aboutLibrary = /^\/api\/(series|export|import)(\/|$)/.test(path);
    if (aboutLibrary) await vault.ready();
    if (signedIn && vault.isReady()) res.setHeader('x-library', store.libraryId);
    if (Object.hasOwn(routes, key)) {
      await routes[key](context);
      if (aboutLibrary && method !== 'GET') vault.changed();
      return undefined;
    }
    const pathExists = Object.keys({ ...openRoutes, ...routes }).some((route) => route.split(' ')[1] === pattern);
    throw pathExists ? new HttpError(405, 'method-not-allowed') : notFound();
  }

  const server = http.createServer(async (req, res) => {
    for (const [name, value] of Object.entries(commonHeaders)) res.setHeader(name, value);
    try {
      const cut = req.url.indexOf('?');
      const path = cut < 0 ? req.url : req.url.slice(0, cut);
      const query = new URLSearchParams(cut < 0 ? '' : req.url.slice(cut));
      if (path.startsWith('/api/')) await handleApi(req, res, path, query);
      else await sendStatic(req, res, path, publicDir);
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        res.destroy();
      } else if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.code }, error.headers);
      } else {
        console.error(error);
        sendJson(res, 500, { error: 'server-error' });
      }
    }
  });
  server.on('close', () => {
    usage.flush();
    vault.flush().finally(() => store.close());
  });
  return server;
}
