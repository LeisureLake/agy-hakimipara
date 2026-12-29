import { getSocialV2Unread, getSocialV2Recent } from '../v5/message-history.js';
import { applyAffectionMood } from '../affection-mood.js';
import { recordReplySuccess } from '../reply-completion.js';
import { createSocialV2RouteHelpers, isPlainObj, parseOptionalFiniteNumber } from './social-v2-route-helpers.js';
import { createSocialV2WakeAndWaitRoutes } from './social-v2-wake-and-wait.js';
import { buildAssistantStickerRecord, raceAutoVoiceWithTimeout, resolveAutoVoiceTimeoutMs, } from '../v5/outbound-reply-pipeline.js';
import { pickContextualAutoSticker, shouldConvertReplyToAutoVoice } from '../group-enhancements.js';
import { truncateText } from '../md-to-plain.js';
import { evaluateStickerTurnGate, filterStickerEntries } from '../sticker-lib.js';
import { parsePlatformKey } from '../platform-key.js';
import { handleSocialPrompt } from '../v5/social-prompt.js';
/**
 * 二代自主社交核心配置、读写、主动唤醒与文字/表情交互 HTTP 路由模块 (src/routes/social-v2-core.js)
 */
function parseSnapshotMessageId(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+$/.test(value)))
        return null;
    const id = Number(value);
    return Number.isSafeInteger(id) ? id : null;
}
function parseSnapshotContextCount(raw) {
    const value = raw === null ? 6 : Number(raw);
    return Math.min(20, Math.max(0, Number.isFinite(value) ? Math.round(value) : 6));
}
function formatSnapshotHistoryItem(msg) {
    const id = parseSnapshotMessageId(msg.messageId);
    return {
        messageId: id === null ? null : String(id),
        userId: String(msg.userId ?? ''),
        nickname: String(msg.sender ?? '').slice(0, 40),
        text: String(msg.plain ?? msg.text ?? '').slice(0, 280),
        isSelf: Boolean(msg.isSelf),
        createdAt: Number(msg.time) || 0,
    };
}
/**
 * 创建二代自主社交核心配置、读写、唤醒控制与交互路由处理器。
 * @param {object} ctx - 共享桥接上下文
 */
