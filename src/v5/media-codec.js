import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveFfmpeg } from '../voice-core.js';
export const NATIVE_VIDEO_DEFAULTS = Object.freeze({
    maxSeconds: 90,
    maxBytes: 8 * 1024 * 1024,
    maxHeight: 480,
    fps: 8,
    timeoutMs: 35_000,
});
export const LOCAL_VIDEO_POLICY_DEFAULTS = Object.freeze({
    watchNoteTtlMs: 3 * 24 * 60 * 60 * 1000,
    videoFileTtlMs: 24 * 60 * 60 * 1000,
    cacheMaxEntries: 100,
    cacheMaxBytes: 300 * 1024 * 1024,
    watchNoteMaxChars: 2400,
    groupFullMaxSec: 600,
    ownerFullMaxSec: 1800,
    groupHeadTailSec: 300,
    ownerHeadTailSec: 900,
    targetMaxBytes: 14 * 1024 * 1024,
    groupRawMaxBytes: 90 * 1024 * 1024,
    ownerRawMaxBytes: 120 * 1024 * 1024,
});
export const NATIVE_AUDIO_DEFAULTS = Object.freeze({
    maxSeconds: 600,
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 45_000,
});
export function detectVideoFormat(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return '';
    // MP4 / MOV: box size(4) + 'ftyp'
    if (buf.toString('ascii', 4, 8) === 'ftyp') {
        const brand = buf.toString('ascii', 8, 12).toLowerCase();
        return brand.startsWith('qt') ? '.mov' : '.mp4';
    }
    // WebM / MKV: EBML header 1A 45 DF A3
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
        return '.webm';
    }
    // AVI: RIFF....AVI
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'AVI ') {
        return '.avi';
    }
    return '';
}
export function detectAudioFormat(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4)
        return '';
    // MP3: 'ID3' or MPEG Audio Frame sync (FF FB / FF F3 / FF F2 / FF E3)
    if (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
        return '.mp3';
    }
    // WAV: RIFF....WAVE
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
        return '.wav';
    }
    // OGG: OggS
    if (buf.toString('ascii', 0, 4) === 'OggS')
        return '.ogg';
    // FLAC: fLaC
    if (buf.toString('ascii', 0, 4) === 'fLaC')
        return '.flac';
    // M4A / AAC MP4: ....ftyp
    if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp')
        return '.m4a';
    // AMR: #!AMR
    if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '#!AMR')
        return '.amr';
    // Tencent QQ SILK v3: \x02#!SILK_V3 or #!SILK_V3
    if ((buf.length >= 9 && buf.toString('ascii', 0, 6) === '#!SILK') ||
        (buf.length >= 10 && buf[0] === 0x02 && buf.toString('ascii', 1, 7) === '#!SILK')) {
        return '.silk';
    }
    return '';
}
const CACHE_FILE_RE = /^img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif)$|^(?:vid|aud)_[0-9a-f]{12,40}(?:_s\d+_t\d+)?\.(?:mp4|webm|mov|mp3|wav|m4a|ogg|aac)$/i;
export const LOCAL_VIDEO_FILE_RE = /^vid_[0-9a-f]{12,40}(?:_s\d+_t\d+)?\.(?:mp4|webm|mov)$/i;
/**
 * 清理受控音视频缓存目录中的过期或超总容量上限的文件。
 */
