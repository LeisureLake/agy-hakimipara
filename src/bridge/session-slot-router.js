// @ts-check
/**
 * 多槽会话路由与 KV 缓存保护器 (src/bridge/session-slot-router.js)
 *
 * 为每个群/私聊维护独立的推理槽位，防止重度查证或长工具输出污染日常快聊上下文与前缀 KV 缓存：
 * - `chat` 槽位：日常高频闲聊主槽（直接复用原 sessionId，零破坏既有持久化）；
 * - `verify` 槽位：事实核查、深度推理、多步检索专用槽位；
 * - `work` 槽位：远程派活、代码/文档/媒体重任务专用槽位。
 *
 * 副槽支持 180 秒粘性保活，完成后仅将精简结论（<= 220 字）作为轻量摘要回注给 `chat` 主槽。
 */
export const SESSION_SLOTS = Object.freeze({
    CHAT: 'chat',
    VERIFY: 'verify',
    WORK: 'work',
});
export const DEFAULT_MULTI_SLOT_CONFIG = Object.freeze({
    enabled: true,
    stickyMs: 180_000,
    maxHandoffSummaryChars: 220,
});
const VERIFY_REASONS = new Set(['fact_check', 'fact_check_auto', 'idiom_analyze']);
const WORK_REASONS = new Set(['remote_task', 'work_handoff']);
export function classifyWakeSlot({ reason = '', intentSniff = null, stickySlot = '', stickyActive = false, } = {}) {
    const base = String(reason || '')
        .split(':')[0]
        .trim();
    if (VERIFY_REASONS.has(base))
        return SESSION_SLOTS.VERIFY;
    if (WORK_REASONS.has(base))
        return SESSION_SLOTS.WORK;
    if (intentSniff && typeof intentSniff === 'object') {
        if (intentSniff.needsFactCheck || intentSniff.needsDeepVerify)
            return SESSION_SLOTS.VERIFY;
        if (intentSniff.needsRemoteWork || intentSniff.needsHeavyTool)
            return SESSION_SLOTS.WORK;
    }
    if (stickyActive && (stickySlot === SESSION_SLOTS.VERIFY || stickySlot === SESSION_SLOTS.WORK)) {
        return stickySlot;
    }
    return SESSION_SLOTS.CHAT;
}
export function createSessionSlotRouter({ getState, getConfig = () => DEFAULT_MULTI_SLOT_CONFIG, saveState = () => { }, } = {}) {
    const stickyByKey = new Map(); // key -> { slot, expiresAt }
    const handoffSummaries = new Map(); // key -> [{ slot, summary, at }]
    function ensureSlotsStore() {
        const state = typeof getState === 'function' ? getState() : null;
        if (!state || typeof state !== 'object')
            return null;
        if (!state.sessionSlots || typeof state.sessionSlots !== 'object') {
            state.sessionSlots = {};
        }
        return state;
    }
    function resolveConfig() {
        const raw = typeof getConfig === 'function' ? getConfig() : null;
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            enabled: src.enabled !== false,
            stickyMs: Math.max(10_000, Math.min(600_000, Number(src.stickyMs) || DEFAULT_MULTI_SLOT_CONFIG.stickyMs)),
            maxHandoffSummaryChars: Math.max(80, Math.min(600, Number(src.maxHandoffSummaryChars) || DEFAULT_MULTI_SLOT_CONFIG.maxHandoffSummaryChars)),
        };
    }
    function resolveSlotForTurn(key, { reason = '', intentSniff = null, nowMs = Date.now(), } = {}) {
        const cfg = resolveConfig();
        if (!cfg.enabled)
            return SESSION_SLOTS.CHAT;
        const st = stickyByKey.get(key);
        const stickyActive = Boolean(st && st.expiresAt > nowMs);
        if (st && !stickyActive)
            stickyByKey.delete(key);
        const slot = classifyWakeSlot({
            reason,
            intentSniff,
            stickySlot: st?.slot || '',
            stickyActive,
        });
        if (slot !== SESSION_SLOTS.CHAT) {
            stickyByKey.set(key, { slot, expiresAt: nowMs + cfg.stickyMs });
        }
        return slot;
    }
    function getSlotSessionId(key, slot = SESSION_SLOTS.CHAT) {
        const state = typeof getState === 'function' ? getState() : null;
        if (!state)
            return '';
        if (slot === SESSION_SLOTS.CHAT)
            return String(state.sessions?.[key] || '');
        return String(state.sessionSlots?.[key]?.[slot] || '');
    }
    function setSlotSessionId(key, slot, sessionId) {
        const state = ensureSlotsStore();
        if (!state || !key)
            return;
        const cleanId = String(sessionId || '').trim();
        if (slot === SESSION_SLOTS.CHAT) {
            if (cleanId)
                state.sessions[key] = cleanId;
            else
                delete state.sessions[key];
            saveState();
            return;
        }
        const store = (state.sessionSlots ??= {});
        const ids = (store[key] ??= {});
        if (cleanId)
            ids[slot] = cleanId;
        else
            delete ids[slot];
        if (!Object.keys(ids).length)
            delete store[key];
        saveState();
    }
    function recordHandoffSummary(key, slot, rawSummary, nowMs = Date.now()) {
        const cfg = resolveConfig();
        const clean = String(rawSummary || '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!key || !clean || slot === SESSION_SLOTS.CHAT)
            return;
        const clipped = clean.length > cfg.maxHandoffSummaryChars
            ? `${clean.slice(0, cfg.maxHandoffSummaryChars - 1)}…`
            : clean;
        const list = handoffSummaries.get(key) || [];
        list.push({ slot, summary: clipped, at: nowMs });
        while (list.length > 3)
            list.shift();
        handoffSummaries.set(key, list);
    }
    function consumeHandoffSummaryLines(key, maxAgeMs = 15 * 60_000, nowMs = Date.now()) {
        const list = handoffSummaries.get(key);
        if (!Array.isArray(list) || list.length === 0)
            return [];
        handoffSummaries.delete(key);
        return list
            .filter((item) => nowMs - item.at <= maxAgeMs)
            .map((item) => `- [${item.slot === SESSION_SLOTS.VERIFY ? '查证结论' : '任务结果'}] ${item.summary}`);
    }
    function clearSessionSlots(key) {
        stickyByKey.delete(key);
        handoffSummaries.delete(key);
        const state = typeof getState === 'function' ? getState() : null;
        if (state?.sessionSlots && Object.hasOwn(state.sessionSlots, key)) {
            delete state.sessionSlots[key];
            saveState();
        }
    }
    return {
        resolveSlotForTurn,
        getSlotSessionId,
        setSlotSessionId,
        recordHandoffSummary,
        consumeHandoffSummaryLines,
        clearSessionSlots,
    };
}
