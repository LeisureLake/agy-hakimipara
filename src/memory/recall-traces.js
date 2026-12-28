import { fallbackChannel } from '../runtime-error-telemetry.js';
// Per-engine bounded SQLite audit queue. Flush before reading or closing.
export function createRecallTraces({ db, metrics, isClosed, }) {
    const traces = [];
    let traceTimer = null;
    let retryTimer = null;
    let retries = 0;
    function enqueueTrace(row) {
        if (traces.length >= 128) {
            traces.shift();
            metrics.traceDrops++;
        }
        traces.push(row);
        if (!retryTimer)
            traceTimer ??= setImmediate(flushTraces);
    }
    function flushTraces({ closing = false } = {}) {
        if (traceTimer)
            clearImmediate(traceTimer);
        if (retryTimer)
            clearTimeout(retryTimer);
        retryTimer = null;
        traceTimer = null;
        if (!traces.length)
            return;
        let timeout;
        try {
            // This synchronous connection is shared with live chat. Only the
            // optional audit write may fail fast, and no await is allowed here.
            timeout = db.prepareCached('PRAGMA busy_timeout').get().timeout;
            db.exec('PRAGMA busy_timeout = 0');
            db.exec('SAVEPOINT recall_trace');
            const insert = db.prepareCached('INSERT INTO memory_recalls(scope,speaker_id,query,hit_count,preview,created_at) VALUES (?,?,?,?,?,?)');
            for (const row of traces)
                insert.run(...row);
            db.exec('DELETE FROM memory_recalls WHERE id < (SELECT id FROM memory_recalls ORDER BY id DESC LIMIT 1 OFFSET 299)');
            db.exec('RELEASE recall_trace');
        }
        catch (err) {
            try {
                db.exec('ROLLBACK TO recall_trace; RELEASE recall_trace');
            }
            catch (cause) {
                fallbackChannel.publish('memory.recall-traces:fallback:flushTraces.exec', cause);
            }
            if (!closing && (Number(err?.errcode) & 255) === 5 && retries < 3) {
                retryTimer = setTimeout(flushTraces, 25 * 2 ** retries++);
                retryTimer.unref?.();
                return;
            }
            metrics.traceDrops += traces.length;
        }
        finally {
            if (Number.isInteger(timeout))
                db.exec('PRAGMA busy_timeout = ' + timeout);
        }
        retries = 0;
        traces.length = 0;
    }
    function listRecentRecalls({ scope = '', limit = 40 } = {}) {
        if (isClosed())
            return [];
        const lim = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 40));
        const sc = String(scope ?? '').trim();
        flushTraces();
        const rows = sc
            ? db
                .prepareCached(`SELECT * FROM memory_recalls WHERE scope = ? ORDER BY id DESC LIMIT ?`)
                .all(sc, lim)
            : db.prepareCached(`SELECT * FROM memory_recalls ORDER BY id DESC LIMIT ?`).all(lim);
        return rows.map((r) => ({
            id: r.id,
            scope: r.scope || '',
            speakerId: r.speaker_id || '',
            query: r.query || '',
            hitCount: Number(r.hit_count) || 0,
            preview: r.preview || '',
            createdAt: Number(r.created_at) || 0,
        }));
    }
    return { enqueueTrace, flushTraces, listRecentRecalls };
}
