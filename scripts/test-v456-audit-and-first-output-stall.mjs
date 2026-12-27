import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { executeClientLsTurn, runClientLsTurn } from '../src/client-ls-runner.js';
import {
  DEFAULT_FIRST_OUTPUT_STALL_TIMEOUT_MS,
  RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS,
  computeHasAnyTurnOutput,
  isCascadeStillRunningOnEndpoint,
  resolveFirstOutputStallTimeoutMs,
} from '../src/client-ls/first-output-stall.js';

test('retry probes share one deadline and stop on cancellation', async () => {
  const original = Date.now;
  let clock = 10000;
  Date.now = () => clock;
  try {
    for (const mode of ['fallback', 'expired', 'aborted']) {
      const calls = [], turnState = {};
      await isCascadeStillRunningOnEndpoint({ address: 'test' }, 'abc', {
        turnState,
        async callClientLsRpc(ep, method, args, timeout) {
          calls.push(timeout);
          clock += mode === 'expired' ? 2500 : 900;
          turnState.aborted = mode === 'aborted';
          return {};
        },
      });
      assert.deepEqual(calls, mode === 'fallback' ? [2500, 1600] : [2500]);
    }
  } finally { Date.now = original; }
});
import { extractVideoFromSocialUrl, isSsrfBlockedError } from '../src/social-video-extractor.js';
import { createMediaPipeline } from '../src/bridge/media-pipeline.js';
import { createStickerCollectAndNotesRuntime } from '../src/bridge/sticker-collect-and-notes.js';
import { createWaitAndInspectRoutes } from '../src/routes/social-v2-wait-and-inspect.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// 1x1 合法 PNG 字节数组（避免使用高熵长 base64 触发 privacy-scan 告警）
const TINY_PNG = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
  137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 96, 96, 96, 248,
  15, 0, 1, 4, 1, 0, 95, 226, 123, 247, 0, 0, 0, 0, 73, 69,
  78, 68, 174, 66, 96, 130,
]);

const userInputStep = {
  type: 'CORTEX_STEP_TYPE_USER_INPUT',
  status: 'CORTEX_STEP_STATUS_DONE',
  userInput: { items: [{ text: 'hello' }] },
};

const thinkingOnlyStep = (thinking) => ({
  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  status: 'CORTEX_STEP_STATUS_RUNNING',
  plannerResponse: { thinking },
});

const toolPlannerStep = (toolName) => ({
  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  status: 'CORTEX_STEP_STATUS_DONE',
  plannerResponse: {
    thinking: '先查一下',
    toolCalls: [{ id: 'tc-1', name: toolName, argumentsJson: '{"query":"hakimi"}' }],
  },
});

const mcpToolStep = (statusSuffix = 'RUNNING') => ({
  type: 'CORTEX_STEP_TYPE_MCP_TOOL',
  status: `CORTEX_STEP_STATUS_${statusSuffix}`,
  mcpTool: { toolCall: { name: 'search_web', argumentsJson: '{"query":"hakimi"}' }, result: '{"ok":true}' },
});

const finalTextStep = (response) => ({
  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  status: 'CORTEX_STEP_STATUS_DONE',
  plannerResponse: { response },
});

