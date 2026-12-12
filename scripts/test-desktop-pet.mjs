import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DESKTOP_PET_SESSION_KEY,
  createDesktopPetRuntime,
  inferIdlePetEmotion,
  normalizeDesktopPetConfig,
  parsePetReplyEmotion,
  writePetHostManifest,
} from '../src/desktop-pet.js';
import { createDesktopPetRoutes } from '../src/routes/desktop-pet.js';
import { normalizeWechatConfig } from '../src/bridge/bootstrap-fs-and-lock.js';
import { buildPrivateCrossGroupMemory } from '../src/bm25-search.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createOwnerProactiveScheduler } from '../src/bridge/owner-proactive-scheduler.js';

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
  }
});
