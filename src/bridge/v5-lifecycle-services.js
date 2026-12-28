function captureStateServices(services) {
    const { STATE_DIR, TOKEN_USAGE_FILE, TURN_BUSY_LEASE_MS, RESTORED_TURN_GRACE_MS, DSH_CONTROL_TIMEOUT_MS, getCfg, getState, getApi, getIsAgyBackend, reverse, learnerSessions, getSlangLearnerSessionId, runtimeDb, } = services.lifecycleHost;
    const { collectors, v2TurnStartAt, turnLeaseNoted, toolCallNames, pendingWakeKeys, pendingWakeLeaseTimers, getModelAppliedSessions, sendToolSucceededSessions, pendingSendToolCalls, getLastSendFailed, activeWaits, } = services.turnActivity;
    const { slangSubmitTimes, feedbackTimes, turnNoticeTimes, wakeConfigMissCount, wakeConfigUpdatedKeys, markReadCalledKeys, getPending, slangWindows, getQqEntityIds, getWechatEntityIds, getSocial, getSocialV2, } = services.interactionState;
    return {
        STATE_DIR,
        TOKEN_USAGE_FILE,
        TURN_BUSY_LEASE_MS,
        RESTORED_TURN_GRACE_MS,
        DSH_CONTROL_TIMEOUT_MS,
        getCfg,
        getState,
        getApi,
        getIsAgyBackend,
        reverse,
        learnerSessions,
        getSlangLearnerSessionId,
        runtimeDb,
        collectors,
        v2TurnStartAt,
        turnLeaseNoted,
        toolCallNames,
        pendingWakeKeys,
        pendingWakeLeaseTimers,
        getModelAppliedSessions,
        sendToolSucceededSessions,
        pendingSendToolCalls,
        getLastSendFailed,
        activeWaits,
        slangSubmitTimes,
        feedbackTimes,
        turnNoticeTimes,
        wakeConfigMissCount,
        wakeConfigUpdatedKeys,
        markReadCalledKeys,
        getPending,
        slangWindows,
        getQqEntityIds,
        getWechatEntityIds,
        getSocial,
        getSocialV2,
    };
}
function captureModeServices(services) {
    const { getDshReady, setDshReady, getCurrentMode, setCurrentMode, setModeKnown, getClosedAgentPreset, setClosedAgentPreset, getDshPresetIds, setDshPresetIds, getDshDefaultPreset, setDshDefaultPreset, settingFromDshNamespace, normalizeModeInput, } = services.modeSettings;
    const { normalizeOwnerQQ, isOwnerQqSessionKey, isOwnerChatSessionKey = isOwnerQqSessionKey, resolveOwnerWechatUid = () => '', allowed, } = services.ownerPolicy;
    const { readJsonSafe, withTimeout, forgetDeliveryCursor, cancelPendingEntry, clearSocialV2Timers, cancelSocialTimers, rememberAgentToken, saveState, saveSocialV2State, } = services.sessionStorage;
    const { sendToQQ, deliverPrompt, setupSleepTimerV2, syncProactiveTimersV2, triggerOwnerStartupProactiveCheckV2, maybeQueueSlangExtraction, cleanupSocialForModeChange, clearAllSocialV2Timers, drainAllPromptQueues, replayDeferredDeliveries, onForgetConversation, stopSessionWorkFn, log, } = services.dispatchLifecycle;
    return {
        getDshReady,
        setDshReady,
        getCurrentMode,
        setCurrentMode,
        setModeKnown,
        getClosedAgentPreset,
        setClosedAgentPreset,
        getDshPresetIds,
        setDshPresetIds,
        getDshDefaultPreset,
        setDshDefaultPreset,
        settingFromDshNamespace,
        normalizeModeInput,
        normalizeOwnerQQ,
        isOwnerQqSessionKey,
        isOwnerChatSessionKey,
        resolveOwnerWechatUid,
        allowed,
        readJsonSafe,
        withTimeout,
        forgetDeliveryCursor,
        cancelPendingEntry,
        clearSocialV2Timers,
        cancelSocialTimers,
        rememberAgentToken,
        saveState,
        saveSocialV2State,
        sendToQQ,
        deliverPrompt,
        setupSleepTimerV2,
        syncProactiveTimersV2,
        triggerOwnerStartupProactiveCheckV2,
        maybeQueueSlangExtraction,
        cleanupSocialForModeChange,
        clearAllSocialV2Timers,
        drainAllPromptQueues,
        replayDeferredDeliveries,
        onForgetConversation,
        stopSessionWorkFn,
        log,
    };
}
export function setupLifecycle(options) {
    return { ...captureStateServices(options), ...captureModeServices(options) };
}
