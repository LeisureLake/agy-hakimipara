import { fallbackChannel } from '../runtime-error-telemetry.js';
import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import {
  DEFAULT_PUNCT_FAST_WAIT_MS,
  DIRECT_CALLOUT_WAKE_REASON_RE,
  canShortenQuestionWindow,
  computeMessageMergeDelay,
  createUserCadenceLearner,
  normalizeMessageMergeConfig,
  resolveExistingWakeUpdate,
  resolvePrivateFastMergeWaitMs,
  resolveSmartDirectMergeWaitMs,
  shouldApplyMessageMerge,
} from '../message-merge.js';
import { boundedTimerDelay } from './bootstrap-fs-and-lock.js';
import {
  WAKE_PRIORITY as schedulerPriority,
  wakePriorityV2 as schedulerWakePriority,
  isDirectedWakeReason,
  recordCatchReplyParticipant,
  evaluateCatchReplyFollowup,
  isTimerWakeReason,
  capturePokeTrigger,
  executeControlledPokeBackV2,
  buildWakeCrossSessionMemoryBlock,
  buildOwnerProactiveOrAlarmPromptV2,
  trimOverBudgetWakePromptV2,
} from './wake-scheduler-helpers.js';
import { resolveSchedulerPorts } from './v5-scheduler-contracts.js';
import { createBusyChecks, createSpeculativePrompts } from './v5-scheduler-prebuild.js';
import { createReplyTimers, createPendingTimer, createMergePreparation } from './v5-scheduler-timers.js';
import { createProactiveTimer, createFriendProactive, createTimerCleanup } from './v5-scheduler-proactive.js';
export { createWakeTriggerAndDigestHelpers } from './v5-scheduler-trigger.js';
export {
  schedulerPriority as WAKE_PRIORITY,
  schedulerWakePriority as wakePriorityV2,
  isDirectedWakeReason,
  recordCatchReplyParticipant,
  evaluateCatchReplyFollowup,
  isTimerWakeReason,
  capturePokeTrigger,
  executeControlledPokeBackV2,
  buildWakeCrossSessionMemoryBlock,
  buildOwnerProactiveOrAlarmPromptV2,
  trimOverBudgetWakePromptV2,
};
const WAKE_PRIORITY = {
  bootstrap: 120,
  admin: 120,
  reminder: 110,
  private: 100,
  fact_check: 95,
  idiom_analyze: 95,
  trpg_crit: 95,
  tabletop_host: 95,
  atMention: 90,
  fact_check_auto: 90,
  direct: 85,
  question: 80,
  speaker: 75,
  nameMention: 70,
  group_increase: 65,
  keyword: 60,
  anyMessage: 50,
  replyCheck: 40,
  ncmInviteAuto: 35,
  ncm_invite_auto: 35,
  timeout: 30,
  ownerEventAlarm: 28,
  ncmSoloOpen: 27,
  ncm_solo_open: 27,
  ownerMorningAlarm: 25,
  ncmTrackChange: 22,
  ncm_track_change: 22,
  proactiveCheck: 20,
};
Object.freeze(WAKE_PRIORITY);
function wakePriorityV2(reason) {
  const base = String(reason ?? '').split(':')[0];
  return WAKE_PRIORITY[base] ?? 0;
}
function latestIncomingV2(st) {
  const incoming = (msg) => msg && !msg.isSelf;
  return st?.unread?.findLast(incoming) ?? st?.recentMessages?.findLast(incoming);
}
function isCalloutV2(reason) {
  const directCalloutRe = typeof DIRECT_CALLOUT_WAKE_REASON_RE !== 'undefined' ? DIRECT_CALLOUT_WAKE_REASON_RE : /^(?:atMention|nameMention|poke|direct)\b/i;
  return directCalloutRe.test(String(reason || '').trim());
}
function unrelatedGroupReply(st, latest) {
  return Boolean(st.pendingDirectSender && latest?.userId != null && String(latest.userId) !== st.pendingDirectSender);
}
function newCadence() {
  return typeof createUserCadenceLearner === 'function'
    ? createUserCadenceLearner({ maxUsers: 512 })
    : { observe: () => {}, getHint: () => ({ style: 'unknown' }) };
}
function standaloneQueueScope() {
  return {
    cfg,
    log,
    rollbackFactCheckAutoCooldown,
    busyReasonV2,
    socialV2,
    isSessionAllowedInCurrentMode,
    getSocialV2State,
    isConversationBusyV2,
    cancelReplyCheckV2,
    scheduleReplyCheckV2,
    armPendingWakeTimerV2,
    prewarmSessionForWake: typeof prewarmSessionForWake === 'function' ? prewarmSessionForWake : undefined,
    userCadenceLearner: newCadence(),
  };
}
function triggerDebouncePrewarmV2(scope, key) {
  const { cfg, prewarmSessionForWake } = scope;
  if (typeof prewarmSessionForWake !== 'function') return;
  if (cfg.socialV2?.fastPath?.debouncePrewarm === false) return;
  try {
    const res = prewarmSessionForWake(key);
    if (res && typeof res.catch === 'function')
      res.catch((cause) => fallbackChannel.publish('bridge.wake-scheduler-runtime:fallback:triggerDebouncePrewarmV2', cause));
  } catch (cause) {
    fallbackChannel.publish('bridge.wake-scheduler-runtime:fallback:triggerDebouncePrewarmV2.prewarmSessionForWake', cause);
  }
}
// Standalone scheduler consumers can supply only the basic merge policy.
function isPrivateWakeKey(key) {
  return typeof isPrivateSessionKey === 'function' ? isPrivateSessionKey(key) : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
}
function unfinishedWakeText(text) {
  return typeof looksLikeUnfinished === 'function' && looksLikeUnfinished(text);
}
function resolveEffectiveMergeWaitMsV2(
  { cfg, userCadenceLearner },
  key,
  mergeCfg,
  { reason = '', lastMessageText = '', directBatchMs = 500, cadence = null } = {},
) {
  const isPriv = isPrivateWakeKey(key);
  const punctFastEnabled = cfg.socialV2?.fastPath?.punctFastDebounce !== false;
  const adaptiveQuestions = cfg.socialV2?.fastPath?.enabled !== false && cfg.socialV2?.fastPath?.adaptiveQuestions !== false;
  const smartMergeEnabled = punctFastEnabled && cfg.socialV2?.fastPath?.enabled !== false && cfg.socialV2?.fastPath?.smartMergeCadence === true;
  const latestMsg = cadence ? latestIncomingV2(cadence) : undefined;
  function observeCadence() {
    let cadenceStyle = 'unknown';
    if (smartMergeEnabled && latestMsg?.userId && !latestMsg.isSelf && !latestMsg.recalled && latestMsg.receivedAt && latestMsg.receivedAt > 0) {
      const sender = JSON.stringify([key, String(latestMsg.userId)]);
      userCadenceLearner.observe(sender, latestMsg.receivedAt);
      cadenceStyle = userCadenceLearner.getHint(sender).style;
    }
    return cadenceStyle;
  }
  const cadenceStyle = observeCadence();
  const hasMedia = Boolean(latestMsg?.hasMedia || latestMsg?.media?.length);
  const isBurstContinuation = Boolean((cadence?.unread?.length || 0) >= 2);
  const rawPunctFast = Number(cfg.socialV2?.wake?.punctFastWaitMs);
  const adaptiveMerge = !Number.isFinite(rawPunctFast) && cfg.socialV2?.fastPath?.adaptiveMerge !== false;
  const accelerateQuestions = Boolean(
    latestMsg &&
    cadence?.unread?.length === 1 &&
    !latestMsg.hasForward &&
    !latestMsg.forwardIds?.length &&
    !latestMsg.recalled &&
    !latestMsg.isSelf &&
    adaptiveMerge,
  );
  const defaultPunctMs = typeof DEFAULT_PUNCT_FAST_WAIT_MS === 'number' ? DEFAULT_PUNCT_FAST_WAIT_MS : 220;
  let punctFastMs = punctFastEnabled
    ? Math.min(2000, Math.max(50, Math.round(Number.isFinite(rawPunctFast) && rawPunctFast > 0 ? rawPunctFast : defaultPunctMs)))
    : 0;
  if (
    cadence &&
    adaptiveMerge &&
    punctFastMs > 150 &&
    adaptiveQuestions &&
    (isPriv ? reason === 'private' : isCalloutV2(reason)) &&
    canShortenQuestionWindow(cadence.recentMessages, latestMsg)
  ) {
    punctFastMs = 150;
  }
  if (!isPriv && String(reason || '').trim() === 'direct:followup') {
    return Math.min(mergeCfg.waitMs, Math.max(directBatchMs, 1500));
  }
  const shared = {
    lastMessageText,
    mergeWaitMs: mergeCfg.waitMs,
    punctFastMs,
    adaptiveQuestions,
    accelerateQuestions,
    smartMerge: smartMergeEnabled,
    hasMedia,
    isBurstContinuation,
    cadenceStyle,
  };
  if (!isPriv) {
    if (typeof resolveSmartDirectMergeWaitMs === 'function') {
      return resolveSmartDirectMergeWaitMs({ ...shared, isGroup: true, reason, directBatchMs });
    }
    const direct = /^(?:atMention|nameMention|poke|direct)\b/i.test(String(reason || '').trim());
    return direct && !unfinishedWakeText(lastMessageText) ? Math.min(mergeCfg.waitMs, directBatchMs) : mergeCfg.waitMs;
  }
  const rawPriv = cfg.socialV2?.wake?.privateMessageMergeWaitMs;
  const privateWaitMs = rawPriv != null && rawPriv !== '' ? Number(rawPriv) : 600;
  if (typeof resolvePrivateFastMergeWaitMs === 'function') {
    return resolvePrivateFastMergeWaitMs({ ...shared, privateWaitMs });
  }
  if (!Number.isFinite(privateWaitMs) || privateWaitMs <= 0) return 600;
  return Math.min(30000, Math.max(150, Math.round(privateWaitMs)));
}
function isPrivateAntiInterruptActiveV2({ cfg }, isPriv, mergeCfg) {
  if (!isPriv) return mergeCfg.enabled;
  if (mergeCfg.enabled) return true;
  const rawPriv = Number(cfg.socialV2?.wake?.privateMessageMergeWaitMs);
  return Number.isFinite(rawPriv) && rawPriv > 600;
}
function resolveEffectiveMaxWaitMsV2(isPriv, mergeCfg, effectiveWaitMs) {
  if (!isPriv) return mergeCfg.maxWaitMs;
  const minPrivCap = effectiveWaitMs > 1000 ? effectiveWaitMs * 2 : effectiveWaitMs;
  return Math.min(60000, Math.max(mergeCfg.maxWaitMs, minPrivCap));
}
function mergeTextV2({ cfg }, key, msg) {
  if (
    msg &&
    Number(msg.receivedAt) > 0 &&
    typeof msg.tail === 'string' &&
    !msg.recalled &&
    !msg.hasMedia &&
    !msg.hasForward &&
    cfg.socialV2?.fastPath?.enabled !== false &&
    cfg.socialV2?.fastPath?.punctFastDebounce !== false &&
    parsePlatformKey(key)?.platform === 'qq'
  )
    return msg.mergeBody ?? msg.tail;
  return String(msg?.text ?? msg?.plain ?? '');
}
function mergeElapsedV2(msg, replay = false) {
  const unfinished = unfinishedWakeText(String(msg?.tail || msg?.plain || msg?.text || ''));
  const start = !unfinished && msg && Number(msg.receivedAt) > 0 ? msg.receivedAt : replay ? msg?.time : 0;
  return start && start > 0 ? Math.max(0, Date.now() - start) : 0;
}
function extendPendingMessageMergeV2(scope, key, st) {
  const { cfg, armPendingWakeTimerV2, log } = scope;
  if (!st || !st.pendingWakeTimer || !st.pendingWakeFirstAt) return false;
  if (st.pendingWakeImmediateDeadlineAt > 0) return false;
  const isPriv = isPrivateWakeKey(key);
  const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
  if (!isPrivateAntiInterruptActiveV2(scope, isPriv, mergeCfg)) return false;
  if (st.pendingWakeReason && !shouldApplyMessageMerge(st.pendingWakeReason)) return false;
  const directBatchMs = boundedTimerDelay(Number(st.wakeConfig?.directBatchWindowMs ?? cfg.socialV2?.wake?.directBatchWindowMs) || 500, 500, 300, 8000);
  const latest = latestIncomingV2(st);
  if (unrelatedGroupReply(st, latest)) return false;
  const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(scope, key, mergeCfg, {
    reason: st.pendingWakeReason || (isPriv ? 'private' : ''),
    lastMessageText: mergeTextV2(scope, key, latest),
    directBatchMs,
  });
  const effectiveMaxWaitMs = resolveEffectiveMaxWaitMsV2(isPriv, mergeCfg, effectiveWaitMs);
  const { delayMs, reset } = computeMessageMergeDelay({
    nowMs: Date.now(),
    firstMessageAt: st.pendingWakeFirstAt,
    waitMs: effectiveWaitMs,
    maxWaitMs: effectiveMaxWaitMs,
  });
  if (!reset) return false;
  const remaining = Math.min(delayMs, Math.max(0, effectiveWaitMs - mergeElapsedV2(latest)));
  armPendingWakeTimerV2(key, st, remaining, st.pendingWakeReason || (isPriv ? 'private' : 'messageMerge'));
  log(`[reserved2] 对话合并顺延 ${key}（补充消息），${Math.round(remaining / 100) / 10}s 后一并唤醒`);
  return true;
}
function pendingIdentity(trigger) {
  if (!trigger) return undefined;
  return { sender: trigger.userId ?? trigger.senderId, message: trigger.messageId };
}
function queueBusyWakeV2({ log, rollbackFactCheckAutoCooldown, busyReasonV2 }, key, st, reason, scheduledAt = 0, triggerSeq = 0) {
  if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
  const seq = triggerSeq || st.lastUnreadSeq || 0;
  if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
    const now = Date.now();
    const trigger = st.unread?.findLast((m) => m?.seq === seq);
    const pinned = triggerSeq ? pendingIdentity(trigger) : undefined;
    const arrived = Number(trigger?.receivedAt || trigger?.time);
    const queuedAt = arrived > 0 && arrived <= now && scheduledAt <= now ? Math.max(arrived, scheduledAt) : now;
    st.pendingWakeReasons.push({ reason, seq, queuedAt, ...(pinned ? { pinned } : {}) });
    if (st.pendingWakeReasons.length > 20) {
      const evicted = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
      if (evicted.some((e) => e?.reason === 'fact_check_auto') && !st.pendingWakeReasons.some((e) => e?.reason === 'fact_check_auto')) {
        rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
      }
    }
  }
  log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
}
function resolveWakePlan(scope, key, st, reason, replay) {
  const { cfg } = scope;
  const isPrivWake = isPrivateWakeKey(key);
  const isDirectWake = isPrivWake || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check|idiom_analyze)/i.test(String(reason || ''));
  const normalBatchMs = boundedTimerDelay(Number(st.wakeConfig?.batchWindowMs) || 2800, 2800, 1000, 3600000);
  const directBatchMs = boundedTimerDelay(Number(st.wakeConfig?.directBatchWindowMs ?? cfg.socialV2?.wake?.directBatchWindowMs) || 500, 500, 300, 8000);
  const latest = latestIncomingV2(st);
  const groupCallout = !isPrivWake && isCalloutV2(reason);
  const caller = replay ? st.unread?.find((m) => m?.seq === replay.seq) : latest;
  const directSender = groupCallout ? String(caller?.userId ?? '') : '';
  const mergeMessage = replay && directSender ? (st.unread.findLast((m) => m && !m.isSelf && String(m.userId) === directSender) ?? latest) : latest;
  const latestIncomingText = mergeTextV2(scope, key, mergeMessage);
  const isGroupDirectFinished = groupCallout && !unfinishedWakeText(latestIncomingText);
  const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
  const continuesDirect =
    st.pendingWakeTimer &&
    st.pendingDirectSender &&
    !isDirectWake &&
    !unrelatedGroupReply(st, latest) &&
    wakePriorityV2(reason) <= wakePriorityV2(st.pendingWakeReason ?? '');
  const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(scope, key, mergeCfg, {
    reason: continuesDirect ? st.pendingWakeReason || reason : reason,
    lastMessageText: latestIncomingText,
    cadence: replay || st.pendingWakeTimer ? null : st,
    directBatchMs,
  });
  const chatWake = shouldApplyMessageMerge(reason);
  const mergeActive = isPrivateAntiInterruptActiveV2(scope, isPrivWake, mergeCfg);
  const useMerge = mergeActive && chatWake;
  const effectiveMaxWaitMs = resolveEffectiveMaxWaitMsV2(isPrivWake, mergeCfg, effectiveWaitMs);
  const now = Date.now();
  const firstAt = chatWake && caller && !caller.isSelf && replay && replay.queuedAt > 0 && replay.queuedAt <= now ? replay.queuedAt : now;
  const queuedMs = now - firstAt;
  const quietMs = useMerge ? mergeElapsedV2(mergeMessage, Boolean(replay)) : 0;
  // #317: 仅当最后一条消息尚未度过安静窗口（用户可能仍在连续拆句）时，为 replay 保留最低防拆句缓冲；
  // 若最后一条消息在繁忙期间已安静等满整个 effectiveWaitMs，则允许下一拍直接唤醒。
  const remainQuietMs = Math.max(0, effectiveWaitMs - quietMs);
  const remainMaxMs = Math.max(0, effectiveMaxWaitMs - queuedMs);
  const replayMinWaitMs =
    Boolean(replay) && useMerge && remainQuietMs > 0 && remainMaxMs > 0 ? Math.min(remainQuietMs, remainMaxMs, isPrivWake ? 3500 : 2000) : 0;
  const targetBatchMs = useMerge
    ? Math.max(replayMinWaitMs, Math.min(remainQuietMs, remainMaxMs))
    : Math.max(0, (isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs) - queuedMs);
  return {
    latest,
    directSender,
    isPrivWake,
    isDirectWake,
    normalBatchMs,
    directBatchMs,
    mergeActive,
    effectiveWaitMs,
    effectiveMaxWaitMs,
    isGroupDirectFinished,
    useMerge,
    quietMs,
    targetBatchMs,
    firstAt,
  };
}
function updatePendingWake(scope, key, st, reason, replay, direct, batch) {
  const { log, rollbackFactCheckAutoCooldown, armPendingWakeTimerV2 } = scope;
  const {
    latest,
    directSender,
    isPrivWake,
    isDirectWake,
    normalBatchMs,
    directBatchMs,
    mergeActive,
    effectiveWaitMs,
    effectiveMaxWaitMs,
    isGroupDirectFinished,
    useMerge,
    quietMs,
    targetBatchMs,
  } = batch;
  const cur = st.pendingWakeReason || reason;
  if (useMerge && !isDirectWake && unrelatedGroupReply(st, latest) && wakePriorityV2(reason) <= wakePriorityV2(cur)) return;
  if (directSender) st.pendingDirectSender = directSender;
  const curWasDirect = isPrivWake || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check|idiom_analyze)/i.test(String(cur || ''));
  const normalTargetMs = isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs;
  const plan = resolveExistingWakeUpdate({
    curReason: cur,
    nextReason: reason,
    curPriority: wakePriorityV2(cur),
    nextPriority: wakePriorityV2(reason),
    nowMs: Date.now(),
    firstMessageAt: st.pendingWakeFirstAt || 0,
    deadlineAt: st.pendingWakeDeadlineAt || 0,
    immediateDeadlineAt: st.pendingWakeImmediateDeadlineAt || 0,
    mergeEnabled: mergeActive,
    waitMs: effectiveWaitMs,
    maxWaitMs: effectiveMaxWaitMs,
    normalTargetMs,
    normalBatchMs,
    curIsDirect: curWasDirect,
    nextIsDirect: isDirectWake,
    nextDirectFast: isGroupDirectFinished,
  });
  if (useMerge && quietMs && !plan.lockImmediate && plan.action !== 'keep' && plan.delayMs != null) {
    plan.delayMs = Math.min(plan.delayMs, targetBatchMs);
  }
  if (plan.finalReason !== cur) {
    st.pendingWakeReason = plan.finalReason;
    const upgradedSeq = Number(replay?.seq || direct?.msg?.seq || latest?.seq || 0);
    if (upgradedSeq > 0) st.pendingWakeTriggerSeq = upgradedSeq;
    log(`[reserved2] 合并窗口内升级唤醒原因 ${key}: ${cur} -> ${plan.finalReason}`);
  } else if (isDirectWake && Number(latest?.seq || 0) > (Number(st.pendingWakeTriggerSeq) || 0)) {
    st.pendingWakeTriggerSeq = Number(latest?.seq);
  }
  if ((reason === 'fact_check_auto' || cur === 'fact_check_auto') && plan.finalReason !== 'fact_check_auto') {
    rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
  }
  if (plan.action === 'defer' && plan.delayMs != null) {
    if (!st.pendingWakeFirstAt) st.pendingWakeFirstAt = Date.now();
    armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
    triggerDebouncePrewarmV2(scope, key);
    log(`[reserved2] 对话合并顺延 ${key}（${plan.finalReason}），${Math.round(plan.delayMs / 100) / 10}s 后一并唤醒`);
  } else if (plan.action === 'shorten' && plan.delayMs != null) {
    if (plan.resetFirstAt) st.pendingWakeFirstAt = 0;
    armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
    triggerDebouncePrewarmV2(scope, key);
    if (plan.lockImmediate) {
      st.pendingWakeImmediateDeadlineAt =
        st.pendingWakeImmediateDeadlineAt > 0 ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt) : st.pendingWakeDeadlineAt;
    }
    log(`[reserved2] 优先唤醒提前收口 ${key}（${plan.finalReason}），缩短至 ${Math.round(plan.delayMs / 100) / 10}s`);
  } else if (plan.lockImmediate && st.pendingWakeDeadlineAt > 0) {
    st.pendingWakeImmediateDeadlineAt =
      st.pendingWakeImmediateDeadlineAt > 0 ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt) : st.pendingWakeDeadlineAt;
  }
}
function scheduleWakeV2(key, reason, replay = null, direct = null, scope = standaloneQueueScope()) {
  const {
    cfg,
    rollbackFactCheckAutoCooldown,
    socialV2,
    isSessionAllowedInCurrentMode,
    log,
    getSocialV2State,
    armPendingWakeTimerV2,
    isConversationBusyV2,
    cancelReplyCheckV2,
  } = scope;
  if (cfg.socialV2?.enabled === false) {
    rollbackFactCheckAutoCooldown(key, reason);
    return;
  }
  if (socialV2.paused) {
    rollbackFactCheckAutoCooldown(key, reason);
    return;
  }
  if (!isSessionAllowedInCurrentMode(key)) {
    rollbackFactCheckAutoCooldown(key, reason);
    log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
    return;
  }
  const st = getSocialV2State(key);
  const batch = resolveWakePlan(scope, key, st, reason, replay);
  if (st.pendingWakeTimer) return updatePendingWake(scope, key, st, reason, replay, direct, batch);
  const { latest, directSender, useMerge, firstAt, targetBatchMs } = batch;
  if (isConversationBusyV2(key, st)) {
    queueBusyWakeV2(scope, key, st, reason, 0, replay?.seq || direct?.msg?.seq);
    return;
  }
  cancelReplyCheckV2(key);
  if (st.sleepTimer) {
    clearTimeout(st.sleepTimer);
    st.sleepTimer = null;
  }
  st.pendingWakeReason = reason;
  const initTrigSeq = Number(replay?.seq || direct?.msg?.seq || latest?.seq || 0);
  st.pendingWakeTriggerSeq = !isTimerWakeReason(reason) && initTrigSeq > 0 ? initTrigSeq : 0;
  st.pendingDirectSender = directSender;
  st.pendingWakeFirstAt = useMerge ? firstAt : 0;
  armPendingWakeTimerV2(key, st, targetBatchMs, reason, useMerge && !replay && reason === 'atMention' && direct?.msg === latest ? direct : null);
  st.pendingWakeImmediateDeadlineAt = useMerge ? 0 : st.pendingWakeDeadlineAt;
  triggerDebouncePrewarmV2(scope, key);
  log(`[reserved2] 计划唤醒 ${key}（${reason}${useMerge ? '，对话合并中' : ''}），${Math.round(targetBatchMs / 100) / 10}s 后发送`);
}
function matchesPendingWake(item, m) {
  if (!item.pinned) return m && Number(m.seq) >= Number(item.seq);
  return (
    m?.seq === item.seq &&
    !m.isSelf &&
    !('recalled' in m && m.recalled) &&
    (m.userId ?? m.senderId) === item.pinned.sender &&
    m.messageId === item.pinned.message
  );
}
function replayPendingWakeReasonsV2(key, scope = standaloneQueueScope()) {
  const { getSocialV2State, log, rollbackFactCheckAutoCooldown, scheduleReplyCheckV2 } = scope;
  const st = getSocialV2State(key);
  if (!Array.isArray(st.pendingWakeReasons) || !st.pendingWakeReasons.length) return null;
  const queued = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length);
  const hadFactCheckAuto = queued.some((item) => item?.reason === 'fact_check_auto');
  const relevantMsgs = [];
  const timerItems = [];
  for (const item of queued) {
    if (!item || typeof item !== 'object' || !item.reason) continue;
    if (item.reason === 'bootstrap' || item.reason === 'admin') {
      relevantMsgs.push(item);
      continue;
    }
    if (isTimerWakeReason(item.reason)) {
      timerItems.push(item);
      continue;
    }
    const stillRelevant = Array.isArray(st.unread) && st.unread.some((m) => matchesPendingWake(item, m));
    if (stillRelevant) {
      relevantMsgs.push(item);
    } else {
      log(`[reserved2] ${key} 繁忙期间唤醒 ${item.reason}@seq${item.seq} 已被当前回合处理清空，跳过重复空转补发`);
    }
  }
  if (relevantMsgs.length > 0) {
    const lastCallout = relevantMsgs.findLast((item) => isCalloutV2(item.reason));
    relevantMsgs.sort((a, b) => wakePriorityV2(b.reason) - wakePriorityV2(a.reason));
    const best = relevantMsgs[0];
    if (hadFactCheckAuto && best.reason !== 'fact_check_auto') {
      rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
    }
    log(`[reserved2] ${key} 补发繁忙期间积压的最高优先唤醒：${best.reason}@seq${best.seq}（合并队列共 ${relevantMsgs.length} 项）`);
    scheduleWakeV2(key, best.reason, lastCallout ?? best, null, scope);
    return {
      reason: best.reason,
      action: best.reason === 'bootstrap' || best.reason === 'admin' ? 'timer' : 'replayed',
    };
  }
  if (hadFactCheckAuto) {
    rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
  }
  const lastTimer = timerItems[timerItems.length - 1];
  if (!lastTimer) return null;
  if (lastTimer.reason === 'timeout') {
    log(`[reserved2] ${key} 补收繁忙期间到期的潜水定时器`);
    setupSleepTimerV2(key, scope);
  } else if (lastTimer.reason === 'replyCheck') {
    log(`[reserved2] ${key} 补排繁忙期间的回复检查`);
    scheduleReplyCheckV2(key);
  } else if (lastTimer.reason === 'proactiveCheck') {
    log(`[reserved2] ${key} 繁忙期间的主动机会已过期，跳过补发`);
  } else {
    log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${lastTimer.reason}`);
    scheduleWakeV2(key, lastTimer.reason, null, null, scope);
  }
  return { reason: lastTimer.reason, action: 'timer' };
}
function setupSleepTimerV2(key, { cfg, isSessionAllowedInCurrentMode, getSocialV2State, cancelReplyCheckV2 }) {
  if (cfg.socialV2?.enabled === false) return;
  if (!isSessionAllowedInCurrentMode(key)) return;
  const st = getSocialV2State(key);
  cancelReplyCheckV2(key);
  if (st.sleepTimer) {
    clearTimeout(st.sleepTimer);
    st.sleepTimer = null;
  }
  if (st.wakeConfig && (!st.wakeConfig.infinite || st.wakeConfig.sleepUntil)) {
    st.wakeConfig.infinite = true;
    st.wakeConfig.sleepUntil = null;
  }
}
export function createWakeSchedulerRuntime(deps) {
  return assembleWakeSchedulerRuntime({
    policy: deps,
    activity: deps,
    identity: deps,
    conversation: deps,
    dispatch: deps,
  });
}
export function assembleWakeSchedulerRuntime(parts) {
  const ports = resolveSchedulerPorts(parts);
  const { socialV2 } = ports;
  const busy = createBusyChecks(ports);
  const prompts = createSpeculativePrompts(ports);
  const reply = createReplyTimers(ports);
  const preparation = createMergePreparation(ports, busy, prompts, latestIncomingV2);
  const timer = createPendingTimer(ports, preparation);
  const proactive = createProactiveTimer(ports, busy);
  const scope = { ...ports, ...busy, ...reply, ...timer, userCadenceLearner: newCadence() };
  function cancelProactiveCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.proactiveTimer) return;
    clearTimeout(st.proactiveTimer);
    st.proactiveTimer = null;
  }
  return {
    ...reply,
    ...busy,
    ...prompts,
    ...timer,
    ...proactive,
    ...createFriendProactive(ports, busy),
    ...createTimerCleanup(ports, proactive.clearSocialV2Timers),
    cancelProactiveCheckV2,
    resolveEffectiveMergeWaitMsV2: resolveEffectiveMergeWaitMsV2.bind(null, scope),
    extendPendingMessageMergeV2: extendPendingMessageMergeV2.bind(null, scope),
    queueBusyWakeV2: queueBusyWakeV2.bind(null, scope),
    scheduleWakeV2: (key, reason, replay = null, direct = null) => scheduleWakeV2(key, reason, replay, direct, scope),
    replayPendingWakeReasonsV2: (key) => replayPendingWakeReasonsV2(key, scope),
    setupSleepTimerV2: (key) => setupSleepTimerV2(key, scope),
  };
}
