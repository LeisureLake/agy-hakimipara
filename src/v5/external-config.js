import dns from 'node:dns';
import '../../public/views/external-reasoning.js';
export const EXTERNAL_CHAT_PROVIDERS = Object.freeze(['openai-compat', 'gemini-api']);
export const DEFAULT_EXTERNAL_API_CONFIG = Object.freeze({
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiApiKey: '',
    openaiModel: 'gpt-4o-mini',
    deepseekEffort: 'default',
    openaiReasoning: null,
    geminiBaseUrl: 'https://generativelanguage.googleapis.com',
    geminiApiKey: '',
    geminiModel: 'gemini-2.5-flash',
    geminiThinkingBudget: null,
    autoFallbackOnQuota: false,
    quotaThresholdPercent: 0,
    fallbackProvider: 'openai-compat',
    visionEnabled: true,
    temperature: null,
    maxTokens: 0,
});
export const CURATED_OPENAI_MODELS = Object.freeze([
    { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', group: 'OpenAI 兼容 API' },
    { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', group: 'OpenAI 兼容 API' },
    { id: 'gpt-4o-mini', name: 'GPT-4o mini', group: 'OpenAI 兼容 API' },
    { id: 'gpt-4o', name: 'GPT-4o', group: 'OpenAI 兼容 API' },
    { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini', group: 'OpenAI 兼容 API' },
    { id: 'claude-3-7-sonnet-latest', name: 'Claude 3.7 Sonnet (兼容路由)', group: 'OpenAI 兼容 API' },
]);
export const CURATED_GEMINI_API_MODELS = Object.freeze([
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (推荐主力)', group: 'Google Gemini API' },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro (深度推理)', group: 'Google Gemini API' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite (极速低耗)', group: 'Google Gemini API' },
    { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', group: 'Google Gemini API' },
]);
// Antigravity 客户端 / CLI 专有内部代号模型（外部 OpenAI / Google AI Studio 接口不存在这些内部代号）
const AGY_INTERNAL_ONLY_MODEL_RE = /^(?:gemini-4-(?:hydrogen|neon|carbon|argon)(?:-(?:low|medium|high|xhigh|max))?|gemini-3\.8-flash[^\s]*|gemini-pro-orchestrator[^\s]*|claude-(?:sonnet|opus)-5-5-(?:low|medium|high|xhigh|max))$/i;
// 识别 Antigravity 配额耗尽 / 429 限流错误（用于 autoFallbackOnQuota 自动降级判定）
const AGY_QUOTA_OR_RATE_LIMIT_RE = /(?<![-\w])429\b|rate[\s_-]?limit|resource_exhausted|too many requests|quota[\s_-]*exceeded|insufficient_quota|third[-_\s]?party\s+quota|exhausted.*quota|quota.*exhausted|额度(?:已)?(?:用完|耗尽)|配额(?:已)?(?:用完|耗尽)/i;
const externalOriginPrewarmAt = new Map();
const EXTERNAL_PREWARM_TTL_MS = 45_000;
/**
 * 在 15ms 消息防抖窗口内非阻塞预热外部大模型 API 域名 DNS 与系统代理缓存，
 * 避免首轮请求在冷连接阶段串行等待 DNS 解析与代理探测。
 */
export function prewarmExternalChatEndpoint(extCfg = {}, provider = 'openai-compat') {
    try {
        const norm = normalizeExternalApiConfig(extCfg);
        const eff = provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
        const rawBase = eff === 'gemini-api' ? norm.geminiBaseUrl || 'https://generativelanguage.googleapis.com' : norm.openaiBaseUrl || '';
        if (!rawBase)
            return false;
        const parsed = new URL(rawBase);
        const host = parsed.hostname;
        if (!host)
            return false;
        const now = Date.now();
        const prev = externalOriginPrewarmAt.get(host) || 0;
        if (now - prev < EXTERNAL_PREWARM_TTL_MS)
            return false;
        externalOriginPrewarmAt.set(host, now);
        if (externalOriginPrewarmAt.size > 32) {
            const oldest = externalOriginPrewarmAt.keys().next().value;
            if (oldest !== undefined)
                externalOriginPrewarmAt.delete(oldest);
        }
        dns.lookup(host, () => { });
        return true;
    }
    catch {
        return false;
    }
}
export function isExternalChatBackendMode(mode) {
    const m = String(mode || '').trim();
    return m === 'openai-compat' || m === 'gemini-api';
}
export function isAgyInternalOnlyModelId(modelId) {
    const s = String(modelId || '').trim();
    if (!s)
        return false;
    return AGY_INTERNAL_ONLY_MODEL_RE.test(s);
}
export function isQuotaExhaustedError(errorText) {
    const s = String(errorText || '').trim();
    if (!s)
        return false;
    if (/(?:b站|bili|bilibili|onebot|群聊|禁言|会话令牌|白名单|评论受限|-403)/i.test(s) &&
        !/antigravity|resource_exhausted|rate[\s_-]?limit|quota/i.test(s)) {
        return false;
    }
    return AGY_QUOTA_OR_RATE_LIMIT_RE.test(s);
}
export function sanitizeExternalUrlBase(raw, fallback = '') {
    const s = String(raw ?? '')
        .trim()
        .replace(/[\u0000-\u001f\u007f]/g, '');
    if (!s)
        return fallback;
    try {
        const parsed = new URL(s);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
            return fallback;
        parsed.hash = '';
        parsed.search = '';
        return parsed.toString().replace(/\/+$/, '');
    }
    catch {
        return fallback;
    }
}
export function isLoopbackEndpointUrl(urlStr) {
    try {
        const u = new URL(String(urlStr || '').trim());
        const h = u.hostname.toLowerCase();
        return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
    }
    catch {
        return false;
    }
}
const DEEPSEEK_EFFORTS = new Set(['default', 'off', 'low', 'high', 'max']);
const { resolve: resolveExternalReasoning, routerLevels } = globalThis.HakimiReasoning;
export { resolveExternalReasoning, routerLevels };
function normalizeReasoning(openaiBaseUrl, openaiModel, deepseekEffort, draft) {
    const options = resolveExternalReasoning({ openaiBaseUrl, openaiModel, deepseekEffort, openaiReasoning: draft });
    const { format, effort, budget } = options;
    const reported = options.name === 'OpenRouter' && Array.isArray(draft?.reported)
        ? [...new Set(draft.reported.filter((v) => typeof v === 'string' && Object.hasOwn(globalThis.HakimiReasoning.labels, v)))].slice(0, 10)
        : undefined;
    return { format, effort, budget, ...(reported ? { reported } : {}) };
}
export function applyReasoning(payload, { protocol, effort, budget }) {
    if (effort === 'default')
        return;
    const enabled = effort !== 'off';
    switch (protocol) {
        case 'openai':
            payload.reasoning_effort = enabled ? effort : 'none';
            break;
        case 'ollama':
            payload.reasoning_effort = enabled ? 'medium' : 'none';
            break;
        case 'router':
            payload.reasoning = effort === 'on' ? { enabled: true } : { effort: enabled ? effort : 'none' };
            break;
        case 'toggle':
        case 'deepseek':
            payload.thinking = { type: enabled ? 'enabled' : 'disabled' };
            if (enabled && protocol === 'deepseek')
                payload.reasoning_effort = effort;
            break;
        case 'switchEffort':
            payload.enable_thinking = enabled;
            if (enabled)
                payload.reasoning_effort = effort;
            break;
        case 'budget':
        case 'budgetOnly':
            if (protocol === 'budget')
                payload.enable_thinking = enabled;
            if (enabled && budget)
                payload.thinking_budget = budget;
            break;
    }
}
function sanitizeModelId(raw, fallback = '') {
    const s = String(raw ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 160);
    return s || fallback;
}
function sanitizeSecretKey(raw) {
    return String(raw ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim()
        .slice(0, 512);
}
export function maskApiKeyPreview(rawKey) {
    const k = String(rawKey || '').trim();
    if (!k)
        return '';
    if (k.length <= 8)
        return '***';
    return `${k.slice(0, 4)}…${k.slice(-4)}`;
}
const keyFields = {
    openai: { field: 'openaiApiKey', clearField: 'clearOpenaiApiKey' },
    gemini: { field: 'geminiApiKey', clearField: 'clearGeminiApiKey' },
};
function mergeApiKey(src, provider, useFlat, previous) {
    const { field, clearField } = keyFields[provider];
    const clear = src[clearField];
    if (clear === true || (useFlat && src.clearApiKey === true))
        return '';
    const update = src[field] !== undefined ? src[field] : useFlat ? src.apiKey : undefined;
    return sanitizeSecretKey(update) || previous;
}
/**
 * 归一化外部聊天 API 配置，同时兼容：
 * - 分通道字段：`openaiBaseUrl` / `openaiApiKey` / `openaiModel` 与 `geminiBaseUrl` / `geminiApiKey` / `geminiModel`
 * - Issue #30 简写字段：`provider` + `baseUrl` / `apiKey` / `model`
 * - 密钥留空保留原值，`clearOpenaiApiKey` / `clearGeminiApiKey` / `clearApiKey` 显式清空
 */
export function normalizeExternalApiConfig(raw = {}, prev = {}) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const base = prev && typeof prev === 'object' && !Array.isArray(prev)
        ? prev
        : {};
    const targetHint = String(src.provider || src.targetProvider || '').trim();
    const flatTargetsGemini = targetHint === 'gemini-api';
    const prevOpenaiUrl = sanitizeExternalUrlBase(base.openaiBaseUrl, DEFAULT_EXTERNAL_API_CONFIG.openaiBaseUrl);
    const prevGeminiUrl = sanitizeExternalUrlBase(base.geminiBaseUrl, DEFAULT_EXTERNAL_API_CONFIG.geminiBaseUrl);
    const rawOpenaiUrl = src.openaiBaseUrl !== undefined ? src.openaiBaseUrl : !flatTargetsGemini && src.baseUrl !== undefined ? src.baseUrl : undefined;
    const rawGeminiUrl = src.geminiBaseUrl !== undefined ? src.geminiBaseUrl : flatTargetsGemini && src.baseUrl !== undefined ? src.baseUrl : undefined;
    const openaiBaseUrl = rawOpenaiUrl !== undefined ? sanitizeExternalUrlBase(rawOpenaiUrl, prevOpenaiUrl) : prevOpenaiUrl;
    const geminiBaseUrl = rawGeminiUrl !== undefined ? sanitizeExternalUrlBase(rawGeminiUrl, prevGeminiUrl) : prevGeminiUrl;
    // Preserve OpenAI credentials only within the same service origin.
    const sameOrigin = new URL(openaiBaseUrl).origin === new URL(prevOpenaiUrl).origin;
    const openaiApiKey = mergeApiKey(src, 'openai', !flatTargetsGemini, sameOrigin ? sanitizeSecretKey(base.openaiApiKey) : '');
    const geminiApiKey = mergeApiKey(src, 'gemini', flatTargetsGemini, sanitizeSecretKey(base.geminiApiKey));
    const effort = src.deepseekEffort ?? base.deepseekEffort;
    let deepseekEffort = typeof effort === 'string' && DEEPSEEK_EFFORTS.has(effort) ? effort : DEFAULT_EXTERNAL_API_CONFIG.deepseekEffort;
    const prevOpenaiModel = sanitizeModelId(base.openaiModel, DEFAULT_EXTERNAL_API_CONFIG.openaiModel);
    const prevGeminiModel = sanitizeModelId(base.geminiModel, DEFAULT_EXTERNAL_API_CONFIG.geminiModel);
    const rawOpenaiModel = src.openaiModel !== undefined ? src.openaiModel : !flatTargetsGemini && src.model !== undefined ? src.model : undefined;
    const rawGeminiModel = src.geminiModel !== undefined ? src.geminiModel : flatTargetsGemini && src.model !== undefined ? src.model : undefined;
    const openaiModel = rawOpenaiModel !== undefined ? sanitizeModelId(rawOpenaiModel, prevOpenaiModel) : prevOpenaiModel;
    const geminiModel = rawGeminiModel !== undefined
        ? sanitizeModelId(rawGeminiModel, prevGeminiModel).replace(/^models\//i, '')
        : prevGeminiModel.replace(/^models\//i, '');
    // 旧版只有 deepseekEffort。仅当目标未变时继承其他接口的自定义格式。
    const sameTarget = openaiBaseUrl === prevOpenaiUrl && openaiModel === prevOpenaiModel;
    const draft = src.openaiReasoning !== undefined ? src.openaiReasoning : sameTarget && src.deepseekEffort === undefined ? base.openaiReasoning : null;
    const openaiReasoning = normalizeReasoning(openaiBaseUrl, openaiModel, deepseekEffort, draft);
    if (new URL(openaiBaseUrl).origin === 'https://api.deepseek.com' &&
        openaiReasoning.format === 'auto' &&
        DEEPSEEK_EFFORTS.has(openaiReasoning.effort) &&
        draft?.effort !== undefined)
        deepseekEffort = openaiReasoning.effort;
    const autoFallbackOnQuota = src.autoFallbackOnQuota !== undefined
        ? Boolean(src.autoFallbackOnQuota)
        : Boolean(base.autoFallbackOnQuota ?? DEFAULT_EXTERNAL_API_CONFIG.autoFallbackOnQuota);
    let quotaThresholdPercent = Number(base.quotaThresholdPercent ?? DEFAULT_EXTERNAL_API_CONFIG.quotaThresholdPercent);
    if (src.quotaThresholdPercent !== undefined) {
        const q = Number(src.quotaThresholdPercent);
        quotaThresholdPercent = Number.isFinite(q) ? Math.min(99, Math.max(0, Math.round(q))) : 0;
    }
    else {
        quotaThresholdPercent = Number.isFinite(quotaThresholdPercent) ? Math.min(99, Math.max(0, Math.round(quotaThresholdPercent))) : 0;
    }
    const rawFbProv = String(src.fallbackProvider ?? base.fallbackProvider ?? DEFAULT_EXTERNAL_API_CONFIG.fallbackProvider).trim();
    const fallbackProvider = EXTERNAL_CHAT_PROVIDERS.includes(rawFbProv) ? rawFbProv : 'openai-compat';
    const visionEnabled = src.visionEnabled !== undefined
        ? Boolean(src.visionEnabled)
        : base.visionEnabled !== undefined
            ? Boolean(base.visionEnabled)
            : DEFAULT_EXTERNAL_API_CONFIG.visionEnabled;
    let temperature = base.temperature !== undefined ? base.temperature : DEFAULT_EXTERNAL_API_CONFIG.temperature;
    if (src.temperature !== undefined) {
        if (src.temperature === null || src.temperature === '') {
            temperature = null;
        }
        else {
            const t = Number(src.temperature);
            temperature = Number.isFinite(t) ? Math.min(2, Math.max(0, Math.round(t * 100) / 100)) : null;
        }
    }
    else if (temperature !== null) {
        const t = Number(temperature);
        temperature = Number.isFinite(t) ? Math.min(2, Math.max(0, Math.round(t * 100) / 100)) : null;
    }
    let maxTokens = Number(base.maxTokens) || 0;
    if (src.maxTokens !== undefined) {
        const m = Number(src.maxTokens);
        maxTokens = Number.isFinite(m) && m > 0 ? Math.min(65536, Math.max(64, Math.round(m))) : 0;
    }
    else {
        maxTokens = Number.isFinite(maxTokens) && maxTokens > 0 ? Math.min(65536, Math.max(64, Math.round(maxTokens))) : 0;
    }
    const parseThinkingBudget = (val) => {
        if (val === null || val === undefined || val === '' || val === 'auto')
            return null;
        const n = Number(val);
        return Number.isFinite(n) ? Math.min(24576, Math.max(-1, Math.round(n))) : null;
    };
    const geminiThinkingBudget = src.geminiThinkingBudget !== undefined ? parseThinkingBudget(src.geminiThinkingBudget) : parseThinkingBudget(base.geminiThinkingBudget);
    return {
        openaiBaseUrl,
        openaiApiKey,
        openaiModel,
        deepseekEffort,
        openaiReasoning,
        geminiBaseUrl,
        geminiApiKey,
        geminiModel,
        geminiThinkingBudget,
        autoFallbackOnQuota,
        quotaThresholdPercent,
        fallbackProvider,
        visionEnabled,
        temperature,
        maxTokens,
    };
}
export function isExternalProviderConfigured(extCfg, provider = 'openai-compat') {
    const cfg = extCfg && typeof extCfg === 'object' ? extCfg : {};
    if (provider === 'gemini-api') {
        const url = String(cfg.geminiBaseUrl || '').trim();
        const model = String(cfg.geminiModel || '').trim();
        const key = String(cfg.geminiApiKey || '').trim();
        return Boolean(url && model && (key || isLoopbackEndpointUrl(url)));
    }
    const url = String(cfg.openaiBaseUrl || '').trim();
    const model = String(cfg.openaiModel || '').trim();
    const key = String(cfg.openaiApiKey || '').trim();
    return Boolean(url && model && (key || isLoopbackEndpointUrl(url)));
}
export function resolveConfiguredFallbackProvider(extCfg) {
    const cfg = normalizeExternalApiConfig(extCfg);
    if (!cfg.autoFallbackOnQuota)
        return '';
    const preferred = cfg.fallbackProvider || 'openai-compat';
    if (isExternalProviderConfigured(cfg, preferred))
        return preferred;
    const alt = preferred === 'openai-compat' ? 'gemini-api' : 'openai-compat';
    if (isExternalProviderConfigured(cfg, alt))
        return alt;
    return '';
}
export function maskExternalApiConfig(extCfg) {
    const c = normalizeExternalApiConfig(extCfg);
    const openaiReady = isExternalProviderConfigured(c, 'openai-compat');
    const geminiReady = isExternalProviderConfigured(c, 'gemini-api');
    const effectiveFallback = resolveConfiguredFallbackProvider(c);
    return {
        openaiBaseUrl: c.openaiBaseUrl,
        hasOpenaiApiKey: Boolean(c.openaiApiKey),
        openaiApiKeyPreview: maskApiKeyPreview(c.openaiApiKey),
        openaiModel: c.openaiModel,
        deepseekEffort: c.deepseekEffort,
        openaiReasoning: c.openaiReasoning,
        openaiReady,
        geminiBaseUrl: c.geminiBaseUrl,
        hasGeminiApiKey: Boolean(c.geminiApiKey),
        geminiApiKeyPreview: maskApiKeyPreview(c.geminiApiKey),
        geminiModel: c.geminiModel,
        geminiThinkingBudget: c.geminiThinkingBudget,
        geminiReady,
        autoFallbackOnQuota: c.autoFallbackOnQuota,
        quotaThresholdPercent: c.quotaThresholdPercent,
        fallbackProvider: c.fallbackProvider,
        fallbackReady: Boolean(effectiveFallback),
        effectiveFallbackProvider: effectiveFallback || '',
        visionEnabled: c.visionEnabled,
        temperature: c.temperature,
        maxTokens: c.maxTokens,
    };
}
/**
 * 智能拼接 OpenAI 兼容接口路径：
 * - 若用户填了完整 `.../chat/completions`，原样保留；
 * - 若用户仅填了域名根路径（如 `https://api.deepseek.com` / `https://api.openai.com`），自动补 `/v1/chat/completions`；
 * - 若用户已填版本路径（如 `.../v1`、`.../v1beta/openai`、`.../api/paas/v4`、`.../api/v3`），直接补 `/chat/completions`。
 */
export function buildOpenAiChatUrl(baseUrl) {
    const clean = sanitizeExternalUrlBase(baseUrl, DEFAULT_EXTERNAL_API_CONFIG.openaiBaseUrl);
    if (/\/chat\/completions$/i.test(clean))
        return clean;
    try {
        const u = new URL(clean);
        const p = u.pathname.replace(/\/+$/, '');
        if (!p || p === '') {
            u.pathname = '/v1/chat/completions';
            return u.toString();
        }
        u.pathname = `${p}/chat/completions`;
        return u.toString();
    }
    catch {
        return `${clean}/chat/completions`;
    }
}
export function buildOpenAiModelsUrl(baseUrl) {
    const chatUrl = buildOpenAiChatUrl(baseUrl);
    return chatUrl.replace(/\/chat\/completions$/i, '/models');
}
export function buildGeminiGenerateUrl(baseUrl, model, { stream = true } = {}) {
    const cleanBase = sanitizeExternalUrlBase(baseUrl, DEFAULT_EXTERNAL_API_CONFIG.geminiBaseUrl)
        .replace(/\/v1beta(?:\/models)?$/i, '')
        .replace(/\/v1(?:\/models)?$/i, '');
    const cleanModel = String(model || DEFAULT_EXTERNAL_API_CONFIG.geminiModel)
        .trim()
        .replace(/^models\//i, '');
    const method = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    return `${cleanBase}/v1beta/models/${encodeURIComponent(cleanModel)}:${method}`;
}
export function buildGeminiModelsUrl(baseUrl) {
    const cleanBase = sanitizeExternalUrlBase(baseUrl, DEFAULT_EXTERNAL_API_CONFIG.geminiBaseUrl)
        .replace(/\/v1beta(?:\/models)?$/i, '')
        .replace(/\/v1(?:\/models)?$/i, '');
    return `${cleanBase}/v1beta/models`;
}
export function resolveExternalTurnModel(provider, extCfg, requestedModel = '', { isQuotaFallback = false } = {}) {
    const cfg = normalizeExternalApiConfig(extCfg);
    const configuredModel = provider === 'gemini-api' ? cfg.geminiModel : cfg.openaiModel;
    if (isQuotaFallback) {
        return configuredModel;
    }
    const req = String(requestedModel || '').trim();
    if (!req || isAgyInternalOnlyModelId(req)) {
        return configuredModel;
    }
    if (provider === 'gemini-api') {
        const stripped = req.replace(/^models\//i, '').replace(/-(?:low|medium|high|xhigh|max)$/i, '');
        return stripped || configuredModel;
    }
    return req;
}
export function redactSecretsFromError(errText, secrets = []) {
    let out = String(errText || '');
    for (const sec of secrets) {
        const s = String(sec || '').trim();
        if (s.length >= 8 && out.includes(s)) {
            out = out.split(s).join('[REDACTED_API_KEY]');
        }
    }
    return out.slice(0, 360);
}
// ── 轻量进程内多轮会话上下文缓存（配合 promptDiet 增量瘦身与自动换新） ────────
