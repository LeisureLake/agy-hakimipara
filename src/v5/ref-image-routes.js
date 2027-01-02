import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildOutfitExtractionPrompt, detectRefImageMime, MAX_REF_IMAGE_BYTES, generateImageViaComfyUi, generateImageViaOpenAiCompat, normalizeRefTags, probeLocalComfyUi, probeOpenAiCompatModels, sanitizeRefText, validateLocalComfyUiUrl, } from '../ref-image-lib.js';
import { managedStudio, renderStudio } from './studio-fallback.js';
import { sendImageFile, sendChunkableImageJson, JSON_IMAGE_INLINE_MAX_BYTES, } from './image-response.js';
export async function handleRefImages(request) {
    const { refImageStore, sendJson, req, url } = request;
    if (!refImageStore) {
        sendJson({ ok: false, error: '参考图库尚未初始化' }, 503);
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/ref-images')
        return listRefImages(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images')
        return addRefImage(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/update')
        return updateRefImage(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/set-self')
        return setSelfImage(request);
    if (req.method === 'GET' && url.pathname === '/api/ref-images/studio-config')
        return getStudioConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/studio-config')
        return setStudioConfig(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/comfyui-test')
        return testComfyUi(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/openai-models')
        return getOpenAiModels(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/delete')
        return deleteRefImage(request);
    if (req.method === 'GET' && url.pathname === '/api/ref-images/image')
        return serveRefImage(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/test-match')
        return testRefMatch(request);
    if (req.method === 'POST' && url.pathname === '/api/ref-images/extract-outfit')
        return extractOutfit(request);
    sendJson({ ok: false, error: '未知的参考图库接口' }, 404);
    return true;
}
async function listRefImages(request) {
    const { refImageStore, sendJson } = request;
    const items = refImageStore.list();
    const enabledCount = items.filter((i) => i.enabled !== false && !i.missing).length;
    sendJson({ ok: true, items, total: items.length, enabledCount });
    return true;
}
async function addRefImage(request) {
    const { req, refImageStore, clearSelfRefShownSessions, log, sendJson } = request;
    try {
        const body = await request.readJsonBodyWithLimit(req, 15 * 1024 * 1024, 30_000);
        const item = refImageStore.add({
            ...(body?.name !== undefined ? { name: body.name } : {}),
            ...(body?.category !== undefined ? { category: body.category } : {}),
            isSelf: body?.isSelf === true,
            ...(body?.tags !== undefined ? { tags: body.tags } : {}),
            ...(body?.note !== undefined ? { note: body.note } : {}),
            ...(body?.dataBase64 !== undefined ? { dataBase64: body.dataBase64 } : {}),
            ...(body?.fileName !== undefined ? { fileName: body.fileName } : {}),
            ...(body?.priority !== undefined ? { priority: body.priority } : {}),
            ...(body?.enabled !== undefined ? { enabled: body.enabled } : {}),
        });
        if (item.isSelf)
            clearSelfRefShownSessions?.();
        log(`控制台：新增画图参考图 [${item.name}] (${item.category}${item.isSelf ? '/主角' : ''})，标签=${item.tags.join(',') || '无'}`);
        sendJson({ ok: true, item });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function updateRefImage(request) {
    const { readBody, refImageStore, clearSelfRefShownSessions, log, sendJson } = request;
    try {
        const body = await readBody();
        const item = refImageStore.update(body?.id ?? '', {
            ...(body?.name !== undefined ? { name: body.name } : {}),
            ...(body?.category !== undefined ? { category: body.category } : {}),
            ...(body?.isSelf !== undefined ? { isSelf: body.isSelf } : {}),
            ...(body?.tags !== undefined ? { tags: body.tags } : {}),
            ...(body?.note !== undefined ? { note: body.note } : {}),
            ...(body?.priority !== undefined ? { priority: body.priority } : {}),
            ...(body?.enabled !== undefined ? { enabled: body.enabled } : {}),
        });
        if (body?.isSelf !== undefined)
            clearSelfRefShownSessions?.();
        log(`控制台：更新画图参考图 ${item.id} (${item.name})`);
        sendJson({ ok: true, item });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function setSelfImage(request) {
    const { readBody, refImageStore, clearSelfRefShownSessions, log, sendJson } = request;
    try {
        const body = await readBody();
        const res = refImageStore.setSelf(body?.id ?? '');
        clearSelfRefShownSessions?.();
        log(res.selfId ? `控制台：已将参考图 ${res.selfId} 设为猫猫本人主设图` : '控制台：已恢复默认内置猫猫主设图');
        sendJson(res);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getStudioConfig(request) {
    const { sendJson, refImageStore } = request;
    sendJson({ ok: true, config: refImageStore.getStudioConfig({ maskSecret: true }) });
    return true;
}
async function setStudioConfig(request) {
    const { readBody, refImageStore, clearSelfRefShownSessions, log, sendJson } = request;
    try {
        const body = await readBody();
        const patch = body && typeof body === 'object' ? { ...body } : {};
        if (patch.provider === 'comfyui' ||
            (patch.comfyuiBaseUrl !== undefined && String(patch.comfyuiBaseUrl).trim())) {
            patch.comfyuiBaseUrl = validateLocalComfyUiUrl(patch.comfyuiBaseUrl || refImageStore.getStudioConfig({ maskSecret: false }).comfyuiBaseUrl);
        }
        if (patch.comfyuiWorkflowJson !== undefined && String(patch.comfyuiWorkflowJson || '').trim()) {
            let parsedWf;
            try {
                parsedWf = JSON.parse(String(patch.comfyuiWorkflowJson));
            }
            catch {
                throw new Error('自定义 ComfyUI 工作流 JSON 格式无效，请粘贴 ComfyUI Save (API Format) 导出的 JSON');
            }
            if (!parsedWf || typeof parsedWf !== 'object' || Array.isArray(parsedWf)) {
                throw new Error('自定义 ComfyUI 工作流 JSON 必须是节点对象');
            }
        }
        const next = refImageStore.updateStudioConfig(patch, {
            clearApiKey: body?.clearApiKey === true,
        });
        clearSelfRefShownSessions?.();
        log(`控制台：已更新 AGY 生图工作室配置 (provider=${next.provider}, autoSelfRef=${next.autoSelfRefInImages}, strategy=${next.proactiveStrategy})`);
        sendJson({ ok: true, config: next });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function testComfyUi(request) {
    const { readBody, refImageStore, sendJson } = request;
    try {
        const body = await readBody();
        const curCfg = refImageStore.getStudioConfig({ maskSecret: false });
        const targetUrl = String(body?.comfyuiBaseUrl || curCfg.comfyuiBaseUrl || '').trim();
        const probe = await probeLocalComfyUi({ baseUrl: targetUrl, timeoutMs: 5000 });
        sendJson(probe);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getOpenAiModels(request) {
    const { readBody, refImageStore, sendJson } = request;
    try {
        const body = await readBody();
        const curCfg = refImageStore.getStudioConfig({ maskSecret: false });
        const targetBase = String(body?.apiBaseUrl || curCfg.apiBaseUrl || '').trim();
        const targetKey = String(body?.apiKey || curCfg.apiKey || '').trim();
        const res = await probeOpenAiCompatModels({
            baseUrl: targetBase,
            apiKey: targetKey,
            timeoutMs: 12_000,
        });
        sendJson(res);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function deleteRefImage(request) {
    const { readBody, refImageStore, clearSelfRefShownSessions, log, sendJson } = request;
    try {
        const body = await readBody();
        const r = refImageStore.remove(body?.id ?? '');
        clearSelfRefShownSessions?.();
        log(`控制台：删除画图参考图 ${r.id}`);
        sendJson(r);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 404, { safeError: true });
    }
    return true;
}
async function serveRefImage(request) {
    const { url, sendJson, refImageStore, req, res } = request;
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) {
        sendJson({ ok: false, error: '缺少 id 参数' }, 400);
        return true;
    }
    try {
        if (refImageStore.resolveImageFile) {
            const file = await refImageStore.resolveImageFile(id);
            await sendImageFile({
                req,
                res,
                url,
                sendJson,
                id,
                path: file.path,
                mimeType: file.mimeType,
                maxBytes: MAX_REF_IMAGE_BYTES,
                detectMime: detectRefImageMime,
                cacheControl: 'private, max-age=300',
                asJson: url.searchParams.get('format')?.toLowerCase() === 'json',
            });
            return true;
        }
        const { buffer, mimeType } = refImageStore.readFileBuffer(id);
        if (String(url.searchParams.get('format') || '').toLowerCase() === 'json') {
            sendChunkableImageJson({ url, sendJson, id, buffer, mimeType });
            return true;
        }
        res.writeHead(200, {
            'content-type': mimeType,
            'content-length': buffer.length,
            'cache-control': 'private, max-age=300',
            'x-content-type-options': 'nosniff',
        });
        res.end(buffer);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 404, { safeError: true });
    }
    return true;
}
async function testRefMatch(request) {
    const { readBody, refImageStore, sendJson } = request;
    const body = await readBody();
    const text = String(body?.text ?? '');
    const hits = refImageStore.matchByText(text, { maxCount: 3 });
    sendJson({
        ok: true,
        items: hits.map((h) => ({
            id: h.id,
            name: h.name,
            tags: h.tags,
            matchedTags: h.matchedTags,
            note: h.note,
        })),
    });
    return true;
}
async function prepareOutfitRequest({ req, refImageStore, ROOT, readJsonBodyWithLimit }) {
    const body = await readJsonBodyWithLimit(req, 15 * 1024 * 1024, 60_000);
    let sourceBuf = null;
    let sourceEntry = null;
    const sourceRefId = sanitizeRefText(body?.sourceRefId, 64);
    if (sourceRefId) {
        const loaded = await refImageStore.readFileBuffer(sourceRefId, { async: true });
        sourceBuf = loaded.buffer;
        sourceEntry = loaded.entry;
    }
    else {
        const rawB64 = String(body?.dataBase64 ?? '').trim();
        if (!rawB64) {
            throw new Error('请先选择参考图卡片或上传一张带人物穿搭的图片');
        }
        const stripped = rawB64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
        const decoded = Buffer.from(stripped, 'base64');
        if (!Buffer.isBuffer(decoded) || decoded.length === 0) {
            throw new Error('仅支持有效的 PNG / JPG / WEBP 图片');
        }
        if (decoded.length > 10 * 1024 * 1024) {
            throw new Error('单张原图不能超过 10MB');
        }
        sourceBuf = decoded;
    }
    const mimeType = detectRefImageMime(sourceBuf);
    if (!mimeType) {
        throw new Error('仅支持有效的 PNG / JPG / WEBP 图片');
    }
    const referenceImages = [{ buffer: sourceBuf, mimeType }];
    const style = String(body?.style || 'flatlay').trim() || 'flatlay';
    const includeAccessories = body?.includeAccessories !== false;
    const extraHint = String(body?.extraHint || '').trim();
    const promptUsed = buildOutfitExtractionPrompt({ style, includeAccessories, extraHint });
    const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
    const outDir = ROOT
        ? path.join(ROOT, 'cat-workspace', 'outfit-extract')
        : path.join(os.tmpdir(), 'hakimi-outfit-extract');
    await fs.promises.mkdir(outDir, { recursive: true });
    return {
        body,
        sourceEntry,
        sourceRefId,
        referenceImages,
        style,
        includeAccessories,
        promptUsed,
        studioCfg,
        currentStudio: () => refImageStore.getStudioConfig({ maskSecret: false }),
        outDir,
    };
}
async function generateOutfit({ referenceImages, style, includeAccessories, promptUsed, studioCfg, currentStudio, outDir, }, extractImageImpl) {
    const useComfyUi = studioCfg?.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
    const useOpenAi = studioCfg?.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
    let engineLabel = 'Codex';
    let genRes;
    if (typeof extractImageImpl === 'function') {
        engineLabel = 'Custom';
        genRes = await extractImageImpl({
            prompt: promptUsed,
            referenceImages,
            outputDir: outDir,
            shape: '3:4 portrait',
            style,
            includeAccessories,
            studioConfig: studioCfg,
        });
    }
    else if (useComfyUi) {
        engineLabel = '本地 ComfyUI';
        genRes = await generateImageViaComfyUi({
            requiredReferenceCount: 1,
            baseUrl: studioCfg.comfyuiBaseUrl,
            checkpoint: studioCfg.comfyuiCheckpoint || '',
            negativePrompt: studioCfg.comfyuiNegativePrompt,
            steps: studioCfg.comfyuiSteps,
            cfg: studioCfg.comfyuiCfg,
            workflowJson: studioCfg.comfyuiWorkflowJson || '',
            prompt: promptUsed,
            referenceImages,
            shape: '3:4 portrait',
            outputDir: outDir,
            timeoutMs: 180_000,
        });
    }
    else if (useOpenAi) {
        engineLabel = 'OpenAI 兼容接口';
        genRes = await generateImageViaOpenAiCompat({
            requiredReferenceCount: 1,
            baseUrl: studioCfg.apiBaseUrl,
            authToken: studioCfg.apiKey,
            model: studioCfg.model || 'gpt-image-2.6-flare',
            prompt: promptUsed,
            referenceImages,
            shape: '3:4 portrait',
            outputDir: outDir,
            timeoutMs: 160_000,
        });
    }
    else {
        try {
            genRes = await renderStudio(managedStudio(studioCfg) ? studioCfg : { provider: 'codex' }, {
                prompt: promptUsed,
                referenceImages,
                requiredReferenceCount: 1,
                shape: '3:4 portrait',
                outputDir: outDir,
                timeoutMs: 135_000,
            }, undefined, currentStudio);
            engineLabel = genRes.engine;
        }
        catch (codexErr) {
            const msg = String(codexErr instanceof Error ? codexErr.message : codexErr);
            if (/未检测到 OpenAI Codex CLI|codex/i.test(msg)) {
                throw new Error(`${msg}；控制台直接扒衣需使用本机 Codex CLI、OpenAI 兼容接口或本地 ComfyUI（可在上方工作室设置里切换）`);
            }
            throw codexErr;
        }
    }
    return { genRes, engineLabel };
}
async function extractOutfit(request) {
    const { refImageStore, extractImageImpl, log, sendJson } = request;
    let tempOutFile = '';
    try {
        const input = await prepareOutfitRequest(request);
        const { body, sourceEntry, promptUsed } = input;
        const { genRes, engineLabel } = await generateOutfit(input, extractImageImpl);
        tempOutFile = String(genRes?.outputPath || '').trim();
        const outBuf = tempOutFile ? await fs.promises.readFile(tempOutFile).catch((cause) => {
            if (cause.code === 'ENOENT')
                return null;
            throw cause;
        }) : null;
        if (!outBuf)
            throw new Error('服饰提取未返回有效图片文件');
        const outMime = detectRefImageMime(outBuf) || 'image/png';
        const previewDataUrl = `data:${outMime};base64,${outBuf.toString('base64')}`;
        const rawBaseName = sanitizeRefText(String(body?.fileName || '').replace(/\.[^.]+$/, ''), 36);
        const fallbackName = sourceEntry?.name
            ? `${sourceEntry.name}·套装`
            : rawBaseName
                ? `${rawBaseName}·套装`
                : '提取服饰';
        const finalName = sanitizeRefText(body?.name, 60) || fallbackName;
        let finalTags = normalizeRefTags(body?.tags);
        if (finalTags.length === 0) {
            finalTags = normalizeRefTags([finalName, '套装', '穿搭']);
        }
        const finalNote = sanitizeRefText(body?.note, 240) ||
            '仅参考这套纯白底服装的颜色、版型、纹样与配饰细节换装穿着，不参考原人物长相';
        const autoSave = body?.autoSave !== false;
        if (autoSave) {
            const savedItem = refImageStore.add({
                name: finalName,
                category: 'outfit',
                isSelf: false,
                tags: finalTags,
                note: finalNote,
                dataBase64: previewDataUrl,
                fileName: 'outfit-extracted.png',
            });
            log(`控制台：一键提取服饰入库 [${savedItem.name}] (${engineLabel})，标签=${savedItem.tags.join(',') || '无'}`);
            const omitInlinePreview = body?.omitLargeInlinePreview === true && outBuf.length > JSON_IMAGE_INLINE_MAX_BYTES;
            sendJson({
                ok: true,
                saved: true,
                item: savedItem,
                previewDataUrl: omitInlinePreview ? '' : previewDataUrl,
                previewChunkedRefId: omitInlinePreview ? savedItem.id : '',
                engineLabel,
                elapsedMs: Number(genRes?.elapsedMs) || 0,
                promptUsed,
            });
        }
        else {
            log(`控制台：一键提取服饰预览完成 [${finalName}] (${engineLabel})`);
            sendJson({
                ok: true,
                saved: false,
                previewDataUrl,
                suggestedName: finalName,
                suggestedTags: finalTags,
                suggestedNote: finalNote,
                engineLabel,
                elapsedMs: Number(genRes?.elapsedMs) || 0,
                promptUsed,
            });
        }
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    finally {
        if (tempOutFile) {
            try {
                await fs.promises.unlink(tempOutFile);
            }
            catch (cause) {
                fallbackChannel.publish('routes.extensions-and-stickers:cleanup:handleExtensionsAndStickersRoutes.unlinkSync', cause);
            }
        }
    }
    return true;
}
