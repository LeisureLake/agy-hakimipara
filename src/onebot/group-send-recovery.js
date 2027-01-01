import { fallbackChannel } from '../runtime-error-telemetry.js';
// @ts-check
/**
 * QQ 群消息假失败回查去重器 (src/onebot/group-send-recovery.js)
 *
 * 解决 OneBot / NapCat / Lagrange 发送群消息返回 PbSendMsg result=241 或
 * delivery was not confirmed 时实际已送达、上层按失败补发导致重复发言的问题：
 * - 120（禁言）、110（已退群/被踢）等永久错误严格优先，不回查、不补发；
 * - 仅对 send_group_msg 歧义错误按 delaysMs=[250, 650] 回查 get_group_msg_history；
 * - 统一提取结构化消息段与 CQ 字符串指纹（正文、引用 ID、媒体类型），按连接身份与群隔离有界已确认 ID 集合。
 */
export const DEFAULT_GROUP_SEND_RECOVERY_CONFIG = Object.freeze({
    enabled: true,
    delaysMs: [250, 650],
    historyCount: 12,
    probeTimeoutMs: 4000,
    allowMediaOnly: false,
});
const PERMANENT_GROUP_SEND_RE = /\b(?:retcode[=:\s]*(?:110|120)|result[=:\s]*(?:110|120))\b|禁言|muted|banned|not\s+in\s+group|已退群|不在该群|被移出|kicked/i;
const AMBIGUOUS_GROUP_SEND_RE = /PbSendMsg\s+result\s*=\s*241|\bresult\s*=\s*241\b|\bretcode\s*[=:]\s*241\b|delivery\s+was\s+not\s+confirmed|ETIMEDOUT|timeout|timed\s+out|socket\s+hang\s+up|ECONNRESET/i;
export function normalizeGroupSendRecoveryConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const delays = Array.isArray(src.delaysMs)
        ? src.delaysMs
            .map((n) => Math.max(50, Math.min(5000, Math.round(Number(n) || 0))))
            .filter((n) => n > 0)
            .slice(0, 3)
        : DEFAULT_GROUP_SEND_RECOVERY_CONFIG.delaysMs;
    return {
        enabled: src.enabled !== false,
        delaysMs: delays.length > 0 ? delays : [...DEFAULT_GROUP_SEND_RECOVERY_CONFIG.delaysMs],
        historyCount: Math.max(4, Math.min(30, Math.round(Number(src.historyCount) || DEFAULT_GROUP_SEND_RECOVERY_CONFIG.historyCount))),
        probeTimeoutMs: Math.max(1000, Math.min(15000, Math.round(Number(src.probeTimeoutMs) || DEFAULT_GROUP_SEND_RECOVERY_CONFIG.probeTimeoutMs))),
        allowMediaOnly: src.allowMediaOnly === true,
    };
}
/**
 * 区分永久错误（120 禁言 / 110 退群等）与歧义错误（241 / delivery was not confirmed / 超时）。
 * 永久错误严格优先：返回 'permanent'，禁止回查与补发。
 */
