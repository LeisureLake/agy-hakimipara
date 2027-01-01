/**
 * 统一 SQLite WAL 运行时数据库 (src/runtime-db.js)
 *
 * 解决单进程热路径散装大 JSON 频繁同步覆写与缺少结构化账单/持久化双通道任务队列的问题：
 * 1. `kv_session_states`：按会话 Key 增量持久化 `socialV2` 状态，单群消息更新只需 O(1) 行级 UPSERT；
 * 2. `token_daily_rollups`：按日 (`YYYY-MM-DD`) + 按群/私聊 (`session_key`) + 按模型自动聚合 Token 消耗与预估账单；
 * 3. `task_queue`：持久化 `fast` / `slow` 双通道后台任务队列（崩溃可恢复、指数退避重试、优先级出队）。
 */
import { createBillReceipts } from './v5/bill-projection.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
// Change the connection setting only for a synchronous SQLite call. Never yield
// with a modified timeout, and never retry a transaction that has already begun.
function withoutLockWait(db, operation, enabled = true) {
    if (!enabled)
        return operation();
    const timeout = Number(db.prepare('PRAGMA busy_timeout').get()?.timeout);
    if (!timeout)
        return operation();
    db.exec('PRAGMA busy_timeout=0');
    try {
        return operation();
    }
    finally {
        db.exec('PRAGMA busy_timeout=' + timeout);
    }
}
function toBeijingDateStr(ts = Date.now()) {
    const ms = (Number(ts) || Date.now()) + 8 * 3600_000;
    return new Date(ms).toISOString().slice(0, 10);
}
function openRuntimeStorage({ stateDir = '', dbPath = '', log = () => { }, } = {}) {
    const resolvedPath = dbPath
        ? path.resolve(String(dbPath))
        : stateDir
            ? path.join(path.resolve(String(stateDir)), 'runtime.db')
            : ':memory:';
    if (resolvedPath !== ':memory:') {
        fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }
    const db = new DatabaseSync(resolvedPath);
    let closed = false;
    db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA temp_store = MEMORY;

    CREATE TABLE IF NOT EXISTS kv_session_states (
      session_key TEXT PRIMARY KEY,
      state_json TEXT NOT NULL,
      unread_count INTEGER NOT NULL DEFAULT 0,
      last_incoming_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runtime_meta (
      meta_key TEXT PRIMARY KEY,
      meta_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS token_bill_receipts (
      sample_id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      contribution TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS token_daily_rollups (
      day TEXT NOT NULL,
      session_key TEXT NOT NULL,
      model TEXT NOT NULL,
      turns INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost REAL NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (day, session_key, model)
    );
    CREATE INDEX IF NOT EXISTS idx_token_rollups_day ON token_daily_rollups(day DESC);
    CREATE INDEX IF NOT EXISTS idx_token_rollups_session ON token_daily_rollups(session_key, day DESC);

    CREATE TABLE IF NOT EXISTS task_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lane TEXT NOT NULL DEFAULT 'slow', -- 'fast' | 'slow'
      task_type TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      dedupe_key TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      priority INTEGER NOT NULL DEFAULT 50,
      status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'running' | 'completed' | 'failed'
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_run_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      result_json TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_queue_poll ON task_queue(lane, status, next_run_at ASC, priority DESC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_task_queue_dedupe ON task_queue(dedupe_key, status);
  `);
    const stmtUpsertSession = db.prepare(`
    INSERT INTO kv_session_states(session_key, state_json, unread_count, last_incoming_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_key) DO UPDATE SET
      state_json = excluded.state_json,
      unread_count = excluded.unread_count,
      last_incoming_at = excluded.last_incoming_at,
      updated_at = excluded.updated_at
  `);
    const stmtUpsertTokenRollup = db.prepare(`
    INSERT INTO token_daily_rollups(
      day, session_key, model, turns, input_tokens, cache_read_tokens, cache_write_tokens,
      output_tokens, reasoning_tokens, estimated_cost, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day, session_key, model) DO UPDATE SET
      turns = token_daily_rollups.turns + excluded.turns,
      input_tokens = token_daily_rollups.input_tokens + excluded.input_tokens,
      cache_read_tokens = token_daily_rollups.cache_read_tokens + excluded.cache_read_tokens,
      cache_write_tokens = token_daily_rollups.cache_write_tokens + excluded.cache_write_tokens,
      output_tokens = token_daily_rollups.output_tokens + excluded.output_tokens,
      reasoning_tokens = token_daily_rollups.reasoning_tokens + excluded.reasoning_tokens,
      estimated_cost = token_daily_rollups.estimated_cost + excluded.estimated_cost,
      updated_at = excluded.updated_at
  `);
    return {
        get closed() {
            return closed;
        },
        set closed(value) {
            closed = value;
        },
        stmtUpsertSession,
        db,
        log,
        stmtUpsertTokenRollup,
        resolvedPath,
    };
}
function createSessionQueries(store) {
    const { stmtUpsertSession, db, log } = store;
    function upsertSessionState(sessionKey, stateObj, nowMs = Date.now()) {
        if (store.closed)
            return false;
        const key = String(sessionKey || '').trim();
        if (!key || !stateObj || typeof stateObj !== 'object')
            return false;
        const unreadCount = Array.isArray(stateObj.unread) ? stateObj.unread.length : 0;
        const lastIn = Number(stateObj.lastIncomingAt) || 0;
        stmtUpsertSession.run(key, JSON.stringify(stateObj), unreadCount, lastIn, nowMs);
        return true;
    }
    function upsertSessionStatesBatch(conversationsObj = {}, meta = null, nowMs = Date.now(), { pruneMissing = true, noWait = false } = {}) {
        // Legacy callers expect zero on rollback. Only an empty batch needs a
        // distinct failure signal because its successful write count is also zero.
        const entries = Object.entries(conversationsObj || {});
        const failed = entries.length ? 0 : null;
        if (store.closed)
            return failed;
        let count = 0;
        // The bridge owns its JSON fallback and retries. Other callers retain their timeout.
        const begin = () => db.exec('BEGIN IMMEDIATE');
        withoutLockWait(db, begin, noWait);
        try {
            for (const [key, st] of entries) {
                if (upsertSessionState(key, st, nowMs))
                    count += 1;
            }
            if (pruneMissing) {
                if (entries.length === 0) {
                    db.exec('DELETE FROM kv_session_states;');
                }
                else {
                    const keepSet = new Set(entries.map(([k]) => k.trim()).filter(Boolean));
                    const existingRows = db.prepare(`SELECT session_key FROM kv_session_states`).all();
                    const stmtDel = db.prepare(`DELETE FROM kv_session_states WHERE session_key = ?`);
                    for (const row of existingRows) {
                        if (!keepSet.has(String(row.session_key))) {
                            stmtDel.run(String(row.session_key));
                        }
                    }
                }
            }
            if (meta && typeof meta === 'object') {
                db.prepare(`
          INSERT INTO runtime_meta(meta_key, meta_json, updated_at)
          VALUES ('social_v2_meta', ?, ?)
          ON CONFLICT(meta_key) DO UPDATE SET meta_json = excluded.meta_json, updated_at = excluded.updated_at
        `).run(JSON.stringify(meta), nowMs);
            }
            db.exec('COMMIT');
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:fallback:upsertSessionStatesBatch.exec', cause);
            }
            log(`[runtime-db] 批量同步会话状态失败: ${String(err)}`);
            return failed;
        }
        return count;
    }
    function getSessionState(sessionKey) {
        if (store.closed)
            return null;
        const row = db
            .prepare(`SELECT state_json FROM kv_session_states WHERE session_key = ?`)
            .get(String(sessionKey || '').trim());
        if (!row?.state_json)
            return null;
        try {
            return JSON.parse(String(row.state_json));
        }
        catch {
            return null;
        }
    }
    function loadAllSessionStates() {
        if (store.closed)
            return { meta: null, conversations: {}, count: 0, updatedAt: 0 };
        const conversations = {};
        let maxUpdatedAt = 0;
        let validCount = 0;
        const rows = db.prepare(`SELECT session_key, state_json, updated_at FROM kv_session_states`).all();
        for (const r of rows) {
            try {
                conversations[String(r.session_key)] = JSON.parse(String(r.state_json));
                validCount += 1;
                const ts = Number(r.updated_at) || 0;
                if (ts > maxUpdatedAt)
                    maxUpdatedAt = ts;
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:lookup:loadAllSessionStates.parse', cause);
            }
        }
        let meta = null;
        const metaRow = db
            .prepare(`SELECT meta_json, updated_at FROM runtime_meta WHERE meta_key = 'social_v2_meta'`)
            .get();
        if (metaRow?.meta_json) {
            try {
                meta = JSON.parse(String(metaRow.meta_json));
                const ts = Number(metaRow.updated_at) || 0;
                if (ts > maxUpdatedAt)
                    maxUpdatedAt = ts;
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:lookup:loadAllSessionStates.parse', cause);
            }
        }
        return { meta, conversations, count: validCount, updatedAt: maxUpdatedAt };
    }
    function deleteSessionState(sessionKey) {
        if (store.closed)
            return false;
        const res = db
            .prepare(`DELETE FROM kv_session_states WHERE session_key = ?`)
            .run(String(sessionKey || '').trim());
        return (Number(res.changes) || 0) > 0;
    }
    function clearAllSessionStates() {
        if (store.closed)
            return;
        db.exec(`DELETE FROM kv_session_states; DELETE FROM runtime_meta WHERE meta_key = 'social_v2_meta';`);
    }
    return {
        upsertSessionState,
        upsertSessionStatesBatch,
        getSessionState,
        loadAllSessionStates,
        deleteSessionState,
        clearAllSessionStates,
    };
}
function createBillQueue(store) {
    const { db } = store;
    // A single retry owner preserves order. Only an uncommitted SQLITE_BUSY
    // may retry. The primary token ledger is maintained separately by the bridge.
    const pending = [];
    let draining;
    function attempt(write) {
        try {
            withoutLockWait(db, write);
            return true;
        }
        catch (error) {
            if (error.errcode === 5)
                return false;
            throw error;
        }
    }
    async function drainBills() {
        let interval = 40;
        try {
            while (pending.length) {
                await pause(interval);
                for (let n = 0; n < 16 && pending.length; n++) {
                    const bill = pending[0];
                    try {
                        if (!attempt(bill.write)) {
                            if (performance.now() < bill.deadline)
                                break;
                            if (!store.closed) {
                                if (interval === 40)
                                    store.log('旧式账单等待运行库解锁，尚未持久化');
                                interval = Math.min(1000, interval * 2);
                                break;
                            }
                            store.log('关闭时旧式账单仍未持久化，不能自动重建无标识记录');
                        }
                    }
                    catch (error) {
                        fallbackChannel.publish('runtime-db:billing:retry', error);
                        store.log('账单汇总写入失败，请检查运行库');
                    }
                    pending.shift();
                    interval = 40;
                }
            }
        }
        finally {
            draining = undefined;
        }
    }
    function submit(write, deferBusy) {
        if (!deferBusy) {
            write();
            return true;
        }
        if (!pending.length && attempt(write))
            return true;
        if (pending.length >= 1024)
            throw Error('账单汇总重试队列已满');
        pending.push({ write, deadline: performance.now() + 3000 });
        draining ??= drainBills();
        return false;
    }
    return { submit, attempt, drain: () => draining, clear: () => { pending.length = 0; } };
}
function summarizeDailyBill(byDay) {
    let totalTurns = 0;
    let totalInput = 0;
    let totalCacheRead = 0;
    let totalOutput = 0;
    let totalCost = 0;
    for (const r of byDay) {
        totalTurns += Number(r.turns) || 0;
        totalInput += Number(r.inputTokens) || 0;
        totalCacheRead += Number(r.cacheReadTokens) || 0;
        totalOutput += Number(r.outputTokens) || 0;
        totalCost += Number(r.estimatedCost) || 0;
    }
    const cacheHitRate = totalInput + totalCacheRead > 0
        ? Math.round((totalCacheRead / (totalInput + totalCacheRead)) * 1000) / 10
        : 0;
    return {
        turns: totalTurns,
        inputTokens: totalInput,
        cacheReadTokens: totalCacheRead,
        outputTokens: totalOutput,
        cacheHitRatePct: cacheHitRate,
        estimatedCost: Math.round(totalCost * 1e6) / 1e6,
    };
}
function createBillingQueries(store) {
    const { stmtUpsertTokenRollup, db } = store;
    const queue = createBillQueue(store);
    const applyReceipt = createBillReceipts(db, stmtUpsertTokenRollup, store.log);
    function dimension(value) {
        return String(value || 'unknown').trim() || 'unknown';
    }
    function recordTokenTurn({ sessionKey = 'unknown', model = 'unknown', turns = 1, inputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens = 0, reasoningTokens = 0, estimatedCost = 0, at = Date.now(), } = {}, deferBusy = false, receipt) {
        if (store.closed)
            return false;
        const day = toBeijingDateStr(at);
        const key = dimension(sessionKey);
        const mod = dimension(model);
        const values = [
            day,
            key,
            mod,
            Math.max(0, Math.round(Number(turns) || 0)),
            Math.max(0, Math.round(Number(inputTokens) || 0)),
            Math.max(0, Math.round(Number(cacheReadTokens) || 0)),
            Math.max(0, Math.round(Number(cacheWriteTokens) || 0)),
            Math.max(0, Math.round(Number(outputTokens) || 0)),
            Math.max(0, Math.round(Number(reasoningTokens) || 0)),
            Math.max(0, Number(estimatedCost) || 0),
            Number(at) || Date.now(),
        ];
        if (receipt)
            return queue.attempt(() => applyReceipt(receipt, values));
        return queue.submit(() => stmtUpsertTokenRollup.run(...values), deferBusy);
    }
    // Legacy bare session keys requested filtered totals with a global ranking.
    // Console requests always opt into strict ranking, including on old archives.
    function queryDailyBill({ days = 14, sessionKey = '', scopeRanking = !/^(group|private):\d+$/.test(sessionKey) } = {}) {
        if (store.closed) {
            const totals = {};
            return { days: [], bySession: [], totals };
        }
        const safeDays = Math.min(365, Math.max(1, Math.round(Number(days) || 14)));
        const cutoffMs = Date.now() - (safeDays - 1) * 86_400_000;
        const minDay = toBeijingDateStr(cutoffMs);
        const filterKey = String(sessionKey || '').trim();
        const byDay = filterKey
            ? db
                .prepare(`
          SELECT day,
                 SUM(turns) AS turns,
                 SUM(input_tokens) AS inputTokens,
                 SUM(cache_read_tokens) AS cacheReadTokens,
                 SUM(cache_write_tokens) AS cacheWriteTokens,
                 SUM(output_tokens) AS outputTokens,
                 SUM(reasoning_tokens) AS reasoningTokens,
                 ROUND(SUM(estimated_cost), 6) AS estimatedCost
          FROM token_daily_rollups
          WHERE day >= ? AND session_key = ?
          GROUP BY day
          ORDER BY day DESC
        `)
                .all(minDay, filterKey)
            : db
                .prepare(`
          SELECT day,
                 SUM(turns) AS turns,
                 SUM(input_tokens) AS inputTokens,
                 SUM(cache_read_tokens) AS cacheReadTokens,
                 SUM(cache_write_tokens) AS cacheWriteTokens,
                 SUM(output_tokens) AS outputTokens,
                 SUM(reasoning_tokens) AS reasoningTokens,
                 ROUND(SUM(estimated_cost), 6) AS estimatedCost
          FROM token_daily_rollups
          WHERE day >= ?
          GROUP BY day
          ORDER BY day DESC
        `)
                .all(minDay);
        const rankKey = scopeRanking ? filterKey : '';
        const bySession = db
            .prepare(`
      SELECT session_key AS sessionKey,
             SUM(turns) AS turns,
             SUM(input_tokens) AS inputTokens,
             SUM(cache_read_tokens) AS cacheReadTokens,
             SUM(output_tokens) AS outputTokens,
             SUM(reasoning_tokens) AS reasoningTokens,
             ROUND(SUM(estimated_cost), 6) AS estimatedCost
      FROM token_daily_rollups
      WHERE day >= ? ${rankKey ? 'AND session_key = ?' : ''}
      GROUP BY session_key
      ORDER BY (SUM(input_tokens) + SUM(cache_read_tokens) + SUM(output_tokens)) DESC
      LIMIT 100
    `)
            .all(minDay, ...(rankKey ? [rankKey] : []));
        return {
            minDay,
            days: byDay,
            bySession,
            totals: summarizeDailyBill(byDay),
        };
    }
    function resetTokenRollups(clearJournal) {
        if (store.closed)
            throw Error('账单数据库已关闭');
        withoutLockWait(db, () => {
            db.exec('BEGIN IMMEDIATE');
            try {
                db.exec("DELETE FROM token_daily_rollups; DELETE FROM token_bill_receipts; DELETE FROM runtime_meta WHERE meta_key='token_bill_seed'");
                clearJournal?.();
                db.exec('COMMIT');
            }
            catch (error) {
                if (db.isTransaction)
                    db.exec('ROLLBACK');
                throw error;
            }
            queue.clear();
        });
    }
    return { recordTokenTurn, queryDailyBill, resetTokenRollups, drain: queue.drain };
}
// Background polls share the bridge event loop with the primary billing journal.
// Only defer a single atomic statement that failed before acquiring a write lock.
function pollQueueWrite(db, statement) {
    try {
        return withoutLockWait(db, statement);
    }
    catch (error) {
        const code = error?.errcode;
        if (code !== undefined && (code & 0xff) === 5 && !db.isTransaction)
            return null;
        throw error;
    }
}
function createQueueIntake(store) {
    const { db } = store;
    function enqueueTask({ lane = 'slow', taskType = '', scope = '', dedupeKey = '', payload = {}, priority = 50, maxAttempts = 3, delayMs = 0, nowMs = Date.now(), } = {}) {
        if (store.closed)
            return { ok: false, error: 'closed' };
        const cleanLane = lane === 'fast' ? 'fast' : 'slow';
        const cleanType = String(taskType || '').trim();
        if (!cleanType)
            return { ok: false, error: 'taskType is required' };
        const cleanDedupe = String(dedupeKey || '').trim();
        db.exec('BEGIN IMMEDIATE');
        try {
            if (cleanDedupe) {
                const existing = db
                    .prepare(`
          SELECT id, status FROM task_queue
          WHERE dedupe_key = ? AND status IN ('pending', 'running')
          LIMIT 1
        `)
                    .get(cleanDedupe);
                if (existing?.id) {
                    db.exec('COMMIT');
                    return { ok: true, id: Number(existing.id), deduplicated: true };
                }
            }
            const nextRunAt = nowMs + Math.max(0, Math.round(Number(delayMs) || 0));
            const res = db
                .prepare(`
        INSERT INTO task_queue(
          lane, task_type, scope, dedupe_key, payload_json, priority, status,
          attempts, max_attempts, next_run_at, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)
      `)
                .run(cleanLane, cleanType, String(scope || '').trim(), cleanDedupe, JSON.stringify(payload ?? {}), Math.round(Number(priority) || 50), Math.max(1, Math.min(10, Math.round(Number(maxAttempts) || 3))), nextRunAt, nowMs, nowMs);
            db.exec('COMMIT');
            return { ok: true, id: Number(res.lastInsertRowid), deduplicated: false };
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:fallback:enqueueTask.exec', cause);
            }
            throw err;
        }
    }
    function claimNextTask({ lane = 'slow', nowMs = Date.now() } = {}) {
        if (store.closed)
            return null;
        const cleanLane = lane === 'fast' ? 'fast' : 'slow';
        if (pollQueueWrite(db, () => db.exec('BEGIN IMMEDIATE')) === null)
            return null;
        try {
            const row = db
                .prepare(`
        SELECT * FROM task_queue
        WHERE lane = ? AND status = 'pending' AND next_run_at <= ? AND attempts < max_attempts
        ORDER BY priority DESC, next_run_at ASC, id ASC
        LIMIT 1
      `)
                .get(cleanLane, nowMs);
            if (!row) {
                db.exec('COMMIT');
                return null;
            }
            const attempts = (Number(row.attempts) || 0) + 1;
            db.prepare(`
        UPDATE task_queue SET status = 'running', attempts = ?, updated_at = ?
        WHERE id = ?
      `).run(attempts, nowMs, row.id);
            db.exec('COMMIT');
            let payload = {};
            try {
                payload = JSON.parse(String(row.payload_json || '{}'));
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:lookup:claimNextTask.parse', cause);
            }
            return {
                id: Number(row.id),
                lane: row.lane,
                taskType: row.task_type,
                scope: row.scope,
                dedupeKey: row.dedupe_key,
                payload,
                priority: Number(row.priority) || 50,
                attempts,
                maxAttempts: Number(row.max_attempts) || 3,
            };
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:fallback:claimNextTask.exec', cause);
            }
            throw err;
        }
    }
    return { enqueueTask, claimNextTask };
}
function createTaskCompletion(store) {
    const { db } = store;
    function completeTask(id, result = null, nowMs = Date.now(), attempt = null) {
        if (store.closed)
            return false;
        const res = db
            .prepare(`
      UPDATE task_queue
      SET status = 'completed', result_json = ?, last_error = '', updated_at = ?
      WHERE id = ? AND status = 'running' AND (? IS NULL OR attempts = ?)
    `)
            .run(result !== null && result !== undefined ? JSON.stringify(result) : '', nowMs, Number(id), attempt, attempt);
        return (Number(res.changes) || 0) > 0;
    }
    function failTask(id, errorMsg = '', { backoffBaseMs = 2000, nowMs = Date.now(), attempt = null, retryable = true } = {}) {
        if (store.closed)
            return { requeued: false, dead: false };
        db.exec('BEGIN IMMEDIATE');
        try {
            const row = db.prepare(`SELECT attempts, max_attempts FROM task_queue
        WHERE id = ? AND status = 'running' AND (? IS NULL OR attempts = ?)`)
                .get(Number(id), attempt, attempt);
            if (!row) {
                db.exec('COMMIT');
                return { requeued: false, dead: false };
            }
            const attempts = Number(row.attempts) || 1;
            const maxAttempts = Number(row.max_attempts) || 3;
            const cleanErr = String(errorMsg || 'task failed').slice(0, 500);
            if (retryable && attempts < maxAttempts) {
                const nextRun = nowMs + Math.min(300_000, backoffBaseMs * 2 ** Math.max(0, attempts - 1));
                db.prepare(`
          UPDATE task_queue
          SET status = 'pending', next_run_at = ?, last_error = ?, updated_at = ?
          WHERE id = ?
        `).run(nextRun, cleanErr, nowMs, Number(id));
                db.exec('COMMIT');
                return { requeued: true, dead: false, nextRunAt: nextRun };
            }
            db.prepare(`
        UPDATE task_queue
        SET status = 'failed', last_error = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanErr, nowMs, Number(id));
            db.exec('COMMIT');
            return { requeued: false, dead: true };
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:fallback:failTask.exec', cause);
            }
            throw err;
        }
    }
    function heartbeatTask(task, nowMs = Date.now()) {
        if (store.closed)
            return false;
        return !!db.prepare("UPDATE task_queue SET updated_at=? WHERE id=? AND status='running' AND attempts=?")
            .run(nowMs, task.id, task.attempts).changes;
    }
    function continueTask(task, payload, nowMs = Date.now(), busy = false) {
        if (store.closed)
            return false;
        // A busy member did not start this page. Undo only the latest claim.
        const attempts = busy ? Math.max(0, task.attempts - 1) : 0;
        return !!db.prepare(`UPDATE task_queue SET payload_json=?,updated_at=?,next_run_at=?,attempts=?,status='pending',
      last_error=CASE WHEN ? THEN last_error ELSE '' END
      WHERE id=? AND status='running' AND attempts=?`)
            .run(JSON.stringify(payload), nowMs, nowMs + (busy ? 30_000 : 1000), attempts, attempts, task.id, task.attempts).changes;
    }
    return { completeTask, failTask, heartbeatTask, continueTask };
}
export function createRuntimeDb(options = {}) {
    const store = openRuntimeStorage(options);
    const sessionQueries = createSessionQueries(store);
    const billingQueries = createBillingQueries(store);
    const queueIntake = createQueueIntake(store);
    const taskCompletion = createTaskCompletion(store);
    const { db, resolvedPath } = store;
    const { upsertSessionState, upsertSessionStatesBatch, getSessionState, loadAllSessionStates, deleteSessionState, clearAllSessionStates, } = sessionQueries;
    const { recordTokenTurn, queryDailyBill, resetTokenRollups } = billingQueries;
    const { enqueueTask, claimNextTask } = queueIntake;
    const { completeTask, failTask } = taskCompletion;
    function recoverStaleRunningTasks({ staleAfterMs = 120_000, nowMs = Date.now(), onExhausted } = {}) {
        if (store.closed)
            return 0;
        const cutoff = nowMs - Math.max(1000, Number(staleAfterMs) || 120_000);
        const recover = db.prepare(`
      UPDATE task_queue
      SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
          last_error = CASE WHEN attempts >= max_attempts THEN 'attempts_exhausted' ELSE 'stale_running' END,
          next_run_at = ?, updated_at = ?
      WHERE (status = 'running' AND updated_at < ? AND (task_type <> 'member_consolidate' OR updated_at < ?))
         OR (status = 'pending' AND attempts >= max_attempts)
      RETURNING id, status, task_type, CASE WHEN attempts >= max_attempts THEN payload_json END AS payload
    `);
        const rows = pollQueueWrite(db, () => recover.all(nowMs, nowMs, cutoff, nowMs - 120_000));
        let requeued = 0;
        // Notify only after SQLite releases the write lock.
        for (const row of rows ?? []) {
            if (row.status === 'pending') {
                requeued++;
                continue;
            }
            store.log(`[runtime-db] 任务 #${row.id} 已达到最大尝试次数`);
            try {
                onExhausted?.({ id: Number(row.id), taskType: String(row.task_type), payload: JSON.parse(String(row.payload)) });
            }
            catch (cause) {
                fallbackChannel.publish('runtime-db:recoverStaleRunningTasks.onExhausted', cause);
            }
        }
        return requeued;
    }
    function getQueueStats() {
        if (store.closed)
            return { fast: {}, slow: {}, journalMode: 'closed' };
        const rows = db
            .prepare(`
      SELECT lane, status, COUNT(*) AS cnt
      FROM task_queue
      GROUP BY lane, status
    `)
            .all();
        const out = {
            fast: { pending: 0, running: 0, completed: 0, failed: 0 },
            slow: { pending: 0, running: 0, completed: 0, failed: 0 },
        };
        for (const r of rows) {
            if (r.lane !== 'fast' && r.lane !== 'slow')
                continue;
            const bucket = out[r.lane];
            if (typeof r.status === 'string' && Object.hasOwn(bucket, r.status))
                bucket[r.status] = Number(r.cnt) || 0;
        }
        const jm = db.prepare(`PRAGMA journal_mode`).get();
        const sessCnt = db.prepare(`SELECT COUNT(*) AS cnt FROM kv_session_states`).get();
        return {
            ...out,
            sessionRows: Number(sessCnt?.cnt) || 0,
            journalMode: String(jm?.journal_mode || '').toLowerCase(),
            dbPath: resolvedPath,
        };
    }
    let closing;
    function close() {
        if (store.closed)
            return closing;
        store.closed = true;
        const bills = billingQueries.drain();
        if (bills)
            return closing = bills.finally(closeConnection);
        closeConnection();
    }
    function closeConnection() {
        try {
            db.close();
        }
        catch (cause) {
            fallbackChannel.publish('runtime-db:cleanup:close', cause);
        }
    }
    return {
        dbPath: resolvedPath,
        upsertSessionState,
        upsertSessionStatesBatch,
        getSessionState,
        loadAllSessionStates,
        deleteSessionState,
        clearAllSessionStates,
        recordTokenTurn,
        queryDailyBill,
        resetTokenRollups,
        enqueueTask,
        claimNextTask,
        completeTask,
        failTask,
        heartbeatTask: taskCompletion.heartbeatTask, continueTask: taskCompletion.continueTask,
        recoverStaleRunningTasks,
        getQueueStats,
        getRawDb: () => (store.closed ? null : db),
        close,
    };
}
