// 抖音专用浏览器控制、限时自主观看、安全防绕过、日报生成与 MCP 接线离线单测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  isAllowedBrowserBinaryPath,
  isAllowedDouyinPageUrl,
  normalizeDouyinVideoUrl,
} from '../src/douyin-cdp.js';
import {
  DEFAULT_DOUYIN_CONFIG,
  createDouyinWatchManager,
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

test('bridge & mcp-onebot-safe Douyin wiring completeness', () => {
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  assert.match(bridgeSrc, /\/api\/douyin\/agent\//);
  assert.match(bridgeSrc, /douyinWatch\.stopAutonomousWatch/);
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
  ]) {
    assert.ok(mcpSrc.includes(`'${toolName}'`), `mcp-onebot-safe.js missing ${toolName}`);
  }
});
