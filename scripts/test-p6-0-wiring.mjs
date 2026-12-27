import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBotLoopGuard, computeDynamicGroupCadence } from '../src/group-intelligence.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';
import { createWakeTriggerAndDigestHelpers } from '../src/bridge/wake-scheduler-runtime.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createBridgeStability, createGracefulShutdownController } from '../src/bridge/lifecycle-and-whale-wiring.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== P6-0 生产链路闭环回归测试 ===');

await test('1. P6-0.1 多机器人防互聊完整闭环：recordSentMessagesV2 自动调用 noteSelfReply，第 3 次触发熔断', () => {
  const guard = createBotLoopGuard({ knownBotIds: ['8888001'], maxAlternatingTurns: 3, pingPongWindowMs: 15_000, cooldownMs: 300_000 });
  {
    const st = { lastUnreadSeq: 1, lastReadThroughSeq: 1, unread: [], recentMessages: [] };
    const snap = createSnapshotAndNoticesRuntime({
      botLoopGuard: guard,
      getCfg: () => ({ socialV2: { context: { recentLimit: 100 }, memoryV2: { enabled: false } } }),
      getSocialV2State: () => st,
      saveSocialV2State: () => {},
      v2ToolEnabled: () => true,
      redactKnownTokensOnly: (s) => String(s || ''),
      isGroupSessionKey: () => true,
      isOwnerChatSessionKey: () => false,
      isOwnerQqSessionKey: () => false,
      parsePlatformKey: () => ({ platform: 'qq', kind: 'group', id: '666001' }),
      getSelfUserId: () => '99999',
      getSelfDisplayName: () => '测试角色',
      recordSmartChimeReply: () => {},
      pendingFactCheckByKey: new Map(),
      notifySessionUnreadAdvancement: () => {},
    });

    const key = 'qq:group:666001';
    const r1 = (() => { snap.recordSentMessagesV2(key, ['回复1']); return guard.evaluateIncoming(key, { userId: '8888001', senderName: '外部Bot', nowMs: Date.now() + 100 }); })();
    assert.equal(r1.blocked, false);
    assert.equal(r1.pingPongCount, 1);

    const r2 = (() => { snap.recordSentMessagesV2(key, ['回复2']); return guard.evaluateIncoming(key, { userId: '8888001', senderName: '外部Bot', nowMs: Date.now() + 200 }); })();
    assert.equal(r2.blocked, false);
    assert.equal(r2.pingPongCount, 2);

    const r3 = (() => { snap.recordSentMessagesV2(key, ['回复3']); return guard.evaluateIncoming(key, { userId: '8888001', senderName: '外部Bot', nowMs: Date.now() + 300 }); })();
    assert.equal(r3.blocked, true, '第 3 次短间隔乒乓互回必须触发熔断');
    assert.equal(r3.reason, 'bot_loop_tripped');
    const other = createBotLoopGuard();
    assert.equal(other.evaluateIncoming(key, { userId: "8888001", senderName: "Bot" }).blocked, false);
  }
});

await test('2. P6-0.2 群聊动态调频真实接入决策：水群降频、冷清提权且 probability=0 保持 0', () => {
  const now = Date.now();
  const floodMsgs = Array.from({ length: 65 }, (_, i) => ({ isSelf: false, userId: String(i % 6), time: now - i * 1000 }));
  const floodCad = computeDynamicGroupCadence(floodMsgs, now);
  assert.equal(floodCad.level, 'flood');
  assert.equal(floodCad.probabilityScale, 0.45);

  const quietCad = computeDynamicGroupCadence([{ isSelf: false, userId: '1', time: now - 10_000 }], now);
  assert.equal(quietCad.level, 'quiet');
  assert.equal(quietCad.probabilityScale, 1.25);

  // 通过 evaluateWakeTriggerV2 验证 probability=0 时即使冷清群也不会随机唤醒
  const { evaluateWakeTriggerV2 } = createWakeTriggerAndDigestHelpers({
    STATE_DIR: '',
    cfg: { socialV2: { wake: {} } },
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    getSelfUserId: () => '99999',
    getSelfDisplayName: () => '角色A',
    getSelfNickCandidates: () => ['角色A'],
    parsePlatformKey: () => ({ platform: 'qq', kind: 'group', id: '777001' }),
    resolveSessionWakeOverrideV2: () => null,
    isPrivateSessionKey: () => false,
    sanitizeDisplayName: (s) => String(s || ''),
    log: () => {},
  });
  const st = {
    wakeConfig: { triggers: { probability: 0, atMention: true, nameMention: true, keywords: [] } },
    recentMessages: [{ isSelf: false, userId: '1001', time: now - 5000, text: 'hi' }],
  };
  const wakeRes = evaluateWakeTriggerV2('qq:group:777001', st, { message: [], user_id: '1001', self_id: '99999' }, 'group', '今天天气不错', '今天天气不错', false);
  assert.equal(wakeRes, null, '原始 probability=0 时动态调频不得擅自开启随机唤醒');
});

