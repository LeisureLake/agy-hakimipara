import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSilenceJudge } from '../src/silence-judge.js';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import { atomicWriteJson } from '../src/bridge/bootstrap-fs-and-lock.js';
import {
  createSemanticAuxClient, DEFAULT_SEMANTIC_AUX_CONFIG, maskSemanticAuxConfig, normalizeSemanticAuxConfig,
} from '../src/semantic-backend.js';

const config = {
  enabled: true, backend: 'openai-compatible', timeoutMs: 1500,
  openaiBaseUrl: 'https://main.example/v1', openaiChatModel: 'main', openaiApiKey: 'test-key-a',
  openaiFallbacks: [
    { baseUrl: 'https://backup.example/v1/', model: 'second', apiKey: 'test-key-b' },
    { baseUrl: 'http://localhost:11434/v1', model: 'third' },
  ],
};
const allTasks = { ...config, disableThinkingScope: 'all' };
const reply = (content = '{"pong":true}') => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
const fail = (status) => new Response('rejected test-key-a test-key-b', { status });

function mockClient(respond, cfg = config) {
  const calls = [], logs = [];
  const client = createSemanticAuxClient({
    getConfig: () => cfg,
    log: (msg) => logs.push(msg),
    fetchImpl: async (url, { body, headers, signal, redirect }) => {
      calls.push({ url, ...JSON.parse(body), auth: headers.authorization, signal, redirect });
      return respond(calls.length, signal);
    },
  });
  return { client, calls, logs };
}

test('semanticAux 主通道优先，原单模型配置与 Antigravity 路径兼容', async () => {
  const { client, calls } = mockClient(() => reply());
  assert.deepEqual(await client.chatJson(), { pong: true });
  assert.deepEqual(calls.map((c) => c.model), ['main']);
  assert.equal(DEFAULT_SEMANTIC_AUX_CONFIG.disableThinking, false);
  assert.equal(DEFAULT_SEMANTIC_AUX_CONFIG.disableThinkingScope, 'silence_only');
  assert.equal(normalizeSemanticAuxConfig(config).disableThinking, false);
  assert.ok(maskSemanticAuxConfig(config).openaiFallbacks.every(row => row.disableThinking === false));
  assert.ok(!('thinking' in calls[0]) && !('enable_thinking' in calls[0]));
  const single = mockClient(() => fail(429), { ...config, openaiFallbacks: undefined });
  await assert.rejects(single.client.chat(), /HTTP 429/);
  assert.equal(single.calls.length, 1);
  const local = createSemanticAuxClient({
    getConfig: () => ({ ...config, backend: 'antigravity' }),
    antigravityChatFn: async () => '{"local":true}',
    fetchImpl: () => assert.fail('不应向备用服务发送 Antigravity 请求'),
  });
  assert.deepEqual(await local.chatJson(), { local: true });
});

test('semanticAux 旧配置默认只在唤醒精判关思考，显式 all 同时覆盖后台文本、画像和视觉', async () => {
  for (const scope of [undefined, 'silence_only', 'invalid', 'all']) {
    const cfg = { ...config, disableThinking: true, disableThinkingScope: scope };
    const { client, calls } = mockClient(() => reply('{"speak":true,"confidence":0.8,"caption":"雨天"}'), cfg);
    const background = scope === 'all' ? false : undefined;
    assert.equal(client.getConfig().disableThinkingScope, scope === 'all' ? 'all' : 'silence_only');
    assert.equal((await client.judgeSilenceWithLlm({ text: '你觉得呢' })).model, 'main');
    await client.consolidateEventsWithLlm({ events: [{ text: '周末下雨' }] });
    await client.consolidateMemberProfileWithLlm({ messages: [{ text: '周末下雨' }] });
    await client.chat();
    await client.chatJson();
    await client.chatJsonWithMeta();
    await client.describeImageWithLlm({ base64Data: 'AA==' });
    await client.testConnectivity();
    assert.deepEqual(calls.map(c => c.enable_thinking), [false, ...Array(6).fill(background), false]);
    assert.ok(calls.every(c => !('thinking' in c) && !('taskKind' in c) && !('disableThinkingScope' in c)));
  }
});

test('semanticAux 主备切换同时检查任务范围与各自开关，测速仍探测已勾选的备用', async () => {
  const cfg = structuredClone(config);
  Object.assign(cfg.openaiFallbacks[0], { model: 'glm-4.7-flash', disableThinking: true });
  const { client, calls } = mockClient(n => n % 2 ? fail(502) : reply('{"speak":true}'), cfg);
  await client.chatJsonWithMeta();
  await client.chat({ taskKind: 'silence_judge' });
  await client.chatJson({ configOverride: { disableThinkingScope: 'all' } });
  await client.judgeSilenceWithLlm();
  const { request } = testRoutes({ semanticAux: client });
  assert.equal((await request('semantic-aux/test', {})).chat.position, 2);
  cfg.disableThinkingScope = 'all';
  await client.chatJson({ configOverride: { disableThinkingScope: 'silence_only' } });
  assert.deepEqual(calls.filter(c => c.model === 'main').map(c => c.enable_thinking), Array(6).fill(undefined));
  assert.deepEqual(calls.filter(c => c.model === 'glm-4.7-flash').map(c => c.thinking?.type),
    [undefined, 'disabled', 'disabled', 'disabled', 'disabled', undefined]);
});

test('semanticAux 等待主通道期间收紧范围，备用不沿用旧策略，400 后配置变化不再重发', async () => {
  for (const step of ['switch', 'primary', 'fallback']) {
    const cfg = structuredClone(allTasks);
    cfg.disableThinking = cfg.openaiFallbacks[0].disableThinking = true;
    const { client, calls } = mockClient(n => {
      if (n === 1 && step === 'fallback') return fail(429);
      cfg.disableThinkingScope = 'silence_only';
      if (step === 'switch') return n === 1 ? fail(502) : reply();
      return new Response('unknown parameter: enable_thinking', { status: 400 });
    }, cfg);
    if (step === 'switch') await client.chatJson();
    else await assert.rejects(client.chatJson(), { status: 400 });
    assert.deepEqual(calls.map(c => c.enable_thinking),
      step === 'primary' ? [false] : [false, step === 'switch' ? undefined : false]);
  }
});

