import { runControl, markControlEvent } from './console-turn.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { loadMonitor } from '../load-monitor.js';
import { TURN_CLOCK } from '../turn-performance.js';
// Use metadata already in memory. Missing media classification or a lookup
// continuation must not promote a task to the short-text lane.
function estimateSlotCost(session, job, background) {
    if (background)
        return 'background';
    if (job.lookupContinuation)
        return 'unknown';
    if (job.wakeTiming?.content === 'image')
        return 'image';
    if (session.conversationId && session.lastPromptTokens >= 50000 && !(session.lastCacheRatio >= 0.75))
        return 'long';
    if (job.wakeTiming?.content === 'text' && job.promptText?.length <= 12000)
        return 'text';
    return 'unknown';
}
export function _emitLive(fields) {
    this._liveSeq += 1;
    const sessionId = String(fields.sessionId || '');
    const key = fields.key !== undefined ? String(fields.key) : this._resolveSessionKey(sessionId);
    const entry = {
        seq: this._liveSeq,
        ts: Date.now(),
        ...fields,
        sessionId,
        key,
    };
    this._liveHistory.push(entry);
    if (this._liveHistory.length > this._maxLiveHistory) {
        this._liveHistory.splice(0, this._liveHistory.length - this._maxLiveHistory);
    }
    for (const fn of this._liveListeners) {
        try {
            fn(entry);
        }
        catch (cause) {
            // ignore listener errors
            fallbackChannel.publish('agy-client:fallback:_emitLive.fn', cause);
        }
    }
    return entry;
}
export function emitLive(fields) {
    if (!fields || typeof fields !== 'object')
        return null;
    const sessionId = String(fields.sessionId || '');
    const session = sessionId ? this._sessions.get(sessionId) : null;
    const resolvedTurnId = fields.turnId || session?.activeTurn?.turnId || session?.lastTurnId || undefined;
    return this._emitLive({
        ...fields,
        ...(resolvedTurnId ? { turnId: String(resolvedTurnId) } : {}),
    });
}
export function _openMuxStream(signal, onOpen) {
    const gen = this._muxGenerator(signal, onOpen);
    return {
        [Symbol.asyncIterator]: () => gen,
        follow: (sessionId) => this.events.follow(sessionId),
        forget: (sessionId) => this.events.forget(sessionId),
    };
}
export async function* _muxGenerator(signal, onOpen) {
    const inbox = [];
    let wake = null;
    let ended = false;
    const consumer = {
        push: (envelope) => {
            if (ended)
                return;
            inbox.push(envelope);
            if (wake) {
                const fn = wake;
                wake = null;
                fn();
            }
        },
        end: () => {
            if (ended)
                return;
            ended = true;
            if (wake) {
                const fn = wake;
                wake = null;
                fn();
            }
        },
    };
    this._muxConsumers.add(consumer);
    const onAbort = () => consumer.end();
    if (signal) {
        if (signal.aborted) {
            this._muxConsumers.delete(consumer);
            return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
        onOpen?.();
        while (!ended) {
            while (inbox.length > 0) {
                yield inbox.shift();
            }
            if (ended)
                break;
            await new Promise((resolve) => {
                wake = resolve;
            });
        }
    }
    finally {
        ended = true;
        this._muxConsumers.delete(consumer);
        signal?.removeEventListener('abort', onAbort);
    }
}
export function _emitSessionEvent(sessionId, type, data) {
    const session = this._sessions.get(sessionId);
    const seq = session ? (session.eventSeq = (session.eventSeq || 0) + 1) : ++this._rpcSeq;
    const envelope = {
        rpcId: `agy-ev-${sessionId}-${seq}`,
        payload: {
            type: 'session/event',
            sessionId,
            event: {
                seq,
                time: Date.now(),
                type,
                data,
            },
        },
    };
    markControlEvent(sessionId, envelope.payload.event);
    if (this._desiredFollows.size === 0 || this._desiredFollows.has(sessionId)) {
        for (const consumer of this._muxConsumers) {
            consumer.push(envelope);
        }
    }
    return envelope;
}
// ── Turn Queue & Subprocess Runner ──────────────────────────────────────────
export function _drainSessionQueue(sessionId) {
    const session = this._sessions.get(sessionId);
    if (!session || session.running || session.queue.length === 0)
        return;
    const job = session.queue.shift();
    session.running = true;
    session.currentTool = null;
    session.updatedAt = Date.now();
    const donePromise = runControl(sessionId, job, () => this._runTurn(session, job))
        .catch((error) => {
        this.log(`[agy-client] 会话 ${sessionId} 回合执行异常: ${error?.message ?? error}`);
    })
        .finally(() => {
        session.running = false;
        session.activeTurn = null;
        session.currentTool = null;
        session.updatedAt = Date.now();
        if (session._pendingRotateReason) {
            const pendingReason = session._pendingRotateReason;
            session._pendingRotateReason = '';
            try {
                this.rotateSessionConversation(sessionId, pendingReason);
            }
            catch (cause) {
                fallbackChannel.publish('agy-client:fallback:_drainSessionQueue.rotateSessionConversation', cause);
            }
        }
        if (this._sessions.has(sessionId) && session.queue.length > 0) {
            queueMicrotask(() => this._drainSessionQueue(sessionId));
        }
    });
    if (session.activeTurn) {
        session.activeTurn.donePromise = donePromise;
    }
}
// A shared note must not enter a reusable LS conversation, CLI process, or
// external history. Keep cancellation and turn numbers on the live session.
export function withGroupContext(host, session, job, run) {
    if (!job.groupContext)
        return run(session, job);
    const key = host._resolveSessionKey(session.sessionId) || session.sessionKey;
    const material = key && (!session.sessionKey || key === session.sessionKey) && job.groupContext?.(key);
    if (!material || material.signal.aborted)
        return run(session, job);
    const isolated = {
        ...session, conversationId: null, conversationModel: null, convTurns: 0, lastPromptTokens: 0,
        _standbyBootstrapPending: false, _standbyCascadeConfig: null,
        get activeTurn() { return session.activeTurn; },
        set activeTurn(value) { session.activeTurn = value; },
    };
    const recallSignal = job.recallSignal ? AbortSignal.any([job.recallSignal, material.signal]) : material.signal;
    host._closeWarmProcess(session.sessionId);
    try {
        const scoped = Object.assign({}, job, { recallSignal,
            promptPreview: job.promptPreview || '本群问答', promptText: material.text + job.promptText });
        delete scoped.groupContext;
        return run(isolated, scoped).finally(cleanup);
    }
    catch (error) {
        cleanup();
        throw error;
    }
    function cleanup() {
        session.turnSeq = isolated.turnSeq;
        if (isolated.conversationId)
            host._externalConvStore.delete(isolated.conversationId);
        host._closeWarmProcess(session.sessionId);
    }
}
export async function _runTurn(session, job, isRetryWithoutConversation = false) {
    if (this.perf?.metrics && (!job.silent || job.lookupContinuation) && !job.clock) {
        const wake = job.wakeTiming;
        job.clock = {
            scheduledAt: wake?.scheduledAt,
            wakeAt: wake?.wakeAt,
            sessionStartAt: wake?.sessionStartAt,
            sessionReadyAt: wake?.sessionReadyAt,
            inputsStartedAt: wake?.inputsStartedAt,
            inputsReadyAt: wake?.inputsReadyAt,
            vectorHits: wake?.vectorHits,
            vectorReads: wake?.vectorReads,
            promptReadyAt: wake?.promptReadyAt,
            recallMs: wake?.recallMs,
            imageMs: wake?.imageMs,
            recallDeadline: wake?.recallDeadline,
            imageDeadline: wake?.imageDeadline,
            embedCacheHit: wake?.embedCacheHit,
            embedJoined: wake?.embedJoined,
            embedSkipped: wake?.embedSkipped,
            prewarmReused: wake?.prewarmReused,
            receivedAt: wake?.receivedAt,
            enqueuedAt: wake?.originalEnqueuedAt ?? job.enqueuedAt,
            lookupAt: wake?.lookupAt,
            lookupDoneAt: wake?.lookupDoneAt,
            continuationAt: job.lookupContinuation ? job.enqueuedAt : undefined,
            retryWaitMs: wake?.retryWaitMs,
            retryCount: wake?.retryCount || 0,
            content: wake?.content,
            chat: wake?.chat,
        };
    }
    // 1. 熔断器前置快速拦截（防止遇到 429 / 403 时多群并发重试撞击风控墙；若已配置 429 外部备用后端则无感放行）
    const cb = this.getCircuitStatus();
    if (cb.open && !this._canBypassCircuitViaExternal(cb)) {
        const waitSec = Math.max(1, Math.ceil(cb.remainingMs / 1000));
        const turnNum = (session.turnSeq = (session.turnSeq || 0) + 1);
        const cbTurnId = `t-cb-${turnNum}`;
        session.lastTurnId = cbTurnId;
        const msg = `Antigravity 熔断保护冷却中（剩余 ${waitSec}s）：${cb.reason}`;
        this._emitSessionEvent(session.sessionId, 'turn/start', { turn: turnNum, turnId: cbTurnId, [TURN_CLOCK]: job.clock });
        this._emitLive({
            type: 'turn_error',
            sessionId: session.sessionId,
            turnId: cbTurnId,
            model: session.model || this.defaultModel,
            effort: session.effort ?? this.defaultEffort,
            status: 'CIRCUIT_OPEN',
            durationSeconds: 0,
            error: msg,
        });
        this._emitSessionEvent(session.sessionId, 'turn/end', {
            turn: turnNum,
            turnId: cbTurnId,
            reason: { kind: 'error', message: msg, error: { message: msg } },
        });
        return;
    }
    // 2. 跨群全局并发信号量控制（仅首次进入时申请槽位，递归重试沿用当前已持有的槽位防死锁）
    if (!isRetryWithoutConversation) {
        const isBackground = job?.priority === 'background' || (Boolean(job?.silent) && !job.lookupContinuation);
        let cancelWaitFn = null;
        const waitTurnStub = {
            aborted: false,
            finished: false,
            cancelSlotWait() {
                this.aborted = true;
                cancelWaitFn?.();
            },
        };
        const recordCancelled = () => {
            if (job.clock)
                this.recordPerformance?.(job.clock, 'cancelled');
        };
        session.activeTurn = waitTurnStub;
        // A fresh LS session can already be under construction during debounce.
        // Keep its place in the session FIFO, but only compete for execution
        // capacity once it is ready. Backend selection and promotion stay below.
        const usingLs = this.backendMode === 'client-ls' || (this.backendMode === 'auto' && this._clientLsStatus?.connected);
        const standby = usingLs &&
            !this._hasCustomSpawn &&
            !session.conversationId &&
            !this._standbyClientLsCascades?.has(session.sessionId) &&
            this._standbyClientLsInFlight?.get(session.sessionId);
        if (standby) {
            if (job.clock)
                job.clock.standbyWaitAt = Date.now();
            const cancelled = new Promise((resolve) => {
                cancelWaitFn = resolve;
            });
            // On failed preparation the ordinary cold-start path still runs.
            await Promise.race([standby, cancelled]).catch((cause) => fallbackChannel.publish('v5.agy-client-turns:fallback:_runTurn.race', cause));
            cancelWaitFn = null;
            if (waitTurnStub.aborted) {
                waitTurnStub.finished = true;
                recordCancelled();
                return;
            }
        }
        if (job.clock) {
            job.clock.slotRequestedAt = Date.now();
            job.clock.dequeuedAt = job.clock.standbyWaitAt ?? job.clock.slotRequestedAt;
        }
        const cost = estimateSlotCost(session, job, isBackground);
        const trial = this.perf?.trialSessions;
        const inTrial = !trial || trial.includes(this._resolveSessionKey?.(session.sessionId) || session.sessionKey);
        const requestedAt = cost === 'unknown' ? null : Date.now();
        const granted = await this._acquireGlobalSlot((cancelFn) => {
            cancelWaitFn = cancelFn;
        }, {
            isBackground,
            priority: job.priority,
            cost: inTrial ? cost : 'unknown',
        });
        if (!granted) {
            waitTurnStub.finished = true;
            recordCancelled();
            return;
        }
        if (requestedAt !== null)
            loadMonitor.sample(cost + 'SlotWaitMs', Date.now() - requestedAt);
        const heavy = job.wakeTiming?.content === 'image';
        loadMonitor.change('slots', 1);
        if (heavy)
            loadMonitor.change('heavy', 1);
        try {
            if (job.clock)
                Object.assign(job.clock, { slotAt: Date.now(), active: this._globalRunningSlots });
            if (waitTurnStub.aborted) {
                recordCancelled();
                waitTurnStub.finished = true;
                return;
            }
            return await withGroupContext(this, session, job, (s, j) => this._runTurnWithSlot(s, j, false));
        }
        finally {
            loadMonitor.change('slots', -1);
            if (heavy)
                loadMonitor.change('heavy', -1);
            this._releaseGlobalSlot({ isBackground });
            if (job.clock) {
                job.clock.releasedAt = Date.now();
                job.clock.refreshStats?.();
            }
        }
    }
    return this._runTurnWithSlot(session, job, true);
}
