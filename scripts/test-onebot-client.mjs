import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  OneBotClient,
  ONEBOT_PRESETS,
  normalizeOneBotConfig,
  probeOneBotConnection,
  inspectLocalOneBotConfigFile,
  discoverLocalOneBotConfig,
  parseCqCodeToSegments,
  text,
  at,
  reply,
  image,
  sticker,
} from '../src/onebot-client.js';
import { buildMcpConsoleHtml, createConsoleMcpServer, CONSOLE_APP_URI } from '../src/mcp-console-app.js';
import { checkPluginUpdate, getLocalVersionInfo, INSTALL_META_FILE, performOnlineUpdate, resolveRepoSlug } from '../src/self-updater.js';
import { createSidecarRequestHandler, isAllowedSidecarHost, isAllowedSidecarOrigin } from '../sidecars/cat_studio/main.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Minimal RFC 6455 frame helpers for mock OneBot peer
function encodeFrame(payloadStr, masked = false) {
  const payload = Buffer.from(payloadStr, 'utf8');
  const len = payload.length;
  const maskBit = masked ? 0x80 : 0;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, maskBit | len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  }
  if (!masked) return Buffer.concat([header, payload]);
  const maskKey = crypto.randomBytes(4);
  const maskedPayload = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) maskedPayload[i] = payload[i] ^ maskKey[i & 3];
  return Buffer.concat([header, maskKey, maskedPayload]);
}

function attachFrameReader(socket, isServer, onText) {
  let buf = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskBytes = masked ? 4 : 0;
      if (buf.length < offset + maskBytes + len) return;
      let payload = buf.subarray(offset + maskBytes, offset + maskBytes + len);
      if (masked) {
        const key = buf.subarray(offset, offset + 4);
        const out = Buffer.alloc(len);
        for (let i = 0; i < len; i += 1) out[i] = payload[i] ^ key[i & 3];
        payload = out;
      }
      buf = buf.subarray(offset + maskBytes + len);
      if (opcode === 0x8) {
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        // Pong
        const pong = Buffer.from([0x8a, isServer ? 0 : 0x80, ...(isServer ? [] : [0, 0, 0, 0])]);
        socket.write(pong);
        continue;
      }
      if (opcode === 0x1) {
        onText(payload.toString('utf8'));
      }
    }
  });
}

function handleMockAction(reqObj) {
  const { action, params, echo } = reqObj;
  if (action === 'get_login_info') {
    return { status: 'ok', retcode: 0, data: { user_id: 20001, nickname: '测试小猫' }, echo };
  }
  if (action === 'get_version_info') {
    return { status: 'ok', retcode: 0, data: { app_name: 'MockNapCat', app_version: '4.0.0', protocol_version: 'v11' }, echo };
  }
  if (action === 'get_status') {
    return { status: 'ok', retcode: 0, data: { online: true, good: true }, echo };
  }
  if (action === 'get_group_list') {
    return {
      status: 'ok',
      retcode: 0,
      data: [
        { group_id: 30001, group_name: '反重力吸猫群', member_count: 42 },
        { group_id: 30002, group_name: '开发交流群', member_count: 18 },
      ],
      echo,
    };
  }
  if (action === 'get_friend_list') {
    return {
      status: 'ok',
      retcode: 0,
      data: [{ user_id: 40001, nickname: '铲屎官', remark: '主人' }],
      echo,
    };
  }
  if (action === 'send_group_msg' || action === 'send_private_msg' || action === 'send_msg') {
    return { status: 'ok', retcode: 0, data: { message_id: 9001, sent: params }, echo };
  }
  return { status: 'ok', retcode: 0, data: { action, params }, echo };
}

