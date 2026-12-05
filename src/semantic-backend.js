/**
 * 统一双后端语义辅助层 (src/semantic-backend.js)
 *
 * 全部能力默认关闭（0 Token 基线），支持双后端：
 * 1. Antigravity 客户端无状态轻量模型（默认复用内置 LS 通道，无需额外 API Key）；
 * 2. 自定义 OpenAI 兼容 API / 本地 Ollama（含 `/chat/completions` 与 `/embeddings`）。
 * 外加 `local-hash` 纯本地零依赖 256 维多粒度语义向量兜底。
 */

import { DEFAULT_AGY_MODEL } from './agy-client.js';

export const DEFAULT_SEMANTIC_AUX_CONFIG = Object.freeze({
  enabled: false,
  backend: 'antigravity', // 'antigravity' | 'openai-compatible'
  antigravityModel: DEFAULT_AGY_MODEL,
  openaiBaseUrl: '',
  openaiApiKey: '',
  openaiChatModel: '',
  embeddingEnabled: false,
  embeddingBackend: 'openai-compatible', // 'openai-compatible' | 'local-hash'
  embeddingBaseUrl: '',
  embeddingApiKey: '',
  embeddingModel: '',
  llmSilenceJudgeEnabled: false,
  sleepLlmEnabled: false,
  timeoutMs: 6000,
});

function sanitizeUrlBase(raw) {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return '';
  return s.slice(0, 300);
}

export function normalizeSemanticAuxConfig(raw = {}, existing = DEFAULT_SEMANTIC_AUX_CONFIG) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const prev = existing && typeof existing === 'object' ? existing : DEFAULT_SEMANTIC_AUX_CONFIG;

  const backend = ['antigravity', 'openai-compatible'].includes(src.backend)
    ? src.backend
    : (['antigravity', 'openai-compatible'].includes(prev.backend) ? prev.backend : DEFAULT_SEMANTIC_AUX_CONFIG.backend);
  const embeddingBackend = ['openai-compatible', 'local-hash'].includes(src.embeddingBackend)
    ? src.embeddingBackend
    : (['openai-compatible', 'local-hash'].includes(prev.embeddingBackend) ? prev.embeddingBackend : DEFAULT_SEMANTIC_AUX_CONFIG.embeddingBackend);

  const rawTimeout = src.timeoutMs !== undefined ? Number(src.timeoutMs) : Number(prev.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(30_000, Math.max(1500, Math.round(rawTimeout)))
    : DEFAULT_SEMANTIC_AUX_CONFIG.timeoutMs;

  const nextOpenaiKey = src.openaiApiKey !== undefined
    ? (String(src.openaiApiKey || '').trim() || String(prev.openaiApiKey || '').trim())
    : String(prev.openaiApiKey || '').trim();
  const nextEmbedKey = src.embeddingApiKey !== undefined
    ? (String(src.embeddingApiKey || '').trim() || String(prev.embeddingApiKey || '').trim())
    : String(prev.embeddingApiKey || '').trim();

  const k1 = nextOpenaiKey.slice(0, 240);
  const k2 = nextEmbedKey.slice(0, 240);

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
    backend,
    antigravityModel: String(src.antigravityModel ?? prev.antigravityModel ?? DEFAULT_SEMANTIC_AUX_CONFIG.antigravityModel).trim().slice(0, 80) || DEFAULT_SEMANTIC_AUX_CONFIG.antigravityModel,
    openaiBaseUrl: src.openaiBaseUrl !== undefined ? sanitizeUrlBase(src.openaiBaseUrl) : sanitizeUrlBase(prev.openaiBaseUrl),
    openaiApiKey: k1,
    openaiChatModel: String(src.openaiChatModel ?? prev.openaiChatModel ?? '').trim().slice(0, 100),
    embeddingEnabled: src.embeddingEnabled !== undefined ? Boolean(src.embeddingEnabled) : Boolean(prev.embeddingEnabled),
    embeddingBackend,
    embeddingBaseUrl: src.embeddingBaseUrl !== undefined ? sanitizeUrlBase(src.embeddingBaseUrl) : sanitizeUrlBase(prev.embeddingBaseUrl),
    embeddingApiKey: k2,
    embeddingModel: String(src.embeddingModel ?? prev.embeddingModel ?? '').trim().slice(0, 100),
    llmSilenceJudgeEnabled: src.llmSilenceJudgeEnabled !== undefined ? Boolean(src.llmSilenceJudgeEnabled) : Boolean(prev.llmSilenceJudgeEnabled),
    sleepLlmEnabled: src.sleepLlmEnabled !== undefined ? Boolean(src.sleepLlmEnabled) : Boolean(prev.sleepLlmEnabled),
    timeoutMs,
  };
}

