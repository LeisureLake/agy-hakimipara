import { fallbackChannel } from '../runtime-error-telemetry.js';
import { detectRefImageMime, MAX_REF_IMAGE_BYTES } from '../ref-image-lib.js';
import { sendImageFile, sendChunkableImageJson } from '../routes/image-response.js';
import { detectStickerMime } from './media-request.js';
function detectMarketImageMime(buf) {
    return detectStickerMime(buf) === 'image/gif' ? 'image/gif' : detectRefImageMime(buf);
}
export async function handleExtensionMarket(request) {
    const { extensionMarket, sendJson, req, url } = request;
    if (!extensionMarket) {
        sendJson({ ok: false, error: '插件市场未启用' }, 503);
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/extensions/market/list')
        return listExtensions(request);
    if (req.method === 'GET' && url.pathname === '/api/extensions/market/preview-image')
        return previewImage(request);
    if (req.method === 'GET' && url.pathname === '/api/extensions/market/progress')
        return getProgress(request);
    if (req.method === 'GET' && url.pathname === '/api/extensions/market/config')
        return getConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/config')
        return setConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/install')
        return installExtension(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/update-all')
        return updateAll(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/remove')
        return removeExtension(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/install-local')
        return installLocal(request);
    if (req.method === 'GET' && url.pathname === '/api/extensions/market/publish-config')
        return getPublishConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/publish-config')
        return setPublishConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/publish-verify')
        return verifyPublisher(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/publish-inspect')
        return inspectPackage(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/export')
        return exportPackage(request);
    if (req.method === 'POST' && url.pathname === '/api/extensions/market/publish-github')
        return publishToGitHub(request);
    sendJson({ ok: false, error: 'not found' }, 404);
    return true;
}
async function listExtensions(request) {
    const { url, extensionMarket, sendJson, extensionManager } = request;
    try {
        const force = url.searchParams.get('force') === '1';
        const moduleParam = String(url.searchParams.get('module') || '').trim();
        const data = await extensionMarket.list({ force, module: moduleParam });
        sendJson({
            ok: true,
            ...data,
            extensions: extensionManager.list(),
            stats: extensionManager.getStats(),
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 502);
    }
    return true;
}
async function previewImage(request) {
    const { url, extensionMarket, req, res, sendJson } = request;
    const source = url.searchParams.get('source') ?? '';
    const id = url.searchParams.get('id') ?? '';
    const key = url.searchParams.get('key') ?? '';
    try {
        const image = extensionMarket.getPreviewImage({ source, id, key });
        if (image && 'path' in image && image.path) {
            await sendImageFile({
                req,
                res,
                url,
                sendJson,
                id,
                path: image.path,
                expectedStat: image.stat,
                asJson: true,
                cacheControl: 'private, no-store',
                maxBytes: MAX_REF_IMAGE_BYTES,
                detectMime: detectMarketImageMime,
            });
            return true;
        }
        const buffer = image && 'buffer' in image ? image.buffer : null;
        const mimeType = buffer && buffer.length <= MAX_REF_IMAGE_BYTES && detectMarketImageMime(buffer);
        if (mimeType && buffer) {
            sendChunkableImageJson({ url, sendJson, id, buffer, mimeType });
            return true;
        }
    }
    catch (cause) {
        // 资源可能在热重载或切换目录时消失，响应中不暴露本地路径。
        fallbackChannel.publish('routes.extensions-and-stickers:notify:handleExtensionsAndStickersRoutes.sendImageFile', cause);
    }
    sendJson({ ok: false, error: '预览图片不可用' }, 404);
    return true;
}
async function getProgress(request) {
    const { sendJson, extensionMarket } = request;
    sendJson({ ok: true, progress: extensionMarket.getProgress() });
    return true;
}
async function getConfig(request) {
    const { sendJson, extensionMarket } = request;
    sendJson({ ok: true, config: extensionMarket.getMarketConfig() });
    return true;
}
async function setConfig(request) {
    const { readBody, extensionMarket, sendJson } = request;
    const body = await readBody();
    const res = extensionMarket.updateMarketConfig({
        ...(body?.sourceMode !== undefined ? { sourceMode: body.sourceMode } : {}),
        ...(body?.registryUrl !== undefined ? { registryUrl: body.registryUrl } : {}),
        ...(body?.allowRemoteImages !== undefined ? { allowRemoteImages: body.allowRemoteImages } : {}),
    });
    sendJson(res, res.ok ? 200 : res.status || 400);
    return true;
}
async function installExtension(request) {
    const { readBody, extensionMarket, sendJson, extensionManager } = request;
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    const confirmCapabilities = body?.confirmCapabilities === true;
    const res = await extensionMarket.install(id, {
        confirmCapabilities,
        approvalId: body?.approvalId ?? '',
    });
    if (res?.ok)
        request.maybeSyncQqFileBridgeMcp(id);
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok || res.needConfirm ? 200 : res.status || 400);
    return true;
}
async function updateAll(request) {
    const { extensionMarket, sendJson, extensionManager } = request;
    const res = await extensionMarket.updateAll();
    if (res?.ok)
        request.maybeSyncQqFileBridgeMcp();
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok ? 200 : res.status || 500);
    return true;
}
async function removeExtension(request) {
    const { readBody, extensionMarket, sendJson, extensionManager } = request;
    const body = await readBody();
    const id = String(body?.id ?? '').trim();
    const purge = body?.purge === true;
    const allowLocal = body?.allowLocal === true;
    const res = await extensionMarket.remove(id, { purge, allowLocal });
    if (res?.ok)
        request.maybeSyncQqFileBridgeMcp(id);
    sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok ? 200 : res.status || 400);
    return true;
}
async function installLocal(request) {
    const { req, readBody, extensionMarket, sendJson, extensionManager } = request;
    try {
        const body = typeof req?.on === 'function'
            ? await request.readJsonBodyWithLimit(req, 30 * 1024 * 1024, 45_000)
            : await readBody();
        const res = await extensionMarket.installLocal({
            ...(body?.zipBase64 !== undefined ? { zipBase64: body.zipBase64 } : {}),
            ...(body?.fileName !== undefined ? { fileName: body.fileName } : {}),
            ...(body?.files !== undefined ? { files: body.files } : {}),
            ...(body?.localPath !== undefined ? { localPath: body.localPath } : {}),
            ...(body?.remoteUrl !== undefined ? { remoteUrl: body.remoteUrl } : {}),
            ...(body?.overrideId !== undefined ? { overrideId: body.overrideId } : {}),
            ...(body?.overrideName !== undefined ? { overrideName: body.overrideName } : {}),
            ...(body?.overrideModule !== undefined ? { overrideModule: body.overrideModule } : {}),
            ...(body?.author !== undefined ? { author: body.author } : {}),
        }, {
            confirmCapabilities: body?.confirmCapabilities === true,
            approvalId: String(body?.approvalId || '').trim(),
            overwrite: body?.overwrite === true,
        });
        if (res?.ok)
            request.maybeSyncQqFileBridgeMcp(res.id || '');
        sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok || res.needConfirm || res.needOverwrite ? 200 : res.status || 400);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
    }
    return true;
}
async function getPublishConfig(request) {
    const { sendJson, extensionMarket } = request;
    sendJson(extensionMarket.getPublishConfig());
    return true;
}
async function setPublishConfig(request) {
    const { readBody, extensionMarket, sendJson } = request;
    const body = await readBody();
    const res = extensionMarket.updatePublishConfig({
        ...(body?.repo !== undefined ? { repo: body.repo } : {}),
        ...(body?.branch !== undefined ? { branch: body.branch } : {}),
        ...(body?.githubToken !== undefined ? { githubToken: body.githubToken } : {}),
        clearToken: body?.clearToken === true,
    });
    sendJson(res, res.ok ? 200 : res.status || 400);
    return true;
}
async function verifyPublisher(request) {
    const { readBody, extensionMarket, sendJson } = request;
    const body = await readBody();
    const res = await extensionMarket.verifyGithubAuth({
        githubToken: body?.githubToken,
        repo: body?.repo,
    });
    sendJson(res, res.ok ? 200 : res.status || 400);
    return true;
}
async function inspectPackage(request) {
    const { req, readBody, extensionMarket, sendJson, extensionManager } = request;
    try {
        const body = typeof req?.on === 'function'
            ? await request.readJsonBodyWithLimit(req, 30 * 1024 * 1024, 45_000)
            : await readBody();
        const id = String(body?.id || '').trim();
        const res = await extensionMarket.inspectForPublish(id, {
            patch: body?.patch || null,
            autoFix: body?.autoFix === true,
            persistChanges: body?.persistChanges === true,
            rawInput: body?.rawInput || null,
        });
        sendJson({
            ok: true,
            id: res.id,
            diskChanged: res.diskChanged,
            wasSingleFile: res.wasSingleFile,
            fileList: res.fileList,
            zipFileName: res.zipFileName,
            sha256: res.sha256,
            sizeBytes: res.sizeBytes,
            registryEntry: res.registryEntry,
            audit: res.audit,
            reviewMarkdown: res.reviewMarkdown,
            issueFallbackUrl: res.issueFallbackUrl,
            publishConfig: res.publishConfig,
            ...(res.diskChanged ? { extensions: extensionManager.list(), stats: extensionManager.getStats() } : {}),
        });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
    }
    return true;
}
async function exportPackage(request) {
    const { req, readBody, extensionMarket, sendJson } = request;
    try {
        const body = typeof req?.on === 'function'
            ? await request.readJsonBodyWithLimit(req, 30 * 1024 * 1024, 45_000)
            : await readBody();
        const id = String(body?.id || '').trim();
        const res = await extensionMarket.exportZipPackage(id, {
            patch: body?.patch || null,
            autoFix: body?.autoFix !== false,
            persistChanges: body?.persistChanges === true,
            rawInput: body?.rawInput || null,
        });
        sendJson(res);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400);
    }
    return true;
}
async function publishToGitHub(request) {
    const { req, readBody, extensionMarket, sendJson, extensionManager } = request;
    try {
        const body = typeof req?.on === 'function'
            ? await request.readJsonBodyWithLimit(req, 30 * 1024 * 1024, 45_000)
            : await readBody();
        const id = String(body?.id || '').trim();
        const res = await extensionMarket.publishToGithub(id, {
            mode: body?.mode === 'direct' ? 'direct' : 'pr',
            patch: body?.patch || null,
            autoFix: body?.autoFix !== false,
            githubToken: body?.githubToken || '',
            rememberToken: body?.rememberToken === true,
            repo: body?.repo || '',
            branch: body?.branch || '',
            allowSameVersionOverwrite: body?.allowSameVersionOverwrite === true,
            rawInput: body?.rawInput || null,
            sourceOnlyPr: typeof body?.sourceOnlyPr === 'boolean' ? body.sourceOnlyPr : 'auto',
        });
        sendJson({ ...res, extensions: extensionManager.list(), stats: extensionManager.getStats() }, res.ok ? 200 : res.status || 400);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, err?.status || 500);
    }
    return true;
}
