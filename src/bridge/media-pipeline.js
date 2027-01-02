import { imageArchive } from '../generated-image-archive.js';
// Shared media API. Keep the published import path independent of all bridge and route services.
import { appendFace, appendImage, getImageDimensions, mimeFromBuffer, emojiIdFromFileName, emojiCdnCandidates, mimeFromUrl, isProbablySafeImageFileRef, base64FromMaybe, isSafeLocalMediaPath, isSafeOneBotAvRpcRef, computeAdaptiveInlineMediaLimits, } from '../v5/media-formats.js';
export { DEFAULT_INLINE_MCP_TOTAL_BYTES, computeAdaptiveInlineMediaLimits, mimeFromBuffer, mimeFromUrl, getImageDimensions, base64FromMaybe, isProbablySafeImageFileRef, isSafeOneBotAvRpcRef, emojiCdnCandidates, emojiIdFromFileName, isSafeLocalMediaPath, } from '../v5/media-formats.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { safeFetchBuffer, looksLikeImageBuffer } from '../safe-fetch.js';
import { normalizeImageForModel } from '../media-normalize.js';
import { detectAudioFormat } from '../native-media.js';
import { resolveFfmpeg, syncLiveFfmpegPathFromDisk } from '../voice-core.js';
/**
 * 创建 QQ 媒体（图片/表情/音视频）抓取与归一化管线。
 * @param {object} ctx
 */
