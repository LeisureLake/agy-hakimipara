import { blockedProfileText, memoryTextDigest } from './erasure-guards.js';
/**
 * 猫的记忆 — 夜间 4 阶段记忆巩固、立体画像异步归纳与积压消化子模块 (src/memory/sleep-consolidation.js)
 *
 * 从 src/memory-sqlite.js 无环拆出，承载：
 * - runSleepConsolidation / runSleepConsolidationAsync（去重、衰减裁剪、冲突新替旧、Wiki 沉淀）；
 * - getMemberAffinity / getMemberDetail / collectMemberContextBundle；
 * - consolidateMember / consolidateMemberAsync / flushBacklog。
 */
import { createHash } from 'node:crypto';
import {
  tokenizeMultilingual,
} from '../bm25-search.js';
import {
  getAffectionBeijingDate,
  resolveActiveEmotionImprint,
  resolveAffectionStage,
  resolveCompositeRelationshipProfile,
  roundAffectionScore,
  roundDimensionScore,
} from '../affection-system.js';
import {
  buildFactHooks,
  groundSleepFact,
  inferFactValence,
} from '../cat-memory-v20.js';
import {
  AUTO_RULE_RELATIONS,
  STOP_TAGS,
  computeMemberBehaviorStats,
  extractInterestTagsFromTexts,
  extractMemberAliasesFromContext,
  extractMemberFactsFromTexts,
  extractNicknameRoots,
  filterEventsWithAntiFeedbackFirewall,
  extractBigramsAndWords,
  jaccardBigram,
  isCleanTagToken,
  jaccardBigramSets,
  normalizeProfileGroupId,
  normalizeProfileUserId,
  sanitizeDisplayName,
  summarizeActiveTimeSlot,
} from './text-and-member-heuristics.js';

export const HABIT_CORRECTION_CUE = /(?:别再|不要再|不许再|别这么|不要这么|别提|不要提|别聊|不要聊)/u;
export function shortHabitEnding(text) {
  return /^\p{Script=Han}{2,6}([咯喽啦哒])[！!。~～]*$/u.exec(String(text ?? '').trim())?.[1] || '';
}
export function blocksHabitCandidate(text, theme) {
  const value = String(text || '');
  return HABIT_CORRECTION_CUE.test(value) && (
    /(?:这么|这样|那样)叫我/u.test(value)
    || (Boolean(theme) && value.toLowerCase().includes(String(theme).toLowerCase()))
  );
}

