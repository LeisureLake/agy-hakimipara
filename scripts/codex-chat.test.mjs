// All fixtures use disposable files, a simulated server and a loopback-only fake bridge.
// No ChatGPT / AGY account, user chats or live OneBot gateway are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgyApiClient, AGY_BACKEND_MODES, BRIDGE_BACKEND_MODES } from '../src/agy-client.js';
import { normalizeAgyUsage } from '../src/agy/prompt-budget-and-preview.js';
import { CodexStdio, codexConfig, selectCodexModel, safeCodexError } from '../src/codex-app-server.js';
import { CodexChatEngine, codexInput } from '../src/codex-chat.js';
import { connectChatTools, codexToolResult } from '../src/codex-chat-tools.js';
import { codexUsageDelta } from '../src/codex-chat-turn.js';
import { postAgyConfig, saveCodexSettings } from '../src/v5/agy-settings.js';
import { createSessionLifecycle } from '../src/bridge/v5-contacts-lifecycle.js';
import { createSlangRuntime } from '../src/bridge/slang-runtime.js';
import { encodeRgbaToPng } from '../src/wallpaper-engine.js';

const key = 'qq:group:12345678';
const model = 'gpt-test-default';
const otherModel = 'gpt-test-alt';
const workspaceDir = fileURLToPath(new URL('../cat-workspace/', import.meta.url));
const secret = randomUUID();
const opts = (overrides = {}) => ({
  model, effort: 'medium', sessionKey: key, sessionId: 'chat1', workspaceDir,
  boundToken: secret, profile: 'group_scoped', turnState: {}, timeoutMs: 3000,
  promptText: '【本次消息快照】\n{"readThroughSeq":1,"messages":[]}', ...overrides,
});
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-codex-'));
  fs.mkdirSync(path.join(dataDir, 'state'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 }));
  return dataDir;
}
async function waitUntil(fn) {
  for (let i = 0; i < 200; i++) { if (fn()) return; await sleep(10); }
  assert.fail('等待模拟回合超时');
}

