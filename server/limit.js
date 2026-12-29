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
 * What visitors may fetch. The host allows only so much traffic a month and then stops the whole
 * site, so new links stop for the day long before that. The count starts again with the server.
 * An address can be made up, so the limit per visitor is for the careless; the day's is for all.
 */
export function createAllowance({ bytesPerDay = 100_000_000, burst = 30, refillMs = 4000, now = Date.now } = {}) {
  let day = 0;
  let sent = 0;
  let visitors = new Map();

  function today() {
    const current = Math.floor(now() / dayMs);
    if (current === day) return;
    day = current;
    sent = 0;
    visitors = new Map();
  }

  return {
    /** Throws when this visitor has to wait. */
    enter(address) {
      today();
      if (sent >= bytesPerDay) throw new HttpError(429, 'busy-today');
      if (!visitors.has(address)) {
        if (visitors.size >= maxVisitors) visitors = new Map();
        visitors.set(address, new Limit({ burst, refillMs, now }));
      }
      const limit = visitors.get(address);
      limit.check();
      limit.count();
    },
    spend(bytes) {
      today();
      sent += bytes;
    },
  };
}
