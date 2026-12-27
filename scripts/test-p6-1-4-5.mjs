// node --test scripts/test-p6-1-4-5.mjs
// P6-1 / P6-4 / P6-5 纯行为回归测试（零源码字符串扫描）
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecallCoalescer } from '../src/memory/recall-coalescer.js';
import { createPromptPrefixCache } from '../src/prompt-prefix-cache.js';
import { createModelFallbackGuard } from '../src/model-fallback-guard.js';
import {
  ERROR_CIRCUIT_STRIKE_LIMIT,
  filterEligibleHookIds,
  hookBudgetHealth,
  recordHookExecution,
} from '../src/extensions/hook-budget.js';
import {
  canFallbackAfterForwardErrorHelper,
  normalizeSessionHintOverrideEntryHelper,
  redactKnownTokensOnlyHelper,
  suggestQuietMsV2Helper,
  selectWakeWindow, waitForWakeInputs,
} from '../src/bridge/send-chain-utils.js';
import { evalConsoleViewInVm } from './helpers/console-view-vm.mjs';

test('P6-1: RecallCoalescer 支持并发合并、TTL 命中、浅拷贝隔离与作用域失效', async () => {
  const coalescer = createRecallCoalescer({ ttlMs: 200, maxEntries: 4 });
  let calls = 0;
  const key = coalescer.buildKey('group:1001', { q: '草莓蛋糕', lim: 5 });
  const fetcher = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return [{ id: 1, text: '喜欢草莓蛋糕' }];
  };

  const timingA = {};
  const timingB = {};
  const [resA, resB, resC] = await Promise.all([
    coalescer.run(key, fetcher, { timing: timingA }),
    coalescer.run(key, fetcher, { timing: timingB }),
    coalescer.run(key, fetcher),
  ]);
  assert.equal(calls, 1, '并发同键检索应仅穿透 1 次');
  assert.equal(timingB.coalesced, true);
  assert.deepEqual(resA, resB);
  assert.deepEqual(resB, resC);

  // 原地修改返回值不得污染缓存
  resA.push({ id: 99, text: '污染项' });
  const timingHit = {};
  const cached = await coalescer.run(key, fetcher, { timing: timingHit });
  assert.equal(calls, 1, 'TTL 内应命中结果缓存');
  assert.equal(timingHit.resultCached, true);
  assert.equal(cached.length, 1, '缓存应返回浅拷贝数组');

  // 作用域失效后重新触发检索
  assert.equal(coalescer.invalidateScope('group:1001'), 1);
  await coalescer.run(key, fetcher);
  assert.equal(calls, 2, 'invalidateScope 后应重新执行检索');

  const stats = coalescer.getStats();
  assert.equal(stats.coalesced, 2);
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 2);
});

test('P6-1: PromptPrefixCache 命中缓存并累计节省字符数，支持指纹失效', () => {
  const cache = createPromptPrefixCache({ maxEntries: 3, ttlMs: 10_000 });
  let builds = 0;
  const builder = () => {
    builds += 1;
    return '固定人设规则段落';
  };
  const v1 = cache.getOrBuild(['group:1', 'persona-v1'], builder, 1000);
  const v2 = cache.getOrBuild(['group:1', 'persona-v1'], builder, 2000);
  assert.equal(v1, '固定人设规则段落');
  assert.equal(v2, v1);
  assert.equal(builds, 1);
  assert.equal(cache.getStats().hits, 1);
  assert.equal(cache.getStats().savedChars, v1.length);

  assert.equal(cache.invalidate(['group:1', 'persona-v1']), true);
  cache.getOrBuild(['group:1', 'persona-v1'], builder, 3000);
  assert.equal(builds, 2);
});

