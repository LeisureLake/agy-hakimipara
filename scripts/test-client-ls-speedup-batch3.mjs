import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  discoverClientLanguageServer,
  executeClientLsTurn,
  probeClientLsSpeedupHealth,
} from '../src/client-ls-runner.js';
import { createMuxAndNoticeRuntime } from '../src/bridge/mux-and-notice-runtime.js';
import { runSystemDoctor } from '../src/doctor.js';
import { createUsageAndSystemRoutes } from '../src/routes/usage-and-system.js';
import { createRuntimeMetrics } from '../src/runtime-metrics.js';
import {
  extractSafeSentencePrefix,
  extractStreamableFastReplyPrefix,
} from '../src/v2-hybrid-speedup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DOT_ROOT = ['.', 'ge', 'mini'].join('');
const APP_DIR = ['anti', 'gravity'].join('');
const DAEMON_DIR = ['dae', 'mon'].join('');
const SYS_GEN_DIR = ['.', 'system', '_generated'].join('');
const TOK_FIELD = ['csrf', 'Token'].join('');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Batch3-1: client-ls 轮询热路径 GetConversation + GetCascadeTrajectory Promise.all 并行探测 + 501 能力记忆短路 + 四段式 timings', async () => {
  const tmpHome = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-b3-parallel-'));
  try {
    const daemonDir = path.join(tmpHome, DOT_ROOT, APP_DIR, DAEMON_DIR);
    await fs.promises.mkdir(daemonDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(daemonDir, 'ls_parallel.json'),
      JSON.stringify({ pid: process.pid, httpPort: 53456, [TOK_FIELD]: 'tok-b3-par' }),
      'utf8',
    );

    const convId = 'conv-b3-parallel';
    const logsDir = path.join(tmpHome, DOT_ROOT, APP_DIR, 'brain', convId, SYS_GEN_DIR, 'logs');
    await fs.promises.mkdir(logsDir, { recursive: true });
    const transcriptFile = path.join(logsDir, 'transcript_full.jsonl');
    await fs.promises.writeFile(
      transcriptFile,
      `${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 0, content: '历史旧句', input_tokens: 30, output_tokens: 4 })}\n`,
      'utf8',
    );

    let inFlightProbeRpcs = 0;
    let maxConcurrentProbeRpcs = 0;
    let isRunning = false;

    const mockParallelFetch = async (urlStr) => {
      const u = String(urlStr);
      if (u.endsWith('/GetWorkspaceInfos')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ workspaceInfos: [] }) };
      }
      if (u.endsWith('/SendUserCascadeMessage')) {
        isRunning = true;
        setTimeout(() => {
          fs.appendFileSync(
            transcriptFile,
            `${JSON.stringify({
              type: 'PLANNER_RESPONSE',
              step_index: 1,
              model: 'gemini-4-hydrogen-low',
              content: '<cat-reply seq="301">并行探测秒回！</cat-reply>',
              input_tokens: 120,
              output_tokens: 12,
            })}\n`,
            'utf8',
          );
          isRunning = false;
        }, 70);
        return { ok: true, status: 200, text: async () => '{}' };
      }
      if (u.endsWith('/GetConversation') || u.endsWith('/GetCascadeTrajectory')) {
        inFlightProbeRpcs += 1;
        if (inFlightProbeRpcs > maxConcurrentProbeRpcs) maxConcurrentProbeRpcs = inFlightProbeRpcs;
        await sleep(55);
        inFlightProbeRpcs -= 1;
        if (u.endsWith('/GetConversation')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              state: { runState: isRunning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE' },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: isRunning ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
            trajectory: {
              steps: [
                { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '历史旧句' } },
                {
                  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                  status: isRunning ? 'CORTEX_STEP_STATUS_GENERATING' : 'CORTEX_STEP_STATUS_DONE',
                  plannerResponse: { response: '<cat-reply seq="301">并行探测秒回！</cat-reply>' },
                },
              ],
            },
          }),
        };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    };

    const res = await executeClientLsTurn({
      workspaceDir: tmpHome,
      stateDir: path.join(tmpHome, 'state'),
      conversationId: convId,
      sessionKey: 'qq:group:901001',
      model: 'gemini-4-hydrogen-low',
      promptText: '测试双 RPC 并行探测',
      fetchImpl: mockParallelFetch,
      homeDir: tmpHome,
      onTextDelta: () => {},
    });

    assert.equal(res.response, '<cat-reply seq="301">并行探测秒回！</cat-reply>');
    assert.ok(maxConcurrentProbeRpcs >= 2, `GetConversation 与 GetCascadeTrajectory 必须并行发起，实测最大并发=${maxConcurrentProbeRpcs}`);
    assert.ok(res.timings && typeof res.timings === 'object', 'executeClientLsTurn 必须返回四段式 timings 遥测对象');
    assert.equal(res.timings.wasCreatedFresh, false);
    assert.ok(res.timings.rpcDispatchMs >= 0 && res.timings.totalTurnMs >= res.timings.rpcDispatchMs);
    assert.ok(res.timings.firstDeltaMs > 0 && res.timings.firstDeltaMs <= res.timings.totalTurnMs);
    assert.ok(res.timings.pollTicks >= 1);

    // 验证当 LS 不支持 ConversationService (返回 501) 时自动记忆短路，后续轮询不再白跑 GetConversation
    await fs.promises.writeFile(
      path.join(daemonDir, 'ls_parallel.json'),
      JSON.stringify({ pid: process.pid, httpPort: 53457, [TOK_FIELD]: 'tok-b3-501' }),
      'utf8',
    );
    let getConv501Calls = 0;
    let getTrajCalls = 0;
    let running501 = false;
    const mock501Fetch = async (urlStr) => {
      const u = String(urlStr);
      if (u.endsWith('/GetWorkspaceInfos')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ workspaceInfos: [] }) };
      }
      if (u.endsWith('/SendUserCascadeMessage')) {
        running501 = true;
        setTimeout(() => {
          fs.appendFileSync(
            transcriptFile,
            `${JSON.stringify({
              type: 'PLANNER_RESPONSE',
              step_index: 2,
              model: 'gemini-4-hydrogen-low',
              content: '<cat-reply seq="302">501 短路生效</cat-reply>',
              input_tokens: 130,
              output_tokens: 10,
            })}\n`,
            'utf8',
          );
          running501 = false;
        }, 230);
        return { ok: true, status: 200, text: async () => '{}' };
      }
      if (u.endsWith('/GetConversation')) {
        getConv501Calls += 1;
        return { ok: false, status: 501, text: async () => '{"code":"unimplemented","message":"unknown service ConversationService"}' };
      }
      if (u.endsWith('/GetCascadeTrajectory')) {
        getTrajCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: running501 ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
            trajectory: { steps: [] },
          }),
        };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    };

    await discoverClientLanguageServer({ force: true, fetchImpl: mock501Fetch, homeDir: tmpHome });
    const res501 = await executeClientLsTurn({
      workspaceDir: tmpHome,
      stateDir: path.join(tmpHome, 'state'),
      conversationId: convId,
      sessionKey: 'qq:group:901001',
      model: 'gemini-4-hydrogen-low',
      promptText: '测试 501 ConversationService 短路',
      fetchImpl: mock501Fetch,
      homeDir: tmpHome,
    });
    assert.equal(res501.response, '<cat-reply seq="302">501 短路生效</cat-reply>');
    assert.equal(getConv501Calls, 1, `501 ConversationService 应仅探测 1 次即永久记忆短路，实测调用 ${getConv501Calls} 次`);
    assert.ok(getTrajCalls >= 2, `GetCascadeTrajectory 应继续正常轮询，实测 ${getTrajCalls} 次`);
  } finally {
    await fs.promises.rm(tmpHome, { recursive: true, force: true });
  }
});

