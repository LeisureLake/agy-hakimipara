import { publicKnowledgeFilter, supportsKnowledgeChecks, sleepFactWriter } from '../v5/sleep-knowledge.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 猫的记忆：结构化 Wiki 知识页、DLQ 死信队列、增量水位线、关系图谱边与冲突裁决 (src/memory/wiki-dlq-and-relations.js)
 *
 * 从 src/memory-sqlite.js 抽离的高内聚子域模块：
 * - Wiki 合成与检索：upsertWikiPageRow / synthesizeWikiPagesInTx / getWikiPage / listWikiPages / rebuildWikiPages
 * - Sleep 死信队列 (DLQ)：enqueueDlq / listDlq / getDlqStats / discardDlqItem / replayDlqItem / replayAllPendingDlq
 * - 增量水位线：getWatermark / setWatermark / listWatermarks
 * - 人物关系与群画像摘要：upsertRelation / deleteRelation / getGroupMemory / saveGroupMemory / getGroupDetail
 * - 记忆冲突列表与事务裁决：listConflicts / resolveConflict
 */
import { groundSleepFact } from '../cat-memory-v20.js';
import { filterEventsWithAntiFeedbackFirewall } from './text-and-member-heuristics.js';
import { createWikiPages } from '../v5/wiki-pages.js';
function createDeadLetters({ isClosed, db, log }) {
    function enqueueDlq({ taskType = 'sleep_scope_llm', scope = '', groupId = '', userId = '', payload = {}, errorMessage = '', nowMs = Date.now(), } = {}) {
        if (isClosed())
            return { ok: false };
        try {
            const res = db
                .prepareCached(`
        INSERT INTO memory_dlq(task_type, scope, group_id, user_id, payload_json, error_message, retry_count, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)
      `)
                .run(String(taskType || 'sleep_scope_llm').slice(0, 48), String(scope || '').slice(0, 96), String(groupId || '').slice(0, 64), String(userId || '').slice(0, 64), JSON.stringify(payload ?? {}), String(errorMessage || 'unknown error').slice(0, 500), nowMs, nowMs);
            return { ok: true, id: Number(res.lastInsertRowid) };
        }
        catch (err) {
            log(`[memory-sqlite] 写入 DLQ 死信队列失败: ${err instanceof Error ? err.message : err}`);
            return { ok: false };
        }
    }
    function listDlq({ status = 'pending', limit = 50 } = {}) {
        if (isClosed())
            return [];
        const cap = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
        const cleanSt = String(status || '').trim();
        const rows = !cleanSt || cleanSt === 'all'
            ? db.prepareCached(`SELECT * FROM memory_dlq ORDER BY id DESC LIMIT ?`).all(cap)
            : db
                .prepareCached(`SELECT * FROM memory_dlq WHERE status = ? ORDER BY id DESC LIMIT ?`)
                .all(cleanSt, cap);
        return rows.map((r) => {
            let payload = {};
            try {
                payload = JSON.parse(r.payload_json || '{}');
            }
            catch (cause) {
                fallbackChannel.publish('memory.wiki-dlq-and-relations:lookup:listDlq.parse', cause);
            }
            return {
                id: Number(r.id),
                taskType: r.task_type,
                scope: r.scope,
                groupId: r.group_id,
                userId: r.user_id,
                errorMessage: r.error_message,
                retryCount: Number(r.retry_count) || 0,
                status: r.status,
                createdAt: Number(r.created_at) || 0,
                updatedAt: Number(r.updated_at) || 0,
                payload,
            };
        });
    }
    function getDlqStats() {
        if (isClosed())
            return { pending: 0, replayed: 0, discarded: 0, wikiPages: 0 };
        const rows = db
            .prepareCached(`SELECT status, COUNT(*) AS cnt FROM memory_dlq GROUP BY status`)
            .all();
        const out = { pending: 0, replayed: 0, discarded: 0, wikiPages: 0 };
        for (const r of rows)
            out[r.status] = Number(r.cnt) || 0;
        const wk = db.prepareCached(`SELECT COUNT(*) AS cnt FROM memory_wiki`).get();
        out.wikiPages = Number(wk?.cnt) || 0;
        return out;
    }
    function discardDlqItem(id, nowMs = Date.now()) {
        if (isClosed())
            return false;
        const res = db
            .prepareCached(`UPDATE memory_dlq SET status = 'discarded', updated_at = ? WHERE id = ?`)
            .run(nowMs, Number(id));
        return (Number(res.changes) || 0) > 0;
    }
    return { enqueueDlq, listDlq, getDlqStats, discardDlqItem };
}
function createWatermarks({ isClosed, expandQqCompatibleScopes, db }) {
    function getWatermark(scope = '') {
        if (isClosed())
            return null;
        const sc = String(scope || '').trim();
        if (!sc)
            return null;
        const compat = expandQqCompatibleScopes(sc);
        const holders = compat.map(() => '?').join(', ');
        const row = db
            .prepareCached(`
      SELECT * FROM memory_watermarks WHERE scope IN (${holders})
      ORDER BY last_event_id DESC LIMIT 1
    `)
            .get(...compat);
        if (!row)
            return null;
        return {
            scope: row.scope,
            lastEventId: Number(row.last_event_id) || 0,
            lastEventTs: Number(row.last_event_ts) || 0,
            processedBatches: Number(row.processed_batches) || 0,
            updatedAt: Number(row.updated_at) || 0,
        };
    }
    function setWatermark(scope = '', { lastEventId = 0, lastEventTs = 0, incrementBatch = true, nowMs = Date.now() } = {}) {
        if (isClosed())
            return false;
        const sc = String(scope || '').trim();
        const evId = Math.max(0, Math.round(Number(lastEventId) || 0));
        if (!sc || evId <= 0)
            return false;
        const evTs = Math.max(0, Math.round(Number(lastEventTs) || 0));
        const inc = incrementBatch ? 1 : 0;
        db.prepareCached(`
      INSERT INTO memory_watermarks(scope, last_event_id, last_event_ts, processed_batches, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(scope) DO UPDATE SET
        last_event_id = MAX(memory_watermarks.last_event_id, excluded.last_event_id),
        last_event_ts = MAX(memory_watermarks.last_event_ts, excluded.last_event_ts),
        processed_batches = memory_watermarks.processed_batches + ?,
        updated_at = excluded.updated_at
    `).run(sc, evId, evTs, inc, nowMs, inc);
        return true;
    }
    function listWatermarks({ limit = 50 } = {}) {
        if (isClosed())
            return [];
        const cap = Math.min(200, Math.max(1, Math.round(Number(limit) || 50)));
        const rows = db
            .prepareCached(`SELECT * FROM memory_watermarks ORDER BY updated_at DESC LIMIT ?`)
            .all(cap);
        return rows.map((r) => {
            const compat = expandQqCompatibleScopes(r.scope);
            const pendingEvents = Number(db
                .prepareCached(`
        SELECT COUNT(*) AS c FROM raw_events
        WHERE scope IN (${compat.map(() => '?').join(', ')}) AND id > ? AND is_self = 0
      `)
                .get(...compat, r.last_event_id)?.c) || 0;
            return {
                scope: r.scope,
                lastEventId: Number(r.last_event_id) || 0,
                lastEventTs: Number(r.last_event_ts) || 0,
                processedBatches: Number(r.processed_batches) || 0,
                pendingEvents,
                updatedAt: Number(r.updated_at) || 0,
            };
        });
    }
    return { getWatermark, setWatermark, listWatermarks };
}
function createGroups({ isClosed, expandQqCompatibleScopes, db, writeAudit }) {
    function getGroupMemory(scope = 'global') {
        if (isClosed())
            return { scope, summary: '', updatedAt: 0 };
        const sc = String(scope || 'global').trim() || 'global';
        const compatScopes = expandQqCompatibleScopes(sc);
        const scopePlaceholders = compatScopes.map(() => '?').join(', ');
        const row = db
            .prepareCached(`
      SELECT scope, summary, updated_at FROM group_memories
      WHERE scope IN (${scopePlaceholders})
      ORDER BY (CASE WHEN summary <> '' THEN 0 ELSE 1 END), updated_at DESC
      LIMIT 1
    `)
            .get(...compatScopes);
        return row
            ? { scope: sc, summary: row.summary || '', updatedAt: row.updated_at || 0 }
            : { scope: sc, summary: '', updatedAt: 0 };
    }
    function saveGroupMemory({ scope = 'global', summary = '', nowMs = Date.now() } = {}) {
        if (isClosed())
            return false;
        const sc = String(scope || 'global').trim() || 'global';
        const clean = String(summary || '')
            .trim()
            .slice(0, 400);
        db.prepareCached(`
      INSERT INTO group_memories(scope, summary, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(scope) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at
    `).run(sc, clean, nowMs);
        writeAudit('update', 'group', sc, sc, `更新群画像摘要（${clean.length} 字）`, nowMs);
        return true;
    }
    function getGroupDetail(scope = 'global') {
        if (isClosed())
            return { ok: false };
        const sc = String(scope || 'global').trim() || 'global';
        const compatScopes = expandQqCompatibleScopes(sc);
        const scopePlaceholders = compatScopes.map(() => '?').join(', ');
        const meta = getGroupMemory(sc);
        const facts = db
            .prepareCached(`
      SELECT * FROM memory_facts WHERE ${publicKnowledgeFilter('', supportsKnowledgeChecks(db))} AND scope IN (${scopePlaceholders}) AND archived = 0 AND COALESCE(visibility, 'public') <> 'dm'
      ORDER BY importance DESC, updated_at DESC LIMIT 120
    `)
            .all(...compatScopes);
        const archivedFacts = db
            .prepareCached(`
      SELECT * FROM memory_facts WHERE ${publicKnowledgeFilter('', supportsKnowledgeChecks(db))} AND scope IN (${scopePlaceholders}) AND archived = 1 AND COALESCE(visibility, 'public') <> 'dm'
      ORDER BY updated_at DESC LIMIT 80
    `)
            .all(...compatScopes);
        return {
            ok: true,
            scope: sc,
            summary: meta.summary,
            updatedAt: meta.updatedAt,
            facts,
            archivedFacts,
        };
    }
    return { getGroupMemory, saveGroupMemory, getGroupDetail };
}
function createRelations({ isClosed, db, writeAudit }) {
    function upsertRelation({ scope = '', ownerUid = '', targetUid = '', targetName = '', relation = '', note = '', nowMs = Date.now(), } = {}) {
        if (isClosed())
            return { ok: false };
        const cleanOwner = String(ownerUid || '')
            .trim()
            .slice(0, 48);
        const cleanRel = String(relation || '')
            .trim()
            .slice(0, 40);
        const cleanTargetName = String(targetName || '')
            .trim()
            .slice(0, 40);
        const cleanTargetUid = String(targetUid || '')
            .trim()
            .slice(0, 48);
        if (!cleanOwner || !cleanRel || (!cleanTargetName && !cleanTargetUid))
            return { ok: false };
        const sc = String(scope || '')
            .trim()
            .slice(0, 64);
        const cleanNote = String(note || '')
            .trim()
            .slice(0, 160);
        const existing = cleanTargetUid
            ? db
                .prepareCached(`SELECT id FROM member_relations WHERE scope = ? AND owner_uid = ? AND target_uid = ? LIMIT 1`)
                .get(sc, cleanOwner, cleanTargetUid)
            : db
                .prepareCached(`SELECT id FROM member_relations WHERE scope = ? AND owner_uid = ? AND target_uid = '' AND target_name = ? LIMIT 1`)
                .get(sc, cleanOwner, cleanTargetName);
        if (existing?.id) {
            db.prepareCached(`
        UPDATE member_relations
        SET target_name = CASE WHEN ? <> '' THEN ? ELSE target_name END,
            relation = ?,
            note = CASE WHEN ? <> '' THEN ? ELSE note END,
            updated_at = ?
        WHERE id = ?
      `).run(cleanTargetName, cleanTargetName, cleanRel, cleanNote, cleanNote, nowMs, existing.id);
            writeAudit('update', 'relation', sc, cleanOwner, `${cleanRel} -> ${cleanTargetName || cleanTargetUid}`, nowMs);
            return { ok: true, id: Number(existing.id), updated: true };
        }
        const res = db
            .prepareCached(`
      INSERT INTO member_relations(scope, owner_uid, target_uid, target_name, relation, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
            .run(sc, cleanOwner, cleanTargetUid, cleanTargetName, cleanRel, cleanNote, nowMs, nowMs);
        writeAudit('add', 'relation', sc, cleanOwner, `${cleanRel} -> ${cleanTargetName || cleanTargetUid}`, nowMs);
        return { ok: true, id: Number(res.lastInsertRowid) };
    }
    function deleteRelation(id) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const res = db.prepareCached(`DELETE FROM member_relations WHERE id = ?`).run(numId);
        if (res.changes > 0)
            writeAudit('delete', 'relation', '', String(numId), '移除人物关系边');
        return res.changes > 0;
    }
    return { upsertRelation, deleteRelation };
}
function createConflicts({ isClosed, db, archiveFact, writeAudit, markHasSupersededFacts }) {
    function listConflicts({ status = 'pending', limit = 40 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(100, Math.max(1, Number(limit) || 40));
        const st = String(status || 'pending').trim();
        const visible = `SELECT c.* FROM memory_conflicts c
      JOIN memory_facts l ON l.id=c.left_fact_id JOIN memory_facts r ON r.id=c.right_fact_id
      WHERE ${publicKnowledgeFilter('l', supportsKnowledgeChecks(db))} AND ${publicKnowledgeFilter('r', supportsKnowledgeChecks(db))}`;
        const rows = st === 'all'
            ? db
                .prepareCached(`${visible} ORDER BY c.created_at DESC, c.id DESC LIMIT ?`)
                .all(lim)
            : db
                .prepareCached(`${visible} AND c.status = ? ORDER BY c.created_at DESC, c.id DESC LIMIT ?`)
                .all(st, lim);
        const getFact = db.prepareCached(`SELECT * FROM memory_facts WHERE id = ?`);
        return rows.map((c) => ({
            id: c.id,
            scope: c.scope,
            ownerUid: c.owner_uid,
            factKey: c.fact_key,
            reason: c.reason,
            status: c.status,
            resolution: c.resolution,
            createdAt: c.created_at,
            resolvedAt: c.resolved_at,
            leftFact: getFact.get(c.left_fact_id) || null,
            rightFact: getFact.get(c.right_fact_id) || null,
        }));
    }
    function resolveConflict({ id, resolution = 'keep_left', nowMs = Date.now(), } = {}) {
        if (isClosed())
            return { ok: false };
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return { ok: false };
        const c = db.prepareCached(`SELECT * FROM memory_conflicts WHERE id = ?`).get(numId);
        if (!c || c.status !== 'pending')
            return { ok: false };
        const resMode = String(resolution || '').trim();
        if (!['keep_left', 'keep_right', 'archive_both', 'keep_both'].includes(resMode))
            return { ok: false };
        db.exec('SAVEPOINT resolve_memory_conflict');
        try {
            const left = c.left_fact_id;
            const right = c.right_fact_id;
            if (db
                .prepareCached('SELECT count(*) AS n FROM memory_facts WHERE id IN (?,?) AND archived=0')
                .get(left, right)?.n !== 2) {
                throw new Error('冲突事实已变更');
            }
            for (const [drop, keep, mode] of [
                [right, left, 'keep_left'],
                [left, right, 'keep_right'],
            ]) {
                if (resMode !== mode && resMode !== 'archive_both')
                    continue;
                if (!archiveFact(drop, nowMs))
                    throw new Error('归档失败');
                if (resMode === mode)
                    db.prepareCached('UPDATE memory_facts SET superseded_by=? WHERE id=?').run(keep, drop);
            }
            db.prepareCached(`UPDATE memory_conflicts SET status='resolved', resolution=?, resolved_at=? WHERE id=?`).run(resMode, nowMs, numId);
            writeAudit('resolve', 'conflict', c.scope, String(numId), `冲突裁决 ${resMode} · 左 #${left} · 右 #${right}`, nowMs);
            db.exec('RELEASE resolve_memory_conflict');
            if (resMode.startsWith('keep_') && resMode !== 'keep_both')
                markHasSupersededFacts();
        }
        catch (err) {
            db.exec('ROLLBACK TO resolve_memory_conflict; RELEASE resolve_memory_conflict');
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        return { ok: true, id: numId, resolution: resMode };
    }
    return { listConflicts, resolveConflict };
}
function sleepReplayScope(row, payload) {
    const sc = row.scope || payload.scope || '';
    if (typeof sc !== 'string' || (payload.scope && payload.scope !== sc))
        return '';
    return /^(?:(?:qq|wechat):)?(?:group|private):[1-9]\d*$/i.test(sc) ? sc : '';
}
// QQ aliases share recall, but each raw stream has its own write cursor.
function sleepBatchCovered(db, sc, payload) {
    if (!payload.maxEventId)
        return false;
    return Boolean(db.prepareCached('SELECT 1 FROM memory_watermarks WHERE scope = ? AND last_event_id >= ?').get(sc, payload.maxEventId));
}
function createReplay({ isClosed, db, writeAudit, addFact, consolidateMemberAsync }, { saveGroupMemory }, { setWatermark }) {
    const active = new Set();
    function persist(sc, payload, events, out, nowMs) {
        let factsAdded = 0;
        const privM = /^(?:(?:qq|wechat):)?private:(\d+)/i.exec(sc);
        const isPriv = Boolean(privM);
        const prepare = sleepFactWriter(sc, events, nowMs);
        for (const f of Array.isArray(out?.facts) ? out.facts : []) {
            const gCheck = groundSleepFact(f?.content, events);
            if (!gCheck.ok) {
                writeAudit('ground_reject', 'fact', sc, '', `${gCheck.reason}: ${String(f?.content || '').slice(0, 72)}`, nowMs);
                continue;
            }
            const prepared = prepare(f, gCheck.quote);
            const added = addFact(prepared);
            if (added.ok && prepared.scope === 'global') {
                writeAudit('promote', 'fact', sc, prepared.factKey, '公共知识卡片', nowMs);
            }
            if (added.ok && !added.merged)
                factsAdded += 1;
        }
        if (!isPriv && out?.summary)
            saveGroupMemory({ scope: sc, summary: out.summary, nowMs });
        if (payload.maxEventId) {
            setWatermark(sc, {
                lastEventId: payload.maxEventId,
                lastEventTs: payload.maxEventTs || nowMs,
                nowMs,
            });
        }
        return factsAdded;
    }
    async function replaySleep(row, payload, run, nowMs) {
        const sc = sleepReplayScope(row, payload);
        if (!sc)
            throw new Error('dlq_invalid_scope');
        if (payload.maxEventId !== undefined && (!Number.isSafeInteger(payload.maxEventId) || payload.maxEventId < 0))
            throw new Error('dlq_invalid_cursor');
        const id = Number(row.id);
        const { events } = filterEventsWithAntiFeedbackFirewall(payload.events || []);
        const out = sleepBatchCovered(db, sc, payload) ? null : await run({ scope: sc, events });
        if (isClosed())
            return { ok: false, error: 'closed' };
        // Claim the unchanged payload and commit derived data atomically. Never hold
        // the SQLite write lock while waiting for inference.
        db.exec('SAVEPOINT replay_sleep');
        try {
            const claimed = db.prepareCached(`
        UPDATE memory_dlq SET status='replayed', retry_count=retry_count+1, error_message='', updated_at=?
        WHERE id=? AND status='pending' AND scope=? AND payload_json=?
      `).run(nowMs, id, row.scope, row.payload_json);
            if (!Number(claimed.changes)) {
                const current = db.prepareCached('SELECT status FROM memory_dlq WHERE id=?').get(id);
                db.exec('RELEASE replay_sleep');
                if (current?.status === 'pending')
                    return { ok: false, id, error: 'dlq_source_changed_retry' };
                return { ok: true, id, discarded: current?.status !== 'replayed', factsAdded: 0 };
            }
            const factsAdded = out && !sleepBatchCovered(db, sc, payload) ? persist(sc, payload, events, out, nowMs) : 0;
            db.exec('RELEASE replay_sleep');
            return { ok: true, id, factsAdded };
        }
        catch (error) {
            db.exec('ROLLBACK TO replay_sleep; RELEASE replay_sleep');
            throw error;
        }
    }
    return async function replayDlqItem(id, { llmConsolidate = null, llmMemberConsolidate = null, nowMs = Date.now() } = {}) {
        if (isClosed())
            return { ok: false, error: 'closed' };
        const jobId = Number(id);
        const row = db.prepareCached(`SELECT * FROM memory_dlq WHERE id = ?`).get(jobId);
        if (!row)
            return { ok: false, error: 'dlq_item_not_found' };
        if (row.status !== 'pending')
            return { ok: true, id: jobId, discarded: row.status === 'discarded', factsAdded: 0 };
        if (active.has(jobId))
            return { ok: false, id: jobId, error: 'dlq_busy' };
        let payload = {};
        try {
            payload = JSON.parse(row.payload_json || '{}');
        }
        catch (cause) {
            fallbackChannel.publish('memory.wiki-dlq-and-relations:lookup:replayDlqItem.parse', cause);
            return { ok: false, id: jobId, error: 'dlq_invalid_payload' };
        }
        active.add(jobId);
        try {
            let factsAdded = 0;
            if (row.task_type === 'sleep_scope_llm') {
                if (typeof llmConsolidate !== 'function')
                    throw new Error('llmConsolidate 未配置');
                return await replaySleep(row, payload, llmConsolidate, nowMs);
            }
            else if (row.task_type === 'member_consolidate_llm') {
                const fn = llmMemberConsolidate || llmConsolidate;
                if (typeof fn !== 'function')
                    throw new Error('llmMemberConsolidate 未配置');
                const cr = await consolidateMemberAsync({
                    groupId: row.group_id || payload.groupId,
                    userId: row.user_id || payload.userId,
                    nowMs,
                    llmConsolidate: fn,
                    recordDlqOnError: false,
                    expectedProfileGen: String(payload.profileGen || ''),
                });
                if (cr?.reason === 'member_busy')
                    return { ok: false, id: jobId, reason: cr.reason, error: '该成员正在整理，请稍后重试' };
                if (cr?.ok === false && ['profile_not_found', 'profile_replaced'].includes(String(cr.reason))) {
                    db.prepareCached(`
            UPDATE memory_dlq SET status = 'discarded', retry_count = retry_count + 1, error_message = ?, updated_at = ?
            WHERE id = ?
          `).run(String(cr.error || cr.reason).slice(0, 500), nowMs, jobId);
                    return { ok: true, id: jobId, discarded: true, factsAdded: 0 };
                }
                if (cr?.llmFallbackReason)
                    throw new Error(cr.llmFallbackReason);
                factsAdded = Number(cr?.factsAdded) || 0;
            }
            else {
                throw new Error(`未知 DLQ 任务类型: ${row.task_type}`);
            }
            db.prepareCached(`
        UPDATE memory_dlq SET status = 'replayed', retry_count = retry_count + 1, error_message = '', updated_at = ?
        WHERE id = ?
      `).run(nowMs, jobId);
            return { ok: true, id: jobId, factsAdded };
        }
        catch (err) {
            if (isClosed())
                return { ok: false, error: 'closed' };
            const msg = String(err instanceof Error ? err.message : err).slice(0, 500);
            db.prepareCached(`
        UPDATE memory_dlq SET retry_count = retry_count + 1, error_message = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(msg, nowMs, jobId);
            return { ok: false, id: jobId, error: msg };
        }
        finally {
            active.delete(jobId);
        }
    };
}
function createReplayBatch({ listDlq }, replayDlqItem) {
    return async function replayAllPendingDlq({ llmConsolidate = null, llmMemberConsolidate = null, limit = 20, nowMs = Date.now(), } = {}) {
        const items = listDlq({ status: 'pending', limit });
        let replayed = 0;
        let discarded = 0;
        let failed = 0;
        const results = [];
        for (const item of items) {
            const r = await replayDlqItem(item.id, { llmConsolidate, llmMemberConsolidate, nowMs });
            results.push(r);
            if ('discarded' in r && r.discarded)
                discarded += 1;
            else if (r.ok)
                replayed += 1;
            else
                failed += 1;
        }
        return { ok: true, total: items.length, replayed, discarded, failed, results };
    };
}
export function createWikiDlqAndRelationMethods({ db, isClosed = () => false, log = () => { }, writeAudit = () => { }, expandQqCompatibleScopes, formatProfileScope, isPrivateProfileGroupId, safeParseJsonArray, addFact, archiveFact, consolidateMemberAsync, markHasSupersededFacts = () => { }, }) {
    const services = {
        db,
        isClosed,
        log,
        writeAudit,
        expandQqCompatibleScopes,
        formatProfileScope,
        isPrivateProfileGroupId,
        safeParseJsonArray,
        addFact,
        archiveFact,
        consolidateMemberAsync,
        markHasSupersededFacts,
    };
    const { upsertWikiPageRow, synthesizeWikiPagesInTx, getWikiPage, listWikiPages, rebuildWikiPages } = createWikiPages(services);
    const queue = createDeadLetters(services);
    const { enqueueDlq, listDlq, getDlqStats, discardDlqItem } = queue;
    const groups = createGroups(services);
    const { getGroupMemory, saveGroupMemory, getGroupDetail } = groups;
    const watermarks = createWatermarks(services);
    const { getWatermark, setWatermark, listWatermarks } = watermarks;
    const { upsertRelation, deleteRelation } = createRelations(services);
    const { listConflicts, resolveConflict } = createConflicts(services);
    const replayDlqItem = createReplay(services, groups, watermarks);
    const replayAllPendingDlq = createReplayBatch(queue, replayDlqItem);
    return {
        upsertWikiPageRow,
        synthesizeWikiPagesInTx,
        enqueueDlq,
        listDlq,
        getDlqStats,
        discardDlqItem,
        replayDlqItem,
        replayAllPendingDlq,
        getWikiPage,
        listWikiPages,
        rebuildWikiPages,
        getWatermark,
        setWatermark,
        listWatermarks,
        upsertRelation,
        deleteRelation,
        getGroupMemory,
        saveGroupMemory,
        getGroupDetail,
        listConflicts,
        resolveConflict,
    };
}