test('P6-1: ModelFallbackGuard 连续超时自动切换备用模型并在冷却期满半开恢复', () => {
  const guard = createModelFallbackGuard({
    timeoutMs: 5000,
    slowThresholdMs: 2000,
    strikeLimit: 2,
    cooldownMs: 30_000,
  });

  // 初始健康使用主模型
  assert.deepEqual(guard.pickModel('primary-m', ['backup-m'], 1000), {
    model: 'primary-m',
    switched: false,
    reason: 'primary_healthy',
  });

  // 连续 2 次超时触发冷却
  guard.recordResult('primary-m', { elapsedMs: 6000, timedOut: true, failed: true, now: 1000 });
  assert.equal(guard.pickModel('primary-m', ['backup-m'], 1500).model, 'primary-m');
  guard.recordResult('primary-m', { elapsedMs: 6500, timedOut: true, failed: true, now: 2000 });

  const switched = guard.pickModel('primary-m', ['backup-m'], 5000);
  assert.equal(switched.model, 'backup-m');
  assert.equal(switched.switched, true);
  assert.equal(switched.reason, 'primary_cooldown');

  // 冷却期满进入半开探测
  const probe = guard.pickModel('primary-m', ['backup-m'], 35_000);
  assert.equal(probe.model, 'primary-m');
  assert.equal(probe.reason, 'half_open_probe');

  // 一次快速成功即恢复健康
  guard.recordResult('primary-m', { elapsedMs: 300, failed: false, now: 35_100 });
  const recovered = guard.pickModel('primary-m', ['backup-m'], 35_200);
  assert.equal(recovered.model, 'primary-m');
  assert.equal(recovered.reason, 'primary_healthy');
  assert.equal(guard.getSnapshot(35_200).switchCount, 1);
});

test('P6-5: hook-budget 对非拦截后台钩子启用连续异常熔断隔离，安全前置钩子绝不跳过', () => {
  const bgRec = { id: 'noisy-bg' };
  const secRec = { id: 'safety-guard' };
  const registry = new Map([
    [bgRec.id, bgRec],
    [secRec.id, secRec],
  ]);

  const baseNow = 100_000;
  for (let i = 0; i < ERROR_CIRCUIT_STRIKE_LIMIT; i += 1) {
    recordHookExecution(bgRec, 'onAfterReply', 12, { failed: true, now: baseNow + i * 10 });
    recordHookExecution(secRec, 'onMessage', 12, { failed: true, now: baseNow + i * 10 });
  }

  const bgHealth = hookBudgetHealth(bgRec, baseNow + 1000);
  assert.equal(bgHealth.circuitOpen, true);
  assert.equal(bgHealth.circuitTrips, 1);

  const eligibleBg = filterEligibleHookIds(registry, 'onAfterReply', ['noisy-bg'], baseNow + 1000);
  assert.equal(eligibleBg.size, 0, '熔断期间应跳过后台插件');
  assert.equal(hookBudgetHealth(bgRec, baseNow + 1000).skippedCircuit, 1);

  const eligibleSec = filterEligibleHookIds(registry, 'onMessage', ['safety-guard'], baseNow + 1000);
  assert.equal(eligibleSec.has('safety-guard'), true, '安全拦截前置钩子绝不能自动跳过');

  // 冷却期满一次正常执行复位熔断状态
  recordHookExecution(bgRec, 'onAfterReply', 10, { failed: false, now: baseNow + 200_000 });
  assert.equal(hookBudgetHealth(bgRec, baseNow + 200_001).circuitOpen, false);
  assert.equal(hookBudgetHealth(bgRec, baseNow + 200_001).consecutiveErrors, 0);
});

test('P6-5: send-chain-utils 拆出辅助函数行为保持等价', () => {
  const dynamicToken = ['tok', 'alpha', '999'].join('_');
  assert.equal(
    redactKnownTokensOnlyHelper(`hello ${dynamicToken}`, [[dynamicToken]], () => false),
    'hello ***',
  );
  assert.equal(canFallbackAfterForwardErrorHelper({ _notSentOverWs: true }), true);
  assert.equal(canFallbackAfterForwardErrorHelper({ code: 'ONEBOT_CLOSED', _notSentOverWs: true }), false);
  assert.deepEqual(
    normalizeSessionHintOverrideEntryHelper({ participationHintEnabled: false, extra: 1 }),
    { participationHintEnabled: false },
  );
  assert.equal(normalizeSessionHintOverrideEntryHelper({ extra: 1 }), null);
  assert.equal(suggestQuietMsV2Helper(null, 7500), 7500);
});

