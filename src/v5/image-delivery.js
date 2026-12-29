import { ImageRateLimitError } from '../image-send-limits.js';
import { reserveImagegenGuardOrReject, shouldRollbackImageQuota, } from './image-quota-policy.js';
import { reserveGroupImageQuotaSync } from './routes-social-v2-wechat-file-services.js';
import fs from 'node:fs';
import path from 'node:path';
import { mimeFromBuffer } from './media-formats.js';
import { normalizeGeneratedTaskSessionKey, sendImageCaptionIfAny, verifyGeneratedImageResend, } from '../generated-preview.js';
import { sniffWakePromptIntents } from './wake-intents.js';
import { validateRouteSessionTarget } from '../platform-key.js';
export async function getSocialV2SelfImage({ url, sendJson, req, ctx, }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getSelfImage')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_self_image' }, 403);
        return true;
    }
    const selfPath = ctx.resolveSelfAvatarPath();
    try {
        const buf = await fs.promises.readFile(selfPath).catch((err) => {
            if (err.code === 'ENOENT')
                return null;
            throw err;
        });
        if (!buf) {
            sendJson({ ok: false, error: '未找到猫猫形象图片 assets/cat-avatar.png' }, 404);
            return true;
        }
        const mimeType = mimeFromBuffer(buf) || 'image/png';
        sendJson({ ok: true, key, image: { mimeType, data: buf.toString('base64') } });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `读取 AI 形象图片失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
export async function postSocialV2SendSelfImage({ readBody, sendJson, req, ctx, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendSelfImage')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_self_image' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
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
    if (ctx.shouldBlockSilentReply(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const imgReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, false);
    if (!imgReserve.allowed) {
        sendJson({ ok: false, error: imgReserve.reason }, 403);
        return true;
    }
    const qqSendStarted = true;
    try {
        const result = await ctx.sendSelfImageV2(key);
        sendJson({ ok: true, key, messageId: result.messageId });
    }
    catch (errorValue) {
        const error = errorValue;
        if (imgReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
            ctx.botPermissions.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: key,
                reservation: imgReserve.reservation,
            });
        }
        sendJson({ ok: false, error: `发送形象图片失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
export async function postSocialV2SendGeneratedImage({ readBody, sendJson, req, ctx, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const imagePath = String((body.previewOnly === true ? body.previewPath : body.imagePath) ?? '').trim();
    if (!key || !imagePath) {
        sendJson({ ok: false, error: 'key 和 imagePath 不能为空' }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('sendGeneratedImage')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_generated_image' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!req.headers['x-agent-token']) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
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
    if (ctx.shouldBlockSilentReply(canonicalKey)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    if (body.previewOnly === true) {
        try {
            const preview = await ctx.sendGeneratedImageV2(canonicalKey, imagePath, { previewOnly: true });
            sendJson({ ok: true, ...preview });
        }
        catch {
            sendJson({ ok: false, error: '仅能预览当前会话十分钟内生成的有效图片（最多 4 MB）' }, 403);
        }
        return true;
    }
    const delivery = resolveImageDelivery(ctx, body, canonicalKey, kind, platform, sendJson);
    if (!delivery)
        return true;
    const { resendAuth, activeGenUserIds, activeImageTaskId } = delivery;
    const igGuardRes = reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson);
    if (!igGuardRes.allowed)
        return true;
    const hasGenAt = body.atUserId !== undefined && body.atUserId !== null && String(body.atUserId).trim() !== '';
    const genReserve = reserveGroupImageQuotaSync(ctx, kind, id, canonicalKey, hasGenAt);
    if (!genReserve.allowed) {
        if (igGuardRes.reservation)
            ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        sendJson({ ok: false, error: genReserve.reason }, 403);
        return true;
    }
    const qqSendStarted = true;
    try {
        const result = await ctx.sendGeneratedImageV2(canonicalKey, imagePath, {
            replyToMessageId: body.replyToMessageId,
            atUserId: body.atUserId,
            requesterUserIds: activeGenUserIds,
            imageTaskId: activeImageTaskId,
            ...(resendAuth ? { resendAuth } : {}),
        });
        ctx.log(`[generated-image] 已发送生成图片 ${key}: ${path.basename(imagePath)}`);
        ctx.appendActivity(`${key} [reserved2] 发送 AI 生成图片`);
        const captionSent = await sendImageCaptionIfAny(ctx, {
            canonicalKey,
            key,
            kind,
            id,
            rawCaption: body.caption ?? '',
        });
        sendJson({
            ok: true,
            key,
            messageId: 'messageId' in result ? result.messageId : undefined,
            ...(captionSent ? { captionSent: true } : {}),
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (igGuardRes.reservation && shouldRollbackImageQuota(error, { qqSendStarted })) {
            ctx.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        }
        if (genReserve.committed && shouldRollbackImageQuota(error, { qqSendStarted })) {
            ctx.botPermissions.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: canonicalKey,
                reservation: genReserve.reservation,
            });
        }
        if (error?.status === 403) {
            sendJson({ ok: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, 403);
            return true;
        }
        if (error instanceof ImageRateLimitError) {
            sendJson({ ok: false, error: error.message, retryAfterSeconds: error.retryAfterSeconds }, 429);
            return true;
        }
        sendJson({ ok: false, error: `发送生成图片失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
function resolveImageDelivery(ctx, body, canonicalKey, kind, platform, sendJson) {
    let resendAuth = null;
    const nowMs = Number(body?._nowMs) > 0 ? Number(body._nowMs) : Date.now();
    const bareKey = normalizeGeneratedTaskSessionKey(canonicalKey);
    const rawLease = ctx.activeTurnReadOnlyLeases?.get?.(canonicalKey) || ctx.activeTurnReadOnlyLeases?.get?.(bareKey) || null;
    const validLease = rawLease && Number(rawLease.expiresAt) > nowMs ? rawLease : null;
    const activeGenUserIds = Array.isArray(validLease?.imageGenUserIds) ? [...validLease.imageGenUserIds] : [];
    const activeImageTaskId = String(validLease?.imageTaskId || '');
    const stConv = ctx.socialV2?.conversations?.get?.(canonicalKey) || ctx.socialV2?.conversations?.get?.(bareKey) || null;
    let isDeliveryOnly = Boolean(body?.resendOnly === true ||
        validLease?.deliveryOnly ||
        (validLease?.enforceActionGate &&
            Array.isArray(validLease.allowedCategories) &&
            validLease.allowedCategories.includes('imageSend') &&
            !validLease.allowedCategories.includes('imageGen')));
    let requesterUserIds = Array.isArray(validLease?.imageDeliveryUserIds)
        ? [...validLease.imageDeliveryUserIds]
        : [];
    if (!validLease &&
        !isDeliveryOnly &&
        kind === 'group' &&
        Array.isArray(stConv?.unread) &&
        stConv.unread.length > 0) {
        const unreadSniff = sniffWakePromptIntents({ unreadMessages: stConv.unread });
        if (unreadSniff.needsImageDelivery && !unreadSniff.needsImageGen) {
            isDeliveryOnly = true;
            requesterUserIds = unreadSniff.imageDeliveryUserIds || [];
        }
    }
    else if (isDeliveryOnly &&
        requesterUserIds.length === 0 &&
        Array.isArray(stConv?.unread) &&
        stConv.unread.length > 0) {
        requesterUserIds = sniffWakePromptIntents({ unreadMessages: stConv.unread }).imageDeliveryUserIds || [];
    }
    if (isDeliveryOnly) {
        const ownerQq = String(ctx.cfg?.ownerQQ ?? ctx.cfg?.ownerQq ?? ctx.cfg?.socialV2?.ownerQQ ?? '').trim();
        const adminQqs = new Set([
            ...(Array.isArray(ctx.cfg?.adminQQs) ? ctx.cfg.adminQQs : []),
            ...(Array.isArray(ctx.cfg?.socialV2?.adminQQs) ? ctx.cfg.socialV2.adminQQs : []),
        ]
            .map((x) => String(x).trim())
            .filter(Boolean));
        const isOwnerCaller = Boolean((typeof ctx.isOwnerSession === 'function' && ctx.isOwnerSession(canonicalKey)) ||
            requesterUserIds.some((uid) => (ownerQq && uid === ownerQq) ||
                adminQqs.has(uid) ||
                (typeof ctx.isOwnerUser === 'function' && ctx.isOwnerUser(uid, platform))));
        const preCheck = verifyGeneratedImageResend({
            key: canonicalKey,
            requesterUserIds,
            isOwner: isOwnerCaller,
            now: nowMs,
        });
        if (!preCheck.allowed) {
            sendJson({ ok: false, error: preCheck.error, code: preCheck.code }, preCheck.status || 403);
            return null;
        }
        resendAuth = { enabled: true, requesterUserIds, isOwner: isOwnerCaller, now: nowMs };
    }
    return { resendAuth, activeGenUserIds, activeImageTaskId };
}
