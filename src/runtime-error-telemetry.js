import { channel, subscribe } from 'node:diagnostics_channel';
// Fallbacks include normal probes (such as missing optional files). Keep their
// counts separate from actual soft errors and never retain the exception.
const fallbackCounts = new Map();
const reasons = new Map();
const FALLBACK_LIMIT = 128;
subscribe('hakimi.fallback', (label) => {
    if (typeof label !== 'string' || label.length > 180 ||
        !/^[a-zA-Z0-9_.-]+:(lookup|write|cleanup|notify|fallback):[a-zA-Z0-9_.$]+$/.test(label))
        return;
    const count = fallbackCounts.get(label) ?? 0;
    fallbackCounts.delete(label);
    if (fallbackCounts.size >= FALLBACK_LIMIT) {
        const oldest = fallbackCounts.keys().next().value;
        if (oldest !== undefined) {
            fallbackCounts.delete(oldest);
            reasons.delete(oldest);
        }
    }
    fallbackCounts.set(label, count + 1);
});
export function getFallbackCounts() {
    return Object.fromEntries(fallbackCounts);
}
/**
 * 轻量级非致命异常遥测环（替代核心热路径静默空 catch {}）
 * 零外部依赖、O(1) 有界环形缓冲，供系统自检与排障读取而绝不撑爆内存。
 */
const MAX_RECENT_ERRORS = 80;
const MAX_DOMAINS = 64;
let totalSoftErrors = 0;
const domainStats = new Map();
const recentRing = [];
export function recordSoftError(domain, error, detail = '') {
    const dom = String(domain || 'unknown').slice(0, 48);
    const msg = String((typeof error === 'object' && error && 'message' in error ? error.message : undefined) ??
        error ??
        'unknown error').slice(0, 240);
    const now = Date.now();
    totalSoftErrors += 1;
    let prev = domainStats.get(dom);
    if (prev) {
        domainStats.delete(dom);
        prev.count += 1;
        prev.lastMessage = msg;
        prev.lastAt = now;
        domainStats.set(dom, prev);
    }
    else {
        if (domainStats.size >= MAX_DOMAINS) {
            const oldestKey = domainStats.keys().next().value;
            if (oldestKey !== undefined)
                domainStats.delete(oldestKey);
        }
        domainStats.set(dom, { count: 1, lastMessage: msg, lastAt: now });
    }
    recentRing.push({
        domain: dom,
        message: msg,
        ...(detail ? { detail: String(detail).slice(0, 120) } : {}),
        at: now,
    });
    if (recentRing.length > MAX_RECENT_ERRORS) {
        recentRing.splice(0, recentRing.length - MAX_RECENT_ERRORS);
    }
}
export function getSoftErrorSnapshot() {
    const byDomain = {};
    for (const [k, v] of domainStats) {
        byDomain[k] = { ...v };
    }
    return {
        totalCount: totalSoftErrors,
        byDomain,
        recent: recentRing.slice(-20),
    };
}
export function resetSoftErrorTelemetry() {
    totalSoftErrors = 0;
    domainStats.clear();
    fallbackCounts.clear();
    reasons.clear();
    recentRing.length = 0;
}
/**
 * Record an operation failure without retaining file paths, user messages,
 * SQL text or transport responses. Callers supply only static operation names.
 */
function operationCategory(error) {
    let category = 'failed';
    try {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (typeof code === 'string' &&
            /^(?:EACCES|EPERM|ENOENT|ENOSPC|EROFS|EIO|EBUSY|ETIMEDOUT|ECONNRESET|SQLITE_(?:BUSY|LOCKED|FULL|READONLY))$/.test(code)) {
            category = code;
        }
        else if (error instanceof SyntaxError)
            category = 'parse';
        else if (error instanceof TypeError)
            category = 'type';
        else if (error instanceof RangeError)
            category = 'range';
        else if (error instanceof Error && error.name === 'AbortError')
            category = 'cancelled';
    }
    catch {
        // Some host errors expose getters that throw. Never replace the original failure.
        category = 'unreadable';
    }
    return category;
}
export function recordOperationFailure(domain, operation, error) {
    recordSoftError(domain, operationCategory(error), operation);
}
const events = channel('hakimi.fallback');
// Keep the original string event for existing subscribers. Only retain allowlisted
// categories locally, never the thrown object, message, path, or request.
export const fallbackChannel = {
    publish(label, cause) {
        events.publish(label);
        if (arguments.length < 2 || !fallbackCounts.has(label))
            return;
        reasons.set(label, { category: operationCategory(cause), lastAt: Date.now() });
    },
};
export function getFallbackReasons() {
    return Object.fromEntries(Array.from(reasons, ([key, value]) => [key, { ...value }]));
}