test('唤醒精判只记录实际成功通道，规则回退和低置信度不标记模型，接口可读', async () => {
  const cfg = structuredClone(config);
  cfg.openaiChatModel = 'glm-4.7-flash';
  cfg.openaiFallbacks[0].model = 'deepseek-ai/DeepSeek-V4.1-Flash';
  for (const [hit, expected] of [[1, cfg.openaiChatModel], [2, cfg.openaiFallbacks[0].model], [3, 'third'], [0], ['low'], ['invalid']]) {
    const { client } = mockClient(n => {
      if (hit === 'low') return reply('{"speak":true,"confidence":0.2}');
      if (hit === 'invalid') return reply('invalid JSON');
      return n === hit ? reply('{"speak":false,"confidence":0.9,"model":"忽略正文伪造的模型"}') : fail(429);
    }, cfg);
    const silenceJudge = createSilenceJudge({ mode: 'active', judgeDriver: 'llm-all' });
    const result = await silenceJudge.evaluateAsync({ key: 'qq:group:1', text: '聊点什么', llmJudge: client.judgeSilenceWithLlm });
    assert.equal(expected ? result.llmUsed : result.llmFallback, true);
    const stats = await testRoutes({ silenceJudge }).request('silence-judge');
    for (const row of [result, silenceJudge.getStats().recentDecisions[0], stats.recentDecisions[0]]) {
      assert.equal(row.llmModel, expected);
      assert.equal(Object.hasOwn(row, 'llmModel'), Boolean(expected));
    }
  }
});

