import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AgyApiClient } from '../src/agy-client.js';
import {
  parseIncomingMessageSegments,
  segmentsToText,
} from '../src/bridge/bootstrap-fs-and-lock.js';
import { createConfigAndTokenGuard } from '../src/bridge/config-and-token-guard.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { createWakePromptAndScheduler } from '../src/bridge/wake-prompt-and-scheduler.js';
import { executeClientLsTurn } from '../src/client-ls-runner.js';
import {
  DEFAULT_PUNCT_FAST_WAIT_MS,
  hasTerminalSentencePunctuation,
  resolvePrivateFastMergeWaitMs,
  resolveSmartDirectMergeWaitMs,
} from '../src/message-merge.js';
import { createSocialV2CoreRoutes } from '../src/routes/social-v2-core.js';
import { createUsageAndSystemRoutes } from '../src/routes/usage-and-system.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DOT_ROOT = ['.', 'ge', 'mini'].join('');
const APP_DIR = ['anti', 'gravity'].join('');
const DAEMON_DIR = ['dae', 'mon'].join('');
const SYS_GEN_DIR = ['.', 'system', '_generated'].join('');
const TOK_FIELD = ['csrf', 'Token'].join('');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function writeMockDaemonDiscovery(tmpHome, port = 56601) {
  const daemonDir = path.join(tmpHome, DOT_ROOT, APP_DIR, DAEMON_DIR);
  await fs.promises.mkdir(daemonDir, { recursive: true });
  await fs.promises.writeFile(
    path.join(daemonDir, `ls_${port}.json`),
    JSON.stringify({ pid: process.pid, httpPort: port, [TOK_FIELD]: `tok-${port}` }),
    'utf8',
  );
}

async function runTurnAndWaitEnd(client, sessionId, text) {
  const donePromise = new Promise((resolve) => {
    const unsub = client.subscribeLive((ev) => {
      if (ev.type === 'turn_end' && ev.sessionId === sessionId) {
        unsub();
        resolve(ev);
      }
    });
  });
  await client.sessions.prompt({ sessionId, text });
  return donePromise;
}

