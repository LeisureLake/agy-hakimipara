import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolveFfmpeg } from '../voice-core.js';
import { LOCAL_VIDEO_POLICY_DEFAULTS, detectVideoFormat, computeDynamicVideoRateCap, probeVideoDurationSec, encodeHeadTailVideoClip, LOCAL_VIDEO_FILE_RE, runFfmpegAsync, formatDurationText, } from './media-codec.js';
import { loadAndPruneLocalVideoCache, atomicWriteBuffer, buildMessageRefKey, buildLocalVideoCacheFileName, mergeAndSaveLocalVideoCache, evaluateCachedEntryHit, } from './video-cache.js';
function createRefLinker(refKey, contentHash) {
    const linkMessageRefOn = (targetCache) => {
        if (!refKey || !targetCache)
            return;
        const prevRefs = Array.isArray(targetCache.messageIndex[refKey]) ? targetCache.messageIndex[refKey] : [];
        if (!prevRefs.includes(contentHash)) {
            targetCache.messageIndex[refKey] = [...prevRefs, contentHash];
        }
        const entry = targetCache.entries[contentHash];
        if (entry) {
            entry.messageRefs = [
                ...new Set([...(Array.isArray(entry.messageRefs) ? entry.messageRefs : []), refKey]),
            ].slice(-20);
        }
    };
    return linkMessageRefOn;
}
function lookupJob(job) {
    const { existing, contentHash, isOwner, forceRewatch, sessionKey, messageId, ownerFullMaxSec, groupFullMaxSec, targetMaxBytes, noteTtlMs, fileTtlMs, nowMs, linkMessageRefOn, refKey, resolvedStateDir, } = job; // 先检查内容哈希缓存（跨消息/跨群转发同一个视频也能秒命中 3 天笔记去重或 1 天重看复用）
    if (existing) {
        const hit = evaluateCachedEntryHit({
            entry: existing,
            videoKey: contentHash,
            isOwner,
            forceRewatch,
            sessionKey,
            messageId,
            groupFullMaxSec,
            ownerFullMaxSec,
            targetMaxBytes,
            noteTtlMs,
            nowMs,
            cacheObj: null,
            stateDir: '',
        });
        if (hit) {
            if (refKey || hit.rewatching) {
                mergeAndSaveLocalVideoCache(resolvedStateDir, { noteTtlMs, fileTtlMs, nowMs }, (fresh) => {
                    const cur = fresh.entries[contentHash];
                    if (cur && hit.rewatching) {
                        const nextNoteExp = nowMs + noteTtlMs;
                        cur.watchCount = Math.max(Number(cur.watchCount) || 1, Number(hit.watchCount) || 1);
                        cur.lastWatchedAt = nowMs;
                        cur.noteExpiresAt = nextNoteExp;
                        cur.expiresAt = nextNoteExp;
                        if (sessionKey) {
                            cur.watchedBySessions = { ...(cur.watchedBySessions || {}), [String(sessionKey)]: nowMs };
                        }
                    }
                    linkMessageRefOn(fresh);
                });
            }
            return hit;
        }
    }
    return null;
}
/**
 * 本地视频全功能管线（与 B 站视频能力完全一致）：
 * - 群友 10 分钟内完整直看 / 超长自动拼接头尾各 5 分钟；
 * - 主人 30 分钟内完整直看 / 超长自动拼接头尾各 15 分钟（支持从群友头尾版自动升级）；
 * - 完整模式原片 ≤14MB 零转码直存，>14MB 保留完整时长平滑压制至 ≤14MB；
 * - 1 天本地视频文件缓存 + 3 天看片笔记与去重记录缓存（按内容哈希跨消息去重）。
 */