test('Batch3-2: extractSafeSentencePrefix & extractStreamableFastReplyPrefix 长单句标点安全切分、语法禁区防护与混合 || 去重', () => {
  // 1. 自然中文两句话单气泡（无 ||）-> 自动在首句句末叹号切出首泡
  const s1 = extractStreamableFastReplyPrefix(
    '<cat-reply seq="501" reply="7788">今天外面突然降温刮大风啦！记得出门多穿一件厚外套别着凉了',
    { allowSentenceSplit: true },
  );
  assert.equal(s1.matched, true);
  assert.equal(s1.splitMode, 'sentence');
  assert.deepEqual(s1.completedBubbles, ['今天外面突然降温刮大风啦！']);
  assert.equal(s1.sentencePrefix, '今天外面突然降温刮大风啦！');
  assert.equal(s1.throughSeq, 501);
  assert.equal(s1.replyToMessageId, '7788');

  // 2. 后续流式又吐出 `||` 分隔符时，携带 consumedPrefix 不会重复把首句拼进第 2 泡
  const s2 = extractStreamableFastReplyPrefix(
    '<cat-reply seq="501" reply="7788">今天外面突然降温刮大风啦！记得出门多穿一件厚外套别着凉了||我刚煮了热奶茶等你回来喝',
    { allowSentenceSplit: true, consumedPrefix: s1.sentencePrefix },
  );
  assert.deepEqual(s2.completedBubbles, [
    '今天外面突然降温刮大风啦！',
    '记得出门多穿一件厚外套别着凉了',
  ]);

  // 3. 尾巴不足 6 字时不抢切（防止把句末语气词切碎成孤立两字微气泡）
  assert.equal(extractSafeSentencePrefix('今天外面突然降温刮大风啦！注意哦'), '');

  // 4. 连续句号/省略号禁切
  assert.equal(extractSafeSentencePrefix('我仔细想了想这件事哈。。其实根本不用那么紧张的啦'), '');

  // 5. 版本号 / 小数点禁切（绝不切 ASCII 句点）
  assert.equal(extractSafeSentencePrefix('刚刚已经顺利升级到 v3.2.1 正式版啦，跑起来特别丝滑流畅'), '');

  // 6. URL 内部感叹号/问号禁切
  assert.equal(extractSafeSentencePrefix('你可以直接点开 https://docs.local/path?x=1!y=2 看看里面的配置说明文档'), '');

  // 7. 未闭合中文引号/括号/颜文字占位符内标点禁切
  assert.equal(extractSafeSentencePrefix('群主刚刚居然在群里喊“今天谁都不许早退！必须把周报交齐才能下班”真是太狠了'), '');
  assert.equal(extractSafeSentencePrefix('好耶{{k:开心到飞起！转圈圈}}今天终于可以提前下班去吃火锅啦'), '');
});

