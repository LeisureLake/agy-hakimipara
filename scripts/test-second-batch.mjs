// 第二批核心能力单测：三维细粒度权限矩阵、沉默轮旁路判官与 SQLite 分层记忆 + 夜间 Sleep 整理。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { createSilenceJudge } from '../src/silence-judge.js';
import { createSqliteMemoryEngine, passesMemoryQualityGate } from '../src/memory-sqlite.js';
import { buildMcpConsoleHtml, getConsoleUiHash } from '../src/mcp-console-app.js';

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

test('Web UI 模块化拆分：14 个 public/views/*.js 语法完整、console.html 引用齐全且 MCP 单文件内联打包兼容', () => {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const expectedViews = [
    'core.js', 'persona.js', 'models.js', 'sessions.js', 'social-v2.js',
    'slang-security.js', 'router.js', 'usage.js', 'live.js', 'onboarding.js',
    'memory.js', 'updater-shared.js', 'bilibili.js', 'liquid-glass.js',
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
