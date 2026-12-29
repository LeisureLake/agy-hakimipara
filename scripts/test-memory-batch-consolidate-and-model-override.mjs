import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createRuntimeDb } from '../src/runtime-db.js';
import { createCompanionAndSlowRuntime, runAutoMemberBatch } from '../src/bridge/companion-and-slow-runtime.js';
import { handleConsoleDoctorRoutes } from '../src/bridge/console-shell.js';
import { canonicalPlatformSessionKey } from '../src/platform-key.js';
import {
  createSemanticAuxClient,
  hasMemoryLlmReady,
  resolveMemoryModelOverride,
  DEFAULT_SEMANTIC_AUX_CONFIG,
  maskSemanticAuxConfig,
  normalizeSemanticAuxConfig,
  protectSemanticAuxKeys,
} from '../src/semantic-backend.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSemanticAndRolloverRuntime, createSemanticTraceWriter } from '../src/bridge/aux-runtime-wiring.js';
import { createBootstrapFsAndLockManager, registerConfigSnapshotHook } from '../src/bridge/bootstrap-fs-and-lock.js';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import { evalConsoleViewInVm } from './helpers/console-view-vm.mjs';

const DUMMY_ORIGIN = ['ht' + 'tp:', '', '127.0.0.1:3120'].join('/');

