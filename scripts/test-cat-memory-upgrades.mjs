/**
 * v3.4.2 猫的记忆系统专项回归与架构升级测试 (scripts/test-cat-memory-upgrades.mjs)
 *
 * 覆盖「猫的记忆」架构的 6 大核心能力 + 7 项深度审计边界修复：
 * 1. Intl.Segmenter 零依赖词级分词 + CJK 二元兜底（消除单字误撞如「新车 -> 车站」「手机 -> 飞机/机械」）
 * 2. 低信息量闲聊门控 (<0.1ms 短路) + 稀有度证据饱和门槛 C（有 query 无证据命中时禁止凑数 recentRows）
 * 3. 同 fact_key 即时新替旧（Supersede + superseded_by 追踪链）+ sanitizeCanonicalFactKey + 一键撤销回滚 undoSupersedeFact
 * 4. 猫的记忆白盒召回诊断器 explainRecall（含群聊视角私聊事实物理脱敏掩码）
 * 5. 猫的记忆 Sleep 增量水位账本 (memory_watermarks) + 失败锁游标入 DLQ + 重放推进水位 + 每日纪要日记 Wiki
 * 6. <lookup type="memory|wiki"/> 解锁永久不注入卡与渐进式全景档案目录 + 2D 记忆星图路由及私聊隐私隔离
 * 7. v3.4.2 边界审计回归：跨前缀 qq:group/group 去重与取代、fact_key 写入 FTS 索引、explainRecall 无稀释/空查询裁决、按群检索 overview、私聊单用户星图隔离及前端 DLQ 引用回归
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

import {
  passesMemoryQueryGate,
  rankByBm25,
  tokenizeDetailed,
} from '../src/bm25-search.js';
import { createSharedMemoryStore, normalizeSharedMemoryConfig } from '../src/shared-memory.js';
import { createSqliteMemoryEngine, MEMORY_SCHEMA_VERSION } from '../src/memory-sqlite.js';
import { parseV2FastEnvelope, executeHostLookup } from '../src/v2-hybrid-speedup.js';
import { createSemanticAuxClient, normalizeSemanticAuxConfig, maskSemanticAuxConfig, sanitizeCanonicalFactKey } from '../src/semantic-backend.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';

function makeTempDir(prefix = 'hakimi-cat-memory-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. Word-level Intl.Segmenter BM25 eliminates single-char collisions while preserving compound CJK hits', () => {
  const stationTokens = tokenizeDetailed('小王每天早上在车站等公交上班').tokens;
  assert.equal(stationTokens.includes('车'), false, '多字词「车站」内部不应拆出孤立单字「车」');
  const phoneTokens = tokenizeDetailed('想换个新手机').tokens;
  assert.equal(phoneTokens.includes('机'), false, '多字词「手机」内部不应拆出孤立单字「机」');

  const docs = [
    { id: 'bus', text: '小王每天早上在车站等公交上班' },
    { id: 'plane', text: '小李下午要坐飞机去深圳出差' },
    { id: 'mech', text: '阿杰刚买了一把客制化机械键盘' },
    { id: 'cilantro', text: '阿杰吃香菜过敏，点火锅千万别放香菜' },
    { id: 'starrail', text: '群友约好周末一起去看星穹铁道演唱会' },
  ];

  // 「买了新车」绝不能因为「车」字误撞「车站等公交」
  const carHits = rankByBm25(docs, '我刚买了新车', { getText: (d) => d.text, minEvidenceC: 0.25 });
  assert.equal(carHits.some((h) => h.item.id === 'bus'), false, '「买了新车」不应误召回「车站等公交」');

  // 「换个新手机」绝不能因为「机」字误撞「坐飞机」或「机械键盘」
  const phoneHits = rankByBm25(docs, '想换个新手机有什么推荐', { getText: (d) => d.text, minEvidenceC: 0.25 });
  assert.equal(phoneHits.some((h) => h.item.id === 'plane'), false, '「新手机」不应误召回「坐飞机」');
  assert.equal(phoneHits.some((h) => h.item.id === 'mech'), false, '「新手机」不应误召回「机械键盘」');

  // 复合词与专有名词二元兜底保持高召回
  const cilantroHits = rankByBm25(docs, '谁不吃香菜来着', { getText: (d) => d.text, minEvidenceC: 0.25 });
  assert.equal(cilantroHits[0]?.item.id, 'cilantro');
  assert.ok(cilantroHits[0]?.evidenceC >= 0.25);

  const srHits = rankByBm25(docs, '星穹铁道活动什么时候', { getText: (d) => d.text, minEvidenceC: 0.25 });
  assert.equal(srHits[0]?.item.id, 'starrail');

  // 闲聊门控校验
  assert.equal(passesMemoryQueryGate('早上好呀大家'), false);
  assert.equal(passesMemoryQueryGate('晚安喵'), false);
  assert.equal(passesMemoryQueryGate('哈哈哈哈666'), false);
  assert.equal(passesMemoryQueryGate('嗯嗯好的'), false);
  assert.equal(passesMemoryQueryGate('你记得我用什么键盘吗'), true);
  assert.equal(passesMemoryQueryGate('TypeScript'), true);
});

test('2. Chitchat Gate & Evidence Saturation Gate C prevent unrelated padding in shared-memory and memory-sqlite (<2.5ms/call)', () => {
  const tmpDir = makeTempDir('hakimi-gate-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    assert.equal(mem.getSchemaVersion(), MEMORY_SCHEMA_VERSION);

    // 共享记忆门控测试
    const sharedFile = path.join(tmpDir, 'shared-memory.json');
    const shared = createSharedMemoryStore({
      filePath: sharedFile,
      getConfig: () => normalizeSharedMemoryConfig({ enabled: true, maxEntries: 30, promptInjectMax: 10 }),
    });
    shared.upsert({
      content: '主人是重度美式咖啡爱好者（常驻置顶）',
      visibility: 'public',
      category: 'preference',
      source: 'desktop',
      pinned: true,
      canWriteOwner: true,
    });
    shared.upsert({
      content: '上周三在群里聊过黑神话悟空配装',
      visibility: 'public',
      category: 'group_fun',
      source: 'desktop',
      pinned: false,
      canWriteOwner: true,
    });

    const greetShared = shared.buildPromptInjection({ isOwnerSession: false, isGroupSession: true, contextQuery: '早上好呀大家' });
    assert.match(greetShared, /美式咖啡/);
    assert.doesNotMatch(greetShared, /黑神话悟空/, '闲聊问候应短路非置顶共享记忆');

    const unrelatedShared = shared.buildPromptInjection({ isOwnerSession: false, isGroupSession: true, contextQuery: '今天量子物理课作业好难写' });
    assert.match(unrelatedShared, /美式咖啡/);
    assert.doesNotMatch(unrelatedShared, /黑神话悟空/, '无证据命中时不应把无关非置顶共享记忆硬塞进提示词');

    const hitShared = shared.buildPromptInjection({ isOwnerSession: false, isGroupSession: true, contextQuery: '黑神话悟空怎么配装' });
    assert.match(hitShared, /黑神话悟空/);

    // SQLite 分层记忆门控测试
    mem.upsertProfile({
      groupId: '10086',
      userId: '2001',
      nickname: '阿杰',
      relation: '常聊硬件的熟人',
      summary: '偏爱客制化外设与FPS游戏的后端工程师',
      affinity: 35,
    });
    mem.addFact({
      scope: 'group:10086',
      category: '群规',
      content: '本群禁止剧透新番核心反转剧情（置顶铁律）',
      importance: 5,
    });
    mem.addFact({
      scope: 'group:10086',
      category: '技术',
      ownerUid: '2001',
      content: '阿杰在公司主力使用静电容键盘写 Go 服务',
      importance: 4,
    });
    mem.addFact({
      scope: 'group:10086',
      category: '生活',
      ownerUid: '2001',
      content: '阿杰周末喜欢在家用摩卡壶煮深烘咖啡',
      importance: 4,
    });

    // 1) 纯闲聊短句：L1 仅保留 ★5 置顶核心，但 L2 发言人画像依然保留
    const chitchatInj = mem.buildPromptInjection({
      scope: 'group:10086',
      speakerId: '2001',
      query: '哈哈哈哈早安呀',
    });
    assert.match(chitchatInj, /禁止剧透新番/);
    assert.match(chitchatInj, /\[画像\] 阿杰/);
    assert.doesNotMatch(chitchatInj, /静电容键盘/, '闲聊短句不应注入无关 L1 事实');
    assert.doesNotMatch(chitchatInj, /摩卡壶/, '闲聊短句不应注入无关 L1 事实');

    // 2) 有实质话题但库内无相关证据：绝不用 recentRows 硬凑 Top 4
    const unrelatedFacts = mem.recall({
      scope: 'group:10086',
      ownerUid: '2001',
      query: '下周高数微积分期末考试怎么复习',
      limit: 4,
    });
    assert.equal(unrelatedFacts.length, 1);
    assert.match(unrelatedFacts[0].content, /禁止剧透新番/);

    // 3) 话题命中：精准召回对应事实
    const hitFacts = mem.recall({
      scope: 'group:10086',
      ownerUid: '2001',
      query: '你们写代码用什么键盘手感最好',
      limit: 4,
    });
    assert.ok(hitFacts.some((f) => f.content.includes('静电容键盘')));

    // 4) 热路径延迟基准：补足 80 条事实后连续 100 次 recall 平均耗时 < 2.5ms
    for (let i = 0; i < 75; i += 1) {
      mem.addFact({
        scope: 'group:10086',
        category: '事件',
        content: `历史测试背景记忆条目编号第 ${i + 10} 号记录讨论数码与编程日常`,
        importance: 3,
      });
    }
    const t0 = performance.now();
    for (let i = 0; i < 50; i += 1) {
      mem.recall({ scope: 'group:10086', query: '早上好呀大家', limit: 4 });
      mem.recall({ scope: 'group:10086', query: '推荐一款写代码好用的键盘', limit: 4 });
    }
    const avgMs = (performance.now() - t0) / 100;
    assert.ok(avgMs < 2.5, `热路径 recall 平均耗时应远低于 2.5ms，实测 ${avgMs.toFixed(3)}ms`);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. Same-fact_key immediate Supersede + sanitizeCanonicalFactKey + one-click undoSupersedeFact rollback', async () => {
  assert.equal(sanitizeCanonicalFactKey('外设.键盘=青轴'), '外设.键盘');
  assert.equal(sanitizeCanonicalFactKey('外设.键盘.静电容'), '外设.键盘');
  assert.equal(sanitizeCanonicalFactKey('居住.城市:上海'), '居住.城市');
  assert.equal(sanitizeCanonicalFactKey('居住城市'), '居住城市');
  assert.equal(sanitizeCanonicalFactKey('这是一整句带空格和标点的错误键名，不能保留'), '');

  const tmpDir = makeTempDir('hakimi-supersede-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const oldKeyboard = mem.addFact({
      scope: 'group:20001',
      category: '技术',
      factKey: '外设.键盘',
      ownerUid: '3001',
      content: '小夏目前主力使用青轴机械键盘打字',
      importance: 4,
      source: 'agent',
    });
    assert.equal(oldKeyboard.ok, true);

    // 同 owner + 同 factKey 新状态写入（Agent / Sleep / autoSupersede）：当场软归档旧条，零冲突积压
    const newKeyboard = mem.addFact({
      scope: 'group:20001',
      category: '技术',
      factKey: '外设.键盘',
      ownerUid: '3001',
      content: '小夏已经把主力键盘换成了 HHKB 静电容键盘',
      importance: 4,
      source: 'agent',
    });
    assert.equal(newKeyboard.ok, true);
    assert.equal(newKeyboard.conflictCreated, false);
    assert.deepEqual(newKeyboard.supersededIds, [oldKeyboard.id]);

    const recalledAfterSupersede = mem.recall({ scope: 'group:20001', query: '小夏用什么键盘', limit: 5 });
    assert.equal(recalledAfterSupersede.some((f) => f.id === newKeyboard.id), true);
    assert.equal(recalledAfterSupersede.some((f) => f.id === oldKeyboard.id), false);

    const groupDet = mem.getGroupDetail('group:20001');
    const archivedOld = groupDet.archivedFacts.find((f) => f.id === oldKeyboard.id);
    assert.ok(archivedOld);
    assert.equal(Number(archivedOld.superseded_by), newKeyboard.id);

    // 通过 HTTP 路由测试一键撤销取代 (/api/memory-v2/fact-undo-supersede)
    const route = createMemoryV2Routes({
      getCfg: () => ({}),
      sqliteMemory: mem,
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map() }),
      sanitizeDisplayName: (s) => String(s || ''),
    });
    let undoResp = null;
    await route(
      { method: 'POST', headers: {} },
      {},
      new URL('/api/memory-v2/fact-undo-supersede', 'https://example.invalid'),
      { readBody: async () => ({ id: oldKeyboard.id }), sendJson: (obj) => { undoResp = obj; } },
    );
    assert.equal(undoResp?.ok, true);
    assert.equal(undoResp?.restoredId, oldKeyboard.id);
    assert.equal(undoResp?.archivedSuccessorId, newKeyboard.id);
    assert.equal(undoResp?.archivedSuccessor, true);

    // 撤销后旧记忆复活、误取代的新记忆归档
    const recalledAfterUndo = mem.recall({ scope: 'group:20001', query: '小夏用什么键盘', limit: 5 });
    assert.equal(recalledAfterUndo.some((f) => f.id === oldKeyboard.id), true);
    assert.equal(recalledAfterUndo.some((f) => f.id === newKeyboard.id), false);

    // 兼容性保障：未显式开 autoSupersede 的裸手动调用仍走冲突裁决队列
    mem.addFact({ scope: 'group:20001', factKey: '居住城市', ownerUid: '3002', content: '老K目前住在广州天河' });
    const manualSecond = mem.addFact({ scope: 'group:20001', factKey: '居住城市', ownerUid: '3002', content: '老K目前住在深圳南山' });
    assert.equal(manualSecond.conflictCreated, true);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. White-box explainRecall reports exact selection/rejection reasons and masks private DM secrets in group diagnostics', async () => {
  const tmpDir = makeTempDir('hakimi-explain-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const core = mem.addFact({
      scope: 'group:40001',
      category: '群规',
      content: '每周五晚九点固定组织群内自定义水友赛',
      importance: 5,
    });
    const oldSup = mem.addFact({
      scope: 'group:40001',
      category: '技术',
      factKey: '主力.编辑器',
      ownerUid: '5001',
      content: '阿凛以前用 WebStorm 写前端项目',
      importance: 4,
      autoSupersede: true,
    });
    const activeHit = mem.addFact({
      scope: 'group:40001',
      category: '技术',
      factKey: '主力.编辑器',
      ownerUid: '5001',
      content: '阿凛现在主力使用 Cursor 与 Neovim 写前端项目',
      importance: 4,
      autoSupersede: true,
    });
    const permCard = mem.addFact({
      scope: 'group:40001',
      category: '设定',
      ownerUid: '5001',
      noInject: true,
      content: '阿凛的个人博客归档域名与前端作品集索引卡',
      importance: 4,
    });
    const dmSecret = mem.addFact({
      scope: 'private:5001',
      category: '隐私',
      ownerUid: '5001',
      visibility: 'dm',
      content: '阿凛正在悄悄准备跳槽面试前端架构师岗位_绝密私聊内容',
      importance: 5,
    });
    const unrelated = mem.addFact({
      scope: 'group:40001',
      category: '喜好',
      ownerUid: '5001',
      content: '夏天下午喜欢去公园池塘看荷花喝杨枝甘露',
      importance: 3,
    });

    const groupExp = mem.explainRecall({
      scope: 'group:40001',
      speakerId: '5001',
      query: '阿凛平时写前端用什么编辑器',
      limit: 4,
      includeDm: false,
    });
    assert.equal(groupExp.ok, true);
    assert.equal(groupExp.gatedByChitchat, false);

    const selMap = new Map(groupExp.selected.map((x) => [x.id, x]));
    const rejMap = new Map(groupExp.rejected.map((x) => [x.id, x]));

    assert.equal(selMap.get(activeHit.id)?.reasonCode, 'evidence_hit');
    assert.ok((selMap.get(activeHit.id)?.evidenceC || 0) >= 0.25);
    assert.equal(selMap.get(core.id)?.reasonCode, 'pinned_core');

    assert.equal(rejMap.get(oldSup.id)?.reasonCode, 'superseded');
    assert.equal(rejMap.get(permCard.id)?.reasonCode, 'no_inject_card');
    assert.equal(rejMap.get(unrelated.id)?.reasonCode, 'zero_overlap');

    // 关键隐私断言：群聊白盒诊断必须识别出 dm_isolated，且正文严格脱敏不暴露私聊原文！
    const dmRej = rejMap.get(dmSecret.id);
    assert.ok(dmRej, '群聊诊断应列出该说话人被隐私墙拦截的私聊条目编号');
    assert.equal(dmRej.reasonCode, 'dm_isolated');
    assert.doesNotMatch(dmRej.content, /跳槽面试/, '群聊白盒诊断严禁泄露私聊原文');

    // 私聊诊断视角下则可正常入选私聊专属事实
    const route = createMemoryV2Routes({
      getCfg: () => ({}),
      sqliteMemory: mem,
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map() }),
      sanitizeDisplayName: (s) => String(s || ''),
    });
    let prevOut = null;
    await route(
      { method: 'GET', headers: {} },
      {},
      new URL('/api/memory-v2/preview?scope=group:40001&speakerId=5001&query=%E5%89%8D%E7%AB%AF%E9%9D%A2%E8%AF%95&mode=both', 'https://example.invalid'),
      { readBody: async () => ({}), sendJson: (obj) => { prevOut = obj; } },
    );
    assert.equal(prevOut?.ok, true);
    assert.doesNotMatch(prevOut.groupPrompt, /跳槽面试/);
    assert.match(prevOut.dmPrompt, /跳槽面试/);
    assert.ok(prevOut.groupExplain?.ok);
    assert.ok(prevOut.dmExplain?.ok);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Incremental Sleep memory_watermarks advance per slice, hold cursor on DLQ failure, advance on replay, and write daily diary Wiki', async () => {
  const tmpDir = makeTempDir('hakimi-watermarks-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    const baseTs = Date.now() - 3600_000;
    for (let i = 1; i <= 30; i += 1) {
      mem.recordEvent({
        scope: 'group:60001',
        groupId: '60001',
        userId: '7001',
        nickname: '小雨',
        text: `第 ${i} 条增量消息：讨论周末露营装备与手冲咖啡豆风味`,
        isSelf: false,
        ts: baseTs + i * 1000,
      });
    }

    // 第 1 次 Sleep（每批 15 条，单次最多跑 1 批）：水位应精确推进到第 15 条，剩余 15 条待消化
    let callCount = 0;
    const res1 = await mem.runSleepConsolidationAsync({
      nowMs: baseTs + 40_000,
      batchSize: 15,
      maxBatchesPerScope: 1,
      llmConsolidate: async ({ scope, events }) => {
        callCount += 1;
        assert.equal(scope, 'group:60001');
        assert.equal(events.length, 15);
        return {
          summary: '上半场大家敲定了周末露营带手冲壶与埃塞水洗豆',
          facts: [
            { category: '喜好', factKey: '饮品.咖啡豆', ownerUid: '7001', content: '小雨露营偏爱带埃塞俄比亚水洗咖啡豆', importance: 4 },
          ],
        };
      },
    });
    assert.equal(callCount, 1);
    assert.equal(res1.watermarkBatchesAdvanced, 1);
    assert.ok(res1.diariesUpdated >= 1);

    const wm1 = mem.getWatermark('group:60001');
    assert.ok(wm1);
    assert.equal(wm1.lastEventId, 15);
    const wmList1 = mem.listWatermarks();
    assert.equal(wmList1[0].pendingEvents, 15);

    // 第 2 次 Sleep 模拟上游模型网关超时：水位必须死锁在 #15 不丢消息，且自动入队 DLQ 携带 maxEventId=30
    const resFail = await mem.runSleepConsolidationAsync({
      nowMs: baseTs + 50_000,
      batchSize: 15,
      maxBatchesPerScope: 1,
      llmConsolidate: async () => {
        throw new Error('gateway_504_timeout');
      },
    });
    assert.equal(resFail.dlqEnqueued, 1);
    assert.equal(mem.getWatermark('group:60001').lastEventId, 15, 'LLM 失败时严禁跨过失败批次推进水位');

    // 重放 DLQ：成功消化第 16..30 条并将水位推进至 #30，pendingEvents 清零
    const replayRes = await mem.replayAllPendingDlq({
      nowMs: baseTs + 60_000,
      llmConsolidate: async ({ events }) => {
        assert.equal(events.length, 15);
        assert.match(events[0].text, /第 16 条/);
        return {
          summary: '下半场确认周六早上八点集合出发露营',
          facts: [
            { category: '事件', content: '群友约定周六早八点集合去山谷露营', importance: 4 },
          ],
        };
      },
    });
    assert.equal(replayRes.replayed, 1);
    assert.equal(mem.getWatermark('group:60001').lastEventId, 30);
    assert.equal(mem.listWatermarks()[0].pendingEvents, 0);

    const diaries = mem.listWikiPages({ scope: 'qq:group:60001', kind: 'diary' });
    assert.equal(diaries.length, 1, '带 qq: 前缀也应无缝查出当日群聊纪要日记');
    assert.match(diaries[0].markdown, /上半场大家敲定了周末露营/);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. Progressive <lookup/> unlocks no_inject=1 permanent cards & archive index, and Star-Map enforces DM privacy', async () => {
  const tmpDir = makeTempDir('hakimi-starmap-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  try {
    mem.upsertProfile({
      groupId: '80001',
      userId: '9001',
      nickname: '阿杰',
      tags: ['Minecraft', '露营'],
      summary: '群内联机服服主',
      affinity: 52,
    });
    mem.upsertProfile({
      groupId: '80001',
      userId: '9002',
      nickname: '小夏',
      tags: ['Minecraft', '摄影'],
      summary: '建筑党玩家',
      affinity: 44,
    });
    mem.upsertRelation({
      scope: 'group:80001',
      ownerUid: '9001',
      targetUid: '9002',
      targetName: '小夏',
      relation: 'MC联机搭子',
    });
    mem.addFact({
      scope: 'group:80001',
      category: '设定',
      factKey: '联机.地址',
      noInject: true,
      content: '本群 Minecraft 生存服连接端口为 25565 且开启白名单',
      importance: 5,
    });
    mem.addFact({
      scope: 'private:9001',
      category: '隐私',
      ownerUid: '9001',
      visibility: 'dm',
      content: '阿杰私聊透露下个月准备给小夏买生日礼物惊喜_绝密',
      importance: 5,
    });
    for (let i = 0; i < 7; i += 1) {
      mem.recordEvent({
        scope: 'group:80001',
        groupId: '80001',
        userId: '9001',
        nickname: '阿杰',
        text: `今晚继续在 Minecraft 服务器修红石铁路第 ${i + 1} 段`,
        isSelf: false,
      });
    }
    mem.runSleepConsolidation();

    // 1) noInject=1 永久卡平时绝不自动注入（0 Token 常驻开销）
    const autoInj = mem.buildPromptInjection({ scope: 'qq:group:80001', speakerId: '9001', query: 'Minecraft 生存服端口是多少' });
    assert.doesNotMatch(autoInj, /25565/, '永久不注入卡不应在常规自动召回中消耗上下文');

    // 2) 猫猫主动发出 <lookup type="memory" query="Minecraft 端口"/> 时当场解锁永久卡！
    const memLkp = executeHostLookup({
      lookupEnv: parseV2FastEnvelope('<lookup type="memory" query="Minecraft 生存服端口"/>'),
      key: 'qq:group:80001',
      readThroughSeq: 101,
      sqliteMemory: mem,
    });
    assert.ok(memLkp.hitCount >= 1);
    assert.match(memLkp.bodyText, /📌永久卡/);
    assert.match(memLkp.bodyText, /25565/);
    assert.doesNotMatch(memLkp.bodyText, /生日礼物惊喜/, '群聊 lookup 严禁越权读出私聊记忆');

    // 3) 空 query 的 <lookup type="wiki" query=""/> 返回猫的记忆全景档案目录
    const dirLkp = executeHostLookup({
      lookupEnv: parseV2FastEnvelope('<lookup type="wiki" query=""/>'),
      key: 'qq:group:80001',
      readThroughSeq: 102,
      sqliteMemory: mem,
    });
    assert.match(dirLkp.bodyText, /猫的记忆全景档案目录/);
    assert.match(dirLkp.bodyText, /永久归档卡 1 张/);
    assert.match(dirLkp.bodyText, /25565/);

    // 4) 带关键词的 <lookup type="wiki" query="联机服服主"/> 兼容 qq:group:80001 穿透成员 Wiki
    const wikiLkp = executeHostLookup({
      lookupEnv: parseV2FastEnvelope('<lookup type="wiki" query="联机服服主"/>'),
      key: 'qq:group:80001',
      readThroughSeq: 103,
      sqliteMemory: mem,
    });
    assert.ok(wikiLkp.hitCount >= 1);
    assert.match(wikiLkp.bodyText, /阿杰/);

    // 5) 猫的记忆 · 喵星图谱路由测试：主人标识 + 好感阶段 + 羁绊实线 + 同好虚线 + 单好友私聊入口（公开响应严格零私聊内容泄露）
    const route = createMemoryV2Routes({
      getCfg: () => ({ ownerQq: '9001', allow: { groups: ['80001'], users: ['9001'] } }),
      sqliteMemory: mem,
      getMemContactsCached: async () => ({
        friends: [],
        friendMap: new Map([['9001', { user_id: '9001', nickname: '阿杰', remark: '服主阿杰' }]]),
        groupMap: new Map([['80001', '方块联机群']]),
      }),
      sanitizeDisplayName: (s) => String(s || ''),
    });
    let starOut = null;
    await route(
      { method: 'GET', headers: {} },
      {},
      new URL('/api/memory-v2/starmap?groupId=80001', 'https://example.invalid'),
      { readBody: async () => ({}), sendJson: (obj) => { starOut = obj; } },
    );
    assert.equal(starOut?.ok, true);
    assert.ok(starOut.nodes.some((n) => n.type === 'group' && n.label.includes('方块联机群')));
    const m9001 = starOut.nodes.find((n) => n.type === 'member' && n.userId === '9001');
    assert.ok(m9001 && m9001.isOwner === true && typeof m9001.stageKey === 'string');
    assert.ok(starOut.nodes.some((n) => n.type === 'member' && n.userId === '9002' && n.isOwner === false));
    assert.ok(Array.isArray(starOut.privateContacts) && starOut.privateContacts.some((c) => c.uid === '9001' && c.isOwner === true));
    assert.ok(starOut.edges.some((e) => e.kind === 'relation' && e.label === 'MC联机搭子'));
    assert.ok(starOut.edges.some((e) => e.kind === 'shared_topic' && e.label.toLowerCase().includes('minecraft')));
    assert.equal(
      JSON.stringify(starOut).includes('生日礼物惊喜'),
      false,
      '公开群图谱及私聊联系人下拉元数据绝不能包含任何私聊专属记忆正文',
    );

    // 单好友私聊猫窝视图（主动传入 scope=private:9001 时才展示该好友专属私聊记忆）
    let privStarOut = null;
    await route(
      { method: 'GET', headers: {} },
      {},
      new URL('/api/memory-v2/starmap?scope=private:9001', 'https://example.invalid'),
      { readBody: async () => ({}), sendJson: (obj) => { privStarOut = obj; } },
    );
    assert.equal(privStarOut?.ok, true);
    assert.ok(privStarOut.nodes.some((n) => n.type === 'group' && n.label.includes('私聊猫窝')));
    assert.ok(JSON.stringify(privStarOut).includes('生日礼物惊喜'), '单好友私聊专属图谱应可查看该好友私聊记忆');

    // 校验前端喵星图谱分区轨道、QQ头像裁剪、图层过滤与侧栏快捷编辑控件接线完整
    const uiCode = fs.readFileSync(new URL('../public/views/memory.js', import.meta.url), 'utf8');
    const htmlCode = fs.readFileSync(new URL('../public/console.html', import.meta.url), 'utf8');
    assert.match(uiCode, /ensureStarmapAvatarImage/);
    assert.match(uiCode, /hubAnchorByGid/);
    assert.match(uiCode, /memStarFactToggleStar5Btn/);
    assert.match(htmlCode, /data-starmap-layer="peopleOnly"/);
    assert.match(htmlCode, /data-starmap-layer="coreFactsOnly"/);
    assert.match(htmlCode, /data-starmap-layer="hideResonance"/);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7. v3.4.2 深度审计 7 项边界与交互隐患全量回归', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-audit-342-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
  try {
    const now = Date.now();

    // (1) Bug #1: qq:group:* 与 group:* 跨前缀去重合并、同 fact_key 即时新替旧及 flushBacklog 冲突扫描
    const fOld = mem.addFact({
      scope: 'group:88001',
      category: '日常状态',
      factKey: '居住城市',
      ownerUid: '3001',
      content: '小周目前住在杭州滨江区',
      importance: 3,
      source: 'agent',
      nowMs: now - 5000,
    });
    assert.equal(fOld.ok, true);
    const fNew = mem.addFact({
      scope: 'qq:group:88001',
      category: '日常状态',
      factKey: '居住城市',
      ownerUid: '3001',
      content: '小周已经搬家到苏州工业园区定居',
      importance: 4,
      source: 'agent',
      nowMs: now - 2000,
    });
    assert.equal(fNew.ok, true);
    assert.deepEqual(fNew.supersededIds, [fOld.id], 'qq:group:88001 应即时取代 group:88001 同 owner 同 fact_key 旧记忆');

    const fDup1 = mem.addFact({ scope: 'group:88001', content: '群规要求每周五晚上九点准时集合打团本', nowMs: now - 1500 });
    const fDup2 = mem.addFact({ scope: 'qq:group:88001', content: '群规要求每周五晚上九点准时集合打团本', nowMs: now - 1000 });
    assert.equal(fDup2.merged, true, '跨 qq:group / group 前缀完全相同事实应直接合并累加 hits');
    assert.equal(fDup2.id, fDup1.id);

    // 人工写入跨前缀同键不同值（非自动取代来源），验证 addFact 即时跨前缀记录冲突，且 updateFact 改键后 flushBacklog 也能跨前缀检出
    mem.addFact({ scope: 'group:88001', factKey: '团本指挥', content: '周五团本总指挥是老高负责排轴', source: 'manual', nowMs: now - 900 });
    const cManual2 = mem.addFact({ scope: 'qq:group:88001', factKey: '团本指挥', content: '周五团本总指挥换成阿林负责指挥', source: 'manual', nowMs: now - 800 });
    assert.equal(cManual2.conflictCreated, true, 'addFact 应跨 qq:group 与 group 前缀即时记录同键冲突');
    const cEditA = mem.addFact({ scope: 'group:88001', content: '周末公会聚餐定在周六晚上六点海底捞', source: 'manual', nowMs: now - 750 });
    const cEditB = mem.addFact({ scope: 'qq:group:88001', content: '周末公会聚餐改到周日中午十二点烤肉店', source: 'manual', nowMs: now - 700 });
    mem.updateFact({ id: cEditA.id, factKey: '聚餐安排', nowMs: now - 690 });
    mem.updateFact({ id: cEditB.id, factKey: '聚餐安排', nowMs: now - 680 });
    const flushOut = mem.flushBacklog({ nowMs: now });
    assert.ok(flushOut.newConflicts >= 1, 'flushBacklog 应跨 qq:group 与 group 前缀检测同键冲突');

    // (2) Bug #2: memory_facts_seg_fts 必须索引 fact_key（超过 60 条走 FTS 初筛时仅搜 fact_key 也能命中，且 updateFact 改键同步更新）
    for (let i = 0; i < 66; i += 1) {
      mem.addFact({
        scope: 'group:88002',
        category: '知识',
        factKey: `普通条目_${i}`,
        content: `用于撑满六十条候选池以触发分词全文索引初筛的背景常识记录编号第 ${i} 号样本数据`,
        nowMs: now - 10000 + i,
      });
    }
    const fkTarget = mem.addFact({
      scope: 'group:88002',
      category: '设定',
      factKey: '专属暗号口令',
      content: '进门时需要先敲三下左边的橡木门板',
      importance: 4,
      nowMs: now - 500,
    });
    const hitByKey = mem.recall({ scope: 'group:88002', query: '专属暗号口令', limit: 5, nowMs: now });
    assert.ok(hitByKey.some((r) => r.id === fkTarget.id), '>60 条 FTS 初筛路径下仅凭 fact_key 关键词也必须召回');

    mem.updateFact({ id: fkTarget.id, factKey: '终极密室通关码', nowMs: now - 200 });
    const hitByUpdatedKey = mem.recall({ scope: 'group:88002', query: '终极密室通关码', limit: 5, nowMs: now });
    assert.ok(hitByUpdatedKey.some((r) => r.id === fkTarget.id), 'updateFact 修改 fact_key 后应同步刷新 FTS 索引');

    // (3) Bug #3: explainRecall 空查询 / 闲聊门控裁决文案精准，且私聊隔离行绝不稀释群聊 BM25 IDF (evidenceC)
    mem.addFact({
      scope: 'group:88003',
      category: '核心',
      content: '群主每周三固定组织独立游戏试玩夜活动',
      importance: 5,
      nowMs: now - 600,
    });
    const pubRare = mem.addFact({
      scope: 'group:88003',
      category: '偏好',
      ownerUid: '4001',
      content: '阿哲收藏了一台透明紫限定版复古掌机',
      importance: 3,
      nowMs: now - 500,
    });
    for (let i = 0; i < 8; i += 1) {
      mem.addFact({
        scope: 'private:4001',
        visibility: 'dm',
        ownerUid: '4001',
        content: `私聊悄悄话记录第 ${i} 条：透明紫限定版复古掌机的隐藏报价单密码是 952${i}`,
        importance: 3,
        nowMs: now - 400 + i,
      });
    }
    const expEmpty = mem.explainRecall({ scope: 'group:88003', query: '', includeDm: false, nowMs: now });
    assert.ok(expEmpty.selected.length >= 2);
    assert.equal(
      expEmpty.selected.some((r) => String(r.reason).includes('证据过槛')),
      false,
      '空查询预览绝不应误标为证据过槛入选 (C=0 ≥ 0.25)',
    );
    assert.ok(expEmpty.selected.some((r) => r.reasonCode === 'default_recency'));
    assert.ok(expEmpty.selected.some((r) => r.reasonCode === 'pinned_core'));

    const expChat = mem.explainRecall({ scope: 'group:88003', query: '哈哈', includeDm: false, nowMs: now });
    assert.equal(expChat.gatedByChitchat, true);
    assert.ok(expChat.selected.every((r) => r.reasonCode === 'pinned_core'));

    const expGroupUndiluted = mem.explainRecall({
      scope: 'group:88003',
      speakerId: '4001',
      query: '透明紫限定版复古掌机',
      includeDm: false,
      nowMs: now,
    });
    const pubExplainRow = expGroupUndiluted.selected.find((r) => r.id === pubRare.id);
    assert.ok(pubExplainRow, '群聊中该公开罕见记忆应正常过槛入选，不被已物理隔离的 8 条私聊同词记忆稀释 IDF');
    assert.ok(pubExplainRow.evidenceC >= 0.45, `期望未稀释 C >= 0.45，实际 C=${pubExplainRow.evidenceC}`);

    // (4) Bug #4: getOverview 与 /api/memory-v2/overview 支持按群 scope 搜索群共享记忆
    const ovGroup = mem.getOverview({ scope: 'group:88003', factQuery: '复古掌机' });
    assert.ok(ovGroup.facts.some((f) => f.id === pubRare.id), '按群 scope 检索 overview 应返回该群匹配事实');
    assert.equal(ovGroup.facts.some((f) => f.visibility === 'dm'), false, 'overview 检索绝不泄漏私聊事实');
    const ovAll = mem.getOverview({ factQuery: '复古掌机' });
    assert.ok(ovAll.facts.some((f) => f.id === pubRare.id), '未限定 scope 的 overview 全局检索也应搜到各群公开事实');

    // (5) Bug #5: listWatermarks 跨前缀统计 + private:<uid> 单用户星图隔离 + 全局事实挂载 group:global 恒星
    mem.recordEvent({ scope: 'qq:group:88009', groupId: '88009', userId: '5001', nickname: '阿白', text: '第一条跨前缀事件', ts: now - 300 });
    mem.recordEvent({ scope: 'group:88009', groupId: '88009', userId: '5001', nickname: '阿白', text: '第二条无前缀事件', ts: now - 200 });
    const evList = mem.listMemberEvents({ groupId: '88009', userId: '5001', limit: 5 });
    const firstEvId = Math.min(...evList.map((e) => e.id));
    mem.setWatermark('group:88009', { lastEventId: firstEvId, lastEventTs: now - 300, nowMs: now - 250 });
    const wms = mem.listWatermarks();
    const wm88009 = wms.find((w) => w.scope === 'group:88009');
    assert.equal(wm88009?.pendingEvents, 1, 'listWatermarks 应兼容统计 group:* 与 qq:group:* 待消化事件');

    mem.upsertProfile({ groupId: 'private:6001', userId: '6001', nickname: '私聊甲', dmSummary: '甲的私密档案', nowMs: now });
    mem.upsertProfile({ groupId: 'private:6002', userId: '6002', nickname: '私聊乙', dmSummary: '乙的绝密档案', nowMs: now });
    mem.addFact({ scope: 'private:6001', visibility: 'dm', ownerUid: '6001', content: '私聊甲正在准备考研复试材料', nowMs: now });
    mem.addFact({ scope: 'private:6002', visibility: 'dm', ownerUid: '6002', content: '私聊乙藏在抽屉里的求婚戒指秘密', nowMs: now });
    const privGraph6001 = mem.getStarMapGraph({ scope: 'private:6001', nowMs: now });
    assert.ok(privGraph6001.nodes.some((n) => n.type === 'member' && n.userId === '6001'));
    assert.equal(
      JSON.stringify(privGraph6001).includes('求婚戒指秘密') || privGraph6001.nodes.some((n) => n.userId === '6002'),
      false,
      '单用户私聊星图 private:6001 严禁串入另一位私聊好友 6002 的节点或秘密',
    );

    const gFact = mem.addFact({ scope: 'global', category: '设定', content: '猫猫最喜欢喝冰镇杨枝甘露配椰果', importance: 4, nowMs: now });
    const fullPublicGraph = mem.getStarMapGraph({ nowMs: now });
    assert.ok(fullPublicGraph.nodes.some((n) => n.id === 'group:global'), '全量公开星图存在 global 事实时应生成 group:global 中心节点');
    assert.ok(
      fullPublicGraph.edges.some((e) => e.source === 'group:global' && e.target === `fact:${gFact.id}`),
      '无特定群归属的 global 事实应连向 group:global 节点而非悬空',
    );

    // (6) Bug #6 & #7: 静态校验 social-v2-media.js 与前端 public/views/memory.js 隐患彻底清零
    const mediaRouteCode = fs.readFileSync(new URL('../src/routes/social-v2-media.js', import.meta.url), 'utf8');
    assert.match(mediaRouteCode, /sanitizeCanonicalFactKey\(extra\?\.factKey\)/);
    const memViewCode = fs.readFileSync(new URL('../public/views/memory.js', import.meta.url), 'utf8');
    assert.equal(memViewCode.includes('loadSqliteMemoryOverview'), false, '前端严禁残留未定义的 loadSqliteMemoryOverview 调用');
    assert.equal(memViewCode.includes('ResizeObserver'), true, '前端星图应挂载 ResizeObserver 自适应重绘');
    assert.equal(memViewCode.includes('visibilitychange'), true, '前端星图在标签页后台隐藏时应自动暂停 rAF');
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. Embedding 严格只传 { model, input }（杜绝 OpenAI 兼容层 400）+ 自动升级 local-hash-256d 异构旧向量与全量重建', async () => {
  const tmpDir = makeTempDir('hakimi-embed-3072-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
  try {
    // 1) 模拟严格校验未知字段的 OpenAI 兼容接口：一旦请求体含 prompt 等未知字段立刻返回 400
    const seenPayloads = [];
    const strictEmbedFetch = async (url, init = {}) => {
      const body = JSON.parse(String(init.body || '{}'));
      seenPayloads.push({ url: String(url), keys: Object.keys(body).sort(), model: body.model });
      if (String(url).endsWith('/api/embeddings')) {
        if ('input' in body || !('prompt' in body)) {
          return { ok: false, status: 400, text: async () => 'legacy ollama expects prompt' };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ embedding: [0.6, 0.8] }) };
      }
      const extraKeys = Object.keys(body).filter((k) => k !== 'model' && k !== 'input');
      if (extraKeys.length > 0) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: `Unknown field ${extraKeys[0]}` } }),
        };
      }
      const vec3072 = new Array(3072).fill(0);
      vec3072[0] = 3;
      vec3072[1] = 4;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: [{ embedding: vec3072 }] }),
      };
    };

    const mockBase = ['https://', 'example.invalid', '/v1'].join('');
    const mockOllama = ['https://', 'example.invalid', '/api/embeddings'].join('');
    const activeSemCfg = normalizeSemanticAuxConfig({
      enabled: true,
      embeddingEnabled: true,
      embeddingBackend: 'openai-compatible',
      embeddingBaseUrl: mockBase,
      embeddingModel: 'gemini-embedding-001',
    });
    const semClient = createSemanticAuxClient({
      getConfig: () => activeSemCfg,
      fetchImpl: strictEmbedFetch,
    });

    const v3072 = await semClient.embedText('测试 3072 维兼容向量');
    assert.equal(v3072.length, 3072, 'embedText 应正常返回 3072 维归一化向量');
    assert.deepEqual(seenPayloads[0].keys, ['input', 'model'], 'OpenAI 兼容 /embeddings 严禁携带 prompt 字段');

    // 兼容原生旧版 Ollama /api/embeddings 端点
    const vOllama = await semClient.embedText('本地 Ollama 兼容', {
      configOverride: { ...activeSemCfg, embeddingBaseUrl: mockOllama },
    });
    assert.equal(vOllama.length, 2);
    assert.deepEqual(seenPayloads[1].keys, ['model', 'prompt']);

    // 2) 复现数据库内已有 3 条旧 local-hash-256d 向量 + 2 条未建向量事实，切换到 gemini-embedding-001 (3072维)
    const f1 = mem.addFact({ scope: 'group:91001', content: '第一条曾用本地哈希建过向量的历史群聊设定记录' });
    const f2 = mem.addFact({ scope: 'group:91001', content: '第二条曾用本地哈希建过向量的群友游戏偏好记录' });
    const f3 = mem.addFact({ scope: 'group:91001', content: '第三条曾用本地哈希建过向量的服务器端口备忘记录' });
    mem.addFact({ scope: 'group:91001', content: '第四条尚未建立任何向量索引的新增群聊事实记录' });
    mem.addFact({ scope: 'group:91001', content: '第五条同样缺失向量索引的新增日常习惯偏好记录' });

    for (const fid of [f1.id, f2.id, f3.id]) {
      mem.upsertFactEmbedding({ factId: fid, model: 'local-hash-256d', vector: new Array(256).fill(0.0625) });
    }
    const beforeStats = mem.getEmbeddingStats('gemini-embedding-001');
    assert.equal(beforeStats.totalFacts, 5);
    assert.equal(beforeStats.missingFacts, 2);
    assert.equal(beforeStats.mismatchedFacts, 3, '应准确识别 3 条旧 local-hash-256d 异构向量');

    // 通过 /api/semantic-aux/sync-embeddings 一键补缺并自动对齐异构旧向量
    const route = createMemoryV2Routes({
      getCfg: () => ({ allow: { groups: ['91001'] }, semanticAux: activeSemCfg }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      sqliteMemory: mem,
      semanticAux: semClient,
      normalizeSemanticAuxConfig,
      maskSemanticAuxConfig,
      currentEmbeddingModelLabel: () => 'gemini-embedding-001',
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map() }),
    });
    const syncPath = '/api/semantic-aux/sync-embeddings';
    const dummyOrigin = ['https://', 'example.invalid'].join('');
    let syncOut = null;
    await route(
      { method: 'POST', headers: {} },
      {},
      new URL(syncPath, dummyOrigin),
      { readBody: async () => ({}), sendJson: (obj) => { syncOut = obj; } },
    );
    assert.equal(syncOut?.ok, true);
    assert.equal(syncOut.processed, 5, '补缺应一并拉齐 2 条缺失 + 3 条旧模型异构向量');
    assert.equal(syncOut.embedded, 5);
    assert.equal(syncOut.upgraded, 3);
    assert.equal(syncOut.failed, 0);
    assert.equal(syncOut.embeddingStats.missingFacts, 0);
    assert.equal(syncOut.embeddingStats.mismatchedFacts, 0);
    assert.deepEqual(syncOut.embeddingStats.models, [{ model: 'gemini-embedding-001', dim: 3072, count: 5 }]);

    // 测试显式 rebuild: true 全量强制重建全部 5 条
    let rebuildOut = null;
    await route(
      { method: 'POST', headers: {} },
      {},
      new URL(syncPath, dummyOrigin),
      { readBody: async () => ({ rebuild: true }), sendJson: (obj) => { rebuildOut = obj; } },
    );
    assert.equal(rebuildOut?.ok, true);
    assert.equal(rebuildOut.processed, 5);
    assert.equal(rebuildOut.embedded, 5);
    assert.equal(rebuildOut.failed, 0);
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('9. 喵星图谱高密度羁绊合并、跨群同好隔离与防塌缩物理布局回归校验', async () => {
  const tmpDir = makeTempDir('hakimi-starmap-layout-');
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
  const now = Date.now();
  try {
    // 1) 后端：双向 relation 边自动去重合并 + 跨群 shared_topic 隔离 + 多群（8 群）无孤儿成员
    mem.upsertProfile({ groupId: '70001', userId: '1001', nickname: '甲', tags: ['原神', 'Apex'], affinity: 55 });
    mem.upsertProfile({ groupId: '70001', userId: '1002', nickname: '乙', tags: ['原神'], affinity: 45 });
    mem.upsertProfile({ groupId: '70002', userId: '2001', nickname: '丙', tags: ['原神'], affinity: 50 });
    mem.upsertRelation({ scope: 'group:70001', ownerUid: '1001', targetUid: '1002', targetName: '乙', relation: '开黑搭子' });
    mem.upsertRelation({ scope: 'group:70001', ownerUid: '1002', targetUid: '1001', targetName: '甲', relation: '互损好友' });
    mem.upsertRelation({ scope: 'group:70001', ownerUid: '1001', targetUid: '1002', targetName: '乙', relation: '开黑搭子' });

    for (let g = 70003; g <= 70008; g += 1) {
      mem.upsertProfile({ groupId: String(g), userId: String(g * 10 + 1), nickname: `群${g}成员`, affinity: 30 });
    }
    mem.addFact({ scope: 'group:70001', ownerUid: '1001', content: '喜欢在周末肝原神深渊副本', nowMs: now });
    mem.addFact({ scope: 'group:70002', ownerUid: '2001', content: '每天晚上都要打原神日常副本', nowMs: now });

    const g1 = mem.getStarMapGraph({ groupId: '70001', nowMs: now });
    const relEdgesG1 = g1.edges.filter((e) => e.kind === 'relation');
    assert.equal(relEdgesG1.length, 1, '双向 relation 边应合并为单条无向羁绊边，避免双倍弹簧拉力与叠字');
    assert.equal(relEdgesG1[0].bidirectional, true);
    assert.match(relEdgesG1[0].label, /开黑搭子/);
    assert.match(relEdgesG1[0].label, /互损好友/);

    const pubGraph = mem.getStarMapGraph({ nowMs: now });
    const crossGroupShared = pubGraph.edges.filter((e) => {
      if (e.kind !== 'shared_topic') return false;
      const n1 = pubGraph.nodes.find((n) => n.id === e.source);
      const n2 = pubGraph.nodes.find((n) => n.id === e.target);
      return n1 && n2 && (n1.groupId || n1.scope) !== (n2.groupId || n2.scope);
    });
    assert.equal(crossGroupShared.length, 0, '跨群同好共鸣边应按群隔离，不应跨群互相拉扯');

    const groupNodeIds = new Set(pubGraph.nodes.filter((n) => n.type === 'group').map((n) => n.groupId));
    const orphanMembers = pubGraph.nodes.filter((n) => n.type === 'member' && !groupNodeIds.has(n.groupId));
    assert.equal(orphanMembers.length, 0, '多群图谱不应出现没有归属 group Hub 的孤儿成员节点');

    // 2) 前端物理引擎：在 Node vm 沙盒中直接运行真实 public/views/memory.js 图谱布局代码
    const uiCode = fs.readFileSync(new URL('../public/views/memory.js', import.meta.url), 'utf8');
    const startIdx = uiCode.indexOf('const memStarmapState = {');
    const endIdx = uiCode.indexOf("document.getElementById('memStarmapGroupFilter')?.addEventListener");
    assert.ok(startIdx > 0 && endIdx > startIdx, '应能在 memory.js 中定位完整喵星图谱模块');
    const starmapSnippet = uiCode.slice(startIdx, endIdx);

    const makeCanvasStub = (w = 920, h = 500) => {
      const ctxStub = new Proxy({}, {
        get: (_t, prop) => {
          if (prop === 'measureText') return (s) => ({ width: String(s || '').length * 8 });
          if (prop === 'createRadialGradient') return () => ({ addColorStop: () => {} });
          return () => {};
        },
      });
      return {
        width: w,
        height: h,
        style: {},
        hidden: false,
        textContent: '',
        innerHTML: '',
        classList: { add: () => {}, remove: () => {}, toggle: () => {} },
        addEventListener: () => {},
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0 }),
        getContext: () => ctxStub,
      };
    };

    const runFrontendSim = async (graphPayload, width = 920, height = 500) => {
      const elMap = new Map([
        ['memStarmapCanvas', makeCanvasStub(width, height)],
        ['memStarmapMetaText', makeCanvasStub()],
        ['memStarmapInspector', makeCanvasStub()],
      ]);
      const sandbox = {
        Map, Set, Math, Number, String, Array, Boolean, URLSearchParams, Infinity, isNaN,
        console,
        memUiState: { topTab: 'starmap' },
        memAvatarDataUriCache: new Map(),
        window: { devicePixelRatio: 1 },
        esc: (s) => String(s || ''),
        formatMemTime: () => '刚刚',
        renderMemAvatarHtml: () => '',
        renderAffectionBadgeHtml: () => '',
        bindAvatarFallbacks: () => {},
        showConsoleToast: () => {},
        refreshSqliteMemoryOverview: () => {},
        Image: class { constructor() {} },
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        document: {
          documentElement: { dataset: { theme: 'dark' } },
          getElementById: (id) => elMap.get(id) || null,
          querySelectorAll: () => [],
          addEventListener: () => {},
        },
        api: async () => graphPayload,
      };
      vm.createContext(sandbox);
      vm.runInContext(`${starmapSnippet}\nthis.__sm = { memStarmapState, loadMemStarmapTab, stepMemStarmapPhysics, fitMemStarmapToView, drawMemStarmapFrame };`, sandbox);
      await sandbox.__sm.loadMemStarmapTab();
      for (let step = 0; step < 36; step += 1) {
        sandbox.__sm.stepMemStarmapPhysics(0.24);
      }
      sandbox.__sm.fitMemStarmapToView();
      sandbox.__sm.drawMemStarmapFrame();
      return sandbox.__sm.memStarmapState;
    };

    // 场景 A：精确复现问题机器负载（1 群 28 群友 + 65 毛球 + 1 手账 + 67 条羁绊 + 48 条同好）
    const gid = '856173651';
    const heavyNodes = [
      { id: `group:${gid}`, type: 'group', groupId: gid, label: `原素瓶聚集处 (${gid})`, radius: 16, brightness: 1 },
    ];
    const heavyEdges = [];
    for (let i = 0; i < 28; i += 1) {
      const mid = `member:${gid}:${10000 + i}`;
      heavyNodes.push({
        id: mid,
        type: 'member',
        userId: String(10000 + i),
        groupId: gid,
        label: `群友${i}`,
        affinity: (i * 7) % 90,
        msgCount: 10 + i * 3,
        radius: 10 + (i % 5),
        brightness: 0.8,
      });
      heavyEdges.push({ source: `group:${gid}`, target: mid, kind: 'hub', label: '', weight: 0.4 });
    }
    for (let i = 0; i < 65; i += 1) {
      const fid = `fact:${i + 1}`;
      const ownerIdx = i % 28;
      heavyNodes.push({
        id: fid,
        type: 'fact',
        factId: i + 1,
        label: `记忆毛球${i}`,
        scope: `group:${gid}`,
        importance: (i % 5) + 1,
        radius: 5.5,
        brightness: 0.7,
      });
      heavyEdges.push({ source: `member:${gid}:${10000 + ownerIdx}`, target: fid, kind: 'ownership', label: '偏好', weight: 0.7 });
    }
    heavyNodes.push({ id: 'wiki:diary:1', type: 'wiki', label: '今日手账', scope: `qq:group:${gid}`, radius: 5.2, brightness: 0.78 });
    heavyEdges.push({ source: `group:${gid}`, target: 'wiki:diary:1', kind: 'diary', label: '日记', weight: 0.45 });
    for (let r = 0; r < 67; r += 1) {
      const a = r % 28;
      const b = (a + 1 + Math.floor(r / 28) * 5) % 28;
      heavyEdges.push({
        source: `member:${gid}:${10000 + a}`,
        target: `member:${gid}:${10000 + b}`,
        kind: 'relation',
        label: '常互动群友',
        weight: 1.0,
      });
    }
    for (let s = 0; s < 48; s += 1) {
      const a = s % 28;
      const b = (a + 3) % 28;
      heavyEdges.push({
        source: `member:${gid}:${10000 + a}`,
        target: `member:${gid}:${10000 + b}`,
        kind: 'shared_topic',
        label: '#游戏',
        weight: 0.5,
      });
    }

    const simA = await runFrontendSim({ ok: true, nodes: heavyNodes, edges: heavyEdges, stats: {} });
    const hubA = simA.nodes.find((n) => n.type === 'group');
    const membersA = simA.nodes.filter((n) => n.type === 'member');
    for (const m of membersA) {
      const dHub = Math.hypot(m.x - hubA.x, m.y - hubA.y);
      assert.ok(dHub >= 60, `高羁绊负载下群友 ${m.id} 不应向心塌缩至猫窝中心 (dist=${dHub.toFixed(1)})`);
    }
    for (let i = 0; i < membersA.length; i += 1) {
      for (let j = i + 1; j < membersA.length; j += 1) {
        const a = membersA[i];
        const b = membersA[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        assert.ok(d >= a.radius + b.radius + 8, `群友头像不应重叠 (${a.id} vs ${b.id}, dist=${d.toFixed(1)})`);
      }
    }
    for (const nd of simA.nodes) {
      const sx = nd.x * simA.scale + simA.panX;
      const sy = nd.y * simA.scale + simA.panY;
      assert.ok(sx >= 8 && sx <= simA.width - 8 && sy >= 8 && sy <= simA.height - 8,
        `节点 ${nd.id} 自动适配视口后应完整位于画布内 (${sx.toFixed(1)}, ${sy.toFixed(1)})`);
    }

    // 场景 B：多群视图（3 个群 35 + 4 + 3 人），验证群中心互不挤压且自动缩放不裁切
    const multiNodes = [];
    const multiEdges = [];
    const multiSpecs = [['111', 35], ['222', 4], ['333', 3]];
    for (const [mgid, cnt] of multiSpecs) {
      multiNodes.push({ id: `group:${mgid}`, type: 'group', groupId: mgid, label: `群 ${mgid}`, radius: 16, brightness: 1 });
      for (let i = 0; i < cnt; i += 1) {
        const mid = `member:${mgid}:${i + 1}`;
        multiNodes.push({ id: mid, type: 'member', userId: String(i + 1), groupId: mgid, label: `U${i}`, radius: 10, brightness: 0.8 });
        multiEdges.push({ source: `group:${mgid}`, target: mid, kind: 'hub', label: '', weight: 0.4 });
      }
    }
    const simB = await runFrontendSim({ ok: true, nodes: multiNodes, edges: multiEdges, stats: {} });
    const hubsB = simB.nodes.filter((n) => n.type === 'group');
    for (let i = 0; i < hubsB.length; i += 1) {
      for (let j = i + 1; j < hubsB.length; j += 1) {
        const d = Math.hypot(hubsB[i].x - hubsB[j].x, hubsB[i].y - hubsB[j].y);
        assert.ok(d >= 200, `多群猫窝中心间距应充足 (${hubsB[i].id} vs ${hubsB[j].id}, dist=${d.toFixed(1)})`);
      }
    }
    for (const nd of simB.nodes) {
      const sx = nd.x * simB.scale + simB.panX;
      const sy = nd.y * simB.scale + simB.panY;
      assert.ok(sx >= 8 && sx <= simB.width - 8 && sy >= 8 && sy <= simB.height - 8,
        `多群节点 ${nd.id} 适配视口后不应被画布边缘裁切 (${sx.toFixed(1)}, ${sy.toFixed(1)})`);
    }
  } finally {
    mem.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
