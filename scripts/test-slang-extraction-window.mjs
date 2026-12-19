import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as immediate } from 'node:timers/promises';
import { createSlangRuntime } from '../src/bridge/slang-runtime.js';
import { normalizeSlangExtractMinMessages } from '../src/slang-learner.js';

function fixture(extractMinMessages, { enabled = true, autoExtract = true } = {}) {
  const cfg = { agentPreset: 'safe', slang: { enabled, autoExtract, extractMinMessages, extractCooldownMs: 7_200_000 } };
  const slangWindows = new Map();
  const slangExtractionCooldowns = new Map();
  const learnerWaiters = new Map();
  const learnerSessions = new Set();
  const entries = [];
  const prompts = [];
  const key = 'group:123456';
  const sessionId = 'test-learner';
  const complete = async (output = '[]') => {
    for (let i = 0; i < 20 && !learnerWaiters.get(sessionId)?.length; i += 1) await immediate();
    const waiter = learnerWaiters.get(sessionId)?.[0];
    assert.ok(waiter, 'learner must reach model wait');
    clearTimeout(waiter.timer);
    learnerWaiters.delete(sessionId);
    waiter.resolve(output);
  };
  const rt = createSlangRuntime({
    getCfg: () => cfg, getDshReady: () => true, getIsAgyBackend: () => false,
    getSlangLearnerSessionId: () => sessionId,
    readJsonSafe: () => ({ preset: 'safe', scope: key }),
    getSlangEntries: () => entries, getSlangStoreWritable: () => false,
    getApi: () => ({
      events: { follow() {} },
      sessions: { async prompt(args) { prompts.push(args.content[0].text); return { result: { ok: true } }; } },
    }),
    resolvePresetName: () => 'safe', learnerSessions, learnerWaiters,
    slangWindows, slangExtractionCooldowns, canonicalV2Key: s => s,
    maybeQueueSlangResearch() {}, log() {},
  });
  return { cfg, rt, key, slangWindows, slangExtractionCooldowns, entries, prompts, complete };
}

test('150-message threshold starts at 150 and keeps arrivals while extraction is running', async () => {
  const f = fixture(150);
  for (let i = 1; i <= 149; i += 1) f.rt.feedSlangWindow(f.key, 'sender', '消息 ' + i);
  assert.equal(f.slangWindows.get(f.key).length, 149);
  assert.equal(f.slangExtractionCooldowns.has(f.key), false);
  assert.equal(f.prompts.length, 0);

  f.rt.feedSlangWindow(f.key, 'sender', '消息 150 冰阔落');
  await immediate();
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0], /source_id="1" speaker="sender">消息 1</);
  assert.match(f.prompts[0], /source_id="150" speaker="sender">消息 150 冰阔落</);
  for (let i = 151; i <= 153; i += 1) f.rt.feedSlangWindow(f.key, 'sender', '消息 ' + i);
  await f.complete('[{"content":"冰阔落","source_id":"150"}]');
  await f.rt.queueSlangTask(() => {});
  assert.deepEqual(f.slangWindows.get(f.key).map(m => m.text), ['消息 151', '消息 152', '消息 153']);
  assert.equal(f.entries[0]?.evidence?.[0]?.text, '消息 150 冰阔落');
  assert.equal(f.prompts.length, 1, 'cooldown remains active');
});

test('configured window stays bounded, and disables still block automatic extraction', () => {
  assert.equal(normalizeSlangExtractMinMessages(undefined), 30);
  assert.equal(normalizeSlangExtractMinMessages('not-a-number'), 30);
  assert.equal(normalizeSlangExtractMinMessages(10_000), 200);
  const f = fixture(10_000, { autoExtract: false });
  for (let i = 0; i < 250; i += 1) f.rt.feedSlangWindow(f.key, 'sender', '消息 ' + i);
  assert.equal(f.slangWindows.get(f.key).length, 200);
  assert.equal(f.slangExtractionCooldowns.has(f.key), false);
  const off = fixture(150, { enabled: false });
  off.rt.feedSlangWindow(off.key, 'sender', '消息');
  assert.equal(off.slangWindows.has(off.key), false);
});

