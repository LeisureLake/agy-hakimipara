import { resolveMessageImages } from './inspect-contracts.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createHash } from 'node:crypto';
import { saveLocalVideoWatchNote } from '../native-media.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { MULTI_IMAGE_INLINE_MCP_BYTES } from '../v5/inspect-contracts.js';
export async function postAuthorizeRead({ ctx, readBody, sendJson }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    const token = String(body.token ?? '').trim();
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    if (!token || !ctx.agentTokenOk(key, token)) {
        // 空 token 一律拒绝：该端点对 agent 流量开放（见 startConsoleServer 里的
        // agent 白名单），而 MCP 的 agentApi 总是带着真实控制台令牌，
        // 所以「不传 token 就跳过校验」等于把它变成免鉴权端点。
        sendJson({
            ok: false,
            error: token
                ? 'agent token 无效'
                : '缺少会话令牌；旧只读工具在需要令牌的模式下不可用，请改用带会话令牌的 v2 读工具',
        }, 403);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return true;
    }
    sendJson({ ok: true, key });
    return true;
}
async function validateImages({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const messageId = String(url.searchParams.get('messageId') ?? '').trim();
    const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
    const target = validateRouteSessionTarget(key, url.searchParams.get('platform'), ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    if (!messageId) {
        sendJson({ ok: false, error: 'messageId 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode === 'reserved2' && !agentToken) {
        sendJson({ ok: false, error: 'reserved2 模式读取图片必须携带 agent token' }, 403);
        return true;
    }
    if (ctx.currentMode === 'chat' || ctx.currentMode === 'reserved') {
        sendJson({
            ok: false,
            error: '一代 chat/reserved 模式图片已自动内联，按需图片工具仅 reserved2 模式可用',
        }, 403);
        return true;
    }
    if (agentToken && !ctx.agentTokenOk(key, agentToken)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return true;
    }
    if (agentToken && !ctx.v2ToolEnabled('getImages')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
        return true;
    }
    if (!agentToken && ctx.currentMode === 'closed-agent' && !ctx.v2ToolEnabled('getImages')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_message_images' }, 403);
        return true;
    }
    const rawMedia = await resolveMessageImages(ctx, target.key, kind, id, messageId);
    const visualMedia = (Array.isArray(rawMedia) ? rawMedia : [])
        .filter((m) => m && typeof m === 'object' && m.kind !== 'video' && m.kind !== 'audio')
        .map((m, idx) => ({ ...m, _displayIndex: idx + 1 }));
    const rawIdxParam = url.searchParams.get('imageIndex') ?? url.searchParams.get('index');
    let selectedIndex = null;
    if (rawIdxParam !== null && String(rawIdxParam).trim() !== '') {
        const parsedIdx = Number(rawIdxParam);
        if (!Number.isInteger(parsedIdx) || parsedIdx < 0) {
            sendJson({ ok: false, error: 'imageIndex 必须是非负整数（1 表示第 1 张图）' }, 400);
            return true;
        }
        selectedIndex = parsedIdx === 0 ? 1 : parsedIdx;
    }
    const rawSliceParam = url.searchParams.get('sliceIndex') ?? url.searchParams.get('slice');
    let selectedSliceIndex = null;
    if (rawSliceParam !== null && String(rawSliceParam).trim() !== '') {
        const parsedSlice = Number(rawSliceParam);
        if (!Number.isInteger(parsedSlice) || parsedSlice < 1 || parsedSlice > 40) {
            sendJson({ ok: false, error: 'sliceIndex 必须是 1~40 的正整数（1 表示第 1 段）' }, 400);
            return true;
        }
        selectedSliceIndex = parsedSlice;
        if (selectedIndex === null)
            selectedIndex = 1;
    }
    return { key, visualMedia, messageId, selectedIndex, target, selectedSliceIndex };
}
export async function getImagesMessage(call) {
    const { ctx, sendJson } = call;
    const prepared = await validateImages(call);
    if (prepared === true)
        return true;
    const { key, visualMedia, messageId, selectedIndex, target, selectedSliceIndex } = prepared;
    let unreadSummary = null;
    const v2State = ctx.socialV2?.conversations?.get(key);
    if (v2State && Array.isArray(v2State.unread) && v2State.unread.length > 0) {
        const latestUnread = v2State.unread.slice(-5).map((m) => ({
            seq: m?.seq,
            sender: m?.sender || '',
            text: String(m?.text || m?.plain || '').slice(0, 120),
            time: m?.time || 0,
        }));
        const lastSeq = Number(latestUnread.at(-1)?.seq || v2State.lastUnreadSeq || 0);
        unreadSummary = {
            unreadCount: v2State.unread.length,
            readThroughSeq: lastSeq,
            latestUnread,
        };
    }
    if (!visualMedia.length) {
        sendJson({
            ok: true,
            messageId,
            totalImages: 0,
            media: [],
            images: [],
            ...unreadSummary,
            note: '该消息没有可读取的图片/表情元数据',
        });
        return true;
    }
    if (selectedIndex !== null && selectedIndex > visualMedia.length) {
        sendJson({
            ok: false,
            error: `imageIndex=${selectedIndex} 超出本条消息图片数量（共 ${visualMedia.length} 张，有效范围 1~${visualMedia.length}）`,
        }, 400);
        return true;
    }
    const targetMedia = selectedIndex !== null ? [visualMedia[selectedIndex - 1]] : visualMedia;
    const isMultiInlineBatch = selectedIndex === null && visualMedia.length > 1;
    const inlineByteBudget = isMultiInlineBatch ? MULTI_IMAGE_INLINE_MCP_BYTES : 126 * 1024;
    try {
        const images = await ctx.fetchMediaData(targetMedia, {
            sessionKey: target.key,
            maxTotalModelBytes: inlineByteBudget,
            ...(selectedSliceIndex !== null ? { sliceIndex: selectedSliceIndex } : {}),
            autoSliceLongImage: true,
        });
        const hasLongImage = images.some((it) => it?.isLongImage === true);
        const usedRawBytes = images.reduce((sum, it) => sum + (typeof it?.data === 'string' ? Math.ceil((it.data.length * 3) / 4) : 0), 0);
        const recentMsgText = Array.isArray(v2State?.recentMessages)
            ? v2State.recentMessages
                .filter((m) => m && !m.isSelf)
                .slice(-3)
                .map((m) => String(m.plain || m.text || ''))
                .join('\n')
            : '';
        let selfReferenceImage = null;
        if (!isMultiInlineBatch &&
            !hasLongImage &&
            selectedSliceIndex === null &&
            typeof ctx.getSelfAvatarThumbForSession === 'function' &&
            usedRawBytes < 96 * 1024) {
            try {
                const candidateThumb = await ctx.getSelfAvatarThumbForSession(target.key, images, recentMsgText);
                const thumbRawBytes = typeof candidateThumb?.data === 'string' ? Math.ceil((candidateThumb.data.length * 3) / 4) : 0;
                if (candidateThumb && usedRawBytes + thumbRawBytes <= 112 * 1024) {
                    selfReferenceImage = candidateThumb;
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wait-and-inspect:fallback:getImagesMessage.getSelfAvatarThumbForSession', cause);
            }
        }
        const mediaClean = targetMedia.map(({ _displayIndex, ...rest }) => rest);
        sendJson({
            ok: true,
            messageId,
            totalImages: visualMedia.length,
            ...(selectedIndex !== null ? { selectedIndex } : {}),
            ...(selectedSliceIndex !== null ? { selectedSliceIndex } : {}),
            ...(hasLongImage ? { hasLongImage: true } : {}),
            replyDigest: createHash('sha256')
                .update(`${key}:${messageId}:${images.length}`)
                .digest('hex')
                .slice(0, 8),
            media: mediaClean,
            images,
            ...(selfReferenceImage ? { selfReferenceImage } : {}),
            ...unreadSummary,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        ctx.log(`图片查询失败 ${key} ${messageId}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `图片查询失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
export async function postImagesVideoNote({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const key = String(body?.key ?? '').trim();
    const messageId = String(body?.messageId ?? '').trim();
    const videoKey = String(body?.videoKey ?? body?.keyHash ?? '').trim();
    const note = String(body?.note ?? body?.watchNote ?? body?.saveNote ?? '').trim();
    const agentToken = String(req.headers['x-agent-token'] ?? body?.token ?? '').trim();
    const target = validateRouteSessionTarget(key, body?.platform, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    if (!messageId && !videoKey) {
        sendJson({ ok: false, error: 'messageId 或 videoKey 至少提供一个' }, 400);
        return true;
    }
    if (ctx.currentMode === 'reserved2' && !agentToken) {
        sendJson({ ok: false, error: 'reserved2 模式保存视频笔记必须携带 agent token' }, 403);
        return true;
    }
    if (ctx.currentMode === 'chat' || ctx.currentMode === 'reserved') {
        sendJson({ ok: false, error: '一代 chat/reserved 模式禁止保存视频笔记' }, 403);
        return true;
    }
    if (agentToken && !ctx.agentTokenOk(key, agentToken)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    const { kind, id, platform } = target;
    if (!ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许操作该会话' }, 403);
        return true;
    }
    if ((agentToken || ctx.currentMode === 'closed-agent') && !ctx.v2ToolEnabled('getImages')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_message_video' }, 403);
        return true;
    }
    try {
        const saved = saveLocalVideoWatchNote({
            stateDir: ctx.STATE_DIR,
            sessionKey: target.key,
            messageId,
            videoKey,
            note,
            nowMs: typeof ctx.now === 'function' ? ctx.now() : Date.now(),
        });
        sendJson(saved);
    }
    catch (errValue) {
        const err = errValue;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
    }
    return true;
}
