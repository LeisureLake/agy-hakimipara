import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ONEBOT_PRESETS, OneBotClient, image, text } from '../src/onebot-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BRIDGE_SCRIPT = path.join(ROOT, 'sidecars', 'wechat-bridge', 'bridge.mjs');

async function run() {
  const preset = ONEBOT_PRESETS.find((p) => p.id === 'wechat-4x-local');
  assert.ok(preset, 'ONEBOT_PRESETS should include wechat-4x-local');
  assert.equal(preset.mode, 'ws-reverse');
  assert.equal(preset.reversePath, '/onebot/v11/ws');

  // 1. --check-env 应零 Python 依赖直接通过 Node 返回原生环境检测结果
  const envRaw = execFileSync(process.execPath, [BRIDGE_SCRIPT, '--check-env'], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });
  const envObj = JSON.parse(envRaw);
  assert.equal(envObj.ok, true);
  assert.ok(envObj.nodeVersion);
  if (process.platform === 'win32') {
    assert.equal(envObj.nativeEngine, 'dotnet-uia');
    assert.equal(typeof envObj.nativeReady, 'boolean');
    if (!process.env.CI && !process.env.GITHUB_ACTIONS) {
      assert.equal(envObj.nativeReady, true);
    }
  }

  // 2. 启动 mock 模式微信桥反向连入 OneBotClient 并双向收发消息
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-bridge-test-'));
  const stateDir = path.join(tmpDir, 'state');
  const sharedTok = ['mock', 'wechat', 'ws', 'tok'].join('-');
  const bot = new OneBotClient({
    mode: 'ws-reverse',
    reversePath: '/onebot/v11/ws',
    accessToken: sharedTok,
  });
  bot.on('error', () => {});

  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket, head) => {
    if (!bot.handleUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/onebot/v11/ws`;

  const incomingMessages = [];
  const connectedPromise = new Promise((resolve) => {
    bot.once('open', resolve);
  });
  bot.on('event', (ev) => {
    if (ev?.post_type === 'message') {
      incomingMessages.push(ev);
    }
  });

  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ onebot: { accessToken: sharedTok } }), 'utf8');

  const child = spawn(process.execPath, [
    BRIDGE_SCRIPT,
    '--mode', 'mock',
    '--ws-url', wsUrl,
    '--state-dir', stateDir,
    '--config-file', cfgPath,
    '--poll-ms', '200',
    '--self-name', '微信小猫',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const stdoutLines = [];
  let stderrText = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => stdoutLines.push(chunk));
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => { stderrText += chunk; });

  try {
    await Promise.race([
      connectedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`WeChat bridge connect timeout; stderr=${stderrText}`)), 8000)),
    ]);

    const deadline = Date.now() + 5000;
    while (incomingMessages.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(incomingMessages.length >= 1, 'should receive mock WeChat incoming group message');
    const firstMsg = incomingMessages[0];
    assert.equal(firstMsg.message_type, 'group');
    assert.equal(firstMsg.group_name, '测试微信群');
    assert.equal(firstMsg.raw_message, '哈基米在微信吗');
    assert.equal(firstMsg.sender?.nickname, 'Alice');

    const login = await bot.getLoginInfo();
    assert.equal(login.nickname, '微信小猫');

    const groups = await bot.getGroupList();
    assert.ok(groups.some((g) => g.group_id === firstMsg.group_id && g.group_name === '测试微信群'));

    const friends = await bot.getFriendList();
    assert.ok(friends.some((f) => f.nickname === 'Alice'));

    const groupSend = await bot.sendGroupMessage(firstMsg.group_id, text('收到喵～这是微信测试回复'));
    assert.ok(groupSend?.message_id);

    const tinyPngRaw = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
      0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
      0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
      0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
      0x42, 0x60, 0x82,
    ]).toString('base64');
    const privSend = await bot.sendPrivateMessage(firstMsg.user_id, [...text('看图'), ...image(`base64://${tinyPngRaw}`)]);
    assert.ok(privSend?.message_id);

    const mapFile = path.join(stateDir, 'wechat-id-map.json');
    assert.ok(fs.existsSync(mapFile), 'wechat-id-map.json must exist');
    const mapData = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
    assert.ok(mapData.entries?.['g:wx_group_demo']?.id === firstMsg.group_id);

    const joinedOut = stdoutLines.join('');
    assert.ok(joinedOut.includes('收到喵～这是微信测试回复'), 'mock stdout should record group text reply');
    assert.ok(joinedOut.includes('看图'), 'mock stdout should record private text reply');
    assert.ok(joinedOut.includes('wx_img_'), 'mock stdout should materialize base64 image file');

    console.log('PASS: Zero-dep Node WeChat native bridge reverse WS E2E');
  } finally {
    try { child.kill(); } catch {}
    try { bot.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
