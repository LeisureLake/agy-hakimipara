import { recordReplySuccess } from '../reply-completion.js';
import { alignStreamedTailBubbles } from './reply-delivery.js';
import { classifyGroupSendError } from '../onebot/group-send-recovery.js';
import { applyFastAffection } from '../affection-mood.js';
import { sessionSendConfig } from '../send-limits.js';
import { buildAssistantStickerRecord, evaluateContinuationRateLimit, hasRecentCrossChannelEcho, raceAutoVoiceWithTimeout, resolveAutoVoiceTimeoutMs } from './outbound-reply-pipeline.js';
import { canStreamIncomingReply } from './group-member-reply-resolver.js';
import { TURN_CLOCK } from '../turn-performance.js';
import { takeReplyTicket } from './reply-ticket.js';
import { beginTextReceipt } from '../runtime-metrics.js';
import { truncateText } from '../md-to-plain.js';
import { parsePlatformKey } from '../platform-key.js';
import {
  parseV2FastEnvelope,
  extractStreamableFastReplyPrefix,
  evaluateReplyGuard,
  extractAndStripHakimiScoreBlocks,
  executeHostLookup,
  isDefaultInternalSummaryOutput,
  sanitizeInterceptPreview,
  notifyInterceptedReply,
} from '../v2-hybrid-speedup.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { createMuxPendingAndNoticeHelpers, createMuxStreamPumpAndAutoVoice } from './mux-pending-and-notices.js';
import { evaluateStickerTurnGate } from '../sticker-lib.js';
import {
  DEFAULT_KAOMOJI_CONFIG,
  normalizeKaomojiConfig,
  evaluateKaomojiTurnGate,
  pickKaomojiSample,
  replaceKaomojiPlaceholders,
  stripKaomojiPlaceholders,
  stripKaomojiFromText,
} from '../kaomoji-lib.js';
import { shouldConvertReplyToAutoVoice, pickContextualAutoSticker } from '../group-enhancements.js';
import { detectEmptyToolPromise, buildEmptyPromiseNudgePrompt } from '../empty-promise-guard.js';
import { finalizeDeferredFactCheckCache } from '../fact-check.js';
import { SENSITIVE_RE } from '../sensitive.js';