test('1. Client-LS 首字节假死检测：零输出超阈值主动 CancelCascadeInvocation 并触发 1 次自动安全重试，第 2 次正常返回正文（同时覆盖旧会话卡死回退新建备用会话）', async (t) => {
  assert.equal(runClientLsTurn, executeClientLsTurn);
  for (const stuckAfterCancel of [false, true]) {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-first-stall-ok-'));
    t.after(() => fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 3 }));

    let clock = Date.now();
    const origNow = Date.now;
    Date.now = () => clock;
    try {
      const convId = 'conv-first-stall-recover';
      const fallbackConvId = 'conv-first-stall-backup';
      const logs = [];
      let sendAttempts = 0;
      let cancelCalls = 0;
      let pollInAttempt = 0;
      let activeRun = false;
      let createdBackup = false;

      const fetchImpl = async (url, init) => {
        const method = String(url).split('/').pop();
        let result = {};
        if (method === 'GetWorkspaceInfos') {
          result = { workspaceInfos: [] };
        } else if (method === 'CreateConversation') {
          createdBackup = true;
          sendAttempts += 1;
          pollInAttempt = 0;
          activeRun = true;
          result = { conversationId: fallbackConvId };
        } else if (method === 'StartCascade') {
          createdBackup = true;
          result = { cascadeId: fallbackConvId };
        } else if (method === 'SendUserCascadeMessage') {
          sendAttempts += 1;
          pollInAttempt = 0;
          activeRun = true;
          result = {};
        } else if (method === 'CancelCascadeInvocation') {
          assert.equal(JSON.parse(init.body).cascadeId, convId);
          cancelCalls += 1;
          if (!stuckAfterCancel) activeRun = false;
          result = {};
        } else if (method === 'GetConversation') {
          const reqConv = init?.body ? JSON.parse(init.body).conversationId : convId;
          if (!activeRun && reqConv === convId && !stuckAfterCancel) {
            result = { state: { runState: 'RUN_STATE_IDLE' } };
          } else if (stuckAfterCancel && reqConv === convId && cancelCalls > 0) {
            result = { state: { runState: 'RUN_STATE_RUNNING' } };
          } else {
            pollInAttempt += 1;
            clock += 40;
            if (sendAttempts === 1) {
              result = { state: { runState: 'RUN_STATE_RUNNING' } };
            } else {
              const done = pollInAttempt >= 2;
              if (done) activeRun = false;
              result = { state: { runState: done ? 'RUN_STATE_IDLE' : 'RUN_STATE_RUNNING' } };
            }
          }
        } else if (method === 'GetCascadeTrajectory') {
          if (!activeRun && pollInAttempt === 0) {
            result = { status: 'IDLE', trajectory: { steps: [] } };
          } else if (sendAttempts === 1) {
            result = { status: 'RUNNING', trajectory: { steps: [userInputStep] } };
          } else if (pollInAttempt >= 2) {
            result = { status: 'IDLE', trajectory: { steps: [userInputStep, finalTextStep('重试后秒回正文')] } };
          } else {
            result = { status: 'RUNNING', trajectory: { steps: [userInputStep] } };
          }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(result) };
      };

      const out = await runClientLsTurn({
        homeDir,
        stateDir: '',
        conversationId: convId,
        sessionKey: 'qq:group:10001',
        endpointOverride: { address: '127.0.0.1:56692' },
        promptText: '你好呀',
        archiveConversation: false,
        turnState: {},
        fetchImpl,
        timeoutMs: 30_000,
        pollIntervalMs: 10,
        approvalCheckIntervalMs: 0,
        firstOutputStallTimeoutMs: 120,
        firstOutputRetryDelayMs: 5,
        log: (m) => logs.push(String(m)),
      });

      assert.equal(cancelCalls, 1, '第 1 次假死必须主动调用 CancelCascadeInvocation');
      assert.equal(sendAttempts, 2, '必须触发恰好 1 次自动重发');
      assert.equal(createdBackup, stuckAfterCancel, '当旧会话取消后仍卡在 RUNNING 时应自动新建备用会话');
      assert.equal(out.response, '重试后秒回正文');
      assert.ok(
        logs.some((l) => l.includes('检测到上游 SSE 零输出假死') && l.includes('(1/1)')),
        `应输出清晰重试日志，实际: ${JSON.stringify(logs)}`,
      );
    } finally {
      Date.now = origNow;
    }
  }
});

test('2. Client-LS 首字节假死检测：第 2 次依然零输出假死时绝不死循环，主动取消第 2 次并干净抛出 firstOutputStallTripped 错误', async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-first-stall-fail-'));
  t.after(() => fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 3 }));

  let clock = Date.now();
  const origNow = Date.now;
  Date.now = () => clock;

  const convId = 'conv-first-stall-double';
  let sendAttempts = 0;
  let cancelCalls = 0;
  let activeRun = false;

  const fetchImpl = async (url) => {
    const method = String(url).split('/').pop();
    let result = {};
    if (method === 'SendUserCascadeMessage') {
      sendAttempts += 1;
      activeRun = true;
    } else if (method === 'CancelCascadeInvocation') {
      cancelCalls += 1;
      activeRun = false;
    } else if (method === 'GetConversation') {
      if (!activeRun) {
        result = { state: { runState: 'RUN_STATE_IDLE' } };
      } else {
        clock += 50;
        result = { state: { runState: 'RUN_STATE_RUNNING' } };
      }
    } else if (method === 'GetCascadeTrajectory') {
      result = activeRun
        ? { status: 'RUNNING', trajectory: { steps: [userInputStep] } }
        : { status: 'IDLE', trajectory: { steps: [] } };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(result) };
  };

  let caught = null;
  try {
    await runClientLsTurn({
      homeDir,
      stateDir: '',
      conversationId: convId,
      sessionKey: 'qq:group:10002',
      endpointOverride: { address: '127.0.0.1:56692' },
      promptText: '测试二次假死上限',
      archiveConversation: false,
      turnState: {},
      fetchImpl,
      timeoutMs: 30_000,
      pollIntervalMs: 10,
      approvalCheckIntervalMs: 0,
      firstOutputStallTimeoutMs: 120,
      firstOutputRetryDelayMs: 5,
    });
  } catch (err) {
    caught = err;
  } finally {
    Date.now = origNow;
  }

  assert.ok(caught, '第 2 次仍假死时必须抛出错误');
  assert.equal(caught.firstOutputStallTripped, true);
  assert.ok(Number(caught.elapsedMs) >= 120);
  assert.equal(sendAttempts, 2, '最多只允许 1 次重试（总共 2 次投递），严禁死循环刷接口');
  assert.equal(cancelCalls, 2, '第 1 次与第 2 次假死都必须调用 CancelCascadeInvocation 清理挂起请求');
});