test('异步精判乱序返回时模型只标在各自轨迹，重置统计后不写回旧结果', async () => {
  const judge = createSilenceJudge({ mode: 'shadow', judgeDriver: 'llm-all' });
  const first = Promise.withResolvers();
  const immediate = await judge.evaluateAsync({ text: '先到', llmJudge: () => first.promise, backgroundShadow: true });
  assert.ok(!Object.hasOwn(immediate, 'llmModel'));
  await judge.evaluateAsync({ text: '后到', llmJudge: () => ({ speak: true, model: 'second' }) });
  first.resolve({ speak: false, model: 'first' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(judge.getStats().recentDecisions.map(t => [t.text, t.llmModel]), [['后到', 'second'], ['先到', 'first']]);
  const pending = Promise.withResolvers();
  const late = judge.evaluateAsync({ text: '重置前', llmJudge: () => pending.promise });
  judge.resetStats();
  pending.resolve({ speak: true, model: 'late' });
  assert.ok(!Object.hasOwn(await late, 'llmModel'));
  assert.deepEqual(judge.getStats().recentDecisions, []);
});

test('唤醒精判兼容 Antigravity 的实际模型、旧文本适配器和无模型名的回调', async () => {
  const actual = 'gemini-4-hydrogen-low';
  for (const legacy of [true, false]) {
    const client = createSemanticAuxClient({
      getConfig: () => ({ antigravityModel: 'legacy' }),
      antigravityChatFn: async () => legacy ? '{"speak":true}' : { response: '{"speak":true}', model: ' ' + actual + ' ' },
    });
    assert.equal((await client.judgeSilenceWithLlm()).model, legacy ? 'legacy' : actual);
  }
  const judge = createSilenceJudge({ mode: 'active', judgeDriver: 'llm-all' });
  for (const model of [undefined, '   ', 'http://localhost:7000', '  qwen3:8b  ']) {
    const out = await judge.evaluateAsync({ text: '接话吗', llmJudge: () => ({ speak: true, model }) });
    assert.equal(out.llmUsed, true);
    for (const row of [out, judge.getStats().recentDecisions[0]]) {
      if (model?.includes('qwen')) assert.equal(row.llmModel, 'qwen3:8b');
      else assert.ok(!Object.hasOwn(row, 'llmModel'));
    }
  }
});

test('唤醒精判的模型标签与通道日志不回显误填的地址、凭据和控制字符', async () => {
  for (const openaiChatModel of ['http://10.0.0.1:9000/v1', 'localhost:9000/v1', '192.168.1.2:8080',
    'main\nprivate', config.openaiApiKey, 'vendor/' + config.openaiFallbacks[0].apiKey, 'sk-' + 'x'.repeat(25)]) {
    const { client, logs, calls } = mockClient(() => reply('{"speak":true}'), { ...config, openaiChatModel });
    const result = await client.judgeSilenceWithLlm();
    assert.equal(calls[0].model, openaiChatModel, '脱敏不能改写实际请求的模型');
    assert.equal(result.speak, true);
    assert.ok(!result.model);
    assert.doesNotMatch(logs.join(' '), /10\.0|localhost|192\.168|private|test-key-|sk-xxx/);
  }
});

test('semanticAux 只为开启开关的模型传入对应的关思考参数', async () => {
  for (const [openaiChatModel, expected] of [
    ['glm-4.7-flash', { thinking: { type: 'disabled' } }],
    ['vendor/GLM-4.7', { thinking: { type: 'disabled' } }],
    ['zhipu-chat', { thinking: { type: 'disabled' } }],
    ['Qwen/Qwen3-8B', { enable_thinking: false }],
    ['deepseek-chat', { enable_thinking: false }],
    ['custom', { enable_thinking: false }],
  ]) {
    const { client, calls } = mockClient(() => reply(), { ...allTasks, openaiChatModel, disableThinking: true });
    await client.chat({ userPrompt: 'fixture' });
    await client.chat({ userPrompt: 'fixture', configOverride: { disableThinking: false } });
    const params = call => Object.fromEntries(Object.entries(call).filter(([key]) => key === 'thinking' || key === 'enable_thinking'));
    assert.deepEqual(params(calls[0]), expected, openaiChatModel);
    assert.deepEqual(params(calls[1]), {}, openaiChatModel);
    assert.equal(client.getConfig().disableThinking, true);
  }
});

test('semanticAux 主备开关相互独立，按实际命中的模型选择参数，未开启的备用不继承', async () => {
  const cfg = structuredClone(allTasks);
  cfg.openaiChatModel = 'glm-4.7-flash';
  cfg.disableThinking = true;
  Object.assign(cfg.openaiFallbacks[1], { model: 'qwen3-8b', disableThinking: true });
  const { client, calls } = mockClient(i => i < 3 ? fail(i === 1 ? 429 : 502) : reply(), cfg);
  assert.deepEqual(await client.chatJson(), { pong: true });
  assert.deepEqual(calls.map(x => [x.model, x.thinking, x.enable_thinking]), [
    ['glm-4.7-flash', { type: 'disabled' }, undefined],
    ['second', undefined, undefined],
    ['qwen3-8b', undefined, false],
  ]);
  cfg.disableThinking = false;
  Object.assign(cfg.openaiFallbacks[0], { model: 'GLM-4.7-Flash', disableThinking: true });
  const reverse = mockClient(i => i === 1 ? fail(502) : reply(), cfg);
  assert.equal((await reverse.client.testConnectivity()).chat.position, 2);
  assert.ok(!('thinking' in reverse.calls[0]) && !('enable_thinking' in reverse.calls[0]));
  assert.deepEqual(reverse.calls[1].thinking, { type: 'disabled' });
});

test('semanticAux 仅因不支持思考参数的 400 去参重试，同一预算且错误正文不进入日志', async () => {
  for (const [openaiChatModel, error] of [
    ['glm-4.7-flash', { error: { message: "Unknown parameter: 'thinking'. test-key-a" } }],
    ['glm-4.7-flash', { error: { param: 'thinking.type', code: 'unsupported_parameter' } }],
    ['qwen3', { detail: [{ loc: ['body', 'enable_thinking'], type: 'extra_forbidden', msg: 'Extra inputs are not permitted' }] }],
    ['qwen3', '不支持参数 enable_thinking'],
    ['qwen3', 'Unrecognized request argument supplied: enable_thinking'],
    ['qwen3', "unexpected keyword argument 'extra_body.enable_thinking'"],
    ['glm-4.7-flash', 'extra_body.thinking.type is not supported'],
    ['qwen3', "Parameter 'enable_thinking' is not supported by this model."],
    ['qwen3', { error: { param: 'enable_thinking', message: 'Unknown parameter' } }],
  ]) {
    const { client, calls, logs } = mockClient(i => i === 1
      ? new Response(typeof error === 'string' ? error : JSON.stringify(error), { status: 400 }) : reply(),
    { ...allTasks, openaiChatModel, disableThinking: true });
    assert.deepEqual(await client.chatJson({ userPrompt: 'private-fixture' }), { pong: true });
    assert.equal(calls.length, 2);
    const { thinking, enable_thinking, ...stripped } = calls[0];
    assert.ok(thinking || enable_thinking === false);
    assert.deepEqual(calls[1], stripped);
    assert.equal(calls[1].signal, calls[0].signal);
    assert.match(logs.join(' '), /重试/);
    assert.doesNotMatch(logs.join(' '), /test-key|private-fixture|unknown parameter|https:/i);
  }
});

test('semanticAux 无关 400 不重试，第二次 400 立即停止，去参后 5xx 仍按顺位切换', async () => {
  const cfg = { ...allTasks, openaiChatModel: 'qwen3', disableThinking: true };
  const unsupported = () => new Response('unknown parameter: enable_thinking', { status: 400 });
  for (const [message, enabled] of [
    ['Unknown parameter', true], ['Unrecognized argument.', true], ['未知参数', true],
    ["unexpected keyword argument 'extra_body'", true],
    ['{"error":{"param":"extra_body","code":"unsupported_parameter"}}', true],
    ['unknown parameter: temperature', true], ['unknown parameter: thinking', true],
    ['unknown parameter: enable_thinking_mode', true], ['unknown parameter: messages.enable_thinking', true],
    ['unknown parameter: extra_body.temperature', true],
    ['unknown parameter: temperature; sent enable_thinking=false', true],
    ['unknown parameter: temperature (enable_thinking=false)', true],
    ['prompt rejected: "enable_thinking is not supported" is quoted input', true],
    ['"enable_thinking is not supported" occurs in the prompt', true],
    ['unknown parameter: enable_thinking[0]', true],
    ['Bad request. Example: unknown parameter: enable_thinking', true],
    ['{"error":{"message":"invalid temperature; enable_thinking is not supported"}}', true],
    ['{"error":{"param":"enable_thinking","message":"bad input quoting unknown parameter: temperature"}}', true],
    ['{"error":{"param":"temperature","message":"unsupported with enable_thinking"}}', true],
    ['context length exceeded', true], ['unknown parameter: enable_thinking', false],
  ]) {
    const { client, calls } = mockClient(() => new Response(message, { status: 400 }), { ...cfg, disableThinking: enabled });
    await assert.rejects(client.chat(), /HTTP 400/);
    assert.equal(calls.length, 1, message);
  }
  const image = mockClient(() => new Response('Unknown parameter: enable_thinking', { status: 400 }),
    { ...cfg, openaiChatModel: 'glm-4.7' });
  assert.equal(await image.client.describeImageWithLlm({ base64Data: 'AA==' }), '');
  assert.equal(image.calls.length, 1, '未拒绝本次发送的 thinking，不重发图片');
  const repeated = mockClient(unsupported, cfg);
  await assert.rejects(repeated.client.chat(), /HTTP 400/);
  assert.equal(repeated.calls.length, 2);
  const switched = mockClient(i => i === 1 ? unsupported() : i === 2 ? fail(503) : reply(), cfg);
  assert.equal((await switched.client.testConnectivity()).chat.position, 2);
  assert.deepEqual(switched.calls.map(x => x.model), ['qwen3', 'qwen3', 'second']);
});

test('semanticAux 备用去参重试保留顺位和禁重定向，已撤销的主备密钥不再发送', async () => {
  const unsupported = () => new Response('unsupported parameter: thinking', { status: 400 });
  for (const revoke of ['none', 'primary', 'fallback']) {
    const cfg = structuredClone(allTasks);
    cfg.openaiChatModel = 'glm-4.7-flash';
    cfg.disableThinking = true;
    Object.assign(cfg.openaiFallbacks[0], { model: 'glm-4.7', disableThinking: true });
    const { client, calls } = mockClient(i => {
      if (i === 1) {
        if (revoke !== 'primary') return fail(429);
        cfg.openaiApiKey = '';
        return unsupported();
      }
      if (i === 2) {
        if (revoke === 'fallback') cfg.openaiFallbacks[0].apiKey = '';
        return unsupported();
      }
      return reply();
    }, cfg);
    if (revoke === 'none') {
      assert.equal((await client.testConnectivity()).chat.position, 2);
      assert.deepEqual(calls.map(c => c.redirect), ['follow', 'manual', 'manual']);
      assert.deepEqual(calls[1].thinking, { type: 'disabled' });
      assert.ok(!('thinking' in calls[2]) && !('enable_thinking' in calls[2]));
      assert.equal(calls[2].auth, calls[1].auth);
    } else {
      await assert.rejects(client.chat(), /HTTP 400/);
      assert.equal(calls.length, revoke === 'primary' ? 1 : 2);
    }
  }
});

test('semanticAux 已收到 400，诊断超时、迟到、读失败或超长均不重发或切备用', async () => {
  const cfg = { ...allTasks, disableThinking: true };
  const late = Promise.withResolvers();
  const { client, calls, logs } = mockClient(i => i === 1
    ? { status: 400, ok: false, text: () => late.promise } : reply(), cfg);
  await assert.rejects(client.chatJson(), { status: 400, retryable: false });
  assert.ok(calls[0].signal.aborted);
  late.resolve('unsupported parameter: enable_thinking');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(c => c.model), ['main']);
  assert.equal(logs.length, 0);
  const broken = mockClient(() => ({ status: 400, ok: false, text: async () => { throw new Error('read failed'); } }), cfg);
  await assert.rejects(broken.client.chat(), { status: 400, retryable: false });
  assert.equal(broken.calls.length, 1);
  const huge = mockClient(() => new Response('unknown parameter: enable_thinking ' + 'x'.repeat(9000), { status: 400 }), cfg);
  await assert.rejects(huge.client.chat(), /HTTP 400/);
  assert.equal(huge.calls.length, 1);
});

test('semanticAux 明确拒绝思考参数后，去参请求自身超时仍可切备用', async () => {
  const { client, calls } = mockClient(i => {
    if (i === 1) return new Response('unsupported parameter: enable_thinking', { status: 400 });
    if (i === 2) return new Promise(() => {});
    return reply();
  }, { ...allTasks, disableThinking: true });
  assert.deepEqual(await client.chatJson(), { pong: true });
  assert.deepEqual(calls.map(c => c.model), ['main', 'main', 'second']);
  assert.equal(calls[1].signal, calls[0].signal);
  assert.ok(calls[1].signal.aborted);
  assert.ok(!('enable_thinking' in calls[1]));
});

test('semanticAux 关思考仅作用于聊天，图片仍只发给主模型，向量请求不加字段', async () => {
  const cfg = { ...allTasks, disableThinking: true, embeddingBackend: 'openai-compatible' };
  const { client, calls } = mockClient(i => {
    if (i === 1) return new Response('unsupported parameter: enable_thinking', { status: 400 });
    if (i === 2) return reply('{"caption":"风景"}');
    if (i === 3) return fail(502);
    return Response.json({ data: [{ embedding: [1, 0] }] });
  }, cfg);
  assert.equal(await client.describeImageWithLlm({ base64Data: 'AA==' }), '风景');
  assert.equal(calls[0].enable_thinking, false);
  assert.equal(calls[1].max_tokens, 120);
  assert.ok(!('enable_thinking' in calls[1]));
  assert.equal(await client.describeImageWithLlm({ base64Data: 'AA==' }), '');
  assert.deepEqual(await client.embedText('fixture'), [1, 0]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(c => new URL(c.url).hostname === 'main.example'));
  assert.ok(!('enable_thinking' in calls[3]) && !('thinking' in calls[3]));
});

for (const status of [429, 502]) {
  test(`semanticAux HTTP ${status} 切到第二顺位，保留输入并切换凭据`, async () => {
    const { client, calls, logs } = mockClient((i) => i === 1 ? fail(status) : reply());
    assert.deepEqual(await client.chatJson({ systemPrompt: 'system', userPrompt: 'prompt' }), { pong: true });
    assert.deepEqual(calls.map((c) => [c.url, c.model, c.auth]), [
      ['https://main.example/v1/chat/completions', 'main', 'Bearer test-key-a'],
      ['https://backup.example/v1/chat/completions', 'second', 'Bearer test-key-b'],
    ]);
    assert.deepEqual(calls[0].messages, calls[1].messages);
    assert.match(logs.join(' '), /#2 second/);
    assert.doesNotMatch(logs.join(' '), /test-key-|prompt|https:/);
  });
}

test('semanticAux 跳过禁用项，网络错误可切换，免密通道不继承主密钥，测速显示实际顺位', async () => {
  const cfg = structuredClone(config);
  cfg.openaiFallbacks[0].enabled = false;
  const { client, calls, logs } = mockClient((i) => {
    if (i === 1) throw new TypeError('connection reset test-key-a');
    return reply();
  }, cfg);
  const result = await client.testConnectivity();
  assert.equal(result.ok, true);
  assert.equal(result.chat.model, 'third');
  assert.equal(result.chat.position, 3);
  assert.deepEqual(calls.map((c) => c.model), ['main', 'third']);
  assert.equal(calls[1].auth, undefined);
  assert.doesNotMatch(JSON.stringify({ logs, result }), /test-key-/);
});

test('semanticAux 超时覆盖响应体，忽略 abort 的请求也共享同一总预算', async () => {
  const stuck = () => new Promise(() => {});
  const { client, calls } = mockClient((i) => i === 1 ? { ok: true, text: stuck } : stuck());
  const started = performance.now();
  await assert.rejects(client.chatJson(), /超时/);
  assert.deepEqual(calls.map((c) => c.model), ['main', 'second', 'third']);
  assert.ok(calls.every((c) => c.signal.aborted));
  assert.ok(performance.now() - started < 2800, '三个通道不能各自耗尽 1500 ms 超时');
});

test('semanticAux 超时后可成功转移，全部失败向调用方抛最后一个错误', async () => {
  const first = mockClient((i) => {
    if (i === 1) throw new DOMException('deadline', 'TimeoutError');
    return reply('raw success');
  });
  assert.equal(await first.client.chat(), 'raw success');
  const { client, calls, logs } = mockClient((i) => fail([429, 502, 503][i - 1]));
  await assert.rejects(client.chatJson(), (err) => {
    assert.equal(err.status, 503);
    assert.match(err.message, /HTTP 503/);
    assert.doesNotMatch(err.message, /test-key-/);
    return true;
  });
  assert.deepEqual(calls.map((c) => c.model), ['main', 'second', 'third']);
  assert.doesNotMatch(logs.join(' '), /test-key-/);
});

test('semanticAux 非重试错误立即停止，响应正文不进入日志或测速结果', async () => {
  for (const response of [fail(401), fail(400), new Response('test-key-a'), reply('test-key-b')]) {
    const { client, calls, logs } = mockClient(() => response);
    const result = await client.testConnectivity();
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify({ logs, result }), /test-key-/);
  }
});

test('semanticAux 过滤无效条目、限制 5 个、主备脱敏，重排或改名不串密钥', () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({
    baseUrl: 'https://shared.example/v1/', model: 'm' + i, apiKey: 'test-key-' + i,
  }));
  const credentialUrl = new URL('https://invalid.example/');
  credentialUrl.username = 'name';
  credentialUrl.password = 'test';
  const normalized = normalizeSemanticAuxConfig({
    ...config,
    openaiFallbacks: [
      null, {}, { baseUrl: 'file:///a', model: 'a' }, { baseUrl: credentialUrl.href, model: 'b' },
      { baseUrl: 'https://bad.example/?token=secret', model: 'c' }, { ...entries[0], enabled: 'false' },
      { ...entries[0], model: ' ' }, { ...entries[0], apiKey: {} }, ...entries,
    ],
  });
  const masked = maskSemanticAuxConfig(normalized);
  assert.equal(masked.openaiFallbacks.length, 5);
  assert.ok(masked.openaiFallbacks.every((row) => row.enabled && row.hasApiKey && !('apiKey' in row)));
  assert.doesNotMatch(JSON.stringify(masked), /test-key-|secret/);
  const [a, b, c, d] = masked.openaiFallbacks;
  const changed = normalizeSemanticAuxConfig({ openaiFallbacks: [
    { ...b, model: 'renamed', apiKey: '' }, a, { ...c, baseUrl: 'https://new.example' }, { ...d, clearApiKey: true },
  ] }, normalized);
  assert.deepEqual(changed.openaiFallbacks.map((row) => row.apiKey), ['test-key-1', 'test-key-0', '', '']);
  assert.deepEqual(normalizeSemanticAuxConfig({ enabled: false }, changed).openaiFallbacks, changed.openaiFallbacks);
  assert.deepEqual(normalizeSemanticAuxConfig({ openaiFallbacks: [] }, changed).openaiFallbacks, []);
});

