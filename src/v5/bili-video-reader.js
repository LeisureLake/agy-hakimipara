import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { cachePictures, selectComments, dynamicSummary } from '../bili-media.js';
import fs from 'node:fs';
import path from 'node:path';
import { BILI_NATIVE_TARGET_MAX_BYTES, signWbi, parseVideoIdentifier, API_ORIGIN, BILI_WATCH_NOTE_TTL_MS, BILI_VIDEO_FILE_TTL_MS, BILI_GROUP_FULL_MAX_DURATION_SEC, BILI_OWNER_FULL_MAX_DURATION_SEC, BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, BILI_OWNER_HEAD_TAIL_SEGMENT_SEC, BILI_NATIVE_CACHE_FILE_RE, DEFAULT_UA, formatSec, } from '../bili/helpers-and-wbi.js';
import { findVideoCacheEntry } from './bili-media.js';
function clipModeRank(mode) {
    if (mode === 'full')
        return 3;
    if (mode === 'head-tail-15m')
        return 2;
    if (mode === 'head-tail-5m')
        return 1;
    return 0;
}
export function createReadTools({ throttle, fetchImpl, getStateDir, apiGetJson, loadStoredCred, now, getNav, }) {
    async function resolveShortUrlIfNeeded(rawInput) {
        let text = String(rawInput || '').trim();
        for (let hop = 0; hop < 3; hop += 1) {
            const m = text.match(/https?:\/\/(?:b23\.tv|bili2233\.cn)\/[A-Za-z0-9_-]+/i);
            if (!m)
                return text;
            try {
                await throttle();
                const res = await fetchImpl(m[0], {
                    method: 'GET',
                    redirect: 'manual',
                    headers: { 'user-agent': DEFAULT_UA },
                    signal: AbortSignal.timeout(10_000),
                });
                const loc = res.headers?.get?.('location') || '';
                if (!loc)
                    return text;
                const u = new URL(loc, m[0]);
                const host = u.hostname.toLowerCase();
                if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
                    return u.href;
                }
                if (host === 'b23.tv' || host === 'bili2233.cn') {
                    text = u.href;
                    continue;
                }
                return text;
            }
            catch {
                return text;
            }
        }
        return text;
    }
    const cacheDmPictures = (messages) => cachePictures(getStateDir(), [...messages].reverse());
    const pageSize = (n) => Math.max(1, Math.min(30, Math.floor(Number(n) || 10)));
    async function readComments(type, oid, { limit, query, picturesOnly, cacheImages, cred, referer } = {}) {
        if (![1, 11, 12, 17].includes(Number(type)) || !/^[1-9]\d{0,23}$/.test(oid))
            throw new Error('动态评论类型或 ID 无效');
        const wanted = pageSize(limit);
        // /x/v2/reply accepts at most 20 per page. Keep ps stable across pages.
        const ps = query || picturesOnly ? 20 : Math.min(20, wanted);
        const url = API_ORIGIN + '/x/v2/reply?type=' + Number(type) + '&oid=' + oid + '&sort=2&ps=' + ps;
        const res = await apiGetJson(url + '&pn=1', { cred, referer });
        if (res?.code !== 0 || !res.data)
            throw new Error('B 站评论读取失败');
        const options = {
            ...(query !== undefined ? { query } : {}),
            ...(picturesOnly !== undefined ? { picturesOnly } : {}),
            limit: wanted,
        };
        let commentsPartial = false;
        let comments = selectComments(res.data, options);
        const rows = res.data.replies || [];
        const total = res.data.page?.count;
        if (comments.length < wanted && rows.length === ps && (total == null || Number(total) > ps)) {
            const next = await apiGetJson(url + '&pn=2', { cred, referer }).catch(() => null);
            if (next?.code === 0 && next.data) {
                // Share the ID set across pinned and repeated replies on both pages.
                comments = selectComments({ ...res.data, replies: rows.concat(next.data.replies || []) }, options);
            }
            else {
                commentsPartial = true;
            }
        }
        const pics = comments.flatMap((c) => c.pictures || []);
        if (cacheImages)
            await cachePictures(getStateDir(), pics);
        return {
            comments,
            ...(commentsPartial && { commentsPartial: true }),
            ...(pics.some((p) => p.localImagePath) && {
                commentImageHint: '用 read_file(Path=localImagePath) 查看缓存的评论配图',
            }),
        };
    }
    async function getUserDynamics(mid, { limit, cacheImages } = {}) {
        if (!/^[1-9]\d{0,19}$/.test(mid))
            throw new Error('B 站 UID 无效');
        const cred = loadStoredCred();
        const nav = await getNav({ cred });
        if (!nav?.data?.wbi_img)
            throw new Error('无法获取 B 站动态 WBI 签名密钥');
        const query = signWbi({ host_mid: mid, features: 'itemOpusStyle' }, nav.data.wbi_img, now());
        const res = await apiGetJson(API_ORIGIN + '/x/polymer/web-dynamic/v1/feed/space?' + query, {
            cred,
            referer: 'https://space.bilibili.com/' + mid + '/dynamic',
        });
        if (res?.code !== 0 || !Array.isArray(res.data?.items))
            throw new Error('B 站动态读取失败');
        const dynamics = res.data.items.slice(0, pageSize(limit)).map(dynamicSummary);
        if (cacheImages)
            await cachePictures(getStateDir(), dynamics.flatMap((d) => d.pictures));
        return { dynamics };
    }
    return { resolveShortUrlIfNeeded, cacheDmPictures, readComments, getUserDynamics };
}
async function readMetadata(services, rawInput, { page = 0, includeSubtitles = true, includeComments = true, visual = 'none', maxSubtitleLines = 120, maxComments = 10, commentQuery, picturesOnly, cacheImages, forceRewatch = false, isOwner = false, sessionKey = '', videoCacheTtlMs = 0, noteCacheTtlMs = BILI_WATCH_NOTE_TTL_MS, fileCacheTtlMs = BILI_VIDEO_FILE_TTL_MS, groupFullMaxSec = BILI_GROUP_FULL_MAX_DURATION_SEC, ownerFullMaxSec = BILI_OWNER_FULL_MAX_DURATION_SEC, groupHeadTailSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, ownerHeadTailSec = BILI_OWNER_HEAD_TAIL_SEGMENT_SEC, } = {}) {
    const { resolveShortUrlIfNeeded, loadStoredCred, getNav, now, apiGetJson } = services;
    const resolvedText = await resolveShortUrlIfNeeded(rawInput);
    const idObj = parseVideoIdentifier(resolvedText);
    if (!idObj) {
        throw new Error('未识别到有效的 B 站 BV 号或 av 号（示例：BV1xx411c7mD）');
    }
    const cred = loadStoredCred();
    const nav = await getNav({ cred });
    const wbiImg = nav?.data?.wbi_img;
    const viewParams = idObj.bvid ? { bvid: idObj.bvid } : { aid: idObj.aid };
    const viewUrl = wbiImg
        ? `${API_ORIGIN}/x/web-interface/wbi/view?${signWbi(viewParams, wbiImg, now())}`
        : `${API_ORIGIN}/x/web-interface/view?${new URLSearchParams(viewParams).toString()}`;
    const viewRes = await apiGetJson(viewUrl, { cred, useCache: true });
    if (viewRes?.code !== 0 || !viewRes?.data) {
        throw new Error(`读取视频信息失败：${viewRes?.message || `code=${viewRes?.code}`}`);
    }
    const d = viewRes.data;
    const bvid = String(d.bvid || idObj.bvid || '');
    const aid = String(d.aid || idObj.aid || '');
    const desiredPage = Number(page) > 0 ? Number(page) : idObj.page || 1;
    const pagesArr = Array.isArray(d.pages) ? d.pages : [];
    const matchedPageObj = pagesArr.find((p) => Number(p.page) === desiredPage) || pagesArr[0] || null;
    const cid = String(matchedPageObj?.cid || d.cid || '');
    const activePageNum = Number(matchedPageObj?.page || 1);
    const referer = bvid ? `https://www.bilibili.com/video/${bvid}/` : 'https://www.bilibili.com/';
    const coverUrl = String(d.pic ?? '').replace(/^http:\/\//i, 'https://');
    const baseSummary = {
        ok: true,
        bvid,
        aid,
        cid,
        page: activePageNum,
        partTitle: matchedPageObj?.part ? String(matchedPageObj.part) : '',
        url: bvid
            ? `https://www.bilibili.com/video/${bvid}${activePageNum > 1 ? `?p=${activePageNum}` : ''}`
            : `https://www.bilibili.com/video/av${aid}`,
        coverUrl,
        title: String(d.title ?? ''),
        desc: String(d.desc ?? '').slice(0, 1500),
        durationSec: Number(matchedPageObj?.duration ?? d.duration ?? 0) || 0,
        durationText: formatSec(matchedPageObj?.duration ?? d.duration),
        pubdate: d.pubdate ? new Date(Number(d.pubdate) * 1000).toLocaleString('zh-CN', { hour12: false }) : '',
        owner: {
            mid: String(d.owner?.mid ?? ''),
            name: String(d.owner?.name ?? ''),
        },
        stat: {
            view: Number(d.stat?.view ?? 0),
            danmaku: Number(d.stat?.danmaku ?? 0),
            reply: Number(d.stat?.reply ?? 0),
            like: Number(d.stat?.like ?? 0),
            coin: Number(d.stat?.coin ?? 0),
            favorite: Number(d.stat?.favorite ?? 0),
            share: Number(d.stat?.share ?? 0),
        },
        pages: pagesArr.slice(0, 20).map((p) => ({
            page: p.page,
            cid: String(p.cid),
            part: String(p.part ?? ''),
            duration: p.duration,
        })),
    };
    const summary = { ...baseSummary, subtitle: null, comments: [] };
    return {
        includeSubtitles,
        cid,
        wbiImg,
        bvid,
        cred,
        referer,
        aid,
        activePageNum,
        maxSubtitleLines,
        summary,
        includeComments,
        maxComments,
        commentQuery,
        picturesOnly,
        cacheImages,
        visual,
        videoCacheTtlMs,
        noteCacheTtlMs,
        fileCacheTtlMs,
        isOwner,
        ownerFullMaxSec,
        groupFullMaxSec,
        forceRewatch,
        sessionKey,
        groupHeadTailSec,
        ownerHeadTailSec,
        coverUrl,
    };
}
async function readExtras(services, details) {
    const { includeSubtitles, cid, wbiImg, bvid, cred, referer, aid, activePageNum, maxSubtitleLines, summary, includeComments, maxComments, commentQuery, picturesOnly, cacheImages, } = details;
    const { now, apiGetJson, throttle, fetchImpl, readComments } = services;
    if (includeSubtitles && cid && wbiImg) {
        try {
            const pUrl = `${API_ORIGIN}/x/player/wbi/v2?${signWbi({ bvid, cid }, wbiImg, now())}`;
            const pRes = await apiGetJson(pUrl, { cred, referer });
            let tracks = Array.isArray(pRes?.data?.subtitle?.subtitles) ? pRes.data.subtitle.subtitles : [];
            if (!tracks.length && aid && activePageNum === 1) {
                const ext = encodeURIComponent(JSON.stringify({ video_type: 1 }));
                const p2 = await apiGetJson(`${API_ORIGIN}/x/v2/subtitle/web/view?oid=${encodeURIComponent(aid)}&pid=${encodeURIComponent(aid)}&context_ext=${ext}&type=1&cur_production_type=0&preferred_language=ai-zh&playlist_switch=0`, { cred, referer });
                if (Array.isArray(p2?.data?.subtitle?.subtitles) && p2.data.subtitle.subtitles.length > 0) {
                    tracks = p2.data.subtitle.subtitles;
                }
            }
            const picked = tracks.find((t) => /^zh/i.test(String(t.lan))) ||
                tracks.find((t) => /ai-zh/i.test(String(t.lan))) ||
                tracks[0];
            if (picked && picked.subtitle_url) {
                const subUrl = String(picked.subtitle_url).startsWith('http')
                    ? String(picked.subtitle_url)
                    : `https:${picked.subtitle_url}`;
                const parsedSubUrl = new URL(subUrl);
                if (parsedSubUrl.hostname.endsWith('.hdslb.com') || parsedSubUrl.hostname.endsWith('.bilibili.com')) {
                    await throttle();
                    const subResp = await fetchImpl(parsedSubUrl.href, {
                        headers: { 'user-agent': DEFAULT_UA, referer },
                        signal: AbortSignal.timeout(15_000),
                    });
                    if (subResp.ok) {
                        const subJson = await subResp.json().catch(() => null);
                        const bodyArr = Array.isArray(subJson?.body) ? subJson.body : [];
                        if (bodyArr.length > 0) {
                            const limitLines = Math.min(400, Math.max(10, Number(maxSubtitleLines) || 120));
                            summary.subtitle = {
                                lan: String(picked.lan || ''),
                                lanDoc: String(picked.lan_doc || ''),
                                totalLines: bodyArr.length,
                                truncated: bodyArr.length > limitLines,
                                lines: bodyArr
                                    .slice(0, limitLines)
                                    .map((item) => `[${formatSec(item.from)}] ${String(item.content ?? '').trim()}`),
                            };
                        }
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('bili-client:lookup:readVideo.URL', cause);
        }
    }
    if (includeComments && aid) {
        try {
            Object.assign(summary, await readComments(1, aid, {
                limit: maxComments,
                query: commentQuery,
                picturesOnly,
                cacheImages,
                cred,
                referer,
            }));
        }
        catch (cause) {
            fallbackChannel.publish('bili-client:lookup:readVideo.readComments', cause);
        }
    }
}
function readCache(services, details) {
    const { visual, videoCacheTtlMs, noteCacheTtlMs, fileCacheTtlMs, isOwner, ownerFullMaxSec, groupFullMaxSec, summary, bvid, aid, activePageNum, } = details;
    const { loadAndPruneVideoCache, now } = services;
    const normVisual = String(visual || 'none').toLowerCase();
    const noteTtl = Math.max(60_000, Number(videoCacheTtlMs || noteCacheTtlMs) || BILI_WATCH_NOTE_TTL_MS);
    const fileTtl = Math.max(60_000, Number(fileCacheTtlMs) || BILI_VIDEO_FILE_TTL_MS);
    const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
    const requestedClipMode = summary.durationSec > fullLimitSec ? (isOwner ? 'head-tail-15m' : 'head-tail-5m') : 'full';
    const cacheObj = loadAndPruneVideoCache({ noteTtlMs: noteTtl, fileTtlMs: fileTtl });
    const foundCache = findVideoCacheEntry(cacheObj.entries, { bvid, aid, page: activePageNum });
    const cacheKey = foundCache.key || `${bvid || `av${aid}`}:p${activePageNum}`;
    const existing = foundCache.entry;
    const curNow = now();
    const isFreshWatched = Boolean(existing &&
        Number(existing.noteExpiresAt || existing.expiresAt) > curNow &&
        Number(existing.watchCount || 0) >= 1);
    const clipCompatible = Boolean(existing && clipModeRank(existing.clipMode || 'full') >= clipModeRank(requestedClipMode));
    const cacheSatisfiesClip = isFreshWatched && clipCompatible;
    let existingFileSize = 0;
    if (existing?.filePath && Number(existing.fileExpiresAt) > curNow) {
        try {
            existingFileSize = fs.statSync(existing.filePath).size;
        }
        catch {
            existingFileSize = 0;
        }
    }
    const hasFreshFile = Boolean(clipCompatible && existingFileSize > 0 && existingFileSize <= BILI_NATIVE_TARGET_MAX_BYTES);
    if (isFreshWatched && existing?.watchNote) {
        summary.watchNote = String(existing.watchNote);
    }
    return {
        normVisual,
        existing,
        cacheSatisfiesClip,
        hasFreshFile,
        existingFileSize,
        curNow,
        noteTtl,
        cacheObj,
        cacheKey,
        fileTtl,
        requestedClipMode,
        fullLimitSec,
        isFreshWatched,
    };
}
function useCachedVideo(services, details, cache) {
    const { forceRewatch, summary, sessionKey } = details;
    const { saveVideoCache } = services;
    const { existing, cacheSatisfiesClip, hasFreshFile, curNow, noteTtl, cacheObj } = cache;
    if (existing && cacheSatisfiesClip && !forceRewatch) {
        const noteExp = Number(existing.noteExpiresAt || existing.expiresAt);
        const fileExp = hasFreshFile ? Number(existing.fileExpiresAt) : 0;
        summary.video = {
            ok: true,
            mode: 'cached-watched',
            clipMode: existing.clipMode || 'full',
            alreadyWatched: true,
            cached: true,
            fileCached: hasFreshFile,
            watchCount: Number(existing.watchCount) || 1,
            watchedAt: new Date(Number(existing.lastWatchedAt || existing.createdAt || curNow)).toISOString(),
            noteExpiresAt: new Date(noteExp).toISOString(),
            expiresAt: new Date(noteExp).toISOString(),
            ...(fileExp ? { fileExpiresAt: new Date(fileExp).toISOString() } : {}),
            bytes: hasFreshFile ? Number(existing.bytes) || 0 : 0,
            watchNote: String(existing.watchNote || ''),
            noteUpdatedAt: existing.noteUpdatedAt ? new Date(Number(existing.noteUpdatedAt)).toISOString() : '',
            note: existing.watchNote
                ? '命中3天看片笔记缓存：该视频近期已看过，直接参考 watchNote 看片笔记与下方元信息/热评互动即可，无需重复调用 read_file 观看'
                : '命中3天观看记录缓存：该视频近期已看过，无需重复调用 read_file 观看；仅当明确要求重看画面细节时传 forceRewatch=true',
        };
        summary.visual = null;
    }
    else if (existing?.filePath && cacheSatisfiesClip && forceRewatch && hasFreshFile) {
        const nextNoteExp = curNow + noteTtl;
        existing.watchCount = (Number(existing.watchCount) || 1) + 1;
        existing.lastWatchedAt = curNow;
        existing.noteExpiresAt = nextNoteExp;
        existing.expiresAt = nextNoteExp;
        if (sessionKey) {
            existing.watchedBySessions = {
                ...(existing.watchedBySessions || {}),
                [String(sessionKey)]: curNow,
            };
        }
        saveVideoCache(cacheObj);
        summary.video = {
            ok: true,
            mode: 'native',
            clipMode: existing.clipMode || 'full',
            filePath: existing.filePath,
            mimeType: 'video/mp4',
            bytes: cache.existingFileSize,
            cached: true,
            fileCached: true,
            alreadyWatched: true,
            rewatching: true,
            watchCount: existing.watchCount,
            watchNote: String(existing.watchNote || ''),
            fileExpiresAt: new Date(Number(existing.fileExpiresAt)).toISOString(),
            noteExpiresAt: new Date(nextNoteExp).toISOString(),
            expiresAt: new Date(nextNoteExp).toISOString(),
            note: '命中1天本地视频缓存（免重复下载），可直接调用 read_file 原生重看',
        };
        summary.visual = null;
    }
    else {
        return false;
    }
    return true;
}
function addDownloadedVideo(services, details, cache, dl) {
    const { bvid, aid, cid, activePageNum, summary, sessionKey, isOwner, forceRewatch } = details;
    const { saveVideoCache } = services;
    const { curNow, noteTtl, fileTtl, existing, cacheObj, cacheKey, requestedClipMode, fullLimitSec, isFreshWatched, } = cache;
    const noteExpiresAt = curNow + noteTtl;
    const fileExpiresAt = curNow + fileTtl;
    const nextWatchCount = (Number(existing?.watchCount) || 0) + 1;
    const prevFilePath = existing?.filePath && existing.filePath !== dl.filePath ? existing.filePath : '';
    if (prevFilePath && BILI_NATIVE_CACHE_FILE_RE.test(path.basename(prevFilePath))) {
        try {
            if (fs.existsSync(prevFilePath))
                fs.unlinkSync(prevFilePath);
        }
        catch (error) {
            recordOperationFailure('bili.cache', 'removePreviousVideo', error);
        }
    }
    cacheObj.entries[cacheKey] = {
        key: cacheKey,
        bvid,
        aid,
        cid,
        page: activePageNum,
        clipMode: dl.clipMode || requestedClipMode,
        title: summary.title,
        ownerName: summary.owner.name,
        durationSec: summary.durationSec,
        filePath: dl.filePath,
        mimeType: dl.mimeType,
        bytes: dl.bytes,
        source: dl.source,
        transcoded: Boolean(dl.transcoded),
        createdAt: Number(existing?.createdAt) || curNow,
        fileCreatedAt: curNow,
        fileExpiresAt,
        lastWatchedAt: curNow,
        noteExpiresAt,
        expiresAt: noteExpiresAt,
        watchCount: nextWatchCount,
        watchNote: String(existing?.watchNote || ''),
        noteUpdatedAt: Number(existing?.noteUpdatedAt) || 0,
        watchedBySessions: {
            ...(existing?.watchedBySessions || {}),
            ...(sessionKey ? { [String(sessionKey)]: curNow } : {}),
        },
    };
    saveVideoCache(cacheObj);
    const isHeadTail = dl.clipMode === 'head-tail-5m' || dl.clipMode === 'head-tail-15m';
    const segMinLabel = dl.clipMode === 'head-tail-15m' ? '15' : '5';
    const clipDesc = isHeadTail
        ? `原片 ${summary.durationText} 超出${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，已自动拼接头 ${segMinLabel} 分钟（00:00–${formatSec(dl.headSec)}）与尾 ${segMinLabel} 分钟（${formatSec(dl.tailStartSec)}–${summary.durationText}）`
        : `完整视频 ${summary.durationText}（未裁切）`;
    summary.video = {
        ok: true,
        mode: 'native',
        clipMode: dl.clipMode || requestedClipMode,
        fullLimitSec: dl.fullLimitSec || fullLimitSec,
        ...(isHeadTail ? { headSec: dl.headSec, tailStartSec: dl.tailStartSec, tailSec: dl.tailSec } : {}),
        filePath: dl.filePath,
        mimeType: dl.mimeType,
        bytes: dl.bytes,
        cached: false,
        fileCached: true,
        alreadyWatched: Boolean(isFreshWatched),
        ...(isFreshWatched && forceRewatch ? { rewatching: true } : {}),
        transcoded: Boolean(dl.transcoded),
        source: dl.source,
        watchNote: String(existing?.watchNote || ''),
        fileExpiresAt: new Date(fileExpiresAt).toISOString(),
        noteExpiresAt: new Date(noteExpiresAt).toISOString(),
        expiresAt: new Date(noteExpiresAt).toISOString(),
        note: `${clipDesc}已解析到本地（视频缓存1天），请调用 read_file 原生观看画面与声音，并在看完后保存3天看片笔记以免重复观看`,
    };
    summary.visual = null;
}
async function readNative(services, details, cache, downloadBiliNativeVideo, signal) {
    const { bvid, aid, cid, summary, cred, wbiImg, referer, isOwner, groupFullMaxSec, ownerFullMaxSec, groupHeadTailSec, ownerHeadTailSec, coverUrl, } = details;
    const { cacheKey, requestedClipMode } = cache;
    const { buildVideoVisual } = services;
    const dl = await downloadBiliNativeVideo({
        signal,
        bvid,
        aid,
        cid,
        durationSec: summary.durationSec,
        cred,
        wbiImg,
        referer,
        cacheKey,
        isOwner,
        groupFullMaxSec,
        ownerFullMaxSec,
        groupHeadTailSec,
        ownerHeadTailSec,
    });
    signal.throwIfAborted();
    if (dl.ok) {
        addDownloadedVideo(services, details, cache, dl);
    }
    else {
        summary.video = {
            ok: false,
            mode: 'fallback',
            clipMode: dl.clipMode || requestedClipMode,
            reason: dl.reason || '未能拉取本地视频流，已自动降级为画面预览模式',
        };
        summary.visual = await buildVideoVisual({
            bvid,
            cid,
            durationSec: summary.durationSec,
            coverUrl,
            cred,
            wbiImg,
            referer,
            mode: summary.subtitle ? 'cover' : 'grid',
        });
    }
}
export function createVideoReader(services) {
    let downloadBiliNativeVideo;
    return async function readVideo(rawInput, options = {}) {
        const budget = AbortSignal.timeout(150_000);
        const signal = options.signal ? AbortSignal.any([budget, options.signal]) : budget;
        signal.throwIfAborted();
        const details = await readMetadata(services, rawInput, options);
        signal.throwIfAborted();
        await readExtras(services, details);
        signal.throwIfAborted();
        const cache = readCache(services, details);
        const { normVisual } = cache;
        const { summary, bvid, cid, coverUrl, cred, wbiImg, referer } = details;
        const { buildVideoVisual } = services;
        if (normVisual === 'native') {
            if (!useCachedVideo(services, details, cache)) {
                if (!downloadBiliNativeVideo) {
                    const module = await import('./bili-download.js');
                    signal.throwIfAborted();
                    downloadBiliNativeVideo ??= module.createNativeDownloader(services);
                }
                await readNative(services, details, cache, downloadBiliNativeVideo, signal);
            }
        }
        else if (normVisual === 'grid' || (normVisual === 'auto' && !summary.subtitle)) {
            summary.visual = await buildVideoVisual({
                bvid,
                cid,
                durationSec: summary.durationSec,
                coverUrl,
                cred,
                wbiImg,
                referer,
                mode: 'grid',
            });
        }
        else if (normVisual === 'cover' || (normVisual === 'auto' && summary.subtitle)) {
            summary.visual = await buildVideoVisual({
                bvid,
                cid,
                durationSec: summary.durationSec,
                coverUrl,
                cred,
                wbiImg,
                referer,
                mode: 'cover',
            });
        }
        else {
            summary.visual = null;
        }
        return summary;
    };
}
