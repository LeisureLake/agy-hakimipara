import { createStreamingHandler } from '../v5/mux-streaming.js';
import { createMuxSessionState } from '../v5/mux-session-state.js';
import { parseV2FastEnvelope } from '../v2-hybrid-speedup.js';
import { createMuxStreamPumpAndAutoVoice } from './mux-pending-and-notices.js';
export function reasonIsValid(turn) {
    return !!turn.reason && typeof turn.reason === 'object' && 'kind' in turn.reason && typeof turn.reason.kind === 'string';
}
export function describeError(err) {
    return err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err;
}
function readPorts(parts) {
    const { companionState, isOwnerChatSessionKey, SILENT_TURN_TIMEOUT_MS, getCfg, getApi, getIsAgyBackend, getCurrentMode, getSocial, getSocialV2, getStickerEntries = null, getVisibleStickerEntries = null, } = parts.muxConfig;
    const { reverse, collectors, v2TurnStartAt, turnLeaseNoted, sendToolSucceededSessions, pendingSendToolCalls, toolCallNames, biliRuntime, markReadCalledKeys, wakeConfigUpdatedKeys, } = parts.muxTurnState;
    const { sqliteMemory, elasticRollover, botPermissions, factCheckStore = null, pendingFactCheckByKey = null, runtimeMetrics, canonicalV2Key, saveSocialV2State, getSocialV2State, } = parts.muxServices;
    const { sendToQQ, handleSessionSnapshot, recordSessionUsage, isCurrentSession, } = parts.muxDelivery;
    const { v2SessionAllowed, v2ToolEnabled, shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment, redactSensitiveText = null, isSleepingConfigV2, preSleepWaitBlockedV2, } = parts.muxPolicy;
    const { readThroughSeqV2, requestedReadThroughSeqV2, acknowledgeMessagesV2, ensureWakeableV2, cancelReplyCheckV2, scheduleReplyCheckV2, resolveReplyTargetV2, sendStickerV2, sendFastPokeV2 = null, speakVoiceV2 = null, autoVoiceRng = Math.random, computeGapsV2, sendMessagesV2, recordSentMessagesV2, } = parts.muxReplies;
    const { armPendingWakeLease, deliverPrompt, ownerContext = null, onOwnerRawSleepTagV2, appendActivity, log, } = parts.muxLifecycle;
    return {
        companionState,
        isOwnerChatSessionKey,
        SILENT_TURN_TIMEOUT_MS,
        getCfg,
        getApi,
        getIsAgyBackend,
        getCurrentMode,
        getSocial,
        getSocialV2,
        getStickerEntries,
        getVisibleStickerEntries,
        reverse,
        collectors,
        v2TurnStartAt,
        turnLeaseNoted,
        sendToolSucceededSessions,
        pendingSendToolCalls,
        toolCallNames,
        biliRuntime,
        markReadCalledKeys,
        wakeConfigUpdatedKeys,
        sqliteMemory,
        elasticRollover,
        botPermissions,
        factCheckStore,
        pendingFactCheckByKey,
        runtimeMetrics,
        canonicalV2Key,
        saveSocialV2State,
        getSocialV2State,
        sendToQQ,
        handleSessionSnapshot,
        recordSessionUsage,
        isCurrentSession,
        v2SessionAllowed,
        v2ToolEnabled,
        shouldBlockSilentReply,
        shouldAuditKey,
        hasKnownTokenFragment,
        redactSensitiveText,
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
        sendFastPokeV2,
        speakVoiceV2,
        autoVoiceRng,
        computeGapsV2,
        sendMessagesV2,
        recordSentMessagesV2,
        armPendingWakeLease,
        deliverPrompt,
        ownerContext,
        onOwnerRawSleepTagV2,
        appendActivity,
        log,
    };
}
function readState({ clearPendingRoamCover, handleLearnerSessionEvent, handleTurnPostWakeSettlement, handleLegacyOrFallbackTurnEnd, handleMuxControlRequestFrame, recordToolEvent, findActiveRoamTurn, clearActiveRoamTurn, handleFastSilentOrLookupEnvelope, finalizeTurnMetricsAndRollover, canSessionAutoVoice, trackTurnEvent, emitFastReplyLive, interceptOwnerCooldowns, fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys, startTurn, }) {
    return {
        clearPendingRoamCover,
        handleLearnerSessionEvent,
        handleTurnPostWakeSettlement,
        handleLegacyOrFallbackTurnEnd,
        handleMuxControlRequestFrame,
        recordToolEvent,
        findActiveRoamTurn,
        clearActiveRoamTurn,
        handleFastSilentOrLookupEnvelope,
        finalizeTurnMetricsAndRollover,
        canSessionAutoVoice,
        trackTurnEvent,
        emitFastReplyLive,
        interceptOwnerCooldowns,
        fastStreamStates,
        activeTurnIds,
        wakeTimings,
        nonSendToolCounts,
        emptyPromiseRetriedKeys,
        startTurn,
    };
}
export function envelopeServices(parts, state, processStreamingDelta) {
    return { ...readPorts(parts), ...readState(state), processStreamingDelta };
}
export function newProgress() {
    const progress = {
        keepPendingRoamCover: false,
        isSilentTurn: false,
        continuingLookup: false,
        fastEnvelopeHandled: false,
        fastEnvelopeMatched: false,
        fastSilentPreBlocked: false,
        fastReplyFirstSentAt: 0,
        acceptedTailCnt: 0,
    };
    return progress;
}
export function startCompletion(input, progress) {
    const { fastStreamStates, activeTurnIds, wakeTimings } = input.services;
    const { frame } = input;
    const streamSt = fastStreamStates.get(frame.sessionId) || null;
    const endedTurnId = String(frame.event?.data?.turnId || streamSt?.turnId || activeTurnIds.get(frame.sessionId) || '');
    const replyReceipt = wakeTimings.get(frame.sessionId)?.replyReceipt;
    activeTurnIds.delete(frame.sessionId);
    const { timing: wakeTiming, receipt, clock, priority, backend: startedTurnBackend, autoVoicePreRoll } = wakeTimings.get(frame.sessionId) || {};
    wakeTimings.delete(frame.sessionId);
    fastStreamStates.delete(frame.sessionId);
    return { ...input, progress, streamSt, endedTurnId, replyReceipt, wakeTiming, receipt, clock, priority, startedTurnBackend, autoVoicePreRoll };
}
