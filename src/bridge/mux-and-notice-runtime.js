import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import { assembleStreamingHandler } from '../v5/mux-streaming.js';
import { raceAutoVoiceWithTimeout, resolveAutoVoiceTimeoutMs } from './outbound-reply-pipeline.js';
import { createMuxSessionState } from './v5-mux-session-state.js';
import { truncateText } from '../md-to-plain.js';
import { parseV2FastEnvelope } from '../v5/fast-envelope.js';
import { extractAndStripHakimiScoreBlocks } from '../v5/turn-rollover.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { shouldConvertReplyToAutoVoice } from '../group-enhancements.js';
import { handleControl, reasonIsValid, describeError } from './v5-envelope-context.js';
import { envelopeServices, startCompletion, newProgress } from './v5-envelope-context.js';
import { skipUnreadAck, makePlan, nudge, rejectUnsafe, chooseBubbles, completeTurn } from './v5-envelope-plan.js';
import { planSticker, suppressEcho, sealReceipt, recordAffection, handleDeliveryFailure } from './v5-envelope-extras.js';
export function createMuxAndNoticeRuntime(ports) {
  return assembleMuxAndNoticeRuntime({
    muxConfig: ports,
    muxTurnState: ports,
    muxServices: ports,
    muxDelivery: ports,
    muxPolicy: ports,
    muxReplies: ports,
    muxLifecycle: ports,
  });
}
export function assembleMuxAndNoticeRuntime(parts) {
  const state = createMuxSessionState(parts, processMuxEnvelope);
  const {
    cancelPendingEntry,
    handlePendingAnswer,
    handleRecallNotice,
    registerPending,
    handleInlineHostLookup,
    trackTurnEvent,
    createMuxSessionDispatcher,
    pumpMux,
  } = state;
  const handleEnvelope = createEnvelopeHandler(parts, state, createDeltaHandler(parts, state));
  async function processMuxEnvelope(envelope) {
    return handleEnvelope(envelope);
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
function createDeltaHandler(
  parts,
  { isTurnAutoVoiceReserved, emitFastReplyLive, fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys },
) {
  const { isOwnerChatSessionKey } = parts.muxConfig;
  const { sendToolSucceededSessions, pendingSendToolCalls } = parts.muxTurnState;
  const { sqliteMemory, botPermissions, canonicalV2Key, getSocialV2State } = parts.muxServices;
  const { isCurrentSession } = parts.muxDelivery;
  const { v2SessionAllowed, v2ToolEnabled, shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment } = parts.muxPolicy;
  const { readThroughSeqV2, resolveReplyTargetV2, prewarmAutoVoiceV2 = null, computeGapsV2, sendMessagesV2, recordSentMessagesV2 } = parts.muxReplies;
  const { onOwnerRawSleepTagV2, appendActivity, log } = parts.muxLifecycle;
  return assembleStreamingHandler({
    session: {
      isOwnerChatSessionKey,
      sendToolSucceededSessions,
      pendingSendToolCalls,
      sqliteMemory,
      botPermissions,
      canonicalV2Key,
      getSocialV2State,
      isCurrentSession,
      v2SessionAllowed,
      v2ToolEnabled,
    },
    guard: { shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment, readThroughSeqV2, resolveReplyTargetV2, prewarmAutoVoiceV2 },
    delivery: {
      prepareBubble(stStream, cleanMsg) {
        if (stStream.splitMode === 'sentence') {
          cleanMsg = String(cleanMsg || '').replace(/[，；]+$/u, '');
        }
        cleanMsg = String(cleanMsg || '').trim();
        return cleanMsg;
      },
      async markDispatch(stStream, cleanMsg, sendCfgStream, clock) {
        const prevAnchorAt = stStream.lastDispatchAt || stStream.lastSentAt;
        if (stStream.sentCount > 0 && prevAnchorAt > 0) {
          const pairGap =
            computeGapsV2([stStream.lastSentText, cleanMsg], 'auto', undefined, undefined, {
              ...sendCfgStream,
              adaptiveShortGap: sendCfgStream.adaptiveShortGap !== false,
            })[0] || 0;
          const remMs = pairGap - (Date.now() - prevAnchorAt);
          if (remMs > 15) await new Promise((r) => setTimeout(r, remMs));
        }
        if (clock) clock.readyAt ??= Date.now();
        const stampLive = Date.now();
        stStream.lastDispatchAt = stampLive;
        return stampLive;
      },
      sendMessagesV2,
      recordSentMessagesV2,
      onOwnerRawSleepTagV2,
      appendActivity,
      log,
    },
    progress: { fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys, isTurnAutoVoiceReserved, emitFastReplyLive },
  });
}
function createEnvelopeHandler(parts, state, delta) {
  const services = envelopeServices(parts, state, delta);
  const {
    getCfg,
    getApi,
    getIsAgyBackend,
    getCurrentMode,
    getSocial,
    getSocialV2,
    handleSessionSnapshot,
    recordSessionUsage,
    biliRuntime,
    reverse,
    handleLearnerSessionEvent,
    isCurrentSession,
    startTurn,
    recordToolEvent,
    processStreamingDelta,
    trackTurnEvent,
    handleMuxControlRequestFrame,
  } = services;
  function releaseBiliTurn(id) {
    const turns = biliRuntime.activeTurns;
    const cur = turns.get(id);
    if (cur === undefined) return;
    const remaining = (typeof cur === 'object' ? Number(cur?.count) || 0 : 1) - 1;
    if (remaining <= 0) turns.delete(id);
    else turns.set(id, { count: remaining, updatedAt: Date.now() });
  }
  return async function processMuxEnvelope(envelope) {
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
      if (frame.event.type === 'turn/end') releaseBiliTurn(frame.sessionId);
      const key = reverse.get(frame.sessionId);
      if (!key) {
        handleLearnerSessionEvent(frame);
        return;
      }
      if (!isCurrentSession(key, frame.sessionId)) return;
      const controlled = handleControl({ services, key, frame, cfg, currentMode, socialV2 }, trackTurnEvent);
      if (controlled) return controlled;
      if (frame.event.type === 'turn/start') {
        startTurn(frame, key, currentMode, socialV2);
      }
      if (frame.event.type === 'tool/call' || frame.event.type === 'tool/result') {
        recordToolEvent(frame, key);
      }
      if (frame.event.type === 'assistant/text_delta') processStreamingDelta({ frame, key, cfg, api, currentMode, social, socialV2 });
      const { ended, persisted, acknowledge } = trackTurnEvent(frame.sessionId, frame.event);
      if (persisted) await persisted;
      if (ended && reasonIsValid(ended)) {
        await finishTurn({ services, frame, key, ended, cfg, api, isAgyBackend, currentMode, social, socialV2 });
        if (isCurrentSession(key, frame.sessionId)) await acknowledge();
      }
    } else {
      await handleMuxControlRequestFrame(envelope, frame);
    }
  };
}
async function finishTurn(input) {
  const { frame, key, social, ended, services } = input;
  const { findActiveRoamTurn, clearPendingRoamCover, clearActiveRoamTurn, ownerContext } = services;
  const progress = newProgress();
  try {
    const initial = startCompletion(input, progress);
    const { streamSt } = initial;
    if (streamSt?.chain) {
      await streamSt.chain.catch((cause) => fallbackChannel.publish('bridge.mux-and-notice-runtime:fallback:finishTurn', cause));
    }
    const activeRoamTurn = findActiveRoamTurn(key);
    const silentQueueNow = social.silentTurns.get(frame.sessionId) ?? [];
    progress.isSilentTurn = silentQueueNow.length > 0;
    const turn = { ...initial, activeRoamTurn };
    if (shouldUseFastPath(turn) && (await handleFast(turn))) return;
    await completeTurn(turn);
  } finally {
    if (!progress.keepPendingRoamCover && key) {
      clearPendingRoamCover(key);
      clearActiveRoamTurn(key);
    }
    if (key && !progress.isSilentTurn && !progress.continuingLookup && ownerContext?.isTargetKey?.(key)) {
      if (ended.reason?.kind === 'completed') ownerContext.markTurnCompleted(key);
      else ownerContext.clearActiveTurn(key);
    }
  }
}
function shouldUseFastPath(input) {
  const { sendToolSucceededSessions } = input.services;
  const { currentMode, key, ended, cfg, frame, startedTurnBackend, progress } = input;
  const backend = String(frame.event?.data?.backend || startedTurnBackend || '');
  return (
    currentMode === 'reserved2' &&
    key &&
    !progress.isSilentTurn &&
    !input.streamSt?.deliveryUnknown &&
    ended.reason?.kind === 'completed' &&
    (cfg.socialV2?.fastPath?.enabled !== false || backend === 'codex-cli' || ['openai-compat', 'gemini-api'].includes(backend)) &&
    !sendToolSucceededSessions.has(frame.sessionId) &&
    typeof ended.text === 'string' &&
    ended.text.includes('<')
  );
}
async function handleFast(input) {
  const {
    getSocialV2State,
    acknowledgeMessagesV2,
    readThroughSeqV2,
    ensureWakeableV2,
    markReadCalledKeys,
    sendToolSucceededSessions,
    saveSocialV2State,
    handleFastSilentOrLookupEnvelope,
    sendFastPokeV2,
    isSleepingConfigV2,
    preSleepWaitBlockedV2,
    requestedReadThroughSeqV2,
    cancelReplyCheckV2,
    scheduleReplyCheckV2,
    v2TurnStartAt,
    collectors,
    turnLeaseNoted,
    pendingSendToolCalls,
    toolCallNames,
    v2SessionAllowed,
    v2ToolEnabled,
    shouldBlockSilentReply,
  } = input.services;
  const { ended, streamSt, key, frame, activeRoamTurn, clock, priority, wakeTiming, socialV2, progress } = input;
  const fastEnv = parseV2FastEnvelope(ended.text);
  if (!fastEnv && streamSt && streamSt.sentCount > 0) {
    const stPartial = getSocialV2State(key);
    if (!skipUnreadAck(input, { zero: streamSt.throughSeq === 0, implicit: streamSt.throughSeq == null }))
      acknowledgeMessagesV2(stPartial, readThroughSeqV2(stPartial));
    ensureWakeableV2(stPartial, { key });
    markReadCalledKeys.add(key);
    sendToolSucceededSessions.add(frame.sessionId);
    progress.fastEnvelopeHandled = true;
    saveSocialV2State({ key });
  }
  if (fastEnv) {
    progress.fastEnvelopeMatched = true;
    const stFast = getSocialV2State(key);
    const nowFast = Date.now();
    const slRes = await handleFastSilentOrLookupEnvelope({
      frame,
      key,
      fastEnv,
      stFast,
      nowFast,
      activeRoamTurn,
      clock,
      priority,
      wakeTiming,
      sendFastPokeV2,
      sendToolSucceededSessions,
      isSleepingConfigV2,
      preSleepWaitBlockedV2,
      requestedReadThroughSeqV2,
      cancelReplyCheckV2,
      scheduleReplyCheckV2,
      v2TurnStartAt,
      collectors,
      turnLeaseNoted,
      pendingSendToolCalls,
      toolCallNames,
    });
    if (slRes.matched) {
      if (slRes.keepPendingRoamCover) progress.keepPendingRoamCover = true;
      if (slRes.continuingLookup) progress.continuingLookup = true;
      if (slRes.earlyReturn) return true;
      if (slRes.fastEnvelopeHandled) progress.fastEnvelopeHandled = true;
      if (slRes.fastSilentPreBlocked) progress.fastSilentPreBlocked = true;
    } else if (fastEnv.kind === 'reply' && v2SessionAllowed(key) && v2ToolEnabled('sendMessage') && !socialV2.paused && !shouldBlockSilentReply(key)) {
      return dispatchReply({ ...input, fastEnv, stFast, nowFast });
    }
  }
  return false;
}
async function dispatchReply(input) {
  const plan = makePlan(input);
  if (!plan) return false;
  if (nudge(plan)) return true;
  const filtered = filterReply(plan);
  const intercepted = rejectUnsafe(filtered);
  if (intercepted) {
    await intercepted;
    return false;
  }
  const batch = chooseBubbles(filtered);
  if (batch) await deliverBatch(batch);
  return false;
}
function filterReply(input) {
  const { onOwnerRawSleepTagV2, sqliteMemory } = input.services;
  const { preExtractedScores, fastEnv, stFast, streamSt, streamedRawCnt, isIdiomWakeReply, sendCfg, maxMsgs, key, maxChars } = input;
  let reconciledRawMessages =
    preExtractedScores.length > 0 ? fastEnv.messages.map((m) => extractAndStripHakimiScoreBlocks(m).cleanText).filter(Boolean) : fastEnv.messages;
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
        ? afterPrefix
            .split(/\s*\|\|\s*/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      reconciledRawMessages = [streamSt.sentSentencePrefix, ...tailParts];
    }
  }
  const cappedRaw = isIdiomWakeReply
    ? [reconciledRawMessages.join('\n').trim()].filter(Boolean)
    : sendCfg.burstEnabled === false
      ? [reconciledRawMessages.join(' ')]
      : reconciledRawMessages.slice(0, maxMsgs);
  if (!streamSt?.sleepTagNoted && cappedRaw.some((m) => /\[sleep\]/i.test(String(m || '')))) {
    onOwnerRawSleepTagV2?.(key);
  }
  if (typeof sqliteMemory?.applyRoleBondTagsForSession === 'function') {
    const toExtract = streamedRawCnt > 0 ? cappedRaw.slice(streamedRawCnt) : cappedRaw;
    for (const rawM of toExtract) {
      try {
        sqliteMemory.applyRoleBondTagsForSession(key, String(rawM || ''));
      } catch (cause) {
        fallbackChannel.publish('bridge.mux-and-notice-runtime:fallback:processMuxEnvelope.applyRoleBondTagsForSession', cause);
      }
    }
  }
  const allSanitized = cappedRaw.map((m) => truncateText(stripHiddenProactiveTags(m), maxChars)).filter(Boolean);
  return { ...input, cappedRaw, allSanitized };
}
async function deliverBatch(input) {
  const { resolveReplyTargetV2 } = input.services;
  const { bubbles, stFast, nowFast, idiomPackForward, alreadyStreamedCnt, fastEnv, parsedTarget } = input;
  for (let i = 0; i < bubbles.length; i++) stFast.sendTimes.push(nowFast);
  if (stFast.sendTimes.length > 500) stFast.sendTimes = stFast.sendTimes.slice(-500);
  let actualReplyId = null;
  if (!idiomPackForward && alreadyStreamedCnt === 0 && fastEnv.replyToMessageId && /^-?[1-9]\d*$/.test(fastEnv.replyToMessageId)) {
    try {
      const resolved = await resolveReplyTargetV2(
        stFast,
        parsedTarget?.kind || 'group',
        parsedTarget?.id || '',
        fastEnv.replyToMessageId,
        parsedTarget?.platform,
        { idOnly: true },
      );
      if (resolved?.messageId) actualReplyId = resolved.messageId;
    } catch (cause) {
      fallbackChannel.publish('bridge.mux-and-notice-runtime:fallback:processMuxEnvelope.resolveReplyTargetV2', cause);
    }
  }
  const delivery = { ...input, actualReplyId, ...planSticker(input) };
  suppressEcho(delivery);
  const { shouldSendFastSticker, sendFastSticker } = delivery;
  try {
    if (bubbles.length > 0) {
      const voice = tryVoice(delivery);
      const autoVoiceHandled = voice ? await voice : false;
      if (autoVoiceHandled) {
        if (shouldSendFastSticker) {
          try {
            await sendFastSticker(false);
          } catch (cause) {
            fallbackChannel.publish('bridge.mux-and-notice-runtime:notify:processMuxEnvelope.sendFastSticker', cause);
          }
        }
      } else {
        await sendTextTail(delivery);
      }
    } else if (shouldSendFastSticker && alreadyStreamedCnt > 0) {
      try {
        await sendFastSticker(false);
      } catch (cause) {
        fallbackChannel.publish('bridge.mux-and-notice-runtime:notify:processMuxEnvelope.sendFastSticker', cause);
      }
    }
    sealReceipt(delivery);
    const { fastEnv, key } = delivery;
    const { sendFastPokeV2, log } = delivery.services;
    if (fastEnv.pokeTarget && typeof sendFastPokeV2 === 'function') {
      try {
        await sendFastPokeV2(key, fastEnv.pokeTarget);
      } catch (pokeErr) {
        log(`[reserved2] 极速回复标签顺带拍一拍失败 ${key}: ${describeError(pokeErr)}`);
      }
    }
    recordAffection(delivery);
    acknowledgeDelivery(delivery);
  } catch (fastErr) {
    handleDeliveryFailure(delivery, fastErr);
  }
}
function tryVoice(input) {
  const { speakVoiceV2, canSessionAutoVoice, autoVoiceRng, getSocialV2State, emitFastReplyLive, log } = input.services;
  const {
    isIdiomWakeReply,
    alreadyStreamedCnt,
    key,
    autoVoicePreRoll,
    parsedTarget,
    bubbles,
    cfg,
    actualReplyId,
    clock,
    fastEnv,
    api,
    frame,
    endedTurnId,
    progress,
  } = input;
  let autoVoiceHandled = false;
  if (!isIdiomWakeReply && alreadyStreamedCnt === 0 && speakVoiceV2 && canSessionAutoVoice(key)) {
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
      return (async () => {
        if (clock) clock.readyAt ??= Date.now();
        const voiceAttempt = {};
        try {
          const autoVoiceTimeoutMs = resolveAutoVoiceTimeoutMs(cfg.socialV2?.smartChime, cfg.socialV2?.voice?.tts);
          const autoVoiceTone = String(fastEnv.voiceTone || '').trim();
          const vRes = await raceAutoVoiceWithTimeout((signal, guard) => {
            voiceAttempt.guard = guard;
            return speakVoiceV2(key, bubbles[0], {
              signal,
              autoVoiceGuard: guard,
              isAutoVoice: true,
              ...(autoVoiceTone ? { instructions: autoVoiceTone } : {}),
            });
          }, autoVoiceTimeoutMs);
          if (vRes?.ok) {
            autoVoiceHandled = true;
            progress.fastReplyFirstSentAt = Date.now();
            progress.acceptedTailCnt = 1;
            const liveEntry = vRes.fallbackText ? String(vRes.cleanText || bubbles[0]) : `[语音] ${String(vRes.cleanText || bubbles[0])}`;
            if (vRes.fallbackText) {
              const stFb = getSocialV2State(key);
              if (stFb)
                stFb.lastDeliveryFeedback = {
                  mode: 'voice_fallback_text',
                  at: Date.now(),
                };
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
          if (voiceAttempt.guard?.voiceCommitted) {
            autoVoiceHandled = true;
            progress.acceptedTailCnt = 1;
          } else {
            voiceAttempt.guard?.markTextFallback?.();
            const stFb = getSocialV2State(key);
            if (stFb)
              stFb.lastDeliveryFeedback = {
                mode: 'voice_fallback_text',
                at: Date.now(),
              };
            globalThis.__hakimiDecisionTrace?.record?.({
              key,
              category: 'voice',
              outcome: 'degraded',
              stage: 'tts_timeout_fallback',
              reason: `自动转语音降级为纯文本：${describeError(vErr)}`,
              detail: String(bubbles[0] || '').slice(0, 80),
              actionHint: {
                label: '调整语音超时与引擎',
                view: 'persona',
                targetId: 'section-voice-tts',
              },
            });
            log(`[tts] ${key} 极速标签回复自动转语音降级为文字发送（${describeError(vErr)}）`);
          }
        }
        return autoVoiceHandled;
      })();
    }
  }
  return false;
}
async function sendTextTail(input) {
  const { computeGapsV2, ownerContext, sendMessagesV2, recordSentMessagesV2, emitFastReplyLive, saveSocialV2State } = input.services;
  const {
    streamSt,
    alreadyStreamedCnt,
    sendCfg,
    bubbles,
    shouldSendFastSticker,
    key,
    clock,
    actualReplyId,
    isIdiomWakeReply,
    idiomPackForward,
    replyReceipt,
    streamedRawCnt,
    api,
    frame,
    endedTurnId,
    stFast,
    nowFast,
    sendFastSticker,
    progress,
  } = input;
  const tailAnchorAt = streamSt?.lastDispatchAt || streamSt?.lastSentAt || 0;
  if (streamSt && alreadyStreamedCnt > 0 && tailAnchorAt > 0) {
    const adaptiveFastSendCfg = {
      ...sendCfg,
      adaptiveShortGap: sendCfg.adaptiveShortGap !== false,
    };
    const leadGap = computeGapsV2([streamSt.lastSentText, bubbles[0]], 'auto', undefined, undefined, adaptiveFastSendCfg)[0] || 0;
    const remGap = leadGap - (Date.now() - tailAnchorAt);
    if (remGap > 15) await new Promise((r) => setTimeout(r, remGap));
  }
  const delays = computeGapsV2(bubbles, 'auto', undefined, undefined, {
    ...sendCfg,
    adaptiveShortGap: sendCfg.adaptiveShortGap !== false,
  });
  const useFastRet = sendCfg.fastReturnAfterFirst !== false;
  const trackTail = useFastRet && (bubbles.length > 1 || shouldSendFastSticker) && ownerContext?.isTargetKey?.(key);
  if (trackTail) ownerContext?.beginTailDelivery(key);
  let firstFastEmitted = false;
  const deferredTailLive = [];
  const liveContext = { sessionId: frame.sessionId, key, turnId: endedTurnId, streamed: false };
  if (clock && bubbles.length) clock.readyAt ??= Date.now();
  const sentFast = await sendMessagesV2(key, bubbles, delays, actualReplyId, null, {
    forwardMode: isIdiomWakeReply ? (idiomPackForward ? 'force' : 'never') : undefined,
    returnAfterFirst: useFastRet,
    onTextAck: replyReceipt ? (i, text, id) => replyReceipt.ack(streamedRawCnt + i, text, id) : undefined,
    onTailFinish: trackTail ? () => ownerContext?.finishTailDelivery(key) : undefined,
    onFirstBubbleSent: (at) => {
      progress.fastReplyFirstSentAt = at;
    },
    onTailBubbleSent: (msg, msgIdStr) => {
      const single = [msg];
      single.messageIds = [msgIdStr];
      recordSentMessagesV2(key, single);
      if (!firstFastEmitted) {
        deferredTailLive.push(msg);
      } else {
        emitFastReplyLive(api, { ...liveContext, text: msg });
      }
    },
    onTailBubbleFailed: () => {
      replyReceipt?.cancel();
      const idx = stFast.sendTimes.indexOf(nowFast);
      if (idx >= 0) stFast.sendTimes.splice(idx, 1);
      saveSocialV2State({ key });
    },
    ...(useFastRet && shouldSendFastSticker
      ? {
          afterTail: async () => {
            try {
              await sendFastSticker(true);
            } catch (cause) {
              fallbackChannel.publish('bridge.mux-and-notice-runtime:notify:afterTail.sendFastSticker', cause);
            }
          },
        }
      : {}),
  });
  const fastSentDoneAt = Date.now();
  if (sentFast.length > 0 && !progress.fastReplyFirstSentAt) {
    progress.fastReplyFirstSentAt = fastSentDoneAt;
  }
  recordSentMessagesV2(key, sentFast);
  firstFastEmitted = true;
  if (sentFast.length > 0 || deferredTailLive.length > 0) {
    emitFastReplyLive(api, { ...liveContext, entries: [...sentFast, ...deferredTailLive] });
  }
  progress.acceptedTailCnt = sentFast.length + (sentFast?.tailScheduled ? Number(sentFast.queuedTailCount) || 0 : 0);
  if (shouldSendFastSticker && sentFast.length > 0 && !(sentFast?.tailScheduled && useFastRet)) {
    try {
      await sendFastSticker(false);
    } catch (cause) {
      fallbackChannel.publish('bridge.mux-and-notice-runtime:notify:processMuxEnvelope.sendFastSticker', cause);
    }
  }
}
function acknowledgeDelivery(input) {
  const {
    readThroughSeqV2,
    requestedReadThroughSeqV2,
    acknowledgeMessagesV2,
    isSleepingConfigV2,
    preSleepWaitBlockedV2,
    ensureWakeableV2,
    cancelReplyCheckV2,
    markReadCalledKeys,
    scheduleReplyCheckV2,
    sendToolSucceededSessions,
    saveSocialV2State,
    log,
    appendActivity,
  } = input.services;
  const { fastEnv, stFast, key, alreadyStreamedCnt, streamSt, bubbles, frame, shouldSendFastSticker, progress } = input;
  const skipUnreadAckReply = skipUnreadAck(input, { zero: fastEnv.throughSeq === 0, implicit: fastEnv.throughSeq == null });
  let markedCnt = 0;
  if (!skipUnreadAckReply) {
    let effSeq = readThroughSeqV2(stFast);
    if (fastEnv.throughSeq !== null) {
      try {
        effSeq = requestedReadThroughSeqV2(stFast, { throughSeq: fastEnv.throughSeq }, true);
      } catch (cause) {
        fallbackChannel.publish('bridge.mux-and-notice-runtime:fallback:processMuxEnvelope.requestedReadThroughSeqV2', cause);
      }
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
  recordReplySuccess(
    stFast,
    Number(streamSt?.lastSentAt) > 0 && bubbles.length === 0 ? Number(streamSt?.lastSentAt) : progress.fastReplyFirstSentAt || doneFastAt,
    doneFastAt,
  );
  sendToolSucceededSessions.add(frame.sessionId);
  progress.fastEnvelopeHandled = true;
  saveSocialV2State({ key });
  const totalAccepted = alreadyStreamedCnt + progress.acceptedTailCnt;
  const totalPlanned = alreadyStreamedCnt + bubbles.length;
  const firstPreview = (streamSt?.sentTexts?.[0] || bubbles[0] || '').slice(0, 60);
  log(
    `[reserved2] ⚡ 单轮极速标签发送 ${key}: 成功 ${totalAccepted}/${totalPlanned} 条${alreadyStreamedCnt > 0 ? ` (流式抢发${alreadyStreamedCnt}条)` : ''}${shouldSendFastSticker ? ' (+1表情)' : ''} (一步标已读 ${markedCnt} 条)`,
  );
  appendActivity(`${key} [reserved2] 极速单轮回复：${firstPreview}${totalPlanned > 1 ? `（共${totalPlanned}条）` : ''}`);
}
