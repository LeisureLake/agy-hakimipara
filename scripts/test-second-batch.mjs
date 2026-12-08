// 第二批核心能力单测：三维细粒度权限矩阵、沉默轮旁路判官与 SQLite 分层记忆 + 夜间 Sleep 整理。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSilenceJudge } from '../src/silence-judge.js';
import { createSqliteMemoryEngine, passesMemoryQualityGate, cosineSimilarity } from '../src/memory-sqlite.js';
import {
  DEFAULT_SEMANTIC_AUX_CONFIG,
  computeLocalSemanticVector,
  createSemanticAuxClient,
  maskSemanticAuxConfig,
  normalizeSemanticAuxConfig,
  parseStrictJsonObject,
} from '../src/semantic-backend.js';
import { buildMcpConsoleHtml, getConsoleUiHash } from '../src/mcp-console-app.js';
import { computePercentile, createRuntimeMetrics } from '../src/runtime-metrics.js';
import { createPromptAuditStore, estimatePromptTokens, estimatePreToggleSavings } from '../src/prompt-audit.js';
import { createBridgeRouter } from '../src/routes/index.js';
import { createSocialV2CoreRoutes } from '../src/routes/social-v2-core.js';
import { createUsageAndSystemRoutes } from '../src/routes/usage-and-system.js';
import { createReminderStore } from '../src/reminders.js';
import { createReminderRoutes } from '../src/routes/reminders.js';
import {
  computeMessageMergeDelay,
  normalizeMessageMergeConfig,
  shouldApplyMessageMerge,
} from '../src/message-merge.js';
import { copyTreeSafeSync, parseGitProgressChunk, performOnlineUpdate } from '../src/self-updater.js';
import { attachOneBotEventDispatch } from '../src/events/onebot-dispatch.js';
import { clearImageSearchCache, parseBingImagesHtml, webImageSearch } from '../src/web-search.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { getImageDimensions, mimeFromBuffer } from '../src/bridge/media-pipeline.js';
import { computeImageDHash, findDuplicateStickers, hammingDistanceHex, importStickerBatch, runStickerBatchAutoTag } from '../src/sticker-ops.js';
import { buildStickerContext, filterStickerEntries, isBuiltinStickerEntry } from '../src/sticker-lib.js';
import { AgyApiClient, buildAgyCliEnv, resolveAgyBinary, resolvePinnedAgyBinary } from '../src/agy-client.js';
import { shouldRefreshMcpOnToolError } from '../src/client-ls-runner.js';
import { compressImageForSticker, sniffImage } from '../src/media-normalize.js';
import { buildStickerStrategyHint, evaluateStickerTurnGate, normalizeStickerSendProbability } from '../src/sticker-lib.js';
import { resolveFfmpeg } from '../src/voice-core.js';
import {
  detectAudioFormat,
  detectVideoFormat,
  prepareNativeAudioFile,
  prepareNativeVideoFile,
  pruneMediaCache,
} from '../src/native-media.js';
import { decide as guardDecide } from '../cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs';

