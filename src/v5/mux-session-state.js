import { TURN_CLOCK } from '../turn-performance.js';
import { takeReplyTicket } from './reply-ticket.js';
import { beginTextReceipt } from '../runtime-metrics.js';
import { createMuxStreamPumpAndAutoVoice } from './mux-stream.js';
export function createTurnCache(sessionRegistry) {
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
export function createStreamHandlers(parts, cache, processMuxEnvelope) {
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
export function createTurnStart(ports, cache, rollTurnAutoVoicePlan) {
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