export function pruneMediaCache(cacheDir, { maxAgeMs, videoMaxAgeMs = LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, maxTotalBytes = 120 * 1024 * 1024, nowMs = Date.now(), } = {}) {
    const explicitMaxAge = maxAgeMs !== undefined;
    const defaultMaxAge = explicitMaxAge ? maxAgeMs : 2 * 3600 * 1000;
    if (!cacheDir || !fs.existsSync(cacheDir))
        return { removed: 0, remaining: 0, totalBytes: 0 };
    const files = [];
    for (const ent of fs.readdirSync(cacheDir, { withFileTypes: true })) {
        if (!ent.isFile() || !CACHE_FILE_RE.test(ent.name))
            continue;
        const full = path.join(cacheDir, ent.name);
        try {
            const st = fs.statSync(full);
            files.push({
                full,
                name: ent.name,
                isVideo: LOCAL_VIDEO_FILE_RE.test(ent.name),
                size: st.size,
                mtimeMs: st.mtimeMs,
            });
        }
        catch (cause) {
            fallbackChannel.publish('native-media:lookup:pruneMediaCache.statSync', cause);
        }
    }
    const plan = planEvictions(files, defaultMaxAge, explicitMaxAge, videoMaxAgeMs, maxTotalBytes, nowMs);
    let removed = 0;
    for (const file of plan.expired) {
        try {
            fs.unlinkSync(file);
            removed++;
        }
        catch (cause) {
            fallbackChannel.publish('native-media:cleanup:pruneMediaCache.unlinkSync', cause);
        }
    }
    return { removed, remaining: plan.remaining, totalBytes: plan.totalBytes };
}
function planEvictions(files, age, explicit, videoAge, max, now) {
    const limit = explicit ? max : Math.max(max, LOCAL_VIDEO_POLICY_DEFAULTS.cacheMaxBytes);
    const expired = [];
    let totalBytes = 0, remaining = 0;
    for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
        const ttl = !explicit && file.isVideo ? videoAge : age;
        if ((ttl > 0 && now - file.mtimeMs > ttl) || totalBytes + file.size > limit) {
            expired.push(file.full);
        }
        else {
            totalBytes += file.size;
            remaining++;
        }
    }
    return { expired, remaining, totalBytes };
}
export async function mediaFileStat(file) {
    try {
        return await fs.promises.lstat(file);
    }
    catch (cause) {
        if (cause.code === 'ENOENT')
            return null;
        throw cause;
    }
}
const pendingSweeps = new Map();
export function pruneBarrier(file) {
    return pendingSweeps.get(path.dirname(file));
}
export function pruneBeforePrepare(cacheDir) {
    const dir = path.resolve(cacheDir);
    const pending = pendingSweeps.get(dir);
    if (pending)
        return pending;
    const sweep = sweepMedia(dir).finally(() => pendingSweeps.delete(dir));
    pendingSweeps.set(dir, sweep);
    return sweep;
}
async function sweepMedia(dir) {
    await fs.promises.mkdir(dir, { recursive: true });
    const names = (await fs.promises.readdir(dir)).filter(name => CACHE_FILE_RE.test(name));
    const files = [];
    for (let i = 0; i < names.length; i += 16) {
        const batch = names.slice(i, i + 16);
        const results = await Promise.allSettled(batch.map(name => mediaFileStat(path.join(dir, name))));
        results.forEach((r, index) => {
            const name = batch[index];
            if (r.status === 'rejected')
                fallbackChannel.publish('native-media:lookup:sweepMedia', r.reason);
            else if (r.value?.isFile())
                files.push({
                    full: path.join(dir, name), size: r.value.size, mtimeMs: r.value.mtimeMs, isVideo: LOCAL_VIDEO_FILE_RE.test(name),
                });
        });
    }
    const plan = planEvictions(files, 7200000, false, LOCAL_VIDEO_POLICY_DEFAULTS.videoFileTtlMs, 120 * 1024 * 1024, Date.now());
    for (const file of plan.expired) {
        try {
            await fs.promises.unlink(file);
        }
        catch (cause) {
            fallbackChannel.publish('native-media:cleanup:sweepMedia', cause);
        }
    }
}
let activeFfmpegJobs = 0;
const ffmpegWaiters = [];
function withFfmpegSlot(taskFn, signal = null) {
    if (signal?.aborted) {
        return Promise.resolve({ status: -1, stderr: '', aborted: true });
    }
    return new Promise((resolve, reject) => {
        let queued = false;
        const onQueueAbort = () => {
            if (!queued)
                return;
            queued = false;
            const idx = ffmpegWaiters.indexOf(start);
            if (idx >= 0)
                ffmpegWaiters.splice(idx, 1);
            resolve({ status: -1, stderr: '', aborted: true });
        };
        const start = () => {
            if (queued && signal) {
                queued = false;
                try {
                    signal.removeEventListener('abort', onQueueAbort);
                }
                catch (cause) {
                    fallbackChannel.publish('native-media:cleanup:start.removeEventListener', cause);
                }
            }
            if (signal?.aborted) {
                const next = ffmpegWaiters.shift();
                if (next)
                    next();
                resolve({ status: -1, stderr: '', aborted: true });
                return;
            }
            activeFfmpegJobs += 1;
            Promise.resolve()
                .then(taskFn)
                .then(resolve, reject)
                .finally(() => {
                activeFfmpegJobs = Math.max(0, activeFfmpegJobs - 1);
                const next = ffmpegWaiters.shift();
                if (next)
                    next();
            });
        };
        if (activeFfmpegJobs < 2) {
            start();
        }
        else {
            queued = true;
            ffmpegWaiters.push(start);
            if (signal) {
                try {
                    signal.addEventListener('abort', onQueueAbort, { once: true });
                }
                catch (cause) {
                    fallbackChannel.publish('native-media:fallback:withFfmpegSlot.addEventListener', cause);
                }
            }
        }
    });
}
export function runFfmpegAsync(ffmpegPath, args, timeoutMs, { captureStderr = false, signal = null } = {}) {
    if (signal?.aborted) {
        return Promise.resolve({ status: -1, stderr: '', aborted: true });
    }
    return withFfmpegSlot(() => new Promise((resolve) => {
        if (signal?.aborted) {
            resolve({ status: -1, stderr: '', aborted: true });
            return;
        }
        let settled = false;
        let timer = null;
        let stderrText = '';
        let proc;
        const onProcAbort = () => {
            try {
                proc?.kill('SIGKILL');
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:onProcAbort.kill', cause);
            }
            finish(-1, true);
        };
        function finish(code, wasAborted = false) {
            if (settled)
                return;
            settled = true;
            if (timer)
                clearTimeout(timer);
            if (signal) {
                try {
                    signal.removeEventListener('abort', onProcAbort);
                }
                catch (cause) {
                    fallbackChannel.publish('native-media:cleanup:finish.removeEventListener', cause);
                }
            }
            resolve({
                status: typeof code === 'number' ? code : -1,
                stderr: stderrText,
                ...(wasAborted || signal?.aborted ? { aborted: true } : {}),
            });
        }
        try {
            const ffStr = String(ffmpegPath || '');
            const useWinCmdShell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(ffStr);
            const isJsScript = /\.(?:m?js|cjs)$/i.test(ffStr);
            const stdio = captureStderr ? ['ignore', 'ignore', 'pipe'] : 'ignore';
            proc = useWinCmdShell
                ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', ffmpegPath, ...args], {
                    stdio,
                    windowsHide: true,
                })
                : spawn(isJsScript ? process.execPath : ffmpegPath, isJsScript ? [ffmpegPath, ...args] : args, {
                    stdio,
                    windowsHide: true,
                });
            if (captureStderr && proc.stderr) {
                proc.stderr.on('data', (chunk) => {
                    if (stderrText.length < 32768) {
                        stderrText += chunk.toString('utf8');
                    }
                });
            }
        }
        catch {
            finish(-1);
            return;
        }
        if (signal) {
            if (signal.aborted) {
                onProcAbort();
                return;
            }
            try {
                signal.addEventListener('abort', onProcAbort, { once: true });
            }
            catch (cause) {
                fallbackChannel.publish('native-media:fallback:runFfmpegAsync.addEventListener', cause);
            }
        }
        timer = setTimeout(() => {
            try {
                proc.kill('SIGKILL');
            }
            catch (cause) {
                fallbackChannel.publish('native-media:cleanup:runFfmpegAsync.kill', cause);
            }
            finish(-1);
        }, Math.max(1000, Number(timeoutMs) || 35_000));
        timer.unref?.();
        proc.on('error', () => finish(-1));
        proc.on('close', (code) => finish(code));
    }), signal);
}
export function formatDurationText(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
        : `${m}:${String(r).padStart(2, '0')}`;
}
export function localVideoClipModeRank(mode) {
    if (mode === 'full')
        return 3;
    if (mode === 'head-tail-15m')
        return 2;
    if (mode === 'head-tail-5m')
        return 1;
    return 0;
}
/**
 * 利用 ffmpeg stderr 探测本地视频时长（秒），不依赖单独的 ffprobe。
 */
