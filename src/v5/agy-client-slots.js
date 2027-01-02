import { CODEX_MODE } from '../codex-app-server.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { loadMonitor } from '../load-monitor.js';
import { archiveClientConversationQuietly } from '../client-ls-runner.js';
import { buildAgyLiveStatusSnapshot } from '../agy/live-status-helper.js';
import { prewarmExternalChatEndpoint, isExternalChatBackendMode, isQuotaExhaustedError } from '../external-chat-backend.js';
import { classifyUpstreamError } from '../agy/prompt-budget-and-preview.js';
export function normalizeMaxConcurrentTurns(raw, fallback = 2) {
    if (raw === undefined || raw === null || raw === '')
        return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0)
        return fallback;
    const rounded = Math.round(n);
    return rounded === 0 ? 0 : Math.min(16, Math.max(1, rounded));
}
// Perf 12: 多会话 P0~P4 优先级调度 + 等效等待时间老化补偿（Aging）防饥饿：
// P0 (owner/p0): 主人私聊 / 直接 @ 最高优；P1 (direct/interactive/p1): 普通私聊/连续对话；
// P2 (group_active/p2): 群聊主动参与；P3 (proactive/p3): 主动关怀/定时任务；P4 (background/p4): 后台整理。
// 等效排队时间 orderAt = queuedAt - headStart，普通消息等满差值后新到高优任务不会无限插队。
export const SLOT_HEAD_START_MS = new Map([
    ['owner', 4000],
    ['p0', 4000],
    ['direct', 2400],
    ['p1', 1200],
    ['interactive', 0],
    ['group_active', -600],
    ['p2', -600],
    ['proactive', -2000],
    ['p3', -2000],
    ['background', -4000],
    ['p4', -4000],
]);
export function getLiveStatus(available) {
    return buildAgyLiveStatusSnapshot(this, available);
}
// ── 跨会话全局并发信号量 + 429/403 上游熔断器 + stream-json 常驻热进程池 ─────────
export function getCircuitStatus(nowMs = Date.now()) {
    const remainingMs = this.backendMode === CODEX_MODE ? 0 : Math.max(0, (this._circuitUntil || 0) - nowMs);
    if (remainingMs <= 0) {
        return { open: false, remainingMs: 0, kind: '', reason: '' };
    }
    return {
        open: true,
        remainingMs,
        kind: this._circuitKind || 'rate_limit',
        reason: this._circuitReason || '上游限流保护冷却中',
    };
}
export function resetCircuitBreaker() {
    this._circuitUntil = 0;
    this._circuitReason = '';
    this._circuitKind = '';
}
export function _tripCircuitIfMatched(errText) {
    const cls = classifyUpstreamError(errText);
    if (!cls.isRateLimit && !cls.isFatalAuth)
        return false;
    const dur = cls.isFatalAuth ? this.fatalAuthCooldownMs : this.rateLimitCooldownMs;
    this._circuitUntil = Math.max(this._circuitUntil, Date.now() + dur);
    if (this._adaptiveSlotsEnabled()) {
        // Keep the normal cap for one extra minute after upstream cooldown.
        this._burstPausedUntil = this._circuitUntil + 60_000;
        this._scheduleSlotReview();
    }
    this._circuitKind = cls.isFatalAuth ? 'fatal_auth' : 'rate_limit';
    this._circuitReason = String(errText || '').slice(0, 180);
    this.log(`[circuit-breaker] 🛡️ 触发 Antigravity 上游熔断保护 (${this._circuitKind}, 冷却 ${Math.round(dur / 1000)}s): ${this._circuitReason}`);
    return true;
}
export function _tripQuotaFallbackCircuit(errText) {
    const dur = this.rateLimitCooldownMs;
    this._circuitUntil = Math.max(this._circuitUntil, Date.now() + dur);
    if (this._adaptiveSlotsEnabled()) {
        this._burstPausedUntil = this._circuitUntil + 60_000;
        this._scheduleSlotReview();
    }
    this._circuitKind = 'rate_limit';
    this._circuitReason = String(errText || '').slice(0, 180);
    const fallbackProvider = this.getFallbackExternalBackend();
    if (fallbackProvider) {
        prewarmExternalChatEndpoint(this.externalApi, fallbackProvider);
    }
    this.log(`[circuit-breaker] ⚡ Antigravity 配额耗尽/429 冷却 ${Math.round(dur / 1000)}s，期间自动由备用外部 API 接管: ${this._circuitReason}`);
}
export function _canSeamlessFallbackToExternal(errText, { emittedToolCallsCount = 0, emittedAnyAssistantText = false, aborted = false } = {}) {
    if (aborted || emittedToolCallsCount > 0 || emittedAnyAssistantText)
        return '';
    if (isExternalChatBackendMode(this.backendMode))
        return '';
    if (!isQuotaExhaustedError(errText))
        return '';
    return this.getFallbackExternalBackend();
}
export function _adaptiveSlotsEnabled() {
    return (this.perf?.adaptiveConcurrency === true &&
        this.maxConcurrentTurns >= 2 &&
        !this._hasCustomSpawn &&
        (this.backendMode === 'client-ls' || (this.backendMode === 'auto' && this._clientLsStatus?.connected)));
}
export function _scheduleSlotReview() {
    clearTimeout(this._slotReviewTimer);
    const now = Date.now();
    const next = Math.min(...[this._reserveUntil, this._burstPausedUntil].filter((t) => t > now));
    if (!Number.isFinite(next))
        return;
    this._slotReviewTimer = setTimeout(() => {
        this._drainEligibleSlotWaiters();
        this._scheduleSlotReview();
    }, next - now);
    this._slotReviewTimer.unref?.();
}
export function _maxBackgroundSlots() {
    if (this.maxConcurrentTurns <= 0)
        return 0;
    if (this.maxConcurrentTurns === 1)
        return 1;
    const reserve = this._adaptiveSlotsEnabled() && this._reserveUntil > Date.now() && this._globalRunningSlots > this._backgroundRunningSlots ? 2 : 1;
    return this.maxConcurrentTurns - reserve;
}
export function _effectiveTotalSlotCap(isBackground = false) {
    if (this.maxConcurrentTurns <= 0)
        return 0;
    const isLiveClientLs = !this._hasCustomSpawn && (this.backendMode === 'client-ls' || (this.backendMode === 'auto' && Boolean(this._clientLsStatus?.connected)));
    if (!isBackground && isLiveClientLs && this.maxConcurrentTurns >= 2) {
        if (this._adaptiveSlotsEnabled() && this._burstPausedUntil > Date.now())
            return this.maxConcurrentTurns;
        return Math.min(16, this.maxConcurrentTurns + 1);
    }
    return this.maxConcurrentTurns;
}
export function _canGrantSlot(isBackground = false) {
    if (this.maxConcurrentTurns <= 0)
        return true;
    const totalCap = this._effectiveTotalSlotCap(isBackground);
    if (this._globalRunningSlots >= totalCap)
        return false;
    if (isBackground && this.maxConcurrentTurns >= 2 && this._backgroundRunningSlots >= this._maxBackgroundSlots()) {
        return false;
    }
    return true;
}
export function _pickNextEligibleWaiter() {
    // 清理已失效条目，并严格优先放行前台实时互动（!isBackground），再考虑后台静默任务
    for (let i = this._globalSlotWaiters.length - 1; i >= 0; i -= 1) {
        if (!this._globalSlotWaiters[i] || this._globalSlotWaiters[i].settled) {
            this._globalSlotWaiters.splice(i, 1);
        }
    }
    // 先按优先级和入队时间选出前两名，再判断是否可做一次同级让行。
    let best = -1;
    let second = -1;
    let background = -1;
    for (let i = 0; i < this._globalSlotWaiters.length; i += 1) {
        const w = this._globalSlotWaiters[i];
        if (w.isBackground) {
            if (background < 0)
                background = i;
        }
        else if (best < 0 || w.orderAt < this._globalSlotWaiters[best].orderAt) {
            second = best;
            best = i;
        }
        else if (second < 0 || w.orderAt < this._globalSlotWaiters[second].orderAt) {
            second = i;
        }
    }
    if (best < 0)
        best = background;
    if (best < 0 || !this._canGrantSlot(this._globalSlotWaiters[best].isBackground))
        return null;
    // Only swap adjacent foreground candidates. No slot is reserved or
    // preempted. Each expensive job may yield once during its first 750 ms.
    const first = this._globalSlotWaiters[best];
    const next = this._globalSlotWaiters[second];
    if (next?.cost === 'text' &&
        (first.cost === 'image' || first.cost === 'long') &&
        first.priority === next.priority &&
        !first.yielded &&
        Date.now() - first.queuedAt < 750 &&
        this.perf?.costAwareScheduling &&
        this._adaptiveSlotsEnabled()) {
        first.yielded = true;
        loadMonitor.promote();
        best = second;
    }
    return this._globalSlotWaiters.splice(best, 1)[0];
}
export function _acquireGlobalSlot(onCancelHook, { isBackground = false, priority = 'interactive', cost = 'unknown' } = {}) {
    const bg = Boolean(isBackground);
    if (!this._globalSlotWaiters.length && this._canGrantSlot(bg)) {
        this._globalRunningSlots += 1;
        if (bg)
            this._backgroundRunningSlots += 1;
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        const queuedAt = Date.now();
        const waiter = {
            settled: false,
            isBackground: bg,
            priority,
            cost,
            queuedAt,
            orderAt: queuedAt - (SLOT_HEAD_START_MS.get(priority) ?? 0),
            grant: () => {
                if (waiter.settled)
                    return;
                waiter.settled = true;
                resolve(true);
            },
            cancel: () => {
                if (waiter.settled)
                    return;
                waiter.settled = true;
                const idx = this._globalSlotWaiters.indexOf(waiter);
                if (idx >= 0)
                    this._globalSlotWaiters.splice(idx, 1);
                resolve(false);
            },
        };
        this._globalSlotWaiters.push(waiter);
        if (typeof onCancelHook === 'function')
            onCancelHook(waiter.cancel);
        if (this._canGrantSlot(bg))
            this._drainEligibleSlotWaiters();
    });
}
export function _releaseGlobalSlot({ isBackground = false } = {}) {
    const bg = Boolean(isBackground);
    this._globalRunningSlots = Math.max(0, this._globalRunningSlots - 1);
    if (bg) {
        this._backgroundRunningSlots = Math.max(0, this._backgroundRunningSlots - 1);
    }
    this._drainEligibleSlotWaiters();
}
export function _drainEligibleSlotWaiters() {
    // Background capacity never exceeds foreground capacity. Stop before
    // scanning the queue again once the last available slot is occupied.
    while (this._globalSlotWaiters.length > 0 && this._canGrantSlot(false)) {
        const next = this._pickNextEligibleWaiter();
        if (!next)
            break;
        this._globalRunningSlots += 1;
        if (next.isBackground)
            this._backgroundRunningSlots += 1;
        // Reserve one more place for follow-up traffic after a real foreground
        // wait. Never preempt active jobs or indefinitely extend a reservation.
        const now = Date.now();
        if (!next.isBackground && this._adaptiveSlotsEnabled() && now - next.queuedAt >= 150 && !(this._reserveUntil + 2000 > now)) {
            this._reserveUntil = now + 2000;
            this._scheduleSlotReview();
        }
        next.grant();
    }
}
/**
 * 运行时热更新全局并发上限（0=无限制，1~16=限量），放宽时立即按优先级唤醒排队中的会话。
 */
