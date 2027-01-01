import { asMap, parseStrictJsonObject } from './v5/semantic-json.js';
export { parseStrictJsonObject, sanitizeCanonicalFactKey } from './v5/semantic-json.js';
import { createEmbedding, createConnectivity } from './v5/semantic-embedding.js';
export { l2NormalizeVector, computeLocalSemanticVector } from './v5/semantic-embedding.js';
import { createSemanticProvider } from './v5/semantic-provider.js';
import { createDialogueTasks, createProfileTask, createAffectionTask } from './v5/semantic-memory.js';
import { createMemoryChat, memoryDefaults, normalizeMemoryOptions } from './v5/semantic-memory-channel.js';
/**
 * 统一双后端语义辅助层 (src/semantic-backend.js)
 *
 * 全部能力默认关闭（0 Token 基线），支持双后端：
 * 1. Antigravity 客户端无状态轻量模型（默认复用内置 LS 通道，无需额外 API Key）；
 * 2. 自定义 OpenAI 兼容 API / 本地 Ollama（含 `/chat/completions` 与 `/embeddings`）。
 * 外加 `local-hash` 纯本地零依赖 256 维多粒度语义向量兜底。
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_AGY_MODEL } from './agy-client.js';
import { safeModelLabel } from './sensitive.js';
const MAX_OPENAI_FALLBACKS = 5;
// Old stores must round-trip without new keys. Persist the entire channel once
// configured, including explicit false values and credential resets.
function withMemoryOptions(base, options) {
    const keys = Object.keys(memoryDefaults);
    const configured = keys.some(key => options[key] !== memoryDefaults[key]);
    return Object.defineProperties(base, Object.fromEntries(keys.map(key => [key, {
            value: options[key], enumerable: configured, writable: true, configurable: true,
        }])));
}
export const DEFAULT_SEMANTIC_AUX_CONFIG = Object.freeze(withMemoryOptions({
    enabled: false,
    deleteCompletedSemanticTurn: false,
    backend: 'antigravity', // 'antigravity' | 'openai-compatible'
    antigravityModel: DEFAULT_AGY_MODEL,
    openaiBaseUrl: '',
    openaiApiKey: '',
    openaiChatModel: '',
    disableThinking: false,
    disableThinkingScope: 'silence_only',
    openaiFallbacks: Object.freeze([]),
    embeddingEnabled: false,
    embeddingBackend: 'local-hash', // 'local-hash' | 'openai-compatible'
    embeddingBaseUrl: '',
    embeddingApiKey: '',
    embeddingModel: '',
    wakeEmbedTimeoutMs: 150,
    historyEmbedTimeoutMs: 1200,
    llmSilenceJudgeEnabled: false,
    sleepLlmEnabled: false,
    timeoutMs: 6000,
}, memoryDefaults));
function sanitizeUrlBase(raw) {
    const s = String(raw ?? '')
        .trim()
        .replace(/\/+$/, '');
    if (!s)
        return '';
    if (!/^https?:\/\//i.test(s))
        return '';
    return s.slice(0, 300);
}
// 这里使用已校验的 URL。解析 hostname 后再判断，避免把 127.0.0.1.example 当成本机。
export function hasInsecureFallbackKey({ baseUrl, apiKey }) {
    if (!apiKey)
        return false;
    const { protocol, hostname } = new URL(baseUrl);
    return (protocol === 'http:' && hostname !== 'localhost' && hostname !== 'localhost.' && hostname !== '[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(hostname));
}
function normalizeOpenaiFallbacks(raw, previous) {
    const prev = Array.isArray(previous) ? previous : [];
    const rows = Array.isArray(raw) ? raw : prev;
    const result = [];
    for (const value of rows) {
        const row = asMap(value);
        if (!row || typeof row.baseUrl !== 'string' || typeof row.model !== 'string')
            continue;
        const baseUrl = row.baseUrl.trim().replace(/\/+$/, '');
        const model = row.model.trim();
        if (!model || model.length > 100 || /[\u0000-\u001f\u007f]/.test(model))
            continue;
        if (baseUrl.length > 300 || !/^https?:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(baseUrl))
            continue;
        try {
            const url = new URL(baseUrl);
            if (url.username || url.password)
                continue;
        }
        catch {
            continue;
        }
        if (row.enabled !== undefined && typeof row.enabled !== 'boolean')
            continue;
        if (row.apiKey != null && typeof row.apiKey !== 'string')
            continue;
        // 按稳定 ID 匹配，禁止按列表位置继承密钥，也不能把旧密钥发往新地址。
        // 无 ID 的手写配置仅在地址和模型唯一匹配时沿用旧密钥。
        const id = typeof row.id === 'string' && /^[\da-f-]{36}$/i.test(row.id) ? row.id : '';
        const matches = prev.filter((p) => p?.baseUrl === baseUrl && (id ? p.id === id : p.model === model));
        const saved = matches.length === 1 ? matches[0] : null;
        const savedId = id || saved?.id;
        const duplicate = result.some((item) => item.id === savedId);
        let apiKey = (row.apiKey || '').trim();
        if (!apiKey && !duplicate)
            apiKey = saved?.apiKey || '';
        if (row.clearApiKey === true)
            apiKey = '';
        if (apiKey.length > 240 || /[\u0000-\u001f\u007f]/.test(apiKey))
            continue;
        result.push({
            id: savedId && !duplicate ? savedId : randomUUID(),
            baseUrl,
            apiKey,
            model,
            // 旧面板未提交开关时只保留原通道的设置，新模型不继承主通道或其他行。
            disableThinking: (row.disableThinking ?? (!duplicate && saved?.model === model && saved.disableThinking)) === true,
            // 手写配置可能绕过保存路由。保留条目供修正，但不能携带密钥通过公网明文发送。
            enabled: row.enabled !== false && !hasInsecureFallbackKey({ baseUrl, apiKey }),
        });
        if (result.length === MAX_OPENAI_FALLBACKS)
            break;
    }
    return result;
}
function thinkingScope(value) {
    return value === 'all' ? 'all' : 'silence_only';
}
export function normalizeSemanticAuxConfig(raw = {}, existing = DEFAULT_SEMANTIC_AUX_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const prev = existing && typeof existing === 'object' ? existing : DEFAULT_SEMANTIC_AUX_CONFIG;
    const backend = src.backend === 'antigravity' || src.backend === 'openai-compatible'
        ? src.backend
        : ['antigravity', 'openai-compatible'].includes(prev.backend)
            ? prev.backend
            : DEFAULT_SEMANTIC_AUX_CONFIG.backend;
    const embeddingBackend = src.embeddingBackend === 'openai-compatible' || src.embeddingBackend === 'local-hash'
        ? src.embeddingBackend
        : ['openai-compatible', 'local-hash'].includes(prev.embeddingBackend)
            ? prev.embeddingBackend
            : DEFAULT_SEMANTIC_AUX_CONFIG.embeddingBackend;
    const rawTimeout = src.timeoutMs !== undefined ? Number(src.timeoutMs) : Number(prev.timeoutMs);
    const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(60_000, Math.max(1500, Math.round(rawTimeout))) : DEFAULT_SEMANTIC_AUX_CONFIG.timeoutMs;
    const nextOpenaiKey = src.clearOpenaiApiKey === true
        ? ''
        : String(src.openaiApiKey || '').trim() || String(prev.openaiApiKey || '').trim();
    const nextEmbedKey = src.clearEmbeddingApiKey === true
        ? ''
        : String(src.embeddingApiKey || '').trim() || String(prev.embeddingApiKey || '').trim();
    const wakeBudget = (key) => {
        const value = Number(src[key] ?? prev[key]);
        return Number.isFinite(value) && value > 0 ? Math.min(60000, Math.max(1, Math.round(value))) : DEFAULT_SEMANTIC_AUX_CONFIG[key];
    };
    const k1 = nextOpenaiKey.slice(0, 240);
    const k2 = nextEmbedKey.slice(0, 240);
    const previousBase = sanitizeUrlBase(prev.openaiBaseUrl);
    const previousModel = String(prev.openaiChatModel ?? '')
        .trim()
        .slice(0, 100);
    const openaiBaseUrl = src.openaiBaseUrl !== undefined ? sanitizeUrlBase(src.openaiBaseUrl) : previousBase;
    const openaiChatModel = String(src.openaiChatModel ?? previousModel)
        .trim()
        .slice(0, 100);
    // 旧表单省略开关时，只能沿用同一地址、同一模型的设置。
    const samePrimary = openaiBaseUrl === previousBase && openaiChatModel === previousModel;
    return withMemoryOptions({
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
        deleteCompletedSemanticTurn: (src.deleteCompletedSemanticTurn ?? prev.deleteCompletedSemanticTurn) === true,
        backend,
        antigravityModel: String(src.antigravityModel ?? prev.antigravityModel ?? DEFAULT_SEMANTIC_AUX_CONFIG.antigravityModel)
            .trim()
            .slice(0, 80) || DEFAULT_SEMANTIC_AUX_CONFIG.antigravityModel,
        openaiBaseUrl,
        openaiApiKey: k1,
        openaiChatModel,
        disableThinking: (src.disableThinking ?? (samePrimary && prev.disableThinking)) === true,
        disableThinkingScope: thinkingScope(src.disableThinkingScope === undefined ? prev.disableThinkingScope : src.disableThinkingScope),
        openaiFallbacks: normalizeOpenaiFallbacks(src.openaiFallbacks, prev.openaiFallbacks),
        embeddingEnabled: src.embeddingEnabled !== undefined ? Boolean(src.embeddingEnabled) : Boolean(prev.embeddingEnabled),
        embeddingBackend,
        embeddingBaseUrl: src.embeddingBaseUrl !== undefined ? sanitizeUrlBase(src.embeddingBaseUrl) : sanitizeUrlBase(prev.embeddingBaseUrl),
        embeddingApiKey: k2,
        wakeEmbedTimeoutMs: wakeBudget('wakeEmbedTimeoutMs'),
        historyEmbedTimeoutMs: wakeBudget('historyEmbedTimeoutMs'),
        embeddingModel: String(src.embeddingModel ?? prev.embeddingModel ?? '')
            .trim()
            .slice(0, 100),
        llmSilenceJudgeEnabled: src.llmSilenceJudgeEnabled !== undefined ? Boolean(src.llmSilenceJudgeEnabled) : Boolean(prev.llmSilenceJudgeEnabled),
        sleepLlmEnabled: src.sleepLlmEnabled !== undefined ? Boolean(src.sleepLlmEnabled) : Boolean(prev.sleepLlmEnabled),
        timeoutMs,
    }, normalizeMemoryOptions(src, prev, openaiBaseUrl));
}
// 配置加载和热更新都将密钥加入现有的日志脱敏机制。
export function protectSemanticAuxKeys(cfg, remember) {
    if (!cfg || typeof remember !== 'function')
        return;
    if (cfg.memoryOpenaiApiKey)
        remember(cfg.memoryOpenaiApiKey);
    if (cfg.openaiApiKey)
        remember(cfg.openaiApiKey);
    if (cfg.embeddingApiKey)
        remember(cfg.embeddingApiKey);
    for (const entry of cfg.openaiFallbacks || []) {
        if (entry.apiKey)
            remember(entry.apiKey);
    }
}
/**
 * 脱敏返回配置：绝不暴露明文 API Key，仅保留 has* 布尔标志。
 */
