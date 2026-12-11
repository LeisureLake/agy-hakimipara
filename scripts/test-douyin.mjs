// 抖音专用浏览器控制、限时自主观看、安全防绕过、日报生成与 MCP 接线离线单测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import {
  isAllowedBrowserBinaryPath,
  isAllowedDouyinPageUrl,
  normalizeDouyinVideoUrl,
  normalizeLiveRoomUrl,
} from '../src/douyin-cdp.js';
import {
  DEFAULT_DOUYIN_CONFIG,
  createDouyinWatchManager,
  extractDouyinVideoId,
  isWithinBeijingWindow,
  normalizeDouyinConfig,
} from '../src/douyin-watch.js';
import { createDouyinRoutes } from '../src/routes/douyin.js';

test('douyin-cdp validators: URL 白名单与浏览器路径白名单安全拦截', () => {
  assert.equal(isAllowedDouyinPageUrl('https://www.douyin.com/?recommend=1'), true);
  assert.equal(isAllowedDouyinPageUrl('https://douyin.com/video/7400000000000000001'), true);
  assert.equal(isAllowedDouyinPageUrl('about:blank'), true);
  assert.equal(isAllowedDouyinPageUrl('https://evil.example.com/'), false);
  assert.equal(isAllowedDouyinPageUrl('http://www.douyin.com/'), false);

  assert.equal(
    normalizeDouyinVideoUrl('https://www.douyin.com/video/7412345678901234567?mode=recommend'),
    'https://www.douyin.com/video/7412345678901234567',
  );
  assert.equal(normalizeDouyinVideoUrl('https://evil.com/video/123'), '');

  assert.equal(extractDouyinVideoId('https://www.douyin.com/jingxuan?modal_id=7686843451006012691'), '7686843451006012691');
  assert.equal(extractDouyinVideoId('https://www.douyin.com/video/7412345678901234567'), '7412345678901234567');

  const cdpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'douyin-cdp.js'), 'utf8');
  assert.match(cdpSrc, /hasVisibleMatch/);

  assert.equal(isAllowedBrowserBinaryPath('C:\\Windows\\System32\\cmd.exe'), false);
  assert.equal(isAllowedBrowserBinaryPath('/nonexistent/msedge.exe'), false);
});

test('douyin-watch config & Beijing time window', () => {
  const cfg = normalizeDouyinConfig({
    debugPort: 80,
    sessionMinutes: 999,
    stepIntervalSec: 2,
    allowedStartHour: 22,
    allowedEndHour: 2,
    browserPath: 'C:\\Windows\\System32\\powershell.exe',
  });
  assert.equal(cfg.debugPort, 1024);
  assert.equal(cfg.sessionMinutes, 60);
  assert.equal(cfg.stepIntervalSec, 8);
  assert.equal(cfg.browserPath, '');

  // 新增字段默认安全关闭、白名单截断与 API Key 脱敏保留
  assert.equal(DEFAULT_DOUYIN_CONFIG.silentMinimize, false);
  assert.equal(DEFAULT_DOUYIN_CONFIG.audioEnabled, true);
  assert.equal(DEFAULT_DOUYIN_CONFIG.allowForwardVideo, false);
  assert.equal(DEFAULT_DOUYIN_CONFIG.allowSparkGreeting, false);
  assert.equal(DEFAULT_DOUYIN_CONFIG.allowAutoReply, false);
  assert.equal(DEFAULT_DOUYIN_CONFIG.allowPublicComment, false);

  const advCfg = normalizeDouyinConfig({
    silentMinimize: true,
    allowedFriends: '小明, 小红，小明, A, B, C, D, E, F, G, H, I, J',
    dailyForwardLimit: 99,
    dailySparkLimit: 0,
    dailyCommentLimit: 100,
  });
  assert.equal(advCfg.silentMinimize, true);
  assert.equal(advCfg.allowedFriends.length, 10);
  assert.equal(advCfg.dailyForwardLimit, 20);
  assert.equal(advCfg.dailySparkLimit, 1);
  assert.equal(advCfg.dailyCommentLimit, 30);

  // 北京时间跨午夜时段 22:00 ~ 02:59 (UTC+8)
  const bj23 = Date.UTC(2026, 11, 7, 15, 0, 0); // 15:00 UTC = 23:00 BJ
  const bj01 = Date.UTC(2026, 11, 7, 17, 0, 0); // 17:00 UTC = 01:00 BJ
  const bj12 = Date.UTC(2026, 11, 7, 4, 0, 0);  // 04:00 UTC = 12:00 BJ
  assert.equal(isWithinBeijingWindow(cfg, bj23), true);
  assert.equal(isWithinBeijingWindow(cfg, bj01), true);
  assert.equal(isWithinBeijingWindow(cfg, bj12), false);
});

