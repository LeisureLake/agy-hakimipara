import { resolveActiveEmotionImprint, resolveAffectionStage, resolveCompositeRelationshipProfile, roundAffectionScore, roundDimensionScore, } from '../affection-system.js';
import { computeMemberBehaviorStats, extractNicknameRoots, normalizeProfileGroupId, sanitizeDisplayName, } from '../memory/text-and-member-heuristics.js';
function createMemberQueries(ports) {
    const { isClosed, prepareRecallStmt } = ports;
    const collectMemberContextBundle = createBundleReader(ports);
    const getMemberDetail = createDetailReader(ports, collectMemberContextBundle);
    function getMemberAffinity(groupId, userId) {
        if (isClosed())
            return 20;
        const row = prepareRecallStmt('SELECT affinity FROM member_profiles WHERE group_id=? AND user_id=?').get(normalizeProfileGroupId(groupId), String(userId));
        return row ? roundAffectionScore(row.affinity) : 20;
    }
    return { getMemberAffinity, getMemberDetail, collectMemberContextBundle };
}
export { createMemberQueries };
function createDetailReader(ports, collectMemberContextBundle) {
    const { isClosed } = ports;
    function getMemberDetail({ groupId = '', userId = '' } = {}) {
        if (isClosed())
            return { ok: false };
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '') || rawUid;
        if (!gid || !uid)
            return { ok: false };
        const identity = readIdentity(ports, gid, uid);
        return completeMemberDetail(ports, collectMemberContextBundle, identity, readFacts(ports, identity));
    }
    return getMemberDetail;
}
function readIdentity(ports, gid, uid) {
    const { isWechatGroupId, isPrivateProfileGroupId, formatProfileScope, getIdentityCluster, db, safeParseJsonArray, isMergedOwner, isMergedUser, } = ports;
    const isWc = isWechatGroupId(gid);
    const isPriv = isPrivateProfileGroupId(gid);
    const privGid = isWc ? 'wechat:private' : 'private';
    const scopeKey = formatProfileScope(gid, uid);
    const { members: clusterMembers, link: idLink } = getIdentityCluster(uid, isWc);
    const linkedIdentity = idLink
        ? {
            id: idLink.id,
            label: idLink.label || '',
            isOwner: Boolean(idLink.isOwner),
            qq: idLink.qq,
            wechat: idLink.wechat,
            peerUid: isWc ? idLink.qq : idLink.wechat,
            peerPlatform: isWc ? 'qq' : 'wechat',
        }
        : null;
    const profRow = db
        .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
        .get(gid, uid);
    const privRow = !isPriv
        ? db
            .prepareCached(`SELECT dm_nickname, dm_relation, dm_summary FROM member_profiles WHERE group_id = ? AND user_id = ?`)
            .get(privGid, uid)
        : null;
    const profile = profRow
        ? {
            groupId: profRow.group_id,
            userId: profRow.user_id,
            nickname: sanitizeDisplayName(profRow.nickname, 40),
            summary: profRow.summary,
            tags: safeParseJsonArray(profRow.tags_json, 8),
            aliases: safeParseJsonArray(profRow.aliases_json, 8),
            relation: profRow.relation || '',
            dmNickname: sanitizeDisplayName(privRow?.dm_nickname || profRow.dm_nickname, 40),
            dmRelation: privRow?.dm_relation || profRow.dm_relation || '',
            dmSummary: privRow?.dm_summary || profRow.dm_summary || '',
            jokes: safeParseJsonArray(profRow.jokes_json, 12),
            archivedJokes: safeParseJsonArray(profRow.archived_jokes_json, 30),
            msgCount: profRow.msg_count,
            interactionCount: profRow.interaction_count,
            affinity: roundAffectionScore(profRow.affinity),
            trust: roundDimensionScore(profRow.trust),
            intimacy: roundDimensionScore(profRow.intimacy),
            affinityLocked: Boolean(profRow.affinity_locked),
            affinityNote: profRow.affinity_note || '',
            affinityUpdatedAt: Number(profRow.affinity_updated_at) || 0,
            affinityStage: resolveAffectionStage(profRow.affinity),
            compositeProfile: resolveCompositeRelationshipProfile({
                affinity: profRow.affinity,
                trust: profRow.trust,
                intimacy: profRow.intimacy,
            }),
            streakDays: Number(profRow.streak_days) || 0,
            activeImprint: resolveActiveEmotionImprint(profRow.emotion_imprint_json),
            milestones: safeParseJsonArray(profRow.milestones_json, 12),
            isOwnerMerged: isMergedOwner(profRow.user_id, isWc),
            isAffectionMerged: isMergedUser(profRow.user_id, isWc),
            linkedIdentity,
            lastSeenAt: profRow.last_seen_at,
            updatedAt: profRow.updated_at,
            consolidatedAt: Number(profRow.consolidated_at) || 0,
        }
        : null;
    return { isWc, uid, linkedIdentity, clusterMembers, scopeKey, isPriv, gid, profile };
}
function readFacts(ports, identity) {
    const { buildClusterWhereSql, db } = ports;
    const { isWc, uid, linkedIdentity, clusterMembers, scopeKey, isPriv } = identity;
    const dmScope = isWc ? `wechat:private:${uid}` : `private:${uid}`;
    const dmScopes = [
        ...new Set([
            ...(isWc ? [dmScope] : [dmScope, `qq:private:${uid}`]),
            ...(linkedIdentity
                ? isWc
                    ? [`private:${linkedIdentity.peerUid}`, `qq:private:${linkedIdentity.peerUid}`]
                    : [`wechat:private:${linkedIdentity.peerUid}`]
                : []),
            ...(linkedIdentity?.isOwner ? ['desktop:pet'] : []),
        ]),
    ];
    const dmPlaceholders = dmScopes.map(() => '?').join(', ');
    const factOwnerWhere = buildClusterWhereSql(clusterMembers, 'owner_uid', 'scope');
    const publicFacts = db
        .prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 0 AND COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND LOWER(scope) <> 'desktop:pet'
        AND ${factOwnerWhere.sql}
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
      ORDER BY CASE WHEN scope = ? THEN 0 ELSE 1 END, importance DESC, updated_at DESC
      LIMIT 80
    `)
        .all(...factOwnerWhere.args, scopeKey, uid, scopeKey);
    const dmFacts = db
        .prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 0
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
        AND (
          scope IN (${dmPlaceholders})
          OR (visibility = 'dm' AND ${factOwnerWhere.sql})
        )
      ORDER BY importance DESC, updated_at DESC
      LIMIT 80
    `)
        .all(scopeKey, uid, ...dmScopes, ...factOwnerWhere.args);
    const archivedFacts = db
        .prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 1
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
        AND (${factOwnerWhere.sql} OR (scope IN (${dmPlaceholders}) AND COALESCE(owner_uid, '') = ''))
      ORDER BY updated_at DESC LIMIT 60
    `)
        .all(scopeKey, uid, ...factOwnerWhere.args, ...dmScopes);
    const relOwnerWhere = buildClusterWhereSql(clusterMembers, 'owner_uid', 'scope');
    const relations = isPriv
        ? db
            .prepareCached(`
          SELECT * FROM member_relations
          WHERE ${relOwnerWhere.sql}
          ORDER BY updated_at DESC, id DESC LIMIT 40
        `)
            .all(...relOwnerWhere.args)
        : db
            .prepareCached(`
          SELECT * FROM member_relations
          WHERE owner_uid = ? AND (scope = ? OR scope = 'global' OR scope = '')
          ORDER BY updated_at DESC, id DESC LIMIT 40
        `)
            .all(uid, scopeKey);
    return { dmPlaceholders, dmScopes, publicFacts, dmFacts, archivedFacts, relations };
}
function completeMemberDetail(ports, collectMemberContextBundle, identity, facts) {
    const { flushTraces, db, listMemberEvents, listAffectionLogs } = ports;
    const { gid, uid, linkedIdentity, profile } = identity;
    const { dmPlaceholders, dmScopes, publicFacts, dmFacts, archivedFacts, relations } = facts;
    flushTraces();
    const recalls = db
        .prepareCached(`
      SELECT * FROM memory_recalls WHERE speaker_id = ? OR scope IN (${dmPlaceholders})
      ORDER BY created_at DESC, id DESC LIMIT 30
    `)
        .all(uid, ...dmScopes);
    const audits = db
        .prepareCached(`
      SELECT * FROM memory_audits
      WHERE target_id = ?
         OR target_id = ?
         OR scope IN (${dmPlaceholders})
         OR (target_type = 'fact' AND target_id IN (
               SELECT CAST(id AS TEXT) FROM memory_facts WHERE owner_uid = ? OR scope IN (${dmPlaceholders})
             ))
         OR (target_type = 'relation' AND target_id IN (
               SELECT CAST(id AS TEXT) FROM member_relations WHERE owner_uid = ?
             ))
      ORDER BY created_at DESC, id DESC LIMIT 40
    `)
        .all(uid, `${gid}:${uid}`, ...dmScopes, uid, ...dmScopes, uid);
    const events = listMemberEvents({ groupId: gid, userId: uid, limit: 30 });
    const ctxBundle = collectMemberContextBundle({
        groupId: gid,
        userId: uid,
        nickname: profile?.nickname || '',
        ownLimit: 80,
        contextLimit: 80,
    });
    const behaviorStats = computeMemberBehaviorStats({
        ownEvents: ctxBundle.ownEvents,
        contextEvents: ctxBundle.mentionEvents,
        uid,
    });
    const affectionLogs = listAffectionLogs({ groupId: gid, userId: uid, limit: 30 });
    return {
        ok: true,
        linkedIdentity,
        profile,
        publicFacts,
        dmFacts,
        archivedFacts,
        relations,
        recalls,
        audits,
        affectionLogs,
        events,
        behaviorStats,
    };
}
function collectNearby(db, gid, ownEvents, mapRow) {
    const byId = new Map();
    for (const ev of ownEvents) {
        if (ev.id)
            byId.set(ev.id, ev);
    }
    // 1. 优先拉取与机器人 (is_self=1) 真实双向同场互动的前后窗口，防止大群无关水话挤掉真实交互；再补齐最近发言紧邻上下文
    const stmtAround = db.prepareCached(`
      SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
      FROM raw_events
      WHERE group_id = ? AND id BETWEEN ? AND ?
      ORDER BY id ASC
    `);
    const selfInteractionIds = new Set();
    const directCandidates = [];
    const ambientCandidates = [];
    for (const ev of ownEvents.slice(0, 60)) {
        if (!ev.id)
            continue;
        const nearby = stmtAround.all(gid, Math.max(1, ev.id - 3), ev.id + 3).map(mapRow);
        const hasSelfNearby = nearby.some((n) => n.isSelf && Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 15 * 60 * 1000);
        if (hasSelfNearby) {
            directCandidates.push({ ev, nearby });
            for (const n of nearby) {
                if (Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 15 * 60 * 1000) {
                    selfInteractionIds.add(n.id);
                }
            }
        }
        else if (ambientCandidates.length < 24) {
            ambientCandidates.push({ ev, nearby });
        }
    }
    for (const { ev, nearby } of directCandidates.slice(0, 20)) {
        for (const n of nearby) {
            if (Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 20 * 60 * 1000) {
                byId.set(n.id, n);
            }
        }
    }
    const ambientBudget = Math.max(8, 24 - directCandidates.length);
    for (const { ev, nearby } of ambientCandidates.slice(0, ambientBudget)) {
        for (const n of nearby) {
            if (Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 20 * 60 * 1000) {
                byId.set(n.id, n);
            }
        }
    }
    return byId;
}
function createBundleReader(ports) {
    const { isClosed, listMemberEvents, isPrivateProfileGroupId, isWechatGroupId, expandQqCompatibleScopes, db, } = ports;
    function collectMemberContextBundle({ groupId = '', userId = '', nickname = '', ownLimit = 60, contextLimit = 85, } = {}) {
        if (isClosed())
            return { ownEvents: [], mentionEvents: [], dialogueEvents: [], peerDirectory: [] };
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '') || rawUid;
        if (!gid || !uid)
            return { ownEvents: [], mentionEvents: [], dialogueEvents: [], peerDirectory: [] };
        const ownEvents = listMemberEvents({ groupId: gid, userId: uid, limit: ownLimit }).filter((m) => !m.isSelf);
        const mapRow = (r) => ({
            id: Number(r.id) || 0,
            scope: String(r.scope || ''),
            groupId: String(r.group_id || ''),
            userId: String(r.user_id || ''),
            nickname: sanitizeDisplayName(r.nickname, 40),
            text: String(r.text || ''),
            isSelf: Boolean(r.is_self),
            createdAt: Number(r.created_at) || 0,
        });
        if (isPrivateProfileGroupId(gid)) {
            const dmScope = isWechatGroupId(gid) ? `wechat:private:${uid}` : `private:${uid}`;
            const dmScopes = expandQqCompatibleScopes(dmScope);
            const dmHolders = dmScopes.map(() => '?').join(', ');
            const dmRows = db
                .prepareCached(`
        SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE scope IN (${dmHolders}) OR (group_id = ? AND user_id = ?)
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
                .all(...dmScopes, gid, uid, contextLimit)
                .map(mapRow)
                .reverse();
            return {
                ownEvents,
                mentionEvents: dmRows.filter((e) => e.userId !== uid),
                dialogueEvents: dmRows,
                peerDirectory: [],
            };
        }
        const byId = collectNearby(db, gid, ownEvents, mapRow);
        // 2. 拉取群里 @TA、提及 TA 昵称词根或呼唤明确称呼外号的消息（严禁裸单字 LIKE '%字%' 误捞无关群友对话挤掉本人发言）
        const cleanNick = sanitizeDisplayName(nickname, 40);
        const { phrases, chars } = extractNicknameRoots(cleanNick);
        const likePatterns = new Set();
        const escLike = (s) => String(s || '').replace(/[\\%_]/g, '\\$&');
        if (uid && /^\d+$/.test(uid))
            likePatterns.add(`%${uid}%`);
        if (cleanNick && cleanNick.length >= 2)
            likePatterns.add(`%${escLike(cleanNick.slice(0, 10))}%`);
        for (const p of phrases) {
            if (p.length >= 2)
                likePatterns.add(`%${escLike(p)}%`);
        }
        const GENERIC_PREFIX_SUFFIX_CHARS = new Set([...'的了是一人大小老阿哥姐子儿我你他她它']);
        for (const ch of chars) {
            if (GENERIC_PREFIX_SUFFIX_CHARS.has(ch))
                continue;
            for (const suf of ['哥', '姐', '神', '总', '佬', '皇', '帝', '宝', '酱']) {
                likePatterns.add(`%${escLike(ch + suf)}%`);
            }
            for (const pre of ['老', '阿', '小', '大']) {
                likePatterns.add(`%${escLike(pre + ch)}%`);
            }
            if (likePatterns.size >= 14)
                break;
        }
        const coreIds = new Set(byId.keys());
        const mentionMap = new Map();
        const patArr = [...likePatterns].slice(0, 14);
        if (patArr.length > 0) {
            const orSql = patArr.map(() => "text LIKE ? ESCAPE '\\'").join(' OR ');
            const mentionRows = db
                .prepareCached(`
        SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE group_id = ? AND user_id <> ? AND (${orSql})
        ORDER BY id DESC
        LIMIT 30
      `)
                .all(gid, uid, ...patArr)
                .map(mapRow);
            for (const m of mentionRows) {
                mentionMap.set(m.id, m);
            }
        }
        // 保底锁定目标成员本人的发言及紧邻上下文窗口，剩余配额再填入提及消息，严防他人消息把本人发言挤出窗口
        const coreEvents = [...coreIds]
            .map((id) => byId.get(id))
            .filter((e) => e !== undefined)
            .sort((a, b) => a.id - b.id || a.createdAt - b.createdAt)
            .slice(-contextLimit);
        const mergedMap = new Map(coreEvents.map((e) => [e.id, e]));
        if (mergedMap.size < contextLimit) {
            for (const m of mentionMap.values()) {
                if (mergedMap.size >= contextLimit)
                    break;
                if (!mergedMap.has(m.id))
                    mergedMap.set(m.id, m);
            }
        }
        const dialogueEvents = [...mergedMap.values()]
            .sort((a, b) => a.id - b.id || a.createdAt - b.createdAt)
            .slice(-contextLimit);
        const peerMap = new Map();
        for (const ev of dialogueEvents) {
            if (ev.isSelf || !ev.userId || ev.userId === uid || !/^\d{5,20}$/.test(ev.userId))
                continue;
            if (!peerMap.has(ev.userId) && ev.nickname) {
                peerMap.set(ev.userId, ev.nickname);
            }
        }
        const peerDirectory = [...peerMap.entries()].slice(0, 16).map(([peerUid, peerNick]) => ({
            userId: peerUid,
            nickname: peerNick,
        }));
        return {
            ownEvents,
            mentionEvents: [...mentionMap.values()],
            dialogueEvents,
            peerDirectory,
        };
    }
    return collectMemberContextBundle;
}
