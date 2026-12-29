import { attachRequestDisconnectGuard } from './session-activity.js';
import path from 'node:path';
import { formatForwardResponse } from '../forward.js';
import { LOCAL_VIDEO_POLICY_DEFAULTS, extractVideoStoryboardGrid, lookupLocalVideoCacheByMessage, prepareLocalVideoWithCache, } from '../native-media.js';
import { validateRouteSessionTarget } from '../platform-key.js';
import { MULTI_IMAGE_INLINE_MCP_BYTES, resolveVideoCallerIsOwner, expandForwardScopeKeys, } from '../v5/inspect-contracts.js';
function forwardRegistry(ctx, key, forwardScopeKeys) {
    const remember = (fid) => {
        if (!fid || !ctx.seenForwardIds)
            return;
        for (const sk of forwardScopeKeys) {
            let set = ctx.seenForwardIds.get(sk);
            if (!set) {
                set = new Set();
                ctx.seenForwardIds.set(sk, set);
            }
            set.add(fid);
            if (set.size > 1000) {
                for (const old of set) {
                    set.delete(old);
                    if (set.size <= 1000)
                        break;
                }
            }
        }
    };
    const rememberForwardMediaAcrossScopes = (msgs) => {
        ctx.rememberForwardMedia?.(key, msgs);
        if (!(ctx.forwardMediaRefs instanceof Map))
            return;
        let sourceMap = null;
        for (const sk of forwardScopeKeys) {
            const m = ctx.forwardMediaRefs.get(sk);
            if (m && m.size > 0) {
                sourceMap = m;
                break;
            }
        }
        if (!sourceMap)
            return;
        for (const sk of forwardScopeKeys) {
            let targetMap = ctx.forwardMediaRefs.get(sk);
            if (!targetMap) {
                targetMap = new Map();
                ctx.forwardMediaRefs.set(sk, targetMap);
            }
            if (targetMap !== sourceMap) {
                for (const [mk, mv] of sourceMap.entries()) {
                    targetMap.set(mk, mv);
                }
            }
        }
    };
    const registerForwardedAvNodes = (fwdId, msgs) => {
        if (!Array.isArray(msgs) || !ctx.messageMediaStore)
            return;
        const storeKeys = forwardScopeKeys;
        for (const m of msgs) {
            if (!m || typeof m !== 'object' || !Array.isArray(m.media) || m.media.length === 0)
                continue;
            const syntheticRef = m.messageId ? String(m.messageId) : `fwd_${fwdId}_${m.index}`;
            m.mediaMessageId = syntheticRef;
            for (const sk of storeKeys) {
                let byRef = ctx.messageMediaStore.get(sk);
                if (!byRef) {
                    byRef = new Map();
                    ctx.messageMediaStore.set(sk, byRef);
                }
                byRef.set(syntheticRef, m.media);
                if (m.messageId && String(m.messageId) !== syntheticRef) {
                    byRef.set(String(m.messageId), m.media);
                }
                const maxPerKey = Number(ctx.MAX_MEDIA_STORE_PER_KEY) > 0 ? Number(ctx.MAX_MEDIA_STORE_PER_KEY) : 500;
                while (byRef.size > maxPerKey) {
                    byRef.delete(byRef.keys().next().value);
                }
            }
        }
    };
    return { remember, rememberForwardMediaAcrossScopes, registerForwardedAvNodes };
}
export async function getSocialV2ForwardMessage({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const id = String(url.searchParams.get('id') ?? '').trim();
    const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
    const target = validateRouteSessionTarget(key, url.searchParams.get('platform'), ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    if (!id) {
        sendJson({ ok: false, error: 'id 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '合并转发查看仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!agentToken) {
        sendJson({ ok: false, error: 'reserved2 模式读取合并转发必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, agentToken)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    const { kind, id: num, platform } = target;
    if (!ctx.modeAllowed(key, kind, num, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('getForwardMsg')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403);
        return true;
    }
    // 安全边界：只允许读取本会话确实收到过的 forward id，防止 AI 任意探测/跨会话读取
    const forwardScopeKeys = expandForwardScopeKeys(ctx, key, target.key);
    const st = ctx.getSocialV2State(key);
    const candidateStates = new Set([st].filter(Boolean));
    for (const sk of forwardScopeKeys) {
        const candSt = ctx.socialV2?.conversations?.get?.(sk);
        if (candSt)
            candidateStates.add(candSt);
    }
    const seenInRecent = [...candidateStates].some((s) => (s?.recentMessages || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id)));
    const seenInUnread = [...candidateStates].some((s) => (s?.unread || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id)));
    const seenInMemory = forwardScopeKeys.some((sk) => ctx.seenForwardIds?.get?.(sk)?.has(id) === true);
    if (!seenInRecent && !seenInUnread && !seenInMemory) {
        sendJson({ ok: false, error: '该转发消息 id 不在当前会话可见范围内，拒绝读取' }, 404);
        return true;
    }
    try {
        const fwdBot = ctx.getBotForKey ? ctx.getBotForKey(target.key) : ctx.bot;
        const data = await fwdBot.raw('get_forward_msg', { id });
        const formatted = formatForwardResponse(data);
        const messages = formatted.messages || [];
        const { remember, rememberForwardMediaAcrossScopes, registerForwardedAvNodes } = forwardRegistry(ctx, key, forwardScopeKeys);
        // 把本层出现的嵌套 forward id 登记为“本会话已见过”，AI 后续可直接再次读取。
        for (const m of messages) {
            for (const fid of m.nestedForwardIds || [])
                remember(fid);
        }
        registerForwardedAvNodes(id, messages);
        // 递归展开多层嵌套（套娃）合并转发：最多展开 3 层、总计最多 10 个子包，visited 严格防循环
        const MAX_NESTED_DEPTH = 3;
        const MAX_NESTED_FETCH = 10;
        const nestedPreviews = [];
        const visitedNested = new Set([id]);
        let frontier = [];
        for (const m of messages) {
            for (const fid of m.nestedForwardIds || []) {
                if (!visitedNested.has(fid) && frontier.length < MAX_NESTED_FETCH) {
                    visitedNested.add(fid);
                    frontier.push({ fid, parentId: id, depth: 1 });
                }
            }
        }
        let fetchedCount = 0;
        while (frontier.length > 0 && fetchedCount < MAX_NESTED_FETCH) {
            const batch = frontier.slice(0, MAX_NESTED_FETCH - fetchedCount);
            fetchedCount += batch.length;
            const fetchedNested = await Promise.all(batch.map(async ({ fid, parentId, depth }) => {
                try {
                    const ndata = await fwdBot.raw('get_forward_msg', { id: fid });
                    const nfmt = formatForwardResponse(ndata, { maxMessages: 30, maxCharsPerMessage: 120 });
                    return { ok: true, fid, parentId, depth, nfmt };
                }
                catch (errorValue) {
                    const error = errorValue;
                    return { ok: false, fid, parentId, depth, error };
                }
            }));
            const nextFrontier = [];
            for (const item of fetchedNested) {
                if (item.ok) {
                    const { fid, parentId, depth, nfmt } = item;
                    const nestedMessages = nfmt.messages || [];
                    for (const nm of nestedMessages) {
                        for (const nfid of nm.nestedForwardIds || []) {
                            remember(nfid);
                            if (depth < MAX_NESTED_DEPTH && !visitedNested.has(nfid) && fetchedCount + nextFrontier.length < MAX_NESTED_FETCH) {
                                visitedNested.add(nfid);
                                nextFrontier.push({ fid: nfid, parentId: fid, depth: depth + 1 });
                            }
                        }
                    }
                    registerForwardedAvNodes(fid, nestedMessages);
                    rememberForwardMediaAcrossScopes(nestedMessages);
                    nestedPreviews.push({ id: fid, parentId, depth, ...nfmt });
                }
                else {
                    ctx.log(`嵌套转发预览失败 ${key} ${item.fid}:`, item.error?.message ?? item.error);
                    nestedPreviews.push({
                        id: item.fid,
                        parentId: item.parentId,
                        depth: item.depth,
                        error: '嵌套转发读取失败',
                    });
                }
            }
            frontier = nextFrontier;
        }
        // 把本层出现的媒体登记为「本会话确实见过」，供 forward-media 取图/取视频。
        rememberForwardMediaAcrossScopes(messages);
        sendJson({ ok: true, key, id, ...formatted, nestedPreviews });
    }
    catch (errorValue) {
        const error = errorValue;
        ctx.log(`合并转发查询失败 ${key} ${id}: ${error?.message ?? error}`);
        sendJson({ ok: false, error: `合并转发查询失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
function validateForwardMedia({ ctx, req, sendJson }, body) {
    const key = String(body.key ?? '').trim();
    const requestedMedia = Array.isArray(body.media) ? body.media : [];
    const videoMode = String(body.videoMode ?? 'native')
        .trim()
        .toLowerCase();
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
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getForwardMsg')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '转发媒体读取仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (body.media != null && !Array.isArray(body.media)) {
        sendJson({ ok: false, error: 'media 必须是数组' }, 400);
        return true;
    }
    if (requestedMedia.length > ctx.MAX_MEDIA_COUNT) {
        sendJson({ ok: false, error: `media 数量超限（最多 ${ctx.MAX_MEDIA_COUNT} 项）` }, 400);
        return true;
    }
    const canonKey = ctx.canonicalV2Key(key);
    const forwardScopeKeys = expandForwardScopeKeys(ctx, key, canonKey || key);
    const media = [];
    for (const requested of requestedMedia) {
        const ref = ctx.forwardMediaKey(requested);
        let record = null;
        if (ref) {
            for (const sk of forwardScopeKeys) {
                const candidateRec = ctx.forwardMediaRefs?.get?.(sk)?.get?.(ref);
                if (candidateRec) {
                    record = candidateRec;
                    break;
                }
            }
        }
        if (!record || record.until <= Date.now()) {
            sendJson({ ok: false, error: '媒体不在当前会话已读取的转发节点中' }, 403);
            return true;
        }
        const dispIdx = Number(requested?._displayIndex);
        media.push({
            ...record.media,
            ...(Number.isInteger(dispIdx) && dispIdx > 0 ? { _displayIndex: dispIdx } : {}),
        });
    }
    const rawFwdSlice = body.sliceIndex;
    let fwdSliceIndex = null;
    if (rawFwdSlice !== undefined && rawFwdSlice !== null && String(rawFwdSlice).trim() !== '') {
        const parsedFwdSlice = Number(rawFwdSlice);
        if (!Number.isInteger(parsedFwdSlice) || parsedFwdSlice < 1 || parsedFwdSlice > 40) {
            sendJson({ ok: false, error: 'sliceIndex 必须是 1~40 的正整数' }, 400);
            return true;
        }
        fwdSliceIndex = parsedFwdSlice;
    }
    if (!media.length) {
        sendJson({ ok: true, key, media: [], images: [], videos: [] });
        return true;
    }
    return { key, media, canonKey, fwdSliceIndex, videoMode };
}
function videoOptions({ ctx, req }, { canonKey, key, videoMode }, body, abortCtrl, deadlineMs, minTranscodeBudgetMs) {
    const cacheDir = path.join(ctx.STATE_DIR, 'media-cache');
    const agentTok = String(req.headers['x-agent-token'] ?? '').trim();
    const isOwner = resolveVideoCallerIsOwner(ctx, canonKey || key, agentTok);
    const forceRewatch = body.forceRewatch === true || body.forceRewatch === '1' || body.forceRewatch === 'true';
    const rawMaxBytes = isOwner ? LOCAL_VIDEO_POLICY_DEFAULTS.ownerRawMaxBytes : LOCAL_VIDEO_POLICY_DEFAULTS.groupRawMaxBytes;
    return { ctx, canonKey, key, cacheDir, isOwner, forceRewatch, rawMaxBytes, deadlineMs, minTranscodeBudgetMs, abortCtrl, videoMode };
}
async function prepareForwardedVideo({ ctx, canonKey, key, cacheDir, isOwner, forceRewatch, rawMaxBytes, deadlineMs, minTranscodeBudgetMs, abortCtrl, videoMode, }, item, i) {
    const dispIndex = Number.isInteger(Number(item?._displayIndex)) && Number(item._displayIndex) > 0 ? Number(item._displayIndex) : i + 1;
    const sumMeta = item.summary ? { summary: item.summary } : {};
    if (abortCtrl.signal.aborted) {
        return {
            index: dispIndex,
            ok: false,
            aborted: true,
            error: '请求连接已关闭',
            ...sumMeta,
        };
    }
    const fwdRef = `fwd:${ctx.forwardMediaKey?.(item) || i}`;
    try {
        if (videoMode !== 'grid') {
            const cachedHit = lookupLocalVideoCacheByMessage({
                stateDir: ctx.STATE_DIR,
                sessionKey: canonKey || key,
                messageId: fwdRef,
                isOwner,
                forceRewatch,
                nowMs: typeof ctx.now === 'function' ? ctx.now() : Date.now(),
            });
            if (cachedHit && cachedHit[0]) {
                return { ...cachedHit[0], index: dispIndex, ...sumMeta };
            }
        }
        const remBeforeFetch = deadlineMs > 0 ? deadlineMs - Date.now() : Infinity;
        if (remBeforeFetch < 2_200) {
            return {
                index: dispIndex,
                ok: false,
                budgetExhausted: true,
                error: '合并转发媒体总时间预算已耗尽，请传 videoOffset 或用 qq_get_message_video 单条读取',
                ...sumMeta,
            };
        }
        const fetchTimeoutMs = Number.isFinite(remBeforeFetch) ? Math.min(60_000, Math.max(2_000, remBeforeFetch - 2_000)) : 45_000;
        const fetched = await ctx.fetchOneBotAvBuffer(item, {
            sessionKey: canonKey || key,
            maxBytes: rawMaxBytes,
            timeoutMs: fetchTimeoutMs,
            signal: abortCtrl.signal,
        });
        if (abortCtrl.signal.aborted) {
            return {
                index: dispIndex,
                ok: false,
                aborted: true,
                error: '请求连接已关闭',
                ...sumMeta,
            };
        }
        if (!fetched?.buffer) {
            return {
                index: dispIndex,
                ok: false,
                error: fetched?.error || '未能从 OneBot 获取转发视频文件',
                ...sumMeta,
            };
        }
        if (videoMode === 'grid') {
            const grid = await extractVideoStoryboardGrid({
                buffer: fetched.buffer,
                signal: abortCtrl.signal,
                deadlineMs,
            });
            return grid.ok
                ? {
                    index: dispIndex,
                    ok: true,
                    mode: 'grid',
                    mimeType: grid.mimeType,
                    data: grid.data,
                    bytes: grid.bytes,
                    ...sumMeta,
                }
                : { index: dispIndex, ok: false, error: grid.error, ...sumMeta };
        }
        const prep = await prepareLocalVideoWithCache({
            buffer: fetched.buffer,
            stateDir: ctx.STATE_DIR,
            cacheDir,
            sessionKey: canonKey || key,
            messageId: fwdRef,
            isOwner,
            forceRewatch,
            nowMs: typeof ctx.now === 'function' ? ctx.now() : Date.now(),
            signal: abortCtrl.signal,
            deadlineMs,
            minTranscodeBudgetMs,
        });
        if (prep.ok) {
            return {
                index: dispIndex,
                ...prep,
                ...sumMeta,
            };
        }
        if (abortCtrl.signal.aborted || prep.aborted) {
            return {
                index: dispIndex,
                ok: false,
                aborted: true,
                error: prep.error || '请求连接已关闭',
                ...sumMeta,
            };
        }
        const grid = await extractVideoStoryboardGrid({
            buffer: fetched.buffer,
            signal: abortCtrl.signal,
            deadlineMs,
        });
        return grid.ok
            ? {
                index: dispIndex,
                ok: true,
                mode: 'grid',
                mimeType: grid.mimeType,
                data: grid.data,
                bytes: grid.bytes,
                ...(prep.error ? { fallbackReason: prep.error } : {}),
                ...(prep.budgetExhausted ? { degradedByBudget: true } : {}),
                ...sumMeta,
            }
            : { index: dispIndex, ok: false, error: prep.error || grid.error, ...sumMeta };
    }
    catch (errValue) {
        const err = errValue;
        return { index: dispIndex, ok: false, error: err?.message ?? String(err), ...sumMeta };
    }
}
export async function postSocialV2ForwardMedia(call) {
    const { ctx, req, res, readBody, sendJson } = call;
    const body = await readBody();
    const request = validateForwardMedia(call, body);
    if (request === true)
        return true;
    const { key, media, canonKey, fwdSliceIndex } = request;
    const routeStartedAt = Date.now();
    const rawBudgetMs = Number(body.budgetMs);
    const effectiveBudgetMs = Number.isFinite(rawBudgetMs) && rawBudgetMs > 0
        ? Math.min(165_000, Math.max(1_500, Math.round(rawBudgetMs)))
        : req.headers['x-agent-token']
            ? 135_000
            : 0;
    const deadlineMs = effectiveBudgetMs > 0 ? routeStartedAt + effectiveBudgetMs : 0;
    const minTranscodeBudgetMs = Number.isFinite(Number(body.minTranscodeBudgetMs)) && Number(body.minTranscodeBudgetMs) > 0
        ? Math.min(60_000, Math.max(2_000, Math.round(Number(body.minTranscodeBudgetMs))))
        : 15_000;
    const abortCtrl = new AbortController();
    const unbindFwdDisconnect = attachRequestDisconnectGuard(req, res, () => {
        if (!abortCtrl.signal.aborted) {
            abortCtrl.abort(new Error('client_disconnected'));
        }
    });
    try {
        const visualMedia = media.filter((m) => m.kind !== 'video' && m.kind !== 'audio');
        const videoMedia = media.filter((m) => m.kind === 'video').slice(0, 2);
        const fwdInlineBudget = visualMedia.length > 1 ? MULTI_IMAGE_INLINE_MCP_BYTES : 126 * 1024;
        const images = visualMedia.length
            ? await ctx.fetchMediaData(visualMedia, {
                sessionKey: canonKey || key,
                maxTotalModelBytes: fwdInlineBudget,
                ...(fwdSliceIndex !== null ? { sliceIndex: fwdSliceIndex } : {}),
                autoSliceLongImage: body.autoSliceLongImage !== false,
            })
            : [];
        let videos = [];
        if (videoMedia.length && !abortCtrl.signal.aborted) {
            const opts = videoOptions(call, request, body, abortCtrl, deadlineMs, minTranscodeBudgetMs);
            videos = await Promise.all(videoMedia.map((item, i) => prepareForwardedVideo(opts, item, i)));
        }
        if (!abortCtrl.signal.aborted) {
            sendJson({ ok: true, key, media, images, ...(videos.length ? { videos } : {}) });
        }
    }
    catch (errorValue) {
        const error = errorValue;
        if (!abortCtrl.signal.aborted) {
            ctx.log(`转发媒体读取失败 ${key}:`, error?.message ?? error);
            sendJson({ ok: false, error: `转发媒体读取失败：${error?.message ?? error}` }, 500);
        }
    }
    finally {
        unbindFwdDisconnect();
    }
    return true;
}
