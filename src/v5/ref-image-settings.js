import { validateRouteSessionTarget } from '../platform-key.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { commitTempFileSync } from './atomic-json-writer.js';
export function record(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_IMAGEGEN_GUARD_CONFIG, normalizeImagegenGuardConfig } from '../imagegen-guard.js';
export const MAX_REF_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_REF_IMAGE_COUNT = 100;
export const DEFAULT_MAX_REF_MATCH = 3;
export const REF_IMAGE_CATEGORIES = Object.freeze(['character', 'outfit', 'scene', 'prop']);
export const REF_CATEGORY_LABELS = Object.freeze({
    character: '人物',
    outfit: '服饰',
    scene: '场景',
    prop: '道具',
});
export const DEFAULT_STUDIO_CONFIG = Object.freeze({
    provider: 'agy-native',
    apiBaseUrl: '',
    apiKey: '',
    model: 'gpt-image-2.6-flare',
    comfyuiBaseUrl: 'http://127.0.0.1:8188',
    comfyuiCheckpoint: '',
    comfyuiNegativePrompt: 'lowres, bad anatomy, bad hands, text, error, blurry, watermark, extra fingers',
    comfyuiSteps: 20,
    comfyuiCfg: 7,
    comfyuiWorkflowJson: '',
    autoSelfRefInImages: true,
    backgroundDrawing: false,
    proactiveStrategy: 'on_request',
    situations: ['日常自拍', '摸鱼', '出门逛街', '深夜犯困'],
    imagegenGuard: DEFAULT_IMAGEGEN_GUARD_CONFIG,
});
export function usesBackgroundDrawing(config, key, ctx) {
    if (config?.backgroundDrawing !== true) return false;
    const target = validateRouteSessionTarget(key, undefined, ctx);
    return target.ok && target.platform === 'qq';
}
export const MIME_TO_EXT = Object.freeze({
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
});
/**
 * 清理参考图名称、说明或标签文本，剥离控制字符并限制长度。
 */
export function sanitizeRefText(raw, maxLen = 120) {
    const s = String(raw ?? '')
        .replace(/[\0\r\n\u0001-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s)
        return '';
    return s.slice(0, Math.max(1, Number(maxLen) || 120));
}
/**
 * 规范化参考图分类，仅允许 character / outfit / scene / prop，默认 character。
 */
export function normalizeRefCategory(raw, fallback = 'character') {
    const c = String(raw ?? '')
        .trim()
        .toLowerCase();
    if (REF_IMAGE_CATEGORIES.includes(c))
        return c;
    return REF_IMAGE_CATEGORIES.includes(fallback) ? fallback : 'character';
}
/**
 * 规范化触发标签列表：按逗号/中文逗号/顿号/空格拆分、去重、单标签最长 24 字、最多 20 个。
 */
export function normalizeRefTags(raw) {
    const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，、;\s]+/);
    const seenLower = new Set();
    const out = [];
    for (const item of arr) {
        const clean = sanitizeRefText(item, 24);
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (seenLower.has(key))
            continue;
        seenLower.add(key);
        out.push(clean);
        if (out.length >= 20)
            break;
    }
    return out;
}
/**
 * 判断目标路径是否严格位于基准目录内部，防止路径穿越。
 */
