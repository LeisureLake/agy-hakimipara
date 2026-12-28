// @ts-check
/**
 * 紧凑预览分区、音视频分析总时限与缓存、引用图精确选图与生图超时协调 (src/media/compact-preview-and-budget.js)
 *
 * 覆盖提案 08 / 09 / 10 / 11 / 12：
 * - 08: part=0..4 沿长边四等分且各侧保留 1/32 重叠，限制 8 MiB / 16MP / 4.5s，目标 <= 6900B；
 * - 09/10: 绝对截止时间传递（视频 165s / 音频 126s / 子代理 105s / 剩余 <15s 跳过）+ 有界单飞分析缓存；
 * - 11: references[{ messageId, imageIndex }] 精确选图，禁用自动匹配时仍保留显式引用；
 * - 12: 生成(260s) + 上传(95s) + 回执(15s) = 工具总预算(370s) 与发送链保护(115s) 协同。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export const DEFAULT_VISION_PREVIEW_CONFIG = Object.freeze({
    previewMode: 'standard',
    maxPreviewBytes: 6900,
    maxEdge: 900,
    parts: 4,
    maxInputMiB: 8,
    maxMegapixels: 16,
    decodeTimeoutMs: 4500,
});
export const DEFAULT_MEDIA_ANALYSIS_CONFIG = Object.freeze({
    mode: 'native',
    videoClipSec: 240,
    audioClipSec: 600,
    maxUploadMiB: 10,
    preferSubtitles: true,
    videoFallback: 'grid',
    audioFallback: 'transcript',
    videoBudgetSec: 165,
    audioBudgetSec: 126,
    fetchMaxSec: 95,
    gridMaxSec: 45,
    workerMaxSec: 105,
    minAnalysisRemainSec: 15,
    transcodeSlots: 1,
    recordFormats: ['mp3', 'wav'],
    cache: { ttlHours: 24, maxEntries: 200, maxMiB: 100 },
});
export const DEFAULT_IMAGE_TIMEOUTS_CONFIG = Object.freeze({
    generateSec: 260,
    uploadSec: 95,
    receiptReserveSec: 15,
    toolBudgetSec: 370,
    sendChainGuardSec: 115,
});
function clampNum(v, def, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n))
        return def;
    return Math.max(min, Math.min(max, n));
}
export function normalizeVisionPreviewConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        previewMode: src.previewMode === 'compact' ? 'compact' : 'standard',
        maxPreviewBytes: Math.round(clampNum(src.maxPreviewBytes, DEFAULT_VISION_PREVIEW_CONFIG.maxPreviewBytes, 2048, 256_000)),
        maxEdge: Math.round(clampNum(src.maxEdge, DEFAULT_VISION_PREVIEW_CONFIG.maxEdge, 160, 2400)),
        parts: Math.round(clampNum(src.parts, DEFAULT_VISION_PREVIEW_CONFIG.parts, 2, 8)),
        maxInputMiB: clampNum(src.maxInputMiB, DEFAULT_VISION_PREVIEW_CONFIG.maxInputMiB, 1, 32),
        maxMegapixels: clampNum(src.maxMegapixels, DEFAULT_VISION_PREVIEW_CONFIG.maxMegapixels, 1, 64),
        decodeTimeoutMs: Math.round(clampNum(src.decodeTimeoutMs, DEFAULT_VISION_PREVIEW_CONFIG.decodeTimeoutMs, 500, 30_000)),
    };
}
/**
 * 计算图片四分区精读裁剪框（08）：
 * - part=0 返回全图；
 * - part=1..parts 沿长边等分（竖图从上往下，横图从左往右），各侧多取长边 1/32 重叠防切字。
 */
