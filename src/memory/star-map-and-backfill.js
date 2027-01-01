import { publicKnowledgeFilter } from '../v5/sleep-knowledge.js';
import { storedMessageSender } from '../v5/legacy-storage.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 猫的记忆 — 2D 星空人际记忆图谱构建与 social-v2 冷启动回填子模块 (src/memory/star-map-and-backfill.js)
 */
import { rankByBm25 } from '../bm25-search.js';
import { normalizeProfileGroupId } from './text-and-member-heuristics.js';
import { prepareFor } from '../v5/star-map-graph.js';
export { buildMemoryStarMapGraph } from '../v5/star-map-graph.js';
function historicalMessages(st) {
    if (!Array.isArray(st.recentMessages))
        return [];
    return st.recentMessages.filter(row => row?.skipMemoryBackfill !== true);
}
function backfillPrivateProfiles({ db, recordEvent, getAffCfg, stmtUpsertActivity, runSleepConsolidation }, entries, wasDeleted) {
    // 已完成过冷启动导入：仍幂等检查并补录尚未建档的 private:* 私聊好友画像与缺失的 L0 消息
    let privateAdded = 0;
    for (const [rawKey, st] of entries) {
        if (!st || typeof st !== 'object')
            continue;
        const scope = String(rawKey || '').trim();
        const privM = /^(?:(?:qq|wechat):)?private:(\d+)/i.exec(scope);
        if (!privM)
            continue;
        const uid = privM[1];
        if (!uid)
            continue;
        const privGid = /^wechat:/i.test(scope) ? 'wechat:private' : 'private';
        if (wasDeleted(privGid, uid))
            continue;
        const exists = prepareFor(db)(`SELECT 1 FROM member_profiles WHERE group_id = ? AND user_id = ? LIMIT 1`).get(privGid, uid);
        if (exists)
            continue;
        const hasRaw = Boolean(prepareFor(db)(`SELECT 1 FROM raw_events WHERE scope = ? LIMIT 1`).get(scope));
        const msgs = historicalMessages(st);
        let msgCount = 0;
        let interCount = 0;
        let lastSeenAt = 0;
        let lastNick = '';
        for (const m of msgs) {
            if (!m || typeof m !== 'object')
                continue;
            const txt = String(m.plain || m.text || '').trim();
            const sender = String(m.sender || '').trim();
            if (!hasRaw && txt) {
                recordEvent({
                    scope,
                    groupId: privGid,
                    userId: m.userId != null ? String(m.userId) : uid,
                    nickname: sender,
                    text: txt,
                    isSelf: Boolean(m.isSelf),
                    isDirectToBot: Boolean(m.quoteTargetIsSelf),
                    ts: Number(m.time) || Date.now(),
                });
            }
            if (!m.isSelf) {
                msgCount += 1;
                if (m.quoteTargetIsSelf)
                    interCount += 1;
                const t = Number(m.time) || 0;
                if (t > lastSeenAt)
                    lastSeenAt = t;
                if (sender)
                    lastNick = sender;
            }
        }
        const affinity = msgCount + interCount * 2;
        if (msgCount > 0 || lastNick) {
            if (hasRaw) {
                const nowTs = Date.now();
                const warmCap = getAffCfg().enabled ? getAffCfg().passiveWarmupCap : 0;
                stmtUpsertActivity.run(privGid, uid, lastNick, interCount, warmCap, affinity, lastSeenAt || nowTs, nowTs, warmCap, warmCap, warmCap);
                if (msgCount > 1) {
                    prepareFor(db)(`UPDATE member_profiles SET msg_count = MAX(msg_count, ?) WHERE group_id = ? AND user_id = ?`).run(msgCount, privGid, uid);
                }
            }
            privateAdded += 1;
        }
    }
    if (privateAdded > 0) {
        runSleepConsolidation({ backfill: true });
        return {
            skipped: false,
            eventsAdded: 0,
            factsAdded: 0,
            profilesAdded: privateAdded,
            ranSleep: true,
        };
    }
    return { skipped: true, eventsAdded: 0, factsAdded: 0, profilesAdded: 0, ranSleep: false };
}
function resolveBackfillScope(scope) {
    const match = /^(?:(qq|wechat):)?(group|private):(\d+)/i.exec(scope);
    if (!match)
        return { groupId: '', privateId: '' };
    const prefix = match[1]?.toLowerCase() === 'wechat' ? 'wechat:' : '';
    const id = match[3];
    return match[2]?.toLowerCase() === 'private'
        ? { groupId: prefix + 'private', privateId: id }
        : { groupId: prefix + id, privateId: '' };
}
function importInitialData({ db, recordEvent, upsertProfile, addFact, runSleepConsolidation }, entries, wasDeleted) {
    let eventsAdded = 0;
    let factsAdded = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
        for (const [rawKey, st] of entries) {
            if (!st || typeof st !== 'object')
                continue;
            const scope = String(rawKey || '').trim();
            if (!scope)
                continue;
            const { groupId, privateId } = resolveBackfillScope(scope);
            if (privateId && wasDeleted(groupId, privateId))
                continue;
            const nameToUid = new Map();
            const msgs = historicalMessages(st);
            for (const m of msgs) {
                if (!m || typeof m !== 'object')
                    continue;
                const sender = String(m.sender || '').trim();
                const rawUid = storedMessageSender(m);
                const digitsUid = rawUid.replace(/\D/g, '');
                if (sender && digitsUid)
                    nameToUid.set(sender, digitsUid);
                if (groupId && wasDeleted(groupId, digitsUid || `name:${sender}`))
                    continue;
                const txt = String(m.plain || m.text || '').trim();
                if (!txt)
                    continue;
                recordEvent({
                    scope,
                    groupId,
                    userId: rawUid,
                    nickname: sender,
                    text: txt,
                    isSelf: Boolean(m.isSelf),
                    isDirectToBot: Boolean(m.quoteTargetIsSelf),
                    ts: Number(m.time) || Date.now(),
                });
                eventsAdded += 1;
            }
            if (groupId && st.memberImpressions && typeof st.memberImpressions === 'object') {
                const impressions = st.memberImpressions;
                const importMemberData = () => {
                    for (const [targetKey, imp] of Object.entries(impressions)) {
                        const targetName = String(targetKey || '').trim();
                        if (!targetName || !imp || typeof imp !== 'object')
                            continue;
                        const resolvedUid = nameToUid.get(targetName) || targetName;
                        const numericUid = String(resolvedUid).replace(/\D/g, '');
                        if (wasDeleted(groupId, numericUid || `name:${targetName}`))
                            continue;
                        const summary = Array.isArray(imp.traits)
                            ? imp.traits.filter(Boolean).join('；')
                            : String(imp.summary || imp.note || '').trim();
                        const ok = upsertProfile({
                            groupId,
                            userId: resolvedUid,
                            nickname: targetName,
                            summary,
                            nowMs: Number(imp.lastSeenAt) || Date.now(),
                        });
                        if (ok && Number(imp.interactionCount) > 0) {
                            const uidResolved = numericUid ||
                                prepareFor(db)(`SELECT user_id FROM member_profiles WHERE group_id = ? AND nickname = ? LIMIT 1`).get(groupId, targetName)?.user_id;
                            if (uidResolved) {
                                prepareFor(db)(`UPDATE member_profiles SET interaction_count = MAX(interaction_count, ?) WHERE group_id = ? AND user_id = ?`).run(Number(imp.interactionCount) || 0, groupId, uidResolved);
                            }
                        }
                    }
                };
                importMemberData();
            }
            const topics = Array.isArray(st.activeTopics) ? st.activeTopics : [];
            for (const t of topics) {
                const textVal = typeof t === 'string' ? t.trim() : String(t?.text || '').trim();
                if (!textVal)
                    continue;
                const res = addFact({
                    scope,
                    kind: 'topic',
                    content: textVal,
                    importance: 3,
                    nowMs: Number(typeof t === 'string' ? 0 : t?.lastMentionAt) || Date.now(),
                });
                if (res.ok && !res.merged)
                    factsAdded += 1;
            }
        }
        db.exec('COMMIT');
    }
    catch (err) {
        try {
            db.exec('ROLLBACK');
        }
        catch (cause) {
            fallbackChannel.publish('memory.star-map-and-backfill:fallback:runBackfillFromSocialV2.exec', cause);
        }
        throw err;
    }
    const profilesAdded = Number(prepareFor(db)(`SELECT COUNT(*) AS c FROM member_profiles`).get()?.c) || 0;
    let ranSleep = false;
    if (eventsAdded > 0 || factsAdded > 0 || profilesAdded > 0) {
        runSleepConsolidation({ backfill: true });
        ranSleep = true;
    }
    return { skipped: false, eventsAdded, factsAdded, profilesAdded, ranSleep };
}
export function runBackfillFromSocialV2(ctx, conversations) {
    const { isClosed, db, getAffCfg, stmtUpsertActivity, recordEvent, upsertProfile, addFact, runSleepConsolidation, } = ctx;
    if (isClosed() || !conversations) {
        return { skipped: true, eventsAdded: 0, factsAdded: 0, profilesAdded: 0, ranSleep: false };
    }
    // 兼容旧版私聊事件行：将早期 group_id='' 且 scope LIKE 'private:%' 的 L0 记录归位为 'private'
    try {
        prepareFor(db)(`UPDATE raw_events SET group_id = 'private' WHERE group_id = '' AND scope LIKE 'private:%'`).run();
    }
    catch (cause) {
        fallbackChannel.publish('memory.star-map-and-backfill:fallback:runBackfillFromSocialV2.run', cause);
    }
    // Deletion barriers are persisted separately from raw/profile counts. In
    // particular, a database made empty by deletion is not a fresh install.
    const barriers = prepareFor(db)(`SELECT group_id, user_id, deleted_at FROM profile_deletion_barriers`).all();
    const deletedAt = new Map(barriers.map((r) => [`${r.group_id}:${r.user_id}`, Number(r.deleted_at) || 0]));
    const wasDeleted = (gid, uid) => deletedAt.has(`${gid}:${uid}`);
    const entries = conversations instanceof Map ? [...conversations.entries()] : Object.entries(conversations || {});
    const rawCnt = Number(prepareFor(db)(`SELECT COUNT(*) AS c FROM raw_events`).get()?.c) || 0;
    const profCnt = Number(prepareFor(db)(`SELECT COUNT(*) AS c FROM member_profiles`).get()?.c) || 0;
    const ports = {
        isClosed,
        db,
        getAffCfg,
        stmtUpsertActivity,
        recordEvent,
        upsertProfile,
        addFact,
        runSleepConsolidation,
    };
    return rawCnt > 0 || profCnt > 0
        ? backfillPrivateProfiles(ports, entries, wasDeleted)
        : importInitialData(ports, entries, wasDeleted);
}
function readOverviewCounts(db) {
    const l0Count = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM raw_events`).get()?.c) || 0;
    const l1Count = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_facts WHERE archived = 0`).get()?.c) || 0;
    const l2Count = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM member_profiles`).get()?.c) || 0;
    const conflictCount = Number(db
        .prepareCached(`SELECT COUNT(*) AS c FROM memory_conflicts WHERE status = 'pending'`)
        .get()?.c) || 0;
    const archivedCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_facts WHERE archived = 1`).get()?.c) || 0;
    const supersededCount = Number(db
        .prepareCached(`SELECT COUNT(*) AS c FROM memory_facts WHERE archived = 1 AND COALESCE(superseded_by, 0) > 0`)
        .get()?.c) || 0;
    const dmProfCount = Number(db
        .prepareCached(`SELECT COUNT(*) AS c FROM member_profiles WHERE dm_summary <> '' OR dm_nickname <> '' OR dm_relation <> ''`)
        .get()?.c) || 0;
    const wikiCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_wiki`).get()?.c) || 0;
    const dlqPendingCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_dlq WHERE status = 'pending'`).get()
        ?.c) || 0;
    const watermarkCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_watermarks`).get()?.c) || 0;
    const selfFactsCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM cat_self_facts`).get()?.c) || 0;
    const openPromisesCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM cat_promises WHERE status = 'open'`).get()
        ?.c) || 0;
    const specialDaysCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM cat_special_days`).get()?.c) || 0;
    const wordGraphsCount = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM cat_word_graphs`).get()?.c) || 0;
    const lastSleep = db.prepareCached(`SELECT * FROM sleep_runs ORDER BY id DESC LIMIT 1`).get() || null;
    return {
        counts: {
            l0: l0Count,
            l1: l1Count,
            l2: l2Count,
            conflicts: conflictCount,
            archived: archivedCount,
            superseded: supersededCount,
            dmProfiles: dmProfCount,
            wikiPages: wikiCount,
            dlqPending: dlqPendingCount,
            watermarks: watermarkCount,
            selfFacts: selfFactsCount,
            openPromises: openPromisesCount,
            specialDays: specialDaysCount,
            wordGraphs: wordGraphsCount,
            v20Total: selfFactsCount + openPromisesCount + specialDaysCount,
        },
        lastSleep,
    };
}
export function buildMemoryOverview(ctx, { groupId = '', scope = '', factQuery = '' } = {}) {
    const { isClosed, db, dbPath, getSchemaVersion, performanceSnapshot, isPrivateProfileGroupId, formatProfileScope, recall, expandQqCompatibleScopes, defaultExplicitLookupMinEvidenceC, listProfiles, listWatermarks, } = ctx;
    if (isClosed())
        return { ok: false };
    const { counts, lastSleep } = readOverviewCounts(db);
    const rawScope = String(scope || '').trim();
    const cleanGroup = normalizeProfileGroupId(groupId);
    const targetScope = rawScope ||
        (cleanGroup && !isPrivateProfileGroupId(cleanGroup) ? formatProfileScope(cleanGroup, '') : '');
    const cleanFactQuery = String(factQuery || '').trim();
    let facts;
    if (cleanFactQuery) {
        if (targetScope) {
            facts = recall({
                scope: targetScope,
                query: cleanFactQuery,
                limit: 35,
                includeDm: false,
                includeNoInject: true,
            });
            if (targetScope !== 'global') {
                const compatSet = new Set(expandQqCompatibleScopes(targetScope));
                facts = facts.filter((f) => compatSet.has(f.scope));
            }
        }
        else {
            const allPublicFacts = db
                .prepareCached(`
        SELECT * FROM memory_facts
        WHERE ${publicKnowledgeFilter()} AND archived = 0 AND COALESCE(visibility, 'public') <> 'dm' AND LOWER(scope)<>'desktop:pet'
          AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'
        ORDER BY importance DESC, updated_at DESC LIMIT 400
      `)
                .all();
            facts = rankByBm25(allPublicFacts, cleanFactQuery, {
                getText: (r) => `${r.fact_key ? `${r.fact_key} ` : ''}${r.content}`,
                minScore: 0.05,
                minEvidenceC: defaultExplicitLookupMinEvidenceC,
            }).map((x) => x.item);
        }
    }
    else {
        facts = db
            .prepareCached(`
      SELECT * FROM memory_facts
      WHERE ${publicKnowledgeFilter()} AND archived = 0 AND COALESCE(visibility, 'public') <> 'dm' AND LOWER(scope)<>'desktop:pet' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'
      ORDER BY updated_at DESC LIMIT 50
    `)
            .all();
    }
    const profiles = listProfiles({ groupId, limit: 200 });
    return {
        ok: true,
        dbPath,
        schemaVersion: getSchemaVersion(),
        recallPerformance: performanceSnapshot(),
        counts,
        lastSleep,
        watermarks: listWatermarks({ limit: 20 }),
        facts,
        profiles,
    };
}
export function buildMemoryArchiveIndex(ctx, { scope = '', includeDm = false } = {}) {
    const { isClosed, db, expandQqCompatibleScopes, getGroupMemory, listWikiPages, getWatermark, getAffectionBeijingDate, } = ctx;
    if (isClosed())
        return { ok: false, formatted: '' };
    const sc = String(scope || '').trim() || 'global';
    const isPriv = /^(?:(?:qq|wechat):)?private:/i.test(sc);
    const allowDm = Boolean(includeDm || isPriv);
    const compatScopes = sc !== 'global' ? expandQqCompatibleScopes(sc) : ['global'];
    const scopePlaceholders = compatScopes.map(() => '?').join(', ');
    const groupMeta = !isPriv && sc !== 'global' ? getGroupMemory(sc) : { summary: '' };
    const wikiPages = listWikiPages({
        scope: sc === 'global' ? '' : sc,
        includeGroupMembers: true,
        includeDm: allowDm,
        limit: 30,
    });
    const diaries = wikiPages.filter((w) => w.kind === 'diary').slice(0, 5);
    const memberWikis = wikiPages.filter((w) => w.kind === 'member').slice(0, 10);
    const groupWikis = wikiPages.filter((w) => w.kind === 'group').slice(0, 3);
    const visSql = allowDm
        ? '1 = 1'
        : "(COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%')";
    const permanentCards = db
        .prepareCached(`
    SELECT id, category, fact_key, content, updated_at
    FROM memory_facts
    WHERE ${publicKnowledgeFilter()} AND archived = 0 AND COALESCE(no_inject, 0) = 1 AND ${visSql}
      AND (scope IN (${scopePlaceholders}) OR scope = 'global')
    ORDER BY importance DESC, updated_at DESC
    LIMIT 15
  `)
        .all(...compatScopes);
    const activeFactCount = Number(db
        .prepareCached(`
    SELECT COUNT(*) AS c FROM memory_facts
    WHERE ${publicKnowledgeFilter()} AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND ${visSql}
      AND (scope IN (${scopePlaceholders}) OR scope = 'global')
  `)
        .get(...compatScopes)?.c) || 0;
    const l0Stat = sc !== 'global'
        ? db
            .prepareCached(`
        SELECT COUNT(*) AS cnt, MIN(created_at) AS minTs, MAX(created_at) AS maxTs
        FROM raw_events WHERE scope IN (${scopePlaceholders})
      `)
            .get(...compatScopes)
        : db
            .prepareCached(`SELECT COUNT(*) AS cnt, MIN(created_at) AS minTs, MAX(created_at) AS maxTs FROM raw_events`)
            .get();
    const wm = sc !== 'global' ? getWatermark(sc) : null;
    const fmtDate = (ts) => (Number(ts) > 0 ? getAffectionBeijingDate(Number(ts)) : '');
    const lines = [`[猫的记忆全景档案目录 · ${sc}]`];
    if (groupMeta?.summary) {
        lines.push(`- 群聊概况：${String(groupMeta.summary).slice(0, 120)}`);
    }
    lines.push(`- 记忆储备：活跃长期事实 ${activeFactCount} 条 · 永久归档卡 ${permanentCards.length} 张 · Wiki 档案 ${wikiPages.length} 页 · L0 原始消息 ${Number(l0Stat?.cnt) || 0} 条${l0Stat?.minTs ? ` (${fmtDate(l0Stat.minTs)} ~ ${fmtDate(l0Stat.maxTs)})` : ''}${wm?.lastEventId ? ` · Sleep水位 #${wm.lastEventId}` : ''}`);
    if (permanentCards.length > 0) {
        const cardPreview = permanentCards
            .slice(0, 6)
            .map((c) => `#${c.id}[${c.category || '卡片'}${c.fact_key ? `/${c.fact_key}` : ''}] ${String(c.content || '').slice(0, 28)}`)
            .join('；');
        lines.push(`- 📌 永久不注入卡索引（可用 <lookup type="memory" query="关键词"/> 调阅全文）：${cardPreview}`);
    }
    if (diaries.length > 0) {
        lines.push(`- 📔 近期日记页（可用 <lookup type="wiki" query="日期或话题"/> 翻阅）：${diaries.map((d) => d.title).join(' | ')}`);
    }
    if (groupWikis.length > 0 || memberWikis.length > 0) {
        const names = [
            ...groupWikis.map((g) => g.title),
            ...memberWikis.map((m) => m.title.replace(/^成员 Wiki · /, '')),
        ];
        lines.push(`- 👤 已建档人物/群组页：${names.join('、')}`);
    }
    lines.push('（全景档案索引已加载；本轮请直接基于上述线索回复，后续回合可按需用 <lookup type="wiki" query="人物名/日期/关键词"/> 或 <lookup type="memory" query="关键词"/> 深翻具体档案）');
    return {
        ok: true,
        scope: sc,
        activeFactCount,
        permanentCards,
        diaries: diaries.map((d) => ({ wikiKey: d.wikiKey, title: d.title, updatedAt: d.updatedAt })),
        memberWikis: memberWikis.map((m) => ({ wikiKey: m.wikiKey, title: m.title, updatedAt: m.updatedAt })),
        l0Total: Number(l0Stat?.cnt) || 0,
        watermark: wm,
        formatted: lines.join('\n'),
    };
}
