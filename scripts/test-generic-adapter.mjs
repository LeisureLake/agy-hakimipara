// 通用中立标准 Webhook / WebSocket 桥接通道（src/generic-adapter.js）单测与端到端集成测试。
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import {
  DEFAULT_GENERIC_CHANNEL_CONFIG,
  createGenericChannelAdapter,
  normalizeGenericChannelConfig,
  normalizeGenericMessagePayload,
} from '../src/generic-adapter.js';

test('normalizeGenericChannelConfig 规范化默认值、路径与限流边界', () => {
  const def = normalizeGenericChannelConfig({});
  assert.equal(def.enabled, false);
  assert.equal(def.wsPath, DEFAULT_GENERIC_CHANNEL_CONFIG.wsPath);
  assert.equal(def.maxRequestsPerMinute, 20);
  assert.equal(def.allowAllChannels, true);

  const custom = normalizeGenericChannelConfig({
    enabled: true,
    token: '  tok_abc_123  ',
    wsPath: 'custom/ws/',
    allowChannels: 'web:1, wx:2\ncommunity:3',
    allowAllChannels: false,
    maxRequestsPerMinute: 999,
    replyTimeoutMs: 500,
  });
  assert.equal(custom.enabled, true);
  assert.equal(custom.token, 'tok_abc_123');
  assert.equal(custom.wsPath, '/custom/ws');
  assert.deepEqual(custom.allowChannels, ['web:1', 'wx:2', 'community:3']);
  assert.equal(custom.allowAllChannels, false);
  assert.equal(custom.maxRequestsPerMinute, 120);
  assert.equal(custom.replyTimeoutMs, 10000);
});

test('normalizeGenericMessagePayload 校验字段与兼容 snake_case', () => {
  assert.throws(() => normalizeGenericMessagePayload(null), /JSON 对象/);
  assert.throws(() => normalizeGenericMessagePayload({ text: 'hi' }), /channelId/);
  assert.throws(() => normalizeGenericMessagePayload({ channelId: 'c1', text: '   ' }), /text 不能为空/);
  assert.throws(() => normalizeGenericMessagePayload({ channelId: 'c1', text: 'a'.repeat(4001) }), /4000/);

  const parsed = normalizeGenericMessagePayload({
    channel_id: 'community:post-42',
    thread_id: 'floor-7',
    sender_id: 'u_99',
    sender_name: '测试路人\n带换行',
    reply_to: 'msg_1',
    message: '你好呀',
    isGroup: false,
  });
  assert.equal(parsed.channelId, 'community:post-42');
  assert.equal(parsed.threadId, 'floor-7');
  assert.equal(parsed.senderName, '测试路人 带换行');
  assert.equal(parsed.text, '你好呀');
  assert.equal(parsed.isGroup, false);
  assert.equal(parsed.sessionKey, 'ext:community:post-42:floor-7');
});

test('HTTP Webhook 鉴权、白名单、限流与正常回复闭环', async () => {
  let currentCfg = normalizeGenericChannelConfig({
    enabled: false,
    token: 'secret-token-xyz-12345',
    allowAllChannels: false,
    allowChannels: ['room-1'],
    maxRequestsPerMinute: 2,
  });

  const adapter = createGenericChannelAdapter({
    getConfig: () => currentCfg,
    onMessage: async (payload) => ({
      replyText: `echo:${payload.senderName}:${payload.text}`,
      segments: [`echo:${payload.text}`],
      sessionKey: payload.sessionKey,
      durationMs: 5,
    }),
  });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    if (urlObj.pathname === '/api/generic/v1/message') {
      const readBodyFn = async () => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      };
      const sendJsonFn = (data, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
      };
      await adapter.handleHttpMessage(req, res, urlObj, readBodyFn, sendJsonFn);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/generic/v1/message`;

  try {
    // 1. 未启用 -> 503
    let r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-xyz-12345' },
      body: JSON.stringify({ channelId: 'room-1', text: 'hello' }),
    });
    assert.equal(r.status, 503);

    // 启用通道
    currentCfg = normalizeGenericChannelConfig({ ...currentCfg, enabled: true });

    // 2. 缺 Token / 错 Token -> 401
    r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ channelId: 'room-1', text: 'hello' }),
    });
    assert.equal(r.status, 401);

    // 3. 非白名单频道 -> 403
    r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-xyz-12345' },
      body: JSON.stringify({ channelId: 'room-999', text: 'hello' }),
    });
    assert.equal(r.status, 403);

    // 4. 正常请求（第 1、2 次通过，第 3 次触发限流 429）
    r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-xyz-12345' },
      body: JSON.stringify({ channelId: 'room-1', senderName: '小明', text: '早安' }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.ok, true);
    assert.equal(data.replyText, 'echo:小明:早安');
    assert.equal(data.channelId, 'room-1');

    r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-xyz-12345' },
      body: JSON.stringify({ channelId: 'room-1', text: '第二条' }),
    });
    assert.equal(r.status, 200);

    r = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-xyz-12345' },
      body: JSON.stringify({ channelId: 'room-1', text: '第三条被限流' }),
    });
    assert.equal(r.status, 429);
  } finally {
    adapter.closeAllClients();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('RFC 6455 WebSocket 握手鉴权、ping/pong 与 message->reply 双向通信', async () => {
  const cfg = normalizeGenericChannelConfig({
    enabled: true,
    token: 'ws-secret-999-abcdef012345',
    wsPath: '/generic/v1/ws',
    allowAllChannels: true,
    maxRequestsPerMinute: 20,
  });

  const adapter = createGenericChannelAdapter({
    getConfig: () => cfg,
    onMessage: async (payload) => ({
      replyText: `ws-ok:${payload.text}`,
      segments: [`ws-ok:${payload.text}`],
      sessionKey: payload.sessionKey,
      durationMs: 2,
    }),
  });

  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket, head) => {
    if (!adapter.handleUpgrade(req, socket, head)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 错误 Token 应被拒绝握手
    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const badWs = new WebSocket(`ws://127.0.0.1:${port}/generic/v1/ws?token=bad`);
        badWs.addEventListener('open', () => { badWs.close(); resolve(); });
        badWs.addEventListener('error', (err) => reject(err));
      }),
    );

    // 正确 Token 握手并测试 connected / ping-pong / message-reply
    const received = [];
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/generic/v1/ws?token=ws-secret-999-abcdef012345`);
      const timer = setTimeout(() => { ws.close(); reject(new Error('WS 测试超时')); }, 5000);
      ws.addEventListener('error', (e) => { clearTimeout(timer); reject(e); });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        received.push(msg);
        if (msg.type === 'connected') {
          ws.send(JSON.stringify({ type: 'ping' }));
        } else if (msg.type === 'pong') {
          ws.send(JSON.stringify({
            type: 'message',
            requestId: 'req-42',
            channelId: 'community:100',
            senderName: '测试员',
            text: '你好WS',
          }));
        } else if (msg.type === 'reply') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
    });

    assert.equal(received[0].type, 'connected');
    assert.equal(received[1].type, 'pong');
    assert.equal(received[2].type, 'reply');
    assert.equal(received[2].ok, true);
    assert.equal(received[2].requestId, 'req-42');
    assert.equal(received[2].replyText, 'ws-ok:你好WS');
    assert.equal(received[2].channelId, 'community:100');
  } finally {
    adapter.closeAllClients();
    await new Promise((resolve) => server.close(resolve));
  }
});
