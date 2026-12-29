import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BILI_NATIVE_TARGET_MAX_BYTES, BILI_GROUP_FULL_MAX_DURATION_SEC, BILI_OWNER_FULL_MAX_DURATION_SEC, BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, BILI_OWNER_HEAD_TAIL_SEGMENT_SEC, BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES, BILI_NATIVE_OWNER_RAW_MAX_BYTES, DEFAULT_UA, atomicWriteBinaryFile, isValidMp4Buffer, formatSec, SAFE_BILI_MEDIA_HOST_RE, runFfmpegArgs, } from '../bili/helpers-and-wbi.js';
import { cleanupVideoWorkspace } from './bili-media.js';
// Reserve 10% for the container, AAC variance and the final VBV burst.
export function nativeVideoBudget(durationSec, audioRate) {
    const seconds = Math.max(1, durationSec || 1);
    const totalKbps = Math.floor(BILI_NATIVE_TARGET_MAX_BYTES * 8 * 0.90 / (1000 * seconds));
    const videoKbps = Math.min(1500, Math.max(8, totalKbps - (Number.parseInt(audioRate, 10) || 0)));
    return ['-maxrate', videoKbps + 'k', '-bufsize', (videoKbps * 2) + 'k'];
}
async function encodeHeadTailClip({ signal, ffmpegBin, inputSpec, httpHeaders = '', tailStartSec, segmentSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, outPath, }) {
    const inputArgs = (ss) => [
        ...(httpHeaders ? ['-headers', httpHeaders] : []),
        '-ss',
        String(Math.max(0, Math.floor(ss))),
        '-t',
        String(segmentSec),
        '-i',
        inputSpec,
    ];
    const isLongTotal = segmentSec > 300;
    const attempts = isLongTotal
        ? [
            { height: 270, fps: 4, crf: 32, audioBr: '24k', withAudio: true },
            { height: 360, fps: 4, crf: 35, audioBr: '32k', withAudio: true },
            { height: 270, fps: 3, crf: 37, audioBr: '24k', withAudio: true },
            { height: 360, fps: 5, crf: 33, audioBr: '', withAudio: false },
            { height: 270, fps: 3, crf: 37, audioBr: '', withAudio: false },
        ]
        : [
            { height: 480, fps: 8, crf: 30, audioBr: '48k', withAudio: true },
            { height: 360, fps: 6, crf: 33, audioBr: '40k', withAudio: true },
            { height: 270, fps: 4, crf: 37, audioBr: '24k', withAudio: true },
            { height: 480, fps: 8, crf: 30, audioBr: '', withAudio: false },
            { height: 270, fps: 3, crf: 37, audioBr: '', withAudio: false },
        ];
    // A pair of remote range reads must never be repeated for successive CRFs.
    for (const cfg of httpHeaders ? attempts.slice(0, 1) : attempts) {
        signal.throwIfAborted();
        const filterComplex = cfg.withAudio
            ? `[0:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v0];[0:a]asetpts=PTS-STARTPTS[a0];[1:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v1];[1:a]asetpts=PTS-STARTPTS[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]`
            : `[0:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v0];[1:v]scale=-2:'min(${cfg.height},ih)',fps=${cfg.fps},setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0[v]`;
        const args = [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            ...inputArgs(0),
            ...inputArgs(tailStartSec),
            '-filter_complex',
            filterComplex,
            '-map',
            '[v]',
            ...(cfg.withAudio ? ['-map', '[a]'] : []),
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            String(cfg.crf),
            ...nativeVideoBudget(segmentSec * 2, cfg.audioBr),
            '-pix_fmt',
            'yuv420p',
            ...(cfg.withAudio ? ['-c:a', 'aac', '-ac', '1', '-b:a', cfg.audioBr] : ['-an']),
            '-movflags',
            '+faststart',
            outPath,
        ];
        try {
            await runFfmpegArgs(ffmpegBin, args, 120_000, signal);
            if (await fs.promises.access(outPath).then(() => true, () => false)) {
                const buf = await fs.promises.readFile(outPath);
                if (isValidMp4Buffer(buf) && buf.length <= BILI_NATIVE_TARGET_MAX_BYTES) {
                    return { ok: true, buffer: buf };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('bili-client:lookup:encodeHeadTailClip.readFileSync', cause);
        }
    }
    return { ok: false, buffer: null };
}
function sortBiliStreamUrls(rawUrls = []) {
    return [...new Set(rawUrls.map((x) => String(x || '').trim()).filter(Boolean))].sort((a, b) => {
        const aMcdn = /\.mcdn\./i.test(a) ? 1 : 0;
        const bMcdn = /\.mcdn\./i.test(b) ? 1 : 0;
        return aMcdn - bMcdn;
    });
}
function sanitizeSafeBiliStreamUrl(rawUrl) {
    const targetUrl = String(rawUrl || '').startsWith('//') ? `https:${rawUrl}` : String(rawUrl || '');
    try {
        const u = new URL(targetUrl);
        if (u.protocol !== 'https:' && u.protocol !== 'http:')
            return '';
        if (!SAFE_BILI_MEDIA_HOST_RE.test(u.hostname))
            return '';
        u.protocol = 'https:';
        return u.href;
    }
    catch {
        return '';
    }
}
function buildBiliCacheFileName(cacheKey, clipMode = 'full') {
    const suffix = clipMode && clipMode !== 'full' ? `:${clipMode}` : '';
    const hash = crypto
        .createHash('sha1')
        .update(`bili:${String(cacheKey)}${suffix}`)
        .digest('hex')
        .slice(0, 16);
    return `bili_${hash}.mp4`;
}
function planDownload(resolveLiveFfmpeg, { bvid, aid, cid, durationSec, signal = AbortSignal.timeout(150_000), cred, wbiImg, referer, cacheKey, isOwner = false, groupFullMaxSec = BILI_GROUP_FULL_MAX_DURATION_SEC, ownerFullMaxSec = BILI_OWNER_FULL_MAX_DURATION_SEC, groupHeadTailSec = BILI_GROUP_HEAD_TAIL_SEGMENT_SEC, ownerHeadTailSec = BILI_OWNER_HEAD_TAIL_SEGMENT_SEC, }) {
    const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
    const needHeadTail = durationSec > fullLimitSec;
    const clipMode = needHeadTail ? (isOwner ? 'head-tail-15m' : 'head-tail-5m') : 'full';
    const segSec = Math.max(1, Number(isOwner ? ownerHeadTailSec : groupHeadTailSec) ||
        (isOwner ? BILI_OWNER_HEAD_TAIL_SEGMENT_SEC : BILI_GROUP_HEAD_TAIL_SEGMENT_SEC));
    const tailStartSec = needHeadTail ? Math.max(segSec, Math.floor(durationSec - segSec)) : 0;
    const rawMaxBytes = isOwner ? BILI_NATIVE_OWNER_RAW_MAX_BYTES : BILI_NATIVE_RAW_DOWNLOAD_MAX_BYTES;
    const resolvedFfmpeg = resolveLiveFfmpeg();
    return {
        durationSec,
        signal,
        bvid,
        aid,
        cid,
        cred,
        wbiImg,
        referer,
        rawMaxBytes,
        needHeadTail,
        resolvedFfmpeg,
        tailStartSec,
        segSec,
        cacheKey,
        clipMode,
        isOwner,
        fullLimitSec,
    };
}
function completeTrack(buffer, maxBytes, expected) {
    return buffer.length <= maxBytes && (!expected || expected === buffer.length) && isValidMp4Buffer(buffer);
}
async function requestProgressive(plan, { requestPlayUrl, fetchSafeBiliBytes }) {
    const { durationSec, bvid, aid, cid, cred, wbiImg, referer, rawMaxBytes } = plan;
    let rawMp4 = null;
    let sourceTag = '';
    let remoteStreamCandidate = '';
    const progressiveQns = durationSec > 600 ? [32, 16, 64] : [64, 32, 16];
    const attempted = new Set();
    for (const qn of progressiveQns) {
        plan.signal.throwIfAborted();
        try {
            const playRes = await requestPlayUrl({
                signal: plan.signal,
                bvid,
                aid,
                cid,
                cred,
                wbiImg,
                referer,
                params: { qn, fnval: 1, fourk: 0, platform: 'html5', high_quality: qn >= 32 ? 1 : 0 },
            });
            if (playRes?.code !== 0 || playRes?.data?.is_preview)
                continue;
            const durlObj = Array.isArray(playRes?.data?.durl) && playRes.data.durl.length === 1 ? playRes.data.durl[0] : null;
            if (!durlObj)
                continue;
            const streamUrls = sortBiliStreamUrls([
                durlObj.url,
                ...(Array.isArray(durlObj.backup_url) ? durlObj.backup_url : []),
            ]);
            remoteStreamCandidate ||= streamUrls.map(sanitizeSafeBiliStreamUrl).find(Boolean) ?? '';
            if (Number(durlObj.size) > rawMaxBytes)
                continue;
            for (const candidateUrl of streamUrls.slice(0, 3)) {
                if (attempted.has(candidateUrl))
                    continue;
                attempted.add(candidateUrl);
                plan.signal.throwIfAborted();
                try {
                    const fetched = await fetchSafeBiliBytes(candidateUrl, {
                        signal: plan.signal,
                        referer,
                        maxBytes: rawMaxBytes + 1,
                        timeoutMs: 60_000,
                    });
                    if (completeTrack(fetched.buffer, rawMaxBytes, durlObj.size)) {
                        rawMp4 = fetched.buffer;
                        sourceTag = `progressive-qn${qn}`;
                        break;
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bili-client:fallback:downloadBiliNativeVideo.fetchSafeBiliBytes', cause);
                }
            }
            if (rawMp4)
                break;
        }
        catch (cause) {
            fallbackChannel.publish('bili-client:fallback:downloadBiliNativeVideo.requestPlayUrl', cause);
        }
    }
    return { rawMp4, sourceTag, remoteStreamCandidate };
}
async function requestDash(plan, { requestPlayUrl, fetchSafeBiliBytes }) {
    const { bvid, aid, cid, cred, wbiImg, referer, durationSec, rawMaxBytes, resolvedFfmpeg } = plan;
    let rawMp4 = null;
    let sourceTag = '';
    let tmpDir = '';
    try {
        const dashRes = await requestPlayUrl({
            signal: plan.signal,
            bvid,
            aid,
            cid,
            cred,
            wbiImg,
            referer,
            params: { qn: durationSec > 600 ? 32 : 64, fnval: 16, fourk: 0 },
        });
        const dash = dashRes?.code === 0 && !dashRes?.data?.is_preview ? dashRes?.data?.dash : null;
        const videos = Array.isArray(dash?.video) ? dash.video : [];
        const audios = Array.isArray(dash?.audio) ? dash.audio : [];
        const estBytes = (t) => Number(t?.size) || Math.round(((Number(t?.bandwidth) || 0) * Math.max(10, durationSec || 60)) / 8);
        const maxH = durationSec > 600 ? 480 : 720;
        const targetH = durationSec > 600 ? 480 : 720;
        const videoTrackCap = Math.max(45 * 1024 * 1024, rawMaxBytes - 20 * 1024 * 1024);
        const pickVideo = videos
            .filter((v) => (!v.height || Number(v.height) <= maxH) && estBytes(v) <= videoTrackCap)
            .sort((a, b) => {
            const aAvc = /^avc/i.test(String(a.codecs || '')) ? 0 : 1;
            const bAvc = /^avc/i.test(String(b.codecs || '')) ? 0 : 1;
            if (aAvc !== bAvc)
                return aAvc - bAvc;
            return (Math.abs((Number(a.height) || 0) - targetH) - Math.abs((Number(b.height) || 0) - targetH) ||
                estBytes(a) - estBytes(b));
        })[0] || videos.sort((a, b) => estBytes(a) - estBytes(b))[0];
        const pickAudio = audios
            .filter((a) => estBytes(a) <= 20 * 1024 * 1024)
            .sort((a, b) => (Number(a.bandwidth) || 0) - (Number(b.bandwidth) || 0))[0] || null;
        const downloadTrack = async (track, maxBytes) => {
            if (!track)
                return null;
            const urls = sortBiliStreamUrls([
                track.baseUrl || track.base_url || track.url,
                ...(Array.isArray(track.backupUrl) ? track.backupUrl : []),
                ...(Array.isArray(track.backup_url) ? track.backup_url : []),
            ]);
            for (const u of urls.slice(0, 3)) {
                try {
                    plan.signal.throwIfAborted();
                    const fetched = await fetchSafeBiliBytes(u, {
                        signal: plan.signal,
                        referer,
                        maxBytes: maxBytes + 1,
                        timeoutMs: 60_000,
                    });
                    if (completeTrack(fetched.buffer, maxBytes, track.size)) {
                        return fetched.buffer;
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bili-client:fallback:downloadTrack.fetchSafeBiliBytes', cause);
                }
            }
            return null;
        };
        if (pickVideo) {
            const [vBuf, aBuf] = await Promise.all([
                downloadTrack(pickVideo, videoTrackCap),
                pickAudio ? downloadTrack(pickAudio, 20 * 1024 * 1024) : Promise.resolve(null),
            ]);
            if (vBuf) {
                tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-bili-mux-'));
                const vPath = path.join(tmpDir, 'v.m4s');
                const outPath = path.join(tmpDir, 'mux.mp4');
                await fs.promises.writeFile(vPath, vBuf);
                const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', vPath];
                if (aBuf) {
                    const aPath = path.join(tmpDir, 'a.m4s');
                    await fs.promises.writeFile(aPath, aBuf);
                    args.push('-i', aPath);
                }
                args.push('-c', 'copy', '-movflags', '+faststart', outPath);
                await runFfmpegArgs(resolvedFfmpeg, args, 45_000, plan.signal);
                if (await fs.promises.access(outPath).then(() => true, () => false)) {
                    const muxBuf = await fs.promises.readFile(outPath);
                    if (isValidMp4Buffer(muxBuf)) {
                        rawMp4 = muxBuf;
                        sourceTag = aBuf ? 'dash-mux' : 'dash-video-only';
                    }
                }
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('bili-client:write:downloadBiliNativeVideo.writeFileSync', cause);
    }
    finally {
        await cleanupVideoWorkspace(tmpDir);
    }
    return { rawMp4, sourceTag };
}
async function transcodeNative(rawMp4, plan) {
    const { needHeadTail, resolvedFfmpeg, tailStartSec, segSec, clipMode, isOwner, durationSec } = plan;
    let finalBuf = rawMp4;
    let transcoded = false;
    if (needHeadTail) {
        let tmpDir = '';
        try {
            tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-bili-ht-'));
            const inPath = path.join(tmpDir, 'in.mp4');
            const outPath = path.join(tmpDir, 'head_tail.mp4');
            await fs.promises.writeFile(inPath, finalBuf);
            const ht = await encodeHeadTailClip({
                signal: plan.signal,
                ffmpegBin: resolvedFfmpeg,
                inputSpec: inPath,
                tailStartSec,
                segmentSec: segSec,
                outPath,
            });
            if (!ht.ok || !ht.buffer) {
                return {
                    ok: false,
                    clipMode,
                    reason: `超长视频头尾各 ${isOwner ? '15' : '5'} 分钟拼接失败，已自动降级为字幕/热评/画面预览模式`,
                };
            }
            finalBuf = ht.buffer;
            transcoded = true;
        }
        catch (err) {
            return {
                ok: false,
                clipMode,
                reason: `头尾截取拼接失败：${err instanceof Error ? err.message : err}`,
            };
        }
        finally {
            await cleanupVideoWorkspace(tmpDir);
        }
    }
    else if (finalBuf.length > BILI_NATIVE_TARGET_MAX_BYTES) {
        if (!resolvedFfmpeg) {
            return {
                ok: false,
                clipMode,
                reason: `视频体积 (${Math.round(finalBuf.length / 1024 / 1024)}MB) 超过原生直看上限 (${Math.round(BILI_NATIVE_TARGET_MAX_BYTES / 1024 / 1024)}MB) 且未检测到 ffmpeg 压缩`,
            };
        }
        let tmpDir = '';
        try {
            tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-bili-cmp-'));
            const inPath = path.join(tmpDir, 'in.mp4');
            const outPath = path.join(tmpDir, 'out.mp4');
            await fs.promises.writeFile(inPath, finalBuf);
            const passes = durationSec > 900
                ? [
                    { height: 360, fps: 6, crf: 32, audioBr: '40k' },
                    { height: 360, fps: 4, crf: 35, audioBr: '32k' },
                    { height: 270, fps: 3, crf: 37, audioBr: '24k' },
                ]
                : [
                    { height: 480, fps: 8, crf: 30, audioBr: '48k' },
                    { height: 360, fps: 6, crf: 34, audioBr: '40k' },
                    { height: 270, fps: 4, crf: 37, audioBr: '24k' },
                ];
            let compressed = null;
            for (const p of passes) {
                await runFfmpegArgs(resolvedFfmpeg, [
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-y',
                    '-i',
                    inPath,
                    '-vf',
                    `scale=-2:'min(${p.height},ih)',fps=${p.fps}`,
                    '-c:v',
                    'libx264',
                    '-preset',
                    'veryfast',
                    '-crf',
                    String(p.crf),
                    ...nativeVideoBudget(durationSec, p.audioBr),
                    '-pix_fmt',
                    'yuv420p',
                    '-c:a',
                    'aac',
                    '-ac',
                    '1',
                    '-b:a',
                    p.audioBr,
                    '-movflags',
                    '+faststart',
                    outPath,
                ], 120_000, plan.signal);
                if (await fs.promises.access(outPath).then(() => true, () => false)) {
                    const cmpBuf = await fs.promises.readFile(outPath);
                    if (isValidMp4Buffer(cmpBuf) && cmpBuf.length <= BILI_NATIVE_TARGET_MAX_BYTES) {
                        compressed = cmpBuf;
                        break;
                    }
                }
            }
            if (!compressed) {
                return {
                    ok: false,
                    clipMode,
                    reason: '视频压缩后仍超出 14MB 体积上限，已自动降级为字幕/热评/画面预览模式',
                };
            }
            finalBuf = compressed;
            transcoded = true;
        }
        catch (err) {
            return {
                ok: false,
                clipMode,
                reason: `本地视频压缩失败：${err instanceof Error ? err.message : err}`,
            };
        }
        finally {
            await cleanupVideoWorkspace(tmpDir);
        }
    }
    return { ok: true, finalBuf, transcoded };
}
export function createNativeDownloader(services) {
    const { resolveLiveFfmpeg, mediaCacheDir } = services;
    return async function downloadBiliNativeVideo(options) {
        const plan = planDownload(resolveLiveFfmpeg, options);
        const { needHeadTail, resolvedFfmpeg, clipMode, durationSec, isOwner, referer, tailStartSec, segSec, cacheKey, fullLimitSec, } = plan;
        if (needHeadTail && !resolvedFfmpeg) {
            return {
                ok: false,
                clipMode,
                reason: `视频时长 ${formatSec(durationSec)} 超过${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，需 FFmpeg 截取头尾各 ${isOwner ? '15' : '5'} 分钟，但未检测到 ffmpeg`,
            };
        }
        const progressive = await requestProgressive(plan, services);
        plan.signal.throwIfAborted();
        const { remoteStreamCandidate } = progressive;
        let { rawMp4, sourceTag } = progressive;
        if (!rawMp4 && needHeadTail && resolvedFfmpeg && remoteStreamCandidate) {
            let tmpDir = '';
            try {
                tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-bili-ht-'));
                const outPath = path.join(tmpDir, 'head_tail.mp4');
                const httpHeaders = `Referer: ${referer}\r\nUser-Agent: ${DEFAULT_UA}\r\n`;
                const ht = await encodeHeadTailClip({
                    signal: plan.signal,
                    ffmpegBin: resolvedFfmpeg,
                    inputSpec: remoteStreamCandidate,
                    httpHeaders,
                    tailStartSec,
                    segmentSec: segSec,
                    outPath,
                });
                plan.signal.throwIfAborted();
                if (ht.ok && ht.buffer) {
                    const filePath = path.resolve(mediaCacheDir(), buildBiliCacheFileName(cacheKey, clipMode));
                    atomicWriteBinaryFile(filePath, ht.buffer);
                    return {
                        ok: true,
                        filePath,
                        mimeType: 'video/mp4',
                        bytes: ht.buffer.length,
                        transcoded: true,
                        source: isOwner ? 'remote-head-tail-15m' : 'remote-head-tail-5m',
                        clipMode,
                        fullLimitSec,
                        headSec: segSec,
                        tailStartSec,
                        tailSec: Math.min(segSec, Math.max(0, durationSec - tailStartSec)),
                    };
                }
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:write:downloadBiliNativeVideo.atomicWriteBinaryFile', cause);
            }
            finally {
                await cleanupVideoWorkspace(tmpDir);
            }
        }
        plan.signal.throwIfAborted();
        if (!rawMp4 && resolvedFfmpeg) {
            ({ rawMp4, sourceTag } = await requestDash(plan, services));
        }
        plan.signal.throwIfAborted();
        if (!rawMp4) {
            return {
                ok: false,
                clipMode,
                reason: '未能拉取可播放的 B 站视频流（可能是大会员/版权受限或节点超时）',
            };
        }
        const output = await transcodeNative(rawMp4, plan);
        plan.signal.throwIfAborted();
        if (!output.ok)
            return output;
        const { finalBuf, transcoded } = output;
        const filePath = path.resolve(mediaCacheDir(), buildBiliCacheFileName(cacheKey, clipMode));
        atomicWriteBinaryFile(filePath, finalBuf);
        return {
            ok: true,
            filePath,
            mimeType: 'video/mp4',
            bytes: finalBuf.length,
            transcoded,
            source: sourceTag,
            clipMode,
            fullLimitSec,
            ...(needHeadTail
                ? {
                    headSec: segSec,
                    tailStartSec,
                    tailSec: Math.min(segSec, Math.max(0, durationSec - tailStartSec)),
                }
                : {}),
        };
    };
}
