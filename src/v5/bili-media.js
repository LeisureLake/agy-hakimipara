import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareNativeVideoFile } from '../native-media.js';
import { BILI_NATIVE_TARGET_MAX_BYTES, signWbi, parseVideoIdentifier, API_ORIGIN, BILI_WATCH_NOTE_TTL_MS, BILI_VIDEO_FILE_TTL_MS, BILI_VIDEO_CACHE_MAX_ENTRIES, BILI_VIDEO_CACHE_MAX_BYTES, BILI_WATCH_NOTE_MAX_CHARS, BILI_NATIVE_CACHE_FILE_RE, DEFAULT_UA, atomicWriteSecretJson, readJsonSafe, SAFE_BILI_MEDIA_HOST_RE, runFfmpegArgs, } from '../bili/helpers-and-wbi.js';
export async function discardResponse(response) {
    try {
        await response?.body?.cancel?.();
    }
    catch (error) {
        recordOperationFailure('bili.http', 'discardResponse', error);
    }
}
export async function cleanupVideoWorkspace(directory) {
    if (!directory)
        return;
    try {
        await fs.promises.rm(directory, { recursive: true, force: true });
    }
    catch (error) {
        recordOperationFailure('bili.cache', 'removeWorkspace', error);
    }
}
export function findVideoCacheEntry(entries, { bvid = '', aid = '', page = 1 } = {}) {
    const p = Math.max(1, Number(page) || 1);
    const candidates = [];
    if (bvid)
        candidates.push(`${bvid}:p${p}`);
    if (aid)
        candidates.push(`av${aid}:p${p}`);
    for (const k of candidates) {
        if (entries[k])
            return { key: k, entry: entries[k] };
    }
    for (const [k, item] of Object.entries(entries)) {
        if (!item || typeof item !== 'object')
            continue;
        if (Number(item.page || 1) !== p)
            continue;
        if ((bvid && String(item.bvid || '').toLowerCase() === String(bvid).toLowerCase()) ||
            (aid && String(item.aid || '') === String(aid))) {
            return { key: k, entry: item };
        }
    }
    return { key: candidates[0] || '', entry: null };
}
function mediaDeadline(timeoutMs, parent) {
    const timeout = AbortSignal.timeout(Math.max(10_000, Number(timeoutMs) || 25_000));
    return parent ? AbortSignal.any([timeout, parent]) : timeout;
}
function createByteReader(options) {
    const { throttle, fetchImpl } = options;
    // ── 安全下载受限体积媒体流 & FFmpeg 3×3 九宫格雪碧图提取 ─────────────────
    async function fetchSafeBiliBytes(rawUrl, { referer = 'https://www.bilibili.com/', maxBytes = 20 * 1024 * 1024, rangeBytes = 0, timeoutMs = 25_000, signal, } = {}) {
        const targetUrl = String(rawUrl || '').startsWith('//') ? `https:${rawUrl}` : String(rawUrl || '');
        const u = new URL(targetUrl);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
            throw new Error('不支持的媒体协议');
        }
        if (!SAFE_BILI_MEDIA_HOST_RE.test(u.hostname)) {
            throw new Error(`安全拦截：非 B 站官方媒体域名 (${u.hostname})`);
        }
        let currentUrl = u;
        let res = null;
        for (let hop = 0; hop < 4; hop += 1) {
            if (currentUrl.protocol !== 'https:' && currentUrl.protocol !== 'http:') {
                throw new Error('不支持的媒体协议');
            }
            if (!SAFE_BILI_MEDIA_HOST_RE.test(currentUrl.hostname)) {
                throw new Error(`安全拦截：非 B 站官方媒体域名 (${currentUrl.hostname})`);
            }
            currentUrl.protocol = 'https:';
            const headers = {
                'user-agent': DEFAULT_UA,
                referer,
                ...(rangeBytes > 0 ? { range: `bytes=0-${rangeBytes - 1}` } : {}),
            };
            await throttle();
            res = await fetchImpl(currentUrl.href, {
                headers,
                redirect: 'manual',
                signal: mediaDeadline(timeoutMs, signal),
            });
            if (res.status >= 300 && res.status < 400) {
                const loc = res.headers?.get?.('location') || '';
                await discardResponse(res);
                if (!loc)
                    throw new Error(`媒体重定向缺少 Location (HTTP ${res.status})`);
                let nextUrl;
                try {
                    nextUrl = new URL(loc, currentUrl.href);
                }
                catch {
                    throw new Error('媒体重定向地址无效');
                }
                currentUrl = nextUrl;
                if (hop === 3)
                    throw new Error('媒体重定向次数过多');
                continue;
            }
            break;
        }
        if (!res || (!res.ok && res.status !== 206)) {
            await discardResponse(res);
            throw new Error(`媒体拉取失败 HTTP ${res?.status ?? 'unknown'}`);
        }
        const contentType = String(res.headers?.get?.('content-type') || '');
        if (!res.body || typeof res.body.getReader !== 'function') {
            const ab = await res.arrayBuffer();
            const buf = Buffer.from(ab);
            return { buffer: buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf, contentType };
        }
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                const buf = Buffer.from(value);
                if (total + buf.length >= maxBytes) {
                    chunks.push(buf.subarray(0, maxBytes - total));
                    total = maxBytes;
                    break;
                }
                chunks.push(buf);
                total += buf.length;
            }
        }
        finally {
            try {
                await reader.cancel();
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:cleanup:fetchSafeBiliBytes.cancel', cause);
            }
        }
        return { buffer: Buffer.concat(chunks), contentType };
    }
    return fetchSafeBiliBytes;
}
function createSampleReader(options, fetchSafeBiliBytes) {
    const { now, apiGetJson } = options;
    async function fetchSampledVideoBuffer({ bvid, cid, cred, wbiImg, referer, maxBytes = 18 * 1024 * 1024, qn = 16, highQuality = 0, }) {
        const playQuery = signWbi({ bvid, cid, qn, fnval: 1, fourk: 0, platform: 'html5', high_quality: highQuality }, wbiImg, now());
        const playRes = await apiGetJson(`${API_ORIGIN}/x/player/wbi/playurl?${playQuery}`, {
            cred,
            referer,
        });
        const durlObj = playRes?.data?.durl?.[0] || null;
        const rawCandidates = durlObj
            ? [durlObj.url, ...(Array.isArray(durlObj.backup_url) ? durlObj.backup_url : [])]
                .map((x) => String(x || '').trim())
                .filter(Boolean)
            : [];
        // 优先选择主干云镜像节点（如 upos-*），将慢速易超时的省市 PCDN (*.mcdn.*) 排在后面作兜底
        const streamUrls = [...new Set(rawCandidates)].sort((a, b) => {
            const aMcdn = /\.mcdn\./i.test(a) ? 1 : 0;
            const bMcdn = /\.mcdn\./i.test(b) ? 1 : 0;
            return aMcdn - bMcdn;
        });
        if (playRes?.code !== 0 || streamUrls.length === 0)
            return Buffer.alloc(0);
        for (const candidateUrl of streamUrls.slice(0, 3)) {
            try {
                const fetched = await fetchSafeBiliBytes(candidateUrl, {
                    referer,
                    maxBytes,
                    rangeBytes: maxBytes,
                });
                if (fetched.buffer.length > 16 * 1024)
                    return fetched.buffer;
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:fallback:fetchSampledVideoBuffer.fetchSafeBiliBytes', cause);
            }
        }
        return Buffer.alloc(0);
    }
    return fetchSampledVideoBuffer;
}
function createVisualBuilder(options, fetchSampledVideoBuffer, fetchSafeBiliBytes) {
    const { resolveLiveFfmpeg, getStateDir } = options;
    async function buildVideoVisual({ bvid, cid, durationSec, coverUrl, cred, wbiImg, referer, mode = 'grid', }) {
        const resolvedFfmpeg = resolveLiveFfmpeg();
        let prefetchedMp4 = null;
        if (mode === 'native' && bvid && cid && wbiImg) {
            try {
                prefetchedMp4 = await fetchSampledVideoBuffer({
                    bvid,
                    cid,
                    cred,
                    wbiImg,
                    referer,
                    maxBytes: 64 * 1024 * 1024,
                    qn: 64,
                    highQuality: 1,
                });
                if (prefetchedMp4.length > 16 * 1024) {
                    const cacheDir = path.join(getStateDir(), 'media-cache');
                    const prep = await prepareNativeVideoFile({
                        buffer: prefetchedMp4,
                        cacheDir,
                        maxSeconds: 180,
                        maxBytes: BILI_NATIVE_TARGET_MAX_BYTES,
                        maxHeight: 720,
                        fps: 12,
                        ffmpegPath: resolvedFfmpeg,
                    });
                    if (prep.ok && prep.filePath) {
                        return {
                            mode: 'native',
                            filePath: prep.filePath,
                            mimeType: prep.mimeType,
                            bytes: prep.bytes,
                            transcoded: Boolean(prep.transcoded),
                            fromCache: Boolean(prep.fromCache),
                            note: prep.transcoded
                                ? `已落盘受控原生视频（≤180s / ≤720p / ${Math.round((prep.bytes || 0) / 1024)}KB），请调用 read_file 原生观看连续画面与音轨`
                                : `已落盘原视频（${Math.round((prep.bytes || 0) / 1024)}KB），请调用 read_file 原生观看连续画面与音轨`,
                        };
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:fallback:buildVideoVisual.fetchSampledVideoBuffer', cause);
            }
            // 原生落盘失败时平滑降级为 3×3 九宫格或封面
            mode = 'grid';
        }
        if (mode === 'grid' && resolvedFfmpeg && bvid && cid && wbiImg) {
            let tmpDir = '';
            try {
                const mp4Buf = prefetchedMp4 && prefetchedMp4.length > 16 * 1024
                    ? prefetchedMp4
                    : await fetchSampledVideoBuffer({ bvid, cid, cred, wbiImg, referer });
                if (mp4Buf.length > 16 * 1024) {
                    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-bili-grid-'));
                    const inMp4 = path.join(tmpDir, 'sample.mp4');
                    const outJpg = path.join(tmpDir, 'grid.jpg');
                    await fs.promises.writeFile(inMp4, mp4Buf);
                    const effDur = Math.max(9, Math.min(Number(durationSec) || 45, 360));
                    const stepSec = Math.max(1, Math.floor(effDur / 9));
                    const vf = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${stepSec})',scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,tile=3x3`;
                    await runFfmpegArgs(resolvedFfmpeg, [
                        '-hide_banner',
                        '-loglevel',
                        'error',
                        '-y',
                        '-i',
                        inMp4,
                        '-vf',
                        vf,
                        '-frames:v',
                        '1',
                        '-q:v',
                        '5',
                        outJpg,
                    ]);
                    const jpgBuf = await fs.promises.readFile(outJpg).catch((error) => {
                        if (error.code !== 'ENOENT')
                            throw error;
                        return null;
                    });
                    if (jpgBuf && jpgBuf.length > 0 && jpgBuf.length <= 2 * 1024 * 1024) {
                        return {
                            mode: 'grid-3x3',
                            mimeType: 'image/jpeg',
                            bytes: jpgBuf.length,
                            base64: jpgBuf.toString('base64'),
                            note: `FFmpeg 3×3 九宫格画面抽帧（步长约 ${stepSec}s）`,
                        };
                    }
                }
            }
            catch (cause) {
                // 抽帧异常时平滑回退到封面图，不影响视频阅读主流程
                fallbackChannel.publish('bili-client:write:buildVideoVisual.writeFileSync', cause);
            }
            finally {
                await cleanupVideoWorkspace(tmpDir);
            }
        }
        if (coverUrl) {
            try {
                const { buffer: covBuf, contentType } = await fetchSafeBiliBytes(coverUrl, {
                    referer,
                    maxBytes: 3 * 1024 * 1024,
                });
                if (covBuf.length > 0) {
                    const mime = contentType.includes('png')
                        ? 'image/png'
                        : contentType.includes('webp')
                            ? 'image/webp'
                            : 'image/jpeg';
                    return {
                        mode: 'cover',
                        mimeType: mime,
                        bytes: covBuf.length,
                        base64: covBuf.toString('base64'),
                        note: resolvedFfmpeg ? '视频封面图' : '视频封面图（未检测到 ffmpeg，自动使用封面省流模式）',
                    };
                }
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:fallback:buildVideoVisual.fetchSafeBiliBytes', cause);
            }
        }
        return null;
    }
    return buildVideoVisual;
}
function createCacheLoader(options) {
    const { videoCacheFile, now, mediaCacheDir } = options;
    function loadAndPruneVideoCache({ noteTtlMs = BILI_WATCH_NOTE_TTL_MS, fileTtlMs = BILI_VIDEO_FILE_TTL_MS, } = {}) {
        const raw = readJsonSafe(videoCacheFile(), null);
        const rawEntries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
        const curNow = now();
        const activeList = [];
        let dirty = false;
        const unlinkCachedMp4 = (fp) => {
            if (fp && BILI_NATIVE_CACHE_FILE_RE.test(path.basename(fp))) {
                try {
                    if (fs.existsSync(fp))
                        fs.unlinkSync(fp);
                }
                catch (error) {
                    recordOperationFailure('bili.cache', 'removeCacheFile', error);
                }
            }
        };
        for (const [key, item] of Object.entries(rawEntries)) {
            if (!item || typeof item !== 'object') {
                dirty = true;
                continue;
            }
            const noteExp = Number(item.noteExpiresAt || item.expiresAt) ||
                (Number(item.lastWatchedAt || item.createdAt) || 0) + noteTtlMs;
            if (!noteExp || noteExp <= curNow) {
                dirty = true;
                unlinkCachedMp4(item.filePath);
                continue;
            }
            const nextItem = {
                ...item,
                clipMode: ['head-tail-5m', 'head-tail-15m'].includes(item.clipMode) ? item.clipMode : 'full',
                noteExpiresAt: noteExp,
                expiresAt: noteExp,
            };
            if (nextItem.filePath) {
                const fileExp = Number(nextItem.fileExpiresAt) ||
                    (Number(nextItem.fileCreatedAt || nextItem.createdAt) || 0) + fileTtlMs;
                if (!fileExp || fileExp <= curNow || !fs.existsSync(nextItem.filePath)) {
                    dirty = true;
                    unlinkCachedMp4(nextItem.filePath);
                    nextItem.filePath = '';
                    nextItem.bytes = 0;
                    nextItem.fileExpiresAt = 0;
                }
                else {
                    nextItem.fileExpiresAt = fileExp;
                }
            }
            activeList.push([key, nextItem]);
        }
        activeList.sort((a, b) => Number(b[1].lastWatchedAt || b[1].createdAt || 0) - Number(a[1].lastWatchedAt || a[1].createdAt || 0));
        const keptEntries = {};
        const keptNames = new Set();
        let totalBytes = 0;
        let keptCount = 0;
        for (const [key, item] of activeList) {
            if (keptCount >= BILI_VIDEO_CACHE_MAX_ENTRIES) {
                dirty = true;
                unlinkCachedMp4(item.filePath);
                continue;
            }
            const fileSize = item.filePath ? Number(item.bytes) || 0 : 0;
            if (item.filePath && fileSize > 0 && totalBytes + fileSize > BILI_VIDEO_CACHE_MAX_BYTES) {
                dirty = true;
                unlinkCachedMp4(item.filePath);
                item.filePath = '';
                item.bytes = 0;
                item.fileExpiresAt = 0;
            }
            keptEntries[key] = item;
            if (item.filePath) {
                keptNames.add(path.basename(item.filePath).toLowerCase());
                totalBytes += fileSize;
            }
            keptCount += 1;
        }
        const dir = mediaCacheDir();
        if (fs.existsSync(dir)) {
            try {
                for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
                    if (!ent.isFile() || !BILI_NATIVE_CACHE_FILE_RE.test(ent.name))
                        continue;
                    if (!keptNames.has(ent.name.toLowerCase())) {
                        const orphanPath = path.join(dir, ent.name);
                        try {
                            const st = fs.statSync(orphanPath);
                            if (curNow - st.mtimeMs > 60_000)
                                fs.unlinkSync(orphanPath);
                        }
                        catch (cause) {
                            fallbackChannel.publish('bili-client:cleanup:loadAndPruneVideoCache.unlinkSync', cause);
                        }
                    }
                }
            }
            catch (error) {
                recordOperationFailure('bili.cache', 'scanCache', error);
            }
        }
        if (dirty) {
            try {
                atomicWriteSecretJson(videoCacheFile(), { version: 2, entries: keptEntries });
            }
            catch (error) {
                recordOperationFailure('bili.cache', 'saveVideoIndex', error);
            }
        }
        return { entries: keptEntries };
    }
    return loadAndPruneVideoCache;
}
function createCacheWriter(options) {
    const { videoCacheFile } = options;
    function saveVideoCache(cacheObj) {
        atomicWriteSecretJson(videoCacheFile(), {
            version: 2,
            entries: cacheObj?.entries && typeof cacheObj.entries === 'object' ? cacheObj.entries : {},
        });
    }
    return saveVideoCache;
}
function createWatchNoteWriter(options, loadAndPruneVideoCache, saveVideoCache) {
    const { resolveShortUrlIfNeeded, now } = options;
    async function saveVideoWatchNote(rawInput, { page = 0, note = '', title = '', sessionKey = '', noteCacheTtlMs = BILI_WATCH_NOTE_TTL_MS, fileCacheTtlMs = BILI_VIDEO_FILE_TTL_MS, } = {}) {
        const cleanNote = String(note || '')
            .replace(/\r\n/g, '\n')
            .trim()
            .slice(0, BILI_WATCH_NOTE_MAX_CHARS);
        if (!cleanNote) {
            throw new Error('看片笔记内容不能为空');
        }
        const resolvedText = await resolveShortUrlIfNeeded(rawInput);
        const idObj = parseVideoIdentifier(resolvedText);
        if (!idObj) {
            throw new Error('未识别到有效的 B 站 BV 号或 av 号（示例：BV1xx411c7mD）');
        }
        const activePageNum = Number(page) > 0 ? Number(page) : idObj.page || 1;
        const noteTtl = Math.max(60_000, Number(noteCacheTtlMs) || BILI_WATCH_NOTE_TTL_MS);
        const fileTtl = Math.max(60_000, Number(fileCacheTtlMs) || BILI_VIDEO_FILE_TTL_MS);
        const cacheObj = loadAndPruneVideoCache({ noteTtlMs: noteTtl, fileTtlMs: fileTtl });
        const found = findVideoCacheEntry(cacheObj.entries, {
            bvid: idObj.bvid || '',
            aid: idObj.aid || '',
            page: activePageNum,
        });
        const curNow = now();
        const noteExpiresAt = curNow + noteTtl;
        const prev = found.entry;
        const cacheKey = found.key || `${idObj.bvid || `av${idObj.aid}`}:p${activePageNum}`;
        const nextEntry = {
            ...(prev || {}),
            key: cacheKey,
            bvid: prev?.bvid || idObj.bvid || '',
            aid: prev?.aid || idObj.aid || '',
            page: activePageNum,
            clipMode: ['head-tail-5m', 'head-tail-15m'].includes(prev?.clipMode || '') ? prev.clipMode : 'full',
            title: String(prev?.title || title || ''),
            createdAt: Number(prev?.createdAt) || curNow,
            lastWatchedAt: Number(prev?.lastWatchedAt) || curNow,
            watchCount: Math.max(1, Number(prev?.watchCount) || 1),
            watchNote: cleanNote,
            noteUpdatedAt: curNow,
            noteExpiresAt,
            expiresAt: noteExpiresAt,
            watchedBySessions: {
                ...(prev?.watchedBySessions || {}),
                ...(sessionKey ? { [String(sessionKey)]: curNow } : {}),
            },
        };
        cacheObj.entries[cacheKey] = nextEntry;
        saveVideoCache(cacheObj);
        const fileExpiry = Number(nextEntry.fileExpiresAt);
        return {
            ok: true,
            key: cacheKey,
            bvid: nextEntry.bvid,
            aid: nextEntry.aid,
            page: activePageNum,
            clipMode: nextEntry.clipMode,
            title: nextEntry.title,
            watchNote: cleanNote,
            noteUpdatedAt: new Date(curNow).toISOString(),
            noteExpiresAt: new Date(noteExpiresAt).toISOString(),
            fileCached: Boolean(nextEntry.filePath && fileExpiry > curNow && await fs.promises.access(nextEntry.filePath).then(() => true, () => false)),
            ...(fileExpiry > curNow
                ? { fileExpiresAt: new Date(fileExpiry).toISOString() }
                : {}),
        };
    }
    return saveVideoWatchNote;
}
function createPlayRequest(options) {
    const { now, apiGetJson } = options;
    async function requestPlayUrl({ signal, bvid, aid, cid, params = {}, cred, wbiImg, referer, }) {
        const base = {
            ...(bvid ? { bvid } : { avid: aid }),
            cid,
            ...params,
        };
        const urlStr = wbiImg
            ? `${API_ORIGIN}/x/player/wbi/playurl?${signWbi(base, wbiImg, now())}`
            : `${API_ORIGIN}/x/player/playurl?${new URLSearchParams(base).toString()}`;
        return apiGetJson(urlStr, { cred, referer, signal });
    }
    return requestPlayUrl;
}
export function createBiliMedia(options) {
    const fetchSafeBiliBytes = createByteReader(options);
    const fetchSampledVideoBuffer = createSampleReader(options, fetchSafeBiliBytes);
    const buildVideoVisual = createVisualBuilder(options, fetchSampledVideoBuffer, fetchSafeBiliBytes);
    const loadAndPruneVideoCache = createCacheLoader(options);
    const saveVideoCache = createCacheWriter(options);
    const saveVideoWatchNote = createWatchNoteWriter(options, loadAndPruneVideoCache, saveVideoCache);
    const requestPlayUrl = createPlayRequest(options);
    return {
        fetchSafeBiliBytes,
        buildVideoVisual,
        loadAndPruneVideoCache,
        saveVideoCache,
        saveVideoWatchNote,
        requestPlayUrl,
    };
}
