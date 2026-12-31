import path from 'node:path';
import { inOrder } from '../v5/atomic-json-writer.js';
import { fallbackChannel, createRouteState } from '../v5/routes-extensions-and-stickers-services.js';
import { postExtensionsScheduler, postExtensionsReload, postExtensionsToggle, postExtensionsConfig, postExtensionsAction, getExtensionsSetupGuide, postExtensionsTestCommand, postExtensionsScaffold, } from '../v5/extension-controls.js';
import { postStickersAutoTag, getStickersOfficialPacks, postStickersOfficialPacksInstall, postStickersOfficialPacksUninstall, } from '../v5/sticker-official-packs.js';
import { syncQqFileBridgeMcpRegistration } from '../mcp-qq-file-bridge-shim.mjs';
import { sendChunkableImageJson } from './image-response.js';
import { handleExtensionMarket } from '../v5/extension-market-routes.js';
import { handleRefImages } from '../v5/ref-image-routes.js';
import { getStickersManage, postStickersUpdate, postStickersBatchAction, postStickersDelete, postStickersDedupScan, postStickersBatchImport, } from '../v5/sticker-operations.js';
import { detectStickerMime } from '../v5/media-request.js';
/**
 * 热插拔扩展与表情包批量运维 HTTP 路由模块 (src/routes/extensions-and-stickers.js)
 */
export { sendChunkableImageJson, JSON_IMAGE_INLINE_MAX_BYTES, JSON_IMAGE_CHUNK_BYTES, } from './image-response.js';
function readJsonBodyWithLimit(req, maxBytes = 20 * 1024 * 1024, timeoutMs = 30_000) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let settled = false;
        const timer = setTimeout(() => {
            finishErr(`读取请求超时 (${timeoutMs}ms)`);
            try {
                req.pause?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.extensions-and-stickers:fallback:readJsonBodyWithLimit.pause', cause);
            }
        }, timeoutMs);
        timer.unref?.();
        const cleanup = () => {
            clearTimeout(timer);
        };
        const finishErr = (msg) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            reject(new Error(msg));
        };
        req.on('data', (chunk) => {
            if (settled)
                return;
            total += chunk.length;
            if (total > maxBytes) {
                try {
                    req.pause?.();
                }
                catch (cause) {
                    fallbackChannel.publish('routes.extensions-and-stickers:fallback:readJsonBodyWithLimit.pause', cause);
                }
                finishErr(`请求体过大（上限 ${Math.round(maxBytes / (1024 * 1024))}MB）`);
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (settled)
                return;
            settled = true;
            cleanup();
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) {
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    reject(new Error('JSON 请求体必须是纯对象'));
                    return;
                }
                resolve(parsed);
            }
            catch {
                reject(new Error('JSON 请求体格式无效'));
            }
        });
        req.on('aborted', () => finishErr('请求已中止'));
        req.on('close', () => {
            if (!settled)
                finishErr('请求连接提前关闭');
        });
        req.on('error', (err) => finishErr(err?.message || '读取请求失败'));
    });
}
/**
 * 创建热插拔扩展与表情包运维路由处理器。
 * @param {object} ctx
 */
