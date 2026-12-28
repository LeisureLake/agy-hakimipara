import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_WALLPAPER_PREFS, normalizeWallpaperPrefs } from '../wallpaper-engine.js';
import { sendImageFile } from '../routes/image-response.js';
import { MAX_UI_CUSTOM_BG_BYTES, UI_CUSTOM_BG_TYPES, DEFAULT_UI_PREFS, DEFAULT_UI_SIDEBAR, normalizeUiOptics, normalizeUiSidebar, normalizeUiPrefs, sniffUiBgMagic, findPersistedUiBgFile, atomicWriteBinaryFile, } from '../routes/console-admin-ui-prefs.js';
export async function handleUiPrefs(input) {
    const { req, sendJson, url, getWallpaperHandler, _res, readBody, STATE_DIR, readJsonSafe, DEFAULT_UI_OPTICS } = input;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (url.pathname.startsWith('/api/ui-prefs/wallpaper')) {
        return await getWallpaperHandler()(req, _res, url, { readBody, sendJson });
    }
    const uiPrefsPath = path.join(STATE_DIR, 'ui-prefs.json');
    if (req.method === 'GET' && url.pathname === '/api/ui-prefs') {
        const fileExists = fs.existsSync(uiPrefsPath);
        const raw = fileExists ? readJsonSafe(uiPrefsPath, null) : null;
        const persisted = Boolean(fileExists && raw && typeof raw === 'object' && !Array.isArray(raw));
        const prefs = normalizeUiPrefs(persisted ? raw : {}, DEFAULT_UI_PREFS);
        const optics = normalizeUiOptics(persisted ? raw?.optics : {}, DEFAULT_UI_OPTICS);
        const wallpaper = normalizeWallpaperPrefs(persisted ? raw?.wallpaper : {}, DEFAULT_WALLPAPER_PREFS);
        const sidebar = normalizeUiSidebar(persisted ? raw?.sidebar : {}, DEFAULT_UI_SIDEBAR);
        const bgInfo = findPersistedUiBgFile(STATE_DIR);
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
        return saveAppearance(input, uiPrefsPath);
    }
    if (req.method === 'GET' && url.pathname === '/api/ui-prefs/bg') {
        return readBackground(input, uiPrefsPath);
    }
    if (req.method === 'POST' && url.pathname === '/api/ui-prefs/bg') {
        return saveBackground(input, uiPrefsPath);
    }
    if ((req.method === 'POST' && url.pathname === '/api/ui-prefs/bg/clear') ||
        (req.method === 'DELETE' && url.pathname === '/api/ui-prefs/bg')) {
        return clearBackground(input, uiPrefsPath);
    }
    sendJson({ ok: false, error: '未知的外观偏好接口' }, 404);
    return true;
}
async function saveAppearance({ readBody, readJsonSafe, DEFAULT_UI_OPTICS, ROOT, readConfigObject, cfg, ctx, atomicWriteJson, log, STATE_DIR, sendJson }, uiPrefsPath) {
    const body = await readBody();
    const hasPrefsObj = Boolean(body && typeof body.prefs === 'object' && !Array.isArray(body.prefs));
    const bodyKeys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    const hasSubPrefsOnly = Boolean(!hasPrefsObj &&
        bodyKeys.length > 0 &&
        bodyKeys.every((k) => k === 'optics' || k === 'wallpaper' || k === 'sidebar' || k === 'featureToggles'));
    const incomingPrefs = hasPrefsObj ? body.prefs : hasSubPrefsOnly ? {} : body || {};
    const incomingOptics = body && typeof body.optics === 'object' && !Array.isArray(body.optics)
        ? body.optics
        : hasPrefsObj && typeof body.prefs.optics === 'object' && !Array.isArray(body.prefs.optics)
            ? body.prefs.optics
            : {};
    const prevRaw = fs.existsSync(uiPrefsPath) ? readJsonSafe(uiPrefsPath, null) : null;
    const prevPrefs = normalizeUiPrefs(prevRaw || {}, DEFAULT_UI_PREFS);
    const prevOptics = normalizeUiOptics(prevRaw?.optics || {}, DEFAULT_UI_OPTICS);
    const prevWallpaper = normalizeWallpaperPrefs(prevRaw?.wallpaper || {}, DEFAULT_WALLPAPER_PREFS);
    const prevSidebar = normalizeUiSidebar(prevRaw?.sidebar || {}, DEFAULT_UI_SIDEBAR);
    const nextPrefs = normalizeUiPrefs(incomingPrefs, prevPrefs);
    const nextOptics = normalizeUiOptics(incomingOptics, prevOptics);
    const nextWallpaper = body && typeof body.wallpaper === 'object' && !Array.isArray(body.wallpaper)
        ? normalizeWallpaperPrefs(body.wallpaper, prevWallpaper)
        : prevWallpaper;
    const nextSidebar = body && typeof body.sidebar === 'object' && !Array.isArray(body.sidebar)
        ? normalizeUiSidebar(body.sidebar, prevSidebar)
        : prevSidebar;
    if (body && body.featureToggles && typeof body.featureToggles === 'object' && !Array.isArray(body.featureToggles)) {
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
    const bgInfo = findPersistedUiBgFile(STATE_DIR);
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
async function readBackground({ STATE_DIR, readJsonSafe, url, _res, sendJson, req }, uiPrefsPath) {
    const bgInfo = findPersistedUiBgFile(STATE_DIR);
    const rawPrefs = fs.existsSync(uiPrefsPath) ? readJsonSafe(uiPrefsPath, null) : null;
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
async function saveBackground({ readBody, sendJson, STATE_DIR, readJsonSafe, DEFAULT_UI_OPTICS, atomicWriteJson, log }, uiPrefsPath) {
    const body = await readBody({ maxBytes: 14_000_000 });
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
    atomicWriteBinaryFile(targetBgPath, buf);
    for (const item of UI_CUSTOM_BG_TYPES) {
        if (item.ext === sniff.ext)
            continue;
        try {
            fs.rmSync(path.join(STATE_DIR, `ui-custom-bg.${item.ext}`), { force: true });
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.rmSync', cause);
        }
    }
    const prevRaw = fs.existsSync(uiPrefsPath) ? readJsonSafe(uiPrefsPath, null) : null;
    const prevPrefs = normalizeUiPrefs(prevRaw || {}, DEFAULT_UI_PREFS);
    const prevOptics = normalizeUiOptics(prevRaw?.optics || {}, DEFAULT_UI_OPTICS);
    const prevWallpaper = normalizeWallpaperPrefs(prevRaw?.wallpaper || {}, DEFAULT_WALLPAPER_PREFS);
    const prevSidebar = normalizeUiSidebar(prevRaw?.sidebar || {}, DEFAULT_UI_SIDEBAR);
    const incomingPrefs = body && typeof body.prefs === 'object' && !Array.isArray(body.prefs) ? body.prefs : {};
    const incomingOptics = body && typeof body.optics === 'object' && !Array.isArray(body.optics)
        ? body.optics
        : typeof incomingPrefs.optics === 'object' && !Array.isArray(incomingPrefs.optics)
            ? incomingPrefs.optics
            : {};
    const nextSidebar = body && typeof body.sidebar === 'object' && !Array.isArray(body.sidebar)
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
async function clearBackground({ STATE_DIR, readJsonSafe, DEFAULT_UI_OPTICS, atomicWriteJson, log, sendJson }, uiPrefsPath) {
    let removedCount = 0;
    for (const item of UI_CUSTOM_BG_TYPES) {
        const fp = path.join(STATE_DIR, `ui-custom-bg.${item.ext}`);
        try {
            if (fs.existsSync(fp)) {
                fs.rmSync(fp, { force: true });
                removedCount += 1;
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.rmSync', cause);
        }
    }
    let nextWallpaper = normalizeWallpaperPrefs({ mode: 'none', itemId: '' }, DEFAULT_WALLPAPER_PREFS);
    if (fs.existsSync(uiPrefsPath)) {
        const prevRaw = readJsonSafe(uiPrefsPath, null);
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
