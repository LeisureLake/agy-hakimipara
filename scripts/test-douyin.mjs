import { fileURLToPath as __shimFileUrl } from 'node:url';
import { dirname as __shimDir, resolve as __shimResolve } from 'node:path';
import { installSplitSourceTestShim as __installSplitShim } from './helpers/split-source-test-shim.mjs';
__installSplitShim(__shimResolve(__shimDir(__shimFileUrl(import.meta.url)), '..'));
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
// 抖音专用浏览器控制、限时自主观看、安全防绕过、日报生成与 MCP 接线离线单测。
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';
import {
  DOUYIN_CHAT_POPUP_URL,
  buildDouyinImDomHelpersJs,
  createDouyinCdpController,
  isAllowedBrowserBinaryPath,
  isAllowedDouyinPageUrl,
  isDouyinChatPageUrl,
  normalizeDouyinVideoUrl,
  normalizeLiveRoomUrl,
  selectDouyinCdpTarget,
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

test('douyin-watch: 已关闭时点停止、空闲时退出桥接均不应暂停手动播放的视频', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-idle-stop-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const cfg = { douyin: { enabled: false } };
  let pauses = 0;
  const cdp = { pause: async () => { pauses += 1; } };
  const watch = createDouyinWatchManager({ stateDir, cdp, getConfig: () => cfg.douyin });
  const handle = createDouyinRoutes({ getCfg: () => cfg, douyinCdp: cdp, douyinWatch: watch });
  let response;
  await handle({ method: 'POST', headers: {} }, null, { pathname: '/api/douyin/watch/stop' }, {
    sendJson: (data) => { response = data; },
  });
  assert.equal(response?.ok, true);
  assert.equal(response.watch.running, false);
  assert.equal(response.watch.pauseStatus, 'not_requested');
  assert.equal(pauses, 0);

  cfg.douyin.enabled = true;
  await watch.stopAutonomousWatch('桥接退出');
  assert.equal(pauses, 0);
});

test('douyin-watch: 观看中丢失播放页，停止时不得为暂停重连或新开标签', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-lost-page-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const requests = [];
  const cdp = createDouyinCdpController({
    stateDir,
    fetchImpl: async (url) => {
      const { pathname } = new URL(url);
      requests.push(pathname);
      if (pathname === '/json/version') return { ok: true, json: async () => ({ Browser: 'Mock' }) };
      if (pathname === '/json/list') return { ok: true, json: async () => [] };
      return { ok: false, status: 400 };
    },
  });
  const observation = Promise.withResolvers();
  const watch = createDouyinWatchManager({
    stateDir,
    getConfig: () => ({ enabled: true, allowedStartHour: 0, allowedEndHour: 23 }),
    cdp: {
      ...cdp,
      ensureBrowserReady: async () => ({}),
      play: async () => ({}),
      observeVideo: () => observation.promise,
    },
  });
  assert.equal((await watch.startAutonomousWatch()).running, true);
  const stopped = await watch.stopAutonomousWatch('桥接退出');
  observation.resolve({ state: {} });
  assert.equal(stopped.running, false);
  assert.equal(stopped.pauseStatus, 'unconfirmed');
  assert.deepEqual(requests, []);
});

function createRoundWatch(t, cdp, options = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-round-'));
  const watch = createDouyinWatchManager({
    stateDir,
    getConfig: () => ({ enabled: true, allowedStartHour: 0, allowedEndHour: 23, syncToSharedMemory: true }),
    cdp: { ensureBrowserReady: async () => {}, play: async () => {}, pause: async () => ({ paused: true }),
      observeVideo: () => new Promise(() => {}), ...cdp },
    ...options,
  });
  t.after(async () => {
    await watch.stopAutonomousWatch('测试结束', { pauseBrowser: false });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  return watch;
}

test('douyin-watch: 并发停止分别返回本次结果，迟到的暂停不改写最新状态', async t => {
  for (const restart of [false, true]) {
    const pause = Promise.withResolvers();
    const watch = createRoundWatch(t, { pause: () => pause.promise });
    await watch.startAutonomousWatch();
    const first = watch.stopAutonomousWatch('第一次');
    if (restart) await watch.startAutonomousWatch();
    else assert.equal((await watch.stopAutonomousWatch('第二次')).pauseStatus, 'not_requested');
    pause.resolve({ paused: true });
    const receipt = await first;
    assert.equal(receipt.running, false);
    assert.equal(receipt.stopReason, '第一次');
    assert.equal(receipt.pauseStatus, 'confirmed');
    assert.equal(watch.getWatchSnapshot().running, restart);
    assert.equal(watch.getWatchSnapshot().pauseStatus, 'not_requested');
  }
});

test('douyin-watch: 取消中的旧启动不能代替下一轮执行暂停或报告已启动', async t => {
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  let launches = 0;
  let pauses = 0;
  const watch = createRoundWatch(t, {
    ensureBrowserReady: () => gates[launches++].promise,
    pause: async () => { pauses++; return { paused: true }; },
  });
  const first = watch.startAutonomousWatch();
  await watch.stopAutonomousWatch('取消第一次');
  const second = watch.startAutonomousWatch();
  await watch.stopAutonomousWatch('取消第二次');
  gates[0].resolve();
  const cancelled = await first;
  assert.equal(pauses, 0);
  assert.equal(cancelled.stopReason, '取消第一次');
  gates[1].resolve();
  assert.equal((await second).pauseStatus, 'confirmed');
  assert.equal(pauses, 1);
});

test('douyin-watch: 停止过程中旧观察失败不能覆盖暂停确认，当前轮断线仍停止', async t => {
  for (const stopping of [true, false]) {
    const obs = Promise.withResolvers();
    const pause = Promise.withResolvers();
    const watch = createRoundWatch(t, { observeVideo: () => obs.promise, pause: () => pause.promise });
    await watch.startAutonomousWatch();
    const receipt = stopping && watch.stopAutonomousWatch('手动停止');
    obs.reject(new Error('标签页断开'));
    await new Promise(setImmediate);
    pause.resolve({ paused: true });
    if (stopping) assert.equal((await receipt).pauseStatus, 'confirmed');
    const snap = watch.getWatchSnapshot();
    assert.equal(snap.running, false);
    assert.equal(snap.pauseStatus, stopping ? 'confirmed' : 'not_requested');
    assert.match(snap.stopReason, stopping ? /手动停止/ : /浏览器连接中断/);
  }
});

test('douyin-watch: 换轮后丢弃旧观察、决策、分享和搜索结果，旧步骤不能解锁新步骤', async t => {
  for (const phase of ['断线', '观察', '决策', '分享', '搜索']) {
    const late = Promise.withResolvers();
    const fresh = Promise.withResolvers();
    const obs = { state: { title: '上轮片段' } };
    const actions = [];
    let heldAt;
    const hold = name => { heldAt = name; return late.promise; };
    let calls = 0;
    const watch = createRoundWatch(t, {
      observeVideo: async () => {
        if (++calls > 1) return fresh.promise;
        return phase === '观察' || phase === '断线' ? hold(phase) : obs;
      },
      search: () => hold('搜索'),
      openVideo: async () => actions.push('open'),
      nextVideo: async () => actions.push('next'),
    }, {
      decideFn: async () => phase === '决策' ? hold('决策')
        : { action: phase === '搜索' ? 'search' : 'next', query: '猫咪', worthSharing: phase === '分享' },
      onShareToMemory: () => hold('分享'),
    });
    await watch.startAutonomousWatch();
    await new Promise(setImmediate);
    assert.equal(heldAt, phase);
    await watch.stopAutonomousWatch('切换轮次');
    const before = await watch.startAutonomousWatch();
    if (phase === '断线') late.reject(new Error('旧标签页断开'));
    else late.resolve({ ...obs, action: 'stop', results: [{}] });
    await new Promise(setImmediate);
    const after = watch.getWatchSnapshot();
    assert.equal(after.running, true, phase);
    assert.equal(after.stepsDone, 0, phase);
    assert.equal(after.history.length, before.history.length, phase);
    assert.deepEqual(actions, [], phase);
    assert.equal(calls, 2, phase);
    const duplicate = watch.runOneWatchStep();
    assert.equal(calls, 2, phase);
    await watch.stopAutonomousWatch('结束');
    fresh.resolve({ state: {} });
    await duplicate;
  }
});

test('douyin-watch: 快速重启不叠加决策，不排队、不切片，旧请求结束后下个调度恢复', async t => {
  for (const reject of [false, true]) {
    const old = Promise.withResolvers();
    let requests = 0, skips = 0;
    const watch = createRoundWatch(t, {
      observeVideo: async () => ({ state: { title: '模拟片段' } }),
      nextVideo: async () => { skips++; },
    }, {
      decideFn: async () => ++requests === 1 ? old.promise : { action: 'continue' },
    });
    for (let i = 0; i < 3; i++) {
      if (i) await watch.stopAutonomousWatch('切换');
      await watch.startAutonomousWatch();
      await new Promise(setImmediate);
    }
    assert.equal(requests, 1);
    if (reject) old.reject(new Error('模拟超时'));
    else old.resolve({ action: 'stop' });
    await new Promise(setImmediate);
    assert.equal(watch.getWatchStatus().running, true);
    assert.equal(watch.getWatchSnapshot().stepsDone, 0);
    assert.equal(watch.getWatchSnapshot().history.length, 0);
    assert.equal(skips, 0);
    assert.equal(requests, 1);
    await watch.runOneWatchStep();
    assert.equal(requests, 2);
    assert.equal(watch.getWatchSnapshot().stepsDone, 1);
  }
});

test('douyin-cdp: 自动抓帧在读取状态或截图中断线时跳过，保留其他错误和手动刷新行为', async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-frame-'));
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  let failAt;
  globalThis.WebSocket = class extends EventTarget {
    readyState = 1;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    send(raw) {
      const { id, method } = JSON.parse(raw);
      if (method === failAt) return this.close();
      const reply = failAt === 'error' ? { error: { message: '页面脚本出错' } } : { result: { result: { value: {} } } };
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, ...reply }) }));
    }
  };
  const requests = [];
  const cdp = createDouyinCdpController({ stateDir, fetchImpl: async url => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    const target = { id: 'feed', type: 'page', url: 'https://www.douyin.com/', webSocketDebuggerUrl: 'ws://mock/feed' };
    return { ok: true, json: async () => pathname === '/json/version' ? { Browser: 'Mock' } : [target] };
  } });
  for (const [fault, lite] of [
    ['error', false], ['Runtime.evaluate', false], ['Page.captureScreenshot', false],
    ['Runtime.evaluate', true], ['Page.captureScreenshot', true],
  ]) {
    failAt = null;
    assert.ok((await cdp.getRuntimeStatus()).state);
    requests.length = 0;
    failAt = fault;
    const capture = cdp.capturePreviewFrame({ onlyIfConnected: true, lite });
    if (fault === 'error') await assert.rejects(capture, /页面脚本出错/);
    else assert.deepEqual(await capture, { ok: true, skipped: 'disconnected' });
    assert.deepEqual(requests, []);
  }
  failAt = null;
  assert.ok((await cdp.capturePreviewFrame()).state);
  assert.ok(requests.includes('/json/version'));
});