class Server {
  constructor({ onClose }) {
    this.onClose = onClose;
    this.lanes = new Map();
    this.opened = [];
    this.released = [];
    this.started = [];
    this.interrupted = [];
  }
  async initialize() { return { userAgent: 'test/0.179.0' }; }
  async inspect() {
    return { models: [otherModel, model].map(id => ({ id, isDefault: id === model, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'], vision: true })) };
  }
  async openThread(body) {
    this.opened.push(body);
    return 'thread-' + this.opened.length;
  }
  release(id) { this.released.push(id); }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const l of [...this.lanes.values()]) l.fail(new Error('模拟断线'));
    this.onClose(this);
  }
  async call(method, params) {
    if (method === 'turn/interrupt') return this.interrupted.push(params);
    assert.equal(method, 'turn/start');
    const turnId = 'turn-' + (this.started.length + 1);
    const { threadId } = params;
    const lane = this.lanes.get(threadId);
    const emit = (method, body) => lane.event(method, { threadId, turnId, ...body });
    this.started.push({
      ...params, turnId, emit,
      tool: (tool, callId, args = {}, more) => lane.tool({ threadId, turnId, tool, callId, arguments: args, ...more }),
      usage: (inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, context) =>
        emit('thread/tokenUsage/updated', { tokenUsage: { total: {
          inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens,
        }, last: { inputTokens: context } } }),
      text: (text, phase = 'final_answer') => {
        const item = { id: 'msg', type: 'agentMessage', phase };
        emit('item/started', { item });
        for (const delta of [text.slice(0, 3), text.slice(3)]) emit('item/agentMessage/delta', { itemId: item.id, delta });
        emit('item/completed', { item: { ...item, text } });
      },
      end: (status = 'completed') => emit('turn/completed', { turn: { id: turnId, status } }),
    });
    return { turn: { id: turnId } };
  }
}
function fake(t, deps = {}) {
  const dataDir = fixture(t);
  const state = { dataDir, servers: [], calls: [], closed: [] };
  const engine = new CodexChatEngine({
    dataDir, makeServer: o => {
      const s = new Server(o);
      state.servers.push(s);
      state.server = s;
      return s;
    },
    makeTools: async ({ sessionKey }) => ({
      specs: ['qq_send_message', 'qq_mark_read', 'qq_memory_query', 'qq_set_wake_config'].map(name => ({ name })),
      eventName: name => 'mcp__onebot__' + name,
      async call(name, args) {
        state.calls.push({ name, args, sessionKey });
        await sleep(5);
        return { success: !args.fail, contentItems: [{ type: 'inputText', text: '模拟结果' }] };
      },
      close: () => state.closed.push(sessionKey),
    }), ...deps,
  });
  state.engine = engine;
  t.after(() => engine.close());
  return state;
}

test('Codex config, instructions, masking and usage stay independent of AGY', () => {
  assert.deepEqual(BRIDGE_BACKEND_MODES, [...AGY_BACKEND_MODES, 'codex-cli']);
  assert.deepEqual(codexConfig(), { model: '', effort: '', sessionModelOverrides: {} });
  const status = { models: [
    { id: otherModel, defaultEffort: 'low', efforts: ['low'] },
    { id: model, defaultEffort: 'medium', efforts: ['medium'], isDefault: true },
  ] };
  assert.deepEqual(selectCodexModel(status), { model, effort: 'medium' });
  assert.throws(() => selectCodexModel(status, { model: 'foo --config' }));
  assert.throws(() => selectCodexModel(status, { effort: 'high\nmore' }));
  const config = codexConfig({ sessionModelOverrides: { [key]: { model: otherModel, effort: 'medium' }, xyz: {} } });
  assert.deepEqual(config.sessionModelOverrides, { [key]: { model: otherModel, effort: 'medium' } });
  assert.doesNotMatch(safeCodexError('sk-abc123 email@test.com\nprivate'), /abc123|email|private/);
  const input = codexInput(opts({ promptText: secret + '\n' + opts().promptText }));
  assert(!JSON.stringify(input).includes(secret));
  assert.match(input[0].text, /本轮 seq="1"/);
  const usage = codexUsageDelta({ inputTokens: 310, cachedInputTokens: 200, outputTokens: 30, reasoningOutputTokens: 12 },
    { inputTokens: 100, cachedInputTokens: 55, outputTokens: 10, reasoningOutputTokens: 5 });
  assert.deepEqual(usage, { input_tokens: 210, cache_read_tokens: 145, output_tokens: 20, thinking_tokens: 7, total_tokens: 230 });
  const u = normalizeAgyUsage(usage, model);
  assert.equal(u.inputTokens + u.cacheReadTokens + u.outputTokens, 230);
  assert.equal(u.inputTokens, 65);
  const w = normalizeAgyUsage(codexUsageDelta({
    inputTokens: 1000, cachedInputTokens: 312, cacheWriteInputTokens: 615, outputTokens: 80, reasoningOutputTokens: 45,
  }), model);
  assert.equal(w.inputTokens, 73);
  assert.equal(w.inputTokens + w.cacheReadTokens + w.cacheWriteTokens + w.outputTokens, 1080);
  assert.equal(codexUsageDelta({ inputTokens: 1 }, { inputTokens: 1 }), undefined);
});

test('stdio confirms isolation before prompts, rejects native operations and masks account info', async t => {
  const writes = [];
  let child, spawnArgs, env;
  const server = new CodexStdio({
    cwd: fixture(t), binary: 'test-codex', spawnImpl: (bin, args, options) => {
      spawnArgs = args;
      env = options.env;
      child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stderr: new PassThrough(), stdout: new PassThrough(), exitCode: 0,
      });
      child.stdin.on('data', line => writes.push(JSON.parse(String(line))));
      return child;
    },
  });
  t.after(() => server.close());
  const respond = result => child.stdout.write(JSON.stringify({ id: writes.at(-1).id, result }) + '\n');
  assert(spawnArgs.includes('hooks') && spawnArgs.includes('shell_tool'));
  assert(!('OPENAI_API_KEY' in env) && !('NODE_OPTIONS' in env) && !('QQ_BRIDGE_AGENT_TOKEN' in env));
  const initializing = server.initialize();
  respond({ userAgent: 'test/0.179.0' });
  await initializing;
  assert.equal(writes[1].method, 'initialized');
  for (const account of [null, { type: 'apiKey' }]) {
    const r = server.inspect();
    respond({ account });
    await assert.rejects(r, /登录/);
  }
  const inspection = server.inspect();
  respond({ account: { type: 'chatgpt', email: 'fixture@example.com' } });
  await sleep(0);
  respond({ data: [{ model, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], inputModalities: ['image'] }] });
  const status = await inspection;
  assert(!JSON.stringify(status).includes('example.com'));
  assert.equal(status.models[0].vision, true);
  for (const res of [{}, { modelProvider: 'other', isolatedDynamicTools: true, sandbox: { type: 'readOnly' } }]) {
    const pending = server.openThread({ model, instructions: '模拟' });
    const { params } = writes.at(-1);
    assert(params.ephemeral && params.isolatedDynamicTools);
    assert.deepEqual(params.environments, []);
    assert.equal(params.sandbox, 'read-only');
    assert.equal(params.approvalPolicy, 'never');
    respond({ thread: { id: 'id' }, model, ...res });
    await assert.rejects(pending, /隔离|提供方/);
    assert.equal(writes.at(-1).method, 'thread/unsubscribe');
    respond({});
  }
  child.stdout.write(JSON.stringify({ id: 100, method: 'item/commandExecution/requestApproval', params: {} }) + '\n');
  assert.equal(writes.at(-1).error.code, -32601);
  assert(!writes.some(w => w.method === 'turn/start'));
  await assert.rejects(server.call('slow', {}, 10), /超时/);
  await assert.rejects(server.call('thread/start', {}, 10), /超时/);
  respond({ thread: { id: 'late-thread' } });
  assert.equal(writes.at(-1).method, 'thread/unsubscribe');
  assert.equal(writes.at(-1).params.threadId, 'late-thread');
  respond({});
  assert.equal(server.pending.size, 0);
});

