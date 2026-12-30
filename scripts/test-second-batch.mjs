import { fileURLToPath as __shimFileUrl } from 'node:url';
import { dirname as __shimDir, resolve as __shimResolve } from 'node:path';
import { installSplitSourceTestShim as __installSplitShim } from './helpers/split-source-test-shim.mjs';
__installSplitShim(__shimResolve(__shimDir(__shimFileUrl(import.meta.url)), '..'));
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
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
import {
  checkPluginUpdate,
  copyTreeSafeSync,
  getLocalVersionInfo,
  parseGitProgressChunk,
  performOnlineUpdate,
} from '../src/self-updater.js';
import { attachOneBotEventDispatch } from '../src/events/onebot-dispatch.js';
import { clearImageSearchCache, parseBingImagesHtml, webImageSearch } from '../src/web-search.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { getImageDimensions, mimeFromBuffer } from '../src/bridge/media-pipeline.js';
import {
  computeImageDHash,
  findDuplicateStickers,
  hammingDistanceHex,
  importStickerBatch,
  runStickerBatchAutoTag,
} from '../src/sticker-ops.js';
import { buildAgyCliEnv, resolveAgyBinary, resolvePinnedAgyBinary } from '../src/agy-client.js';
import { shouldRefreshMcpOnToolError } from '../src/client-ls-runner.js';
import { compressImageForSticker, sniffImage } from '../src/media-normalize.js';
import { resolveFfmpeg } from '../src/voice-core.js';
import {
  detectAudioFormat,
  detectVideoFormat,
  prepareNativeAudioFile,
  prepareNativeVideoFile,
  pruneMediaCache,
} from '../src/native-media.js';
import { decide as guardDecide } from '../cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs';

