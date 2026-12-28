import { createReplyReceipt } from './reply-delivery.js';
// A non-serializable handle follows the existing in-process timing object. The
// prompt, model, stored social state and metrics never carry a callback or ID.
const handle = Symbol('reply delivery');
const pending = new WeakMap();
export function liveReplyInput(bot, getBot, getSelfUserId, self, messageId, receivedAt, eventPeerId) {
    const epoch = bot?._connectionEpoch;
    const http = bot?._httpEpoch;
    const actionPeer = bot?.getActivePeerIdentity?.()?.peerId;
    if (!actionPeer || !eventPeerId || !self || !Number.isInteger(epoch))
        return null;
    return {
        messageId,
        receivedAt,
        current() {
            const active = bot.getActivePeerIdentity();
            return (getBot() === bot &&
                String(getSelfUserId()) === String(self) &&
                bot._connectionEpoch === epoch &&
                bot._httpEpoch === http &&
                active?.peerId === actionPeer &&
                String(active.selfId) === String(self) &&
                bot.isEventPeerMatched?.({ peerId: eventPeerId }, { self_id: self }) === true);
        },
    };
}
export function ownerReplySource(key, st, owner) {
    const m = st?.unread?.[0];
    if (!owner ||
        !m ||
        st.unread.length !== 1 ||
        m.isSelf !== false ||
        m.isOwner !== true ||
        m.kind ||
        m.recalled ||
        m.quotedMessageId ||
        m.hasMedia ||
        m.hasForward ||
        !m.messageId ||
        !m.receivedAt ||
        !(m.receivedAt > 0) ||
        key !== 'qq:private:' + m.userId ||
        !Number.isSafeInteger(m.seq) ||
        m.seq <= 0 ||
        m.seq !== st.lastUnreadSeq)
        return null;
    return { messageId: m.messageId, receivedAt: m.receivedAt, seq: m.seq };
}
export function attachReplyTicket({ key, sessionId, delivery, wakeTiming, snapshot, st, current, intact, }) {
    const source = delivery?.source;
    if (!source ||
        !intact ||
        !sessionId ||
        !current() ||
        !wakeTiming ||
        wakeTiming.receivedAt !== source.receivedAt ||
        wakeTiming.content !== 'text' ||
        snapshot?.partial !== false ||
        snapshot.messages?.length !== 1 ||
        snapshot.readThroughSeq !== source.seq ||
        snapshot.messages[0]?.seq !== source.seq ||
        String(st.unread?.[0]?.messageId) !== String(source.messageId))
        return;
    const ticket = {};
    wakeTiming[handle] = ticket;
    pending.set(ticket, { key, sessionId, seq: source.seq, current, deliver: delivery.deliver });
}
export function takeReplyTicket(data, key, sessionId) {
    const ticket = data?.wakeTiming?.[handle];
    if (!ticket)
        return null;
    const record = pending.get(ticket);
    if (!record)
        return null;
    pending.delete(ticket);
    const { turnId, turn } = data;
    if (record.key !== key || record.sessionId !== sessionId || !turnId || !Number.isSafeInteger(turn))
        return null;
    const receipt = createReplyReceipt((messages) => {
        if (record.current())
            return record.deliver(messages);
    });
    return {
        ack: receipt.ack,
        cancel: receipt.cancel,
        seal(env, stream, count, end) {
            if (end?.turnId !== turnId ||
                end.turn !== turn ||
                (stream?.turnId && stream.turnId !== turnId) ||
                (env.throughSeq !== null && env.throughSeq !== record.seq))
                return receipt.cancel();
            receipt.seal(env, stream, count);
        },
    };
}