await test('3. P6-0.3 记忆冲突确认真实注入：pending 冲突触发 [记忆核实提示] 且 12h 冷却不刷屏', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p6-0-conf-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    const f1 = mem.addFact({ scope: 'qq:private:10001', ownerUid: '10001', category: '喜好', factKey: 'food.berry', content: '我最喜欢吃草莓', importance: 4, nowMs: now - 86_400_000 });
    const f2 = mem.addFact({ scope: 'qq:private:10001', ownerUid: '10001', category: '喜好', factKey: 'food.berry', content: '我从来不吃草莓', importance: 4, autoSupersede: false, nowMs: now });
    assert.ok(f1.id && f2.id);

    // 显式写入 pending 冲突记录（模拟冲突检测入库）
    const dbFile = path.join(tmpDir, 'memory-v2.sqlite');
    const rawDb = new DatabaseSync(dbFile);
    rawDb.prepare(`
      INSERT INTO memory_conflicts (scope, owner_uid, fact_key, left_fact_id, right_fact_id, reason, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run('qq:private:10001', '10001', 'food.berry', f1.id, f2.id, 'taste_opposite', now);

    const query = { scope:'qq:private:10001', query:'吃草莓', speakerId:'10001', maxChars:900, nowMs:now };
    const queryPlan = rawDb.prepare(`EXPLAIN QUERY PLAN SELECT left_fact_id, right_fact_id FROM memory_conflicts
      WHERE scope = ? AND owner_uid = ? AND status = 'pending' ORDER BY created_at DESC, id DESC LIMIT 1`)
      .all(query.scope, query.speakerId);
    assert.ok(queryPlan.some(row => row.detail.includes('idx_conflicts_pending_owner')));
    assert.doesNotMatch(mem.buildPromptInjection({ ...query, speakerId:'10002' }), /记忆核实提示/);
    const before = mem.getRecallRevision();
    rawDb.prepare('UPDATE memory_facts SET no_inject=1 WHERE id=?').run(f2.id);
    assert.notEqual(mem.getRecallRevision(), before);
    assert.doesNotMatch(mem.buildPromptInjection(query), /记忆核实提示|我从来不吃草莓/);
    rawDb.prepare('UPDATE memory_facts SET no_inject=0, archived=1 WHERE id=?').run(f2.id);
    assert.doesNotMatch(mem.buildPromptInjection(query), /记忆核实提示/);
    rawDb.prepare('UPDATE memory_facts SET archived=0 WHERE id=?').run(f2.id);
    const delivery = {};
    assert.match(mem.buildPromptInjection({ ...query, delivery }), /记忆核实提示/);
    delivery.confirmMemory('not delivered');
    const inj1 = mem.buildPromptInjection(query);
    assert.match(inj1, /记忆核实提示/);
    assert.match(inj1, /我最喜欢吃草莓/);

    const inj2 = mem.buildPromptInjection({ scope: 'qq:private:10001', query: '吃草莓', speakerId: '10001', maxChars: 900, nowMs: now + 60_000 });
    assert.equal(inj2.includes('记忆核实提示'), false, '12 小时冷却期内不得重复注入冲突确认提示');

    // 验证玩笑冲突不会触发核实提示
    const fJoke = mem.addFact({ scope: 'qq:group:90099', ownerUid: '20001', category: '居住', factKey: 'home.city', content: '其实我住在月球开玩笑的哈哈', importance: 3, autoSupersede: false, nowMs: now });
    const fCity = mem.addFact({ scope: 'qq:group:90099', ownerUid: '20001', category: '居住', factKey: 'home.city', content: '住在杭州', importance: 4, autoSupersede: false, nowMs: now - 1000 });
    rawDb.prepare(`
      INSERT INTO memory_conflicts (scope, owner_uid, fact_key, left_fact_id, right_fact_id, reason, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run('qq:group:90099', '20001', 'home.city', fCity.id, fJoke.id, 'joke_conflict', now);
    rawDb.close();
    const injJoke = mem.buildPromptInjection({ scope: 'qq:group:90099', query: '住在杭州', speakerId: '20001', maxChars: 900, nowMs: now });
    assert.equal(injJoke.includes('记忆核实提示'), false, '玩笑冲突不得触发记忆核实提示');
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('4. P6-0.4 优雅退出控制器统一释放稳定性维护调度器', async () => {
  const order = [];
  const runtime = createBridgeStability({
    memoryMonitor: { stop: () => order.push('stop') },
    sqliteMemory: { close: () => order.push('close'), runMaintenance: () => { order.push('audit'); return { ok: true }; } },
  });
  runtime.start({});
  runtime.start({});
  const ctrl = createGracefulShutdownController({ closeSqliteMemory: runtime.close });
  await ctrl.gracefulStopAllSubsystems();
  await ctrl.gracefulStopAllSubsystems();
  assert.deepEqual(order, ['audit', 'stop', 'close']);
});

console.log(`=== 完成：${passed} 项通过 ===`);