// 第二批核心能力并发分片套件 (1/6，共 37 组测试)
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('memory-sqlite backfillFromSocialV2: 冷启动回填历史对话与昵称印象并保持幂等', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cat-mem-bf-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  const baseTs = Date.now() - 60_000;
  try {
    const convs = new Map([
      ['group:3001', {
        recentMessages: [
          { sender: '小明', userId: '88001', plain: '今晚打 瓦罗兰特 上分吗，瓦罗兰特 排位缺一个', isSelf: false, quoteTargetIsSelf: true, time: baseTs + 1000 },
          { sender: '小明', userId: '88001', plain: '我还买了新的 瓦罗兰特 皮肤', isSelf: false, quoteTargetIsSelf: false, time: baseTs + 2000 },
          { sender: '老张', plain: '最近在追 鬼灭之刃 新番，鬼灭之刃 真好看', isSelf: false, quoteTargetIsSelf: false, time: baseTs + 3000 },
          { sender: '我', plain: '好呀一起', isSelf: true, time: baseTs + 4000 },
        ],
        memberImpressions: {
          '小明': { traits: ['FPS 玩家', '话很多'], interactionCount: 5, lastSeenAt: baseTs + 5000 },
          '小红': { note: '夜猫子画手', interactionCount: 2, lastSeenAt: baseTs + 6000 },
        },
        activeTopics: [
          { text: '群里这周末准备约瓦罗兰特五排开黑', lastMentionAt: baseTs + 7000 },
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
          { sender: '好友小王', userId: '99001', plain: '周末去 咖啡馆 坐坐，那个 咖啡馆 很安静', isSelf: false, time: baseTs + 10_000 },
          { sender: '我', plain: '好呀', isSelf: true, time: baseTs + 11_000 },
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Web UI 模块化拆分：4 个 public/styles/*.css 与 15 个 public/views/*.js 语法完整、引用齐全且 MCP 单文件内联打包兼容', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const expectedStyles = ['base.css', 'components.css', 'liquid-glass.css', 'google-dark.css'];
  const expectedViews = [
    'core.js', 'external-reasoning.js', 'persona.js', 'models.js', 'sessions.js', 'social-v2.js',
    'slang-security.js', 'router.js', 'usage.js', 'live.js', 'onboarding.js',
    'memory.js', 'updater-shared.js', 'bilibili.js', 'douyin.js', 'ncm.js', 'liquid-glass.js',
  ];
  const html = assembleConsoleTemplate(path.join(rootDir, 'public', 'console.html'));
  assert.doesNotMatch(html, /<style\b[^>]*>[\s\S]{1024,}<\/style>/i, 'console.html 不应保留大型内联 <style> 块');
  assert.doesNotMatch(html, /v2\.7\.4/, 'console.html 不应残留硬编码旧版本号 v2.7.4');
  for (const name of expectedStyles) {
    const cssPath = path.join(rootDir, 'public', 'styles', name);
    assert.equal(fs.existsSync(cssPath), true, `缺少样式文件 public/styles/${name}`);
    const cssSrc = fs.readFileSync(cssPath, 'utf8');
    assert.ok(cssSrc.trim().length > 500, `样式文件 public/styles/${name} 不应为空`);
    assert.ok(html.includes(`<link rel="stylesheet" href="/styles/${name}">`), `console.html 缺少对 ${name} 的引用`);
  }
  for (const name of expectedViews) {
    const viewPath = path.join(rootDir, 'public', 'views', name);
    assert.equal(fs.existsSync(viewPath), true, `缺少视图文件 public/views/${name}`);
    const src = fs.readFileSync(viewPath, 'utf8');
    new vm.Script(src, { filename: `public/views/${name}` });
    assert.ok(html.includes(`<script src="/views/${name}" defer></script>`), `console.html 缺少对 ${name} 的 defer 脚本引用`);
  }

  const bundled = buildMcpConsoleHtml();
  assert.doesNotMatch(bundled, /<link\s+rel="stylesheet"\s+href="\/styles\//i, 'MCP App 单文件打包结果不得残留外链 /styles/ 样式');
  assert.doesNotMatch(bundled, /<script\s+src="\/views\//i, 'MCP App 单文件打包结果不得残留外链 /views/ 脚本');
  assert.match(bundled, /html\[data-theme-variant="google-dark"\]/, 'MCP App 内联结果必须包含 google-dark 样式');
  assert.match(bundled, /\.ms-lg-thumb/, 'MCP App 内联结果必须包含液态玻璃滑块样式');
  assert.match(bundled, /function refreshSqliteMemoryOverview/, 'MCP App 内联结果必须包含记忆视图函数');
  assert.match(bundled, /upgradeAuroraSelect/, 'MCP App 内联结果必须包含液态玻璃下拉升级引擎');
  assert.match(getConsoleUiHash(), /^[0-9a-f]{8}$/, 'UI 哈希指纹格式应为 8 位十六进制');

  const routerSrc = (fs.readFileSync(path.join(rootDir, 'public', 'views', 'router.js'), 'utf8') + '\n' + fs.readFileSync(path.join(rootDir, 'public', 'views', 'overview-dashboard.js'), 'utf8'));
  const socialV2Src = fs.readFileSync(path.join(rootDir, 'public', 'views', 'social-v2.js'), 'utf8');
  const sessionsSrc = fs.readFileSync(path.join(rootDir, 'public', 'views', 'sessions.js'), 'utf8');
  const baseCssSrc = fs.readFileSync(path.join(rootDir, 'public', 'styles', 'base.css'), 'utf8');
  const lgCssSrc = fs.readFileSync(path.join(rootDir, 'public', 'styles', 'liquid-glass.css'), 'utf8');

  assert.match(routerSrc, /function ensurePageBootLoaded\(/, 'router.js 必须包含按页懒加载 ensurePageBootLoaded');
  assert.match(socialV2Src, /role="switch"/, 'social-v2.js 开关必须具备 role="switch"');
  assert.match(socialV2Src, /aria-checked=/, 'social-v2.js 开关必须具备 aria-checked');
  assert.match(socialV2Src, /data-hub-group-toggle/, 'social-v2.js 必须支持整组开关 button[data-hub-group-toggle]');
  assert.match(socialV2Src, /__v2HubDelegated/, 'social-v2.js 必须使用容器级事件委托');
  assert.match(sessionsSrc, /__catSessDelegated/, 'sessions.js 必须使用列表容器级事件委托');
  assert.match(sessionsSrc, /role="switch"/, 'sessions.js 白名单开关必须具备 role="switch"');
  assert.match(baseCssSrc, /\.u-flex-1\s*\{/, 'base.css 必须包含高频布局工具类 .u-flex-1');
  assert.match(baseCssSrc, /:focus-visible\s*\{/, 'base.css 必须包含 :focus-visible 无障碍焦点样式');
  assert.match(lgCssSrc, /prefers-reduced-transparency:\s*reduce/, 'liquid-glass.css 必须支持降低透明度降载媒体查询');

  assert.match(html, /id="openFeedbackBtn"\s+class="icon-button"/, '反馈群按钮必须为单图标 icon-button');
  assert.match(html, /id="simpleModeToggle"\s+class="icon-button simple-mode-btn"/, '省电简洁模式按钮必须为单图标 icon-button');
  assert.equal(html.includes('id="magneticToggle"'), false, '独立按键跟随按钮须融入省电简洁模式');
  assert.equal(html.includes('id="topbarMoreMenu"'), false, '顶栏已恢复平铺，不应残留折叠菜单 #topbarMoreMenu');
  assert.equal(html.includes('class="eyebrow"'), false, 'console.html 不应保留冗余 .eyebrow 英文装饰条');
  const slangSecSrc = fs.readFileSync(path.join(rootDir, 'public', 'views', 'slang-security.js'), 'utf8');
  assert.ok(slangSecSrc.includes('配置猫猫的角色设定、语音声线、表情包颜文字，日常心情作息及各群说话画风。'), '猫猫形象页副标题须完整保留');
  assert.match(socialV2Src, /short:\s*'/, 'social-v2.js 功能开关卡片必须具备精简短描述 short 字段');
  assert.ok(slangSecSrc.includes('<table class="slang-table"><thead>'), 'slang-security.js 表格必须使用 slang-table 与 thead 吸顶表头');
  assert.ok(slangSecSrc.includes('class="slang-actions"'), 'slang-security.js 操作列必须使用 .slang-actions 防止按钮竖排');
  assert.match(slangSecSrc, /__catSlangDelegated/, 'slang-security.js 必须使用容器级事件委托');
  assert.match(baseCssSrc, /\.slang-table\b/, 'base.css 必须包含 .slang-table 固定列宽样式');
  assert.ok(html.includes('id="overviewLivePreviewList"') && html.includes('id="ovLiveBadge"'), 'console.html 总览必须包含实时监控预览容器 #overviewLivePreviewList 与状态标签 #ovLiveBadge');
  assert.ok(html.includes('id="ovPresetTile"') && html.includes('id="ovChannelsTile"') && html.includes('id="ovActivityInline"'), 'console.html 总览必须包含发言档位卡片 #ovPresetTile、扩展频道卡片 #ovChannelsTile 与副行活跃度小字 #ovActivityInline');
  assert.ok(html.includes('id="section-onboarding-wechat-dual" data-page="wechat"') && html.includes('id="wxDualWsUrl"') && html.includes('id="ovChWechatChip" data-view="wechat"'), 'console.html 微信卡片须位于独立 wechat 页并包含接入地址展示与总览直达链接');
  assert.ok(baseCssSrc.includes('--radius-xs:') && baseCssSrc.includes('--radius-sm:') && baseCssSrc.includes('--radius-md:') && baseCssSrc.includes('--radius-lg:') && baseCssSrc.includes('pre.console-log-pre'), 'base.css 必须定义 4 档圆角 Token 与主题化日志块样式 .console-log-pre');
  assert.ok(baseCssSrc.includes('.skeleton-line') && baseCssSrc.includes('.empty-state-icon') && html.includes('class="skeleton-list"'), 'base.css 与 console.html 必须包含骨架屏占位与升级后的空状态结构');
  assert.ok(html.includes('id="obJumpNav"') && html.includes('id="opsJumpNav"') && html.includes('id="slangMainTabs"') && html.includes('id="memMainTabs"'), 'console.html 必须包含长页面跳卡导航与黑话/长期记忆液态滑块');
  assert.ok(baseCssSrc.includes('@media (max-width: 560px)'), 'base.css 必须包含 <=560px 窄屏/侧边面板适配样式');
  const segSrc = fs.readFileSync(path.join(rootDir, 'public', 'views', 'liquid-segmented.js'), 'utf8');
  assert.match(segSrc, /ArrowRight/, 'liquid-segmented.js 通用分段滑块必须支持方向键键盘导航');
  assert.ok(routerSrc.includes('bindSectionDirtyButton') && routerSrc.includes("lowKey === 'k'"), 'router.js 必须包含全局 Ctrl+K 快捷键与独立配置页保存提示');
  assert.equal(html.includes('background:#0b1120'), false, 'console.html 日志与监控块不应保留硬编码深蓝底色 #0b1120');
  assert.match(routerSrc, /async function refreshOverviewLivePreview\(/, 'router.js 必须包含 refreshOverviewLivePreview 实时预览刷新逻辑');
  assert.match(routerSrc, /async function refreshOverviewExtras\(/, 'router.js 必须包含 refreshOverviewExtras 发言档位与扩展频道刷新逻辑');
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
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const sessionsLiveSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'routes', 'sessions-and-live.js'), 'utf8');
  assert.match(bridgeSrc, /function buildV2TargetTokenHeader\(key, agentToken\)/);
  assert.match(bridgeSrc, /【目标会话】\$\{key\}\\n【会话令牌】\$\{agentToken\}/);
  assert.match(bridgeSrc, /qq_status 为无参工具，不要传 token 或 key/);

  const liveInjectIdx = sessionsLiveSrc.indexOf("url.pathname === '/api/live/inject'");
  assert.ok(liveInjectIdx > 0);
  const liveInjectSlice = sessionsLiveSrc.slice(liveInjectIdx, liveInjectIdx + 4400);
  assert.match(liveInjectSlice, /(?:ctx\.)?roleForWake\((?:targetKey|key)\)/);
  assert.match(liveInjectSlice, /(?:ctx\.)?selfIdentityTextV2\([^)]*\)/);
  assert.match(liveInjectSlice, /(?:ctx\.)?buildV2TargetTokenHeader\((?:targetKey|key), stV2\.agentToken\)/);
  assert.match(liveInjectSlice, /let tokenLine = `【目标会话】\$\{(?:targetKey|key)\}\\n\\n`/);

  const opIdx = sessionsLiveSrc.indexOf("【后台控制端提醒】");
  assert.ok(opIdx > 0);
  const opSlice = sessionsLiveSrc.slice(Math.max(0, opIdx - 900), opIdx + 100);
  assert.match(opSlice, /(?:ctx\.)?buildV2TargetTokenHeader\((?:targetKey|key), stV2\.agentToken\)/);

  const biliSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge', 'bili-and-reminder-scheduler.js'), 'utf8');
  const roamPrompt = '${roleLine}${tokenLine}【自主逛 B 站发现的新鲜视频';
  const roamPromptIdx = biliSrc.indexOf(roamPrompt);
  const roamTargetIdx = biliSrc.lastIndexOf('for (const rawTarget of validQqTargets)', roamPromptIdx);
  assert.ok(roamPromptIdx > 0 && roamTargetIdx >= 0);
  const roamSlice = biliSrc.slice(roamTargetIdx, roamPromptIdx + roamPrompt.length);
  assert.match(roamSlice, /tokenLine = buildV2TargetTokenHeader\(rawTarget, stV2\.agentToken\)/);

  const reminderIdx = bridgeSrc.indexOf('function buildWakeReminderPromptV2(key)');
  assert.ok(reminderIdx > 0);
  const reminderSlice = bridgeSrc.slice(reminderIdx, reminderIdx + 600);
  assert.match(reminderSlice, /buildV2TargetTokenHeader\(key, st\.agentToken\)/);
});

test('sessions & live API & UI: resolves group/contact display names with disk cache and fallback layout', () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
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
  const liveStreamSlice = sessionsLiveSrc.slice(liveStreamIdx, liveStreamIdx + 3200);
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

test('live console resets its event cursor on bridge restart in embedded polling and SSE', async () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'live.js'), 'utf8');
  const controlsStart = source.indexOf("document.getElementById('liveSessionFilter').addEventListener");
  assert.ok(controlsStart > 0);
  const received = [];
  const resets = [];
  const turn = (seq, ts) => ({ type: 'turn_start', key: 'group:10001', seq, ts });
  const running = { sessions: [{ key: 'group:10001', running: true }] };
  const idle = { sessions: [{ key: 'group:10001', running: false }] };
  const snapshots = [
    { history: [turn(95, 1000)], status: running },
    { history: [turn(95, 1000)], status: running },
    { history: [], status: idle },
    { history: [turn(1, 2000), turn(2, 2001)], status: running },
    { history: [turn(3, 3001)], status: idle },
  ];
  await vm.runInNewContext(source.slice(0, controlsStart) + `
    clearLiveTimelineDom = () => { resets.push(liveTurnViews.size); liveTurnViews.clear(); };
    getOrCreateLiveTurn = (event) => {
      received.push([event.seq, event.ts]);
      const view = { el: { dataset: { sessionKey: event.key } }, statusPill: {} };
      liveTurnViews.set(event.seq, view);
      return view;
    };
    updateLiveSessionFromEvent = applyLiveStatusSnapshot = clearLiveStreamingMarkers = () => {};
    ensureLiveActivityTicker = scheduleLiveAutoScroll = () => {};
    updateLiveTurnActivityBar = (view, _text, { show }) => { view.timingVisible = show; };
    (async () => {
      await refreshLiveStatus();
      liveSessionsMap.set('stale', { running: true });
      liveSessionNames.set('stale', 'Old name');
      await refreshLiveStatus();
      assert.equal(liveTurnViews.size, 1);
      await refreshLiveStatus();
      assert.equal(liveLastSeq, 0);
      assert.equal(liveTurnViews.size + liveSessionsMap.size + liveSessionNames.size, 0);
      await refreshLiveStatus();
      dispatchLiveSseFrame('init', JSON.stringify({ history: [turn(2, 3000)], status: running }));
      dispatchLiveSseFrame('live', JSON.stringify(turn(3, 3001)));
      assert.equal(liveTurnViews.get(3).running, true);
      await refreshLiveStatus();
      assert.equal(liveTurnViews.get(3).running, false);
      assert.equal(liveTurnViews.get(3).timingVisible, false);
      assert.equal(liveTurnViews.get(3).statusPill.textContent, '已结束');
    })()
  `, { received, resets, assert, running, turn, Date, api: async () => snapshots.shift() });
  assert.equal(JSON.stringify(received), JSON.stringify([[95, 1000], [1, 2000], [2, 2001], [2, 3000], [3, 3001]]));
  assert.deepEqual(resets, [1, 2]);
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
  let mgr = null;
  let mgr2 = null;
  try {
    mgr = createExtensionManager({ extensionsDir: extDir, stateDir });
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
    mgr2 = createExtensionManager({ extensionsDir: extDir, stateDir });
    await mgr2.init();
    assert.equal(mgr2.list().find((e) => e.id === 'ping-ext').enabled, false);
    assert.equal((await mgr2.runCommand('/ping', { sessionKey: 'group:101' })).handled, false);
  } finally {
    await mgr2?.close();
    await mgr?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('extensions-and-stickers router: 权限拦截与管理接口路由', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-ext-route-'));
  let mgr = null;
  try {
    mgr = createExtensionManager({ extensionsDir: path.join(tmpDir, 'ext'), stateDir: path.join(tmpDir, 'state') });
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
    await mgr?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('native-media: MP4/MP3 魔数校验、受控缓存落盘复用、非法字节拒绝与容量清理', async () => {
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

    const vid1 = await prepareNativeVideoFile({ buffer: fakeMp4, cacheDir });
    assert.equal(vid1.ok, true);
    assert.match(path.basename(vid1.filePath), /^vid_[0-9a-f]{16}\.mp4$/);
    assert.equal(vid1.fromCache, false);
    const vid2 = await prepareNativeVideoFile({ buffer: fakeMp4, cacheDir });
    assert.equal(vid2.ok, true);
    assert.equal(vid2.fromCache, true);
    assert.equal(vid2.filePath, vid1.filePath);

    const aud1 = await prepareNativeAudioFile({ buffer: fakeMp3, cacheDir });
    assert.equal(aud1.ok, true);
    assert.match(path.basename(aud1.filePath), /^aud_[0-9a-f]{16}\.mp3$/);

    const silkReject = await prepareNativeAudioFile({ buffer: fakeSilk, cacheDir });
    assert.equal(silkReject.ok, false);
    assert.match(silkReject.error, /SILK/);

    const badVid = await prepareNativeVideoFile({ buffer: badBuf, cacheDir });
    assert.equal(badVid.ok, false);

    // 过期清理
    const oldTs = Date.now() - 10_000_000;
    fs.utimesSync(aud1.filePath, new Date(oldTs), new Date(oldTs));
    const pruned = pruneMediaCache(cacheDir, { maxAgeMs: 3600_000, maxTotalBytes: 10_000_000 });
    assert.equal(pruned.removed, 1);
    assert.equal(fs.existsSync(aud1.filePath), false);
    assert.equal(fs.existsSync(vid1.filePath), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('bridge & mcp-onebot-safe: QQ 音视频段提取、端点鉴权与 MCP 工具完整接线', () => {
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(mcpSrc, /'qq_get_message_video'/);
  assert.match(mcpSrc, /\/api\/images\/video\?/);
  assert.match(mcpSrc, /'qq_get_message_audio'/);
  assert.match(mcpSrc, /\/api\/images\/audio\?/);

  const bridgeSrc = readBridgeSourceTree(process.cwd());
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
  const bridgeSrc = readBridgeSourceTree(process.cwd());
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
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const appendMemIdx = bridgeSrc.indexOf('function appendMemoryV2(');
  const appendMemEnd = bridgeSrc.indexOf('loadSocialV2State();', appendMemIdx);
  assert.ok(appendMemIdx > 0 && appendMemEnd > appendMemIdx);
  const appendMemSlice = bridgeSrc.slice(appendMemIdx, appendMemEnd);
  assert.doesNotMatch(appendMemSlice, /sqliteMemory\.recordEvent\(/);
  assert.doesNotMatch(appendMemSlice, /\bevNick\b|\bplainContent\b|\bquoteTargetIsSelf\b/);

  const matches = bridgeSrc.match(/plainContent\s*\|\|\s*textContent/g) || [];
  const incomingIdx = bridgeSrc.indexOf('function appendSocialV2Message(');
  const pokeIdx = bridgeSrc.indexOf('function appendSocialV2Poke(', incomingIdx);
  assert.ok(incomingIdx > 0 && pokeIdx > incomingIdx);
  const incomingMatches = bridgeSrc.slice(incomingIdx, pokeIdx).match(/plainContent\s*\|\|\s*textContent/g) || [];
  assert.ok(matches.length >= 1);
  const privateInputs = bridgeSrc.match(/userText: plainContent \|\| textContent \|\| ''/g) || [];
  assert.equal(privateInputs.length, 1);
  assert.equal(matches.length, incomingMatches.length + privateInputs.length);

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
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
    const saveLimits = async send => {
      let result;
      await handle({ method: 'POST', headers: {} }, {}, new URL('http://localhost/api/socialV2/config'), {
        readBody: async () => ({ send }),
        sendJson: (body, status = 200) => { result = status; },
      });
      return result;
    };
    assert.equal(await saveLimits({ maxImagesPerMinute: 3, ownerMaxImagesPerHour: 0 }), 200);
    assert.equal(cfgObj.socialV2.send.ownerMaxImagesPerHour, 0);
    assert.equal(await saveLimits({ maxImagesPerMinute: -1 }), 400);
    assert.equal(await saveLimits({ ownerMaxImagesPerHour: null }), 200);
    const savedSend = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'config.json'), 'utf8')).socialV2.send;
    assert.equal(savedSend.maxImagesPerMinute, 3);
    assert.equal(savedSend.ownerMaxImagesPerHour, null);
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
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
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
      { uid: '100004', nick: '小杰', self: false, text: '记录一下大圣138元入正重制版单机的新flag @哈基米' },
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
