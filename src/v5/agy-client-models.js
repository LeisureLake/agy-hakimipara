import { CODEX_MODE } from '../codex-app-server.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { discoverClientLanguageServer, fetchClientLsQuotaSummary, resolveQuotaModelFamily, formatClientModelDisplayName, probeClientLsAvailableModels, } from '../client-ls-runner.js';
import { isExternalChatBackendMode, isExternalProviderConfigured, maskExternalApiConfig, normalizeExternalApiConfig, probeExternalChatModels, resolveConfiguredFallbackProvider, } from '../external-chat-backend.js';
import { BRIDGE_BACKEND_MODES, FALLBACK_AGY_MODELS, classifyAgyModelGroup, normalizeEffortValue, parseAgyModelsOutput, } from '../agy/prompt-budget-and-preview.js';
import { buildAgyCliEnv } from './agy-home-runtime.js';
const cloneModels = (models) => models.map(model => ({ ...model }));
function clearCatalog(client) {
    client._modelsCache = null;
    client._modelsFetchedAt = 0;
    client._modelsInFlight = null;
    client._modelsProbed = false;
    client._modelsSource = 'fallback';
}
function listCliModels(client) {
    return new Promise((resolve, reject) => {
        client._execFile(client.binaryPath, ['models'], {
            cwd: client.workspaceDir,
            timeout: 15000,
            maxBuffer: 2 * 1024 * 1024,
            windowsHide: true,
            encoding: 'utf8',
            env: buildAgyCliEnv({ childCli: true, botAgyHome: client.botAgyHome, dataDir: client.dataDir }),
        }, (err, out) => err ? reject(err) : resolve(String(out ?? '')));
    });
}
async function probeCliCatalog(client) {
    for (let attempt = 0;; attempt++) {
        try {
            const models = parseAgyModelsOutput(await listCliModels(client));
            if (!models.length)
                throw Error('agy models returned no parseable models');
            return { source: 'agy-cli', models, probed: true };
        }
        catch (error) {
            // Windows may briefly replace the launcher during an update. Only retry
            // this read-only operation. A submitted chat turn must never be replayed.
            if (!attempt && error instanceof Error && 'code' in error &&
                (error.code === 'ENOENT' || error.code === 'EBUSY')) {
                await new Promise(resolve => setTimeout(resolve, 350));
                continue;
            }
            fallbackChannel.publish('agy-client:lookup:fetchAvailableModels.cli', error);
            client.log('[agy-client] 拉取 agy models 失败，暂时使用内置清单');
            return { source: 'fallback', models: cloneModels(FALLBACK_AGY_MODELS), probed: false };
        }
    }
}
async function probeCatalog(client, force) {
    const mode = client.backendMode;
    if (isExternalChatBackendMode(mode)) {
        const result = await probeExternalChatModels(client.externalApi, mode, { fetchImpl: client._fetch });
        return { source: result.source, models: cloneModels(result.models), probed: Boolean(result.probed) };
    }
    if (!client._hasCustomSpawn && !client._hasCustomExecFile && mode !== 'agy-cli') {
        const ls = await client.refreshClientLsStatus({ force });
        if (ls.connected) {
            try {
                const raw = await probeClientLsAvailableModels({ force, fetchImpl: client._fetch, homeDir: client._homeDir });
                const models = raw.map(item => {
                    const id = typeof item === 'string' ? item : item.id;
                    const name = typeof item === 'object' && item?.name ? item.name : formatClientModelDisplayName(id);
                    return { id, name, group: classifyAgyModelGroup(id, name) };
                }).filter(m => !/^gpt(?:-|_|$)|\bgpt-oss\b/i.test(String(m.id || '').trim()));
                if (models.length)
                    return { source: 'client-ls', models, probed: true };
            }
            catch (error) {
                fallbackChannel.publish('agy-client:lookup:fetchAvailableModels.probeClientLsAvailableModels', error);
            }
        }
        if (mode === 'client-ls' || !client._binaryExists()) {
            return { source: ls.connected ? 'client-ls' : 'fallback', models: cloneModels(FALLBACK_AGY_MODELS), probed: false };
        }
    }
    return probeCliCatalog(client);
}
export async function fetchAvailableModels({ force = false } = {}) {
    if (this.backendMode === CODEX_MODE) {
        // Keep the picker usable (including switching away) if the local CLI goes offline.
        const status = await this.probeCodex(null, { force }).catch(() => this.codexChat.status);
        const models = status.models.map(m => ({ ...m, group: 'Codex CLI' }));
        return { models, source: CODEX_MODE, probed: status.ready };
    }
    const ttl = this._modelsProbed ? this._modelsCacheTtlMs : Math.min(5000, this._modelsCacheTtlMs);
    if (!force && this._modelsCache?.length && Date.now() - this._modelsFetchedAt < ttl) {
        return { models: cloneModels(this._modelsCache), source: this._modelsSource, probed: this._modelsProbed };
    }
    if (!force && this._modelsInFlight) {
        const result = await this._modelsInFlight;
        return { ...result, models: cloneModels(result.models) };
    }
    const run = probeCatalog(this, force);
    this._modelsInFlight = run;
    try {
        const result = await run;
        // A forced refresh, a different home or a backend change supersedes this request.
        if (this._modelsInFlight === run) {
            this._modelsCache = cloneModels(result.models);
            this._modelsFetchedAt = Date.now();
            this._modelsSource = result.source;
            this._modelsProbed = result.probed;
        }
        return result;
    }
    finally {
        if (this._modelsInFlight === run)
            this._modelsInFlight = null;
    }
}
export function setDefaultModel({ model, effort, skipSessionIds = null } = {}) {
    const modelChanged = typeof model === 'string' && model.trim().length > 0;
    if (modelChanged) {
        this.defaultModel = model.trim();
    }
    if (effort !== undefined) {
        this.defaultEffort = normalizeEffortValue(effort, this.defaultEffort);
    }
    const skipSet = skipSessionIds instanceof Set ? skipSessionIds : new Set(Array.isArray(skipSessionIds) ? skipSessionIds : []);
    const now = Date.now();
    this.resetCircuitBreaker();
    for (const sid of [...this._warmPool.keys()]) {
        if (skipSet.has(sid))
            continue;
        const entry = this._warmPool.get(sid);
        if (entry && !entry.busy)
            this._closeWarmProcess(sid);
    }
    for (const sid of [...this._standbyWarmPool.keys()]) {
        if (skipSet.has(sid))
            continue;
        this._closeStandbyWarmProcess(sid);
    }
    let rotatedCount = 0;
    for (const session of this._sessions.values()) {
        if (skipSet.has(session.sessionId))
            continue;
        const prevBoundModel = session.conversationModel || session.model || '';
        session.model = this.defaultModel;
        session.effort = this.defaultEffort;
        session.updatedAt = now;
        if (modelChanged &&
            session.conversationId &&
            prevBoundModel &&
            prevBoundModel !== this.defaultModel &&
            (session.lastBackend === 'client-ls' || !this._hasCustomSpawn)) {
            const rot = this.rotateSessionConversation(session.sessionId, `切换模型 ${prevBoundModel} -> ${this.defaultModel}`);
            if (rot?.rotated || rot?.queued)
                rotatedCount += 1;
        }
    }
    this._saveState();
    this._emitLive({
        type: 'model_changed',
        sessionId: '',
        key: '',
        model: this.defaultModel,
        effort: this.defaultEffort,
        rotatedCount,
    });
    return { model: this.defaultModel, effort: this.defaultEffort, rotatedCount };
}
// ── Live Viewer API ─────────────────────────────────────────────────────────
export function subscribeLive(fn) {
    if (typeof fn !== 'function')
        return () => { };
    this._liveListeners.add(fn);
    return () => {
        this._liveListeners.delete(fn);
    };
}
export function getLiveHistory({ key = '', limit = 150, resolveKey = (k) => k } = {}) {
    const filterKey = resolveKey(String(key || '').trim());
    const maxItems = Math.max(1, Math.min(this._maxLiveHistory, Number(limit) || 150));
    const list = filterKey ? this._liveHistory.filter((item) => resolveKey(String(item.key || '')) === filterKey || (!item.key && item.type === 'model_changed')) : this._liveHistory;
    return list.slice(-maxItems).map(item => {
        if (!item.key)
            return item;
        const key = resolveKey(String(item.key));
        return key === item.key ? item : { ...item, key };
    });
}
export function setBackendMode(mode) {
    const m = String(mode || '').trim();
    if (BRIDGE_BACKEND_MODES.includes(m) && m !== this.backendMode) {
        const wasCodex = this.backendMode === CODEX_MODE;
        this.backendMode = m;
        if (wasCodex || m === CODEX_MODE) {
          this.codexSelections = new WeakMap();
          if (wasCodex) this.codexChat.retire();
          this._standbyClientLsInFlight.clear();
          for (const sid of [...this._standbyWarmPool.keys(), ...this._standbyClientLsCascades.keys()]) this._closeStandbyWarmProcess(sid);
          for (const [sid, entry] of this._warmPool) if (!entry.busy) this._closeWarmProcess(sid);
          for (const s of this._sessions.values()) {
            if (s.running || s.conversationId) this.rotateSessionConversation(s.sessionId, '切换推理引擎');
          }
        }
        clearCatalog(this);
        this._reviewBackendSlots();
        if ((m === 'openai-compat' && this.externalApi?.openaiApiKey) || (m === 'gemini-api' && this.externalApi?.geminiApiKey)) {
            this.prewarmExternalConnection();
        }
    }
    return this.backendMode;
}
export function setExternalApiConfig(patch = {}, { replace = false } = {}) {
    this.externalApi = replace ? normalizeExternalApiConfig(patch) : normalizeExternalApiConfig(patch, this.externalApi);
    clearCatalog(this);
    this._reviewBackendSlots();
    if ((this.backendMode === 'openai-compat' && this.externalApi?.openaiApiKey) ||
        (this.backendMode === 'gemini-api' && this.externalApi?.geminiApiKey)) {
        this.prewarmExternalConnection();
    }
    return this.getExternalApiConfig({ maskSecret: true });
}
export function getExternalApiConfig({ maskSecret = true } = {}) {
    return maskSecret ? maskExternalApiConfig(this.externalApi) : { ...this.externalApi };
}
export function getFallbackExternalBackend() {
    if (this.backendMode === CODEX_MODE) return '';
    return resolveConfiguredFallbackProvider(this.externalApi);
}
export function getQuotaThresholdPercent() {
    const n = Number(this.externalApi?.quotaThresholdPercent ?? 0);
    return Number.isFinite(n) ? Math.min(99, Math.max(0, Math.round(n))) : 0;
}
export function _getQuotaSnapshotForModel(model = '') {
    const targetModel = String(model || this.defaultModel || '').trim();
    const family = resolveQuotaModelFamily(targetModel);
    const byFamily = this._quotaSnapshotsByFamily?.get(family) || null;
    const legacy = this._quotaSnapshot;
    const legacyFamily = legacy?.family || (legacy?.model ? resolveQuotaModelFamily(legacy.model) : '');
    if (legacy?.checkedAt > 0 && (!legacyFamily || legacyFamily === family) && (!byFamily || legacy.checkedAt >= (byFamily.checkedAt || 0))) {
        return legacy;
    }
    return (byFamily || { ok: false, remainingFraction: null, remainingPercent: null, source: '', resetTime: '', model: targetModel, family, checkedAt: 0 });
}
export function _storeQuotaSnapshot(family, snap) {
    this._quotaSnapshotsByFamily.set(family, snap);
    if (family === resolveQuotaModelFamily(this.defaultModel || '') || !this._quotaSnapshot?.checkedAt)
        this._quotaSnapshot = snap;
    return snap;
}
export function _isQuotaThresholdTriggered(snapshot = null, model = '') {
    const targetModel = String(model || snapshot?.model || this.defaultModel || '').trim();
    const family = snapshot?.family || resolveQuotaModelFamily(targetModel);
    const threshold = this.getQuotaThresholdPercent();
    if (threshold <= 0 || !this.getFallbackExternalBackend()) {
        this._quotaThresholdActiveByFamily.set(family, false);
        return false;
    }
    const rawPct = (snapshot || this._getQuotaSnapshotForModel(targetModel))?.remainingPercent;
    if (typeof rawPct !== 'number' || !Number.isFinite(rawPct)) {
        this._quotaThresholdActiveByFamily.set(family, false);
        return false;
    }
    // 统一按整数百分比口径比较，切回增加 3% 滞回缓冲防临界值反复横跳重置会话
    const pct = Math.round(rawPct);
    const wasActive = Boolean(this._quotaThresholdActiveByFamily.get(family));
    const nextActive = wasActive ? pct < Math.min(100, threshold + 3) : pct <= threshold;
    this._quotaThresholdActiveByFamily.set(family, nextActive);
    return nextActive;
}
export async function refreshQuotaFallbackState({ force = false, model = '' } = {}) {
    const targetModel = String(model || this.defaultModel || '').trim();
    const family = resolveQuotaModelFamily(targetModel);
    if (this.backendMode === CODEX_MODE || this._hasCustomSpawn)
        return this._getQuotaSnapshotForModel(targetModel);
    const cached = this._getQuotaSnapshotForModel(targetModel);
    if (!force && cached?.checkedAt > 0 && Date.now() - cached.checkedAt < 60_000)
        return cached;
    const inflight = this._quotaProbePromisesByFamily.get(family);
    if (inflight && !force)
        return inflight;
    const mkEmpty = () => ({
        ok: false,
        remainingFraction: null,
        remainingPercent: null,
        source: '',
        resetTime: '',
        model: targetModel,
        family,
        checkedAt: Date.now(),
    });
    const run = (async () => {
        try {
            const ep = await discoverClientLanguageServer({ force: false, fetchImpl: this._fetch, homeDir: this._homeDir });
            if (!ep)
                return this._storeQuotaSnapshot(family, mkEmpty());
            const q = await fetchClientLsQuotaSummary(ep, { modelLabel: targetModel, fetchImpl: this._fetch });
            return this._storeQuotaSnapshot(family, {
                ok: Boolean(q?.ok),
                remainingFraction: q?.remainingFraction ?? null,
                remainingPercent: q?.remainingPercent ?? null,
                source: q?.source || '',
                resetTime: q?.resetTime || '',
                model: targetModel,
                family,
                checkedAt: Date.now(),
            });
        }
        catch {
            return this._storeQuotaSnapshot(family, mkEmpty());
        }
    })().finally(() => {
        if (this._quotaProbePromisesByFamily.get(family) === run)
            this._quotaProbePromisesByFamily.delete(family);
        if (this._quotaProbePromise === run)
            this._quotaProbePromise = null;
    });
    this._quotaProbePromisesByFamily.set(family, run);
    this._quotaProbePromise = run;
    return run;
}
export function setBotAgyHome(nextHome = '') {
    const normalized = String(nextHome || '').trim() ? path.resolve(String(nextHome).trim()) : '';
    if (this.botAgyHome === normalized)
        return this.botAgyHome;
    this.botAgyHome = normalized;
    clearCatalog(this);
    for (const [sid, entry] of [...this._warmPool.entries()]) {
        if (!entry?.busy) {
            this._closeWarmProcess(sid);
        }
    }
    for (const sid of [...this._standbyWarmPool.keys()]) {
        this._closeStandbyWarmProcess(sid);
    }
    return this.botAgyHome;
}
export async function refreshClientLsStatus({ force = false } = {}) {
    if (this.backendMode === CODEX_MODE) return { connected: false, address: '' };
    let ep;
    try {
        ep = await discoverClientLanguageServer({
            force,
            fetchImpl: this._fetch,
            homeDir: this._homeDir,
        });
    }
    catch {
        ep = null;
    }
    // 在异步探测结束后比较，多个调用共享一次发现时只处理一次状态切换。
    const wasConnected = Boolean(this._clientLsStatus?.connected);
    this._clientLsStatus = ep
        ? { connected: true, address: ep.address, lsVersion: ep.lsVersion || '', checkedAt: Date.now() }
        : { connected: false, address: '', lsVersion: '', checkedAt: Date.now() };
    if (this.backendMode === 'auto' && wasConnected !== this._clientLsStatus.connected) {
        this._reviewBackendSlots();
    }
    return this._clientLsStatus;
}
export function _canBypassCircuitViaExternal(cbStatus = this.getCircuitStatus()) {
    if (isExternalChatBackendMode(this.backendMode))
        return true;
    return Boolean(cbStatus?.open && cbStatus.kind === 'rate_limit' && this.getFallbackExternalBackend());
}
export function _reviewBackendSlots() {
    // 后端切换会改变前台上限和后台保留名额。仅复查已排队任务，不抢占运行中的回合。
    if (!this._globalSlotWaiters?.length)
        return;
    if (this.getCircuitStatus().open && !this._canBypassCircuitViaExternal()) return;
    this._drainEligibleSlotWaiters();
}
export async function _selectTurnBackend(model = '') {
    if (this.backendMode === CODEX_MODE) return CODEX_MODE;
    if (this.backendMode === 'openai-compat')
        return 'openai-compat';
    if (this.backendMode === 'gemini-api')
        return 'gemini-api';
    const cb = this.getCircuitStatus();
    const quotaFallback = this.getFallbackExternalBackend();
    if (cb.open && cb.kind === 'rate_limit' && quotaFallback) {
        return quotaFallback;
    }
    // 额度百分比主动阈值切换：当配置了阈值（如 <=20%）且具备备用 API 时，优先检查 AGY 剩余额度
    if (quotaFallback && this.getQuotaThresholdPercent() > 0 && !this._hasCustomSpawn) {
        const snap = await this.refreshQuotaFallbackState({ force: false, model });
        if (this._isQuotaThresholdTriggered(snap, model)) {
            this.log(`[agy-client] AGY 剩余额度 ${snap.remainingPercent}% ≤ 阈值 ${this.getQuotaThresholdPercent()}%，本轮主动切换至备用 ${quotaFallback}`);
            return quotaFallback;
        }
    }
    if (this.backendMode === 'client-ls')
        return 'client-ls';
    if (this.backendMode === 'agy-cli')
        return 'agy-cli';
    // 测试注入了自定义 spawnMock 时保持走 CLI 路径，避免离线单测误连本机真实客户端
    if (this._hasCustomSpawn)
        return 'agy-cli';
    // auto 模式：优先探测本机正在运行的 Antigravity 客户端内置引擎（免装 CLI 开箱即用）；
    // 若客户端未打开且本机安装了 agy CLI，则无缝回退到 agy CLI。
    const ls = await this.refreshClientLsStatus({ force: false });
    if (ls.connected)
        return 'client-ls';
    if (this._binaryExists())
        return 'agy-cli';
    const retryLs = await this.refreshClientLsStatus({ force: true });
    if (retryLs.connected)
        return 'client-ls';
    return 'client-ls';
}
// 调度热路径只查内存，不探测端口或 CLI；auto 在实际投递时仍可能回退，不能提前认定。
export function isIdleFixedBackendSession(sessionId) {
    if (this.backendMode === CODEX_MODE) {
      const s = this._sessions.get(String(sessionId || ''));
      return !!s && !s.running && !s.queue.length && this.codexChat.has(s.conversationId, this.codexBinding(s.sessionId));
    }
    if (isExternalChatBackendMode(this.backendMode)) {
        if (!isExternalProviderConfigured(this.externalApi, this.backendMode))
            return false;
        const extSession = this._sessions.get(sessionId);
        return Boolean(extSession && extSession.lastBackend === this.backendMode && !extSession.running && !extSession.queue.length);
    }
    if ((this.backendMode !== 'client-ls' && this.backendMode !== 'agy-cli') ||
        (this.backendMode === 'client-ls' && (this._hasCustomSpawn || !this._clientLsStatus?.connected)) ||
        this._circuitUntil > Date.now())
        return false;
    const session = this._sessions.get(sessionId);
    return Boolean(session && session.lastBackend === this.backendMode && !session.running && !session.queue.length);
}
