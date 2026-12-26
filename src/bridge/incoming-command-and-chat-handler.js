import { createIncomingExtensions } from './incoming-extensions.js';
import { allowsDirectAt, evaluateSilence } from './wake-policy.js';
import { createPriorityCommands } from './priority-commands.js';
import { createMessageIntake, cancelPendingRowsByCorrection } from './message-intake.js';
import { createBotLoopGuard } from '../group-intelligence.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
import { createIncomingPreprocess, hasOnlyTextSegments } from './incoming-preprocess.js';
import { createAdminLegacyAndPokeHandlers, isBuiltinAdminSlashCommand } from './admin-legacy-and-poke.js';
import { noteSimpleQuestion } from './simple-question-budget.js';
import { liveReplyInput } from './reply-ticket.js';
import { loadMonitor } from '../load-monitor.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { observeSmartChimeIncoming } from '../group-enhancements.js';
import { truncateText, truncateTextTail } from '../md-to-plain.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { createTabletopStage } from './incoming-tabletop.js';
import {
  handleGlobalHelpCommand,
  rewriteUnifiedSlashForBuiltin,
} from '../command-hub.js';
import {
  buildFactCheckDirective,
  detectFactCheckTrigger,
  isDebunkVerdict,
} from '../fact-check.js';
import {
  buildIdiomLlmDirective,
  detectIdiomTrigger,
  formatIdiomHelpText,
  formatIdiomNotFoundReply,
  formatLocalIdiomReply,
  lookupIdiomLocal,
  normalizeIdiomAnalyzerConfig,
  parseIdiomAdminCommand,
  resolveIdiomEntry,
  stripLeadingAtMentions,
} from '../idiom-analyzer.js';
import { extractForwardIds } from '../forward.js';
import {
  extractVideoFromSocialUrl,
  parseDirectVideoExtractCommand,
} from '../social-video-extractor.js';