test('first and resumed turns isolate commentary, stream one complete prefix and account by delta', async t => {
  const f = fake(t);
  const deltas = [], steps = [];
  const start = f.engine.run(opts({ onTextDelta: d => deltas.push(d), onAssistantStep: s => steps.push(s) }));
  await waitUntil(() => f.server?.started.length);
  const a = f.server.started[0];
  assert.match(f.server.opened.at(-1).instructions, /<cat-reply/);
  a.text('过程不能向外发送', 'commentary');
  a.usage(100, 0, 20, 7, 100);
  a.usage(1200, 100, 55, 27, 1100);
  const reply = '<cat-reply seq="1">你好</cat-reply>';
  a.text(reply);
  a.end();
  const first = await start;
  assert.equal(first.response, reply);
  assert.equal(deltas.join(''), reply);
  assert.equal(first.lastStepPromptTokens, 1100);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].usage.total_tokens, 1255);
  const id = 'ext-codex-' + a.threadId;
  assert(f.engine.has(id, opts({ dataDir: f.dataDir })));
  assert(!f.engine.has(id, opts({ dataDir: f.dataDir, profile: 'group_readonly' })));
  const follow = f.engine.run(opts({ conversationId: id, effort: 'high' }));
  await waitUntil(() => f.server.started.length === 2);
  const b = f.server.started[1];
  assert.equal(a.threadId, b.threadId);
  assert.equal(b.effort, 'high');
  b.usage(2550, 1200, 75, 28, 1350);
  b.text('<cat-silent seq="2"/>');
  b.end();
  const result = await follow;
  assert.equal(result.usage.total_tokens, 1370);
  assert.equal(result.usage.cache_read_tokens, 1100);
  assert.equal(result.usage.thinking_tokens, 1);
  assert.equal(result.response, '<cat-silent seq="2"/>');
  const lookup = f.engine.run(opts({ conversationId: id }));
  await waitUntil(() => f.server.started.length === 3);
  f.server.started[2].text('<lookup type="memory" query="梨"/>');
  f.server.started[2].end();
  assert.match((await lookup).response, /lookup/);
  const invalid = f.engine.run(opts({ conversationId: id }));
  await waitUntil(() => f.server.started.length === 4);
  f.server.started[3].text('我将调查你的电脑');
  f.server.started[3].end();
  await assert.rejects(invalid, /协议/);
  assert.equal(f.engine.has(id), false);
});

test('isolated dynamic calls reject wrong turns, unknown tools and duplicate concurrent sends', async t => {
  const f = fake(t);
  const log = [];
  const start = f.engine.run(opts({ onToolCall: e => log.push(e), onToolResult: e => log.push(e) }));
  await waitUntil(() => f.server?.started.length);
  const a = f.server.started[0];
  assert(!(await a.tool('shell', 's')).success);
  assert(!(await a.tool('qq_send_message', 'n', {}, { namespace: 'shell' })).success);
  assert(!(await a.tool('qq_send_message', 'w', {}, { turnId: 'other' })).success);
  assert((await a.tool('qq_set_wake_config', 'cfg')).success);
  assert(!(await a.tool('qq_send_message', 'bad', { fail: true })).success);
  const [one, duplicate, two] = await Promise.all([
    a.tool('qq_send_message', 'send', { messages: ['你好'] }),
    a.tool('qq_send_message', 'send', { messages: ['你好'] }),
    a.tool('qq_send_message', 'other', { messages: ['发送两次'] }),
  ]);
  assert(one.success && duplicate.success && !two.success);
  assert.equal(f.calls.filter(c => c.args.messages).length, 1);
  assert((await a.tool('qq_mark_read', 'read', { throughSeq: 1 })).success);
  assert.equal(log.length, 8);
  assert(log.some(e => e.name === 'mcp__onebot__qq_send_message' && e.isError === false));
  a.text('<cat-reply seq="1">不重复发</cat-reply>');
  a.end();
  assert.equal((await start).response, '');
});

test('concurrent groups, tool identity rotation and retired threads do not cross', async t => {
  const f = fake(t);
  const first = f.engine.run(opts());
  const other = f.engine.run(opts({ sessionId: 'chat2', sessionKey: 'qq:group:99999', boundToken: 't2' }));
  await waitUntil(() => f.server?.started.length === 2);
  const [a, b] = f.server.started;
  assert.notEqual(a.threadId, b.threadId);
  assert.equal(f.servers.length, 1);
  b.text('<cat-silent seq="1"/>');
  b.end();
  await other;
  assert(!f.engine.has('ext-codex-' + b.threadId, { ...opts(), dataDir: f.dataDir }));
  await assert.rejects(f.engine.run(opts({ conversationId: 'ext-codex-' + a.threadId })), /上一轮/);
  f.engine.retire();
  assert(!f.server.closed);
  a.text('<cat-reply seq="1">回合收尾</cat-reply>');
  a.end();
  assert.match((await first).response, /回合收尾/);
  assert(f.server.closed);
  assert.equal(f.engine.threads.size, 0);
  assert.equal(f.closed.length, 2);
  const aux = f.engine.run(opts({ auxiliary: true, promptText: '测试', sessionKey: 'semantic-aux' }));
  await waitUntil(() => f.servers.length === 2 && f.server.started.length);
  assert(f.engine.status.isolated);
  assert.deepEqual(f.server.opened.at(-1).dynamicTools, []);
  f.server.started[0].text('ok');
  f.server.started[0].end();
  assert.equal((await aux).response, 'ok');
  assert.equal(f.engine.threads.size, 0);
});

