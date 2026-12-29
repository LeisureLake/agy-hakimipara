import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import fs from 'node:fs';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { extractVideoFromSocialUrl } from './public-video.js';
import { probeVideoDurationSecViaFfprobe } from './social-video-format.js';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';
function formatDurationClock(secRaw) {
    const sec = Math.max(0, Math.round(Number(secRaw) || 0));
    if (!sec)
        return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function findCachedBiliVideoEntry(cacheObj, parsedTarget) {
    const entries = cacheObj && typeof cacheObj === 'object' && cacheObj.entries && typeof cacheObj.entries === 'object'
        ? cacheObj.entries
        : {};
    const targetPage = parsedTarget.page || 1;
    for (const item of Object.values(entries)) {
        if (!item || typeof item !== 'object')
            continue;
        if (Number(item.page || 1) !== targetPage)
            continue;
        if (parsedTarget.bvid && String(item.bvid || '').toLowerCase() === parsedTarget.bvid.toLowerCase()) {
            return item;
        }
        if (parsedTarget.aid && String(item.aid || '') === String(parsedTarget.aid)) {
            return item;
        }
    }
    return null;
}
export function finalizeDigestSessionAck(ctx, { key, canonicalKey, body, confirmedBy, summaryLine, now = Date.now(), }) {
    if (summaryLine)
        ctx.recordSentMessagesV2?.(canonicalKey, [summaryLine]);
    const st = ctx.getSocialV2State?.(canonicalKey);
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
                    st.wakeConfig.confirmedBy = confirmedBy;
                }
                ctx.cancelReplyCheckV2?.(canonicalKey);
                ctx.markReadCalledKeys?.add(canonicalKey);
                autoMarkedRead = true;
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.social-v2-wechat-file:cleanup:finalizeDigestSessionAck.cancelReplyCheckV2', cause);
        }
    }
    ctx.saveSocialV2State?.({ key: canonicalKey });
    return { st, autoMarkedRead, markedCount };
}
async function readDigestMetadata(input) {
    const { videoOnly, bCfg, body, redactTokens, callerTitle, callerAuthor, parsedTarget, auditField, ctx } = input;
    const wantVideo = videoOnly || (bCfg.digestForwardIncludeVideo !== false && body?.includeVideo !== false);
    const maxVideoSec = Number.isFinite(Number(bCfg.digestForwardMaxVideoSec))
        ? Math.max(0, Math.round(Number(bCfg.digestForwardMaxVideoSec)))
        : 300;
    let title = redactTokens(callerTitle);
    let author = redactTokens(callerAuthor);
    let durationSec = 0;
    let bvid = parsedTarget.bvid;
    const sanitizeFetchedField = (rawVal, maxLen) => {
        const cleaned = redactTokens(stripHiddenProactiveTags(String(rawVal ?? ''))
            .trim()
            .slice(0, maxLen));
        return auditField(cleaned).allowed ? cleaned : '';
    };
    const cacheObj = ctx.biliClient?.getVideoCache?.();
    const cachedEntry = findCachedBiliVideoEntry(cacheObj, parsedTarget);
    if (cachedEntry) {
        if (!bvid && cachedEntry.bvid)
            bvid = String(cachedEntry.bvid);
        if (!title && cachedEntry.title)
            title = sanitizeFetchedField(cachedEntry.title, 120);
        if (!author && cachedEntry.ownerName)
            author = sanitizeFetchedField(cachedEntry.ownerName, 48);
        if (Number(cachedEntry.durationSec) > 0)
            durationSec = Math.round(Number(cachedEntry.durationSec));
    }
    if ((durationSec <= 0 || !title || !author) && typeof ctx.biliClient?.readVideo === 'function') {
        try {
            const meta = await ctx.biliClient.readVideo(parsedTarget.canonicalUrl, {
                page: parsedTarget.page,
                visual: 'none',
                includeSubtitles: false,
                includeComments: false,
            });
            if (!bvid && meta?.bvid)
                bvid = String(meta.bvid);
            if (!title && meta?.title)
                title = sanitizeFetchedField(meta.title, 120);
            if (!author && meta?.owner?.name)
                author = sanitizeFetchedField(meta.owner.name, 48);
            if (!durationSec && Number(meta?.durationSec) > 0)
                durationSec = Math.round(Number(meta.durationSec));
        }
        catch (cause) {
            fallbackChannel.publish('routes.social-v2-wechat-file:lookup:handleSendBiliDigestForwardRoute.readVideo', cause);
        }
    }
    return {
        ...input,
        wantVideo,
        maxVideoSec,
        title,
        author,
        durationSec,
        bvid,
        sanitizeFetchedField,
        cachedEntry,
    };
}
async function prepareDigestVideo(input) {
    const { wantVideo, maxVideoSec, cachedEntry, ctx, parsedTarget, sanitizeFetchedField, videoOnly } = input;
    let { durationSec, title, author } = input;
    let videoFilePath = '';
    let videoReusedFromCache = false;
    let videoSkippedReason = '';
    if (wantVideo && maxVideoSec > 0 && durationSec > maxVideoSec) {
        videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
    }
    else if (wantVideo) {
        const cachedFileExists = Boolean(cachedEntry?.filePath && await fs.promises.access(cachedEntry.filePath).then(() => true, () => false));
        const cachedDurationAllowed = !(maxVideoSec > 0 && (durationSec <= 0 || durationSec > maxVideoSec));
        const cachedIsNative = cachedFileExists && cachedEntry.transcoded !== true && cachedDurationAllowed;
        const prepareLiveVideo = async () => {
            try {
                const liveFfmpegPath = syncLiveFfmpegPathFromDisk(ctx.cfg, ctx.ROOT);
                const extraRoot = String(ctx.cfg?.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
                const resolvedFfmpeg = resolveFfmpeg({
                    ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || ctx.cfg?.socialV2?.voice?.ffmpegPath || null,
                    extraRoots: extraRoot ? [extraRoot] : [],
                });
                const extracted = await extractVideoFromSocialUrl(parsedTarget.canonicalUrl, {
                    ...(ctx.publicVideoResolver ? { resolver: ctx.publicVideoResolver } : {}),
                    probeDurationFn: probeVideoDurationSecViaFfprobe,
                    stateDir: ctx.STATE_DIR,
                    ffmpegPath: resolvedFfmpeg || '',
                    page: parsedTarget.page,
                    maxDurationSec: maxVideoSec,
                    fetchFn: ctx.socialVideoFetchFn || null,
                    lookupFn: ctx.socialVideoLookupFn || undefined,
                });
                if (!title && extracted?.title)
                    title = sanitizeFetchedField(extracted.title, 120);
                if (!author && extracted?.author)
                    author = sanitizeFetchedField(extracted.author, 48);
                if (!durationSec && Number(extracted?.durationSec) > 0)
                    durationSec = Math.round(Number(extracted.durationSec));
                if (maxVideoSec > 0 && durationSec > maxVideoSec) {
                    videoFilePath = '';
                    videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
                }
                else if (maxVideoSec > 0 && durationSec <= 0) {
                    videoFilePath = '';
                    videoSkippedReason = `无法确认视频真实时长（需不超过 ${maxVideoSec}s 上限），已仅打包链接与省流总结`;
                }
                else if (extracted?.filePath && await fs.promises.access(extracted.filePath).then(() => true, () => false)) {
                    videoFilePath = String(extracted.filePath);
                }
            }
            catch (errValue) {
                const err = errValue;
                if (err?.code === 'VIDEO_TOO_LONG') {
                    if (!title && err.title)
                        title = sanitizeFetchedField(err.title, 120);
                    if (!author && err.author)
                        author = sanitizeFetchedField(err.author, 48);
                    if (!durationSec && Number(err.durationSec) > 0)
                        durationSec = Math.round(Number(err.durationSec));
                    videoFilePath = '';
                    videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
                }
                else if (cachedFileExists &&
                    !(maxVideoSec > 0 && (durationSec <= 0 || durationSec > maxVideoSec))) {
                    videoFilePath = String(cachedEntry.filePath);
                    videoReusedFromCache = true;
                }
                else {
                    videoSkippedReason = String(err?.message ?? err).slice(0, 160);
                }
            }
        };
        if (cachedIsNative) {
            videoFilePath = String(cachedEntry.filePath);
            videoReusedFromCache = true;
        }
        else {
            await prepareLiveVideo();
        }
    }
    if (wantVideo && videoFilePath && maxVideoSec > 0) {
        if (durationSec > maxVideoSec) {
            videoFilePath = '';
            videoReusedFromCache = false;
            videoSkippedReason = `视频时长 ${formatDurationClock(durationSec)} (${durationSec}s) 超过省流搬运上限 ${maxVideoSec}s，已仅打包链接与省流总结`;
        }
        else if (durationSec <= 0) {
            videoFilePath = '';
            videoReusedFromCache = false;
            videoSkippedReason = `无法确认视频真实时长（需不超过 ${maxVideoSec}s 上限），已仅打包链接与省流总结`;
        }
    }
    if (videoOnly && !videoFilePath) {
        const err = new Error(videoSkippedReason || '未能准备可补发的受控缓存视频文件');
        err.httpStatus = 422;
        throw err;
    }
    return { ...input, durationSec, title, author, videoFilePath, videoReusedFromCache, videoSkippedReason };
}
function reserveDigestMedia(input) {
    let { videoFilePath, videoReusedFromCache, videoSkippedReason } = input;
    const { platform, kind, ctx, videoOnly, id, canonicalKey, verifiedAtUserId, durationSec, redactTokens, callerDurationText, summary, wantVideo, routeReserveQuota, } = input;
    if (platform !== 'wechat' && kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
        if (!videoOnly) {
            const pFwdCommit = ctx.botPermissions.evaluate({
                action: 'sendForward',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: canonicalKey,
                commit: true,
            });
            if (!pFwdCommit.allowed) {
                const fwdPermErr = new Error(pFwdCommit.reason || '当前群聊不允许发送合并转发消息');
                fwdPermErr.httpStatus = 403;
                throw fwdPermErr;
            }
        }
        if (verifiedAtUserId) {
            const pAtCommit = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: canonicalKey,
                atCount: 1,
                commit: true,
            });
            if (!pAtCommit.allowed) {
                const atPermErr = new Error(pAtCommit.reason || '当前群聊不允许 @ 提及群成员');
                atPermErr.httpStatus = 403;
                throw atPermErr;
            }
        }
    }
    const durationText = durationSec > 0 ? formatDurationClock(durationSec) : redactTokens(callerDurationText);
    const safeSummary = redactTokens(summary);
    let mediaQuota = { allowed: true, committed: false, reservation: null };
    if (wantVideo &&
        videoFilePath &&
        kind === 'group' &&
        typeof routeReserveQuota === 'function' &&
        typeof ctx.botPermissions?.evaluate === 'function') {
        mediaQuota = routeReserveQuota(ctx, kind, id, canonicalKey, false);
        if (!mediaQuota.allowed) {
            if (videoOnly) {
                const qErr = new Error(mediaQuota.reason || '当前群聊媒体发送策略或配额不允许发送视频');
                qErr.httpStatus = 403;
                throw qErr;
            }
            videoFilePath = '';
            videoReusedFromCache = false;
            videoSkippedReason = mediaQuota.reason || '当前群聊媒体发送配额已满，已仅打包链接与省流总结';
        }
    }
    let quotaReleased = false;
    const releaseMediaQuotaIfNeeded = () => {
        if (quotaReleased || !mediaQuota.committed)
            return;
        quotaReleased = true;
        ctx.botPermissions?.releaseImageQuota?.({
            groupId: String(id),
            sessionKey: canonicalKey,
            reservation: mediaQuota.reservation,
        });
    };
    return {
        ...input,
        videoFilePath,
        videoReusedFromCache,
        videoSkippedReason,
        durationText,
        safeSummary,
        releaseMediaQuotaIfNeeded,
    };
}
function createWechatReceipts(input, willQueueVideo) {
    const { videoOnly, taskRecord, title, bvid, ctx, key, canonicalKey, body, releaseMediaQuotaIfNeeded } = input;
    const ackState = {
        textDone: videoOnly,
        textOk: videoOnly,
        fileDone: !willQueueVideo,
        fileOk: false,
        finalized: false,
    };
    const reconcileWhaleReceipts = () => {
        if (ackState.finalized || !ackState.textDone || !ackState.fileDone)
            return;
        ackState.finalized = true;
        taskRecord.updatedAt = Date.now();
        if (ackState.textOk && (!willQueueVideo || ackState.fileOk)) {
            const line = videoOnly
                ? `[已投递微信 B 站省流补发视频${title ? '：' + title.slice(0, 48) : ''}]`
                : `[已投递微信 B 站省流总结${title ? '：' + title.slice(0, 48) : bvid ? ' ' + bvid : ''}${willQueueVideo && ackState.fileOk ? '（含视频）' : ''}]`;
            const ackRes = finalizeDigestSessionAck(ctx, {
                key,
                canonicalKey,
                body,
                confirmedBy: 'send_bili_digest_forward_whale_ack',
                summaryLine: line,
            });
            if (taskRecord.payload) {
                taskRecord.payload = {
                    ...taskRecord.payload,
                    queued: false,
                    pendingDelivery: false,
                    deliveryStatus: 'delivered',
                    videoIncluded: Boolean(willQueueVideo && ackState.fileOk),
                    ...(ackRes.autoMarkedRead
                        ? {
                            markedRead: true,
                            markedCount: ackRes.markedCount,
                            unreadCount: ackRes.st?.unread?.length ?? 0,
                            turnCompleted: true,
                        }
                        : {}),
                };
            }
        }
        else if (ackState.textOk && willQueueVideo && !ackState.fileOk) {
            releaseMediaQuotaIfNeeded();
            const line = `[已投递微信 B 站省流文字总结（视频附件投递未完成）${title ? '：' + title.slice(0, 48) : ''}]`;
            ctx.recordSentMessagesV2?.(canonicalKey, [line]);
            const st = ctx.getSocialV2State?.(canonicalKey);
            if (st) {
                ctx.ensureWakeableV2?.(st, { key: canonicalKey });
                ctx.saveSocialV2State?.({ key: canonicalKey });
            }
            if (taskRecord.payload) {
                taskRecord.payload = {
                    ...taskRecord.payload,
                    queued: false,
                    pendingDelivery: false,
                    partialSuccess: true,
                    canRetryVideoOnly: true,
                    deliveryStatus: 'partial_delivered',
                    videoIncluded: false,
                    videoError: ackState.fileError || '微信外部桥文件投递失败或超时过期',
                };
            }
        }
        else {
            releaseMediaQuotaIfNeeded();
            const st = ctx.getSocialV2State?.(canonicalKey);
            if (st) {
                ctx.ensureWakeableV2?.(st, { key: canonicalKey });
                ctx.saveSocialV2State?.({ key: canonicalKey });
            }
            taskRecord.status = 'failed';
            taskRecord.httpStatus = 502;
            taskRecord.error = ackState.textError || ackState.fileError || '微信外部桥投递失败或超时过期';
        }
    };
    return { ackState, reconcileWhaleReceipts };
}
async function deliverWechat(input) {
    const { ctx, releaseMediaQuotaIfNeeded, title, durationText, author, parsedTarget, safeSummary, videoOnly, auditField, assertRouteSendStillValid, videoFilePath, wantVideo, canonicalKey, bvid, key, taskId, videoReusedFromCache, durationSec, maxVideoSec, videoSkippedReason, } = input;
    if (!ctx.whaleWechatAdapter?.isTransportReady?.()) {
        releaseMediaQuotaIfNeeded();
        const offlineErr = new Error('微信 4.x 外部桥当前未在线，无法发送省流总结');
        offlineErr.httpStatus = 503;
        throw offlineErr;
    }
    const header = [
        title
            ? `📺 ${title}${durationText ? `（${durationText}）` : ''}`
            : durationText
                ? `📺 B 站视频（${durationText}）`
                : '📺 B 站视频',
        author ? `UP主：${author}` : '',
        `链接：${parsedTarget.canonicalUrl}`,
    ]
        .filter(Boolean)
        .join('\n');
    const outgoingText = `${header}\n\n📝 省流总结\n${safeSummary}`;
    if (!videoOnly) {
        const fullWxCheck = auditField(outgoingText);
        if (!fullWxCheck.allowed) {
            releaseMediaQuotaIfNeeded();
            const secErr = new Error(`安全审计拦截：微信省流完整消息包含疑似敏感内容（${fullWxCheck.reason}）`);
            secErr.httpStatus = 403;
            throw secErr;
        }
    }
    try {
        assertRouteSendStillValid();
    }
    catch (guardErrValue) {
        const guardErr = guardErrValue;
        releaseMediaQuotaIfNeeded();
        guardErr.httpStatus = 409;
        throw guardErr;
    }
    const willQueueVideo = Boolean(videoFilePath && wantVideo);
    const { ackState, reconcileWhaleReceipts } = createWechatReceipts(input, willQueueVideo);
    let textQueued = null;
    if (!videoOnly) {
        textQueued = ctx.whaleWechatAdapter.enqueueAsyncTextMessage(canonicalKey, outgoingText, {
            onReceipt: (r) => {
                ackState.textDone = true;
                ackState.textOk = Boolean(r?.ok);
                if (!r?.ok)
                    ackState.textError = String(r?.error || r?.reason || 'text_delivery_failed');
                reconcileWhaleReceipts();
            },
        });
    }
    let fileQueued = null;
    let partialFileErr = '';
    if (willQueueVideo) {
        const cleanTitle = String(title || bvid || 'bilibili')
            .replace(/[\\/:*?"<>|\r\n]+/g, '_')
            .trim()
            .slice(0, 48) || 'bilibili';
        try {
            assertRouteSendStillValid();
            fileQueued = await ctx.whaleWechatAdapter.enqueueFileSend(canonicalKey, videoFilePath, {
                fileName: `${cleanTitle}.mp4`,
                onReceipt: (r) => {
                    ackState.fileDone = true;
                    ackState.fileOk = Boolean(r?.ok);
                    if (!r?.ok)
                        ackState.fileError = String(r?.error || r?.reason || 'file_delivery_failed');
                    reconcileWhaleReceipts();
                },
            });
        }
        catch (fileErrValue) {
            const fileErr = fileErrValue;
            releaseMediaQuotaIfNeeded();
            if (videoOnly)
                throw fileErr;
            partialFileErr = String(fileErr?.message ?? fileErr).slice(0, 180);
            ackState.fileDone = true;
            ackState.fileOk = false;
            ackState.fileError = partialFileErr;
        }
    }
    const sid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key];
    if (sid)
        ctx.sendToolSucceededSessions?.add(sid);
    ctx.log?.(`[bili-digest] 已入队微信 B 站省流 ${canonicalKey} (${bvid || parsedTarget.canonicalUrl}, videoQueued=${Boolean(fileQueued)})`);
    ctx.appendActivity?.(`${canonicalKey} [bili_digest] 微信省流已入队待投递 ${bvid || parsedTarget.canonicalUrl}`);
    return {
        httpStatus: 200,
        payload: {
            ok: true,
            key: canonicalKey,
            taskId,
            bvid,
            url: parsedTarget.canonicalUrl,
            mode: videoOnly
                ? 'wechat_video_only_queued'
                : fileQueued
                    ? 'wechat_text_plus_video_queued'
                    : 'wechat_text_only_queued',
            queued: true,
            pendingDelivery: true,
            deliveryStatus: partialFileErr ? 'partial_queued' : 'queued',
            ...(partialFileErr
                ? { partialSuccess: true, canRetryVideoOnly: true, videoError: partialFileErr }
                : {}),
            videoQueued: Boolean(fileQueued),
            videoIncluded: false,
            videoEmbeddedInForward: false,
            videoReusedFromCache: Boolean(fileQueued && videoReusedFromCache),
            durationSec,
            maxVideoSec,
            ...(videoSkippedReason ? { videoSkippedReason } : {}),
            messageId: textQueued?.id ?? null,
            ...(fileQueued?.actionId ? { videoActionId: fileQueued.actionId } : {}),
            markedRead: false,
            turnCompleted: false,
        },
    };
}
async function deliverQQ(input) {
    const { shouldRollbackImageQuota } = input;
    const { ctx, canonicalKey, parsedTarget, bvid, title, author, durationText, safeSummary, videoFilePath, wantVideo, videoOnly, verifiedReplyId, verifiedAtUserId, assertRouteSendStillValid, releaseMediaQuotaIfNeeded, key, body, videoReusedFromCache, videoSkippedReason, taskId, durationSec, maxVideoSec, } = input;
    let delivery;
    try {
        delivery = await ctx.sendBiliDigestForwardV2(canonicalKey, {
            url: parsedTarget.canonicalUrl,
            bvid,
            title,
            author,
            durationText,
            summary: safeSummary,
            videoFilePath,
            includeVideo: Boolean(videoFilePath && wantVideo),
            videoOnly,
            replyToMessageId: verifiedReplyId || undefined,
            atUserId: verifiedAtUserId || undefined,
            replyVerified: Boolean(verifiedReplyId),
            atPermissionChecked: Boolean(verifiedAtUserId),
            atMemberChecked: Boolean(verifiedAtUserId),
            sendGuard: assertRouteSendStillValid,
        });
    }
    catch (qqErrValue) {
        const qqErr = qqErrValue;
        if (shouldRollbackImageQuota(qqErr, { qqSendStarted: true })) {
            releaseMediaQuotaIfNeeded();
        }
        throw qqErr;
    }
    if (!delivery.videoIncluded && !delivery.videoDeliveryAmbiguous) {
        releaseMediaQuotaIfNeeded();
    }
    const isPartial = delivery.partialSuccess === true;
    const summaryLine = videoOnly
        ? `[已补发 B 站省流原视频${title ? '：' + title.slice(0, 48) : bvid ? ' ' + bvid : ''}]`
        : `[已发送 B 站省流合并转发${title ? '：' + title.slice(0, 48) : bvid ? ' ' + bvid : ''}${delivery.videoIncluded ? '（含视频）' : isPartial ? '（仅文字已达，视频未完成）' : ''}]`;
    const ackRes = finalizeDigestSessionAck(ctx, {
        key,
        canonicalKey,
        body: isPartial ? { ...body, throughSeq: undefined } : body,
        confirmedBy: 'send_bili_digest_forward_through_seq',
        summaryLine,
    });
    ctx.log?.(`[bili-digest] 已发送 B 站省流合并转发 ${canonicalKey} (${bvid || parsedTarget.canonicalUrl}, mode=${delivery.mode}${isPartial ? ', partialSuccess' : ''}${videoReusedFromCache ? ', cacheHit' : ''}${videoSkippedReason ? `, videoSkipped=${videoSkippedReason}` : ''})`);
    ctx.appendActivity?.(`${canonicalKey} [bili_digest] 省流合并转发 ${bvid || parsedTarget.canonicalUrl}${delivery.videoIncluded ? '（含视频）' : ''}`);
    return {
        httpStatus: 200,
        payload: {
            ok: true,
            key: canonicalKey,
            taskId,
            bvid,
            url: parsedTarget.canonicalUrl,
            mode: delivery.mode,
            queued: false,
            deliveryStatus: isPartial ? 'partial_delivered' : 'delivered',
            ...(isPartial
                ? {
                    partialSuccess: true,
                    canRetryVideoOnly: Boolean(delivery.canRetryVideoOnly),
                    videoDeliveryAmbiguous: Boolean(delivery.videoDeliveryAmbiguous),
                    ...(delivery.videoError ? { videoError: delivery.videoError } : {}),
                }
                : {}),
            videoIncluded: Boolean(delivery.videoIncluded),
            videoEmbeddedInForward: Boolean(delivery.videoEmbeddedInForward),
            videoReusedFromCache: Boolean(delivery.videoIncluded && videoReusedFromCache),
            durationSec,
            maxVideoSec,
            ...(videoSkippedReason ? { videoSkippedReason } : {}),
            messageId: delivery.messageId ?? null,
            ...(delivery.videoMessageId != null ? { videoMessageId: delivery.videoMessageId } : {}),
            ...(delivery.anchorMessageId != null ? { anchorMessageId: delivery.anchorMessageId } : {}),
            ...(ackRes.autoMarkedRead
                ? {
                    markedRead: true,
                    markedCount: ackRes.markedCount,
                    unreadCount: ackRes.st?.unread?.length ?? 0,
                    turnCompleted: true,
                }
                : {}),
        },
    };
}
export async function deliverDigest(job) {
    const meta = await readDigestMetadata(job);
    const media = await prepareDigestVideo(meta);
    const input = reserveDigestMedia(media);
    return input.platform === 'wechat' ? deliverWechat(input) : deliverQQ(input);
}
