import { priceUsage } from '../model-prices.js';
function toBill(sample, table) {
    const { buckets: b, model, t } = sample;
    return {
        sessionKey: sample.key || sample.sessionId, model: model || 'unknown', at: t, turns: 1,
        inputTokens: b.cacheMiss, cacheReadTokens: b.cacheHit, cacheWriteTokens: b.cacheWrite,
        outputTokens: b.output, reasoningTokens: b.reasoning,
        estimatedCost: sample.billCost ?? priceUsage(b, { model, at: t, table }).cost.total,
    };
}
// Keep only keys here. The durable, folded JSONL sample owns the data, including
// while runtime.db has a writer. Compaction may not evict unprojected samples.
export function createBillProjection(samples, table, port, log) {
    const unindexed = new Map();
    const pending = new Set();
    let timer;
    let backoff = 40;
    let reported = false;
    function apply(id) {
        const sample = samples.get(id);
        const row = unindexed.get(id);
        if (!port || (!sample && !row))
            return true;
        try {
            if (row) {
                if (!port.apply(row, { id, seq: 0, legacy: false }))
                    return false;
                unindexed.delete(id);
            }
            else if (sample && !port.apply(toBill(sample, table), { id, seq: sample.seq, legacy: sample.billCost === undefined })) {
                return false;
            }
            reported = false;
            return true;
        }
        catch {
            if (!reported)
                log('Token 日汇总写入失败，已保留主账本，正在重试');
            reported = true;
            return false;
        }
    }
    function schedule(ms) {
        if (!pending.size || timer || !port || port.closed())
            return;
        timer = setTimeout(drain, ms);
        timer.unref();
    }
    function drain() {
        timer = undefined;
        if (!port || port.closed())
            return;
        const end = performance.now() + 5;
        let count = 0;
        for (const id of pending) {
            if (!apply(id)) {
                schedule(backoff);
                if (backoff === 640)
                    log('Token 日汇总暂缓，主账本已保存，解锁后自动补写');
                backoff = Math.min(backoff * 2, 1000);
                return;
            }
            pending.delete(id);
            backoff = 40;
            if (++count >= 16 || performance.now() >= end)
                break;
        }
        schedule(0);
    }
    function enqueue(id) {
        if (!port)
            return;
        if (!pending.size && apply(id))
            return;
        pending.add(id);
        schedule(backoff);
    }
    function replay() {
        if (!port)
            return;
        for (const id of samples.keys())
            pending.add(id);
        for (const id of unindexed.keys())
            pending.add(id);
        drain();
    }
    function clear() {
        pending.clear();
        unindexed.clear();
        clearTimeout(timer);
        timer = undefined;
    }
    return { enabled: Boolean(port), unindexed, pending, enqueue, replay, clear };
}
function reverseContribution(upsert, values) {
    const [day, key, model, turns, input, read, write, output, reason, cost, at] = values;
    upsert.run(day, key, model, -turns, -input, -read, -write, -output, -reason, -cost, at);
}
// One receipt per stable sample axis. A newer revision replaces its old
// contribution, even if it moves to another day or model. All three writes
// commit atomically; a busy or failed transaction cannot acknowledge a sample.
export function createBillReceipts(db, upsert, log) {
    const find = db.prepare('SELECT seq, contribution FROM token_bill_receipts WHERE sample_id=?');
    const put = db.prepare('INSERT OR REPLACE INTO token_bill_receipts(sample_id,seq,contribution) VALUES(?,?,?)');
    const cleanup = db.prepare('DELETE FROM token_daily_rollups WHERE day=? AND session_key=? AND model=? AND turns=0');
    const seed = db.prepare("SELECT meta_json FROM runtime_meta WHERE meta_key='token_bill_seed'");
    const mark = db.prepare(`INSERT INTO runtime_meta(meta_key,meta_json,updated_at)
    VALUES ('token_bill_seed', CASE WHEN EXISTS(SELECT 1 FROM token_daily_rollups) THEN 'legacy' ELSE 'empty' END, ?)`);
    let warned = false;
    function apply(receipt, next) {
        const prev = find.get(receipt.id);
        if (prev && receipt.seq >= 0 && Number(prev.seq) >= receipt.seq)
            return;
        if (!seed.get())
            mark.run(Date.now());
        if (!prev && receipt.legacy && seed.get()?.meta_json === 'legacy') {
            if (!warned)
                log('已有旧版日汇总但缺逐条收据，未自动累加历史用量，请按原始账本核对');
            warned = true;
            return;
        }
        const json = JSON.stringify(next);
        if (prev && prev.contribution !== json) {
            const old = JSON.parse(String(prev.contribution));
            reverseContribution(upsert, old);
            cleanup.run(old[0], old[1], old[2]);
        }
        if (prev?.contribution !== json)
            upsert.run(...next);
        put.run(receipt.id, receipt.seq, json);
    }
    return (receipt, values) => {
        const current = find.get(receipt.id);
        if (current && receipt.seq >= 0 && Number(current.seq) >= receipt.seq)
            return;
        db.exec('BEGIN IMMEDIATE');
        try {
            apply(receipt, values);
            db.exec('COMMIT');
        }
        catch (error) {
            if (db.isTransaction)
                db.exec('ROLLBACK');
            throw error;
        }
    };
}