test('abort, timeout, late startup and broken process all clean up without replay', async t => {
  const f = fake(t);
  const turnState = {};
  const run = f.engine.run(opts({ turnState }));
  await waitUntil(() => f.server?.started.length);
  turnState.aborted = true;
  await turnState.cancelClientLs();
  assert.deepEqual(await run, {});
  assert.equal(f.server.interrupted.length, 1);
  assert.equal(f.server.lanes.size, 0);
  await assert.rejects(f.engine.run(opts({ timeoutMs: 40 })), /超时/);
  assert.equal(f.server.interrupted.length, 2);
  const lost = f.engine.run(opts());
  await waitUntil(() => f.server.started.length === 3);
  f.server.close();
  await assert.rejects(lost, /模拟断线/);
  assert.equal(f.engine.threads.size, 0);
  let resolve, cleaned = false;
  const slow = fake(t, { makeTools: () => new Promise(r => { resolve = r; }) });
  await assert.rejects(slow.engine.run(opts({ timeoutMs: 40 })), /超时/);
  resolve({ close() { cleaned = true; } });
  await sleep(1);
  assert(cleaned);
  assert.equal(slow.server.started.length, 0);
});

test('vision accepts only structured media from the bridge cache', t => {
  const dataDir = fixture(t);
  const stateDir = path.join(dataDir, 'state');
  const cache = path.join(stateDir, 'v2-media-cache');
  fs.mkdirSync(cache);
  const img = encodeRgbaToPng(Buffer.from([0, 0, 255, 255]), 1, 1);
  const filePath = path.join(cache, 'color.png');
  const outside = path.join(dataDir, 'photo.png');
  fs.writeFileSync(filePath, img);
  fs.writeFileSync(outside, img);
  const promptText = '【本次消息快照】\n' + JSON.stringify({ preCachedImages: [{ filePath }] });
  assert.equal(codexInput(opts({ promptText, stateDir })).length, 1);
  const images = [{ filePath, messageId: '123' }, { filePath: outside }];
  const parts = codexInput(opts({ stateDir, images }));
  assert.equal(parts.length, 3);
  assert.match(parts[1].text, /123/);
  assert.equal(parts[2].url, 'data:image/png;base64,' + img.toString('base64'));
  assert.equal(codexInput(opts({ stateDir, images }), false).length, 1);
  const media = [{ type: 'image', data: img.toString('base64') }, { type: 'image_url', image_url: 'https://example.com' }];
  assert.equal(codexInput(opts({ media, stateDir })).length, 2);
  const combined = codexInput(opts({ promptText, images, media, stateDir }));
  assert.equal(combined.length, 3);
  assert(!combined[0].text.includes('color.png'));
  const result = codexToolResult({ content: [{ type: 'image', mimeType: 'image/png', data: 'abcdef' }] });
  assert.deepEqual(result.contentItems, [{ type: 'inputImage', imageUrl: 'data:image/png;base64,abcdef' }]);
});

test('real MCP catalog and loopback: honor scope, refuse token spoofing, preserve memory arguments', async t => {
  const dataDir = fixture(t);
  const reqs = [];
  const server = createServer((req, res) => {
    reqs.push({ url: new URL(req.url, 'http://localhost'), token: req.headers['x-agent-token'] });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, formatted: '模拟查询', matches: [] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    consolePort: server.address().port, socialV2: { enabled: true, tools: { memory: true } },
  }));
  const signal = new AbortController().signal;
  const input = opts({ dataDir, signal });
  await assert.rejects(connectChatTools({ ...input, boundToken: '' }), /工具身份/);
  const tools = await connectChatTools(input);
  t.after(tools.close);
  const spec = tools.specs.find(s => s.name === 'qq_memory_query');
  assert(spec && !spec.inputSchema.properties.token);
  assert(!tools.specs.some(s => s.name.startsWith('desktop_') || s.name === 'shell'));
  assert.equal(tools.eventName('qq_send_message'), 'mcp__onebot__qq_send_message');
  assert(!JSON.stringify(tools.specs).includes(secret));
  const call = args => tools.call('qq_memory_query', args, { signal, timeout: 5000 });
  assert(!(await call({ token: 'other' })).success);
  assert(!(await call({ key: 'qq:group:99988877' })).success);
  assert.equal(reqs.length, 0);
  const result = await call({ category: 'memberImpression' });
  assert(result.success, JSON.stringify(result));
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].token, secret);
  assert.equal(reqs[0].url.pathname, '/api/socialV2/memory');
  assert.equal(reqs[0].url.searchParams.get('category'), 'memberImpression');
  assert.equal(reqs[0].url.searchParams.get('key'), key);
  assert(!JSON.stringify(result).includes(secret));
});

