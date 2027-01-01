import { publicKnowledgeFilter } from './sleep-knowledge.js';
import { createHash } from 'node:crypto';
import { getAffectionBeijingDate } from '../affection-system.js';
import { tokenizeMultilingual } from '../bm25-search.js';
import { buildFactHooks } from '../cat-memory-v20.js';
import { blockedProfileText, memoryTextDigest } from '../memory/erasure-guards.js';
import { extractBigramsAndWords, extractInterestTagsFromTexts, isCleanTagToken, jaccardBigramSets, } from '../memory/text-and-member-heuristics.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
export const HABIT_CORRECTION_CUE = /(?:别再|不要再|不许再|别这么|不要这么|别提|不要提|别聊|不要聊)/u;
export function shortHabitEnding(text) {
    return /^\p{Script=Han}{2,6}([咯喽啦哒])[！!。~～]*$/u.exec(String(text ?? '').trim())?.[1] || '';
}
export function blocksHabitCandidate(text, theme) {
    const value = String(text || '');
    return (HABIT_CORRECTION_CUE.test(value) &&
        (/(?:这么|这样|那样)叫我/u.test(value) ||
            (Boolean(theme) && value.toLowerCase().includes(String(theme).toLowerCase()))));
}
function mergeSimilarFacts(ports) {
    const { db } = ports;
    let mergedFacts = 0;
    // 阶段 1：合并同一 scope + visibility 下高相似度重复事实
    const scopes = db
        .prepareCached(`SELECT DISTINCT scope FROM memory_facts WHERE archived = 0`)
        .all()
        .map((r) => r.scope);
    for (const sc of scopes) {
        const rows = db
            .prepareCached(`
          SELECT * FROM memory_facts WHERE scope = ? AND archived = 0
          ORDER BY importance DESC, hits DESC, updated_at DESC
        `)
            .all(sc);
        const keptBuckets = new Map();
        for (const r of rows) {
            if (Number(r.no_inject) === 1 || r.kind === 'episodic')
                continue;
            const bKey = `${r.visibility || 'public'}\0${String(r.owner_uid || '').trim()}`;
            let bucket = keptBuckets.get(bKey);
            if (!bucket) {
                bucket = [];
                keptBuckets.set(bKey, bucket);
            }
            const rBigrams = extractBigramsAndWords(r.content);
            const dupEntry = bucket.find((k) => jaccardBigramSets(k.bigrams, rBigrams, 0.78) >= 0.78);
            if (dupEntry) {
                const dup = dupEntry.row;
                db.prepareCached(`
              UPDATE memory_facts
              SET hits = hits + ?,
                  intrinsic_weight = MAX(COALESCE(intrinsic_weight, 0), importance, COALESCE(?, 0)),
                  first_era = MAX(COALESCE(first_era, 0), ?),
                  created_at = CASE WHEN created_at > 0 AND ? > 0 THEN MIN(created_at, ?) ELSE MAX(created_at, ?) END,
                  updated_at = MAX(updated_at, ?)
              WHERE id = ?
            `).run(r.hits, Number(r.intrinsic_weight) || Number(r.importance) || 0, Number(r.first_era) || 0, r.created_at, r.created_at, r.created_at, r.updated_at, dup.id);
                db.prepareCached(`DELETE FROM memory_facts WHERE id = ?`).run(r.id);
                try {
                    db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id = ?`).run(r.id);
                }
                catch (error) {
                    recordOperationFailure('memory.consolidation', 'deleteEmbedding', error);
                }
                mergedFacts += 1;
            }
            else {
                bucket.push({ row: r, bigrams: rBigrams });
            }
        }
    }
    return mergedFacts;
}
function collectHabitEvidence(ports, nowMs) {
    const { db } = ports;
    // 人物・会话限定的待审核习惯。仅接受确实有三天原话支持的经历；
    // 老数据缺失原话/日期/入站来源时不猜，不改既有习惯。
    const episodicCutoff = nowMs - 7 * 86_400_000;
    const oldEpisodics = db
        .prepareCached(`
        SELECT * FROM memory_facts
        WHERE archived = 0 AND kind = 'episodic' AND COALESCE(rolled_into, 0) = 0
          AND COALESCE(superseded_by, 0) = 0 AND importance <= 3 AND COALESCE(no_inject, 0) = 0
          AND owner_uid <> '' AND event_date <> '' AND quote <> '' AND created_at <= ?
        ORDER BY created_at DESC, id DESC LIMIT 200
      `)
        .all(episodicCutoff);
    if (oldEpisodics.length < 3)
        return null;
    const buckets = new Map();
    const findEvidence = db.prepareCached(`
          SELECT id, text, created_at FROM raw_events
          WHERE scope = ? AND user_id = ? AND is_self = 0 AND habit_evidence = 1
            AND created_at >= ? AND created_at < ?
          ORDER BY id DESC LIMIT 250
        `);
    const findCorrections = db.prepareCached(`
          SELECT text FROM raw_events
          WHERE scope = ? AND user_id = ? AND is_self = 0 AND habit_evidence = 1 AND created_at <= ?
            AND (text LIKE '%别再%' OR text LIKE '%不要再%' OR text LIKE '%不许再%' OR text LIKE '%别这么%' OR text LIKE '%不要这么%'
              OR text LIKE '%别提%' OR text LIKE '%不要提%' OR text LIKE '%别聊%' OR text LIKE '%不要聊%')
          ORDER BY id DESC LIMIT 201
        `);
    const existingCandidate = db.prepareCached(`
          SELECT 1 FROM memory_facts
          WHERE scope = ? AND owner_uid = ? AND visibility = ? AND fact_key = ? LIMIT 1
        `);
    const linkEvidence = db.prepareCached('UPDATE memory_facts SET rolled_into = ? WHERE id = ?');
    const normalizeQuote = (value) => String(value || '')
        .trim()
        .replace(/\s+/g, ' ');
    const unattributedCue = /[「」『』“”"`]|\[CQ:|(?:转发|引用|原话|他说|她说|机器人说|猫猫说)/iu;
    for (const ep of oldEpisodics) {
        const match = /^(?:(?:qq|wechat):)?(group|private):(\d{1,24})$/.exec(ep.scope);
        const owner = String(ep.owner_uid || '');
        if (!match || !/^\d{1,24}$/.test(owner))
            continue;
        const priv = match[1] === 'private';
        if (priv ? ep.visibility !== 'dm' || match[2] !== owner : ep.visibility !== 'public')
            continue;
        const date = ep.event_date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
            continue;
        const start = Date.parse(`${date}T00:00:00+08:00`);
        if (!Number.isFinite(start) ||
            start <= 0 ||
            getAffectionBeijingDate(start) !== date ||
            start > episodicCutoff)
            continue;
        const quote = normalizeQuote(ep.quote);
        if (quote.length < 3 || unattributedCue.test(quote) || HABIT_CORRECTION_CUE.test(quote))
            continue;
        const raw = findEvidence
            .all(ep.scope, owner, start, Math.min(start + 86_400_000, episodicCutoff + 1))
            .find((e) => normalizeQuote(e.text) === quote && Number(e.created_at) <= Number(ep.created_at));
        if (!raw)
            continue;
        const key = JSON.stringify([ep.scope, ep.visibility, owner]);
        if (!buckets.has(key))
            buckets.set(key, []);
        buckets.get(key).push({ ep, date, quote, eventId: raw.id });
    }
    return { buckets, findCorrections, existingCandidate, linkEvidence };
}
function rollUpHabits(ports, nowMs) {
    const { stmtInsertFact, upsertMemoryFactSegFts, writeAudit } = ports;
    const evidenceSet = collectHabitEvidence(ports, nowMs);
    if (!evidenceSet)
        return 0;
    const { buckets, findCorrections, existingCandidate, linkEvidence } = evidenceSet;
    let habitsRolledUp = 0;
    for (const rows of buckets.values()) {
        if (rows.length < 3)
            continue;
        const first = rows[0].ep;
        const corrections = findCorrections.all(first.scope, first.owner_uid, nowMs);
        // Do not overrule an existing boundary if the bounded scan is incomplete.
        if (corrections.length >= 201)
            continue;
        const tokenToRows = new Map();
        for (const row of rows) {
            const toks = [
                ...new Set(tokenizeMultilingual(row.ep.content).filter((t) => isCleanTagToken(t) && t.length >= 2 && row.quote.toLowerCase().includes(t.toLowerCase()))),
            ];
            const ending = shortHabitEnding(row.quote);
            if (ending)
                toks.push(ending);
            for (const tk of toks) {
                if (!tokenToRows.has(tk))
                    tokenToRows.set(tk, []);
                tokenToRows.get(tk).push(row);
            }
        }
        const sortedThemes = [...tokenToRows.entries()].sort((a, b) => b[1].length - a[1].length || b[0].length - a[0].length);
        const consumedIds = new Set();
        for (const [theme, list] of sortedThemes) {
            if (corrections.some(({ text }) => blocksHabitCandidate(text, theme)))
                continue;
            const uniqueDays = new Set();
            const uniqueEvents = new Set();
            const evidence = [];
            for (const row of list) {
                if (consumedIds.has(row.ep.id) || uniqueDays.has(row.date) || uniqueEvents.has(row.eventId))
                    continue;
                uniqueDays.add(row.date);
                uniqueEvents.add(row.eventId);
                evidence.push(row);
            }
            if (evidence.length < 3)
                continue;
            const isEnding = theme.length === 1;
            if (isEnding &&
                new Set(evidence.map((r) => r.quote.replace(/[！!。~～]+$/u, '').slice(0, -1))).size < 3)
                continue;
            const key = `habit-candidate.${createHash('sha256').update(theme.toLowerCase()).digest('hex').slice(0, 24)}`;
            // Existing/archive entries act as a dismissal marker. Keep source
            // episodes available for ordinary recall rather than hiding them.
            if (existingCandidate.get(first.scope, first.owner_uid, first.visibility, key))
                continue;
            const dates = [...uniqueDays].sort();
            const habitContent = `候选习惯：该会话本人在 ${dates.length} 个不同日期${isEnding ? '短句末尾使用' : '提到'}「${theme}」（${dates[0]} 至 ${dates.at(-1)}），待核对。`.slice(0, 180);
            const habitHooks = buildFactHooks(habitContent);
            const insHabit = stmtInsertFact.run(first.scope, 'habit', '候选习惯', key, '', first.owner_uid, first.visibility, 1, 0, habitContent, habitHooks, '', 3, 3, 0, nowMs, nowMs);
            const habitId = Number(insHabit.lastInsertRowid);
            upsertMemoryFactSegFts(habitId, habitContent, key, habitHooks);
            for (const { ep } of evidence) {
                linkEvidence.run(habitId, ep.id);
                consumedIds.add(ep.id);
            }
            writeAudit('habit_candidate', 'fact', first.scope, String(habitId), `跨 ${dates.length} 天；源经历 #${evidence.map(({ ep }) => ep.id).join(', #')}`, nowMs);
            habitsRolledUp += 1;
        }
    }
    return habitsRolledUp;
}
function decayFacts(ports, nowMs, backfill) {
    const { syncOwnerFirstEraFactsInTx, db } = ports;
    // 阶段 2：初遇 30 天主人记忆保护对齐 + 双权重解耦时间衰减（保留 intrinsic_weight 供回想解冻）+ 30 天低价值噪音清理
    syncOwnerFirstEraFactsInTx();
    // Restore catalogues without ageing historical rows on the import itself.
    // Keep the original timestamps. The next scheduled pass uses normal retention.
    if (backfill)
        return { decayedFacts: 0, prunedFacts: 0 };
    const decayCutoff = nowMs - 21 * 24 * 60 * 60 * 1000;
    const decRes = db
        .prepareCached(`
        UPDATE memory_facts
        SET intrinsic_weight = CASE WHEN COALESCE(intrinsic_weight, 0) > 0 THEN intrinsic_weight ELSE importance END,
            importance = importance - 1
        WHERE importance BETWEEN 3 AND 4 AND hits <= 1 AND updated_at < ?
          AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND COALESCE(first_era, 0) = 0
      `)
        .run(decayCutoff);
    const decayedFacts = Number(decRes.changes) || 0;
    const staleCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
    const delRes = db
        .prepareCached(`
        DELETE FROM memory_facts
        WHERE importance <= 2 AND COALESCE(intrinsic_weight, 0) < 4 AND hits <= 1 AND updated_at < ?
          AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND COALESCE(first_era, 0) = 0
      `)
        .run(staleCutoff);
    const prunedFacts = Number(delRes.changes) || 0;
    try {
        db.prepareCached(`DELETE FROM memory_conflicts WHERE left_fact_id NOT IN (SELECT id FROM memory_facts) OR right_fact_id NOT IN (SELECT id FROM memory_facts)`).run();
    }
    catch (error) {
        recordOperationFailure('memory.consolidation', 'pruneConflicts', error);
    }
    return { decayedFacts, prunedFacts };
}
function resolveConflicts(ports, nowMs) {
    const { db, markHasSupersededFacts } = ports;
    let resolvedConflicts = 0;
    // 阶段 3：陈旧挂起冲突自动消解（新事实比旧事实晚 >=7 天且重要性不低于旧事实，自动采纳新事实并记录 superseded_by）
    const pendingConflicts = db
        .prepareCached(`
        SELECT c.id, c.scope, c.left_fact_id, c.right_fact_id,
               l.importance AS l_imp, l.hits AS l_hits, l.updated_at AS l_ts,
               r.importance AS r_imp, r.hits AS r_hits, r.updated_at AS r_ts
        FROM memory_conflicts c
        JOIN memory_facts l ON l.id = c.left_fact_id
        JOIN memory_facts r ON r.id = c.right_fact_id
        WHERE c.status = 'pending' AND l.archived = 0 AND r.archived = 0
          AND ${publicKnowledgeFilter('l', false)} AND ${publicKnowledgeFilter('r', false)}
        LIMIT 50
      `)
        .all();
    const MIN_SUPERSEDE_GAP_MS = 7 * 24 * 60 * 60 * 1000;
    for (const cf of pendingConflicts) {
        const rNewer = Number(cf.r_ts) - Number(cf.l_ts) >= MIN_SUPERSEDE_GAP_MS && Number(cf.r_imp) >= Number(cf.l_imp);
        const lNewer = Number(cf.l_ts) - Number(cf.r_ts) >= MIN_SUPERSEDE_GAP_MS && Number(cf.l_imp) >= Number(cf.r_imp);
        if (rNewer || lNewer) {
            const dropId = rNewer ? cf.left_fact_id : cf.right_fact_id;
            const keepId = rNewer ? cf.right_fact_id : cf.left_fact_id;
            const resLabel = rNewer ? 'auto_keep_right' : 'auto_keep_left';
            db.prepareCached(`UPDATE memory_facts SET archived = 1, superseded_by = ?, updated_at = ? WHERE id = ?`).run(keepId, nowMs, dropId);
            db.prepareCached(`UPDATE memory_conflicts SET status = ?, resolved_at = ? WHERE id = ?`).run(resLabel, nowMs, cf.id);
            markHasSupersededFacts();
            resolvedConflicts += 1;
        }
    }
    return resolvedConflicts;
}
function updateInterests(ports, nowMs) {
    const { db, safeParseJsonArray } = ports;
    let updatedProfiles = 0;
    // 根据 L0 最近非自身对话提炼群友高频兴趣标签补充到 L2 画像
    const activeMembers = db
        .prepareCached(`
        SELECT DISTINCT group_id, user_id FROM raw_events
        WHERE is_self = 0 AND group_id <> '' AND user_id <> ''
        ORDER BY created_at DESC LIMIT 80
      `)
        .all();
    for (const pair of activeMembers) {
        const msgs = db
            .prepareCached(`
          SELECT text FROM raw_events WHERE group_id = ? AND user_id = ? AND is_self = 0
          ORDER BY created_at DESC LIMIT 60
        `)
            .all(pair.group_id, pair.user_id)
            .map((m) => m.text);
        const tags = extractInterestTagsFromTexts(msgs, 5);
        const cur = db
            .prepareCached(`SELECT nickname, tags_json, aliases_json FROM member_profiles WHERE group_id = ? AND user_id = ?`)
            .get(pair.group_id, pair.user_id);
        if (cur) {
            const cleanOld = safeParseJsonArray(cur.tags_json, 8).filter((t) => isCleanTagToken(t));
            const blocked = blockedProfileText(db, pair.group_id, pair.user_id, 'tag');
            const mergedTags = [
                ...new Set([...cleanOld, ...tags.filter((t) => !blocked.has(memoryTextDigest(t)))]),
            ].slice(0, 6);
            if (JSON.stringify(mergedTags) !== (cur.tags_json || '[]')) {
                db.prepareCached(`UPDATE member_profiles SET tags_json = ?, updated_at = ? WHERE group_id = ? AND user_id = ?`).run(JSON.stringify(mergedTags), nowMs, pair.group_id, pair.user_id);
                updatedProfiles += 1;
            }
        }
    }
    return updatedProfiles;
}
function trimEvents(ports, maxRawEvents) {
    const { db } = ports;
    let trimmedEvents = 0;
    // 裁剪过旧的 L0 原始流：私聊保留独立保底配额（不被高流量水群冲掉），并对未消化的 memory_watermarks 提供水位线保护
    const cntRow = db.prepareCached(`SELECT COUNT(*) AS cnt FROM raw_events`).get();
    const total = Number(cntRow?.cnt) || 0;
    const keepLimit = Math.max(200, Number(maxRawEvents) || 3000);
    if (total > keepLimit) {
        const cutoffRow = db
            .prepareCached(`
          SELECT id FROM raw_events ORDER BY id DESC LIMIT 1 OFFSET ?
        `)
            .get(keepLimit - 1);
        if (cutoffRow?.id) {
            const safeCutoffId = Number(cutoffRow.id);
            const hardOverflowLimit = keepLimit * 2;
            if (safeCutoffId > 0) {
                // 按 scope 独立水位线保护 + 私聊 35% 独立保底窗口，避免单群死水游标拖死全库裁剪或水群冲掉私聊
                const dmFloor = Math.max(100, Math.floor(keepLimit * 0.35));
                const dmCutoffRow = db
                    .prepareCached(`
              SELECT id FROM raw_events
              WHERE (scope LIKE 'private:%' OR scope LIKE 'qq:private:%' OR scope LIKE 'wechat:private:%')
              ORDER BY id DESC LIMIT 1 OFFSET ?
            `)
                    .get(dmFloor - 1);
                const dmSafeId = dmCutoffRow?.id ? Math.min(safeCutoffId, Number(dmCutoffRow.id)) : 0;
                const wmByScope = new Map();
                if (total <= hardOverflowLimit) {
                    try {
                        const wmRows = db
                            .prepareCached(`SELECT scope, last_event_id FROM memory_watermarks WHERE last_event_id > 0`)
                            .all();
                        for (const wr of wmRows) {
                            if (wr?.scope && Number(wr.last_event_id) > 0)
                                wmByScope.set(String(wr.scope), Number(wr.last_event_id));
                        }
                    }
                    catch (error) {
                        recordOperationFailure('memory.consolidation', 'readWatermarks', error);
                    }
                }
                const distinctScopes = db
                    .prepareCached(`SELECT DISTINCT scope FROM raw_events WHERE id < ?`)
                    .all(safeCutoffId);
                for (const row of distinctScopes) {
                    const scKey = String(row?.scope || '');
                    const isDmSc = /^(?:(?:qq|wechat):)?private:/i.test(scKey);
                    if (isDmSc && dmSafeId <= 0)
                        continue;
                    let scCut = isDmSc ? dmSafeId : safeCutoffId;
                    const scWm = wmByScope.get(scKey) || 0;
                    if (scWm > 0 && scWm < scCut)
                        scCut = scWm;
                    if (scCut > 0) {
                        const rTrim = db
                            .prepareCached(`DELETE FROM raw_events WHERE scope = ? AND id < ?`)
                            .run(scKey, scCut);
                        trimmedEvents += Number(rTrim.changes) || 0;
                    }
                }
            }
        }
    }
    return trimmedEvents;
}
export function createNightlyPass(ports) {
    const { db, isClosed, getEpisodes, log, synthesizeWikiPagesInTx, rebuildWordGraphForScope } = ports;
    /**
     * 夜间 4 阶段记忆巩固引擎（4-Phase Sleep Consolidation）：
     * - 阶段 1 (Deduplicate)：高相似度与同键重复碎片合并累加命中；
     * - 阶段 2 (Decay & Prune)：长周期未触达碎片权重温和衰减 + 30天低权重噪音清理 + L0 裁剪；
     * - 阶段 3 (Conflict Resolve)：对新旧跨度明显、置信权重占优的挂起冲突自动新替旧消解；
     * - 阶段 4 (Wiki Synthesis)：自动汇总沉淀结构化群组/人物/每日纪要 Markdown Wiki 知识页。
     */
    function runSleepConsolidation({ nowMs = Date.now(), maxRawEvents = 8000, backfill = false } = {}) {
        if (isClosed()) {
            return {
                mergedFacts: 0,
                prunedFacts: 0,
                decayedFacts: 0,
                habitsRolledUp: 0,
                resolvedConflicts: 0,
                updatedProfiles: 0,
                wikiPagesUpdated: 0,
                trimmedEvents: 0,
            };
        }
        getEpisodes().consolidate(nowMs);
        let mergedFacts = 0;
        let prunedFacts = 0;
        let decayedFacts = 0;
        let habitsRolledUp = 0;
        let resolvedConflicts = 0;
        let updatedProfiles = 0;
        let wikiPagesUpdated = 0;
        let trimmedEvents = 0;
        db.exec('BEGIN IMMEDIATE');
        try {
            mergedFacts = mergeSimilarFacts(ports);
            habitsRolledUp = rollUpHabits(ports, nowMs);
            ({ decayedFacts, prunedFacts } = decayFacts(ports, nowMs, backfill));
            resolvedConflicts = resolveConflicts(ports, nowMs);
            updatedProfiles = updateInterests(ports, nowMs);
            // 阶段 4：自动汇总生成人物 / 群组 / 日记结构化 Markdown Wiki 知识页
            wikiPagesUpdated = synthesizeWikiPagesInTx(nowMs, 40);
            trimmedEvents = trimEvents(ports, maxRawEvents);
            db.prepareCached(`
        INSERT INTO sleep_runs(ran_at, merged_facts, pruned_facts, updated_profiles, trimmed_events)
        VALUES (?, ?, ?, ?, ?)
      `).run(nowMs, mergedFacts, prunedFacts, updatedProfiles, trimmedEvents);
            try {
                db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id NOT IN (SELECT id FROM memory_facts)`).run();
            }
            catch (error) {
                recordOperationFailure('memory.consolidation', 'pruneEmbeddings', error);
            }
            db.exec('COMMIT');
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (error) {
                recordOperationFailure('memory.consolidation', 'rollback', error);
            }
            throw err;
        }
        let wordGraphsUpdated = 0;
        try {
            const wgScopes = db
                .prepareCached(`
        SELECT scope, COUNT(*) AS cnt FROM raw_events
        WHERE is_self = 0 AND scope <> ''
        GROUP BY scope HAVING cnt >= 6
        ORDER BY MAX(created_at) DESC LIMIT 8
      `)
                .all();
            for (const row of wgScopes) {
                rebuildWordGraphForScope(row.scope, { nowMs });
                wordGraphsUpdated += 1;
            }
        }
        catch (error) {
            recordOperationFailure('memory.consolidation', 'rebuildWordGraph', error);
        }
        log(`[memory-sqlite] 夜间 4 阶段 Sleep 整理完成: 合并=${mergedFacts}, 归纳习惯=${habitsRolledUp}, 衰减=${decayedFacts}, 清理=${prunedFacts}, 消解冲突=${resolvedConflicts}, 画像=${updatedProfiles}, Wiki=${wikiPagesUpdated}, 词图=${wordGraphsUpdated}, 裁剪L0=${trimmedEvents}`);
        return {
            ranAt: nowMs,
            mergedFacts,
            prunedFacts,
            decayedFacts,
            habitsRolledUp,
            resolvedConflicts,
            updatedProfiles,
            wikiPagesUpdated,
            wordGraphsUpdated,
            trimmedEvents,
        };
    }
    return runSleepConsolidation;
}