test('douyin-watch: 初始化失败仅在已取消时返回本次停止结果，不能暂停新一轮', async t => {
  for (const mode of ['失败', '取消', '重启']) {
    const ready = Promise.withResolvers();
    let starts = 0;
    let pauses = 0;
    const watch = createRoundWatch(t, {
      ensureBrowserReady: async () => ++starts === 1 ? ready.promise : {},
      pause: async opts => { assert.equal(opts.onlyIfConnected, true); pauses++; return { paused: true }; },
    });
    const launch = watch.startAutonomousWatch();
    if (mode !== '失败') await watch.stopAutonomousWatch('已取消');
    if (mode === '重启') await watch.startAutonomousWatch();
    ready.reject(new Error('模拟初始化失败'));
    if (mode === '失败') await assert.rejects(launch, /模拟初始化失败/);
    else {
      const receipt = await launch;
      assert.equal(receipt.stopReason, '已取消');
      assert.equal(receipt.pauseStatus, mode === '取消' ? 'confirmed' : 'unconfirmed');
    }
    assert.equal(pauses, mode === '取消' ? 1 : 0);
    assert.equal(watch.getWatchSnapshot().running, mode === '重启');
  }
});

test('douyin-routes: 观看状态只限管理员，只读内存，不探测浏览器或读取历史', async t => {
  const watch = createRoundWatch(t, {});
  let forbiddenReads = 0;
  const unexpected = () => { forbiddenReads++; throw new Error('不应读取'); };
  const route = createDouyinRoutes({
    douyinCdp: { getRuntimeStatus: unexpected },
    douyinWatch: { ...watch, getWatchSnapshot: unexpected },
  });
  async function query(headers = {}) {
    let result;
    const handled = await route({ method: 'GET', headers }, null, { pathname: '/api/douyin/watch/state' }, {
      sendJson: (body, status = 200) => { result = { body, status }; },
    });
    assert.equal(handled, true);
    return result;
  }
  for (const headers of [{ 'x-agent-token': 'fixture' }, { 'x-agent-call': '1' }]) {
    assert.equal((await query(headers)).status, 403);
  }
  const idle = (await query()).body;
  assert.deepEqual(Object.keys(idle).sort(), ['ok', 'watch']);
  assert.deepEqual(Object.keys(idle.watch).sort(), ['epoch', 'remainSec', 'running']);
  assert.equal(idle.watch.running, false);
  await watch.startAutonomousWatch();
  const active = (await query()).body.watch;
  assert.equal(active.running, true);
  assert.ok(active.remainSec > 0 && active.epoch > idle.watch.epoch);
  await watch.stopAutonomousWatch();
  const stopped = (await query()).body.watch;
  assert.ok(stopped.epoch > active.epoch);
  assert.equal(stopped.remainSec, 0);
  assert.equal(forbiddenReads, 0);
});

function loadStopView(api) {
  const button = { addEventListener(_, fn) { this.click = fn; } };
  const start = { addEventListener(_, fn) { this.click = fn; } };
  const feedback = { dataset: {} };
  const ui = {
    dyStartWatchBtn: start, dyStopWatchBtn: button, dyActionFeedback: feedback, dyWatchBadge: {},
    dyLiveFrameImg: {}, dyLiveFrameTime: {}, dyLiveOverlayPill: { dataset: {} },
    dyConnBadge: {}, dyCurrentVideoInfo: {}, navDouyinBadge: {},
    dyRefreshBtn: { addEventListener(_, fn) { this.click = fn; } },
    dyLiveMonitor: { style: {}, addEventListener(_, fn) { this.click = fn; } },
  };
  const ctx = {
    api, window: {}, esc: String, showConsoleToast() {}, setTimeout() {}, clearTimeout() {},
    document: { getElementById: id => ui[id], addEventListener() {} },
  };
  vm.runInNewContext(readConsoleViewSource('douyin'), ctx);
  return { button, start, feedback, ctx, ui };
}

test('douyin-view: 停止后自动预览断线即退，手动刷新仍可请求连接', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-preview-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const requests = [];
  const cdp = createDouyinCdpController({ stateDir, fetchImpl: async (url) => {
    const { pathname } = new URL(url);
    requests.push(pathname);
    if (pathname === '/json/version') return { ok: true, json: async () => ({ Browser: 'Mock' }) };
    if (pathname === '/json/list') return { ok: true, json: async () => [] };
    return { ok: false };
  } });
  const stopped = { running: false, stopReason: '手动停止', pauseStatus: 'unconfirmed' };
  const route = createDouyinRoutes({
    getCfg: () => ({ douyin: { enabled: true } }), douyinCdp: cdp,
    douyinWatch: { stopAutonomousWatch: async () => stopped, getWatchSnapshot: () => stopped,
      getWatchStatus: () => ({ running: false, remainSec: 0, epoch: 1 }) },
  });
  const { button, ctx, ui } = loadStopView(async (pathname, method = 'GET', body) => {
    let result;
    await route({ method, headers: {} }, null, { pathname }, {
      readBody: async () => body, sendJson: value => { result = value; },
    });
    return result;
  });
  ctx.renderDouyinPreviewFrame('YWJj');
  ctx.applyDouyinLiveStateOnly({ hasVideo: true, paused: false, title: '断线前' });
  ui.dyConnBadge.textContent = '已连接';
  await button.click();
  await ctx.runDouyinLiveSyncTick();
  assert.equal(ui.dyLiveFrameImg.hidden, true);
  assert.equal(ui.dyLiveFrameTime.hidden, true);
  assert.doesNotMatch(ui.dyLiveOverlayPill.textContent, /播放中/);
  assert.doesNotMatch(ui.dyConnBadge.textContent, /已连接/);
  assert.equal(ctx.dyHasPreviewFrame, false);
  await ctx.pullDouyinLiveFrame({ silent: true });
  assert.deepEqual(requests, [], '停止、实时预览、自动首帧都不应发现浏览器或新建标签');
  assert.equal(ctx.shouldSyncDouyinLive(), false);
  await ctx.pullDouyinLiveFrame({ silent: false });
  assert.ok(requests.includes('/json/version'));
});

test('douyin-view: 暂停时重复刷新能显示唯一首帧，期间停止则不补拉过期画面', async () => {
  for (const stop of [false, true]) {
    const first = Promise.withResolvers();
    const state = { hasVideo: true, paused: true, title: '暂停片段' };
    const status = { ok: true, runtime: { connected: true, state }, watch: { running: false, epoch: 1 } };
    const frame = { ok: true, result: { state, previewBase64: 'YWJj' } };
    const frames = [];
    const { ctx, ui, button } = loadStopView(async (path, _method, body) => {
      if (!path.endsWith('/action')) return status;
      frames.push(body.onlyIfConnected);
      return frames.length === 1 ? first.promise : frame;
    });
    ctx.renderDouyinStatus(status);
    await ui.dyRefreshBtn.click();
    await ui.dyRefreshBtn.click();
    if (stop) await button.click();
    first.resolve(frame);
    await new Promise(setImmediate);
    assert.equal(ctx.dyHasPreviewFrame, !stop);
    assert.ok(frames.length <= (stop ? 1 : 2) && frames.every(Boolean));
    assert.equal(ctx.shouldSyncDouyinLive(), false);
  }
});

