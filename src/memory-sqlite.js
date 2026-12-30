import { registerGroupMemory } from './v5/group-memory.js';
import { buildCjkFtsTerms, cosineSimilarity, extractMemberFactsFromTexts, filterEventsWithAntiFeedbackFirewall, passesMemoryQualityGate, sanitizeDisplayName } from './memory/text-and-member-heuristics.js';
import { openMemoryDatabase, createMemoryIdentity } from './v5/memory-sqlite-services.js';
export { MEMORY_SCHEMA_VERSION } from './v5/memory-sqlite-services.js';
import { runSqliteMaintenance } from './runtime-stability.js';
import { createGroupEpisodes } from './group-episodes.js';
import { normalizeProfileGroupId } from './memory/text-and-member-heuristics.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import { prepareMemoryJournal, createRecallTracking } from './v5/memory-storage.js';
import { createConversationHistory, createDiaryAndGrowth, createProfilesAndSearch, createMemoryWriters, } from './v5/memory-records.js';
import { createSearchAndInjection } from './v5/memory-search.js';
import { createWikiAndSleep, createMemoryReports } from './v5/memory-housekeeping.js';
export { buildCjkFtsTerms, cosineSimilarity, extractMemberFactsFromTexts, filterEventsWithAntiFeedbackFirewall, passesMemoryQualityGate, sanitizeDisplayName, };
function createMemoryLifecycle({ log, db, recentInjectionTracker, preparedStmtPool, state }, { mergeOwnerAffectionNow, mergeAllUsersAffectionNow }, { wordGraphCache }, { clearRecallCaches, profileHints, vectorRecall }, { stopHistoryScan, flushTraces }) {
    try {
        if (state.affCfg.mergeAllUserAffection !== false)
            mergeAllUsersAffectionNow();
        else
            mergeOwnerAffectionNow();
    }
    catch (cause) {
        fallbackChannel.publish('memory-sqlite:fallback:createSqliteMemoryEngine.mergeAllUsersAffectionNow', cause);
    }
    function close() {
        if (state.closed)
            return;
        flushTraces({ closing: true });
        state.closed = true;
        stopHistoryScan();
        vectorRecall.clear();
        clearRecallCaches();
        for (const cache of [profileHints, recentInjectionTracker, wordGraphCache, preparedStmtPool])
            cache.clear();
        try {
            db.close();
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:cleanup:close', cause);
        }
    }
    const episodes = createGroupEpisodes(db, log);
    function getSqlitePragmaSnapshot() {
        if (state.closed)
            return { busyTimeoutMs: 0, journalMode: 'closed', cacheSize: 0, preparedPoolSize: 0 };
        return {
            busyTimeoutMs: Number(db
                .prepareCached('PRAGMA busy_timeout')
                .get()?.timeout) || 0,
            journalMode: String(db
                .prepareCached('PRAGMA journal_mode')
                .get()?.journal_mode || ''),
            cacheSize: Number(db
                .prepareCached('PRAGMA cache_size')
                .get()?.cache_size) || 0,
            preparedPoolSize: preparedStmtPool.size,
        };
    }
    return { close, episodes, getSqlitePragmaSnapshot };
}
function createMemoryServices(settings) {
    const runtime = openMemoryDatabase('memory-v2.sqlite', settings);
    const identity = createMemoryIdentity(runtime);
    const journal = prepareMemoryJournal(runtime);
    const tracking = createRecallTracking(runtime, identity);
    const history = createConversationHistory(runtime, identity);
    const diary = createDiaryAndGrowth(runtime, identity, journal);
    const profiles = createProfilesAndSearch(runtime, identity, journal, tracking, history);
    const writes = createMemoryWriters(runtime, identity, journal, tracking, history, diary, profiles);
    const search = createSearchAndInjection(runtime, identity, tracking, history, diary, profiles);
    const maintenance = createWikiAndSleep(() => lifecycle.episodes, runtime, identity, journal, tracking, history, profiles, writes, search);
    const reports = createMemoryReports(runtime, identity, journal, tracking, history, profiles, writes, search, maintenance);
    const lifecycle = createMemoryLifecycle(runtime, identity, history, profiles, search);
    return { runtime, identity, tracking, history, diary, profiles, writes, search, maintenance, reports, lifecycle };
}
export function createSqliteMemoryEngine(settings = {}) {
    const { runtime, identity, tracking, history, diary, profiles, writes, search, maintenance, reports, lifecycle } = createMemoryServices(settings);
    const engine = registerGroupMemory({
        dbPath: runtime.dbPath,
        getSqlitePragmaSnapshot: lifecycle.getSqlitePragmaSnapshot,
        setQuerySlangFn: runtime.setQuerySlangFn,
        episodes: lifecycle.episodes,
        lastSleepTime: () => runtime.state.closed
            ? 0
            : runtime.db
                .prepareCached('SELECT ran_at FROM sleep_runs ORDER BY id DESC LIMIT 1')
                .get()?.ran_at || 0,
        getSchemaVersion: identity.getSchemaVersion,
        createHotBackup: identity.createHotBackup,
        recordEvent: writes.recordEvent,
        recordEventAsync: writes.recordEventAsync,
        recordSelfFactsFromReply: history.recordSelfFactsFromReply,
        resolveRoleBondPeerKey: diary.resolveRoleBondPeerKey,
        getRoleBond: diary.getRoleBond,
        listRoleBonds: diary.listRoleBonds,
        upsertRoleBond: diary.upsertRoleBond,
        noteRoleBondTurn: diary.noteRoleBondTurn,
        addRoleDiaryEntry: diary.addRoleDiaryEntry,
        listRoleDiaries: diary.listRoleDiaries,
        deleteRoleDiaryEntry: diary.deleteRoleDiaryEntry,
        applyRoleBondTagsForSession: diary.applyRoleBondTagsForSession,
        buildRoleBondPromptLines: diary.buildRoleBondPromptLines,
        listSelfFacts: history.listSelfFacts,
        deleteSelfFact: history.deleteSelfFact,
        addPromise: history.addPromise,
        completePromise: history.completePromise,
        cancelPromise: history.cancelPromise,
        markPromiseNotified: history.markPromiseNotified,
        listPromises: history.listPromises,
        listDuePromises: history.listDuePromises,
        addSpecialDay: history.addSpecialDay,
        removeSpecialDay: history.removeSpecialDay,
        listSpecialDays: history.listSpecialDays,
        listUpcomingSpecialDays: history.listUpcomingSpecialDays,
        getWordGraph: history.getWordGraph,
        rebuildWordGraphForScope: history.rebuildWordGraphForScope,
        pickDormantFact: history.pickDormantFact,
        clearRecentInjections: tracking.clearRecentInjections,
        growth: diary.growth,
        approvedPrivateTopic: writes.approvedPrivateTopic,
        privateInteractionHint: writes.privateInteractionHint,
        reviewPrivateHabit: writes.reviewPrivateHabit,
        recordTopicSent: writes.recordTopicSent,
        setTopicApproval: writes.setTopicApproval,
        addFact: writes.addFact,
        updateFact: writes.updateFact,
        archiveFact: writes.archiveFact,
        restoreFact: writes.restoreFact,
        undoSupersedeFact: writes.undoSupersedeFact,
        deleteFact: writes.deleteFact,
        upsertProfile: profiles.upsertProfile,
        deleteProfile: profiles.deleteProfile,
        hasProfile({ groupId, userId }) {
            return (!runtime.state.closed &&
                Boolean(runtime.db
                    .prepareCached('SELECT 1 FROM member_profiles WHERE group_id = ? AND user_id = ?')
                    .get(normalizeProfileGroupId(groupId), String(userId || '').trim())));
        },
        markProfileDeleted: profiles.markProfileDeleted,
        listProfiles: profiles.listProfiles,
        listUnconsolidatedProfiles: profiles.listUnconsolidatedProfiles,
        listMemberEvents: profiles.listMemberEvents,
        searchHistory: history.searchHistory,
        getHistoryContext: history.getHistoryContext,
        listHistoryPage: history.listHistoryPage,
        upsertRelation: maintenance.upsertRelation,
        deleteRelation: maintenance.deleteRelation,
        getGroupMemory: maintenance.getGroupMemory,
        saveGroupMemory: maintenance.saveGroupMemory,
        getGroupDetail: maintenance.getGroupDetail,
        getMemberDetail: maintenance.getMemberDetail,
        getMemberAffinity: maintenance.getMemberAffinity,
        collectMemberContextBundle: maintenance.collectMemberContextBundle,
        listStaleProfilesForConsolidation: maintenance.listStaleProfilesForConsolidation,
        listConflicts: maintenance.listConflicts,
        resolveConflict: maintenance.resolveConflict,
        consolidateMember: maintenance.consolidateMember,
        consolidateMemberAsync: maintenance.consolidateMemberAsync,
        flushBacklog: maintenance.flushBacklog,
        flushBacklogAsync: maintenance.flushBacklogAsync,
        recall: profiles.recall,
        recallAsync: search.recallAsync,
        touchRecalledFacts: tracking.touchRecalledFacts,
        getFirstOwnerAt: () => tracking.resolveFirstOwnerAt(identity.resolveOwnerQq()),
        explainRecall: profiles.explainRecall,
        upsertFactEmbedding: profiles.upsertFactEmbedding,
        getEmbeddingStats: profiles.getEmbeddingStats,
        syncMissingEmbeddings: profiles.syncMissingEmbeddings,
        buildPromptInjection: search.buildPromptInjection,
        listRecentRecalls: search.listRecentRecalls,
        getAffectionConfig: identity.getAffectionConfig,
        setAffectionConfig: identity.setAffectionConfig,
        mergeOwnerAffectionNow: identity.mergeOwnerAffectionNow,
        mergeAllUsersAffectionNow: identity.mergeAllUsersAffectionNow,
        setMemberAffection: profiles.setMemberAffection,
        applyAffectionDelta: profiles.applyAffectionDelta,
        listAffectionLogs: profiles.listAffectionLogs,
        getAffectionOverview: profiles.getAffectionOverview,
        getWatermark: maintenance.getWatermark,
        setWatermark: maintenance.setWatermark,
        listWatermarks: maintenance.listWatermarks,
        runSleepConsolidation: maintenance.runSleepConsolidation,
        runSleepConsolidationAsync: maintenance.runSleepConsolidationAsync,
        getRecallRevision: search.getRecallRevision,
        runMaintenance: () => runtime.state.closed
            ? { ok: false, integrityOk: false, error: 'closed' }
            : runSqliteMaintenance(runtime.db),
        enqueueDlq: maintenance.enqueueDlq,
        listDlq: maintenance.listDlq,
        getDlqStats: maintenance.getDlqStats,
        replayDlqItem: maintenance.replayDlqItem,
        replayAllPendingDlq: maintenance.replayAllPendingDlq,
        discardDlqItem: maintenance.discardDlqItem,
        getWikiPage: maintenance.getWikiPage,
        listWikiPages: maintenance.listWikiPages,
        rebuildWikiPages: maintenance.rebuildWikiPages,
        getArchiveIndex: reports.getArchiveIndex,
        getStarMapGraph: reports.getStarMapGraph,
        backfillFromSocialV2: reports.backfillFromSocialV2,
        getOverview: reports.getOverview,
        close: lifecycle.close,
    }, runtime);
    // Internal inbox capability. Keep the enumerable v4 plugin API stable.
    Object.defineProperty(engine, 'recordEventAsync', { enumerable: false });
    return engine;
}
