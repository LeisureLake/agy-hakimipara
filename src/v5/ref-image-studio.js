import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { safeFetchBuffer, validateFetchUrl } from '../safe-fetch.js';
import { clearProxyTunnelPool, proxyAwareFetch, resetSystemProxyCache } from '../system-proxy.js';
import { record, DEFAULT_STUDIO_CONFIG, MIME_TO_EXT, detectRefImageMime, } from './ref-image-settings.js';
async function readResponseBytesLimited(res, maxBytes, label = '响应体') {
    const limit = Math.max(1024, Number(maxBytes) || 15 * 1024 * 1024);
    const lenHdr = Number(res?.headers?.get?.('content-length') || 0);
    if (Number.isFinite(lenHdr) && lenHdr > limit) {
        try {
            await res?.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:cleanup:readResponseBytesLimited.cancel', cause);
        }
        throw new Error(`${label}超出 ${Math.round(limit / (1024 * 1024))}MB 限制`);
    }
    const reader = res?.body?.getReader?.();
    if (!reader) {
        const ab = await res.arrayBuffer();
        if (ab.byteLength > limit) {
            throw new Error(`${label}超出 ${Math.round(limit / (1024 * 1024))}MB 限制`);
        }
        return Buffer.from(ab);
    }
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
            total += buf.length;
            if (total > limit) {
                try {
                    await reader.cancel();
                }
                catch (cause) {
                    fallbackChannel.publish('ref-image-lib:cleanup:readResponseBytesLimited.cancel', cause);
                }
                throw new Error(`${label}超出 ${Math.round(limit / (1024 * 1024))}MB 限制`);
            }
            chunks.push(buf);
        }
    }
    finally {
        try {
            reader.releaseLock?.();
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:cleanup:readResponseBytesLimited.releaseLock', cause);
        }
    }
    return Buffer.concat(chunks, total);
}
async function readGenerationResult(res, rawText, fetchImpl, outputDir, usedEditEndpoint, usedReferenceCount, startedAt) {
    let json = null;
    try {
        json = rawText ? JSON.parse(rawText) : {};
    }
    catch {
        throw new Error(`生图接口返回非 JSON (HTTP ${res.status})`);
    }
    if (!res.ok) {
        throw new Error(`生图接口报错 (HTTP ${res.status}): ${json?.error?.message || rawText.slice(0, 160)}`);
    }
    const item = Array.isArray(json?.data) ? json.data[0] : null;
    let outBuf = null;
    if (item?.b64_json) {
        outBuf = Buffer.from(String(item.b64_json).trim(), 'base64');
    }
    else if (item?.url) {
        let imgUrl;
        try {
            imgUrl = new URL(String(item.url));
        }
        catch {
            throw new Error('生图接口返回无效图片 URL');
        }
        if (imgUrl.protocol !== 'http:' && imgUrl.protocol !== 'https:') {
            throw new Error('生图接口返回了不支持的 URL 协议');
        }
        if (fetchImpl === fetch || fetchImpl === proxyAwareFetch) {
            const fetched = await safeFetchBuffer(imgUrl.href, 15 * 1024 * 1024, { timeoutMs: 30_000 });
            outBuf = fetched.buffer;
        }
        else {
            await validateFetchUrl(imgUrl.href);
            const imgRes = await fetchImpl(imgUrl.href, {
                redirect: 'manual',
                signal: AbortSignal.timeout(30_000),
            });
            if (!imgRes.ok) {
                try {
                    await imgRes.body?.cancel?.();
                }
                catch (cause) {
                    fallbackChannel.publish('ref-image-lib:cleanup:generateImageViaOpenAiCompat.cancel', cause);
                }
                throw new Error(`拉取生成图片失败 (HTTP ${imgRes.status})`);
            }
            outBuf = await readResponseBytesLimited(imgRes, 15 * 1024 * 1024, '生成图片');
        }
    }
    if (!Buffer.isBuffer(outBuf) || outBuf.length === 0) {
        throw new Error('生图接口未返回有效图片数据');
    }
    const outMime = detectRefImageMime(outBuf);
    if (!outMime) {
        throw new Error('生图接口返回内容不是合法的 PNG/JPEG/WEBP 图片');
    }
    if (typeof outputDir !== 'string')
        throw new TypeError('outputDir must be a string');
    const destDir = path.resolve(outputDir);
    await fs.promises.mkdir(destDir, { recursive: true });
    const outName = `agy_studio_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${MIME_TO_EXT[outMime]}`;
    const outPath = path.join(destDir, outName);
    await fs.promises.writeFile(outPath, outBuf);
    return {
        outputPath: outPath,
        bytes: outBuf.length,
        mimeType: outMime,
        usedEditEndpoint,
        usedReferenceCount,
        elapsedMs: Date.now() - startedAt,
    };
}
export const DEFAULT_OPENAI_COMPAT_IMAGE_BASE_URL = 'https://api.openai.com/v1';
function resolveOpenAiCompatEndpoint(baseUrl) {
    const rawInput = String(baseUrl ?? '').trim() || DEFAULT_OPENAI_COMPAT_IMAGE_BASE_URL;
    let parsedBase;
    try {
        parsedBase = new URL(rawInput);
    }
    catch {
        throw new Error('OpenAI 兼容接口 Base URL 无效');
    }
    if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
        throw new Error('接口 Base URL 仅支持 http/https');
    }
    if (parsedBase.username || parsedBase.password) {
        throw new Error('接口 Base URL 不能包含用户名或密码');
    }
    const normalizedBase = parsedBase.href.replace(/\/+$/, '');
    return /\/v1$/i.test(normalizedBase) ? normalizedBase : `${normalizedBase}/v1`;
}
function isTransientImageFetchError(err) {
    if (!record(err))
        return false;
    const cause = record(err.cause) ? err.cause : {};
    const name = String(err?.name || '');
    if (name === 'TimeoutError' || name === 'AbortError')
        return false;
    if (err?.isProxyConnectError === true)
        return true;
    const code = String(err?.code || cause.code || '');
    if (/^(?:ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/i.test(code)) {
        return true;
    }
    const msg = String(err?.message || '') + ' ' + String(cause.message || '');
    return /fetch failed|socket hang up|ECONNRESET|unexpected end of file|connect proxy|连接代理超时|代理 CONNECT/i.test(msg);
}
const IMAGE_MODEL_HINT_RE = /image|flux|dall-e|sdxl|sd3|kolors|cogview|wanx|imagen|recraft|ideogram|midjourney|seedream|jimeng|grok-2-image|nano-banana|gemini-.*image/i;
/**
 * 读取 OpenAI 兼容接口 `/v1/models` 可用模型列表（生图相关模型优先排在前面）。
 */
export async function probeOpenAiCompatModels({ baseUrl, apiKey, authToken, fetchImpl = proxyAwareFetch, timeoutMs = 12_000, } = {}) {
    const cleanKey = String(apiKey || authToken || '').trim();
    if (!cleanKey)
        throw new Error('请先填写或保存 OpenAI 兼容接口 API Key');
    const endpointRoot = resolveOpenAiCompatEndpoint(baseUrl);
    const modelsUrl = `${endpointRoot}/models`;
    const res = await fetchImpl(modelsUrl, {
        method: 'GET',
        headers: {
            authorization: `Bearer ${cleanKey}`,
            accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
    });
    const rawBuf = await readResponseBytesLimited(res, 4 * 1024 * 1024, '模型列表响应');
    const rawText = rawBuf.toString('utf8');
    let json = null;
    try {
        json = rawText ? JSON.parse(rawText) : {};
    }
    catch {
        throw new Error(`模型列表接口返回非 JSON (HTTP ${res.status})`);
    }
    if (!res.ok) {
        throw new Error(`拉取模型列表失败 (HTTP ${res.status}): ${json?.error?.message || rawText.slice(0, 160)}`);
    }
    const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
    const seen = new Set();
    const imgModels = [];
    const otherModels = [];
    for (const item of rawList) {
        const rawId = typeof item === 'string' ? item : item?.id || item?.name || '';
        const id = String(rawId || '')
            .trim()
            .replace(/^models\//i, '');
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        const isImage = IMAGE_MODEL_HINT_RE.test(id);
        const entry = { id, isImage };
        if (isImage)
            imgModels.push(entry);
        else
            otherModels.push(entry);
    }
    imgModels.sort((a, b) => a.id.localeCompare(b.id));
    otherModels.sort((a, b) => a.id.localeCompare(b.id));
    const models = [...imgModels, ...otherModels].slice(0, 200);
    return {
        ok: true,
        endpoint: modelsUrl,
        total: seen.size,
        imageCount: imgModels.length,
        models,
    };
}
/**
 * 通过 OpenAI 兼容 /v1/images 接口生成或基于多参考图编辑图片，校验魔数后保存至 outputDir。
 */
export async function generateImageViaOpenAiCompat({ baseUrl, apiKey, authToken, model = DEFAULT_STUDIO_CONFIG.model, prompt, referenceImages = [], requiredReferenceCount = 0, shape = '1:1 square', outputDir, fetchImpl = proxyAwareFetch, timeoutMs = 160_000, } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt)
        throw new Error('prompt 不能为空');
    const cleanKey = String(apiKey || authToken || '').trim();
    if (!cleanKey)
        throw new Error('AGY 生图工作室尚未配置 OpenAI 兼容接口密钥');
    const endpointRoot = resolveOpenAiCompatEndpoint(baseUrl);
    const cleanModel = String(model || DEFAULT_STUDIO_CONFIG.model).trim() || DEFAULT_STUDIO_CONFIG.model;
    // gpt-image-* 系列默认返回 b64_json，传入 response_format 会触发上游 400 Unknown parameter
    const omitResponseFormat = /^gpt-image/i.test(cleanModel);
    const size = shape.includes('16:9') ? '1536x1024' : shape.includes('9:16') ? '1024x1536' : '1024x1024';
    const refs = Array.isArray(referenceImages)
        ? referenceImages.filter((r) => Buffer.isBuffer(r?.buffer)).slice(0, 3)
        : [];
    if (requiredReferenceCount > refs.length)
        throw new Error('缺少必需的原图');
    const startedAt = Date.now();
    const totalBudgetMs = Math.max(5000, Number(timeoutMs) || 160_000);
    const sendOnce = async (_attemptIdx, { forceGenerationsOnly = false, imageFieldName = '', maxRefs = refs.length } = {}) => {
        const elapsed = Date.now() - startedAt;
        const remMs = Math.max(4000, totalBudgetMs - elapsed);
        const activeRefs = refs.slice(0, Math.max(0, maxRefs));
        if (activeRefs.length > 0 && !forceGenerationsOnly) {
            const fd = new FormData();
            fd.append('model', cleanModel);
            fd.append('prompt', cleanPrompt.slice(0, 3000));
            fd.append('size', size);
            fd.append('n', '1');
            // OpenAI /v1/images/edits 在传入 2 张及以上参考图时要求字段名为 image[]（重复传 image 会报 HTTP 400 Duplicate parameter: 'image'）；单图保持 image。
            const fieldKey = imageFieldName || (activeRefs.length > 1 ? 'image[]' : 'image');
            for (const [i, ref] of activeRefs.entries()) {
                const mime = ref.mimeType || 'image/png';
                const ext = MIME_TO_EXT[mime] || '.png';
                fd.append(fieldKey, new Blob([Uint8Array.from(ref.buffer)], { type: mime }), `ref_${i + 1}${ext}`);
            }
            return fetchImpl(`${endpointRoot}/images/edits`, {
                method: 'POST',
                headers: { authorization: `Bearer ${cleanKey}` },
                body: fd,
                signal: AbortSignal.timeout(remMs),
            });
        }
        return fetchImpl(`${endpointRoot}/images/generations`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${cleanKey}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                model: cleanModel,
                prompt: cleanPrompt.slice(0, 3000),
                size,
                n: 1,
                ...(omitResponseFormat ? {} : { response_format: 'b64_json' }),
            }),
            signal: AbortSignal.timeout(remMs),
        });
    };
    let usedEditEndpoint = refs.length > 0;
    let usedReferenceCount = refs.length;
    let res;
    try {
        res = await sendOnce(0);
    }
    catch (firstErr) {
        const canRetry = isTransientImageFetchError(firstErr) && Date.now() - startedAt + 4500 < totalBudgetMs;
        if (!canRetry)
            throw firstErr;
        if (fetchImpl === proxyAwareFetch) {
            resetSystemProxyCache();
            clearProxyTunnelPool();
        }
        await new Promise((r) => setTimeout(r, 350));
        res = await sendOnce(1);
    }
    // 部分第三方 OpenAI 兼容生图网关（如 gpt-image-2.6-flare 中转）仅实现 /v1/images/generations，
    // 当自动附带本人主设参考图走到 /v1/images/edits 返回 404/405/501 时，自动无感降级为纯文生图重试一次。
    if (requiredReferenceCount === 0 && refs.length > 0 &&
        [404, 405, 501].includes(res.status) &&
        Date.now() - startedAt + 4500 < totalBudgetMs) {
        try {
            await res.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:cleanup:generateImageViaOpenAiCompat.cancel', cause);
        }
        usedEditEndpoint = false;
        usedReferenceCount = 0;
        res = await sendOnce(1, { forceGenerationsOnly: true });
    }
    let rawBuf = await readResponseBytesLimited(res, 32 * 1024 * 1024, '生图接口响应');
    let rawText = rawBuf.toString('utf8');
    // 兼容极少数仅支持单张 image 字段的旧版第三方 /images/edits 中转：若多图发送 image[] 被报缺 image 或未知 image[]，自动降级主参考图单图重试一次
    if (requiredReferenceCount <= 1 && refs.length > 1 &&
        (res.status === 400 || res.status === 422) &&
        /(?:image\[\]|missing.*['"`]?image['"`]?|field.*['"`]?image['"`]?.*required)/i.test(rawText) &&
        Date.now() - startedAt + 4500 < totalBudgetMs) {
        usedReferenceCount = 1;
        res = await sendOnce(1, { imageFieldName: 'image', maxRefs: 1 });
        rawBuf = await readResponseBytesLimited(res, 32 * 1024 * 1024, '生图接口响应');
        rawText = rawBuf.toString('utf8');
    }
    return readGenerationResult(res, rawText, fetchImpl, outputDir, usedEditEndpoint, usedReferenceCount, startedAt);
}
function buildDefaultWorkflow(cleanCkpt, seedNum, stepsNum, cfgNum, width, height, cleanPrompt, cleanNeg) {
    if (!cleanCkpt) {
        throw new Error('未指定 ComfyUI Checkpoint 模型名');
    }
    return {
        '3': {
            class_type: 'KSampler',
            inputs: {
                seed: seedNum,
                steps: stepsNum,
                cfg: cfgNum,
                sampler_name: 'euler',
                scheduler: 'normal',
                denoise: 1,
                model: ['4', 0],
                positive: ['6', 0],
                negative: ['7', 0],
                latent_image: ['5', 0],
            },
        },
        '4': {
            class_type: 'CheckpointLoaderSimple',
            inputs: { ckpt_name: cleanCkpt },
        },
        '5': {
            class_type: 'EmptyLatentImage',
            inputs: { width, height, batch_size: 1 },
        },
        '6': {
            class_type: 'CLIPTextEncode',
            inputs: { text: cleanPrompt, clip: ['4', 1] },
        },
        '7': {
            class_type: 'CLIPTextEncode',
            inputs: { text: cleanNeg, clip: ['4', 1] },
        },
        '8': {
            class_type: 'VAEDecode',
            inputs: { samples: ['3', 0], vae: ['4', 2] },
        },
        '9': {
            class_type: 'SaveImage',
            inputs: { filename_prefix: 'agy_studio', images: ['8', 0] },
        },
    };
}
/**
 * 严格校验本地 ComfyUI 服务地址：仅允许本机回环（127.0.0.x / localhost / ::1）及 http/https，防止 SSRF。
 */
