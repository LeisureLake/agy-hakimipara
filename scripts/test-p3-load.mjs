import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoadMonitor } from '../src/load-monitor.js';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createVectorRecall } from '../src/memory/vector-recall.js';
import { createPerformanceWindow } from '../src/turn-performance.js';

const yieldLoop = () => new Promise(resolve => setImmediate(resolve));

test('64 groups / 4096 messages: slow head, recalls, FIFO and bounded telemetry', {timeout: 30000}, async () => {
  const monitor = createLoadMonitor(128);
  const intake = createMessageIntake({loadMonitor:monitor, convKey:(_,id) => 'qq:group:' + id});
  const history = createPerformanceWindow(128, (a,p) => a[Math.ceil(a.length*p/100)-1]);
  const slow = Promise.withResolvers();
  const lanes = Array.from({length:64}, (_,g) => {
    const group = 1000000 + g;
    const key = 'qq:group:' + group;
    const tickets = Array.from({length:64}, (_,i) => {
      const ticket = {i, receivedAt: Date.now()};
      intake.reserve(ticket, key, {message_id:i+1});
      return ticket;
    });
    return {group,key,tickets,done:[]};
  });
  assert.equal(monitor.snapshot().live.intake, 4096);
  for (const lane of lanes) {
    for (const ticket of lane.tickets) {
      if (ticket.i % 11 === 4) intake.recallIncoming({group_id:lane.group, message_id:ticket.i+1});
    }
    lane.task = Promise.all([...lane.tickets].reverse().map(async ticket => {
      if (ticket.recalled) return;
      try {
        if (ticket.previous) await intake.waitForTurn(ticket,true);
        ticket.dispatching = true;
        if (lane === lanes[0] && ticket.i === 0) await slow.promise;
        if (ticket.i % 7 === 0) await yieldLoop();
        lane.done.push(ticket.i);
        const clock = {receivedAt:ticket.receivedAt, ackAt:Date.now()};
        monitor.record(lane.key, clock);
        history.record(clock, 'acknowledged');
      } finally {
        ticket.release();
      }
    }));
  }
  try {
    await Promise.all(lanes.slice(1).map(lane => lane.task));
    assert.equal(lanes[0].done.length,0);
    assert.equal(monitor.snapshot().live.intake,58);
  } finally { slow.resolve(); }
  await lanes[0].task;
  const expected = Array.from({length:64},(_,i)=>i).filter(i=>i%11!==4);
  for (const {key,done} of lanes) {
    assert.deepEqual(done,expected);
    assert.ok(intake.isClear(key));
  }
  const stats = monitor.snapshot();
  assert.equal(stats.live.intake,0);
  assert.equal(stats.stages.intakeQueueMs.n,128);
  assert.equal(history.snapshot().n,128);
  assert.ok(!JSON.stringify(stats).includes('qq:group:'));
});

test('2048 concurrent embedding requests coalesce by provider and query, including failures', async () => {
  const cache = createVectorRecall({prepareCached() {}}, () => false);
  let calls = 0;
  const providers = [0,1].map(index => async query => {
    calls++;
    await yieldLoop();
    if (query === '0') throw Error('simulated offline');
    return [index, Number(query)];
  });
  await Promise.all(Array.from({length:2048}, async (_,i) => {
    const index = i%2;
    const query = String(Math.floor(i/2)%16);
    const fn = providers[index];
    const key = cache.queryKey(fn,query);
    const task = cache.requestEmbedding(key,query,fn);
    if (query === '0') await assert.rejects(task,/offline/);
    else assert.deepEqual(await task,[index,Number(query)]);
    assert.equal(cache.isPending(key),false);
  }));
  assert.equal(calls,32);
  cache.clear();
});
