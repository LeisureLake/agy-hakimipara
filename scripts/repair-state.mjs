import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeDb } from '../src/runtime-db.js';
import { createSocialV2Persistence } from '../src/bridge/social-v2-persistence.js';
import { createCompanionAndSlowRuntime } from '../src/bridge/companion-and-slow-runtime.js';
import { handleConsoleDoctorRoutes } from '../src/bridge/console-shell.js';
import { createAutoHealWatchdog } from '../src/auto-heal-watchdog.js';

const a = 'qq:group:10001', b = 'qq:group:10002';
const empty = () => ({ recentMessages: [], unread: [], wakeTimes: [], sendTimes: [] });
function tempDir(t, close) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-state-'));
  // Node runs after hooks in registration order. Release Windows handles first.
  t.after(() => {
    try { close(); }
    finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  });
  return dir;
}

test('an export cannot replace a full commit, and deferred changes survive immediate exit', async t => {
  const prev = globalThis.__qqCatFlushSocialV2State;
  let db;
  const stateDir = tempDir(t, () => {
    globalThis.__qqCatFlushSocialV2State = prev;
    db?.close();
  });
  const file = path.join(stateDir, 'social-v2.json');
  db = createRuntimeDb({ stateDir });
  const make = conversations => createSocialV2Persistence({
    socialV2: { paused: false, conversations, quarantinedConversations: new Map() },
    socialV2File: file, cfg: {}, runtimeDb: db, seenForwardIds: new Map(),
    sessionTransportMap: new Map(), qqEntityIds: { groups: new Set(), friends: new Set() },
    readJsonSafe: name => JSON.parse(fs.readFileSync(name, 'utf8')),
    atomicWriteJson: (name, obj) => fs.writeFileSync(name, JSON.stringify(obj)),
    seedContactsCacheFromDisk() {}, defaultWakeConfigV2: () => ({ triggers: {} }),
    pickWakeTriggersV2: () => ({}), normalizeSpeakerIdsV2: () => [], refreshDefaultWakeConfigV2() {},
    rememberAgentToken() {}, ensureWakeableV2() {}, scheduleProactiveCheckV2() {},
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const groups = new Map([[a, empty()]]);
  const first = make(groups);
  const save = first.saveSocialV2State;
  save({ immediate: true });
  groups.get(a).unread.push({ text: 'a1' });
  save({ key: a });
  t.mock.timers.tick(350);
  t.mock.timers.tick(3650);
  groups.get(a).unread.push({ text: 'a2' });
  save({ key: a });
  t.mock.timers.tick(350);
  t.mock.timers.tick(800);
  groups.set(b, { ...empty(), unread: [{ text: 'b1' }] });
  save({ key: b });
  // At +5350ms a pending export used to supersede the full +5500ms commit.
  t.mock.timers.tick(200);
  t.mock.timers.tick(150);
  await first.socialV2AsyncWriter.flushAsync();
  assert.equal(db.getSessionState(b)?.unread[0].text, 'b1');
  db.close();
  db = createRuntimeDb({ stateDir });
  const restored = new Map();
  const second = make(restored);
  second.loadSocialV2State();
  await second.socialV2AsyncWriter.flushAsync();
  assert.equal(restored.get(a).unread.length, 2);
  assert.equal(restored.get(b).unread[0].text, 'b1');
  restored.get(a).unread.push({ text: 'a3' });
  second.saveSocialV2State({ key: a, defer: true });
  globalThis.__qqCatFlushSocialV2State();
  assert.equal(db.getSessionState(a).unread.length, 3);
});

test('daily totals and rankings share the same session filter', t => {
  const db = createRuntimeDb();
  t.after(() => db.close());
  db.recordTokenTurn({ sessionKey: a, inputTokens: 1 });
  db.recordTokenTurn({ sessionKey: b, inputTokens: 10 });
  const one = db.queryDailyBill({ sessionKey: a });
  assert.equal(one.totals.inputTokens, 1);
  assert.deepEqual(one.bySession.map(r => r.sessionKey), [a]);
  assert.deepEqual(db.queryDailyBill({ sessionKey: 'absent' }).bySession, []);
  assert.equal(db.queryDailyBill().bySession.length, 2);
});

test('recovered tasks respect retry limits and stale completions are ignored', t => {
  const db = createRuntimeDb();
  t.after(() => db.close());
  const { id } = db.enqueueTask({ taskType: 'test', maxAttempts: 2, nowMs: 1000 });
  const first = db.claimNextTask({ nowMs: 1000 });
  assert.equal(db.recoverStaleRunningTasks({ nowMs: 130000 }), 1);
  const second = db.claimNextTask({ nowMs: 130000 });
  assert.equal(second.attempts, 2);
  assert.equal(db.completeTask(id, null, 130001, first.attempts), false);
  assert.equal(db.failTask(id, 'late', { attempt: first.attempts }).dead, false);
  const exhausted = [];
  assert.equal(db.recoverStaleRunningTasks({ nowMs: 260000, onExhausted: r => exhausted.push(r.id) }), 0);
  assert.deepEqual(exhausted, [id]);
  assert.equal(db.claimNextTask({ nowMs: 300000 }), null);
  assert.equal(db.getQueueStats().slow.failed, 1);
});

for (const mode of ['unavailable', 'timeout', 'rejected', 'still_down', 'empty_tools', 'recovered']) {
  test('MCP verification / ' + mode, async () => {
    let refreshes = 0;
    const watchdog = createAutoHealWatchdog({
      discoverLsFn: async () => mode === 'unavailable' ? null : {},
      callLsRpcFn: async (_, method) => {
        if (mode === 'timeout') throw new Error('timeout');
        if (method.endsWith('RefreshMcpServers')) {
          refreshes++;
          if (mode === 'rejected') throw new Error('offline');
          return {};
        }
        if (!refreshes || mode === 'still_down') return { states: [] };
        return { states: [{ spec: { originalServerName: 'onebot' }, status: 'MCP_SERVER_STATUS_READY',
          tools: mode === 'empty_tools' ? [] : [{ name: 'send' }] }] };
      },
    });
    const result = await watchdog.runCheckOnce({ nowMs: 1000 });
    const ok = mode === 'recovered';
    assert.equal(result.ok, ok);
    assert.equal(result.stats.healedCounts.mcpRefreshes, +ok);
    assert.equal(result.healed.length, +ok);
    if (!ok) assert.doesNotMatch(result.stats.lastSummary, /正常|已确认/);
    await watchdog.runCheckOnce({ nowMs: 61000 });
    assert.equal(refreshes, ['unavailable', 'timeout'].includes(mode) ? 0 : 3);
  });
}

test('vision jobs retry empty downloads, mark failures and only save the affected group', async t => {
  const db = createRuntimeDb();
  const previousClose = globalThis.__runtimeDbClose;
  let rt;
  const dir = tempDir(t, () => {
    rt?.stopQzoneAutoScheduler();
    rt?.agyDailySchedule.stopAutoScheduler();
    if (globalThis.__runtimeDbClose !== previousClose) globalThis.__runtimeDbClose?.();
    globalThis.__runtimeDbClose = previousClose;
    db.close();
  });
  const saves = [];
  let available = false;
  const messages = ['retry', 'dead', 'invalid'].map(messageId => ({ messageId, visionStatus: 'queued' }));
  const groups = new Map([[a, { unread: messages, recentMessages: messages.map(m => ({ ...m })) }]]);
  rt = createCompanionAndSlowRuntime({
    ROOT: dir, CODE_ROOT: dir, STATE_DIR: dir, runtimeDb: db,
    getCfg: () => ({ doctor: { autoHeal: false }, socialV2: { memoryV2: { enabled: false } } }),
    getSocialV2: () => ({ conversations: groups }), canonicalV2Key: k => k,
    saveSocialV2State: opts => saves.push(opts), getSemanticAux: () => null,
    getFetchMediaData: () => async () => available ? [{ data: 'AQID', mimeType: 'image/png' }] : [],
    getApi: () => ({}), getBot: () => null, getSelfDisplayName: () => 'test', getSelfUserId: () => '',
    readJsonSafe: () => ({}), atomicWriteJson() {}, log() {}, readRoleState: () => ({}),
    proxyAwareFetch: async () => { throw new Error('unexpected network'); },
  });
  for (const m of messages) db.enqueueTask({
    taskType: 'vision_backfill', maxAttempts: m.messageId === 'dead' ? 1 : 2,
    payload: { key: a, messageId: m.messageId, items: m.messageId === 'invalid' ? [] : [{ kind: 'image' }] },
  });
  assert.equal(await rt.drainSlowRuntimeQueue(), 0);
  assert.deepEqual(messages.map(m => m.visionStatus), ['queued', 'failed', 'failed']);
  assert.equal(db.getQueueStats().slow.pending, 1);
  available = true;
  db.getRawDb().exec("UPDATE task_queue SET next_run_at = 0 WHERE status = 'pending'");
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.equal(messages[0].visionStatus, 'ready');
  assert.equal(groups.get(a).recentMessages[0].visionStatus, 'ready');
  assert.equal(db.getQueueStats().slow.completed, 1);
  assert.deepEqual(saves, [{ key: a }, { key: a }, { key: a }]);

  // Manual recovery must also update the message, even with automatic checks disabled.
  const manual = { messageId: 'manual', visionStatus: 'queued' };
  messages.push(manual);
  db.enqueueTask({ taskType: 'vision_backfill', maxAttempts: 1, nowMs: 1000,
    payload: { key: a, messageId: manual.messageId, items: [{kind: 'image'}] } });
  db.claimNextTask({ nowMs: 1000 });
  let reply;
  await handleConsoleDoctorRoutes({ method: 'POST', headers: {} }, { pathname: '/api/doctor/fix' }, {
    readBody: async () => ({ action: 'recover_tasks' }), sendJson: result => { reply = result; },
    runtimeDb: db, autoHealWatchdog: rt.autoHealWatchdog, drainSlowRuntimeQueue: rt.drainSlowRuntimeQueue,
  });
  assert.equal(manual.visionStatus, 'failed');
  assert.deepEqual(saves.at(-1), { key: a });
  assert.match(reply.message, /慢任务恢复=0 · 重试耗尽=1/);
});

for (const mode of ['missing', 'all_failed', 'partial', 'timeout', 'empty_tools', 'ready', 'auto_heal']) {
  test('manual MCP doctor / ' + mode, async () => {
    let response, statusCode, refreshed = 0, queried = 0, drained = 0;
    const action = mode === 'auto_heal' ? 'auto_heal' : 'refresh_mcp';
    const handled = await handleConsoleDoctorRoutes({ method: 'POST', headers: {} }, { pathname: '/api/doctor/fix' }, {
      cfg: { socialV2: { fastPath: { clientLsSlimMcp: false } } },
      readBody: async () => ({ action }),
      sendJson: (msg, code = 200) => { response = msg; statusCode = code; },
      discoverLsFn: async () => mode === 'missing' ? null : {},
      drainSlowRuntimeQueue: async () => ++drained,
      callLsRpcFn: async (_, method) => {
        if (method.endsWith('RefreshMcpServers')) {
          refreshed++;
          if (mode === 'all_failed' || mode === 'auto_heal') throw new Error('offline');
          if (mode === 'partial' && refreshed === 2) return { ok: false };
          return {};
        }
        queried++;
        if (mode === 'timeout') throw new Error('timeout');
        return { states: [{
          spec: { serverName: 'agy-hakimipara_onebot' }, status: 'MCP_SERVER_STATUS_READY',
          tools: mode === 'empty_tools' ? [] : [{ name: 'send' }],
        }] };
      },
    });
    assert.equal(handled, true);
    assert.equal(response.ok, mode === 'ready');
    assert.equal(statusCode, mode === 'ready' ? 200 : 502);
    assert.equal(refreshed, mode === 'missing' ? 0 : 3);
    assert.equal(queried, ['missing', 'all_failed', 'auto_heal'].includes(mode) ? 0 : 1);
    if (mode === 'ready') assert.match(response.message, /已确认 OneBot MCP 就绪/);
    else assert.ok(response.error && response.issues.length > 0);
    if (mode === 'partial') assert.match(response.error, /刷新失败 1\/3/);
    if (mode === 'auto_heal') {
      assert.equal(drained, 1);
      assert.match(response.message, /消费完成=1/);
      assert.doesNotMatch(response.message, /已通知客户端|全链路状态良好/);
    }
  });
}
