import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { detectCharset } from './charset.js';
import { HttpError, badLink, blocked, notFound, unreachable } from './errors.js';
import { openUrl, parseLink } from './outbound.js';

const maxPageBytes = 8 * 1024 * 1024;
const maxImageBytes = 40 * 1024 * 1024;
const signatureBytes = 64;

const browserHeaders = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
};
const pageHeaders = {
  ...browserHeaders,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-encoding': 'gzip, deflate, br',
};
const imageHeaders = {
  ...browserHeaders,
  accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.5',
  'accept-encoding': 'identity',
};

const gunzip = promisify(zlib.gunzip);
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

export async function sendPage(res, query, { fetch, lookup, timeoutMs, usage }) {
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
    // text/plain, so that a foreign page can never run as part of this site.
    res.writeHead(200, {
      'content-type': `text/plain; charset=${detectCharset(contentType, page)}`,
      'content-length': page.length,
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cache-control': 'no-store',
      'x-final-url': finalUrl,
    }).end(page);
    usage.add('pages', finalUrl, page.length);
  } catch (error) {
    throw error instanceof HttpError ? error : unreachable();
  } finally {
    left.abort();
  }
}

/** The image type according to the bytes; what the site claims is not trusted. */
function imageType(bytes) {
  const ascii = (start, end) => bytes.toString('latin1', start, end);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && /avi[fs]/.test(ascii(8, bytes.readUInt32BE(0)))) return 'image/avif';
  return null;
}

/**
 * WEBTOON's images can only come through here, and what is sent is limited. Quality 70 is what
 * its own mobile page asks for: a third smaller than the 90 of its desktop page.
 */
function lighter(link) {
  const url = parseLink(link);
  if (url.hostname === 'webtoon-phinf.pstatic.net' && url.search === '?type=q90') url.search = '?type=q70';
  return url.href;
}

export async function sendImage(res, query, { fetch, lookup, timeoutMs, usage }) {
  const from = query.get('from');
  const headers = from ? { ...imageHeaders, referer: parseLink(from).href } : imageHeaders;
  const upstream = abortOnLeave(res);
  // Until the headers arrive one limit covers everything; after that only a stall ends it.
  const timer = setTimeout(() => upstream.abort(), timeoutMs);
  let size = 0;
  try {
    const { response } = await openUrl(lighter(query.get('url')), {
      headers, signal: upstream.signal, timeoutMs, fetch, lookup,
    });
    checkStatus(response);
    const length = response.headers.get('content-length');
    if (Number(length) > maxImageBytes) throw unreachable();

    const chunks = (response.body ?? [])[Symbol.asyncIterator]?.();
    if (!chunks) throw unreachable();
    let start = Buffer.alloc(0);
    while (start.length < signatureBytes) {
      const { done, value } = await chunks.next();
      if (done) break;
      start = Buffer.concat([start, value]);
    }
    clearTimeout(timer);
    const type = imageType(start);
    if (!type) throw unreachable();

    res.writeHead(200, {
      'content-type': type,
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'cache-control': 'private, max-age=2592000, immutable',
      ...(length && !response.headers.get('content-encoding') ? { 'content-length': length } : {}),
    });
    await pipeline(async function* limited() {
      size = start.length;
      yield start;
      for (;;) {
        const { done, value } = await chunks.next();
        if (done) return;
        size += value.length;
        if (size > maxImageBytes) throw unreachable();
        yield value;
      }
    }, res);
  } catch (error) {
    throw error instanceof HttpError ? error : unreachable();
  } finally {
    clearTimeout(timer);
    upstream.abort();
    // Also when the reader left halfway: what was sent still counts.
    if (size) usage.add('images', from ?? query.get('url'), size);
  }
}