export function createSleepConsolidationMethods({
  db,
  isClosed,
  markHasSupersededFacts,
  prepareCached,
  isWechatGroupId,
  isPrivateProfileGroupId,
  formatProfileScope,
  getIdentityCluster,
  buildClusterWhereSql,
  isMergedOwner,
  isMergedUser,
  getProfileDeleteEpoch = () => 0,
  pinProfileDeleteEpoch = null,
  unpinProfileDeleteEpoch = () => {},
  safeParseJsonArray,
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
}) {
  /**
   * 夜间 4 阶段记忆巩固引擎（4-Phase Sleep Consolidation）：
   * - 阶段 1 (Deduplicate)：高相似度与同键重复碎片合并累加命中；
   * - 阶段 2 (Decay & Prune)：长周期未触达碎片权重温和衰减 + 30天低权重噪音清理 + L0 裁剪；
   * - 阶段 3 (Conflict Resolve)：对新旧跨度明显、置信权重占优的挂起冲突自动新替旧消解；
   * - 阶段 4 (Wiki Synthesis)：自动汇总沉淀结构化群组/人物/每日纪要 Markdown Wiki 知识页。
   */
  function runSleepConsolidation({ nowMs = Date.now(), maxRawEvents = 8000 } = {}) {
    if (isClosed()) {
      return {
        mergedFacts: 0, prunedFacts: 0, decayedFacts: 0, habitsRolledUp: 0, resolvedConflicts: 0,
        updatedProfiles: 0, wikiPagesUpdated: 0, trimmedEvents: 0,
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
      // 阶段 1：合并同一 scope + visibility 下高相似度重复事实
      const scopes = db.prepareCached(`SELECT DISTINCT scope FROM memory_facts WHERE archived = 0`).all().map((r) => r.scope);
      for (const sc of scopes) {
        const rows = db.prepareCached(`
          SELECT * FROM memory_facts WHERE scope = ? AND archived = 0
          ORDER BY importance DESC, hits DESC, updated_at DESC
        `).all(sc);
        const keptBuckets = new Map();
        for (const r of rows) {
          if (Number(r.no_inject) === 1 || r.kind === 'episodic') continue;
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
            try { db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id = ?`).run(r.id); } catch {}
            mergedFacts += 1;
          } else {
            bucket.push({ row: r, bigrams: rBigrams });
          }
        }
      }

      // 人物・会话限定的待审核习惯。仅接受确实有三天原话支持的经历；
      // 老数据缺失原话/日期/入站来源时不猜，不改既有习惯。
      const episodicCutoff = nowMs - 7 * 86_400_000;
      const oldEpisodics = db.prepareCached(`
        SELECT * FROM memory_facts
        WHERE archived = 0 AND kind = 'episodic' AND COALESCE(rolled_into, 0) = 0
          AND COALESCE(superseded_by, 0) = 0 AND importance <= 3 AND COALESCE(no_inject, 0) = 0
          AND owner_uid <> '' AND event_date <> '' AND quote <> '' AND created_at <= ?
        ORDER BY created_at DESC, id DESC LIMIT 200
      `).all(episodicCutoff);
      if (oldEpisodics.length >= 3) {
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
        const normalizeQuote = (value) => String(value || '').trim().replace(/\s+/g, ' ');
        const unattributedCue = /[「」『』“”"`]|\[CQ:|(?:转发|引用|原话|他说|她说|机器人说|猫猫说)/iu;
        for (const ep of oldEpisodics) {
          const match = /^(?:(?:qq|wechat):)?(group|private):(\d{1,24})$/.exec(ep.scope);
          const owner = String(ep.owner_uid || '');
          if (!match || !/^\d{1,24}$/.test(owner)) continue;
          const priv = match[1] === 'private';
          if (priv ? ep.visibility !== 'dm' || match[2] !== owner : ep.visibility !== 'public') continue;
          const date = ep.event_date;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
          const start = Date.parse(`${date}T00:00:00+08:00`);
          if (!Number.isFinite(start) || start <= 0 || getAffectionBeijingDate(start) !== date || start > episodicCutoff) continue;
          const quote = normalizeQuote(ep.quote);
          if (quote.length < 3 || unattributedCue.test(quote) || HABIT_CORRECTION_CUE.test(quote)) continue;
          const raw = findEvidence.all(ep.scope, owner, start, Math.min(start + 86_400_000, episodicCutoff + 1))
            .find((e) => normalizeQuote(e.text) === quote && Number(e.created_at) <= Number(ep.created_at));
          if (!raw) continue;
          const key = JSON.stringify([ep.scope, ep.visibility, owner]);
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push({ ep, date, quote, eventId: raw.id });
        }
        for (const rows of buckets.values()) {
          if (rows.length < 3) continue;
          const first = rows[0].ep;
          const corrections = findCorrections.all(first.scope, first.owner_uid, nowMs);
          // Do not overrule an existing boundary if the bounded scan is incomplete.
          if (corrections.length >= 201) continue;
          const tokenToRows = new Map();
          for (const row of rows) {
            const toks = [...new Set(tokenizeMultilingual(row.ep.content)
              .filter((t) => isCleanTagToken(t) && t.length >= 2 && row.quote.toLowerCase().includes(t.toLowerCase())))];
            const ending = shortHabitEnding(row.quote);
            if (ending) toks.push(ending);
            for (const tk of toks) {
              if (!tokenToRows.has(tk)) tokenToRows.set(tk, []);
              tokenToRows.get(tk).push(row);
            }
          }
          const sortedThemes = [...tokenToRows.entries()]
            .sort((a, b) => b[1].length - a[1].length || b[0].length - a[0].length);
          const consumedIds = new Set();
          for (const [theme, list] of sortedThemes) {
            if (corrections.some(({ text }) => blocksHabitCandidate(text, theme))) continue;
            const uniqueDays = new Set();
            const uniqueEvents = new Set();
            const evidence = [];
            for (const row of list) {
              if (consumedIds.has(row.ep.id) || uniqueDays.has(row.date) || uniqueEvents.has(row.eventId)) continue;
              uniqueDays.add(row.date);
              uniqueEvents.add(row.eventId);
              evidence.push(row);
            }
            if (evidence.length < 3) continue;
            const isEnding = theme.length === 1;
            if (isEnding && new Set(evidence.map(r => r.quote.replace(/[！!。~～]+$/u, '').slice(0, -1))).size < 3) continue;
            const key = `habit-candidate.${createHash('sha256').update(theme.toLowerCase()).digest('hex').slice(0, 24)}`;
            // Existing/archive entries act as a dismissal marker. Keep source
            // episodes available for ordinary recall rather than hiding them.
            if (existingCandidate.get(first.scope, first.owner_uid, first.visibility, key)) continue;
            const dates = [...uniqueDays].sort();
            const habitContent = `候选习惯：该会话本人在 ${dates.length} 个不同日期${isEnding ? '短句末尾使用' : '提到'}「${theme}」（${dates[0]} 至 ${dates.at(-1)}），待核对。`.slice(0, 180);
            const habitHooks = buildFactHooks(habitContent);
            const insHabit = stmtInsertFact.run(
              first.scope, 'habit', '候选习惯', key, '', first.owner_uid, first.visibility, 1, 0,
              habitContent, habitHooks, '', 3, 3, 0, nowMs, nowMs,
            );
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
      }

      // 阶段 2：初遇 30 天主人记忆保护对齐 + 双权重解耦时间衰减（保留 intrinsic_weight 供回想解冻）+ 30 天低价值噪音清理
      syncOwnerFirstEraFactsInTx();
      const decayCutoff = nowMs - 21 * 24 * 60 * 60 * 1000;
      const decRes = db.prepareCached(`
        UPDATE memory_facts
        SET intrinsic_weight = CASE WHEN COALESCE(intrinsic_weight, 0) > 0 THEN intrinsic_weight ELSE importance END,
            importance = importance - 1
        WHERE importance BETWEEN 3 AND 4 AND hits <= 1 AND updated_at < ?
          AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND COALESCE(first_era, 0) = 0
      `).run(decayCutoff);
      decayedFacts += Number(decRes.changes) || 0;

      const staleCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
      const delRes = db.prepareCached(`
        DELETE FROM memory_facts
        WHERE importance <= 2 AND COALESCE(intrinsic_weight, 0) < 4 AND hits <= 1 AND updated_at < ?
          AND archived = 0 AND COALESCE(no_inject, 0) = 0 AND COALESCE(first_era, 0) = 0
      `).run(staleCutoff);
      prunedFacts += Number(delRes.changes) || 0;

      try {
        db.prepareCached(`DELETE FROM memory_conflicts WHERE left_fact_id NOT IN (SELECT id FROM memory_facts) OR right_fact_id NOT IN (SELECT id FROM memory_facts)`).run();
      } catch {}

      // 阶段 3：陈旧挂起冲突自动消解（新事实比旧事实晚 >=7 天且重要性不低于旧事实，自动采纳新事实并记录 superseded_by）
      const pendingConflicts = db.prepareCached(`
        SELECT c.id, c.scope, c.left_fact_id, c.right_fact_id,
               l.importance AS l_imp, l.hits AS l_hits, l.updated_at AS l_ts,
               r.importance AS r_imp, r.hits AS r_hits, r.updated_at AS r_ts
        FROM memory_conflicts c
        JOIN memory_facts l ON l.id = c.left_fact_id
        JOIN memory_facts r ON r.id = c.right_fact_id
        WHERE c.status = 'pending' AND l.archived = 0 AND r.archived = 0
        LIMIT 50
      `).all();
      const MIN_SUPERSEDE_GAP_MS = 7 * 24 * 60 * 60 * 1000;
      for (const cf of pendingConflicts) {
        const rNewer = (Number(cf.r_ts) - Number(cf.l_ts)) >= MIN_SUPERSEDE_GAP_MS && Number(cf.r_imp) >= Number(cf.l_imp);
        const lNewer = (Number(cf.l_ts) - Number(cf.r_ts)) >= MIN_SUPERSEDE_GAP_MS && Number(cf.l_imp) >= Number(cf.r_imp);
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

      // 根据 L0 最近非自身对话提炼群友高频兴趣标签补充到 L2 画像
      const activeMembers = db.prepareCached(`
        SELECT DISTINCT group_id, user_id FROM raw_events
        WHERE is_self = 0 AND group_id <> '' AND user_id <> ''
        ORDER BY created_at DESC LIMIT 80
      `).all();
      for (const pair of activeMembers) {
        const msgs = db.prepareCached(`
          SELECT text FROM raw_events WHERE group_id = ? AND user_id = ? AND is_self = 0
          ORDER BY created_at DESC LIMIT 60
        `).all(pair.group_id, pair.user_id).map((m) => m.text);
        const tags = extractInterestTagsFromTexts(msgs, 5);
        const cur = db.prepareCached(`SELECT nickname, tags_json, aliases_json FROM member_profiles WHERE group_id = ? AND user_id = ?`).get(pair.group_id, pair.user_id);
        if (cur) {
          const cleanOld = safeParseJsonArray(cur.tags_json, 8).filter((t) => isCleanTagToken(t));
          const blocked = blockedProfileText(db, pair.group_id, pair.user_id, 'tag');
          const mergedTags = [...new Set([...cleanOld, ...tags.filter(t => !blocked.has(memoryTextDigest(t)))])].slice(0, 6);
          if (JSON.stringify(mergedTags) !== (cur.tags_json || '[]')) {
            db.prepareCached(`UPDATE member_profiles SET tags_json = ?, updated_at = ? WHERE group_id = ? AND user_id = ?`)
              .run(JSON.stringify(mergedTags), nowMs, pair.group_id, pair.user_id);
            updatedProfiles += 1;
          }
        }
      }

      // 阶段 4：自动汇总生成人物 / 群组 / 日记结构化 Markdown Wiki 知识页
      wikiPagesUpdated = synthesizeWikiPagesInTx(nowMs, 40);

      // 裁剪过旧的 L0 原始流：私聊保留独立保底配额（不被高流量水群冲掉），并对未消化的 memory_watermarks 提供水位线保护
      const cntRow = db.prepareCached(`SELECT COUNT(*) AS cnt FROM raw_events`).get();
      const total = Number(cntRow?.cnt) || 0;
      const keepLimit = Math.max(200, Number(maxRawEvents) || 3000);
      if (total > keepLimit) {
        const cutoffRow = db.prepareCached(`
          SELECT id FROM raw_events ORDER BY id DESC LIMIT 1 OFFSET ?
        `).get(keepLimit - 1);
        if (cutoffRow?.id) {
          const safeCutoffId = Number(cutoffRow.id);
          const hardOverflowLimit = keepLimit * 2;
          if (safeCutoffId > 0) {
            // 按 scope 独立水位线保护 + 私聊 35% 独立保底窗口，避免单群死水游标拖死全库裁剪或水群冲掉私聊
            const dmFloor = Math.max(100, Math.floor(keepLimit * 0.35));
            const dmCutoffRow = db.prepareCached(`
              SELECT id FROM raw_events
              WHERE (scope LIKE 'private:%' OR scope LIKE 'qq:private:%' OR scope LIKE 'wechat:private:%')
              ORDER BY id DESC LIMIT 1 OFFSET ?
            `).get(dmFloor - 1);
            const dmSafeId = dmCutoffRow?.id ? Math.min(safeCutoffId, Number(dmCutoffRow.id)) : 0;
            const wmByScope = new Map();
            if (total <= hardOverflowLimit) {
              try {
                const wmRows = db.prepareCached(`SELECT scope, last_event_id FROM memory_watermarks WHERE last_event_id > 0`).all();
                for (const wr of wmRows) {
                  if (wr?.scope && Number(wr.last_event_id) > 0) wmByScope.set(String(wr.scope), Number(wr.last_event_id));
                }
              } catch {}
            }
            const distinctScopes = db.prepareCached(`SELECT DISTINCT scope FROM raw_events WHERE id < ?`).all(safeCutoffId);
            for (const row of distinctScopes) {
              const scKey = String(row?.scope || '');
              const isDmSc = /^(?:(?:qq|wechat):)?private:/i.test(scKey);
              if (isDmSc && dmSafeId <= 0) continue;
              let scCut = isDmSc ? dmSafeId : safeCutoffId;
              const scWm = wmByScope.get(scKey) || 0;
              if (scWm > 0 && scWm < scCut) scCut = scWm;
              if (scCut > 0) {
                const rTrim = db.prepareCached(`DELETE FROM raw_events WHERE scope = ? AND id < ?`).run(scKey, scCut);
                trimmedEvents += Number(rTrim.changes) || 0;
              }
            }
          }
        }
      }

      db.prepareCached(`
        INSERT INTO sleep_runs(ran_at, merged_facts, pruned_facts, updated_profiles, trimmed_events)
        VALUES (?, ?, ?, ?, ?)
      `).run(nowMs, mergedFacts, prunedFacts, updatedProfiles, trimmedEvents);

      try {
        db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id NOT IN (SELECT id FROM memory_facts)`).run();
      } catch {}

      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }

    let wordGraphsUpdated = 0;
    try {
      const wgScopes = db.prepareCached(`
        SELECT scope, COUNT(*) AS cnt FROM raw_events
        WHERE is_self = 0 AND scope <> ''
        GROUP BY scope HAVING cnt >= 6
        ORDER BY MAX(created_at) DESC LIMIT 8
      `).all();
      for (const row of wgScopes) {
        rebuildWordGraphForScope(row.scope, { nowMs });
        wordGraphsUpdated += 1;
      }
    } catch {}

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

  async function runSleepConsolidationAsync({
    nowMs = Date.now(),
    maxRawEvents = 8000,
    llmConsolidate = null,
    embedFn = null,
    embedModel = '',
    maxScopes = 4,
    batchSize = 45,
    maxBatchesPerScope = 2,
    offThreadSanitizeFn = null,
  } = {}) {
    const base = runSleepConsolidation({ nowMs, maxRawEvents });
    if (isClosed()) {
      return {
        ...base,
        llmFactsAdded: 0,
        llmScopesProcessed: 0,
        watermarkBatchesAdvanced: 0,
        diariesUpdated: 0,
        embeddingsSynced: 0,
        dlqEnqueued: 0,
        firewallDropped: 0,
        groundingDropped: 0,
      };
    }

    let llmFactsAdded = 0;
    let llmScopesProcessed = 0;
    let watermarkBatchesAdvanced = 0;
    let diariesUpdated = 0;
    let dlqEnqueued = 0;
    let firewallDropped = 0;
    let groundingDropped = 0;

    if (typeof llmConsolidate === 'function') {
      const firstRunWindowMs = nowMs - 7 * 24 * 60 * 60 * 1000;
      const scopeCap = Math.min(10, Math.max(1, Math.round(Number(maxScopes) || 4)));
      const sliceLimit = Math.min(120, Math.max(15, Math.round(Number(batchSize) || 60)));
      const batchCap = Math.min(5, Math.max(1, Math.round(Number(maxBatchesPerScope) || 2)));

      const candidateScopes = db.prepareCached(`
        SELECT r.scope,
               COALESCE(w.last_event_id, 0) AS wm_id,
               COUNT(*) AS pending_cnt
        FROM raw_events r
        LEFT JOIN memory_watermarks w ON w.scope = r.scope
        WHERE r.is_self = 0
          AND r.id > COALESCE(w.last_event_id, 0)
          AND (COALESCE(w.last_event_id, 0) > 0 OR r.created_at >= ?)
          AND (
            r.scope LIKE 'group:%' OR r.scope LIKE 'private:%'
            OR r.scope LIKE 'qq:group:%' OR r.scope LIKE 'qq:private:%'
            OR r.scope LIKE 'wechat:group:%' OR r.scope LIKE 'wechat:private:%'
          )
        GROUP BY r.scope
        HAVING pending_cnt >= 4
        ORDER BY pending_cnt DESC
        LIMIT ?
      `).all(firstRunWindowMs, scopeCap);

      for (const row of candidateScopes) {
        const sc = String(row.scope || '').trim();
        if (!sc) continue;
        let cursorId = Math.max(Number(row.wm_id) || 0, getWatermark(sc)?.lastEventId || 0);
        if (cursorId <= 0) {
          const anchor = db.prepareCached(`
            SELECT id FROM raw_events
            WHERE scope = ? AND created_at >= ?
            ORDER BY id DESC LIMIT 1 OFFSET 239
          `).get(sc, firstRunWindowMs);
          if (anchor?.id) cursorId = Math.max(0, Number(anchor.id) - 1);
        }

        let scopeProcessed = false;
        for (let bIdx = 0; bIdx < batchCap; bIdx += 1) {
          const rawEvents = db.prepareCached(`
            SELECT id, user_id AS userId, nickname, text, is_self AS isSelf, created_at AS createdAt
            FROM raw_events
            WHERE scope = ? AND id > ? AND (? > 0 OR created_at >= ?)
            ORDER BY id ASC
            LIMIT ?
          `).all(sc, cursorId, cursorId, firstRunWindowMs, sliceLimit);

          if (!rawEvents.length) break;
          const nonSelfInSlice = rawEvents.filter((e) => !e.isSelf).length;
          // A long run of self messages must not permanently block later human messages.
          if (nonSelfInSlice < (bIdx === 0 ? 4 : 3) && rawEvents.length < sliceLimit) break;

          const maxEventId = Number(rawEvents[rawEvents.length - 1].id) || 0;
          const maxEventTs = Number(rawEvents[rawEvents.length - 1].createdAt) || nowMs;

          let events = [];
          if (typeof offThreadSanitizeFn === 'function') {
            try {
              const off = await offThreadSanitizeFn(rawEvents);
              events = Array.isArray(off?.events) ? off.events : [];
              firewallDropped += Number(off?.strippedSelfSpeculation) || 0;
            } catch {
              const fw = filterEventsWithAntiFeedbackFirewall(rawEvents);
              events = fw.events;
              firewallDropped += fw.droppedBotMessages;
            }
          } else {
            const fw = filterEventsWithAntiFeedbackFirewall(rawEvents);
            events = fw.events;
            firewallDropped += fw.droppedBotMessages;
          }
          if (!events.some((e) => !e.isSelf)) {
            setWatermark(sc, { lastEventId: maxEventId, lastEventTs: maxEventTs, nowMs });
            cursorId = maxEventId;
            continue;
          }

          // An erase operation can invalidate the L0 batch while the model is
          // running. Retry from the unchanged watermark rather than restoring deleted data.
          const sourceIds = rawEvents.map(e => e.id);
          const stillExists = () => Number(db.prepareCached(`SELECT COUNT(*) AS c FROM raw_events WHERE id IN (${sourceIds.map(() => '?').join(',')})`).get(...sourceIds)?.c) === sourceIds.length;
          try {
            if (!stillExists()) break;
            const out = await llmConsolidate({ scope: sc, events });
            if (!stillExists()) break;
            if (!scopeProcessed) {
              llmScopesProcessed += 1;
              scopeProcessed = true;
            }
            const privM = /^(?:(?:qq|wechat):)?private:(\d+)/i.exec(sc);
            const isPriv = Boolean(privM);
            const ownerUid = privM ? privM[1] : '';
            const batchFacts = [];
            for (const f of (Array.isArray(out?.facts) ? out.facts : [])) {
              const gCheck = groundSleepFact(f?.content, events);
              if (!gCheck.ok) {
                groundingDropped += 1;
                writeAudit('ground_reject', 'fact', sc, '', `${gCheck.reason}: ${String(f?.content || '').slice(0, 72)}`, nowMs);
                continue;
              }
              const added = addFact({
                scope: sc,
                kind: 'llm_sleep',
                source: 'sleep_llm',
                category: f.category || '其他',
                factKey: f.factKey || '',
                ownerUid: f.ownerUid || ownerUid,
                visibility: isPriv ? 'dm' : 'public',
                content: f.content,
                hooks: f.hooks,
                quote: gCheck.quote,
                importance: f.importance || 3,
                nowMs,
              });
              if (added.ok && !added.merged) llmFactsAdded += 1;
              if (added.ok && f.content) batchFacts.push(f);
            }
            if (!isPriv && out?.summary) {
              saveGroupMemory({ scope: sc, summary: out.summary, nowMs });
            }

            if (out?.summary || batchFacts.length > 0) {
              const diaryDate = getAffectionBeijingDate(maxEventTs || nowMs);
              const diaryKey = `diary:${sc}:${diaryDate}`;
              const prevDiary = getWikiPage(diaryKey);
              const sectionLines = [
                `<!-- llm-diary -->`,
                `# ${diaryDate} · ${isPriv ? '私聊日记' : '群聊纪要'} (${sc})`,
                '',
                out?.summary ? `## 阶段对话纪要\n${String(out.summary).trim()}\n` : '',
                batchFacts.length
                  ? `## 新提炼事实\n${batchFacts.map((bf) => `- [${bf.category || '记录'}${bf.factKey ? ` · ${bf.factKey}` : ''}] ${bf.content}`).join('\n')}\n`
                  : '',
              ].filter(Boolean);
              const mergedMd = (prevDiary && prevDiary.markdown && prevDiary.markdown.includes('<!-- llm-diary -->'))
                ? `${prevDiary.markdown.trim()}\n\n### 增量批次 (#${maxEventId})\n${out?.summary ? `${String(out.summary).trim()}\n` : ''}${batchFacts.map((bf) => `- ${bf.content}`).join('\n')}`.slice(0, 4000)
                : sectionLines.join('\n');
              if (upsertWikiPageRow({
                wikiKey: diaryKey,
                kind: 'diary',
                scope: sc,
                title: `${diaryDate} · ${isPriv ? '私聊日记' : '群聊纪要'} (${sc})`,
                markdown: mergedMd,
                factCount: (prevDiary?.factCount || 0) + batchFacts.length,
                nowMs,
              })) {
                diariesUpdated += 1;
              }
            }

            setWatermark(sc, { lastEventId: maxEventId, lastEventTs: maxEventTs, nowMs });
            watermarkBatchesAdvanced += 1;
            cursorId = maxEventId;
          } catch (err) {
            if (!stillExists()) break;
            const errMsg = err?.message ?? String(err);
            const dlqRes = enqueueDlq({
              taskType: 'sleep_scope_llm',
              scope: sc,
              payload: { scope: sc, events, maxEventId, maxEventTs },
              errorMessage: errMsg,
              nowMs,
            });
            if (dlqRes.ok) dlqEnqueued += 1;
            log(`[memory-sqlite] Sleep LLM 归纳会话 ${sc} 失败，水位保持在 #${cursorId}，已转入 DLQ (#${dlqRes.id ?? '?'}): ${errMsg}`);
            break;
          }
        }
      }
      if (llmFactsAdded > 0 || diariesUpdated > 0) {
        try { rebuildWikiPages({ nowMs, maxPages: 30 }); } catch {}
      }
    }

    let embeddingsSynced = 0;
    if (typeof embedFn === 'function') {
      const syncRes = await syncMissingEmbeddings({ embedFn, modelName: embedModel, limit: 60 });
      embeddingsSynced = syncRes.embedded || 0;
    }

    return {
      ...base,
      llmFactsAdded,
      llmScopesProcessed,
      watermarkBatchesAdvanced,
      diariesUpdated,
      embeddingsSynced,
      dlqEnqueued,
      firewallDropped,
      groundingDropped,
    };
  }

  function getMemberAffinity(groupId, userId) {
    if (isClosed()) return 20;
    const row = prepareRecallStmt('SELECT affinity FROM member_profiles WHERE group_id=? AND user_id=?')
      .get(normalizeProfileGroupId(groupId), String(userId));
    return row ? roundAffectionScore(row.affinity) : 20;
  }

  function getMemberDetail({ groupId = '', userId = '' } = {}) {
    if (isClosed()) return { ok: false };
    const gid = normalizeProfileGroupId(groupId);
    const uid = normalizeProfileUserId(userId);
    if (!gid || !uid) return { ok: false };
    const isWc = isWechatGroupId(gid);
    const wcFlag = isWc ? 1 : 0;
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
    const profRow = db.prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`).get(gid, uid);
    const privRow = !isPriv
      ? db.prepareCached(`SELECT dm_nickname, dm_relation, dm_summary FROM member_profiles WHERE group_id = ? AND user_id = ?`).get(privGid, uid)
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

    const dmScope = isWc ? `wechat:private:${uid}` : `private:${uid}`;
    const dmScopes = [...new Set([
      ...(isWc ? [dmScope] : [dmScope, `qq:private:${uid}`]),
      ...(linkedIdentity
        ? (isWc ? [`private:${linkedIdentity.peerUid}`, `qq:private:${linkedIdentity.peerUid}`] : [`wechat:private:${linkedIdentity.peerUid}`])
        : []),
      ...(linkedIdentity?.isOwner ? ['desktop:pet'] : []),
    ])];
    const dmPlaceholders = dmScopes.map(() => '?').join(', ');
    const factOwnerWhere = buildClusterWhereSql(clusterMembers, 'owner_uid', 'scope');

    const publicFacts = db.prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 0 AND COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%' AND LOWER(scope) <> 'desktop:pet'
        AND ${factOwnerWhere.sql}
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
      ORDER BY CASE WHEN scope = ? THEN 0 ELSE 1 END, importance DESC, updated_at DESC
      LIMIT 80
    `).all(...factOwnerWhere.args, scopeKey, uid, scopeKey);

    const dmFacts = db.prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 0
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
        AND (
          scope IN (${dmPlaceholders})
          OR (visibility = 'dm' AND ${factOwnerWhere.sql})
        )
      ORDER BY importance DESC, updated_at DESC
      LIMIT 80
    `).all(scopeKey, uid, ...dmScopes, ...factOwnerWhere.args);

    const archivedFacts = db.prepareCached(`
      SELECT * FROM memory_facts
      WHERE archived = 1
        AND (NOT (kind = 'habit' AND category = '候选习惯') OR (scope = ? AND owner_uid = ?))
        AND (${factOwnerWhere.sql} OR (scope IN (${dmPlaceholders}) AND COALESCE(owner_uid, '') = ''))
      ORDER BY updated_at DESC LIMIT 60
    `).all(scopeKey, uid, ...factOwnerWhere.args, ...dmScopes);

    const relOwnerWhere = buildClusterWhereSql(clusterMembers, 'owner_uid', 'scope');
    const relations = isPriv
      ? db.prepareCached(`
          SELECT * FROM member_relations
          WHERE ${relOwnerWhere.sql}
          ORDER BY updated_at DESC, id DESC LIMIT 40
        `).all(...relOwnerWhere.args)
      : db.prepareCached(`
          SELECT * FROM member_relations
          WHERE owner_uid = ? AND (scope = ? OR scope = 'global' OR scope = '')
          ORDER BY updated_at DESC, id DESC LIMIT 40
        `).all(uid, scopeKey);

    flushTraces();
    const recalls = db.prepareCached(`
      SELECT * FROM memory_recalls WHERE speaker_id = ? OR scope IN (${dmPlaceholders})
      ORDER BY created_at DESC, id DESC LIMIT 30
    `).all(uid, ...dmScopes);

    const audits = db.prepareCached(`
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
    `).all(uid, `${gid}:${uid}`, ...dmScopes, uid, ...dmScopes, uid);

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

  function collectMemberContextBundle({
    groupId = '',
    userId = '',
    nickname = '',
    ownLimit = 60,
    contextLimit = 85,
  } = {}) {
    if (isClosed()) return { ownEvents: [], mentionEvents: [], dialogueEvents: [], peerDirectory: [] };
    const gid = normalizeProfileGroupId(groupId);
    const uid = normalizeProfileUserId(userId);
    if (!gid || !uid) return { ownEvents: [], mentionEvents: [], dialogueEvents: [], peerDirectory: [] };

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
      const dmRows = db.prepareCached(`
        SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE scope IN (${dmHolders}) OR (group_id = ? AND user_id = ?)
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `).all(...dmScopes, gid, uid, contextLimit).map(mapRow).reverse();
      return {
        ownEvents,
        mentionEvents: dmRows.filter((e) => e.userId !== uid),
        dialogueEvents: dmRows,
        peerDirectory: [],
      };
    }

    const byId = new Map();
    for (const ev of ownEvents) {
      if (ev.id) byId.set(ev.id, ev);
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
      if (!ev.id) continue;
      const nearby = stmtAround.all(gid, Math.max(1, ev.id - 3), ev.id + 3).map(mapRow);
      const hasSelfNearby = nearby.some((n) => n.isSelf && Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 15 * 60 * 1000);
      if (hasSelfNearby) {
        directCandidates.push({ ev, nearby });
        for (const n of nearby) {
          if (Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) <= 15 * 60 * 1000) {
            selfInteractionIds.add(n.id);
          }
        }
      } else if (ambientCandidates.length < 24) {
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

    // 2. 拉取群里 @TA、提及 TA 昵称词根或呼唤明确称呼外号的消息（严禁裸单字 LIKE '%字%' 误捞无关群友对话挤掉本人发言）
    const cleanNick = sanitizeDisplayName(nickname, 40);
    const { phrases, chars } = extractNicknameRoots(cleanNick);
    const likePatterns = new Set();
    const escLike = (s) => String(s || '').replace(/[\\%_]/g, '\\$&');
    if (uid && /^\d+$/.test(uid)) likePatterns.add(`%${uid}%`);
    if (cleanNick && cleanNick.length >= 2) likePatterns.add(`%${escLike(cleanNick.slice(0, 10))}%`);
    for (const p of phrases) {
      if (p.length >= 2) likePatterns.add(`%${escLike(p)}%`);
    }
    const GENERIC_PREFIX_SUFFIX_CHARS = new Set([...'的了是一人大小老阿哥姐子儿我你他她它']);
    for (const ch of chars) {
      if (GENERIC_PREFIX_SUFFIX_CHARS.has(ch)) continue;
      for (const suf of ['哥', '姐', '神', '总', '佬', '皇', '帝', '宝', '酱']) {
        likePatterns.add(`%${escLike(ch + suf)}%`);
      }
      for (const pre of ['老', '阿', '小', '大']) {
        likePatterns.add(`%${escLike(pre + ch)}%`);
      }
      if (likePatterns.size >= 14) break;
    }

    const coreIds = new Set(byId.keys());
    const mentionMap = new Map();
    const patArr = [...likePatterns].slice(0, 14);
    if (patArr.length > 0) {
      const orSql = patArr.map(() => "text LIKE ? ESCAPE '\\'").join(' OR ');
      const mentionRows = db.prepareCached(`
        SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE group_id = ? AND user_id <> ? AND (${orSql})
        ORDER BY id DESC
        LIMIT 30
      `).all(gid, uid, ...patArr).map(mapRow);
      for (const m of mentionRows) {
        mentionMap.set(m.id, m);
      }
    }

    // 保底锁定目标成员本人的发言及紧邻上下文窗口，剩余配额再填入提及消息，严防他人消息把本人发言挤出窗口
    const coreEvents = [...coreIds].map((id) => byId.get(id)).filter(Boolean)
      .sort((a, b) => (a.id - b.id) || (a.createdAt - b.createdAt))
      .slice(-contextLimit);
    const mergedMap = new Map(coreEvents.map((e) => [e.id, e]));
    if (mergedMap.size < contextLimit) {
      for (const m of mentionMap.values()) {
        if (mergedMap.size >= contextLimit) break;
        if (!mergedMap.has(m.id)) mergedMap.set(m.id, m);
      }
    }
    const dialogueEvents = [...mergedMap.values()]
      .sort((a, b) => (a.id - b.id) || (a.createdAt - b.createdAt))
      .slice(-contextLimit);

    const peerMap = new Map();
    for (const ev of dialogueEvents) {
      if (ev.isSelf || !ev.userId || ev.userId === uid || !/^\d{5,20}$/.test(ev.userId)) continue;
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

  function selectProfileForConsolidation(gid, uid) {
    return db.prepareCached(`
      SELECT profile_gen, nickname, relation, relation_source, aliases_json, tags_json, summary, summary_source, jokes_json, archived_jokes_json,
             dm_relation, dm_relation_source, dm_summary, dm_summary_source, msg_count, interaction_count, affinity, consolidated_at
      FROM member_profiles WHERE group_id = ? AND user_id = ?
    `).get(gid, uid);
  }

  function probePrivateBootstrapCandidate(gid, uid) {
    if (!isPrivateProfileGroupId(gid)) return null;
    const probe = collectMemberContextBundle({ groupId: gid, userId: uid, ownLimit: 20, contextLimit: 20 });
    if (probe.ownEvents.length === 0 && probe.dialogueEvents.length === 0) return null;
    const isWc = isWechatGroupId(gid);
    const peerNickRow = db.prepareCached(`
      SELECT nickname FROM member_profiles
      WHERE user_id = ? AND nickname <> ''
        AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
      ORDER BY updated_at DESC LIMIT 1
    `).get(uid, isWc ? 1 : 0, isWc ? 1 : 0);
    const evNick = probe.ownEvents.find((e) => e.nickname)?.nickname || '';
    const nick = sanitizeDisplayName(evNick || peerNickRow?.nickname || uid, 40) || uid;
    let authRow = null;
    if (isMergedUser(uid, isWc)) {
      const cw = buildClusterWhereSql(getIdentityCluster(uid, isWc).members, 'user_id', 'group_id');
      authRow = db.prepareCached(`
        SELECT affinity, trust, intimacy, affinity_locked, affinity_note, affinity_updated_at,
               streak_days, last_interaction_date, emotion_imprint_json, milestones_json, first_met_at
        FROM member_profiles
        WHERE ${cw.sql}
        ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC
        LIMIT 1
      `).get(...cw.args);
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

  function ensurePrivateProfileForConsolidation(gid, uid, nowMs = Date.now()) {
    const existing = selectProfileForConsolidation(gid, uid);
    if (existing || !isPrivateProfileGroupId(gid)) return existing || null;
    const probe = collectMemberContextBundle({ groupId: gid, userId: uid, ownLimit: 20, contextLimit: 20 });
    if (probe.ownEvents.length === 0 && probe.dialogueEvents.length === 0) return null;
    const isWc = isWechatGroupId(gid);
    const peerNickRow = db.prepareCached(`
      SELECT nickname FROM member_profiles
      WHERE user_id = ? AND nickname <> ''
        AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
      ORDER BY updated_at DESC LIMIT 1
    `).get(uid, isWc ? 1 : 0, isWc ? 1 : 0);
    const evNick = probe.ownEvents.find((e) => e.nickname)?.nickname || '';
    const nick = sanitizeDisplayName(evNick || peerNickRow?.nickname || uid, 40) || uid;
    const latestTs = Math.max(
      ...probe.ownEvents.map((e) => Number(e.createdAt) || 0),
      ...probe.dialogueEvents.map((e) => Number(e.createdAt) || 0),
      0,
    ) || nowMs;
    let authRow = null;
    if (isMergedUser(uid, isWc)) {
      const cw = buildClusterWhereSql(getIdentityCluster(uid, isWc).members, 'user_id', 'group_id');
      authRow = db.prepareCached(`
        SELECT affinity, trust, intimacy, affinity_locked, affinity_note, affinity_updated_at,
               streak_days, last_interaction_date, emotion_imprint_json, milestones_json, first_met_at
        FROM member_profiles
        WHERE ${cw.sql}
        ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC
        LIMIT 1
      `).get(...cw.args);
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
    `).run(
      gid,
      uid,
      nick,
      probe.ownEvents.length,
      roundAffectionScore(authRow?.affinity ?? 0),
      roundDimensionScore(authRow?.trust ?? 0),
      roundDimensionScore(authRow?.intimacy ?? 0),
      Number(authRow?.affinity_locked) ? 1 : 0,
      String(authRow?.affinity_note || ''),
      Number(authRow?.affinity_updated_at) || 0,
      Number(authRow?.streak_days) || 0,
      String(authRow?.last_interaction_date || ''),
      String(authRow?.emotion_imprint_json || '{}'),
      String(authRow?.milestones_json || '[]'),
      Number(authRow?.first_met_at) || 0,
      latestTs,
      nowMs,
    );
    return selectProfileForConsolidation(gid, uid) || null;
  }

  // Chronological pages stay within the model's 50-own / 75-dialogue limits.
  function privateCursor(gid, uid, generation) {
    return Number(db.prepareCached(`SELECT last_event_id FROM member_consolidation_watermarks
      WHERE group_id=? AND user_id=? AND profile_gen=?`).get(gid, uid, generation)?.last_event_id) || 0;
  }
  function privatePendingCount(gid, uid, cursor) {
    const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
    return Number(db.prepareCached(`SELECT COUNT(*) AS c FROM raw_events
      WHERE scope IN (${scopes.map(() => '?').join(',')}) AND user_id=? AND is_self=0 AND id>?`).get(...scopes, uid, cursor)?.c) || 0;
  }
  function collectPrivatePage(gid, uid, generation) {
    const cursor = privateCursor(gid, uid, generation);
    const scopes = expandQqCompatibleScopes(formatProfileScope(gid, uid));
    const holders = scopes.map(() => '?').join(',');
    const first = db.prepareCached(`SELECT id FROM raw_events WHERE scope IN (${holders})
      AND user_id=? AND is_self=0 AND id>? ORDER BY id LIMIT 1`).get(...scopes, uid, cursor);
    if (!first) return null;
    const dialogueEvents = db.prepareCached(`SELECT id, scope, group_id AS groupId, user_id AS userId, nickname, text,
      is_self AS isSelf, created_at AS createdAt FROM raw_events WHERE scope IN (${holders}) AND id>=?
      ORDER BY id LIMIT 50`).all(...scopes, first.id).map(r => ({ ...r, isSelf: Boolean(r.isSelf) }));
    return { cursor, end: dialogueEvents.at(-1).id, bundle: { ownEvents: dialogueEvents.filter(e => !e.isSelf && e.userId === uid),
      mentionEvents: dialogueEvents.filter(e => e.userId !== uid), dialogueEvents, peerDirectory: [] } };
  }

  function groupPendingCount(gid, uid, cursor) {
    return Number(db.prepareCached(`SELECT COUNT(*) AS c FROM raw_events
      WHERE group_id=? AND user_id=? AND is_self=0 AND TRIM(text)<>'' AND id>?`).get(gid, uid, cursor)?.c) || 0;
  }
  function collectGroupPage(gid, uid, nickname, generation, { ownBatchSize = 60, maxDialogueLines = 180 } = {}) {
    const cursor = privateCursor(gid, uid, generation);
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
    const ownRows = db.prepareCached(`
      SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
      FROM raw_events
      WHERE group_id = ? AND user_id = ? AND is_self = 0 AND TRIM(text) <> '' AND id > ?
      ORDER BY id ASC
      LIMIT ?
    `).all(gid, uid, cursor, ownBatchSize).map(mapRow);
    if (!ownRows.length) return null;

    const lastId = ownRows[ownRows.length - 1].id;
    const ownById = new Map(ownRows.map((e) => [e.id, e]));
    const stmtAround = db.prepareCached(`
      SELECT id, scope, group_id, user_id, nickname, text, is_self, created_at
      FROM raw_events
      WHERE group_id = ? AND id BETWEEN ? AND ?
      ORDER BY id ASC
    `);

    const priority1 = new Map();
    const priority2 = new Map();
    for (const ev of ownRows) {
      const nearby = stmtAround.all(gid, Math.max(1, ev.id - 2), ev.id + 2).map(mapRow);
      for (const n of nearby) {
        if (ownById.has(n.id)) continue;
        if (Math.abs((n.createdAt || 0) - (ev.createdAt || 0)) > 15 * 60 * 1000) continue;
        if (n.isSelf || Math.abs(n.id - ev.id) <= 1) {
          priority1.set(n.id, n);
        } else if (!priority1.has(n.id)) {
          priority2.set(n.id, n);
        }
      }
    }

    // 保证本批本人发言 100% 保留，剩余配额按优先级填入紧邻上下文
    const mergedMap = new Map(ownById);
    for (const ev of priority1.values()) {
      if (mergedMap.size >= maxDialogueLines) break;
      mergedMap.set(ev.id, ev);
    }
    for (const ev of priority2.values()) {
      if (mergedMap.size >= maxDialogueLines) break;
      if (!mergedMap.has(ev.id)) mergedMap.set(ev.id, ev);
    }

    const dialogueEvents = [...mergedMap.values()]
      .sort((a, b) => (a.id - b.id) || (a.createdAt - b.createdAt));

    const peerMap = new Map();
    for (const ev of dialogueEvents) {
      if (ev.isSelf || !ev.userId || ev.userId === uid || !/^\d{5,20}$/.test(ev.userId)) continue;
      if (!peerMap.has(ev.userId) && ev.nickname) {
        peerMap.set(ev.userId, ev.nickname);
      }
    }
    const peerDirectory = [...peerMap.entries()].slice(0, 16).map(([peerUid, peerNick]) => ({
      userId: peerUid,
      nickname: peerNick,
    }));

    return {
      cursor,
      end: lastId,
      fromTs: ownRows[0].createdAt || 0,
      toTs: ownRows[ownRows.length - 1].createdAt || 0,
      bundle: {
        ownEvents: ownRows,
        mentionEvents: dialogueEvents.filter((e) => e.userId !== uid),
        dialogueEvents,
        peerDirectory,
      },
    };
  }

  function listStaleProfilesForConsolidation({ minMsgCount = 5 } = {}) {
    if (isClosed()) return [];
    const minMsgs = Math.max(0, Number(minMsgCount) || 0);
    const rows = db.prepareCached(`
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
    `).all(minMsgs);
    const autoSummaryRe = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
    const out = [];
    for (const r of rows) {
      const isPriv = isPrivateProfileGroupId(r.group_id);
      const sum = String((isPriv ? r.dm_summary : r.summary) || '').trim();
      const src = String((isPriv ? r.dm_summary_source : r.summary_source) || '');
      const lastSeenAt = Number(r.last_seen_at) || 0;
      const consolidatedAt = Number(r.consolidated_at) || 0;
      const isPriority = !sum || autoSummaryRe.test(sum);
      const pending = isPriv
        ? privatePendingCount(r.group_id, r.user_id, privateCursor(r.group_id, r.user_id, r.profile_gen || ''))
        : groupPendingCount(r.group_id, r.user_id, privateCursor(r.group_id, r.user_id, r.profile_gen || ''));
      if (pending || isPriority || src !== 'llm' || (lastSeenAt > 0 && lastSeenAt > consolidatedAt)) {
        out.push({
          groupId: r.group_id,
          userId: r.user_id,
          summary: r.summary || '',
          summarySource: r.summary_source || '',
          dmSummary: r.dm_summary || '',
          dmSummarySource: r.dm_summary_source || '',
          msgCount: Number(r.msg_count) || 0,
          pendingCount: Number(pending) || 0,
          lastSeenAt,
          consolidatedAt,
        });
      }
    }
    return out;
  }

  function consolidateMember({
    groupId = '',
    userId = '',
    nowMs = Date.now(),
    llmResult = null,
    forceOverwrite = false,
    allowBootstrapPrivate = false,
    requireAbsentBeforeBootstrap = false,
    expectedProfileGen = '',
    pageBundle = null,
  } = {}) {
    if (isClosed()) return { ok: false, tagsAdded: 0 };
    const gid = normalizeProfileGroupId(groupId);
    const uid = normalizeProfileUserId(userId);
    if (!gid || !uid) return { ok: false, tagsAdded: 0 };
    const isPrivate = isPrivateProfileGroupId(gid);
    let cur = null;
    if (isPrivate && allowBootstrapPrivate) {
      if (requireAbsentBeforeBootstrap && selectProfileForConsolidation(gid, uid)) {
        return {
          ok: false,
          reason: 'profile_replaced',
          error: '该成员私聊画像档案在整理期间已由其他操作创建，已取消覆盖',
          tagsAdded: 0,
        };
      }
      cur = ensurePrivateProfileForConsolidation(gid, uid, nowMs);
    } else {
      cur = selectProfileForConsolidation(gid, uid);
    }
    if (!cur) {
      if (isPrivate) {
        return allowBootstrapPrivate
          ? { ok: false, reason: 'no_private_history', error: '该成员暂无私聊互动记录，无法整理私聊画像', tagsAdded: 0 }
          : { ok: false, reason: 'profile_not_found', error: '该成员私聊画像档案已不存在，已取消写入', tagsAdded: 0 };
      }
      return { ok: false, tagsAdded: 0 };
    }
    const wantGen = String(expectedProfileGen || '').trim();
    const curGen = String(cur.profile_gen || '').trim();
    if (wantGen && curGen !== wantGen) {
      return {
        ok: false,
        reason: 'profile_replaced',
        error: '该成员画像档案在整理期间已被重建，已取消旧结果写入',
        tagsAdded: 0,
      };
    }

    const ctxBundle = pageBundle || collectMemberContextBundle({
      groupId: gid,
      userId: uid,
      nickname: cur.nickname || '',
      ownLimit: 80,
      contextLimit: 85,
    });
    const events = ctxBundle.ownEvents;
    const msgs = events.map((m) => m.text);
    const timestamps = events.map((m) => m.createdAt || m.ts);

    // 1. 清洗旧标签 + 合并 LLM / 规则提取出的兴趣标签（LLM 有结果时优先采用 LLM 标签，避免机械分词喧宾夺主）
    const oldTags = safeParseJsonArray(cur.tags_json, 8);
    const cleanOldTags = oldTags.filter((t) => isCleanTagToken(t));
    const dirtyTagsRemoved = oldTags.length - cleanOldTags.length;
    const llmTags = Array.isArray(llmResult?.tags)
      ? llmResult.tags.map((t) => String(t || '').trim()).filter((t) => isCleanTagToken(t))
      : [];
    const ruleTags = extractInterestTagsFromTexts(msgs, 5);
    const tagPool = llmTags.length >= 2
      ? [...llmTags, ...cleanOldTags, ...ruleTags.slice(0, 2)]
      : [...cleanOldTags, ...llmTags, ...ruleTags];
    const dedupedTags = [];
    const blockedTags = blockedProfileText(db, gid, uid, 'tag');
    for (const t of tagPool) {
      if (blockedTags.has(memoryTextDigest(t))) continue;
      const low = t.toLowerCase();
      if (dedupedTags.some((x) => x.toLowerCase() === low)) continue;
      // 若已有更具体完整标签包含该短词（如已有「IMAX观影」则跳过孤立旧词「imax」），避免同义冗余
      if (dedupedTags.some((x) => x.length > t.length && x.toLowerCase().includes(low))) continue;
      // 若新词本身比已入列短词更完整，替换掉短词
      const subIdx = dedupedTags.findIndex((x) => t.length > x.length && low.includes(x.toLowerCase()));
      if (subIdx >= 0) {
        dedupedTags[subIdx] = t;
      } else {
        dedupedTags.push(t);
      }
    }
    const mergedTags = dedupedTags.slice(0, 8);
    const oldTagSet = new Set(cleanOldTags);
    const tagsAdded = mergedTags.filter((t) => !oldTagSet.has(t)).length;

    // 2. 合并别名/称呼（结合 LLM 识别 + 群聊上下文高频称呼如「圣哥」「大圣」）与共同梗
    const cleanNick = sanitizeDisplayName(cur.nickname, 40);
    const oldAliases = safeParseJsonArray(cur.aliases_json, 8)
      .map((a) => String(a || '').trim())
      .filter((a) => a && a !== cleanNick && !STOP_TAGS.has(a.toLowerCase()));
    const llmAliases = Array.isArray(llmResult?.aliases)
      ? llmResult.aliases
        .map((a) => String(a || '').trim().slice(0, 24))
        .filter((a) => a && a !== cleanNick && !/^(?:哈基米|猫猫|猫娘|机器人)$/.test(a))
      : [];
    const ruleAliases = extractMemberAliasesFromContext({
      nickname: cleanNick,
      ownTexts: msgs,
      contextEvents: ctxBundle.dialogueEvents.filter((e) => e.userId !== uid),
      limit: 5,
    });
    const mergedAliases = [...new Set([...oldAliases, ...llmAliases, ...ruleAliases])].slice(0, 8);
    const oldAliasSet = new Set(oldAliases);
    const aliasesAdded = mergedAliases.filter((a) => !oldAliasSet.has(a)).length;

    const oldJokes = safeParseJsonArray(cur.jokes_json, 12);
    const archivedJokes = safeParseJsonArray(cur.archived_jokes_json, 30);
    const isNearJoke = (cand, pool) => pool.some((ex) => ex === cand || jaccardBigram(ex, cand) >= 0.62);
    const blockedJokes = blockedProfileText(db, gid, uid, 'joke');
    const llmJokes = Array.isArray(llmResult?.jokes)
      ? llmResult.jokes.map((j) => String(j || '').trim().slice(0, 80)).filter((j) => j.length >= 2 && !blockedJokes.has(memoryTextDigest(j)) && !isNearJoke(j, archivedJokes))
      : [];
    const mergedJokes = [...oldJokes];
    for (const j of llmJokes) {
      if (mergedJokes.length >= 12) break;
      if (!isNearJoke(j, mergedJokes)) mergedJokes.push(j);
    }
    const jokesAdded = Math.max(0, mergedJokes.length - oldJokes.length);

    // 3. 客观事实与偏好（支持长期特征 fact 与短期事件 episodic）：LLM 提炼优先 + 0 Token 自述兜底
    const scope = formatProfileScope(gid, uid);
    const visibility = isPrivate ? 'dm' : 'public';
    const llmFactList = Array.isArray(llmResult?.facts) ? llmResult.facts : [];
    const llmFactSet = new Set(llmFactList);
    const candidateFacts = [
      ...llmFactList,
      ...extractMemberFactsFromTexts(msgs, 4),
    ];
    let factsAdded = 0;
    let llmFactsAdded = 0;
    const addedFacts = [];
    let groundingDropped = 0;
    const groundingCorpus = ctxBundle.dialogueEvents.length ? ctxBundle.dialogueEvents : events;
    const seenFactContent = new Set();
    const archivedScopes = expandQqCompatibleScopes(scope);
    const archivedFactContents = db.prepareCached(`
      SELECT content FROM memory_facts WHERE scope IN (${archivedScopes.map(() => '?').join(',')})
      AND owner_uid=? AND archived=1 AND superseded_by=0 AND visibility=?
    `).all(...archivedScopes, uid, visibility).map(r => String(r.content || '').trim()).filter(Boolean);
    for (const f of candidateFacts) {
      if (factsAdded >= 8) break;
      const content = String(f?.content || '').trim().slice(0, 180);
      if (!content || seenFactContent.has(content)) continue;
      if (archivedFactContents.some(ac => memoryTextDigest(ac) === memoryTextDigest(content))) continue;
      seenFactContent.add(content);
      const isLlmFact = llmFactSet.has(f);
      let factQuote = '';
      if (isLlmFact) {
        const gCheck = groundSleepFact(content, groundingCorpus);
        if (!gCheck.ok) {
          groundingDropped += 1;
          writeAudit('ground_reject', 'fact', scope, uid, `${gCheck.reason}: ${content.slice(0, 72)}`, nowMs);
          continue;
        }
        factQuote = gCheck.quote;
      }
      const rawKind = String(f?.kind || 'fact').trim().toLowerCase();
      const factKind = rawKind === 'episodic' ? 'episodic' : 'fact';
      const added = addFact({
        scope,
        kind: factKind,
        category: String(f?.category || '喜好').trim().slice(0, 16) || '喜好',
        factKey: String(f?.factKey || '').trim().slice(0, 40),
        eventDate: String(f?.eventDate || f?.occurredAt || '').trim().slice(0, 24),
        ownerUid: uid,
        visibility,
        content,
        hooks: f?.hooks,
        quote: factQuote,
        importance: Math.min(5, Math.max(1, Math.round(Number(f?.importance) || 3))),
        nowMs,
        source: isLlmFact ? 'member_llm' : 'member_rule',
      });
      if (added?.ok && added?.id && !added?.merged) {
        factsAdded += 1;
        if (isLlmFact) llmFactsAdded += 1;
        addedFacts.push({ id: added.id, content });
      }
    }

    // 4. 关系与立体画像摘要：AI 生成与规则模板在后续整理时自动随最新偏好/标签/事实/梗刷新，严格保留主人手工填写内容
    const existingRelation = String(isPrivate ? (cur.dm_relation || '') : (cur.relation || '')).trim();
    const existingSummary = String(isPrivate ? (cur.dm_summary || '') : (cur.summary || '')).trim();
    const existingRelationSource = String(isPrivate ? (cur.dm_relation_source || '') : (cur.relation_source || '')).trim();
    const existingSummarySource = String(isPrivate ? (cur.dm_summary_source || '') : (cur.summary_source || '')).trim();

    const isAutoRuleRelation = AUTO_RULE_RELATIONS.has(existingRelation) || existingRelationSource === 'rule';
    const llmRelationText = String(llmResult?.relation || '').trim().slice(0, 40);
    const canOverwriteRelation = forceOverwrite
      || !existingRelation
      || (Boolean(llmRelationText) && (isAutoRuleRelation || existingRelationSource !== 'manual'));
    let inferredRelation = canOverwriteRelation ? llmRelationText : '';
    let nextRelationSource = existingRelationSource;
    if (inferredRelation) {
      nextRelationSource = 'llm';
    } else if (!existingRelation) {
      const msgCnt = Math.max(Number(cur.msg_count) || 0, msgs.length);
      const interCnt = Number(cur.interaction_count) || 0;
      if (isPrivate) {
        inferredRelation = interCnt >= 5 || msgCnt >= 20 ? '私聊常联系好友' : '私聊认识的好友';
      } else if (interCnt >= 5 || msgCnt >= 40) {
        inferredRelation = '高频互动活跃群友';
      } else if (msgCnt >= 10) {
        inferredRelation = '熟识群友';
      } else if (msgCnt > 0) {
        inferredRelation = '群里冒泡群友';
      }
      if (inferredRelation) nextRelationSource = 'rule';
    }
    const finalRelation = canOverwriteRelation ? (inferredRelation || existingRelation) : existingRelation;
    const relationUpdated = Boolean(finalRelation) && finalRelation !== existingRelation;

    const AUTO_RULE_SUMMARY_RE = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
    const isAutoRuleSummary = AUTO_RULE_SUMMARY_RE.test(existingSummary) || existingSummarySource === 'rule';
    const llmSummaryText = String(llmResult?.summary || '').trim().slice(0, 240);
    const ruleSummaryNeedsRefresh = isAutoRuleSummary
      && (tagsAdded > 0 || aliasesAdded > 0 || dirtyTagsRemoved > 0 || factsAdded > 0 || jokesAdded > 0);
    const canOverwriteSummary = forceOverwrite
      || !existingSummary
      || (Boolean(llmSummaryText) && (isAutoRuleSummary || existingSummarySource !== 'manual'))
      || ruleSummaryNeedsRefresh;
    let inferredSummary = canOverwriteSummary ? llmSummaryText : '';
    let nextSummarySource = existingSummarySource;
    if (inferredSummary) {
      nextSummarySource = 'llm';
    } else if (canOverwriteSummary && (msgs.length > 0 || mergedTags.length > 0 || Number(cur.msg_count) > 0)) {
      const msgCnt = Math.max(Number(cur.msg_count) || 0, msgs.length);
      const slot = summarizeActiveTimeSlot(timestamps);
      const slotPart = slot ? `，多在${slot}活跃` : '';
      const aliasPart = mergedAliases.length ? `（群内常称「${mergedAliases.slice(0, 2).join(' / ')}」）` : '';
      const topicPart = mergedTags.length ? `，近期常聊 ${mergedTags.slice(0, 4).join('、')}` : '';
      const prefix = isPrivate ? '私聊好友' : (finalRelation || '群聊成员');
      inferredSummary = `${prefix}${aliasPart}（累计 ${msgCnt} 条发言${slotPart}）${topicPart}。`.slice(0, 240);
      if (inferredSummary) nextSummarySource = 'rule';
    }
    const finalSummary = canOverwriteSummary ? (inferredSummary || existingSummary) : existingSummary;
    const summaryUpdated = Boolean(inferredSummary) && finalSummary !== existingSummary;

    // 5. 人物关系图谱（群友之间的高频互动关系，去重更新）
    let relationsAdded = 0;
    if (!isPrivate && Array.isArray(llmResult?.relations) && llmResult.relations.length > 0) {
      const validPeerMap = new Map(ctxBundle.peerDirectory.map((p) => [p.userId, p.nickname]));
      const existingRels = db.prepareCached(`SELECT id, target_uid, target_name, relation FROM member_relations WHERE owner_uid = ? AND scope = ?`).all(uid, scope);
      for (const rel of llmResult.relations.slice(0, 4)) {
        const tUid = String(rel?.targetUid || '').replace(/\D/g, '');
        const tName = sanitizeDisplayName(rel?.targetName || validPeerMap.get(tUid) || '', 40);
        const relLabel = String(rel?.relation || '').trim().slice(0, 32);
        const relNote = String(rel?.note || '').trim().slice(0, 120);
        if (!relLabel || (!tUid && !tName)) continue;
        if (tUid === uid) continue;
        // 若提供了数字 QQ，必须在真实群友目录中存在，严防模型编造 QQ 号
        if (tUid && validPeerMap.size > 0 && !validPeerMap.has(tUid)) continue;
        if (/^(?:哈基米|猫猫|猫娘|bot)$/i.test(tName)) continue;
        const dup = existingRels.find((er) => (tUid && er.target_uid === tUid) || (tName && er.target_name === tName));
        if (dup) {
          db.prepareCached(`UPDATE member_relations SET relation = ?, note = CASE WHEN ? <> '' THEN ? ELSE note END, updated_at = ? WHERE id = ?`)
            .run(relLabel, relNote, relNote, nowMs, dup.id);
        } else {
          const rAdd = upsertRelation({
            scope,
            ownerUid: uid,
            targetUid: tUid,
            targetName: tName,
            relation: relLabel,
            note: relNote,
            nowMs,
          });
          if (rAdd?.ok) {
            relationsAdded += 1;
            existingRels.push({ id: rAdd.id, target_uid: tUid, target_name: tName, relation: relLabel });
          }
        }
      }
    }

    const llmHasAnyField = Boolean(
      llmSummaryText
      || llmRelationText
      || llmTags.length > 0
      || llmAliases.length > 0
      || llmFactList.length > 0
      || llmJokes.length > 0
      || relationsAdded > 0,
    );
    const hasUsableLlmOutput = Boolean(
      llmResult
      && llmResult.skipped !== true
      && llmHasAnyField
      && (
        Boolean(llmSummaryText)
        || existingSummarySource === 'manual'
        || (Boolean(llmRelationText) && relationUpdated)
        || llmFactsAdded > 0
        || (llmJokes.length > 0 && jokesAdded > 0)
        || relationsAdded > 0
      ),
    );
    const isLlmMode = hasUsableLlmOutput;
    const nextConsolidatedAt = isLlmMode ? nowMs : (Number(cur.consolidated_at) || 0);
    const updRes = isPrivate
      ? db.prepareCached(`
          UPDATE member_profiles
          SET tags_json = ?, aliases_json = ?, jokes_json = ?, dm_relation = ?, dm_relation_source = ?, dm_summary = ?, dm_summary_source = ?, updated_at = ?, consolidated_at = ?
          WHERE group_id = ? AND user_id = ? AND profile_gen = ?
        `).run(
          JSON.stringify(mergedTags),
          JSON.stringify(mergedAliases),
          JSON.stringify(mergedJokes),
          finalRelation,
          nextRelationSource,
          finalSummary,
          nextSummarySource,
          nowMs,
          nextConsolidatedAt,
          gid,
          uid,
          curGen,
        )
      : db.prepareCached(`
          UPDATE member_profiles
          SET tags_json = ?, aliases_json = ?, jokes_json = ?, relation = ?, relation_source = ?, summary = ?, summary_source = ?, updated_at = ?, consolidated_at = ?
          WHERE group_id = ? AND user_id = ? AND profile_gen = ?
        `).run(
          JSON.stringify(mergedTags),
          JSON.stringify(mergedAliases),
          JSON.stringify(mergedJokes),
          finalRelation,
          nextRelationSource,
          finalSummary,
          nextSummarySource,
          nowMs,
          nextConsolidatedAt,
          gid,
          uid,
          curGen,
        );
    if (Number(updRes?.changes) === 0) {
      return {
        ok: false,
        reason: 'profile_replaced',
        error: '该成员画像档案已变更，已取消写入',
        tagsAdded: 0,
      };
    }

    if (isPrivate) {
      const platformFilter = isWechatGroupId(gid) ? "LOWER(group_id) LIKE 'wechat:%'" : "LOWER(group_id) NOT LIKE 'wechat:%'";
      db.prepareCached(`UPDATE member_profiles SET dm_relation=?, dm_relation_source=?, dm_summary=?, dm_summary_source=?
        WHERE user_id=? AND group_id<>? AND (${platformFilter})`).run(finalRelation, nextRelationSource, finalSummary, nextSummarySource, uid, gid);
    }
    const mode = isLlmMode ? 'llm' : 'rule';
    writeAudit(
      'consolidate',
      'profile',
      scope,
      uid,
      `单人画像整理(${mode})：标签+${tagsAdded}(清脏${dirtyTagsRemoved})，称呼+${aliasesAdded}，事实+${factsAdded}，梗+${jokesAdded}，关系+${relationsAdded}`,
      nowMs,
    );
    return {
      ok: true,
      mode,
      noEvents: events.length === 0 && ctxBundle.dialogueEvents.length === 0,
      consolidatedAt: nextConsolidatedAt,
      tagsAdded,
      dirtyTagsRemoved,
      aliasesAdded,
      jokesAdded,
      factsAdded,
      addedFacts,
      groundingDropped,
      relationsAdded,
      relationUpdated,
      summaryUpdated,
      tags: mergedTags,
      aliases: mergedAliases,
      jokes: mergedJokes,
      relation: finalRelation,
      summary: finalSummary,
    };
  }

  async function consolidateMemberSingleBatchAsync({
    groupId = '',
    userId = '',
    nowMs = Date.now(),
    llmConsolidate = null,
    forceOverwrite = false,
    recordDlqOnError = true,
    allowBootstrapPrivate = false,
    requireLlmEvents = false,
    expectedProfileGen = '',
    offThreadSanitizeFn = null,
    batchMeta = null,
  } = {}) {
    if (isClosed()) return { ok: false, tagsAdded: 0 };
    const gid = normalizeProfileGroupId(groupId);
    const uid = normalizeProfileUserId(userId);
    if (!gid || !uid) return { ok: false, tagsAdded: 0 };

    const isPrivate = isPrivateProfileGroupId(gid);
    const existingCur = selectProfileForConsolidation(gid, uid);
    // 延迟建档：缺行私聊请求仅做只读预检，待模型完成后才在提交阶段落库，避免中途中断留空行或产生无效死信
    const cur = existingCur || ((isPrivate && allowBootstrapPrivate) ? probePrivateBootstrapCandidate(gid, uid) : null);
    if (!cur) {
      if (isPrivate) {
        return allowBootstrapPrivate
          ? { ok: false, reason: 'no_private_history', error: '该成员暂无私聊互动记录，无法整理私聊画像', tagsAdded: 0 }
          : { ok: false, reason: 'profile_not_found', error: '该成员私聊画像档案已不存在，已取消写入', tagsAdded: 0 };
      }
      return { ok: false, reason: 'profile_not_found', tagsAdded: 0 };
    }
    const isSyntheticBootstrap = Boolean(cur._syntheticBootstrap);
    const callerExpectedGen = String(expectedProfileGen || '').trim();
    if (!isSyntheticBootstrap && callerExpectedGen && String(cur.profile_gen || '').trim() !== callerExpectedGen) {
      return {
        ok: false,
        reason: 'profile_replaced',
        error: '该成员画像档案已重建，跳过旧任务',
        tagsAdded: 0,
      };
    }
    const commitProfileGen = isSyntheticBootstrap ? '' : String(cur.profile_gen || '').trim();
    const startDeleteEpoch = isSyntheticBootstrap
      ? (typeof pinProfileDeleteEpoch === 'function' ? (Number(pinProfileDeleteEpoch(gid, uid)) || 0) : (Number(getProfileDeleteEpoch(gid, uid)) || 0))
      : 0;
    try {
    let llmResult = null;
    let llmFallbackReason = '';
    let dlqId = 0;
    let insufficientEvents = false;
    let page = null;
    if (typeof llmConsolidate === 'function') {
      page = isPrivate
        ? collectPrivatePage(gid, uid, commitProfileGen)
        : collectGroupPage(gid, uid, cur.nickname || '', commitProfileGen, { ownBatchSize: 60, maxDialogueLines: 180 });
      if (!page && requireLlmEvents) return { ok: true, mode: 'skipped', noEvents: true, insufficientEvents: true, tagsAdded: 0, factsAdded: 0, addedFacts: [] };
      const ctxBundle = page?.bundle || collectMemberContextBundle({
        groupId: gid,
        userId: uid,
        nickname: cur.nickname || '',
        ownLimit: 120,
        contextLimit: 160,
      });
      const validOwnEvents = ctxBundle.ownEvents.filter((e) => String(e?.text || '').trim().length > 0);
      if (validOwnEvents.length >= 1 || ctxBundle.dialogueEvents.length >= 2) {
        const scopeKey = formatProfileScope(gid, uid);
        let fwDialogue = null;
        if (typeof offThreadSanitizeFn === 'function') {
          try {
            const off = await offThreadSanitizeFn(ctxBundle.dialogueEvents);
            if (Array.isArray(off?.events)) fwDialogue = { events: off.events };
          } catch {}
        }
        if (!fwDialogue) fwDialogue = filterEventsWithAntiFeedbackFirewall(ctxBundle.dialogueEvents);
        const validDialogueEvents = (Array.isArray(fwDialogue?.events) ? fwDialogue.events : [])
          .filter((e) => String(e?.text || '').trim().length > 0);
        if (validOwnEvents.length >= 1 || validDialogueEvents.length >= 2) {
          try {
            const compatScopes = expandQqCompatibleScopes(scopeKey);
            const compatHolders = compatScopes.map(() => '?').join(', ');
            const wcFlag = isWechatGroupId(gid) ? 1 : 0;
            const existingFacts = isPrivate
              ? db.prepareCached(`
                  SELECT category, fact_key AS factKey, content FROM memory_facts
                  WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
                    AND (owner_uid = ? OR scope IN (${compatHolders}))
                    AND COALESCE(visibility, 'public') = 'dm'
                    AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%'))
                  ORDER BY importance DESC, updated_at DESC LIMIT 20
                `).all(uid, ...compatScopes, wcFlag, wcFlag)
              : db.prepareCached(`
                  SELECT category, fact_key AS factKey, content FROM memory_facts
                  WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
                    AND owner_uid = ? AND scope IN (${compatHolders}, 'global')
                    AND COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'
                  ORDER BY importance DESC, updated_at DESC LIMIT 20
                `).all(uid, ...compatScopes);
            const rawLlm = await llmConsolidate({
              groupId: gid,
              userId: uid,
              nickname: sanitizeDisplayName(cur.nickname, 40) || uid,
              messages: validOwnEvents.map((e) => ({ text: e.text, ts: e.createdAt })),
              dialogueEvents: validDialogueEvents,
              peerDirectory: ctxBundle.peerDirectory,
              existingFacts,
              batchMeta: page ? {
                ...(batchMeta || {}),
                fromTs: page.fromTs || validOwnEvents[0]?.createdAt || 0,
                toTs: page.toTs || validOwnEvents[validOwnEvents.length - 1]?.createdAt || 0,
                ownCount: validOwnEvents.length,
                dialogueCount: validDialogueEvents.length,
                cursorStart: page.cursor,
                cursorEnd: page.end,
              } : (batchMeta || null),
              stats: {
                msgCount: Math.max(Number(cur.msg_count) || 0, validOwnEvents.length),
                interactionCount: Number(cur.interaction_count) || 0,
                affinity: Number(cur.affinity) || 0,
              },
              currentProfile: {
                scope: scopeKey,
                relation: isPrivate ? cur.dm_relation : cur.relation,
                summary: isPrivate ? cur.dm_summary : cur.summary,
                aliases: safeParseJsonArray(cur.aliases_json, 8).filter((a) => !STOP_TAGS.has(String(a || '').toLowerCase())),
                tags: safeParseJsonArray(cur.tags_json, 8).filter((t) => isCleanTagToken(t)),
                jokes: safeParseJsonArray(cur.jokes_json, 12),
              },
            });
            if (rawLlm && typeof rawLlm === 'object') {
              if (rawLlm.skipped === true) {
                insufficientEvents = true;
              } else {
                llmResult = rawLlm;
              }
            }
          } catch (err) {
            llmFallbackReason = String(err?.message ?? err).slice(0, 160);
            if (recordDlqOnError && !isSyntheticBootstrap) {
              const dlqRes = enqueueDlq({
                taskType: 'member_consolidate_llm',
                scope: scopeKey,
                groupId: gid,
                userId: uid,
                payload: { groupId: gid, userId: uid, profileGen: commitProfileGen },
                errorMessage: llmFallbackReason,
                nowMs,
              });
              if (dlqRes.ok) dlqId = dlqRes.id;
            }
            log(`[memory-sqlite] 单人画像语义归纳降级为本地规则${dlqId ? ` (已入 DLQ #${dlqId})` : ''}: ${llmFallbackReason}`);
          }
        } else {
          insufficientEvents = true;
        }
      } else {
        insufficientEvents = true;
      }
    }
    if (requireLlmEvents && insufficientEvents) {
      return {
        ok: true,
        mode: 'skipped',
        noEvents: true,
        insufficientEvents: true,
        tagsAdded: 0,
        factsAdded: 0,
        addedFacts: [],
      };
    }
    // 从缺行开始的私聊整理若模型调用异常，不强行落库半成品档案，也不解除好友隐藏
    if (isSyntheticBootstrap && llmFallbackReason) {
      return {
        ok: false,
        reason: 'llm_failed_no_bootstrap',
        error: `AI 整理暂不可用，未新建私聊档案：${llmFallbackReason}`,
        llmFallbackReason,
        tagsAdded: 0,
        factsAdded: 0,
        addedFacts: [],
      };
    }
    // 缺行整理期间若用户显式删除/隐藏了该好友，取消建档，避免撤销删除操作
    if (isSyntheticBootstrap && (Number(getProfileDeleteEpoch(gid, uid)) || 0) !== startDeleteEpoch) {
      return {
        ok: false,
        reason: 'profile_deleted',
        error: '该成员私聊画像档案在整理期间已被删除，已取消建档',
        tagsAdded: 0,
        factsAdded: 0,
        addedFacts: [],
      };
    }
    // 已有行在提交阶段严禁再次补建且校验 profile_gen；缺行请求在提交前亦要求仍为缺行，防止并发新建被旧上下文覆盖
    if (page && !isSyntheticBootstrap && privateCursor(gid, uid, commitProfileGen) !== page.cursor) return { ok: false, reason: 'page_already_processed', error: '本批聊天历史已由其他整理请求处理，请重试', factsAdded: 0, tagsAdded: 0 };
    const res = consolidateMember({
      groupId: gid,
      userId: uid,
      nowMs,
      llmResult,
      forceOverwrite,
      allowBootstrapPrivate: isSyntheticBootstrap && allowBootstrapPrivate,
      requireAbsentBeforeBootstrap: isSyntheticBootstrap,
      expectedProfileGen: commitProfileGen,
      pageBundle: page?.bundle || null,
    });
    // Failed, filtered, hollow and stale results never consume history.
    if (page && res?.ok && res.mode === 'llm' && !llmFallbackReason && !insufficientEvents) {
      const curAfter = selectProfileForConsolidation(gid, uid);
      if (curAfter) {
        db.prepareCached(`INSERT INTO member_consolidation_watermarks(group_id,user_id,profile_gen,last_event_id) VALUES(?,?,?,?)
          ON CONFLICT(group_id,user_id) DO UPDATE SET profile_gen=excluded.profile_gen,last_event_id=excluded.last_event_id`)
          .run(gid, uid, String(curAfter.profile_gen || ''), page.end);
        if (isPrivate) {
          res.processedPrivateEvents = page.bundle.ownEvents.length;
          res.pendingPrivateEvents = privatePendingCount(gid, uid, page.end);
        } else {
          res.processedGroupEvents = page.bundle.ownEvents.length;
          res.pendingGroupEvents = groupPendingCount(gid, uid, page.end);
        }
      }
    } else if (page && res?.ok) {
      if (isPrivate) res.pendingPrivateEvents = privatePendingCount(gid, uid, page.cursor);
      else res.pendingGroupEvents = groupPendingCount(gid, uid, page.cursor);
    }
    if (insufficientEvents && res && typeof res === 'object') {
      res.insufficientEvents = true;
    }
    if (llmFallbackReason) {
      res.llmFallbackReason = llmFallbackReason;
      if (dlqId) res.dlqId = dlqId;
    }
    return res;
    } finally {
      if (isSyntheticBootstrap) {
        try { unpinProfileDeleteEpoch(gid, uid); } catch {}
      }
    }
  }

  // 控制台、夜间队列、刷新和 DLQ 共用同一把成员锁，先占位再重置水位或调用模型。
  const consolidatingMembers = new Set();
  async function consolidateMemberAsync(options = {}) {
    const key = JSON.stringify([normalizeProfileGroupId(options.groupId), normalizeProfileUserId(options.userId)]);
    if (consolidatingMembers.has(key)) {
      return { ok: false, reason: 'already_running', error: '该成员正在整理，请稍后查看进度。' };
    }
    consolidatingMembers.add(key);
    try {
      return await consolidateMemberBatches(options);
    } finally {
      consolidatingMembers.delete(key);
    }
  }

  async function consolidateMemberBatches(options) {
    const {
      groupId = '',
      userId = '',
      nowMs = Date.now(),
      llmConsolidate = null,
      forceOverwrite = false,
      drainAllBatches = false,
      resetWatermark = false,
      maxBatches = 25,
    } = options;
    const gid = normalizeProfileGroupId(groupId);
    const uid = normalizeProfileUserId(userId);
    if (resetWatermark && gid && uid && !isClosed()) {
      try {
        db.prepareCached('DELETE FROM member_consolidation_watermarks WHERE group_id = ? AND user_id = ?').run(gid, uid);
      } catch {}
    }

    if (!drainAllBatches || typeof llmConsolidate !== 'function') {
      const single = await consolidateMemberSingleBatchAsync(options);
      if (single?.ok) {
        try { rebuildWikiPages({ nowMs, maxPages: 16 }); } catch {}
      }
      return single;
    }

    const isPrivate = isPrivateProfileGroupId(gid);
    const curStart = selectProfileForConsolidation(gid, uid);
    const startGen = String(curStart?.profile_gen || '').trim();
    let expectedGen = options.expectedProfileGen || startGen;
    const startCursor = curStart ? privateCursor(gid, uid, startGen) : 0;
    const initialPending = curStart
      ? (isPrivate ? privatePendingCount(gid, uid, startCursor) : groupPendingCount(gid, uid, startCursor))
      : 0;
    if (curStart && startCursor > 0 && initialPending === 0) {
      return {
        ok: true,
        mode: 'up_to_date',
        noEvents: true,
        batchesProcessed: 0,
        totalProcessedEvents: 0,
        tagsAdded: 0,
        aliasesAdded: 0,
        jokesAdded: 0,
        factsAdded: 0,
        relationsAdded: 0,
        addedFacts: [],
        pendingGroupEvents: 0,
        pendingPrivateEvents: 0,
        relation: isPrivate ? curStart.dm_relation : curStart.relation,
        summary: isPrivate ? curStart.dm_summary : curStart.summary,
      };
    }
    const batchUnit = isPrivate ? 25 : 60;
    const estimatedTotalBatches = Math.max(1, Math.ceil(initialPending / batchUnit));
    const cap = Math.max(1, Math.min(40, Math.round(Number(maxBatches) || 25)));

    let batchesProcessed = 0;
    let totalProcessedEvents = 0;
    let lastRes = null;
    const agg = {
      tagsAdded: 0,
      dirtyTagsRemoved: 0,
      aliasesAdded: 0,
      jokesAdded: 0,
      factsAdded: 0,
      relationsAdded: 0,
      addedFacts: [],
      relationUpdated: false,
      summaryUpdated: false,
    };

    for (let b = 1; b <= cap; b += 1) {
      const stepRes = await consolidateMemberSingleBatchAsync({
        ...options,
        nowMs: Date.now(),
        forceOverwrite: b === 1 ? forceOverwrite : false,
        allowBootstrapPrivate: b === 1 && options.allowBootstrapPrivate === true,
        expectedProfileGen: expectedGen,
        batchMeta: { batchIndex: b, estimatedTotalBatches },
      });
      lastRes = stepRes;
      if (!stepRes?.ok) {
        if (batchesProcessed === 0) return stepRes;
        break;
      }
      if (stepRes.mode === 'up_to_date') {
        if (batchesProcessed === 0) return stepRes;
        break;
      }
      // 规则降级也可能写入事实或标签。先汇总已落库的数据，再单独判断 LLM 水位是否推进。
      agg.tagsAdded += Number(stepRes.tagsAdded) || 0;
      agg.dirtyTagsRemoved += Number(stepRes.dirtyTagsRemoved) || 0;
      agg.aliasesAdded += Number(stepRes.aliasesAdded) || 0;
      agg.jokesAdded += Number(stepRes.jokesAdded) || 0;
      agg.factsAdded += Number(stepRes.factsAdded) || 0;
      agg.relationsAdded += Number(stepRes.relationsAdded) || 0;
      if (Array.isArray(stepRes.addedFacts)) agg.addedFacts.push(...stepRes.addedFacts);
      if (stepRes.relationUpdated) agg.relationUpdated = true;
      if (stepRes.summaryUpdated) agg.summaryUpdated = true;
      const processed = Number(isPrivate ? stepRes.processedPrivateEvents : stepRes.processedGroupEvents) || 0;
      if (stepRes.mode !== 'llm' || stepRes.llmFallbackReason || stepRes.insufficientEvents || !processed) {
        if (stepRes.mode === 'rule' && !stepRes.llmFallbackReason && !stepRes.insufficientEvents) {
          stepRes.llmFallbackReason = '模型未返回可用的画像内容';
        }
        if (batchesProcessed === 0) {
          try { rebuildWikiPages({ nowMs: Date.now(), maxPages: 16 }); } catch {}
          return { ...stepRes, batchesProcessed: 0, totalProcessedEvents: 0 };
        }
        const reason = stepRes.llmFallbackReason || (stepRes.insufficientEvents ? '可用发言不足' : '未推进历史水位');
        lastRes = {
          ...stepRes, ok: false, reason: stepRes.llmFallbackReason ? 'llm_fallback' : 'no_progress',
          error: `本批未推进，${stepRes.llmFallbackReason ? '已回退本地规则，' : ''}原因：${reason}`,
        };
        break;
      }
      batchesProcessed += 1;
      totalProcessedEvents += processed;

      const remaining = Number(isPrivate ? stepRes.pendingPrivateEvents : stepRes.pendingGroupEvents) || 0;
      if (!expectedGen) expectedGen = selectProfileForConsolidation(gid, uid)?.profile_gen || '';
      if (typeof options.onProgress === 'function') {
        options.onProgress({ batchesProcessed, totalProcessedEvents, remaining });
      }
      if (remaining <= 0) break;
    }

    // 先前各批已经提交，后续档案失效不应丢掉已提交的统计与待索引事实。
    if (lastRes?.ok || lastRes?.mode === 'rule') {
      try { rebuildWikiPages({ nowMs: Date.now(), maxPages: 16 }); } catch {}
    }
    if (!lastRes?.ok) return { ...lastRes, ...agg, ok: false, batchesProcessed, totalProcessedEvents };
    const curEnd = selectProfileForConsolidation(gid, uid);
    const endCursor = curEnd ? privateCursor(gid, uid, String(curEnd.profile_gen || '').trim()) : 0;
    const remainingAfter = curEnd
      ? (isPrivate ? privatePendingCount(gid, uid, endCursor) : groupPendingCount(gid, uid, endCursor))
      : 0;

    return {
      ...lastRes,
      ...agg,
      mode: 'llm',
      batchesProcessed,
      totalProcessedEvents,
      ...(isPrivate ? { pendingPrivateEvents: remainingAfter } : { pendingGroupEvents: remainingAfter }),
    };
  }

  function scanScopeConflicts(canonSc, nowMs) {
    const compat = expandQqCompatibleScopes(canonSc);
    const rows = db.prepareCached(`
      SELECT * FROM memory_facts
      WHERE scope IN (${compat.map(() => '?').join(', ')}) AND archived = 0
      ORDER BY updated_at DESC LIMIT 120
    `).all(...compat);
    if (rows.length < 2) return 0;
    const bigramMap = new Map();
    for (const r of rows) bigramMap.set(r.id, extractBigramsAndWords(r.content));
    let added = 0;
    for (let i = 0; i < rows.length; i += 1) {
      added += maybeRecordConflict(rows[i], rows.slice(i + 1), nowMs, bigramMap);
    }
    return added;
  }

  function listCanonicalFactScopes() {
    const rawScopes = db.prepareCached(`SELECT DISTINCT scope FROM memory_facts WHERE archived = 0`).all()
      .map((r) => String(r.scope || '').trim())
      .filter(Boolean);
    return [...new Set(rawScopes.map((sc) => sc.replace(/^qq:(?=(?:group|private):)/i, '')))];
  }

  function flushBacklog({ nowMs = Date.now() } = {}) {
    if (isClosed()) return { ok: false };
    const sleep = runSleepConsolidation({ nowMs });
    let newConflicts = 0;
    for (const canonSc of listCanonicalFactScopes()) {
      newConflicts += scanScopeConflicts(canonSc, nowMs);
    }
    writeAudit('flush', 'system', 'global', 'all', `消化积压：更新画像 ${sleep.updatedProfiles}，新发现冲突 ${newConflicts}`, nowMs);
    return { ok: true, sleep, newConflicts };
  }

  async function flushBacklogAsync({ nowMs = Date.now() } = {}) {
    if (isClosed()) return { ok: false };
    const sleep = runSleepConsolidation({ nowMs });
    await new Promise((resolve) => setImmediate(resolve));
    if (isClosed()) return { ok: false };
    let newConflicts = 0;
    const canonScopes = listCanonicalFactScopes();
    for (let idx = 0; idx < canonScopes.length; idx += 1) {
      if (isClosed()) return { ok: false };
      newConflicts += scanScopeConflicts(canonScopes[idx], nowMs);
      if ((idx + 1) % 3 === 0 && idx + 1 < canonScopes.length) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    if (isClosed()) return { ok: false };
    writeAudit('flush', 'system', 'global', 'all', `消化积压：更新画像 ${sleep.updatedProfiles}，新发现冲突 ${newConflicts}`, nowMs);
    return { ok: true, sleep, newConflicts };
  }

  return {
    runSleepConsolidation,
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