test('douyin-watch manager: 验证码立即停机、到点限时暂停、兴趣沉淀、日报生成与共享记忆联动', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-douyin-test-'));
  try {
    let pausedCount = 0;
    let nextCount = 0;
    let mockCaptcha = false;
    const sharedWrites = [];

    const mockCdp = {
      ensureBrowserReady: async () => ({ ok: true }),
      getRuntimeStatus: async () => ({ connected: true, browserAvailable: true, state: { url: 'https://www.douyin.com' } }),
      play: async () => ({ paused: false }),
      pause: async () => { pausedCount += 1; return { paused: true }; },
      nextVideo: async () => { nextCount += 1; return { url: 'https://www.douyin.com/video/1002' }; },
      search: async () => ({ ok: true, results: [] }),
      openVideo: async () => ({ ok: true }),
      setWindowState: async (mode) => ({ ok: true, windowId: 77, windowState: mode }),
      captureVideoAudio: async ({ seconds = 8 } = {}) => {
        const cacheDir = path.join(tmpDir, 'media-cache');
        fs.mkdirSync(cacheDir, { recursive: true });
        const fp = path.join(cacheDir, 'aud_0123456789abcdef.webm');
        fs.writeFileSync(fp, Buffer.alloc(512, 0x42));
        return {
          ok: true,
          filePath: fp,
          fileName: path.basename(fp),
          mimeType: 'audio/webm',
          bytes: 512,
          durationSec: seconds,
          state: { url: 'https://www.douyin.com/video/7400000000000000001', title: '小猫咪踩奶日常' },
        };
      },
      listChatContacts: async () => ({ ok: true, contacts: ['橘猫阿伟', '路人甲'] }),
      forwardCurrentVideo: async (recipientName) => ({ ok: true, recipient: recipientName, state: { url: 'https://www.douyin.com/video/7400000000000000001' } }),
      sendDirectMessage: async (recipientName) => ({ ok: true, recipient: recipientName, state: { url: 'https://www.douyin.com/video/7400000000000000001' } }),
      postVideoComment: async () => ({ ok: true, state: { canonicalUrl: 'https://www.douyin.com/video/7400000000000000001' } }),
      observeVideo: async () => ({
        ok: true,
        storyboardBase64: 'ZmFrZQ==',
        mimeType: 'image/jpeg',
        frameCount: 6,
        state: {
          url: 'https://www.douyin.com/video/7400000000000000001',
          canonicalUrl: 'https://www.douyin.com/video/7400000000000000001',
          title: '小猫咪踩奶日常',
          author: '橘猫饲养员',
          danmaku: ['太可爱了吧', '想吸猫'],
          captchaDetected: mockCaptcha,
          loginRequired: false,
        },
      }),
    };

    let curCfg = { ...DEFAULT_DOUYIN_CONFIG, allowedStartHour: 0, allowedEndHour: 0, sessionMinutes: 5 };
    const watch = createDouyinWatchManager({
      stateDir: tmpDir,
      cdp: mockCdp,
      getConfig: () => curCfg,
      getRoleName: () => '哈基米',
      decideFn: async () => ({
        action: 'next',
        topic: '萌宠猫咪',
        signal: 'like',
        comment: '这只小橘猫踩奶好治愈',
        worthSharing: true,
      }),
      onShareToMemory: async (summary) => { sharedWrites.push(summary); },
    });

    await watch.startAutonomousWatch(Date.now());
    // 启动后首步运行完毕再验证状态
    await new Promise((r) => setTimeout(r, 40));
    const snap1 = watch.getWatchSnapshot();
    assert.equal(snap1.running, true);
    assert.equal(snap1.stepsDone >= 1, true);
    assert.equal(nextCount >= 1, true);
    assert.equal(snap1.interests[0]?.topic, '萌宠猫咪');
    assert.equal(sharedWrites.length >= 1, true);
    assert.match(sharedWrites[0], /小猫咪踩奶日常/);

    // 遇到验证码必须立即安全停机并暂停视频，绝不尝试绕过
    mockCaptcha = true;
    await watch.runOneWatchStep(Date.now());
    const snapCaptcha = watch.getWatchSnapshot();
    assert.equal(snapCaptcha.running, false);
    assert.match(snapCaptcha.stopReason, /安全验证/);
    assert.ok(pausedCount >= 1);

    // 验证日报文件生成
    const report = watch.generateDailyReport();
    assert.equal(report.ok, true);
    assert.ok(report.count >= 1);
    assert.equal(fs.existsSync(report.path), true);
    assert.match(report.markdown, /小猫咪踩奶日常/);

    // 验证限时到期自动暂停
    mockCaptcha = false;
    await watch.startAutonomousWatch(Date.now());
    await new Promise((r) => setTimeout(r, 40));
    const pausedBefore = pausedCount;
    await watch.runOneWatchStep(Date.now() + 20 * 60_000);
    assert.equal(watch.getWatchSnapshot().running, false);
    assert.ok(pausedCount > pausedBefore);

    // 路由接口回归检查（/api/douyin/status, /api/douyin/config, /api/douyin/agent/observe）
    const cfgObj = { douyin: curCfg };
    const handle = createDouyinRoutes({
      getCfg: () => cfgObj,
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      douyinCdp: mockCdp,
      douyinWatch: watch,
      normalizeDouyinConfig,
      appendActivity: () => {},
      log: () => {},
    });

    let statusResp = null;
    assert.equal(await handle(
      { method: 'GET', headers: {} },
      {},
      new URL('http://127.0.0.1:3120/api/douyin/status'),
      { readBody: async () => ({}), sendJson: (o) => { statusResp = o; } },
    ), true);
    assert.equal(statusResp?.ok, true);

    let agentAttempt = null;
    assert.equal(await handle(
      { method: 'GET', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('http://127.0.0.1:3120/api/douyin/status'),
      { readBody: async () => ({}), sendJson: (o) => { agentAttempt = o; } },
    ), true);
    assert.equal(agentAttempt?.ok, false);

    let obsResp = null;
    assert.equal(await handle(
      { method: 'POST', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('http://127.0.0.1:3120/api/douyin/agent/observe'),
      { readBody: async () => ({ seconds: 3, frames: 6 }), sendJson: (o) => { obsResp = o; } },
    ), true);
    assert.equal(obsResp?.ok, true);
    assert.equal(obsResp?.storyboardBase64, 'ZmFrZQ==');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('douyin audio listening, window bounds & controlled social outbound guardrails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-douyin-adv-'));
  const guardFileRe = /^(?:vid|aud)_[0-9a-f]{12,40}\.(?:mp4|webm|mov|mp3|wav|m4a|ogg|aac)$/i;
  try {
    let uncertainForward = false;
    let curUrl = 'https://www.douyin.com/video/7400000000000000101';
    const mockCdp = {
      ensureBrowserReady: async () => ({ ok: true, windowState: 'minimized' }),
      getRuntimeStatus: async () => ({ connected: true, browserAvailable: true, windowState: 'minimized', state: { url: curUrl, canonicalUrl: curUrl } }),
      getPageState: async () => ({ url: curUrl, canonicalUrl: curUrl, title: '测试视频' }),
      play: async () => ({ ok: true, paused: false, currentTime: 12.4, duration: 90, title: '测试视频' }),
      pause: async () => ({ ok: true, paused: true, currentTime: 12.4, duration: 90, title: '测试视频' }),
      capturePreviewFrame: async () => ({
        ok: true,
        previewBase64: 'cHJldmlld19qcGVn',
        mimeType: 'image/jpeg',
        capturedAt: 1700000000000,
        state: { url: curUrl, canonicalUrl: curUrl, title: '测试视频', paused: false, currentTime: 12.4, duration: 90 },
      }),
      setWindowState: async (mode) => ({ ok: true, windowId: 9, windowState: mode }),
      captureVideoAudio: async ({ seconds = 8 } = {}) => {
        const cacheDir = path.join(tmpDir, 'media-cache');
        fs.mkdirSync(cacheDir, { recursive: true });
        const fileName = 'aud_aabbccddeeff0011.webm';
        const fp = path.join(cacheDir, fileName);
        fs.writeFileSync(fp, Buffer.alloc(1024, 0x1a));
        return {
          ok: true,
          filePath: fp,
          fileName,
          mimeType: 'audio/webm',
          bytes: 1024,
          durationSec: seconds,
          state: { url: curUrl, canonicalUrl: curUrl, title: '测试视频' },
        };
      },
      listChatContacts: async () => ({ ok: true, contacts: ['白名单好友A', '陌生人B'] }),
      forwardCurrentVideo: async (recipientName) => {
        if (uncertainForward) return { ok: false, uncertain: true, reason: 'ambiguous_contact', error: '同名候选冲突' };
        return { ok: true, recipient: recipientName, state: { canonicalUrl: curUrl } };
      },
      sendDirectMessage: async (recipientName) => ({ ok: true, recipient: recipientName, state: { canonicalUrl: curUrl } }),
      postVideoComment: async () => ({ ok: true, state: { canonicalUrl: curUrl } }),
    };

    let curCfg = normalizeDouyinConfig({
      enabled: true,
      silentMinimize: true,
      audioEnabled: true,
      allowedFriends: ['白名单好友A'],
      allowForwardVideo: false,
      dailyForwardLimit: 2,
      allowSparkGreeting: false,
      dailySparkLimit: 2,
      allowPublicComment: false,
      dailyCommentLimit: 2,
    });

    const watch = createDouyinWatchManager({
      stateDir: tmpDir,
      cdp: mockCdp,
      getConfig: () => curCfg,
      getRoleName: () => '哈基米',
    });

    // 1) 录制原生音轨落盘，且文件名严格符合 guard-hook.mjs 命名规范
    const listenRes = await watch.listenCurrentVideo({ seconds: 6 });
    assert.equal(listenRes.ok, true);
    assert.equal(guardFileRe.test(path.basename(listenRes.filePath)), true);

    // 2) 社交开关默认关闭时必须拦截
    assert.equal((await watch.forwardVideoToFriend({ recipientName: '白名单好友A' })).reason, 'switch_off');
    assert.equal((await watch.sendSparkGreeting({ recipientName: '白名单好友A' })).reason, 'switch_off');
    assert.equal((await watch.commentCurrentVideo({ text: '好可爱！' })).reason, 'switch_off');

    // 4) 打开开关后验证白名单、同日火花去重、每视频永久仅评论一次
    curCfg = normalizeDouyinConfig({
      ...curCfg,
      allowForwardVideo: true,
      allowSparkGreeting: true,
      allowPublicComment: true,
    }, curCfg);

    assert.equal((await watch.forwardVideoToFriend({ recipientName: '陌生人B' })).reason, 'not_whitelisted');
    assert.equal((await watch.forwardVideoToFriend({ recipientName: '白名单好友A' })).ok, true);

    const day1 = Date.UTC(2026, 11, 7, 4, 0, 0);
    const day2 = Date.UTC(2026, 11, 8, 4, 0, 0);
    assert.equal((await watch.sendSparkGreeting({ recipientName: '白名单好友A' }, day1)).ok, true);
    assert.equal((await watch.sendSparkGreeting({ recipientName: '白名单好友A' }, day1)).reason, 'duplicate_daily_spark');
    assert.equal((await watch.sendSparkGreeting({ recipientName: '白名单好友A' }, day2)).ok, true);

    assert.equal((await watch.commentCurrentVideo({ text: '猫猫真乖' }, day1)).ok, true);
    // 跨日也不能对同一 videoId 二次评论
    assert.equal((await watch.commentCurrentVideo({ text: '再评一次' }, day2)).reason, 'duplicate_video_comment');

    // 5) 不确定送达触发熔断暂停，解除后才恢复
    uncertainForward = true;
    const failRes = await watch.forwardVideoToFriend({ recipientName: '白名单好友A' }, day2);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.uncertain, true);
    assert.ok(failRes.pausedReason);

    uncertainForward = false;
    assert.equal((await watch.commentCurrentVideo({ text: '新视频评论', videoId: '7400000000000000999' }, day2)).reason, 'circuit_breaker');
    watch.clearOutboundPause();
    assert.equal((await watch.commentCurrentVideo({ text: '新视频评论', videoId: '7400000000000000999' }, day2)).ok, true);

    // 6) 路由脱敏与新动作测试
    const cfgObj = { douyin: curCfg };
    const handle = createDouyinRoutes({
      getCfg: () => cfgObj,
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: (fp, data) => fs.writeFileSync(fp, JSON.stringify(data), 'utf8'),
      douyinCdp: mockCdp,
      douyinWatch: watch,
      normalizeDouyinConfig,
      appendActivity: () => {},
      log: () => {},
    });

    let stResp = null;
    await handle({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/douyin/status'), {
      readBody: async () => ({}),
      sendJson: (o) => { stResp = o; },
    });
    assert.equal(stResp?.ok, true);
    assert.equal(stResp?.config?.silentMinimize, true);

    await handle({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/douyin/config'), {
      readBody: async () => ({ silentMinimize: false }),
      sendJson: () => {},
    });
    assert.equal(cfgObj.douyin.silentMinimize, false);

    let winResp = null;
    await handle({ method: 'POST', headers: { 'x-agent-token': 'tok' } }, {}, new URL('http://127.0.0.1:3120/api/douyin/agent/window'), {
      readBody: async () => ({ mode: 'minimized' }),
      sendJson: (o) => { winResp = o; },
    });
    assert.equal(winResp?.ok, true);
    assert.equal(winResp?.windowState, 'minimized');

    let socResp = null;
    await handle({ method: 'POST', headers: { 'x-agent-token': 'tok' } }, {}, new URL('http://127.0.0.1:3120/api/douyin/agent/social'), {
      readBody: async () => ({ action: 'status' }),
      sendJson: (o) => { socResp = o; },
    });
    assert.equal(socResp?.ok, true);
    assert.deepEqual(socResp?.allowedFriends, ['白名单好友A']);

    // 播放动作自动回传最新单帧预览画面 previewBase64，且支持独立 action=frame
    let playResp = null;
    await handle({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/douyin/action'), {
      readBody: async () => ({ action: 'play' }),
      sendJson: (o) => { playResp = o; },
    });
    assert.equal(playResp?.ok, true);
    assert.equal(playResp?.result?.paused, false);
    assert.equal(playResp?.result?.previewBase64, 'cHJldmlld19qcGVn');

    let frameResp = null;
    await handle({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/douyin/action'), {
      readBody: async () => ({ action: 'frame' }),
      sendJson: (o) => { frameResp = o; },
    });
    assert.equal(frameResp?.ok, true);
    assert.equal(frameResp?.result?.previewBase64, 'cHJldmlld19qcGVn');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('bridge & mcp-onebot-safe Douyin wiring completeness', () => {
  const bridgeSrc = readBridgeSourceTree(process.cwd());
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  const exampleCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf8'));
  assert.match(bridgeSrc, /\/api\/douyin\/agent\//);
  assert.match(bridgeSrc, /douyinWatch\.stopAutonomousWatch/);
  assert.equal(exampleCfg.douyin.silentMinimize, false);
  assert.equal(exampleCfg.douyin.allowForwardVideo, false);
  for (const toolName of [
    'douyin_status',
    'douyin_open',
    'douyin_search',
    'douyin_open_video',
    'douyin_next',
    'douyin_previous',
    'douyin_pause_play',
    'douyin_observe',
    'douyin_watch_control',
    'douyin_listen',
    'douyin_window_mode',
    'douyin_social_status',
    'douyin_forward_video',
    'douyin_comment_video',
    'douyin_reply_dm',
  ]) {
    assert.ok(mcpSrc.includes(`'${toolName}'`), `mcp-onebot-safe.js missing ${toolName}`);
  }
  const cdpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'douyin-cdp.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'console.html'), 'utf8');
  const viewSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'douyin.js'), 'utf8');
  assert.match(cdpSrc, /PICK_ACTIVE_VIDEO_JS/);
  assert.match(cdpSrc, /readUnreadDirectMessages/);
  assert.match(htmlSrc, /id="dyLiveMonitor"/);
  assert.match(htmlSrc, /id="dyActionFeedback"/);
  assert.match(htmlSrc, /id="dyReplyPollIntervalSec"/);
  assert.match(htmlSrc, /id="dyPollChatBtn"/);
  assert.match(viewSrc, /pullDouyinLiveFrame/);
});

test('douyin-watch auto-chat: 开关门控、白名单、日限、指纹去重与巡检启停', async () => {
  const normLow = normalizeDouyinConfig({ replyPollIntervalSec: 3 });
  assert.equal(normLow.replyPollIntervalSec, 15);
  const normHigh = normalizeDouyinConfig({ replyPollIntervalSec: 999 });
  assert.equal(normHigh.replyPollIntervalSec, 180);
  const normDef = normalizeDouyinConfig({});
  assert.equal(normDef.replyPollIntervalSec, 25);
  assert.equal(normDef.allowAutoReply, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-chat-'));
  try {
    let cfgState = {
      enabled: true,
      allowedFriends: ['小明', '游戏搭子群'],
      allowAutoReply: false,
      dailyReplyLimit: 1,
      replyPollIntervalSec: 20,
    };
    const sent = [];
    const incomingHandled = [];
    let unreadBatch = [
      { recipientName: '小明', latestMessage: '晚上打游戏吗', fingerprint: 'fp_001', recentMessages: [{ fromMe: false, text: '晚上打游戏吗' }] },
    ];
    let nextSendOk = { ok: true };

    const manager = createDouyinWatchManager({
      stateDir: tmpDir,
      getConfig: () => cfgState,
      onIncomingChat: async (item) => { incomingHandled.push(item.fingerprint); },
      cdp: {
        readUnreadDirectMessages: async () => ({ ok: true, connected: true, items: unreadBatch }),
        sendDirectMessage: async (name, text) => {
          sent.push({ name, text });
          return nextSendOk;
        },
      },
    });

    // 默认关闭开关时：reply 与 poll 均跳过
    const offReply = await manager.replyDirectMessage({ recipientName: '小明', text: '来呀' });
    assert.equal(offReply.ok, false);
    assert.equal(offReply.reason, 'switch_off');
    const offPoll = await manager.pollChatOnce({ force: false });
    assert.equal(offPoll.skipped, true);
    assert.equal(offPoll.reason, 'switch_off');
    assert.equal(manager.syncChatPoller().running, false);

    // 开启开关后：巡检启动，同指纹不重复触发
    cfgState.allowAutoReply = true;
    assert.equal(manager.syncChatPoller().running, true);
    assert.equal(manager.getWatchSnapshot().chatPoller.running, true);

    const p1 = await manager.pollChatOnce({ force: false });
    assert.equal(p1.ok, true);
    assert.equal(p1.handled, 1);
    assert.deepEqual(incomingHandled, ['fp_001']);

    const p2 = await manager.pollChatOnce({ force: false });
    assert.equal(p2.ok, true);
    assert.equal(p2.handled, 0);
    assert.deepEqual(incomingHandled, ['fp_001']);

    // 白名单拦截 + 正常发送 + 日限拦截
    const nonWl = await manager.replyDirectMessage({ recipientName: '陌生人', text: '哈喽' });
    assert.equal(nonWl.reason, 'not_whitelisted');

    const okSend = await manager.replyDirectMessage({ recipientName: '游戏搭子群', text: '上号啦喵！' });
    assert.equal(okSend.ok, true);
    assert.equal(okSend.ledger.replies, 1);
    assert.equal(sent.length, 1);

    const limitSend = await manager.replyDirectMessage({ recipientName: '小明', text: '第二句' });
    assert.equal(limitSend.reason, 'daily_limit');

    // 结果不确定时触发熔断并自动停止后台巡检
    cfgState.dailyReplyLimit = 5;
    nextSendOk = { ok: false, uncertain: true, error: '会话标题不一致' };
    const failSend = await manager.replyDirectMessage({ recipientName: '小明', text: '测试熔断' });
    assert.equal(failSend.ok, false);
    assert.equal(failSend.paused, true);
    assert.equal(manager.getWatchSnapshot().chatPoller.running, false);

    // 关闭开关清理定时器
    manager.clearOutboundPause();
    cfgState.allowAutoReply = false;
    assert.equal(manager.syncChatPoller().running, false);
    manager.stopChatPoller();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('douyin live-room: 只读看直播 URL 校验、路由接线、护栏拦截与 MCP 注册', async () => {
  assert.deepEqual(
    normalizeLiveRoomUrl('https://live.douyin.com/123456789?enter_from=web'),
    { platform: 'douyin', roomId: '123456789', url: 'https://live.douyin.com/123456789' },
  );
  assert.deepEqual(
    normalizeLiveRoomUrl('https://live.bilibili.com/blanc/223344?liteVersion=true'),
    { platform: 'bilibili', roomId: '223344', url: 'https://live.bilibili.com/223344' },
  );
  assert.equal(normalizeLiveRoomUrl('http://live.douyin.com/123456789'), null);
  assert.equal(normalizeLiveRoomUrl('https://www.bilibili.com/video/BV1xx411c7mD'), null);
  assert.equal(normalizeLiveRoomUrl('https://evil.example.com/123456'), null);

  assert.equal(isAllowedDouyinPageUrl('https://live.douyin.com/123456789'), true);
  assert.equal(isAllowedDouyinPageUrl('https://live.bilibili.com/223344'), true);
  assert.equal(isAllowedDouyinPageUrl('https://www.bilibili.com/'), false);
  assert.equal(isAllowedDouyinPageUrl('https://evil.example.com/live'), false);

  // 路由测试：管理员 open_live 与智能体 /api/douyin/agent/open-live
  const liveUrlsOpened = [];
  const mockRoutes = createDouyinRoutes({
    ROOT: os.tmpdir(),
    getCfg: () => ({ douyin: { enabled: true } }),
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    douyinCdp: {
      openLiveRoom: async ({ url }) => {
        const parsed = normalizeLiveRoomUrl(url);
        if (!parsed) throw new Error('仅支持打开抖音直播或 B 站直播链接');
        liveUrlsOpened.push(parsed.url);
        return {
          ok: true,
          readOnly: true,
          platform: parsed.platform,
          roomId: parsed.roomId,
          url: parsed.url,
          state: { url: parsed.url, isLive: true, livePlatform: parsed.platform, liveRoomId: parsed.roomId, paused: false },
        };
      },
      capturePreviewFrame: async () => ({ previewBase64: 'ZmFrZQ==', mimeType: 'image/jpeg', capturedAt: 1, state: { isLive: true, paused: false } }),
    },
    douyinWatch: {
      getWatchSnapshot: () => ({ running: false }),
    },
  });

  const makeMockIo = (method, pathname, bodyObj = {}) => {
    let statusCode = 0;
    let payload = null;
    const req = { method, headers: {} };
    const url = new URL(`http://127.0.0.1:3120${pathname}`);
    const helpers = {
      readBody: async () => bodyObj,
      sendJson: (data, code = 200) => {
        statusCode = code;
        payload = data;
      },
    };
    return { req, url, helpers, result: () => ({ statusCode, payload }) };
  };

  const adminIo = makeMockIo('POST', '/api/douyin/action', { action: 'open_live', url: 'https://live.bilibili.com/223344?from=share' });
  assert.equal(await mockRoutes(adminIo.req, {}, adminIo.url, adminIo.helpers), true);
  assert.equal(adminIo.result().statusCode, 200);
  assert.equal(adminIo.result().payload.result.readOnly, true);
  assert.equal(adminIo.result().payload.result.previewBase64, 'ZmFrZQ==');

  const agentIo = makeMockIo('POST', '/api/douyin/agent/open-live', { url: 'https://live.douyin.com/123456789' });
  assert.equal(await mockRoutes(agentIo.req, {}, agentIo.url, agentIo.helpers), true);
  assert.equal(agentIo.result().statusCode, 200);
  assert.equal(agentIo.result().payload.platform, 'douyin');
  assert.equal(agentIo.result().payload.roomId, '123456789');

  const badAgentIo = makeMockIo('POST', '/api/douyin/agent/open-live', { url: 'https://evil.example.com/999' });
  assert.equal(await mockRoutes(badAgentIo.req, {}, badAgentIo.url, badAgentIo.helpers), true);
  assert.equal(badAgentIo.result().statusCode, 400);
  assert.deepEqual(liveUrlsOpened, ['https://live.bilibili.com/223344', 'https://live.douyin.com/123456789']);

  // 只读看直播护栏：在 isLive=true 时禁止发表公开评论与转发
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-live-guard-'));
  try {
    let commentCalled = 0;
    const manager = createDouyinWatchManager({
      stateDir: tmpDir,
      getConfig: () => ({
        enabled: true,
        allowPublicComment: true,
        allowForwardVideo: true,
        allowedFriends: ['小明'],
      }),
      cdp: {
        getPageState: async () => ({ url: 'https://live.douyin.com/123456789', isLive: true, livePlatform: 'douyin' }),
        postVideoComment: async () => { commentCalled += 1; return { ok: true }; },
        forwardCurrentVideo: async () => ({ ok: true }),
      },
    });
    const blockedComment = await manager.commentCurrentVideo({ text: '测试弹幕' });
    assert.equal(blockedComment.ok, false);
    assert.equal(blockedComment.blocked, true);
    assert.equal(blockedComment.reason, 'live_readonly');
    assert.equal(commentCalled, 0);

    const blockedForward = await manager.forwardVideoToFriend({ recipientName: '小明' });
    assert.equal(blockedForward.ok, false);
    assert.equal(blockedForward.blocked, true);
    assert.equal(blockedForward.reason, 'live_readonly');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }

  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'console.html'), 'utf8');
  const viewSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'douyin.js'), 'utf8');
  assert.match(mcpSrc, /'douyin_open_live'/);
  assert.match(htmlSrc, /id="dyLiveUrlInput"/);
  assert.match(htmlSrc, /id="dyOpenLiveBtn"/);
  assert.match(viewSrc, /open_live/);
});
