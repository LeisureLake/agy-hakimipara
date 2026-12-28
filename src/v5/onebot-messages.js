import { fallbackChannel } from '../runtime-error-telemetry.js';
const isMap = (val) => val !== null && typeof val === 'object';
// ── 消息段构造辅助函数（兼容 OneBot v11 数组段格式） ────────────────────────
export function text(content) {
    return [{ type: 'text', data: { text: String(content ?? '') } }];
}
export function image(file, extra = {}) {
    return [{ type: 'image', data: { file: String(file ?? ''), ...extra } }];
}
export function sticker(file, extra = {}) {
    return [
        {
            type: 'image',
            data: {
                file: String(file ?? ''),
                sub_type: 1,
                subType: 1,
                summary: '[动画表情]',
                ...extra,
            },
        },
    ];
}
export function record(file, extra = {}) {
    return [{ type: 'record', data: { file: String(file ?? ''), ...extra } }];
}
export function reply(id) {
    return [{ type: 'reply', data: { id: String(id ?? '') } }];
}
export function at(qq) {
    return [{ type: 'at', data: { qq: String(qq ?? '') } }];
}
export function face(id) {
    return [{ type: 'face', data: { id: String(id ?? '0') } }];
}
/**
 * 兼容各主流 OneBot v11 协议端的统一「拍一拍」发送器：
 * - 群聊依次尝试：group_poke（NapCat/go-cqhttp）→ send_poke({ group_id, user_id })（Lagrange/统一 OB11）→ CQ poke 消息段兜底；
 * - 私聊依次尝试：send_poke({ user_id })（NapCat/Lagrange）→ friend_poke({ user_id })（LLOneBot/Shamrock）→ CQ poke 消息段兜底。
 */
export async function executeOneBotPoke(targetBot, { kind = 'group', groupId = '', userId = '' } = {}) {
    if (!targetBot || typeof targetBot.raw !== 'function') {
        throw new Error('OneBot 客户端未就绪，无法发送拍一拍');
    }
    const uidStr = String(userId ?? '').trim();
    const uid = Number(uidStr);
    if (!/^[1-9]\d*$/.test(uidStr) || !Number.isSafeInteger(uid) || uid <= 0) {
        const err = new Error('targetUserId 必须是正整数 QQ 号');
        err.statusCode = 400;
        throw err;
    }
    if (kind === 'group') {
        const gidStr = String(groupId ?? '').trim();
        const gid = Number(gidStr);
        if (!/^[1-9]\d*$/.test(gidStr) || !Number.isSafeInteger(gid) || gid <= 0) {
            const err = new Error('groupId 必须是正整数群号');
            err.statusCode = 400;
            throw err;
        }
        let primaryErr = null;
        try {
            await targetBot.raw('group_poke', { group_id: gid, user_id: uid });
            return { actionUsed: 'group_poke' };
        }
        catch (err1) {
            primaryErr = err1;
        }
        try {
            await targetBot.raw('send_poke', { group_id: gid, user_id: uid });
            return { actionUsed: 'send_poke' };
        }
        catch (cause) {
            fallbackChannel.publish('v5.onebot-messages:fallback:executeOneBotPoke.raw', cause);
        }
        try {
            await targetBot.raw('send_group_msg', {
                group_id: gid,
                message: [{ type: 'poke', data: { qq: String(uid) } }],
            });
            return { actionUsed: 'cq_poke_segment' };
        }
        catch (cause) {
            fallbackChannel.publish('v5.onebot-messages:fallback:executeOneBotPoke.raw', cause);
        }
        throw primaryErr;
    }
    let primaryErr = null;
    try {
        await targetBot.raw('send_poke', { user_id: uid });
        return { actionUsed: 'send_poke' };
    }
    catch (err1) {
        primaryErr = err1;
    }
    try {
        await targetBot.raw('friend_poke', { user_id: uid });
        return { actionUsed: 'friend_poke' };
    }
    catch (cause) {
        fallbackChannel.publish('v5.onebot-messages:fallback:executeOneBotPoke.raw', cause);
    }
    try {
        await targetBot.raw('send_private_msg', {
            user_id: uid,
            message: [{ type: 'poke', data: { qq: String(uid) } }],
        });
        return { actionUsed: 'cq_poke_segment' };
    }
    catch (cause) {
        fallbackChannel.publish('v5.onebot-messages:fallback:executeOneBotPoke.raw', cause);
    }
    throw primaryErr;
}
/**
 * 解析群聊拍一拍目标 QQ 号：
 * 支持正整数 QQ 号、`@昵称` / 群名片、管理员尊称、以及刚被群友拍一拍时省略或传 auto 自动回拍。
 */
