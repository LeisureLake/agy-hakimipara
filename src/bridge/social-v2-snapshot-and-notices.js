import { notifySessionUnreadAdvancement } from '../v5/session-activity.js';
import { detectModelRefusalOutput } from '../v5/reply-output-guard.js';
import { formatOwnerLabel } from './config-and-token-guard.js';
import { normalizeLongMessageFoldConfig } from '../qq-model-view.js';
import { createMessageHistory, restoreSkippedTrigger } from './v5-snapshot-history.js';
import { createGroupNotices } from './v5-snapshot-groups.js';
import { createImageCache } from './v5-snapshot-images.js';
function normalizeSnapshotDeps(services) {
    const { botLoopGuard = null, STATE_DIR, SEND_TIMEOUT_MS, getCfg, getCurrentMode, getSocialV2, getSelfUserId, getSelfDisplayName, getWechatSelfName = null, getBot, getBotForKey, getJoinRequestManager, wechatHealth, appendActivity, log, } = services.noticeRuntime;
    const { getCachedSelfGroupCard = null, getGroupNameByKey = null, saveSocialV2State, cancelSocialTimers, resolveGroupMemberName, } = services.bindings;
    const { sqliteMemory, semanticAux, companionState, extensionManager, factCheckStore, trpgStore = null, pendingFactCheckByKey, getSocialV2State, recordSlangUsedOnSendV2 = null, } = services.noticeMemory;
    const { groupWelcomeTracker, parsePlatformKey, isGroupSessionKey, convKey, canonicalV2Key, allowed, modeAllowed, shouldBlockSilentReply, sanitizeDisplayName, isLiftBanEvent, shouldWelcomeGroupSession, } = services.noticeGroups;
    const { isOwnerQqSessionKey, isOwnerChatSessionKey = isOwnerQqSessionKey, onOwnerPrivateIncomingV2, onOwnerPrivateSentV2, onOwnerCrossChannelBubble = null, redactKnownTokensOnly, resolveSessionRole, ownerContext = null, } = services.noticeOwner;
    const { recordSmartChimeReply, clearSocialV2Timers, drainPromptQueue, appendSocialV2Message, scheduleWakeV2, captureSendGuard, text, withTimeout, rememberSelfSentMessageId, suggestQuietMsV2, } = services.noticeDelivery;
    const { describeAge, compactModelMessage, findMessageMedia, fetchMediaData, preferAnimatedVideo = () => false, v2ToolEnabled, } = services.noticeContext;
    return {
        botLoopGuard,
        STATE_DIR,
        SEND_TIMEOUT_MS,
        getCfg,
        getCurrentMode,
        getSocialV2,
        getSelfUserId,
        getSelfDisplayName,
        getWechatSelfName,
        getCachedSelfGroupCard,
        getGroupNameByKey,
        getBot,
        getBotForKey,
        getJoinRequestManager,
        wechatHealth,
        sqliteMemory,
        semanticAux,
        companionState,
        extensionManager,
        factCheckStore,
        trpgStore,
        pendingFactCheckByKey,
        groupWelcomeTracker,
        parsePlatformKey,
        isGroupSessionKey,
        convKey,
        canonicalV2Key,
        allowed,
        modeAllowed,
        shouldBlockSilentReply,
        getSocialV2State,
        saveSocialV2State,
        isOwnerQqSessionKey,
        isOwnerChatSessionKey,
        onOwnerPrivateIncomingV2,
        onOwnerPrivateSentV2,
        onOwnerCrossChannelBubble,
        recordSlangUsedOnSendV2,
        recordSmartChimeReply,
        redactKnownTokensOnly,
        resolveSessionRole,
        clearSocialV2Timers,
        cancelSocialTimers,
        drainPromptQueue,
        resolveGroupMemberName,
        sanitizeDisplayName,
        appendSocialV2Message,
        scheduleWakeV2,
        captureSendGuard,
        text,
        withTimeout,
        rememberSelfSentMessageId,
        describeAge,
        compactModelMessage,
        findMessageMedia,
        fetchMediaData,
        preferAnimatedVideo,
        v2ToolEnabled,
        suggestQuietMsV2,
        isLiftBanEvent,
        shouldWelcomeGroupSession,
        ownerContext,
        appendActivity,
        log,
    };
}
export function createSnapshotAndNoticesRuntime(input) {
    return assembleSnapshotAndNoticesRuntime({
        noticeRuntime: input,
        noticeMemory: input,
        noticeOwner: input,
        noticeGroups: input,
        noticeDelivery: input,
        noticeContext: input,
        bindings: input,
    });
}
export function assembleSnapshotAndNoticesRuntime(services) {
    const deps = normalizeSnapshotDeps(services);
    const { getCfg, getSelfUserId, getSelfDisplayName, isGroupSessionKey, getSocialV2State, isOwnerQqSessionKey, isOwnerChatSessionKey, describeAge, compactModelMessage, v2ToolEnabled, ownerContext, } = deps;
    const { appendSocialV2PokeImpl } = createPokeRecorder(deps);
    const { createReadCursor, readThroughSeqV2, noteModelMessagesV2, requestedReadThroughSeqV2, acknowledgeMessagesV2, recordExtensionHistoryV2, recordSentMessagesV2, } = createMessageHistory(deps);
    const { hasAtAllWithoutExplicitSelf, groupMutedFallback, isGroupMutedNow, markGroupMuted, handleGroupBanNotice, handleGroupIncreaseNotice, handleGroupDecreaseNotice, } = createGroupNotices({ moderation: deps, welcome: deps }, recordSentMessagesV2);
    const { localClockText, timeSenseCfg, wakeReasonSeq, findV2MessageBySeq, buildTimeSenseLine } = createTimeSense(deps);
    const { replyTimingV2, selfIdentityTextV2 } = createSelfIdentity(deps);
    const { warmIncomingMediaForWake, preCacheWakeSnapshotImages } = createImageCache(deps);
    const { buildWakeSnapshotV2 } = createWakeSnapshot({
        getCfg,
        getSelfUserId,
        getSelfDisplayName,
        isGroupSessionKey,
        getSocialV2State,
        isOwnerQqSessionKey,
        isOwnerChatSessionKey,
        describeAge,
        compactModelMessage,
        v2ToolEnabled,
        ownerContext,
        createReadCursor,
        localClockText,
        wakeReasonSeq,
    });
    return {
        appendSocialV2PokeImpl,
        recordSentMessagesV2,
        recordExtensionHistoryV2,
        hasAtAllWithoutExplicitSelf,
        groupMutedFallback,
        isGroupMutedNow,
        markGroupMuted,
        handleGroupBanNotice,
        handleGroupIncreaseNotice,
        handleGroupDecreaseNotice,
        readThroughSeqV2,
        noteModelMessagesV2,
        requestedReadThroughSeqV2,
        acknowledgeMessagesV2,
        localClockText,
        timeSenseCfg,
        wakeReasonSeq,
        findV2MessageBySeq,
        buildTimeSenseLine,
        warmIncomingMediaForWake,
        preCacheWakeSnapshotImages,
        buildWakeSnapshotV2,
        replyTimingV2,
        selfIdentityTextV2,
    };
}
function createPokeRecorder(deps) {
    const { getCfg, getSocialV2State, isOwnerChatSessionKey, isOwnerQqSessionKey, onOwnerPrivateIncomingV2, saveSocialV2State, } = deps;
    function appendSocialV2PokeImpl(key, { sender, userId, targetId, targetIsSelf, isOwner = false, groupId = null, action = '', suffix = '' }) {
        const cfg = getCfg();
        const st = getSocialV2State(key);
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
        const actor = String(sender || userId || '未知');
        const target = targetIsSelf ? '你' : String(targetId || '未知');
        const actionText = action ? String(action) : '拍了拍';
        const suffixText = suffix ? ` ${String(suffix)}` : '';
        const msgText = `[拍一拍] ${actor} ${actionText} ${target}${suffixText}`.slice(0, 200);
        const msg = {
            seq: (st.lastUnreadSeq || 0) + 1,
            messageId: null,
            sender: actor,
            userId: userId != null ? String(userId) : null,
            text: msgText,
            plain: msgText,
            tail: msgText,
            kind: 'poke',
            quoteTargetIsSelf: !!targetIsSelf,
            isOwner: !!isOwner,
            ownerLabel: formatOwnerLabel(cfg, { key, userId, isOwner: !!isOwner }),
            isSelf: false,
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            poke: {
                targetId: targetId != null ? String(targetId) : null,
                targetIsSelf: !!targetIsSelf,
                groupId: groupId != null ? String(groupId) : null,
            },
            time: Date.now(),
        };
        st.lastUnreadSeq = msg.seq;
        notifySessionUnreadAdvancement(st);
        st.lastIncomingAt = Date.now();
        if ((typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey)(key)) {
            onOwnerPrivateIncomingV2(key, st, msgText);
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
        saveSocialV2State({ key });
        return msg;
    }
    return { appendSocialV2PokeImpl };
}
function createTimeSense(deps) {
    const { getCfg, describeAge } = deps;
    const pad2 = (n) => (n < 10 ? `0${n}` : String(n));
    function localClockText(ms) {
        const d = new Date(Number(ms));
        if (!Number.isFinite(d.getTime()))
            return '';
        return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    function timeSenseCfg() {
        const wake = getCfg().socialV2?.wake ?? {};
        const boundedMin = (value, fallback, min, max) => {
            const n = Number(value);
            return Number.isFinite(n) && n >= min ? Math.min(max, Math.round(n)) : fallback;
        };
        const chatMin = boundedMin(wake.staleChatMinutes, 10, 1, 600);
        const silentMin = Math.max(chatMin, boundedMin(wake.staleSilentMinutes, 120, 5, 2880));
        return { chatMin, silentMin };
    }
    function wakeReasonSeq(reason) {
        const match = /@seq(\d+)$/.exec(String(reason ?? '').trim());
        if (!match)
            return null;
        const seq = Number(match[1]);
        return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
    }
    function findV2MessageBySeq(st, seq) {
        if (!st || !Number.isSafeInteger(seq))
            return null;
        for (const list of [st.unread, st.recentMessages]) {
            const hit = (Array.isArray(list) ? list : []).find((m) => m && m.seq === seq);
            if (hit)
                return hit;
        }
        return null;
    }
    function buildTimeSenseLine(st, opts = {}) {
        const now = Date.now();
        const newest = [...(Array.isArray(st.unread) ? st.unread : [])].reverse().find((m) => m && !m.isSelf) ||
            [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf) ||
            null;
        if (!newest)
            return '';
        const ageText = describeAge(newest.time, now);
        if (!ageText)
            return '';
        const { chatMin, silentMin } = timeSenseCfg();
        const sender = String(newest.sender || '未知');
        const ageMin = Math.max(0, Math.floor((now - Number(newest.time)) / 60000));
        const staleNow = ageMin >= chatMin;
        const tooOld = ageMin >= silentMin;
        if (opts?.thinShell) {
            return `【当前时间】${localClockText(now)}（最新消息：${sender}，${ageText}前，${localClockText(newest.time)}）。\n\n`;
        }
        if (opts?.compact && !staleNow) {
            return `【时间】现在 ${localClockText(now)}；最新来自「${sender}」（${ageText}前，${localClockText(newest.time)}）。\n\n`;
        }
        const lines = [
            `【时间感：先看消息多旧，再决定怎么开口】现在 ${localClockText(now)}；最新一条来自「${sender}」，是 ${ageText} 之前发的（${localClockText(newest.time)}）。`,
            '- 消息里的 at 是本地时间、ago 是距现在多久；开口前先确认最新那条的 ago，不要凭感觉当成"刚刚"。',
            `- ${chatMin} 分钟以内：正常接，当实时对话。`,
        ];
        if (silentMin > chatMin) {
            lines.push(`- ${chatMin}～${silentMin} 分钟：可以接，但别用"刚""哈哈哈刚看到"这类实时语气；先确认这个话题还在不在、对方还在不在。`);
        }
        lines.push(`- 超过 ${silentMin} 分钟：默认不回，直接 qq_mark_read 收尾；只有当那条明确是找你/提问你、而且回答现在仍然有用时才回，并且开头要带时间感（"这条我才看到""过了挺久才看到"）。`);
        if (staleNow) {
            lines.push(`⚠️ 本次属于「旧账」：最新消息已经是 ${ageText} 前，${tooOld ? `超过 ${silentMin} 分钟` : `超过 ${chatMin} 分钟`}。不要用秒回语气，也不要把别人的旧话题当现在的事接。`);
        }
        return `${lines.join('\n')}\n\n`;
    }
    return { localClockText, timeSenseCfg, wakeReasonSeq, findV2MessageBySeq, buildTimeSenseLine };
}
function createSelfIdentity(deps) {
    const { getCfg, suggestQuietMsV2, parsePlatformKey, isGroupSessionKey, getGroupNameByKey, getWechatSelfName, wechatHealth, getSelfDisplayName, getSelfUserId, getCachedSelfGroupCard, } = deps;
    function replyTimingV2(st) {
        const cfg = getCfg();
        const minimum = Number(cfg.socialV2?.wait?.minQuietAfterNewMs);
        const minQuietMs = Number.isFinite(minimum) ? Math.max(0, minimum) : 10000;
        const maxQuietMs = Math.max(minQuietMs, Math.min(120000, Number(cfg.socialV2?.wait?.maxMs) || 600000));
        const quietMs = Math.min(maxQuietMs, Math.max(minQuietMs, Math.round(suggestQuietMsV2(st)) || 0));
        const value = Number(st.lastIncomingAt);
        const elapsedMs = Number.isFinite(value) && value > 0 ? Math.max(0, Date.now() - value) : 0;
        return { purpose: 'reply', quietMs, remainingQuietMs: Math.max(0, quietMs - elapsedMs) };
    }
    function selfIdentityTextV2(key = '') {
        const parsedKey = key && typeof parsePlatformKey === 'function' ? parsePlatformKey(key) : null;
        const isWechat = parsedKey?.platform === 'wechat' ||
            String(key || '')
                .trim()
                .toLowerCase()
                .startsWith('wechat:');
        const isGroup = Boolean(key) && isGroupSessionKey(key);
        const groupName = isGroup && typeof getGroupNameByKey === 'function' ? String(getGroupNameByKey(key) || '').trim() : '';
        if (isWechat) {
            const wxName = String((typeof getWechatSelfName === 'function' ? getWechatSelfName() : '') ||
                wechatHealth?.nickname ||
                getCfg?.()?.wechat?.selfName ||
                getSelfDisplayName() ||
                '').trim();
            if (!wxName && !groupName)
                return '';
            if (!wxName) {
                return `【你的身份】当前所在微信群是「${groupName}」；被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人。\n\n`;
            }
            const groupPrefix = groupName ? `当前微信群「${groupName}」中，` : '';
            return `【你的身份】${groupPrefix}你在微信上的昵称是「${wxName}」。消息里出现「@${wxName}」、有人叫「${wxName}」、或引用你的消息，指的都是你 —— 不要当成别人。\n\n`;
        }
        const name = String(getSelfDisplayName() || '').trim();
        const id = String(getSelfUserId() || '').trim();
        const groupCard = isGroup && typeof getCachedSelfGroupCard === 'function'
            ? String(getCachedSelfGroupCard(key) || '').trim()
            : '';
        if (!name && !id && !groupCard)
            return '';
        const idText = id ? `（QQ ${id}）` : '';
        const mentionTarget = id ? ` ${id} ` : '你的 QQ 号';
        const hasDistinctCard = Boolean(groupCard && (!name || groupCard.toLowerCase() !== name.toLowerCase()));
        const groupPrefix = groupName ? `当前群「${groupName}」中，` : '';
        if (hasDistinctCard) {
            const nickPart = name ? `，QQ 昵称是「${name}」` : '';
            const callNames = name
                ? `「@${groupCard}」「@${name}」、有人叫「${groupCard}」或「${name}」`
                : `「@${groupCard}」或有人叫「${groupCard}」`;
            return `【你的身份】${groupPrefix}你的群名片是「${groupCard}」${nickPart}${idText}。消息里出现${callNames}、或引用你的消息，指的都是你 —— 不要当成别人；at/引用段里带${mentionTarget}就是在叫你。\n\n`;
        }
        const displayName = groupCard || name;
        const label = displayName ? `「${displayName}」` : '（昵称未取到）';
        const callBits = displayName
            ? `消息里出现「@${displayName}」、有人叫「${displayName}」、或引用你的消息，指的都是你 —— 不要当成别人`
            : '被 @、被叫到你的昵称、或引用你的消息，指的都是你 —— 不要当成别人';
        const whereText = groupName ? `你在当前群「${groupName}」的群名片/昵称是` : '你在 QQ 上的昵称是';
        return `【你的身份】${whereText}${label}${idText}。${callBits}；at/引用段里带${mentionTarget}就是在叫你。\n\n`;
    }
    return { replyTimingV2, selfIdentityTextV2 };
}
function createWakeSnapshot(deps) {
    function buildWakeSnapshotV2(key, opts = {}) {
        const window = createWakeWindow(deps, key, opts);
        if (!window)
            return null;
        const { st, packet } = window;
        collectUnread(window);
        collectRecent(window);
        const lastFb = st.lastDeliveryFeedback;
        if (lastFb && Date.now() - (Number(lastFb.at) || 0) <= 10 * 60 * 1000) {
            if (lastFb.mode === 'voice')
                packet.lastSelfDelivery = '语音条';
            else if (lastFb.mode === 'voice_fallback_text')
                packet.lastSelfDelivery = '文字（语音超时自动降级）';
        }
        return packet;
    }
    return { buildWakeSnapshotV2 };
}
function createWakeWindow(deps, key, opts) {
    const { getCfg, getSocialV2State, isOwnerChatSessionKey, isOwnerQqSessionKey, isGroupSessionKey, createReadCursor, describeAge, localClockText, compactModelMessage, v2ToolEnabled, } = deps;
    const context = getCfg().socialV2?.context ?? {};
    if (context.inlineWakeMessages === false || (!v2ToolEnabled('getUnread') && !v2ToolEnabled('getRecent')))
        return null;
    const st = getSocialV2State(key);
    const minRecentAfterSeq = Math.max(0, Number(opts?.minRecentAfterSeq) || 0);
    const bounded = (name, fallback, min, max) => {
        const value = Number(context[name] ?? fallback);
        return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
    };
    const maxChars = Math.min(bounded('wakeMaxChars', 6000, 500, 20000), opts.snapshotLimit || Infinity);
    const maxUnread = bounded('wakeMessageLimit', 12, 1, 100);
    const maxRecent = bounded('wakeRecentLimit', 4, 0, 20);
    const now = Date.now();
    const isOwnerSessionForFold = Boolean((typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey)?.(key)) &&
        !isGroupSessionKey(key);
    const longMessageFold = normalizeLongMessageFoldConfig(context.longMessageFold);
    const modelMsgOpts = { now, longMessageFold, isOwnerPrivate: isOwnerSessionForFold };
    let cursor = createReadCursor(st);
    const newestIncoming = st.unread.findLast((m) => m && !m.isSelf);
    const newestAgo = newestIncoming ? describeAge(newestIncoming.time, now) : '';
    const packet = {
        messages: [],
        recent: [],
        now: localClockText(now),
        ...(newestAgo ? { newestAgo } : {}),
        unreadCount: st.unread.length,
        includedUnreadCount: 0,
        readThroughSeq: cursor.through,
        partial: st.unread.length > 0,
    };
    // 数组括号已计入空包。每条只序列化一次，另计逗号、计数位数和 true/false 的长度差。
    let chars = JSON.stringify(packet).length;
    const tryAdd = (field, msg) => {
        const item = compactModelMessage(msg, modelMsgOpts);
        const count = packet.messages.length + (field === 'messages' ? 1 : 0);
        const through = cursor.preview(item?.seq);
        const partial = field === 'recent' ? packet.partial : count < st.unread.length;
        const size = chars +
            JSON.stringify([item]).length -
            2 +
            (packet[field].length ? 1 : 0) +
            String(count).length -
            String(packet.includedUnreadCount).length +
            String(through).length -
            String(packet.readThroughSeq).length +
            String(partial).length -
            String(packet.partial).length;
        if (size > maxChars)
            return false;
        cursor.add(item?.seq);
        packet[field].push(item);
        packet.includedUnreadCount = count;
        packet.readThroughSeq = cursor.through;
        packet.partial = partial;
        chars = size;
        return true;
    };
    return {
        deps,
        key,
        opts,
        st,
        packet,
        maxChars,
        maxRecent,
        maxUnread,
        minRecentAfterSeq,
        modelMsgOpts,
        tryAdd,
        get cursor() {
            return cursor;
        },
        resetCursor() {
            cursor = createReadCursor(st);
            packet.readThroughSeq = cursor.through;
        },
        recount() {
            chars = JSON.stringify(packet).length;
        },
    };
}
function resolveWakeTriggerIdx({ st, opts, maxUnread, deps }) {
    const { wakeReasonSeq, getSelfDisplayName, getSelfUserId } = deps;
    if (!st.unread.length)
        return -1;
    const explicitSeq = Number(opts?.triggerSeq || wakeReasonSeq(opts?.wakeReason) || 0) || 0;
    if (explicitSeq > 0) {
        const idx = st.unread.findIndex((m) => m && m.seq === explicitSeq);
        if (idx >= 0)
            return idx;
    }
    const rawReason = String(opts?.wakeReason || '').trim();
    if (!rawReason)
        return -1;
    const reasonBase = rawReason.split(/[:@]/)[0];
    if (st.unread.length <= maxUnread)
        return -1;
    if (reasonBase === 'atMention') {
        const selfNick = String(getSelfDisplayName?.() || '').trim();
        const selfId = String(getSelfUserId?.() || '').trim();
        const idx = st.unread.findLastIndex((m) => {
            if (!m || m.isSelf)
                return false;
            if (m.quoteTargetIsSelf || m.atSelf)
                return true;
            const t = String(m.text || m.plain || '');
            if (selfNick && t.includes(`@${selfNick}`))
                return true;
            if (selfId && t.includes(`@${selfId}`))
                return true;
            return false;
        });
        if (idx >= 0)
            return idx;
    }
    else if (reasonBase === 'poke') {
        const idx = st.unread.findLastIndex((m) => m && /\[拍一拍\]/.test(String(m.text || '')));
        if (idx >= 0)
            return idx;
    }
    else if (reasonBase === 'group_increase') {
        const idx = st.unread.findLastIndex((m) => m && /\[新人入群\]/.test(String(m.text || '')));
        if (idx >= 0)
            return idx;
    }
    else if (['fact_check', 'fact_check_auto', 'trpg_crit', 'tabletop_host'].includes(reasonBase)) {
        const idx = st.unread.findLastIndex((m) => m && !m.isSelf);
        if (idx >= 0)
            return idx;
    }
    // 常规多未读唤醒（积压超过单次窗口）：优先聚焦含最新消息的尾部窗口，避免回复几分钟前的旧消息答非所问
    if (maxUnread >= 4) {
        const lastNonSelf = st.unread.findLastIndex((m) => m && !m.isSelf);
        return lastNonSelf >= 0 ? lastNonSelf : st.unread.length - 1;
    }
    return -1;
}
// A snapshot may be speculative, truncated or in flight. Only confirmed model
// visibility releases an anchor. Keep the guard scoped to the live unread buffer.
const pendingTriggers = new WeakMap();
function protectWakeTrigger(st, index) {
    const pending = pendingTriggers.get(st) ?? new Set();
    if (pending.size) {
        const buffered = new Set(st.unread.map(m => m.seq));
        for (const seq of pending) {
            if (!buffered.has(seq) || st.modelSeenSeqs?.has(seq))
                pending.delete(seq);
        }
    }
    const trigger = st.unread[index];
    if (trigger && !st.modelSeenSeqs?.has(trigger.seq))
        pending.add(trigger.seq);
    pendingTriggers.set(st, pending);
    return pending;
}
function planAnchoredWindow(window, target, pending) {
    const { st, packet, modelMsgOpts, maxChars, deps } = window;
    const preview = deps.createReadCursor(st);
    const older = st.unread.slice(0, target);
    const deferred = [];
    for (const [i, row] of older.entries()) {
        if (pending.has(row.seq))
            deferred.push(i);
        else
            preview.add(row.seq);
    }
    const picked = new Map();
    let skipped = older.length - deferred.length;
    let chars = 0;
    function include(index) {
        const row = st.unread[index];
        const item = deps.compactModelMessage(row, modelMsgOpts);
        const through = preview.preview(item.seq);
        const remaining = index < target && !pending.has(row.seq) ? skipped - 1 : skipped;
        const nextChars = chars + JSON.stringify([item]).length - 2 + (picked.size ? 1 : 0);
        const header = JSON.stringify({
            ...packet, includedUnreadCount: picked.size + 1, readThroughSeq: through,
            partial: through < st.lastUnreadSeq, ...(remaining ? { skippedOlderUnreadCount: remaining } : {}),
        });
        if (header.length + nextChars > maxChars)
            return false;
        preview.add(item.seq);
        picked.set(index, item);
        skipped = remaining;
        chars = nextChars;
        return true;
    }
    return { picked, older, deferred, include };
}
function fillAnchoredUnreadWindow(window, target, pending) {
    const { st, maxUnread, packet, cursor } = window;
    const { picked, older, deferred, include } = planAnchoredWindow(window, target, pending);
    if (!include(target))
        return false;
    // Spend spare capacity on previously omitted questions before ordinary context.
    for (const index of deferred) {
        if (picked.size >= maxUnread)
            break;
        include(index);
    }
    for (let i = target + 1; i < st.unread.length && picked.size < maxUnread; i++) {
        if (!include(i))
            break;
    }
    for (let i = target - 1; i >= 0 && picked.size < maxUnread; i--) {
        if (pending.has(older[i].seq))
            continue;
        if (!include(i))
            break;
    }
    const skipped = older.filter((row, i) => !picked.has(i) && !pending.has(row.seq));
    for (const row of skipped)
        cursor.add(row.seq);
    packet.messages = [...picked.keys()].sort((a, b) => a - b).map(i => picked.get(i));
    for (const item of packet.messages)
        cursor.add(item.seq);
    packet.includedUnreadCount = packet.messages.length;
    packet.readThroughSeq = cursor.through;
    packet.partial = cursor.through < st.lastUnreadSeq;
    if (skipped.length) {
        packet.skippedOlderUnreadCount = skipped.length;
        Object.defineProperty(packet, '_skippedUnreadMsgs', {
            // Another wake can claim a trigger before this delivery is confirmed.
            get: () => skipped.filter(row => !pending.has(row.seq)),
            enumerable: false,
            configurable: true,
        });
    }
    window.recount();
    return true;
}
function collectUnread(window) {
    const { st, packet, maxUnread, tryAdd, deps: { v2ToolEnabled, createReadCursor }, } = window;
    if (v2ToolEnabled('getUnread')) {
        const triggerIdx = resolveWakeTriggerIdx(window);
        const pending = protectWakeTrigger(st, triggerIdx);
        const trigger = st.unread[triggerIdx];
        if (trigger && restoreSkippedTrigger(st, trigger.seq)) {
            window.resetCursor();
            window.recount();
        }
        const shouldFocusTail = triggerIdx >= maxUnread;
        let anchoredOk = false;
        if (shouldFocusTail) {
            anchoredOk = fillAnchoredUnreadWindow(window, triggerIdx, pending);
        }
        if (!anchoredOk) {
            for (const msg of st.unread.slice(0, maxUnread))
                if (!tryAdd('messages', msg))
                    break;
            // 若因 maxChars 预算截断导致触发消息被前面的超长卡片挤出，回退聚焦包含触发消息的最新窗口
            if (triggerIdx >= 0 && triggerIdx < st.unread.length) {
                const trigSeq = st.unread[triggerIdx]?.seq;
                const includedTrigger = packet.messages.some((m) => m && m.seq === trigSeq);
                if (!includedTrigger) {
                    packet.messages = [];
                    packet.includedUnreadCount = 0;
                    packet.readThroughSeq = createReadCursor(st).through;
                    packet.partial = st.unread.length > 0;
                    // 重建干净游标后再聚焦窗口
                    window.resetCursor();
                    if (!fillAnchoredUnreadWindow(window, triggerIdx, pending)) {
                        window.recount();
                        for (const msg of st.unread.slice(0, maxUnread))
                            if (!tryAdd('messages', msg))
                                break;
                    }
                }
            }
        }
    }
}
function collectRecent(window) {
    const { st, opts, packet, key, maxRecent, minRecentAfterSeq, tryAdd, deps: { v2ToolEnabled, ownerContext }, } = window;
    if (v2ToolEnabled('getRecent') && maxRecent > 0) {
        const unread = new Set(st.unread.map((m) => m.seq));
        const baseRecent = ownerContext?.isTargetKey?.(key)
            ? ownerContext.filterMessagesForScope(key, st.recentMessages)
            : st.recentMessages;
        let recentCandidates = baseRecent.filter((m) => (!m?.isSelf || !detectModelRefusalOutput(m.plain || m.text)) &&
            (!Number.isSafeInteger(m.seq) || !unread.has(m.seq)) &&
            (!minRecentAfterSeq ||
                (Number.isSafeInteger(m.seq) && m.seq > minRecentAfterSeq) ||
                (m.isSelf === true && Number.isSafeInteger(m.afterSeq) && m.afterSeq >= minRecentAfterSeq)));
        const deltaSeen = !minRecentAfterSeq && opts?.deltaSeenSeqs instanceof Set && opts.deltaSeenSeqs.size > 0
            ? opts.deltaSeenSeqs
            : null;
        if (deltaSeen) {
            const anchorKeep = Math.max(0, Math.min(maxRecent, Number(opts?.deltaAnchorRecent ?? 2) || 0));
            const seenAnchors = anchorKeep
                ? recentCandidates.filter((m) => Number.isSafeInteger(m?.seq) && deltaSeen.has(m.seq)).slice(-anchorKeep)
                : [];
            const anchorSet = new Set(seenAnchors);
            recentCandidates = recentCandidates.filter((m) => !Number.isSafeInteger(m?.seq) || !deltaSeen.has(m.seq) || anchorSet.has(m));
        }
        const extWatermark = Math.max(Number(st.lastDeliveredExtSeq) || 0, minRecentAfterSeq);
        const unseenExt = recentCandidates.filter((m) => m?.extensionEvent === true && Number.isSafeInteger(m.seq) && m.seq > extWatermark);
        let recent = recentCandidates.slice(-maxRecent);
        if (unseenExt.length > 0) {
            const tailSet = new Set(recent);
            const merged = [...unseenExt.filter((m) => !tailSet.has(m)), ...recent]
                .sort((a, b) => (Number(a?.seq) || 0) - (Number(b?.seq) || 0))
                .slice(-Math.max(maxRecent, 20));
            recent = merged;
        }
        for (const msg of recent.reverse())
            if (!tryAdd('recent', msg))
                break;
        packet.recent.reverse();
    }
}