test('admin changes require a valid probe; rejected choices preserve the two saved configurations', async t => {
  const f = fake(t);
  const agy = { backendMode: 'agy-cli', model: 'gemini-test-medium', effort: 'medium',
    sessionModelOverrides: { [key]: { model: 'gemini-test-low', effort: 'low' } } };
  const api = new AgyApiClient({ ...agy, dataDir: f.dataDir, codexChat: f.engine, spawnImpl: () => assert.fail('unexpected AGY') });
  let persisted = { agy: structuredClone(agy) }, writes = 0, reply;
  const ctx = { cfg: { agy: structuredClone(agy) }, ROOT: f.dataDir, api,
    readConfigObject: () => structuredClone(persisted),
    atomicWriteJson(file, data) { persisted = structuredClone(data); writes++; },
  };
  const send = (body, status = 200) => { reply = { body, status }; };
  const save = (p, options, headers = {}) => saveCodexSettings(ctx, { headers }, send, p, options);
  await save({ model }, {}, { 'x-agent-call': '1' });
  assert.equal(reply.status, 403);
  assert.equal(f.servers.length, 0);
  await save({ model: 'bad' });
  assert.equal(reply.status, 400);
  assert.equal(api.backendMode, 'agy-cli');
  assert.equal(writes, 0);
  await save();
  assert.deepEqual(api.codexSelection(key), { model, effort: 'medium' });
  assert.equal(reply.status, 200);
  assert.equal(api.backendMode, 'codex-cli');
  await save({ model: otherModel, effort: 'high' }, { key });
  assert.deepEqual(api.codexSelection(key), { model: otherModel, effort: 'high' });
  assert.deepEqual(persisted.agy.sessionModelOverrides, agy.sessionModelOverrides);
  assert.equal(persisted.agy.model, agy.model);
  await save({ model, effort: 'bogus' });
  assert.equal(reply.status, 400);
  assert.equal(writes, 2);
  assert(f.engine.status.ready);
  await save({}, { key, inherit: true });
  assert.deepEqual(api.codexSelection(key), { model, effort: 'medium' });
  api.setBackendMode('agy-cli');
  assert.equal(api.backendMode, 'agy-cli');
  assert.equal(f.server.started.length, 0);
});

test('normal bridge queue uses per-chat Codex, drains a busy turn before switching back and never falls through to AGY', async t => {
  const f = fake(t);
  let accidental = 0;
  const api = new AgyApiClient({
    backendMode: 'agy-cli', defaultModel: 'gemini-test-medium', defaultEffort: 'medium',
    stateFile: path.join(f.dataDir, 'state', 'agy-sessions.json'), dataDir: f.dataDir, workspaceDir,
    resolveKey: () => key, resolveSessionToken: () => secret, resolveMcpProfile: () => 'group_scoped',
    codex: { sessionModelOverrides: { [key]: { model: otherModel, effort: 'high' } } },
    codexChat: f.engine, spawnImpl: () => { accidental++; throw Error('unexpected AGY'); },
    fetchImpl: () => { accidental++; throw Error('unexpected API'); },
  });
  const sid = 'test-group-12345678';
  const events = [];
  const stop = api.subscribeLive(e => events.push(e));
  t.after(async () => { stop(); api.closeAllWarmProcesses(); await api.flushStateAsync(); });
  await api.sessions.create({ sessionId: sid });
  api.events.follow(sid);
  api.setBackendMode('codex-cli');
  api._circuitUntil = Date.now() + 90000;
  api._quotaFallbackUntil = Date.now() + 90000;
  assert.equal(await api._selectTurnBackend(), 'codex-cli');
  const submit = () => api.sessions.prompt({ sessionId: sid, content: [{ type: 'text', text: opts().promptText }] });
  await submit();
  await waitUntil(() => f.server?.started.length === 1);
  const first = f.server.started[0];
  first.text('<cat-reply seq="1">第一轮</cat-reply>');
  first.end();
  await waitUntil(() => !api.getSessionContextStats(sid)?.running);
  const previous = api.getSessionContextStats(sid).conversationId;
  assert(f.engine.has(previous, api.codexBinding(sid)));
  assert.equal((await api.sessions.list()).result.value.items[0].model, otherModel);
  const view = (await api.callUnary('session/projections', { sessionId: sid })).result.value;
  assert.deepEqual(view.values.modelSelection.lastUsed, { provider: 'codex-cli', model: otherModel, reasoningEffort: 'high' });
  assert.equal((await api.compactSessionInPlace(sid)).ok, false);
  await submit();
  await waitUntil(() => f.server.started.length === 2);
  const a = f.server.started[1];
  assert.equal(a.threadId, first.threadId);
  assert.equal(a.model, otherModel);
  assert.equal(a.effort, 'high');
  api.setBackendMode('agy-cli');
  assert(!f.server.closed);
  a.usage(100, 30, 16, 4, 100);
  a.text('<cat-reply seq="1">继续完成</cat-reply>');
  a.end();
  await waitUntil(() => !api.getSessionContextStats(sid)?.running);
  assert(events.some(e => e.type === 'turn_end' && e.backend === 'codex-cli' && e.response.includes('继续完成')));
  assert.equal(events.filter(e => e.type === 'turn_end').length, 2);
  assert(!api.getSessionContextStats(sid).conversationId);
  assert.equal(api.getLiveStatus().defaultModel, 'gemini-test-medium');
  assert.equal((await api.sessions.list()).result.value.items[0].model, 'gemini-test-medium');
  api.setBackendMode('codex-cli');
  await submit();
  await waitUntil(() => f.servers.length === 2 && f.server.started.length === 1);
  f.server.started[0].end('failed');
  await waitUntil(() => events.some(e => e.type === 'turn_error'));
  assert.equal(accidental, 0);
});

