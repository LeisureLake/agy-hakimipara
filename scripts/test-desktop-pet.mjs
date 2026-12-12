import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  DESKTOP_PET_SESSION_KEY,
  createDesktopPetRuntime,
  inferIdlePetEmotion,
  normalizeDesktopPetConfig,
  parsePetReplyEmotion,
  writePetHostManifest,
} from '../src/desktop-pet.js';
import { createDesktopPetRoutes } from '../src/routes/desktop-pet.js';
import { JSON_IMAGE_CHUNK_BYTES, JSON_IMAGE_INLINE_MAX_BYTES, sendChunkableImageJson } from '../src/routes/extensions-and-stickers.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import { normalizeWechatConfig } from '../src/bridge/bootstrap-fs-and-lock.js';
import { buildPrivateCrossGroupMemory } from '../src/bm25-search.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createOwnerProactiveScheduler } from '../src/bridge/owner-proactive-scheduler.js';

function cleanSandboxDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) cleanSandboxDir(full);
    else { try { fs.unlinkSync(full); } catch {} }
  }
  try { fs.rmdirSync(dirPath); } catch {}
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function encodeClientWsTextFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, 0x80 | len]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

test('desktop-pet: 配置归一化、四档情绪标签剥离与三态昼夜待机表情推导', () => {
  const cfg = normalizeDesktopPetConfig({
    skin: 'invalid_skin',
    fps: 99,
    scale: 0.2,
    focusMode: true,
    voiceEnabled: true,
    petName: '  小星芒  ',
  });
  assert.equal(cfg.skin, 'gemini-rig');
  assert.equal(cfg.fps, 24);
  assert.equal(cfg.scale, 0.6);
  assert.equal(cfg.focusMode, true);
  assert.equal(cfg.voiceEnabled, true);
  assert.equal(cfg.petName, '小星芒');

  const p1 = parsePetReplyEmotion('[curious] 主人刚才在微信里说的机械键盘是什么轴呀？');
  assert.equal(p1.emotion, 'curious');
  assert.equal(p1.explicitTag, true);
  assert.equal(p1.text, '主人刚才在微信里说的机械键盘是什么轴呀？');

  const p2 = parsePetReplyEmotion('<cat-reply>[shocked] 诶？！真的跑通全部测试了吗！</cat-reply>');
  assert.equal(p2.emotion, 'shocked');
  assert.equal(p2.explicitTag, true);
  assert.equal(p2.text, '诶？！真的跑通全部测试了吗！');

  const p3 = parsePetReplyEmotion('[SLEEP] 呼噜…眼皮打架啦，晚安主人');
  assert.equal(p3.emotion, 'sleepy');
  assert.equal(p3.text, '呼噜…眼皮打架啦，晚安主人');

  assert.equal(inferIdlePetEmotion({ circadianPhase: 'waking' }), 'sleepy');
  assert.equal(inferIdlePetEmotion({ circadianPhase: 'drowsy' }), 'sleepy');
  assert.equal(inferIdlePetEmotion({ circadianPhase: 'awake', moodKey: 'curious' }), 'curious');
  assert.equal(inferIdlePetEmotion({ circadianPhase: 'awake', focusMode: true }), 'confident');
});

