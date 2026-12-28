import { recordOperationFailure } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { buildEmptyPromiseNudgePrompt, detectEmptyToolPromise } from '../empty-promise-guard.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { executeHostLookupAsync, parseV2FastEnvelope } from '../v2-hybrid-speedup.js';
import { lookupMemeOnline } from '../web-search.js';
import { parseWhaleModelReply } from '../whale/id-store-and-config.js';
import { recordWechatCatchReply, resolveWhaleMentionsToWxids } from '../whale/parity-helpers.js';
import { advance } from './whale-input.js';
import { addLogLine } from './whale-games.js';
export async function startModelReply(services, turn) {
    const { rememberMsgId, runtimeState, hasKnownTokenFragment, runSingleLearnerPrompt, redactKnownTokensOnly, } = services;
    const { msgId, isGroup, wxSpeakerKey, st, wCfg, body, api, turnSessionId, fullPrompt, senderName, effectiveText, } = turn;
    const commitReply = () => {
        if (msgId)
            rememberMsgId(msgId);
        if (isGroup && wxSpeakerKey)
            recordWechatCatchReply(st, wxSpeakerKey);
        runtimeState.totalReplied += 1;
    };
    const enableStreamFirstBubble = Boolean(wCfg.streamFirstBubble === true || body.stream_async === true);
    const isTextSensitive = (txt) => {
        if (!txt)
            return false;
        const tokPrefixLeak = Boolean(wCfg.inboundToken && wCfg.inboundToken.length >= 12 && txt.includes(wCfg.inboundToken.slice(0, 12)));
        return SENSITIVE_RE.test(txt) || hasKnownTokenFragment(txt) || tokPrefixLeak;
    };
    const firstRun = await runSingleLearnerPrompt(api, turnSessionId, fullPrompt, wCfg.replyTimeoutMs || 120_000, `[微信4.x] ${senderName}：${effectiveText.slice(0, 60)}`, enableStreamFirstBubble
        ? {
            onFirstBubble: (candidateRaw) => {
                if (detectEmptyToolPromise(candidateRaw, { nonSendToolCount: 0, alreadyRetried: false }).matched) {
                    return '';
                }
                const candParsed = parseWhaleModelReply(candidateRaw);
                if (candParsed.silent || candParsed.bubbles.length === 0)
                    return '';
                const firstText = redactKnownTokensOnly(candParsed.bubbles[0] || '').trim();
                if (!firstText || isTextSensitive(firstText))
                    return '';
                return firstText;
            },
        }
        : undefined);
    if (!firstRun.ok) {
        return { status: 500, payload: { ok: false, error: firstRun.error } };
    }
    return advance(Object.assign(turn, { firstRun, commitReply, isTextSensitive }));
}
export async function resolveModelText(services, turn) {
    const { webLookupFn, stateDir, sqliteMemory, querySlangFn, sanitizeUntrustedText, log, runSingleLearnerPrompt, } = services;
    const { firstRun, wCfg, liveRootCfg, sessionKey, cfg, api, turnSessionId, senderName, activeRoleName, senderNumId, userLabel, ownerInterop, } = turn;
    let rawReply = firstRun.rawReply;
    const wxLookupEnv = parseV2FastEnvelope(rawReply);
    if (wxLookupEnv?.kind === 'lookup') {
        const effWebLookupFn = typeof webLookupFn === 'function'
            ? webLookupFn
            : (q, opts) => lookupMemeOnline(q, {
                ...opts,
                root: path.resolve(stateDir, '..'),
                selfNames: [
                    'selfName' in wCfg ? String(wCfg.selfName || '') : '',
                    liveRootCfg?.wechat?.selfName,
                    liveRootCfg?.workspaceTitle,
                ].filter((x) => Boolean(x)),
            });
        const lkp = await executeHostLookupAsync({
            lookupEnv: wxLookupEnv,
            key: sessionKey,
            sqliteMemory,
            querySlangFn,
            webLookupFn: effWebLookupFn,
            onlineSlangFallback: cfg.slang?.onlineLookup !== false,
            sanitize: sanitizeUntrustedText,
        });
        log(`[whale-wechat] 🔍 微信 4.x 原位代查 <lookup type="${lkp.lookupType}" query="${lkp.query}"/> (${sessionKey}, 来源=${lkp.source || 'local'}, 命中 ${lkp.hitCount} 条)`);
        const wxLookupPrompt = [
            `<lookup-result type="${lkp.lookupType}" query="${String(lkp.query || '').replace(/"/g, "'")}" hits="${lkp.hitCount}" source="${lkp.source || 'local'}">`,
            lkp.bodyText,
            '</lookup-result>',
            '以上为宿主为你实时检索到的梗/记忆参考（严禁再次输出 <lookup/> 或任何 XML 标签，不要贴网址）。请立即按角色设定直接输出你在微信里回复的纯文本短句（可用 || 分隔多条短气泡，无需接话只输出 [SILENT]）：',
        ].join('\n');
        const hop2Run = await runSingleLearnerPrompt(api, turnSessionId, wxLookupPrompt, Math.min(45_000, wCfg.replyTimeoutMs || 60_000), `[微信4.x·查梗续写] ${lkp.query || senderName}`).catch(() => null);
        if (hop2Run?.ok && hop2Run.rawReply?.trim()) {
            rawReply = hop2Run.rawReply;
        }
    }
    const emptyCheck = detectEmptyToolPromise(rawReply, {
        nonSendToolCount: 0,
        alreadyRetried: false,
    });
    if (emptyCheck.matched) {
        log(`[whale-wechat] 拦截疑似空头承诺 (${sessionKey}: "${emptyCheck.matchedPhrase}")，发起单次当场修正`);
        const nudgePrompt = buildEmptyPromiseNudgePrompt({
            matchedPhrase: emptyCheck.matchedPhrase,
            mode: 'whale-sync',
        });
        const retryRun = await runSingleLearnerPrompt(api, turnSessionId, nudgePrompt, Math.min(35_000, wCfg.replyTimeoutMs || 60_000), `[微信4.x·防空头承诺修正] ${senderName}`).catch(() => null);
        if (retryRun?.ok && retryRun.rawReply?.trim()) {
            rawReply = retryRun.rawReply;
        }
    }
    if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
        try {
            sqliteMemory.applyRoleBondTagsForSession?.(sessionKey, String(rawReply || ''), {
                roleName: activeRoleName,
                userId: String(senderNumId),
                peerName: userLabel,
                ownerInterop,
            });
        }
        catch (error) {
            recordOperationFailure('whale', 'saveBondTags', error);
        }
    }
    return rawReply;
}
export function queueStreamingTail(services, turn, fullTurnPromise, earlyBubble, earlyRawPrefix, releaseLock, chainEntry) {
    const { log, genericChannelLocks } = services;
    const { turnSessionId } = turn;
    void fullTurnPromise
        .catch(() => {
        // The first bubble was already returned. Keep it in history on a failed tail.
        log('[whale-wechat] 微信流式尾段中断，保留已返回的首条回复');
        return '';
    })
        .then(async (completedRaw) => {
        const tail = parseTail(services, turn, completedRaw, earlyBubble, earlyRawPrefix);
        await deliverStreamingTail(services, turn, tail, earlyBubble);
    })
        .catch(() => log('[whale-wechat] 微信流式回复收尾失败'))
        .finally(() => {
        releaseLock?.();
        if (genericChannelLocks.get(turnSessionId) === chainEntry)
            genericChannelLocks.delete(turnSessionId);
    });
}
function parseTail(services, turn, completedRaw, earlyBubble, earlyRawPrefix) {
    const { redactKnownTokensOnly } = services;
    const { isTextSensitive } = turn;
    const rawStr = String(completedRaw || '');
    const fullParsed = parseWhaleModelReply(rawStr);
    // Bug 1b 修复：优先按首泡流式消费的原始前缀与 `||` 分隔符精确截取未消费尾部，
    // 彻底杜绝因末尾手账/表情/拍一拍标签剥离或 splitForQQ 断句导致首泡被重复入队发送。
    let tailBubbles = [];
    let slicedByDelimiter = false;
    if (earlyRawPrefix && rawStr.startsWith(earlyRawPrefix)) {
        const afterPrefix = rawStr.slice(earlyRawPrefix.length);
        const tailSource = afterPrefix.replace(/^\s*\|\|/, '').trim();
        slicedByDelimiter = true;
        if (tailSource) {
            const tailParsed = parseWhaleModelReply(tailSource);
            tailBubbles = tailParsed.bubbles
                .map((b) => redactKnownTokensOnly(b).trim())
                .filter((b) => Boolean(b && !isTextSensitive(b)));
        }
    }
    if (!slicedByDelimiter) {
        const allSafe = fullParsed.bubbles.map((b) => redactKnownTokensOnly(b).trim()).filter(Boolean);
        let skippedFirst = false;
        for (let i = 0; i < allSafe.length; i += 1) {
            const cur = allSafe[i];
            if (!skippedFirst &&
                (cur === earlyBubble || cur.startsWith(earlyBubble) || earlyBubble.startsWith(cur))) {
                skippedFirst = true;
                const rem = cur.length > earlyBubble.length && cur.startsWith(earlyBubble)
                    ? cur.slice(earlyBubble.length).trim()
                    : '';
                if (rem && !isTextSensitive(rem))
                    tailBubbles.push(rem);
                continue;
            }
            if (!isTextSensitive(cur))
                tailBubbles.push(cur);
        }
    }
    return { rawStr, fullParsed, tailBubbles };
}
async function deliverStreamingTail(services, turn, { rawStr, fullParsed, tailBubbles }, earlyBubble) {
    const { enqueueAsyncTextMessage, resolveStickerBufferFn, enqueueStickerOrImageBuffer, enqueuePatAction, runtimeState, sqliteMemory, recordConversationHistory, trpgStore, onOwnerCrossChannelBubble, appendActivity, } = services;
    const { activeChatRecord, sessionKey, cfg, activeRoleName, senderNumId, userLabel, ownerInterop, maybeSettleTabletopSoup, isGroup, groupNumId, displaySelfName, isOwnerPrivate, chatTitle, senderName, } = turn;
    for (const tb of tailBubbles) {
        try {
            enqueueAsyncTextMessage({ target: activeChatRecord, text: tb });
        }
        catch (error) {
            recordOperationFailure('whale', 'sendText', error);
        }
    }
    let tailSticker = false;
    if (fullParsed.stickerRef && typeof resolveStickerBufferFn === 'function') {
        try {
            const stkData = await resolveStickerBufferFn(fullParsed.stickerRef, sessionKey);
            if (stkData?.buffer) {
                enqueueStickerOrImageBuffer({
                    target: activeChatRecord,
                    buffer: stkData.buffer,
                    hintId: stkData.id || fullParsed.stickerRef,
                    initialStatus: 'pending',
                });
                tailSticker = true;
            }
        }
        catch (error) {
            recordOperationFailure('whale', 'sendSticker', error);
        }
    }
    if (fullParsed.pat) {
        try {
            enqueuePatAction(activeChatRecord);
            runtimeState.totalPatsSent += 1;
        }
        catch (error) {
            recordOperationFailure('whale', 'sendPat', error);
        }
    }
    if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
        try {
            sqliteMemory.applyRoleBondTagsForSession?.(sessionKey, rawStr, {
                roleName: activeRoleName,
                userId: String(senderNumId),
                peerName: userLabel,
                ownerInterop,
            });
        }
        catch (error) {
            recordOperationFailure('whale', 'saveBondTags', error);
        }
    }
    const joinedAllText = [earlyBubble, ...tailBubbles].join('\n');
    maybeSettleTabletopSoup(joinedAllText);
    const summaryParts = [
        joinedAllText,
        tailSticker ? `[表情包:${fullParsed.stickerRef}]` : '',
        fullParsed.pat ? '[拍一拍]' : '',
    ]
        .filter(Boolean)
        .join(' ');
    recordConversationHistory({
        sessionKey,
        isGroup,
        groupNumId,
        senderNumId: 'self',
        senderName: displaySelfName,
        text: summaryParts,
        isOwner: false,
        isDirectToBot: false,
        isSelf: true,
    });
    if (trpgStore?.logs?.getActiveLog?.(sessionKey)) {
        try {
            addLogLine(trpgStore.logs, sessionKey, {
                senderName: displaySelfName,
                userId: 'self',
                text: summaryParts,
                isSelf: true,
            });
        }
        catch (error) {
            recordOperationFailure('whale', 'recordReply', error);
        }
    }
    if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
        try {
            onOwnerCrossChannelBubble(sessionKey, 'out', summaryParts);
        }
        catch (error) {
            recordOperationFailure('whale', 'relayReply', error);
        }
    }
    appendActivity(`[微信4.x·流式首泡] ${chatTitle} · ${senderName} -> ${summaryParts.slice(0, 50)}`);
}
function saveReplySummary(services, turn, historySummary) {
    const { recordConversationHistory, trpgStore, onOwnerCrossChannelBubble } = services;
    const { sessionKey, isGroup, groupNumId, displaySelfName, isOwnerPrivate } = turn;
    if (historySummary) {
        recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId: 'self',
            senderName: displaySelfName,
            text: historySummary,
            isOwner: false,
            isDirectToBot: false,
            isSelf: true,
        });
        if (trpgStore?.logs?.getActiveLog?.(sessionKey)) {
            try {
                addLogLine(trpgStore.logs, sessionKey, {
                    senderName: displaySelfName,
                    userId: 'self',
                    text: historySummary,
                    isSelf: true,
                });
            }
            catch (error) {
                recordOperationFailure('whale', 'recordSummary', error);
            }
        }
        if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
            try {
                onOwnerCrossChannelBubble(sessionKey, 'out', historySummary);
            }
            catch (error) {
                recordOperationFailure('whale', 'relaySummary', error);
            }
        }
    }
}
function patOnlyResponse(patId) {
    return {
        status: 200,
        payload: {
            ok: true,
            action: 'ignore',
            reply: '',
            bubbles: [],
            pat: true,
            patId,
            reason: 'pat_only',
        },
    };
}
export async function deliverModelReply(services, turn, rawReply) {
    const { resolveStickerBufferFn, enqueueStickerOrImageBuffer, log, rememberMsgId, hasKnownTokenFragment, unlinkQuietly, stickerJobs, redactKnownTokensOnly, runtimeState, appendActivity, idStore, groupMembersByGroupId, toPublicStickerJob, } = services;
    const { sessionKey, activeChatRecord, msgId, wCfg, maybeSettleTabletopSoup, commitReply, chatTitle, senderName, isGroup, groupNumId, } = turn;
    const parsed = parseWhaleModelReply(String(rawReply || ''));
    let stagedStickerJob = null;
    if (parsed.stickerRef && typeof resolveStickerBufferFn === 'function') {
        try {
            const stkData = await resolveStickerBufferFn(parsed.stickerRef, sessionKey);
            if (stkData?.buffer) {
                stagedStickerJob = enqueueStickerOrImageBuffer({
                    target: activeChatRecord,
                    buffer: stkData.buffer,
                    hintId: stkData.id || parsed.stickerRef,
                    initialStatus: 'pending',
                });
            }
        }
        catch (stkErr) {
            log(`[whale-wechat] 解析同步表情包 "${parsed.stickerRef}" 失败: ${stkErr instanceof Error ? stkErr.message : stkErr}`);
        }
    }
    let stickerCommitted = false;
    try {
        const wantPat = Boolean(parsed.pat);
        const patId = wantPat ? `pat_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}` : '';
        if (parsed.silent && !wantPat && !stagedStickerJob) {
            if (msgId)
                rememberMsgId(msgId);
            return {
                status: 200,
                payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'model_silent' },
            };
        }
        const joined = parsed.bubbles.join('\n');
        const tokPrefixLeak = Boolean(wCfg.inboundToken && wCfg.inboundToken.length >= 12 && joined.includes(wCfg.inboundToken.slice(0, 12)));
        if (joined && (SENSITIVE_RE.test(joined) || hasKnownTokenFragment(joined) || tokPrefixLeak)) {
            log(`[whale-wechat] 拦截疑似含敏感信息的出站回复 (${sessionKey})`);
            if (stagedStickerJob?.cleanupOnFinish) {
                unlinkQuietly(stagedStickerJob.stagedFilePath);
                stickerJobs.delete(stagedStickerJob.id);
            }
            return {
                status: 200,
                payload: {
                    ok: true,
                    action: 'ignore',
                    reply: '',
                    bubbles: [],
                    reason: 'sensitive_guard_blocked',
                },
            };
        }
        const safeBubbles = parsed.bubbles.map((b) => redactKnownTokensOnly(b).trim()).filter(Boolean);
        const hasTextBubbles = safeBubbles.length > 0;
        const stickerOnly = !hasTextBubbles && Boolean(stagedStickerJob);
        const joinedSafeText = hasTextBubbles ? safeBubbles.join('\n') : '';
        if (joinedSafeText)
            maybeSettleTabletopSoup(joinedSafeText);
        const historySummary = [
            joinedSafeText,
            stagedStickerJob ? `[表情包:${parsed.stickerRef}]` : '',
            wantPat ? '[拍一拍]' : '',
        ]
            .filter(Boolean)
            .join(' ');
        saveReplySummary(services, turn, historySummary);
        commitReply();
        if (wantPat)
            runtimeState.totalPatsSent += 1;
        appendActivity(`[微信4.x] ${chatTitle} · ${senderName} -> ${historySummary.slice(0, 50)}`);
        if (!hasTextBubbles && !stagedStickerJob && wantPat) {
            return patOnlyResponse(patId);
        }
        const finalReply = hasTextBubbles ? joinedSafeText : '[表情]';
        const resolvedMentions = isGroup && Array.isArray(parsed.mentionsRaw) && parsed.mentionsRaw.length
            ? resolveWhaleMentionsToWxids({
                mentionsInput: parsed.mentionsRaw,
                groupNumId,
                idStore,
                groupMembersByGroupId,
            })
            : { wxids: [], atName: '' };
        const replyRes = {
            status: 200,
            payload: {
                ok: true,
                action: 'reply',
                reply: finalReply,
                bubbles: safeBubbles,
                mention: resolvedMentions.atName || '',
                ...(resolvedMentions.wxids.length ? { mentions: resolvedMentions.wxids } : {}),
                ...(parsed.quoteMsgId ? { quote_msg_id: parsed.quoteMsgId } : {}),
                ...(wantPat ? { pat: true, patId } : {}),
                ...(stickerOnly ? { stickerOnly: true } : {}),
                ...(stagedStickerJob ? { sticker: toPublicStickerJob(stagedStickerJob) } : {}),
            },
        };
        stickerCommitted = true;
        return replyRes;
    }
    finally {
        if (stagedStickerJob?.cleanupOnFinish && !stickerCommitted) {
            unlinkQuietly(stagedStickerJob.stagedFilePath);
            stickerJobs.delete(stagedStickerJob.id);
        }
    }
}