export function setMaxConcurrentTurns(nextVal) {
    const clamped = normalizeMaxConcurrentTurns(nextVal, 2);
    this.maxConcurrentTurns = clamped;
    this._drainEligibleSlotWaiters();
    return this.maxConcurrentTurns;
}
export function _disposeWarmEntry(entry, { forceKill = false } = {}) {
    if (!entry)
        return;
    entry.closed = true;
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
    }
    const child = entry.child;
    if (!child)
        return;
    try {
        child.stdin?.end();
    }
    catch (cause) {
        fallbackChannel.publish('agy-client:cleanup:_disposeWarmEntry.end', cause);
    }
    if (forceKill) {
        this._killProcess(child);
        return;
    }
    const grace = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
            this._killProcess(child);
        }
    }, 1500);
    grace.unref?.();
}
export function _closeWarmProcess(sessionId, { forceKill = false } = {}) {
    const sid = String(sessionId || '');
    const entry = this._warmPool.get(sid);
    if (!entry)
        return;
    this._warmPool.delete(sid);
    this._disposeWarmEntry(entry, { forceKill });
}
export function _takeLsStandby(sid) {
    const entry = this._standbyClientLsCascades.get(sid);
    if (entry) {
        clearTimeout(entry.idleTimer);
        this._standbyClientLsCascades.delete(sid);
    }
    return entry;
}
export function _storeLsStandby(sid, created) {
    const entry = { ...created };
    const ttl = Math.min(this.warmIdleTtlMs, 25 * 60_000);
    entry.idleTimer = setTimeout(() => {
        if (this._standbyClientLsCascades.get(sid) === entry)
            this._closeLsStandby(sid);
    }, ttl);
    entry.idleTimer.unref?.();
    this._standbyClientLsCascades.set(sid, entry);
}
export function _closeLsStandby(sid) {
    const lsStandby = this._takeLsStandby(sid);
    if (lsStandby) {
        if (lsStandby.cascadeId && !this._hasCustomSpawn) {
            void archiveClientConversationQuietly(lsStandby.cascadeId, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
    }
}
export function _closeStandbyWarmProcess(sessionId, { forceKill = false } = {}) {
    const sid = String(sessionId || '');
    this._closeLsStandby(sid);
    const entry = this._standbyWarmPool.get(sid);
    if (!entry)
        return;
    this._standbyWarmPool.delete(sid);
    this._disposeWarmEntry(entry, { forceKill });
}
export function closeAllWarmProcesses() {
    this.codexChat.close();
    this._lsEnvWarm = null;
    this._standbyClientLsInFlight.clear();
    for (const sid of [...this._warmPool.keys()]) {
        this._closeWarmProcess(sid, { forceKill: true });
    }
    for (const sid of [...this._standbyWarmPool.keys(), ...this._standbyClientLsCascades.keys()]) {
        this._closeStandbyWarmProcess(sid, { forceKill: true });
    }
}
export function _touchWarmIdleTimer(sessionId, entry) {
    if (entry.idleTimer)
        clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
        if (!entry.busy && this._warmPool.get(sessionId) === entry) {
            this.log(`[warm-pool] 💤 会话 ${this._resolveSessionKey(sessionId) || sessionId} 常驻 CLI 空闲满 ${Math.round(this.warmIdleTtlMs / 60000)}m，自动回收进程释放内存`);
            this._closeWarmProcess(sessionId);
        }
    }, this.warmIdleTtlMs);
    entry.idleTimer.unref?.();
}
export function _touchStandbyIdleTimer(sessionId, entry) {
    if (entry.idleTimer)
        clearTimeout(entry.idleTimer);
    const standbyTtl = Math.min(this.warmIdleTtlMs, 30 * 60_000);
    entry.idleTimer = setTimeout(() => {
        if (!entry.busy && this._standbyWarmPool.get(sessionId) === entry) {
            this._closeStandbyWarmProcess(sessionId);
        }
    }, standbyTtl);
    entry.idleTimer.unref?.();
}
