import { bindKnowledgeChecks } from '../v5/sleep-knowledge.js';
import { DatabaseSync } from 'node:sqlite';
import { createAffectionSync } from '../memory/affection-sync.js';
import { createGrowthStore } from '../memory/growth-store.js';
import { createEmbeddingSyncMethods } from '../memory/embedding-sync.js';
import { createAffectionAndProfileMethods } from '../memory/affection-and-profiles.js';
import { createSleepConsolidationMethods } from '../memory/sleep-consolidation.js';
import { createPromptInjectionMethods } from '../memory/prompt-injection.js';
import { DEFAULT_AFFECTION_CONFIG, normalizeAffectionConfig } from '../affection-system.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRecentInjectionTracker } from '../cat-memory-v20.js';
import { buildClusterWhereSql, createIdentityLinkHelpers, isNumericUserUid, isWechatGroupId } from '../memory/sqlite-identity-and-epochs.js';
import { buildCjkFtsTerms, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
import { createBackupAndRunStartupMigrations, initSqliteMemorySchema } from '../memory/schema-and-migrations.js';
/**
 * SQLite 分层长期记忆 + 群友立体画像 + 夜间 Sleep 离线整理 (src/memory-sqlite.js)
 *
 * 基于 Node 22+ 原生内置 `node:sqlite`（零外部 C++ 编译依赖）：
 * - L0 `raw_events`：实时写入群聊与私聊消息流，自动保留最近窗口并在 Sleep 时裁剪；
 * - L1 `memory_facts` + `memory_facts_fts` (FTS5)：经质量门控过滤的客观事实与偏好，支持自动去重合并；
 * - L2 `member_profiles`：结合活跃度/互动亲密度/兴趣标签与印象文本的群友立体画像；
 * - 混合召回：SQLite FTS5 初筛 + `bm25-search.js` 中文二元分词 + 时间衰减重排；
 * - 夜间 Sleep 整理 (`runSleepConsolidation`)：凌晨离线合并重复事实、清除陈旧低权重噪音并从 L0 提取高频标签充实画像。
 */
export const MEMORY_SCHEMA_VERSION = 3;
export function openMemoryDatabase(filename, { stateDir = '', affectionConfig = DEFAULT_AFFECTION_CONFIG, getOwnerQq = null, getOwnerWechatId = null, getIdentityLinks = null, resolveWechatUid = null, lookupFriendRemark = null, lookupGroupCard = null, getMoodState = null, getGrowthMood = null, getRoleText = null, replayPolicy = null, getRoleName = null, getSelfAccount = null, querySlangFn = null, log = () => { }, } = {}) {
    fs.mkdirSync(stateDir, { recursive: true });
    const dbPath = path.join(stateDir, filename);
    const db = new DatabaseSync(dbPath);
    bindKnowledgeChecks(db);
    const state = {
        closed: false,
        affCfg: normalizeAffectionConfig(affectionConfig),
        activeQuerySlangFn: typeof querySlangFn === 'function' ? querySlangFn : null,
        hasSupersededFactsCache: null,
    };
    function setQuerySlangFn(fn) {
        state.activeQuerySlangFn = typeof fn === 'function' ? fn : null;
    }
    const recentInjectionTracker = createRecentInjectionTracker();
    const peerInjectionCooldown = new Map();
    const preparedStmtPool = new Map();
    const MAX_PREPARED_STMT_POOL = 320;
    function prepareCached(sql) {
        let stmt = preparedStmtPool.get(sql);
        if (stmt) {
            preparedStmtPool.delete(sql);
            preparedStmtPool.set(sql, stmt);
            return stmt;
        }
        stmt = db.prepare(sql);
        if (preparedStmtPool.size >= MAX_PREPARED_STMT_POOL) {
            const oldestKey = preparedStmtPool.keys().next().value;
            if (oldestKey !== undefined)
                preparedStmtPool.delete(oldestKey);
        }
        preparedStmtPool.set(sql, stmt);
        return stmt;
    }
    Object.assign(db, { prepareCached });
    return {
        stateDir,
        getOwnerQq,
        getOwnerWechatId,
        getIdentityLinks,
        log,
        db,
        state,
        recentInjectionTracker,
        getRoleText,
        getGrowthMood,
        replayPolicy,
        getRoleName,
        getSelfAccount,
        getMoodState,
        resolveWechatUid,
        lookupFriendRemark,
        lookupGroupCard,
        dbPath,
        peerInjectionCooldown,
        prepareCached,
        preparedStmtPool,
        setQuerySlangFn,
    };
}
export function createMemoryIdentity({ stateDir, getOwnerQq, getOwnerWechatId, getIdentityLinks, log, db, state, }) {
    function resolveOwnerQq() {
        try {
            const raw = typeof getOwnerQq === 'function' ? getOwnerQq() : getOwnerQq;
            const clean = String(raw ?? '')
                .trim()
                .replace(/^qq:(?:private:)?/i, '')
                .replace(/\D/g, '');
            return /^\d{5,15}$/.test(clean) ? clean : '';
        }
        catch {
            return '';
        }
    }
    function resolveOwnerWechatId() {
        try {
            const raw = typeof getOwnerWechatId === 'function' ? getOwnerWechatId() : getOwnerWechatId;
            const clean = String(raw ?? '')
                .trim()
                .replace(/^wechat:(?:private:)?/i, '')
                .replace(/\D/g, '');
            return /^\d{5,24}$/.test(clean) ? clean : '';
        }
        catch {
            return '';
        }
    }
    const { resolveActiveIdentityLinks, createIdentitySnapshot, findIdentityLink, getIdentityCluster, isMergedOwner, isMergedUser, } = createIdentityLinkHelpers({
        resolveOwnerQq,
        resolveOwnerWechatId,
        getIdentityLinks,
        sanitizeDisplayName,
        getAffCfg: () => state.affCfg,
    });
    function getAffectionConfig() {
        return { ...state.affCfg };
    }
    function setAffectionConfig(nextCfg = {}) {
        state.affCfg = normalizeAffectionConfig(nextCfg, state.affCfg);
        return getAffectionConfig();
    }
    initSqliteMemorySchema(db, log, { graphIndexes: true });
    const { getSchemaVersion, createHotBackup } = createBackupAndRunStartupMigrations({
        db,
        stateDir,
        isClosed: () => state.closed,
        schemaVersion: MEMORY_SCHEMA_VERSION,
        buildCjkFtsTerms,
        sanitizeDisplayName,
        log,
    });
    const { syncUserAffectionRows, mergeOwnerAffectionNow, mergeAllUsersAffectionNow } = createAffectionSync({
        db,
        isClosed: () => state.closed,
        isWechatGroupId,
        isMergedUser,
        getIdentityCluster,
        buildClusterWhereSql: (members, uid, gid) => {
            const { sql, args } = buildClusterWhereSql(members, uid, gid);
            return { sql: sql, args };
        },
        isNumericUserUid,
        resolveOwnerQq,
        resolveOwnerWechatId,
        resolveActiveIdentityLinks,
        getAffectionConfig,
    });
    return {
        resolveOwnerQq,
        resolveOwnerWechatId,
        findIdentityLink,
        createIdentitySnapshot,
        getIdentityCluster,
        isMergedOwner,
        isMergedUser,
        getAffectionConfig,
        syncUserAffectionRows,
        getSchemaVersion,
        mergeOwnerAffectionNow,
        mergeAllUsersAffectionNow,
        setAffectionConfig,
        createHotBackup,
    };
}
