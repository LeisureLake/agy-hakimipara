import { parsePlatformKey } from '../platform-key.js';
import { isDefaultInternalSummaryOutput } from '../v2-hybrid-speedup.js';
import { TURN_CLOCK } from '../turn-performance.js';
import { takeReplyTicket } from '../bridge/reply-ticket.js';
import { beginTextReceipt } from '../runtime-metrics.js';
import { createMuxPendingAndNoticeHelpers, createMuxStreamPumpAndAutoVoice, } from '../bridge/mux-pending-and-notices.js';
function createPendingHandlers(parts, interceptOwnerCooldowns) {
    const { ownerContext = null, isInternalSummaryOutput = isDefaultInternalSummaryOutput, } = parts.muxLifecycle;
    const { redactSensitiveText = null, } = parts.muxPolicy;
    const { webLookupFn = null, } = parts.muxServices;
    return createMuxPendingAndNoticeHelpers({
        ownerContext,
        APPROVE_WORDS: parts.muxConfig.APPROVE_WORDS,
        REJECT_WORDS: parts.muxConfig.REJECT_WORDS,
        SILENT_MARKER: parts.muxConfig.SILENT_MARKER,
        getCfg: parts.muxConfig.getCfg,
        getApi: parts.muxConfig.getApi,
        getCurrentMode: parts.muxConfig.getCurrentMode,
        getSocialV2: parts.muxConfig.getSocialV2,
        getSlangEntries: parts.muxConfig.getSlangEntries,
        reverse: parts.muxTurnState.reverse,
        pending: parts.muxTurnState.pending,
        learnerSessions: parts.muxTurnState.learnerSessions,
        learnerCollectors: parts.muxTurnState.learnerCollectors,
        learnerWaiters: parts.muxTurnState.learnerWaiters,
        biliRuntime: parts.muxTurnState.biliRuntime,
        replyInfoCache: parts.muxTurnState.replyInfoCache,
        messageMediaStore: parts.muxTurnState.messageMediaStore,
        seenForwardIds: parts.muxTurnState.seenForwardIds,
        markReadCalledKeys: parts.muxTurnState.markReadCalledKeys,
        wakeConfigUpdatedKeys: parts.muxTurnState.wakeConfigUpdatedKeys,
        wakeConfigMissCount: parts.muxTurnState.wakeConfigMissCount,
        pendingWakeKeys: parts.muxTurnState.pendingWakeKeys,
        activeTurnReadOnlyLeases: parts.muxTurnState.activeTurnReadOnlyLeases,
        hostLookupUsedKeys: parts.muxTurnState.hostLookupUsedKeys,
        sqliteMemory: parts.muxServices.sqliteMemory,
        withTimeout: parts.muxServices.withTimeout,
        convKey: parts.muxServices.convKey,
        canonicalV2Key: parts.muxServices.canonicalV2Key,
        saveSocialV2State: parts.muxServices.saveSocialV2State,
        getSocialV2State: parts.muxServices.getSocialV2State,
        sendToQQ: parts.muxDelivery.sendToQQ,
        sendBurstToQQ: parts.muxDelivery.sendBurstToQQ,
        planSocialTimeline: parts.muxDelivery.planSocialTimeline,
        lastSendSucceeded: parts.muxDelivery.lastSendSucceeded,
        isCurrentSession: parts.muxDelivery.isCurrentSession,
        v2SessionAllowed: parts.muxPolicy.v2SessionAllowed,
        v2ToolEnabled: parts.muxPolicy.v2ToolEnabled,
        ...(parts.muxServices.botPermissions !== undefined ? { botPermissions: parts.muxServices.botPermissions } : {}),
        shouldBlockSilentReply: parts.muxPolicy.shouldBlockSilentReply,
        shouldAuditKey: parts.muxPolicy.shouldAuditKey,
        hasKnownTokenFragment: parts.muxPolicy.hasKnownTokenFragment,
        redactSensitiveText,
        readThroughSeqV2: parts.muxReplies.readThroughSeqV2,
        acknowledgeMessagesV2: parts.muxReplies.acknowledgeMessagesV2,
        ensureWakeableV2: parts.muxReplies.ensureWakeableV2,
        recordSentMessagesV2: parts.muxReplies.recordSentMessagesV2,
        armPendingWakeLease: parts.muxLifecycle.armPendingWakeLease,
        disarmPendingWakeLease: parts.muxLifecycle.disarmPendingWakeLease,
        deliverPrompt: parts.muxLifecycle.deliverPrompt,
        buildWakeReminderPromptV2: parts.muxLifecycle.buildWakeReminderPromptV2,
        defaultWakeConfigV2: parts.muxLifecycle.defaultWakeConfigV2,
        replayPendingWakeReasonsV2: parts.muxLifecycle.replayPendingWakeReasonsV2,
        onOwnerProactiveTurnEndedV2: parts.muxLifecycle.onOwnerProactiveTurnEndedV2,
        isSilentMarker: parts.muxLifecycle.isSilentMarker,
        isSocialEnabled: parts.muxLifecycle.isSocialEnabled,
        socialState: parts.muxLifecycle.socialState,
        isTimerWakeReason: parts.muxLifecycle.isTimerWakeReason,
        reportTurnFailure: parts.muxLifecycle.reportTurnFailure,
        cleanupOrphanLearnerSession: parts.muxLifecycle.cleanupOrphanLearnerSession,
        resetThinkingGuardWakeConfig: parts.muxLifecycle.resetThinkingGuardWakeConfig,
        isInternalSummaryOutput,
        interceptOwnerCooldowns,
        webLookupFn,
        appendActivity: parts.muxLifecycle.appendActivity,
        log: parts.muxLifecycle.log,
    });
}
function createTurnCache(sessionRegistry) {
    const fastStreamStates = new Map();
    const activeTurnIds = new Map();
    const wakeTimings = new Map();
    const nonSendToolCounts = new Map();
    const emptyPromiseRetriedKeys = new Set();
    sessionRegistry?.registerCleanupHooks?.({
        onCleanupKey: (k) => (emptyPromiseRetriedKeys.delete(k) ? 1 : 0),
        onCleanupSessionId: (sid) => {
            let cleaned = 0;
            if (fastStreamStates.delete(sid))
                cleaned += 1;
            if (activeTurnIds.delete(sid))
                cleaned += 1;
            if (wakeTimings.delete(sid))
                cleaned += 1;
            if (nonSendToolCounts.delete(sid))
                cleaned += 1;
            return cleaned;
        },
    });
    return { fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys };
}
function createStreamHandlers(parts, cache, processMuxEnvelope) {
    const { speakVoiceV2 = null, autoVoiceRng = Math.random, } = parts.muxReplies;
    const { fastStreamStates, activeTurnIds, wakeTimings } = cache;
    return createMuxStreamPumpAndAutoVoice({
        DSH_CONTROL_TIMEOUT_MS: parts.muxConfig.DSH_CONTROL_TIMEOUT_MS,
        getCfg: parts.muxConfig.getCfg,
        getState: parts.muxConfig.getState,
        getApi: parts.muxConfig.getApi,
        getIsAgyBackend: parts.muxConfig.getIsAgyBackend,
        getSocial: parts.muxConfig.getSocial,
        ...(parts.muxServices.botPermissions !== undefined ? { botPermissions: parts.muxServices.botPermissions } : {}),
        speakVoiceV2,
        autoVoiceRng,
        wakeTimings,
        collectors: parts.muxTurnState.collectors,
        v2TurnStartAt: parts.muxTurnState.v2TurnStartAt,
        turnLeaseNoted: parts.muxTurnState.turnLeaseNoted,
        markTurnStarted: parts.muxDelivery.markTurnStarted,
        markTurnDelivered: parts.muxDelivery.markTurnDelivered,
        withTimeout: parts.muxServices.withTimeout,
        refreshMode: parts.muxDelivery.refreshMode,
        refreshPresetList: parts.muxDelivery.refreshPresetList,
        reconcileSessionPolicies: parts.muxDelivery.reconcileSessionPolicies,
        fastStreamStates,
        activeTurnIds,
        learnerCollectors: parts.muxTurnState.learnerCollectors,
        learnerWaiters: parts.muxTurnState.learnerWaiters,
        onStreamFinally: parts.muxLifecycle.onStreamFinally,
        sendToolSucceededSessions: parts.muxTurnState.sendToolSucceededSessions,
        pendingSendToolCalls: parts.muxTurnState.pendingSendToolCalls,
        toolCallNames: parts.muxTurnState.toolCallNames,
        pendingWakeKeys: parts.muxTurnState.pendingWakeKeys,
        clearAllPendingWakeLeases: parts.muxLifecycle.clearAllPendingWakeLeases,
        wakeConfigUpdatedKeys: parts.muxTurnState.wakeConfigUpdatedKeys,
        markReadCalledKeys: parts.muxTurnState.markReadCalledKeys,
        wakeConfigMissCount: parts.muxTurnState.wakeConfigMissCount,
        activeWaits: parts.muxTurnState.activeWaits,
        sleep: parts.muxLifecycle.sleep,
        log: parts.muxLifecycle.log,
        getProcessMuxEnvelope: () => processMuxEnvelope,
    });
}
function createTurnStart(ports, cache, rollTurnAutoVoicePlan) {
    const { sendToolSucceededSessions, pendingSendToolCalls, getSocialV2State, activeTurnReadOnlyLeases, canonicalV2Key, v2TurnStartAt, turnLeaseNoted, pendingFactCheckByKey = null, } = ports;
    const { fastStreamStates, activeTurnIds, nonSendToolCounts, wakeTimings } = cache;
    return function startTurn(frame, key, currentMode, socialV2) {
        fastStreamStates.delete(frame.sessionId);
        if (frame.event.data?.turnId) {
            activeTurnIds.set(frame.sessionId, String(frame.event.data.turnId));
        }
        else {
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
        if (stForVoice)
            stForVoice._pendingAutoVoicePlan = null;
        const voicePlan = currentMode === 'reserved2' && key
            ? pendingVoice && Date.now() - (Number(pendingVoice.at) || 0) < 120_000
                ? pendingVoice
                : rollTurnAutoVoicePlan(key)
            : { reserved: false, preRoll: undefined };
        wakeTimings.set(frame.sessionId, {
            timing,
            receipt,
            guidedWake: frame.event.data?.guidedWake === true,
            priority: frame.event.data?.priority,
            clock: frame.event.data?.[TURN_CLOCK],
            turn: frame.event.data?.turn,
            backend: String(frame.event.data?.backend || ''),
            autoVoiceReserved: voicePlan.reserved,
            autoVoicePreRoll: voicePlan.preRoll,
            imageTask: key ? (getSocialV2State?.(key)?._activeImageTask ?? null) : null,
            imageLease: key ? (activeTurnReadOnlyLeases?.get?.(canonicalV2Key(key) || key) ?? null) : null,
        });
        if (replyReceipt)
            wakeTimings.get(frame.sessionId).replyReceipt = replyReceipt;
        const startedAt = Number(frame.event.time);
        v2TurnStartAt.set(frame.sessionId, timing && startedAt >= timing.enqueuedAt ? startedAt : Date.now());
        turnLeaseNoted.delete(frame.sessionId);
        const fcStart = key ? pendingFactCheckByKey?.get(key) : null;
        if (fcStart)
            fcStart.turnActive = true;
    };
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
