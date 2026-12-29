import { roundAffectionScore, roundDimensionScore } from '../affection-system.js';
import { sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
function createLookup(ports, { collectMemberContextBundle }) {
    const { db, isPrivateProfileGroupId, isWechatGroupId, isMergedUser, buildClusterWhereSql, getIdentityCluster, } = ports;
    function selectProfileForConsolidation(gid, uid) {
        return db
            .prepareCached(`
      SELECT profile_gen, nickname, relation, relation_source, aliases_json, tags_json, summary, summary_source, jokes_json, archived_jokes_json,
             dm_relation, dm_relation_source, dm_summary, dm_summary_source, msg_count, interaction_count, affinity, consolidated_at
      FROM member_profiles WHERE group_id = ? AND user_id = ?
    `)
            .get(gid, uid);
    }
    function probePrivateBootstrapCandidate(gid, uid) {
        if (!isPrivateProfileGroupId(gid))
            return null;
        const probe = collectMemberContextBundle({
            groupId: gid,
            userId: uid,
            ownLimit: 20,
            contextLimit: 20,
        });
        if (probe.ownEvents.length === 0 && probe.dialogueEvents.length === 0)
            return null;
        const isWc = isWechatGroupId(gid);
        const peerNickRow = db
            .prepareCached(`
      SELECT nickname FROM member_profiles
      WHERE user_id = ? AND nickname <> ''
        AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
      ORDER BY updated_at DESC LIMIT 1
    `)
            .get(uid, isWc ? 1 : 0, isWc ? 1 : 0);
        const evNick = probe.ownEvents.find((e) => e.nickname)?.nickname || '';
        const nick = sanitizeDisplayName(evNick || peerNickRow?.nickname || uid, 40) || uid;
        let authRow = null;
        if (isMergedUser(uid, isWc)) {
            const cw = buildClusterWhereSql(getIdentityCluster(uid, isWc).members, 'user_id', 'group_id');
            authRow = db
                .prepareCached(`
        SELECT affinity, trust, intimacy, affinity_locked, affinity_note, affinity_updated_at,
               streak_days, last_interaction_date, emotion_imprint_json, milestones_json, first_met_at
        FROM member_profiles
        WHERE ${cw.sql}
        ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC
        LIMIT 1
      `)
                .get(...cw.args);
        }
        return {
            profile_gen: '',
            _syntheticBootstrap: true,
            nickname: nick,
            relation: '',
            relation_source: '',
            aliases_json: '[]',
            tags_json: '[]',
            summary: '',
            summary_source: '',
            jokes_json: '[]',
            archived_jokes_json: '[]',
            dm_relation: '',
            dm_relation_source: '',
            dm_summary: '',
            dm_summary_source: '',
            msg_count: probe.ownEvents.length,
            interaction_count: 0,
            affinity: roundAffectionScore(authRow?.affinity ?? 0),
            consolidated_at: 0,
        };
    }
    return { selectProfileForConsolidation, probePrivateBootstrapCandidate };
}
function createBootstrap(ports, { collectMemberContextBundle }, { selectProfileForConsolidation }) {
    const { isPrivateProfileGroupId, isWechatGroupId, db, isMergedUser, buildClusterWhereSql, getIdentityCluster, } = ports;
    function ensurePrivateProfileForConsolidation(gid, uid, nowMs = Date.now()) {
        const existing = selectProfileForConsolidation(gid, uid);
        if (existing || !isPrivateProfileGroupId(gid))
            return existing || null;
        const probe = collectMemberContextBundle({
            groupId: gid,
            userId: uid,
            ownLimit: 20,
            contextLimit: 20,
        });
        if (probe.ownEvents.length === 0 && probe.dialogueEvents.length === 0)
            return null;
        const isWc = isWechatGroupId(gid);
        const peerNickRow = db
            .prepareCached(`
      SELECT nickname FROM member_profiles
      WHERE user_id = ? AND nickname <> ''
        AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
      ORDER BY updated_at DESC LIMIT 1
    `)
            .get(uid, isWc ? 1 : 0, isWc ? 1 : 0);
        const evNick = probe.ownEvents.find((e) => e.nickname)?.nickname || '';
        const nick = sanitizeDisplayName(evNick || peerNickRow?.nickname || uid, 40) || uid;
        const latestTs = Math.max(...probe.ownEvents.map((e) => Number(e.createdAt) || 0), ...probe.dialogueEvents.map((e) => Number(e.createdAt) || 0), 0) || nowMs;
        let authRow = null;
        if (isMergedUser(uid, isWc)) {
            const cw = buildClusterWhereSql(getIdentityCluster(uid, isWc).members, 'user_id', 'group_id');
            authRow = db
                .prepareCached(`
        SELECT affinity, trust, intimacy, affinity_locked, affinity_note, affinity_updated_at,
               streak_days, last_interaction_date, emotion_imprint_json, milestones_json, first_met_at
        FROM member_profiles
        WHERE ${cw.sql}
        ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC
        LIMIT 1
      `)
                .get(...cw.args);
        }
        db.prepareCached(`
      INSERT OR IGNORE INTO member_profiles(
        group_id, user_id, nickname, summary, tags_json,
        msg_count, interaction_count, affinity, trust, intimacy,
        affinity_locked, affinity_note, affinity_updated_at,
        streak_days, last_interaction_date, emotion_imprint_json, milestones_json, first_met_at,
        last_seen_at, updated_at
      )
      VALUES (?, ?, ?, '', '[]', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(gid, uid, nick, probe.ownEvents.length, roundAffectionScore(authRow?.affinity ?? 0), roundDimensionScore(authRow?.trust ?? 0), roundDimensionScore(authRow?.intimacy ?? 0), Number(authRow?.affinity_locked) ? 1 : 0, String(authRow?.affinity_note || ''), Number(authRow?.affinity_updated_at) || 0, Number(authRow?.streak_days) || 0, String(authRow?.last_interaction_date || ''), String(authRow?.emotion_imprint_json || '{}'), String(authRow?.milestones_json || '[]'), Number(authRow?.first_met_at) || 0, latestTs, nowMs);
        return selectProfileForConsolidation(gid, uid) || null;
    }
    // Chronological pages stay within the model's 50-own / 75-dialogue limits.
    return ensurePrivateProfileForConsolidation;
}
function createPrivateCursors(ports) {
    const { db, expandQqCompatibleScopes, formatProfileScope } = ports;
    function privateCursor(gid, uid, generation) {
        return (Number(db
            .prepareCached(`SELECT last_event_id FROM member_consolidation_watermarks
      WHERE group_id=? AND user_id=? AND profile_gen=?`)
            .get(gid, uid, generation)?.last_event_id) || 0);
    }
    function privatePendingCount(gid, uid, cursor) {
        const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
        return (Number(db
            .prepareCached(`SELECT COUNT(*) AS c FROM raw_events
      WHERE scope IN (${scopes.map(() => '?').join(',')}) AND user_id=? AND is_self=0 AND id>?`)
            .get(...scopes, uid, cursor)?.c) || 0);
    }
    function collectPrivatePage(gid, uid, generation) {
        const cursor = privateCursor(gid, uid, generation);
        const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
        const holders = scopes.map(() => '?').join(',');
        const first = db
            .prepareCached(`SELECT id FROM raw_events WHERE scope IN (${holders})
      AND user_id=? AND is_self=0 AND id>? ORDER BY id LIMIT 1`)
            .get(...scopes, uid, cursor);
        if (!first)
            return null;
        const dialogueEvents = db
            .prepareCached(`SELECT id, scope, group_id AS groupId, user_id AS userId, nickname, text,
      is_self AS isSelf, created_at AS createdAt FROM raw_events WHERE scope IN (${holders}) AND id>=?
      ORDER BY id LIMIT 50`)
            .all(...scopes, first.id)
            .map((r) => ({ ...r, isSelf: Boolean(r.isSelf) }));
        return {
            cursor,
            end: dialogueEvents.at(-1).id,
            bundle: {
                ownEvents: dialogueEvents.filter((e) => !e.isSelf && e.userId === uid),
                mentionEvents: dialogueEvents.filter((e) => e.userId !== uid),
                dialogueEvents,
                peerDirectory: [],
            },
        };
    }
    function groupPendingCount(gid, uid, cursor) {
        const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
        return Number(db.prepareCached(`SELECT COUNT(*) AS c FROM raw_events
      WHERE group_id=? AND user_id=? AND is_self=0 AND id>? AND TRIM(text)<>''
      AND scope IN (${scopes.map(() => '?').join(',')})`).get(gid, uid, cursor, ...scopes)?.c) || 0;
    }
    function collectGroupPage(gid, uid, generation) {
        const cursor = privateCursor(gid, uid, generation);
        const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
        const base = `SELECT id, scope, group_id AS groupId, user_id AS userId, nickname, text,
      is_self AS isSelf, created_at AS createdAt FROM raw_events
      WHERE group_id=? AND scope IN (${scopes.map(() => '?').join(',')}) AND TRIM(text)<>''`;
        const normalize = (r) => ({ ...r, nickname: sanitizeDisplayName(r.nickname, 40), isSelf: Boolean(r.isSelf) });
        const ownEvents = db.prepareCached(base + ' AND user_id=? AND is_self=0 AND id>? ORDER BY id LIMIT 60')
            .all(gid, ...scopes, uid, cursor).map(normalize);
        if (!ownEvents.length)
            return null;
        // Bound the neighbourhood even when months separate two posts. Never include future pages of the target.
        const ids = new Set();
        for (const e of ownEvents)
            for (const delta of [-2, -1, 1, 2])
                ids.add(e.id + delta);
        const around = db.prepareCached(base + ` AND id IN (${Array(ids.size).fill('?').join(',')})
      AND (user_id<>? OR is_self=1) ORDER BY is_self DESC, id`).all(gid, ...scopes, ...ids, uid);
        const mentionEvents = around.filter(r => ownEvents.some(e => Math.abs(e.id - r.id) <= 2 &&
            Math.abs(e.createdAt - r.createdAt) <= 900000)).slice(0, 180 - ownEvents.length).map(normalize);
        const dialogueEvents = [...ownEvents, ...mentionEvents].sort((a, b) => a.id - b.id);
        const peers = new Map();
        for (const row of mentionEvents)
            if (!row.isSelf && /^\d{5,20}$/.test(row.userId) && row.nickname)
                peers.set(row.userId, row.nickname);
        const peerDirectory = Array.from(peers, ([userId, nickname]) => ({ userId, nickname })).slice(0, 16);
        return { cursor, end: ownEvents.at(-1).id, bundle: { ownEvents, mentionEvents, dialogueEvents, peerDirectory } };
    }
    return { privateCursor, privatePendingCount, collectPrivatePage, groupPendingCount, collectGroupPage };
}
export function createProfileCursors(ports, queries) {
    const { isClosed, db, isPrivateProfileGroupId } = ports;
    const lookup = createLookup(ports, queries);
    const { selectProfileForConsolidation, probePrivateBootstrapCandidate } = lookup;
    const ensurePrivateProfileForConsolidation = createBootstrap(ports, queries, lookup);
    const { privateCursor, privatePendingCount, collectPrivatePage, groupPendingCount, collectGroupPage } = createPrivateCursors(ports);
    function listStaleProfilesForConsolidation({ minMsgCount = 5 } = {}) {
        if (isClosed())
            return [];
        const minMsgs = Math.max(0, Number(minMsgCount) || 0);
        const rows = db
            .prepareCached(`
      SELECT group_id, user_id, summary, summary_source, dm_summary, dm_summary_source,
             msg_count, last_seen_at, consolidated_at, profile_gen
      FROM member_profiles
      WHERE msg_count >= ?
        AND (
          CASE
            WHEN group_id IN ('private', 'wechat:private') THEN COALESCE(dm_summary_source, '')
            ELSE COALESCE(summary_source, '')
          END
        ) <> 'manual'
    `)
            .all(minMsgs);
        const autoSummaryRe = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
        const out = [];
        for (const r of rows) {
            const isPriv = isPrivateProfileGroupId(r.group_id);
            const sum = String((isPriv ? r.dm_summary : r.summary) || '').trim();
            const src = String((isPriv ? r.dm_summary_source : r.summary_source) || '');
            const lastSeenAt = Number(r.last_seen_at) || 0;
            const consolidatedAt = Number(r.consolidated_at) || 0;
            const isPriority = !sum || autoSummaryRe.test(sum);
            const pending = (isPriv ? privatePendingCount : groupPendingCount)(r.group_id, r.user_id, privateCursor(r.group_id, r.user_id, r.profile_gen || ''));
            if (pending || isPriority || src !== 'llm' || (lastSeenAt > 0 && lastSeenAt > consolidatedAt)) {
                out.push({
                    groupId: r.group_id,
                    userId: r.user_id,
                    summary: r.summary || '',
                    summarySource: r.summary_source || '',
                    dmSummary: r.dm_summary || '',
                    dmSummarySource: r.dm_summary_source || '',
                    pendingCount: pending, profileGen: r.profile_gen,
                    msgCount: Number(r.msg_count) || 0,
                    lastSeenAt,
                    consolidatedAt,
                });
            }
        }
        return out;
    }
    return {
        selectProfileForConsolidation,
        ensurePrivateProfileForConsolidation,
        probePrivateBootstrapCandidate,
        collectPrivatePage, groupPendingCount, collectGroupPage,
        privateCursor,
        privatePendingCount,
        listStaleProfilesForConsolidation,
    };
}
