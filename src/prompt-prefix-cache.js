// @ts-check
/**
 * 提示词固定前缀缓存器 (src/prompt-prefix-cache.js)
 *
 * 将稳定的静态人设、身份声明、行为契约与规则块按指纹缓存，
 * 减少每轮唤醒重复字符串拼接与格式化开销，并统计累计节省字符数。
 */
import { createHash } from 'node:crypto';
export function createPromptPrefixCache({ maxEntries = 64, ttlMs = 300_000 } = {}) {
    const safeMaxEntries = Math.max(4, Math.round(Number(maxEntries) || 64));
    const safeTtlMs = Math.max(1000, Math.round(Number(ttlMs) || 300_000));
    /** @type {Map<string, { value: string, expiresAt: number }>} */
    const store = new Map();
    let hits = 0;
    let misses = 0;
    let savedChars = 0;
    function normalizeKey(fingerprint) {
        if (Array.isArray(fingerprint)) {
            return createHash('sha1')
                .update(fingerprint.map((p) => String(p ?? '')).join('\u0000'))
                .digest('hex');
        }
        const raw = String(fingerprint ?? '');
        if (raw.length <= 96)
            return raw;
        return createHash('sha1').update(raw).digest('hex');
    }
    function pruneExpired(now) {
        for (const [key, entry] of store) {
            if (entry.expiresAt <= now)
                store.delete(key);
        }
    }
    /**
     * 获取或构建固定前缀文本。
     * @param {string | unknown[]} fingerprint
     * @param {() => string} builder
     * @param {number} [now]
     * @returns {string}
     */
    function getOrBuild(fingerprint, builder, now = Date.now()) {
        const key = normalizeKey(fingerprint);
        if (!key)
            return typeof builder === 'function' ? String(builder() ?? '') : '';
        const hit = store.get(key);
        if (hit && hit.expiresAt > now) {
            hits += 1;
            savedChars += hit.value.length;
            store.delete(key);
            store.set(key, hit);
            return hit.value;
        }
        if (hit)
            store.delete(key);
        misses += 1;
        const value = typeof builder === 'function' ? String(builder() ?? '') : '';
        pruneExpired(now);
        store.set(key, { value, expiresAt: now + safeTtlMs });
        while (store.size > safeMaxEntries) {
            const oldest = store.keys().next().value;
            if (oldest === undefined)
                break;
            store.delete(oldest);
        }
        return value;
    }
    function invalidate(fingerprint) {
        const key = normalizeKey(fingerprint);
        return store.delete(key);
    }
    function clear() {
        store.clear();
    }
    function getStats() {
        return {
            hits,
            misses,
            savedChars,
            size: store.size,
        };
    }
    return {
        getOrBuild,
        invalidate,
        clear,
        getStats,
    };
}
/** 全局默认单例，供桥接层与基准脚本共享。 */
export const globalPromptPrefixCache = createPromptPrefixCache();
