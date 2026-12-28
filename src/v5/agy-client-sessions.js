import { fallbackChannel } from '../runtime-error-telemetry.js';
import { spawn as nodeSpawn } from 'node:child_process';
import { archiveClientConversationQuietly, probeTranscriptLastPromptTokens, pruneRotatedArchiveQuietly } from '../client-ls-runner.js';
import { archiveAndPruneRotatedSession, isProtectedSessionConversation, normalizeRotatedArchiveIds, scheduleSessionRotatedArchivePrune, } from '../client-ls-maintenance.js';
import { executeAgyCliCompact, normalizePrivateCompactConfig } from '../agy/private-compact.js';
import { prewarmExternalChatEndpoint, isExternalChatBackendMode } from '../external-chat-backend.js';
import { createAsyncAtomicJsonWriter } from '../v2-hybrid-speedup.js';
import { normalizeContextGuardConfig, normalizeEffortValue, readJsonSafe, resolveEffectiveContextGuard } from '../agy/prompt-budget-and-preview.js';
export const LIVE_STATE_WRITERS = new Map();
let stateExitHookRegistered = false;
export function ensureStateExitHook() {
    if (stateExitHookRegistered)
        return;
    stateExitHookRegistered = true;
    process.once('exit', () => {
        for (const writer of LIVE_STATE_WRITERS.values()) {
            try {
                if (writer.isPending())
                    writer.flushSync();
            }
            catch (cause) {
                fallbackChannel.publish('agy-client:write:ensureStateExitHook.flushSync', cause);
            }
        }
    });
}
export function _loadState() {
    if (!this.stateFile)
        return;
    const priorWriter = LIVE_STATE_WRITERS.get(this.stateFile);
    if (priorWriter && priorWriter !== this._asyncStateWriter && priorWriter.isPending()) {
        try {
            priorWriter.flushSync();
        }
        catch (cause) {
            fallbackChannel.publish('agy-client:write:_loadState.flushSync', cause);
        }
    }
    const data = readJsonSafe(this.stateFile);
    if (!data || typeof data !== 'object' || !data.sessions || typeof data.sessions !== 'object')
        return;
    for (const [sessionId, rec] of Object.entries(data.sessions)) {
        if (!sessionId || !rec || typeof rec !== 'object')
            continue;
        const rawConvId = typeof rec.conversationId === 'string' && rec.conversationId ? rec.conversationId : null;
        const isEphemeralExtConv = Boolean(rawConvId && rawConvId.startsWith('ext-'));
        const convId = isEphemeralExtConv ? null : rawConvId;
        const recModel = typeof rec.model === 'string' && rec.model ? rec.model : this.defaultModel;
        const convModel = convId ? (typeof rec.conversationModel === 'string' && rec.conversationModel ? rec.conversationModel : recModel) : null;
        let restoredPromptTokens = isEphemeralExtConv ? 0 : Number.isFinite(Number(rec.lastPromptTokens)) ? Number(rec.lastPromptTokens) : 0;
        const compactedZero = Number(rec.lastPrivateCompactAt) > 0 && Number(rec.lastPromptTokens) === 0;
        if (convId && restoredPromptTokens <= 0 && !compactedZero && !this._hasCustomSpawn) {
            restoredPromptTokens = probeTranscriptLastPromptTokens(convId, this._homeDir);
        }
        this._sessions.set(sessionId, {
            sessionId,
            sessionKey: typeof rec.sessionKey === 'string' ? rec.sessionKey : '',
            workspaceId: String(rec.workspaceId || 'ws-default'),
            cwd: String(rec.cwd || this.workspaceDir),
            agentPreset: String(rec.agentPreset || 'qq-chat-v2'),
            conversationId: convId,
            conversationModel: convModel,
            lastBackend: typeof rec.lastBackend === 'string' ? rec.lastBackend : '',
            model: recModel,
            effort: normalizeEffortValue(rec.effort, this.defaultEffort),
            queue: [],
            running: false,
            activeTurn: null,
            currentTool: null,
            turnSeq: Number.isFinite(Number(rec.turnSeq)) ? Number(rec.turnSeq) : 0,
            convTurns: isEphemeralExtConv ? 0 : Number.isFinite(Number(rec.convTurns)) ? Number(rec.convTurns) : 0,
            lastPromptTokens: restoredPromptTokens,
            lastTurnEndedAt: Number.isFinite(Number(rec.lastTurnEndedAt)) ? Number(rec.lastTurnEndedAt) : 0,
            rotationCount: Number.isFinite(Number(rec.rotationCount)) ? Number(rec.rotationCount) : 0,
            privateCompactCount: Number(rec.privateCompactCount) || 0,
            lastPrivateCompactAt: Number(rec.lastPrivateCompactAt) || 0,
            privateCompactFailedAt: Number(rec.privateCompactFailedAt) || 0,
            lastRotationReason: typeof rec.lastRotationReason === 'string' ? rec.lastRotationReason : '',
            rotatedArchiveIds: normalizeRotatedArchiveIds(rec.rotatedArchiveIds),
            eventSeq: Number.isFinite(Number(rec.eventSeq)) ? Number(rec.eventSeq) : 0,
            createdAt: Number(rec.createdAt) || Date.now(),
            updatedAt: Number(rec.updatedAt) || Date.now(),
        });
    }
}
export function _buildStateSnapshot() {
    const sessions = {};
    for (const [sessionId, s] of this._sessions.entries()) {
        let resolvedKey = String(s.sessionKey || '').trim();
        if (!resolvedKey && typeof this.resolveKey === 'function') {
            try {
                resolvedKey = String(this.resolveKey(sessionId) || '').trim();
            }
            catch (cause) {
                fallbackChannel.publish('agy-client:fallback:_buildStateSnapshot.resolveKey', cause);
            }
        }
        sessions[sessionId] = {
            sessionKey: resolvedKey,
            conversationId: s.conversationId || null,
            conversationModel: s.conversationId ? s.conversationModel || null : null,
            lastBackend: s.lastBackend || '',
            model: s.model || this.defaultModel,
            effort: s.effort ?? this.defaultEffort,
            workspaceId: s.workspaceId || 'ws-default',
            cwd: s.cwd || this.workspaceDir,
            agentPreset: s.agentPreset || 'qq-chat-v2',
            turnSeq: s.turnSeq || 0,
            convTurns: s.convTurns || 0,
            lastPromptTokens: s.lastPromptTokens || 0,
            lastTurnEndedAt: s.lastTurnEndedAt || 0,
            rotationCount: s.rotationCount || 0,
            lastRotationReason: s.lastRotationReason || '',
            ...(s.privateCompactCount ? { privateCompactCount: s.privateCompactCount } : {}),
            ...(s.lastPrivateCompactAt ? { lastPrivateCompactAt: s.lastPrivateCompactAt } : {}),
            ...(s.privateCompactFailedAt ? { privateCompactFailedAt: s.privateCompactFailedAt } : {}),
            ...(s.rotatedArchiveIds?.length ? { rotatedArchiveIds: s.rotatedArchiveIds.slice(-50) } : {}),
            eventSeq: s.eventSeq || 0,
            createdAt: s.createdAt || Date.now(),
            updatedAt: s.updatedAt || Date.now(),
        };
    }
    return { version: 1, updatedAt: Date.now(), sessions };
}
export function _saveState({ sync = false } = {}) {
    if (!this.stateFile || !this._asyncStateWriter)
        return;
    if (sync) {
        this.flushStateSync();
        return;
    }
    this._asyncStateWriter.schedule(() => {
        this._stateFileSeeded = true;
        return this._buildStateSnapshot();
    });
}
export function flushStateSync() {
    if (!this.stateFile || !this._asyncStateWriter)
        return false;
    this._stateFileSeeded = true;
    return this._asyncStateWriter.flushSync(() => this._buildStateSnapshot());
}
export async function flushStateAsync() {
    if (!this.stateFile || !this._asyncStateWriter)
        return;
    await this._asyncStateWriter.flushAsync();
    this._stateFileSeeded = true;
}
export function _ensureSessionRecord(sessionId, overrides = {}) {
    const sid = String(sessionId || '').trim();
    if (!sid)
        throw new Error('sessionId is required');
    let session = this._sessions.get(sid);
    if (!session) {
        const now = Date.now();
        session = {
            sessionId: sid,
            workspaceId: String(overrides.workspaceId || 'ws-default'),
            cwd: String(overrides.cwd || this.workspaceDir),
            agentPreset: String(overrides.agentPreset || 'qq-chat-v2'),
            conversationId: null,
            conversationModel: null,
            model: String(overrides.model || this.defaultModel),
            effort: normalizeEffortValue(overrides.effort, this.defaultEffort),
            queue: [],
            running: false,
            activeTurn: null,
            currentTool: null,
            turnSeq: 0,
            convTurns: 0,
            lastPromptTokens: 0,
            lastTurnEndedAt: 0,
            rotationCount: 0,
            lastRotationReason: '',
            eventSeq: 0,
            createdAt: now,
            updatedAt: now,
        };
        this._sessions.set(sid, session);
        this._saveState();
    }
    else {
        let dirty = false;
        if (overrides.workspaceId && session.workspaceId !== overrides.workspaceId) {
            session.workspaceId = String(overrides.workspaceId);
            dirty = true;
        }
        if (overrides.cwd && session.cwd !== overrides.cwd) {
            session.cwd = String(overrides.cwd);
            dirty = true;
        }
        if (overrides.agentPreset && session.agentPreset !== overrides.agentPreset) {
            session.agentPreset = String(overrides.agentPreset);
            dirty = true;
        }
        if (dirty) {
            session.updatedAt = Date.now();
            this._saveState();
        }
    }
    return session;
}
// ── Base / Control ──────────────────────────────────────────────────────────
export function resolveBase() {
    return `agy-cli://${this.workspaceDir}`;
}
export function rebind(_nextBase) {
    return false;
}
export function setContextGuard(nextCfg) {
    const prevPrune = this.contextGuard?.pruneRotatedArchives === true;
    this.contextGuard = normalizeContextGuardConfig(nextCfg);
    if (this.contextGuard.pruneRotatedArchives === true && !this._hasCustomSpawn && (!prevPrune || nextCfg?.keepRotatedArchives !== undefined)) {
        for (const s of this._sessions.values())
            if (s.rotatedArchiveIds?.length)
                void this._scheduleRotatedArchivePrune(s);
    }
    return { ...this.contextGuard };
}
export function _scheduleRotatedArchivePrune(session) {
    if (this._hasCustomSpawn)
        return Promise.resolve();
    const isProtected = (cid) => isProtectedSessionConversation(cid, this._sessions, this._standbyClientLsCascades);
    return scheduleSessionRotatedArchivePrune({
        session,
        getContextGuard: () => this.contextGuard,
        isProtected,
        pruneFn: this._pruneRotatedArchive || pruneRotatedArchiveQuietly,
        fetchImpl: this._fetch,
        homeDir: this._homeDir,
        log: this.log,
        saveState: () => this._saveState(),
    });
}
export function getContextGuard() {
    return { ...this.contextGuard };
}
export function setInlineHostLookupHandler(fn) {
    this._onInlineHostLookup = typeof fn === 'function' ? fn : null;
}
export function setSqliteMemory(mem) {
    this.sqliteMemory = mem || null;
}
export function isExternalBackendActive() {
    if (isExternalChatBackendMode(this.backendMode))
        return true;
    const now = Date.now();
    if (this._quotaFallbackUntil && now < this._quotaFallbackUntil)
        return true;
    return false;
}
export function prewarmExternalConnection() {
    const provider = this.backendMode === 'gemini-api'
        ? 'gemini-api'
        : this.backendMode === 'openai-compat'
            ? 'openai-compat'
            : this.externalApi?.fallbackProvider === 'gemini-api'
                ? 'gemini-api'
                : 'openai-compat';
    return prewarmExternalChatEndpoint(this.externalApi, provider);
}
export function getSessionContextStats(sessionId) {
    const s = this._sessions.get(String(sessionId || ''));
    if (!s) {
        return {
            exists: false,
            conversationId: null,
            convTurns: 0,
            lastPromptTokens: 0,
            lastTurnEndedAt: 0,
            rotationCount: 0,
            lastRotationReason: '',
            running: false,
        };
    }
    let promptTokens = Number(s.lastPromptTokens) || 0;
    const compactedZero = Number(s.lastPrivateCompactAt) > 0 && promptTokens === 0;
    if (s.conversationId && !String(s.conversationId).startsWith('ext-') && promptTokens <= 0 && !compactedZero && !this._hasCustomSpawn) {
        promptTokens = probeTranscriptLastPromptTokens(s.conversationId, this._homeDir);
        if (promptTokens > 0)
            s.lastPromptTokens = promptTokens;
    }
    return {
        exists: true,
        conversationId: s.conversationId || null,
        convTurns: Number(s.convTurns) || 0,
        lastPromptTokens: promptTokens,
        lastTurnEndedAt: Number(s.lastTurnEndedAt) || 0,
        rotationCount: Number(s.rotationCount) || 0,
        lastRotationReason: s.lastRotationReason || '',
        running: Boolean(s.running),
    };
}
export function rotateSessionConversation(sessionId, reason = 'manual_compact') {
    const s = this._sessions.get(String(sessionId || ''));
    if (!s)
        return { rotated: false, reason: 'session_not_found' };
    if (s.running) {
        // turn/end 事件在 _runTurn.finally(session.running=false) 之前同步发出；
        // 挂起重置原因，待当前回合退出微任务后立即补执行，彻底消除无状态会话（如黑话提取）漏轮换雪球。
        s._pendingRotateReason = reason;
        return { rotated: false, queued: true, reason: 'session_busy_queued' };
    }
    s._pendingRotateReason = '';
    const oldConvId = s.conversationId || null;
    if (!oldConvId && !s.convTurns && !s.lastPromptTokens) {
        return { rotated: false, reason: 'already_clean' };
    }
    const prevTokens = Number(s.lastPromptTokens) || 0;
    const prevTurns = Number(s.convTurns) || 0;
    s.conversationId = null;
    s.conversationModel = null;
    s._standbyBootstrapPending = false;
    s._standbyCascadeConfig = null;
    s.convTurns = 0;
    s.lastCacheRatio = 0;
    s.coldInputStreak = 0;
    s.lastPromptTokens = 0;
    s.rotationCount = (Number(s.rotationCount) || 0) + 1;
    s.lastRotationReason = String(reason || 'manual_compact');
    s.updatedAt = Date.now();
    const sid = String(sessionId || '');
    this._closeWarmProcess(sid);
    let standbyPromoted = false;
    const turnModel = String(s.model || this.defaultModel).trim();
    const standby = this._standbyWarmPool.get(sid);
    if (standby) {
        const turnEffort = normalizeEffortValue(s.effort || this.defaultEffort, this.defaultEffort);
        const { configSig } = this._buildWarmConfigSig(sid, { turnModel, turnEffort });
        if (!standby.closed &&
            !standby.busy &&
            standby.child &&
            standby.child.exitCode === null &&
            standby.child.signalCode === null &&
            standby.configSig === configSig &&
            !standby.conversationId) {
            this._standbyWarmPool.delete(sid);
            while (this._warmPool.size >= this._effectiveMaxWarmProcesses()) {
                const oldestFree = [...this._warmPool.entries()].find(([, v]) => !v.busy);
                if (!oldestFree)
                    break;
                this._closeWarmProcess(oldestFree[0]);
            }
            this._warmPool.set(sid, standby);
            this._touchWarmIdleTimer(sid, standby);
            standbyPromoted = true;
        }
        else {
            this._closeStandbyWarmProcess(sid);
        }
    }
    const lsStandby = this._takeLsStandby(sid);
    if (lsStandby) {
        const freshEnough = Date.now() - (Number(lsStandby.createdAt) || 0) < 25 * 60_000;
        if (!standbyPromoted && lsStandby.cascadeId && freshEnough && (!lsStandby.requestedModel || lsStandby.requestedModel === turnModel)) {
            s.conversationId = lsStandby.cascadeId;
            s.conversationModel = turnModel;
            s._standbyBootstrapPending = true;
            s._standbyCascadeConfig = lsStandby.cascadeConfig || null;
            standbyPromoted = true;
        }
        else if (lsStandby.cascadeId && !this._hasCustomSpawn) {
            void archiveClientConversationQuietly(lsStandby.cascadeId, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
    }
    this._saveState();
    if (oldConvId) {
        if (String(oldConvId).startsWith('ext-')) {
            this._externalConvStore.delete(oldConvId);
        }
        else if (!this._hasCustomSpawn) {
            void archiveAndPruneRotatedSession({
                session: s,
                convId: oldConvId,
                archiveFn: this._archiveRotatedConversation || archiveClientConversationQuietly,
                pruneFn: this._pruneRotatedArchive || pruneRotatedArchiveQuietly,
                getContextGuard: () => this.contextGuard,
                isProtected: (cid) => isProtectedSessionConversation(cid, this._sessions, this._standbyClientLsCascades),
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
                log: this.log,
                saveState: () => this._saveState(),
            });
        }
    }
    return {
        rotated: true,
        oldConversationId: oldConvId,
        prevTokens,
        prevTurns,
        rotationCount: s.rotationCount,
        reason: s.lastRotationReason,
        standbyPromoted,
    };
}
export function willRotateOnNextTurn(sessionId, nowMs = Date.now()) {
    const s = this._sessions.get(String(sessionId || ''));
    const sessionKey = this._resolveSessionKey(sessionId) || s?.sessionKey || String(sessionId || '');
    const cg = resolveEffectiveContextGuard(this.contextGuard, sessionKey);
    if (!cg || !cg.enabled)
        return { willRotate: false, reason: '' };
    if (!s || s.running || !s.conversationId)
        return { willRotate: false, reason: '' };
    let promptTokens = Number(s.lastPromptTokens) || 0;
    const compactedZero = Number(s.lastPrivateCompactAt) > 0 && promptTokens === 0;
    if (promptTokens <= 0 && !compactedZero && !String(s.conversationId).startsWith('ext-') && !this._hasCustomSpawn) {
        promptTokens = probeTranscriptLastPromptTokens(s.conversationId, this._homeDir);
        if (promptTokens > 0)
            s.lastPromptTokens = promptTokens;
    }
    const turns = Number(s.convTurns) || 0;
    const lastEnd = Number(s.lastTurnEndedAt) || Number(s.updatedAt) || 0;
    const idleMin = lastEnd > 0 ? Math.max(0, (nowMs - lastEnd) / 60_000) : 0;
    const scopeTag = cg.isPrivateOverride ? '私聊长会话' : '上下文';
    if (cg.maxContextTokens > 0 && promptTokens >= cg.maxContextTokens) {
        return {
            willRotate: true,
            reason: `${scopeTag}达 ${(promptTokens / 1000).toFixed(1)}k ≥ 上限 ${(cg.maxContextTokens / 1000).toFixed(0)}k`,
        };
    }
    // Recent cache hit ratio is a hint only. Never postpone a hard token cap or an idle reset.
    const warmGroup = cg.warmGroupGrace &&
        idleMin >= 0 &&
        idleMin < 10 &&
        s.lastCacheRatio >= 0.75 &&
        turns < cg.maxTurnsPerConv + 10 &&
        /^(?:qq:)?group:\d+$/.test(sessionKey);
    if (!warmGroup && cg.maxTurnsPerConv > 0 && turns >= cg.maxTurnsPerConv) {
        return {
            willRotate: true,
            reason: `${cg.isPrivateOverride ? '私聊长会话' : '连续对话'}达 ${turns} 轮 ≥ 上限 ${cg.maxTurnsPerConv} 轮`,
        };
    }
    if (cg.coldGroupRotation &&
        cg.idleResetMinutes > 0 &&
        idleMin >= 5 &&
        idleMin < cg.idleResetMinutes &&
        s.lastTurnEndedAt > 0 &&
        s.coldInputStreak >= 2 &&
        s.coldConversation === s.conversationId &&
        promptTokens >= Math.max(50000, cg.idleMinTokens) &&
        /^(?:qq:)?group:\d+$/.test(sessionKey)) {
        return { willRotate: true, reason: '群聊连续两轮大上下文零命中，空闲后换新' };
    }
    if (cg.idleResetMinutes > 0 && idleMin >= cg.idleResetMinutes && promptTokens >= cg.idleMinTokens) {
        return {
            willRotate: true,
            reason: `空闲 ${Math.round(idleMin)} 分钟防缓存过期全价重算 (${(promptTokens / 1000).toFixed(1)}k)`,
        };
    }
    return { willRotate: false, reason: '' };
}
export function checkAndRotateIfNeeded(sessionId, nowMs = Date.now()) {
    const verdict = this.willRotateOnNextTurn(sessionId, nowMs);
    if (!verdict.willRotate)
        return { rotated: false };
    return this.rotateSessionConversation(sessionId, verdict.reason);
}
export async function compactSessionInPlace(sessionId, { compactCfg = {}, spawnImpl } = {}) {
    const sid = String(sessionId || '');
    const s = this._sessions.get(sid);
    if (!s || !s.conversationId)
        return { ok: false, reason: 'no_conversation' };
    if (s.running || (Array.isArray(s.queue) && s.queue.length > 0))
        return { ok: false, reason: 'session_busy' };
    const cfg = normalizePrivateCompactConfig(compactCfg);
    const warm = this._warmPool.get(sid);
    if (warm?.child) {
        const child = warm.child;
        this._closeWarmProcess(sid);
        if (child.exitCode === null && child.signalCode === null) {
            const exited = await new Promise((resolve) => {
                const t = setTimeout(() => resolve(false), 5000);
                child.once('exit', () => {
                    clearTimeout(t);
                    resolve(true);
                });
            });
            if (!exited)
                return { ok: false, reason: 'warm_exit_timeout' };
        }
    }
    const res = await executeAgyCliCompact({
        binaryPath: this.binaryPath,
        dataDir: this.dataDir,
        workspaceDir: s.cwd || this.workspaceDir,
        botAgyHome: this.botAgyHome,
        model: String(s.model || this.defaultModel).trim(),
        effort: String(s.effort || this.defaultEffort).trim(),
        conversationId: s.conversationId,
        timeoutSec: cfg.compactTimeoutSec,
        ...(spawnImpl ? { spawnImpl } : {}),
    });
    if (res.ok) {
        s.privateCompactCount = (Number(s.privateCompactCount) || 0) + 1;
        s.lastPrivateCompactAt = Date.now();
        s.privateCompactFailedAt = 0;
        s.lastPromptTokens = 0;
        s.updatedAt = Date.now();
        this._saveState({ sync: true });
        return { ok: true, count: s.privateCompactCount, conversationId: s.conversationId };
    }
    s.privateCompactFailedAt = Date.now();
    this._saveState();
    return { ok: false, error: res.error || 'compact_failed' };
}
export async function respond(_message, _signal) {
    return this._ok({ acknowledged: true });
}
export async function stopSessionWork(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) {
        throw new Error('sessionId is required');
    }
    const session = this._sessions.get(sessionId);
    if (!session)
        return { removed: 0, stopped: false };
    // Invalidate the preparation ticket before a late completion can repopulate
    // a cancelled or recreated session. A started standby is already archived.
    this._standbyClientLsInFlight.delete(sessionId);
    const removed = session.queue.length;
    session.queue.length = 0;
    let stopped = removed > 0;
    const active = session.activeTurn;
    if (active && !active.finished) {
        active.aborted = true;
        stopped = true;
        if (typeof active.cancelSlotWait === 'function') {
            active.cancelSlotWait();
        }
        this._closeWarmProcess(sessionId, { forceKill: true });
        this._closeStandbyWarmProcess(sessionId, { forceKill: true });
        this._killProcess(active.child);
        if (typeof active.cancelClientLs === 'function') {
            void active.cancelClientLs().catch((cause) => fallbackChannel.publish('v5.agy-client-sessions:cleanup:stopSessionWork.cancelClientLs', cause));
        }
        if (active.donePromise) {
            let stopTimer = null;
            try {
                await Promise.race([
                    active.donePromise,
                    new Promise((resolve) => {
                        stopTimer = setTimeout(resolve, 3500);
                        stopTimer.unref?.();
                    }),
                ]);
            }
            catch (cause) {
                // ignore
                fallbackChannel.publish('agy-client:fallback:stopSessionWork.race', cause);
            }
            finally {
                if (stopTimer)
                    clearTimeout(stopTimer);
            }
        }
    }
    else {
        this._closeWarmProcess(sessionId);
        this._closeStandbyWarmProcess(sessionId);
    }
    session.updatedAt = Date.now();
    return { removed, stopped };
}
export function _killProcess(child, { force = false } = {}) {
    if (!child || child.exitCode !== null || child.signalCode !== null)
        return;
    if (force || child._hakimiSigtermSent) {
        try {
            child.kill('SIGKILL');
        }
        catch (cause) {
            // ignore
            fallbackChannel.publish('agy-client:cleanup:_killProcess.kill', cause);
        }
        return;
    }
    child._hakimiSigtermSent = true;
    try {
        child.kill('SIGTERM');
    }
    catch (cause) {
        // ignore
        fallbackChannel.publish('agy-client:cleanup:_killProcess.kill', cause);
    }
    const timer = setTimeout(() => {
        try {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill('SIGKILL');
            }
        }
        catch (cause) {
            // ignore
            fallbackChannel.publish('agy-client:cleanup:_killProcess.kill', cause);
        }
    }, 1500);
    timer.unref?.();
}