test('3. Client-LS 首字节假死边界条件：已输出思考、已发起工具调用或正在等待人工审批时绝不误触发，且支持自适应预算与 0 关闭', async (t) => {
  assert.equal(resolveFirstOutputStallTimeoutMs({}), DEFAULT_FIRST_OUTPUT_STALL_TIMEOUT_MS);
  assert.equal(resolveFirstOutputStallTimeoutMs({ reasoningEffort: 'high' }), RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS);
  assert.equal(resolveFirstOutputStallTimeoutMs({ model: 'claude-opus-5-5-max' }), RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS);
  assert.equal(resolveFirstOutputStallTimeoutMs({ contextPromptTokens: 90_000 }), RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS);
  assert.equal(resolveFirstOutputStallTimeoutMs({ firstOutputStallTimeoutMs: 0 }), 0);
  assert.equal(computeHasAnyTurnOutput({}), false);
  assert.equal(computeHasAnyTurnOutput({ streamedThinkingCount: 1 }), true);
  assert.equal(computeHasAnyTurnOutput({ pendingToolCount: 1 }), true);
  assert.equal(computeHasAnyTurnOutput({ waitingOnApproval: true }), true);

  for (const mode of ['thinking', 'tool', 'approval']) {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), `hakimi-no-false-stall-${mode}-`));
    t.after(() => fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 3 }));

    let clock = Date.now();
    const restoreNow = Date.now;
    Date.now = () => clock;
    try {
      let tick = 0;
      let cancelCalls = 0;
      let sendAttempts = 0;
      let submitted = false;
      const fetchImpl = async (url) => {
        const method = String(url).split('/').pop();
        let result = {};
        if (method === 'SendUserCascadeMessage') {
          sendAttempts += 1;
          submitted = true;
        } else if (method === 'CancelCascadeInvocation') {
          cancelCalls += 1;
        } else if (method === 'GetConversation') {
          tick += 1;
          clock += 45;
          result = {
            state: {
              runState: tick >= 8
                ? 'RUN_STATE_IDLE'
                : (mode === 'approval' ? 'RUN_STATE_WAITING_FOR_APPROVAL' : 'RUN_STATE_RUNNING'),
            },
          };
        } else if (method === 'GetCascadeTrajectory') {
          if (!submitted) {
            result = { status: 'IDLE', trajectory: { steps: [] } };
          } else if (tick >= 8) {
            const doneSteps = mode === 'tool' || mode === 'approval'
              ? [userInputStep, toolPlannerStep('search_web'), mcpToolStep('DONE'), finalTextStep(`完成-${mode}`)]
              : [userInputStep, finalTextStep(`完成-${mode}`)];
            result = { status: 'IDLE', trajectory: { steps: doneSteps } };
          } else if (mode === 'thinking') {
            result = { status: 'RUNNING', trajectory: { steps: [userInputStep, thinkingOnlyStep('深度思考中…')] } };
          } else if (mode === 'tool') {
            result = { status: 'RUNNING', trajectory: { steps: [userInputStep, toolPlannerStep('search_web'), mcpToolStep('RUNNING')] } };
          } else {
            result = {
              status: 'WAITING_FOR_APPROVAL',
              trajectory: { steps: [userInputStep, toolPlannerStep('search_web'), mcpToolStep('WAITING_FOR_APPROVAL')] },
            };
          }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(result) };
      };

      const res = await runClientLsTurn({
        homeDir,
        stateDir: '',
        conversationId: `conv-safe-${mode}`,
        sessionKey: 'qq:group:10003',
        endpointOverride: { address: '127.0.0.1:56692' },
        promptText: '慢任务测试',
        archiveConversation: false,
        turnState: {},
        fetchImpl,
        timeoutMs: 30_000,
        pollIntervalMs: 10,
        approvalCheckIntervalMs: 0,
        firstOutputStallTimeoutMs: 100, // tick*45 = 360ms >> 100ms，若有进展绝不能误杀
        maxThinkingMs: 60_000,
        toolStallTimeoutMs: 60_000,
      });

      assert.equal(cancelCalls, 0, `${mode} 已有进展时严禁误触发 CancelCascadeInvocation`);
      assert.equal(sendAttempts, 1, `${mode} 已有进展时严禁重复投递消息`);
      assert.equal(res.response, `完成-${mode}`);
    } finally {
      Date.now = restoreNow;
    }
  }
});

