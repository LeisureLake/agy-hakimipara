import { fallbackChannel } from '../runtime-error-telemetry.js';
import { parsePlatformKey } from '../platform-key.js';
const speakerKeyOf = (m) => {
    const uid = m?.userId != null ? String(m.userId).trim() : '';
    const nick = String(m?.sender || '').trim();
    return uid ? `uid:${uid}` : nick ? `nick:${nick}` : '';
};
function createSpeakerCollector(ctx, ownerUidStr, curPlat) {
    const collectUniqueSpeakers = (msgs) => {
        const map = new Map();
        for (let i = msgs.length - 1; i >= 0; i -= 1) {
            const m = msgs[i];
            if (!m || m.isSelf)
                continue;
            const sk = speakerKeyOf(m);
            if (!sk)
                continue;
            const uid = m.userId != null ? String(m.userId).trim() : '';
            const nick = String(m.sender || '').trim();
            const isOwner = Boolean(m.isOwner ||
                (ownerUidStr && uid === ownerUidStr) ||
                (typeof ctx.isOwnerUser === 'function' && ctx.isOwnerUser(uid, curPlat)));
            if (!map.has(sk)) {
                map.set(sk, { key: sk, userId: uid, nickname: nick, isOwner });
            }
            else {
                const cur = map.get(sk);
                if (!cur.nickname && nick)
                    cur.nickname = nick;
                if (isOwner)
                    cur.isOwner = true;
            }
        }
        return [...map.values()];
    };
    return collectUniqueSpeakers;
}
function findExplicitTarget({ gid, ownerUidStr, visibleIncoming, allIncoming, collectUniqueSpeakers }, rawTarget, atUserId, replyToMessageId, quotedInfo) {
    // 1. 显式传入 target / affectionTarget（支持 QQ 号、管理员尊称、精确/忽略大小写/唯一子串昵称匹配）
    if (rawTarget) {
        const cleanTarget = rawTarget.replace(/^@+/, '').trim();
        if (/^\d{5,20}$/.test(cleanTarget)) {
            const hit = [...allIncoming].reverse().find((m) => String(m.userId || '').trim() === cleanTarget);
            return {
                groupId: gid,
                userId: cleanTarget,
                nickname: hit ? String(hit.sender || '').trim() : '',
            };
        }
        if (/^(?:主人|老大|管理员)$/.test(cleanTarget) && ownerUidStr) {
            const literalOther = visibleIncoming.some((m) => String(m.sender || '').trim() === cleanTarget && String(m.userId || '').trim() !== ownerUidStr);
            if (!literalOther) {
                const ownerHit = [...allIncoming]
                    .reverse()
                    .find((m) => m.isOwner || String(m.userId || '').trim() === ownerUidStr);
                return {
                    groupId: gid,
                    userId: ownerUidStr,
                    nickname: ownerHit ? String(ownerHit.sender || '').trim() : '',
                };
            }
        }
        for (const pool of [visibleIncoming, allIncoming]) {
            for (let i = pool.length - 1; i >= 0; i -= 1) {
                const m = pool[i];
                const nick = String(m.sender || '').trim();
                if (nick && nick === cleanTarget) {
                    return { groupId: gid, userId: m.userId != null ? String(m.userId) : '', nickname: nick };
                }
            }
            const lowTarget = cleanTarget.toLowerCase();
            for (let i = pool.length - 1; i >= 0; i -= 1) {
                const m = pool[i];
                const nick = String(m.sender || '').trim();
                if (nick && nick.toLowerCase() === lowTarget) {
                    return { groupId: gid, userId: m.userId != null ? String(m.userId) : '', nickname: nick };
                }
            }
        }
        if (cleanTarget.length >= 2) {
            const lowTarget = cleanTarget.toLowerCase();
            const subMatches = collectUniqueSpeakers(visibleIncoming).filter((sp) => {
                const lowNick = sp.nickname.toLowerCase();
                return (lowNick && (lowNick.includes(lowTarget) || (lowNick.length >= 2 && lowTarget.includes(lowNick))));
            });
            if (subMatches.length === 1) {
                return { groupId: gid, userId: subMatches[0].userId, nickname: subMatches[0].nickname };
            }
        }
        return { groupId: gid, userId: '', nickname: cleanTarget };
    }
    // 2. 显式传入 atUserId 或 replyToMessageId 引用
    if (atUserId != null && /^\d{5,20}$/.test(String(atUserId).trim())) {
        const cleanAt = String(atUserId).trim();
        const hit = [...allIncoming].reverse().find((m) => String(m.userId || '').trim() === cleanAt);
        return { groupId: gid, userId: cleanAt, nickname: hit ? String(hit.sender || '').trim() : '' };
    }
    if (replyToMessageId != null && String(replyToMessageId).trim() !== '') {
        const repStr = String(replyToMessageId).trim();
        const hit = [...allIncoming]
            .reverse()
            .find((m) => String(m.messageId) === repStr || String(m.seq) === repStr);
        if (hit) {
            return {
                groupId: gid,
                userId: hit.userId != null ? String(hit.userId) : '',
                nickname: String(hit.sender || ''),
            };
        }
        const qUid = quotedInfo?.userId ?? quotedInfo?.senderId;
        if ((qUid != null && String(qUid).trim() !== '') || quotedInfo?.sender) {
            return {
                groupId: gid,
                userId: qUid != null ? String(qUid).trim() : '',
                nickname: String(quotedInfo?.sender || '').trim(),
            };
        }
    }
    return null;
}
function inferTargetFromText(ctx, { gid, ownerUidStr }, visibleSpeakers, outgoingText, reasonText) {
    // 3. 从发送正文的 @昵称 或好感原因（如“老大护短”“清风帮忙”）反推唯一目标对象
    const cleanOut = String(outgoingText || '').trim();
    if (cleanOut.includes('@')) {
        const byNickLen = [...visibleSpeakers]
            .filter((s) => s.nickname)
            .sort((a, b) => b.nickname.length - a.nickname.length);
        const mentioned = byNickLen.filter((s) => cleanOut.includes(`@${s.nickname}`));
        if (mentioned.length === 1) {
            return { groupId: gid, userId: mentioned[0].userId, nickname: mentioned[0].nickname };
        }
    }
    const cleanReason = String(reasonText || '').trim();
    if (cleanReason) {
        if (/(?:主人|老大|管理员)/.test(cleanReason)) {
            const ownerSpeakers = visibleSpeakers.filter((s) => s.isOwner);
            const literalNonOwner = visibleSpeakers.some((s) => !s.isOwner && /^(?:主人|老大|管理员)$/.test(s.nickname));
            if (ownerSpeakers.length === 1 && !literalNonOwner) {
                return {
                    groupId: gid,
                    userId: ownerSpeakers[0].userId || ownerUidStr,
                    nickname: ownerSpeakers[0].nickname,
                };
            }
        }
        const aliasByUid = new Map();
        if (gid && typeof ctx.sqliteMemory?.listProfiles === 'function') {
            try {
                for (const p of ctx.sqliteMemory.listProfiles({ groupId: gid, limit: 60 })) {
                    if (p?.userId && Array.isArray(p.aliases) && p.aliases.length) {
                        aliasByUid.set(String(p.userId), p.aliases.filter((a) => String(a || '').trim().length >= 2));
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-route-helpers:fallback:resolveAffectionTargetFromSession.listProfiles', cause);
            }
        }
        const lowReason = cleanReason.toLowerCase();
        const reasonMatched = visibleSpeakers.filter((sp) => {
            if (sp.nickname && sp.nickname.length >= 2 && lowReason.includes(sp.nickname.toLowerCase()))
                return true;
            const aliases = sp.userId ? aliasByUid.get(sp.userId) || [] : [];
            return aliases.some((al) => lowReason.includes(String(al).toLowerCase()));
        });
        if (reasonMatched.length === 1) {
            return { groupId: gid, userId: reasonMatched[0].userId, nickname: reasonMatched[0].nickname };
        }
    }
    return null;
}
function resolveTurnTarget(ctx, { gid, collectUniqueSpeakers, visibleIncoming }, visibleSpeakers, prevReadThroughSeq, maxVisibleSeq, st, key) {
    // 4. 锁定本轮活跃对话窗口：单人发言直接命中；多人混聊优先唯一直呼猫猫者，仍无法唯一区分时宁可跳过绝不乱加给旁人
    let turnIncoming = [];
    if (prevReadThroughSeq !== null &&
        Number.isSafeInteger(prevReadThroughSeq) &&
        prevReadThroughSeq >= 0 &&
        maxVisibleSeq > prevReadThroughSeq) {
        turnIncoming = visibleIncoming.filter((m) => Number.isSafeInteger(m.seq) && Number(m.seq) > prevReadThroughSeq);
    }
    if (!turnIncoming.length) {
        const lastReplyAt = Number(st?.lastAiReplyAt) || 0;
        const latestTs = Number(visibleIncoming[visibleIncoming.length - 1]?.time) || 0;
        turnIncoming = visibleIncoming.filter((m) => {
            const t = Number(m?.time) || 0;
            if (lastReplyAt > 0 && t > lastReplyAt)
                return true;
            if (latestTs > 0 && t > 0 && latestTs - t <= 90_000)
                return true;
            return false;
        });
        if (!turnIncoming.length)
            turnIncoming = visibleIncoming.slice(-5);
    }
    const turnSpeakers = collectUniqueSpeakers(turnIncoming);
    if (turnSpeakers.length === 1) {
        return { groupId: gid, userId: turnSpeakers[0].userId, nickname: turnSpeakers[0].nickname };
    }
    if (turnSpeakers.length > 1) {
        const botTokens = new Set([
            ctx.selfDisplayName,
            typeof ctx.resolveSessionRole === 'function' ? ctx.resolveSessionRole(key) : '',
            ...(Array.isArray(st?.wakeConfig?.triggers?.keywords) ? st.wakeConfig.triggers.keywords : []),
            ...(Array.isArray(ctx.cfg?.socialV2?.wake?.recommendedKeywords)
                ? ctx.cfg.socialV2.wake.recommendedKeywords
                : []),
        ]
            .map((x) => String(x || '')
            .trim()
            .toLowerCase())
            .filter((x) => x.length >= 2));
        const isDirectToBotMsg = (m) => {
            if (m?.quoteTargetIsSelf)
                return true;
            const txt = String(m?.plain || m?.text || '').toLowerCase();
            if (!txt)
                return false;
            if (ctx.selfUserId && txt.includes(`@${String(ctx.selfUserId)}`))
                return true;
            for (const tk of botTokens) {
                if (txt.includes(tk))
                    return true;
            }
            return false;
        };
        const directSpeakers = collectUniqueSpeakers(turnIncoming.filter(isDirectToBotMsg));
        if (directSpeakers.length === 1) {
            return { groupId: gid, userId: directSpeakers[0].userId, nickname: directSpeakers[0].nickname };
        }
        return {
            groupId: gid,
            userId: '',
            nickname: '',
            ambiguous: true,
            candidateNames: turnSpeakers
                .map((s) => s.nickname || s.userId)
                .filter(Boolean)
                .slice(0, 5),
        };
    }
    return { groupId: gid, userId: visibleSpeakers[0].userId, nickname: visibleSpeakers[0].nickname };
}
export function createAffectionResolver(ctx) {
    function resolveAffectionTargetFromSession(st, key, { target = '', replyToMessageId = null, quotedInfo = null, atUserId = null, visibleThroughSeq = null, prevReadThroughSeq = null, reasonText = '', outgoingText = '', } = {}) {
        const parsedKey = parsePlatformKey(key);
        if (parsedKey?.kind === 'private') {
            return { groupId: 'private', userId: parsedKey.id, nickname: '' };
        }
        const gid = parsedKey?.kind === 'group' ? parsedKey.id : '';
        const rawTarget = String(target || '').trim();
        const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
        const allIncoming = recent.filter((m) => m && !m.isSelf);
        let maxVisibleSeq = visibleThroughSeq !== null && Number.isSafeInteger(visibleThroughSeq) && visibleThroughSeq > 0
            ? visibleThroughSeq
            : 0;
        if (!maxVisibleSeq && typeof ctx.readThroughSeqV2 === 'function') {
            const rts = ctx.readThroughSeqV2(st);
            if (Number.isSafeInteger(rts) && rts > 0)
                maxVisibleSeq = rts;
        }
        // 严格排除模型在读取快照后、思考回复期间才新插进来的未见消息（seq > maxVisibleSeq），防止快嘴群友或群内其他 Bot 截胡好感。
        const visibleIncoming = maxVisibleSeq > 0
            ? allIncoming.filter((m) => !(Number.isSafeInteger(m.seq) && Number(m.seq) > maxVisibleSeq))
            : allIncoming;
        const curPlat = parsedKey?.platform || 'qq';
        const ownerUidStr = curPlat === 'wechat'
            ? typeof ctx.resolveOwnerWechatUid === 'function'
                ? String(ctx.resolveOwnerWechatUid() || '').trim()
                : ''
            : ctx.cfg?.ownerQQ != null && String(ctx.cfg.ownerQQ).trim() !== ''
                ? String(ctx.cfg.ownerQQ).trim()
                : '';
        const collectUniqueSpeakers = createSpeakerCollector(ctx, ownerUidStr, curPlat);
        const evidence = { gid, ownerUidStr, visibleIncoming, allIncoming, collectUniqueSpeakers };
        const explicit = findExplicitTarget(evidence, rawTarget, atUserId, replyToMessageId, quotedInfo);
        if (explicit)
            return explicit;
        const visibleSpeakers = collectUniqueSpeakers(visibleIncoming);
        if (!visibleSpeakers.length) {
            return { groupId: gid, userId: '', nickname: '' };
        }
        return (inferTargetFromText(ctx, evidence, visibleSpeakers, outgoingText, reasonText) ??
            resolveTurnTarget(ctx, evidence, visibleSpeakers, prevReadThroughSeq, maxVisibleSeq, st, key));
    }
    return resolveAffectionTargetFromSession;
}
