import { channelMessage } from '../channel-message.js';
import { createExtensionVoiceDeliveryTicket } from '../routes/route-guards.js';
import { notifySessionUnreadAdvancement } from '../routes/http-abort-and-error-helpers.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { rememberIncomingRef } from './group-member-reply-resolver.js';
import { ownerReplySource } from './reply-ticket.js';
import { resolveEffectiveContextGuard } from '../agy-client.js';
import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { resolveCodexBinary } from '../codex-imagegen.js';
import { buildPrivateCrossGroupMemory } from '../bm25-search.js';
import { buildOwnerRecentCrossChannelDialog } from '../desktop-pet.js';
import { buildTurnTtsPromptAndAutoVoicePlan, evaluateGroupRhythmGuardrails, evaluateGroupSmartChime, isInNightQuietHours } from '../group-enhancements.js';
import { sanitizeDisplayName } from '../memory-sqlite.js';
import { truncateText, truncateTextTail } from '../md-to-plain.js';
import { buildOwnerAlarmPrompt, buildOwnerProactivePrompt, buildOwnerProactiveToolGuide, classifyOwnerProactiveEvent, containsGoodnightKeyword, deriveOwnerSleepWindow, normalizeOwnerEventAlarm, resolveOwnerProactiveSlot } from '../owner-proactive.js';
import { lookupFriendProactiveConfig } from '../friend-proactive.js';
import { resolveCircadianPhase } from '../companion-state.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { buildSuspectedMemeTurnHint, hasConfirmedLocalSlangMatch } from '../meme-suspect.js';
import { buildLocalVideoTurnPromptLine, hasExplicitBiliDigestIntent, hasExplicitBiliWatchIntent, resolveTurnComposerOwnerContext, resolveTurnReadOnlyPolicy, sniffWakePromptIntents, syncWakeImageTaskLease } from '../v2-hybrid-speedup.js';
import { canBackfillVision, pickBackfillableImages } from '../async-vision-backfill.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import { buildThinShellProtocolBlock, filterExtensionExtraPromptOnDemand, hasQueryRelevanceOverlap, isOnDemandPromptProfile, isThinShellPromptProfile, resolvePromptProfileFromConfig } from '../prompt-profile.js';
import { DEFAULT_MESSAGE_MERGE_WAIT_MS, DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS, DEFAULT_PUNCT_FAST_WAIT_MS, DIRECT_CALLOUT_WAKE_REASON_RE, hasTerminalSentencePunctuation, canShortenQuestionWindow, computeMessageMergeDelay, createUserCadenceLearner, normalizeMessageMergeConfig, resolveExistingWakeUpdate, resolvePrivateFastMergeWaitMs, resolveSmartDirectMergeWaitMs, shouldApplyMessageMerge } from '../message-merge.js';
import { describeAge, sanitizeUntrustedText } from '../qq-model-view.js';
import { buildProviderMemoryBlock, buildProviderPersonaBlock } from '../owner-context.js';
import { buildFactCheckDirective } from '../fact-check.js';
import { formatOwnerLabel } from './config-and-token-guard.js';
import { detectModelRefusalOutput, computeTurnReadOnlyLeaseMs } from '../v2-hybrid-speedup.js';
import { mergeBuiltinHeartExtraPrompts } from '../memory/hakimi-heart-core.js';
import { findBiliMemberBindingByGroupUser } from '../bili-client.js';
import { buildStickerContext, buildStickerStrategyHint, evaluateStickerTurnGate } from '../sticker-lib.js';
import { evaluateKaomojiTurnGate, buildKaomojiPromptLine } from '../kaomoji-lib.js';
import { buildQqFacePromptHint, isQqFaceEnabled, normalizeQqFaceConfig } from '../qq-faces.js';
import { buildRefImagePromptHint } from '../ref-image-lib.js';
import { createLorebookManager } from '../lorebook.js';
import { buildTailPersonaAnchor, evaluateTurnMicroTactic } from '../turn-micro-tactics.js';
import { boundedTimerDelay, convKey, sanitizeMediaSummary } from './bootstrap-fs-and-lock.js';
import { WAKE_PRIORITY, wakePriorityV2, isDirectedWakeReason, isTimerWakeReason, capturePokeTrigger, executeControlledPokeBackV2, buildWakeCrossSessionMemoryBlock, buildOwnerProactiveOrAlarmPromptV2, trimOverBudgetWakePromptV2, createWakeSchedulerRuntime, createWakeTriggerAndDigestHelpers } from './wake-scheduler-runtime.js';

