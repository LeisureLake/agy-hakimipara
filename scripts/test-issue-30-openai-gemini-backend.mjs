import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXTERNAL_CHAT_PROVIDERS,
  isExternalChatBackendMode,
  isAgyInternalOnlyModelId,
  isQuotaExhaustedError,
  normalizeExternalApiConfig,
  maskExternalApiConfig,
  buildOpenAiChatUrl,
  buildOpenAiModelsUrl,
  buildGeminiGenerateUrl,
  buildGeminiModelsUrl,
  resolveExternalTurnModel,
  ExternalConversationStore,
  buildExternalSystemInstruction,
  extractPreCachedImagesFromPrompt,
  normalizeExternalV2Response,
  executeExternalChatTurn,
  probeExternalChatModels,
  testExternalChatConnectivity,
} from '../src/external-chat-backend.js';
import { buildDefaultExternalChatToolset } from '../src/external-chat-tools.js';
import { createConsoleAdminTransportsAndRolesRoutes } from '../src/routes/console-admin-transports-and-roles.js';
import { AgyApiClient, AGY_BACKEND_MODES } from '../src/agy-client.js';
import { fetchClientLsQuotaSummary } from '../src/client-ls-runner.js';
import { validateSafeAgyBinaryPath } from '../src/agy/prompt-budget-and-preview.js';
import { createTurnCollector, unwrap } from '../src/turn-collector.js';
import { TURN_CLOCK } from '../src/turn-performance.js';
import { createConfigAndTokenGuard } from '../src/bridge/config-and-token-guard.js';
import { runSystemDoctor } from '../src/doctor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue30-ext-backend-'));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

function makeJsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function makeSseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