import { extensionHostControls } from '../extensions-loader.js';
export function createExtensionsAndStickersRoutes(ctx) {
    const state = createRouteState(ctx, readJsonBodyWithLimit);
    return async function handleExtensionsAndStickersRoutes(req, res, url, { readBody, sendJson }) {
        const isExtRoute = url.pathname === '/api/extensions' || url.pathname.startsWith('/api/extensions/');
        const isStickerOpsRoute = url.pathname === '/api/stickers/batch-import' ||
            url.pathname === '/api/stickers/dedup-scan' ||
            url.pathname === '/api/stickers/auto-tag' ||
            url.pathname === '/api/stickers/manage' ||
            url.pathname === '/api/stickers/image' ||
            url.pathname === '/api/stickers/update' ||
            url.pathname === '/api/stickers/delete' ||
            url.pathname === '/api/stickers/batch-action' ||
            url.pathname === '/api/stickers/official-packs' ||
            url.pathname === '/api/stickers/official-packs/install' ||
            url.pathname === '/api/stickers/official-packs/uninstall';
        const isRefImageRoute = url.pathname === '/api/ref-images' || url.pathname.startsWith('/api/ref-images/');
        if (!isExtRoute && !isStickerOpsRoute && !isRefImageRoute)
            return false;
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return true;
        }
        const request = { ...state, req, res, url, readBody, sendJson };
        if (isExtRoute)
            return handleExtensions(request);
        if (isRefImageRoute)
            return handleRefImages(request);
        return handleStickerLibrary(request) ?? handleStickerManagement(request);
    };
}
async function handleExtensions(request) {
    const { extensionManager, sendJson, req, url, readSchedulerSnapshot, readBody, cfg, persistSchedulerSettings, log, ROOT, ctx, } = request;
    if (!extensionManager) {
        sendJson({ ok: false, error: '扩展加载器未启用' }, 503);
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/extensions') {
        sendJson({
            ok: true,
            extensions: extensionManager.list(),
            stats: extensionManager.getStats(),
            scheduler: readSchedulerSnapshot(),
        });
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/extensions/scheduler') {
        sendJson({
            ok: true,
            scheduler: readSchedulerSnapshot(),
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/extensions/scheduler') {
        const body = await readBody();
        return inOrder(path.join(ROOT, 'config.json'), () => postExtensionsScheduler({
            readBody: async () => body,
            cfg,
            sendJson,
            extensionManager,
            persistSchedulerSettings,
            log,
        }));
    }
    const maybeSyncQqFileBridgeMcp = (targetId = '') => {
        if (targetId && targetId !== 'qq-file-bridge')
            return;
        try {
            const syncRes = syncQqFileBridgeMcpRegistration({ dataDir: ROOT, log });
            if (syncRes.updatedPaths.length > 0 &&
                typeof ctx?.discoverClientLanguageServer === 'function' &&
                typeof ctx?.callClientLsRpc === 'function') {
                Promise.resolve(ctx.discoverClientLanguageServer({ force: false }))
                    .then(async (ep) => {
                    if (!ep)
                        return;
                    for (const srvName of ['qq-file-bridge', 'agy-hakimipara_qq-file-bridge']) {
                        await ctx
                            .callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: srvName }, 3500)
                            .catch((cause) => fallbackChannel.publish('routes.extensions-and-stickers:fallback:maybeSyncQqFileBridgeMcp.callClientLsRpc', cause));
                    }
                })
                    .catch((cause) => fallbackChannel.publish('routes.extensions-and-stickers:fallback:maybeSyncQqFileBridgeMcp.then', cause));
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.extensions-and-stickers:fallback:maybeSyncQqFileBridgeMcp.syncQqFileBridgeMcpRegistration', cause);
        }
    };
    const post = req.method === 'POST' ? url.pathname : '';
    if (post === '/api/extensions/reload')
        return postExtensionsReload({ extensionManager, maybeSyncQqFileBridgeMcp, log, sendJson });
    if (post === '/api/extensions/toggle')
        return postExtensionsToggle({ readBody, extensionManager, sendJson, maybeSyncQqFileBridgeMcp, log });
    if (post === '/api/extensions/access') {
        const body = await readBody();
        const result = await extensionHostControls(extensionManager).setHostAccess(String(body?.id ?? ''), body?.granted, String(body?.fingerprint ?? ''));
        sendJson({ ...result, extensions: extensionManager.list(), stats: extensionManager.getStats() }, result.ok ? 200 : 400);
        return true;
    }
    if (post === '/api/extensions/config')
        return postExtensionsConfig({ readBody, sendJson, extensionManager, log });
    if (post === '/api/extensions/action')
        return postExtensionsAction({ readBody, sendJson, extensionManager });
    if (req.method === 'GET' && url.pathname === '/api/extensions/setup-guide')
        return getExtensionsSetupGuide({ url, sendJson, extensionManager });
    if (post === '/api/extensions/test-command')
        return postExtensionsTestCommand({ readBody, sendJson, extensionManager });
    if (post === '/api/extensions/scaffold')
        return postExtensionsScaffold({ readBody, extensionManager, sendJson, log });
    if (url.pathname.startsWith('/api/extensions/market/')) {
        return handleExtensionMarket({ ...request, maybeSyncQqFileBridgeMcp });
    }
    sendJson({ ok: false, error: 'not found' }, 404);
    return true;
}
function handleStickerLibrary(request) {
    const { req, url, readBody, syncStickerLibrary, getStickerEntries, readStickerImageBuffer, ctx, commitStickerEntries, sendJson, persistStickerEntriesStrict, removeUserLocalFile, log, scanLocalStickerEntries, cfg, } = request;
    if (req.method === 'POST' && url.pathname === '/api/stickers/batch-import')
        return postStickersBatchImport(request);
    if (req.method === 'POST' && url.pathname === '/api/stickers/dedup-scan')
        return postStickersDedupScan({
            readBody,
            syncStickerLibrary,
            getStickerEntries,
            readStickerImageBuffer,
            ctx,
            commitStickerEntries,
            sendJson,
            persistStickerEntriesStrict,
            removeUserLocalFile,
            log,
        });
    if (req.method === 'POST' && url.pathname === '/api/stickers/auto-tag')
        return postStickersAutoTag({
            ctx, cfg,
            readBody,
            syncStickerLibrary,
            getStickerEntries,
            readStickerImageBuffer,
            persistStickerEntriesStrict,
            log,
            sendJson,
        });
    // ── 全量表情可视化管理接口 (Issue #9) ──────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/stickers/manage')
        return getStickersManage({
            syncStickerLibrary,
            getStickerEntries,
            scanLocalStickerEntries,
            cfg,
            url,
            sendJson,
        });
    if (req.method === 'GET' && url.pathname === '/api/stickers/image')
        return getStickerImage(request);
    return undefined;
}
async function getStickerImage(request) {
    const { url, sendJson, getStickerEntries, scanLocalStickerEntries, readStickerImageBuffer, res } = request;
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) {
        sendJson({ ok: false, error: '缺少 id 参数' }, 400);
        return true;
    }
    const all = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
    let hit = all.find((e) => e && e.id === id);
    if (!hit && typeof scanLocalStickerEntries === 'function') {
        hit = (scanLocalStickerEntries({ forceIncludeBuiltin: true }) || []).find((e) => e && e.id === id);
    }
    if (!hit) {
        sendJson({ ok: false, error: `找不到表情 ${id}` }, 404);
        return true;
    }
    if (typeof readStickerImageBuffer !== 'function') {
        sendJson({ ok: false, error: '图片读取器未就绪' }, 503);
        return true;
    }
    try {
        const media = await readStickerImageBuffer(hit);
        const buf = media?.buffer;
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            sendJson({ ok: false, error: '图片内容为空' }, 404);
            return true;
        }
        const mime = detectStickerMime(buf);
        if (url.searchParams.get('format') === 'json') {
            sendChunkableImageJson({ url, sendJson, id, buffer: buf, mimeType: mime });
            return true;
        }
        res.writeHead(200, {
            'content-type': mime,
            'content-length': buf.length,
            'cache-control': 'private, max-age=300',
            'x-content-type-options': 'nosniff',
        });
        res.end(buf);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 404);
    }
    return true;
}
async function handleStickerManagement(request) {
    const { req, url, readBody, sendJson, getStickerEntries, scanLocalStickerEntries, persistStickerEntriesStrict, log, removeUserLocalFile, cfg, persistDisabledPacks, ctx, USER_STICKERS_DIR, installingOfficialPacks, syncStickerLibrary, saveStickerStoreSafe, } = request;
    if (req.method === 'POST' && url.pathname === '/api/stickers/update')
        return postStickersUpdate({
            readBody,
            sendJson,
            getStickerEntries,
            scanLocalStickerEntries,
            persistStickerEntriesStrict,
            log,
        });
    if (req.method === 'POST' && url.pathname === '/api/stickers/delete')
        return postStickersDelete({
            readBody,
            sendJson,
            getStickerEntries,
            persistStickerEntriesStrict,
            log,
            removeUserLocalFile,
        });
    if (req.method === 'POST' && url.pathname === '/api/stickers/batch-action')
        return postStickersBatchAction({
            readBody,
            sendJson,
            cfg,
            persistDisabledPacks,
            log,
            ctx,
            getStickerEntries,
            persistStickerEntriesStrict,
            removeUserLocalFile,
        });
    // ── 官方扩展表情包按需下载商店接口（独立 sticker-packs 分支 -> USER_STICKERS_DIR） ──
    if (req.method === 'GET' && url.pathname === '/api/stickers/official-packs')
        return getStickersOfficialPacks({ url, cfg, USER_STICKERS_DIR, ctx, sendJson, installingOfficialPacks });
    if (req.method === 'POST' && url.pathname === '/api/stickers/official-packs/install')
        return postStickersOfficialPacksInstall({
            readBody,
            sendJson,
            ctx,
            installingOfficialPacks,
            USER_STICKERS_DIR,
            cfg,
            persistDisabledPacks,
            syncStickerLibrary,
            saveStickerStoreSafe,
            scanLocalStickerEntries,
            getStickerEntries,
            persistStickerEntriesStrict,
            log,
        });
    if (req.method === 'POST' && url.pathname === '/api/stickers/official-packs/uninstall')
        return postStickersOfficialPacksUninstall({
            readBody,
            sendJson,
            installingOfficialPacks,
            ctx,
            getStickerEntries,
            persistStickerEntriesStrict,
            USER_STICKERS_DIR,
            cfg,
            persistDisabledPacks,
            log,
        });
    return false;
}
