import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import {
  createSemanticAuxClient,
  DEFAULT_SEMANTIC_AUX_CONFIG,
  maskSemanticAuxConfig,
  normalizeSemanticAuxConfig,
  protectSemanticAuxKeys,
} from '../src/semantic-backend.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';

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
    const res1 = await mem.consolidateMemberAsync({
      groupId: '90001',
      userId: '70001',
      drainAllBatches: true,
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
    assert.equal(partialRes.ok, true);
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
      calls.push({ channel: 'agy', model, promptLen: prompt.length });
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
  assert.ok(traces.at(-1).userPrompt.includes('历史消息#1'), '不得截断批次开头的早期聊天记录');
  assert.ok(traces.at(-1).userPrompt.includes('历史消息#100'));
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