export function isInsideDir(baseDir, targetPath) {
    const absBase = path.resolve(baseDir);
    const absTarget = path.resolve(targetPath);
    const rel = path.relative(absBase, absTarget);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
/**
 * 基于文件头魔数检测参考图 MIME 类型，仅允许 PNG / JPEG / WEBP。
 */
export function detectRefImageMime(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return '';
    if (buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a) {
        return 'image/png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'image/jpeg';
    }
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
        return 'image/webp';
    }
    return '';
}
export function clampPriority(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n))
        return 0;
    return Math.max(-100, Math.min(100, Math.round(n)));
}
export function normalizeStoredEntry(raw) {
    if (!record(raw))
        return null;
    const id = sanitizeRefText(raw.id, 64);
    const file = path.basename(String(raw.file ?? '').trim());
    if (!id || !file)
        return null;
    const mimeType = typeof raw.mimeType === 'string' && Object.hasOwn(MIME_TO_EXT, raw.mimeType) ? raw.mimeType : '';
    const category = normalizeRefCategory(raw.category, 'character');
    const isSelf = category === 'character' && raw.isSelf === true;
    return {
        id,
        file,
        name: sanitizeRefText(raw.name, 60) || id,
        category,
        isSelf,
        tags: normalizeRefTags(raw.tags),
        note: sanitizeRefText(raw.note, 240),
        priority: clampPriority(raw.priority),
        enabled: raw.enabled !== false,
        mimeType,
        bytes: Math.max(0, Number(raw.bytes) || 0),
        createdAt: sanitizeRefText(raw.createdAt, 40) || new Date().toISOString(),
        updatedAt: sanitizeRefText(raw.updatedAt, 40) || new Date().toISOString(),
    };
}
export function defaultAtomicWriteJson(filePath, data, { mode } = {}) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const text = JSON.stringify(data, null, 2);
    try {
        fs.writeFileSync(tmp, text, mode ? { encoding: 'utf8', mode } : 'utf8');
        commitTempFileSync(tmp, filePath, text, { mode: mode ?? 0, allowInPlace: true });
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('ref-image-lib:cleanup:defaultAtomicWriteJson.unlinkSync', cause);
        }
    }
}
function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
export function isStandaloneTokenMatch(textLower, tokenLower) {
    const boundary = '(?:^|[\\s,，、.。!！?？:：;；/\\\\()（）【】\\[\\]「」"\'`~\\-])';
    const boundaryEnd = '(?:$|[\\s,，、.。!！?？:：;；/\\\\()（）【】\\[\\]「」"\'`~\\-])';
    const re = new RegExp(`${boundary}${escapeRegExp(tokenLower)}${boundaryEnd}`, 'i');
    return re.test(textLower);
}
/**
 * 规范化 AGY 生图工作室配置。
 */
