import { safeParseJsonArray, safeParseJsonObj } from './profile-json.js';
import { roundAffectionScore, roundDimensionScore } from '../affection-system.js';
// Rows must be in rowid order for stable ties between locked profiles.
export function mergeAffectionSnapshot(rows) {
    if (!rows.length)
        return null;
    const lockedRows = rows.filter((r) => Boolean(r.affinity_locked));
    const authRow = lockedRows.length > 0
        ? lockedRows.sort((a, b) => (Number(b.affinity_updated_at) || 0) - (Number(a.affinity_updated_at) || 0))[0]
        : null;
    const bestAff = authRow
        ? roundAffectionScore(authRow.affinity)
        : Math.max(...rows.map((r) => roundAffectionScore(r.affinity)));
    const bestTrust = Math.max(...rows.map((r) => roundDimensionScore(r.trust)));
    const bestIntimacy = Math.max(...rows.map((r) => roundDimensionScore(r.intimacy)));
    const bestStreak = Math.max(...rows.map((r) => Number(r.streak_days) || 0));
    const dates = rows
        .map((r) => String(r.last_interaction_date || ''))
        .filter(Boolean)
        .sort();
    const bestDate = dates.at(-1) ?? '';
    const latestAffTs = Math.max(...rows.map((r) => Number(r.affinity_updated_at) || 0));
    const bestNote = authRow
        ? String(authRow.affinity_note || '')
        : rows.find((r) => String(r.affinity_note || '').trim())?.affinity_note || '';
    let latestImp = {};
    let latestImpAt = 0;
    for (const r of rows) {
        const imp = safeParseJsonObj(r.emotion_imprint_json);
        if (imp?.label && (Number(imp.createdAt) || 0) >= latestImpAt) {
            latestImp = imp;
            latestImpAt = Number(imp.createdAt) || 0;
        }
    }
    const msMap = new Map();
    for (const r of rows) {
        for (const m of safeParseJsonArray(r.milestones_json, 24)) {
            if (!m || typeof m !== 'object' || !('text' in m) || !m.text)
                continue;
            const k = `${String(m.text).slice(0, 24)}:${Math.floor((Number('createdAt' in m ? m.createdAt : 0) || 0) / 60000)}`;
            if (!msMap.has(k))
                msMap.set(k, m);
        }
    }
    const mergedMilestones = [...msMap.values()]
        .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
        .slice(-12);
    return {
        affinity: bestAff,
        trust: bestTrust,
        intimacy: bestIntimacy,
        affinity_locked: Boolean(authRow),
        affinity_note: bestNote,
        affinity_updated_at: latestAffTs,
        streak_days: bestStreak,
        last_interaction_date: bestDate,
        emotion_imprint_json: JSON.stringify(latestImp),
        milestones_json: JSON.stringify(mergedMilestones),
    };
}
function createRowSync({ db, isClosed, isWechatGroupId, isMergedUser, getIdentityCluster, buildClusterWhereSql, }) {
    function syncUserAffectionRows(uid, snapshot = {}, sourceGroupId = '') {
        const isWc = isWechatGroupId(sourceGroupId);
        if (isClosed() || !isMergedUser(uid, isWc))
            return 0;
        const cleanUid = String(uid).trim();
        const { members } = getIdentityCluster(cleanUid, isWc);
        const where = buildClusterWhereSql(members, 'user_id', 'group_id');
        const rows = db
            .prepareCached(`SELECT group_id, user_id FROM member_profiles WHERE ${where.sql}`)
            .all(...where.args);
        if (!rows.length)
            return 0;
        const aff = roundAffectionScore(snapshot.affinity ?? 0);
        const tru = roundDimensionScore(snapshot.trust ?? 0);
        const intm = roundDimensionScore(snapshot.intimacy ?? 0);
        const locked = snapshot.affinity_locked ? 1 : 0;
        const note = String(snapshot.affinity_note || '').slice(0, 120);
        const updatedAt = Number(snapshot.affinity_updated_at) || 0;
        const streakDays = Math.max(0, Math.round(Number(snapshot.streak_days) || 0));
        const lastDate = String(snapshot.last_interaction_date || '').slice(0, 16);
        const impJson = typeof snapshot.emotion_imprint_json === 'string'
            ? snapshot.emotion_imprint_json
            : JSON.stringify(snapshot.emotion_imprint_json || {});
        const msJson = typeof snapshot.milestones_json === 'string'
            ? snapshot.milestones_json
            : JSON.stringify(Array.isArray(snapshot.milestones_json) ? snapshot.milestones_json : []);
        const res = db
            .prepareCached(`
      UPDATE member_profiles SET
        affinity = ?,
        trust = ?,
        intimacy = ?,
        affinity_locked = ?,
        affinity_note = ?,
        affinity_updated_at = ?,
        streak_days = ?,
        last_interaction_date = ?,
        emotion_imprint_json = ?,
        milestones_json = ?
      WHERE ${where.sql}
    `)
            .run(aff, tru, intm, locked, note, updatedAt, streakDays, lastDate, impJson, msJson, ...where.args);
        return Number(res.changes) || 0;
    }
    return syncUserAffectionRows;
}
export function createAffectionSync(ports) {
    const { db, isClosed, getIdentityCluster, buildClusterWhereSql, isNumericUserUid, resolveOwnerQq, resolveOwnerWechatId, resolveActiveIdentityLinks, getAffectionConfig, } = ports;
    const syncUserAffectionRows = createRowSync(ports);
    function mergeUserAffectionGroup(uid, isWechat = false) {
        const cleanUid = String(uid || '').trim();
        if (isClosed() || !isNumericUserUid(cleanUid))
            return { ok: true, mergedCount: 0 };
        const { members } = getIdentityCluster(cleanUid, isWechat);
        const where = buildClusterWhereSql(members, 'user_id', 'group_id');
        // 新索引按群号排列。同等条件下仍按原表 rowid 顺序选取锁定值、备注等，
        // 下方各跨群 LIMIT 1 查询也用相同的末位排序，不改变平台或身份条件。
        const rows = db
            .prepareCached(`SELECT * FROM member_profiles WHERE ${where.sql} ORDER BY rowid ASC`)
            .all(...where.args);
        if (rows.length <= 1)
            return { ok: true, mergedCount: 0 };
        const snapshot = mergeAffectionSnapshot(rows);
        const changed = syncUserAffectionRows(cleanUid, snapshot, isWechat ? 'wechat:merged' : '');
        return {
            ok: true,
            mergedCount: changed,
            affinity: snapshot.affinity,
            trust: snapshot.trust,
            intimacy: snapshot.intimacy,
        };
    }
    function mergeOwnerAffectionNow() {
        const affCfg = getAffectionConfig();
        if (isClosed() || (affCfg.mergeOwnerAffection === false && affCfg.mergeAllUserAffection === false)) {
            return { ok: true, mergedCount: 0 };
        }
        const ownerQq = resolveOwnerQq();
        const ownerWx = resolveOwnerWechatId();
        if (ownerQq)
            return mergeUserAffectionGroup(ownerQq, false);
        if (ownerWx)
            return mergeUserAffectionGroup(ownerWx, true);
        return { ok: true, mergedCount: 0 };
    }
    function mergeAllUsersAffectionNow() {
        const affCfg = getAffectionConfig();
        if (isClosed())
            return { ok: true, mergedUsers: 0, mergedCount: 0 };
        let mergedUsers = 0;
        let mergedCount = 0;
        const visitedClusters = new Set();
        for (const link of resolveActiveIdentityLinks()) {
            if (link.isOwner && affCfg.mergeOwnerAffection === false && affCfg.mergeAllUserAffection === false)
                continue;
            const cKey = `link:${link.qq}:${link.wechat}`;
            if (visitedClusters.has(cKey))
                continue;
            visitedClusters.add(cKey);
            visitedClusters.add(`qq:${link.qq}`);
            visitedClusters.add(`wechat:${link.wechat}`);
            const r = mergeUserAffectionGroup(link.qq, false);
            if ((r.mergedCount || 0) > 0) {
                mergedUsers += 1;
                mergedCount += r.mergedCount || 0;
            }
        }
        if (affCfg.mergeAllUserAffection === false) {
            const owRes = mergeOwnerAffectionNow();
            if (mergedUsers === 0 && (owRes.mergedCount || 0) > 0) {
                mergedUsers = 1;
                mergedCount = owRes.mergedCount || 0;
            }
            return { ok: true, mergedUsers, mergedCount };
        }
        const dupUsers = db
            .prepareCached(`
      SELECT DISTINCT user_id
      FROM member_profiles
      GROUP BY user_id
      HAVING COUNT(*) > 1
    `)
            .all();
        for (const row of dupUsers) {
            const uid = String(row?.user_id || '').trim();
            if (!isNumericUserUid(uid))
                continue;
            let userSynced = 0;
            if (!visitedClusters.has(`qq:${uid}`)) {
                visitedClusters.add(`qq:${uid}`);
                userSynced += mergeUserAffectionGroup(uid, false).mergedCount || 0;
            }
            if (!visitedClusters.has(`wechat:${uid}`)) {
                visitedClusters.add(`wechat:${uid}`);
                userSynced += mergeUserAffectionGroup(uid, true).mergedCount || 0;
            }
            if (userSynced > 0) {
                mergedUsers += 1;
                mergedCount += userSynced;
            }
        }
        return { ok: true, mergedUsers, mergedCount };
    }
    return { syncUserAffectionRows, mergeOwnerAffectionNow, mergeAllUsersAffectionNow };
}