export async function prepareLocalVideoWithCache({ buffer, sourceFilePath = '', stateDir, cacheDir = '', sessionKey = '', messageId = '', isOwner = false, forceRewatch = false, durationSec: explicitDurationSec = 0, ffmpegPath = '', nowMs = Date.now(), noteTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.watchNoteTtlMs, fileTtlMs = LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, groupFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.groupFullMaxSec, ownerFullMaxSec = LOCAL_VIDEO_POLICY_DEFAULTS.ownerFullMaxSec, groupHeadTailSec = LOCAL_VIDEO_POLICY_DEFAULTS.groupHeadTailSec, ownerHeadTailSec = LOCAL_VIDEO_POLICY_DEFAULTS.ownerHeadTailSec, targetMaxBytes = LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes, signal = null, deadlineMs = 0, minTranscodeBudgetMs = 15_000, } = {}) {
    if (signal?.aborted) {
        return { ok: false, aborted: true, error: '客户端连接已断开，已中止视频处理' };
    }
    const cleanSourcePath = typeof sourceFilePath === 'string' && sourceFilePath.trim() ? path.resolve(sourceFilePath.trim()) : '';
    let videoBuf = Buffer.isBuffer(buffer) && buffer.length > 0 ? buffer : null;
    if (!videoBuf && cleanSourcePath) {
        try {
            videoBuf = await fs.promises.readFile(cleanSourcePath);
        }
        catch (err) {
            return {
                ok: false,
                error: `读取视频源文件失败：${err instanceof Error ? err.message : String(err)}`,
            };
        }
        if (signal?.aborted) {
            return { ok: false, aborted: true, error: '客户端连接已断开，已中止视频处理' };
        }
    }
    if (!Buffer.isBuffer(videoBuf) || videoBuf.length === 0) {
        return { ok: false, error: '视频内容为空' };
    }
    const detectedExt = detectVideoFormat(videoBuf);
    if (!detectedExt) {
        return { ok: false, error: '不支持的视频容器格式（未命中 MP4/MOV/WebM/AVI 魔数）' };
    }
    const resolvedStateDir = stateDir || (cacheDir ? path.dirname(cacheDir) : '');
    const resolvedCacheDir = cacheDir || (resolvedStateDir ? path.join(resolvedStateDir, 'media-cache') : '');
    if (!resolvedStateDir || !resolvedCacheDir) {
        return { ok: false, error: '未指定受控缓存目录 stateDir / cacheDir' };
    }
    await fs.promises.mkdir(resolvedCacheDir, { recursive: true });
    const cacheObj = loadAndPruneLocalVideoCache({
        stateDir: resolvedStateDir,
        noteTtlMs,
        fileTtlMs,
        nowMs,
    });
    const contentHash = createHash('sha1').update(videoBuf).digest('hex').slice(0, 16);
    const refKey = buildMessageRefKey(sessionKey, messageId);
    const existing = cacheObj.entries[contentHash] || null;
    const linkMessageRefOn = createRefLinker(refKey, contentHash);
    const job = {
        deadlineMs,
        minTranscodeBudgetMs,
        ffmpegPath,
        explicitDurationSec,
        existing,
        cleanSourcePath,
        detectedExt,
        videoBuf,
        targetMaxBytes,
        signal,
        isOwner,
        ownerFullMaxSec,
        groupFullMaxSec,
        ownerHeadTailSec,
        groupHeadTailSec,
        resolvedCacheDir,
        contentHash,
        nowMs,
        noteTtlMs,
        fileTtlMs,
        resolvedStateDir,
        sessionKey,
        messageId,
        refKey,
        linkMessageRefOn,
        forceRewatch,
    };
    const previous = lookupJob(job);
    if (previous)
        return previous;
    return prepareVideo(job);
}
async function prepareVideo(job) {
    const { deadlineMs, minTranscodeBudgetMs, ffmpegPath, explicitDurationSec, existing, cleanSourcePath, detectedExt, videoBuf, targetMaxBytes, signal, isOwner, ownerFullMaxSec, groupFullMaxSec, ownerHeadTailSec, groupHeadTailSec, } = job;
    const remainingBudgetMs = () => (deadlineMs > 0 ? deadlineMs - Date.now() : Infinity);
    const effectiveMinTranscodeMs = Math.max(2_000, Number(minTranscodeBudgetMs) || 15_000);
    const ff = ffmpegPath || resolveFfmpeg();
    let durationSec = Number(explicitDurationSec) > 0
        ? Math.round(Number(explicitDurationSec))
        : Number(existing?.durationSec) || 0;
    let tmpDir = '';
    let tmpInFile = '';
    const canReuseSourceInput = Boolean(cleanSourcePath && await fs.promises.access(cleanSourcePath).then(() => true, () => false));
    const ensureTmpDir = async () => {
        if (!tmpDir) {
            tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hakimi-lvid-'));
        }
        return tmpDir;
    };
    const ensureTmpInput = async () => {
        if (canReuseSourceInput)
            return cleanSourcePath;
        const dir = await ensureTmpDir();
        if (!tmpInFile) {
            tmpInFile = path.join(dir, `in${detectedExt}`);
            await fs.promises.writeFile(tmpInFile, videoBuf);
        }
        return tmpInFile;
    };
    try {
        const isZeroTranscodeCandidate = (detectedExt === '.mp4' || detectedExt === '.webm' || detectedExt === '.mov') &&
            videoBuf.length <= targetMaxBytes;
        if (!durationSec && ff) {
            if (signal?.aborted)
                return { ok: false, aborted: true, error: '客户端连接已断开，已中止视频处理' };
            if (!isZeroTranscodeCandidate && remainingBudgetMs() < effectiveMinTranscodeMs) {
                return {
                    ok: false,
                    budgetExhausted: true,
                    error: '剩余响应时间预算不足以完成完整视频压制，已提前切换九宫格快览',
                };
            }
            const probeTimeout = Number.isFinite(remainingBudgetMs())
                ? Math.max(1500, Math.min(15_000, remainingBudgetMs() - 2000))
                : 15_000;
            durationSec = await probeVideoDurationSec(await ensureTmpInput(), {
                ffmpegPath: ff,
                timeoutMs: probeTimeout,
                signal,
            });
            if (signal?.aborted)
                return { ok: false, aborted: true, error: '客户端连接已断开，已中止视频处理' };
        }
        const fullLimitSec = isOwner ? ownerFullMaxSec : groupFullMaxSec;
        const needHeadTail = durationSec > fullLimitSec;
        const clipMode = needHeadTail ? (isOwner ? 'head-tail-15m' : 'head-tail-5m') : 'full';
        const segSec = Math.max(1, Number(isOwner ? ownerHeadTailSec : groupHeadTailSec) ||
            (isOwner
                ? LOCAL_VIDEO_POLICY_DEFAULTS.ownerHeadTailSec
                : LOCAL_VIDEO_POLICY_DEFAULTS.groupHeadTailSec));
        const tailStartSec = needHeadTail ? Math.max(segSec, Math.floor(durationSec - segSec)) : 0;
        const plan = { clipMode, durationSec, tailStartSec, segSec, fullLimitSec };
        const transcode = {
            ...plan,
            ff,
            remainingBudgetMs,
            effectiveMinTranscodeMs,
            ensureTmpInput,
            ensureTmpDir,
        };
        if (isZeroTranscodeCandidate && !needHeadTail) {
            // 完整点播模式下体积 <=14MB 且容器原生受支持：零转码直存（与 B 站一致）
            const finalBuf = videoBuf;
            const finalExt = detectedExt;
            const finalMime = detectedExt === '.webm' ? 'video/webm' : detectedExt === '.mov' ? 'video/quicktime' : 'video/mp4';
            const transcoded = false;
            return commitVideo(job, plan, { finalBuf, finalExt, finalMime, transcoded });
        }
        const result = needHeadTail ? await renderEnds(job, transcode) : await renderFull(job, transcode);
        if (!result.output)
            return result;
        return commitVideo(job, plan, result.output);
    }
    finally {
        if (tmpDir) {
            try {
                await fs.promises.rm(tmpDir, { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:prepareLocalVideoWithCache.rmSync', cause);
            }
        }
    }
}
async function renderEnds({ isOwner, signal, targetMaxBytes, deadlineMs }, plan) {
    const { ff, clipMode, durationSec, remainingBudgetMs, effectiveMinTranscodeMs, ensureTmpInput, ensureTmpDir, tailStartSec, segSec, } = plan;
    if (!ff) {
        return {
            ok: false,
            clipMode,
            durationSec,
            error: `视频时长 ${formatDurationText(durationSec)} 超过${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，需 FFmpeg 截取头尾各 ${isOwner ? '15' : '5'} 分钟，但未检测到 ffmpeg`,
        };
    }
    if (signal?.aborted)
        return {
            ok: false,
            aborted: true,
            clipMode,
            durationSec,
            error: '客户端连接已断开，已中止视频压制',
        };
    if (remainingBudgetMs() < effectiveMinTranscodeMs) {
        return {
            ok: false,
            budgetExhausted: true,
            clipMode,
            durationSec,
            error: '剩余响应时间预算不足以完成超长视频头尾压制，已提前切换九宫格快览',
        };
    }
    const inPath = await ensureTmpInput();
    const outPath = path.join(await ensureTmpDir(), 'head_tail.mp4');
    const ht = await encodeHeadTailVideoClip({
        ffmpegPath: ff,
        inputPath: inPath,
        tailStartSec,
        segmentSec: segSec,
        outPath,
        maxBytes: targetMaxBytes,
        signal,
        deadlineMs,
    });
    if (!ht.ok || !ht.buffer) {
        return {
            ok: false,
            clipMode,
            durationSec,
            ...(ht.aborted ? { aborted: true } : {}),
            ...(ht.budgetExhausted ? { budgetExhausted: true } : {}),
            error: ht.aborted
                ? '客户端连接已断开，已中止视频压制'
                : ht.budgetExhausted
                    ? '剩余响应时间预算不足，已提前切换九宫格快览'
                    : `超长视频头尾各 ${isOwner ? '15' : '5'} 分钟拼接失败`,
        };
    }
    return { output: { finalBuf: ht.buffer, finalExt: '.mp4', finalMime: 'video/mp4', transcoded: true } };
}
function videoPasses(durationSec, targetMaxBytes) {
    const baseCap = durationSec > 0 ? computeDynamicVideoRateCap({ targetMaxBytes, durationSec, audioKbps: 40 }) : null;
    const useCompactPasses = durationSec > 900 || (baseCap && baseCap.totalTargetKbps < 140);
    const passes = useCompactPasses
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
    return passes;
}
async function renderFull({ videoBuf, targetMaxBytes, signal }, plan) {
    const { ff, clipMode, durationSec, remainingBudgetMs, effectiveMinTranscodeMs, ensureTmpInput, ensureTmpDir, } = plan; // 完整点播模式下原片 >14MB 或非原生容器（如 AVI）：保留完整时长平滑压制到 <=14MB
    if (!ff) {
        return {
            ok: false,
            clipMode,
            durationSec,
            error: `视频体积 (${Math.round(videoBuf.length / 1024 / 1024)}MB) 超过原生直看上限 (${Math.round(targetMaxBytes / 1024 / 1024)}MB) 且未检测到 ffmpeg 压缩`,
        };
    }
    if (signal?.aborted)
        return {
            ok: false,
            aborted: true,
            clipMode,
            durationSec,
            error: '客户端连接已断开，已中止视频压制',
        };
    if (remainingBudgetMs() < effectiveMinTranscodeMs) {
        return {
            ok: false,
            budgetExhausted: true,
            clipMode,
            durationSec,
            error: '剩余响应时间预算不足以完成完整视频压制，已提前切换九宫格快览',
        };
    }
    const inPath = await ensureTmpInput();
    const outPath = path.join(await ensureTmpDir(), 'out.mp4');
    const passes = videoPasses(durationSec, targetMaxBytes);
    let budgetShort = false;
    for (const p of passes) {
        if (signal?.aborted)
            return {
                ok: false,
                aborted: true,
                clipMode,
                durationSec,
                error: '客户端连接已断开，已中止视频压制',
            };
        const remPassMs = remainingBudgetMs();
        if (remPassMs < Math.min(8_000, effectiveMinTranscodeMs)) {
            budgetShort = true;
            break;
        }
        const passRateCap = durationSec > 0
            ? computeDynamicVideoRateCap({
                targetMaxBytes,
                durationSec,
                audioKbps: parseInt(p.audioBr, 10) || 40,
            })
            : null;
        const passTimeoutMs = Number.isFinite(remPassMs)
            ? Math.max(2000, Math.min(120_000, remPassMs - 2500))
            : 120_000;
        const res = await runFfmpegAsync(ff, [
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
            ...(passRateCap && passRateCap.videoMaxKbps > 0
                ? ['-maxrate', `${passRateCap.videoMaxKbps}k`, '-bufsize', `${passRateCap.bufsizeKbps}k`]
                : []),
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
        ], passTimeoutMs, { signal });
        if (res.aborted)
            return {
                ok: false,
                aborted: true,
                clipMode,
                durationSec,
                error: '客户端连接已断开，已中止视频压制',
            };
        if (res.status === 0) {
            const cmpBuf = await fs.promises.readFile(outPath).catch((error) => {
                if (error.code !== 'ENOENT')
                    throw error;
                return null;
            });
            if (!cmpBuf || !cmpBuf.length || cmpBuf.length > targetMaxBytes)
                continue;
            if (detectVideoFormat(cmpBuf) === '.mp4') {
                return { output: { finalBuf: cmpBuf, finalExt: '.mp4', finalMime: 'video/mp4', transcoded: true } };
            }
        }
    }
    return {
        ok: false,
        clipMode,
        durationSec,
        ...(budgetShort ? { budgetExhausted: true } : {}),
        error: budgetShort
            ? '剩余响应时间预算不足以继续多遍视频压制，已提前切换九宫格快览'
            : `视频压缩后仍超出 ${Math.round(targetMaxBytes / 1024 / 1024)}MB 体积上限，可降级为九宫格模式`,
    };
}
function commitVideo(job, plan, output) {
    const { resolvedCacheDir, contentHash, nowMs, noteTtlMs, fileTtlMs, existing, resolvedStateDir, sessionKey, refKey, linkMessageRefOn, isOwner, forceRewatch, } = job;
    const { clipMode, durationSec, segSec, tailStartSec, fullLimitSec } = plan;
    const { finalBuf, finalExt, finalMime, transcoded } = output;
    const filePath = path.resolve(resolvedCacheDir, buildLocalVideoCacheFileName(contentHash, clipMode, finalExt));
    atomicWriteBuffer(filePath, finalBuf);
    const noteExpiresAt = nowMs + noteTtlMs;
    const fileExpiresAt = nowMs + fileTtlMs;
    let committedWatchNote = String(existing?.watchNote || '');
    let isFreshWatched = false;
    mergeAndSaveLocalVideoCache(resolvedStateDir, { noteTtlMs, fileTtlMs, nowMs }, (freshCache) => {
        const latestPrev = freshCache.entries[contentHash] || existing || null;
        const prevFilePath = latestPrev?.filePath && latestPrev.filePath !== filePath ? latestPrev.filePath : '';
        if (prevFilePath && LOCAL_VIDEO_FILE_RE.test(path.basename(prevFilePath))) {
            try {
                if (fs.existsSync(prevFilePath))
                    fs.unlinkSync(prevFilePath);
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:prepareLocalVideoWithCache.unlinkSync', cause);
            }
        }
        const nextWatchCount = (Number(latestPrev?.watchCount) || 0) + 1;
        isFreshWatched = Boolean(latestPrev &&
            Number(latestPrev.noteExpiresAt || latestPrev.expiresAt) > nowMs &&
            Number(latestPrev.watchCount || 0) >= 1);
        committedWatchNote = String(latestPrev?.watchNote || existing?.watchNote || '');
        freshCache.entries[contentHash] = {
            key: contentHash,
            contentHash,
            clipMode,
            durationSec,
            filePath,
            mimeType: finalMime,
            bytes: finalBuf.length,
            transcoded,
            createdAt: Number(latestPrev?.createdAt || existing?.createdAt) || nowMs,
            fileCreatedAt: nowMs,
            fileExpiresAt,
            lastWatchedAt: nowMs,
            noteExpiresAt,
            expiresAt: noteExpiresAt,
            watchCount: nextWatchCount,
            watchNote: committedWatchNote,
            noteUpdatedAt: Number(latestPrev?.noteUpdatedAt || existing?.noteUpdatedAt) || 0,
            watchedBySessions: {
                ...(existing?.watchedBySessions || {}),
                ...(latestPrev?.watchedBySessions || {}),
                ...(sessionKey ? { [String(sessionKey)]: nowMs } : {}),
            },
            messageRefs: [
                ...new Set([
                    ...(Array.isArray(existing?.messageRefs) ? existing.messageRefs : []),
                    ...(Array.isArray(latestPrev?.messageRefs) ? latestPrev.messageRefs : []),
                    ...(refKey ? [refKey] : []),
                ]),
            ].slice(-20),
        };
        linkMessageRefOn(freshCache);
    });
    const isHeadTail = clipMode === 'head-tail-5m' || clipMode === 'head-tail-15m';
    const segMinLabel = clipMode === 'head-tail-15m' ? '15' : '5';
    const durLabel = durationSec > 0 ? formatDurationText(durationSec) : '未知时长';
    const clipDesc = isHeadTail
        ? `原片 ${durLabel} 超出${isOwner ? '主人 30 分钟' : '群友 10 分钟'}完整点播上限，已自动拼接头 ${segMinLabel} 分钟（00:00–${formatDurationText(segSec)}）与尾 ${segMinLabel} 分钟（${formatDurationText(tailStartSec)}–${durLabel}）`
        : `完整视频${durationSec > 0 ? ` ${durLabel}` : ''}（未裁切）`;
    return {
        ok: true,
        mode: 'native',
        videoKey: contentHash,
        clipMode,
        durationSec,
        fullLimitSec,
        ...(isHeadTail
            ? {
                headSec: segSec,
                tailStartSec,
                tailSec: Math.min(segSec, Math.max(0, durationSec - tailStartSec)),
            }
            : {}),
        filePath,
        mimeType: finalMime,
        bytes: finalBuf.length,
        cached: false,
        fromCache: false,
        fileCached: true,
        alreadyWatched: isFreshWatched,
        ...(isFreshWatched && forceRewatch ? { rewatching: true } : {}),
        transcoded,
        watchNote: committedWatchNote,
        fileExpiresAt: new Date(fileExpiresAt).toISOString(),
        noteExpiresAt: new Date(noteExpiresAt).toISOString(),
        expiresAt: new Date(noteExpiresAt).toISOString(),
        note: `${clipDesc}已落盘（视频缓存1天），请调用 read_file 原生观看画面与声音，并在看完后保存3天看片笔记以免重复观看`,
    };
}