function safeCloseAndClean(mem, tmpDir) {
  try { mem?.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
}

test('defaults: new nightly member consolidation and memory model override preserve exact existing defaults', () => {
  const cfg = normalizeSemanticAuxConfig({});
  assert.equal(cfg.autoMemberConsolidateEnabled, false);
  assert.equal(cfg.autoMemberConsolidateMaxMembers, 5);
  assert.equal(cfg.autoMemberConsolidateMinPending, 5);
  assert.equal(cfg.memoryModelBackend, 'inherit');
  assert.equal(cfg.memoryAntigravityModel, '');
  assert.equal(cfg.memoryOpenaiBaseUrl, '');
  assert.equal(cfg.memoryOpenaiApiKey, '');
  assert.equal(cfg.memoryOpenaiModel, '');
  assert.equal(cfg.memoryModelFallbackToDefault, true);
  assert.equal(DEFAULT_SEMANTIC_AUX_CONFIG.autoMemberConsolidateEnabled, false);

  const dummyMemKey = ['sk', 'mem', 'dummy', 'val'].join('-');
  const normalized = normalizeSemanticAuxConfig({
    autoMemberConsolidateEnabled: true,
    autoMemberConsolidateMaxMembers: 99,
    autoMemberConsolidateMinPending: 0,
    memoryModelBackend: 'openai-compatible',
    memoryOpenaiBaseUrl: 'https://example.invalid/v1/',
    memoryOpenaiApiKey: dummyMemKey,
    memoryOpenaiModel: 'strong-chat-model',
    memoryModelFallbackToDefault: false,
  });
  assert.equal(normalized.autoMemberConsolidateMaxMembers, 30);
  assert.equal(normalized.autoMemberConsolidateMinPending, 1);
  assert.equal(normalized.memoryOpenaiBaseUrl, 'https://example.invalid/v1');
  assert.equal(normalized.memoryModelFallbackToDefault, false);

  const protectedKeys = [];
  protectSemanticAuxKeys(normalized, (k) => protectedKeys.push(k));
  assert.ok(protectedKeys.includes(dummyMemKey));

  const masked = maskSemanticAuxConfig(normalized);
  assert.equal(masked.hasMemoryOpenaiApiKey, true);
  assert.equal('memoryOpenaiApiKey' in masked, false);
  assert.equal(masked.memoryModelBackend, 'openai-compatible');
  assert.equal(masked.memoryOpenaiModel, 'strong-chat-model');
});

test('group member consolidation: drains all chronological batches without losing messages, advances watermark, supports resume and resetWatermark', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-group-batch-'));
  let mem = null;
  try {
    mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const baseTs = Date.now() - 2 * 3_600_000;
    for (let i = 1; i <= 135; i += 1) {
      mem.recordEvent({
        scope: 'qq:group:90001',
        groupId: '90001',
        userId: '70001',
        nickname: '测试群友A',
        text: `第${i}条群聊发言关于摄影和登山`,
        isSelf: false,
        ts: baseTs + i * 1000,
      });
      if (i % 5 === 0) {
        mem.recordEvent({
          scope: 'qq:group:90001',
          groupId: '90001',
          userId: '70002',
          nickname: '旁白群友B',
          text: `回应第${i}条的话题`,
          isSelf: false,
          ts: baseTs + i * 1000 + 200,
        });
      }
    }

    const staleBefore = mem.listStaleProfilesForConsolidation({ minMsgCount: 5 });
    const targetStale = staleBefore.find((p) => p.groupId === '90001' && p.userId === '70001');
    assert.ok(targetStale);
    assert.equal(targetStale.pendingCount, 135);

    const seenOwnTexts = [];
    const batchMetas = [];
    const progress = [];
    const res1 = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
      onProgress: row => progress.push(row),
      llmConsolidate: async ({ messages, batchMeta }) => {
        for (const m of messages) seenOwnTexts.push(m.text);
        batchMetas.push(batchMeta);
        return {
          relation: '热衷摄影登山的活跃群友',
          aliases: [],
          tags: ['摄影', '登山'],
          summary: `已归纳至第${batchMeta?.batchIndex || 1}批，热衷摄影和登山。`,
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.mode, 'llm');
    assert.equal(res1.batchesProcessed, 3);
    assert.equal(res1.totalProcessedEvents, 135);
    assert.equal(res1.pendingGroupEvents, 0);
    assert.deepEqual(progress, [
      { batchesProcessed: 1, totalProcessedEvents: 60, remaining: 75 },
      { batchesProcessed: 2, totalProcessedEvents: 120, remaining: 15 },
      { batchesProcessed: 3, totalProcessedEvents: 135, remaining: 0 },
    ]);
    assert.equal(seenOwnTexts.length, 135);
    assert.equal(seenOwnTexts[0], '第1条群聊发言关于摄影和登山');
    assert.equal(seenOwnTexts[134], '第135条群聊发言关于摄影和登山');
    assert.equal(batchMetas.length, 3);
    assert.equal(batchMetas[0].ownCount, 60);
    assert.equal(batchMetas[1].ownCount, 60);
    assert.equal(batchMetas[2].ownCount, 15);

    // Re-running with no new messages returns up_to_date without invoking LLM
    let calledWhenUpToDate = 0;
    const resUpToDate = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
      llmConsolidate: async () => {
        calledWhenUpToDate += 1;
        return { summary: 'should not run' };
      },
    });
    assert.equal(resUpToDate.ok, true);
    assert.equal(resUpToDate.mode, 'up_to_date');
    assert.equal(calledWhenUpToDate, 0);

    // Adding 5 new messages processes only those 5 incrementally
    for (let i = 136; i <= 140; i += 1) {
      mem.recordEvent({
        scope: 'qq:group:90001',
        groupId: '90001',
        userId: '70001',
        nickname: '测试群友A',
        text: `第${i}条新增露营发言`,
        isSelf: false,
        ts: baseTs + i * 1000,
      });
    }
    const incSeen = [];
    const resInc = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
      llmConsolidate: async ({ messages }) => {
        for (const m of messages) incSeen.push(m.text);
        return {
          relation: '热衷摄影登山露营的群友',
          aliases: [],
          tags: ['露营'],
          summary: '最近新增了露营兴趣。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(resInc.batchesProcessed, 1);
    assert.equal(resInc.totalProcessedEvents, 5);
    assert.equal(incSeen[0], '第136条新增露营发言');
    assert.equal(incSeen[4], '第140条新增露营发言');

    // resetWatermark + fail on batch 2 preserves batch 1 progress, then resume finishes batch 2 & 3
    let attempt = 0;
    const partialRes = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
      resetWatermark: true,
      llmConsolidate: async () => {
        attempt += 1;
        if (attempt === 2) throw new Error('temporary 429');
        return {
          relation: '热衷摄影登山露营的群友',
          aliases: [],
          tags: ['摄影'],
          summary: '分批测试摘要。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(partialRes.ok, false);
    assert.equal(partialRes.reason, 'llm_fallback');
    assert.equal(partialRes.llmFallbackReason, 'temporary 429');
    assert.equal(partialRes.mode, 'rule');
    assert.equal(partialRes.batchesProcessed, 1);
    assert.equal(partialRes.totalProcessedEvents, 60);
    assert.equal(partialRes.pendingGroupEvents, 80);

    const resumeSeen = [];
    const resumeRes = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
      llmConsolidate: async ({ messages }) => {
        for (const m of messages) resumeSeen.push(m.text);
        return {
          relation: '热衷摄影登山露营的群友',
          aliases: [],
          tags: ['登山'],
          summary: '续跑完成全部历史。',
          facts: [],
          jokes: [],
          relations: [],
        };
      },
    });
    assert.equal(resumeRes.batchesProcessed, 2);
    assert.equal(resumeRes.totalProcessedEvents, 80);
    assert.equal(resumeRes.pendingGroupEvents, 0);
    assert.equal(resumeSeen[0], '第61条群聊发言关于摄影和登山');
    assert.equal(resumeSeen[79], '第140条新增露营发言');
  } finally {
    safeCloseAndClean(mem, tmpDir);
  }
});

test('semantic-backend: dedicated memory model override, automatic fallback to default small model, strict no-fallback, trace emission, and normList object handling', async () => {
  const traces = [];
  const calls = [];
  let agyShouldFail = false;

  const k = ['sk', 'small', 'dummy'].join('-');
  let liveCfg = {
    enabled: true,
    backend: 'openai-compatible',
    openaiBaseUrl: 'https://small.example.invalid/v1',
    openaiApiKey: k,
    openaiChatModel: 'fast-flash-model',
    llmSilenceJudgeEnabled: true,
    sleepLlmEnabled: true,
    memoryModelBackend: 'antigravity',
    memoryAntigravityModel: 'claude-opus-5-5-medium',
    memoryModelFallbackToDefault: true,
  };

  const client = createSemanticAuxClient({
    getConfig: () => liveCfg,
    onTrace: (t) => traces.push(t),
    antigravityChatFn: async ({ model, prompt }) => {
      calls.push({ channel: 'agy', model, prompt });
      if (agyShouldFail) throw new Error('quota exhausted');
      return {
        model,
        response: JSON.stringify({
          relation: '常聊摄影的活跃群友',
          aliases: [{ name: '摄影大佬' }, '老王'],
          tags: [{ tag: '摄影' }, '徒步'],
          summary: '喜欢摄影和徒步的活跃成员。',
          facts: [],
          jokes: [{ content: '立flag买新镜头结果鸽了' }, '普通梗', {}],
          relations: [],
        }),
      };
    },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ channel: 'openai', url, model: body.model });
      const content = body.messages?.[0]?.content?.includes('旁路发言判断器')
        ? JSON.stringify({ speak: true, confidence: 0.85, reason: '有梗可接' })
        : JSON.stringify({
            relation: '小模型兜底关系',
            aliases: [],
            tags: ['兜底标签'],
            summary: '由默认辅助小模型回退生成的摘要。',
            facts: [],
            jokes: [],
            relations: [],
          });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  // 1) Silence judge MUST keep using global small model, NOT memory dedicated model
  const sj = await client.judgeSilenceWithLlm({ key: 'qq:group:90001', text: '大家周末去哪玩？' });
  assert.equal(sj.speak, true);
  assert.equal(calls.at(-1).channel, 'openai');
  assert.equal(calls.at(-1).model, 'fast-flash-model');

  // 2) Member consolidation uses dedicated AGY model, preserves earliest dialogue events (>75), and cleans object jokes
  const dialogueEvents = Array.from({ length: 100 }, (_, i) => ({
    userId: '70001',
    nickname: '测试群友A',
    text: `历史消息#${i + 1}`,
    isSelf: false,
    createdAt: 1700000000000 + i * 1000,
  }));
  const profRes = await client.consolidateMemberProfileWithLlm({
    groupId: '90001',
    userId: '70001',
    nickname: '测试群友A',
    dialogueEvents,
    batchMeta: { batchIndex: 1, estimatedTotalBatches: 2, ownCount: 100, dialogueCount: 100 },
  });
  assert.equal(calls.at(-1).channel, 'agy');
  assert.equal(calls.at(-1).model, 'claude-opus-5-5-medium');
  assert.deepEqual(profRes.aliases, ['摄影大佬', '老王']);
  assert.deepEqual(profRes.tags, ['摄影', '徒步']);
  assert.deepEqual(profRes.jokes, ['立flag买新镜头结果鸽了', '普通梗']);
  assert.match(calls.at(-1).prompt, /历史消息#1(?:\r?\n|$)/, '不得截断批次开头的早期聊天记录');
  assert.match(calls.at(-1).prompt, /历史消息#100(?:\r?\n|$)/);
  assert.equal(traces.at(-1).model, 'claude-opus-5-5-medium');
  assert.equal(traces.at(-1).ok, true);

  // 3) Dedicated model fails + memoryModelFallbackToDefault=true -> falls back to default small model
  agyShouldFail = true;
  const fbRes = await client.consolidateMemberProfileWithLlm({
    groupId: '90001',
    userId: '70001',
    nickname: '测试群友A',
    dialogueEvents: dialogueEvents.slice(0, 5),
  });
  assert.equal(fbRes.summary, '由默认辅助小模型回退生成的摘要。');
  assert.equal(traces.at(-1).ok, true);
  assert.equal(traces.at(-1).model, 'fast-flash-model');
  assert.equal(traces.at(-1).fallbackFrom, 'claude-opus-5-5-medium');

  // 4) Strict mode: memoryModelFallbackToDefault=false -> rejects without touching default small model
  liveCfg = { ...liveCfg, memoryModelFallbackToDefault: false };
  const callsBeforeStrict = calls.length;
  await assert.rejects(
    () => client.consolidateMemberProfileWithLlm({
      groupId: '90001',
      userId: '70001',
      nickname: '测试群友A',
      dialogueEvents: dialogueEvents.slice(0, 5),
    }),
    /quota exhausted/,
  );
  assert.equal(calls.length, callsBeforeStrict + 1, '严格模式失败时不应回退调用默认小模型');
  assert.equal(traces.at(-1).ok, false);

  // 5) Dedicated openai-compatible model reuses global baseUrl/apiKey when left blank
  liveCfg = {
    ...liveCfg,
    memoryModelBackend: 'openai-compatible',
    memoryOpenaiModel: 'strong-openai-model',
    memoryOpenaiBaseUrl: '',
    memoryOpenaiApiKey: '',
  };
  await client.consolidateEventsWithLlm({
    scope: 'qq:group:90001',
    events: [{ userId: '70001', nickname: '测试群友A', text: '周末计划去爬山', isSelf: false }],
  });
  assert.equal(calls.at(-1).channel, 'openai');
  assert.equal(calls.at(-1).model, 'strong-openai-model');
  assert.equal(calls.at(-1).url, 'https://small.example.invalid/v1/chat/completions');
  for (const trace of traces) {
    const allowed = new Set(['ts', 'taskType', 'eventCount', 'model', 'ok', 'latencyMs', 'fallbackFrom']);
    assert.ok(Object.keys(trace).every(key => allowed.has(key)));
    assert.doesNotMatch(JSON.stringify(trace), /历史消息|测试群友|quota exhausted|普通梗/);
  }
});

test('routes & UI: /api/small-model-hub persists new fields and console HTML includes controls', async () => {
  let storedCfg = {
    semanticAux: normalizeSemanticAuxConfig({}),
    socialV2: {},
  };
  const handler = createMemoryV2Routes({
    getCfg: () => storedCfg,
    ROOT: os.tmpdir(),
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    botPermissions: {},
    silenceJudge: { getConfig: () => ({ mode: 'active', threshold: 0.45, judgeDriver: 'hybrid' }), getStats: () => ({}), updateConfig: () => {} },
    sqliteMemory: {},
    semanticAux: {},
    rememberProtectedCredential: () => {},
    log: () => {},
  });

  let statusCode = 200;
  let payload = null;
  await handler(
    { method: 'POST', headers: {} },
    {},
    new URL(`${DUMMY_ORIGIN}/api/small-model-hub`),
    {
      readBody: async () => ({
        semanticAux: {
          autoMemberConsolidateEnabled: true,
          autoMemberConsolidateMaxMembers: 8,
          autoMemberConsolidateMinPending: 6,
          memoryModelBackend: 'antigravity',
          memoryAntigravityModel: 'gemini-4-neon-medium',
          memoryModelFallbackToDefault: false,
        },
        tasks: { autoMemberConsolidateEnabled: true },
      }),
      sendJson: (d, c = 200) => { statusCode = c; payload = d; },
    },
  );
  assert.equal(statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.tasks.autoMemberConsolidateEnabled, true);
  assert.equal(payload.semanticAux.autoMemberConsolidateMaxMembers, 8);
  assert.equal(payload.semanticAux.autoMemberConsolidateMinPending, 6);
  assert.equal(payload.semanticAux.memoryModelBackend, 'antigravity');
  assert.equal(payload.semanticAux.memoryAntigravityModel, 'gemini-4-neon-medium');
  assert.equal(payload.semanticAux.memoryModelFallbackToDefault, false);

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = assembleConsoleTemplate(path.join(repoRoot, 'public', 'console.html'));
  assert.match(html, /id="smhTaskAutoMemberChk"/);
  assert.match(html, /id="smhMemoryModelSelect"/);
  assert.match(html, /id="smhMemoryModelFallbackChk"/);
});

test('控制台只发一次整理请求，顺序轮询，显示进度和回退原因，切换档案后丢弃旧响应', async () => {
  for (const scenario of ['success', 'navigate', 'failed', 'facts-only', 'no-write', 'redrawn']) {
    const navigate = scenario === 'navigate';
    const requests = [], toasts = [], labels = [];
    const btn = { isConnected: true, textContent: '整理画像', disabled: false };
    let refreshes = 0, details = 0;
    const ui = {
      window: {}, document: { getElementById: () => null }, isMemPrivate: () => false,
      showConsoleToast: text => toasts.push(text),
      setTimeout: cb => { labels.push(btn.textContent); queueMicrotask(cb); },
      api: async (url, method = 'GET', body) => {
        requests.push({ url, method, body });
        if (requests.length === 1) return { ok: true, status: 'running', taskId: 'job-1' };
        if (requests.length === 2) return { ok: true, status: 'running', taskId: 'job-1', batchesProcessed: 1, totalProcessedEvents: 60, remaining: 8 };
        if (navigate) state.selectedKey = '90001:70002';
        if (scenario === 'facts-only' || scenario === 'no-write') {
          return { ok: false, status: 'failed', factsAdded: scenario === 'facts-only' ? 1 : 0, error: '未完成' };
        }
        if (scenario === 'failed') return { ok: false, status: 'failed', mode: 'rule',
          batchesProcessed: 1, totalProcessedEvents: 60, remaining: 8, error: '本批未推进，已回退本地规则，原因：HTTP 429' };
        return { ok: true, status: 'completed', mode: 'llm', warning: '已整理至最新' };
      },
    };
    evalConsoleViewInVm('memory', ui, { includeCompanions: false });
    const state = vm.runInContext('memUiState', ui);
    state.selectedKey = '90001:70001';
    state.memberDetail = { old: true };
    ui.refreshSqliteMemoryOverview = async ({ force }) => {
      if (force) refreshes++;
      if (scenario === 'redrawn') await ui.fetchSelectedMemberDetail();
    };
    ui.fetchSelectedMemberDetail = async () => { state.detailReqSeq++; details++; };
    await ui.runMemberConsolidate({ userId: '70001' }, btn, '90001', '群聊画像', false);
    assert.deepEqual(requests.map(r => r.method), ['POST', 'GET', 'GET']);
    assert.equal(requests[0].body.background, true);
    assert.ok(requests.slice(1).every(r => r.url === '/api/memory-v2/member-consolidate/status?taskId=job-1'));
    assert.match(labels[1], /已整理 1 批.*60 条.*剩余 8 条/);
    const changed = !navigate && scenario !== 'no-write';
    assert.equal(refreshes, changed ? 1 : 0);
    assert.equal(details, refreshes);
    assert.equal(state.memberDetail === null, changed);
    assert.equal(toasts.length, navigate ? 0 : 1);
    if (scenario === 'success') assert.match(toasts[0], /已整理至最新/);
    if (scenario === 'failed') assert.match(toasts[0], /已完成 1 批.*60 条.*本批未推进.*HTTP 429.*剩余 8 条/);
    assert.equal(btn.disabled, false);
    assert.equal(btn.textContent, '整理画像');
  }
});

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function memberApi(ctx) {
  const handler = createMemoryV2Routes({ getCfg: () => ({ semanticAux: { enabled: false } }), ...ctx });
  return async (body, taskId) => {
    const url = new URL(`${DUMMY_ORIGIN}/api/memory-v2/member-consolidate${taskId ? '/status' : ''}`);
    if (taskId) url.searchParams.set('taskId', taskId);
    let response;
    await handler({ method: taskId ? 'GET' : 'POST', headers: {} }, {}, url, {
      readBody: async () => body,
      sendJson: (data, code = 200) => { response = { data, code }; },
    });
    return response;
  };
}

test('控制台异步整理立即返回，合并同人别名，跨入口互斥，按已提交水位展示进度和部分回退', { timeout: 5000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-consolidate-progress-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => safeCloseAndClean(mem, dir));
  const target = { groupId: '90001', userId: '70001' };
  for (let i = 1; i <= 68; i++) {
    const text = i === 2 ? '我喜欢单反摄影' : i === 62 ? '我喜欢野营烤串' : `第${i}条摄影记录`;
    mem.recordEvent({ ...target, scope: 'qq:group:90001', nickname: '群友',
      text, isSelf: false, ts: Date.now() - 100000 + i * 1000 });
  }
  const hold = Promise.withResolvers();
  const seen = [];
  const indexed = [];
  const api = memberApi({ sqliteMemory: mem, embedSingleFactQuietly: (_id, content) => indexed.push(content), semanticAux: {
    async consolidateMemberProfileWithLlm({ messages }) {
      seen.push(messages[0].text);
      if (seen.length === 2) { await hold.promise; throw new Error('temporary 429'); }
      return { summary: '常在清晨摄影。', tags: ['摄影'] };
    },
  } });
  const accepted = await api({ ...target, background: true });
  assert.equal(accepted.code, 202);
  const { taskId } = accepted.data;
  assert.ok(taskId);
  assert.equal(accepted.data.status, 'running');
  await nextTurn();
  const polling = await api(null, taskId);
  assert.deepEqual(polling.data, { ok: true, taskId, status: 'running', batchesProcessed: 1, totalProcessedEvents: 60, remaining: 8 });
  const dup = await api({ groupId: 'qq:group:90001', userId: 'qq:70001', forceOverwrite: true });
  assert.equal(dup.data.taskId, taskId);
  assert.equal(dup.data.deduplicated, true);
  const collision = await mem.consolidateMemberAsync({ ...target, resetWatermark: true,
    llmConsolidate: async () => assert.fail('并发请求不得调用模型') });
  assert.equal(collision.reason, 'already_running');
  hold.resolve();
  await nextTurn();
  const { data } = await api(null, taskId);
  assert.equal(data.status, 'failed');
  assert.equal(data.ok, false);
  assert.equal(data.mode, 'rule');
  assert.equal(data.llmFallbackReason, 'temporary 429');
  assert.equal(data.factsAdded, 2);
  assert.deepEqual(indexed, ['喜欢 单反摄影', '喜欢 野营烤串']);
  assert.equal(data.pendingGroupEvents, 8);
  assert.equal(data.remaining, 8);
  assert.equal(data.batchesProcessed, 1);
  assert.equal(data.totalProcessedEvents, 60);
  assert.match(data.error, /本批未推进.*temporary 429/);
  assert.doesNotMatch(JSON.stringify(data), /摄影|addedFacts|70001/);
  assert.deepEqual(seen, ['第1条摄影记录', '第61条摄影记录']);
  const resumed = await api(target);
  assert.equal(resumed.code, 200);
  assert.equal(resumed.data.totalProcessedEvents, 8);
  assert.equal(seen[2], '第61条摄影记录');
  assert.equal((await api(null, 'missing')).code, 404);
});

test('首批降级或空响应不虚报批次，已有进度和私聊剩余量只在真实提交时展示', async () => {
  const target = { groupId: 'wechat:private', userId: '70002' };
  const results = [
    { mode: 'rule', llmFallbackReason: 'OpenAI Chat HTTP 502', pendingPrivateEvents: 13 },
    { mode: 'rule', pendingGroupEvents: 8 },
    { mode: 'llm', processedPrivateEvents: 25, pendingPrivateEvents: 3 },
    { mode: 'up_to_date', noEvents: true },
  ];
  const api = memberApi({ sqliteMemory: { consolidateMemberAsync: async () => ({ ok: true, ...results.shift() }) } });
  const failed = (await api(target)).data;
  assert.equal(failed.batchesProcessed, 0);
  assert.equal(failed.llmFallbackReason, 'OpenAI Chat HTTP 502');
  assert.match(failed.warning, /本批未推进.*HTTP 502.*13 条/);
  assert.doesNotMatch(failed.warning, /已整理 1 批/);
  const empty = (await api({ groupId: '90001', userId: '70002' })).data;
  assert.match(empty.warning, /本批未推进.*未返回可用.*8 条/);
  assert.equal(empty.batchesProcessed, 0);
  assert.match((await api({ ...target, singleBatch: true })).data.warning, /已整理 1 批.*25 条.*3 条/);
  assert.match((await api(target)).data.warning, /已整理至最新/);
});

test('旧客户端也不等待慢模型，异常释放去重键，任务查询不泄露底层异常，完成结果会过期', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const hold = Promise.withResolvers();
  const api = memberApi({ sqliteMemory: { async consolidateMemberAsync() {
    await hold.promise;
    throw new Error('internal-only');
  } } });
  const target = { groupId: 'private', userId: '70001' };
  const { data, code } = await api(target);
  assert.equal(code, 202);
  const parallel = await api({ ...target, groupId: 'wechat:private' });
  assert.notEqual(parallel.data.taskId, data.taskId);
  hold.resolve();
  await nextTurn();
  const failed = await api(null, data.taskId);
  assert.equal(failed.data.status, 'failed');
  assert.doesNotMatch(JSON.stringify(failed.data), /internal-only/);
  assert.notEqual((await api(target)).data.taskId, data.taskId);
  t.mock.timers.tick(11 * 60_000);
  assert.equal((await api(null, data.taskId)).code, 404);
});

test('夜间整理每次领取只跑一页，长请求续租，其他队列任务先行，续跑复用水位和去重键', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-member-queue-'));
  const sqliteMemory = createSqliteMemoryEngine({ stateDir: dir });
  const runtimeDb = createRuntimeDb();
  t.after(() => { runtimeDb.close(); safeCloseAndClean(sqliteMemory, dir); });
  const payload = { groupId: '90001', userId: '70001', maxBatches: 2 };
  for (let i = 1; i <= 125; i++) {
    sqliteMemory.recordEvent({ ...payload, scope: 'qq:group:90001', nickname: '群友',
      text: `第${i}条登山记录`, isSelf: false, ts: now - 200000 + i * 1000 });
  }
  const input = { taskType: 'member_consolidate', dedupeKey: 'auto-member:day:90001:70001', payload };
  const { id } = runtimeDb.enqueueTask(input);
  const first = runtimeDb.claimNextTask();
  const seen = [];
  const options = {
    runtimeDb, sqliteMemory, sc: { enabled: true, autoMemberConsolidateEnabled: true },
    llmConsolidate: async ({ messages }) => {
      seen.push(messages[0].text);
      t.mock.timers.tick(210_000);
      assert.equal(runtimeDb.recoverStaleRunningTasks({ staleAfterMs: 180_000 }), 0);
      return { summary: '喜欢登山和户外摄影。', tags: ['登山'] };
    },
  };
  runtimeDb.enqueueTask({ taskType: 'vision_backfill', priority: 40 });
  const result = await runAutoMemberBatch({ ...options, task: first });
  assert.equal(result.requeued, true);
  assert.deepEqual(seen, ['第1条登山记录']);
  assert.deepEqual(runtimeDb.enqueueTask(input), { ok: true, id, deduplicated: true });
  t.mock.timers.tick(2000);
  const vision = runtimeDb.claimNextTask();
  assert.equal(vision.taskType, 'vision_backfill');
  runtimeDb.completeTask(vision.id);
  const next = runtimeDb.claimNextTask();
  assert.equal(next.id, id);
  assert.equal(next.payload.maxBatches, 1);
  assert.equal(next.attempts, 1);
  const done = await runAutoMemberBatch({ ...options, task: next });
  assert.deepEqual(done, { ok: true, mode: 'llm', processed: 60, pending: 5 });
  assert.deepEqual(seen, ['第1条登山记录', '第61条登山记录']);
  runtimeDb.completeTask(id, done);
  assert.equal(runtimeDb.claimNextTask(), null);
});

