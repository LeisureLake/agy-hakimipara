import { fallbackChannel } from '../runtime-error-telemetry.js';
import { memoryTextDigest } from '../memory/erasure-guards.js';
export function createFactArchive({ db, isClosed, writeAudit, stmtDeleteFact, vectorRecall }) {
    function archiveFact(id, nowMs = Date.now()) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const cur = db.prepareCached(`SELECT scope, content FROM memory_facts WHERE id = ?`).get(numId);
        const res = db
            .prepareCached(`UPDATE memory_facts SET archived = 1, topic_approved = 0, ending_approved = 0, updated_at = ? WHERE id = ? AND archived = 0`)
            .run(nowMs, numId);
        if (res.changes > 0 && cur)
            writeAudit('archive', 'fact', cur.scope, String(numId), cur.content.slice(0, 80), nowMs);
        return res.changes > 0;
    }
    function restoreFact(id, nowMs = Date.now()) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const cur = db.prepareCached(`SELECT scope, content FROM memory_facts WHERE id = ?`).get(numId);
        const res = db
            .prepareCached(`UPDATE memory_facts SET archived = 0, superseded_by = 0, updated_at = ? WHERE id = ? AND archived = 1`)
            .run(nowMs, numId);
        if (res.changes > 0 && cur)
            writeAudit('restore', 'fact', cur.scope, String(numId), cur.content.slice(0, 80), nowMs);
        return res.changes > 0;
    }
    /**
     * 一键撤销「同键新替旧」：恢复被取代的旧记忆（清零 superseded_by），同时归档取代它的新记忆以防新旧冲突并存。
     */
    function undoSupersedeFact(id, nowMs = Date.now()) {
        if (isClosed())
            return { ok: false, reason: 'closed' };
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return { ok: false, reason: 'invalid_id' };
        const cur = db.prepareCached(`SELECT * FROM memory_facts WHERE id = ?`).get(numId);
        if (!cur)
            return { ok: false, reason: 'not_found' };
        const successorId = Number(cur.superseded_by) || 0;
        if (!cur.archived && successorId <= 0) {
            return { ok: false, reason: 'not_superseded' };
        }
        db.exec('BEGIN IMMEDIATE');
        try {
            db.prepareCached(`UPDATE memory_facts SET archived = 0, superseded_by = 0, updated_at = ? WHERE id = ?`).run(nowMs, numId);
            let archivedSuccessor = false;
            if (successorId > 0) {
                const sRes = db
                    .prepareCached(`UPDATE memory_facts SET archived = 1, updated_at = ? WHERE id = ? AND archived = 0`)
                    .run(nowMs, successorId);
                archivedSuccessor = sRes.changes > 0;
            }
            db.exec('COMMIT');
            writeAudit('undo_supersede', 'fact', cur.scope, String(numId), `撤销取代：恢复旧记忆 #${numId}${successorId ? `，归档新记忆 #${successorId}` : ''}`, nowMs);
            return {
                ok: true,
                id: numId,
                restoredId: numId,
                archivedSuccessorId: successorId,
                archivedSuccessor,
            };
        }
        catch (err) {
            try {
                db.exec('ROLLBACK');
            }
            catch (cause) {
                fallbackChannel.publish('memory-sqlite:fallback:undoSupersedeFact.exec', cause);
            }
            return { ok: false, reason: err instanceof Error ? err.message : String(err) };
        }
    }
    function deleteFact(id) {
        if (isClosed())
            return false;
        const numId = Number(id);
        if (!Number.isSafeInteger(numId) || numId <= 0)
            return false;
        const cur = db
            .prepareCached(`SELECT scope, owner_uid, visibility, content FROM memory_facts WHERE id=?`)
            .get(numId);
        if (!cur)
            return false;
        db.exec('SAVEPOINT erase_fact');
        try {
            const digest = memoryTextDigest(cur.content);
            if (digest)
                db.prepareCached(`INSERT OR IGNORE INTO memory_fact_erasure(scope,owner_uid,visibility,digest) VALUES(?,?,?,?)`).run(cur.scope, cur.owner_uid, cur.visibility, digest);
            const res = stmtDeleteFact.run(numId);
            db.prepareCached(`DELETE FROM memory_embeddings WHERE fact_id=?`).run(numId);
            db.prepareCached(`DELETE FROM memory_conflicts WHERE left_fact_id=? OR right_fact_id=?`).run(numId, numId);
            if (res.changes > 0)
                writeAudit('delete', 'fact', cur.scope, String(numId), '已永久删除事实');
            db.exec('RELEASE erase_fact');
            if (res.changes > 0)
                vectorRecall.invalidate(numId);
            return res.changes > 0;
        }
        catch (err) {
            db.exec('ROLLBACK TO erase_fact; RELEASE erase_fact');
            throw err;
        }
    }
    return { archiveFact, restoreFact, undoSupersedeFact, deleteFact };
}
