import { loadPrefs } from './ui-preferences.js';
import { inOrder, writeJsonAsync } from './atomic-json-writer.js';
import path from 'node:path';
import { DEFAULT_WALLPAPER_PREFS, createWallpaperCatalogManager, normalizeWallpaperPrefs } from '../wallpaper-engine.js';
import fs from 'node:fs';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export { fallbackChannel };
export const MCP_CHUNK_RAW_BYTES = 512 * 1024;
export async function readWallpaperChunk(file, offset, length) {
    const handle = await fs.promises.open(file, 'r');
    try {
        const buffer = Buffer.allocUnsafe(length);
        let filled = 0;
        while (filled < length) {
            const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
            if (bytesRead === 0)
                throw new Error('壁纸文件已截短，请重试');
            filled += bytesRead;
        }
        return buffer;
    }
    finally {
        await handle.close();
    }
}
async function streamFileWithRange(req, res, filePath, { mime = 'application/octet-stream', cacheControl = 'private, no-cache', etagPrefix = 'wp', extraHeaders = null, } = {}, metadata) {
    let st;
    try {
        st = metadata ?? await fs.promises.stat(filePath);
    }
    catch {
        st = null;
    }
    if (!st || !st.isFile() || st.size < 0)
        return false;
    const etag = `"${etagPrefix}-${st.size}-${Math.round(st.mtimeMs)}"`;
    const baseHeaders = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        ETag: etag,
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
        ...(extraHeaders || {}),
    };
    if (req.headers['if-none-match'] === etag && !req.headers.range) {
        res.writeHead(304, { ETag: etag, ...(extraHeaders || {}) });
        res.end();
        return true;
    }
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    if (st.size > 0 && rangeHeader && /^bytes=/i.test(rangeHeader)) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
        if (!m || (!m[1] && !m[2])) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${st.size}` });
            res.end();
            return true;
        }
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : st.size - 1;
        if (!m[1] && m[2]) {
            const suffixLen = Number(m[2]);
            start = Math.max(0, st.size - suffixLen);
            end = st.size - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= st.size || end < start) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${st.size}` });
            res.end();
            return true;
        }
        end = Math.min(end, st.size - 1);
        const chunkLen = end - start + 1;
        res.writeHead(206, {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${st.size}`,
            'Content-Length': String(chunkLen),
        });
        if (req.method === 'HEAD') {
            res.end();
            return true;
        }
        if (typeof res.on !== 'function') {
            res.end(await readWallpaperChunk(filePath, start, chunkLen));
            return true;
        }
        const stream = fs.createReadStream(filePath, { start, end });
        stream.on('error', () => {
            try {
                res.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('routes.wallpaper-routes:cleanup:streamFileWithRange.destroy', cause);
            }
        });
        res.on('close', () => {
            try {
                stream.destroy();
            }
            catch (cause) {
                fallbackChannel.publish('routes.wallpaper-routes:cleanup:streamFileWithRange.destroy', cause);
            }
        });
        stream.pipe(res);
        return true;
    }
    res.writeHead(200, {
        ...baseHeaders,
        'Content-Length': String(st.size),
    });
    if (req.method === 'HEAD' || st.size === 0) {
        res.end();
        return true;
    }
    if (typeof res.on !== 'function') {
        res.end(await fs.promises.readFile(filePath));
        return true;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
        try {
            res.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('routes.wallpaper-routes:cleanup:streamFileWithRange.destroy', cause);
        }
    });
    res.on('close', () => {
        try {
            stream.destroy();
        }
        catch (cause) {
            fallbackChannel.publish('routes.wallpaper-routes:cleanup:streamFileWithRange.destroy', cause);
        }
    });
    stream.pipe(res);
    return true;
}
export function createWallpaperStore(ctx) {
    const { STATE_DIR, readJsonSafe, atomicWriteJson, log, explicitSteamRoots = null, explicitPrismDataDir = '', homeDir, } = ctx;
    const uiPrefsPath = path.join(STATE_DIR, 'ui-prefs.json');
    const catalog = createWallpaperCatalogManager({
        stateDir: STATE_DIR,
        explicitSteamRoots,
        explicitPrismDataDir,
        ...(homeDir ? { homeDir } : {}),
    });
    async function readPersistedRoot() {
        if ('async' in atomicWriteJson)
            return (await loadPrefs(uiPrefsPath)) ?? {};
        const raw = readJsonSafe(uiPrefsPath, null);
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    }
    function readWallpaperState() {
        return inOrder(uiPrefsPath, async () => {
            const root = await readPersistedRoot();
            return normalizeWallpaperPrefs(root.wallpaper, DEFAULT_WALLPAPER_PREFS);
        });
    }
    function writeWallpaperState(nextWp, expected) {
        return inOrder(uiPrefsPath, async () => {
            const root = await readPersistedRoot();
            const current = normalizeWallpaperPrefs(root.wallpaper, DEFAULT_WALLPAPER_PREFS);
            if (JSON.stringify(current) !== JSON.stringify(expected))
                return null;
            const wallpaper = normalizeWallpaperPrefs(nextWp, DEFAULT_WALLPAPER_PREFS);
            const updatedAt = Date.now();
            await writeJsonAsync(atomicWriteJson, uiPrefsPath, { ...root, wallpaper, updatedAt });
            return { wallpaper, updatedAt };
        });
    }
    function resolveEffectiveActiveItem(wp, prismInfo, items) {
        if (wp.mode === 'prism_sync') {
            return catalog.resolvePrismActiveItem(prismInfo);
        }
        if (wp.mode === 'item' && wp.itemId) {
            return items.find(candidate => candidate.id === wp.itemId) ?? null;
        }
        return null;
    }
    function inferResolvedMediaKind(item) {
        if (!item)
            return 'none';
        if (item.kind === 'web')
            return 'web';
        if (item.kind === 'slideshow')
            return 'slideshow';
        if (item.kind === 'video')
            return 'video';
        if (item.kind === 'image')
            return 'image';
        if (item.kind === 'scene') {
            const target = catalog.resolveMediaTarget(item, { slot: 'primary' });
            return target?.mediaKind === 'video' ? 'video' : 'image';
        }
        return 'image';
    }
    async function buildStatusPayload(wp, { forceScan = false } = {}) {
        const { items, steam, prism } = await catalog.scanAsync({
            customFolders: wp.customFolders,
            force: forceScan,
        });
        const prismActiveRaw = catalog.resolvePrismActiveItem(prism);
        const activeRaw = resolveEffectiveActiveItem(wp, prism, items);
        const resolvedMediaKind = activeRaw ? inferResolvedMediaKind(activeRaw) : 'none';
        return {
            ok: true,
            wallpaper: wp,
            activeItem: catalog.serializePublicItem(activeRaw, prism.activeWallpaperId),
            resolvedMediaKind,
            totalItems: items.length,
            steam: {
                detected: steam.detected,
                workshopCount: steam.workshopDirs.length,
                projectDirCount: steam.projectDirs.length,
            },
            prism: {
                installed: prism.installed,
                running: prism.running,
                skinEnabled: prism.skinEnabled,
                activeWallpaperId: prism.activeWallpaperId,
                kind: prism.kind,
                fit: prism.fit,
                muted: prism.muted,
                volume: prism.volume,
                slideIntervalSec: prism.slideIntervalSec,
                activeItem: catalog.serializePublicItem(prismActiveRaw, prism.activeWallpaperId),
            },
        };
    }
    return {
        readWallpaperState,
        writeWallpaperState,
        resolveEffectiveActiveItem,
        buildStatusPayload,
        catalog,
        log,
        STATE_DIR,
        streamFileWithRange,
        MCP_CHUNK_RAW_BYTES,
    };
}
