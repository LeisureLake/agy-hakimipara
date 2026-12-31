import { channelMessage } from '../channel-message.js';
import { notifySessionUnreadAdvancement } from '../v5/session-activity.js';
import { formatOwnerLabel } from './config-and-token-guard.js';
import { truncateText } from '../md-to-plain.js';
import { resolveOnMessagePluginSlash, resolveScopedExtensionCommand } from '../command-hub.js';
// A handled or blocked message stops here. Otherwise the next stage owns the
// one-shot history flush, after it has decided whether to record the user.
function capturePorts({ getSelfUserId, getCurrentMode, getSocialV2State, sanitizeDisplayName, wechatHealth, getSelfDisplayName, extensionManager, redactSensitiveText, recordExtensionHistoryV2, sqliteMemory, ownerContext, recordSentMessagesV2, saveSocialV2State, sendToQQ, appendActivity, log, }) {
    return {
        getSelfUserId,
        getCurrentMode,
        getSocialV2State,
        sanitizeDisplayName,
        wechatHealth,
        getSelfDisplayName,
        extensionManager,
        redactSensitiveText,
        recordExtensionHistoryV2,
        sqliteMemory,
        ownerContext,
        recordSentMessagesV2,
        saveSocialV2State,
        sendToQQ,
        appendActivity,
        log,
    };
}
export function createIncomingExtensions(deps) {
    const ports = capturePorts(deps);
    const { extensionManager } = ports;
    return async function runExtensions({ kind, id, event, cfg, receivedAt, ticket, key, incomingChannel, resolvedAtNames, plainContent, textContent, isOwner, quoteTargetIsSelf, isBuiltinIdiomSlash, isBuiltinVideoSlash, }) {
        const message = {
            ...ports,
            kind,
            id,
            event,
            cfg,
            receivedAt,
            ticket,
            key,
            incomingChannel,
            resolvedAtNames,
            plainContent,
            textContent,
            isOwner,
            quoteTargetIsSelf,
            isBuiltinIdiomSlash,
            isBuiltinVideoSlash,
        };
        const pipeline = createPipeline(message);
        if (extensionManager && !isBuiltinIdiomSlash && !isBuiltinVideoSlash) {
            const tools = createTools(message, pipeline.buildIncomingMentions, extensionManager);
            const dispatch = { ...tools, pipeline, writeExtensionHistory: createHistoryWriter(tools) };
            if (plainContent.startsWith('/'))
                return dispatchSlash(dispatch);
            return dispatchMessage(dispatch, [], null, false);
        }
        return pipeline.result;
    };
}
function createPipeline(message) {
    const { event, getSelfUserId, getCurrentMode, getSocialV2State, key, sanitizeDisplayName, resolvedAtNames, incomingChannel, wechatHealth, cfg, getSelfDisplayName, } = message;
    let deferredExtHistoryWriter = null;
    const flushDeferredExtHistory = () => {
        if (!deferredExtHistoryWriter)
            return;
        const fn = deferredExtHistoryWriter;
        deferredExtHistoryWriter = null;
        fn();
    };
    const buildIncomingMentions = ({ includeSelf = false } = {}) => {
        const list = [];
        let historyNames;
        if (!Array.isArray(event?.message))
            return list;
        const effSelf = String(event?.self_id ?? getSelfUserId?.() ?? '').trim();
        const activeMode = getCurrentMode();
        const stLocal = activeMode === 'reserved2' && typeof getSocialV2State === 'function' ? getSocialV2State(key) : null;
        for (const seg of event.message) {
            if (seg?.type !== 'at')
                continue;
            const qq = String(seg.data?.qq ?? '').trim();
            if (!qq || qq.toLowerCase() === 'all')
                continue;
            const isSelf = qq === effSelf;
            if (!includeSelf && isSelf)
                continue;
            let nm = sanitizeDisplayName(resolvedAtNames?.get(qq) || seg.data?.name || String(seg.data?.text || '').replace(/^@/, '') || '');
            if (!nm && isSelf) {
                const selfNick = incomingChannel === 'wechat'
                    ? wechatHealth?.nickname || cfg.wechat?.selfName || ''
                    : typeof getSelfDisplayName === 'function'
                        ? getSelfDisplayName()
                        : '';
                nm = sanitizeDisplayName(selfNick || '');
            }
            if (!nm && stLocal) {
                historyNames ??= new Map();
                if (historyNames.has(qq)) {
                    nm = historyNames.get(qq);
                }
                else {
                    for (const pool of [stLocal.recentMessages, stLocal.unread]) {
                        const hit = Array.isArray(pool)
                            ? pool.findLast((m) => m && String(m.userId ?? '') === qq && m.sender)
                            : null;
                        if (hit) {
                            nm = sanitizeDisplayName(String(hit.sender));
                            break;
                        }
                    }
                    historyNames.set(qq, nm);
                }
            }
            list.push(includeSelf ? { userId: qq, name: nm, isSelf } : { userId: qq, name: nm });
        }
        return list;
    };
    return {
        buildIncomingMentions,
        result: { flushDeferredExtHistory, buildIncomingMentions },
        defer(writer) {
            deferredExtHistoryWriter = writer;
        },
    };
}
function createTools(message, buildIncomingMentions, extensionManager) {
    const { kind, sanitizeDisplayName, event, key, plainContent, id, isOwner, textContent, redactSensitiveText, quoteTargetIsSelf, receivedAt, } = message;
    const extSenderCard = kind === 'group' ? sanitizeDisplayName(event.sender?.card || '') : '';
    const extSenderNickname = sanitizeDisplayName(event.sender?.nickname || '');
    const extSenderLabel = kind === 'group'
        ? extSenderCard || extSenderNickname || String(event.user_id)
        : extSenderNickname || sanitizeDisplayName(event.sender?.card || '') || '私聊';
    const extCtx = {
        channelMessage: channelMessage(key, plainContent),
        sessionKey: key,
        kind,
        id,
        userId: event.user_id,
        senderName: extSenderLabel,
        senderCard: extSenderCard,
        senderNickname: extSenderNickname,
        mentions: buildIncomingMentions({ includeSelf: true }),
        isOwner,
        text: plainContent,
        rawText: textContent,
    };
    const formatExtActivity = (raw, maxLen = 60) => {
        const text = String(raw ?? '');
        const redacted = typeof redactSensitiveText === 'function' ? redactSensitiveText(text) : text;
        return truncateText(redacted.replace(/\s*\r?\n\s*/g, ' ').trim(), maxLen);
    };
    const buildExtHistoryUserMessage = () => ({
        sender: extSenderLabel,
        userId: event.user_id ?? null,
        text: textContent,
        plain: plainContent,
        quoteTargetIsSelf,
        isOwner,
        messageId: event.message_id ?? event.msg_id ?? null,
        time: receivedAt || Date.now(),
    });
    return {
        ...message,
        extensionManager,
        extCtx,
        extSenderLabel,
        formatExtActivity,
        buildExtHistoryUserMessage,
    };
}
function createHistoryWriter({ getCurrentMode, recordExtensionHistoryV2, key, buildExtHistoryUserMessage, getSocialV2State, cfg, plainContent, sqliteMemory, ownerContext, recordSentMessagesV2, saveSocialV2State, }) {
    const writeExtensionHistory = (replyItems = [], { includeUserMessage = true } = {}) => {
        if (getCurrentMode() !== 'reserved2')
            return;
        if (typeof recordExtensionHistoryV2 === 'function') {
            recordExtensionHistoryV2(key, {
                userMessage: includeUserMessage ? buildExtHistoryUserMessage() : null,
                replies: replyItems,
            });
            return;
        }
        if (typeof getSocialV2State !== 'function')
            return;
        const stHist = getSocialV2State(key);
        if (!stHist || !Array.isArray(stHist.recentMessages))
            return;
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        if (includeUserMessage && plainContent) {
            const um = buildExtHistoryUserMessage();
            const nextSeq = (stHist.lastUnreadSeq || 0) + 1;
            stHist.lastUnreadSeq = nextSeq;
            notifySessionUnreadAdvancement(stHist);
            if (Array.isArray(stHist.unread) && stHist.unread.length === 0) {
                stHist.lastReadThroughSeq = Math.max(Number(stHist.lastReadThroughSeq) || 0, nextSeq);
            }
            stHist.recentMessages.push({
                seq: nextSeq,
                ...(um.messageId != null && String(um.messageId) !== '' ? { messageId: String(um.messageId) } : {}),
                sender: um.sender,
                userId: um.userId != null ? String(um.userId) : null,
                text: truncateText(String(um.text || um.plain), 200),
                plain: truncateText(String(um.plain), 200),
                tail: truncateText(String(um.plain), 200),
                quoteTargetIsSelf: Boolean(um.quoteTargetIsSelf),
                isOwner: Boolean(um.isOwner),
                ownerLabel: formatOwnerLabel(cfg, { key, userId: um.userId, isOwner: Boolean(um.isOwner) }),
                isSelf: false,
                media: [],
                hasMedia: false,
                forwardIds: [],
                hasForward: false,
                time: um.time,
            });
            if (stHist.recentMessages.length > recentLimit) {
                stHist.recentMessages.splice(0, stHist.recentMessages.length - recentLimit);
            }
            if (sqliteMemory &&
                typeof sqliteMemory.recordEvent === 'function' &&
                cfg.socialV2?.memoryV2?.enabled !== false &&
                !ownerContext?.isTargetKey?.(key)) {
                const gm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(String(key || ''));
                sqliteMemory.recordEvent({
                    scope: key,
                    groupId: gm?.[1] ?? '',
                    userId: um.userId != null ? String(um.userId) : '',
                    nickname: um.sender && um.sender !== '私聊' ? um.sender : '',
                    text: truncateText(String(um.plain || um.text), 200),
                    isSelf: false,
                    isDirectToBot: Boolean(um.quoteTargetIsSelf),
                    habitEvidence: false,
                    ts: um.time,
                });
            }
        }
        const summaries = replyItems
            .map((item) => truncateText(String(item?.historySummary || item?.reply || '').trim(), 200))
            .filter(Boolean);
        if (summaries.length > 0 && typeof recordSentMessagesV2 === 'function') {
            recordSentMessagesV2(key, summaries);
        }
        saveSocialV2State?.({ key });
    };
    return writeExtensionHistory;
}
async function dispatchSlash(input) {
    const { plainContent, extensionManager, extCtx, ticket, sendToQQ, key, writeExtensionHistory, formatExtActivity, appendActivity, extSenderLabel, } = input;
    async function deliver(result) {
        const checkCurrentTarget = result.checkCurrentTarget;
        if (checkCurrentTarget && !checkCurrentTarget())
            return;
        if (result.image && checkCurrentTarget) {
            await sendToQQ(key, '', { checkCurrentTarget, segments: [{ type: 'image', data: { file: result.image } }] });
        }
        else if (result.face !== undefined && checkCurrentTarget) {
            await sendToQQ(key, '', { checkCurrentTarget, segments: [{ type: 'face', data: { id: result.face } }] });
        }
        else if (result.reply) {
            if (checkCurrentTarget)
                await sendToQQ(key, result.reply, { checkCurrentTarget });
            else
                await sendToQQ(key, result.reply);
        }
    }
    const scopedExt = resolveScopedExtensionCommand(plainContent, extensionManager);
    if (scopedExt && typeof extensionManager.runCommand === 'function') {
        const scopedRes = await extensionManager.runCommand(scopedExt.innerCommand, extCtx, {
            replySource: ticket.replySource,
            admitEpoch: ticket.admitEpoch,
            extensionId: scopedExt.extensionId,
        });
        if (scopedRes?.handled) {
            await deliver(scopedRes);
            if (scopedRes.recordToHistory === true) {
                writeExtensionHistory([
                    {
                        extensionId: scopedRes.extensionId || scopedExt.extensionId,
                        reply: scopedRes.reply,
                        historySummary: scopedRes.historySummary,
                    },
                ], { includeUserMessage: scopedRes.recordUserMessage !== false });
            }
            const scopedSummary = formatExtActivity(scopedRes.historySummary || scopedRes.reply, 60);
            appendActivity?.(`${key} [ext:${scopedRes.extensionId || scopedExt.extensionId}] 定向消歧指令：${formatExtActivity(plainContent, 60)}${scopedSummary ? ` -> ${scopedSummary}` : ''}`);
            return;
        }
    }
    const cmdRes = await extensionManager.runCommand(plainContent, extCtx, {
        replySource: ticket.replySource,
        admitEpoch: ticket.admitEpoch,
    });
    if (cmdRes?.handled) {
        await deliver(cmdRes);
        if (cmdRes.recordToHistory === true) {
            writeExtensionHistory([
                {
                    extensionId: cmdRes.extensionId,
                    reply: cmdRes.reply,
                    historySummary: cmdRes.historySummary,
                },
            ], { includeUserMessage: cmdRes.recordUserMessage !== false });
        }
        const cmdSummary = formatExtActivity(cmdRes.historySummary || cmdRes.reply, 60);
        appendActivity?.(`${key} [ext:${cmdRes.extensionId || 'cmd'}] ${extSenderLabel}：${formatExtActivity(plainContent, 60)}${cmdSummary ? ` -> ${cmdSummary}` : ''}`);
        return;
    }
    return dispatchTargeted(input);
}
async function dispatchTargeted(input) {
    const { plainContent, extensionManager, sendToQQ, key, extCtx, ticket, writeExtensionHistory, formatExtActivity, appendActivity, } = input;
    let targetedExcludedPluginIds = null;
    let incomingObserved = false;
    const deferredTargetedHistoryRecords = [];
    const onMsgSlash = resolveOnMessagePluginSlash(plainContent, extensionManager);
    if (onMsgSlash?.mode === 'ambiguous') {
        await sendToQQ(key, onMsgSlash.reply);
        return;
    }
    if (onMsgSlash?.extensionId && onMsgSlash.rewrittenText) {
        targetedExcludedPluginIds = [onMsgSlash.extensionId];
        if (typeof extensionManager.observeIncomingMessage === 'function') {
            await extensionManager.observeIncomingMessage(extCtx, {
                replySource: ticket.replySource,
                admitEpoch: ticket.admitEpoch,
            });
            incomingObserved = true;
        }
        const targetedCtx = {
            ...extCtx,
            text: onMsgSlash.rewrittenText,
            channelMessage: channelMessage(key, onMsgSlash.rewrittenText),
        };
        const targetedHook = await extensionManager.runHook('onMessage', targetedCtx, {
            onlyPluginIds: [onMsgSlash.extensionId],
            skipObservers: true,
            skipIncomingSubscription: true,
            replySource: ticket.replySource,
            admitEpoch: ticket.admitEpoch,
        });
        const targetedFallbackHistory = [];
        const targetedReplied = [];
        if (Array.isArray(targetedHook?.replies)) {
            for (const r of targetedHook.replies) {
                if (r?.reply) {
                    await sendToQQ(key, r.reply);
                    targetedReplied.push(r);
                }
                if (r?.recordToHistory === true) {
                    targetedFallbackHistory.push({
                        extensionId: r.extensionId || onMsgSlash.extensionId,
                        reply: r.reply,
                        historySummary: r.historySummary,
                        ...(r.recordUserMessage === false ? { recordUserMessage: false } : {}),
                    });
                }
            }
        }
        const isTargetedBlocked = Boolean(targetedHook?.blocked || targetedHook?.block);
        const effectiveTargetedHistory = Array.isArray(targetedHook?.historyRecords) && targetedHook.historyRecords.length > 0
            ? targetedHook.historyRecords
            : targetedFallbackHistory;
        if (isTargetedBlocked) {
            if (effectiveTargetedHistory.length > 0) {
                const wantUserMsg = effectiveTargetedHistory.some((r) => r?.recordUserMessage !== false);
                writeExtensionHistory(effectiveTargetedHistory, { includeUserMessage: wantUserMsg });
            }
            const targetedSummary = formatExtActivity(targetedReplied
                .map((r) => r.historySummary || r.reply)
                .filter(Boolean)
                .join(' / '), 60);
            appendActivity?.(`${key} [ext:${onMsgSlash.extensionId}] 统一斜杠转 onMessage：${formatExtActivity(plainContent, 60)}${targetedSummary ? ` -> ${targetedSummary}` : ''}`);
            return;
        }
        if (effectiveTargetedHistory.length > 0) {
            deferredTargetedHistoryRecords.push(...effectiveTargetedHistory);
        }
    }
    return dispatchMessage(input, deferredTargetedHistoryRecords, targetedExcludedPluginIds, incomingObserved);
}
async function dispatchMessage(input, deferredTargetedHistoryRecords, targetedExcludedPluginIds, incomingObserved) {
    const { pipeline, extensionManager, extCtx, ticket, sendToQQ, key, writeExtensionHistory, formatExtActivity, appendActivity, extSenderLabel, plainContent, log, } = input;
    const msgHook = await extensionManager.runHook('onMessage', extCtx, {
        ...(targetedExcludedPluginIds ? { excludePluginIds: targetedExcludedPluginIds } : {}),
        ...(incomingObserved ? { skipObservers: true, skipIncomingSubscription: true } : {}),
        replySource: ticket.replySource,
        admitEpoch: ticket.admitEpoch,
    });
    const fallbackHistoryRecords = [];
    const repliedEntries = [];
    if (Array.isArray(msgHook?.replies)) {
        for (const r of msgHook.replies) {
            if (r?.reply) {
                await sendToQQ(key, r.reply);
                repliedEntries.push(r);
            }
            if (r?.recordToHistory === true) {
                fallbackHistoryRecords.push({
                    extensionId: r.extensionId,
                    reply: r.reply,
                    historySummary: r.historySummary,
                    ...(r.recordUserMessage === false ? { recordUserMessage: false } : {}),
                });
            }
        }
    }
    const isBlockedByExt = Boolean(msgHook?.blocked || msgHook?.block);
    const effectiveHistoryRecords = [
        ...deferredTargetedHistoryRecords,
        ...(Array.isArray(msgHook?.historyRecords) && msgHook.historyRecords.length > 0
            ? msgHook.historyRecords
            : fallbackHistoryRecords),
    ];
    if (effectiveHistoryRecords.length > 0) {
        if (isBlockedByExt) {
            const wantUserMsg = effectiveHistoryRecords.some((r) => r?.recordUserMessage !== false);
            writeExtensionHistory(effectiveHistoryRecords, { includeUserMessage: wantUserMsg });
        }
        else {
            pipeline.defer(() => writeExtensionHistory(effectiveHistoryRecords, { includeUserMessage: false }));
        }
    }
    if (isBlockedByExt || repliedEntries.length > 0 || effectiveHistoryRecords.length > 0) {
        const extIds = [
            ...new Set([...repliedEntries, ...effectiveHistoryRecords]
                .map((r) => String(r?.extensionId || '').trim())
                .filter(Boolean)),
        ];
        const extTag = extIds.length > 0 ? extIds.join(',') : 'hook';
        const replySummary = formatExtActivity(effectiveHistoryRecords[0]?.historySummary ||
            effectiveHistoryRecords[0]?.reply ||
            repliedEntries[0]?.historySummary ||
            repliedEntries[0]?.reply ||
            (isBlockedByExt ? '已拦截' : ''), 60);
        appendActivity?.(`${key} [ext:${extTag}] ${extSenderLabel}：${formatExtActivity(plainContent, 60)}${replySummary ? ` -> ${replySummary}` : ''}`);
    }
    if (isBlockedByExt) {
        log(`[extensions] 消息已被扩展钩子拦截 ${key}`);
        return;
    }
    return pipeline.result;
}