export function createMuxAndNoticeRuntime({
  companionState,
  ROOT,
  isOwnerChatSessionKey,
  sessionRegistry = null,
  APPROVE_WORDS,
  REJECT_WORDS,
  DSH_CONTROL_TIMEOUT_MS,
  SILENT_TURN_TIMEOUT_MS,
  SILENT_MARKER,
  getCfg,
  getState,
  getApi,
  getIsAgyBackend,
  getCurrentMode,
  getSocial,
  getSocialV2,
  getSlangEntries,
  getStickerEntries = null,
  getVisibleStickerEntries = null,
  reverse,
  pending,
  collectors,
  v2TurnStartAt,
  turnLeaseNoted,
  sendToolSucceededSessions,
  pendingSendToolCalls,
  toolCallNames,
  learnerSessions,
  learnerCollectors,
  learnerWaiters,
  biliRuntime,
  replyInfoCache,
  messageMediaStore,
  seenForwardIds,
  markReadCalledKeys,
  wakeConfigUpdatedKeys,
  wakeConfigMissCount,
  pendingWakeKeys,
  activeTurnReadOnlyLeases,
  hostLookupUsedKeys,
  activeWaits,
  sqliteMemory,
  elasticRollover,
  botPermissions,
  factCheckStore = null,
  pendingFactCheckByKey = null,
  runtimeMetrics,
  withTimeout,
  convKey,
  canonicalV2Key,
  saveSocialV2State,
  getSocialV2State,
  sendToQQ,
  sendBurstToQQ,
  planSocialTimeline,
  lastSendSucceeded,
  markTurnStarted,
  markTurnDelivered,
  refreshMode,
  refreshPresetList,
  reconcileSessionPolicies,
  handleSessionSnapshot,
  recordSessionUsage,
  isCurrentSession,
  isSendToolName,
  sanitizeToolArgs,
  appendToolLog,
  v2SessionAllowed,
  v2ToolEnabled,
  shouldBlockSilentReply,
  shouldAuditKey,
  hasKnownTokenFragment,
  redactSensitiveText = null,
  isSleepingConfigV2,
  preSleepWaitBlockedV2,
  readThroughSeqV2,
  requestedReadThroughSeqV2,
  acknowledgeMessagesV2,
  ensureWakeableV2,
  cancelReplyCheckV2,
  scheduleReplyCheckV2,
  resolveReplyTargetV2,
  sendStickerV2,
  sendFastPokeV2 = null,
  speakVoiceV2 = null,
  prewarmAutoVoiceV2 = null,
  autoVoiceRng = Math.random,
  computeGapsV2,
  sendMessagesV2,
  recordSentMessagesV2,
  armPendingWakeLease,
  disarmPendingWakeLease,
  clearAllPendingWakeLeases,
  deliverPrompt,
  buildWakeReminderPromptV2,
  defaultWakeConfigV2,
  replayPendingWakeReasonsV2,
  onOwnerProactiveTurnEndedV2,
  ownerContext = null,
  onOwnerRawSleepTagV2,
  isSilentMarker,
  isSocialEnabled,
  socialState,
  isTimerWakeReason,
  reportTurnFailure,
  cleanupOrphanLearnerSession,
  resetThinkingGuardWakeConfig,
  isInternalSummaryOutput = isDefaultInternalSummaryOutput,
  webLookupFn = null,
  onStreamFinally,
  sleep,
  appendActivity,
  log,
}) {
  const interceptOwnerCooldowns = new Map();
  const {
    clearPendingRoamCover,
    cancelPendingEntry,
    handlePendingAnswer,
    handleRecallNotice,
    registerPending,
    queryConfirmedSlangForLookup,
    runAsyncHostLookupForSession,
    handleInlineHostLookup,
    handleLearnerSessionEvent,
    handleTurnPostWakeSettlement,
    handleLegacyOrFallbackTurnEnd,
    handleMuxControlRequestFrame,
    handleMuxToolEvent,
    handleFastSilentOrLookupEnvelope,
    finalizeTurnMetricsAndRollover,
  } = createMuxPendingAndNoticeHelpers({
    ownerContext,
    APPROVE_WORDS,
    REJECT_WORDS,
    SILENT_MARKER,
    getCfg,
    getApi,
    getCurrentMode,
    getSocialV2,
    getSlangEntries,
    reverse,
    pending,
    learnerSessions,
    learnerCollectors,
    learnerWaiters,
    biliRuntime,
    replyInfoCache,
    messageMediaStore,
    seenForwardIds,
    markReadCalledKeys,
    wakeConfigUpdatedKeys,
    wakeConfigMissCount,
    pendingWakeKeys,
    activeTurnReadOnlyLeases,
    hostLookupUsedKeys,
    sqliteMemory,
    withTimeout,
    convKey,
    canonicalV2Key,
    saveSocialV2State,
    getSocialV2State,
    sendToQQ,
    sendBurstToQQ,
    planSocialTimeline,
    lastSendSucceeded,
    isCurrentSession,
    v2SessionAllowed,
    v2ToolEnabled,
    botPermissions,
    shouldBlockSilentReply,
    shouldAuditKey,
    hasKnownTokenFragment,
    redactSensitiveText,
    readThroughSeqV2,
    acknowledgeMessagesV2,
    ensureWakeableV2,
    recordSentMessagesV2,
    armPendingWakeLease,
    disarmPendingWakeLease,
    deliverPrompt,
    buildWakeReminderPromptV2,
    defaultWakeConfigV2,
    replayPendingWakeReasonsV2,
    onOwnerProactiveTurnEndedV2,
    isSilentMarker,
    isSocialEnabled,
    socialState,
    isTimerWakeReason,
    reportTurnFailure,
    cleanupOrphanLearnerSession,
    resetThinkingGuardWakeConfig,
    isInternalSummaryOutput,
    interceptOwnerCooldowns,
    webLookupFn,
    appendActivity,
    log,
  });

  const fastStreamStates = new Map();
  const activeTurnIds = new Map();
  const wakeTimings = new Map();
  const nonSendToolCounts = new Map();
  const emptyPromiseRetriedKeys = new Set();
  sessionRegistry?.registerCleanupHooks?.({
    onCleanupKey: (k) => (emptyPromiseRetriedKeys.delete(k) ? 1 : 0),
    onCleanupSessionId: (sid) => {
      let cleaned = 0;
      if (fastStreamStates.delete(sid)) cleaned += 1;
      if (activeTurnIds.delete(sid)) cleaned += 1;
      if (wakeTimings.delete(sid)) cleaned += 1;
      if (nonSendToolCounts.delete(sid)) cleaned += 1;
      return cleaned;
    },
  });
  const {
    canSessionAutoVoice, rollTurnAutoVoicePlan, isTurnAutoVoiceReserved,
    trackTurnEvent, emitFastReplyLive, createMuxSessionDispatcher, pumpMux,
  } = createMuxStreamPumpAndAutoVoice({
    DSH_CONTROL_TIMEOUT_MS, getCfg, getState, getApi, getIsAgyBackend, getSocial,
    botPermissions, speakVoiceV2, autoVoiceRng, wakeTimings, collectors, v2TurnStartAt,
    turnLeaseNoted, markTurnStarted, markTurnDelivered, withTimeout, refreshMode,
    refreshPresetList, reconcileSessionPolicies, fastStreamStates, activeTurnIds,
    learnerCollectors, learnerWaiters, onStreamFinally, sendToolSucceededSessions,
    pendingSendToolCalls, toolCallNames, pendingWakeKeys, clearAllPendingWakeLeases,
    wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, activeWaits, sleep, log,
    getProcessMuxEnvelope: () => processMuxEnvelope,
  });

  async function processMuxEnvelope(envelope) {
          const frame = envelope?.payload;
          if (!frame) return;
          const cfg = getCfg();
          const api = getApi();
          const isAgyBackend = getIsAgyBackend();
          const currentMode = getCurrentMode();
          const social = getSocial();
          const socialV2 = getSocialV2();

          if (frame.type === 'session/snapshot') {
            await handleSessionSnapshot(frame.sessionId, frame.snapshot);
            return;
          }
          if (frame.type === 'session/event') {
            recordSessionUsage(frame.sessionId, frame.event);
            if (biliRuntime.activeTurns.has(frame.sessionId) && frame.event?.type === 'turn/end') {
              const cur = biliRuntime.activeTurns.get(frame.sessionId);
              const nextCount = (typeof cur === 'object' ? (Number(cur?.count) || 0) : 1) - 1;
              if (nextCount <= 0) biliRuntime.activeTurns.delete(frame.sessionId);
              else biliRuntime.activeTurns.set(frame.sessionId, { count: nextCount, updatedAt: Date.now() });
            }
            const key = reverse.get(frame.sessionId);
            if (!key) {
              handleLearnerSessionEvent(frame);
              return;
            }
            if (!isCurrentSession(key, frame.sessionId)) return;
            if (frame.event.type === 'turn/start') {
              fastStreamStates.delete(frame.sessionId);
              if (frame.event.data?.turnId) {
                activeTurnIds.set(frame.sessionId, String(frame.event.data.turnId));
              } else {
                activeTurnIds.delete(frame.sessionId);
              }
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              nonSendToolCounts.delete(frame.sessionId);
              const timing = frame.event.data?.wakeTiming;
              const replyReceipt = takeReplyTicket(frame.event.data, key, frame.sessionId);
              const receipt = currentMode === 'reserved2' ? beginTextReceipt(socialV2.conversations.get(key)) : null;
              const stForVoice = currentMode === 'reserved2' && key ? getSocialV2State?.(key) : null;
              const pendingVoice = stForVoice?._pendingAutoVoicePlan;
              if (stForVoice) stForVoice._pendingAutoVoicePlan = null;
              const voicePlan = currentMode === 'reserved2' && key ? ((pendingVoice && (Date.now() - (Number(pendingVoice.at) || 0)) < 120_000) ? pendingVoice : rollTurnAutoVoicePlan(key)) : { reserved: false, preRoll: undefined };
              wakeTimings.set(frame.sessionId, { timing, receipt, guidedWake: frame.event.data?.guidedWake === true, priority: frame.event.data?.priority, clock: frame.event.data?.[TURN_CLOCK], turn: frame.event.data?.turn, backend: String(frame.event.data?.backend || ''), autoVoiceReserved: voicePlan.reserved, autoVoicePreRoll: voicePlan.preRoll, imageTask: key ? (getSocialV2State?.(key)?._activeImageTask ?? null) : null, imageLease: key ? (activeTurnReadOnlyLeases?.get?.(canonicalV2Key(key) || key) ?? null) : null });
              if (replyReceipt) wakeTimings.get(frame.sessionId).replyReceipt = replyReceipt;
              const startedAt = Number(frame.event.time);
              v2TurnStartAt.set(frame.sessionId, timing && startedAt >= timing.enqueuedAt ? startedAt : Date.now());
              turnLeaseNoted.delete(frame.sessionId);
              const fcStart = key ? pendingFactCheckByKey?.get(key) : null;
              if (fcStart) fcStart.turnActive = true;
            }
            if (frame.event.type === 'tool/call' || frame.event.type === 'tool/result') {
              handleMuxToolEvent({ frame, key, ROOT, isSendToolName, sanitizeToolArgs, appendToolLog, nonSendToolCounts, pendingSendToolCalls, toolCallNames, sendToolSucceededSessions, wakeTimings, pendingFactCheckByKey });
            }
            if (frame.event.type === 'assistant/text_delta' && typeof prewarmAutoVoiceV2 === 'function' && currentMode === 'reserved2' && key && wakeTimings.has(frame.sessionId) && isTurnAutoVoiceReserved(frame.sessionId, key) && !socialV2.paused && v2SessionAllowed(key) && !shouldBlockSilentReply(key)) {
              const liveVt = wakeTimings.get(frame.sessionId);
              if (liveVt && !liveVt.autoVoicePrewarmed && (frame.event.data?.turn == null || liveVt.turn === frame.event.data.turn)) {
                const fullVt = typeof frame.event.data?.fullText === 'string' ? frame.event.data.fullText : `${liveVt._voiceStreamAccum || ''}${String(frame.event.data?.delta ?? '')}`;
                liveVt._voiceStreamAccum = fullVt;
                if (fullVt.includes('</cat-reply>')) {
                  const vEnv = parseV2FastEnvelope(fullVt);
                  if (vEnv.matched && vEnv.kind === 'reply' && vEnv.messages.length === 1 && !vEnv.messages[0].includes('||')) {
                    liveVt.autoVoicePrewarmed = true;
                    void Promise.resolve(prewarmAutoVoiceV2(key, vEnv.messages[0], vEnv.voiceTone ? { instructions: vEnv.voiceTone } : {})).catch(() => {});
                  }
                }
              }
            }
            if (
              frame.event.type === 'assistant/text_delta'
              && currentMode === 'reserved2'
              && key
              && wakeTimings.has(frame.sessionId)
              && (frame.event.data?.turn == null || wakeTimings.get(frame.sessionId).turn === frame.event.data.turn)
              && (cfg.socialV2?.fastPath?.enabled !== false || ['openai-compat', 'gemini-api'].includes(String(frame.event.data?.backend || wakeTimings.get(frame.sessionId)?.backend || '')))
              && cfg.socialV2?.fastPath?.streamFirstBubble !== false
              && !isTurnAutoVoiceReserved(frame.sessionId, key)
              && cfg.socialV2?.send?.burstEnabled !== false
              && (() => {
                const sq = social.silentTurns.get(frame.sessionId) ?? [];
                return sq.length === 0 || sq[0]?.allowFastReply === true;
              })()
              && !sendToolSucceededSessions.has(frame.sessionId)
              && !(pendingSendToolCalls.get(frame.sessionId)?.size > 0)
              && !socialV2.paused
              && v2SessionAllowed(key)
              && v2ToolEnabled('sendMessage')
              && !shouldBlockSilentReply(key)
            ) {
              const stepNo = Number.isFinite(Number(frame.event.data?.step)) ? Number(frame.event.data.step) : 0;
              const deltaText = String(frame.event.data?.delta ?? '');
              const fullText = typeof frame.event.data?.fullText === 'string' ? frame.event.data.fullText : null;
              let stStream = fastStreamStates.get(frame.sessionId);
              if (!stStream) {
                stStream = {
                  turnId: activeTurnIds.get(frame.sessionId) || '',
                  stepIndex: stepNo,
                  stepText: '',
                  queuedRawCount: 0,
                  streamedRawCount: 0,
                  sentCount: 0,
                  sentTexts: [],
                  splitMode: '',
                  sentSentencePrefix: '',
                  poisoned: false,
                  abortedByPerm: false,
                  abortedBySendErr: false,
                  permEvaluated: false,
                  sleepTagNoted: false,
                  kaomojiEvaluated: false,
                  kaomojiAllowed: false,
                  actualReplyIdResolved: false,
                  actualReplyId: null,
                  firstSentAt: 0,
                  lastDispatchAt: 0,
                  lastSentAt: 0,
                  lastSentText: '',
                  chain: Promise.resolve(),
                };
                fastStreamStates.set(frame.sessionId, stStream);
              }
              if (stStream.queuedRawCount === 0 && stStream.stepIndex !== stepNo) {
                stStream.stepIndex = stepNo;
                stStream.stepText = fullText !== null ? fullText : deltaText;
              } else if (stStream.stepIndex === stepNo) {
                stStream.stepText = fullText !== null ? fullText : (stStream.stepText + deltaText);
              }
              const isIdiomWakeStream = String(getSocialV2State(key)?.lastWakeReason || '').split(':')[0] === 'idiom_analyze';
              if (stStream.stepIndex === stepNo && !stStream.poisoned && !stStream.abortedByPerm && !stStream.abortedBySendErr && !isIdiomWakeStream) {
                const allowSentenceSplit = cfg.socialV2?.fastPath?.streamSentenceSplit !== false;
                const liveTurn = wakeTimings.get(frame.sessionId);
                const isExternalXmlStream = ['openai-compat', 'gemini-api'].includes(String(frame.event.data?.backend || ''));
                const pref = extractStreamableFastReplyPrefix(stStream.stepText, {
                  guidedWake: (liveTurn?.guidedWake === true || isExternalXmlStream) && Number.isSafeInteger(liveTurn?.turn),
                  allowClosedShort: Boolean(liveTurn && liveTurn.turn === frame.event.data?.turn
                    && cfg.socialV2?.fastPath?.streamClosedShort !== false),
                  allowDeferredAttrs: cfg.socialV2?.fastPath?.streamDeferredActions !== false,
                  canStreamReply: (id, seq) => canStreamIncomingReply(key, getSocialV2State(key), id, seq),
                  allowSentenceSplit,
                  consumedPrefix: stStream.sentSentencePrefix,
                });
                const stShort = pref.splitMode === 'closed' ? getSocialV2State(key) : null;
                const validShort = pref.splitMode !== 'closed'
                  || (pref.throughSeq === readThroughSeqV2(stShort) && pref.throughSeq === stShort?.unread?.at(-1)?.seq);
                const holdForEmptyPromise = stStream.queuedRawCount === 0 && cfg.socialV2?.fastPath?.emptyPromiseGuard !== false
                  && detectEmptyToolPromise(pref.completedBubbles.join(' '), { nonSendToolCount: nonSendToolCounts.get(frame.sessionId) || 0, alreadyRetried: emptyPromiseRetriedKeys.has(canonicalV2Key(key) || key) }).matched;
                if (!holdForEmptyPromise && validShort && pref.matched && pref.completedBubbles.length > stStream.queuedRawCount) {
                  if (pref.throughSeq !== undefined && pref.throughSeq !== null) {
                    stStream.throughSeq = pref.throughSeq;
                  }
                  if (pref.splitMode === 'sentence' && pref.sentencePrefix && !stStream.sentSentencePrefix) {
                    stStream.sentSentencePrefix = pref.sentencePrefix;
                    stStream.splitMode = 'sentence';
                  } else if (!stStream.splitMode && pref.splitMode) {
                    stStream.splitMode = pref.splitMode;
                  }
                  const sendCfgStream = sessionSendConfig(cfg, key, isOwnerChatSessionKey);
                  const maxMsgsStream = Math.max(1, Number(sendCfgStream.burstMaxMessages) || 8);
                  const maxCharsStream = Math.max(1, Number(sendCfgStream.maxMessageChars) || 500);
                  const cappedPref = pref.completedBubbles.slice(0, maxMsgsStream);
                  while (stStream.queuedRawCount < cappedPref.length) {
                    const rawIdx = stStream.queuedRawCount;
                    const rawBubble = cappedPref[rawIdx];
                    stStream.queuedRawCount += 1;
                    stStream.chain = stStream.chain.then(async () => {
                      if (
                        stStream.poisoned
                        || stStream.abortedByPerm
                        || stStream.abortedBySendErr
                        || sendToolSucceededSessions.has(frame.sessionId)
                        || (pendingSendToolCalls.get(frame.sessionId)?.size > 0)
                        || socialV2.paused
                        || shouldBlockSilentReply(key)
                      ) {
                        return;
                      }
                      const stFastLive = getSocialV2State(key);
                      if (pref.splitMode === 'closed' && (
                        wakeTimings.get(frame.sessionId) !== liveTurn
                        || !isCurrentSession(key, frame.sessionId) || !v2SessionAllowed(key) || !v2ToolEnabled('sendMessage')
                        || pref.throughSeq !== readThroughSeqV2(stFastLive)
                        || pref.throughSeq !== stFastLive.unread?.at(-1)?.seq
                        || (pref.replyToMessageId && !canStreamIncomingReply(key, stFastLive, pref.replyToMessageId, pref.throughSeq))
                        || rawBubble.length > maxCharsStream
                      )) return;
                      if (/\[sleep\]/i.test(String(rawBubble || '')) && !stStream.sleepTagNoted) {
                        stStream.sleepTagNoted = true;
                        onOwnerRawSleepTagV2?.(key);
                      }
                      if (typeof sqliteMemory?.applyRoleBondTagsForSession === 'function') {
                        try { sqliteMemory.applyRoleBondTagsForSession(key, String(rawBubble || '')); } catch {}
                      }
                      let cleanMsg = truncateText(stripHiddenProactiveTags(rawBubble), maxCharsStream);
                      const guardRes = evaluateReplyGuard(cleanMsg, { shouldAudit: shouldAuditKey(key), hasKnownTokenFragment });
                      if (!guardRes.allowed || (shouldAuditKey(key) && SENSITIVE_RE.test(cleanMsg))) {
                        stStream.poisoned = true;
                        log(`⚠️ [reply-guard] 流式极速气泡被安全策略拦截 (${key})`);
                        appendActivity(`${key} 流式极速回复被安全守卫拦截（疑似敏感路径/令牌/系统指令片段）`);
                        return;
                      }
                      const kaomojiCfgLive = normalizeKaomojiConfig(cfg.socialV2?.kaomoji ?? DEFAULT_KAOMOJI_CONFIG);
                      const hasPhLive = /\{\{\s*k\s*[:：]/i.test(cleanMsg);
                      if (!kaomojiCfgLive.enabled) {
                        cleanMsg = stripKaomojiFromText(stripKaomojiPlaceholders(cleanMsg)) || stripKaomojiPlaceholders(cleanMsg);
                      } else if (hasPhLive) {
                        if (!stStream.kaomojiEvaluated) {
                          stStream.kaomojiEvaluated = true;
                          stStream.kaomojiAllowed = Boolean(evaluateKaomojiTurnGate(stFastLive, kaomojiCfgLive)?.allowed);
                        }
                        cleanMsg = stStream.kaomojiAllowed ? replaceKaomojiPlaceholders(cleanMsg) : stripKaomojiPlaceholders(cleanMsg);
                      } else if (pref.kaomoji && pref.isClosed && rawIdx === cappedPref.length - 1) {
                        if (!stStream.kaomojiEvaluated) {
                          stStream.kaomojiEvaluated = true;
                          stStream.kaomojiAllowed = Boolean(evaluateKaomojiTurnGate(stFastLive, kaomojiCfgLive)?.allowed);
                        }
                        if (stStream.kaomojiAllowed) {
                          const sampleLive = pickKaomojiSample(pref.kaomoji);
                          if (sampleLive && (cleanMsg.length + 1 + sampleLive.length) <= maxCharsStream) {
                            cleanMsg = `${cleanMsg} ${sampleLive}`;
                          }
                        }
                      }
                      if (stStream.splitMode === 'sentence') {
                        cleanMsg = String(cleanMsg || '').replace(/[，；]+$/u, '');
                      }
                      cleanMsg = String(cleanMsg || '').trim();
                      if (!cleanMsg) {
                        stStream.streamedRawCount = rawIdx + 1;
                        return;
                      }
                      if (!stStream.permEvaluated) {
                        stStream.permEvaluated = true;
                        const ptLive = parsePlatformKey(key);
                        if (ptLive?.kind === 'group') {
                          const permLive = botPermissions.evaluate({
                            action: 'sendText',
                            actorRole: 'autonomous',
                            groupId: String(ptLive.id),
                            sessionKey: key,
                            commit: true,
                          });
                          if (!permLive.allowed) {
                            stStream.abortedByPerm = true;
                            return;
                          }
                        }
                      }
                      const nowLive = Date.now();
                      const maxPerMinLive = Number(sendCfgStream.maxSendPerMinute) || 0;
                      const maxPerHrLive = Number(sendCfgStream.maxSendPerHour) || 0;
                      const recMinLive = (stFastLive.sendTimes || []).filter((t) => nowLive - t < 60000).length;
                      const recHrLive = (stFastLive.sendTimes || []).filter((t) => nowLive - t < 3600000).length;
                      if ((maxPerMinLive > 0 && recMinLive + 1 > maxPerMinLive) || (maxPerHrLive > 0 && recHrLive + 1 > maxPerHrLive)) {
                        stStream.abortedByPerm = true;
                        return;
                      }
                      if (stStream.sentCount === 0 && !stStream.actualReplyIdResolved) {
                        stStream.actualReplyIdResolved = true;
                        if (pref.splitMode === 'closed' && pref.replyToMessageId) {
                          stStream.actualReplyId = pref.replyToMessageId;
                        } else if (pref.replyToMessageId && /^-?[1-9]\d*$/.test(pref.replyToMessageId)) {
                          const ptLive = parsePlatformKey(key);
                          try {
                            const resolved = await resolveReplyTargetV2(stFastLive, ptLive?.kind || 'group', ptLive?.id || '', pref.replyToMessageId, ptLive?.platform, { idOnly: true });
                            if (resolved?.messageId) stStream.actualReplyId = resolved.messageId;
                          } catch {}
                        }
                      }
                      const prevAnchorAt = stStream.lastDispatchAt || stStream.lastSentAt;
                      if (stStream.sentCount > 0 && prevAnchorAt > 0) {
                        const pairGap = computeGapsV2([stStream.lastSentText, cleanMsg], 'auto', undefined, undefined, { ...sendCfgStream, adaptiveShortGap: sendCfgStream.adaptiveShortGap !== false })[0] || 0;
                        const remMs = pairGap - (Date.now() - prevAnchorAt);
                        if (remMs > 15) await new Promise((r) => setTimeout(r, remMs));
                      }
                      if (liveTurn?.clock) liveTurn.clock.readyAt ??= Date.now();
                      const stampLive = Date.now();
                      stStream.lastDispatchAt = stampLive;
                      stFastLive.sendTimes.push(stampLive);
                      if (stFastLive.sendTimes.length > 500) stFastLive.sendTimes = stFastLive.sendTimes.slice(-500);
                      try {
                        const sentOne = await sendMessagesV2(
                          key,
                          [cleanMsg],
                          [],
                          stStream.sentCount === 0 ? stStream.actualReplyId : null,
                          null,
                          liveTurn?.replyReceipt ? { onTextAck: (_, text, id) => liveTurn.replyReceipt.ack(rawIdx, text, id) } : undefined,
                        );
                        const sentDoneAt = Date.now();
                        recordSentMessagesV2(key, sentOne);
                        if (!stStream.firstSentAt) stStream.firstSentAt = sentDoneAt;
                        stStream.sentCount += sentOne.length;
                        stStream.streamedRawCount = rawIdx + 1;
                        stStream.lastSentAt = sentDoneAt;
                        stStream.lastSentText = cleanMsg;
                        stStream.sentTexts.push(cleanMsg);
                        recordReplySuccess(stFastLive, stStream.lastSentAt, stStream.lastSentAt, { partial: true });
                        if (sentOne.length > 0) {
                          emitFastReplyLive(api, {
                            sessionId: frame.sessionId,
                            key,
                            turnId: stStream.turnId || activeTurnIds.get(frame.sessionId) || '',
                            entries: sentOne,
                            streamed: true,
                          });
                        }
                        log(`[reserved2] 🚀 流式抢发第 ${stStream.sentCount} 条气泡 ${key}: ${cleanMsg.slice(0, 48)}`);
                      } catch (streamSendErr) {
                        if (liveTurn?.clock) liveTurn.clock.sendFailed = true;
                        const sIdx = stFastLive.sendTimes.indexOf(stampLive);
                        if (sIdx >= 0) stFastLive.sendTimes.splice(sIdx, 1);
                        const errKind = classifyGroupSendError(streamSendErr);
                        if (errKind === 'permanent' || cfg.socialV2?.fastPath?.resumeAfterSendError === false) {
                          stStream.abortedByPerm = true;
                        } else {
                          stStream.abortedBySendErr = true;
                        }
                        if (stStream.sentCount === 0) {
                          try { api?._emitLive?.({ type: 'fast_reply_failed', sessionId: frame.sessionId, key, turnId: stStream.turnId || activeTurnIds.get(frame.sessionId) || '', error: String(streamSendErr?.message ?? streamSendErr).slice(0, 120), at: Date.now() }); } catch {}
                        }
                        log(`[reserved2] 流式首气泡抢发异常 ${key} (${errKind}): ${streamSendErr?.message ?? streamSendErr}`);
                      }
                    });
                  }
                }
              }
            }
            const { ended } = trackTurnEvent(frame.sessionId, frame.event);
            if (ended) {
              let keepPendingRoamCover = false;
              let isSilentTurn = false;
              let continuingLookup = false;
              const clearActiveRoamTurn = (targetKey) => {
                const map = biliRuntime?.activeRoamTurns;
                if (!(map instanceof Map) || !targetKey) return;
                map.delete(targetKey);
                const canon = typeof canonicalV2Key === 'function' ? canonicalV2Key(targetKey) : '';
                if (canon) map.delete(canon);
                const parsed = parsePlatformKey(targetKey);
                if (parsed && (!parsed.platform || parsed.platform === 'qq')) {
                  map.delete(parsed.bareKey);
                  map.delete(`qq:${parsed.bareKey}`);
                }
              };
              try {
              const streamSt = fastStreamStates.get(frame.sessionId) || null;
              const endedTurnId = String(frame.event?.data?.turnId || streamSt?.turnId || activeTurnIds.get(frame.sessionId) || '');
              const replyReceipt = wakeTimings.get(frame.sessionId)?.replyReceipt;
              activeTurnIds.delete(frame.sessionId);
              const { timing: wakeTiming, receipt, clock, priority, backend: startedTurnBackend, autoVoicePreRoll } = wakeTimings.get(frame.sessionId) || {};
              wakeTimings.delete(frame.sessionId);
              fastStreamStates.delete(frame.sessionId);
              if (streamSt?.chain) {
                await streamSt.chain.catch(() => {});
              }
              const activeRoamTurn = (() => {
                const map = biliRuntime?.activeRoamTurns;
                if (!(map instanceof Map) || !key) return null;
                const canon = typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '';
                const hit = map.get(key) || (canon ? map.get(canon) : null) || null;
                if (!hit) return null;
                if (hit.expiresAt > 0 && Date.now() > hit.expiresAt) return null;
                return hit;
              })();
              const silentQueueNow = social.silentTurns.get(frame.sessionId) ?? [];
              const activeSilentHead = silentQueueNow[0] || null;
              isSilentTurn = silentQueueNow.length > 0;
              const allowSilentFastTag = Boolean(activeSilentHead?.allowFastReply);
              let fastEnvelopeHandled = false;
              let fastEnvelopeMatched = false;
              let fastSilentPreBlocked = false;
              let fastReplyFirstSentAt = 0;
              if (
                currentMode === 'reserved2'
                && key
                && (!isSilentTurn || allowSilentFastTag)
                && ended.reason?.kind === 'completed'
                && (cfg.socialV2?.fastPath?.enabled !== false || ['openai-compat', 'gemini-api'].includes(String(frame.event?.data?.backend || startedTurnBackend || '')))
                && !sendToolSucceededSessions.has(frame.sessionId)
                && typeof ended.text === 'string'
                && ended.text.includes('<')
              ) {
                const fastEnv = parseV2FastEnvelope(ended.text);
                if (!fastEnv && streamSt?.sentCount > 0) {
                  const stPartial = getSocialV2State(key);
                  const skipPartialAck = streamSt.throughSeq === 0 || (Boolean(activeRoamTurn) && streamSt.throughSeq == null);
                  if (!skipPartialAck) acknowledgeMessagesV2(stPartial, readThroughSeqV2(stPartial));
                  ensureWakeableV2(stPartial, { key });
                  markReadCalledKeys.add(key);
                  sendToolSucceededSessions.add(frame.sessionId);
                  fastEnvelopeHandled = true;
                  saveSocialV2State({ key });
                }
                if (fastEnv) {
                  fastEnvelopeMatched = true;
                  const stFast = getSocialV2State(key);
                  const nowFast = Date.now();
                  const slRes = await handleFastSilentOrLookupEnvelope({
                    frame, key, fastEnv, stFast, nowFast, activeRoamTurn, clock, priority, wakeTiming,
                    sendFastPokeV2, sendToolSucceededSessions, isSleepingConfigV2, preSleepWaitBlockedV2,
                    requestedReadThroughSeqV2, cancelReplyCheckV2, scheduleReplyCheckV2,
                    v2TurnStartAt, collectors, turnLeaseNoted, pendingSendToolCalls, toolCallNames,
                  });
                  if (slRes.matched) {
                    if (slRes.keepPendingRoamCover) keepPendingRoamCover = true;
                    if (slRes.continuingLookup) continuingLookup = true;
                    if (slRes.earlyReturn) return;
                    if (slRes.fastEnvelopeHandled) fastEnvelopeHandled = true;
                    if (slRes.fastSilentPreBlocked) fastSilentPreBlocked = true;
                  } else if (fastEnv.kind === 'reply' && v2SessionAllowed(key) && v2ToolEnabled('sendMessage') && !socialV2.paused && !shouldBlockSilentReply(key)) {
                    const alreadyStreamedCnt = Number(streamSt?.sentCount) || 0;
                    const streamedRawCnt = Number(streamSt?.streamedRawCount) || 0;
                    const skipUnreadAckReply = fastEnv.throughSeq === 0 || (Boolean(activeRoamTurn) && fastEnv.throughSeq === null);
                    if (streamSt?.poisoned) {
                      fastEnvelopeHandled = true;
                      if (alreadyStreamedCnt > 0) sendToolSucceededSessions.add(frame.sessionId);
                      if (!skipUnreadAckReply) acknowledgeMessagesV2(stFast, readThroughSeqV2(stFast));
                      markReadCalledKeys.add(key);
                      saveSocialV2State({ key });
                    } else if (streamSt?.abortedByPerm) {
                      // 流式阶段遇到权限/禁言(120)/退群(110)永久阻断，停止尾段续发
                    } else {
                      const parsedTarget = parsePlatformKey(key);
                      const isGrp = parsedTarget?.kind === 'group';
                      const grpId = isGrp ? String(parsedTarget.id) : '';
                      const permCheck = streamSt?.permEvaluated
                        ? { allowed: !streamSt.abortedByPerm }
                        : (isGrp
                          ? botPermissions.evaluate({ action: 'sendText', actorRole: 'autonomous', groupId: grpId, sessionKey: key, commit: true })
                          : { allowed: true });
                      if (permCheck.allowed) {
                        const isIdiomWakeReply = String(stFast?.lastWakeReason || '').split(':')[0] === 'idiom_analyze';
                        const idiomPackForward = Boolean(isIdiomWakeReply && cfg.socialV2?.idiomAnalyzer?.packAsForward);
                        const sendCfg = sessionSendConfig(cfg, key, isOwnerChatSessionKey);
                        const maxMsgs = (sendCfg.burstEnabled === false || isIdiomWakeReply) ? 1 : Math.max(1, Number(sendCfg.burstMaxMessages) || 8);
                        const maxChars = isIdiomWakeReply
                          ? Math.max(1200, Number(sendCfg.maxMessageChars) || 500)
                          : Math.max(1, Number(sendCfg.maxMessageChars) || 500);
                        const preExtractedScores = extractAndStripHakimiScoreBlocks(fastEnv.rawBody || '').scoreBlocks;
                        const canonPromiseKey = canonicalV2Key(key) || key;
                        const epFast = alreadyStreamedCnt === 0 && cfg.socialV2?.fastPath?.emptyPromiseGuard !== false
                          ? detectEmptyToolPromise(ended.text, { nonSendToolCount: nonSendToolCounts.get(frame.sessionId) || 0, alreadyRetried: emptyPromiseRetriedKeys.has(canonPromiseKey), hasScoreBlock: preExtractedScores.length > 0 })
                          : { matched: false };
                        if (epFast.matched) {
                          emptyPromiseRetriedKeys.add(canonPromiseKey);
                          armPendingWakeLease(key);
                          v2TurnStartAt.delete(frame.sessionId); collectors.delete(frame.sessionId); turnLeaseNoted.delete(frame.sessionId); nonSendToolCounts.delete(frame.sessionId);
                          keepPendingRoamCover = true;
                          log(`[reserved2] 🛡️ 拦截空头承诺极速气泡 (${key}, 命中="${epFast.matchedPhrase}")，自动追问兑现工具动作`);
                          void deliverPrompt(key, buildEmptyPromiseNudgePrompt({ matchedPhrase: epFast.matchedPhrase, mode: 'v2-pre-send', key, readThroughSeq: readThroughSeqV2(stFast) }), { silent: true, promptPreview: `[empty-promise-guard] ${epFast.matchedPhrase}` }).catch(() => { emptyPromiseRetriedKeys.delete(canonPromiseKey); });
                          return;
                        }
                        let reconciledRawMessages = preExtractedScores.length > 0
                          ? fastEnv.messages.map((m) => extractAndStripHakimiScoreBlocks(m).cleanText).filter(Boolean)
                          : fastEnv.messages;
                        if (preExtractedScores.length > 0 && reconciledRawMessages.length === 0) {
                          reconciledRawMessages = ['🎼 正在为你编曲渲染，稍等一下下喵～'];
                        }
                        if (preExtractedScores.length > 0) {
                          stFast._pendingScoreBlocks = preExtractedScores;
                        }
                        if (streamSt?.sentSentencePrefix && streamedRawCnt > 0) {
                          const trimmedFullBody = String(fastEnv.rawBody || '').trimStart();
                          if (trimmedFullBody.startsWith(streamSt.sentSentencePrefix)) {
                            const afterPrefix = trimmedFullBody
                              .slice(streamSt.sentSentencePrefix.length)
                              .replace(/^\s*\|\|\s*/, '')
                              .trim();
                            const tailParts = afterPrefix
                              ? afterPrefix.split(/\s*\|\|\s*/).map((s) => s.trim()).filter(Boolean)
                              : [];
                            reconciledRawMessages = [streamSt.sentSentencePrefix, ...tailParts];
                          }
                        }
                        const cappedRaw = isIdiomWakeReply
                          ? [reconciledRawMessages.join('\n').trim()].filter(Boolean)
                          : (sendCfg.burstEnabled === false
                            ? [reconciledRawMessages.join(' ')]
                            : reconciledRawMessages.slice(0, maxMsgs));
                        if (!streamSt?.sleepTagNoted && cappedRaw.some((m) => /\[sleep\]/i.test(String(m || '')))) {
                          onOwnerRawSleepTagV2?.(key);
                        }
                        if (typeof sqliteMemory?.applyRoleBondTagsForSession === 'function') {
                          const toExtract = streamedRawCnt > 0 ? cappedRaw.slice(streamedRawCnt) : cappedRaw;
                          for (const rawM of toExtract) {
                            try { sqliteMemory.applyRoleBondTagsForSession(key, String(rawM || '')); } catch {}
                          }
                        }
                        const allSanitized = cappedRaw.map((m) => truncateText(stripHiddenProactiveTags(m), maxChars)).filter(Boolean);
                        let failedFastGuardRes = null;
                        const guardFailed = allSanitized.find((m) => {
                          const g = evaluateReplyGuard(m, { shouldAudit: shouldAuditKey(key), hasKnownTokenFragment });
                          if (!g.allowed) { failedFastGuardRes = g; return true; }
                          return false;
                        });
                        if (guardFailed) {
                          fastEnvelopeHandled = true;
                          if (alreadyStreamedCnt > 0) sendToolSucceededSessions.add(frame.sessionId);
                          const fastReason = failedFastGuardRes?.reason || '疑似敏感路径/令牌/系统指令片段';
                          const fastSafePreview = sanitizeInterceptPreview(guardFailed, { redactSensitiveText, hasKnownTokenFragment });
                          log(`⚠️ [reply-guard] 极速标签回复被安全策略拦截 (${key})，${fastReason}`);
                          appendActivity(`${key} 极速标签回复被安全守卫拦截（${fastReason}）${fastSafePreview ? `｜摘要：${fastSafePreview}` : ''}`);
                          await notifyInterceptedReply({
                            key,
                            rawText: guardFailed,
                            reason: `极速标签回复：${fastReason}`,
                            cfg,
                            sendToQQ,
                            redactSensitiveText,
                            hasKnownTokenFragment,
                            cooldownMap: interceptOwnerCooldowns,
                            sendSessionNotice: false,
                            log,
                          });
                          if (!skipUnreadAckReply) acknowledgeMessagesV2(stFast, readThroughSeqV2(stFast));
                          markReadCalledKeys.add(key);
                          saveSocialV2State({ key });
                        } else {
                          const rawRemaining = cfg.socialV2?.fastPath?.alignStreamedText !== false
                            ? alignStreamedTailBubbles(cappedRaw, streamSt?.sentTexts, streamedRawCnt, (m) => truncateText(stripHiddenProactiveTags(m), maxChars).trim())
                            : (streamedRawCnt > 0 ? cappedRaw.slice(streamedRawCnt) : cappedRaw);
                          let bubbles = rawRemaining.map((m) => truncateText(stripHiddenProactiveTags(m), maxChars)).filter(Boolean);
                          const kaomojiCfg = normalizeKaomojiConfig(cfg.socialV2?.kaomoji ?? DEFAULT_KAOMOJI_CONFIG);
                          const hasPh = bubbles.some((m) => /\{\{\s*k\s*[:：]/i.test(m));
                          if (!kaomojiCfg.enabled) {
                            bubbles = bubbles.map((m) => stripKaomojiFromText(stripKaomojiPlaceholders(m)) || stripKaomojiPlaceholders(m)).filter(Boolean);
                          } else if (hasPh || fastEnv.kaomoji) {
                            const kAllowed = streamSt?.kaomojiEvaluated
                              ? Boolean(streamSt.kaomojiAllowed)
                              : Boolean(evaluateKaomojiTurnGate(stFast, kaomojiCfg)?.allowed);
                            if (!kAllowed) {
                              if (hasPh) bubbles = bubbles.map((m) => stripKaomojiPlaceholders(m)).filter(Boolean);
                            } else if (hasPh) {
                              bubbles = bubbles.map((m) => replaceKaomojiPlaceholders(m));
                            } else if (fastEnv.kaomoji && bubbles.length > 0) {
                              const sample = pickKaomojiSample(fastEnv.kaomoji);
                              if (sample && (bubbles[bubbles.length - 1].length + 1 + sample.length) <= maxChars) {
                                bubbles[bubbles.length - 1] = `${bubbles[bubbles.length - 1]} ${sample}`;
                              }
                            }
                          }
                          const maxPerMin = Number(sendCfg.maxSendPerMinute) || 0;
                          const maxPerHr = Number(sendCfg.maxSendPerHour) || 0;
                          const contRate = evaluateContinuationRateLimit({
                            sendTimes: stFast.sendTimes,
                            now: nowFast,
                            maxPerMin,
                            maxPerHr,
                            alreadyStreamedCnt,
                            requestedCount: bubbles.length,
                          });
                          if (contRate.allowedCount < bubbles.length) {
                            bubbles = bubbles.slice(0, contRate.allowedCount);
                          }
                          if ((bubbles.length > 0 && !contRate.rateBlocked) || alreadyStreamedCnt > 0) {
                            for (let i = 0; i < bubbles.length; i++) stFast.sendTimes.push(nowFast);
                            if (stFast.sendTimes.length > 500) stFast.sendTimes = stFast.sendTimes.slice(-500);
                            let actualReplyId = null;
                            if (!idiomPackForward && alreadyStreamedCnt === 0 && fastEnv.replyToMessageId && /^-?[1-9]\d*$/.test(fastEnv.replyToMessageId)) {
                              try {
                                const resolved = await resolveReplyTargetV2(stFast, parsedTarget?.kind || 'group', parsedTarget?.id || '', fastEnv.replyToMessageId, parsedTarget?.platform, { idOnly: true });
                                if (resolved?.messageId) actualReplyId = resolved.messageId;
                              } catch {}
                            }
                            let effStickerId = isIdiomWakeReply ? '' : (fastEnv.stickerId || '');
                            let shouldSendFastSticker = false;
                            if (!isIdiomWakeReply && effStickerId && cfg.socialV2?.sticker?.enabled !== false && v2ToolEnabled('sendSticker')) {
                              const sGate = evaluateStickerTurnGate(stFast, cfg.socialV2?.sticker?.sendProbability);
                              if (sGate.allowed) shouldSendFastSticker = true;
                            } else if (
                              !isIdiomWakeReply
                              && !effStickerId
                              && cfg.socialV2?.smartChime && typeof cfg.socialV2.smartChime === 'object'
                              && cfg.socialV2?.sticker?.enabled !== false
                              && v2ToolEnabled('sendSticker')
                              && typeof getStickerEntries === 'function'
                            ) {
                              const rawEntries = getStickerEntries() || [];
                              const visibleStickers = typeof getVisibleStickerEntries === 'function'
                                ? getVisibleStickerEntries(rawEntries, key)
                                : rawEntries;
                              const pickedSticker = pickContextualAutoSticker({
                                kind: parsedTarget?.kind || 'group',
                                config: cfg.socialV2.smartChime,
                                stickerEntries: visibleStickers,
                                replyText: (bubbles.length ? bubbles : [streamSt?.lastSentText || '']).join(' '),
                                recentMessages: stFast.recentMessages,
                                currentKey: key,
                                lastStickerId: stFast.lastAutoStickerId || '',
                              });
                              if (pickedSticker?.id) {
                                const sGate = evaluateStickerTurnGate(stFast, cfg.socialV2?.sticker?.sendProbability);
                                if (sGate.allowed) {
                                  effStickerId = String(pickedSticker.id);
                                  stFast.lastAutoStickerId = effStickerId;
                                  shouldSendFastSticker = true;
                                }
                              }
                            }
                            const stickerGap = Number.isFinite(Number(sendCfg.stickerGapMs))
                              ? Math.min(3000, Math.max(0, Math.round(Number(sendCfg.stickerGapMs))))
                              : 240;
                            const sendFastSticker = async (inlineOnChain = false) => {
                              if (stickerGap > 0) await new Promise((r) => setTimeout(r, stickerGap));
                              const sRes = await sendStickerV2(key, effStickerId, inlineOnChain ? { inlineOnCurrentChain: true, customDelayMs: 0 } : {});
                              const entry = sRes?.entry || { id: effStickerId };
                              const sLabel = entry?.desc || entry?.localNote || '表情包';
                              const stickerLiveText = truncateText(`[表情包:${sLabel}]`, 200);
                              stFast.recentMessages.push(buildAssistantStickerRecord({
                                messageId: sRes?.messageId,
                                entry,
                                fallbackId: effStickerId,
                                stickerLiveText,
                              }));
                              const rLim = Number(cfg.socialV2?.context?.recentLimit) || 100;
                              if (stFast.recentMessages.length > rLim) stFast.recentMessages.splice(0, stFast.recentMessages.length - rLim);
                              saveSocialV2State({ key });
                              emitFastReplyLive(api, {
                                sessionId: frame.sessionId,
                                key,
                                turnId: endedTurnId,
                                text: stickerLiveText,
                                streamed: false,
                              });
                            };
                            if (bubbles.length > 0 && Array.isArray(stFast?.recentMessages) && stFast.recentMessages.length > 0) {
                              const nowFastEcho = Date.now();
                              const nonEchoFast = bubbles.filter((b) => !hasRecentCrossChannelEcho(stFast.recentMessages, b, { targetChannel: 'text', nowMs: nowFastEcho }));
                              if (nonEchoFast.length < bubbles.length) { log(`[tts] ${key} 极速标签检测到 20 秒内已发相同语音条，已过滤 ${bubbles.length - nonEchoFast.length} 条重复文字气泡`); bubbles.splice(0, bubbles.length, ...nonEchoFast); }
                            }
                            try {
                              let acceptedTailCnt = 0;
                              if (bubbles.length > 0) {
                                let autoVoiceHandled = false;
                                if (!isIdiomWakeReply && alreadyStreamedCnt === 0 && canSessionAutoVoice(key)) {
                                  const preRolledVal = autoVoicePreRoll;
                                  const autoVoiceCheck = shouldConvertReplyToAutoVoice({
                                    kind: parsedTarget?.kind || 'group',
                                    messages: bubbles,
                                    config: cfg.socialV2?.smartChime,
                                    ttsEnabled: true,
                                    hasAt: false,
                                    hasReply: Boolean(actualReplyId),
                                    rng: typeof preRolledVal === 'number' ? () => preRolledVal : autoVoiceRng,
                                  });
                                  if (autoVoiceCheck.convert) {
                                    if (clock) clock.readyAt ??= Date.now();
                                    let avGuard = null;
                                    try {
                                      const autoVoiceTimeoutMs = resolveAutoVoiceTimeoutMs(cfg.socialV2?.smartChime, cfg.socialV2?.voice?.tts);
                                      const autoVoiceTone = String(fastEnv.voiceTone || '').trim();
                                      const vRes = await raceAutoVoiceWithTimeout((signal, guard) => { avGuard = guard; return speakVoiceV2(key, bubbles[0], { signal, autoVoiceGuard: guard, isAutoVoice: true, ...(autoVoiceTone ? { instructions: autoVoiceTone } : {}) }); }, autoVoiceTimeoutMs);
                                      if (vRes?.ok) {
                                        autoVoiceHandled = true;
                                        fastReplyFirstSentAt = Date.now();
                                        acceptedTailCnt = 1;
                                        const liveEntry = vRes.fallbackText
                                          ? String(vRes.cleanText || bubbles[0])
                                          : `[语音] ${String(vRes.cleanText || bubbles[0])}`;
                                        if (vRes.fallbackText) {
                                          const stFb = getSocialV2State(key);
                                          if (stFb) stFb.lastDeliveryFeedback = { mode: 'voice_fallback_text', at: Date.now() };
                                        }
                                        emitFastReplyLive(api, {
                                          sessionId: frame.sessionId,
                                          key,
                                          turnId: endedTurnId,
                                          entries: [liveEntry],
                                          streamed: false,
                                        });
                                      }
                                    } catch (vErr) {
                                      if (avGuard?.voiceCommitted) { autoVoiceHandled = true; acceptedTailCnt = 1; }
                                      else {
                                        avGuard?.markTextFallback?.();
                                        const stFb = getSocialV2State(key);
                                        if (stFb) stFb.lastDeliveryFeedback = { mode: 'voice_fallback_text', at: Date.now() };
                                        globalThis.__hakimiDecisionTrace?.record?.({ key, category: 'voice', outcome: 'degraded', stage: 'tts_timeout_fallback', reason: `自动转语音降级为纯文本：${vErr?.message ?? vErr}`, detail: String(bubbles[0] || '').slice(0, 80), actionHint: { label: '调整语音超时与引擎', view: 'persona', targetId: 'section-voice-tts' } });
                                        log(`[tts] ${key} 极速标签回复自动转语音降级为文字发送（${vErr?.message ?? vErr}）`);
                                      }
                                    }
                                  }
                                }
                                if (autoVoiceHandled) {
                                  if (shouldSendFastSticker) {
                                    try { await sendFastSticker(false); } catch {}
                                  }
                                } else {
                                  const tailAnchorAt = streamSt?.lastDispatchAt || streamSt?.lastSentAt || 0;
                                  if (alreadyStreamedCnt > 0 && tailAnchorAt > 0) {
                                    const adaptiveFastSendCfg = { ...sendCfg, adaptiveShortGap: sendCfg.adaptiveShortGap !== false };
                                    const leadGap = computeGapsV2([streamSt.lastSentText, bubbles[0]], 'auto', undefined, undefined, adaptiveFastSendCfg)[0] || 0;
                                    const remGap = leadGap - (Date.now() - tailAnchorAt);
                                    if (remGap > 15) await new Promise((r) => setTimeout(r, remGap));
                                  }
                                  const delays = computeGapsV2(bubbles, 'auto', undefined, undefined, { ...sendCfg, adaptiveShortGap: sendCfg.adaptiveShortGap !== false });
                                  const useFastRet = sendCfg.fastReturnAfterFirst !== false;
                                  const trackTail = useFastRet && (bubbles.length > 1 || shouldSendFastSticker) && ownerContext?.isTargetKey?.(key);
                                  if (trackTail) ownerContext.beginTailDelivery(key);
                                  let firstFastEmitted = false;
                                  const deferredTailLive = [];
                                  if (clock && bubbles.length) clock.readyAt ??= Date.now();
                                  const sentFast = await sendMessagesV2(key, bubbles, delays, actualReplyId, null, {
                                    forwardMode: isIdiomWakeReply ? (idiomPackForward ? 'force' : 'never') : undefined,
                                    returnAfterFirst: useFastRet,
                                    onTextAck: replyReceipt ? (i, text, id) => replyReceipt.ack(streamedRawCnt + i, text, id) : undefined,
                                    onTailFinish: trackTail ? () => ownerContext.finishTailDelivery(key) : undefined,
                                    onFirstBubbleSent: (at) => { fastReplyFirstSentAt = at; },
                                    onTailBubbleSent: (msg, msgIdStr) => {
                                      const single = [msg];
                                      single.messageIds = [msgIdStr];
                                      recordSentMessagesV2(key, single);
                                      if (!firstFastEmitted) {
                                        deferredTailLive.push(msg);
                                      } else {
                                        emitFastReplyLive(api, {
                                          sessionId: frame.sessionId,
                                          key,
                                          turnId: endedTurnId,
                                          text: msg,
                                          streamed: false,
                                        });
                                      }
                                    },
                                    onTailBubbleFailed: () => {
                                      replyReceipt?.cancel();
                                      const idx = stFast.sendTimes.indexOf(nowFast);
                                      if (idx >= 0) stFast.sendTimes.splice(idx, 1);
                                      saveSocialV2State({ key });
                                    },
                                    ...(useFastRet && shouldSendFastSticker ? {
                                      afterTail: async () => {
                                        try { await sendFastSticker(true); } catch {}
                                      },
                                    } : {}),
                                  });
                                  const fastSentDoneAt = Date.now();
                                  if (sentFast.length > 0 && !fastReplyFirstSentAt) {
                                    fastReplyFirstSentAt = fastSentDoneAt;
                                  }
                                  recordSentMessagesV2(key, sentFast);
                                  firstFastEmitted = true;
                                  if (sentFast.length > 0 || deferredTailLive.length > 0) {
                                    emitFastReplyLive(api, {
                                      sessionId: frame.sessionId,
                                      key,
                                      turnId: endedTurnId,
                                      entries: [...sentFast, ...deferredTailLive],
                                      streamed: false,
                                    });
                                  }
                                  acceptedTailCnt = sentFast.length + (sentFast?.tailScheduled ? (Number(sentFast.queuedTailCount) || 0) : 0);
                                  if (shouldSendFastSticker && sentFast.length > 0 && !(sentFast?.tailScheduled && useFastRet)) {
                                    try { await sendFastSticker(false); } catch {}
                                  }
                                }
                              } else if (shouldSendFastSticker && alreadyStreamedCnt > 0) {
                                try { await sendFastSticker(false); } catch {}
                              }
                              if (replyReceipt && !preExtractedScores.length && !activeRoamTurn && !isIdiomWakeReply
                                && !clock?.sendFailed && !pendingSendToolCalls.get(frame.sessionId)?.size
                                && fastEnv.messages.every(text => evaluateReplyGuard(text, {
                                  shouldAudit: shouldAuditKey(key), hasKnownTokenFragment,
                                }).allowed && !SENSITIVE_RE.test(text))) {
                                replyReceipt.seal(fastEnv, streamSt, bubbles.length, frame.event.data);
                              }
                              if (fastEnv.pokeTarget && typeof sendFastPokeV2 === 'function') {
                                try {
                                  await sendFastPokeV2(key, fastEnv.pokeTarget);
                                } catch (pokeErr) {
                                  log(`[reserved2] 极速回复标签顺带拍一拍失败 ${key}: ${pokeErr?.message ?? pokeErr}`);
                                }
                              }
                              if (
                                !ownerContext?.isTargetKey?.(key)
                                && (fastEnv.affectionDelta !== undefined || fastEnv.affectionTrustDelta !== undefined || fastEnv.affectionIntimacyDelta !== undefined)
                                && typeof sqliteMemory?.applyAffectionDelta === 'function'
                              ) {
                                try {
                                  const poolMsgs = [...(Array.isArray(stFast.unread) ? stFast.unread : []), ...(Array.isArray(stFast.recentMessages) ? stFast.recentMessages : [])]
                                    .filter((m) => m && !m.isSelf);
                                  const wantTgt = String(fastEnv.affectionTarget || '').trim();
                                  const matchedMsg = (wantTgt
                                    ? poolMsgs.findLast((m) => String(m.userId || '') === wantTgt || String(m.sender || '').includes(wantTgt))
                                    : null) || poolMsgs.at(-1) || null;
                                  const tgtUserId = matchedMsg?.userId ? String(matchedMsg.userId) : (!isGrp ? String(parsedTarget?.id || '') : '');
                                  const tgtNick = String(matchedMsg?.sender || wantTgt || tgtUserId || '').trim();
                                  if (tgtUserId || tgtNick) {
                                    applyFastAffection(sqliteMemory, companionState, fastEnv, isGrp ? grpId : '', tgtUserId, tgtNick);
                                    stFast.lastAffectionEvalAt = nowFast;
                                  }
                                } catch {}
                              }
                              let markedCnt = 0;
                              if (!skipUnreadAckReply) {
                                let effSeq = readThroughSeqV2(stFast);
                                if (fastEnv.throughSeq !== null) {
                                  try {
                                    effSeq = requestedReadThroughSeqV2(stFast, { throughSeq: fastEnv.throughSeq }, true);
                                  } catch {}
                                }
                                markedCnt = acknowledgeMessagesV2(stFast, effSeq);
                              }
                              const preBlocked = isSleepingConfigV2(stFast.wakeConfig) && preSleepWaitBlockedV2(stFast, key);
                              const doneFastAt = Date.now();
                              if (!preBlocked) {
                                if (!stFast.wakeConfig.infinite && !stFast.wakeConfig.sleepUntil) stFast.wakeConfig.infinite = true;
                                ensureWakeableV2(stFast, { key });
                                stFast.wakeConfig.confirmedAt = doneFastAt;
                                stFast.wakeConfig.confirmedBy = alreadyStreamedCnt > 0 ? 'fast_tag_stream_reply' : 'fast_tag_reply';
                                cancelReplyCheckV2(key);
                                markReadCalledKeys.add(key);
                              } else {
                                scheduleReplyCheckV2(key);
                              }
                              recordReplySuccess(stFast, (Number(streamSt?.lastSentAt) > 0 && bubbles.length === 0)
                                ? Number(streamSt.lastSentAt)
                                : (fastReplyFirstSentAt || doneFastAt), doneFastAt);
                              sendToolSucceededSessions.add(frame.sessionId);
                              fastEnvelopeHandled = true;
                              saveSocialV2State({ key });
                              const totalAccepted = alreadyStreamedCnt + acceptedTailCnt;
                              const totalPlanned = alreadyStreamedCnt + bubbles.length;
                              const firstPreview = (streamSt?.sentTexts?.[0] || bubbles[0] || '').slice(0, 60);
                              log(`[reserved2] ⚡ 单轮极速标签发送 ${key}: 成功 ${totalAccepted}/${totalPlanned} 条${alreadyStreamedCnt > 0 ? ` (流式抢发${alreadyStreamedCnt}条)` : ''}${shouldSendFastSticker ? ' (+1表情)' : ''} (一步标已读 ${markedCnt} 条)`);
                              appendActivity(`${key} [reserved2] 极速单轮回复：${firstPreview}${totalPlanned > 1 ? `（共${totalPlanned}条）` : ''}`);
                            } catch (fastErr) {
                              if (clock) clock.sendFailed = true;
                              for (let i = 0; i < bubbles.length; i++) {
                                const idx = stFast.sendTimes.indexOf(nowFast);
                                if (idx >= 0) stFast.sendTimes.splice(idx, 1);
                              }
                              saveSocialV2State({ key });
                              log(`[reserved2] 极速标签发送失败 ${key}: ${fastErr?.message ?? fastErr}`);
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
              if (currentMode === 'reserved2' && key && !isSilentTurn) {
                finalizeTurnMetricsAndRollover({
                  frame, key, ended, streamSt, fastReplyFirstSentAt, fastEnvelopeHandled, fastSilentPreBlocked,
                  activeRoamTurn, wakeTiming, receipt, clock, isAgyBackend, elasticRollover, runtimeMetrics,
                  v2TurnStartAt, sendToolSucceededSessions,
                });
              }
              const prevTurnStartAt = v2TurnStartAt.get(frame.sessionId) ?? 0;
              v2TurnStartAt.delete(frame.sessionId);
              collectors.delete(frame.sessionId);
              turnLeaseNoted.delete(frame.sessionId);
              if (key) {
                finalizeDeferredFactCheckCache(pendingFactCheckByKey, key, factCheckStore, log);
                botPermissions.resetTurnCounters(key);
              }
              const sendToolSucceeded = sendToolSucceededSessions.has(frame.sessionId);
              const turnNonSendTools = nonSendToolCounts.get(frame.sessionId) || 0;
              nonSendToolCounts.delete(frame.sessionId);
              sendToolSucceededSessions.delete(frame.sessionId);
              pendingSendToolCalls.delete(frame.sessionId);
              toolCallNames.delete(frame.sessionId);
              const isFarewell = social.exitingSessions.has(frame.sessionId);
              if (isFarewell) social.exitingSessions.delete(frame.sessionId);
              const silentQueue = social.silentTurns.get(frame.sessionId) ?? [];
              const silentNow = Date.now();
              if (activeSilentHead) {
                const idx = silentQueue.indexOf(activeSilentHead);
                if (idx >= 0) silentQueue.splice(idx, 1);
                while (silentQueue.length && silentQueue[0]?.ts && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS) {
                  silentQueue.shift();
                }
                if (silentQueue.length > 0) social.silentTurns.set(frame.sessionId, silentQueue);
                else social.silentTurns.delete(frame.sessionId);
                log(allowSilentFastTag ? `后台提醒 turn 结束 (${key})` : `摘要投喂 turn 结束，静默 (${key})`);
                return;
              }
              while (silentQueue.length && silentQueue[0]?.ts && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS) {
                silentQueue.shift();
              }
              if (silentQueue.length > 0) {
                silentQueue.shift();
                if (silentQueue.length > 0) social.silentTurns.set(frame.sessionId, silentQueue);
                else social.silentTurns.delete(frame.sessionId);
                log(`摘要投喂 turn 结束，静默 (${key})`);
                return;
              }
              const hadExplicitMarkRead = markReadCalledKeys.has(key);
              const hadExplicitWakeConfig = wakeConfigUpdatedKeys.has(key);
              const postWake = handleTurnPostWakeSettlement({
                key,
                ended,
                prevTurnStartAt,
                fastEnvelopeHandled,
                fastSilentPreBlocked,
                sendToolSucceeded,
                turnNonSendTools,
                emptyPromiseRetriedKeys,
                hadExplicitMarkRead,
                hadExplicitWakeConfig,
              });
              if (postWake?.nudgedFollowup) return;
              await handleLegacyOrFallbackTurnEnd({
                key,
                ended,
                isFarewell,
                sendToolSucceeded,
                fastEnvelopeHandled,
                fastEnvelopeMatched,
                hadExplicitMarkRead,
                hadExplicitWakeConfig,
                activeRoamTurn,
              });
              } finally {
                if (!keepPendingRoamCover && key) {
                  clearPendingRoamCover(key);
                  clearActiveRoamTurn(key);
                }
                if (key && !isSilentTurn && !continuingLookup && ownerContext?.isTargetKey?.(key)) {
                  if (ended.reason?.kind === 'completed') ownerContext.markTurnCompleted(key);
                  else ownerContext.clearActiveTurn(key);
                }
              }
            }
          } else {
            await handleMuxControlRequestFrame(envelope, frame);
          }
  }

  return {
    cancelPendingEntry,
    handlePendingAnswer,
    handleRecallNotice,
    handleInlineHostLookup,
    registerPending,
    trackTurnEvent,
    processMuxEnvelope,
    createMuxSessionDispatcher,
    pumpMux,
  };
}