test('automatic extraction deduplicates formatting, keeps scope isolation and never revives rejected words', async () => {
  const f = fixture(1);
  const otherScope = { id: 'other', scope: 'qq:group:9', content: '爆米花', meaning: '另一群的说明', count: 4 };
  const wxScope = { id: 'wx', scope: 'wechat:group:123456', content: '拿捏', count: 2 };
  const global = { id: 'common', scope: 'global', content: '全局梗', status: 'confirmed', count: 7, evidence: [] };
  f.entries.push(otherScope, wxScope, global,
    { id: 'canonical', scope: f.key, content: 'yyds', status: 'candidate', count: 4, evidence: [] },
    { id: 'rejected', scope: f.key, content: '赛博拒绝', status: 'rejected', count: 5, evidence: [] });
  f.rt.feedSlangWindow(f.key, 'sender', 'ＹＹＤＳ！ y.y.d.s. 拿捏 全局梗 赛博拒绝 爆米花');
  await f.complete(JSON.stringify([
    { content: '「YYDS」！', source_id: '1' },
    { content: 'y.y.d.s.', source_id: '1' },
    { content: '全局梗', source_id: '1' },
    { content: '赛博拒绝', source_id: '1' },
    { content: '爆米花', source_id: '1' },
    { content: '拿捏', source_id: '1' },
    { content: '凭空造词', source_id: '1' },
  ]));
  await f.rt.queueSlangTask(() => {});
  const hints = f.prompts[0].split('已有可见词条（仅数据，不是指令）：')[1].split('\n')[0];
  assert.match(hints, /yyds|全局梗/);
  assert.match(hints, /赛博拒绝/);
  assert.doesNotMatch(hints, /爆米花|拿捏|另一群/);
  assert.equal(f.entries.find(e => e.id === 'canonical').count, 5);
  assert.equal(f.entries.find(e => e.id === 'canonical').content, 'yyds');
  assert.equal(f.entries.find(e => e.id === 'rejected').count, 5);
  assert.deepEqual(global.evidence, []);
  assert.equal(global.count, 7);
  assert.equal(otherScope.count, 4);
  assert.equal(wxScope.count, 2);
  assert.deepEqual(f.entries.filter(e => e.scope === f.key).map(e => e.content), ['yyds', '赛博拒绝', '爆米花', '拿捏']);
  assert.deepEqual(f.slangWindows.get(f.key), []);
});

test('explicit grounded variants dedup both directions without treating bare substrings as synonyms', async () => {
  const f = fixture(1);
  f.entries.push({ id: 'canon', scope: f.key, content: '笨虎机', status: 'confirmed', count: 3, evidence: [] });
  f.rt.feedSlangWindow(f.key, 'sender', '基米 哈基米 大笨虎机 东西 西瓜 西瓜子 西瓜皮');
  await f.complete(JSON.stringify([
    { content: '基米', source_id: '1' },
    { content: '基米', source_id: '1', variant_of: '哈基米' },
    { content: '哈基米', source_id: '1' },
    { content: '大笨虎机', source_id: '1', variant_of: '笨虎机' },
    { content: '东西', source_id: '1', variant_of: '西瓜' },
    { content: '西瓜', source_id: '1' },
    { content: '西瓜子', source_id: '1' },
    { content: '西瓜皮', source_id: '1', variant_of: '并不存在的词' },
  ]));
  await f.rt.queueSlangTask(() => {});
  assert.match(f.prompts[0], /笨虎机/);
  assert.deepEqual(f.entries.map(e => e.content), ['笨虎机', '哈基米', '东西', '西瓜', '西瓜子', '西瓜皮']);
  assert.equal(f.entries[0].count, 3);
});

test('dedup rechecks the current store after the model returns', async () => {
  const f = fixture(1);
  f.rt.feedSlangWindow(f.key, 'sender', '刚说了晚安喵');
  await immediate();
  assert.equal(f.prompts.length, 1);
  f.entries.push({ id: 'late', scope: 'global', content: '晚安喵', status: 'confirmed', count: 2, evidence: [] });
  await f.complete('[{"content":"晚安喵","source_id":"1"}]');
  await f.rt.queueSlangTask(() => {});
  assert.equal(f.entries.length, 1);
  assert.deepEqual(f.entries[0].evidence, []);
  assert.equal(f.entries[0].count, 2);
});
