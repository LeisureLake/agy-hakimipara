import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import fs from 'node:fs';
import path from 'node:path';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { extractVideoFromSocialUrl } from './public-video.js';
import { isSsrfBlockedError, probeVideoDurationSecViaFfprobe } from './social-video-format.js';
import { LOCAL_VIDEO_POLICY_DEFAULTS, prepareLocalVideoWithCache } from '../native-media.js';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';
function authorizeVideo(ctx, req, body, sendJson) {
    const key = String(body?.key ?? '').trim();
    const videoUrl = String(body?.url ?? body?.videoUrl ?? '').trim();
    const sendToChat = body?.sendToChat !== false;
    const caption = typeof body?.caption === 'string' ? body.caption.trim().slice(0, 300) : '';
    if (!key || !videoUrl) {
        sendJson({ ok: false, error: 'key 和 url 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    const token = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
    if (!token || !ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效或缺失' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (typeof ctx.v2ToolEnabled === 'function' && !ctx.v2ToolEnabled('sendExtractedVideo')) {
        sendJson({ ok: false, error: '工具未启用：外链视频提取发群 (sendExtractedVideo) 已在控制台关闭' }, 403);
        return true;
    }
    if (ctx.socialV2?.paused) {
        sendJson({ ok: false, error: '二代 AI 已暂停，不能提取或发送视频' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (sendToChat && ctx.shouldBlockSilentReply?.(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许向会话发送视频' }, 403);
        return true;
    }
    if (caption) {
        const capGuard = evaluateReplyGuard(caption, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
            sendJson({
                ok: false,
                error: `安全审计拦截：配文包含疑似敏感内容（${capGuard.reason || 'sensitive_pattern'}）`,
            }, 403);
            return true;
        }
    }
    if (sendToChat && platform === 'wechat' && !ctx.whaleWechatAdapter?.isTransportReady?.()) {
        sendJson({ ok: false, error: '微信 4.x 外部桥当前未在线，无法发送提取的视频文件' }, 503);
        return true;
    }
    return { ctx, body, sendJson, token, canonicalKey, platform, kind, id, key, videoUrl, sendToChat, caption };
}
export async function handleExtractAndSendVideoRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync, res = null }) {
    if (req.method !== 'POST' || url.pathname !== '/api/socialV2/extract-and-send-video')
        return false;
    const body = await readBody();
    const input = authorizeVideo(ctx, req, body, sendJson);
    if (input === true)
        return true;
    const { videoUrl, sendToChat } = input;
    const abortCtrl = new AbortController();
    const onReqClosed = () => {
        if (req?.complete === true && !req?.aborted && !req?.socket?.destroyed)
            return;
        if (!res?.writableEnded && !abortCtrl.signal.aborted) {
            abortCtrl.abort(new Error('client_disconnected'));
        }
    };
    const onResClosed = () => {
        if (!res?.writableEnded && !abortCtrl.signal.aborted) {
            abortCtrl.abort(new Error('client_disconnected'));
        }
    };
    req?.on?.('close', onReqClosed);
    res?.on?.('close', onResClosed);
    const cleanupDisconnectListeners = () => {
        req?.off?.('close', onReqClosed);
        res?.off?.('close', onResClosed);
    };
    let extracted;
    let resolvedFfmpeg = '';
    try {
        const liveFfmpegPath = syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
        const extraRoot = String(ctx.cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
        resolvedFfmpeg =
            resolveFfmpeg({
                ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || ctx.cfg?.socialV2?.voice?.ffmpegPath || null,
                extraRoots: extraRoot ? [extraRoot] : [],
            }) || '';
        extracted = await extractVideoFromSocialUrl(videoUrl, {
            signal: abortCtrl.signal,
            ...(ctx.publicVideoResolver ? { resolver: ctx.publicVideoResolver } : {}),
            probeDurationFn: probeVideoDurationSecViaFfprobe,
            stateDir: ctx.STATE_DIR,
            ffmpegPath: resolvedFfmpeg,
            fetchFn: ctx.socialVideoFetchFn || null,
            lookupFn: ctx.socialVideoLookupFn || undefined,
        });
    }
    catch (errValue) {
        const err = errValue;
        cleanupDisconnectListeners();
        if (abortCtrl.signal.aborted)
            return true;
        const status = isSsrfBlockedError(err) ? 403 : err?.code === 'VIDEO_TOO_LARGE' ? 413 : 502;
        sendJson({ ok: false, error: `外链视频提取失败：${err?.message ?? err}` }, status);
        return true;
    }
    if (abortCtrl.signal.aborted) {
        cleanupDisconnectListeners();
        return true;
    }
    const video = {
        ...input,
        reserveGroupImageQuotaSync,
        extracted,
        resolvedFfmpeg,
        abortCtrl,
        cleanupDisconnectListeners,
    };
    if (!sendToChat)
        return previewExtractedVideo(video);
    return prepareVideoForDelivery(video);
}
async function previewExtractedVideo(input) {
    const { ctx, token, canonicalKey, extracted, resolvedFfmpeg, abortCtrl, sendJson, cleanupDisconnectListeners, } = input;
    try {
        const isOwner = (typeof ctx.isOwnerAgentToken === 'function' && Boolean(ctx.isOwnerAgentToken(token))) ||
            (typeof ctx.isOwnerSession === 'function' && Boolean(ctx.isOwnerSession(canonicalKey)));
        const watchMsgId = `ext_${extracted.cacheKey || path.basename(extracted.filePath, path.extname(extracted.filePath))}`;
        const prepared = await prepareLocalVideoWithCache({
            sourceFilePath: extracted.filePath,
            stateDir: ctx.STATE_DIR,
            sessionKey: canonicalKey,
            messageId: watchMsgId,
            isOwner,
            forceRewatch: true,
            durationSec: Number(extracted.durationSec) || 0,
            ffmpegPath: resolvedFfmpeg,
            targetMaxBytes: LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes,
            signal: abortCtrl.signal,
        });
        if (abortCtrl.signal.aborted || prepared?.aborted)
            return true;
        if (!prepared?.ok || !prepared.filePath) {
            sendJson({
                ok: false,
                error: `外链视频观看准备失败：${prepared?.error || '超出 14MB 原生观看上限'}`,
            }, 413);
            return true;
        }
        ctx.appendActivity?.(`${canonicalKey} [video_extract] 已解析 ${extracted.platform} 视频供查看`);
        sendJson({
            ok: true,
            sent: false,
            key: canonicalKey,
            platform: extracted.platform,
            title: extracted.title,
            author: extracted.author,
            durationSec: prepared.durationSec || extracted.durationSec,
            sizeBytes: prepared.bytes,
            rawSizeBytes: extracted.sizeBytes,
            filePath: prepared.filePath,
            cached: Boolean(extracted.cached && prepared.cached),
            transcoded: Boolean(prepared.transcoded),
            clipMode: prepared.clipMode || 'full',
            videoKey: prepared.videoKey || '',
        });
        return true;
    }
    finally {
        cleanupDisconnectListeners();
    }
}
async function prepareVideoForDelivery(input) {
    const { extracted, platform, resolvedFfmpeg, cleanupDisconnectListeners, sendJson, ctx, canonicalKey, abortCtrl, } = input;
    const WECHAT_FILE_SEND_MAX_BYTES = 50 * 1024 * 1024;
    let wechatVideoPath = extracted.filePath;
    let wechatVideoBytes = Number(extracted.sizeBytes) || 0;
    if (platform === 'wechat') {
        if (!wechatVideoBytes && wechatVideoPath) {
            try {
                wechatVideoBytes = fs.statSync(wechatVideoPath).size;
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wechat-file:lookup:handleExtractAndSendVideoRoute.statSync', cause);
            }
        }
        if (wechatVideoBytes > WECHAT_FILE_SEND_MAX_BYTES) {
            if (!resolvedFfmpeg) {
                cleanupDisconnectListeners();
                sendJson({
                    ok: false,
                    error: `提取的视频体积 (${Math.round(wechatVideoBytes / 1024 / 1024)}MB) 超过微信 50MB 文件投递上限，且未检测到 ffmpeg 无法自动压缩`,
                }, 413);
                return true;
            }
            const wxPrep = await prepareLocalVideoWithCache({
                sourceFilePath: extracted.filePath,
                stateDir: ctx.STATE_DIR,
                sessionKey: canonicalKey,
                messageId: `wxsend_${extracted.cacheKey || path.basename(extracted.filePath, path.extname(extracted.filePath))}`,
                isOwner: true,
                forceRewatch: true,
                durationSec: Number(extracted.durationSec) || 0,
                ffmpegPath: resolvedFfmpeg,
                targetMaxBytes: 45 * 1024 * 1024,
                signal: abortCtrl.signal,
            });
            if (abortCtrl.signal.aborted || wxPrep?.aborted) {
                cleanupDisconnectListeners();
                return true;
            }
            if (!wxPrep?.ok || !wxPrep.filePath || wxPrep.bytes > WECHAT_FILE_SEND_MAX_BYTES) {
                cleanupDisconnectListeners();
                sendJson({
                    ok: false,
                    error: `提取的视频体积超过微信 50MB 投递上限且自动压缩失败：${wxPrep?.error || '超出 50MB'}`,
                }, 413);
                return true;
            }
            wechatVideoPath = wxPrep.filePath;
            wechatVideoBytes = wxPrep.bytes;
        }
    }
    return sendExtractedVideo(input, wechatVideoPath, wechatVideoBytes);
}
async function sendExtractedVideo(input, wechatVideoPath, wechatVideoBytes) {
    const { reserveGroupImageQuotaSync, ctx, kind, id, canonicalKey, body, cleanupDisconnectListeners, sendJson, platform, extracted, caption, key, } = input;
    const quotaRes = typeof reserveGroupImageQuotaSync === 'function'
        ? reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, Boolean(body?.atUserId))
        : { allowed: true, committed: false, reservation: null };
    if (!quotaRes.allowed) {
        cleanupDisconnectListeners();
        sendJson({ ok: false, error: quotaRes.reason }, 403);
        return true;
    }
    try {
        let messageId = null;
        if (platform === 'wechat') {
            if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
                throw new Error('微信 4.x 外部桥当前未在线，无法发送提取的视频文件');
            }
            const cleanTitle = String(extracted.title || extracted.platform || 'video')
                .replace(/[\\/:*?"<>|\r\n]+/g, '_')
                .trim()
                .slice(0, 48) || 'video';
            const actualExt = path.extname(wechatVideoPath) || '.mp4';
            const qRes = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, wechatVideoPath, {
                fileName: `${cleanTitle}${actualExt}`,
            });
            messageId = qRes?.actionId || null;
            if (caption)
                ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, caption);
        }
        else {
            let actualReplyId = body?.replyToMessageId;
            if (actualReplyId !== undefined &&
                actualReplyId !== null &&
                String(actualReplyId).trim() !== '' &&
                typeof ctx.resolveReplyTargetV2 === 'function') {
                const stForReply = ctx.getSocialV2State?.(canonicalKey);
                const resolved = await ctx
                    .resolveReplyTargetV2(stForReply, kind, id, String(actualReplyId).trim())
                    .catch(() => null);
                if (resolved?.messageId != null)
                    actualReplyId = resolved.messageId;
            }
            const sentRes = await ctx.sendExtractedVideoV2(canonicalKey, extracted.filePath, {
                caption,
                replyToMessageId: actualReplyId ?? null,
                atUserId: body?.atUserId ?? null,
            });
            messageId = sentRes?.messageId ?? null;
        }
        const summaryLine = `[已提取并发送${extracted.platform}视频${extracted.title ? '：' + extracted.title.slice(0, 48) : ''}]${caption ? ' ' + caption.slice(0, 80) : ''}`;
        ctx.recordSentMessagesV2?.(canonicalKey, [summaryLine]);
        const st = ctx.getSocialV2State?.(canonicalKey);
        const now = Date.now();
        if (st) {
            recordReplySuccess(st, now);
        }
        const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
        if (sid)
            ctx.sendToolSucceededSessions?.add(sid);
        let autoMarkedRead = false;
        let markedCount = 0;
        if (st &&
            body?.throughSeq !== undefined &&
            body?.throughSeq !== null &&
            String(body.throughSeq).trim() !== '') {
            try {
                const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
                markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                const canAutoFinish = !(ctx.isSleepingConfigV2?.(st.wakeConfig) && ctx.preSleepWaitBlockedV2?.(st, canonicalKey));
                if (canAutoFinish) {
                    if (st.wakeConfig && !st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                        st.wakeConfig.infinite = true;
                    ctx.ensureWakeableV2?.(st, { key: canonicalKey });
                    if (st.wakeConfig) {
                        st.wakeConfig.confirmedAt = now;
                        st.wakeConfig.confirmedBy = 'extract_and_send_video_through_seq';
                    }
                    ctx.cancelReplyCheckV2?.(canonicalKey);
                    ctx.markReadCalledKeys?.add(canonicalKey);
                    autoMarkedRead = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wechat-file:cleanup:handleExtractAndSendVideoRoute.cancelReplyCheckV2', cause);
            }
        }
        ctx.saveSocialV2State?.({ key: canonicalKey });
        ctx.log?.(`[video-extract] 已提取并发送 ${extracted.platform} 视频 ${canonicalKey} (${Math.round(extracted.sizeBytes / 1024)}KB)`);
        ctx.appendActivity?.(`${canonicalKey} [video_extract] 提取并发送 ${extracted.platform} 视频${extracted.title ? '：' + extracted.title.slice(0, 40) : ''}`);
        sendJson({
            ok: true,
            sent: true,
            key: canonicalKey,
            messageId,
            platform: extracted.platform,
            title: extracted.title,
            author: extracted.author,
            durationSec: extracted.durationSec,
            sizeBytes: platform === 'wechat' ? wechatVideoBytes : extracted.sizeBytes,
            filePath: platform === 'wechat' ? wechatVideoPath : extracted.filePath,
            cached: extracted.cached,
            ...(autoMarkedRead
                ? { markedRead: true, markedCount, unreadCount: st.unread.length, turnCompleted: true }
                : {}),
        });
    }
    catch (errValue) {
        const err = errValue;
        if (quotaRes.committed) {
            ctx.botPermissions?.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: canonicalKey,
                reservation: quotaRes.reservation,
            });
        }
        sendJson({ ok: false, error: `发送提取视频失败：${err?.message ?? err}` }, 500);
    }
    finally {
        cleanupDisconnectListeners();
    }
    return true;
}