export function computePartitionCropRect(width, height, part = 0, parts = 4) {
    const w = Math.max(1, Math.round(Number(width) || 0));
    const h = Math.max(1, Math.round(Number(height) || 0));
    const p = Math.round(Number(part) || 0);
    const totalParts = Math.max(2, Math.min(8, Math.round(Number(parts) || 4)));
    if (p <= 0 || p > totalParts) {
        return { x: 0, y: 0, width: w, height: h, part: 0, totalParts };
    }
    const idx = p - 1;
    const vertical = h >= w;
    const longEdge = vertical ? h : w;
    const overlap = Math.max(1, Math.round(longEdge / 32));
    const sliceLen = longEdge / totalParts;
    const rawStart = Math.floor(idx * sliceLen) - (idx > 0 ? overlap : 0);
    const rawEnd = Math.ceil((idx + 1) * sliceLen) + (idx < totalParts - 1 ? overlap : 0);
    const start = Math.max(0, rawStart);
    const end = Math.min(longEdge, rawEnd);
    const span = Math.max(1, end - start);
    return vertical
        ? { x: 0, y: start, width: w, height: span, part: p, totalParts }
        : { x: start, y: 0, width: span, height: h, part: p, totalParts };
}
/**
 * 校验待解码图片是否在安全输入预算内（8 MiB / 1600 万像素）。
 */
export function validateVisionDecodeBudget({ byteLength = 0, width = 0, height = 0, config = {} } = {}) {
    const cfg = normalizeVisionPreviewConfig(config);
    const maxBytes = cfg.maxInputMiB * 1024 * 1024;
    if (byteLength > maxBytes) {
        return { ok: false, reason: `input_too_large:${byteLength}>${maxBytes}` };
    }
    const mp = (Number(width) * Number(height)) / 1_000_000;
    if (width > 0 && height > 0 && mp > cfg.maxMegapixels) {
        return { ok: false, reason: `megapixels_exceeded:${mp.toFixed(1)}>${cfg.maxMegapixels}` };
    }
    return { ok: true };
}
export function normalizeMediaAnalysisConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const cacheSrc = src.cache && typeof src.cache === 'object' ? src.cache : {};
    const fmts = Array.isArray(src.recordFormats)
        ? src.recordFormats
            .map((s) => String(s || '')
            .trim()
            .toLowerCase())
            .filter(Boolean)
        : DEFAULT_MEDIA_ANALYSIS_CONFIG.recordFormats;
    return {
        mode: src.mode === 'subagent' ? 'subagent' : 'native',
        videoClipSec: Math.round(clampNum(src.videoClipSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.videoClipSec, 30, 1200)),
        audioClipSec: Math.round(clampNum(src.audioClipSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.audioClipSec, 30, 1800)),
        maxUploadMiB: clampNum(src.maxUploadMiB, DEFAULT_MEDIA_ANALYSIS_CONFIG.maxUploadMiB, 1, 50),
        preferSubtitles: src.preferSubtitles !== false,
        videoFallback: src.videoFallback === 'none' ? 'none' : 'grid',
        audioFallback: src.audioFallback === 'none' ? 'none' : 'transcript',
        videoBudgetSec: Math.round(clampNum(src.videoBudgetSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.videoBudgetSec, 20, 600)),
        audioBudgetSec: Math.round(clampNum(src.audioBudgetSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.audioBudgetSec, 20, 600)),
        fetchMaxSec: Math.round(clampNum(src.fetchMaxSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.fetchMaxSec, 10, 300)),
        gridMaxSec: Math.round(clampNum(src.gridMaxSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.gridMaxSec, 10, 180)),
        workerMaxSec: Math.round(clampNum(src.workerMaxSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.workerMaxSec, 15, 300)),
        minAnalysisRemainSec: Math.round(clampNum(src.minAnalysisRemainSec, DEFAULT_MEDIA_ANALYSIS_CONFIG.minAnalysisRemainSec, 5, 60)),
        transcodeSlots: Math.round(clampNum(src.transcodeSlots, DEFAULT_MEDIA_ANALYSIS_CONFIG.transcodeSlots, 1, 4)),
        recordFormats: fmts.length > 0 ? fmts : ['mp3', 'wav'],
        cache: {
            ttlHours: clampNum(cacheSrc.ttlHours, 24, 1, 168),
            maxEntries: Math.round(clampNum(cacheSrc.maxEntries, 200, 10, 2000)),
            maxMiB: clampNum(cacheSrc.maxMiB, 100, 10, 1024),
        },
    };
}
/**
 * 跨阶段绝对截止时间追踪器 (10)：取本地上限与外部传入截止时间的较早者。
 */
