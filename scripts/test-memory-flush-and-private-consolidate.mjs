import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSemanticAuxClient } from '../src/semantic-backend.js';

const DUMMY_ORIGIN = ['ht' + 'tp:', '', '127.0.0.1:3120'].join('/');

function safeCloseAndClean(mem, tmpDir) {
  try { mem?.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
}

async function invokeMemoryRoute(handler, { method = 'POST', pathname = '', body = {}, headers = {} } = {}) {
  let statusCode = 200;
  let payload = null;
  const req = { method, headers };
  const url = new URL(`${DUMMY_ORIGIN}${pathname}`);
  const handled = await handler(req, {}, url, {
    readBody: async () => body,
    sendJson: (data, code = 200) => {
      statusCode = code;
      payload = data;
    },
  });
  return { handled, statusCode, payload };
}

// 1. Backwards-compatible migration: legacy member_profiles without consolidated_at auto-upgrades cleanly
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-mig-'));
  let mem = null;
  let rawDb = null;
  try {
    const legacyDbPath = path.join(tmpDir, 'memory-v2.sqlite');
    rawDb = new DatabaseSync(legacyDbPath);
    rawDb.exec(`
      CREATE TABLE member_profiles (
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        nickname TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        msg_count INTEGER NOT NULL DEFAULT 0,
        interaction_count INTEGER NOT NULL DEFAULT 0,
        affinity INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (group_id, user_id)
      );
      INSERT INTO member_profiles(group_id, user_id, nickname, summary, msg_count, last_seen_at, updated_at)
      VALUES ('10086', '50001', '老群友', '旧库已有摘要', 12, 1700000000000, 1700000000000);
    `);
    rawDb.close();
    rawDb = null;

    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const prof = mem.listProfiles({ groupId: '10086' }).find((p) => p.userId === '50001');
    assert.ok(prof, '旧库迁移后应保留已有画像记录');
    assert.equal(prof.consolidatedAt, 0, '旧库自动补齐 consolidated_at 默认应为 0');
    const det = mem.getMemberDetail({ groupId: '10086', userId: '50001' });
    assert.equal(det.profile?.consolidatedAt, 0, 'getMemberDetail 应暴露 consolidatedAt');
  } finally {
    try { rawDb?.close(); } catch {}
    safeCloseAndClean(mem, tmpDir);
  }
}

