import { fallbackChannel } from '../runtime-error-telemetry.js';
// @ts-check
/**
 * QQ 发送链与提示词队列纯工具函数 (src/bridge/send-chain-utils.js)
 *
 * 从 src/bridge/qq-send-chain-and-prompt-queue.js 拆出的无闭包强耦合辅助函数，
 * 用于降低核心桥接文件体积并保持行为 100% 等价。
 */
import { looksLikeUnfinished } from '../v2-wait.js';
/**
 * 仅脱敏已知令牌集合与令牌碎片，保留普通消息语义。
 * @param {unknown} textVal
 * @param {Iterable<Iterable<string>>} tokenSets
 * @param {(s: string) => boolean} hasFragmentFn
 * @returns {string}
 */
export function redactKnownTokensOnlyHelper(textVal, tokenSets, hasFragmentFn) {
    let s = String(textVal ?? '');
    for (const setRef of tokenSets || []) {
        for (const token of setRef || []) {
            if (token && s.includes(token))
                s = s.split(token).join('***');
        }
    }
    return typeof hasFragmentFn === 'function' && hasFragmentFn(s) ? '***' : s;
}
/**
 * 判断群合并转发发送失败后是否允许安全回退到普通文本发送。
 * @param err 发送失败时返回的网关错误。
 * @returns {boolean}
 */
export function canFallbackAfterForwardErrorHelper(err) {
    if (!err || typeof err !== 'object')
        return false;
    const code = String(err.code || '').trim();
    if (code === 'ONEBOT_RECONFIGURED' || code === 'ONEBOT_RESET' || code === 'ONEBOT_CLOSED') {
        return false;
    }
    if (err._notSentOverWs === true)
        return true;
    if (err.name === 'OneBotApiError') {
        const textMsg = `${err.wording || ''} ${err.message || ''}`;
        if (err.retcode === 404 || err.retcode === 1404)
            return true;
        if (/(?:unsupported|not[_\s-]?(?:support|implement)|unknown[_\s-]?(?:action|api)|invalid[_\s-]?action|does[_\s-]?not[_\s-]?exist|不支持|未实现|未知(?:动作|接口))/i.test(textMsg)) {
            return true;
        }
    }
    return false;
}
/**
 * 归一化单会话提示词开关覆写项。
 * @param {unknown} raw
 * @returns {{ participationHintEnabled?: boolean, proactiveHintEnabled?: boolean } | null}
 */
export function normalizeSessionHintOverrideEntryHelper(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null;
    const out = {};
    if (typeof raw.participationHintEnabled === 'boolean') {
        out.participationHintEnabled = raw.participationHintEnabled;
    }
    if (typeof raw.proactiveHintEnabled === 'boolean') {
        out.proactiveHintEnabled = raw.proactiveHintEnabled;
    }
    return Object.keys(out).length ? out : null;
}
/**
 * 根据近期消息未说完特征与爆发密度建议静默等待毫秒数。
 * @param st 会话的近期消息记录。
 * @param {number} defaultQuietMs
 * @param {number} [now]
 * @returns {number}
 */
export function suggestQuietMsV2Helper(st, defaultQuietMs = 8000, now = Date.now()) {
    const defaultMs = Number(defaultQuietMs) || 8000;
    if (!st)
        return defaultMs;
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const last = [...recent].reverse().find((m) => m && !m.isSelf);
    if (!last)
        return defaultMs;
    const msgTxt = String(last.tail || last.plain || last.text || '').trim();
    if (looksLikeUnfinished(msgTxt))
        return 12000;
    const burst = recent.filter((m) => m && !m.isSelf && now - Number(m.time || 0) < 15000).length;
    if (burst >= 3)
        return 12000;
    return defaultMs;
}
// Filter once for both input preparation and timing. Later arrivals may be
// visible to vision, but must not reset the clock for the original trigger.
export function selectWakeWindow(unread, snapshot, opts, privateChat, measure) {
    const messages = snapshot?.messages || [];
    const shown = new Set(messages.map((msg) => msg.seq));
    const rows = (unread || []).filter((msg) => msg && shown.has(msg.seq));
    if (!measure || !opts.scheduledAt || !opts.wakeAt || !rows.length)
        return { rows };
    const retrySeq = opts.retry?.triggerSeq;
    const incoming = rows.findLast((msg) => !msg.isSelf &&
        msg.receivedAt > 0 &&
        msg.receivedAt <= opts.scheduledAt &&
        (retrySeq == null || msg.seq === retrySeq));
    if (!incoming)
        return { rows };
    const image = rows.some((msg) => msg.media?.some((item) => item.kind === 'image'));
    return {
        rows,
        timing: {
            receivedAt: incoming.receivedAt,
            scheduledAt: opts.scheduledAt,
            wakeAt: opts.wakeAt,
            retryWaitMs: opts.retry ? Math.max(0, opts.wakeAt - opts.retry.firstWakeAt) : 0,
            retryCount: opts.retry?.count ?? 0,
            chat: privateChat ? 'private' : 'group',
            content: image
                ? 'image'
                : messages.some((msg) => msg.hasMedia || msg.media?.length || msg.hasForward)
                    ? 'other'
                    : 'text',
        },
    };
}
export async function waitForWakeInputs(recallTask, imageTask, signal, prompt) {
    const inputs = prompt
        ? Promise.all([recallTask?.task, imageTask?.task, prompt])
        : Promise.all([recallTask?.task, imageTask?.task]);
    if (!signal)
        return inputs;
    if (signal.aborted) {
        inputs.catch((cause) => fallbackChannel.publish('bridge.send-chain-utils:fallback:waitForWakeInputs', cause));
        return [];
    }
    const { promise, resolve } = Promise.withResolvers();
    const cancel = () => resolve([]);
    signal.addEventListener('abort', cancel, { once: true });
    try {
        return await Promise.race([inputs, promise]);
    }
    finally {
        signal.removeEventListener('abort', cancel);
    }
}
export function pickServices(source, ...names) {
    const result = {};
    for (const name of names)
        if (name in source)
            result[name] = source[name];
    return result;
}