test('semanticAux 发送前重新检查通道授权，跳过停用、删除、改址或换密钥的通道', async () => {
  for (const change of [
    rows => { rows[0].enabled = false; },
    rows => { rows.shift(); },
    rows => { rows[0].baseUrl = 'https://other.example'; },
    rows => { rows[0].apiKey = 'changed-key'; },
    rows => { rows[0].model = 'changed'; },
  ]) {
    const cfg = structuredClone(config);
    const { client, calls } = mockClient((n) => {
      if (n === 1) { change(cfg.openaiFallbacks); return fail(429); }
      return reply();
    }, cfg);
    await client.chatJson();
    assert.deepEqual(calls.map(c => c.model), ['main', 'third']);
    assert.equal(calls[1].auth, undefined);
  }
  for (const change of [
    cfg => { cfg.enabled = false; },
    cfg => { cfg.backend = 'antigravity'; },
    cfg => { cfg.openaiFallbacks = []; },
  ]) {
    const cfg = structuredClone(config);
    const { client, calls } = mockClient(() => { change(cfg); return fail(502); }, cfg);
    await assert.rejects(client.chat(), /HTTP 502/);
    assert.equal(calls.length, 1);
  }
});

test('semanticAux 切备用时采纳最新思考开关，发送后策略改变不再去参重发', async () => {
  for (const current of [true, false]) {
    const cfg = structuredClone(allTasks);
    cfg.openaiFallbacks[0].disableThinking = !current;
    const { client, calls } = mockClient(i => {
      if (i === 1) {
        cfg.openaiFallbacks[0].disableThinking = current;
        return fail(429);
      }
      return reply();
    }, cfg);
    assert.deepEqual(await client.chatJson(), { pong: true });
    assert.deepEqual(calls.map(c => c.model), ['main', 'second']);
    assert.equal(calls[1].enable_thinking, current ? false : undefined);
  }
  const cfg = normalizeSemanticAuxConfig(allTasks);
  cfg.openaiFallbacks[0].disableThinking = true;
  const { client, calls } = mockClient(i => {
    if (i === 1) return fail(502);
    cfg.openaiFallbacks[0].disableThinking = false;
    return new Response('unsupported parameter: enable_thinking', { status: 400 });
  }, cfg);
  await assert.rejects(client.chat(), { status: 400, retryable: false });
  assert.deepEqual(calls.map(c => c.model), ['main', 'second']);
  assert.equal(calls[1].enable_thinking, false);
});

