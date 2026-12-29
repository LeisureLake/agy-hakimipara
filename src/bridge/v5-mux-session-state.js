import { parsePlatformKey } from '../platform-key.js';
import { isDefaultInternalSummaryOutput } from '../v5/reply-output-guard.js';
import { createTurnCache, createStreamHandlers, createTurnStart } from '../v5/mux-session-state.js';
import { assemblePendingHandlers } from './mux-pending-and-notices.js';
function createPendingHandlers(parts, interceptOwnerCooldowns) {
    const { APPROVE_WORDS, REJECT_WORDS, SILENT_MARKER, getCfg, getApi, getCurrentMode, getSocialV2, getSlangEntries, } = parts.muxConfig;
    const { reverse, pending, learnerSessions, learnerCollectors, learnerWaiters, biliRuntime, replyInfoCache, messageMediaStore, seenForwardIds, markReadCalledKeys, wakeConfigUpdatedKeys, wakeConfigMissCount, pendingWakeKeys, activeTurnReadOnlyLeases, hostLookupUsedKeys, } = parts.muxTurnState;
    const { sqliteMemory, withTimeout, convKey, canonicalV2Key, saveSocialV2State, getSocialV2State, webLookupFn = null, botPermissions = null, } = parts.muxServices;
    const { sendToQQ, sendBurstToQQ, planSocialTimeline, lastSendSucceeded, isCurrentSession, } = parts.muxDelivery;
    const { v2SessionAllowed, v2ToolEnabled = null, shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment, redactSensitiveText = null, } = parts.muxPolicy;
    const { readThroughSeqV2, acknowledgeMessagesV2, ensureWakeableV2, recordSentMessagesV2, } = parts.muxReplies;
    const { armPendingWakeLease, disarmPendingWakeLease, deliverPrompt, buildWakeReminderPromptV2, defaultWakeConfigV2, replayPendingWakeReasonsV2, onOwnerProactiveTurnEndedV2, isSilentMarker, isSocialEnabled, socialState, isTimerWakeReason, reportTurnFailure, cleanupOrphanLearnerSession, resetThinkingGuardWakeConfig, appendActivity, log, ownerContext = null, isInternalSummaryOutput = isDefaultInternalSummaryOutput, } = parts.muxLifecycle;
    return assemblePendingHandlers({
        roam: { biliRuntime, canonicalV2Key },
        answers: { getApi, withTimeout, log, pending, sendToQQ, APPROVE_WORDS, REJECT_WORDS },
        recall: {
            convKey, canonicalV2Key, getSocialV2, replyInfoCache, messageMediaStore, seenForwardIds,
            saveSocialV2State, log,
        },
        registration: { pending, log, sendToQQ, getCfg },
        lookup: {
            getSlangEntries, getCfg, getSocialV2State, webLookupFn, readThroughSeqV2, sqliteMemory, getSocialV2,
            getCurrentMode, v2SessionAllowed, canonicalV2Key, hostLookupUsedKeys, activeTurnReadOnlyLeases, log,
        },
        requests: { getApi, learnerSessions, log, reverse, isCurrentSession, shouldAuditKey, sendToQQ },
        learner: { learnerSessions, learnerCollectors, learnerWaiters, cleanupOrphanLearnerSession },
        settlement: {
            getCfg, getCurrentMode, getSocialV2, canonicalV2Key, activeTurnReadOnlyLeases, hostLookupUsedKeys,
            pendingWakeKeys, disarmPendingWakeLease, onOwnerProactiveTurnEndedV2, wakeConfigUpdatedKeys,
            markReadCalledKeys, wakeConfigMissCount, replayPendingWakeReasonsV2, ensureWakeableV2, getSocialV2State,
            acknowledgeMessagesV2, readThroughSeqV2, saveSocialV2State, log, armPendingWakeLease, deliverPrompt,
            buildWakeReminderPromptV2, defaultWakeConfigV2,
        },
        tools: { getSocialV2State, activeTurnReadOnlyLeases, canonicalV2Key },
        completion: {
            ownerContext, getCfg, getApi, saveSocialV2State, getSocialV2State, defaultWakeConfigV2, log,
        },
        fast: {
            getSocialV2, v2SessionAllowed, log, saveSocialV2State, markReadCalledKeys, acknowledgeMessagesV2,
            ensureWakeableV2, shouldBlockSilentReply, readThroughSeqV2, getCfg, activeTurnReadOnlyLeases,
            hostLookupUsedKeys, canonicalV2Key, ownerContext, deliverPrompt, armPendingWakeLease, pendingWakeKeys, disarmPendingWakeLease,
        },
        lifecycle: {
            getCfg, getCurrentMode, getSocialV2, socialState, log, isSilentMarker, SILENT_MARKER, isSocialEnabled,
            reportTurnFailure, shouldBlockSilentReply, appendActivity, sendToQQ,
        },
        fallback: {
            log, appendActivity, hasKnownTokenFragment, getSocialV2State, shouldAuditKey, v2ToolEnabled,
            v2SessionAllowed, isTimerWakeReason, isInternalSummaryOutput, shouldBlockSilentReply, botPermissions,
            redactSensitiveText, sendToQQ, interceptOwnerCooldowns, lastSendSucceeded, ownerContext,
            recordSentMessagesV2, saveSocialV2State, readThroughSeqV2, acknowledgeMessagesV2,
        },
        reply: {
            shouldBlockSilentReply, log, appendActivity, hasKnownTokenFragment, shouldAuditKey, redactSensitiveText,
            sendToQQ, interceptOwnerCooldowns, isSocialEnabled, planSocialTimeline, sendBurstToQQ, ownerContext,
            lastSendSucceeded, socialState,
        },
        recovery: {
            getSocialV2State, canonicalV2Key, shouldBlockSilentReply, v2SessionAllowed, hostLookupUsedKeys,
            appendActivity, pendingWakeKeys, armPendingWakeLease, activeTurnReadOnlyLeases, log, deliverPrompt,
            disarmPendingWakeLease, resetThinkingGuardWakeConfig, sendToQQ, recordSentMessagesV2,
        },
    });
}
export function createMuxSessionState(parts, processMuxEnvelope) {
    const { ROOT, } = parts.muxConfig;
    const { isSendToolName, sanitizeToolArgs, appendToolLog, } = parts.muxPolicy;
    const { biliRuntime, pendingSendToolCalls, toolCallNames, sendToolSucceededSessions, } = parts.muxTurnState;
    const { canonicalV2Key, pendingFactCheckByKey = null, } = parts.muxServices;
    const interceptOwnerCooldowns = new Map();
    const { clearPendingRoamCover, cancelPendingEntry, handlePendingAnswer, handleRecallNotice, registerPending, handleInlineHostLookup, handleLearnerSessionEvent, handleTurnPostWakeSettlement, handleLegacyOrFallbackTurnEnd, handleMuxControlRequestFrame, handleMuxToolEvent, handleFastSilentOrLookupEnvelope, finalizeTurnMetricsAndRollover, } = createPendingHandlers(parts, interceptOwnerCooldowns);
    const cache = createTurnCache(parts.muxServices.sessionRegistry);
    const { fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys } = cache;
    const { canSessionAutoVoice, rollTurnAutoVoicePlan, isTurnAutoVoiceReserved, trackTurnEvent, emitFastReplyLive, createMuxSessionDispatcher, pumpMux, } = createStreamHandlers(parts, cache, processMuxEnvelope);
    const startTurn = createTurnStart({
        sendToolSucceededSessions: parts.muxTurnState.sendToolSucceededSessions,
        pendingSendToolCalls: parts.muxTurnState.pendingSendToolCalls,
        getSocialV2State: parts.muxServices.getSocialV2State,
        activeTurnReadOnlyLeases: parts.muxTurnState.activeTurnReadOnlyLeases,
        canonicalV2Key: parts.muxServices.canonicalV2Key,
        v2TurnStartAt: parts.muxTurnState.v2TurnStartAt,
        turnLeaseNoted: parts.muxTurnState.turnLeaseNoted,
        ...(parts.muxServices.pendingFactCheckByKey !== undefined ? { pendingFactCheckByKey: parts.muxServices.pendingFactCheckByKey } : {}),
    }, cache, rollTurnAutoVoicePlan);
    const clearActiveRoamTurn = (targetKey) => {
        const map = biliRuntime?.activeRoamTurns;
        if (!(map instanceof Map) || !targetKey)
            return;
        map.delete(targetKey);
        const canon = typeof canonicalV2Key === 'function' ? canonicalV2Key(targetKey) : '';
        if (canon)
            map.delete(canon);
        const parsed = parsePlatformKey(targetKey);
        if (parsed && (!parsed.platform || parsed.platform === 'qq')) {
            map.delete(parsed.bareKey);
            map.delete(`qq:${parsed.bareKey}`);
        }
    };
    function findActiveRoamTurn(key) {
        const map = biliRuntime?.activeRoamTurns;
        if (!(map instanceof Map) || !key)
            return null;
        const canon = typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '';
        const hit = map.get(key) || (canon ? map.get(canon) : null) || null;
        if (!hit)
            return null;
        if (hit.expiresAt > 0 && Date.now() > hit.expiresAt)
            return null;
        return hit;
    }
    function recordToolEvent(frame, key) {
        handleMuxToolEvent({
            frame,
            key,
            ROOT,
            isSendToolName,
            sanitizeToolArgs,
            appendToolLog,
            nonSendToolCounts,
            pendingSendToolCalls,
            toolCallNames,
            sendToolSucceededSessions,
            wakeTimings,
            pendingFactCheckByKey,
        });
    }
    return {
        clearPendingRoamCover,
        cancelPendingEntry,
        handlePendingAnswer,
        handleRecallNotice,
        registerPending,
        handleInlineHostLookup,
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
        isTurnAutoVoiceReserved,
        trackTurnEvent,
        emitFastReplyLive,
        createMuxSessionDispatcher,
        pumpMux,
        interceptOwnerCooldowns,
        fastStreamStates,
        activeTurnIds,
        wakeTimings,
        nonSendToolCounts,
        emptyPromiseRetriedKeys,
        startTurn,
    };
}