export async function resolveGroupPokeTargetUid(st, rawTarget, { ownerQq = '', targetBot = null, groupId = '', } = {}) {
    const clean = String(rawTarget ?? '')
        .trim()
        .replace(/^@+/, '')
        .trim();
    if (/^[1-9]\d*$/.test(clean)) {
        return { userId: clean, displayName: '' };
    }
    const pool = [
        ...(Array.isArray(st?.unread) ? st.unread : []),
        ...(Array.isArray(st?.recentMessages) ? st.recentMessages : []),
    ].filter((m) => m && !m.isSelf);
    const isAutoBack = /^(?:auto|back|回拍|拍回去)$/i.test(clean);
    if (!clean || isAutoBack) {
        const lastPoker = [...pool]
            .reverse()
            .find((m) => m.kind === 'poke' && m.poke?.targetIsSelf && /^[1-9]\d*$/.test(String(m.userId || '')));
        if (lastPoker) {
            return { userId: String(lastPoker.userId), displayName: String(lastPoker.sender || '') };
        }
        if (isAutoBack) {
            const lastSpeaker = [...pool].reverse().find((m) => /^[1-9]\d*$/.test(String(m.userId || '')));
            if (lastSpeaker) {
                return { userId: String(lastSpeaker.userId), displayName: String(lastSpeaker.sender || '') };
            }
        }
        return {
            userId: '',
            error: '群聊拍一拍必须指定 targetUserId（要拍的群友 QQ 号或群昵称）',
        };
    }
    const cleanOwner = String(ownerQq ?? '').trim();
    if (/^(?:主人|老大|管理员)$/.test(clean) && /^[1-9]\d*$/.test(cleanOwner)) {
        const literalOther = pool.some((m) => String(m.sender || '').trim() === clean && String(m.userId || '').trim() !== cleanOwner);
        if (!literalOther) {
            return { userId: cleanOwner, displayName: clean };
        }
    }
    const lowClean = clean.toLowerCase();
    for (let i = pool.length - 1; i >= 0; i -= 1) {
        const m = pool[i];
        const uid = String(m.userId ?? '').trim();
        const nick = String(m.sender ?? '').trim();
        if (/^[1-9]\d*$/.test(uid) && nick && nick === clean) {
            return { userId: uid, displayName: nick };
        }
    }
    for (let i = pool.length - 1; i >= 0; i -= 1) {
        const m = pool[i];
        const uid = String(m.userId ?? '').trim();
        const nick = String(m.sender ?? '').trim();
        if (/^[1-9]\d*$/.test(uid) && nick && nick.toLowerCase() === lowClean) {
            return { userId: uid, displayName: nick };
        }
    }
    if (clean.length >= 2) {
        const uniqByUid = new Map();
        for (let i = pool.length - 1; i >= 0; i -= 1) {
            const m = pool[i];
            const uid = String(m.userId ?? '').trim();
            const nick = String(m.sender ?? '').trim();
            if (/^[1-9]\d*$/.test(uid) && nick && !uniqByUid.has(uid)) {
                uniqByUid.set(uid, nick);
            }
        }
        const subHits = [...uniqByUid.entries()].filter(([, nick]) => {
            const lowNick = nick.toLowerCase();
            return lowNick.includes(lowClean) || (lowNick.length >= 2 && lowClean.includes(lowNick));
        });
        if (subHits.length === 1) {
            return { userId: subHits[0][0], displayName: subHits[0][1] };
        }
    }
    if (targetBot && groupId && /^[1-9]\d*$/.test(String(groupId))) {
        try {
            let rawList = null;
            if (typeof targetBot.getGroupMemberList === 'function') {
                rawList = await targetBot.getGroupMemberList(Number(groupId));
            }
            else if (typeof targetBot.request === 'function') {
                const resp = await targetBot.request('get_group_member_list', { group_id: Number(groupId) });
                rawList = resp?.data ?? resp;
            }
            const members = Array.isArray(rawList)
                ? rawList
                : isMap(rawList) && Array.isArray(rawList.data)
                    ? rawList.data
                    : [];
            const match = matchGroupMember(members, clean, lowClean);
            if (match)
                return match;
        }
        catch (cause) {
            fallbackChannel.publish('v5.onebot-messages:fallback:resolveGroupPokeTargetUid.getGroupMemberList', cause);
        }
    }
    return {
        userId: '',
        error: `未能解析群友「${clean}」的 QQ 号，请传正整数 QQ 号（或先调 qq_get_group_members 查询）`,
    };
}
function unescapeCqValue(str, isText = false) {
    const s = String(str ?? '');
    if (isText) {
        return s.replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&');
    }
    return s
        .replaceAll('&#91;', '[')
        .replaceAll('&#93;', ']')
        .replaceAll('&#44;', ',')
        .replaceAll('&amp;', '&');
}
/**
 * 将 OneBot v11 CQ 码字符串（当机器人配置了 messagePostFormat: "string" 时上报）无损解析为标准消息段数组。
 */
