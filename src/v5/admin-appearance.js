import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DEFAULT_WALLPAPER_PREFS, normalizeWallpaperPrefs } from '../wallpaper-engine.js';
import { sendImageFile } from './image-response.js';
import { MAX_UI_CUSTOM_BG_BYTES, UI_CUSTOM_BG_TYPES, DEFAULT_UI_PREFS, DEFAULT_UI_SIDEBAR, normalizeUiOptics, normalizeUiSidebar, normalizeUiPrefs, sniffUiBgMagic, } from './ui-preferences.js';
const pending = new Map();
async function inOrder(file, task) {
    const prior = pending.get(file);
    const current = prior ? prior.then(task, task) : task();
    pending.set(file, current);
    try {
        return await current;
    }
    finally {
        if (pending.get(file) === current)
            pending.delete(file);
    }
}
async function backgroundInfo(dir) {
    if (!dir)
        return null;
    const candidates = await Promise.all(UI_CUSTOM_BG_TYPES.map(async (item) => {
        const filePath = path.join(dir, `ui-custom-bg.${item.ext}`);
        try {
            const stat = await fs.promises.stat(filePath);
            if (stat.isFile() && stat.size > 0 && stat.size <= MAX_UI_CUSTOM_BG_BYTES) {
                return { ...item, filePath, bytes: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
            }
        }
        catch (cause) {
            if (cause.code !== 'ENOENT')
                fallbackChannel.publish('admin-appearance:stat', cause);
        }
        return null;
    }));
    return candidates.find(item => item !== null) ?? null;
}
async function loadPrefs(file) {
    try {
        const text = await fs.promises.readFile(file, 'utf8');
        const value = JSON.parse(text.replace(/^\uFEFF/, ''));
        return isSection(value) ? value : null;
    }
    catch (cause) {
        if (cause.code !== 'ENOENT')
            fallbackChannel.publish('admin-appearance:read', cause);
        return null;
    }
}
async function removeBackgrounds(dir, keep = '') {
    let removed = 0;
    for (const { ext } of UI_CUSTOM_BG_TYPES) {
        if (ext === keep)
            continue;
        try {
            await fs.promises.unlink(path.join(dir, `ui-custom-bg.${ext}`));
            removed++;
        }
        catch (cause) {
            if (cause.code !== 'ENOENT')
                fallbackChannel.publish('admin-appearance:unlink', cause);
        }
    }
    return removed;
}
export async function handleUiPrefs(input) {
    const { req, sendJson, url, getWallpaperHandler, _res, readBody, STATE_DIR, DEFAULT_UI_OPTICS } = input;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (url.pathname.startsWith('/api/ui-prefs/wallpaper')) {
        return await getWallpaperHandler()(req, _res, url, { readBody, sendJson });
    }
    const uiPrefsPath = path.join(STATE_DIR, 'ui-prefs.json');
    if (req.method === 'GET' && url.pathname === '/api/ui-prefs') {
        const [raw, bgInfo] = await inOrder(uiPrefsPath, () => Promise.all([loadPrefs(uiPrefsPath), backgroundInfo(STATE_DIR)]));
        const persisted = raw !== null;
        const prefs = normalizeUiPrefs(persisted ? raw : {}, DEFAULT_UI_PREFS);
        const optics = normalizeUiOptics(persisted ? raw?.optics : {}, DEFAULT_UI_OPTICS);
        const wallpaper = normalizeWallpaperPrefs(persisted ? raw?.wallpaper : {}, DEFAULT_WALLPAPER_PREFS);
        const sidebar = normalizeUiSidebar(persisted ? raw?.sidebar : {}, DEFAULT_UI_SIDEBAR);
        sendJson({
            ok: true,
            persisted,
            updatedAt: persisted ? Number(raw.updatedAt) || 0 : 0,
            hasCustomBg: Boolean(bgInfo),
            bgExt: bgInfo?.ext || '',
            bgMime: bgInfo?.mime || '',
            bgBytes: bgInfo?.bytes || 0,
            bgUpdatedAt: bgInfo?.mtimeMs || 0,
            prefs,
            optics,
            wallpaper,
            sidebar,
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/ui-prefs') {
        const body = await readBody();
        return inOrder(uiPrefsPath, () => saveAppearance(input, uiPrefsPath, body));
    }
    if (req.method === 'GET' && url.pathname === '/api/ui-prefs/bg') {
        return readBackground(input, uiPrefsPath);
    }
    if (req.method === 'POST' && url.pathname === '/api/ui-prefs/bg') {
        const body = await readBody({ maxBytes: 14_000_000 });
        return inOrder(uiPrefsPath, () => saveBackground(input, uiPrefsPath, body));
    }
    if ((req.method === 'POST' && url.pathname === '/api/ui-prefs/bg/clear') ||
        (req.method === 'DELETE' && url.pathname === '/api/ui-prefs/bg')) {
        return inOrder(uiPrefsPath, () => clearBackground(input, uiPrefsPath));
    }
    sendJson({ ok: false, error: '未知的外观偏好接口' }, 404);
    return true;
}
const sectionKeys = new Set(['optics', 'wallpaper', 'sidebar', 'featureToggles']);
function isSection(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
async function saveAppearance({ DEFAULT_UI_OPTICS, ROOT, readConfigObject, cfg, ctx, atomicWriteJson, log, STATE_DIR, sendJson }, uiPrefsPath, body) {
    // Legacy clients submit a flat preferences object. New clients send named
    // sections; partial updates must preserve the sections that were not supplied.
    const nested = isSection(body?.prefs) ? body.prefs : null;
    const keys = isSection(body) ? Object.keys(body) : [];
    const incomingPrefs = nested ?? (keys.every(key => sectionKeys.has(key)) ? {} : body);
    const incomingOptics = isSection(body?.optics) ? body.optics : nested?.optics;
    const prevRaw = await loadPrefs(uiPrefsPath);
    const prevPrefs = normalizeUiPrefs(prevRaw || {}, DEFAULT_UI_PREFS);
    const prevOptics = normalizeUiOptics(prevRaw?.optics || {}, DEFAULT_UI_OPTICS);
    const prevWallpaper = normalizeWallpaperPrefs(prevRaw?.wallpaper || {}, DEFAULT_WALLPAPER_PREFS);
    const prevSidebar = normalizeUiSidebar(prevRaw?.sidebar || {}, DEFAULT_UI_SIDEBAR);
    const nextPrefs = normalizeUiPrefs(incomingPrefs, prevPrefs);
    const nextOptics = normalizeUiOptics(incomingOptics, prevOptics);
    const nextWallpaper = isSection(body?.wallpaper)
        ? normalizeWallpaperPrefs(body.wallpaper, prevWallpaper)
        : prevWallpaper;
    const nextSidebar = isSection(body?.sidebar)
        ? normalizeUiSidebar(body.sidebar, prevSidebar)
        : prevSidebar;
    if (isSection(body?.featureToggles)) {
        const ft = body.featureToggles;
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        let cfgDirty = false;
        let biliToggleApplied = false;
        const applyBoolFlag = (key, applyFn) => {
            if (typeof ft[key] !== 'boolean')
                return;
            applyFn(ft[key]);
            cfgDirty = true;
        };
        applyBoolFlag('bilibili', (en) => {
            cfg.bilibili = { ...(cfg.bilibili ?? {}), enabled: en };
            file.bilibili = { ...(file.bilibili ?? {}), enabled: en };
            biliToggleApplied = true;
            try {
                ctx.scheduleBiliWatch?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-admin:fallback:handleConsoleAdminRoutes.scheduleBiliWatch', cause);
            }
        });
        applyBoolFlag('douyin', (en) => {
            cfg.douyin = { ...(cfg.douyin ?? {}), enabled: en };
            file.douyin = { ...(file.douyin ?? {}), enabled: en };
            try {
                if (!en)
                    ctx.douyinWatch?.stopAutonomousWatch?.('侧栏关闭抖音开关', { pauseBrowser: false });
                ctx.douyinWatch?.syncChatPoller?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.stopAutonomousWatch', cause);
            }
        });
        applyBoolFlag('ncm', (en) => {
            cfg.ncm = { ...(cfg.ncm ?? {}), enabled: en };
            file.ncm = { ...(file.ncm ?? {}), enabled: en };
            try {
                ctx.ncmTogether?.syncProcessHook?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.console-admin:fallback:handleConsoleAdminRoutes.syncProcessHook', cause);
            }
        });
        applyBoolFlag('slang', (en) => {
            cfg.slang = { ...(cfg.slang ?? {}), enabled: en };
            file.slang = { ...(file.slang ?? {}), enabled: en };
        });
        applyBoolFlag('wechat', (en) => {
            cfg.wechat = { ...(cfg.wechat ?? {}), enabled: en };
            file.wechat = { ...(file.wechat ?? {}), enabled: en };
            if (!en) {
                try {
                    ctx.whaleWechatAdapter?.stopAll?.();
                }
                catch (cause) {
                    fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.stopAll', cause);
                }
            }
        });
        if (cfgDirty)
            atomicWriteJson(configFile, file);
        if (biliToggleApplied) {
            const refreshFn = ctx.refreshClientLsOnebotMcp || ((opts) => import('../client-ls-runner.js').then((m) => m.refreshClientLsOnebotMcp?.(opts)));
            Promise.resolve(refreshFn({
                fetchImpl: ctx.fetchImpl || fetch,
                log,
                ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
            })).catch((cause) => fallbackChannel.publish('v5.admin-appearance:write:saveAppearance.resolve', cause));
        }
    }
    const updatedAt = Date.now();
    atomicWriteJson(uiPrefsPath, {
        ...nextPrefs,
        optics: nextOptics,
        wallpaper: nextWallpaper,
        sidebar: nextSidebar,
        updatedAt,
    });
    const bgInfo = await backgroundInfo(STATE_DIR);
    sendJson({
        ok: true,
        persisted: true,
        updatedAt,
        hasCustomBg: Boolean(bgInfo),
        prefs: nextPrefs,
        optics: nextOptics,
        wallpaper: nextWallpaper,
        sidebar: nextSidebar,
    });
    return true;
}
async function readBackground({ STATE_DIR, url, _res, sendJson, req }, uiPrefsPath) {
    const [rawPrefs, bgInfo] = await inOrder(uiPrefsPath, () => Promise.all([loadPrefs(uiPrefsPath), backgroundInfo(STATE_DIR)]));
    const prefs = normalizeUiPrefs(rawPrefs || {}, DEFAULT_UI_PREFS);
    const wantRaw = url.searchParams.get('raw') === '1';
    if (!bgInfo) {
        if (wantRaw && typeof _res?.writeHead === 'function') {
            _res.writeHead(404, {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store',
            });
            _res.end(JSON.stringify({ ok: false, hasBg: false, error: '尚未设置自定义背景' }));
            return true;
        }
        sendJson({
            ok: true,
            hasBg: false,
            mimeType: '',
            ext: '',
            bytes: 0,
            fileName: '',
            dataUrl: '',
        });
        return true;
    }
    const extraMeta = { hasBg: true, updatedAt: bgInfo.mtimeMs };
    try {
        await sendImageFile({
            req,
            res: _res,
            path: bgInfo.filePath,
            url,
            sendJson,
            extraMeta,
            cacheControl: 'no-store',
            maxBytes: MAX_UI_CUSTOM_BG_BYTES,
            asJson: !(wantRaw && typeof _res?.writeHead === 'function'),
            inline: url.searchParams.get('chunked') !== '1' && !url.searchParams.has('chunk'),
            detectMime: (header) => {
                const sniff = sniffUiBgMagic(header);
                if (!sniff)
                    return '';
                extraMeta.ext = sniff.ext;
                extraMeta.fileName = prefs.fileName || 'ui-custom-bg.' + sniff.ext;
                return sniff.mime;
            },
        });
    }
    catch {
        sendJson({
            ok: true,
            hasBg: false,
            mimeType: '',
            ext: '',
            bytes: 0,
            fileName: '',
            dataUrl: '',
        });
    }
    return true;
}
async function saveBackground({ sendJson, STATE_DIR, DEFAULT_UI_OPTICS, atomicWriteJson, log }, uiPrefsPath, body) {
    const rawDataUrl = typeof body?.dataUrl === 'string' ? body.dataUrl.trim() : '';
    if (!rawDataUrl) {
        sendJson({ ok: false, error: 'dataUrl 不能为空' }, 400);
        return true;
    }
    const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\r\n\s]+)$/i.exec(rawDataUrl);
    if (!match) {
        sendJson({ ok: false, error: '仅支持 PNG / JPG / WebP / GIF 格式的 Base64 DataURL 图片' }, 400);
        return true;
    }
    const declaredMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const cleanB64 = match[2].replace(/\s+/g, '');
    if (!cleanB64 || cleanB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64)) {
        sendJson({ ok: false, error: '图片 Base64 编码格式无效' }, 400);
        return true;
    }
    const approxBytes = Math.floor((cleanB64.length * 3) / 4) - (cleanB64.endsWith('==') ? 2 : cleanB64.endsWith('=') ? 1 : 0);
    if (approxBytes > MAX_UI_CUSTOM_BG_BYTES) {
        sendJson({ ok: false, error: '自定义背景图片不能超过 8MB' }, 413);
        return true;
    }
    const buf = Buffer.from(cleanB64, 'base64');
    if (!buf.length) {
        sendJson({ ok: false, error: '图片内容不能为空' }, 400);
        return true;
    }
    if (buf.length > MAX_UI_CUSTOM_BG_BYTES) {
        sendJson({ ok: false, error: '自定义背景图片不能超过 8MB' }, 413);
        return true;
    }
    const sniff = sniffUiBgMagic(buf);
    if (!sniff) {
        sendJson({ ok: false, error: '图片文件头魔数校验未通过，仅支持真实 PNG / JPG / WebP / GIF 图片' }, 400);
        return true;
    }
    if (sniff.mime !== declaredMime) {
        sendJson({
            ok: false,
            error: `图片声明类型 (${declaredMime}) 与文件头实际格式 (${sniff.mime}) 不一致`,
        }, 400);
        return true;
    }
    const targetBgPath = path.join(STATE_DIR, `ui-custom-bg.${sniff.ext}`);
    await fs.promises.mkdir(STATE_DIR, { recursive: true });
    const tmp = targetBgPath + '.' + randomUUID() + '.tmp';
    try {
        await fs.promises.writeFile(tmp, buf, { mode: 0o600 });
        await fs.promises.rename(tmp, targetBgPath);
    }
    catch (cause) {
        await fs.promises.rm(tmp, { force: true }).catch(err => fallbackChannel.publish('admin-appearance:cleanup', err));
        throw cause;
    }
    await removeBackgrounds(STATE_DIR, sniff.ext);
    const prevRaw = await loadPrefs(uiPrefsPath);
    const prevPrefs = normalizeUiPrefs(prevRaw || {}, DEFAULT_UI_PREFS);
    const prevOptics = normalizeUiOptics(prevRaw?.optics || {}, DEFAULT_UI_OPTICS);
    const prevWallpaper = normalizeWallpaperPrefs(prevRaw?.wallpaper || {}, DEFAULT_WALLPAPER_PREFS);
    const prevSidebar = normalizeUiSidebar(prevRaw?.sidebar || {}, DEFAULT_UI_SIDEBAR);
    const incomingPrefs = isSection(body?.prefs) ? body.prefs : {};
    const incomingOptics = isSection(body?.optics) ? body.optics : incomingPrefs.optics;
    const nextSidebar = isSection(body?.sidebar)
        ? normalizeUiSidebar(body.sidebar, prevSidebar)
        : prevSidebar;
    const nextFileName = typeof body?.fileName === 'string'
        ? body.fileName
        : typeof incomingPrefs.fileName === 'string'
            ? incomingPrefs.fileName
            : prevPrefs.fileName || `ui-custom-bg.${sniff.ext}`;
    const nextPrefs = normalizeUiPrefs({ ...incomingPrefs, fileName: nextFileName }, prevPrefs);
    const nextOptics = normalizeUiOptics(incomingOptics, prevOptics);
    const nextWallpaper = normalizeWallpaperPrefs({ ...prevWallpaper, mode: 'upload', itemId: '' }, prevWallpaper);
    const updatedAt = Date.now();
    atomicWriteJson(uiPrefsPath, {
        ...nextPrefs,
        optics: nextOptics,
        wallpaper: nextWallpaper,
        sidebar: nextSidebar,
        updatedAt,
    });
    log?.(`控制台：已保存自定义背景图片 (${sniff.ext}, ${Math.round(buf.length / 1024)} KB)`);
    sendJson({
        ok: true,
        hasBg: true,
        hasCustomBg: true,
        ext: sniff.ext,
        mimeType: sniff.mime,
        bytes: buf.length,
        fileName: nextPrefs.fileName,
        updatedAt,
        prefs: nextPrefs,
        optics: nextOptics,
        wallpaper: nextWallpaper,
        sidebar: nextSidebar,
    });
    return true;
}
async function clearBackground({ STATE_DIR, DEFAULT_UI_OPTICS, atomicWriteJson, log, sendJson }, uiPrefsPath) {
    const removedCount = await removeBackgrounds(STATE_DIR);
    let nextWallpaper = normalizeWallpaperPrefs({ mode: 'none', itemId: '' }, DEFAULT_WALLPAPER_PREFS);
    const prevRaw = await loadPrefs(uiPrefsPath);
    if (prevRaw) {
        const nextPrefs = normalizeUiPrefs({ ...(prevRaw || {}), fileName: '' }, DEFAULT_UI_PREFS);
        const prevOptics = normalizeUiOptics(prevRaw?.optics || {}, DEFAULT_UI_OPTICS);
        const prevWallpaper = normalizeWallpaperPrefs(prevRaw?.wallpaper || {}, DEFAULT_WALLPAPER_PREFS);
        const prevSidebar = normalizeUiSidebar(prevRaw?.sidebar || {}, DEFAULT_UI_SIDEBAR);
        nextWallpaper = normalizeWallpaperPrefs({ ...prevWallpaper, mode: 'none', itemId: '' }, prevWallpaper);
        atomicWriteJson(uiPrefsPath, {
            ...nextPrefs,
            optics: prevOptics,
            wallpaper: nextWallpaper,
            sidebar: prevSidebar,
            updatedAt: Date.now(),
        });
    }
    if (removedCount > 0) {
        log?.('控制台：已清除自定义背景图片并恢复默认背景');
    }
    sendJson({ ok: true, cleared: removedCount > 0, hasCustomBg: false, wallpaper: nextWallpaper });
    return true;
}