export function maskSemanticAuxConfig(cfg = DEFAULT_SEMANTIC_AUX_CONFIG) {
    const c = normalizeSemanticAuxConfig(cfg);
    return {
        enabled: c.enabled,
        deleteCompletedSemanticTurn: c.deleteCompletedSemanticTurn,
        backend: c.backend,
        antigravityModel: c.antigravityModel,
        openaiBaseUrl: c.openaiBaseUrl,
        hasOpenaiApiKey: Boolean(c.openaiApiKey),
        openaiChatModel: c.openaiChatModel,
        disableThinking: c.disableThinking,
        disableThinkingScope: c.disableThinkingScope,
        openaiFallbacks: c.openaiFallbacks.map(({ id, baseUrl, apiKey, model, enabled, disableThinking }) => ({
            id,
            baseUrl,
            model,
            enabled,
            disableThinking,
            hasApiKey: Boolean(apiKey),
        })),
        embeddingEnabled: c.embeddingEnabled,
        embeddingBackend: c.embeddingBackend,
        embeddingBaseUrl: c.embeddingBaseUrl,
        hasEmbeddingApiKey: Boolean(c.embeddingApiKey),
        embeddingModel: c.embeddingModel,
        wakeEmbedTimeoutMs: c.wakeEmbedTimeoutMs,
        historyEmbedTimeoutMs: c.historyEmbedTimeoutMs,
        llmSilenceJudgeEnabled: c.llmSilenceJudgeEnabled,
        ...(Object.prototype.propertyIsEnumerable.call(c, 'memoryModelBackend') ? {
            autoPromoteGlobalKnowledge: c.autoPromoteGlobalKnowledge === true,
            memoryModelBackend: c.memoryModelBackend, memoryOpenaiModel: c.memoryOpenaiModel,
            memoryOpenaiBaseUrl: c.memoryOpenaiBaseUrl, memoryAntigravityModel: c.memoryAntigravityModel,
            hasMemoryOpenaiApiKey: Boolean(c.memoryOpenaiApiKey), memoryModelFallbackToDefault: c.memoryModelFallbackToDefault,
            autoMemberConsolidateEnabled: c.autoMemberConsolidateEnabled, autoMemberConsolidateMaxMembers: c.autoMemberConsolidateMaxMembers,
            autoMemberConsolidateMinPending: c.autoMemberConsolidateMinPending,
        } : {}),
        sleepLlmEnabled: c.sleepLlmEnabled,
        timeoutMs: c.timeoutMs,
    };
}
function configureClient({ getConfig, antigravityChatFn = null, antigravityReadyFn = null, fetchImpl = fetch, log = () => { } } = {}) {
    const sourceCfg = () => (typeof getConfig === 'function' && getConfig()) || {};
    const readCfg = () => normalizeSemanticAuxConfig(sourceCfg());
    function primaryUnchanged(saved) {
        const live = readCfg();
        return ['enabled', 'backend', 'openaiBaseUrl', 'openaiChatModel', 'openaiApiKey', 'memoryModelBackend', 'memoryOpenaiApiKey', 'memoryOpenaiModel', 'memoryOpenaiBaseUrl', 'disableThinking', 'disableThinkingScope'].every((key) => live[key] === saved[key]);
    }
    return {
        sourceCfg,
        readCfg,
        primaryUnchanged,
        fetchImpl,
        log,
        antigravityChatFn,
        antigravityReadyFn,
        normalizeOpenaiFallbacks,
        thinkingScope,
        normalizeSemanticAuxConfig,
    };
}
function createChatApi({ readCfg, antigravityChatFn }, callOpenAiChat) {
    async function requestChat({ images = [], systemPrompt = '', userPrompt = '', timeoutMs, configOverride = null, taskKind = '', } = {}) {
        const saved = readCfg();
        const cfg = configOverride ? normalizeSemanticAuxConfig(configOverride, saved) : saved;
        const maxTimeout = /^(?:sleep_consolidation|member_consolidate|memory_override)$/.test(taskKind) ? 120_000 : 60_000;
        const effTimeout = Math.min(maxTimeout, Math.max(1500, Number(timeoutMs) || cfg.timeoutMs));
        // 只对诊断用的模型名做脱敏，发给供应商的 model 保持原值。
        const keys = [];
        protectSemanticAuxKeys(saved, (key) => keys.push(key));
        if (configOverride)
            protectSemanticAuxKeys(cfg, (key) => keys.push(key));
        const modelLabel = (model) => safeModelLabel(model, keys);
        if (cfg.backend === 'openai-compatible') {
            return callOpenAiChat({
                images,
                systemPrompt,
                userPrompt,
                cfg,
                saved,
                timeoutMs: effTimeout,
                taskKind,
                modelLabel,
            });
        }
        if (images.length)
            throw new Error('当前辅助通道不支持图片');
        if (typeof antigravityChatFn !== 'function') {
            throw new Error('Antigravity 无状态轻量模型通道当前不可用');
        }
        const result = await antigravityChatFn({
            ...(taskKind === 'memory_override' ? { memoryOnly: true } : {}),
            model: cfg.antigravityModel,
            prompt: systemPrompt ? `${systemPrompt}\n\n${userPrompt}` : userPrompt,
            timeoutMs: effTimeout,
        });
        // 兼容只返回文本的旧适配器，也接受 Bridge 返回的实际命中模型。
        return {
            content: typeof result === 'string' ? result : String(asMap(result).response ?? ''),
            model: modelLabel(String(asMap(result).model || '') || cfg.antigravityModel),
        };
    }
    async function chat(options = {}) {
        return (await requestChat(options)).content;
    }
    async function chatJson(options = {}) {
        const raw = await chat(options);
        return parseChatJson(raw);
    }
    async function chatJsonWithMeta(options = {}) {
        const started = performance.now();
        const { content, reasoning = '', model } = await requestChat(options);
        const meta = {
            rawText: content.slice(0, 2000),
            reasoning,
            model,
            latencyMs: Math.round(performance.now() - started),
        };
        try {
            // 只裁剪展示副本，长响应仍按完整文本解析。
            return { data: parseChatJson(content), ...meta };
        }
        catch (err) {
            // 仅供显式请求元数据的调用方诊断；不写入错误消息或可枚举字段。
            Object.defineProperty(err, 'chatMeta', { value: meta });
            throw err;
        }
    }
    function parseChatJson(raw) {
        try {
            return parseStrictJsonObject(raw);
        }
        catch {
            throw new SyntaxError(raw ? '无法解析模型 JSON 输出' : '模型返回为空');
        }
    }
    return { chat, chatJson, chatJsonWithMeta, requestChat, parseChatJson };
}
function profileReference(currentProfile) {
    return `【现有画像参考】${JSON.stringify({
        relation: currentProfile?.relation || '',
        aliases: currentProfile?.aliases || [],
        tags: currentProfile?.tags || [],
        jokes: currentProfile?.jokes || [],
        summary: currentProfile?.summary || '',
    })}`;
}
/**
 * 创建统一双后端语义辅助客户端。
 */