test('semanticAux 备用请求不自动跟随重定向', async () => {
  const { client, calls } = mockClient(n => fail(n === 1 ? 429 : 307));
  await assert.rejects(client.chat(), /HTTP 307/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].redirect, 'manual');
});

test('semanticAux 同地址同模型的两个条目不能借用对方的启用状态', async () => {
  const [a, b] = config.openaiFallbacks;
  const cfg = normalizeSemanticAuxConfig({ ...config, openaiFallbacks: [a, b, { ...a }] });
  const { client, calls } = mockClient(n => {
    if (n === 1) { cfg.openaiFallbacks.shift(); return fail(429); }
    return reply();
  }, cfg);
  await client.chatJson();
  assert.deepEqual(calls.map(x => x.model), ['main', 'third']);
});

function testRoutes(extra = {}) {
  const cfg = { semanticAux: normalizeSemanticAuxConfig(config) };
  const protectedKeys = new Set();
  const disk = {};
  let failWrite = false;
  const handler = createMemoryV2Routes({
    getCfg: () => cfg, ROOT: '.', readConfigObject: () => structuredClone(disk),
    atomicWriteJson: (_, file) => {
      if (failWrite) throw new Error('write failed');
      Object.assign(disk, file);
    },
    silenceJudge: { getConfig: () => ({}), getStats: () => ({}), updateConfig: value => value },
    rememberProtectedCredential: (key) => protectedKeys.add(key),
    ...extra,
  });
  async function request(path, body, expectedStatus = 200) {
    let result;
    await handler({ method: body ? 'POST' : 'GET', headers: {} }, null, new URL(path, 'http://localhost/api/'),
      { readBody: async () => body, sendJson: (r, status = 200) => { assert.equal(status, expectedStatus); result = r; } });
    assert.equal(result.ok, expectedStatus === 200);
    assert.doesNotMatch(JSON.stringify(result), /test-key-/);
    if (path === 'silence-judge') return result.stats;
    return result.config || result.semanticAux || result;
  }
  return { request, cfg, protectedKeys, disk, failWrites: () => { failWrite = true; } };
}

test('semanticAux 拒绝两入口的明文远程密钥，保留回环、HTTPS 和免密服务', async () => {
  const { request, disk } = testRoutes();
  const original = await request('semantic-aux');
  for (const baseUrl of ['http://fallback.example', 'http://127.0.0.1.example/v1', 'http://192.0.2.1', 'http://[2001:db8::1]']) {
    const patch = { openaiFallbacksRevision: original.openaiFallbacksRevision,
      openaiFallbacks: [{ baseUrl, model: 'http', apiKey: 'test-key-c' }] };
    for (const warning of [
      await request('semantic-aux', patch, 400),
      await request('small-model-hub', { semanticAux: patch }, 400),
    ]) assert.match(warning.error, /HTTPS/);
    assert.equal(disk.semanticAux, undefined);
    const { client, calls } = mockClient(() => fail(502), { ...config, ...patch });
    await assert.rejects(client.chat(), /502/);
    assert.equal(calls.length, 1, '手写不安全配置也不能发出备用请求');
  }
  const rows = ['https://backup.example', 'http://127.0.0.2', 'http://[::1]', 'http://localhost:8080', 'http://fallback.example']
    .map((baseUrl, i) => ({ baseUrl, model: 'm' + i, apiKey: i === 4 ? '' : 'test-key-c' }));
  const next = await request('semantic-aux', { openaiFallbacks: rows, openaiFallbacksRevision: original.openaiFallbacksRevision });
  assert.deepEqual(next.openaiFallbacks.map(x => x.hasApiKey), [true, true, true, true, false]);
  const { client, calls } = mockClient(n => n <= 5 ? fail(429) : reply(), disk.semanticAux);
  await client.chat();
  assert.deepEqual(calls.slice(1).map(c => c.auth), [...Array(4).fill('Bearer test-key-c'), undefined]);
});

test('semanticAux 测速拒绝过期顺位，旧版主通道表单不继承备用列表', async () => {
  const overrides = [];
  const { request } = testRoutes({ semanticAux: { testConnectivity: async override => {
    overrides.push(override); return { ok: true };
  } } });
  const before = await request('small-model-hub');
  const old = { openaiFallbacksRevision: before.openaiFallbacksRevision };
  const next = await request('semantic-aux', { ...old, openaiFallbacks: before.openaiFallbacks.reverse() });
  await request('semantic-aux/test', old, 409);
  assert.equal(overrides.length, 0);
  await request('semantic-aux/test', { openaiFallbacksRevision: next.openaiFallbacksRevision });
  await request('semantic-aux/test', {});
  await request('semantic-aux/test', { openaiChatModel: 'test' });
  assert.deepEqual(overrides, [null, null, { openaiChatModel: 'test', openaiFallbacks: [] }]);
});