export function createIncomingCommandAndChatHandler({
  sessionRegistry = null,
  ROOT,
  STATE_DIR = '',
  MAX_MEDIA_COUNT,
  MAX_MEDIA_STORE_PER_KEY,
  DSH_CONTROL_TIMEOUT_MS,
  SILENT_MARKER,
  DIRECTION_HINT,
  SPACE_SPLIT_HINT,
  getCfg,
  getState,
  getApi,
  getBot,
  getWechatBot,
  getWhaleWechatAdapter = null,
  getDshReady,
  getCurrentMode,
  getSelfUserId,
  getSelfDisplayName,
  wechatHealth,
  sessionTransportMap,
  qqEntityIds,
  wechatEntityIds,
  messageMediaStore,
  seenForwardIds,
  modelAppliedSessions,
  reverse,
  collectors,
  sendToolSucceededSessions,
  pendingSendToolCalls,
  v2TurnStartAt,
  turnLeaseNoted,
  toolCallNames,
  pending,
  queued,
  queuedHintAt,
  sessionPromises,
  selfRefShownSessions,
  pendingWakeKeys,
  wakeConfigUpdatedKeys,
  markReadCalledKeys,
  wakeConfigMissCount,
  slangWindows,
  slangExtractionCooldowns,
  slangSubmitTimes,
  getSocial,
  getSocialV2,
  bumpSessionEpoch,
  agyDailySchedule,
  ncmTogether,
  extensionManager,
  sqliteMemory,
  remoteTaskRunner,
  joinRequestManager,
  trpgStore,
  repeatChain,
  factCheckStore,
  idiomHistoryStore,
  factCheckAutoCooldown,
  pendingFactCheckPrevCooldown,
  pendingFactCheckByKey,
  pendingIdiomByKey,
  silenceJudge,
  semanticAux,
  convKey,
  matchesPlatformScopedList,
  modeAllowed,
  allowed,
  ignoredSender,
  isOwnerUser = null,
  handleAdminModelCommand = null,
  isSessionAllowedInCurrentMode,
  resolveGroupMemberName,
  rememberGroupMemberCard = null,
  resolveReplyInfo,
  warmSelfGroupCard = null,
  segmentsToText,
  extractMediaFromSegments,
  isQuoteTargetSelf,
  transcribeIncomingVoiceSegments,
  fetchOneBotAvBuffer,
  detectAudioFormat,
  readRoleState,
  writeRoleState,
  resolveSessionRole,
  sanitizeRoleName,
  currentRoleHint,
  handlePendingAnswer,
  cancelPendingEntry,
  forgetDeliveryCursor,
  drainPromptQueue,
  cancelSocialTimers,
  clearSocialV2Timers,
  disarmPendingWakeLease,
  forgetAgentToken,
  saveSocialV2State,
  saveState,
  withTimeout,
  sendToQQ,
  sendExtractedVideoV2 = null,
  socialVideoFetchFn = null,
  socialVideoLookupFn = null,
  lastSendSucceeded,
  recordSentMessagesV2,
  recordExtensionHistoryV2 = null,
  appendSocialV2Message,
  resolveSessionWakeOverrideV2,
  readThroughSeqV2,
  acknowledgeMessagesV2,
  evaluateWakeTriggerV2,
  isDirectedWakeReason,
  extendPendingMessageMergeV2,
  feedSlangWindow,
  sanitizeDisplayName,
  sanitizeUntrustedText,
  mediaHintFor,
  isGroupMutedNow,
  hasAtAllWithoutExplicitSelf,
  isSocialEnabled,
  appendRecentMessage,
  socialState,
  appendSummary,
  triggerActiveDurationExit,
  scheduleSocialReply,
  isDirectAddress,
  enterActive,
  buildContextBlock,
  deliverPrompt,
  sendQueueHintOnce,
  appendSocialV2Poke,
  getSocialV2State,
  scheduleWakeV2,
  warmIncomingMediaForWake = null,
  readConfigObject = null,
  atomicWriteJson = null,
  isPokeBlockedByOverride,
  ownerContext = null,
  redactSensitiveText = null,
  appendActivity,
  log,
}) {
  // Reserve after authorization, before the first asynchronous lookup. A skipped
  // middle event must not release a successor ahead of its predecessor.
  const { reserve, recallIncoming, waitForTurn, isClear } = createMessageIntake({ convKey, extensionManager, loadMonitor });
  trpgStore?.tabletop?.setTimeoutNotifier?.(async ({ sessionKey, publicReply, reason }) => {
    if (!sessionKey || !publicReply) return;
    try {
      await sendToQQ(sessionKey, publicReply, { ai: false });
      if (getCurrentMode() === 'reserved2') {
        recordSentMessagesV2(sessionKey, [publicReply], { skipTrpgLog: true });
      }
      appendActivity(`${sessionKey} [tabletop] ${reason === 'idle_timeout' ? '15分钟无操作自动散桌' : '桌游通知'}：${publicReply.slice(0, 60)}`);
    } catch {}
  });
  const preprocessIncomingMessage = createIncomingPreprocess({
    MAX_MEDIA_COUNT,
    MAX_MEDIA_STORE_PER_KEY,
    convKey,
    sessionTransportMap,
    qqEntityIds,
    wechatEntityIds,
    messageMediaStore,
    isOwnerUser,
    matchesPlatformScopedList,
    getCurrentMode,
    modeAllowed,
    ignoredSender,
    extensionManager,
    reserve,
    waitForTurn,
    getBot,
    getWechatBot,
    isSessionAllowedInCurrentMode,
    wechatHealth,
    getSelfDisplayName,
    getSelfUserId,
    resolveGroupMemberName,
    rememberGroupMemberCard,
    getSocialV2State,
    resolveReplyInfo,
    extractMediaFromSegments,
    transcribeIncomingVoiceSegments,
    fetchOneBotAvBuffer,
    detectAudioFormat,
    segmentsToText,
    isQuoteTargetSelf,
    sanitizeDisplayName,
    ncmTogether,
    readRoleState,
    pending,
    handlePendingAnswer,
    appendActivity,
    sendToQQ,
    log,
  });

  const {
    handleAdminSlashCommand,
    routeNonV2IncomingMessage,
    handlePokeNoticeImpl,
  } = createAdminLegacyAndPokeHandlers({
    ROOT,
    DSH_CONTROL_TIMEOUT_MS,
    SILENT_MARKER,
    DIRECTION_HINT,
    SPACE_SPLIT_HINT,
    getState,
    getApi,
    getSocial,
    getSocialV2,
    getCurrentMode,
    getSelfUserId,
    getDshReady,
    bumpSessionEpoch,
    modelAppliedSessions,
    reverse,
    forgetDeliveryCursor,
    collectors,
    sendToolSucceededSessions,
    pendingSendToolCalls,
    v2TurnStartAt,
    turnLeaseNoted,
    toolCallNames,
    pending,
    cancelPendingEntry,
    queued,
    queuedHintAt,
    sessionPromises,
    drainPromptQueue,
    messageMediaStore,
    slangWindows,
    slangExtractionCooldowns,
    slangSubmitTimes,
    cancelSocialTimers,
    clearSocialV2Timers,
    disarmPendingWakeLease,
    selfRefShownSessions,
    pendingWakeKeys,
    wakeConfigUpdatedKeys,
    markReadCalledKeys,
    wakeConfigMissCount,
    forgetAgentToken,
    ownerContext,
    seenForwardIds,
    sessionRegistry,
    saveSocialV2State,
    saveState,
    withTimeout,
    sendToQQ,
    readRoleState,
    writeRoleState,
    resolveSessionRole,
    sanitizeRoleName,
    allowed,
    agyDailySchedule,
    handleAdminModelCommand,
    feedSlangWindow,
    sanitizeDisplayName,
    currentRoleHint,
    sanitizeUntrustedText,
    mediaHintFor,
    appendActivity,
    isGroupMutedNow,
    hasAtAllWithoutExplicitSelf,
    isSocialEnabled,
    appendRecentMessage,
    socialState,
    appendSummary,
    triggerActiveDurationExit,
    scheduleSocialReply,
    isDirectAddress,
    enterActive,
    buildContextBlock,
    deliverPrompt,
    sendQueueHintOnce,
    ignoredSender,
    convKey,
    modeAllowed,
    resolveGroupMemberName,
    isOwnerUser,
    appendSocialV2Poke,
    isPokeBlockedByOverride,
    getSocialV2State,
    scheduleWakeV2,
    log,
  });

  async function handleIncoming(kind, id, event, cfg, { liveOneBot = false } = {}) {
    const receivedAt = Date.now();
    const ticket = { liveOneBot };
    if (liveOneBot && kind === 'private' && String(id) === String(cfg.ownerQQ) && hasOnlyTextSegments(event.message)) {
      ticket.replySource = liveReplyInput(getBot?.(), getBot, getSelfUserId, event.self_id,
        event.message_id ?? event.msg_id, receivedAt, event._peer?.peerId);
    }
    try {
      const prep = await preprocessIncomingMessage(kind, id, event, cfg, ticket);
      if (!prep || prep.handled || ticket.recalled) return;
      return await dispatchIncoming(kind, id, event, cfg, receivedAt, prep, ticket);
    } finally {
      ticket.release?.();
    }
  }

  const runTabletop = createTabletopStage({
    trpgStore, sanitizeDisplayName, getBot, convKey, sendToQQ, recordSentMessagesV2, getSelfDisplayName,
    appendActivity, isGroupMutedNow, appendSocialV2Message, lastSendSucceeded, getSocialV2State,
    saveSocialV2State, scheduleWakeV2,
  });
  const runExtensions = createIncomingExtensions({
    getSelfUserId, getCurrentMode, getSocialV2State, sanitizeDisplayName, wechatHealth, getSelfDisplayName,
    extensionManager, redactSensitiveText, recordExtensionHistoryV2, sqliteMemory, ownerContext,
    recordSentMessagesV2, saveSocialV2State, sendToQQ, appendActivity, log,
  });
  const handlePriorityCommands = createPriorityCommands({ remoteTaskRunner, joinRequestManager, handleAdminSlashCommand });
  const botLoopGuard = (globalThis.__hakimiBotLoopGuard ??= createBotLoopGuard());

  async function dispatchIncoming(kind, id, event, cfg, receivedAt, prep, ticket) {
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
      roleState,
      resolvedAtNames = null,
    } = prep;

    if (kind === 'group' && incomingChannel === 'qq' && typeof warmSelfGroupCard === 'function') {
      const sid = String(event?.self_id ?? getSelfUserId?.() ?? '').trim();
      if (sid && /^[1-9]\d{4,12}$/.test(sid)) void warmSelfGroupCard(key, sid).catch(() => {});
    }

    if (await handlePriorityCommands({ kind, id, event, cfg, prep })) return;

    const globalHelpRes = handleGlobalHelpCommand(plainContent, { cfg, extensionManager, kind, sessionKey: key, isOwner });
    if (globalHelpRes?.handled) {
      if (globalHelpRes.reply) await sendToQQ(key, globalHelpRes.reply);
      appendActivity?.(`${key} [help] 0-Token 全局命令总览：${plainContent.slice(0, 40)}`);
      return;
    }

    if (/^\/成长(?:\s|$)/u.test(plainContent)) {
      if (!isOwner || ownerContext?.isTargetKey?.(key) || !['private', 'group'].includes(kind)) return;
      if (kind === 'group' && (!Array.isArray(event.message) || !event.message.length ||
          !event.message.every(seg => seg?.type === 'text') ||
          event.message.map(seg => seg.data?.text).join('').trim() !== plainContent.trim())) return;
      const [, action, item] = plainContent.trim().split(/\s+/);
      const disabled = cfg.socialV2?.memoryV2?.enabled === false;
      const reply = disabled && !['暂停','断开','清空'].includes(action)
        ? '请先开启长期记忆。' : sqliteMemory?.growth?.command(key, action, item);
      await sendToQQ(key, reply || '成长模块暂不可用。');
      return;
    }

    if (/^(?:\/心|\/heart)(?:\s|$)/iu.test(plainContent)) {
      if (!isOwner || ownerContext?.isTargetKey?.(key) || kind !== 'private') return;
      const args = plainContent.trim().replace(/^(?:\/心|\/heart)\s*/iu, '');
      const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir: STATE_DIR, log });
      const res = builtinHeart.handleCommand({
        sessionKey: key,
        isOwner,
        kind,
        args,
        growth: sqliteMemory?.growth || null,
      });
      if (res?.handled && res.reply) {
        await sendToQQ(key, res.reply);
      }
      return;
    }
    const idiomCfgEarly = normalizeIdiomAnalyzerConfig(cfg.socialV2?.idiomAnalyzer ?? {});
    if (idiomCfgEarly.enabled) {
      const idiomAdmin = parseIdiomAdminCommand({
        plainContent,
        rawMessage: event.message,
        selfId: event?.self_id ?? getSelfUserId(),
      });
      if (idiomAdmin) {
        if (!isOwner) {
          await sendToQQ(key, '仅主人/管理员可管理成语解析大模型白名单。');
          return;
        }
        if (idiomAdmin.action === 'list') {
          const list = idiomCfgEarly.llmWhitelist;
          await sendToQQ(key, [
            '📖 成语解析大模型白名单',
            `• 主人默认走大模型：${idiomCfgEarly.ownerAlwaysLlm ? '开启' : '关闭'}`,
            `• 白名单 QQ（${list.length}）：${list.length ? list.join('、') : '空'}`,
            '• 用法：/成语加白 @某人 或 QQ号；/成语移白 @某人 或 QQ号',
          ].join('\n'));
          return;
        }
        if (!idiomAdmin.qqIds.length) {
          await sendToQQ(key, `用法：/成语${idiomAdmin.action === 'add' ? '加白' : '移白'} @某人 或 QQ号（支持同时 @ 多人）`);
          return;
        }
        const curList = [...idiomCfgEarly.llmWhitelist];
        const curSet = new Set(curList);
        const changed = [];
        let nextList;
        if (idiomAdmin.action === 'add') {
          for (const uid of idiomAdmin.qqIds) {
            if (!curSet.has(uid)) {
              curSet.add(uid);
              curList.push(uid);
              changed.push(uid);
            }
          }
          nextList = curList;
        } else {
          const removeSet = new Set(idiomAdmin.qqIds);
          for (const uid of idiomAdmin.qqIds) {
            if (curSet.has(uid)) changed.push(uid);
          }
          nextList = curList.filter((uid) => !removeSet.has(uid));
        }
        const nextIdiomCfg = normalizeIdiomAnalyzerConfig({ ...idiomCfgEarly, llmWhitelist: nextList }, idiomCfgEarly);
        try {
          if (typeof readConfigObject === 'function' && typeof atomicWriteJson === 'function') {
            const configFile = path.join(ROOT, 'config.json');
            const diskCfg = readConfigObject(configFile);
            diskCfg.socialV2 = diskCfg.socialV2 && typeof diskCfg.socialV2 === 'object' ? diskCfg.socialV2 : {};
            diskCfg.socialV2.idiomAnalyzer = nextIdiomCfg;
            atomicWriteJson(configFile, diskCfg);
          }
          cfg.socialV2 = cfg.socialV2 && typeof cfg.socialV2 === 'object' ? cfg.socialV2 : {};
          cfg.socialV2.idiomAnalyzer = nextIdiomCfg;
          const actLabel = idiomAdmin.action === 'add' ? '加入' : '移出';
          const summary = changed.length
            ? `✅ 已${actLabel}成语解析大模型白名单（已同步控制台配置）：${changed.join('、')}\n当前共 ${nextList.length} 人。`
            : `ℹ️ 无需变更（目标 QQ ${idiomAdmin.action === 'add' ? '已在' : '不在'}白名单中）。当前共 ${nextList.length} 人。`;
          await sendToQQ(key, summary);
        } catch (err) {
          await sendToQQ(key, `保存成语白名单失败：${err?.message || err}`);
        }
        return;
      }
    }
    const strippedIdiomText = stripLeadingAtMentions(plainContent);
    const isBuiltinIdiomSlash = idiomCfgEarly.enabled
      && /^\/(?:成语|idiom)(?:\s|$|[\u4e00-\u9fff])/iu.test(strippedIdiomText)
      && !/^\/成语(?:加白|移白|白名单)(?:\s|$)/u.test(strippedIdiomText);
    const isBuiltinVideoSlash = cfg.socialV2?.tools?.sendExtractedVideo !== false
      && Boolean(parseDirectVideoExtractCommand(strippedIdiomText));
    const extensionStage = await runExtensions({
      kind, id, event, cfg, receivedAt, ticket, key, incomingChannel, resolvedAtNames,
      plainContent, textContent, isOwner, quoteTargetIsSelf, isBuiltinIdiomSlash, isBuiltinVideoSlash,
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
      buildIncomingMentions, event, selfUserId, key, rewrittenBuiltinSlash, plainContent, kind, cfg,
      isOwner, incomingChannel, currentMode, receivedAt, socialV2, textContent, quoteTargetIsSelf,
      mediaList, quotedMessageId, flushDeferredExtHistory, ticket,
    });
    if (!tabletop) return;
    if (ticket.recalled) {
      flushDeferredExtHistory();
      return;
    }
    const { explicitAtSelfForBot, effectiveBuiltinText, trpgCritEvent } = tabletop;
    if (currentMode === 'reserved2') {
      const sender = kind === 'group'
        ? (sanitizeDisplayName(event.sender?.card || event.sender?.nickname) || String(event.user_id))
        : (sanitizeDisplayName(event.sender?.nickname || event.sender?.card) || '私聊');
      const allForwardIds = [...new Set([...extractForwardIds(event.message ?? []), ...quotedForwardIds])];
      // Only actual incoming text segments qualify; quoted, forwarded, media and
      // synthetic/system messages remain usable as chat history, not habit proof.
      const habitEvidence = event.user_id != null
        && event.self_id != null && String(event.user_id) !== String(event.self_id)
        && hasOnlyTextSegments(event.message)
        && !mediaList.length && !allForwardIds.length
        && event.message.map((seg) => seg.data.text).join('').trim() === String(plainContent || '').trim();
      const incoming = appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null, allForwardIds, receivedAt, habitEvidence, quotedMessageId, explicitAtSelfForBot ? { atSelf: true } : null);
      flushDeferredExtHistory();
      // QQ 的 @ 段与正文不一定有空格。仅给实时、明确点名后的纯文字保留断句提示；
      // 展示、权限、发给模型的原文及落盘快照均不改变。
      if (incoming && ticket.liveOneBot && kind === 'group' && incomingChannel === 'qq'
        && selfUserId && String(event.self_id) === String(selfUserId)
        && !mediaList.length && !allForwardIds.length && Array.isArray(event.message)) {
        const offset = event.message[0]?.type === 'reply' ? 1 : 0;
        const at = event.message[offset];
        const body = event.message[offset + 1];
        if (event.message.length === offset + 2 && at?.type === 'at' && String(at.data?.qq) === String(selfUserId)
          && body?.type === 'text' && typeof body.data?.text === 'string' && body.data.text.length <= 200) {
          Object.defineProperty(incoming, 'mergeBody', { value: body.data.text.trim() });
        }
      }
      if (kind === 'group') {
        observeSmartChimeIncoming(getSocialV2State(key), { isOwner, now: Date.now() });
      }
      if (trpgCritEvent && !(kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only')) {
        const critSummary = `[骰娘刚播报结果] ${trpgCritEvent.publicReply}（玩家刚刚触发了大成功/大失败，你可以用自己的角色口吻简短吐槽或接茬一句）`;
        appendSocialV2Message(key, '系统', critSummary, critSummary, false, false, null, [], null, []);
        const critSt = getSocialV2State(key);
        critSt.bootstrapSent = true;
        saveSocialV2State({ key });
        scheduleWakeV2(key, 'trpg_crit');
        appendActivity(`${key} [trpg] 大成功/大失败触发 AI 人设吐槽唤醒`);
        return;
      }
      if (kind === 'group') feedSlangWindow(key, sender, plainContent, { isOwner });
      else if (kind === 'private' && isOwner && plainContent && !ownerContext?.isTargetKey?.(key)) {
        try {
          const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir: STATE_DIR, log });
          builtinHeart.observeMessage({ sessionKey: key, text: plainContent });
        } catch {}
      }
      if (isGroupMutedNow(key)) {
        globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'wake', outcome: 'blocked', stage: 'group_muted', reason: '群禁言退避中，消息仅记录不唤醒', detail: textContent.slice(0, 80), actionHint: { label: '查看群聊与权限', view: 'sessions', targetId: 'section-sessions' } });
        appendActivity(`${key} [reserved2] 群禁言退避中，消息仅记录不唤醒：${textContent.slice(0, 60)}`);
        return;
      }
      if (socialV2.paused) {
        globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'wake', outcome: 'blocked', stage: 'global_paused', reason: 'AI 已全局暂停，消息仅入库不唤醒', detail: textContent.slice(0, 80), actionHint: { label: '打开运行总览', view: 'overview' } });
        appendActivity(`${key} [reserved2] AI 已暂停，消息仅入库不唤醒：${textContent.slice(0, 80)}`);
        return;
      }
      const st = getSocialV2State(key);
      if (plainContent && event?.user_id != null && Array.isArray(st?.unread) && st.unread.length > 0) {
        const cancelledByFix = cancelPendingRowsByCorrection(st.unread, event.user_id, plainContent);
        if (cancelledByFix > 0) log(`[intake] 收到同发言人明确纠正口令，已取消 ${cancelledByFix} 条未发旧回合 (${key})`);
      }

      if (incomingChannel === 'qq' && cfg.socialV2?.fastPath?.simpleQuestionCompact === true) {
        noteSimpleQuestion(key, st.unread?.at(-1), event, receivedAt, selfUserId);
      }
      const fcCfg = cfg.socialV2?.factCheck ?? {};
      const isAtOnlyGroup = kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only';
      const isAtOnlyForFc = isAtOnlyGroup;
      const effectiveSelfIdForRepeat = String(event?.self_id ?? selfUserId ?? '').trim();
      const explicitAtSelfForRepeat = Boolean(effectiveSelfIdForRepeat)
        && Array.isArray(event?.message)
        && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfIdForRepeat);
      const replySegIds = Array.isArray(event?.message)
        ? [...new Set(event.message.filter((s) => s?.type === 'reply' && s?.data?.id != null).map((s) => String(s.data.id).trim()).filter(Boolean))]
        : [];
      const findLocalMsgByMessageIdEarly = (msgId) => {
        if (!msgId) return null;
        for (const pool of [st.recentMessages, st.unread]) {
          if (!Array.isArray(pool)) continue;
          const hit = pool.findLast((m) => m && !m.recalled && String(m.messageId ?? '') === String(msgId));
          if (hit) return hit;
        }
        return null;
      };
      if (cfg.socialV2?.tools?.sendExtractedVideo !== false) {
        const earlyQuotedVid = replySegIds.length > 0 ? findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
        const vidQuotedBlob = [quotedMetaList[0]?.text, earlyQuotedVid?.text, earlyQuotedVid?.plain, textContent].filter(Boolean).join('\n');
        const directVideoCmd = parseDirectVideoExtractCommand(stripLeadingAtMentions(plainContent), vidQuotedBlob);
        if (directVideoCmd?.matched) {
          const vidSnapSeq = readThroughSeqV2(st);
          if (!directVideoCmd.url) {
            const helpMsg = '🎬 外链视频提取用法：发送「.提取视频 <微博/小红书/抖音/B站/X链接>」，或引用一条带视频链接/卡片的消息回复「.提取视频」，即可免唤醒 0-Token 提取 MP4 视频直发群里。';
            const sentHelp = await sendToQQ(key, helpMsg, { ai: false }).catch(() => false);
            if (sentHelp && lastSendSucceeded(key)) {
              recordSentMessagesV2(key, [helpMsg]);
              acknowledgeMessagesV2(st, vidSnapSeq);
              saveSocialV2State({ key });
            }
            return;
          }
          try {
            const extracted = await extractVideoFromSocialUrl(directVideoCmd.url, {
              stateDir: STATE_DIR || path.join(ROOT, 'state'),
              ffmpegPath: process.env.FFMPEG_PATH || cfg.socialV2?.voice?.ffmpegPath || '',
              fetchFn: socialVideoFetchFn || null,
              lookupFn: socialVideoLookupFn || undefined,
            });
            const captionLine = `🎬 ${extracted.platform}视频${extracted.title ? '：' + truncateText(extracted.title, 48) : ''}`;
            const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
            if (incomingChannel === 'wechat' && whaleAdapter?.isTransportReady?.()) {
              const safeTitle = String(extracted.title || extracted.platform || 'video').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 48) || 'video';
              await whaleAdapter.enqueueFileSend(key, extracted.filePath, { fileName: `${safeTitle}.mp4` });
              whaleAdapter.enqueueAsyncTextMessage(key, captionLine);
            } else if (typeof sendExtractedVideoV2 === 'function') {
              await sendExtractedVideoV2(key, extracted.filePath, {
                ai: false,
                caption: captionLine,
                replyToMessageId: event.message_id ?? event.msg_id ?? null,
              });
            } else {
              throw new Error('当前通道未挂载视频发送器');
            }
            recordSentMessagesV2(key, [`[已提取并发送${extracted.platform}视频] ${captionLine}`]);
            acknowledgeMessagesV2(st, vidSnapSeq);
            saveSocialV2State({ key });
            appendActivity(`${key} [video_extract] ${sender} 0-Token 提取 ${extracted.platform} 视频`);
          } catch (err) {
            const errReply = `⚠️ 视频提取失败：${truncateText(String(err?.message || err), 120)}`;
            const sentErr = await sendToQQ(key, errReply, { ai: false }).catch(() => false);
            if (sentErr && lastSendSucceeded(key)) {
              recordSentMessagesV2(key, [errReply]);
              acknowledgeMessagesV2(st, vidSnapSeq);
              saveSocialV2State({ key });
            }
          }
          return;
        }
      }
      const idiomCfg = normalizeIdiomAnalyzerConfig(cfg.socialV2?.idiomAnalyzer ?? {});
      if (idiomCfg.enabled) {
        const earlyQuotedMsg = replySegIds.length > 0 ? findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
        const idiomQuotedText = String(quotedMetaList[0]?.text || earlyQuotedMsg?.plain || earlyQuotedMsg?.text || '').trim();
        const idiomTrigger = detectIdiomTrigger({
          plainContent,
          textContent,
          quotedText: idiomQuotedText,
          config: idiomCfg,
          sessionKey: key,
          isOwner,
          userId: event.user_id,
          atOnly: isAtOnlyGroup,
          explicitAtBot: explicitAtSelfForRepeat,
        });
        if (idiomTrigger.triggered) {
          if (!idiomTrigger.word && idiomTrigger.mode === 'slash') {
            const idiomSnapSeq = readThroughSeqV2(st);
            const helpText = formatIdiomHelpText(idiomCfg);
            let sentOk = false;
            try { sentOk = Boolean(await sendToQQ(key, helpText, { ai: false })); } catch { sentOk = false; }
            if (sentOk && lastSendSucceeded(key)) {
              recordSentMessagesV2(key, [helpText]);
              acknowledgeMessagesV2(st, idiomSnapSeq);
              saveSocialV2State({ key });
            }
            return;
          }
          if (idiomTrigger.word) {
            if (!idiomTrigger.useLlm) {
              const entry = await resolveIdiomEntry(idiomTrigger.word, { enableOnline: idiomCfg.enableOnlineLookup !== false });
              const idiomSnapSeq = readThroughSeqV2(st);
              const replyText = entry
                ? formatLocalIdiomReply(entry, { showDerivation: idiomCfg.showDerivation, prefix: idiomCfg.replyPrefix })
                : formatIdiomNotFoundReply(idiomTrigger.word, { prefix: idiomCfg.replyPrefix });
              let sentOk = false;
              const idiomForwardMode = idiomCfg.packAsForward ? 'force' : 'never';
              try { sentOk = Boolean(await sendToQQ(key, replyText, { ai: false, forwardMode: idiomForwardMode })); } catch { sentOk = false; }
              if (sentOk && lastSendSucceeded(key)) {
                recordSentMessagesV2(key, [replyText]);
                acknowledgeMessagesV2(st, idiomSnapSeq);
                saveSocialV2State({ key });
                idiomHistoryStore?.addRecord({
                  word: idiomTrigger.word,
                  sessionKey: key,
                  userId: event.user_id,
                  sender,
                  mode: 'local',
                  triggerMode: idiomTrigger.mode,
                  source: entry?.source || 'not_found',
                  preview: replyText.slice(0, 260),
                });
                appendActivity(`${key} [idiom_analyze] 0-Token 秒回「${idiomTrigger.word}」（${entry?.source || 'not_found'}）`);
              }
              return;
            }
            // 大模型分支仅需本地拼音/释义/出处参考，跳过 zdic 在线抓取避免白等 2.3s
            const entry = lookupIdiomLocal(idiomTrigger.word);
            const directive = buildIdiomLlmDirective({
              word: idiomTrigger.word,
              entry,
              config: idiomCfg,
              sender,
            });
            pendingIdiomByKey?.set(key, {
              word: idiomTrigger.word,
              entry,
              directive,
              mode: idiomTrigger.mode,
              sender,
              at: Date.now(),
            });
            idiomHistoryStore?.addRecord({
              word: idiomTrigger.word,
              sessionKey: key,
              userId: event.user_id,
              sender,
              mode: 'llm',
              triggerMode: idiomTrigger.mode,
              source: entry?.source || 'web_search',
              preview: `已直唤大模型润色（参考来源：${entry?.source || '待联网核实'}）`,
            });
            st.bootstrapSent = true;
            saveSocialV2State({ key });
            scheduleWakeV2(key, 'idiom_analyze');
            appendActivity(`${key} [idiom_analyze] 触发大模型成语解析「${idiomTrigger.word}」（${idiomTrigger.mode}）`);
            return;
          }
        }
      }
      const extractStableMediaKeys = (items) => (Array.isArray(items)
        ? [...new Set(items.map((m) => {
          const rawFile = String(m?.file || m?.fileId || '').trim();
          if (rawFile && !/^base64:\/\//i.test(rawFile)) {
            return path.basename(rawFile.split('?')[0]);
          }
          return '';
        }).filter((s) => s.length >= 6))]
        : []);

      let effFcTextContent = textContent;
      let effFcMediaList = Array.isArray(mediaList) ? [...mediaList] : [];
      let effFcForwardIds = [...allForwardIds];
      let resolvedQuoteMeta = quotedMetaList[0] || null;
      const findLocalMsgByMessageId = (msgId) => {
        if (!msgId) return null;
        for (const pool of [st.recentMessages, st.unread]) {
          if (!Array.isArray(pool)) continue;
          const hit = pool.findLast((m) => m && !m.recalled && String(m.messageId ?? '') === String(msgId));
          if (hit) return hit;
        }
        return null;
      };
      const localQuotedMsg = replySegIds.length > 0 ? findLocalMsgByMessageId(replySegIds[0]) : null;
      if (replySegIds.length > 0 && localQuotedMsg) {
        if (!effFcMediaList.length && Array.isArray(localQuotedMsg.media) && localQuotedMsg.media.length) {
          effFcMediaList = [...localQuotedMsg.media].slice(0, MAX_MEDIA_COUNT);
        }
        if (Array.isArray(localQuotedMsg.forwardIds) && localQuotedMsg.forwardIds.length) {
          effFcForwardIds = [...new Set([...effFcForwardIds, ...localQuotedMsg.forwardIds])];
        }
      }

      // 先探测是否命中求真；若用户引用了更早历史消息且 280ms 入站预算内超时未取到引用详情，在主动求真分支放宽至 1800ms 二次补取
      let fcTrigger = detectFactCheckTrigger({
        plainContent: effectiveBuiltinText,
        textContent: effFcTextContent,
        hasForward: effFcForwardIds.length > 0,
        hasMedia: effFcMediaList.length > 0,
        mediaKeys: extractStableMediaKeys(effFcMediaList),
        sessionKey: key,
        config: isAtOnlyForFc ? { ...fcCfg, autoSniff: false } : fcCfg,
        atOnly: isAtOnlyForFc,
        explicitAtBot: explicitAtSelfForRepeat,
        now: Date.now(),
        lastAutoAt: factCheckAutoCooldown.get(key) || 0,
      });

      if (
        fcTrigger.triggered
        && fcTrigger.mode === 'manual'
        && replySegIds.length > 0
        && !resolvedQuoteMeta
        && !localQuotedMsg
        && typeof resolveReplyInfo === 'function'
      ) {
        try {
          const lateInfo = await withTimeout(
            resolveReplyInfo(kind, id, replySegIds[0], event.self_id, incomingChannel),
            1800,
            'factCheckQuoteFallback',
          );
          if (lateInfo && typeof lateInfo === 'object') {
            resolvedQuoteMeta = {
              messageId: replySegIds[0],
              seq: null,
              sender: String(lateInfo.sender || ''),
              text: String(lateInfo.text || ''),
              userId: lateInfo.userId ?? null,
              forwardIds: Array.isArray(lateInfo.forwardIds) ? [...lateInfo.forwardIds] : [],
              media: Array.isArray(lateInfo.media) ? [...lateInfo.media] : [],
            };
            if (resolvedQuoteMeta.media.length && !effFcMediaList.length) {
              effFcMediaList = resolvedQuoteMeta.media.slice(0, MAX_MEDIA_COUNT);
            }
            if (resolvedQuoteMeta.forwardIds.length) {
              effFcForwardIds = [...new Set([...effFcForwardIds, ...resolvedQuoteMeta.forwardIds])];
            }
            if (effFcTextContent.includes('[引用消息]') && (resolvedQuoteMeta.sender || resolvedQuoteMeta.text)) {
              const qParts = [resolvedQuoteMeta.sender, resolvedQuoteMeta.text].filter(Boolean);
              effFcTextContent = effFcTextContent.replace('[引用消息]', `[引用 ${qParts.join('：')}]`);
            }
            fcTrigger = detectFactCheckTrigger({
              plainContent: effectiveBuiltinText,
              textContent: effFcTextContent,
              hasForward: effFcForwardIds.length > 0,
              hasMedia: effFcMediaList.length > 0,
              mediaKeys: extractStableMediaKeys(effFcMediaList),
              sessionKey: key,
              config: isAtOnlyForFc ? { ...fcCfg, autoSniff: false } : fcCfg,
              atOnly: isAtOnlyForFc,
              explicitAtBot: explicitAtSelfForRepeat,
              now: Date.now(),
              lastAutoAt: factCheckAutoCooldown.get(key) || 0,
            });
          }
        } catch {}
      }

      if (fcTrigger.triggered) {
        // 若引用解析或二次补取拿到了被引用图片/转发，同步写回当前入库消息与 messageMediaStore，确保快照预缓存与 qq_get_message_images 均可直接读取
        if (replySegIds.length > 0) {
          if (incoming && effFcTextContent !== incoming.text) {
            incoming.text = effFcTextContent;
          }
          if (effFcMediaList.length > 0) {
            if (incoming && (!Array.isArray(incoming.media) || incoming.media.length === 0)) {
              incoming.media = [...effFcMediaList];
              incoming.hasMedia = true;
            }
            let mediaByRef = messageMediaStore.get(key);
            if (!mediaByRef) {
              mediaByRef = new Map();
              messageMediaStore.set(key, mediaByRef);
            }
            for (const refKey of [messageRef, incoming?.seq != null ? String(incoming.seq) : '', replySegIds[0], localQuotedMsg?.seq != null ? String(localQuotedMsg.seq) : ''].filter(Boolean)) {
              if (!mediaByRef.has(refKey)) mediaByRef.set(refKey, effFcMediaList);
            }
          }
          if (effFcForwardIds.length > 0 && incoming && (!Array.isArray(incoming.forwardIds) || incoming.forwardIds.length === 0)) {
            incoming.forwardIds = [...effFcForwardIds];
            incoming.hasForward = true;
          }
        }

        const cachedFc = fcTrigger.fingerprint && factCheckStore
          ? factCheckStore.lookupCache(fcTrigger.fingerprint, fcCfg.cacheHours)
          : null;
        if (cachedFc) {
          if (fcTrigger.mode === 'auto' && !isDebunkVerdict(cachedFc.verdict)) {
            appendActivity(`${key} [fact_check] 命中历史真/未定论缓存（自动模式静默跳过）`);
          } else {
            const snapSeq = readThroughSeqV2(st);
            let sentOk = false;
            try {
              sentOk = Boolean(await sendToQQ(key, cachedFc.reply, { ai: false }));
            } catch {
              sentOk = false;
            }
            if (sentOk && lastSendSucceeded(key)) {
              recordSentMessagesV2(key, [cachedFc.reply]);
              acknowledgeMessagesV2(st, snapSeq);
              saveSocialV2State({ key });
              appendActivity(`${key} [fact_check] 命中 24h 缓存，0 Token 秒回辟谣卡`);
              log(`[fact_check] ${key} 命中 24h 缓存 (${fcTrigger.mode})，0 Token 秒回`);
            } else {
              appendActivity(`${key} [fact_check] 24h 缓存辟谣卡发送失败，保留未读水位`);
              log(`[fact_check] ${key} 24h 缓存辟谣卡发送失败，未推进已读水位`);
            }
            return;
          }
        } else {
          const hasExplicitQuote = replySegIds.length > 0;
          const selfCarriesPayload = effFcMediaList.length > 0 || effFcForwardIds.length > 0;
          let targetForwardIds = [];
          let targetHasMedia = false;
          let quotedTarget = null;
          let targetMessageRefs = [];

          if (hasExplicitQuote) {
            const qId = replySegIds[0];
            targetForwardIds = [...effFcForwardIds];
            targetHasMedia = effFcMediaList.length > 0 || Boolean(localQuotedMsg?.hasMedia);
            const imgMsgId = effFcMediaList.length > 0 && messageRef
              ? messageRef
              : String(localQuotedMsg?.messageId || qId);
            quotedTarget = {
              messageId: qId,
              seq: localQuotedMsg?.seq ?? resolvedQuoteMeta?.seq ?? null,
              imageMessageId: targetHasMedia ? imgMsgId : '',
              sender: String(resolvedQuoteMeta?.sender || localQuotedMsg?.sender || ''),
              preview: String(resolvedQuoteMeta?.text || localQuotedMsg?.plain || localQuotedMsg?.text || '')
                .replace(/\s*\[画面:[^\]]*\]/g, '')
                .trim()
                .slice(0, 120),
              hasMedia: targetHasMedia,
              forwardIds: targetForwardIds,
            };
            targetMessageRefs = [...new Set([
              messageRef,
              incoming?.seq != null ? String(incoming.seq) : '',
              qId,
              localQuotedMsg?.seq != null ? String(localQuotedMsg.seq) : '',
            ].filter(Boolean))];
          } else if (selfCarriesPayload) {
            targetForwardIds = [...effFcForwardIds];
            targetHasMedia = effFcMediaList.length > 0;
            targetMessageRefs = [...new Set([
              messageRef,
              incoming?.seq != null ? String(incoming.seq) : '',
            ].filter(Boolean))];
          } else {
            const priorUnread = (Array.isArray(st.unread) ? st.unread : [])
              .filter((m) => m && !m.isSelf && m !== incoming)
              .slice(-3);
            const latestPayloadMsg = [...priorUnread].reverse().find(
              (m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0) || (Array.isArray(m?.forwardIds) && m.forwardIds.length > 0),
            );
            if (latestPayloadMsg) {
              targetForwardIds = Array.isArray(latestPayloadMsg.forwardIds) ? [...latestPayloadMsg.forwardIds] : [];
              targetHasMedia = Boolean(latestPayloadMsg.hasMedia || (Array.isArray(latestPayloadMsg.media) && latestPayloadMsg.media.length > 0));
              targetMessageRefs = [...new Set([
                latestPayloadMsg.messageId != null ? String(latestPayloadMsg.messageId) : '',
                latestPayloadMsg.seq != null ? String(latestPayloadMsg.seq) : '',
              ].filter(Boolean))];
            }
          }

          const directive = buildFactCheckDirective({
            mode: fcTrigger.mode,
            sender,
            hasForward: targetForwardIds.length > 0,
            forwardIds: targetForwardIds,
            hasMedia: targetHasMedia,
            quotedTarget,
          });
          pendingFactCheckByKey.set(key, {
            fingerprint: fcTrigger.fingerprint,
            mode: fcTrigger.mode,
            preview: plainContent.slice(0, 80),
            directive,
            quotedTarget,
            targetMessageRefs,
            hasMedia: targetHasMedia,
            mediaFetched: false,
            mediaOffloaded: false,
            mediaReadInTurn: false,
            turnActive: false,
            deferredSave: null,
            at: Date.now(),
          });
          if (fcTrigger.mode === 'auto') {
            pendingFactCheckPrevCooldown.set(key, factCheckAutoCooldown.get(key) || 0);
            factCheckAutoCooldown.set(key, Date.now());
          }
          st.bootstrapSent = true;
          saveSocialV2State({ key });
          scheduleWakeV2(key, fcTrigger.mode === 'manual' ? 'fact_check' : 'fact_check_auto');
          appendActivity(`${key} [fact_check] 触发${fcTrigger.mode === 'manual' ? '主动求真' : '自动嗅探'}（${(fcTrigger.matchedSignals || []).join(', ')}）`);
          return;
        }
      }


      if (
        kind === 'group'
        && !socialV2.paused
        && !isGroupMutedNow(key)
        && (!isAtOnlyGroup || cfg.socialV2?.repeatChain?.allowInAtOnly === true)
        && !quoteTargetIsSelf
        && !explicitAtSelfForRepeat
        && !hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)
      ) {
        const hit = repeatChain.observe(key, event.user_id, plainContent, cfg.socialV2?.repeatChain, Date.now(), event.message);
        if (hit.shouldRepeat && hit.text) {
          void sendToQQ(key, hit.text, { ai: false, segments: hit.segments })
            .then((sendRes) => {
              const rawMsgId = sendRes?.message_id ?? sendRes?.data?.message_id ?? sendRes?.messageId ?? null;
              const repeatMsgId = rawMsgId != null && String(rawMsgId) !== '' ? String(rawMsgId) : null;
              if (typeof recordExtensionHistoryV2 === 'function') {
                recordExtensionHistoryV2(key, {
                  replies: [{
                    reply: hit.text,
                    historySummary: `[跟风复读] ${hit.text}`,
                    ...(repeatMsgId ? { messageId: repeatMsgId } : {}),
                  }],
                });
              } else {
                recordSentMessagesV2(key, [hit.text]);
              }
              globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'wake', outcome: 'passed', stage: 'repeat_chain', reason: '0 Token 跟风复读已触发', detail: hit.text });
              appendActivity(`${key} [repeat_chain] 0 Token 跟风复读：${hit.text}`);
              log(`[repeat_chain] ${key} 触发 0 Token 跟风复读: ${hit.text}`);
            })
            .catch((err) => {
              globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'wake', outcome: 'error', stage: 'repeat_chain', reason: `跟风复读发送失败：${err?.message ?? err}`, detail: hit.text });
              appendActivity(`${key} [repeat_chain] 0 Token 跟风复读发送失败：${err?.message ?? err}`);
              log(`[repeat_chain] ${key} 跟风复读发送失败: ${err?.message ?? err}`);
            });
          return;
        }
      }
      if (!st.bootstrapSent && !isAtOnlyGroup) {
        if (kind === 'group' && hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)) {
          appendActivity(`${key} [reserved2] 忽略 @全体成员 群公告首次唤醒`);
          return;
        }
        st.bootstrapSent = true;
        saveSocialV2State({ key });
        scheduleWakeV2(key, 'bootstrap');
      } else {
        const reason = evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf);
        if (reason) {
          if (mediaList.length > 0 && typeof warmIncomingMediaForWake === 'function') {
            try { warmIncomingMediaForWake(key, messageRef ?? incoming?.seq, mediaList); } catch {}
          }
          if (!st.bootstrapSent) {
            st.bootstrapSent = true;
            saveSocialV2State({ key });
          }
          const isDirect = isPrivateSessionKey(key)
            || explicitAtSelfForRepeat
            || Boolean(quoteTargetIsSelf)
            || isDirectedWakeReason(reason);
          if (!isDirect && kind === 'group') {
            const loopVerdict = botLoopGuard.evaluateIncoming(key, { userId: event?.user_id, senderName: sender });
            if (loopVerdict.blocked) {
              log(`[bot-loop-guard] ${key} 触发多机器人互聊熔断 (${loopVerdict.reason}, count=${loopVerdict.pingPongCount})`);
              return;
            }
          }
          const mentionedUserIds = Array.isArray(event?.message)
            ? event.message.filter((seg) => seg?.type === 'at' && seg?.data?.qq != null).map((seg) => String(seg.data.qq))
            : [];
          const judge = await evaluateSilence({
            cfg, silenceJudge, semanticAux, key, reason, plainContent, recentMessages: st.recentMessages, isDirect,
            senderId: event?.user_id != null ? String(event.user_id) : '',
            mentionedUserIds,
            replyToUserId: prep?.replyTargetUserId != null ? String(prep.replyTargetUserId) : '',
            selfUserId: String(event?.self_id ?? selfUserId ?? ''),
            selfNames: [getSelfDisplayName?.()].filter(Boolean),
          });
          if (judge.blocked) {
            globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'wake', outcome: 'blocked', stage: 'silence_judge', reason: `旁路判官拦截（score=${judge.score}）：${judge.reason}`, detail: plainContent.slice(0, 80), actionHint: { label: '调整发言模式与阈值', view: 'social-v2', targetId: 'section-social-v2' } });
            appendActivity(`${key} [silence_judge] 旁路拦截低价值唤醒 (score=${judge.score}, ${judge.reason})`);
            log(`[silence_judge] ${key} 0 Token 拦截唤醒 (${reason}, score=${judge.score}, ${judge.reason})`);
          } else {
            const direct = allowsDirectAt({
              cfg, reason, incoming, ticket, incomingChannel, kind, event, receivedAt,
              explicitAtSelfForRepeat, selfUserId, quoteTargetIsSelf, mediaList, allForwardIds,
            });
            if (direct) {
              scheduleWakeV2(key, reason, null, {
                msg: incoming, text: event.message[1].data.text.trim(),
                intakeClear: () => isClear(key) && getSelfUserId() === selfUserId,
              });
            } else {
              scheduleWakeV2(key, reason);
            }
          }
        } else {
          extendPendingMessageMergeV2(key, st);
        }
      }
      appendActivity(`${key} [reserved2] 消息已入未读：${textContent.slice(0, 80)}`);
      return;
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
    recallIncoming,
    handleAdminSlashCommand,
    routeNonV2IncomingMessage,
    handlePokeNoticeImpl,
    handleIncoming,
    handlePokeNotice,
  };
}
