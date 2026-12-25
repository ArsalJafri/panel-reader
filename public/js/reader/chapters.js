/** Same page, give or take a fragment or a trailing slash. */
export function sameUrl(a, b) {
  const plain = (url) => String(url ?? '').replace(/#.*$/, '').replace(/\/+(?=\?|$)/, '');
  return Boolean(a) && Boolean(b) && plain(a) === plain(b);
}

/** The chapters either side of `url`: from the series list, or the page's own links when the
    list does not know this chapter, ends here, or has a gap here. Links back into the list are
    ignored at its edges, where sites like to wrap around. */
export function neighbours(chapters, url, page = null) {
  const at = chapters.findIndex((c) => sameUrl(c.url, url) || sameUrl(c.url, page?.url));
  const listed = (link) => chapters.find((c) => sameUrl(c.url, link));
  const linked = (link) => {
    if (!link || sameUrl(link, url) || sameUrl(link, page?.url)) return null;
    const known = listed(link);
    if (known) return at < 0 ? known : null;
    return { url: link, label: '' };
  };
  const beside = (step, link) => {
    const near = at < 0 ? null : chapters[at + step] ?? null;
    const gap = near?.number != null && chapters[at].number != null && Math.abs(near.number - chapters[at].number) > 1;
    return (gap ? linked(link) : null) ?? near ?? linked(link);
  };
  return {
    current: at < 0 ? null : chapters[at],
    prev: beside(-1, page?.prevUrl),
    next: beside(1, page?.nextUrl),
  };
}

/** Remembers the last few chapter pages, so stepping back and forth does not refetch them.
    Failures are forgotten at once. */
export function createChapterCache(loadChapter, limit = 4) {
  const entries = new Map();
  return {
    get(url) {
      let promise = entries.get(url);
      entries.delete(url);
      if (!promise) {
        promise = Promise.resolve().then(() => loadChapter(url));
        promise.catch(() => {
          if (entries.get(url) === promise) entries.delete(url);
        });
      }
      entries.set(url, promise);
      if (entries.size > limit) entries.delete(entries.keys().next().value);
      return promise;
    },
  };
}
