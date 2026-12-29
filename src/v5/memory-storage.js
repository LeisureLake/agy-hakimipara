import { createGroupOrigins } from './group-memory.js';
import { createFirstEraTracking } from './memory-first-era.js';
import { buildCjkFtsTerms } from '../memory/text-and-member-heuristics.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export function prepareMemoryJournal(runtime) {
    const { db, state } = runtime;
    function writeAudit(action, targetType, scope = '', targetId = '', detail = '', nowMs = Date.now()) {
        if (state.closed)
            return;
        try {
            db.prepareCached(`
        INSERT INTO memory_audits(action, target_type, scope, target_id, detail, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(String(action || '').slice(0, 32), String(targetType || '').slice(0, 24), String(scope || '').slice(0, 64), String(targetId || '').slice(0, 64), String(detail || '').slice(0, 240), Number(nowMs) || Date.now());
            const cnt = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_audits`).get()?.c) || 0;
            if (cnt > 500) {
                const cut = db.prepareCached(`SELECT id FROM memory_audits ORDER BY id DESC LIMIT 1 OFFSET 499`).get();
                if (cut?.id)
                    db.prepareCached(`DELETE FROM memory_audits WHERE id < ?`).run(cut.id);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:writeAudit.run', cause);
        }
    }
    const stmtInsertEvent = db.prepareCached(`
    INSERT INTO raw_events(scope, group_id, user_id, nickname, text, is_self, created_at, habit_evidence)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
    const stmtUpsertActivity = db.prepareCached(`
    INSERT INTO member_profiles(group_id, user_id, nickname, summary, tags_json, msg_count, interaction_count, affinity, last_seen_at, updated_at)
    VALUES (?, ?, ?, '', '[]', 1, ?, MIN(?, ?), ?, ?)
    ON CONFLICT(group_id, user_id) DO UPDATE SET
      nickname = CASE
        WHEN COALESCE(member_profiles.nickname_locked, 0) = 1 AND member_profiles.nickname <> '' THEN member_profiles.nickname
        WHEN excluded.nickname <> '' THEN excluded.nickname
        ELSE member_profiles.nickname
      END,
      msg_count = member_profiles.msg_count + 1,
      interaction_count = member_profiles.interaction_count + excluded.interaction_count,
      affinity = CASE
        WHEN COALESCE(member_profiles.affinity_locked, 0) = 1 THEN member_profiles.affinity
        WHEN member_profiles.affinity < 0 THEN member_profiles.affinity
        WHEN ? <= 0 OR member_profiles.affinity >= ? THEN member_profiles.affinity
        ELSE MIN(?, member_profiles.affinity + excluded.affinity)
      END,
      last_seen_at = MAX(member_profiles.last_seen_at, excluded.last_seen_at),
      updated_at = excluded.updated_at
  `);
    const stmtSelectScopeFacts = db.prepareCached(`
    SELECT id, scope, kind, category, fact_key, event_date, owner_uid, visibility, no_inject, COALESCE(first_era, 0) AS first_era, superseded_by, content, hooks, quote, importance, COALESCE(intrinsic_weight, 0) AS intrinsic_weight, COALESCE(valence, 0) AS valence, COALESCE(rolled_into, 0) AS rolled_into, hits, created_at, updated_at
    FROM memory_facts WHERE scope = ? AND archived = 0 ORDER BY updated_at DESC LIMIT 150
  `);
    const stmtInsertFact = db.prepareCached(`
    INSERT INTO memory_facts(scope, kind, category, fact_key, event_date, owner_uid, visibility, no_inject, first_era, archived, content, hooks, quote, importance, intrinsic_weight, valence, hits, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
    const stmtBumpFact = db.prepareCached(`
    UPDATE memory_facts
    SET hits = hits + 1,
        importance = MAX(importance, ?),
        intrinsic_weight = MAX(COALESCE(intrinsic_weight, 0), importance, ?),
        no_inject = MAX(COALESCE(no_inject, 0), ?),
        first_era = MAX(COALESCE(first_era, 0), ?),
        hooks = CASE WHEN COALESCE(hooks, '') = '' AND ? <> '' THEN ? ELSE hooks END,
        quote = CASE WHEN COALESCE(quote, '') = '' AND ? <> '' THEN ? ELSE quote END,
        updated_at = ?
    WHERE id = ?
  `);
    const stmtDeleteFact = db.prepareCached(`DELETE FROM memory_facts WHERE id = ?`);
    const stmtDelRawSegFts = db.prepareCached(`DELETE FROM raw_events_seg_fts WHERE rowid = ?`);
    const stmtInsRawSegFts = db.prepareCached(`INSERT INTO raw_events_seg_fts(rowid, terms) VALUES (?, ?)`);
    const stmtDelFactSegFts = db.prepareCached(`DELETE FROM memory_facts_seg_fts WHERE rowid = ?`);
    const stmtInsFactSegFts = db.prepareCached(`INSERT INTO memory_facts_seg_fts(rowid, terms) VALUES (?, ?)`);
    function checkHasSupersededFacts() {
        if (state.closed)
            return false;
        if (state.hasSupersededFactsCache !== null)
            return state.hasSupersededFactsCache;
        try {
            const row = db
                .prepareCached('SELECT 1 AS ok FROM memory_facts WHERE superseded_by > 0 LIMIT 1')
                .get();
            state.hasSupersededFactsCache = Boolean(row?.ok);
        }
        catch {
            state.hasSupersededFactsCache = false;
        }
        return state.hasSupersededFactsCache;
    }
    function upsertRawEventSegFts(rowId, nickname, text) {
        const id = Number(rowId);
        if (!Number.isSafeInteger(id) || id <= 0)
            return;
        try {
            stmtDelRawSegFts.run(id);
            const terms = buildCjkFtsTerms(`${nickname || ''} ${text || ''}`);
            if (terms)
                stmtInsRawSegFts.run(id, terms);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:upsertRawEventSegFts.run', cause);
        }
    }
    function upsertMemoryFactSegFts(rowId, content, factKey = '', hooks = '') {
        const id = Number(rowId);
        if (!Number.isSafeInteger(id) || id <= 0)
            return;
        try {
            stmtDelFactSegFts.run(id);
            const terms = buildCjkFtsTerms(`${factKey || ''} ${hooks || ''} ${content || ''}`);
            if (terms)
                stmtInsFactSegFts.run(id, terms);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:upsertMemoryFactSegFts.run', cause);
        }
    }
    return {
        writeAudit,
        checkHasSupersededFacts,
        origins: createGroupOrigins(runtime),
        stmtInsertEvent,
        stmtUpsertActivity,
        stmtSelectScopeFacts,
        stmtInsertFact,
        stmtBumpFact,
        stmtDeleteFact,
        upsertRawEventSegFts,
        upsertMemoryFactSegFts,
    };
}
export function createRecallTracking({ db, recentInjectionTracker, state }, { resolveOwnerQq, resolveOwnerWechatId }) {
    const { isOwnerMemoryFact, resolveFirstOwnerAt, syncOwnerFirstEraFactsInTx, ensureOwnerFirstEraSynced } = createFirstEraTracking({ db, isClosed: () => state.closed, resolveOwnerQq, resolveOwnerWechatId });
    /**
     * 猫的记忆主动 `<lookup/>` 回想命中升温：
     * 仅在宿主执行主动回想检索命中时累加 hits 并刷新 updated_at，使模糊/残影记忆重新恢复鲜明，
     * 同时严格避免只读 WebUI 预览/诊断误改记忆热度。
     */
    function touchRecalledFacts(factIds = [], { nowMs = Date.now() } = {}) {
        if (state.closed)
            return { ok: false, touched: 0, ids: [] };
        const ids = [
            ...new Set((Array.isArray(factIds) ? factIds : [factIds])
                .map((x) => Number(x))
                .filter((n) => Number.isSafeInteger(n) && n > 0)),
        ].slice(0, 20);
        if (ids.length === 0)
            return { ok: true, touched: 0, ids: [] };
        const ts = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Math.round(Number(nowMs)) : Date.now();
        const holders = ids.map(() => '?').join(', ');
        const res = db
            .prepareCached(`
      UPDATE memory_facts
      SET hits = COALESCE(hits, 1) + 1,
          importance = MAX(importance, MIN(COALESCE(NULLIF(intrinsic_weight, 0), importance), 4)),
          updated_at = MAX(COALESCE(updated_at, 0), ?)
      WHERE id IN (${holders}) AND archived = 0
    `)
            .run(ts, ...ids);
        return { ok: true, touched: Number(res.changes) || 0, ids };
    }
    function trackingScope(scope) {
        return String(scope || 'global').replace(/^qq:(?=(group|private):)/i, '');
    }
    function clearRecentInjections(scope) {
        recentInjectionTracker.clear(scope ? trackingScope(scope) : undefined);
    }
    return {
        ensureOwnerFirstEraSynced,
        isOwnerMemoryFact,
        resolveFirstOwnerAt,
        trackingScope,
        syncOwnerFirstEraFactsInTx,
        touchRecalledFacts,
        clearRecentInjections,
    };
}
