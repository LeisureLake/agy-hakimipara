import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import {
  createSemanticAuxClient, maskSemanticAuxConfig, normalizeSemanticAuxConfig,
} from '../src/semantic-backend.js';

const config = {
  enabled: true, backend: 'openai-compatible', timeoutMs: 1500,
  openaiBaseUrl: 'https://main.example/v1', openaiChatModel: 'main', openaiApiKey: 'test-key-a',
  openaiFallbacks: [
    { baseUrl: 'https://backup.example/v1/', model: 'second', apiKey: 'test-key-b' },
    { baseUrl: 'http://localhost:11434/v1', model: 'third' },
  ],
};
const reply = (content = '{"pong":true}') => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
const fail = (status) => new Response('rejected test-key-a test-key-b', { status });

function mockClient(respond, cfg = config) {
  const calls = [], logs = [];
  const client = createSemanticAuxClient({
    getConfig: () => cfg,
    log: (msg) => logs.push(msg),
    fetchImpl: async (url, { body, headers, signal }) => {
      calls.push({ url, ...JSON.parse(body), auth: headers.authorization, signal });
      return respond(calls.length, signal);
    },
  });
  return { client, calls, logs };
}

test('semanticAux 主通道优先，原单模型配置与 Antigravity 路径兼容', async () => {
  const { client, calls } = mockClient(() => reply());
  assert.deepEqual(await client.chatJson(), { pong: true });
  assert.deepEqual(calls.map((c) => c.model), ['main']);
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

test('semanticAux 两个控制台入口均脱敏并保留旧版表单未提交的通道', async () => {
  const cfg = { semanticAux: normalizeSemanticAuxConfig(config) };
  const protectedKeys = new Set();
  let saved;
  const handler = createMemoryV2Routes({
    getCfg: () => cfg, ROOT: '.', readConfigObject: () => ({}), atomicWriteJson: (_, file) => { saved = file.semanticAux; },
    silenceJudge: { getConfig: () => ({}), getStats: () => ({}) },
    rememberProtectedCredential: (key) => protectedKeys.add(key),
  });
  async function request(path, body) {
    let result;
    await handler({ method: body ? 'POST' : 'GET', headers: {} }, null, new URL(path, 'http://localhost/api/'),
      { readBody: async () => body, sendJson: (r) => { result = r; } });
    assert.ok(result.ok);
    assert.doesNotMatch(JSON.stringify(result), /test-key-/);
    return result.config || result.semanticAux;
  }
  const snapshot = await request('small-model-hub');
  assert.ok(snapshot.openaiFallbacks[0].hasApiKey);
  await request('small-model-hub', { semanticAux: { openaiFallbacks: snapshot.openaiFallbacks.reverse() }, tasks: { sleepLlmEnabled: true } });
  assert.equal(saved.openaiFallbacks[1].apiKey, 'test-key-b');
  assert.ok(protectedKeys.has('test-key-b'));
  assert.ok((await request('semantic-aux')).openaiFallbacks[1].hasApiKey);
  await request('semantic-aux', { embeddingEnabled: true });
  assert.equal(saved.openaiFallbacks[1].apiKey, 'test-key-b');
  await request('small-model-hub', { semanticAux: { openaiFallbacks: [] } });
  assert.deepEqual(saved.openaiFallbacks, []);
});
