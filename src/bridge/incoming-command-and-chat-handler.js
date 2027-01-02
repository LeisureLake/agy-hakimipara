import { createReverseImageSearch } from './reverse-image-search.js';
import { createNovelOrders } from './novelai-orders.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { hasOnlyTextSegments, pickInbound } from './incoming-preprocess.js';
import { liveReplyInput } from './reply-ticket.js';
import { handleBuiltinCommands } from './incoming-builtin-commands.js';
import { rewriteUnifiedSlashForBuiltin } from '../command-hub.js';
import { normalizeIdiomAnalyzerConfig } from '../idiom-analyzer.js';
import { createRuntime } from './v5-incoming-services.js';
import { recordIncoming, resolveTurnState, wakeSocialTurn } from './v5-incoming-state.js';
import { reserveBuiltinCommands, handleIdiomAdmin, tryVideo, tryIdiom } from './v5-incoming-commands.js';
import { routeFactCheck } from './v5-incoming-facts.js';
const inboundKeys = {
  inboundRuntime: [
    'ROOT',
    'STATE_DIR',
    'DSH_CONTROL_TIMEOUT_MS',
    'getCfg',
    'getState',
    'getApi',
    'getBot',
    'getWechatBot',
    'getWhaleWechatAdapter',
    'getDshReady',
    'getCurrentMode',
    'getSelfUserId',
    'getSelfDisplayName',
    'wechatHealth',
    'appendActivity',
    'log',
  ],
  inboundSessions: [
    'sessionRegistry',
    'sessionTransportMap',
    'qqEntityIds',
    'wechatEntityIds',
    'modelAppliedSessions',
    'reverse',
    'collectors',
    'sendToolSucceededSessions',
    'pendingSendToolCalls',
    'v2TurnStartAt',
    'turnLeaseNoted',
    'toolCallNames',
    'sessionPromises',
    'selfRefShownSessions',
    'pendingWakeKeys',
    'wakeConfigUpdatedKeys',
    'markReadCalledKeys',
    'wakeConfigMissCount',
    'bumpSessionEpoch',
  ],
  inboundSocial: [
    'slangWindows',
    'slangExtractionCooldowns',
    'slangSubmitTimes',
    'getSocial',
    'getSocialV2',
    'feedSlangWindow',
    'isSocialEnabled',
    'appendRecentMessage',
    'socialState',
    'appendSummary',
    'triggerActiveDurationExit',
    'scheduleSocialReply',
    'isDirectAddress',
    'enterActive',
    'buildContextBlock',
    'cancelSocialTimers',
  ],
  inboundKnowledge: [
    'agyDailySchedule',
    'ncmTogether',
    'extensionManager',
    'sqliteMemory',
    'trpgStore',
    'repeatChain',
    'factCheckStore',
    'idiomHistoryStore',
    'factCheckAutoCooldown',
    'pendingFactCheckPrevCooldown',
    'pendingFactCheckByKey',
    'pendingIdiomByKey',
    'silenceJudge',
    'semanticAux',
  ],
  inboundMessages: [
    'botLoopGuard',
    'convKey',
    'matchesPlatformScopedList',
    'modeAllowed',
    'allowed',
    'ignoredSender',
    'isSessionAllowedInCurrentMode',
    'resolveGroupMemberName',
    'rememberGroupMemberCard',
    'resolveReplyInfo',
    'warmSelfGroupCard',
    'segmentsToText',
    'isQuoteTargetSelf',
    'sanitizeDisplayName',
    'sanitizeUntrustedText',
    'isGroupMutedNow',
    'hasAtAllWithoutExplicitSelf',
    'isOwnerUser',
    'ownerContext',
    'redactSensitiveText',
  ],
  inboundMedia: [
    'imagegenGuard',
    'preparePrivateImage',
    'v2ToolEnabled',
    'MAX_MEDIA_COUNT',
    'MAX_MEDIA_STORE_PER_KEY',
    'messageMediaStore',
    'seenForwardIds',
    'extractMediaFromSegments',
    'transcribeIncomingVoiceSegments',
    'fetchOneBotImage',
    'fetchOneBotAvBuffer',
    'detectAudioFormat',
    'sendExtractedVideoV2',
    'mediaHintFor',
    'warmIncomingMediaForWake',
    'socialVideoFetchFn',
    'socialVideoLookupFn',
    'publicVideoResolver',
  ],
  inboundRoles: ['readRoleState', 'writeRoleState', 'resolveSessionRole', 'sanitizeRoleName', 'currentRoleHint', 'readConfigObject', 'atomicWriteJson'],
  inboundDelivery: [
    'SILENT_MARKER',
    'DIRECTION_HINT',
    'SPACE_SPLIT_HINT',
    'queued',
    'queuedHintAt',
    'handlePendingAnswer',
    'cancelPendingEntry',
    'forgetDeliveryCursor',
    'drainPromptQueue',
    'forgetAgentToken',
    'saveState',
    'withTimeout',
    'sendToQQ',
    'lastSendSucceeded',
    'recordSentMessagesV2',
    'recordExtensionHistoryV2',
    'deliverPrompt',
    'sendQueueHintOnce',
  ],
  inboundWake: [
    'clearSocialV2Timers',
    'disarmPendingWakeLease',
    'saveSocialV2State',
    'appendSocialV2Message',
    'resolveSessionWakeOverrideV2',
    'readThroughSeqV2',
    'acknowledgeMessagesV2',
    'evaluateWakeTriggerV2',
    'isDirectedWakeReason',
    'extendPendingMessageMergeV2',
    'appendSocialV2Poke',
    'getSocialV2State',
    'scheduleWakeV2',
    'isPokeBlockedByOverride',
  ],
  bindings: ['pending', 'remoteTaskRunner', 'joinRequestManager', 'handleAdminModelCommand'],
};
// Original integrations pass flat options. Keep the compatibility conversion
// here so the production bridge and downstream handlers only exchange groups.
export function createIncomingCommandAndChatHandler(options) {
  return assembleIncomingCommandAndChatHandler({
    inboundRuntime: pickInbound(options, ...inboundKeys.inboundRuntime),
    inboundSessions: pickInbound(options, ...inboundKeys.inboundSessions),
    inboundSocial: pickInbound(options, ...inboundKeys.inboundSocial),
    inboundKnowledge: pickInbound(options, ...inboundKeys.inboundKnowledge),
    inboundMessages: pickInbound(options, ...inboundKeys.inboundMessages),
    inboundMedia: pickInbound(options, ...inboundKeys.inboundMedia),
    inboundRoles: pickInbound(options, ...inboundKeys.inboundRoles),
    inboundDelivery: pickInbound(options, ...inboundKeys.inboundDelivery),
    inboundWake: pickInbound(options, ...inboundKeys.inboundWake),
    bindings: pickInbound(options, ...inboundKeys.bindings),
  });
}
export function assembleIncomingCommandAndChatHandler(services) {
  const { inboundRuntime, inboundSocial, inboundMessages, inboundMedia, inboundDelivery } = services;
  const imageSearch = createReverseImageSearch({
    stateDir: inboundRuntime.STATE_DIR ?? '',
    extensionManager: services.inboundKnowledge?.extensionManager ?? null,
    getCfg: inboundRuntime.getCfg,
    getBot: inboundRuntime.getBot,
    getSelfUserId: inboundRuntime.getSelfUserId,
    getSocialV2: inboundSocial.getSocialV2,
    isSessionAllowedInCurrentMode: inboundMessages.isSessionAllowedInCurrentMode,
    isGroupMutedNow: inboundMessages.isGroupMutedNow,
    isOwnerUser: inboundMessages.isOwnerUser,
    ignoredSender: inboundMessages.ignoredSender,
    fetchOneBotImage: inboundMedia.fetchOneBotImage,
    extractMediaFromSegments: inboundMedia.extractMediaFromSegments,
    sendToQQ: inboundDelivery.sendToQQ,
  });
  const orders = createNovelOrders({
    stateDir: inboundRuntime.STATE_DIR,
    getCfg: inboundRuntime.getCfg,
    getSelfUserId: inboundRuntime.getSelfUserId,
    sendToQQ: inboundDelivery.sendToQQ,
    guard: inboundMedia.imagegenGuard,
    preparePrivateImage: inboundMedia.preparePrivateImage,
    enabled: (key, user) => inboundRuntime.getCurrentMode() === 'reserved2' &&
      inboundMessages.isSessionAllowedInCurrentMode(key) && !inboundMessages.ignoredSender(user, inboundRuntime.getCfg()) &&
      !inboundMessages.ownerContext?.isTargetKey?.(key) && !inboundSocial.getSocialV2()?.paused &&
      inboundMedia.v2ToolEnabled?.('sendGeneratedImage') === true,
  });
  const { receiver, dispatch: core } = createRuntime(services, orders.start);
  const dispatch = { ...core, imageSearch };
  const { ownerControl } = receiver;
  const {
    getBot,
    getSelfUserId,
    preprocessIncomingMessage,
    convKey,
    resolveSessionWakeOverrideV2,
    getCfg,
    handlePokeNoticeImpl,
    recallIncoming,
    handleAdminSlashCommand,
    routeNonV2IncomingMessage,
  } = receiver;
  async function handleIncoming(kind, id, event, cfg, { liveOneBot = false } = {}) {
    const receivedAt = Date.now();
    const ticket = { liveOneBot };
    if (liveOneBot && kind === 'private' && String(id) === String(cfg.ownerQQ) && hasOnlyTextSegments(event.message)) {
      ticket.replySource = liveReplyInput(
        getBot?.(),
        getBot,
        getSelfUserId,
        event.self_id,
        event.message_id ?? event.msg_id,
        receivedAt,
        event._peer?.peerId ?? '',
      );
    }
    try {
      const prep = await preprocessIncomingMessage(kind, id, event, cfg, ticket);
      if (!prep || prep.handled || ticket.recalled) return;
      if (ownerControl && (await ownerControl(kind, id, event, ticket))) return;
      return await dispatchIncoming(dispatch, kind, id, event, cfg, receivedAt, prep, ticket);
    } finally {
      ticket.release?.();
    }
  }
  async function handlePokeNotice(event) {
    if (event && event.sub_type === 'poke') {
      const pokeChannel = event?._channel === 'wechat' ? 'wechat' : 'qq';
      const groupId = event.group_id ?? event.groupId ?? null;
      const kind = groupId != null ? 'group' : 'private';
      const key = groupId != null ? convKey('group', String(groupId), pokeChannel) : '';
      if (kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;
    }
    const cfg = typeof getCfg === 'function' ? getCfg() : {};
    return handlePokeNoticeImpl(event, cfg);
  }
  return {
    preprocessIncomingMessage,
    imageSearch,
    recallIncoming(event) {
      recallIncoming(event);
      if (event._channel === 'wechat') return;
      const group = event.group_id ?? event.groupId;
      const key = convKey(group != null ? 'group' : 'private', String(group ?? event.user_id), 'qq');
      imageSearch.recall(key, event.message_id ?? event.msg_id);
      orders.recall(key, event.message_id ?? event.msg_id);
    },
    handleAdminSlashCommand,
    routeNonV2IncomingMessage,
    handlePokeNoticeImpl,
    handleIncoming,
    handlePokeNotice,
  };
}
async function dispatchIncoming(runtime, kind, id, event, cfg, receivedAt, prep, ticket) {
  const { warmSelfGroupCard, getSelfUserId, handlePriorityCommands, extensionManager, ownerContext, sqliteMemory, sendToQQ, appendActivity, STATE_DIR, log } =
    runtime;
  const {
    incomingChannel,
    key,
    textContent,
    plainContent,
    mediaList,
    messageRef,
    quotedForwardIds,
    quotedMetaList = [],
    quoteTargetIsSelf,
    quotedMessageId = null,
    isOwner,
    resolvedAtNames = null,
  } = prep;
  if (kind === 'group' && incomingChannel === 'qq' && typeof warmSelfGroupCard === 'function') {
    const sid = String(event?.self_id ?? getSelfUserId?.() ?? '').trim();
    if (sid && /^[1-9]\d{4,12}$/.test(sid))
      void warmSelfGroupCard(key, sid).catch((cause) =>
        fallbackChannel.publish('bridge.incoming-command-and-chat-handler:fallback:dispatchIncoming.warmSelfGroupCard', cause),
      );
  }
  if ((await handlePriorityCommands({ kind, id, event, cfg, prep })) || ticket.recalled) return;
  const lookup = runtime.imageSearch.start({ kind, id, event, prep, ticket });
  if (lookup) {
    void lookup.catch(() => log('[搜图] 查询或发送失败'));
    return;
  }
  if (
    plainContent.trimStart().startsWith('/') &&
    (await handleBuiltinCommands({
      plainContent,
      cfg,
      extensionManager,
      kind,
      key,
      isOwner,
      event,
      ownerContext,
      sqliteMemory,
      sendToQQ,
      appendActivity,
      STATE_DIR,
      log,
    }))
  )
    return;
  const idiomCfgEarly = normalizeIdiomAnalyzerConfig(cfg.socialV2?.idiomAnalyzer ?? {});
  const message = {
    kind,
    id,
    event,
    cfg,
    receivedAt,
    ticket,
    incomingChannel,
    key,
    textContent,
    plainContent,
    mediaList,
    messageRef,
    quoteTargetIsSelf,
    quotedMessageId,
    isOwner,
    resolvedAtNames,
    idiomCfgEarly,
    prep,
    quotedForwardIds,
    quotedMetaList,
  };
  if (idiomCfgEarly.enabled && (await handleIdiomAdmin(runtime.idiomAdmin, message))) return;
  return runConversation(runtime.conversation, message);
}
async function runConversation(runtime, message) {
  const { runExtensions, getCurrentMode, getSocialV2, runTabletop, routeNonV2IncomingMessage, getSelfUserId, log } = runtime;
  const {
    kind,
    id,
    event,
    cfg,
    receivedAt,
    ticket,
    incomingChannel,
    key,
    textContent,
    plainContent,
    mediaList,
    messageRef,
    quoteTargetIsSelf,
    quotedMessageId,
    isOwner,
    resolvedAtNames,
  } = message;
  const { isBuiltinIdiomSlash, isBuiltinVideoSlash } = reserveBuiltinCommands(message);
  const extensionStage = await runExtensions({
    kind,
    id,
    event,
    cfg,
    receivedAt,
    ticket,
    key,
    incomingChannel,
    resolvedAtNames,
    plainContent,
    textContent,
    isOwner,
    quoteTargetIsSelf,
    isBuiltinIdiomSlash,
    isBuiltinVideoSlash,
  });
  if (!extensionStage) return;
  const { flushDeferredExtHistory, buildIncomingMentions } = extensionStage;
  const rewrittenBuiltinSlash = rewriteUnifiedSlashForBuiltin(plainContent, cfg);
  if (plainContent.startsWith('/') && !isOwner && !isBuiltinIdiomSlash && !isBuiltinVideoSlash && !rewrittenBuiltinSlash) {
    flushDeferredExtHistory();
    log(`忽略非管理员斜杠命令 ${key}`);
    return;
  }
  if (ticket.recalled) {
    flushDeferredExtHistory();
    return;
  }
  const currentMode = getCurrentMode();
  const socialV2 = getSocialV2();
  const selfUserId = getSelfUserId();
  const tabletop = await runTabletop({
    buildIncomingMentions,
    event,
    selfUserId,
    key,
    rewrittenBuiltinSlash: rewrittenBuiltinSlash ?? '',
    plainContent,
    kind,
    cfg,
    isOwner,
    incomingChannel,
    currentMode,
    receivedAt,
    socialV2,
    textContent,
    quoteTargetIsSelf,
    mediaList,
    quotedMessageId,
    flushDeferredExtHistory,
    ticket,
  });
  if (!tabletop) return;
  if (ticket.recalled) {
    flushDeferredExtHistory();
    return;
  }
  const { explicitAtSelfForBot, effectiveBuiltinText, trpgCritEvent } = tabletop;
  if (currentMode === 'reserved2') {
    const turn = {
      ...message,
      flushDeferredExtHistory,
      socialV2,
      selfUserId,
      explicitAtSelfForBot,
      effectiveBuiltinText,
      trpgCritEvent,
    };
    return handleSocialTurn(runtime.social, turn);
  }
  await routeNonV2IncomingMessage({
    key,
    kind,
    event,
    cfg,
    textContent,
    plainContent,
    mediaList,
    messageRef,
    quoteTargetIsSelf,
    quotedMessageId,
    isOwner,
  });
}
async function handleSocialTurn(runtime, turn) {
  const recorded = await recordIncoming(runtime.record, turn);
  if (!recorded) return;
  const state = resolveTurnState(runtime.state, recorded);
  if (await tryVideo(runtime.video, state)) return;
  if (await tryIdiom(runtime.idiom, state)) return;
  const remaining = await routeFactCheck(runtime.facts, state);
  if (!remaining || tryRepeat(runtime.repeat, remaining)) return;
  await wakeSocialTurn(runtime.wake, remaining);
}
function tryRepeat(runtime, input) {
  const { isGroupMutedNow, hasAtAllWithoutExplicitSelf, repeatChain, sendToQQ, recordExtensionHistoryV2, recordSentMessagesV2, appendActivity, log } = runtime;
  const { kind, socialV2, key, isAtOnlyGroup, cfg, quoteTargetIsSelf, explicitAtSelfForRepeat, event, selfUserId, plainContent } = input;
  if (
    kind === 'group' &&
    !socialV2.paused &&
    !isGroupMutedNow(key) &&
    (!isAtOnlyGroup || cfg.socialV2?.repeatChain?.allowInAtOnly === true) &&
    !quoteTargetIsSelf &&
    !explicitAtSelfForRepeat &&
    !hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)
  ) {
    const hit = repeatChain.observe(key, event.user_id, plainContent, cfg.socialV2?.repeatChain, Date.now(), event.message);
    if (hit.shouldRepeat && hit.text) {
      void sendToQQ(key, hit.text, { ai: false, segments: hit.segments })
        .then((sendRes) => {
          const rawMsgId = sendRes?.message_id ?? sendRes?.data?.message_id ?? sendRes?.messageId ?? null;
          const repeatMsgId = rawMsgId != null && String(rawMsgId) !== '' ? String(rawMsgId) : null;
          if (typeof recordExtensionHistoryV2 === 'function') {
            recordExtensionHistoryV2(key, {
              replies: [
                {
                  reply: hit.text,
                  historySummary: `[跟风复读] ${hit.text}`,
                  ...(repeatMsgId ? { messageId: repeatMsgId } : {}),
                },
              ],
            });
          } else {
            recordSentMessagesV2(key, [hit.text]);
          }
          globalThis.__hakimiDecisionTrace?.record?.({
            key,
            category: 'wake',
            outcome: 'passed',
            stage: 'repeat_chain',
            reason: '0 Token 跟风复读已触发',
            detail: hit.text,
          });
          appendActivity(`${key} [repeat_chain] 0 Token 跟风复读：${hit.text}`);
          log(`[repeat_chain] ${key} 触发 0 Token 跟风复读: ${hit.text}`);
        })
        .catch((err) => {
          globalThis.__hakimiDecisionTrace?.record?.({
            key,
            category: 'wake',
            outcome: 'error',
            stage: 'repeat_chain',
            reason: `跟风复读发送失败：${err?.message ?? err}`,
            detail: hit.text,
          });
          appendActivity(`${key} [repeat_chain] 0 Token 跟风复读发送失败：${err?.message ?? err}`);
          log(`[repeat_chain] ${key} 跟风复读发送失败: ${err?.message ?? err}`);
        });
      return true;
    }
  }
  return false;
}
