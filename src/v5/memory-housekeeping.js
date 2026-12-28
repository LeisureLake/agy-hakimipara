import { safeParseJsonArray } from '../memory/profile-json.js';
import { createSleepConsolidationMethods } from '../memory/sleep-consolidation.js';
import { createWikiDlqAndRelationMethods } from '../memory/wiki-dlq-and-relations.js';
import { buildClusterWhereSql, formatProfileScope, isPrivateProfileGroupId, isWechatGroupId, } from '../memory/sqlite-identity-and-epochs.js';
import { createGroupEpisodes } from '../group-episodes.js';
import { getAffectionBeijingDate } from '../affection-system.js';
import { buildMemoryArchiveIndex, buildMemoryOverview, buildMemoryStarMapGraph, runBackfillFromSocialV2, } from '../memory/star-map-and-backfill.js';
export function createWikiAndSleep(getEpisodes, { log, db, prepareCached, state }, { getIdentityCluster, isMergedOwner, isMergedUser }, { writeAudit, stmtInsertFact, upsertMemoryFactSegFts }, { syncOwnerFirstEraFactsInTx }, { rebuildWordGraphForScope, expandQqCompatibleScopes }, { syncMissingEmbeddings, pinProfileDeleteEpoch, unpinProfileDeleteEpoch, getProfileDeleteEpoch, listMemberEvents, listAffectionLogs, prepareRecallStmt, }, { archiveFact, maybeRecordConflict, addFact }, { flushTraces }) {
    const { upsertWikiPageRow, synthesizeWikiPagesInTx, enqueueDlq, listDlq, getDlqStats, discardDlqItem, replayDlqItem, replayAllPendingDlq, getWikiPage, listWikiPages, rebuildWikiPages, getWatermark, setWatermark, listWatermarks, upsertRelation, deleteRelation, getGroupMemory, saveGroupMemory, getGroupDetail, listConflicts, resolveConflict, } = createWikiDlqAndRelationMethods({
        db,
        isClosed: () => state.closed,
        log,
        writeAudit,
        expandQqCompatibleScopes,
        formatProfileScope,
        isPrivateProfileGroupId,
        safeParseJsonArray,
        addFact,
        archiveFact,
        consolidateMemberAsync: (opts) => consolidateMemberAsync({ ...opts, groupId: opts.groupId ?? '', userId: opts.userId ?? '' }),
        markHasSupersededFacts: () => {
            state.hasSupersededFactsCache = true;
        },
    });
    const { runSleepConsolidation, runSleepConsolidationAsync, getMemberAffinity, getMemberDetail, collectMemberContextBundle, listStaleProfilesForConsolidation, consolidateMember, consolidateMemberAsync, flushBacklog, flushBacklogAsync, } = createSleepConsolidationMethods({
        db,
        isClosed: () => state.closed,
        markHasSupersededFacts: () => {
            state.hasSupersededFactsCache = true;
        },
        prepareCached,
        isWechatGroupId,
        isPrivateProfileGroupId,
        formatProfileScope,
        getIdentityCluster,
        buildClusterWhereSql,
        isMergedOwner,
        isMergedUser,
        getProfileDeleteEpoch,
        pinProfileDeleteEpoch,
        unpinProfileDeleteEpoch,
        safeParseJsonArray: (raw, n) => safeParseJsonArray(raw ?? null, n),
        writeAudit,
        stmtInsertFact,
        upsertMemoryFactSegFts,
        syncOwnerFirstEraFactsInTx,
        rebuildWordGraphForScope,
        expandQqCompatibleScopes,
        maybeRecordConflict,
        addFact,
        syncMissingEmbeddings,
        listMemberEvents,
        listAffectionLogs,
        prepareRecallStmt,
        flushTraces,
        upsertWikiPageRow,
        synthesizeWikiPagesInTx,
        enqueueDlq,
        getWikiPage,
        rebuildWikiPages,
        getWatermark,
        setWatermark,
        upsertRelation,
        saveGroupMemory,
        log,
        getEpisodes,
    });
    return {
        listWikiPages,
        getWatermark,
        listWatermarks,
        getGroupMemory,
        runSleepConsolidation,
        enqueueDlq,
        listDlq,
        getDlqStats,
        discardDlqItem,
        replayDlqItem,
        replayAllPendingDlq,
        getWikiPage,
        rebuildWikiPages,
        setWatermark,
        upsertRelation,
        deleteRelation,
        saveGroupMemory,
        getGroupDetail,
        listConflicts,
        resolveConflict,
        runSleepConsolidationAsync,
        getMemberAffinity,
        getMemberDetail,
        collectMemberContextBundle,
        listStaleProfilesForConsolidation,
        consolidateMember,
        consolidateMemberAsync,
        flushBacklog,
        flushBacklogAsync,
    };
}
export function createMemoryReports({ dbPath, db, state }, { findIdentityLink, getIdentityCluster, getSchemaVersion }, { stmtUpsertActivity }, { ensureOwnerFirstEraSynced }, { expandQqCompatibleScopes }, { upsertProfile, listMemberEvents, listProfiles, DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C, recall, }, { addFact, recordEvent }, { performanceSnapshot }, { listWikiPages, getWatermark, listWatermarks, getGroupMemory, runSleepConsolidation, }) {
    function getOverview(opts = {}) {
        return buildMemoryOverview({
            isClosed: () => state.closed,
            db,
            dbPath,
            getSchemaVersion,
            performanceSnapshot,
            isPrivateProfileGroupId,
            formatProfileScope,
            recall,
            expandQqCompatibleScopes,
            defaultExplicitLookupMinEvidenceC: DEFAULT_EXPLICIT_LOOKUP_MIN_EVIDENCE_C,
            listProfiles,
            listWatermarks,
        }, opts);
    }
    function getArchiveIndex(opts = {}) {
        return buildMemoryArchiveIndex({
            isClosed: () => state.closed,
            db,
            expandQqCompatibleScopes,
            getGroupMemory,
            listWikiPages,
            getWatermark,
            getAffectionBeijingDate,
        }, opts);
    }
    /**
     * 构建猫的记忆 2D 星空记忆与人际图谱数据（严格过滤私聊 DM 隐私，绝不在群星图中暴露私密节点）。
     */
    function getStarMapGraph(opts = {}) {
        return buildMemoryStarMapGraph({
            isClosed: () => state.closed,
            db,
            isPrivateProfileGroupId,
            isWechatGroupId,
            findIdentityLink,
            expandQqCompatibleScopes,
            listProfiles,
            formatProfileScope,
            getGroupMemory,
            listMemberEvents,
            ensureOwnerFirstEraSynced,
            buildClusterWhereSql,
            getIdentityCluster,
            listWikiPages,
        }, opts);
    }
    /**
     * 冷启动回填：当 SQLite 记忆库尚为空时，将存量 social-v2.json 中的近期对话、群友印象与活跃话题导入 L0/L1/L2。
     */
    function backfillFromSocialV2(conversations) {
        return runBackfillFromSocialV2({
            isClosed: () => state.closed,
            db,
            getAffCfg: () => state.affCfg,
            stmtUpsertActivity,
            recordEvent,
            upsertProfile,
            addFact,
            runSleepConsolidation,
        }, conversations);
    }
    return { getOverview, getArchiveIndex, getStarMapGraph, backfillFromSocialV2 };
}
