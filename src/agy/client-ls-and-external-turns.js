import { fallbackChannel } from '../runtime-error-telemetry.js';
import { archiveClientConversationQuietly, executeClientLsTurn } from '../client-ls-runner.js';
import { executeExternalChatTurn } from '../external-chat-backend.js';
import { finishInputSample, normalizeAgyUsage, recentCacheRatio } from './prompt-budget-and-preview.js';
import { probeTranscriptLastPromptTokensAsync } from '../client-ls/conversation-archiver.js';
/**
 * Client-LS 内置引擎与外部 OpenAI/Gemini API 回合执行器 (src/agy/client-ls-and-external-turns.js)
 *
 * 从 src/agy-client.js 拆出的独立回合执行层（绑定 AgyApiClient 实例上下文调用）。
 */
function bindRecall(signal, state) {
    const abort = () => {
        if (state.finished)
            return;
        state.aborted = true;
        Promise.resolve(state.cancelClientLs?.()).catch((cause) => fallbackChannel.publish('agy.client-ls-and-external-turns:cleanup:abort.resolve', cause));
    };
    signal?.addEventListener('abort', abort, { once: true });
    return () => signal?.removeEventListener('abort', abort);
}
function finishRecall(client, sessionId, turnId, turn, backend, model, durationSeconds) {
    client._emitLive({ type: 'turn_aborted', sessionId, turnId, backend, model, status: 'ABORTED', durationSeconds });
    client._emitSessionEvent(sessionId, 'turn/end', { turn, turnId, backend, reason: { kind: 'aborted', message: 'message recalled' } });
}
import { createLsContext, buildLsOptions, reportLsFailure } from '../v5/agy-turn-ls.js';
async function resolveTurnTokens(host, ctx, reported) {
    const { session, job, turnState } = ctx;
    const count = Number(reported);
    if (Number.isFinite(count) && count > 0)
        return count;
    const cid = session.conversationId, home = host._homeDir;
    if (!cid || host._hasCustomSpawn || turnState.aborted)
        return 0;
    const value = await probeTranscriptLastPromptTokensAsync(cid, home);
    if (session.conversationId !== cid || home !== host._homeDir || job.recallSignal?.aborted ||
        (host._sessions && host._sessions.get(session.sessionId) !== session))
        turnState.aborted = true;
    return value;
}
export async function executeClientLsTurnMethod(session, job) {
    const ctx = createLsContext.call(this, session, job);
    if (!ctx)
        return;
    const { sessionId, turnModel, turnState, startedAt, turnId, turnEffort, turnNumber, hadExistingConv, progress } = ctx;
    if (!session.conversationId && !this._hasCustomSpawn) {
        let lsStandby = this._standbyClientLsCascades.get(sessionId);
        if (!lsStandby && this._standbyClientLsInFlight.has(sessionId)) {
            try {
                await this._standbyClientLsInFlight.get(sessionId);
            }
            catch (cause) {
                fallbackChannel.publish('agy.client-ls-and-external-turns:fallback:executeClientLsTurnMethod.access', cause);
            }
            lsStandby = this._standbyClientLsCascades.get(sessionId);
        }
        if (lsStandby) {
            this._takeLsStandby(sessionId);
            const freshEnough = Date.now() - (Number(lsStandby.createdAt) || 0) < 25 * 60_000;
            if (lsStandby.cascadeId && freshEnough && (!lsStandby.requestedModel || lsStandby.requestedModel === turnModel)) {
                session.conversationId = lsStandby.cascadeId;
                session.conversationModel = turnModel;
                session._standbyBootstrapPending = true;
                session._standbyCascadeConfig = lsStandby.cascadeConfig || null;
                session.updatedAt = Date.now();
                this._saveState();
            }
            else if (lsStandby.cascadeId) {
                void archiveClientConversationQuietly(lsStandby.cascadeId, {
                    fetchImpl: this._fetch,
                    homeDir: this._homeDir,
                });
            }
        }
    }
    const standbyBootstrap = Boolean(session._standbyBootstrapPending && session.conversationId);
    const standbyCascadeConfig = standbyBootstrap ? session._standbyCascadeConfig || null : null;
    if (standbyBootstrap) {
        session._standbyBootstrapPending = false;
        session._standbyCascadeConfig = null;
    }
    const releaseRecall = bindRecall(job.recallSignal, turnState);
    try {
        const result = await executeClientLsTurn(buildLsOptions.call(this, ctx, standbyBootstrap, standbyCascadeConfig));
        const stepCtx = await resolveTurnTokens(this, ctx, result?.lastStepPromptTokens);
        if (session.activeTurn !== turnState || session.turnSeq !== turnNumber)
            return;
        turnState.finished = true;
        const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
        if (turnState.aborted) {
            this._emitLive({
                type: 'turn_aborted',
                sessionId,
                turnId,
                model: turnModel,
                effort: turnEffort,
                conversationId: session.conversationId,
                status: 'ABORTED',
                durationSeconds,
            });
            this._emitSessionEvent(sessionId, 'turn/end', {
                turn: turnNumber,
                turnId,
                backend: 'client-ls',
                reason: { kind: 'aborted', message: 'turn aborted by user or session reset' },
            });
            return;
        }
        const finalTurnModel = result?.model || turnModel;
        const normFinalUsage = normalizeAgyUsage(result?.usage, finalTurnModel);
        if (stepCtx > 0)
            session.lastPromptTokens = stepCtx;
        session.lastCacheRatio = recentCacheRatio(normFinalUsage);
        finishInputSample(session, job, hadExistingConv);
        session.convTurns = (Number(session.convTurns) || 0) + 1;
        session.lastTurnEndedAt = Date.now();
        const needSeedFlush = Boolean(this.stateFile && !this._stateFileSeeded);
        this._saveState();
        if ((result?.response && !progress.emittedAnyAssistantText) || (normFinalUsage && !progress.emittedAnyUsage)) {
            this._emitSessionEvent(sessionId, 'assistant/message', {
                turn: turnNumber,
                step: 99,
                model: finalTurnModel,
                provider: 'antigravity',
                usage: !progress.emittedAnyUsage ? normFinalUsage : undefined,
                message: {
                    role: 'assistant',
                    content: result?.response && !progress.emittedAnyAssistantText ? [{ type: 'text', text: result.response }] : [],
                },
            });
        }
        if (needSeedFlush) {
            await this.flushStateAsync();
        }
        this._emitLive({
            type: 'turn_end',
            sessionId,
            turnId,
            model: finalTurnModel,
            effort: turnEffort,
            conversationId: session.conversationId,
            status: 'SUCCESS',
            durationSeconds,
            backend: 'client-ls',
            timings: result?.timings || undefined,
            response: result?.response || '',
            usage: normFinalUsage || undefined,
        });
        this._emitSessionEvent(sessionId, 'turn/end', {
            turn: turnNumber,
            turnId,
            backend: 'client-ls',
            timings: result?.timings || null,
            reason: { kind: 'completed' },
        });
    }
    catch (error) {
        return reportLsFailure.call(this, ctx, error, finishRecall);
    }
    finally {
        releaseRecall();
    }
}
import { createExternalContext, buildExternalOptions } from '../v5/agy-turn-external.js';
export async function executeExternalApiTurnMethod(session, job, provider = 'openai-compat', { isQuotaFallback = false, fallbackReason = '', reuseTurn = null } = {}) {
    const ctx = createExternalContext.call(this, session, job, provider, { isQuotaFallback, fallbackReason, reuseTurn });
    if (!ctx)
        return;
    const { turnState, turnModel, boundModel, guard, startedAt, sessionId, turnId, effProvider, turnEffort, turnNumber, hadExistingConv, progress } = ctx;
    const releaseRecall = bindRecall(job.recallSignal, turnState);
    try {
        const { requestStart, options } = buildExternalOptions.call(this, ctx);
        const run = provider === 'codex-cli' ? this.codexChat.run.bind(this.codexChat) : executeExternalChatTurn;
        const result = await run(options).then((result) => {
            if (!turnState.aborted && turnModel !== boundModel) {
                guard.recordResult(turnModel, { elapsedMs: performance.now() - requestStart });
            }
            return result;
        }, (error) => {
            if (!turnState.aborted && turnModel !== boundModel) {
                guard.recordResult(turnModel, {
                    elapsedMs: performance.now() - requestStart,
                    failed: true,
                    timedOut: /timed?\s*out/i.test(String(error?.message)),
                });
            }
            throw error;
        });
        turnState.finished = true;
        const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
        if (turnState.aborted) {
            this._emitLive({
                type: 'turn_aborted',
                sessionId,
                turnId,
                backend: effProvider,
                model: turnModel,
                effort: turnEffort,
                conversationId: session.conversationId,
                status: 'ABORTED',
                durationSeconds,
            });
            this._emitSessionEvent(sessionId, 'turn/end', {
                turn: turnNumber,
                turnId,
                backend: effProvider,
                reason: { kind: 'aborted', message: 'turn aborted by user or session reset' },
            });
            return;
        }
        const finalTurnModel = result?.model || turnModel;
        const normFinalUsage = normalizeAgyUsage(result?.usage, finalTurnModel);
        const stepCtx = Number(result?.lastStepPromptTokens) || 0;
        if (stepCtx > 0)
            session.lastPromptTokens = stepCtx;
        session.lastCacheRatio = recentCacheRatio(normFinalUsage);
        finishInputSample(session, job, hadExistingConv);
        session.convTurns = (Number(session.convTurns) || 0) + 1;
        session.lastTurnEndedAt = Date.now();
        const needSeedFlush = Boolean(this.stateFile && !this._stateFileSeeded);
        this._saveState();
        if ((result?.response && !progress.emittedAnyAssistantText) || (normFinalUsage && !progress.emittedAnyUsage)) {
            this._emitSessionEvent(sessionId, 'assistant/message', {
                turn: turnNumber,
                step: 99,
                model: finalTurnModel,
                provider: effProvider,
                usage: !progress.emittedAnyUsage ? normFinalUsage : undefined,
                message: {
                    role: 'assistant',
                    content: result?.response && !progress.emittedAnyAssistantText ? [{ type: 'text', text: result.response }] : [],
                },
            });
        }
        if (needSeedFlush) {
            await this.flushStateAsync();
        }
        this._emitLive({
            type: 'turn_end',
            sessionId,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            model: finalTurnModel,
            effort: turnEffort,
            conversationId: session.conversationId,
            status: 'SUCCESS',
            durationSeconds,
            timings: result?.timings || undefined,
            response: result?.response || '',
            usage: normFinalUsage || undefined,
        });
        this._emitSessionEvent(sessionId, 'turn/end', {
            turn: turnNumber,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            timings: result?.timings || null,
            reason: { kind: 'completed' },
        });
    }
    catch (caught) {
        const error = caught;
        turnState.finished = true;
        const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
        if (job.recallSignal?.aborted)
            return finishRecall(this, sessionId, turnId, turnNumber, effProvider, turnModel, durationSeconds);
        const errMsg = error?.message || String(error);
        this._emitLive({
            type: 'turn_error',
            sessionId,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            model: turnModel,
            effort: turnEffort,
            conversationId: session.conversationId,
            status: 'ERROR',
            durationSeconds,
            error: errMsg,
        });
        this._emitSessionEvent(sessionId, 'turn/end', {
            turn: turnNumber,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            reason: {
                kind: 'error',
                message: errMsg,
                error: { message: errMsg },
            },
        });
    }
    finally {
        releaseRecall();
    }
}