test('semanticAux 配置替换失败时两入口均保留原文件并清理临时文件', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aux-rename-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'config.json');
  const original = JSON.stringify({ semanticAux: config });
  fs.writeFileSync(file, original);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return rename(from, to);
  });
  const { request, cfg } = testRoutes({ ROOT: root, atomicWriteJson, readConfigObject: () => JSON.parse(original) });
  for (const route of ['semantic-aux', 'small-model-hub']) {
    const patch = { openaiChatModel: 'new-model' };
    await assert.rejects(request(route, route === 'semantic-aux' ? patch : { semanticAux: patch }), /busy/);
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.deepEqual(fs.readdirSync(root), ['config.json']);
    assert.equal(cfg.semanticAux.openaiChatModel, 'main');
  }
});

test('小模型中枢与语义接口读写同一范围，旧表单保留范围，非法值不扩大范围', async () => {
  const { request, cfg, disk } = testRoutes();
  delete cfg.semanticAux.disableThinkingScope;
  assert.equal((await request('small-model-hub')).disableThinkingScope, 'silence_only');
  await request('small-model-hub', { semanticAux: { disableThinking: true, disableThinkingScope: 'all' } });
  assert.equal((await request('semantic-aux')).disableThinkingScope, 'all');
  await request('semantic-aux', { embeddingEnabled: true });
  assert.equal(disk.semanticAux.disableThinkingScope, 'all');
  await request('semantic-aux', { disableThinkingScope: 'invalid' });
  assert.equal((await request('small-model-hub')).disableThinkingScope, 'silence_only');
  assert.equal(disk.semanticAux.disableThinking, true);
  assert.equal(disk.semanticAux.openaiFallbacks[0].apiKey, 'test-key-b');
});

test('semanticAux 关思考随通道保存、回显及排序，旧表单省略开关时保留，换模型默认关闭', async () => {
  const { request, disk } = testRoutes();
  const first = await request('small-model-hub');
  const { openaiFallbacks, openaiFallbacksRevision } = first;
  openaiFallbacks[0].disableThinking = true;
  const saved = await request('small-model-hub', { semanticAux: { disableThinking: true, openaiFallbacks, openaiFallbacksRevision } });
  assert.notEqual(saved.openaiFallbacksRevision, openaiFallbacksRevision);
  assert.equal(saved.disableThinking, true);
  assert.deepEqual(saved.openaiFallbacks.map(r => r.disableThinking), [true, false]);
  await request('semantic-aux', { embeddingEnabled: true });
  const old = await request('semantic-aux');
  const sorted = await request('semantic-aux', {
    openaiFallbacksRevision: old.openaiFallbacksRevision,
    openaiFallbacks: old.openaiFallbacks.reverse().map(({ disableThinking, ...row }) => row),
  });
  assert.equal(sorted.disableThinking, true);
  assert.deepEqual(sorted.openaiFallbacks.map(r => r.disableThinking), [false, true]);
  assert.equal(disk.semanticAux.openaiFallbacks[1].apiKey, 'test-key-b');
  const renamed = { ...sorted.openaiFallbacks[1], model: 'another' };
  delete renamed.disableThinking;
  const reset = await request('semantic-aux', {
    disableThinking: false, openaiFallbacksRevision: sorted.openaiFallbacksRevision, openaiFallbacks: [renamed],
  });
  assert.equal(reset.disableThinking, false);
  assert.equal(reset.openaiFallbacks[0].disableThinking, false);
});

test('semanticAux 旧表单仅在主地址和模型都未变化时继承关闭思考设置', async () => {
  for (const route of ['semantic-aux', 'small-model-hub']) {
    const { request, disk } = testRoutes();
    const save = patch => request(route, route === 'semantic-aux' ? patch : { semanticAux: patch });
    await save({ disableThinking: true });
    assert.equal((await save({ embeddingEnabled: true })).disableThinking, true);
    assert.equal((await save({ openaiChatModel: ' main ', openaiBaseUrl: config.openaiBaseUrl + '/' })).disableThinking, true);
    assert.equal((await save({ openaiChatModel: 'new' })).disableThinking, false);
    assert.equal(disk.semanticAux.disableThinking, false);
    assert.equal((await save({ openaiChatModel: 'other', disableThinking: true })).disableThinking, true);
    assert.equal((await save({ openaiBaseUrl: 'https://other.example/v1' })).disableThinking, false);
    assert.equal(normalizeSemanticAuxConfig(disk.semanticAux).disableThinking, false);
  }
});

test('semanticAux 两个控制台入口均脱敏并保留旧版表单未提交的通道', async () => {
  const { request, protectedKeys, disk } = testRoutes();
  const snapshot = await request('small-model-hub');
  assert.ok(snapshot.openaiFallbacks[0].hasApiKey);
  const sorted = await request('small-model-hub', { semanticAux: {
    openaiFallbacks: snapshot.openaiFallbacks.reverse(), openaiFallbacksRevision: snapshot.openaiFallbacksRevision,
  }, tasks: { sleepLlmEnabled: true } });
  assert.equal(disk.semanticAux.openaiFallbacks[1].apiKey, 'test-key-b');
  assert.ok(protectedKeys.has('test-key-b'));
  assert.ok((await request('semantic-aux')).openaiFallbacks[1].hasApiKey);
  await request('semantic-aux', { embeddingEnabled: true });
  assert.equal(disk.semanticAux.openaiFallbacks[1].apiKey, 'test-key-b');
  await request('small-model-hub', { semanticAux: { openaiFallbacks: [], openaiFallbacksRevision: sorted.openaiFallbacksRevision } });
  assert.deepEqual(disk.semanticAux.openaiFallbacks, []);
});

test('semanticAux 写盘失败不发布配置、启用任务或登记新密钥', async () => {
  const { request, protectedKeys, cfg, failWrites } = testRoutes();
  const previous = structuredClone(cfg);
  const snapshot = await request('semantic-aux');
  const patch = { openaiFallbacksRevision: snapshot.openaiFallbacksRevision,
    openaiFallbacks: [{ baseUrl: 'https://new.example', model: 'new', apiKey: 'test-key-c' }] };
  failWrites();
  await assert.rejects(request('small-model-hub', {
    semanticAux: patch, tasks: { sleepLlmEnabled: true, affectionAutoBg: true, rolloverAutoSummary: true },
    silenceJudge: { mode: 'active' },
  }), /write failed/);
  await assert.rejects(request('semantic-aux', patch), /write failed/);
  assert.deepEqual(cfg, previous);
  assert.equal(protectedKeys.size, 0);
});

