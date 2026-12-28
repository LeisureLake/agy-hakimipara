import { fallbackChannel } from '../runtime-error-telemetry.js';
import { getAffectionBeijingDate, roundAffectionScore, roundDimensionScore, resolveActiveEmotionImprint, resolveAffectionStage, resolveCompositeRelationshipProfile, } from '../affection-system.js';
import { normalizeProfileGroupId, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
import { createProfileWriter } from './affection-storage.js';
function cascadeDeletion({ db, isPrivateProfileGroupId }, gid, uid, compatScopes, nowMs) {
    const scopeHolders = compatScopes.map(() => '?').join(', ');
    // Use the same target predicate for every dependent row. Never remove
    // other members' work from a shared group scope, or silently ignore SQL errors.
    const privateScope = isPrivateProfileGroupId(gid);
    const factWhere = privateScope
        ? `scope IN (${scopeHolders})`
        : `owner_uid = ? AND scope IN (${scopeHolders})`;
    const factArgs = privateScope ? compatScopes : [uid, ...compatScopes];
    const targetFacts = `SELECT id FROM memory_facts WHERE ${factWhere}`;
    db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id IN (${targetFacts})`).run(...factArgs);
    db.prepareCached(`DELETE FROM memory_conflicts WHERE left_fact_id IN (${targetFacts}) OR right_fact_id IN (${targetFacts})`).run(...factArgs, ...factArgs);
    db.prepareCached(`DELETE FROM memory_facts WHERE ${factWhere}`).run(...factArgs);
    db.prepareCached(`DELETE FROM member_relations WHERE scope IN (${scopeHolders}) AND (owner_uid = ? OR target_uid = ?)`).run(...compatScopes, uid, uid);
    db.prepareCached(`DELETE FROM member_affection_logs WHERE group_id = ? AND user_id = ?`).run(gid, uid);
    db.prepareCached(`DELETE FROM cat_promises WHERE owner_uid = ? AND scope IN (${scopeHolders})`).run(uid, ...compatScopes);
    db.prepareCached(`DELETE FROM cat_special_days WHERE owner_uid = ? AND scope IN (${scopeHolders})`).run(uid, ...compatScopes);
    if (privateScope) {
        db.prepareCached(`DELETE FROM memory_wiki WHERE scope IN (${scopeHolders})`).run(...compatScopes);
        db.prepareCached(`DELETE FROM memory_dlq WHERE scope IN (${scopeHolders})`).run(...compatScopes);
        db.prepareCached(`DELETE FROM raw_events WHERE scope IN (${scopeHolders})`).run(...compatScopes);
        // 共享羁绊删除边界：仅当同平台已无其他任何档案时，才级联清理 role_persona_bonds / role_persona_diaries，避免误伤跨群共享羁绊
        const isWcPriv = gid === 'wechat:private';
        const remainRow = db
            .prepareCached(`
            SELECT COUNT(*) AS cnt FROM member_profiles
            WHERE user_id = ? AND (${isWcPriv ? "LOWER(group_id) LIKE 'wechat:%'" : "LOWER(group_id) NOT LIKE 'wechat:%'"})
          `)
            .get(uid);
        if ((Number(remainRow?.cnt) || 0) === 0) {
            const peerKey = isWcPriv ? `user:wechat:${uid}` : `user:qq:${uid}`;
            try {
                db.prepareCached(`DELETE FROM role_persona_bonds WHERE peer_key = ?`).run(peerKey);
            }
            catch (cause) {
                fallbackChannel.publish('memory.affection-and-profiles:fallback:deleteProfile.run', cause);
            }
            try {
                db.prepareCached(`DELETE FROM role_persona_diaries WHERE peer_key = ?`).run(peerKey);
            }
            catch (cause) {
                fallbackChannel.publish('memory.affection-and-profiles:fallback:deleteProfile.run', cause);
            }
        }
    }
    else {
        db.prepareCached(`DELETE FROM memory_dlq WHERE scope IN (${scopeHolders}) AND user_id = ?`).run(...compatScopes, uid);
        db.prepareCached(`DELETE FROM raw_events WHERE scope IN (${scopeHolders}) AND user_id = ? AND is_self = 0`).run(...compatScopes, uid);
        // Group-wide sleep jobs retain other participants' evidence. Strip
        // this member's messages from the stored replay payload instead.
        const groupJobs = db
            .prepareCached(`SELECT id, payload_json FROM memory_dlq WHERE scope IN (${scopeHolders}) AND task_type = 'sleep_scope_llm'`)
            .all(...compatScopes);
        for (const job of groupJobs) {
            const payload = JSON.parse(job.payload_json || '{}');
            if (!Array.isArray(payload.events))
                continue;
            const cleaned = payload.events.filter((e) => String(e?.userId ?? e?.user_id ?? '') !== uid);
            if (cleaned.length !== payload.events.length) {
                payload.events = cleaned;
                db.prepareCached(`UPDATE memory_dlq SET payload_json = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(payload), nowMs, job.id);
            }
        }
    }
    // Prevent old imported social-v2 snapshots from recreating erased rows.
    // The barrier does not block new, genuinely received messages.
    db.prepareCached(`INSERT INTO profile_deletion_barriers(group_id, user_id, deleted_at) VALUES (?, ?, ?)
          ON CONFLICT(group_id, user_id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`).run(gid, uid, nowMs);
}
function createProfileDeletion(ports) {
    const { db, isClosed, markProfileDeleted = () => 0, formatProfileScope, writeAudit } = ports;
    return function deleteProfile({ groupId = '', userId = '', cascade = false } = {}) {
        if (isClosed())
            return false;
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const digitUid = rawUid.replace(/\D/g, '');
        const uid = rawUid.startsWith('name:') ? rawUid : digitUid || rawUid;
        if (!gid || !uid)
            return false;
        markProfileDeleted(gid, uid);
        const nowMs = Date.now();
        const scopeKey = formatProfileScope(gid, uid);
        const compatScopes = [scopeKey];
        if (scopeKey.startsWith('group:') || scopeKey.startsWith('private:'))
            compatScopes.push(`qq:${scopeKey}`);
        else if (scopeKey.startsWith('qq:group:') || scopeKey.startsWith('qq:private:'))
            compatScopes.push(scopeKey.slice(3));
        let deleted = false;
        db.exec('BEGIN IMMEDIATE');
        try {
            const res = db
                .prepareCached(`DELETE FROM member_profiles WHERE group_id = ? AND user_id = ?`)
                .run(gid, uid);
            deleted = Number(res.changes) > 0;
            db.prepareCached(`DELETE FROM member_consolidation_watermarks WHERE group_id = ? AND user_id = ?`).run(gid, uid);
            db.prepareCached(`DELETE FROM memory_wiki WHERE wiki_key = ?`).run(`member:${gid}:${uid}`);
            if (cascade)
                cascadeDeletion(ports, gid, uid, compatScopes, nowMs);
            writeAudit('delete', 'profile', scopeKey, uid, `${cascade ? '级联清除' : '删除'}画像 ${uid}`, nowMs);
            db.exec('COMMIT');
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('memory.affection-and-profiles:fallback:deleteProfile.exec', cause);
            }
            throw err;
        }
        return deleted;
    };
}
function createEventList({ isClosed, db }) {
    return function listMemberEvents({ groupId = '', userId = '', limit = 30 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(100, Math.max(1, Number(limit) || 30));
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '') || rawUid;
        const clauses = [];
        const params = [];
        if (gid === 'wechat:private') {
            clauses.push("(group_id = 'wechat:private' OR LOWER(scope) LIKE 'wechat:private:%')");
        }
        else if (gid === 'private') {
            clauses.push("(group_id = 'private' OR LOWER(scope) LIKE 'private:%' OR LOWER(scope) LIKE 'qq:private:%')");
        }
        else if (gid) {
            clauses.push('group_id = ?');
            params.push(gid);
        }
        if (uid) {
            clauses.push('user_id = ?');
            params.push(uid);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = db
            .prepareCached(`
      SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
      FROM raw_events
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `)
            .all(...params, lim);
        return rows.map((r) => ({
            id: r.id,
            scope: r.scope,
            groupId: r.group_id,
            userId: r.user_id,
            nickname: sanitizeDisplayName(r.nickname, 40),
            text: r.text,
            isSelf: Boolean(r.is_self),
            createdAt: r.created_at,
        }));
    };
}
function createProfileList({ isClosed, db, createIdentitySnapshot, findIdentityLink, isWechatGroupId, safeParseJsonArray, isMergedOwner, isMergedUser, }) {
    return function listProfiles({ groupId = '', limit = 40 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(300, Math.max(1, Number(limit) || 40));
        const gid = normalizeProfileGroupId(groupId);
        const rows = gid
            ? db
                .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? ORDER BY affinity DESC, msg_count DESC, last_seen_at DESC LIMIT ?`)
                .all(gid, lim)
            : db
                .prepareCached(`SELECT * FROM member_profiles ORDER BY affinity DESC, msg_count DESC, last_seen_at DESC LIMIT ?`)
                .all(lim);
        const lookup = rows.length > 1 && createIdentitySnapshot ? createIdentitySnapshot() : findIdentityLink;
        return rows.map((r) => {
            const wcFlag = isWechatGroupId(r.group_id) ? 1 : 0;
            const dmScope = wcFlag ? `wechat:private:${r.user_id}` : `private:${r.user_id}`;
            const dmScopeAlt = wcFlag ? dmScope : `qq:private:${r.user_id}`;
            const dmFactsRow = db
                .prepareCached(`
        SELECT COUNT(*) AS c FROM memory_facts
        WHERE archived = 0 AND visibility = 'dm' AND (owner_uid = ? OR scope = ? OR scope = ?)
          AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%'))
      `)
                .get(r.user_id, dmScope, dmScopeAlt, wcFlag, wcFlag);
            const factCntRow = db
                .prepareCached(`
        SELECT COUNT(*) AS c FROM memory_facts
        WHERE archived = 0 AND (owner_uid = ? OR scope = ? OR scope = ?)
          AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%'))
      `)
                .get(r.user_id, dmScope, dmScopeAlt, wcFlag, wcFlag);
            return {
                groupId: r.group_id,
                userId: r.user_id,
                nickname: sanitizeDisplayName(r.nickname, 40),
                summary: r.summary,
                summarySource: r.summary_source || '',
                tags: safeParseJsonArray(r.tags_json, 8),
                aliases: safeParseJsonArray(r.aliases_json, 8),
                relation: r.relation || '',
                relationSource: r.relation_source || '',
                dmNickname: sanitizeDisplayName(r.dm_nickname, 40),
                dmRelation: r.dm_relation || '',
                dmRelationSource: r.dm_relation_source || '',
                dmSummary: r.dm_summary || '',
                dmSummarySource: r.dm_summary_source || '',
                jokes: safeParseJsonArray(r.jokes_json, 12),
                archivedJokes: safeParseJsonArray(r.archived_jokes_json, 30),
                hasDm: Boolean(r.dm_summary || r.dm_nickname || r.dm_relation || (Number(dmFactsRow?.c) || 0) > 0),
                factCount: Number(factCntRow?.c) || 0,
                msgCount: r.msg_count,
                interactionCount: r.interaction_count,
                affinity: roundAffectionScore(r.affinity),
                trust: roundDimensionScore(r.trust),
                intimacy: roundDimensionScore(r.intimacy),
                affinityLocked: Boolean(r.affinity_locked),
                affinityNote: r.affinity_note || '',
                affinityUpdatedAt: Number(r.affinity_updated_at) || 0,
                affinityStage: resolveAffectionStage(r.affinity),
                compositeProfile: resolveCompositeRelationshipProfile({
                    affinity: r.affinity,
                    trust: r.trust,
                    intimacy: r.intimacy,
                }),
                streakDays: Number(r.streak_days) || 0,
                activeImprint: resolveActiveEmotionImprint(r.emotion_imprint_json),
                milestones: safeParseJsonArray(r.milestones_json, 12),
                isOwnerMerged: isMergedOwner(r.user_id, Boolean(wcFlag)),
                isAffectionMerged: isMergedUser(r.user_id, Boolean(wcFlag), lookup),
                linkedIdentity: (() => {
                    const lnk = lookup(r.user_id, Boolean(wcFlag));
                    return lnk
                        ? { qq: lnk.qq, wechat: lnk.wechat, label: lnk.label || '', isOwner: Boolean(lnk.isOwner) }
                        : null;
                })(),
                lastSeenAt: r.last_seen_at,
                updatedAt: r.updated_at,
                consolidatedAt: Number(r.consolidated_at) || 0,
            };
        });
    };
    /**
     * 独立查询尚未整理或上次整理后有新互动的成员画像（按双向互动次数与最近活跃排序）。
     */
}
function createUnconsolidatedList({ isClosed, db }) {
    return function listUnconsolidatedProfiles({ groupId = '', limit = 20, minMsgs = 1 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(200, Math.max(1, Number(limit) || 20));
        const minM = Math.max(1, Number(minMsgs) || 1);
        const gid = normalizeProfileGroupId(groupId);
        const rows = gid
            ? db
                .prepareCached(`
          SELECT * FROM member_profiles
          WHERE group_id = ? AND msg_count >= ? AND last_seen_at > COALESCE(consolidated_at, 0)
          ORDER BY interaction_count DESC, last_seen_at DESC
          LIMIT ?
        `)
                .all(gid, minM, lim)
            : db
                .prepareCached(`
          SELECT * FROM member_profiles
          WHERE msg_count >= ? AND last_seen_at > COALESCE(consolidated_at, 0)
          ORDER BY interaction_count DESC, last_seen_at DESC
          LIMIT ?
        `)
                .all(minM, lim);
        return rows.map((r) => ({
            groupId: r.group_id,
            userId: r.user_id,
            nickname: sanitizeDisplayName(r.nickname, 40),
            msgCount: Number(r.msg_count) || 0,
            interactionCount: Number(r.interaction_count) || 0,
            affinity: Number(r.affinity) || 0,
            lastSeenAt: Number(r.last_seen_at) || 0,
            consolidatedAt: Number(r.consolidated_at) || 0,
        }));
    };
}
function createMemberResolver({ db, isPrivateProfileGroupId, safeParseJsonArray }) {
    return function resolveTargetMember({ groupId = '', userId = '', nickname = '' } = {}) {
        let gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const cleanNick = sanitizeDisplayName(nickname, 40);
        let uid = rawUid.startsWith('name:') ? rawUid : /^\d+$/.test(rawUid) ? rawUid : '';
        if (!gid && uid) {
            const foundProf = db
                .prepareCached(`
        SELECT group_id FROM member_profiles WHERE user_id = ? ORDER BY updated_at DESC, rowid ASC LIMIT 1
      `)
                .get(uid);
            gid = foundProf?.group_id || 'private';
        }
        if (!gid)
            return null;
        if (!uid && cleanNick) {
            // 1. 先按群内画像昵称（仅私聊允许匹配 dm_nickname）及 JS 精确解析 aliases_json 匹配，禁用未转义 SQL LIKE 通配符
            const profCandidates = db
                .prepareCached(`
        SELECT user_id, nickname, dm_nickname, aliases_json FROM member_profiles
        WHERE group_id = ?
        ORDER BY updated_at DESC
      `)
                .all(gid);
            const exactMatches = profCandidates.filter((row) => {
                if (row.nickname === cleanNick)
                    return true;
                if (isPrivateProfileGroupId(gid) && row.dm_nickname === cleanNick)
                    return true;
                const aliasesArr = safeParseJsonArray(row.aliases_json, 12);
                return aliasesArr.includes(cleanNick);
            });
            const distinctUids = [...new Set(exactMatches.map((r) => r.user_id).filter(Boolean))];
            if (distinctUids.length === 1) {
                uid = distinctUids[0];
            }
            else if (distinctUids.length === 0) {
                // 2. 再从 L0 最近发言记录反查真实数字 QQ 号，兼容隐藏 QQ 号隐私模式下的昵称定位
                const byEvent = db
                    .prepareCached(`
          SELECT user_id FROM raw_events
          WHERE group_id = ? AND nickname = ? AND is_self = 0 AND user_id <> ''
          ORDER BY id DESC LIMIT 1
        `)
                    .get(gid, cleanNick);
                uid = byEvent?.user_id || `name:${cleanNick}`;
            }
            else {
                // 同群存在多个同名/同别名不同 QQ 号成员：精确优先匹配 nickname 本名唯一者，否则拒绝盲改他人
                const nickOnly = [
                    ...new Set(exactMatches.filter((r) => r.nickname === cleanNick).map((r) => r.user_id)),
                ];
                if (nickOnly.length === 1)
                    uid = nickOnly[0];
                else
                    return null;
            }
        }
        if (!uid)
            return null;
        const cur = db
            .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
            .get(gid, uid);
        return {
            gid,
            uid,
            nickname: cleanNick || sanitizeDisplayName(cur?.nickname || '', 40) || uid,
            cur,
        };
    };
}
export function createProfileRecords(ports) {
    return {
        upsertProfile: createProfileWriter(ports),
        deleteProfile: createProfileDeletion(ports),
        listMemberEvents: createEventList(ports),
        listProfiles: createProfileList(ports),
        listUnconsolidatedProfiles: createUnconsolidatedList(ports),
        resolveTargetMember: createMemberResolver(ports),
    };
}
export function createAffectionLog({ db, isClosed, isWechatGroupId, isMergedUser, getIdentityCluster, buildClusterWhereSql, }) {
    function insertAffectionLog({ scope = '', groupId = '', userId = '', nickname = '', source = 'llm', rawDelta = 0, appliedDelta = 0, beforeScore = 0, afterScore = 0, stageKey = '', stageLabel = '', damped = false, damperNote = '', reason = '', nowMs = Date.now(), } = {}) {
        if (isClosed())
            return;
        try {
            const dateStr = getAffectionBeijingDate(nowMs);
            db.prepareCached(`
        INSERT INTO member_affection_logs(
          scope, group_id, user_id, nickname, source,
          raw_delta, applied_delta, before_score, after_score,
          stage_key, stage_label, damped, damper_note, reason, date_str, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(String(scope || '').slice(0, 64), String(groupId || '').slice(0, 32), String(userId || '').slice(0, 48), sanitizeDisplayName(nickname, 40), String(source || 'llm').slice(0, 24), Number(rawDelta) || 0, Number(appliedDelta) || 0, Number(beforeScore) || 0, Number(afterScore) || 0, String(stageKey || '').slice(0, 24), String(stageLabel || '').slice(0, 24), damped ? 1 : 0, String(damperNote || '').slice(0, 120), String(reason || '')
                .trim()
                .slice(0, 140), dateStr, Number(nowMs) || Date.now());
            const cnt = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM member_affection_logs`).get()?.c) ||
                0;
            if (cnt > 1000) {
                const cut = db
                    .prepareCached(`SELECT id FROM member_affection_logs ORDER BY id DESC LIMIT 1 OFFSET 999`)
                    .get();
                if (cut?.id)
                    db.prepareCached(`DELETE FROM member_affection_logs WHERE id < ?`).run(cut.id);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.affection-and-profiles:fallback:insertAffectionLog.getAffectionBeijingDate', cause);
        }
    }
    function listAffectionLogs({ groupId = '', userId = '', limit = 40 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(200, Math.max(1, Number(limit) || 40));
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '');
        const clauses = [];
        const params = [];
        const isWcGid = gid ? isWechatGroupId(gid) : false;
        const mergedLogs = Boolean(gid && uid && isMergedUser(uid, isWcGid));
        if (gid && !mergedLogs) {
            clauses.push('group_id = ?');
            params.push(gid);
        }
        if (mergedLogs) {
            const cw = buildClusterWhereSql(getIdentityCluster(uid, isWcGid).members, 'user_id', 'group_id');
            clauses.push(cw.sql);
            params.push(...cw.args);
        }
        else if (uid) {
            clauses.push('user_id = ?');
            params.push(uid);
        }
        const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
        return db
            .prepareCached(`
      SELECT * FROM member_affection_logs ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ?
    `)
            .all(...params, lim)
            .map((r) => ({
            id: r.id,
            scope: r.scope,
            groupId: r.group_id,
            userId: r.user_id,
            nickname: sanitizeDisplayName(r.nickname, 40),
            source: r.source,
            rawDelta: Number(r.raw_delta) || 0,
            appliedDelta: Number(r.applied_delta) || 0,
            beforeScore: roundAffectionScore(r.before_score),
            afterScore: roundAffectionScore(r.after_score),
            stageKey: r.stage_key,
            stageLabel: r.stage_label,
            damped: Boolean(r.damped),
            damperNote: r.damper_note || '',
            reason: r.reason || '',
            dateStr: r.date_str || '',
            createdAt: Number(r.created_at) || 0,
        }));
    }
    return { insertAffectionLog, listAffectionLogs };
}
