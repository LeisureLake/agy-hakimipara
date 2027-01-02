import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import { classifyGroupSendError } from '../onebot/group-send-recovery.js';
import { sessionSendConfig } from '../send-limits.js';
import { canStreamIncomingReply } from './incoming-reply.js';
import { truncateText } from '../md-to-plain.js';
import { parsePlatformKey } from '../platform-key.js';
import { parseV2FastEnvelope, extractStreamableFastReplyPrefix } from './fast-envelope.js';
import { evaluateReplyGuard } from './reply-output-guard.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { DEFAULT_KAOMOJI_CONFIG, normalizeKaomojiConfig, evaluateKaomojiTurnGate, pickKaomojiSample, replaceKaomojiPlaceholders, stripKaomojiPlaceholders, stripKaomojiFromText, } from '../kaomoji-lib.js';
import { detectEmptyToolPromise } from '../empty-promise-guard.js';
import { SENSITIVE_RE } from '../sensitive.js';
function usesXmlStream(backend) {
    return backend === 'codex-cli' || ['openai-compat', 'gemini-api'].includes(backend);
}
function describeError(err) {
    return err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err;
}
function prewarmVoice(deps, turn) {
    const { v2SessionAllowed, shouldBlockSilentReply, prewarmAutoVoiceV2, wakeTimings, isTurnAutoVoiceReserved, } = deps;
    const { key, currentMode, frame, socialV2 } = turn;
    if (frame.event.type === 'assistant/text_delta' &&
        typeof prewarmAutoVoiceV2 === 'function' &&
        currentMode === 'reserved2' &&
        key &&
        wakeTimings.has(frame.sessionId) &&
        isTurnAutoVoiceReserved(frame.sessionId, key) &&
        !socialV2.paused &&
        v2SessionAllowed(key) &&
        !shouldBlockSilentReply(key)) {
        const liveVt = wakeTimings.get(frame.sessionId);
        if (liveVt &&
            !liveVt.autoVoicePrewarmed &&
            (frame.event.data?.turn == null || liveVt.turn === frame.event.data.turn)) {
            const fullVt = typeof frame.event.data?.fullText === 'string'
                ? frame.event.data.fullText
                : `${liveVt._voiceStreamAccum || ''}${String(frame.event.data?.delta ?? '')}`;
            liveVt._voiceStreamAccum = fullVt;
            if (fullVt.includes('</cat-reply>')) {
                const vEnv = parseV2FastEnvelope(fullVt);
                if (vEnv?.kind === 'reply' && vEnv.messages.length === 1 && !vEnv.messages[0].includes('||')) {
                    liveVt.autoVoicePrewarmed = true;
                    void Promise.resolve(prewarmAutoVoiceV2(key, vEnv.messages[0], vEnv.voiceTone ? { instructions: vEnv.voiceTone } : {})).catch((cause) => fallbackChannel.publish('v5.mux-streaming:fallback:prewarmVoice', cause));
                }
            }
        }
    }
}
function mayStreamText(deps, turn) {
    const { sendToolSucceededSessions, pendingSendToolCalls, v2SessionAllowed, v2ToolEnabled, shouldBlockSilentReply, wakeTimings, isTurnAutoVoiceReserved, } = deps;
    const { key, cfg, currentMode, frame, social, socialV2 } = turn;
    return (frame.event.type === 'assistant/text_delta' &&
        currentMode === 'reserved2' &&
        key &&
        wakeTimings.has(frame.sessionId) &&
        (frame.event.data?.turn == null || wakeTimings.get(frame.sessionId)?.turn === frame.event.data.turn) &&
        (cfg.socialV2?.fastPath?.enabled !== false ||
            usesXmlStream(String(frame.event.data?.backend || wakeTimings.get(frame.sessionId)?.backend || ''))) &&
        cfg.socialV2?.fastPath?.streamFirstBubble !== false &&
        !isTurnAutoVoiceReserved(frame.sessionId, key) &&
        cfg.socialV2?.send?.burstEnabled !== false &&
        (social.silentTurns.get(frame.sessionId) ?? []).length === 0 &&
        !sendToolSucceededSessions.has(frame.sessionId) &&
        !((pendingSendToolCalls.get(frame.sessionId)?.size ?? 0) > 0) &&
        !socialV2.paused &&
        v2SessionAllowed(key) &&
        v2ToolEnabled('sendMessage') &&
        !shouldBlockSilentReply(key));
}
function queueTextDelta(deps, turn) {
    const { isOwnerChatSessionKey, canonicalV2Key, getSocialV2State, readThroughSeqV2, fastStreamStates, activeTurnIds, wakeTimings, nonSendToolCounts, emptyPromiseRetriedKeys, } = deps;
    const { key, cfg, api, frame, socialV2 } = turn;
    const data = frame.event.data;
    const step = Number(data?.step);
    const stepNo = Number.isFinite(step) ? step : 0;
    const deltaText = String(data?.delta ?? '');
    const fullText = typeof data?.fullText === 'string' ? data.fullText : null;
    let stStream = fastStreamStates.get(frame.sessionId);
    if (!stStream) {
        stStream = {
            turnId: activeTurnIds.get(frame.sessionId) || '',
            stepIndex: stepNo,
            stepText: '',
            queuedRawCount: 0,
            streamedRawCount: 0,
            sentCount: 0,
            sentTexts: [],
            splitMode: '',
            sentSentencePrefix: '',
            poisoned: false,
            abortedByPerm: false,
            abortedBySendErr: false,
            permEvaluated: false,
            sleepTagNoted: false,
            kaomojiEvaluated: false,
            kaomojiAllowed: false,
            actualReplyIdResolved: false,
            actualReplyId: null,
            firstSentAt: 0,
            lastDispatchAt: 0,
            lastSentAt: 0,
            lastSentText: '',
            chain: Promise.resolve(),
        };
        fastStreamStates.set(frame.sessionId, stStream);
    }
    if (stStream.queuedRawCount === 0 && stStream.stepIndex !== stepNo) {
        stStream.stepIndex = stepNo;
        stStream.stepText = fullText !== null ? fullText : deltaText;
    }
    else if (stStream.stepIndex === stepNo) {
        stStream.stepText = fullText !== null ? fullText : stStream.stepText + deltaText;
    }
    const isIdiomWakeStream = String(getSocialV2State(key)?.lastWakeReason || '').split(':')[0] === 'idiom_analyze';
    if (stStream.stepIndex === stepNo &&
        !stStream.poisoned &&
        !stStream.abortedByPerm &&
        !stStream.abortedBySendErr &&
        !isIdiomWakeStream) {
        const allowSentenceSplit = cfg.socialV2?.fastPath?.streamSentenceSplit !== false;
        const liveTurn = wakeTimings.get(frame.sessionId);
        const isExternalXmlStream = usesXmlStream(String(frame.event.data?.backend || ''));
        const pref = extractStreamableFastReplyPrefix(stStream.stepText, {
            guidedWake: (liveTurn?.guidedWake === true || isExternalXmlStream) && Number.isSafeInteger(liveTurn?.turn),
            allowClosedShort: Boolean(liveTurn &&
                liveTurn.turn === frame.event.data?.turn &&
                cfg.socialV2?.fastPath?.streamClosedShort !== false),
            allowDeferredAttrs: cfg.socialV2?.fastPath?.streamDeferredActions !== false,
            canStreamReply: (id, seq) => seq !== null && canStreamIncomingReply(key, getSocialV2State(key), id, seq),
            allowSentenceSplit,
            consumedPrefix: stStream.sentSentencePrefix,
        });
        const stShort = pref.splitMode === 'closed' ? getSocialV2State(key) : null;
        const validShort = pref.splitMode !== 'closed' ||
            (pref.throughSeq === readThroughSeqV2(stShort) && pref.throughSeq === stShort?.unread?.at(-1)?.seq);
        const holdForEmptyPromise = stStream.queuedRawCount === 0 &&
            cfg.socialV2?.fastPath?.emptyPromiseGuard !== false &&
            detectEmptyToolPromise(pref.completedBubbles.join(' '), {
                nonSendToolCount: nonSendToolCounts.get(frame.sessionId) || 0,
                alreadyRetried: emptyPromiseRetriedKeys.has(canonicalV2Key(key) || key),
            }).matched;
        if (!holdForEmptyPromise &&
            validShort &&
            pref.matched &&
            pref.completedBubbles.length > stStream.queuedRawCount) {
            stStream.throughSeq ??= pref.throughSeq;
            if (pref.splitMode === 'sentence' && pref.sentencePrefix && !stStream.sentSentencePrefix) {
                stStream.sentSentencePrefix = pref.sentencePrefix;
                stStream.splitMode = 'sentence';
            }
            else if (!stStream.splitMode && pref.splitMode) {
                stStream.splitMode = pref.splitMode;
            }
            const sendCfgStream = sessionSendConfig(cfg, key, isOwnerChatSessionKey);
            const maxMsgsStream = Math.max(1, Number(sendCfgStream.burstMaxMessages) || 8);
            const maxCharsStream = Math.max(1, Number(sendCfgStream.maxMessageChars) || 500);
            const cappedPref = pref.completedBubbles.slice(0, maxMsgsStream);
            while (stStream.queuedRawCount < cappedPref.length) {
                const rawIdx = stStream.queuedRawCount;
                const rawBubble = cappedPref[rawIdx];
                stStream.queuedRawCount += 1;
                const job = {
                    rawIdx,
                    rawBubble,
                    stStream,
                    maxCharsStream,
                    cappedPref,
                    sendCfgStream,
                    pref,
                    liveTurn,
                    frame,
                    cfg,
                    key,
                    api,
                    socialV2,
                };
                stStream.chain = stStream.chain.then(() => deliverStreamBubble(deps, job));
            }
        }
    }
}
function prepareStreamBubble(deps, job) {
    const { sendToolSucceededSessions, pendingSendToolCalls, sqliteMemory, botPermissions, getSocialV2State, isCurrentSession, v2SessionAllowed, v2ToolEnabled, shouldBlockSilentReply, shouldAuditKey, hasKnownTokenFragment, readThroughSeqV2, prepareBubble, onOwnerRawSleepTagV2, appendActivity, log, wakeTimings, } = deps;
    const { rawIdx, rawBubble, stStream, maxCharsStream, cappedPref, sendCfgStream, pref, liveTurn, frame, cfg, key, socialV2, } = job;
    if (stStream.poisoned ||
        stStream.abortedByPerm ||
        stStream.abortedBySendErr ||
        sendToolSucceededSessions.has(frame.sessionId) ||
        (pendingSendToolCalls.get(frame.sessionId)?.size ?? 0) > 0 ||
        socialV2.paused ||
        shouldBlockSilentReply(key)) {
        return;
    }
    const stFastLive = getSocialV2State(key);
    if (pref.splitMode === 'closed' &&
        (wakeTimings.get(frame.sessionId) !== liveTurn ||
            !isCurrentSession(key, frame.sessionId) ||
            !v2SessionAllowed(key) ||
            !v2ToolEnabled('sendMessage') ||
            pref.throughSeq !== readThroughSeqV2(stFastLive) ||
            pref.throughSeq !== stFastLive.unread?.at(-1)?.seq ||
            (pref.replyToMessageId &&
                !canStreamIncomingReply(key, stFastLive, pref.replyToMessageId, pref.throughSeq)) ||
            rawBubble.length > maxCharsStream))
        return;
    if (/\[sleep\]/i.test(String(rawBubble || '')) && !stStream.sleepTagNoted) {
        stStream.sleepTagNoted = true;
        onOwnerRawSleepTagV2?.(key);
    }
    const finishStreamBubble = () => {
        if (typeof sqliteMemory?.applyRoleBondTagsForSession === 'function') {
            try {
                sqliteMemory.applyRoleBondTagsForSession(key, String(rawBubble || ''));
            }
            catch (cause) {
                fallbackChannel.publish('v5.mux-streaming:fallback:processStreamingDelta.applyRoleBondTagsForSession', cause);
            }
        }
        let cleanMsg = truncateText(stripHiddenProactiveTags(rawBubble), maxCharsStream);
        const guardRes = evaluateReplyGuard(cleanMsg, {
            shouldAudit: shouldAuditKey(key),
            hasKnownTokenFragment,
        });
        if (!guardRes.allowed || (shouldAuditKey(key) && SENSITIVE_RE.test(cleanMsg))) {
            stStream.poisoned = true;
            log(`⚠️ [reply-guard] 流式极速气泡被安全策略拦截 (${key})`);
            appendActivity(`${key} 流式极速回复被安全守卫拦截（疑似敏感路径/令牌/系统指令片段）`);
            return;
        }
        const kaomojiCfgLive = normalizeKaomojiConfig(cfg.socialV2?.kaomoji ?? DEFAULT_KAOMOJI_CONFIG);
        const hasPhLive = /\{\{\s*k\s*[:：]/i.test(cleanMsg);
        if (!kaomojiCfgLive.enabled) {
            cleanMsg = stripKaomojiFromText(stripKaomojiPlaceholders(cleanMsg)) || stripKaomojiPlaceholders(cleanMsg);
        }
        else if (hasPhLive) {
            if (!stStream.kaomojiEvaluated) {
                stStream.kaomojiEvaluated = true;
                stStream.kaomojiAllowed = Boolean(evaluateKaomojiTurnGate(stFastLive, kaomojiCfgLive)?.allowed);
            }
            cleanMsg = stStream.kaomojiAllowed
                ? replaceKaomojiPlaceholders(cleanMsg)
                : stripKaomojiPlaceholders(cleanMsg);
        }
        else if (pref.kaomoji && pref.isClosed && rawIdx === cappedPref.length - 1) {
            if (!stStream.kaomojiEvaluated) {
                stStream.kaomojiEvaluated = true;
                stStream.kaomojiAllowed = Boolean(evaluateKaomojiTurnGate(stFastLive, kaomojiCfgLive)?.allowed);
            }
            if (stStream.kaomojiAllowed) {
                const sampleLive = pickKaomojiSample(pref.kaomoji);
                if (sampleLive && cleanMsg.length + 1 + sampleLive.length <= maxCharsStream) {
                    cleanMsg = `${cleanMsg} ${sampleLive}`;
                }
            }
        }
        cleanMsg = prepareBubble(stStream, cleanMsg);
        if (!cleanMsg) {
            stStream.streamedRawCount = rawIdx + 1;
            return;
        }
        if (!stStream.permEvaluated) {
            stStream.permEvaluated = true;
            const ptLive = parsePlatformKey(key);
            if (ptLive?.kind === 'group') {
                const permLive = botPermissions.evaluate({
                    action: 'sendText',
                    actorRole: 'autonomous',
                    groupId: String(ptLive.id),
                    sessionKey: key,
                    commit: true,
                });
                if (!permLive.allowed) {
                    stStream.abortedByPerm = true;
                    return;
                }
            }
        }
        const nowLive = Date.now();
        const maxPerMinLive = Number(sendCfgStream.maxSendPerMinute) || 0;
        const maxPerHrLive = Number(sendCfgStream.maxSendPerHour) || 0;
        const recMinLive = (stFastLive.sendTimes || []).filter((t) => nowLive - t < 60000).length;
        const recHrLive = (stFastLive.sendTimes || []).filter((t) => nowLive - t < 3600000).length;
        if ((maxPerMinLive > 0 && recMinLive + 1 > maxPerMinLive) ||
            (maxPerHrLive > 0 && recHrLive + 1 > maxPerHrLive)) {
            stStream.abortedByPerm = true;
            return;
        }
        return { cleanMsg, stFastLive };
    };
    return finishStreamBubble();
}
function classifyStreamFailure(error) {
    const wrapped = error;
    const transport = wrapped?.sent && wrapped.cause ? wrapped.cause : error;
    const errKind = classifyGroupSendError(transport);
    const unsent = transport?._notSentOverWs;
    return { errKind, deliveryUnknown: errKind === 'ambiguous' && !unsent };
}
async function deliverStreamBubble(deps, job) {
    const { resolveReplyTargetV2, markDispatch, sendMessagesV2, recordSentMessagesV2, log, activeTurnIds, emitFastReplyLive, } = deps;
    const { rawIdx, stStream, sendCfgStream, pref, liveTurn, frame, cfg, key, api } = job;
    const ready = prepareStreamBubble(deps, job);
    if (!ready)
        return;
    const { cleanMsg, stFastLive } = ready;
    if (stStream.sentCount === 0 && !stStream.actualReplyIdResolved) {
        stStream.actualReplyIdResolved = true;
        if (pref.splitMode === 'closed' && pref.replyToMessageId) {
            stStream.actualReplyId = pref.replyToMessageId;
        }
        else if (pref.replyToMessageId && /^-?[1-9]\d*$/.test(pref.replyToMessageId)) {
            const ptLive = parsePlatformKey(key);
            try {
                const resolved = await resolveReplyTargetV2(stFastLive, ptLive?.kind || 'group', ptLive?.id || '', pref.replyToMessageId, ptLive?.platform, { idOnly: true });
                if (resolved?.messageId)
                    stStream.actualReplyId = resolved.messageId;
            }
            catch (cause) {
                fallbackChannel.publish('v5.mux-streaming:fallback:processStreamingDelta.resolveReplyTargetV2', cause);
            }
        }
    }
    const stampLive = await markDispatch(stStream, cleanMsg, sendCfgStream, liveTurn?.clock);
    stFastLive.sendTimes.push(stampLive);
    if (stFastLive.sendTimes.length > 500)
        stFastLive.sendTimes = stFastLive.sendTimes.slice(-500);
    const turnId = stStream.turnId || activeTurnIds.get(frame.sessionId) || '';
    try {
        const sentOne = await sendMessagesV2(key, [cleanMsg], [], stStream.sentCount === 0 ? stStream.actualReplyId : null, null, liveTurn?.replyReceipt
            ? { onTextAck: (_, text, id) => liveTurn.replyReceipt.ack(rawIdx, text, id) }
            : undefined);
        const sentDoneAt = Date.now();
        recordSentMessagesV2(key, sentOne);
        if (!stStream.firstSentAt)
            stStream.firstSentAt = sentDoneAt;
        stStream.sentCount += sentOne.length;
        stStream.streamedRawCount = rawIdx + 1;
        stStream.lastSentAt = sentDoneAt;
        stStream.lastSentText = cleanMsg;
        stStream.sentTexts.push(cleanMsg);
        recordReplySuccess(stFastLive, stStream.lastSentAt, stStream.lastSentAt, {
            partial: true,
        });
        if (sentOne.length > 0) {
            emitFastReplyLive(api, {
                sessionId: frame.sessionId,
                key,
                turnId,
                entries: sentOne,
                streamed: true,
            });
        }
        log(`[reserved2] 🚀 流式抢发第 ${stStream.sentCount} 条气泡 ${key}: ${cleanMsg.slice(0, 48)}`);
    }
    catch (streamSendErr) {
        if (liveTurn?.clock)
            liveTurn.clock.sendFailed = true;
        const sIdx = stFastLive.sendTimes.indexOf(stampLive);
        if (sIdx >= 0)
            stFastLive.sendTimes.splice(sIdx, 1);
        const { errKind, deliveryUnknown } = classifyStreamFailure(streamSendErr);
        if (deliveryUnknown) {
            stStream.deliveryUnknown = true;
            liveTurn?.replyReceipt?.cancel();
            log(`[reserved2] 流式消息送达未确认，保留未读并停止本轮补发 (${key})`);
        }
        if (errKind === 'permanent' || cfg.socialV2?.fastPath?.resumeAfterSendError === false) {
            stStream.abortedByPerm = true;
        }
        else {
            stStream.abortedBySendErr = true;
        }
        if (stStream.sentCount === 0) {
            try {
                api?._emitLive?.({
                    type: 'fast_reply_failed',
                    sessionId: frame.sessionId,
                    key,
                    turnId,
                    error: String(describeError(streamSendErr)).slice(0, 120),
                    at: Date.now(),
                });
            }
            catch (cause) {
                fallbackChannel.publish('v5.mux-streaming:fallback:processStreamingDelta._emitLive', cause);
            }
        }
        log(`[reserved2] 流式首气泡抢发异常 ${key} (${errKind}): ${describeError(streamSendErr)}`);
    }
}
export function createStreamingHandler(deps) {
    return function processStreamingDelta(turn) {
        prewarmVoice(deps, turn);
        if (mayStreamText(deps, turn))
            queueTextDelta(deps, turn);
    };
}
export function assembleStreamingHandler(services) {
    const input = {
        ...services.session,
        ...services.guard,
        ...services.delivery,
        ...services.progress,
    };
    return createStreamingHandler(input);
}
