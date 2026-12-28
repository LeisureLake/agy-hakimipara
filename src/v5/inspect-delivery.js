import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { getBeijingParts } from '../agy-daily-schedule.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import {} from '../v5/inspect-contracts.js';
function validateSendTarget({ ctx, req, url, sendJson }, body) {
    const headerTok = String(req.headers['x-agent-token'] ?? '').trim();
    const bodyTok = String(body.token ?? '').trim();
    if (headerTok && bodyTok && headerTok !== bodyTok) {
        sendJson({ ok: false, error: 'agent token 与请求体 token 不一致' }, 403);
        return true;
    }
    const token = headerTok || bodyTok;
    const isAgentTraffic = Boolean(token) || req.headers['x-agent-call'] !== undefined;
    const isPrivate = url.pathname === '/api/send/private';
    const isReply = url.pathname === '/api/send/reply';
    const targetId = isPrivate ? String(body.userId ?? '').trim() : String(body.groupId ?? '').trim();
    const message = ctx.unquoteJsonString(String(body.message ?? '').trim());
    const replyToMessageId = body.replyToMessageId;
    const atUserId = body.atUserId ?? null;
    const rawKey = String(body.key ?? '').trim() || (isPrivate ? `private:${targetId}` : `group:${targetId}`);
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    // 安全边界：发送工具只允许在 closed-agent（管理员私聊）或 reserved2（二代 AI 带会话令牌）下使用；
    // chat/reserved 的自动转发已覆盖正常回复，MCP 发送工具不应成为 prompt injection 的越权出口。
    if (ctx.currentMode === 'chat' || ctx.currentMode === 'reserved') {
        sendJson({ ok: false, error: '发送工具仅限 closed-agent / reserved2 模式使用' }, 403);
        return true;
    }
    if (isAgentTraffic && ctx.socialV2.paused) {
        sendJson({ ok: false, error: 'AI 已暂停，当前不允许执行发送工具' }, 403);
        return true;
    }
    if (isAgentTraffic && ctx.currentMode === 'reserved2' && ctx.cfg.socialV2?.enabled === false) {
        sendJson({ ok: false, error: '二代模式已关闭，当前不允许执行发送工具' }, 403);
        return true;
    }
    if (!targetId || !message) {
        sendJson({ ok: false, error: '目标 id 和 message 不能为空' }, 400);
        return true;
    }
    if (isPrivate && atUserId) {
        sendJson({ ok: false, error: '私聊不需要 @' }, 400);
        return true;
    }
    if (isReply &&
        (replyToMessageId === undefined || replyToMessageId === null || String(replyToMessageId).trim() === '')) {
        sendJson({ ok: false, error: 'replyToMessageId 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode === 'reserved2' && !token) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return true;
    }
    if (token && !ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    const flag = isPrivate ? 'sendPrivate' : isReply ? 'reply' : 'sendGroup';
    if (token && !ctx.v2ToolEnabled(flag)) {
        sendJson({ ok: false, error: `工具未启用：${flag}` }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    return { atUserId, kind, id, key, replyToMessageId, platform, message };
}
export async function postSendGroupOrPrivateOrReply(call) {
    const { ctx, sendJson, readBody } = call;
    const target = validateSendTarget(call, await readBody());
    if (target === true)
        return true;
    const { atUserId, kind, id, key, replyToMessageId, platform, message } = target;
    const hasSendAt = atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '';
    if (kind === 'group') {
        const pTxtPre = ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: false,
        });
        if (!pTxtPre.allowed) {
            sendJson({ ok: false, error: pTxtPre.reason }, 403);
            return true;
        }
        if (hasSendAt) {
            const pAtPre = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                atCount: 1,
                commit: false,
            });
            if (!pAtPre.allowed) {
                sendJson({ ok: false, error: pAtPre.reason }, 403);
                return true;
            }
        }
    }
    if (replyToMessageId !== undefined &&
        replyToMessageId !== null &&
        String(replyToMessageId).trim() !== '' &&
        !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
        sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
        return true;
    }
    let quotedInfo = null;
    let actualReplyToMessageId = replyToMessageId;
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
        const stForReply = ctx.getSocialV2State(key);
        const resolved = await ctx.resolveReplyTargetV2(stForReply, kind, id, String(replyToMessageId).trim(), platform);
        if (!resolved) {
            sendJson({
                ok: false,
                error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）',
            }, 400);
            return true;
        }
        quotedInfo = resolved.info;
        actualReplyToMessageId = resolved.messageId;
    }
    const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    const maxChars = Math.max(1, Number(sendCfg.maxMessageChars) || 500);
    if (message.length > maxChars) {
        sendJson({ ok: false, error: `单条消息不能超过 ${maxChars} 字` }, 400);
        return true;
    }
    const msgGuard = evaluateReplyGuard(message, {
        shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(key) : true,
        hasKnownTokenFragment: ctx.hasKnownTokenFragment,
    });
    if (!msgGuard.allowed || SENSITIVE_RE.test(message)) {
        sendJson({ ok: false, error: '消息含敏感信息或内部协议泄露，已阻止发送' }, 403);
        return true;
    }
    return deliverMessage(call, target, { sendCfg, hasSendAt, actualReplyToMessageId, quotedInfo });
}
async function deliverMessage(call, target, options) {
    const { ctx, sendJson, url } = call;
    const { key, kind, id, message, atUserId } = target;
    const { sendCfg, hasSendAt, actualReplyToMessageId, quotedInfo } = options;
    // st/now 必须声明在 try **之外**：下面的 catch 要用它们回滚预占的发送额度。
    // 写在 try 里时 catch 拿到的是块作用域外的名字 ⇒ ReferenceError（send-burst
    // 曾整段踩过同型问题，见体检报告 #1 / R2）。后果不是"少一行日志"，而是
    // 失败响应变成「st is not defined」、额度不回滚（接下来一分钟全是假 429），
    // 且部分成功的已发消息不会被记进 recentMessages。
    const st = ctx.getSocialV2State(key);
    const now = Date.now();
    try {
        const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
        const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
        const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
        const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
        if ((maxPerMinute > 0 && recentMinute + 1 > maxPerMinute) ||
            (maxPerHour > 0 && recentHour + 1 > maxPerHour)) {
            sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
            return true;
        }
        if (kind === 'group') {
            const pTxtCommit = ctx.botPermissions.evaluate({
                action: 'sendText',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                commit: true,
            });
            if (!pTxtCommit.allowed) {
                sendJson({ ok: false, error: pTxtCommit.reason }, 403);
                return true;
            }
            if (hasSendAt) {
                const pAtCommit = ctx.botPermissions.evaluate({
                    action: 'atMention',
                    actorRole: 'autonomous',
                    groupId: String(id),
                    sessionKey: key,
                    atCount: 1,
                    commit: true,
                });
                if (!pAtCommit.allowed) {
                    sendJson({ ok: false, error: pAtCommit.reason }, 403);
                    return true;
                }
            }
        }
        st.sendTimes.push(now);
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        const sentMessages = await ctx.sendMessagesV2(key, [message], [], actualReplyToMessageId, atUserId);
        ctx.recordSentMessagesV2(key, sentMessages);
        recordReplySuccess(st, now);
        ctx.saveSocialV2State();
        ctx.log(`[send] ${url.pathname} ${key}: 成功 ${sentMessages.length}/1 条`);
        ctx.appendActivity(`${key} [send] 成功 ${sentMessages.length}/1 条：${message.slice(0, 80)}`);
        if (sentMessages.length > 0)
            ctx.scheduleReplyCheckV2(key);
        sendJson({
            ok: true,
            key,
            sent: sentMessages.length,
            failed: sentMessages.length ? 0 : 1,
            quoted: quotedInfo,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (error?.sent?.length) {
            ctx.recordSentMessagesV2(key, error.sent);
            ctx.log(`[send] ${url.pathname} ${key} 部分成功 ${error.sent.length}/1 条，已记录已发消息`);
        }
        // 失败/未发出的消息回滚预占的发送额度，避免假 429。
        const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
        const failedCount = Math.max(0, 1 - sentCount);
        for (let i = 0; i < failedCount; i++) {
            const idx = st.sendTimes.indexOf(now);
            if (idx >= 0)
                st.sendTimes.splice(idx, 1);
        }
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        ctx.saveSocialV2State();
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
export async function getSocialV2ScheduleView({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (!ctx.agyDailySchedule) {
        sendJson({ ok: false, error: 'AGY 每日日程引擎未初始化' }, 503);
        return true;
    }
    const dayArg = String(url.searchParams.get('day') || 'today')
        .trim()
        .toLowerCase();
    const offset = dayArg === 'tomorrow' ? 1 : dayArg === 'yesterday' ? -1 : 0;
    const targetInfo = getBeijingParts(Date.now(), offset);
    const dayData = offset === 0
        ? ctx.agyDailySchedule.getCurrentSlot()
        : {
            enabled: ctx.agyDailySchedule.getConfig().enabled,
            date: targetInfo.dateStr,
            weekday: targetInfo.weekdayLabel,
            day: ctx.agyDailySchedule.getDay(targetInfo.dateStr),
        };
    sendJson({ ok: true, requestedDay: dayArg, ...dayData });
    return true;
}