test('Batch6-1: 防抖窗口抢跑预建 Standby Cascade 覆盖新会话首轮、途中 inFlight 接管与 55 分钟空闲换新', async () => {
  const tmpHome = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-b6-prewarm-'));
  try {
    await writeMockDaemonDiscovery(tmpHome, 56611);

    let cascadeSeq = 0;
    let startCascadeDelayMs = 20;
    const rpcLog = [];
    const runningByCascade = new Map();

    const ensureTranscriptLine = async (casId, stepIndex, text) => {
      const logsDir = path.join(tmpHome, DOT_ROOT, APP_DIR, 'brain', casId, SYS_GEN_DIR, 'logs');
      await fs.promises.mkdir(logsDir, { recursive: true });
      const line = JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: stepIndex,
        content: text,
        response: text,
        model: 'MODEL_GEMINI_4_HYDROGEN_LOW',
      });
      await fs.promises.writeFile(path.join(logsDir, 'transcript_full.jsonl'), `${line}\n`, 'utf8');
    };

    const mockFetch = async (urlStr, opts = {}) => {
      const u = String(urlStr);
      const method = u.split('/').pop();
      const body = opts.body ? JSON.parse(String(opts.body)) : {};
      rpcLog.push({ method, at: Date.now(), cascadeId: body.cascadeId || body.conversationId || '' });

      if (method === 'GetWorkspaceInfos') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ workspaceInfos: [] }) };
      }
      if (method === 'GetMcpServerStates') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            states: [{
              spec: { serverName: 'agy-hakimipara_onebot', originalServerName: 'onebot' },
              status: 'MCP_SERVER_STATUS_READY',
              tools: [{ name: 'qq_send_message' }],
            }],
          }),
        };
      }
      if (method === 'GetCascadeModelConfigData') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            clientModelConfigs: [{
              label: 'Gemini 4 Flash Low',
              modelId: 'gemini-4-hydrogen-low',
              modelOrAlias: { model: 'MODEL_GEMINI_4_HYDROGEN_LOW' },
            }],
          }),
        };
      }
      if (method === 'StartCascade') {
        cascadeSeq += 1;
        const cid = `cas-b6-standby-${cascadeSeq}`;
        await fs.promises.mkdir(path.join(tmpHome, DOT_ROOT, APP_DIR, 'brain', cid, SYS_GEN_DIR, 'logs'), { recursive: true });
        if (startCascadeDelayMs > 0) await sleep(startCascadeDelayMs);
        return { ok: true, status: 200, text: async () => JSON.stringify({ cascadeId: cid }) };
      }
      if (method === 'CreateConversation') {
        cascadeSeq += 1;
        const cid = `cas-b6-cold-${cascadeSeq}`;
        return { ok: true, status: 200, text: async () => JSON.stringify({ conversationId: cid }) };
      }
      if (method === 'UpdateConversationAnnotations' || method === 'UpdateConversation' || method === 'DeleteCascade') {
        return { ok: true, status: 200, text: async () => JSON.stringify({}) };
      }
      if (method === 'SendUserCascadeMessage') {
        const cid = String(body.cascadeId || '');
        runningByCascade.set(cid, true);
        setTimeout(async () => {
          await ensureTranscriptLine(cid, 1, `<cat-reply>收到:${cid}</cat-reply>`);
          runningByCascade.set(cid, false);
        }, 15);
        return { ok: true, status: 200, text: async () => JSON.stringify({}) };
      }
      if (method === 'GetConversation') {
        const cid = String(body.conversationId || '');
        const isRunning = Boolean(runningByCascade.get(cid));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            state: { runState: isRunning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE' },
            annotations: { archived: true },
          }),
        };
      }
      if (method === 'GetCascadeTrajectory') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: 'CASCADE_RUN_STATUS_IDLE', trajectory: { steps: [] } }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({}) };
    };

    const client = new AgyApiClient({
      workspaceDir: REPO_ROOT,
      stateFile: path.join(tmpHome, 'agy-sessions.json'),
      backendMode: 'client-ls',
      defaultModel: 'gemini-4-hydrogen-low',
      homeDir: tmpHome,
      fetchImpl: mockFetch,
      warmPoolEnabled: false,
      contextGuard: {
        enabled: true,
        maxTurnsPerConv: 20,
        idleResetMinutes: 55,
        idleMinTokens: 12000,
      },
      log: () => {},
    });

    // Case A: 全新会话在防抖期内完成预建 -> Turn 1 发车 0 次 StartCascade / CreateConversation
    const sid1 = 'sess-b6-fresh-1';
    await client.sessions.create({ sessionId: sid1 });
    const pre1 = client.prewarmSessionForUpcomingTurn(sid1, { reason: 'debounce_prewarm' });
    assert.equal(pre1.prewarmed, true);
    assert.equal(pre1.kind, 'standby_cascade');
    await pre1.standbyPromise;

    const beforeDispatchLen1 = rpcLog.length;
    const out1 = await runTurnAndWaitEnd(client, sid1, '新群第一句话');
    const turn1Rpcs = rpcLog.slice(beforeDispatchLen1).map((r) => r.method);
    assert.equal(turn1Rpcs.includes('StartCascade'), false, '防抖期已预建完成时首轮发车不应再调 StartCascade');
    assert.equal(turn1Rpcs.includes('CreateConversation'), false);
    assert.equal(turn1Rpcs.filter((m) => m === 'SendUserCascadeMessage').length, 1);
    assert.equal(out1.timings?.usedStandbyCascade, true);
    assert.match(out1.response, /cas-b6-standby-1/);

    // Case B: 220ms 极速防抖到期时 StartCascade 仍在 inFlight (耗时 240ms) -> 自动 join 同一个 Promise，绝不重复建会话
    startCascadeDelayMs = 240;
    const sid2 = 'sess-b6-inflight-2';
    await client.sessions.create({ sessionId: sid2 });
    const tPre2 = Date.now();
    const pre2 = client.prewarmSessionForUpcomingTurn(sid2, { reason: 'debounce_prewarm' });
    assert.equal(pre2.prewarmed, true);
    await sleep(140); // 模拟防抖结束时 StartCascade 还剩 ~100ms
    const startCallsBeforeJoin = rpcLog.filter((r) => r.method === 'StartCascade').length;
    const tDispatch2 = Date.now();
    const out2 = await runTurnAndWaitEnd(client, sid2, '极速防抖未完即接管');
    const dispatchElapsed2 = Date.now() - tDispatch2;
    const startCallsAfterJoin = rpcLog.filter((r) => r.method === 'StartCascade').length;
    assert.equal(startCallsAfterJoin, startCallsBeforeJoin, 'inFlight 接管不得额外再发第二次 StartCascade');
    assert.ok(Date.now() - tPre2 >= 220);
    assert.ok(dispatchElapsed2 < 450, `发车阶段应复用防抖期已跑掉的 140ms 预建任务（实测 ${dispatchElapsed2}ms）`);
    assert.equal(out2.timings?.usedStandbyCascade, true);
    assert.match(out2.response, /cas-b6-standby-2/);

    // Case C: 会话空闲 60 分钟 (>= 55m 且 token >= 12k) 即将轮换 -> 防抖期提前备好新会话，rotate 0ms 原子晋升
    startCascadeDelayMs = 15;
    const s3Rec = client._sessions.get(sid1);
    s3Rec.convTurns = 4;
    s3Rec.lastPromptTokens = 28_000;
    s3Rec.lastTurnEndedAt = Date.now() - 62 * 60_000;
    assert.equal(client.willRotateOnNextTurn(sid1).willRotate, true);

    const pre3 = client.prewarmSessionForUpcomingTurn(sid1, { reason: 'debounce_prewarm' });
    assert.equal(pre3.prewarmed, true);
    assert.equal(pre3.kind, 'standby_cascade');
    await pre3.standbyPromise;

    const rot = client.checkAndRotateIfNeeded(sid1);
    assert.equal(rot.rotated, true);
    assert.equal(rot.standbyPromoted, true);
    assert.equal(s3Rec.conversationId, 'cas-b6-standby-3');

    const beforeIdleDispatch = rpcLog.length;
    const out3 = await runTurnAndWaitEnd(client, sid1, '午休回来第一句');
    const idleTurnRpcs = rpcLog.slice(beforeIdleDispatch).map((r) => r.method);
    assert.equal(idleTurnRpcs.includes('StartCascade'), false);
    assert.equal(idleTurnRpcs.includes('CreateConversation'), false);
    assert.equal(out3.timings?.usedStandbyCascade, true);
    assert.match(out3.response, /cas-b6-standby-3/);
    console.log(`[Batch6-Bench] inFlight join dispatch=${dispatchElapsed2}ms (saved ~140ms of 240ms StartCascade)`);
  } finally {
    await fs.promises.rm(tmpHome, { recursive: true, force: true });
  }
});

