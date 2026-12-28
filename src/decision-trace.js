/**
 * 决策追踪环形缓冲区 (src/decision-trace.js)
 *
 * 用于回答「为什么刚才没回 / 为什么没画图 / 为什么没发语音 / 求真卡在哪」，
 * 将分散在白名单、静音、沉默判官、生图限流、TTS 超时降级等节点的决策结果统一记录，
 * 并在控制台提供一键跳转配置入口 (actionHint)。
 */
const VALID_CATEGORIES = new Set(['wake', 'image', 'voice', 'task']);
const VALID_OUTCOMES = new Set(['blocked', 'degraded', 'passed', 'error']);
function clampInt(val, def, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return def;
    return Math.min(max, Math.max(min, Math.round(n)));
}
function sanitizeTraceText(raw, maxLen = 180) {
    const s = String(raw ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim();
    if (!s)
        return '';
    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}
function inferChannelFromKey(key = '', explicit = '') {
    const ch = String(explicit || '')
        .trim()
        .toLowerCase();
    if (ch)
        return ch;
    const k = String(key || '')
        .trim()
        .toLowerCase();
    if (k.startsWith('wechat:'))
        return 'wechat';
    if (k.startsWith('telegram:'))
        return 'telegram';
    if (k.startsWith('discord:'))
        return 'discord';
    if (k.startsWith('bili:'))
        return 'bili';
    return 'qq';
}
function normalizeActionHint(hint) {
    if (!hint || typeof hint !== 'object')
        return null;
    const label = sanitizeTraceText(hint.label, 40);
    const view = sanitizeTraceText(hint.view, 32);
    if (!label || !view)
        return null;
    const targetId = sanitizeTraceText(hint.targetId, 64);
    return targetId ? { label, view, targetId } : { label, view };
}
/**
 * 创建内存环形决策追踪存储。
 */
export function createDecisionTraceStore({ maxEntries = 120 } = {}) {
    const cap = clampInt(maxEntries, 120, 20, 500);
    const entries = [];
    let seq = 0;
    function record({ key = '', channel = '', category = 'wake', outcome = 'blocked', stage = '', reason = '', detail = '', actionHint = null, ts = Date.now(), } = {}) {
        const cleanKey = sanitizeTraceText(key, 80);
        const cleanCat = VALID_CATEGORIES.has(category) ? category : 'wake';
        const cleanOut = VALID_OUTCOMES.has(outcome) ? outcome : 'blocked';
        const entry = {
            id: ++seq,
            ts: Number.isFinite(Number(ts)) && Number(ts) > 0 ? Number(ts) : Date.now(),
            key: cleanKey,
            channel: inferChannelFromKey(cleanKey, channel),
            category: cleanCat,
            outcome: cleanOut,
            stage: sanitizeTraceText(stage, 48),
            reason: sanitizeTraceText(reason, 140),
            detail: sanitizeTraceText(detail, 180),
            actionHint: normalizeActionHint(actionHint),
        };
        entries.unshift(entry);
        if (entries.length > cap) {
            entries.length = cap;
        }
        return entry;
    }
    function list({ key = '', category = '', outcome = '', limit = 40 } = {}) {
        const cleanKey = String(key || '').trim();
        const cleanCat = String(category || '')
            .trim()
            .toLowerCase();
        const cleanOut = String(outcome || '')
            .trim()
            .toLowerCase();
        const lim = clampInt(limit, 40, 1, cap);
        const summary = {
            total: 0,
            blocked: 0,
            degraded: 0,
            passed: 0,
            error: 0,
            byCategory: { wake: 0, image: 0, voice: 0, task: 0 },
        };
        const matched = [];
        for (const item of entries) {
            if (cleanKey && item.key !== cleanKey)
                continue;
            summary.total += 1;
            summary[item.outcome] = (summary[item.outcome] || 0) + 1;
            summary.byCategory[item.category] = (summary.byCategory[item.category] || 0) + 1;
            if (cleanCat && item.category !== cleanCat)
                continue;
            if (cleanOut && item.outcome !== cleanOut)
                continue;
            if (matched.length < lim)
                matched.push(item);
        }
        return { entries: matched, summary, maxEntries: cap };
    }
    function clear() {
        entries.length = 0;
        return { ok: true, cleared: true };
    }
    return { record, list, clear };
}
