import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { hasSoupReveal } from '../tabletop-games.js';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { extractInboundWebhookImages } from '../whale/extension-and-admin-dispatch.js';
import { collectWechatSelfAliases, evaluateWechatGroupFollowup, extractAndStageWhaleInboundRichMedia, extractWhaleInboundArticle, isRawWxidLike, primaryWechatSelfName, stageWhaleLazyImagesToMediaCache, } from '../whale/parity-helpers.js';
export function advance(next) {
    return { next };
}
export function parseIncomingMessage(services, turn) {
    const { getCfg, getSocialV2, sanitizeDisplayName, stateDir } = services;
    const { body, isLoopback, isRecallEvent } = turn;
    const cfg = getCfg() || {};
    const socialV2 = getSocialV2();
    const rawChatId = String(body.chat_id ?? body.chatId ?? '').trim();
    if (!rawChatId) {
        return { status: 400, payload: { ok: false, error: 'chat_id 不能为空' } };
    }
    const rawChatType = String(body.chat_type ?? body.chatType ?? '')
        .trim()
        .toLowerCase();
    const isGroup = rawChatType === 'group' || /@chatroom$/i.test(rawChatId);
    const defaultSender = (isGroup ? 'wx_member' : rawChatId);
    const rawSenderId = String(body.sender_id ?? body.senderId ?? body.user_id ?? defaultSender).trim() ||
        defaultSender;
    const rawInboundSenderName = sanitizeDisplayName(String(body.senderName ?? body.nickname ?? ''), 48);
    const hasReadableInboundName = !isRawWxidLike(rawInboundSenderName, rawSenderId);
    let senderName = hasReadableInboundName
        ? rawInboundSenderName
        : sanitizeDisplayName(rawSenderId, 48) || '微信用户';
    const chatTitle = isGroup
        ? sanitizeDisplayName(String(body.chat_title ?? body.chatTitle ?? rawChatId), 60) || rawChatId
        : senderName;
    const rawText = String(body.text ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim();
    const isPat = body.pat === true;
    const inboundImages = extractInboundWebhookImages(body, { isLoopback, maxCount: 3 });
    const inboundRich = extractAndStageWhaleInboundRichMedia({ body, stateDir, isLoopback });
    const inboundArticle = extractWhaleInboundArticle(body);
    const hasForwardInput = (Array.isArray(body?.forward?.messages) && body.forward.messages.length > 0) ||
        (Array.isArray(body?.forward?.items) && body.forward.items.length > 0) ||
        (Array.isArray(body?.forward_messages) && body.forward_messages.length > 0);
    const extraSummaryParts = [
        ...inboundRich.summaryTags,
        inboundArticle ? inboundArticle.summaryTag : '',
    ].filter(Boolean);
    let effectiveText = [rawText, ...extraSummaryParts].filter(Boolean).join(' ').trim() ||
        (inboundImages.length > 0 ? '[图片]' : isPat ? '[拍了拍你]' : hasForwardInput ? '[转发消息]' : '');
    if (!effectiveText && !isRecallEvent) {
        return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'empty_text' },
        };
    }
    return advance(Object.assign(turn, {
        isGroup,
        rawChatId,
        chatTitle,
        rawSenderId,
        hasReadableInboundName,
        rawInboundSenderName,
        senderName,
        hasForwardInput,
        effectiveText,
        cfg,
        socialV2,
        rawText,
        isPat,
        inboundImages,
        inboundRich,
        inboundArticle,
    }));
}
export function resolveAddressee(services, turn) {
    const { resolveSessionRole, getSocialV2State } = services;
    const { sessionKey, rs, cfg, body, effectiveText, isGroup, tabletopAiDirective, explicitAtSelf, isPat, senderNumId, rawSenderId, senderName, } = turn;
    const activeRoleName = resolveSessionRole(sessionKey) || rs.role || '';
    const displaySelfName = primaryWechatSelfName(cfg.wechat?.selfName) || '我';
    const selfNames = collectWechatSelfAliases({
        selfName: cfg.wechat?.selfName ?? '',
        activeRoleName,
        bodySelfNames: body.self_names ?? [],
        wakeKeywords: cfg.socialV2?.wake?.triggers?.keywords ?? [],
    });
    const lowerText = effectiveText.toLowerCase();
    const nameCalled = [...selfNames].some((n) => lowerText.includes(n));
    const isAddressed = !isGroup ||
        Boolean(tabletopAiDirective) ||
        explicitAtSelf ||
        body.reply_to_bot === true ||
        body.replyToBot === true ||
        isPat ||
        nameCalled;
    const wxSpeakerKey = String(senderNumId || rawSenderId || senderName || '').trim();
    const followupRes = isGroup
        ? evaluateWechatGroupFollowup(getSocialV2State(sessionKey), wxSpeakerKey, {
            text: effectiveText,
            explicitAtSelf,
        })
        : { isFollowup: false };
    const isFollowup = !isAddressed && Boolean(followupRes?.isFollowup);
    return advance(Object.assign(turn, { isAddressed, displaySelfName, isFollowup, activeRoleName, wxSpeakerKey }));
}
export async function stageMessageMedia(services, turn) {
    const { stateDir, canDirectInlineImagesFn, stageInboundImageFn, describeImageFn } = services;
    const { inboundRich, inboundImages, wCfg, msgId, rawText, inboundArticle } = turn;
    let { effectiveText } = turn;
    // Speedup 2 & Issue #238：支持 lazyInboundMedia 懒加载落盘（0 额外 describeImageFn 回合）与外部多模态直通
    let promptUserText = effectiveText;
    const recordedMediaItems = [...inboundRich.mediaItems];
    if (inboundImages.length > 0) {
        const useLazyMedia = wCfg.lazyInboundMedia === true && Boolean(stateDir);
        const useDirectMultimodal = !useLazyMedia &&
            typeof canDirectInlineImagesFn === 'function' &&
            typeof stageInboundImageFn === 'function' &&
            Boolean(canDirectInlineImagesFn());
        if (useLazyMedia) {
            const lazyImgs = stageWhaleLazyImagesToMediaCache({ inboundImages, stateDir });
            recordedMediaItems.push(...lazyImgs);
            const refHint = msgId ? ` (messageId=${msgId}，需看原图可调 qq_get_message_images)` : '';
            promptUserText = `${effectiveText}${refHint}`;
        }
        else if (useDirectMultimodal) {
            const stagedNames = (await Promise.all(inboundImages.map(async (img) => {
                try {
                    const sha = createHash('sha256').update(img.buf).digest('hex');
                    const fp = await stageInboundImageFn({
                        buf: img.buf,
                        mimeType: img.fmt.mime,
                        sha256: sha,
                    });
                    return fp ? path.basename(fp) : '';
                }
                catch {
                    return '';
                }
            }))).filter(Boolean);
            if (stagedNames.length > 0) {
                const inlineTag = `[已内联微信图片画面: ${stagedNames.join(', ')}]`;
                promptUserText =
                    !rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText) ? inlineTag : `${rawText} ${inlineTag}`;
                effectiveText =
                    !rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText) ? '[图片]' : `${rawText} [图片]`;
            }
        }
        else if (typeof describeImageFn === 'function') {
            const visionPrompt = rawText && !/^\[(?:图片|动画表情|表情)\]$/.test(rawText)
                ? `用户附带文字「${rawText.slice(0, 120)}」，请客观描述这张微信图片或表情包的主体、情绪与文字细节。`
                : '简短描述这张微信图片或表情包的主体、情绪和文字，看不清请直说。';
            const descs = (await Promise.all(inboundImages.map(async (img) => {
                try {
                    const desc = await describeImageFn({
                        base64: img.buf.toString('base64'),
                        mimeType: img.fmt.mime,
                        prompt: visionPrompt,
                        sha256: createHash('sha256').update(img.buf).digest('hex'),
                    });
                    return String(desc || '')
                        .trim()
                        .slice(0, 600);
                }
                catch {
                    return '';
                }
            }))).filter(Boolean);
            if (descs.length > 0) {
                const visionBlock = descs
                    .map((d, idx) => (descs.length > 1 ? `[图片${idx + 1}: ${d}]` : `[图片: ${d}]`))
                    .join(' ');
                effectiveText =
                    !rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText)
                        ? visionBlock
                        : `${rawText} ${visionBlock}`;
                promptUserText = effectiveText;
            }
        }
    }
    if (inboundArticle?.articleMarkdown && msgId) {
        promptUserText = `${promptUserText}（如需阅读完整文章正文可调 qq_get_message_detail(messageId="${msgId}")）`;
    }
    return advance(Object.assign(turn, { recordedMediaItems, promptUserText, effectiveText }));
}
export function saveInboundHistory(services, turn) {
    const { getSocialV2State, recordConversationHistory, onOwnerCrossChannelBubble, getDshReady, waitLearnerTurn, trpgStore, enqueueAsyncTextMessage, } = services;
    const { sessionKey, msgId, isGroup, groupNumId, senderNumId, senderName, effectiveText, isOwnerSpeaker, isAddressed, inboundQuotesMsgId, recordedMediaItems, inboundForward, inboundArticle, isOwnerPrivate, tabletopAiDirective, activeChatRecord, } = turn;
    // Persist even when offline, but don't duplicate an earlier attempt on retry.
    const recent = getSocialV2State(sessionKey)?.recentMessages;
    let incoming = msgId && Array.isArray(recent) ? recent.findLast((m) => !m.isSelf && m.messageId === msgId) : null;
    if (!incoming) {
        incoming = recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId,
            senderName,
            text: effectiveText,
            isOwner: isOwnerSpeaker,
            isDirectToBot: isAddressed,
            isSelf: false,
            messageId: msgId,
            quotedMessageId: inboundQuotesMsgId,
            media: recordedMediaItems,
            forwardIds: inboundForward ? [inboundForward.forwardId] : [],
            articleMarkdown: inboundArticle?.articleMarkdown || '',
        });
        if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
            try {
                onOwnerCrossChannelBubble(sessionKey, 'in', effectiveText);
            }
            catch (error) {
                recordOperationFailure('whale', 'relayInbound', error);
            }
        }
    }
    if (!getDshReady() || typeof waitLearnerTurn !== 'function') {
        return {
            status: 503,
            payload: {
                ok: false,
                error: 'AI 推理引擎尚未就绪，请先打开 Antigravity 客户端或检查外部 API 配置',
            },
        };
    }
    const maybeSettleTabletopSoup = (replyStr) => {
        if (tabletopAiDirective && trpgStore?.tabletop && hasSoupReveal(replyStr)) {
            try {
                const settled = trpgStore.tabletop.settleSolvedSoup?.(sessionKey);
                if (settled?.closingNotice) {
                    enqueueAsyncTextMessage({ target: activeChatRecord, text: settled.closingNotice });
                }
            }
            catch (error) {
                recordOperationFailure('whale', 'settleConversation', error);
            }
        }
    };
    return advance(Object.assign(turn, { incoming, maybeSettleTabletopSoup }));
}