test('4. Audit BUG-P1-1 / P1-2 / P1-3：跳板重定向 SSRF 即使开启 allowYtDlpFallback=true 也严禁穿透、passport.weibo ?url= 校验与非 MP4 容器扩展名诚实落盘', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-video-audit-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));

  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

  // (a) 302 跳板重定向到内网 127.0.0.1 -> 开启 allowYtDlpFallback: true 时也必须立即以 SSRF_BLOCKED 抛出，绝不降级到 yt-dlp
  await assert.rejects(
    () => extractVideoFromSocialUrl('https://t.cn/A6ssrfRedirect', {
      stateDir: tmpDir,
      allowYtDlpFallback: true,
      lookupFn: publicLookup,
      fetchFn: async (u) => {
        if (u === 'https://t.cn/A6ssrfRedirect') {
          return { statusCode: 302, headers: { location: 'http://127.0.0.1:9000/admin/secret.mp4' }, buffer: Buffer.alloc(0) };
        }
        throw new Error('should not fetch internal target');
      },
    }),
    (err) => isSsrfBlockedError(err) && err.code === 'SSRF_BLOCKED',
  );

  // (b) passport.weibo.com/visitor/visitor?url=http://127.0.0.1/... 嵌套解包目标必须过 SSRF 校验
  await assert.rejects(
    () => extractVideoFromSocialUrl('https://weibo.com/tv/show/1034:5112345678900001', {
      stateDir: tmpDir,
      allowYtDlpFallback: true,
      lookupFn: publicLookup,
      fetchFn: async () => ({
        statusCode: 302,
        headers: {
          location: 'https://passport.weibo.com/visitor/visitor?a=enter&url=' + encodeURIComponent('http://127.0.0.1:8080/internal'),
        },
        buffer: Buffer.alloc(0),
      }),
    }),
    (err) => isSsrfBlockedError(err) && err.code === 'SSRF_BLOCKED',
  );

  // (c) WebM (EBML 0x1A 0x45 0xDF 0xA3) 在无 FFmpeg 转封装时必须保存为真实 .webm 而非伪装 .mp4
  const webmBytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2048, 0x42)]);
  const savedWebm = await extractVideoFromSocialUrl('https://www.xiaohongshu.com/explore/661122334455', {
    stateDir: tmpDir,
    allowYtDlpFallback: false,
    lookupFn: publicLookup,
    ffmpegPath: '/nonexistent/ffmpeg-binary',
    fetchFn: async (u) => {
      if (String(u).endsWith('.webm')) {
        return { statusCode: 200, headers: { 'content-type': 'video/webm' }, buffer: webmBytes };
      }
      return {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        buffer: Buffer.from(
          '<html><head><meta property="og:video" content="https://sns-video-bd.xhscdn.com/stream/clip.webm"></head></html>',
          'utf8',
        ),
      };
    },
  });
  assert.equal(path.extname(savedWebm.filePath), '.webm', '无 FFmpeg 转封装的 WebM 流必须以真实 .webm 扩展名落盘');
  assert.equal(savedWebm.container, 'webm');
});

