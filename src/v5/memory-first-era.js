import { fallbackChannel } from '../runtime-error-telemetry.js';
import { evaluateFirstEraProtection } from '../bm25-search.js';
function isOwnerMemoryFact(scope, ownerUid, ownerQq, ownerWx = '') {
    const sc = String(scope || '')
        .trim()
        .toLowerCase();
    const cleanOwnerUid = String(ownerUid || '').trim();
    const isWcSc = sc.startsWith('wechat:');
    if (sc === 'desktop:pet' && (ownerQq || ownerWx))
        return true;
    if (ownerQq) {
        if (!isWcSc && cleanOwnerUid === ownerQq)
            return true;
        if (sc === `private:${ownerQq}` || sc === `qq:private:${ownerQq}`)
            return true;
    }
    if (ownerWx) {
        if (isWcSc && cleanOwnerUid === ownerWx)
            return true;
        if (sc === `wechat:private:${ownerWx}`)
            return true;
    }
    return false;
}
/**
 * 单调锚定与主人（ownerQQ / ownerWechatId）的初遇时间戳（取历史已持久化锚点、raw_events 与 memory_facts 最早正整数时间），
 * 防止后期 L0 裁剪导致初遇基准向后漂移。
 */
function findFirstInteraction({ db, isClosed, resolveOwnerQq, resolveOwnerWechatId }, ownerQq = resolveOwnerQq(), candidateTs = 0) {
    if (isClosed())
        return 0;
    const cleanOwner = String(ownerQq || '').trim();
    const ownerWx = resolveOwnerWechatId();
    const anchorId = cleanOwner || (ownerWx ? `wx_${ownerWx}` : '');
    if (!anchorId)
        return 0;
    const metaKey = `first_owner_at:${anchorId}`;
    let best = 0;
    const consider = (ts) => {
        const n = Number(ts) || 0;
        if (n > 0 && (best === 0 || n < best))
            best = n;
    };
    consider(candidateTs);
    let storedTs = 0;
    try {
        const metaRow = db
            .prepareCached(`SELECT meta_value FROM memory_kv_meta WHERE meta_key = ?`)
            .get(metaKey);
        storedTs = Number(metaRow?.meta_value) || 0;
        consider(storedTs);
    }
    catch (cause) {
        fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.prepareCached', cause);
    }
    if (cleanOwner) {
        const privBare = `private:${cleanOwner}`;
        const privQq = `qq:private:${cleanOwner}`;
        try {
            const rawMin = db
                .prepareCached(`
          SELECT MIN(created_at) AS min_ts FROM raw_events
          WHERE created_at > 0 AND ((user_id = ? AND LOWER(scope) NOT LIKE 'wechat:%') OR scope = ? OR scope = ? OR LOWER(scope) = 'desktop:pet')
        `)
                .get(cleanOwner, privBare, privQq);
            consider(rawMin?.min_ts);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.prepareCached', cause);
        }
        try {
            const factMin = db
                .prepareCached(`
          SELECT MIN(created_at) AS min_ts FROM memory_facts
          WHERE created_at > 0 AND ((owner_uid = ? AND LOWER(scope) NOT LIKE 'wechat:%') OR scope = ? OR scope = ? OR LOWER(scope) = 'desktop:pet')
        `)
                .get(cleanOwner, privBare, privQq);
            consider(factMin?.min_ts);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.prepareCached', cause);
        }
    }
    if (ownerWx) {
        const privWx = `wechat:private:${ownerWx}`;
        try {
            const rawMinWx = db
                .prepareCached(`
          SELECT MIN(created_at) AS min_ts FROM raw_events
          WHERE created_at > 0 AND ((user_id = ? AND LOWER(scope) LIKE 'wechat:%') OR scope = ?)
        `)
                .get(ownerWx, privWx);
            consider(rawMinWx?.min_ts);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.prepareCached', cause);
        }
        try {
            const factMinWx = db
                .prepareCached(`
          SELECT MIN(created_at) AS min_ts FROM memory_facts
          WHERE created_at > 0 AND ((owner_uid = ? AND LOWER(scope) LIKE 'wechat:%') OR scope = ?)
        `)
                .get(ownerWx, privWx);
            consider(factMinWx?.min_ts);
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.prepareCached', cause);
        }
    }
    if (best > 0 && (storedTs <= 0 || best < storedTs)) {
        try {
            db.prepareCached(`
          INSERT INTO memory_kv_meta(meta_key, meta_value, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(meta_key) DO UPDATE SET
            meta_value = excluded.meta_value,
            updated_at = excluded.updated_at
        `).run(metaKey, String(best), Date.now());
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:resolveFirstOwnerAt.run', cause);
        }
    }
    return best;
}
export function createFirstEraTracking(ports) {
    const { db, isClosed, resolveOwnerQq, resolveOwnerWechatId } = ports;
    const resolveFirstOwnerAt = findFirstInteraction.bind(null, ports);
    /**
     * 在 Sleep 阶段 2 衰减/清理前同步回填主人初遇 30 天内的历史事实（兼容升级前的存量库与乱序补写记录）。
     */
    function syncOwnerFirstEraFactsInTx() {
        const ownerQq = resolveOwnerQq();
        const ownerWx = resolveOwnerWechatId();
        const seedOwner = ownerQq || ownerWx;
        if (!seedOwner)
            return 0;
        const firstMeetAt = resolveFirstOwnerAt(ownerQq);
        if (firstMeetAt <= 0)
            return 0;
        const windowEnd = firstMeetAt + 30 * 24 * 60 * 60 * 1000;
        const windowStart = Math.max(1, firstMeetAt - 3600_000);
        const conds = ["LOWER(scope) = 'desktop:pet'"];
        const condArgs = [];
        if (ownerQq) {
            conds.push("(owner_uid = ? AND LOWER(scope) NOT LIKE 'wechat:%')", 'scope = ?', 'scope = ?');
            condArgs.push(ownerQq, `private:${ownerQq}`, `qq:private:${ownerQq}`);
        }
        if (ownerWx) {
            conds.push("(owner_uid = ? AND LOWER(scope) LIKE 'wechat:%')", 'scope = ?');
            condArgs.push(ownerWx, `wechat:private:${ownerWx}`);
        }
        const rows = db
            .prepareCached(`
      SELECT id, fact_key, content, created_at
      FROM memory_facts
      WHERE COALESCE(first_era, 0) = 0
        AND created_at >= ? AND created_at < ?
        AND (${conds.join(' OR ')})
    `)
            .all(windowStart, windowEnd, ...condArgs);
        if (!rows.length)
            return 0;
        const stmtSetFirstEra = db.prepareCached(`UPDATE memory_facts SET first_era = 1 WHERE id = ?`);
        let marked = 0;
        for (const r of rows) {
            const check = evaluateFirstEraProtection({
                ownerQq: seedOwner,
                firstMeetAt,
                createdAt: r.created_at,
                seed: `${r.fact_key || ''}|${r.content || ''}`,
            });
            if (check.protected) {
                stmtSetFirstEra.run(r.id);
                marked += 1;
            }
        }
        return marked;
    }
    let lastFirstEraSyncedOwner = '';
    function ensureOwnerFirstEraSynced() {
        if (isClosed())
            return;
        const ownerQq = resolveOwnerQq();
        const ownerWx = resolveOwnerWechatId();
        const syncKey = `${ownerQq}|${ownerWx}`;
        if ((!ownerQq && !ownerWx) || syncKey === lastFirstEraSyncedOwner)
            return;
        try {
            syncOwnerFirstEraFactsInTx();
            lastFirstEraSyncedOwner = syncKey;
        }
        catch (cause) {
            fallbackChannel.publish('memory-sqlite:fallback:ensureOwnerFirstEraSynced.syncOwnerFirstEraFactsInTx', cause);
        }
    }
    return { isOwnerMemoryFact, resolveFirstOwnerAt, syncOwnerFirstEraFactsInTx, ensureOwnerFirstEraSynced };
}