function createMockForwardServer({ expectedToken = '' } = {}) {
  const clients = new Set();
  const server = http.createServer(async (req, res) => {
    if (expectedToken) {
      const auth = String(req.headers.authorization || '');
      if (auth !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'failed', retcode: 1403, message: 'unauthorized' }));
        return;
      }
    }
    let raw = '';
    for await (const c of req) raw += c;
    const params = raw ? JSON.parse(raw) : {};
    const action = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/+/, '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(handleMockAction({ action, params })));
  });

  server.on('upgrade', (req, socket) => {
    if (expectedToken) {
      const auth = String(req.headers.authorization || '');
      const qTok = new URL(req.url, 'http://127.0.0.1').searchParams.get('access_token') || '';
      if (auth !== `Bearer ${expectedToken}` && qTok !== expectedToken) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    attachFrameReader(socket, true, (msg) => {
      const reqObj = JSON.parse(msg);
      const replyObj = handleMockAction(reqObj);
      socket.write(encodeFrame(JSON.stringify(replyObj), false));
    });
  });

  return {
    server,
    broadcastEvent(ev) {
      const frame = encodeFrame(JSON.stringify(ev), false);
      for (const s of clients) s.write(frame);
    },
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return server.address().port;
    },
    async close() {
      for (const s of clients) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function dialReverseMockBot({ port, wsPath = '/onebot/v11/ws', token = '', selfId = '20001' }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const headers = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key,
      'X-Self-ID': selfId,
      'X-Client-Role': 'Universal',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const req = http.request({ host: '127.0.0.1', port, path: wsPath, headers });
    req.on('response', (res) => {
      reject(new Error(`Unexpected HTTP ${res.statusCode}`));
    });
    req.on('upgrade', (_res, socket, head) => {
      if (head?.length) socket.unshift(head);
      attachFrameReader(socket, false, (msg) => {
        const reqObj = JSON.parse(msg);
        const replyObj = handleMockAction(reqObj);
        socket.write(encodeFrame(JSON.stringify(replyObj), true));
      });
      resolve({
        socket,
        sendEvent(ev) {
          socket.write(encodeFrame(JSON.stringify(ev), true));
        },
        close() {
          socket.destroy();
        },
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running OneBot v11 protocol & bridge E2E tests...');

await test('segment builders, OpenQQ & SnowLuma presets, and local config file importer', async () => {
  const presetIds = ONEBOT_PRESETS.map((p) => p.id);
  assert.ok(presetIds.includes('openqq-reverse'), 'missing openqq-reverse preset');
  assert.ok(presetIds.includes('openqq-forward'), 'missing openqq-forward preset');
  assert.ok(presetIds.includes('snowluma-forward'), 'missing snowluma-forward preset');
  assert.deepEqual(text('喵'), [{ type: 'text', data: { text: '喵' } }]);
  assert.deepEqual(at(10001), [{ type: 'at', data: { qq: '10001' } }]);
  assert.deepEqual(reply(88), [{ type: 'reply', data: { id: '88' } }]);
  const normalImgSeg = image('https://example.com/a.png');
  assert.equal(normalImgSeg[0].type, 'image');
  assert.equal(normalImgSeg[0].data.sub_type, undefined);
  assert.deepEqual(sticker('base64://abc'), [{
    type: 'image',
    data: { file: 'base64://abc', sub_type: 1, subType: 1, summary: '[动画表情]' },
  }]);

  const norm = normalizeOneBotConfig({ mode: 'ws-reverse', reversePath: 'onebot/v11/ws/' });
  assert.equal(norm.mode, 'ws-reverse');
  assert.equal(norm.reversePath, '/onebot/v11/ws');

  // Verify OpenQQ config/openqq.json & SnowLuma config/onebot_*.json read-only importer
  const tmpCfgRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onebot-import-test-'));
  try {
    const oqqDir = path.join(tmpCfgRoot, 'mock-openqq');
    fs.mkdirSync(path.join(oqqDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(oqqDir, 'config', 'openqq.json'),
      JSON.stringify({
        version: 1,
        qqRoot: 'C:\\Program Files\\Tencent\\QQNT',
        webPort: 17860,
        accessToken: 'openqq-test-token-123456',
        ws: { enabled: true, host: '127.0.0.1', port: 3001 },
        reverseWs: [],
        http: { enabled: true, host: '127.0.0.1', port: 5700 },
        httpPost: [],
      }),
      'utf8'
    );
    const oqqDetected = inspectLocalOneBotConfigFile(oqqDir);
    assert.equal(oqqDetected.ok, true);
    assert.equal(oqqDetected.framework, 'OpenQQ');
    assert.equal(oqqDetected.mode, 'hybrid');
    assert.equal(oqqDetected.wsUrl, 'ws://127.0.0.1:3001');
    assert.equal(oqqDetected.httpUrl, 'http://127.0.0.1:5700');
    assert.equal(oqqDetected.accessToken, 'openqq-test-token-123456');

    const slDir = path.join(tmpCfgRoot, 'mock-sl');
    fs.mkdirSync(path.join(slDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(slDir, 'config', 'onebot_10001.json'),
      JSON.stringify({ ws_port: 3001, http_port: 3000, access_token: 'sl-test-token-987' }),
      'utf8'
    );
    const slDetected = inspectLocalOneBotConfigFile(slDir);
    assert.equal(slDetected.ok, true);
    assert.equal(slDetected.preset, 'snowluma-forward');
    assert.equal(slDetected.mode, 'hybrid');
    assert.equal(slDetected.httpUrl, 'http://127.0.0.1:3000');
    assert.equal(slDetected.accessToken, 'sl-test-token-987');

    // SnowLuma v2 / NapCat v4 `networks.{wsServers, httpServers}` with distinct WS & HTTP tokens
    const slV2Dir = path.join(tmpCfgRoot, 'SnowLuma-v2.4.0-mock');
    fs.mkdirSync(path.join(slV2Dir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(slV2Dir, 'config', 'onebot_20002.json'),
      JSON.stringify({
        mode: 'snapshot',
        networks: {
          httpServers: [{ name: 'http-default', host: '127.0.0.1', port: 3000, path: '/', accessToken: 'sl-http-distinct-tok-aaa' }],
          wsServers: [{ name: 'ws-default', host: '127.0.0.1', port: 3001, path: '/', accessToken: 'sl-ws-distinct-tok-bbb' }],
        },
      }),
      'utf8'
    );
    const slV2Detected = inspectLocalOneBotConfigFile(slV2Dir);
    assert.equal(slV2Detected.ok, true);
    assert.equal(slV2Detected.framework, 'SnowLuma');
    assert.equal(slV2Detected.preset, 'snowluma-forward');
    assert.equal(slV2Detected.mode, 'hybrid');
    assert.equal(slV2Detected.wsUrl, 'ws://127.0.0.1:3001');
    assert.equal(slV2Detected.httpUrl, 'http://127.0.0.1:3000');
    assert.equal(slV2Detected.accessToken, 'sl-ws-distinct-tok-bbb');
    assert.equal(slV2Detected.httpAccessToken, 'sl-http-distinct-tok-aaa');

    // NapCatQQ v4 `network.{websocketServers, websocketClients, httpServers}` (`onebot11_<QQ>.json`)
    const napcatDir = path.join(tmpCfgRoot, 'NapCat.Shell-mock');
    fs.mkdirSync(path.join(napcatDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(napcatDir, 'config', 'onebot11_30003.json'),
      JSON.stringify({
        network: {
          httpServers: [{ name: 'http-srv', enable: true, host: '0.0.0.0', port: 3000, token: 'nc-http-tok' }],
          websocketServers: [{ name: 'ws-srv', enable: true, host: '', port: 3001, token: 'nc-ws-tok' }],
          websocketClients: [{ name: 'ws-cli', enable: true, url: 'ws://127.0.0.1:3120/qqbot', token: 'nc-rev-tok' }],
        },
      }),
      'utf8'
    );
    const ncFwd = inspectLocalOneBotConfigFile(napcatDir, { preferredPreset: 'napcat-forward' });
    assert.equal(ncFwd.framework, 'NapCatQQ');
    assert.equal(ncFwd.preset, 'napcat-forward');
    assert.equal(ncFwd.mode, 'hybrid');
    assert.equal(ncFwd.accessToken, 'nc-ws-tok');
    assert.equal(ncFwd.httpAccessToken, 'nc-http-tok');

    const ncRev = inspectLocalOneBotConfigFile(napcatDir, { preferredPreset: 'napcat-reverse' });
    assert.equal(ncRev.framework, 'NapCatQQ');
    assert.equal(ncRev.preset, 'napcat-reverse');
    assert.equal(ncRev.mode, 'ws-reverse');
    assert.equal(ncRev.reversePath, '/qqbot');
    assert.equal(ncRev.accessToken, 'nc-rev-tok');

    // Empty NapCat `onebot11_<QQ>.json` (no network endpoints configured yet) must not misclassify as SnowLuma
    const emptyNapcatDir = path.join(tmpCfgRoot, 'NapCat-empty-mock');
    fs.mkdirSync(path.join(emptyNapcatDir, 'napcat', 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(emptyNapcatDir, 'napcat', 'config', 'onebot11_469508057.json'),
      JSON.stringify({ network: { httpServers: [], websocketServers: [], websocketClients: [] } }),
      'utf8'
    );
    const ncEmpty = await discoverLocalOneBotConfig(emptyNapcatDir, { preferredPreset: 'napcat-reverse' });
    assert.equal(ncEmpty.ok, false);
    assert.equal(ncEmpty.framework, 'NapCatQQ');
    assert.match(ncEmpty.error, /尚未启用任何 OneBot 网络服务/);

    // LLOneBot / LuckyLilliaBot `ob11` (`config_<QQ>.json`)
    const llDir = path.join(tmpCfgRoot, 'LLOneBot-mock');
    fs.mkdirSync(path.join(llDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(llDir, 'data', 'config_40004.json'),
      JSON.stringify({
        ob11: {
          enableWs: true,
          wsPort: 3011,
          enableHttp: true,
          httpPort: 3010,
          enableWsReverse: true,
          reverseWs: { enable: true, urls: ['ws://127.0.0.1:3120/onebot/ws'] },
          token: 'll-token-xyz',
        },
      }),
      'utf8'
    );
    const llFwd = inspectLocalOneBotConfigFile(llDir, { preferredPreset: 'llonebot-forward' });
    assert.equal(llFwd.framework, 'LLOneBot');
    assert.equal(llFwd.preset, 'llonebot-forward');
    assert.equal(llFwd.mode, 'hybrid');
    assert.equal(llFwd.wsUrl, 'ws://127.0.0.1:3011');
    assert.equal(llFwd.httpUrl, 'http://127.0.0.1:3010');
    assert.equal(llFwd.accessToken, 'll-token-xyz');

    const llRev = inspectLocalOneBotConfigFile(llDir, { preferredPreset: 'llonebot-reverse' });
    assert.equal(llRev.mode, 'ws-reverse');
    assert.equal(llRev.reversePath, '/onebot/ws');

    // Lagrange.OneBot `appsettings.json` with ForwardWebSocket + Http + ReverseWebSocket
    const lagDir = path.join(tmpCfgRoot, 'Lagrange-mock');
    fs.mkdirSync(lagDir, { recursive: true });
    fs.writeFileSync(
      path.join(lagDir, 'appsettings.json'),
      JSON.stringify({
        Implementations: [
          { Type: 'ForwardWebSocket', Host: '127.0.0.1', Port: 8081, Suffix: '/onebot/v11/ws', AccessToken: 'lag-ws-tok' },
          { Type: 'Http', Host: '127.0.0.1', Port: 8080, Suffix: '/', AccessToken: 'lag-http-tok' },
          { Type: 'ReverseWebSocket', Host: '127.0.0.1', Port: 3120, Suffix: '/lagrange/ws', AccessToken: 'lag-rev-tok' },
        ],
      }),
      'utf8'
    );
    const lagFwd = inspectLocalOneBotConfigFile(lagDir, { preferredPreset: 'lagrange-forward' });
    assert.equal(lagFwd.framework, 'Lagrange.OneBot');
    assert.equal(lagFwd.mode, 'hybrid');
    assert.equal(lagFwd.wsUrl, 'ws://127.0.0.1:8081/onebot/v11/ws');
    assert.equal(lagFwd.httpUrl, 'http://127.0.0.1:8080');
    assert.equal(lagFwd.accessToken, 'lag-ws-tok');
    assert.equal(lagFwd.httpAccessToken, 'lag-http-tok');

    const lagRev = inspectLocalOneBotConfigFile(lagDir, { preferredPreset: 'lagrange-reverse' });
    assert.equal(lagRev.mode, 'ws-reverse');
    assert.equal(lagRev.reversePath, '/lagrange/ws');
    assert.equal(lagRev.accessToken, 'lag-rev-tok');

    // CQ-code string (`messagePostFormat: "string"`) parser verification
    const cqSegs = parseCqCodeToSegments('你好&#91;猫猫&#93;[CQ:at,qq=10001][CQ:image,file=a&#44;b.jpg,url=https://example.com/1.jpg?a=1&amp;b=2]尾巴');
    assert.deepEqual(cqSegs, [
      { type: 'text', data: { text: '你好[猫猫]' } },
      { type: 'at', data: { qq: '10001' } },
      { type: 'image', data: { file: 'a,b.jpg', url: 'https://example.com/1.jpg?a=1&b=2' } },
      { type: 'text', data: { text: '尾巴' } },
    ]);
  } finally {
    fs.rmSync(tmpCfgRoot, { recursive: true, force: true });
  }
});

await test('Forward WebSocket + Bearer Token + Event middleware + probeOneBotConnection', async () => {
  const mock = createMockForwardServer({ expectedToken: 'tok-forward-99' });
  const port = await mock.listen();
  const bot = new OneBotClient({
    mode: 'ws',
    wsUrl: `ws://127.0.0.1:${port}`,
    accessToken: 'tok-forward-99',
    reconnect: false,
  });

  try {
    // Wrong token probe must fail cleanly
    const badProbe = await probeOneBotConnection({
      mode: 'ws',
      wsUrl: `ws://127.0.0.1:${port}`,
      accessToken: 'wrong-token',
    });
    assert.equal(badProbe.ok, false);

    // Correct token probe must succeed and return login + version
    const okProbe = await probeOneBotConnection({
      mode: 'hybrid',
      wsUrl: `ws://127.0.0.1:${port}`,
      httpUrl: `http://127.0.0.1:${port}`,
      accessToken: 'tok-forward-99',
    });
    assert.equal(okProbe.ok, true);
    assert.equal(okProbe.self.nickname, '测试小猫');
    assert.equal(okProbe.httpReachable, true);

    await bot.connect();
    assert.equal(bot.isConnected, true);

    const login = await bot.getLoginInfo();
    assert.equal(login.user_id, 20001);

    let gotGroupMsg = null;
    bot.onGroupMessage((ev) => { gotGroupMsg = ev; });
    mock.broadcastEvent({
      post_type: 'message',
      message_type: 'group',
      group_id: 30001,
      user_id: 40001,
      raw_message: '你好猫猫',
      message: [{ type: 'text', data: { text: '你好猫猫' } }],
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(gotGroupMsg?.raw_message, '你好猫猫');

    // CQ-code string event (`messagePostFormat: "string"`) must auto-normalize to segment array
    mock.broadcastEvent({
      post_type: 'message',
      message_type: 'group',
      group_id: 30001,
      user_id: 40001,
      self_id: 20001,
      message: '[CQ:at,qq=20001] 出来玩喵',
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(Array.isArray(gotGroupMsg?.message), true);
    assert.equal(gotGroupMsg.message[0].type, 'at');
    assert.equal(gotGroupMsg.message[0].data.qq, '20001');
    assert.equal(gotGroupMsg.raw_message, '[CQ:at,qq=20001] 出来玩喵');

    const sent = await bot.sendGroupMessage(30001, [text('喵呜！')]);
    assert.equal(sent.message_id, 9001);

    const reacted = await bot.setMsgEmojiLike('9001', 76, true);
    assert.equal(reacted.action, 'set_msg_emoji_like');
    assert.equal(reacted.params.message_id, 9001);
    assert.equal(reacted.params.emoji_id, '76');
    assert.equal(reacted.params.set, true);

    const deleted = await bot.deleteMsg('9001');
    assert.equal(deleted.action, 'delete_msg');
    assert.equal(deleted.params.message_id, 9001);
  } finally {
    bot.close();
    await mock.close();
  }
});

await test('Reverse WebSocket upgrade + 401 token rejection + HTTP fallback + live reconfigure', async () => {
  const mockHttp = createMockForwardServer({ expectedToken: 'tok-hybrid-77' });
  const httpPort = await mockHttp.listen();

  const bot = new OneBotClient({
    mode: 'ws-reverse',
    reversePath: '/onebot/v11/ws',
    accessToken: 'rev-secret-123',
    reconnect: false,
  });
  bot.on('error', () => {});

  const hostServer = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  hostServer.on('upgrade', (req, socket, head) => {
    if (!bot.handleUpgrade(req, socket, head)) socket.destroy();
  });
  await new Promise((r) => hostServer.listen(0, '127.0.0.1', r));
  const revPort = hostServer.address().port;

  let peer = null;
  try {
    // Unauthorized reverse WS client must get HTTP 401
    await assert.rejects(
      () => dialReverseMockBot({ port: revPort, token: 'bad-token' }),
      /401/
    );
    assert.equal(bot.isConnected, false);

    // Authorized reverse WS client connects and serves actions + events
    peer = await dialReverseMockBot({ port: revPort, token: 'rev-secret-123' });
    assert.equal(bot.isConnected, true);

    const groups = await bot.call('get_group_list', {});
    assert.equal(groups.length, 2);
    assert.equal(groups[0].group_name, '反重力吸猫群');

    let receivedNotice = null;
    bot.onNotice('notify', (ev) => { receivedNotice = ev; });
    peer.sendEvent({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', target_id: 20001 });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(receivedNotice?.sub_type, 'poke');

    // Verify reconfigure aborts pending requests on old connection & clears stuck _connectPromise immediately
    bot._connectPromise = new Promise(() => {});
    let pendingRejected = false;
    const staleReq = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 10_000);
      bot._pending.set('__stale_reconfigure_echo__', { resolve, reject, timer });
    }).catch((err) => {
      pendingRejected = /已中止|reconfigure|切换/i.test(String(err?.message || ''));
    });

    // Hot reconfigure from ws-reverse -> hybrid (with WS offline, verifying HTTP fallback!)
    await bot.reconfigure({
      mode: 'hybrid',
      wsUrl: 'ws://127.0.0.1:1',
      httpUrl: `http://127.0.0.1:${httpPort}`,
      accessToken: 'tok-hybrid-77',
    });
    await staleReq;
    assert.equal(pendingRejected, true, 'reconfigure must immediately reject stale pending requests');
    const viaHttp = await bot.getLoginInfo();
    assert.equal(viaHttp.nickname, '测试小猫');
  } finally {
    peer?.close();
    bot.close();
    await new Promise((r) => hostServer.close(r));
    await mockHttp.close();
  }
});

await test('Bridge E2E boot: isolated QQ_CAT_DATA_DIR + Reverse WS + Console Onboarding APIs + Sidecar UI', async () => {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cat-bridge-e2e-'));
  const bridgePort = await getFreePort();
  const sidecarPort = await getFreePort();
  const consoleToken = 'test-console-token-abcdef1234567890';

  fs.writeFileSync(
    path.join(tmpDataDir, 'config.json'),
    JSON.stringify({
      consolePort: bridgePort,
      consoleToken,
      ownerQQ: '',
      allow: { groups: [], private: [], allowAllWhenEmpty: false },
      agy: {
        backendMode: 'client-ls',
        contextGuard: { enabled: false, maxTurnsPerConv: 9 },
      },
      onebot: {
        preset: 'napcat-reverse',
        mode: 'ws-reverse',
        reversePath: '/onebot/v11/ws',
        wsUrl: '',
        httpUrl: '',
        accessToken: 'e2e-ob-tok',
      },
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'bridge.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      QQ_CAT_DATA_DIR: tmpDataDir,
      QQ_CAT_SIDECAR_PORT: String(sidecarPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString('utf8'); });
  child.stderr.on('data', (d) => { logs += d.toString('utf8'); });

  let peer = null;
  try {
    // Poll until bridge HTTP server is ready
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${bridgePort}/api/status`, {
          headers: { 'x-console-token': consoleToken },
          signal: AbortSignal.timeout(1000),
        });
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(ready, `Bridge failed to boot in time. Logs:\n${logs}`);

    // 1. Unauthenticated request to main port must return 401
    const unauth = await fetch(`http://127.0.0.1:${bridgePort}/api/status`);
    assert.equal(unauth.status, 401);

    // 2. Sidecar port serves console HTML without X-Frame-Options: DENY, NEVER leaks consoleToken, blocks unauthenticated API, bad Host & bad Origin
    const sidecarHtmlRes = await fetch(`http://127.0.0.1:${sidecarPort}/`);
    assert.equal(sidecarHtmlRes.status, 200);
    assert.equal(sidecarHtmlRes.headers.get('x-frame-options'), null);
    assert.ok(String(sidecarHtmlRes.headers.get('content-security-policy') || '').includes('frame-ancestors'));
    const sidecarHtml = await sidecarHtmlRes.text();
    assert.ok(sidecarHtml.includes('window.__CAT_SIDECAR__'));
    assert.ok(!sidecarHtml.includes(consoleToken), 'Sidecar GET / must NEVER embed consoleToken in HTML');
    assert.ok(!sidecarHtml.includes('localStorage.setItem'), 'Sidecar GET / must NEVER write consoleToken to localStorage');
    assert.ok(sidecarHtml.includes('机器人接入'));

    // Unauthenticated API on Sidecar port must fail 401 even when QQ_CAT_SIDECAR_TOKEN is unset
    const sidecarUnauthApi = await fetch(`http://127.0.0.1:${sidecarPort}/api/status`);
    assert.equal(sidecarUnauthApi.status, 401, 'Sidecar /api/status without token must return 401');

    // Cross-origin request from arbitrary website must fail 403 without CORS reflection
    const sidecarBadOrigin = await fetch(`http://127.0.0.1:${sidecarPort}/`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(sidecarBadOrigin.status, 403, 'Sidecar must reject arbitrary Origin with 403');
    assert.equal(sidecarBadOrigin.headers.get('access-control-allow-origin'), null);
    assert.equal(sidecarBadOrigin.headers.get('access-control-allow-private-network'), null);

    // Forged Host header (DNS Rebinding) on Sidecar port must fail 403
    const rebindStatus = await new Promise((resolve, reject) => {
      const r = http.request({
        host: '127.0.0.1',
        port: sidecarPort,
        path: '/',
        method: 'GET',
        headers: { Host: `evil-rebind.example:${sidecarPort}` },
      }, (resp) => { resp.resume(); resolve(resp.statusCode); });
      r.on('error', reject);
      r.end();
    });
    assert.equal(rebindStatus, 403, 'Sidecar must reject non-loopback Host header (DNS Rebinding protection)');

    // 3. Connect mock NapCat reverse WS client into bridgePort
    peer = await dialReverseMockBot({ port: bridgePort, token: 'e2e-ob-tok' });
    await new Promise((r) => setTimeout(r, 150));

    // 4. Verify /api/onebot/config, /api/onebot/test, /api/onebot/contacts, /api/onebot/proxy
    const obCfgRes = await fetch(`http://127.0.0.1:${bridgePort}/api/onebot/config`, {
      headers: { 'x-console-token': consoleToken },
    });
    const obCfg = await obCfgRes.json();
    assert.equal(obCfg.ok, true);
    assert.equal(obCfg.health.connected, true);
    assert.equal(obCfg.reverseWsUrl, `ws://127.0.0.1:${bridgePort}/onebot/v11/ws`);
    assert.ok(Array.isArray(obCfg.presets) && obCfg.presets.length >= 5);

    const contactsRes = await fetch(`http://127.0.0.1:${bridgePort}/api/onebot/contacts`, {
      headers: { 'x-console-token': consoleToken },
    });
    const contacts = await contactsRes.json();
    assert.equal(contacts.ok, true);
    assert.equal(contacts.groups.length, 2);
    assert.equal(contacts.friends[0].nickname, '铲屎官');

    const proxyRes = await fetch(`http://127.0.0.1:${bridgePort}/api/onebot/proxy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': consoleToken,
      },
      body: JSON.stringify({ action: 'get_login_info', params: {} }),
    });
    const proxyJson = await proxyRes.json();
    assert.equal(proxyJson.ok, true);
    assert.equal(proxyJson.data.nickname, '测试小猫');

    // Verify fresh user installation immediately exposes all 202 built-in stickers across all 3 packs out-of-the-box!
    const stickersRes = await fetch(`http://127.0.0.1:${bridgePort}/api/stickers`, {
      headers: { 'x-console-token': consoleToken },
    });
    const stickersJson = await stickersRes.json();
    assert.equal(stickersJson.ok, true);
    assert.ok(stickersJson.total >= 202, `Expected >=202 built-in stickers out of the box, got ${stickersJson.total}`);
    const topIds = stickersJson.stickers.slice(0, 6).map((s) => s.id);
    assert.ok(topIds.some((id) => id.startsWith('local:gemini-neko/')), 'Top stickers must interleave gemini-neko');
    assert.ok(topIds.some((id) => id.startsWith('local:hakimi/')), 'Top stickers must interleave hakimi');
    assert.ok(topIds.some((id) => id.startsWith('local:gemini-flash/')), 'Top stickers must interleave gemini-flash');

    const queryReliable = await (await fetch(`http://127.0.0.1:${bridgePort}/api/stickers?query=${encodeURIComponent('极其靠谱')}`, {
      headers: { 'x-console-token': consoleToken },
    })).json();
    assert.ok(queryReliable.matched >= 1, 'Built-in sticker pack-meta search must match 极其靠谱');

    // 5. Verify Sidecar Webview POST (with custom Origin like vscode-webview://) for role switch, role edit & sim-prompt
    const simPromptRes = await fetch(`http://127.0.0.1:${sidecarPort}/api/preset/sim-prompt?preset=qq-chat-v2`, {
      headers: { 'x-console-token': consoleToken },
    });
    const simPromptJson = await simPromptRes.json();
    assert.equal(simPromptJson.ok, true);
    assert.ok(simPromptJson.content.length > 100);

    const roleSwitchRes = await fetch(`http://127.0.0.1:${sidecarPort}/api/role`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': consoleToken,
        Origin: 'vscode-webview://antigravity-sidecar-panel',
      },
      body: JSON.stringify({ role: '傲娇助手' }),
    });
    const roleSwitchJson = await roleSwitchRes.json();
    assert.equal(roleSwitchJson.ok, true);
    assert.equal(roleSwitchJson.role, '傲娇助手');

    const roleUpdateRes = await fetch(`http://127.0.0.1:${sidecarPort}/api/roles/update`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': consoleToken,
        Origin: 'vscode-webview://antigravity-sidecar-panel',
      },
      body: JSON.stringify({ name: '傲娇助手', content: '# 傲娇助手\n- 性格：测试更新成功！' }),
    });
    const roleUpdateJson = await roleUpdateRes.json();
    assert.equal(roleUpdateJson.ok, true);
    assert.ok(fs.readFileSync(path.join(tmpDataDir, 'roles', '傲娇助手.md'), 'utf8').includes('测试更新成功'));

    // 6. Verify /api/socialV2/wait returns valid JSON without ReferenceError
    const waitRes = await fetch(`http://127.0.0.1:${sidecarPort}/api/socialV2/wait`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-console-token': consoleToken },
      body: JSON.stringify({ key: 'group:30001', timeoutMs: 200, minMs: 100 }),
    });
    const waitJson = await waitRes.json();
    assert.equal(waitRes.status, 200);
    assert.equal(waitJson.ok, true);
    assert.equal(typeof waitJson.preSleepWaitMs, 'number');

    // 7. Verify built-in gemini-neko (54) + hakimi (64) + gemini-flash (88) = 206 stickers + pack-meta.json load out of the box in fresh QQ_CAT_DATA_DIR
    const nekoListRes = await fetch(`http://127.0.0.1:${bridgePort}/api/stickers?query=${encodeURIComponent('Gemini猫娘')}&count=100`, {
      headers: { 'x-console-token': consoleToken },
    });
    const nekoListJson = await nekoListRes.json();
    assert.equal(nekoListJson.ok, true);
    assert.equal(nekoListJson.matched, 54, 'Fresh install must include all 54 built-in gemini-neko stickers');
    assert.equal(nekoListJson.total, 206, 'Total built-in stickers (54 gemini-neko + 64 hakimi + 88 gemini-flash) must equal 206');
    assert.ok(nekoListJson.stickers.some((s) => s.desc.includes('猫娘捧心发射') && s.usage.includes('爱心')));

    const hakimiListJson = await (await fetch(`http://127.0.0.1:${bridgePort}/api/stickers?query=${encodeURIComponent('哈基米')}&count=100`, {
      headers: { 'x-console-token': consoleToken },
    })).json();
    assert.ok(hakimiListJson.matched >= 64, 'Fresh install must index all 64 hakimi stickers via pack-meta.json');

    // 8. Verify /api/system/version works for admin console and strictly rejects agent calls (403)
    const sysVerRes = await fetch(`http://127.0.0.1:${bridgePort}/api/system/version`, {
      headers: { 'x-console-token': consoleToken },
    });
    const sysVerJson = await sysVerRes.json();
    assert.equal(sysVerRes.status, 200);
    assert.equal(sysVerJson.ok, true);
    assert.ok(sysVerJson.local?.version);

    const sysAgentBlocked = await fetch(`http://127.0.0.1:${bridgePort}/api/system/update-apply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': consoleToken,
        'x-agent-call': '1',
      },
      body: JSON.stringify({}),
    });
    assert.equal(sysAgentBlocked.status, 403, 'Agent calls must be strictly blocked from /api/system/*');

    // 9. Verify loadConfig() preserves agy.backendMode & agy.contextGuard across bridge boot
    const cgRes = await fetch(`http://127.0.0.1:${bridgePort}/api/context-guard`, {
      headers: { 'x-console-token': consoleToken },
    });
    const cgJson = await cgRes.json();
    assert.equal(cgRes.status, 200);
    assert.equal(cgJson.ok, true);
    assert.equal(cgJson.contextGuard?.enabled, false, 'loadConfig must preserve agy.contextGuard.enabled=false');
    assert.equal(cgJson.contextGuard?.maxTurnsPerConv, 9, 'loadConfig must preserve agy.contextGuard.maxTurnsPerConv');

    // 10. Security: POST /api/agy/config must reject non-official / arbitrary binaryPath executables (prevent Token->RCE)
    for (const evilBin of ['C:\\Windows\\System32\\cmd.exe', '/bin/sh', '\\\\evil-server\\share\\agy.exe', 'calc.exe']) {
      const evilRes = await fetch(`http://127.0.0.1:${bridgePort}/api/agy/config`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-console-token': consoleToken,
        },
        body: JSON.stringify({ backendMode: 'agy-cli', binaryPath: evilBin }),
      });
      assert.equal(evilRes.status, 400, `POST /api/agy/config must block arbitrary binaryPath: ${evilBin}`);
    }

    // 11. Security: standalone Sidecar proxy shell (sidecars/cat_studio/main.mjs) Host / Origin / Token isolation
    assert.equal(isAllowedSidecarHost('127.0.0.1:4100', 4100), true);
    assert.equal(isAllowedSidecarHost('evil-rebind.com:4100', 4100), false);
    assert.equal(isAllowedSidecarOrigin('plugin://agy-hakimipara--cat_studio-4100', 4100, bridgePort), true);
    assert.equal(isAllowedSidecarOrigin('https://evil.example', 4100, bridgePort), false);
    assert.equal(isAllowedSidecarOrigin('null', 4100, bridgePort), false);

    const proxyHandler = createSidecarRequestHandler({
      sidecarPort: 0,
      sidecarToken: '',
      codeRoot: ROOT,
      readBridgePortFn: () => bridgePort,
      readConsoleTokenFn: () => consoleToken,
      ensureBackendAliveFn: async () => bridgePort,
    });
    const proxySrv = http.createServer(proxyHandler);
    await new Promise((res) => proxySrv.listen(0, '127.0.0.1', res));
    try {
      const pPort = proxySrv.address().port;
      const htmlRes = await fetch(`http://127.0.0.1:${pPort}/`);
      assert.equal(htmlRes.status, 200);
      const htmlBody = await htmlRes.text();
      assert.ok(!htmlBody.includes(consoleToken), 'cat_studio GET / must NEVER leak consoleToken in HTML');
      assert.ok(!htmlBody.includes(proxyHandler.effectiveSidecarToken), 'cat_studio GET / must NEVER leak sidecarToken in HTML');

      const unauthApi = await fetch(`http://127.0.0.1:${pPort}/api/status`);
      assert.equal(unauthApi.status, 401, 'cat_studio proxy must reject unauthenticated /api/status with 401');

      const evilCors = await fetch(`http://127.0.0.1:${pPort}/api/status`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilCors.status, 403, 'cat_studio proxy must block evil Origin OPTIONS with 403');
      assert.equal(evilCors.headers.get('access-control-allow-origin'), null);

      const authApi = await fetch(`http://127.0.0.1:${pPort}/api/status`, {
        headers: { 'x-sidecar-token': proxyHandler.effectiveSidecarToken },
      });
      assert.equal(authApi.status, 200, 'cat_studio proxy must allow valid X-Sidecar-Token');
    } finally {
      proxySrv.close();
    }
  } finally {
    peer?.close();
    child.kill();
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(resolve, 2000);
    });
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

await test('MCP Global/Aux-Pane App single-file HTML bundle & stateless Sidecar proxy shell', async () => {
  const mcpHtml = buildMcpConsoleHtml();
  assert.ok(mcpHtml.includes('window.__CAT_MCP_APP__ = true'), 'MCP HTML must enable __CAT_MCP_APP__');
  assert.ok(mcpHtml.includes('globalThis.__MCP_EXT_APPS__='), 'MCP HTML must inline @modelcontextprotocol/ext-apps');
  assert.ok(mcpHtml.includes('window.__catMcpApiCall'), 'MCP HTML must expose __catMcpApiCall');
  assert.ok(mcpHtml.length < 2 * 1024 * 1024, 'MCP HTML must stay well under 10 MiB limit');

  // Verify every inline <script> inside the assembled MCP App HTML parses cleanly
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  let scriptCount = 0;
  while ((m = scriptRe.exec(mcpHtml)) !== null) {
    new vm.Script(m[1], { filename: `mcp-console-app.html#${++scriptCount}` });
  }
  assert.ok(scriptCount >= 4, 'MCP App HTML must contain ext-apps IIFE + adapter + console scripts');
  assert.ok(mcpHtml.includes('ms-lg-thumb') && mcpHtml.includes('syncLiquidEffortThumb'), 'MCP App HTML must bundle Apple Liquid Glass effort slider');
  assert.ok(mcpHtml.includes('linkRes.isError') && mcpHtml.includes('clientHandlesOpen: false'), 'MCP App browser launcher must prioritize server-side passwordless open and check openLink isError');

  const mcpSrv = createConsoleMcpServer();
  assert.ok(mcpSrv._registeredResources[CONSOLE_APP_URI], 'Must register ui://qq-cat/console.html resource');
  assert.ok(mcpSrv._registeredTools.open_qq_cat_console, 'Must register open_qq_cat_console entrypoint tool');
  assert.ok(mcpSrv._registeredTools.qq_cat_api_proxy, 'Must register app-only qq_cat_api_proxy tool');
});

await test('Self-updater offline checkPluginUpdate & performOnlineUpdate staging sync', async () => {
  assert.equal(resolveRepoSlug(ROOT), 'LeisureLake/agy-hakimipara');

  const tmpUpd = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-cat-updater-test-'));
  try {
    const installedDir = path.join(tmpUpd, 'installed-plugin');
    const upstreamDir = path.join(tmpUpd, 'mock-upstream');
    fs.mkdirSync(installedDir, { recursive: true });
    fs.mkdirSync(upstreamDir, { recursive: true });

    // Seed old installed version
    fs.writeFileSync(path.join(installedDir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: '1.0.0', dependencies: { zod: '^4.6.7' } }), 'utf8');
    fs.mkdirSync(path.join(installedDir, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
    fs.writeFileSync(
      path.join(installedDir, INSTALL_META_FILE),
      JSON.stringify({ version: '1.0.0', commitSha: '1111111111111111111111111111111111111111', repo: 'LeisureLake/agy-hakimipara' }),
      'utf8',
    );

    // Mock GitHub API fetch
    const pkgUrls = [];
    const mockFetch = async (url) => {
      const u = String(url);
      if (u.includes('/commits/')) {
        return {
          ok: true,
          json: async () => ({
            sha: '2222222222222222222222222222222222222222',
            commit: { message: 'feat: shiny online update', committer: { date: '2026-12-02T00:00:00Z' } },
          }),
        };
      }
      pkgUrls.push(u);
      return {
        ok: true,
        json: async () => ({ version: '1.1.0' }),
      };
    };

    const chk = await checkPluginUpdate({ codeRoot: installedDir, fetchImpl: mockFetch });
    assert.equal(chk.hasUpdate, true);
    assert.equal(chk.local.shortSha, '1111111');
    assert.equal(chk.remote.shortSha, '2222222');
    assert.equal(chk.remote.version, '1.1.0');
    assert.ok(pkgUrls.some((u) => u.includes('/2222222222222222222222222222222222222222/package.json')), 'Must fetch package.json by immutable commitSha to bypass CDN branch cache');

    // Verify sameSha aligns version even if remote CDN returns stale version
    const staleSameShaFetch = async (url) => {
      const u = String(url);
      if (u.includes('/commits/')) {
        return {
          ok: true,
          json: async () => ({
            sha: '1111111111111111111111111111111111111111',
            commit: { message: 'same commit', committer: { date: '2026-12-02T00:00:00Z' } },
          }),
        };
      }
      return { ok: true, json: async () => ({ version: '0.9.0' }) };
    };
    const sameChk = await checkPluginUpdate({ codeRoot: installedDir, fetchImpl: staleSameShaFetch });
    assert.equal(sameChk.hasUpdate, false);
    assert.equal(sameChk.aheadOfRemote, false);
    assert.equal(sameChk.remote.version, '1.0.0');

    // Prepare mock upstream source with required core files and same dependencies (reuses node_modules)
    fs.writeFileSync(path.join(upstreamDir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: '1.1.0', dependencies: { zod: '^4.6.7' } }), 'utf8');
    for (const rel of [
      ['src', 'bridge.js'],
      ['src', 'self-updater.js'],
      ['src', 'codex-imagegen.js'],
      ['src', 'mcp-onebot-safe.js'],
      ['src', 'mcp-console-app.js'],
      ['sidecars', 'cat_studio', 'main.mjs'],
      ['public', 'console.html'],
    ]) {
      const f = path.join(upstreamDir, ...rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, '// updated content v1.1.0\n', 'utf8');
    }

    const upd = await performOnlineUpdate({
      codeRoot: installedDir,
      targetPluginDir: installedDir,
      sourceTarballDir: upstreamDir,
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.updated, true);
    assert.equal(upd.depsReinstalled, false);
    assert.equal(upd.current.version, '1.1.0');
    assert.equal(getLocalVersionInfo(installedDir).shortSha, 'fffffff');
  } finally {
    fs.rmSync(tmpUpd, { recursive: true, force: true });
  }
});

await test('OneBotClient.resetConnection clears old transport, tokens, identity and pending calls, then allows reconfigure', async () => {
  const mock = createMockForwardServer({ expectedToken: 'new-ws-token' });
  const port1 = await mock.listen();

  const bot = new OneBotClient({
    preset: 'snowluma-forward',
    mode: 'hybrid',
    wsUrl: `ws://127.0.0.1:${port1}`,
    httpUrl: `http://127.0.0.1:${port1}`,
    accessToken: 'new-ws-token',
    httpAccessToken: 'old-http-token',
    tokenInQuery: true,
    reconnect: false,
  });

  try {
    await bot.connect();
    bot.selfInfo = { user_id: 111111, nickname: 'OldBot' };
    bot.peerImplementation = { app_name: 'SnowLuma', app_version: '0.9.0' };
    bot.lastError = 'stale warning';

    let rejectedErr = null;
    const pendingPromise = new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), 10_000);
      bot._pending.set('reset-test-echo', {
        resolve: () => {},
        reject: (e) => { rejectedErr = e; reject(e); },
        timer,
      });
    }).catch(() => {});

    const res = bot.resetConnection({ silenceWarnMs: 90_000 });
    await pendingPromise;

    assert.equal(res.onebot.preset, 'napcat-reverse');
    assert.equal(res.onebot.mode, 'ws-reverse');
    assert.equal(res.onebot.wsUrl, '');
    assert.equal(res.onebot.httpUrl, '');
    assert.equal(res.onebot.reversePath, '/onebot/v11/ws');
    assert.equal(res.onebot.accessToken, '');
    assert.equal(res.onebot.httpAccessToken, '');
    assert.equal(res.onebot.tokenInQuery, false);

    assert.equal(bot.mode, 'ws-reverse');
    assert.equal(bot.url, '');
    assert.equal(bot.httpUrl, '');
    assert.equal(bot.accessToken, '');
    assert.equal(bot.httpAccessToken, '');
    assert.equal(bot.tokenInQuery, false);
    assert.equal(bot.isConnected, false);
    assert.equal(bot._closedByUser, true);
    assert.equal(bot.selfInfo, null);
    assert.equal(bot.peerImplementation, null);
    assert.equal(bot.lastError, null);
    assert.equal(bot._pending.size, 0);
    assert.match(String(rejectedErr?.message || ''), /清理重置/);

    // Ensure reconfigure after resetConnection clears _closedByUser and connects cleanly
    const summary = await bot.reconfigure({
      preset: 'napcat-forward',
      mode: 'ws',
      wsUrl: `ws://127.0.0.1:${port1}`,
      httpUrl: '',
      accessToken: 'new-ws-token',
    });
    assert.equal(bot._closedByUser, false);
    assert.equal(summary.connected, true);
    assert.equal(bot.mode, 'ws');
  } finally {
    bot.close();
    await mock.close();
  }
});

console.log(`\nAll ${passed} OneBot & bridge E2E tests passed!`);
