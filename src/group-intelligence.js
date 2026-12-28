// @ts-check
/**
 * P5-4 群聊智能提升内核 (src/group-intelligence.js)
 *
 * 重点解决群聊三大体验痛点：不该回的时候乱回、该回的时候不回、别人聊天时突然抢话。
 * 1. 多人对话关系与受话目标识别（analyzeAddresseeTarget）：区分 to_bot / peer_to_peer / open_group；
 * 2. 多机器人防无限互聊熔断器（createBotLoopGuard）：识别已知机器人账号或高频乒乓互回自动冷却；
 * 3. 话题结束判定（detectTopicClosure）：识别收尾短句避免散场后强行接茬；
 * 4. 群活跃度与气氛动态调频（computeDynamicGroupCadence）：水群自动克制、冷清提问温和提权。
 */
const TOPIC_CLOSURE_RE = /^(?:(?:好[的哒啦呀]?|行[的吧啦]?|ok|okay|收到|明白|了解|知道了|没问题|搞定了|解决了|散会|先这样|那先这样|拜拜|再见|晚安|溜了|去睡了|去忙了|谢谢|感谢|辛苦了|111|666)[吧啦呀了啊]?[，,。！!～~\s]*){1,5}$/i;
const QUESTION_OR_CONTINUATION_RE = /[?？]|(?:怎么|为啥|为什么|谁知道|求推荐|帮我|请问|吗[？?]?$|呢[？?]?$)/;
const BOT_NAME_HINT_RE = /(?:^|[\s_\-[【(])(?:bot|机器人|助手|小冰|小爱|骰娘|dice|astrbot|maibot|koishi|nonebot)(?:$|[\s_\-\]】)])/i;
/**
 * 识别当前群消息的受话目标：
 * - 'to_bot'：明确 @ 机器人 / 引用机器人 / 喊机器人昵称
 * - 'peer_to_peer'：明确 @ 其他人 / 引用其他人 / 两名群友在 60s 内连续交替互回（未提及机器人）
 * - 'open_group'：面向全群的开放话题
 */
export function analyzeAddresseeTarget({ text = '', senderId = '', mentionedUserIds = [], replyToUserId = '', selfUserId = '', selfNames = [], recentMessages = Array(), nowMs = Date.now(), } = {}) {
    const cleanText = String(text ?? '').trim();
    const selfId = String(selfUserId ?? '').trim();
    const uid = String(senderId ?? '').trim();
    const mentions = (Array.isArray(mentionedUserIds) ? mentionedUserIds : [])
        .map((x) => String(x ?? '').trim())
        .filter(Boolean);
    const replyUid = String(replyToUserId ?? '').trim();
    if (selfId && (mentions.includes(selfId) || (replyUid && replyUid === selfId))) {
        return { target: 'to_bot', reason: 'explicit_at_or_reply_self', peerId: '' };
    }
    const lower = cleanText.toLowerCase();
    for (const name of Array.isArray(selfNames) ? selfNames : []) {
        const n = String(name || '')
            .trim()
            .toLowerCase();
        if (n.length >= 2 && lower.includes(n)) {
            return { target: 'to_bot', reason: 'name_mention', peerId: '' };
        }
    }
    // 明确 @ 其他非机器人成员或引用其他人的消息
    const otherMention = mentions.find((m) => m !== 'all' && (!selfId || m !== selfId) && m !== uid);
    if (otherMention) {
        return { target: 'peer_to_peer', reason: 'at_other_member', peerId: otherMention };
    }
    if (replyUid && (!selfId || replyUid !== selfId) && replyUid !== uid) {
        return { target: 'peer_to_peer', reason: 'reply_other_member', peerId: replyUid };
    }
    // 检查最近 60 秒内是否形成 A <-> B 连续交替对话（至少 3 条历史 + 本条，且全由两个非机器人成员交替）
    const recentWindow = (Array.isArray(recentMessages) ? recentMessages : [])
        .filter((m) => m && !m.isSelf && m.userId && nowMs - (Number(m.time) || nowMs) <= 60_000)
        .slice(-4);
    if (uid && recentWindow.length >= 3) {
        const participants = new Set(recentWindow.map((m) => String(m.userId)));
        participants.add(uid);
        if (participants.size === 2) {
            const seq = [...recentWindow.map((m) => String(m.userId)), uid];
            let alternations = 0;
            for (let i = 1; i < seq.length; i += 1) {
                if (seq[i] !== seq[i - 1])
                    alternations += 1;
            }
            if (alternations >= 2) {
                const otherPeer = [...participants].find((p) => p !== uid) || '';
                return { target: 'peer_to_peer', reason: 'active_two_person_dialogue', peerId: otherPeer };
            }
        }
    }
    return { target: 'open_group', reason: 'broadcast_or_open', peerId: '' };
}
/**
 * 判断当前消息是否属于对话自然收尾（话题已结束）。
 */
