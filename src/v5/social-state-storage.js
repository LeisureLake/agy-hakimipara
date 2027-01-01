import { createAsyncAtomicJsonWriter } from './atomic-json-writer.js';
export function setupPersistence(options) {
    // Only use partial writes after this process has committed a complete baseline.
    const dirtyKeys = new Set();
    const tracked = {
        baseline: null,
        dirtyAllScan: false,
        fullPending: false,
        deferred: new Set(),
        batchTimer: null,
        exportTimer: null,
        retryTimer: null,
        retryCount: 0,
        lastCommittedPaused: false,
        lastCommittedQuarantineSig: '{}',
    };
    const getPersistenceStats = () => ({ ...persistenceStats });
    const lastCommittedJsonByKey = new Map();
    const persistenceStats = {
        fullCommits: 0,
        incrementalCommits: 0,
        skippedUnchangedSessions: 0,
    };
    return {
        ...options,
        log: options.log ?? (() => { }),
        tracked, getPersistenceStats, dirtyKeys, lastCommittedJsonByKey, persistenceStats,
    };
}
function sameSessions(baseline, active) {
    if (!baseline || baseline.size !== active.size)
        return false;
    for (const [key, state] of baseline) {
        if (active.get(key) !== state)
            return false;
    }
    return true;
}
function createSnapshotCodec({ socialV2, seenForwardIds, runtimeDb, log, }) {
    function snapshot(keys) {
        const obj = {
            paused: socialV2.paused,
            conversations: Object.create(null),
            ...(socialV2.quarantinedConversations?.size ? { quarantinedConversations: Object.create(null) } : {}),
        };
        if (obj.quarantinedConversations) {
            for (const [qk, qVal] of socialV2.quarantinedConversations) {
                obj.quarantinedConversations[qk] = qVal;
            }
        }
        const snapshotTime = Date.now();
        for (const key of keys) {
            const st = socialV2.conversations.get(key);
            obj.conversations[key] = {
                wakeConfig: st.wakeConfig,
                recentMessages: st.recentMessages.slice(-200),
                unread: st.unread.slice(-100),
                lastWakeReason: st.lastWakeReason,
                lastAiReplyAt: st.lastAiReplyAt,
                lastActionAt: st.lastActionAt,
                agentToken: st.agentToken,
                bootstrapSent: st.bootstrapSent,
                wakeTimes: st.wakeTimes.slice(-200),
                sendTimes: st.sendTimes.slice(-500),
                stickerCollectTimes: Array.isArray(st.stickerCollectTimes) ? st.stickerCollectTimes.slice(-500) : [],
                lastIncomingAt: st.lastIncomingAt || 0,
                preSleepWaitSatisfiedAt: st.preSleepWaitSatisfiedAt || 0,
                preSleepWaitObservedAt: st.preSleepWaitObservedAt || 0,
                preSleepWaitAccumMs: st.preSleepWaitAccumMs || 0,
                lastUnreadSeq: st.lastUnreadSeq || 0,
                lastReadThroughSeq: st.lastReadThroughSeq || 0,
                ...(st.providerScopeId ? { providerScopeId: String(st.providerScopeId) } : {}),
                activeTopics: Array.isArray(st.activeTopics) ? st.activeTopics.slice(-50) : [],
                pendingThoughts: Array.isArray(st.pendingThoughts) ? st.pendingThoughts.slice(-50) : [],
                mutedUntil: st.mutedUntil > snapshotTime ? st.mutedUntil : 0,
                postMuteWaitExplicitAt: Boolean(st.postMuteWaitExplicitAt),
                memberImpressions: st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {},
                ownerProactive: st.ownerProactive
                    ? {
                        lastChatTime: st.ownerProactive.lastChatTime || 0,
                        unansweredProactiveCount: st.ownerProactive.unansweredProactiveCount || 0,
                        consecutiveSilentCount: st.ownerProactive.consecutiveSilentCount || 0,
                        isSleeping: st.ownerProactive.isSleeping === true,
                        wakeUpAt: st.ownerProactive.wakeUpAt || 0,
                        morningAlarmSent: st.ownerProactive.morningAlarmSent === true,
                        tempActiveUntil: st.ownerProactive.tempActiveUntil || 0,
                        proactiveNextAt: st.ownerProactive.proactiveNextAt || 0,
                        ownerGoodnightAt: st.ownerProactive.ownerGoodnightAt || 0,
                        lastBotSlotAdjustNote: st.ownerProactive.lastBotSlotAdjustNote || '',
                        eventAlarms: Array.isArray(st.ownerProactive.eventAlarms) ? st.ownerProactive.eventAlarms.slice(-20) : [],
                        logs: Array.isArray(st.ownerProactive.logs) ? st.ownerProactive.logs.slice(-60) : [],
                    }
                    : undefined,
                seenForwardIds: Array.from(seenForwardIds.get(key) || []).slice(-1000),
            };
        }
        return obj;
    }
    function commitSnapshot(obj, pruneMissing) {
        const { conversations, ...meta } = obj;
        try {
            const written = runtimeDb?.upsertSessionStatesBatch?.(conversations, meta, Date.now(), {
                pruneMissing, noWait: true,
            });
            return written === Object.keys(conversations).length;
        }
        catch (error) {
            log('保存会话数据库失败:', error?.message ?? error);
            return false;
        }
    }
    return { snapshot, commitSnapshot };
}
function createFingerprints({ tracked, dirtyKeys, socialV2, lastCommittedJsonByKey, persistenceStats, runtimeDb, }, { snapshot, commitSnapshot }) {
    function clearBatch() {
        for (const job of tracked.deferred)
            clearImmediate(job);
        tracked.deferred.clear();
        if (tracked.batchTimer)
            clearTimeout(tracked.batchTimer);
        if (tracked.retryTimer)
            clearTimeout(tracked.retryTimer);
        tracked.retryTimer = null;
        if (tracked.exportTimer)
            clearTimeout(tracked.exportTimer);
        tracked.batchTimer = tracked.exportTimer = null;
        tracked.dirtyAllScan = false;
        dirtyKeys.clear();
    }
    function buildJsonOnlySnapshotObject() {
        return snapshot(socialV2.conversations.keys());
    }
    function updateFingerprintsFromObject(obj) {
        tracked.lastCommittedPaused = Boolean(obj.paused);
        tracked.lastCommittedQuarantineSig = JSON.stringify(obj.quarantinedConversations || {});
        for (const [k, v] of Object.entries(obj.conversations || {})) {
            lastCommittedJsonByKey.set(k, JSON.stringify(v));
        }
        for (const k of [...lastCommittedJsonByKey.keys()]) {
            if (!socialV2.conversations.has(k))
                lastCommittedJsonByKey.delete(k);
        }
    }
    function buildSocialV2SnapshotObject() {
        clearBatch();
        const obj = snapshot(socialV2.conversations.keys());
        if (commitSnapshot(obj, true)) {
            tracked.baseline = new Map(socialV2.conversations);
            updateFingerprintsFromObject(obj);
            tracked.fullPending = false;
            persistenceStats.fullCommits += 1;
            tracked.retryCount = 0;
        }
        else {
            tracked.baseline = null;
            // Keep the JSON fallback intact and repair SQLite from current memory, never an old delta.
            tracked.fullPending = Boolean(runtimeDb?.upsertSessionStatesBatch);
            if (tracked.fullPending)
                obj.pendingRuntimeAt = Date.now();
            if (tracked.fullPending && tracked.retryCount < 3) {
                tracked.retryTimer = setTimeout(buildSocialV2SnapshotObject, 1000 * 2 ** tracked.retryCount++);
                tracked.retryTimer.unref?.();
            }
        }
        return obj;
    }
    return { buildJsonOnlySnapshotObject, buildSocialV2SnapshotObject, updateFingerprintsFromObject };
}
// A fresh profile without sessions has only two small fields. Avoid spawning
// a worker for this snapshot, keeping large or quarantined data off-thread.
function isEmptySnapshot(value) {
    if (!('conversations' in value) || 'quarantinedConversations' in value)
        return false;
    const sessions = value.conversations;
    if (!sessions || typeof sessions !== 'object')
        return false;
    for (const key in sessions)
        if (Object.hasOwn(sessions, key))
            return false;
    return true;
}
function createCommit({ tracked, socialV2, dirtyKeys, lastCommittedJsonByKey, persistenceStats, log, socialV2File, atomicWriteJson, slowWorkerPool, }, { snapshot, commitSnapshot }, { buildJsonOnlySnapshotObject, buildSocialV2SnapshotObject, }) {
    function persistChanges() {
        tracked.batchTimer = null;
        const partial = sameSessions(tracked.baseline, socialV2.conversations);
        const checkAll = tracked.dirtyAllScan;
        tracked.dirtyAllScan = false;
        try {
            if (partial) {
                const candidateKeys = checkAll ? [...socialV2.conversations.keys()] : [...dirtyKeys];
                const snap = snapshot(candidateKeys);
                const qSig = JSON.stringify(snap.quarantinedConversations || {});
                const metaChanged = tracked.lastCommittedPaused !== Boolean(snap.paused) || tracked.lastCommittedQuarantineSig !== qSig;
                const filteredConvs = {};
                const pending = new Map();
                for (const [k, v] of Object.entries(snap.conversations || {})) {
                    const ser = JSON.stringify(v);
                    if (checkAll && lastCommittedJsonByKey.get(k) === ser) {
                        persistenceStats.skippedUnchangedSessions += 1;
                        continue;
                    }
                    filteredConvs[k] = v;
                    pending.set(k, ser);
                }
                if (pending.size === 0 && !metaChanged) {
                    dirtyKeys.clear();
                    return;
                }
                const deltaObj = { ...snap, conversations: filteredConvs };
                if (commitSnapshot(deltaObj, false)) {
                    for (const [k, ser] of pending)
                        lastCommittedJsonByKey.set(k, ser);
                    tracked.lastCommittedPaused = Boolean(snap.paused);
                    tracked.lastCommittedQuarantineSig = qSig;
                    persistenceStats.incrementalCommits += 1;
                    dirtyKeys.clear();
                    tracked.exportTimer ??= setTimeout(() => {
                        tracked.exportTimer = null;
                        socialV2AsyncWriter.schedule(buildJsonOnlySnapshotObject);
                    }, 5000);
                    tracked.exportTimer.unref?.();
                    return;
                }
            }
        }
        catch (error) {
            log('增量保存会话失败，改用完整快照:', error?.message ?? error);
        }
        scheduleFull();
    }
    function scheduleFull() {
        // The JSON writer coalesces callbacks. An export must never displace a full DB commit.
        tracked.fullPending = true;
        tracked.baseline = null;
        if (tracked.batchTimer)
            clearTimeout(tracked.batchTimer);
        if (tracked.exportTimer)
            clearTimeout(tracked.exportTimer);
        tracked.batchTimer = tracked.exportTimer = null;
        socialV2AsyncWriter.schedule(buildSocialV2SnapshotObject);
    }
    const socialV2AsyncWriter = createAsyncAtomicJsonWriter(socialV2File, {
        debounceMs: 350,
        syncWriteFn: (file, data) => atomicWriteJson(file, data, { allowInPlace: false }),
        serializeOffThread: (snap) => (slowWorkerPool && !isEmptySnapshot(snap) ? slowWorkerPool.stringifyJsonOffThread(snap) : `${JSON.stringify(snap, null, 2)}\n`),
        log,
    });
    function flushSocialV2StateNow() {
        try {
            socialV2AsyncWriter.flushSync(buildSocialV2SnapshotObject);
        }
        catch (error) {
            log('保存 socialV2 状态失败:', error?.message ?? error);
        }
    }
    return { scheduleFull, persistChanges, socialV2AsyncWriter, flushSocialV2StateNow };
}
function createBatch({ tracked, dirtyKeys, socialV2, }, { scheduleFull, persistChanges, socialV2AsyncWriter, flushSocialV2StateNow }) {
    function scheduleSaveInternal(key, keys) {
        const requested = keys?.length ? keys : key ? [key] : [];
        if (requested.length && requested.every(k => tracked.baseline?.has(k))) {
            for (const k of requested)
                dirtyKeys.add(k);
        }
        else if (!requested.length && tracked.baseline?.size && sameSessions(tracked.baseline, socialV2.conversations)) {
            tracked.dirtyAllScan = true;
        }
        else {
            scheduleFull();
            return;
        }
        tracked.batchTimer ??= setTimeout(persistChanges, 350);
        tracked.batchTimer.unref?.();
    }
    function saveSocialV2State({ immediate = false, key, keys, defer = false } = {}) {
        if (immediate) {
            flushSocialV2StateNow();
            return;
        }
        if (defer) {
            const job = setImmediate(() => {
                tracked.deferred.delete(job);
                scheduleSaveInternal(key, keys);
            });
            tracked.deferred.add(job);
            return;
        }
        scheduleSaveInternal(key, keys);
    }
    globalThis.__qqCatFlushSocialV2State = () => {
        if (tracked.fullPending || tracked.deferred.size || tracked.batchTimer || tracked.exportTimer || socialV2AsyncWriter.isPending())
            flushSocialV2StateNow();
    };
    return { saveSocialV2State };
}
export function createSocialStateStorage(input) {
    const codec = createSnapshotCodec(input);
    const fingerprints = createFingerprints(input, codec);
    const commit = createCommit(input, codec, fingerprints);
    const batch = createBatch(input, commit);
    return {
        ...batch,
        ...fingerprints,
        snapshot: codec.snapshot,
        socialV2AsyncWriter: commit.socialV2AsyncWriter,
        flushSocialV2StateNow: commit.flushSocialV2StateNow,
    };
}