test('semanticAux 两个入口拒绝过期或无版本的整表覆盖，不能复活已停用或删除的通道', async () => {
  const { request, cfg, disk } = testRoutes();
  const stale = await request('small-model-hub');
  assert.ok(stale.openaiFallbacksRevision);
  await request('semantic-aux', { openaiFallbacksRevision: stale.openaiFallbacksRevision,
    openaiFallbacks: [{ ...stale.openaiFallbacks[0], model: '' }] }, 400);
  assert.equal(disk.semanticAux, undefined, '非法替换应完整拒绝，不应截断旧列表');
  const disabled = await request('semantic-aux', { openaiFallbacksRevision: stale.openaiFallbacksRevision,
    openaiFallbacks: stale.openaiFallbacks.map(x => ({ ...x, enabled: false })) });
  assert.notEqual(stale.openaiFallbacksRevision, disabled.openaiFallbacksRevision);
  await request('small-model-hub', { semanticAux: stale, tasks: { sleepLlmEnabled: true } }, 409);
  assert.equal(cfg.semanticAux.sleepLlmEnabled, false);
  assert.equal(cfg.semanticAux.openaiFallbacks[0].enabled, false);
  await request('small-model-hub', { tasks: { sleepLlmEnabled: true, affectionAutoBg: true } });
  assert.equal(cfg.semanticAux.sleepLlmEnabled, true);
  assert.equal(disk.socialV2.affection.autoBackgroundEval, true);
  assert.equal(disk.semanticAux.openaiFallbacks[0].enabled, false);
  await request('small-model-hub', { semanticAux: { openaiFallbacksRevision: disabled.openaiFallbacksRevision, openaiFallbacks: [] } });
  await request('semantic-aux', stale, 409);
  await request('semantic-aux', { openaiFallbacks: stale.openaiFallbacks }, 409);
  assert.deepEqual(disk.semanticAux.openaiFallbacks, []);
  assert.deepEqual(cfg.semanticAux.openaiFallbacks, []);
});

test('semanticAux 延迟提交的旧草稿在读取请求体后校验版本，开关更新保留新列表', async () => {
  const { request, cfg } = testRoutes();
  const first = await request('semantic-aux');
  const { promise, resolve } = Promise.withResolvers();
  const delayed = request('semantic-aux', promise, 409);
  await request('small-model-hub', { semanticAux: { openaiFallbacks: [], openaiFallbacksRevision: first.openaiFallbacksRevision } });
  resolve(first);
  await delayed;
  assert.deepEqual(cfg.semanticAux.openaiFallbacks, []);
});