test('desktop-pet: pet-host.json 握手清单、双源回退本地缓存、HTTP 路由对话与 focusMode 免打扰联动', async () => {
  const sandboxDir = path.join(process.cwd(), 'state', `pet-test-host-${process.pid}-${Date.now()}`);
  const manifest = writePetHostManifest(sandboxDir, { port: 3199, petUrl: 'http://localhost:3199/pet' });
  assert.equal(manifest.sessionKey, DESKTOP_PET_SESSION_KEY);
  assert.equal(fs.existsSync(path.join(sandboxDir, 'pet-host.json')), true);

  let savedCfg = normalizeDesktopPetConfig({});
  let fetchCount = 0;
  const runtime = createDesktopPetRuntime({
    stateDir: sandboxDir,
    getConfig: () => savedCfg,
    saveConfig: (next) => { savedCfg = next; },
    getOwnerIdentity: () => ({ syncEnabled: true, ownerQq: '10001', ownerWechatId: '600002' }),
    getCompanionContext: () => ({
      moodKey: 'happy',
      moodLabel: '开心雀跃',
      valence: 45,
      arousal: 68,
      circadian: { phase: 'awake', progress: 1 },
    }),
    getRoleName: () => 'Gemini猫耳娘',
    fetchImpl: async () => {
      fetchCount += 1;
      if (fetchCount === 1) return { ok: false, status: 503 };
      const jsonBuf = Buffer.from(JSON.stringify({ name: 'gemini', states: { idle: { file: 'idle.webp', cols: 4, rows: 1, frames: 4 } } }));
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => jsonBuf.buffer.slice(jsonBuf.byteOffset, jsonBuf.byteOffset + jsonBuf.byteLength),
      };
    },
  });

  const snap0 = runtime.getStatus();
  assert.equal(snap0.sessionKey, DESKTOP_PET_SESSION_KEY);
  assert.deepEqual(snap0.interop.channels, ['desktop:pet', 'qq:private:10001', 'wechat:private:600002']);

  await assert.rejects(() => runtime.resolveAboutmeGeminiAsset('bad_file.svg'), /非法的桌宠资源文件名/);
  const a1 = await runtime.resolveAboutmeGeminiAsset('pet.json');
  assert.equal(a1.cached, false);
  assert.equal(fetchCount, 2);
  const a2 = await runtime.resolveAboutmeGeminiAsset('pet.json');
  assert.equal(a2.cached, true);
  assert.equal(fetchCount, 2);

  let openedPopupUrl = '';
  const handler = createDesktopPetRoutes({
    desktopPetRuntime: runtime,
    getBoundBridgePort: () => 3120,
    launchPetWindow: (u) => {
      openedPopupUrl = u;
      return { ok: true, mode: 'chromium-app' };
    },
    chatWithDesktopPet: async (txt) => ({
      ok: true,
      rawReply: `[confident] 收到啦：「${txt}」，昨晚微信说的事我也记着呢！`,
    }),
  });

  const invokeRoute = async (method, urlPath, body = null, headers = {}) => {
    let status = 200;
    let payload = null;
    await handler(
      { method, headers },
      { writeHead: (s) => { status = s; }, end: () => {} },
      new URL(`http://localhost${urlPath}`),
      {
        sendJson: (obj, code = 200) => { status = code; payload = obj; },
        readBody: async () => body || {},
      },
    );
    return { status, payload };
  };

  const openRes = await invokeRoute('POST', '/api/pet/open', {});
  assert.equal(openRes.status, 200);
  assert.equal(openRes.payload.ok, true);
  assert.equal(openRes.payload.launchMode, 'chromium-app');
  assert.match(openedPopupUrl, /\/pet\?mode=popup$/);

  const focusRes = await invokeRoute('POST', '/api/pet/focus', { focusMode: true });
  assert.equal(focusRes.status, 200);
  assert.equal(focusRes.payload.focusMode, true);
  assert.equal(runtime.isFocusModeActive(), true);

  const chatRes = await invokeRoute('POST', '/api/pet/chat', { text: '还记得我们的约定吗？' });
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.payload.ok, true);
  assert.equal(chatRes.payload.emotion, 'confident');
  assert.match(chatRes.payload.reply, /昨晚微信说的事我也记着呢/);
  assert.doesNotMatch(chatRes.payload.reply, /\[confident\]/);

  let wakeCount = 0;
  const convMap = new Map();
  const getSt = (k) => {
    if (!convMap.has(k)) convMap.set(k, { recentMessages: [], unread: [] });
    return convMap.get(k);
  };
  const scheduler = createOwnerProactiveScheduler({
    rootDir: '',
    cfg: {
      ownerQQ: '10001',
      socialV2: {
        proactive: {
          ownerPrivate: true,
          ownerSchedule: { enabled: true },
        },
      },
    },
    socialV2: { paused: false, conversations: convMap },
    convKey: (t, id) => `${t}:${id}`,
    boundedTimerDelay: (v) => v,
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    getCurrentMode: () => 'reserved2',
    getDshReady: () => true,
    isOnebotOnline: () => true,
    isOwnerQqSessionKey: (k) => k === 'private:10001' || k === 'qq:private:10001',
    proactiveTargetEnabled: () => true,
    getSocialV2State: getSt,
    saveSocialV2State: () => {},
    ensureWakeableV2: () => {},
    isConversationBusyV2: () => false,
    sendWakePromptV2: async () => { wakeCount += 1; },
    isDesktopPetFocusMode: () => runtime.isFocusModeActive(),
  });

  const autoCheck = scheduler.runOwnerProactiveCheckNowV2('private:10001', { force: false, ignoreCooldown: true });
  assert.equal(autoCheck.triggered, false);
  assert.equal(autoCheck.reason, '桌宠专注免打扰中');
  assert.equal(wakeCount, 0);

  scheduler.clearOwnerAlarmTimers('private:10001');
  runtime.close();
  cleanSandboxDir(sandboxDir);
});