/**
 * 脱敏返回配置：绝不暴露明文 API Key，仅保留 has* 布尔标志。
 */
export function maskSemanticAuxConfig(cfg = DEFAULT_SEMANTIC_AUX_CONFIG) {
  const c = normalizeSemanticAuxConfig(cfg);
  return {
    enabled: c.enabled,
    backend: c.backend,
    antigravityModel: c.antigravityModel,
    openaiBaseUrl: c.openaiBaseUrl,
    hasOpenaiApiKey: Boolean(c.openaiApiKey),
    openaiChatModel: c.openaiChatModel,
    embeddingEnabled: c.embeddingEnabled,
    embeddingBackend: c.embeddingBackend,
    embeddingBaseUrl: c.embeddingBaseUrl,
    hasEmbeddingApiKey: Boolean(c.embeddingApiKey),
    embeddingModel: c.embeddingModel,
    llmSilenceJudgeEnabled: c.llmSilenceJudgeEnabled,
    sleepLlmEnabled: c.sleepLlmEnabled,
    timeoutMs: c.timeoutMs,
  };
}

export function l2NormalizeVector(vec) {
  if (!Array.isArray(vec) || vec.length === 0) return [];
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]) || 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 0) return vec.map(() => 0);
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
  const s = String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const vec = new Array(d).fill(0);
  if (!s) return vec;

  // 1. 英文词元特征
  const words = s.match(/[a-z0-9_+-]{2,20}/g) || [];
  for (const w of words) {
    const idx = fnv1aHash(`w:${w}`) % d;
    const sign = (fnv1aHash(`s:${w}`) & 1) ? 1 : -1;
    vec[idx] += 2.0 * sign;
  }

  // 2. CJK / 全串 1-gram, 2-gram, 3-gram 特征
  const chars = Array.from(s.replace(/\s+/g, ''));
  for (let i = 0; i < chars.length; i += 1) {
    const c1 = chars[i];
    if (/[\u4e00-\u9fff]/.test(c1)) {
      vec[fnv1aHash(`c1:${c1}`) % d] += 0.9 * ((fnv1aHash(`sg1:${c1}`) & 1) ? 1 : -1);
    }
    if (i + 1 < chars.length) {
      const g2 = c1 + chars[i + 1];
      vec[fnv1aHash(`g2:${g2}`) % d] += 1.6 * ((fnv1aHash(`sg2:${g2}`) & 1) ? 1 : -1);
    }
    if (i + 2 < chars.length) {
      const g3 = c1 + chars[i + 1] + chars[i + 2];
      vec[fnv1aHash(`g3:${g3}`) % d] += 1.2 * ((fnv1aHash(`sg3:${g3}`) & 1) ? 1 : -1);
    }
  }

  return l2NormalizeVector(vec);
}

/**
 * 稳健从模型输出文本提取严格 JSON 对象（自动剥离 ```json 围栏与前后闲聊）。
 */
export function parseStrictJsonObject(rawText) {
  const s = String(rawText ?? '').trim();
  if (!s) throw new Error('模型返回为空');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    const direct = JSON.parse(candidate);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
  } catch {}

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = candidate.slice(firstBrace, lastBrace + 1);
    const parsed = JSON.parse(sliced);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  }
  throw new Error(`无法解析模型 JSON 输出: ${s.slice(0, 80)}`);
}

