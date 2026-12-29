import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { resolveFfmpeg } from './voice-core.js';
import { NATIVE_VIDEO_DEFAULTS, LOCAL_VIDEO_POLICY_DEFAULTS, NATIVE_AUDIO_DEFAULTS, detectVideoFormat, detectAudioFormat, mediaFileStat, pruneBarrier, pruneBeforePrepare, pruneMediaCache, localVideoClipModeRank, computeDynamicVideoRateCap, probeVideoDurationSec, encodeHeadTailVideoClip, runFfmpegAsync, } from './v5/media-codec.js';
import { loadAndPruneLocalVideoCache, lookupLocalVideoCacheByMessage, saveLocalVideoWatchNote, } from './v5/video-cache.js';
import { prepareLocalVideoWithCache } from './v5/local-video.js';
/**
 * 原生音视频媒体处理与受控缓存模块 (src/native-media.js)
 *
 * 为 Antigravity 客户端 `read_file` 原生看视频 / 听音频提供安全可控的本地介质准备：
 * - 魔数校验 + 固定内容哈希命名 (`vid_<sha1_16>.mp4` / `aud_<sha1_16>.mp3`)；
 * - 硬性时长 / 分辨率 / 帧率 / 体积压缩护栏（依赖 `resolveFfmpeg()`，无 ffmpeg 时对合规直传容器放行）；
 * - 可选 3×3 九宫格雪碧图提取（供 `mode="grid"` 或无原生视频能力的 CLI 场景降级）；
 * - 定期自动裁剪过期与超配额缓存文件，防止磁盘膨胀。
 */
export { NATIVE_VIDEO_DEFAULTS, LOCAL_VIDEO_POLICY_DEFAULTS, NATIVE_AUDIO_DEFAULTS, detectVideoFormat, detectAudioFormat, pruneMediaCache, localVideoClipModeRank, computeDynamicVideoRateCap, probeVideoDurationSec, encodeHeadTailVideoClip, loadAndPruneLocalVideoCache, lookupLocalVideoCacheByMessage, saveLocalVideoWatchNote, prepareLocalVideoWithCache, };
async function publishMedia(file, buffer) {
    const temp = file + '.' + randomUUID() + '.tmp';
    const fd = await fs.promises.open(temp, 'wx', 0o600);
    try {
        try {
            await fd.writeFile(buffer);
        }
        finally {
            await fd.close();
        }
        // A concurrent directory sweep must finish before the new file becomes visible.
        await pruneBarrier(file);
        if ((await mediaFileStat(file))?.isSymbolicLink())
            throw new Error('拒绝写入符号链接路径');
        await fs.promises.rename(temp, file);
    }
    catch (cause) {
        await fs.promises.rm(temp, { force: true }).catch(error => fallbackChannel.publish('native-media:cleanup:publishMedia', error));
        throw cause;
    }
}
async function findCachedVideo(cachedMp4, cachedDirect, detectedExt, maxBytes) {
    {
        const st = await mediaFileStat(cachedMp4);
        if (st?.isFile() && st.size > 0 && st.size <= maxBytes) {
            return {
                ok: true,
                filePath: cachedMp4,
                mimeType: 'video/mp4',
                bytes: st.size,
                fromCache: true,
                transcoded: true,
            };
        }
    }
    {
        const st = await mediaFileStat(cachedDirect);
        if (st?.isFile() && st.size > 0 && st.size <= maxBytes) {
            const cachedMime = detectedExt === '.webm' ? 'video/webm' : detectedExt === '.mov' ? 'video/quicktime' : 'video/mp4';
            return {
                ok: true,
                filePath: cachedDirect,
                mimeType: cachedMime,
                bytes: st.size,
                fromCache: true,
                transcoded: false,
            };
        }
    }
    return null;
}
/**
 * 准备可直接供 Antigravity `read_file` 原生观看的视频文件。
 */