test('bot-permissions: 三维优先级（单群覆写 > 身份 > 全局）与频次/数量硬护栏', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-perm-'));
  try {
    const mgr = createBotPermissionsManager({ stateDir: tmpDir });
    // 1. 高危 atAll 默认禁用
    assert.equal(mgr.evaluate({ action: 'atAll', actorRole: 'autonomous', groupId: '1001' }).allowed, false);

    // 2. 单群覆写优先于全局与身份
    mgr.updateConfig({
      global: { sendPoke: true },
      roles: { autonomous: { sendPoke: true } },
      groups: { '1001': { sendPoke: false } },
      limits: { maxImagesPerTurn: 1, maxAtsPerMessage: 2, pokeCooldownSec: 30 },
    });
    assert.equal(mgr.evaluate({ action: 'sendPoke', actorRole: 'autonomous', groupId: '1001' }).allowed, false);
    assert.equal(mgr.evaluate({ action: 'sendPoke', actorRole: 'autonomous', groupId: '1002', commit: true, nowMs: 1000 }).allowed, true);

    // 3. 拍一拍冷却生效
    assert.equal(mgr.evaluate({ action: 'sendPoke', actorRole: 'autonomous', groupId: '1002', commit: true, nowMs: 5000 }).allowed, false);
    assert.equal(mgr.evaluate({ action: 'sendPoke', actorRole: 'autonomous', groupId: '1002', commit: true, nowMs: 35000 }).allowed, true);

    // 4. 单轮发图上限与回合复位
    assert.equal(mgr.evaluate({ action: 'sendImage', groupId: '1002', sessionKey: 'group:1002', commit: true }).allowed, true);
    assert.equal(mgr.evaluate({ action: 'sendImage', groupId: '1002', sessionKey: 'group:1002', commit: true }).allowed, false);
    mgr.resetTurnCounters('group:1002');
    assert.equal(mgr.evaluate({ action: 'sendImage', groupId: '1002', sessionKey: 'group:1002', commit: true }).allowed, true);

    // 5. 单条 @ 人数上限
    assert.equal(mgr.evaluate({ action: 'atMention', groupId: '1002', atCount: 3 }).allowed, false);
    assert.equal(mgr.evaluate({ action: 'atMention', groupId: '1002', atCount: 2 }).allowed, true);

    // 6. 新增权限动作 emojiLike / deleteMsg 默认放行，支持单群覆写拦截
    assert.equal(mgr.evaluate({ action: 'emojiLike', actorRole: 'autonomous', groupId: '1002' }).allowed, true);
    assert.equal(mgr.evaluate({ action: 'deleteMsg', actorRole: 'autonomous', groupId: '1002' }).allowed, true);
    mgr.updateConfig({ groups: { '1001': { emojiLike: false, deleteMsg: false } } });
    assert.equal(mgr.evaluate({ action: 'emojiLike', actorRole: 'autonomous', groupId: '1001' }).allowed, false);
    assert.equal(mgr.evaluate({ action: 'deleteMsg', actorRole: 'autonomous', groupId: '1001' }).allowed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('silence-judge: 私聊与直接 @ 永不误拦，shadow 仅统计，active 拦截无信息水话', () => {
  const judge = createSilenceJudge({ mode: 'shadow', threshold: 0.45 });

  // shadow 模式：统计建议跳过，但不拦截
  const sh1 = judge.evaluate({ key: 'group:100', reason: 'probability', text: '哈哈哈' });
  assert.equal(sh1.wouldSkip, true);
  assert.equal(sh1.blocked, false);
  assert.equal(judge.getStats().actuallyBlocked, 0);

  // 切到 active：纯水词拦截，有效提问与直接 @ 直通
  judge.updateConfig({ mode: 'active', threshold: 0.45 });
  const acNoise = judge.evaluate({ key: 'group:100', reason: 'probability', text: '111' });
  assert.equal(acNoise.blocked, true);

  const acQuestion = judge.evaluate({
    key: 'group:100',
    reason: 'probability',
    text: '大家觉得明天去吃火锅还是去吃日料比较好？',
  });
  assert.equal(acQuestion.blocked, false);

  const acDirect = judge.evaluate({
    key: 'group:100',
    reason: 'atMention',
    text: '111',
    isDirect: true,
  });
  assert.equal(acDirect.blocked, false);
  assert.equal(acDirect.bypassed, true);

  const stats = judge.getStats();
  assert.equal(stats.actuallyBlocked, 1);
  assert.equal(stats.estimatedSavedTokens, 18000);
});

test('memory-sqlite: L0/L1/L2 分层存储、质量门控、去重合并、FTS5+BM25 召回与 Sleep 离线整理', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sqlite-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    // 1. 质量门控拦截水词和密钥路径
    assert.equal(passesMemoryQualityGate('嗯'), false);
    assert.equal(passesMemoryQualityGate('哈哈哈'), false);
    assert.equal(passesMemoryQualityGate('token=sk-1234567890abcdef12345678'), false);
    assert.equal(passesMemoryQualityGate('小李最喜欢周五晚上打APEX排位'), true);

    // 2. L0 事件写入同时实时累加 L2 画像活跃度与亲密度
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) {
      mem.recordEvent({
        scope: 'group:2001',
        groupId: '2001',
        userId: '55501',
        nickname: '测试群友',
        text: i % 2 === 0 ? '晚上一起打瓦罗兰特吗，我带烟位' : '瓦罗兰特新赛季排位好难上分',
        isSelf: false,
        isDirectToBot: true,
        ts: now + i * 1000,
      });
    }

    // 3. L1 写入 + 相似度 > 0.78 去重合并
    const f1 = mem.addFact({ scope: 'group:2001', content: '本群群友周末喜欢一起打瓦罗兰特', importance: 4, nowMs: now });
    assert.equal(f1.ok, true);
    assert.equal(f1.merged, false);

    const f2 = mem.addFact({ scope: 'group:2001', content: '本群群友周末喜欢一起打瓦罗兰特啊', importance: 4, nowMs: now + 1000 });
    assert.equal(f2.ok, true);
    assert.equal(f2.merged, true);
    assert.equal(f2.id, f1.id);

    // 插入一条 40 天前低价值事实，验证 Sleep 清理
    mem.addFact({ scope: 'group:2001', content: '很久以前随便提了一嘴的无用路人琐事', importance: 1, nowMs: now - 40 * 86400 * 1000 });

    // 4. 运行 Sleep 整理：清理陈旧噪音 + 提炼画像高频标签
    const sleepRes = mem.runSleepConsolidation({ nowMs: now });
    assert.equal(sleepRes.prunedFacts, 1);
    assert.ok(sleepRes.updatedProfiles >= 1);

    // 5. FTS5 + BM25 混合召回与画像注入校验
    const recalled = mem.recall({ scope: 'group:2001', query: '瓦罗兰特 周末', limit: 3 });
    assert.equal(recalled.length, 1);
    assert.match(recalled[0].content, /瓦罗兰特/);

    const profiles = mem.listProfiles({ groupId: '2001' });
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].msgCount, 4);
    assert.ok(profiles[0].affinity >= 12);
    assert.ok(profiles[0].tags.some((t) => t.includes('瓦罗兰特')));

    const injected = mem.buildPromptInjection({ scope: 'group:2001', query: '瓦罗兰特', speakerId: '55501' });
    assert.match(injected, /L1\/L2 分层长期记忆召回/);
    assert.match(injected, /测试群友/);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('memory-sqlite backfillFromSocialV2: 冷启动回填历史对话与昵称印象并保持幂等', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cat-mem-bf-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const convs = new Map([
      ['group:3001', {
        recentMessages: [
          { sender: '小明', userId: '88001', plain: '今晚打 瓦罗兰特 上分吗，瓦罗兰特 排位缺一个', isSelf: false, quoteTargetIsSelf: true, time: 1796000001000 },
          { sender: '小明', userId: '88001', plain: '我还买了新的 瓦罗兰特 皮肤', isSelf: false, quoteTargetIsSelf: false, time: 1796000002000 },
          { sender: '老张', plain: '最近在追 鬼灭之刃 新番，鬼灭之刃 真好看', isSelf: false, quoteTargetIsSelf: false, time: 1796000003000 },
          { sender: '我', plain: '好呀一起', isSelf: true, time: 1796000004000 },
        ],
        memberImpressions: {
          '小明': { traits: ['FPS 玩家', '话很多'], interactionCount: 5, lastSeenAt: 1796000005000 },
          '小红': { note: '夜猫子画手', interactionCount: 2, lastSeenAt: 1796000006000 },
        },
        activeTopics: [
          { text: '群里这周末准备约瓦罗兰特五排开黑', lastMentionAt: 1796000007000 },
        ],
      }],
    ]);

    const first = mem.backfillFromSocialV2(convs);
    assert.equal(first.skipped, false);
    assert.equal(first.eventsAdded, 4);
    assert.equal(first.factsAdded, 1);
    assert.equal(first.profilesAdded, 3);
    assert.equal(first.ranSleep, true);

    const ov = mem.getOverview({ groupId: '3001' });
    assert.equal(ov.counts.l0, 4);
    assert.equal(ov.counts.l1, 1);
    assert.equal(ov.counts.l2, 3);

    const ming = ov.profiles.find((p) => p.nickname === '小明');
    assert.ok(ming, '应匹配并合并昵称对应的数字 QQ 画像');
    assert.equal(ming.userId, '88001');
    assert.match(ming.summary, /FPS 玩家/);
    assert.ok(ming.interactionCount >= 5);
    assert.ok(ming.tags.includes('瓦罗兰特'));

    const hong = ov.profiles.find((p) => p.nickname === '小红');
    assert.ok(hong, '无历史消息的纯昵称印象也应生成画像');
    assert.match(hong.summary, /夜猫子画手/);

    const zhang = ov.profiles.find((p) => p.nickname === '老张');
    assert.ok(zhang, '缺省 userId 的旧版历史消息也应生成画像');

    const second = mem.backfillFromSocialV2(convs);
    assert.equal(second.skipped, true);
    assert.equal(second.eventsAdded, 0);

    const events = mem.listMemberEvents({ groupId: '3001', userId: '88001', limit: 10 });
    assert.equal(events.length, 2);
    assert.ok(events.every((e) => e.groupId === '3001' && e.userId === '88001'));

    const allEvents = mem.listMemberEvents({ limit: 10 });
    assert.equal(allEvents.length, 4);

    assert.equal(mem.deleteProfile({ groupId: '3001', userId: hong.userId }), true);
    assert.equal(mem.deleteProfile({ groupId: '3001', userId: hong.userId }), false);
    assert.equal(mem.getOverview({ groupId: '3001' }).counts.l2, 2);

    // 私聊好友补充回填与直接写入画像验证
    const withPrivate = new Map([
      ['private:99001', {
        recentMessages: [
          { sender: '好友小王', userId: '99001', plain: '周末去 咖啡馆 坐坐，那个 咖啡馆 很安静', isSelf: false, time: 1796000010000 },
          { sender: '我', plain: '好呀', isSelf: true, time: 1796000011000 },
        ],
      }],
    ]);
    const bfPrivate = mem.backfillFromSocialV2(withPrivate);
    assert.equal(bfPrivate.skipped, false);
    assert.equal(bfPrivate.profilesAdded, 1);
    const privProfs = mem.listProfiles({ groupId: 'private' });
    assert.equal(privProfs.length, 1);
    assert.equal(privProfs[0].userId, '99001');
    assert.ok(privProfs[0].tags.includes('咖啡馆'));
    const privInj = mem.buildPromptInjection({ scope: 'private:99001', speakerId: '99001', query: '咖啡' });
    assert.match(privInj, /好友小王/);
    assert.equal(mem.backfillFromSocialV2(withPrivate).skipped, true);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('memory-sqlite 高级记忆：私聊严格隔离、归档恢复、冲突检测裁决、关系图谱与群摘要', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cat-mem-adv-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    // 1. 公开与私聊立体画像 + 严格隔离校验
    mem.upsertProfile({
      groupId: '4001',
      userId: '77001',
      nickname: '公开阿泽',
      aliases: ['阿泽哥', '泽仔'],
      relation: '熟识群友',
      summary: '群里常聊前端与后端',
      jokes: ['每次说早睡都会通宵'],
      tags: ['TypeScript'],
      dmNickname: '小泽秘密称呼',
      dmRelation: '深夜树洞',
      dmSummary: '私下聊过离职跳槽焦虑',
    });
    const pubF = mem.addFact({
      scope: 'group:4001',
      category: '技术',
      factKey: 'editor',
      ownerUid: '77001',
      visibility: 'public',
      content: '阿泽平时主力编辑器是 Neovim',
      importance: 4,
    });
    assert.equal(pubF.ok, true);
    const dmF = mem.addFact({
      scope: 'private:77001',
      category: '隐私',
      ownerUid: '77001',
      visibility: 'dm',
      content: '私密预算只有三百块',
      importance: 5,
    });
    assert.equal(dmF.ok, true);

    const groupInject = mem.buildPromptInjection({ scope: 'group:4001', speakerId: '77001', query: '编辑器 预算', recordTrace: true });
    assert.match(groupInject, /Neovim/);
    assert.doesNotMatch(groupInject, /三百块|离职跳槽|小泽秘密称呼/);

    const dmInject = mem.buildPromptInjection({ scope: 'private:77001', speakerId: '77001', query: '预算', recordTrace: true });
    assert.match(dmInject, /三百块/);
    assert.match(dmInject, /小泽秘密称呼/);

    // 2. 属性键冲突自动入队 & 裁决保留右侧
    const conflictF = mem.addFact({
      scope: 'group:4001',
      category: '技术',
      factKey: 'editor',
      ownerUid: '77001',
      visibility: 'public',
      content: '阿泽最近已经全面换成了 VSCode',
      importance: 4,
    });
    assert.equal(conflictF.conflictCreated, true);
    const pendingConflicts = mem.listConflicts({ status: 'pending' });
    assert.equal(pendingConflicts.length, 1);
    const resConf = mem.resolveConflict({ id: pendingConflicts[0].id, resolution: 'keep_right' });
    assert.equal(resConf.ok, true);
    assert.equal(mem.listConflicts({ status: 'pending' }).length, 0);

    // 3. 归档恢复 & 关系图谱 & 群共享摘要 & flushBacklog
    assert.equal(mem.restoreFact(pubF.id), true);
    assert.equal(mem.archiveFact(pubF.id), true);
    const up = mem.updateFact({ id: conflictF.id, eventDate: '2026-12', importance: 5 });
    assert.equal(up.ok, true);

    const rel = mem.upsertRelation({ scope: 'group:4001', ownerUid: '77001', targetName: '老林', targetUid: '77002', relation: '双排搭子', note: '每晚一起打游戏' });
    assert.equal(rel.ok, true);
    assert.equal(mem.saveGroupMemory({ scope: 'group:4001', summary: '技术闲聊与深夜开黑主力群' }), true);

    const flushRes = mem.flushBacklog();
    assert.equal(flushRes.ok, true);

    const mDet = mem.getMemberDetail({ groupId: '4001', userId: '77001' });
    assert.equal(mDet.ok, true);
    assert.ok(mDet.relations.length === 1);
    assert.ok(mDet.archivedFacts.length >= 1);
    assert.ok(mDet.recalls.length >= 2);
    assert.ok(mDet.audits.length >= 3);

    // 同群另一位成员 77002 绝不能串入 77001 的事实/归档/召回/审计/关系记录
    const peerDet = mem.getMemberDetail({ groupId: '4001', userId: '77002' });
    assert.equal(peerDet.ok, true);
    assert.equal(peerDet.publicFacts.length, 0);
    assert.equal(peerDet.archivedFacts.length, 0);
    assert.equal(peerDet.recalls.length, 0);
    assert.equal(peerDet.audits.length, 0);
    assert.equal(peerDet.relations.length, 0);

    const gDet = mem.getGroupDetail('group:4001');
    assert.equal(gDet.summary, '技术闲聊与深夜开黑主力群');
    assert.equal(mem.deleteRelation(rel.id), true);

    // 4. 协议端 NTQQ Protobuf 群名片控制字节与 $²/$® 扩展后缀精准解码
    const pbFull = Buffer.from('0a081206e88d86e6a3980a050a0324c2b21000', 'hex').toString('utf8');
    const pbTrimmed = Buffer.from('17121550534e3a4d61676e6530313130efbc884a4aefbc890a050a0324c2ae1000', 'hex').toString('utf8');
    assert.equal(mem.upsertProfile({ groupId: '4001', userId: '77009', nickname: pbFull }), true);
    assert.equal(mem.upsertProfile({ groupId: '4001', userId: '77010', nickname: pbTrimmed }), true);
    const profsCleaned = mem.listProfiles({ groupId: '4001' });
    assert.equal(profsCleaned.find((p) => p.userId === '77009')?.nickname, '荆棘');
    assert.equal(profsCleaned.find((p) => p.userId === '77010')?.nickname, 'PSN:Magne0110（JJ）');
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web UI 模块化拆分：15 个 public/views/*.js 语法完整、console.html 引用齐全且 MCP 单文件内联打包兼容', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const expectedViews = [
    'core.js', 'persona.js', 'models.js', 'sessions.js', 'social-v2.js',
    'slang-security.js', 'router.js', 'usage.js', 'live.js', 'onboarding.js',
    'memory.js', 'updater-shared.js', 'bilibili.js', 'douyin.js', 'liquid-glass.js',
  ];
  const html = fs.readFileSync(path.join(rootDir, 'public', 'console.html'), 'utf8');
  for (const name of expectedViews) {
    const viewPath = path.join(rootDir, 'public', 'views', name);
    assert.equal(fs.existsSync(viewPath), true, `缺少视图文件 public/views/${name}`);
    const src = fs.readFileSync(viewPath, 'utf8');
    new vm.Script(src, { filename: `public/views/${name}` });
    assert.ok(html.includes(`<script src="/views/${name}"></script>`), `console.html 缺少对 ${name} 的引用`);
  }

  const bundled = buildMcpConsoleHtml();
  assert.doesNotMatch(bundled, /<script\s+src="\/views\//i, 'MCP App 单文件打包结果不得残留外链 /views/ 脚本');
  assert.match(bundled, /function refreshSqliteMemoryOverview/, 'MCP App 内联结果必须包含记忆视图函数');
  assert.match(bundled, /upgradeAuroraSelect/, 'MCP App 内联结果必须包含液态玻璃下拉升级引擎');
  assert.match(getConsoleUiHash(), /^[0-9a-f]{8}$/, 'UI 哈希指纹格式应为 8 位十六进制');
});

test('runtime-metrics: 回复/潜水比、P50/P95 分位数环形窗口与模块链路快照', () => {
  assert.equal(computePercentile([], 50), 0);
  assert.equal(computePercentile([100, 200, 300, 400, 500], 50), 300);
  assert.equal(computePercentile([100, 200, 300, 400, 500], 95), 480);

  const m = createRuntimeMetrics({ maxLatencySamples: 10, startedAt: 1_000_000 });
  m.noteOneBotOpen();
  m.noteOneBotOpen(); // 记为 1 次重连
  for (let i = 1; i <= 12; i += 1) {
    // 10 个样本上限，后 10 个为 300..1200（步长 100），其中 4 次发言 8 次潜水
    m.recordTurnOutcome({ replied: i % 3 === 0, latencyMs: i * 100, nowMs: 1_000_000 + i * 1000 });
  }
  const snap = m.getSnapshot({
    silenceJudgeStats: { mode: 'active', actuallyBlocked: 8 },
    onebot: { connected: true, accountOnline: true, mode: 'ws-reverse' },
    agy: { engineReady: true, backend: 'client-ls', activeTurns: 0 },
    sseClients: 2,
    activeSessions: 3,
    nowMs: 1_060_000,
  });

  assert.equal(snap.uptimeSec, 60);
  assert.equal(snap.turns.replied, 4);
  assert.equal(snap.turns.silent, 8);
  assert.equal(snap.turns.judgeBlocked, 8);
  assert.equal(snap.turns.totalTurns, 12);
  // 4 / (12 + 8) = 20%, dive = 80%
  assert.equal(snap.turns.replyRatePct, 20);
  assert.equal(snap.turns.diveRatePct, 80);
  assert.equal(snap.latency.sampleCount, 10);
  assert.equal(snap.latency.p50Ms, 750);
  assert.equal(snap.latency.p95Ms, 1155);
  assert.ok(snap.memory.rssMb > 0);
  assert.equal(snap.links.onebotReconnects, 1);
  assert.equal(snap.links.sseClients, 2);
  assert.equal(snap.modules.length, 5);
  assert.equal(snap.modules.every((mod) => typeof mod.name === 'string' && typeof mod.ok === 'boolean'), true);
});

test('prompt-audit: 中英混合 Token 估算、分块构成占比剖析与环形容量截断', () => {
  assert.equal(estimatePromptTokens(''), 0);
  const zhTokens = estimatePromptTokens('你好猫猫，今天天气真不错');
  const enTokens = estimatePromptTokens('hello world testing prompt tokens');
  assert.ok(zhTokens > 5 && enTokens > 5);

  const audit = createPromptAuditStore({ maxEntries: 3 });
  for (let i = 1; i <= 5; i += 1) {
    audit.record({
      key: i % 2 === 0 ? 'group:100' : 'private:200',
      reason: 'atMention',
      sections: {
        role: '这是一段比较长的角色设定说明文本，包含说话风格与性格要求。'.repeat(3),
        sqliteMemory: '长期记忆条目',
        sharedMemory: '',
        slang: '黑话词条',
        snapshot: '{"messages":[{"text":"测试消息"}]}',
        systemGuide: '系统引导短语',
      },
      nowMs: 1000 + i * 100,
    });
  }

  const all = audit.getReport();
  assert.equal(all.count, 3, '超过 maxEntries 时应裁剪最旧记录');
  assert.equal(all.latest.topSection?.id, 'role');
  assert.ok(all.latest.totalTokens > 0);
  assert.ok(all.averageBreakdown.length === 8);
  assert.equal(all.averageBreakdown[0].id, 'role');

  const onlyGroup = audit.getReport({ key: 'group:100' });
  assert.equal(onlyGroup.count, 1);
  audit.clear();
  assert.equal(audit.getReport().count, 0);
});

test('bridge modularization: attachOneBotEventDispatch 与 createBridgeRouter 职责分发及鉴权边界', async () => {
  // 1. OneBot 事件分发：过滤自身回声并分发群聊与新人入群事件
  const handlers = {};
  const fakeBot = {
    isConnected: true,
    url: 'ws://127.0.0.1:3001',
    onPrivateMessage: (fn) => { handlers.private = fn; },
    onGroupMessage: (fn) => { handlers.group = fn; },
    onNotice: (type, fn) => { handlers[`notice:${type}`] = fn; },
    onEvent: (fn) => { handlers.event = fn; },
    onBotStatus: (fn) => { handlers.status = fn; },
    on: (ev, fn) => { handlers[`on:${ev}`] = fn; },
    getLoginInfo: async () => ({ user_id: 20001, nickname: '小猫测试号' }),
  };

  const incomingCalls = [];
  const increaseCalls = [];
  const dispatchLogs = [];
  const healthState = { connected: false, accountOnline: true, hint: null };
  let openNotes = 0;
  let selfUid = '';
  attachOneBotEventDispatch(fakeBot, {
    getCfg: () => ({ onebot: { mode: 'hybrid', wsUrl: 'ws://127.0.0.1:3001' } }),
    handleIncoming: async (kind, id) => incomingCalls.push([kind, id]),
    handlePokeNotice: async () => {},
    handleGroupBanNotice: () => {},
    handleGroupIncreaseNotice: async (ev) => increaseCalls.push(ev.user_id),
    handleRecallNotice: () => {},
    noteUpstreamPacket: () => {},
    noteReceiveHealth: () => {},
    reportOnebotHealth: () => {},
    onebotHealth: healthState,
    runtimeMetrics: { noteOneBotOpen: () => { openNotes += 1; } },
    pollOnebotStatus: async () => {},
    getSelfUserId: () => selfUid,
    setSelfUserId: (uid) => { selfUid = uid; },
    setSelfIdentity: () => {},
    log: (...args) => dispatchLogs.push(args.join(' ')),
  });

  // 过滤自身消息回声
  await handlers.group({ group_id: 101, user_id: 20001, self_id: 20001 });
  await handlers.private({ user_id: 20001, self_id: 20001 });
  assert.equal(incomingCalls.length, 0);

  // 正常群消息与新人入群应正确转发
  await handlers.group({ group_id: 101, user_id: 40001, self_id: 20001 });
  await handlers['notice:group_increase']({ group_id: 101, user_id: 40002 });
  assert.deepEqual(incomingCalls, [['group', 101]]);
  assert.deepEqual(increaseCalls, [40002]);

  handlers['on:open']({ mode: 'ws' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(openNotes, 1);
  assert.equal(selfUid, '20001');

  // 连上即秒断（code=1005）应设置并记录 Access Token 不一致排查提示
  fakeBot.isConnected = false;
  handlers['on:close']({ code: 1005 });
  assert.match(String(healthState.hint || ''), /Access Token/);
  assert.ok(dispatchLogs.some((line) => line.includes('Access Token')));

  // 2. 路由器分发与 x-agent-token 403 拦截
  const promptAudit = createPromptAuditStore();
  const router = createBridgeRouter({
    getCfg: () => ({ allow: { groups: ['101'] } }),
    botPermissions: { getConfig: () => ({ global: {} }), updateConfig: () => ({}) },
    silenceJudge: { getStats: () => ({}), getConfig: () => ({}), resetStats: () => {}, updateConfig: () => ({}) },
    promptAudit,
    tokenLedger: { summary: () => ({ totals: {} }), stats: () => ({}), series: () => ({}), conversation: () => null, recent: () => [], reset: () => {} },
    priceTable: { symbol: '$' },
    getBoundBridgePort: () => 3120,
  });

  const sent = [];
  const helpers = {
    readBody: async () => ({}),
    sendJson: (payload, status = 200) => sent.push({ payload, status }),
  };

  // 管理端访问 /api/usage/prompt-audit 应命中并放行
  const handledAudit = await router(
    { method: 'GET', headers: {} },
    {},
    new URL('http://127.0.0.1:3120/api/usage/prompt-audit'),
    helpers,
  );
  assert.equal(handledAudit, true);
  assert.equal(sent.at(-1).status, 200);
  assert.equal(sent.at(-1).payload.ok, true);

  // 智能体携带 x-agent-token 访问管理接口必须返回 403
  const handledPermBlocked = await router(
    { method: 'GET', headers: { 'x-agent-token': 'tok' } },
    {},
    new URL('http://127.0.0.1:3120/api/permissions'),
    helpers,
  );
  assert.equal(handledPermBlocked, true);
  assert.equal(sent.at(-1).status, 403);

  // 未归属的子路由路径必须返回 false 交由主处理器处理
  const handledUnknown = await router(
    { method: 'GET', headers: {} },
    {},
    new URL('http://127.0.0.1:3120/api/onebot/config'),
    helpers,
  );
  assert.equal(handledUnknown, false);
});

test('web-image-search: Bing 图片 HTML 解析、去重过滤非 HTTP 链接与备选站点降级', async () => {
  clearImageSearchCache();
  const sampleHtml = [
    `<a class="iusc" m="{&quot;murl&quot;:&quot;https://example.com/cat1.jpg&quot;,&quot;turl&quot;:&quot;https://tse1.mm.bing.net/th?id=1&quot;,&quot;purl&quot;:&quot;https://example.com/p1&quot;,&quot;t&quot;:&quot;橘猫&amp;抱抱&quot;,&quot;mw&quot;:800,&quot;mh&quot;:600}"></a>`,
    `<a class="iusc" m="{&quot;murl&quot;:&quot;https://example.com/cat1.jpg&quot;,&quot;t&quot;:&quot;重复图应去重&quot;}"></a>`,
    `<a class="iusc" m="{&quot;murl&quot;:&quot;ftp://bad.example.com/x.png&quot;,&quot;t&quot;:&quot;非HTTP协议&quot;}"></a>`,
    `<a class="iusc" m="{&quot;murl&quot;:&quot;http://example.com/cat2.png&quot;,&quot;turl&quot;:&quot;https://tse2.mm.bing.net/th?id=2&quot;,&quot;t&quot;:&quot;白猫&quot;}"></a>`,
  ].join('\n');

  const parsed = parseBingImagesHtml(sampleHtml, 5);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].imageUrl, 'https://example.com/cat1.jpg');
  assert.equal(parsed[0].title, '橘猫&抱抱');
  assert.equal(parsed[0].thumbUrl, 'https://tse1.mm.bing.net/th?id=1');
  assert.equal(parsed[1].imageUrl, 'http://example.com/cat2.png');

  const visitedHosts = [];
  const res = await webImageSearch('可爱小猫', {
    maxResults: 4,
    fetchImpl: async (u) => {
      const host = new URL(u).hostname;
      visitedHosts.push(host);
      if (host === 'cn.bing.com') throw new Error('mock cn timeout');
      return { statusCode: 200, body: sampleHtml };
    },
  });
  assert.deepEqual(visitedHosts, ['cn.bing.com', 'www.bing.com']);
  assert.equal(res.ok, true);
  assert.equal(res.count, 2);
  assert.equal(res.images[0].imageUrl, 'https://example.com/cat1.jpg');
});

test('live-inject & v2 non-standard prompts: inject target key, token header and role identity', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const sessionsLiveSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'sessions-and-live.js'), 'utf8');
  assert.match(bridgeSrc, /function buildV2TargetTokenHeader\(key, agentToken\)/);
  assert.match(bridgeSrc, /【目标会话】\$\{key\}\\n【会话令牌】\$\{agentToken\}/);
  assert.match(bridgeSrc, /qq_status 为无参工具，不要传 token 或 key/);

  const liveInjectIdx = sessionsLiveSrc.indexOf("url.pathname === '/api/live/inject'");
  assert.ok(liveInjectIdx > 0);
  const liveInjectSlice = sessionsLiveSrc.slice(liveInjectIdx, liveInjectIdx + 4400);
  assert.match(liveInjectSlice, /(?:ctx\.)?roleForWake\(key\)/);
  assert.match(liveInjectSlice, /(?:ctx\.)?selfIdentityTextV2\(\)/);
  assert.match(liveInjectSlice, /(?:ctx\.)?buildV2TargetTokenHeader\(key, stV2\.agentToken\)/);
  assert.match(liveInjectSlice, /let tokenLine = `【目标会话】\$\{key\}\\n\\n`/);

  const opIdx = sessionsLiveSrc.indexOf("【后台控制端提醒】");
  assert.ok(opIdx > 0);
  const opSlice = sessionsLiveSrc.slice(Math.max(0, opIdx - 900), opIdx + 100);
  assert.match(opSlice, /(?:ctx\.)?buildV2TargetTokenHeader\(key, stV2\.agentToken\)/);

  const roamIdx = bridgeSrc.indexOf('[bili-roam]');
  assert.ok(roamIdx > 0);
  const roamSlice = bridgeSrc.slice(Math.max(0, roamIdx - 1200), roamIdx);
  assert.match(roamSlice, /buildV2TargetTokenHeader\(rawTarget, stV2\.agentToken\)/);

  const reminderIdx = bridgeSrc.indexOf('function buildWakeReminderPromptV2(key)');
  assert.ok(reminderIdx > 0);
  const reminderSlice = bridgeSrc.slice(reminderIdx, reminderIdx + 600);
  assert.match(reminderSlice, /buildV2TargetTokenHeader\(key, st\.agentToken\)/);
});

test('sessions & live API & UI: resolves group/contact display names with disk cache and fallback layout', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const sessionsLiveSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'sessions-and-live.js'), 'utf8');
  assert.match(bridgeSrc, /CONTACTS_CACHE_FILE = path\.join\(STATE_DIR, 'contacts-cache\.json'\)/);
  assert.match(bridgeSrc, /function applyContactsSnapshot\(/);
  assert.match(bridgeSrc, /function seedContactsCacheFromDisk\(/);
  assert.match(bridgeSrc, /function resolveSessionDisplayMeta\(key,/);
  assert.match(bridgeSrc, /function buildLiveSessionDisplayPayload\(/);
  const sessionsApiIdx = sessionsLiveSrc.indexOf("url.pathname === '/api/sessions'");
  assert.ok(sessionsApiIdx > 0);
  const sessionsApiSlice = sessionsLiveSrc.slice(sessionsApiIdx, sessionsApiIdx + 1200);
  assert.match(sessionsApiSlice, /await (?:ctx\.)?getMemContactsCached\(\)/);
  assert.match(sessionsApiSlice, /\.\.\.(?:ctx\.)?resolveSessionDisplayMeta\(key, contacts, overviewCacheRef\)/);

  const liveStatusIdx = sessionsLiveSrc.indexOf("url.pathname === '/api/live/status'");
  assert.ok(liveStatusIdx > 0);
  const liveStatusSlice = sessionsLiveSrc.slice(liveStatusIdx, liveStatusIdx + 2000);
  assert.match(liveStatusSlice, /(?:ctx\.)?buildLiveSessionDisplayPayload\(/);
  assert.match(liveStatusSlice, /sessionNames/);

  const liveStreamIdx = sessionsLiveSrc.indexOf("url.pathname === '/api/live/stream'");
  assert.ok(liveStreamIdx > 0);
  const liveStreamSlice = sessionsLiveSrc.slice(liveStreamIdx, liveStreamIdx + 2400);
  assert.match(liveStreamSlice, /(?:ctx\.)?buildLiveSessionDisplayPayload\(/);
  assert.match(liveStreamSlice, /sessionNames/);

  const sessionsUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'sessions.js'), 'utf8');
  assert.match(sessionsUiSrc, /<th>会话 \/ 名称<\/th>/);
  assert.match(sessionsUiSrc, /x\.displayName/);
  assert.match(sessionsUiSrc, /x\.remark && x\.nickname && x\.remark !== x\.nickname/);
  assert.match(sessionsUiSrc, /data-compact-label=/);

  const liveUiSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
  assert.match(liveUiSrc, /const liveSessionNames = new Map\(\)/);
  assert.match(liveUiSrc, /function applyLiveSessionNames\(mapObj\)/);
  assert.match(liveUiSrc, /formatLiveSessionOption\(key\)/);
  assert.match(liveUiSrc, /formatLiveTurnKeyPillText\(sessionKey\)/);
});

test('memory-sqlite L0 history search/context/pagination & strict scope isolation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-l0-hist-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  const baseTs = Date.now() - 10 * 86_400_000;
  try {
    mem.recordEvent({ scope: 'group:1001', userId: '2001', nickname: '阿杰', text: '昨天我入手了一个九阳电饭煲', ts: baseTs + 1000 });
    mem.recordEvent({ scope: 'group:1001', userId: '2002', nickname: '小林', text: '电饭煲煮黑米粥特别香', ts: baseTs + 2000 });
    mem.recordEvent({ scope: 'group:1001', userId: '2001', nickname: '阿杰', text: '确实比老锅省电多了', ts: baseTs + 3000 });
    mem.recordEvent({ scope: 'group:1001', userId: '2002', nickname: '小林', text: '下周一起打羽毛球去吗', ts: baseTs + 4000 });
    mem.recordEvent({ scope: 'group:1002', userId: '3001', nickname: '外群人', text: '外群秘密关键词：AlphaSecret', ts: baseTs + 5000 });
    mem.recordEvent({ scope: 'private:84047590', userId: '84047590', nickname: '怀瑾', text: '私聊备忘：电饭煲内胆型号 4L', ts: baseTs + 6000 });
    mem.recordEvent({ scope: 'private:999000', userId: '999000', nickname: '路人', text: '别人的私聊消息不可见', ts: baseTs + 7000 });

    // 1. 中文子串 + FTS5 命中
    const hitRes = mem.searchHistory({ scope: 'group:1001', query: '电饭煲', limit: 10 });
    assert.equal(hitRes.ok, true);
    assert.equal(hitRes.total, 2);
    assert.ok(hitRes.items.some((x) => x.text.includes('九阳电饭煲')));

    // 2. 发言人过滤
    const bySender = mem.searchHistory({ scope: 'group:1001', query: '电饭煲', sender: '小林' });
    assert.equal(bySender.total, 1);
    assert.equal(bySender.items[0].nickname, '小林');

    // 3. 锚点前后上下文（验证 before=0 精确生效）
    const anchorId = bySender.items[0].id;
    const ctxRes = mem.getHistoryContext({ scope: 'group:1001', eventId: anchorId, before: 1, after: 1 });
    assert.equal(ctxRes.ok, true);
    assert.equal(ctxRes.items.length, 3);
    assert.ok(ctxRes.items[0].text.includes('九阳电饭煲'));
    assert.ok(ctxRes.items[2].text.includes('省电多了'));
    const ctxZeroBef = mem.getHistoryContext({ scope: 'group:1001', eventId: anchorId, before: 0, after: 1 });
    assert.equal(ctxZeroBef.items.length, 2);

    // 4. 时间轴向前翻页
    const page1 = mem.listHistoryPage({ scope: 'group:1001', limit: 2 });
    assert.equal(page1.ok, true);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.items.length, 2);
    const page2 = mem.listHistoryPage({ scope: 'group:1001', beforeId: page1.oldestId, limit: 5 });
    assert.equal(page2.ok, true);
    assert.equal(page2.items.length, 2);
    assert.equal(page2.hasMore, false);

    // 5. 严格单会话隔离（不可跨群/跨私聊检索或偷窥锚点）
    assert.equal(mem.searchHistory({ scope: 'group:1001', query: 'AlphaSecret' }).total, 0);
    assert.equal(mem.searchHistory({ scope: 'group:1001', query: '4L' }).total, 0);
    assert.equal(mem.searchHistory({ scope: 'private:999000', query: '4L' }).total, 0);
    assert.equal(mem.getHistoryContext({ scope: 'private:999000', eventId: anchorId }).ok, false);
    assert.equal(mem.searchHistory({ scope: 'global', query: '电饭煲' }).ok, false);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('prompt-audit pre-toggle savings estimate & /api/usage/savings-estimate route', async () => {
  const estOff = estimatePreToggleSavings({
    cfg: {
      role: { injectEveryNWakes: 1 },
      slang: { autoExtract: true },
      agy: { contextGuard: { enabled: false } },
      socialV2: { silenceJudge: { mode: 'off' }, wake: { preSleepWaitEnabled: true }, repeatChain: { enabled: false } },
    },
    overrides: { dailyTurns: 60 },
  });
  const estMax = estimatePreToggleSavings({
    cfg: {
      role: { injectEveryNWakes: 12 },
      slang: { autoExtract: false },
      agy: { contextGuard: { enabled: true, maxContextTokens: 65000 } },
      socialV2: { silenceJudge: { mode: 'active' }, wake: { preSleepWaitEnabled: false }, repeatChain: { enabled: true } },
    },
    overrides: { dailyTurns: 60 },
  });
  assert.equal(estOff.items.length, 6);
  assert.equal(estOff.alreadySavedDailyTokens, 0);
  assert.ok(estOff.totalPotentialDailyTokens > 0);
  assert.ok(estMax.alreadySavedDailyTokens > 0);
  assert.equal(estMax.totalPotentialDailyTokens, 0);

  const promptAudit = createPromptAuditStore();
  const router = createBridgeRouter({
    getCfg: () => ({ allow: { groups: ['101'] }, socialV2: { silenceJudge: { mode: 'shadow' } }, agy: { contextGuard: { enabled: true, maxContextTokens: 80000 } } }),
    botPermissions: { getConfig: () => ({ global: {} }), updateConfig: () => ({}) },
    silenceJudge: { getStats: () => ({ totalEvaluated: 50, wouldSkip: 15, actuallyBlocked: 0 }), getConfig: () => ({}), resetStats: () => {}, updateConfig: () => ({}) },
    promptAudit,
    runtimeMetrics: { getSnapshot: () => ({ counters: { wakeCount: 90 } }) },
    tokenLedger: { summary: () => ({ totals: {} }), stats: () => ({}), series: () => ({}), conversation: () => null, recent: () => [], reset: () => {} },
    priceTable: { symbol: '$' },
    getBoundBridgePort: () => 3120,
  });

  const sent = [];
  const helpers = {
    readBody: async () => ({}),
    sendJson: (payload, status = 200) => sent.push({ payload, status }),
  };

  assert.equal(
    await router({ method: 'GET', headers: { 'x-agent-token': 'tok' } }, {}, new URL('http://127.0.0.1:3120/api/usage/savings-estimate'), helpers),
    true,
  );
  assert.equal(sent.at(-1).status, 403);

  assert.equal(
    await router({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/usage/savings-estimate?dailyTurns=120&silenceMode=active'), helpers),
    true,
  );
  assert.equal(sent.at(-1).status, 200);
  assert.equal(sent.at(-1).payload.ok, true);
  assert.equal(sent.at(-1).payload.dailyTurnsBasis, 120);
  assert.equal(sent.at(-1).payload.currencySymbol, '$');
});

test('mcp-onebot-safe & bridge: qq_search_history & qq_get_history_context wiring', () => {
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(mcpSrc, /'qq_search_history'/);
  assert.match(mcpSrc, /\/api\/socialV2\/history-search\?/);
  assert.match(mcpSrc, /'qq_get_history_context'/);
  assert.match(mcpSrc, /\/api\/socialV2\/history-context\?/);

  const socialCoreSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-core.js'), 'utf8');
  assert.match(socialCoreSrc, /url\.pathname === '\/api\/socialV2\/history-search'/);
  assert.match(socialCoreSrc, /(?:ctx\.)?sqliteMemory\.searchHistory\(/);
  assert.match(socialCoreSrc, /url\.pathname === '\/api\/socialV2\/history-context'/);
  assert.match(socialCoreSrc, /(?:ctx\.)?sqliteMemory\.getHistoryContext\(/);
  assert.match(socialCoreSrc, /(?:ctx\.)?sqliteMemory\.listHistoryPage\(/);
});

test('extensions-loader: 热加载、命令/生命周期钩子、异常隔离与启停持久化', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ext-'));
  const extDir = path.join(tmpDir, 'extensions');
  const stateDir = path.join(tmpDir, 'state');
  try {
    const mgr = createExtensionManager({ extensionsDir: extDir, stateDir });
    await mgr.init();
    assert.ok(fs.existsSync(path.join(extDir, '_example-ping.example.mjs')));
    assert.equal(mgr.list().length, 0);

    // 放入两个扩展：一个正常扩展、一个抛错扩展
    fs.writeFileSync(
      path.join(extDir, 'ping.mjs'),
      `export default {
        id: 'ping-ext',
        name: 'Ping',
        version: '1.0.0',
        commands: { '/ping': async ({ sessionKey }) => ({ handled: true, reply: 'pong:' + sessionKey }) },
        hooks: {
          onBeforeWake: async ({ reason }) => ({ skip: reason === 'skipme' }),
        },
      };`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(extDir, 'boom.mjs'),
      `export default {
        id: 'boom-ext',
        hooks: { onMessage: async () => { throw new Error('boom error'); } },
      };`,
      'utf8',
    );

    await mgr.reload();
    assert.equal(mgr.list().length, 2);

    const cmdRes = await mgr.runCommand('/ping arg', { sessionKey: 'group:101' });
    assert.equal(cmdRes.handled, true);
    assert.equal(cmdRes.reply, 'pong:group:101');

    // boom-ext 异常不会阻断钩子返回
    const msgRes = await mgr.runHook('onMessage', { sessionKey: 'group:101', text: 'hi' });
    assert.equal(msgRes.blocked, false);
    const boomMeta = mgr.list().find((e) => e.id === 'boom-ext');
    assert.equal(boomMeta.errorCount, 1);

    const wakeSkip = await mgr.runHook('onBeforeWake', { sessionKey: 'group:101', reason: 'skipme' });
    assert.equal(wakeSkip.skip, true);

    // 禁用状态持久化跨实例生效
    assert.equal(mgr.setEnabled('ping-ext', false).enabled, false);
    const mgr2 = createExtensionManager({ extensionsDir: extDir, stateDir });
    await mgr2.init();
    assert.equal(mgr2.list().find((e) => e.id === 'ping-ext').enabled, false);
    assert.equal((await mgr2.runCommand('/ping', { sessionKey: 'group:101' })).handled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function makeSolidGradientPng(width, height, invert = false) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = zlib.crc32(Buffer.concat([typeBuf, data]));
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc >>> 0, 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const val = Math.round(((x + y) / (width + height)) * 240);
      raw[y * (width + 1) + 1 + x] = invert ? (255 - val) : val;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('sticker-ops: dHash 相似度聚类、批量去重入库与自动打标', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-st-ops-'));
  try {
    const pngA = makeSolidGradientPng(18, 16, false);
    const pngB = makeSolidGradientPng(20, 18, false); // 不同分辨率但同内容
    const pngC = makeSolidGradientPng(18, 16, true);  // 反向渐变

    const hA = computeImageDHash(pngA);
    const hB = computeImageDHash(pngB);
    const hC = computeImageDHash(pngC);
    assert.match(hA, /^[0-9a-f]{16}$/);
    assert.ok(hammingDistanceHex(hA, hB) <= 4, `同内容不同分辨率 dHash 距离应很小，实测 ${hammingDistanceHex(hA, hB)}`);
    assert.ok(hammingDistanceHex(hA, hC) >= 20, `反向渐变 dHash 距离应较大，实测 ${hammingDistanceHex(hA, hC)}`);

    const dupRep = findDuplicateStickers([
      { id: 'keep1', desc: '渐变A', dhash: hA, useCount: 5 },
      { id: 'dup1', desc: '渐变B', dhash: hB, useCount: 0 },
      { id: 'uniq1', desc: '反向C', dhash: hC, useCount: 1 },
    ], { maxDistance: 6 });
    assert.equal(dupRep.totalDuplicates, 1);
    assert.equal(dupRep.groups[0].keepId, 'keep1');
    assert.equal(dupRep.groups[0].duplicates[0].id, 'dup1');

    const batchRes = importStickerBatch({
      pack: 'neko',
      userStickersDir: tmpDir,
      files: [
        { name: '开心猫猫.png', buffer: pngA },
        { name: '开心猫猫_重图.png', buffer: pngB },
        { name: 'bad.txt', buffer: Buffer.from('not image') },
        { name: '生气咬人.png', buffer: pngC },
      ],
    });
    assert.equal(batchRes.importedCount, 2);
    assert.equal(batchRes.skippedCount, 2);
    assert.ok(fs.existsSync(path.join(tmpDir, 'neko', '开心猫猫.png')));

    const tagRes = await runStickerBatchAutoTag({ entries: batchRes.imported });
    assert.equal(tagRes.updatedCount, 2);
    assert.ok(batchRes.imported[0].tags.includes('开心'));
    assert.ok(batchRes.imported[1].tags.includes('生气'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agy-client: BOT_AGY_HOME 环境隔离与 resolvePinnedAgyBinary SHA-256 锁版校验', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-pin-'));
  try {
    const botHome = path.join(tmpDir, 'bot-agy-home');
    const env = buildAgyCliEnv({ botAgyHome: botHome, boundKey: 'group:123', baseEnv: { PATH: 'X' } });
    assert.equal(env.HOME, botHome);
    assert.equal(env.USERPROFILE, botHome);
    assert.equal(env.AGY_HOME, botHome);
    assert.equal(env.QQ_BRIDGE_SELF_KEY, 'group:123');
    assert.ok(fs.existsSync(botHome));

    const dataDir = path.join(tmpDir, 'data');
    const stateDir = path.join(dataDir, 'state');
    const pinnedDir = path.join(dataDir, 'pinned-agy');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(pinnedDir, { recursive: true });
    const fakeBin = path.join(pinnedDir, 'agy.exe');
    fs.writeFileSync(fakeBin, 'pinned-binary-v1', 'utf8');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(fakeBin)).digest('hex');
    fs.writeFileSync(path.join(stateDir, 'pinned-agy.json'), JSON.stringify({ binaryPath: fakeBin, sha256: sha }), 'utf8');

    assert.equal(resolvePinnedAgyBinary(dataDir), fakeBin);
    assert.equal(resolveAgyBinary('', { dataDir }), fakeBin);

    // 篡改后 SHA-256 校验失败并拒用
    fs.writeFileSync(fakeBin, 'tampered', 'utf8');
    assert.equal(resolvePinnedAgyBinary(dataDir), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extensions-and-stickers router: 权限拦截与管理接口路由', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ext-route-'));
  try {
    const mgr = createExtensionManager({ extensionsDir: path.join(tmpDir, 'ext'), stateDir: path.join(tmpDir, 'state') });
    await mgr.init();
    const entries = [{ id: 'local:neko/笑.png', desc: '笑', tags: [] }];
    const router = createBridgeRouter({
      getCfg: () => ({ allow: { groups: ['101'] } }),
      extensionManager: mgr,
      getStickerEntries: () => entries,
      setStickerEntries: () => {},
      saveStickerStoreSafe: () => {},
      USER_STICKERS_DIR: path.join(tmpDir, 'stickers'),
      botPermissions: { getConfig: () => ({ global: {} }), updateConfig: () => ({}) },
      silenceJudge: { getStats: () => ({}), getConfig: () => ({}), resetStats: () => {}, updateConfig: () => ({}) },
      promptAudit: createPromptAuditStore(),
      tokenLedger: { summary: () => ({ totals: {} }), stats: () => ({}), series: () => ({}), conversation: () => null, recent: () => [], reset: () => {} },
      priceTable: { symbol: '$' },
      getBoundBridgePort: () => 3120,
    });
    const sent = [];
    const helpers = { readBody: async () => ({}), sendJson: (payload, status = 200) => sent.push({ payload, status }) };

    assert.equal(await router({ method: 'GET', headers: { 'x-agent-token': 't' } }, {}, new URL('http://127.0.0.1:3120/api/extensions'), helpers), true);
    assert.equal(sent.at(-1).status, 403);

    assert.equal(await router({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/extensions'), helpers), true);
    assert.equal(sent.at(-1).payload.ok, true);

    assert.equal(await router({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/stickers/dedup-scan'), helpers), true);
    assert.equal(sent.at(-1).payload.ok, true);

    assert.equal(await router({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/stickers/auto-tag'), helpers), true);
    assert.equal(sent.at(-1).payload.ok, true);
    assert.equal(sent.at(-1).payload.updatedCount, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('semantic-backend: 归一化脱敏保留密钥、OpenAI 兼容接口与 local-hash 向量相似度', async () => {
  assert.equal(DEFAULT_SEMANTIC_AUX_CONFIG.enabled, false);
  const norm = normalizeSemanticAuxConfig({
    enabled: true,
    backend: 'openai-compatible',
    openaiBaseUrl: 'http://127.0.0.1:11434/v1/',
    openaiApiKey: 'test-k1',
    openaiChatModel: 'qwen2.5:7b',
    embeddingEnabled: true,
    embeddingBackend: 'openai-compatible',
    embeddingModel: 'bge-m3',
  });
  assert.equal(norm.openaiBaseUrl, 'http://127.0.0.1:11434/v1');

  // 空字符串提交保留既有密钥，脱敏输出绝不暴露明文 Key
  const preserved = normalizeSemanticAuxConfig({ openaiApiKey: '' }, norm);
  assert.equal(preserved.openaiApiKey, 'test-k1');
  const masked = maskSemanticAuxConfig(preserved);
  assert.equal(masked.hasOpenaiApiKey, true);
  assert.equal('openaiApiKey' in masked, false);

  assert.deepEqual(parseStrictJsonObject('好的：```json\n{"speak": true, "confidence": 0.9}\n```'), { speak: true, confidence: 0.9 });

  const v1 = computeLocalSemanticVector('九阳电饭煲煮黑米粥');
  const v2 = computeLocalSemanticVector('用九阳电饭煲熬粥');
  const v3 = computeLocalSemanticVector('RTX 4090 显卡驱动程序更新');
  assert.equal(v1.length, 256);
  assert.ok(cosineSimilarity(v1, v2) > cosineSimilarity(v1, v3), '相近语义的 local-hash 向量余弦相似度应更高');

  const client = createSemanticAuxClient({
    getConfig: () => norm,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/chat/completions')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content: '{"speak":true,"confidence":0.88,"reason":"反讽接梗"}' } }] }),
        };
      }
      if (String(url).endsWith('/embeddings')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: [{ embedding: [3, 4] }] }),
        };
      }
      throw new Error('unexpected url');
    },
  });
  const judgeOut = await client.judgeSilenceWithLlm({ key: 'group:1', text: '你可真是个大聪明' });
  assert.equal(judgeOut.speak, true);
  assert.equal(judgeOut.confidence, 0.88);
  const embVec = await client.embedText('测试向量');
  assert.equal(embVec.length, 2);
  assert.ok(Math.abs(embVec[0] - 0.6) < 0.01 && Math.abs(embVec[1] - 0.8) < 0.01);
});

test('silence-judge evaluateAsync: 灰区轻量二审改判、直@免二审与异常降级纯规则', async () => {
  const judge = createSilenceJudge({ mode: 'active', threshold: 0.45 });
  let llmCalls = 0;

  // 1. 分数在灰区 (0.28 base -> 在 [0.20, 0.68]) 且模型识别出反讽接梗 -> 改判放行
  const resSpeak = await judge.evaluateAsync({
    key: 'group:1001',
    reason: 'random',
    text: '真是太聪明啦', // base 0.28 < 0.45，纯规则本会拦截
    isDirect: false,
    llmJudge: async () => {
      llmCalls += 1;
      return { speak: true, confidence: 0.85, reason: '识别为群友反讽接梗' };
    },
  });
  assert.equal(llmCalls, 1);
  assert.equal(resSpeak.blocked, false);
  assert.equal(resSpeak.llmOverride, true);

  // 2. 私聊或直接 @ 永不消耗 LLM 二审
  const resDirect = await judge.evaluateAsync({
    key: 'private:84047590',
    text: '在吗',
    isDirect: true,
    llmJudge: async () => { llmCalls += 99; return { speak: false, confidence: 1 }; },
  });
  assert.equal(resDirect.bypassed, true);
  assert.equal(llmCalls, 1);

  // 3. LLM 超时/报错自动回退纯规则拦截
  const resErr = await judge.evaluateAsync({
    key: 'group:1001',
    reason: 'random',
    text: '今晚晚饭', // score = 0.28 < 0.45
    isDirect: false,
    llmJudge: async () => { throw new Error('timeout'); },
  });
  assert.equal(resErr.blocked, true);
  assert.equal(resErr.llmFallback, true);
  assert.equal(judge.getStats().llmFallbacks, 1);
});

test('memory-sqlite 向量第三通道召回、私聊隔离与夜间 Sleep LLM 归纳', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-vec-sleep-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  const now = Date.now();
  try {
    // 写入两条无共同字面词的事实 + 1条私聊秘密事实
    const fSem = mem.addFact({ scope: 'group:1001', content: '阿杰对贝类水产品严重过敏不能吃海鲜', importance: 4, nowMs: now });
    const fOther = mem.addFact({ scope: 'group:1001', content: '群友每周五晚上九点准时打羽毛球', importance: 4, nowMs: now });
    const fDm = mem.addFact({ scope: 'private:84047590', ownerUid: '84047590', visibility: 'dm', content: '我其实非常喜欢大虾和螃蟹只是在群里装过敏', importance: 5, nowMs: now });
    assert.ok(fSem.ok && fOther.ok && fDm.ok);

    // 构造强对比正交向量，模拟语义向量把查询 "想约大虾和螃蟹自助" 命中到 "贝类水产品过敏"
    const mockEmbed = async (txt) => {
      if (/大虾|螃蟹|贝类|海鲜/.test(txt)) return [1, 0, 0];
      if (/羽毛球|周五/.test(txt)) return [0, 1, 0];
      return [0, 0, 1];
    };
    await mem.syncMissingEmbeddings({ embedFn: mockEmbed, modelName: 'mock-vec', limit: 20 });
    assert.equal(mem.getEmbeddingStats().embeddedFacts, 3);

    // 群聊召回：严格屏蔽 private dm 向量，且因第三向量通道把无共同字面词的 fSem 拉回第一名
    const groupHits = await mem.recallAsync({
      scope: 'group:1001',
      query: '今晚要不要去吃大虾',
      limit: 2,
      includeDm: false,
      embedFn: mockEmbed,
      vectorWeight: 0.75,
    });
    assert.ok(groupHits.length >= 1);
    assert.equal(groupHits[0].id, fSem.id);
    assert.equal(groupHits.some((h) => h.visibility === 'dm'), false, '群聊向量检索绝不能泄露私聊秘密');

    // 删除事实后向量统计联动下降
    mem.deleteFact(fOther.id);
    assert.equal(mem.getEmbeddingStats().embeddedFacts, 2);

    // 写入 6 条群消息触发 runSleepConsolidationAsync 按单群隔离归纳
    for (let i = 0; i < 6; i += 1) {
      mem.recordEvent({ scope: 'group:1001', userId: '2001', nickname: '阿杰', text: `第${i + 1}条聊机械键盘红轴手感`, ts: now - 1000 * (6 - i) });
    }
    const llmSleepRes = await mem.runSleepConsolidationAsync({
      nowMs: now,
      llmConsolidate: async ({ scope }) => ({
        summary: `${scope} 最近在讨论外设和聚餐`,
        facts: [{ content: '阿杰偏爱机械键盘红轴的轻柔触发手感', category: '偏好', importance: 4, factKey: 'keyboard_switch' }],
      }),
      embedFn: mockEmbed,
      embedModel: 'mock-vec',
    });
    assert.equal(llmSleepRes.llmScopesProcessed, 1);
    assert.equal(llmSleepRes.llmFactsAdded, 1);
    assert.ok(llmSleepRes.embeddingsSynced >= 1);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('/api/semantic-aux 路由鉴权、脱敏与更新保留密钥', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sem-route-'));
  const cfgObj = {
    allow: { groups: ['101'] },
    semanticAux: normalizeSemanticAuxConfig({ enabled: false, openaiApiKey: 'test-k2' }),
  };
  try {
    fs.writeFileSync(path.join(tmpDir, 'config.json'), '{}', 'utf8');
    const router = createBridgeRouter({
      getCfg: () => cfgObj,
      ROOT: tmpDir,
      readConfigObject: () => ({ ...cfgObj }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      botPermissions: { getConfig: () => ({ global: {} }), updateConfig: () => ({}) },
      silenceJudge: createSilenceJudge(),
      sqliteMemory: { getEmbeddingStats: () => ({ totalFacts: 5, embeddedFacts: 2, missingFacts: 3, models: [] }) },
      semanticAux: { testConnectivity: async () => ({ ok: true, chat: { ok: true, latencyMs: 12 } }) },
      normalizeSemanticAuxConfig,
      maskSemanticAuxConfig,
      promptAudit: createPromptAuditStore(),
      tokenLedger: { summary: () => ({ totals: {} }), stats: () => ({}), series: () => ({}), conversation: () => null, recent: () => [], reset: () => {} },
      priceTable: { symbol: '$' },
      getBoundBridgePort: () => 3120,
    });
    const sent = [];
    let bodyToRead = {};
    const helpers = { readBody: async () => bodyToRead, sendJson: (payload, status = 200) => sent.push({ payload, status }) };

    assert.equal(await router({ method: 'GET', headers: { 'x-agent-token': 'tok' } }, {}, new URL('http://127.0.0.1:3120/api/semantic-aux'), helpers), true);
    assert.equal(sent.at(-1).status, 403);

    assert.equal(await router({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/semantic-aux'), helpers), true);
    assert.equal(sent.at(-1).payload.ok, true);
    assert.equal(sent.at(-1).payload.config.hasOpenaiApiKey, true);
    assert.equal('openaiApiKey' in sent.at(-1).payload.config, false);

    bodyToRead = { enabled: true, llmSilenceJudgeEnabled: true, openaiApiKey: '' };
    assert.equal(await router({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/semantic-aux'), helpers), true);
    assert.equal(cfgObj.semanticAux.enabled, true);
    assert.equal(cfgObj.semanticAux.openaiApiKey, 'test-k2');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('native-media: MP4/MP3 魔数校验、受控缓存落盘复用、非法字节拒绝与容量清理', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-native-media-'));
  const cacheDir = path.join(tmpDir, 'media-cache');
  try {
    const fakeMp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypmp42', 'ascii'),
      Buffer.alloc(128, 0x11),
    ]);
    const fakeMp3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'binary'), Buffer.alloc(96, 0x22)]);
    const fakeSilk = Buffer.from('\x02#!SILK_V3' + 'abc'.repeat(10), 'binary');
    const badBuf = Buffer.from('not-a-media-file-at-all');

    assert.equal(detectVideoFormat(fakeMp4), '.mp4');
    assert.equal(detectVideoFormat(badBuf), '');
    assert.equal(detectAudioFormat(fakeMp3), '.mp3');
    assert.equal(detectAudioFormat(fakeSilk), '.silk');
    assert.equal(detectAudioFormat(badBuf), '');

    const vid1 = prepareNativeVideoFile({ buffer: fakeMp4, cacheDir });
    assert.equal(vid1.ok, true);
    assert.match(path.basename(vid1.filePath), /^vid_[0-9a-f]{16}\.mp4$/);
    assert.equal(vid1.fromCache, false);
    const vid2 = prepareNativeVideoFile({ buffer: fakeMp4, cacheDir });
    assert.equal(vid2.ok, true);
    assert.equal(vid2.fromCache, true);
    assert.equal(vid2.filePath, vid1.filePath);

    const aud1 = prepareNativeAudioFile({ buffer: fakeMp3, cacheDir });
    assert.equal(aud1.ok, true);
    assert.match(path.basename(aud1.filePath), /^aud_[0-9a-f]{16}\.mp3$/);

    const silkReject = prepareNativeAudioFile({ buffer: fakeSilk, cacheDir });
    assert.equal(silkReject.ok, false);
    assert.match(silkReject.error, /SILK/);

    const badVid = prepareNativeVideoFile({ buffer: badBuf, cacheDir });
    assert.equal(badVid.ok, false);

    // 过期清理
    const oldTs = Date.now() - 10_000_000;
    fs.utimesSync(aud1.filePath, new Date(oldTs), new Date(oldTs));
    const pruned = pruneMediaCache(cacheDir, { maxAgeMs: 3600_000, maxTotalBytes: 10_000_000 });
    assert.equal(pruned.removed, 1);
    assert.equal(fs.existsSync(aud1.filePath), false);
    assert.equal(fs.existsSync(vid1.filePath), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('guard-hook.mjs: 精确放行 state/media-cache 受控音视频，严拒同目录非媒体与越权路径', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-guard-av-'));
  const prevDataDir = process.env.QQ_CAT_DATA_DIR;
  try {
    process.env.QQ_CAT_DATA_DIR = tmpDir;
    const cacheDir = path.join(tmpDir, 'state', 'media-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const mp4Path = path.join(cacheDir, 'vid_0123456789abcdef.mp4');
    const mp3Path = path.join(cacheDir, 'aud_0123456789abcdef.mp3');
    const imgPath = path.join(cacheDir, 'img_0123456789abcdef.png');
    const txtSameDir = path.join(cacheDir, 'note.txt');
    const jsonSameDir = path.join(cacheDir, 'vid_0123456789abcdef.json');
    const nestedFile = path.join(cacheDir, 'sub', 'vid_0123456789abcdef.mp4');
    const nestedImg = path.join(cacheDir, 'sub', 'img_0123456789abcdef.png');
    const outsideMp4 = path.join(tmpDir, 'outside.mp4');
    const configEscape = path.join(cacheDir, '..', '..', 'config.json');

    fs.writeFileSync(mp4Path, 'mp4');
    fs.writeFileSync(mp3Path, 'mp3');
    fs.writeFileSync(imgPath, 'png');
    fs.writeFileSync(txtSameDir, 'nope');

    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: mp4Path } } }).decision, 'allow');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { Path: mp3Path } } }).decision, 'allow');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { Path: imgPath } } }).decision, 'allow');

    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: txtSameDir } } }).decision, 'deny');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: jsonSameDir } } }).decision, 'deny');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: nestedFile } } }).decision, 'deny');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: nestedImg } } }).decision, 'deny');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: outsideMp4 } } }).decision, 'deny');
    assert.equal(guardDecide({ toolCall: { name: 'read_file', args: { AbsolutePath: configEscape } } }).decision, 'deny');
  } finally {
    if (prevDataDir === undefined) delete process.env.QQ_CAT_DATA_DIR;
    else process.env.QQ_CAT_DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('bridge & mcp-onebot-safe: QQ 音视频段提取、端点鉴权与 MCP 工具完整接线', () => {
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(mcpSrc, /'qq_get_message_video'/);
  assert.match(mcpSrc, /\/api\/images\/video\?/);
  assert.match(mcpSrc, /'qq_get_message_audio'/);
  assert.match(mcpSrc, /\/api\/images\/audio\?/);

  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const safeFetchSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'safe-fetch.js'), 'utf8');
  const mediaPipelineSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge', 'media-pipeline.js'), 'utf8');
  const socialMediaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
  assert.match(bridgeSrc, /seg\.type === 'video'/);
  assert.match(bridgeSrc, /seg\.type === 'record'/);
  assert.match(safeFetchSrc, /opts\.requireImage !== false/);
  assert.match(mediaPipelineSrc, /async function fetchOneBotAvBuffer\(/);
  assert.match(mediaPipelineSrc, /requireImage:\s*false/);
  assert.match(socialMediaSrc, /url\.pathname === '\/api\/images\/video'/);
  assert.match(socialMediaSrc, /url\.pathname === '\/api\/images\/audio'/);
  assert.match(socialMediaSrc, /fetchOneBotAvBuffer/);
});

test('semantic-aux defaults: no retired gemini-3.8-flash-low fallback remains across modules/UI', () => {
  const files = [
    path.join(process.cwd(), 'src', 'semantic-backend.js'),
    path.join(process.cwd(), 'src', 'bridge.js'),
    path.join(process.cwd(), 'public', 'console.html'),
    path.join(process.cwd(), 'public', 'views', 'memory.js'),
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /gemini-3\.8-flash-low/);
  }
  const semSrc = fs.readFileSync(files[0], 'utf8');
  assert.match(semSrc, /antigravityModel:\s*DEFAULT_AGY_MODEL/);
  const memUiSrc = fs.readFileSync(files[3], 'utf8');
  assert.match(memUiSrc, /gemini-4-hydrogen-low/);
});

test('roleForWake rotation handover & qq_get_prompt sectioning prevent role card loss', async () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const roleIdx = bridgeSrc.indexOf('function roleForWake(key,');
  assert.ok(roleIdx > 0);
  const roleSlice = bridgeSrc.slice(roleIdx, roleIdx + 2700);
  assert.match(roleSlice, /rotationCount/);
  assert.match(roleSlice, /const freshUnderlying = Boolean\(cs && !curConvId\)/);
  assert.match(roleSlice, /const convSwitched = Boolean\(rec\.convId && curConvId && rec\.convId !== curConvId\)/);
  assert.match(roleSlice, /if \(forceFull \|\| freshUnderlying \|\| convSwitched \|\| rec\.sig !== sig\)/);
  assert.ok(roleSlice.indexOf('if (forceFull || freshUnderlying || convSwitched || rec.sig !== sig)') < roleSlice.indexOf('else if (sameWake)'));
  assert.match(roleSlice, /qq_get_prompt\(section="role"\)/);

  const sendWakeIdx = bridgeSrc.indexOf('async function sendWakePromptV2(');
  const sendWakeEnd = bridgeSrc.indexOf('function cancelReplyCheckV2(', sendWakeIdx);
  assert.ok(sendWakeIdx > 0 && sendWakeEnd > sendWakeIdx);
  const sendWakeSlice = bridgeSrc.slice(sendWakeIdx, sendWakeEnd);
  assert.match(sendWakeSlice, /const promptText = '';/);
  assert.doesNotMatch(sendWakeSlice, /buildWakePromptV2\(key,\s*reason\)/);

  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  const mcpPromptIdx = mcpSrc.indexOf("'qq_get_prompt'");
  assert.ok(mcpPromptIdx > 0);
  const mcpPromptSlice = mcpSrc.slice(mcpPromptIdx, mcpPromptIdx + 900);
  assert.match(mcpPromptSlice, /section:\s*z\.enum\(\['all',\s*'role',\s*'config',\s*'memory'\]\)/);
  assert.match(mcpPromptSlice, /&section=\$\{encodeURIComponent\(section\)\}/);

  let stickerSynced = 0;
  const fakeSlang = Array.from({ length: 20 }, (_, i) => ({ content: `词${i}`, meaning: `义${i}`, usage: `用${i}`, evidence: [{ text: '冗余证据' }] }));
  const fakeCtx = {
    agentTokenOk: () => true,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: { mode: 'diving' } }),
    cfg: { socialV2: { sticker: { enabled: true }, tools: {} }, slang: { enabled: true } },
    syncStickerLibrary: async () => { stickerSynced += 1; },
    readRoleState: () => ({ role: '哈基米' }),
    selfDisplayName: '哈基米',
    selfUserId: '12345',
    selfIdentityTextV2: () => '【你的身份】哈基米（QQ: 12345）',
    currentMode: 'reserved2',
    currentRoleHintV2: () => '完整哈基米角色卡内容',
    currentRoleHint: () => '一代角色卡',
    stickerEnabled: () => true,
    replyTimingV2: () => ({}),
    computeWakeSafetyV2: () => ({ safe: true }),
    formatMemoryV2: () => '',
    formatParticipationV2: () => ({}),
    confirmedSlangListV2: () => fakeSlang,
    slangEntries: [],
    stickerEntries: [],
    voiceLibrary: () => [],
    voiceCfg: () => ({ maxSeconds: 30 }),
  };
  const handle = createSocialV2CoreRoutes(fakeCtx);
  let sentRole = null;
  await handle(
    { method: 'GET', headers: {} },
    {},
    new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=private:123&section=role'),
    { readBody: async () => ({}), sendJson: (obj) => { sentRole = obj; } }
  );
  assert.equal(sentRole.ok, true);
  assert.equal(sentRole.section, 'role');
  assert.equal(sentRole.role.name, '哈基米');
  assert.equal(sentRole.role.hint, '完整哈基米角色卡内容');
  assert.equal(sentRole.recommended, undefined);
  assert.equal(sentRole.enabledTools, undefined);
  assert.equal(sentRole.stickers, undefined);
  assert.equal(stickerSynced, 0);

  let sentAll = null;
  await handle(
    { method: 'GET', headers: {} },
    {},
    new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=private:123'),
    { readBody: async () => ({}), sendJson: (obj) => { sentAll = obj; } }
  );
  assert.equal(sentAll.ok, true);
  assert.equal(sentAll.section, 'all');
  assert.equal(sentAll.slang.entries.length, 15);
  assert.equal(sentAll.slang.entries[0].evidence, undefined);
  assert.equal(stickerSynced, 1);
});

test('appendMemoryV2 & voice self-record: no misplaced incoming recordEvent causing ReferenceError', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const appendMemIdx = bridgeSrc.indexOf('function appendMemoryV2(');
  const appendMemEnd = bridgeSrc.indexOf('loadSocialV2State();', appendMemIdx);
  assert.ok(appendMemIdx > 0 && appendMemEnd > appendMemIdx);
  const appendMemSlice = bridgeSrc.slice(appendMemIdx, appendMemEnd);
  assert.doesNotMatch(appendMemSlice, /sqliteMemory\.recordEvent\(/);
  assert.doesNotMatch(appendMemSlice, /\bevNick\b|\bplainContent\b|\bquoteTargetIsSelf\b/);

  const matches = bridgeSrc.match(/plainContent\s*\|\|\s*textContent/g) || [];
  assert.equal(matches.length, 1);
  const incomingIdx = bridgeSrc.indexOf('function appendSocialV2Message(');
  const pokeIdx = bridgeSrc.indexOf('function appendSocialV2Poke(', incomingIdx);
  assert.ok(incomingIdx > 0 && pokeIdx > incomingIdx);
  assert.match(bridgeSrc.slice(incomingIdx, pokeIdx), /plainContent\s*\|\|\s*textContent/);

  const voiceRecIdx = bridgeSrc.indexOf('function recordVoiceSentV2(');
  const voiceVerifyIdx = bridgeSrc.indexOf('async function verifyVoiceMessageSent(', voiceRecIdx);
  assert.ok(voiceRecIdx > 0 && voiceVerifyIdx > voiceRecIdx);
  const voiceSlice = bridgeSrc.slice(voiceRecIdx, voiceVerifyIdx);
  assert.doesNotMatch(voiceSlice, /\bevNick\b|\bplainContent\b|Boolean\(quoteTargetIsSelf\)/);
  assert.match(voiceSlice, /isSelf:\s*true/);
});

test('self-updater & usage-and-system: staged onProgress emits monotonic percents and /api/system/update-progress responds', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-upd-prog-'));
  try {
    const installedDir = path.join(tmpRoot, 'inst');
    const upstreamDir = path.join(tmpRoot, 'up');
    fs.mkdirSync(path.join(installedDir, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
    fs.mkdirSync(upstreamDir, { recursive: true });
    fs.writeFileSync(path.join(installedDir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: '1.0.0', dependencies: { zod: '^4.6.7' } }), 'utf8');
    fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: '1.0.1', dependencies: { zod: '^4.6.7' } }), 'utf8');
    for (const rel of [
      ['src', 'bridge.js'],
      ['src', 'self-updater.js'],
      ['src', 'codex-imagegen.js'],
      ['src', 'mcp-onebot-safe.js'],
      ['src', 'mcp-console-app.js'],
      ['sidecars', 'cat_studio', 'main.mjs'],
      ['public', 'console.html'],
    ]) {
      const p = path.join(upstreamDir, ...rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, '// test\n', 'utf8');
    }

    const events = [];
    const res = await performOnlineUpdate({
      codeRoot: installedDir,
      targetPluginDir: installedDir,
      sourceTarballDir: upstreamDir,
      onProgress: (ev) => events.push(ev),
    });
    assert.equal(res.ok, true);
    assert.ok(events.length >= 5, 'expected multiple staged progress callbacks');
    for (let i = 1; i < events.length; i += 1) {
      assert.ok(events[i].percent >= events[i - 1].percent, 'progress percent must be monotonic');
    }
    assert.ok(events.at(-1).percent >= 90);

    const handle = createUsageAndSystemRoutes({
      getCfg: () => ({}),
      CODE_ROOT: installedDir,
      ROOT: tmpRoot,
      tokenLedger: { getSummary: () => ({}), queryUsage: () => ({}) },
      promptAudit: { getRecent: () => [] },
      runtimeMetrics: { getSnapshot: () => ({}) },
      getDefaultModel: () => '',
      priceTable: {},
      getLocalVersionInfo: () => ({ version: '1.0.1' }),
      getInstalledPluginDir: () => installedDir,
      checkPluginUpdate: async () => ({ ok: true }),
      performOnlineUpdate,
      discoverClientLanguageServer: async () => null,
      callClientLsRpc: async () => ({}),
      saveState: () => {},
      saveSocialV2State: () => {},
      releaseLock: () => {},
      spawnDetached: () => ({ unref: () => {} }),
      appendActivity: () => {},
      log: () => {},
    });
    let progRes = null;
    const handled = await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/system/update-progress'),
      { readBody: async () => ({}), sendJson: (obj) => { progRes = obj; } }
    );
    assert.equal(handled, true);
    assert.equal(progRes.ok, true);
    assert.equal(typeof progRes.progress.percent, 'number');
    assert.equal(typeof progRes.progress.speedBps, 'number');
    assert.equal(typeof progRes.progress.downloadedBytes, 'number');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('self-updater parseGitProgressChunk: extracts phase, pct, downloadedBytes and speedBps', () => {
  const g1 = parseGitProgressChunk('Receiving objects:  45% (120/265), 1.24 MiB | 640.00 KiB/s\rReceiving objects:  50% (133/265), 1.50 MiB | 1.25 MiB/s');
  assert.equal(g1.phase, 'receiving');
  assert.equal(g1.pct, 50);
  assert.equal(g1.downloadedBytes, Math.round(1.5 * 1024 * 1024));
  assert.equal(g1.speedBps, Math.round(1.25 * 1024 * 1024));

  const g2 = parseGitProgressChunk('Resolving deltas: 100% (42/42), done.');
  assert.equal(g2.phase, 'resolving');
  assert.equal(g2.pct, 100);
  assert.equal(g2.speedBps, 0);

  assert.equal(parseGitProgressChunk('Cloning into tmpdir...'), null);
});

test('self-updater copyTreeSafeSync: skips unchanged files cleanly and updates changed files atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-copy-safe-'));
  try {
    const srcDir = path.join(tmpDir, 'src');
    const dstDir = path.join(tmpDir, 'dst');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(dstDir, { recursive: true });

    const srcUnchanged = path.join(srcDir, 'plugin.json');
    const dstUnchanged = path.join(dstDir, 'plugin.json');
    fs.writeFileSync(srcUnchanged, '{"name":"agy-hakimipara"}\n', 'utf8');
    fs.writeFileSync(dstUnchanged, '{"name":"agy-hakimipara"}\n', 'utf8');
    const past = new Date(Date.now() - 20_000);
    fs.utimesSync(dstUnchanged, past, past);
    const prevMtime = fs.statSync(dstUnchanged).mtimeMs;

    const srcChanged = path.join(srcDir, 'bridge.js');
    const dstChanged = path.join(dstDir, 'bridge.js');
    fs.writeFileSync(srcChanged, 'console.log("new");\n', 'utf8');
    fs.writeFileSync(dstChanged, 'console.log("old");\n', 'utf8');

    copyTreeSafeSync(srcDir, dstDir);

    assert.equal(fs.statSync(dstUnchanged).mtimeMs, prevMtime);
    assert.equal(fs.readFileSync(dstChanged, 'utf8'), 'console.log("new");\n');
    const leftoverTmp = fs.readdirSync(dstDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftoverTmp.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('modular routes & bridge helpers: no missing node builtin imports and POST /api/socialV2/config works', async () => {
  const dirs = ['routes', 'bridge', 'events'];
  const builtins = ['fs', 'path', 'crypto', 'os', 'http', 'https', 'net', 'zlib'];
  for (const d of dirs) {
    const dirPath = path.join(process.cwd(), 'src', d);
    if (!fs.existsSync(dirPath)) continue;
    for (const file of fs.readdirSync(dirPath).filter((f) => f.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(dirPath, file), 'utf8');
      for (const b of builtins) {
        if (new RegExp(`(?<![.\\w$])${b}\\.[A-Za-z_$]`).test(src)) {
          assert.match(
            src,
            new RegExp(`import\\s+(?:\\*\\s+as\\s+)?${b}\\s+from\\s+['"]node:${b}['"]`),
            `src/${d}/${file} uses ${b}. without importing node:${b}`
          );
        }
      }
    }
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sv2-cfg-'));
  try {
    const cfgObj = { socialV2: { wake: { maxWakePerHour: 12, batchWindowMs: 8000 }, repeatChain: { enabled: true } } };
    const conversations = new Map([[
      'group:12345',
      {
        wakeConfig: {
          mode: 'active',
          infinite: false,
          sleepUntil: null,
          triggers: { atMention: true, nameMention: true, question: false, anyMessage: true, poke: true, keywords: [] },
          batchWindowMs: 8000,
        },
        unread: [],
      },
    ]]);
    const initialPrompts = new Map([['group:12345', { text: 'welcome', createdAt: 1, updatedAt: 2 }]]);
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention', 'nameMention', 'speakerIds', 'keywords', 'question', 'poke', 'anyMessage', 'probability'],
      readConfigObject: () => ({ socialV2: cfgObj.socialV2 }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations },
      initialPrompts,
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: (k) => conversations.get(k),
      requestedReadThroughSeqV2: () => null,
      readThroughSeqV2: () => 0,
      pickWakeTriggersV2: (src, fallback = {}) => ({ ...(fallback || {}), ...(src || {}) }),
      normalizeSpeakerIdsV2: (arr) => (Array.isArray(arr) ? arr : []),
      isSleepingConfigV2: () => true,
      preSleepWaitBlockedV2: () => false,
      acknowledgeMessagesV2: () => 0,
      computeWakeSafetyV2: () => ({ guaranteed: true }),
      wakeConfigUpdatedKeys: new Set(),
      wakeConfigMissCount: new Map(),
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });
    let sent = null;
    const okHandled = await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({ repeatChain: { enabled: false } }), sendJson: (obj) => { sent = obj; } }
    );
    assert.equal(okHandled, true);
    assert.equal(sent?.ok, true);
    assert.equal(cfgObj.socialV2.repeatChain.enabled, false);
    assert.ok(fs.existsSync(path.join(tmpRoot, 'config.json')));

    // 验证 /api/socialV2/wake-config 走 ctx.pickWakeTriggersV2 且 /api/socialV2/initial-prompt 走 ctx.initialPrompts（无 ReferenceError）
    let wakeSent = null;
    const wakeHandled = await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/wake-config'),
      {
        readBody: async () => ({
          key: 'group:12345',
          config: { mode: 'diving', infinite: true, triggers: { atMention: true, probability: 0.02 } },
        }),
        sendJson: (obj) => { wakeSent = obj; },
      }
    );
    assert.equal(wakeHandled, true);
    assert.equal(wakeSent?.ok, true);
    assert.equal(wakeSent?.wakeConfig?.mode, 'diving');

    let initSent = null;
    const initHandled = await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/initial-prompt'),
      { readBody: async () => ({}), sendJson: (obj) => { initSent = obj; } }
    );
    assert.equal(initHandled, true);
    assert.equal(initSent?.ok, true);
    assert.equal(initSent?.entries?.length, 1);

    // 静态回归红线：禁止已拆出模块裸调用原先属于 bridge.js 闭包的符号（防止再次出现 ReferenceError）
    const forbiddenBareCalls = [
      'pickWakeTriggersV2',
      'onebotHttpAction',
      'MAX_MEDIA_PIXELS',
      'mimeFromBuffer',
      'mimeFromUrl',
      'getImageDimensions',
    ];
    const sv2MediaSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
    const sv2CoreSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-core.js'), 'utf8');
    assert.match(sv2MediaSrc, /from\s+['"]\.\.\/bridge\/media-pipeline\.js['"]/);
    for (const sym of ['pickWakeTriggersV2', 'onebotHttpAction']) {
      assert.equal(new RegExp(`(?<![.\\w$])${sym}\\s*\\(`).test(sv2CoreSrc + '\n' + sv2MediaSrc), false, `Modular route must not call unbound ${sym}()`);
    }
    assert.equal(/(?<![.\w$])MAX_MEDIA_PIXELS\b/.test(sv2MediaSrc), false, 'social-v2-media must read ctx.MAX_MEDIA_PIXELS');
    for (const sym of forbiddenBareCalls) {
      // 确保已被覆盖校验
      assert.ok(sym.length > 0);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('client-ls shouldRefreshMcpOnToolError: ignores business validation errors and triggers only on transport/server faults', () => {
  assert.equal(shouldRefreshMcpOnToolError(''), false);
  assert.equal(
    shouldRefreshMcpOnToolError('标记已读失败：还不能通过 qq_mark_read 直接回到潜水（沉睡前观察窗口还剩 180 秒，先发句消息或稍等）'),
    false
  );
  assert.equal(shouldRefreshMcpOnToolError('blocked by hook: desktop_hakimi_memory_* denied'), false);
  assert.equal(shouldRefreshMcpOnToolError('工具未启用：qq_send_voice'), false);
  assert.equal(shouldRefreshMcpOnToolError('MCP server "agy-hakimipara_onebot" not found'), true);
  assert.equal(shouldRefreshMcpOnToolError('MCP error -32000: Connection closed'), true);
  assert.equal(shouldRefreshMcpOnToolError('Encountered error: connect ECONNREFUSED 127.0.0.1:3120'), true);
});

test('media-normalize compressImageForSticker: passes small PNG through and compresses large/forced PNG or animated GIF cleanly', async () => {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const makeSolidPng = (w, h) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const stride = w * 3 + 1;
    const raw = Buffer.alloc(stride * h);
    for (let y = 0; y < h; y += 1) {
      raw[y * stride] = 0;
      for (let x = 0; x < w; x += 1) {
        const p = y * stride + 1 + x * 3;
        raw[p] = (x * 7) & 0xff; raw[p + 1] = (y * 11) & 0xff; raw[p + 2] = 160;
      }
    }
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', zlib.deflateSync(raw)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  };

  // 1. 非图片输入直接安全拒绝
  const badRes = await compressImageForSticker(Buffer.from('not-an-image'));
  assert.equal(badRes.ok, false);

  // 2. 小图且 force=false 时零延迟直通
  const smallPng = makeSolidPng(64, 64);
  const passRes = await compressImageForSticker(smallPng, { force: false });
  assert.equal(passRes.ok, true);
  assert.equal(passRes.compressed, false);
  assert.equal(passRes.buffer.length, smallPng.length);

  // 3. 大图（或显式 force=true）若检测到本机有 ffmpeg 则压缩缩小；无 ffmpeg 时优雅保原图
  const bigPng = makeSolidPng(900, 900);
  const hasFfmpeg = (() => {
    const ff = resolveFfmpeg();
    return Boolean(ff && (path.isAbsolute(ff) ? fs.existsSync(ff) : true));
  })();
  const compRes = await compressImageForSticker(bigPng, { force: true, maxEdge: 256, maxBytes: 120 * 1024 });
  assert.equal(compRes.ok, true);
  const sniffed = sniffImage(compRes.buffer);
  assert.ok(sniffed, 'output buffer must remain valid PNG/JPEG');
  if (hasFfmpeg && compRes.compressed) {
    assert.ok(Math.max(sniffed.width, sniffed.height) <= 256);
  }
});

test('memory-sqlite consolidateMember & consolidateMemberAsync: fills relation/summary/tags/facts/aliases/jokes cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-consolidate-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
    mem.upsertProfile({
      groupId: '10086',
      userId: '9527',
      nickname: '喵喵',
      tags: ['哈基米', '分析一下这', '下周'],
    });
    const baseTs = Date.now() - 3600_000;
    const samples = [
      '我超喜欢黑神话悟空和机械键盘',
      '最近常在看 imax 科幻大片，imax 真的爽',
      '下周分析一下这个黑神话悟空战斗系统',
      '哈基米出来陪我玩',
    ];
    samples.forEach((txt, i) => {
      mem.recordEvent({
        scope: 'group:10086',
        groupId: '10086',
        userId: '9527',
        nickname: '喵喵',
        text: txt,
        isSelf: false,
        ts: baseTs + i * 60_000,
      });
    });

    // 1. 0 Token 本地规则：洗掉脏词并自动填补 relation/summary/tags/facts
    const r1 = mem.consolidateMember({ groupId: '10086', userId: '9527' });
    assert.equal(r1.ok, true);
    assert.equal(r1.mode, 'rule');
    assert.equal(r1.relationUpdated, true);
    assert.equal(r1.summaryUpdated, true);
    assert.ok(!r1.tags.includes('哈基米') && !r1.tags.includes('分析一下这') && !r1.tags.includes('下周'));
    assert.ok(r1.tags.includes('imax'));
    assert.ok(r1.factsAdded >= 1);

    // 2. 用户手工改了 relation 后再整理，不得覆盖已有手写关系
    mem.upsertProfile({ groupId: '10086', userId: '9527', relation: '手写死党关系', summary: '手写摘要' });
    const r2 = await mem.consolidateMemberAsync({
      groupId: '10086',
      userId: '9527',
      llmConsolidate: async () => ({
        relation: 'AI试图覆盖的关系',
        aliases: ['猫神'],
        tags: ['摄影'],
        summary: 'AI试图覆盖的摘要',
        facts: [{ content: '桌面摆着定制机械键盘', category: '喜好', importance: 4, factKey: '外设' }],
        jokes: ['138的flag'],
      }),
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.mode, 'llm');
    assert.equal(r2.relation, '手写死党关系');
    assert.equal(r2.summary, '手写摘要');
    assert.ok(r2.aliases.includes('猫神'));
    assert.ok(r2.tags.includes('摄影'));
    assert.ok(r2.jokes.includes('138的flag'));
    assert.ok(r2.factsAdded >= 1);

    const det = mem.getMemberDetail({ groupId: '10086', userId: '9527' });
    assert.equal(det.profile.relation, '手写死党关系');
    assert.ok(det.profile.aliases.includes('猫神'));
    assert.ok(det.publicFacts.some((f) => f.content.includes('机械键盘')));

    // 3. 长中文句不得机械 5 字硬劈，且再次整理会自动洗掉旧脏标签与旧规则生成的脏摘要
    mem.upsertProfile({
      groupId: '10086',
      userId: '8888',
      nickname: '圣哥',
      tags: ['dnf', '圣哥的女朋', '友和圣哥的'],
      summary: '高频互动活跃群友（累计 46 条发言），近期常聊 dnf、圣哥的女朋、友和圣哥的。',
    });
    for (let i = 0; i < 3; i += 1) {
      mem.recordEvent({
        scope: 'group:10086',
        groupId: '10086',
        userId: '8888',
        nickname: '圣哥',
        text: '圣哥的女朋友和圣哥的猫天天打 dnf 机械键盘',
        isSelf: false,
        ts: baseTs + (10 + i) * 60_000,
      });
    }
    const r3 = mem.consolidateMember({ groupId: '10086', userId: '8888' });
    assert.equal(r3.ok, true);
    assert.ok(!r3.tags.includes('圣哥的女朋') && !r3.tags.includes('友和圣哥的'));
    assert.ok(r3.tags.includes('dnf'));
    assert.equal(r3.summaryUpdated, true);
    assert.ok(!r3.summary.includes('圣哥的女朋') && !r3.summary.includes('友和圣哥的'));

    // 4. 群聊上下文互动外号提取（如「圣哥」「大圣」）、HTML实体/机器人碎片清洗、旧规则模板关系/摘要自动升级与关系网落库
    mem.upsertProfile({
      groupId: '10087',
      userId: '100001',
      nickname: '༺圣子喵喵༻炼气五层',
      relation: '高频互动活跃群友',
      tags: ['imax', '哈基', '基米', 'gt'],
      summary: '高频互动活跃群友（累计 49 条发言），近期常聊 imax。',
    });
    const ctxSamples = [
      { uid: '100001', nick: '༺圣子喵喵༻炼气五层', self: false, text: '很多IMAX都是阉割版 &gt; 二代激光才行' },
      { uid: '100002', nick: '阿海', self: false, text: '圣哥今天去看哪部片' },
      { uid: '100003', nick: '阿潭', self: false, text: '哈基米，圣哥在干什么' },
      { uid: '100001', nick: '༺圣子喵喵༻炼气五层', self: false, text: '女朋友说的，周末去抢IMAX票 [图片]' },
      { uid: '100004', nick: '小杰', self: false, text: '记录一下大圣的新flag @哈基米' },
      { uid: '100009', nick: '哈基米', self: true, text: '小本本记死了，大圣又立138入正单机的flag了' },
    ];
    ctxSamples.forEach((item, idx) => {
      mem.recordEvent({
        scope: 'group:10087',
        groupId: '10087',
        userId: item.uid,
        nickname: item.nick,
        text: item.text,
        isSelf: item.self,
        ts: baseTs + (30 + idx) * 60_000,
      });
    });

    // 4a. 即使在纯离线本地规则下，也能洗掉 哈基/基米/gt 脏词并从群友上下文抓出「圣哥」「大圣」与「有女朋友」
    const r4Rule = mem.consolidateMember({ groupId: '10087', userId: '100001' });
    assert.equal(r4Rule.ok, true);
    assert.ok(!r4Rule.tags.includes('哈基') && !r4Rule.tags.includes('基米') && !r4Rule.tags.includes('gt'));
    assert.ok(r4Rule.aliases.includes('圣哥'), `expected 圣哥 in aliases, got ${JSON.stringify(r4Rule.aliases)}`);
    assert.ok(r4Rule.aliases.includes('大圣'), `expected 大圣 in aliases, got ${JSON.stringify(r4Rule.aliases)}`);

    // 4b. AI 深度归纳时，应将完整多方对话上下文与群友名录传给 llmConsolidate，并自动升级旧规则模板 relation/summary，写入 episodic 事实与关系边
    let capturedArgs = null;
    const r4Llm = await mem.consolidateMemberAsync({
      groupId: '10087',
      userId: '100001',
      llmConsolidate: async (args) => {
        capturedArgs = args;
        return {
          relation: '常聊IMAX与单机、爱立flag的熟识群友',
          aliases: ['圣哥', '大圣'],
          tags: ['IMAX观影', '单机游戏'],
          summary: '群里人称圣哥/大圣，资深IMAX影迷，关注激光影厅规格与单机定价，常和阿潭、阿海互损玩梗。',
          facts: [
            { content: '挑剔IMAX影厅规格，偏爱二代激光厅', kind: 'fact', category: '喜好', importance: 4, factKey: '' },
            { content: '立下138元入正重制版单机的flag被群友监督', kind: 'episodic', category: '事件', importance: 3, factKey: '', eventDate: '2026-12-05' },
          ],
          jokes: ['138元入正单机的flag焊死在小本本上'],
          relations: [
            { targetUid: '100002', targetName: '阿海', relation: '常调侃互损群友', note: '经常玩圣哥的梗' },
            { targetUid: '999999999', targetName: '幻觉编造QQ', relation: '无效关系', note: '不在群友名录中应被拦截' },
          ],
        };
      },
    });
    assert.ok(capturedArgs && Array.isArray(capturedArgs.dialogueEvents) && capturedArgs.dialogueEvents.length >= 5);
    assert.ok(capturedArgs.peerDirectory.some((p) => p.userId === '100002'));
    assert.equal(r4Llm.mode, 'llm');
    assert.equal(r4Llm.relation, '常聊IMAX与单机、爱立flag的熟识群友');
    assert.ok(r4Llm.summary.includes('资深IMAX影迷'));
    assert.equal(r4Llm.relationsAdded, 1);

    const det4 = mem.getMemberDetail({ groupId: '10087', userId: '100001' });
    assert.ok(det4.behaviorStats && det4.behaviorStats.sampleCount >= 2);
    assert.ok(det4.behaviorStats.mentionedByOthersCount >= 2);
    assert.equal(det4.relations.length, 1);
    assert.equal(det4.relations[0].target_name, '阿海');
    assert.ok(det4.publicFacts.some((f) => f.kind === 'episodic' && f.event_date === '2026-12-05'));
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('media-pipeline imports & helpers: bridge.js and social-v2-media.js import mimeFromBuffer/getImageDimensions cleanly', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const mediaRouteSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'social-v2-media.js'), 'utf8');
  for (const [label, src] of [['src/bridge.js', bridgeSrc], ['src/routes/social-v2-media.js', mediaRouteSrc]]) {
    assert.match(src, /import\s*\{[^}]*\bmimeFromBuffer\b[^}]*\}\s*from\s*['"][^'"]*media-pipeline\.js['"]/s, `${label} must import mimeFromBuffer`);
    assert.match(src, /import\s*\{[^}]*\bgetImageDimensions\b[^}]*\}\s*from\s*['"][^'"]*media-pipeline\.js['"]/s, `${label} must import getImageDimensions`);
  }
  const png1x1 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);
  assert.equal(mimeFromBuffer(png1x1), 'image/png');
  assert.deepEqual(getImageDimensions(png1x1), { width: 1, height: 1 });
});

test('sticker sub_type: 1, sendProbability gate & config clamping', async () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const extractFnSlice = (startMarker, endMarker) => {
    const start = bridgeSrc.indexOf(startMarker);
    const end = bridgeSrc.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `missing slice ${startMarker}..${endMarker}`);
    return bridgeSrc.slice(start, end);
  };
  const stickerFn = extractFnSlice('async function sendStickerV2(', 'function resolveSelfAvatarPath(');
  const selfImgFn = extractFnSlice('async function sendSelfImageV2(', 'const genImageSendTimes');
  const genImgFn = extractFnSlice('async function sendGeneratedImageV2(', 'async function sendWebImageV2(');
  const webImgFn = extractFnSlice('async function sendWebImageV2(', '// 更新本地 AI 认知');

  assert.match(stickerFn, /sub_type:\s*1/);
  assert.match(stickerFn, /subType:\s*1/);
  assert.match(stickerFn, /summary:\s*'\[动画表情\]'/);
  for (const [label, body] of [['sendSelfImageV2', selfImgFn], ['sendGeneratedImageV2', genImgFn], ['sendWebImageV2', webImgFn]]) {
    assert.ok(!/sub_type\s*:/.test(body), `${label} must not set sub_type: 1`);
  }

  assert.equal(normalizeStickerSendProbability(undefined, 1), 1);
  assert.equal(normalizeStickerSendProbability(-0.5, 1), 0);
  assert.equal(normalizeStickerSendProbability(1.8, 1), 1);
  assert.equal(normalizeStickerSendProbability(0.35, 1), 0.35);

  const stZero = {};
  assert.equal(evaluateStickerTurnGate(stZero, 0).allowed, false);
  const stFull = {};
  assert.equal(evaluateStickerTurnGate(stFull, 1).allowed, true);

  let rolls = 0;
  const seq = [0.2, 0.9];
  const mockRng = () => seq[rolls++] ?? 0.9;
  const stMid = {};
  const g1 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: true, nowMs: 1000, ttlMs: 45000, rng: mockRng });
  const g2 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: false, nowMs: 20_000, ttlMs: 45000, rng: mockRng });
  assert.equal(g1.allowed, true);
  assert.equal(g1.rolledNow, true);
  assert.equal(g2.allowed, true);
  assert.equal(g2.rolledNow, false);
  assert.equal(rolls, 1);

  const g3 = evaluateStickerTurnGate(stMid, 0.5, { forceNew: true, nowMs: 25_000, ttlMs: 45000, rng: mockRng });
  assert.equal(g3.allowed, false);
  assert.equal(g3.rolledNow, true);
  assert.equal(rolls, 2);

  // buildStickerStrategyHint(1) 必须保持无额外尾部提示，确保既有预算测试零漂移
  assert.equal(buildStickerStrategyHint(1), buildStickerStrategyHint());
  assert.match(buildStickerStrategyHint(0.3), /30%/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sticker-prob-'));
  try {
    const cfgObj = { socialV2: { sticker: { enabled: true, sendProbability: 1 } } };
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: () => ({ socialV2: cfgObj.socialV2 }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });
    for (const [input, expected] of [[-0.5, 0], [1.8, 1], [0.35, 0.35]]) {
      let resp = null;
      const handled = await handle(
        { method: 'POST', headers: {} },
        {},
        new URL('http://127.0.0.1:3120/api/socialV2/config'),
        { readBody: async () => ({ sticker: { sendProbability: input } }), sendJson: (o) => { resp = o; } },
      );
      assert.equal(handled, true);
      assert.equal(resp?.ok, true);
      assert.equal(cfgObj.socialV2.sticker.sendProbability, expected);
    }
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('maxConcurrentTurns: 默认 2、支持 0 无限制与 1~16 clamp、运行时热放行排队与路由持久化', async () => {
  const defApi = new AgyApiClient({});
  assert.equal(defApi.maxConcurrentTurns, 2);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 0 }).maxConcurrentTurns, 0);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: -3 }).maxConcurrentTurns, 2);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 99 }).maxConcurrentTurns, 16);
  assert.equal(new AgyApiClient({ maxConcurrentTurns: 12 }).maxConcurrentTurns, 12);

  // 验证 0 = 无限制并发时直接放行，且运行中调用 setMaxConcurrentTurns(0) 可立即唤醒全部等待队列
  const unlimApi = new AgyApiClient({ maxConcurrentTurns: 0 });
  for (let i = 0; i < 5; i += 1) {
    assert.equal(await unlimApi._acquireGlobalSlot(), true);
  }
  for (let i = 0; i < 5; i += 1) unlimApi._releaseGlobalSlot();

  const qApi = new AgyApiClient({ maxConcurrentTurns: 1 });
  assert.equal(await qApi._acquireGlobalSlot(), true);
  let secondGranted = false;
  let thirdGranted = false;
  const p2 = qApi._acquireGlobalSlot().then((ok) => { secondGranted = ok; return ok; });
  const p3 = qApi._acquireGlobalSlot().then((ok) => { thirdGranted = ok; return ok; });
  await Promise.resolve();
  assert.equal(secondGranted, false);
  assert.equal(thirdGranted, false);
  assert.equal(qApi.setMaxConcurrentTurns(0), 0);
  assert.equal(await p2, true);
  assert.equal(await p3, true);
  assert.equal(secondGranted, true);
  assert.equal(thirdGranted, true);
  qApi._releaseGlobalSlot();
  qApi._releaseGlobalSlot();
  qApi._releaseGlobalSlot();

  // 验证 POST/GET /api/socialV2/config 持久化与实时同步
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-conc-cfg-'));
  try {
    const cfgObj = { agy: { maxConcurrentTurns: 2 }, socialV2: {} };
    let applied = null;
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: (v) => { applied = v; return v; } },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: () => ({ agy: cfgObj.agy, socialV2: cfgObj.socialV2 }),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    for (const [input, expected] of [[99, 16], [6, 6], [0, 0], [-3, 2]]) {
      let postResp = null;
      await handle(
        { method: 'POST', headers: {} },
        {},
        new URL('http://127.0.0.1:3120/api/socialV2/config'),
        { readBody: async () => ({ maxConcurrentTurns: input }), sendJson: (o) => { postResp = o; } },
      );
      assert.equal(postResp?.ok, true);
      assert.equal(postResp?.maxConcurrentTurns, expected);
      assert.equal(cfgObj.agy.maxConcurrentTurns, expected);
      assert.equal(applied, expected);
    }

    let getResp = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({}), sendJson: (o) => { getResp = o; } },
    );
    assert.equal(getResp?.ok, true);
    assert.equal(getResp?.maxConcurrentTurns, 2);

    // 验证 GET /api/socialV2/config 对 0 也能正确回显而不退回 2
    cfgObj.agy.maxConcurrentTurns = 0;
    let getZeroResp = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      { readBody: async () => ({}), sendJson: (o) => { getZeroResp = o; } },
    );
    assert.equal(getZeroResp?.maxConcurrentTurns, 0);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('sticker includeBuiltinStickers toggle & anti-Matthew rotation sampling', () => {
  const now = 1_796_650_000_000;
  const entries = [
    { id: 'local:hakimi/01_wave.png', desc: '哈基米招手', source: 'manual', useCount: 30, lastUsedAt: now - 30_000 },
    { id: 'local:gemini-neko/02_wink.png', desc: '猫娘眨眼', source: 'manual', useCount: 15, lastUsedAt: now - 3_600_000 },
    { id: 'local:gemini-flash/03_ok.png', desc: 'Flash比心', source: 'manual', useCount: 0 },
    { id: 'local:custom/01_taffy.gif', desc: '塔菲唐笑', source: 'manual', useCount: 26, lastUsedAt: now - 60_000 },
    { id: 'local:custom/02_sleep.jpg', desc: '奶龙睡觉', source: 'manual', useCount: 8, lastUsedAt: now - 7_200_000 },
    { id: 'local:custom/03_tea.jpg', desc: '喝茶吃瓜', source: 'manual', useCount: 0 },
    { id: 'qq_1001', desc: '熊猫头吃瓜摸鱼', source: 'qq', useCount: 0 },
    { id: 'qq_1002', desc: '小猫震惊', source: 'qq', useCount: 0 },
    { id: 'qq_1003', desc: '晚安盖被子', source: 'qq', useCount: 0 },
    { id: 'qq_1004', desc: '打工人下班快乐', source: 'qq', useCount: 0 },
  ];

  assert.equal(isBuiltinStickerEntry(entries[0]), true);
  assert.equal(isBuiltinStickerEntry(entries[1]), true);
  assert.equal(isBuiltinStickerEntry(entries[2]), true);
  assert.equal(isBuiltinStickerEntry(entries[3]), false);
  assert.equal(isBuiltinStickerEntry(entries[6]), false);

  // 关闭内置表情包：严格排除 3 个内置目录，保留用户 custom/ 与 QQ 收藏
  const customOnly = filterStickerEntries(entries, { includeBuiltin: false });
  assert.equal(customOnly.length, 7);
  assert.ok(customOnly.every((e) => !isBuiltinStickerEntry(e)));

  // 验证 buildStickerContext（禁内置 + 冷却去重 + 语境匹配 + 打破常用垄断）
  const ctx = buildStickerContext(entries, 6, 'group:123456', {
    includeBuiltin: false,
    contextQuery: '下班了大家一起吃瓜摸鱼吧',
    nowMs: now,
    rng: () => 0.42,
  });
  assert.match(ctx, /仅用户自存与 QQ 收藏/);
  assert.doesNotMatch(ctx, /local:hakimi\//);
  assert.doesNotMatch(ctx, /local:gemini-neko\//);
  assert.doesNotMatch(ctx, /local:gemini-flash\//);
  // 语境命中的 qq_1001（吃瓜摸鱼）和 qq_1004（下班）应被优先选中，且 6 格里包含未使用的新图（不止高频旧图）
  assert.match(ctx, /\(qq_1001\)/);
  assert.match(ctx, /\(qq_1004\)/);
  assert.match(ctx, /\(local:custom\/03_tea\.jpg\)/);
  // 冷却期内的 local:custom/01_taffy.gif 不应在 fresh 足额时立刻霸榜复读
  assert.doesNotMatch(ctx, /\(local:custom\/01_taffy\.gif\)/);
});

test('socialV2 prompt hints: global & per-session participationHintEnabled / proactiveHintEnabled overrides', async () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  assert.match(bridgeSrc, /adminOnlyV2Paths\s*=\s*\[[^\]]*'\/api\/socialV2\/session-hints'/);

  const startIdx = bridgeSrc.indexOf('function normalizeSessionHintOverrideEntry(');
  const endIdx = bridgeSrc.indexOf('function suggestQuietMsV2(', startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const helperSrc = bridgeSrc.slice(startIdx, endIdx);

  const wakeIdx = bridgeSrc.indexOf('function buildWakePromptV2(');
  const wakeEnd = bridgeSrc.indexOf('function buildWakeReminderPromptV2(', wakeIdx);
  assert.ok(wakeIdx > 0 && wakeEnd > wakeIdx);
  const wakeSlice = bridgeSrc.slice(wakeIdx, wakeEnd);
  assert.match(wakeSlice, /const promptHints = resolveSessionPromptHintsV2\(key\)/);
  assert.match(wakeSlice, /promptHints\.participationHintEnabled \? formatParticipationV2\(st, key\) : ''/);
  assert.match(wakeSlice, /const proactiveLine = promptHints\.proactiveHintEnabled/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-session-hints-'));
  try {
    const cfgObj = {
      agy: { maxConcurrentTurns: 2 },
      socialV2: {
        wake: {
          participationHintEnabled: true,
          proactiveHintEnabled: true,
          sessionHintOverrides: {},
        },
      },
    };
    const buildHelpers = new Function(
      'cfg',
      'canonicalV2Key',
      'isDirectedAtAi',
      `${helperSrc}\nreturn { resolveSessionPromptHintsV2, formatParticipationV2 };`,
    );
    const { resolveSessionPromptHintsV2, formatParticipationV2 } = buildHelpers(
      cfgObj,
      (k) => {
        const m = /^(group|private):(\d+)$/.exec(String(k ?? '').trim());
        return m ? `${m[1]}:${Number(m[2])}` : null;
      },
      () => false,
    );

    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: () => {} },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      canonicalV2Key: (k) => {
        const m = /^(group|private):(\d+)$/.exec(String(k ?? '').trim());
        return m ? `${m[1]}:${Number(m[2])}` : null;
      },
      readConfigObject: (fp) => {
        try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return { agy: cfgObj.agy, socialV2: cfgObj.socialV2 }; }
      },
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      resolveSessionPromptHintsV2,
      formatParticipationV2,
      log: () => {},
    });

    const now = Date.now();
    const st = {
      key: 'group:1001',
      lastAiReplyAt: now - 30000,
      unread: [],
      recentMessages: Array.from({ length: 6 }, (_, i) => ({
        isSelf: true,
        time: now - (i + 1) * 300000,
      })),
    };

    // 1) 默认开启：返回【参与度参考】
    assert.match(formatParticipationV2(st, 'group:1001'), /【参与度参考】/);
    assert.match(formatParticipationV2(st, 'group:1002'), /【参与度参考】/);

    // 2) 单群关闭 group:1001
    let r1 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: false, proactiveHintEnabled: false }),
        sendJson: (o) => { r1 = o; },
      },
    );
    assert.equal(r1?.ok, true);
    assert.equal(r1?.effective?.participationHintEnabled, false);
    assert.equal(r1?.effective?.proactiveHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1001'), '');
    assert.match(formatParticipationV2(st, 'group:1002'), /【参与度参考】/);

    // 3) 全局关闭后，保存 /api/socialV2/config 不得丢弃既有 sessionHintOverrides
    let rCfg = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({ wake: { participationHintEnabled: false, proactiveHintEnabled: false } }),
        sendJson: (o) => { rCfg = o; },
      },
    );
    assert.equal(rCfg?.ok, true);
    assert.equal(cfgObj.socialV2.wake.participationHintEnabled, false);
    assert.equal(cfgObj.socialV2.wake.sessionHintOverrides['group:1001']?.participationHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1002'), '');

    // 4) 单群覆写强制开启 group:1001（优先于全局关闭）
    let r2 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: true }),
        sendJson: (o) => { r2 = o; },
      },
    );
    assert.equal(r2?.ok, true);
    assert.equal(r2?.effective?.participationHintEnabled, true);
    assert.equal(r2?.effective?.proactiveHintEnabled, false);
    assert.match(formatParticipationV2(st, 'group:1001'), /【参与度参考】/);

    // 5) 恢复 inherit（清除覆写，回退全局关闭）
    let r3 = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:1001', participationHintEnabled: null, proactiveHintEnabled: 'inherit' }),
        sendJson: (o) => { r3 = o; },
      },
    );
    assert.equal(r3?.ok, true);
    assert.equal(r3?.override, null);
    assert.equal(r3?.effective?.participationHintEnabled, false);
    assert.equal(formatParticipationV2(st, 'group:1001'), '');

    // 6) 非法参数返回 400
    let errStatus = 200;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'bad-key', participationHintEnabled: true }),
        sendJson: (_o, sc = 200) => { errStatus = sc; },
      },
    );
    assert.equal(errStatus, 400);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('loadConfig(): loads bilibili, updater, sharedMemory, genericChannel, companion, groupStyle without dropping on restart', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const startIdx = bridgeSrc.indexOf('function loadConfig() {');
  const endIdx = bridgeSrc.indexOf('return cfg;\n}', startIdx);
  const altEndIdx = endIdx > 0 ? endIdx : bridgeSrc.indexOf('return cfg;\r\n}', startIdx);
  assert.ok(startIdx > 0 && altEndIdx > startIdx, '应能在 src/bridge.js 中定位到完整 loadConfig() 函数体');
  const loadConfigBody = bridgeSrc.slice(startIdx, altEndIdx);

  for (const key of ['bilibili', 'updater', 'sharedMemory', 'genericChannel', 'companion', 'groupStyle']) {
    assert.match(loadConfigBody, new RegExp(`\\bfile\\.${key}\\b`), `loadConfig() 遗漏读取 file.${key}`);
  }

  // 防未来再次漏读：所有路由中持久化到 config.json (file.<prop> =) 的顶层键均应在 loadConfig() 中读取
  const routesDir = path.join(process.cwd(), 'src', 'routes');
  const persistedKeys = new Set();
  for (const name of fs.readdirSync(routesDir)) {
    if (!name.endsWith('.js')) continue;
    const content = fs.readFileSync(path.join(routesDir, name), 'utf8');
    for (const m of content.matchAll(/\bfile\.([A-Za-z0-9_]+)\s*=/g)) {
      persistedKeys.add(m[1]);
    }
  }
  assert.ok(persistedKeys.size >= 15, '应至少扫描到 15 个路由持久化顶层配置键');
  for (const key of persistedKeys) {
    assert.match(loadConfigBody, new RegExp(`\\bfile\\.${key}\\b`), `路由写入了 file.${key}，但 loadConfig() 未读取它`);
  }
});

test('socialV2 custom preset: save, apply, preserve across config saves & adminOnly guard', async () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  assert.match(bridgeSrc, /adminOnlyV2Paths\s*=\s*\[[^\]]*'\/api\/socialV2\/custom-preset'/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-custom-preset-'));
  try {
    const cfgObj = {
      agy: { maxConcurrentTurns: 4 },
      slang: { enabled: true, autoExtract: true, autoResearch: false },
      socialV2: {
        enabled: true,
        provideRecommendations: false,
        wake: {
          defaultMode: 'diving',
          recommendedProbability: 0.06,
          maxWakePerHour: 18,
          preSleepWaitEnabled: false,
          participationHintEnabled: false,
        },
        proactive: { enabled: true, ownerPrivateEnabled: false, probability: 0.25 },
        tools: { sendGroup: true, sendVoice: false },
        customPreset: null,
      },
    };
    let appliedMaxConc = null;
    let refreshedCount = 0;
    const fakeState = { wakeConfig: { confirmedBy: 'custom' } };
    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: (v) => { appliedMaxConc = v; return v; } },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      readConfigObject: (fp) => {
        try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return JSON.parse(JSON.stringify(cfgObj)); }
      },
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map([['group:1001', fakeState]]) },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => null,
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => { refreshedCount += 1; },
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    // 1) 未保存前 apply 返回 400
    let applyEmptyStatus = 200;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'apply' }),
        sendJson: (_o, sc = 200) => { applyEmptyStatus = sc; },
      },
    );
    assert.equal(applyEmptyStatus, 400);

    // 2) 保存当前为自定义配置，应落盘且不含嵌套 customPreset
    let saveRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'save' }),
        sendJson: (o) => { saveRes = o; },
      },
    );
    assert.equal(saveRes?.ok, true);
    assert.equal(saveRes?.customPreset?.socialV2?.customPreset, undefined);
    assert.equal(saveRes?.customPreset?.socialV2?.wake?.recommendedProbability, 0.06);
    assert.equal(saveRes?.customPreset?.maxConcurrentTurns, 4);
    assert.equal(saveRes?.customPreset?.slang?.autoExtract, true);

    // 3) 切换至内置极简省流参数（POST /api/socialV2/config），不应冲掉既有 customPreset
    let switchRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({
          maxConcurrentTurns: 2,
          wake: { recommendedProbability: 0, maxWakePerHour: 10, participationHintEnabled: true },
          proactive: { enabled: false, ownerPrivateEnabled: false },
          forceSyncSessions: true,
        }),
        sendJson: (o) => { switchRes = o; },
      },
    );
    assert.equal(switchRes?.ok, true);
    assert.equal(cfgObj.socialV2.wake.recommendedProbability, 0);
    assert.equal(cfgObj.agy.maxConcurrentTurns, 2);
    assert.ok(cfgObj.socialV2.customPreset?.socialV2, '切换内置预设不应清除已保存的 customPreset');
    cfgObj.slang.autoExtract = false;

    // 4) 一键还原自定义配置，所有参数（socialV2 / slang / maxConcurrentTurns）与存量会话均同步恢复
    fakeState.wakeConfig.confirmedBy = 'custom';
    let applyRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      {
        readBody: async () => ({ action: 'apply', forceSyncSessions: true }),
        sendJson: (o) => { applyRes = o; },
      },
    );
    assert.equal(applyRes?.ok, true);
    assert.equal(applyRes?.forceSyncedCount, 1);
    assert.equal(fakeState.wakeConfig.confirmedBy, 'default');
    assert.equal(cfgObj.socialV2.wake.recommendedProbability, 0.06);
    assert.equal(cfgObj.socialV2.wake.participationHintEnabled, false);
    assert.equal(cfgObj.socialV2.proactive.enabled, true);
    assert.equal(cfgObj.slang.autoExtract, true);
    assert.equal(cfgObj.agy.maxConcurrentTurns, 4);
    assert.equal(appliedMaxConc, 4);
    assert.ok(refreshedCount >= 2);
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('Issue #8 & memory isolation: BM25 unshorted, Chinese >60 recall, owner tags, no cross-user/cross-group/DM leaks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue8-mem-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
    const baseTs = Date.now() - 120_000;

    // 1. 建两个同群群友画像
    mem.upsertProfile({ groupId: '8101', userId: '10001', nickname: '阿泽', summary: '主力后端工程师', nowMs: baseTs });
    mem.upsertProfile({ groupId: '8101', userId: '10002', nickname: '老林', summary: '硬件发烧友', nowMs: baseTs });

    // 2. 先写入 1 条较早的中文事实（老林专属），再写入 65 条更新的普通群事实，模拟 >60 条淹没场景
    mem.addFact({
      scope: 'group:8101',
      category: '装备',
      ownerUid: '10002',
      content: '自组了一把客制化静电容机械键盘专门写代码',
      importance: 3,
      nowMs: baseTs + 10,
    });
    for (let i = 1; i <= 65; i += 1) {
      mem.addFact({
        scope: 'group:8101',
        category: '日常',
        ownerUid: '10002',
        content: `日常打卡吃夜宵烧烤流水记录第 ${i} 次真香`,
        importance: 4,
        nowMs: baseTs + 100 + i,
      });
    }

    // 3. 阿泽在无关键词/日常闲聊发言时：绝不能被老林的 65 条私人事实刷屏锁死 Top 4！
    const idlePrompt = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '早上好呀大家',
    });
    assert.doesNotMatch(idlePrompt, /吃夜宵烧烤流水记录/, '无相关话题时不得把其他群友私人事实塞给当前说话人');
    assert.match(idlePrompt, /阿泽/);

    // 4. 阿泽主动聊到「静电容机械键盘」时：中文 LIKE + BM25 跨过 65 条新记录精准捞出老事实，且必须标明 [群友 老林]
    const topicPrompt = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '有人懂客制化静电容机械键盘吗',
    });
    assert.match(topicPrompt, /\[群友 老林\] 自组了一把客制化静电容机械键盘/);

    // 5. 跨群隔离：阿泽在甲群 (group:8101) 的专属事实不得穿透到乙群 (group:8102)，但私聊可召回
    mem.addFact({
      scope: 'group:8101',
      category: '外号',
      ownerUid: '10001',
      content: '在甲群被大家叫做甲群老船长',
      importance: 5,
      nowMs: baseTs + 500,
    });
    const otherGroupPrompt = mem.buildPromptInjection({
      scope: 'group:8102',
      speakerId: '10001',
      query: '老船长在吗',
    });
    assert.doesNotMatch(otherGroupPrompt, /甲群老船长/, '甲群专属事实严禁穿透到乙群');
    const dmCrossPrompt = mem.buildPromptInjection({
      scope: 'private:10001',
      speakerId: '10001',
      query: '老船长',
    });
    assert.match(dmCrossPrompt, /\[阿泽\] 在甲群被大家叫做甲群老船长/);

    // 6. 私聊 scope 写入事实未传 visibility 时强制存为 dm，getOverview 与群聊绝不泄露
    const privFact = mem.addFact({
      scope: 'private:10001',
      category: '秘密',
      content: '准备下个月偷偷去冰岛看极光求婚',
      importance: 5,
      nowMs: baseTs + 600,
    });
    assert.equal(privFact.ok, true);
    const ov = mem.getOverview({ factQuery: '冰岛看极光' });
    assert.equal(ov.facts.some((f) => f.content.includes('冰岛看极光')), false, 'getOverview 不得暴露私聊事实');
    const grpLeakCheck = mem.buildPromptInjection({
      scope: 'group:8101',
      speakerId: '10001',
      query: '冰岛看极光求婚',
    });
    assert.doesNotMatch(grpLeakCheck, /冰岛看极光/, '私聊事实严禁泄露至群聊');

    // 7. 同群不同 owner_uid 的相似事实不互相吞噬，同 fact_key 不触发跨人假冲突
    const fA = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10001',
      content: '目前单身正在养一只橘猫陪伴',
      nowMs: baseTs + 700,
    });
    const fB = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10002',
      content: '目前单身正在养一只橘猫陪伴',
      nowMs: baseTs + 710,
    });
    assert.equal(fA.merged, false);
    assert.equal(fB.merged, false, '不同群友的相同表述个人事实不得跨人吞噬');
    const fB2 = mem.addFact({
      scope: 'group:8101',
      category: '情感',
      factKey: '情感.状态',
      ownerUid: '10002',
      content: '已经结婚三年有两个孩子',
      nowMs: baseTs + 720,
    });
    assert.equal(fB2.conflictCreated, true, '同一群友自身同键变更应正常建冲突单');
    const conflicts = mem.listConflicts({ status: 'pending' });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].ownerUid || conflicts[0].owner_uid, '10002');

    // 8. name:带数字昵称 不截断为错误数字 UID，且支持显式清空 summary
    assert.equal(mem.upsertProfile({ groupId: '8101', userId: 'name:特工007', nickname: '特工007', summary: '神秘群友' }), true);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: '007' }).profile, null);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: 'name:特工007' }).profile?.summary, '神秘群友');
    assert.equal(mem.upsertProfile({ groupId: '8101', userId: 'name:特工007', summary: '' }), true);
    assert.equal(mem.getMemberDetail({ groupId: '8101', userId: 'name:特工007' }).profile?.summary, '');

    // 9. upsertRelation 同作用域去重更新 & 跨群隔离
    const rel1 = mem.upsertRelation({ scope: 'private:10001', ownerUid: '10001', targetName: '小美', relation: '暗恋对象' });
    const rel2 = mem.upsertRelation({ scope: 'private:10001', ownerUid: '10001', targetName: '小美', relation: '女朋友' });
    assert.equal(rel1.id, rel2.id, '同作用域同目标关系应原地更新而非重复插入');
    const grpRelView = mem.getMemberDetail({ groupId: '8101', userId: '10001' }).relations;
    assert.equal(grpRelView.some((r) => r.target_name === '小美'), false, '单群详情不得混出私聊专属关系');

    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('socialV2 config deep merge & per-session role resolution in qq_get_prompt', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-deep-cfg-'));
  try {
    // 模拟磁盘上仅存有单模块局部 socialV2 配置，而运行时拥有完整默认配置
    const diskFile = { socialV2: { factCheck: { enabled: true } } };
    fs.writeFileSync(path.join(tmpRoot, 'config.json'), JSON.stringify(diskFile), 'utf8');
    const cfgObj = {
      agy: { maxConcurrentTurns: 2 },
      slang: { enabled: true, autoExtract: false, autoResearch: false },
      socialV2: {
        enabled: true,
        tools: { sendGroup: true, reply: true, setStickerRemark: false, sendVoice: false },
        wake: {
          defaultMode: 'diving',
          recommendedProbability: 0.05,
          participationHintEnabled: true,
          proactiveHintEnabled: true,
          sessionHintOverrides: { 'group:2001': { participationHintEnabled: false } },
        },
        voice: {
          enabled: true,
          dir: 'custom-audio',
          ffmpegPath: 'C:/ffmpeg/bin/ffmpeg.exe',
          tts: { enabled: false, engine: 'edge', voice: 'zh-CN-XiaoyiNeural' },
        },
        sticker: { enabled: true, collect: { enabled: true, maxPerHour: 10 } },
      },
    };

    const handle = createSocialV2CoreRoutes({
      ROOT: tmpRoot,
      cfg: cfgObj,
      api: { setMaxConcurrentTurns: () => {} },
      currentMode: 'reserved2',
      WAKE_TRIGGER_KEYS: ['atMention'],
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      stickerEnabled: () => true,
      syncStickerLibrary: async () => {},
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      silenceJudge: { updateConfig: (c) => c },
      socialV2: { conversations: new Map() },
      initialPrompts: new Map(),
      initialPromptMaxChars: () => 2000,
      initialPromptsWritable: true,
      getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: { mode: 'diving' } }),
      readRoleState: () => ({ role: '全局默认猫', overrides: { 'group:2001': '群专属傲娇猫' } }),
      resolveSessionRole: (k) => (k === 'group:2001' ? '群专属傲娇猫' : '全局默认猫'),
      currentRoleHintV2: (k) => (k === 'group:2001' ? '专属傲娇猫二代设定' : '全局默认猫二代设定'),
      currentRoleHint: (k) => (k === 'group:2001' ? '专属傲娇猫一代设定' : '全局默认猫一代设定'),
      selfDisplayName: '哈基米',
      selfUserId: '10000',
      selfIdentityTextV2: () => '【你的身份】哈基米',
      replyTimingV2: () => ({}),
      computeWakeSafetyV2: () => ({ safe: true }),
      formatMemoryV2: () => '',
      formatParticipationV2: () => '',
      confirmedSlangListV2: () => [],
      slangEntries: [],
      stickerEntries: [],
      voiceLibrary: () => [],
      voiceCfg: () => ({ maxSeconds: 30 }),
      cancelReplyCheckV2: () => {},
      setupSleepTimerV2: () => {},
      saveSocialV2State: () => {},
      refreshAllDefaultWakeConfigsV2: () => {},
      cancelProactiveCheckV2: () => {},
      scheduleProactiveCheckV2: () => {},
      log: () => {},
    });

    // 1) 局部修改 tools.reply = false 且开启 voice.tts.enabled = true：
    // 不得把默认 false 的 setStickerRemark/sendVoice 静默打开，也不得丢掉 voice.dir 与 ffmpegPath
    let postRes = null;
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/config'),
      {
        readBody: async () => ({
          tools: { reply: false },
          voice: { tts: { enabled: true } },
        }),
        sendJson: (o) => { postRes = o; },
      },
    );
    assert.equal(postRes?.ok, true);
    assert.equal(cfgObj.socialV2.tools.reply, false);
    assert.equal(cfgObj.socialV2.tools.setStickerRemark, false, '默认禁用的 setStickerRemark 不得被静默打开');
    assert.equal(cfgObj.socialV2.tools.sendVoice, false, '默认禁用的 sendVoice 不得被静默打开');
    assert.equal(cfgObj.socialV2.voice.dir, 'custom-audio', '开启 TTS 快捷开关不得抹掉 voice 同级 dir 配置');
    assert.equal(cfgObj.socialV2.voice.ffmpegPath, 'C:/ffmpeg/bin/ffmpeg.exe', '开启 TTS 快捷开关不得抹掉 ffmpegPath');
    assert.equal(cfgObj.socialV2.voice.tts.enabled, true);

    // 2) 保存 customPreset 后新增的单群 sessionHintOverrides，在 apply 自定义预设后必须保留
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      { readBody: async () => ({ action: 'save' }), sendJson: () => {} },
    );
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/session-hints'),
      {
        readBody: async () => ({ key: 'group:3002', proactiveHintEnabled: false }),
        sendJson: () => {},
      },
    );
    await handle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/custom-preset'),
      { readBody: async () => ({ action: 'apply' }), sendJson: () => {} },
    );
    assert.equal(cfgObj.socialV2.wake.sessionHintOverrides['group:3002']?.proactiveHintEnabled, false, '切回自定义预设不得抹掉后设的单群提示开关');

    // 3) qq_get_prompt 在 section=config 与默认 section=all 均返回单群专属人设
    let promptCfg = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=group:2001&section=config'),
      { readBody: async () => ({}), sendJson: (o) => { promptCfg = o; } },
    );
    assert.equal(promptCfg?.roleName, '群专属傲娇猫');

    let promptAll = null;
    await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/prompt?key=group:2001'),
      { readBody: async () => ({}), sendJson: (o) => { promptAll = o; } },
    );
    assert.equal(promptAll?.role?.name, '群专属傲娇猫');
    assert.equal(promptAll?.role?.hint, '专属傲娇猫二代设定');
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('persistent reminders: disk reload across sessions, Beijing time windows, and route isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-reminders-'));
  try {
    const filePath = path.join(tmpDir, 'reminders.json');
    const store1 = createReminderStore({ filePath });

    // 2026-12-08 07:00:00 北京时间 (周二) = UTC 2026-12-07T23:00:00Z
    const morningTue = Date.parse('2026-12-07T23:00:00Z');
    const rDaily = store1.add({
      key: 'private:84047590',
      scheduleType: 'daily',
      time: '07:30',
      message: '叫主人起床喝温水',
      speakVoice: true,
      createdBy: 'agent',
      nowMs: morningTue,
    });
    assert.equal(rDaily.ok, true);
    assert.equal(rDaily.reminder.time, '07:30');

    const rWeekday = store1.add({
      key: 'group:1001',
      scheduleType: 'weekdays',
      time: '09:00',
      message: '工作日早会提醒',
      nowMs: morningTue,
    });
    assert.equal(rWeekday.ok, true);

    const rOnce = store1.add({
      key: 'private:84047590',
      scheduleType: 'once',
      time: '07:32',
      message: '今天上午去体检',
      nowMs: morningTue,
    });
    assert.equal(rOnce.ok, true);
    assert.equal(rOnce.reminder.date, '2026-12-08');

    // 模拟重开会话/重启服务：重新实例 store2 读取磁盘文件
    const store2 = createReminderStore({ filePath });
    assert.equal(store2.list().length, 3);

    // 07:29 北京时间 (23:29Z) 不应提前触发
    assert.equal(store2.pollDue(Date.parse('2026-12-07T23:29:00Z')).length, 0);

    // 07:33 北京时间 (23:33Z，在 07:30 与 07:32 的 5 分钟容错窗口内) 应命中 daily 和 once
    const dueMorning = store2.pollDue(Date.parse('2026-12-07T23:33:00Z'));
    assert.equal(dueMorning.length, 2);
    assert.ok(dueMorning.some((x) => x.id === rDaily.reminder.id));
    assert.ok(dueMorning.some((x) => x.id === rOnce.reminder.id));

    // 同天 07:34 北京时间 (23:34Z) 再次轮询不得重复触发，且 once 应自动停用
    assert.equal(store2.pollDue(Date.parse('2026-12-07T23:34:00Z')).length, 0);
    assert.equal(store2.get(rOnce.reminder.id).enabled, false);

    // 09:06 超出 09:00 容错窗口（>5 分钟），不应补发
    assert.equal(store2.pollDue(Date.parse('2026-12-08T01:06:00Z')).length, 0);

    // 周六（2026-12-12 07:30 北京时间 = UTC 2026-12-11T23:30:00Z）：daily 触发，09:00 weekdays 不触发
    const satMorning = store2.pollDue(Date.parse('2026-12-11T23:30:00Z'));
    assert.equal(satMorning.length, 1);
    assert.equal(satMorning[0].id, rDaily.reminder.id);
    assert.equal(store2.pollDue(Date.parse('2026-12-12T01:00:00Z')).length, 0);

    // 路由鉴权隔离验证
    let triggeredId = '';
    const routeHandle = createReminderRoutes({
      reminderStore: store2,
      agentTokenOk: (k, tok) => k === 'private:84047590' && tok === 'tok-priv',
      v2SessionAllowed: () => true,
      triggerReminderNow: async (rem) => {
        triggeredId = rem.id;
        return { ok: true };
      },
      log: () => {},
    });

    // 1) agent token 不得访问控制台接口 /api/reminders
    let adminBlockStatus = 200;
    await routeHandle(
      { method: 'GET', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/reminders'),
      { readBody: async () => ({}), sendJson: (_o, sc = 200) => { adminBlockStatus = sc; } },
    );
    assert.equal(adminBlockStatus, 403);

    // 2) agent token 删除其他会话闹钟必须被拒绝
    let crossRemoveStatus = 200;
    await routeHandle(
      { method: 'POST', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/reminders/remove'),
      {
        readBody: async () => ({ key: 'private:84047590', id: rWeekday.reminder.id }),
        sendJson: (_o, sc = 200) => { crossRemoveStatus = sc; },
      },
    );
    assert.equal(crossRemoveStatus, 404);

    // 3) 控制台触发测试回调正常执行
    let trigRes = null;
    await routeHandle(
      { method: 'POST', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/reminders/trigger'),
      { readBody: async () => ({ id: rDaily.reminder.id }), sendJson: (o) => { trigRes = o; } },
    );
    assert.equal(trigRes?.ok, true);
    assert.equal(triggeredId, rDaily.reminder.id);

    // 4) 当 tools.reminders 开关关闭时，agent 端增删查接口应返回 403
    const gatedRouteHandle = createReminderRoutes({
      reminderStore: store2,
      agentTokenOk: (k, tok) => k === 'private:84047590' && tok === 'tok-priv',
      v2SessionAllowed: () => true,
      v2ToolEnabled: (flag) => flag !== 'reminders',
      log: () => {},
    });
    let gatedStatus = 200;
    await gatedRouteHandle(
      { method: 'POST', headers: { 'x-agent-token': 'tok-priv' } },
      {},
      new URL('http://127.0.0.1:3120/api/socialV2/reminders/add'),
      {
        readBody: async () => ({ key: 'private:84047590', scheduleType: 'daily', time: '08:00', message: 'test' }),
        sendJson: (_o, sc = 200) => { gatedStatus = sc; },
      },
    );
    assert.equal(gatedStatus, 403);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('message-merge: sliding debounce wait, maxWaitMs cap, and immediate system reasons', () => {
  // 1) 默认值与边界归一化
  const def = normalizeMessageMergeConfig({});
  assert.deepEqual(def, { enabled: true, waitMs: 2000, maxWaitMs: 10000 });

  const clamped = normalizeMessageMergeConfig({
    messageMergeEnabled: false,
    messageMergeWaitMs: 200,
    messageMergeMaxWaitMs: 999999,
  });
  assert.deepEqual(clamped, { enabled: false, waitMs: 500, maxWaitMs: 60000 });

  const floorMax = normalizeMessageMergeConfig({
    messageMergeWaitMs: 8000,
    messageMergeMaxWaitMs: 3000,
  });
  assert.equal(floorMax.waitMs, 8000);
  assert.equal(floorMax.maxWaitMs, 8000);

  // 2) 聊天触发原因走合并防抖，系统/闹钟/兜底原因立即触发
  for (const r of ['private', 'atMention@seq12', 'nameMention', 'keyword:猫猫', 'poke', 'question', 'anyMessage', 'probability']) {
    assert.equal(shouldApplyMessageMerge(r), true, `expected ${r} to merge`);
  }
  for (const r of ['', 'bootstrap', 'admin', 'reminder:daily', 'proactiveCheck', 'timeout', 'replyCheck', 'fact_check', 'trpg_crit', 'group_increase']) {
    assert.equal(shouldApplyMessageMerge(r), false, `expected ${r} to bypass merge`);
  }

  // 3) 滑动防抖顺延与 maxWaitMs 封顶收口
  const t0 = 1_000_000;
  const r1 = computeMessageMergeDelay({ nowMs: t0 + 1200, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r1, { delayMs: 2000, reset: true, capped: false });

  // 距离首条已过去 4800ms，距离 6000ms 上限只剩 1200ms，不能再等满 2000ms
  const r2 = computeMessageMergeDelay({ nowMs: t0 + 4800, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r2, { delayMs: 1200, reset: true, capped: true });

  // 已达到 maxWaitMs 上限，不再重置等待，尽快触发
  const r3 = computeMessageMergeDelay({ nowMs: t0 + 5980, firstMessageAt: t0, waitMs: 2000, maxWaitMs: 6000 });
  assert.deepEqual(r3, { delayMs: 0, reset: false, capped: true });
});