export function classifyGroupSendError(error) {
    const err = typeof error === 'object' ? error : undefined;
    const retcode = Number(err?.retcode ?? err?.response?.retcode);
    if (retcode === 110 || retcode === 120)
        return 'permanent';
    const msg = String(err?.message ?? err?.response?.message ?? err?.response?.wording ?? error ?? '');
    if (PERMANENT_GROUP_SEND_RE.test(msg))
        return 'permanent';
    if (err?.name === 'TimeoutError' || ['ONEBOT_TIMEOUT', 'ETIMEDOUT'].includes(String(err?.code)))
        return 'ambiguous';
    if (retcode === 241 || AMBIGUOUS_GROUP_SEND_RE.test(msg))
        return 'ambiguous';
    return 'other';
}
function unescapeCqOnce(str) {
    return String(str ?? '')
        .replace(/&#91;/g, '[')
        .replace(/&#93;/g, ']')
        .replace(/&#44;/g, ',')
        .replace(/&amp;/g, '&');
}
function normalizeBodyText(raw) {
    return unescapeCqOnce(raw).replace(/\r\n?/g, '\n').trim();
}
/**
 * 将结构化 OneBot 消息段或 CQ 字符串统一提取为可比对指纹。
 */
export function extractGroupMessageFingerprint(message) {
    let replyId = '';
    const textParts = [];
    const mediaTypes = [];
    if (Array.isArray(message)) {
        for (const seg of message) {
            if (!seg || typeof seg !== 'object')
                continue;
            const type = String(seg.type || '').toLowerCase();
            const data = seg.data && typeof seg.data === 'object' ? seg.data : {};
            if (type === 'text') {
                textParts.push(String(data.text ?? ''));
            }
            else if (type === 'reply') {
                if (!replyId && data.id != null)
                    replyId = String(data.id).trim();
            }
            else if (['image', 'record', 'video', 'file', 'mface', 'face'].includes(type)) {
                mediaTypes.push(type);
            }
            else if (type === 'at' && data.qq != null) {
                textParts.push(`@${String(data.qq).trim()}`);
            }
        }
    }
    else if (typeof message === 'string') {
        const cqRe = /\[CQ:([a-zA-Z0-9_-]+)((?:,[^\]]*)?)\]/g;
        let lastIdx = 0;
        let m;
        while ((m = cqRe.exec(message)) !== null) {
            if (m.index > lastIdx)
                textParts.push(message.slice(lastIdx, m.index));
            const type = String(m[1] || '').toLowerCase();
            const paramsStr = String(m[2] || '');
            if (type === 'reply') {
                const idM = /,id=([^,\]]+)/.exec(paramsStr);
                if (!replyId && idM)
                    replyId = unescapeCqOnce(idM[1]).trim();
            }
            else if (['image', 'record', 'video', 'file', 'mface', 'face'].includes(type)) {
                mediaTypes.push(type);
            }
            else if (type === 'at') {
                const qqM = /,qq=([^,\]]+)/.exec(paramsStr);
                if (qqM)
                    textParts.push(`@${unescapeCqOnce(qqM[1]).trim()}`);
            }
            lastIdx = cqRe.lastIndex;
        }
        if (lastIdx < message.length)
            textParts.push(message.slice(lastIdx));
    }
    const text = normalizeBodyText(textParts.join(''));
    const mediaKey = mediaTypes.join(',');
    return {
        text,
        replyId,
        mediaTypes,
        mediaKey,
        hasText: text.length > 0,
        isMediaOnly: text.length === 0 && mediaTypes.length > 0,
        isEmpty: text.length === 0 && mediaTypes.length === 0,
    };
}
/**
 * 有界已确认消息 ID 集合：按 selfId + groupId 隔离，最多保留 200 群、每群 250 条。
 */
export function createConfirmedGroupMessageRegistry({ maxGroups = 200, maxPerGroup = 250, ttlMs = 300_000 } = {}) {
    const store = new Map();
    let lastSelfId = '';
    function bucketKey(selfId, groupId) {
        return `${String(selfId || '')}:${String(groupId || '')}`;
    }
    function resetIfSelfChanged(selfId) {
        const sid = String(selfId || '').trim();
        if (sid && lastSelfId && sid !== lastSelfId) {
            store.clear();
        }
        if (sid)
            lastSelfId = sid;
    }
    function has(selfId, groupId, messageId) {
        const mid = String(messageId ?? '').trim();
        if (!mid)
            return false;
        resetIfSelfChanged(selfId);
        const set = store.get(bucketKey(selfId, groupId));
        if ((set?.get(mid) ?? 0) > Date.now())
            return true;
        set?.delete(mid);
        return false;
    }
    function mark(selfId, groupId, messageId) {
        const sid = String(selfId || '').trim();
        const gid = String(groupId || '').trim();
        const mid = String(messageId ?? '').trim();
        if (!sid || !gid || !mid)
            return;
        resetIfSelfChanged(sid);
        const key = bucketKey(sid, gid);
        let set = store.get(key);
        if (!set) {
            if (store.size >= maxGroups) {
                const oldestKey = store.keys().next().value;
                if (oldestKey !== undefined)
                    store.delete(oldestKey);
            }
            set = new Map();
            store.set(key, set);
        }
        else {
            // LRU refresh
            store.delete(key);
            store.set(key, set);
        }
        set.delete(mid);
        set.set(mid, Date.now() + ttlMs);
        while (set.size > maxPerGroup) {
            const oldestId = set.keys().next().value;
            if (oldestId !== undefined)
                set.delete(oldestId);
            else
                break;
        }
    }
    function clear() {
        store.clear();
        lastSelfId = '';
    }
    return { has, mark, clear, resetIfSelfChanged };
}
function normalizeHistoryTimeMs(rawTime) {
    const n = Number(rawTime);
    if (!Number.isFinite(n) || n <= 0)
        return 0;
    return n < 1e12 ? n * 1000 : n;
}
/**
 * 在群历史记录中匹配刚刚发生歧义失败的本人发言。
 * 返回匹配的 { message_id, recovered: true }，否则返回 null。
 */
