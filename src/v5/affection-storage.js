import { noteProfileTextEdit } from '../memory/erasure-guards.js';
import { roundAffectionScore } from '../affection-system.js';
import { normalizeProfileGroupId, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
const AUTO_RULE_SUM_RE = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
const resolveEditedSource = (provided, nextVal, prevVal, prevSrc, autoRe = null) => {
    if (!provided)
        return String(prevSrc || '');
    if (!nextVal)
        return '';
    if (nextVal === String(prevVal || '').trim())
        return String(prevSrc || '');
    if (autoRe && autoRe.test(nextVal))
        return 'rule';
    return 'manual';
};
function prepareProfile({ db, isClosed, isWechatGroupId }, { groupId = '', userId = '', nickname = undefined, nicknameLocked = undefined, summary = undefined, tags = null, aliases = null, relation = undefined, dmNickname = undefined, dmRelation = undefined, dmSummary = undefined, jokes = null, archivedJokes = null, affinity = undefined, affinityLocked = undefined, affinityNote = undefined, nowMs = Date.now(), } = {}) {
    if (isClosed())
        return null;
    const gid = normalizeProfileGroupId(groupId);
    const cleanName = sanitizeDisplayName(nickname, 40);
    const rawUid = String(userId || '').trim();
    let uid = rawUid.startsWith('name:') ? rawUid : /^\d+$/.test(rawUid) ? rawUid : '';
    if (!gid)
        return null;
    if (!uid && cleanName) {
        const byName = db
            .prepareCached(`SELECT user_id FROM member_profiles WHERE group_id = ? AND nickname = ? LIMIT 1`)
            .get(gid, cleanName);
        uid = byName?.user_id || `name:${cleanName}`;
    }
    if (!uid && rawUid) {
        const fallbackNick = sanitizeDisplayName(rawUid, 40);
        if (fallbackNick) {
            const byRaw = db
                .prepareCached(`SELECT user_id FROM member_profiles WHERE group_id = ? AND nickname = ? LIMIT 1`)
                .get(gid, fallbackNick);
            uid = byRaw?.user_id || `name:${fallbackNick}`;
        }
    }
    if (!uid)
        return null;
    const cleanSum = String(summary ?? '')
        .trim()
        .slice(0, 240);
    const tagsJson = JSON.stringify(Array.isArray(tags)
        ? tags
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 8)
        : []);
    const aliasesJson = JSON.stringify(Array.isArray(aliases)
        ? aliases
            .map((t) => sanitizeDisplayName(t, 30))
            .filter(Boolean)
            .slice(0, 8)
        : []);
    const jokesJson = JSON.stringify(Array.isArray(jokes)
        ? jokes
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 12)
        : []);
    const archivedJokesJson = JSON.stringify(Array.isArray(archivedJokes)
        ? archivedJokes
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 30)
        : []);
    const cleanRel = relation !== undefined
        ? String(relation || '')
            .trim()
            .slice(0, 60)
        : null;
    const cleanDmNick = dmNickname !== undefined ? sanitizeDisplayName(dmNickname, 40) : null;
    const cleanDmRel = dmRelation !== undefined
        ? String(dmRelation || '')
            .trim()
            .slice(0, 60)
        : null;
    const cleanDmSum = dmSummary !== undefined
        ? String(dmSummary || '')
            .trim()
            .slice(0, 240)
        : null;
    const cur = db
        .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
        .get(gid, uid);
    const privGid = isWechatGroupId(gid) ? 'wechat:private' : 'private';
    const privCur = gid !== privGid && (cleanDmNick !== null || cleanDmRel !== null || cleanDmSum !== null)
        ? db.prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`).get(privGid, uid)
        : null;
    return {
        gid,
        uid,
        cur,
        privGid,
        privCur,
        cleanName,
        cleanDmNick,
        cleanDmRel,
        cleanDmSum,
        cleanSum,
        cleanRel,
        tagsJson,
        aliasesJson,
        jokesJson,
        archivedJokesJson,
        nickname,
        nicknameLocked,
        summary,
        tags,
        aliases,
        jokes,
        archivedJokes,
        affinity,
        affinityLocked,
        affinityNote,
        nowMs,
    };
}
function insertProfile(db, edit) {
    const { affinity, affinityLocked, affinityNote, summary, cleanSum, cleanRel, cleanDmSum, privCur, cleanDmRel, nicknameLocked, cleanName, gid, uid, tagsJson, aliasesJson, cleanDmNick, jokesJson, archivedJokesJson, nowMs, } = edit;
    const initAff = affinity !== undefined ? roundAffectionScore(affinity) : 0;
    const initLock = affinityLocked ? 1 : 0;
    const initNote = affinityNote !== undefined
        ? String(affinityNote || '')
            .trim()
            .slice(0, 120)
        : '';
    const initSumSrc = resolveEditedSource(summary !== undefined, cleanSum, '', '', AUTO_RULE_SUM_RE);
    const initRelSrc = resolveEditedSource(cleanRel !== null, cleanRel || '', '', '');
    const initDmSumSrc = cleanDmSum !== null
        ? resolveEditedSource(true, cleanDmSum, privCur?.dm_summary || '', privCur?.dm_summary_source || '', AUTO_RULE_SUM_RE)
        : '';
    const initDmRelSrc = cleanDmRel !== null
        ? resolveEditedSource(true, cleanDmRel, privCur?.dm_relation || '', privCur?.dm_relation_source || '')
        : '';
    const initNickLock = typeof nicknameLocked === 'boolean' ? (nicknameLocked ? 1 : 0) : cleanName ? 1 : 0;
    db.prepareCached(`
        INSERT INTO member_profiles(
          group_id, user_id, nickname, nickname_locked, summary, summary_source, tags_json,
          aliases_json, relation, relation_source, dm_nickname, dm_relation, dm_relation_source, dm_summary, dm_summary_source, jokes_json, archived_jokes_json,
          msg_count, interaction_count, affinity, affinity_locked, affinity_note, affinity_updated_at,
          last_seen_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
      `).run(gid, uid, cleanName, initNickLock, cleanSum, initSumSrc, tagsJson, aliasesJson, cleanRel || '', initRelSrc, cleanDmNick || '', cleanDmRel || '', initDmRelSrc, cleanDmSum || '', initDmSumSrc, jokesJson, archivedJokesJson, initAff, initLock, initNote, affinity !== undefined ? nowMs : 0, nowMs, nowMs);
}
function updateProfile(db, edit, cur) {
    const { nickname, cleanName, nicknameLocked, summary, cleanSum, tags, tagsJson, aliases, aliasesJson, jokes, jokesJson, archivedJokes, archivedJokesJson, cleanRel, cleanDmNick, cleanDmRel, privCur, cleanDmSum, affinity, affinityLocked, affinityNote, nowMs, gid, uid, } = edit;
    const hasNickField = nickname !== undefined;
    const nextNick = hasNickField ? cleanName : cur.nickname || '';
    const nextNickLock = typeof nicknameLocked === 'boolean'
        ? nicknameLocked
            ? 1
            : 0
        : hasNickField
            ? cleanName
                ? cleanName !== (cur.nickname || '')
                    ? 1
                    : Number(cur.nickname_locked || 0)
                : 0
            : Number(cur.nickname_locked || 0);
    const nextSum = summary !== undefined ? cleanSum : cur.summary;
    const nextSumSrc = resolveEditedSource(summary !== undefined, nextSum, cur.summary, cur.summary_source, AUTO_RULE_SUM_RE);
    const nextTags = tags !== null ? tagsJson : cur.tags_json;
    const nextAliases = aliases !== null ? aliasesJson : cur.aliases_json || '[]';
    const nextJokes = jokes !== null ? jokesJson : cur.jokes_json || '[]';
    const nextArchivedJokes = archivedJokes !== null ? archivedJokesJson : cur.archived_jokes_json || '[]';
    const nextRel = cleanRel !== null ? cleanRel : cur.relation || '';
    const nextRelSrc = resolveEditedSource(cleanRel !== null, nextRel, cur.relation, cur.relation_source);
    const nextDmNick = cleanDmNick !== null ? cleanDmNick : cur.dm_nickname || '';
    const nextDmRel = cleanDmRel !== null ? cleanDmRel : cur.dm_relation || '';
    const baseDmRel = cleanDmRel !== null && privCur ? privCur.dm_relation : cur.dm_relation;
    const baseDmRelSrc = cleanDmRel !== null && privCur ? privCur.dm_relation_source : cur.dm_relation_source;
    const nextDmRelSrc = resolveEditedSource(cleanDmRel !== null, nextDmRel, baseDmRel, baseDmRelSrc);
    const nextDmSum = cleanDmSum !== null ? cleanDmSum : cur.dm_summary || '';
    const baseDmSum = cleanDmSum !== null && privCur ? privCur.dm_summary : cur.dm_summary;
    const baseDmSumSrc = cleanDmSum !== null && privCur ? privCur.dm_summary_source : cur.dm_summary_source;
    const nextDmSumSrc = resolveEditedSource(cleanDmSum !== null, nextDmSum, baseDmSum, baseDmSumSrc, AUTO_RULE_SUM_RE);
    const nextAff = affinity !== undefined ? roundAffectionScore(affinity) : roundAffectionScore(cur.affinity);
    const nextLock = affinityLocked !== undefined ? (affinityLocked ? 1 : 0) : Number(cur.affinity_locked || 0);
    const nextNote = affinityNote !== undefined
        ? String(affinityNote || '')
            .trim()
            .slice(0, 120)
        : cur.affinity_note || '';
    const nextAffTs = affinity !== undefined || affinityLocked !== undefined ? nowMs : Number(cur.affinity_updated_at) || 0;
    db.prepareCached(`
        UPDATE member_profiles SET
          nickname = ?,
          nickname_locked = ?,
          summary = ?,
          summary_source = ?,
          tags_json = ?,
          aliases_json = ?,
          relation = ?,
          relation_source = ?,
          dm_nickname = ?,
          dm_relation = ?,
          dm_relation_source = ?,
          dm_summary = ?,
          dm_summary_source = ?,
          jokes_json = ?,
          archived_jokes_json = ?,
          affinity = ?,
          affinity_locked = ?,
          affinity_note = ?,
          affinity_updated_at = ?,
          updated_at = ?
        WHERE group_id = ? AND user_id = ?
      `).run(nextNick, nextNickLock, nextSum, nextSumSrc, nextTags, nextAliases, nextRel, nextRelSrc, nextDmNick, nextDmRel, nextDmRelSrc, nextDmSum, nextDmSumSrc, nextJokes, nextArchivedJokes, nextAff, nextLock, nextNote, nextAffTs, nowMs, gid, uid);
}
function syncPrivateFields(db, edit) {
    const { gid, privGid, cleanDmNick, cleanDmRel, cleanDmSum, privCur, uid, cleanName, nowMs } = edit;
    // 私聊专属字段（dm_*）同步维护到对应平台的 private 权威行（QQ -> private，微信 -> wechat:private），防止跨平台串线
    if (gid !== privGid && (cleanDmNick !== null || cleanDmRel !== null || cleanDmSum !== null)) {
        if (!privCur) {
            if (cleanDmNick || cleanDmRel || cleanDmSum) {
                const pDmRelSrc = resolveEditedSource(cleanDmRel !== null, cleanDmRel || '', '', '');
                const pDmSumSrc = resolveEditedSource(cleanDmSum !== null, cleanDmSum || '', '', '', AUTO_RULE_SUM_RE);
                db.prepareCached(`
            INSERT INTO member_profiles(
              group_id, user_id, nickname, summary, tags_json,
              aliases_json, relation, dm_nickname, dm_relation, dm_relation_source, dm_summary, dm_summary_source, jokes_json,
              msg_count, interaction_count, affinity, affinity_locked, affinity_note, affinity_updated_at,
              last_seen_at, updated_at
            )
            VALUES (?, ?, ?, '', '[]', '[]', '', ?, ?, ?, ?, ?, '[]', 0, 0, 0, 0, '', 0, ?, ?)
          `).run(privGid, uid, cleanName, cleanDmNick || '', cleanDmRel || '', pDmRelSrc, cleanDmSum || '', pDmSumSrc, nowMs, nowMs);
            }
        }
        else {
            const nextPrivDmRel = cleanDmRel !== null ? cleanDmRel : privCur.dm_relation || '';
            const nextPrivDmRelSrc = resolveEditedSource(cleanDmRel !== null, nextPrivDmRel, privCur.dm_relation, privCur.dm_relation_source);
            const nextPrivDmSum = cleanDmSum !== null ? cleanDmSum : privCur.dm_summary || '';
            const nextPrivDmSumSrc = resolveEditedSource(cleanDmSum !== null, nextPrivDmSum, privCur.dm_summary, privCur.dm_summary_source, AUTO_RULE_SUM_RE);
            db.prepareCached(`
          UPDATE member_profiles SET
            dm_nickname = ?,
            dm_relation = ?,
            dm_relation_source = ?,
            dm_summary = ?,
            dm_summary_source = ?,
            updated_at = ?
          WHERE group_id = ? AND user_id = ?
        `).run(cleanDmNick !== null ? cleanDmNick : privCur.dm_nickname || '', nextPrivDmRel, nextPrivDmRelSrc, nextPrivDmSum, nextPrivDmSumSrc, nowMs, privGid, uid);
        }
    }
    else if (gid === privGid && (cleanDmNick !== null || cleanDmRel !== null || cleanDmSum !== null)) {
        // 反向同步：更新权威 private 行时同步刷新同平台群行上的 dm_* 缓存，防止单群视图读到过期私聊摘要
        const isWcPriv = privGid === 'wechat:private';
        const setParts = [];
        const syncParams = [];
        if (cleanDmNick !== null) {
            setParts.push('dm_nickname = ?');
            syncParams.push(cleanDmNick);
        }
        if (cleanDmRel !== null) {
            setParts.push('dm_relation = ?');
            syncParams.push(cleanDmRel);
        }
        if (cleanDmSum !== null) {
            setParts.push('dm_summary = ?');
            syncParams.push(cleanDmSum);
        }
        if (setParts.length) {
            db.prepareCached(`
          UPDATE member_profiles SET ${setParts.join(', ')}, updated_at = ?
          WHERE user_id = ? AND group_id <> ?
            AND (${isWcPriv ? "LOWER(group_id) LIKE 'wechat:%'" : "LOWER(group_id) NOT LIKE 'wechat:%'"})
        `).run(...syncParams, nowMs, uid, privGid);
        }
    }
}
function auditProfileEdit({ db, safeParseJsonArray, writeAudit, formatProfileScope }, edit) {
    const { tags, gid, uid, cur, tagsJson, jokes, archivedJokes, jokesJson, archivedJokesJson, cleanName, nowMs, } = edit;
    if (tags !== null)
        noteProfileTextEdit(db, gid, uid, 'tag', safeParseJsonArray(cur?.tags_json, 8), JSON.parse(tagsJson));
    if (jokes !== null || archivedJokes !== null) {
        const oldLive = safeParseJsonArray(cur?.jokes_json, 12), oldArchived = safeParseJsonArray(cur?.archived_jokes_json, 30);
        noteProfileTextEdit(db, gid, uid, 'joke', [...oldLive, ...oldArchived], [
            ...(jokes !== null ? JSON.parse(jokesJson) : oldLive),
            ...(archivedJokes !== null ? JSON.parse(archivedJokesJson) : oldArchived),
        ]);
    }
    writeAudit('update', 'profile', formatProfileScope(gid, uid), uid, `更新画像 ${cleanName || uid}`, nowMs);
}
export function createProfileWriter(ports) {
    return function upsertProfile(input = {}) {
        const edit = prepareProfile(ports, input);
        if (!edit)
            return false;
        if (!edit.cur)
            insertProfile(ports.db, edit);
        else
            updateProfile(ports.db, edit, edit.cur);
        syncPrivateFields(ports.db, edit);
        auditProfileEdit(ports, edit);
        return true;
    };
}
