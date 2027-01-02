import path from 'node:path';
import { createModelFallbackGuard } from '../model-fallback-guard.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { TURN_CLOCK } from '../turn-performance.js';
import { archiveClientConversationQuietly } from '../client-ls-runner.js';
import { executeExternalChatTurn, resolveExternalReasoning, resolveExternalTurnModel } from '../external-chat-backend.js';
import { MAX_CLIENT_LS_PROMPT_CHARS, fitPromptWithinBudget, normalizeAgyUsage, noteFirstInput, sanitizeForLive, startInputSample, summarizePromptForLivePreview, } from '../agy/prompt-budget-and-preview.js';
const quickGuards = new WeakMap();
function selectExternalTurn(session, job, provider = 'openai-compat', { isQuotaFallback = false, fallbackReason = '', reuseTurn = null } = {}) {
    const codex = provider === 'codex-cli';
    const effProvider = codex ? provider : provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    const expectedPrefix = codex ? 'ext-codex-' : effProvider === 'gemini-api' ? 'ext-gemini-' : 'ext-openai-';
    const sessionId = session.sessionId;
    const sessionKey = this._resolveSessionKey(sessionId);
    const turnNumber = reuseTurn ? reuseTurn.turnNumber : (session.turnSeq = (session.turnSeq || 0) + 1);
    const turnId = reuseTurn ? reuseTurn.turnId : `t-${sessionId}-${turnNumber}-${Date.now().toString(36)}`;
    const binding = codex ? this.codexBinding(sessionId) : null;
    const baseModel = session.model || this.defaultModel;
    const boundModel = binding?.model || resolveExternalTurnModel(effProvider, this.externalApi, baseModel, { isQuotaFallback });
    // A one-turn override must not rotate or rebind the user's conversation.
    const quick = !codex && job.quickProvider === effProvider && !isQuotaFallback && !reuseTurn && job.guidedWake && job.quickModel && isPrivateSessionKey(sessionKey);
    const candidate = quick ? resolveExternalTurnModel(effProvider, this.externalApi, job.quickModel) : boundModel;
    let guard;
    let turnModel = boundModel;
    if (candidate !== boundModel) {
        let guards = quickGuards.get(this);
        if (!guards)
            quickGuards.set(this, guards = new Map());
        guard = guards.get(effProvider);
        if (!guard)
            guards.set(effProvider, guard = createModelFallbackGuard());
        turnModel = guard.pickModel(candidate, [boundModel]).model;
    }
    const requestedModel = binding?.model || (turnModel === boundModel ? baseModel : job.quickModel);
    const reasoning = effProvider === 'openai-compat' && resolveExternalReasoning(this.externalApi, turnModel);
    const turnEffort = reasoning ? (reasoning.effort === 'off' ? 'none' : reasoning.effort) : (binding?.effort ?? session.effort ?? this.defaultEffort);
    if (session.conversationId &&
        (!String(session.conversationId).startsWith(expectedPrefix) ||
            !(codex ? this.codexChat.has(session.conversationId, binding) : this._externalConvStore.has(session.conversationId)) ||
            (session.conversationModel && session.conversationModel !== boundModel))) {
        const oldConv = session.conversationId;
        if (String(oldConv).startsWith('ext-')) {
            this.codexChat.release(oldConv);
            this._externalConvStore.delete(oldConv);
        }
        else if (!this._hasCustomSpawn) {
            void archiveClientConversationQuietly(oldConv, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
        session.conversationId = null;
        session.conversationModel = null;
        session.convTurns = 0;
        session.lastPromptTokens = 0;
        session.updatedAt = Date.now();
        this._saveState();
    }
    const startedAt = reuseTurn?.startedAt || Date.now();
    const hadExistingConv = Boolean(session.conversationId);
    if (!reuseTurn) {
        startInputSample(job, session, turnModel, startedAt);
    }
    else if (job.clock) {
        Object.assign(job.clock, { model: turnModel, backend: effProvider });
    }
    const promptPreview = summarizePromptForLivePreview(job.promptText, job.promptPreview);
    const promptForExternal = fitPromptWithinBudget(job.promptText, MAX_CLIENT_LS_PROMPT_CHARS);
    if (session.activeTurn?.aborted) {
        session.activeTurn.finished = true;
        if (reuseTurn) {
            const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
            this._emitLive({
                type: 'turn_aborted',
                sessionId,
                turnId,
                model: turnModel,
                effort: turnEffort,
                backend: effProvider,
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
        }
        return;
    }
    return {
        session,
        job,
        reuseTurn,
        fallbackReason,
        isQuotaFallback,
        turnNumber,
        turnId,
        sessionId,
        effProvider,
        turnModel,
        turnEffort,
        promptPreview,
        binding,
        boundModel,
        sessionKey,
        requestedModel,
        promptForExternal,
        guard,
        startedAt,
        hadExistingConv,
    };
}
export function createExternalContext(session, job, provider, options) {
    const selected = selectExternalTurn.call(this, session, job, provider, options);
    if (!selected)
        return;
    const { turnNumber, turnId, sessionId, effProvider, turnModel, reuseTurn, isQuotaFallback, turnEffort, promptPreview, fallbackReason, boundModel } = selected;
    const turnState = {
        turnNumber,
        turnId,
        child: null,
        cancelClientLs: null,
        aborted: false,
        finished: false,
        donePromise: session.activeTurn?.donePromise || null,
    };
    session.activeTurn = turnState;
    session.lastTurnId = turnId;
    this._emitSessionEvent(sessionId, 'model/selection', {
        provider: effProvider,
        model: turnModel,
    });
    if (!reuseTurn) {
        this._emitSessionEvent(sessionId, 'turn/start', {
            turn: turnNumber,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            ...(job.clock ? { [TURN_CLOCK]: job.clock } : {}),
            priority: job.priority,
            guidedWake: job.guidedWake === true,
            ...(job.wakeTiming ? { wakeTiming: { ...job.wakeTiming, enqueuedAt: job.enqueuedAt } } : {}),
        });
        this._emitLive({
            type: 'turn_start',
            sessionId,
            turnId,
            backend: effProvider,
            isQuotaFallback,
            model: turnModel,
            effort: turnEffort,
            conversationId: session.conversationId || null,
            promptPreview,
        });
    }
    else {
        this._emitLive({
            type: 'quota_fallback',
            sessionId,
            turnId,
            fromBackend: reuseTurn.fromBackend || 'antigravity',
            backend: effProvider,
            model: turnModel,
            reason: fallbackReason,
        });
    }
    const streamedTextSteps = new Set();
    let emittedAnyAssistantText = false;
    let emittedAnyUsage = false;
    const maybeUpdateConvId = (cid) => {
        if (typeof cid === 'string' && cid.trim()) {
            const cleanId = cid.trim();
            let dirty = false;
            if (session.conversationId !== cleanId) {
                session.conversationId = cleanId;
                dirty = true;
            }
            if (session.conversationModel !== boundModel) {
                session.conversationModel = boundModel;
                dirty = true;
            }
            if (dirty) {
                session.updatedAt = Date.now();
                this._saveState();
            }
        }
    };
    return { ...selected, progress: { emittedAnyAssistantText, emittedAnyUsage }, turnState, maybeUpdateConvId, streamedTextSteps };
}
function textEvents(ctx) {
    const { maybeUpdateConvId, sessionId, turnId, effProvider, isQuotaFallback, turnModel, turnEffort, turnState, session, streamedTextSteps, turnNumber, } = ctx;
    return {
        onConversationId: maybeUpdateConvId,
        onInit: ({ conversationId, model: initModel }) => {
            this._emitLive({
                type: 'init',
                sessionId,
                turnId,
                backend: effProvider,
                isQuotaFallback,
                model: initModel || turnModel,
                effort: turnEffort,
                conversationId,
            });
        },
        onThinking: (thinkingText) => {
            this._emitLive({
                type: 'thinking_delta',
                sessionId,
                turnId,
                backend: effProvider,
                model: turnModel,
                delta: thinkingText,
            });
        },
        onTextDelta: (delta, stepIndex, fullText) => {
            if (turnState.aborted || session.activeTurn !== turnState || typeof delta !== 'string' || !delta)
                return;
            streamedTextSteps.add(stepIndex);
            this._emitSessionEvent(sessionId, 'assistant/text_delta', {
                turn: turnNumber,
                step: stepIndex,
                backend: effProvider,
                delta,
                fullText: typeof fullText === 'string' ? fullText : delta,
            });
            this._emitLive({
                type: 'text_delta',
                sessionId,
                turnId,
                backend: effProvider,
                model: turnModel,
                delta,
            });
        },
    };
}
function stepsEvents(ctx) {
    const { job, turnId, session, sessionId, turnNumber, effProvider, turnModel, streamedTextSteps, progress } = ctx;
    const emittedToolCalls = new Map();
    const emittedToolResults = new Set();
    return {
        onToolCall: ({ stepIndex, callId, name, args }) => {
            if (job.clock)
                job.clock.tools = true;
            const toolName = String(name || 'external_tool').trim();
            const resolvedCallId = String(callId || `${turnId}-s${stepIndex}`);
            const rawArgs = typeof args === 'string' ? args : JSON.stringify(args ?? {});
            emittedToolCalls.set(stepIndex, { callId: resolvedCallId, toolName });
            session.currentTool = toolName;
            session.updatedAt = Date.now();
            this._emitSessionEvent(sessionId, 'tool/call', {
                turn: turnNumber,
                step: stepIndex,
                backend: effProvider,
                callId: resolvedCallId,
                name: toolName,
                arguments: rawArgs,
            });
            this._emitLive({
                type: 'tool_call',
                sessionId,
                turnId,
                backend: effProvider,
                model: turnModel,
                toolName,
                args: sanitizeForLive(rawArgs),
            });
        },
        onToolResult: ({ stepIndex, callId, name, output, isError, error: toolErr, durationSeconds }) => {
            if (emittedToolResults.has(stepIndex))
                return;
            emittedToolResults.add(stepIndex);
            const rec = emittedToolCalls.get(stepIndex) || {
                callId: String(callId || `${turnId}-s${stepIndex}`),
                toolName: String(name || 'external_tool').trim(),
            };
            if (session.currentTool === rec.toolName)
                session.currentTool = null;
            session.updatedAt = Date.now();
            const displayOutput = String(output ?? toolErr ?? '');
            this._emitSessionEvent(sessionId, 'tool/result', {
                turn: turnNumber,
                step: stepIndex,
                backend: effProvider,
                message: {
                    source: { callId: rec.callId },
                    isError: Boolean(isError),
                    error: isError ? toolErr || displayOutput || 'tool failed' : undefined,
                    content: [{ type: 'text', text: displayOutput, isError: Boolean(isError) }],
                },
            });
            this._emitLive({
                type: 'tool_result',
                sessionId,
                turnId,
                backend: effProvider,
                model: turnModel,
                toolName: rec.toolName,
                output: sanitizeForLive(displayOutput),
                isError: Boolean(isError),
                error: isError ? toolErr || displayOutput : undefined,
                ...(Number.isFinite(Number(durationSeconds)) ? { durationSeconds: Number(durationSeconds) } : {}),
            });
        },
        onAssistantStep: ({ stepIndex, text, model: stepModel, usage, cacheKnown }) => {
            if (text) {
                progress.emittedAnyAssistantText = true;
                if (!streamedTextSteps.has(stepIndex)) {
                    this._emitLive({
                        type: 'text_delta',
                        sessionId,
                        turnId,
                        backend: effProvider,
                        model: stepModel || turnModel,
                        delta: text,
                    });
                }
            }
            const normUsage = normalizeAgyUsage(usage, stepModel || turnModel);
            noteFirstInput(job, normUsage, cacheKnown);
            if (normUsage)
                progress.emittedAnyUsage = true;
            if (text || normUsage) {
                this._emitSessionEvent(sessionId, 'assistant/message', {
                    turn: turnNumber,
                    step: stepIndex,
                    model: stepModel || turnModel,
                    provider: effProvider,
                    usage: normUsage,
                    message: {
                        role: 'assistant',
                        content: text ? [{ type: 'text', text }] : [],
                    },
                });
            }
        },
    };
}
export function buildExternalOptions(ctx) {
    const { job, sessionId, effProvider, session, sessionKey, requestedModel, isQuotaFallback, promptForExternal, turnState } = ctx;
    if (job.recallSignal?.aborted)
        throw new Error('message recalled');
    const stateDir = this.stateFile ? path.dirname(this.stateFile) : '';
    const boundToken = this._resolveSessionToken(sessionId);
    const steps = stepsEvents.call(this, ctx);
    const requestStart = performance.now();
    const options = {
        ...(ctx.binding && { ...ctx.binding, images: job.codexImages, media: job.codexMedia }),
        onInlineHostLookup: this._onInlineHostLookup,
        provider: effProvider,
        extCfg: this.externalApi,
        conversationStore: this._externalConvStore,
        conversationId: session.conversationId || '',
        sessionKey,
        boundToken,
        incomingBiliDmReply: job.incomingBiliDmReply,
        botImages: job.botImages,
        requestedModel,
        isQuotaFallback,
        promptText: boundToken ? promptForExternal.replaceAll(boundToken, '[会话令牌由工具自动绑定]') : promptForExternal,
        workspaceDir: this.workspaceDir,
        stateDir,
        sqliteMemory: this.sqliteMemory,
        timeoutMs: this.turnTimeoutMs,
        turnState,
        timeline: job.clock,
        fetchImpl: this._fetch,
        ...textEvents.call(this, ctx),
        ...steps,
    };
    return { requestStart, options };
}
