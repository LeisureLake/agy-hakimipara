/**
 * 单轮 Prompt 构成剖析模块 (src/prompt-audit.js)
 *
 * 按来源分块统计每次唤醒发送给模型的文本长度与估算 Token 占比，
 * 便于直观看清角色卡、记忆、黑话、消息快照与系统引导谁最耗上下文额度。
 */

export const PROMPT_AUDIT_LABELS = Object.freeze({
  role: '角色卡',
  sqliteMemory: 'SQLite 长期记忆',
  sharedMemory: '跨端共享记忆',
  legacyMemory: '前情 / 轻记忆',
  stickers: '表情包策略',
  slang: '群黑话词表',
  snapshot: '未读消息快照',
  systemGuide: '系统引导与规则',
});

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/**
 * 估算文本占用的 Token 数（CJK ~1.3 字符/token，非 CJK ~3.8 字符/token）。
 * @param {string} text
 */
export function estimatePromptTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  const cjkMatches = s.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, s.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount / 1.3 + otherCount / 3.8));
}

function measureSection(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    const chars = Math.max(0, Math.round(val));
    return { chars, tokens: Math.ceil(chars / 2.2) };
  }
  const str = String(val ?? '');
  return { chars: str.length, tokens: estimatePromptTokens(str) };
}

/**
 * 创建单轮 Prompt 构成剖析环形记录器。
 */
export function createPromptAuditStore({ maxEntries = 40 } = {}) {
  const cap = Math.max(1, Math.min(200, Math.round(Number(maxEntries) || 40)));
  const entries = [];

  function record({ key = '', reason = '', sections = {}, nowMs = Date.now() } = {}) {
    const rawMap = sections && typeof sections === 'object' ? sections : {};
    const breakdown = [];
    let totalChars = 0;
    let totalTokens = 0;

    for (const [id, label] of Object.entries(PROMPT_AUDIT_LABELS)) {
      const { chars, tokens } = measureSection(rawMap[id]);
      totalChars += chars;
      totalTokens += tokens;
      breakdown.push({ id, label, chars, tokens, pct: 0 });
    }

    let topSection = null;
    for (const item of breakdown) {
      item.pct = totalTokens > 0 ? Math.round((item.tokens / totalTokens) * 1000) / 10 : 0;
      if (!topSection || item.tokens > topSection.tokens) {
        topSection = item;
      }
    }
    breakdown.sort((a, b) => b.tokens - a.tokens);

    const entry = {
      time: Number(nowMs) || Date.now(),
      key: String(key || ''),
      reason: String(reason || ''),
      totalChars,
      totalTokens,
      topSection: topSection && topSection.tokens > 0
        ? { id: topSection.id, label: topSection.label, pct: topSection.pct, tokens: topSection.tokens }
        : null,
      breakdown,
    };

    entries.push(entry);
    if (entries.length > cap) {
      entries.splice(0, entries.length - cap);
    }
    return entry;
  }

  function getReport({ key = '', limit = 20 } = {}) {
    const filterKey = String(key || '').trim();
    const list = filterKey ? entries.filter((e) => e.key === filterKey) : entries;
    const count = list.length;
    const maxRet = Math.max(1, Math.min(cap, Math.round(Number(limit) || 20)));
    const recent = list.slice(-maxRet).reverse();
    const latest = recent[0] || null;

    const sumMap = new Map();
    for (const [id, label] of Object.entries(PROMPT_AUDIT_LABELS)) {
      sumMap.set(id, { id, label, chars: 0, tokens: 0 });
    }
    let grandTokens = 0;
    for (const e of list) {
      grandTokens += e.totalTokens;
      for (const b of e.breakdown) {
        const acc = sumMap.get(b.id);
        if (acc) {
          acc.chars += b.chars;
          acc.tokens += b.tokens;
        }
      }
    }

    const averageBreakdown = count > 0
      ? [...sumMap.values()]
        .map((acc) => ({
          id: acc.id,
          label: acc.label,
          avgChars: Math.round(acc.chars / count),
          avgTokens: Math.round(acc.tokens / count),
          avgPct: grandTokens > 0 ? Math.round((acc.tokens / grandTokens) * 1000) / 10 : 0,
        }))
        .sort((a, b) => b.avgTokens - a.avgTokens)
      : [];

    return {
      count,
      latest,
      averageBreakdown,
      recent,
    };
  }

  function clear() {
    entries.length = 0;
  }

  return {
    record,
    getReport,
    clear,
  };
}
