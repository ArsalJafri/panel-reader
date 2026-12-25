/**
 * The time by the server's clock. Devices compare when pages were read, and a device whose own
 * clock is wrong must not win that comparison.
 */
export function createClock(now = Date.now) {
  let ahead = 0;   // how far the server's clock is ahead of this device's
  let last = 0;

  return {
    /** Takes the Date header of an answer that just arrived. It counts whole seconds. */
    hear(date) {
      const said = Date.parse(date ?? '');
      if (Number.isNaN(said)) return;
      const heard = said + 500 - now();
      if (Math.abs(heard - ahead) > 2000) ahead = heard;
    },
    /** An ISO time, never the same one twice in a row. */
    time() {
      const at = now() + ahead;
      last = at <= last && last - at < 5000 ? last + 1 : at;
      return new Date(last).toISOString();
    },
  };
}