test('P6-4: poll-scheduler 支持后台标签页降频与作用域监听器一次性清理', () => {
  const createdTimers = [];
  const docListeners = new Map();
  let removedCount = 0;
  const fakeDoc = {
    hidden: false,
    addEventListener: (ev, fn) => docListeners.set(ev, fn),
    removeEventListener: () => { removedCount += 1; },
  };
  const ctx = {
    document: fakeDoc,
    currentConsolePage: 'overview',
    setInterval(fn, ms) {
      const handle = { fn, ms, cleared: false };
      createdTimers.push(handle);
      return handle;
    },
    clearInterval(handle) {
      if (handle) handle.cleared = true;
    },
  };
  ctx.window = ctx;
  evalConsoleViewInVm('poll-scheduler', ctx, { includeCompanions: false });

  const scheduler = ctx.HakimiPollScheduler;
  scheduler.register('bg-poll', () => {}, { intervalMs: 1000, allowWhenHidden: true, backgroundMultiplier: 4 });
  assert.equal(createdTimers[0].ms, 1000);

  fakeDoc.hidden = true;
  docListeners.get('visibilitychange')();
  assert.equal(createdTimers[0].cleared, true);
  assert.equal(createdTimers[1].ms, 4000, '切入后台后应按 4 倍降频');
  assert.equal(scheduler.getStats().backgroundThrottled, 1);

  scheduler.registerScopedListener('panel-a', fakeDoc, 'click', () => {});
  scheduler.registerScopedListener('panel-a', fakeDoc, 'keydown', () => {});
  assert.equal(scheduler.getStats().scopedListenerCount, 2);
  assert.equal(scheduler.cleanupScopeListeners('panel-a'), 2);
  assert.equal(removedCount, 2);
  assert.equal(scheduler.getStats().scopedListenerCount, 0);
});

test('P6-4: 拆分后的 market-cards.js 与 memory-formatters.js 核心函数可独立运行', () => {
  const marketCtx = {
    esc: (s) => String(s ?? ''),
    marketState: { sourceInfo: { allowRemoteImages: false } },
  };
  evalConsoleViewInVm('market-cards', marketCtx, { includeCompanions: false });
  assert.equal(marketCtx.formatMarketDownloads(2450), '2.5k');
  assert.equal(marketCtx.sortMarketItems([{ id: 'a', downloads: 10 }, { id: 'b', downloads: 80 }], 'downloads')[0].id, 'b');

  const memCtx = {
    esc: (s) => String(s ?? ''),
    AFF_UI_STAGES: [
      { label: '戒备', color: '#888', icon: 'x' },
      { label: '陌生', color: '#888', icon: 'x' },
      { label: '熟悉', color: '#888', icon: 'x' },
      { label: '友好', color: '#888', icon: 'x' },
      { label: '亲近', color: '#888', icon: 'x' },
      { label: '挚友', color: '#888', icon: 'x' },
    ],
    formatMemScopeOption: (gid) => gid || '默认',
  };
  evalConsoleViewInVm('memory-formatters', memCtx, { includeCompanions: false });
  assert.equal(memCtx.normalizeMemGroupId('wechat:group:12345'), 'wechat:12345');
  assert.equal(memCtx.cleanRealNick('私聊'), '');
  const merged = memCtx.mergeProfilesByUser([
    { groupId: '100', userId: '42', nickname: '阿喵', msgCount: 3 },
    { groupId: 'private', userId: '42', dmSummary: '私聊摘要', msgCount: 5, isFriend: true },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].msgCount, 8);
  assert.equal(merged[0].dmSummary, '私聊摘要');
});
test('invalidate during recall cannot repopulate or detach a newer request', async () => {
  const c = createRecallCoalescer();
  const key = c.buildKey('group:1', { q: 'test' });
  const old = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const first = c.run(key, () => old.promise);
  c.invalidateScope('group:1');
  const second = c.run(key, () => fresh.promise);
  old.resolve(['stale']);
  await first;
  const third = c.run(key, () => assert.fail('new flight was detached'));
  fresh.resolve(['new']);
  assert.deepEqual(await second, ['new']);
  assert.deepEqual(await third, ['new']);
});
test('wake timing ignores late arrivals and retries use only their original trigger', async () => {
  const rows = [{ seq:1, receivedAt:100 }, { seq:2, receivedAt:180 }, { seq:3, receivedAt:250 }];
  const snapshot = { messages:rows.slice(1) };
  const opts = { scheduledAt:200, wakeAt:300 };
  const result = selectWakeWindow(rows, snapshot, opts, false, true);
  assert.equal(result.timing.receivedAt, 180);
  assert.deepEqual(result.rows, rows.slice(1));
  opts.retry = { triggerSeq:1, firstWakeAt:225 };
  assert.equal(selectWakeWindow(rows, snapshot, opts, false, true).timing, undefined);
  const controller = new AbortController();
  const pending = { task: new Promise(() => {}) };
  const waiting = waitForWakeInputs(pending, null, controller.signal);
  controller.abort();
  assert.deepEqual(await waiting, []);
  assert.deepEqual(await waitForWakeInputs(pending, null, controller.signal), []);
});
test('page timers sleep off-page and obsolete handles cannot mutate replacements', async () => {
  const timers = new Set();
  const ctx = {
    document: { hidden:false }, currentConsolePage:'overview',
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); },
  };
  ctx.window = ctx;
  evalConsoleViewInVm('poll-scheduler', ctx);
  const scheduler = ctx.HakimiPollScheduler;
  const old = scheduler.register('chat', () => {}, { pages:['live'] });
  assert.equal(timers.size, 0);
  scheduler.notifyPageChange('live');
  assert.equal(timers.size, 1);
  const next = scheduler.register('chat', () => {}, { pages:['live'] });
  old.pause();
  old.stop();
  assert.equal(await old.triggerNow(), false);
  assert.equal(timers.size, 1);
  scheduler.notifyPageChange('overview');
  assert.equal(timers.size, 0);
  scheduler.register('live-turn', () => {}, { pages:['live'], activePredicate: () => true });
  assert.equal(timers.size, 1);
  ctx.document.hidden = true;
  scheduler.notifyVisibilityChange();
  scheduler.notifyPageChange('live');
  assert.equal(timers.size, 0);
  ctx.document.hidden = false;
  scheduler.notifyVisibilityChange();
  assert.equal(timers.size, 2);
  next.stop();
  assert.equal(timers.size, 1);
});

