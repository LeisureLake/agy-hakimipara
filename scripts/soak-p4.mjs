import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createLoadMonitor } from '../src/load-monitor.js';
import { createPluginWorkQuota } from '../src/extensions/work-quota.js';
import { createPerformanceWindow } from '../src/turn-performance.js';

const seconds = Number(process.argv[2] || 120);
assert.ok(Number.isFinite(seconds) && seconds >= 10 && seconds <= 86400 && global.gc,
  'Use npm run perf:soak -- <seconds>, 10 to 86400');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'hakimi-soak-'));
let memory;
try {
  memory = createSqliteMemoryEngine({stateDir:dir});
  const monitor = createLoadMonitor(128);
  const queue = createMessageIntake({loadMonitor:monitor});
  const pool = createPluginWorkQuota();
  const history = createPerformanceWindow(256,(v,p) => v[Math.ceil(v.length*p/100)-1]);
  const scopes = Array.from({length:16},(_,i) => 'group:'+(10001+i));
  const facts = scopes.map(scope => memory.addFact({scope, content:'上周在河边拍摄夜景相机照片',importance:5}));
  let rounds = 0;
  async function batch() {
    const scope = scopes[rounds%16];
    const hits = memory.recall({scope,query:'夜景相机照片'});
    assert.ok(hits.some(row => row.id === facts[rounds%16].id));
    assert.ok(hits.every(row => row.scope === scope));
    await Promise.all(scopes.map(async (key,i) => {
      const ticket = {};
      queue.reserve(ticket,key,{message_id:rounds*16+i+1});
      try {
        await queue.waitForTurn(ticket,true);
        await pool.run('p'+i,async () => {
          const now = Date.now();
          const t = {receivedAt:now,textAt:now+10,ackAt:now+15,chat:'group'};
          history.record(t,'acknowledged');
          monitor.record(key,t);
        });
      } finally { ticket.release(); }
      assert.ok(queue.isClear(key));
    }));
    assert.equal(pool.snapshot().plugins,0);
    assert.equal(monitor.snapshot().live.intake,0);
    if (++rounds%20===0) assert.ok(history.snapshot().n<=256);
  }
  for (let n=0;n<120;n++) await batch();
  function sample() {
    global.gc();
    const {heapUsed,heapTotal,external,rss} = process.memoryUsage();
    return {heapUsed,heapTotal,external,rss};
  }
  const initial = sample();
  const start = performance.now();
  let next = start + 5000, samples = 0;
  while (performance.now()-start < seconds*1000) {
    await batch();
    await wait(5);
    if (performance.now() >= next) {
      const current = sample();
      samples++;
      if (samples % 6 === 0) console.log({ rounds, rssMiB: Math.round(current.rss / 1048576) });
      next += 5000;
    }
  }
  const final = sample();
  const delta = key => Math.round((final[key]-initial[key])/1024);
  const result = {seconds, messages:(rounds-120)*16, samples:samples+2,
    heapCapacityKiB:delta('heapTotal'),heapKiB:delta('heapUsed'),externalKiB:delta('external'),rssKiB:delta('rss')};
  console.log(result);
  // RSS includes V8's reserved heap. Limit resident growth beyond new capacity
  // separately, since heapUsed alone misses native allocations.
  assert.ok(result.rssKiB - Math.max(0, result.heapCapacityKiB) < 96*1024, 'native RSS growth exceeded budget');
  assert.ok(result.heapKiB < 16384 && result.externalKiB < 16384, 'retained memory growth exceeded 16 MiB');
} finally {
  memory?.close();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100});
}
