import { fallbackChannel } from '../runtime-error-telemetry.js';
import { planIncomingWake } from './wake-policy.js';
import { cancelPendingRowsByCorrection } from './message-intake.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
import { hasOnlyTextSegments } from './incoming-preprocess.js';
import { noteSimpleQuestion } from './simple-question-budget.js';
import { observeSmartChimeIncoming } from '../group-enhancements.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { normalizeIdiomAnalyzerConfig } from '../idiom-analyzer.js';
import { extractForwardIds } from '../forward.js';
function isHabitEvidence(event, plainContent, noAttachments) {
    // Synthetic, media and forwarded messages can remain in chat history without counting as habit evidence.
    return (event.user_id != null &&
        event.self_id != null &&
        String(event.user_id) !== String(event.self_id) &&
        hasOnlyTextSegments(event.message) &&
        noAttachments &&
        event.message
            .map((seg) => seg.data.text)
            .join('')
            .trim() === String(plainContent || '').trim());
}
function markGroupOrigin(row, role, bot, reply) {
    if (row && role !== undefined) {
        Object.assign(row, { controlRole: role, controlBot: String(bot), controlReply: String(reply ?? '') });
    }
}
function incomingMetadata(append, atSelf, waitForMemory) {
    if ('supportsMemoryBarrier' in append && append.supportsMemoryBarrier === true) {
        return { atSelf: Boolean(atSelf), waitForMemory };
    }
    return atSelf ? { atSelf: true } : null;
}
export async function recordIncoming(runtime, input) {
    const { sanitizeDisplayName, appendSocialV2Message, getSocialV2State, resolveSessionWakeOverrideV2, saveSocialV2State, scheduleWakeV2, appendActivity, feedSlangWindow, ownerContext, STATE_DIR, log, isGroupMutedNow, } = runtime;
    const { kind, event, quotedForwardIds, mediaList, plainContent, key, textContent, quoteTargetIsSelf, isOwner, receivedAt, quotedMessageId, explicitAtSelfForBot, flushDeferredExtHistory, ticket, incomingChannel, selfUserId, trpgCritEvent, socialV2, } = input;
    const isGroup = kind === 'group';
    const { card, nickname } = event.sender ?? {};
    const displayName = sanitizeDisplayName(isGroup ? card || nickname : nickname || card);
    const sender = displayName || (isGroup ? String(event.user_id) : '私聊');
    const allForwardIds = [...new Set([...extractForwardIds(event.message ?? []), ...quotedForwardIds])];
    const noAttachments = !mediaList.length && !allForwardIds.length;
    const habitEvidence = isHabitEvidence(event, plainContent, noAttachments);
    let pending;
    const incoming = appendSocialV2Message(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, event.message_id ?? event.msg_id ?? null, mediaList, event.user_id ?? null, allForwardIds, receivedAt, habitEvidence, quotedMessageId, incomingMetadata(appendSocialV2Message, explicitAtSelfForBot, write => { pending = write; }));
    markGroupOrigin(incoming, ticket.controlRole, event.self_id, quotedMessageId);
    if (pending)
        await pending;
    flushDeferredExtHistory();
    // QQ 的 @ 段与正文不一定有空格。仅给实时、明确点名后的纯文字保留断句提示；
    // 展示、权限、发给模型的原文及落盘快照均不改变。
    if (incoming &&
        ticket.liveOneBot &&
        kind === 'group' &&
        incomingChannel === 'qq' &&
        selfUserId &&
        String(event.self_id) === String(selfUserId) &&
        noAttachments &&
        Array.isArray(event.message)) {
        const offset = event.message[0]?.type === 'reply' ? 1 : 0;
        const at = event.message[offset];
        const body = event.message[offset + 1];
        if (event.message.length === offset + 2 &&
            at?.type === 'at' &&
            String(at.data?.qq) === String(selfUserId) &&
            body?.type === 'text' &&
            typeof body.data?.text === 'string' &&
            body.data.text.length <= 200) {
            Object.defineProperty(incoming, 'mergeBody', { value: body.data.text.trim() });
        }
    }
    if (kind === 'group') {
        observeSmartChimeIncoming(getSocialV2State(key), { isOwner, now: Date.now() });
    }
    if (trpgCritEvent && !(kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only')) {
        const critSummary = `[骰娘刚播报结果] ${trpgCritEvent.publicReply}（玩家刚刚触发了大成功/大失败，你可以用自己的角色口吻简短吐槽或接茬一句）`;
        appendSocialV2Message(key, '系统', critSummary, critSummary, false, false, null, [], null, []);
        const critSt = getSocialV2State(key);
        critSt.bootstrapSent = true;
        saveSocialV2State({ key });
        scheduleWakeV2(key, 'trpg_crit');
        appendActivity(`${key} [trpg] 大成功/大失败触发 AI 人设吐槽唤醒`);
        return null;
    }
    if (kind === 'group')
        feedSlangWindow(key, sender, plainContent, { isOwner });
    else if (kind === 'private' && isOwner && plainContent && !ownerContext?.isTargetKey?.(key)) {
        try {
            const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir: STATE_DIR, log });
            builtinHeart.observeMessage({ sessionKey: key, text: plainContent });
        }
        catch (cause) {
            fallbackChannel.publish('bridge.incoming-command-and-chat-handler:fallback:dispatchIncoming.getOrCreateBuiltinHakimiHeart', cause);
        }
    }
    if (isGroupMutedNow(key)) {
        globalThis.__hakimiDecisionTrace?.record?.({
            key,
            category: 'wake',
            outcome: 'blocked',
            stage: 'group_muted',
            reason: '群禁言退避中，消息仅记录不唤醒',
            detail: textContent.slice(0, 80),
            actionHint: { label: '查看群聊与权限', view: 'sessions', targetId: 'section-sessions' },
        });
        appendActivity(`${key} [reserved2] 群禁言退避中，消息仅记录不唤醒：${textContent.slice(0, 60)}`);
        return null;
    }
    if (socialV2.paused) {
        const preview = textContent.slice(0, 80);
        globalThis.__hakimiDecisionTrace?.record?.({
            key,
            category: 'wake',
            outcome: 'blocked',
            stage: 'global_paused',
            reason: 'AI 已全局暂停，消息仅入库不唤醒',
            detail: preview,
            actionHint: { label: '打开运行总览', view: 'overview' },
        });
        appendActivity(`${key} [reserved2] AI 已暂停，消息仅入库不唤醒：${preview}`);
        return null;
    }
    return { ...input, sender, allForwardIds, incoming };
}
export function resolveTurnState(runtime, input) {
    const { getSocialV2State, log, resolveSessionWakeOverrideV2 } = runtime;
    const { key, plainContent, event, incomingChannel, cfg, receivedAt, selfUserId, kind } = input;
    const st = getSocialV2State(key);
    if (plainContent && event?.user_id != null && Array.isArray(st?.unread) && st.unread.length > 0) {
        const cancelledByFix = cancelPendingRowsByCorrection(st.unread, event.user_id, plainContent, event.message_id ?? event.msg_id);
        if (cancelledByFix > 0)
            log(`[intake] 收到同发言人明确纠正口令，已取消 ${cancelledByFix} 条未发旧回合 (${key})`);
    }
    if (incomingChannel === 'qq' && cfg.socialV2?.fastPath?.simpleQuestionCompact === true) {
        noteSimpleQuestion(key, st.unread?.at(-1), event, receivedAt, selfUserId);
    }
    const fcCfg = cfg.socialV2?.factCheck ?? {};
    const isAtOnlyGroup = kind === 'group' && resolveSessionWakeOverrideV2(key)?.preset === 'at_only';
    const isAtOnlyForFc = isAtOnlyGroup;
    const effectiveSelfIdForRepeat = String(event?.self_id ?? selfUserId ?? '').trim();
    const explicitAtSelfForRepeat = Boolean(effectiveSelfIdForRepeat) &&
        Array.isArray(event?.message) &&
        event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfIdForRepeat);
    const replySegIds = Array.isArray(event?.message)
        ? [
            ...new Set(event.message
                .filter((s) => s?.type === 'reply' && s?.data?.id != null)
                .map((s) => String(s.data.id).trim())
                .filter(Boolean)),
        ]
        : [];
    const findLocalMsgByMessageIdEarly = (msgId) => {
        if (!msgId)
            return null;
        for (const pool of [st.recentMessages, st.unread]) {
            if (!Array.isArray(pool))
                continue;
            const hit = pool.findLast((m) => m && !m.recalled && String(m.messageId ?? '') === String(msgId));
            if (hit)
                return hit;
        }
        return null;
    };
    return {
        ...input,
        st,
        fcCfg,
        isAtOnlyGroup,
        isAtOnlyForFc,
        explicitAtSelfForRepeat,
        replySegIds,
        findLocalMsgByMessageIdEarly,
    };
}
export async function wakeSocialTurn(runtime, input) {
    const { hasAtAllWithoutExplicitSelf, appendActivity, saveSocialV2State, scheduleWakeV2, evaluateWakeTriggerV2, getSelfDisplayName, isDirectedWakeReason, botLoopGuard, silenceJudge, semanticAux, log, warmIncomingMediaForWake, isClear, getSelfUserId, extendPendingMessageMergeV2, } = runtime;
    const { st, isAtOnlyGroup, kind, event, selfUserId, key, textContent, plainContent, quoteTargetIsSelf, cfg, sender, prep, incoming, ticket, incomingChannel, receivedAt, explicitAtSelfForRepeat, mediaList, allForwardIds, messageRef, } = input;
    if (!st.bootstrapSent && !isAtOnlyGroup) {
        if (kind === 'group' && hasAtAllWithoutExplicitSelf(event?.message, event?.self_id ?? selfUserId)) {
            appendActivity(`${key} [reserved2] 忽略 @全体成员 群公告首次唤醒`);
            return;
        }
        st.bootstrapSent = true;
        saveSocialV2State({ key });
        scheduleWakeV2(key, 'bootstrap');
    }
    else {
        const reason = evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf);
        if (reason) {
            if (!st.bootstrapSent) {
                st.bootstrapSent = true;
                saveSocialV2State({ key });
            }
            const plan = await planIncomingWake({
                key,
                kind,
                reason,
                event,
                cfg,
                sender,
                plainContent,
                recentMessages: st.recentMessages,
                replyTargetUserId: prep?.replyTargetUserId,
                selfName: getSelfDisplayName?.(),
                incoming,
                ticket,
                incomingChannel,
                receivedAt,
                explicitAtSelfForRepeat,
                selfUserId,
                quoteTargetIsSelf,
                mediaList,
                allForwardIds,
            }, { isPrivateSessionKey, isDirectedWakeReason, botLoopGuard, silenceJudge, semanticAux });
            if (plan.action === 'cancel')
                return;
            if (plan.action === 'cooldown') {
                log(`[bot-loop-guard] ${key} 触发多机器人互聊熔断 (${plan.reason}, count=${plan.count})`);
                return;
            }
            if (plan.action === 'silent') {
                const { judge } = plan;
                globalThis.__hakimiDecisionTrace?.record?.({
                    key,
                    category: 'wake',
                    outcome: 'blocked',
                    stage: 'silence_judge',
                    reason: `旁路判官拦截（score=${judge.score}）：${judge.reason}`,
                    detail: plainContent.slice(0, 80),
                    actionHint: {
                        label: '调整发言模式与阈值',
                        view: 'social-v2',
                        targetId: 'section-social-v2',
                    },
                });
                appendActivity(`${key} [silence_judge] 旁路拦截低价值唤醒 (score=${judge.score}, ${judge.reason})`);
                log(`[silence_judge] ${key} 0 Token 拦截唤醒 (${reason}, score=${judge.score}, ${judge.reason})`);
            }
            else {
                if (mediaList.length > 0 && typeof warmIncomingMediaForWake === 'function') {
                    try {
                        warmIncomingMediaForWake(key, messageRef ?? incoming?.seq, mediaList);
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.incoming-command-and-chat-handler:fallback:dispatchIncoming.warmIncomingMediaForWake', cause);
                    }
                }
                if (plan.direct) {
                    scheduleWakeV2(key, reason, null, {
                        msg: incoming,
                        text: event.message[1].data.text.trim(),
                        intakeClear: () => isClear(key) && getSelfUserId() === selfUserId,
                    });
                }
                else {
                    scheduleWakeV2(key, reason);
                }
            }
        }
        else {
            extendPendingMessageMergeV2(key, st);
        }
    }
    appendActivity(`${key} [reserved2] 消息已入未读：${textContent.slice(0, 80)}`);
}
