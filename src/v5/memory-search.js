import { createPromptInjectionMethods } from '../memory/prompt-injection.js';
import { buildClusterWhereSql } from '../memory/sqlite-identity-and-epochs.js';
import { createHybridRecall } from '../memory/hybrid-recall.js';
export function createSearchAndInjection({ getIdentityLinks, resolveWechatUid, lookupFriendRemark, lookupGroupCard, dbPath, db, recentInjectionTracker, peerInjectionCooldown, state, }, { resolveOwnerQq, createIdentitySnapshot, findIdentityLink, getIdentityCluster, getAffectionConfig, }, { resolveFirstOwnerAt, trackingScope }, { listSelfFacts, listPromises, listUpcomingSpecialDays, expandQqCompatibleScopes, isPrivateMemoryScope, buildOwnerInteropPlan, }, { buildRoleBondPromptLines }, { recall, prepareRecallStmt, getFactBm25DocKey, profileHints, vectorRecall, }) {
    const metrics = {
        calls: 0,
        cacheHits: 0,
        embedQueries: 0,
        expired: 0,
        suppressed: 0,
        delivered: 0,
        quoted: 0,
        historical: 0,
        scanFallbacks: 0,
        traceDrops: 0,
    };
    const durations = [];
    function performanceSnapshot() {
        const sorted = [...durations].sort((a, b) => a - b);
        const pct = (n) => Math.round((sorted[Math.ceil(sorted.length * n) - 1] || 0) * 10) / 10;
        return { ...metrics, samples: sorted.length, p50: pct(0.5), p95: pct(0.95) };
    }
    async function recallAsync(opts = {}) {
        const start = performance.now();
        const timing = opts.timing || {};
        delete timing.expired;
        delete timing.cached;
        try {
            return await recallHybrid({ ...opts, timing });
        }
        finally {
            durations.push(performance.now() - start);
            if (durations.length > 256)
                durations.shift();
            metrics.calls++;
            if (timing.cached !== undefined)
                metrics.embedQueries++;
            if (timing.cached)
                metrics.cacheHits++;
            if (timing.expired)
                metrics.expired++;
        }
    }
    const { recallHybrid, stopHistoryScan, getRecallRevision } = createHybridRecall({
        db,
        dbPath,
        recall,
        vectorRecall,
        isPrivateMemoryScope,
        buildOwnerInteropPlan,
        getFactBm25DocKey,
        metrics,
        isClosed: () => state.closed,
    });
    const { buildPromptInjection, flushTraces, listRecentRecalls } = createPromptInjectionMethods({
        db,
        isClosed: () => state.closed,
        getAffectionConfig,
        getQuerySlangFn: () => state.activeQuerySlangFn,
        resolveOwnerQq,
        resolveFirstOwnerAt,
        createIdentitySnapshot,
        findIdentityLink,
        getIdentityCluster,
        buildClusterWhereSql,
        buildOwnerInteropPlan,
        prepareRecallStmt,
        recall,
        trackingScope,
        recentInjectionTracker,
        peerInjectionCooldown,
        expandQqCompatibleScopes,
        listSelfFacts,
        listPromises,
        listUpcomingSpecialDays,
        buildRoleBondPromptLines,
        profileHints,
        metrics,
        resolveWechatUid,
        getIdentityLinks,
        lookupFriendRemark,
        lookupGroupCard,
    });
    return {
        flushTraces,
        performanceSnapshot,
        stopHistoryScan,
        recallAsync,
        getRecallRevision,
        buildPromptInjection,
        listRecentRecalls,
    };
}