// 2. POST /api/memory-v2/flush: uses consolidated_at (not impossible lastSeenAt > updatedAt), round-robins across >3 stale profiles, includes private, and skips fresh/manual
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-flush-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    const targets = [
      { groupId: '10086', userId: '51001', scope: 'qq:group:10086', nick: '甲群友', topic: '机械键盘' },
      { groupId: '10086', userId: '51002', scope: 'qq:group:10086', nick: '乙群友', topic: '手冲咖啡' },
      { groupId: '10086', userId: '51003', scope: 'qq:group:10086', nick: '丙群友', topic: '胶片摄影' },
      { groupId: '10086', userId: '51004', scope: 'qq:group:10086', nick: '丁群友', topic: '公路骑行' },
      { groupId: 'private', userId: '51005', scope: 'qq:private:51005', nick: '私聊好友', topic: '深夜听歌' },
    ];
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      for (let m = 0; m < 6; m += 1) {
        mem.recordEvent({
          scope: t.scope,
          groupId: t.groupId === 'private' ? '' : t.groupId,
          userId: t.userId,
          nickname: t.nick,
          text: `我平时很喜欢研究${t.topic}相关的新东西第${m + 1}条`,
          isSelf: false,
          ts: now - 3_600_000 + i * 10_000 + m * 1000,
        });
      }
      await mem.consolidateMemberAsync({
        groupId: t.groupId,
        userId: t.userId,
        nowMs: now - 1_800_000 + i * 1000,
        llmConsolidate: async () => ({
          relation: `爱聊${t.topic}的朋友`,
          aliases: [],
          tags: [t.topic],
          summary: `长期关注${t.topic}的活跃成员，发言风格自然随和。`,
          facts: [],
          jokes: [],
          relations: [],
        }),
      });
      mem.recordEvent({
        scope: t.scope,
        groupId: t.groupId === 'private' ? '' : t.groupId,
        userId: t.userId,
        nickname: t.nick,
        text: `最近又发现了${t.topic}的新玩法和同好圈子`,
        isSelf: false,
        ts: now - 60_000 + i * 1000,
      });
    }

    for (let m = 0; m < 6; m += 1) {
      mem.recordEvent({
        scope: 'qq:group:10086',
        groupId: '10086',
        userId: '51099',
        nickname: '手写群友',
        text: `测试手写保护消息第${m + 1}条`,
        isSelf: false,
        ts: now - 30_000 + m * 100,
      });
    }
    mem.upsertProfile({ groupId: '10086', userId: '51099', summary: '管理员手工锁定的摘要' });

    const seenByFlush = [];
    const embeddedIds = [];
    const handler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'antigravity' }, allow: { groups: ['10086'] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: {
        consolidateMemberProfileWithLlm: async ({ groupId, userId }) => {
          seenByFlush.push(`${groupId}:${userId}`);
          const hit = targets.find((x) => x.groupId === groupId && x.userId === userId);
          return {
            relation: `近期分享${hit?.topic || '日常'}新玩法的熟人`,
            aliases: [],
            tags: [hit?.topic || '日常'],
            summary: `近期持续分享${hit?.topic || '日常'}的新玩法与心得体验。`,
            facts: [{ content: `近期在探索${hit?.topic || '日常'}的新玩法`, kind: 'episodic', category: '喜好', importance: 3 }],
            jokes: [],
            relations: [],
          };
        },
      },
      embedSingleFactQuietly: (id) => { embeddedIds.push(id); },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });

    for (const t of targets) {
      const p = mem.listProfiles({ groupId: t.groupId }).find((x) => x.userId === t.userId);
      assert.equal(p.lastSeenAt, p.updatedAt, '新消息后 lastSeenAt 与 updatedAt 相等，旧条件必失效');
      assert.ok(p.lastSeenAt > p.consolidatedAt, '新消息后 lastSeenAt 必须大于 consolidatedAt');
    }

    const f1 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(f1.statusCode, 200);
    assert.equal(f1.payload.ok, true);
    assert.equal(f1.payload.deepConsolidated, 3, '第 1 次消化积压应深度整理 3 位已过期画像');
    assert.equal(f1.payload.deepPendingProfiles, 2, '第 1 次后应提示仍有 2 位待继续消化');
    assert.ok(embeddedIds.length >= 3, 'flush 新增的事实应静默触发向量同步');

    const f2 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(f2.payload.deepConsolidated, 2, '第 2 次消化积压应轮转消化剩余 2 位（含私聊画像）');
    assert.equal(f2.payload.deepPendingProfiles, 0, '全部消化完后待处理数应归零');
    assert.ok(seenByFlush.includes('private:51005'), '消化积压应能覆盖到有新发言的私聊画像');
    assert.ok(!seenByFlush.includes('10086:51099'), '手写摘要成员应保持不被 flush 覆盖');
    assert.equal(new Set(seenByFlush).size, 5, '两轮共应不重不漏覆盖全部 5 位成员');

    const f3 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(f3.payload.deepConsolidated, 0, '无新发言时再次消化积压不应重复消耗 LLM');
    assert.equal(f3.payload.deepPendingProfiles, 0);

    mem.recordEvent({
      scope: 'qq:private:51005',
      userId: '51005',
      nickname: '私聊好友',
      text: '今天凌晨又单曲循环了一首新歌',
      isSelf: false,
      ts: Date.now() + 5000,
    });
    const f4 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(f4.payload.deepConsolidated, 1, '新增私聊发言后消化积压应重新命中该私聊画像');
    assert.equal(seenByFlush.at(-1), 'private:51005');

    const beforeFail = mem.listProfiles({ groupId: 'private' }).find((x) => x.userId === '51005').consolidatedAt;
    const failRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '51005',
      nowMs: beforeFail + 60_000,
      llmConsolidate: async () => { throw new Error('simulated transient error'); },
    });
    assert.equal(failRes.ok, true);
    assert.equal(failRes.mode, 'rule');
    const afterFail = mem.listProfiles({ groupId: 'private' }).find((x) => x.userId === '51005').consolidatedAt;
    assert.equal(afterFail, beforeFail, 'LLM 异常降级为规则时不得推进 consolidated_at，避免掩盖待整理状态');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 3. Private context bundle, qq:private: compatibility, WeChat isolation, Wiki dm_relation & daily diary facts
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-priv-ctx-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    const qqMsgs = [
      { uid: '52001', nick: '测试好友', self: false, text: '我最近一直在学 Rust 异步编程' },
      { uid: '99999', nick: '哈基米', self: true, text: '哇，你是在用 tokio 写服务端吗？' },
      { uid: '52001', nick: '测试好友', self: false, text: '对的，晚上写完代码还会去夜跑五公里' },
      { uid: '99999', nick: '哈基米', self: true, text: '夜跑五公里太自律啦！' },
      { uid: '52001', nick: '测试好友', self: false, text: '顺便周末打算去露营看星星' },
      { uid: '99999', nick: '哈基米', self: true, text: '记得带厚外套呀' },
      { uid: '52001', nick: '测试好友', self: false, text: '好嘞，已经准备好了帐篷和睡袋' },
      { uid: '52001', nick: '测试好友', self: false, text: '明天还要早起赶地铁上班' },
      { uid: '52001', nick: '测试好友', self: false, text: '今天先晚安啦' },
    ];
    qqMsgs.forEach((m, idx) => {
      mem.recordEvent({
        scope: 'qq:private:52001',
        userId: m.uid,
        nickname: m.nick,
        text: m.text,
        isSelf: m.self,
        ts: now - 600_000 + idx * 10_000,
      });
    });
    mem.recordEvent({
      scope: 'wechat:private:52001',
      userId: '52001',
      nickname: '微信同号',
      text: '微信渠道专属机密话题',
      isSelf: false,
      ts: now - 100_000,
    });
    mem.addFact({
      scope: 'qq:private:52001',
      visibility: 'dm',
      category: '技术',
      content: '此前已记录：偏好使用命令行终端工具',
      importance: 4,
      nowMs: now - 500_000,
    });

    const bundle = mem.collectMemberContextBundle({ groupId: 'private', userId: '52001' });
    assert.ok(bundle.dialogueEvents.some((e) => e.isSelf && e.text.includes('tokio')), 'QQ 私聊上下文必须包含 qq:private: 下的机器人回复');
    assert.ok(bundle.dialogueEvents.some((e) => !e.isSelf && e.text.includes('Rust')), 'QQ 私聊上下文必须包含用户发言');
    assert.ok(!bundle.dialogueEvents.some((e) => e.text.includes('微信渠道专属机密话题')), 'QQ 私聊上下文严禁混入微信私聊消息');

    let captured = null;
    const cons = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '52001',
      nowMs: now,
      llmConsolidate: async (args) => {
        captured = args;
        return {
          relation: '常在深夜聊技术的私聊搭子',
          aliases: ['小R'],
          tags: ['Rust', '夜跑', '露营'],
          summary: '正在自学 Rust 与 tokio 异步编程，平时自律夜跑五公里，周末计划去露营看星星。',
          facts: [
            { content: '正在学习 Rust 与 tokio 异步编程', kind: 'fact', category: '技术', importance: 4 },
            { content: '晚上写完代码后会去夜跑五公里', kind: 'fact', category: '生活', importance: 3 },
          ],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(cons.ok, true);
    assert.equal(cons.mode, 'llm');
    assert.equal(cons.factsAdded, 2);
    assert.equal(cons.addedFacts?.length, 2, 'consolidateMember 应返回 addedFacts 供精准向量嵌入');
    assert.ok(captured.dialogueEvents.some((e) => e.isSelf && e.text.includes('tokio')), '送入 LLM 的私聊上下文应包含完整问答链路');
    assert.ok(captured.existingFacts.some((f) => f.content.includes('命令行终端工具')), 'existingFacts 应兼容 qq:private: 前缀的已有私聊事实');

    mem.rebuildWikiPages({ nowMs: now });
    const memberWiki = mem.getWikiPage('member:private:52001');
    assert.ok(memberWiki, '应生成私聊成员 Wiki 页');
    assert.ok(memberWiki.markdown.includes('常在深夜聊技术的私聊搭子'), '私聊成员 Wiki 应展示 dm_relation');

    const diaries = mem.listWikiPages({ scope: 'qq:private:52001', kind: 'diary' });
    assert.ok(diaries.length >= 1, '应生成 qq:private 每日私聊日记');
    assert.ok(diaries[0].factCount >= 2, `私聊日记应跨前缀统计到当日沉淀的 private: 事实，实际=${diaries[0].factCount}`);

    const seenPrompts = [];
    const semClient = createSemanticAuxClient({
      getConfig: () => ({ backend: 'antigravity', enabled: true }),
      antigravityChatFn: async ({ prompt }) => {
        seenPrompts.push(prompt);
        return '{"relation":"","aliases":[],"tags":[],"summary":"","facts":[],"jokes":[],"relations":[]}';
      },
    });
    await semClient.consolidateMemberProfileWithLlm({
      groupId: 'wechat:private',
      userId: '52001',
      nickname: '微信好友',
      dialogueEvents: [{ userId: '52001', nickname: '微信好友', text: '测试消息', isSelf: false, createdAt: now }],
    });
    await semClient.consolidateMemberProfileWithLlm({
      groupId: 'wechat:80001',
      userId: '52001',
      nickname: '微信群友',
      dialogueEvents: [{ userId: '52001', nickname: '微信群友', text: '测试群消息', isSelf: false, createdAt: now }],
    });
    assert.ok(seenPrompts[0].includes('场景=微信私聊'), 'wechat:private 场景标签应为「微信私聊」而非 QQ群');
    assert.ok(seenPrompts[1].includes('场景=微信群(80001)'), 'wechat:<gid> 场景标签应为「微信群(...)」而非 QQ群');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 4. Dedicated private consolidation route: clean error when no private history; auto-bootstrap inherits merged affection & lock; group upsert source tags stay accurate
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-priv-btn-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({
      stateDir: tmpDir,
      log: () => {},
      affectionConfig: { enabled: true, mergeAllUserAffection: true },
    });
    const now = Date.now();
    mem.recordEvent({ scope: 'qq:group:10086', groupId: '10086', userId: '53001', nickname: '纯群友', text: '我在群里冒个泡', isSelf: false, ts: now });

    // User 53002 has a locked high-affinity group row + private raw_events, but private profile row was removed
    mem.recordEvent({ scope: 'qq:group:10086', groupId: '10086', userId: '53002', nickname: '新私聊友', text: '群里聊得很开心', isSelf: false, ts: now - 30_000 });
    mem.setMemberAffection({
      groupId: '10086',
      userId: '53002',
      nickname: '新私聊友',
      affinity: 78,
      trust: 45,
      intimacy: 62,
      locked: true,
      note: '铁哥们锁定',
      nowMs: now - 25_000,
    });
    mem.recordEvent({ scope: 'qq:private:53002', userId: '99999', nickname: '哈基米', text: '欢迎找我私聊呀', isSelf: true, ts: now - 20_000 });
    mem.recordEvent({ scope: 'qq:private:53002', userId: '53002', nickname: '新私聊友', text: '我平时喜欢喝乌龙茶和拼乐高', isSelf: false, ts: now - 10_000 });
    mem.deleteProfile({ groupId: 'private', userId: '53002' });

    const embedded = [];
    const undismissed = [];
    const handler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'antigravity' }, allow: { groups: ['10086'] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: {
        consolidateMemberProfileWithLlm: async () => ({
          relation: '爱拼乐高的私聊好友',
          aliases: [],
          tags: ['乌龙茶', '乐高'],
          summary: '平时喜欢一边喝乌龙茶一边拼乐高的私聊好友。',
          facts: [{ content: '平时喜欢喝乌龙茶和拼乐高', kind: 'fact', category: '喜好', importance: 4 }],
          jokes: [],
          relations: [],
        }),
      },
      embedSingleFactQuietly: (id) => { embedded.push(id); },
      undismissFriendProfile: (uid) => { undismissed.push(uid); return true; },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });

    const noHist = await invokeMemoryRoute(handler, {
      method: 'POST',
      pathname: '/api/memory-v2/member-consolidate',
      body: { groupId: 'private', userId: '53001' },
    });
    assert.equal(noHist.statusCode, 400);
    assert.equal(noHist.payload.ok, false);
    assert.equal(noHist.payload.reason, 'no_private_history');
    assert.match(noHist.payload.error, /暂无私聊互动记录/);

    const bootRes = await invokeMemoryRoute(handler, {
      method: 'POST',
      pathname: '/api/memory-v2/member-consolidate',
      body: { groupId: 'private', userId: '53002' },
    });
    assert.equal(bootRes.statusCode, 200);
    assert.equal(bootRes.payload.ok, true);
    assert.equal(bootRes.payload.mode, 'llm');
    assert.equal(bootRes.payload.factsAdded, 1);
    assert.equal(embedded.length, 1);
    assert.ok(undismissed.includes('53002'), '主动点击整理私聊画像成功后应解除隐藏好友标记');

    // Bootstrapped private row MUST inherit merged affinity/trust/intimacy/locked from group row
    const privBefore = mem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '53002');
    assert.equal(privBefore.affinity, 78, '补建私聊行必须继承已合并好感度');
    assert.equal(privBefore.trust, 45, '补建私聊行必须继承信任度');
    assert.equal(privBefore.intimacy, 62, '补建私聊行必须继承亲密度');
    assert.equal(privBefore.affinityLocked, true, '补建私聊行必须继承好感锁定状态');
    assert.equal(privBefore.dmSummarySource, 'llm');
    assert.equal(privBefore.dmRelationSource, 'llm');

    // Saving a new group row with ONLY dmNickname (omitting dmSummary/dmRelation) must NOT inherit privCur sources onto empty values
    mem.upsertProfile({
      groupId: '10087',
      userId: '53002',
      nickname: '新私聊友',
      dmNickname: '茶友',
    });
    const newGrp = mem.listProfiles({ groupId: '10087' }).find((p) => p.userId === '53002');
    assert.equal(newGrp.dmSummary, '');
    assert.equal(newGrp.dmSummarySource, '', '新建群行未传 dmSummary 时不得继承私聊行来源标签');
    assert.equal(newGrp.dmRelationSource, '', '新建群行未传 dmRelation 时不得继承私聊行来源标签');

    // Updating existing group row with ONLY dmNickname must keep cur's empty dm_summary_source rather than inheriting privCur's
    mem.upsertProfile({
      groupId: '10087',
      userId: '53002',
      dmNickname: '茶友二号',
    });
    const updGrp = mem.listProfiles({ groupId: '10087' }).find((p) => p.userId === '53002');
    assert.equal(updGrp.dmSummarySource, '', '更新群行未传 dmSummary 时不得错用私聊行来源标签');

    // Saving group profile with unchanged dmSummary/dmRelation must NOT pollute dm_summary_source as 'manual'
    mem.upsertProfile({
      groupId: '10086',
      userId: '53002',
      nickname: '新私聊友',
      summary: '群里新认识的朋友',
      dmRelation: privBefore.dmRelation,
      dmSummary: privBefore.dmSummary,
    });
    const grpAfter = mem.listProfiles({ groupId: '10086' }).find((p) => p.userId === '53002');
    const privAfter = mem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '53002');
    assert.equal(grpAfter.dmSummarySource, 'llm', '群页保存未修改的私聊摘要不应污染群行 dm_summary_source 为 manual');
    assert.equal(grpAfter.dmRelationSource, 'llm', '群页保存未修改的私聊关系不应污染群行 dm_relation_source 为 manual');
    assert.equal(privAfter.dmSummarySource, 'llm', '私聊权威行 dm_summary_source 应保持 llm');

    mem.upsertProfile({
      groupId: '10086',
      userId: '53002',
      dmSummary: '主人手动改写的私聊专属摘要',
    });
    const grpManual = mem.listProfiles({ groupId: '10086' }).find((p) => p.userId === '53002');
    const privManual = mem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '53002');
    assert.equal(grpManual.dmSummarySource, 'manual');
    assert.equal(privManual.dmSummarySource, 'manual');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 5. Deleting a private profile mid-flight or before DLQ replay must NEVER resurrect the deleted profile
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-del-guard-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    mem.recordEvent({ scope: 'qq:private:54001', userId: '54001', nickname: '待删好友', text: '平时喜欢在公园散步拍猫', isSelf: false, ts: now - 10_000 });
    assert.ok(mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '54001'));

    // Case A: profile deleted while LLM request is in-flight -> commit refuses to recreate row
    const midDelRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '54001',
      nowMs: now,
      allowBootstrapPrivate: true,
      llmConsolidate: async () => {
        mem.deleteProfile({ groupId: 'private', userId: '54001' });
        return {
          relation: '爱拍猫的好友',
          aliases: [],
          tags: ['拍猫'],
          summary: '喜欢在公园散步拍猫的好友。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(midDelRes.ok, false, 'LLM 等待期间档案被删除后提交阶段必须拒绝复活写入');
    assert.equal(midDelRes.reason, 'profile_not_found');
    assert.ok(!mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '54001'), '已删除的私聊档案严禁被提交阶段复活');

    // Case B: DLQ replay after profile deletion must NOT resurrect deleted row
    mem.recordEvent({ scope: 'qq:private:54002', userId: '54002', nickname: '死信好友', text: '晚上习惯听播客做拉伸', isSelf: false, ts: now - 5_000 });
    const dlqFail = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '54002',
      nowMs: now,
      llmConsolidate: async () => { throw new Error('temporary outage'); },
    });
    assert.ok(dlqFail.dlqId > 0, '失败任务应进入 DLQ');
    mem.deleteProfile({ groupId: 'private', userId: '54002' });
    await mem.replayAllPendingDlq({
      llmMemberConsolidate: async () => ({
        relation: '播客好友',
        aliases: [],
        tags: ['播客'],
        summary: '晚上听播客做拉伸。',
        facts: [],
        jokes: [],
        relations: [],
      }),
    });
    assert.ok(!mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '54002'), '后台 DLQ 重放严禁复活用户已删除的私聊档案');

    // Case C: delete + recreate mid-flight on the ONLY (max-rowid) row in a fresh DB (so SQLite reuses rowid=1!) must STILL reject via profile_gen
    {
      const loneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-maxrowid-'));
      let loneMem = null;
      try {
        loneMem = createSqliteMemoryEngine({ stateDir: loneDir, log: () => {} });
        loneMem.recordEvent({ scope: 'qq:private:54003', userId: '54003', nickname: '最大行好友', text: '平时喜欢研究胶片暗房冲洗', isSelf: false, ts: now - 4_000 });
        const replacedRes = await loneMem.consolidateMemberAsync({
          groupId: 'private',
          userId: '54003',
          nowMs: now,
          allowBootstrapPrivate: true,
          llmConsolidate: async () => {
            loneMem.deleteProfile({ groupId: 'private', userId: '54003' });
            loneMem.upsertProfile({ groupId: 'private', userId: '54003', nickname: '全新档案', dmSummary: '重开后的全新空白备注' });
            return {
              relation: '旧整理结果关系',
              aliases: [],
              tags: ['旧胶片'],
              summary: '旧整理结果摘要',
              facts: [],
              jokes: [],
              relations: [],
            };
          },
        });
        assert.equal(replacedRes.ok, false, '即使删除的是最大 rowid 行并复用原 rowid，profile_gen 仍须拦截旧 LLM 结果');
        assert.equal(replacedRes.reason, 'profile_replaced');
        const fresh54003 = loneMem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '54003');
        assert.equal(fresh54003.dmSummary, '重开后的全新空白备注', '重建后的新档案内容不得被旧整理结果覆盖');

        // Also verify DLQ replay after delete+recreate (even reusing rowid=1) refuses to touch successor and marks DLQ discarded
        const dlqFail2 = await loneMem.consolidateMemberAsync({
          groupId: 'private',
          userId: '54003',
          nowMs: now,
          llmConsolidate: async () => { throw new Error('transient outage'); },
        });
        assert.ok(dlqFail2.dlqId > 0);
        loneMem.deleteProfile({ groupId: 'private', userId: '54003' });
        loneMem.upsertProfile({ groupId: 'private', userId: '54003', nickname: '二代全新档案', dmSummary: '二代手工备注' });
        await loneMem.replayAllPendingDlq({
          llmMemberConsolidate: async () => ({
            relation: '旧死信关系',
            aliases: [],
            tags: ['旧死信'],
            summary: '旧死信摘要',
            facts: [{ content: '旧死信不应写入二代档案', kind: 'fact', category: '生活', importance: 4 }],
            jokes: [],
            relations: [],
          }),
        });
        const gen2Prof = loneMem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '54003');
        assert.equal(gen2Prof.dmSummary, '二代手工备注', '旧 DLQ 任务不得写入删后重建的后继档案');
        assert.equal(loneMem.listDlq({ status: 'discarded', limit: 10 }).length, 1, '已失效的旧 DLQ 任务应标记为 discarded');
      } finally {
        safeCloseAndClean(loneMem, loneDir);
      }
    }

    // Case D: lazy bootstrap on missing private row + LLM failure must NOT create orphan profile or DLQ task
    mem.recordEvent({ scope: 'qq:private:54004', userId: '54004', nickname: '缺行失败友', text: '我最近在自学钢琴即兴伴奏', isSelf: false, ts: now - 3_000 });
    mem.deleteProfile({ groupId: 'private', userId: '54004' });
    const dlqBefore = mem.listDlq({ status: 'pending', limit: 50 }).length;
    const failBoot = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '54004',
      nowMs: now,
      allowBootstrapPrivate: true,
      llmConsolidate: async () => { throw new Error('upstream timeout'); },
    });
    assert.equal(failBoot.ok, false);
    assert.equal(failBoot.reason, 'llm_failed_no_bootstrap');
    assert.ok(!mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '54004'), '缺行私聊整理模型失败时不得落地半成品空档案');
    assert.equal(mem.listDlq({ status: 'pending', limit: 50 }).length, dlqBefore, '从未建档的失败整理不得生成无效 DLQ 任务');

    // Case E: lazy bootstrap while user deletes/dismisses the friend mid-flight must NOT recreate or undismiss
    mem.recordEvent({ scope: 'qq:private:54005', userId: '54005', nickname: '在途隐藏友', text: '周末喜欢去海边吹风散步', isSelf: false, ts: now - 2_000 });
    mem.deleteProfile({ groupId: 'private', userId: '54005' });
    const midDismissRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '54005',
      nowMs: now,
      allowBootstrapPrivate: true,
      llmConsolidate: async () => {
        mem.markProfileDeleted('private', '54005');
        return {
          relation: '爱看海的好友',
          aliases: [],
          tags: ['海边'],
          summary: '周末喜欢去海边吹风散步。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(midDismissRes.ok, false, '缺行整理等待期间用户执行删除/隐藏操作时必须取消建档');
    assert.equal(midDismissRes.reason, 'profile_deleted');
    assert.ok(!mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '54005'), '已取消建档后不得存在私聊档案');

    // Case F: lazy bootstrap while another path creates the row mid-flight must NOT overwrite the concurrently created row
    mem.recordEvent({ scope: 'qq:private:54006', userId: '54006', nickname: '并发建档友', text: '晚上习惯喝热牛奶看纪录片', isSelf: false, ts: now - 1_000 });
    mem.deleteProfile({ groupId: 'private', userId: '54006' });
    const midCreateRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '54006',
      nowMs: now,
      allowBootstrapPrivate: true,
      llmConsolidate: async () => {
        mem.upsertProfile({ groupId: 'private', userId: '54006', nickname: '手动新保存', dmSummary: '并发保存的新私聊备注' });
        return {
          relation: '旧空白合成结果',
          aliases: [],
          tags: ['纪录片'],
          summary: '基于旧空白状态生成的摘要',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(midCreateRes.ok, false, '缺行整理等待期间已有另一操作建档时不得覆盖新档案');
    assert.equal(midCreateRes.reason, 'profile_replaced');
    assert.equal(mem.listProfiles({ groupId: 'private' }).find((p) => p.userId === '54006')?.dmSummary, '并发保存的新私聊备注');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 6. Empty filtered input, semantic-backend skipped short-circuit, and hollow LLM object must NOT advance consolidated_at
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-empty-llm-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    // Profile exists, but only bot replies remain in raw_events (stripped by anti-feedback firewall)
    mem.upsertProfile({ groupId: 'private', userId: '55001', nickname: '无自述好友', dmSummary: '旧摘要内容' });
    mem.recordEvent({ scope: 'qq:private:55001', userId: '99999', nickname: '哈基米', text: '早上好呀今天天气不错', isSelf: true, ts: now - 20_000 });
    mem.recordEvent({ scope: 'qq:private:55001', userId: '99999', nickname: '哈基米', text: '记得按时吃午饭哦', isSelf: true, ts: now - 10_000 });

    let llmCalls = 0;
    const filteredOut = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '55001',
      nowMs: now,
      llmConsolidate: async () => {
        llmCalls += 1;
        return { relation: '', aliases: [], tags: [], summary: '', facts: [], jokes: [], relations: [] };
      },
    });
    assert.equal(llmCalls, 0, '防反馈防火墙滤空对话后不得再无谓调用 LLM');
    assert.equal(filteredOut.mode, 'rule');
    assert.equal(filteredOut.insufficientEvents, true);
    assert.equal(filteredOut.consolidatedAt, 0, '过滤后无有效输入时不得推进 consolidated_at');

    // Semantic backend empty short-circuit must tag skipped: true
    const semClient = createSemanticAuxClient({
      getConfig: () => ({ backend: 'antigravity', enabled: true }),
      antigravityChatFn: async () => { throw new Error('should not be invoked'); },
    });
    const shortRes = await semClient.consolidateMemberProfileWithLlm({
      groupId: 'private',
      userId: '55001',
      messages: [],
      dialogueEvents: [],
    });
    assert.equal(shortRes.skipped, true, '空输入短路必须标记 skipped: true');

    // Hollow LLM response (all fields empty) on a profile with real events must NOT advance consolidated_at
    mem.recordEvent({ scope: 'qq:private:55002', userId: '55002', nickname: '空返回好友', text: '最近在练羽毛球反手高远球', isSelf: false, ts: now - 5_000 });
    const hollowRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '55002',
      nowMs: now,
      llmConsolidate: async () => ({
        relation: '',
        aliases: [],
        tags: [],
        summary: '',
        facts: [],
        jokes: [],
        relations: [],
      }),
    });
    assert.equal(hollowRes.mode, 'rule', '模型返回全空对象不得记为 LLM 整理成功');
    assert.equal(hollowRes.consolidatedAt, 0, '模型返回全空对象不得推进 consolidated_at');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 7. Direct addedFacts embedding catches lower-importance new DM facts even when >8 high-importance DM facts already exist
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-embed-dm-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    mem.recordEvent({ scope: 'qq:private:56001', userId: '56001', nickname: '多事实好友', text: '昨天买了一把折叠伞放在通勤包里', isSelf: false, ts: now - 5_000 });
    for (let i = 0; i < 10; i += 1) {
      mem.addFact({
        scope: 'private:56001',
        ownerUid: '56001',
        visibility: 'dm',
        category: '生活',
        content: `已有高权重私聊长期事实编号${i + 1}：常年坚持早起运动`,
        importance: 5,
        nowMs: now - 100_000 + i * 1000,
      });
    }
    const embeddedContents = [];
    const handler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'antigravity' }, allow: { groups: [] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: {
        consolidateMemberProfileWithLlm: async () => ({
          relation: '通勤常聊日常的好友',
          aliases: [],
          tags: ['通勤'],
          summary: '生活规律、注重通勤细节的私聊好友。',
          facts: [{ content: '昨天买了一把折叠伞放在通勤包里', kind: 'episodic', category: '生活', importance: 2 }],
          jokes: [],
          relations: [],
        }),
      },
      embedSingleFactQuietly: (_id, content) => { embeddedContents.push(content); },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });
    const res = await invokeMemoryRoute(handler, {
      method: 'POST',
      pathname: '/api/memory-v2/member-consolidate',
      body: { groupId: 'private', userId: '56001' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.factsAdded, 1);
    assert.ok(
      embeddedContents.some((c) => c.includes('折叠伞')),
      `新增低权重私聊事实不得被前 8 条高权重旧事实挤掉向量同步，实际=${JSON.stringify(embeddedContents)}`,
    );
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 8. /api/memory-v2/flush full-table scan (>120 rows), insufficientEvents non-starvation, error backoff deprioritization, and mid-flight message pending accuracy
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-flush-scale-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();

    // Seed 122 already-fresh high-affinity profiles (would previously fill up listProfiles({ limit: 120 })!)
    for (let i = 0; i < 122; i += 1) {
      const uid = String(60000 + i);
      mem.upsertProfile({
        groupId: '10086',
        userId: uid,
        nickname: `高好感群友${i}`,
        summary: `已整理完成的高好感群友${i}`,
        affinity: 80,
        nowMs: now - 10_000,
      });
      // Mark as fresh LLM-consolidated via manual SQL? Use recordEvent + consolidate or mark manual so they stay out of stale set
      mem.upsertProfile({
        groupId: '10086',
        userId: uid,
        summary: `管理员锁定的高好感群友${i}`,
        affinity: 80,
        nowMs: now - 10_000,
      });
    }

    // Seed 3 trimmed-event ghost profiles (msg_count >= 5, consolidated_at = 0, ZERO raw_events!)
    for (let i = 0; i < 3; i += 1) {
      const uid = String(61000 + i);
      for (let m = 0; m < 6; m += 1) {
        mem.recordEvent({ scope: 'qq:group:10086', groupId: '10086', userId: uid, nickname: `裁剪旧友${i}`, text: `旧消息${m}`, isSelf: false, ts: now - 100_000 + m * 100 });
      }
    }
    // Trim away ghost raw_events directly to simulate maxRawEvents pruning
    const rawDb = new DatabaseSync(mem.dbPath);
    try {
      rawDb.exec(`DELETE FROM raw_events WHERE user_id IN ('61000', '61001', '61002')`);
    } finally {
      rawDb.close();
    }

    // Seed 4 real low-affinity stale profiles BEYOND top 120: 62001..62003 fail transiently on flush #1, 62004 succeeds on flush #2!
    const realUids = ['62001', '62002', '62003', '62004'];
    for (let i = 0; i < realUids.length; i += 1) {
      const uid = realUids[i];
      for (let m = 0; m < 6; m += 1) {
        mem.recordEvent({
          scope: 'qq:group:10086',
          groupId: '10086',
          userId: uid,
          nickname: `低好感待整理${i}`,
          text: `我最近在研究烘焙面包配方第${m + 1}条`,
          isSelf: false,
          ts: now - 200_000 - i * 5000 + m * 100,
        });
      }
    }

    let failFirstThree = true;
    let injectMidFlightFor62004 = false;
    const calledUids = [];
    const handler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'antigravity' }, allow: { groups: ['10086'] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: {
        consolidateMemberProfileWithLlm: async ({ userId }) => {
          calledUids.push(userId);
          if (failFirstThree && ['62001', '62002', '62003'].includes(userId)) {
            throw new Error('transient rate limit');
          }
          if (injectMidFlightFor62004 && userId === '62004') {
            mem.recordEvent({
              scope: 'qq:group:10086',
              groupId: '10086',
              userId: '62004',
              nickname: '低好感待整理3',
              text: '刚出炉又烤了一个法棍想分享给大家',
              isSelf: false,
              ts: Date.now() + 2000,
            });
          }
          return {
            relation: '爱研究烘焙的群友',
            aliases: [],
            tags: ['烘焙'],
            summary: '平时热衷研究烘焙面包配方的活跃群友。',
            facts: [],
            jokes: [],
            relations: [],
          };
        },
      },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });

    // Flush #1: must scan past top-120 AND skip 3 trimmed-event ghosts (0 LLM slots consumed!) to attempt 3 real profiles
    const r1 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.payload.deepConsolidated, 0);
    assert.equal(r1.payload.deepPendingProfiles, 4, '3 个裁剪无语料幽灵应被跳过且不计入剩余，4 个真实待整理成员应准确保留在剩余数中');
    assert.equal(calledUids.length, 3, '无语料旧档案不得占用 3 个 LLM 名额');

    // Flush #2: transient-error profiles are deprioritized so 62004 runs FIRST and is NOT starved!
    failFirstThree = false;
    injectMidFlightFor62004 = true;
    const prevCount = calledUids.length;
    const r2 = await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(calledUids[prevCount], '62004', '上次瞬时失败的候选应退避靠后，第 4 位健康候选必须优先获得处理机会');
    assert.equal(r2.payload.deepConsolidated, 3);
    assert.equal(r2.payload.deepChecked, true);
    // 62004 received a new message mid-flight (ts > consolidatedAt), plus 1 remaining from 62001..62003 => 2 pending!
    assert.equal(r2.payload.deepPendingProfiles, 2, '等待 LLM 期间收到新消息的成员必须在整理后重新计入 deepPendingProfiles');

    // Also verify deepChecked=false when openai-compatible backend has no Base URL
    const noUrlHandler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'openai-compatible', openaiBaseUrl: '' }, allow: { groups: ['10086'] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: { consolidateMemberProfileWithLlm: async () => ({}) },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });
    const rUnready = await invokeMemoryRoute(noUrlHandler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    assert.equal(rUnready.payload.ok, true);
    assert.equal(rUnready.payload.deepChecked, false, '语义后端未就绪时必须返回 deepChecked=false 供前端区分');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 9. /api/memory-v2/flush rule-mode fact embedding + rolling scan cursor past MAX_SCAN (200) & cache limit (500)
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-cursor-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    // Seed 700 trimmed-event ghost profiles (exceeds BOTH MAX_PROBES=200 and FLUSH_CACHE_LIMIT=500!)
    const rawDb = new DatabaseSync(mem.dbPath);
    try {
      const ins = rawDb.prepare(`
        INSERT INTO member_profiles(group_id, user_id, nickname, summary, tags_json, msg_count, last_seen_at, updated_at, consolidated_at)
        VALUES ('10086', ?, ?, '', '[]', 10, ?, ?, 0)
      `);
      rawDb.exec('BEGIN');
      for (let i = 0; i < 700; i += 1) {
        ins.run(String(70000 + i), `幽灵${i}`, now - 10_000 - i, now - 10_000 - i);
      }
      rawDb.exec('COMMIT');
    } finally {
      rawDb.close();
    }
    // Seed 1 real eligible profile with older lastSeenAt so it sits at position 700 (past cache & probe window!)
    for (let m = 0; m < 6; m += 1) {
      mem.recordEvent({
        scope: 'qq:group:10086',
        groupId: '10086',
        userId: '79999',
        nickname: '队尾真实群友',
        text: m === 0 ? '我喜欢麻辣火锅' : `今天也在认真写代码第${m}条`,
        isSelf: false,
        ts: now - 500_000 + m * 100,
      });
    }
    const embeddedIds = [];
    const handler = createMemoryV2Routes({
      getCfg: () => ({ semanticAux: { backend: 'antigravity' }, allow: { groups: ['10086'] } }),
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      botPermissions: {},
      silenceJudge: {},
      sqliteMemory: mem,
      semanticAux: {
        // Return hollow object so consolidateMember falls back to 'rule' mode while rule extraction adds a fact!
        consolidateMemberProfileWithLlm: async () => ({
          relation: '',
          aliases: [],
          tags: [],
          summary: '',
          facts: [],
          jokes: [],
          relations: [],
        }),
      },
      embedSingleFactQuietly: (id) => { embeddedIds.push(id); },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map(), dismissedFriendUids: new Set() }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
    });
    // Stable key-based cursor on unfiltered stableQueue reaches index 700 in exactly 4 flushes (200+200+200+101) despite 500-item cache eviction!
    for (let k = 0; k < 4 && embeddedIds.length === 0; k += 1) {
      await invokeMemoryRoute(handler, { method: 'POST', pathname: '/api/memory-v2/flush' });
    }
    assert.ok(embeddedIds.length >= 1, '即使排在 700+ 幽灵之后且触发 500 项缓存淘汰，稳定键值游标仍应触达并同步新事实向量');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

