import { createSessionStores } from '../v5/assembly-state.js';
// Each bridge process owns its own session caches and transport state.
export function createBridgeStateStores() {
    const slangWindows = new Map();
    const slangExtractionCooldowns = new Map();
    const slangSubmitTimes = new Map();
    const learnerCollectors = new Map();
    const learnerWaiters = new Map();
    const pending = new Map();
    const collectors = new Map();
    const toolCallNames = new Map();
    const pendingSendToolCalls = new Map();
    const activeTurnReadOnlyLeases = new Map();
    const promptQueues = new Map();
    const pendingNcmEventByKey = new Map();
    const messageMediaStore = new Map();
    const forwardMediaRefs = new Map();
    const sessionTransportMap = new Map();
    const qqEntityIds = { groups: new Set(), friends: new Set() };
    const wechatEntityIds = { groups: new Set(), friends: new Set() };
    const social = {
        states: new Map(),
        recentMessages: new Map(),
        pendingSummaries: new Map(),
        silentContext: new Map(),
        loopTimer: null,
        silentTurns: new Map(),
        pendingTimers: new Map(),
        exitingSessions: new Set(),
    };
    const socialV2 = {
        conversations: new Map(),
        quarantinedConversations: new Map(),
        paused: false,
    };
    const biliRuntime = {
        running: false,
        busy: false,
        roamBusy: false,
        lastPollAt: '',
        lastRoamCheckAt: 0,
        lastError: '',
        timer: null,
        wakeCounter: new Map(),
        sessionTokens: new Map(),
        activeTurns: new Map(),
        commentTargets: new Map(),
        pendingRoamCovers: new Map(),
    };
    const memContactsCache = {
        at: 0,
        hydrated: false,
        friends: [],
        groups: [],
        friendMap: new Map(),
        groupMap: new Map(),
        friendPlatformMap: new Map(),
        groupPlatformMap: new Map(),
        dismissedFriendUids: new Set(),
        quarantinedContacts: [],
    };
    const pendingFactCheckByKey = new Map();
    const pendingIdiomByKey = new Map();
    const { feedbackTimes, turnNoticeTimes, slangResearchingIds, learnerSessions, sendToolSucceededSessions, v2TurnStartAt, pendingWakeKeys, hostLookupUsedKeys, activeWaits, turnLeaseNoted, pendingWakeLeaseTimers, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, sessionPromises, pendingCarryoverReasons, genericWakeCounter, genericChannelLocks, seenForwardIds, seenMessageIds, modelAppliedSessions, reverse, wechatHealth, onebotHealth, } = createSessionStores();
    return {
        slangWindows,
        slangExtractionCooldowns,
        slangSubmitTimes,
        feedbackTimes,
        turnNoticeTimes,
        slangResearchingIds,
        learnerSessions,
        learnerCollectors,
        learnerWaiters,
        collectors,
        pending,
        sendToolSucceededSessions,
        v2TurnStartAt,
        toolCallNames,
        pendingSendToolCalls,
        pendingWakeKeys,
        activeTurnReadOnlyLeases,
        hostLookupUsedKeys,
        activeWaits,
        turnLeaseNoted,
        pendingWakeLeaseTimers,
        wakeConfigUpdatedKeys,
        markReadCalledKeys,
        wakeConfigMissCount,
        sessionPromises,
        promptQueues,
        pendingCarryoverReasons,
        genericWakeCounter,
        genericChannelLocks,
        pendingNcmEventByKey,
        messageMediaStore,
        seenForwardIds,
        seenMessageIds,
        forwardMediaRefs,
        sessionTransportMap,
        qqEntityIds,
        wechatEntityIds,
        modelAppliedSessions,
        social,
        socialV2,
        biliRuntime,
        wechatHealth,
        onebotHealth,
        memContactsCache,
        reverse,
        pendingFactCheckByKey,
        pendingIdiomByKey,
    };
}
