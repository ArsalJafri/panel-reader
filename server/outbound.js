import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { isPublicAddress } from './address.js';
import { HttpError, badLink, unreachable } from './errors.js';

const maxRedirects = 5;
const maxUrlLength = 4096;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

/**
 * One request, no redirects followed, connected only to the given addresses. Has the shape of
 * the web's fetch: resolves to {status, headers: Headers, body: async iterable or null}.
 */
export function pinnedFetch(url, { headers, signal, addresses, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const client = new URL(url).protocol === 'https:' ? https : http;
    const request = client.request(url, {
      headers,
      signal,
      agent: false,
      timeout: timeoutMs,
      lookup: (host, options, done) => (options.all
        ? done(null, addresses)
        : done(null, addresses[0].address, addresses[0].family)),
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    request.on('response', (incoming) => {
      // Without a listener, a connection lost before the body is read would crash the process.
      incoming.on('error', () => {});
      try {
        const received = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
          received.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
        }
        resolve({ status: incoming.statusCode, headers: received, body: incoming });
      } catch (error) {
        request.destroy();
        reject(error);
      }
    });
    request.end();
  });
}

export function parseLink(input, base) {
  if (typeof input !== 'string' || input.length > maxUrlLength) throw badLink();
  const url = URL.parse(input, base);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) throw badLink();
  url.hash = '';
  return url;
}

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    promise.then(resolve, reject);
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

async function publicAddresses(url, lookup, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const addresses = family
    ? [{ address: host, family }]
    : await abortable(lookup(host, { all: true }), signal);
  if (!addresses.length) throw unreachable();
  if (!addresses.every(({ address }) => isPublicAddress(address))) throw badLink();
  return addresses;
}

function discard(body) {
  if (body?.destroy) body.destroy();
  else body?.cancel?.().catch(() => {});
}

/** Header values arrive as latin1, while sites write unescaped UTF-8 into Location. */
const headerText = (value) => Buffer.from(value, 'latin1').toString('utf8');

/**
 * Opens a public URL, following redirects and checking every hop.
 * @returns {Promise<{response: {status:number, headers:Headers, body:any}, finalUrl:string}>}
 */
export async function openUrl(input, { headers, signal, timeoutMs, fetch = pinnedFetch, lookup = dnsLookup }) {
  let url = parseLink(input);
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const addresses = await publicAddresses(url, lookup, signal);
      const response = await fetch(url.href, { headers, signal, addresses, timeoutMs, redirect: 'manual' });
      const location = response.headers.get('location');
      if (!redirectStatuses.has(response.status) || !location) return { response, finalUrl: url.href };
      discard(response.body);
      url = parseLink(headerText(location), url);
    }
  } catch (error) {
    throw error instanceof HttpError ? error : unreachable();
  }
  throw unreachable();
}