export function createSemanticAuxClient(options = {}) {
    const context = configureClient(options);
    const { readCfg, antigravityChatFn, antigravityReadyFn } = context;
    const { callOpenAiChat, describeImageWithLlm } = createSemanticProvider(context);
    const api = createChatApi(context, callOpenAiChat);
    const { chat, chatJson, chatJsonWithMeta } = api;
    const embedText = createEmbedding(context);
    const testConnectivity = createConnectivity(context, api, embedText);
    const memoryChat = createMemoryChat(readCfg, chatJson, context.log, options.onTrace);
    const { judgeSilenceWithLlm, consolidateEventsWithLlm } = createDialogueTasks({ ...api, chatJson: memoryChat }, readCfg);
    const consolidateMemberProfileWithLlm = createProfileTask(readCfg, memoryChat, profileReference);
    const evaluateAffectionWithLlm = createAffectionTask(chatJson);
    return {
        getConfig: readCfg,
        chat,
        async isChatReady({ force = false } = {}) {
            const cfg = readCfg();
            if (!cfg.enabled)
                return false;
            if (cfg.backend === 'openai-compatible')
                return URL.canParse(cfg.openaiBaseUrl);
            return typeof antigravityChatFn === 'function' && (!antigravityReadyFn || (await antigravityReadyFn({ force })));
        },
        chatJson,
        chatJsonWithMeta,
        embedText,
        judgeSilenceWithLlm,
        consolidateEventsWithLlm,
        consolidateMemberProfileWithLlm,
        evaluateAffectionWithLlm,
        describeImageWithLlm,
        testConnectivity,
    };
}