export function createMediaDeadlineTracker({ budgetSec = 165, externalDeadlineMs = 0, minAnalysisRemainSec = 15, } = {}) {
    const localDeadline = Date.now() + Math.max(5, Number(budgetSec) || 165) * 1000;
    const ext = Number(externalDeadlineMs) || 0;
    const deadlineMs = ext > 0 ? Math.min(localDeadline, ext) : localDeadline;
    function remainingMs() {
        return Math.max(0, deadlineMs - Date.now());
    }
    function stageTimeoutMs(capSec) {
        const rem = remainingMs();
        if (rem <= 0)
            return 0;
        const capMs = Math.max(1, Number(capSec) || 30) * 1000;
        return Math.min(rem, capMs);
    }
    function canStartAnalysis() {
        return remainingMs() >= Math.max(1, Number(minAnalysisRemainSec) || 15) * 1000;
    }
    return { deadlineMs, remainingMs, stageTimeoutMs, canStartAnalysis };
}
/**
 * 音视频分析结果有界单飞缓存 (10)：24h / 200 条 / 100 MiB 三重上限，失败结果不缓存。
 */
export function createMediaAnalysisCache({ stateDir = '', ttlHours = 24, maxEntries = 200, maxMiB = 100, } = {}) {
    const cacheDir = stateDir ? path.join(path.resolve(String(stateDir)), 'media-analysis-cache') : '';
    const ttlMs = Math.max(1, Number(ttlHours) || 24) * 3600_000;
    const maxBytes = Math.max(1, Number(maxMiB) || 100) * 1024 * 1024;
    const maxCount = Math.max(10, Math.round(Number(maxEntries) || 200));
    /** @type {Map<string, { value: any, createdAt: number, size: number }>} */
    const mem = new Map();
    /** @type {Map<string, Promise<any>>} */
    const inFlight = new Map();
    function buildKey({ kind = 'video', sourceDigest = '', clipSpec = '', question = '', scope = '', modelVersion = '', analysisVersion = 'v1', } = {}) {
        const raw = JSON.stringify([
            kind,
            sourceDigest,
            clipSpec,
            String(question || '')
                .trim()
                .toLowerCase(),
            scope,
            modelVersion,
            analysisVersion,
        ]);
        return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 32);
    }
    function prune() {
        const now = Date.now();
        let totalBytes = 0;
        for (const [k, item] of mem.entries()) {
            if (now - item.createdAt > ttlMs) {
                mem.delete(k);
                if (cacheDir) {
                    try {
                        fs.unlinkSync(path.join(cacheDir, `${k}.json`));
                    }
                    catch (cause) {
                        fallbackChannel.publish('media.compact-preview-and-budget:cleanup:prune.unlinkSync', cause);
                    }
                }
            }
            else {
                totalBytes += item.size;
            }
        }
        while (mem.size > maxCount || totalBytes > maxBytes) {
            const oldest = mem.keys().next().value;
            if (oldest === undefined)
                break;
            const item = mem.get(oldest);
            mem.delete(oldest);
            totalBytes -= item?.size || 0;
            if (cacheDir) {
                try {
                    fs.unlinkSync(path.join(cacheDir, `${oldest}.json`));
                }
                catch (cause) {
                    fallbackChannel.publish('media.compact-preview-and-budget:cleanup:prune.unlinkSync', cause);
                }
            }
        }
    }
    function get(key) {
        const hit = mem.get(key);
        if (hit && Date.now() - hit.createdAt <= ttlMs)
            return hit.value;
        if (cacheDir) {
            const fp = path.join(cacheDir, `${key}.json`);
            try {
                if (fs.existsSync(fp)) {
                    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
                    if (parsed && Date.now() - Number(parsed.createdAt || 0) <= ttlMs && parsed.value) {
                        mem.set(key, {
                            value: parsed.value,
                            createdAt: Number(parsed.createdAt),
                            size: fs.statSync(fp).size,
                        });
                        return parsed.value;
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('media.compact-preview-and-budget:lookup:get.parse', cause);
            }
        }
        return null;
    }
    function set(key, value) {
        if (!value || value.ok === false)
            return false;
        const payload = JSON.stringify({ createdAt: Date.now(), value });
        const size = Buffer.byteLength(payload, 'utf8');
        mem.set(key, { value, createdAt: Date.now(), size });
        if (cacheDir) {
            try {
                fs.mkdirSync(cacheDir, { recursive: true });
                const fp = path.join(cacheDir, `${key}.json`);
                const tmp = `${fp}.tmp.${process.pid}`;
                fs.writeFileSync(tmp, payload, 'utf8');
                fs.renameSync(tmp, fp);
            }
            catch (cause) {
                fallbackChannel.publish('media.compact-preview-and-budget:write:set.mkdirSync', cause);
            }
        }
        prune();
        return true;
    }
    async function getOrCompute(keyParams, computeFn) {
        const key = typeof keyParams === 'string' ? keyParams : buildKey(keyParams);
        const cached = get(key);
        if (cached)
            return { ...cached, cacheHit: true };
        if (inFlight.has(key))
            return inFlight.get(key);
        const p = (async () => {
            await Promise.resolve();
            const res = await computeFn();
            if (res && res.ok !== false)
                set(key, res);
            return res;
        })().finally(() => {
            if (inFlight.get(key) === p)
                inFlight.delete(key);
        });
        inFlight.set(key, p);
        return p;
    }
    return { buildKey, get, set, getOrCompute };
}
/**
 * 精确引用图选取器 (11)：支持 `references: [{ messageId, imageIndex }]` 选中同一消息第 N 张图，
 * 兼容旧 `referenceMessageIds`，按显式顺序取回并内容去重。
 */
export function resolveExplicitImageReferences({ references = [], referenceMessageIds = [], findMessageMedia = null, maxImages = 3, } = {}) {
    const cap = Math.max(1, Math.min(8, Math.round(Number(maxImages) || 3)));
    const selected = [];
    const seenKeys = new Set();
    const pushItem = (item) => {
        if (!item || selected.length >= cap)
            return;
        const dedupe = String(item.sha256 || item.filePath || item.url || item.file || '').trim();
        if (dedupe && seenKeys.has(dedupe))
            return;
        if (dedupe)
            seenKeys.add(dedupe);
        selected.push(item);
    };
    if (typeof findMessageMedia === 'function') {
        for (const ref of Array.isArray(references) ? references : []) {
            if (selected.length >= cap)
                break;
            const mid = String(ref?.messageId ?? ref?.id ?? '').trim();
            if (!mid)
                continue;
            const mediaList = findMessageMedia(mid) || [];
            const images = mediaList.filter((m) => m && (!m.type || m.type === 'image'));
            const idx = Math.max(1, Math.round(Number(ref?.imageIndex ?? 1) || 1)) - 1;
            if (idx >= 0 && idx < images.length) {
                pushItem(images[idx]);
            }
        }
        for (const rawId of Array.isArray(referenceMessageIds) ? referenceMessageIds : []) {
            if (selected.length >= cap)
                break;
            const mid = String(rawId ?? '').trim();
            if (!mid)
                continue;
            const mediaList = findMessageMedia(mid) || [];
            const images = mediaList.filter((m) => m && (!m.type || m.type === 'image'));
            for (const img of images) {
                if (selected.length >= cap)
                    break;
                pushItem(img);
            }
        }
    }
    return selected;
}
/**
 * 生图与上传超时协同计算器 (12)：确保工具总预算覆盖生成 + 上传 + 回执预留，
 * 且发送链守护时长覆盖长上传时间。
 */
export function computeImageTimeouts(cfg = {}) {
    const src = cfg?.socialV2?.imageTimeouts || {};
    const generateSec = Math.round(clampNum(src.generateSec, DEFAULT_IMAGE_TIMEOUTS_CONFIG.generateSec, 30, 600));
    const uploadSec = Math.round(clampNum(src.uploadSec, DEFAULT_IMAGE_TIMEOUTS_CONFIG.uploadSec, 15, 300));
    const receiptReserveSec = Math.round(clampNum(src.receiptReserveSec, DEFAULT_IMAGE_TIMEOUTS_CONFIG.receiptReserveSec, 5, 60));
    const minToolBudget = generateSec + uploadSec + receiptReserveSec;
    const toolBudgetSec = Math.max(minToolBudget, Math.round(clampNum(src.toolBudgetSec, minToolBudget, 60, 900)));
    const sendChainGuardSec = Math.max(uploadSec + 20, Math.round(clampNum(src.sendChainGuardSec, uploadSec + 20, 60, 420)));
    return {
        generateSec,
        uploadSec,
        receiptReserveSec,
        toolBudgetSec,
        sendChainGuardSec,
        generateMs: generateSec * 1000,
        uploadMs: uploadSec * 1000,
        toolBudgetMs: toolBudgetSec * 1000,
        sendChainGuardMs: sendChainGuardSec * 1000,
    };
}
