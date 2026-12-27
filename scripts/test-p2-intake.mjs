import { allowsDirectAt, evaluateSilence, planIncomingWake } from '../src/bridge/wake-policy.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import {
  computePerPluginHookBudgetMs,
  filterEligibleHookIds,
  hookBudgetHealth,
  recordHookExecution,
} from '../src/extensions/hook-budget.js';
import { dispatchExtensionHook } from '../src/extensions/loader-helpers.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eligibleTicks, recordTick, tickHealth } from '../src/extensions/tick-health.js';
import { createPersonalityGrowth } from '../src/memory/personality-growth.js';
import { mergeAffectionSnapshot } from '../src/memory/affection-sync.js';
import { createPriorityCommands } from '../src/bridge/priority-commands.js';
import test from 'node:test';
import { handleBuiltinCommands } from '../src/bridge/incoming-builtin-commands.js';

test('private controls consume denied commands and leave ordinary plugin commands alone', async () => {
  const sent = [];
  const opts = { cfg: {}, kind: 'group', key: 'qq:group:1', isOwner: false,
    sendToQQ: async (_, text) => sent.push(text) };
  for (const plainContent of ['/成长', '/心', '/heart']) {
    assert.equal(await handleBuiltinCommands({ ...opts, plainContent }), true);
  }
  assert.equal(await handleBuiltinCommands({ ...opts, plainContent: '/demo' }), false);
  assert.deepEqual(sent, []);
  await handleBuiltinCommands({ ...opts, kind: 'private', isOwner: true, plainContent: '/成长',
    sqliteMemory: { growth: { command: () => 'ok' } } });
  assert.deepEqual(sent, ['ok']);
});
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

test('growth scope checks run before storage access and deletion', () => {
  const touched = [];
  const growth = createPersonalityGrowth({
    store: {
      read(scope) { touched.push(scope); return null; },
      remove(scope) { touched.push(scope); },
      scopes() { return [{ scope:'qq:private:99999' }]; },
    },
    isClosed: () => false, resolveOwnerQq: () => '12345', resolveOwnerWechatId: () => '',
  });
  growth.command('qq:private:99999', '清空', '确认');
  assert.deepEqual(growth.profiles(), []);
  assert.deepEqual(touched, []);
  growth.command('qq:private:12345', '清空', '确认');
  assert.deepEqual(touched, ['qq:private:12345', 'qq:private:12345']);
});

for (const useSandbox of [false, true]) {
  test('tick cooldown isolates failures, sandbox=' + useSandbox, async () => {
    const bad = { id:'bad', hooks:{ onTick() { throw Error('bad'); } } };
    const good = { id:'good', hooks:{ onTick() {} } };
    const registry = new Map([['bad',bad],['good',good]]);
    const selected = new Set(registry.keys());
    const deps = {
      registry, useSandbox, disabledIds:new Set(), hasActiveHook: () => true,
      hasMatchingMenuConsumer: () => false, hookTimeoutMs:1000, log() {}, getConfig: () => ({}),
      getMatchingConfigs: (_, name, ids) => Object.fromEntries([...ids].map(id => [id,{}])),
      sandboxHost: { runHook(name, { configs }) {
        return { hits:['good'], errors: configs.bad ? [{pluginId:'bad', error:'bad'}] : [] };
      } },
    };
    for (let i=0; i<4; i++) await dispatchExtensionHook(deps, 'onTick', {}, selected);
    assert.equal(tickHealth(bad).runs, 3);
    assert.equal(tickHealth(bad).skipped, 1);
    assert.equal(tickHealth(good).runs, 4);
    assert.equal(selected.size, 2);
    assert.ok(eligibleTicks(registry, selected, tickHealth(bad).retryAt).has('bad'));
    recordTick(bad, true);
    assert.equal(tickHealth(bad).failures, 0);
    assert.equal(tickHealth(bad).retryAt, 0);
  });
}

test('direct @ acceleration excludes stale events, pending input, quotes and media', () => {
  const input = {
    cfg:{ socialV2:{fastPath:{directAtTurbo:true}} }, reason:'atMention', incoming:{},
    ticket:{id:'42', liveOneBot:true, lane:{pending:new Set([1])}},
    incomingChannel:'qq', kind:'group', receivedAt:10000, selfUserId:123,
    explicitAtSelfForRepeat:true, mediaList:[], allForwardIds:[],
    event:{post_type:'message', message_type:'group', sub_type:'normal', time:10,
      user_id:234, self_id:123, message:[{type:'at'}, {type:'text',data:{text:'hello'}}]},
  };
  assert.ok(allowsDirectAt(input));
  for (const override of [{receivedAt:15001}, {ticket:{...input.ticket, previous:{}}},
    {quoteTargetIsSelf:true}, {mediaList:[{}]}, {allForwardIds:['x']}, {cfg:{}},
    {incomingChannel:'wechat'}, {event:{...input.event, message:'bad'}}]) {
    assert.equal(allowsDirectAt({...input,...override}), false);
  }
});

test('rule-only silence policy never offers the model callback', () => {
  for (const judgeDriver of ['rule-only','hybrid','llm-all']) {
    const policy = evaluateSilence({
      cfg:{ socialV2:{silenceJudge:{judgeDriver}}, semanticAux:{enabled:true} },
      silenceJudge:{evaluateAsync: input => input}, isDirect:true,
    });
    assert.equal(policy.isDirect, true);
    assert.equal(policy.backgroundShadow, true);
    assert.equal(typeof policy.llmJudge === 'function', judgeDriver === 'llm-all');
  }
});

