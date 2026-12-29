import { buildApiUrl } from './semantic-provider.js';
import { asMap } from './semantic-json.js';
export function l2NormalizeVector(vec) {
    if (!Array.isArray(vec) || vec.length === 0)
        return [];
    let sumSq = 0;
    for (let i = 0; i < vec.length; i += 1) {
        const v = Number(vec[i]) || 0;
        sumSq += v * v;
    }
    const norm = Math.sqrt(sumSq);
    if (!Number.isFinite(norm) || norm <= 0)
        return vec.map(() => 0);
    return vec.map((v) => Number(((Number(v) || 0) / norm).toFixed(6)));
}
function fnv1aHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}
/**
 * 零依赖本地多粒度字符 n-gram + 词根特征 L2 归一化向量（默认 256 维）。
 */
export function computeLocalSemanticVector(text, dim = 256) {
    const d = Math.min(512, Math.max(32, Math.round(Number(dim) || 256)));
    const s = String(text ?? '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    const vec = new Array(d).fill(0);
    if (!s)
        return vec;
    // 1. 英文词元特征
    const words = s.match(/[a-z0-9_+-]{2,20}/g) || [];
    for (const w of words) {
        const idx = fnv1aHash(`w:${w}`) % d;
        const sign = fnv1aHash(`s:${w}`) & 1 ? 1 : -1;
        vec[idx] += 2.0 * sign;
    }
    // 2. CJK / 全串 1-gram, 2-gram, 3-gram 特征
    const chars = Array.from(s.replace(/\s+/g, ''));
    for (let i = 0; i < chars.length; i += 1) {
        const c1 = chars[i];
        if (/[\u4e00-\u9fff]/.test(c1)) {
            vec[fnv1aHash(`c1:${c1}`) % d] += 0.9 * (fnv1aHash(`sg1:${c1}`) & 1 ? 1 : -1);
        }
        if (i + 1 < chars.length) {
            const g2 = c1 + chars[i + 1];
            vec[fnv1aHash(`g2:${g2}`) % d] += 1.6 * (fnv1aHash(`sg2:${g2}`) & 1 ? 1 : -1);
        }
        if (i + 2 < chars.length) {
            const g3 = c1 + chars[i + 1] + chars[i + 2];
            vec[fnv1aHash(`g3:${g3}`) % d] += 1.2 * (fnv1aHash(`sg3:${g3}`) & 1 ? 1 : -1);
        }
    }
    return l2NormalizeVector(vec);
}
function embeddingToken(cfg, base) {
    return cfg.embeddingApiKey || (base === cfg.openaiBaseUrl ? cfg.openaiApiKey : '');
}
export function createEmbedding({ normalizeSemanticAuxConfig, readCfg, fetchImpl }) {
    async function embedText(text, { timeoutMs, configOverride = null } = {}) {
        const cfg = configOverride ? normalizeSemanticAuxConfig(configOverride, readCfg()) : readCfg();
        const clean = String(text ?? '')
            .trim()
            .slice(0, 2000);
        if (!clean)
            return [];
        if (cfg.embeddingBackend === 'local-hash') {
            return computeLocalSemanticVector(clean);
        }
        const effTimeout = Math.min(30_000, Math.max(1500, Number(timeoutMs) || cfg.timeoutMs));
        const base = cfg.embeddingBaseUrl || cfg.openaiBaseUrl;
        if (!base) {
            throw new Error('未配置 Embedding API Base URL（若无外部向量接口，请切换为「纯本地 256 维多粒度特征向量」）');
        }
        const tok = embeddingToken(cfg, base);
        const model = cfg.embeddingModel || 'text-embedding-3-small';
        const trimmedBase = String(base).trim().replace(/\/+$/, '');
        const isLegacyOllamaEmbeddings = /\/api\/embeddings$/i.test(trimmedBase);
        const isOllamaApiEmbed = /\/api\/embed$/i.test(trimmedBase);
        const endpoint = isLegacyOllamaEmbeddings || isOllamaApiEmbed ? trimmedBase : buildApiUrl(trimmedBase, '/embeddings');
        const headers = { 'content-type': 'application/json' };
        if (tok)
            headers.authorization = `Bearer ${tok}`;
        // OpenAI 兼容接口（如 Gemini OpenAI 兼容层 /v1beta/openai/embeddings）对未知字段 prompt 严格返回 400，仅传 { model, input }
        const payload = isLegacyOllamaEmbeddings ? { model, prompt: clean } : { model, input: clean };
        const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            signal: AbortSignal.timeout(effTimeout),
            body: JSON.stringify(payload),
        });
        const rawText = await res.text();
        if (!res.ok) {
            throw new Error(`Embedding HTTP ${res.status}: ${rawText.slice(0, 160)}`);
        }
        const json = JSON.parse(rawText);
        const vec = json?.data?.[0]?.embedding ?? (Array.isArray(json?.embeddings?.[0]) ? json.embeddings[0] : null) ?? json?.embedding ?? null;
        if (!Array.isArray(vec) || vec.length === 0) {
            throw new Error('Embedding 接口返回向量为空');
        }
        return l2NormalizeVector(vec.map((n) => Number(n) || 0));
    }
    return embedText;
}
export function createConnectivity({ normalizeSemanticAuxConfig, readCfg, log }, { requestChat, parseChatJson }, embedText) {
    async function testConnectivity(rawOverride = null) {
        const baseCfg = readCfg();
        const cfg = rawOverride && typeof rawOverride === 'object' && Object.keys(rawOverride).length > 0
            ? normalizeSemanticAuxConfig(rawOverride, baseCfg)
            : baseCfg;
        const out = {
            ok: true,
            chat: null,
            embedding: null,
        };
        try {
            const t0 = Date.now();
            const { content, model, position } = await requestChat({
                systemPrompt: '仅输出 {"pong": true}',
                userPrompt: 'ping',
                // 模拟唤醒精判，确保默认范围下也能测到各通道对关思考参数的兼容性。
                taskKind: 'silence_judge',
                timeoutMs: cfg.timeoutMs,
                configOverride: rawOverride,
            });
            const chatRes = parseChatJson(content);
            out.chat = {
                ok: Boolean(chatRes && typeof chatRes === 'object'),
                backend: cfg.backend,
                model,
                position,
                latencyMs: Date.now() - t0,
            };
        }
        catch (err) {
            out.ok = false;
            out.chat = {
                ok: false,
                backend: cfg.backend,
                error: String(asMap(err).message || err).slice(0, 180),
            };
        }
        if (cfg.embeddingEnabled) {
            try {
                const t0 = Date.now();
                const vec = await embedText('connectivity test', { configOverride: cfg });
                out.embedding = {
                    ok: vec.length > 0,
                    backend: cfg.embeddingBackend,
                    model: cfg.embeddingBackend === 'local-hash' ? 'local-hash-256d' : cfg.embeddingModel || 'text-embedding-3-small',
                    dim: vec.length,
                    latencyMs: Date.now() - t0,
                };
            }
            catch (err) {
                out.ok = false;
                out.embedding = {
                    ok: false,
                    backend: cfg.embeddingBackend,
                    error: String(asMap(err).message || err).slice(0, 180),
                };
            }
        }
        log(`[semantic-aux] 连通性测试完成: ok=${out.ok}`);
        return out;
    }
    return testConnectivity;
}
