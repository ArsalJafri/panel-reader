import { HttpError } from './errors.js';

/** So many at once, then one more every `refillMs`. */
export class Limit {
  #spent = 0;
  #since = 0;

  constructor({ burst, refillMs, now = Date.now }) {
    Object.assign(this, { burst, refillMs, now });
  }

  #settle() {
    const refilled = Math.floor((this.now() - this.#since) / this.refillMs);
    this.#spent = Math.max(0, this.#spent - refilled);
    this.#since = this.#spent ? this.#since + refilled * this.refillMs : this.now();
  }

  check() {
    this.#settle();
    if (this.#spent < this.burst) return;
    const seconds = Math.ceil((this.#since + this.refillMs - this.now()) / 1000);
    throw new HttpError(429, 'slow-down', { 'retry-after': String(seconds) });
  }

  count() {
    this.#settle();
    this.#spent += 1;
  }
}

const dayMs = 24 * 60 * 60 * 1000;
const maxVisitors = 10_000;

/**
 * What visitors may do. The host allows only so much traffic a month and then stops the whole
 * site, so visitors stop for the day long before that. Counted per connection, which a private
 * window does not change, in memory only: the count starts again every day and with the server.
 */
export function createAllowance({
  bytesPerDay = 100_000_000, linksPerDay = 3, triesPerDay = 10, burst = 30, refillMs = 4000, now = Date.now,
} = {}) {
  let day = 0;
  let sent = 0;
  let visitors = new Map();

  function visitor(connection) {
    today();
    if (sent >= bytesPerDay) throw new HttpError(429, 'busy-today');
    if (!visitors.has(connection)) {
      if (visitors.size >= maxVisitors) visitors = new Map();
      visitors.set(connection, { pages: new Limit({ burst, refillMs, now }), tries: 0, links: 0 });
    }
    return visitors.get(connection);
  }

  function today() {
    const current = Math.floor(now() / dayMs);
    if (current === day) return;
    day = current;
    sent = 0;
    visitors = new Map();
  }

  return {
    /** Each of these counts one, or throws when there is none left. */
    page(connection) {
      const { pages } = visitor(connection);
      pages.check();
      pages.count();
    },
    /** A link that may turn out not to be a comic. */
    tryLink(connection) {
      const known = visitor(connection);
      if (known.tries >= triesPerDay) throw new HttpError(429, 'tries-used');
      known.tries += 1;
    },
    keepLink(connection) {
      const known = visitor(connection);
      if (known.links >= linksPerDay) throw new HttpError(429, 'links-used');
      known.links += 1;
    },
    spend(bytes) {
      today();
      sent += bytes;
    },
  };
}
