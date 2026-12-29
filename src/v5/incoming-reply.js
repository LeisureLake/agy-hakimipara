export const REPLY_INFO_TTL_MS = 10 * 60 * 1000;
// 只认本进程实际收到的明文消息。持久化恢复、模型参数和撤回占位符均无法复制此关联。
const incomingRefs = new WeakMap();
export function incomingReplyRef(msg) {
    return incomingRefs.get(msg);
}
export function rememberIncomingRef(key, msg) {
    if (!msg?.messageId || msg.isSelf || msg.hasMedia || msg.hasForward || msg.recalled)
        return;
    if (!/^-?[1-9]\d*$/.test(String(msg.messageId)) || !Number.isSafeInteger(Number(msg.messageId)))
        return;
    incomingRefs.set(msg, { key, id: String(msg.messageId), ts: Date.now() });
}
// 快发仅接受近期真实入站的消息 ID。序号别名、歧义和恢复记录交给回合结束时的解析器。
export function canStreamIncomingReply(key, st, id, throughSeq) {
    if (!Array.isArray(st?.recentMessages) || !Number.isSafeInteger(throughSeq))
        return false;
    let target;
    for (const msg of st.recentMessages) {
        if (!msg)
            continue;
        if (String(msg.seq) === id && String(msg.messageId) !== id)
            return false;
        if (String(msg.messageId) !== id)
            continue;
        if (target ||
            msg.recalled ||
            msg.isSelf ||
            msg.hasMedia ||
            msg.hasForward ||
            msg.seq === undefined ||
            !Number.isSafeInteger(msg.seq) ||
            msg.seq <= 0 ||
            msg.seq > throughSeq)
            return false;
        target = msg;
    }
    const ref = target && incomingRefs.get(target);
    return Boolean(ref && ref.key === key && ref.id === id && Date.now() - ref.ts < REPLY_INFO_TTL_MS);
}
