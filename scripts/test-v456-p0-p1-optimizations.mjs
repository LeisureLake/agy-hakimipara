#!/usr/bin/env node
/**
 * v4.5.6 P0 + P1 八项工程优化与安全加固回归测试 (scripts/test-v456-p0-p1-optimizations.mjs)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  ITEMS_TO_SYNC,
  PRE_MANIFEST_SYNC_ITEMS,
  REQUIRED_DEP_FILES,
  REQUIRED_RUNTIME_FILES,
  verifyPluginRuntimeFiles,
} from '../src/install-manifest.js';
import { verifyStagingIntegrity } from '../src/self-updater.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import {
  getCachedConsoleIndexPayload,
  ifNoneMatchHit,
  selectPrecompressedConsolePayload,
} from '../src/bridge/console-server-runtime.js';
import { createNcmTogetherRoutes } from '../src/routes/ncm-together.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { DEFAULT_TTS_CONFIG, maskTtsConfig, normalizeTtsConfig } from '../src/tts-engine.js';
import { evaluateScopedMcpAccess, resolveTurnReadOnlyPolicy, sniffWakePromptIntents } from '../src/v2-hybrid-speedup.js';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import {
  orderSuitesLongestFirst,
  parseTestSuiteList,
} from './run-tests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('NCM joins status reads and ignores obsolete QR creation and check results', async () => {
  const requests = [], timers = new Set(), img = {}, title = {};
  let start;
  const els = { ncmQrStartBtn: { addEventListener(_, fn) { start = fn; } }, ncmQrImg: img, ncmQrTitle: title };
  const window = { HakimiPollScheduler: { register() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/views/ncm.js'), 'utf8'), {
    window, document: { getElementById: id => els[id] },
    setTimeout() {}, clearInterval: fn => timers.delete(fn),
    setInterval(fn) { timers.add(fn); return fn; },
    api: () => new Promise(resolve => requests.push(resolve)),
  });
  const reads = [window.refreshNcmAdmin(), window.refreshNcmAdmin({ fillForm: true })];
  await Promise.resolve();
  assert.equal(requests.length, 1);
  requests.shift()({ ok: false });
  await Promise.all(reads);
  const old = start(), next = start();
  requests.pop()({ ok: true, unikey: 'new', image: 'new' });
  await next;
  requests.shift()({ ok: true, unikey: 'old', image: 'old' });
  await old;
  assert.equal(img.src, 'new');
  assert.equal(timers.size, 1);
  const poll = [...timers][0]();
  const latest = start();
  requests.pop()({ ok: true, unikey: 'latest', image: 'latest' });
  await latest;
  const before = title.textContent;
  requests.shift()({ code: 800 });
  await poll;
  assert.equal(title.textContent, before);
  assert.equal(timers.size, 1);
});

const VALID_1X1_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function countFileLines(rel) {
  const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  return txt.endsWith('\n') ? txt.split('\n').length - 1 : txt.split('\n').length;
}

test('P0-2: install-manifest 单一事实源保证本地安装与 v4.5+ OTA 更新零漏验且 package.json/plugin.json 严格后置', () => {
  const pkgIdx = ITEMS_TO_SYNC.indexOf('package.json');
  const pluginIdx = ITEMS_TO_SYNC.indexOf('plugin.json');
  assert.ok(pkgIdx > 0 && pluginIdx > pkgIdx, 'package.json 与 plugin.json 必须位于 ITEMS_TO_SYNC 末尾');
  assert.equal(PRE_MANIFEST_SYNC_ITEMS.includes('package.json'), false);
  assert.equal(PRE_MANIFEST_SYNC_ITEMS.includes('plugin.json'), false);
  assert.equal(PRE_MANIFEST_SYNC_ITEMS.includes('package-lock.json'), true);

  assert.ok(REQUIRED_RUNTIME_FILES.length >= 122, `REQUIRED_RUNTIME_FILES 应纳管全量核心模块，当前=${REQUIRED_RUNTIME_FILES.length}`);
  assert.equal(REQUIRED_DEP_FILES.length, 5);
  assert.ok(REQUIRED_DEP_FILES.some(parts => parts[1] === 'playwright-core'));

  // 当前工作区所有 REQUIRED_RUNTIME_FILES 必须真实存在且非空
  verifyPluginRuntimeFiles(ROOT, { requireFull: true, includeDeps: true });

  // 模拟 v4.5.6 OTA 暂存目录若缺失任一新拆分模块（如 console-template-assembler.js），必须立即拦截抛错
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-v456-ota-')));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'agy-hakimipara', version: '4.5.6' }), 'utf8');
    for (const segs of [
      ['src', 'bridge.js'],
      ['src', 'codex-imagegen.js'],
      ['src', 'mcp-onebot-safe.js'],
      ['src', 'mcp-console-app.js'],
      ['sidecars', 'cat_studio', 'main.mjs'],
      ['public', 'console.html'],
    ]) {
      const f = path.join(tmpDir, ...segs);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, '// stub\n', 'utf8');
    }
    assert.throws(
      () => verifyStagingIntegrity(tmpDir),
      /下载的更新包不完整/,
      'v4.5.0+ OTA 暂存包缺失模块化文件时不得放行',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('P0-3: 高水位核心文件拆分后留足 >= 80 行安全余量，且 buildMcpConsoleHtml 保持 4 个脚本块与 < 4000 KB', () => {
  const headroomChecks = [
    { rel: 'src/bridge/mux-and-notice-runtime.js', cap: 1550, minHeadroom: 100 },
    { rel: 'src/bridge/wake-prompt-and-scheduler.js', cap: 1550, minHeadroom: 150 },
    { rel: 'src/bridge.js', cap: 1800, minHeadroom: 80 },
    { rel: 'src/routes/social-v2-media.js', cap: 1749, minHeadroom: 150 },
  ];
  for (const item of headroomChecks) {
    const lines = countFileLines(item.rel);
    const headroom = item.cap - lines;
    assert.ok(
      headroom >= item.minHeadroom,
      `${item.rel} 瘦身余量不足：当前 ${lines}/${item.cap} 行（余量 ${headroom}，期望 >= ${item.minHeadroom}）`,
    );
  }

  const html = buildMcpConsoleHtml({ port: 39111 });
  const kb = Buffer.byteLength(html, 'utf8') / 1024;
  assert.ok(kb < 4000, `buildMcpConsoleHtml 瘦身后应低于 4000 KB（当前 ${kb.toFixed(2)} KB）`);
  const scripts = html.match(/<script\b/gi) || [];
  assert.equal(scripts.length, 4, 'MCP 控制台必须严格维持 4 个 <script> 块');
});

test('P1-1: run-tests 多核测试池兼容 CLI 参数与 && 串链语法，并按文件体积降序优先调度大套件', () => {
  const parsedChain = parseTestSuiteList('node src/core/session-router.test.mjs && node scripts/test-first.mjs');
  assert.deepEqual(parsedChain, ['src/core/session-router.test.mjs', 'scripts/test-first.mjs']);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts.test.startsWith('node scripts/run-tests.mjs '), 'npm test 应走 scripts/run-tests.mjs 并发调度');
  const suites = parseTestSuiteList(pkg.scripts.test);
  assert.ok(suites.length >= 135, `测试池解析出的套件数异常: ${suites.length}`);

  const ordered = orderSuitesLongestFirst(['scripts/test-first.mjs', 'scripts/test-second-batch.mjs'], ROOT);
  assert.equal(ordered[0], 'scripts/test-second-batch.mjs', '1.2 万行巨型套件应排在首位优先上核');
});

test('P1-2: /api/ncm/cover 强制走 safeFetchBuffer 白名单域名校验 + nosniff，且 /api/ncm/agent/* 拒绝无 key 的伪造 x-agent-token', async () => {
  let capturedOpts = null;
  const route = createNcmTogetherRoutes({
    ncmTogether: {
      getStatusSnapshot: async () => ({ ok: true, loggedIn: false, room: {}, lyrics: null, clientRunning: false, localTrack: null }),
    },
    cfg: { ncm: { enabled: true }, socialV2: {} },
    ROOT,
    agentTokenOk: (k, t) => k === 'qq:group:100' && t === 'valid-tok',
    safeFetchBuffer: async (_url, maxBytes, opts) => {
      capturedOpts = { maxBytes, opts };
      return { url: 'https://p1.music.126.net/cover.png', statusCode: 200, buffer: VALID_1X1_PNG };
    },
    log: () => {},
  });

  const callRoute = async ({ method = 'GET', urlPath, headers = {}, body = {} }) => {
    let statusCode = 200;
    let resHeaders = {};
    let rawOut = Buffer.alloc(0);
    let jsonOut = null;
    const req = { method, headers };
    const res = {
      writeHead(code, hdrs = {}) { statusCode = code; resHeaders = hdrs; },
      end(chunk) { if (chunk) rawOut = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)); },
    };
    const handled = await route(req, res, new URL(urlPath, 'http://localhost'), {
      readBody: async () => body,
      sendJson: (payload, code = 200) => { statusCode = code; jsonOut = payload; },
    });
    return { handled, statusCode, resHeaders, rawOut, jsonOut };
  };

  // 1) 非 music.126.net 域名直接 403
  const badHost = await callRoute({ urlPath: '/api/ncm/cover?url=' + encodeURIComponent('https://evil.example.com/a.jpg') });
  assert.equal(badHost.statusCode, 403);
  assert.equal(badHost.resHeaders['X-Content-Type-Options'], 'nosniff');

  // 2) 合法域名走 safeFetchBuffer（4MB 上限 + 逐跳 allowHostname + nosniff）
  const okCover = await callRoute({ urlPath: '/api/ncm/cover?url=' + encodeURIComponent('https://p1.music.126.net/cover.png') });
  assert.equal(okCover.statusCode, 200);
  assert.equal(okCover.resHeaders['Content-Type'], 'image/png');
  assert.equal(okCover.resHeaders['X-Content-Type-Options'], 'nosniff');
  assert.equal(capturedOpts?.maxBytes, 4 * 1024 * 1024);
  assert.equal(capturedOpts?.opts?.allowHostname('p2.music.126.net'), true);
  assert.equal(capturedOpts?.opts?.allowHostname('localhost'), false);

  // 3) 携带 x-agent-token 但故意省略 key 企图绕过校验 -> 必须 403 拒绝
  const omitKey = await callRoute({
    method: 'POST',
    urlPath: '/api/ncm/agent/room-status',
    headers: { 'x-agent-token': 'forged-tok', 'x-agent-call': '1' },
    body: {},
  });
  assert.equal(omitKey.statusCode, 403);

  // 4) 携带合法 key + 匹配的 x-agent-token -> 200 放行
  const validAgent = await callRoute({
    method: 'POST',
    urlPath: '/api/ncm/agent/room-status',
    headers: { 'x-agent-token': 'valid-tok', 'x-agent-call': '1' },
    body: { key: 'qq:group:100' },
  });
  assert.equal(validAgent.statusCode, 200);
  assert.equal(validAgent.jsonOut?.ok, true);
});

test('P1-3: 控制台首页预压缩缓存支持 Brotli / Gzip 复用与弱 ETag 304 零字节协商', () => {
  const sampleHtml = '<!doctype html><html><body>' + '哈基米控制台性能优化验证'.repeat(200) + '</body></html>';
  const entry1 = getCachedConsoleIndexPayload(sampleHtml, 'v4.5.6:0:3120');
  const entry2 = getCachedConsoleIndexPayload(sampleHtml, 'v4.5.6:0:3120');
  assert.equal(entry1, entry2, '相同版本与内容的首页预压缩缓存应直接命中同一对象引用');
  assert.match(entry1.etag, /^W\/"[0-9a-f]{16}"$/);
  assert.ok(Buffer.isBuffer(entry1.gz) && entry1.gz.length < entry1.raw.length);
  assert.ok(Buffer.isBuffer(entry1.br) && entry1.br.length <= entry1.gz.length);

  assert.equal(ifNoneMatchHit(entry1.etag, entry1), true);
  assert.equal(ifNoneMatchHit(`"${entry1.hash}"`, entry1), true);
  assert.equal(ifNoneMatchHit('W/"deadbeef00000000"', entry1), false);

  const brSel = selectPrecompressedConsolePayload({ headers: { 'accept-encoding': 'gzip, deflate, br' } }, entry1);
  assert.equal(brSel.encoding, 'br');
  assert.equal(brSel.body, entry1.br);

  const gzSel = selectPrecompressedConsolePayload({ headers: { 'accept-encoding': 'gzip, deflate' } }, entry1);
  assert.equal(gzSel.encoding, 'gzip');
  assert.equal(gzSel.body, entry1.gz);
});

test('P1-4 & P1-5: 前端轮询守卫/桌宠 SSE 指数退避、抖音 CDP spawn 错误捕获与 SQLite 工作线程 busy_timeout 校验', () => {
  const ncmSrc = fs.readFileSync(path.join(ROOT, 'public', 'views', 'ncm.js'), 'utf8');
  assert.match(ncmSrc, /ncmQrPollBusy/, 'ncmQrPollTimer 应具备单飞锁与可见性/路由守卫');
  assert.match(ncmSrc, /currentConsolePage !== 'ncm'/);
  assert.match(ncmSrc, /HakimiPollScheduler\.register\('ncm-stage-tick'/);

  const petSrc = fs.readFileSync(path.join(ROOT, 'public', 'views', 'pet-stage.js'), 'utf8');
  assert.match(petSrc, /SSE_MAX_RETRY_MS\s*=\s*30000/);
  assert.match(petSrc, /window\.addEventListener\('pagehide',\s*teardownSse\)/);

  const dySrc = fs.readFileSync(path.join(ROOT, 'src', 'douyin-cdp.js'), 'utf8');
  assert.match(dySrc, /function confirmDetachedBrowserSpawn\(child\)/);
  assert.match(dySrc, /await confirmDetachedBrowserSpawn\(child\)/);
  assert.match(dySrc, /process\.once\('exit',\s*onBridgeExitCleanup\)/);

  const workerSrc = fs.readFileSync(path.join(ROOT, 'src', 'memory-history-worker.js'), 'utf8');
  assert.match(workerSrc, /PRAGMA busy_timeout=5000/, '历史向量检索 worker 的 busy_timeout 应与主库 5000ms 对齐');
});

test('社区反馈闭环: 自主按气氛发语音开关 (spontaneousSpeak)、声线面板自动转语音滑块与三端快捷开关联动', async () => {
  // 1) TTS 配置默认值与归一化保持向后兼容
  assert.equal(DEFAULT_TTS_CONFIG.spontaneousSpeak, false, 'spontaneousSpeak 默认必须关闭以免未授权抢发语音');
  const savedTts = normalizeTtsConfig({ enabled: true, spontaneousSpeak: true, engine: 'edge' });
  assert.equal(savedTts.spontaneousSpeak, true);
  const partialUpdate = normalizeTtsConfig({ rate: '+10%' }, savedTts);
  assert.equal(partialUpdate.spontaneousSpeak, true, '局部修改语速时必须保留已开启的 spontaneousSpeak');

  // 2) 普通日常闲聊（未喊“发语音”）下动态只读 MCP 门控对比
  const casualSniff = sniffWakePromptIntents({
    unreadMessages: [{ sender: '群友A', text: '今晚熬夜写完代码啦，好困呀', plain: '今晚熬夜写完代码啦，好困呀' }],
    isPrivate: false,
    isOwner: false,
  });
  assert.equal(casualSniff.needsVoice, false);

  const defaultPolicy = resolveTurnReadOnlyPolicy({
    isGroup: true,
    isOwnerSession: false,
    fastPathEnabled: true,
    scopedReadOnlyMcp: 'auto',
    allowSpontaneousVoice: false,
    intentSniff: casualSniff,
  });
  assert.equal(defaultPolicy.allowedCategories.includes('voice'), false);
  const blockedSpeak = evaluateScopedMcpAccess({
    boundKey: 'qq:group:12345',
    requestedKey: 'qq:group:12345',
    toolName: 'qq_speak',
    turnPolicy: defaultPolicy,
  });
  assert.equal(blockedSpeak.allowed, false, '默认未开启自主开口且群友未要求发语音时，群聊动态门控应拦截 qq_speak');

  const spontaneousPolicy = resolveTurnReadOnlyPolicy({
    isGroup: true,
    isOwnerSession: false,
    fastPathEnabled: true,
    scopedReadOnlyMcp: 'auto',
    allowSpontaneousVoice: true,
    intentSniff: casualSniff,
  });
  assert.equal(spontaneousPolicy.allowedCategories.includes('voice'), true);
  const allowedSpeak = evaluateScopedMcpAccess({
    boundKey: 'qq:group:12345',
    requestedKey: 'qq:group:12345',
    toolName: 'qq_speak',
    turnPolicy: spontaneousPolicy,
  });
  assert.equal(allowedSpeak.allowed, true, '开启自主按气氛发语音后，无需群友喊“发语音”也应放行 qq_speak');
  const stillBlockTextWrite = evaluateScopedMcpAccess({
    boundKey: 'qq:group:12345',
    requestedKey: 'qq:group:12345',
    toolName: 'qq_send_message',
    turnPolicy: spontaneousPolicy,
  });
  assert.equal(stillBlockTextWrite.allowed, false, '放行自主语音不得破坏群聊纯文本写工具只读护栏');

  // 3) /api/voice/tts/config GET/POST 同步读写 spontaneousSpeak + allowAiSpeakTool + smartChime 自动转语音概率
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-tts-auto-')));
  try {
    const cfgPath = path.join(tmpRoot, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ socialV2: { voice: { enabled: false }, tools: { sendVoice: false } } }), 'utf8');
    const runtimeCfg = { socialV2: { voice: { enabled: false, tts: { ...DEFAULT_TTS_CONFIG } }, tools: { sendVoice: false }, smartChime: {} } };
    const mediaRoute = createSocialV2MediaRoutes({
      ROOT: tmpRoot,
      STATE_DIR: tmpRoot,
      cfg: runtimeCfg,
      normalizeTtsConfig,
      maskTtsConfig,
      readConfigObject: (f) => JSON.parse(fs.readFileSync(f, 'utf8')),
      atomicWriteJson: (f, obj) => fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8'),
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }),
      log: () => {},
    });

    let postOut = null;
    await mediaRoute(
      { method: 'POST', headers: {} },
      {},
      new URL('http://localhost/api/voice/tts/config'),
      {
        readBody: async () => ({
          config: { enabled: true, spontaneousSpeak: true, allowAiSpeakTool: true, engine: 'edge' },
          autoVoice: { privateAutoVoiceProb: 0.35, groupAutoVoiceProb: 0.15, autoVoiceMaxChars: 48 },
        }),
        sendJson: (payload) => { postOut = payload; },
      },
    );
    assert.equal(postOut?.ok, true);
    assert.equal(postOut?.allowAiSpeakTool, true);
    assert.equal(postOut?.config?.spontaneousSpeak, true);
    assert.equal(postOut?.autoVoice?.privateAutoVoiceProb, 0.35);
    assert.equal(postOut?.autoVoice?.groupAutoVoiceProb, 0.15);
    assert.equal(postOut?.autoVoice?.autoVoiceMaxChars, 48);

    const diskAfter = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(diskAfter.socialV2.voice.enabled, true);
    assert.equal(diskAfter.socialV2.voice.tts.spontaneousSpeak, true);
    assert.equal(diskAfter.socialV2.tools.sendVoice, true);
    assert.equal(diskAfter.socialV2.smartChime.privateAutoVoiceProb, 0.35);
    assert.equal(diskAfter.socialV2.smartChime.groupAutoVoiceProb, 0.15);
    assert.equal(diskAfter.socialV2.smartChime.autoVoiceMaxChars, 48);

    let getOut = null;
    await mediaRoute(
      { method: 'GET', headers: {} },
      {},
      new URL('http://localhost/api/voice/tts/config'),
      { readBody: async () => ({}), sendJson: (payload) => { getOut = payload; } },
    );
    assert.equal(getOut?.config?.spontaneousSpeak, true);
    assert.equal(getOut?.autoVoice?.privateAutoVoiceProb, 0.35);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  // 4) 控制台三端 UI 入口（总览跳转、人格工坊声线面板、发言模式功能中心）完整性校验
  const fullHtml = assembleConsoleTemplate(path.join(ROOT, 'public', 'console.html'));
  for (const id of [
    'v2TtsSpontaneousSpeak',
    'v2TtsAutoVoiceBox',
    'v2TtsQuickAutoVoiceBtn',
    'v2TtsPrivAutoVoiceProb',
    'v2TtsGroupAutoVoiceProb',
    'v2TtsAutoVoiceMaxChars',
  ]) {
    assert.ok(fullHtml.includes(`id="${id}"`), `控制台模板缺少自主语音控件 #${id}`);
  }
  assert.match(fullHtml, /data-cap="tts"[\s\S]{0,400}data-view="persona"\s+data-target="section-voice-tts"/, '运行总览语音合成「配置 →」应直达人格工坊声线面板');

  const socialV2View = fs.readFileSync(path.join(ROOT, 'public', 'views', 'social-v2.js'), 'utf8');
  assert.match(socialV2View, /id:\s*'voiceSpontaneous'/, '功能与工具开关中心应提供「AI 自主按气氛发语音」独立卡片开关');
  assert.match(socialV2View, /data-open-tts-studio/, '功能中心语音卡片应提供直达声线面板的齿轮入口');

  const ovView = fs.readFileSync(path.join(ROOT, 'public', 'views', 'overview-dashboard.js'), 'utf8');
  assert.match(ovView, /ovCapToggleTts[\s\S]{0,220}tools:\s*\{\s*sendVoice:\s*true\s*\}/, '运行总览开启语音合成时应同步激活 sendVoice 工具权限');
});

test('Issues #201 & #200: Gemini Helium 价目表精确计价 + /agy 远程派活直选客户端具体模型与解析兼容', async () => {
  const {
    DEFAULT_PRICE_TABLE,
    GOOGLE_OFFICIAL_PRICE_TABLE,
    ratesAt,
    resolvePriceTable,
  } = await import('../src/model-prices.js');
  const {
    normalizeRemoteTaskConfig,
    normalizeRemoteTaskModel,
    parseRemoteTaskCommand,
  } = await import('../src/remote-task-runner.js');
  const { resolveCompatibleClientLsModel } = await import('../src/client-ls/model-catalog-and-bootstrap.js');

  const gTable = resolvePriceTable(null, GOOGLE_OFFICIAL_PRICE_TABLE);
  const cnyTable = resolvePriceTable(null, DEFAULT_PRICE_TABLE);
  const ts = new Date('2026-12-22T02:00:00Z');
  for (const variant of [
    'gemini-helium',
    'gemini-helium-low',
    'gemini-helium-medium',
    'gemini-helium-high',
    'gemini-helium-xhigh',
    'gemini-4-helium-high',
    'gemini-pro-orchestrator-helium',
    'orchestrator-helium',
  ]) {
    const rUsd = ratesAt(variant, ts, gTable);
    assert.equal(rUsd.estimated, false, `${variant} 应精确命中 Gemini Helium USD 单价`);
    assert.equal(rUsd.cacheHit, 0.075);
    assert.equal(rUsd.cacheMiss, 1.5);
    assert.equal(rUsd.output, 7.5);

    const rCny = ratesAt(variant, ts, cnyTable);
    assert.equal(rCny.estimated, false, `${variant} 应精确命中 Gemini Helium CNY 单价`);
    assert.equal(rCny.cacheHit, 0.54);
    assert.equal(rCny.cacheMiss, 10.88);
    assert.equal(rCny.output, 54.38);
  }

  // Issue #200: tier 兼容 + 具体客户端模型 ID 直选
  assert.equal(normalizeRemoteTaskModel('pro'), 'pro');
  assert.equal(normalizeRemoteTaskModel('flash-lite'), 'flash_lite');
  assert.equal(normalizeRemoteTaskModel('gemini-4-neon-high'), 'gemini-4-neon-high');
  assert.equal(normalizeRemoteTaskModel('gemini-helium'), 'gemini-helium');
  assert.equal(normalizeRemoteTaskModel('claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(normalizeRemoteTaskModel('new'), '');
  assert.equal(normalizeRemoteTaskConfig({ enabled: true, model: 'gemini-helium-medium' }).model, 'gemini-helium-medium');

  const cmdInline = parseRemoteTaskCommand('/agy --gemini-4-neon-high 帮我排查日志');
  assert.equal(cmdInline?.kind, 'dispatch');
  assert.equal(cmdInline?.modelOverride, 'gemini-4-neon-high');
  assert.equal(cmdInline?.taskText, '帮我排查日志');

  const cmdModelOpt = parseRemoteTaskCommand('/agy --model gemini-helium 检查测试覆盖率');
  assert.equal(cmdModelOpt?.kind, 'dispatch');
  assert.equal(cmdModelOpt?.modelOverride, 'gemini-helium');
  assert.equal(cmdModelOpt?.taskText, '检查测试覆盖率');

  const cmdNewWithModel = parseRemoteTaskCommand('/agy 新建 -m claude-sonnet-5-5 重构模块');
  assert.equal(cmdNewWithModel?.fresh, true);
  assert.equal(cmdNewWithModel?.modelOverride, 'claude-sonnet-5-5');
  assert.equal(cmdNewWithModel?.taskText, '重构模块');

  assert.equal(
    resolveCompatibleClientLsModel('gemini-helium', ['gemini-4-neon-high', 'gemini-helium-low', 'gemini-helium-medium']),
    'gemini-helium-low',
  );
});

test('Issues #204 & #202: 拍一拍/系统通知不误触疑似梗 + hasLocalHit 命中本地黑话 + ctx.menuCatalog 自动收录内置玩法', async () => {
  const {
    buildSuspectedMemeTurnHint,
    detectSuspectedMeme,
    isSystemNoticeMessageForMeme,
  } = await import('../src/meme-suspect.js');
  const { buildBuiltinMenuCatalogEntries } = await import('../src/extensions/menu-metadata.js');
  const { createExtensionManager } = await import('../src/extensions-loader.js');

  // Issue #204: 拍一拍系统通知与 poke 唤醒不误触发疑似梗
  const pokeMsg = { kind: 'poke', sender: '系统', text: '[拍一拍] 小明 拍了拍 你', plain: '[拍一拍] 小明 拍了拍 你' };
  assert.equal(isSystemNoticeMessageForMeme(pokeMsg), true);
  const resOnlyPoke = detectSuspectedMeme({
    unreadMessages: [pokeMsg],
    wakeReason: 'poke',
    directedWake: true,
    isPrivate: false,
  });
  assert.equal(resOnlyPoke.suspected, false, '单独拍一拍事件不得被判定为疑似梗');

  const resChatPlusPoke = detectSuspectedMeme({
    unreadMessages: [
      { sender: '群友甲', text: '今天天气不错', plain: '今天天气不错', seq: 1 },
      pokeMsg,
    ],
    wakeReason: 'poke',
    directedWake: true,
    isPrivate: false,
  });
  assert.equal(resChatPlusPoke.suspected, false, 'poke 唤醒不得把群内前序普通闲聊短句误升级为定向抛梗');

  // Issue #204: hasLocalHit 与旧名 localAlreadyMatched 均正确走【接梗提示】而非联网查梗
  const mockMeme = { suspected: true, candidate: '哈基米南北绿豆', abbrevHint: 'hjmnbld', entityHint: '' };
  const hintViaHasLocal = buildSuspectedMemeTurnHint(mockMeme, { hasLocalHit: true, hasNativeSearchWeb: true });
  const hintViaLegacyName = buildSuspectedMemeTurnHint(mockMeme, { localAlreadyMatched: true, hasNativeSearchWeb: true });
  assert.match(hintViaHasLocal, /【接梗提示】/);
  assert.doesNotMatch(hintViaHasLocal, /疑似梗先查后接/);
  assert.equal(hintViaHasLocal, hintViaLegacyName);

  // Issue #202: ctx.menuCatalog 自动收录已启用的宿主内置玩法
  const hostCfg = {
    socialV2: {
      tabletop: { enabled: true, allowPrefixlessTrigger: true, enabledGames: { turtle_soup: true, undercover: false, number_bomb: true } },
      trpg: { enabled: true, ruleSet: 'dnd5e' },
      factCheck: { enabled: true, triggerKeywords: ['求真一下', '核实真假'] },
      idiomAnalyzer: { enabled: true, triggerKeywords: ['解成语'] },
    },
  };
  const builtins = buildBuiltinMenuCatalogEntries(hostCfg);
  assert.deepEqual(builtins.map((e) => e.id), [
    'builtin-tabletop',
    'builtin-trpg',
    'builtin-fact-check',
    'builtin-idiom-analyzer',
    'builtin-video-extractor',
  ]);
  assert.ok(builtins.every((e) => e.builtin === true));
  const ttCmds = builtins[0].menuCommands.map((c) => c.cmd);
  assert.ok(ttCmds.includes('.海龟汤') && ttCmds.includes('.数字炸弹') && !ttCmds.includes('.谁是卧底'));
  assert.match(builtins[0].menuCommands[0].usage, /或/);
  assert.match(builtins[1].description, /DND5E/);
  assert.equal(builtins[2].menuCommands[0].cmd, '求真一下');
  assert.equal(builtins[3].menuCommands[0].cmd, '/成语');

  const tmpExtDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-menu-builtin-')));
  try {
    let liveHostCfg = hostCfg;
    const mgr = createExtensionManager({
      extensionsDir: path.join(tmpExtDir, 'extensions'),
      stateDir: tmpExtDir,
      sandbox: false,
      getCfg: () => liveHostCfg,
    });
    await mgr.init();
    assert.equal(mgr.getMenuCatalog().filter((x) => x.builtin).length, 5);
    liveHostCfg = { socialV2: { tabletop: { enabled: false }, trpg: { enabled: false }, factCheck: { enabled: false }, idiomAnalyzer: { enabled: false }, tools: { sendExtractedVideo: false } } };
    assert.equal(mgr.getMenuCatalog().filter((x) => x.builtin).length, 0, '关闭内置玩法后应实时从 menuCatalog 移除');
    await mgr.close();
  } finally {
    fs.rmSync(tmpExtDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Issues #165, #205 & #206: 同群多用户生图产物独立绑定 + 扩展 recordToHistory 入库 SQLite + 群聊/私聊独立黑白名单模式', async () => {
  const {
    authorizeGeneratedImageTask,
    clearGeneratedImageTasksForTest,
    recordGenerated,
    verifyGeneratedImageResend,
  } = await import('../src/generated-preview.js');
  const { createConfigAndTokenGuard } = await import('../src/bridge/config-and-token-guard.js');
  const { createSnapshotAndNoticesRuntime } = await import('../src/bridge/social-v2-snapshot-and-notices.js');
  const { normalizeAdminQQs, normalizeOwnerQQ } = await import('../src/bridge/bootstrap-fs-and-lock.js');
  const { isGroupSessionKey, parsePlatformKey } = await import('../src/platform-key.js');
  const { createConsoleAdminRoutes } = await import('../src/routes/console-admin.js');

  // 1) Issue #165: 同一群内用户 A 与用户 B 各自发起生图任务，产物严格绑定各自请求者，互不可串单补发
  const tmpImgRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-multiuser-img-')));
  try {
    clearGeneratedImageTasksForTest();
    const wsDir = path.join(tmpImgRoot, 'cat-workspace');
    const brainRoot = path.join(tmpImgRoot, '.gemini', 'antigravity', 'brain');
    const sharedConvDir = path.join(brainRoot, 'conv_shared_group');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(sharedConvDir, { recursive: true });
    const pngTiny = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00,0x00,0x00,0x0d,0x49,0x48,0x44,0x52,0x00,0x00,0x00,0x01,0x00,0x00,0x00,0x01,0x08,0x06,0x00,0x00,0x00,0x1f,0x15,0xc4,0x89,0x00,0x00,0x00,0x0a,0x49,0x44,0x41,0x54,0x78,0x9c,0x63,0x00,0x01,0x00,0x00,0x05,0x00,0x01,0x0d,0x0a,0x2d,0xb4,0x00,0x00,0x00,0x00,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82]);

    const nowBase = Date.now();
    const taskA = authorizeGeneratedImageTask({
      key: 'qq:group:90001',
      requesterUserIds: ['11111'],
      conversationId: 'conv_shared_group',
      now: nowBase,
    });
    const fileA = path.join(wsDir, 'user_a_cat.png');
    fs.writeFileSync(fileA, pngTiny);
    recordGenerated(tmpImgRoot, 'qq:group:90001', `Saved to ${fileA}`, nowBase + 500, {
      requesterUserIds: ['11111'],
      taskId: taskA.taskId,
    });

    const taskB = authorizeGeneratedImageTask({
      key: 'qq:group:90001',
      requesterUserIds: ['22222'],
      conversationId: 'conv_shared_group',
      now: nowBase + 2000,
    });
    const fileB = path.join(wsDir, 'user_b_comic.png');
    fs.writeFileSync(fileB, pngTiny);
    recordGenerated(tmpImgRoot, 'qq:group:90001', `Saved to ${fileB}`, nowBase + 2500, {
      requesterUserIds: ['22222'],
      taskId: taskB.taskId,
    });

    // 共享 brain/<conversationId> 目录下未走 recordGenerated 的原生落盘产物：并发多用户时严禁按 mtime 推测归属
    const brainFileB = path.join(sharedConvDir, 'native_b.png');
    fs.writeFileSync(brainFileB, pngTiny);
    const bTime = (nowBase + 3000) / 1000;
    fs.utimesSync(brainFileB, bTime, bTime);

    assert.equal(verifyGeneratedImageResend({ file: fileA, key: 'group:90001', requesterUserIds: ['11111'], now: nowBase + 4000 }).allowed, true);
    assert.equal(verifyGeneratedImageResend({ file: fileB, key: 'group:90001', requesterUserIds: ['22222'], now: nowBase + 4000 }).allowed, true);
    assert.equal(verifyGeneratedImageResend({ file: fileB, key: 'group:90001', requesterUserIds: ['11111'], now: nowBase + 4000 }).allowed, false, '用户 A 不得补发用户 B 的成图');
    assert.equal(verifyGeneratedImageResend({ file: fileA, key: 'group:90001', requesterUserIds: ['22222'], now: nowBase + 4000 }).allowed, false, '用户 B 不得补发用户 A 的成图');
    assert.equal(verifyGeneratedImageResend({ file: brainFileB, key: 'group:90001', requesterUserIds: ['11111'], brainRoots: [brainRoot], conversationId: 'conv_shared_group', now: nowBase + 4000 }).allowed, false, '共享 brain 目录下未绑定产物不得被用户 A 按时间冒领');
    assert.equal(verifyGeneratedImageResend({ file: brainFileB, key: 'group:90001', requesterUserIds: ['22222'], brainRoots: [brainRoot], conversationId: 'conv_shared_group', now: nowBase + 4000 }).allowed, false, '同群多用户并发时未绑定产物亦禁止按 mtime 推测归属给用户 B');
    recordGenerated(tmpImgRoot, 'qq:group:90001', `Saved to ${brainFileB}`, nowBase + 3500, { requesterUserIds: ['22222'], taskId: taskB.taskId });
    assert.equal(verifyGeneratedImageResend({ file: brainFileB, key: 'group:90001', requesterUserIds: ['22222'], brainRoots: [brainRoot], conversationId: 'conv_shared_group', now: nowBase + 4000 }).allowed, true, '显式绑定至任务 B 后用户 B 可正常补发');
    assert.equal(verifyGeneratedImageResend({ file: brainFileB, key: 'group:90001', requesterUserIds: ['11111'], brainRoots: [brainRoot], conversationId: 'conv_shared_group', now: nowBase + 4000 }).allowed, false, '显式绑定至任务 B 后用户 A 仍被拦截');
    assert.equal(verifyGeneratedImageResend({ file: fileB, key: 'group:90001', requesterUserIds: ['99999'], isOwner: true, now: nowBase + 4000 }).allowed, true, '管理员可跨任务补发');
  } finally {
    clearGeneratedImageTasksForTest();
    fs.rmSync(tmpImgRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  // 2) Issue #205: recordExtensionHistoryV2 同时写入 recentMessages 与 sqliteMemory.recordEvent
  const recordedSqliteEvents = [];
  const convMap = new Map();
  const snapHelper = createSnapshotAndNoticesRuntime({
    isGroupSessionKey,
    parsePlatformKey,
    getCfg: () => ({ ownerQQ: '10000', socialV2: { memoryV2: { enabled: true }, context: { recentLimit: 50 } } }),
    getSocialV2: () => ({ conversations: convMap }),
    getSocialV2State: (k) => {
      if (!convMap.has(k)) convMap.set(k, { unread: [], recentMessages: [], lastUnreadSeq: 0, lastReadThroughSeq: 0 });
      return convMap.get(k);
    },
    saveSocialV2State: () => {},
    sqliteMemory: { recordEvent: (ev) => recordedSqliteEvents.push(ev) },
    ownerContext: { isTargetKey: () => false },
    redactKnownTokensOnly: (s) => String(s ?? ''),
    sanitizeDisplayName: (s) => String(s ?? '').trim(),
    getSelfUserId: () => '88888',
    getSelfDisplayName: () => '哈基米',
    log: () => {},
  });
  const wrote = snapHelper.recordExtensionHistoryV2('qq:group:77777', {
    userMessage: { sender: '群友小王', userId: '33333', text: '/今日运势', plain: '/今日运势', messageId: 'msg-205' },
    replies: [{ extensionId: 'persona-fortune', reply: '大吉：宜撸猫', historySummary: '[今日运势] 大吉：宜撸猫' }],
  });
  assert.equal(wrote, 2);
  assert.equal(recordedSqliteEvents.length, 2, 'recordExtensionHistoryV2 必须将用户触发与扩展摘要双双写入 SQLite raw_events');
  assert.equal(recordedSqliteEvents[0].isSelf, false);
  assert.equal(recordedSqliteEvents[0].groupId, '77777');
  assert.equal(recordedSqliteEvents[0].userId, '33333');
  assert.equal(recordedSqliteEvents[0].messageId, 'msg-205');
  assert.equal(recordedSqliteEvents[1].isSelf, true);
  assert.equal(recordedSqliteEvents[1].text, '[今日运势] 大吉：宜撸猫');

  // 3) Issue #206: 群聊白名单 + 私聊黑名单独立准入控制（loadConfig + allowed + /api/whitelist + 控制台双下拉框）
  const tmpWlRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-split-access-')));
  try {
    const cfgFile = path.join(tmpWlRoot, 'config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
      ownerQQ: 10001,
      accessMode: 'whitelist',
      groupAccessMode: 'whitelist',
      privateAccessMode: 'blacklist',
      allow: { groups: [55555], private: [] },
      deny: { groups: [], private: [66666] },
    }), 'utf8');
    const guard = createConfigAndTokenGuard({
      ROOT: tmpWlRoot,
      safeResolveAgyBinary: () => '',
      setRoleInjectMaxChars: () => {},
      log: () => {},
    });
    const loaded = guard.loadConfig();
    assert.equal(loaded.groupAccessMode, 'whitelist');
    assert.equal(loaded.privateAccessMode, 'blacklist');
    assert.equal(guard.allowed('group', '55555', loaded, 'qq'), true, '白名单群放行');
    assert.equal(guard.allowed('group', '99999', loaded, 'qq'), false, '非白名单群拦截');
    assert.equal(guard.allowed('private', '77777', loaded, 'qq'), true, '私聊黑名单模式下未拉黑陌生好友放行');
    assert.equal(guard.allowed('private', '66666', loaded, 'qq'), false, '私聊黑名单模式下已拉黑好友拦截');

    const adminRoute = createConsoleAdminRoutes({
      ROOT: tmpWlRoot,
      STATE_DIR: tmpWlRoot,
      cfg: loaded,
      allowed: guard.allowed,
      normalizeOwnerQQ,
      normalizeAdminQQs,
      readConfigObject: (f) => JSON.parse(fs.readFileSync(f, 'utf8')),
      atomicWriteJson: (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2), 'utf8'),
      reconcileSessionPolicies: () => {},
      cancelProactiveCheckV2: () => {},
      log: () => {},
    });
    let postWl = null;
    await adminRoute(
      { method: 'POST', headers: {} },
      {},
      new URL('http://localhost/api/whitelist'),
      {
        readBody: async () => ({
          ownerQQ: 10001,
          groupAccessMode: 'blacklist',
          privateAccessMode: 'whitelist',
          allow: { groups: [], private: [88888] },
          deny: { groups: [44444], private: [] },
        }),
        sendJson: (p) => { postWl = p; },
      },
    );
    assert.equal(postWl?.ok, true);
    assert.equal(postWl?.groupAccessMode, 'blacklist');
    assert.equal(postWl?.privateAccessMode, 'whitelist');
    assert.equal(guard.allowed('group', '33333', loaded, 'qq'), true);
    assert.equal(guard.allowed('group', '44444', loaded, 'qq'), false);
    assert.equal(guard.allowed('private', '88888', loaded, 'qq'), true);
    assert.equal(guard.allowed('private', '77777', loaded, 'qq'), false);
  } finally {
    fs.rmSync(tmpWlRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  const fullConsoleHtml = assembleConsoleTemplate(path.join(ROOT, 'public', 'console.html'));
  assert.ok(fullConsoleHtml.includes('id="obGroupAccessMode"'), '控制台缺少群聊准入模式独立下拉框 #obGroupAccessMode');
  assert.ok(fullConsoleHtml.includes('id="obPrivateAccessMode"'), '控制台缺少私聊准入模式独立下拉框 #obPrivateAccessMode');
});

test('Issue #207: VOICE_INTENT_RE 覆盖常见口语求语音表达且不误触被动提及或否定句', () => {
  const positives = [
    '发句语音听听',
    '发一句语音',
    '发一条语音吧',
    '来段语音',
    '来一段语音',
    '来个语音',
    '录条语音听下',
    '用语音说一下',
    '用语音回我',
    '语音回复一下',
    '念给我听',
    '把这段念出来',
    '读给我听',
    '把这段话读出来',
    '想听听你的声音',
    '听你说话',
    '说一句话听听',
    '开口说两句',
  ];
  for (const phrase of positives) {
    const res = sniffWakePromptIntents({
      unreadMessages: [{ sender: '群友', text: phrase, plain: phrase }],
      isPrivate: false,
      isOwner: false,
    });
    assert.equal(res.needsVoice, true, `常见求语音口语应识别为 needsVoice=true: "${phrase}"`);
  }

  const negatives = [
    '刚才那条语音听不清',
    '上面那条语音消息是谁发的',
    '他刚刚发了一条语音',
    '别发语音，我在开会',
    '不要用语音说，直接打字',
    '今天代码终于跑通了',
  ];
  for (const phrase of negatives) {
    const res = sniffWakePromptIntents({
      unreadMessages: [{ sender: '群友', text: phrase, plain: phrase }],
      isPrivate: false,
      isOwner: false,
    });
    assert.equal(res.needsVoice, false, `被动提及语音或否定句不应误判为 needsVoice: "${phrase}"`);
  }
});