// 10. Frontend contracts: dedicated private consolidation button, flush pending/unready toast, and merged-card same-platform DM binding
{
  const memJs = fs.readFileSync(path.resolve('public/views/memory-formatters.js'), 'utf8') + '\n' + fs.readFileSync(path.resolve('public/views/memory.js'), 'utf8');
  const auditJs = fs.readFileSync(path.resolve('public/views/memory-audit-wiki.js'), 'utf8');
  assert.ok(memJs.includes('id="memConsolidateDmBtn"'), '私聊专属记忆区必须提供独立的整理私聊画像按钮');
  assert.ok(memJs.includes('⚡ 整理私聊画像') && memJs.includes('⚡ 整理群聊画像'), '群聊与私聊画像整理按钮文案应明确区分作用域');
  assert.ok(memJs.includes("const dmGroupId = String(prof.groupId || '').toLowerCase().startsWith('wechat:') ? 'wechat:private' : 'private';"), '私聊整理按钮与私聊事实写入应按平台区分 private 与 wechat:private');
  assert.ok(memJs.includes("scope: `${dmGroupId}:${prof.userId}`"), '添加私聊事实时应复用 dmGroupId 兼容微信私聊');
  assert.ok(memJs.includes('samePlatformArr'), '跨平台合并卡片必须把私聊展示字段绑定到 primary 同一平台');
  assert.ok(auditJs.includes('r.deepConsolidated') && auditJs.includes('r.deepPendingProfiles'), '消化积压 Toast 应反馈 AI 深度画像整理数与剩余待消化数');
  assert.ok(auditJs.includes('本轮未新增 AI 深度画像，仍有'), '即使本轮 deepConsolidated=0，存在剩余待整理画像时 Toast 也必须明确提示');
  assert.ok(auditJs.includes('r.deepChecked === false'), '语义模型未就绪时 Toast 应与深度检查为零区分提示');
}

