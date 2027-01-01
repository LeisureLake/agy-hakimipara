import { alignStreamedTailBubbles } from './reply-delivery.js';
import { sessionSendConfig } from '../send-limits.js';
import { evaluateContinuationRateLimit } from './outbound-reply-pipeline.js';
import { truncateText } from '../md-to-plain.js';
import { parsePlatformKey } from '../platform-key.js';
import { evaluateReplyGuard, sanitizeInterceptPreview, notifyInterceptedReply } from '../v5/reply-output-guard.js';
import { extractAndStripHakimiScoreBlocks } from '../v5/turn-rollover.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig, evaluateKaomojiTurnGate, pickKaomojiSample, replaceKaomojiPlaceholders, stripKaomojiPlaceholders, stripKaomojiFromText, } from '../kaomoji-lib.js';
import { detectEmptyToolPromise, buildEmptyPromiseNudgePrompt } from '../empty-promise-guard.js';
import { finalizeDeferredFactCheckCache } from '../fact-check.js';
export async function completeTurn(input) {
    const { finalizeTurnMetricsAndRollover, elasticRollover, runtimeMetrics, v2TurnStartAt, sendToolSucceededSessions, collectors, turnLeaseNoted, pendingFactCheckByKey, factCheckStore, log, botPermissions, nonSendToolCounts, pendingSendToolCalls, toolCallNames, SILENT_TURN_TIMEOUT_MS, markReadCalledKeys, wakeConfigUpdatedKeys, handleTurnPostWakeSettlement, emptyPromiseRetriedKeys, handleLegacyOrFallbackTurnEnd, } = input.services;
    const { currentMode, key, frame, ended, streamSt, activeRoamTurn, wakeTiming, receipt, clock, isAgyBackend, social, progress } = input;
    if (currentMode === 'reserved2' && key && !progress.isSilentTurn) {
        finalizeTurnMetricsAndRollover({
            frame,
            key,
            ended,
            streamSt,
            fastReplyFirstSentAt: progress.fastReplyFirstSentAt,
            fastEnvelopeHandled: progress.fastEnvelopeHandled,
            fastSilentPreBlocked: progress.fastSilentPreBlocked,
            activeRoamTurn,
            wakeTiming,
            receipt,
            clock,
            isAgyBackend,
            elasticRollover,
            runtimeMetrics,
            v2TurnStartAt,
            sendToolSucceededSessions,
        });
    }
    const prevTurnStartAt = v2TurnStartAt.get(frame.sessionId) ?? 0;
    v2TurnStartAt.delete(frame.sessionId);
    collectors.delete(frame.sessionId);
    turnLeaseNoted.delete(frame.sessionId);
    if (key) {
        finalizeDeferredFactCheckCache(pendingFactCheckByKey, key, factCheckStore, log);
        botPermissions.resetTurnCounters(key);
    }
    const sendToolSucceeded = sendToolSucceededSessions.has(frame.sessionId);
    const turnNonSendTools = nonSendToolCounts.get(frame.sessionId) || 0;
    nonSendToolCounts.delete(frame.sessionId);
    sendToolSucceededSessions.delete(frame.sessionId);
    pendingSendToolCalls.delete(frame.sessionId);
    toolCallNames.delete(frame.sessionId);
    const isFarewell = social.exitingSessions.delete(frame.sessionId);
    const silentQueue = social.silentTurns.get(frame.sessionId) ?? [];
    // The current delivery owns the head even if it timed out in flight. Expiring
    // it first would consume the next reminder or fall through to ordinary settlement.
    if (progress.isSilentTurn) {
        silentQueue.shift();
        const silentNow = Date.now();
        while (silentQueue.length && silentNow - silentQueue[0].ts > SILENT_TURN_TIMEOUT_MS)
            silentQueue.shift();
        if (silentQueue.length > 0)
            social.silentTurns.set(frame.sessionId, silentQueue);
        else
            social.silentTurns.delete(frame.sessionId);
        log(`摘要投喂 turn 结束，静默 (${key})`);
        return;
    }
    const hadExplicitMarkRead = markReadCalledKeys.has(key);
    const hadExplicitWakeConfig = wakeConfigUpdatedKeys.has(key);
    const postWake = handleTurnPostWakeSettlement({
        deliveryUnknown: Boolean(streamSt?.deliveryUnknown),
        key,
        ended,
        prevTurnStartAt,
        fastEnvelopeHandled: progress.fastEnvelopeHandled,
        fastSilentPreBlocked: progress.fastSilentPreBlocked,
        sendToolSucceeded,
        turnNonSendTools,
        emptyPromiseRetriedKeys,
        hadExplicitMarkRead,
        hadExplicitWakeConfig,
    });
    if (postWake?.nudgedFollowup || streamSt?.deliveryUnknown)
        return;
    await handleLegacyOrFallbackTurnEnd({
        key,
        ended,
        isFarewell,
        sendToolSucceeded,
        fastEnvelopeHandled: progress.fastEnvelopeHandled,
        fastEnvelopeMatched: progress.fastEnvelopeMatched,
        hadExplicitMarkRead,
        hadExplicitWakeConfig,
        activeRoamTurn,
    });
}
export function skipUnreadAck(turn, cursor) {
    return cursor.zero || turn.streamSt?.throughSeq === 0 || (Boolean(turn.activeRoamTurn) && cursor.implicit);
}
function acknowledgeBlocked(input) {
    if (skipUnreadAck(input, { zero: input.fastEnv.throughSeq === 0, implicit: input.fastEnv.throughSeq == null }))
        return;
    const { services, stFast } = input;
    services.acknowledgeMessagesV2(stFast, services.readThroughSeqV2(stFast));
}
export function makePlan(input) {
    const { sendToolSucceededSessions, markReadCalledKeys, saveSocialV2State, botPermissions, isOwnerChatSessionKey, } = input.services;
    const { streamSt, frame, stFast, key, cfg, fastEnv, progress } = input;
    const alreadyStreamedCnt = Number(streamSt?.sentCount) || 0;
    const streamedRawCnt = Number(streamSt?.streamedRawCount) || 0;
    if (streamSt?.poisoned) {
        progress.fastEnvelopeHandled = true;
        if (alreadyStreamedCnt > 0)
            sendToolSucceededSessions.add(frame.sessionId);
        acknowledgeBlocked(input);
        markReadCalledKeys.add(key);
        saveSocialV2State({ key });
        return;
    }
    if (streamSt?.abortedByPerm)
        return;
    const parsedTarget = parsePlatformKey(key);
    const isGrp = parsedTarget?.kind === 'group';
    const grpId = isGrp ? String(parsedTarget.id) : '';
    const permCheck = streamSt?.permEvaluated
        ? { allowed: !streamSt.abortedByPerm }
        : isGrp
            ? botPermissions.evaluate({
                action: 'sendText',
                actorRole: 'autonomous',
                groupId: grpId,
                sessionKey: key,
                commit: true,
            })
            : { allowed: true };
    if (!permCheck.allowed)
        return;
    const isIdiomWakeReply = String(stFast?.lastWakeReason || '').split(':')[0] === 'idiom_analyze';
    const idiomPackForward = Boolean(isIdiomWakeReply && cfg.socialV2?.idiomAnalyzer?.packAsForward);
    const sendCfg = sessionSendConfig(cfg, key, isOwnerChatSessionKey);
    const maxMsgs = sendCfg.burstEnabled === false || isIdiomWakeReply ? 1 : Math.max(1, Number(sendCfg.burstMaxMessages) || 8);
    const maxChars = isIdiomWakeReply ? Math.max(1200, Number(sendCfg.maxMessageChars) || 500) : Math.max(1, Number(sendCfg.maxMessageChars) || 500);
    const preExtractedScores = extractAndStripHakimiScoreBlocks(fastEnv.rawBody || '').scoreBlocks;
    return {
        ...input,
        alreadyStreamedCnt,
        streamedRawCnt,
        parsedTarget,
        isGrp,
        grpId,
        isIdiomWakeReply,
        idiomPackForward,
        sendCfg,
        maxMsgs,
        maxChars,
        preExtractedScores,
    };
}
export function nudge(input) {
    const { canonicalV2Key, nonSendToolCounts, emptyPromiseRetriedKeys, armPendingWakeLease, v2TurnStartAt, collectors, turnLeaseNoted, log, deliverPrompt, readThroughSeqV2, } = input.services;
    const { key, alreadyStreamedCnt, cfg, ended, frame, preExtractedScores, stFast, progress } = input;
    const canonPromiseKey = canonicalV2Key(key) || key;
    const epFast = alreadyStreamedCnt === 0 && cfg.socialV2?.fastPath?.emptyPromiseGuard !== false
        ? detectEmptyToolPromise(ended.text, {
            nonSendToolCount: nonSendToolCounts.get(frame.sessionId) || 0,
            alreadyRetried: emptyPromiseRetriedKeys.has(canonPromiseKey),
            hasScoreBlock: preExtractedScores.length > 0,
        })
        : { matched: false };
    if (epFast.matched) {
        emptyPromiseRetriedKeys.add(canonPromiseKey);
        armPendingWakeLease(key);
        v2TurnStartAt.delete(frame.sessionId);
        collectors.delete(frame.sessionId);
        turnLeaseNoted.delete(frame.sessionId);
        nonSendToolCounts.delete(frame.sessionId);
        progress.keepPendingRoamCover = true;
        log(`[reserved2] 🛡️ 拦截空头承诺极速气泡 (${key}, 命中="${epFast.matchedPhrase}")，自动追问兑现工具动作`);
        void deliverPrompt(key, buildEmptyPromiseNudgePrompt({
            matchedPhrase: epFast.matchedPhrase,
            mode: 'v2-pre-send',
            key,
            readThroughSeq: readThroughSeqV2(stFast),
        }), { silent: true, promptPreview: `[empty-promise-guard] ${epFast.matchedPhrase}` }).catch(() => {
            emptyPromiseRetriedKeys.delete(canonPromiseKey);
        });
        return true;
    }
    return false;
}
export function rejectUnsafe(input) {
    const { shouldAuditKey, hasKnownTokenFragment, sendToolSucceededSessions, redactSensitiveText, log, appendActivity, sendToQQ, interceptOwnerCooldowns, markReadCalledKeys, saveSocialV2State, } = input.services;
    const { allSanitized, key, alreadyStreamedCnt, frame, cfg, progress } = input;
    const fastGuard = {};
    const guardFailed = allSanitized.find((m) => {
        const g = evaluateReplyGuard(m, {
            shouldAudit: shouldAuditKey(key),
            hasKnownTokenFragment,
        });
        if (!g.allowed) {
            fastGuard.failure = g;
            return true;
        }
        return false;
    });
    if (!guardFailed)
        return;
    return (async () => {
        progress.fastEnvelopeHandled = true;
        if (alreadyStreamedCnt > 0)
            sendToolSucceededSessions.add(frame.sessionId);
        const fastReason = fastGuard.failure?.reason || '疑似敏感路径/令牌/系统指令片段';
        const fastSafePreview = sanitizeInterceptPreview(guardFailed, {
            redactSensitiveText,
            hasKnownTokenFragment,
        });
        log(`⚠️ [reply-guard] 极速标签回复被安全策略拦截 (${key})，${fastReason}`);
        appendActivity(`${key} 极速标签回复被安全守卫拦截（${fastReason}）${fastSafePreview ? `｜摘要：${fastSafePreview}` : ''}`);
        await notifyInterceptedReply({
            key,
            rawText: guardFailed,
            reason: `极速标签回复：${fastReason}`,
            cfg,
            sendToQQ,
            redactSensitiveText,
            hasKnownTokenFragment,
            cooldownMap: interceptOwnerCooldowns,
            sendSessionNotice: false,
            log,
        });
        acknowledgeBlocked(input);
        markReadCalledKeys.add(key);
        saveSocialV2State({ key });
    })();
}
export function chooseBubbles(input) {
    const { cfg, cappedRaw, streamSt, streamedRawCnt, maxChars, fastEnv, stFast, sendCfg, nowFast, alreadyStreamedCnt } = input;
    const rawRemaining = cfg.socialV2?.fastPath?.alignStreamedText !== false
        ? alignStreamedTailBubbles(cappedRaw, streamSt?.sentTexts, streamedRawCnt, (m) => truncateText(stripHiddenProactiveTags(m), maxChars).trim())
        : streamedRawCnt > 0
            ? cappedRaw.slice(streamedRawCnt)
            : cappedRaw;
    let bubbles = rawRemaining.map((m) => truncateText(stripHiddenProactiveTags(m), maxChars)).filter(Boolean);
    const kaomojiCfg = normalizeKaomojiConfig(cfg.socialV2?.kaomoji ?? DEFAULT_KAOMOJI_CONFIG);
    const hasPh = bubbles.some((m) => /\{\{\s*k\s*[:：]/i.test(m));
    if (!kaomojiCfg.enabled) {
        bubbles = bubbles.map((m) => stripKaomojiFromText(stripKaomojiPlaceholders(m)) || stripKaomojiPlaceholders(m)).filter(Boolean);
    }
    else if (hasPh || fastEnv.kaomoji) {
        const kAllowed = streamSt?.kaomojiEvaluated ? Boolean(streamSt.kaomojiAllowed) : Boolean(evaluateKaomojiTurnGate(stFast, kaomojiCfg)?.allowed);
        if (!kAllowed) {
            if (hasPh)
                bubbles = bubbles.map((m) => stripKaomojiPlaceholders(m)).filter(Boolean);
        }
        else if (hasPh) {
            bubbles = bubbles.map((m) => replaceKaomojiPlaceholders(m));
        }
        else if (fastEnv.kaomoji && bubbles.length > 0) {
            const sample = pickKaomojiSample(fastEnv.kaomoji);
            if (sample && bubbles[bubbles.length - 1].length + 1 + sample.length <= maxChars) {
                bubbles[bubbles.length - 1] = `${bubbles[bubbles.length - 1]} ${sample}`;
            }
        }
    }
    const maxPerMin = Number(sendCfg.maxSendPerMinute) || 0;
    const maxPerHr = Number(sendCfg.maxSendPerHour) || 0;
    const contRate = evaluateContinuationRateLimit({
        sendTimes: stFast.sendTimes,
        now: nowFast,
        maxPerMin,
        maxPerHr,
        alreadyStreamedCnt,
        requestedCount: bubbles.length,
    });
    if (contRate.allowedCount < bubbles.length) {
        bubbles = bubbles.slice(0, contRate.allowedCount);
    }
    if ((bubbles.length > 0 && !contRate.rateBlocked) || alreadyStreamedCnt > 0)
        return { ...input, bubbles };
    return undefined;
}