test('douyin-view: 断线后手动刷新成功恢复连接显示，自动预览跟随实际播放状态', async () => {
  const { ctx, ui } = loadStopView(async (_path, _method, body) => ({
    ok: true, result: { state: { title: '当前视频', hasVideo: true, paused: body.onlyIfConnected } },
  }));
  ui.dyConnBadge.textContent = '未连接';
  await ctx.pullDouyinLiveFrame({ silent: false });
  assert.match(ui.dyConnBadge.textContent, /已连接/);
  assert.equal(ctx.shouldSyncDouyinLive(), true);
  await ctx.runDouyinLiveSyncTick();
  assert.equal(ctx.shouldSyncDouyinLive(), false);
  assert.match(ui.dyLiveOverlayPill.textContent, /已暂停/);
});

test('douyin-view: 仅凭本次停止回执显示暂停，断线、旧版和出错时不误报', async () => {
  let result;
  const { button, feedback } = loadStopView(async () => result);
  for (const [pauseStatus, expected] of [
    ['unconfirmed', /未确认/], [undefined, /未确认/], ['not_requested', /未请求暂停/], ['confirmed', /视频已暂停/],
  ]) {
    result = { ok: true, watch: { running: false, stopReason: '停止', pauseStatus, lastState: { paused: true } } };
    await button.click();
    assert.match(feedback.textContent, expected);
  }
  result = { ok: false, error: '模拟错误' };
  await button.click();
  assert.equal(feedback.dataset.tone, 'err');
  assert.equal(button.disabled, false);
});

test('douyin-view: 已取消的启动不刷新浏览器状态，停止只做一次内存核对', async () => {
  const stopped = { ok: true, watch: { running: false, stopReason: '取消', pauseStatus: 'unconfirmed' } };
  const gate = Promise.withResolvers();
  const paths = [];
  const { button, start, feedback } = loadStopView(async (path) => {
    paths.push(path);
    return path.endsWith('/start') ? gate.promise : stopped;
  });
  const starting = start.click();
  await button.click();
  gate.resolve(stopped);
  await starting;
  assert.match(feedback.textContent, /未确认/);
  assert.deepEqual(paths, ['/api/douyin/watch/start', '/api/douyin/watch/stop', '/api/douyin/watch/state']);
});

test('douyin-view: 旧停止回包不能覆盖新启动，旧启动回包也不能在停止后刷新状态', async () => {
  for (const stopFirst of [true, false]) {
    const gate = Promise.withResolvers();
    const running = { ok: true, watch: { running: true }, runtime: { connected: true, state: { paused: false } } };
    const stopped = { ok: true, watch: { running: false, pauseStatus: 'confirmed', stopReason: '停止' } };
    let reads = 0;
    const { button, start, feedback, ui } = loadStopView(async path => {
      if (path.endsWith('/status')) { reads++; return running; }
      if (path.endsWith('/state')) return { ok: true, watch: { running: false, epoch: 1, remainSec: 0 } };
      if (path.endsWith('/stop')) return stopFirst ? gate.promise : stopped;
      return stopFirst ? running : gate.promise;
    });
    const first = (stopFirst ? button : start).click();
    await (stopFirst ? start : button).click();
    gate.resolve(stopFirst ? stopped : running);
    await first;
    assert.equal(reads, stopFirst ? 1 : 0);
    assert.match(ui.dyWatchBadge.textContent, stopFirst ? /观看中/ : /已停止/);
    assert.match(feedback.textContent, stopFirst ? /已启动/ : /已停止/);
    assert.ok(!button.disabled && !start.disabled);
  }
});

test('douyin-view: 单次暂停确认不能覆盖当前片名、进度及恢复播放后的实时状态', async () => {
  const gate = Promise.withResolvers();
  const { button, ctx, ui, feedback } = loadStopView(() => gate.promise);
  const stopping = button.click();
  ctx.applyDouyinLiveStateOnly({ title: '当前视频', hasVideo: true, paused: false, currentTime: 42 });
  gate.resolve({ ok: true, watch: { running: false, stopReason: '停止', pauseStatus: 'confirmed',
    lastState: { title: '上一条', paused: true, currentTime: 5 } } });
  await stopping;
  assert.match(feedback.textContent, /已暂停/);
  assert.match(ui.dyCurrentVideoInfo.innerHTML, /当前视频/);
  assert.match(ui.dyLiveOverlayPill.textContent, /播放中.*00:42/);
  assert.equal(ctx.shouldSyncDouyinLive(), true);
});

test('douyin-view: 停止前发出的旧帧不能覆盖停止后的实时状态', async () => {
  const gate = Promise.withResolvers();
  const { button, ctx, ui } = loadStopView(async path => path.endsWith('/action')
    ? gate.promise : { ok: true, watch: { running: false, stopReason: '停止', pauseStatus: 'confirmed' } });
  ctx.applyDouyinLiveStateOnly({ hasVideo: true, paused: false });
  const frame = ctx.runDouyinLiveSyncTick();
  await button.click();
  ctx.applyDouyinLiveStateOnly({ hasVideo: true, paused: true, title: '当前视频' });
  gate.resolve({ ok: true, result: { previewBase64: 'YWJj', state: { hasVideo: true, paused: false, title: '旧帧' } } });
  await frame;
  assert.equal(ctx.shouldSyncDouyinLive(), false);
  assert.equal(ctx.dyHasPreviewFrame, false);
  assert.match(ui.dyCurrentVideoInfo.innerHTML, /当前视频/);
});

test('douyin-view: MCP 在停止回包前重新启动，关预览也能校正当前轮次', async t => {
  const pause = Promise.withResolvers();
  const watch = createRoundWatch(t, { pause: () => pause.promise });
  const calls = [];
  const route = createDouyinRoutes({
    getCfg: () => ({ douyin: { enabled: true } }), douyinWatch: watch,
    resolveAgentTokenIdentity: () => ({ valid: true, kind: 'qq-owner' }),
  });
  async function api(pathname, method = 'GET', body = {}) {
    calls.push(pathname);
    const headers = pathname.endsWith('/agent/watch') ? { 'x-agent-token': 'fixture' } : {};
    let value;
    await route({ method, headers }, null, { pathname }, {
      readBody: async () => body, sendJson: out => { value = out; },
    });
    return value;
  }
  const { ui, button, feedback } = loadStopView(api);
  ui.dyAutoLiveFrame = { checked: false };
  await watch.startAutonomousWatch();
  const stopping = button.click();
  await new Promise(setImmediate);
  assert.equal((await api('/api/douyin/agent/watch', 'POST', { action: 'start' })).watch.running, true);
  pause.resolve({ paused: true });
  await stopping;
  assert.deepEqual(calls, ['/api/douyin/watch/stop', '/api/douyin/agent/watch', '/api/douyin/watch/state']);
  assert.match(ui.dyWatchBadge.textContent, /观看中/);
  assert.equal(ui.navDouyinBadge.textContent, '刷片中');
  assert.match(feedback.textContent, /已暂停/);
  assert.match(feedback.textContent, /观看中/);
});

test('douyin-view: 核对和预览乱序返回时优先使用较新轮次，核对失败不推断已停止', async () => {
  for (const mode of ['较新预览', '较旧预览', '失败']) {
    const check = Promise.withResolvers();
    const frame = Promise.withResolvers();
    const { button, ui, ctx } = loadStopView(async path => {
      if (path.endsWith('/stop')) return { ok: true, watch: { running: false, stopReason: '已停止', pauseStatus: 'confirmed' } };
      if (path.endsWith('/state')) return check.promise;
      if (path.endsWith('/action')) return frame.promise;
      throw new Error('不应探测浏览器');
    });
    const stopped = { running: false, epoch: 2, remainSec: 0 };
    const active = { running: true, epoch: 3, remainSec: 120 };
    const stopping = button.click();
    await new Promise(setImmediate);
    if (mode === '失败') {
      check.resolve({ ok: false });
      await stopping;
      assert.match(ui.dyWatchBadge.textContent, /未确认/);
      assert.equal(ui.navDouyinBadge.textContent, '待确认');
      continue;
    }
    const capture = ctx.pullDouyinLiveFrame();
    const newer = mode === '较新预览';
    const finishFrame = () => frame.resolve({ ok: true, watch: newer ? active : stopped,
      result: { state: { hasVideo: true, paused: false }, previewBase64: 'YWJj' } });
    if (newer) { finishFrame(); await capture; }
    check.resolve({ ok: true, watch: newer ? stopped : active });
    await stopping;
    if (!newer) { finishFrame(); await capture; }
    assert.match(ui.dyWatchBadge.textContent, /观看中/);
    assert.equal(ui.navDouyinBadge.textContent, '刷片中');
    assert.equal(ctx.dyHasPreviewFrame, newer);
  }
});

test('douyin-view: 本机核对迟于下一次启动返回时不得覆盖新状态', async () => {
  const check = Promise.withResolvers();
  const { button, start, feedback, ui } = loadStopView(async path => {
    if (path.endsWith('/stop')) return { ok: true, watch: { running: false, stopReason: '手动停止' } };
    if (path.endsWith('/state')) return check.promise;
    return { ok: true, watch: { running: true, remainSec: 60 } };
  });
  const stopping = button.click();
  await new Promise(setImmediate);
  await start.click();
  check.resolve({ ok: true, watch: { running: false, epoch: 1, remainSec: 0 } });
  await stopping;
  assert.match(ui.dyWatchBadge.textContent, /观看中/);
  assert.match(feedback.textContent, /已启动/);
});

const stopReceipt = { ok: true, watch: { running: false, stopReason: '停止', pauseStatus: 'confirmed' } };

