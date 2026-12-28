import { PendingWakes } from './wake-ownership.js';
// Each bridge process owns its own session caches and transport state.
export function createBridgeStateStores() {
    const slangWindows = new Map();
    const slangExtractionCooldowns = new Map();
    const slangSubmitTimes = new Map();
    const feedbackTimes = new Map();
    const turnNoticeTimes = new Map();
    const slangResearchingIds = new Set();
    const learnerSessions = new Set();
    const learnerCollectors = new Map();
    const learnerWaiters = new Map();
    const collectors = new Map();
    const sendToolSucceededSessions = new Set();
    const v2TurnStartAt = new Map();
    const toolCallNames = new Map();
    const pendingSendToolCalls = new Map();
    const pendingWakeKeys = new PendingWakes();
    const activeTurnReadOnlyLeases = new Map();
    const hostLookupUsedKeys = new Set();
    const activeWaits = new Map();
    const turnLeaseNoted = new Set();
    const pendingWakeLeaseTimers = new Map();
    const wakeConfigUpdatedKeys = new Set();
    const markReadCalledKeys = new Set();
    const wakeConfigMissCount = new Map();
    const sessionPromises = new Map();
    const promptQueues = new Map();
    const pendingCarryoverReasons = new Map();
    const genericWakeCounter = new Map();
    const genericChannelLocks = new Map();
    const pendingNcmEventByKey = new Map();
    const messageMediaStore = new Map();
    const seenForwardIds = new Map();
    const seenMessageIds = new Set();
    const forwardMediaRefs = new Map();
    const sessionTransportMap = new Map();
    const qqEntityIds = { groups: new Set(), friends: new Set() };
    const wechatEntityIds = { groups: new Set(), friends: new Set() };
    const modelAppliedSessions = new Map();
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
    const { wechatHealth, onebotHealth, memContactsCache } = createTransportState();
    const reverse = new Map();
    const pendingFactCheckByKey = new Map();
    const pendingIdiomByKey = new Map();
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
function createTransportState() {
    const wechatHealth = {
        connected: false,
        accountOnline: null,
        selfId: '',
        nickname: '',
        lastPacketAt: 0,
        lastError: '',
    };
    const onebotHealth = {
        connected: false,
        lastPacketAt: 0,
        lastPacketKind: '',
        accountOnline: null,
        good: null,
        goodSource: '',
        goodError: '',
        goodCheckedAt: 0,
        degraded: false,
        reason: '',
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
    return { wechatHealth, onebotHealth, memContactsCache };
}
