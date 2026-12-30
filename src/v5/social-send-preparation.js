import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import { sessionSendConfig } from '../send-limits.js';
import { parseRouteMessagesList } from './session-presets.js';
import { evaluateScopedMcpAccess } from './turn-access-policy.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { hasRecentCrossChannelEcho, prepareOutboundV2Messages } from './outbound-reply-pipeline.js';
function authorizeSend({ ctx, sendJson, req }, body, key, messages, tool) {
    if (!key || !messages.length) {
        sendJson({ ok: false, error: 'key 和 messages 不能为空' }, 400);
        return null;
    }
    const sendCfg = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    if (sendCfg.burstEnabled === false && messages.length > 1) {
        sendJson({ ok: false, error: '已禁用多条发送，请合并为一条消息' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return null;
    }
    if (req.headers['x-agent-token']) {
        const boundIdent = typeof ctx.resolveAgentTokenIdentity === 'function'
            ? ctx.resolveAgentTokenIdentity(req.headers['x-agent-token'])
            : null;
        const scopeCheck = evaluateScopedMcpAccess({
            boundKey: boundIdent?.key || '',
            requestedKey: key,
            toolName: tool === 'sendMessage' ? 'qq_send_message' : 'qq_send_burst',
            scopedReadOnlyMcp: ctx.cfg.socialV2?.fastPath?.scopedReadOnlyMcp === true,
            canonicalizeKey: ctx.canonicalV2Key,
        });
        if (!scopeCheck.allowed) {
            sendJson({ ok: false, error: scopeCheck.reason, code: scopeCheck.code }, scopeCheck.status);
            return null;
        }
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled(tool)) {
        sendJson({
            ok: false,
            error: tool === 'sendMessage' ? '工具未启用：qq_send_message' : '工具未启用：qq_send_burst',
        }, 403);
        return null;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return null;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return null;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return null;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return null;
    }
    return { sendCfg, kind, id, platform };
}
export async function postSocialV2SendBurst({ readBody, ctx, sendJson, req, }) {
    const body = await readBody();
    const rawKey = String(body.key ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    let messages = parseRouteMessagesList(body.messages);
    const replyToMessageId = body.replyToMessageId;
    const optKaomoji = typeof body.kaomoji === 'string' ? body.kaomoji.trim() : '';
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
        sendJson({ ok: false, error: 'qq_send_burst 暂不支持引用，请使用 qq_reply' }, 400);
        return true;
    }
    const access = authorizeSend({ ctx, sendJson, req }, body, key, messages, 'sendBurst');
    if (!access)
        return true;
    const { sendCfg: sendCfgBurst, kind, id } = access;
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const stBurst = ctx.getSocialV2State(key);
    const prepBurst = prepareOutboundV2Messages({
        rawMessages: messages,
        optKaomoji,
        st: stBurst,
        socialV2Cfg: { ...ctx.cfg.socialV2, send: sendCfgBurst },
        hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        onRawSleepTag: () => ctx.onOwnerRawSleepTagV2?.(key),
        onRoleDiaryTags: (tags) => ctx.sqliteMemory?.applyRoleBondTagsForSession?.(key, tags),
    });
    if (!prepBurst.ok) {
        sendJson({ ok: false, error: prepBurst.error }, prepBurst.status || 400);
        return true;
    }
    if (kind === 'group') {
        const pText = ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
        });
        if (!pText.allowed) {
            sendJson({ ok: false, error: pText.reason }, 403);
            return true;
        }
    }
    if (prepBurst.emptyReason === 'hidden_tag') {
        ctx.saveSocialV2State({ key });
        sendJson({ ok: true, key, sent: 0, failed: 0, skippedByHiddenTag: true });
        return true;
    }
    if (prepBurst.emptyReason === 'kaomoji_disabled') {
        sendJson({ ok: true, key, sent: 0, failed: 0, skippedByKaomojiDisabled: true });
        return true;
    }
    if (prepBurst.emptyReason === 'kaomoji_probability') {
        sendJson({ ok: true, key, sent: 0, failed: 0, kaomojiSkippedByProbability: true });
        return true;
    }
    messages = prepBurst.messages;
    const sendCfgB = sessionSendConfig(ctx.cfg, key, ctx.isOwnerChatSessionKey);
    const nowB = Date.now();
    return deliverBurst({ ctx, key, messages, sendCfgB, stBurst, nowB, sendJson, prepBurst });
}
function recentSendCounts(times, now) {
    let recMinB = 0;
    let recHrB = 0;
    for (const time of times) {
        const age = now - time;
        if (age < 60_000)
            recMinB++;
        if (age < 3_600_000)
            recHrB++;
    }
    return { recMinB, recHrB };
}
async function deliverBurst({ ctx, key, messages, sendCfgB, stBurst, nowB, sendJson, prepBurst, }) {
    try {
        const maxPerMinB = Number(sendCfgB.maxSendPerMinute) || 0;
        const maxPerHrB = Number(sendCfgB.maxSendPerHour) || 0;
        const { recMinB, recHrB } = recentSendCounts(stBurst.sendTimes || [], nowB);
        if ((maxPerMinB > 0 && recMinB + messages.length > maxPerMinB) ||
            (maxPerHrB > 0 && recHrB + messages.length > maxPerHrB)) {
            sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
            return true;
        }
        for (let i = 0; i < messages.length; i++)
            stBurst.sendTimes.push(nowB);
        if (stBurst.sendTimes.length > 500)
            stBurst.sendTimes = stBurst.sendTimes.slice(-500);
        const delaysB = ctx.computeGapsV2(messages, 'auto', undefined, undefined, sendCfgB);
        const useFastRetB = sendCfgB.fastReturnAfterFirst !== false;
        const providerTailBurst = Boolean(useFastRetB && messages.length > 1 && ctx.ownerContext?.isTargetKey?.(key));
        if (providerTailBurst)
            ctx.ownerContext.beginTailDelivery(key);
        let firstSentAtB = 0;
        const sentBurst = await ctx.sendMessagesV2(key, messages, delaysB, null, null, {
            onFirstBubbleSent: (at) => {
                firstSentAtB = at;
            },
            returnAfterFirst: useFastRetB,
            onTailBubbleSent: (msg, msgIdStr) => {
                const single = [msg];
                single.messageIds = [msgIdStr];
                ctx.recordSentMessagesV2(key, single);
            },
            onTailBubbleFailed: () => {
                const idx = stBurst.sendTimes.indexOf(nowB);
                if (idx >= 0)
                    stBurst.sendTimes.splice(idx, 1);
                ctx.saveSocialV2State({ key });
            },
            ...(providerTailBurst
                ? {
                    onTailFinish: () => {
                        ctx.ownerContext.finishTailDelivery(key);
                    },
                }
                : {}),
        });
        ctx.recordSentMessagesV2(key, sentBurst);
        const queuedTailB = sentBurst?.tailScheduled ? Number(sentBurst.queuedTailCount) || 0 : 0;
        const acceptedB = sentBurst.length + queuedTailB;
        recordReplySuccess(stBurst, firstSentAtB || Date.now());
        ctx.saveSocialV2State({ key });
        ctx.log(`[reserved2] 工具分条发送 ${key}: 成功 ${acceptedB}/${messages.length} 条${queuedTailB > 0 ? `（首条已送达，余 ${queuedTailB} 条后台保序连发）` : ''}`);
        ctx.appendActivity(`${key} [reserved2] 工具分条发送：成功 ${acceptedB}/${messages.length} 条`);
        if (acceptedB > 0)
            ctx.scheduleReplyCheckV2(key);
        const burstHintB = messages.length >= 3 ? '你已经连发了多条，确认是必要的吗？真人很少一口气补完。' : undefined;
        const spaceWarnB = ctx.findCjkSpaceWarning(messages);
        const splitWarnB = ctx.findSplitBoundaryWarning(messages);
        sendJson({
            ok: true,
            key,
            sent: acceptedB,
            failed: messages.length - acceptedB,
            ...(queuedTailB > 0 ? { firstBubbleSent: true, queuedTail: queuedTailB } : {}),
            ...(prepBurst.kaomojiApplied ? { kaomoji: prepBurst.kaomojiApplied } : {}),
            ...(burstHintB ? { hint: burstHintB } : {}),
            ...(spaceWarnB ? { warn: spaceWarnB } : {}),
            ...(splitWarnB ? { splitWarn: splitWarnB } : {}),
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (error?.sent?.length)
            ctx.recordSentMessagesV2(key, error.sent);
        const failedCnt = Math.max(0, messages.length - (Array.isArray(error?.sent) ? error.sent.length : 0));
        for (let i = 0; i < failedCnt; i++) {
            const idx = stBurst.sendTimes.indexOf(nowB);
            if (idx >= 0)
                stBurst.sendTimes.splice(idx, 1);
        }
        ctx.saveSocialV2State({ key, defer: true });
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
function validateMessage({ ctx, req, sendJson }, body) {
    const rawKey = String(body.key ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    const messages = parseRouteMessagesList(body.messages);
    const replyToMessageId = body.replyToMessageId;
    const atUserId = body.atUserId ?? null;
    const optKaomoji = typeof body.kaomoji === 'string' ? body.kaomoji.trim() : '';
    const gapMode = body.gapMode === 'fixed' || body.gapMode === 'byLength' ? body.gapMode : 'auto';
    const gapMs = Number(body.gapMs);
    const gaps = Array.isArray(body.gaps) ? body.gaps.map(Number) : [];
    const access = authorizeSend({ ctx, sendJson, req }, body, key, messages, 'sendMessage');
    if (!access)
        return null;
    const { kind, id } = access;
    if (kind === 'private' && atUserId) {
        sendJson({ ok: false, error: '私聊不需要 @' }, 400);
        return null;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return null;
    }
    if (replyToMessageId !== undefined &&
        replyToMessageId !== null &&
        String(replyToMessageId).trim() !== '' &&
        !/^-?[1-9]\d*$/.test(String(replyToMessageId).trim())) {
        sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
        return null;
    }
    if (kind === 'group') {
        const pText = ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: false,
        });
        if (!pText.allowed) {
            sendJson({ ok: false, error: pText.reason }, 403);
            return null;
        }
        if (atUserId) {
            const pAt = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                atCount: 1,
                sessionKey: key,
                commit: false,
            });
            if (!pAt.allowed) {
                sendJson({ ok: false, error: pAt.reason }, 403);
                return null;
            }
        }
    }
    return {
        ...access,
        ctx,
        req,
        sendJson,
        body,
        key,
        messages,
        optKaomoji,
        gapMode,
        gapMs,
        gaps,
        replyToMessageId,
        atUserId,
    };
}
// Only QQ prose uses the fast-reply separator. Keep operator examples and links literal.
function qqChatLines(message) {
    if (!message.includes('||') || /\x60|https?:\/\/|\[CQ:|\|{3}|[「“"'‘] *\|\||\b(?:if|return|const|let|var)\b/i.test(message))
        return message;
    const parts = message.split(/[ \t]*\|\|[ \t]*/);
    if (parts.some(part => !part.trim()) || !parts.some(part => /\p{Script=Han}/u.test(part)))
        return message;
    return parts.join('\n');
}
function filterOutgoing(input) {
    const { ctx, key, messages, optKaomoji, sendCfg, sendJson, kind, id, atUserId, body, req } = input;
    const st = ctx.getSocialV2State(key);
    const prep = prepareOutboundV2Messages({
        rawMessages: input.platform === 'qq' ? messages.map(qqChatLines) : messages,
        optKaomoji,
        st,
        socialV2Cfg: { ...ctx.cfg.socialV2, send: sendCfg },
        hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        onRawSleepTag: () => ctx.onOwnerRawSleepTagV2?.(key),
        onRoleDiaryTags: (tags) => ctx.sqliteMemory?.applyRoleBondTagsForSession?.(key, tags),
    });
    if (!prep.ok) {
        sendJson({ ok: false, error: prep.error }, prep.status || 400);
        return null;
    }
    if (kind === 'group') {
        const pText = ctx.botPermissions.evaluate({
            action: 'sendText',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: true,
        });
        if (!pText.allowed) {
            sendJson({ ok: false, error: pText.reason }, 403);
            return null;
        }
        if (atUserId) {
            const pAt = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                atCount: 1,
                sessionKey: key,
                commit: true,
            });
            if (!pAt.allowed) {
                sendJson({ ok: false, error: pAt.reason }, 403);
                return null;
            }
        }
    }
    if (prep.emptyReason === 'hidden_tag') {
        let autoMarkedRead = false;
        let markedCount = 0;
        if (body.throughSeq !== undefined && body.throughSeq !== null) {
            try {
                const reqSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
                markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
                if (canAutoFinish) {
                    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                        st.wakeConfig.infinite = true;
                    ctx.ensureWakeableV2(st, { key });
                    st.wakeConfig.confirmedAt = Date.now();
                    st.wakeConfig.confirmedBy = 'send_message_hidden_tag_skip';
                    ctx.cancelReplyCheckV2(key);
                    ctx.markReadCalledKeys.add(key);
                    autoMarkedRead = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-core:cleanup:handleSocialV2CoreRoutes.cancelReplyCheckV2', cause);
            }
        }
        ctx.saveSocialV2State({ key });
        sendJson({
            ok: true,
            key,
            sent: 0,
            failed: 0,
            skippedByHiddenTag: true,
            markedRead: autoMarkedRead,
            markedCount,
        });
        return null;
    }
    if (prep.emptyReason === 'kaomoji_disabled') {
        sendJson({ ok: true, key, sent: 0, failed: 0, skippedByKaomojiDisabled: true });
        return null;
    }
    if (prep.emptyReason === 'kaomoji_probability') {
        sendJson({ ok: true, key, sent: 0, failed: 0, kaomojiSkippedByProbability: true });
        return null;
    }
    return { ...input, st, prep, messages: prep.messages };
}
export function prepareSend(request, body) {
    const valid = validateMessage(request, body);
    if (!valid)
        return null;
    const filtered = filterOutgoing(valid);
    if (!filtered)
        return null;
    const { st, ctx, req, key, sendJson, prep, gapMode, gapMs, gaps, sendCfg } = filtered;
    let { messages } = filtered;
    if (body.allowRepeatText !== true && Array.isArray(st?.recentMessages) && st.recentMessages.length > 0) {
        const nowEchoCheck = Date.now();
        const nonEchoMessages = messages.filter((m) => !hasRecentCrossChannelEcho(st.recentMessages, m, {
            targetChannel: 'text',
            nowMs: nowEchoCheck,
        }));
        if (nonEchoMessages.length === 0) {
            let autoMarkedRead = false;
            let markedCount = 0;
            if (body.throughSeq !== undefined && body.throughSeq !== null) {
                try {
                    const reqSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
                    markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                    const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
                    if (canAutoFinish) {
                        if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                            st.wakeConfig.infinite = true;
                        ctx.ensureWakeableV2(st, { key });
                        st.wakeConfig.confirmedAt = Date.now();
                        st.wakeConfig.confirmedBy = 'send_message_voice_echo_skip';
                        ctx.cancelReplyCheckV2(key);
                        ctx.markReadCalledKeys.add(key);
                        autoMarkedRead = true;
                    }
                    ctx.saveSocialV2State({ key });
                }
                catch (cause) {
                    fallbackChannel.publish('routes.social-v2-core:write:handleSocialV2CoreRoutes.saveSocialV2State', cause);
                }
            }
            ctx.log(`[tts] ${key} 检测到 20 秒内已发送相同语音条，已拦截重复文字气泡复述`);
            sendJson({
                ok: true,
                key,
                sent: 0,
                failed: 0,
                deduplicated: true,
                deduplicatedAgainstVoice: true,
                skippedEcho: true,
                markedRead: autoMarkedRead,
                markedCount,
            });
            return null;
        }
        messages = nonEchoMessages;
    }
    const kaomojiApplied = prep.kaomojiApplied;
    const kaomojiSkippedByProbability = prep.kaomojiSkippedByProbability;
    const delays = ctx.computeGapsV2(messages, gapMode, gapMs, gaps, sendCfg);
    const now = Date.now();
    const maxPerMinute = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHour = Number(sendCfg.maxSendPerHour) || 0;
    const recentMinute = (st.sendTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.sendTimes || []).filter((t) => now - t < 3600000).length;
    if ((maxPerMinute > 0 && recentMinute + messages.length > maxPerMinute) ||
        (maxPerHour > 0 && recentHour + messages.length > maxPerHour)) {
        sendJson({ ok: false, error: '发送频率超限，请稍后再试' }, 429);
        return null;
    }
    // 先预占发送额度，避免并发绕过限频
    for (let i = 0; i < messages.length; i++)
        st.sendTimes.push(now);
    if (st.sendTimes.length > 500)
        st.sendTimes = st.sendTimes.slice(-500);
    return { ...filtered, messages, kaomojiApplied, kaomojiSkippedByProbability, delays, now };
}