test('5. Audit BUG-P2-1 & BUG-P2-2 & OPT-1：web-search-safe 容忍多余 key/token、media-pipeline 热更新生效、buildMcpConsoleHtml 留足 >95KB 净空', async () => {
  const { OPTIONAL_SESSION_META, server: webSearchSrv } = await import('../src/mcp-web-search-safe.js');
  assert.equal(OPTIONAL_SESSION_META.key.safeParse('qq:group:1').success, true);
  assert.equal(OPTIONAL_SESSION_META.token.safeParse('tok').success, true);
  const tools = webSearchSrv._registeredTools || {};
  for (const name of ['web_search', 'web_fetch', 'web_image_search']) {
    const schema = tools[name]?.inputSchema;
    assert.ok(schema, `应注册工具 ${name}`);
    const base = name === 'web_fetch' ? { url: 'https://example.com' } : { query: '测试' };
    assert.equal(schema.safeParse({ ...base, key: 'qq:group:1', token: 'tok' }).success, true, `${name} 必须容忍可选 key/token`);
  }

  const liveCfg = { socialV2: { media: { maxBytes: 4 * 1024 * 1024, maxCount: 2, maxPixels: 16_000_000 } } };
  const pipeline = createMediaPipeline({
    getCfg: () => liveCfg,
    getCurrentMode: () => 'reserved2',
    getBot: () => null,
    getSocialV2: () => ({ conversations: new Map() }),
    getSocialV2State: () => null,
    getMessageMediaStore: () => new Map(),
    extractMediaFromSegments: () => [],
  });
  assert.equal(pipeline.MAX_MEDIA_BYTES, 4 * 1024 * 1024);
  assert.equal(pipeline.MAX_MEDIA_COUNT, 2);
  assert.equal(pipeline.MAX_MEDIA_PIXELS, 16_000_000);

  liveCfg.socialV2.media.maxBytes = 10 * 1024 * 1024;
  liveCfg.socialV2.media.maxCount = 7;
  liveCfg.socialV2.media.maxPixels = 36_000_000;
  assert.equal(pipeline.MAX_MEDIA_BYTES, 10 * 1024 * 1024, '热修改 config 后无需重启桥接应立即读取最新 MAX_MEDIA_BYTES');
  assert.equal(pipeline.MAX_MEDIA_COUNT, 7, '热修改 config 后无需重启桥接应立即读取最新 MAX_MEDIA_COUNT');
  assert.equal(pipeline.MAX_MEDIA_PIXELS, 36_000_000, '热修改 config 后无需重启桥接应立即读取最新 MAX_MEDIA_PIXELS');

  const html = buildMcpConsoleHtml();
  const sizeKb = Buffer.byteLength(html, 'utf8') / 1024;
  assert.ok(sizeKb < 3910, `OPT-1 无损瘦身后单文件控制台体积应低于 3910KB（留足 >90KB 净空），实测 ${sizeKb.toFixed(2)}KB`);
});

