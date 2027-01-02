import { CodexChatEngine } from './codex-chat.js';
import { CODEX_MODE, codexConfig, selectCodexModel } from './codex-app-server.js';
import * as sessionsOps from './v5/agy-client-sessions.js';
import * as modelsOps from './v5/agy-client-models.js';
import * as slotsOps from './v5/agy-client-slots.js';
import * as warmOps from './v5/agy-client-warm.js';
import * as turnsOps from './v5/agy-client-turns.js';
import { resolveDefaultBotAgyHome, resolveEffectiveBotAgyHome, validateSafeBotAgyHomePath } from './v5/agy-home-paths.js';
import { createAgyRpcFacades, dispatchAgyUnaryRpc } from './agy/unary-rpc-router.js';
import { executeCliTurnWithSlot, executeAgyCliPrintTurn } from './agy/cli-turn-executor.js';
import { executeClientLsTurnMethod, executeExternalApiTurnMethod } from './agy/client-ls-and-external-turns.js';
import { performanceOptions } from './turn-performance.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn as nodeSpawn, execFile as nodeExecFile } from 'node:child_process';
import { proxyAwareFetch } from './system-proxy.js';
import { archiveClientConversationQuietly } from './client-ls-runner.js';
import { ExternalConversationStore, normalizeExternalApiConfig } from './external-chat-backend.js';
import { createAsyncAtomicJsonWriter } from './v5/atomic-json-writer.js';
import { AGY_ACCEPTED_EFFORT_OPTIONS, AGY_BACKEND_MODES, BRIDGE_BACKEND_MODES, AGY_EFFORT_OPTIONS, DEFAULT_AGY_MODEL, DEFAULT_CONTEXT_GUARD, FALLBACK_AGY_MODELS, MAX_CLIENT_LS_PROMPT_CHARS, atomicWriteJson, classifyAgyModelGroup, classifyUpstreamError, finishInputSample, fitPromptWithinBudget, mapWakeReasonToPreviewTag, normalizeAgyToolName, normalizeAgyUsage, normalizeContextGuardConfig, normalizeEffortValue, noteFirstInput, parseAgyModelsOutput, pickBestAvailableAgyModel, resolveAgyBinary, resolveEffectiveContextGuard, resolvePinnedAgyBinary, summarizePromptForLivePreview, validateSafeAgyBinaryPath, } from './agy/prompt-budget-and-preview.js';
import { buildAgyCliEnv, buildIsolatedAgyLoginCommand, buildWindowsDetachedLoginSpawnSpec } from './v5/agy-home-runtime.js';
import { inspectBotAgyHomeCredentials, syncBotAgyHomeCredentials } from './agy/bot-home-isolation.js';
export { normalizeMaxConcurrentTurns } from './v5/agy-client-slots.js';
export { executeAgyCliPrintTurn };
export { AGY_ACCEPTED_EFFORT_OPTIONS, AGY_BACKEND_MODES, BRIDGE_BACKEND_MODES, AGY_EFFORT_OPTIONS, DEFAULT_AGY_MODEL, DEFAULT_CONTEXT_GUARD, FALLBACK_AGY_MODELS, MAX_CLIENT_LS_PROMPT_CHARS, buildAgyCliEnv, buildIsolatedAgyLoginCommand, buildWindowsDetachedLoginSpawnSpec, classifyAgyModelGroup, classifyUpstreamError, finishInputSample, fitPromptWithinBudget, inspectBotAgyHomeCredentials, mapWakeReasonToPreviewTag, normalizeAgyToolName, normalizeAgyUsage, normalizeContextGuardConfig, noteFirstInput, parseAgyModelsOutput, pickBestAvailableAgyModel, resolveAgyBinary, resolveDefaultBotAgyHome, resolveEffectiveBotAgyHome, resolveEffectiveContextGuard, resolvePinnedAgyBinary, summarizePromptForLivePreview, syncBotAgyHomeCredentials, validateSafeAgyBinaryPath, validateSafeBotAgyHomePath, };
export class AgyApiClient {
    _quotaFallbackUntil = 0;
    _modelsProbed = false;
    _reserveUntil = 0;
    _burstPausedUntil = 0;
    perf;
    recordPerformance;
    contextGuard;
    externalApi;
    _externalConvStore;
    _onInlineHostLookup;
    sqliteMemory;
    log;
    resolveKey;
    resolveSessionToken;
    resolveMcpProfile;
    _spawn;
    _execFile;
    _fetch;
    _asyncStateWriter;
    _clientLsStatus;
    firstOutputStallTimeoutMs;
    backendMode;
    stateFile;
    dataDir;
    botAgyHome;
    binaryPath;
    workspaceDir;
    defaultModel;
    defaultEffort;
    _homeDir;
    _circuitReason;
    _circuitKind;
    _modelsSource;
    toolStallTimeoutMs;
    toolStallSlowTimeoutMs;
    turnTimeoutMs;
    maxThinkingMs;
    maxThinkingChars;
    maxWarmProcesses;
    disableStandbyAtOrBelow;
    warmIdleTtlMs;
    maxConcurrentTurns;
    rateLimitCooldownMs;
    fatalAuthCooldownMs;
    _globalRunningSlots;
    _backgroundRunningSlots;
    _circuitUntil;
    _maxLiveHistory;
    _modelsCacheTtlMs;
    _rpcSeq;
    _liveSeq;
    _modelsFetchedAt;
    _hasCustomExecFile;
    _hasCustomSpawn;
    warmPoolEnabled;
    warmPoolFollowConcurrency;
    _stateFileSeeded;
    constructor({ backendMode = 'auto', codex, codexChat, performance, recordPerformance, binaryPath = '', dataDir = '', botAgyHome = '', workspaceDir = process.cwd(), stateFile = '', defaultModel = DEFAULT_AGY_MODEL, defaultEffort = 'low', turnTimeoutMs = 600000, maxThinkingMs = 75_000, maxThinkingChars = 5500, firstOutputStallTimeoutMs = undefined, toolStallTimeoutMs = 150_000, toolStallSlowTimeoutMs = 300_000, contextGuard = undefined, externalApi = undefined, maxConcurrentTurns = 2, warmPoolEnabled = undefined, maxWarmProcesses = 4, warmPool = null, warmIdleTtlMs = 2 * 60 * 60 * 1000, rateLimitCooldownMs = 45 * 1000, fatalAuthCooldownMs = 180 * 1000, log = () => { }, resolveKey = () => '', resolveSessionToken = () => '', resolveMcpProfile = () => '', onInlineHostLookup = null, sqliteMemory = null, spawnImpl = nodeSpawn, execFileImpl = nodeExecFile, fetchImpl = proxyAwareFetch, homeDir = os.homedir(), maxLiveHistory = 500, modelsCacheTtlMs = 5 * 60 * 1000, } = {}) {
        this.perf = performanceOptions(performance);
        this.recordPerformance = recordPerformance;
        this.backendMode = BRIDGE_BACKEND_MODES.includes(String(backendMode || '').trim()) ? String(backendMode).trim() : 'auto';
        this.stateFile = stateFile ? path.resolve(String(stateFile)) : '';
        this.dataDir = String(dataDir || '').trim()
            ? path.resolve(String(dataDir).trim())
            : this.stateFile
                ? path.dirname(path.dirname(this.stateFile))
                : '';
        this.botAgyHome = String(botAgyHome || process.env.BOT_AGY_HOME || '').trim();
        this.binaryPath = resolveAgyBinary(binaryPath, { dataDir: this.dataDir });
        this.workspaceDir = path.resolve(String(workspaceDir || process.cwd()));
        this.defaultModel = String(defaultModel || DEFAULT_AGY_MODEL).trim();
        this.defaultEffort = normalizeEffortValue(defaultEffort, 'low');
        this.firstOutputStallTimeoutMs = firstOutputStallTimeoutMs;
        this.toolStallTimeoutMs = toolStallTimeoutMs;
        this.toolStallSlowTimeoutMs = toolStallSlowTimeoutMs;
        this.turnTimeoutMs = Number.isFinite(Number(turnTimeoutMs)) && Number(turnTimeoutMs) > 0 ? Number(turnTimeoutMs) : 600000;
        this.maxThinkingMs = Number.isFinite(Number(maxThinkingMs)) && Number(maxThinkingMs) >= 0 ? Math.round(Number(maxThinkingMs)) : 75_000;
        this.maxThinkingChars = Number.isFinite(Number(maxThinkingChars)) && Number(maxThinkingChars) >= 0 ? Math.round(Number(maxThinkingChars)) : 5500;
        this.contextGuard = normalizeContextGuardConfig(contextGuard);
        this.externalApi = normalizeExternalApiConfig(externalApi);
        this._externalConvStore = new ExternalConversationStore();
        this._quotaSnapshot = {
            ok: false,
            remainingFraction: null,
            remainingPercent: null,
            source: '',
            resetTime: '',
            model: '',
            family: '',
            checkedAt: 0,
        };
        this._quotaSnapshotsByFamily = new Map();
        this._quotaProbePromisesByFamily = new Map();
        this._quotaThresholdActiveByFamily = new Map();
        this._quotaProbePromise = null;
        this.log = typeof log === 'function' ? log : () => { };
        this.resolveKey = typeof resolveKey === 'function' ? resolveKey : () => '';
        this.resolveSessionToken = typeof resolveSessionToken === 'function' ? resolveSessionToken : () => '';
        this.resolveMcpProfile = typeof resolveMcpProfile === 'function' ? resolveMcpProfile : () => '';
        this._onInlineHostLookup = typeof onInlineHostLookup === 'function' ? onInlineHostLookup : null;
        this.sqliteMemory = sqliteMemory || null;
        this._spawn = spawnImpl;
        this._execFile = execFileImpl;
        this._fetch = fetchImpl;
        this._homeDir = homeDir;
        this._hasCustomSpawn = spawnImpl !== nodeSpawn;
        this._hasCustomExecFile = execFileImpl !== nodeExecFile;
        this.warmPoolEnabled = warmPoolEnabled !== undefined ? Boolean(warmPoolEnabled) : !this._hasCustomSpawn;
        this.maxWarmProcesses = Math.max(1, Math.min(12, Math.round(Number(maxWarmProcesses) || 4)));
        this.warmPoolFollowConcurrency = warmPool?.followConcurrency !== false;
        this.disableStandbyAtOrBelow = Number.isFinite(Number(warmPool?.disableStandbyAtOrBelow)) ? Number(warmPool.disableStandbyAtOrBelow) : 1;
        this.warmIdleTtlMs = Math.max(10_000, Number(warmIdleTtlMs) || 2 * 60 * 60_000);
        this.codex = codexConfig(codex);
        this.codexSelections = new WeakMap();
        this.codexChat = codexChat || new CodexChatEngine({
            dataDir: this.dataDir, maxThreads: this.maxWarmProcesses, idleMs: this.warmIdleTtlMs,
        });
        this.maxConcurrentTurns = slotsOps.normalizeMaxConcurrentTurns(maxConcurrentTurns, 2);
        this.rateLimitCooldownMs = Math.max(1000, Number(rateLimitCooldownMs) || 45_000);
        this.fatalAuthCooldownMs = Math.max(5000, Number(fatalAuthCooldownMs) || 180_000);
        this._warmPool = new Map(); // sessionId -> WarmProcEntry
        this._standbyWarmPool = new Map(); // sessionId -> Standby WarmProcEntry (Turn-16 pre-warmed)
        this._standbyClientLsCascades = new Map(); // sessionId -> { cascadeId, model, cascadeConfig, createdAt }
        this._standbyClientLsInFlight = new Map(); // sessionId -> Promise
        this._globalRunningSlots = 0;
        this._backgroundRunningSlots = 0;
        this._globalSlotWaiters = [];
        this._circuitUntil = 0;
        this._circuitReason = '';
        this._circuitKind = '';
        this._clientLsStatus = { connected: false, address: '', lsVersion: '', checkedAt: 0 };
        this._maxLiveHistory = Math.max(50, Number(maxLiveHistory) || 500);
        this._modelsCacheTtlMs = Math.max(1000, Number(modelsCacheTtlMs) || 300000);
        this._rpcSeq = 0;
        this._liveSeq = 0;
        this._liveHistory = [];
        this._liveListeners = new Set();
        this._muxConsumers = new Set();
        this._desiredFollows = new Set();
        this._workspacesById = new Map();
        this._workspacesByPath = new Map();
        this._sessions = new Map();
        this._settings = new Map();
        this._modelsCache = null;
        this._modelsFetchedAt = 0;
        this._modelsSource = 'fallback';
        this._modelsInFlight = null;
        this._stateFileSeeded = Boolean(this.stateFile && fs.existsSync(this.stateFile));
        this._asyncStateWriter = this.stateFile
            ? createAsyncAtomicJsonWriter(this.stateFile, {
                debounceMs: 80,
                syncWriteFn: (target, data) => atomicWriteJson(target, data),
                log: this.log,
            })
            : null;
        this._loadState();
        if (this.stateFile && this._asyncStateWriter) {
            sessionsOps.ensureStateExitHook();
            sessionsOps.LIVE_STATE_WRITERS.set(this.stateFile, this._asyncStateWriter);
        }
    }
    _effectiveMaxWarmProcesses() {
        if (this.warmPoolFollowConcurrency && this.maxConcurrentTurns > 0) {
            return Math.max(1, Math.min(this.maxWarmProcesses, this.maxConcurrentTurns));
        }
        return this.maxWarmProcesses;
    }
    async releaseIdleWarmForPrintTurn(timeoutMs = 2500) {
        const cap = this._effectiveMaxWarmProcesses();
        if (this._warmPool.size < cap)
            return 0;
        const oldestFree = [...this._warmPool.entries()].find(([, v]) => !v.busy);
        if (!oldestFree)
            return 0;
        const [sid, entry] = oldestFree;
        const child = entry?.child;
        this._closeWarmProcess(sid);
        if (child && child.exitCode === null && child.signalCode === null) {
            await new Promise((resolve) => {
                const t = setTimeout(resolve, Math.max(200, Number(timeoutMs) || 2500));
                child.once('exit', () => {
                    clearTimeout(t);
                    resolve();
                });
            });
        }
        return 1;
    }
    _nextRpcId() {
        this._rpcSeq += 1;
        return `agy-rpc-${this._rpcSeq}`;
    }
    _ok(value) {
        return { rpcId: this._nextRpcId(), result: { ok: true, value } };
    }
    _err(code, message) {
        return { rpcId: this._nextRpcId(), result: { ok: false, error: { code: String(code), message: String(message) } } };
    }
    _binaryExists() {
        if (!this.binaryPath)
            return false;
        try {
            return fs.statSync(this.binaryPath, { throwIfNoEntry: false })?.isFile() === true;
        }
        catch {
            return false;
        }
    }
    _resolveSessionKey(sessionId) {
        if (!sessionId)
            return '';
        try {
            return String(this.resolveKey(sessionId) || '');
        }
        catch {
            return '';
        }
    }
    _resolveSessionToken(sessionId) {
        if (!sessionId)
            return '';
        try {
            return String(this.resolveSessionToken(sessionId) || '').trim();
        }
        catch {
            return '';
        }
    }
    _resolveMcpProfile(sessionId) {
        if (!sessionId)
            return '';
        try {
            return String(this.resolveMcpProfile(sessionId) || '')
                .trim()
                .toLowerCase();
        }
        catch {
            return '';
        }
    }
    preparePromptTokens(sessionId) {
        return sessionsOps.preparePromptTokens(this, sessionId);
    }
    _loadState() {
        return sessionsOps._loadState.call(this);
    }
    _buildStateSnapshot() {
        return sessionsOps._buildStateSnapshot.call(this);
    }
    _saveState(options = undefined) {
        return sessionsOps._saveState.call(this, options);
    }
    flushStateSync() {
        return sessionsOps.flushStateSync.call(this);
    }
    flushStateAsync() {
        return sessionsOps.flushStateAsync.call(this);
    }
    _ensureSessionRecord(sessionId, overrides = undefined) {
        return sessionsOps._ensureSessionRecord.call(this, sessionId, overrides);
    }
    // ── Base / Control ──────────────────────────────────────────────────────────
    resolveBase() {
        return sessionsOps.resolveBase.call(this);
    }
    rebind(_nextBase) {
        return sessionsOps.rebind.call(this, _nextBase);
    }
    setContextGuard(nextCfg) {
        return sessionsOps.setContextGuard.call(this, nextCfg);
    }
    _scheduleRotatedArchivePrune(session) {
        return sessionsOps._scheduleRotatedArchivePrune.call(this, session);
    }
    getContextGuard() {
        return sessionsOps.getContextGuard.call(this);
    }
    setInlineHostLookupHandler(fn) {
        return sessionsOps.setInlineHostLookupHandler.call(this, fn);
    }
    setSqliteMemory(mem) {
        return sessionsOps.setSqliteMemory.call(this, mem);
    }
    isExternalBackendActive() {
        return sessionsOps.isExternalBackendActive.call(this);
    }
    prewarmExternalConnection() {
        return sessionsOps.prewarmExternalConnection.call(this);
    }
    getSessionContextStats(sessionId) {
        return sessionsOps.getSessionContextStats.call(this, sessionId);
    }
    rotateSessionConversation(sessionId, reason = undefined) {
        return sessionsOps.rotateSessionConversation.call(this, sessionId, reason);
    }
    willRotateOnNextTurn(sessionId, nowMs = undefined) {
        return sessionsOps.willRotateOnNextTurn.call(this, sessionId, nowMs);
    }
    checkAndRotateIfNeeded(sessionId, nowMs = undefined) {
        return sessionsOps.checkAndRotateIfNeeded.call(this, sessionId, nowMs);
    }
    compactSessionInPlace(sessionId, options = undefined) {
        return sessionsOps.compactSessionInPlace.call(this, sessionId, options);
    }
    respond(_message, _signal) {
        return sessionsOps.respond.call(this, _message, _signal);
    }
    stopSessionWork(sessionId) {
        return sessionsOps.stopSessionWork.call(this, sessionId);
    }
    _killProcess(child, options = undefined) {
        return sessionsOps._killProcess.call(this, child, options);
    }
    // ── Model Discovery & Switching ─────────────────────────────────────────────
    fetchAvailableModels(options = undefined) {
        return modelsOps.fetchAvailableModels.call(this, options);
    }
    setDefaultModel(options = undefined) {
        return modelsOps.setDefaultModel.call(this, options);
    }
    // ── Live Viewer API ─────────────────────────────────────────────────────────
    subscribeLive(fn) {
        return modelsOps.subscribeLive.call(this, fn);
    }
    getLiveHistory(options = undefined) {
        return modelsOps.getLiveHistory.call(this, options);
    }
    codexSelection(key, session) {
        const selected = this.codexSelections.get(session);
        if (selected) return { ...selected };
        const overrides = this.codex.sessionModelOverrides;
        const canonical = /^(?:group|private):/.test(key) ? 'qq:' + key : key;
        const legacy = canonical?.startsWith('qq:') ? overrides[canonical.slice(3)] : null;
        const { model, effort } = overrides[canonical] || legacy || this.codex;
        return { model, effort };
    }
    codexBinding(sessionId) {
        const sessionKey = this._resolveSessionKey(sessionId);
        return {
            sessionId, sessionKey, ...this.codexSelection(sessionKey, this._sessions.get(sessionId)),
            boundToken: this._resolveSessionToken(sessionId), profile: this._resolveMcpProfile(sessionId),
            workspaceDir: this.workspaceDir, dataDir: this.dataDir,
        };
    }
    setCodexConfig(next) {
        this.codex = codexConfig(next);
        this.codexSelections = new WeakMap();
        if (this.backendMode !== CODEX_MODE) return;
        for (const s of this._sessions.values()) {
            if (s.lastBackend === CODEX_MODE && s.conversationModel &&
                s.conversationModel !== this.codexSelection(this._resolveSessionKey(s.sessionId)).model) {
                this.rotateSessionConversation(s.sessionId, '切换 Codex 模型');
            }
        }
    }
    async probeCodex(settings = null, { force = true, applyDefaults = true } = {}) {
        const config = this.codex;
        const last = this.codexChat.status;
        const status = !force && last.ready && last.isolated && Date.now() - last.checkedAt < this._modelsCacheTtlMs
            ? last : await this.codexChat.probe(settings);
        if (applyDefaults && this.backendMode === CODEX_MODE && this.codex === config && (!config.model || !config.effort)) {
            Object.assign(config, selectCodexModel(status, config));
        }
        return status;
    }
    async ensureCodexReady() {
        const last = this.codexChat.status;
        if (!last.ready && last.checkedAt && Date.now() - last.checkedAt < 30000) return;
        await this.probeCodex(this.codex, { force: false });
    }
    prewarmCodex() {
        return this.codexChat.connect(this.codex).then(() => {
            this.codexChat.reap();
            return { prewarmed: true };
        }).catch(() => ({ prewarmed: false }));
    }
    setBackendMode(mode) {
        return modelsOps.setBackendMode.call(this, mode);
    }
    setExternalApiConfig(patch = undefined, options = undefined) {
        return modelsOps.setExternalApiConfig.call(this, patch, options);
    }
    getExternalApiConfig(options = undefined) {
        return modelsOps.getExternalApiConfig.call(this, options);
    }
    getFallbackExternalBackend() {
        return modelsOps.getFallbackExternalBackend.call(this);
    }
    getQuotaThresholdPercent() {
        return modelsOps.getQuotaThresholdPercent.call(this);
    }
    _getQuotaSnapshotForModel(model = undefined) {
        return modelsOps._getQuotaSnapshotForModel.call(this, model);
    }
    _storeQuotaSnapshot(family, snap) {
        return modelsOps._storeQuotaSnapshot.call(this, family, snap);
    }
    _isQuotaThresholdTriggered(snapshot = undefined, model = undefined) {
        return modelsOps._isQuotaThresholdTriggered.call(this, snapshot, model);
    }
    refreshQuotaFallbackState(options = undefined) {
        return modelsOps.refreshQuotaFallbackState.call(this, options);
    }
    setBotAgyHome(nextHome = undefined) {
        return modelsOps.setBotAgyHome.call(this, nextHome);
    }
    refreshClientLsStatus(options = undefined) {
        return modelsOps.refreshClientLsStatus.call(this, options);
    }
    _canBypassCircuitViaExternal(cbStatus = undefined) {
        return modelsOps._canBypassCircuitViaExternal.call(this, cbStatus);
    }
    _reviewBackendSlots() {
        return modelsOps._reviewBackendSlots.call(this);
    }
    _selectTurnBackend(model = undefined) {
        return modelsOps._selectTurnBackend.call(this, model);
    }
    // 调度热路径只查内存，不探测端口或 CLI；auto 在实际投递时仍可能回退，不能提前认定。
    isIdleFixedBackendSession(sessionId) {
        return modelsOps.isIdleFixedBackendSession.call(this, sessionId);
    }
    // Status polls must not synchronously stat a potentially remote executable.
    async getLiveStatusAsync() {
        const file = this.binaryPath;
        const available = file ? await fs.promises.stat(file).then(s => s.isFile(), () => false) : false;
        return slotsOps.getLiveStatus.call(this, available && this.binaryPath === file);
    }
    getLiveStatus() {
        return slotsOps.getLiveStatus.call(this);
    }
    // ── 跨会话全局并发信号量 + 429/403 上游熔断器 + stream-json 常驻热进程池 ─────────
    getCircuitStatus(nowMs = undefined) {
        return slotsOps.getCircuitStatus.call(this, nowMs);
    }
    resetCircuitBreaker() {
        return slotsOps.resetCircuitBreaker.call(this);
    }
    _tripCircuitIfMatched(errText) {
        return slotsOps._tripCircuitIfMatched.call(this, errText);
    }
    _tripQuotaFallbackCircuit(errText) {
        return slotsOps._tripQuotaFallbackCircuit.call(this, errText);
    }
    _canSeamlessFallbackToExternal(errText, options = undefined) {
        return slotsOps._canSeamlessFallbackToExternal.call(this, errText, options);
    }
    _adaptiveSlotsEnabled() {
        return slotsOps._adaptiveSlotsEnabled.call(this);
    }
    _scheduleSlotReview() {
        return slotsOps._scheduleSlotReview.call(this);
    }
    _maxBackgroundSlots() {
        return slotsOps._maxBackgroundSlots.call(this);
    }
    _effectiveTotalSlotCap(isBackground = undefined) {
        return slotsOps._effectiveTotalSlotCap.call(this, isBackground);
    }
    _canGrantSlot(isBackground = undefined) {
        return slotsOps._canGrantSlot.call(this, isBackground);
    }
    _pickNextEligibleWaiter() {
        return slotsOps._pickNextEligibleWaiter.call(this);
    }
    _acquireGlobalSlot(onCancelHook, options = undefined) {
        return slotsOps._acquireGlobalSlot.call(this, onCancelHook, options);
    }
    _releaseGlobalSlot(options = undefined) {
        return slotsOps._releaseGlobalSlot.call(this, options);
    }
    _drainEligibleSlotWaiters() {
        return slotsOps._drainEligibleSlotWaiters.call(this);
    }
    /**
     * 运行时热更新全局并发上限（0=无限制，1~16=限量），放宽时立即按优先级唤醒排队中的会话。
     */
    setMaxConcurrentTurns(nextVal) {
        return slotsOps.setMaxConcurrentTurns.call(this, nextVal);
    }
    _disposeWarmEntry(entry, options = undefined) {
        return slotsOps._disposeWarmEntry.call(this, entry, options);
    }
    _closeWarmProcess(sessionId, options = undefined) {
        return slotsOps._closeWarmProcess.call(this, sessionId, options);
    }
    _takeLsStandby(sid) {
        return slotsOps._takeLsStandby.call(this, sid);
    }
    _storeLsStandby(sid, created) {
        return slotsOps._storeLsStandby.call(this, sid, created);
    }
    _closeLsStandby(sid) {
        return slotsOps._closeLsStandby.call(this, sid);
    }
    _closeStandbyWarmProcess(sessionId, options = undefined) {
        return slotsOps._closeStandbyWarmProcess.call(this, sessionId, options);
    }
    closeAllWarmProcesses() {
        return slotsOps.closeAllWarmProcesses.call(this);
    }
    _touchWarmIdleTimer(sessionId, entry) {
        return slotsOps._touchWarmIdleTimer.call(this, sessionId, entry);
    }
    _touchStandbyIdleTimer(sessionId, entry) {
        return slotsOps._touchStandbyIdleTimer.call(this, sessionId, entry);
    }
    _buildWarmConfigSig(sessionId, { turnModel, turnEffort }) {
        const boundKey = this._resolveSessionKey(sessionId);
        const boundToken = this._resolveSessionToken(sessionId);
        const mcpProfile = this._resolveMcpProfile(sessionId);
        const tokSig = boundToken ? createHash('sha256').update(boundToken).digest('hex').slice(0, 12) : '';
        const homeSig = this.botAgyHome ? createHash('sha256').update(path.resolve(this.botAgyHome)).digest('hex').slice(0, 10) : 'shared';
        const configSig = `${turnModel}|${turnEffort || ''}|${boundKey || ''}|${tokSig}|${homeSig}|${mcpProfile || ''}`;
        return { boundKey, boundToken, mcpProfile, configSig };
    }
    _spawnWarmEntry(sessionId, options) {
        return warmOps._spawnWarmEntry.call(this, sessionId, options);
    }
    /**
     * 在入站消息进入防抖合并窗口（220ms~2000ms）瞬间抢跑预热：
     * - 若会话尚无 conversationId（新群首轮、/reset 后首轮、重启后首轮）
     * - 或当前会话即将触发上下文轮换（如空闲 55 分钟过期、达到轮数/Token 上限）
     * 立即后台并发预建 Standby Cascade（或预探测 LS 端口/MCP），把冷启动隐藏在用户防抖等待期内。
     */
    _prewarmLsEnvironment() {
        return warmOps._prewarmLsEnvironment.call(this);
    }
    prewarmSessionForUpcomingTurn(sessionId, options = undefined) {
        return warmOps.prewarmSessionForUpcomingTurn.call(this, sessionId, options);
    }
    /**
     * 在第 16 轮预洗记忆阶段（或防抖预热阶段）提前孵化干净的备用热会话（usedConversationId=''），
     * 使 rotateSessionConversation 或首轮 _runTurnViaClientLs 可直接原子晋升接管，消除冷启动毛刺。
     */
    prepareStandbySession(sessionId, options = undefined) {
        return warmOps.prepareStandbySession.call(this, sessionId, options);
    }
    _getOrSpawnWarmProcess(sessionId, options) {
        return warmOps._getOrSpawnWarmProcess.call(this, sessionId, options);
    }
    _emitLive(fields) {
        return turnsOps._emitLive.call(this, fields);
    }
    emitLive(fields) {
        return turnsOps.emitLive.call(this, fields);
    }
    // ── DSH-Compatible RPC Facades ──────────────────────────────────────────────
    _rpcFacades = createAgyRpcFacades(this, { slotHeadStartMs: slotsOps.SLOT_HEAD_START_MS });
    agentPresets = this._rpcFacades.agentPresets;
    settings = this._rpcFacades.settings;
    workspace = this._rpcFacades.workspace;
    sessions = this._rpcFacades.sessions;
    async callUnary(method, payload = {}, _signal) {
        return dispatchAgyUnaryRpc(this, method, payload);
    }
    // ── Event Multiplexer ───────────────────────────────────────────────────────
    events = {
        follow: (sessionId) => {
            if (!sessionId)
                return;
            this._desiredFollows.add(String(sessionId));
        },
        forget: (sessionId) => {
            if (!sessionId)
                return;
            this._desiredFollows.delete(String(sessionId));
        },
        mux: (_payload, signal, onOpen) => this._openMuxStream(signal, onOpen),
        host: (_payload, signal, onOpen) => this._openMuxStream(signal, onOpen),
    };
    _openMuxStream(signal, onOpen) {
        return turnsOps._openMuxStream.call(this, signal, onOpen);
    }
    _muxGenerator(signal, onOpen) {
        return turnsOps._muxGenerator.call(this, signal, onOpen);
    }
    _emitSessionEvent(sessionId, type, data) {
        return turnsOps._emitSessionEvent.call(this, sessionId, type, data);
    }
    // ── Turn Queue & Subprocess Runner ──────────────────────────────────────────
    _drainSessionQueue(sessionId) {
        return turnsOps._drainSessionQueue.call(this, sessionId);
    }
    _runTurn(session, job, isRetryWithoutConversation = undefined) {
        return turnsOps._runTurn.call(this, session, job, isRetryWithoutConversation);
    }
    async _runTurnWithSlot(session, job, isRetryWithoutConversation = false) {
        return executeCliTurnWithSlot.call(this, session, job, isRetryWithoutConversation);
    }
    async _runTurnViaClientLs(session, job) {
        return executeClientLsTurnMethod.call(this, session, job);
    }
    async _runTurnViaExternalApi(session, job, provider = 'openai-compat', opts = {}) {
        return executeExternalApiTurnMethod.call(this, session, job, provider, opts);
    }
}
