import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { buildFactCheckDirective, detectFactCheckTrigger, isDebunkVerdict } from '../fact-check.js';
import { openPolicy } from '../v5/plugin-services.js';
import { withTimeout as withActionTimeout } from '../v5/extension-definition.js';
async function collectEvidence(runtime, input) {
    const { MAX_MEDIA_COUNT, factCheckAutoCooldown, resolveReplyInfo, withTimeout } = runtime;
    const { textContent, mediaList, allForwardIds, quotedMetaList, replySegIds, effectiveBuiltinText, key, isAtOnlyForFc, fcCfg, explicitAtSelfForRepeat, kind, id, event, incomingChannel, } = input;
    const extractStableMediaKeys = (items) => Array.isArray(items)
        ? [
            ...new Set(items
                .map((m) => {
                const rawFile = String(m?.file || m?.fileId || '').trim();
                if (rawFile && !/^base64:\/\//i.test(rawFile)) {
                    return path.basename(rawFile.split('?')[0]);
                }
                return '';
            })
                .filter((s) => s.length >= 6)),
        ]
        : [];
    let effFcTextContent = textContent;
    let effFcMediaList = Array.isArray(mediaList) ? [...mediaList] : [];
    let effFcForwardIds = [...allForwardIds];
    let resolvedQuoteMeta = quotedMetaList[0] || null;
    const localQuotedMsg = replySegIds.length > 0 ? input.findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
    if (replySegIds.length > 0 && localQuotedMsg) {
        if (!effFcMediaList.length && Array.isArray(localQuotedMsg.media) && localQuotedMsg.media.length) {
            effFcMediaList = [...localQuotedMsg.media].slice(0, MAX_MEDIA_COUNT);
        }
        if (Array.isArray(localQuotedMsg.forwardIds) && localQuotedMsg.forwardIds.length) {
            effFcForwardIds = [...new Set([...effFcForwardIds, ...localQuotedMsg.forwardIds])];
        }
    }
    // 先探测是否命中求真；若用户引用了更早历史消息且 280ms 入站预算内超时未取到引用详情，在主动求真分支放宽至 1800ms 二次补取
    const detect = () => detectFactCheckTrigger({
        plainContent: effectiveBuiltinText,
        textContent: effFcTextContent,
        hasForward: effFcForwardIds.length > 0,
        hasMedia: effFcMediaList.length > 0,
        mediaKeys: extractStableMediaKeys(effFcMediaList),
        sessionKey: key,
        config: isAtOnlyForFc ? { ...fcCfg, autoSniff: false } : fcCfg,
        atOnly: isAtOnlyForFc,
        explicitAtBot: explicitAtSelfForRepeat,
        now: Date.now(),
        lastAutoAt: factCheckAutoCooldown.get(key) || 0,
    });
    let fcTrigger = detect();
    if (fcTrigger.triggered &&
        fcTrigger.mode === 'manual' &&
        replySegIds.length > 0 &&
        !resolvedQuoteMeta &&
        !localQuotedMsg &&
        typeof resolveReplyInfo === 'function') {
        try {
            const lateInfo = await withTimeout(resolveReplyInfo(kind, id, replySegIds[0], event.self_id, incomingChannel), 1800, 'factCheckQuoteFallback');
            if (lateInfo && typeof lateInfo === 'object') {
                resolvedQuoteMeta = {
                    messageId: replySegIds[0],
                    seq: null,
                    sender: String(lateInfo.sender || ''),
                    text: String(lateInfo.text || ''),
                    userId: lateInfo.userId ?? null,
                    forwardIds: Array.isArray(lateInfo.forwardIds) ? [...lateInfo.forwardIds] : [],
                    media: Array.isArray(lateInfo.media) ? [...lateInfo.media] : [],
                };
                if (resolvedQuoteMeta.media.length && !effFcMediaList.length) {
                    effFcMediaList = resolvedQuoteMeta.media.slice(0, MAX_MEDIA_COUNT);
                }
                if (resolvedQuoteMeta.forwardIds.length) {
                    effFcForwardIds = [...new Set([...effFcForwardIds, ...resolvedQuoteMeta.forwardIds])];
                }
                if (effFcTextContent.includes('[引用消息]') && (resolvedQuoteMeta.sender || resolvedQuoteMeta.text)) {
                    const qParts = [resolvedQuoteMeta.sender, resolvedQuoteMeta.text].filter(Boolean);
                    effFcTextContent = effFcTextContent.replace('[引用消息]', `[引用 ${qParts.join('：')}]`);
                }
                fcTrigger = detect();
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.incoming-command-and-chat-handler:fallback:dispatchIncoming.withTimeout', cause);
        }
    }
    return {
        ...input,
        effFcTextContent,
        effFcMediaList,
        effFcForwardIds,
        resolvedQuoteMeta,
        localQuotedMsg,
        fcTrigger,
    };
}
// Consumed turns stop here. Only unresolved messages proceed to repeat and wake handling.
export async function routeFactCheck(runtime, state) {
    const input = await collectEvidence(runtime, state);
    const { messageMediaStore, factCheckStore, appendActivity, readThroughSeqV2, sendToQQ, lastSendSucceeded, recordSentMessagesV2, acknowledgeMessagesV2, saveSocialV2State, log, } = runtime;
    const { fcTrigger, replySegIds, incoming, effFcTextContent, effFcMediaList, key, messageRef, localQuotedMsg, effFcForwardIds, fcCfg, st } = input;
    if (fcTrigger.triggered) {
        // 若引用解析或二次补取拿到了被引用图片/转发，同步写回当前入库消息与 messageMediaStore，确保快照预缓存与 qq_get_message_images 均可直接读取
        if (replySegIds.length > 0) {
            if (incoming && effFcTextContent !== incoming.text) {
                incoming.text = effFcTextContent;
            }
            if (effFcMediaList.length > 0) {
                if (incoming && (!Array.isArray(incoming.media) || incoming.media.length === 0)) {
                    incoming.media = [...effFcMediaList];
                    incoming.hasMedia = true;
                }
                let mediaByRef = messageMediaStore.get(key);
                if (!mediaByRef) {
                    mediaByRef = new Map();
                    messageMediaStore.set(key, mediaByRef);
                }
                for (const refKey of [
                    messageRef,
                    incoming?.seq != null ? String(incoming.seq) : '',
                    replySegIds[0],
                    localQuotedMsg?.seq != null ? String(localQuotedMsg.seq) : '',
                ].filter(Boolean)) {
                    if (!mediaByRef.has(refKey))
                        mediaByRef.set(refKey, effFcMediaList);
                }
            }
            if (effFcForwardIds.length > 0 && incoming && (!Array.isArray(incoming.forwardIds) || incoming.forwardIds.length === 0)) {
                incoming.forwardIds = [...effFcForwardIds];
                incoming.hasForward = true;
            }
        }
        const cachedFc = fcTrigger.fingerprint && factCheckStore ? factCheckStore.lookupCache(fcTrigger.fingerprint, fcCfg.cacheHours) : null;
        if (cachedFc) {
            if (fcTrigger.mode === 'auto' && !isDebunkVerdict(cachedFc.verdict)) {
                appendActivity(`${key} [fact_check] 命中历史真/未定论缓存（自动模式静默跳过）`);
            }
            else {
                // The v4.9.10 Astra #9 regression executes this cache-hit branch in isolation.
                const snapSeq = readThroughSeqV2(st);
                let sentOk = false;
                try {
                    sentOk = Boolean(await sendToQQ(key, cachedFc.reply, { ai: false }));
                }
                catch {
                    sentOk = false;
                }
                if (sentOk && lastSendSucceeded(key)) {
                    recordSentMessagesV2(key, [cachedFc.reply]);
                    acknowledgeMessagesV2(st, snapSeq);
                    saveSocialV2State({ key });
                    appendActivity(`${key} [fact_check] 命中 24h 缓存，0 Token 秒回辟谣卡`);
                    log(`[fact_check] ${key} 命中 24h 缓存 (${fcTrigger.mode})，0 Token 秒回`);
                }
                else {
                    appendActivity(`${key} [fact_check] 24h 缓存辟谣卡发送失败，保留未读水位`);
                    log(`[fact_check] ${key} 24h 缓存辟谣卡发送失败，未推进已读水位`);
                }
                return;
            }
        }
        else {
            return routeUncached(runtime, state, input);
        }
    }
    return state;
}
// Only the known carrier signals can be delegated. Any new, unknown or risk
// signal must stay on the host's original fact-check path.
const carrierSignals = new Set(['合并转发', '分享/新闻载体', '长文本消息', '带图消息']);
function carrierFlags(input) {
    const signals = input.fcTrigger.matchedSignals;
    if (input.fcTrigger.mode !== 'auto' || input.incomingChannel !== 'qq' || input.kind !== 'group' ||
        input.explicitAtSelfForRepeat || input.replySegIds.length || !signals?.length ||
        !signals.every(signal => carrierSignals.has(signal)))
        return null;
    return {
        forward: signals.includes('合并转发'),
        media: signals.includes('带图消息'),
        share: signals.includes('分享/新闻载体'),
        long: signals.includes('长文本消息'),
    };
}
async function routeUncached(runtime, state, input) {
    const flags = carrierFlags(input);
    const stale = () => input.ticket?.recalled || input.incoming?.recalled || input.socialV2?.paused;
    if (stale())
        return;
    if (flags && runtime.extensionManager) {
        try {
            const policy = await openPolicy(runtime.extensionManager, 'fact-check-policy');
            if (stale())
                return;
            if (policy) {
                const decision = await withActionTimeout(policy.call('decide', flags), 600, 'fact-check-policy');
                if (stale())
                    return;
                if (policy.current() && decision?.action === 'normal-chat' && Object.keys(decision).length === 1)
                    return state;
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5-incoming-facts:fact-check-policy', cause);
        }
    }
    if (!stale())
        queueFactCheck(runtime, input);
}
function queueFactCheck(runtime, input) {
    const { pendingFactCheckByKey, pendingFactCheckPrevCooldown, factCheckAutoCooldown, saveSocialV2State, scheduleWakeV2, appendActivity } = runtime;
    const { replySegIds, effFcMediaList, effFcForwardIds, localQuotedMsg, messageRef, resolvedQuoteMeta, incoming, st, fcTrigger, sender, key, plainContent, } = input;
    const hasExplicitQuote = replySegIds.length > 0;
    const selfCarriesPayload = effFcMediaList.length > 0 || effFcForwardIds.length > 0;
    let targetForwardIds = [];
    let targetHasMedia = false;
    let quotedTarget = null;
    let targetMessageRefs = [];
    if (hasExplicitQuote) {
        const qId = replySegIds[0];
        targetForwardIds = [...effFcForwardIds];
        targetHasMedia = effFcMediaList.length > 0 || Boolean(localQuotedMsg?.hasMedia);
        const imgMsgId = effFcMediaList.length > 0 && messageRef ? messageRef : String(localQuotedMsg?.messageId || qId);
        quotedTarget = {
            messageId: qId,
            seq: localQuotedMsg?.seq ?? resolvedQuoteMeta?.seq ?? null,
            imageMessageId: targetHasMedia ? imgMsgId : '',
            sender: String(resolvedQuoteMeta?.sender || localQuotedMsg?.sender || ''),
            preview: String(resolvedQuoteMeta?.text || localQuotedMsg?.plain || localQuotedMsg?.text || '')
                .replace(/\s*\[画面:[^\]]*\]/g, '')
                .trim()
                .slice(0, 120),
            hasMedia: targetHasMedia,
            forwardIds: targetForwardIds,
        };
        targetMessageRefs = [
            ...new Set([messageRef, incoming?.seq != null ? String(incoming.seq) : '', qId, localQuotedMsg?.seq != null ? String(localQuotedMsg.seq) : ''].filter(Boolean)),
        ];
    }
    else if (selfCarriesPayload) {
        targetForwardIds = [...effFcForwardIds];
        targetHasMedia = effFcMediaList.length > 0;
        targetMessageRefs = [...new Set([messageRef, incoming?.seq != null ? String(incoming.seq) : ''].filter(Boolean))];
    }
    else {
        const priorUnread = (Array.isArray(st.unread) ? st.unread : []).filter((m) => m && !m.isSelf && m !== incoming).slice(-3);
        const latestPayloadMsg = [...priorUnread]
            .reverse()
            .find((m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0) || (Array.isArray(m?.forwardIds) && m.forwardIds.length > 0));
        if (latestPayloadMsg) {
            targetForwardIds = Array.isArray(latestPayloadMsg.forwardIds) ? [...latestPayloadMsg.forwardIds] : [];
            targetHasMedia = Boolean(latestPayloadMsg.hasMedia || (Array.isArray(latestPayloadMsg.media) && latestPayloadMsg.media.length > 0));
            targetMessageRefs = [
                ...new Set([
                    latestPayloadMsg.messageId != null ? String(latestPayloadMsg.messageId) : '',
                    latestPayloadMsg.seq != null ? String(latestPayloadMsg.seq) : '',
                ].filter(Boolean)),
            ];
        }
    }
    const directive = buildFactCheckDirective({
        mode: fcTrigger.mode,
        sender,
        hasForward: targetForwardIds.length > 0,
        forwardIds: targetForwardIds,
        hasMedia: targetHasMedia,
        quotedTarget,
    });
    pendingFactCheckByKey.set(key, {
        fingerprint: fcTrigger.fingerprint,
        mode: fcTrigger.mode,
        preview: plainContent.slice(0, 80),
        directive,
        quotedTarget,
        targetMessageRefs,
        hasMedia: targetHasMedia,
        mediaFetched: false,
        mediaOffloaded: false,
        mediaReadInTurn: false,
        turnActive: false,
        deferredSave: null,
        at: Date.now(),
    });
    if (fcTrigger.mode === 'auto') {
        pendingFactCheckPrevCooldown.set(key, factCheckAutoCooldown.get(key) || 0);
        factCheckAutoCooldown.set(key, Date.now());
    }
    st.bootstrapSent = true;
    saveSocialV2State({ key });
    scheduleWakeV2(key, fcTrigger.mode === 'manual' ? 'fact_check' : 'fact_check_auto');
    appendActivity(`${key} [fact_check] 触发${fcTrigger.mode === 'manual' ? '主动求真' : '自动嗅探'}（${(fcTrigger.matchedSignals || []).join(', ')}）`);
}