export function createWakePromptAndScheduler(deps) {
  const {
    STATE_DIR = '', TURN_BUSY_LEASE_MS, MAX_SEEN_MESSAGE_IDS, cfg, socialV2, sqliteMemory, runtimeDb, sharedMemory,
    refImageStore, companionState, agyDailySchedule, groupStyleManager, ncmTogether, semanticAux, stickerVectorIndex = null, extensionManager,
    ownerProactiveScheduler, seenMessageIds, selfRefShownSessions, activeTurnReadOnlyLeases, hostLookupUsedKeys,
    activeWaits = null, ACTIVE_WAIT_LEASE_MS = 900_000, pendingFactCheckByKey, pendingIdiomByKey, pendingNcmEventByKey,
    pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, messageMediaStore, promptQueues,
    v2TurnStartAt, collectors, turnLeaseNoted, botPermissions = null, autoVoiceRng = Math.random, getState,
    getCurrentMode, getSelfUserId, getStickerEntries, getBotForKey = null, captureSendGuard = null, canonicalV2Key, allowed, isOwnerQqSessionKey,
    isOwnerChatSessionKey = null, isOwnerPrivateSessionKey = null, isOwnerUser = null, resolveLinkedPeer = null,
    getOwnerInteropContext = null, getSocialV2State, saveSocialV2State, rememberSeenForwardIds, onOwnerPrivateIncomingV2,
    onOwnerCrossChannelBubble = null, appendSocialV2PokeImpl, isGroupMutedNow, hasAtAllWithoutExplicitSelf,
    resolveSessionWakeOverrideV2, getSelfNickCandidates, isDirectedAtAi, confirmedSlangListV2, isCliProcessIdentityBound,
    resolveSessionRole, roleForWake, selfIdentityTextV2, extractContextQueryV2, formatMemoryV2, resolveSessionPromptHintsV2,
    formatParticipationV2, getVisibleStickerEntries, v2ToolEnabled, replyTimingV2, formatInitialPromptV2, buildTimeSenseLine,
    ensureOwnerProactiveState, wakeReasonSeq, findV2MessageBySeq, rollbackFactCheckAutoCooldown, clearPendingFactCheckCooldown,
    isSessionAllowedInCurrentMode, armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases, deliverPrompt,
    ensureWakeableV2, resolveSelfAvatarPath = null, isIdleAgyGroup = null, prewarmSessionForWake = null,
    prewarmWakeTransport, prewarmWakeInputs = null, scheduleOwnerProactiveV2, clearOwnerAlarmTimers, observeIncomingSlangReactionV2 = null,
    lorebookManager: providedLorebookManager = null, ownerContext = null, log,
  } = deps;

  const lorebookManager = providedLorebookManager || (STATE_DIR ? createLorebookManager({ stateDir: STATE_DIR }) : null);
  const checkOwnerChat = typeof isOwnerChatSessionKey === 'function'
    ? isOwnerChatSessionKey
    : isOwnerQqSessionKey;

  function appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = [], receivedAt = 0, habitEvidence = false, quotedMessageId = null, extraMeta = null) {
    sender = sanitizeDisplayName(sender) || String(userId ?? '未知');
    const st = getSocialV2State(key);
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
    const msgId = messageId != null && String(messageId) !== '' ? String(messageId) : null;
    const quotedMsgId = quotedMessageId != null && String(quotedMessageId).trim() !== '' ? String(quotedMessageId).trim() : null;
    const dedupId = msgId ? `${key}:${msgId}` : null;
    if (dedupId && seenMessageIds.has(dedupId)) return;
    if (dedupId) {
      seenMessageIds.add(dedupId);
      if (seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
        for (const old of seenMessageIds) {
          seenMessageIds.delete(old);
          if (seenMessageIds.size <= MAX_SEEN_MESSAGE_IDS) break;
        }
      }
    }
    const safeMedia = Array.isArray(media) ? media.map((m) => {
      const rawKind = String(m?.kind || 'image');
      const kind = ['face', 'sticker', 'video', 'audio'].includes(rawKind) ? rawKind : 'image';
      const item = { kind };
      if (m?.file) item.file = String(m.file);
      if (m?.url) item.url = String(m.url);
      if (m?.faceId) item.faceId = String(m.faceId);
      if (m?.fileId) item.fileId = String(m.fileId);
      if (m?.emojiId) item.emojiId = String(m.emojiId);
      if (m?.summary) item.summary = sanitizeMediaSummary(m.summary);
      if (m?.subType) item.subType = String(m.subType);
      return item;
    }).filter((m) => (m.kind === 'face' ? !!m.faceId : !!(m.file || m.url || m.emojiId || m.fileId))) : [];
    const safeForwardIds = rememberSeenForwardIds(key, forwardIds);
    const effectiveIsOwner = Boolean(isOwner)
      || Boolean(userId != null && typeof isOwnerUser === 'function' && isOwnerUser(userId, String(key || '').startsWith('wechat:') ? 'wechat' : 'qq'));
    const extraKind = typeof extraMeta?.kind === 'string' && extraMeta.kind.trim() ? extraMeta.kind.trim() : '';
    const rawDisplayStr = String(textContent ?? '');
    const rawPlainStr = String(plainContent ?? textContent ?? '');
    const longestRaw = rawPlainStr.length >= rawDisplayStr.length ? rawPlainStr : rawDisplayStr;
    const rawFullLen = Math.max(rawPlainStr.length, rawDisplayStr.length);
    const articleMd = typeof extraMeta?.articleMarkdown === 'string' ? extraMeta.articleMarkdown.trim() : '';
    const msg = {
      seq: (st.lastUnreadSeq || 0) + 1,
      messageId: msgId,
      ...(quotedMsgId ? { quotedMessageId: quotedMsgId } : {}),
      ...(extraKind ? { kind: extraKind } : {}),
      ...(extraMeta?.skipMemeSuspect === true ? { skipMemeSuspect: true } : {}),
      ...(extraMeta?.atSelf === true ? { atSelf: true } : {}),
      ...(rawFullLen > 200 ? { fullText: longestRaw.slice(0, 8000), fullChars: rawFullLen } : {}),
      ...(articleMd ? { articleMarkdown: articleMd.slice(0, 8000) } : {}),
      sender,
      userId: userId != null ? String(userId) : null,
      text: truncateText(rawDisplayStr, 200),
      plain: truncateText(rawPlainStr, 200),
      tail: truncateTextTail(rawPlainStr, 200),
      quoteTargetIsSelf: !!quoteTargetIsSelf,
      isOwner: effectiveIsOwner,
      ownerLabel: formatOwnerLabel(cfg, { key, userId, isOwner: effectiveIsOwner }),
      isSelf: false,
      media: safeMedia,
      hasMedia: safeMedia.length > 0,
      forwardIds: safeForwardIds,
      hasForward: safeForwardIds.length > 0,
      time: Date.now(),
    };
    if (receivedAt > 0) {
      Object.defineProperty(msg, 'receivedAt', { value: receivedAt });
      rememberIncomingRef(key, msg);
    }
    st.lastUnreadSeq = msg.seq;
    notifySessionUnreadAdvancement(st);
    st.lastIncomingAt = Date.now();
    if (checkOwnerChat(key)) {
      onOwnerPrivateIncomingV2(key, st, plainContent || textContent);
    } else {
      if (isPrivateSessionKey(key) && Number(st.friendProactiveUnanswered) > 0) {
        st.friendProactiveUnanswered = 0;
      }
      // 被动收到非主人/群聊消息（含全程潜水旁观）绝不消耗社交精力，仅在实际开口回复时结算
      try { companionState?.recordChatInteraction?.({ scope: key, userText: plainContent || textContent, consumeEnergy: false, nowMs: msg.time }); } catch {}
    }
    if (typeof observeIncomingSlangReactionV2 === 'function') {
      try { observeIncomingSlangReactionV2(key, st, plainContent || textContent); } catch {}
    }
    if (typeof onOwnerCrossChannelBubble === 'function') {
      try { onOwnerCrossChannelBubble(key, 'in', plainContent || textContent); } catch {}
    }
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : (typeof currentMode !== 'undefined' ? currentMode : 'chat');
    if (st.notInGroup) {
      st.notInGroup = false;
      st.bootstrapSent = false;
      st.mutedUntil = 0;
      st.postMuteWaitExplicitAt = false;
      if (curMode === 'reserved2') scheduleProactiveCheckV2(key);
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit) st.unread.splice(0, st.unread.length - unreadLimit);
    const lowerPlain = String(plainContent ?? textContent ?? '');
    for (const t of st.activeTopics || []) {
      if (!t || typeof t !== 'object') continue;
      const topicHit = String(t.text || '').length > 0 && lowerPlain.includes(String(t.text || '').slice(0, 10));
      const participantHit = Array.isArray(t.participants) && t.participants.some((p) => p && lowerPlain.includes(String(p)));
      if (topicHit || participantHit) t.lastMentionAt = Date.now();
    }
    const bfImages = (canBackfillVision(cfg) && isGroupSessionKey(key))
      ? pickBackfillableImages(safeMedia)
      : [];
    if (bfImages.length > 0 && runtimeDb) {
      try {
        const enqueued = runtimeDb.enqueueTask({
          lane: 'slow',
          taskType: 'vision_backfill',
          scope: key,
          dedupeKey: `vision:${key}:${msg.messageId || msg.seq}`,
          payload: {
            key,
            messageId: msg.messageId,
            seq: msg.seq,
            sender,
            userId: msg.userId,
            contextText: msg.plain,
            items: bfImages,
          },
          priority: 40,
        });
        msg.visionStatus = enqueued?.ok ? 'queued' : 'failed';
      } catch {
        msg.visionStatus = 'failed';
      }
    }
    saveSocialV2State({ key });
    if (cfg.socialV2?.memoryV2?.enabled !== false && !ownerContext?.isTargetKey?.(key)) {
      const evNick = (sender && sender !== '私聊') ? sender : '';
      sqliteMemory.recordEvent({
        scope: key,
        groupId: isGroupSessionKey(key) ? (parsePlatformKey(key)?.id || '') : '',
        userId: userId != null ? String(userId) : '',
        nickname: evNick,
        text: plainContent || textContent,
        isSelf: false,
        isDirectToBot: Boolean(quoteTargetIsSelf),
        habitEvidence,
        ts: msg.time,
      });
    }
    return msg;
  }

  function appendSocialV2Poke(key, opts) {
    return appendSocialV2PokeImpl(key, opts);
  }

  let schedulerRuntime = null;
  const compressPrivateSessionSummaryV2 = (...a) => schedulerRuntime.compressPrivateSessionSummaryV2(...a);
  const consumeSpeculativeWakeBundleV2 = (...a) => schedulerRuntime.consumeSpeculativeWakeBundleV2(...a);
  const getOwnerProactiveSchedule = (...a) => schedulerRuntime.getOwnerProactiveSchedule(...a);
  const proactiveTargetEnabled = (...a) => schedulerRuntime.proactiveTargetEnabled(...a);
  const isConversationBusyV2 = (...a) => schedulerRuntime.isConversationBusyV2(...a);
  const queueBusyWakeV2 = (...a) => schedulerRuntime.queueBusyWakeV2(...a);
  const cancelReplyCheckV2 = (...a) => schedulerRuntime.cancelReplyCheckV2(...a);
  const setupSleepTimerV2 = (...a) => schedulerRuntime.setupSleepTimerV2(...a);

  const {
    evaluateWakeTriggerV2, hashDietTextSig,
    buildWakeReminderPromptV2, wakeRateLimitV2,
  } = createWakeTriggerAndDigestHelpers({
    STATE_DIR, cfg, ownerContext, isGroupMutedNow,
    getSelfUserId: () => (typeof getSelfUserId === 'function' ? getSelfUserId() : (typeof selfUserId !== 'undefined' ? selfUserId : '')),
    hasAtAllWithoutExplicitSelf, saveSocialV2State, resolveSessionWakeOverrideV2,
    getSelfNickCandidates, isOwnerUser, isDirectedAtAi, confirmedSlangListV2,
    buildV2TargetTokenHeader, resolveSessionRole, selfIdentityTextV2, getSocialV2State,
    isOwnerPrivateSessionKey, checkOwnerChat, parsePlatformKey, isPrivateSessionKey, log,
  });

  function buildV2TargetTokenHeader(key, agentToken) {
    const opts = arguments.length > 2 && arguments[2] && typeof arguments[2] === 'object' ? arguments[2] : {};
    if (isCliProcessIdentityBound()) {
      return `【目标会话】${key}\n（会话身份令牌已由 CLI 进程环境变量安全绑定；调用工具时 key 请填 "${key}"，无需在文本中输出 token）\n\n`;
    }
    if (opts.readOnlyFastTurn) {
      return `【目标会话】${key}（本轮为免写工具极速直出回合，请直接用 <cat-reply> / <cat-silent/> / <lookup/> 单轮响应，切勿调用发送写工具；仅在调用只读辅助工具时传 key="${key}"、token="${agentToken}"）\n\n`;
    }
    return `【目标会话】${key}\n【会话令牌】${agentToken}（调用二代状态/发送工具如 qq_send_message、qq_reply、qq_get_prompt、qq_get_recent_messages、qq_mark_read 等时，参数 key 请填 "${key}"，token 填此令牌；qq_status 为无参工具，不要传 token 或 key）\n\n`;
  }

  function buildCarryoverDigestV2(st, maxMessages = 14, snapshotRecent = []) {
    const sections = [];
    const compressed = String(st?.carryoverSummary || '').trim();
    if (compressed) {
      sections.push(`【上一段长会话自动压缩摘要（供无损衔接长对话）】\n${truncateText(compressed, 700)}`);
    }
    const count = Math.min(40, Math.max(0, Number(maxMessages) || 0));
    if (count > 0 && st && Array.isArray(st.recentMessages) && st.recentMessages.length) {
      const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
      const readHistory = st.recentMessages.filter((m) => m && !unreadSeqs.has(m.seq));
      const slice = readHistory.slice(-count);
      const included = new Map((snapshotRecent || []).filter((m) => Number.isSafeInteger(m?.seq)).map((m) => [m.seq, m]));
      const lines = [], selfToneSamples = [];
      for (const m of slice) {
        const rawBody = String(m.plain || m.text || '');
        if (m.isSelf && typeof detectModelRefusalOutput === 'function' && detectModelRefusalOutput(rawBody)) continue;
        const ownerTag = (typeof cfg !== 'undefined' ? String(cfg?.ownerTitle || '').trim() : '') || '管理员';
        const who = m.isSelf ? '【你】' : `${m.isOwner ? `[${ownerTag}]` : ''}${sanitizeUntrustedText(m.sender || '群友')}`;
        const body = truncateText(sanitizeUntrustedText(rawBody), 140);
        if (m.isSelf && body) selfToneSamples.push(truncateText(body, 90));
        const shown = included.get(m.seq);
        if (shown && String(shown.messageId ?? '') === String(m.messageId ?? '')
          && Boolean(shown.isSelf) === Boolean(m.isSelf) && Boolean(shown.isOwner) === Boolean(m.isOwner)
          && shown.sender === sanitizeUntrustedText(m.sender || '群友')
          && (shown.plain || shown.text || '') === sanitizeUntrustedText(String(m.plain || m.text || ''))) continue;
        if (body) lines.push(`- ${who}：${body}`);
      }
      if (lines.length) sections.push(`【前情对话接力（上一段超长上下文已自动归档瘦身，以下是最近 ${lines.length} 条已读对话供承接语境）】\n${truncateText(lines.join('\n'), 2200)}`);
      if (selfToneSamples.length) sections.push(`【语气与熟络度延续锚点（勿因后台瘦身而突然变谨慎、变礼貌或重新寒暄）】以下是你刚才亲口发过的原话，请直接延续完全一致的熟络口吻与接梗尺度：\n${selfToneSamples.slice(-5).map((t) => `- 「${t}」`).join('\n')}`);
    }
    return sections.length ? `${sections.join('\n\n')}\n\n` : '';
  }

  function buildWakePromptV2(key, reason, {
    rotatedReason = '',
    auditSections = null,
    precomputedFacts = null,
    dietActive = false,
    compactHistory = false,
    dietCursor = null,
    dietMeta = null,
    maxPromptChars = Infinity,
    directSeq = null,
    snapshotRecent = [],
    episodeLine = '',
    providerScopeContext = null,
  } = {}) {
    const st = getSocialV2State(key);
    const effectiveMaskCtx = providerScopeContext || (ownerContext?.isTargetKey?.(key) ? ownerContext.getLatestContext(key) : null);
    const providerActive = Boolean(effectiveMaskCtx && effectiveMaskCtx.scopeId);
    if (providerActive) episodeLine = '';
    const scopedSt = providerActive
      ? {
          ...st,
          recentMessages: ownerContext.filterMessagesForScope(key, st.recentMessages, effectiveMaskCtx.scopeId),
        }
      : st;
    const activeRole = providerActive ? '' : resolveSessionRole(key);
    const isFreshRotation = Boolean(rotatedReason);
    const useDiet = Boolean(dietActive && !isFreshRotation && reason !== 'bootstrap');
    if (isFreshRotation || reason === 'bootstrap') {
      selfRefShownSessions.delete(key);
      if (st && st.loreStickyState) st.loreStickyState = {};
    }
    let roleLine = '';
    let rolePick = null;
    if (providerActive) {
      roleLine = `${buildProviderPersonaBlock(effectiveMaskCtx)}\n\n`;
      log(`[owner-context] 唤醒提示词：注入假面「${effectiveMaskCtx.name}」(${effectiveMaskCtx.scopeId})（${key}）`);
    } else {
      rolePick = roleForWake(key, { forceFull: isFreshRotation });
      if (activeRole) {
        log(`[role] 唤醒提示词：${rolePick.full ? `全量角色卡（${rolePick.text.length} 字符）` : '一行提醒'}「${activeRole}」（${key}）`);
      }
      roleLine = activeRole
        ? (rolePick.full
          ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || '（角色卡为空，按仿真提示词行动）'}\n【角色卡结束】\n\n`
          : `${rolePick.text}\n\n`)
        : '';
    }
    const identityLine = selfIdentityTextV2(key);
    const tokenLine = isCliProcessIdentityBound()
      ? `【目标会话】${key}（会话身份令牌已由 CLI 进程环境变量安全绑定；调用二代工具时参数 key 请填 "${key}"）\n\n`
      : `【目标会话】${key}\n【会话令牌】${st.agentToken}（调用二代状态/发送工具时请在参数中带上 key="${key}" 与此令牌）\n\n`;
    const promptProfile = resolvePromptProfileFromConfig(cfg);
    const onDemandActive = isOnDemandPromptProfile(promptProfile);
    const thinShellActive = isThinShellPromptProfile(promptProfile);
    const contextQuery = extractContextQueryV2(scopedSt);
    // 只为可省略的旧条目准备短版，原文仍用于既有指纹去重，完整快照不参与此预算。
    const shortHistory = compactHistory && useDiet && directSeq > 0 ? {} : null;
    // 首轮和续轮统一使用事件发生时间，避免仅因“几分钟前”变化而重发整段记忆。
    const stableTime = Boolean(dietMeta && cfg.socialV2?.fastPath?.promptDiet !== false);
    const rawMemoryText = providerActive ? '' : formatMemoryV2(st, contextQuery, shortHistory, stableTime);
    const memoryText = (onDemandActive && reason !== 'bootstrap' && rawMemoryText && !hasQueryRelevanceOverlap(rawMemoryText, contextQuery))
      ? ''
      : rawMemoryText;
    // Only ordinary, complete text wakes can reuse the previous topic block.
    // Include the rendered timestamps, pending questions and member traits.
    const legacySig = memoryText && dietMeta
      ? createHash('sha256').update(memoryText).digest('hex') : '';
    // 短版指纹不能充当全文已送达。已发过全文时沿用原去重，连续短问仍按原周期刷新。
    const shownMemory = shortHistory?.text ?? memoryText;
    const shownSig = shortHistory?.text != null
      ? 'short:' + createHash('sha256').update(shownMemory).digest('hex') : legacySig;
    const legacySkipped = Boolean(useDiet && Number.isSafeInteger(directSeq) && directSeq > 0
      && legacySig && (legacySig === dietCursor?.lastLegacySig || shownSig === dietCursor?.lastLegacySig)
      && (dietCursor.legacySkips || 0) < 3);
    if (dietMeta) Object.assign(dietMeta, { legacySig: legacySkipped ? dietCursor.lastLegacySig : shownSig, legacySkipped });
    const memoryLine = shownMemory && !legacySkipped ? `${shownMemory}\n\n` : '';
    const isOwnerMemorySession = typeof isOwnerPrivateSessionKey === 'function'
      ? Boolean(isOwnerPrivateSessionKey(key))
      : Boolean(isOwnerQqSessionKey(key));
    const rawOwnerInterop = (isOwnerMemorySession && typeof getOwnerInteropContext === 'function')
      ? getOwnerInteropContext()
      : null;
    const activeOwnerInterop = (rawOwnerInterop && rawOwnerInterop.syncEnabled !== false) ? rawOwnerInterop : null;
    const rawCrossGroupLine = providerActive ? '' : buildWakeCrossSessionMemoryBlock({
      key,
      cfg,
      socialV2,
      allowed,
      canonicalV2Key,
      isOwnerQqSessionKey,
      isOwnerPrivateSessionKey,
      resolveLinkedPeer,
      isOwnerMemorySession,
      activeOwnerInterop,
      resolveSessionRole,
      ownerContext,
      contextQuery,
      shortHistory,
      stableTime,
    });
    const isProactiveOwnerWake = isOwnerMemorySession && /^(?:proactiveCheck|ownerMorningAlarm|ownerEventAlarm|ownerStartupCheck)/i.test(String(reason || ''));
    const crossGroupLine = (onDemandActive && reason !== 'bootstrap' && !isProactiveOwnerWake && rawCrossGroupLine && !hasQueryRelevanceOverlap(rawCrossGroupLine, contextQuery))
      ? ''
      : rawCrossGroupLine;
    const sharedMemLine = providerActive ? '' : sharedMemory.buildPromptInjection({
      isOwnerSession: isOwnerMemorySession,
      isGroupSession: isGroupSessionKey(key),
      contextQuery,
      onlyRelevant: onDemandActive && reason !== 'bootstrap',
    });
    if (isFreshRotation || reason === 'bootstrap') {
      sqliteMemory.clearRecentInjections?.(key);
    }
    const lastIncomingMsg = [...(Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const recentHumanLines = (Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])
      .filter((m) => m && !m.isSelf)
      .slice(-4)
      .map((m) => String(m.plain || m.text || ''));
    const specBundle = (!providerActive && !onDemandActive && !isFreshRotation && reason !== 'bootstrap')
      ? consumeSpeculativeWakeBundleV2(key, st, contextQuery, activeRole, Boolean(useDiet), Boolean(precomputedFacts), activeOwnerInterop)
      : null;
    if (specBundle && dietMeta && typeof dietMeta === 'object') {
      dietMeta.speculativePrebuildHit = true;
      if (specBundle.confirmMemory) dietMeta.confirmMemory = specBundle.confirmMemory;
    }
    const sqliteMemText = providerActive ? '' : (cfg.socialV2?.memoryV2?.enabled !== false)
      ? (specBundle && typeof specBundle.sqliteMemText === 'string'
        ? specBundle.sqliteMemText
        : sqliteMemory.buildPromptInjection({
          scope: key,
          query: contextQuery,
          speakerId: lastIncomingMsg ? String(lastIncomingMsg.userId ?? lastIncomingMsg.senderId ?? '') : '',
          ownerInterop: activeOwnerInterop,
          maxChars: Number(cfg.socialV2?.memoryV2?.injectMaxChars) || 420,
          linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [],
          recordTrace: true,
          precomputedFacts,
          delivery: dietMeta,
          recentContext: recentHumanLines,
          promptProfile,
          suppressRecentRepeats: Boolean((useDiet || onDemandActive) && cfg.socialV2?.memoryV2?.suppressRecentRepeats !== false),
        }))
      : '';
    const sqliteMemLine = sqliteMemText ? `${sqliteMemText}\n\n` : '';
    const providerMemText = providerActive ? buildProviderMemoryBlock(effectiveMaskCtx) : '';
    const providerMemLine = providerMemText ? `${providerMemText}\n\n` : '';
    const sqliteMemSig = hashDietTextSig(sqliteMemLine);
    const sharedMemSig = hashDietTextSig(sharedMemLine);
    const sqliteSkipped = Boolean(
      useDiet
      && sqliteMemSig
      && dietCursor
      && dietCursor.lastSqliteMemSig === sqliteMemSig
      && (Number(dietCursor.sqliteSkipStreak) || 0) < 3,
    );
    const sharedSkipped = Boolean(
      useDiet
      && sharedMemSig
      && dietCursor
      && dietCursor.lastSharedMemSig === sharedMemSig
      && (Number(dietCursor.sharedSkipStreak) || 0) < 3,
    );
    if (dietMeta && typeof dietMeta === 'object') {
      dietMeta.sqliteMemSig = sqliteMemSig;
      dietMeta.sharedMemSig = sharedMemSig;
      dietMeta.sqliteSkipped = sqliteSkipped;
      dietMeta.sharedSkipped = sharedSkipped;
    }
    const interactionHint = !providerActive && cfg.socialV2?.memoryV2?.enabled !== false
      && lastIncomingMsg && scopedSt.unread?.some(m => m.seq === lastIncomingMsg.seq && !m.isSelf)
      && !['proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm', 'timeout', 'replyCheck'].includes(reason)
      ? (sqliteMemory.privateInteractionHint?.(key, lastIncomingMsg)
        || ((checkOwnerChat(key) || isGroupSessionKey(key)) && sqliteMemory.growth?.hint(key, lastIncomingMsg.plain, Date.now(), lastIncomingMsg.time))) : '';
    const effSqliteMemLine = (sqliteSkipped ? '' : sqliteMemLine)
      + (interactionHint ? `【本次相处提示】${interactionHint}\n\n` : '');
    const effSharedMemLine = sharedSkipped ? '' : sharedMemLine;
    const loreText = !providerActive && lorebookManager
      ? (specBundle && typeof specBundle.loreText === 'string'
        ? specBundle.loreText
        : lorebookManager.buildPromptInjection({
            roleName: activeRole,
            sessionState: st,
            query: contextQuery,
            recentTexts: recentHumanLines,
            charName: activeRole || '我',
            userLabel: checkOwnerChat(key) ? '主人' : (lastIncomingMsg?.sender || '对方'),
            maxChars: 460,
          }))
      : '';
    const rawLoreLine = loreText ? `${loreText}\n\n` : '';
    const affectionGuideLine = (
      !providerActive
      && cfg.socialV2?.memoryV2?.enabled !== false
      && cfg.socialV2?.affection?.enabled !== false
      && cfg.socialV2?.affection?.llmEvalEnabled !== false
    )
      ? '【三维六级好感度(-20~100)】关系分 不喜/正常/熟悉/亲近/亲密/思慕 六级（并含信任度与亲密度），请按画像中当前关系姿态展现对应亲疏态度；若本轮对方明显暖心投缘(+1~+5)、护短守信/靠谱交心（可同时传 affectionTrustDelta +0.5~+3）、熟人善意玩梗斗嘴(0~-1且设 affectionFriendlyBanter=true)或无礼冒犯/失信(-2~-8)，可在 qq_send_message 顺带传 affectionDelta、affectionReason，且群聊务必传 affectionTarget="对方昵称或QQ号" 锁定目标防止加错人（不回文字直接潜水扣分可调 qq_adjust_affection 并传 target；普通平淡日常无需传）。\n\n'
      : '';
    const promptHints = resolveSessionPromptHintsV2(key);
    const participationText = promptHints.participationHintEnabled ? formatParticipationV2(scopedSt, key) : '';
    const participationLine = (!thinShellActive && participationText) ? `${participationText}\n\n` : '';
    const antiAiLine = thinShellActive ? '' : '【反AI味】你不是客服：不用有求必应，可以装傻、已读乱回、拒绝推荐；少用“一绝/真管用/保证/绝对”这类词。\n\n';
    const hasNativeSearchWeb = !isExternalChatBackendMode(cfg.agy?.backendMode || cfg.agy?.mode);
    const chineseThinkingLine = cfg.socialV2?.wake?.chineseThinkingEnabled !== false
      ? (thinShellActive
        ? '【思考语言】内部思考用简短简体中文。\n\n'
        : (hasNativeSearchWeb
          ? '【思考语言】内部思考（thinking）请用极简简体中文（勿用英文长段推理）；短句、复读、疑似台词、“人名/尊称+异常事件”（如“康神开播了”）、字母缩写（如 `kskbl`）即使没带“梗”字也视为疑似梗，**严禁按字面硬猜或只搜人名**，先看本地黑话，未命中则优先直接调内置只读 `search_web`（查询词优先 `"完整原话" 是什么梗`，查不到再查原话/缩写，最后才查人名实体；2~7 字短句加双引号如 `"老吴" 是什么梗 表情包 二次元`，**严禁把自身名字或“哈基米”拼进搜索词污染结果**），命中直接顺着接梗勿科普，查不到就自然回勿装懂；查群黑话/记忆用 `<lookup type="slang|memory" query="关键词"/>`；`[XXX收藏集_动作]` / `[XXX表情包_情绪]` 为装扮表情标签，按情绪互动即可。\n\n'
          : '【思考语言】内部思考（thinking）请用极简简体中文（勿用英文长段推理）；短句、复读、疑似台词、“人名/尊称+异常事件”（如“康神开播了”）、字母缩写（如 `kskbl`）即使没带“梗”字也视为疑似梗，**严禁按字面硬猜或只搜人名**，直接单轮输出 `<lookup type="web" query="\"完整原话\" 是什么梗"/>`（宿主自动按“本地黑话→完整原话+梗→原话/缩写→人名兜底”秒查，严禁把自身名字拼进搜索词），命中直接接梗勿科普，查不到自然回勿装懂；`[XXX收藏集_动作]` / `[XXX表情包_情绪]` 为装扮表情标签，按情绪互动即可。\n\n'))
      : '';
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const stickerGate = stickerCfg.enabled !== false
      ? evaluateStickerTurnGate(st, stickerCfg.sendProbability, { forceNew: true })
      : { allowed: false, probability: 0 };
    const liveStickers = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
    const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
    const selfNameCandidates = [
      activeRole,
      ...(typeof getSelfNickCandidates === 'function' ? (getSelfNickCandidates(key) || []) : []),
    ].map((s) => String(s || '').trim()).filter((s) => s.length >= 2);
    const isPrivWakeNow = isPrivateSessionKey(key);
    const intentSniff = sniffWakePromptIntents({
      unreadMessages: st.unread,
      recentMessages: scopedSt.recentMessages,
      wakeReason: reason,
      contextQuery,
      selfNames: selfNameCandidates,
      isPrivate: isPrivWakeNow,
      isOwner: Boolean(checkOwnerChat(key)),
      directedWake: isPrivWakeNow || /^(?:atMention|nameMention|bootstrap|direct)/i.test(String(reason || '')),
      lazyEnabled: onDemandActive || (cfg.socialV2?.fastPath?.lazyToolGuides !== false && studioCfg.proactiveStrategy !== 'contextual'),
    });
    const localMemeHit = Boolean(intentSniff.needsMemeCheck && typeof confirmedSlangListV2 === 'function' && hasConfirmedLocalSlangMatch(confirmedSlangListV2(key, { query: '', limit: 200 }), intentSniff.suspectedMeme?.plan || intentSniff.suspectedMeme?.candidate));
    const suspectedMemeLine = (!providerActive && intentSniff.needsMemeCheck) ? buildSuspectedMemeTurnHint(intentSniff.suspectedMeme, { hasNativeSearchWeb, hasLocalHit: localMemeHit }) : '';
    const stickerLine = stickerCfg.enabled === false
      ? ''
      : (!stickerGate.allowed
        ? (thinShellActive
          ? ''
          : ((useDiet || onDemandActive)
            ? '【表情包】本轮纯文字，勿传 sticker。\n\n'
            : `【表情包频控】本轮已按控制台表情包概率设置（${Math.round(stickerGate.probability * 100)}%）设为纯文字回合，请勿调用 qq_send_sticker 或在 qq_send_message 中传 stickerId。\n\n`))
        : (stickerCfg.includeInPrompt !== false
          ? (() => {
              const shareCollectedAcrossGroups = stickerCfg.collect?.shareAcrossGroups === true;
              if (onDemandActive && !intentSniff.needsStickerOp && reason !== 'bootstrap') {
                const compactMax = Math.min(4, Math.max(2, Number(stickerCfg.promptMaxStickers ?? 8)));
                const ctxText = buildStickerContext(getVisibleStickerEntries(liveStickers, key), compactMax, key, { contextQuery, includeBuiltin: stickerCfg.includeBuiltinStickers !== false, disabledPacks: stickerCfg.disabledPacks ?? [], shareCollectedAcrossGroups, vectorScores: stickerVectorIndex?.getStickerVectorScoresSync?.(contextQuery) || null });
                return ctxText ? `${ctxText}\n\n` : '';
              }
              const ctxText = (specBundle && typeof specBundle.stickerCtxText === 'string')
                ? specBundle.stickerCtxText
                : buildStickerContext(getVisibleStickerEntries(liveStickers, key), stickerCfg.promptMaxStickers ?? 8, key, { contextQuery, includeBuiltin: stickerCfg.includeBuiltinStickers !== false, disabledPacks: stickerCfg.disabledPacks ?? [], shareCollectedAcrossGroups, vectorScores: stickerVectorIndex?.getStickerVectorScoresSync?.(contextQuery) || null });
              if (useDiet || onDemandActive) return ctxText ? `${ctxText}\n\n` : '';
              return `${buildStickerStrategyHint(stickerGate.probability)}\n${ctxText}\n\n`;
            })()
          : ''));
    const kaomojiGate = evaluateKaomojiTurnGate(st, cfg.socialV2?.kaomoji, { forceNew: true });
    const kaomojiLine = thinShellActive
      ? (kaomojiGate.enabled && kaomojiGate.allowed ? '【颜文字】需要时最多点缀 1 个 {{k:情绪词}}。\n\n' : '')
      : ((useDiet || onDemandActive)
        ? (!kaomojiGate.enabled
          ? ''
          : (kaomojiGate.allowed ? '【颜文字】本轮最多点缀 1 个 {{k:情绪词}}。\n\n' : '【颜文字】本轮纯文字。\n\n'))
        : `${buildKaomojiPromptLine(kaomojiGate)}\n\n`);
    const qqFaceCfg = normalizeQqFaceConfig(cfg.socialV2?.qqFace);
    const qqFaceLine = !isQqFaceEnabled(cfg, key)
      ? ''
      : (thinShellActive
        ? `【QQ小表情】可穿插 [表情:名称]（单条≤${qqFaceCfg.maxPerBubble}个，如 doge/捂脸/笑哭/比心）。\n\n`
        : ((useDiet || onDemandActive) ? '' : `${buildQqFacePromptHint(qqFaceCfg.maxPerBubble)}\n\n`));
    const imagegenAllowedForSession = refImageStore?.imagegenGuard?.isSessionWhitelisted
      ? (refImageStore.imagegenGuard.isSessionWhitelisted({ sessionKey: key, isOwner: checkOwnerChat(key) })?.allowed !== false)
      : true;
    const effectiveNeedsImageGen = Boolean(intentSniff.needsImageGen && imagegenAllowedForSession && (!onDemandActive || reason !== 'bootstrap'));
    const effectiveDeliveryOnly = Boolean(!intentSniff.needsImageGen && intentSniff.needsImageDelivery && imagegenAllowedForSession && (!onDemandActive || reason !== 'bootstrap'));
    const isAgyNativeStudio = studioCfg.provider === 'agy-native';
    const hasOpenAiStudio = studioCfg.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
    const hasComfyUiStudio = studioCfg.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
    const hasCodexOrApi = effectiveNeedsImageGen && v2ToolEnabled('codexGenerateImage') && (hasOpenAiStudio || hasComfyUiStudio || (!(isAgyNativeStudio && v2ToolEnabled('sendGeneratedImage')) && Boolean(resolveCodexBinary())));
    const proactiveImageHint = studioCfg.proactiveStrategy === 'contextual' ? '；当聊到穿搭、自拍或适合配图的场景时，可主动调画图或自拍工具分享一张图（保持克制，不刷屏）' : '';
    const imageGenLine = effectiveDeliveryOnly
      ? (v2ToolEnabled('sendGeneratedImage') ? '【成图补发】本轮仅放行投递当前会话中与原请求者绑定且仍在有效期内的近期成图（qq_send_generated_image）；若无匹配成图任务或被拦截，请明确告知需先说明想画的内容，勿触发新生图。\n\n' : '')
      : (!effectiveNeedsImageGen ? '' : ((isAgyNativeStudio && v2ToolEnabled('sendGeneratedImage'))
        ? `【AI 画图与改图（AGY 原生生图）】当有人让你画图、发自拍或参考图片二创时：若当前环境提供同步 \`generate_image\` 工具请优先同步生图（命中下方本地参考图时**必须**在 \`ImagePaths: [...]\` 参数中传入对应本地路径；画自己时外貌严格以「⭐本人」参考图为准，勿照抄冲突的角色卡外貌文字）；若使用 \`invoke_subagent(TypeName="image-generator")\` 异步生图，可先调 \`qq_send_message\` 回一句简短等待（如“稍等我画一下～”），若需要先自检，可调用 qq_send_generated_image 并传 previewOnly=true，仅预览、不发送。**确认成图后必须调用 \`qq_send_generated_image(key, imagePath, token, caption?, replyToMessageId?)\` 把图实际发到 QQ（如需随图配文请传 caption 或另调 qq_send_message，不要只写在最终正文里），绝对不能只口头回复“画好了”而不发图！**${proactiveImageHint}。\n\n`
        : (hasCodexOrApi
          ? `【AI 画图与改图】当有人让你用画图/生图，或参考群内某张图改图/二创时，直接调用 qq_codex_generate_image(key, prompt, token, caption?, referenceMessageIds?, shape?, replyToMessageId?) 即可生成并发出（宿主会自动挂载生图工作室参考图，无需再调 qq_send_generated_image；如需随图配文请传 caption 或另调 qq_send_message，不要只写在最终正文里）${proactiveImageHint}；若用 image-generator 子代理画图，收到成图路径后必须紧接着调用 \`qq_send_generated_image\` 发出，绝对不能只说“画好了”而不发图。\n\n`
          : (v2ToolEnabled('sendGeneratedImage') ? `【AI 画图与改图】需要画图或生成图片时，若用同步 \`generate_image\` 或异步 \`image-generator\` 子代理画完后，收到成图路径必须立即调用 \`qq_send_generated_image(key, imagePath, token)\` 实际发到 QQ，绝对不能只说“画好了”而不发图${proactiveImageHint}。\n\n` : ''))));
    let turnRefs = [];
    const refImageLine = (!providerActive && effectiveNeedsImageGen && (v2ToolEnabled('sendGeneratedImage') || v2ToolEnabled('codexGenerateImage')))
      ? (() => {
          const lowerQuery = String(contextQuery || '').toLowerCase();
          const hitsDynamicSelfName = selfNameCandidates.some((n) => lowerQuery.includes(n.toLowerCase()));
          const wantSelfRef = hitsDynamicSelfName
            || /画(?:一?[张幅个下点]*(?:你自己|自己|你|本人|自画像|头像)|你|自己|本人|自画像)|(?:把|给)(?:你自己|自己|你|本人)画|你(?:自己|本人|的)?(?:自拍|照片|写真|穿搭|衣服|样子|形象|立绘|头像)|自拍|自设|本人|自画像|看看你|(?:拍|发|来|整)一?[张幅个](?:照|照片|自拍|写真)|穿搭|衣服|此刻|现在|在哪|日常|cat|猫猫|哈基米|基米/i.test(contextQuery);
          const needScheduleRef = wantSelfRef || /照片|画|生图/i.test(contextQuery);
          const linkText = needScheduleRef ? String(agyDailySchedule.getActiveStudioLinkText() || '') : '';
          const matchQuery = [contextQuery, linkText].filter(Boolean).join('\n');
          let matchedRefs = refImageStore.matchByText(matchQuery, { maxCount: 3 });
          if (wantSelfRef && studioCfg.autoSelfRefInImages !== false) {
            const uploadedSelf = typeof refImageStore.getSelfEntry === 'function' ? refImageStore.getSelfEntry() : null;
            if (uploadedSelf?.filePath) {
              const existing = matchedRefs.find((r) => r && (r.id === uploadedSelf.id || r.filePath === uploadedSelf.filePath));
              const pinnedSelf = {
                ...uploadedSelf,
                isSelf: true,
                matchedTags: existing?.matchedTags?.length ? existing.matchedTags : ['⭐本人主设'],
              };
              const rest = matchedRefs.filter((r) => r && r.id !== uploadedSelf.id && r.filePath !== uploadedSelf.filePath);
              matchedRefs = [pinnedSelf, ...rest].slice(0, 3);
            } else if (!matchedRefs.some((r) => r?.isSelf) && typeof resolveSelfAvatarPath === 'function') {
              const fallbackAvatar = String(resolveSelfAvatarPath() || '').trim();
              if (fallbackAvatar && fs.existsSync(fallbackAvatar)) {
                const pinnedDefault = {
                  id: '__builtin_self_avatar__',
                  name: '默认猫猫本人主设',
                  category: 'character',
                  isSelf: true,
                  filePath: fallbackAvatar,
                  matchedTags: ['⭐本人默认主设'],
                  note: '未上传自定义主设图时默认沿用内置形象，人物外貌特征请严格以此图为准',
                };
                matchedRefs = [pinnedDefault, ...matchedRefs].slice(0, 3);
              }
            }
          }
          turnRefs = matchedRefs;
          const hint = buildRefImagePromptHint(matchedRefs, { provider: studioCfg.provider });
          return hint ? `${hint}\n\n` : '';
        })()
      : '';
    const canStealSticker = cfg.socialV2?.sticker?.enabled !== false && v2ToolEnabled('collectSticker');
    const unreadImgIds = canStealSticker
      ? [...new Set(
          (Array.isArray(st.unread) ? st.unread : [])
            .filter((m) => m && !m.isSelf && m.messageId && (
              (Array.isArray(m.media) && m.media.some((x) => x?.kind === 'image'))
              || /\[(?:图片|动画表情|表情)\]/.test(String(m.text || m.plain || ''))
            ))
            .map((m) => String(m.messageId)),
        )].slice(-2)
      : [];
    const allowStealHint = !(isPrivateSessionKey(key) && cfg.socialV2?.sticker?.privateStealHint === false);
    const collectStickerHintLine = (allowStealHint && unreadImgIds.length > 0)
      ? `【偷图小提醒】本轮群友发了图片/表情（messageId=${unreadImgIds.join(', ')}）：用 qq_get_message_images 看完后，如果觉得搞笑、魔性或有梗，非常鼓励顺手调一次 qq_collect_sticker(key, messageId, token, remark, tags) 偷进本群表情库，以后聊天直接拿群友的图用 qq_send_sticker 反杀/玩梗会超像活人（挑真正好玩的偷，普通截图/二维码/广告不偷，单轮最多偷 1 张）。\n\n`
      : '';
    const ttsSpontaneous = Boolean(!String(key || '').toLowerCase().startsWith('wechat:') && cfg.socialV2?.voice?.tts?.enabled === true && v2ToolEnabled('sendVoice') && cfg.socialV2?.voice?.tts?.spontaneousSpeak === true);
    const ttsLine = buildTurnTtsPromptAndAutoVoicePlan({ key, st, cfg, reason, intentSniff, fastTagEnabled: cfg.socialV2?.fastPath?.enabled !== false, preSleepEnabled: cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key), v2ToolEnabled, resolveSessionRole, botPermissions, autoVoiceRng });
    const reminderLine = (intentSniff.needsReminder && v2ToolEnabled('reminders'))
      ? '【持久化闹钟/定时提醒】当对方让你「每天/工作日/某天几点叫起床或提醒某事」时，调用 `qq_reminder_add(key, token, scheduleType="daily|weekdays|once", time="HH:MM", message)`（配套 `qq_reminder_list` / `qq_reminder_remove`），写入跨会话持久化闹钟（重启、换窗均不丢失）。\n\n'
      : '';
    const autoJoinedNcm = (st.lastAutoJoinedNcmRoom && (Date.now() - Number(st.lastAutoJoinedNcmRoom.at || 0)) < 120_000) ? st.lastAutoJoinedNcmRoom : null;
    if (autoJoinedNcm) st.lastAutoJoinedNcmRoom = null;
    const ncmToolArgs = `key="${key}"${isCliProcessIdentityBound() ? '' : `, token="${st.agentToken}"`}`;
    const ncmAutoJoinLine = autoJoinedNcm ? `【网易云一起听已自动入房】系统后台刚刚已自动识别主人发来的一起听邀请并成功加入房间（roomId=${autoJoinedNcm.roomId}），严禁再次调用 ncm_room_join 重复进房！请直接自然回复主人，或按需调用 ncm_room_status(${ncmToolArgs}) 查看当前曲目。\n\n` : '';
    const musicLine = ncmAutoJoinLine + ((intentSniff.needsSongTools && v2ToolEnabled('music'))
      ? '【听歌与点歌】当消息里出现网易云音乐 / QQ 音乐链接、短链或 `[音乐分享 | ...]` 卡片时，先调 `music_listen(target, audioUrl?, token)` 获取双语歌词、封面、热评与受控音轨 `audio.filePath`，若 `audio.available` 为 true 则紧接着调 `read_file(Path=audio.filePath)` 真用耳朵听旋律、唱腔和编曲后再聊；想主动推歌/点歌时直接调 `qq_share_music(key, token, target="歌名 歌手", comment?, throughSeq?)` 一步发出音乐卡片。\n\n'
      : '');
    st.lastWakeOwnerCtx = resolveTurnComposerOwnerContext({ st, cfg, key, isOwnerSession: checkOwnerChat(key) });
    const composerReady = Boolean(intentSniff.needsCompose && v2ToolEnabled('composeMusic') && extensionManager?.list?.()?.some((e) => e?.id === 'fluidsynth-composer' && e.enabled !== false && !e.loadFailed));
    const composerLine = composerReady ? `【AI 编曲工坊】当对方要求作曲、编曲或弹一首曲子时，直接调用受控工具 \`qq_compose_music(key="${key}", token="${st.agentToken}", score={title, tempo, timeSignature:[4,4], tracks:[{instrument:"acoustic_grand_piano", volume:95, notes:[["E4",0,1,88]]}]}, replyText="简短自然回复", throughSeq)\` 提交结构化乐谱并后台渲染发曲（切勿把大段 JSON 乐谱直接发进聊天框）。\n\n` : '';
    const boundBiliPeer = (isGroupSessionKey(key) && lastIncomingMsg?.userId) ? findBiliMemberBindingByGroupUser(cfg.bilibili, { platform: key.startsWith('wechat:') ? 'wechat' : 'qq', groupId: parsePlatformKey(key)?.id || '', userId: String(lastIncomingMsg.userId) }) : null;
    const biliBindHint = boundBiliPeer ? `【跨端熟人识别】本轮发言群友「${boundBiliPeer.nickname || lastIncomingMsg?.sender || boundBiliPeer.userId}」对应已绑定的 B 站白名单好友 UID:${boundBiliPeer.mid}。\n\n` : '';
    const explicitBiliWatch = intentSniff.needsBili && hasExplicitBiliWatchIntent({ unreadMessages: st.unread, recentMessages: scopedSt.recentMessages, wakeReason: reason, isPrivate: isPrivateSessionKey(key), isOwner: checkOwnerChat(key), directedWake: isDirectedWakeReason(reason), selfNames: selfNameCandidates });
    const biliDigestEnabled = Boolean(cfg.bilibili?.enabled && cfg.bilibili?.digestForwardEnabled);
    const biliDigestIncludeVideo = cfg.bilibili?.digestForwardIncludeVideo !== false;
    const biliDigestMaxSec = Number.isFinite(Number(cfg.bilibili?.digestForwardMaxVideoSec))
      ? Math.max(0, Math.round(Number(cfg.bilibili.digestForwardMaxVideoSec)))
      : 300;
    const explicitBiliDigest = Boolean(explicitBiliWatch && biliDigestEnabled && hasExplicitBiliDigestIntent({ unreadMessages: st.unread, recentMessages: scopedSt.recentMessages, wakeReason: reason, isPrivate: isPrivateSessionKey(key), isOwner: checkOwnerChat(key), directedWake: isDirectedWakeReason(reason), selfNames: selfNameCandidates }));
    const biliTokArg = isCliProcessIdentityBound() ? '' : `, token="${st.agentToken}"`;
    const biliDigestCapNote = biliDigestIncludeVideo
      ? (biliDigestMaxSec > 0 ? `（超过 ${biliDigestMaxSec}s 时宿主会自动仅打包链接与省流总结，不下载转码视频）` : '（宿主会优先附带未转码原生 MP4）')
      : '（当前配置仅打包文字与链接）';
    const biliLine = biliBindHint + ((intentSniff.needsBili && v2ToolEnabled('biliReadVideo'))
      ? (explicitBiliWatch
        ? (explicitBiliDigest
          ? `【省流打包合并转发（极速文本优先）】对方已明确要求省流/打包总结 B 站视频：\n1) **先调 \`bili_read_video(target, visual="none"${biliTokArg})\`**（1~2 秒拉取标题/UP/时长/字幕/热评，**不要一开始就下载或转码完整视频**）；\n2) 若字幕或简介已足够总结，直接进入第 3 步；仅当无字幕且必须看画面才能省流时，再补调 \`bili_read_video(target, visual="native"${biliTokArg})\` + \`read_file\`（或 \`visual="grid"\`）；\n3) 立即调用 \`qq_send_bili_digest_forward(key="${key}", target="BV号或链接", summary="结构化省流总结", title="视频标题", author="UP主", durationText="时长如03:45", throughSeq=快照readThroughSeq${biliTokArg})\` 一步打包发出${biliDigestCapNote}，发完仅输出「。」切勿再重复发文字总结。\n\n`
          : `【看 B 站视频（已确认明确指向意图）】对方已明确让你看 B 站视频/卡片：先调用 \`bili_read_video(target${biliTokArg})\` 解析信息并落盘本地 mp4（优先 720P；群友 10 分钟内完整看、超长自动拼头尾各 5 分钟，主人 30 分钟内完整看、超长自动拼头尾各 15 分钟）；若返回 \`video.filePath\` 则立即调 \`read_file(Path=video.filePath)\` 原生看画面听声音，看完后顺手调 \`bili_read_video(target, saveNote="关键画面/台词/梗点与观感"${biliTokArg})\` 写入 3 天看片笔记再在群里自然发表评论（本地视频仅缓存 1 天，3 天内再次聊到命中 \`alreadyWatched=true\` 时直接用看片笔记回复，切勿重复观看消耗 token）。\n\n${biliDigestEnabled ? '（提示：若群友要求省流或打包聊天记录，可直接调 `qq_send_bili_digest_forward` 打包链接+视频+总结发出。）\n\n' : ''}`)
        : '【B 站链接克制】本轮群内出现了 B 站链接或小程序卡片，但群友并未明确 @ 你或要求你看视频：**严禁主动调用 `bili_read_video` 下载或用 `read_file` 看视频**，也不要强行抢答评片；仅凭已有标题随口搭话或直接潜水即可。\n\n')
      : '');
    const localVideoLine = buildLocalVideoTurnPromptLine({ unreadMessages: st.unread, recentMessages: scopedSt.recentMessages, wakeReason: reason, key, isPrivate: isPrivateSessionKey(key), isOwner: checkOwnerChat(key), directedWake: isDirectedWakeReason(reason), selfNames: selfNameCandidates, getImagesEnabled: v2ToolEnabled('getImages'), cliBound: isCliProcessIdentityBound(), agentToken: st.agentToken });
    const videoExtractLine = (intentSniff.needsVideoExtract && v2ToolEnabled('sendExtractedVideo'))
      ? `【外链视频提取发群】本轮检出微博/小红书/抖音/X 等外链视频或提取请求：若对方表示打不开外链、或请你把视频提取/搬运发到群里，直接调用 \`qq_extract_and_send_video(key="${key}", url="外链URL"${biliTokArg}, caption="简短回复", throughSeq)\` 一步提取 MP4 直发群聊并收尾；若对方明确 @ 你仅让你看该外链视频内容而无需发视频到群里，传 \`sendToChat=false\` 落盘后再调 \`read_file(Path=filePath)\` 观看；若群友仅随手分享链接且未点名也未说打不开，切勿主动提取刷屏。

`
      : '';
    const lazyToolHintLine = providerActive ? '' : intentSniff.compactLazyHint || '';
    const preSleepEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key);
    const preSleepMs = Math.max(0, Number(cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const proactiveLine = promptHints.proactiveHintEnabled
      ? (thinShellActive ? '' : '【积极性】群里有你能接的话题就自然接一句；群友互聊、没你插嘴余地或没话可说时直接标已读潜水。\n\n')
      : '';
    const lastMsg = [...(Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const lastMsgUnfinished = Boolean(lastMsg && looksLikeUnfinished(String(lastMsg.tail || lastMsg.plain || lastMsg.text || '')));
    const replyTiming = replyTimingV2(st);
    const stickerStepDesc = stickerGate.allowed
      ? '与可选 `stickerId`，1 次调用同步完成「发文字 + 配表情 + 标已读收尾」'
      : '，1 次调用同步完成「发文字 + 标已读收尾」（本轮不附带表情包）';
    const fastTagEnabled = cfg.socialV2?.fastPath?.enabled !== false;
    const fastStickerAttrDesc = stickerGate.allowed ? ' sticker="可选表情ID"' : '';
    const turnRoPolicy = resolveTurnReadOnlyPolicy({
      isGroup: isGroupSessionKey(key),
      isOwnerSession: checkOwnerChat(key),
      fastPathEnabled: fastTagEnabled,
      preSleepWaitEnabled: preSleepEnabled,
      scopedReadOnlyMcp: cfg.socialV2?.fastPath?.scopedReadOnlyMcp ?? 'auto',
      allowSpontaneousVoice: ttsSpontaneous,
      intentSniff: { ...intentSniff, needsStickerOp: Boolean(intentSniff.needsStickerOp || unreadImgIds.length > 0) },
    });
    const waitToolCallable = Boolean(
      v2ToolEnabled('waitMessages')
      && !turnRoPolicy.enforceTextReadOnly
      && (
        isCliProcessIdentityBound()
        || isExternalChatBackendMode(cfg.agy?.backendMode || cfg.agy?.mode)
        || cfg.socialV2?.fastPath?.clientLsSlimMcp === false
        || cfg.socialV2?.wake?.preSleepWaitEnabled === true
      ),
    );
    const allowReplyWaitNow = Boolean(waitToolCallable && replyTiming.remainingQuietMs > 2000 && (preSleepEnabled || lastMsgUnfinished));
    const replyLine = allowReplyWaitNow
      ? `【首回复节奏】对方话似乎没说完，如需等对方补完可调 qq_wait_for_messages(purpose="reply", quietMs=${replyTiming.quietMs})；若意思已清楚请直接处理。\n\n`
      : (lastMsgUnfinished
        ? '【首回复节奏】对方上一句可能未完全说完，宿主已完成唤醒前防抢话合并等待；若语意已够请直接回应，若确需对方补充可自然简短追问并一步收尾。\n\n'
        : '【首回复节奏】无需等待，请直接处理消息并一步收尾！\n\n');
    {
      const canonLeaseKey = canonicalV2Key(key) || key;
      hostLookupUsedKeys.delete(canonLeaseKey);
      const imgTask = (reason !== 'bootstrap' || intentSniff?.imageGenUserIds?.length > 0) ? syncWakeImageTaskLease({ key: canonLeaseKey, intentSniff, imagegenAllowed: imagegenAllowedForSession, conversationId: st?.lastConversationId || '', triggerUserId: st?.lastWakeOwnerCtx?.triggerUserId || '' }) : null;
      if (st) st._activeImageTask = imgTask ? { taskId: imgTask.id, requesterUserIds: [...imgTask.requesterSet], expiresAt: imgTask.expiresAt } : null;
      if (turnRoPolicy.enforceTextReadOnly || turnRoPolicy.enforceActionGate) {
        activeTurnReadOnlyLeases.set(canonLeaseKey, { ...turnRoPolicy, ...(imgTask ? { imageTaskId: imgTask.id, imageGenUserIds: [...imgTask.requesterSet] } : {}), expiresAt: Date.now() + computeTurnReadOnlyLeaseMs(cfg) });
      } else {
        activeTurnReadOnlyLeases.delete(canonLeaseKey);
      }
    }
    const preSleepDurationLabel = preSleepMs < 60000
      ? `${Math.max(1, Math.round(preSleepMs / 1000))} 秒`
      : `${Math.round((preSleepMs / 60000) * 10) / 10} 分钟`;
    const directText = fastTagEnabled && !preSleepEnabled && Number.isSafeInteger(directSeq) && directSeq > 0;
    const waitForbidClause = allowReplyWaitNow
      ? '除上方首回复 `purpose="reply"` 短静默防抢话外，严禁在收尾阶段调用 `qq_wait_for_messages` 长等待蹲守'
      : '**严禁调用 `qq_wait_for_messages` 蹲守**';
    const lookupGuideDirect = hasNativeSearchWeb
      ? '查旧账/群黑话可用 <lookup type="memory|history|wiki|slang" query="关键词"/>；不懂的网络新梗/实时词优先直接调内置 search_web（短词加双引号，勿拼入自身名字）查准后同轮输出标签'
      : '需要查旧账或不懂的新梗/实时词可用 <lookup type="memory|history|wiki|slang|web" query="关键词"/>';
    const lookupGuideRo = hasNativeSearchWeb
      ? '查过往聊天/记忆/群黑话可单轮输出 `<lookup type="memory|history|wiki|slang" query="关键词"/>` 由宿主代查，遇到看不懂的网络新梗/谐音/实时信息**优先直接调内置只读 `search_web`**（短词加双引号如 `"老吴" 是什么梗 表情包 二次元`，勿拼入自身名字）查准后同轮直出 `<cat-reply>`'
      : '遇到过往聊天/记忆或看不懂的新梗/黑话/实时信息，立即单轮输出 `<lookup type="memory|history|wiki|slang|web" query="关键词"/>` 由宿主只读/联网代查';
    const lookupGuideFast = hasNativeSearchWeb
      ? '查旧账/群黑话可输出 `<lookup type="memory|history|slang" query="关键词"/>`；不懂的网络新梗/实时词优先直接调内置 `search_web` 查准后同轮输出 `<cat-reply>`'
      : '需查旧账或不懂的新梗/实时词可输出 `<lookup type="memory|history|slang|web" query="关键词"/>`';
    const stdPreSleepLine = directText
      ? `【文字回复】普通对话直接输出一组标签，由宿主代发并标读。${lookupGuideDirect}。已用工具发送或标读后仅输出「。」。\n\n`
      : preSleepEnabled
      ? `【沉睡前强制等待】这是决定潜水收尾时的步骤，不是首回复的前置条件。除非对方明确说“不聊了/晚安/下了/拜拜”等结束语，否则每次设置潜水/下一次唤醒前，必须先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察；回复前 purpose="reply" 的短静默不能代替这次完整观察。若 ${preSleepDurationLabel}内没人说话，返回 preSleepWaitSatisfied=true，可以设置下一次唤醒并沉睡；若期间有人发新消息，先查看返回的 newMessages——判断不需要你参与就可以直接沉睡，若你选择参与回复，则下次想睡时需要重新等待观察窗口。\n\n`
      : (fastTagEnabled && turnRoPolicy.enforceTextReadOnly
        ? `【零写工具极速安全协议】本轮为群聊只读安全回合（已按最小权限锁定 qq_send_message 等发消息写工具）：① 发言必须**单轮直出** \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc} reply="可选引用messageId">短句1||短句2</cat-reply>\`（单条直接写正文，多条用 \`||\` 分隔）由宿主代发；② 决定潜水直出 \`<cat-silent seq="快照readThroughSeq"/>\`；③ ${lookupGuideRo}（严禁长考硬猜、调用 \`qq_wait_for_messages\` 蹲守或输出行动总结）！\n\n`
        : (fastTagEnabled
          ? `【一步极速省流协议】① 无需看图/查旧账等工具时，强烈优先**零工具单轮直出** \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc} reply="可选引用messageId">短句1||短句2</cat-reply>\`（单条直接写正文，多条用 \`||\` 分隔）或静默潜水 \`<cat-silent seq="快照readThroughSeq"/>\`（${lookupGuideFast}），省去工具往返秒回！② 若已调用工具或需高级参数，也可在 \`qq_send_message\` 中传入 \`throughSeq\`${stickerStepDesc}，或调 \`qq_mark_read(throughSeq)\` 结束（${waitForbidClause}，且调过发送工具后**严禁再输出 \`<cat-reply>\` 或行动总结**）！\n\n`
          : `【一步极速省流协议】① 发言时必须在 \`qq_send_message\` 中直接传入 \`throughSeq\`（取下方快照的 \`readThroughSeq\`）${stickerStepDesc}，严禁发完后再单独调 \`qq_mark_read\`！② 决定不发言潜水时，直接调 1 次 \`qq_mark_read(throughSeq)\` 即可结束回合（${waitForbidClause}）！③ 工具收尾完成后立即停止输出，**严禁在普通文本中输出任何行动总结或状态汇报**！\n\n`));
    const preSleepLine = thinShellActive
      ? buildThinShellProtocolBlock({
          fastTagEnabled,
          enforceTextReadOnly: Boolean(turnRoPolicy.enforceTextReadOnly),
          stickerAllowed: Boolean(stickerGate.allowed),
          hasNativeSearchWeb,
          preSleepEnabled,
          preSleepLine: stdPreSleepLine,
        })
      : stdPreSleepLine;
    const lastAiMin = st.lastAiReplyAt ? Math.max(0, Math.round((Date.now() - Number(st.lastAiReplyAt)) / 60000)) : null;
    const statusBits = [`未读 ${(st.unread || []).length} 条`];
    if (lastMsg && !directText) {
      const lastAgo = describeAge(lastMsg.time, Date.now());
      statusBits.push(`最近一条来自 ${sanitizeUntrustedText(lastMsg.sender || '未知')}${lastAgo ? `（${lastAgo} 前）` : ''}：${truncateText(sanitizeUntrustedText(String(lastMsg.text || lastMsg.plain || '')), 30)}`);
    }
    if (lastMsgUnfinished) statusBits.push('对方可能没说完');
    if (lastAiMin != null) statusBits.push(`你上次发言 ${lastAiMin} 分钟前`);
    const statusLine = thinShellActive ? '' : `【此刻状态】${statusBits.join('；')}\n\n`;
    const isLifeDetailQuery = !isGroupSessionKey(key)
      || reason === 'bootstrap'
      || reason === 'proactiveCheck'
      || Boolean(intentSniff?.needsImageGen)
      || /(?:在干嘛|干啥|忙啥|做什么|在哪|去哪|穿什么|穿搭|衣服|日程|安排|计划|几点|睡了|醒了|心情|状态|累不累|困不困|自拍|照片|昨天|明天|周末)/i.test(contextQuery);
    const useCompactLife = cfg.socialV2?.fastPath?.compactGroupLifePrompt !== false && !isLifeDetailQuery;
    const isOwnerPrivTurn = checkOwnerChat(key);
    const ownerOpForCirc = isOwnerPrivTurn ? ensureOwnerProactiveState(st) : null;
    const ownerCircContext = isOwnerPrivTurn
      ? {
          sleepWindow: deriveOwnerSleepWindow(getOwnerProactiveSchedule()),
          isSleeping: Boolean(ownerOpForCirc?.isSleeping && reason !== 'ownerMorningAlarm'),
          lastWokeUpAt: reason === 'ownerMorningAlarm'
            ? Date.now()
            : (Number(ownerOpForCirc?.lastWokeUpAt) || 0),
        }
      : null;
    const companionText = providerActive ? '' : companionState.buildPromptLine(
      undefined,
      ownerCircContext ? { compact: useCompactLife, circadianContext: ownerCircContext } : { compact: useCompactLife },
    );
    const companionLine = companionText ? `${companionText}\n\n` : '';
    const scheduleMeta = stableTime ? {} : null;
    const scheduleText = providerActive ? '' : agyDailySchedule.buildPromptInjection(key, undefined, { compact: useCompactLife, scheduleMeta });
    const scheduleLine = scheduleText ? `${scheduleText}\n\n` : '';
    const groupStyleText = isGroupSessionKey(key) ? groupStyleManager.buildPromptInjection(key) : '';
    const groupStyleLine = groupStyleText ? `${groupStyleText}\n\n` : '';
    const wc = st.wakeConfig || {};
    const wcTr = wc.triggers || {};
    const wcMode = wc.mode === 'active' ? '活跃' : '潜水';
    const wcTime = wc.infinite ? '无限' : (wc.sleepUntil && Number.isFinite(Date.parse(wc.sleepUntil)) ? `有限至 ${new Date(wc.sleepUntil).toLocaleString()}` : '未设时间');
    const wcTriggers = [];
    if (wcTr.atMention) wcTriggers.push('@');
    if (wcTr.nameMention) wcTriggers.push('名字');
    if (Array.isArray(wcTr.keywords) && wcTr.keywords.length) wcTriggers.push('关键词');
    if (wcTr.question) wcTriggers.push('提问');
    if (wcTr.poke) wcTriggers.push('拍一拍');
    if (Array.isArray(wcTr.speakerIds) && wcTr.speakerIds.length) wcTriggers.push(`指定成员(${wcTr.speakerIds.length}:${wcTr.speakerIds.join(',')})`);
    if (wcTr.anyMessage) wcTriggers.push('任意消息');
    if (Number(wcTr.probability) > 0) wcTriggers.push(`概率${wcTr.probability}`);
    const wakeLine = `【当前唤醒】${wcMode}，${wcTime}${wcTriggers.length ? `；触发：${wcTriggers.join('/')}` : ''}\n\n`;
    const initialPromptText = (!providerActive && (reason === 'bootstrap' || isFreshRotation)) ? formatInitialPromptV2(key) : '';
    const initialPromptLine = initialPromptText ? `${initialPromptText}\n\n` : '';
    const effCgForKey = resolveEffectiveContextGuard(cfg.agy?.contextGuard, key);
    const carryoverLine = isFreshRotation
      ? buildCarryoverDigestV2(scopedSt, effCgForKey.carryoverMessages ?? 14, snapshotRecent)
      : '';
    const skipLegacyTimeSense = checkOwnerChat(key) && (reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm');
    const timeSenseLine = skipLegacyTimeSense
      ? ''
      : buildTimeSenseLine(
          scopedSt,
          thinShellActive ? { thinShell: true } : ((useDiet || onDemandActive) ? { compact: true } : undefined),
        );
    let ownerProactiveGuideLine = '';
    if (checkOwnerChat(key) && cfg.socialV2?.proactive?.ownerPrivateEnabled === true) {
      const schedule = getOwnerProactiveSchedule();
      const hasCustomGoodnight = (Array.isArray(st.unread) ? st.unread : []).slice(-4).some(
        (m) => m && !m.isSelf && containsGoodnightKeyword(m.plain || m.text, schedule?.goodnightKeywords),
      );
      if (intentSniff.needsOwnerControl || hasCustomGoodnight) {
        ownerProactiveGuideLine = buildOwnerProactiveToolGuide(schedule, ensureOwnerProactiveState(st));
      }
    }
    if (checkOwnerChat(key) && isPrivateSessionKey(key) && cfg.remoteTask?.enabled === true && cfg.remoteTask?.allowChatDispatch !== false) {
      const ownerRemoteCue = /(?:派活|交给\s*agy|让\s*agy|叫\s*agy|远程任务|后台跑|后台改|去工作区|帮我改代码|帮我修|推到|推送到|任务进度|任务跑完|取消.*任务|停掉.*任务|\bT\d+\b)/i.test(contextQuery);
      if (ownerRemoteCue) {
        ownerProactiveGuideLine += `【AGY 远程派活（主人私聊专属）】若主人明确要求将讨论好的任务交给 AGY 后台执行、续派、查状态或中止，可调用 qq_remote_task(key="${key}"${biliTokArg}, action="dispatch"|"status"|"cancel", task="整理后的完整目标与上下文", taskId?, fresh?, model?)；普通闲聊勿主动派活。\n\n`;
      }
    }
    const isReadOnlyFastTurn = Boolean(fastTagEnabled && turnRoPolicy.enforceTextReadOnly && !preSleepEnabled);
    const recallActionUnlocked = Boolean(intentSniff.needsReactionOrRecall && (v2ToolEnabled('recallMessage') || v2ToolEnabled('reactEmoji')) && (!turnRoPolicy.enforceActionGate || turnRoPolicy.allowedCategories?.includes('reactionOrRecall')));
    const recallActionHint = recallActionUnlocked
      ? `【撤回/贴表情已按需解锁】本轮已放行 qq_recall_message(key="${key}"${biliTokArg}, messageId="待撤回的自身消息ID：优先取触发消息的 quotedMessageId，或 recent 中 isSelf 消息的 messageId") 与 qq_react_emoji(key="${key}"${biliTokArg}, messageId, emojiId)；调完动作后同轮直接输出 <cat-reply seq="快照readThroughSeq">...</cat-reply> 或 <cat-silent seq="快照readThroughSeq"/> 收尾（常规发话仍走标签，勿调 qq_send_text）。\n\n`
      : '';
    const effectiveTokenLine = (isReadOnlyFastTurn
      ? (isCliProcessIdentityBound()
        ? `【目标会话】${key}${thinShellActive ? '' : '（本轮为免写工具极速直出回合，收尾请直接单轮输出 <cat-reply> / <cat-silent/> / <lookup/>。必要时可使用本轮已放行的辅助工具，本会话身份已由 CLI 绑定，传 key 并省略 token）'}\n\n`
        : `【目标会话】${key}${thinShellActive ? `（本轮工具 token="${st.agentToken}"）` : `（本轮已锁定发文字写工具，请单轮直出标签响应；调用本轮已放行的辅助工具时传 token="${st.agentToken}"）`}\n\n`)
      : tokenLine) + recallActionHint;
    const effectiveAffectionGuideLine = (fastTagEnabled && !preSleepEnabled && affectionGuideLine)
      ? '【好感度姿态(-20~100)】按画像关系分展现亲疏态度；若本轮对方明显暖心投缘(+1~+5)或无礼冒犯(-2~-8)，直接在 `<cat-reply affection="+2" target="对方昵称或QQ号" reason="简短原因">` 属性中附带（平淡日常无需填）。\n\n'
      : affectionGuideLine;
    const effPreSleepLine = (thinShellActive || directText || !useDiet)
      ? preSleepLine
      : (preSleepEnabled
        ? preSleepLine
        : (fastTagEnabled
          ? (turnRoPolicy.enforceTextReadOnly
            ? `【极速只读续聊】延续本会话上方协议，单轮直出 \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc}>...</cat-reply>\` / \`<cat-silent seq="快照readThroughSeq"/>\` / \`<lookup/>\`。\n\n`
            : `【极速续聊】延续本会话上方协议，优先单轮直出 \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc}>...</cat-reply>\` 或 \`<cat-silent seq="快照readThroughSeq"/>\`。\n\n`)
          : preSleepLine));
    const effLazyToolHintLine = (useDiet || directText || onDemandActive) ? '' : lazyToolHintLine;
    const effReplyLine = thinShellActive
      ? (allowReplyWaitNow ? replyLine : '')
      : (!directText && (!useDiet || allowReplyWaitNow || lastMsgUnfinished) ? replyLine : '');
    const effWakeLine = (useDiet || thinShellActive) ? '' : wakeLine;
    const effAffectionGuideLine = thinShellActive
      ? ''
      : (!useDiet ? effectiveAffectionGuideLine
        : fastTagEnabled && !preSleepEnabled && affectionGuideLine
          ? '明显暖心或冒犯时可用 <cat-reply affection="+2" target="对方QQ号" reason="简短原因">，日常不填。\n' : '');
    const deltaSnapshotActive = Boolean(useDiet && cfg.socialV2?.fastPath?.deltaSnapshot !== false && dietCursor);
    const allowAmbientOnDemand = !onDemandActive || isLifeDetailQuery;
    const scheduleKey = scheduleMeta?.slotText || scheduleLine;
    const ambientContextBlock = allowAmbientOnDemand ? companionLine + scheduleKey + groupStyleLine : groupStyleLine;
    const ambientContextSig = hashDietTextSig(ambientContextBlock);
    const crossGroupSig = hashDietTextSig(crossGroupLine);
    const loreSig = hashDietTextSig(rawLoreLine);
    const ambientSkipped = Boolean(
      deltaSnapshotActive && ambientContextSig && dietCursor.lastAmbientContextSig === ambientContextSig
      && (Number(dietCursor.ambientSkipStreak) || 0) < 3,
    );
    const crossGroupSkipped = Boolean(
      deltaSnapshotActive && crossGroupSig && dietCursor.lastCrossGroupSig === crossGroupSig
      && (Number(dietCursor.crossGroupSkipStreak) || 0) < 3,
    );
    const loreSkipped = Boolean(
      deltaSnapshotActive && loreSig && dietCursor.lastLoreSig === loreSig
      && (Number(dietCursor.loreSkipStreak) || 0) < 3,
    );
    if (dietMeta && typeof dietMeta === 'object') {
      dietMeta.ambientContextSig = ambientContextSig;
      dietMeta.crossGroupSig = crossGroupSig;
      dietMeta.loreSig = loreSig;
      dietMeta.ambientSkipped = ambientSkipped;
      dietMeta.crossGroupSkipped = crossGroupSkipped;
      dietMeta.loreSkipped = loreSkipped;
    }
    const effCompanionLine = (ambientSkipped || !allowAmbientOnDemand) ? '' : companionLine;
    const rawPendingExtPrompt = st.pendingExtExtraPrompt;
    st.pendingExtExtraPrompt = null;
    const rawExtPromptText = (!providerActive
      && rawPendingExtPrompt
      && typeof rawPendingExtPrompt.text === 'string'
      && rawPendingExtPrompt.text.trim()
      && (Date.now() - Number(rawPendingExtPrompt.at || 0)) < 60_000)
      ? rawPendingExtPrompt.text.trim().slice(0, 1200)
      : '';
    const extExtraPromptText = onDemandActive
      ? filterExtensionExtraPromptOnDemand(rawExtPromptText, contextQuery, { wakeReason: reason })
      : rawExtPromptText;
    const extExtraPromptLine = extExtraPromptText ? `${extExtraPromptText}\n\n` : '';
    const effScheduleLine = (ambientSkipped || !allowAmbientOnDemand) ? '' : scheduleLine;
    const effGroupStyleLine = ambientSkipped ? '' : groupStyleLine;
    const effCrossGroupLine = crossGroupSkipped ? '' : crossGroupLine;
    const loreLine = providerActive || loreSkipped ? '' : rawLoreLine;
    // 将固定不变的静态角色设定与行为契约严格置顶、易变秒级时间与未读状态后置，最大化免 CLI 云端 Prefix Cache 命中率
    const staticPrefixBlock = roleLine + identityLine + initialPromptLine + antiAiLine + chineseThinkingLine + proactiveLine + preSleepLine;
    const dynamicTurnBlock = effectiveTokenLine + providerMemLine + effAffectionGuideLine + ownerProactiveGuideLine + effSharedMemLine + memoryLine + effGroupStyleLine + effCrossGroupLine + effScheduleLine + effCompanionLine + extExtraPromptLine + effWakeLine + imageGenLine + refImageLine + ttsLine + reminderLine + musicLine + biliLine + localVideoLine + videoExtractLine + composerLine + effLazyToolHintLine + loreLine + effSqliteMemLine + episodeLine + stickerLine + kaomojiLine + qqFaceLine + carryoverLine + collectStickerHintLine + effReplyLine + participationLine + statusLine + suspectedMemeLine + timeSenseLine;
    const base = staticPrefixBlock + dynamicTurnBlock;
    const effBase = useDiet ? (roleLine + initialPromptLine + effPreSleepLine + dynamicTurnBlock) : base;
    const triggeredSeq = wakeReasonSeq(reason);
    const triggeredMsg = triggeredSeq ? findV2MessageBySeq(st, triggeredSeq) : null;
    const triggeredAgo = triggeredMsg ? describeAge(triggeredMsg.time, Date.now()) : '';
    const triggeredLine = triggeredAgo ? `（触发这条是 ${triggeredAgo} 前发的${triggeredMsg?.sender ? `，来自「${triggeredMsg.sender}」` : ''}，不是刚刚）` : '';
    let resultPrompt = '';
    if (reason === 'bootstrap') {
      if (!preSleepEnabled) {
        resultPrompt = `${effBase}【引导唤醒】你已接入 QQ 会话 ${key}（二代混合极速模式）。\n上方已给出你的角色设定与状态，下方已附带【本次消息快照】：若无需看图/查历史，可直接单轮输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（或调用 qq_send_message 带 throughSeq）一步完成回复与收尾；若无需回应，直接输出 <cat-silent seq="快照readThroughSeq"/>（或调用 qq_mark_read）结束回合。`;
      } else {
        resultPrompt = `${effBase}【引导唤醒】你已接入 QQ 会话 ${key}。\n当前是二代仿真模式：你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n请先调用 qq_get_prompt 查看角色、推荐值、可用工具和状态；有待回应的消息先按首回复节奏处理，最后才用 qq_set_wake_config 设置你希望如何被唤醒。`;
      }
    } else if (reason === 'timeout') {
      resultPrompt = `${effBase}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息，或继续设置新的唤醒条件。`;
    } else if (reason === 'replyCheck') {
      const checkTail = preSleepEnabled
        ? `先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察后再收尾。`
        : '直接调用 qq_mark_read(throughSeq) 一步收尾结束回合（严禁输出总结文字）。';
      resultPrompt = `${effBase}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n已有回复时直接处理；如果没人回你，不用硬补一句，${checkTail}`;
    } else if (reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm') {
      resultPrompt = buildOwnerProactiveOrAlarmPromptV2({
        key,
        reason,
        st: scopedSt,
        effBase,
        checkOwnerChat,
        getOwnerProactiveSchedule,
        ensureOwnerProactiveState,
        ownerProactiveScheduler,
        companionState: providerActive ? null : companionState,
        agyDailySchedule: providerActive ? null : agyDailySchedule,
        sqliteMemory: providerActive ? null : sqliteMemory,
        allowApprovedTopics: !providerActive && cfg.socialV2?.memoryV2?.enabled !== false,
        sqliteMemText,
        sharedMemLine,
        ownerCircContext,
      });
      if (reason === 'proactiveCheck' && isPrivateSessionKey(key) && !checkOwnerChat(key)) {
        const friendCfg = lookupFriendProactiveConfig(cfg, key);
        if (friendCfg?.remark) {
          resultPrompt += `\n【对该好友的主动搭话备注】${friendCfg.remark}`;
        }
      }
    } else if (reason === 'poke') {
      resultPrompt = `${effBase}【唤醒】${key}\n原因：有人拍了一拍（可能拍了你，也可能拍了别人）。\n先看未读/最近消息里的 [拍一拍] 事件：如果是拍你，可以自然回应一句（想顺手拍回去可直接在标签加 poke="对方QQ号或昵称"，如 <cat-reply seq="快照readThroughSeq" poke="对方昵称">回应内容</cat-reply>，或只回拍不说话 <cat-silent seq="快照readThroughSeq" poke="对方昵称"/>，也可调 qq_send_poke(key, targetUserId, throughSeq)）；如果是拍别人，觉得有趣也可以接梗。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。不想接就直接 <cat-silent seq="快照readThroughSeq"/> 安静收尾。`;
    } else if (reason === 'group_increase') {
      const giFinish = (fastTagEnabled && turnRoPolicy.enforceTextReadOnly)
        ? '直接输出 <cat-reply seq="快照readThroughSeq">欢迎内容</cat-reply>；若群里冷场或不想插话，输出 <cat-silent seq="快照readThroughSeq"/> 收尾。'
        : '用符合人设的简短语气欢迎一下新人（并用 throughSeq 一步收尾）；若群里刚好冷场或不想插话，也可 qq_mark_read 或 <cat-silent seq="快照readThroughSeq"/> 收尾。';
      resultPrompt = `${effBase}【唤醒】${key}\n原因：有新成员加入群聊。\n查看未读消息里的 [新人入群] 事件，${giFinish}`;
    } else if (reason === 'fact_check' || reason === 'fact_check_auto') {
      const pendingFc = pendingFactCheckByKey.get(key);
      const recentUnread = Array.isArray(st.unread) ? st.unread.slice(-5) : [];
      const recentFwdIds = [...new Set(recentUnread.flatMap((m) => (Array.isArray(m?.forwardIds) ? m.forwardIds : [])))];
      const recentHasMedia = recentUnread.some((m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0));
      const isFcAuto = reason === 'fact_check_auto';
      let directiveText = pendingFc?.directive || buildFactCheckDirective({
        mode: isFcAuto ? 'auto' : 'manual',
        sender: '群友',
        hasForward: recentFwdIds.length > 0,
        forwardIds: recentFwdIds,
        hasMedia: recentHasMedia,
        enforceTextReadOnly: Boolean(turnRoPolicy.enforceTextReadOnly),
        fastTagEnabled: Boolean(fastTagEnabled),
      });
      if (pendingFc?.directive && turnRoPolicy.enforceTextReadOnly) {
        directiveText = directiveText
          .replace(/4\.\s*(?:反杠精铁律|主动求真收尾)[^\n]*/, isFcAuto
            ? '4. 反杠精铁律（零写安全省流模式）：当前为自动静默嗅探且禁止调用 qq_send_message / qq_mark_read——只有在查证后确凿属于「❌ 谣言 / ⚠️ 夸大/断章取义 / 🕒 旧闻翻炒」时才输出 `<cat-reply seq="快照readThroughSeq">辟谣内容</cat-reply>`；若内容属实或暂无定论，直接输出 `<cat-silent seq="快照readThroughSeq"/>` 闭嘴潜水！'
            : '4. 主动求真收尾（零写安全省流模式）：无论属于五档中的哪一档，查证后都直接输出 `<cat-reply seq="快照readThroughSeq">求真答复</cat-reply>` 给出清晰答复（严禁调用 qq_send_message）。');
      }
      resultPrompt = `${effBase}【唤醒 · 基米求真任务】${key}\n原因：${reason}\n${directiveText}`;
    } else if (reason === 'idiom_analyze') {
      const pendingIdiom = pendingIdiomByKey?.get(key);
      if (pendingIdiom) pendingIdiomByKey.delete(key);
      const isFresh = pendingIdiom && (Date.now() - (pendingIdiom.at || 0) <= 120_000);
      const directiveText = isFresh
        ? pendingIdiom.directive
        : '请查看未读消息里的成语查询请求，核实准确拼音、含义与一条现代样句后，按纯文本「📖 成语（拼音） / 【释义】 / 【样句】」格式简洁回复。';
      const finishTip = (fastTagEnabled && turnRoPolicy.enforceTextReadOnly)
        ? '完成后请直接输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（若需先联网核实，调用 web_search 后再输出标签，严禁调用 qq_send_message）。'
        : (fastTagEnabled
          ? '完成后请直接单轮输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（若需先联网核实，调用 web_search 后再回复；已调 qq_send_message 收尾则仅输出单个句号「。」）。'
          : '请调用 qq_send_message 带上 throughSeq 回复并完成收尾，结束后仅输出单个句号「。」。');
      resultPrompt = `${effBase}【唤醒 · 成语解析任务】${key}\n原因：idiom_analyze\n${directiveText}\n${finishTip}`;
    } else if (/^(?:ncmSoloOpen|ncm_solo_open)\b/i.test(reason)) {
      const ev = pendingNcmEventByKey.get(key) || null;
      pendingNcmEventByKey.delete(key);
      const bjFmt = (ts) => (ts ? new Date(Number(ts) + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19) : '未知');
      const trackFact = ev?.track?.title ? `；本机当前曲目：《${ev.track.title}》${ev.track.artist ? ` - ${ev.track.artist}` : ''}` : '';
      resultPrompt = `${effBase}【唤醒 · 网易云客观事件】${key}\n客观事实：当前北京时间 ${bjFmt(Date.now())}；上次与主人聊天时间 ${st.lastIncomingAt ? bjFmt(st.lastIncomingAt) : '无近期记录'}；主人刚刚于北京时间 ${bjFmt(ev?.openedAt || Date.now())} 打开了本机网易云音乐客户端（当前尚未在一起听房间中${trackFact}）。\n请结合当前作息时段、上次聊天语境（例如是否刚说过晚安或正在忙碌）以及你的人设自主决定是否主动发消息（或调用 ncm_room_join(${ncmToolArgs}) 创建一起听房间邀请主人）；若判断不宜打扰，直接仅输出单个句号「。」安静结束本轮。`;
    } else if (/^(?:ncmTrackChange|ncm_track_change|ncmInviteAuto|ncm_invite_auto)\b/i.test(reason)) {
      const ev = pendingNcmEventByKey.get(key) || null;
      pendingNcmEventByKey.delete(key);
      const rm = ev?.room || ncmTogether.getState()?.room || {};
      const card = ev?.cachedCard || (rm.songId ? ncmTogether.getSongCard(rm.songId) : null);
      const cacheGuide = card
        ? `该曲目已命中 Song ID(${rm.songId}) 永久听感卡片缓存（曲风：${card.style || '未知'}；氛围：${card.mood || '未知'}；摘要：${card.summary || card.highlights || '已缓存'}），无需再拉取音频（0 音频消耗），可直接用 ncm_room_status(${ncmToolArgs}) / ncm_get_lyrics(${ncmToolArgs}) 看当前秒数歌词并决定是否和主人聊两句。`
        : `该曲目 Song ID(${rm.songId || '未知'}) 尚未缓存听感卡片，可调用 ncm_analyze_track(songId="${rm.songId || ''}", ${ncmToolArgs}) 拉取收听音频并用 read_file 原生收听，随后调用 ncm_analyze_track(action="save_card", songId="${rm.songId || ''}", card=听感卡片, ${ncmToolArgs}) 永久保存卡片。`;
      resultPrompt = `${effBase}【唤醒 · 网易云一起听切歌同步】${key}\n当前房间正在播放：《${rm.name || '未知曲目'}》 - ${rm.artist || '未知歌手'}（Song ID: ${rm.songId || '未知'}）。\n${cacheGuide}\n你有真正想分享的听感再自然发消息；若只想安静陪听不打断，直接仅输出单个句号「。」结束本轮。`;
    } else if (directText) {
      resultPrompt = `${effBase}【${useDiet ? '续聊唤醒' : '唤醒'}】${key}（${reason}）${triggeredLine}\n按角色决定是否参与。发言用 <cat-reply seq="${directSeq}">回复</cat-reply>（多条用 ||，仅回复旧消息加 reply="messageId"${stickerGate.allowed ? '，配表情可加 sticker="表情ID"' : ''}），不回应则用 <cat-silent seq="${directSeq}"/>。需要实际操作时按授权调用工具。`;
    } else if (useDiet && !preSleepEnabled && fastTagEnabled) {
      resultPrompt = `${effBase}【续聊唤醒】${key}（${reason}）${triggeredLine}\n处理下方增量消息并单轮直出 <cat-reply seq="快照readThroughSeq">回复</cat-reply>（多气泡 ||）或 <cat-silent seq="快照readThroughSeq"/>；仅指向非最新消息时传 reply。`;
    } else {
      const finishGuide = preSleepEnabled
        ? '决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。'
        : (fastTagEnabled
          ? '无需调用看图/查询工具时，请直接单轮输出 <cat-reply seq="快照readThroughSeq">你的回复</cat-reply>（多气泡用 || 分隔）或 <cat-silent seq="快照readThroughSeq"/> 零工具往返秒回；若已调 qq_send_message / qq_mark_read 收尾，则仅输出单个句号「。」结束本轮（勿重复发或写总结）。'
          : '发言请优先用 qq_send_message 带上 throughSeq 一步完成收尾；不发言直接调 qq_mark_read(throughSeq) 结束回合，结束后请仅输出单个句号「。」结束本轮（不要输出任何总结文字）。');
      resultPrompt = `${effBase}【唤醒】${key}\n原因：${reason}${triggeredLine}\n【行动前】先看下方【本次消息快照】：有没有人直接找你？你有没有真正想说的？\n【引用：只在必要时用】只有指向非最新消息时才传 replyToMessageId，其他情况不要引用。\n${finishGuide}`;
    }
    const isOrdinaryChatWake = !isTimerWakeReason(reason)
      && reason !== 'poke'
      && reason !== 'group_increase'
      && reason !== 'fact_check'
      && reason !== 'fact_check_auto'
      && reason !== 'idiom_analyze';
    if (isOrdinaryChatWake) {
      let speakerAffection = 20;
      if (!providerActive && lastIncomingMsg && cfg.socialV2?.memoryV2?.enabled !== false && typeof sqliteMemory?.getMemberAffinity === 'function') {
        try {
          const parsedAffKey = parsePlatformKey(key);
          const gid = parsedAffKey?.kind === 'group' ? parsedAffKey.id : 'private';
          const uid = parsedAffKey?.kind === 'private' ? parsedAffKey.id : String(lastIncomingMsg.userId || '');
          if (uid) speakerAffection = sqliteMemory.getMemberAffinity(key.startsWith('wechat:') ? 'wechat:'+gid : gid, uid);
        } catch {}
      }
      const microTactic = evaluateTurnMicroTactic({
        latestText: lastIncomingMsg ? String(lastIncomingMsg.plain || lastIncomingMsg.text || '') : '',
        recentHumanTexts: recentHumanLines,
        isGroup: isGroupSessionKey(key),
        affectionScore: speakerAffection,
      });
      if (microTactic.line) {
        resultPrompt += `\n${microTactic.line}`;
      }
      const recentSelfReplies = (Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])
        .filter((m) => m && m.isSelf)
        .slice(-5)
        .map((m) => String(m.plain || m.text || ''));
      const fullRoleForAnchor = providerActive ? '' : rolePick.full
        ? rolePick.text
        : (typeof roleForWake === 'function' ? (roleForWake(key, { forceFull: true, readOnly: true })?.text || '') : '');
      const tailAnchor = providerActive ? '' : buildTailPersonaAnchor({
        roleName: activeRole,
        roleText: fullRoleForAnchor,
        latestQuery: contextQuery,
        recentSelfReplies,
        turnCount: Number(st.wakeConfig?.wakeCount) || 0,
      });
      if (tailAnchor) {
        resultPrompt += tailAnchor;
      }
    }
    if (resultPrompt.length > maxPromptChars) {
      return trimOverBudgetWakePromptV2({
        resultPrompt,
        effBase,
        maxPromptChars,
        useDiet,
        identityLine,
        antiAiLine,
        effectiveTokenLine,
        effPreSleepLine,
        imageGenLine,
        refImageLine,
        turnRefs,
        hasCodexOrApi,
        v2ToolEnabled,
        episodeLine,
        roleLine,
        optionalSections: [ttsLine, reminderLine, musicLine, biliLine, localVideoLine, videoExtractLine, qqFaceLine, initialPromptLine, effReplyLine, carryoverLine, loreLine, effSqliteMemLine, effSharedMemLine, timeSenseLine],
        dietMeta,
        auditSections,
      });
    }
    if (auditSections && typeof auditSections === 'object') {
      const effIdentityLine = useDiet ? '' : identityLine;
      const effAntiAiLine = useDiet ? '' : antiAiLine;
      const effProactiveLine = useDiet ? '' : proactiveLine;
      const tailLen = Math.max(0, resultPrompt.length - effBase.length);
      const guideParts = effIdentityLine + effectiveTokenLine + initialPromptLine + effAntiAiLine + effProactiveLine + imageGenLine + effReplyLine + statusLine + effWakeLine + participationLine + effPreSleepLine + timeSenseLine + resultPrompt.slice(resultPrompt.length - tailLen);
      auditSections.role = roleLine;
      auditSections.sqliteMemory = providerActive ? providerMemLine : effSqliteMemLine;
      auditSections.sharedMemory = effSharedMemLine;
      auditSections.legacyMemory = memoryLine + effCrossGroupLine + carryoverLine;
      auditSections.stickers = stickerLine + collectStickerHintLine;
      auditSections.systemGuide = guideParts;
    }
    return resultPrompt;
  }

  async function sendWakePromptV2(key, reason, scheduledAt = 0, retry = null, prepTicket = null, triggerSeqArg = 0) {
    const wakeAt = Date.now();
    const canWake = () => cfg.socialV2?.enabled !== false && !socialV2.paused
      && (typeof getCurrentMode === 'function' ? getCurrentMode() : (typeof currentMode !== 'undefined' ? currentMode : 'chat')) === 'reserved2';
    if (!canWake()) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    if (isGroupMutedNow(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过唤醒 ${key}（${reason}）：该群当前处于禁言退避期`);
      return;
    }
    if ((reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm')
      && !proactiveTargetEnabled(key)
      && !(checkOwnerChat(key) && ensureOwnerProactiveState(getSocialV2State(key))?.forceTestWake)) {
      if (checkOwnerChat(key)) {
        const stOwner = socialV2.conversations.get(key);
        const opOwner = stOwner ? ensureOwnerProactiveState(stOwner) : null;
        if (opOwner) {
          opOwner.pendingProactiveTurn = false;
          opOwner.pendingProactiveTierLabel = '';
        }
      }
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    const st = getSocialV2State(key);
    if (!isTimerWakeReason(reason) && String(reason ?? '').split(':')[0] !== 'poke' && !(Array.isArray(st.unread) && st.unread.length > 0)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过空唤醒 ${key}（${reason}）：当前无未读消息 (unreadCount=0)`);
      return;
    }
    st.pendingExtExtraPrompt = null;
    let replyDelivery;
    if (extensionManager) {
      const trigger = reason === 'poke' ? capturePokeTrigger(st, retry?.triggerSeq || triggerSeqArg) : null;
      const recentUserText = (Array.isArray(st.unread) ? st.unread : [])
        .filter((m) => m && !m.isSelf)
        .slice(-3)
        .map((m) => String(m.plain || m.text || '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 300);
      const ownerWake = Boolean(typeof checkOwnerChat === 'function' && checkOwnerChat(key));
      const profile = ownerWake && cfg.socialV2?.memoryV2?.enabled !== false && !ownerContext?.isTargetKey?.(key)
        ? sqliteMemory?.growth?.snapshot(key, Date.now(), st.unread?.findLast(m => m && !m.isSelf)?.time) : null;
      let heartSnapshot = null;
      if (profile?.enabled && profile.linked) {
        const snap = companionState?.getSnapshot?.();
        const m = snap?.config?.moodEnabled === false ? null : snap?.mood;
        heartSnapshot = { ...profile, samples: m ? profile.samples : [], mood: m ? { name: m.label, v: m.valence, energy: m.arousal } : null,
          sleeping: Boolean(st.ownerProactive?.isSleeping || snap?.circadian?.phase === 'sleeping') };
      }
      const replySource = !retry && ownerWake && !ownerContext?.isTargetKey?.(key)
        ? ownerReplySource(key, st, isOwnerQqSessionKey?.(key)) : null;
      const livePort = Number(cfg?.consolePort || cfg?.port) || 3847;
      let voiceDelivery = null;
      if (key && !/^wechat:/i.test(String(key))) {
        try {
          const issued = createExtensionVoiceDeliveryTicket({ sessionKey: key, extensionId: 'wake_hook' });
          voiceDelivery = {
            callbackUrl: `http://127.0.0.1:${livePort}/api/socialV2/ext-deliver-voice`,
            deliveryTicket: issued.ticket,
            expiresAt: issued.expiresAt,
          };
        } catch {}
      }
      const wakeHook = await extensionManager.runHook('onBeforeWake', {
        sessionKey: key, reason, unreadCount: Array.isArray(st.unread) ? st.unread.length : 0,
        isOwnerSession: ownerWake, recentUserText,
        channelMessage: recentUserText ? channelMessage(key, recentUserText, 'recent') : null,
        ...(voiceDelivery ? { voiceDelivery } : {}),
      }, { heartSnapshot, replySource });
      if (replySource && typeof wakeHook?.replyDelivery === 'function') {
        replyDelivery = { source: replySource, deliver: wakeHook.replyDelivery };
      }
      if (wakeHook?.skip) {
        // 跳过模型唤醒和执行扩展动作是两个结果。失败保留未读，不自动重发或转交大模型。
        const requested = reason === 'poke' && wakeHook?.pokeBack === true;
        const canPokeBack = () => canWake() && isSessionAllowedInCurrentMode(key) && !isGroupMutedNow(key) && getSocialV2State(key) === st;
        const poked = requested && await executeControlledPokeBackV2({
          key, st, trigger, cfg, canPokeBack, v2ToolEnabled, getBotForKey, captureSendGuard, botPermissions, saveSocialV2State, log,
        });
        rollbackFactCheckAutoCooldown(key, reason);
        log(`[extensions] 扩展钩子跳过唤醒 ${key}（${reason}）${requested && !poked ? '，回戳未完成' : ''}`);
        return;
      }
      const mergedExtra = mergeBuiltinHeartExtraPrompts({ stateDir: STATE_DIR, log, key, ownerWake, isPrivate: isPrivateSessionKey(key), isTargetKey: Boolean(ownerContext?.isTargetKey?.(key)), reason, unreadCount: Array.isArray(st.unread) ? st.unread.length : 0, recentUserText, heartSnapshot, extraPrompts: wakeHook?.extraPrompts });
      if (mergedExtra) st.pendingExtExtraPrompt = { text: mergedExtra, at: Date.now() };
    }
    if (isConversationBusyV2(key, st)) {
      queueBusyWakeV2(key, st, reason, scheduledAt);
      return;
    }
    const now = Date.now();
    const { waitMs, isDirectWake } = wakeRateLimitV2(key, reason, st, now);
    if (waitMs) {
      if (!st.rateLimitRetryTimer) {
        const triggerSeq = retry?.triggerSeq ?? st.unread?.findLast(msg => msg && !msg.isSelf && msg.receivedAt <= scheduledAt)?.seq;
        st.rateLimitRetryTimer = setTimeout(() => {
          st.rateLimitRetryTimer = null;
          if (!isTimerWakeReason(reason) && !isDirectedWakeReason(reason) && !(Array.isArray(st.unread) && st.unread.length > 0)) {
            log(`[reserved2] 限频重试前发现未读已清空，跳过 ${key}（${reason}）`);
            return;
          }
          void sendWakePromptV2(key, reason, scheduledAt, {
            triggerSeq, firstWakeAt: retry?.firstWakeAt ?? wakeAt,
            count: (retry?.count ?? 0) + 1,
          }).catch((error) => log(`[reserved2] 限频重试唤醒异常 ${key}:`, error?.message ?? error));
        }, waitMs);
        st.rateLimitRetryTimer.unref?.();
      }
      log(`[reserved2] ${isDirectWake ? '直接点名唤醒触发防轰炸上限' : '常规唤醒频率超限（直接 @/引用仍可唤醒）'}，${Math.round(waitMs / 1000)}s 后重试 ${key}（${reason}）`);
      return;
    }
    if (st.rateLimitRetryTimer) {
      clearTimeout(st.rateLimitRetryTimer);
      st.rateLimitRetryTimer = null;
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    cancelReplyCheckV2(key);
    const wakeTime = now;
    st.wakeTimes.push(wakeTime);
    if (st.wakeTimes.length > 200) st.wakeTimes = st.wakeTimes.slice(-200);
    const prevSleepUntil = st.wakeConfig.sleepUntil;
    const hadFiniteSleep = !st.wakeConfig.infinite && !!prevSleepUntil && Number.isFinite(Date.parse(prevSleepUntil));
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.wakeConfig.sleepUntil = null;
    st.wakeConfig.lastWakeAt = now;
    st.wakeConfig.wakeCount = (st.wakeConfig.wakeCount || 0) + 1;
    st.lastWakeReason = reason;
    saveSocialV2State({ key });
    const promptText = '';
    log(`[reserved2] 唤醒 ${key}（${reason}）`);
    const rollbackWakeTime = () => {
      const idx = st.wakeTimes.lastIndexOf(wakeTime);
      if (idx >= 0) st.wakeTimes.splice(idx, 1);
      saveSocialV2State({ key });
    };
    try {
      pendingWakeKeys.add(key);
      armPendingWakeLease(key);
      const effectiveTriggerSeq = Number(retry?.triggerSeq || triggerSeqArg
        || (typeof wakeReasonSeq === 'function' ? wakeReasonSeq(reason) : 0)) || 0;
      const result = await deliverPrompt(key, promptText, {
        wakeReason: reason,
        ...(replyDelivery ? { replyDelivery } : {}),
        scheduledAt,
        wakeAt,
        retry,
        prepTicket,
        ...(effectiveTriggerSeq > 0 ? { triggerSeq: effectiveTriggerSeq } : {}),
      });
      const restoreFiniteSleep = () => {
        if (hadFiniteSleep) {
          st.wakeConfig.sleepUntil = prevSleepUntil;
          st.wakeConfig.infinite = false;
          saveSocialV2State({ key });
          setupSleepTimerV2(key);
        }
      };
      if (result && (result.ok === false || result.skipped === true)) {
        pendingWakeKeys.delete(key);
        disarmPendingWakeLease(key);
        rollbackWakeTime();
        rollbackFactCheckAutoCooldown(key, reason);
        restoreFiniteSleep();
        log(`[reserved2] 唤醒${result.skipped ? '已跳过' : '投递被拒'} ${key}: ${result.error || 'skipped'}`);
      } else if (result && result.queued === true) {
        log(`[reserved2] 唤醒已入队 ${key}（${reason}），等待推理引擎就绪后补投`);
      } else {
        clearPendingFactCheckCooldown(key, reason);
      }
    } catch (error) {
      pendingWakeKeys.delete(key);
      disarmPendingWakeLease(key);
      rollbackWakeTime();
      rollbackFactCheckAutoCooldown(key, reason);
      if (hadFiniteSleep) {
        st.wakeConfig.sleepUntil = prevSleepUntil;
        st.wakeConfig.infinite = false;
        saveSocialV2State({ key });
        setupSleepTimerV2(key);
      }
      log(`[reserved2] 唤醒投递失败 ${key}: ${error?.message ?? error}`);
    }
  }


  schedulerRuntime = createWakeSchedulerRuntime({
    TURN_BUSY_LEASE_MS,
    ACTIVE_WAIT_LEASE_MS,
    cfg,
    socialV2,
    sqliteMemory,
    semanticAux,
    stickerVectorIndex,
    extensionManager,
    ownerProactiveScheduler,
    lorebookManager,
    activeWaits,
    pendingWakeKeys,
    wakeConfigUpdatedKeys,
    markReadCalledKeys,
    wakeConfigMissCount,
    messageMediaStore,
    promptQueues,
    v2TurnStartAt,
    collectors,
    turnLeaseNoted,
    getState,
    getCurrentMode,
    getStickerEntries,
    getBotForKey,
    canonicalV2Key,
    checkOwnerChat,
    isOwnerQqSessionKey,
    isOwnerPrivateSessionKey,
    getOwnerInteropContext,
    getSocialV2State,
    saveSocialV2State,
    resolveSessionWakeOverrideV2,
    resolveSessionRole,
    extractContextQueryV2,
    getVisibleStickerEntries,
    rollbackFactCheckAutoCooldown,
    isSessionAllowedInCurrentMode,
    isGroupMutedNow,
    clearAllPendingWakeLeases,
    ensureWakeableV2,
    isIdleAgyGroup,
    prewarmSessionForWake,
    ownerContext,
    prewarmWakeTransport, prewarmWakeInputs,
    scheduleOwnerProactiveV2,
    clearOwnerAlarmTimers,
    wakeRateLimitV2,
    sendWakePromptV2,
    log,
  });

  return {
    WAKE_PRIORITY,
    appendSocialV2Message,
    appendSocialV2Poke,
    evaluateWakeTriggerV2,
    buildV2TargetTokenHeader,
    compressPrivateSessionSummaryV2: schedulerRuntime.compressPrivateSessionSummaryV2,
    buildCarryoverDigestV2, buildWakePromptV2, buildWakeReminderPromptV2, sendWakePromptV2,
    wakePriorityV2, isDirectedWakeReason, isTimerWakeReason,
    prebuildWakePromptBundleV2: schedulerRuntime.prebuildWakePromptBundleV2,
    getSpeculativePrebuildStats: schedulerRuntime.getSpeculativePrebuildStats,
    cancelReplyCheckV2: schedulerRuntime.cancelReplyCheckV2,
    scheduleReplyCheckV2: schedulerRuntime.scheduleReplyCheckV2,
    busyReasonV2: schedulerRuntime.busyReasonV2,
    isConversationBusyV2: schedulerRuntime.isConversationBusyV2,
    armPendingWakeTimerV2: schedulerRuntime.armPendingWakeTimerV2,
    resolveEffectiveMergeWaitMsV2: schedulerRuntime.resolveEffectiveMergeWaitMsV2,
    extendPendingMessageMergeV2: schedulerRuntime.extendPendingMessageMergeV2,
    scheduleWakeV2: schedulerRuntime.scheduleWakeV2,
    replayPendingWakeReasonsV2: schedulerRuntime.replayPendingWakeReasonsV2,
    setupSleepTimerV2: schedulerRuntime.setupSleepTimerV2,
    cancelProactiveCheckV2: schedulerRuntime.cancelProactiveCheckV2,
    isGroupInProactiveSelection: schedulerRuntime.isGroupInProactiveSelection,
    proactiveTargetEnabled: schedulerRuntime.proactiveTargetEnabled,
    syncProactiveTimersV2: schedulerRuntime.syncProactiveTimersV2,
    getOwnerProactiveSchedule: schedulerRuntime.getOwnerProactiveSchedule,
    scheduleProactiveCheckV2: schedulerRuntime.scheduleProactiveCheckV2,
    runFriendProactiveCheckNowV2: schedulerRuntime.runFriendProactiveCheckNowV2,
    clearSocialV2Timers: schedulerRuntime.clearSocialV2Timers,
    clearAllSocialV2Timers: schedulerRuntime.clearAllSocialV2Timers,
  };
}