test('Batch6-2: 完句终结标点 220ms 极速防抖（群聊直呼 + 私聊）与 scheduleWakeV2 防抖抢跑联动', async () => {
  assert.equal(DEFAULT_PUNCT_FAST_WAIT_MS, 220);
  assert.equal(hasTerminalSentencePunctuation('@哈基米 晚上吃啥？'), true);
  assert.equal(hasTerminalSentencePunctuation('哈基米，帮我看看这个报错！'), true);
  assert.equal(hasTerminalSentencePunctuation('早安呀～'), true);
  assert.equal(hasTerminalSentencePunctuation('@哈基米 ？'), false, '剥离 @ 后不足 2 字不得判为完句极速防抖');
  assert.equal(hasTerminalSentencePunctuation('@哈基米 在不在'), false, '无终结标点保持 500ms 常规快通道');
  assert.equal(hasTerminalSentencePunctuation('我跟你说。。。'), false, '连续句号/省略号属于未说完');
  assert.equal(hasTerminalSentencePunctuation('我跟你说...'), false);
  assert.equal(hasTerminalSentencePunctuation('@哈基米 我跟你说，'), false);

  // 默认 punctFastMs=0 保持 500ms 向后兼容；传入 punctFastMs=220 时完句直呼压至 220ms
  assert.equal(
    resolveSmartDirectMergeWaitMs({
      isGroup: true,
      reason: 'atMention:12',
      lastMessageText: '@哈基米 晚上吃啥？',
      mergeWaitMs: 2000,
      directBatchMs: 500,
    }),
    500,
  );
  assert.equal(
    resolveSmartDirectMergeWaitMs({
      isGroup: true,
      reason: 'atMention:12',
      lastMessageText: '@哈基米 晚上吃啥？',
      mergeWaitMs: 2000,
      directBatchMs: 500,
      punctFastMs: 220,
    }),
    220,
  );
  assert.equal(
    resolveSmartDirectMergeWaitMs({
      isGroup: true,
      reason: 'atMention:12',
      lastMessageText: '@哈基米 在不在',
      mergeWaitMs: 2000,
      directBatchMs: 500,
      punctFastMs: 220,
    }),
    500,
  );
  assert.equal(
    resolveSmartDirectMergeWaitMs({
      isGroup: true,
      reason: 'atMention:12',
      lastMessageText: '@哈基米 我跟你说，',
      mergeWaitMs: 2000,
      directBatchMs: 500,
      punctFastMs: 220,
    }),
    2000,
  );

  // 私聊：带终结标点 220ms，无标点完句 600ms
  assert.equal(
    resolvePrivateFastMergeWaitMs({
      lastMessageText: '今晚一起打排位吗？',
      mergeWaitMs: 2000,
      privateMergeWaitMs: 600,
      punctFastMs: 220,
    }),
    220,
  );
  assert.equal(
    resolvePrivateFastMergeWaitMs({
      lastMessageText: '今晚一起打排位吗',
      mergeWaitMs: 2000,
      privateMergeWaitMs: 600,
      punctFastMs: 220,
    }),
    600,
  );

  // 验证 scheduleWakeV2 实装联动：挂起 220ms 定时器瞬间立刻触发 prewarmSessionForWake
  const stMap = new Map();
  const getSt = (k) => {
    if (!stMap.has(k)) {
      stMap.set(k, {
        unread: [{ seq: 1, sender: '群友A', text: '@哈基米 晚上吃啥？', plain: '@哈基米 晚上吃啥？', isSelf: false, ts: Date.now() }],
        recentMessages: [],
        wakeConfig: { batchWindowMs: 2800, directBatchWindowMs: 500 },
      });
    }
    return stMap.get(k);
  };
  const prewarmCalls = [];
  const cfg = {
    socialV2: {
      enabled: true,
      fastPath: { debouncePrewarm: true, punctFastDebounce: true },
      wake: {
        messageMergeEnabled: true,
        messageMergeWaitMs: 2000,
        messageMergeMaxWaitMs: 4500,
        directBatchWindowMs: 500,
        privateMessageMergeWaitMs: 600,
        punctFastWaitMs: 220,
      },
    },
  };
  const scheduler = createWakePromptAndScheduler({
    TURN_BUSY_LEASE_MS: 60_000,
    MAX_SEEN_MESSAGE_IDS: 500,
    cfg,
    socialV2: { paused: false, busy: new Set(), states: stMap, conversations: stMap },
    sqliteMemory: null,
    runtimeDb: null,
    sharedMemory: null,
    refImageStore: null,
    companionState: null,
    agyDailySchedule: null,
    groupStyleManager: null,
    ncmTogether: null,
    semanticAux: null,
    extensionManager: null,
    ownerProactiveScheduler: null,
    seenMessageIds: new Set(),
    selfRefShownSessions: new Set(),
    activeTurnReadOnlyLeases: new Map(),
    hostLookupUsedKeys: new Set(),
    pendingFactCheckByKey: new Map(),
    pendingNcmEventByKey: new Map(),
    pendingWakeKeys: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    wakeConfigMissCount: new Map(),
    messageMediaStore: new Map(),
    promptQueues: new Map(),
    v2TurnStartAt: new Map(),
    collectors: new Map(),
    turnLeaseNoted: new Set(),
    getState: () => ({ sessions: {} }),
    getCurrentMode: () => 'reserved2',
    getSelfUserId: () => '888888',
    getStickerEntries: () => [],
    canonicalV2Key: (k) => k,
    allowed: () => true,
    isOwnerQqSessionKey: () => false,
    getSocialV2State: getSt,
    saveSocialV2State: () => {},
    rememberSeenForwardIds: () => [],
    onOwnerPrivateIncomingV2: () => {},
    appendSocialV2PokeImpl: () => {},
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    resolveSessionWakeOverrideV2: () => null,
    getSelfNickCandidates: () => ['哈基米'],
    isDirectedAtAi: () => true,
    confirmedSlangListV2: () => [],
    isCliProcessIdentityBound: () => false,
    resolveSessionRole: () => '猫娘哈基米',
    roleForWake: () => ({ name: '猫娘哈基米', prompt: '你是猫娘' }),
    selfIdentityTextV2: () => '哈基米',
    extractContextQueryV2: () => '',
    formatMemoryV2: () => '',
    resolveSessionPromptHintsV2: () => '',
    formatParticipationV2: () => '',
    getVisibleStickerEntries: () => [],
    v2ToolEnabled: () => false,
    replyTimingV2: () => '',
    formatInitialPromptV2: () => '',
    buildTimeSenseLine: () => '',
    ensureOwnerProactiveState: () => ({}),
    wakeReasonSeq: () => 1,
    findV2MessageBySeq: () => null,
    rollbackFactCheckAutoCooldown: () => {},
    clearPendingFactCheckCooldown: () => {},
    isSessionAllowedInCurrentMode: () => true,
    armPendingWakeLease: () => {},
    disarmPendingWakeLease: () => {},
    clearAllPendingWakeLeases: () => {},
    deliverPrompt: () => {},
    ensureWakeableV2: async () => true,
    prewarmSessionForWake: (k) => { prewarmCalls.push({ k, at: Date.now() }); },
    scheduleOwnerProactiveV2: () => {},
    clearOwnerAlarmTimers: () => {},
    log: () => {},
  });

  const t0 = Date.now();
  scheduler.scheduleWakeV2('group:77001', 'atMention:1');
  assert.equal(prewarmCalls.length, 1, '挂起防抖定时器瞬间应立即触发会话抢跑预热');
  assert.equal(prewarmCalls[0].k, 'group:77001');
  const st = getSt('group:77001');
  const scheduledDelay = st.pendingWakeDeadlineAt - t0;
  assert.ok(scheduledDelay >= 150 && scheduledDelay <= 450, `完句直呼防抖窗口应约为 220ms（实测 ${scheduledDelay}ms）`);
  clearTimeout(st.pendingWakeTimer);
});