test('avatar requests share pending work, limit concurrency, evict and retry', async () => {
  let active = 0, peak = 0, calls = 0, now = 1;
  const ctx = { Date:{ now: () => now }, api: async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return { ok:true, dataUri:'data:image/png;base64,abc' };
  }};
  evalConsoleViewInVm('memory-avatars', ctx);
  const fetch = ctx.fetchMemAvatarDataUriMcp;
  await Promise.all(Array.from({ length: 300 }, (_, i) => fetch(String(10000 + (i % 150)))));
  assert.equal(calls, 150);
  assert.equal(peak, 6);
  assert.equal(ctx.readMemAvatar('10000'), undefined);
  assert.ok(ctx.readMemAvatar('10149'));
  ctx.cacheMemAvatar('err', 'ERR');
  assert.equal(await fetch('err'), 'ERR');
  now += 30001;
  assert.notEqual(await fetch('err'), 'ERR');
  ctx.cacheMemAvatar('large', 'a'.repeat(4 * 1024 * 1024));
  assert.equal(ctx.readMemAvatar('10149'), undefined);
});
test('failures in a single background hook do not disable siblings or admission hooks', () => {
  const plugin = { id:'mixed' };
  const registry = new Map([[plugin.id, plugin]]);
  const allowed = name => filterEligibleHookIds(registry, name, [plugin.id], 5000).has(plugin.id);
  for (let n = 0; n < 5; n++) {
    recordHookExecution(plugin, 'onTick', 10, { failed:true, now:1000+n });
    recordHookExecution(plugin, 'onAfterReply', 10, { now:1100+n });
  }
  assert.equal(allowed('onTick'), false);
  for (const name of ['onAfterReply', 'onMessageSummary', 'onBeforeWake', 'onMessage']) {
    assert.equal(allowed(name), true);
  }
  for (let n = 0; n < 3; n++) recordHookExecution(plugin, 'onAfterReply', 1200, { now:2000+n });
  assert.equal(allowed('onAfterReply'), false);
  assert.equal(allowed('onMessageSummary'), true);
  assert.deepEqual(hookBudgetHealth(plugin, 5000).cooldowns.map(c => [c.name, c.cause]),
    [['onTick', 'error'], ['onAfterReply', 'slow']]);
  assert.deepEqual(hookBudgetHealth(plugin, 200000).cooldowns, []);
});
