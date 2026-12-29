import { createOwnerRuntime } from '../v5/owner-control.js';
import { readGroupMemory } from '../v5/group-memory.js';
function client(value) {
    return !!value && typeof value === 'object' && 'getGroupList' in value && 'getGroupMemberInfo' in value;
}
async function groups(value) {
    if (!client(value))
        return [];
    const list = await value.getGroupList({ noCache: true });
    if (!Array.isArray(list))
        return [];
    return list.flatMap((g) => {
        if (!g || typeof g !== 'object' || !('group_id' in g))
            return [];
        const id = String(g.group_id);
        return [{ id, name: 'group_name' in g ? String(g.group_name) : id }];
    });
}
async function member(bot, group, self) {
    if (!client(bot))
        return false;
    const row = await bot.getGroupMemberInfo(group, self, { noCache: true });
    if (!row || typeof row !== 'object' || !('user_id' in row))
        return false;
    return String(row.user_id) === self && (!('group_id' in row) || String(row.group_id) === group);
}
function command(message) {
    if (typeof message === 'string')
        return message.includes('[CQ:') ? null : { text: message, replyTo: '' };
    if (!Array.isArray(message))
        return null;
    let text = '', replyTo = '';
    for (const s of message) {
        if (s.type === 'text')
            text += s.data?.text ?? '';
        else if (s.type === 'reply' && !replyTo)
            replyTo = String(s.data?.id ?? '');
        else
            return null;
    }
    return { text, replyTo };
}
function receiptSender(send) {
    return async (key, text, reply, active) => {
        let id = '';
        const segments = [{ type: 'text', data: { text } }];
        const options = { ai: false, segments, forwardMode: 'never', checkCurrentTarget: active,
            ...(reply ? { ownerReplyId: reply } : {}), onSentMessageId: (value) => { id = String(value); } };
        if (!active())
            return '';
        const sent = await send(key, text, options);
        return String(id || sent?.message_id || sent?.data?.message_id || '');
    };
}
function verifiedSource(kind, id, event, self) {
    if (!self || !event.user_id || String(event.self_id) !== self || String(event.user_id) === self)
        return false;
    if ('message_type' in event && event.message_type !== kind)
        return false;
    if ('post_type' in event && event.post_type !== 'message')
        return false;
    if (kind === 'group')
        return 'group_id' in event && String(id) === String(event.group_id);
    return kind === 'private' && String(id) === String(event.user_id);
}
export function bindOwnerControl({ inboundKnowledge, inboundRuntime: system, inboundSocial: social, inboundMessages: guard, inboundRoles: roles, inboundDelivery: delivery, }) {
    const root = system.STATE_DIR;
    if (!root)
        return;
    const issuer = () => String(system.getSelfUserId?.() ?? '');
    const role = (id) => roles.resolveSessionRole('qq:group:' + id) ?? '';
    const enabled = (key) => guard.isSessionAllowedInCurrentMode(key);
    const handle = createOwnerRuntime(root, {
        bot: issuer, owner: () => String(system.getCfg().ownerQQ ?? ''),
        current: () => !!system.getBot?.() && !social.getSocialV2().paused,
        role, groups: () => groups(system.getBot()), member: id => member(system.getBot(), id, issuer()),
        allowed: (id, write) => {
            const key = 'qq:group:' + id;
            if (!enabled(key) || !guard.allowed('group', id, system.getCfg(), 'qq'))
                return false;
            return !write || (!guard.isGroupMutedNow(key) && roles.readRoleState().mode !== 'silent');
        },
        longTerm: q => {
            if (!q.active() || system.getCfg().socialV2?.memoryV2?.enabled === false)
                return [];
            const memory = inboundKnowledge?.sqliteMemory;
            if (!memory)
                return [];
            return readGroupMemory(memory, { ...q, botId: issuer(), role: role(q.groupId) });
        },
        rows: id => {
            const chats = social.getSocialV2().conversations;
            if (!(chats instanceof Map))
                return [];
            const group = chats.get('qq:group:' + id);
            return group && typeof group === 'object' && 'recentMessages' in group && Array.isArray(group.recentMessages) ? group.recentMessages : [];
        },
        deliver: receiptSender(delivery.sendToQQ),
    });
    return async (kind, id, event, ticket) => {
        if (!ticket.liveOneBot || (event._channel && event._channel !== 'qq') || !verifiedSource(kind, id, event, issuer()))
            return false;
        const sessionKey = 'qq:' + kind + ':' + id;
        if (!enabled(sessionKey))
            return false;
        if (kind === 'group')
            ticket.controlRole = role(String(id));
        const body = command(event.message);
        if (!body || ticket.recalled)
            return false;
        return handle({ ...body, sessionKey, kind, botId: issuer(), platform: 'qq',
            senderId: String(event.user_id ?? ''), messageId: String(event.message_id ?? event.msg_id ?? '') });
    };
}
