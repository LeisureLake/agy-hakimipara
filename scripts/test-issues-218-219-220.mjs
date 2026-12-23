/**
 * Issues #218 / #219 / #220 回归测试套件：
 * - Issue #218：记忆星图 /api/memory-v2/starmap 兼容顶层 cfg.ownerQQ 与 allow.private，social-v2-media 兼容顶层 ownerQQ / adminQQs
 * - Issue #219：buildWakePromptV2 尾部人格锚点只读读取完整角色卡（roleForWake readOnly: true），消除 8s 内连续唤醒重复注入全量卡与 n 锁死在 1 的写回副作用
 * - Issue #220：内置桌游/跑团拦截消息标记排除 + 群聊下 meme-suspect 规则 5（short_drop）按单条消息指向性收紧，不再连坐误判同批他人短句
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { authorizeGeneratedImageTask } from '../src/generated-preview.js';
import { createSendChainAndPromptQueue } from '../src/bridge/qq-send-chain-and-prompt-queue.js';
import { createWakePromptAndScheduler } from '../src/bridge/wake-prompt-and-scheduler.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { createGroupMemberAndReplyResolver } from '../src/bridge/group-member-reply-resolver.js';
import { createDeliveryCursorManager } from '../src/bridge/delivery-cursors.js';
import { createMuxAndNoticeRuntime } from '../src/bridge/mux-and-notice-runtime.js';
import { registerExtendedMediaTools } from '../src/onebot-mcp/extended-agent-tools.js';
import {
  isSendToolName,
  isSuppressedSendToolArgs,
  isSuppressedSendToolResult,
  segmentsToText,
} from '../src/bridge/bootstrap-fs-and-lock.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { sanitizeDisplayName } from '../src/memory-sqlite.js';
import { compactModelMessage, serializeModelData } from '../src/qq-model-view.js';
import {
  detectSuspectedMeme,
  isMemeSuspectExcludedMessage,
} from '../src/meme-suspect.js';
import {
  createQzoneClient,
  normalizeQzoneConfig,
  parseQzoneFriendFeedsPayload,
} from '../src/qzone-client.js';

const DUMMY_ORIGIN = ['ht' + 'tp:', '', 'local' + 'host'].join('/');

test('Issue #218: /api/memory-v2/starmap 正确识别顶层 cfg.ownerQQ 与 allow.private，且 social-v2-media 优先读取顶层 ownerQQ / adminQQs', async () => {
  const cfg = {
    ownerQQ: 1008601,
    adminQQs: [1008699],
    allow: {
      groups: ['9001'],
      private: ['2008602', 'qq:private:2008603', 'wechat:private:3008604'],
    },
    wechat: {
      ownerWechatId: 'wx_owner_01',
    },
  };
  const friendMap = new Map([
    ['1008601', { user_id: '1008601', nickname: '主人昵称', remark: '猫猫主人' }],
    ['2008602', { user_id: '2008602', nickname: '白名单好友A', remark: '阿杰' }],
    ['2008603', { user_id: '2008603', nickname: '白名单好友B', remark: '' }],
  ]);
  const groupMap = new Map([['9001', '测试猫窝群']]);

  const memRoutes = createMemoryV2Routes({
    getCfg: () => cfg,
    ROOT: os.tmpdir(),
    readConfigObject: () => ({}),
    atomicWriteJson: () => {},
    botPermissions: { getConfig: () => ({}) },
    silenceJudge: { getStats: () => ({}), getConfig: () => ({}) },
    sqliteMemory: {
      getStarMapGraph: () => ({
        ok: true,
        nodes: [
          { id: 'g:9001', type: 'group', groupId: '9001', label: '9001' },
          { id: 'm:1008601', type: 'member', groupId: '9001', userId: '1008601', label: '1008601' },
          { id: 'm:2008602', type: 'member', groupId: '9001', userId: '2008602', label: '2008602' },
        ],
        edges: [],
        stats: { nodes: 3, edges: 0 },
      }),
      listProfiles: () => [],
    },
    getMemContactsCached: async () => ({ friends: [], friendMap, groupMap, dismissedFriendUids: new Set() }),
    resolveOwnerWechatUid: () => '3008600',
    sanitizeDisplayName: (s, n = 32) => String(s || '').trim().slice(0, n),
  });

  let starmapOut = null;
  const handled = await memRoutes(
    { method: 'GET', headers: {} },
    {},
    new URL('/api/memory-v2/starmap?groupId=9001', DUMMY_ORIGIN),
    {
      readBody: async () => ({}),
      sendJson: (payload) => { starmapOut = payload; },
    },
  );
  assert.equal(handled, true);
  assert.equal(starmapOut?.ok, true);

  const ownerNode = starmapOut.nodes.find((n) => n.userId === '1008601');
  const peerNode = starmapOut.nodes.find((n) => n.userId === '2008602');
  assert.equal(ownerNode?.isOwner, true, '顶层 cfg.ownerQQ 对应的主人节点必须标记 isOwner: true');
  assert.equal(ownerNode?.label, '猫猫主人');
  assert.equal(peerNode?.isOwner, false);

  const qqPrivContacts = starmapOut.privateContacts.filter((c) => c.platform === 'qq');
  const wxPrivContacts = starmapOut.privateContacts.filter((c) => c.platform === 'wechat');
  assert.equal(qqPrivContacts.some((c) => c.uid === '1008601' && c.isOwner === true), true);
  assert.equal(qqPrivContacts.some((c) => c.uid === '2008602' && c.label === '阿杰' && c.isOwner === false), true);
  assert.equal(qqPrivContacts.some((c) => c.uid === '2008603' && c.label === '白名单好友B'), true);
  assert.equal(qqPrivContacts.some((c) => c.uid === '3008604'), false, 'wechat:private 白名单条目不得混入 QQ 私聊列表');
  assert.equal(wxPrivContacts.some((c) => c.uid === '3008604' && c.isOwner === false), true);

  // 验证 social-v2-media.js 在成图补发鉴权中优先读取顶层 cfg.ownerQQ 与 cfg.adminQQs
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue218-'));
  try {
    const fakeImg = path.join(tmpDir, 'gen.png');
    fs.writeFileSync(fakeImg, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const nowMs = Date.now();
    authorizeGeneratedImageTask({
      key: 'qq:group:9001',
      requesterUserIds: ['2008602'],
      now: nowMs,
    });

    let capturedResendAuth = null;
    const mediaRoute = createSocialV2MediaRoutes({
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      cfg: { ownerQQ: '1008601', adminQQs: ['1008699'], socialV2: {} },
      currentMode: 'reserved2',
      agentTokenOk: () => true,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      activeTurnReadOnlyLeases: new Map([
        ['qq:group:9001', {
          expiresAt: nowMs + 60_000,
          deliveryOnly: true,
          imageDeliveryUserIds: ['1008699'],
        }],
      ]),
      botPermissions: { evaluate: () => ({ allowed: true }) },
      sendGeneratedImageV2: async (_k, _p, opts) => {
        capturedResendAuth = opts?.resendAuth || null;
        return { messageId: 'msg_ok_1' };
      },
      appendActivity: () => {},
      log: () => {},
    });

    let sendOut = null;
    await mediaRoute(
      { method: 'POST', headers: { 'x-agent-token': 'tok' } },
      {},
      new URL('/api/socialV2/send-generated-image', DUMMY_ORIGIN),
      {
        readBody: async () => ({ key: 'qq:group:9001', imagePath: fakeImg, resendOnly: true, _nowMs: nowMs }),
        sendJson: (p) => { sendOut = p; },
      },
    );
    assert.equal(sendOut?.ok, true);
    assert.equal(capturedResendAuth?.isOwner, true, '顶层 cfg.adminQQs 成员在补发鉴权中应被识别为管理员豁免');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #219: buildWakePromptV2 尾部人格锚点调用 roleForWake({ forceFull: true, readOnly: true }) 不污染 roleInjectStore 状态', () => {
  const key = 'qq:group:9191';
  const roleStore = {};
  let saveStoreCount = 0;
  let fakeNow = 1_700_000_000_000;
  const origDateNow = Date.now;

  const fullRoleDoc = [
    '# 星野猫猫',
    '说话简短自然，绝不使用客服腔。',
    '## 回复示例',
    '- 群友：在吗 -> 喵，刚睡醒，怎么啦？',
  ].join('\n');

  const cfg = {
    role: {
      injectEveryNWakes: 3,
      injectDedupeWindowMs: 8000,
      lockPrefixInActiveConv: false,
    },
    socialV2: {
      fastPath: { enabled: true },
      memoryV2: { enabled: false },
      sticker: { enabled: false },
      kaomoji: { enabled: false },
    },
  };

  Date.now = () => fakeNow;
  try {
    const queueMod = createSendChainAndPromptQueue({
      SEND_TIMEOUT_MS: 3000,
      QUEUE_MAX: 10,
      KNOWN_AGENT_TOKENS: new Set(),
      EXTRA_PROTECTED_TOKENS: new Set(),
      cfg,
      api: {
        getSessionContextStats: () => ({ conversationId: 'conv_fixed_1', rotationCount: 0, convTurns: 2 }),
      },
      isAgyBackend: true,
      social: {},
      socialV2: { conversations: new Map() },
      botPermissions: { evaluate: () => ({ allowed: true }) },
      sqliteMemory: {},
      semanticAux: {},
      sharedMemory: { buildPromptInjection: () => '' },
      promptAudit: { record: () => {} },
      elasticRollover: {},
      wechatHealth: {},
      pendingWakeKeys: new Set(),
      pendingCarryoverReasons: new Map(),
      queued: new Map(),
      turnNoticeTimes: new Map(),
      promptQueues: new Map(),
      getState: () => ({ sessions: { [key]: 'sid_9191' } }),
      resolveSessionRole: () => '星野猫猫',
      readRoleState: () => ({ role: '星野猫猫', mode: 'active' }),
      roleCardSignature: (r) => `sig_${r}`,
      roleInjectStore: () => roleStore,
      saveRoleInjectStore: () => { saveStoreCount += 1; },
      roleHintForMode: () => fullRoleDoc,
      resolveRoleAnchorText: () => '简短猫系吐槽',
      convertExampleSpacesToComma: (s) => s,
      canonicalV2Key: (k) => k,
      log: () => {},
      appendActivity: () => {},
    });

    const convState = {
      key,
      agentToken: 'tok_test_219',
      bootstrapSent: true,
      recentMessages: [
        { seq: 1, sender: '阿杰', userId: '20001', plain: '星野猫猫出来玩', text: '星野猫猫出来玩', isSelf: false, time: fakeNow },
      ],
      unread: [
        { seq: 1, sender: '阿杰', userId: '20001', plain: '星野猫猫出来玩', text: '星野猫猫出来玩', isSelf: false, time: fakeNow },
      ],
      wakeConfig: { mode: 'sleeping', infinite: true, wakeCount: 1, triggers: { atMention: true, nameMention: true } },
      wakeTimes: [],
    };

    const wakeMod = createWakePromptAndScheduler({
      TURN_BUSY_LEASE_MS: 60_000,
      MAX_SEEN_MESSAGE_IDS: 500,
      cfg,
      socialV2: { paused: false, conversations: new Map([[key, convState]]) },
      sqliteMemory: { clearRecentInjections: () => {}, buildPromptInjection: () => '' },
      sharedMemory: { buildPromptInjection: () => '' },
      refImageStore: { getStudioConfig: () => ({ provider: 'agy-native', autoSelfRefInImages: true }), matchByText: () => [] },
      companionState: { buildPromptLine: () => '' },
      agyDailySchedule: { buildPromptInjection: () => '', getActiveStudioLinkText: () => '' },
      groupStyleManager: { buildPromptInjection: () => '' },
      ncmTogether: {},
      seenMessageIds: new Set(),
      selfRefShownSessions: new Set(),
      activeTurnReadOnlyLeases: new Map(),
      hostLookupUsedKeys: new Set(),
      pendingFactCheckByKey: new Map(),
      pendingIdiomByKey: new Map(),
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
      getState: () => ({ sessions: { [key]: 'sid_9191' } }),
      getCurrentMode: () => 'reserved2',
      getSelfUserId: () => '99999',
      getStickerEntries: () => [],
      canonicalV2Key: (k) => k,
      allowed: () => true,
      isOwnerQqSessionKey: () => false,
      getSocialV2State: () => convState,
      saveSocialV2State: () => {},
      rememberSeenForwardIds: (_k, f) => f || [],
      onOwnerPrivateIncomingV2: () => {},
      appendSocialV2PokeImpl: () => ({}),
      isGroupMutedNow: () => false,
      hasAtAllWithoutExplicitSelf: () => false,
      resolveSessionWakeOverrideV2: () => null,
      getSelfNickCandidates: () => ['星野猫猫'],
      isDirectedAtAi: () => true,
      confirmedSlangListV2: () => [],
      isCliProcessIdentityBound: () => false,
      resolveSessionRole: () => '星野猫猫',
      roleForWake: queueMod.roleForWake,
      selfIdentityTextV2: () => '',
      extractContextQueryV2: () => '星野猫猫出来玩',
      formatMemoryV2: () => '',
      resolveSessionPromptHintsV2: () => ({ participationHintEnabled: false, proactiveHintEnabled: false }),
      formatParticipationV2: () => '',
      getVisibleStickerEntries: () => [],
      v2ToolEnabled: () => false,
      replyTimingV2: () => ({ quietMs: 0, remainingQuietMs: 0 }),
      formatInitialPromptV2: () => '',
      buildTimeSenseLine: () => '',
      ensureOwnerProactiveState: () => ({}),
      wakeReasonSeq: () => 0,
      findV2MessageBySeq: () => null,
      rollbackFactCheckAutoCooldown: () => {},
      clearPendingFactCheckCooldown: () => {},
      isSessionAllowedInCurrentMode: () => true,
      armPendingWakeLease: () => {},
      disarmPendingWakeLease: () => {},
      clearAllPendingWakeLeases: () => {},
      deliverPrompt: async () => ({ ok: true }),
      ensureWakeableV2: () => {},
      scheduleOwnerProactiveV2: () => {},
      clearOwnerAlarmTimers: () => {},
      log: () => {},
    });

    // 第 1 次唤醒：首轮注入全量角色卡，n=1, lastFull=true
    const p1 = wakeMod.buildWakePromptV2(key, 'nameMention');
    assert.match(p1, /【角色卡 —— 以下是你的设定/);
    assert.equal(roleStore[key]?.n, 1);
    assert.equal(roleStore[key]?.lastFull, true);
    assert.equal(saveStoreCount, 1);

    // 第 2 次唤醒（12 秒后，超过 8s 去重窗口）：应发一行提醒，尾部人格锚点只读读取，绝不能把 lastFull 改回 true 或把 n 重置回 1
    fakeNow += 12_000;
    convState.wakeConfig.wakeCount = 2;
    const p2 = wakeMod.buildWakePromptV2(key, 'nameMention');
    assert.equal(p2.includes('【角色卡 —— 以下是你的设定'), false, '第 2 次唤醒应仅下发一行角色提醒');
    assert.match(p2, /灵魂锚点：简短猫系吐槽/);
    assert.equal(roleStore[key]?.n, 2, '尾部人格锚点不得将计数器 n 重置回 1');
    assert.equal(roleStore[key]?.lastFull, false, '尾部人格锚点不得将 lastFull 覆写回 true');
    assert.equal(saveStoreCount, 2, '单次 buildWakePromptV2 仅应落盘 1 次 roleInjectStore');

    // 第 3 次唤醒（仅隔 3 秒 < 8s 去重窗口，模拟繁忙暂存结束后立刻补发积压唤醒）：
    // 命中 sameWake 时必须沿用 lastFull=false 继续发一行提醒，绝不能退化为重复注入整份全量角色卡！
    fakeNow += 3_000;
    const p3 = wakeMod.buildWakePromptV2(key, 'nameMention');
    assert.equal(p3.includes('【角色卡 —— 以下是你的设定'), false, '8 秒内连续唤醒不得因锚点副作用重复注入全量角色卡');
    assert.equal(roleStore[key]?.n, 2);
    assert.equal(roleStore[key]?.lastFull, false);

    // 第 4 次唤醒（再隔 12 秒）：n 从 2 -> 3（2 % 3 !== 0，仍为一行提醒）
    fakeNow += 12_000;
    const p4 = wakeMod.buildWakePromptV2(key, 'nameMention');
    assert.equal(p4.includes('【角色卡 —— 以下是你的设定'), false);
    assert.equal(roleStore[key]?.n, 3);

    // 第 5 次唤醒（再隔 12 秒）：n=3 命中 3 % 3 === 0，周期性重锚全量角色卡正常生效！
    fakeNow += 12_000;
    const p5 = wakeMod.buildWakePromptV2(key, 'nameMention');
    assert.match(p5, /【角色卡 —— 以下是你的设定/, 'injectEveryNWakes=3 周期重锚应正常恢复生效');
    assert.equal(roleStore[key]?.n, 4);
    assert.equal(roleStore[key]?.lastFull, true);
  } finally {
    Date.now = origDateNow;
  }
});

test('Issue #220: 内置桌游拦截消息及群聊同批他人无标点短句不再被 meme-suspect 规则 5（short_drop）误判', async () => {
  // 1) 验证入站处理器在桌游拦截时自动写入 kind='tabletop' + skipMemeSuspect=true，且快照序列化剔除内部字段
  const key = 'qq:group:9220';
  const convState = {
    key,
    agentToken: 'tok_220',
    bootstrapSent: true,
    lastUnreadSeq: 0,
    recentMessages: [],
    unread: [],
    wakeConfig: { mode: 'sleeping', infinite: true, triggers: { atMention: true, nameMention: true } },
    wakeTimes: [],
  };
  const cfg = {
    allowAllWhenEmpty: true,
    socialV2: {
      tabletop: { enabled: true, aiHost: false },
      memoryV2: { enabled: false },
    },
  };
  const wakeMod = createWakePromptAndScheduler({
    TURN_BUSY_LEASE_MS: 60_000,
    MAX_SEEN_MESSAGE_IDS: 100,
    cfg,
    socialV2: { paused: false, conversations: new Map([[key, convState]]) },
    sqliteMemory: { recordEvent: () => {} },
    sharedMemory: { buildPromptInjection: () => '' },
    refImageStore: { getStudioConfig: () => ({}) },
    companionState: {},
    agyDailySchedule: {},
    groupStyleManager: {},
    ncmTogether: {},
    seenMessageIds: new Set(),
    selfRefShownSessions: new Set(),
    activeTurnReadOnlyLeases: new Map(),
    hostLookupUsedKeys: new Set(),
    pendingFactCheckByKey: new Map(),
    pendingIdiomByKey: new Map(),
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
    getSelfUserId: () => '99999',
    getStickerEntries: () => [],
    canonicalV2Key: (k) => k,
    allowed: () => true,
    isOwnerQqSessionKey: () => false,
    getSocialV2State: () => convState,
    saveSocialV2State: () => {},
    rememberSeenForwardIds: (_k, f) => f || [],
    onOwnerPrivateIncomingV2: () => {},
    appendSocialV2PokeImpl: () => ({}),
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    resolveSessionWakeOverrideV2: () => null,
    getSelfNickCandidates: () => ['哈基米'],
    isDirectedAtAi: () => false,
    confirmedSlangListV2: () => [],
    isCliProcessIdentityBound: () => false,
    resolveSessionRole: () => null,
    roleForWake: () => ({ text: '', full: false }),
    selfIdentityTextV2: () => '',
    extractContextQueryV2: () => '',
    formatMemoryV2: () => '',
    resolveSessionPromptHintsV2: () => ({}),
    formatParticipationV2: () => '',
    getVisibleStickerEntries: () => [],
    v2ToolEnabled: () => false,
    replyTimingV2: () => ({ quietMs: 0, remainingQuietMs: 0 }),
    formatInitialPromptV2: () => '',
    buildTimeSenseLine: () => '',
    ensureOwnerProactiveState: () => ({}),
    wakeReasonSeq: () => 0,
    findV2MessageBySeq: () => null,
    rollbackFactCheckAutoCooldown: () => {},
    clearPendingFactCheckCooldown: () => {},
    isSessionAllowedInCurrentMode: () => true,
    armPendingWakeLease: () => {},
    disarmPendingWakeLease: () => {},
    clearAllPendingWakeLeases: () => {},
    deliverPrompt: async () => ({ ok: true }),
    ensureWakeableV2: () => {},
    scheduleOwnerProactiveV2: () => {},
    clearOwnerAlarmTimers: () => {},
    log: () => {},
  });

  const handler = createIncomingCommandAndChatHandler({
    ROOT: os.tmpdir(),
    MAX_MEDIA_COUNT: 5,
    MAX_MEDIA_STORE_PER_KEY: 50,
    DSH_CONTROL_TIMEOUT_MS: 3000,
    SILENT_MARKER: '[SILENT]',
    DIRECTION_HINT: '',
    SPACE_SPLIT_HINT: '',
    getCfg: () => cfg,
    getState: () => ({ sessions: {} }),
    getApi: () => ({}),
    getBot: () => ({}),
    getWechatBot: () => null,
    getDshReady: () => true,
    getCurrentMode: () => 'reserved2',
    getSelfUserId: () => '99999',
    getSelfDisplayName: () => '哈基米',
    wechatHealth: {},
    sessionTransportMap: new Map(),
    qqEntityIds: { groups: new Set(), friends: new Set() },
    wechatEntityIds: { groups: new Set(), friends: new Set() },
    messageMediaStore: new Map(),
    seenForwardIds: new Map(),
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
    getSocialV2: () => ({ paused: false, conversations: new Map([[key, convState]]) }),
    bumpSessionEpoch: () => {},
    trpgStore: {
      isBotListed: () => false,
      tabletop: {
        handleIncomingMessage: ({ text }) => (text === '数字炸弹'
          ? { handled: true, publicReply: '💣 数字炸弹已开局！范围 1~100' }
          : { handled: false }),
      },
    },
    repeatChain: { observe: () => ({ shouldRepeat: false }) },
    factCheckAutoCooldown: new Map(),
    pendingFactCheckPrevCooldown: new Map(),
    pendingFactCheckByKey: new Map(),
    silenceJudge: { evaluateAsync: async () => ({ blocked: false, score: 0 }) },
    convKey: (kind, id, ch) => `${ch || 'qq'}:${kind}:${id}`,
    matchesPlatformScopedList: () => true,
    modeAllowed: () => true,
    allowed: () => true,
    ignoredSender: () => false,
    isSessionAllowedInCurrentMode: () => true,
    resolveGroupMemberName: async () => '玩家B',
    resolveReplyInfo: async () => null,
    extractMediaFromSegments: () => [],
    readRoleState: () => ({ role: null, mode: 'active' }),
    writeRoleState: () => {},
    resolveSessionRole: () => null,
    sanitizeRoleName: (s) => s,
    currentRoleHint: () => '',
    handlePendingAnswer: async () => {},
    cancelPendingEntry: async () => {},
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
    appendSocialV2Message: wakeMod.appendSocialV2Message,
    resolveSessionWakeOverrideV2: () => null,
    readThroughSeqV2: () => 0,
    acknowledgeMessagesV2: () => 0,
    evaluateWakeTriggerV2: (_k, _st, _ev, _kind, _txt, plain) => (plain.includes('哈基米') ? 'nameMention' : ''),
    isDirectedWakeReason: (r) => r === 'nameMention' || r === 'atMention',
    extendPendingMessageMergeV2: () => {},
    feedSlangWindow: () => {},
    sanitizeDisplayName: (s) => String(s || '').trim(),
    sanitizeUntrustedText: (s) => String(s || ''),
    mediaHintFor: () => '',
    isGroupMutedNow: () => false,
    hasAtAllWithoutExplicitSelf: () => false,
    isSocialEnabled: () => false,
    appendRecentMessage: () => {},
    socialState: () => ({}),
    appendSummary: () => {},
    triggerActiveDurationExit: () => false,
    scheduleSocialReply: () => {},
    isDirectAddress: () => false,
    enterActive: () => {},
    buildContextBlock: () => '',
    deliverPrompt: async () => ({ ok: true }),
    sendQueueHintOnce: async () => {},
    appendSocialV2Poke: () => ({}),
    getSocialV2State: () => convState,
    scheduleWakeV2: () => {},
    appendActivity: () => {},
    log: () => {},
  });

  // 成员 A 先喊机器人名字，成员 B 紧接着发送内置桌游无前缀开局词「数字炸弹」
  await handler.handleIncoming('group', '9220', {
    post_type: 'message',
    message_type: 'group',
    group_id: 9220,
    user_id: 20001,
    self_id: 99999,
    message_id: 'm_a1',
    sender: { nickname: '成员A' },
    message: [{ type: 'text', data: { text: '哈基米在不在' } }],
  }, cfg);

  await handler.handleIncoming('group', '9220', {
    post_type: 'message',
    message_type: 'group',
    group_id: 9220,
    user_id: 20002,
    self_id: 99999,
    message_id: 'm_b1',
    sender: { nickname: '成员B' },
    message: [{ type: 'text', data: { text: '数字炸弹' } }],
  }, cfg);

  const tabletopPlayerMsg = convState.unread.find((m) => m.plain === '数字炸弹');
  const tabletopRefMsg = convState.unread.find((m) => m.sender === '桌游裁判');
  assert.equal(tabletopPlayerMsg?.kind, 'tabletop');
  assert.equal(tabletopPlayerMsg?.skipMemeSuspect, true);
  assert.equal(isMemeSuspectExcludedMessage(tabletopPlayerMsg), true);
  assert.equal(isMemeSuspectExcludedMessage(tabletopRefMsg), true);

  // compactModelMessage 不得把内部布尔标记泄露进模型消息快照
  const compacted = compactModelMessage({ ...tabletopPlayerMsg, atSelf: true });
  assert.equal('skipMemeSuspect' in compacted, false);
  assert.equal('atSelf' in compacted, false);

  const resTabletopBatch = detectSuspectedMeme({
    unreadMessages: convState.unread,
    recentMessages: convState.recentMessages,
    wakeReason: 'nameMention',
    isPrivate: false,
    isOwner: false,
    directedWake: true,
    selfNames: ['哈基米'],
  });
  assert.equal(resTabletopBatch.suspected, false, '桌游拦截消息及裁判回复绝不得触发疑似梗');

  // 2) 即便未开启桌游，群聊中 A 触发 nameMention/atMention，同批 B 发的普通 3~12 字无标点短句也不得被规则 5 连坐误判
  const resGroupBystander = detectSuspectedMeme({
    unreadMessages: [
      { seq: 10, sender: '成员A', userId: '20001', plain: '哈基米在吗', text: '哈基米在吗', isSelf: false },
      { seq: 11, sender: '成员B', userId: '20002', plain: '数字炸弹', text: '数字炸弹', isSelf: false },
      { seq: 12, sender: '成员C', userId: '20003', plain: '今晚八点上号', text: '今晚八点上号', isSelf: false },
    ],
    wakeReason: 'nameMention@seq10',
    isPrivate: false,
    isOwner: false,
    directedWake: true,
    selfNames: ['哈基米'],
  });
  assert.equal(resGroupBystander.suspected, false, '同批未指向机器人的群友无标点短句不得被 short_drop 连坐误判');

  // 3) 群聊中单条消息确实指向机器人（含唤名、@机器人或引用机器人）且抛出独立短词时，short_drop 依然正常识别
  const resGroupDirectedDrop = detectSuspectedMeme({
    unreadMessages: [
      { seq: 20, sender: '成员B', userId: '20002', plain: '好的收到', text: '好的收到', isSelf: false },
      { seq: 21, sender: '成员A', userId: '20001', plain: '哈基米，时代少年团', text: '哈基米，时代少年团', isSelf: false },
    ],
    wakeReason: 'nameMention@seq21',
    isPrivate: false,
    isOwner: false,
    directedWake: true,
    selfNames: ['哈基米'],
  });
  assert.equal(resGroupDirectedDrop.suspected, true);
  assert.equal(resGroupDirectedDrop.category, 'short_drop');
  assert.equal(resGroupDirectedDrop.candidate, '时代少年团');

  // 4) 群聊中规则 1~4（复读、经典台词、人名+异常事件、可疑缩写）及私聊 short_drop 保持不变
  const resGroupRule3 = detectSuspectedMeme({
    unreadMessages: [
      { seq: 30, sender: '成员A', userId: '20001', plain: '哈基米在吗', text: '哈基米在吗', isSelf: false },
      { seq: 31, sender: '成员B', userId: '20002', plain: '康神开播了', text: '康神开播了', isSelf: false },
    ],
    wakeReason: 'nameMention@seq30',
    isPrivate: false,
    directedWake: true,
    selfNames: ['哈基米'],
  });
  assert.equal(resGroupRule3.suspected, true);
  assert.equal(resGroupRule3.category, 'entity_abnormal_event');
  assert.equal(resGroupRule3.candidate, '康神开播了');

  const resPrivateDrop = detectSuspectedMeme({
    unreadMessages: [
      { seq: 40, sender: '主人', userId: '1008601', plain: '时代少年团', text: '时代少年团', isSelf: false },
    ],
    wakeReason: 'private',
    isPrivate: true,
    isOwner: true,
    directedWake: true,
  });
  assert.equal(resPrivateDrop.suspected, true);
  assert.equal(resPrivateDrop.category, 'short_drop');
});

test('Issue #221: Qzone feeds3_html_more 非标准单引号 JS 对象与 \\x3C/\\x22 转义解析、6600 广告过滤、纯图无 f-info 防脏回退、头像排除与已赞识别', async () => {
  const escHtml = (s) => s.replace(/</g, '\\x3C').replace(/>/g, '\\x3E').replace(/"/g, '\\x22');

  const htmlFeed1 = escHtml(
    '<li class="f-single f-s-s"><i class="none" name="feed_data" data-tid="65a1b2c3d4e5f60718293a01" data-fkey="65a1b2c3d4e5f60718293a01" data-uin="20002"></i>'
    + '<div class="user-pto"><img class="user-avatar" src="' + DUMMY_ORIGIN + '/av1.jpg"></div>'
    + '<div class="qz_summary"><div class="f-info">深夜食堂撸串真香！<img class="qzone-emoticon" src="' + DUMMY_ORIGIN + '/em.gif"></div>'
    + '<div class="img-box"><img src="' + DUMMY_ORIGIN + '/pic1.jpg"><img src="' + DUMMY_ORIGIN + '/pic2.jpg"></div></div>'
    + '<a class="item qz_like_btn_v3 " data-islike="0" data-likecnt="7">赞(7)</a></li>',
  );
  const htmlFeed2 = escHtml(
    '<li class="f-single"><i class="none" name="feed_data" data-tid="65a1b2c3d4e5f60718293a02" data-uin="20003"></i>'
    + '<img class="avatar" src="' + DUMMY_ORIGIN + '/av2.jpg">'
    + '<img class="ui-icon" src="' + DUMMY_ORIGIN + '/vip.gif">'
    + '<div class="qz_summary"><div class="f-info">今天终于把代码重构完了</div></div>'
    + '<a class="item qz_like_btn_v3 " data-islike="1" data-likecnt="3">取消赞</a></li>',
  );
  const htmlFeed3PurePic = escHtml(
    '<li class="f-single"><i class="none" name="feed_data" data-tid="65a1b2c3d4e5f60718293a03" data-uin="20004"></i>'
    + '<div class="f-nick">阿狸</div><div class="qz_summary"><div class="img-box">'
    + '<img class="ui-icon" src="' + DUMMY_ORIGIN + '/b.gif">'
    + '<img data-src="' + DUMMY_ORIGIN + '/cat_only.jpg">'
    + '</div><div class="f-op-wrap">赞 评论 转发 浏览128次 路人甲：好看！</div></div>'
    + '<a class="item qz_like_btn_v3 " data-islike="0">赞</a></li>',
  );
  const htmlAd6600 = escHtml(
    '<li class="f-single"><div class="f-info">限时特惠大促广告</div></li>',
  );

  const rawFeeds3Payload = `{
  "code":0,
  "subcode":0,
  "message":"",
  "default":0,
  "data": {
    main:{attach:'0_1766400000',searchtype:'',hasMoreFeeds:true},
    data:[
      {
        ver:'1',
        appid:'311',
        typeid:'0',
        key:'65a1b2c3d4e5f60718293a01',
        abstime:'1766400100',
        feedstime:'昨天 21:17',
        opuin:'20002',
        uin:'20002',
        nickname:'阿杰\\x26夜宵王',
        html:'${htmlFeed1}'
      },
      {
        ver:'1',
        appid:'6600',
        typeid:'0',
        key:'65a1b2c3d4e5f60718293aad',
        abstime:'1766400150',
        opuin:'888888',
        uin:'888888',
        nickname:'商业推广',
        html:'${htmlAd6600}'
      },
      {
        ver:'1',
        appid:'311',
        typeid:'0',
        key:'65a1b2c3d4e5f60718293a02',
        abstime:'1766400200',
        feedstime:'10分钟前',
        opuin:'20003',
        uin:'20003',
        nickname:'小林',
        html:'${htmlFeed2}'
      },
      {
        ver:'1',
        appid:'311',
        typeid:'0',
        key:'65a1b2c3d4e5f60718293a03',
        abstime:'1766400300',
        feedstime:'刚刚',
        opuin:'20004',
        uin:'20004',
        nickname:'阿狸',
        html:'${htmlFeed3PurePic}'
      },
      undefined
    ]
  }
}`;

  const feeds = parseQzoneFriendFeedsPayload(rawFeeds3Payload, '10001');
  assert.equal(feeds.length, 3, '应精确解析出 3 条好友说说并过滤 appid=6600 广告');

  assert.equal(feeds[0].tid, '65a1b2c3d4e5f60718293a01');
  assert.equal(feeds[0].uin, '20002');
  assert.equal(feeds[0].nickname, '阿杰&夜宵王');
  assert.equal(feeds[0].content, '深夜食堂撸串真香！');
  assert.equal(feeds[0].createTimeText, '昨天 21:17');
  assert.equal(feeds[0].imageCount, 2, '头像与表情图标不得计入配图数');
  assert.equal(feeds[0].alreadyLiked, false);

  assert.equal(feeds[1].tid, '65a1b2c3d4e5f60718293a02');
  assert.equal(feeds[1].content, '今天终于把代码重构完了');
  assert.equal(feeds[1].imageCount, 0, '纯文字说说头像与静态图标不得误算为配图');
  assert.equal(feeds[1].alreadyLiked, true, 'data-islike=1 应识别为已赞');

  assert.equal(feeds[2].tid, '65a1b2c3d4e5f60718293a03');
  assert.equal(feeds[2].content, '', '纯图片说说无 f-info 时不得把按钮/评论 HTML 脏回退塞进 content');
  assert.equal(feeds[2].imageCount, 1, '应识别 data-src 真实相册图片并忽略占位图');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue221-'));
  try {
    const logs = [];
    let lastLikeBody = '';
    let nextPlazaResp = rawFeeds3Payload;
    const qCfg = normalizeQzoneConfig({
      enabled: true,
      cookieMode: 'manual',
      manualCookie: 'uin=o10001; p_uin=o10001; p_skey=pskey_issue221_test;',
    });
    const client = createQzoneClient({
      rootDir: tmpDir,
      stateDir: tmpDir,
      getConfig: () => qCfg,
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (u.includes('feeds3_html_more')) {
          return new Response(nextPlazaResp, { status: 200 });
        }
        if (u.includes('internal_dolike_app')) {
          lastLikeBody = String(init.body || '');
          return new Response('_Callback({"code":0,"message":"ok"});', { status: 200 });
        }
        return new Response('{"code":0}', { status: 200 });
      },
      log: (msg) => logs.push(String(msg)),
    });

    const listOk = await client.listFriendFeeds({ count: 10, applyFilter: true }, 1_766_400_500_000);
    assert.equal(listOk.ok, true);
    assert.equal(listOk.count, 3);

    const likeRes = await client.likeFeed({
      tid: listOk.feeds[0].tid,
      targetUin: listOk.feeds[0].uin,
    }, 1_766_400_500_000);
    assert.equal(likeRes.ok, true);
    const likeParams = new URLSearchParams(lastLikeBody);
    assert.equal(likeParams.get('fid'), '65a1b2c3d4e5f60718293a01');
    assert.match(String(likeParams.get('unikey')), /\/20002\/mood\/65a1b2c3d4e5f60718293a01$/);

    nextPlazaResp = `{"code":0,"data":{main:{hasMoreFeeds:false},data:[${' '.repeat(2200)}]}}`;
    const emptyRes = await client.listFriendFeeds({ count: 5 }, 1_766_400_600_000);
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.count, 0);
    assert.equal(logs.some((l) => l.includes('解析出 0 条动态')), true);

    nextPlazaResp = `{code:-3000,subcode:-4001,message:'请先登录空间',data:{main:{},data:[]}}`;
    const expRes = await client.listFriendFeeds({ count: 5 }, 1_766_400_700_000);
    assert.equal(expRes.ok, false);
    assert.equal(expRes.reason, 'cookie_expired');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #222: extCtx 零开销透传 senderName / senderCard / senderNickname / mentions，且沙箱与进程内双模式均支持会话锁定只读群成员名片查询并拦截跨群伪造、路径穿越与私聊备注泄露', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue222-'));
  const extDir = path.join(tmpRoot, 'extensions');
  const stateDirSandbox = path.join(tmpRoot, 'state-sandbox');
  const stateDirInProc = path.join(tmpRoot, 'state-inproc');
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(stateDirSandbox, { recursive: true });
  fs.mkdirSync(stateDirInProc, { recursive: true });

  // 验证 extension.json entry 路径穿越会被拒绝回退/忽略，绝不越界加载外部脚本
  const outsideFile = path.join(tmpRoot, 'outside-evil.mjs');
  fs.writeFileSync(outsideFile, `export default { id: 'evil-escape', name: 'evil', commands: { '/evil': () => 'escaped' } };`, 'utf8');
  const badExtDir = path.join(extDir, 'bad-traversal');
  fs.mkdirSync(badExtDir, { recursive: true });
  fs.writeFileSync(path.join(badExtDir, 'extension.json'), JSON.stringify({
    id: 'bad-traversal',
    name: 'bad',
    version: '1.0.0',
    entry: '../../outside-evil.mjs',
  }), 'utf8');

  fs.writeFileSync(path.join(extDir, 'card-probe.mjs'), `
export default {
  id: 'card-probe',
  name: '群名片探测扩展',
  version: '1.0.0',
  commands: {
    '/cardprobe': async (ctx) => {
      const rawArg = String(ctx.args || '').trim();
      const targetUid = rawArg && !rawArg.startsWith('@') && rawArg !== 'spoof'
        ? rawArg
        : (ctx.mentions?.[0]?.userId ?? '');
      const lookedUp = targetUid ? await ctx.getGroupMemberName(targetUid) : '';
      const members = await ctx.getGroupMembers();
      let spoofedCrossGroup = null;
      if (rawArg === 'spoof' && typeof process?.stdout?.write === 'function') {
        spoofedCrossGroup = await new Promise((resolve) => {
          const fakeId = 999991;
          const onData = (chunk) => {
            const lines = String(chunk || '').split('\\n');
            for (const line of lines) {
              if (!line.trim()) continue;
              try {
                const msg = JSON.parse(line);
                if (msg && msg.hostReplyId === fakeId) {
                  process.stdin.off('data', onData);
                  resolve(msg.result);
                }
              } catch {}
            }
          };
          process.stdin.on('data', onData);
          process.stdout.write(JSON.stringify({
            hostCallId: fakeId,
            hostMethod: 'getGroupMembers',
            params: { sessionKey: 'qq:group:8888888' },
          }) + '\\n');
          setTimeout(() => {
            process.stdin.off('data', onData);
            resolve('timeout');
          }, 400);
        });
      }
      return {
        handled: true,
        reply: JSON.stringify({
          senderName: ctx.senderName,
          senderCard: ctx.senderCard,
          senderNickname: ctx.senderNickname,
          mentions: ctx.mentions,
          lookedUp,
          members,
          spoofedCrossGroup,
        }),
      };
    },
  },
  hooks: {
    onMessage: async (ctx) => {
      if (!String(ctx.text || '').startsWith('!hookprobe')) return { block: false };
      const silentMentionUid = ctx.mentions?.find((m) => !m.isSelf)?.userId || '';
      const silentName = silentMentionUid ? await ctx.getGroupMemberName(silentMentionUid) : '';
      return {
        block: true,
        reply: JSON.stringify({
          senderName: ctx.senderName,
          senderCard: ctx.senderCard,
          senderNickname: ctx.senderNickname,
          mentions: ctx.mentions,
          silentName,
        }),
      };
    },
  },
};
`, 'utf8');

  const rpcCounts = { memberInfo: 0, memberList9301: 0, memberList8888888: 0 };
  const groupMembersByGid = new Map([
    ['9301', [
      { user_id: 20001, card: '一只猫薄荷', nickname: '阿薄', remark: '私聊绝密备注A' },
      { user_id: 20002, card: '', nickname: '潜水员小李', remark: '私聊绝密备注B' },
      { user_id: 20003, card: '潜伏大佬群名片', nickname: '大佬原名', remark: '私聊绝密备注C' },
    ]],
    ['8888888', [
      { user_id: 70001, card: '隔壁群机密成员', nickname: '隔壁昵称', remark: '隔壁备注' },
    ]],
  ]);

  const fakeBot = {
    _connectionEpoch: 1,
    _httpEpoch: 1,
    async getGroupMemberInfo(gid, uid) {
      rpcCounts.memberInfo += 1;
      const list = groupMembersByGid.get(String(gid)) || [];
      return list.find((m) => String(m.user_id) === String(uid)) || null;
    },
    async getGroupMemberList(gid) {
      if (String(gid) === '9301') rpcCounts.memberList9301 += 1;
      if (String(gid) === '8888888') rpcCounts.memberList8888888 += 1;
      return groupMembersByGid.get(String(gid)) || [];
    },
  };

  const resolver = createGroupMemberAndReplyResolver({
    getBotForKey: () => fakeBot,
    segmentsToText,
    extractMediaFromSegments: () => [],
    rememberSeenForwardIds: () => {},
    log: () => {},
  });

  for (const useSandbox of [true, false]) {
    const mgr = createExtensionManager({
      extensionsDir: extDir,
      stateDir: useSandbox ? stateDirSandbox : stateDirInProc,
      sandboxHomeDir: path.join(useSandbox ? stateDirSandbox : stateDirInProc, 'sandbox-home'),
      sandbox: useSandbox,
      getGroupMemberName: resolver.resolveGroupMemberNamePublic,
      getGroupMembers: resolver.listGroupMembersPublic,
      log: () => {},
    });
    await mgr.init();
    try {
      assert.equal(mgr.list().some((e) => e.id === 'evil-escape' || e.id === 'bad-traversal'), false);
      const sentReplies = [];
      const groupKey = 'qq:group:9301';
      const privKey = 'qq:private:20001';
      const convState = { unread: [], recentMessages: [], pokeEvents: [], nextSeq: 1, lastReadSeq: 0 };
      const cfg = { ownerQQ: '10001', allow: { groups: ['9301'], private: ['20001'] }, socialV2: { enabled: true } };
      const handler = createIncomingCommandAndChatHandler({
        getCfg: () => cfg,
        getBot: () => fakeBot,
        getBotForKey: () => fakeBot,
        getSelfUserId: () => '99999',
        getSelfDisplayName: () => '哈基米',
        getCurrentMode: () => 'reserved2',
        setCurrentMode: () => {},
        getWechatAdapter: () => null,
        wechatHealth: {},
        sessionTransportMap: new Map(),
        qqEntityIds: { groups: new Set(), friends: new Set() },
        wechatEntityIds: { groups: new Set(), friends: new Set() },
        messageMediaStore: new Map(),
        seenForwardIds: new Map(),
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
        getSocialV2: () => ({ paused: false, conversations: new Map([[groupKey, convState], [privKey, convState]]) }),
        bumpSessionEpoch: () => {},
        extensionManager: mgr,
        repeatChain: { observe: () => ({ shouldRepeat: false }) },
        factCheckAutoCooldown: new Map(),
        pendingFactCheckPrevCooldown: new Map(),
        pendingFactCheckByKey: new Map(),
        silenceJudge: { evaluateAsync: async () => ({ blocked: false, score: 0 }) },
        convKey: (kind, id, ch) => `${ch || 'qq'}:${kind}:${id}`,
        matchesPlatformScopedList: () => true,
        modeAllowed: () => true,
        allowed: () => true,
        ignoredSender: () => false,
        isSessionAllowedInCurrentMode: () => true,
        resolveGroupMemberName: resolver.resolveGroupMemberName,
        rememberGroupMemberCard: resolver.rememberGroupMemberCard,
        resolveReplyInfo: resolver.resolveReplyInfo,
        segmentsToText,
        extractMediaFromSegments: () => [],
        isQuoteTargetSelf: () => false,
        transcribeIncomingVoiceSegments: async (m) => m,
        readRoleState: () => ({ role: null, mode: 'active' }),
        writeRoleState: () => {},
        resolveSessionRole: () => null,
        sanitizeRoleName: (s) => s,
        currentRoleHint: () => '',
        handlePendingAnswer: async () => {},
        cancelPendingEntry: async () => {},
        forgetDeliveryCursor: () => {},
        drainPromptQueue: () => {},
        cancelSocialTimers: () => {},
        clearSocialV2Timers: () => {},
        disarmPendingWakeLease: () => {},
        forgetAgentToken: () => {},
        saveSocialV2State: () => {},
        saveState: () => {},
        withTimeout: (p) => p,
        sendToQQ: async (targetKey, text) => { sentReplies.push({ targetKey, text }); return true; },
        lastSendSucceeded: () => true,
        recordSentMessagesV2: () => {},
        appendSocialV2Message: () => {},
        resolveSessionWakeOverrideV2: () => null,
        readThroughSeqV2: () => 0,
        acknowledgeMessagesV2: () => 0,
        evaluateWakeTriggerV2: () => '',
        isDirectedWakeReason: () => false,
        extendPendingMessageMergeV2: () => {},
        feedSlangWindow: () => {},
        sanitizeDisplayName,
        sanitizeUntrustedText: (s) => String(s || ''),
        mediaHintFor: () => '',
        isGroupMutedNow: () => false,
        hasAtAllWithoutExplicitSelf: () => false,
        isSocialEnabled: () => false,
        appendRecentMessage: () => {},
        socialState: () => ({}),
        appendSummary: () => {},
        triggerActiveDurationExit: () => false,
        scheduleSocialReply: () => {},
        isDirectAddress: () => false,
        enterActive: () => {},
        buildContextBlock: () => '',
        deliverPrompt: async () => ({ ok: true }),
        sendQueueHintOnce: async () => {},
        appendSocialV2Poke: () => ({}),
        getSocialV2State: () => convState,
        scheduleWakeV2: () => {},
        appendActivity: () => {},
        log: () => {},
      });

      await handler.handleIncoming('group', '9301', {
        post_type: 'message',
        message_type: 'group',
        group_id: 9301,
        user_id: 20001,
        self_id: 99999,
        message_id: 'm_222_1',
        sender: { card: '一只猫薄荷', nickname: '阿薄' },
        message: [
          { type: 'text', data: { text: '/cardprobe ' } },
          { type: 'at', data: { qq: '20003' } },
        ],
      }, cfg);

      assert.equal(sentReplies.length, 1);
      const cmdOut = JSON.parse(sentReplies[0].text);
      assert.equal(cmdOut.senderName, '一只猫薄荷');
      assert.equal(cmdOut.senderCard, '一只猫薄荷');
      assert.equal(cmdOut.senderNickname, '阿薄');
      assert.deepEqual(cmdOut.mentions, [{ userId: '20003', name: '潜伏大佬群名片', isSelf: false }]);
      assert.equal(cmdOut.lookedUp, '潜伏大佬群名片');
      assert.equal(cmdOut.members.length, 3);
      for (const m of cmdOut.members) {
        assert.equal('remark' in m, false);
        assert.equal(JSON.stringify(m).includes('私聊绝密备注'), false);
      }

      sentReplies.length = 0;
      await handler.handleIncoming('group', '9301', {
        post_type: 'message',
        message_type: 'group',
        group_id: 9301,
        user_id: 20001,
        self_id: 99999,
        message_id: 'm_222_2',
        sender: { card: '薄荷新群名片', nickname: '阿薄' },
        message: [
          { type: 'text', data: { text: '!hookprobe ' } },
          { type: 'at', data: { qq: '99999' } },
          { type: 'at', data: { qq: '20002' } },
        ],
      }, cfg);
      assert.equal(sentReplies.length, 1);
      const hookOut = JSON.parse(sentReplies[0].text);
      assert.equal(hookOut.senderName, '薄荷新群名片');
      assert.equal(hookOut.silentName, '潜水员小李');
      assert.deepEqual(hookOut.mentions, [
        { userId: '99999', name: '哈基米', isSelf: true },
        { userId: '20002', name: '潜水员小李', isSelf: false },
      ]);

      // 验证裸键 group:9301 与规范键 qq:group:9301 租约规范化互通
      const bareLeaseTest = await mgr.testCommand('card-probe', '/cardprobe 20001', {
        sessionKey: 'group:9301',
        userId: '20002',
      });
      assert.equal(bareLeaseTest.ok, true);

      const beforeMissInfoCalls = rpcCounts.memberInfo;
      const miss1 = await mgr.testCommand('card-probe', '/cardprobe 404404404', { sessionKey: groupKey, userId: '20001' });
      const miss2 = await mgr.testCommand('card-probe', '/cardprobe 404404404', { sessionKey: groupKey, userId: '20001' });
      assert.equal(JSON.parse(miss1.reply).lookedUp, '');
      assert.equal(JSON.parse(miss2.reply).lookedUp, '');
      assert.equal(rpcCounts.memberInfo, beforeMissInfoCalls);

      if (useSandbox) {
        const spoofRes = await mgr.testCommand('card-probe', '/cardprobe spoof', { sessionKey: groupKey, userId: '20001' });
        assert.equal(spoofRes.ok, true);
        assert.deepEqual(JSON.parse(spoofRes.reply).spoofedCrossGroup, []);
        assert.equal(rpcCounts.memberList8888888, 0);
      }

      sentReplies.length = 0;
      await handler.handleIncoming('private', '20001', {
        post_type: 'message',
        message_type: 'private',
        user_id: 20001,
        self_id: 99999,
        message_id: 'm_222_priv',
        sender: { nickname: '私聊阿薄', card: '不应采用的私聊card' },
        message: [{ type: 'text', data: { text: '/cardprobe 20001' } }],
      }, cfg);
      const privOut = JSON.parse(sentReplies[0].text);
      assert.equal(privOut.senderName, '私聊阿薄');
      assert.equal(privOut.senderCard, '');
      assert.equal(privOut.lookedUp, '');
      assert.deepEqual(privOut.members, []);
    } finally {
      await mgr.close();
    }
  }

  assert.equal(rpcCounts.memberList9301, 1);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('Issue #223: qq_extract_and_send_video(sendToChat=false) 与 codex_generate_image(previewOnly=true) 不会误标 sendToolSucceeded', () => {
  assert.equal(isSendToolName('mcp__onebot__qq_extract_and_send_video'), true);
  assert.equal(isSuppressedSendToolArgs('{"key":"qq:group:100","sendToChat":false,"url":"https://v.douyin.com/abc/"}'), true);
  assert.equal(isSuppressedSendToolArgs({ key: 'qq:group:100', sendToChat: true }), false);
  assert.equal(isSuppressedSendToolArgs({ previewOnly: true }), true);
  assert.equal(isSuppressedSendToolResult('{"ok":true,"sentToChat":false,"filePath":"/tmp/v.mp4"}'), true);
  assert.equal(isSuppressedSendToolResult('{"ok":true,"sentToChat":true}'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-issue223-'));
  try {
    const mgr = createDeliveryCursorManager({
      stateDir: tmpDir,
      readJsonSafe: () => ({}),
      atomicWriteJson: () => {},
      isSendToolName,
    });
    const replayEvents = [
      { type: 'event', seq: 1, event: { type: 'turn/start', data: { turn: 't1' } } },
      {
        type: 'event',
        seq: 2,
        event: {
          type: 'tool/call',
          data: {
            callId: 'c1',
            name: 'mcp__onebot__qq_extract_and_send_video',
            arguments: JSON.stringify({ key: 'qq:group:100', sendToChat: false }),
          },
        },
      },
      {
        type: 'event',
        seq: 3,
        event: {
          type: 'tool/result',
          data: {
            message: {
              source: { callId: 'c1' },
              isError: false,
              content: [{ type: 'text', text: JSON.stringify({ ok: true, sentToChat: false }) }],
            },
          },
        },
      },
      {
        type: 'event',
        seq: 4,
        event: {
          type: 'assistant/message',
          data: { turn: 't1', message: { content: [{ type: 'text', text: '我看完这个视频啦，超好笑！' }] } },
        },
      },
      { type: 'event', seq: 5, event: { type: 'turn/end', data: { turn: 't1', reason: { kind: 'completed' } } } },
    ];
    const turns = mgr.completedTurnsFromRecords(replayEvents);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].sendToolSucceeded, false, 'sendToChat=false 绝不得在回放恢复中误标 sendToolSucceeded');
    assert.equal(turns[0].text, '我看完这个视频啦，超好笑！');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #223: 调用参数不全时，外链视频落盘回执附带观看提示也应保留实时和重连文字', async () => {
  // 由实际 MCP 封装生成两行回执，模拟事件流先收到工具名、尚未收到完整参数。
  let extract;
  registerExtendedMediaTools({
    server: { tool(name, _desc, _schema, fn) { if (name === 'qq_extract_and_send_video') extract = fn; } },
    cfg: {}, serializeModelData,
    agentApiLongPoll: async () => ({ ok: true, sent: false, platform: 'mock', filePath: 'fixture.mp4' }),
  });
  const key = 'qq:private:10001';
  const preview = await extract({ key, url: 'https://example.org/clip', sendToChat: false });
  const text = preview.content[0].text;
  assert.ok(text.includes('\n'));
  const video = 'mcp__onebot__qq_extract_and_send_video';
  const replay = createDeliveryCursorManager({ stateDir: '.', readJsonSafe: () => null, isSendToolName });
  for (const [name, result, delivered] of [
    [video, text, false],
    ['mcp__onebot-safe__qq_extract_and_send_video', text.replace('\n', '\r\n'), false],
    [video, '{"ok":true}', true],
    [video, '{"ok":true,"sent":true}\n提示中出现 "sent":false', true],
    [video, text.replace('"sent":false', '"sent":false,"sentToChat":true'), true],
    [video, text.replace('"sent":false', '"sent":true'), true],
    [video, '{"ok":true,"sent":false}\n{"ok":true,"sent":true}', true],
    [video, '{bad json}\n{"ok":true,"sent":false}', true],
    ['mcp__onebot__qq_reply', text, true],
  ]) {
    const calls = [
      { type: 'tool/call', data: { name, callId: 'c1', arguments: {} } },
      { type: 'tool/result', data: { message: { source: { callId: 'c1' }, content: [{ type: 'text', text: result }] } } },
    ];
    const sent = new Set();
    const mux = createMuxAndNoticeRuntime({
      getCfg: () => ({}), getApi: () => ({}), getIsAgyBackend: () => true, getCurrentMode: () => 'chat',
      getSocial: () => ({}), getSocialV2: () => ({}), recordSessionUsage() {}, biliRuntime: { activeTurns: new Map() },
      reverse: new Map([['sid', key]]), isCurrentSession: () => true, collectors: new Map(),
      sendToolSucceededSessions: sent, pendingSendToolCalls: new Map(), toolCallNames: new Map(),
      isSendToolName, sanitizeToolArgs: x => x, appendToolLog() {},
    });
    for (const event of calls) await mux.processMuxEnvelope({ payload: { type: 'session/event', sessionId: 'sid', event } });
    const [turn] = replay.completedTurnsFromRecords([
      { type: 'turn/start', data: { turn: '1' } }, ...calls,
      { type: 'turn/end', data: { turn: '1', reason: { kind: 'completed' } } },
    ]);
    assert.deepEqual({ live: sent.has('sid'), replay: turn.sendToolSucceeded },
      { live: delivered, replay: delivered }, `${name} ${result}`);
  }
});
