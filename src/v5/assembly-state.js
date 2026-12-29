import { PendingWakes } from './wake-ownership.js';
// Only session-local containers live here. The bridge wires service-specific caches.
export function createSessionStores() {
    const feedbackTimes = new Map();
    const turnNoticeTimes = new Map();
    const slangResearchingIds = new Set();
    const learnerSessions = new Set();
    const sendToolSucceededSessions = new Set();
    const v2TurnStartAt = new Map();
    const pendingWakeKeys = new PendingWakes();
    const hostLookupUsedKeys = new Set();
    const activeWaits = new Map();
    const turnLeaseNoted = new Set();
    const pendingWakeLeaseTimers = new Map();
    const wakeConfigUpdatedKeys = new Set();
    const markReadCalledKeys = new Set();
    const wakeConfigMissCount = new Map();
    const sessionPromises = new Map();
    const pendingCarryoverReasons = new Map();
    const genericWakeCounter = new Map();
    const genericChannelLocks = new Map();
    const seenForwardIds = new Map();
    const seenMessageIds = new Set();
    const modelAppliedSessions = new Map();
    const reverse = new Map();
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
    return {
        feedbackTimes,
        turnNoticeTimes,
        slangResearchingIds,
        learnerSessions,
        sendToolSucceededSessions,
        v2TurnStartAt,
        pendingWakeKeys,
        hostLookupUsedKeys,
        activeWaits,
        turnLeaseNoted,
        pendingWakeLeaseTimers,
        wakeConfigUpdatedKeys,
        markReadCalledKeys,
        wakeConfigMissCount,
        sessionPromises,
        pendingCarryoverReasons,
        genericWakeCounter,
        genericChannelLocks,
        seenForwardIds,
        seenMessageIds,
        modelAppliedSessions,
        reverse,
        wechatHealth,
        onebotHealth,
    };
}