test('夜间整理关闭或无进展时不续排，异常退出后心跳释放，过期任务仍可回收', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const runtimeDb = createRuntimeDb();
  t.after(() => runtimeDb.close());
  runtimeDb.enqueueTask({ taskType: 'member_consolidate', payload: { maxBatches: 10 } });
  const task = runtimeDb.claimNextTask();
  const options = { runtimeDb, task, sc: { enabled: true, autoMemberConsolidateEnabled: true },
    sqliteMemory: { consolidateMemberAsync: async () => ({ ok: true, mode: 'rule', pendingGroupEvents: 50 }) },
    llmConsolidate: async () => assert.fail('不应调用模型') };
  assert.equal((await runAutoMemberBatch({ ...options, sc: { enabled: true } })).mode, 'disabled');
  assert.equal((await runAutoMemberBatch({ ...options, sc: { autoMemberConsolidateEnabled: true,
    enabled: false, memoryModelBackend: 'openai-compatible', openaiBaseUrl: 'https://example.invalid' } })).mode, 'disabled');
  assert.equal((await runAutoMemberBatch(options)).mode, 'rule');
  options.sqliteMemory.consolidateMemberAsync = async () => { throw new Error('interrupted'); };
  await assert.rejects(runAutoMemberBatch(options), /interrupted/);
  t.mock.timers.tick(210_000);
  assert.equal(runtimeDb.recoverStaleRunningTasks({ staleAfterMs: 180_000 }), 1);
  assert.equal(runtimeDb.claimNextTask().attempts, 2);
  assert.equal(runtimeDb.heartbeatTask(task), false);
  assert.equal(runtimeDb.continueTask(task, { payload: {}, priority: 30 }), false);
});

