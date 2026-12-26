import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createExtensionManager } from '../src/extensions-loader.js';
import { runHookWithDeadline } from '../src/extensions/hook-deadline.js';
import { runObservation } from '../src/plugin-host-worker.mjs';

test('deadline signals are per invocation, and an abort listener cannot return a late decision', async () => {
  let late;
  const timed = runHookWithDeadline(signal => new Promise(resolve => {
    late = signal;
    signal.addEventListener('abort', () => resolve({ block: true }), { once: true });
  }), 20);
  const ok = await runHookWithDeadline(signal => signal, 10);
  await assert.rejects(timed, { code: 'EPLUGIN_HOOK_TIMEOUT' });
  assert.ok(late.aborted && !ok.aborted);
  await assert.rejects(runHookWithDeadline(() => { throw Error('plugin failure'); }, 50), /plugin failure/);
});

test('observers release on cooperative abort but a stuck observer cannot re-enter', async () => {
  const busy = new Set();
  const release = Promise.withResolvers();
  const stuck = () => release.promise;
  let cleaned = false;
  const cancellable = async ({ signal }) => {
    try { await sleep(5000, null, {signal}); }
    finally { cleaned = true; }
  };
  assert.deepEqual(await Promise.all([stuck, cancellable].map(fn => runObservation(busy, fn, {}))), ['timeout','timeout']);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cleaned && !busy.has(cancellable));
  assert.equal(await runObservation(busy, stuck, {}), 'busy');
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(busy.size, 0);
});

for (const sandbox of [false,true]) {
  test('timed out plugin cancels work, healthy sibling stays callable, sandbox=' + sandbox, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-abort-'));
    const manager = createExtensionManager({extensionsDir:dir, stateDir:dir, sandbox});
    t.after(async () => {
      await manager.close();
      fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100});
    });
    fs.writeFileSync(path.join(dir,'cancel.mjs'), [
      'let cancelled = 0;',
      "export default { id:'cancel', name:'Cancel', hooks:{",
      'async onBeforeWake({signal}) {',
      "if (cancelled) return {extraPrompt:'cancelled:' + cancelled};",
      'return new Promise(resolve => {',
      "const timer = setTimeout(() => resolve({extraPrompt:'late'}), 5000);",
      "signal.addEventListener('abort', () => { clearTimeout(timer); cancelled++; resolve({extraPrompt:'ignored'}); },{once:true});",
      '}); } } };',
    ].join('\n'));
    fs.writeFileSync(path.join(dir,'healthy.mjs'),
      "export default {id:'healthy',name:'Healthy',hooks:{onBeforeWake({signal}){signal.throwIfAborted();return {extraPrompt:'ok'}}}};");
    await manager.init();
    const run = () => manager.runHook('onBeforeWake',{sessionKey:'qq:group:1001'});
    assert.deepEqual((await run()).extraPrompts.map(x=>x.text), ['ok']);
    assert.deepEqual((await run()).extraPrompts.map(x=>x.text).sort(), ['cancelled:1','ok']);
    assert.equal(manager.list().find(x=>x.id==='cancel').hookHealth.timeouts,1);
  });
}