export function computeDynamicVideoRateCap({ targetMaxBytes = LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes, durationSec = 0, audioKbps = 48, } = {}) {
    const dur = Number(durationSec);
    const capBytes = Number(targetMaxBytes);
    if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(capBytes) || capBytes <= 0) {
        return { totalTargetKbps: 0, videoMaxKbps: 0, bufsizeKbps: 0 };
    }
    // 预留 10% 容器封装与 VBV 瞬时波动余量，确保长视频/高动态画面单遍命中 <= targetMaxBytes
    const usableBits = Math.floor(capBytes * 0.9) * 8;
    const totalTargetKbps = Math.max(32, Math.floor(usableBits / 1000 / Math.max(1, dur)));
    const cleanAudio = Math.max(0, Math.round(Number(audioKbps) || 0));
    const videoMaxKbps = Math.min(2400, Math.max(28, totalTargetKbps - cleanAudio));
    return {
        totalTargetKbps,
        videoMaxKbps,
        bufsizeKbps: videoMaxKbps * 2,
    };
}
export async function probeVideoDurationSec(filePath, { ffmpegPath = '', timeoutMs = 15_000, signal = null } = {}) {
    if (signal?.aborted)
        return 0;
    const ff = ffmpegPath || resolveFfmpeg();
    if (!ff || !filePath || !(await mediaFileStat(filePath)))
        return 0;
    try {
        const res = await runFfmpegAsync(ff, ['-hide_banner', '-i', filePath], timeoutMs, {
            captureStderr: true,
            signal,
        });
        const m = String(res?.stderr || '').match(/Duration:\s*(\d{1,3}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
        if (!m)
            return 0;
        const total = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
    }
    catch {
        return 0;
    }
}
/**
 * 超长本地视频头尾拼接（与 B 站视频能力完全一致：群友头尾各 5m / 主人头尾各 15m，<=14MB，含无音轨降级）。
 */
export async function encodeHeadTailVideoClip({ ffmpegPath = '', inputPath, tailStartSec = 0, segmentSec = LOCAL_VIDEO_POLICY_DEFAULTS.groupHeadTailSec, outPath, maxBytes = LOCAL_VIDEO_POLICY_DEFAULTS.targetMaxBytes, signal = null, deadlineMs = 0, } = {}) {
    const ff = ffmpegPath || resolveFfmpeg();
    if (!ff || !inputPath || !outPath)
        return { ok: false, buffer: null };
    if (signal?.aborted)
        return { ok: false, buffer: null, aborted: true };
    const inputArgs = (ss) => [
        '-ss',
        String(Math.max(0, Math.floor(ss))),
        '-t',
        String(segmentSec),
        '-i',
        inputPath,
    ];
    const isLongTotal = segmentSec > 300;
    const totalClipSec = Math.max(2, Math.round(Number(segmentSec) || 300) * 2);
    const attempts = isLongTotal
        ? [
            { height: 360, fps: 6, crf: 32, audioBr: '40k', withAudio: true },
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
    const encTimeoutMs = isLongTotal ? 180_000 : 120_000;
    for (const cfg of attempts) {
        if (signal?.aborted)
            return { ok: false, buffer: null, aborted: true };
        const remMs = deadlineMs > 0 ? deadlineMs - Date.now() : Infinity;
        if (remMs < 8_000)
            return { ok: false, buffer: null, budgetExhausted: true };
        const audioKbps = cfg.withAudio ? parseInt(cfg.audioBr, 10) || 40 : 0;
        const rateCap = computeDynamicVideoRateCap({
            targetMaxBytes: maxBytes,
            durationSec: totalClipSec,
            audioKbps,
        });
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
            ...(rateCap.videoMaxKbps > 0
                ? ['-maxrate', `${rateCap.videoMaxKbps}k`, '-bufsize', `${rateCap.bufsizeKbps}k`]
                : []),
            '-pix_fmt',
            'yuv420p',
            ...(cfg.withAudio ? ['-c:a', 'aac', '-ac', '1', '-b:a', cfg.audioBr] : ['-an']),
            '-movflags',
            '+faststart',
            outPath,
        ];
        try {
            const attemptTimeout = Number.isFinite(remMs)
                ? Math.max(2000, Math.min(encTimeoutMs, remMs - 2500))
                : encTimeoutMs;
            const res = await runFfmpegAsync(ff, args, attemptTimeout, { signal });
            if (res.aborted)
                return { ok: false, buffer: null, aborted: true };
            if (res.status === 0 && await mediaFileStat(outPath)) {
                const buf = await fs.promises.readFile(outPath);
                if (detectVideoFormat(buf) === '.mp4' && buf.length > 0 && buf.length <= maxBytes) {
                    return { ok: true, buffer: buf };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('native-media:lookup:encodeHeadTailVideoClip.readFileSync', cause);
        }
    }
    return { ok: false, buffer: null };
}
