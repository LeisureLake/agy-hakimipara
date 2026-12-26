import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createVectorRecall } from '../src/memory/vector-recall.js';

test('recalling a queued message preserves ordering and releases pressure exactly once', async () => {
  let count = 0;
  const queue = createMessageIntake({
    convKey: (_, id) => id,
    loadMonitor: { change: (_, n) => { count += n; }, sample() {} },
  });
  const a = { pressure: new AbortController() }, b = {}, c = {}, other = {};
  for (const [i, ticket] of [a,b,c].entries()) queue.reserve(ticket, '1', {message_id: i + 1});
  queue.reserve(other, '2', {message_id: 2});
  let dispatched = false;
  const ready = queue.waitForTurn(c, true).then(() => { dispatched = true; });
  assert.ok(a.pressure.signal.aborted);
  queue.recallIncoming({group_id: 1, message_id: 2});
  b.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 3);
  assert.ok(b.recalled && !other.recalled && !dispatched);
  a.release();
  await ready;
  c.release();
  assert.ok(queue.isClear('1') && !queue.isClear('2'));
  other.release();
  assert.equal(count, 0);
});

test('pending embeddings share work per provider and cannot refill a cleared cache', async () => {
  const cache = createVectorRecall({ prepareCached() {} }, () => false);
  const pending = Promise.withResolvers();
  const embed = () => pending.promise;
  const key = cache.queryKey(embed, 'hello');
  assert.notEqual(key, cache.queryKey(() => [], 'hello'));
  const task = cache.requestEmbedding(key, 'hello', embed);
  assert.equal(task, cache.requestEmbedding(key, 'hello', embed));
  cache.clear();
  pending.resolve([1]);
  await task;
  assert.equal(cache.getCachedQueryEmbedding(key), null);
});
