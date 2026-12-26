// @ts-check
/**
 * QQ 发送链与提示词队列纯工具函数 (src/bridge/send-chain-utils.js)
 *
 * 从 src/bridge/qq-send-chain-and-prompt-queue.js 拆出的无闭包强耦合辅助函数，
 * 用于降低核心桥接文件体积并保持行为 100% 等价。
 */
import { looksLikeUnfinished } from '../v2-wait.js';

/**
 * 仅脱敏已知令牌集合与令牌碎片，保留普通消息语义。
 * @param {unknown} textVal
 * @param {Iterable<Iterable<string>>} tokenSets
 * @param {(s: string) => boolean} hasFragmentFn
 * @returns {string}
 */
export function redactKnownTokensOnlyHelper(textVal, tokenSets, hasFragmentFn) {
  let s = String(textVal ?? '');
  for (const setRef of tokenSets || []) {
    for (const token of setRef || []) {
      if (token && s.includes(token)) s = s.split(token).join('***');
    }
  }
  return typeof hasFragmentFn === 'function' && hasFragmentFn(s) ? '***' : s;
}

/**
 * 判断群合并转发发送失败后是否允许安全回退到普通文本发送。
 * @param {any} err
 * @returns {boolean}
 */
export function canFallbackAfterForwardErrorHelper(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.code || '').trim();
  if (code === 'ONEBOT_RECONFIGURED' || code === 'ONEBOT_RESET' || code === 'ONEBOT_CLOSED') {
    return false;
  }
  if (err._notSentOverWs === true) return true;
  if (err.name === 'OneBotApiError') {
    const textMsg = `${err.wording || ''} ${err.message || ''}`;
    if (err.retcode === 404 || err.retcode === 1404) return true;
    if (/(?:unsupported|not[_\s-]?(?:support|implement)|unknown[_\s-]?(?:action|api)|invalid[_\s-]?action|does[_\s-]?not[_\s-]?exist|不支持|未实现|未知(?:动作|接口))/i.test(textMsg)) {
      return true;
    }
  }
  return false;
}

/**
 * 归一化单会话提示词开关覆写项。
 * @param {unknown} raw
 * @returns {{ participationHintEnabled?: boolean, proactiveHintEnabled?: boolean } | null}
 */
export function normalizeSessionHintOverrideEntryHelper(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (typeof /** @type {any} */ (raw).participationHintEnabled === 'boolean') {
    out.participationHintEnabled = /** @type {any} */ (raw).participationHintEnabled;
  }
  if (typeof /** @type {any} */ (raw).proactiveHintEnabled === 'boolean') {
    out.proactiveHintEnabled = /** @type {any} */ (raw).proactiveHintEnabled;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 根据近期消息未说完特征与爆发密度建议静默等待毫秒数。
 * @param {any} st
 * @param {number} defaultQuietMs
 * @param {number} [now]
 * @returns {number}
 */
export function suggestQuietMsV2Helper(st, defaultQuietMs = 8000, now = Date.now()) {
  const defaultMs = Number(defaultQuietMs) || 8000;
  if (!st) return defaultMs;
  const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
  const last = [...recent].reverse().find((m) => m && !m.isSelf);
  if (!last) return defaultMs;
  const msgTxt = String(last.tail || last.plain || last.text || '').trim();
  if (looksLikeUnfinished(msgTxt)) return 12000;
  const burst = recent.filter((m) => m && !m.isSelf && now - Number(m.time || 0) < 15000).length;
  if (burst >= 3) return 12000;
  return defaultMs;
}
