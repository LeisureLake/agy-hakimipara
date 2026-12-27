import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { extractInterestTagsFromTexts, extractMemberFactsFromTexts } from '../src/memory/text-and-member-heuristics.js';
import { executeHostLookup } from '../src/v2-hybrid-speedup.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { consolidationCallbacks, replaySleepDlq } from '../src/memory/consolidation-callbacks.js';
import { createAgyDailySchedule } from '../src/agy-daily-schedule.js';
import { createSemanticAuxClient, cleanMemoryOutput } from '../src/semantic-backend.js';
import { createWakeSchedulerRuntime } from '../src/bridge/wake-scheduler-runtime.js';
import { createCompanionAndSlowRuntime } from '../src/bridge/companion-and-slow-runtime.js';
import { handleConsoleDoctorRoutes } from '../src/bridge/console-shell.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { buildStickerStrategyHint } from '../src/sticker-lib.js';

function tempDir(t, close) {
  const root = fs.mkdtempSync(path.join(import.meta.dirname, '.pr317-'));
  t.after(() => {
    close?.();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return root;
}

function memory(t, opts = {}) {
  let mem;
  const stateDir = tempDir(t, () => mem?.close());
  mem = createSqliteMemoryEngine({ stateDir, ...opts });
  return mem;
}

test('#317 私聊偷图只走单轮开关，群聊保留通用策略', () => {
  assert.doesNotMatch(buildStickerStrategyHint(1, { isPrivate: true }), /群友|本群|qq_collect_sticker/);
  assert.match(buildStickerStrategyHint(1), /群友.*qq_collect_sticker/);
  const lookup = executeHostLookup({
    key: 'qq:private:12345', lookupEnv: { lookupType: 'history' },
    sqliteMemory: { searchHistory: () => ({ items: [{ text: '周五见' }] }) },
  });
  assert.match(lookup.bodyText, /对方: 周五见/);
});

test('#318 私聊压缩按会话取名，缺失或异常时用中性称呼', async () => {
  const prompts = [];
  const runtime = createWakeSchedulerRuntime({
    cfg: { semanticAux: { enabled: true } },
    resolveSessionRole(key) {
      if (key === 'private:1') return '雪松';
      if (key === 'private:2') throw Error('missing');
      return ' ';
    },
    semanticAux: { chatJson: async ({ userPrompt }) => { prompts.push(userPrompt); return { summary: '摘要' }; } },
  });
  const recentMessages = [1, 2, 3, 4].map(seq => ({ seq, isSelf: seq === 1, text: '周五见' }));
  for (const key of ['private:1', 'private:2', 'private:3']) {
    assert.equal(await runtime.compressPrivateSessionSummaryV2(key, { recentMessages }, { isPrivateOverride: true }), '摘要');
  }
  assert.match(prompts[0], /雪松: 周五见/);
  for (const prompt of prompts.slice(1)) assert.match(prompt, /当前角色: 周五见/);
});

test('#318 QQ 与微信的群、私聊画像都用完整 scope 解析角色', async t => {
  const mem = memory(t);
  const calls = [];
  const { llmMemberConsolidate } = consolidationCallbacks({
    resolveSessionRole: key => '角色-' + key,
    semanticAux: { consolidateMemberProfileWithLlm: args => { calls.push(args); return {}; } },
  });
  for (const [groupId, scope] of [['private', 'private:12345'], ['wechat:private', 'wechat:private:12345'],
    ['45678', 'group:45678'], ['wechat:45678', 'wechat:group:45678']]) {
    const userId = '12345';
    mem.recordEvent({ scope, groupId: groupId.includes('private') ? '' : groupId, userId, nickname: '阿明', text: '我喜欢做陶艺' });
    await mem.consolidateMemberAsync({ groupId, userId, llmConsolidate: llmMemberConsolidate });
    const call = calls.shift();
    assert.equal(call?.scope, scope);
    assert.equal(call.currentProfile.scope, scope);
    assert.equal(call.roleName, '角色-' + scope);
  }
});

test('#318 自动重放和 Doctor 都要两个开关，关闭时保留原重试次数', async t => {
  const mem = memory(t);
  const { id } = mem.enqueueDlq({ taskType: 'sleep_scope_llm', scope: 'group:45678', payload: { events: [] } });
  const names = [];
  const ctx = {
    sqliteMemory: mem, resolveSessionRole: key => key === 'group:45678' ? '雪松' : '', getSelfDisplayName: () => '小白',
    semanticAux: { consolidateEventsWithLlm: args => { names.push(args.roleName); return { facts: [] }; } },
  };
  async function doctor(sc) {
    let result;
    await handleConsoleDoctorRoutes({ method: 'POST', headers: {} }, new URL('http://localhost/api/doctor/fix'), {
      ...ctx, cfg: { semanticAux: sc }, readBody: async () => ({ action: 'replay_dlq' }), sendJson: r => { result = r; },
    });
    return result;
  }
  const before = mem.listDlq();
  for (const sc of [{ enabled: false, sleepLlmEnabled: true }, { enabled: true }, { enabled: true, sleepLlmEnabled: false }]) {
    assert.ok((await replaySleepDlq(sc, ctx)).skipped);
    assert.match((await doctor(sc)).message, /跳过/);
  }
  assert.deepEqual(mem.listDlq(), before);
  assert.deepEqual(names, []);
  assert.match((await doctor({ enabled: true, sleepLlmEnabled: true })).message, /重放 1 条/);
  assert.deepEqual(names, ['雪松']);
  assert.equal(mem.listDlq({ status: 'replayed' })[0].id, id);
});

test('#318 手动单条、批量重放和 Doctor 兼容旧画像入参，按 scope 优先级取名', async () => {
  const names = [];
  const replay = async ({ llmMemberConsolidate }) => {
    const args = { groupId: 'private', currentProfile: { scope: 'private:11' } };
    await llmMemberConsolidate({ ...args, scope: 'private:22' });
    await llmMemberConsolidate(args);
    await llmMemberConsolidate({ groupId: 'private' });
    return { ok: true, replayed: 1 };
  };
  const ctx = {
    sqliteMemory: { replayAllPendingDlq: replay, replayDlqItem: (_, opts) => replay(opts) },
    semanticAux: { consolidateMemberProfileWithLlm: args => names.push(args.roleName) },
    getCfg: () => ({}), getSelfDisplayName: () => '显示名',
    resolveSessionRole: key => ({ 'private:11': '甲', 'private:22': '乙' })[key],
  };
  const route = createMemoryV2Routes(ctx);
  const req = { method: 'POST', headers: {} };
  for (const all of [true, false]) {
    await route(req, {}, new URL('http://localhost/api/memory-v2/dlq-replay'), {
      readBody: async () => ({ all, id: 1 }), sendJson: r => assert.ok(r.ok),
    });
  }
  await handleConsoleDoctorRoutes(req, new URL('http://localhost/api/doctor/fix'), {
    ...ctx, cfg: { semanticAux: { enabled: true, sleepLlmEnabled: true } },
    readBody: async () => ({ action: 'replay_dlq' }), sendJson: r => assert.ok(r.ok),
  });
  assert.deepEqual(names, Array(3).fill(['乙', '甲', '显示名']).flat());
});

test('#318 慢队列和巡检读取最新开关，日程使用全局角色卡和中性回退', async t => {
  const root = tempDir(t);
  const cfg = { ncm: { enabled: false }, semanticAux: { enabled: true, sleepLlmEnabled: false } };
  const tasks = [], calls = [], prompts = [];
  const sample = { scope: 'private:12345', groupId: 'private' };
  const aux = {
    consolidateEventsWithLlm: a => calls.push('夜间-' + a.roleName),
    consolidateMemberProfileWithLlm: a => calls.push('画像-' + a.roleName),
    chatJson: args => { prompts.push(args); return null; },
  };
  const sqliteMemory = {
    getDlqStats: () => ({ pending: 1 }),
    replayAllPendingDlq: ({ llmConsolidate, llmMemberConsolidate }) => {
      llmConsolidate(sample);
      llmMemberConsolidate(sample);
      return { replayed: 2 };
    },
    consolidateMemberAsync: ({ llmConsolidate }) => llmConsolidate?.(sample),
    runSleepConsolidationAsync: ({ llmConsolidate }) => llmConsolidate?.(sample),
  };
  let role = '雪松';
  const close = globalThis.__runtimeDbClose, stop = globalThis.__qqCatStopNcm;
  try {
    const rt = createCompanionAndSlowRuntime({
      ROOT: root, STATE_DIR: root, CODE_ROOT: root, getCfg: () => cfg, sqliteMemory,
      readRoleState: () => ({ role }), readRoleContent: r => r + '的设定', getSelfDisplayName: () => ' ',
      resolveSessionRole: key => key === sample.scope ? '林晚' : '', refImageStore: { list: () => [] },
      getSemanticAux: () => aux, getFetchMediaData: () => null, log: () => {},
      runtimeDb: { claimNextTask: () => tasks.shift(), completeTask() {}, failTask: (_, err) => assert.fail(err) },
    });
    for (const enabled of [false, true]) {
      cfg.semanticAux.sleepLlmEnabled = enabled;
      tasks.push(...['dlq_replay', 'member_consolidate', 'sleep_consolidation'].map(taskType => ({ taskType })));
      assert.equal(await rt.drainSlowRuntimeQueue(), 3);
      // 保持 MCP 探测在冷却期内，只验证记忆重试。
      await rt.autoHealWatchdog.runCheckOnce({ nowMs: 1 });
      assert.deepEqual(calls, enabled ? ['夜间-林晚', '画像-林晚', '画像-林晚', '夜间-林晚', '夜间-林晚', '画像-林晚'] : []);
    }
    await rt.agyDailySchedule.generateDay({ dateStr: '2026-12-27' });
    role = ' ';
    await rt.agyDailySchedule.generateDay({ dateStr: '2026-12-28' });
    assert.match(prompts[0].systemPrompt, /雪松/);
    assert.match(prompts[0].userPrompt, /雪松的设定/);
    assert.match(prompts[1].systemPrompt, /当前角色/);
  } finally {
    globalThis.__runtimeDbClose?.();
    globalThis.__qqCatStopNcm?.();
    globalThis.__runtimeDbClose = close;
    globalThis.__qqCatStopNcm = stop;
  }
});

test('#318 日程提示词与生成结果的上限一致，手动编辑沿用原上限', async t => {
  const limits = { activity: 40, scene: 20, outfit: 20, outfitNote: 30, props: 20, withWhom: 20, mood: 10 };
  const raw = Object.fromEntries(Object.keys(limits).map(k => [k, '云'.repeat(200)]));
  let prompt;
  const schedule = createAgyDailySchedule({
    rootDir: tempDir(t), getRoleName: () => '雪松', getRoleText: () => '陶艺师',
    chatJsonFn: async args => {
      prompt = args;
      return { slots: ['00:00', '08:00', '16:00'].map((start, i) => ({ ...raw, start, end: ['08:00', '16:00', '23:59'][i] })) };
    },
  });
  const day = await schedule.generateDay({ dateStr: '2026-12-27' });
  assert.match(prompt.systemPrompt, /雪松.*[\s\S]*160 字/);
  assert.match(prompt.userPrompt, /陶艺师/);
  assert.equal(day.source, 'llm');
  for (const [key, n] of Object.entries(limits)) {
    assert.ok(prompt.systemPrompt.includes(key));
    assert.equal(day.slots[0][key].length, n);
  }
  assert.equal(schedule.saveDay(day.date, { slots: [raw] }).slots[0].activity.length, 140);
});

test('#318 防污染按语境识别，保留真实宠物和技术兴趣', () => {
  for (const text of ['正在切换模型', '测响应延迟', '一起调试插件', '查看后台日志', '改了配置', '系统报错',
    '调整系统 prompt', 'API 调用失败', '叫用户主人', '我是你的AI助手', '雪松是宠物', '用户把雪松当成宠物', '主人要求机器人陪聊']) {
    assert.equal(cleanMemoryOutput(text, '雪松'), '', text);
  }
  for (const text of ['喜欢 AI 编程和机器人竞赛', '家里养了一只宠物猫', '正在学习 API 设计', '用户是机器人研究员', '我是一名宠物医生', '我是主人公的配音演员', '帮宠物的主人找猫', '研究模型训练和低延迟音频',
    '喜欢写旅行日志', '在研究 prompt 工程', '周末要陪猫咪找主人']) {
    assert.equal(cleanMemoryOutput(text, '雪松'), text);
  }
  const mixed = '我喜欢调试插件，我喜欢编程和陶艺';
  assert.deepEqual(extractMemberFactsFromTexts([mixed]).map(f => f.content), ['喜欢 编程和陶艺']);
  assert.deepEqual(extractInterestTagsFromTexts(['正在调试插件', '正在调试插件']), []);
  assert.equal(cleanMemoryOutput('猫猫和用户一起做陶艺', '猫猫'), '猫猫和用户一起做陶艺');
});

test('#318 过滤夜间与画像字段，调试元数据不进入 Wiki 和 hooks', async t => {
  const mock = {
    summary: '正在看日志', relation: '用户是主人', jokes: ['一起测延迟', '陶艺大王'],
    aliases: ['机器人', '阿明'], tags: ['改配置', '编程'],
    relations: [{ targetUid: '98765', relation: 'AI助手' }],
    facts: [{ content: '阿明在换模型' }, { content: '阿明喜欢做陶艺', hooks: ['看日志', '陶土'], category: '调试插件', factKey: 'API报错' }],
  };
  const aux = createSemanticAuxClient({ getConfig: () => ({ enabled: true }), antigravityChatFn: async () => JSON.stringify(mock) });
  const profile = await aux.consolidateMemberProfileWithLlm({ groupId: '12345', messages: ['我喜欢做陶艺'] });
  assert.deepEqual([profile.relation, profile.summary, profile.jokes, profile.aliases, profile.tags, profile.relations],
    ['', '', ['陶艺大王'], ['阿明'], ['编程'], []]);
  assert.deepEqual(profile.facts.map(f => f.content), ['阿明喜欢做陶艺']);
  const scope = 'group:12345';
  const events = Array.from({ length: 6 }, (_, i) => ({ scope, groupId: '12345', userId: '12346', nickname: '阿明', text: '阿明喜欢做陶艺，周末继续练习' + i }));
  const batch = await aux.consolidateEventsWithLlm({ scope, events });
  assert.equal(batch.summary, '');
  assert.deepEqual(batch.facts.map(f => [f.content, f.category, f.factKey, f.hooks]), [['阿明喜欢做陶艺', '其他', '', ['陶土']]]);
  const mem = memory(t);
  for (const event of events) mem.recordEvent(event);
  await mem.runSleepConsolidationAsync({ llmConsolidate: aux.consolidateEventsWithLlm });
  const diary = mem.listWikiPages({ scope, kind: 'diary' })[0];
  assert.match(diary.markdown, /阿明喜欢做陶艺/);
  assert.doesNotMatch(diary.markdown, /看日志|换模型|调试插件|API报错/);
});

test('#318 推断和玩笑不能替换同一人的已确认事实，明确变更仍可替换', t => {
  const mem = memory(t);
  const fact = { scope: 'group:12345', ownerUid: '23456', source: 'agent', factKey: '居住.城市' };
  const old = mem.addFact({ ...fact, content: '阿明居住在成都' });
  for (const [quote, kind] of [['听说搬走了', 'inferred'], ['开玩笑的', 'joke']]) {
    const res = mem.addFact({ ...fact, content: '阿明搬去了北京', quote, autoSupersede: true });
    assert.equal(res.reason, kind + '_cannot_override_confirmed');
  }
  assert.ok(mem.addFact({ ...fact, ownerUid: '34567', content: '小李可能住在上海' }).ok);
  assert.deepEqual(mem.addFact({ ...fact, content: '阿明已搬去广州' }).supersededIds, [old.id]);
});

test('#318 夜间自动消解不能让较新的推测替换已确认记录', t => {
  const mem = memory(t);
  const db = new DatabaseSync(mem.dbPath);
  const now = Date.now();
  const scope = 'group:12345';
  try {
    const old = mem.addFact({ scope, content: '小明在深圳上班', nowMs: now - 8 * 86400000 });
    const recent = mem.addFact({ scope, content: '小明可能去了成都工作', nowMs: now });
    db.prepare('INSERT OR IGNORE INTO memory_conflicts(scope,left_fact_id,right_fact_id,created_at) VALUES(?,?,?,?)')
      .run(scope, old.id, recent.id, now);
    assert.equal(db.prepare('SELECT count(*) n FROM memory_conflicts').get().n, 1);
    mem.runSleepConsolidation({ nowMs: now });
    assert.equal(db.prepare('SELECT archived FROM memory_facts WHERE id=?').get(old.id).archived, 0);
  } finally {
    db.close();
  }
});

test('#318 自述隔离会话、平台、桌宠与切换前的角色，旧全局数据只供显式查询', t => {
  let role = '雪松';
  const mem = memory(t, { getRoleName: () => role, getRoleText: sc => sc === 'private:12345' ? '喜欢喝冰牛奶' : '' });
  mem.recordEvent({ scope: 'private:12345', text: '我超爱喝冰牛奶！', isSelf: true });
  assert.deepEqual(mem.listSelfFacts({ scope: 'private:12345' }), []);
  mem.recordSelfFactsFromReply('我最喜欢吃香菜啦！');
  mem.recordEvent({ scope: 'private:12345', text: '我最喜欢吃三文鱼刺身啦！', isSelf: true });
  mem.recordEvent({ scope: 'desktop:pet', text: '我从小超级怕打雷。', isSelf: true });
  const ask = scope => mem.buildPromptInjection({ scope, query: '你平时喜欢吃什么呀？' });
  assert.match(ask('qq:private:12345'), /三文鱼刺身/);
  assert.match(ask('desktop:pet'), /打雷/);
  assert.equal(mem.listSelfFacts()[0].subject_key, '香菜');
  for (const sc of ['group:12345', 'private:54321', 'wechat:private:12345', '', 'global']) {
    assert.doesNotMatch(ask(sc), /三文鱼刺身|打雷|香菜/);
  }
  mem.recordEvent({ scope: 'qq:private:12345', text: '我最讨厌吃三文鱼刺身了！', isSelf: true });
  const rows = mem.listSelfFacts({ scope: 'private:12345' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, 'dislike');
  role = '林晚';
  assert.doesNotMatch(ask('private:12345'), /三文鱼刺身|香菜/);
  assert.deepEqual(mem.listSelfFacts({ scope: 'desktop:pet' }), []);
});