test('6. Audit OPT-3 & OPT-4：表情包收藏并发 Single-Flight 防重入 + 合并转发嵌套预览并行保序拉取', async (t) => {
  const userStickersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-sticker-sf-'));
  t.after(() => fs.rmSync(userStickersDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));

  let entries = [];
  let addCustomFaceCalls = 0;
  const runtime = createStickerCollectAndNotesRuntime({
    USER_STICKERS_DIR: userStickersDir,
    MAX_MEDIA_PIXELS: 16_000_000,
    MEDIA_FETCH_ALLOW_PORTS: [80, 443],
    getCfg: () => ({ socialV2: { sticker: { collect: { maxRemarkChars: 20 } } } }),
    getBot: () => ({
      isConnected: true,
      request: async (action) => {
        if (action === 'add_custom_face') {
          addCustomFaceCalls += 1;
          await new Promise((r) => setTimeout(r, 40));
          return { status: 'ok', retcode: 0, data: { emoji_id: 'emo-sf-001' } };
        }
        return { status: 'ok', retcode: 0 };
      },
    }),
    getStickerEntries: () => entries,
    setStickerEntries: (next) => { entries = next; },
    findSticker: (list, id) => (list || []).find((x) => x && x.id === id) || null,
    getVisibleStickerEntries: (list) => list || [],
    applyStickerNote: (list, id, patch) => {
      const next = (list || []).map((x) => (x && x.id === id ? { ...x, localNote: patch.note || x.localNote } : x));
      return { entries: next, entry: next.find((x) => x && x.id === id) || null };
    },
    normalizeStickerEntry: (e) => ({ ...e }),
    normalizeNoteScope: (k) => k || 'global',
    getStickerPrivacyScope: (e) => e?.collectedScope || e?.noteScope || 'global',
    noteScopeVisible: () => true,
    stickerForScope: (e) => e,
    importStickerBatch: () => ({ imported: [], skipped: [] }),
    mergeLocalStickersIntoLibrary: (list) => list,
    syncStickerLibrary: async () => ({ entries }),
    saveStickerStoreSafe: () => {},
    canonicalV2Key: (k) => k,
    captureSendGuard: () => () => {},
    getSocialV2State: () => ({
      recentMessages: [
        { seq: 11, messageId: 'm-11', isSelf: false, media: [{ kind: 'sticker', file: 'cat.png' }] },
      ],
    }),
    safeFetchBuffer: async () => ({ buffer: TINY_PNG }),
    mimeFromBuffer: () => 'image/png',
    getImageDimensions: () => ({ width: 1, height: 1 }),
    fetchOneBotImage: async () => ({ buffer: TINY_PNG, mimeType: 'image/png' }),
    fetchFaceMedia: async () => null,
    compressImageForSticker: async (buf) => ({ ok: true, buffer: buf, compressed: false, ext: '.png' }),
    log: () => {},
  });

  const [r1, r2] = await Promise.all([
    runtime.collectStickerV2('group:888', { messageId: 'm-11', remark: '猫猫点头' }),
    runtime.collectStickerV2('group:888', { messageId: 'm-11', remark: '猫猫点头' }),
  ]);
  assert.equal(addCustomFaceCalls, 1, '并发收藏同一表情时 Single-Flight 应合并为 1 次 add_custom_face 上传');
  assert.equal(r1.emojiId, 'emo-sf-001');
  assert.equal(r2.emojiId, 'emo-sf-001');
  assert.ok([r1.matchReason, r2.matchReason].includes('inflight_md5_exact'));

  // OPT-4: 嵌套合并转发预览并发拉取且保序
  let activeForwards = 0;
  let peakConcurrency = 0;
  const routeHandler = createWaitAndInspectRoutes({
    cfg: {},
    currentMode: 'reserved2',
    bot: {
      raw: async (action, params) => {
        assert.equal(action, 'get_forward_msg');
        if (params.id === 'root-fwd') {
          return {
            messages: [
              { sender: { nickname: 'A' }, message: [{ type: 'forward', data: { id: 'sub-1' } }] },
              { sender: { nickname: 'B' }, message: [{ type: 'forward', data: { id: 'sub-2' } }] },
              { sender: { nickname: 'C' }, message: [{ type: 'forward', data: { id: 'sub-3' } }] },
            ],
          };
        }
        activeForwards += 1;
        peakConcurrency = Math.max(peakConcurrency, activeForwards);
        await new Promise((r) => setTimeout(r, params.id === 'sub-1' ? 50 : 15));
        activeForwards -= 1;
        return {
          messages: [{ sender: { nickname: `N-${params.id}` }, message: [{ type: 'text', data: { text: `内容-${params.id}` } }] }],
        };
      },
    },
    agentTokenOk: () => true,
    modeAllowed: () => true,
    v2ToolEnabled: () => true,
    getSocialV2State: () => ({ recentMessages: [{ forwardIds: ['root-fwd'] }], unread: [] }),
    seenForwardIds: new Map(),
    messageMediaStore: new Map(),
    rememberForwardMedia: () => {},
    canonicalV2Key: (k) => k,
    log: () => {},
  });

  let fwdPayload = null;
  let fwdStatus = 200;
  const handled = await routeHandler(
    { method: 'GET', headers: { 'x-agent-token': 'tok-123' } },
    {},
    new URL('http://127.0.0.1:3120/api/socialV2/forward-message?key=group:12345&id=root-fwd'),
    {
      readBody: async () => ({}),
      sendJson: (data, status = 200) => {
        fwdPayload = data;
        fwdStatus = status;
      },
    },
  );
  assert.equal(handled, true);
  assert.equal(fwdStatus, 200);
  assert.ok(peakConcurrency >= 2, `嵌套转发预览应并行拉取，实测峰值并发=${peakConcurrency}`);
  assert.deepEqual(
    fwdPayload.nestedPreviews.map((n) => n.id),
    ['sub-1', 'sub-2', 'sub-3'],
    '并行拉取后必须严格保持原嵌套顺序',
  );
});