test('douyin-view: 先交付停止回执并恢复按钮，核对超时后忽略迟到的结果', async () => {
  const check = Promise.withResolvers();
  const { ctx, button, ui, feedback } = loadStopView(path => path.endsWith('/stop') ? stopReceipt : check.promise);
  let expire;
  ctx.setTimeout = (fn, ms) => { if (ms <= 2000) expire = fn; };
  const stopping = button.click();
  await new Promise(setImmediate);
  assert.match(feedback.textContent || '', /停止时视频已暂停/);
  assert.equal(button.disabled, false);
  assert.equal(ui.navDouyinBadge.textContent, '待确认');
  assert.ok(expire);
  expire();
  await stopping;
  check.resolve({ ok: true, watch: { running: true, epoch: 3, remainSec: 30 } });
  await new Promise(setImmediate);
  assert.match(ui.dyWatchBadge.textContent, /未确认/);
});

test('douyin-view: 核对失败不采信停止生效前已显示的运行帧', async () => {
  const stop = Promise.withResolvers();
  const { ctx, button, ui, feedback } = loadStopView(async path => {
    if (path.endsWith('/stop')) return stop.promise;
    if (path.endsWith('/state')) throw new Error('核对失败');
    return { ok: true, watch: { running: true, epoch: 1, remainSec: 10 },
      result: { state: { hasVideo: true, paused: true } } };
  });
  const stopping = button.click();
  await ctx.pullDouyinLiveFrame();
  assert.match(ui.dyWatchBadge.textContent, /观看中/);
  stop.resolve(stopReceipt);
  await stopping;
  assert.equal(ui.navDouyinBadge.textContent, '待确认');
  assert.doesNotMatch(feedback.textContent, /新一轮/);
});

test('douyin-view: 迟到的完整刷新不能覆盖停止后核对到的新轮次', async () => {
  for (const beforeReceipt of [true, false]) {
    const stop = Promise.withResolvers(), check = Promise.withResolvers(), status = Promise.withResolvers();
    const { ctx, button, ui } = loadStopView(path => {
      if (path.endsWith('/stop')) return stop.promise;
      if (path.endsWith('/state')) return check.promise;
      return status.promise;
    });
    ui.dyAutoLiveFrame = { checked: false };
    const stopping = button.click();
    if (!beforeReceipt) { stop.resolve(stopReceipt); await new Promise(setImmediate); }
    const refresh = ctx.refreshDouyinAdmin();
    if (beforeReceipt) stop.resolve(stopReceipt);
    check.resolve({ ok: true, watch: { running: true, epoch: 3, remainSec: 30 } });
    await stopping;
    assert.match(ui.dyWatchBadge.textContent, /观看中/);
    status.resolve({ ok: true, watch: { running: false, epoch: 2, remainSec: 0 } });
    await refresh;
    assert.match(ui.dyWatchBadge.textContent, /观看中/);
    assert.equal(ui.navDouyinBadge.textContent, '刷片中');
  }
});

test('douyin-view: 保存期间收到新预览时回填已保存的配置，保留新画面和观看状态', async () => {
  const saved = Promise.withResolvers();
  const { ctx, ui } = loadStopView(async path => {
    if (path.endsWith('/config')) return saved.promise;
    return { ok: true, watch: { running: true, epoch: 3, remainSec: 30 },
      result: { state: { hasVideo: true, paused: false }, previewBase64: 'YWJj' } };
  });
  ui.dySessionMinutes = {};
  ui.dyDailyCommentLimit = {};
  ui.dyAllowPublicComment = {};
  ctx.renderDouyinStatus({ config: { allowPublicComment: true }, watch: { running: false, epoch: 2 } });
  ui.dySessionMinutes.value = '100';
  ui.dyDailyCommentLimit.value = '0';
  const saving = ctx.saveDouyinConfig();
  await ctx.pullDouyinLiveFrame();
  saved.resolve({ ok: true, config: { sessionMinutes: 60, dailyCommentLimit: 1, allowPublicComment: true },
    watch: { running: false }, runtime: { connected: false } });
  await saving;
  assert.equal(ui.dySessionMinutes.value, '60');
  assert.equal(ui.dyDailyCommentLimit.value, '1');
  assert.equal(ui.dyAllowPublicComment.checked, true);
  assert.match(ui.dyWatchBadge.textContent, /观看中/);
  assert.equal(ui.dyLiveFrameImg.hidden, false);
});

for (const order of ['顺序', '倒序', '新请求失败']) {
  test(`douyin-view: 两个按钮交错保存时，只有最后一次请求能回填表单和提示（${order}）`, async () => {
    const first = Promise.withResolvers(), last = Promise.withResolvers();
    const { ctx, ui, feedback } = loadStopView((_path, _method, body) =>
      body.sessionMinutes === 10 ? first.promise : last.promise);
    const settings = {}, social = {};
    ui.dySessionMinutes = { value: '10' };
    const firstSave = ctx.saveDouyinConfig(settings);
    ui.dySessionMinutes.value = '100';
    const lastSave = ctx.saveDouyinConfig(social);
    const old = { ok: true, config: { sessionMinutes: 10 } };
    if (order === '顺序') {
      first.resolve(old);
      await firstSave;
      assert.equal(ui.dySessionMinutes.value, '100');
    }
    const failed = order === '新请求失败';
    last.resolve(failed ? { ok: false, error: '模拟失败' } : { ok: true, config: { sessionMinutes: 60 } });
    await lastSave;
    if (order !== '顺序') { first.resolve(old); await firstSave; }
    assert.equal(feedback.dataset.tone, failed ? 'err' : 'ok');
    assert.equal(ui.dySessionMinutes.value, failed ? '100' : '60');
    assert.ok(!settings.disabled && !social.disabled);
  });
}

test('douyin-view: 停止后旧画面只作上次采样，手动刷新后恢复点按切换', async () => {
  const actions = [];
  const { ctx, button, ui } = loadStopView(async (path, _, body) => {
    if (path.endsWith('/stop')) return stopReceipt;
    if (path.endsWith('/state')) return { ok: true, watch: { running: false, epoch: 2, remainSec: 0 } };
    if (path.endsWith('/action')) actions.push(body.action);
    return { ok: true, result: { state: { hasVideo: true, paused: false } } };
  });
  ctx.renderDouyinPreviewFrame('YWJj');
  ctx.applyDouyinLiveStateOnly({ hasVideo: true, paused: true });
  await button.click();
  await ctx.runDouyinLiveSyncTick();
  ui.dyLiveMonitor.click();
  assert.deepEqual(actions, []);
  assert.match(ui.dyLiveOverlayPill.textContent, /上次采样/);
  // 浏览器仍在，但连接探测可能没有读到播放器。
  ctx.renderDouyinStatus({ runtime: { connected: true, state: null } });
  ui.dyLiveMonitor.click();
  assert.deepEqual(actions, []);
  await ctx.pullDouyinLiveFrame({ silent: false });
  assert.doesNotMatch(ui.dyLiveOverlayPill.textContent, /上次采样/);
  ui.dyLiveMonitor.click();
  assert.deepEqual(actions, ['frame', 'pause']);
  await new Promise(setImmediate);
});

test('douyin-view: 桥接重启后完整状态刷新可重新接受从零开始的轮次', async () => {
  const state = { title: '当前视频', paused: false, hasVideo: true };
  let epoch = 9;
  const { ctx, ui } = loadStopView(async path => {
    const watch = { running: epoch > 0, epoch, remainSec: 60 };
    if (path.endsWith('/status')) return { ok: true, watch, runtime: { connected: true, state } };
    return { ok: true, watch, result: { state, previewBase64: 'YWJj' } };
  });
  await ctx.pullDouyinLiveFrame();
  epoch = 0;
  await ctx.refreshDouyinAdmin();
  epoch = 1;
  await ctx.pullDouyinLiveFrame();
  assert.match(ui.dyWatchBadge.textContent, /观看中/);
});

test('douyin-watch: 启动等待 ensureBrowserReady 或 play 期间收到停止请求时必须取消启动并暂停已开始的播放', async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-cancel-start-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  let playGate = Promise.withResolvers();
  let readyGate = Promise.withResolvers();
  let playCalls = 0;
  const pauseOpts = [];
  let observeCalls = 0;
  const watch = createDouyinWatchManager({
    stateDir,
    getConfig: () => ({ enabled: true, allowedStartHour: 0, allowedEndHour: 23 }),
    cdp: {
      ensureBrowserReady: () => readyGate.promise,
      play: () => { playCalls += 1; return playGate.promise; },
      pause: async (opts) => { pauseOpts.push(opts); },
      observeVideo: async () => { observeCalls += 1; return { state: {} }; },
    },
  });

  // 1) ensureBrowserReady 阶段取消：不得继续调用 play 或进入 running
  const start1 = watch.startAutonomousWatch();
  await watch.stopAutonomousWatch('启动中手动取消');
  readyGate.resolve({});
  const snap1 = await start1;
  assert.equal(snap1.running, false);
  assert.equal(snap1.pauseStatus, 'unconfirmed');
  assert.equal(snap1.stopReason, '启动中手动取消');
  assert.equal(playCalls, 0);
  assert.equal(observeCalls, 0);
  assert.equal(pauseOpts.length, 1);
  assert.equal(pauseOpts[0]?.onlyIfConnected, true);

  // 2) play 阶段取消：play 完成后必须触发 onlyIfConnected 暂停且不进入 running
  readyGate = Promise.withResolvers();
  playGate = Promise.withResolvers();
  readyGate.resolve({});
  const start2 = watch.startAutonomousWatch();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(playCalls, 1);
  await watch.stopAutonomousWatch('播放拉起中取消');
  playGate.resolve({});
  const snap2 = await start2;
  assert.equal(snap2.running, false);
  assert.equal(observeCalls, 0);
  assert.equal(pauseOpts.length, 2);
  assert.equal(pauseOpts[1]?.onlyIfConnected, true);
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
    assert.equal(snapCaptcha.pauseStatus, 'confirmed');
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
    const pausedAfterTimeout = pausedCount;
    await watch.stopAutonomousWatch('桥接退出');
    assert.equal(pausedCount, pausedAfterTimeout, '到期后再次停止不应重复暂停');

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
  const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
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
  const htmlSrc = assembleConsoleTemplate(path.join(process.cwd(), 'public', 'console.html'));
  const viewSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'douyin.js'), 'utf8');
  assert.match(mcpSrc, /'douyin_open_live'/);
  assert.match(htmlSrc, /id="dyLiveUrlInput"/);
  assert.match(htmlSrc, /id="dyOpenLiveBtn"/);
  assert.match(viewSrc, /open_live/);
});

