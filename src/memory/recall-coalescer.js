// @ts-check
/**
 * 跨请求相同记忆检索合并与短 TTL 缓存器 (src/memory/recall-coalescer.js)
 *
 * 作用：
 * 1. 当同一会话在极短时间窗口内触发多次相同的混合记忆检索时，合并在途 Promise，
 *    避免重复执行 SQLite 全表探测与远端 Embedding 调用；
 * 2. 命中未过期结果缓存时返回浅拷贝数组，防止调用方原地修改污染缓存；
 * 3. 提供 invalidateScope(scope) 供记忆增删改时精准失效指定作用域缓存。
 */
export function createRecallCoalescer({ ttlMs = 4000, maxEntries = 128 } = {}) {
    const safeTtlMs = Math.max(100, Math.round(Number(ttlMs) || 4000));
    const safeMaxEntries = Math.max(8, Math.round(Number(maxEntries) || 128));
    const cache = new Map();
    const inFlight = new Map();
    let hits = 0;
    let coalesced = 0;
    let misses = 0;
    let invalidations = 0;
    function pruneExpired(now) {
        for (const [key, entry] of cache) {
            if (entry.expiresAt <= now)
                cache.delete(key);
        }
    }
    function evictOverflow() {
        while (cache.size > safeMaxEntries) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey === undefined)
                break;
            cache.delete(oldestKey);
        }
    }
    /**
     * 执行带在途并发合并与短 TTL 缓存的检索任务。
     * @template T
     * @param {string} key
     * @param {() => Promise<T[]>} fetcher
     * @param {{ timing?: Record<string, any> | null, scope?: string, now?: number, skipCache?: boolean }} [options]
     * @returns {Promise<T[]>}
     */
    function run(key, fetcher, { timing = null, scope = '', now = Date.now(), skipCache = false, } = {}) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey || typeof fetcher !== 'function') {
            return Promise.resolve().then(() => (typeof fetcher === 'function' ? fetcher() : []));
        }
        if (!skipCache) {
            const cached = cache.get(cleanKey);
            if (cached && cached.expiresAt > now) {
                hits += 1;
                if (timing)
                    timing.resultCached = true;
                // 刷新插入顺序以近似 LRU 淘汰
                cache.delete(cleanKey);
                cache.set(cleanKey, cached);
                return Promise.resolve(cached.value.slice());
            }
            if (cached)
                cache.delete(cleanKey);
        }
        const existing = inFlight.get(cleanKey);
        if (existing) {
            coalesced += 1;
            if (timing)
                timing.coalesced = true;
            return existing.task.then((rows) => (Array.isArray(rows) ? rows.slice() : rows));
        }
        misses += 1;
        const derivedScope = String(scope || cleanKey.split('||', 1)[0] || '').trim();
        let rawResult;
        try {
            rawResult = fetcher();
        }
        catch (err) {
            return Promise.reject(err);
        }
        const task = Promise.resolve(rawResult)
            .then((rows) => {
            if (!skipCache && inFlight.get(cleanKey)?.task === task && Array.isArray(rows)) {
                const writeNow = Date.now();
                pruneExpired(writeNow);
                cache.set(cleanKey, {
                    value: rows.slice(),
                    expiresAt: writeNow + safeTtlMs,
                    scope: derivedScope,
                });
                evictOverflow();
            }
            return rows;
        })
            .finally(() => {
            if (inFlight.get(cleanKey)?.task === task)
                inFlight.delete(cleanKey);
        });
        inFlight.set(cleanKey, { task, scope: derivedScope });
        return task.then((rows) => (Array.isArray(rows) ? rows.slice() : rows));
    }
    function invalidateScope(scope = '') {
        const target = String(scope || '').trim();
        if (!target)
            return 0;
        for (const [key, entry] of inFlight) {
            if (entry.scope === target || entry.scope.startsWith(`${target}:`))
                inFlight.delete(key);
        }
        let removed = 0;
        for (const [key, entry] of cache) {
            if (entry.scope === target || entry.scope.startsWith(`${target}:`) || key.startsWith(`${target}||`)) {
                cache.delete(key);
                removed += 1;
            }
        }
        invalidations += removed;
        return removed;
    }
    function clear() {
        invalidations += cache.size;
        cache.clear();
        inFlight.clear();
    }
    function getStats() {
        return {
            hits,
            coalesced,
            misses,
            invalidations,
            size: cache.size,
            inFlight: inFlight.size,
        };
    }
    return {
        buildKey,
        run,
        invalidateScope,
        clear,
        getStats,
    };
}
/**
 * 规范化缓存键，保证作用域可按前缀失效。
 * @param {string} scope
 * @param {Record<string, unknown>} parts
 * @returns {string}
 */
function buildKey(scope, parts = {}) {
    const cleanScope = String(scope || '').trim();
    const sorted = Object.keys(parts)
        .sort()
        .map((k) => `${k}=${JSON.stringify(parts[k] ?? '')}`);
    return `${cleanScope}||${sorted.join('&')}`;
}
