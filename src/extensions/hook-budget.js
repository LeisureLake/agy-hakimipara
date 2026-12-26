// @ts-check
/**
 * 扩展钩子逐插件耗时监控、多插件异步预算分配与非拦截后台慢插件冷却保护
 *
 * 设计约束：
 * 1. 使用 WeakMap 绑定插件注册记录，热重载替换记录后自动释放，不保留任何消息文本、上下文或错误原文；
 * 2. 仅对非安全拦截型后台/通知钩子 (onTick / onAfterReply / onMessageSummary) 在连续慢执行/超时达阈值时
 *    启动冷却跳过，绝不自动跳过 onMessage / onBeforeWake 等可能承担安全拦截（如防注入护盾）的前置钩子；
 * 3. 当同一钩子批次存在 >= 2 个活动插件时，为单个插件分配有界异步超时预算，防止单个异步慢插件连坐拖死整批插件或沙箱进程。
 */
const budgetStore = new WeakMap();

export const NON_BLOCKING_COOLDOWN_HOOKS = Object.freeze(new Set([
  'onTick',
  'onAfterReply',
  'onMessageSummary',
]));

export const DEFAULT_SLOW_HOOK_THRESHOLD_MS = 800;
export const SLOW_HOOK_STRIKE_LIMIT = 3;
export const SLOW_HOOK_COOLDOWN_MS = 60_000;
export const ERROR_CIRCUIT_STRIKE_LIMIT = 5;
export const ERROR_CIRCUIT_COOLDOWN_MS = 120_000;

export function hookBudgetHealth(record, now = Date.now()) {
  const stats = budgetStore.get(record);
  if (!stats) return null;
  const circuitOpenUntil = Number(stats.errorCircuitOpenUntil) || 0;
  return {
    stages: [...stats.stages].map(([name, values]) => {
      const sorted = [...values].sort((a,b) => a-b);
      const pct = p => Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 100) / 100;
      return { name, count: values.length, p50: pct(0.5), p95: pct(0.95) };
    }),
    runs: stats.runs,
    avgMs: stats.runs > 0 ? Math.round((stats.totalMs / stats.runs) * 100) / 100 : 0,
    maxMs: Math.round(stats.maxMs * 100) / 100,
    lastMs: Math.round(stats.lastMs * 100) / 100,
    slowCount: stats.slowCount,
    timeouts: stats.timeouts,
    consecutiveSlow: stats.consecutiveSlow,
    slowRetryAt: stats.slowRetryAt,
    skippedSlow: stats.skippedSlow,
    consecutiveErrors: stats.consecutiveErrors || 0,
    circuitOpen: circuitOpenUntil > now,
    circuitOpenUntil,
    circuitTrips: stats.circuitTrips || 0,
    skippedCircuit: stats.skippedCircuit || 0,
  };
}

export function computePerPluginHookBudgetMs(hookTimeoutMs = 3000, activeCount = 1) {
  const total = Number.isFinite(Number(hookTimeoutMs)) && Number(hookTimeoutMs) > 0
    ? Number(hookTimeoutMs)
    : 3000;
  if (activeCount <= 1) return total;
  return Math.max(80, Math.min(1200, Math.floor(total * 0.6)));
}

export function resolveSlowHookThresholdMs(perPluginBudgetMs = 1200) {
  const budget = Number(perPluginBudgetMs) || DEFAULT_SLOW_HOOK_THRESHOLD_MS;
  return Math.max(60, Math.min(DEFAULT_SLOW_HOOK_THRESHOLD_MS, Math.floor(budget * 0.75)));
}

export function collectActiveHookPluginIds(registry, hookName, { disabledIds = new Set(), selected = null } = {}) {
  const ids = new Set();
  for (const rec of registry.values()) {
    if (!rec || rec.loadFailed || disabledIds.has(rec.id)) continue;
    if (selected && !selected.has(rec.id)) continue;
    const hooks = rec.hooks;
    const hasHook = Array.isArray(hooks)
      ? hooks.includes(hookName)
      : typeof hooks?.[hookName] === 'function' || Boolean(hooks?.[hookName]);
    if (hasHook) ids.add(rec.id);
  }
  return ids;
}

export function filterEligibleHookIds(registry, hookName, candidateIds, now = Date.now()) {
  if (!NON_BLOCKING_COOLDOWN_HOOKS.has(hookName)) {
    return new Set(candidateIds || []);
  }
  const allowed = new Set();
  for (const id of candidateIds || []) {
    const rec = registry.get(id);
    const stats = rec ? budgetStore.get(rec) : null;
    if (stats && (stats.errorCircuitOpenUntil || 0) > now) {
      stats.skippedCircuit = (stats.skippedCircuit || 0) + 1;
    } else if (stats && stats.slowRetryAt > now) {
      stats.skippedSlow += 1;
    } else {
      allowed.add(id);
    }
  }
  return allowed;
}

export function recordHookExecution(record, hookName, durationMs, {
  failed = false,
  timedOut = false,
  slowThresholdMs = DEFAULT_SLOW_HOOK_THRESHOLD_MS,
  cooldownMs = SLOW_HOOK_COOLDOWN_MS,
  errorCooldownMs = ERROR_CIRCUIT_COOLDOWN_MS,
  errorStrikeLimit = ERROR_CIRCUIT_STRIKE_LIMIT,
  now = Date.now(),
} = {}) {
  if (!record) return;
  const ms = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
  const stats = budgetStore.get(record) || {
    stages: new Map(),
    runs: 0,
    totalMs: 0,
    maxMs: 0,
    lastMs: 0,
    slowCount: 0,
    timeouts: 0,
    consecutiveSlow: 0,
    slowRetryAt: 0,
    skippedSlow: 0,
    consecutiveErrors: 0,
    errorCircuitOpenUntil: 0,
    circuitTrips: 0,
    skippedCircuit: 0,
  };
  if (['onMessage', 'onBeforeWake', 'onAfterReply', 'onTick', 'onMessageSummary'].includes(hookName)) {
    const samples = stats.stages.get(hookName) || [];
    if (samples.length >= 128) samples.shift();
    samples.push(ms);
    stats.stages.set(hookName, samples);
  }
  stats.runs += 1;
  stats.totalMs += ms;
  if (ms > stats.maxMs) stats.maxMs = ms;
  stats.lastMs = ms;
  if (timedOut) stats.timeouts += 1;

  const isSlow = timedOut || ms >= slowThresholdMs;
  if (isSlow) stats.slowCount += 1;

  if (NON_BLOCKING_COOLDOWN_HOOKS.has(hookName)) {
    if (failed || timedOut) {
      stats.consecutiveErrors = (stats.consecutiveErrors || 0) + 1;
      if (stats.consecutiveErrors >= Math.max(1, Number(errorStrikeLimit) || ERROR_CIRCUIT_STRIKE_LIMIT)) {
        if ((stats.errorCircuitOpenUntil || 0) <= now) {
          stats.circuitTrips = (stats.circuitTrips || 0) + 1;
        }
        stats.errorCircuitOpenUntil = now + errorCooldownMs;
      }
    }
    if (isSlow) {
      stats.consecutiveSlow += 1;
      if (stats.consecutiveSlow >= SLOW_HOOK_STRIKE_LIMIT) {
        stats.slowRetryAt = now + cooldownMs;
      }
    } else if (!failed) {
      stats.consecutiveSlow = 0;
      stats.slowRetryAt = 0;
      stats.consecutiveErrors = 0;
      stats.errorCircuitOpenUntil = 0;
    }
  }
  budgetStore.set(record, stats);
}
