import { fallbackChannel } from '../runtime-error-telemetry.js';
import { applyFastAffection } from '../affection-mood.js';
import { buildAssistantStickerRecord, hasRecentCrossChannelEcho } from './outbound-reply-pipeline.js';
import { truncateText } from '../md-to-plain.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { evaluateStickerTurnGate } from '../sticker-lib.js';
import { pickContextualAutoSticker } from '../group-enhancements.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { describeError } from './v5-envelope-context.js';
export function planSticker(input) {
    const { v2ToolEnabled, getStickerEntries, getVisibleStickerEntries, sendStickerV2, saveSocialV2State, emitFastReplyLive } = input.services;
    const { isIdiomWakeReply, fastEnv, cfg, stFast, key, parsedTarget, bubbles, streamSt, sendCfg, api, frame, endedTurnId } = input;
    let effStickerId = isIdiomWakeReply ? '' : fastEnv.stickerId || '';
    let shouldSendFastSticker = false;
    if (!isIdiomWakeReply && effStickerId && cfg.socialV2?.sticker?.enabled !== false && v2ToolEnabled('sendSticker')) {
        const sGate = evaluateStickerTurnGate(stFast, cfg.socialV2?.sticker?.sendProbability);
        if (sGate.allowed)
            shouldSendFastSticker = true;
    }
    else if (!isIdiomWakeReply &&
        !effStickerId &&
        cfg.socialV2?.smartChime &&
        typeof cfg.socialV2.smartChime === 'object' &&
        cfg.socialV2?.sticker?.enabled !== false &&
        v2ToolEnabled('sendSticker') &&
        typeof getStickerEntries === 'function') {
        const rawEntries = getStickerEntries() || [];
        const visibleStickers = typeof getVisibleStickerEntries === 'function' ? getVisibleStickerEntries(rawEntries, key) : rawEntries;
        const pickedSticker = pickContextualAutoSticker({
            kind: parsedTarget?.kind || 'group',
            config: cfg.socialV2.smartChime,
            stickerEntries: visibleStickers,
            replyText: (bubbles.length ? bubbles : [streamSt?.lastSentText || '']).join(' '),
            recentMessages: stFast.recentMessages,
            currentKey: key,
            lastStickerId: stFast.lastAutoStickerId || '',
        });
        if (pickedSticker?.id) {
            const sGate = evaluateStickerTurnGate(stFast, cfg.socialV2?.sticker?.sendProbability);
            if (sGate.allowed) {
                effStickerId = String(pickedSticker.id);
                stFast.lastAutoStickerId = effStickerId;
                shouldSendFastSticker = true;
            }
        }
    }
    const stickerGap = Number.isFinite(Number(sendCfg.stickerGapMs)) ? Math.min(3000, Math.max(0, Math.round(Number(sendCfg.stickerGapMs)))) : 240;
    const sendFastSticker = async (inlineOnChain = false) => {
        if (stickerGap > 0)
            await new Promise((r) => setTimeout(r, stickerGap));
        const sRes = await sendStickerV2(key, effStickerId, inlineOnChain ? { inlineOnCurrentChain: true, customDelayMs: 0 } : {});
        const entry = sRes?.entry || { id: effStickerId };
        const sLabel = entry?.desc || entry?.localNote || '表情包';
        const stickerLiveText = truncateText(`[表情包:${sLabel}]`, 200);
        stFast.recentMessages.push(buildAssistantStickerRecord({
            messageId: sRes?.messageId ?? null,
            entry,
            fallbackId: effStickerId,
            stickerLiveText,
        }));
        const rLim = Number(cfg.socialV2?.context?.recentLimit) || 100;
        if (stFast.recentMessages.length > rLim)
            stFast.recentMessages.splice(0, stFast.recentMessages.length - rLim);
        saveSocialV2State({ key });
        emitFastReplyLive(api, {
            sessionId: frame.sessionId,
            key,
            turnId: endedTurnId,
            text: stickerLiveText,
            streamed: false,
        });
    };
    return { shouldSendFastSticker, sendFastSticker };
}
export function suppressEcho(input) {
    const { log } = input.services;
    const { bubbles, stFast, key } = input;
    if (bubbles.length > 0 && Array.isArray(stFast?.recentMessages) && stFast.recentMessages.length > 0) {
        const nowFastEcho = Date.now();
        const nonEchoFast = bubbles.filter((b) => !hasRecentCrossChannelEcho(stFast.recentMessages, b, {
            targetChannel: 'text',
            nowMs: nowFastEcho,
        }));
        if (nonEchoFast.length < bubbles.length) {
            log(`[tts] ${key} 极速标签检测到 20 秒内已发相同语音条，已过滤 ${bubbles.length - nonEchoFast.length} 条重复文字气泡`);
            bubbles.splice(0, bubbles.length, ...nonEchoFast);
        }
    }
}
export function sealReceipt(input) {
    const { pendingSendToolCalls, shouldAuditKey, hasKnownTokenFragment } = input.services;
    const { replyReceipt, preExtractedScores, activeRoamTurn, isIdiomWakeReply, clock, frame, fastEnv, key, streamSt, bubbles } = input;
    if (replyReceipt &&
        !preExtractedScores.length &&
        !activeRoamTurn &&
        !isIdiomWakeReply &&
        !clock?.sendFailed &&
        !pendingSendToolCalls.get(frame.sessionId)?.size &&
        fastEnv.messages.every((text) => evaluateReplyGuard(text, {
            shouldAudit: shouldAuditKey(key),
            hasKnownTokenFragment,
        }).allowed && !SENSITIVE_RE.test(text))) {
        replyReceipt.seal(fastEnv, streamSt, bubbles.length, frame.event.data);
    }
}
export function recordAffection(input) {
    const { ownerContext, sqliteMemory, companionState } = input.services;
    const { key, fastEnv, stFast, isGrp, parsedTarget, grpId, nowFast } = input;
    if (!ownerContext?.isTargetKey?.(key) &&
        (fastEnv.affectionDelta !== undefined || fastEnv.affectionTrustDelta !== undefined || fastEnv.affectionIntimacyDelta !== undefined) &&
        typeof sqliteMemory?.applyAffectionDelta === 'function') {
        try {
            const poolMsgs = [
                ...(Array.isArray(stFast.unread) ? stFast.unread : []),
                ...(Array.isArray(stFast.recentMessages) ? stFast.recentMessages : []),
            ].filter((m) => m && !m.isSelf);
            const wantTgt = String(fastEnv.affectionTarget || '').trim();
            const matchedMsg = (wantTgt ? poolMsgs.findLast((m) => String(m.userId || '') === wantTgt || String(m.sender || '').includes(wantTgt)) : null) ||
                poolMsgs.at(-1) ||
                null;
            const tgtUserId = matchedMsg?.userId ? String(matchedMsg.userId) : !isGrp ? String(parsedTarget?.id || '') : '';
            const tgtNick = String(matchedMsg?.sender || wantTgt || tgtUserId || '').trim();
            if (tgtUserId || tgtNick) {
                applyFastAffection(sqliteMemory, companionState, fastEnv, isGrp ? grpId : '', tgtUserId, tgtNick);
                stFast.lastAffectionEvalAt = nowFast;
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.mux-and-notice-runtime:fallback:processMuxEnvelope.findLast', cause);
        }
    }
}
export function handleDeliveryFailure(input, fastErr) {
    const { saveSocialV2State, log } = input.services;
    const { clock, bubbles, stFast, nowFast, key } = input;
    if (clock)
        clock.sendFailed = true;
    for (let i = 0; i < bubbles.length; i++) {
        const idx = stFast.sendTimes.indexOf(nowFast);
        if (idx >= 0)
            stFast.sendTimes.splice(idx, 1);
    }
    saveSocialV2State({ key });
    log(`[reserved2] 极速标签发送失败 ${key}: ${describeError(fastErr)}`);
}
