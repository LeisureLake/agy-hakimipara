import { fallbackChannel } from '../runtime-error-telemetry.js';
function trim(store, cap) {
    const before = store.size;
    for (const key of store.keys()) {
        if (store.size <= cap)
            break;
        store.delete(key);
    }
    return before - store.size;
}
export function trimMapToCap(map, maxEntries = 2000) {
    return map instanceof Map ? trim(map, Math.max(16, Number(maxEntries) || 2000)) : 0;
}
export function trimSetToCap(set, maxEntries = 8000) {
    return set instanceof Set ? trim(set, Math.max(32, Number(maxEntries) || 8000)) : 0;
}
export function setBoundedMapEntry(map, key, value, maxEntries = 2000) {
    if (map instanceof Map) {
        map.delete(key);
        map.set(key, value);
        if (map.size > 16)
            trimMapToCap(map, maxEntries);
    }
    return value;
}
export function addBoundedSetEntry(set, item, maxEntries = 8000) {
    if (set instanceof Set) {
        set.delete(item);
        set.add(item);
        if (set.size > 32)
            trimSetToCap(set, maxEntries);
    }
    return item;
}
function clearResource(value, entry) {
    if (!value)
        return;
    if (entry.isTimerMap) {
        clearTimeout(value);
        clearTimeout(value.timer);
    }
    else if (entry.isWaitMap) {
        const list = Array.isArray(value) || value instanceof Set ? value : [value];
        for (const item of list) {
            clearTimeout(item?.timer);
            clearTimeout(item?.quietTimer);
            try {
                item?.cancel?.('session_cleanup');
            }
            catch (cause) {
                /* Continue cleaning the remaining waiters. */
                fallbackChannel.publish('bridge.session-registry:cleanup:clearResource.cancel', cause);
            }
        }
    }
}
function dispose(stores, key, preserveTransport = false) {
    let removed = 0;
    for (const item of stores) {
        if (!item)
            continue;
        const entry = 'store' in item ? item : { store: item };
        if (entry.isTransport && preserveTransport)
            continue;
        const store = entry.store;
        if (store instanceof Map)
            clearResource(store.get(key), entry);
        if (store?.delete(key))
            removed++;
    }
    return removed;
}
function notify(hooks, id, context) {
    let removed = 0;
    for (const hook of hooks) {
        try {
            const n = Number(hook(id, context));
            if (Number.isFinite(n) && n > 0)
                removed += n;
        }
        catch (cause) {
            /* Independent cleanup handlers. */
            fallbackChannel.publish('bridge.session-registry:fallback:notify.hook', cause);
        }
    }
    return removed;
}
export function createSessionRegistry({ byKeyMaps = [], byKeySets = [], bySessionIdMaps = [], bySessionIdSets = [], boundedStores = [], onCleanupKey = [], onCleanupSessionId = [], } = {}) {
    const keyHooks = onCleanupKey.filter((fn) => typeof fn === 'function');
    const sessionIdHooks = onCleanupSessionId.filter((fn) => typeof fn === 'function');
    function registerCleanupHooks({ onCleanupKey: key, onCleanupSessionId: sid, } = {}) {
        if (typeof key === 'function' && !keyHooks.includes(key))
            keyHooks.push(key);
        if (typeof sid === 'function' && !sessionIdHooks.includes(sid))
            sessionIdHooks.push(sid);
    }
    function cleanupSession({ key = '', sessionId = '', preserveTransport = false } = {}) {
        let count = 0;
        if (key) {
            count += dispose(byKeyMaps, key, preserveTransport) + dispose(byKeySets, key);
            count += notify(keyHooks, key, { sessionId, preserveTransport });
        }
        if (sessionId) {
            count += dispose(bySessionIdMaps, sessionId) + dispose(bySessionIdSets, sessionId);
            count += notify(sessionIdHooks, sessionId, { key, preserveTransport });
        }
        return count;
    }
    function sweepBoundedStores() {
        let removed = 0;
        for (const entry of boundedStores) {
            if (!entry?.store)
                continue;
            const cap = Number(entry.maxEntries) || 2000;
            removed +=
                entry.store instanceof Map ? trimMapToCap(entry.store, cap) : trimSetToCap(entry.store, cap);
        }
        return removed;
    }
    function getStats() {
        return {
            byKeyMapCount: byKeyMaps.length,
            byKeySetCount: byKeySets.length,
            bySessionIdMapCount: bySessionIdMaps.length,
            bySessionIdSetCount: bySessionIdSets.length,
            keyHookCount: keyHooks.length,
            sessionIdHookCount: sessionIdHooks.length,
            boundedStoreSizes: boundedStores.map((item, i) => ({
                name: item.name || 'store_' + i,
                size: item.store?.size ?? 0,
                maxEntries: item.maxEntries || 2000,
            })),
        };
    }
    return { registerCleanupHooks, cleanupSession, sweepBoundedStores, getStats };
}
// These tuples define the cleanup domains and also constrain callers at compile time.
// Do not register transient transport and waiter maps as ordinary stores: they have
// distinct teardown rules, including transport preservation during session rotation.
const keyMaps = [
    'slangWindows', 'slangExtractionCooldowns', 'slangSubmitTimes', 'feedbackTimes', 'turnNoticeTimes',
    'wakeConfigMissCount', 'sessionPromises', 'promptQueues', 'pendingCarryoverReasons', 'genericWakeCounter',
    'genericChannelLocks', 'pendingNcmEventByKey', 'messageMediaStore', 'seenForwardIds', 'activeTurnReadOnlyLeases',
    'forwardMediaRefs',
];
const keySets = ['pendingWakeKeys', 'hostLookupUsedKeys', 'wakeConfigUpdatedKeys', 'markReadCalledKeys'];
const sessionMaps = [
    'reverse', 'collectors', 'pendingSendToolCalls', 'v2TurnStartAt', 'toolCallNames', 'modelAppliedSessions',
];
const sessionSets = ['sendToolSucceededSessions', 'turnLeaseNoted'];
export function createBridgeSessionRegistry(stores, cooldowns) {
    const { social } = stores;
    const { factCheckAutoCooldown, pendingFactCheckPrevCooldown } = cooldowns;
    const bounded = (name, maxEntries = 2000) => ({
        name,
        maxEntries,
        store: name === 'factCheckAutoCooldown' || name === 'pendingFactCheckPrevCooldown' ? cooldowns[name] : stores[name],
    });
    return createSessionRegistry({
        byKeyMaps: [
            ...keyMaps.map(name => stores[name]),
            { store: stores.pendingWakeLeaseTimers, isTimerMap: true },
            { store: stores.activeWaits, isWaitMap: true },
            { store: stores.sessionTransportMap, isTransport: true },
            factCheckAutoCooldown, pendingFactCheckPrevCooldown, stores.pendingFactCheckByKey, stores.pendingIdiomByKey,
            social.states, social.recentMessages, social.pendingSummaries, social.silentContext,
        ],
        byKeySets: keySets.map(name => stores[name]),
        bySessionIdMaps: [...sessionMaps.map(name => stores[name]), social.silentTurns],
        bySessionIdSets: [...sessionSets.map(name => stores[name]), social.exitingSessions],
        boundedStores: [
            bounded('sessionTransportMap'), bounded('feedbackTimes'), bounded('turnNoticeTimes'),
            bounded('factCheckAutoCooldown'), bounded('pendingFactCheckPrevCooldown', 1000),
            bounded('pendingFactCheckByKey', 1000), bounded('pendingIdiomByKey', 1000),
            bounded('slangExtractionCooldowns'), bounded('slangSubmitTimes'), bounded('wakeConfigMissCount'),
            bounded('modelAppliedSessions'), bounded('seenMessageIds', 8000),
            bounded('activeTurnReadOnlyLeases'), bounded('forwardMediaRefs'),
        ],
    });
}
