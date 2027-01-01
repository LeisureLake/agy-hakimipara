import { bindKnowledgeChecks } from './v5/sleep-knowledge.js';
import { fallbackChannel } from './runtime-error-telemetry.js';
import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(workerData, { readOnly: true });
bindKnowledgeChecks(db);
db.exec('PRAGMA busy_timeout=5000');
function decodeWorkerVector(row, expectedLen) {
    const blob = row.vector_blob;
    if (blob instanceof Uint8Array && blob.byteLength === expectedLen * 4) {
        return (blob.byteOffset & 3) === 0
            ? new Float32Array(blob.buffer, blob.byteOffset, expectedLen)
            : new Float32Array(Uint8Array.from(blob).buffer, 0, expectedLen);
    }
    if (typeof row.vector_json === 'string' && row.vector_json.length > 0) {
        try {
            const parsed = JSON.parse(row.vector_json);
            if (Array.isArray(parsed) && parsed.length === expectedLen)
                return parsed;
        }
        catch (cause) {
            fallbackChannel.publish('memory-history-worker:lookup:decodeWorkerVector.parse', cause);
        }
    }
    return null;
}
const stmtCache = new Map();
function prepareCachedWorker(sql) {
    let stmt = stmtCache.get(sql);
    if (!stmt) {
        if (stmtCache.size >= 16) {
            const oldest = stmtCache.keys().next().value;
            if (oldest !== undefined)
                stmtCache.delete(oldest);
        }
        stmt = db.prepare(sql);
        stmtCache.set(sql, stmt);
    }
    return stmt;
}
if (!parentPort)
    throw Error('memory history requires a worker');
const port = parentPort;
port.on('message', ({ sql, args, vector, deadline, limit }) => {
    const best = [];
    const cap = Math.max(1, Number(limit) || 10);
    const expectedLen = vector?.length || 0;
    try {
        for (const row of prepareCachedWorker(sql).iterate(...args)) {
            if (Date.now() >= deadline)
                break;
            const v = decodeWorkerVector(row, expectedLen);
            if (!v)
                continue;
            let dot = 0, norm = 0;
            for (let i = 0; i < expectedLen; i++) {
                const val = v[i];
                dot += val * vector[i];
                norm += val * val;
            }
            const score = dot / Math.sqrt(norm);
            if (!Number.isFinite(score) ||
                score <= 0.05 ||
                (best.length === cap && score <= best[best.length - 1].score))
                continue;
            const entry = { id: row.id, score, stamp: row.stamp };
            let pos = best.length;
            while (pos > 0 && best[pos - 1].score < score)
                pos--;
            if (pos < cap) {
                best.splice(pos, 0, entry);
                if (best.length > cap)
                    best.pop();
            }
        }
        port.postMessage(Date.now() >= deadline ? null : best);
    }
    catch {
        port.postMessage(null);
    }
});
