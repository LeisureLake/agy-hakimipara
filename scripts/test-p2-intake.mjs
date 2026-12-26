import { mergeAffectionSnapshot } from '../src/memory/affection-sync.js';
import { createPriorityCommands } from '../src/bridge/priority-commands.js';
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

test('locked affinity wins ties in row order while milestones and trust merge independently', () => {
  const first = { affinity: 12, affinity_locked: 1, affinity_updated_at: 9, affinity_note: 'first',
    emotion_imprint_json: '{', milestones_json: '[{"text":"hello","createdAt":500}]' };
  const second = { ...first, affinity: 24, affinity_note: 'second', trust: 32,
    emotion_imprint_json: '{"label":"happy","createdAt":12}' };
  const snapshot = mergeAffectionSnapshot([first, second, { affinity: 88, affinity_updated_at: 11 }]);
  assert.equal(snapshot.affinity, 12);
  assert.equal(snapshot.affinity_note, 'first');
  assert.equal(snapshot.affinity_updated_at, 11);
  assert.equal(snapshot.trust, 32);
  assert.equal(JSON.parse(snapshot.emotion_imprint_json).label, 'happy');
  assert.equal(JSON.parse(snapshot.milestones_json).length, 1);
  assert.equal(mergeAffectionSnapshot([{ affinity: 2 }, { affinity: 7 }]).affinity, 7);
});

test('priority command routing stops after the first match and preserves quote context', async () => {
  const context = { kind:'group', id:'1', cfg:{}, event:{user_id: 3, message:[{type:'reply',data:{id:4}}]},
    prep:{key:'qq:group:1', quotedMessageId:4, quotedForwardIds:['x','x'], mediaList:[{}]} };
  for (const match of ['remote', 'join', 'admin', 'none']) {
    const calls = [];
    const handle = createPriorityCommands({
      remoteTaskRunner: { async tryHandleIncomingMessage(input) {
        calls.push('remote');
        assert.equal(input.quotedNonOwner, true);
        assert.equal(input.hasMedia, true);
        assert.deepEqual(input.forwardIds, ['x']);
        return {handled:match === 'remote'};
      } },
      joinRequestManager: { async tryHandleIncomingOwnerCommand(input) {
        calls.push('join');
        assert.equal(input.rawSegments, context.event.message);
        return {handled:match === 'join'};
      } },
      handleAdminSlashCommand() { calls.push('admin'); return match === 'admin'; },
    });
    assert.equal(await handle(context), match !== 'none');
    assert.deepEqual(calls, ['remote','join','admin'].slice(0, {remote:1,join:2,admin:3,none:3}[match]));
  }
});
