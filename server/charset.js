import { isUtf8 } from 'node:buffer';

const metaScanBytes = 4096;

function knownEncoding(label) {
  try {
    return new TextDecoder(label.trim()).encoding;
  } catch {
    return null;
  }
}

function fromBom(bytes) {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

const charsetIn = (text) => text?.match(/charset\s*=\s*["']?\s*([^\s"';>/]+)/i)?.[1];

function fromMeta(bytes) {
  const start = bytes.toString('latin1', 0, metaScanBytes).replace(/<!--[\s\S]*?-->/g, '');
  for (const [tag] of start.matchAll(/<meta\b[^>]*>/gi)) {
    const label = charsetIn(tag);
    const encoding = label && knownEncoding(label);
    // The tag was readable as ASCII, so a page claiming UTF-16 here cannot be UTF-16.
    if (encoding) return encoding.startsWith('utf-16') ? 'utf-8' : encoding;
  }
  return null;
}

/** The encoding of a page, looked for in the order browsers use. */
export function detectCharset(contentType, bytes) {
  const declared = charsetIn(contentType);
  return fromBom(bytes)
    ?? (declared ? knownEncoding(declared) : null)
    ?? fromMeta(bytes)
    ?? (isUtf8(bytes) ? 'utf-8' : 'windows-1252');
}