function buildApiUrl(baseUrl, suffixPath) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) throw new Error('未配置 API Base URL');
  const cleanSuffix = suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`;
  return `${cleanBase}${cleanSuffix}`;
}

/**
 * 创建统一双后端语义辅助客户端。
 */
export function createSemanticAuxClient({
  getConfig,
  antigravityChatFn = null,
  fetchImpl = fetch,
  log = () => {},
} = {}) {
  const readCfg = () => normalizeSemanticAuxConfig(typeof getConfig === 'function' ? getConfig() : {});

  async function callOpenAiChat({ systemPrompt, userPrompt, cfg, timeoutMs }) {
    const endpoint = buildApiUrl(cfg.openaiBaseUrl, '/chat/completions');
    const model = cfg.openaiChatModel || 'gpt-4o-mini';
    const headers = { 'content-type': 'application/json' };
    if (cfg.openaiApiKey) headers.authorization = `Bearer ${cfg.openaiApiKey}`;

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`OpenAI Chat HTTP ${res.status}: ${text.slice(0, 160)}`);
    }
    const json = JSON.parse(text);
    const content = json?.choices?.[0]?.message?.content ?? json?.message?.content ?? '';
    return String(content || '');
  }

  async function chatJson({ systemPrompt = '', userPrompt = '', timeoutMs } = {}) {
    const cfg = readCfg();
    const effTimeout = Math.min(30_000, Math.max(1500, Number(timeoutMs) || cfg.timeoutMs));
    let raw = '';
    if (cfg.backend === 'openai-compatible') {
      raw = await callOpenAiChat({ systemPrompt, userPrompt, cfg, timeoutMs: effTimeout });
    } else {
      if (typeof antigravityChatFn !== 'function') {
        throw new Error('Antigravity 无状态轻量模型通道当前不可用');
      }
      raw = await antigravityChatFn({
        model: cfg.antigravityModel,
        prompt: systemPrompt ? `${systemPrompt}\n\n${userPrompt}` : userPrompt,
        timeoutMs: effTimeout,
      });
    }
    return parseStrictJsonObject(raw);
  }

  async function embedText(text, { timeoutMs } = {}) {
    const cfg = readCfg();
    const clean = String(text ?? '').trim().slice(0, 2000);
    if (!clean) return [];
    if (cfg.embeddingBackend === 'local-hash') {
      return computeLocalSemanticVector(clean);
    }

    const effTimeout = Math.min(30_000, Math.max(1500, Number(timeoutMs) || cfg.timeoutMs));
    const base = cfg.embeddingBaseUrl || cfg.openaiBaseUrl;
    const tok = cfg.embeddingApiKey || cfg.openaiApiKey;
    const model = cfg.embeddingModel || 'text-embedding-3-small';
    const endpoint = buildApiUrl(base, '/embeddings');
    const headers = { 'content-type': 'application/json' };
    if (tok) headers.authorization = `Bearer ${tok}`;

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(effTimeout),
      body: JSON.stringify({ model, input: clean, prompt: clean }),
    });
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`Embedding HTTP ${res.status}: ${rawText.slice(0, 160)}`);
    }
    const json = JSON.parse(rawText);
    const vec = json?.data?.[0]?.embedding ?? json?.embedding ?? null;
    if (!Array.isArray(vec) || vec.length === 0) {
      throw new Error('Embedding 接口返回向量为空');
    }
    return l2NormalizeVector(vec.map((n) => Number(n) || 0));
  }

  async function judgeSilenceWithLlm({ key = '', text = '', recentMessages = [] } = {}) {
    const recentSlice = (Array.isArray(recentMessages) ? recentMessages : [])
      .slice(-5)
      .map((m) => `${m?.isSelf ? '[我]' : `[${m?.sender || '群友'}]`} ${String(m?.plain || m?.text || '').slice(0, 80)}`)
      .join('\n');

    const systemPrompt = [
      '你是群聊旁路发言判断器（无状态、仅输出 JSON）。',
      '判断机器人此刻是否应该接话：对于反讽、隐晦玩梗、延续群内接龙/提问，返回 speak=true；对于无营养水词/刷屏叹词，返回 speak=false。',
      '严格返回 JSON 对象：{"speak": boolean, "confidence": 0~1小数, "reason": "简短原因"}。',
    ].join('\n');
    const userPrompt = `会话: ${key}\n最近上下文:\n${recentSlice || '（无）'}\n\n待判最新消息:\n${String(text || '').slice(0, 300)}`;
    const parsed = await chatJson({ systemPrompt, userPrompt });
    const confidence = Number(parsed.confidence);
    return {
      speak: Boolean(parsed.speak),
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.7,
      reason: String(parsed.reason || 'LLM语义二审').slice(0, 80),
    };
  }

  async function consolidateEventsWithLlm({ scope = '', events = [] } = {}) {
    const list = Array.isArray(events) ? events.slice(-40) : [];
    if (!list.length) return { facts: [], summary: '' };
    const lines = list.map((e) => `[${e.isSelf ? '我' : (e.nickname || e.userId || '群友')}] ${String(e.text || '').slice(0, 120)}`).join('\n');
    const systemPrompt = [
      '你是群聊长期记忆夜间归纳整理器（无状态、仅输出严格 JSON）。',
      '从单会话近期消息中提炼最多 3 条稳定客观事实/兴趣偏好，不要编造，不要包含密码/Token/密钥。',
      '返回 JSON：{"summary":"一句话近况归纳(<=100字)","facts":[{"content":"客观事实","category":"兴趣|关系|事件|偏好|其他","importance":1到5整数,"factKey":"可选英文或短属性键"}]}',
    ].join('\n');
    const userPrompt = `会话范围: ${scope}\n近期聊天流:\n${lines}`;
    const parsed = await chatJson({ systemPrompt, userPrompt });
    const facts = (Array.isArray(parsed.facts) ? parsed.facts : [])
      .slice(0, 3)
      .map((f) => ({
        content: String(f?.content || '').trim().slice(0, 200),
        category: String(f?.category || '其他').trim().slice(0, 16) || '其他',
        importance: Math.min(5, Math.max(1, Math.round(Number(f?.importance) || 3))),
        factKey: String(f?.factKey || '').trim().slice(0, 40),
      }))
      .filter((f) => f.content.length >= 4);
    const summary = String(parsed.summary || '').trim().slice(0, 160);
    return { facts, summary };
  }

  /**
   * 语义归纳单个成员的多维度画像（关系、别名、兴趣标签、摘要、事实偏好、共同梗）。
   */
  async function consolidateMemberProfileWithLlm({
    groupId = '',
    userId = '',
    nickname = '',
    messages = [],
    currentProfile = {},
  } = {}) {
    const list = Array.isArray(messages) ? messages.slice(-45) : [];
    if (!list.length) {
      return { relation: '', aliases: [], tags: [], summary: '', facts: [], jokes: [] };
    }
    const lines = list
      .map((m) => String(typeof m === 'string' ? m : (m?.text || '')).replace(/\s+/g, ' ').trim().slice(0, 120))
      .filter(Boolean)
      .join('\n');
    const systemPrompt = [
      '你是群友/好友单人画像归纳助手（仅输出严格 JSON，绝不编造未出现的信息，绝不包含密钥或 Token）。',
      '根据该成员近期发言提取多维度结构化画像：',
      '- relation: 与「哈基米」的互动关系定位（如「常聊科技/影视的熟识群友」「经常斗嘴损友」，<=24字；信息不足可留空）',
      '- aliases: 群友或TA常用的自称/称呼/别名数组（如无则返回 []，不要把机器人的名字哈基米当成TA的别名）',
      '- tags: 2到5个准确兴趣或性格标签（如「游戏」「影视」「后端开发」「摄影」，禁止提取时间副词「下周」「今天」或无意义动词碎片「分析一下这」）',
      '- summary: 一句话客观性格/常聊话题画像摘要（<=120字）',
      '- facts: 最多5条明确长期事实或偏好 [{"content":"具体偏好或事实","category":"喜好|习惯|关系|职业|其他","importance":1到5,"factKey":"短属性键"}]',
      '- jokes: 最多3条共同梗或经典笑点（如无则 []）',
      '严格返回 JSON：{"relation":"","aliases":[],"tags":[],"summary":"","facts":[],"jokes":[]}',
    ].join('\n');
    const userPrompt = [
      `会话=${groupId === 'private' ? '私聊' : `群${groupId}`} 成员=${nickname || userId} (UID=${userId})`,
      `现有画像参考=${JSON.stringify({
        relation: currentProfile?.relation || '',
        summary: currentProfile?.summary || '',
        tags: currentProfile?.tags || [],
      })}`,
      '近期发言样本：',
      lines,
    ].join('\n');

    const parsed = await chatJson({ systemPrompt, userPrompt });
    const normList = (arr, maxLen, maxItemLen) => (Array.isArray(arr) ? arr : [])
      .map((x) => String(x || '').trim().slice(0, maxItemLen))
      .filter((x) => x.length >= 2);
    const facts = (Array.isArray(parsed.facts) ? parsed.facts : [])
      .slice(0, 5)
      .map((f) => ({
        content: String(f?.content || '').trim().slice(0, 180),
        category: String(f?.category || '偏好').trim().slice(0, 16) || '偏好',
        importance: Math.min(5, Math.max(1, Math.round(Number(f?.importance) || 3))),
        factKey: String(f?.factKey || '').trim().slice(0, 40),
      }))
      .filter((f) => f.content.length >= 4);

    return {
      relation: String(parsed.relation || '').trim().slice(0, 40),
      aliases: normList(parsed.aliases, 6, 24).slice(0, 6),
      tags: normList(parsed.tags, 6, 16).slice(0, 6),
      summary: String(parsed.summary || '').trim().slice(0, 200),
      facts,
      jokes: normList(parsed.jokes, 4, 50).slice(0, 4),
    };
  }

  async function testConnectivity() {
    const cfg = readCfg();
    const out = { ok: true, chat: null, embedding: null };
    try {
      const t0 = Date.now();
      const chatRes = await chatJson({
        systemPrompt: '仅输出 {"pong": true}',
        userPrompt: 'ping',
        timeoutMs: cfg.timeoutMs,
      });
      out.chat = {
        ok: Boolean(chatRes && typeof chatRes === 'object'),
        backend: cfg.backend,
        model: cfg.backend === 'openai-compatible' ? (cfg.openaiChatModel || 'gpt-4o-mini') : cfg.antigravityModel,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      out.ok = false;
      out.chat = {
        ok: false,
        backend: cfg.backend,
        error: String(err?.message || err).slice(0, 180),
      };
    }

    if (cfg.embeddingEnabled) {
      try {
        const t0 = Date.now();
        const vec = await embedText('connectivity test');
        out.embedding = {
          ok: vec.length > 0,
          backend: cfg.embeddingBackend,
          model: cfg.embeddingBackend === 'local-hash' ? 'local-hash-256d' : (cfg.embeddingModel || 'text-embedding-3-small'),
          dim: vec.length,
          latencyMs: Date.now() - t0,
        };
      } catch (err) {
        out.ok = false;
        out.embedding = {
          ok: false,
          backend: cfg.embeddingBackend,
          error: String(err?.message || err).slice(0, 180),
        };
      }
    }
    log(`[semantic-aux] 连通性测试完成: ok=${out.ok}`);
    return out;
  }

  return {
    getConfig: readCfg,
    chatJson,
    embedText,
    judgeSilenceWithLlm,
    consolidateEventsWithLlm,
    consolidateMemberProfileWithLlm,
    testConnectivity,
  };
}
