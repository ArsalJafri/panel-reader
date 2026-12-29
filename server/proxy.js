import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { detectCharset } from './charset.js';
import { HttpError, badLink, blocked, notFound, unreachable } from './errors.js';
import { openUrl } from './outbound.js';

const maxPageBytes = 8 * 1024 * 1024;

const browserHeaders = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
};
const pageHeaders = {
  ...browserHeaders,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-encoding': 'gzip, deflate, br',
};

const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);
const inflate = promisify(zlib.inflate);
const inflateRaw = promisify(zlib.inflateRaw);
const brotli = promisify(zlib.brotliDecompress);

/** An abort controller that fires when the reader's browser goes away. */
function abortOnLeave(res) {
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  return controller;
}

function checkStatus({ status }) {
  if (status >= 200 && status < 300) return;
  if (status === 404 || status === 410) throw notFound();
  if ([401, 403, 429, 451, 503].includes(status)) throw blocked();
  throw unreachable();
}

async function collect(body, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    size += chunk.length;
    if (size > limit) throw unreachable();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Sites sometimes cut the compressed stream short; like browsers, take what is there. */
function decompress(bytes, encoding) {
  const options = { maxOutputLength: maxPageBytes, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  switch (encoding) {
    case '': case 'identity': return bytes;
    case 'gzip': case 'x-gzip': return gunzip(bytes, options);
    // "deflate" should mean the zlib format, but some servers send the raw one.
    case 'deflate': return (bytes[0] & 15) === 8 ? inflate(bytes, options) : inflateRaw(bytes, options);
    case 'br': return brotli(bytes, { ...options, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
    default: throw unreachable();
  }
}

const isTextType = (type) => !type || /^text\/|[/+](xml|json)\b/i.test(type);

/** Sends the page at ?url= and resolves to how many bytes that took. */
export async function sendPage(req, res, query, { fetch, lookup, timeoutMs, usage }) {
  const left = abortOnLeave(res);
  const signal = AbortSignal.any([left.signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const { response, finalUrl } = await openUrl(query.get('url'), {
      headers: pageHeaders, signal, timeoutMs, fetch, lookup,
    });
    checkStatus(response);
    const contentType = response.headers.get('content-type');
    if (!isTextType(contentType)) throw badLink();

    const received = await collect(response.body, maxPageBytes);
    const encoding = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
    const page = received.length ? await decompress(received, encoding) : received;
    const small = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const body = small ? await gzip(page) : page;
    // text/plain, so that a foreign page can never run as part of this site.
    res.writeHead(200, {
      'content-type': `text/plain; charset=${detectCharset(contentType, page)}`,
      'content-length': body.length,
      ...(small ? { 'content-encoding': 'gzip' } : {}),
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cache-control': 'no-store',
      'x-final-url': finalUrl,
    }).end(body);
    usage.add(finalUrl, body.length);
    return body.length;
  } catch (error) {
    throw error instanceof HttpError ? error : unreachable();
  } finally {
    left.abort();
  }
}
