import { publicKnowledgeFilter, supportsKnowledgeChecks } from '../v5/sleep-knowledge.js';
/**
 * 长期记忆向量落库、覆盖率统计与增量补齐模块 (src/memory/embedding-sync.js)
 *
 * 从 src/memory-sqlite.js 解耦出的独立向量持久化层：
 * - upsertFactEmbedding：带乐观内容校验与 Float32 BLOB 序列化落盘，并在同毫秒更新时主动失效内存向量缓存；
 * - getEmbeddingStats：统计有效事实向量覆盖率、目标模型失配数与模型分布；
 * - syncMissingEmbeddings：按缺失优先与重要度排序增量生成或升级向量。
 */
function createEmbeddingStore({ db, isClosed = () => false, invalidateVector = () => { } }) {
    function upsertFactEmbedding({ factId, model = '', vector = [], expectedContent = undefined, nowMs = Date.now(), } = {}) {
        if (isClosed())
            return false;
        const fid = Number(factId);
        if (!Number.isSafeInteger(fid) || fid <= 0 || !Array.isArray(vector) || vector.length === 0)
            return false;
        if (expectedContent !== undefined) {
            const curFact = db.prepareCached('SELECT content, archived FROM memory_facts WHERE id = ?').get(fid);
            if (!curFact ||
                Number(curFact.archived) !== 0 ||
                String(curFact.content ?? '') !== String(expectedContent)) {
                return false;
            }
        }
        const cleanVec = vector.map((n) => Number(Number(n).toFixed(6)) || 0);
        const f32 = Float32Array.from(cleanVec);
        const vecBlob = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
        db.prepareCached(`
      INSERT INTO memory_embeddings(fact_id, model, dim, vector_json, vector_blob, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(fact_id) DO UPDATE SET
        model = excluded.model,
        dim = excluded.dim,
        vector_json = excluded.vector_json,
        vector_blob = excluded.vector_blob,
        updated_at = excluded.updated_at
    `).run(fid, String(model || '').slice(0, 100), cleanVec.length, JSON.stringify(cleanVec), vecBlob, Number(nowMs) || Date.now());
        // Timestamps may repeat when multiple updates land in the same millisecond.
        invalidateVector(fid);
        return true;
    }
    function getEmbeddingStats(targetModel = '') {
        if (isClosed())
            return { totalFacts: 0, embeddedFacts: 0, missingFacts: 0, mismatchedFacts: 0, models: [] };
        const cleanTarget = String(targetModel || '').trim();
        const hasTarget = Boolean(cleanTarget && cleanTarget !== 'none');
        const totalFacts = Number(db.prepareCached(`SELECT COUNT(*) AS c FROM memory_facts WHERE archived = 0`).get()?.c) || 0;
        const embeddedFacts = Number(db
            .prepareCached(`
      SELECT COUNT(*) AS c FROM memory_embeddings e
      JOIN memory_facts f ON f.id = e.fact_id
      WHERE f.archived = 0
    `)
            .get()?.c) || 0;
        const mismatchedFacts = hasTarget
            ? Number(db
                .prepareCached(`
          SELECT COUNT(*) AS c FROM memory_embeddings e
          JOIN memory_facts f ON f.id = e.fact_id
          WHERE f.archived = 0 AND COALESCE(e.model, '') <> ?
        `)
                .get(cleanTarget)?.c) || 0
            : 0;
        const models = db
            .prepareCached(`
      SELECT e.model AS model, e.dim AS dim, COUNT(*) AS count
      FROM memory_embeddings e
      JOIN memory_facts f ON f.id = e.fact_id
      WHERE f.archived = 0
      GROUP BY e.model, e.dim
      ORDER BY count DESC
    `)
            .all()
            .map((r) => ({
            model: String(r.model || ''),
            dim: Number(r.dim) || 0,
            count: Number(r.count) || 0,
        }));
        return {
            totalFacts,
            embeddedFacts,
            missingFacts: Math.max(0, totalFacts - embeddedFacts),
            mismatchedFacts,
            ...(hasTarget
                ? { targetModel: cleanTarget, matchedFacts: Math.max(0, embeddedFacts - mismatchedFacts) }
                : {}),
            models,
        };
    }
    return { upsertFactEmbedding, getEmbeddingStats };
}
export function createEmbeddingSyncMethods({ db, isClosed = () => false, invalidateVector = () => { }, }) {
    const { upsertFactEmbedding, getEmbeddingStats } = createEmbeddingStore({ db, isClosed, invalidateVector });
    const eligible = supportsKnowledgeChecks(db) ? publicKnowledgeFilter('f') : "f.kind <> 'llm_sleep'";
    async function syncMissingEmbeddings({ embedFn = null, modelName = '', limit = 200, includeMismatched = true, forceAll = false, } = {}) {
        if (isClosed() || typeof embedFn !== 'function') {
            return { processed: 0, embedded: 0, upgraded: 0, failed: 0 };
        }
        const lim = Math.min(2000, Math.max(1, Math.round(Number(limit) || 200)));
        const cleanModel = String(modelName || '').trim();
        const checkMismatch = Boolean(includeMismatched && cleanModel && cleanModel !== 'none');
        let rows;
        if (forceAll) {
            rows = db
                .prepareCached(`
        SELECT f.id, f.content, e.model AS prev_model FROM memory_facts f
        LEFT JOIN memory_embeddings e ON f.id = e.fact_id
        WHERE ${eligible} AND f.archived = 0 AND NOT (f.kind = 'habit' AND f.category = '候选习惯')
        ORDER BY f.importance DESC, f.updated_at DESC
        LIMIT ?
      `)
                .all(lim);
        }
        else if (checkMismatch) {
            rows = db
                .prepareCached(`
        SELECT f.id, f.content, e.model AS prev_model FROM memory_facts f
        LEFT JOIN memory_embeddings e ON f.id = e.fact_id
        WHERE ${eligible} AND f.archived = 0 AND NOT (f.kind = 'habit' AND f.category = '候选习惯') AND (e.fact_id IS NULL OR COALESCE(e.model, '') <> ?)
        ORDER BY CASE WHEN e.fact_id IS NULL THEN 0 ELSE 1 END, f.importance DESC, f.updated_at DESC
        LIMIT ?
      `)
                .all(cleanModel, lim);
        }
        else {
            rows = db
                .prepareCached(`
        SELECT f.id, f.content, e.model AS prev_model FROM memory_facts f
        LEFT JOIN memory_embeddings e ON f.id = e.fact_id
        WHERE ${eligible} AND f.archived = 0 AND NOT (f.kind = 'habit' AND f.category = '候选习惯') AND e.fact_id IS NULL
        ORDER BY f.importance DESC, f.updated_at DESC
        LIMIT ?
      `)
                .all(lim);
        }
        let embedded = 0;
        let upgraded = 0;
        let failed = 0;
        let lastError = '';
        const YIELD_BATCH_SIZE = 25;
        for (let idx = 0; idx < rows.length; idx += 1) {
            if (idx > 0 && idx % YIELD_BATCH_SIZE === 0) {
                await new Promise((resolve) => setImmediate(resolve));
                if (isClosed())
                    break;
            }
            const r = rows[idx];
            try {
                const vec = await embedFn(r.content);
                if (Array.isArray(vec) &&
                    vec.length > 0 &&
                    upsertFactEmbedding({
                        factId: r.id,
                        model: cleanModel,
                        vector: vec,
                        expectedContent: r.content,
                    })) {
                    embedded += 1;
                    if (r.prev_model && r.prev_model !== cleanModel)
                        upgraded += 1;
                }
                else {
                    failed += 1;
                    if (!lastError)
                        lastError = 'Embedding 返回空向量';
                }
            }
            catch (err) {
                failed += 1;
                if (!lastError)
                    lastError = String(err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err).slice(0, 180);
            }
        }
        return {
            processed: rows.length,
            embedded,
            upgraded,
            failed,
            ...(lastError ? { lastError } : {}),
        };
    }
    return {
        upsertFactEmbedding,
        getEmbeddingStats,
        syncMissingEmbeddings,
    };
}