test('engine picker verifies the account, handles stale probes and can switch both ways without a restart', async t => {
  const f = fake(t);
  t.mock.method(os, 'homedir', () => f.dataDir);
  const cfg = { backend: 'agy-cli', agy: { backendMode: 'agy-cli', model: 'gemini-demo-low', effort: 'low' } };
  const api = new AgyApiClient({ ...cfg.agy, dataDir: f.dataDir, codexChat: f.engine,
    spawnImpl: () => assert.fail('unexpected AGY'), fetchImpl: () => assert.fail('unexpected HTTP') });
  api.refreshClientLsStatus = async () => ({ connected: false });
  let file = structuredClone(cfg), writes = 0, reply;
  const ctx = { cfg, api, ROOT: f.dataDir, log() {}, modelSelectionEpoch: 0, safeResolveAgyBinary: () => '',
    readConfigObject: () => structuredClone(file), checkDsh: async () => {},
    atomicWriteJson(name, value) { file = structuredClone(value); writes++; },
  };
  const pick = backendMode => postAgyConfig({
    ...ctx, ctx, req: { headers: {} }, readBody: async () => ({ backendMode }),
    sendJson(body, status = 200) { reply = { body, status }; },
  });
  const factory = f.engine.makeServer;
  f.engine.makeServer = options => {
    const s = factory(options);
    s.inspect = async () => { throw new Error('Codex 尚未登录'); };
    return s;
  };
  await pick('codex-cli');
  assert.equal(reply.status, 400);
  assert.match(reply.body.error, /尚未登录/);
  assert.equal(api.backendMode, 'agy-cli');
  f.engine.makeServer = factory;
  const pending = pick('codex-cli');
  await waitUntil(() => f.servers.length === 2);
  await pending;
  assert.equal(reply.status, 200);
  assert.equal(writes, 1);
  assert.equal(file.agy.codex.model, model);
  assert.equal(file.agy.model, 'gemini-demo-low');
  assert.equal(await api._selectTurnBackend(), 'codex-cli');
  const saved = structuredClone(file);
  const inFlight = saveCodexSettings(ctx, { headers: {} }, () => {}, { model: otherModel });
  ctx.modelSelectionEpoch++;
  await inFlight;
  assert.deepEqual(file, saved);
  assert.equal(writes, 1);
  f.server.inspect = async () => { throw new Error('登录已失效'); };
  assert.equal((await api.fetchAvailableModels({ force: true })).probed, false);
  assert.equal(api.getLiveStatus().codex.ready, false);
  await pick('agy-cli');
  assert.equal(reply.status, 200);
  assert.equal(file.dsh.model, cfg.agy.model);
  assert.equal(file.dsh.reasoningEffort, 'low');
  assert.deepEqual(file.agy.codex, saved.agy.codex);
  assert.equal(api.backendMode, 'agy-cli');
  await pick('codex-cli');
  assert.equal(reply.status, 200);
  assert.equal(api.backendMode, 'codex-cli');
  assert.equal(api.codex.model, model);
  assert(!f.server.closed);
  assert(f.servers.every(s => s.started.length === 0));
});

test('a config-only Codex startup resolves the account default even when the UI probes first', async t => {
  const f = fake(t);
  const api = new AgyApiClient({ backendMode: 'codex-cli', dataDir: f.dataDir, codexChat: f.engine,
    spawnImpl: () => assert.fail('unexpected AGY') });
  await api.fetchAvailableModels();
  await api.ensureCodexReady();
  assert.deepEqual(api.codexSelection(key), { model, effort: 'medium' });
  assert.equal(f.server.opened.length, 1);
});

