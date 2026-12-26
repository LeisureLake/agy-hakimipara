/**
 * 第一批高价值群聊增强模块 (src/group-enhancements.js)
 *
 * 包含三项零外部依赖能力：
 * 1. repeat_chain：0 Token 网关层跟风复读（连续 N 条相同短句且来自不同群友自动跟风，带冷却防刷屏）
 * 2. long_msg_forward：超长群聊回复自动打包 OneBot v11 合并转发卡片，避免长科普刷屏糊脸
 * 3. quota_error_hidden：上游 429 / 额度 / 鉴权 / 熔断 / 引擎故障报错识别与屏蔽护栏，绝不透传给群友
 */

import { SENSITIVE_RE } from './sensitive.js';
import { proxyAwareFetch } from './system-proxy.js';
import { stickerForScope } from './sticker-lib.js';
import { parsePlatformKey } from './platform-key.js';
import { supportsDynamicTtsInstructions } from './tts-engine.js';

const PLACEHOLDER_NO_REPEAT_RE = /\[(?:CQ:|图片|视频|语音|合并转发|转发消息|动画表情|表情|文件|引用|卡片|分享|红包|位置|音乐|Markdown|未知)/i;

export const DEFAULT_REPEAT_CHAIN_CONFIG = Object.freeze({
  enabled: true,
  threshold: 3,        // 连续相同消息条数达到 3 条触发跟风复读
  minDistinctUsers: 2, // 至少来自 2 位不同群友，防止单人刷屏诱导
  cooldownMs: 180000,  // 同群复读冷却 3 分钟
  maxChars: 40,        // 仅对 2~40 字短句生效
  allowInAtOnly: false, // 仅@唤醒群（含微信「群聊需@」）是否仍允许 0-Token 跟风复读
});

export const DEFAULT_LONG_FORWARD_CONFIG = Object.freeze({
  enabled: true,
  minChars: 280,       // 超过 280 字符自动打包合并转发
  minLines: 8,         // 或换行数 >= 8 行自动打包合并转发
  chunkMaxChars: 450,  // 单个转发节点最大字符数
});

export function normalizeRepeatChainConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clamp = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  return {
    enabled: src.enabled !== false,
    threshold: clamp(src.threshold, DEFAULT_REPEAT_CHAIN_CONFIG.threshold, 2, 10),
    minDistinctUsers: clamp(src.minDistinctUsers, DEFAULT_REPEAT_CHAIN_CONFIG.minDistinctUsers, 1, 5),
    cooldownMs: clamp(src.cooldownMs, DEFAULT_REPEAT_CHAIN_CONFIG.cooldownMs, 10000, 3600000),
    maxChars: clamp(src.maxChars, DEFAULT_REPEAT_CHAIN_CONFIG.maxChars, 10, 400),
    allowInAtOnly: src.allowInAtOnly === true,
  };
}

export function normalizeLongForwardConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clamp = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  return {
    enabled: src.enabled !== false,
    minChars: clamp(src.minChars, DEFAULT_LONG_FORWARD_CONFIG.minChars, 120, 2000),
    minLines: clamp(src.minLines, DEFAULT_LONG_FORWARD_CONFIG.minLines, 4, 40),
    chunkMaxChars: clamp(src.chunkMaxChars, DEFAULT_LONG_FORWARD_CONFIG.chunkMaxChars, 150, 1000),
  };
}

/**
 * 提取可安全复读的纯文本 / text+face 结构化消息载荷；
 * 含占位符（如 [表情317] / [文件...]）、敏感文本或非 text/face 段一律拒绝返回 null。
 */
export function extractRepeatablePayload(plainText, rawSegments = null, maxChars = DEFAULT_REPEAT_CHAIN_CONFIG.maxChars) {
  const limit = Number.isFinite(Number(maxChars)) ? Math.max(2, Math.round(Number(maxChars))) : DEFAULT_REPEAT_CHAIN_CONFIG.maxChars;
  if (Array.isArray(rawSegments)) {
    if (rawSegments.length === 0) return null;
    const items = [];
    for (const seg of rawSegments) {
      if (seg?.type === 'text') {
        const t = String(seg.data?.text ?? '');
        if (/[\r\n]/.test(t) || PLACEHOLDER_NO_REPEAT_RE.test(t)) return null;
        if (items.length > 0 && items[items.length - 1].type === 'text') {
          items[items.length - 1].text += t;
        } else {
          items.push({ type: 'text', text: t });
        }
      } else if (seg?.type === 'face') {
        const id = String(seg.data?.id ?? '').trim();
        if (!/^\d{1,6}$/.test(id)) return null;
        items.push({ type: 'face', id });
      } else {
        return null;
      }
    }
    if (!items.length) return null;
    if (items[0].type === 'text') items[0].text = items[0].text.replace(/^\s+/, '');
    if (items[items.length - 1].type === 'text') items[items.length - 1].text = items[items.length - 1].text.replace(/\s+$/, '');
    const cleaned = items.filter((it) => it.type === 'face' || it.text !== '');
    if (!cleaned.length) return null;
    if (cleaned[0].type === 'text' && /^[\/!！]/.test(cleaned[0].text)) return null;

    let textChars = 0;
    let faceCount = 0;
    for (const it of cleaned) {
      if (it.type === 'face') faceCount += 1;
      else textChars += it.text.length;
    }
    if (faceCount > 10) return null;
    if (faceCount === 0 && (textChars < 2 || textChars > limit)) return null;
    if (faceCount > 0 && textChars + faceCount * 2 > limit) return null;

    const signature = cleaned.map((it) => (it.type === 'face' ? `\u0000F:${it.id}\u0000` : it.text)).join('');
    const displayText = cleaned.map((it) => (it.type === 'face' ? `[表情${it.id}]` : it.text)).join('');
    if (SENSITIVE_RE.test(displayText)) return null;
    const segments = cleaned.map((it) => (
      it.type === 'face'
        ? { type: 'face', data: { id: it.id } }
        : { type: 'text', data: { text: it.text } }
    ));
    return { key: signature, text: displayText, segments };
  }
  if (rawSegments != null) return null;

  const s = String(plainText ?? '').trim();
  if (!s || s.length < 2 || s.length > limit) return null;
  if (/^[\/!！]/.test(s)) return null;
  if (/[\r\n]/.test(s)) return null;
  if (PLACEHOLDER_NO_REPEAT_RE.test(s)) return null;
  if (SENSITIVE_RE.test(s)) return null;
  return { key: s, text: s, segments: [{ type: 'text', data: { text: s } }] };
}

/**
 * 0 Token 网关层跟风复读状态机（按群独立追踪）。
 */