// 11. CodeRabbit round-4 hardening: pinned deleteEpoch under >1000 concurrent deletions, discarded DLQ replay accounting, expectedContent stale-vector guard, and group-context flush cache invalidation
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-mem-r4-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();

    // (a) Missing-row private consolidation pinned against >1000 other profile deletions mid-flight
    mem.recordEvent({ scope: 'qq:private:58001', userId: '58001', nickname: '千删保护友', text: '平时喜欢在阳台种薄荷和迷迭香', isSelf: false, ts: now - 5_000 });
    mem.deleteProfile({ groupId: 'private', userId: '58001' });
    // Create fresh engine so initial delete epoch of private:58001 is 0!
    mem.close();
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const pinnedDelRes = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '58001',
      nowMs: now,
      allowBootstrapPrivate: true,
      llmConsolidate: async () => {
        mem.markProfileDeleted('private', '58001');
        for (let i = 0; i < 1150; i += 1) {
          mem.markProfileDeleted('10086', String(80000 + i));
        }
        return {
          relation: '阳台园艺好友',
          aliases: [],
          tags: ['薄荷'],
          summary: '喜欢种薄荷和迷迭香。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(pinnedDelRes.ok, false, '即使在途发生超过 1000 次其他档案删除，受保护的活动删除版本仍不得被淘汰归零');
    assert.equal(pinnedDelRes.reason, 'profile_deleted');
    assert.ok(!mem.listProfiles({ groupId: 'private' }).some((p) => p.userId === '58001'));

    // (b) replayAllPendingDlq separates discarded count from replayed count
    mem.recordEvent({ scope: 'qq:private:58002', userId: '58002', nickname: '计数校验友', text: '每天早上喝一杯美式咖啡提神', isSelf: false, ts: now - 3_000 });
    const dlqOut = await mem.consolidateMemberAsync({
      groupId: 'private',
      userId: '58002',
      nowMs: now,
      llmConsolidate: async () => { throw new Error('llm down'); },
    });
    assert.ok(dlqOut.dlqId > 0);
    mem.deleteProfile({ groupId: 'private', userId: '58002' });
    const batchReplay = await mem.replayAllPendingDlq({
      llmMemberConsolidate: async () => ({
        relation: '咖啡好友',
        aliases: [],
        tags: ['美式'],
        summary: '早起喝美式。',
        facts: [],
        jokes: [],
        relations: [],
      }),
    });
    assert.equal(batchReplay.replayed, 0, '已丢弃的失效死信任务不得计入 replayed 成功数');
    assert.equal(batchReplay.discarded, 1, '已丢弃的失效死信任务应单独计入 discarded');

    // (c) upsertFactEmbedding expectedContent prevents stale vector writeback after edit/archive
    const addedFact = mem.addFact({
      scope: 'private:58003',
      ownerUid: '58003',
      visibility: 'dm',
      category: '喜好',
      content: '原本喜欢抹茶拿铁',
      importance: 4,
      nowMs: now,
    });
    assert.equal(addedFact.ok, true);
    mem.updateFact({ id: addedFact.id, content: '现在改喝冰美式了', nowMs: now + 100 });
    const staleVecOk = mem.upsertFactEmbedding({
      factId: addedFact.id,
      model: 'local-hash-256d',
      vector: [0.5, 0.5, 0.5, 0.5],
      expectedContent: '原本喜欢抹茶拿铁',
    });
    assert.equal(staleVecOk, false, '事实正文在异步向量化期间被修改后不得回写旧内容向量');
    const freshVecOk = mem.upsertFactEmbedding({
      factId: addedFact.id,
      model: 'local-hash-256d',
      vector: [0.5, 0.5, 0.5, 0.5],
      expectedContent: '现在改喝冰美式了',
    });
    assert.equal(freshVecOk, true, '事实正文一致且未归档时应正常写入向量');

  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
}

console.log('✅ test-memory-flush-and-private-consolidate passed');
