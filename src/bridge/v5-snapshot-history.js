const heartHost = globalThis;
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { notifySessionUnreadAdvancement } from '../v5/session-activity.js';
import { hasSoupReveal } from '../tabletop-games.js';
import { extractAndStripHakimiScoreBlocks } from '../v5/turn-rollover.js';
import { evaluateFactCheckCacheEligibility } from '../fact-check.js';
export function createMessageHistory(deps) {
    return {
        createReadCursor,
        readThroughSeqV2,
        noteModelMessagesV2,
        requestedReadThroughSeqV2,
        acknowledgeMessagesV2,
        recordExtensionHistoryV2: createExtensionRecorder(deps),
        recordSentMessagesV2: createSentRecorder(deps),
    };
}
// Old backlog can advance the cursor, but only visible rows may participate in delta deduplication.
// Replacing the session's seen set also drops the associated skip policy.
const cursorSkips = new WeakMap();
export function restoreSkippedTrigger(st, seq) {
    return st.modelSeenSeqs && cursorSkips.get(st.modelSeenSeqs)?.delete(seq);
}
function createReadCursor(st) {
    const seen = new Set(st.modelSeenSeqs || []);
    if (st.modelSeenSeqs)
        for (const seq of cursorSkips.get(st.modelSeenSeqs) ?? [])
            seen.add(seq);
    const unreadSeqs = new Set();
    const last = Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0;
    const read = Number.isSafeInteger(st.lastReadThroughSeq) ? st.lastReadThroughSeq : 0;
    // 已从有限缓冲区淘汰的前缀可直接跳过，不能逐个遍历历史序号。
    let firstBuffered = Infinity;
    for (const m of st.unread) {
        if (Number.isSafeInteger(m.seq) && m.seq > 0) {
            unreadSeqs.add(m.seq);
            firstBuffered = Math.min(firstBuffered, m.seq);
        }
    }
    const advance = (through, candidate) => {
        while (through < last &&
            (through + 1 === candidate || seen.has(through + 1) || !unreadSeqs.has(through + 1))) {
            through += 1;
        }
        return through;
    };
    return {
        through: advance(Math.max(read, Math.min(last, firstBuffered - 1))),
        add(seq) {
            if (seq === undefined || !Number.isSafeInteger(seq) || seq <= this.through)
                return;
            seen.add(seq);
            this.through = advance(this.through);
        },
        preview(seq) {
            return advance(this.through, seq);
        },
    };
}
function readThroughSeqV2(st, additional = []) {
    let cursor = createReadCursor(st);
    for (const msg of additional)
        cursor.add(msg?.seq);
    return cursor.through;
}
function noteModelMessagesV2(st, messages, skipped = []) {
    const prior = st.modelSeenSeqs && cursorSkips.get(st.modelSeenSeqs);
    const unread = new Set(st.unread.map((m) => m.seq));
    st.modelSeenSeqs = new Set([...(st.modelSeenSeqs || [])].filter((seq) => unread.has(seq)));
    for (const msg of messages) {
        if (msg?.seq !== undefined && Number.isSafeInteger(msg?.seq) && msg.seq > 0 && unread.has(msg.seq))
            st.modelSeenSeqs.add(msg.seq);
    }
    const deferred = new Set(prior);
    for (const row of skipped)
        if (row.seq !== undefined)
            deferred.add(row.seq);
    for (const seq of deferred)
        if (!unread.has(seq) || st.modelSeenSeqs.has(seq))
            deferred.delete(seq);
    if (deferred.size)
        cursorSkips.set(st.modelSeenSeqs, deferred);
    return readThroughSeqV2(st);
}
function requestedReadThroughSeqV2(st, body, isAgent) {
    if (!Object.prototype.hasOwnProperty.call(body, 'throughSeq'))
        return null;
    const seq = body.throughSeq;
    const max = isAgent ? readThroughSeqV2(st) : st.lastUnreadSeq;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || seq > max || seq > st.lastUnreadSeq) {
        const error = new Error('throughSeq 必须是不超过已展示连续消息水位的非负安全整数；请先读取未读消息并使用返回的 readThroughSeq');
        Object.assign(error, { statusCode: 400 });
        throw error;
    }
    return seq;
}
function acknowledgeMessagesV2(st, throughSeq) {
    const before = st.unread.length;
    if (throughSeq === null) {
        st.unread = [];
        st.lastReadThroughSeq = st.lastUnreadSeq;
    }
    else {
        st.unread = st.unread.filter((m) => !Number.isSafeInteger(m.seq) || m.seq > throughSeq);
        st.lastReadThroughSeq = Math.max(st.lastReadThroughSeq || 0, throughSeq);
    }
    st.lastDeliveredExtSeq = Math.max(Number(st.lastDeliveredExtSeq) || 0, Number(st.lastReadThroughSeq) || 0);
    noteModelMessagesV2(st, []);
    return before - st.unread.length;
}
function createSentRecorder(deps) {
    const { getCfg, getSocialV2State, ownerContext, redactKnownTokensOnly, trpgStore, getSelfDisplayName, getSelfUserId, isGroupSessionKey, recordSmartChimeReply, botLoopGuard, isOwnerChatSessionKey, isOwnerQqSessionKey, onOwnerPrivateSentV2, companionState, recordSlangUsedOnSendV2, } = deps;
    function recordSentMessagesV2(key, messages, opts = {}) {
        const cfg = getCfg();
        const st = getSocialV2State(key);
        const now = Date.now();
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        const list = Array.isArray(messages) ? messages : [];
        const msgIds = Array.isArray(messages?.messageIds) ? messages.messageIds : [];
        const activeScopeId = ownerContext?.isTargetKey?.(key) ? ownerContext.getActiveScopeId(key) : '';
        const selfAfterSeq = Math.max(Number(st.lastReadSeq) || 0, Number(st.seq) || 0);
        const deliveredTexts = [];
        for (let i = 0; i < list.length; i++) {
            const raw = String(list[i] ?? '');
            const rawStr = raw.trim();
            if (rawStr)
                deliveredTexts.push(rawStr);
            const msgText = redactKnownTokensOnly(raw).slice(0, 200);
            const msgIdStr = msgIds[i] != null ? String(msgIds[i]) : null;
            st.recentMessages.push({
                ...(msgIdStr ? { messageId: msgIdStr } : {}),
                ...(activeScopeId ? { scopeId: activeScopeId } : {}),
                afterSeq: selfAfterSeq,
                sender: '我',
                text: msgText,
                plain: msgText,
                quoteTargetIsSelf: false,
                isOwner: false,
                ownerLabel: '',
                isSelf: true,
                time: now + i * 1000,
            });
        }
        if (list.length > 0 &&
            (!st.lastDeliveryFeedback ||
                st.lastDeliveryFeedback.mode !== 'voice_fallback_text' ||
                now - (Number(st.lastDeliveryFeedback.at) || 0) > 5000)) {
            st.lastDeliveryFeedback = { mode: 'text', at: now };
        }
        if (!opts?.skipTrpgLog && list.length > 0 && trpgStore?.logs?.isRecording?.(key)) {
            const botName = (typeof getSelfDisplayName === 'function' && getSelfDisplayName()) || 'KP';
            const botUid = (typeof getSelfUserId === 'function' && getSelfUserId()) || 'bot';
            for (let i = 0; i < list.length; i++) {
                trpgStore.logs.recordLine(key, {
                    sender: botName,
                    userId: botUid,
                    text: redactKnownTokensOnly(String(list[i] ?? '')),
                    isDice: false,
                    isBot: true,
                    nowMs: now + i,
                });
            }
        }
        if (deliveredTexts.length > 0 && ownerContext?.isTargetKey?.(key)) {
            ownerContext.recordDeliveredText(key, deliveredTexts);
        }
        if (st.recentMessages.length > recentLimit)
            st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        if (isGroupSessionKey(key) && list.length > 0) {
            recordSmartChimeReply(st, { count: list.length, now });
            try {
                botLoopGuard?.noteSelfReply?.(key, now);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.noteSelfReply', cause);
            }
        }
        const isOwnerSession = (typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey)(key);
        if (isOwnerSession && list.length > 0) {
            onOwnerPrivateSentV2(key, st, list);
            try {
                heartHost.__hakimiBuiltinHeart?.onAfterReply?.({ sessionKey: key, messages: list, nowMs: now });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.onAfterReply', cause);
            }
        }
        else if (!isOwnerSession && list.length > 0) {
            try {
                companionState?.recordChatInteraction?.({
                    scope: key,
                    consumeEnergy: true,
                    isGroup: isGroupSessionKey(key),
                    nowMs: now,
                });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.recordChatInteraction', cause);
            }
        }
        if (list.length > 0 && typeof recordSlangUsedOnSendV2 === 'function') {
            try {
                recordSlangUsedOnSendV2(key, st, list);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.recordSlangUsedOnSendV2', cause);
            }
        }
        const turn = { key, cfg, st, now, list };
        const skipLocalLongTermMemory = persistSentTurn(deps, turn);
        assessAffinity(deps, turn, skipLocalLongTermMemory);
    }
    return recordSentMessagesV2;
}
function persistSentTurn(deps, { key, cfg, st, now, list }) {
    const { onOwnerCrossChannelBubble, pendingFactCheckByKey, factCheckStore, log, trpgStore, saveSocialV2State, ownerContext, sqliteMemory, isGroupSessionKey, parsePlatformKey, getSelfUserId, getSelfDisplayName, extensionManager, } = deps;
    const joinedSent = list.map((x) => String(x ?? '')).join('\n');
    if (list.length > 0 && typeof onOwnerCrossChannelBubble === 'function') {
        try {
            onOwnerCrossChannelBubble(key, 'out', joinedSent);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.onOwnerCrossChannelBubble', cause);
        }
    }
    const pendingFc = pendingFactCheckByKey.get(key);
    if (pendingFc && now - pendingFc.at < 10 * 60_000 && joinedSent.includes('【基米求真】')) {
        const savePayload = {
            fingerprint: pendingFc.fingerprint || '',
            sessionKey: key,
            mode: pendingFc.mode || 'manual',
            preview: pendingFc.preview || joinedSent.slice(0, 80),
            reply: joinedSent,
        };
        if (pendingFc.hasMedia && pendingFc.turnActive && !pendingFc.mediaReadInTurn) {
            // 等待本轮 turn/end 消费完全部 tool/result 轨迹后再决定是否入库，避免异步轨迹轮询竞态与落盘盲猜污染缓存
            pendingFc.deferredSave = savePayload;
        }
        else {
            const elig = evaluateFactCheckCacheEligibility(pendingFc);
            if (elig.allow) {
                factCheckStore.saveRecord(savePayload);
            }
            else {
                log(`[fact_check] 🛡️ 跳过写入 24h 缓存 (${key})：${elig.reason === 'offloaded_media_unread' ? '图片经宿主落盘后未被 read_file 查看' : '本轮未执行有效读图'}`);
            }
            pendingFactCheckByKey.delete(key);
        }
    }
    if (hasSoupReveal(joinedSent) && trpgStore?.tabletop?.settleSolvedSoup) {
        trpgStore.tabletop.settleSolvedSoup(key);
    }
    saveSocialV2State({ key });
    const skipLocalLongTermMemory = Boolean(ownerContext?.isTargetKey?.(key));
    if (!skipLocalLongTermMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
        for (const m of list) {
            sqliteMemory.recordEvent({
                scope: key,
                groupId: isGroupSessionKey(key) ? parsePlatformKey(key)?.id || '' : '',
                userId: getSelfUserId() || '',
                nickname: getSelfDisplayName() || '我',
                text: String(m ?? ''),
                isSelf: true,
            });
        }
    }
    const pendingScores = Array.isArray(st._pendingScoreBlocks) && st._pendingScoreBlocks.length > 0
        ? st._pendingScoreBlocks.splice(0, st._pendingScoreBlocks.length)
        : extractAndStripHakimiScoreBlocks(joinedSent).scoreBlocks;
    const turnOwnerCtx = st.lastWakeOwnerCtx;
    if ((list.length > 0 || pendingScores.length > 0) && extensionManager) {
        void extensionManager.runHook('onAfterReply', {
            sessionKey: key,
            messages: list,
            ...(pendingScores.length > 0 ? { rawScoreBlocks: pendingScores } : {}),
            ...(typeof turnOwnerCtx?.isOwner === 'boolean'
                ? { triggerIsOwner: turnOwnerCtx.isOwner, triggerUserId: turnOwnerCtx.triggerUserId || '' }
                : {}),
        });
    }
    return skipLocalLongTermMemory;
}
function assessAffinity(deps, { key, cfg, st, now, list }, skipLocalLongTermMemory) {
    const { semanticAux, parsePlatformKey, sqliteMemory, resolveSessionRole, companionState } = deps;
    if (!skipLocalLongTermMemory &&
        list.length > 0 &&
        cfg.socialV2?.memoryV2?.enabled !== false &&
        cfg.socialV2?.affection?.enabled !== false &&
        cfg.socialV2?.affection?.llmEvalEnabled !== false &&
        cfg.socialV2?.affection?.autoBackgroundEval === true &&
        now - (Number(st.lastAffectionEvalAt) || 0) > 30_000 &&
        typeof semanticAux?.evaluateAffectionWithLlm === 'function') {
        const maxVisibleSeqBg = readThroughSeqV2(st);
        const visibleBgPool = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter((m) => m &&
            !m.isSelf &&
            (m.userId || m.sender) &&
            !(Number.isSafeInteger(m.seq) && maxVisibleSeqBg > 0 && m.seq > maxVisibleSeqBg));
        const recentBgWindow = visibleBgPool.slice(-4);
        const uniqueBgUids = new Set(recentBgWindow.map((m) => String(m.userId || m.sender || '')).filter(Boolean));
        const targetMsg = parsePlatformKey(key)?.kind === 'private' || uniqueBgUids.size === 1
            ? recentBgWindow[recentBgWindow.length - 1]
            : null;
        if (targetMsg) {
            st.lastAffectionEvalAt = now;
            const parsedAff = parsePlatformKey(key);
            const gid = parsedAff?.kind === 'group' ? parsedAff.id : 'private';
            const uid = parsedAff?.kind === 'private' ? parsedAff.id : String(targetMsg.userId || '');
            const nick = String(targetMsg.sender || '');
            const sliceEvents = st.recentMessages.slice(-16).map((m) => ({
                userId: m.userId != null ? String(m.userId) : '',
                nickname: m.sender || '',
                text: m.plain || m.text || '',
                isSelf: Boolean(m.isSelf),
            }));
            void (async () => {
                try {
                    const det = uid ? sqliteMemory.getMemberDetail({ groupId: gid, userId: uid }) : null;
                    if (det?.profile?.affinityLocked)
                        return;
                    const roleName = String(resolveSessionRole(key) || '哈基米').trim() || '哈基米';
                    const evalOut = await semanticAux.evaluateAffectionWithLlm({
                        roleName,
                        nickname: nick || uid,
                        userId: uid,
                        currentScore: det?.profile?.affinity ?? 0,
                        currentTrust: det?.profile?.trust ?? 0,
                        currentIntimacy: det?.profile?.intimacy ?? 0,
                        currentStage: det?.profile?.affinityStage?.label || '正常',
                        dialogueEvents: sliceEvents,
                    });
                    if (Math.abs(Number(evalOut?.delta) || 0) >= 0.1 ||
                        Math.abs(Number(evalOut?.trustDelta) || 0) >= 0.1 ||
                        Math.abs(Number(evalOut?.intimacyDelta) || 0) >= 0.1) {
                        sqliteMemory.applyAffectionDelta({
                            groupId: gid,
                            userId: uid,
                            nickname: nick,
                            delta: evalOut.delta,
                            trustDelta: evalOut.trustDelta,
                            intimacyDelta: evalOut.intimacyDelta,
                            emotionTag: evalOut.emotionTag,
                            emotionLabel: evalOut.emotionLabel,
                            milestone: evalOut.milestone,
                            isFriendlyBanter: evalOut.isFriendlyBanter,
                            reason: evalOut.reason,
                            source: 'llm_bg',
                        });
                        try {
                            const d = Number(evalOut.delta) || 0;
                            if (d > 0)
                                companionState.nudgeMood({
                                    dValence: Math.min(8, d * 2),
                                    dArousal: 2,
                                    reason: `${nick || '群友'}聊天聊得很投缘`,
                                    source: 'affection',
                                });
                            else if (d < 0 && !evalOut.isFriendlyBanter)
                                companionState.nudgeMood({
                                    dValence: Math.max(-12, d * 2.5),
                                    dArousal: 5,
                                    reason: `${nick || '群友'}让猫猫有点不开心`,
                                    source: 'affection',
                                });
                        }
                        catch (cause) {
                            fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.nudgeMood', cause);
                        }
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordSentMessagesV2.getMemberDetail', cause);
                }
            })();
        }
    }
}
function createExtensionRecorder(deps) {
    const { getCfg, getSocialV2State, ownerContext, sqliteMemory, isGroupSessionKey, parsePlatformKey, redactKnownTokensOnly, sanitizeDisplayName, botLoopGuard, saveSocialV2State, } = deps;
    function recordExtensionHistoryV2(key, { userMessage = null, replies = [] } = {}) {
        const cfg = getCfg();
        const st = getSocialV2State(key);
        const now = Date.now();
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        const activeScopeId = ownerContext?.isTargetKey?.(key) ? ownerContext.getActiveScopeId(key) : '';
        const shouldRecordSqlite = Boolean(sqliteMemory &&
            typeof sqliteMemory.recordEvent === 'function' &&
            cfg.socialV2?.memoryV2?.enabled !== false &&
            !ownerContext?.isTargetKey?.(key));
        const sqliteGroupId = typeof isGroupSessionKey === 'function' && isGroupSessionKey(key)
            ? typeof parsePlatformKey === 'function'
                ? parsePlatformKey(key)?.id || ''
                : ''
            : '';
        const cleanText = (raw) => redactKnownTokensOnly(String(raw ?? ''))
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
            .replace(/\s*\r?\n\s*/g, ' ')
            .trim()
            .slice(0, 200);
        let wrote = 0;
        const appendToolHistory = (activeUserMessage) => {
            const textStr = cleanText(activeUserMessage.text ?? activeUserMessage.plain);
            const plainStr = cleanText(activeUserMessage.plain ?? activeUserMessage.text);
            if (textStr || plainStr) {
                const seq = (Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0) + 1;
                st.lastUnreadSeq = seq;
                notifySessionUnreadAdvancement(st);
                const sender = (typeof sanitizeDisplayName === 'function'
                    ? sanitizeDisplayName(activeUserMessage.sender)
                    : String(activeUserMessage.sender || '').trim()) || String(activeUserMessage.userId ?? '未知');
                const isOwner = Boolean(activeUserMessage.isOwner);
                const msgId = activeUserMessage.messageId != null && String(activeUserMessage.messageId) !== ''
                    ? String(activeUserMessage.messageId)
                    : null;
                const msgTime = Number(activeUserMessage.time) > 0 ? Number(activeUserMessage.time) : now;
                st.recentMessages.push({
                    seq,
                    ...(msgId ? { messageId: msgId } : {}),
                    ...(activeScopeId ? { scopeId: activeScopeId } : {}),
                    sender,
                    userId: activeUserMessage.userId != null ? String(activeUserMessage.userId) : null,
                    text: textStr || plainStr,
                    plain: plainStr || textStr,
                    tail: (plainStr || textStr).slice(-200),
                    quoteTargetIsSelf: Boolean(activeUserMessage.quoteTargetIsSelf),
                    isOwner,
                    ownerLabel: isOwner
                        ? String(key || '').startsWith('wechat:')
                            ? `管理员（微信 ${activeUserMessage.userId ?? cfg.wechat?.ownerWechatId ?? ''}）`
                            : `管理员（ownerQQ ${cfg.ownerQQ ?? ''}）`
                        : '',
                    isSelf: false,
                    media: [],
                    hasMedia: false,
                    forwardIds: [],
                    hasForward: false,
                    extensionEvent: true,
                    time: msgTime,
                });
                if (shouldRecordSqlite) {
                    sqliteMemory.recordEvent({
                        scope: key,
                        groupId: sqliteGroupId,
                        userId: activeUserMessage.userId != null ? String(activeUserMessage.userId) : '',
                        nickname: sender && sender !== '私聊' ? sender : '',
                        text: plainStr || textStr,
                        isSelf: false,
                        isDirectToBot: Boolean(activeUserMessage.quoteTargetIsSelf),
                        habitEvidence: false,
                        ...(msgId ? { messageId: msgId } : {}),
                        ts: msgTime,
                    });
                }
                wrote += 1;
            }
        };
        if (userMessage && typeof userMessage === 'object') {
            appendToolHistory(userMessage);
        }
        const replyList = Array.isArray(replies) ? replies : [];
        wrote += recordExtensionReplies(deps, {
            replies: replyList,
            cleanText,
            st,
            now,
            activeScopeId,
            shouldRecordSqlite,
            key,
            sqliteGroupId,
        });
        if (wrote > 0) {
            if (replyList.length > 0 && isGroupSessionKey(key)) {
                try {
                    botLoopGuard?.noteSelfReply?.(key, now);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.social-v2-snapshot-and-notices:fallback:recordExtensionHistoryV2.noteSelfReply', cause);
                }
            }
            if (st.unread.length === 0) {
                st.lastReadThroughSeq = Math.max(st.lastReadThroughSeq || 0, st.lastUnreadSeq || 0);
            }
            if (st.recentMessages.length > recentLimit) {
                st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
            }
            saveSocialV2State({ key });
        }
        return wrote;
    }
    return recordExtensionHistoryV2;
}
function recordExtensionReplies(deps, { replies, cleanText, st, now, activeScopeId, shouldRecordSqlite, key, sqliteGroupId, }) {
    const { sqliteMemory, getSelfUserId, getSelfDisplayName } = deps;
    let wrote = 0;
    const replyList = Array.isArray(replies) ? replies : [];
    for (let i = 0; i < replyList.length; i += 1) {
        const entry = replyList[i];
        if (!entry || typeof entry !== 'object')
            continue;
        const summary = cleanText(entry.historySummary || entry.reply);
        if (!summary)
            continue;
        const seq = (Number.isSafeInteger(st.lastUnreadSeq) ? st.lastUnreadSeq : 0) + 1;
        st.lastUnreadSeq = seq;
        const replyTime = now + (i + 1) * 10;
        const replyMsgId = entry.messageId != null && String(entry.messageId) !== '' ? String(entry.messageId) : null;
        st.recentMessages.push({
            seq,
            ...(replyMsgId ? { messageId: replyMsgId } : {}),
            ...(activeScopeId ? { scopeId: activeScopeId } : {}),
            sender: '我',
            text: summary,
            plain: summary,
            quoteTargetIsSelf: false,
            isOwner: false,
            ownerLabel: '',
            isSelf: true,
            extensionEvent: true,
            time: replyTime,
        });
        if (shouldRecordSqlite) {
            sqliteMemory.recordEvent({
                scope: key,
                groupId: sqliteGroupId,
                userId: (typeof getSelfUserId === 'function' ? getSelfUserId() : '') || '',
                nickname: (typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : '') || '我',
                text: summary,
                isSelf: true,
                ts: now,
            });
        }
        wrote += 1;
    }
    return wrote;
}
