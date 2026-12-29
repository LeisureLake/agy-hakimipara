import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { normalizeRepeatChainConfig } from '../group-enhancements.js';
import { handleTrpgCommand } from '../trpg-dice.js';
import { primaryWechatSelfName } from '../whale/parity-helpers.js';
import { advance } from './whale-input.js';
export function addLogLine(logs, session, line) {
    if ('appendLine' in logs && typeof logs.appendLine === 'function') {
        logs.appendLine(session, line);
        return;
    }
    logs.recordLine(session, {
        sender: line.senderName,
        userId: line.userId,
        text: line.text,
        isBot: line.isSelf,
    });
}
export function routeDiceCommand(services, turn) {
    const { trpgStore, recordConversationHistory, enqueueAsyncTextMessage, runtimeState, rememberMsgId } = services;
    const { body, sessionKey, effectiveBuiltinText, senderName, senderNumId, effectiveText, cfg, isOwnerSpeaker, isGroup, groupNumId, senderUpsert, msgId, } = turn;
    // ── 微信 4.x 0-Token 海豹（SealDice）跑团指令与短局桌游双端同权路由 ─────────
    const explicitAtSelf = Boolean(body.at_me === true || body.atMe === true);
    if (trpgStore?.logs?.getActiveLog?.(sessionKey) && !/^[.。]\s*log\b/i.test(effectiveBuiltinText)) {
        try {
            addLogLine(trpgStore.logs, sessionKey, {
                senderName,
                userId: String(senderNumId),
                text: effectiveText,
                isSelf: false,
            });
        }
        catch (error) {
            recordOperationFailure('whale', 'recordInbound', error);
        }
    }
    if (trpgStore &&
        (effectiveBuiltinText.startsWith('.') ||
            effectiveBuiltinText.startsWith('。') ||
            (explicitAtSelf && /[.。]/.test(effectiveBuiltinText)))) {
        const trpgRes = handleTrpgCommand({
            text: effectiveBuiltinText,
            sessionKey,
            userId: String(senderNumId),
            senderName,
            store: trpgStore,
            config: cfg.socialV2?.trpg,
            explicitAtSelf,
            isOwner: isOwnerSpeaker,
        });
        if (trpgRes?.handled) {
            recordConversationHistory({
                sessionKey,
                isGroup,
                groupNumId,
                senderNumId,
                senderName,
                text: effectiveText,
                isOwner: isOwnerSpeaker,
                isDirectToBot: true,
                isSelf: false,
            });
            if (trpgRes.privateReply && isGroup) {
                try {
                    enqueueAsyncTextMessage({ target: senderUpsert.record, text: trpgRes.privateReply });
                }
                catch (error) {
                    recordOperationFailure('whale', 'sendPrivateGameReply', error);
                }
            }
            const pubText = String(!isGroup && trpgRes.privateReply ? trpgRes.privateReply : trpgRes.publicReply || '').trim();
            if (pubText) {
                recordConversationHistory({
                    sessionKey,
                    isGroup,
                    groupNumId,
                    senderNumId: 'self',
                    senderName: primaryWechatSelfName(cfg.wechat?.selfName) || '我',
                    text: pubText,
                    isOwner: false,
                    isDirectToBot: false,
                    isSelf: true,
                });
                if (trpgStore?.logs?.getActiveLog?.(sessionKey) && !/^[.。]\s*log\b/i.test(effectiveBuiltinText)) {
                    try {
                        addLogLine(trpgStore.logs, sessionKey, {
                            senderName: primaryWechatSelfName(cfg.wechat?.selfName) || '骰娘',
                            userId: 'self',
                            text: pubText,
                            isSelf: true,
                        });
                    }
                    catch (error) {
                        recordOperationFailure('whale', 'recordGameReply', error);
                    }
                }
                runtimeState.totalReplied += 1;
            }
            if (msgId)
                rememberMsgId(msgId);
            return {
                status: 200,
                payload: {
                    ok: true,
                    action: pubText ? 'reply' : 'ignore',
                    reply: pubText,
                    bubbles: pubText ? [pubText] : [],
                    commandType: 'trpg',
                },
            };
        }
    }
    return advance(Object.assign(turn, { explicitAtSelf }));
}
export function routeTabletopCommand(services, turn) {
    const { trpgStore, getDshReady, enqueueAsyncTextMessage, rememberMsgId, runtimeState, recordConversationHistory, } = services;
    const { effectiveBuiltinText, sessionKey, isGroup, senderNumId, senderName, isOwnerSpeaker, cfg, msgId, groupNumId, effectiveText, extInbound, } = turn;
    let tabletopAiDirective = '';
    if (trpgStore?.tabletop) {
        const senderId = String(senderNumId);
        const ttRes = trpgStore.tabletop.handleIncomingMessage({
            text: effectiveBuiltinText,
            sessionKey,
            kind: isGroup ? 'group' : 'private',
            userId: senderId,
            senderName,
            isOwner: isOwnerSpeaker,
            ...(cfg.socialV2?.tabletop ? { config: cfg.socialV2.tabletop } : {}),
            aiHostAvailable: Boolean(getDshReady() && cfg.socialV2?.tabletop?.aiHost !== false),
        });
        if (ttRes?.handled) {
            if (Array.isArray(ttRes.privateReplies) && ttRes.privateReplies.length > 0) {
                for (const pr of ttRes.privateReplies) {
                    if (!pr?.userId || !pr?.text)
                        continue;
                    if (!isGroup &&
                        String(pr.userId) === senderId &&
                        ttRes.targetSessionKey &&
                        ttRes.targetSessionKey !== sessionKey) {
                        continue;
                    }
                    try {
                        enqueueAsyncTextMessage({
                            target: `wechat:private:${pr.userId}`,
                            text: pr.text,
                        });
                    }
                    catch (error) {
                        recordOperationFailure('whale', 'sendTabletopPrivate', error);
                    }
                }
            }
            if (ttRes.targetSessionKey && ttRes.targetSessionKey !== sessionKey && ttRes.publicReply) {
                try {
                    enqueueAsyncTextMessage({
                        target: ttRes.targetSessionKey,
                        text: ttRes.publicReply,
                    });
                }
                catch (error) {
                    recordOperationFailure('whale', 'sendTabletopPublic', error);
                }
                const dmAck = Array.isArray(ttRes.privateReplies)
                    ? ttRes.privateReplies.find((p) => String(p?.userId) === senderId)?.text || ''
                    : '';
                if (msgId)
                    rememberMsgId(msgId);
                if (dmAck)
                    runtimeState.totalReplied += 1;
                return {
                    status: 200,
                    payload: {
                        ok: true,
                        action: dmAck ? 'reply' : 'ignore',
                        reply: dmAck,
                        bubbles: dmAck ? [dmAck] : [],
                        commandType: 'tabletop',
                    },
                };
            }
            if (ttRes.aiHostDirective) {
                tabletopAiDirective = String(ttRes.aiHostDirective);
            }
            else {
                recordConversationHistory({
                    sessionKey,
                    isGroup,
                    groupNumId,
                    senderNumId,
                    senderName,
                    text: effectiveText,
                    isOwner: isOwnerSpeaker,
                    isDirectToBot: true,
                    isSelf: false,
                });
                const pubText = String(ttRes.publicReply || '').trim();
                if (pubText) {
                    recordConversationHistory({
                        sessionKey,
                        isGroup,
                        groupNumId,
                        senderNumId: 'self',
                        senderName: primaryWechatSelfName(cfg.wechat?.selfName) || '我',
                        text: pubText,
                        isOwner: false,
                        isDirectToBot: false,
                        isSelf: true,
                    });
                    runtimeState.totalReplied += 1;
                }
                if (msgId)
                    rememberMsgId(msgId);
                return {
                    status: 200,
                    payload: {
                        ok: true,
                        action: pubText ? 'reply' : 'ignore',
                        reply: pubText,
                        bubbles: pubText ? [pubText] : [],
                        commandType: 'tabletop',
                    },
                };
            }
        }
    }
    if (extInbound.rewrittenBuiltinSlash && !tabletopAiDirective && !isOwnerSpeaker) {
        if (msgId)
            rememberMsgId(msgId);
        return {
            status: 200,
            payload: {
                ok: true,
                action: 'ignore',
                reply: '',
                bubbles: [],
                reason: 'non_owner_slash_ignored',
            },
        };
    }
    return advance(Object.assign(turn, { tabletopAiDirective }));
}
export function tryGroupRepeat(services, turn) {
    const { resolveSessionWakeOverride, repeatChain, rememberMsgId, recordConversationHistory, runtimeState, appendActivity, log, } = services;
    const { cfg, sessionKey, wCfg, inboundImages, inboundRich, effectiveText, msgId, senderNumId, rawSenderId, senderName, isGroup, groupNumId, isOwnerSpeaker, displaySelfName, } = turn;
    const rcCfg = normalizeRepeatChainConfig(cfg.socialV2?.repeatChain);
    const sessionWakeOv = typeof resolveSessionWakeOverride === 'function' ? resolveSessionWakeOverride(sessionKey) : null;
    const isWechatMutedOrSilent = sessionWakeOv?.preset === 'muted' || sessionWakeOv?.preset === 'silent';
    const isWechatAtOnly = (wCfg.groupRequireAt !== false && !(wCfg.freeChatChance > 0)) || sessionWakeOv?.preset === 'at_only';
    if (repeatChain && rcCfg.enabled && !isWechatMutedOrSilent && (!isWechatAtOnly || rcCfg.allowInAtOnly)) {
        const hasInboundMedia = inboundImages.length > 0 ||
            (Array.isArray(inboundRich?.mediaItems) && inboundRich.mediaItems.length > 0);
        const repeatSampleText = hasInboundMedia ? '' : effectiveText;
        if (msgId)
            rememberMsgId(msgId);
        const hit = repeatChain.observe(sessionKey, String(senderNumId || rawSenderId || senderName || '').trim(), repeatSampleText, rcCfg, Date.now());
        if (hit?.shouldRepeat && hit.text) {
            recordConversationHistory({
                sessionKey,
                isGroup,
                groupNumId,
                senderNumId,
                senderName,
                text: effectiveText,
                isOwner: isOwnerSpeaker,
                isDirectToBot: false,
                isSelf: false,
            });
            recordConversationHistory({
                sessionKey,
                isGroup,
                groupNumId,
                senderNumId: 'self',
                senderName: displaySelfName,
                text: hit.text,
                isOwner: false,
                isDirectToBot: false,
                isSelf: true,
            });
            runtimeState.totalReplied += 1;
            if (msgId)
                rememberMsgId(msgId);
            appendActivity(`${sessionKey} [repeat_chain] 微信群 0 Token 跟风复读：${hit.text}`);
            log(`[repeat_chain] ${sessionKey} 微信群触发 0 Token 跟风复读: ${hit.text}`);
            return {
                status: 200,
                payload: {
                    ok: true,
                    action: 'reply',
                    reply: hit.text,
                    bubbles: [hit.text],
                    commandType: 'repeat_chain',
                },
            };
        }
    }
    return null;
}
export async function checkGroupSilence(services, turn) {
    const { silenceJudge, getCfg, semanticAux, recordConversationHistory, rememberMsgId } = services;
    const { wCfg, isFollowup, sessionKey, effectiveText, isGroup, groupNumId, senderNumId, senderName, isOwnerSpeaker, msgId, } = turn;
    let ignoreReason = '';
    if (wCfg.groupRequireAt !== false && !isFollowup) {
        if (!(wCfg.freeChatChance > 0 && Math.random() < wCfg.freeChatChance)) {
            ignoreReason = 'group_require_at';
        }
    }
    if (!ignoreReason && silenceJudge) {
        const liveCfg = typeof getCfg === 'function' ? getCfg() : {};
        const sjDriver = liveCfg?.socialV2?.silenceJudge?.judgeDriver || 'hybrid';
        const useLlmSj = Boolean(sjDriver !== 'rule-only' &&
            liveCfg?.semanticAux?.enabled &&
            (liveCfg?.semanticAux?.llmSilenceJudgeEnabled || sjDriver === 'llm-all') &&
            typeof semanticAux?.judgeSilenceWithLlm === 'function');
        const sj = typeof silenceJudge.evaluateAsync === 'function'
            ? await silenceJudge.evaluateAsync({
                backgroundShadow: true,
                key: sessionKey,
                reason: 'wechat_free_chat',
                text: effectiveText,
                isDirect: false,
                llmJudge: useLlmSj && semanticAux
                    ? (args) => semanticAux.judgeSilenceWithLlm({
                        ...args,
                        recentMessages: args.recentMessages.map((m) => ({
                            ...m,
                            userId: m.userId ?? '',
                        })),
                    })
                    : null,
            })
            : silenceJudge.evaluate?.({
                key: sessionKey,
                reason: 'wechat_free_chat',
                text: effectiveText,
                isDirect: false,
            });
        if (sj?.blocked || (sj && 'shouldSilence' in sj && sj.shouldSilence)) {
            ignoreReason = 'silence_judge';
        }
    }
    if (ignoreReason) {
        recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId,
            senderName,
            text: effectiveText,
            isOwner: isOwnerSpeaker,
            isDirectToBot: false,
            isSelf: false,
        });
        if (msgId)
            rememberMsgId(msgId);
        return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: ignoreReason },
        };
    }
    return null;
}
