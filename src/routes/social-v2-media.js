import { getSocialV2SelfImage, postSocialV2SendSelfImage, postSocialV2SendGeneratedImage, } from '../v5/image-delivery.js';
import { createBackgroundDrawings } from '../bridge/background-drawing.js';
import { postSocialV2CodexGenerateImage } from '../v5/image-generation.js';
import { postSocialV2StickerNote, postSocialV2StickerRemark, postSocialV2SendSticker, postSocialV2CollectSticker, getSocialV2StickerList, } from '../v5/sticker-delivery.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordReplySuccess } from '../reply-completion.js';
import { ImageRateLimitError } from '../image-send-limits.js';
import { createWaitAndInspectRoutes } from './social-v2-wait-and-inspect.js';
import { handleExtractAndSendVideoRoute, handleSendBiliDigestForwardRoute, handleWechatSendFileRoute, reserveGroupImageQuotaSync, shouldRollbackImageQuota, } from './social-v2-wechat-file.js';
import { getImageDimensions, mimeFromBuffer, mimeFromUrl } from '../bridge/media-pipeline.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v5/reply-output-guard.js';
import { filterStickerEntries, formatStickerList, stickerForScope } from '../sticker-lib.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { handleSocialVoice } from '../v5/social-voice.js';
import { handleSocialComposition } from '../v5/social-composition.js';
import { handleStickerAdmin } from '../v5/social-sticker-admin.js';
/** 二代社交贴图/语音与媒体发送 HTTP 路由模块 (src/routes/social-v2-media.js) */
export function createSocialV2MediaRoutes(ctx, { renderers, drawingOptions } = {}) {
    const drawings = ctx.STATE_DIR ? createBackgroundDrawings(ctx, drawingOptions) : null;
    const handleWaitAndInspectRoutes = createWaitAndInspectRoutes(ctx);
    const listStickers = createStickerListHandler(ctx);
    return async function handleSocialV2MediaRoutes(req, res, url, { readBody, sendJson, closedAgentMedia = false }) {
        if (req.method === 'GET' && url.pathname === '/api/socialV2/sticker-image') {
            return getStickerImage({ ctx, req, url, sendJson });
        }
        if (req.method === 'GET' && url.pathname === '/api/socialV2/self-image')
            return getSocialV2SelfImage({ url, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-self-image')
            return postSocialV2SendSelfImage({ readBody, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-generated-image')
            return postSocialV2SendGeneratedImage({ readBody, sendJson, req, ctx });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-web-image') {
            return sendWebImage({ ctx, req, readBody, sendJson });
        }
        if (req.method === 'POST' && url.pathname === '/api/socialV2/codex-generate-image')
            return postSocialV2CodexGenerateImage({ readBody, sendJson, req, ctx, drawings, renderers });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-note')
            return postSocialV2StickerNote({ ctx, sendJson, readBody, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-remark')
            return postSocialV2StickerRemark({ ctx, sendJson, readBody, req });
        if (await handleSocialVoice(ctx, req, url, { readBody, sendJson }))
            return true;
        if (req.method === 'POST' && url.pathname === '/api/socialV2/send-sticker')
            return postSocialV2SendSticker({ ctx, sendJson, readBody, req, closedAgentMedia });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/collect-sticker')
            return postSocialV2CollectSticker({ ctx, sendJson, readBody, req });
        if (req.method === 'GET' && url.pathname === '/api/socialV2/sticker-list')
            return getSocialV2StickerList({ ctx, sendJson, url, req });
        if (req.method === 'POST' && url.pathname === '/api/socialV2/sticker-list') {
            return listStickers({ req, readBody, sendJson });
        }
        if (await handleSocialComposition(ctx, req, url, { readBody, sendJson }))
            return true;
        if (await handleStickerAdmin(ctx, req, url, { readBody, sendJson }))
            return true;
        if (await handleWechatSendFileRoute(ctx, req, url, { readBody, sendJson, reserveGroupImageQuotaSync }))
            return true;
        if (await handleExtractAndSendVideoRoute(ctx, req, url, {
            readBody,
            sendJson,
            reserveGroupImageQuotaSync,
            res,
        }))
            return true;
        if (await handleSendBiliDigestForwardRoute(ctx, req, url, {
            readBody,
            sendJson,
            reserveGroupImageQuotaSync,
        }))
            return true;
        return await handleWaitAndInspectRoutes(req, res, url, { readBody, sendJson, closedAgentMedia });
    };
}
function createStickerListHandler(ctx) {
    let lastForcedAgentStickerSync = 0; // AI 强制刷新表情库的最小间隔保护
    return async function listStickers({ req, readBody, sendJson, }) {
        if (!ctx.stickerEnabled()) {
            sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
            return true;
        }
        const body = await readBody();
        const key = String(body.key ?? '').trim();
        const query = String(body.query ?? '').trim();
        const pack = String(body.pack ?? '').trim();
        const isAgent = Boolean(req.headers['x-agent-token']);
        const compact = isAgent || body.compact === true;
        const maxCount = Math.max(1, Number(ctx.cfg.socialV2?.sticker?.maxListCount) || 250);
        const requested = Number(body.count ?? body.limit);
        const defaultCount = compact ? (query ? 15 : 20) : 30;
        const count = Math.min(maxCount, compact ? 40 : 500, Math.max(1, requested || defaultCount));
        let force = body.refresh === true;
        if (!key) {
            sendJson({ ok: false, error: 'key 不能为空' }, 400);
            return true;
        }
        if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
            sendJson({ ok: false, error: 'agent token 无效' }, 403);
            return true;
        }
        if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
            sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
            return true;
        }
        if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('listStickers')) {
            sendJson({ ok: false, error: '工具未启用：qq_list_stickers' }, 403);
            return true;
        }
        if (req.headers['x-agent-token'] && force) {
            const now = Date.now();
            if (now - lastForcedAgentStickerSync < 10000)
                force = false;
            else
                lastForcedAgentStickerSync = now;
        }
        try {
            const synced = await ctx.syncStickerLibrary(force);
            const shareCollectedAcrossGroups = ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true;
            const entries = synced?.entries ?? ctx.stickerEntries;
            const visible = typeof ctx.getVisibleStickerEntries === 'function'
                ? ctx.getVisibleStickerEntries(entries, key)
                : filterStickerEntries(entries, {
                    includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                    currentKey: key,
                    shareCollectedAcrossGroups,
                });
            const vectorScores = query && ctx.stickerVectorIndex?.queryStickerVectorScores
                ? await ctx.stickerVectorIndex.queryStickerVectorScores(query, { timeoutMs: 1200 })
                : null;
            const list = formatStickerList(visible, query, count, key, compact
                ? { pack, compact: true, maxChars: 6000, shareCollectedAcrossGroups, vectorScores }
                : { pack, shareCollectedAcrossGroups, vectorScores });
            const vectorStats = !compact && ctx.stickerVectorIndex?.getStats ? ctx.stickerVectorIndex.getStats(visible) : undefined;
            sendJson({
                ok: true,
                key,
                ...list,
                ...(vectorStats ? { vectorStats } : {}),
                syncedAt: synced?.syncedAt ?? ctx.stickerSyncedAt,
                fromCache: synced?.fromCache ?? false,
            });
        }
        catch (errorValue) {
            const error = errorValue;
            sendJson({ ok: false, error: `获取表情列表失败：${error?.message ?? error}` }, 500);
        }
        return true;
    };
}
async function getStickerImage({ ctx, req, url, sendJson, }) {
    if (!ctx.stickerEnabled()) {
        sendJson({ ok: false, error: '表情包体系已关闭' }, 403);
        return true;
    }
    const key = String(url.searchParams.get('key') ?? '').trim();
    const stickerId = String(url.searchParams.get('stickerId') ?? '').trim();
    if (!key || !stickerId) {
        sendJson({ ok: false, error: 'key 和 stickerId 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getStickerImage')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_sticker_image' }, 403);
        return true;
    }
    try {
        const entry = stickerForScope(await ctx.getStickerImageData(stickerId, key), key, {
            shareCollectedAcrossGroups: ctx.cfg?.socialV2?.sticker?.collect?.shareAcrossGroups === true,
        });
        if (!entry) {
            sendJson({ ok: false, error: `找不到表情 ${stickerId}` }, 404);
            return true;
        }
        const fetched = await ctx.readStickerImageBuffer(entry);
        const dims = getImageDimensions(fetched.buffer);
        if (dims && dims.width * dims.height > ctx.MAX_MEDIA_PIXELS) {
            sendJson({ ok: false, error: `表情图片像素超限（${dims.width}x${dims.height}），已拒绝` }, 400);
            return true;
        }
        const mimeType = mimeFromBuffer(fetched.buffer) || mimeFromUrl(entry.url);
        const prep = await ctx.toModelMedia(fetched.buffer, mimeType, `收藏表情 ${entry.id}`);
        if (!prep.ok) {
            sendJson({ ok: false, error: `表情图片无法提供给模型：${prep.error}` }, 413);
            return true;
        }
        sendJson({
            ok: true,
            key,
            sticker: {
                id: entry.id,
                desc: entry.desc || '',
                localNote: entry.localNote || '',
                tags: entry.tags || [],
                url: entry.url,
                md5: entry.md5,
            },
            image: { mimeType: prep.mimeType, data: prep.buffer.toString('base64') },
            ...(prep.note ? { note: prep.note } : {}),
        });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `获取表情图片失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
async function sendWebImage({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const plan = reserveWebImage(ctx, req, sendJson, body);
    if (!plan)
        return true;
    const { key, imageUrl, fallbackUrl, caption, kind, id, canonicalKey, st, webReserve } = plan;
    let actualReplyToMessageId = null;
    let qqSendStarted = false;
    try {
        if (body.replyToMessageId !== undefined &&
            body.replyToMessageId !== null &&
            String(body.replyToMessageId).trim() !== '') {
            const resolved = await ctx.resolveReplyTargetV2(st, kind, id, String(body.replyToMessageId).trim());
            if (!resolved) {
                if (webReserve.committed) {
                    ctx.botPermissions.releaseImageQuota?.({
                        groupId: String(id),
                        sessionKey: canonicalKey,
                        reservation: webReserve.reservation,
                    });
                }
                sendJson({ ok: false, error: `找不到要引用的消息 ${body.replyToMessageId}` }, 400);
                return true;
            }
            actualReplyToMessageId = resolved.messageId;
        }
        qqSendStarted = true;
        const result = await ctx.sendWebImageV2(canonicalKey, {
            imageUrl,
            fallbackUrl,
            replyToMessageId: actualReplyToMessageId,
            atUserId: body.atUserId,
            caption,
        });
        const now = Date.now();
        const recentText = caption ? `[图片] ${caption.slice(0, 160)}` : '[网络图片]';
        st.recentMessages.push({
            ...(result.messageId != null ? { messageId: String(result.messageId) } : {}),
            sender: '我',
            text: recentText,
            plain: recentText,
            quoteTargetIsSelf: false,
            isOwner: false,
            ownerLabel: '',
            isSelf: true,
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            time: now,
        });
        const rLim = Number(ctx.cfg.socialV2?.context?.recentLimit) || 100;
        if (st.recentMessages.length > rLim)
            st.recentMessages.splice(0, st.recentMessages.length - rLim);
        recordReplySuccess(st, now);
        st.preSleepWaitSatisfiedAt = 0;
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
        let autoMarkedRead = false;
        let markedCount = 0;
        if (body.throughSeq !== undefined && body.throughSeq !== null) {
            try {
                const reqSeq = ctx.requestedReadThroughSeqV2(st, body, true);
                markedCount = ctx.acknowledgeMessagesV2(st, reqSeq);
                const canAutoFinish = !(ctx.isSleepingConfigV2(st.wakeConfig) && ctx.preSleepWaitBlockedV2(st, key));
                if (canAutoFinish) {
                    if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil)
                        st.wakeConfig.infinite = true;
                    ctx.ensureWakeableV2(st, { key });
                    st.wakeConfig.confirmedAt = Date.now();
                    st.wakeConfig.confirmedBy = 'send_web_image_through_seq';
                    ctx.cancelReplyCheckV2(key);
                    ctx.markReadCalledKeys.add(key);
                    autoMarkedRead = true;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-media:cleanup:handleSocialV2MediaRoutes.cancelReplyCheckV2', cause);
            }
        }
        ctx.saveSocialV2State();
        ctx.log(`[web-image] 已发送网络图片 ${key}: ${result.usedUrl.slice(0, 90)}${result.usedFallback ? ' (fallback)' : ''}`);
        ctx.appendActivity(`${key} [reserved2] 发送网络图片${caption ? '：' + caption.slice(0, 40) : ''}`);
        sendJson({
            ok: true,
            key,
            messageId: result.messageId,
            usedFallback: result.usedFallback,
            bytes: result.bytes,
            ...(autoMarkedRead
                ? {
                    markedRead: true,
                    markedCount,
                    unreadCount: st.unread.length,
                    turnCompleted: true,
                    nextAction: '图片已发出且已读收尾已一步完成，无需再调用 qq_mark_read，请立即结束回复。',
                }
                : {}),
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (webReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
            ctx.botPermissions.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: canonicalKey,
                reservation: webReserve.reservation,
            });
        }
        if (error instanceof ImageRateLimitError) {
            sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
            return true;
        }
        sendJson({ ok: false, error: `发送网络图片失败：${error?.message ?? error}` }, 400);
    }
    return true;
}
function reserveWebImage(ctx, req, sendJson, body) {
    const key = String(body.key ?? '').trim();
    const imageUrl = String(body.imageUrl ?? body.url ?? '').trim();
    const fallbackUrl = String(body.fallbackUrl ?? '').trim();
    const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
    if (!key || !imageUrl) {
        sendJson({ ok: false, error: 'key 和 imageUrl 不能为空' }, 400);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendWebImage')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_web_image' }, 403);
        return null;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return null;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return null;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return null;
    }
    const { kind, id, platform } = target;
    const canonicalKey = target.key || key;
    if (!ctx.modeAllowed(canonicalKey, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return null;
    }
    if (ctx.shouldBlockSilentReply(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return null;
    }
    if (caption) {
        const capGuard = evaluateReplyGuard(caption, {
            shouldAudit: ctx.shouldAuditKey ? ctx.shouldAuditKey(canonicalKey) : true,
            hasKnownTokenFragment: ctx.hasKnownTokenFragment,
        });
        if (!capGuard.allowed || SENSITIVE_RE.test(caption)) {
            sendJson({
                ok: false,
                error: `安全审计拦截：配文包含疑似敏感凭据或违规内容（${capGuard.reason || 'sensitive_pattern'}），已拒绝发送`,
            }, 403);
            return null;
        }
    }
    const st = ctx.getSocialV2State(canonicalKey);
    const hasWebAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
    const webReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasWebAt);
    if (!webReserve.allowed) {
        sendJson({ ok: false, error: webReserve.reason }, 403);
        return null;
    }
    return { key, imageUrl, fallbackUrl, caption, kind, id, canonicalKey, st, webReserve };
}