async function setupSmallModelHub(customApi) {
  const elements = {};
  const field = () => ({ dataset: {}, value: '', parentElement: {}, focus() {}, addEventListener(k, fn) { this[k] = fn; } });
  for (const id of ['smallModelHubPanel', 'smhModelSelect', 'smhTaskSleepChk', 'smhFallbacks', 'smhSaveStatus',
    'smhOpenaiUrl', 'smhOpenaiModel', 'smhResetStatsBtn', 'smhDisableThinkingScope',
    'smhAddFallback', 'smhReloadFallbacks', 'smhTestBtn', 'smhOpenaiSaveBtn', 'smhDisableThinking']) elements[id] = field();
  const list = elements.smhFallbacks;
  list.replaceChildren = () => { list.children = []; };
  list.append = row => { list.children.push(row); list.lastElementChild = row; };
  const inputs = {};
  const row = { dataset: {}, remove() { list.replaceChildren(); }, querySelector(selector) { return inputs[selector] ??= field(); } };
  elements.smhFallbackRow = { content: { firstElementChild: { cloneNode: () => row } } };
  const document = { getElementById: id => elements[id], querySelectorAll: () => [] };
  const posts = [], window = {};
  let revision = 'first', releaseRead, confirmed = false;
  const api = async (path, method, body) => {
    if (customApi) return customApi(path, method, body);
    if (method === 'POST') posts.push({ path, body });
    if (revision === 'conflict' && method === 'POST') return { ok: false, error: '备用列表已变更' };
    if (revision === 'unavailable') throw new Error('offline');
    if (method !== 'POST' && revision === 'delayed') {
      await new Promise(resolve => { releaseRead = resolve; });
      return { ok: true, semanticAux: { openaiFallbacks: [{ model: 'stale' }] } };
    }
    const entries = revision === 'toggle' ? [{ baseUrl: 'https://one.example', model: 'one', disableThinking: true }] : [];
    return { ok: true, semanticAux: { enabled: true, backend: 'openai-compatible', disableThinking: true,
      openaiFallbacks: entries, openaiFallbacksRevision: revision } };
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  runInNewContext(readConsoleViewSource('small-model-hub'),
    { window, document, api, URL, esc: String, uiConfirm: async () => confirmed });
  await tick();
  return {
    window, elements, tick, inputs, list, row, posts,
    setRevision(value) { revision = value; },
    finishRead() { releaseRead(); },
    confirmReload() { confirmed = true; },
  };
}

test('小模型中枢回显关闭思考范围，刷新不丢草稿，保存后可还原仅精判', async () => {
  const html = assembleConsoleTemplate(new URL('../public/console.html', import.meta.url));
  const options = html.match(/<select id="smhDisableThinkingScope"[^>]*>(.*?)<\/select>/s)?.[1] || '';
  assert.deepEqual([...options.matchAll(/value="([^"]+)"/g)].map(m => m[1]), ['silence_only', 'all']);
  const channel = { enabled: true, backend: 'openai-compatible', disableThinking: false };
  const { window, elements, tick } = await setupSmallModelHub(async (_path, _method, body) => {
    Object.assign(channel, body?.semanticAux);
    return { ok: true, semanticAux: { ...channel } };
  });
  const scope = elements.smhDisableThinkingScope;
  assert.equal(scope.value, 'silence_only');
  for (const value of ['all', 'silence_only']) {
    scope.value = value;
    scope.change();
    await window.refreshSmallModelHub();
    assert.equal(scope.value, value);
    elements.smhOpenaiSaveBtn.click();
    await tick();
    assert.equal(channel.disableThinkingScope, value);
    assert.equal(channel.disableThinking, false, '切换范围不会帮主通道打勾');
    assert.equal(scope.value, value);
  }
});

test('小模型面板保存和刷新不覆盖在途期间的新思考开关编辑，保存最新值后才恢复同步', async () => {
  const pending = Promise.withResolvers(), saved = [];
  const channel = { openaiBaseUrl: config.openaiBaseUrl, openaiChatModel: 'main', disableThinking: false };
  const api = async (path, method, body) => {
    assert.equal(path, '/api/small-model-hub', '仍有修改未保存时不应测速');
    if (body?.semanticAux) {
      saved.push(body.semanticAux.disableThinking);
      if (saved.length === 1) await pending.promise;
      Object.assign(channel, body.semanticAux);
    }
    return { ok: true, semanticAux: { enabled: true, backend: 'openai-compatible', ...channel } };
  };
  const { window, elements, tick } = await setupSmallModelHub(api);
  const toggle = elements.smhDisableThinking;
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.change();
  const first = elements.smhTestBtn.click();
  toggle.checked = false;
  toggle.change();
  pending.resolve();
  await first;
  assert.equal(toggle.checked, false);
  assert.match(elements.smhSaveStatus.textContent, /未保存/);
  await window.refreshSmallModelHub();
  await elements.smhResetStatsBtn.click();
  assert.equal(toggle.checked, false);
  elements.smhOpenaiSaveBtn.click();
  await tick();
  assert.deepEqual(saved, [true, false]);
  assert.equal(elements.smhSaveStatus.textContent, '已生效');
  channel.disableThinking = true;
  await window.refreshSmallModelHub();
  assert.equal(toggle.checked, true);
  const url = elements.smhOpenaiUrl, model = elements.smhOpenaiModel;
  url.value += '/';
  url.oninput();
  model.value = ' main ';
  model.oninput();
  assert.equal(toggle.checked, true, '规范化后身份未变');
  model.value = 'other';
  model.oninput();
  await window.refreshSmallModelHub();
  assert.equal(model.value, 'other');
  assert.equal(toggle.checked, false, '新模型不会继承旧开关');
  toggle.checked = true;
  toggle.change();
  elements.smhOpenaiSaveBtn.click();
  await tick();
  assert.equal(channel.openaiChatModel, 'other');
  assert.equal(channel.disableThinking, true, '允许为新模型显式开启');
  url.value = 'https://other.example/v1';
  elements.smhOpenaiSaveBtn.click();
  await tick();
  assert.equal(channel.disableThinking, false, '即使自动填充未触发 input，换地址也不能套用旧设置');
});

test('小模型面板保留未完成的备用草稿，独立保存任务开关并阻止错误测速', async () => {
  const { window, elements, tick, inputs, list, row, posts, setRevision, finishRead, confirmReload } = await setupSmallModelHub();
  assert.equal(elements.smhDisableThinking.checked, true);
  elements.smhAddFallback.click();
  assert.equal(inputs['[data-disable-thinking]'].checked, false);
  inputs['[type=url]'].value = 'https://draft.example';
  elements.smhTaskSleepChk.checked = true;
  elements.smhTaskSleepChk.change();
  await tick();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.tasks.sleepLlmEnabled, true);
  assert.ok(!Object.hasOwn(posts[0].body.semanticAux, 'openaiFallbacks'));
  assert.match(elements.smhSaveStatus.textContent, /备用列表未保存/);
  setRevision('another-tab');
  await window.refreshSmallModelHub();
  assert.equal(list.children[0], row);
  await elements.smhTestBtn.click();
  assert.equal(posts.length, 1);
  assert.match(elements.smhSaveStatus.textContent, /请检查备用模型/);
  inputs['[type=text]'].value = 'ready';
  inputs['[data-disable-thinking]'].checked = true;
  inputs['[data-disable-thinking]'].change();
  elements.smhDisableThinking.checked = false;
  row.oninput();
  setRevision('delayed');
  const older = window.refreshSmallModelHub();
  setRevision('saved');
  elements.smhOpenaiSaveBtn.click();
  await tick();
  assert.equal(posts[1].body.semanticAux.openaiFallbacksRevision, 'first');
  assert.equal(posts[1].body.semanticAux.openaiFallbacks[0].model, 'ready');
  assert.equal(posts[1].body.semanticAux.disableThinking, false);
  assert.equal(posts[1].body.semanticAux.openaiFallbacks[0].disableThinking, true);
  finishRead();
  await older;
  assert.equal(list.children.length, 0, '提交前发出的旧请求不能覆盖已保存的列表');

  elements.smhAddFallback.click();
  inputs['[type=url]'].value = 'https://draft.example';
  inputs['[type=text]'].value = 'draft';
  setRevision('conflict');
  await elements.smhTestBtn.click();
  assert.equal(posts.at(-1).body.semanticAux.openaiFallbacksRevision, 'saved');
  assert.match(elements.smhSaveStatus.textContent, /备用列表已变更/);
  await elements.smhReloadFallbacks.click();
  assert.equal(list.children[0], row, '取消不放弃草稿');
  confirmReload();
  setRevision('unavailable');
  await elements.smhReloadFallbacks.click();
  assert.match(elements.smhSaveStatus.textContent, /重载失败/);
  assert.equal(inputs['[type=text]'].value, 'draft');
  assert.equal(list.children[0], row);
  setRevision('delayed');
  const reload = elements.smhReloadFallbacks.click();
  await tick();
  row.oninput();
  finishRead();
  await reload;
  assert.equal(inputs['[type=text]'].value, 'draft', '重载期间的新输入不可被迟到的响应覆盖');
  inputs['[data-remove]'].onclick();
  setRevision('latest');
  await elements.smhReloadFallbacks.click();
  assert.match(elements.smhSaveStatus.textContent, /已重载/);
  elements.smhAddFallback.click();
  inputs['[type=url]'].value = 'https://new.example';
  inputs['[type=text]'].value = 'new';
  await elements.smhTestBtn.click();
  assert.equal(posts.at(-2).body.semanticAux.openaiFallbacksRevision, 'latest');
  assert.equal(posts.at(-1).path, '/api/semantic-aux/test');
  assert.equal(posts.at(-1).body.openaiFallbacksRevision, 'latest');

  setRevision('toggle');
  await window.refreshSmallModelHub();
  const toggle = inputs['[data-disable-thinking]'];
  assert.equal(toggle.checked, true);
  inputs['[type=url]'].value = 'https://two.example';
  inputs['[type=url]'].oninput();
  assert.equal(toggle.checked, false);
  toggle.checked = true;
  toggle.change();
  inputs['[type=text]'].value = 'two';
  inputs['[type=text]'].oninput();
  assert.equal(toggle.checked, false);
  row.oninput();
  setRevision('saved');
  elements.smhOpenaiSaveBtn.click();
  await tick();
  assert.equal(posts.at(-1).body.semanticAux.openaiFallbacks[0].disableThinking, false);

  // 缓存的旧版模板没有关思考控件，不能阻止保存或把已存开关覆盖为 false。
  const query = row.querySelector;
  row.querySelector = selector => selector === '[data-disable-thinking]' ? null : query(selector);
  elements.smhAddFallback.click();
  inputs['[type=url]'].value = 'https://legacy.example';
  inputs['[type=text]'].value = 'legacy';
  elements.smhOpenaiSaveBtn.click();
  await tick();
  const legacy = posts.at(-1).body.semanticAux.openaiFallbacks[0];
  assert.equal(legacy.model, 'legacy');
  assert.ok(!Object.hasOwn(JSON.parse(JSON.stringify(legacy)), 'disableThinking'));
});
