/**
 * How much this server sends on behalf of each site, since the host allows only so much a month.
 * Written to the log, which outlives the disk. Names sites, never what was read there.
 */
export function createUsage({ write = console.log, delayMs = 15_000 } = {}) {
  let sites = new Map();
  let timer = null;

  function flush() {
    clearTimeout(timer);
    timer = null;
    for (const [site, used] of sites) write(`usage ${JSON.stringify({ site, ...used })}`);
    sites = new Map();
  }

  return {
    /** @param {'pages'|'images'} kind */
    add(kind, url, bytes) {
      const site = new URL(url).hostname;
      const used = sites.get(site) ?? { pages: 0, images: 0, bytes: 0 };
      used[kind] += 1;
      used.bytes += bytes;
      sites.set(site, used);
      timer ??= setTimeout(flush, delayMs).unref();
    },
    flush,
  };
}