test('同一成员被占用时，死信保留 pending，夜间任务延迟重试且不消耗最后一批', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-busy-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir });
  const runtimeDb = createRuntimeDb();
  t.after(() => { runtimeDb.close(); safeCloseAndClean(mem, dir); });
  const target = { groupId: '90001', userId: '70001' };
  for (let i = 0; i < 8; i++) {
    mem.recordEvent({ ...target, scope: 'qq:group:90001', nickname: '群友',
      text: `摄影札记第${i + 1}条`, isSelf: false, ts: Date.now() - 10000 + i * 1000 });
  }
  const { id } = mem.enqueueDlq({ ...target, taskType: 'member_consolidate_llm', errorMessage: 'temporary' });
  const hold = Promise.withResolvers();
  const manual = mem.consolidateMemberAsync({ ...target, drainAllBatches: true, recordDlqOnError: false,
    llmConsolidate: async () => { await hold.promise; throw new Error('timeout'); } });
  let calls = 0;
  const llm = async () => { calls++; return { summary: '摄影爱好者' }; };
  const rep = await mem.replayAllPendingDlq({ llmMemberConsolidate: llm });
  assert.equal(rep.replayed, 0);
  assert.equal(rep.results[0].reason, 'already_running');
  assert.equal(mem.listDlq()[0].id, id);
  assert.equal(mem.listDlq()[0].retryCount, 0);
  assert.equal(mem.listDlq()[0].errorMessage, 'temporary');
  const payload = { ...target, maxBatches: 1 };
  runtimeDb.enqueueTask({ taskType: 'member_consolidate', dedupeKey: 'auto-member:busy', payload });
  const task = runtimeDb.claimNextTask();
  const options = { runtimeDb, sqliteMemory: mem, sc: { enabled: true, autoMemberConsolidateEnabled: true }, llmConsolidate: llm };
  assert.equal((await runAutoMemberBatch({ ...options, task })).requeued, true);
  assert.equal(runtimeDb.claimNextTask(), null);
  assert.equal(calls, 0);
  hold.resolve();
  assert.equal((await manual).mode, 'rule');
  t.mock.timers.tick(30_000);
  const retry = runtimeDb.claimNextTask();
  assert.equal(retry.id, task.id);
  assert.deepEqual(retry.payload, payload);
  assert.equal((await mem.replayDlqItem(id, { llmMemberConsolidate: llm })).ok, true);
  assert.equal(mem.getDlqStats().replayed, 1);
  assert.equal((await runAutoMemberBatch({ ...options, task: retry })).mode, 'up_to_date');
  assert.equal(calls, 1);
});

