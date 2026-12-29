import { TURN_CLOCK } from '../turn-performance.js';
import { AGY_ACCEPTED_EFFORT_OPTIONS, MODEL_HAS_EFFORT_SUFFIX_RE, extractToolArgs, finishInputSample, normalizeAgyToolName, normalizeAgyUsage, noteFirstInput, recentCacheRatio, sanitizeForLive, startInputSample, summarizePromptForLivePreview, } from '../agy/prompt-budget-and-preview.js';
export function createCliTurn(session, job, isRetryWithoutConversation, sessionId, turnNumber, turnId, turnModel) {
    const turnEffort = session.effort ?? this.defaultEffort;
    const startedAt = Date.now();
    const hadExistingConv = Boolean(session.conversationId);
    startInputSample(job, session, turnModel, startedAt);
    const promptPreview = summarizePromptForLivePreview(job.promptText, job.promptPreview);
    const usedConversationId = session.conversationId || null;
    if (job.clock)
        job.clock.fresh = !usedConversationId;
    const isPrivateKey = /(?:^|:)private:/i.test(String(session.sessionKey || this.resolveKey?.(sessionId) || ''));
    const MAX_CLI_PROMPT_CHARS = isPrivateKey ? 36000 : 24000;
    const textForCli = job.promptText.length > MAX_CLI_PROMPT_CHARS
        ? `${job.promptText.slice(0, MAX_CLI_PROMPT_CHARS)}\n\n[提示：上下文过长已截断，未读消息请调用 qq_get_unread_messages 读取]`
        : job.promptText;
    const { botImageGuide = '' } = job;
    const promptForCli = textForCli + botImageGuide;
    const cliArgs = ['--output-format', 'stream-json', '--model', turnModel];
    // 模型 ID 已携带强度后缀（如 -low/-medium/-high/-xhigh/-max）时不重复传 --effort，避免 agy.exe 冲突报错
    if (!MODEL_HAS_EFFORT_SUFFIX_RE.test(turnModel) && turnEffort && AGY_ACCEPTED_EFFORT_OPTIONS.includes(turnEffort)) {
        cliArgs.push('--effort', turnEffort);
    }
    if (usedConversationId) {
        cliArgs.push('--conversation', usedConversationId);
    }
    cliArgs.push('--dangerously-skip-permissions', '--disable-slash-commands');
    if (Number.isFinite(this.turnTimeoutMs) && this.turnTimeoutMs > 0) {
        const secs = Math.max(10, Math.ceil(this.turnTimeoutMs / 1000));
        cliArgs.push('--print-timeout', `${secs}s`);
    }
    // agy.exe 的 --print/-p 必须显式绑定值且不消费 stdin，使用 --print=<text> 传递多行提示词
    cliArgs.push(`--print=${promptForCli}`);
    const turnState = {
        cancelClientLs: null,
        turnNumber,
        turnId,
        child: null,
        aborted: false,
        finished: false,
        donePromise: session.activeTurn?.donePromise || null,
    };
    session.activeTurn = turnState;
    session.lastTurnId = turnId;
    if (!isRetryWithoutConversation) {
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
            conversationId: usedConversationId,
            promptPreview,
        });
    }
    const stepTextByIndex = new Map();
    const emittedAssistantSteps = new Set();
    const emittedToolCalls = new Map(); // stepIndex -> { callId, toolName }
    const emittedToolResults = new Set();
    const emittedAnyAssistantText = false;
    const emittedAnyUsage = false;
    const lastCliPromptTokens = 0;
    const finalResult = null;
    const stderrText = '';
    let spawnError = null;
    const timedOut = false;
    const thinkingGuardReason = '';
    const cliThinkingStartAt = 0;
    const cliThinkingChars = 0;
    const cliThinkingTimer = null;
    const turnDurationOverride = null;
    return {
        session,
        job,
        sessionId,
        turnId,
        turnNumber,
        turnModel,
        turnState,
        turnEffort,
        usedConversationId,
        promptForCli,
        cliArgs,
        startedAt,
        hadExistingConv,
        stream: {
            cliThinkingStartAt,
            cliThinkingChars,
            cliThinkingTimer,
            thinkingGuardReason,
            emittedToolCalls,
            stepTextByIndex,
            emittedToolResults,
            emittedAssistantSteps,
            lastCliPromptTokens,
            emittedAnyAssistantText,
            emittedAnyUsage,
            finalResult,
            spawnError,
            stderrText,
            timedOut,
            turnDurationOverride,
        },
    };
}
export function createCliStream(ctx) {
    const { stream, turnModel, job, sessionId, turnId, turnEffort, session, turnState, turnNumber } = ctx;
    const guards = createCliGuards.call(this, ctx);
    const { maybeUpdateConversationId, tripCliThinkingGuard, resetCliThinkingGuard } = guards;
    const reportStep = createCliStepReporter.call(this, ctx, guards);
    const handleNdjsonLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{'))
            return;
        let msg;
        try {
            msg = JSON.parse(trimmed);
        }
        catch {
            return;
        }
        if (!msg || typeof msg !== 'object')
            return;
        if (msg.event === 'init') {
            const convId = msg.conversation_id || msg.init?.conversation_id || null;
            maybeUpdateConversationId(convId);
            const initModel = msg.init?.model || turnModel;
            if (job.clock)
                job.clock.model = initModel;
            this._emitLive({
                type: 'init',
                sessionId,
                turnId,
                model: initModel,
                effort: turnEffort,
                conversationId: session.conversationId || convId,
            });
            return;
        }
        if (msg.event === 'step_update' && msg.step_update && typeof msg.step_update === 'object') {
            const su = msg.step_update;
            maybeUpdateConversationId(su.conversation_id || msg.conversation_id);
            const index = Number(su.step_index);
            const stepIndex = Number.isFinite(index) ? index : 0;
            const stepType = String(su.step_type || '');
            const state = String(su.state || '').toUpperCase();
            if (typeof su.thinking_delta === 'string' && su.thinking_delta.length > 0) {
                this._emitLive({
                    type: 'thinking_delta',
                    sessionId,
                    turnId,
                    model: turnModel,
                    delta: su.thinking_delta,
                });
                if (!stream.cliThinkingStartAt) {
                    stream.cliThinkingStartAt = Date.now();
                    if (this.maxThinkingMs > 0) {
                        stream.cliThinkingTimer = setTimeout(tripCliThinkingGuard, this.maxThinkingMs);
                        stream.cliThinkingTimer.unref?.();
                    }
                }
                stream.cliThinkingChars += su.thinking_delta.length;
                if ((this.maxThinkingChars > 0 && stream.cliThinkingChars >= this.maxThinkingChars) ||
                    (this.maxThinkingMs > 0 && Date.now() - stream.cliThinkingStartAt >= this.maxThinkingMs)) {
                    tripCliThinkingGuard();
                    return;
                }
            }
            if (!turnState.aborted && session.activeTurn === turnState && typeof su.text_delta === 'string' && su.text_delta.length > 0) {
                resetCliThinkingGuard();
                if (job.clock && su.text_delta.trim())
                    job.clock.textAt ??= Date.now();
                const prev = stream.stepTextByIndex.get(stepIndex) || '';
                const nextFull = prev + su.text_delta;
                stream.stepTextByIndex.set(stepIndex, nextFull);
                this._emitSessionEvent(sessionId, 'assistant/text_delta', {
                    turn: turnNumber,
                    step: stepIndex,
                    delta: su.text_delta,
                    fullText: nextFull,
                });
                this._emitLive({
                    type: 'text_delta',
                    sessionId,
                    turnId,
                    model: turnModel,
                    delta: su.text_delta,
                });
            }
            reportStep(su, stepType, stepIndex, state);
            return;
        }
        if (msg.event === 'result' && msg.result && typeof msg.result === 'object') {
            stream.finalResult = msg.result;
            // Some CLI builds return the entire response only in the final frame.
            if (job.clock &&
                !turnState.aborted &&
                session.activeTurn === turnState &&
                String(stream.finalResult.status || 'SUCCESS').toUpperCase() === 'SUCCESS' &&
                typeof stream.finalResult.response === 'string' &&
                stream.finalResult.response.trim()) {
                job.clock.textAt ??= Date.now();
            }
            maybeUpdateConversationId(stream.finalResult.conversation_id || msg.conversation_id);
        }
    };
    return { resetCliThinkingGuard, handleNdjsonLine };
}
function createCliGuards(ctx) {
    const { stream, turnState, session, turnModel, turnId, sessionId, turnNumber } = ctx;
    const resetCliThinkingGuard = () => {
        stream.cliThinkingStartAt = 0;
        stream.cliThinkingChars = 0;
        if (stream.cliThinkingTimer) {
            clearTimeout(stream.cliThinkingTimer);
            stream.cliThinkingTimer = null;
        }
    };
    const tripCliThinkingGuard = () => {
        if (stream.thinkingGuardReason)
            return;
        const elapsedSec = stream.cliThinkingStartAt ? Number(((Date.now() - stream.cliThinkingStartAt) / 1000).toFixed(1)) : 0;
        stream.thinkingGuardReason = `单步思考超过防卡死上限（${stream.cliThinkingChars} 字 / ${elapsedSec}s），已自动中止思考避免卡死`;
        if (stream.cliThinkingTimer) {
            clearTimeout(stream.cliThinkingTimer);
            stream.cliThinkingTimer = null;
        }
        this.log(`[agy-client] 🛡️ ${stream.thinkingGuardReason}`);
        turnState.abortThinkingGuard?.(stream.thinkingGuardReason);
    };
    const maybeUpdateConversationId = (convId) => {
        if (typeof convId === 'string' && convId.trim()) {
            const cleanId = convId.trim();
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
    const emitToolCallForStep = (stepIndex, rawToolName, toolInfo) => {
        if (stream.emittedToolCalls.has(stepIndex))
            return stream.emittedToolCalls.get(stepIndex);
        const normalizedToolName = normalizeAgyToolName(rawToolName, toolInfo);
        const callId = `${turnId}-s${stepIndex}`;
        const rawArgs = extractToolArgs(rawToolName, toolInfo);
        const record = { callId, toolName: normalizedToolName };
        stream.emittedToolCalls.set(stepIndex, record);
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
        return record;
    };
    return { maybeUpdateConversationId, tripCliThinkingGuard, resetCliThinkingGuard, emitToolCallForStep };
}
const hasMcpTarget = (params) => Boolean(params && (params.ServerName || params.serverName || params.ToolName || params.toolName));
function createCliStepReporter(ctx, { resetCliThinkingGuard, emitToolCallForStep }) {
    const { stream, job, session, sessionId, turnNumber, turnId, turnModel } = ctx;
    const reportStep = (su, stepType, stepIndex, state) => {
        if (stepType === 'tool') {
            if (job.clock)
                job.clock.tools = true;
            const rawToolName = String(su.tool_name || su.tool_info?.name || '');
            const toolInfo = su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : {};
            const hasMcpParams = rawToolName !== 'call_mcp_tool' || hasMcpTarget(toolInfo.parameters);
            if (state === 'ACTIVE') {
                resetCliThinkingGuard();
                if (rawToolName && hasMcpParams) {
                    emitToolCallForStep(stepIndex, rawToolName, toolInfo);
                }
            }
            else if (state === 'DONE' || state === 'ERROR') {
                resetCliThinkingGuard();
                const callRec = emitToolCallForStep(stepIndex, rawToolName, toolInfo);
                if (!stream.emittedToolResults.has(stepIndex)) {
                    stream.emittedToolResults.add(stepIndex);
                    if (session.currentTool === callRec.toolName) {
                        session.currentTool = null;
                    }
                    session.updatedAt = Date.now();
                    const isError = state === 'ERROR' || Boolean(toolInfo.error);
                    const errMessage = toolInfo.error
                        ? typeof toolInfo.error === 'string'
                            ? toolInfo.error
                            : String(toolInfo.error.message || toolInfo.error.type || 'tool error')
                        : '';
                    const rawOutput = toolInfo.output !== undefined ? (typeof toolInfo.output === 'string' ? toolInfo.output : JSON.stringify(toolInfo.output)) : '';
                    const displayOutput = rawOutput || errMessage;
                    this._emitSessionEvent(sessionId, 'tool/result', {
                        turn: turnNumber,
                        step: stepIndex,
                        message: {
                            source: { callId: callRec.callId },
                            isError,
                            error: isError ? errMessage || displayOutput || 'tool failed' : undefined,
                            content: [
                                {
                                    type: 'text',
                                    text: displayOutput,
                                    isError,
                                },
                            ],
                        },
                    });
                    this._emitLive({
                        type: 'tool_result',
                        sessionId,
                        turnId,
                        model: turnModel,
                        toolName: callRec.toolName,
                        output: sanitizeForLive(displayOutput),
                        isError,
                        error: isError ? errMessage || displayOutput : undefined,
                        durationSeconds: Number.isFinite(Number(su.duration_seconds)) ? Number(su.duration_seconds) : undefined,
                    });
                }
            }
            return;
        }
        if (stepType === 'agent_response' && state === 'DONE' && !stream.emittedAssistantSteps.has(stepIndex)) {
            stream.emittedAssistantSteps.add(stepIndex);
            const text = stream.stepTextByIndex.get(stepIndex) || '';
            const normUsage = normalizeAgyUsage(su.usage, turnModel);
            noteFirstInput(job, normUsage, (su.usage?.cache_read_tokens ?? su.usage?.cacheReadTokens) != null);
            if (normUsage) {
                const stepCtx = (Number(normUsage.inputTokens) || 0) + (Number(normUsage.cacheReadTokens) || 0);
                if (stepCtx > 0)
                    stream.lastCliPromptTokens = stepCtx;
            }
            if (text || normUsage) {
                if (text)
                    stream.emittedAnyAssistantText = true;
                if (normUsage)
                    stream.emittedAnyUsage = true;
                this._emitSessionEvent(sessionId, 'assistant/message', {
                    turn: turnNumber,
                    step: stepIndex,
                    model: turnModel,
                    provider: 'antigravity',
                    usage: normUsage,
                    message: {
                        role: 'assistant',
                        content: text ? [{ type: 'text', text }] : [],
                    },
                });
            }
        }
        return;
    };
    return reportStep;
}
export async function finishCliTurn(ctx, exitCode, resultStatus, resultErrorText, durationSeconds) {
    const { stream, turnState, sessionId, turnId, turnModel, turnEffort, session, turnNumber, job, hadExistingConv } = ctx;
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
            backend: 'agy-cli',
            reason: { kind: 'aborted', message: 'turn aborted by user or session reset' },
        });
        return;
    }
    const resultResponse = typeof stream.finalResult?.response === 'string' ? stream.finalResult.response : '';
    const normFinalUsage = normalizeAgyUsage(stream.finalResult?.usage, turnModel);
    // Emit assistant/message from final result if not already emitted at step level (prevents duplicate text/usage)
    if ((resultResponse && !stream.emittedAnyAssistantText) || (normFinalUsage && !stream.emittedAnyUsage)) {
        const content = resultResponse && !stream.emittedAnyAssistantText ? [{ type: 'text', text: resultResponse }] : [];
        const finalStep = Math.max(1, stream.emittedAssistantSteps.size + stream.emittedToolCalls.size + 1);
        this._emitSessionEvent(sessionId, 'assistant/message', {
            turn: turnNumber,
            step: finalStep,
            model: turnModel,
            provider: 'antigravity',
            usage: !stream.emittedAnyUsage ? normFinalUsage : undefined,
            message: {
                role: 'assistant',
                content,
            },
        });
    }
    const succeeded = !stream.spawnError && !stream.timedOut && !stream.thinkingGuardReason && exitCode === 0 && (!resultStatus || resultStatus === 'SUCCESS');
    if (succeeded) {
        const finalCtx = stream.lastCliPromptTokens || (Number(normFinalUsage?.inputTokens) || 0) + (Number(normFinalUsage?.cacheReadTokens) || 0);
        if (finalCtx > 0)
            session.lastPromptTokens = finalCtx;
        session.lastCacheRatio = recentCacheRatio(normFinalUsage);
        finishInputSample(session, job, hadExistingConv);
        session.convTurns = (Number(session.convTurns) || 0) + 1;
        session.lastTurnEndedAt = Date.now();
        const needSeedFlush = Boolean(this.stateFile && !this._stateFileSeeded);
        this._saveState();
        if (needSeedFlush) {
            await this.flushStateAsync();
        }
        this._emitLive({
            type: 'turn_end',
            sessionId,
            turnId,
            model: turnModel,
            effort: turnEffort,
            conversationId: session.conversationId,
            status: resultStatus || 'SUCCESS',
            durationSeconds,
            response: resultResponse || [...stream.stepTextByIndex.values()].join(''),
            usage: normFinalUsage || undefined,
        });
        this._emitSessionEvent(sessionId, 'turn/end', {
            turn: turnNumber,
            turnId,
            backend: 'agy-cli',
            reason: { kind: 'completed' },
        });
    }
    else {
        return reportCliFailure.call(this, ctx, exitCode, resultStatus, resultErrorText, durationSeconds, resultResponse);
    }
}
function reportCliFailure(ctx, exitCode, resultStatus, resultErrorText, durationSeconds, resultResponse) {
    const { stream, turnState, session, sessionId, job, turnNumber, turnId, startedAt, turnModel, turnEffort } = ctx;
    const errMsg = stream.thinkingGuardReason
        ? stream.thinkingGuardReason
        : stream.spawnError
            ? `agy 启动失败: ${stream.spawnError instanceof Error ? stream.spawnError.message : String(stream.spawnError)}`
            : stream.timedOut
                ? `agy 回合超时 (${Math.ceil(this.turnTimeoutMs / 1000)}s)`
                : resultErrorText || `agy 进程异常退出 (exit=${exitCode}, status=${resultStatus || 'ERROR'})`;
    const fbFromCli = !stream.thinkingGuardReason && !stream.timedOut
        ? this._canSeamlessFallbackToExternal(errMsg, {
            emittedToolCallsCount: stream.emittedToolCalls.size,
            emittedAnyAssistantText: stream.emittedAnyAssistantText || Boolean(resultResponse),
            aborted: turnState.aborted,
        })
        : '';
    if (fbFromCli) {
        this._tripQuotaFallbackCircuit(errMsg);
        session.conversationId = null;
        session.conversationModel = null;
        session.convTurns = 0;
        session.lastPromptTokens = 0;
        session.lastBackend = fbFromCli;
        this._closeWarmProcess(sessionId);
        this._saveState();
        this.log(`[agy-client] ⚡ Antigravity (agy-cli) 配额耗尽/限流 (${errMsg.slice(0, 120)})，本轮自动切换至 ${fbFromCli} 继续回复`);
        return this._runTurnViaExternalApi(session, job, fbFromCli, {
            isQuotaFallback: true,
            fallbackReason: errMsg.slice(0, 180),
            reuseTurn: { turnNumber, turnId, startedAt, fromBackend: 'agy-cli' },
        });
    }
    this._tripCircuitIfMatched(errMsg);
    this._emitLive({
        type: 'turn_error',
        sessionId,
        turnId,
        model: turnModel,
        effort: turnEffort,
        conversationId: session.conversationId,
        status: stream.thinkingGuardReason ? 'THINKING_GUARD' : resultStatus || (stream.timedOut ? 'TIMEOUT' : 'ERROR'),
        durationSeconds,
        error: errMsg,
    });
    this._emitSessionEvent(sessionId, 'turn/end', {
        turn: turnNumber,
        turnId,
        backend: 'agy-cli',
        reason: {
            kind: 'error',
            message: errMsg,
            thinkingGuardTripped: Boolean(stream.thinkingGuardReason),
            error: { message: errMsg, thinkingGuardTripped: Boolean(stream.thinkingGuardReason) },
        },
    });
}
