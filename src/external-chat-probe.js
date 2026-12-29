import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * 外部大模型接口（OpenAI 兼容 & Google Gemini API）模型列表探测、连通性测试与连接预热 (src/external-chat-probe.js)
 */
function setupProbe({ normalizeExternalApiConfig, isExternalProviderConfigured, CURATED_GEMINI_API_MODELS, CURATED_OPENAI_MODELS, buildGeminiModelsUrl, buildOpenAiModelsUrl, routerLevels, resolveExternalReasoning, buildGeminiGenerateUrl, buildOpenAiChatUrl, runGeminiNativeRequest, runOpenAiCompatRequest, redactSecretsFromError, }) {
    return {
        normalizeExternalApiConfig,
        CURATED_GEMINI_API_MODELS,
        CURATED_OPENAI_MODELS,
        isExternalProviderConfigured,
        buildGeminiModelsUrl,
        buildOpenAiModelsUrl,
        routerLevels,
        resolveExternalReasoning,
        buildGeminiGenerateUrl,
        buildOpenAiChatUrl,
        runGeminiNativeRequest,
        runOpenAiCompatRequest,
        redactSecretsFromError,
    };
}
function createModelProbe({ normalizeExternalApiConfig, CURATED_GEMINI_API_MODELS, CURATED_OPENAI_MODELS, isExternalProviderConfigured, buildGeminiModelsUrl, buildOpenAiModelsUrl, routerLevels, }) {
    /**
     * 拉取外部 API 可用模型列表（供控制台模型工作室一键刷新与自由切换）。
     */
    async function probeExternalChatModels(extCfg, provider = 'openai-compat', { fetchImpl = fetch, timeoutMs = 6000 } = {}) {
        const cfg = normalizeExternalApiConfig(extCfg);
        const effProvider = provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
        const configuredModel = effProvider === 'gemini-api' ? cfg.geminiModel : cfg.openaiModel;
        const groupLabel = effProvider === 'gemini-api' ? 'Google Gemini API' : 'OpenAI 兼容 API';
        const curated = effProvider === 'gemini-api' ? CURATED_GEMINI_API_MODELS : CURATED_OPENAI_MODELS;
        const ensureConfiguredFirst = (list) => {
            const out = [];
            const seen = new Set();
            if (configuredModel) {
                const configuredKey = configuredModel.toLowerCase();
                seen.add(configuredKey);
                const hitCurated = list.find((m) => String(m.id).toLowerCase() === configuredKey);
                out.push({
                    id: configuredModel,
                    name: hitCurated?.name || `${configuredModel} (当前配置)`,
                    group: groupLabel,
                    ...(hitCurated?.reported ? { reported: hitCurated.reported } : {}),
                });
            }
            for (const item of list) {
                const id = String(item?.id || '').trim();
                const key = id.toLowerCase();
                if (!key || seen.has(key))
                    continue;
                seen.add(key);
                out.push({
                    id,
                    name: String(item?.name || id).trim(),
                    group: String(item?.group || groupLabel),
                    ...(item?.reported ? { reported: item.reported } : {}),
                });
            }
            return out;
        };
        if (!isExternalProviderConfigured(cfg, effProvider)) {
            return {
                models: ensureConfiguredFirst(curated),
                source: `${effProvider}-curated`,
                probed: false,
            };
        }
        try {
            if (effProvider === 'gemini-api') {
                const url = buildGeminiModelsUrl(cfg.geminiBaseUrl);
                const headers = { accept: 'application/json' };
                if (cfg.geminiApiKey)
                    headers['x-goog-api-key'] = cfg.geminiApiKey;
                const res = await fetchImpl(url, {
                    method: 'GET',
                    headers,
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (!res.ok)
                    throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const rawModels = Array.isArray(data?.models) ? data.models : [];
                const probed = [];
                for (const m of rawModels) {
                    const rawName = String(m?.name || '')
                        .trim()
                        .replace(/^models\//i, '');
                    if (!rawName || /embedding|aqa|imagen|veo|tts/i.test(rawName))
                        continue;
                    const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
                    if (methods.length > 0 && !methods.includes('generateContent'))
                        continue;
                    probed.push({
                        id: rawName,
                        name: String(m?.displayName || rawName).trim(),
                        group: groupLabel,
                    });
                }
                if (probed.length > 0) {
                    return {
                        models: ensureConfiguredFirst(probed),
                        source: 'gemini-api',
                        probed: true,
                    };
                }
            }
            else {
                const url = buildOpenAiModelsUrl(cfg.openaiBaseUrl);
                const isRouter = new URL(url).origin === 'https://openrouter.ai';
                const headers = { accept: 'application/json' };
                if (cfg.openaiApiKey)
                    headers.authorization = `Bearer ${cfg.openaiApiKey}`;
                const res = await fetchImpl(url, {
                    method: 'GET',
                    headers,
                    signal: AbortSignal.timeout(timeoutMs),
                });
                if (!res.ok)
                    throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const rawModels = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
                const probed = [];
                for (const m of rawModels) {
                    const id = String(typeof m === 'string' ? m : m?.id || m?.name || '').trim();
                    if (!id || /embedding|rerank|whisper|tts|moderation|dall-e/i.test(id))
                        continue;
                    probed.push({
                        id,
                        name: String((typeof m === 'object' && m?.display_name) || id).trim(),
                        ...(isRouter ? { reported: routerLevels(m?.reasoning) } : {}),
                        group: groupLabel,
                    });
                }
                if (probed.length > 0) {
                    return {
                        models: ensureConfiguredFirst(isRouter ? probed.slice(0, 1000) : probed.slice(0, 80)),
                        source: 'openai-compat',
                        probed: true,
                    };
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('external-chat-probe:lookup:probeExternalChatModels.URL', cause);
        }
        return {
            models: ensureConfiguredFirst(curated),
            source: `${effProvider}-curated`,
            probed: false,
        };
    }
    return { probeExternalChatModels };
}
function createConnectivityCheck({ normalizeExternalApiConfig, resolveExternalReasoning, isExternalProviderConfigured, buildGeminiGenerateUrl, buildOpenAiChatUrl, runGeminiNativeRequest, runOpenAiCompatRequest, redactSecretsFromError, }) {
    /**
     * 控制台一键测试外部聊天 API 连通性与首包延迟。
     */
    async function testExternalChatConnectivity(extCfg, provider = 'openai-compat', { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
        const startedAt = Date.now();
        const cfg = normalizeExternalApiConfig(extCfg);
        const options = provider === 'openai-compat' ? resolveExternalReasoning(cfg) : null;
        cfg.maxTokens = options?.choices?.length && options.effort !== 'off' ? 512 : 64;
        const effProvider = provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
        if (!isExternalProviderConfigured(cfg, effProvider)) {
            return {
                ok: false,
                provider: effProvider,
                latencyMs: 0,
                error: effProvider === 'gemini-api' ? '请先填写 Google Gemini API Key 与模型名' : '请先填写 OpenAI 兼容接口的 Base URL、API Key 与模型名',
            };
        }
        const targetModel = effProvider === 'gemini-api' ? cfg.geminiModel : cfg.openaiModel;
        const endpoint = effProvider === 'gemini-api' ? buildGeminiGenerateUrl(cfg.geminiBaseUrl, targetModel, { stream: true }) : buildOpenAiChatUrl(cfg.openaiBaseUrl);
        try {
            const runner = effProvider === 'gemini-api' ? runGeminiNativeRequest : runOpenAiCompatRequest;
            const res = await runner({
                extCfg: cfg,
                model: targetModel,
                systemInstruction: '你是连通性探测助手，请简短回复 OK。',
                historyMessages: [],
                promptText: 'ping',
                images: [],
                timeoutMs,
                signal: null,
                fetchImpl,
            });
            if (options && !res.response?.trim())
                throw new Error('服务已连接，但未返回正文，请降低思考强度后重试');
            return {
                ok: true,
                provider: effProvider,
                model: res.model || targetModel,
                endpoint,
                latencyMs: Math.max(1, Date.now() - startedAt),
                sampleReply: String(res.response || 'OK')
                    .trim()
                    .slice(0, 80) || 'OK',
            };
        }
        catch (error) {
            return {
                ok: false,
                provider: effProvider,
                model: targetModel,
                endpoint,
                latencyMs: Math.max(1, Date.now() - startedAt),
                error: redactSecretsFromError(error?.message ?? String(error), [cfg.openaiApiKey, cfg.geminiApiKey]),
            };
        }
    }
    return { testExternalChatConnectivity };
}
function createPrewarm({ normalizeExternalApiConfig, isExternalProviderConfigured, buildGeminiModelsUrl, buildOpenAiModelsUrl, }) {
    const PREWARM_ORIGIN_AT = new Map();
    async function prewarmExternalChatConnection(extCfg, provider = 'openai-compat', { fetchImpl = fetch, timeoutMs = 2500, minIntervalMs = 45_000, nowMs = Date.now() } = {}) {
        const cfg = normalizeExternalApiConfig(extCfg);
        const effProvider = provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
        if (!isExternalProviderConfigured(cfg, effProvider)) {
            return { prewarmed: false, reason: 'not_configured', provider: effProvider };
        }
        const probeUrl = effProvider === 'gemini-api' ? buildGeminiModelsUrl(cfg.geminiBaseUrl) : buildOpenAiModelsUrl(cfg.openaiBaseUrl);
        let originKey = effProvider + ':' + probeUrl;
        try {
            originKey = effProvider + ':' + new URL(probeUrl).origin;
        }
        catch (cause) {
            fallbackChannel.publish('external-chat-probe:lookup:prewarmExternalChatConnection.URL', cause);
        }
        const lastAt = PREWARM_ORIGIN_AT.get(originKey) || 0;
        if (minIntervalMs > 0 && lastAt > 0 && nowMs - lastAt < minIntervalMs) {
            return { prewarmed: false, cached: true, reason: 'recently_warm', provider: effProvider };
        }
        PREWARM_ORIGIN_AT.set(originKey, nowMs);
        while (PREWARM_ORIGIN_AT.size > 32) {
            const oldest = PREWARM_ORIGIN_AT.keys().next().value;
            if (!oldest)
                break;
            if (oldest !== undefined)
                PREWARM_ORIGIN_AT.delete(oldest);
        }
        try {
            const headers = { accept: 'application/json' };
            if (effProvider === 'gemini-api') {
                if (cfg.geminiApiKey)
                    headers['x-goog-api-key'] = cfg.geminiApiKey;
            }
            else if (cfg.openaiApiKey) {
                headers.authorization = 'Bearer ' + cfg.openaiApiKey;
            }
            const res = await fetchImpl(probeUrl, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(Math.max(500, Number(timeoutMs) || 2500)),
            });
            try {
                await res.body?.cancel?.();
            }
            catch (cause) {
                fallbackChannel.publish('external-chat-probe:cleanup:prewarmExternalChatConnection.cancel', cause);
            }
            return { prewarmed: true, status: res.status, provider: effProvider };
        }
        catch {
            return { prewarmed: false, reason: 'probe_failed', provider: effProvider };
        }
    }
    return { prewarmExternalChatConnection };
}
export function createExternalChatProbeMethods(options) {
    const input = setupProbe(options);
    const modelProbe = createModelProbe(input);
    const connectivityCheck = createConnectivityCheck(input);
    const prewarm = createPrewarm(input);
    return {
        probeExternalChatModels: modelProbe.probeExternalChatModels,
        testExternalChatConnectivity: connectivityCheck.testExternalChatConnectivity,
        prewarmExternalChatConnection: prewarm.prewarmExternalChatConnection,
    };
}