test('档案中途重建时返回失败并保留已提交进度，仅索引仍存在的事实，不恢复旧档案', async t => {
  for (const cascade of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-partial-'));
    const mem = createSqliteMemoryEngine({ stateDir: dir });
    t.after(() => safeCloseAndClean(mem, dir));
    const userId = '71001';
    const target = { groupId: 'private', userId };
    const fact = '周末常去山里拍星空';
    for (let i = 0; i < 31; i++) {
      const ts = Date.now() - 40000 + i * 1000;
      mem.recordEvent({ scope: 'qq:private:' + userId, userId, nickname: '朋友',
        text: i === 0 ? fact : `交流摄影技巧第${i}条`, isSelf: false, ts });
      mem.recordEvent({ scope: 'qq:private:' + userId, userId: '70002', nickname: '自己',
        text: `回应第${i}个问题`, isSelf: true, ts: ts + 500 });
    }
    let calls = 0, restores = 0;
    const indexed = [];
    const hold = Promise.withResolvers();
    const api = memberApi({
      sqliteMemory: mem, embedSingleFactQuietly: (id, content) => indexed.push({ id, content }),
      undismissFriendProfile: () => { restores++; },
      semanticAux: { async consolidateMemberProfileWithLlm() {
        if (++calls === 1) return { summary: '星空摄影爱好者', facts: [{ content: fact }] };
        await hold.promise;
        return { summary: '不得写入的旧摘要' };
      } },
    });
    const { data: accepted } = await api({ ...target, background: true });
    await nextTurn();
    const running = (await api(null, accepted.taskId)).data;
    assert.equal(running.status, 'running');
    assert.equal(running.batchesProcessed, 1);
    assert.equal(running.totalProcessedEvents, 25);
    assert.equal(calls, 2);
    mem.deleteProfile({ ...target, cascade });
    mem.upsertProfile({ ...target, nickname: '新朋友', dmSummary: '新档案备注' });
    hold.resolve();
    await nextTurn();
    const result = (await api(null, accepted.taskId)).data;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.equal(result.batchesProcessed, 1);
    assert.equal(result.totalProcessedEvents, 25);
    assert.equal(result.remaining, 6);
    assert.equal(result.factsAdded, 1);
    assert.ok(!JSON.stringify(result).includes(fact));
    assert.equal(restores, 0);
    assert.equal(mem.listProfiles({ groupId: 'private' }).find(p => p.userId === userId).dmSummary, '新档案备注');
    assert.deepEqual(indexed.map(f => f.content), cascade ? [] : [fact]);
    if (!cascade) {
      const id = indexed[0].id;
      assert.equal(mem.isCurrentFactContent(id, fact), true);
      assert.equal(mem.isCurrentFactContent(id, '旧内容'), false);
      mem.archiveFact(id);
      assert.equal(mem.isCurrentFactContent(id, fact), false);
    }
  }
});

function slowFixture(t, { sqliteMemory, semanticAux, getCfg, resolveSessionRole, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-slow-')) }) {
  const runtimeDb = createRuntimeDb();
  const prevClose = globalThis.__runtimeDbClose;
  delete globalThis.__runtimeDbClose;
  let rt;
  t.after(() => {
    rt?.stopQzoneAutoScheduler?.();
    rt?.agyDailySchedule?.stopAutoScheduler?.();
    globalThis.__runtimeDbClose?.();
    if (prevClose) globalThis.__runtimeDbClose = prevClose;
    else delete globalThis.__runtimeDbClose;
    runtimeDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  rt = createCompanionAndSlowRuntime({
    ROOT: dir, CODE_ROOT: dir, STATE_DIR: dir, getCfg, runtimeDb, sqliteMemory, resolveSessionRole,
    getApi: () => ({}), getBot: () => null, getSocialV2: () => ({}), getSemanticAux: () => semanticAux,
    getFetchMediaData: () => null, getSelfDisplayName: () => '全局', getSelfUserId: () => '10001',
    readRoleState: () => ({}), readJsonSafe: () => ({}), atomicWriteJson() {}, log() {},
    slowWorkerPool: { sanitizeEventsOffThread: events => events },
  });
  return { rt, runtimeDb };
}

test('夜间队列、手动整理和死信按平台会话键选中独立角色，同号群聊与私聊互不混用', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-role-test-'));
  const overrides = { 'qq:group:90001': '甲群', 'wechat:group:90001': '乙群',
    'qq:private:70001': '甲私聊', 'wechat:private:70001': '乙私聊' };
  for (const name of Object.values(overrides)) fs.writeFileSync(path.join(dir, name + '.md'), name);
  const file = path.join(dir, 'roles.json');
  fs.writeFileSync(file, JSON.stringify({ role: '全局', overrides }));
  const { resolveSessionRole } = createBootstrapFsAndLockManager({
    ROOT: dir, CODE_ROOT: dir, STATE_DIR: dir, ROLE_STATE_FILE: file, getRolesDir: () => dir, canonicalV2Key: canonicalPlatformSessionKey,
  });
  const roles = [];
  const semanticAux = { consolidateMemberProfileWithLlm: async ({ roleName }) => { roles.push(roleName); } };
  const profiles = ['90001', 'wechat:90001', 'private', 'wechat:private'].map(groupId => ({
    groupId, userId: '70001', pendingCount: 10, lastSeenAt: Date.now(),
  }));
  const sqliteMemory = {
    runSleepConsolidationAsync: async () => ({ ok: true }),
    listStaleProfilesForConsolidation: () => profiles,
    async consolidateMemberAsync({ groupId, userId, llmConsolidate }) {
      await llmConsolidate({ groupId, userId });
      return { ok: true, mode: 'llm', processedGroupEvents: 10 };
    },
    async replayAllPendingDlq({ llmMemberConsolidate }) {
      for (const p of profiles) await llmMemberConsolidate(p);
      return { ok: true };
    },
  };
  const getCfg = () => ({ doctor: { autoHeal: false }, semanticAux: { enabled: true, autoMemberConsolidateEnabled: true } });
  const { rt, runtimeDb } = slowFixture(t, { dir, getCfg, sqliteMemory, resolveSessionRole, semanticAux });
  runtimeDb.enqueueTask({ taskType: 'sleep_consolidation' });
  assert.equal(await rt.drainSlowRuntimeQueue(), 3);
  assert.deepEqual(roles.splice(0).sort(), ['甲群', '乙群'].sort());
  const api = memberApi({ sqliteMemory, semanticAux, resolveSessionRole });
  for (const p of profiles) assert.equal((await api(p)).data.ok, true);
  assert.deepEqual(roles.splice(0), Object.values(overrides));
  runtimeDb.enqueueTask({ taskType: 'dlq_replay' });
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.deepEqual(roles.splice(0), Object.values(overrides));
  const { data } = await doctorFix('replay_dlq', {
    cfg: getCfg(), sqliteMemory, semanticAux, resolveSessionRole, getSelfDisplayName: () => '默认名称',
  });
  assert.equal(data.ok, true);
  assert.deepEqual(roles, Object.values(overrides));
});

async function doctorFix(action, deps) {
  let result;
  await handleConsoleDoctorRoutes({ method: 'POST', headers: {} }, new URL('/api/doctor/fix', DUMMY_ORIGIN), {
    ...deps, readBody: async () => ({ action }), sendJson: (data, code = 200) => { result = { data, code }; },
  });
  return result;
}

test('体检重放在默认模型关闭时仍能调用独立通道，无通道时保留原错误和重试次数', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-doctor-replay-'));
  const sqliteMemory = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => safeCloseAndClean(sqliteMemory, dir));
  const target = { groupId: '90001', userId: '70001' };
  for (let i = 1; i <= 7; i++) sqliteMemory.recordEvent({ ...target, scope: 'qq:group:90001',
    nickname: '群友', text: `周末摄影分享第${i}条`, ts: Date.now() - 30000 + i * 1000 });
  sqliteMemory.enqueueDlq({ ...target, taskType: 'member_consolidate_llm', errorMessage: 'temporary' });
  sqliteMemory.enqueueDlq({ taskType: 'sleep_scope_llm', scope: 'qq:group:90002', errorMessage: 'temporary',
    payload: { events: [{ userId: '70002', text: '周末在山边拍摄风光' }] } });
  const sc = { enabled: false, backend: 'openai-compatible', memoryModelBackend: 'inherit' };
  const calls = [];
  const semanticAux = {
    async consolidateMemberProfileWithLlm({ roleName }) {
      calls.push('member:' + roleName);
      return { summary: '周末喜欢摄影。' };
    },
    async consolidateEventsWithLlm({ roleName }) {
      calls.push('sleep:' + roleName);
      return { facts: [] };
    },
  };
  const deps = { cfg: { semanticAux: sc }, sqliteMemory, semanticAux, getSelfDisplayName: () => '默认名称',
    resolveSessionRole: scope => scope === 'qq:group:90002' ? '旅行群' : '' };
  const prior = sqliteMemory.listDlq({ status: 'pending' });
  assert.equal(prior.length, 2);
  assert.equal((await doctorFix('replay_dlq', deps)).code, 400);
  assert.deepEqual(sqliteMemory.listDlq({ status: 'pending' }), prior);
  assert.equal(calls.length, 0);
  Object.assign(sc, { memoryModelBackend: 'antigravity', memoryAntigravityModel: 'dedicated' });
  const { data } = await doctorFix('replay_dlq', deps);
  assert.equal(data.ok, true);
  assert.deepEqual(calls.sort(), ['member:默认名称', 'sleep:旅行群']);
  assert.equal(sqliteMemory.getDlqStats().pending, 0);
  assert.equal(sqliteMemory.listDlq({ status: 'replayed' }).length, 2);
});