test('desktop-pet & memory-interop: 桌宠与主人QQ及微信三端猫的记忆互通与零撞号隔离', () => {
  const wxCfg = normalizeWechatConfig({ ownerWechatId: 'wechat:private:600002' });
  assert.equal(wxCfg.ownerWechatId, '600002');

  const memDir = path.join(process.cwd(), 'state', `pet-test-mem-${process.pid}-${Date.now()}`);
  const mem = createSqliteMemoryEngine({ stateDir: memDir, getOwnerQq: () => '10001' });
  try {
    const now = Date.now();
    assert.equal(mem.addFact({
      scope: 'desktop:pet',
      category: '偏好',
      factKey: '桌面键盘',
      content: '主人在桌面萌宠上说最喜欢使用紫色静音线性机械键盘写代码',
      importance: 4,
      nowMs: now - 3000,
    }).ok, true);

    assert.equal(mem.addFact({
      scope: 'wechat:private:600002',
      ownerUid: '600002',
      visibility: 'dm',
      category: '偏好',
      factKey: '桌面灯光',
      content: '主人在微信私聊提到书桌屏幕挂灯调成了暖琥珀色温',
      importance: 4,
      nowMs: now - 2000,
    }).ok, true);

    assert.equal(mem.addFact({
      scope: 'qq:private:10001',
      ownerUid: '10001',
      visibility: 'dm',
      category: '偏好',
      factKey: '桌面歌单',
      content: '主人在QQ私聊分享深夜写代码习惯循环播放钢琴纯音乐歌单',
      importance: 4,
      nowMs: now - 1000,
    }).ok, true);

    assert.equal(mem.addFact({
      scope: 'wechat:group:700999',
      ownerUid: '10001',
      visibility: 'public',
      category: '偏好',
      factKey: '群友键盘',
      content: '微信同编号群友说写代码只用青轴段落机械键盘',
      importance: 4,
      nowMs: now - 500,
    }).ok, true);

    const ownerInterop = { ownerQq: '10001', ownerWechatId: '600002' };

    for (const endpoint of ['desktop:pet', 'qq:private:10001', 'wechat:private:600002']) {
      const hits = mem.recall({
        scope: endpoint,
        query: '写代码的机械键盘和书桌灯光歌单',
        limit: 8,
        ownerUid: endpoint.startsWith('wechat:') ? '600002' : '10001',
        ownerInterop,
        nowMs: now,
      });
      const texts = hits.map((h) => h.content).join('\n');
      assert.match(texts, /紫色静音线性机械键盘/);
      assert.match(texts, /暖琥珀色温/);
      assert.match(texts, /钢琴纯音乐歌单/);
      assert.doesNotMatch(texts, /青轴段落机械键盘/);
    }

    for (const pubGroup of ['qq:group:55555', 'wechat:group:700111']) {
      const pubHits = mem.recall({
        scope: pubGroup,
        query: '紫色静音线性机械键盘 暖琥珀色温 钢琴纯音乐歌单',
        limit: 8,
        nowMs: now,
      });
      assert.equal(pubHits.length, 0);
    }

    const groupEntries = [
      {
        key: 'qq:group:666',
        state: {
          recentMessages: [{ sender: '主人', userId: '10001', plain: '今晚在QQ群发了新插件预览', time: now - 60_000 }],
          activeTopics: [{ text: '新插件预览', lastMentionAt: now - 60_000 }],
        },
      },
      {
        key: 'wechat:group:700222',
        state: {
          recentMessages: [{ sender: '微信主人', userId: '600002', plain: '微信群里大家都在夸桌宠可爱', time: now - 40_000 }],
          activeTopics: [{ text: '桌宠可爱', lastMentionAt: now - 40_000 }],
        },
      },
    ];
    const privateEntries = [
      {
        key: 'desktop:pet',
        isOwner: true,
        state: {
          recentMessages: [{ sender: '主人', userId: '10001', plain: '刚才在桌面上摸了摸猫耳朵', time: now - 30_000 }],
          activeTopics: [],
        },
      },
      {
        key: 'wechat:private:600002',
        isOwner: true,
        state: {
          recentMessages: [{ sender: '主人', userId: '600002', plain: '路过数码店用微信聊了两句键帽配色', time: now - 20_000 }],
          activeTopics: [],
        },
      },
    ];

    const ownerCrossFromQq = buildPrivateCrossGroupMemory({
      privateKey: 'qq:private:10001',
      isOwner: true,
      ownerQQ: '10001',
      ownerWechatId: '600002',
      groupEntries,
      privateEntries,
      maxGroups: 5,
      maxChars: 1500,
      nowMs: now,
    });
    assert.match(ownerCrossFromQq, /桌面萌宠/);
    assert.match(ownerCrossFromQq, /摸了摸猫耳朵/);
    assert.match(ownerCrossFromQq, /微信私聊 600002/);
    assert.match(ownerCrossFromQq, /键帽配色/);
    assert.match(ownerCrossFromQq, /\[群 666/);
    assert.match(ownerCrossFromQq, /\[微信群 700222/);

    const nonOwnerCross = buildPrivateCrossGroupMemory({
      privateKey: 'qq:private:99999',
      isOwner: false,
      ownerQQ: '10001',
      ownerWechatId: '600002',
      groupEntries,
      privateEntries,
      maxGroups: 5,
      nowMs: now,
    });
    assert.equal(nonOwnerCross, '');
  } finally {
    mem.close();
    cleanSandboxDir(memDir);
  }
});

test('desktop-pet E2E bridge subprocess: main() 作用域 desktopPetRuntime、pet-host.json 实时令牌写入与跨端冒泡回归守护', async () => {
  const e2eDir = path.join(process.cwd(), 'state', `pet-e2e-bridge-${process.pid}-${Date.now()}`);
  fs.mkdirSync(e2eDir, { recursive: true });
  const bridgePort = await getFreeLoopbackPort();
  const sidecarPort = await getFreeLoopbackPort();
  const consoleAuthKey = 'pet-e2e-auth-key-9876543210abcdef';

  fs.writeFileSync(
    path.join(e2eDir, 'config.json'),
    JSON.stringify({
      consolePort: bridgePort,
      consoleToken: consoleAuthKey,
      mode: 'reserved2',
      ownerQQ: '10001',
      allow: { groups: [], private: ['10001'], allowAllWhenEmpty: false },
      desktopPet: {
        enabled: true,
        focusMode: true,
        syncMemoryWithChat: true,
      },
      socialV2: {
        enabled: true,
        proactive: {
          enabled: true,
          ownerPrivateEnabled: true,
          allowPrivate: true,
        },
      },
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
        accessToken: '',
      },
    }, null, 2),
    'utf8',
  );

  const child = spawn(process.execPath, [path.join(process.cwd(), 'src', 'bridge.js')], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      QQ_CAT_DATA_DIR: e2eDir,
      QQ_CAT_SIDECAR_PORT: String(sidecarPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString('utf8'); });
  child.stderr.on('data', (d) => { logs += d.toString('utf8'); });

  let wsSocket = null;
  try {
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${bridgePort}/api/pet/status`, {
          headers: { 'x-console-token': consoleAuthKey },
          signal: AbortSignal.timeout(1000),
        });
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, `bridge.js 未能在预期时间内启动，日志:\n${logs}`);

    // 1. 验证 server.listen 阶段写入 pet-host.json 成功且携带实时 consoleToken（防 consoleToken is not defined）
    const manifestPath = path.join(e2eDir, 'state', 'pet-host.json');
    assert.equal(fs.existsSync(manifestPath), true, `pet-host.json 未生成，日志:\n${logs}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.port, bridgePort);
    assert.equal(manifest.focusMode, true);
    assert.match(manifest.petUrl, new RegExp(`token=${consoleAuthKey}`));
    assert.match(manifest.petUrl, /mode=popup/);

    // 2. 验证真实 bridge.js 进程中 ownerProactiveScheduler 访问 main() 作用域 desktopPetRuntime.isFocusModeActive() 不抛 ReferenceError
    const checkRes = await fetch(`http://127.0.0.1:${bridgePort}/api/socialV2/owner-proactive/action`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-console-token': consoleAuthKey,
      },
      body: JSON.stringify({ action: 'run_check_now', ignoreCooldown: true }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.ok, true);
    assert.equal(checkJson.triggered, false);
    assert.equal(checkJson.reason, '桌宠专注免打扰中');

    // 3. 验证通过反向 OneBot WS 收到主人 QQ 私聊消息时，onOwnerCrossChannelBubble 能直达 main() 的 desktopPetRuntime
    wsSocket = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: bridgePort,
        path: '/onebot/v11/ws',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          'X-Self-ID': '20001',
          'X-Client-Role': 'Universal',
        },
      });
      req.on('error', reject);
      req.on('upgrade', (_res, sock) => resolve(sock));
      req.end();
    });
    wsSocket.write(encodeClientWsTextFrame(JSON.stringify({
      time: Math.floor(Date.now() / 1000),
      self_id: 20001,
      post_type: 'message',
      message_type: 'private',
      sub_type: 'friend',
      message_id: 91001,
      user_id: 10001,
      raw_message: '主人在QQ发来跨端冒泡回归验证',
      message: '主人在QQ发来跨端冒泡回归验证',
      sender: { user_id: 10001, nickname: '铲屎官' },
    })));

    let sawCrossBubble = false;
    for (let i = 0; i < 20; i += 1) {
      const stRes = await fetch(`http://127.0.0.1:${bridgePort}/api/pet/status`, {
        headers: { 'x-console-token': consoleAuthKey },
      });
      const stJson = await stRes.json();
      if (stJson?.lastBubble?.channel === 'qq' && String(stJson?.lastBubble?.text || '').includes('跨端冒泡回归验证')) {
        sawCrossBubble = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(sawCrossBubble, true, `桌宠未收到主人 QQ 跨端消息冒泡，日志:\n${logs}`);

    // 4. 验证 GET /pet 页面鉴权与渲染正常，且整个进程无任何 ReferenceError 或 pet-host.json 报错
    const petPageRes = await fetch(`http://127.0.0.1:${bridgePort}/pet?mode=embed`, {
      headers: { 'x-console-token': consoleAuthKey },
    });
    assert.equal(petPageRes.status, 200);
    const petHtml = await petPageRes.text();
    assert.match(petHtml, /GEMINI 桌宠/);
    assert.equal(child.exitCode, null, `bridge.js 进程意外退出: code=${child.exitCode}`);
    assert.doesNotMatch(logs, /ReferenceError/);
    assert.doesNotMatch(logs, /写入 pet-host\.json 失败/);
  } finally {
    try { wsSocket?.destroy(); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const t = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve();
      }, 1500);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    cleanSandboxDir(e2eDir);
  }
});

