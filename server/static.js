import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HttpError, badRequest, notFound } from './errors.js';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const pagePolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  'img-src * data: blob:',
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

async function fileInfo(path) {
  try {
    const info = await stat(path);
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

function decode(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw badRequest();
  }
}

/** The path inside root, or null when it points outside or at a hidden or unknown kind of file. */
function locate(root, pathname) {
  const wanted = decode(pathname);
  if (/\0|(^|[/\\])\./.test(wanted) || !Object.hasOwn(types, extname(wanted))) return null;
  const path = join(root, wanted);
  return path.startsWith(root + sep) ? path : null;
}

/** Sends a file from root, or index.html for any other path. */
export async function sendStatic(req, res, pathname, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    throw new HttpError(405, 'method-not-allowed', { allow: 'GET, HEAD' });
  }
  let path = locate(root, pathname);
  let info = path && await fileInfo(path);
  if (!info) {
    path = join(root, 'index.html');
    info = await fileInfo(path);
  }
  if (!info) throw notFound();

  const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  const headers = {
    etag,
    'cache-control': path.endsWith('.woff2') ? 'public, max-age=604800' : 'no-cache',
    'content-security-policy': pagePolicy,
  };
  const known = (req.headers['if-none-match'] ?? '').split(',').map((tag) => tag.trim());
  if (known.includes(etag) || known.includes('*')) {
    res.writeHead(304, headers).end();
    return;
  }
  res.writeHead(200, { ...headers, 'content-type': types[extname(path)], 'content-length': info.size });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(path), res);
}