export function detectTopicClosure(text = '', recentMessages = Array()) {
    const s = String(text ?? '').trim();
    if (!s || s.length > 28)
        return { closed: false, reason: 'too_long_or_empty' };
    if (QUESTION_OR_CONTINUATION_RE.test(s))
        return { closed: false, reason: 'has_question' };
    if (TOPIC_CLOSURE_RE.test(s)) {
        return { closed: true, reason: 'closure_phrase' };
    }
    // 连续两条以上极短敷衍/收尾应答（如 "嗯" / "好" / "行"）
    const tail = (Array.isArray(recentMessages) ? recentMessages : []).slice(-2);
    if (s.length <= 3 &&
        /^(?:嗯|哦|好|行|对|嗯嗯|好的|行吧|可以)$/.test(s) &&
        tail.some((m) => m && !m.isSelf && String(m.plain || m.text || '').trim().length <= 4)) {
        return { closed: true, reason: 'double_short_ack' };
    }
    return { closed: false, reason: 'open' };
}
/**
 * 多机器人防无限互聊熔断器：
 * - 追踪每群与疑似机器人账号（或已知 bot ID）的交替轮次；
 * - 连续 >= maxAlternatingTurns 轮在短间隔内乒乓互回时进入冷却熔断。
 */
export function createBotLoopGuard({ knownBotIds = Array(), maxAlternatingTurns = 3, pingPongWindowMs = 15_000, cooldownMs = 5 * 60_000, } = {}) {
    const botSet = new Set((Array.isArray(knownBotIds) ? knownBotIds : []).map((x) => String(x || '').trim()).filter(Boolean));
    /** @type {Map<string, { lastBotReplyAt: number, lastPeerId: string, pingPongCount: number, blockedUntil: number }>} */
    const groups = new Map();
    function isSuspectedBot({ userId = '', senderName = '' } = {}) {
        const uid = String(userId || '').trim();
        if (uid && botSet.has(uid))
            return true;
        const name = String(senderName || '').trim();
        return Boolean(name && BOT_NAME_HINT_RE.test(name));
    }
    function noteSelfReply(groupKey, nowMs = Date.now()) {
        const k = String(groupKey || '').trim();
        if (!k)
            return;
        const st = groups.get(k) || { lastBotReplyAt: 0, lastPeerId: '', pingPongCount: 0, blockedUntil: 0 };
        st.lastBotReplyAt = nowMs;
        groups.set(k, st);
    }
    function evaluateIncoming(groupKey, { userId = '', senderName = '', nowMs = Date.now() } = {}) {
        const k = String(groupKey || '').trim();
        if (!k)
            return { blocked: false, suspectedBot: false, pingPongCount: 0 };
        const st = groups.get(k) || { lastBotReplyAt: 0, lastPeerId: '', pingPongCount: 0, blockedUntil: 0 };
        const suspected = isSuspectedBot({ userId, senderName });
        if (st.blockedUntil > nowMs && suspected) {
            return {
                blocked: true,
                suspectedBot: true,
                pingPongCount: st.pingPongCount,
                reason: 'bot_loop_cooldown',
            };
        }
        const uid = String(userId || '').trim();
        const fastPingPong = st.lastBotReplyAt > 0 && nowMs - st.lastBotReplyAt <= pingPongWindowMs;
        if (suspected && fastPingPong) {
            st.pingPongCount = (st.lastPeerId === uid ? st.pingPongCount : 0) + 1;
            st.lastPeerId = uid;
            if (st.pingPongCount >= maxAlternatingTurns) {
                st.blockedUntil = nowMs + cooldownMs;
                groups.set(k, st);
                return {
                    blocked: true,
                    suspectedBot: true,
                    pingPongCount: st.pingPongCount,
                    reason: 'bot_loop_tripped',
                };
            }
        }
        else if (!fastPingPong) {
            st.pingPongCount = 0;
        }
        groups.set(k, st);
        return { blocked: false, suspectedBot: suspected, pingPongCount: st.pingPongCount };
    }
    return { isSuspectedBot, noteSelfReply, evaluateIncoming };
}
/**
 * 根据近 5 分钟群活跃度动态调节发言频率与冷却倍率。
 */
export function computeDynamicGroupCadence(recentMessages = Array(), nowMs = Date.now()) {
    const windowMs = 5 * 60_000;
    const recent = (Array.isArray(recentMessages) ? recentMessages : []).filter((m) => m && !m.isSelf && nowMs - (Number(m.time) || 0) <= windowMs);
    const msgsPerMin = recent.length / 5;
    const distinctUsers = new Set(recent.map((m) => String(m.userId || m.sender || '')).filter(Boolean))
        .size;
    if (msgsPerMin >= 12) {
        return { level: 'flood', msgsPerMin, distinctUsers, probabilityScale: 0.45, cooldownScale: 1.8 };
    }
    if (msgsPerMin >= 5) {
        return { level: 'busy', msgsPerMin, distinctUsers, probabilityScale: 0.75, cooldownScale: 1.25 };
    }
    if (msgsPerMin <= 1) {
        return { level: 'quiet', msgsPerMin, distinctUsers, probabilityScale: 1.25, cooldownScale: 0.85 };
    }
    return { level: 'normal', msgsPerMin, distinctUsers, probabilityScale: 1.0, cooldownScale: 1.0 };
}
