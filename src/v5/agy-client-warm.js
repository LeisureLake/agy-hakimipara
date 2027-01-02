import { CODEX_MODE } from '../codex-app-server.js';
import path from 'node:path';
import { archiveClientConversationQuietly, createStandbyClientLsCascade, prewarmClientLsSessionEnv } from '../client-ls-runner.js';
import { isExternalChatBackendMode, prewarmExternalChatConnection } from '../external-chat-backend.js';
import { AGY_ACCEPTED_EFFORT_OPTIONS, MODEL_HAS_EFFORT_SUFFIX_RE, normalizeEffortValue } from '../agy/prompt-budget-and-preview.js';
import { buildAgyCliEnv } from './agy-home-runtime.js';
export function _spawnWarmEntry(sessionId, { turnModel, turnEffort, usedConversationId, boundKey, boundToken, mcpProfile, configSig, }) {
    const cliArgs = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', turnModel];
    if (!MODEL_HAS_EFFORT_SUFFIX_RE.test(turnModel) && turnEffort && AGY_ACCEPTED_EFFORT_OPTIONS.includes(turnEffort)) {
        cliArgs.push('--effort', turnEffort);
    }
    if (usedConversationId) {
        cliArgs.push('--conversation', usedConversationId);
    }
    cliArgs.push('--dangerously-skip-permissions', '--disable-slash-commands');
    const child = this._spawn(this.binaryPath, cliArgs, {
        cwd: this.workspaceDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: buildAgyCliEnv({ childCli: true, botAgyHome: this.botAgyHome, dataDir: this.dataDir, boundKey, boundToken, mcpProfile }),
    });
    const entry = {
        sessionId,
        child,
        configSig,
        conversationId: usedConversationId || '',
        busy: false,
        closed: false,
        idleTimer: null,
        stdoutBuf: '',
        stderrRing: [],
        lineListener: null,
        closeListener: null,
        prevCumUsage: { input: 0, output: 0, thinking: 0, cacheRead: 0, total: 0 },
        prevCumDuration: 0,
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
        entry.stdoutBuf += chunk;
        let idx;
        while ((idx = entry.stdoutBuf.indexOf('\n')) !== -1) {
            const line = entry.stdoutBuf.slice(0, idx);
            entry.stdoutBuf = entry.stdoutBuf.slice(idx + 1);
            if (typeof entry.lineListener === 'function') {
                entry.lineListener(line);
            }
        }
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
        const s = String(chunk || '').trim();
        if (s) {
            entry.stderrRing.push(s.slice(0, 1024));
            if (entry.stderrRing.length > 20)
                entry.stderrRing.shift();
        }
    });
    child.stdin?.on('error', () => { });
    child.on('error', (err) => {
        entry.closed = true;
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = null;
        }
        if (this._warmPool.get(sessionId) === entry) {
            this._warmPool.delete(sessionId);
        }
        if (this._standbyWarmPool.get(sessionId) === entry) {
            this._standbyWarmPool.delete(sessionId);
        }
        if (typeof entry.closeListener === 'function')
            entry.closeListener(-1, err);
    });
    child.on('close', (code) => {
        entry.closed = true;
        if (entry.idleTimer) {
            clearTimeout(entry.idleTimer);
            entry.idleTimer = null;
        }
        if (this._warmPool.get(sessionId) === entry) {
            this._warmPool.delete(sessionId);
        }
        if (this._standbyWarmPool.get(sessionId) === entry) {
            this._standbyWarmPool.delete(sessionId);
        }
        if (typeof entry.closeListener === 'function')
            entry.closeListener(typeof code === 'number' ? code : -1, null);
    });
    return entry;
}
/**
 * 在入站消息进入防抖合并窗口（220ms~2000ms）瞬间抢跑预热：
 * - 若会话尚无 conversationId（新群首轮、/reset 后首轮、重启后首轮）
 * - 或当前会话即将触发上下文轮换（如空闲 55 分钟过期、达到轮数/Token 上限）
 * 立即后台并发预建 Standby Cascade（或预探测 LS 端口/MCP），把冷启动隐藏在用户防抖等待期内。
 */