test('tool receipts distinguish video preview from a completed send with the same throughSeq', async t => {
  for (const sent of [false, true]) {
    const f = fake(t, { makeTools: async () => ({
      specs: [{ name: 'qq_extract_and_send_video' }], close() {},
      call: async () => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(
        sent ? { ok: true, sent: true, markedRead: true } : { ok: true, filePath: 'preview.mp4' },
      ) }] }),
    }) });
    const result = f.engine.run(opts());
    await waitUntil(() => f.server?.started.length);
    const a = f.server.started[0];
    await a.tool('qq_extract_and_send_video', 'video', { sendToChat: sent, throughSeq: 1 });
    const reply = '<cat-reply seq="1">预览好了</cat-reply>';
    a.text(reply);
    a.end();
    assert.equal((await result).response, sent ? '' : reply);
  }
});

test('wake configuration ends a turn only on a confirmed read, including locked presets', async t => {
  for (const count of ['markedCount', 'markedRead']) {
    const f = fake(t, { makeTools: async () => ({
      specs: [{ name: 'qq_set_wake_config' }], close() {},
      call: async (_, args) => codexToolResult({ content: [{ type: 'text', text: JSON.stringify({
        ok: true, [count]: args.throughSeq - 1,
      }) }] }),
    }) });
    for (const i of [0, 1]) {
      const result = f.engine.run(opts());
      await waitUntil(() => f.server?.started.length === i + 1);
      const a = f.server.started[i];
      await a.tool('qq_set_wake_config', 'wake', { throughSeq: i + 1 });
      const reply = '<cat-reply seq="1">还有话要说</cat-reply>';
      a.text(i ? '。' : reply);
      a.end();
      assert.equal((await result).response, i ? '' : reply);
    }
  }
});

function settingsFixture(t, codex = {}) {
  const f = fake(t);
  const cfg = { backend: 'agy-cli', agy: { backendMode: 'agy-cli', model: 'gemini-test-medium', codex } };
  const api = new AgyApiClient({ ...cfg.agy, defaultModel: cfg.agy.model, dataDir: f.dataDir, codexChat: f.engine,
    spawnImpl: () => assert.fail('unexpected AGY') });
  const writes = [];
  const ctx = { cfg, api, ROOT: f.dataDir, modelSelectionEpoch: 0,
    readConfigObject: () => structuredClone(cfg), atomicWriteJson(_, value) { writes.push(value); },
  };
  const pick = async confirmCodexRepair => {
    let reply;
    await postAgyConfig({ ...ctx, ctx, req: { headers: {} },
      readBody: async () => ({ backendMode: 'codex-cli', confirmCodexRepair }),
      sendJson(body, status = 200) { reply = { body, status }; },
    });
    return reply;
  };
  return { ctx, api, writes, pick };
}

test('expired or disconnected console probes do not switch the engine on late success', async t => {
  const { api, ctx, writes } = settingsFixture(t);
  const catalog = await api.probeCodex();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolve, reply;
  api.probeCodex = () => new Promise(r => { resolve = r; });
  const request = socket => saveCodexSettings(ctx, { headers: {}, socket }, body => { reply = body; });
  const pending = request({});
  t.mock.timers.tick(29000);
  resolve(catalog);
  await pending;
  assert.match(reply.error, /超时/);
  const disconnected = request({ destroyed: true });
  resolve(catalog);
  await disconnected;
  assert.equal(reply.ok, false);
  assert.equal(api.backendMode, 'agy-cli');
  assert.equal(writes.length, 0);
});

test('unavailable Codex choices can be repaired with explicit confirmation, preserving valid overrides', async t => {
  const good = { model: otherModel, effort: 'high' };
  const stale = { model: 'retired', effort: 'high' };
  const { api, writes, pick } = settingsFixture(t, {
    ...stale, sessionModelOverrides: { [key]: good, 'group:1': stale, 'qq:private:2': { model, effort: 'retired' } },
  });
  const proposal = await pick();
  assert.equal(proposal.status, 409);
  const { id, changes } = proposal.body.codexRepair;
  assert.equal(changes.length, 3);
  assert.equal((await pick('unrelated')).status, 409);
  assert.equal(writes.length, 0);
  assert.equal(api.backendMode, 'agy-cli');
  assert.equal(api.codex.model, 'retired');
  assert.equal((await pick(id)).status, 200);
  assert.equal(writes.length, 1);
  assert.equal(api.backendMode, 'codex-cli');
  assert.equal(api.codex.model, model);
  assert.deepEqual(api.codex.sessionModelOverrides, { [key]: good, 'qq:private:2': { model, effort: 'medium' } });
  assert.equal(writes[0].agy.model, 'gemini-test-medium');
});

test('WeChat save and clear never migrate the bare QQ override for the same id', async t => {
  const qq = { model, effort: 'high' };
  const { ctx, api, pick } = settingsFixture(t, { model, effort: 'medium', sessionModelOverrides: { 'group:1': qq } });
  await pick();
  const save = inherit => saveCodexSettings(ctx, { headers: {} }, body => assert(body.ok),
    { model }, { key: 'wechat:group:1', bareKey: 'group:1', inherit });
  await save(false);
  assert.deepEqual(api.codexSelection('wechat:group:1'), { model, effort: 'medium' });
  await save(true);
  assert.deepEqual(api.codex.sessionModelOverrides, { 'group:1': qq });
  assert.deepEqual(api.codexSelection('qq:group:1'), qq);
});