export function createRepeatChainTracker() {
  const groups = new Map(); // key -> { key, text, count, users: Set<string>, repeatedKey, lastRepeatAt }

  /**
   * 喂入一条群消息，返回是否应当立即 0 Token 跟风复读。
   * @returns {{ shouldRepeat: boolean, text?: string, segments?: Array }}
   */
  function observe(groupKey, senderId, plainText, rawCfg = {}, nowMs = Date.now(), rawSegments = null) {
    const cfg = normalizeRepeatChainConfig(rawCfg);
    if (!cfg.enabled) return { shouldRepeat: false };
    const key = String(groupKey || '').trim();
    if (!/^(?:(?:qq|wechat):)?group:\d+$/i.test(key)) return { shouldRepeat: false };

    let st = groups.get(key);
    if (!st) {
      st = { key: '', text: '', count: 0, users: new Set(), repeatedKey: '', lastRepeatAt: 0 };
      groups.set(key, st);
    }

    const payload = extractRepeatablePayload(plainText, rawSegments, cfg.maxChars);
    if (!payload) {
      st.key = '';
      st.text = '';
      st.count = 0;
      st.users.clear();
      return { shouldRepeat: false };
    }

    const uid = String(senderId ?? '').trim() || `anon_${st.count}`;
    if (payload.key === st.key) {
      st.count += 1;
      st.users.add(uid);
    } else {
      st.key = payload.key;
      st.text = payload.text;
      st.count = 1;
      st.users = new Set([uid]);
      if (st.repeatedKey && st.repeatedKey !== payload.key) {
        st.repeatedKey = '';
      }
    }

    if (
      st.count >= cfg.threshold
      && st.users.size >= cfg.minDistinctUsers
      && st.repeatedKey !== payload.key
      && (nowMs - st.lastRepeatAt >= cfg.cooldownMs)
    ) {
      st.repeatedKey = payload.key;
      st.lastRepeatAt = nowMs;
      return {
        shouldRepeat: true,
        text: payload.text,
        segments: payload.segments,
      };
    }

    return { shouldRepeat: false };
  }

  function reset(groupKey) {
    if (groupKey) groups.delete(String(groupKey));
    else groups.clear();
  }

  return { observe, reset };
}

/**
 * 判断一条发往 QQ 群的消息是否应当自动打包为合并转发卡片。
 */
export function shouldPackLongForward(text, rawCfg = {}) {
  const cfg = normalizeLongForwardConfig(rawCfg);
  if (!cfg.enabled) return false;
  const s = String(text ?? '').trim();
  if (!s) return false;
  const lineCount = s.split(/\r?\n/).length;
  return s.length >= cfg.minChars || lineCount >= cfg.minLines;
}

/**
 * 将长文本切分为自然段落并构建标准 OneBot v11 `node` 合并转发数组。
 */
export function buildLongForwardNodes(text, {
  selfUserId = '10000',
  selfNickname = '哈基米',
  chunkMaxChars = DEFAULT_LONG_FORWARD_CONFIG.chunkMaxChars,
} = {}) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const limit = Math.max(150, Math.min(1000, Number(chunkMaxChars) || 450));
  const paragraphs = raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  for (const para of paragraphs) {
    if (!buf) {
      if (para.length <= limit) {
        buf = para;
      } else {
        for (let i = 0; i < para.length; i += limit) {
          chunks.push(para.slice(i, i + limit));
        }
      }
    } else if (buf.length + 2 + para.length <= limit) {
      buf += `\n\n${para}`;
    } else {
      chunks.push(buf);
      if (para.length <= limit) {
        buf = para;
      } else {
        buf = '';
        for (let i = 0; i < para.length; i += limit) {
          chunks.push(para.slice(i, i + limit));
        }
      }
    }
  }
  if (buf) chunks.push(buf);
  if (chunks.length === 0) chunks.push(raw.slice(0, limit));

  const uin = String(selfUserId || '10000').replace(/\D/g, '') || '10000';
  const name = String(selfNickname || '哈基米').trim().slice(0, 32) || '哈基米';
  return chunks.map((chunk) => ({
    type: 'node',
    data: {
      user_id: uin,
      uin,
      nickname: name,
      name,
      content: [{ type: 'text', data: { text: chunk } }],
    },
  }));
}

// 上游配额/限流/鉴权/熔断/引擎异常特征：命中后绝不透传至 QQ 群聊，避免穿帮与社死
const UPSTREAM_QUOTA_OR_AUTH_RE = /(?:resource_exhausted|quota\s*exceeded|rate[_\s-]?limit|too many requests|(?<![-\w])429\b|(?<![-\w])401\b|(?<![-\w])403\b(?!.*b站)|unauthorized|permission_denied|熔断保护|冷却中|api[_\s-]?key|billing|insufficient_quota|unknown model|plan model not specified|客户端内置引擎|未检测到运行中的\s*Google Antigravity|turn\s*超时|timed?\s*out|ECONNREFUSED|ENOTFOUND|502\s*Bad Gateway|503\s*Service Unavailable)/i;

export function isUpstreamQuotaOrAuthError(message) {
  const s = String(message ?? '').trim();
  if (!s) return false;
  return UPSTREAM_QUOTA_OR_AUTH_RE.test(s);
}

export const DEFAULT_GROUP_WELCOME_CONFIG = Object.freeze({
  enabled: false,
  mode: 'template',
  cooldownSec: 60,
  template: '欢迎 {name} 进群玩呀~',
});

/**
 * 规范化新人入群欢迎配置。
 */
export function normalizeGroupWelcomeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = String(src.mode || '').trim() === 'ai' ? 'ai' : 'template';
  const nCool = Number(src.cooldownSec);
  const cooldownSec = Number.isFinite(nCool)
    ? Math.min(3600, Math.max(5, Math.round(nCool)))
    : DEFAULT_GROUP_WELCOME_CONFIG.cooldownSec;
  const tplRaw = typeof src.template === 'string' ? src.template.trim() : '';
  const template = (tplRaw || DEFAULT_GROUP_WELCOME_CONFIG.template).slice(0, 200);
  return {
    enabled: src.enabled === true,
    mode,
    cooldownSec,
    template,
  };
}

/**
 * 新人入群欢迎状态跟踪器：过滤机器人自身入群并强制单群冷却防刷屏。
 */
export function createGroupWelcomeTracker() {
  const lastWelcomeAt = new Map(); // groupId -> timestampMs

  /**
   * 评估是否应响应入群事件。
   * @returns {{ shouldWelcome: boolean, mode?: 'template' | 'ai', text?: string }}
   */
  function evaluate({ groupId, userId, selfId, nickname = '', rawCfg = {}, nowMs = Date.now() } = {}) {
    const cfg = normalizeGroupWelcomeConfig(rawCfg);
    if (!cfg.enabled) return { shouldWelcome: false };
    const gid = String(groupId ?? '').trim();
    const uid = String(userId ?? '').trim();
    if (!gid || !uid) return { shouldWelcome: false };
    if (selfId != null && String(selfId).trim() && uid === String(selfId).trim()) {
      return { shouldWelcome: false };
    }
    const prev = lastWelcomeAt.get(gid) || 0;
    if (nowMs - prev < cfg.cooldownSec * 1000) {
      return { shouldWelcome: false };
    }
    lastWelcomeAt.set(gid, nowMs);
    const displayName = String(nickname || '').trim() || `QQ ${uid}`;
    const text = cfg.template
      .replace(/\{name\}/gi, displayName)
      .replace(/\{qq\}/gi, uid);
    return {
      shouldWelcome: true,
      mode: cfg.mode,
      text,
    };
  }

  function reset(groupId) {
    if (groupId != null) lastWelcomeAt.delete(String(groupId).trim());
    else lastWelcomeAt.clear();
  }

  return { evaluate, reset };
}

const DEFAULT_LOCAL_ASR_ENDPOINT = ['http:', '', '127.0.0.1:50000', 'api', 'v1', 'asr'].join('/');

