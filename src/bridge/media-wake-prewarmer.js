// @ts-check
/**
 * 复杂消息（多图 / 多层合并转发）唤醒前有界并发预热器 (src/bridge/media-wake-prewarmer.js)
 *
 * 在防抖等待窗口期并行预热未读队列中的图片缓冲与合并转发节点，
 * 单飞去重 + 总时间预算封顶，显著降低复杂富媒体唤醒回合的首包串行 I/O 尾延迟。
 */
export function createMediaWakePrewarmer({ concurrency = 3, defaultBudgetMs = 600 } = {}) {
    let generation = 0;
    const maxWorkers = Math.max(1, Math.min(8, Number(concurrency) || 3));
    const inFlight = new Map(); // dedupKey -> Promise<boolean>
    const warmed = new Set(); // bounded LRU set of warmed keys
    function markWarmed(key) {
        warmed.delete(key);
        warmed.add(key);
        while (warmed.size > 512) {
            const oldest = warmed.keys().next().value;
            if (oldest === undefined)
                break;
            warmed.delete(oldest);
        }
    }
    async function runSingleFlight(dedupKey, fn) {
        if (warmed.has(dedupKey))
            return true;
        let p = inFlight.get(dedupKey);
        if (!p) {
            p = Promise.resolve()
                .then(fn)
                .then((ok) => {
                if (ok !== false && inFlight.get(dedupKey) === p)
                    markWarmed(dedupKey);
                return ok !== false;
            })
                .catch(() => false)
                .finally(() => {
                if (inFlight.get(dedupKey) === p)
                    inFlight.delete(dedupKey);
            });
            inFlight.set(dedupKey, p);
        }
        return p;
    }
    async function prewarmComplexWakeMedia({ sessionKey = '', unreadMessages = [], warmMediaItem = null, warmForwardId = null, budgetMs = defaultBudgetMs, } = {}) {
        const epoch = generation;
        const list = Array.isArray(unreadMessages) ? unreadMessages : [];
        if (!list.length)
            return { mediaWarmed: 0, forwardsWarmed: 0, timedOut: false };
        const tasks = [];
        const seen = new Set();
        for (const msg of list) {
            if (!msg || msg.recalled)
                continue;
            if (typeof warmMediaItem === 'function' && Array.isArray(msg.media)) {
                for (const m of msg.media) {
                    const ref = String(m?.url || m?.file || m?.fileId || '').trim();
                    if (!ref)
                        continue;
                    const k = `media:${sessionKey}:${ref}`;
                    if (seen.has(k) || warmed.has(k))
                        continue;
                    seen.add(k);
                    tasks.push({ type: 'media', key: k, run: () => warmMediaItem(m, msg) });
                    if (tasks.length >= 12)
                        break;
                }
            }
            if (typeof warmForwardId === 'function' && Array.isArray(msg.forwardIds)) {
                for (const fid of msg.forwardIds) {
                    const cleanId = String(fid || '').trim();
                    if (!cleanId)
                        continue;
                    const k = `fwd:${sessionKey}:${cleanId}`;
                    if (seen.has(k) || warmed.has(k))
                        continue;
                    seen.add(k);
                    tasks.push({ type: 'forward', key: k, run: () => warmForwardId(cleanId, msg) });
                    if (tasks.length >= 12)
                        break;
                }
            }
            if (tasks.length >= 12)
                break;
        }
        if (!tasks.length)
            return { mediaWarmed: 0, forwardsWarmed: 0, timedOut: false };
        let mediaWarmed = 0;
        let forwardsWarmed = 0;
        let cursor = 0;
        let timedOut = false;
        const capMs = Math.max(50, Math.min(5000, Number(budgetMs) || defaultBudgetMs));
        const deadline = performance.now() + capMs;
        const workers = Array.from({ length: Math.min(maxWorkers, tasks.length) }, async () => {
            while (epoch === generation && cursor < tasks.length) {
                if (performance.now() >= deadline) {
                    timedOut = true;
                    break;
                }
                const item = tasks[cursor];
                cursor += 1;
                const ok = await runSingleFlight(item.key, item.run);
                if (ok) {
                    if (item.type === 'media')
                        mediaWarmed += 1;
                    else
                        forwardsWarmed += 1;
                }
            }
        });
        let timer;
        await Promise.race([
            Promise.all(workers),
            new Promise((resolve) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    resolve();
                }, capMs);
                timer.unref?.();
            }),
        ]).finally(() => {
            if (timer)
                clearTimeout(timer);
        });
        return { mediaWarmed, forwardsWarmed, timedOut };
    }
    return {
        prewarmComplexWakeMedia,
        hasWarmed: (k) => warmed.has(k),
        clear: () => {
            generation++;
            warmed.clear();
            inFlight.clear();
        },
    };
}
