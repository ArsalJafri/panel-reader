/**
 * Taking a series off the shelf. The server hears of it only once there is no way back, so
 * undoing it changes nothing and the place in the series is kept. One waits at a time.
 */
export function createDiscard({ remove, waitMs = 7000 }) {
  let waiting = null;           // { id, timer, done }
  let sending = Promise.resolve();

  /** Sends what is still waiting. Settles once the server has answered, and never rejects. */
  function finish() {
    if (waiting) {
      const { id, timer, done } = waiting;
      clearTimeout(timer);
      waiting = null;
      sending = Promise.all([sending, remove(id).then(() => done(null), done)]);
    }
    return sending;
  }

  return {
    /** @param {(error: Error|null) => void} done called when it is final, not when undone */
    start(id, done) {
      finish();
      waiting = { id, done, timer: setTimeout(finish, waitMs) };
    },
    /** False when it is too late. */
    undo() {
      if (!waiting) return false;
      clearTimeout(waiting.timer);
      waiting = null;
      return true;
    },
    finish,
  };
}
