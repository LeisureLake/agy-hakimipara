import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { executeOneBotPoke, resolveGroupPokeTargetUid } from '../onebot-client.js';
function pokeTargetInput(body) {
    return String(body.targetUserId ?? body.userId ?? body.qq ?? body.uid ?? body.to ?? '').trim();
}
export async function postSocialV2SendPoke({ readBody, sendJson, ctx, req, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const rawTargetInput = pokeTargetInput(body);
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送拍一拍必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('sendPoke')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_poke' }, 403);
        return true;
    }
    if (ctx.socialV2.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能发送拍一拍' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const targetBot = ctx.getBotForKey ? ctx.getBotForKey(key) : ctx.bot;
    const isWhaleWechat4x = platform === 'wechat' &&
        Boolean(targetBot?.peerId === 'whale-wechat-4x' || ctx.whaleWechatAdapter?.isTransportReady?.());
    if (platform === 'wechat' && !isWhaleWechat4x) {
        sendJson({
            ok: false,
            error: '当前 PC 微信 3.9 通道暂不支持发送拍一拍；若使用微信 4.x 外部桥请先确保桥接在线',
        }, 400);
        return true;
    }
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许拍一拍' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    let resolvedTargetUid = '';
    let resolvedDisplayName = '';
    if (kind === 'group') {
        const resolved = await resolveGroupPokeTargetUid(st, rawTargetInput, {
            ownerQq: ctx.cfg?.ownerQQ,
            targetBot,
            groupId: id,
        });
        if (!resolved.userId && isWhaleWechat4x) {
            const cleanWxTarget = rawTargetInput.replace(/^@+/, '').trim();
            const isPeer = (m) => m && !m.isSelf;
            const lastPeer = st.recentMessages?.findLast(isPeer) || st.unread?.findLast(isPeer);
            resolvedTargetUid = String(lastPeer?.userId || id);
            resolvedDisplayName =
                (!/^(?:auto|back|回拍|拍回去)$/i.test(cleanWxTarget) && cleanWxTarget) ||
                    String(lastPeer?.sender || '').trim();
        }
        else if (!resolved.userId) {
            sendJson({ ok: false, error: resolved.error || 'targetUserId 必须是正整数 QQ 号或群内成员昵称' }, 400);
            return true;
        }
        else {
            resolvedTargetUid = resolved.userId;
            resolvedDisplayName = resolved.displayName || '';
        }
    }
    else {
        const cleanPrivTarget = rawTargetInput.replace(/^@+/, '').trim();
        if (cleanPrivTarget && !/^[1-9]\d*$/.test(cleanPrivTarget) && !isWhaleWechat4x) {
            const peerMatched = /^(?:你|对方|auto|back|回拍|拍回去|主人|老大|管理员)$/i.test(cleanPrivTarget) ||
                (st.recentMessages || []).some((m) => m && !m.isSelf && String(m.sender || '').trim() === cleanPrivTarget);
            if (!peerMatched) {
                sendJson({ ok: false, error: 'targetUserId 必须是正整数 QQ 号' }, 400);
                return true;
            }
        }
        resolvedTargetUid = String(id);
        if (isWhaleWechat4x && cleanPrivTarget && !/^(?:你|对方|auto|back|回拍|拍回去)$/i.test(cleanPrivTarget)) {
            resolvedDisplayName = cleanPrivTarget;
        }
    }
    const sendGuard = ctx.captureSendGuard(key, { ai: true });
    // 群聊必须确认目标确实是本群成员（私聊与微信 4.x UIA 桥接无 QQ 群成员号表时豁免）。
    if (kind === 'group' && !isWhaleWechat4x) {
        const memberError = await ctx.assertGroupMember(id, resolvedTargetUid, platform);
        if (memberError) {
            sendJson({ ok: false, error: memberError }, 403);
            return true;
        }
    }
    if (kind === 'group') {
        const pPoke = ctx.botPermissions.evaluate({
            action: 'sendPoke',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
        });
        if (!pPoke.allowed) {
            sendJson({ ok: false, error: pPoke.reason }, 403);
            return true;
        }
    }
    return dispatchPoke({ ctx, sendJson, req }, body, {
        key,
        target,
        st,
        targetBot,
        isWhaleWechat4x,
        resolvedTargetUid,
        resolvedDisplayName,
        sendGuard,
    });
}
async function dispatchPoke({ ctx, sendJson, req }, body, delivery) {
    const { key, target, st, targetBot, isWhaleWechat4x, resolvedTargetUid, resolvedDisplayName, sendGuard } = delivery;
    const { kind, id } = target;
    const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    const now = Date.now();
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) ||
        (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
        sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
        return true;
    }
    st.sendTimes.push(now);
    if (st.sendTimes.length > 500)
        st.sendTimes = st.sendTimes.slice(-500);
    try {
        sendGuard();
        if (ctx.shouldBlockSilentReply(key)) {
            const blocked = new Error('静默模式已开启，当前不允许拍一拍');
            blocked.statusCode = 403;
            throw blocked;
        }
        const pokeRes = isWhaleWechat4x && typeof ctx.whaleWechatAdapter?.enqueuePatAction === 'function'
            ? {
                actionUsed: 'whale_wechat_pat',
                ...ctx.whaleWechatAdapter.enqueuePatAction(target.key || key, {
                    targetUid: resolvedTargetUid,
                    targetName: resolvedDisplayName,
                }),
            }
            : await executeOneBotPoke(targetBot, {
                kind,
                groupId: String(id),
                userId: resolvedTargetUid,
            });
        recordReplySuccess(st, now);
        const canonKey = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(key) || key : key;
        const sid = ctx.state?.sessions?.[canonKey] || ctx.state?.sessions?.[key];
        if (sid)
            ctx.sendToolSucceededSessions?.add(sid);
        const targetLabel = resolvedDisplayName
            ? `${resolvedDisplayName}(${resolvedTargetUid})`
            : resolvedTargetUid;
        const pokeText = kind === 'group' ? `[拍一拍] 我拍了拍 ${targetLabel}` : '[拍一拍] 我拍了拍你';
        st.recentMessages.push({
            messageId: null,
            sender: '我',
            text: pokeText,
            plain: pokeText,
            tail: pokeText,
            kind: 'poke',
            quoteTargetIsSelf: false,
            isOwner: false,
            ownerLabel: '',
            isSelf: true,
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            poke: {
                targetId: resolvedTargetUid,
                targetIsSelf: false,
                groupId: kind === 'group' ? String(id) : null,
            },
            time: Date.now(),
        });
        const recentLimit = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > recentLimit)
            st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
        const { autoMarkedRead, markedCount, markReadNote } = advancePokeReadState(ctx, st, body, req, key);
        ctx.saveSocialV2State();
        ctx.log(`[reserved2] 工具拍一拍 ${key}${kind === 'group' ? ' -> ' + targetLabel : ''} (${pokeRes.actionUsed})${autoMarkedRead ? ` (一步标已读 ${markedCount} 条)` : ''}`);
        ctx.appendActivity(`${key} [reserved2] 工具拍一拍${kind === 'group' ? ' -> ' + targetLabel : ''}`);
        sendJson({
            ok: true,
            key,
            kind,
            targetUserId: resolvedTargetUid,
            actionUsed: pokeRes.actionUsed,
            ...(autoMarkedRead
                ? {
                    markedRead: true,
                    markedCount,
                    unreadCount: st.unread.length,
                    turnCompleted: true,
                    nextAction: '拍一拍已发出且本轮已读收尾已一步完成，无需再调用 qq_mark_read，请仅输出单个句号「。」结束本轮。',
                }
                : markedCount > 0
                    ? {
                        waterMarkAdvanced: true,
                        markedCount,
                        unreadCount: st.unread.length,
                    }
                    : {}),
            ...(markReadNote ? { markReadSkipped: markReadNote } : {}),
        });
    }
    catch (errorValue) {
        const error = errorValue;
        const idx = st.sendTimes.indexOf(now);
        if (idx >= 0)
            st.sendTimes.splice(idx, 1);
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        ctx.log(`[reserved2] 工具拍一拍失败 ${key}:`, error?.message ?? error);
        sendJson({ ok: false, error: `拍一拍失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
    }
    return true;
}
function advancePokeReadState(ctx, st, body, req, key) {
    let autoMarkedRead = false;
    let markedCount = 0;
    let markReadNote = '';
    if (body.throughSeq !== undefined && body.throughSeq !== null && String(body.throughSeq).trim() !== '') {
        try {
            const reqSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
            markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
            const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
            if (canAutoFinish) {
                if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                    st.wakeConfig.infinite = true;
                ctx.ensureWakeableV2(st, { key });
                st.wakeConfig.confirmedAt = Date.now();
                st.wakeConfig.confirmedBy = 'send_poke_through_seq';
                ctx.cancelReplyCheckV2(key);
                ctx.markReadCalledKeys.add(key);
                autoMarkedRead = true;
            }
            else {
                markReadNote = '已推进已读水位，但群聊尚在沉睡前观察窗口内，暂未自动进入沉睡';
            }
        }
        catch (markErrValue) {
            const markErr = markErrValue;
            markReadNote = String(markErr?.message ?? markErr);
        }
    }
    if (!autoMarkedRead) {
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        ctx.scheduleReplyCheckV2?.(key);
    }
    return { autoMarkedRead, markedCount, markReadNote };
}
export async function postSocialV2ReactEmoji({ readBody, sendJson, ctx, req, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const messageIdRef = String(body.messageId ?? '').trim();
    const emojiId = String(body.emojiId ?? '').trim();
    const setLike = body.set !== false;
    if (!key || !messageIdRef || !emojiId) {
        sendJson({ ok: false, error: 'key、messageId 和 emojiId 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式贴表情必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('reactEmoji')) {
        sendJson({ ok: false, error: '工具未启用：qq_react_emoji' }, 403);
        return true;
    }
    if (ctx.socialV2.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能贴表情' }, 403);
        return true;
    }
    if (!/^\d+$/.test(emojiId)) {
        sendJson({ ok: false, error: 'emojiId 必须是正整数表情 ID 或 Unicode 码点' }, 400);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许贴表情' }, 403);
        return true;
    }
    if (kind === 'group') {
        const pLike = ctx.botPermissions.evaluate({
            action: 'emojiLike',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
        });
        if (!pLike.allowed) {
            sendJson({ ok: false, error: pLike.reason }, 403);
            return true;
        }
    }
    const st = ctx.getSocialV2State(key);
    const matchedSeq = (st.recentMessages || []).find((m) => m && String(m.seq) === messageIdRef && m.messageId);
    const targetMsgId = matchedSeq ? String(matchedSeq.messageId) : messageIdRef;
    if (!/^-?[1-9]\d*$/.test(targetMsgId)) {
        sendJson({ ok: false, error: '找不到对应的真实消息 messageId（仅支持贴在带真实 messageId 的消息上）' }, 400);
        return true;
    }
    const sendGuard = ctx.captureSendGuard(key, { ai: true });
    const now = Date.now();
    const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    if (!Array.isArray(st.reactionTimes))
        st.reactionTimes = [];
    const recentMinute = st.reactionTimes.filter((t) => now - t < 60000).length;
    const recentHour = st.reactionTimes.filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) ||
        (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
        sendJson({ ok: false, error: '互动频率超限，请稍后再试' }, 429);
        return true;
    }
    st.reactionTimes.push(now);
    if (st.reactionTimes.length > 200)
        st.reactionTimes = st.reactionTimes.slice(-200);
    try {
        sendGuard();
        const targetBot = ctx.getBotForKey ? ctx.getBotForKey(key) : ctx.bot;
        await ctx.withTimeout(targetBot.setMsgEmojiLike(targetMsgId, emojiId, setLike), 15000, '贴表情回应');
        st.lastActionAt = now;
        st.wakeConfig.noActionCount = 0;
        ctx.saveSocialV2State();
        ctx.log(`[reserved2] 贴表情回应 ${key} msg=${targetMsgId} emoji=${emojiId} set=${setLike}`);
        ctx.appendActivity(`${key} [reserved2] 贴表情回应：msg=${targetMsgId} emoji=${emojiId}`);
        sendJson({ ok: true, key, messageId: targetMsgId, emojiId, set: setLike });
    }
    catch (errorValue) {
        const error = errorValue;
        const idx = st.reactionTimes.indexOf(now);
        if (idx >= 0)
            st.reactionTimes.splice(idx, 1);
        const rawMsg = String(error?.message ?? error ?? '');
        const unsupported = /unsupported|unknown action|not found|404|未实现|不支持/i.test(rawMsg);
        const hintMsg = unsupported
            ? '当前 OneBot 协议端不支持 set_msg_emoji_like（需要 NapCat / LLOneBot）'
            : `贴表情失败：${rawMsg}`;
        ctx.log(`[reserved2] 贴表情失败 ${key}:`, rawMsg);
        sendJson({ ok: false, error: hintMsg, unsupported }, unsupported ? 400 : (error?.statusCode ?? 500));
    }
    return true;
}
export async function postSocialV2RecallMessage({ readBody, sendJson, ctx, req, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const messageIdRef = String(body.messageId ?? '').trim();
    if (!key || !messageIdRef) {
        sendJson({ ok: false, error: 'key 和 messageId 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式撤回消息必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('recallMessage')) {
        sendJson({ ok: false, error: '工具未启用：qq_recall_message' }, 403);
        return true;
    }
    if (ctx.socialV2.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能撤回消息' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许撤回消息' }, 403);
        return true;
    }
    if (kind === 'group') {
        const pDel = ctx.botPermissions.evaluate({
            action: 'deleteMsg',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
        });
        if (!pDel.allowed) {
            sendJson({ ok: false, error: pDel.reason }, 403);
            return true;
        }
    }
    const st = ctx.getSocialV2State(key);
    const selfSeqMatch = (st.recentMessages || []).find((m) => m &&
        m.isSelf &&
        m.messageId &&
        (String(m.seq) === messageIdRef || String(m.messageId) === messageIdRef));
    const targetMsgId = selfSeqMatch ? String(selfSeqMatch.messageId) : messageIdRef;
    const isSelfRecent = Boolean(selfSeqMatch) || ctx.isSelfSentMessageId(key, targetMsgId);
    if (!isSelfRecent) {
        sendJson({ ok: false, error: '安全护栏：仅允许撤回机器人自己近期发出的消息' }, 403);
        return true;
    }
    const sendGuard = ctx.captureSendGuard(key, { ai: true });
    try {
        sendGuard();
        const targetBot = ctx.getBotForKey ? ctx.getBotForKey(key) : ctx.bot;
        await ctx.withTimeout(targetBot.deleteMsg(targetMsgId), 15000, '撤回消息');
        if (selfSeqMatch) {
            selfSeqMatch.recalled = true;
            if (selfSeqMatch.text && !String(selfSeqMatch.text).startsWith('[已撤回]')) {
                selfSeqMatch.text = `[已撤回] ${selfSeqMatch.text}`.slice(0, 200);
                selfSeqMatch.plain = String(selfSeqMatch.text);
            }
        }
        st.lastActionAt = Date.now();
        ctx.saveSocialV2State();
        ctx.log(`[reserved2] 撤回自发消息 ${key} msg=${targetMsgId}`);
        ctx.appendActivity(`${key} [reserved2] 撤回自发消息：msg=${targetMsgId}`);
        sendJson({ ok: true, key, messageId: targetMsgId, recalled: true });
    }
    catch (errorValue) {
        const error = errorValue;
        ctx.log(`[reserved2] 撤回消息失败 ${key}:`, error?.message ?? error);
        sendJson({ ok: false, error: `撤回消息失败：${error?.message ?? error}` }, error?.statusCode ?? 500);
    }
    return true;
}
