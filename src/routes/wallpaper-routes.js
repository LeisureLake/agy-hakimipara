import { fallbackChannel, MCP_CHUNK_RAW_BYTES, readWallpaperChunk, createWallpaperStore, } from '../v5/routes-wallpaper-routes-services.js';
import fs from 'node:fs';
import { normalizeWallpaperPrefs, validateCustomWallpaperFolder } from '../wallpaper-engine.js';
import { createWebWallpaperHandler } from '../v5/wallpaper-web.js';
// 每块 512KB 二进制（约 683KB Base64）
const MAX_MCP_CHUNKED_VIDEO_BYTES = 36 * 1024 * 1024; // 内嵌 MCP IPC 直传上限 36MB
async function wallpaperStatus(state, { url, sendJson }) {
    const { readWallpaperState, buildStatusPayload } = state;
    const wp = await readWallpaperState();
    const forceScan = url.searchParams.get('refresh') === '1';
    sendJson(await buildStatusPayload(wp, { forceScan }));
    return true;
}
async function listWallpapers(state, { url, sendJson }) {
    const { readWallpaperState, catalog } = state;
    const wp = await readWallpaperState();
    const forceScan = url.searchParams.get('refresh') === '1';
    const kindFilter = String(url.searchParams.get('kind') || 'all')
        .trim()
        .toLowerCase();
    const query = String(url.searchParams.get('q') || '')
        .trim()
        .toLowerCase();
    const limit = Math.max(10, Math.min(600, Number(url.searchParams.get('limit')) || 240));
    const { items, steam, prism } = await catalog.scanAsync({
        customFolders: wp.customFolders,
        force: forceScan,
    });
    const counts = { all: items.length, image: 0, video: 0, scene: 0, slideshow: 0, web: 0, prism: 0 };
    for (const it of items) {
        if (counts[it.kind] !== undefined)
            counts[it.kind] += 1;
        if (it.source === 'prism')
            counts.prism += 1;
    }
    const filtered = [];
    for (const it of items) {
        if (kindFilter && kindFilter !== 'all') {
            if (kindFilter === 'prism') {
                if (it.source !== 'prism')
                    continue;
            }
            else if (it.kind !== kindFilter) {
                continue;
            }
        }
        if (query) {
            const hay = `${it.title} ${it.workshopId || ''} ${(it.tags || []).join(' ')}`.toLowerCase();
            if (!hay.includes(query))
                continue;
        }
        filtered.push(catalog.serializePublicItem(it, prism.activeWallpaperId));
        if (filtered.length >= limit)
            break;
    }
    sendJson({
        ok: true,
        items: filtered,
        totalMatched: filtered.length,
        counts,
        customFolders: wp.customFolders,
        steam: {
            detected: steam.detected,
            workshopCount: steam.workshopDirs.length,
        },
        prism: {
            installed: prism.installed,
            running: prism.running,
            skinEnabled: prism.skinEnabled,
            activeWallpaperId: prism.activeWallpaperId,
        },
    });
    return true;
}
function conflict(sendJson) {
    sendJson({ ok: false, error: '壁纸设置已变化，请刷新后重试' }, 409);
    return true;
}
async function applyWallpaper(state, { readBody, sendJson }) {
    const { readWallpaperState, catalog, writeWallpaperState, buildStatusPayload, log } = state;
    const body = await readBody();
    const prev = await readWallpaperState();
    const merged = normalizeWallpaperPrefs({
        ...prev,
        ...(body && typeof body === 'object' ? body : {}),
        customFolders: prev.customFolders,
    }, prev);
    if (merged.mode === 'item') {
        if (!merged.itemId) {
            sendJson({ ok: false, error: '请选择要应用的壁纸条目' }, 400);
            return true;
        }
        const { items } = await catalog.scanAsync({ customFolders: prev.customFolders });
        const hit = items.find(candidate => candidate.id === merged.itemId);
        if (!hit) {
            sendJson({ ok: false, error: '未找到对应的壁纸条目，请重新扫描壁纸库' }, 404);
            return true;
        }
    }
    const result = await writeWallpaperState(merged, prev);
    if (!result)
        return conflict(sendJson);
    const { wallpaper } = result;
    const statusOut = await buildStatusPayload(wallpaper, { forceScan: false });
    log?.(`控制台：已更新动态壁纸设置 (mode=${wallpaper.mode}${wallpaper.itemId ? `, id=${wallpaper.itemId}` : ''})`);
    sendJson(statusOut);
    return true;
}
async function editWallpaperFolders(state, { readBody, sendJson }) {
    const { readWallpaperState, STATE_DIR, writeWallpaperState, catalog, log } = state;
    const body = await readBody();
    const action = String(body?.action || 'add')
        .trim()
        .toLowerCase();
    const rawFolder = String(body?.folderPath || '').trim();
    const prev = await readWallpaperState();
    if (action === 'add') {
        const check = validateCustomWallpaperFolder(rawFolder, { disallowDirs: [STATE_DIR] });
        if (!check.ok) {
            sendJson({ ok: false, error: check.error }, 400);
            return true;
        }
        const nextFolders = [...prev.customFolders];
        const normKey = process.platform === 'win32' ? check.path.toLowerCase() : check.path;
        if (!nextFolders.some((f) => (process.platform === 'win32' ? f.toLowerCase() : f) === normKey)) {
            if (nextFolders.length >= 16) {
                sendJson({ ok: false, error: '最多支持添加 16 个自定义壁纸目录' }, 400);
                return true;
            }
            nextFolders.push(check.path);
        }
        const result = await writeWallpaperState({ ...prev, customFolders: nextFolders }, prev);
        if (!result)
            return conflict(sendJson);
        const { wallpaper } = result;
        const { items } = await catalog.scanAsync({ customFolders: wallpaper.customFolders, force: true });
        log?.(`控制台：已添加自定义壁纸目录 (${check.path})`);
        sendJson({
            ok: true,
            addedPath: check.path,
            customFolders: wallpaper.customFolders,
            totalItems: items.length,
        });
        return true;
    }
    if (action === 'remove') {
        if (!rawFolder) {
            sendJson({ ok: false, error: '请提供要移除的目录路径' }, 400);
            return true;
        }
        let targetNorm = rawFolder;
        try {
            targetNorm = await fs.promises.realpath(rawFolder);
        }
        catch (cause) {
            fallbackChannel.publish('routes.wallpaper-routes:lookup:handleWallpaperRoutes.realpathSync', cause);
        }
        const cmp = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));
        const current = await readWallpaperState();
        const nextFolders = current.customFolders.filter((f) => cmp(f) !== cmp(rawFolder) && cmp(f) !== cmp(targetNorm));
        const result = await writeWallpaperState({ ...current, customFolders: nextFolders }, current);
        if (!result)
            return conflict(sendJson);
        const { wallpaper } = result;
        const { items } = await catalog.scanAsync({ customFolders: wallpaper.customFolders, force: true });
        sendJson({
            ok: true,
            customFolders: wallpaper.customFolders,
            totalItems: items.length,
        });
        return true;
    }
    sendJson({ ok: false, error: `未知的目录操作: ${action}` }, 400);
    return true;
}
async function serveWallpaperMedia(state, { url, sendJson, req, res }) {
    const { readWallpaperState, catalog, resolveEffectiveActiveItem, streamFileWithRange } = state;
    const wp = await readWallpaperState();
    const { prism, items } = await catalog.scanAsync({ customFolders: wp.customFolders });
    const reqId = String(url.searchParams.get('id') || '').trim();
    const slot = String(url.searchParams.get('slot') || 'primary')
        .trim()
        .toLowerCase();
    const slideIndex = Number(url.searchParams.get('index')) || 0;
    const item = reqId
        ? items.find(candidate => candidate.id === reqId)
        : resolveEffectiveActiveItem(wp, prism, items);
    if (!item) {
        sendJson({ ok: false, error: '未找到请求的壁纸条目' }, 404);
        return true;
    }
    const target = catalog.resolveMediaTarget(item, { slot, slideIndex });
    const st = target?.filePath ? await fs.promises.stat(target.filePath).catch(() => null) : null;
    if (!target || !st) {
        sendJson({ ok: false, error: '该壁纸没有可用的媒体文件或预览图' }, 404);
        return true;
    }
    if (!st.isFile() || st.size <= 0) {
        sendJson({ ok: false, error: '壁纸媒体文件不可读' }, 404);
        return true;
    }
    // 1. MCP 内嵌控制台按块直读传输 (?chunked=1 & ?chunk=N)
    const wantChunked = url.searchParams.get('chunked') === '1';
    const chunkParam = url.searchParams.get('chunk');
    if (wantChunked || chunkParam !== null) {
        if (st.size > MAX_MCP_CHUNKED_VIDEO_BYTES) {
            sendJson({
                ok: false,
                tooLargeForMcp: true,
                bytes: st.size,
                hasPreview: Boolean(item._fs?.previewAbs),
                error: target.mediaKind === 'video'
                    ? '大体积视频壁纸 (>36MB) 在内嵌面板已自动降级为封面/透出模式，在系统浏览器打开可享 4K 零缓冲流式播放'
                    : '大体积壁纸素材 (>36MB) 在内嵌面板已自动降级为封面预览，在系统浏览器打开可完整加载',
            });
            return true;
        }
        const totalChunks = Math.max(1, Math.ceil(st.size / MCP_CHUNK_RAW_BYTES));
        if (chunkParam !== null) {
            const idx = Number(chunkParam);
            if (!Number.isInteger(idx) || idx < 0 || idx >= totalChunks) {
                sendJson({ ok: false, error: '无效的分块索引' }, 400);
                return true;
            }
            const offset = idx * MCP_CHUNK_RAW_BYTES;
            const len = Math.min(MCP_CHUNK_RAW_BYTES, st.size - offset);
            const sliceBuf = await readWallpaperChunk(target.filePath, offset, len);
            sendJson({
                ok: true,
                chunk: idx,
                totalChunks,
                mimeType: target.mime,
                mediaKind: target.mediaKind,
                data: sliceBuf.toString('base64'),
            });
            return true;
        }
        sendJson({
            ok: true,
            chunked: true,
            totalChunks,
            bytes: st.size,
            mimeType: target.mime,
            mediaKind: target.mediaKind,
            title: item.title,
            ...(totalChunks === 1 && target.mediaKind === 'image'
                ? { inlineData: (await fs.promises.readFile(target.filePath)).toString('base64') }
                : {}),
        });
        return true;
    }
    // 2. 标准 HTTP / Sidecar 二进制流式传输（支持 HTTP 206 Partial Content 视频拖动与循环）
    await streamFileWithRange(req, res, target.filePath, {
        mime: target.mime,
        cacheControl: slot === 'preview' ? 'private, max-age=300' : 'private, no-cache',
        etagPrefix: 'wp',
    }, st);
    return true;
}
export function createWallpaperRoutes(ctx) {
    const state = createWallpaperStore(ctx);
    const serveWebWallpaper = createWebWallpaperHandler(state);
    return async function handleWallpaperRoutes(req, res, url, { readBody, sendJson }) {
        if (!url.pathname.startsWith('/api/ui-prefs/wallpaper'))
            return false;
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return true;
        }
        const request = { req, res, url, sendJson, readBody };
        if (req.method === 'GET' && url.pathname === '/api/ui-prefs/wallpaper/status')
            return wallpaperStatus(state, request);
        if (req.method === 'GET' && url.pathname === '/api/ui-prefs/wallpaper/library')
            return listWallpapers(state, request);
        if (req.method === 'POST' && url.pathname === '/api/ui-prefs/wallpaper/apply')
            return applyWallpaper(state, request);
        if (req.method === 'POST' && url.pathname === '/api/ui-prefs/wallpaper/folders')
            return editWallpaperFolders(state, request);
        if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/api/ui-prefs/wallpaper/media')
            return serveWallpaperMedia(state, request);
        if (await serveWebWallpaper(request))
            return true;
        sendJson({ ok: false, error: '未知的动态壁纸接口' }, 404);
        return true;
    };
}