function setupMedia(ctx) {
    const { rootDir = '', getCfg, getCurrentMode, getBot, getBotForMedia = null, getSocialV2, getSocialV2State, getMessageMediaStore, extractMediaFromSegments, log = () => { }, } = ctx;
    const cfgInit = typeof getCfg === 'function' ? getCfg() || {} : {};
    const readLiveMediaCfg = () => ((typeof getCfg === 'function' ? getCfg() : null) || cfgInit || {})?.socialV2?.media || {};
    const getMaxMediaBytes = () => {
        const n = Number(readLiveMediaCfg().maxBytes);
        return Number.isFinite(n) && n > 0 ? Math.min(20 * 1024 * 1024, Math.max(256 * 1024, Math.round(n))) : 8 * 1024 * 1024;
    };
    const getMaxMediaCount = () => {
        const n = Number(readLiveMediaCfg().maxCount);
        return Number.isFinite(n) && n > 0 ? Math.min(8, Math.max(1, Math.round(n))) : 5;
    };
    const MEDIA_FETCH_ALLOW_PORTS = [80, 443, 8080, 8443];
    const getMaxMediaPixels = () => {
        const n = Number(readLiveMediaCfg().maxPixels);
        return Number.isFinite(n) && n > 0 ? Math.min(64_000_000, Math.max(1_000_000, Math.round(n))) : 64_000_000;
    };
    const MAX_MEDIA_STORE_PER_KEY = 500;
    const MAX_AV_FETCH_BYTES = 50 * 1024 * 1024;
    return {
        getCfg,
        cfgInit,
        rootDir,
        log,
        getMaxMediaPixels,
        getBotForMedia,
        getBot,
        getMaxMediaBytes,
        MEDIA_FETCH_ALLOW_PORTS,
        MAX_AV_FETCH_BYTES,
        extractMediaFromSegments,
        getMaxMediaCount,
        getCurrentMode,
        getSocialV2,
        getSocialV2State,
        getMessageMediaStore,
        MAX_MEDIA_STORE_PER_KEY,
    };
}
function createNormalizer({ getCfg, cfgInit, rootDir, log, getMaxMediaPixels, }) {
    function getModelMediaLimits() {
        const liveCfg = (typeof getCfg === 'function' ? getCfg() : null) || cfgInit || {};
        const liveFfmpegPath = syncLiveFfmpegPathFromDisk(liveCfg, rootDir);
        const extraRoot = String(liveCfg.wechat?.whaleWebhook?.managedLauncher?.installDir || '').trim();
        const resolvedFfmpeg = resolveFfmpeg({
            ffmpegPath: process.env.FFMPEG_PATH || liveFfmpegPath || null,
            extraRoots: extraRoot ? [extraRoot] : [],
        });
        const m = liveCfg.socialV2?.media ?? {};
        return {
            enabled: m.normalize !== false,
            maxModelBytes: m.maxModelBytes,
            maxLongEdge: m.maxLongEdge,
            gifFrames: m.gifFrames,
            gifTile: m.gifTile,
            timeoutMs: m.normalizeTimeoutMs,
            ffmpegPath: resolvedFfmpeg || null,
        };
    }
    async function toModelMedia(buffer, mimeType, label = '图片', limitOverrides = null) {
        const baseLimits = getModelMediaLimits();
        const effLimits = limitOverrides && typeof limitOverrides === 'object' ? { ...baseLimits, ...limitOverrides, label } : { ...baseLimits, label };
        const out = await normalizeImageForModel(buffer, mimeType, effLimits);
        if (!out.ok) {
            log(`[media] ${label} 不提供：${out.error}`);
            return out;
        }
        if (out.note)
            log(`[media] ${label}: ${out.note}`);
        return out;
    }
    function acceptImageBuffer(buf, label = '图片') {
        if (!buf || !buf.length)
            return null;
        if (!looksLikeImageBuffer(buf)) {
            log(`${label}不是有效图片（PNG/JPEG/GIF/WebP），已跳过`);
            return null;
        }
        const dims = getImageDimensions(buf);
        if (dims && dims.width * dims.height > getMaxMediaPixels()) {
            log(`${label}像素超限，已跳过（${dims.width}x${dims.height}）`);
            return null;
        }
        return { buffer: buf, mimeType: mimeFromBuffer(buf) };
    }
    return { acceptImageBuffer, toModelMedia, getModelMediaLimits };
}
function imageIdentity(media) {
    const emojiId = String(media.emojiId || emojiIdFromFileName(media.file) || '');
    const isSticker = media.kind === 'sticker' || !!emojiId || String(media.subType || '') === '1';
    return { emojiId, isSticker, label: isSticker ? '表情' : '图片' };
}
function createImageFetch({ cfgInit, getBotForMedia, getBot, getMaxMediaBytes, MEDIA_FETCH_ALLOW_PORTS, log, }, { acceptImageBuffer }) {
    async function loadArchived(file, opts) {
        const buffer = await imageArchive(cfgInit)?.read(opts.sessionKey ?? '', file, getMaxMediaBytes());
        if (!buffer && opts.failureInfo)
            opts.failureInfo.reason = '生成图不存在、已撤回或已过期';
        return buffer ? acceptImageBuffer(buffer, '归档生成图') : null;
    }
    async function fetchOneBotImage(media, opts = {}) {
        const setFail = (reason) => {
            if (opts && opts.failureInfo && typeof opts.failureInfo === 'object') {
                const clean = String(reason || '')
                    .replace(/\?[^\s|]+/g, '')
                    .trim()
                    .slice(0, 140);
                if (clean)
                    opts.failureInfo.reason = clean;
            }
        };
        if (media.file?.startsWith('generated-image:'))
            return loadArchived(media.file, opts);
        const bot = typeof getBotForMedia === 'function' ? getBotForMedia(media, opts) : getBot();
        if (typeof getBotForMedia === 'function' && !bot) {
            setFail('对应平台 OneBot 通道未连接');
            return null;
        }
        const curMaxBytes = getMaxMediaBytes();
        const limitBytes = Math.min(25 * 1024 * 1024, Math.max(curMaxBytes, Number(opts?.maxBytes) || curMaxBytes));
        const { emojiId, isSticker, label } = imageIdentity(media);
        const failures = [];
        const urls = [];
        const pushUrl = (raw) => {
            const s = String(raw ?? '').trim();
            if (!/^https?:\/\//i.test(s) || urls.includes(s))
                return;
            urls.push(s);
        };
        pushUrl(media.url);
        for (const candidate of emojiCdnCandidates(emojiId))
            pushUrl(candidate);
        const tryUrls = async () => {
            for (const url of urls) {
                try {
                    const fetched = await safeFetchBuffer(url, limitBytes, { allowPorts: MEDIA_FETCH_ALLOW_PORTS });
                    const accepted = acceptImageBuffer(fetched.buffer, `${label} URL `);
                    if (accepted)
                        return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(url) };
                    failures.push(`${url} 不是有效图片`);
                }
                catch (error) {
                    failures.push(`${url}: ${error instanceof Error ? error.message : error}`);
                }
            }
            return null;
        };
        const tryGetImage = async () => {
            if (!bot)
                return null;
            if (!(media.kind === 'image' || media.kind === 'sticker'))
                return null;
            if (!media.file || !isProbablySafeImageFileRef(media.file))
                return null;
            try {
                const info = await bot.getImage({ file: String(media.file) });
                const obj = info && typeof info === 'object' ? info : {};
                const base64 = base64FromMaybe(obj.data) || base64FromMaybe(obj.base64) || base64FromMaybe(obj.file);
                if (base64) {
                    if ((base64.length * 3) / 4 <= limitBytes) {
                        const accepted = acceptImageBuffer(Buffer.from(base64, 'base64'), 'get_image 返回的图片');
                        if (accepted)
                            return accepted;
                    }
                    else {
                        log(`get_image 返回的图片 base64 超限，已跳过（${Math.round((base64.length * 3) / 4 / 1024)}KB）`);
                    }
                }
                if (obj.url) {
                    try {
                        const fetched = await safeFetchBuffer(String(obj.url), limitBytes, {
                            allowPorts: MEDIA_FETCH_ALLOW_PORTS,
                        });
                        const accepted = acceptImageBuffer(fetched.buffer, 'get_image URL 图片');
                        if (accepted)
                            return { ...accepted, mimeType: accepted.mimeType || mimeFromUrl(obj.url) };
                    }
                    catch (error) {
                        failures.push(`get_image url: ${error instanceof Error ? error.message : error}`);
                    }
                }
                if (typeof obj.file === 'string' && !obj.file.startsWith('base64://') && isSafeLocalMediaPath(obj.file)) {
                    const localPath = obj.file;
                    const stat = await fs.promises.stat(localPath);
                    if (stat.size > limitBytes) {
                        log(`本地图片文件超限，已跳过（${Math.round(stat.size / 1024)}KB）`);
                    }
                    else {
                        const accepted = acceptImageBuffer(await fs.promises.readFile(localPath), '本地图片');
                        if (accepted)
                            return accepted;
                    }
                }
            }
            catch (error) {
                failures.push(`get_image: ${error instanceof Error ? error.message : error}`);
            }
            return null;
        };
        const result = isSticker ? ((await tryUrls()) ?? (await tryGetImage())) : ((await tryGetImage()) ?? (await tryUrls()));
        if (result)
            return result;
        if (failures.length) {
            log(`[media] ${label}获取失败（${failures.length} 次尝试）：${failures.slice(0, 3).join(' | ')}`);
            setFail(failures[0]);
        }
        else if (!bot) {
            setFail('OneBot 未连接且无可用直链');
        }
        else {
            setFail('消息未携带有效图片 URL 或可拉取 file 标识');
        }
        return null;
    }
    return { fetchOneBotImage };
}
function createAvSources({ MAX_AV_FETCH_BYTES, MEDIA_FETCH_ALLOW_PORTS, getBotForMedia, getBot, }) {
    function prepareAvFetch(media, { messageId = '', sessionKey = '', maxBytes = 0, timeoutMs = 0, signal = null } = {}) {
        if (signal?.aborted)
            return { error: '请求已取消', aborted: true };
        const rawCap = Number(maxBytes) > 0 ? Math.min(128 * 1024 * 1024, Math.max(MAX_AV_FETCH_BYTES, Math.round(Number(maxBytes)))) : MAX_AV_FETCH_BYTES;
        const defaultAvTimeoutMs = rawCap > 20 * 1024 * 1024 ? 45_000 : 20_000;
        const avTimeoutMs = Number(timeoutMs) > 0 ? Math.min(90_000, Math.max(1_500, Math.round(Number(timeoutMs)))) : defaultAvTimeoutMs;
        const avFetchOpts = {
            allowPorts: MEDIA_FETCH_ALLOW_PORTS,
            requireImage: false,
            timeoutMs: avTimeoutMs,
            ...(signal ? { signal } : {}),
        };
        const bot = typeof getBotForMedia === 'function' ? getBotForMedia(media, { messageId, sessionKey }) : getBot();
        if (typeof getBotForMedia === 'function' && !bot) {
            return { error: '媒体所属通道与当前会话平台不匹配，已拒绝跨平台读取' };
        }
        const urls = [];
        const pushUrl = (raw) => {
            const s = String(raw ?? '').trim();
            if (/^https?:\/\//i.test(s) && !urls.includes(s))
                urls.push(s);
        };
        pushUrl(media?.url);
        const tryReadLocal = async (rawPath) => {
            const p = String(rawPath ?? '').trim();
            if (signal?.aborted || !p || p.startsWith('base64://') || /^https?:\/\//i.test(p) || !isSafeLocalMediaPath(p))
                return null;
            try {
                const st = await fs.promises.stat(p);
                if (st.isFile() && st.size > 0 && st.size <= rawCap) {
                    return { buffer: await fs.promises.readFile(p, signal ? { signal } : {}) };
                }
            }
            catch (cause) {
                if (!signal?.aborted && cause?.code !== 'ENOENT') {
                    fallbackChannel.publish('bridge.media-pipeline:lookup:tryReadLocal', cause);
                }
            }
            return null;
        };
        const isAudio = media?.kind === 'audio';
        const isUndecodedSilk = (buf) => isAudio && Buffer.isBuffer(buf) && detectAudioFormat(buf) === '.silk';
        let silkFallback = null;
        const acceptAvCandidate = (res) => {
            if (!res?.buffer?.length)
                return null;
            if (isUndecodedSilk(res.buffer)) {
                if (!silkFallback)
                    silkFallback = res;
                return null;
            }
            return res;
        };
        const tryFileOrBase64FromRpcObj = async (obj) => {
            if (!obj || typeof obj !== 'object')
                return null;
            const b64 = base64FromMaybe(obj.base64) || base64FromMaybe(obj.data);
            if (b64 && (b64.length * 3) / 4 <= rawCap) {
                return { buffer: Buffer.from(b64, 'base64') };
            }
            const localDirect = await tryReadLocal(obj.file) || await tryReadLocal(obj.path);
            if (localDirect)
                return localDirect;
            const objUrl = String(obj.url ?? '').trim();
            if (/^https?:\/\//i.test(objUrl) && !signal?.aborted) {
                try {
                    const fetched = await safeFetchBuffer(objUrl, rawCap, avFetchOpts);
                    if (fetched?.buffer?.length)
                        return { buffer: fetched.buffer };
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.media-pipeline:fallback:tryFileOrBase64FromRpcObj.safeFetchBuffer', cause);
                }
            }
            return null;
        };
        return {
            rawCap,
            acceptAvCandidate,
            tryReadLocal,
            isAudio,
            bot,
            signal,
            avTimeoutMs,
            tryFileOrBase64FromRpcObj,
            urls,
            avFetchOpts,
            messageId,
            get silkFallback() {
                return silkFallback;
            },
        };
    }
    return { prepareAvFetch };
}
function createAvFetch({ extractMediaFromSegments }, { prepareAvFetch }) {
    async function fetchOneBotAvBuffer(media, opts = {}) {
        const context = prepareAvFetch(media, opts);
        if (context.error !== undefined)
            return context;
        const { rawCap, acceptAvCandidate, tryReadLocal, isAudio, bot, signal, avTimeoutMs, tryFileOrBase64FromRpcObj, urls, avFetchOpts, messageId } = context;
        const inlineB64 = base64FromMaybe(media?.base64);
        if (inlineB64 && (inlineB64.length * 3) / 4 <= rawCap) {
            const acceptedInline = acceptAvCandidate({ buffer: Buffer.from(inlineB64, 'base64') });
            if (acceptedInline)
                return acceptedInline;
        }
        const directLocal = await tryReadLocal(media?.resolvedFile) || await tryReadLocal(media?.file) || await tryReadLocal(media?.url);
        if (signal?.aborted)
            return { error: '请求已取消', aborted: true };
        const acceptedLocal = acceptAvCandidate(directLocal);
        if (acceptedLocal)
            return acceptedLocal;
        const toSafeRpcRefs = (...vals) => {
            const out = [];
            for (const v of vals) {
                const raw = String(v ?? '').trim();
                if (!raw)
                    continue;
                if (isSafeOneBotAvRpcRef(raw) && !out.includes(raw))
                    out.push(raw);
                if (!/^(file|https?|base64|data):/i.test(raw)) {
                    const base = path.win32.basename(raw.replace(/\\/g, '/'));
                    if (base && base !== raw && isSafeOneBotAvRpcRef(base) && !out.includes(base))
                        out.push(base);
                }
            }
            return out;
        };
        const rawFileId = String(media?.fileId ?? '').trim();
        const safeFileId = isSafeOneBotAvRpcRef(rawFileId) ? rawFileId : '';
        const rpcCandidates = toSafeRpcRefs(media?.file, media?.fileId);
        // Issue #192：语音消息优先调用 OneBot get_record(out_format='mp3') 获取网关已转码音频，
        // 避免优先直连腾讯 multimedia.nt.qq.com.cn 原始下载链接拿到未解码 #!SILK_V3 流提前返回。
        if (isAudio && bot && rpcCandidates.length) {
            for (const candidate of rpcCandidates) {
                if (signal?.aborted)
                    return { error: '请求已取消', aborted: true };
                try {
                    const rec = await bot.call('get_record', { file: candidate, out_format: 'mp3' }, { timeoutMs: Math.min(12000, avTimeoutMs) });
                    const accepted = acceptAvCandidate(await tryFileOrBase64FromRpcObj(rec));
                    if (accepted)
                        return accepted;
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.call', cause);
                }
            }
        }
        for (const u of urls) {
            if (signal?.aborted)
                return { error: '请求已取消', aborted: true };
            try {
                const fetched = await safeFetchBuffer(u, rawCap, avFetchOpts);
                const accepted = acceptAvCandidate(fetched?.buffer?.length ? { buffer: fetched.buffer } : null);
                if (accepted)
                    return accepted;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.safeFetchBuffer', cause);
            }
        }
        const fetchRpcMedia = async () => {
            if (bot && rpcCandidates.length) {
                for (const candidate of rpcCandidates) {
                    if (signal?.aborted)
                        return { error: '请求已取消', aborted: true };
                    try {
                        const gf = await bot.call('get_file', {
                            file: candidate,
                            ...(safeFileId ? { file_id: safeFileId } : {}),
                        }, { timeoutMs: Math.min(15000, avTimeoutMs) });
                        const accepted = acceptAvCandidate(await tryFileOrBase64FromRpcObj(gf));
                        if (accepted)
                            return accepted;
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.call', cause);
                    }
                }
            }
            const numMid = Number(messageId);
            if (bot && Number.isSafeInteger(numMid) && !signal?.aborted) {
                try {
                    const rawMsg = await bot.getMessage(numMid);
                    const extracted = extractMediaFromSegments(rawMsg?.message ?? []).filter((m) => m.kind === media?.kind);
                    for (const item of extracted) {
                        if (signal?.aborted)
                            return { error: '请求已取消', aborted: true };
                        const loc = acceptAvCandidate(await tryReadLocal(item.file) || await tryReadLocal(item.url));
                        if (loc)
                            return loc;
                        if (isAudio) {
                            for (const itemRef of toSafeRpcRefs(item.file, item.fileId)) {
                                if (rpcCandidates.includes(itemRef) || signal?.aborted)
                                    continue;
                                try {
                                    const rec = await bot.call('get_record', { file: itemRef, out_format: 'mp3' }, { timeoutMs: Math.min(12000, avTimeoutMs) });
                                    const accepted = acceptAvCandidate(await tryFileOrBase64FromRpcObj(rec));
                                    if (accepted)
                                        return accepted;
                                }
                                catch (cause) {
                                    fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.call', cause);
                                }
                            }
                        }
                        if (item.url && /^https?:\/\//i.test(item.url) && !signal?.aborted) {
                            try {
                                const fetched = await safeFetchBuffer(item.url, rawCap, avFetchOpts);
                                const accepted = acceptAvCandidate(fetched?.buffer?.length ? { buffer: fetched.buffer } : null);
                                if (accepted)
                                    return accepted;
                            }
                            catch (cause) {
                                fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.safeFetchBuffer', cause);
                            }
                        }
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.media-pipeline:fallback:fetchOneBotAvBuffer.getMessage', cause);
                }
            }
            if (context.silkFallback)
                return context.silkFallback;
            return { error: 'OneBot 网关未提供可读取的音视频下载链接或本地文件' };
        };
        return await fetchRpcMedia();
    }
    return { fetchOneBotAvBuffer };
}
function createVisualParts({ getBotForMedia, getBot, getMaxMediaBytes, MEDIA_FETCH_ALLOW_PORTS, log, getMaxMediaCount, }, { acceptImageBuffer, toModelMedia }, { fetchOneBotImage }) {
    async function fetchFaceMedia(media, opts = {}) {
        const bot = typeof getBotForMedia === 'function' ? getBotForMedia(media, opts) : getBot();
        const faceId = Number(media.faceId);
        const fallbackText = media.summary ? `[表情:${media.summary}]` : `[表情#${media.faceId}]`;
        if (!bot || !Number.isInteger(faceId))
            return { text: fallbackText };
        try {
            const face = await bot.fetchFaceEntity(faceId);
            if (face && typeof face === 'object') {
                const desc = face.q_des || (Array.isArray(face.emoji_name_alias) && face.emoji_name_alias[0]) || '';
                if (face.url) {
                    try {
                        const fetched = await safeFetchBuffer(String(face.url), getMaxMediaBytes(), {
                            allowPorts: MEDIA_FETCH_ALLOW_PORTS,
                        });
                        const accepted = acceptImageBuffer(fetched.buffer, '表情图片');
                        if (accepted)
                            return {
                                ...accepted,
                                mimeType: accepted.mimeType || mimeFromUrl(face.url),
                                text: desc ? `[表情:${desc}]` : '',
                            };
                    }
                    catch (error) {
                        log(`表情图片抓取失败: ${error instanceof Error ? error.message : error}`);
                    }
                }
                return { text: desc ? `[表情:${desc}]` : fallbackText };
            }
        }
        catch (error) {
            log(`fetchFaceEntity 失败: ${error instanceof Error ? error.message : error}`);
        }
        return { text: fallbackText };
    }
    async function resolveMediaList(mediaList, opts = {}) {
        const parts = [];
        let index = 0;
        let totalBytes = 0;
        const maxMediaCount = getMaxMediaCount();
        const maxMediaBytes = getMaxMediaBytes();
        for (const media of Array.isArray(mediaList) ? mediaList : []) {
            index += 1;
            if (index > maxMediaCount) {
                parts.push({
                    type: 'text',
                    text: `[图片/表情 ${index}（超过单条上限 ${maxMediaCount}，已跳过）]`,
                });
                continue;
            }
            if (!media || typeof media !== 'object')
                continue;
            if (media.kind === 'video' || media.kind === 'audio')
                continue;
            if (media.kind === 'face') {
                const face = await fetchFaceMedia(media, opts);
                const prep = 'buffer' in face && face.buffer ? await toModelMedia(face.buffer, face.mimeType, `表情#${media.faceId ?? index}`) : null;
                if (prep?.ok) {
                    if (totalBytes + prep.buffer.length > maxMediaBytes) {
                        parts.push({ type: 'text', text: `[表情${index}（图片总大小超限，已跳过）]` });
                        continue;
                    }
                    totalBytes += prep.buffer.length;
                    if (face.text)
                        parts.push({ type: 'text', text: face.text });
                    if (prep.note)
                        parts.push({ type: 'text', text: `（${prep.note}）` });
                    parts.push({
                        type: 'image',
                        mediaType: prep.mimeType,
                        data: prep.buffer.toString('base64'),
                        name: `face-${media.faceId}.${(prep.mimeType || 'png').split('/')[1]}`,
                    });
                }
                else if (prep && !prep.ok) {
                    parts.push({ type: 'text', text: `[表情${index}（${prep.error}）]` });
                }
                else {
                    parts.push({ type: 'text', text: face.text || `[表情#${media.faceId}]` });
                }
            }
            else {
                const failInfo = {};
                const img = await fetchOneBotImage(media, { ...opts, failureInfo: failInfo });
                const sticker = media.kind === 'sticker';
                const summary = sticker && media.summary ? `:${String(media.summary).slice(0, 20)}` : '';
                const label = sticker ? (summary ? `[表情${summary}]` : `[表情${index}]`) : `[图片${index}]`;
                const prep = img?.buffer ? await toModelMedia(img.buffer, img.mimeType, `${label}`) : null;
                if (prep?.ok) {
                    if (totalBytes + prep.buffer.length > maxMediaBytes) {
                        parts.push({ type: 'text', text: `${label}（图片总大小超限，已跳过）` });
                        continue;
                    }
                    totalBytes += prep.buffer.length;
                    parts.push({ type: 'text', text: label });
                    if (prep.note)
                        parts.push({ type: 'text', text: `（${prep.note}）` });
                    parts.push({
                        type: 'image',
                        mediaType: prep.mimeType,
                        data: prep.buffer.toString('base64'),
                        name: `qq-${sticker ? 'sticker' : 'image'}-${index}.${(prep.mimeType || 'image/jpeg').split('/')[1]}`,
                    });
                }
                else if (prep && !prep.ok) {
                    parts.push({ type: 'text', text: `${label}（${prep.error}）` });
                }
                else {
                    parts.push({
                        type: 'text',
                        text: `${label}（获取失败${failInfo.reason ? `：${failInfo.reason}` : ''}）`,
                    });
                }
            }
        }
        return parts;
    }
    return { fetchFaceMedia, resolveMediaList };
}
function createInlineMedia({ getMaxMediaCount, getMaxMediaBytes }, { getModelMediaLimits, toModelMedia }, { fetchOneBotImage }, { fetchFaceMedia }) {
    async function fetchMediaData(mediaList, opts = {}) {
        const out = [];
        let index = 0;
        let totalBytes = 0;
        const list = Array.isArray(mediaList) ? mediaList : [];
        const maxMediaCount = getMaxMediaCount();
        const maxMediaBytes = getMaxMediaBytes();
        const inlineTotalCap = Number(opts?.maxTotalModelBytes) > 0 ? Math.min(maxMediaBytes, Math.round(Number(opts.maxTotalModelBytes))) : 0;
        const effectiveTotalCap = inlineTotalCap > 0 ? inlineTotalCap : maxMediaBytes;
        const visualTotal = list.slice(0, maxMediaCount).filter((m) => m && typeof m === 'object' && m.kind !== 'video' && m.kind !== 'audio').length;
        let visualProcessed = 0;
        // Overlap only downloads. Ordered conversion and admission preserve the
        // original byte budget, callback order and partial results on timeout.
        function download(media) {
            if (!media || typeof media !== 'object' || ['face', 'audio', 'video'].includes(media.kind))
                return null;
            const failInfo = {};
            return fetchOneBotImage(media, { ...opts, failureInfo: failInfo }).then((img) => ({ img, failInfo }), () => ({ img: null, failInfo }));
        }
        let pending = null;
        for (const media of list) {
            index += 1;
            const displayIndex = Number.isInteger(Number(media?._displayIndex)) && Number(media._displayIndex) > 0 ? Number(media._displayIndex) : index;
            if (index > maxMediaCount) {
                out.push({
                    index: displayIndex,
                    kind: media?.kind === 'face' ? 'face' : media?.kind === 'sticker' ? 'sticker' : 'image',
                    text: `（超过单条上限 ${maxMediaCount}，已跳过）`,
                });
                continue;
            }
            if (!media || typeof media !== 'object')
                continue;
            if (media.kind === 'video' || media.kind === 'audio')
                continue;
            const remainingCount = Math.max(1, visualTotal - visualProcessed);
            visualProcessed += 1;
            const sliceOpts = {
                ...(opts.preferAnimatedVideo === true ? { preferAnimatedVideo: true } : {}),
                ...(opts?.sliceIndex != null ? { sliceIndex: opts.sliceIndex } : {}),
                ...(opts?.autoSliceLongImage === true ? { autoSliceLongImage: true } : {}),
            };
            const baseAdaptive = inlineTotalCap > 0
                ? computeAdaptiveInlineMediaLimits({
                    visualCount: visualTotal,
                    remainingCount,
                    remainingTotalBytes: Math.max(18 * 1024, inlineTotalCap - totalBytes),
                    baseLimits: getModelMediaLimits(),
                })
                : {};
            const adaptiveLimits = inlineTotalCap > 0 || Object.keys(sliceOpts).length > 0 ? { ...baseAdaptive, ...sliceOpts } : null;
            const current = pending || download(media);
            pending = current && index < maxMediaCount ? download(list[index]) : null;
            const before = out.length;
            if (media.kind === 'face') {
                const face = await fetchFaceMedia(media, opts);
                const prep = 'buffer' in face && face.buffer
                    ? await toModelMedia(face.buffer, face.mimeType, `表情#${media.faceId ?? displayIndex}`, adaptiveLimits)
                    : null;
                const bytes = appendFace(prep, totalBytes, effectiveTotalCap, out, displayIndex, media, face);
                if (bytes === null)
                    continue;
                totalBytes = bytes;
            }
            else {
                const { img, failInfo } = await current;
                const kind = media.kind === 'sticker' ? 'sticker' : 'image';
                const noun = kind === 'sticker' ? '表情' : '图片';
                const base = {
                    index: displayIndex,
                    kind,
                    ...(media.file ? { file: String(media.file) } : {}),
                    ...(media.url ? { url: String(media.url) } : {}),
                    ...(media.emojiId ? { emojiId: String(media.emojiId) } : {}),
                    ...(media.summary ? { summary: String(media.summary) } : {}),
                    ...(media.subType ? { subType: String(media.subType) } : {}),
                };
                const prep = img?.buffer ? await toModelMedia(img.buffer, img.mimeType, `${noun}${displayIndex}`, adaptiveLimits) : null;
                const bytes = appendImage(prep, totalBytes, effectiveTotalCap, out, displayIndex, base, noun, failInfo);
                if (bytes === null)
                    continue;
                totalBytes = bytes;
            }
            if (out.length > before && out.at(-1)?.data)
                await opts.onImage?.(out.at(-1));
        }
        return out;
    }
    return { fetchMediaData };
}
function createMediaLookup({ getCurrentMode, getSocialV2, getSocialV2State, getMessageMediaStore, }) {
    function mediaHintFor(key, messageRef, mediaList) {
        if (!Array.isArray(mediaList) || mediaList.length === 0 || !messageRef)
            return '';
        if (getCurrentMode() === 'reserved2') {
            return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。如需要查看/识别，请调用 qq_get_message_images，参数 key="${key}", messageId="${messageRef}"。`;
        }
        return `\n【图片/表情】本条消息包含 ${mediaList.length} 个图片/表情（消息ID=${messageRef}）。`;
    }
    function findMessageMedia(key, ref) {
        const refStr = String(ref ?? '').trim();
        if (!refStr || imageArchive(getMessageMediaStore())?.isRevoked(key, refStr))
            return [];
        let localOnly;
        if (getCurrentMode() === 'reserved2' || getSocialV2().conversations.has(key)) {
            try {
                const st = getSocialV2State(key);
                if (st) {
                    for (const messages of [st.recentMessages, st.unread]) {
                        const list = Array.isArray(messages) ? messages : [];
                        const exact = list.find(m => m && String(m.messageId ?? '') === refStr && Array.isArray(m.media) && m.media.length);
                        if (exact?.media)
                            return exact.media;
                        // Snapshot-only entries can lack a platform ID. Check the archive before falling back.
                        const snapshot = list.find(m => m && !m.messageId && String(m.seq) === refStr && Array.isArray(m.media) && m.media.length);
                        localOnly ??= snapshot?.media;
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.media-pipeline:fallback:findMessageMedia.getSocialV2State', cause);
            }
        }
        const store = getMessageMediaStore();
        const keyStr = String(key ?? '').trim();
        const candidates = [keyStr];
        if (keyStr.startsWith('qq:')) {
            candidates.push(keyStr.slice(3));
        }
        else if (keyStr && !keyStr.startsWith('wechat:')) {
            candidates.push(`qq:${keyStr}`);
        }
        for (const candKey of candidates) {
            const byRef = store.get(candKey);
            if (byRef) {
                const hit = byRef.get(refStr);
                if (Array.isArray(hit))
                    return hit;
                for (const [storedRef, media] of byRef) {
                    if (String(storedRef) === refStr && Array.isArray(media))
                        return media;
                }
            }
        }
        return localOnly ?? [];
    }
    return { mediaHintFor, findMessageMedia };
}
export function createMediaPipeline(options) {
    const input = setupMedia(options);
    const normalizer = createNormalizer(input);
    const imageFetch = createImageFetch(input, normalizer);
    const avSources = createAvSources(input);
    const avFetch = createAvFetch(input, avSources);
    const visualParts = createVisualParts(input, normalizer, imageFetch);
    const inlineMedia = createInlineMedia(input, normalizer, imageFetch, visualParts);
    const mediaLookup = createMediaLookup(input);
    return {
        get MAX_MEDIA_COUNT() {
            return input.getMaxMediaCount();
        },
        get MAX_MEDIA_BYTES() {
            return input.getMaxMediaBytes();
        },
        get MAX_MEDIA_PIXELS() {
            return input.getMaxMediaPixels();
        },
        MAX_MEDIA_STORE_PER_KEY: input.MAX_MEDIA_STORE_PER_KEY,
        MEDIA_FETCH_ALLOW_PORTS: input.MEDIA_FETCH_ALLOW_PORTS,
        toModelMedia: normalizer.toModelMedia,
        base64FromMaybe,
        isSafeLocalMediaPath,
        isProbablySafeImageFileRef,
        acceptImageBuffer: normalizer.acceptImageBuffer,
        fetchOneBotImage: imageFetch.fetchOneBotImage,
        fetchOneBotAvBuffer: avFetch.fetchOneBotAvBuffer,
        fetchFaceMedia: visualParts.fetchFaceMedia,
        resolveMediaList: visualParts.resolveMediaList,
        fetchMediaData: inlineMedia.fetchMediaData,
        mediaHintFor: mediaLookup.mediaHintFor,
        findMessageMedia: mediaLookup.findMessageMedia,
    };
}
