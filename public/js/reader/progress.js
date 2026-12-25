/** Debounced progress reports. `report` gets the latest value, and never the same one twice
    in a row. */
export function createProgress(report, delay = 1000) {
  let pending = null;
  let sent = null;
  let timer = null;

  function flush() {
    clearTimeout(timer);
    timer = null;
    const value = pending;
    pending = null;
    if (!value) return;
    if (sent && sent.chapterUrl === value.chapterUrl && sent.page === value.page
      && sent.pageCount === value.pageCount) return;
    sent = value;
    report(value);
  }

  return {
    set(value) {
      pending = value;
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
  };
}