test('体检恢复慢队列不会在两次心跳间回收画像，真正过期仍可恢复，其他任务沿用原阈值', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const runtimeDb = createRuntimeDb();
  t.after(() => runtimeDb.close());
  const deps = { cfg: {}, runtimeDb, drainSlowRuntimeQueue: async () => 0 };
  for (const taskType of ['member_consolidate', 'wiki_rebuild']) {
    runtimeDb.enqueueTask({ taskType });
    assert.equal(runtimeDb.claimNextTask().taskType, taskType);
  }
  t.mock.timers.tick(12_000);
  await doctorFix('recover_tasks', deps);
  assert.equal(runtimeDb.getQueueStats().slow.running, 1);
  assert.equal(runtimeDb.claimNextTask().taskType, 'wiki_rebuild');
  t.mock.timers.tick(185_000);
  await doctorFix('recover_tasks', deps);
  assert.equal(runtimeDb.getQueueStats().slow.pending, 2);
});

test('聊天地址缺失时，夜间仍补齐本地向量和独立向量服务；关闭辅助服务则不调用', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-embed-test-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => safeCloseAndClean(mem, dir));
  const sc = { enabled: true, sleepLlmEnabled: true, embeddingEnabled: true, backend: 'openai-compatible',
    openaiBaseUrl: '', embeddingBackend: 'local-hash', memoryModelBackend: 'inherit' };
  const requests = [];
  const client = createSemanticAuxClient({ getConfig: () => sc, fetchImpl: async url => {
    requests.push(url);
    return Response.json({ data: [{ embedding: [1, 0, 1] }] });
  } });
  const asyncSleep = t.mock.method(mem, 'runSleepConsolidationAsync');
  const { rt } = slowFixture(t, { sqliteMemory: mem, semanticAux: client,
    getCfg: () => ({ doctor: { autoHeal: false }, semanticAux: sc }) });
  mem.addFact({ scope: 'qq:group:90001', content: '测试成员擅长夜景摄影', ownerUid: '70001' });
  assert.equal((await rt.runSleepWithSemantic()).embeddingsSynced, 1);
  assert.deepEqual(requests, []);
  sc.embeddingBackend = 'openai-compatible';
  sc.embeddingBaseUrl = 'https://embedding.invalid/v1';
  sc.embeddingModel = 'custom-embedding';
  assert.equal((await rt.runSleepWithSemantic()).embeddingsSynced, 1);
  assert.deepEqual(requests, ['https://embedding.invalid/v1/embeddings']);
  for (const call of asyncSleep.mock.calls) assert.equal(call.arguments[0].llmConsolidate, null);
  sc.enabled = false;
  await rt.runSleepWithSemantic();
  assert.equal(asyncSleep.mock.callCount(), 2);
  assert.equal(requests.length, 1);
});

test('独立向量通道不接收其他地址的密钥，地址不变时保留已存凭据', async () => {
  const primary = 'https://main.invalid/v1';
  const embed = 'https://embedding.invalid/v1';
  const key = ['test', 'main'].join('-');
  const own = ['test', 'embed'].join('-');
  let cfg = normalizeSemanticAuxConfig({ enabled: true, embeddingEnabled: true, embeddingBackend: 'openai-compatible',
    openaiApiKey: key, openaiBaseUrl: '', embeddingBaseUrl: embed });
  const calls = [];
  const client = createSemanticAuxClient({ getConfig: () => cfg, fetchImpl: async (url, init) => {
    calls.push([url, init.headers.authorization, init.redirect]);
    return Response.json({ data: [{ embedding: [1, 0] }] });
  } });
  async function check(patch, base, expected, redirect = 'manual') {
    cfg = normalizeSemanticAuxConfig(patch, cfg);
    await client.embedText('向量测试');
    assert.deepEqual(calls.pop(), [base + '/embeddings', expected ? 'Bearer ' + expected : undefined, redirect]);
  }
  await check({}, embed);
  await check({ openaiBaseUrl: primary, openaiApiKey: key }, embed);
  await check({ embeddingApiKey: own }, embed, own);
  await check({ embeddingBaseUrl: embed + '/', embeddingApiKey: '' }, embed, own);
  await check({ embeddingBaseUrl: embed + '/v2' }, embed + '/v2');
  await check({ embeddingBaseUrl: '' }, primary, key, 'follow');
  await check({ embeddingApiKey: own }, primary, own, 'follow');
  await check({ openaiBaseUrl: embed }, embed, undefined, 'follow');
  const handler = createMemoryV2Routes({ getCfg: () => ({ semanticAux: cfg }),
    atomicWriteJson: () => assert.fail('无效向量地址不得写盘') });
  const bad = { embeddingBaseUrl: embed + '?key=test', embeddingApiKey: own };
  for (const endpoint of ['/api/semantic-aux', '/api/small-model-hub']) {
    let response;
    await handler({ method: 'POST', headers: {} }, {}, new URL(endpoint, DUMMY_ORIGIN), {
      readBody: async () => endpoint === '/api/semantic-aux' ? bad : { semanticAux: bad },
      sendJson: (body, code) => { response = { body, code }; },
    });
    assert.equal(response.code, 400);
    assert.match(response.body.error, /向量模型地址无效/);
    assert.ok(!JSON.stringify(response).includes(own));
  }
});

