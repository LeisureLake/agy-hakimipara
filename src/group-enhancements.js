/**
 * 第一批高价值群聊增强模块 (src/group-enhancements.js)
 *
 * 包含三项零外部依赖能力：
 * 1. repeat_chain：0 Token 网关层跟风复读（连续 N 条相同短句且来自不同群友自动跟风，带冷却防刷屏）
 * 2. long_msg_forward：超长群聊回复自动打包 OneBot v11 合并转发卡片，避免长科普刷屏糊脸
 * 3. quota_error_hidden：上游 429 / 额度 / 鉴权 / 熔断 / 引擎故障报错识别与屏蔽护栏，绝不透传给群友
 */

export const DEFAULT_REPEAT_CHAIN_CONFIG = Object.freeze({
  enabled: true,
  threshold: 3,        // 连续相同消息条数达到 3 条触发跟风复读
  minDistinctUsers: 2, // 至少来自 2 位不同群友，防止单人刷屏诱导
  cooldownMs: 180000,  // 同群复读冷却 3 分钟
  maxChars: 40,        // 仅对 2~40 字短句生效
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
    maxChars: clamp(src.maxChars, DEFAULT_REPEAT_CHAIN_CONFIG.maxChars, 10, 120),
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
 * 0 Token 网关层跟风复读状态机（按群独立追踪）。
 */
export function createRepeatChainTracker() {
  const groups = new Map(); // key -> { text, count, users: Set<string>, repeatedText, lastRepeatAt }

  function normalizeCandidate(rawText, maxChars) {
    const s = String(rawText ?? '').trim();
    if (!s || s.length < 2 || s.length > maxChars) return '';
    if (s.startsWith('/') || s.startsWith('!')) return '';
    if (/\[CQ:|\[图片|\[视频|\[语音|\[合并转发|\[动画表情/i.test(s)) return '';
    if (/[\r\n]/.test(s)) return '';
    return s;
  }

  /**
   * 喂入一条群消息，返回是否应当立即 0 Token 跟风复读。
   * @returns {{ shouldRepeat: boolean, text?: string }}
   */
  function observe(groupKey, senderId, plainText, rawCfg = {}, nowMs = Date.now()) {
    const cfg = normalizeRepeatChainConfig(rawCfg);
    if (!cfg.enabled) return { shouldRepeat: false };
    const key = String(groupKey || '').trim();
    if (!key.startsWith('group:')) return { shouldRepeat: false };

    let st = groups.get(key);
    if (!st) {
      st = { text: '', count: 0, users: new Set(), repeatedText: '', lastRepeatAt: 0 };
      groups.set(key, st);
    }

    const candidate = normalizeCandidate(plainText, cfg.maxChars);
    if (!candidate) {
      st.text = '';
      st.count = 0;
      st.users.clear();
      return { shouldRepeat: false };
    }

    const uid = String(senderId ?? '').trim() || `anon_${st.count}`;
    if (candidate === st.text) {
      st.count += 1;
      st.users.add(uid);
    } else {
      st.text = candidate;
      st.count = 1;
      st.users = new Set([uid]);
      if (st.repeatedText && st.repeatedText !== candidate) {
        st.repeatedText = '';
      }
    }

    if (
      st.count >= cfg.threshold
      && st.users.size >= cfg.minDistinctUsers
      && st.repeatedText !== candidate
      && (nowMs - st.lastRepeatAt >= cfg.cooldownMs)
    ) {
      st.repeatedText = candidate;
      st.lastRepeatAt = nowMs;
      return { shouldRepeat: true, text: candidate };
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