test('runtime model selections apply to the target session only, with AGY settings unchanged', async t => {
  const { api, pick } = settingsFixture(t);
  await pick();
  const choose = (model, reasoningEffort) => api.sessions.selectModel({
    sessionId: 'learner', provider: 'codex-cli', model, reasoningEffort,
  });
  const selected = await choose(otherModel, 'high');
  assert.equal(selected.result.ok, true);
  assert.equal(api.codexBinding('learner').model, otherModel);
  assert.equal(api.codexBinding('learner').effort, 'high');
  assert.equal(api.codexBinding('unrelated').model, model);
  assert.equal((await choose('missing', 'high')).result.ok, false);
  assert.equal((await choose(model, 'bogus')).result.ok, false);
  assert.equal(api.codexBinding('learner').model, otherModel);
  api.setBackendMode('agy-cli');
  assert.equal((await choose(model, 'high')).result.ok, false);
  assert.equal((await api.sessions.list()).result.value.items[0].model, 'gemini-test-medium');
});

function sessionFixture(ctx, wait = async () => {}) {
  const input = { getApi: () => ctx.api, getCfg: () => ctx.cfg, sleep: wait, log() {},
    getModelSelectionEpoch: () => ctx.modelSelectionEpoch, reverse: new Map(), modelAppliedSessions: new Map(),
  };
  return { ...input, ...createSessionLifecycle(input) };
}

test('a reused slang learner keeps its own model after saving an unrelated chat', async t => {
  const { ctx, api, pick } = settingsFixture(t);
  await pick();
  ctx.cfg.slang = { learnerModel: otherModel };
  const saved = { sessionId: 'learner', preset: 'test', scope: 'global', learnerModel: otherModel };
  let id;
  const sessions = sessionFixture(ctx);
  const runtime = createSlangRuntime({
    ...sessions, STATE_DIR: ctx.ROOT, SLANG_SESSION_FILE: path.join(ctx.ROOT, 'learner.json'),
    getIsAgyBackend: () => true,
    resolvePresetName: () => saved.preset, readJsonSafe: () => saved,
    getSlangLearnerSessionId: () => id, setSlangLearnerSessionId: v => { id = v; },
    learnerSessions: new Set(), learnerCollectors: new Map(), learnerWaiters: new Map(),
  });
  assert.equal(await runtime.ensureSlangLearnerSession(), saved.sessionId);
  assert.equal(api.codexBinding(id).model, otherModel);
  await saveCodexSettings(ctx, { headers: {} }, body => assert(body.ok), { model, effort: 'low' }, { key });
  assert.equal(await runtime.ensureSlangLearnerSession(), saved.sessionId);
  assert.equal(api.codexBinding(id).model, otherModel);
  assert.equal(api.codexSelection(key).effort, 'low');
});

test('a concurrent save supersedes selection while probing or waiting for retry', async t => {
  for (const phase of ['probe', 'backoff']) {
    const { ctx, api, pick } = settingsFixture(t);
    await pick();
    const pause = Promise.withResolvers();
    const original = api.probeCodex.bind(api);
    let calls = 0;
    api.probeCodex = async (settings, options) => {
      if (options?.force === false && ++calls === 1) {
        if (phase === 'backoff') throw new Error('temporary probe error');
        await pause.promise;
      }
      return original(settings, options);
    };
    let waiting = false;
    const { ensureChatModel } = sessionFixture(ctx, () => { waiting = true; return pause.promise; });
    const pending = ensureChatModel('chat', key);
    await waitUntil(() => phase === 'backoff' ? waiting : calls === 1);
    await saveCodexSettings(ctx, { headers: {} }, body => assert(body.ok), { model: otherModel });
    pause.resolve();
    await pending;
    assert.equal(api.codexBinding('chat').model, otherModel);
    assert.equal(calls, 1);
    assert.equal(await ensureChatModel('chat', key), 'applied');
    assert.equal(api.codexBinding('chat').model, otherModel);
  }
});

test('an AGY job queued before a switch retains the structured images needed at Codex dispatch', async t => {
  const { api } = settingsFixture(t);
  const sessionId = 'queued';
  const pause = t.mock.method(api, '_drainSessionQueue', () => {});
  const image = { type: 'image', data: 'fixture' };
  const cached = [{ filePath: 'fixture.png' }];
  await api.sessions.prompt({ sessionId, content: [{ type: 'text', text: '看看' }, image], codexImages: cached });
  assert.equal(pause.mock.callCount(), 1);
  api.setBackendMode('codex-cli');
  const job = api._sessions.get(sessionId).queue[0];
  assert.deepEqual(job.codexImages, cached);
  assert.deepEqual(job.codexMedia, [image]);
});
