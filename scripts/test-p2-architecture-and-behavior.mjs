/**
 * P2 架构解耦与核心模块纯行为回归测试 (scripts/test-p2-architecture-and-behavior.mjs)
 *
 * 原则：零源码文本/正则匹配（不调用 readFileSync 扫描业务源码），
 * 直接通过内存 SQLite 与真实模块工厂验证长期记忆、入站预处理及管理/拍一拍路由契约。
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createRecentInjectionTracker } from '../src/cat-memory-v20.js';
import { DEFAULT_AFFECTION_CONFIG, normalizeAffectionConfig } from '../src/affection-system.js';
import { createAdminLegacyAndPokeHandlers, isBuiltinAdminSlashCommand } from '../src/bridge/admin-legacy-and-poke.js';
import { createIncomingPreprocess, hasOnlyTextSegments } from '../src/bridge/incoming-preprocess.js';
import { createEmbeddingSyncMethods } from '../src/memory/embedding-sync.js';
import { createPromptInjectionMethods } from '../src/memory/prompt-injection.js';
import { initSqliteMemorySchema } from '../src/memory/schema-and-migrations.js';

function createInMemorySqlite() {
  const db = new DatabaseSync(':memory:');
  const pool = new Map();
  db.prepareCached = (sql) => {
    let st = pool.get(sql);
    if (!st) {
      st = db.prepare(sql);
      pool.set(sql, st);
    }
    return st;
  };
  initSqliteMemorySchema(db, () => {});
  return db;
}

test('embedding-sync: optimistic expectedContent check, cache invalidation and model mismatch upgrade', async () => {
  const db = createInMemorySqlite();
  const invalidated = [];
  const { upsertFactEmbedding, getEmbeddingStats, syncMissingEmbeddings } = createEmbeddingSyncMethods({
    db,
    isClosed: () => false,
    invalidateVector: (fid) => invalidated.push(fid),
  });

  const now = 1_700_000_000_000;
  const r1 = db.prepare(`
    INSERT INTO memory_facts(scope, kind, category, fact_key, content, importance, archived, created_at, updated_at)
    VALUES ('qq:group:100', 'episodic', '偏好', 'drink', '喜欢冰美式', 4, 0, ?, ?)
  `).run(now, now);
  const r2 = db.prepare(`
    INSERT INTO memory_facts(scope, kind, category, fact_key, content, importance, archived, created_at, updated_at)
    VALUES ('qq:group:100', 'episodic', '偏好', 'food', '讨厌香菜', 3, 0, ?, ?)
  `).run(now, now);
  const id1 = Number(r1.lastInsertRowid);
  const id2 = Number(r2.lastInsertRowid);

  // expectedContent 不匹配时拒绝过期向量覆盖
  assert.equal(upsertFactEmbedding({ factId: id1, model: 'old-v1', vector: [0.1, 0.2], expectedContent: '已被改写的旧文本', nowMs: now }), false);
  assert.equal(invalidated.length, 0);

  // 正常写入旧模型向量并触发缓存失效
  assert.equal(upsertFactEmbedding({ factId: id1, model: 'old-v1', vector: [0.25, 0.75], expectedContent: '喜欢冰美式', nowMs: now }), true);
  assert.deepEqual(invalidated, [id1]);

  const statsBefore = getEmbeddingStats('text-embedding-3');
  assert.equal(statsBefore.totalFacts, 2);
  assert.equal(statsBefore.embeddedFacts, 1);
  assert.equal(statsBefore.missingFacts, 1);
  assert.equal(statsBefore.mismatchedFacts, 1);

  // 增量同步同时补齐缺失项并升级异构旧模型向量
  const syncRes = await syncMissingEmbeddings({
    embedFn: async (text) => [text.length, 1],
    modelName: 'text-embedding-3',
    limit: 10,
    includeMismatched: true,
  });
  assert.equal(syncRes.processed, 2);
  assert.equal(syncRes.embedded, 2);
  assert.equal(syncRes.upgraded, 1);
  assert.equal(syncRes.failed, 0);

  const statsAfter = getEmbeddingStats('text-embedding-3');
  assert.equal(statsAfter.missingFacts, 0);
  assert.equal(statsAfter.mismatchedFacts, 0);
  assert.equal(statsAfter.matchedFacts, 2);
  assert.ok(invalidated.includes(id2));
  db.close();
});

test('prompt-injection: recheckFacts drops archived/DM-leaked precomputed facts and deferred confirmMemory gates traces', () => {
  const db = createInMemorySqlite();
  const now = 1_700_000_050_000;
  const fPublic = Number(db.prepare(`
    INSERT INTO memory_facts(scope, owner_uid, visibility, kind, category, fact_key, content, importance, archived, no_inject, created_at, updated_at)
    VALUES ('qq:group:200', '88801', 'public', 'episodic', '日常', 'pet', '家里养了一只橘猫叫大福', 4, 0, 0, ?, ?)
  `).run(now, now).lastInsertRowid);
  const fArchived = Number(db.prepare(`
    INSERT INTO memory_facts(scope, owner_uid, visibility, kind, category, fact_key, content, importance, archived, no_inject, created_at, updated_at)
    VALUES ('qq:group:200', '88801', 'public', 'episodic', '日常', 'old', '去年已经卖掉的旧车', 3, 1, 0, ?, ?)
  `).run(now, now).lastInsertRowid);
  const fPrivateLeak = Number(db.prepare(`
    INSERT INTO memory_facts(scope, owner_uid, visibility, kind, category, fact_key, content, importance, archived, no_inject, created_at, updated_at)
    VALUES ('qq:private:88801', '88801', 'dm', 'episodic', '私密', 'secret', '私聊专属秘密不能进群', 5, 0, 0, ?, ?)
  `).run(now, now).lastInsertRowid);

  db.prepare(`
    INSERT INTO member_profiles(group_id, user_id, nickname, summary, affinity, trust, intimacy, tags_json, aliases_json, jokes_json, milestones_json, emotion_imprint_json, updated_at)
    VALUES ('200', '88801', '阿凛', '猫奴群友', 32, 20, 18, '["吸猫"]', '[]', '[]', '[]', '{}', ?)
  `).run(now);

  const metrics = { suppressed: 0, delivered: 0, quoted: 0, traceDrops: 0 };
  const tracker = createRecentInjectionTracker();
  const affCfg = normalizeAffectionConfig(DEFAULT_AFFECTION_CONFIG);

  const { buildPromptInjection, listRecentRecalls } = createPromptInjectionMethods({
    db,
    isClosed: () => false,
    getAffectionConfig: () => affCfg,
    resolveOwnerQq: () => '99999',
    resolveFirstOwnerAt: () => 0,
    findIdentityLink: () => null,
    getIdentityCluster: (u) => ({ members: [{ uid: u, isWechat: false }] }),
    buildClusterWhereSql: () => ({ sql: '1=0', args: [] }),
    buildOwnerInteropPlan: (scope) => ({ scopes: [scope], crossScopeOwnerFts: '', crossOwnerArgs: [] }),
    prepareRecallStmt: (sql) => db.prepareCached(sql),
    recall: () => [],
    trackingScope: (s) => s,
    recentInjectionTracker: tracker,
    peerInjectionCooldown: new Map(),
    expandQqCompatibleScopes: (s) => [s],
    listSelfFacts: () => [],
    listPromises: () => [],
    listUpcomingSpecialDays: () => [],
    buildRoleBondPromptLines: () => [],
    profileHints: new Map(),
    metrics,
  });

  const precomputed = [fPublic, fArchived, fPrivateLeak].map((id) =>
    db.prepare('SELECT * FROM memory_facts WHERE id = ?').get(id),
  );
  const delivery = {};
  const injected = buildPromptInjection({
    scope: 'qq:group:200',
    query: '大福最近怎么样',
    speakerId: '88801',
    precomputedFacts: precomputed,
    suppressRecentRepeats: true,
    recordTrace: true,
    delivery,
    nowMs: now,
  });

  assert.match(injected, /家里养了一只橘猫叫大福/);
  assert.doesNotMatch(injected, /去年已经卖掉的旧车/);
  assert.doesNotMatch(injected, /私聊专属秘密不能进群/);
  assert.match(injected, /阿凛/);

  // 发送确认前不扣减抑制预算、不写召回轨迹
  assert.equal(metrics.delivered, 0);
  assert.equal(listRecentRecalls({ scope: 'qq:group:200' }).length, 0);

  delivery.confirmMemory(`系统提示\n${injected}\n当前对话`);
  assert.equal(metrics.delivered, 1);
  assert.equal(listRecentRecalls({ scope: 'qq:group:200' }).length, 1);

  // 确认后同一窗口内再次构建应触发防重复抑制
  const second = buildPromptInjection({
    scope: 'qq:group:200',
    query: '大福最近怎么样',
    speakerId: '88801',
    precomputedFacts: precomputed,
    suppressRecentRepeats: true,
    nowMs: now + 1000,
  });
  assert.doesNotMatch(second, /家里养了一只橘猫叫大福/);
  assert.equal(metrics.suppressed, 1);
  db.close();
});

test('incoming-preprocess & admin-legacy-and-poke: stranger guard, silent mode, admin reset and #262 poke isolation', async () => {
  assert.equal(hasOnlyTextSegments([{ type: 'text', data: { text: '你好' } }]), true);
  assert.equal(hasOnlyTextSegments([{ type: 'image', data: {} }]), false);
  assert.equal(isBuiltinAdminSlashCommand('/reset'), true);
  assert.equal(isBuiltinAdminSlashCommand('/model pro'), true);
  assert.equal(isBuiltinAdminSlashCommand('/天气'), false);

  const sent = [];
  let roleMode = 'active';
  const preprocess = createIncomingPreprocess({
    MAX_MEDIA_COUNT: 4,
    MAX_MEDIA_STORE_PER_KEY: 16,
    convKey: (kind, id, ch = 'qq') => `${ch}:${kind}:${id}`,
    sessionTransportMap: new Map(),
    qqEntityIds: { groups: new Set(), friends: new Set() },
    wechatEntityIds: { groups: new Set(), friends: new Set() },
    messageMediaStore: new Map(),
    isOwnerUser: (uid) => String(uid) === '10000',
    matchesPlatformScopedList: (list, _kind, id) => list.includes(String(id)),
    getCurrentMode: () => 'reserved2',
    modeAllowed: () => true,
    ignoredSender: () => false,
    extensionManager: null,
    reserve: () => {},
    waitForTurn: async () => {},
    getBot: () => null,
    getWechatBot: () => null,
    isSessionAllowedInCurrentMode: () => true,
    wechatHealth: {},
    getSelfDisplayName: () => '哈基米',
    getSelfUserId: () => '90000',
    resolveGroupMemberName: async () => '群友甲',
    getSocialV2State: () => ({ recentMessages: [], unread: [] }),
    resolveReplyInfo: async () => null,
    extractMediaFromSegments: () => [],
    transcribeIncomingVoiceSegments: async () => null,
    fetchOneBotAvBuffer: async () => null,
    detectAudioFormat: () => '.mp3',
    segmentsToText: null,
    isQuoteTargetSelf: async () => false,
    sanitizeDisplayName: (s) => String(s || '').trim(),
    ncmTogether: null,
    readRoleState: () => ({ role: null, mode: roleMode }),
    pending: new Map(),
    handlePendingAnswer: async () => {},
    appendActivity: () => {},
    sendToQQ: async (k, msg) => { sent.push([k, msg]); },
    log: () => {},
  });

  const cfg = { ownerQQ: '10000', allow: { private: [] } };
  // 非白名单陌生人临时会话被拦截
  const strangerRes = await preprocess('private', '20002', {
    user_id: '20002',
    sub_type: 'stranger',
    message: [{ type: 'text', data: { text: '在吗' } }],
  }, cfg);
  assert.equal(strangerRes.handled, true);

  // 非主人群内口令切换角色被拦截并给出明确提示
  const roleAttempt = await preprocess('group', '30001', {
    user_id: '20002',
    group_id: '30001',
    message: [{ type: 'text', data: { text: '切换角色 猫娘' } }],
  }, cfg);
  assert.equal(roleAttempt.handled, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /仅管理员/);

  // 静默模式下忽略普通群友，但主人消息正常放行进入下游
  roleMode = 'silent';
  const mutedMember = await preprocess('group', '30001', {
    user_id: '20002',
    group_id: '30001',
    message: [{ type: 'text', data: { text: '普通聊天' } }],
  }, cfg);
  assert.equal(mutedMember.handled, true);

  const ownerPass = await preprocess('group', '30001', {
    user_id: '10000',
    group_id: '30001',
    message: [{ type: 'text', data: { text: '/status' } }],
  }, cfg);
  assert.equal(ownerPass.handled, false);
  assert.equal(ownerPass.isOwner, true);

  // 管理员斜杠指令与 #262 拍一拍目标隔离
  const wakes = [];
  const pokes = [];
  const state = { sessions: { 'qq:group:30001': 'sess-old' }, sessionPolicies: {} };
  const v2Convs = new Map([['qq:group:30001', { bootstrapSent: true, wakeConfig: { triggers: { poke: true } } }]]);
  const { handleAdminSlashCommand, handlePokeNoticeImpl } = createAdminLegacyAndPokeHandlers({
    ROOT: process.cwd(),
    DSH_CONTROL_TIMEOUT_MS: 500,
    getState: () => state,
    getApi: () => ({ stopSessionWork: async () => {}, workspace: { archiveSession: async () => {} } }),
    getSocial: () => ({
      silentTurns: new Set(), exitingSessions: new Set(), recentMessages: new Map(),
      pendingSummaries: new Map(), states: new Map(), silentContext: new Map(),
    }),
    getSocialV2: () => ({ paused: false, conversations: v2Convs }),
    getCurrentMode: () => 'reserved2',
    getSelfUserId: () => '90000',
    bumpSessionEpoch: () => {},
    modelAppliedSessions: new Set(),
    reverse: new Map(),
    forgetDeliveryCursor: () => {},
    collectors: new Map(),
    sendToolSucceededSessions: new Set(),
    pendingSendToolCalls: new Map(),
    v2TurnStartAt: new Map(),
    turnLeaseNoted: new Set(),
    toolCallNames: new Map(),
    pending: new Map(),
    cancelPendingEntry: async () => {},
    queued: new Map(),
    queuedHintAt: new Map(),
    sessionPromises: new Map(),
    drainPromptQueue: () => {},
    messageMediaStore: new Map(),
    slangWindows: new Map(),
    slangExtractionCooldowns: new Map(),
    slangSubmitTimes: new Map(),
    cancelSocialTimers: () => {},
    clearSocialV2Timers: () => {},
    disarmPendingWakeLease: () => {},
    selfRefShownSessions: new Set(),
    pendingWakeKeys: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    wakeConfigMissCount: new Map(),
    forgetAgentToken: () => {},
    seenForwardIds: new Map(),
    saveSocialV2State: () => {},
    saveState: () => {},
    withTimeout: (p) => p,
    sendToQQ: async (k, msg) => { sent.push([k, msg]); },
    readRoleState: () => ({ role: null, mode: 'active' }),
    writeRoleState: () => {},
    resolveSessionRole: () => null,
    sanitizeRoleName: (s) => s,
    allowed: () => true,
    ignoredSender: () => false,
    convKey: (kind, id, ch = 'qq') => `${ch}:${kind}:${id}`,
    modeAllowed: () => true,
    resolveGroupMemberName: async () => '阿杰',
    isOwnerUser: (uid) => String(uid) === '10000',
    appendSocialV2Poke: (_key, info) => { pokes.push(info); return { text: `[拍一拍] ${info.sender}` }; },
    appendActivity: () => {},
    isPokeBlockedByOverride: () => false,
    getSocialV2State: (k) => v2Convs.get(k),
    scheduleWakeV2: (k, reason) => { wakes.push([k, reason]); },
    log: () => {},
  });

  // 非管理员发送 /reset 被静默拦截，会话不会被删
  assert.equal(await handleAdminSlashCommand({
    key: 'qq:group:30001', kind: 'group', id: '30001', incomingChannel: 'qq',
    plainContent: '/reset', isOwner: false, roleState: { role: null, mode: 'active' }, cfg,
  }), true);
  assert.equal(state.sessions['qq:group:30001'], 'sess-old');

  // 群友拍其他群友：记录上下文但不触发 poke 唤醒
  await handlePokeNoticeImpl({
    sub_type: 'poke', self_id: '90000', group_id: '30001', user_id: '20002', target_id: '20003',
  }, cfg);
  assert.equal(pokes.length, 1);
  assert.equal(wakes.length, 0);

  // 群友拍机器人自身：触发 poke 唤醒
  await handlePokeNoticeImpl({
    sub_type: 'poke', self_id: '90000', group_id: '30001', user_id: '20002', target_id: '90000',
  }, cfg);
  assert.equal(pokes.length, 2);
  assert.deepEqual(wakes, [['qq:group:30001', 'poke']]);

  // 管理员发送 /reset：清理会话映射
  assert.equal(await handleAdminSlashCommand({
    key: 'qq:group:30001', kind: 'group', id: '30001', incomingChannel: 'qq',
    plainContent: '/reset', isOwner: true, roleState: { role: null, mode: 'active' }, cfg,
  }), true);
  assert.equal(state.sessions['qq:group:30001'], undefined);
});