export async function prepareNativeVideoFile({ buffer, cacheDir, maxSeconds = NATIVE_VIDEO_DEFAULTS.maxSeconds, maxBytes = NATIVE_VIDEO_DEFAULTS.maxBytes, maxHeight = NATIVE_VIDEO_DEFAULTS.maxHeight, fps = NATIVE_VIDEO_DEFAULTS.fps, ffmpegPath = '', } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return { ok: false, error: '视频内容为空' };
    }
    const detectedExt = detectVideoFormat(buffer);
    if (!detectedExt) {
        return { ok: false, error: '不支持的视频容器格式（未命中 MP4/MOV/WebM/AVI 魔数）' };
    }
    if (!cacheDir)
        return { ok: false, error: '未指定受控缓存目录 cacheDir' };
    await pruneBeforePrepare(cacheDir);
    const hash = createHash('sha1').update(buffer).digest('hex').slice(0, 16);
    const directCacheExt = detectedExt === '.webm' || detectedExt === '.mov' ? detectedExt : '.mp4';
    const cachedMp4 = path.resolve(cacheDir, `vid_${hash}.mp4`);
    const cachedDirect = path.resolve(cacheDir, `vid_${hash}${directCacheExt}`);
    const hit = await findCachedVideo(cachedMp4, cachedDirect, detectedExt, maxBytes);
    if (hit)
        return hit;
    const ff = ffmpegPath || resolveFfmpeg();
    if (ff) {
        const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-nvid-'));
        const inFile = path.join(tmpDir, `in${detectedExt}`);
        const outFile = path.join(tmpDir, 'out.mp4');
        try {
            await fs.promises.writeFile(inFile, buffer);
            const runPass = (h, targetFps, crf) => runFfmpegAsync(ff, [
                '-y',
                '-v',
                'error',
                '-t',
                String(maxSeconds),
                '-i',
                inFile,
                '-vf',
                `scale=-2:'min(${h},ih)',fps=${targetFps}`,
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-crf',
                String(crf),
                '-pix_fmt',
                'yuv420p',
                '-c:a',
                'aac',
                '-ac',
                '1',
                '-b:a',
                '48k',
                '-movflags',
                '+faststart',
                outFile,
            ], NATIVE_VIDEO_DEFAULTS.timeoutMs);
            let res = await runPass(maxHeight, fps, 30);
            if (res.status === 0 && await mediaFileStat(outFile)) {
                let outStat = await fs.promises.stat(outFile);
                if (outStat.size > maxBytes) {
                    res = await runPass(360, 4, 34);
                    if (res.status === 0 && await mediaFileStat(outFile)) {
                        outStat = await fs.promises.stat(outFile);
                    }
                }
                if (outStat.size > 0 && outStat.size <= maxBytes) {
                    await publishMedia(cachedMp4, await fs.promises.readFile(outFile));
                    return {
                        ok: true,
                        filePath: cachedMp4,
                        mimeType: 'video/mp4',
                        bytes: outStat.size,
                        fromCache: false,
                        transcoded: true,
                        maxSecondsApplied: maxSeconds,
                    };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('native-media:write:prepareNativeVideoFile.writeFileSync', cause);
        }
        finally {
            try {
                await fs.promises.rm(tmpDir, { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:prepareNativeVideoFile.rmSync', cause);
            }
        }
    }
    // 无 ffmpeg 或转码未能缩到更小时：若原视频是浏览器原生支持的 mp4/webm/mov 且体积达标，直接落盘复用
    if ((detectedExt === '.mp4' || detectedExt === '.webm' || detectedExt === '.mov') &&
        buffer.length <= maxBytes) {
        await publishMedia(cachedDirect, buffer);
        return {
            ok: true,
            filePath: cachedDirect,
            mimeType: detectedExt === '.webm' ? 'video/webm' : detectedExt === '.mov' ? 'video/quicktime' : 'video/mp4',
            bytes: buffer.length,
            fromCache: false,
            transcoded: false,
        };
    }
    return {
        ok: false,
        error: `视频体积 (${Math.round(buffer.length / 1024)}KB) 超过原生上限 (${Math.round(maxBytes / 1024)}KB) 且未能压缩成功，可尝试 mode="grid" 抽取九宫格画面`,
    };
}
/**
 * 兜底/九宫格模式：从视频抽取 9 帧拼成 3×3 JPEG 雪碧图。
 */
export async function extractVideoStoryboardGrid({ buffer, ffmpegPath = '', tileWidth = 320, signal = null, deadlineMs = 0, }) {
    if (signal?.aborted)
        return { ok: false, aborted: true, error: '客户端连接已断开，已中止九宫格抽帧' };
    const ff = ffmpegPath || resolveFfmpeg();
    if (!ff)
        return { ok: false, error: '未检测到 ffmpeg，无法抽取视频九宫格画面' };
    const remMs = deadlineMs > 0 ? deadlineMs - Date.now() : Infinity;
    if (remMs < 1200)
        return { ok: false, budgetExhausted: true, error: '剩余响应时间预算不足，已跳过九宫格抽帧' };
    const gridTimeoutMs = Number.isFinite(remMs)
        ? Math.max(1500, Math.min(NATIVE_VIDEO_DEFAULTS.timeoutMs, remMs - 300))
        : NATIVE_VIDEO_DEFAULTS.timeoutMs;
    const ext = detectVideoFormat(buffer) || '.mp4';
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-grid-'));
    const inFile = path.join(tmpDir, `in${ext}`);
    const outFile = path.join(tmpDir, 'grid.jpg');
    try {
        await fs.promises.writeFile(inFile, buffer);
        const res = await runFfmpegAsync(ff, [
            '-y',
            '-v',
            'error',
            '-i',
            inFile,
            '-frames:v',
            '1',
            '-vf',
            `fps=1/3,scale=${tileWidth}:-1,tile=3x3:padding=2:color=black`,
            '-q:v',
            '4',
            outFile,
        ], gridTimeoutMs, { signal });
        if (res.aborted)
            return { ok: false, aborted: true, error: '客户端连接已断开，已中止九宫格抽帧' };
        if (res.status === 0 && await mediaFileStat(outFile)) {
            const outBuf = await fs.promises.readFile(outFile);
            if (outBuf.length > 0) {
                return {
                    ok: true,
                    mimeType: 'image/jpeg',
                    data: outBuf.toString('base64'),
                    bytes: outBuf.length,
                };
            }
        }
        return { ok: false, error: 'ffmpeg 抽帧九宫格失败' };
    }
    catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    finally {
        try {
            await fs.promises.rm(tmpDir, { recursive: true, force: true });
        }
        catch (cause) {
            fallbackChannel.publish('native-media:cleanup:extractVideoStoryboardGrid.rmSync', cause);
        }
    }
}
async function findCachedAudio(cachedMp3, cachedDirect, directExt, maxBytes, cleanStartSec, effectiveMaxSec) {
    {
        const st = await mediaFileStat(cachedMp3);
        if (st?.isFile() && st.size > 0 && st.size <= maxBytes) {
            return {
                ok: true,
                filePath: cachedMp3,
                mimeType: 'audio/mpeg',
                bytes: st.size,
                fromCache: true,
                transcoded: true,
                startSecApplied: cleanStartSec,
                maxSecondsApplied: effectiveMaxSec,
            };
        }
    }
    if (cachedDirect) {
        const st = await mediaFileStat(cachedDirect);
        if (st?.isFile() && st.size > 0 && st.size <= maxBytes) {
            return {
                ok: true,
                filePath: cachedDirect,
                mimeType: `audio/${directExt.slice(1)}`,
                bytes: st.size,
                fromCache: true,
                transcoded: false,
            };
        }
    }
    return null;
}
/**
 * 准备可直接供 Antigravity `read_file` 原生收听的音频文件。
 */
export async function prepareNativeAudioFile({ buffer, cacheDir, startSec = 0, maxSeconds = NATIVE_AUDIO_DEFAULTS.maxSeconds, maxBytes = NATIVE_AUDIO_DEFAULTS.maxBytes, ffmpegPath = '', } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return { ok: false, error: '音频内容为空' };
    }
    const detectedExt = detectAudioFormat(buffer);
    if (!detectedExt) {
        return { ok: false, error: '不支持的音频容器格式（未命中 MP3/WAV/OGG/FLAC/M4A/AMR/SILK 魔数）' };
    }
    if (!cacheDir)
        return { ok: false, error: '未指定受控缓存目录 cacheDir' };
    const parsedStartSec = Number(startSec);
    await pruneBeforePrepare(cacheDir);
    const cleanStartSec = Number.isFinite(parsedStartSec) && parsedStartSec > 0
        ? Math.min(3600, Math.round(parsedStartSec * 10) / 10)
        : 0;
    const parsedMaxSec = Number(maxSeconds);
    const isUnlimitedDuration = !Number.isFinite(parsedMaxSec) || parsedMaxSec <= 0;
    const effectiveMaxSec = isUnlimitedDuration ? 0 : Math.round(parsedMaxSec);
    const hash = createHash('sha1').update(buffer).digest('hex').slice(0, 16);
    const clipSuffix = cleanStartSec > 0 || effectiveMaxSec !== NATIVE_AUDIO_DEFAULTS.maxSeconds
        ? `_s${Math.round(cleanStartSec)}_t${effectiveMaxSec}`
        : '';
    const cachedMp3 = path.resolve(cacheDir, `aud_${hash}${clipSuffix}.mp3`);
    const directExt = ['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(detectedExt) ? detectedExt : '';
    const cachedDirect = directExt &&
        cleanStartSec === 0 &&
        (isUnlimitedDuration || effectiveMaxSec === NATIVE_AUDIO_DEFAULTS.maxSeconds)
        ? path.resolve(cacheDir, `aud_${hash}${directExt}`)
        : '';
    const hit = await findCachedAudio(cachedMp3, cachedDirect, directExt, maxBytes, cleanStartSec, effectiveMaxSec);
    if (hit)
        return hit;
    const ff = ffmpegPath || resolveFfmpeg();
    if (ff && detectedExt !== '.silk') {
        const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-naud-'));
        const inFile = path.join(tmpDir, `in${detectedExt}`);
        const outFile = path.join(tmpDir, 'out.mp3');
        try {
            await fs.promises.writeFile(inFile, buffer);
            let appliedStart = cleanStartSec;
            const buildFfmpegArgs = (seekSec) => [
                '-y',
                '-v',
                'error',
                ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
                ...(effectiveMaxSec > 0 ? ['-t', String(effectiveMaxSec)] : []),
                '-i',
                inFile,
                '-vn',
                '-ac',
                '1',
                '-ar',
                '22050',
                '-b:a',
                '64k',
                outFile,
            ];
            let res = await runFfmpegAsync(ff, buildFfmpegArgs(appliedStart), NATIVE_AUDIO_DEFAULTS.timeoutMs);
            const validOut = res.status === 0 && ((await mediaFileStat(outFile))?.size ?? 0) >= 1024;
            // 若音源是 30 秒试听片段而 startSec 超出总长，自动回退到从 0 秒截取
            if (!validOut && appliedStart > 0) {
                try {
                    await fs.promises.rm(outFile, { force: true });
                }
                catch (cause) {
                    fallbackChannel.publish('native-media:cleanup:prepareNativeAudioFile.unlinkSync', cause);
                }
                appliedStart = 0;
                res = await runFfmpegAsync(ff, buildFfmpegArgs(0), NATIVE_AUDIO_DEFAULTS.timeoutMs);
            }
            if (res.status === 0 && await mediaFileStat(outFile)) {
                const outStat = await fs.promises.stat(outFile);
                if (outStat.size > 0 && outStat.size <= maxBytes) {
                    await publishMedia(cachedMp3, await fs.promises.readFile(outFile));
                    return {
                        ok: true,
                        filePath: cachedMp3,
                        mimeType: 'audio/mpeg',
                        bytes: outStat.size,
                        fromCache: false,
                        transcoded: true,
                        startSecApplied: appliedStart,
                        maxSecondsApplied: effectiveMaxSec,
                    };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('native-media:write:prepareNativeAudioFile.writeFileSync', cause);
        }
        finally {
            try {
                await fs.promises.rm(tmpDir, { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:prepareNativeAudioFile.rmSync', cause);
            }
        }
    }
    if (cachedDirect && buffer.length <= maxBytes) {
        await publishMedia(cachedDirect, buffer);
        const mimeMap = {
            '.mp3': 'audio/mpeg',
            '.wav': 'audio/wav',
            '.ogg': 'audio/ogg',
            '.m4a': 'audio/mp4',
            '.aac': 'audio/aac',
        };
        return {
            ok: true,
            filePath: cachedDirect,
            mimeType: mimeMap[directExt] || 'audio/mpeg',
            bytes: buffer.length,
            fromCache: false,
            transcoded: false,
        };
    }
    return {
        ok: false,
        error: detectedExt === '.silk'
            ? 'QQ 返回了未解码 SILK 语音流，请在 OneBot 网关（NapCat/OpenQQ）开启 mp3 转码返回，或参考上方转写文本'
            : `音频体积 (${Math.round(buffer.length / 1024)}KB) 超过原生上限 (${Math.round(maxBytes / 1024)}KB) 且未能转码为 MP3`,
    };
}