export function createSocialV2CoreRoutes(ctx) {
    const handleWakeAndWaitRoutes = createSocialV2WakeAndWaitRoutes(ctx);
    const { resolveAffectionTargetFromSession } = createSocialV2RouteHelpers(ctx);
    return async function handleSocialV2CoreRoutes(req, res, url, helpers) {
        if (await handleWakeAndWaitRoutes(req, res, url, helpers))
            return true;
        const { readBody, sendJson } = helpers;
        if (await handleSocialPrompt(ctx, req, url, { readBody, sendJson }, (key) => ctx.selfIdentityTextV2(key)))
            return true;
        if (req.method === 'GET' && url.pathname === '/api/socialV2/unread')
            return getSocialV2Unread({ url, sendJson, req, ctx });
        if (req.method === 'GET' && url.pathname === '/api/socialV2/recent')
            return getSocialV2Recent({ url, sendJson, req, ctx });
        if (req.method === 'GET' && url.pathname === '/api/socialV2/history-search') {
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
            if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getRecent')) {
                sendJson({ ok: false, error: '工具未启用：qq_get_recent_messages' }, 403);
                return true;
            }
            const q = String(url.searchParams.get('q') ?? url.searchParams.get('query') ?? '').trim();
            const sender = String(url.searchParams.get('sender') ?? '').trim();
            const userId = String(url.searchParams.get('userId') ?? '').trim();
            const daysAgo = Number(url.searchParams.get('daysAgo')) || 0;
            let afterTs = Number(url.searchParams.get('afterTs')) || 0;
            if (!afterTs && daysAgo > 0) {
                afterTs = Date.now() - Math.min(365, Math.max(0.01, daysAgo)) * 86_400_000;
            }
            const beforeTs = Number(url.searchParams.get('beforeTs')) || 0;
            const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 15));
            const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
            const result = ctx.sqliteMemory.searchHistory({
                scope: key,
                query: q,
                sender,
                userId,
                afterTs,
                beforeTs,
                limit,
                offset,
            });
            sendJson(result, result?.ok === false ? 400 : 200);
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/api/socialV2/history-context')
            return getSocialV2HistoryContext({ url, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-burst')
            return postSocialV2SendBurst({ readBody, ctx, sendJson, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-message')
            return postSocialV2SendMessage({ readBody, ctx, sendJson, req, resolveAffectionTargetFromSession });
        return false;
    };
}
import { postSocialV2SendBurst, prepareSend } from '../v5/social-send-preparation.js';
function acknowledgeDelivery({ st, ctx, body, req, key }, sentMessages) {
    // 在推进已读水位前先锁存模型本轮真实可见水位与上一轮已读水位，用于群聊精确归属好感对象
    const preAckPrevReadSeq = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    const preAckVisibleSeq = typeof ctx.readThroughSeqV2 === 'function' ? ctx.readThroughSeqV2(st) : 0;
    let effectiveVisibleSeq = preAckVisibleSeq;
    let autoMarkedRead = false;
    let markedCount = 0;
    let markReadNote = '';
    if (body.throughSeq !== undefined && body.throughSeq !== null && sentMessages.length > 0) {
        try {
            const reqSeq = ctx.requestedReadThroughSeqV2(st, body, !!req.headers['x-agent-token']);
            if (reqSeq !== null && Number.isSafeInteger(reqSeq) && reqSeq > 0) {
                effectiveVisibleSeq = preAckVisibleSeq > 0 ? Math.min(reqSeq, preAckVisibleSeq) : reqSeq;
            }
            markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
            const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
            if (canAutoFinish) {
                if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                    st.wakeConfig.infinite = true;
                ctx.ensureWakeableV2(st, { key });
                st.wakeConfig.confirmedAt = Date.now();
                st.wakeConfig.confirmedBy = 'send_message_through_seq';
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
            // 隔离保护：文字消息已成功发出，绝不能因 throughSeq 传错（如误传 QQ messageId）返回 500 导致模型重发复读！
            markReadNote = String(markErr?.message ?? markErr);
            ctx.log(`[reserved2] qq_send_message 消息已发出，但顺带 throughSeq 校验未通过（不阻断发送）: ${markReadNote}`);
        }
    }
    return { effectiveVisibleSeq, preAckPrevReadSeq, autoMarkedRead, markedCount, markReadNote };
}
async function getSocialV2HistoryContext({ url, sendJson, req, ctx, }) {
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getRecent')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_recent_messages' }, 403);
        return true;
    }
    const eventId = Number(url.searchParams.get('eventId')) || 0;
    const rawBefore = url.searchParams.get('before');
    const rawAfter = url.searchParams.get('after');
    const rawMessageId = url.searchParams.get('messageId');
    if (rawMessageId !== null) {
        const messageId = parseSnapshotMessageId(rawMessageId);
        if (messageId === null) {
            sendJson({ ok: false, error: 'messageId 必须是安全整数或整数字符串', items: [] }, 400);
            return true;
        }
        const parsed = parsePlatformKey(key);
        // 裸 key 只有明确解析为 QQ 时才做快照匹配，不把同号的微信会话当作 QQ。
        const resolved = parsed && !parsed.explicit ? ctx.resolveSessionPlatform?.(parsed.bareKey) : null;
        if (parsed?.platform === 'qq' ||
            (resolved?.ok && !('ambiguous' in resolved && resolved.ambiguous) && resolved.platform === 'qq')) {
            const recent = ctx.getSocialV2State(key).recentMessages;
            const scoped = ctx.ownerContext?.isTargetKey?.(key)
                ? ctx.ownerContext.filterMessagesForScope(key, recent)
                : recent;
            const visible = Array.isArray(scoped) ? scoped.filter((msg) => msg && !msg.recalled) : [];
            const anchor = visible.findLastIndex((msg) => parseSnapshotMessageId(msg.messageId) === messageId);
            if (anchor !== -1) {
                const before = parseSnapshotContextCount(rawBefore);
                const after = parseSnapshotContextCount(rawAfter);
                // QQ messageId 与 SQLite eventId 独立。只返回授权快照里的文本窗口，
                // 不猜数据库 id，也不返回媒体路径等运行时字段。
                const start = Math.max(0, anchor - before);
                const end = Math.min(visible.length, anchor + after + 1);
                const items = Array.from({ length: end - start }, (_, i) => formatSnapshotHistoryItem(visible[start + i]));
                sendJson({
                    ok: true,
                    scope: key,
                    source: 'recent',
                    anchorMessageId: String(messageId),
                    items,
                });
                return true;
            }
        }
        if (eventId <= 0) {
            sendJson({
                ok: false,
                error: 'message_not_found_in_scope',
                hint: '当前 QQ 会话的最近快照中找不到这条消息，可用 qq_search_history 搜索更早的聊天，再用返回的 eventId 查询。',
                items: [],
            }, 404);
            return true;
        }
    }
    if (eventId > 0) {
        const result = ctx.sqliteMemory.getHistoryContext({
            scope: key,
            eventId,
            before: rawBefore === null ? 6 : Number(rawBefore),
            after: rawAfter === null ? 6 : Number(rawAfter),
        });
        sendJson(result, result?.ok === false ? 404 : 200);
        return true;
    }
    const beforeId = Number(url.searchParams.get('beforeId')) || 0;
    const beforeTs = Number(url.searchParams.get('beforeTs')) || 0;
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
    const result = ctx.sqliteMemory.listHistoryPage({
        scope: key,
        beforeId,
        beforeTs,
        limit,
    });
    sendJson(result, result?.ok === false ? 400 : 200);
    return true;
}
function planStickers({ sendCfg, body, ctx, st, key, kind, messages }) {
    const useFastReturn = sendCfg.fastReturnAfterFirst !== false;
    const stickerDelayMs = Number.isFinite(Number(sendCfg.stickerGapMs))
        ? Math.min(3000, Math.max(0, Math.round(Number(sendCfg.stickerGapMs))))
        : 240;
    let stickerSkippedByProbability = false;
    let stickerGateProb = 1;
    let shouldSendSticker = false;
    let autoStickerPicked = false;
    const rawOptStickerId = typeof body.stickerId === 'string' ? body.stickerId.trim() : '';
    let effectiveStickerId = rawOptStickerId;
    if (effectiveStickerId &&
        ctx.cfg.socialV2?.sticker?.enabled !== false &&
        ctx.v2ToolEnabled('sendSticker')) {
        const stickerGate = evaluateStickerTurnGate(st, ctx.cfg.socialV2?.sticker?.sendProbability);
        stickerGateProb = stickerGate.probability;
        if (!stickerGate.allowed) {
            stickerSkippedByProbability = true;
            ctx.log(`[sticker] ${key} qq_send_message 附带表情 ${effectiveStickerId} 未命中发送概率 (${Math.round(stickerGate.probability * 100)}%)，已按硬门控略过`);
        }
        else {
            shouldSendSticker = true;
        }
    }
    else if (!effectiveStickerId &&
        isPlainObj(ctx.cfg.socialV2?.smartChime) &&
        ctx.cfg.socialV2?.sticker?.enabled !== false &&
        ctx.v2ToolEnabled('sendSticker')) {
        const visibleStickers = typeof ctx.getVisibleStickerEntries === 'function'
            ? ctx.getVisibleStickerEntries(ctx.stickerEntries, key)
            : filterStickerEntries(ctx.stickerEntries, {
                includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                currentKey: key,
                shareCollectedAcrossGroups: ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true,
            });
        const pickedSticker = pickContextualAutoSticker({
            kind,
            config: ctx.cfg.socialV2.smartChime,
            stickerEntries: visibleStickers,
            replyText: messages.join(' '),
            recentMessages: st.recentMessages,
            currentKey: key,
            lastStickerId: st.lastAutoStickerId || '',
        });
        if (pickedSticker?.id) {
            const stickerGate = evaluateStickerTurnGate(st, ctx.cfg.socialV2?.sticker?.sendProbability);
            stickerGateProb = stickerGate.probability;
            if (stickerGate.allowed) {
                effectiveStickerId = String(pickedSticker.id);
                st.lastAutoStickerId = effectiveStickerId;
                shouldSendSticker = true;
                autoStickerPicked = true;
            }
        }
    }
    const sendAndRecordTrailingSticker = async (inlineOnChain = false) => {
        if (stickerDelayMs > 0)
            await new Promise((r) => setTimeout(r, stickerDelayMs));
        const sRes = await ctx.sendStickerV2(key, effectiveStickerId, inlineOnChain ? { inlineOnCurrentChain: true, customDelayMs: 0 } : {});
        const entry = sRes.entry || { id: effectiveStickerId, desc: '', localNote: '' };
        const sLabel = entry?.desc || entry?.localNote || '表情包';
        st.recentMessages.push(buildAssistantStickerRecord({
            messageId: sRes.messageId,
            entry,
            fallbackId: effectiveStickerId,
            stickerLiveText: truncateText(`[表情包:${sLabel}]`, 200),
        }));
        const rLim = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > rLim)
            st.recentMessages.splice(0, st.recentMessages.length - rLim);
        ctx.saveSocialV2State({ key });
        return entry;
    };
    return {
        useFastReturn,
        shouldSendSticker,
        sendAndRecordTrailingSticker,
        effectiveStickerId,
        autoStickerPicked,
        stickerSkippedByProbability,
        stickerGateProb,
    };
}
function affectionRequest(body) {
    const reqAffDelta = parseOptionalFiniteNumber(body.affectionDelta);
    const reqTrustDelta = parseOptionalFiniteNumber(body.affectionTrustDelta);
    const reqIntimacyDelta = parseOptionalFiniteNumber(body.affectionIntimacyDelta);
    const hasAffDelta = reqAffDelta !== undefined && Math.abs(reqAffDelta) >= 0.05;
    const hasTrustDelta = reqTrustDelta !== undefined && Math.abs(reqTrustDelta) >= 0.05;
    const hasIntimacyDelta = reqIntimacyDelta !== undefined && Math.abs(reqIntimacyDelta) >= 0.05;
    const hasAffEvent = Boolean(String(body.affectionEmotionLabel || '').trim() || String(body.affectionMilestone || '').trim());
    const hasInlineAffection = Boolean(hasAffDelta || hasTrustDelta || hasIntimacyDelta || hasAffEvent);
    return { hasInlineAffection, reqAffDelta, reqTrustDelta, reqIntimacyDelta };
}
function applyInlineAffection({ ctx, key, hasInlineAffection, resolveAffectionTargetFromSession, st, body, replyToMessageId, quotedInfo, atUserId, messages, reqAffDelta, reqTrustDelta, reqIntimacyDelta, now, }, sentMessages, { effectiveVisibleSeq, preAckPrevReadSeq }) {
    let affectionApplied = null;
    if (!ctx.ownerContext?.isTargetKey?.(key) &&
        sentMessages.length > 0 &&
        hasInlineAffection &&
        typeof ctx.sqliteMemory?.applyAffectionDelta === 'function') {
        try {
            const tgt = resolveAffectionTargetFromSession(st, key, {
                target: body.affectionTarget ?? '',
                replyToMessageId: replyToMessageId ?? null,
                quotedInfo,
                atUserId,
                visibleThroughSeq: effectiveVisibleSeq,
                prevReadThroughSeq: preAckPrevReadSeq,
                reasonText: [body.affectionReason, body.affectionEmotionLabel, body.affectionMilestone]
                    .filter(Boolean)
                    .join(' '),
                outgoingText: messages.join(' '),
            });
            if (tgt.userId || tgt.nickname) {
                affectionApplied = ctx.sqliteMemory.applyAffectionDelta({
                    groupId: tgt.groupId,
                    userId: tgt.userId,
                    nickname: tgt.nickname,
                    delta: reqAffDelta !== undefined ? reqAffDelta : 0,
                    trustDelta: reqTrustDelta,
                    intimacyDelta: reqIntimacyDelta,
                    emotionTag: String(body.affectionEmotionTag || '')
                        .trim()
                        .slice(0, 32),
                    emotionLabel: String(body.affectionEmotionLabel || '')
                        .trim()
                        .slice(0, 40),
                    milestone: String(body.affectionMilestone || '')
                        .trim()
                        .slice(0, 60),
                    reason: String(body.affectionReason || '对话互动好感动态评估').slice(0, 100),
                    isFriendlyBanter: Boolean(body.affectionFriendlyBanter),
                    source: 'llm_turn',
                });
                st.lastAffectionEvalAt = now;
                if (affectionApplied?.ok &&
                    (Math.abs(Number(affectionApplied.appliedDelta) || 0) >= 0.05 ||
                        reqTrustDelta !== undefined ||
                        reqIntimacyDelta !== undefined)) {
                    const sign = (Number(affectionApplied.appliedDelta) || 0) > 0 ? '+' : '';
                    ctx.log(`[affection] ${key} ${affectionApplied.nickname}: 好感 ${affectionApplied.beforeScore} -> ${affectionApplied.afterScore} (${sign}${affectionApplied.appliedDelta ?? 0}), 信任=${affectionApplied.trust ?? 0}, 亲密=${affectionApplied.intimacy ?? 0}${affectionApplied.damperNote ? ` (${affectionApplied.damperNote})` : ''} [${affectionApplied.afterStage?.label}]`);
                    applyAffectionMood(ctx.companionState ?? null, affectionApplied, body.affectionFriendlyBanter);
                }
            }
            else if (tgt.ambiguous) {
                const candStr = (tgt.candidateNames || []).join('、');
                ctx.log(`[affection] ${key} 本轮群聊有多位成员发言（${candStr}）且未指定 affectionTarget，已跳过好感变更防加错对象`);
                affectionApplied = {
                    ok: false,
                    skipped: true,
                    ambiguousTarget: true,
                    candidates: tgt.candidateNames || [],
                    note: `本轮群聊有多位成员发言（${candStr}），未传 affectionTarget 无法唯一确认对象，已跳过好感变更防加错人；如需补记请调用 qq_adjust_affection 并传 target`,
                };
            }
        }
        catch (affErrValue) {
            const affErr = affErrValue;
            ctx.log(`[affection] ${key} 顺带调整好感度异常（不阻断发消息）: ${affErr?.message ?? affErr}`);
        }
    }
    return affectionApplied;
}
function sendText(input, stickers, onFirstBubbleSent) {
    const { ctx, key, messages, delays, actualReplyToMessageId, atUserId, st, now } = input;
    const { useFastReturn, shouldSendSticker, sendAndRecordTrailingSticker, effectiveStickerId } = stickers;
    const hasTailMsg = Boolean(useFastReturn && messages.length >= 1 && (messages.length > 1 || shouldSendSticker));
    const providerTailMsg = Boolean(hasTailMsg && ctx.ownerContext?.isTargetKey?.(key));
    if (providerTailMsg)
        ctx.ownerContext.beginTailDelivery(key);
    return ctx.sendMessagesV2(key, messages, delays, actualReplyToMessageId, atUserId, {
        returnAfterFirst: useFastReturn,
        onFirstBubbleSent,
        onTailBubbleSent: (msg, msgIdStr) => {
            const single = [msg];
            single.messageIds = [msgIdStr];
            ctx.recordSentMessagesV2(key, single);
        },
        onTailBubbleFailed: () => {
            const idx = st.sendTimes.indexOf(now);
            if (idx >= 0)
                st.sendTimes.splice(idx, 1);
            ctx.saveSocialV2State({ key });
        },
        ...(useFastReturn && shouldSendSticker
            ? {
                afterTail: async () => {
                    try {
                        await sendAndRecordTrailingSticker(true);
                    }
                    catch (sErrValue) {
                        const sErr = sErrValue;
                        ctx.log(`[reserved2] qq_send_message 附带表情 ${effectiveStickerId} 发送失败: ${sErr?.message ?? sErr}`);
                    }
                },
            }
            : {}),
        ...(providerTailMsg
            ? {
                onTailFinish: () => {
                    ctx.ownerContext.finishTailDelivery(key);
                },
            }
            : {}),
    });
}
function completeMessage(input, stickers, { sentMessages, firstSentAt, autoVoiceResult }, sentStickerEntry) {
    const { st, ctx, key, messages, sendJson, delays, quotedInfo, kaomojiApplied, kaomojiSkippedByProbability, prep, } = input;
    const { stickerSkippedByProbability, stickerGateProb } = stickers;
    const ack = acknowledgeDelivery(input, sentMessages);
    const { autoMarkedRead, markedCount, markReadNote } = ack;
    const affectionApplied = applyInlineAffection(input, sentMessages, ack);
    const queuedTailCount = sentMessages?.tailScheduled ? Number(sentMessages.queuedTailCount) || 0 : 0;
    const acceptedCount = sentMessages.length + queuedTailCount;
    recordReplySuccess(st, firstSentAt || Date.now());
    ctx.saveSocialV2State({ key });
    ctx.log(`[reserved2] 工具统一发送 ${key}: 成功 ${acceptedCount}/${messages.length} 条${queuedTailCount > 0 ? `（首条已送达，余 ${queuedTailCount} 条后台保序连发）` : ''}${sentStickerEntry ? ' (+1表情)' : ''}${autoMarkedRead ? ` (一步标已读 ${markedCount} 条)` : ''}`);
    ctx.appendActivity(`${key} [reserved2] 工具统一发送：成功 ${acceptedCount}/${messages.length} 条${sentStickerEntry ? ' +表情' : ''}`);
    if (acceptedCount > 0 && !autoMarkedRead)
        ctx.scheduleReplyCheckV2(key);
    const burstHint = messages.length >= 3 ? '你已经连发了多条，确认是必要的吗？真人很少一口气补完。' : undefined;
    const spaceWarn = ctx.findCjkSpaceWarning(messages);
    const splitWarn = ctx.findSplitBoundaryWarning(messages);
    sendJson({
        ok: true,
        key,
        sent: acceptedCount,
        failed: messages.length - acceptedCount,
        ...(queuedTailCount > 0 ? { firstBubbleSent: true, queuedTail: queuedTailCount } : {}),
        ...(Array.isArray(sentMessages.messageIds) && sentMessages.messageIds.some(Boolean)
            ? { messageIds: sentMessages.messageIds.filter(Boolean) }
            : {}),
        delays,
        quoted: quotedInfo,
        ...(autoVoiceResult ? { autoVoice: true, voice: autoVoiceResult } : {}),
        ...(sentStickerEntry ? { sticker: sentStickerEntry } : {}),
        ...(stickerSkippedByProbability
            ? { stickerSkippedByProbability: true, stickerProbability: stickerGateProb }
            : {}),
        ...(kaomojiApplied ? { kaomoji: kaomojiApplied } : {}),
        ...(kaomojiSkippedByProbability
            ? { kaomojiSkippedByProbability: true, kaomojiProbability: prep.kaomojiProbability }
            : {}),
        ...(affectionApplied
            ? {
                affection: affectionApplied.ambiguousTarget
                    ? {
                        ok: false,
                        skipped: true,
                        ambiguousTarget: true,
                        candidates: affectionApplied.candidates,
                        note: affectionApplied.note,
                    }
                    : {
                        ok: affectionApplied.ok,
                        target: affectionApplied.nickname || affectionApplied.userId || '',
                        locked: Boolean(affectionApplied.locked),
                        appliedDelta: affectionApplied.appliedDelta ?? 0,
                        afterScore: affectionApplied.afterScore,
                        afterTrust: affectionApplied.trust,
                        afterIntimacy: affectionApplied.intimacy,
                        stage: affectionApplied.stage?.label || affectionApplied.afterStage?.label || '',
                        damped: Boolean(affectionApplied.damped),
                        damperNote: affectionApplied.damperNote || '',
                    },
            }
            : {}),
        ...(autoMarkedRead
            ? {
                markedRead: true,
                markedCount,
                unreadCount: st.unread.length,
                turnCompleted: true,
                nextAction: '消息已发出且本轮已读收尾已一步完成，无需再调用 qq_mark_read，请仅输出单个句号「。」结束本轮（不要输出总结文字，也避免空输出触发引擎重试）。',
            }
            : markedCount > 0
                ? {
                    waterMarkAdvanced: true,
                    markedCount,
                    unreadCount: st.unread.length,
                }
                : {}),
        ...(markReadNote ? { markReadSkipped: markReadNote } : {}),
        ...(burstHint ? { hint: burstHint } : {}),
        ...(spaceWarn ? { warn: spaceWarn } : {}),
        ...(splitWarn ? { splitWarn } : {}),
    });
}
async function postSocialV2SendMessage({ readBody, ctx, sendJson, req, resolveAffectionTargetFromSession, }) {
    const body = await readBody();
    const prepared = prepareSend({ ctx, req, sendJson }, body);
    if (!prepared)
        return true;
    const { replyToMessageId, st, kind, id, platform, messages, now, key } = prepared;
    let quotedInfo = null;
    let actualReplyToMessageId = replyToMessageId;
    if (replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== '') {
        const resolved = await ctx.resolveReplyTargetV2(st, kind, id, String(replyToMessageId).trim(), platform);
        if (!resolved) {
            // 引用解析失败：回滚已预占的发送额度
            for (let i = 0; i < messages.length; i++) {
                const idx = st.sendTimes.indexOf(now);
                if (idx >= 0)
                    st.sendTimes.splice(idx, 1);
            }
            ctx.saveSocialV2State({ key });
            sendJson({
                ok: false,
                error: '无法解析被引用消息，请确认 message id 正确且属于当前会话（可用 qq_get_message_detail 查看）',
            }, 400);
            return true;
        }
        quotedInfo = resolved.info;
        actualReplyToMessageId = resolved.messageId;
    }
    const input = {
        ...prepared,
        ...affectionRequest(body),
        resolveAffectionTargetFromSession,
        quotedInfo,
        actualReplyToMessageId,
    };
    return dispatchMessage(input);
}
async function dispatchMessage(input) {
    const { ctx, platform, kind, id, key, messages, atUserId, actualReplyToMessageId, body, st, now, hasInlineAffection, sendJson, } = input;
    try {
        const stickers = planStickers(input);
        const { shouldSendSticker, useFastReturn, effectiveStickerId, autoStickerPicked, sendAndRecordTrailingSticker, } = stickers;
        let sentMessages = null;
        let firstSentAt = 0;
        let autoVoiceResult = null;
        if (isPlainObj(ctx.cfg.socialV2?.smartChime)) {
            const canAutoSpeak = platform === 'qq' &&
                ctx.cfg.socialV2?.voice?.tts?.enabled === true &&
                typeof ctx.speakVoiceV2 === 'function' &&
                (kind !== 'group' ||
                    typeof ctx.botPermissions?.evaluate !== 'function' ||
                    ctx.botPermissions.evaluate({
                        action: 'sendVoice',
                        actorRole: 'autonomous',
                        groupId: String(id),
                        sessionKey: key,
                        commit: false,
                    }).allowed);
            const autoVoiceCheck = shouldConvertReplyToAutoVoice({
                kind,
                messages,
                config: ctx.cfg.socialV2.smartChime,
                ttsEnabled: canAutoSpeak,
                hasAt: Boolean(atUserId),
                hasReply: Boolean(actualReplyToMessageId),
            });
            if (autoVoiceCheck.convert) {
                const voiceState = {};
                try {
                    const autoVoiceTimeoutMs = resolveAutoVoiceTimeoutMs(ctx.cfg.socialV2?.smartChime, ctx.cfg.socialV2?.voice?.tts);
                    const vRes = await raceAutoVoiceWithTimeout((signal, guard) => {
                        voiceState.guard = guard;
                        const reqTone = typeof body?.voiceTone === 'string' && body.voiceTone.trim()
                            ? body.voiceTone.trim()
                            : typeof body?.instructions === 'string'
                                ? body.instructions.trim()
                                : '';
                        return ctx.speakVoiceV2(key, messages[0], {
                            signal,
                            autoVoiceGuard: guard,
                            isAutoVoice: true,
                            ...(reqTone ? { instructions: reqTone } : {}),
                        });
                    }, autoVoiceTimeoutMs);
                    if (vRes?.ok) {
                        autoVoiceResult = vRes;
                        sentMessages = [messages[0]];
                    }
                    else {
                        voiceState.guard?.markTextFallback?.();
                    }
                }
                catch (vErrValue) {
                    const vErr = vErrValue;
                    if (voiceState.guard?.voiceCommitted) {
                        sentMessages = [messages[0]];
                    }
                    else {
                        voiceState.guard?.markTextFallback?.();
                        ctx.log(`[tts] ${key} 自动转语音降级为文字发送（${vErr?.message ?? vErr}）`);
                    }
                }
            }
        }
        if (!sentMessages)
            sentMessages = await sendText(input, stickers, (at) => {
                firstSentAt = at;
            });
        if (!firstSentAt && sentMessages.length)
            firstSentAt = Date.now();
        if (hasInlineAffection && sentMessages.length > 0) {
            st.lastAffectionEvalAt = now;
        }
        if (!autoVoiceResult) {
            ctx.recordSentMessagesV2(key, sentMessages);
        }
        const delivered = { sentMessages, firstSentAt, autoVoiceResult };
        let sentStickerEntry = null;
        if (shouldSendSticker && sentMessages.length > 0) {
            if (sentMessages?.tailScheduled && useFastReturn) {
                sentStickerEntry = {
                    id: effectiveStickerId,
                    queued: true,
                    ...(autoStickerPicked ? { autoPicked: true } : {}),
                };
            }
            else {
                try {
                    sentStickerEntry = await sendAndRecordTrailingSticker();
                    if (autoStickerPicked && sentStickerEntry && typeof sentStickerEntry === 'object') {
                        sentStickerEntry = { ...sentStickerEntry, autoPicked: true };
                    }
                }
                catch (sErrValue) {
                    const sErr = sErrValue;
                    ctx.log(`[reserved2] qq_send_message 附带表情 ${effectiveStickerId} 发送失败: ${sErr?.message ?? sErr}`);
                }
            }
        }
        completeMessage(input, stickers, delivered, sentStickerEntry);
    }
    catch (errorValue) {
        const error = errorValue;
        if (error?.sent?.length) {
            ctx.recordSentMessagesV2(key, error.sent);
            ctx.log(`[reserved2] 工具统一发送部分成功 ${error.sent.length}/${messages.length} 条，已记录已发消息`);
        }
        // 失败/未发出的消息回滚预占的发送额度，避免假 429。
        const sentCount = Array.isArray(error?.sent) ? error.sent.length : 0;
        const failedCount = Math.max(0, messages.length - sentCount);
        for (let i = 0; i < failedCount; i++) {
            const idx = st.sendTimes.indexOf(now);
            if (idx >= 0)
                st.sendTimes.splice(idx, 1);
        }
        if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
        ctx.saveSocialV2State({ key, defer: true });
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
