import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { MEDIA_DEFAULTS } from './image-plan.js';
// ── ffmpeg 调用 ──────────────────────────────────────────────────────────
/**
 * 跑一次 ffmpeg：输入/输出都走文件，不用管道（受限沙箱里 `spawn` + stdio:'pipe' 会 EPERM）。
 * 若传入临时 errFile，则通过文件描述符重定向 stderr，在失败时提取末尾具体报错原因。
 */
export function runFfmpeg(ffmpeg, args, { timeoutMs = MEDIA_DEFAULTS.timeoutMs, errFile = null, } = {}) {
    return new Promise((resolve) => {
        let errFd = null;
        if (errFile) {
            try {
                errFd = fs.openSync(errFile, 'w');
            }
            catch {
                errFd = null;
            }
        }
        const closeErrFd = () => {
            if (errFd !== null) {
                try {
                    fs.closeSync(errFd);
                }
                catch (cause) {
                    fallbackChannel.publish('media-normalize:cleanup:closeErrFd.closeSync', cause);
                }
                errFd = null;
            }
        };
        const readErrTail = () => {
            if (!errFile)
                return '';
            try {
                const raw = fs.readFileSync(errFile, 'utf8').trim();
                if (!raw)
                    return '';
                const lines = raw
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .filter(Boolean);
                return lines.slice(-2).join(' | ').slice(0, 180);
            }
            catch {
                return '';
            }
        };
        let child;
        try {
            child = spawn(ffmpeg, args, {
                windowsHide: true,
                stdio: errFd !== null ? ['ignore', 'ignore', errFd] : 'ignore',
            });
        }
        catch (error) {
            closeErrFd();
            resolve({ ok: false, error: `ffmpeg 启动失败：${error instanceof Error ? error.message : error}` });
            return;
        }
        let settled = false;
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            closeErrFd();
            resolve(outcome);
        };
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch (cause) {
                fallbackChannel.publish('media-normalize:cleanup:runFfmpeg.kill', cause);
            }
            settle({ ok: false, error: `ffmpeg 超时（${Math.round(timeoutMs / 1000)}s）` });
        }, timeoutMs);
        child.on('error', (error) => settle({
            ok: false,
            error: error.code === 'ENOENT'
                ? '找不到 ffmpeg（设置 FFMPEG_PATH 或 config.json 的 socialV2.voice.ffmpegPath）'
                : `ffmpeg 不可用：${error?.message ?? error}`,
        }));
        child.on('close', (code) => {
            if (code === 0) {
                settle({ ok: true });
                return;
            }
            closeErrFd();
            const detail = readErrTail();
            settle({ ok: false, error: detail ? `ffmpeg 退出码 ${code}：${detail}` : `ffmpeg 退出码 ${code}` });
        });
    });
}
export function makeTempWorkspace(tmpDir) {
    const base = tmpDir ? path.resolve(tmpDir) : os.tmpdir();
    fs.mkdirSync(base, { recursive: true });
    return fs.mkdtempSync(path.join(base, 'qqb-media-'));
}
// Legacy callers rely on immediate cleanup. The two async rendering paths
// await recursive deletion so no workspace escapes the lifetime of a request.
export async function cleanupWorkspaceAsync(dir) {
    try {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
    catch (cause) {
        fallbackChannel.publish('media-normalize:cleanup:cleanupWorkspace.rm', cause);
    }
}
export function cleanupWorkspace(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    catch (cause) {
        fallbackChannel.publish('media-normalize:cleanup:cleanupWorkspace.rmSync', cause);
    }
}
/** 按扩展名挑输出容器：有 alpha 用 PNG（保透明），否则 JPEG（体积小得多）。 */
export function pickOutputExt(info) {
    return info?.alpha ? '.png' : '.jpg';
}
export function readIfExists(file) {
    try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size === 0)
            return null;
        return fs.readFileSync(file);
    }
    catch {
        return null;
    }
}
