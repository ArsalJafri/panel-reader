import assert from 'node:assert/strict';
import test from 'node:test';
import { createDiscard } from '../public/js/views/discard.js';

function setUp(waitMs = 10_000, fail = {}) {
  const log = [];
  const discard = createDiscard({
    waitMs,
    remove: async (id) => {
      log.push(`remove ${id}`);
      if (fail[id]) throw fail[id];
    },
  });
  const start = (id) => discard.start(id, (error) => log.push(`${id} ${error ? error.message : 'gone'}`));
  return { log, discard, start };
}

test('an undone removal never reaches the server', async () => {
  const { log, discard, start } = setUp();
  start('a');
  assert.equal(discard.undo(), true);
  await discard.finish();
  assert.deepEqual(log, []);
});

test('a second removal makes the first final, and undo then only brings back the second', async () => {
  const { log, discard, start } = setUp();
  start('a');
  start('b');
  discard.undo();
  await discard.finish();
  assert.deepEqual(log, ['remove a', 'a gone']);
});

test('it is sent by itself after the wait, once, and then cannot be undone', async () => {
  const { log, discard, start } = setUp(5);
  start('a');
  await new Promise((done) => { setTimeout(done, 40); });
  assert.equal(discard.undo(), false);
  await discard.finish();
  assert.deepEqual(log, ['remove a', 'a gone']);
});

test('a refused removal is reported and does not hold up the library', async () => {
  const { log, discard, start } = setUp(10_000, { a: new Error('offline') });
  start('a');
  await discard.finish();
  assert.deepEqual(log, ['remove a', 'a offline']);
});
