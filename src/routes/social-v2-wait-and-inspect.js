import { fallbackChannel } from '../runtime-error-telemetry.js';
import { resolveVideoCallerIsOwner, } from '../v5/inspect-contracts.js';
import { parsePlatformKey, isGroupSessionKey, validateRouteSessionTarget } from '../platform-key.js';
import path from 'node:path';
import { LOCAL_VIDEO_POLICY_DEFAULTS, extractVideoStoryboardGrid, lookupLocalVideoCacheByMessage, prepareLocalVideoWithCache, prepareNativeAudioFile, } from '../native-media.js';
import { sanitizeCanonicalFactKey } from '../semantic-backend.js';
import { MULTI_IMAGE_INLINE_MCP_BYTES, limitMcpWait, } from '../v5/inspect-contracts.js';
import { postSocialV2CheckSend, getSocialV2ToolLog, postSocialV2ToolLogClear, getSocialV2Feedback, postSocialV2FeedbackClear, postSocialV2Feedback, getSocialV2MyRecent, postSocialV2RecordSent, getSocialV2MessageDetail, getSocialV2QqFaces, getSocialV2ActiveMembers, getSocialV2GroupMembers, } from '../v5/inspect-activity.js';
import { postSocialV2MemoryUpdate, getSocialV2Memory, postSocialV2MemoryRemove, postSocialV2MemoryClear, } from '../v5/inspect-memory.js';
import { getSocialV2SlangQuery, postSocialV2SlangSubmit } from '../v5/inspect-slang.js';
import { postSocialV2Wait } from '../v5/inspect-wait.js';
import { getSocialV2ForwardMessage, postSocialV2ForwardMedia } from '../v5/inspect-forward.js';
import { postAuthorizeRead, getImagesMessage, postImagesVideoNote } from '../v5/inspect-media.js';
import { postSendGroupOrPrivateOrReply, getSocialV2ScheduleView } from '../v5/inspect-delivery.js';
export function createWaitAndInspectRoutes(ctx) {
    return async function handleWaitAndInspectRoutes(req, res, url, { readBody, sendJson }) {
        const call = { ctx, req, res, url, readBody, sendJson };
        if (req.method === 'POST' && url.pathname === '/api/socialV2/wait')
            return postSocialV2Wait(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/check-send')
            return postSocialV2CheckSend(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/tool-log')
            return getSocialV2ToolLog(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/tool-log/clear')
            return postSocialV2ToolLogClear(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/feedback')
            return getSocialV2Feedback(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/feedback-clear')
            return postSocialV2FeedbackClear(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/feedback')
            return postSocialV2Feedback(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/my-recent')
            return getSocialV2MyRecent(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/record-sent')
            return postSocialV2RecordSent(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/message-detail')
            return getSocialV2MessageDetail(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/qq-faces')
            return getSocialV2QqFaces(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/forward-message')
            return getSocialV2ForwardMessage(call);
        if (req.method === 'POST' && url.pathname === '/api/socialV2/forward-media')
            return postSocialV2ForwardMedia(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/active-members')
            return getSocialV2ActiveMembers(call);
        if (req.method === 'GET' && url.pathname === '/api/socialV2/group-members')
            return getSocialV2GroupMembers(call);
        const handleInspectionRequest = () => {
            if (req.method === 'POST' && url.pathname === '/api/socialV2/memory-append')
                return postSocialV2MemoryAppend(call);
            if (req.method === 'POST' && url.pathname === '/api/socialV2/memory-update')
                return postSocialV2MemoryUpdate(call);
            if (req.method === 'GET' && url.pathname === '/api/socialV2/memory')
                return getSocialV2Memory(call);
            if (req.method === 'POST' && url.pathname === '/api/socialV2/memory-remove')
                return postSocialV2MemoryRemove(call);
            if (req.method === 'POST' && url.pathname === '/api/socialV2/memory-clear')
                return postSocialV2MemoryClear(call);
            if (req.method === 'GET' && url.pathname === '/api/socialV2/slang/query')
                return getSocialV2SlangQuery(call);
            if (req.method === 'POST' && url.pathname === '/api/socialV2/slang/submit')
                return postSocialV2SlangSubmit(call);
            if (req.method === 'POST' && url.pathname === '/api/authorize/read')
                return postAuthorizeRead(call);
            if (req.method === 'GET' && url.pathname === '/api/images/message')
                return getImagesMessage(call);
            if (req.method === 'GET' &&
                (url.pathname === '/api/images/video' || url.pathname === '/api/images/audio'))
                return getImagesVideoOrAudio(call);
            if (req.method === 'POST' && url.pathname === '/api/images/video-note')
                return postImagesVideoNote(call);
            if (req.method === 'POST' &&
                (url.pathname === '/api/send/group' ||
                    url.pathname === '/api/send/private' ||
                    url.pathname === '/api/send/reply'))
                return postSendGroupOrPrivateOrReply(call);
            if (req.method === 'GET' && url.pathname === '/api/socialV2/schedule-view')
                return getSocialV2ScheduleView(call);
            if (req.method === 'POST' && url.pathname === '/api/socialV2/schedule-adjust')
                return postSocialV2ScheduleAdjust(call);
            return false;
        };
        return handleInspectionRequest();
    };
}
export { MULTI_IMAGE_INLINE_MCP_BYTES, limitMcpWait };
function validateMediaSource({ ctx, req, url, sendJson }) {
    const isVideo = url.pathname === '/api/images/video';
    const targetKind = isVideo ? 'video' : 'audio';
    const toolLabel = isVideo ? 'qq_get_message_video' : 'qq_get_message_audio';
    const key = String(url.searchParams.get('key') ?? '').trim();
    const messageId = String(url.searchParams.get('messageId') ?? '').trim();
    const mode = String(url.searchParams.get('mode') ?? 'native')
        .trim()
        .toLowerCase();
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
        sendJson({ ok: false, error: `reserved2 模式读取${isVideo ? '视频' : '音频'}必须携带 agent token` }, 403);
        return true;
    }
    if (ctx.currentMode === 'chat' || ctx.currentMode === 'reserved') {
        sendJson({ ok: false, error: `一代 chat/reserved 模式禁止通过按需接口读取${isVideo ? '视频' : '音频'}` }, 403);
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
    if ((agentToken || ctx.currentMode === 'closed-agent') && !ctx.v2ToolEnabled('getImages')) {
        sendJson({ ok: false, error: `工具未启用：${toolLabel}` }, 403);
        return true;
    }
    const mediaList = ctx.findMessageMedia(key, messageId).filter((m) => m?.kind === targetKind);
    if (!mediaList.length) {
        sendJson({
            ok: true,
            messageId,
            [isVideo ? 'videos' : 'audios']: [],
            note: `该消息没有可读取的${isVideo ? '视频' : '音频/语音'}内容`,
        });
        return true;
    }
    return { target, isVideo, messageId, agentToken, mediaList, mode };
}
function lookupMediaCache({ ctx, url, sendJson }, { target, isVideo, messageId, agentToken, mediaList, mode }) {
    const cacheDir = path.join(ctx.STATE_DIR, 'media-cache');
    const isOwner = resolveVideoCallerIsOwner(ctx, target.key, agentToken);
    const forceRewatch = url.searchParams.get('forceRewatch') === '1' || url.searchParams.get('forceRewatch') === 'true';
    const targetMedia = mediaList.slice(0, 2);
    const omittedVideoCount = isVideo ? Math.max(0, mediaList.length - targetMedia.length) : 0;
    const multiVideoMeta = isVideo
        ? {
            totalVideos: mediaList.length,
            ...(omittedVideoCount > 0
                ? {
                    omittedVideoCount,
                    remainingHint: `本条消息共包含 ${mediaList.length} 个视频，单次最多处理前 2 个（已略过其余 ${omittedVideoCount} 个）`,
                }
                : {}),
        }
        : {};
    if (isVideo && mode !== 'grid') {
        const cachedHits = lookupLocalVideoCacheByMessage({
            stateDir: ctx.STATE_DIR,
            sessionKey: target.key,
            messageId,
            expectedCount: targetMedia.length,
            isOwner,
            forceRewatch,
            nowMs: typeof ctx.now === 'function' ? ctx.now() : Date.now(),
        });
        if (cachedHits && cachedHits.length >= targetMedia.length) {
            sendJson({
                ok: true,
                messageId,
                ...multiVideoMeta,
                videos: cachedHits.slice(0, targetMedia.length),
            });
            return true;
        }
    }
    return { isOwner, targetMedia, cacheDir, forceRewatch, multiVideoMeta };
}
function openMediaBudget({ url, req, res }, { agentToken, isVideo }, { isOwner }) {
    const routeStartedAt = Date.now();
    const rawBudgetMs = Number(url.searchParams.get('budgetMs'));
    const effectiveBudgetMs = Number.isFinite(rawBudgetMs) && rawBudgetMs > 0
        ? Math.min(165_000, Math.max(1_500, Math.round(rawBudgetMs)))
        : agentToken
            ? 135_000
            : 0;
    const deadlineMs = effectiveBudgetMs > 0 ? routeStartedAt + effectiveBudgetMs : 0;
    const rawMinTranscodeMs = Number(url.searchParams.get('minTranscodeBudgetMs'));
    const minTranscodeBudgetMs = Number.isFinite(rawMinTranscodeMs) && rawMinTranscodeMs > 0
        ? Math.min(60_000, Math.max(2_000, Math.round(rawMinTranscodeMs)))
        : 15_000;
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
    const rawMaxBytes = isVideo
        ? isOwner
            ? LOCAL_VIDEO_POLICY_DEFAULTS.ownerRawMaxBytes
            : LOCAL_VIDEO_POLICY_DEFAULTS.groupRawMaxBytes
        : 0;
    return { abortCtrl, deadlineMs, rawMaxBytes, minTranscodeBudgetMs, onReqClosed, onResClosed };
}
function readMediaItem(ctx, { target, messageId, isVideo, mode }, { cacheDir, isOwner, forceRewatch }, { abortCtrl, deadlineMs, rawMaxBytes, minTranscodeBudgetMs }) {
    return async (item, i) => {
        if (abortCtrl.signal.aborted) {
            return { index: i + 1, ok: false, aborted: true, error: '客户端连接已断开' };
        }
        const remBeforeFetch = deadlineMs > 0 ? deadlineMs - Date.now() : Infinity;
        if (isVideo && remBeforeFetch < 2_200) {
            return {
                index: i + 1,
                ok: false,
                budgetExhausted: true,
                error: '视频读取响应时间预算已耗尽',
            };
        }
        const fetchTimeoutMs = Number.isFinite(remBeforeFetch)
            ? Math.min(60_000, Math.max(2_000, remBeforeFetch - 2_000))
            : 45_000;
        try {
            const fetched = await ctx.fetchOneBotAvBuffer(item, {
                messageId,
                sessionKey: target.key,
                maxBytes: rawMaxBytes,
                timeoutMs: fetchTimeoutMs,
                signal: abortCtrl.signal,
            });
            if (abortCtrl.signal.aborted) {
                return { index: i + 1, ok: false, aborted: true, error: '客户端连接已断开' };
            }
            if (!fetched?.buffer) {
                return { index: i + 1, ok: false, error: fetched?.error || '未能从 OneBot 获取媒体文件' };
            }
            if (isVideo) {
                if (mode === 'grid') {
                    const grid = await extractVideoStoryboardGrid({
                        buffer: fetched.buffer,
                        signal: abortCtrl.signal,
                        deadlineMs,
                    });
                    return grid.ok
                        ? {
                            index: i + 1,
                            ok: true,
                            mode: 'grid',
                            mimeType: grid.mimeType,
                            data: grid.data,
                            bytes: grid.bytes,
                        }
                        : { index: i + 1, ok: false, error: grid.error };
                }
                const prep = await prepareLocalVideoWithCache({
                    buffer: fetched.buffer,
                    stateDir: ctx.STATE_DIR,
                    cacheDir,
                    sessionKey: target.key,
                    messageId,
                    isOwner,
                    forceRewatch,
                    nowMs: typeof ctx.now === 'function' ? ctx.now() : Date.now(),
                    signal: abortCtrl.signal,
                    deadlineMs,
                    minTranscodeBudgetMs,
                });
                if (prep.ok) {
                    return { index: i + 1, ...prep };
                }
                if (abortCtrl.signal.aborted || prep.aborted) {
                    return {
                        index: i + 1,
                        ok: false,
                        aborted: true,
                        error: prep.error || '客户端连接已断开',
                    };
                }
                const grid = await extractVideoStoryboardGrid({
                    buffer: fetched.buffer,
                    signal: abortCtrl.signal,
                    deadlineMs,
                });
                return grid.ok
                    ? {
                        index: i + 1,
                        ok: true,
                        mode: 'grid',
                        mimeType: grid.mimeType,
                        data: grid.data,
                        bytes: grid.bytes,
                        ...(prep.error ? { fallbackReason: prep.error } : {}),
                        ...(prep.budgetExhausted ? { degradedByBudget: true } : {}),
                    }
                    : { index: i + 1, ok: false, error: prep.error || grid.error };
            }
            const prep = await prepareNativeAudioFile({ buffer: fetched.buffer, cacheDir });
            return prep.ok
                ? {
                    index: i + 1,
                    ok: true,
                    filePath: prep.filePath,
                    mimeType: prep.mimeType,
                    bytes: prep.bytes,
                    transcoded: prep.transcoded,
                }
                : { index: i + 1, ok: false, error: prep.error };
        }
        catch (errValue) {
            const err = errValue;
            return { index: i + 1, ok: false, error: err?.message ?? String(err) };
        }
    };
}
async function getImagesVideoOrAudio(call) {
    const { ctx, req, res, sendJson } = call;
    const source = validateMediaSource(call);
    if (source === true)
        return true;
    const { target, isVideo, messageId } = source;
    let transcript = '';
    const avBot = ctx.getBotForKey ? ctx.getBotForKey(target.key) : ctx.bot;
    if (!isVideo && avBot?.isConnected) {
        try {
            const ptt = await avBot.call('fetch_ptt_text', { message_id: String(messageId) }, { timeoutMs: 4000 });
            transcript = String(ptt?.text || ptt?.data?.text || '')
                .trim()
                .slice(0, 800);
        }
        catch (cause) {
            fallbackChannel.publish('routes.social-v2-wait-and-inspect:fallback:getImagesVideoOrAudio.call', cause);
        }
    }
    const cache = lookupMediaCache(call, source);
    if (cache === true)
        return true;
    const { targetMedia, multiVideoMeta } = cache;
    const budget = openMediaBudget(call, source, cache);
    const { abortCtrl, onReqClosed, onResClosed } = budget;
    try {
        const results = await Promise.all(targetMedia.map(readMediaItem(ctx, source, cache, budget)));
        if (!abortCtrl.signal.aborted) {
            sendJson({
                ok: true,
                messageId,
                ...multiVideoMeta,
                ...(transcript ? { transcript } : {}),
                [isVideo ? 'videos' : 'audios']: results,
            });
        }
    }
    finally {
        req?.off?.('close', onReqClosed);
        res?.off?.('close', onResClosed);
    }
    return true;
}
async function postSocialV2ScheduleAdjust({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const key = String(body?.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    const agentTok = String(req.headers['x-agent-token'] ?? '').trim();
    if (req.headers['x-agent-call'] !== undefined || req.headers['x-agent-token'] !== undefined) {
        if (!agentTok || !ctx.agentTokenOk(key, agentTok)) {
            sendJson({ ok: false, error: 'agent token 无效' }, 403);
            return true;
        }
        if (!ctx.v2SessionAllowed(key)) {
            sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
            return true;
        }
        const ownerOk = typeof ctx.isOwnerAgentToken === 'function'
            ? ctx.isOwnerAgentToken(agentTok)
            : Boolean(ctx.isOwnerSessionKey?.(key));
        if (!ownerOk) {
            sendJson({ ok: false, error: '仅允许主人私聊或控制台调整每日日程' }, 403);
            return true;
        }
    }
    if (!ctx.agyDailySchedule) {
        sendJson({ ok: false, error: 'AGY 每日日程引擎未初始化' }, 503);
        return true;
    }
    try {
        const res = await ctx.agyDailySchedule.adjustCurrentOrUpcoming.async({
            ...(body?.date !== undefined ? { dateStr: body.date } : {}),
            ...(body?.start !== undefined ? { start: body.start } : {}),
            ...(body?.end !== undefined ? { end: body.end } : {}),
            ...(body?.activity !== undefined ? { activity: body.activity } : {}),
            ...(body?.scene !== undefined ? { scene: body.scene } : {}),
            ...(body?.outfit !== undefined ? { outfit: body.outfit } : {}),
            ...(body?.outfitNote !== undefined ? { outfitNote: body.outfitNote } : {}),
            ...(body?.props !== undefined ? { props: body.props } : {}),
            ...(body?.withWhom !== undefined ? { withWhom: body.withWhom } : {}),
            ...(body?.mood !== undefined ? { mood: body.mood } : {}),
            ...(body?.reason !== undefined ? { reason: body.reason } : {}),
        }, () => req.aborted || !!req.socket?.destroyed);
        sendJson(res);
    }
    catch (errValue) {
        const err = errValue;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function postSocialV2MemoryAppend({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (req.headers?.['x-agent-token'] && ctx.ownerContext?.isTargetKey?.(key)) {
        sendJson({ ok: false, error: '主人私聊已使用 外部角色，禁止本地记忆或好感度双写' }, 403);
        return true;
    }
    const category = String(body.category ?? '').trim();
    const content = String(body.content ?? '').trim();
    const extra = body.extra && typeof body.extra === 'object' ? body.extra : {};
    if (!key || !category || !content) {
        sendJson({ ok: false, error: 'key/category/content 不能为空' }, 400);
        return true;
    }
    if (!['activeTopic', 'pendingThought', 'memberImpression'].includes(category)) {
        sendJson({ ok: false, error: 'category 必须是 activeTopic / pendingThought / memberImpression' }, 400);
        return true;
    }
    if (category === 'memberImpression' && !String(extra.target || '').trim()) {
        sendJson({ ok: false, error: 'memberImpression 需要 extra.target 指定群友名字' }, 400);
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('memory')) {
        sendJson({ ok: false, error: '工具未启用：qq_memory_append' }, 403);
        return true;
    }
    const st = ctx.getSocialV2State(key);
    ctx.appendMemoryV2(st, category, content, extra);
    if (ctx.cfg.socialV2?.memoryV2?.enabled !== false) {
        if (category === 'memberImpression' && isGroupSessionKey(key)) {
            const parsedImp = parsePlatformKey(key);
            ctx.sqliteMemory.upsertProfile({
                groupId: parsedImp?.id || '',
                userId: String(extra.target || ''),
                nickname: String(extra.target || ''),
                summary: content,
            });
        }
        else {
            const addRes = ctx.sqliteMemory.addFact({
                scope: key,
                kind: category,
                factKey: sanitizeCanonicalFactKey(extra?.factKey),
                ownerUid: String(extra?.ownerUid ?? extra?.userId ?? '')
                    .trim()
                    .replace(/\D/g, ''),
                content,
                importance: 3,
                source: req.headers['x-agent-token'] ? 'agent' : '',
            });
            if (addRes?.ok && addRes?.id)
                void ctx.embedSingleFactQuietly(addRes.id, content);
        }
    }
    sendJson({ ok: true, key, category, content, memory: ctx.formatMemoryV2(st) });
    return true;
}