export function matchRecoveredGroupHistory({ historyMessages = [], selfId = '', groupId = '', sentMessage = '', startedAtMs = Date.now(), nowMs = Date.now(), allowMediaOnly = false, registry = null, } = {}) {
    const sid = String(selfId || '').trim();
    const gid = String(groupId || '').trim();
    if (!sid || !gid)
        return null;
    const targetFp = extractGroupMessageFingerprint(sentMessage);
    if (targetFp.isEmpty)
        return null;
    if (targetFp.isMediaOnly && !allowMediaOnly)
        return null;
    const minTimeMs = startedAtMs - (targetFp.isMediaOnly ? 3_000 : 5_000);
    const maxTimeMs = nowMs + 15_000;
    const list = Array.isArray(historyMessages) ? [...historyMessages] : [];
    list.sort((a, b) => {
        const dt = normalizeHistoryTimeMs(b?.time) - normalizeHistoryTimeMs(a?.time);
        if (dt !== 0)
            return dt;
        return ((Number(b?.message_seq ?? b?.message_id) || 0) - (Number(a?.message_seq ?? a?.message_id) || 0));
    });
    const candidates = [];
    for (const item of list) {
        if (!item || typeof item !== 'object')
            continue;
        if (item.group_id != null && String(item.group_id) !== gid)
            continue;
        const itemUid = String(item.user_id ?? item.sender?.user_id ?? '').trim();
        if (!itemUid || itemUid !== sid)
            continue;
        const mid = String(item.message_id ?? '').trim();
        if (!mid)
            continue;
        if (registry?.has?.(sid, gid, mid))
            continue;
        const tMs = normalizeHistoryTimeMs(item.time);
        if (!tMs || tMs < minTimeMs || tMs > maxTimeMs)
            continue;
        const itemFp = extractGroupMessageFingerprint(item.message ?? item.raw_message ?? '');
        if (itemFp.isEmpty)
            continue;
        if (targetFp.replyId !== itemFp.replyId || targetFp.mediaKey !== itemFp.mediaKey)
            continue;
        if (itemFp.text === targetFp.text)
            candidates.push({ message_id: item.message_id, mid });
    }
    if (candidates.length === 0)
        return null;
    // 纯媒体同窗多候选保持“未确认”，避免误判
    if (targetFp.isMediaOnly && candidates.length > 1)
        return null;
    const chosen = candidates[0];
    registry?.mark?.(sid, gid, chosen.mid);
    return { message_id: chosen.message_id, recovered: true };
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * 执行 send_group_msg 歧义错误回查。
 */
export async function probeGroupSendRecovery({ groupId, sentMessage, startedAtMs, getSelfId, fetchHistory, config = {}, registry = null, sleepImpl = sleep, deadlineMs = Infinity, } = {}) {
    if (!fetchHistory || groupId == null)
        return null;
    const cfg = normalizeGroupSendRecoveryConfig(config);
    if (!cfg.enabled)
        return null;
    const deadline = Math.min(Date.now() + cfg.probeTimeoutMs, deadlineMs);
    if (deadline <= Date.now() + 20)
        return null;
    const sid = String((await Promise.resolve().then(() => getSelfId?.(deadline)).catch(() => '')) || '').trim();
    if (!sid)
        return null;
    for (const delay of cfg.delaysMs) {
        const remain = deadline - Date.now();
        if (remain <= 20)
            break;
        await sleepImpl(Math.min(delay, remain));
        const remainForCall = deadline - Date.now();
        if (remainForCall <= 20)
            break;
        try {
            const res = await fetchHistory({
                group_id: Number.isFinite(Number(groupId)) ? Number(groupId) : groupId,
                count: cfg.historyCount,
                timeoutMs: Math.min(remainForCall, cfg.probeTimeoutMs),
            });
            if (Date.now() >= deadline)
                return null;
            const messages = Array.isArray(res) ? res : (res?.messages ?? []);
            const hit = matchRecoveredGroupHistory({
                historyMessages: messages,
                selfId: sid,
                groupId,
                sentMessage,
                startedAtMs: startedAtMs ?? Date.now(),
                nowMs: Date.now(),
                allowMediaOnly: cfg.allowMediaOnly,
                registry,
            });
            if (hit)
                return hit;
        }
        catch (cause) {
            // 回查失败不覆盖原错误，继续下一次尝试或最终抛出原错误
            fallbackChannel.publish('onebot.group-send-recovery:fallback:probeGroupSendRecovery.fetchHistory', cause);
        }
    }
    return null;
}