test('Batch6-3: 入站消息段单遍并发去重解析（消除 3 次串行解析与重复 OneBot 查询）', async () => {
  let inFlight = 0;
  let maxConcurrency = 0;
  const memberCalls = [];
  const replyCalls = [];
  let fallbackQuoteSelfCalls = 0;

  const segments = [
    { type: 'reply', data: { id: '9001' } },
    { type: 'text', data: { text: ' ' } },
    { type: 'at', data: { qq: '10001' } },
    { type: 'text', data: { text: ' ' } },
    { type: 'at', data: { qq: '10002' } },
    { type: 'text', data: { text: ' ' } },
    { type: 'at', data: { qq: '10001' } },
    { type: 'text', data: { text: ' 帮我看看这个问题？' } },
  ];

  const mockResolveMember = async (_gid, qq) => {
    memberCalls.push(String(qq));
    inFlight += 1;
    maxConcurrency = Math.max(maxConcurrency, inFlight);
    await sleep(55);
    inFlight -= 1;
    return qq === '10001' ? '阿良' : '阿泽';
  };
  const mockResolveReply = async (_kind, _id, msgId) => {
    replyCalls.push(String(msgId));
    inFlight += 1;
    maxConcurrency = Math.max(maxConcurrency, inFlight);
    await sleep(55);
    inFlight -= 1;
    return {
      sender: '哈基米',
      text: '上次那段日志发我看看',
      userId: '888888',
      forwardIds: [],
      media: [],
    };
  };

  let appendedRecord = null;
  const cfgObj = { ownerQQ: '123456', socialV2: { enabled: true, smartChime: { autoAsrEnabled: false } } };
  const handler = createIncomingCommandAndChatHandler({
    ROOT: REPO_ROOT,
    MAX_MEDIA_COUNT: 6,
    MAX_MEDIA_STORE_PER_KEY: 50,
    DSH_CONTROL_TIMEOUT_MS: 5000,
    SILENT_MARKER: '[SILENT]',
    DIRECTION_HINT: '',
    SPACE_SPLIT_HINT: '',
    getCfg: () => cfgObj,
    getState: () => ({ sessions: {} }),
    getApi: () => null,
    getBot: () => null,
    getWechatBot: () => null,
    getDshReady: () => true,
    getCurrentMode: () => 'reserved2',
    getSelfUserId: () => '888888',
    getSelfDisplayName: () => '哈基米',
    wechatHealth: {},
    sessionTransportMap: new Map(),
    qqEntityIds: { groups: new Set(), friends: new Set() },
    wechatEntityIds: { groups: new Set(), friends: new Set() },
    messageMediaStore: new Map(),
    seenForwardIds: new Set(),
    modelAppliedSessions: new Set(),
    reverse: new Map(),
    collectors: new Map(),
    sendToolSucceededSessions: new Set(),
    pendingSendToolCalls: new Map(),
    v2TurnStartAt: new Map(),
    turnLeaseNoted: new Set(),
    toolCallNames: new Map(),
    pending: new Map(),
    queued: new Map(),
    queuedHintAt: new Map(),
    sessionPromises: new Map(),
    selfRefShownSessions: new Set(),
    pendingWakeKeys: new Set(),
    wakeConfigUpdatedKeys: new Set(),
    markReadCalledKeys: new Set(),
    wakeConfigMissCount: new Map(),
    slangWindows: new Map(),
    slangExtractionCooldowns: new Map(),
    slangSubmitTimes: new Map(),
    getSocial: () => ({}),
    getSocialV2: () => ({ paused: true, conversations: new Map() }),
    bumpSessionEpoch: () => {},
    agyDailySchedule: null,
    ncmTogether: null,
    extensionManager: null,
    trpgStore: null,
    repeatChain: null,
    factCheckStore: null,
    factCheckAutoCooldown: new Map(),
    pendingFactCheckPrevCooldown: new Map(),
    pendingFactCheckByKey: new Map(),
    silenceJudge: null,
    semanticAux: null,
    convKey: () => 'group:99001',
    matchesPlatformScopedList: () => false,
    modeAllowed: () => true,
    allowed: () => true,
    ignoredSender: () => false,
    isSessionAllowedInCurrentMode: () => true,
    resolveGroupMemberName: mockResolveMember,
    resolveReplyInfo: mockResolveReply,
    segmentsToText,
    extractMediaFromSegments: () => [],
    isQuoteTargetSelf: async () => {
      fallbackQuoteSelfCalls += 1;
      return false;
    },
    transcribeIncomingVoiceSegments: async () => null,
    fetchOneBotAvBuffer: async () => null,
    detectAudioFormat: () => 'wav',
    readRoleState: () => ({}),
    writeRoleState: () => {},
    resolveSessionRole: () => '猫娘哈基米',
    sanitizeRoleName: (n) => n,
    currentRoleHint: () => '',
    handlePendingAnswer: async () => false,
    cancelPendingEntry: () => {},
    forgetDeliveryCursor: () => {},
    drainPromptQueue: () => {},
    cancelSocialTimers: () => {},
    clearSocialV2Timers: () => {},
    disarmPendingWakeLease: () => {},
    forgetAgentToken: () => {},
    saveSocialV2State: () => {},
    saveState: () => {},
    withTimeout: (p) => p,
    sendToQQ: async () => true,
    lastSendSucceeded: () => true,
    recordSentMessagesV2: () => {},
    appendSocialV2Message: (_key, _sender, textContent, plainContent, quoteTargetIsSelf) => {
      appendedRecord = { textContent, plainContent, quoteTargetIsSelf };
    },
    resolveSessionWakeOverrideV2: () => null,
    readThroughSeqV2: () => 1,
    acknowledgeMessagesV2: () => {},
    evaluateWakeTriggerV2: async () => null,
    isDirectedWakeReason: () => true,
    extendPendingMessageMergeV2: () => false,
    feedSlangWindow: () => {},
    sanitizeDisplayName: (s) => String(s || ''),
    sanitizeUntrustedText: (s) => String(s || ''),
    mediaHintFor: () => '',
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    isSocialEnabled: () => false,
    appendRecentMessage: () => {},
    socialState: () => ({}),
    appendSummary: () => {},
    triggerActiveDurationExit: () => {},
    scheduleSocialReply: () => {},
    isDirectAddress: () => false,
    enterActive: () => {},
    buildContextBlock: () => '',
    deliverPrompt: () => {},
    sendQueueHintOnce: () => {},
    appendSocialV2Poke: () => ({ text: '' }),
    getSocialV2State: () => ({ unread: [], recentMessages: [] }),
    scheduleWakeV2: () => {},
    isPokeBlockedByOverride: () => false,
    appendActivity: () => {},
    log: () => {},
  });

  const t0 = Date.now();
  await handler.handleIncoming('group', 99001, {
    post_type: 'message',
    message_type: 'group',
    group_id: 99001,
    user_id: 23333,
    self_id: 888888,
    message_id: 'm-101',
    sender: { card: '测试群友', nickname: '测试群友' },
    message: segments,
  }, cfgObj);
  const elapsedMs = Date.now() - t0;

  assert.ok(appendedRecord, '入站消息应完成解析并写入 appendSocialV2Message');
  assert.equal(appendedRecord.textContent, '[引用 哈基米：上次那段日志发我看看] @阿良 @阿泽 @阿良 帮我看看这个问题？');
  assert.equal(appendedRecord.plainContent, '@阿良 @阿泽 @阿良 帮我看看这个问题？');
  assert.equal(appendedRecord.quoteTargetIsSelf, true, '应直接复用已拉取的 reply info 判定引用目标为自身');
  assert.deepEqual(memberCalls.sort(), ['10001', '10002'], '重复 @ 同一群友及 text/plain 双视图应严格只查 1 次');
  assert.deepEqual(replyCalls, ['9001'], '引用消息应严格只查 1 次');
  assert.equal(fallbackQuoteSelfCalls, 0, '不应再二次调用 isQuoteTargetSelf 重复查询引用');
  assert.equal(maxConcurrency, 3, '2 个唯一 @ 与 1 个 reply 应三路并发同时飞行');
  assert.ok(elapsedMs < 350, `三路各 55ms 并发解析应在 <350ms 内完成（实测 ${elapsedMs}ms）`);
  console.log(`[Batch6-Bench] single-pass segment parse: 3x55ms lookups finished in ${elapsedMs}ms (maxConcurrency=${maxConcurrency})`);

  // 直接校验 parseIncomingMessageSegments 对纯字符串与无引用消息的零开销路径
  const quick = await parseIncomingMessageSegments('纯文本消息');
  assert.equal(quick.textContent, '纯文本消息');
  assert.equal(quick.plainContent, '纯文本消息');
  assert.equal(quick.quoteTargetIsSelf, false);
});