test('MCP App 生图工作室大图无损分块传输: 6.7MB 原图 27 块拼接 SHA-256 严格一致、单行 JSON-RPC 帧 < 0.4MB 且越界返回 400', () => {
  assert.equal(JSON_IMAGE_INLINE_MAX_BYTES, 192 * 1024);
  assert.equal(JSON_IMAGE_CHUNK_BYTES, 255 * 1024);
  assert.equal(JSON_IMAGE_CHUNK_BYTES % 3, 0, '分块原始字节数必须为 3 的整数倍以避免中间块出现 Base64 填充符');

  const callChunkHelper = (queryStr, buffer, mimeType = 'image/jpeg') => {
    let status = 200;
    let payload = null;
    const url = { searchParams: new URLSearchParams(queryStr) };
    sendChunkableImageJson({
      url,
      id: 'ref_sample_large',
      buffer,
      mimeType,
      sendJson: (obj, code = 200) => {
        status = code;
        payload = obj;
      },
    });
    return { status, payload };
  };

  // 1. <= 192KB 小图直接单次内联返回 dataUrl
  const smallBuf = Buffer.alloc(64 * 1024, 0x5a);
  const smallRes = callChunkHelper('id=ref_small&format=json', smallBuf, 'image/png');
  assert.equal(smallRes.status, 200);
  assert.equal(smallRes.payload.ok, true);
  assert.equal(smallRes.payload.chunked, undefined);
  assert.equal(smallRes.payload.dataUrl, `data:image/png;base64,${smallBuf.toString('base64')}`);

  // 2. ~6.7MB 大参考图自动切换为 27 块无损分块协议，且任意单块 JSON 帧均远低于 MCP 单行长度上限
  const bigSize = (6860 * 1024) + 19;
  const bigBuf = Buffer.alloc(bigSize);
  for (let i = 0; i < bigSize; i += 1) bigBuf[i] = (i * 31 + 17) & 0xff;
  const expectedSha256 = crypto.createHash('sha256').update(bigBuf).digest('hex');

  const metaRes = callChunkHelper('id=ref_sample_large&format=json', bigBuf, 'image/jpeg');
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.payload.ok, true);
  assert.equal(metaRes.payload.chunked, true);
  assert.equal(metaRes.payload.dataUrl, undefined);
  assert.equal(metaRes.payload.bytes, bigSize);
  assert.equal(metaRes.payload.totalChunks, 27);

  const b64Parts = [];
  for (let idx = 0; idx < metaRes.payload.totalChunks; idx += 1) {
    const cRes = callChunkHelper(`id=ref_sample_large&format=json&chunk=${idx}`, bigBuf, 'image/jpeg');
    assert.equal(cRes.status, 200);
    assert.equal(cRes.payload.ok, true);
    assert.equal(cRes.payload.chunk, idx);
    if (idx < metaRes.payload.totalChunks - 1) {
      assert.equal(cRes.payload.data.includes('='), false, `非末块 #${idx} 不得包含 Base64 '=' 填充`);
    }
    const simulatedMcpRpcFrame = JSON.stringify({
      content: [{ type: 'text', text: '{"ok":true,"status":200,"_via":"structuredContent"}' }],
      structuredContent: { ok: true, status: 200, json: cRes.payload },
    });
    assert.ok(simulatedMcpRpcFrame.length < 400_000, `第 #${idx} 块 MCP JSON-RPC 单行帧必须 < 0.4MB，实际 ${simulatedMcpRpcFrame.length}`);
    b64Parts.push(cRes.payload.data);
  }

  const restoredBuf = Buffer.from(b64Parts.join(''), 'base64');
  const restoredSha256 = crypto.createHash('sha256').update(restoredBuf).digest('hex');
  assert.equal(restoredBuf.length, bigBuf.length);
  assert.equal(restoredSha256, expectedSha256, '27 块拼接还原后 SHA-256 必须与 6.7MB 原图 100% 一致');

  // 3. 越界与非法 chunk 参数严格返回 400
  assert.equal(callChunkHelper('id=ref_sample_large&format=json&chunk=27', bigBuf).status, 400);
  assert.equal(callChunkHelper('id=ref_sample_large&format=json&chunk=-1', bigBuf).status, 400);
  assert.equal(callChunkHelper('id=ref_sample_large&format=json&chunk=abc', bigBuf).status, 400);

  // 4. MCP App 单文件 HTML 已内联最新分块加载逻辑
  const mcpHtml = buildMcpConsoleHtml();
  assert.match(mcpHtml, /fetchChunkedImageDataUrl/);
  assert.match(mcpHtml, /__catFetchChunkedImageDataUrl/);
});