export function _prewarmLsEnvironment() {
    // One client environment is shared by all its sessions. Only cache success.
    const prior = this._lsEnvWarm;
    if (prior && (prior.pending || prior.until > Date.now()))
        return prior.promise;
    const ticket = { pending: true, until: 0 };
    ticket.promise = prewarmClientLsSessionEnv({ fetchImpl: this._fetch, homeDir: this._homeDir, log: this.log })
        .catch(() => ({ ok: false }))
        .then((result) => {
        ticket.pending = false;
        if (result?.ok && 'mcpReady' in result && result.mcpReady)
            ticket.until = Date.now() + 3000;
        return result;
    });
    this._lsEnvWarm = ticket;
    return ticket.promise;
}
export function prewarmSessionForUpcomingTurn(sessionId, { nowMs = Date.now(), reason = 'debounce_prewarm' } = {}) {
    if (this.backendMode === CODEX_MODE) return { prewarmed: true, kind: CODEX_MODE, warmPromise: this.prewarmCodex(), reason };
    const activeFallbackExt = !isExternalChatBackendMode(this.backendMode) && (this.getCircuitStatus(nowMs).open || this._isQuotaThresholdTriggered())
        ? this.getFallbackExternalBackend()
        : '';
    const extTarget = isExternalChatBackendMode(this.backendMode) ? this.backendMode : activeFallbackExt;
    if (extTarget) {
        const warmPromise = prewarmExternalChatConnection(this.externalApi, extTarget, {
            fetchImpl: this._fetch,
            nowMs,
        }).catch(() => ({ prewarmed: false }));
        return { prewarmed: true, kind: 'external_tls_keepalive', provider: extTarget, warmPromise, reason };
    }
    const sid = String(sessionId || '');
    if (!sid)
        return { prewarmed: false, reason: 'missing_session_id' };
    const s = this._sessions.get(sid);
    if (!s)
        return { prewarmed: false, reason: 'session_not_found' };
    if (s.running)
        return { prewarmed: false, reason: 'session_running' };
    const needsFreshCascade = !s.conversationId || this.willRotateOnNextTurn(sid, nowMs).willRotate;
    if (needsFreshCascade) {
        const res = this.prepareStandbySession(sid, { reason, allowFreshSession: true });
        return {
            prewarmed: Boolean(res?.prepared),
            kind: 'standby_cascade',
            ...res,
        };
    }
    if (!this._hasCustomSpawn && this.backendMode !== 'agy-cli') {
        const envPromise = this._prewarmLsEnvironment();
        return { prewarmed: true, kind: 'ls_env_only', envPromise, reason };
    }
    return { prewarmed: false, reason: 'already_bound_conv' };
}
/**
 * 在第 16 轮预洗记忆阶段（或防抖预热阶段）提前孵化干净的备用热会话（usedConversationId=''），
 * 使 rotateSessionConversation 或首轮 _runTurnViaClientLs 可直接原子晋升接管，消除冷启动毛刺。
 */
