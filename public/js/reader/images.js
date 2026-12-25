/* The images of one chapter: one <img> per page near the reader, loaded and decoded before
   anyone shows it. Asking for a new set of pages drops everything outside it, which also
   aborts downloads that are no longer wanted. */

export function createImageStore({ pages, chapterUrl, imageUrl }) {
  const entries = new Map();
  const sizes = pages.map(({ width, height }) => ({ width, height }));
  // Sizes measured from loaded images, as opposed to declared by the site.
  const natural = Array(pages.length).fill(null);
  let listener = () => {};

  function drop(index) {
    const entry = entries.get(index);
    entries.delete(index);
    entry?.abort();
  }

  function start(index, urgent) {
    const { src } = pages[index];
    const entry = { status: 'loading', img: null, abort: () => {} };
    entries.set(index, entry);
    const isMine = () => entries.get(index) === entry;

    const attempt = (url, onFail) => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.fetchPriority = urgent ? 'high' : 'low';
      img.alt = `Page ${index + 1}`;
      img.draggable = false;
      // decode() below has already done the work, so painting may be synchronous.
      img.decoding = 'sync';
      entry.abort = () => {
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
        img.remove();
      };
      img.onerror = () => { if (isMine()) onFail(); };
      img.onload = async () => {
        await img.decode().catch(() => {}); // very tall images may refuse, yet still paint
        if (!isMine()) return;
        entry.status = 'ready';
        entry.img = img;
        listener(index, learnSize(index, img));
        store.onLoad();
      };
      img.src = url;
    };

    attempt(src, () => attempt(imageUrl(src, chapterUrl), () => {
      entry.status = 'failed';
      listener(index, false);
    }));
  }

  /** The real size wins over whatever the site declared. True when the shape changed. */
  function learnSize(index, img) {
    const { naturalWidth: width, naturalHeight: height } = img;
    if (!width || !height) return false;
    const old = sizes[index];
    sizes[index] = { width, height };
    natural[index] = sizes[index];
    return !(old.width > 0 && old.height > 0)
      || Math.abs(old.height / old.width - height / width) > 0.002;
  }

  const store = {
    sizes,
    natural,
    onLoad() {},
    count: pages.length,
    status: (index) => entries.get(index)?.status ?? 'idle',
    image: (index) => entries.get(index)?.img ?? null,
    listen(fn) { listener = fn; },

    /** Load these pages, most urgent first, and let go of all others. */
    want(indexes, urgent = 2) {
      const wanted = new Set(indexes);
      for (const index of [...entries.keys()]) if (!wanted.has(index)) drop(index);
      let rank = 0;
      for (const index of wanted) {
        if (!entries.has(index)) start(index, rank < urgent);
        rank += 1;
      }
    },

    retry(index) {
      drop(index);
      start(index, true);
      listener(index, false);
    },

    dispose() {
      listener = () => {};
      for (const index of [...entries.keys()]) drop(index);
    },
  };
  return store;
}