export function parseCqCodeToSegments(raw) {
    if (Array.isArray(raw))
        return raw;
    const str = String(raw ?? '');
    if (!str)
        return [];
    if (!str.includes('[CQ:')) {
        return [{ type: 'text', data: { text: unescapeCqValue(str, true) } }];
    }
    const segments = [];
    const cqRe = /\[CQ:([a-zA-Z0-9_.-]+)((?:,[^,\]]+=[^\]]*)*)\]/g;
    let lastIndex = 0;
    let match;
    while ((match = cqRe.exec(str)) !== null) {
        if (match.index > lastIndex) {
            const plain = unescapeCqValue(str.slice(lastIndex, match.index), true);
            if (plain)
                segments.push({ type: 'text', data: { text: plain } });
        }
        const type = match[1];
        const paramsRaw = match[2] || '';
        const data = {};
        if (paramsRaw.startsWith(',')) {
            for (const part of paramsRaw.slice(1).split(',')) {
                const eqIdx = part.indexOf('=');
                if (eqIdx > 0) {
                    const k = part.slice(0, eqIdx).trim();
                    const v = unescapeCqValue(part.slice(eqIdx + 1), false);
                    data[k] = v;
                }
            }
        }
        segments.push({ type, data });
        lastIndex = cqRe.lastIndex;
    }
    if (lastIndex < str.length) {
        const tail = unescapeCqValue(str.slice(lastIndex), true);
        if (tail)
            segments.push({ type: 'text', data: { text: tail } });
    }
    return segments;
}
export function normalizeIncomingOneBotPayload(val, depth = 0) {
    if (depth > 6 || !isMap(val))
        return val;
    if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) {
            normalizeIncomingOneBotPayload(val[i], depth + 1);
        }
        return val;
    }
    if (typeof val.message === 'string') {
        if (val.raw_message === undefined)
            val.raw_message = val.message;
        val.message = parseCqCodeToSegments(val.message);
    }
    if (typeof val.content === 'string' &&
        (val.type === 'node' || val.sender || val.message_id !== undefined)) {
        val.content = parseCqCodeToSegments(val.content);
    }
    if (Array.isArray(val.messages)) {
        normalizeIncomingOneBotPayload(val.messages, depth + 1);
    }
    if (isMap(val.data) && (val.type === 'node' || Array.isArray(val.data.messages))) {
        normalizeIncomingOneBotPayload(val.data, depth + 1);
    }
    return val;
}
export function normalizeMessage(msg) {
    if (msg === null || msg === undefined)
        return [];
    if (typeof msg === 'string')
        return msg;
    if (Array.isArray(msg)) {
        const out = [];
        for (const item of msg) {
            if (!item)
                continue;
            if (typeof item === 'string') {
                out.push({ type: 'text', data: { text: item } });
            }
            else if (Array.isArray(item)) {
                out.push(...normalizeMessage(item));
            }
            else if (typeof item === 'object' && typeof item.type === 'string') {
                out.push({ type: item.type, data: item.data ?? {} });
            }
        }
        return out;
    }
    if (isMap(msg) && typeof msg.type === 'string') {
        return [{ type: msg.type, data: msg.data ?? {} }];
    }
    return String(msg);
}
function matchGroupMember(members, clean, lowClean) {
    if (members.length > 0) {
        const exactHit = members.find((m) => {
            const uid = String(m?.user_id ?? '').trim();
            if (!/^[1-9]\d*$/.test(uid))
                return false;
            return String(m?.card ?? '').trim() === clean || String(m?.nickname ?? '').trim() === clean;
        });
        if (exactHit) {
            return {
                userId: String(exactHit.user_id).trim(),
                displayName: String(exactHit.card || exactHit.nickname || '').trim(),
            };
        }
        const ciHit = members.find((m) => {
            const uid = String(m?.user_id ?? '').trim();
            if (!/^[1-9]\d*$/.test(uid))
                return false;
            return (String(m?.card ?? '')
                .trim()
                .toLowerCase() === lowClean ||
                String(m?.nickname ?? '')
                    .trim()
                    .toLowerCase() === lowClean);
        });
        if (ciHit) {
            return {
                userId: String(ciHit.user_id).trim(),
                displayName: String(ciHit.card || ciHit.nickname || '').trim(),
            };
        }
        if (clean.length >= 2) {
            const subMembers = members.filter((m) => {
                const uid = String(m?.user_id ?? '').trim();
                if (!/^[1-9]\d*$/.test(uid))
                    return false;
                const c = String(m?.card ?? '')
                    .trim()
                    .toLowerCase();
                const n = String(m?.nickname ?? '')
                    .trim()
                    .toLowerCase();
                return (c && c.includes(lowClean)) || (n && n.includes(lowClean));
            });
            if (subMembers.length === 1) {
                return {
                    userId: String(subMembers[0].user_id).trim(),
                    displayName: String(subMembers[0].card || subMembers[0].nickname || '').trim(),
                };
            }
        }
    }
}