export function validateLocalComfyUiUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s)
        throw new Error('本地 ComfyUI 地址不能为空');
    let parsed;
    try {
        parsed = new URL(s);
    }
    catch {
        throw new Error('本地 ComfyUI 地址格式无效（示例：http://127.0.0.1:8188）');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('本地 ComfyUI 地址仅支持 http/https 协议');
    }
    if (parsed.username || parsed.password) {
        throw new Error('本地 ComfyUI 地址不能包含用户名或密码');
    }
    const host = String(parsed.hostname || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    const isLoopback = host === 'localhost' || host === '::1' || (net.isIP(host) === 4 && host.startsWith('127.'));
    if (!isLoopback) {
        throw new Error('安全限制：本地 ComfyUI 仅允许本机回环地址（127.0.0.x / localhost / [::1]）');
    }
    return `${parsed.protocol}//${parsed.host}`;
}
function resolveComfyUiSize(shape = '1:1 square') {
    const s = String(shape || '').toLowerCase();
    // 横竖屏接近 1 MP，同时保持精确比例与 16 像素对齐。
    if (s.includes('16:9'))
        return { width: 1280, height: 720 };
    if (s.includes('9:16'))
        return { width: 720, height: 1280 };
    return { width: 1024, height: 1024 };
}
/**
 * 构建提交给 ComfyUI `/prompt` 的工作流 JSON（支持内置标准 7 节点文生图或用户自定义 API Format 模板）。
 */