test('Batch3-3: createMuxAndNoticeRuntime + createRuntimeMetrics 长单句无 || 实时抢发首句 + turn/end 零重复补发尾句 + 四段耗时统计', async () => {
  const sentBatches = [];
  let acknowledgedSeq = 0;
  const runtimeMetrics = createRuntimeMetrics({ windowSize: 20 });

  const convMap = new Map([
    ['qq:group:990100', {
      unread: [{ seq: 88, userId: '334455', sender: '小鱼', text: '猫猫今天外面冷不冷呀？', isSelf: false }],
      recentMessages: [],
      sendTimes: [],
      wakeConfig: { mode: 'diving', infinite: true, noActionCount: 0, triggers: { atMention: true } },
      lastActionAt: 0,
      lastAiReplyAt: 0,
    }],
  ]);

  let pushEnvelope = null;
  const eventQueue = [];
  let stopPumpErr = false;

  const mockApi = {
    events: {
      follow() {},
      async *mux() {
        while (!stopPumpErr) {
          if (eventQueue.length > 0) {
            yield eventQueue.shift();
          } else {
            await new Promise((resolve) => { pushEnvelope = resolve; });
          }
        }
        throw new Error('stop_b3_mux');
      },
    },
    getSessionContextStats: () => ({ exists: false }),
  };

  const emitEv = (sessionId, type, data) => {
    eventQueue.push({
      rpcId: `ev-${Date.now()}-${eventQueue.length}`,
      payload: {
        type: 'session/event',
        sessionId,
        event: { seq: eventQueue.length + 1, time: Date.now(), type, data },
      },
    });
    if (pushEnvelope) {
      const fn = pushEnvelope;
      pushEnvelope = null;
      fn();
    }
  };

  const stateObj = { sessions: { 'qq:group:990100': 'sess-b3-sentence' } };
  const reverse = new Map([['sess-b3-sentence', 'qq:group:990100']]);
  const v2TurnStartAt = new Map();

  const runtime = createMuxAndNoticeRuntime({
    APPROVE_WORDS: new Set(['通过']),
    REJECT_WORDS: new Set(['拒绝']),
    DSH_CONTROL_TIMEOUT_MS: 2000,
    SILENT_TURN_TIMEOUT_MS: 60000,
    SILENT_MARKER: '[SILENT]',
    getCfg: () => ({
      questionTimeoutMs: 30000,
      socialV2: {
        fastPath: {
          enabled: true,
          streamFirstBubble: true,
          streamSentenceSplit: true,
        },
        send: { burstEnabled: true, burstMaxMessages: 5, maxMessageChars: 300, fastReturnAfterFirst: true },
        sticker: { enabled: true },
        kaomoji: { enabled: false },
        wake: { preSleepWaitEnabled: false },
      },
    }),
    getState: () => stateObj,
    getApi: () => mockApi,
    getIsAgyBackend: () => true,
    getCurrentMode: () => 'reserved2',
    getSocial: () => ({ silentTurns: new Map(), exitingSessions: new Set() }),
    getSocialV2: () => ({ paused: false, conversations: convMap }),
    getSlangEntries: () => [],
    reverse,
    pending: new Map(),
    collectors: new Map(),
    v2TurnStartAt,
    turnLeaseNoted: new Map(),
    sendToolSucceededSessions: new Set(),
    pendingSendToolCalls: new Map(),
    toolCallNames: new Map(),
    learnerSessions: new Set(),
    learnerCollectors: new Map(),
    learnerWaiters: new Map(),
    biliRuntime: { activeTurns: new Map() },
    replyInfoCache: new Map(),
    messageMediaStore: new Map(),
    seenForwardIds: new Map(),
    markReadCalledKeys: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    wakeConfigMissCount: new Map(),
    pendingWakeKeys: new Set(['qq:group:990100']),
    activeTurnReadOnlyLeases: new Map(),
    hostLookupUsedKeys: new Set(),
    activeWaits: new Map(),
    sqliteMemory: null,
    elasticRollover: null,
    botPermissions: { evaluate: () => ({ allowed: true }), resetTurnCounters: () => {} },
    runtimeMetrics,
    withTimeout: (p) => p,
    convKey: (kind, id) => `qq:${kind}:${id}`,
    canonicalV2Key: (k) => k,
    saveSocialV2State: () => {},
    getSocialV2State: (k) => convMap.get(k),
    sendToQQ: async () => {},
    sendBurstToQQ: async () => {},
    planSocialTimeline: (t) => ({ main: [t] }),
    lastSendSucceeded: () => true,
    markTurnStarted: () => {},
    markTurnDelivered: () => {},
    refreshMode: async () => {},
    refreshPresetList: async () => {},
    reconcileSessionPolicies: () => {},
    handleSessionSnapshot: async () => {},
    recordSessionUsage: () => {},
    isCurrentSession: (k, sid) => stateObj.sessions[k] === sid,
    isSendToolName: () => false,
    sanitizeToolArgs: (x) => x,
    appendToolLog: () => {},
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    shouldBlockSilentReply: () => false,
    shouldAuditKey: () => true,
    hasKnownTokenFragment: () => false,
    isSleepingConfigV2: () => true,
    preSleepWaitBlockedV2: () => false,
    readThroughSeqV2: () => 88,
    requestedReadThroughSeqV2: (_st, { throughSeq }) => Number(throughSeq) || 88,
    acknowledgeMessagesV2: (_st, seq) => { acknowledgedSeq = seq; return 1; },
    ensureWakeableV2: () => {},
    cancelReplyCheckV2: () => {},
    scheduleReplyCheckV2: () => {},
    resolveReplyTargetV2: async () => ({ messageId: '88099' }),
    sendStickerV2: async () => ({ messageId: '99088' }),
    computeGapsV2: (msgs) => msgs.slice(1).map(() => 10),
    sendMessagesV2: async (key, bubbles, _delays, replyId) => {
      const st = convMap.get(key);
      if (st) st.lastAiReplyAt = Date.now();
      sentBatches.push({ key, bubbles: [...bubbles], replyId, at: Date.now() });
      const res = [...bubbles];
      res.messageIds = bubbles.map((_, i) => `m_${sentBatches.length}_${i}`);
      return res;
    },
    recordSentMessagesV2: () => {},
    armPendingWakeLease: () => {},
    disarmPendingWakeLease: () => {},
    clearAllPendingWakeLeases: () => {},
    deliverPrompt: async () => ({ ok: true }),
    buildWakeReminderPromptV2: () => '',
    defaultWakeConfigV2: () => ({ mode: 'diving', infinite: true }),
    replayPendingWakeReasonsV2: () => {},
    onOwnerProactiveTurnEndedV2: () => {},
    onOwnerRawSleepTagV2: () => {},
    isSilentMarker: () => false,
    isSocialEnabled: () => false,
    socialState: () => ({ phase: 'idle' }),
    isTimerWakeReason: () => false,
    reportTurnFailure: async () => {},
    cleanupOrphanLearnerSession: () => {},
    resetThinkingGuardWakeConfig: () => {},
    isInternalSummaryOutput: () => false,
    onStreamFinally: () => {},
    sleep: async () => {
      stopPumpErr = true;
      throw new Error('stop_test_pump');
    },
    appendActivity: () => {},
    log: () => {},
  });

  const pumpPromise = runtime.pumpMux().catch(() => {});
  try {
    const partialXml = '<cat-reply seq="88" reply="88099">外面风超大真的挺冷的！我刚把窗户关紧窝在毯子里烤火';
    const fullXml = `${partialXml}呢，你出门一定记得围围巾呀</cat-reply>`;

    const waitForCond = async (pred, timeoutMs = 1500) => {
      const deadline = Date.now() + timeoutMs;
      while (!pred() && Date.now() < deadline) {
        await sleep(12);
      }
    };

    emitEv('sess-b3-sentence', 'turn/start', { turn: 1 });
    await sleep(30);
    // 第 1 段流式增量：无 ||，但首句以「！」完整收束且后半句已有 >=6 字
    emitEv('sess-b3-sentence', 'assistant/text_delta', {
      turn: 1,
      step: 1,
      delta: partialXml,
      fullText: partialXml,
    });
    await waitForCond(() => sentBatches.length >= 1);

    assert.equal(sentBatches.length, 1, '无需等待 || 或 </cat-reply>，长单句首句标点收束后应立即流式抢发');
    assert.deepEqual(sentBatches[0].bubbles, ['外面风超大真的挺冷的！']);
    assert.equal(sentBatches[0].replyId, '88099');
    const firstBubbleSentAt = sentBatches[0].at;

    // 模拟模型继续生成后半句并结束整轮
    await sleep(160);
    emitEv('sess-b3-sentence', 'assistant/message', {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: fullXml }],
      },
    });
    emitEv('sess-b3-sentence', 'turn/end', {
      turn: 1,
      backend: 'client-ls',
      timings: {
        rpcDispatchMs: 16,
        firstDeltaMs: 45,
        totalTurnMs: 260,
        fsWatchWakes: 4,
        pollTicks: 2,
      },
      reason: { kind: 'completed' },
    });
    await waitForCond(() => sentBatches.length >= 2 && acknowledgedSeq === 88);

    assert.equal(sentBatches.length, 2, 'turn/end 时应自动补发剩余后半句');
    assert.deepEqual(sentBatches[1].bubbles, ['我刚把窗户关紧窝在毯子里烤火呢，你出门一定记得围围巾呀']);
    assert.equal(sentBatches[1].replyId, null, '引用回复 ID 仅绑定抢发的首泡，后续补发不再重复引用');
    assert.ok(sentBatches[1].at - firstBubbleSentAt >= 130, '首泡抢发时间必须显著早于整轮结束补发时间');
    assert.equal(
      sentBatches.map((b) => b.bubbles.join('')).join(''),
      '外面风超大真的挺冷的！我刚把窗户关紧窝在毯子里烤火呢，你出门一定记得围围巾呀',
      '首尾两段拼接必须一字不差、零重发零漏字',
    );
    assert.equal(acknowledgedSeq, 88);

    const snap = runtimeMetrics.getSnapshot();
    const cls = snap.clientLsSpeedup;
    assert.ok(cls, 'runtimeMetrics.getSnapshot() 应输出 clientLsSpeedup 四段耗时指标');
    assert.equal(cls.turns, 1);
    assert.equal(cls.fastTagTurns, 1);
    assert.equal(cls.streamedFirstBubbleTurns, 1);
    assert.equal(cls.sentenceSplitStreamTurns, 1);
    assert.equal(cls.fsWatchWakeTotal, 4);
    assert.equal(cls.streamHitRatePct, 100);
    assert.equal(cls.stages.rpcDispatchP50Ms, 16);
    assert.equal(cls.stages.firstDeltaP50Ms, 45);
    assert.ok(cls.stages.firstBubbleP50Ms > 0 && cls.stages.firstBubbleP50Ms < cls.stages.totalTurnP50Ms);
    assert.ok(cls.savedLeadMs >= 100, `抢发省时应 >=100ms，实测 ${cls.savedLeadMs}ms`);
  } finally {
    stopPumpErr = true;
    if (pushEnvelope) pushEnvelope();
    await pumpPromise;
  }
});