test('douyin /chat?isPopup=1 target routing: 视频流标签页与独立私信弹窗双会话互不抢占', () => {
  const dyHome = ['ht' + 'tps:', '', 'www.douyin.com', '?recommend=1'].join('/');
  const dyChat = DOUYIN_CHAT_POPUP_URL;
  assert.equal(isDouyinChatPageUrl(dyChat), true);
  assert.equal(isDouyinChatPageUrl(['ht' + 'tps:', '', 'www.douyin.com', 'chat'].join('/')), true);
  assert.equal(isDouyinChatPageUrl(dyHome), false);
  assert.equal(isDouyinChatPageUrl('about:blank'), false);

  const wsProp = `${'webSocket'}${'DebuggerUrl'}`;
  const targetsChatFirst = [
    { id: 'tab_chat', type: 'page', url: dyChat, [wsProp]: 'ws://mock/chat' },
    { id: 'tab_feed', type: 'page', url: dyHome, [wsProp]: 'ws://mock/feed' },
  ];
  assert.equal(selectDouyinCdpTarget(targetsChatFirst, { role: 'media' })?.id, 'tab_feed');
  assert.equal(selectDouyinCdpTarget(targetsChatFirst, { role: 'chat' })?.id, 'tab_chat');

  const targetsOnlyChat = [
    { id: 'tab_chat', type: 'page', url: dyChat, [wsProp]: 'ws://mock/chat' },
  ];
  assert.equal(selectDouyinCdpTarget(targetsOnlyChat, { role: 'media', allowChatFallback: false }), null);
  assert.equal(selectDouyinCdpTarget(targetsOnlyChat, { role: 'media', allowChatFallback: true })?.id, 'tab_chat');
  assert.equal(selectDouyinCdpTarget(targetsOnlyChat, { role: 'chat' })?.id, 'tab_chat');
});

function createMockImElement({
  tagName = 'DIV',
  attrs = {},
  rect = { left: 0, top: 0, width: 120, height: 32 },
  text = '',
  style = {},
  fiberProps = null,
  children = [],
  onClick = null,
} = {}) {
  const fullRect = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.right ?? (rect.left + rect.width),
    bottom: rect.bottom ?? (rect.top + rect.height),
  };
  const el = {
    tagName: String(tagName).toUpperCase(),
    className: attrs.class || '',
    disabled: Boolean(attrs.disabled),
    isContentEditable: attrs.contenteditable === 'true' || attrs.contenteditable === 'plaintext-only',
    _attrs: { ...attrs },
    _style: { display: 'block', visibility: 'visible', opacity: '1', ...style },
    _text: text,
    value: attrs.value ?? '',
    parentElement: null,
    ownerDocument: null,
    children: [],
    get innerText() {
      if (this.children.length === 0) return this._text;
      return [this._text, ...this.children.map((c) => c.innerText)].filter(Boolean).join('\n');
    },
    set innerText(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    get textContent() {
      return this.innerText;
    },
    set textContent(v) {
      this.innerText = v;
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k);
    },
    getBoundingClientRect() {
      return { ...fullRect };
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    cloneNode(deep = false) {
      const clonedChildren = deep ? this.children.map((c) => c.cloneNode(true)) : [];
      return createMockImElement({
        tagName: this.tagName,
        attrs: { ...this._attrs, class: this.className, value: this.value },
        rect: fullRect,
        text: this._text,
        style: { ...this._style },
        children: clonedChildren,
      });
    },
    click() {
      if (typeof onClick === 'function') onClick(this);
    },
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    },
    dispatchEvent() {
      return true;
    },
    closest(selStr) {
      let cur = this;
      while (cur) {
        if (matchesCompoundSelectorList(cur, selStr)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selStr) {
      const acc = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchesCompoundSelectorList(ch, selStr)) acc.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return acc;
    },
    querySelector(selStr) {
      return this.querySelectorAll(selStr)[0] || null;
    },
  };
  if (fiberProps) {
    el.__reactProps$dy2026 = fiberProps;
  }
  for (const ch of children) {
    ch.parentElement = el;
    el.children.push(ch);
  }
  return el;
}

function splitSelectorList(selStr) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(selStr || '')) {
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function matchesSingleSimpleSelector(el, rawSimple) {
  let s = rawSimple.trim();
  if (!s) return false;
  const notMatches = [...s.matchAll(/:not\(([^)]+)\)/g)];
  for (const nm of notMatches) {
    if (matchesSingleSimpleSelector(el, nm[1])) return false;
  }
  s = s.replace(/:not\([^)]+\)/g, '').trim();
  if (!s) return true;

  const attrRe = /\[([a-zA-Z0-9_-]+)(?:([*^$]?=)"([^"]*)")?\]/g;
  let am;
  while ((am = attrRe.exec(s)) !== null) {
    const [, attrName, op, want] = am;
    const actual = attrName === 'class' ? String(el.className || '') : el.getAttribute(attrName);
    if (!op) {
      if (actual === null) return false;
    } else if (actual === null) {
      return false;
    } else if (op === '=' && actual !== want) {
      return false;
    } else if (op === '*=' && !String(actual).includes(want)) {
      return false;
    }
  }
  const rest = s.replace(attrRe, '').trim();
  if (!rest) return true;
  if (rest.startsWith('.')) {
    const cls = rest.slice(1);
    return String(el.className || '').split(/\s+/).includes(cls);
  }
  if (rest.startsWith('#')) {
    return el.getAttribute('id') === rest.slice(1);
  }
  return el.tagName.toLowerCase() === rest.toLowerCase();
}

function matchesCompoundSelector(el, sel) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of sel.trim()) {
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) { parts.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  if (!parts.length) return false;
  if (!matchesSingleSimpleSelector(el, parts[parts.length - 1])) return false;
  let anc = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (anc && !matchesSingleSimpleSelector(anc, parts[i])) {
      anc = anc.parentElement;
    }
    if (!anc) return false;
    anc = anc.parentElement;
  }
  return true;
}

function matchesCompoundSelectorList(el, selStr) {
  return splitSelectorList(selStr).some((s) => matchesCompoundSelector(el, s));
}

