import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
/**
 * 规范化用户或工具写入的 ffmpeg / ffprobe 路径：
 * 剥离首尾引号与控制字符，折叠非 UNC 前缀的多余双斜杠（如冗余双反斜杠或双正斜杠）。
 */
export function normalizeFfmpegPathInput(raw, { platform = process.platform } = {}) {
    let s = String(raw ?? '')
        .replace(/[\0\r\n]+/g, '')
        .trim();
    s = s.replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
    if (!s)
        return '';
    // Discovery can inspect a mounted Windows layout from a POSIX host.
    // A native absolute path still belongs to the host filesystem, even for .exe.
    if (process.platform !== 'win32' && /^\/[^/]/.test(s))
        return path.posix.normalize(s);
    const isWinStyle = platform === 'win32' || /^[A-Za-z]:[\\/]/.test(s) || s.includes('\\');
    if (isWinStyle) {
        const isUnc = /^\\\\[^\\/?*]/.test(s);
        const body = isUnc ? s.slice(2) : s;
        const collapsed = body.replace(/[\\/]{2,}/g, '\\');
        return path.win32.normalize(isUnc ? `\\\\${collapsed}` : collapsed);
    }
    return path.posix.normalize(s.replace(/\/{2,}/g, '/'));
}
function findImageioFfmpegInRoot(rawRoot) {
    const root = String(rawRoot || '').trim();
    if (!root)
        return '';
    const binDirs = [
        path.join(root, 'runtime', 'python', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries'),
        path.join(root, 'python', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries'),
        path.join(root, '.venv', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries'),
        path.join(root, 'venv', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries'),
        path.join(root, 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries'),
        path.join(root, 'imageio_ffmpeg', 'binaries'),
        path.join(root, 'binaries'),
    ];
    for (const bDir of binDirs) {
        try {
            if (!fs.existsSync(bDir) || !fs.statSync(bDir).isDirectory())
                continue;
            const hits = fs
                .readdirSync(bDir)
                .filter((f) => /^ffmpeg(?:[-_.][a-z0-9._-]+)?(?:\.exe)?$/i.test(f) && !/\.(?:dll|txt|md|py|json)$/i.test(f))
                .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
            for (const fname of hits) {
                const full = path.join(bDir, fname);
                try {
                    if (fs.statSync(full).isFile())
                        return full;
                }
                catch (cause) {
                    fallbackChannel.publish('voice-core:lookup:findImageioFfmpegInRoot.statSync', cause);
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:findImageioFfmpegInRoot.statSync', cause);
        }
    }
    return '';
}
/**
 * 在未显式配置且系统 PATH 未命中时，自动探测本机已有的 FFmpeg（含 macOS Homebrew、Windows Winget/Scoop/Choco
 * 以及本机已安装的 whale-girl / Webrige 内置 imageio_ffmpeg 二进制）。
 */
export function discoverLocalFfmpegBinary({ platform = process.platform, env = process.env, homeDir = os.homedir(), extraRoots = [], includeDriveScan = true, } = {}) {
    for (const extra of Array.isArray(extraRoots) ? extraRoots : []) {
        const cleanExtra = normalizeFfmpegPathInput(extra, { platform });
        if (!cleanExtra)
            continue;
        try {
            if (fs.existsSync(cleanExtra) && fs.statSync(cleanExtra).isFile()) {
                return { path: cleanExtra, via: 'extra-root' };
            }
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
        }
        const bundled = findImageioFfmpegInRoot(cleanExtra);
        if (bundled)
            return { path: bundled, via: 'whale-bundled' };
    }
    const unixHome = homeDir || env.HOME || '';
    if (platform === 'darwin') {
        const macCands = [
            { p: '/opt/homebrew/bin/ffmpeg', via: 'homebrew' },
            { p: '/usr/local/bin/ffmpeg', via: 'homebrew' },
            { p: '/opt/local/bin/ffmpeg', via: 'macports' },
            unixHome ? { p: path.join(unixHome, '.local', 'bin', 'ffmpeg'), via: 'user-local' } : null,
            unixHome ? { p: path.join(unixHome, '.nix-profile', 'bin', 'ffmpeg'), via: 'nix' } : null,
            { p: '/run/current-system/sw/bin/ffmpeg', via: 'nix' },
            unixHome ? { p: path.join(unixHome, 'miniconda3', 'bin', 'ffmpeg'), via: 'conda' } : null,
            unixHome ? { p: path.join(unixHome, 'anaconda3', 'bin', 'ffmpeg'), via: 'conda' } : null,
            unixHome ? { p: path.join(unixHome, 'miniforge3', 'bin', 'ffmpeg'), via: 'conda' } : null,
        ].filter((item) => !!item);
        for (const item of macCands) {
            try {
                if (fs.statSync(item.p).isFile())
                    return { path: item.p, via: item.via };
            }
            catch (cause) {
                fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
            }
        }
        return null;
    }
    if (platform === 'linux') {
        const linuxCands = [
            { p: '/usr/bin/ffmpeg', via: 'system' },
            { p: '/usr/local/bin/ffmpeg', via: 'system' },
            { p: '/snap/bin/ffmpeg', via: 'snap' },
            { p: '/home/linuxbrew/.linuxbrew/bin/ffmpeg', via: 'linuxbrew' },
            unixHome ? { p: path.join(unixHome, '.local', 'bin', 'ffmpeg'), via: 'user-local' } : null,
            unixHome ? { p: path.join(unixHome, 'miniconda3', 'bin', 'ffmpeg'), via: 'conda' } : null,
            unixHome ? { p: path.join(unixHome, 'anaconda3', 'bin', 'ffmpeg'), via: 'conda' } : null,
        ].filter((item) => !!item);
        for (const item of linuxCands) {
            try {
                if (fs.statSync(item.p).isFile())
                    return { path: item.p, via: item.via };
            }
            catch (cause) {
                fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
            }
        }
        return null;
    }
    if (platform !== 'win32')
        return null;
    return findWindowsBinary(homeDir, env, includeDriveScan);
}
// A scoped discovery request must not inherit machine-wide installations.
function windowsDriveBins(enabled) {
    if (!enabled)
        return [];
    return [
        { p: 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe', via: 'chocolatey' },
        ...['C:', 'D:', 'E:'].map((drv) => ({
            p: path.win32.join(`${drv}\\`, 'ffmpeg', 'bin', 'ffmpeg.exe'),
            via: 'system',
        })),
    ];
}
function findWindowsBinary(homeDir, env, includeDriveScan) {
    const home = homeDir || env.USERPROFILE || '';
    const localAppData = env.LOCALAPPDATA || (home ? path.join(home, 'AppData', 'Local') : '');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const directWinBins = [
        localAppData
            ? { p: path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'), via: 'winget' }
            : null,
        home ? { p: path.join(home, 'scoop', 'shims', 'ffmpeg.exe'), via: 'scoop' } : null,
        home
            ? { p: path.join(home, 'scoop', 'apps', 'ffmpeg', 'current', 'bin', 'ffmpeg.exe'), via: 'scoop' }
            : null,
        ...windowsDriveBins(includeDriveScan),
        { p: path.join(programFiles, 'ffmpeg', 'bin', 'ffmpeg.exe'), via: 'system' },
        { p: path.join(programFilesX86, 'ffmpeg', 'bin', 'ffmpeg.exe'), via: 'system' },
        home ? { p: path.join(home, 'Documents', 'ShareX', 'Tools', 'ffmpeg.exe'), via: 'sharex' } : null,
        { p: path.join(programFiles, 'ShareX', 'ffmpeg.exe'), via: 'sharex' },
        home ? { p: path.join(home, 'miniconda3', 'Library', 'bin', 'ffmpeg.exe'), via: 'conda' } : null,
        home ? { p: path.join(home, 'anaconda3', 'Library', 'bin', 'ffmpeg.exe'), via: 'conda' } : null,
        localAppData
            ? { p: path.join(localAppData, 'miniconda3', 'Library', 'bin', 'ffmpeg.exe'), via: 'conda' }
            : null,
    ].filter((item) => !!item);
    for (const item of directWinBins) {
        try {
            if (fs.statSync(item.p, { throwIfNoEntry: false })?.isFile())
                return { path: item.p, via: item.via };
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
        }
    }
    if (localAppData) {
        const wingetPkgs = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
        try {
            if (fs.existsSync(wingetPkgs)) {
                for (const pkgName of fs.readdirSync(wingetPkgs)) {
                    if (!/^(?:Gyan\.FFmpeg|BtbN\.FFmpeg)/i.test(pkgName))
                        continue;
                    const pkgDir = path.join(wingetPkgs, pkgName);
                    const directBin = path.join(pkgDir, 'bin', 'ffmpeg.exe');
                    try {
                        if (fs.statSync(directBin, { throwIfNoEntry: false })?.isFile())
                            return { path: directBin, via: 'winget' };
                    }
                    catch (cause) {
                        fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
                    }
                    for (const sub of fs.readdirSync(pkgDir)) {
                        const nestedBin = path.join(pkgDir, sub, 'bin', 'ffmpeg.exe');
                        try {
                            if (fs.statSync(nestedBin, { throwIfNoEntry: false })?.isFile())
                                return { path: nestedBin, via: 'winget' };
                        }
                        catch (cause) {
                            fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.statSync', cause);
                        }
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.readdirSync', cause);
        }
    }
    const whaleParents = [
        localAppData ? path.join(localAppData, 'Programs') : '',
        localAppData,
        programFiles,
        programFilesX86,
        home,
        home ? path.join(home, 'Desktop') : '',
        home ? path.join(home, 'Downloads') : '',
        home ? path.join(home, 'Documents') : '',
    ].filter((item) => !!item);
    if (includeDriveScan) {
        for (const drive of ['C:', 'D:', 'E:', 'F:', 'G:']) {
            const dRoot = `${drive}\\`;
            try {
                if (!fs.existsSync(dRoot))
                    continue;
                whaleParents.push(dRoot);
                for (const sub of ['Programs', 'Tools', 'Softwares', 'AI']) {
                    const subDir = path.join(dRoot, sub);
                    if (fs.existsSync(subDir))
                        whaleParents.push(subDir);
                }
            }
            catch (cause) {
                fallbackChannel.publish('voice-core:fallback:discoverLocalFfmpegBinary.push', cause);
            }
        }
    }
    const seenParents = new Set();
    for (const parent of whaleParents) {
        const key = parent.toLowerCase();
        if (seenParents.has(key))
            continue;
        seenParents.add(key);
        try {
            if (!fs.existsSync(parent))
                continue;
            for (const entry of fs.readdirSync(parent)) {
                if (!/^(?:whale[-_]?girl|webrige)/i.test(entry))
                    continue;
                const found = findImageioFfmpegInRoot(path.join(parent, entry));
                if (found)
                    return { path: found, via: 'whale-bundled' };
            }
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:discoverLocalFfmpegBinary.readdirSync', cause);
        }
    }
    return null;
}
/**
 * 定位 ffmpeg：显式参数 → 环境变量 → PATH → 本机自动探测（Homebrew / Winget / whale-girl 内置 FFmpeg）。
 *
 * 只返回**确实存在**的文件路径；候选均未命中时返回裸命令名 'ffmpeg'，交给 spawn 按 PATH 解析。
 */
export function resolveFfmpeg({ ffmpegPath = null, envVar = 'FFMPEG_PATH', extraRoots = [], platform = process.platform, env = process.env, homeDir = os.homedir(), includeDriveScan = true, } = {}) {
    const cleanArg = normalizeFfmpegPathInput(ffmpegPath, { platform });
    const cleanEnv = normalizeFfmpegPathInput(env?.[envVar], { platform });
    for (const c of [cleanArg, cleanEnv].filter(Boolean)) {
        try {
            if (fs.statSync(c).isFile())
                return c;
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:lookup:resolveFfmpeg.statSync', cause);
        }
    }
    if (!cleanArg && !cleanEnv) {
        const probed = probeFfmpegExecutable({
            ffmpegPath: null,
            envVar,
            extraRoots,
            platform,
            env,
            homeDir,
            includeDriveScan,
        });
        if (probed?.available && probed.path)
            return probed.path;
    }
    else if (Array.isArray(extraRoots) && extraRoots.length > 0) {
        const discovered = discoverLocalFfmpegBinary({
            platform,
            env,
            homeDir,
            extraRoots,
            includeDriveScan: false,
        });
        if (discovered?.path)
            return discovered.path;
    }
    return 'ffmpeg';
}
let _ffmpegProbeCache = {
    sig: '',
    at: 0,
    result: null,
};
export function resetFfmpegProbeCache() {
    _ffmpegProbeCache = { sig: '', at: 0, result: null };
}
/**
 * 零子进程探测本机 ffmpeg 可执行文件是否实际就绪（兼顾显式路径、环境变量、系统 PATH 与 whale-girl/包管理器自动发现）。
 * 带 60 秒轻量缓存，适合在 /api/status 与 /api/doctor 高频调用而不产生进程开销。
 */
export function probeFfmpegExecutable({ ffmpegPath = null, envVar = 'FFMPEG_PATH', extraRoots = [], platform = process.platform, env = process.env, homeDir = os.homedir(), includeDriveScan = true, bypassCache = false, } = {}) {
    const cleanArg = normalizeFfmpegPathInput(ffmpegPath, { platform });
    const cleanEnv = normalizeFfmpegPathInput(env?.[envVar], { platform });
    const pathVal = String(env?.PATH || env?.Path || '');
    const rootsSig = Array.isArray(extraRoots) ? extraRoots.filter(Boolean).join(';') : '';
    const sig = `${platform}|${cleanArg}|${cleanEnv}|${pathVal}|${rootsSig}|${homeDir}`;
    const now = Date.now();
    if (!bypassCache &&
        _ffmpegProbeCache.result &&
        _ffmpegProbeCache.sig === sig &&
        now - _ffmpegProbeCache.at < 60_000) {
        return _ffmpegProbeCache.result;
    }
    const save = (res) => {
        _ffmpegProbeCache = { sig, at: now, result: res };
        return res;
    };
    for (const [s, via] of [
        [cleanArg, 'config'],
        [cleanEnv, envVar],
    ]) {
        if (!s)
            continue;
        try {
            if (fs.statSync(s).isFile())
                return save({ available: true, path: s, via });
        }
        catch (cause) {
            fallbackChannel.publish('voice-core:write:probeFfmpegExecutable.save', cause);
        }
    }
    const isWin = platform === 'win32';
    const exts = isWin
        ? String(env?.PATHEXT || '.EXE;.CMD;.BAT')
            .split(';')
            .filter(Boolean)
            .map((e) => e.toLowerCase())
        : [''];
    const delim = isWin ? ';' : path.delimiter;
    const dirs = pathVal
        .split(delim)
        .map((d) => d.trim().replace(/^"+|"+$/g, ''))
        .filter(Boolean);
    if (platform === 'darwin' && !cleanArg && !cleanEnv) {
        for (const extraDir of ['/opt/homebrew/bin', '/usr/local/bin']) {
            if (!dirs.includes(extraDir))
                dirs.push(extraDir);
        }
    }
    for (const dir of dirs) {
        for (const ext of exts) {
            const full = path.join(dir, isWin ? `ffmpeg${ext.startsWith('.') ? ext : `.${ext}`}` : 'ffmpeg');
            try {
                if (fs.statSync(full).isFile())
                    return save({ available: true, path: full, via: 'PATH' });
            }
            catch (cause) {
                fallbackChannel.publish('voice-core:write:probeFfmpegExecutable.save', cause);
            }
        }
    }
    const discovered = discoverLocalFfmpegBinary({
        platform,
        env,
        homeDir,
        extraRoots,
        includeDriveScan,
    });
    if (discovered?.path) {
        return save({ available: true, path: discovered.path, via: discovered.via });
    }
    return save({ available: false, path: '', via: 'missing' });
}
const _diskFfmpegSyncCache = new Map();
/**
 * 轻量按 mtimeMs/size 热同步磁盘 config.json 中的 socialV2.voice.ffmpegPath：
 * 当用户或助手直接在磁盘编辑 config.json（因 HTTP 接口出于安全策略拒绝远程改写可执行路径）时，
 * 无需重启桥接即可自动清理冗余双斜杠、更新内存配置并刷新探测缓存。
 */
export function syncLiveFfmpegPathFromDisk(cfg, rootDir = '') {
    const baseDir = String(rootDir || '').trim();
    if (!baseDir || !cfg || typeof cfg !== 'object') {
        return normalizeFfmpegPathInput(cfg?.socialV2?.voice?.ffmpegPath || '');
    }
    const configFile = path.join(baseDir, 'config.json');
    try {
        const st = fs.statSync(configFile);
        const prev = _diskFfmpegSyncCache.get(configFile);
        if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
            return normalizeFfmpegPathInput(cfg?.socialV2?.voice?.ffmpegPath || '');
        }
        const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        _diskFfmpegSyncCache.set(configFile, { mtimeMs: st.mtimeMs, size: st.size });
        if (raw &&
            typeof raw === 'object' &&
            raw.socialV2?.voice &&
            typeof raw.socialV2.voice === 'object' &&
            Object.prototype.hasOwnProperty.call(raw.socialV2.voice, 'ffmpegPath')) {
            const nextPath = normalizeFfmpegPathInput(raw.socialV2.voice.ffmpegPath);
            if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
                cfg.socialV2 = {};
            if (!cfg.socialV2.voice || typeof cfg.socialV2.voice !== 'object')
                cfg.socialV2.voice = {};
            if (cfg.socialV2.voice.ffmpegPath !== nextPath) {
                cfg.socialV2.voice.ffmpegPath = nextPath;
                resetFfmpegProbeCache();
            }
            return nextPath;
        }
    }
    catch (cause) {
        fallbackChannel.publish('voice-core:cleanup:syncLiveFfmpegPathFromDisk.resetFfmpegProbeCache', cause);
    }
    return normalizeFfmpegPathInput(cfg?.socialV2?.voice?.ffmpegPath || '');
}