function studioProviders(src, base) {
    const rawProv = String(src.provider !== undefined ? src.provider : base.provider || 'agy-native').trim();
    const provider = ['agy-native', 'codex', 'openai-compat', 'vertex-gemini', 'comfyui'].includes(rawProv)
        ? rawProv
        : 'agy-native';
    const vertexModel = sanitizeRefText(src.vertexModel ?? base.vertexModel, 100);
    return {
        provider,
        ...(vertexModel ? { vertexModel } : {}),
        ...((src.fallbackCli ?? base.fallbackCli) === true ? { fallbackCli: true } : {}),
        ...((src.fallbackApi ?? base.fallbackApi) === true ? { fallbackApi: true } : {}),
    };
}
export function normalizeStudioConfig(raw = {}, prev = DEFAULT_STUDIO_CONFIG) {
    const src = record(raw) ? raw : {};
    const base = record(prev) ? prev : DEFAULT_STUDIO_CONFIG;
    const apiBaseUrl = sanitizeRefText(src.apiBaseUrl !== undefined ? src.apiBaseUrl : base.apiBaseUrl, 300).replace(/\/+$/, '');
    const model = sanitizeRefText(src.model !== undefined ? src.model : base.model || DEFAULT_STUDIO_CONFIG.model, 120) ||
        DEFAULT_STUDIO_CONFIG.model;
    const comfyuiBaseUrl = sanitizeRefText(src.comfyuiBaseUrl !== undefined
        ? src.comfyuiBaseUrl
        : base.comfyuiBaseUrl || DEFAULT_STUDIO_CONFIG.comfyuiBaseUrl, 300).replace(/\/+$/, '') || DEFAULT_STUDIO_CONFIG.comfyuiBaseUrl;
    const comfyuiCheckpoint = sanitizeRefText(src.comfyuiCheckpoint !== undefined ? src.comfyuiCheckpoint : base.comfyuiCheckpoint || '', 240);
    const comfyuiNegativePrompt = sanitizeRefText(src.comfyuiNegativePrompt !== undefined
        ? src.comfyuiNegativePrompt
        : (base.comfyuiNegativePrompt ?? DEFAULT_STUDIO_CONFIG.comfyuiNegativePrompt), 1000);
    const stepsRaw = Number(src.comfyuiSteps !== undefined
        ? src.comfyuiSteps
        : (base.comfyuiSteps ?? DEFAULT_STUDIO_CONFIG.comfyuiSteps));
    const comfyuiSteps = Number.isFinite(stepsRaw)
        ? Math.min(80, Math.max(1, Math.round(stepsRaw)))
        : DEFAULT_STUDIO_CONFIG.comfyuiSteps;
    const cfgRaw = Number(src.comfyuiCfg !== undefined ? src.comfyuiCfg : (base.comfyuiCfg ?? DEFAULT_STUDIO_CONFIG.comfyuiCfg));
    const comfyuiCfg = Number.isFinite(cfgRaw)
        ? Math.round(Math.min(20, Math.max(1, cfgRaw)) * 10) / 10
        : DEFAULT_STUDIO_CONFIG.comfyuiCfg;
    const defaultWorkflow = String(base.comfyuiWorkflowJson || '');
    let comfyuiWorkflowJson = String(src.comfyuiWorkflowJson !== undefined ? src.comfyuiWorkflowJson : defaultWorkflow)
        .replace(/\0/g, '')
        .trim()
        .slice(0, 120_000);
    if (comfyuiWorkflowJson) {
        try {
            const parsedWf = JSON.parse(comfyuiWorkflowJson);
            if (!parsedWf || typeof parsedWf !== 'object' || Array.isArray(parsedWf)) {
                comfyuiWorkflowJson = defaultWorkflow;
            }
        }
        catch {
            comfyuiWorkflowJson = defaultWorkflow;
        }
    }
    const strategyRaw = String(src.proactiveStrategy !== undefined ? src.proactiveStrategy : base.proactiveStrategy || 'on_request').trim();
    const proactiveStrategy = ['off', 'on_request', 'contextual'].includes(strategyRaw)
        ? strategyRaw
        : 'on_request';
    const autoSelfRefInImages = src.autoSelfRefInImages !== undefined
        ? src.autoSelfRefInImages !== false
        : base.autoSelfRefInImages !== false;
    const situations = src.situations !== undefined
        ? normalizeRefTags(src.situations)
        : Array.isArray(base.situations)
            ? [...base.situations]
            : [...DEFAULT_STUDIO_CONFIG.situations];
    const apiKey = src.apiKey !== undefined
        ? String(src.apiKey || '')
            .trim()
            .slice(0, 500)
        : String(base.apiKey || '');
    const hasInlineGuardField = [
        'whitelistEnabled',
        'ownerExempt',
        'allowGroups',
        'allowPrivate',
        'sessionCooldownSec',
        'sessionHourlyLimit',
        'globalDailyLimit',
        'groupMemberDailyLimit',
        'perGroupUserLimits',
    ].some((k) => src[k] !== undefined);
    const imagegenGuard = normalizeImagegenGuardConfig(src.imagegenGuard !== undefined ? src.imagegenGuard : hasInlineGuardField ? src : {}, base.imagegenGuard || DEFAULT_IMAGEGEN_GUARD_CONFIG);
    return {
        ...studioProviders(src, base),
        backgroundDrawing: (src.backgroundDrawing ?? base.backgroundDrawing) === true,
        apiBaseUrl,
        apiKey,
        model,
        comfyuiBaseUrl,
        comfyuiCheckpoint,
        comfyuiNegativePrompt,
        comfyuiSteps,
        comfyuiCfg,
        comfyuiWorkflowJson,
        autoSelfRefInImages,
        proactiveStrategy,
        situations,
        imagegenGuard,
    };
}
/**
 * 纯本地零 Token 门控：决定调用 qq_get_message_images 时是否顺手附带猫猫 256px 自设图对照。
 */
export function shouldAttachSelfRefForMessage({ images = [], contextText = '', roleNames = [], alreadySentInSession = false, } = {}) {
    if (alreadySentInSession)
        return false;
    const validImgs = (Array.isArray(images) ? images : []).filter((img) => img && img.data && img.mimeType);
    if (validImgs.length === 0)
        return false;
    const text = String(contextText || '').trim();
    const cleanRoleNames = (Array.isArray(roleNames) ? roleNames : [])
        .map((n) => String(n || '').trim())
        .filter((n) => n.length >= 2);
    if (cleanRoleNames.some((n) => text.toLowerCase().includes(n.toLowerCase()))) {
        return true;
    }
    if (/你长什么样|自拍|头像|是不是你|画的你|长得像你|像你吗|认出|本人|猫猫|哈基米/.test(text)) {
        return true;
    }
    // 若全部图片都是明显的高清宽屏桌面截图或手机超长滚动截屏，直接跳过以节省 Token
    const allUnrelatedScreenshots = validImgs.every((img) => {
        const w = Number(img.width) || 0;
        const h = Number(img.height) || 0;
        if (w <= 0 || h <= 0)
            return false;
        const isWideScreenshot = w >= 900 && w / h >= 1.7;
        const isTallScrollScreenshot = h >= 900 && h / w >= 2.2;
        return isWideScreenshot || isTallScrollScreenshot;
    });
    if (allUnrelatedScreenshots)
        return false;
    return true;
}
