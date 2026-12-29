/**
 * 抖音有限自主观看、兴趣沉淀与观看日报引擎 (src/douyin-watch.js)
 *
 * 参考 dsh-douyin-agent 有限自主观看与严格安全护栏设计：
 * - 北京时间每日允许时段限制（防半夜刷屏失控）
 * - 单轮定时上限（默认 10 分钟，到点停止观看、尝试暂停已连接页面并生成日报）
 * - 遇到登录框或验证码/滑块立即安全停机并提示用户手动操作，绝不绕过
 * - 兴趣与观看记录仅基于实际观察过的视频，可同步趣事到跨端共享记忆（QQ 群自然提及）
 */
import { normalizeMentionInputs } from './douyin-cdp.js';
import { SENSITIVE_RE } from './sensitive.js';
import { evaluateReplyGuard } from './v5/reply-output-guard.js';
import { DEFAULT_DOUYIN_CONFIG, normalizeDouyinConfig, extractDouyinVideoId, getBeijingDateParts, isWithinBeijingWindow, cleanShortText, } from './v5/douyin-policy.js';
import { createWatchSession } from './v5/douyin-history.js';
import { createAudioCapture, createPlayback } from './v5/douyin-playback.js';
import { createChatPoller } from './v5/douyin-poller.js';
export { DEFAULT_DOUYIN_CONFIG, normalizeDouyinConfig, extractDouyinVideoId, getBeijingDateParts, isWithinBeijingWindow, };
function createForwarding({ getConfig, ensureLedgerToday, cdp, runtime, saveState, getLedgerSummary, pushLedgerRecord }) {
    async function forwardVideoToFriend({ recipientName = '' } = {}, nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return { ok: false, reason: 'disabled', error: '刷抖音功能已在设置中关闭' };
        if (!cfg.allowForwardVideo)
            return { ok: false, reason: 'switch_off', error: '站内转发视频开关未开启（默认关闭）' };
        if (ledger.pausedReason) {
            return {
                ok: false,
                paused: true,
                reason: 'circuit_breaker',
                pausedReason: ledger.pausedReason,
                error: `站内外发已熔断暂停：${ledger.pausedReason}`,
            };
        }
        const target = cleanShortText(recipientName, 40);
        if (!target || !cfg.allowedFriends.includes(target)) {
            return { ok: false, reason: 'not_whitelisted', error: `好友「${target || '(空)'}」不在许可好友白名单内` };
        }
        if (ledger.forwards >= cfg.dailyForwardLimit) {
            return {
                ok: false,
                reason: 'daily_limit',
                error: `今日站内转发已达上限 (${ledger.forwards}/${cfg.dailyForwardLimit})`,
            };
        }
        const curLiveState = typeof cdp?.getPageState === 'function' ? await cdp.getPageState().catch(() => runtime.lastState) : runtime.lastState;
        if (curLiveState)
            runtime.lastState = curLiveState;
        if (curLiveState?.isLive) {
            return {
                ok: false,
                blocked: true,
                reason: 'live_readonly',
                error: '当前处于只读看直播模式，已禁止自动发直播弹幕、评论或转发',
            };
        }
        const res = await cdp.forwardCurrentVideo(target);
        if (res?.state)
            runtime.lastState = res.state;
        if (!res?.ok) {
            if (res?.uncertain) {
                ledger.pausedReason = cleanShortText(res.error || '转发结果不确定，已自动熔断停止', 200);
                saveState();
            }
            return {
                ok: false,
                uncertain: Boolean(res?.uncertain),
                blocked: Boolean(res?.blocked),
                paused: Boolean(ledger.pausedReason),
                pausedReason: ledger.pausedReason,
                reason: res?.reason || 'forward_failed',
                error: res?.error || '转发失败',
                ledger: getLedgerSummary(nowMs),
            };
        }
        ledger.forwards += 1;
        pushLedgerRecord({
            type: 'forward',
            recipient: target,
            url: res?.state?.canonicalUrl || res?.state?.url || '',
        });
        saveState();
        return {
            ok: true,
            recipient: target,
            ledger: getLedgerSummary(nowMs),
            state: res?.state || null,
        };
    }
    return forwardVideoToFriend;
}
function createGreeting({ getConfig, ensureLedgerToday, getRoleName, hasKnownTokenFragment, cdp, runtime, saveState, getLedgerSummary, pushLedgerRecord, }) {
    async function sendSparkGreeting({ recipientName = '', customText = '' } = {}, nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return { ok: false, reason: 'disabled', error: '刷抖音功能已在设置中关闭' };
        if (!cfg.allowSparkGreeting)
            return { ok: false, reason: 'switch_off', error: '自动续火花问候开关未开启（默认关闭）' };
        if (ledger.pausedReason) {
            return {
                ok: false,
                paused: true,
                reason: 'circuit_breaker',
                pausedReason: ledger.pausedReason,
                error: `站内外发已熔断暂停：${ledger.pausedReason}`,
            };
        }
        const target = cleanShortText(recipientName, 40);
        if (!target || !cfg.allowedFriends.includes(target)) {
            return { ok: false, reason: 'not_whitelisted', error: `好友「${target || '(空)'}」不在许可好友白名单内` };
        }
        if (ledger.sparkedFriends.includes(target)) {
            return {
                ok: false,
                reason: 'duplicate_daily_spark',
                error: `今日已向「${target}」发送过续火花问候，禁止同日重复`,
            };
        }
        if (ledger.sparks >= cfg.dailySparkLimit) {
            return {
                ok: false,
                reason: 'daily_limit',
                error: `今日续火花问候已达上限 (${ledger.sparks}/${cfg.dailySparkLimit})`,
            };
        }
        const text = cleanShortText(customText || `${getRoleName()}来续今日份小火花啦~`, 100);
        const sparkGuard = text ? evaluateReplyGuard(text, { shouldAudit: true, hasKnownTokenFragment }) : { allowed: false, reason: 'empty_reply' };
        if (!text || !sparkGuard.allowed || SENSITIVE_RE.test(text)) {
            return {
                ok: false,
                reason: 'sensitive_content',
                error: `问候语为空或命中安全护栏（${sparkGuard.reason || 'sensitive_pattern'}），已拦截`,
            };
        }
        const res = await cdp.sendDirectMessage(target, text);
        if (res?.state)
            runtime.lastState = res.state;
        if (!res?.ok) {
            if (res?.uncertain) {
                ledger.pausedReason = cleanShortText(res.error || '私信发送结果不确定，已自动熔断停止', 200);
                saveState();
            }
            return {
                ok: false,
                uncertain: Boolean(res?.uncertain),
                blocked: Boolean(res?.blocked),
                paused: Boolean(ledger.pausedReason),
                pausedReason: ledger.pausedReason,
                reason: res?.reason || 'spark_failed',
                error: res?.error || '发送续火花失败',
                ledger: getLedgerSummary(nowMs),
            };
        }
        ledger.sparks += 1;
        ledger.sparkedFriends.push(target);
        pushLedgerRecord({ type: 'spark', recipient: target, text });
        saveState();
        return {
            ok: true,
            recipient: target,
            text,
            ledger: getLedgerSummary(nowMs),
            state: res?.state || null,
        };
    }
    return sendSparkGreeting;
}
function createCommenting({ getConfig, ensureLedgerToday, hasKnownTokenFragment, cdp, runtime, saveState, getLedgerSummary, pushLedgerRecord, }) {
    async function commentCurrentVideo({ text = '', videoId = '', mentions = [] } = {}, nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return { ok: false, reason: 'disabled', error: '刷抖音功能已在设置中关闭' };
        if (!cfg.allowPublicComment)
            return { ok: false, reason: 'switch_off', error: '公开视频评论开关未开启（默认关闭）' };
        if (ledger.pausedReason) {
            return {
                ok: false,
                paused: true,
                reason: 'circuit_breaker',
                pausedReason: ledger.pausedReason,
                error: `站内外发已熔断暂停：${ledger.pausedReason}`,
            };
        }
        const cleanComment = cleanShortText(text, 120);
        if (!cleanComment)
            return { ok: false, reason: 'empty_comment', error: '评论内容不能为空' };
        const cleanMentions = normalizeMentionInputs(mentions);
        for (const m of cleanMentions) {
            const mg = evaluateReplyGuard(m.name, { shouldAudit: true, hasKnownTokenFragment });
            if (!mg.allowed || SENSITIVE_RE.test(m.name)) {
                return { ok: false, reason: 'sensitive_content', error: '提及昵称命中安全护栏，已拦截' };
            }
        }
        const commentGuard = evaluateReplyGuard(cleanComment, { shouldAudit: true, hasKnownTokenFragment });
        if (!commentGuard.allowed || SENSITIVE_RE.test(cleanComment)) {
            return {
                ok: false,
                reason: 'sensitive_content',
                error: `评论内容命中安全护栏（${commentGuard.reason || 'sensitive_pattern'}），已拦截`,
            };
        }
        if (ledger.comments >= cfg.dailyCommentLimit) {
            return {
                ok: false,
                reason: 'daily_limit',
                error: `今日公开评论已达上限 (${ledger.comments}/${cfg.dailyCommentLimit})`,
            };
        }
        const liveState = typeof cdp?.getPageState === 'function' ? await cdp.getPageState().catch(() => runtime.lastState) : runtime.lastState;
        if (liveState)
            runtime.lastState = liveState;
        if (liveState?.isLive) {
            return {
                ok: false,
                blocked: true,
                reason: 'live_readonly',
                error: '当前处于只读看直播模式，已禁止自动发直播弹幕、评论或转发',
            };
        }
        let vid = extractDouyinVideoId(videoId);
        if (!vid) {
            vid = extractDouyinVideoId(runtime.lastState?.canonicalUrl || runtime.lastState?.url || '');
        }
        if (!vid && typeof cdp?.getPageState === 'function') {
            const curState = await cdp.getPageState().catch(() => null);
            if (curState)
                runtime.lastState = curState;
            vid = extractDouyinVideoId(curState?.canonicalUrl || curState?.url || '');
        }
        if (!vid) {
            return {
                ok: false,
                reason: 'missing_video_id',
                error: '未能识别当前视频 videoId，为防止重复评论已取消发送',
            };
        }
        if (ledger.commentedVideoIds.includes(vid)) {
            return {
                ok: false,
                reason: 'duplicate_video_comment',
                error: `视频 ${vid} 已评论过，按护栏每条视频永久仅可评论一次`,
            };
        }
        const res = cleanMentions.length
            ? await cdp.postVideoComment(cleanComment, { mentions: cleanMentions })
            : await cdp.postVideoComment(cleanComment);
        if (res?.state)
            runtime.lastState = res.state;
        if (!res?.ok) {
            if (res?.uncertain) {
                ledger.pausedReason = cleanShortText(res.error || '发送评论结果不确定，已自动熔断停止', 200);
                saveState();
            }
            return {
                ok: false,
                uncertain: Boolean(res?.uncertain),
                blocked: Boolean(res?.blocked),
                paused: Boolean(ledger.pausedReason),
                pausedReason: ledger.pausedReason,
                reason: res?.reason || 'comment_failed',
                error: res?.error || '发表评论失败',
                ledger: getLedgerSummary(nowMs),
            };
        }
        ledger.comments += 1;
        ledger.commentedVideoIds.push(vid);
        if (ledger.commentedVideoIds.length > 500) {
            ledger.commentedVideoIds = ledger.commentedVideoIds.slice(-500);
        }
        pushLedgerRecord({ type: 'comment', videoId: vid, text: cleanComment });
        saveState();
        return {
            ok: true,
            videoId: vid,
            text: cleanComment,
            ...(Array.isArray(res?.resolvedMentions) ? { resolvedMentions: res.resolvedMentions } : {}),
            ...(Array.isArray(res?.degradedMentions) ? { degradedMentions: res.degradedMentions } : {}),
            ledger: getLedgerSummary(nowMs),
            state: res?.state || null,
        };
    }
    return commentCurrentVideo;
}
function createReplies({ getConfig, ensureLedgerToday, hasKnownTokenFragment, cdp, runtime, saveState, getLedgerSummary, chatPoller, pushLedgerRecord }, { resolveWhitelistedTarget, stopChatPoller, learnFriendBinding }) {
    async function replyDirectMessage({ recipientName = '', text = '', mentions = [], secUid = '', conversationId = '', convType = '' } = {}, nowMs = Date.now()) {
        const cfg = normalizeDouyinConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return { ok: false, reason: 'disabled', error: '刷抖音功能已在设置中关闭' };
        if (!cfg.allowAutoReply)
            return { ok: false, reason: 'switch_off', error: '私信自动回复开关未开启（默认关闭）' };
        if (ledger.pausedReason) {
            return {
                ok: false,
                paused: true,
                reason: 'circuit_breaker',
                pausedReason: ledger.pausedReason,
                error: `站内外发已熔断暂停：${ledger.pausedReason}`,
            };
        }
        const resolved = resolveWhitelistedTarget(cfg, { recipientName, secUid, conversationId });
        if (!resolved.allowed) {
            const rawLabel = cleanShortText(recipientName, 40) || '(空)';
            return { ok: false, reason: 'not_whitelisted', error: `好友「${rawLabel}」不在许可好友白名单内` };
        }
        if (ledger.replies >= cfg.dailyReplyLimit) {
            return {
                ok: false,
                reason: 'daily_limit',
                error: `今日私信自动回复已达上限 (${ledger.replies}/${cfg.dailyReplyLimit})`,
            };
        }
        const cleanText = cleanShortText(text, 180);
        const cleanMentions = normalizeMentionInputs(mentions);
        for (const m of cleanMentions) {
            const mg = evaluateReplyGuard(m.name, { shouldAudit: true, hasKnownTokenFragment });
            if (!mg.allowed || SENSITIVE_RE.test(m.name)) {
                return { ok: false, reason: 'sensitive_content', error: '提及昵称命中安全护栏，已拦截' };
            }
        }
        const replyGuard = cleanText
            ? evaluateReplyGuard(cleanText, { shouldAudit: true, hasKnownTokenFragment })
            : { allowed: false, reason: 'empty_reply' };
        if (!cleanText || !replyGuard.allowed || SENSITIVE_RE.test(cleanText)) {
            return {
                ok: false,
                reason: 'sensitive_content',
                error: `回复内容为空或命中安全护栏（${replyGuard.reason || 'sensitive_pattern'}），已拦截`,
            };
        }
        const target = resolved.targetName || cleanShortText(recipientName, 40);
        const extraOpts = {};
        if (cleanMentions.length)
            extraOpts.mentions = cleanMentions;
        if (resolved.secUid)
            extraOpts.targetSecUid = resolved.secUid;
        if (resolved.conversationId)
            extraOpts.conversationId = resolved.conversationId;
        const targetConvType = convType || resolved.convType;
        if (targetConvType)
            extraOpts.convType = targetConvType;
        const res = Object.keys(extraOpts).length
            ? await cdp.sendDirectMessage(target, cleanText, extraOpts)
            : await cdp.sendDirectMessage(target, cleanText);
        if (res?.state)
            runtime.lastState = res.state;
        if (!res?.ok) {
            if (res?.uncertain) {
                ledger.pausedReason = cleanShortText(res.error || '私信回复结果不确定，已自动熔断停止', 200);
                saveState();
                stopChatPoller();
            }
            return {
                ok: false,
                uncertain: Boolean(res?.uncertain),
                blocked: Boolean(res?.blocked),
                paused: Boolean(ledger.pausedReason),
                pausedReason: ledger.pausedReason,
                reason: res?.reason || 'reply_failed',
                error: res?.error || '发送私信回复失败',
                ledger: getLedgerSummary(nowMs),
            };
        }
        if (resolved.whitelistKey && (res?.secUid || res?.conversationId)) {
            learnFriendBinding({
                whitelistKey: resolved.whitelistKey,
                currentName: res.recipient || target,
                secUid: res.secUid || resolved.secUid,
                conversationId: res.conversationId || resolved.conversationId,
                convType: res.convType || resolved.convType,
            }, nowMs);
        }
        const finalRecipient = res?.recipient || target;
        ledger.replies += 1;
        chatPoller.lastReplyAt = nowMs;
        chatPoller.lastReplyTo = finalRecipient;
        pushLedgerRecord({ type: 'reply', recipient: finalRecipient, text: cleanText });
        saveState();
        return {
            ok: true,
            recipient: finalRecipient,
            text: cleanText,
            ...(Array.isArray(res?.resolvedMentions) ? { resolvedMentions: res.resolvedMentions } : {}),
            ...(Array.isArray(res?.degradedMentions) ? { degradedMentions: res.degradedMentions } : {}),
            ledger: getLedgerSummary(nowMs),
            state: res?.state || null,
        };
    }
    return replyDirectMessage;
}
/**
 * 创建抖音自主观看、兴趣沉淀与观看日报管理器。
 */
export function createDouyinWatchManager(deps = {}) {
    const session = createWatchSession(deps);
    const { recordObservation, generateDailyReport, getWatchStatus, getWatchSnapshot } = session;
    const { startAutonomousWatch, stopAutonomousWatch, runOneWatchStep } = createPlayback(session);
    const listenCurrentVideo = createAudioCapture(session);
    const chat = createChatPoller(session);
    const { learnFromContactProfiles, pollChatOnce, syncChatPoller, stopChatPoller, clearOutboundPause } = chat;
    const forwardVideoToFriend = createForwarding(session);
    const sendSparkGreeting = createGreeting(session);
    const commentCurrentVideo = createCommenting(session);
    const replyDirectMessage = createReplies(session, chat);
    return {
        recordObservation,
        generateDailyReport,
        startAutonomousWatch,
        stopAutonomousWatch,
        runOneWatchStep,
        listenCurrentVideo,
        forwardVideoToFriend,
        sendSparkGreeting,
        commentCurrentVideo,
        replyDirectMessage,
        learnFromContactProfiles,
        pollChatOnce,
        syncChatPoller,
        stopChatPoller,
        clearOutboundPause,
        getWatchStatus,
        getWatchSnapshot,
    };
}
