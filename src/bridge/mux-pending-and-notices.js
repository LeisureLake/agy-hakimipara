import { wakeSettlementDecision } from '../v5/wake-policy.js';
import { releaseWake, registerWake } from '../v5/wake-ownership.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { finishReplyTurn } from '../reply-completion.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import { detectEmptyToolPromise, buildEmptyPromiseNudgePrompt } from '../empty-promise-guard.js';
import { loadMonitor } from '../load-monitor.js';
import { resolveEffectiveContextGuard } from '../agy-client.js';
import { errorMessage, resolveMuxPorts } from './v5-mux-contracts.js';
import { createPendingAnswers, createRecall, createRegistration, createLearner } from './v5-mux-pending.js';
import { createRequestHandler, createToolHandler } from './v5-mux-control.js';
import { createSlangLookup, handleFastSilentOrLookupEnvelope } from './v5-mux-lookup.js';
import { handleLegacyOrFallbackTurnEnd } from './v5-mux-legacy.js';
export { DEFAULT_MAX_SESSION_LANE_BACKLOG, createMuxStreamPumpAndAutoVoice } from './v5-mux-stream.js';
function createRoamCleanup(ports) {
  const { biliRuntime, canonicalV2Key } = ports;
  function clearPendingRoamCover(targetKey) {
    const map = biliRuntime?.pendingRoamCovers;
    if (!(map instanceof Map) || !targetKey) return;
    map.delete(targetKey);
    const canon = typeof canonicalV2Key === 'function' ? canonicalV2Key(targetKey) : '';
    if (canon) map.delete(canon);
    const parsed = parsePlatformKey(targetKey);
    if (parsed && (!parsed.platform || parsed.platform === 'qq')) {
      map.delete(parsed.bareKey);
      map.delete(`qq:${parsed.bareKey}`);
    }
  }
  return clearPendingRoamCover;
}
function retryEmptyPromise(ports, turn, canonDoneKey) {
  const { getSocialV2State, pendingWakeKeys, armPendingWakeLease, log, deliverPrompt, readThroughSeqV2, disarmPendingWakeLease } = ports;
  const { sendToolSucceeded, fastEnvelopeHandled, turnNonSendTools, emptyPromiseRetriedKeys, key, prevTurnStartAt } = turn;
  const lastSelf =
    !turn.deliveryUnknown && sendToolSucceeded && !fastEnvelopeHandled && turnNonSendTools === 0 && !emptyPromiseRetriedKeys.has(canonDoneKey)
      ? getSocialV2State(key)?.recentMessages?.at(-1)
      : null;
  const epSent =
    lastSelf?.isSelf && Number(lastSelf.ts) >= prevTurnStartAt
      ? detectEmptyToolPromise(lastSelf.plain || lastSelf.text || '', { nonSendToolCount: 0 })
      : { matched: false };
  if (epSent.matched) {
    emptyPromiseRetriedKeys.add(canonDoneKey);
    const ownsWake = registerWake(pendingWakeKeys, key, armPendingWakeLease);
    log(`[reserved2] 🛡️ 检测到已发消息含未兑现承诺 (${key}, 命中="${epSent.matchedPhrase}")，自动触发单次补救续写`);
    void deliverPrompt(
      key,
      buildEmptyPromiseNudgePrompt({
        matchedPhrase: epSent.matchedPhrase,
        mode: 'v2-after-send',
        key,
        readThroughSeq: readThroughSeqV2(getSocialV2State(key)),
      }),
      { beforeDispatch: ownsWake, silent: true, promptPreview: `[empty-promise-followup] ${epSent.matchedPhrase}` },
    ).catch(() => {
      if (!ownsWake()) return;
      emptyPromiseRetriedKeys.delete(canonDoneKey);
      releaseWake(pendingWakeKeys, key, disarmPendingWakeLease);
    });
    return { nudgedFollowup: true };
  }
  emptyPromiseRetriedKeys.delete(canonDoneKey);
}
function handleTurnPostWakeSettlement(ports, turn) {
  const {
    getCfg,
    getCurrentMode,
    getSocialV2,
    canonicalV2Key,
    activeTurnReadOnlyLeases,
    hostLookupUsedKeys,
    pendingWakeKeys,
    disarmPendingWakeLease,
    onOwnerProactiveTurnEndedV2,
    wakeConfigUpdatedKeys,
    markReadCalledKeys,
    wakeConfigMissCount,
    replayPendingWakeReasonsV2,
    ensureWakeableV2,
    getSocialV2State,
    acknowledgeMessagesV2,
    readThroughSeqV2,
    saveSocialV2State,
    log,
    armPendingWakeLease,
    deliverPrompt,
    buildWakeReminderPromptV2,
    defaultWakeConfigV2,
  } = ports;
  const { key, ended, sendToolSucceeded, prevTurnStartAt, fastSilentPreBlocked, hadExplicitWakeConfig, hadExplicitMarkRead } = turn;
  const cfg = getCfg();
  const currentMode = getCurrentMode();
  const socialV2 = getSocialV2();
  if (key) {
    const canonDoneKey = canonicalV2Key(key) || key;
    activeTurnReadOnlyLeases.delete(canonDoneKey);
    hostLookupUsedKeys.delete(canonDoneKey);
    if (currentMode === 'reserved2' && ended.reason?.kind === 'completed' && cfg.socialV2?.fastPath?.emptyPromiseGuard !== false) {
      const retry = retryEmptyPromise(ports, turn, canonDoneKey);
      if (retry) return retry;
    }
  }
  if (pendingWakeKeys.has(key)) {
    releaseWake(pendingWakeKeys, key, disarmPendingWakeLease);
    const decision = wakeSettlementDecision({
      privateChat: isPrivateSessionKey(key),
      deliveryUnknown: turn.deliveryUnknown,
      fastSilentPreBlocked,
      hadExplicitWakeConfig,
      hadExplicitMarkRead,
      sendToolSucceeded,
      preSleepWaitEnabled: cfg.socialV2?.wake?.preSleepWaitEnabled === true,
    });
    if (decision === 'private') {
      const ownerActuallyReplied = sendToolSucceeded && (Number(socialV2.conversations.get(key)?.lastAiReplyAt) || 0) >= prevTurnStartAt;
      onOwnerProactiveTurnEndedV2(key, ownerActuallyReplied);
      wakeConfigUpdatedKeys.delete(key);
      markReadCalledKeys.delete(key);
      wakeConfigMissCount.delete(key);
      replayPendingWakeReasonsV2(key);
    } else if (ended.reason?.kind === 'aborted' || decision === 'explicit') {
      // An invalidated prompt has not processed unread questions or later corrections.
      if (ended.reason?.kind !== 'aborted') ensureWakeableV2(getSocialV2State(key), { key });
      wakeConfigUpdatedKeys.delete(key);
      markReadCalledKeys.delete(key);
      wakeConfigMissCount.delete(key);
      replayPendingWakeReasonsV2(key);
    } else if (decision === 'acknowledge') {
      const stAuto = getSocialV2State(key);
      acknowledgeMessagesV2(stAuto, readThroughSeqV2(stAuto));
      ensureWakeableV2(stAuto, { key });
      wakeConfigMissCount.delete(key);
      saveSocialV2State({ key });
      log(`[reserved2] ${key} 本轮已发送消息，省流模式自动确认已读收尾（免除追问提醒）`);
      replayPendingWakeReasonsV2(key);
    } else {
      const currentMiss = (wakeConfigMissCount.get(key) ?? 0) + 1;
      const maxReminders = Number(cfg.socialV2?.wake?.maxWakeConfigReminders) || 1;
      if (currentMiss < maxReminders) {
        wakeConfigMissCount.set(key, currentMiss);
        const ownsWake = registerWake(pendingWakeKeys, key, armPendingWakeLease);
        deliverPrompt(key, buildWakeReminderPromptV2(key), { beforeDispatch: ownsWake })
          .then((result) => {
            if (result && result.ok === false) {
              releaseWake(pendingWakeKeys, key, disarmPendingWakeLease, ownsWake);
            }
          })
          .catch((error) => {
            releaseWake(pendingWakeKeys, key, disarmPendingWakeLease, ownsWake);
            log(`[reserved2] ${key} 唤醒提醒投递失败: ${errorMessage(error) ?? error}`);
          });
        log(`[reserved2] ${key} 未设置唤醒条件，发送提醒 (${currentMiss}/${maxReminders})`);
      } else {
        const st = getSocialV2State(key);
        acknowledgeMessagesV2(st, readThroughSeqV2(st));
        const prevMaxWakePerHour = Number(st.wakeConfig?.maxWakePerHour) > 0 ? Math.min(200, Math.round(Number(st.wakeConfig.maxWakePerHour))) : 0;
        st.wakeConfig = defaultWakeConfigV2(key);
        if (!st.wakeConfig.maxWakePerHour && prevMaxWakePerHour > 0) st.wakeConfig.maxWakePerHour = prevMaxWakePerHour;
        wakeConfigMissCount.delete(key);
        saveSocialV2State({ key });
        log(`[reserved2] ${key} 未显式收尾，已自动标读并重置为默认潜水唤醒配置`);
        replayPendingWakeReasonsV2(key);
      }
    }
  } else {
    replayPendingWakeReasonsV2(key);
  }
  return { nudgedFollowup: false };
}
function createTurnCompletion({ ownerContext, getCfg, getApi, saveSocialV2State, getSocialV2State, defaultWakeConfigV2, log }) {
  function finalizeTurnMetricsAndRollover({
    frame,
    key,
    ended,
    streamSt,
    fastReplyFirstSentAt,
    fastEnvelopeHandled,
    fastSilentPreBlocked,
    activeRoamTurn,
    wakeTiming,
    receipt,
    clock,
    isAgyBackend,
    elasticRollover,
    runtimeMetrics,
    v2TurnStartAt,
    sendToolSucceededSessions,
  }) {
    const cfg = getCfg();
    const api = getApi();
    const st = getSocialV2State(key);
    if (isAgyBackend && typeof api.getSessionContextStats === 'function' && elasticRollover) {
      const cStats = api.getSessionContextStats(frame.sessionId);
      const effCgPost = resolveEffectiveContextGuard(cfg.agy?.contextGuard, key);
      if (cStats?.exists && effCgPost.enabled) {
        const stForPreWash = ownerContext?.isTargetKey?.(key) ? { ...st, recentMessages: ownerContext.filterMessagesForScope(key, st.recentMessages) } : st;
        const scheduledPreWash = elasticRollover.maybeSchedulePreWash({
          key,
          st: stForPreWash,
          convTurns: Number(cStats.convTurns) || 0,
          maxTurnsPerConv: effCgPost.maxTurnsPerConv,
          rotationCount: Number(cStats.rotationCount) || 0,
          promptTokens: Number(cStats.lastPromptTokens) || 0,
          maxContextTokens: effCgPost.maxContextTokens,
          sanitize: sanitizeUntrustedText,
        });
        if (scheduledPreWash && typeof api.prepareStandbySession === 'function') {
          try {
            api.prepareStandbySession(frame.sessionId, { reason: 'turn16_prewash' });
          } catch (cause) {
            fallbackChannel.publish('bridge.mux-pending-and-notices:fallback:finalizeTurnMetricsAndRollover.prepareStandbySession', cause);
          }
        }
      }
    }
    const turnStart = v2TurnStartAt.get(frame.sessionId) ?? 0;
    const sendToolHit = sendToolSucceededSessions.has(frame.sessionId);
    const acted = sendToolHit || fastSilentPreBlocked;
    if (turnStart > 0 || acted) {
      const actionTaken = acted || Boolean(activeRoamTurn) || st.lastActionAt >= turnStart;
      if (actionTaken) {
        st.wakeConfig.noActionCount = 0;
      } else {
        st.wakeConfig.noActionCount = (st.wakeConfig.noActionCount || 0) + 1;
        const limit = Number(cfg.socialV2?.wake?.noActionLimit) || 3;
        if (st.wakeConfig.noActionCount >= limit) {
          log(`[reserved2] ${key} 连续 ${st.wakeConfig.noActionCount} 次唤醒无行动，重置唤醒配置`);
          const previousLimit = Number(st.wakeConfig?.maxWakePerHour);
          const prevMaxWakePerHour = previousLimit > 0 ? Math.min(200, Math.round(previousLimit)) : 0;
          st.wakeConfig = defaultWakeConfigV2(key);
          if (!st.wakeConfig.maxWakePerHour && prevMaxWakePerHour > 0) st.wakeConfig.maxWakePerHour = prevMaxWakePerHour;
          st.bootstrapSent = true;
          st.wakeConfig.noActionCount = 0;
        }
      }
      saveSocialV2State({ key });
    } else {
      log(`[reserved2] ${key} 回合结束但缺少 turn/start（重连补发），跳过无行动计数`);
    }
    finishReplyTurn({
      ...(receipt && { receipt }),
      sendToolHit,
      turnStart,
      st,
      ...(streamSt && { streamSt }),
      fastReplyFirstSentAt,
      ...(clock && { clock }),
      key,
      ended,
      loadMonitor,
      runtimeMetrics,
      frame,
      ...(wakeTiming && { wakeTiming }),
      fastEnvelopeHandled,
    });
  }
  return { finalizeTurnMetricsAndRollover };
}
// Preserve the flat public constructor for 4.9.10 callers.
export function createMuxPendingAndNoticeHelpers(deps) {
  const ports = { ...deps, ...resolveMuxPorts(deps) };
  return assemblePendingHandlers({
    roam: ports,
    answers: ports,
    recall: ports,
    registration: ports,
    lookup: ports,
    requests: ports,
    learner: ports,
    settlement: ports,
    tools: ports,
    completion: ports,
    fast: ports,
    lifecycle: ports,
    fallback: ports,
    reply: ports,
    recovery: ports,
  });
}
export function assemblePendingHandlers(services) {
  const clearPendingRoamCover = createRoamCleanup(services.roam);
  const answers = createPendingAnswers(services.answers);
  const recall = createRecall(services.recall);
  const registration = createRegistration(services.registration, answers.cancelPendingEntry);
  const lookup = createSlangLookup(services.lookup);
  const { runAsyncHostLookupForSession } = lookup;
  const requests = createRequestHandler({
    ...services.requests,
    registerPending: registration.registerPending,
    cancelPendingEntry: answers.cancelPendingEntry,
  });
  const legacy = {
    lifecycle: { ...services.lifecycle, clearPendingRoamCover },
    fallback: services.fallback,
    reply: services.reply,
    recovery: { ...services.recovery, runAsyncHostLookupForSession },
  };
  const fast = { ...services.fast, clearPendingRoamCover, runAsyncHostLookupForSession };
  return {
    clearPendingRoamCover,
    ...answers,
    ...recall,
    ...registration,
    ...lookup,
    ...createLearner(services.learner),
    handleTurnPostWakeSettlement: handleTurnPostWakeSettlement.bind(null, services.settlement),
    handleLegacyOrFallbackTurnEnd: handleLegacyOrFallbackTurnEnd.bind(null, legacy),
    ...requests,
    ...createToolHandler(services.tools),
    handleFastSilentOrLookupEnvelope: handleFastSilentOrLookupEnvelope.bind(null, fast),
    ...createTurnCompletion(services.completion),
  };
}