test('douyin-im-dom: 新版驼峰类名 + data-e2e 选择器、Semi 头像徽标防误判、右栏宽消息 fromMe 与 Slate 占位符过滤', async () => {
  const convRowCls = ['conversation', 'ConversationItemwrapper'].join('');
  const convTitleCls = ['conversation', 'ConversationItemtitle'].join('');
  const uidPrefix = ['MS4wLj', 'ABAAAA'].join('');
  const rowReadWithSemiAvatar = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls },
    rect: { left: 0, top: 60, width: 296, height: 68 },
    fiberProps: { conversationId: '0:1:100:201', peerSecUid: `${uidPrefix}_read_friend_0001` },
    children: [
      createMockImElement({
        tagName: 'SPAN',
        attrs: { class: 'semi-badge avatarWrap' },
        rect: { left: 12, top: 72, width: 44, height: 44 },
        children: [
          createMockImElement({ tagName: 'IMG', attrs: { class: 'avatarImg' }, rect: { left: 12, top: 72, width: 44, height: 44 } }),
        ],
      }),
      createMockImElement({
        attrs: { class: convTitleCls },
        rect: { left: 68, top: 74, width: 140, height: 22 },
        text: '已读老友',
      }),
    ],
  });

  const rowUnreadFriend = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls },
    rect: { left: 0, top: 130, width: 296, height: 68 },
    fiberProps: { conversationId: '0:1:100:202', secUid: `${uidPrefix}_unread_friend_02` },
    children: [
      createMockImElement({
        attrs: { class: convTitleCls },
        rect: { left: 68, top: 144, width: 140, height: 22 },
        text: '小橘猫',
      }),
      createMockImElement({
        tagName: 'SUP',
        attrs: { class: 'semi-badge-count unreadBadge' },
        rect: { left: 262, top: 146, width: 18, height: 18 },
        text: '2',
      }),
    ],
  });

  const rowUnreadGroupDot = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls },
    rect: { left: 0, top: 200, width: 296, height: 68 },
    fiberProps: { conversationId: '0:2:900800' },
    children: [
      createMockImElement({
        attrs: { class: convTitleCls },
        rect: { left: 68, top: 214, width: 160, height: 22 },
        text: '喵星车队群 (8)',
      }),
      createMockImElement({
        tagName: 'SPAN',
        attrs: { class: 'convUnreadDot' },
        rect: { left: 268, top: 218, width: 8, height: 8 },
        text: '',
      }),
    ],
  });

  // 右侧消息区 x=300..960：己方消息靠右 (row-reverse)，对方长消息虽跨过全窗口中线 480 (x=352..748) 但在右栏内仍靠左！
  const selfMsgRow = createMockImElement({
    attrs: { class: 'msgRowWrapper_f1' },
    rect: { left: 310, top: 120, width: 630, height: 48 },
    style: { flexDirection: 'row-reverse' },
    children: [
      createMockImElement({
        attrs: { 'data-e2e': 'msg-item-content', class: 'msgItemContent_g1' },
        rect: { left: 720, top: 124, width: 170, height: 36 },
        text: '在吗？刚看到一个好玩的猫片',
      }),
    ],
  });
  const widePeerMsgRow = createMockImElement({
    attrs: { class: 'msgRowWrapper_f1' },
    rect: { left: 310, top: 180, width: 630, height: 64 },
    style: { flexDirection: 'row' },
    children: [
      createMockImElement({ tagName: 'IMG', attrs: { class: 'peerAvatar_h1' }, rect: { left: 314, top: 184, width: 32, height: 32 } }),
      createMockImElement({
        attrs: { 'data-e2e': 'msg-item-content', class: 'msgItemContent_g1' },
        rect: { left: 354, top: 184, width: 396, height: 52 },
        text: '在的在的！我刚扫码登录完电脑端，快发给我看看是什么神仙小猫咪！',
      }),
    ],
  });

  const slateInput = createMockImElement({
    attrs: { 'data-e2e': 'msg-input', contenteditable: 'true', class: 'msgInputEditor_i1' },
    rect: { left: 320, top: 520, width: 540, height: 56 },
    children: [
      createMockImElement({
        tagName: 'SPAN',
        attrs: { 'data-slate-placeholder': 'true', contenteditable: 'false', class: 'slatePlaceholder' },
        rect: { left: 324, top: 528, width: 120, height: 20 },
        text: '发送消息...',
      }),
    ],
  });

  const chatHeader = createMockImElement({
    attrs: { class: 'chatHeaderTitle_j1' },
    rect: { left: 330, top: 16, width: 220, height: 26 },
    text: '小橘猫',
  });

  const bodyEl = createMockImElement({
    tagName: 'BODY',
    rect: { left: 0, top: 0, width: 960, height: 640 },
    children: [rowReadWithSemiAvatar, rowUnreadFriend, rowUnreadGroupDot, chatHeader, selfMsgRow, widePeerMsgRow, slateInput],
  });

  const doc = {
    title: '抖音私信',
    body: bodyEl,
    documentElement: bodyEl,
    activeElement: null,
    defaultView: {
      innerWidth: 960,
      innerHeight: 640,
      getComputedStyle: (el) => el?._style || {},
      getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    },
    createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    querySelectorAll: (s) => bodyEl.querySelectorAll(s),
    querySelector: (s) => bodyEl.querySelector(s),
  };
  const attachDoc = (node) => {
    node.ownerDocument = doc;
    for (const c of node.children) attachDoc(c);
  };
  attachDoc(bodyEl);

  const sandbox = {
    document: doc,
    window: doc.defaultView,
    innerWidth: 960,
    innerHeight: 640,
    location: { href: DOUYIN_CHAT_POPUP_URL, hostname: 'www.douyin.com', pathname: '/chat' },
    getComputedStyle: doc.defaultView.getComputedStyle,
    setTimeout,
    clearTimeout,
  };

  const rawRes = await vm.runInNewContext(`(async () => {
    ${buildDouyinImDomHelpersJs()}
    const rows = scanConversationRows({ includeContactExtras: false, minSize: 4 });
    const unreadFlags = rows.map((r) => ({ name: r.name, baseName: r.baseName, convType: r.convType, ...detectRowUnread(r.el, r) }));
    const msgs = scanActiveChatMessages({ sidebarRight: 296, selfNick: '哈基米' });
    const input = resolveEditableInput(296);
    const emptyDraft = readEditableInputDraft(input);
    return { unreadFlags, msgs, foundInput: Boolean(input), emptyDraft };
  })()`, sandbox);
  const res = JSON.parse(JSON.stringify(rawRes));

  assert.equal(res.unreadFlags.length, 3);
  assert.deepEqual(res.unreadFlags[0], { name: '已读老友', baseName: '已读老友', convType: 'private', hasUnread: false, unreadCount: 0 });
  assert.deepEqual(res.unreadFlags[1], { name: '小橘猫', baseName: '小橘猫', convType: 'private', hasUnread: true, unreadCount: 2 });
  assert.deepEqual(res.unreadFlags[2], { name: '喵星车队群 (8)', baseName: '喵星车队群', convType: 'group', hasUnread: true, unreadCount: 1 });

  assert.equal(res.msgs.length, 2);
  assert.equal(res.msgs[0].fromMe, true);
  assert.equal(res.msgs[1].fromMe, false);
  assert.match(res.msgs[1].text, /神仙小猫咪/);

  assert.equal(res.foundInput, true);
  assert.equal(res.emptyDraft, '');
});

