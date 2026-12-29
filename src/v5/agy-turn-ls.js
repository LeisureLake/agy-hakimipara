import path from 'node:path';
import { TURN_CLOCK } from '../turn-performance.js';
import { archiveClientConversationQuietly, executeClientLsTurn } from '../client-ls-runner.js';
import { MAX_CLIENT_LS_PROMPT_CHARS, extractToolArgs, fitPromptWithinBudget, normalizeAgyToolName, normalizeAgyUsage, noteFirstInput, sanitizeForLive, startInputSample, summarizePromptForLivePreview, } from '../agy/prompt-budget-and-preview.js';
export function createLsContext(session, job) {
    const sessionId = session.sessionId;
    const turnNumber = (session.turnSeq = (session.turnSeq || 0) + 1);
    const turnId = `t-${sessionId}-${turnNumber}-${Date.now().toString(36)}`;
    const turnModel = session.model || this.defaultModel;
    const turnEffort = session.effort ?? this.defaultEffort;
    // client-ls 会话在服务端强绑定创建时的模型；若目标模型与已绑模型不一致，自动归档旧会话并新建会话，
    // 防止 Claude 等模型额度耗尽后切到 Gemini 仍续聊旧 Claude conversationId。
    if (session.conversationId &&
        (String(session.conversationId).startsWith('ext-') || (session.conversationModel && session.conversationModel !== turnModel))) {
        const oldConvId = session.conversationId;
        const prevBoundModel = session.conversationModel || 'external';
        const isExtOld = String(oldConvId).startsWith('ext-');
        if (isExtOld) {
            this._externalConvStore.delete(oldConvId);
        }
        else if (!this._hasCustomSpawn) {
            void archiveClientConversationQuietly(oldConvId, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
        session.conversationId = null;
        session.conversationModel = null;
        session.convTurns = 0;
        session.lastPromptTokens = 0;
        session.rotationCount = (Number(session.rotationCount) || 0) + 1;
        session.lastRotationReason = isExtOld ? `外部备用会话切回 Client-LS (${turnModel})` : `切换模型 ${prevBoundModel} -> ${turnModel}`;
        session.updatedAt = Date.now();
        this._saveState();
        this.log(`[agy-client] 检测到会话 ${this._resolveSessionKey(sessionId) || sessionId} ${session.lastRotationReason}，已清理旧会话并准备新建会话`);
    }
    const startedAt = Date.now();
    const hadExistingConv = Boolean(session.conversationId);
    startInputSample(job, session, turnModel, startedAt);
    const promptPreview = summarizePromptForLivePreview(job.promptText, job.promptPreview);
    const { botImageGuide: guide = '' } = job;
    const promptForLs = fitPromptWithinBudget(job.promptText, MAX_CLIENT_LS_PROMPT_CHARS - guide.length) + guide;
    if (session.activeTurn?.aborted) {
        session.activeTurn.finished = true;
        return;
    }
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
        provider: 'antigravity',
        model: turnModel,
        reasoningEffort: turnEffort === 'none' ? undefined : turnEffort,
    });
    this._emitSessionEvent(sessionId, 'turn/start', {
        turn: turnNumber,
        turnId,
        ...(job.clock ? { [TURN_CLOCK]: job.clock } : {}),
        priority: job.priority,
        guidedWake: job.guidedWake === true,
        ...(job.wakeTiming ? { wakeTiming: { ...job.wakeTiming, enqueuedAt: job.enqueuedAt } } : {}),
    });
    this._emitLive({
        type: 'turn_start',
        sessionId,
        turnId,
        model: turnModel,
        effort: turnEffort,
        conversationId: session.conversationId || null,
        promptPreview,
    });
    const emittedToolCalls = new Map();
    const emittedToolResults = new Set();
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
            if (session.conversationModel !== turnModel) {
                session.conversationModel = turnModel;
                dirty = true;
            }
            if (dirty) {
                session.updatedAt = Date.now();
                this._saveState();
            }
        }
    };
    return {
        session,
        job,
        progress: { emittedAnyAssistantText, emittedAnyUsage },
        sessionId,
        turnModel,
        turnState,
        promptForLs,
        turnEffort,
        maybeUpdateConvId,
        turnId,
        streamedTextSteps,
        turnNumber,
        emittedToolCalls,
        emittedToolResults,
        startedAt,
        hadExistingConv,
    };
}
function textEvents(ctx) {
    const { session, maybeUpdateConvId, sessionId, turnId, turnModel, turnEffort, turnState, streamedTextSteps, turnNumber } = ctx;
    return {
        onConversationId: (cid) => {
            session._lastClientLsHotAt = Date.now();
            maybeUpdateConvId(cid);
        },
        onInit: ({ conversationId, model: initModel }) => {
            this._emitLive({
                type: 'init',
                sessionId,
                turnId,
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
                delta,
                fullText: typeof fullText === 'string' ? fullText : delta,
            });
            this._emitLive({
                type: 'text_delta',
                sessionId,
                turnId,
                model: turnModel,
                delta,
            });
        },
    };
}
function stepsEvents(ctx) {
    const { job, turnId, emittedToolCalls, session, sessionId, turnNumber, turnModel, emittedToolResults, streamedTextSteps, progress } = ctx;
    return {
        onToolCall: (stepIndex, rawToolName, toolInfo) => {
            if (job.clock)
                job.clock.tools = true;
            const normalizedToolName = normalizeAgyToolName(rawToolName, toolInfo);
            const callId = `${turnId}-s${stepIndex}`;
            const rawArgs = extractToolArgs(rawToolName, toolInfo);
            emittedToolCalls.set(stepIndex, { callId, toolName: normalizedToolName });
            session.currentTool = normalizedToolName;
            session.updatedAt = Date.now();
            this._emitSessionEvent(sessionId, 'tool/call', {
                turn: turnNumber,
                step: stepIndex,
                callId,
                name: normalizedToolName,
                arguments: rawArgs,
            });
            this._emitLive({
                type: 'tool_call',
                sessionId,
                turnId,
                model: turnModel,
                toolName: normalizedToolName,
                args: sanitizeForLive(rawArgs),
            });
        },
        onToolResult: (stepIndex, rawToolName, toolInfo, isError) => {
            if (emittedToolResults.has(stepIndex))
                return;
            emittedToolResults.add(stepIndex);
            const rec = emittedToolCalls.get(stepIndex) || {
                callId: `${turnId}-s${stepIndex}`,
                toolName: normalizeAgyToolName(rawToolName, toolInfo),
            };
            if (session.currentTool === rec.toolName)
                session.currentTool = null;
            session.updatedAt = Date.now();
            const displayOutput = String(toolInfo?.output ?? toolInfo?.error ?? '');
            this._emitSessionEvent(sessionId, 'tool/result', {
                turn: turnNumber,
                step: stepIndex,
                message: {
                    source: { callId: rec.callId },
                    isError: Boolean(isError),
                    error: isError ? toolInfo?.error || displayOutput || 'tool failed' : undefined,
                    content: [{ type: 'text', text: displayOutput, isError: Boolean(isError) }],
                },
            });
            this._emitLive({
                type: 'tool_result',
                sessionId,
                turnId,
                model: turnModel,
                toolName: rec.toolName,
                output: sanitizeForLive(displayOutput),
                isError: Boolean(isError),
                error: isError ? toolInfo?.error || displayOutput : undefined,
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
                    provider: 'antigravity',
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
export function buildLsOptions(ctx, standbyBootstrap, standbyCascadeConfig) {
    const { job, session, sessionId, turnModel, promptForLs, turnEffort, turnState } = ctx;
    if (job.recallSignal?.aborted)
        throw new Error('message recalled');
    const stateDir = this.stateFile ? path.dirname(this.stateFile) : '';
    const hotLookupContinuation = Boolean(job.lookupContinuation && session._lastClientLsHotAt && Date.now() - session._lastClientLsHotAt < 15_000);
    return {
        hotLookupContinuation,
        perf: this.perf,
        hasForegroundWaiter: () => this._globalSlotWaiters.some((w) => w && !w.isBackground && !w.settled),
        timeline: job.clock,
        workspaceDir: this.workspaceDir,
        stateDir,
        conversationId: session.conversationId,
        sessionKey: this._resolveSessionKey(sessionId),
        model: turnModel,
        promptText: promptForLs,
        guidedWake: job.guidedWake === true,
        rawEnvelope: job.rawEnvelope === true,
        ...(job.registerSandbox !== undefined ? { registerSandbox: Boolean(job.registerSandbox) } : {}),
        timeoutMs: this.turnTimeoutMs,
        maxThinkingMs: this.maxThinkingMs,
        maxThinkingChars: this.maxThinkingChars,
        firstOutputStallTimeoutMs: this.firstOutputStallTimeoutMs,
        reasoningEffort: turnEffort,
        contextPromptTokens: Number(session.lastPromptTokens) || 0,
        toolStallTimeoutMs: this.toolStallTimeoutMs,
        toolStallSlowTimeoutMs: this.toolStallSlowTimeoutMs,
        standbyBootstrap,
        standbyCascadeConfig,
        turnState,
        fetchImpl: this._fetch,
        homeDir: this._homeDir,
        log: this.log,
        ...textEvents.call(this, ctx),
        ...stepsEvents.call(this, ctx),
    };
}
export function reportLsFailure(ctx, error, finishRecall) {
    const { turnState, startedAt, job, sessionId, turnId, turnNumber, turnModel, emittedToolCalls, session, hadExistingConv, turnEffort, progress } = ctx;
    turnState.finished = true;
    const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
    const errMsg = error?.message || String(error);
    if (job.recallSignal?.aborted)
        return finishRecall(this, sessionId, turnId, turnNumber, 'client-ls', turnModel, durationSeconds);
    const toolStallTripped = Boolean(error?.toolStallTripped);
    const firstOutputStallTripped = Boolean(error?.firstOutputStallTripped);
    const fbFromLs = !toolStallTripped && !firstOutputStallTripped && !error?.thinkingGuardTripped && !error?.timedOut
        ? this._canSeamlessFallbackToExternal(errMsg, {
            emittedToolCallsCount: emittedToolCalls.size,
            emittedAnyAssistantText: progress.emittedAnyAssistantText,
            aborted: turnState.aborted,
        })
        : '';
    if (fbFromLs) {
        const prevConvId = session.conversationId;
        if (prevConvId && !String(prevConvId).startsWith('ext-') && !this._hasCustomSpawn) {
            void archiveClientConversationQuietly(prevConvId, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
        this._tripQuotaFallbackCircuit(errMsg);
        session.conversationId = null;
        session.conversationModel = null;
        session.convTurns = 0;
        session.lastPromptTokens = 0;
        session.lastBackend = fbFromLs;
        session.updatedAt = Date.now();
        this._saveState();
        this.log(`[agy-client] ⚡ Antigravity (client-ls) 配额耗尽/限流 (${errMsg.slice(0, 120)})，本轮自动切换至 ${fbFromLs} 继续回复`);
        return this._runTurnViaExternalApi(session, job, fbFromLs, {
            isQuotaFallback: true,
            fallbackReason: errMsg.slice(0, 180),
            reuseTurn: { turnNumber, turnId, startedAt, fromBackend: 'client-ls' },
        });
    }
    const isThirdPartyQuotaOnGemini = !toolStallTripped &&
        hadExistingConv &&
        Boolean(session.conversationId) &&
        /third[-_\s]?party\s+quota|please\s+switch\s+to\s+gemini/i.test(errMsg) &&
        /gemini|flash/i.test(turnModel);
    if (isThirdPartyQuotaOnGemini) {
        const staleConvId = session.conversationId;
        if (!this._hasCustomSpawn) {
            void archiveClientConversationQuietly(staleConvId, {
                fetchImpl: this._fetch,
                homeDir: this._homeDir,
            });
        }
        session.conversationId = null;
        session.conversationModel = null;
        session.convTurns = 0;
        session.lastPromptTokens = 0;
        session.rotationCount = (Number(session.rotationCount) || 0) + 1;
        session.lastRotationReason = '第三方模型 429 配额耗尽，自动解绑旧会话并切换至当前模型';
        session.updatedAt = Date.now();
        this._saveState();
        this.log(`[agy-client] 会话 ${this._resolveSessionKey(sessionId) || sessionId} 续聊旧 conversationId (${staleConvId}) 命中第三方模型 429 配额上限，已自动归档并解绑旧会话，下一轮将使用当前模型 (${turnModel}) 重建且不触发全局熔断`);
    }
    else if (!toolStallTripped && !firstOutputStallTripped) {
        this._tripCircuitIfMatched(errMsg);
    }
    this._emitLive({
        type: 'turn_error',
        sessionId,
        turnId,
        model: turnModel,
        effort: turnEffort,
        conversationId: session.conversationId,
        status: toolStallTripped
            ? 'TOOL_STALL'
            : firstOutputStallTripped
                ? 'FIRST_OUTPUT_STALL'
                : error?.thinkingGuardTripped
                    ? 'THINKING_GUARD'
                    : error?.timedOut
                        ? 'TIMEOUT'
                        : 'ERROR',
        durationSeconds,
        error: errMsg,
    });
    this._emitSessionEvent(sessionId, 'turn/end', {
        turn: turnNumber,
        turnId,
        backend: 'client-ls',
        reason: {
            kind: 'error',
            message: errMsg,
            thinkingGuardTripped: Boolean(error?.thinkingGuardTripped),
            toolStallTripped,
            firstOutputStallTripped,
            error: {
                message: errMsg,
                thinkingGuardTripped: Boolean(error?.thinkingGuardTripped),
                toolStallTripped,
                firstOutputStallTripped,
            },
        },
    });
}