export const DEFAULT_SMART_CHIME_CONFIG = Object.freeze({
  autoAsrEnabled: true,
  asrEndpoint: DEFAULT_LOCAL_ASR_ENDPOINT,
  asrModel: 'FunAudioLLM/SenseVoiceSmall',
  asrTimeoutMs: 12000,
  chimeProbability: 0.20,
  topicRelevanceThreshold: 0.25,
  privateAutoVoiceProb: 0,
  groupAutoVoiceProb: 0,
  privateAutoStickerProb: 0.25,
  groupAutoStickerProb: 0.20,
  chimeCooldownSec: 30,
  nonOwnerHourlyCap: 15,
  streakMaxReplies: 6,
  streakWindowSec: 180,
  burstMaxReplies: 10,
  burstWindowSec: 120,
  noOwnerStreakBrake: 6,
  noOwnerBrakeWindowSec: 3600,
  followUpWindowSec: 180,
  followUpCooldownSec: 4,
  followUpBoostProb: 0.75,
  followUpRelevanceDiscount: 0.5,
  autoVoiceMaxChars: 60,
  autoVoiceTimeoutMs: 4800,
  nightQuietStartHour: 1,
  nightQuietEndHour: 8,
});

function isPlainObjSC(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function clampProbSC(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
}

function clampIntSC(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeSmartChimeConfig(raw = {}, base = DEFAULT_SMART_CHIME_CONFIG) {
  const b = isPlainObjSC(base) ? { ...DEFAULT_SMART_CHIME_CONFIG, ...base } : { ...DEFAULT_SMART_CHIME_CONFIG };
  const r = isPlainObjSC(raw) ? raw : {};
  const endpointRaw = typeof r.asrEndpoint === 'string' ? r.asrEndpoint.trim() : '';
  const modelRaw = typeof r.asrModel === 'string' ? r.asrModel.trim() : '';

  return {
    autoAsrEnabled: r.autoAsrEnabled !== undefined ? r.autoAsrEnabled !== false : b.autoAsrEnabled !== false,
    asrEndpoint: (endpointRaw || b.asrEndpoint || DEFAULT_LOCAL_ASR_ENDPOINT).slice(0, 300),
    asrModel: (modelRaw || b.asrModel || DEFAULT_SMART_CHIME_CONFIG.asrModel).slice(0, 160),
    asrTimeoutMs: clampIntSC(r.asrTimeoutMs ?? b.asrTimeoutMs, 2000, 60000, DEFAULT_SMART_CHIME_CONFIG.asrTimeoutMs),
    chimeProbability: clampProbSC(r.chimeProbability ?? b.chimeProbability, DEFAULT_SMART_CHIME_CONFIG.chimeProbability),
    topicRelevanceThreshold: clampProbSC(r.topicRelevanceThreshold ?? b.topicRelevanceThreshold, DEFAULT_SMART_CHIME_CONFIG.topicRelevanceThreshold),
    privateAutoVoiceProb: clampProbSC(r.privateAutoVoiceProb ?? b.privateAutoVoiceProb, DEFAULT_SMART_CHIME_CONFIG.privateAutoVoiceProb),
    groupAutoVoiceProb: clampProbSC(r.groupAutoVoiceProb ?? b.groupAutoVoiceProb, DEFAULT_SMART_CHIME_CONFIG.groupAutoVoiceProb),
    privateAutoStickerProb: clampProbSC(r.privateAutoStickerProb ?? b.privateAutoStickerProb, DEFAULT_SMART_CHIME_CONFIG.privateAutoStickerProb),
    groupAutoStickerProb: clampProbSC(r.groupAutoStickerProb ?? b.groupAutoStickerProb, DEFAULT_SMART_CHIME_CONFIG.groupAutoStickerProb),
    chimeCooldownSec: clampIntSC(r.chimeCooldownSec ?? b.chimeCooldownSec, 0, 3600, DEFAULT_SMART_CHIME_CONFIG.chimeCooldownSec),
    nonOwnerHourlyCap: clampIntSC(r.nonOwnerHourlyCap ?? b.nonOwnerHourlyCap, 0, 500, DEFAULT_SMART_CHIME_CONFIG.nonOwnerHourlyCap),
    streakMaxReplies: clampIntSC(r.streakMaxReplies ?? b.streakMaxReplies, 0, 50, DEFAULT_SMART_CHIME_CONFIG.streakMaxReplies),
    streakWindowSec: clampIntSC(r.streakWindowSec ?? b.streakWindowSec, 10, 3600, DEFAULT_SMART_CHIME_CONFIG.streakWindowSec),
    burstMaxReplies: clampIntSC(r.burstMaxReplies ?? b.burstMaxReplies, 0, 200, DEFAULT_SMART_CHIME_CONFIG.burstMaxReplies),
    burstWindowSec: clampIntSC(r.burstWindowSec ?? b.burstWindowSec, 10, 3600, DEFAULT_SMART_CHIME_CONFIG.burstWindowSec),
    noOwnerStreakBrake: clampIntSC(r.noOwnerStreakBrake ?? b.noOwnerStreakBrake, 0, 200, DEFAULT_SMART_CHIME_CONFIG.noOwnerStreakBrake),
    noOwnerBrakeWindowSec: clampIntSC(r.noOwnerBrakeWindowSec ?? b.noOwnerBrakeWindowSec, 0, 86400, DEFAULT_SMART_CHIME_CONFIG.noOwnerBrakeWindowSec),
    followUpWindowSec: clampIntSC(r.followUpWindowSec ?? b.followUpWindowSec, 0, 600, DEFAULT_SMART_CHIME_CONFIG.followUpWindowSec),
    followUpCooldownSec: clampIntSC(r.followUpCooldownSec ?? b.followUpCooldownSec, 0, 60, DEFAULT_SMART_CHIME_CONFIG.followUpCooldownSec),
    followUpBoostProb: clampProbSC(r.followUpBoostProb ?? b.followUpBoostProb, DEFAULT_SMART_CHIME_CONFIG.followUpBoostProb),
    followUpRelevanceDiscount: clampProbSC(r.followUpRelevanceDiscount ?? b.followUpRelevanceDiscount, DEFAULT_SMART_CHIME_CONFIG.followUpRelevanceDiscount),
    autoVoiceMaxChars: clampIntSC(r.autoVoiceMaxChars ?? b.autoVoiceMaxChars, 5, 300, DEFAULT_SMART_CHIME_CONFIG.autoVoiceMaxChars),
    autoVoiceTimeoutMs: clampIntSC(r.autoVoiceTimeoutMs ?? b.autoVoiceTimeoutMs, 500, 20000, DEFAULT_SMART_CHIME_CONFIG.autoVoiceTimeoutMs),
    nightQuietStartHour: clampIntSC(r.nightQuietStartHour ?? b.nightQuietStartHour, 0, 24, DEFAULT_SMART_CHIME_CONFIG.nightQuietStartHour),
    nightQuietEndHour: clampIntSC(r.nightQuietEndHour ?? b.nightQuietEndHour, 0, 24, DEFAULT_SMART_CHIME_CONFIG.nightQuietEndHour),
  };
}

export function cleanSenseVoiceTranscript(rawText) {
  if (typeof rawText !== 'string') return '';
  return rawText
    .replace(/<\|[^|>]{1,40}\|>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTextFromAsrJson(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return cleanSenseVoiceTranscript(payload);
  if (typeof payload.text === 'string' && payload.text.trim()) {
    return cleanSenseVoiceTranscript(payload.text);
  }
  if (Array.isArray(payload.result) && payload.result.length > 0) {
    const joined = payload.result
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          return item.clean_text || item.text || item.transcript || item.sentence || '';
        }
        return '';
      })
      .filter(Boolean)
      .join(' ');
    if (joined.trim()) return cleanSenseVoiceTranscript(joined);
  }
  if (payload.data && typeof payload.data === 'object') {
    const sub = extractTextFromAsrJson(payload.data);
    if (sub) return sub;
  }
  if (Array.isArray(payload.results) && payload.results.length > 0) {
    const sub = extractTextFromAsrJson({ result: payload.results });
    if (sub) return sub;
  }
  return '';
}

const _asrEndpointCooldownUntil = new Map();
const _asrEndpointVerifiedAlive = new Set();
const ASR_OFFLINE_COOLDOWN_MS = 60_000;

export function resetAsrEndpointCooldown() {
  _asrEndpointCooldownUntil.clear();
  _asrEndpointVerifiedAlive.clear();
}

export async function callSenseVoiceAsr({
  audioBuffer,
  fileName = 'voice.wav',
  mimeType = 'audio/wav',
  config = DEFAULT_SMART_CHIME_CONFIG,
  fetchFn = proxyAwareFetch,
  enableCircuitBreaker = (fetchFn === proxyAwareFetch),
} = {}) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw new Error('empty_audio_buffer');
  }
  const cfg = normalizeSmartChimeConfig(config);
  const endpoint = String(cfg.asrEndpoint || '').trim();
  if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
    throw new Error('invalid_asr_endpoint');
  }
  if (enableCircuitBreaker) {
    const cooldownUntil = _asrEndpointCooldownUntil.get(endpoint) || 0;
    if (cooldownUntil > Date.now()) {
      throw new Error('asr_endpoint_cooldown');
    }
  }
  const isOpenAiStyle = /\/audio\/transcriptions(?:\?|$)/i.test(endpoint);
  const isUnverifiedDefaultLocal = endpoint === DEFAULT_LOCAL_ASR_ENDPOINT && !_asrEndpointVerifiedAlive.has(endpoint);
  const effectiveTimeoutMs = isUnverifiedDefaultLocal ? Math.min(cfg.asrTimeoutMs, 2500) : cfg.asrTimeoutMs;

  const sendMultipart = async (useOpenAiFields) => {
    const form = new FormData();
    const blob = new Blob([audioBuffer], { type: mimeType || 'audio/wav' });
    if (useOpenAiFields) {
      form.append('file', blob, fileName || 'voice.wav');
      form.append('model', cfg.asrModel || 'FunAudioLLM/SenseVoiceSmall');
    } else {
      form.append('files', blob, fileName || 'voice.wav');
      form.append('keys', 'voice_0');
      form.append('lang', 'auto');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
    try {
      const resp = await fetchFn(endpoint, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      _asrEndpointVerifiedAlive.add(endpoint);
      _asrEndpointCooldownUntil.delete(endpoint);
      const rawBody = await resp.text();
      return { ok: resp.ok, status: resp.status, rawBody };
    } catch (netErr) {
      if (enableCircuitBreaker) {
        _asrEndpointCooldownUntil.set(endpoint, Date.now() + ASR_OFFLINE_COOLDOWN_MS);
      }
      throw netErr;
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await sendMultipart(isOpenAiStyle);
  if (!res.ok && (res.status === 400 || res.status === 422)) {
    res = await sendMultipart(!isOpenAiStyle);
  }
  if (!res.ok) {
    throw new Error(`asr_http_${res.status}: ${String(res.rawBody || '').slice(0, 160)}`);
  }

  let parsed = null;
  try {
    parsed = JSON.parse(res.rawBody);
  } catch {
    parsed = res.rawBody;
  }
  const text = extractTextFromAsrJson(parsed);
  return { text, endpoint, engine: isOpenAiStyle ? 'openai-asr' : 'sensevoice' };
}

function replaceFirstVoicePlaceholderSC(content, formatted) {
  const src = String(content ?? '');
  if (!src) return formatted;
  const voiceTagRe = /\[语音(?::[^\]]*)?\]/;
  if (voiceTagRe.test(src)) {
    return src.replace(voiceTagRe, formatted);
  }
  return `${src} ${formatted}`.trim();
}

export function applyVoiceTranscripts(content, transcripts) {
  let result = String(content ?? '');
  for (const { text } of transcripts) {
    result = replaceFirstVoicePlaceholderSC(result, `[语音转写: ${text}]`);
  }
  return result;
}

async function voiceCall(bot, action, params, timeout) {
  let timer;
  try {
    return await Promise.race([
      bot.call(action, params),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(action + '_timeout')), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Overlap only the existing local OneBot fallback. A file-only response
// is kept for the normal ASR path and never displaces a native transcript.
async function firstVoiceText(native, pressure, readRecord, canReadVoice) {
  if (!pressure) return native;
  const started = Date.now();
  let timer;
  const fallback = Promise.withResolvers();
  const request = () => {
    timer = setTimeout(async () => {
      try {
        if (!canReadVoice()) return;
        const info = await readRecord();
        if (cleanSenseVoiceTranscript(info?.text ?? info?.data?.text ?? '')) {
          fallback.resolve({ fromRecord: true, info });
        }
      } catch { /* Native request can still succeed. */ }
    }, Math.max(0, 300 - (Date.now() - started)));
  };
  if (pressure.aborted) request();
  else pressure.addEventListener('abort', request, { once: true });
  try {
    return await Promise.race([native, fallback.promise]);
  } finally {
    clearTimeout(timer);
    pressure.removeEventListener('abort', request);
  }
}

export async function transcribeIncomingVoiceSegments({
  queuePressure = null,
  stillQueued = () => true,
  canReadVoice = () => true,
  segments = [],
  mediaList = [],
  plainContent = '',
  textContent = '',
  messageId = null,
  sessionKey = '',
  channel = 'qq',
  bot = null,
  config = DEFAULT_SMART_CHIME_CONFIG,
  resolveAudioPayload = null,
  fetchFn = proxyAwareFetch,
  log = null,
} = {}) {
  const cfg = normalizeSmartChimeConfig(config);
  if (!cfg.autoAsrEnabled) {
    return { transcribed: false, transcripts: [], plainContent, textContent };
  }
  const audioMedias = Array.isArray(mediaList)
    ? mediaList.filter((m) => m && m.kind === 'audio')
    : [];
  const recordSegs = Array.isArray(segments)
    ? segments.filter((s) => s && s.type === 'record')
    : [];
  if (audioMedias.length === 0 && recordSegs.length === 0) {
    return { transcribed: false, transcripts: [], plainContent, textContent };
  }

  const targets = audioMedias.length > 0
    ? audioMedias
    : recordSegs.map((s) => ({
        kind: 'audio',
        file: String(s.data?.file ?? ''),
        url: String(s.data?.url ?? ''),
        inlineText: String(s.data?.text ?? s.data?.transcript ?? s.data?.asr_text ?? ''),
      }));

  const transcripts = [];

  for (let idx = 0; idx < targets.length; idx++) {
    if (!canReadVoice()) break;
    const media = targets[idx];
    const segData = recordSegs[idx]?.data ?? {};
    let recognized = cleanSenseVoiceTranscript(
      media.transcript || media.inlineText || segData.text || segData.transcript || segData.asr_text || '',
    );
    let source = recognized ? 'segment' : '';

    if (!recognized && channel === 'qq' && bot && typeof bot.call === 'function') {
      if (!globalThis.__catVoicePttSkipMap) {
        globalThis.__catVoicePttSkipMap = new WeakMap();
      }
      const hasFile = media.file && !/^base64:\/\//i.test(String(media.file));
      let record;
      const readRecord = () => record ??= voiceCall(bot, 'get_record', {
        file: String(media.file), out_format: 'wav',
      }, 2500).catch(() => null);
      const pttSkipState = globalThis.__catVoicePttSkipMap.get(bot) || { fails: 0, skipUntil: 0 };
      if (idx === 0 && messageId != null && String(messageId).trim() !== '' && pttSkipState.skipUntil <= Date.now()) {
        try {
          const numId = Number(messageId);
          const native = voiceCall(bot, 'voice_msg_to_text', {
            message_id: Number.isSafeInteger(numId) ? numId : String(messageId),
          }, 2000).then(info => ({ info, fromRecord: false }));
          const { info, fromRecord } = await firstVoiceText(
            native, hasFile ? queuePressure : null, readRecord, () => canReadVoice() && stillQueued(),
          );
          if (!fromRecord) globalThis.__catVoicePttSkipMap.set(bot, { fails: 0, skipUntil: 0 });
          const qqTxt = cleanSenseVoiceTranscript(info?.text ?? info?.data?.text ?? '');
          if (qqTxt) {
            recognized = qqTxt;
            source = fromRecord ? 'qq-get-record' : 'qq-ptt';
          }
        } catch (pttErr) {
          const msg = String(pttErr?.message ?? pttErr ?? '');
          const isUnsupported = /1404|404|not[_\s-]?found|unsupported|unknown[_\s-]?action/i.test(msg);
          const nextFails = pttSkipState.fails + 1;
          if (isUnsupported || nextFails >= 2) {
            globalThis.__catVoicePttSkipMap.set(bot, { fails: nextFails, skipUntil: Date.now() + 10 * 60_000 });
          } else {
            globalThis.__catVoicePttSkipMap.set(bot, { fails: nextFails, skipUntil: 0 });
          }
        }
      }
      if (!recognized && hasFile && canReadVoice()) {
        try {
          const recInfo = await readRecord();
          const recTxt = cleanSenseVoiceTranscript(recInfo?.text ?? recInfo?.data?.text ?? '');
          if (recTxt) {
            recognized = recTxt;
            source = 'qq-get-record';
          } else if (recInfo && typeof recInfo === 'object') {
            if (!media.base64 && typeof recInfo.base64 === 'string' && recInfo.base64.trim()) {
              media.base64 = recInfo.base64.trim();
            }
            if (!media.url && typeof recInfo.url === 'string' && /^https?:\/\//i.test(recInfo.url)) {
              media.url = recInfo.url.trim();
            }
            if (!media.resolvedFile && typeof recInfo.file === 'string' && recInfo.file.trim()) {
              media.resolvedFile = recInfo.file.trim();
            }
          }
        } catch {}
      }
    }

    if (!canReadVoice()) break;
    if (!recognized && cfg.asrEndpoint && typeof resolveAudioPayload === 'function') {
      try {
        const payload = await resolveAudioPayload(media, idx);
        if (canReadVoice() && payload && Buffer.isBuffer(payload.buffer) && payload.buffer.length > 0) {
          const asrOut = await callSenseVoiceAsr({
            audioBuffer: payload.buffer,
            fileName: payload.fileName || `qq_voice_${idx}.wav`,
            mimeType: payload.mimeType || 'audio/wav',
            config: cfg,
            fetchFn,
          });
          if (asrOut?.text) {
            recognized = asrOut.text;
            source = asrOut.engine || 'sensevoice';
          }
        }
      } catch (err) {
        if (typeof log === 'function') {
          log(`[asr] ${sessionKey || channel} 语音识别跳过（${err?.message ?? err}）`);
        }
      }
    }

    if (!canReadVoice()) break;
    if (recognized) {
      media.transcript = recognized;
      media.asrSource = source;
      transcripts.push({ text: recognized, source });
      if (typeof log === 'function') {
        log(`[asr] ${sessionKey || channel} 语音转文字成功 (${source}): ${recognized.slice(0, 80)}`);
      }
    }
  }

  return {
    transcribed: transcripts.length > 0,
    transcripts,
    plainContent: applyVoiceTranscripts(plainContent, transcripts),
    textContent: applyVoiceTranscripts(textContent, transcripts),
  };
}

export function isInNightQuietHours(nowMs = Date.now(), config = DEFAULT_SMART_CHIME_CONFIG) {
  const cfg = normalizeSmartChimeConfig(config);
  const start = cfg.nightQuietStartHour;
  const end = cfg.nightQuietEndHour;
  if (start === end) return false;
  if (start === 0 && end === 24) return true;
  const s = start % 24;
  const e = end % 24;
  if (s === e) return false;
  const bjHour = new Date(Number(nowMs) + 8 * 3_600_000).getUTCHours();
  if (s < e) {
    return bjHour >= s && bjHour < e;
  }
  return bjHour >= s || bjHour < e;
}

function extractTopicTokensSC(text) {
  const clean = String(text ?? '')
    .toLowerCase()
    .replace(/\[(?:图片|表情|动画表情|语音|视频|文件)[^\]]*\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .trim();
  const tokens = new Set();
  if (!clean) return tokens;
  const latinMatches = clean.match(/[a-z0-9]{2,}/g) || [];
  for (const w of latinMatches) tokens.add(w);
  const cjkRuns = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 2) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

export function computeTopicRelevanceScore({
  plainContent = '',
  recentMessages = [],
  keywords = [],
  slangTerms = [],
} = {}) {
  const text = String(plainContent ?? '').trim();
  if (!text) return 0;
  const stripped = text.replace(/[\s\p{P}\p{S}]/gu, '');
  if (stripped.length <= 1 || /^(?:1+|6+|嗯+|哦+|啊+|哈+|好+|行+|ok)$/i.test(stripped)) {
    return 0.04;
  }
  const msgTokens = extractTopicTokensSC(text);
  if (msgTokens.size === 0) return 0.08;

  let score = 0;
  score += Math.min(0.24, stripped.length * 0.016);
  if (/[?？]|(?:怎么|为什么|啥|哪个|有没有|求推|觉得|是不是|能不能)/.test(text)) {
    score += 0.16;
  } else if (/[!！~～]|(?:哈哈|开心|好玩|厉害|离谱|真的)/.test(text)) {
    score += 0.08;
  }

  const recentSlice = Array.isArray(recentMessages)
    ? recentMessages.filter((m) => m && !m.isSelf && m.role !== 'self' && m.sender !== '我' && m.sender !== '系统').slice(-10)
    : [];
  if (recentSlice.length > 0) {
    const contextTokenFreq = new Map();
    const activeSpeakers = new Set();
    for (const m of recentSlice) {
      if (m.userId || m.sender) activeSpeakers.add(String(m.userId || m.sender));
      const tks = extractTopicTokensSC(m.plain || m.text || '');
      for (const tk of tks) {
        contextTokenFreq.set(tk, (contextTokenFreq.get(tk) || 0) + 1);
      }
    }
    let sharedWeight = 0;
    for (const tk of msgTokens) {
      const freq = contextTokenFreq.get(tk) || 0;
      if (freq > 0) sharedWeight += Math.min(2, freq);
    }
    const overlapRatio = sharedWeight / Math.max(2, Math.min(8, msgTokens.size));
    score += Math.min(0.38, overlapRatio * 0.38);
    if (activeSpeakers.size >= 2 && sharedWeight > 0) {
      score += 0.07;
    }
  }

  const interestPool = [
    ...(Array.isArray(keywords) ? keywords : []),
    ...(Array.isArray(slangTerms) ? slangTerms : []),
  ]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter((x) => x.length >= 2);
  if (interestPool.length > 0) {
    const lower = text.toLowerCase();
    let hits = 0;
    for (const term of interestPool) {
      if (lower.includes(term)) hits += 1;
    }
    if (hits > 0) {
      score += Math.min(0.35, 0.22 + (hits - 1) * 0.08);
    }
  }

  return Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000;
}

function ensureSmartChimeState(st, now = Date.now(), noOwnerWindowSec = DEFAULT_SMART_CHIME_CONFIG.noOwnerBrakeWindowSec) {
  if (!st || typeof st !== 'object') return null;
  if (!Number.isFinite(st.smartChimeLastAt)) st.smartChimeLastAt = 0;
  if (!Number.isFinite(st.smartChimeNoOwnerReplyCount)) st.smartChimeNoOwnerReplyCount = 0;
  if (!Array.isArray(st.smartChimeNoOwnerReplyTimes)) st.smartChimeNoOwnerReplyTimes = [];
  if (!Array.isArray(st.smartChimeNonOwnerTimes)) st.smartChimeNonOwnerTimes = [];
  if (!Array.isArray(st.smartChimeReplyTimes)) st.smartChimeReplyTimes = [];
  const keepCutoff = now - 3_600_000;
  const noOwnerKeepMs = Math.max(3_600_000, Math.max(0, Number(noOwnerWindowSec) || 0) * 1000);
  const noOwnerCutoff = now - noOwnerKeepMs;
  st.smartChimeNonOwnerTimes = st.smartChimeNonOwnerTimes.filter((t) => Number.isFinite(t) && t > keepCutoff);
  st.smartChimeReplyTimes = st.smartChimeReplyTimes.filter((t) => Number.isFinite(t) && t > keepCutoff);
  st.smartChimeNoOwnerReplyTimes = st.smartChimeNoOwnerReplyTimes.filter((t) => Number.isFinite(t) && t > noOwnerCutoff);
  return st;
}

export function observeSmartChimeIncoming(st, { isOwner = false, now = Date.now() } = {}) {
  const s = ensureSmartChimeState(st, now);
  if (!s) return;
  if (isOwner) {
    s.smartChimeNoOwnerReplyCount = 0;
    s.smartChimeNoOwnerReplyTimes = [];
  }
}

export function recordSmartChimeReply(st, { count = 1, now = Date.now() } = {}) {
  const s = ensureSmartChimeState(st, now);
  if (!s) return;
  const turns = Math.max(1, Math.min(5, Math.round(Number(count) || 1)));
  s.smartChimeReplyTimes.push(now);
  if (turns > 0) {
    s.smartChimeNoOwnerReplyCount = (Number(s.smartChimeNoOwnerReplyCount) || 0) + 1;
    s.smartChimeNoOwnerReplyTimes.push(now);
  }
}

export function evaluateGroupRhythmGuardrails({
  st,
  config = DEFAULT_SMART_CHIME_CONFIG,
  isOwner = false,
  isChimeAttempt = false,
  cooldownOverrideSec = null,
  now = Date.now(),
} = {}) {
  const cfg = normalizeSmartChimeConfig(config);
  const s = ensureSmartChimeState(st, now, cfg.noOwnerBrakeWindowSec);

  if (isInNightQuietHours(now, cfg)) {
    return { allowed: false, blockedReason: 'night_quiet_hours' };
  }
  if (!s) return { allowed: true, blockedReason: null };

  if (!isOwner && cfg.burstMaxReplies > 0 && cfg.burstWindowSec > 0) {
    const burstCutoff = now - cfg.burstWindowSec * 1000;
    const recentBurst = s.smartChimeReplyTimes.filter((t) => t > burstCutoff).length;
    if (recentBurst >= cfg.burstMaxReplies) {
      return { allowed: false, blockedReason: 'burst_cap', recentBurst };
    }
  }

  if (!isOwner && cfg.streakMaxReplies > 0 && cfg.streakWindowSec > 0) {
    const streakCutoff = now - cfg.streakWindowSec * 1000;
    const recentStreak = s.smartChimeReplyTimes.filter((t) => t > streakCutoff).length;
    if (recentStreak >= cfg.streakMaxReplies) {
      return { allowed: false, blockedReason: 'streak_cap', recentStreak };
    }
  }

  if (!isOwner && cfg.noOwnerStreakBrake > 0) {
    let noOwnerCount = Number(s.smartChimeNoOwnerReplyCount) || 0;
    if (cfg.noOwnerBrakeWindowSec > 0 && s.smartChimeNoOwnerReplyTimes.length > 0) {
      const noOwnerCutoff = now - cfg.noOwnerBrakeWindowSec * 1000;
      noOwnerCount = s.smartChimeNoOwnerReplyTimes.filter((t) => t > noOwnerCutoff).length;
    }
    if (noOwnerCount >= cfg.noOwnerStreakBrake) {
      return {
        allowed: false,
        blockedReason: 'no_owner_brake',
        noOwnerReplies: noOwnerCount,
      };
    }
  }

  if (isChimeAttempt) {
    const effCooldownSec = cooldownOverrideSec != null && Number.isFinite(Number(cooldownOverrideSec))
      ? Math.max(0, Number(cooldownOverrideSec))
      : cfg.chimeCooldownSec;
    if (effCooldownSec > 0 && s.smartChimeLastAt > 0) {
      const elapsedMs = now - s.smartChimeLastAt;
      if (elapsedMs < effCooldownSec * 1000) {
        return { allowed: false, blockedReason: 'chime_cooldown', elapsedMs };
      }
    }

    if (!isOwner) {
      const hourCutoff = now - 3_600_000;
      const nonOwnerHourCount = s.smartChimeNonOwnerTimes.filter((t) => t > hourCutoff).length;
      if (nonOwnerHourCount >= cfg.nonOwnerHourlyCap) {
        return { allowed: false, blockedReason: 'non_owner_hourly_cap', nonOwnerHourCount };
      }
    }
  }

  return { allowed: true, blockedReason: null };
}

export function evaluateGroupSmartChime({
  st,
  config = DEFAULT_SMART_CHIME_CONFIG,
  isOwner = false,
  plainContent = '',
  recentMessages = [],
  keywords = [],
  slangTerms = [],
  forceDisableRandom = false,
  probOverride = null,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const cfg = normalizeSmartChimeConfig(config);
  if (forceDisableRandom) {
    return { allowed: false, blockedReason: 'preset_disabled', relevance: 0 };
  }
  const baseProb = probOverride != null && Number.isFinite(Number(probOverride))
    ? clampProbSC(probOverride, cfg.chimeProbability)
    : cfg.chimeProbability;
  if (baseProb <= 0) {
    return { allowed: false, blockedReason: 'zero_probability', relevance: 0 };
  }

  // 对话余温窗口（Follow-up Boost, #273）：复用 recentMessages 中自身最近一次发言时间
  let lastSelfReplyAt = 0;
  if (Array.isArray(recentMessages)) {
    for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
      const m = recentMessages[i];
      if (m && m.isSelf && Number.isFinite(Number(m.time)) && Number(m.time) > 0) {
        lastSelfReplyAt = Number(m.time);
        break;
      }
    }
  }
  const followUpWindowMs = cfg.followUpWindowSec > 0 ? cfg.followUpWindowSec * 1000 : 0;
  const elapsedSinceSelfMs = lastSelfReplyAt > 0 ? (now - lastSelfReplyAt) : Infinity;
  const inFollowUp = followUpWindowMs > 0 && elapsedSinceSelfMs >= 0 && elapsedSinceSelfMs < followUpWindowMs;

  let effectiveProb = baseProb;
  let effectiveThreshold = cfg.topicRelevanceThreshold;
  let cooldownOverrideSec = null;
  if (inFollowUp) {
    cooldownOverrideSec = Math.min(cfg.chimeCooldownSec, cfg.followUpCooldownSec);
    if (effectiveThreshold > 0) {
      effectiveThreshold = Math.max(0.12, Math.round(effectiveThreshold * cfg.followUpRelevanceDiscount * 1000) / 1000);
    }
    const peakProb = Math.max(baseProb, cfg.followUpBoostProb);
    const holdMs = Math.min(60_000, followUpWindowMs);
    if (elapsedSinceSelfMs <= holdMs || followUpWindowMs <= holdMs) {
      effectiveProb = peakProb;
    } else {
      const ratio = Math.min(1, Math.max(0, (elapsedSinceSelfMs - holdMs) / (followUpWindowMs - holdMs)));
      effectiveProb = Math.round((peakProb - (peakProb - baseProb) * ratio) * 1000) / 1000;
    }
  }

  const guard = evaluateGroupRhythmGuardrails({
    st,
    config: cfg,
    isOwner,
    isChimeAttempt: true,
    cooldownOverrideSec,
    now,
  });
  if (!guard.allowed) {
    return { ...guard, relevance: 0 };
  }

  const relevance = computeTopicRelevanceScore({
    plainContent,
    recentMessages,
    keywords,
    slangTerms,
  });
  if (effectiveThreshold > 0 && relevance < effectiveThreshold) {
    return {
      allowed: false,
      blockedReason: 'low_topic_relevance',
      relevance,
      threshold: effectiveThreshold,
      followUpActive: inFollowUp,
    };
  }

  const roll = rng();
  if (roll >= effectiveProb) {
    return {
      allowed: false,
      blockedReason: 'probability_miss',
      relevance,
      roll,
      probability: effectiveProb,
      followUpActive: inFollowUp,
    };
  }

  const s = ensureSmartChimeState(st, now, cfg.noOwnerBrakeWindowSec);
  if (s) {
    s.smartChimeLastAt = now;
    if (!isOwner) s.smartChimeNonOwnerTimes.push(now);
  }
  return {
    allowed: true,
    reason: inFollowUp ? 'follow_up_boost' : 'probability',
    relevance,
    probability: effectiveProb,
    followUpActive: inFollowUp,
  };
}

export function shouldConvertReplyToAutoVoice({
  kind = 'group',
  messages = [],
  config = DEFAULT_SMART_CHIME_CONFIG,
  ttsEnabled = false,
  hasAt = false,
  hasReply = false,
  rng = Math.random,
} = {}) {
  if (!ttsEnabled) return { convert: false, reason: 'tts_disabled' };
  if (hasAt || hasReply) return { convert: false, reason: 'structured_mention_or_reply' };
  if (!Array.isArray(messages) || messages.length !== 1) {
    return { convert: false, reason: 'multi_segment_or_empty' };
  }
  const text = String(messages[0] ?? '').trim();
  if (!text) return { convert: false, reason: 'empty_text' };

  const cfg = normalizeSmartChimeConfig(config);
  const prob = kind === 'private' ? cfg.privateAutoVoiceProb : cfg.groupAutoVoiceProb;
  if (prob <= 0) return { convert: false, reason: 'zero_probability' };

  if (text.length > cfg.autoVoiceMaxChars) {
    return { convert: false, reason: 'exceeds_max_chars', length: text.length, maxChars: cfg.autoVoiceMaxChars };
  }
  if (/https?:\/\/|```|`[^`]+`|\n|\[CQ:/i.test(text)) {
    return { convert: false, reason: 'non_speech_formatting' };
  }
  const speakableChars = text.replace(/[\s\p{P}\p{S}]/gu, '');
  if (speakableChars.length < 2 || /^\d+$/.test(speakableChars)) {
    return { convert: false, reason: 'too_short_or_numeric' };
  }

  const roll = rng();
  if (roll >= prob) {
    return { convert: false, reason: 'probability_miss', roll, probability: prob };
  }
  return { convert: true, text, probability: prob };
}

export function rollSessionAutoVoicePlan({
  key = '',
  cfg = {},
  botPermissions = null,
  rng = Math.random,
  now = Date.now(),
} = {}) {
  const sc = cfg?.socialV2?.smartChime;
  if (!sc || typeof sc !== 'object') return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
  const pt = parsePlatformKey(key);
  if (!pt || pt.platform !== 'qq') return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
  const prob = pt.kind === 'private' ? (Number(sc.privateAutoVoiceProb) || 0) : (Number(sc.groupAutoVoiceProb) || 0);
  if (!(prob > 0) || cfg?.socialV2?.voice?.tts?.enabled !== true) {
    return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
  }
  if (pt.kind === 'group' && typeof botPermissions?.evaluate === 'function') {
    const perm = botPermissions.evaluate({
      action: 'sendVoice',
      actorRole: 'autonomous',
      groupId: String(pt.id),
      sessionKey: key,
      commit: false,
    });
    if (!perm.allowed) return { canAutoVoice: false, reserved: false, preRoll: undefined, at: now };
  }
  const rawRoll = Number(typeof rng === 'function' ? rng() : Math.random());
  const safeRoll = Number.isFinite(rawRoll) ? rawRoll : 1;
  return { canAutoVoice: true, reserved: safeRoll < prob, preRoll: safeRoll, at: now };
}

export function buildTurnTtsPromptAndAutoVoicePlan({
  key = '',
  st = null,
  cfg = {},
  reason = '',
  intentSniff = {},
  fastTagEnabled = false,
  preSleepEnabled = false,
  v2ToolEnabled = () => true,
  resolveSessionRole = null,
  botPermissions = null,
  autoVoiceRng = Math.random,
} = {}) {
  const isWechat = String(key || '').toLowerCase().startsWith('wechat:');
  const ttsReadyForTurn = cfg?.socialV2?.voice?.tts?.enabled === true && v2ToolEnabled('sendVoice');
  const ttsSpontaneous = Boolean(!isWechat && ttsReadyForTurn && cfg?.socialV2?.voice?.tts?.spontaneousSpeak === true);
  const activeRole = typeof resolveSessionRole === 'function' ? String(resolveSessionRole(key) || '').trim() : '';
  const expressive = ttsReadyForTurn && supportsDynamicTtsInstructions(cfg?.socialV2?.voice?.tts, activeRole);

  let baseTtsLine = '';
  if (ttsReadyForTurn) {
    if (intentSniff?.needsVoice) {
      baseTtsLine = expressive
        ? '【语音条回复】你可以调用 qq_speak(key, token, text, throughSeq, instructions?) 把口语短句直接念成 QQ 语音条发出去并同步收尾（当前语音引擎支持动态情绪/语气演绎：建议结合当下人设与语境顺手传入简短自然的 instructions 表演指令，如“带着微醺慵懒的鼻音轻哼吐槽，尾音微微上扬”；每次 10~45 字口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n'
        : '【语音条回复】你可以调用 qq_speak(key, token, text, throughSeq) 把口语短句直接念成 QQ 语音条发出去并同步收尾（适合撒娇、晚安、玩梗或对方要求发语音时偶尔使用，每次 10~45 字口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n';
    } else if (ttsSpontaneous) {
      baseTtsLine = expressive
        ? '【自主语音条表达】已开启自主开口发语音：当聊到撒娇、早晚安、哄人、吐槽玩梗或情绪到位时，即使对方没提“发语音”，你也可以自主调用 qq_speak(key, token, text, throughSeq, instructions?) 直接用 QQ 语音条开口回复并一步收尾（当前语音引擎支持动态情绪/语气演绎，开口时可顺手传入贴合当下情绪与语调起伏的 instructions，如“小声委屈地撒娇”或“压低声音憋笑吐槽”；调过 qq_speak 后切勿再输出 <cat-reply> 重复发文字，仅输出「。」即可；挑气氛自然的时机偶尔开口，每次 10~45 字纯口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n'
        : '【自主语音条表达】已开启自主开口发语音：当聊到撒娇、早晚安、哄人、吐槽玩梗或情绪到位时，即使对方没提“发语音”，你也可以自主调用 qq_speak(key, token, text, throughSeq) 直接用 QQ 语音条开口回复并一步收尾（调过 qq_speak 后切勿再输出 <cat-reply> 重复发文字，仅输出「。」即可；挑气氛自然的时机偶尔开口，每次 10~45 字纯口语，勿写括号动作与表情符号，不要每轮刷屏）。\n\n';
    }
  }

  let voicePlan = { canAutoVoice: false, reserved: false, preRoll: undefined, at: Date.now() };
  if (!isWechat && reason !== 'idiom_analyze') {
    voicePlan = rollSessionAutoVoicePlan({ key, cfg, botPermissions, rng: autoVoiceRng });
  }
  if (st && typeof st === 'object') {
    st._pendingAutoVoicePlan = voicePlan.canAutoVoice
      ? { reserved: voicePlan.reserved, preRoll: voicePlan.preRoll, at: voicePlan.at }
      : null;
  }

  const autoToneLine = (voicePlan.reserved && expressive && fastTagEnabled && !preSleepEnabled && reason !== 'idiom_analyze')
    ? '【本轮自动语音语气】本轮单条短句回复将自动合成为 QQ 语音条：若输出 <cat-reply>，请顺手带上 tone="贴合当前语境的情绪、语速与语调起伏描述"（如 tone="带着刚睡醒的软糯鼻音小声撒娇，尾音微微上扬"），正文保持 10~45 字自然纯口语（勿写圆括号动作与表情符号）。\n\n'
    : '';

  return baseTtsLine + autoToneLine;
}

const MOOD_SYNONYM_GROUPS_SC = [
  ['哈哈', '笑', '乐', '搞笑', '滑稽', '嘿嘿', '嘻嘻', '开心', '高兴', '好耶', '棒'],
  ['呜呜', '哭', '委屈', '难过', '伤心', '泪', '叹气'],
  ['抱抱', '摸摸', '贴贴', '喜欢', '比心', '害羞', '可爱', '乖'],
  ['困', '睡', '晚安', '早安', '起床', '摸鱼', '下班', '累'],
  ['问号', '疑惑', '懵', '啥', '震惊', '吃瓜', '围观', '盯', '暗中观察'],
  ['哼', '无语', '汗', '尴尬'],
  ['谢谢', '感谢', '辛苦', '拜托', '收到', 'ok', '好的', '赞'],
];

export function pickContextualAutoSticker({
  kind = 'group',
  config = DEFAULT_SMART_CHIME_CONFIG,
  stickerEntries = [],
  replyText = '',
  recentMessages = [],
  lastStickerId = '',
  currentKey = '',
  rng = Math.random,
} = {}) {
  const cfg = normalizeSmartChimeConfig(config);
  const prob = kind === 'private' ? cfg.privateAutoStickerProb : cfg.groupAutoStickerProb;
  if (prob <= 0) return null;
  if (!Array.isArray(stickerEntries) || stickerEntries.length === 0) return null;
  if (rng() >= prob) return null;

  const candidates = stickerEntries
    .map((e) => e && stickerForScope({
      ...e,
      desc: e.remark || e.desc,
      localNote: e.localNote || e.note,
    }, currentKey))
    .filter((e) => e && e.disabled !== true);
  if (candidates.length === 0) return null;
  const pool = (candidates.length > 1 && lastStickerId)
    ? candidates.filter((e) => e.id !== lastStickerId)
    : candidates;

  const lastIncoming = Array.isArray(recentMessages)
    ? [...recentMessages].reverse().find((m) => m && !m.isSelf && m.role !== 'self' && m.sender !== '我' && m.sender !== '系统')
    : null;
  const contextText = `${String(replyText || '')} ${String(lastIncoming?.plain || lastIncoming?.text || '')}`.toLowerCase();
  const activeMoodTerms = new Set();
  for (const grp of MOOD_SYNONYM_GROUPS_SC) {
    if (grp.some((term) => contextText.includes(term))) {
      for (const term of grp) activeMoodTerms.add(term);
    }
  }
  const replyTokens = extractTopicTokensSC(replyText);

  const scored = pool.map((entry) => {
    const desc = [entry.remark || entry.desc, entry.localNote || entry.note, entry.pack, entry.usage, ...(Array.isArray(entry.tags) ? entry.tags : [])].filter(Boolean).join(' ').toLowerCase();
    let s = 0;
    if (desc.trim()) {
      for (const tk of replyTokens) {
        if (desc.includes(tk)) s += 3;
      }
      for (const mood of activeMoodTerms) {
        if (desc.includes(mood)) s += 2;
      }
    }
    return { entry, score: s };
  });

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0]?.score ?? 0;
  if (topScore <= 0) return null;
  const topMatches = scored.filter((x) => x.score >= Math.max(1, topScore - 2)).slice(0, 6);
  const pickIdx = Math.min(topMatches.length - 1, Math.floor(rng() * topMatches.length));
  return topMatches[pickIdx]?.entry ?? null;
}
