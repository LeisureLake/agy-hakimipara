import { fallbackChannel } from '../runtime-error-telemetry.js';
import { notifySessionUnreadAdvancement } from '../v5/session-activity.js';
import { rememberIncomingRef } from './group-member-reply-resolver.js';
import { sanitizeDisplayName } from '../memory-sqlite.js';
import { truncateText, truncateTextTail } from '../md-to-plain.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { canBackfillVision, pickBackfillableImages } from '../async-vision-backfill.js';
import { formatOwnerLabel } from './config-and-token-guard.js';
import { sanitizeMediaSummary } from './bootstrap-fs-and-lock.js';
import {} from './v5-wake-services.js';
export function createWakeInbox(services) {
    const { getSocialV2State, cfg, seenMessageIds, MAX_SEEN_MESSAGE_IDS, rememberSeenForwardIds, isOwnerUser } = services;
    function prepareIncoming(key, sender, textContent, plainContent, quoteTargetIsSelf, isOwner, messageId, media = [], userId = null, forwardIds = [], receivedAt = 0, habitEvidence = false, quotedMessageId = null, extraMeta = null) {
        sender = sanitizeDisplayName(sender) || String(userId ?? '未知');
        const st = getSocialV2State(key);
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
        const msgId = messageId != null && String(messageId) !== '' ? String(messageId) : null;
        const quotedMsgId = quotedMessageId != null && String(quotedMessageId).trim() !== ''
            ? String(quotedMessageId).trim()
            : null;
        const dedupId = msgId ? `${key}:${msgId}` : null;
        if (dedupId && seenMessageIds.has(dedupId))
            return;
        if (dedupId) {
            seenMessageIds.add(dedupId);
            if (seenMessageIds.size > MAX_SEEN_MESSAGE_IDS) {
                for (const old of seenMessageIds) {
                    seenMessageIds.delete(old);
                    if (seenMessageIds.size <= MAX_SEEN_MESSAGE_IDS)
                        break;
                }
            }
        }
        const safeMedia = Array.isArray(media)
            ? media
                .map((m) => {
                const rawKind = String(m?.kind || 'image');
                const kind = ['face', 'sticker', 'video', 'audio'].includes(rawKind) ? rawKind : 'image';
                const item = { kind };
                if (m?.file)
                    item.file = String(m.file);
                if (m?.url)
                    item.url = String(m.url);
                if (m?.faceId)
                    item.faceId = String(m.faceId);
                if (m?.fileId)
                    item.fileId = String(m.fileId);
                if (m?.emojiId)
                    item.emojiId = String(m.emojiId);
                if (m?.summary)
                    item.summary = sanitizeMediaSummary(m.summary);
                if (m?.subType)
                    item.subType = String(m.subType);
                return item;
            })
                .filter((m) => (m.kind === 'face' ? !!m.faceId : !!(m.file || m.url || m.emojiId || m.fileId)))
            : [];
        const safeForwardIds = rememberSeenForwardIds(key, forwardIds);
        const effectiveIsOwner = Boolean(isOwner) ||
            Boolean(userId != null &&
                typeof isOwnerUser === 'function' &&
                isOwnerUser(userId, String(key || '').startsWith('wechat:') ? 'wechat' : 'qq'));
        const extraKind = typeof extraMeta?.kind === 'string' && extraMeta.kind.trim() ? extraMeta.kind.trim() : '';
        const rawDisplayStr = String(textContent ?? '');
        const rawPlainStr = String(plainContent ?? textContent ?? '');
        const longestRaw = rawPlainStr.length >= rawDisplayStr.length ? rawPlainStr : rawDisplayStr;
        const rawFullLen = Math.max(rawPlainStr.length, rawDisplayStr.length);
        const articleMd = typeof extraMeta?.articleMarkdown === 'string' ? extraMeta.articleMarkdown.trim() : '';
        const msg = {
            seq: (st.lastUnreadSeq || 0) + 1,
            messageId: msgId,
            ...(quotedMsgId ? { quotedMessageId: quotedMsgId } : {}),
            ...(extraKind ? { kind: extraKind } : {}),
            ...(extraMeta?.skipMemeSuspect === true ? { skipMemeSuspect: true } : {}),
            ...(extraMeta?.atSelf === true ? { atSelf: true } : {}),
            ...(rawFullLen > 200 ? { fullText: longestRaw.slice(0, 8000), fullChars: rawFullLen } : {}),
            ...(articleMd ? { articleMarkdown: articleMd.slice(0, 8000) } : {}),
            sender,
            userId: userId != null ? String(userId) : null,
            text: truncateText(rawDisplayStr, 200),
            plain: truncateText(rawPlainStr, 200),
            tail: truncateTextTail(rawPlainStr, 200),
            quoteTargetIsSelf: !!quoteTargetIsSelf,
            isOwner: effectiveIsOwner,
            ownerLabel: formatOwnerLabel(cfg, { key, userId, isOwner: effectiveIsOwner }),
            isSelf: false,
            media: safeMedia,
            hasMedia: safeMedia.length > 0,
            forwardIds: safeForwardIds,
            hasForward: safeForwardIds.length > 0,
            time: Date.now(),
        };
        if (receivedAt > 0) {
            Object.defineProperty(msg, 'receivedAt', { value: receivedAt });
            rememberIncomingRef(key, msg);
        }
        return {
            st,
            msg,
            key,
            plainContent,
            textContent,
            recentLimit,
            unreadLimit,
            safeMedia,
            sender,
            userId,
            quoteTargetIsSelf,
            habitEvidence,
            waitForMemory: extraMeta?.waitForMemory,
        };
    }
    return prepareIncoming;
}
function refreshTopics(st, plainContent, textContent) {
    const lowerPlain = String(plainContent ?? textContent ?? '');
    for (const t of st.activeTopics || []) {
        if (!t || typeof t !== 'object')
            continue;
        const prefix = String(t.text || '').slice(0, 10);
        const topicHit = prefix.length > 0 && lowerPlain.includes(prefix);
        const participantHit = Array.isArray(t.participants) && t.participants.some((p) => p && lowerPlain.includes(String(p)));
        if (topicHit || participantHit)
            t.lastMentionAt = Date.now();
    }
}
export function recordWakeMessage(services, runtime, recordPassive, interactionText, { st, msg, key, plainContent, textContent, recentLimit, unreadLimit, safeMedia, sender, userId, quoteTargetIsSelf, habitEvidence, waitForMemory, }) {
    const { checkOwnerChat, onOwnerPrivateIncomingV2, observeIncomingSlangReactionV2, onOwnerCrossChannelBubble, getCurrentMode, cfg, runtimeDb, saveSocialV2State, ownerContext, sqliteMemory, } = services;
    st.lastUnreadSeq = msg.seq;
    notifySessionUnreadAdvancement(st);
    st.lastIncomingAt = Date.now();
    if (checkOwnerChat(key)) {
        onOwnerPrivateIncomingV2(key, st, interactionText);
    }
    else {
        if (isPrivateSessionKey(key) && Number(st.friendProactiveUnanswered) > 0) {
            st.friendProactiveUnanswered = 0;
        }
        // 被动收到非主人/群聊消息（含全程潜水旁观）绝不消耗社交精力，仅在实际开口回复时结算
        recordPassive(key, plainContent, textContent, msg.time);
    }
    if (typeof observeIncomingSlangReactionV2 === 'function') {
        try {
            observeIncomingSlangReactionV2(key, st, interactionText);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.wake-prompt-and-scheduler:fallback:appendSocialV2Message.observeIncomingSlangReactionV2', cause);
        }
    }
    if (typeof onOwnerCrossChannelBubble === 'function') {
        try {
            onOwnerCrossChannelBubble(key, 'in', interactionText);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.wake-prompt-and-scheduler:fallback:appendSocialV2Message.onOwnerCrossChannelBubble', cause);
        }
    }
    const curMode = typeof getCurrentMode === 'function'
        ? getCurrentMode()
        : typeof currentMode !== 'undefined'
            ? currentMode
            : 'chat';
    if (st.notInGroup) {
        st.notInGroup = false;
        st.bootstrapSent = false;
        st.mutedUntil = 0;
        st.postMuteWaitExplicitAt = false;
        if (curMode === 'reserved2')
            runtime().scheduleProactiveCheckV2(key);
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    st.recentMessages.push(msg);
    if (st.recentMessages.length > recentLimit)
        st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    st.unread.push(msg);
    if (st.unread.length > unreadLimit)
        st.unread.splice(0, st.unread.length - unreadLimit);
    refreshTopics(st, plainContent, textContent);
    const groupSession = isGroupSessionKey(key);
    const bfImages = canBackfillVision(cfg) && groupSession ? pickBackfillableImages(safeMedia) : [];
    if (bfImages.length > 0 && runtimeDb) {
        msg.visionStatus = 'failed';
        try {
            const enqueued = runtimeDb.enqueueTask({
                lane: 'slow',
                taskType: 'vision_backfill',
                scope: key,
                dedupeKey: `vision:${key}:${msg.messageId || msg.seq}`,
                payload: {
                    key,
                    messageId: msg.messageId,
                    seq: msg.seq,
                    sender,
                    userId: msg.userId,
                    contextText: msg.plain,
                    items: bfImages,
                },
                priority: 40,
            });
            if (enqueued?.ok)
                msg.visionStatus = 'queued';
        }
        catch (cause) {
            fallbackChannel.publish('bridge.wake-prompt-and-scheduler:notify:appendSocialV2Message.enqueueTask', cause);
        }
    }
    // Social history is restored before pending L0 recovery. The legacy importer
    // must not replay modern inbox rows, especially those excluded by policy.
    const remember = cfg.socialV2?.memoryV2?.enabled !== false && !ownerContext?.isTargetKey?.(key);
    if (waitForMemory || !remember)
        Object.assign(msg, { skipMemoryBackfill: true });
    saveSocialV2State({ key });
    if (remember) {
        const evNick = sender === '私聊' ? '' : sender;
        const event = {
            scope: key,
            groupId: groupSession ? parsePlatformKey(key)?.id || '' : '',
            userId: userId != null ? String(userId) : '',
            nickname: evNick,
            text: interactionText,
            isSelf: false,
            isDirectToBot: Boolean(quoteTargetIsSelf),
            ...(msg.atSelf === true ? { atSelf: true } : {}),
            habitEvidence,
            ts: msg.time,
        };
        if (waitForMemory && sqliteMemory.recordEventAsync)
            waitForMemory(sqliteMemory.recordEventAsync({ ...event, messageId: msg.messageId }).catch(() => {
                fallbackChannel.publish('bridge.wake-inbox:memory-write', new Error('L0 事件未能持久化'));
            }));
        else
            sqliteMemory.recordEvent(event);
    }
    return msg;
}