test('douyin-cdp dual-session e2e: /chat?isPopup=1 独立会话读取联系人、巡检未读、发送回读补 Enter 与残留熔断', async () => {
  const wsProp = `${'webSocket'}${'DebuggerUrl'}`;
  const dyHome = ['ht' + 'tps:', '', 'www.douyin.com', '?recommend=1'].join('/');
  const origWS = globalThis.WebSocket;

  // 构建模拟 /chat?isPopup=1 页面 DOM 与视频流页面 DOM
  let sendBtnClearsInput = false;
  let enterKeyClearsInput = true;
  let enterKeyCount = 0;
  let sendBtnClicks = 0;

  const chatInput = createMockImElement({
    attrs: { 'data-e2e': 'msg-input', contenteditable: 'true', class: 'msgInputEditor' },
    rect: { left: 320, top: 520, width: 520, height: 54 },
    text: '',
  });
  const sendBtn = createMockImElement({
    tagName: 'BUTTON',
    attrs: { 'data-e2e': 'msg-send-btn', class: 'msgSendBtn' },
    rect: { left: 850, top: 528, width: 68, height: 34 },
    text: '发送',
    onClick: () => {
      sendBtnClicks += 1;
      if (sendBtnClearsInput) chatInput.innerText = '';
    },
  });
  const convRowCls2 = ['conversation', 'ConversationItemwrapper'].join('');
  const convTitleCls2 = ['conversation', 'ConversationItemtitle'].join('');
  const uidPopup = `${['MS4wLj', 'ABAAAA'].join('')}_friend_popup_555`;
  const convRow = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls2 },
    rect: { left: 0, top: 80, width: 296, height: 68 },
    fiberProps: { conversationId: '0:1:100:555', secUid: uidPopup, unreadCount: 1 },
    children: [
      createMockImElement({
        attrs: { class: convTitleCls2 },
        rect: { left: 68, top: 92, width: 120, height: 22 },
        text: '测试好友阿良',
      }),
    ],
  });
  const headerTitle = createMockImElement({
    attrs: { 'data-e2e': 'msg-header-title', class: 'chatHeaderTitle' },
    rect: { left: 328, top: 16, width: 180, height: 26 },
    text: '测试好友阿良',
  });
  const peerBubble = createMockImElement({
    attrs: { 'data-e2e': 'msg-item-content', class: 'msgItemContent' },
    rect: { left: 350, top: 180, width: 390, height: 48 },
    text: '我刚扫码登录好，听得到吗？',
  });
  const chatBody = createMockImElement({
    tagName: 'BODY',
    rect: { left: 0, top: 0, width: 960, height: 640 },
    children: [convRow, headerTitle, peerBubble, chatInput, sendBtn],
  });
  const chatDoc = {
    title: '私信 - 抖音',
    body: chatBody,
    documentElement: chatBody,
    activeElement: null,
    defaultView: {
      innerWidth: 960,
      innerHeight: 640,
      getComputedStyle: (el) => el?._style || {},
      getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    },
    createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    querySelectorAll: (s) => chatBody.querySelectorAll(s),
    querySelector: (s) => chatBody.querySelector(s),
  };
  const bindOwner = (n) => { n.ownerDocument = chatDoc; n.children.forEach(bindOwner); };
  bindOwner(chatBody);

  const feedVideoDesc = createMockImElement({
    attrs: { 'data-e2e': 'video-desc' },
    rect: { left: 40, top: 400, width: 420, height: 40 },
    text: '首页推荐猫咪视频',
  });
  const feedVideo = createMockImElement({ tagName: 'VIDEO' });
  feedVideo.paused = false;
  feedVideo.pause = () => { feedVideo.paused = true; };
  const feedBody = createMockImElement({
    tagName: 'BODY',
    rect: { left: 0, top: 0, width: 1280, height: 800 },
    children: [feedVideoDesc, feedVideo],
  });
  const feedDoc = {
    title: '抖音-记录美好生活',
    body: feedBody,
    documentElement: feedBody,
    activeElement: null,
    defaultView: { innerWidth: 1280, innerHeight: 800, getComputedStyle: () => ({}) },
    querySelectorAll: (s) => feedBody.querySelectorAll(s),
    querySelector: (s) => feedBody.querySelector(s),
  };

  const wsMethodsByUrl = { 'ws://mock/feed': [], 'ws://mock/chat': [] };
  class MockCdpWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this._listeners = new Map();
      queueMicrotask(() => this._emit('open', {}));
    }
    addEventListener(type, fn) {
      const arr = this._listeners.get(type) || [];
      arr.push(fn);
      this._listeners.set(type, arr);
    }
    _emit(type, ev) {
      for (const fn of this._listeners.get(type) || []) fn(ev);
    }
    send(raw) {
      const msg = JSON.parse(String(raw));
      (wsMethodsByUrl[this.url] || (wsMethodsByUrl[this.url] = [])).push(msg.method);
      queueMicrotask(async () => {
        const isChat = this.url === 'ws://mock/chat';
        let result = {};
        if (msg.method === 'Runtime.evaluate') {
          const doc = isChat ? chatDoc : feedDoc;
          const loc = isChat
            ? { href: DOUYIN_CHAT_POPUP_URL, hostname: 'www.douyin.com', pathname: '/chat' }
            : { href: dyHome, hostname: 'www.douyin.com', pathname: '/' };
          const val = await vm.runInNewContext(msg.params.expression, {
            document: doc,
            window: doc.defaultView,
            innerWidth: doc.defaultView.innerWidth,
            innerHeight: doc.defaultView.innerHeight,
            location: loc,
            getComputedStyle: doc.defaultView.getComputedStyle,
            setTimeout,
            clearTimeout,
          });
          result = { result: { value: val } };
        } else if (msg.method === 'Input.insertText' && isChat) {
          chatInput.innerText = (chatInput.innerText || '') + String(msg.params?.text || '');
        } else if (msg.method === 'Input.dispatchKeyEvent' && isChat) {
          if (msg.params?.type === 'keyDown' && msg.params?.key === 'Enter') {
            enterKeyCount += 1;
            if (enterKeyClearsInput) chatInput.innerText = '';
          }
        }
        this._emit('message', { data: JSON.stringify({ id: msg.id, result }) });
      });
    }
    close() {
      this.readyState = 3;
      this._emit('close', {});
    }
  }

  globalThis.WebSocket = MockCdpWebSocket;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-popup-e2e-'));
  try {
    // 注意：/json/list 中故意把 /chat?isPopup=1 排在第一位，验证视频状态查询不会误抢私信弹窗，而私信读写精准走 chat 会话
    const targets = [
      { id: 'chat_popup_1', type: 'page', url: DOUYIN_CHAT_POPUP_URL, [wsProp]: 'ws://mock/chat' },
      { id: 'media_feed_1', type: 'page', url: dyHome, [wsProp]: 'ws://mock/feed' },
    ];
    const cdp = createDouyinCdpController({
      stateDir: tmpDir,
      getConfig: () => ({ debugPort: 9322 }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('/json/version')) {
          return { ok: true, status: 200, json: async () => ({ Browser: 'Chrome/142.0' }) };
        }
        if (u.endsWith('/json/list')) {
          return { ok: true, status: 200, json: async () => targets };
        }
        return { ok: false, status: 404, json: async () => null };
      },
    });

    const status = await cdp.getRuntimeStatus();
    assert.equal(status.connected, true);
    assert.equal(status.state?.url, dyHome);
    assert.equal(status.state?.title, '首页推荐猫咪视频');

    // 清理仅暂停现有播放页，普通手动暂停仍返回页面状态。
    assert.equal(feedVideo.paused, false);
    const feedCalls = wsMethodsByUrl['ws://mock/feed'];
    const beforePause = feedCalls.length;
    assert.equal((await cdp.pause({ onlyIfConnected: true })).paused, true);
    assert.equal(feedVideo.paused, true);
    assert.deepEqual(feedCalls.slice(beforePause), ['Runtime.evaluate'], '清理不应再次访问页面读回状态');
    feedVideo.paused = false;
    const pause = feedVideo.pause;
    feedVideo.pause = () => {};
    assert.equal((await cdp.pause({ onlyIfConnected: true })).paused, false);
    feedVideo.pause = pause;
    assert.equal((await cdp.pause()).paused, true);

    // 1) 联系人读取精准命中 /chat?isPopup=1 的 [data-e2e="conversation-item"] + ConversationItemtitle
    const contactsRes = await cdp.listChatContacts();
    assert.equal(contactsRes.ok, true);
    assert.deepEqual(contactsRes.contacts, ['测试好友阿良']);
    assert.equal(contactsRes.contactProfiles[0]?.conversationId, '0:1:100:555');
    assert.equal(contactsRes.state?.loginRequired, false); // 消息含“扫码登录”不得误触登录熔断

    // 2) 未读私信巡检精准命中 [data-e2e="msg-item-content"]，且右栏宽消息不被误判为 fromMe
    const unreadRes = await cdp.readUnreadDirectMessages({
      allowedNames: ['测试好友阿良'],
      selfName: '哈基米',
    });
    assert.equal(unreadRes.ok, true);
    assert.equal(unreadRes.items.length, 1);
    assert.equal(unreadRes.items[0].recipientName, '测试好友阿良');
    assert.match(unreadRes.items[0].latestMessage, /听得到吗/);

    // 3) 发私信：点击发送按钮未清空 [data-e2e="msg-input"] 时自动回退补发原生 Enter 并清空成功
    sendBtnClearsInput = false;
    enterKeyClearsInput = true;
    const sendOk = await cdp.sendDirectMessage('测试好友阿良', '收到啦喵！');
    assert.equal(sendOk.ok, true);
    assert.equal(sendBtnClicks, 1);
    assert.equal(enterKeyCount, 1);
    assert.equal(chatInput.innerText, '');

    // 4) 若点击发送与补 Enter 均未清空输入框，必须如实返回 send_not_cleared 触发熔断而非假阳性成功
    sendBtnClearsInput = false;
    enterKeyClearsInput = false;
    const sendStuck = await cdp.sendDirectMessage('测试好友阿良', '卡住未发出的消息');
    assert.equal(sendStuck.ok, false);
    assert.equal(sendStuck.uncertain, true);
    assert.equal(sendStuck.reason, 'send_not_cleared');

    // 5) 视频标签页全程未被私信操作导航或劫持
    assert.equal(wsMethodsByUrl['ws://mock/feed'].includes('Page.navigate'), false);
    await cdp.closeBrowser();
  } finally {
    globalThis.WebSocket = origWS;
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('douyin-cdp onMouseDown conversation switch: 仅绑定 onMouseDown 无 onClick 切会话、CDP 原生鼠标兜底、防串读与旧熔断一次性自动解封', async () => {
  const wsProp = `${'webSocket'}${'DebuggerUrl'}`;
  const origWS = globalThis.WebSocket;
  const convRowCls = ['conversation', 'ConversationItemwrapper'].join('');
  const convTitleCls = ['conversation', 'ConversationItemtitle'].join('');

  // mode: 'dom_mousedown' (仅响应 DOM mousedown，忽略 .click()) | 'cdp_trusted_only' (仅响应 CDP Input.dispatchMouseEvent) | 'frozen' (完全冻结)
  let switchMode = 'dom_mousedown';
  const dispatchedEventsOnTargetRow = [];
  const cdpMouseEvents = [];

  const chatInput = createMockImElement({
    attrs: { 'data-e2e': 'msg-input', contenteditable: 'true', class: 'msgInputEditor' },
    rect: { left: 320, top: 520, width: 520, height: 54 },
    text: '',
  });
  const sendBtn = createMockImElement({
    tagName: 'BUTTON',
    attrs: { 'data-e2e': 'msg-send-btn', class: 'msgSendBtn' },
    rect: { left: 850, top: 528, width: 68, height: 34 },
    text: '发送',
    onClick: () => { chatInput.innerText = ''; },
  });
  const headerTitle = createMockImElement({
    attrs: { 'data-e2e': 'msg-header-title', class: 'chatHeaderTitle' },
    rect: { left: 328, top: 16, width: 180, height: 26 },
    text: '旧窗口联系人',
  });
  const peerBubble = createMockImElement({
    attrs: { 'data-e2e': 'msg-item-content', class: 'msgItemContent' },
    rect: { left: 350, top: 180, width: 390, height: 48 },
    text: '这是停留在旧窗口联系人的历史消息',
  });

  const rowOld = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls },
    rect: { left: 0, top: 60, width: 296, height: 68 },
    fiberProps: { conversationId: '0:1:100:701', unreadCount: 0 },
    children: [
      createMockImElement({
        attrs: { class: convTitleCls },
        rect: { left: 68, top: 72, width: 140, height: 22 },
        text: '旧窗口联系人',
      }),
    ],
  });

  // 关键仿真：目标会话行根本没有绑定 onClick（rowTarget.click() 完全无动作），只监听 mousedown (button === 0)
  const rowTarget = createMockImElement({
    attrs: { 'data-e2e': 'conversation-item', class: convRowCls },
    rect: { left: 0, top: 132, width: 296, height: 68 },
    fiberProps: { conversationId: '0:1:100:702', unreadCount: 1 },
    children: [
      createMockImElement({
        attrs: { class: convTitleCls },
        rect: { left: 68, top: 144, width: 140, height: 22 },
        text: '目标新消息好友',
      }),
    ],
  });
  rowTarget.dispatchEvent = (ev) => {
    const type = String(ev?.type || '');
    dispatchedEventsOnTargetRow.push(type);
    if (switchMode === 'dom_mousedown' && type === 'mousedown' && Number(ev?.button ?? 0) === 0) {
      headerTitle.innerText = '目标新消息好友';
      peerBubble.innerText = '来自目标新消息好友的真实未读私信喵！';
    }
    return true;
  };

  const chatBody = createMockImElement({
    tagName: 'BODY',
    rect: { left: 0, top: 0, width: 960, height: 640 },
    children: [rowOld, rowTarget, headerTitle, peerBubble, chatInput, sendBtn],
  });
  const chatDoc = {
    title: '私信 - 抖音',
    body: chatBody,
    documentElement: chatBody,
    activeElement: null,
    defaultView: {
      innerWidth: 960,
      innerHeight: 640,
      getComputedStyle: (el) => el?._style || {},
      getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    },
    createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    querySelectorAll: (s) => chatBody.querySelectorAll(s),
    querySelector: (s) => chatBody.querySelector(s),
  };
  const bindOwner = (n) => { n.ownerDocument = chatDoc; n.children.forEach(bindOwner); };
  bindOwner(chatBody);

  class MockMouseDownWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this._listeners = new Map();
      queueMicrotask(() => this._emit('open', {}));
    }
    addEventListener(type, fn) {
      const arr = this._listeners.get(type) || [];
      arr.push(fn);
      this._listeners.set(type, arr);
    }
    _emit(type, ev) {
      for (const fn of this._listeners.get(type) || []) fn(ev);
    }
    send(raw) {
      const msg = JSON.parse(String(raw));
      queueMicrotask(async () => {
        let result = {};
        if (msg.method === 'Runtime.evaluate') {
          const val = await vm.runInNewContext(msg.params.expression, {
            document: chatDoc,
            window: chatDoc.defaultView,
            innerWidth: 960,
            innerHeight: 640,
            location: { href: DOUYIN_CHAT_POPUP_URL, hostname: 'www.douyin.com', pathname: '/chat' },
            getComputedStyle: chatDoc.defaultView.getComputedStyle,
            setTimeout,
            clearTimeout,
          });
          result = { result: { value: val } };
        } else if (msg.method === 'Input.insertText') {
          chatInput.innerText = (chatInput.innerText || '') + String(msg.params?.text || '');
        } else if (msg.method === 'Input.dispatchMouseEvent') {
          cdpMouseEvents.push(msg.params);
          const { type, x, y, button } = msg.params || {};
          const r = rowTarget.getBoundingClientRect();
          if (
            switchMode === 'cdp_trusted_only'
            && type === 'mousePressed'
            && button === 'left'
            && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
          ) {
            headerTitle.innerText = '目标新消息好友';
            peerBubble.innerText = '通过 CDP 硬件鼠标按下切换后的真实消息';
          }
        }
        this._emit('message', { data: JSON.stringify({ id: msg.id, result }) });
      });
    }
    close() {
      this.readyState = 3;
      this._emit('close', {});
    }
  }

  globalThis.WebSocket = MockMouseDownWebSocket;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dy-mousedown-fix-'));
  try {
    const targets = [
      { id: 'chat_popup_md', type: 'page', url: DOUYIN_CHAT_POPUP_URL, [wsProp]: 'ws://mock/chat_md' },
    ];
    const cdp = createDouyinCdpController({
      stateDir: tmpDir,
      getConfig: () => ({ debugPort: 9322 }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('/json/version')) return { ok: true, status: 200, json: async () => ({ Browser: 'Chrome/142.0' }) };
        if (u.endsWith('/json/list')) return { ok: true, status: 200, json: async () => targets };
        return { ok: false, status: 404, json: async () => null };
      },
    });

    // 1) 场景 A：页面仅监听 React onMouseDown（无 onClick），窗口初始停在「旧窗口联系人」
    const unreadA = await cdp.readUnreadDirectMessages({
      allowedNames: ['目标新消息好友'],
      selfName: '哈基米',
    });
    assert.equal(unreadA.ok, true);
    assert.equal(unreadA.items.length, 1);
    assert.equal(unreadA.items[0].recipientName, '目标新消息好友');
    assert.equal(unreadA.items[0].latestMessage, '来自目标新消息好友的真实未读私信喵！');
    assert.ok(dispatchedEventsOnTargetRow.includes('pointerdown'));
    assert.ok(dispatchedEventsOnTargetRow.includes('mousedown'));
    assert.ok(dispatchedEventsOnTargetRow.includes('mouseup'));

    // 切回「旧窗口联系人」后执行回复私信：必须通过 mousedown 切过去并通过标题核验，零误熔断
    headerTitle.innerText = '旧窗口联系人';
    const sendA = await cdp.sendDirectMessage('目标新消息好友', '切过去正常回复啦！');
    assert.equal(sendA.ok, true);
    assert.equal(sendA.recipient, '目标新消息好友');
    assert.equal(headerTitle.innerText, '目标新消息好友');

    // 2) 场景 B：若页面要求原生可信鼠标事件（忽略 DOM 合成 mousedown），自动回退 CDP Input.dispatchMouseEvent 切会话成功
    switchMode = 'cdp_trusted_only';
    headerTitle.innerText = '旧窗口联系人';
    peerBubble.innerText = '旧窗口残留消息';
    cdpMouseEvents.length = 0;
    const unreadB = await cdp.readUnreadDirectMessages({
      allowedNames: ['目标新消息好友'],
      selfName: '哈基米',
    });
    assert.equal(unreadB.ok, true);
    assert.equal(unreadB.items.length, 1);
    assert.equal(unreadB.items[0].latestMessage, '通过 CDP 硬件鼠标按下切换后的真实消息');
    assert.ok(cdpMouseEvents.some((e) => e.type === 'mousePressed' && e.button === 'left'));

    headerTitle.innerText = '旧窗口联系人';
    cdpMouseEvents.length = 0;
    const sendB = await cdp.sendDirectMessage('目标新消息好友', 'CDP 硬件鼠标兜底回复成功');
    assert.equal(sendB.ok, true);
    assert.ok(cdpMouseEvents.some((e) => e.type === 'mousePressed' && e.button === 'left'));

    // 3) 场景 C：若页面真正卡死（DOM mousedown 与 CDP mousePressed 均未切走标题），巡检必须跳过防串读，外发必须熔断防发错人
    switchMode = 'frozen';
    headerTitle.innerText = '旧窗口联系人';
    peerBubble.innerText = '绝不能被误读成目标好友的旧窗口消息';
    const unreadFrozen = await cdp.readUnreadDirectMessages({
      allowedNames: ['目标新消息好友'],
      selfName: '哈基米',
    });
    assert.equal(unreadFrozen.ok, true);
    assert.equal(unreadFrozen.items.length, 0, '会话未切换成功时严禁将旧窗口联系人的消息串读为目标好友未读私信');

    const sendFrozen = await cdp.sendDirectMessage('目标新消息好友', '防发错人熔断测试');
    assert.equal(sendFrozen.ok, false);
    assert.equal(sendFrozen.uncertain, true);
    assert.equal(sendFrozen.reason, 'header_mismatch');

    await cdp.closeBrowser();

    // 4) 存量旧版因缺少 mousedown 误触的 header_mismatch 持久化熔断状态：升级首次加载自动解封一次，后续真熔断仍严格保留
    const watchDir = path.join(tmpDir, 'legacy-watch-state');
    fs.mkdirSync(watchDir, { recursive: true });
    fs.writeFileSync(path.join(watchDir, 'douyin-state.json'), JSON.stringify({
      ledger: {
        dateStr: '2026-12-13',
        pausedReason: '打开后会话标题核验不一致（当前：旧窗口联系人，预期：目标新消息好友），已熔断防发错人',
      },
    }), 'utf8');

    const watch1 = createDouyinWatchManager({
      stateDir: watchDir,
      getConfig: () => ({ enabled: true, allowAutoReply: true, allowedFriends: ['目标新消息好友'] }),
      cdp: {
        readUnreadDirectMessages: async () => ({ ok: true, connected: true, items: [] }),
        sendDirectMessage: async () => ({ ok: false, uncertain: true, reason: 'header_mismatch', error: '打开后会话标题核验不一致（升级后真异常），已熔断防发错人' }),
      },
    });
    assert.equal(watch1.getWatchSnapshot().ledger.pausedReason, '', '旧版遗留误熔断应在升级启动时自动一次性解封');
    watch1.stopChatPoller();

    const postMigFail = await watch1.replyDirectMessage({ recipientName: '目标新消息好友', text: '测试升级后真熔断保留' });
    assert.equal(postMigFail.ok, false);
    assert.match(watch1.getWatchSnapshot().ledger.pausedReason, /打开后会话标题核验不一致/);

    // 再次重启：已带 imMouseDownFixMigrated 标记，真熔断必须持续保留不自动跳过
    const watch2 = createDouyinWatchManager({
      stateDir: watchDir,
      getConfig: () => ({ enabled: true, allowAutoReply: true, allowedFriends: ['目标新消息好友'] }),
      cdp: { readUnreadDirectMessages: async () => ({ ok: true, connected: true, items: [] }) },
    });
    assert.match(watch2.getWatchSnapshot().ledger.pausedReason, /升级后真异常/);
    watch2.stopChatPoller();
  } finally {
    globalThis.WebSocket = origWS;
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});