test('Batch3-4: probeClientLsSpeedupHealth + /api/system/client-ls-speedup 路由鉴权 + doctor 识别 client_ls_slim + 控制台面板完整性', async () => {
  const tmpHome = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-b3-probe-'));
  try {
    const daemonDir = path.join(tmpHome, DOT_ROOT, APP_DIR, DAEMON_DIR);
    await fs.promises.mkdir(daemonDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(daemonDir, 'ls_probe.json'),
      JSON.stringify({ pid: process.pid, httpPort: 54567, [TOK_FIELD]: 'tok-probe' }),
      'utf8',
    );

    const slimTools = Array.from({ length: 44 }, (_, idx) => ({ name: `qq_tool_${idx}` }));
    let refreshCount = 0;
    const mockProbeFetch = async (urlStr) => {
      const u = String(urlStr);
      if (u.endsWith('/GetWorkspaceInfos')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ workspaceInfos: [] }) };
      }
      if (u.endsWith('/GetMcpServerStates')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            states: [{
              spec: { serverName: 'agy-hakimipara_onebot', originalServerName: 'onebot' },
              status: 'MCP_SERVER_STATUS_READY',
              tools: slimTools,
            }],
          }),
        };
      }
      if (u.endsWith('/RefreshMcpServers')) {
        refreshCount += 1;
        return { ok: true, status: 200, text: async () => '{}' };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    };

    const probeRes = await probeClientLsSpeedupHealth({
      fetchImpl: mockProbeFetch,
      homeDir: tmpHome,
      refreshMcp: true,
    });
    assert.equal(probeRes.ok, true);
    assert.equal(probeRes.connected, true);
    assert.equal(probeRes.mcpStatus, 'MCP_SERVER_STATUS_READY');
    assert.equal(probeRes.mcpReady, true);
    assert.equal(probeRes.mcpToolCount, 44);
    assert.equal(probeRes.slimActive, true);
    assert.equal(probeRes.refreshed, true);
    assert.equal(refreshCount, 1);

    // 验证 /api/system/client-ls-speedup 路由（拦截 Agent 越权请求 + 控制台正常返回）
    const metrics = createRuntimeMetrics();
    metrics.recordTurnOutcome({
      replied: true,
      latencyMs: 420,
      backend: 'client-ls',
      fastTagUsed: true,
      streamedFirstBubble: true,
      streamSplitMode: 'sentence',
      stageTimings: { rpcDispatchMs: 12, firstDeltaMs: 160, firstBubbleMs: 210, totalTurnMs: 420, fsWatchWakes: 2 },
    });

    const handleRoutes = createUsageAndSystemRoutes({
      ROOT: tmpHome,
      CODE_ROOT: REPO_ROOT,
      getCfg: () => ({
        agy: { mode: 'client-ls' },
        socialV2: {
          fastPath: {
            enabled: true,
            clientLsSlimMcp: true,
            streamFirstBubble: true,
            streamSentenceSplit: true,
            compactGroupLifePrompt: true,
            scopedReadOnlyMcp: 'auto',
          },
        },
      }),
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      runtimeMetrics: metrics,
      log: () => {},
    });

    const AGENT_HDR = ['x-agent', 'token'].join('-');
    let status403 = 0;
    await handleRoutes(
      { method: 'GET', headers: { [AGENT_HDR]: 'agent-tok' } },
      null,
      new URL('http://localhost/api/system/client-ls-speedup'),
      {
        readBody: async () => ({}),
        sendJson: (_payload, code = 200) => { status403 = code; },
      },
    );
    assert.equal(status403, 403, '携带 Agent 令牌请求头的访问必须被 403 拦截');

    let getPayload = null;
    await handleRoutes(
      { method: 'GET', headers: {} },
      null,
      new URL('http://localhost/api/system/client-ls-speedup'),
      {
        readBody: async () => ({}),
        sendJson: (payload) => { getPayload = payload; },
      },
    );
    assert.equal(getPayload?.ok, true);
    assert.equal(getPayload?.backendMode, 'client-ls');
    assert.equal(getPayload?.fastPath?.streamSentenceSplit, true);
    assert.equal(getPayload?.metrics?.sentenceSplitStreamTurns, 1);
    assert.equal(getPayload?.metrics?.savedLeadMs, 210);

    // 验证离线 Doctor 体检输出免 CLI 瘦身开关摘要
    const docReport = await runSystemDoctor({
      rootDir: tmpHome,
      cfg: { socialV2: { fastPath: { replyGuard: true, clientLsSlimMcp: true, scopedReadOnlyMcp: 'auto' } } },
      skipNetworkProbes: true,
    });
    const mcpGuardCheck = docReport.checks.find((c) => c.id === 'client_mcp_guard');
    assert.ok(mcpGuardCheck && mcpGuardCheck.detail.includes('免CLI瘦身=开启'));

    // 验证前端控制台 DOM 与脚本挂载完整性
    const html = await fs.promises.readFile(path.join(REPO_ROOT, 'public', 'console.html'), 'utf8');
    for (const id of [
      'ovClientLsSpeedupDrawer',
      'ovClsRpcMs',
      'ovClsFirstDeltaMs',
      'ovClsFirstBubbleMs',
      'ovClsTotalMs',
      'ovClsSavedMs',
      'btnOvClsPing',
      'btnOvClsRefreshMcp',
    ]) {
      assert.ok(html.includes(`id="${id}"`), `console.html 必须包含 #${id}`);
    }
    for (const fpKey of ['clientLsSlimMcp', 'streamFirstBubble', 'streamSentenceSplit', 'compactGroupLifePrompt']) {
      assert.ok(html.includes(`data-cls-fp="${fpKey}"`), `console.html 必须包含开关 data-cls-fp="${fpKey}"`);
    }
  } finally {
    await fs.promises.rm(tmpHome, { recursive: true, force: true });
  }
});