test('夜间空响应和异常不误报完成，重试有上限，争锁不清空失败次数，真正无积压时正常完成', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-queue-error-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => safeCloseAndClean(mem, dir));
  const target = { groupId: '90001', userId: '70001' };
  for (let i = 0; i < 7; i++) mem.recordEvent({ ...target, scope: 'qq:group:90001', nickname: '群友',
    text: `摄影实践分享第${i}条`, isSelf: false, ts: Date.now() - 10000 + i * 1000 });
  let calls = 0;
  const { rt, runtimeDb } = slowFixture(t, { sqliteMemory: mem,
    semanticAux: { consolidateMemberProfileWithLlm: async () => {
      if (++calls === 1) return {};
      throw new Error('HTTP 429');
    } },
    getCfg: () => ({ doctor: { autoHeal: false }, semanticAux: { enabled: true, autoMemberConsolidateEnabled: true } }),
  });
  const errors = t.mock.method(runtimeDb, 'failTask');
  const payload = { ...target, maxBatches: 3 };
  runtimeDb.enqueueTask({ taskType: 'member_consolidate', payload, maxAttempts: 3 });
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.match(errors.mock.calls[0].arguments[1], /未返回可用/);
  assert.equal(runtimeDb.getQueueStats().slow.pending, 1);
  assert.equal(runtimeDb.getQueueStats().slow.completed, 0);
  assert.equal(await rt.drainSlowRuntimeQueue(), 0);
  t.mock.timers.tick(30_000);
  const busy = runtimeDb.claimNextTask();
  assert.equal(busy.attempts, 2);
  assert.equal(runtimeDb.continueTask(busy, { payload, priority: 30, busy: true }), true);
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.equal(errors.mock.calls[1].arguments[1], 'HTTP 429');
  assert.equal(mem.getDlqStats().pending, 0);
  t.mock.timers.tick(60_000);
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.equal(runtimeDb.getQueueStats().slow.failed, 1);
  assert.equal(mem.getDlqStats().pending, 1);
  t.mock.timers.tick(300_000);
  assert.equal(await rt.drainSlowRuntimeQueue(), 0);
  assert.equal(calls, 3);
  assert.equal((await mem.replayAllPendingDlq({ llmMemberConsolidate: async () => ({ summary: '摄影爱好者' }) })).replayed, 1);
  runtimeDb.enqueueTask({ taskType: 'member_consolidate', payload });
  assert.equal(await rt.drainSlowRuntimeQueue(), 1);
  assert.equal(runtimeDb.getQueueStats().slow.completed, 1);
  assert.equal(calls, 3);
});

test('专用 AGY 空模型保存失败，手写配置关闭回退时进入死信，只允许显式回退使用默认模型', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-invalid-'));
  const mem = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => safeCloseAndClean(mem, dir));
  const sc = { enabled: true, backend: 'antigravity', antigravityModel: 'default-model',
    memoryModelBackend: 'antigravity', memoryAntigravityModel: '  ', memoryModelFallbackToDefault: false };
  const handler = createMemoryV2Routes({ getCfg: () => ({ semanticAux: sc }), atomicWriteJson: () => assert.fail('不得保存') });
  for (const endpoint of ['/api/small-model-hub', '/api/semantic-aux']) {
    let response;
    await handler({ method: 'POST', headers: {} }, {}, new URL(endpoint, DUMMY_ORIGIN), {
      readBody: async () => endpoint === '/api/semantic-aux' ? sc : { semanticAux: sc },
      sendJson: (body, code) => { response = { body, code }; },
    });
    assert.equal(response.code, 400);
    assert.match(response.body.error, /AGY.*模型名/);
  }
  const calls = [], traces = [];
  const client = createSemanticAuxClient({
    getConfig: () => sc, onTrace: row => traces.push(row),
    antigravityChatFn: async ({ model }) => { calls.push(model); return '{"summary":"摄影爱好者","facts":[]}'; },
  });
  const target = { groupId: '90001', userId: '70001' };
  for (let i = 0; i < 6; i++) mem.recordEvent({ ...target, scope: 'qq:group:90001', nickname: '群友',
    text: `摄影第${i}条体验`, isSelf: false, ts: Date.now() - 10000 + i * 1000 });
  const llm = args => client.consolidateMemberProfileWithLlm(args);
  const first = await mem.consolidateMemberAsync({ ...target, drainAllBatches: true, llmConsolidate: llm });
  assert.match(first.llmFallbackReason, /AGY.*模型名/);
  assert.equal(first.batchesProcessed, 0);
  assert.equal(first.pendingGroupEvents, 6);
  assert.equal(mem.getDlqStats().pending, 1);
  assert.equal(traces.at(-1).ok, false);
  assert.deepEqual(calls, []);
  sc.memoryModelFallbackToDefault = true;
  const replay = await mem.replayAllPendingDlq({ llmMemberConsolidate: llm });
  assert.equal(replay.replayed, 1);
  assert.deepEqual(calls, ['default-model']);
  assert.equal(traces.at(-1).fallbackFrom, 'dedicated');
  sc.enabled = false;
  await assert.rejects(client.consolidateEventsWithLlm({ events: [{ text: '测试输入' }] }), /AGY.*模型名/);
  assert.deepEqual(calls, ['default-model']);
});

test('记忆模型就绪仅在有效覆盖配置或显式手动整理时绕过默认关闭', () => {
  const cfg = { enabled: false, backend: 'openai-compatible', openaiBaseUrl: 'https://main.invalid/v1',
    memoryModelBackend: 'openai-compatible', memoryOpenaiModel: ' ', memoryOpenaiBaseUrl: '' };
  assert.equal(resolveMemoryModelOverride(cfg), null);
  assert.equal(hasMemoryLlmReady(cfg), false);
  assert.equal(hasMemoryLlmReady(cfg, { manual: true }), true);
  assert.equal(hasMemoryLlmReady({ ...cfg, enabled: true }), true);
  assert.equal(hasMemoryLlmReady({ ...cfg, memoryOpenaiModel: 'memo' }), true);
  assert.equal(hasMemoryLlmReady({ ...cfg, openaiBaseUrl: '', memoryOpenaiModel: 'memo' }), false);
  assert.equal(hasMemoryLlmReady({ ...cfg, memoryModelBackend: 'antigravity', memoryAntigravityModel: 'dedicated' }), true);
  assert.equal(hasMemoryLlmReady({}), false);
  assert.equal(hasMemoryLlmReady({}, { manual: true }), true);
});

test('记忆通道按生效端点隔离凭据，校验归一化后实际发送的请求头', async () => {
  const main = 'https://main.invalid/v1';
  const other = 'https://other.invalid/v1';
  const mainKey = 'primary-test', memoryKey = 'dedicated-test';
  let cfg = normalizeSemanticAuxConfig({
    backend: 'openai-compatible', enabled: true, openaiBaseUrl: main, openaiApiKey: mainKey,
    memoryModelBackend: 'openai-compatible', memoryOpenaiModel: 'memo',
  });
  const calls = [];
  const client = createSemanticAuxClient({
    getConfig: () => cfg,
    fetchImpl: async (url, init) => {
      calls.push([url, init.headers.authorization]);
      return Response.json({ choices: [{ message: { content: '{"summary":"测试归纳","facts":[]}' } }] });
    },
  });
  async function check(patch, base, key) {
    cfg = normalizeSemanticAuxConfig(patch, cfg);
    await client.consolidateEventsWithLlm({ events: [{ text: '测试输入' }] });
    assert.deepEqual(calls.pop(), [base + '/chat/completions', key ? 'Bearer ' + key : undefined]);
    assert.equal(calls.length, 0);
  }
  await check({}, main, mainKey);
  await check({ memoryOpenaiBaseUrl: main + '/' }, main, mainKey);
  await check({ memoryOpenaiBaseUrl: other }, other);
  await check({ memoryOpenaiApiKey: memoryKey }, other, memoryKey);
  await check({ memoryOpenaiBaseUrl: other + '/', memoryOpenaiApiKey: '' }, other, memoryKey);
  await check({ memoryOpenaiBaseUrl: other + '/second' }, other + '/second');
  assert.equal(cfg.memoryOpenaiApiKey, '');
  await check({ memoryOpenaiBaseUrl: '', memoryOpenaiApiKey: memoryKey }, main, memoryKey);
  await check({ openaiBaseUrl: other }, other);
  assert.equal(cfg.memoryOpenaiApiKey, '');
  await check({ memoryOpenaiBaseUrl: main, memoryOpenaiApiKey: memoryKey }, main, memoryKey);
  await check({ clearMemoryOpenaiApiKey: true }, main);
});

