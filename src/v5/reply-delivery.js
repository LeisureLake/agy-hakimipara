// Compare the final, explicit || segments with what was actually sent. Never
// dispatch an envelope, a model draft or a substitute for an unacknowledged bit.
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
const MAX_BUBBLES = 32;
const plain = (text) => typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 4096 &&
    !/[<>{}\x00-\x1f]|[|]{2}/u.test(text) &&
    stripHiddenProactiveTags(text) === text;
function layout(env, stream, pending) {
    if (env?.kind !== 'reply' ||
        env.recoveredLenient ||
        stream?.poisoned ||
        stream?.abortedByPerm ||
        !Array.isArray(env.messages) ||
        !env.messages.length ||
        env.messages.length > MAX_BUBBLES ||
        !env.messages.every(plain))
        return null;
    const expected = env.messages.slice();
    const sent = stream?.sentCount ?? 0;
    if (sent !== (stream?.streamedRawCount ?? 0))
        return null;
    let join = '';
    const prefix = stream?.sentSentencePrefix;
    if (prefix) {
        if (stream?.splitMode !== 'sentence' || !sent || !expected[0].startsWith(prefix))
            return null;
        // Only the first streamed split can be automatic. A delimiter immediately
        // after that prefix still starts a separate author-selected bubble.
        const rest = expected[0].slice(prefix.length);
        const mark = prefix.match(/[，；]$/u)?.[0] || '';
        expected[0] = mark ? prefix.slice(0, -1) : prefix;
        if (rest) {
            if (rest.trim() !== rest)
                return null;
            expected.splice(1, 0, rest);
            join = mark;
        }
    }
    if (sent + pending !== expected.length || expected.length > MAX_BUBBLES)
        return null;
    return { expected, join };
}
// One receipt per confirmed wake. Queueing a tail is never proof of delivery.
// ACKs may race ahead of seal (including the entire streamed response).
export function createReplyReceipt(deliver) {
    const confirmed = new Map();
    const ids = new Set();
    let plan = null;
    let closed = false;
    function cancel() {
        closed = true;
        plan = null;
        confirmed.clear();
        ids.clear();
    }
    function finish() {
        if (!plan || confirmed.size < plan.expected.length)
            return;
        const { expected, join } = plan;
        const messages = expected.map((_, i) => confirmed.get(i));
        const valid = confirmed.size === messages.length && messages.every((text, i) => text === expected[i]);
        cancel();
        if (!valid)
            return;
        if (join)
            messages.splice(0, 2, messages[0] + join + messages[1]);
        // An optional consumer must never turn an acknowledged QQ send into a retry.
        try {
            void Promise.resolve(deliver(messages)).catch((cause) => fallbackChannel.publish('bridge.reply-delivery:fallback:finish.resolve', cause));
        }
        catch (cause) {
            fallbackChannel.publish('bridge.reply-delivery:fallback:finish.catch', cause);
        }
    }
    return {
        ack(i, text, id) {
            if (closed)
                return;
            if (!Number.isSafeInteger(i) ||
                i < 0 ||
                i >= MAX_BUBBLES ||
                confirmed.has(i) ||
                !plain(text) ||
                !/^-?[1-9]\d*$/.test(String(id)) ||
                ids.has(String(id)))
                return cancel();
            ids.add(String(id));
            confirmed.set(i, text);
            finish();
        },
        seal(env, stream, pending) {
            if (closed)
                return;
            if (plan)
                return cancel();
            plan = layout(env, stream, pending);
            if (!plan)
                return cancel();
            finish();
        },
        cancel,
    };
}
/**
 * 流式尾段精确对齐器 (P0-02)：
 * 当流式抢发中途发生瞬时错误或模型最终输出前插新段时，优先按实际已送达的 `sentTexts`
 * 顺序与出现次数消费已发气泡，避免重发已送达气泡或因索引错位漏发尾段。
 */
export function alignStreamedTailBubbles(cappedRaw = [], sentTexts = [], streamedRawCnt = 0, sanitizeFn = (s) => String(s ?? '').trim()) {
    const list = Array.isArray(cappedRaw) ? cappedRaw : [];
    const sent = Array.isArray(sentTexts) ? sentTexts.map((t) => sanitizeFn(t)).filter(Boolean) : [];
    if (sent.length === 0) {
        return streamedRawCnt > 0 ? list.slice(streamedRawCnt) : list.slice();
    }
    const remaining = [];
    let sentIdx = 0;
    for (let i = 0; i < list.length; i += 1) {
        const clean = sanitizeFn(list[i]);
        if (sentIdx < sent.length && clean && clean === sent[sentIdx]) {
            sentIdx += 1;
            continue;
        }
        remaining.push(list[i]);
    }
    if (sentIdx === sent.length) {
        return remaining;
    }
    // 没有可靠文本锚点完全匹配时，按实际已送达数量安全回退
    return list.slice(Math.min(list.length, Math.max(sent.length, Number(streamedRawCnt) || 0)));
}