function resolveComfySeed(seed) {
    const value = typeof seed === 'number' || (typeof seed === 'string' && seed.trim()) ? Number(seed) : NaN;
    return Number.isInteger(value) && value >= 0 ? value : crypto.randomInt(1, 2_147_483_647);
}
export function buildComfyUiWorkflow({ prompt, negativePrompt = DEFAULT_STUDIO_CONFIG.comfyuiNegativePrompt, checkpoint = '', steps = 20, cfg = 7, shape = '1:1 square', seed = null, workflowJson = '', refImageName = '', } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt)
        throw new Error('prompt 不能为空');
    const cleanNeg = String(negativePrompt ?? DEFAULT_STUDIO_CONFIG.comfyuiNegativePrompt).trim();
    const cleanCkpt = String(checkpoint || '').trim();
    const { width, height } = resolveComfyUiSize(shape);
    const stepsNum = Math.min(80, Math.max(1, Math.round(Number(steps) || 20)));
    const cfgNum = Math.round(Math.min(20, Math.max(1, Number(cfg) || 7)) * 10) / 10;
    const seedNum = resolveComfySeed(seed);
    const rawWf = String(workflowJson || '').trim();
    if (rawWf) {
        let parsed;
        try {
            parsed = JSON.parse(rawWf);
        }
        catch {
            throw new Error('自定义 ComfyUI 工作流 JSON 解析失败，请确认使用 Save (API Format) 导出');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('自定义 ComfyUI 工作流 JSON 必须是节点对象');
        }
        let hasPromptMarker = false;
        let hasSeedMarker = false;
        let hasRefMarker = false;
        const replaceNodeVal = (val) => {
            if (typeof val === 'string') {
                if (!val.includes('{{'))
                    return val;
                if (val === '{{SEED}}') {
                    hasSeedMarker = true;
                    return seedNum;
                }
                if (val === '{{WIDTH}}')
                    return width;
                if (val === '{{HEIGHT}}')
                    return height;
                if (val === '{{STEPS}}')
                    return stepsNum;
                if (val === '{{CFG}}')
                    return cfgNum;
                if (val.includes('{{PROMPT}}'))
                    hasPromptMarker = true;
                if (val.includes('{{SEED}}'))
                    hasSeedMarker = true;
                if (val.includes('{{REF_IMAGE}}'))
                    hasRefMarker = true;
                return val
                    .replaceAll('{{PROMPT}}', cleanPrompt)
                    .replaceAll('{{NEGATIVE_PROMPT}}', cleanNeg)
                    .replaceAll('{{CHECKPOINT}}', cleanCkpt)
                    .replaceAll('{{REF_IMAGE}}', String(refImageName || ''))
                    .replaceAll('{{SEED}}', String(seedNum))
                    .replaceAll('{{WIDTH}}', String(width))
                    .replaceAll('{{HEIGHT}}', String(height))
                    .replaceAll('{{STEPS}}', String(stepsNum))
                    .replaceAll('{{CFG}}', String(cfgNum));
            }
            if (Array.isArray(val))
                return val.map(replaceNodeVal);
            if (val && typeof val === 'object') {
                const out = {};
                for (const [k, v] of Object.entries(val))
                    out[k] = replaceNodeVal(v);
                return out;
            }
            return val;
        };
        const workflow = replaceNodeVal(parsed);
        if (!record(workflow))
            throw new Error('Invalid workflow');
        const nodes = Object.values(workflow).filter((n) => record(n) && record(n.inputs));
        if (!hasPromptMarker) {
            const textNode = nodes.find((n) => n.class_type === 'CLIPTextEncode');
            if (textNode)
                textNode.inputs.text = cleanPrompt;
        }
        if (!hasSeedMarker) {
            const samplerNode = nodes.find((n) => n.class_type === 'KSampler' || n.class_type === 'KSamplerAdvanced');
            if (samplerNode) {
                if (samplerNode.inputs.seed !== undefined)
                    samplerNode.inputs.seed = seedNum;
                else if (samplerNode.inputs.noise_seed !== undefined)
                    samplerNode.inputs.noise_seed = seedNum;
            }
        }
        if (!hasRefMarker && refImageName) {
            const loadImgNode = nodes.find((n) => n.class_type === 'LoadImage');
            if (loadImgNode)
                loadImgNode.inputs.image = refImageName;
        }
        if (cleanCkpt) {
            for (const n of nodes) {
                if (n.class_type === 'CheckpointLoaderSimple' && n.inputs && n.inputs.ckpt_name === '') {
                    n.inputs.ckpt_name = cleanCkpt;
                }
            }
        }
        return workflow;
    }
    return buildDefaultWorkflow(cleanCkpt, seedNum, stepsNum, cfgNum, width, height, cleanPrompt, cleanNeg);
}
async function waitForComfyImage(deadline, fetchImpl, cleanBase, promptId, pollIntervalMs, outputDir, startedAt) {
    let imageMeta = null;
    while (Date.now() < deadline) {
        const histRes = await fetchImpl(`${cleanBase}/history/${encodeURIComponent(promptId)}`, {
            method: 'GET',
            signal: AbortSignal.timeout(8000),
        });
        if (histRes.ok) {
            const histAll = await histRes.json().catch(() => ({}));
            const item = histAll?.[promptId];
            if (item && typeof item === 'object') {
                if (item.status?.status_str === 'error') {
                    const msgArr = Array.isArray(item.status?.messages) ? item.status.messages : [];
                    throw new Error(`ComfyUI 执行失败: ${JSON.stringify(msgArr).slice(0, 220)}`);
                }
                const outputs = item.outputs && typeof item.outputs === 'object' ? Object.values(item.outputs) : [];
                for (const nodeOut of outputs) {
                    if (Array.isArray(nodeOut?.images) && nodeOut.images.length > 0) {
                        const first = nodeOut.images[0];
                        if (first?.filename) {
                            imageMeta = first;
                            break;
                        }
                    }
                }
                if (imageMeta)
                    break;
            }
        }
        await new Promise((r) => setTimeout(r, Math.max(50, Number(pollIntervalMs) || 1000)));
    }
    if (!imageMeta) {
        throw new Error(`等待 ComfyUI 出图超时 (prompt_id=${promptId})`);
    }
    const q = new URLSearchParams({
        filename: String(imageMeta.filename),
        subfolder: String(imageMeta.subfolder || ''),
        type: String(imageMeta.type || 'output'),
    });
    const viewRes = await fetchImpl(`${cleanBase}/view?${q.toString()}`, {
        method: 'GET',
        signal: AbortSignal.timeout(20_000),
    });
    if (!viewRes.ok) {
        try {
            await viewRes.body?.cancel?.();
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:cleanup:generateImageViaComfyUi.cancel', cause);
        }
        throw new Error(`下载 ComfyUI 生成图片失败 (HTTP ${viewRes.status})`);
    }
    const outBuf = await readResponseBytesLimited(viewRes, 32 * 1024 * 1024, 'ComfyUI 图片');
    const outMime = detectRefImageMime(outBuf);
    if (!outMime) {
        throw new Error('ComfyUI 返回内容不是合法的 PNG/JPEG/WEBP 图片');
    }
    if (typeof outputDir !== 'string')
        throw new TypeError('outputDir must be a string');
    const destDir = path.resolve(outputDir);
    await fs.promises.mkdir(destDir, { recursive: true });
    const outName = `agy_comfy_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${MIME_TO_EXT[outMime]}`;
    const outPath = path.join(destDir, outName);
    await fs.promises.writeFile(outPath, outBuf);
    return {
        outputPath: outPath,
        bytes: outBuf.length,
        mimeType: outMime,
        elapsedMs: Date.now() - startedAt,
        provider: 'comfyui',
        promptId,
    };
}
/**
 * 探测本机 ComfyUI 服务运行状态并读取已安装的 Checkpoint 模型列表。
 */
