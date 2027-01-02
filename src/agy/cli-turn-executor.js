import { withBotImages } from '../v5/bot-turn-images.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { pickBestAvailableAgyModel } from './prompt-budget-and-preview.js';
import { buildAgyCliEnv } from '../v5/agy-home-runtime.js';
export { executeAgyCliPrintTurn } from '../v5/agy-cli-print.js';
import { createCliTurn, createCliStream, finishCliTurn } from '../v5/agy-cli-stream.js';
/**
 * Antigravity CLI 回合槽位调度与常驻/单次子进程流式执行器 (src/agy/cli-turn-executor.js)
 *
 * 从 src/agy-client.js 拆出的独立执行器（绑定 AgyApiClient 实例上下文调用）。
 */
export async function executeCliTurnWithSlot(session, job, isRetryWithoutConversation = false) {
    if (!isRetryWithoutConversation) {
        const autoRot = this.checkAndRotateIfNeeded(session.sessionId);
        if (autoRot.rotated) {
            this.log(`[context-guard] 🧹 会话 ${this._resolveSessionKey(session.sessionId) || session.sessionId} 自动换新归档旧上下文 (${autoRot.reason})`);
        }
    }
    if (job.clock) {
        job.clock.selectAt ??= Date.now();
        if (isRetryWithoutConversation)
            job.clock.retryCount = (job.clock.retryCount ?? 0) + 1;
    }
    const chosenBackend = await this._selectTurnBackend(session.model || this.defaultModel);
    if (job.clock) {
        job.clock.selectedAt ??= Date.now();
        job.clock.backend = chosenBackend;
    }
    if (session.activeTurn?.aborted) {
        if (job.clock)
            this.recordPerformance?.(job.clock, 'cancelled');
        session.activeTurn.finished = true;
        return;
    }
    if (session.lastBackend && session.lastBackend !== chosenBackend && session.conversationId) {
        this.log(`[agy-client] 会话 ${session.sessionId} 推理引擎从 ${session.lastBackend} 切换至 ${chosenBackend}，已重置会话绑定`);
        if (String(session.conversationId).startsWith('ext-')) {
            this.codexChat.release(session.conversationId);
            this._externalConvStore.delete(session.conversationId);
        }
        session.conversationId = null;
        session.conversationModel = null;
        if (session.lastBackend === 'codex-cli' || chosenBackend === 'codex-cli')
            session.convTurns = session.lastPromptTokens = session.lastCacheRatio = 0;
        this._closeWarmProcess(session.sessionId);
        this._saveState();
    }
    session.lastBackend = chosenBackend;
    if (chosenBackend === 'codex-cli') return this._runTurnViaExternalApi(session, job, chosenBackend);
    if (isExternalChatBackendMode(chosenBackend)) {
        const isQuotaFallback = !isExternalChatBackendMode(this.backendMode);
        return this._runTurnViaExternalApi(session, job, chosenBackend, { isQuotaFallback });
    }
    return withBotImages(job.botImages, async (guide) => {
        if (guide && session.activeTurn?.aborted) {
            session.activeTurn.finished = true;
            return;
        }
        const localJob = guide ? Object.assign({}, job, { botImageGuide: guide }) : job;
        if (chosenBackend === 'client-ls')
            return this._runTurnViaClientLs(session, localJob);
        return runSelectedCli.call(this, session, localJob, isRetryWithoutConversation);
    }, this.dataDir);
}
async function runSelectedCli(session, job, isRetryWithoutConversation) {
    const sessionId = session.sessionId;
    const turnNumber = isRetryWithoutConversation ? session.turnSeq : (session.turnSeq = (session.turnSeq || 0) + 1);
    const turnId = `t-${sessionId}-${turnNumber}-${Date.now().toString(36)}`;
    let turnModel = session.model || this.defaultModel;
    if (!this._modelsCache &&
        !this._hasCustomSpawn &&
        !this._hasCustomExecFile &&
        (/^gemini-3\.8-flash/i.test(turnModel) || /^gemini-4-argon-(?:low|medium|high)$/i.test(turnModel))) {
        try {
            await this.fetchAvailableModels({ force: false });
        }
        catch (cause) {
            fallbackChannel.publish('agy.cli-turn-executor:fallback:executeCliTurnWithSlot.fetchAvailableModels', cause);
        }
    }
    if (session.activeTurn?.aborted) {
        session.activeTurn.finished = true;
        return;
    }
    if (Array.isArray(this._modelsCache) && this._modelsCache.length > 0 && this._modelsProbed) {
        const compatModel = pickBestAvailableAgyModel(turnModel, this._modelsCache);
        if (compatModel && compatModel !== turnModel) {
            this.log(`[agy-client] 模型 "${turnModel}" 不在当前账号可用列表中，自动适配为 "${compatModel}"`);
            turnModel = compatModel;
            session.model = compatModel;
        }
    }
    const ctx = createCliTurn.call(this, session, job, isRetryWithoutConversation, sessionId, turnNumber, turnId, turnModel);
    const { turnState } = ctx;
    const handlers = createCliStream.call(this, ctx);
    const stopRecalledTurn = () => {
        turnState.aborted = true;
        turnState.abortThinkingGuard?.();
    };
    if (job.recallSignal?.aborted)
        stopRecalledTurn();
    job.recallSignal?.addEventListener('abort', stopRecalledTurn, { once: true });
    let exitCode;
    try {
        exitCode = turnState.aborted
            ? -1
            : this.warmPoolEnabled
                ? await runWarmTurn.call(this, ctx, handlers)
                : await runColdTurn.call(this, ctx, handlers);
        await handlers.flushToolResults();
    }
    finally {
        job.recallSignal?.removeEventListener('abort', stopRecalledTurn);
    }
    return settleCliResult.call(this, ctx, exitCode, isRetryWithoutConversation);
}
async function settleCliResult(ctx, exitCode, isRetryWithoutConversation) {
    const { stream, turnState, startedAt, usedConversationId, sessionId, turnModel, session, job } = ctx;
    const durationSeconds = stream.turnDurationOverride !== null
        ? stream.turnDurationOverride
        : Number.isFinite(Number(stream.finalResult?.duration_seconds))
            ? Number(stream.finalResult.duration_seconds)
            : Number(((Date.now() - startedAt) / 1000).toFixed(3));
    const resultStatus = String(stream.finalResult?.status || '').toUpperCase();
    const resultErrorText = String(stream.finalResult?.error?.message || stream.finalResult?.error || stream.stderrText.trim() || '');
    // If CLI rejected an unavailable/retired model (e.g., gemini-3.8-flash-* or tier-restricted model), probe real models & retry once.
    const safeToRetry = () => !isRetryWithoutConversation &&
        !turnState.aborted &&
        !stream.timedOut &&
        stream.emittedToolCalls.size === 0 &&
        !stream.emittedAnyAssistantText &&
        (exitCode !== 0 || (resultStatus && resultStatus !== 'SUCCESS'));
    if (safeToRetry() &&
        /unknown model|invalid.*model|model.*not (?:found|available|supported)/i.test(resultErrorText)) {
        try {
            const fetched = await this.fetchAvailableModels({ force: true });
            const nextModel = pickBestAvailableAgyModel(turnModel, fetched?.models || []);
            if (safeToRetry() && nextModel && nextModel !== turnModel) {
                this.log(`[agy-client] CLI 报告模型 "${turnModel}" 不可用，已自动切换为当前账号可用模型 "${nextModel}" 重试`);
                this.defaultModel = nextModel;
                session.model = nextModel;
                session.conversationId = null;
                this._closeWarmProcess(sessionId);
                this._saveState();
                return this._runTurnWithSlot(session, job, true);
            }
        }
        catch (cause) {
            fallbackChannel.publish('agy.cli-turn-executor:fallback:executeCliTurnWithSlot.fetchAvailableModels', cause);
        }
    }
    if (safeToRetry() &&
        usedConversationId &&
        /conversation.*not found|invalid conversation|unknown conversation/i.test(resultErrorText)) {
        this.log(`[agy-client] 会话 ${sessionId} 的 conversationId (${usedConversationId}) 已失效，自动新建对话重试`);
        session.conversationId = null;
        this._closeWarmProcess(sessionId);
        this._saveState();
        return this._runTurnWithSlot(session, job, true);
    }
    if (job.clock && !turnState.aborted && !stream.timedOut && !stream.spawnError && exitCode === 0) {
        job.clock.completedAt = Date.now();
    }
    turnState.finished = true;
    return finishCliTurn.call(this, ctx, exitCode, resultStatus, resultErrorText, durationSeconds);
}
async function runWarmTurn(ctx, { resetCliThinkingGuard, handleNdjsonLine }) {
    const { stream, sessionId, turnModel, turnEffort, usedConversationId, turnState, session, promptForCli, job } = ctx;
    let entry;
    try {
        entry = this._getOrSpawnWarmProcess(sessionId, { turnModel, turnEffort, usedConversationId });
    }
    catch (err) {
        stream.spawnError = err;
        return -1;
    }
    entry.busy = true;
    entry.stderrRing.length = 0;
    turnState.child = entry.child;
    if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
    }
    return new Promise((resolve) => {
        const idleTimeoutMs = (this.turnTimeoutMs >= 300_000 ? this.turnTimeoutMs + 45_000 : this.turnTimeoutMs) + 15_000;
        const maxWallMs = Math.max(idleTimeoutMs, 45 * 60_000);
        let settled = false;
        let idleTimer = null;
        const finishWarmTurn = (code, killBroken = false) => {
            if (settled)
                return;
            settled = true;
            if (idleTimer)
                clearTimeout(idleTimer);
            clearTimeout(absWallTimer);
            resetCliThinkingGuard();
            entry.lineListener = null;
            entry.closeListener = null;
            entry.busy = false;
            if (killBroken || entry.closed) {
                stream.stderrText = entry.stderrRing.join('\n');
                this._closeWarmProcess(sessionId, { forceKill: true });
            }
            else {
                if (session.conversationId)
                    entry.conversationId = session.conversationId;
                this._touchWarmIdleTimer(sessionId, entry);
                while (this._warmPool.size > this.maxWarmProcesses) {
                    const oldestIdle = [...this._warmPool.entries()].find(([k, v]) => k !== sessionId && !v.busy);
                    if (!oldestIdle)
                        break;
                    this._closeWarmProcess(oldestIdle[0]);
                }
            }
            resolve(code);
        };
        turnState.abortThinkingGuard = () => {
            finishWarmTurn(-1, true);
        };
        const resetIdleTimer = () => {
            if (idleTimer)
                clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                stream.timedOut = true;
                finishWarmTurn(-1, true);
            }, idleTimeoutMs);
            idleTimer.unref?.();
        };
        resetIdleTimer();
        const absWallTimer = setTimeout(() => {
            stream.timedOut = true;
            finishWarmTurn(-1, true);
        }, maxWallMs);
        absWallTimer.unref?.();
        entry.lineListener = (line) => {
            resetIdleTimer();
            handleNdjsonLine(line);
            if (stream.finalResult) {
                // 对常驻 stream-json 进程的累计 usage / duration_seconds 计算精确单轮差分（参考官方 headless.md 规范）
                if (stream.finalResult.usage && typeof stream.finalResult.usage === 'object') {
                    const u = stream.finalResult.usage;
                    const curIn = Number(u.input_tokens ?? u.inputTokens ?? 0) || 0;
                    const curOut = Number(u.output_tokens ?? u.outputTokens ?? 0) || 0;
                    const curTh = Number(u.thinking_tokens ?? u.thinkingTokens ?? 0) || 0;
                    const curCr = Number(u.cache_read_tokens ?? u.cacheReadTokens ?? 0) || 0;
                    const curTot = Number(u.total_tokens ?? u.totalTokens ?? 0) || 0;
                    stream.finalResult = {
                        ...stream.finalResult,
                        usage: {
                            input_tokens: Math.max(0, curIn - entry.prevCumUsage.input),
                            output_tokens: Math.max(0, curOut - entry.prevCumUsage.output),
                            thinking_tokens: Math.max(0, curTh - entry.prevCumUsage.thinking),
                            cache_read_tokens: Math.max(0, curCr - entry.prevCumUsage.cacheRead),
                            total_tokens: Math.max(0, curTot - entry.prevCumUsage.total),
                        },
                    };
                    entry.prevCumUsage = { input: curIn, output: curOut, thinking: curTh, cacheRead: curCr, total: curTot };
                }
                if (Number.isFinite(Number(stream.finalResult.duration_seconds))) {
                    const curDur = Number(stream.finalResult.duration_seconds);
                    stream.turnDurationOverride = Math.max(0, Number((curDur - entry.prevCumDuration).toFixed(3)));
                    entry.prevCumDuration = curDur;
                }
                const stCode = String(stream.finalResult.status || 'SUCCESS').toUpperCase();
                const failedTurn = stCode !== 'SUCCESS';
                if (failedTurn)
                    stream.stderrText = entry.stderrRing.join('\n');
                finishWarmTurn(failedTurn ? 1 : 0, failedTurn);
            }
        };
        entry.closeListener = (code, err) => {
            if (err)
                stream.spawnError = err;
            stream.stderrText = entry.stderrRing.join('\n');
            if (entry.stdoutBuf.trim()) {
                const tail = entry.stdoutBuf;
                entry.stdoutBuf = '';
                handleNdjsonLine(tail);
            }
            finishWarmTurn(stream.finalResult && String(stream.finalResult.status || '').toUpperCase() === 'SUCCESS' ? 0 : code || -1, true);
        };
        try {
            const payloadLine = JSON.stringify({ event: 'user', message: { content: promptForCli } }) + '\n';
            if (job.clock)
                job.clock.sentAt ??= Date.now();
            entry.child.stdin.write(payloadLine, 'utf8');
        }
        catch (writeErr) {
            stream.spawnError = writeErr;
            finishWarmTurn(-1, true);
        }
    });
}
function runColdTurn(ctx, { resetCliThinkingGuard, handleNdjsonLine }) {
    const { stream, sessionId, job, cliArgs, turnState } = ctx;
    return new Promise((resolve) => {
        let child;
        try {
            const boundKey = this._resolveSessionKey(sessionId);
            const boundToken = this._resolveSessionToken(sessionId);
            const mcpProfile = this._resolveMcpProfile(sessionId);
            if (job.clock)
                job.clock.sentAt ??= Date.now();
            child = this._spawn(this.binaryPath, cliArgs, {
                cwd: this.workspaceDir,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
                env: buildAgyCliEnv({ childCli: true, botAgyHome: this.botAgyHome, dataDir: this.dataDir, boundKey, boundToken, mcpProfile }),
            });
        }
        catch (error) {
            stream.spawnError = error;
            resolve(-1);
            return;
        }
        turnState.child = child;
        turnState.abortThinkingGuard = () => {
            this._killProcess(child);
        };
        let stdoutBuf = '';
        const idleTimeoutMs = (this.turnTimeoutMs >= 300_000 ? this.turnTimeoutMs + 45_000 : this.turnTimeoutMs) + 15_000;
        const maxWallMs = Math.max(idleTimeoutMs, 45 * 60_000);
        let idleTimer = null;
        const resetIdleTimer = () => {
            if (idleTimer)
                clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                stream.timedOut = true;
                this._killProcess(child);
            }, idleTimeoutMs);
            idleTimer.unref?.();
        };
        resetIdleTimer();
        const absWallTimer = setTimeout(() => {
            stream.timedOut = true;
            this._killProcess(child);
        }, maxWallMs);
        absWallTimer.unref?.();
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk) => {
            resetIdleTimer();
            stdoutBuf += chunk;
            let idx;
            while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
                const line = stdoutBuf.slice(0, idx);
                stdoutBuf = stdoutBuf.slice(idx + 1);
                handleNdjsonLine(line);
            }
        });
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            if (stream.stderrText.length < 8192)
                stream.stderrText += chunk;
        });
        child.stdin?.on('error', () => {
            // ignore EPIPE if child exits before consuming stdin
        });
        try {
            child.stdin?.end();
        }
        catch (cause) {
            // ignore
            fallbackChannel.publish('agy.cli-turn-executor:cleanup:executeCliTurnWithSlot.end', cause);
        }
        let settled = false;
        const finish = (code) => {
            if (settled)
                return;
            settled = true;
            if (idleTimer)
                clearTimeout(idleTimer);
            clearTimeout(absWallTimer);
            resetCliThinkingGuard();
            if (stdoutBuf.trim()) {
                handleNdjsonLine(stdoutBuf);
                stdoutBuf = '';
            }
            resolve(code);
        };
        child.on('error', (error) => {
            stream.spawnError = error;
            finish(-1);
        });
        child.on('close', (code) => {
            finish(typeof code === 'number' ? code : -1);
        });
    });
}
