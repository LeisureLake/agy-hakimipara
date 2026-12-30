import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WEB_ASSET_MIMES, bundleWebWallpaperHtml, injectWebWallpaperShimIntoHtml, resolveFencedPath, } from '../wallpaper-engine.js';
import { readWallpaperChunk } from './routes-wallpaper-routes-services.js';
const MCP_WEB_BUNDLE_CHUNK_BYTES = 384 * 1024; // Web 壁纸分块 384KB UTF-8（约 512KB Base64，远离 MCP JSON-RPC 行长上限）
const MAX_MCP_WEB_BUNDLE_BYTES = 24 * 1024 * 1024; // 内嵌 MCP Web 壁纸分块上限 24MB
const MAX_MCP_WEB_ASSET_BYTES = 16 * 1024 * 1024; // 内嵌 MCP Web 壁纸按需资源单文件上限 16MB
const WEB_BUNDLE_CACHE_MAX = 4;
const WEB_BUNDLE_CACHE_TTL_MS = 2 * 60 * 1000;
const WEB_SITE_SESSION_MAX = 16;
const WEB_SITE_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const WEB_SITE_PATH_RE = /^\/api\/ui-prefs\/wallpaper\/web-site\/([0-9a-f]{48})(?:\/(.*))?$/i;
const WEB_SITE_HTML_CSP = "default-src 'self' data: blob: https: http:; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; style-src 'self' 'unsafe-inline' data: blob: https: http:; img-src 'self' data: blob: https: http:; media-src 'self' data: blob: https: http:; font-src 'self' data: blob: https: http:; connect-src 'self' data: blob: https: http:; worker-src 'self' blob:; frame-ancestors 'self' plugin: vscode-webview: file: http://127.0.0.1:* http://localhost:*;";
async function canonicalWallpaperPath(file) {
    if (!file)
        return '';
    try {
        return await fs.promises.realpath(file);
    }
    catch (cause) {
        if (cause?.code !== 'ENOENT') {
            fallbackChannel.publish('wallpaper-web:lookup:realpath', cause);
        }
        return '';
    }
}
function createWebState(store) {
    const webBundleCache = new Map();
    const webSiteSessions = new Map(); // capToken -> { token, itemId, projectDir, entryRelPath, entryAbs, wireProps, title, expiresAt }
    function pruneExpiredWebSiteSessions(now = Date.now()) {
        for (const [tok, sess] of webSiteSessions.entries()) {
            if (!sess || sess.expiresAt <= now)
                webSiteSessions.delete(tok);
        }
        while (webSiteSessions.size > WEB_SITE_SESSION_MAX) {
            const oldest = webSiteSessions.keys().next().value;
            if (oldest === undefined)
                break;
            webSiteSessions.delete(oldest);
        }
    }
    async function mintWebSiteSession(item) {
        const [projectDir, entryAbs] = await Promise.all([
            canonicalWallpaperPath(item?._fs?.projectDir),
            canonicalWallpaperPath(item?._fs?.primaryAbs),
        ]);
        if (!projectDir || !entryAbs)
            return null;
        const entryRelPath = path.relative(projectDir, entryAbs).replace(/\\/g, '/');
        if (!entryRelPath || entryRelPath.startsWith('..') || path.isAbsolute(entryRelPath))
            return null;
        const now = Date.now();
        pruneExpiredWebSiteSessions(now);
        for (const [tok, sess] of webSiteSessions.entries()) {
            if (sess.itemId === item.id &&
                sess.projectDir === projectDir &&
                sess.entryAbs === entryAbs &&
                sess.expiresAt > now + 60_000) {
                sess.wireProps = item.wireProps || {};
                sess.title = item.title || '';
                sess.expiresAt = now + WEB_SITE_SESSION_TTL_MS;
                webSiteSessions.delete(tok);
                webSiteSessions.set(tok, sess);
                return sess;
            }
        }
        const token = crypto.randomBytes(24).toString('hex');
        const sess = {
            token,
            itemId: item.id,
            projectDir,
            entryRelPath,
            entryAbs,
            wireProps: item.wireProps || {},
            title: item.title || '',
            expiresAt: now + WEB_SITE_SESSION_TTL_MS,
        };
        webSiteSessions.set(token, sess);
        pruneExpiredWebSiteSessions(now);
        return sess;
    }
    async function getCachedWebBundleBuffer(item) {
        let sig = String(item.id || '');
        try {
            const st = await fs.promises.stat(item._fs?.primaryAbs || '');
            sig += `:${st.mtimeMs}:${st.size}`;
        }
        catch (cause) {
            fallbackChannel.publish('routes.wallpaper-routes:lookup:getCachedWebBundleBuffer.statSync', cause);
        }
        const now = Date.now();
        const hit = webBundleCache.get(sig);
        if (hit && now - hit.at < WEB_BUNDLE_CACHE_TTL_MS) {
            webBundleCache.delete(sig);
            webBundleCache.set(sig, hit);
            return hit;
        }
        const html = bundleWebWallpaperHtml(item);
        const buf = Buffer.from(html, 'utf8');
        const entry = { at: now, html, buf };
        webBundleCache.set(sig, entry);
        while (webBundleCache.size > WEB_BUNDLE_CACHE_MAX) {
            const oldestKey = webBundleCache.keys().next().value;
            if (oldestKey === undefined)
                break;
            webBundleCache.delete(oldestKey);
        }
        return entry;
    }
    return {
        ...store,
        pruneExpiredWebSiteSessions,
        mintWebSiteSession,
        webSiteSessions,
        getCachedWebBundleBuffer,
    };
}
function encodeUrlRelPath(relPath) {
    return String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .split('/')
        .filter(Boolean)
        .map((seg) => encodeURIComponent(seg))
        .join('/');
}
function decodeUrlRelPath(rawRel) {
    const clean = String(rawRel || '').replace(/^\/+/, '');
    if (!clean)
        return '';
    const segs = clean.split('/');
    const decoded = [];
    for (const seg of segs) {
        if (!seg)
            continue;
        try {
            decoded.push(decodeURIComponent(seg));
        }
        catch {
            return null;
        }
    }
    return decoded.join('/');
}
async function serveWebSite(state, { req, res, url, sendJson }) {
    const { pruneExpiredWebSiteSessions, webSiteSessions, streamFileWithRange } = state;
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Range, Content-Type',
            'X-Content-Type-Options': 'nosniff',
        });
        res.end();
        return true;
    }
    const m = WEB_SITE_PATH_RE.exec(url.pathname);
    const capToken = String(m?.[1] || '').toLowerCase();
    const rawRel = String(m?.[2] || '');
    const now = Date.now();
    pruneExpiredWebSiteSessions(now);
    const sess = webSiteSessions.get(capToken);
    if (!sess || sess.expiresAt <= now) {
        sendJson({ ok: false, error: '无效或已过期的 Web 壁纸访问会话' }, 404);
        return true;
    }
    sess.expiresAt = now + WEB_SITE_SESSION_TTL_MS;
    const decodedRel = decodeUrlRelPath(rawRel);
    if (decodedRel === null) {
        sendJson({ ok: false, error: '无效的资源路径编码' }, 400);
        return true;
    }
    const wantRel = decodedRel || sess.entryRelPath;
    let targetAbs = resolveFencedPath(sess.projectDir, wantRel);
    if (targetAbs) {
        try {
            if ((await fs.promises.stat(targetAbs)).isDirectory()) {
                targetAbs = resolveFencedPath(sess.projectDir, `${wantRel.replace(/\/+$/, '')}/index.html`);
            }
        }
        catch {
            targetAbs = null;
        }
    }
    if (!targetAbs) {
        sendJson({ ok: false, error: '未找到 Web 壁纸静态资源' }, 404);
        return true;
    }
    const ext = path.extname(targetAbs).toLowerCase();
    const isEntryHtml = targetAbs === sess.entryAbs;
    if (isEntryHtml) {
        try {
            const rawHtml = await fs.promises.readFile(targetAbs, 'utf8');
            const patched = injectWebWallpaperShimIntoHtml(rawHtml, { wireProps: sess.wireProps }, { srcdocProxy: false });
            const htmlBuf = Buffer.from(patched, 'utf8');
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Length': String(htmlBuf.length),
                'Cache-Control': 'private, no-cache',
                'Content-Security-Policy': WEB_SITE_HTML_CSP,
                'Access-Control-Allow-Origin': '*',
                'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer',
            });
            res.end(req.method === 'HEAD' ? undefined : htmlBuf);
        }
        catch (err) {
            sendJson({
                ok: false,
                error: `Web 壁纸入口读取失败：${err instanceof Error ? err.message : String(err)}`,
            }, 500, { safeError: true });
        }
        return true;
    }
    const mime = WEB_ASSET_MIMES[ext] || 'application/octet-stream';
    const served = await streamFileWithRange(req, res, targetAbs, {
        mime,
        cacheControl: 'private, max-age=300',
        etagPrefix: 'wpweb',
        extraHeaders: {
            'Access-Control-Allow-Origin': '*',
            'Referrer-Policy': 'no-referrer',
        },
    });
    if (!served) {
        sendJson({ ok: false, error: 'Web 壁纸静态资源不可读' }, 404);
    }
    return true;
}
async function openWebEntry(state, { url, sendJson }) {
    const { readWallpaperState, catalog, resolveEffectiveActiveItem, mintWebSiteSession } = state;
    const wp = await readWallpaperState();
    const { prism, items } = await catalog.scanAsync({ customFolders: wp.customFolders });
    const reqId = String(url.searchParams.get('id') || '').trim();
    const item = reqId
        ? items.find(candidate => candidate.id === reqId)
        : resolveEffectiveActiveItem(wp, prism, items);
    if (!item) {
        sendJson({ ok: false, error: '未找到对应的 Web 壁纸' }, 404);
        return true;
    }
    if (item.kind !== 'web') {
        sendJson({ ok: false, error: '所选壁纸不是 Web 网页类型' }, 400);
        return true;
    }
    const sess = await mintWebSiteSession(item);
    if (!sess) {
        sendJson({ ok: false, error: 'Web 壁纸工程入口文件不可用' }, 404);
        return true;
    }
    const entryUrl = `/api/ui-prefs/wallpaper/web-site/${sess.token}/${encodeUrlRelPath(sess.entryRelPath)}`;
    sendJson({
        ok: true,
        id: item.id,
        title: item.title,
        entryUrl,
    });
    return true;
}
async function serveWebAsset(state, { url, sendJson, req, res }) {
    const { readWallpaperState, catalog, resolveEffectiveActiveItem, streamFileWithRange, MCP_CHUNK_RAW_BYTES, } = state;
    const wp = await readWallpaperState();
    const { prism, items } = await catalog.scanAsync({ customFolders: wp.customFolders });
    const reqId = String(url.searchParams.get('id') || '').trim();
    const rawPath = String(url.searchParams.get('path') || '').trim();
    if (!rawPath) {
        sendJson({ ok: false, error: '缺少相对资源路径参数 path' }, 400);
        return true;
    }
    const item = reqId
        ? items.find(candidate => candidate.id === reqId)
        : resolveEffectiveActiveItem(wp, prism, items);
    if (!item || item.kind !== 'web' || !item._fs?.projectDir || !item._fs?.primaryAbs) {
        sendJson({ ok: false, error: '未找到对应的 Web 壁纸' }, 404);
        return true;
    }
    const [project, entry] = await Promise.all([
        canonicalWallpaperPath(item._fs.projectDir),
        canonicalWallpaperPath(item._fs.primaryAbs),
    ]);
    const projectDir = project || item._fs.projectDir;
    const entryDir = path.dirname(entry || item._fs.primaryAbs);
    const cleanRel = rawPath.split('#')[0].split('?')[0].replace(/\\/g, '/').trim();
    const candidates = [cleanRel];
    try {
        const dec = decodeURIComponent(cleanRel);
        if (dec && dec !== cleanRel)
            candidates.push(dec);
    }
    catch (cause) {
        fallbackChannel.publish('routes.wallpaper-routes:lookup:handleWallpaperRoutes.decodeURIComponent', cause);
    }
    let targetAbs = null;
    for (const c of candidates) {
        if (!c || path.isAbsolute(c) || /^[A-Za-z]:/.test(c))
            continue;
        const relFromEntry = path.relative(projectDir, path.resolve(entryDir, c));
        const resolved = resolveFencedPath(projectDir, relFromEntry) || resolveFencedPath(projectDir, c);
        if (resolved) {
            targetAbs = resolved;
            break;
        }
    }
    if (!targetAbs) {
        sendJson({ ok: false, error: '未找到对应的 Web 壁纸相对资源' }, 404);
        return true;
    }
    let st;
    try {
        st = await fs.promises.stat(targetAbs);
    }
    catch {
        st = null;
    }
    if (!st || !st.isFile() || st.size <= 0) {
        sendJson({ ok: false, error: 'Web 壁纸资源不可读' }, 404);
        return true;
    }
    const ext = path.extname(targetAbs).toLowerCase();
    const mime = WEB_ASSET_MIMES[ext] || 'application/octet-stream';
    const wantChunked = url.searchParams.get('chunked') === '1';
    const chunkParam = url.searchParams.get('chunk');
    if (wantChunked || chunkParam !== null) {
        if (st.size > MAX_MCP_WEB_ASSET_BYTES) {
            sendJson({
                ok: false,
                tooLargeForMcp: true,
                bytes: st.size,
                error: '单张 Web 壁纸资源超过 16MB 限制',
            });
            return true;
        }
        const totalChunks = Math.max(1, Math.ceil(st.size / MCP_CHUNK_RAW_BYTES));
        if (chunkParam !== null) {
            const idx = Number(chunkParam);
            if (!Number.isInteger(idx) || idx < 0 || idx >= totalChunks) {
                sendJson({ ok: false, error: '无效的资源分块索引' }, 400);
                return true;
            }
            const offset = idx * MCP_CHUNK_RAW_BYTES;
            const len = Math.min(MCP_CHUNK_RAW_BYTES, st.size - offset);
            const sliceBuf = await readWallpaperChunk(targetAbs, offset, len);
            sendJson({
                ok: true,
                chunk: idx,
                totalChunks,
                mimeType: mime,
                data: sliceBuf.toString('base64'),
            });
            return true;
        }
        sendJson({
            ok: true,
            chunked: true,
            totalChunks,
            bytes: st.size,
            mimeType: mime,
            ...(totalChunks === 1 ? { inlineData: (await fs.promises.readFile(targetAbs)).toString('base64') } : {}),
        });
        return true;
    }
    await streamFileWithRange(req, res, targetAbs, {
        mime,
        cacheControl: 'private, max-age=300',
        etagPrefix: 'wpasset',
    }, st);
    return true;
}
async function sendWebBundle(state, { url, sendJson }) {
    const { readWallpaperState, catalog, resolveEffectiveActiveItem, getCachedWebBundleBuffer } = state;
    const wp = await readWallpaperState();
    const { prism, items } = await catalog.scanAsync({ customFolders: wp.customFolders });
    const reqId = String(url.searchParams.get('id') || '').trim();
    const item = reqId
        ? items.find(candidate => candidate.id === reqId)
        : resolveEffectiveActiveItem(wp, prism, items);
    if (!item) {
        sendJson({ ok: false, error: '未找到对应的 Web 壁纸' }, 404);
        return true;
    }
    if (item.kind !== 'web') {
        sendJson({ ok: false, error: '所选壁纸不是 Web 网页类型' }, 400);
        return true;
    }
    try {
        const wantChunked = url.searchParams.get('chunked') === '1';
        const chunkParam = url.searchParams.get('chunk');
        const bundled = await getCachedWebBundleBuffer(item);
        if (wantChunked || chunkParam !== null) {
            const totalBytes = bundled.buf.length;
            if (totalBytes > MAX_MCP_WEB_BUNDLE_BYTES) {
                sendJson({
                    ok: false,
                    tooLargeForMcp: true,
                    bytes: totalBytes,
                    hasPreview: Boolean(item._fs?.previewAbs),
                    error: '大体积 Web 交互壁纸 (>24MB) 在内嵌面板已自动降级为封面预览，在系统浏览器打开可完整渲染',
                });
                return true;
            }
            const totalChunks = Math.max(1, Math.ceil(totalBytes / MCP_WEB_BUNDLE_CHUNK_BYTES));
            if (chunkParam !== null) {
                const idx = Number(chunkParam);
                if (!Number.isInteger(idx) || idx < 0 || idx >= totalChunks) {
                    sendJson({ ok: false, error: '无效的 Web 壁纸分块索引' }, 400);
                    return true;
                }
                const offset = idx * MCP_WEB_BUNDLE_CHUNK_BYTES;
                const end = Math.min(totalBytes, offset + MCP_WEB_BUNDLE_CHUNK_BYTES);
                sendJson({
                    ok: true,
                    chunk: idx,
                    totalChunks,
                    data: bundled.buf.subarray(offset, end).toString('base64'),
                });
                return true;
            }
            sendJson({
                ok: true,
                chunked: true,
                id: item.id,
                title: item.title,
                totalChunks,
                bytes: totalBytes,
            });
            return true;
        }
        sendJson({
            ok: true,
            id: item.id,
            title: item.title,
            html: bundled.html,
        });
    }
    catch (err) {
        sendJson({ ok: false, error: `Web 壁纸打包失败：${err instanceof Error ? err.message : String(err)}` }, 500, { safeError: true });
    }
    return true;
}
export function createWebWallpaperHandler(store) {
    const state = createWebState(store);
    return function serveWebWallpaper(request) {
        const { req, url } = request;
        if ((req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') &&
            WEB_SITE_PATH_RE.test(url.pathname))
            return serveWebSite(state, request);
        if (req.method === 'GET' && url.pathname === '/api/ui-prefs/wallpaper/web-entry')
            return openWebEntry(state, request);
        if (req.method === 'GET' && url.pathname === '/api/ui-prefs/wallpaper/web-asset')
            return serveWebAsset(state, request);
        if (req.method === 'GET' && url.pathname === '/api/ui-prefs/wallpaper/web-bundle')
            return sendWebBundle(state, request);
        return false;
    };
}