export async function probeLocalComfyUi({ baseUrl = DEFAULT_STUDIO_CONFIG.comfyuiBaseUrl, fetchImpl = fetch, timeoutMs = 5000, } = {}) {
    const cleanBase = validateLocalComfyUiUrl(baseUrl);
    const statsRes = await fetchImpl(`${cleanBase}/system_stats`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!statsRes.ok) {
        throw new Error(`连接 ComfyUI 失败 (HTTP ${statsRes.status})`);
    }
    const stats = await statsRes
        .json()
        .catch(() => ({}));
    let checkpoints = [];
    try {
        const infoRes = await fetchImpl(`${cleanBase}/object_info/CheckpointLoaderSimple`, {
            method: 'GET',
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (infoRes.ok) {
            const info = await infoRes.json().catch(() => ({}));
            const rawList = info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
            if (Array.isArray(rawList)) {
                checkpoints = rawList.map(String).filter(Boolean).slice(0, 40);
            }
        }
    }
    catch (cause) {
        fallbackChannel.publish('ref-image-lib:fallback:probeLocalComfyUi.fetchImpl', cause);
    }
    return {
        ok: true,
        baseUrl: cleanBase,
        version: String(stats?.system?.comfyui_version || ''),
        devices: Array.isArray(stats?.devices)
            ? stats.devices.map((d) => String(d?.name || '')).filter(Boolean)
            : [],
        checkpoints,
    };
}
async function uploadComfyReference(base, ref, send) {
    const form = new FormData();
    const type = ref.mimeType || 'image/png';
    const ext = MIME_TO_EXT[type] || '.png';
    form.append('image', new Blob([Uint8Array.from(ref.buffer)], { type }), `agy_ref_${crypto.randomUUID()}${ext}`);
    const response = await send(`${base}/upload/image`, {
        method: 'POST', body: form, signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`ComfyUI 原图上传失败 (HTTP ${response.status})`);
    }
    const data = await response.json();
    if (!record(data) || typeof data.name !== 'string' || !data.name.trim())
        throw Error('ComfyUI 未返回原图文件名');
    const sub = typeof data.subfolder === 'string' ? data.subfolder.trim().replace(/^\/+|\/+$/g, '') : '';
    return sub ? `${sub}/${data.name.trim()}` : data.name.trim();
}
// Walk backwards from image outputs. An unused LoadImage node is not an edit.
function connectedReference(workflow, name) {
    const outputs = Object.keys(workflow).filter(id => {
        const node = workflow[id];
        return record(node) && /SaveImage|PreviewImage|ImageSave/i.test(String(node.class_type));
    });
    const seen = new Set();
    while (outputs.length) {
        const id = outputs.pop();
        if (seen.has(id))
            continue;
        seen.add(id);
        const node = workflow[id];
        if (!record(node) || !record(node.inputs))
            continue;
        for (const value of Object.values(node.inputs)) {
            if (value === name)
                return true;
            if (Array.isArray(value) && value.length === 2 && Number.isInteger(value[1]))
                outputs.push(String(value[0]));
        }
    }
    return false;
}
/**
 * 通过本机 ComfyUI HTTP API 生成图片（自动支持标准文生图、自定义 API 工作流与本地参考图上传）。
 */
export async function generateImageViaComfyUi({ baseUrl = DEFAULT_STUDIO_CONFIG.comfyuiBaseUrl, checkpoint = '', negativePrompt = DEFAULT_STUDIO_CONFIG.comfyuiNegativePrompt, steps = 20, cfg = 7, workflowJson = '', prompt, referenceImages = [], requiredReferenceCount = 0, shape = '1:1 square', outputDir, fetchImpl = fetch, timeoutMs = 180_000, pollIntervalMs = 1000, } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt)
        throw new Error('prompt 不能为空');
    const cleanBase = validateLocalComfyUiUrl(baseUrl);
    const startedAt = Date.now();
    const deadline = startedAt + Math.max(10_000, Number(timeoutMs) || 180_000);
    let effectiveCkpt = String(checkpoint || '').trim();
    const rawWf = String(workflowJson || '').trim();
    if (!rawWf && !effectiveCkpt) {
        const probe = await probeLocalComfyUi({ baseUrl: cleanBase, fetchImpl, timeoutMs: 5000 });
        effectiveCkpt = probe.checkpoints[0] || '';
        if (!effectiveCkpt) {
            throw new Error('本机 ComfyUI 未检测到可用的 Checkpoint 模型，请先放入模型或在生图工作室填入模型名');
        }
    }
    const source = referenceImages[0];
    const acceptsRef = rawWf.includes('{{REF_IMAGE}}') || rawWf.includes('"LoadImage"');
    if (requiredReferenceCount > 1)
        throw new Error('当前 ComfyUI 接口只能使用一张指定原图');
    if (requiredReferenceCount && (!acceptsRef || !source)) {
        throw new Error('当前 ComfyUI 工作流没有可用的原图输入，请使用支持改图的工作流');
    }
    const refImageName = source && acceptsRef ? await uploadComfyReference(cleanBase, source, fetchImpl) : '';
    const workflow = buildComfyUiWorkflow({
        prompt: cleanPrompt,
        negativePrompt,
        checkpoint: effectiveCkpt,
        steps,
        cfg,
        shape,
        workflowJson: rawWf,
        refImageName,
    });
    const linked = Boolean(refImageName) && connectedReference(workflow, refImageName);
    if (requiredReferenceCount && !linked)
        throw Error('ComfyUI 原图没有连接到输出，请检查改图工作流');
    const clientId = `agy-studio-${crypto.randomBytes(6).toString('hex')}`;
    const submitRes = await fetchImpl(`${cleanBase}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: clientId }),
        signal: AbortSignal.timeout(15_000),
    });
    const submitRaw = await submitRes.text();
    let submitJson = {};
    try {
        submitJson = submitRaw ? JSON.parse(submitRaw) : {};
    }
    catch (cause) {
        fallbackChannel.publish('ref-image-lib:lookup:generateImageViaComfyUi.parse', cause);
    }
    if (!submitRes.ok || !submitJson?.prompt_id) {
        const errDetail = submitJson?.error?.message || JSON.stringify(submitJson?.node_errors || '') || submitRaw.slice(0, 200);
        throw new Error(`提交 ComfyUI 队列失败 (HTTP ${submitRes.status}): ${errDetail}`);
    }
    const promptId = String(submitJson.prompt_id);
    const result = await waitForComfyImage(deadline, fetchImpl, cleanBase, promptId, pollIntervalMs, outputDir, startedAt);
    return { ...result, usedReferenceCount: linked ? 1 : 0 };
}