try {
  console.log('Running Issue #30 OpenAI-Compatible & Google Gemini API backend tests...');

  await test('URL builders, config normalization, key masking & quota error classification', async () => {
    assert.deepEqual(EXTERNAL_CHAT_PROVIDERS, ['openai-compat', 'gemini-api']);
    assert.deepEqual(AGY_BACKEND_MODES, ['auto', 'client-ls', 'agy-cli', 'openai-compat', 'gemini-api']);
    assert.equal(isExternalChatBackendMode('openai-compat'), true);
    assert.equal(isExternalChatBackendMode('gemini-api'), true);
    assert.equal(isExternalChatBackendMode('client-ls'), false);

    assert.equal(buildOpenAiChatUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(buildOpenAiChatUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(
      buildOpenAiChatUrl('https://open.bigmodel.cn/api/paas/v4'),
      'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    );
    assert.equal(
      buildOpenAiChatUrl('https://custom.example.com/v1/chat/completions'),
      'https://custom.example.com/v1/chat/completions',
    );
    assert.equal(buildOpenAiModelsUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1/models');

    assert.equal(
      buildGeminiGenerateUrl('https://generativelanguage.googleapis.com', 'models/gemini-2.5-flash', { stream: true }),
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
    );
    assert.equal(
      buildGeminiModelsUrl('https://generativelanguage.googleapis.com/v1beta'),
      'https://generativelanguage.googleapis.com/v1beta/models',
    );

    assert.equal(isAgyInternalOnlyModelId('gemini-4-hydrogen-low'), true);
    assert.equal(isAgyInternalOnlyModelId('claude-opus-5-5-high'), true);
    assert.equal(isAgyInternalOnlyModelId('deepseek-chat'), false);
    assert.equal(isAgyInternalOnlyModelId('gemini-2.5-flash'), false);

    assert.equal(
      resolveExternalTurnModel('openai-compat', { openaiModel: 'deepseek-chat' }, 'gemini-4-hydrogen-low'),
      'deepseek-chat',
    );
    assert.equal(
      resolveExternalTurnModel('openai-compat', { openaiModel: 'deepseek-chat' }, 'gpt-4o'),
      'gpt-4o',
    );
    assert.equal(
      resolveExternalTurnModel('gemini-api', { geminiModel: 'gemini-2.5-flash' }, 'models/gemini-2.5-pro-high'),
      'gemini-2.5-pro',
    );

    assert.equal(isQuotaExhaustedError('429 RESOURCE_EXHAUSTED: You have exhausted your quota'), true);
    assert.equal(isQuotaExhaustedError('insufficient_quota: Third-party quota reached'), true);
    assert.equal(isQuotaExhaustedError('B站接口返回 -403 评论受限'), false);

    const cfg1 = normalizeExternalApiConfig({
      openaiBaseUrl: 'https://api.deepseek.com',
      openaiApiKey: 'test-oai-secret-key-1234567890abcdef',
      openaiModel: 'deepseek-chat',
      geminiApiKey: 'test-gem-secret-key-abcdef1234567890',
      geminiModel: 'models/gemini-2.5-flash',
      autoFallbackOnQuota: true,
      fallbackProvider: 'gemini-api',
    });
    const cfgPreserved = normalizeExternalApiConfig({ openaiApiKey: '', openaiModel: 'deepseek-reasoner' }, cfg1);
    assert.equal(cfgPreserved.openaiApiKey, 'test-oai-secret-key-1234567890abcdef');
    assert.equal(cfgPreserved.openaiModel, 'deepseek-reasoner');

    const masked = maskExternalApiConfig(cfgPreserved);
    assert.equal('openaiApiKey' in masked, false);
    assert.equal('geminiApiKey' in masked, false);
    assert.equal(masked.hasOpenaiApiKey, true);
    assert.equal(masked.hasGeminiApiKey, true);
    assert.equal(masked.openaiApiKeyPreview, 'test…cdef');
    assert.equal(masked.fallbackReady, true);
    assert.equal(masked.effectiveFallbackProvider, 'gemini-api');

    for (const url of ['https://dashscope.aliyuncs.com/compatible-mode/v1',
      'https://open.bigmodel.cn/api/paas/v4', 'https://qianfan.baidubce.com/v2']) {
      assert.equal(buildOpenAiChatUrl(url), url + '/chat/completions');
      const switched = normalizeExternalApiConfig({openaiBaseUrl: url, openaiApiKey: ''}, cfg1);
      assert.equal(switched.openaiApiKey, '');
      assert.equal(normalizeExternalApiConfig({openaiBaseUrl: url, openaiApiKey: 'new-key'}, cfg1).openaiApiKey, 'new-key');
    }
    const cfgCleared = normalizeExternalApiConfig({ clearOpenaiApiKey: true }, cfgPreserved);
    assert.equal(cfgCleared.openaiApiKey, '');
  });

  await test('V2 persona system prompt, <cat-reply>/<lookup/> envelope normalization & safe preCachedImages vision extraction', async () => {
    const stateDir = path.join(tmpDir, 'vision-state');
    const cacheDir = path.join(stateDir, 'v2-media-cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    const validImgPath = path.join(cacheDir, 'meme.png');
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04]);
    fs.writeFileSync(validImgPath, pngBytes);

    const outsideSecretPath = path.join(tmpDir, 'outside.png');
    fs.writeFileSync(outsideSecretPath, pngBytes);

    const wakePrompt = [
      '【目标会话】group:100001',
      '【角色卡】你是哈基米，爱吃猫条的傲娇小橘猫。',
      '【本次消息快照】' + JSON.stringify({
        readThroughSeq: 42,
        preCachedImages: [
          { filePath: validImgPath, messageId: '901' },
          { filePath: outsideSecretPath, messageId: '902' },
        ],
      }),
    ].join('\n');

    const sysPrompt = buildExternalSystemInstruction({
      promptText: wakePrompt,
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      sessionKey: 'group:100001',
    });
    assert.ok(sysPrompt.includes('<cat-reply seq="42">'));
    assert.ok(sysPrompt.includes('<cat-silent seq="42"/>'));
    assert.ok(sysPrompt.includes('<lookup type="memory|history|wiki|slang|web"'));

    const sysAfterLookup = buildExternalSystemInstruction({
      promptText: `${wakePrompt}\n<lookup-result type="memory">主人喜欢吃火锅</lookup-result>`,
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      sessionKey: 'group:100001',
    });
    assert.ok(sysAfterLookup.includes('严禁再次输出 `<lookup/>`'));

    const imgs = extractPreCachedImagesFromPrompt(wakePrompt, { stateDir });
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].mimeType, 'image/png');
    assert.equal(imgs[0].messageId, '901');

    assert.equal(
      normalizeExternalV2Response('<cat-reply seq="42">喵呜||来吃猫条</cat-reply>', {
        promptText: wakePrompt,
        sessionKey: 'group:100001',
      }),
      '<cat-reply seq="42">喵呜||来吃猫条</cat-reply>',
    );
    assert.equal(
      normalizeExternalV2Response('今天天气真好喵～', {
        promptText: wakePrompt,
        sessionKey: 'group:100001',
      }),
      '<cat-reply seq="42">今天天气真好喵～</cat-reply>',
    );
    assert.equal(
      normalizeExternalV2Response('[SILENT]', {
        promptText: wakePrompt,
        sessionKey: 'group:100001',
      }),
      '<cat-silent seq="42"/>',
    );
  });

  await test('DeepSeek: independent fallback effort, draft model list and provider isolation', async () => {
    const cfg = { openaiBaseUrl: 'https://api.deepseek.com/v1', openaiModel: 'deepseek-flash', openaiApiKey: crypto.randomUUID() };
    assert.equal(normalizeExternalApiConfig(cfg).deepseekEffort, 'default');
    assert.equal(normalizeExternalApiConfig({ deepseekEffort: 'bogus' }).deepseekEffort, 'default');
    assert.equal(normalizeExternalApiConfig({}, { deepseekEffort: 'max' }).deepseekEffort, 'max');
    const calls = [];
    const handler = createConsoleAdminTransportsAndRolesRoutes({
      api: { getExternalApiConfig: () => cfg },
      fetchImpl: async (url, init) => {
        calls.push([init.method, new URL(url).pathname]);
        return makeJsonResponse({ data: [{ id: 'deepseek-v4-pro' }] });
      },
    });
    let result;
    await handler({ method: 'POST', headers: {} }, null, { pathname: '/api/agy/external-test' }, {
      readBody: async () => ({ modelsOnly: true, externalApi: { openaiModel: 'deepseek-chat' } }),
      sendJson: (data) => { result = data; },
    });
    assert.deepEqual(calls, [['GET', '/v1/models']]);
    assert.ok(result.ok && result.models.some((item) => item.id === 'deepseek-v4-pro'));
    assert.ok(!JSON.stringify(result).includes(cfg.openaiApiKey));
    const bodies = [];
    const fetchImpl = async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return makeJsonResponse({ choices: [{ message: { content: 'OK' } }] });
    };
    for (const deepseekEffort of ['default', 'off', 'low', 'high', 'max']) {
      const extCfg = { ...cfg, deepseekEffort };
      assert.equal(maskExternalApiConfig(extCfg).deepseekEffort, deepseekEffort);
      await executeExternalChatTurn({ extCfg, promptText: 'ping', requestedModel: 'gemini-helium-low', isQuotaFallback: true, fetchImpl });
      assert.ok((await testExternalChatConnectivity(extCfg, 'openai-compat', { fetchImpl })).ok);
      for (const body of bodies.splice(0)) {
        assert.equal(body.model, 'deepseek-flash');
        assert.equal(body.thinking?.type, deepseekEffort === 'default' ? undefined : deepseekEffort === 'off' ? 'disabled' : 'enabled');
        assert.equal(body.reasoning_effort, ['default', 'off'].includes(deepseekEffort) ? undefined : deepseekEffort);
      }
    }
    for (const patch of [{ openaiModel: 'custom' }, { openaiBaseUrl: 'https://api.deepseek.com.example.org/v1' }]) {
      await executeExternalChatTurn({ extCfg: { ...cfg, deepseekEffort: 'max', ...patch }, promptText: 'ping', fetchImpl });
      const body = bodies.pop();
      assert.ok(!('thinking' in body || 'reasoning_effort' in body));
    }
    fs.mkdirSync(path.join(tmpDir, 'media-cache'), { recursive: true });
    const name = 'img_0123456789ab.png';
    fs.writeFileSync(path.join(tmpDir, 'media-cache', name), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    for (const openaiModel of ['deepseek-v4-pro', 'deepseek-flash', 'custom']) {
      await executeExternalChatTurn({ extCfg: { ...cfg, openaiModel }, promptText: name, stateDir: tmpDir, fetchImpl });
      assert.equal(Array.isArray(bodies.pop().messages.at(-1).content), openaiModel === 'deepseek-flash');
    }
  });

  await test('Compatible providers: request and connectivity use the same model-specific reasoning parameters', async () => {
    const cases = [
      ['api.openai.com', 'gpt-5.2', 'xhigh', { reasoning_effort: 'xhigh' }],
      ['api.openai.com', 'gpt-4o-mini', 'high', {}],
      ['api.openai.com', 'o3-mini', 'off', {}],
      ['dashscope.aliyuncs.com', 'qwen-plus', 'on', { enable_thinking: true, thinking_budget: 1024 }],
      ['dashscope.aliyuncs.com', 'qwen3.5-plus', 'off', { enable_thinking: false }],
      ['open.bigmodel.cn', 'glm-4.7-flash', 'off', { thinking: { type: 'disabled' } }],
      ['open.bigmodel.cn', 'glm-5.3', 'off', {}],
      ['open.bigmodel.cn', 'glm-5.4', 'low', { thinking: { type: 'enabled' }, reasoning_effort: 'low' }],
      ['api.siliconflow.cn', 'Pro/deepseek-ai/DeepSeek-V3.2', 'on', { enable_thinking: true, thinking_budget: 1024 }],
      ['api.siliconflow.cn', 'deepseek-ai/DeepSeek-V4-Flash', 'max', { enable_thinking: true, reasoning_effort: 'max' }],
      ['qianfan.baidubce.com', 'ernie-5.1', 'on', { enable_thinking: true, thinking_budget: 1024 }],
      ['openrouter.ai', 'openai/gpt-5.2', 'medium', { reasoning: { effort: 'medium' } }],
      ['localhost:11434', 'gpt-oss:20b', 'high', { reasoning_effort: 'high' }],
      ['localhost:11434', 'qwen3:8b', 'off', { reasoning_effort: 'none' }],
      ['proxy.example.org', 'deepseek-flash', 'low', {}],
      ['proxy.example.org', 'custom', 'low', { reasoning_effort: 'low' }, 'openai'],
      ['proxy.example.org', 'custom', 'off', { thinking: { type: 'disabled' } }, 'toggle'],
      ['proxy.example.org', 'custom', 'off', { reasoning: { effort: 'none' } }, 'router'],
      ['api.deepseek.com', 'deepseek-flash', 'high', {}, 'disabled'],
    ];
    for (const [host, openaiModel, effort, expected, format = 'auto'] of cases) {
      const extCfg = normalizeExternalApiConfig({
        openaiBaseUrl: `https://${host}/v1`, openaiApiKey: crypto.randomUUID(), openaiModel,
        openaiReasoning: { effort, format, budget: 1024 }, maxTokens: 2048, temperature: 0.5,
      });
      assert.deepEqual(normalizeExternalApiConfig(extCfg), extCfg);
      const requests = [];
      const fetchImpl = async (_url, init) => {
        requests.push(JSON.parse(init.body));
        return makeJsonResponse({ choices: [{ message: { content: 'OK' } }] });
      };
      const turn = { extCfg, promptText: 'ping', fetchImpl, enableBuiltinTools: false };
      await executeExternalChatTurn({ ...turn, requestedModel: 'gemini-helium-low', isQuotaFallback: true });
      await executeExternalChatTurn(turn);
      assert.ok((await testExternalChatConnectivity(extCfg, 'openai-compat', { fetchImpl })).ok);
      assert.equal(requests.length, 3);
      for (const body of requests) {
        const keys = ['reasoning_effort', 'thinking', 'enable_thinking', 'thinking_budget', 'reasoning'];
        assert.deepEqual(Object.fromEntries(Object.entries(body).filter(([k]) => keys.includes(k))), expected, `${host} ${openaiModel} ${effort}`);
        if (host === 'api.openai.com' && openaiModel === 'gpt-5.2') {
          assert.ok(body.max_completion_tokens > 0 && !('max_tokens' in body) && !('temperature' in body));
        }
      }
    }
  });

  await test('Reasoning settings: legacy migration, target isolation, budgets and OpenRouter capabilities', async () => {
    const legacy = normalizeExternalApiConfig({ openaiBaseUrl: 'https://api.deepseek.com/v1', openaiModel: 'deepseek-flash', deepseekEffort: 'low' });
    assert.equal(maskExternalApiConfig(legacy).openaiReasoning.effort, 'low');
    const custom = normalizeExternalApiConfig({ openaiBaseUrl: 'https://example.org', openaiReasoning: { format: 'openai', effort: 'high' } }, legacy);
    assert.equal(normalizeExternalApiConfig({}, custom).openaiReasoning.effort, 'high');
    assert.equal(normalizeExternalApiConfig({ openaiModel: 'different' }, custom).openaiReasoning.format, 'auto');
    assert.equal(normalizeExternalApiConfig({ openaiBaseUrl: 'https://other.example.org' }, custom).openaiReasoning.effort, 'default');
    for (const budget of [-1, 0, 127, 512.1, 32769]) {
      const cfg = normalizeExternalApiConfig({ openaiBaseUrl: 'https://api.siliconflow.cn/v1', openaiModel: 'Qwen/Qwen3-32B', openaiReasoning: { effort: 'on', budget } });
      assert.equal(cfg.openaiReasoning.budget, null);
    }
    const cfg = { openaiBaseUrl: 'https://openrouter.ai/api/v1', openaiModel: 'example/model', openaiApiKey: crypto.randomUUID() };
    const list = await probeExternalChatModels(cfg, 'openai-compat', { fetchImpl: async () => makeJsonResponse({ data: [
      { id: cfg.openaiModel, reasoning: { mandatory: true, supported_efforts: ['none', 'high', 'low', 'invalid'] } },
      { id: 'example/plain' },
    ] }) });
    assert.deepEqual(list.models[0].reported, ['low', 'high']);
    assert.deepEqual(list.models[1].reported, []);
    assert.equal(normalizeExternalApiConfig({ ...cfg, openaiReasoning: { effort: 'off', reported: list.models[0].reported } }).openaiReasoning.effort, 'default');
  });

  await test('DeepSeek: tool rounds and follow-up messages keep reasoning out of plain chat', async () => {
    const extCfg = { openaiBaseUrl: 'https://api.deepseek.com', openaiModel: 'deepseek-v4-pro', openaiApiKey: crypto.randomUUID(), deepseekEffort: 'high' };
    const store = new ExternalConversationStore();
    const bodies = [];
    const fetchImpl = async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        const call = { index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } };
        return makeSseResponse([{ reasoning_content: 'part1' }, { reasoning_content: 'part2', tool_calls: [call] }]
          .map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
      }
      return makeJsonResponse({ choices: [{ message: { content: 'OK', reasoning_content: 'part3' } }] });
    };
    const opts = { extCfg, fetchImpl, conversationStore: store, promptText: 'ping', tools: [{ name: 'lookup' }], executeToolCall: async () => 'OK' };
    const first = await executeExternalChatTurn(opts);
    assert.equal(first.response, 'OK');
    assert.equal(bodies[1].messages.find((m) => m.tool_calls).reasoning_content, 'part1part2');
    assert.ok(!JSON.stringify(store.getMessages(first.conversationId)).includes('part3'));
    await executeExternalChatTurn({ ...opts, conversationId: first.conversationId });
    assert.equal(bodies[2].messages.find((m) => m.role === 'assistant').reasoning_content, 'part3');
    await executeExternalChatTurn({ ...opts, conversationId: first.conversationId, tools: [] });
    assert.ok(!JSON.stringify(bodies[3]).includes('reasoning_content'));
  });

  await test('OpenAI-compatible SSE streaming, HTTP 400 stream_options fallback, /models probe & connectivity test', async () => {
    const requests = [];
    let rejectStreamOptionsOnce = true;

    const mockFetch = async (url, init = {}) => {
      const parsedUrl = new URL(String(url));
      const body = init.body ? JSON.parse(String(init.body)) : null;
      requests.push({ method: init.method || 'GET', path: parsedUrl.pathname, headers: init.headers || {}, body });

      if ((init.method || 'GET') === 'GET' && parsedUrl.pathname === '/v1/models') {
        return makeJsonResponse({
          data: [
            { id: 'deepseek-chat' },
            { id: 'gpt-4o-mini' },
            { id: 'text-embedding-3-small' },
          ],
        });
      }

      if (init.method === 'POST' && parsedUrl.pathname === '/v1/chat/completions') {
        if (rejectStreamOptionsOnce && body?.stream_options) {
          rejectStreamOptionsOnce = false;
          return makeJsonResponse({ error: { message: 'unknown field stream_options' } }, 400);
        }
        const frames = [
          `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { reasoning_content: '先想一下怎么回群友' } }] })}\n\n`,
          `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '<cat-reply seq="7">第一泡' } }] })}\n\n`,
          `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: '||第二泡</cat-reply>' } }] })}\n\n`,
          `data: ${JSON.stringify({ model: body.model, choices: [], usage: { prompt_tokens: 180, completion_tokens: 24, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens_details: { reasoning_tokens: 10 }, total_tokens: 204 } })}\n\n`,
          'data: [DONE]\n\n',
        ];
        return makeSseResponse(frames);
      }
      return makeJsonResponse({ error: 'not found' }, 404);
    };

    const extCfg = {
      openaiBaseUrl: 'https://api.deepseek.example.com',
      openaiApiKey: 'oai-local-test-secret-9988776655',
      openaiModel: 'deepseek-chat',
    };

    const probed = await probeExternalChatModels(extCfg, 'openai-compat', { fetchImpl: mockFetch });
    assert.equal(probed.probed, true);
    assert.equal(probed.source, 'openai-compat');
    assert.ok(probed.models.some((m) => m.id === 'deepseek-chat'));
    assert.ok(probed.models.some((m) => m.id === 'gpt-4o-mini'));
    assert.equal(probed.models.some((m) => m.id.includes('embedding')), false);

    const store = new ExternalConversationStore();
    const deltas = [];
    const thoughts = [];
    const turn1 = await executeExternalChatTurn({
      provider: 'openai-compat',
      extCfg,
      conversationStore: store,
      sessionKey: 'group:20001',
      promptText: '【目标会话】group:20001\n【本次消息快照】{"readThroughSeq":7}\n小猫在不在',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      fetchImpl: mockFetch,
      onThinking: (t) => thoughts.push(t),
      onTextDelta: (d) => deltas.push(d),
    });

    assert.ok(turn1.conversationId.startsWith('ext-openai-'));
    assert.equal(turn1.response, '<cat-reply seq="7">第一泡||第二泡</cat-reply>');
    assert.equal(thoughts.join(''), '先想一下怎么回群友');
    assert.equal(deltas.join(''), '<cat-reply seq="7">第一泡||第二泡</cat-reply>');
    assert.equal(turn1.usage.input_tokens, 180);
    assert.equal(turn1.usage.cache_read_tokens, 100);
    assert.equal(turn1.usage.output_tokens, 24);
    assert.equal(turn1.usage.thinking_tokens, 10);

    const chatReqs = requests.filter((r) => r.path === '/v1/chat/completions');
    assert.equal(chatReqs.length, 2);
    assert.equal(chatReqs[0].headers.authorization, 'Bearer oai-local-test-secret-9988776655');
    assert.ok(chatReqs[0].body.stream_options);
    assert.equal(chatReqs[1].body.stream_options, undefined);

    await executeExternalChatTurn({
      provider: 'openai-compat',
      extCfg,
      conversationStore: store,
      conversationId: turn1.conversationId,
      sessionKey: 'group:20001',
      promptText: '【目标会话】group:20001\n【本次消息快照】{"readThroughSeq":8}\n第二句续聊',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      fetchImpl: mockFetch,
    });
    const lastChatBody = requests[requests.length - 1].body;
    assert.equal(lastChatBody.messages.filter((m) => m.role === 'assistant').length, 1);

    const pingRes = await testExternalChatConnectivity(extCfg, 'openai-compat', { fetchImpl: mockFetch });
    assert.equal(pingRes.ok, true);
    assert.equal(pingRes.provider, 'openai-compat');
  });

  await test('Google Gemini Official v1beta SSE streaming, strict user/model alternation, x-goog-api-key & /v1beta/models', async () => {
    const gemReqs = [];
    const mockGemFetch = async (url, init = {}) => {
      const parsedUrl = new URL(String(url));
      const body = init.body ? JSON.parse(String(init.body)) : null;
      gemReqs.push({ method: init.method || 'GET', url: String(url), path: parsedUrl.pathname, headers: init.headers || {}, body });

      if ((init.method || 'GET') === 'GET' && parsedUrl.pathname === '/v1beta/models') {
        return makeJsonResponse({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        });
      }

      if (init.method === 'POST' && parsedUrl.pathname.startsWith('/v1beta/models/gemini-2.5-flash:streamGenerateContent')) {
        return makeSseResponse([
          `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '思考猫猫语气', thought: true }] } }] })}\n\n`,
          `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '<cat-reply seq="11">喵～谷歌官方接口通啦</cat-reply>' }] } }], usageMetadata: { promptTokenCount: 210, cachedContentTokenCount: 50, candidatesTokenCount: 19, thoughtsTokenCount: 8, totalTokenCount: 237 }, modelVersion: 'gemini-2.5-flash-001' })}\n\n`,
        ]);
      }
      return makeJsonResponse({ error: 'not found' }, 404);
    };

    const extCfg = {
      geminiBaseUrl: 'https://generativelanguage.googleapis.com',
      geminiApiKey: 'gem-local-test-secret-1122334455',
      geminiModel: 'gemini-2.5-flash',
    };

    const probed = await probeExternalChatModels(extCfg, 'gemini-api', { fetchImpl: mockGemFetch });
    assert.equal(probed.probed, true);
    assert.equal(probed.models.length, 1);
    assert.equal(probed.models[0].id, 'gemini-2.5-flash');

    const store = new ExternalConversationStore();
    store.appendTurn('ext-gemini-seed', {
      provider: 'gemini-api',
      model: 'gemini-2.5-flash',
      userText: '第一条用户历史',
      assistantText: '',
    });
    const thoughts = [];
    const turn = await executeExternalChatTurn({
      provider: 'gemini-api',
      extCfg,
      conversationStore: store,
      conversationId: 'ext-gemini-seed',
      sessionKey: 'group:30001',
      promptText: '【目标会话】group:30001\n【本次消息快照】{"readThroughSeq":11}\n喂小猫',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      fetchImpl: mockGemFetch,
      onThinking: (t) => thoughts.push(t),
    });

    assert.equal(turn.response, '<cat-reply seq="11">喵～谷歌官方接口通啦</cat-reply>');
    assert.equal(thoughts.join(''), '思考猫猫语气');
    assert.equal(turn.usage.input_tokens, 210);
    assert.equal(turn.usage.cache_read_tokens, 50);
    assert.equal(turn.usage.thinking_tokens, 8);

    const postReq = gemReqs.find((r) => r.method === 'POST');
    assert.equal(postReq.headers['x-goog-api-key'], 'gem-local-test-secret-1122334455');
    assert.equal(postReq.url.includes('key='), false, 'API key must be sent in x-goog-api-key header rather than URL query');
    assert.equal(postReq.body.contents.length, 1);
    assert.equal(postReq.body.contents[0].role, 'user');
    assert.equal(postReq.body.contents[0].parts.length, 2);
  });

  await test('AgyApiClient manual external mode, restart ext-* reset & 429 quota zero-drop automatic fallback + recovery', async () => {
    let extCallCount = 0;
    const mockExtFetch = async (_url, init = {}) => {
      extCallCount += 1;
      const body = init.body ? JSON.parse(String(init.body)) : {};
      return makeJsonResponse({
        model: body.model || 'deepseek-chat',
        choices: [{ message: { content: `<cat-reply seq="${extCallCount}">外部兜底回复#${extCallCount}</cat-reply>` } }],
        usage: { prompt_tokens: 120, completion_tokens: 16, total_tokens: 136 },
      });
    };

    const stateFile = path.join(tmpDir, 'agy-ext-sessions.json');

    // 1) Manual openai-compat mode
    const manualApi = new AgyApiClient({
      backendMode: 'openai-compat',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      stateFile,
      defaultModel: 'gemini-4-hydrogen-low',
      externalApi: {
        openaiBaseUrl: 'https://api.deepseek.example.com',
        openaiApiKey: 'oai-manual-secret-key-abcdef123456',
        openaiModel: 'deepseek-chat',
      },
      fetchImpl: mockExtFetch,
      resolveKey: () => 'group:50001',
    });

    assert.equal(manualApi.getLiveStatus().backend, 'openai-compat');
    const sid = 'qq-group-50001';
    unwrap(await manualApi.sessions.create({ sessionId: sid }), 'create manual ext session');
    manualApi.events.follow(sid);

    const runSessionTurn = async (client, sessionId, text, options = {}) => {
      const collector = createTurnCollector();
      const events = [];
      const ac = new AbortController();
      const waitMux = (async () => {
        for await (const env of client.events.mux({}, ac.signal)) {
          if (env.payload?.sessionId === sessionId && env.payload?.type === 'session/event') {
            events.push(env.payload.event);
            const ended = collector.push(env.payload.event);
            if (ended) {
              ac.abort();
              return { ended, events };
            }
          }
        }
      })();
      unwrap(await client.sessions.prompt({
        sessionId,
        ...options,
        content: [{ type: 'text', text }],
      }), 'prompt session');
      return waitMux;
    };

    const manualTurn = await runSessionTurn(
      manualApi,
      sid,
      '【目标会话】group:50001\n【本次消息快照】{"readThroughSeq":1}\n你好小猫',
    );
    assert.equal(manualTurn.ended.reason.kind, 'completed');
    assert.equal(manualTurn.ended.text, '<cat-reply seq="1">外部兜底回复#1</cat-reply>');
    const startEv = manualTurn.events.find((e) => e.type === 'turn/start');
    assert.equal(startEv?.data?.backend, 'openai-compat');
    assert.equal(manualApi.defaultModel, 'gemini-4-hydrogen-low', 'AGY defaultModel must remain isolated');
    assert.ok(manualApi._sessions.get(sid)?.conversationId?.startsWith('ext-openai-'));

    // rotateSessionConversation cleans up ExternalConversationStore
    const extConvBeforeRot = manualApi._sessions.get(sid)?.conversationId;
    assert.equal(manualApi._externalConvStore.has(extConvBeforeRot), true);
    // Seed persisted state before rotating to test restart reset too
    const stateFileRestart = path.join(tmpDir, 'agy-restart-sessions.json');
    fs.copyFileSync(stateFile, stateFileRestart);
    const rotRes = manualApi.rotateSessionConversation(sid, 'manual_test');
    assert.equal(rotRes.rotated, true);
    assert.equal(manualApi._externalConvStore.has(extConvBeforeRot), false);

    // Restart simulation: persisted ext-* conversationId must reset to null so Turn 1 sends full persona
    const reloadedApi = new AgyApiClient({
      backendMode: 'openai-compat',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      stateFile: stateFileRestart,
      externalApi: {
        openaiBaseUrl: 'https://api.deepseek.example.com',
        openaiApiKey: 'oai-manual-secret-key-abcdef123456',
        openaiModel: 'deepseek-chat',
      },
      fetchImpl: mockExtFetch,
    });
    assert.equal(reloadedApi._sessions.get(sid)?.conversationId, null);

    // 2) Automatic 429 quota fallback from agy-cli (in-turn reuseTurn zero-drop + circuit-open fallback + auto recovery)
    let cliInvocations = 0;
    const fakeAgy429Script = path.join(tmpDir, 'fake-agy-429.mjs');
    const flagFile = path.join(tmpDir, 'fail-429.flag');
    fs.writeFileSync(flagFile, '1', 'utf8');
    fs.writeFileSync(
      fakeAgy429Script,
      `import fs from 'node:fs';
const should429 = fs.existsSync(${JSON.stringify(flagFile)}) && fs.readFileSync(${JSON.stringify(flagFile)}, 'utf8').trim() === '1';
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { buf += c; });
process.stdin.on('end', () => {
  if (should429) {
    process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'HTTP 429 RESOURCE_EXHAUSTED: quota exceeded for model' } }) + '\\n');
    process.exit(1);
    return;
  }
  process.stdout.write(JSON.stringify({ event: 'init', conversation_id: 'agy-recovered-conv', init: { model: 'gemini-4-hydrogen-low' } }) + '\\n');
  process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-recovered-conv', status: 'SUCCESS', response: '<cat-reply seq="99">AGY额度恢复回归啦</cat-reply>', usage: { input_tokens: 90, output_tokens: 12, total_tokens: 102 } } }) + '\\n');
});
`,
      'utf8',
    );
    const { spawn } = await import('node:child_process');
    const fallbackApi = new AgyApiClient({
      backendMode: 'agy-cli',
      binaryPath: fakeAgy429Script,
      warmPoolEnabled: false,
      rateLimitCooldownMs: 30_000,
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      stateFile: path.join(tmpDir, 'fallback-sessions.json'),
      externalApi: {
        openaiBaseUrl: 'https://api.deepseek.example.com',
        openaiApiKey: 'oai-fallback-secret-key-abcdef123456',
        openaiModel: 'deepseek-chat',
        autoFallbackOnQuota: true,
        fallbackProvider: 'openai-compat',
      },
      fetchImpl: mockExtFetch,
      spawnImpl: (_bin, args, opts) => {
        cliInvocations += 1;
        return spawn(process.execPath, [fakeAgy429Script, ...args], opts);
      },
      resolveKey: () => 'group:60001',
    });

    const fbSid = 'qq-group-60001';
    unwrap(await fallbackApi.sessions.create({ sessionId: fbSid }), 'create fb session');
    fallbackApi.events.follow(fbSid);

    // Turn A: CLI hits 429 -> seamlessly taken over in the SAME turn by openai-compat without dropping the message!
    const fbTurn1 = await runSessionTurn(
      fallbackApi,
      fbSid,
      '【目标会话】group:60001\n【本次消息快照】{"readThroughSeq":2}\n触发429当轮无损接管',
    );
    assert.equal(cliInvocations, 1);
    assert.equal(fbTurn1.ended.reason.kind, 'completed');
    assert.equal(fbTurn1.ended.text, '<cat-reply seq="2">外部兜底回复#2</cat-reply>');
    assert.equal(fbTurn1.events.filter((e) => e.type === 'turn/start').length, 1, 'reuseTurn must emit only 1 turn/start');
    assert.equal(fbTurn1.events.filter((e) => e.type === 'turn/end').length, 1, 'reuseTurn must emit only 1 turn/end');
    assert.equal(fallbackApi.getCircuitStatus().open, true);
    assert.equal(fallbackApi.getLiveStatus().quotaFallbackActive, true);

    // Turn B: While circuit breaker is open, directly routes to fallback external API without spawning CLI
    const fbTurn2 = await runSessionTurn(
      fallbackApi,
      fbSid,
      '【目标会话】group:60001\n【本次消息快照】{"readThroughSeq":3}\n冷却期直接走备用API',
    );
    assert.equal(cliInvocations, 1, 'Must bypass CLI while 429 circuit is open');
    assert.equal(fbTurn2.ended.text, '<cat-reply seq="3">外部兜底回复#3</cat-reply>');

    // Turn C: Cooldown expires & AGY quota resets -> automatically switches back to primary AGY engine!
    fs.writeFileSync(flagFile, '0', 'utf8');
    fallbackApi._circuitUntil = Date.now() - 10;
    assert.equal(fallbackApi.getLiveStatus().quotaFallbackActive, false);

    const recoveredTurn = await runSessionTurn(
      fallbackApi,
      fbSid,
      '【目标会话】group:60001\n【本次消息快照】{"readThroughSeq":99}\n冷却结束切回AGY',
    );
    assert.equal(cliInvocations, 2);
    assert.equal(recoveredTurn.ended.text, '<cat-reply seq="99">AGY额度恢复回归啦</cat-reply>');
    const bodies = [];
    const cancelled = new AbortController();
    let requestAborted = false;
    const routed = new AgyApiClient({
      backendMode: 'openai-compat', workspaceDir: path.join(ROOT, 'cat-workspace'),
      stateFile: path.join(tmpDir, 'routed.json'), defaultModel: 'primary',
      externalApi: { openaiBaseUrl: 'https://api.example.com', openaiApiKey: 'fake', openaiModel: 'primary' },
      resolveKey: () => 'qq:private:88',
      fetchImpl: async (url, init) => {
        bodies.push(JSON.parse(init.body));
        if (bodies.at(-1).model === 'broken-light') throw new Error('model timeout');
        if (bodies.length === 4) {
          cancelled.abort();
          requestAborted = init.signal.aborted;
          throw new Error('aborted');
        }
        return mockExtFetch(url, init);
      },
    });
    const rid = 'qq-private-88';
    unwrap(await routed.sessions.create({ sessionId: rid }), 'create routed');
    routed.events.follow(rid);
    await runSessionTurn(routed, rid, 'first-context');
    const bound = routed._sessions.get(rid).conversationId;
    await runSessionTurn(routed, rid, 'hello', { guidedWake: true, quickModel: 'light' });
    await runSessionTurn(routed, rid, 'history');
    assert.deepEqual(bodies.map(b => b.model), ['primary', 'light', 'primary']);
    assert.equal(routed._sessions.get(rid).conversationId, bound);
    assert.ok(JSON.stringify(bodies[2].messages).includes('first-context'));
    assert.ok(JSON.stringify(bodies[2].messages).includes('hello'));
    const stopped = await runSessionTurn(routed, rid, 'cancel-this', { recallSignal: cancelled.signal });
    assert.equal(stopped.ended.reason.kind, 'aborted');
    assert.equal(requestAborted, true);
    assert.equal(JSON.stringify(routed._externalConvStore.getMessages(bound)).includes('cancel-this'), false);
    const quick = { guidedWake: true, quickModel: 'broken-light' };
    await runSessionTurn(routed, rid, 'wrong-provider', { ...quick, quickProvider: 'gemini-api' });
    assert.equal(bodies.at(-1).model, 'primary');
    for (const text of ['try-one', 'try-two', 'use-primary']) await runSessionTurn(routed, rid, text, quick);
    assert.deepEqual(bodies.slice(-3).map(b => b.model), ['broken-light', 'broken-light', 'primary']);
    assert.equal(routed._sessions.get(rid).conversationId, bound);
    void TURN_CLOCK;
  });

  await test('external tools only reply to the matching inbound Bilibili DM once, including uncertain sends', async () => {
    const inbound = { mid: '12001', attempted: false };
    const calls = [];
    const build = (overrides = {}) => buildDefaultExternalChatToolset({
      sessionKey: 'bili-dm:12001',
      boundToken: 'fake-bili-session-credential',
      incomingBiliDmReply: inbound,
      bridgeControlUrl: ['http:', '//127.0.0.1:3120'].join(''),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        throw new Error('mock transport lost acknowledgement');
      },
      ...overrides,
    });
    for (const options of [
      { incomingBiliDmReply: null },
      { sessionKey: 'bili-dm:89002' },
      { sessionKey: 'bili-inbox:12001' },
      { sessionKey: 'bili-roam' },
      { sessionKey: 'group:12001' },
      { boundToken: '' },
    ]) {
      const unauthorized = build(options);
      assert(!unauthorized.tools.some(({ name }) => name === 'bili_send_dm'));
      assert.equal((await unauthorized.executeToolCall('bili_send_dm', { text: 'Hello' })).ok, false);
    }
    assert.equal(calls.length, 0);

    const authorized = build();
    const names = authorized.tools.map(({ name }) => name);
    assert(names.includes('bili_send_dm'));
    for (const forbidden of ['bili_get_inbox', 'bili_get_dm_messages', 'bili_reply_comment']) {
      assert(!names.includes(forbidden));
    }
    assert.equal((await authorized.executeToolCall('bili_send_dm', { toMid: '89002', text: 'Wrong recipient' })).ok, false);
    assert.equal((await authorized.executeToolCall('bili_send_dm', { text: '' })).ok, false);
    assert.equal(calls.length, 0);

    await assert.rejects(authorized.executeToolCall('bili_send_dm', { text: '  接到啦  ' }), /lost acknowledgement/);
    assert.equal((await build().executeToolCall('bili_send_dm', { text: 'Do not retry' })).code, 'bili_reply_already_attempted');
    assert.equal(calls.length, 1);
    assert(new URL(calls[0].url).pathname.endsWith('/api/bili/agent/send-dm'));
    assert.equal(calls[0].init.headers['x-agent-token'], 'fake-bili-session-credential');
    assert.deepEqual(JSON.parse(calls[0].init.body), { toMid: '12001', text: '接到啦' });
  });

  await test('Agy queued Bilibili DM retains scoped reply through OpenAI function calling without exporting the local token', async () => {
    const sid = 'bili-dm:12001';
    const fakeToken = 'test-only-bili-bound-session-token-1234567';
    const sends = [];
    const externalBodies = [];
    const toolCall = (id) => ({
      id, type: 'function',
      function: { name: 'bili_send_dm', arguments: JSON.stringify({ text: '能看到，收到啦。' }) },
    });
    const client = new AgyApiClient({
      backendMode: 'openai-compat',
      workspaceDir: path.join(ROOT, 'cat-workspace'),
      stateFile: path.join(tmpDir, 'bili-ext-sessions.json'),
      externalApi: {
        openaiBaseUrl: 'https://api.deepseek.example.com',
        openaiApiKey: 'fake-model-credential',
        openaiModel: 'deepseek-chat',
      },
      fetchImpl: async (url, init = {}) => {
        if (new URL(url).pathname === '/api/bili/agent/send-dm') {
          sends.push({ headers: init.headers, body: JSON.parse(init.body) });
          return makeJsonResponse({ ok: true });
        }
        const body = JSON.parse(init.body);
        externalBodies.push(body);
        return makeJsonResponse({ choices: [{ message: externalBodies.length === 1
          ? { content: '', tool_calls: [toolCall('bili-first'), toolCall('bili-duplicate')] }
          : { content: '回复完成。' } }] });
      },
      resolveKey: (key) => key,
      resolveSessionToken: () => fakeToken,
    });
    unwrap(await client.sessions.create({ sessionId: sid }), 'create bili external session');
    client.events.follow(sid);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const collector = createTurnCollector();
      const waitMux = (async () => {
        for await (const env of client.events.mux({}, ac.signal)) {
          if (env.payload?.sessionId !== sid || env.payload?.type !== 'session/event') continue;
          const ended = collector.push(env.payload.event);
          if (ended) return ended;
        }
        throw new Error('Bilibili external turn did not complete');
      })();
      unwrap(await client.sessions.prompt({
        sessionId: sid, incomingBiliDmMid: '12001',
        content: [{ type: 'text', text: '[B站新私信] 你能看到不？【会话身份与令牌】token="' + fakeToken + '"\n【本次消息快照】{"messages":[{"plain":"你能看到不？"}]}'  }],
      }), 'prompt bili DM');
      assert.equal((await waitMux).reason.kind, 'completed');
    } finally {
      clearTimeout(timer);
      ac.abort();
    }
    assert(externalBodies[0].tools.some(({ function: fn }) => fn.name === 'bili_send_dm'));
    assert(!JSON.stringify(externalBodies).includes(fakeToken), 'the private bridge token must stay on the bridge');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].headers['x-agent-token'], fakeToken);
    assert.deepEqual(sends[0].body, { toMid: '12001', text: '能看到，收到啦。' });
  });

  await test('ProtectedTokenSet credential leak guard & System Doctor external backend checks', async () => {
    const cfgDir = path.join(tmpDir, 'guard-root');
    fs.mkdirSync(cfgDir, { recursive: true });
    const sampleOpenAiKey = 'oai-guard-mock-token-987654';
    const sampleGeminiKey = 'gem-guard-mock-token-123456';
    const cfgPath = path.join(cfgDir, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        consolePort: 3120,
        ownerQQ: '10001',
        allow: { groups: ['123456'], private: ['10001'] },
        agy: {
          backendMode: 'gemini-api',
          externalApi: {
            openaiBaseUrl: 'https://api.deepseek.com',
            openaiApiKey: sampleOpenAiKey,
            openaiModel: 'deepseek-chat',
            geminiApiKey: sampleGeminiKey,
            geminiModel: 'gemini-2.5-flash',
            autoFallbackOnQuota: true,
            fallbackProvider: 'openai-compat',
          },
        },
      }),
      'utf8',
    );

    const guard = createConfigAndTokenGuard({
      ROOT: cfgDir,
      safeResolveAgyBinary: (v) => String(v || ''),
      setRoleInjectMaxChars: () => {},
      log: () => {},
    });
    const loadedCfg = guard.loadConfig();
    assert.equal(loadedCfg.agy.backendMode, 'gemini-api');
    assert.equal(loadedCfg.dsh.provider, 'gemini-api');
    assert.equal(loadedCfg.dsh.model, 'gemini-2.5-flash');

    // Full key and any 12+ char fragment must be caught and redacted before leaving to QQ/logs!
    assert.equal(guard.hasKnownTokenFragment(`密钥是 ${sampleOpenAiKey}`), true);
    assert.equal(guard.hasKnownTokenFragment(`截断片段 ${sampleGeminiKey.slice(4, 18)}`), true);
    assert.equal(guard.redactSensitiveText(`错误回显: ${sampleOpenAiKey}`).includes(sampleOpenAiKey), false);

    // Doctor check in external API mode
    const docReport = await runSystemDoctor({
      rootDir: cfgDir,
      cfg: loadedCfg,
      skipNetworkProbes: true,
    });
    assert.equal(docReport.ok, true);
    const engineCheck = docReport.checks.find((c) => c.id === 'antigravity_engine');
    assert.equal(engineCheck?.status, 'ok');
    assert.ok(engineCheck?.detail.includes('Google Gemini 官方 API'));
    assert.equal(engineCheck?.detail.includes(sampleGeminiKey), false, 'Doctor detail must never leak raw API key');
  });

  await test('quotaThresholdPercent active fallback (auto & agy-cli), quota summary RPC & non-CLI binaryPath check', async () => {
    assert.equal(normalizeExternalApiConfig({ quotaThresholdPercent: 20 }).quotaThresholdPercent, 20);
    assert.equal(normalizeExternalApiConfig({ quotaThresholdPercent: -5 }).quotaThresholdPercent, 0);
    assert.equal(normalizeExternalApiConfig({ quotaThresholdPercent: 150 }).quotaThresholdPercent, 99);
    assert.equal(normalizeExternalApiConfig({ quotaThresholdPercent: 'bad' }).quotaThresholdPercent, 0);
    assert.equal(validateSafeAgyBinaryPath('C:\\missing\\agy.exe', { checkExists: false }).ok, true);
    assert.equal(validateSafeAgyBinaryPath('C:\\missing\\agy.exe', { checkExists: true }).ok, false);
    assert.equal(validateSafeAgyBinaryPath('', { checkExists: true }).ok, true, 'empty binaryPath means auto-detect and must pass');

    const mockSummaryFetch = async () => makeJsonResponse({
      groups: [
        { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: 0.18 }] },
        { displayName: 'Claude / Third-party', buckets: [{ bucketId: 'claude-5h', remainingFraction: 0.85 }] },
      ],
    });
    const qGem = await fetchClientLsQuotaSummary({ address: '127.0.0.1:9999', csrfToken: 't' }, { modelLabel: 'gemini-helium-low', fetchImpl: mockSummaryFetch });
    assert.equal(qGem.ok, true);
    assert.equal(qGem.remainingPercent, 18);
    assert.equal(qGem.source, 'RetrieveUserQuotaSummary');

    const qClaude = await fetchClientLsQuotaSummary({ address: '127.0.0.1:9999', csrfToken: 't' }, { modelLabel: 'claude-sonnet-5-5', fetchImpl: mockSummaryFetch });
    assert.equal(qClaude.remainingPercent, 85);

    const mockFallbackFetch = async (url) => {
      if (String(url).includes('RetrieveUserQuotaSummary')) return new Response('not found', { status: 404 });
      return makeJsonResponse({
        clientModelConfigs: [{ label: 'Gemini Helium Low', modelOrAlias: { model: 'gemini-helium-low' }, quotaInfo: { remainingFraction: 0.12 } }],
      });
    };
    const qFb = await fetchClientLsQuotaSummary({ address: '127.0.0.1:9999', csrfToken: 't' }, { modelLabel: 'gemini-helium-low', fetchImpl: mockFallbackFetch });
    assert.equal(qFb.ok, true);
    assert.equal(qFb.remainingPercent, 12);
    assert.equal(qFb.source, 'GetCascadeModelConfigData');

    for (const mode of ['auto', 'agy-cli']) {
      const cli = new AgyApiClient({
        backendMode: mode,
        defaultModel: 'gemini-helium-low',
        externalApi: {
          autoFallbackOnQuota: true,
          quotaThresholdPercent: 20,
          fallbackProvider: 'openai-compat',
          openaiBaseUrl: 'https://api.deepseek.example.com/v1',
          openaiApiKey: 'sk-threshold-test-key',
          openaiModel: 'deepseek-chat',
        },
      });
      cli._quotaSnapshot = { ok: true, remainingFraction: 0.1, remainingPercent: 10, source: 'RetrieveUserQuotaSummary', resetTime: '', model: 'gemini-helium-low', family: 'gemini', checkedAt: Date.now() };
      assert.equal(await cli._selectTurnBackend('gemini-helium-low'), 'openai-compat', `${mode} mode must honor quotaThresholdPercent`);
      assert.equal(cli.getLiveStatus().quotaFallbackActive, true);
      assert.equal(cli.getLiveStatus().quotaFallbackReason, 'threshold');

      // 滞回区间校验：20% 阈值进入后，反弹至 21%/22% 维持接管不频繁重置会话；达到 >= 23% 才切回
      cli._quotaSnapshot = { ...cli._quotaSnapshot, remainingFraction: 0.21, remainingPercent: 21, checkedAt: Date.now() + 1 };
      assert.equal(cli._isQuotaThresholdTriggered(null, 'gemini-helium-low'), true, 'hysteresis should keep fallback at 21% (< 20+3)');
      cli._quotaSnapshot = { ...cli._quotaSnapshot, remainingFraction: 0.22, remainingPercent: 22, checkedAt: Date.now() + 2 };
      assert.equal(cli._isQuotaThresholdTriggered(null, 'gemini-helium-low'), true, 'hysteresis should keep fallback at 22% (< 20+3)');
      cli._quotaSnapshot = { ...cli._quotaSnapshot, remainingFraction: 0.23, remainingPercent: 23, checkedAt: Date.now() + 3 };
      assert.equal(cli._isQuotaThresholdTriggered(null, 'gemini-helium-low'), false, 'should recover at 23% (>= 20+3)');
      assert.equal(cli.getLiveStatus().quotaFallbackActive, false);

      // 按模型族隔离缓存校验：Gemini 低额度 10% 不应污染 Claude 满额度 85%
      cli._storeQuotaSnapshot('gemini', { ok: true, remainingFraction: 0.1, remainingPercent: 10, source: 'RetrieveUserQuotaSummary', resetTime: '', model: 'gemini-helium-low', family: 'gemini', checkedAt: Date.now() + 10 });
      cli._storeQuotaSnapshot('claude_third', { ok: true, remainingFraction: 0.85, remainingPercent: 85, source: 'RetrieveUserQuotaSummary', resetTime: '', model: 'claude-sonnet-5-5', family: 'claude_third', checkedAt: Date.now() + 10 });
      assert.equal(await cli._selectTurnBackend('gemini-helium-low'), 'openai-compat');
      assert.equal(cli._isQuotaThresholdTriggered(null, 'claude-sonnet-5-5'), false, 'claude_third family cache must stay isolated from gemini');

      cli.setExternalApiConfig({ quotaThresholdPercent: 0 });
      cli._quotaSnapshot = { ...cli._quotaSnapshot, remainingFraction: 0.05, remainingPercent: 5, checkedAt: Date.now() + 20 };
      assert.equal(cli._isQuotaThresholdTriggered(), false);
    }
  });

  console.log(`\nAll ${passed} Issue #30 external backend tests passed!`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