test('slow background hooks enter cooldown after 3 slow strikes while security hooks never auto-skip', () => {
  const bgRec = { id: 'slow-bg', hooks: { onAfterReply() {} } };
  const secRec = { id: 'guard-sec', hooks: { onMessage() {} } };
  const registry = new Map([['slow-bg', bgRec], ['guard-sec', secRec]]);
  const now = 100_000;

  for (let i = 0; i < 3; i += 1) {
    recordHookExecution(bgRec, 'onAfterReply', 950, { slowThresholdMs: 800, cooldownMs: 60_000, now });
    recordHookExecution(secRec, 'onMessage', 950, { slowThresholdMs: 800, cooldownMs: 60_000, now });
  }

  assert.equal(hookBudgetHealth(bgRec).slowCount, 3);
  assert.equal(hookBudgetHealth(bgRec).slowRetryAt, now + 60_000);
  assert.equal(filterEligibleHookIds(registry, 'onAfterReply', ['slow-bg'], now + 1000).has('slow-bg'), false);
  assert.equal(hookBudgetHealth(bgRec).skippedSlow, 1);

  // 安全前置钩子 (onMessage / onBeforeWake) 绝不因慢执行自动熔断跳过
  assert.equal(hookBudgetHealth(secRec).slowRetryAt, 0);
  assert.equal(filterEligibleHookIds(registry, 'onMessage', ['guard-sec'], now + 1000).has('guard-sec'), true);

  // 冷却期过后且执行恢复快速，清除慢执行计数
  assert.equal(filterEligibleHookIds(registry, 'onAfterReply', ['slow-bg'], now + 60_001).has('slow-bg'), true);
  recordHookExecution(bgRec, 'onAfterReply', 45, { slowThresholdMs: 800, cooldownMs: 60_000, now: now + 60_002 });
  assert.equal(hookBudgetHealth(bgRec).consecutiveSlow, 0);
  assert.equal(hookBudgetHealth(bgRec).slowRetryAt, 0);
  assert.equal(computePerPluginHookBudgetMs(3000, 1), 3000);
  assert.equal(computePerPluginHookBudgetMs(3000, 3), 1200);
});

for (const sandbox of [false, true]) {
  test(`multi-plugin hook budget isolates slow async plugin without killing healthy sibling (sandbox=${sandbox})`, async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-hook-budget-'));
    let mgr = null;
    t.after(async () => {
      await mgr?.close?.();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
    });
    fs.writeFileSync(path.join(tmpDir, '01-hang.mjs'), `
      export default {
        id: '01-hang',
        name: 'Hang Hook',
        hooks: {
          async onBeforeWake() {
            await new Promise((r) => setTimeout(r, 2200));
            return { extraPrompt: 'late' };
          }
        }
      };
    `);
    fs.writeFileSync(path.join(tmpDir, '02-healthy.mjs'), `
      export default {
        id: '02-healthy',
        name: 'Healthy Hook',
        hooks: {
          async onBeforeWake() {
            return { extraPrompt: 'healthy-ok' };
          }
        }
      };
    `);
    mgr = createExtensionManager({ extensionsDir: tmpDir, stateDir: tmpDir, sandbox });
    await mgr.init();
    const out = await mgr.runHook('onBeforeWake', { sessionKey: 'qq:group:1001', text: 'hi' });
    assert.deepEqual(out.extraPrompts, [{ extensionId: '02-healthy', text: 'healthy-ok' }]);
    const list = mgr.list();
    const hangEntry = list.find((e) => e.id === '01-hang');
    const healthyEntry = list.find((e) => e.id === '02-healthy');
    assert.equal(hangEntry.errorCount, 1);
    assert.equal(hangEntry.hookHealth.timeouts, 1);
    assert.equal(healthyEntry.hitCount, 1);
    assert.equal(healthyEntry.hookHealth.timeouts, 0);
  });
}
test('wake admission stops before judging a blocked bot and after a mid-judgment recall', async () => {
  const pending = Promise.withResolvers();
  let calls = 0;
  const input = { key:'qq:group:88', kind:'group', reason:'anyMessage', cfg:{}, ticket:{}, event:{} };
  const deps = {
    isPrivateSessionKey: () => false, isDirectedWakeReason: () => false,
    botLoopGuard: { evaluateIncoming: () => ({ blocked:true, reason:'bot_loop_tripped', pingPongCount:3 }) },
    silenceJudge: { evaluateAsync: () => { calls++; return pending.promise; } },
  };
  assert.equal((await planIncomingWake(input, deps)).action, 'cooldown');
  assert.equal(calls, 0);
  input.explicitAtSelfForRepeat = true;
  const decision = planIncomingWake(input, deps);
  input.ticket.recalled = true;
  pending.resolve({ blocked:false });
  assert.equal((await decision).action, 'cancel');
  assert.equal(calls, 1);
});
test('sandbox callbacks charge the dispatched plugin even during hot reload', async () => {
  const original = { id:'same', hooks:['onAfterReply'] };
  const replacement = { ...original };
  const registry = new Map([[original.id, original]]);
  const errors = [];
  await dispatchExtensionHook({
    registry, useSandbox:true, disabledIds:new Set(), hasActiveHook: () => true,
    hasMatchingMenuConsumer: () => false, hookTimeoutMs:1000,
    getMatchingConfigs: () => ({}), log: text => errors.push(text),
    sandboxHost: { async runHook() {
      registry.set(original.id, replacement);
      return { timings:[{ pluginId:'same', failed:true, ms:20 }], errors:[{ pluginId:'same', error:'old' }] };
    } },
  }, 'onAfterReply', {});
  assert.equal(hookBudgetHealth(original).runs, 1);
  assert.equal(original.errorCount, 1);
  assert.equal(hookBudgetHealth(replacement), null);
  assert.equal(replacement.errorCount, undefined);
});
