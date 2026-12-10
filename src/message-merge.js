/**
 * 对话合并（滑动防抖等待）纯逻辑工具 (src/message-merge.js)
 *
 * 收到消息后不立刻唤醒 AI，而是进入可配置的等待期；期间陆续发来的多条消息
 * 会滑动顺延（受最长总等待上限约束），待对方说完停顿后再合并进同一次唤醒，
 * 既防止拆开刷屏，也明显节省每轮调用与上下文开销。
 */

export const DEFAULT_MESSAGE_MERGE_WAIT_MS = 2000;
export const DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS = 10000;

/** 系统/定时/即时类唤醒原因不参与对话合并防抖等待 */
const IMMEDIATE_WAKE_REASON_RE = /^(?:bootstrap|admin|reminder|proactiveCheck|ownerMorningAlarm|ownerEventAlarm|timeout|replyCheck|fact_check(?:_auto)?|trpg_crit|group_increase|ncm_track_change|ncm_solo_open|ncm_invite_auto|ncmTrackChange|ncmSoloOpen|ncmInviteAuto)\b/i;

/**
 * 归一化对话合并配置，确保等待期与最长等待上限处于安全范围。
 * @param {Record<string, any>} [wakeCfg]
 * @returns {{ enabled: boolean, waitMs: number, maxWaitMs: number }}
 */
export function normalizeMessageMergeConfig(wakeCfg = {}) {
  const src = wakeCfg && typeof wakeCfg === 'object' ? wakeCfg : {};
  const enabled = src.messageMergeEnabled !== false;
  const rawWait = Number(src.messageMergeWaitMs);
  const waitMs = Number.isFinite(rawWait)
    ? Math.min(30000, Math.max(500, Math.round(rawWait)))
    : DEFAULT_MESSAGE_MERGE_WAIT_MS;
  const minMaxWait = Math.max(waitMs, 1000);
  const rawMax = Number(src.messageMergeMaxWaitMs);
  const maxWaitMs = Number.isFinite(rawMax)
    ? Math.min(60000, Math.max(minMaxWait, Math.round(rawMax)))
    : Math.min(60000, Math.max(minMaxWait, DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS));
  return { enabled, waitMs, maxWaitMs };
}

/**
 * 判断该唤醒原因是否属于普通聊天的消息触发（应当应用对话合并防抖）。
 * @param {string} [reason]
 * @returns {boolean}
 */
export function shouldApplyMessageMerge(reason) {
  const clean = String(reason ?? '').trim();
  if (!clean) return false;
  return !IMMEDIATE_WAKE_REASON_RE.test(clean);
}

/**
 * 计算滑动防抖顺延后的等待毫秒数，保证总等待时间不会突破 maxWaitMs。
 * @param {{ nowMs?: number, firstMessageAt?: number, waitMs?: number, maxWaitMs?: number }} [params]
 * @returns {{ delayMs: number, reset: boolean, capped: boolean }}
 */
export function computeMessageMergeDelay({
  nowMs = Date.now(),
  firstMessageAt = 0,
  waitMs = DEFAULT_MESSAGE_MERGE_WAIT_MS,
  maxWaitMs = DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS,
} = {}) {
  const cleanWait = Math.max(500, Math.round(Number(waitMs) || DEFAULT_MESSAGE_MERGE_WAIT_MS));
  const cleanMax = Math.max(cleanWait, Math.round(Number(maxWaitMs) || DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS));
  const firstAt = Number(firstMessageAt) || 0;
  if (firstAt <= 0) {
    return { delayMs: cleanWait, reset: true, capped: false };
  }
  const elapsed = Math.max(0, Number(nowMs) - firstAt);
  const remainingCap = Math.max(0, cleanMax - elapsed);
  if (remainingCap <= 50) {
    return { delayMs: 0, reset: false, capped: true };
  }
  return {
    delayMs: Math.min(cleanWait, remainingCap),
    reset: true,
    capped: remainingCap < cleanWait,
  };
}

/**
 * 已有待唤醒定时器时，综合原原因、新到达原因与剩余截止时间决策是否顺延或提前收口。
 * 核心约束：已经排定的即时/系统唤醒绝不会被后续普通消息延后。
 * @param {object} params
 * @returns {{ action: 'keep'|'defer'|'shorten', finalReason: string, delayMs?: number, resetFirstAt?: boolean }}
 */
export function resolveExistingWakeUpdate({
  curReason = '',
  nextReason = '',
  curPriority = 0,
  nextPriority = 0,
  nowMs = Date.now(),
  firstMessageAt = 0,
  deadlineAt = 0,
  immediateDeadlineAt = 0,
  mergeEnabled = true,
  waitMs = DEFAULT_MESSAGE_MERGE_WAIT_MS,
  maxWaitMs = DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS,
  normalTargetMs = 500,
  normalBatchMs = 2800,
  curIsDirect = false,
  nextIsDirect = false,
} = {}) {
  const upgraded = Number(nextPriority) > Number(curPriority);
  const finalReason = String(upgraded ? nextReason : (curReason || nextReason)).trim();
  const curImmediate = !shouldApplyMessageMerge(curReason);
  const nextImmediate = !shouldApplyMessageMerge(nextReason);
  const finalImmediate = !shouldApplyMessageMerge(finalReason);
  const alreadyLockedImmediate = curImmediate || Number(immediateDeadlineAt) > 0;
  const anyImmediate = alreadyLockedImmediate || nextImmediate || finalImmediate;
  const curRemaining = deadlineAt > 0 ? Math.max(0, deadlineAt - nowMs) : Infinity;
  const immRemaining = Number(immediateDeadlineAt) > 0 ? Math.max(0, Number(immediateDeadlineAt) - nowMs) : Infinity;
  const effectiveRemaining = Math.min(curRemaining, immRemaining);

  if (!alreadyLockedImmediate && (finalImmediate || nextImmediate)) {
    const clampedDelay = Number.isFinite(effectiveRemaining)
      ? Math.min(normalTargetMs, effectiveRemaining)
      : normalTargetMs;
    return {
      action: 'shorten',
      finalReason,
      delayMs: clampedDelay,
      resetFirstAt: true,
      lockImmediate: true,
    };
  }

  if (anyImmediate) {
    if ((finalImmediate || nextImmediate || nextIsDirect) && normalTargetMs + 20 < effectiveRemaining) {
      return {
        action: 'shorten',
        finalReason,
        delayMs: normalTargetMs,
        resetFirstAt: true,
        lockImmediate: true,
      };
    }
    return { action: 'keep', finalReason, lockImmediate: true };
  }

  if (mergeEnabled) {
    const { delayMs, reset } = computeMessageMergeDelay({
      nowMs,
      firstMessageAt: firstMessageAt || nowMs,
      waitMs,
      maxWaitMs,
    });
    if (reset) {
      return { action: 'defer', finalReason, delayMs, resetFirstAt: false };
    }
    return { action: 'keep', finalReason };
  }

  if (nextIsDirect && !curIsDirect && normalBatchMs > normalTargetMs + 500 && normalTargetMs + 20 < effectiveRemaining) {
    return { action: 'shorten', finalReason, delayMs: normalTargetMs, resetFirstAt: true };
  }
  return { action: 'keep', finalReason };
}