test('Batch6-4: 无磁盘日志续聊内存轨迹基线缓存（免除发车前阻塞 GetCascadeTrajectory）+ 步数回缩自愈 + 控制台配置暴露', async () => {
  const tmpHome = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-b6-trajcache-'));
  try {
    await writeMockDaemonDiscovery(tmpHome, 56644);
    const convId = 'cas-b6-nodisk-conv';

    let serverSteps = [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '历史问题0' }] } },
      { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '历史回答0' } },
    ];
    let isRunning = false;
    let currentTurnPreSendTrajCalls = 0;
    let sendDispatchedInTurn = false;
    let nextReplyText = '第一轮续聊回复';
    let shrinkOnNextSend = false;

    const mockFetch = async (urlStr) => {
      const u = String(urlStr);
      const method = u.split('/').pop();
      if (method === 'GetWorkspaceInfos') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ workspaceInfos: [] }) };
      }
      if (method === 'UpdateConversationAnnotations' || method === 'UpdateConversation') {
        return { ok: true, status: 200, text: async () => JSON.stringify({}) };
      }
      if (method === 'GetCascadeTrajectory') {
        if (!sendDispatchedInTurn) currentTurnPreSendTrajCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: isRunning ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
            trajectory: { steps: serverSteps },
          }),
        };
      }
      if (method === 'SendUserCascadeMessage') {
        sendDispatchedInTurn = true;
        isRunning = true;
        const replySnapshot = nextReplyText;
        setTimeout(() => {
          if (shrinkOnNextSend) {
            serverSteps = [
              { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '回缩后提问' }] } },
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_DONE',
                plannerResponse: { response: replySnapshot },
              },
            ];
          } else {
            serverSteps = [
              ...serverSteps,
              { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: '新提问' }] } },
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_DONE',
                plannerResponse: { response: replySnapshot },
              },
            ];
          }
          isRunning = false;
        }, 20);
        return { ok: true, status: 200, text: async () => JSON.stringify({}) };
      }
      if (method === 'GetConversation') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            state: { runState: isRunning ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE' },
            annotations: { archived: true },
          }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({}) };
    };

    // 第 1 次续聊（缓存未命中）：发车前执行 1 次 GetCascadeTrajectory 探底，回合结束写入缓存 (rawLen=4)
    currentTurnPreSendTrajCalls = 0;
    sendDispatchedInTurn = false;
    nextReplyText = '第一轮无盘续聊回复';
    const r1 = await executeClientLsTurn({
      workspaceDir: REPO_ROOT,
      stateDir: tmpHome,
      conversationId: convId,
      sessionKey: 'group:88001',
      model: 'gemini-4-hydrogen-low',
      promptText: '第一句续聊',
      homeDir: tmpHome,
      fetchImpl: mockFetch,
      log: () => {},
    });
    assert.equal(currentTurnPreSendTrajCalls, 1);
    assert.equal(r1.timings.usedCachedTrajBaseline, false);
    assert.equal(r1.response, '第一轮无盘续聊回复');

    // 第 2 次续聊（命中内存轨迹基线缓存）：发车前 0 次 GetCascadeTrajectory，直发 SendUserCascadeMessage！
    currentTurnPreSendTrajCalls = 0;
    sendDispatchedInTurn = false;
    nextReplyText = '第二轮命中基线缓存零探底直发';
    const r2 = await executeClientLsTurn({
      workspaceDir: REPO_ROOT,
      stateDir: tmpHome,
      conversationId: convId,
      sessionKey: 'group:88001',
      model: 'gemini-4-hydrogen-low',
      promptText: '第二句续聊',
      homeDir: tmpHome,
      fetchImpl: mockFetch,
      log: () => {},
    });
    assert.equal(currentTurnPreSendTrajCalls, 0, '命中 TRAJECTORY_BASELINE_CACHE 时发车前不得再阻塞调用 GetCascadeTrajectory');
    assert.equal(r2.timings.usedCachedTrajBaseline, true);
    assert.equal(r2.response, '第二轮命中基线缓存零探底直发');

    // 第 3 次续聊（模拟服务端步数异常回缩 < 缓存基线 6 -> 自动归零游标自愈，不丢回复）
    currentTurnPreSendTrajCalls = 0;
    sendDispatchedInTurn = false;
    shrinkOnNextSend = true;
    nextReplyText = '第三轮步数回缩自愈成功';
    const r3 = await executeClientLsTurn({
      workspaceDir: REPO_ROOT,
      stateDir: tmpHome,
      conversationId: convId,
      sessionKey: 'group:88001',
      model: 'gemini-4-hydrogen-low',
      promptText: '第三句续聊',
      homeDir: tmpHome,
      fetchImpl: mockFetch,
      log: () => {},
    });
    assert.equal(currentTurnPreSendTrajCalls, 0);
    assert.equal(r3.timings.usedCachedTrajBaseline, false, '检测到服务端步数回缩后应自动撤销旧基线标记并自愈');
    assert.equal(r3.response, '第三轮步数回缩自愈成功');

    // 校验默认配置、/api/socialV2/config 热切换、/api/system/client-ls-speedup 摘要接口与控制台开关
    const cfgFile = path.join(tmpHome, 'config.json');
    await fs.promises.writeFile(cfgFile, JSON.stringify({ ownerQQ: '10001' }), 'utf8');
    const cfgGuard = createConfigAndTokenGuard({
      ROOT: tmpHome,
      safeResolveAgyBinary: () => '',
      setRoleInjectMaxChars: () => {},
      log: () => {},
    });
    const loadedCfg = cfgGuard.loadConfig();
    assert.equal(loadedCfg.socialV2.fastPath.debouncePrewarm, true);
    assert.equal(loadedCfg.socialV2.fastPath.punctFastDebounce, true);

    const socialRoutes = createSocialV2CoreRoutes({
      ROOT: tmpHome,
      cfg: loadedCfg,
      socialV2: { paused: false, conversations: new Map() },
      readConfigObject: () => JSON.parse(fs.readFileSync(cfgFile, 'utf8')),
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj, null, 2), 'utf8'),
      log: () => {},
    });
    let socialUpdateOut = null;
    await socialRoutes(
      { method: 'POST', headers: {} },
      {},
      new URL('http://localhost/api/socialV2/config'),
      {
        readBody: async () => ({ fastPath: { punctFastDebounce: false } }),
        sendJson: (payload) => { socialUpdateOut = payload; },
      },
    );
    assert.equal(socialUpdateOut?.ok, true);
    assert.equal(loadedCfg.socialV2.fastPath.punctFastDebounce, false);

    const sysRoutes = createUsageAndSystemRoutes({
      getCfg: () => loadedCfg,
      CODE_ROOT: REPO_ROOT,
      ROOT: tmpHome,
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      tokenLedger: {},
      promptAudit: {},
      runtimeMetrics: { getSnapshot: () => ({ clientLsSpeedup: { turns: 0 } }) },
      silenceJudge: {},
      getDefaultModel: () => 'flash',
      priceTable: { symbol: '¥' },
      getLocalVersionInfo: () => ({}),
      getInstalledPluginDir: () => tmpHome,
      checkPluginUpdate: async () => ({}),
      performOnlineUpdate: async () => ({}),
      discoverClientLanguageServer: async () => null,
      callClientLsRpc: async () => ({}),
      saveState: () => {},
      saveSocialV2State: () => {},
      releaseLock: () => {},
      spawnDetached: () => ({ unref() {} }),
      appendActivity: () => {},
      log: () => {},
    });
    let speedupSummary = null;
    await sysRoutes(
      { method: 'GET', headers: {} },
      {},
      new URL('http://localhost/api/system/client-ls-speedup'),
      {
        readBody: async () => ({}),
        sendJson: (payload) => { speedupSummary = payload; },
      },
    );
    assert.equal(speedupSummary?.ok, true);
    assert.equal(speedupSummary?.fastPath?.debouncePrewarm, true);
    assert.equal(speedupSummary?.fastPath?.punctFastDebounce, false);

    const consoleHtml = await fs.promises.readFile(path.join(REPO_ROOT, 'public/console.html'), 'utf8');
    assert.ok(consoleHtml.includes('data-cls-fp="punctFastDebounce"'), 'console.html 应包含完句极速防抖 (220ms) 开关');
  } finally {
    await fs.promises.rm(tmpHome, { recursive: true, force: true });
  }
});