test('无效专用地址不向主通道转发密钥，两个保存入口均拒绝错误地址和公网明文凭据', async () => {
  const cfg = { semanticAux: normalizeSemanticAuxConfig({ enabled: false, backend: 'openai-compatible',
    openaiBaseUrl: 'https://primary.invalid/v1', memoryModelBackend: 'openai-compatible' }) };
  const handler = createMemoryV2Routes({ getCfg: () => cfg, atomicWriteJson: () => assert.fail('无效地址不得写盘') });
  const key = ['memory', 'test', 'credential'].join('-');
  const badAddresses = ['ftp://memory.invalid', 'https://bad.invalid/?query=1', 'https://name@bad.invalid',
    'https://bad.invalid/' + 'x'.repeat(301), 'http://memory.invalid/v1'];
  for (const address of badAddresses) {
    const patch = { memoryOpenaiBaseUrl: address, memoryOpenaiApiKey: key, memoryOpenaiModel: 'memo' };
    const normalized = normalizeSemanticAuxConfig(patch, cfg.semanticAux);
    assert.equal(resolveMemoryModelOverride(normalized), null);
    assert.equal(hasMemoryLlmReady(normalized), false);
    for (const endpoint of ['/api/small-model-hub', '/api/semantic-aux']) {
      let response;
      await handler({ method: 'POST', headers: {} }, {}, new URL(endpoint, DUMMY_ORIGIN), {
        readBody: async () => endpoint === '/api/semantic-aux' ? patch : { semanticAux: patch },
        sendJson: (body, code) => { response = { body, code }; },
      });
      assert.equal(response.code, 400);
      assert.equal(response.body.ok, false);
      assert.ok(!JSON.stringify(response).includes(key));
    }
  }
  const local = normalizeSemanticAuxConfig({ memoryOpenaiBaseUrl: DUMMY_ORIGIN, memoryOpenaiApiKey: key }, cfg.semanticAux);
  assert.equal(resolveMemoryModelOverride(local).openaiApiKey, key);
});

test('桥接层专用 AGY 只走指定模型的 LS / CLI，外部主模型和自动回退受记忆开关控制', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-agy-test-'));
  const globals = ['__runtimeDbClose', '__hakimiDecisionTrace', '__hakimiConfigSnapshots'].map(k => [k, globalThis[k]]);
  t.after(() => {
    registerConfigSnapshotHook('', null);
    for (const [key, value] of globals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const cfg = {
    agy: { backendMode: 'openai-compat', binaryPath: path.join(dir, 'not-installed') },
    semanticAux: { enabled: true, backend: 'antigravity', antigravityModel: 'fast',
      memoryModelBackend: 'antigravity', memoryAntigravityModel: 'dedicated-agy', memoryModelFallbackToDefault: false },
  };
  const calls = [];
  let offline = false;
  const response = { response: '{"summary":"归纳","facts":[]}' };
  const api = { getExternalApiConfig: () => ({}), getFallbackExternalBackend: () => 'gemini-api' };
  const { semanticAux } = createSemanticAndRolloverRuntime({
    ROOT: dir, STATE_DIR: dir, getCfg: () => cfg, getApi: () => api, log() {},
    clientLsTurn: async ({ model }) => {
      calls.push('ls:' + model);
      if (offline) throw new Error('LS offline');
      return response;
    },
    cliPrintTurn: async ({ model }) => { calls.push('cli:' + model); return response; },
    externalChatTurn: async ({ provider }) => { calls.push('external:' + provider); return response; },
  });
  const run = () => semanticAux.consolidateEventsWithLlm({ events: [{ text: '今天学习摄影' }] });
  for (const mode of ['openai-compat', 'gemini-api']) {
    cfg.agy.backendMode = mode;
    offline = false;
    cfg.semanticAux.memoryModelFallbackToDefault = false;
    await run();
    assert.deepEqual(calls.splice(0), ['ls:dedicated-agy']);
    offline = true;
    await assert.rejects(run(), /LS offline/);
    assert.deepEqual(calls.splice(0), ['ls:dedicated-agy']);
    cfg.semanticAux.memoryModelFallbackToDefault = true;
    await run();
    assert.deepEqual(calls.splice(0), ['ls:dedicated-agy', 'external:' + mode]);
    await semanticAux.chat({ userPrompt: '常规任务' });
    assert.deepEqual(calls.splice(0), ['external:' + mode]);
  }
  cfg.agy.backendMode = 'auto';
  cfg.semanticAux.memoryModelFallbackToDefault = false;
  await assert.rejects(run(), /LS offline/);
  assert.deepEqual(calls.splice(0), ['ls:dedicated-agy']);
  cfg.agy.backendMode = 'agy-cli';
  await run();
  assert.deepEqual(calls, ['cli:dedicated-agy']);
});

test('记忆专用请求不跟随 307/308 重定向，常规主通道保留原来的行为', async () => {
  const cfg = { enabled: true, backend: 'openai-compatible', openaiBaseUrl: 'https://main.invalid/v1',
    memoryModelBackend: 'openai-compatible', memoryOpenaiBaseUrl: 'https://memory.invalid/v1',
    memoryOpenaiModel: 'memo', memoryModelFallbackToDefault: false };
  const calls = [];
  let status = 307;
  const client = createSemanticAuxClient({ getConfig: () => cfg, fetchImpl: async (url, init) => {
    calls.push([new URL(url).hostname, init.redirect]);
    if (url.startsWith(cfg.memoryOpenaiBaseUrl)) {
      return new Response(null, { status, headers: { location: 'http://untrusted.invalid/other' } });
    }
    return Response.json({ choices: [{ message: { content: '{"facts":[]}' } }] });
  } });
  const run = () => client.consolidateEventsWithLlm({ events: [{ text: '测试输入' }] });
  for (status of [307, 308]) {
    await assert.rejects(run(), err => err.status === status);
    assert.deepEqual(calls.splice(0), [['memory.invalid', 'manual']]);
  }
  cfg.memoryModelFallbackToDefault = true;
  await run();
  assert.deepEqual(calls, [['memory.invalid', 'manual'], ['main.invalid', 'follow']]);
});

test('记忆诊断仅保留元数据，清理旧正文、限制条数，替换失败不遗留临时文件', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-trace-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'semantic-aux-traces.jsonl');
  const secret = '不可保存的私人内容';
  const entry = { ts: 10, taskType: 'member_consolidate', model: 'memo', ok: true, eventCount: 9,
    userPrompt: secret, systemPrompt: secret, scope: secret, nickname: secret, rawResponse: secret,
    reasoning: secret, parsed: { summary: secret }, error: secret, userId: secret, batchMeta: { notes: secret } };
  fs.writeFileSync(file, JSON.stringify(entry) + '\n' + secret + '\n');
  const append = createSemanticTraceWriter(dir);
  const read = () => fs.readFileSync(file, 'utf8');
  assert.ok(!read().includes(secret));
  for (let i = 0; i < 81; i++) append({ ...entry, ts: i + 1 });
  const before = read();
  assert.ok(!before.includes(secret));
  const rows = before.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 80);
  assert.equal(rows[0].ts, 2);
  assert.equal(rows.at(-1).model, 'memo');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const mock = t.mock.method(fs, 'renameSync', () => { throw new Error('模拟替换失败'); });
  try { append(entry); } finally { mock.mock.restore(); }
  assert.equal(read(), before);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
});