export function prepareStandbySession(sessionId, { reason = 'prewash', allowFreshSession = false } = {}) {
    if (this.backendMode === CODEX_MODE) return this.prewarmSessionForUpcomingTurn(sessionId, { reason });
    if (isExternalChatBackendMode(this.backendMode)) {
        return { prepared: false, reason: 'external_api_stateless' };
    }
    const sid = String(sessionId || '');
    if (!sid)
        return { prepared: false, reason: 'missing_session_id' };
    const s = this._sessions.get(sid);
    if (!s)
        return { prepared: false, reason: 'session_not_found' };
    if (!s.conversationId && !s.convTurns && !allowFreshSession) {
        return { prepared: false, reason: 'already_fresh' };
    }
    const autoLs = this.backendMode === 'auto' && !this._hasCustomSpawn && this._clientLsStatus?.connected;
    const turnModel = String(s.model || this.defaultModel).trim();
    if (autoLs && this._standbyWarmPool.has(sid))
        this._closeStandbyWarmProcess(sid);
    if (this.warmPoolEnabled && this.backendMode !== 'client-ls' && !autoLs) {
        if (this._effectiveMaxWarmProcesses() <= this.disableStandbyAtOrBelow) {
            return { prepared: false, reason: 'small_concurrency_pool' };
        }
        const turnEffort = normalizeEffortValue(s.effort || this.defaultEffort, this.defaultEffort);
        const { boundKey, boundToken, mcpProfile, configSig } = this._buildWarmConfigSig(sid, { turnModel, turnEffort });
        const existing = this._standbyWarmPool.get(sid);
        if (existing &&
            !existing.closed &&
            !existing.busy &&
            existing.child &&
            existing.child.exitCode === null &&
            existing.child.signalCode === null &&
            existing.configSig === configSig &&
            !existing.conversationId) {
            this._touchStandbyIdleTimer(sid, existing);
            return { prepared: true, reused: true, mode: 'warm-cli', reason };
        }
        if (existing) {
            this._closeStandbyWarmProcess(sid);
        }
        const maxStandby = Math.max(2, Math.ceil(this.maxWarmProcesses / 2));
        while (this._standbyWarmPool.size >= maxStandby) {
            const oldestSid = this._standbyWarmPool.keys().next().value;
            if (!oldestSid)
                break;
            this._closeStandbyWarmProcess(oldestSid);
        }
        const entry = this._spawnWarmEntry(sid, {
            turnModel,
            turnEffort,
            usedConversationId: '',
            boundKey,
            boundToken,
            mcpProfile,
            configSig,
        });
        this._standbyWarmPool.set(sid, entry);
        this._touchStandbyIdleTimer(sid, entry);
        this.log(`[warm-pool] 🔥 会话 ${boundKey || sid} 已预热备用新会话进程 (${reason})`);
        return { prepared: true, reused: false, mode: 'warm-cli', reason };
    }
    if (!this._hasCustomSpawn && this.backendMode !== 'agy-cli') {
        const existingLs = this._standbyClientLsCascades.get(sid);
        if (existingLs?.cascadeId &&
            existingLs.requestedModel === turnModel &&
            Date.now() - (Number(existingLs.createdAt) || 0) < 25 * 60_000) {
            // Move recently used entries to the back without extending absolute expiry.
            this._standbyClientLsCascades.delete(sid);
            this._standbyClientLsCascades.set(sid, existingLs);
            return {
                prepared: true,
                reused: true,
                mode: 'client-ls-standby',
                cascadeId: existingLs.cascadeId,
                reason,
            };
        }
        if (existingLs)
            this._closeLsStandby(sid);
        let inFlight = this._standbyClientLsInFlight.get(sid);
        if (!inFlight) {
            const stateDir = this.stateFile ? path.dirname(this.stateFile) : '';
            const sessionKey = this._resolveSessionKey(sid);
            inFlight = (async () => {
                try {
                    await this._prewarmLsEnvironment();
                    if (this._standbyClientLsInFlight.get(sid) !== inFlight || this._sessions.get(sid) !== s) {
                        return { ok: false, reason: 'superseded', cascadeId: '' };
                    }
                    const created = await createStandbyClientLsCascade({
                        stateDir,
                        sessionKey,
                        model: turnModel,
                        fetchImpl: this._fetch,
                        homeDir: this._homeDir,
                        log: this.log,
                    });
                    if (this._standbyClientLsInFlight.get(sid) !== inFlight || this._sessions.get(sid) !== s) {
                        if (created?.cascadeId && !this._hasCustomSpawn) {
                            void archiveClientConversationQuietly(created.cascadeId, {
                                fetchImpl: this._fetch,
                                homeDir: this._homeDir,
                            });
                        }
                        return { ok: false, reason: 'superseded', cascadeId: '' };
                    }
                    if (created?.ok && created.cascadeId) {
                        const maxLsStandby = Math.max(4, this.maxWarmProcesses * 2);
                        while (this._standbyClientLsCascades.size >= maxLsStandby) {
                            const oldestSid = this._standbyClientLsCascades.keys().next().value;
                            if (!oldestSid)
                                break;
                            this._closeLsStandby(oldestSid);
                        }
                        this._storeLsStandby(sid, created);
                        this.log(`[client-ls] 🔥 会话 ${sessionKey || sid} 已预建备用空会话 cascadeId=${created.cascadeId} (${reason})`);
                    }
                    return created;
                }
                catch {
                    return { ok: false, cascadeId: '' };
                }
                finally {
                    if (this._standbyClientLsInFlight.get(sid) === inFlight) {
                        this._standbyClientLsInFlight.delete(sid);
                    }
                }
            })();
            this._standbyClientLsInFlight.set(sid, inFlight);
        }
        return {
            prepared: true,
            reused: false,
            mode: 'client-ls-standby',
            standbyPromise: inFlight,
            reason,
        };
    }
    return { prepared: false, reason: 'warm_pool_disabled' };
}
export function _getOrSpawnWarmProcess(sessionId, { turnModel, turnEffort, usedConversationId }) {
    const { boundKey, boundToken, mcpProfile, configSig } = this._buildWarmConfigSig(sessionId, { turnModel, turnEffort });
    const existing = this._warmPool.get(sessionId);
    if (existing &&
        !existing.closed &&
        !existing.busy &&
        existing.child &&
        existing.child.exitCode === null &&
        existing.child.signalCode === null &&
        existing.configSig === configSig &&
        (existing.conversationId || '') === (usedConversationId || '')) {
        // Refresh LRU order
        this._warmPool.delete(sessionId);
        this._warmPool.set(sessionId, existing);
        return existing;
    }
    if (existing) {
        this._closeWarmProcess(sessionId);
    }
    // 若请求的是新会话（!usedConversationId）且已有匹配 standby 进程，直接晋升复用
    if (!usedConversationId) {
        const standby = this._standbyWarmPool.get(sessionId);
        if (standby &&
            !standby.closed &&
            !standby.busy &&
            standby.child &&
            standby.child.exitCode === null &&
            standby.child.signalCode === null &&
            standby.configSig === configSig &&
            !standby.conversationId) {
            this._standbyWarmPool.delete(sessionId);
            while (this._warmPool.size >= this._effectiveMaxWarmProcesses()) {
                const oldestFree = [...this._warmPool.entries()].find(([, v]) => !v.busy);
                if (!oldestFree)
                    break;
                this._closeWarmProcess(oldestFree[0]);
            }
            this._warmPool.set(sessionId, standby);
            this._touchWarmIdleTimer(sessionId, standby);
            return standby;
        }
        if (standby) {
            this._closeStandbyWarmProcess(sessionId);
        }
    }
    // Evict oldest idle warm process if pool is full
    while (this._warmPool.size >= this._effectiveMaxWarmProcesses()) {
        const oldestFree = [...this._warmPool.entries()].find(([, v]) => !v.busy);
        if (!oldestFree)
            break;
        this._closeWarmProcess(oldestFree[0]);
    }
    const entry = this._spawnWarmEntry(sessionId, {
        turnModel,
        turnEffort,
        usedConversationId,
        boundKey,
        boundToken,
        mcpProfile,
        configSig,
    });
    this._warmPool.set(sessionId, entry);
    this._touchWarmIdleTimer(sessionId, entry);
    return entry;
}
