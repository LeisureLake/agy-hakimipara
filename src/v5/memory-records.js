import { createPrivateTopics } from './memory-private-topics.js';
import { createFactArchive } from './memory-archives.js';
import { createFactWriter } from './memory-fact-writes.js';
import { createEventWriter } from './memory-event-writes.js';
import { createRecallScope } from '../memory/recall-scope.js';
import { createLexicalRecall } from '../memory/lexical-recall.js';
import { createGrowthStore } from '../memory/growth-store.js';
import { createEmbeddingSyncMethods } from '../memory/embedding-sync.js';
import { safeParseJsonArray } from '../memory/profile-json.js';
import { createVectorRecall } from '../memory/vector-recall.js';
import { createPersonalityGrowth } from '../memory/personality-growth.js';
import { createRecallExplainerMethod } from '../memory/recall-explainer.js';
import { createAffectionAndProfileMethods } from '../memory/affection-and-profiles.js';
import { createSelfPromisesAndHistoryMethods } from '../memory/self-promises-and-history.js';
import { createRoleBondDiaryMethods } from '../memory/role-bond-diary.js';
import { buildClusterWhereSql, createDeleteEpochTracker, formatProfileScope, isPrivateProfileGroupId, isWechatGroupId, } from '../memory/sqlite-identity-and-epochs.js';
import { WordGraph } from '../word-graph.js';
import { normalizeProfileGroupId, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
export function createConversationHistory({ getRoleText, getRoleName, getSelfAccount, db, state }, { resolveOwnerQq, resolveOwnerWechatId, findIdentityLink }) {
    const wordGraphCache = new Map();
    const { recordSelfFactsFromReply, listSelfFacts, deleteSelfFact, addPromise, completePromise, cancelPromise, markPromiseNotified, listPromises, listDuePromises, addSpecialDay, removeSpecialDay, listSpecialDays, listUpcomingSpecialDays, getWordGraph, rebuildWordGraphForScope, pickDormantFact, expandQqCompatibleScopes, searchHistory, getHistoryContext, listHistoryPage, } = createSelfPromisesAndHistoryMethods({
        db,
        isClosed: () => state.closed,
        getRoleText,
        getRoleName,
        getSelfAccount,
        wordGraphCache,
        isPrivateMemoryScope: (...a) => isPrivateMemoryScope(...a),
        buildOwnerInteropPlan: (...a) => buildOwnerInteropPlan(...a),
    });
    const { isPrivateMemoryScope, buildOwnerInteropPlan } = createRecallScope({
        db,
        expandQqCompatibleScopes,
        findIdentityLink,
        buildClusterWhereSql,
        resolveOwnerQq,
        resolveOwnerWechatId,
    });
    return {
        getWordGraph,
        isPrivateMemoryScope,
        buildOwnerInteropPlan,
        recordSelfFactsFromReply,
        addPromise,
        completePromise,
        listPromises,
        addSpecialDay,
        expandQqCompatibleScopes,
        listSelfFacts,
        listUpcomingSpecialDays,
        rebuildWordGraphForScope,
        wordGraphCache,
        deleteSelfFact,
        cancelPromise,
        markPromiseNotified,
        listDuePromises,
        removeSpecialDay,
        listSpecialDays,
        pickDormantFact,
        searchHistory,
        getHistoryContext,
        listHistoryPage,
    };
}
export function createDiaryAndGrowth({ getOwnerWechatId, getGrowthMood, getRoleName, db, state }, { resolveOwnerQq, resolveOwnerWechatId }, { writeAudit }) {
    const { resolveRoleBondPeerKey, getRoleBond, listRoleBonds, upsertRoleBond, noteRoleBondTurn, addRoleDiaryEntry, listRoleDiaries, deleteRoleDiaryEntry, applyRoleBondTagsForSession, buildRoleBondPromptLines, } = createRoleBondDiaryMethods({
        db,
        isClosed: () => state.closed,
        getRoleName,
        resolveOwnerQq: () => resolveOwnerQq(),
        resolveOwnerWechatId: () => resolveOwnerWechatId() ||
            String((typeof getOwnerWechatId === 'function' ? getOwnerWechatId() : getOwnerWechatId) || '')
                .trim()
                .replace(/^wechat:(?:private:)?/i, ''),
        sanitizeDisplayName,
    });
    const growth = createPersonalityGrowth({
        store: createGrowthStore(db),
        ...(getGrowthMood ? { getGrowthMood } : {}),
        resolveOwnerQq,
        resolveOwnerWechatId,
        writeAudit,
        isClosed: () => state.closed,
    });
    return {
        noteRoleBondTurn,
        applyRoleBondTagsForSession,
        growth,
        buildRoleBondPromptLines,
        resolveRoleBondPeerKey,
        getRoleBond,
        listRoleBonds,
        upsertRoleBond,
        addRoleDiaryEntry,
        listRoleDiaries,
        deleteRoleDiaryEntry,
    };
}
export function createProfilesAndSearch({ getMoodState, db, state }, { resolveOwnerQq, createIdentitySnapshot, findIdentityLink, getIdentityCluster, isMergedOwner, isMergedUser, getAffectionConfig, syncUserAffectionRows, }, { writeAudit, checkHasSupersededFacts }, { ensureOwnerFirstEraSynced }, { getWordGraph, isPrivateMemoryScope, buildOwnerInteropPlan }) {
    const { upsertFactEmbedding, getEmbeddingStats, syncMissingEmbeddings } = createEmbeddingSyncMethods({
        db,
        isClosed: () => state.closed,
        invalidateVector: (fid) => vectorRecall.invalidate(fid),
    });
    const { pinProfileDeleteEpoch, unpinProfileDeleteEpoch, markProfileDeleted, getProfileDeleteEpoch } = createDeleteEpochTracker(normalizeProfileGroupId);
    const { upsertProfile, deleteProfile, listMemberEvents, listProfiles, listUnconsolidatedProfiles, insertAffectionLog, listAffectionLogs, setMemberAffection, applyAffectionDelta, getAffectionOverview, } = createAffectionAndProfileMethods({
        db,
        isClosed: () => state.closed,
        ...(getMoodState ? { getMoodState } : {}),
        getAffectionConfig,
        safeParseJsonArray: (raw, n) => safeParseJsonArray(raw ?? null, n),
        isPrivateProfileGroupId,
        isWechatGroupId,
        formatProfileScope,
        isMergedOwner,
        isMergedUser,
        createIdentitySnapshot,
        findIdentityLink,
        getIdentityCluster,
        buildClusterWhereSql,
        syncUserAffectionRows,
        markProfileDeleted,
        writeAudit,
    });
    const DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C = 0.25;
    const DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C = 0.12;
    const { recall, prepareRecallStmt, getFactBm25DocKey, clearRecallCaches } = createLexicalRecall({
        isClosed: () => state.closed,
        db,
        getWordGraph,
        ...(getMoodState ? { getMoodState } : {}),
        checkHasSupersededFacts,
        isPrivateMemoryScope,
        buildOwnerInteropPlan,
        DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C,
        DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C,
    });
    const { explainRecall } = createRecallExplainerMethod({
        db,
        isClosed: () => state.closed,
        ...(getMoodState ? { getMoodState } : {}),
        resolveOwnerQq,
        ensureOwnerFirstEraSynced,
        DEFAULT_AUTO_INJECT_MIN_EVIDENCE_C,
        isPrivateMemoryScope,
        buildOwnerInteropPlan,
        recall,
    });
    const profileHints = new Map();
    const vectorRecall = createVectorRecall(db, () => state.closed);
    return {
        insertAffectionLog,
        vectorRecall,
        recall,
        prepareRecallStmt,
        getFactBm25DocKey,
        profileHints,
        syncMissingEmbeddings,
        pinProfileDeleteEpoch,
        unpinProfileDeleteEpoch,
        getProfileDeleteEpoch,
        listMemberEvents,
        listAffectionLogs,
        upsertProfile,
        listProfiles,
        DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C,
        clearRecallCaches,
        upsertFactEmbedding,
        getEmbeddingStats,
        markProfileDeleted,
        deleteProfile,
        listUnconsolidatedProfiles,
        setMemberAffection,
        applyAffectionDelta,
        getAffectionOverview,
        explainRecall,
    };
}
export function createMemoryWriters(runtime, { resolveOwnerQq, resolveOwnerWechatId, getIdentityCluster, isMergedUser, syncUserAffectionRows, }, { writeAudit, origins, stmtInsertEvent, stmtUpsertActivity, stmtSelectScopeFacts, stmtInsertFact, stmtBumpFact, stmtDeleteFact, upsertRawEventSegFts, upsertMemoryFactSegFts, }, { isOwnerMemoryFact, resolveFirstOwnerAt }, { recordSelfFactsFromReply, addPromise, completePromise, listPromises, addSpecialDay, expandQqCompatibleScopes, isPrivateMemoryScope, }, { noteRoleBondTurn, applyRoleBondTagsForSession, growth }, { insertAffectionLog, vectorRecall }) {
    const { log, db, state } = runtime;
    const { privateTopic, reviewPrivateHabit, privateInteractionHint, setTopicApproval, recordTopicSent, approvedPrivateTopic, } = createPrivateTopics({ db, isClosed: () => state.closed, writeAudit, growth });
    const { archiveFact, restoreFact, undoSupersedeFact, deleteFact } = createFactArchive({
        db,
        isClosed: () => state.closed,
        writeAudit,
        stmtDeleteFact,
        vectorRecall,
    });
    const { maybeRecordConflict, addFact, updateFact } = createFactWriter({
        origins,
        db,
        isClosed: () => state.closed,
        markSuperseded: () => {
            state.hasSupersededFactsCache = true;
        },
        resolveOwnerQq,
        resolveOwnerWechatId,
        writeAudit,
        stmtSelectScopeFacts,
        stmtInsertFact,
        stmtBumpFact,
        upsertMemoryFactSegFts,
        isOwnerMemoryFact,
        resolveFirstOwnerAt,
        expandQqCompatibleScopes,
    });
    const { recordEvent, recordEventAsync } = createEventWriter({
        runtime,
        insertEvent: (scope, at, write) => origins.insert('event', origins.token(scope), at, write),
        log,
        db,
        isClosed: () => state.closed,
        getAffCfg: () => state.affCfg,
        resolveOwnerQq,
        resolveOwnerWechatId,
        getIdentityCluster,
        isMergedUser,
        syncUserAffectionRows,
        writeAudit,
        stmtInsertEvent,
        stmtUpsertActivity,
        upsertRawEventSegFts,
        resolveFirstOwnerAt,
        recordSelfFactsFromReply,
        addPromise,
        completePromise,
        listPromises,
        addSpecialDay,
        noteRoleBondTurn,
        applyRoleBondTagsForSession,
        growth,
        privateTopic,
        archiveFact,
        addFact,
        insertAffectionLog,
        isPrivateMemoryScope,
    });
    return {
        archiveFact,
        maybeRecordConflict,
        addFact,
        recordEvent,
        recordEventAsync,
        reviewPrivateHabit,
        privateInteractionHint,
        setTopicApproval,
        recordTopicSent,
        approvedPrivateTopic,
        restoreFact,
        undoSupersedeFact,
        deleteFact,
        updateFact,
    };
}
