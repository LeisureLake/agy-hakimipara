import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
export const WALLPAPER_MODES = Object.freeze(['none', 'upload', 'item', 'prism_sync']);
export const WALLPAPER_KINDS = Object.freeze(['image', 'video', 'slideshow', 'scene', 'web']);
export const IMAGE_EXT_MIMES = Object.freeze({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
});
export const VIDEO_EXT_MIMES = Object.freeze({
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.ogv': 'video/ogg',
});
export const WEB_ASSET_MIMES = Object.freeze({
    ...IMAGE_EXT_MIMES,
    ...VIDEO_EXT_MIMES,
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.lrc': 'text/plain; charset=utf-8',
    '.vtt': 'text/vtt; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.glsl': 'text/plain; charset=utf-8',
    '.vert': 'text/plain; charset=utf-8',
    '.frag': 'text/plain; charset=utf-8',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.eot': 'application/vnd.ms-fontobject',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
    '.opus': 'audio/opus',
    '.wasm': 'application/wasm',
});
export const DEFAULT_WALLPAPER_PREFS = Object.freeze({
    mode: 'none',
    itemId: '',
    muted: true,
    volume: 0.4,
    playbackRate: 1.0,
    pauseOnHidden: true,
    slideIntervalSec: 30,
    interactiveWeb: false,
    prismHostPassThrough: true,
    customFolders: Object.freeze([]),
});
export function normalizeWallpaperPrefs(raw = {}, fallback = DEFAULT_WALLPAPER_PREFS) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const fb = fallback && typeof fallback === 'object' && !Array.isArray(fallback)
        ? fallback
        : DEFAULT_WALLPAPER_PREFS;
    const mode = typeof src.mode === 'string' && WALLPAPER_MODES.includes(src.mode)
        ? src.mode
        : typeof fb.mode === 'string' && WALLPAPER_MODES.includes(fb.mode)
            ? fb.mode
            : 'none';
    const itemId = typeof src.itemId === 'string'
        ? src.itemId.trim().slice(0, 180)
        : typeof fb.itemId === 'string'
            ? fb.itemId.trim().slice(0, 180)
            : '';
    const muted = typeof src.muted === 'boolean' ? src.muted : typeof fb.muted === 'boolean' ? fb.muted : true;
    const volNum = Number(src.volume);
    const volume = Number.isFinite(volNum)
        ? Math.round(Math.max(0, Math.min(1, volNum)) * 100) / 100
        : Number.isFinite(Number(fb.volume))
            ? Math.round(Math.max(0, Math.min(1, Number(fb.volume))) * 100) / 100
            : 0.4;
    const rateNum = Number(src.playbackRate);
    const playbackRate = Number.isFinite(rateNum)
        ? Math.round(Math.max(0.5, Math.min(2.0, rateNum)) * 100) / 100
        : Number.isFinite(Number(fb.playbackRate))
            ? Math.round(Math.max(0.5, Math.min(2.0, Number(fb.playbackRate))) * 100) / 100
            : 1.0;
    const pauseOnHidden = typeof src.pauseOnHidden === 'boolean'
        ? src.pauseOnHidden
        : typeof fb.pauseOnHidden === 'boolean'
            ? fb.pauseOnHidden
            : true;
    const slideNum = Number(src.slideIntervalSec);
    const slideIntervalSec = Number.isFinite(slideNum)
        ? Math.max(5, Math.min(1800, Math.round(slideNum)))
        : Number.isFinite(Number(fb.slideIntervalSec))
            ? Math.max(5, Math.min(1800, Math.round(Number(fb.slideIntervalSec))))
            : 30;
    const interactiveWeb = typeof src.interactiveWeb === 'boolean'
        ? src.interactiveWeb
        : typeof fb.interactiveWeb === 'boolean'
            ? fb.interactiveWeb
            : false;
    const prismHostPassThrough = typeof src.prismHostPassThrough === 'boolean'
        ? src.prismHostPassThrough
        : typeof fb.prismHostPassThrough === 'boolean'
            ? fb.prismHostPassThrough
            : true;
    const rawFolders = Array.isArray(src.customFolders)
        ? src.customFolders
        : Array.isArray(fb.customFolders)
            ? fb.customFolders
            : [];
    const seen = new Set();
    const customFolders = [];
    for (const entry of rawFolders) {
        if (typeof entry !== 'string')
            continue;
        const trimmed = entry.trim().replace(/[\u0000-\u001f\u007f]+/g, '');
        if (!trimmed || trimmed.length > 512)
            continue;
        const dedupKey = process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
        if (seen.has(dedupKey))
            continue;
        seen.add(dedupKey);
        customFolders.push(trimmed);
        if (customFolders.length >= 16)
            break;
    }
    return {
        mode,
        itemId,
        muted,
        volume,
        playbackRate,
        pauseOnHidden,
        slideIntervalSec,
        interactiveWeb,
        prismHostPassThrough,
        customFolders,
    };
}
export function parseLenientJson(rawText) {
    if (typeof rawText !== 'string')
        return null;
    const cleaned = rawText
        .replace(/^\uFEFF/, '')
        .replace(/,\s*([}\]])/g, '$1')
        .trim();
    if (!cleaned)
        return null;
    try {
        return JSON.parse(cleaned);
    }
    catch {
        return null;
    }
}
export function readJsonFileLenient(filePath) {
    try {
        if (!fs.existsSync(filePath))
            return null;
        const st = fs.statSync(filePath);
        if (!st.isFile() || st.size > 8 * 1024 * 1024)
            return null;
        return parseLenientJson(fs.readFileSync(filePath, 'utf8'));
    }
    catch {
        return null;
    }
}
export function resolveFencedPath(baseDir, relPath) {
    if (!baseDir || typeof relPath !== 'string')
        return null;
    const cleanRel = relPath.replace(/\\/g, '/').trim().replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('\0'))
        return null;
    if (path.isAbsolute(relPath) || /^[A-Za-z]:/.test(cleanRel))
        return null;
    const parts = cleanRel.split('/');
    if (parts.some((p) => p === '..'))
        return null;
    try {
        const baseReal = fs.realpathSync(baseDir);
        const candidate = path.resolve(baseReal, ...parts);
        const relCheck = path.relative(baseReal, candidate);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck))
            return null;
        if (!fs.existsSync(candidate))
            return null;
        const targetReal = fs.realpathSync(candidate);
        const realRel = path.relative(baseReal, targetReal);
        if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel))
            return null;
        return targetReal;
    }
    catch {
        return null;
    }
}
export function validateCustomWallpaperFolder(folderPath, { disallowDirs = [] } = {}) {
    const raw = String(folderPath || '')
        .trim()
        .replace(/[\u0000-\u001f\u007f]+/g, '');
    if (!raw)
        return { ok: false, error: '目录路径不能为空' };
    let real;
    try {
        if (!fs.existsSync(raw))
            return { ok: false, error: '指定的目录不存在' };
        const st = fs.statSync(raw);
        if (!st.isDirectory())
            return { ok: false, error: '指定路径不是文件夹' };
        real = fs.realpathSync(raw);
    }
    catch {
        return { ok: false, error: '无法读取该目录，请检查权限' };
    }
    const parsed = path.parse(real);
    if (real === parsed.root) {
        return { ok: false, error: '禁止直接添加磁盘根目录，请选择具体的壁纸子文件夹' };
    }
    const lower = real.replace(/\\/g, '/').toLowerCase();
    const forbiddenSegments = ['/.ssh', '/.gnupg', '/.aws', '/etc', '/private/etc', '/system', 'c:/windows'];
    if (forbiddenSegments.some((seg) => lower === seg || lower.startsWith(`${seg}/`))) {
        return { ok: false, error: '出于安全保护，禁止添加系统或凭据敏感目录' };
    }
    for (const blocked of disallowDirs) {
        if (!blocked)
            continue;
        try {
            const bReal = fs.existsSync(blocked) ? fs.realpathSync(blocked) : path.resolve(blocked);
            const rel = path.relative(bReal, real);
            if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
                return { ok: false, error: '禁止添加控制台内部运行状态目录' };
            }
        }
        catch (cause) {
            fallbackChannel.publish('wallpaper-engine:lookup:validateCustomWallpaperFolder.realpathSync', cause);
        }
    }
    return { ok: true, path: real };
}
function isProcessAlive(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0)
        return false;
    try {
        process.kill(n, 0);
        return true;
    }
    catch (err) {
        return err instanceof Error && 'code' in err && err.code === 'EPERM';
    }
}
export function discoverPrismStatus({ explicitDataDir = '', homeDir = os.homedir() } = {}) {
    const candidates = [];
    if (explicitDataDir)
        candidates.push(path.resolve(explicitDataDir));
    if (process.env.AGY_PRISM_DATA_DIR)
        candidates.push(path.resolve(process.env.AGY_PRISM_DATA_DIR));
    const appDataRoot = process.env.ANTIGRAVITY_APP_DATA_DIR
        ? path.resolve(process.env.ANTIGRAVITY_APP_DATA_DIR)
        : path.join(homeDir, '.gemini', 'antigravity');
    candidates.push(path.join(appDataRoot, 'sidecar_data', 'agy-wallpaper-prism', 'prism_studio', 'data'));
    candidates.push(path.join(homeDir, '.agy-wallpaper-prism'));
    const pluginDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'agy-wallpaper-prism');
    const pluginDirExists = fs.existsSync(pluginDir);
    let dataDir = '';
    let configObj = null;
    for (const dir of candidates) {
        const cfg = readJsonFileLenient(path.join(dir, 'config.json'));
        if (cfg && typeof cfg === 'object') {
            dataDir = dir;
            configObj = cfg;
            break;
        }
        if (!dataDir && fs.existsSync(dir)) {
            dataDir = dir;
        }
    }
    const serverInfo = dataDir ? readJsonFileLenient(path.join(dataDir, 'server_info.json')) : null;
    const pid = Number(serverInfo?.pid) || 0;
    const port = Number(serverInfo?.port) || 0;
    const running = Boolean(pid > 0 && port > 0 && isProcessAlive(pid));
    const installed = Boolean(pluginDirExists || configObj || running);
    const activeWallpaperId = String(configObj?.activeWallpaperId || configObj?.wallpaperId || '').trim();
    const uploadDir = configObj?.uploadDir && fs.existsSync(String(configObj.uploadDir))
        ? String(configObj.uploadDir)
        : dataDir
            ? path.join(dataDir, 'uploads')
            : '';
    const customFolders = Array.isArray(configObj?.customFolders)
        ? configObj.customFolders.filter((f) => typeof f === 'string' && f.trim())
        : [];
    return {
        installed,
        running,
        dataDir,
        port: running ? port : 0,
        skinEnabled: configObj ? configObj.skinEnabled !== false : false,
        activeWallpaperId,
        kind: String(configObj?.kind || ''),
        muted: configObj ? configObj.muted !== false : true,
        volume: Number.isFinite(Number(configObj?.volume)) ? Number(configObj?.volume) : 0.5,
        fit: configObj?.fit === 'contain' ? 'contain' : 'cover',
        mediaBlur: Number.isFinite(Number(configObj?.mediaBlur)) ? Number(configObj?.mediaBlur) : 0,
        scrimOpacity: Number.isFinite(Number(configObj?.scrimOpacity)) ? Number(configObj?.scrimOpacity) : 0.28,
        slideIntervalSec: Number(configObj?.pictureSlideSeconds) > 0 ? Number(configObj?.pictureSlideSeconds) : 0,
        uploadDir: uploadDir && fs.existsSync(uploadDir) ? uploadDir : '',
        customFolders,
    };
}
export function parseLibraryFoldersVdf(vdfContent) {
    const text = String(vdfContent || '');
    if (!text.trim())
        return [];
    const out = [];
    const seen = new Set();
    const addPath = (raw) => {
        const unescaped = String(raw || '')
            .replace(/\\\\/g, '\\')
            .trim();
        if (!unescaped)
            return;
        const resolved = path.resolve(unescaped);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(key))
            return;
        seen.add(key);
        out.push(resolved);
    };
    let m;
    const v2Re = /"path"\s+"([^"]+)"/gi;
    while ((m = v2Re.exec(text)) !== null) {
        addPath(m[1]);
    }
    const v1Re = /^\s*"\d+"\s+"([A-Za-z]:\\[^"]+|\/[^"]+)"\s*$/gm;
    while ((m = v1Re.exec(text)) !== null) {
        addPath(m[1]);
    }
    return out;
}
function queryWindowsSteamRegistryPath() {
    if (process.platform !== 'win32')
        return '';
    try {
        const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
            encoding: 'utf8',
            timeout: 1500,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        const m = /SteamPath\s+REG_SZ\s+([^\r\n]+)/i.exec(out);
        return m ? m[1].trim() : '';
    }
    catch {
        return '';
    }
}
export function discoverSteamWallpaperDirs({ explicitSteamRoots = null, homeDir = os.homedir(), } = {}) {
    const roots = [];
    if (Array.isArray(explicitSteamRoots)) {
        for (const r of explicitSteamRoots) {
            if (typeof r === 'string' && r.trim())
                roots.push(path.resolve(r.trim()));
        }
    }
    else {
        for (const envVal of [process.env.AGY_PRISM_STEAM_ROOT, process.env.DSH_WE_STEAM_ROOT]) {
            if (envVal && envVal.trim())
                roots.push(path.resolve(envVal.trim()));
        }
        if (process.platform === 'darwin') {
            roots.push(path.join(homeDir, 'Library', 'Application Support', 'Steam'));
        }
        else if (process.platform === 'win32') {
            const regPath = queryWindowsSteamRegistryPath();
            if (regPath)
                roots.push(path.resolve(regPath));
            for (const drive of ['C:', 'D:', 'E:', 'F:', 'G:']) {
                roots.push(`${drive}\\Program Files (x86)\\Steam`);
                roots.push(`${drive}\\Program Files\\Steam`);
                roots.push(`${drive}\\Steam`);
                roots.push(`${drive}\\SteamLibrary`);
            }
        }
        else {
            roots.push(path.join(homeDir, '.steam', 'steam'));
            roots.push(path.join(homeDir, '.local', 'share', 'Steam'));
            roots.push(path.join(homeDir, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'));
        }
    }
    const libraryRoots = [];
    const seenLib = new Set();
    const pushLib = (dir) => {
        if (!dir)
            return;
        const resolved = path.resolve(dir);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seenLib.has(key))
            return;
        if (!fs.existsSync(resolved))
            return;
        seenLib.add(key);
        libraryRoots.push(resolved);
    };
    for (const root of roots) {
        pushLib(root);
        for (const vdfRel of [
            ['steamapps', 'libraryfolders.vdf'],
            ['config', 'libraryfolders.vdf'],
            ['libraryfolders.vdf'],
        ]) {
            const vdfFile = path.join(root, ...vdfRel);
            if (fs.existsSync(vdfFile)) {
                try {
                    const parsed = parseLibraryFoldersVdf(fs.readFileSync(vdfFile, 'utf8'));
                    for (const p of parsed)
                        pushLib(p);
                }
                catch (cause) {
                    fallbackChannel.publish('wallpaper-engine:lookup:discoverSteamWallpaperDirs.parseLibraryFoldersVdf', cause);
                }
            }
        }
    }
    const workshopDirs = [];
    const projectDirs = [];
    for (const lib of libraryRoots) {
        const ws = path.join(lib, 'steamapps', 'workshop', 'content', '431960');
        if (fs.existsSync(ws))
            workshopDirs.push(ws);
        for (const sub of ['defaultprojects', 'myprojects']) {
            const pd = path.join(lib, 'steamapps', 'common', 'wallpaper_engine', 'projects', sub);
            if (fs.existsSync(pd))
                projectDirs.push({ dir: pd, source: sub });
        }
    }
    return {
        detected: workshopDirs.length > 0 || projectDirs.length > 0,
        libraryRoots,
        workshopDirs,
        projectDirs,
    };
}
