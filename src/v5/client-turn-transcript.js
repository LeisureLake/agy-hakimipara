import { fallbackChannel } from '../runtime-error-telemetry.js';
import { resolveGeminiRootDirsAsync, readPollingTranscript, createTrajectoryReader, formatCascadeErrorMessage } from '../client-ls/transcript-and-trajectory.js';
import { shouldRefreshMcpOnToolError } from '../client-ls/conversation-archiver.js';
export function createOutput(input) {
    const { timeoutMs, session, guidedWake, rawEnvelope, sessionKey, metrics, hasPendingGuidedBubble, maxThinkingMs, maxThinkingChars, toolStallTimeoutMs, toolStallSlowTimeoutMs, asyncImageGraceMs, pollIntervalMs, } = input;
    const baseTimeoutMs = Math.max(15_000, Number(timeoutMs) || 600_000);
    const stepIdleTimeoutMs = baseTimeoutMs >= 300_000 ? baseTimeoutMs + 45_000 : baseTimeoutMs;
    const absoluteMaxDeadline = Date.now() + Math.max(stepIdleTimeoutMs, 45 * 60_000);
    const idleDeadline = Date.now() + stepIdleTimeoutMs;
    const processedIdx = session.baselineCount;
    const trajectoryReader = createTrajectoryReader(session.rawTrajBaselineLen);
    const usingDiskTranscript = session.baselineCount > 0;
    const inFlightMinStepIdx = Math.max(session.rawTrajBaselineLen, session.maxDiskStepIdx + 1);
    const streamedThinkingByStep = new Map();
    const streamedResponseByStep = new Map();
    const watchGuidedBubble = guidedWake === true && !rawEnvelope && /^(?:qq:)?(?:group|private):\d+$/.test(sessionKey);
    const needsFirstBubble = () => {
        if (output.totalStreamedRespChars >= 64) {
            if (!watchGuidedBubble ||
                output.guidedTailProbes >= 4 ||
                streamedResponseByStep.size !== 1 ||
                metrics.toolSteps ||
                output.sawPlannerSuccess ||
                output.lastSystemError ||
                session.unarchivedForApproval)
                return false;
            return hasPendingGuidedBubble(streamedResponseByStep.values().next().value);
        }
        for (const text of streamedResponseByStep.values()) {
            if (text.includes('||') || text.includes('</cat-reply>'))
                return false;
        }
        return true;
    };
    const thinkingStartByStep = new Map();
    const completedStepThinkingFlushed = new Set();
    const effMaxThinkingMs = Number.isFinite(Number(maxThinkingMs)) && Number(maxThinkingMs) > 0 ? Number(maxThinkingMs) : 0;
    const effMaxThinkingChars = Number.isFinite(Number(maxThinkingChars)) && Number(maxThinkingChars) > 0 ? Math.round(Number(maxThinkingChars)) : 0;
    const pendingToolBatch = [];
    const regularToolLimit = Number.isFinite(toolStallTimeoutMs) && toolStallTimeoutMs >= 0 ? toolStallTimeoutMs : 150_000;
    const slowToolLimit = Math.max(regularToolLimit, Number.isFinite(toolStallSlowTimeoutMs) && toolStallSlowTimeoutMs > 0 ? toolStallSlowTimeoutMs : 300_000);
    const toolTimeoutFor = (name, args) => {
        const tool = String(name || '')
            .toLowerCase()
            .split('__')
            .at(-1) ?? '';
        const agentType = String(args.TypeName || args.typeName || args.type_name || '')
            .toLowerCase()
            .trim();
        return /^(?:(?:qq_)?(?:codex_|comfyui_)?generate_image|(?:qq_)?(?:read|analyze)_video|bili_read_video|qq_get_message_video|qq_extract_and_send_video|qq_send_bili_digest_forward)$/.test(tool) ||
            (tool === 'invoke_subagent' && agentType === 'image-generator')
            ? slowToolLimit
            : regularToolLimit;
    };
    const actualModel = session.effectiveModel;
    const effAsyncImageGraceMs = Math.min(120_000, Math.max(50, Number(asyncImageGraceMs) || 120_000));
    const basePollMs = Math.max(10, Number(pollIntervalMs) || 130);
    const output = {
        idleDeadline,
        processedIdx,
        trajectoryReader,
        usingDiskTranscript,
        inFlightMinStepIdx,
        totalStreamedRespChars: 0,
        guidedTailProbes: 0,
        thinkingGuardReason: '',
        thinkingGuardMeta: null,
        activeToolPlannerStep: null,
        sawRunningOrNewStep: false,
        idlePollsAfterNewUserInput: 0,
        finalResponseText: '',
        lastSystemError: '',
        sawPlannerSuccess: false,
        totalInputTokens: 0,
        totalCacheReadTokens: 0,
        totalOutputTokens: 0,
        lastStepPromptTokens: 0,
        actualModel,
        invokedAsyncImageSubagent: false,
        asyncImageWaitStartedAt: 0,
        waitingForAsyncImageSubagent: false,
        asyncImageSubagentWoke: false,
        sentGeneratedImageInTurn: false,
        retriedDefaultModel: false,
        mcpRefreshTriggeredInTurn: false,
        trajectoryReuseHits: 0,
    };
    return {
        ...input,
        output,
        baseTimeoutMs,
        stepIdleTimeoutMs,
        absoluteMaxDeadline,
        streamedThinkingByStep,
        streamedResponseByStep,
        watchGuidedBubble,
        needsFirstBubble,
        thinkingStartByStep,
        completedStepThinkingFlushed,
        effMaxThinkingMs,
        effMaxThinkingChars,
        pendingToolBatch,
        regularToolLimit,
        toolTimeoutFor,
        effAsyncImageGraceMs,
        basePollMs,
    };
}
export function createThinking(input) {
    const { output, log, effMaxThinkingMs, thinkingStartByStep, completedStepThinkingFlushed, streamedThinkingByStep, noteFirstDelta, onThinking, noteFirstText, streamedResponseByStep, onTextDelta, effMaxThinkingChars, } = input;
    const tripThinkingGuard = (stepIdx, chars, startedAt) => {
        if (output.thinkingGuardReason)
            return;
        const elapsedSec = Number((Math.max(0, Date.now() - (startedAt || Date.now())) / 1000).toFixed(1));
        output.thinkingGuardReason = `单步思考超过防卡死上限（step=${stepIdx}, ${chars} 字 / ${elapsedSec}s），已自动中止思考避免卡死`;
        output.thinkingGuardMeta = { stepIdx, thinkingChars: chars, thinkingSeconds: elapsedSec };
        log(`[client-ls] 🛡️ ${output.thinkingGuardReason}`);
    };
    const checkThinkingDurationOnly = () => {
        if (!effMaxThinkingMs || output.thinkingGuardReason)
            return;
        const nowTs = Date.now();
        for (const [stepIdx, startedAt] of thinkingStartByStep.entries()) {
            if (completedStepThinkingFlushed.has(stepIdx))
                continue;
            if (nowTs - startedAt >= effMaxThinkingMs) {
                const chars = (streamedThinkingByStep.get(stepIdx) || '').length;
                tripThinkingGuard(stepIdx, chars, startedAt);
                return;
            }
        }
    };
    const streamInFlightThinkingFromTrajectory = (trajSteps) => {
        if (!Array.isArray(trajSteps) || trajSteps.length === 0)
            return;
        for (let idx = output.inFlightMinStepIdx; idx < trajSteps.length; idx += 1) {
            if (!input.lifecycle.active())
                return;
            if (completedStepThinkingFlushed.has(idx))
                continue;
            const step = trajSteps[idx];
            if (!step || step.type !== 'CORTEX_STEP_TYPE_PLANNER_RESPONSE')
                continue;
            const pr = step.plannerResponse || {};
            const liveThinking = typeof pr.thinking === 'string' ? pr.thinking : '';
            if (liveThinking) {
                if (!thinkingStartByStep.has(idx)) {
                    thinkingStartByStep.set(idx, Date.now());
                }
                const prev = streamedThinkingByStep.get(idx) || '';
                const extendsPrevious = prev
                    ? liveThinking.length > prev.length && liveThinking.startsWith(prev)
                    : Boolean(liveThinking.trim());
                if (extendsPrevious) {
                    noteFirstDelta();
                    const delta = liveThinking.slice(prev.length);
                    streamedThinkingByStep.set(idx, liveThinking);
                    onThinking?.(delta, idx);
                    output.sawRunningOrNewStep = true;
                }
            }
            if (!input.lifecycle.active())
                return;
            const liveResponse = typeof pr.modifiedResponse === 'string' && pr.modifiedResponse ? pr.modifiedResponse : typeof pr.response === 'string' ? pr.response : '';
            if (liveResponse) {
                noteFirstDelta();
                noteFirstText(liveResponse, 'trajectory');
                const prevResp = streamedResponseByStep.get(idx) || '';
                if (!prevResp) {
                    streamedResponseByStep.set(idx, liveResponse);
                    output.totalStreamedRespChars += liveResponse.length;
                    onTextDelta?.(liveResponse, idx, liveResponse);
                    output.sawRunningOrNewStep = true;
                }
                else if (liveResponse.length > prevResp.length && liveResponse.startsWith(prevResp)) {
                    const rDelta = liveResponse.slice(prevResp.length);
                    streamedResponseByStep.set(idx, liveResponse);
                    output.totalStreamedRespChars += rDelta.length;
                    onTextDelta?.(rDelta, idx, liveResponse);
                    output.sawRunningOrNewStep = true;
                }
            }
            const stepStatus = String(step.status || '').toUpperCase();
            const stillThinking = !liveResponse && liveThinking && (!stepStatus || stepStatus.includes('RUNNING') || stepStatus.includes('GENERATING'));
            if (stillThinking) {
                const startedAt = thinkingStartByStep.get(idx) || Date.now();
                if ((effMaxThinkingChars > 0 && liveThinking.length >= effMaxThinkingChars) ||
                    (effMaxThinkingMs > 0 && Date.now() - startedAt >= effMaxThinkingMs)) {
                    tripThinkingGuard(idx, liveThinking.length, startedAt);
                    return;
                }
            }
        }
    };
    return { ...input, tripThinkingGuard, checkThinkingDurationOnly, streamInFlightThinkingFromTrajectory };
}
function processPlanner(input, entry, stepNo, source) {
    const { output, streamedThinkingByStep, onThinking, completedStepThinkingFlushed, noteFirstDelta, metrics, onToolCall, pendingToolBatch, toolTimeoutFor, } = input;
    output.sawPlannerSuccess = true;
    output.lastSystemError = '';
    if (entry.model)
        output.actualModel = String(entry.model);
    const fullThinking = typeof entry.thinking === 'string' ? entry.thinking : '';
    const prevStreamed = streamedThinkingByStep.get(stepNo) || '';
    if (prevStreamed) {
        if (fullThinking.length > prevStreamed.length && fullThinking.startsWith(prevStreamed)) {
            onThinking?.(fullThinking.slice(prevStreamed.length), stepNo);
        }
    }
    else if (fullThinking.trim()) {
        onThinking?.(fullThinking, stepNo);
    }
    if (fullThinking)
        streamedThinkingByStep.set(stepNo, fullThinking);
    completedStepThinkingFlushed.add(stepNo);
    // 新的模型步骤表明先前工具已不再阻塞推理（旧客户端可能漏写回执）。
    output.activeToolPlannerStep = stepNo;
    const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
    if (fullThinking.trim() || toolCalls.length || entry.content)
        noteFirstDelta();
    if (toolCalls.length) {
        metrics.toolSteps += 1;
        metrics.toolCallsTotal += toolCalls.length;
    }
    for (let i = 0; i < toolCalls.length; i += 1) {
        const tc = toolCalls[i];
        if (!tc || typeof tc !== 'object')
            continue;
        const syntheticStep = stepNo * 100 + i + 1;
        const rawName = String(tc.name || '');
        const argsObj = tc.args && typeof tc.args === 'object' ? tc.args : {};
        if (rawName === 'invoke_subagent' && String(argsObj.TypeName || argsObj.typeName || argsObj.type_name || '').trim() === 'image-generator') {
            output.invokedAsyncImageSubagent = true;
            output.sentGeneratedImageInTurn = false;
            output.asyncImageSubagentWoke = false;
            output.asyncImageWaitStartedAt = Date.now();
        }
        const innerToolName = rawName === 'call_mcp_tool' ? String(argsObj.ToolName || argsObj.toolName || argsObj.tool_name || '').trim() : rawName;
        const isImageSendTool = /qq_(?:send_generated_image|codex_generate_image)$/i.test(innerToolName) && !argsObj.previewOnly && !argsObj.Arguments?.previewOnly;
        if (!input.lifecycle.active())
            return;
        onToolCall?.(syntheticStep, rawName, { name: rawName, parameters: argsObj });
        pendingToolBatch.push({
            syntheticStep,
            rawName,
            plannerStep: stepNo,
            startedAt: Date.now(),
            timeoutMs: toolTimeoutFor(innerToolName, argsObj),
            isImageSendTool,
        });
    }
    recordAssistantOutput(input, entry, stepNo, source);
}
function recordAssistantOutput(input, entry, stepNo, source) {
    const { output, noteFirstText, streamedResponseByStep, onTextDelta, onAssistantStep } = input;
    const inTok = Number(entry.input_tokens) || 0;
    const cacheTok = Number(entry.cache_read_tokens) || 0;
    const outTok = Number(entry.output_tokens) || 0;
    output.totalInputTokens += inTok;
    output.totalCacheReadTokens += cacheTok;
    output.totalOutputTokens += outTok;
    if (inTok + cacheTok > 0) {
        output.lastStepPromptTokens = inTok + cacheTok;
    }
    if (!input.lifecycle.active())
        return;
    const textContent = typeof entry.content === 'string' ? entry.content : '';
    if (textContent) {
        noteFirstText(textContent, source);
        output.finalResponseText = textContent;
        const prevResp = streamedResponseByStep.get(stepNo) || '';
        if (!prevResp) {
            streamedResponseByStep.set(stepNo, textContent);
            output.totalStreamedRespChars += textContent.length;
            onTextDelta?.(textContent, stepNo, textContent);
        }
        else if (textContent.length > prevResp.length && textContent.startsWith(prevResp)) {
            const rDelta = textContent.slice(prevResp.length);
            streamedResponseByStep.set(stepNo, textContent);
            output.totalStreamedRespChars += rDelta.length;
            onTextDelta?.(rDelta, stepNo, textContent);
        }
    }
    if (textContent || inTok || cacheTok || outTok) {
        if (!input.lifecycle.active())
            return;
        onAssistantStep?.({
            cacheKnown: entry.cacheKnown !== false && entry.cache_read_tokens != null,
            stepIndex: stepNo,
            text: textContent,
            model: output.actualModel,
            usage: inTok || cacheTok || outTok
                ? {
                    input_tokens: inTok,
                    cache_read_tokens: cacheTok,
                    output_tokens: outTok,
                    total_tokens: inTok + cacheTok + outTok,
                }
                : undefined,
        });
    }
}
export function createTranscript(input) {
    const { output, absoluteMaxDeadline, stepIdleTimeoutMs, pendingToolBatch, log, ensureOnebotMcpReady, session, fetchImpl, onToolResult, lifecycle, homeDir, } = input;
    const processEntryList = (entries, startIdx, source) => {
        let idx = startIdx;
        while (idx < entries.length && lifecycle.active()) {
            const entry = entries[idx];
            const stepNo = Number.isFinite(Number(entry?.step_index)) ? Number(entry.step_index) : idx;
            idx += 1;
            if (entry?.type === 'USER_INPUT')
                continue;
            output.sawRunningOrNewStep = true;
            output.idleDeadline = Math.min(absoluteMaxDeadline, Date.now() + stepIdleTimeoutMs);
            const type = String(entry?.type || '');
            if (type === 'PLANNER_RESPONSE') {
                processPlanner(input, entry, stepNo, source);
            }
            else if (type === 'GENERIC') {
                const outputText = typeof entry?.content === 'string' ? entry.content : '';
                const isError = String(entry?.status || '').toUpperCase() === 'ERROR' ||
                    /Encountered error|permission_denied|blocked by hook|not found|无法执行/i.test(outputText);
                if (pendingToolBatch.length > 0) {
                    const item = pendingToolBatch.shift();
                    const next = pendingToolBatch[0];
                    // 同一批可以串行执行，下一项从前一项返回时获得完整预算。
                    if (next?.plannerStep === item.plannerStep)
                        next.startedAt = Date.now();
                    if (!isError && item.isImageSendTool) {
                        output.sentGeneratedImageInTurn = true;
                    }
                    if (isError && item.rawName === 'call_mcp_tool' && !output.mcpRefreshTriggeredInTurn && shouldRefreshMcpOnToolError(outputText)) {
                        output.mcpRefreshTriggeredInTurn = true;
                        log(`[client-ls] 本轮 call_mcp_tool 触发 MCP 连接/服务异常（${outputText.slice(0, 120)}），已自动触发客户端 MCP 刷新自愈…`);
                        void ensureOnebotMcpReady(session.endpoint, { fetchImpl, log, forceRefresh: true }).catch((cause) => fallbackChannel.publish('v5.client-turn-transcript:fallback:processEntryList.ensureOnebotMcpReady', cause));
                    }
                    onToolResult?.(item.syntheticStep, item.rawName, {
                        output: outputText,
                        error: isError ? outputText.slice(0, 300) : undefined,
                    }, isError);
                }
            }
            else if (type === 'ERROR_MESSAGE') {
                const errMsg = formatCascadeErrorMessage(entry?.error || entry?.content || entry);
                if (errMsg) {
                    output.lastSystemError = errMsg;
                }
            }
        }
        return idx;
    };
    // A scheduled missing-root retry must not stall an already live trajectory.
    // An actual file event or a final reconciliation does need the fresh result.
    let pendingRoot;
    async function probeMissingRoot() {
        try {
            const roots = await resolveGeminiRootDirsAsync(homeDir, { existingPrimaryOnly: true });
            if (lifecycle.active())
                session.missingTranscriptRoot = !roots.length;
        }
        catch (cause) {
            fallbackChannel.publish('client-ls:lookup:probeMissingRoot', cause);
        }
        finally {
            pendingRoot = undefined;
        }
    }
    const prepareAvailableSteps = async (forceRootProbe = false) => {
        if (!lifecycle.active())
            return () => false;
        if (session.missingTranscriptRoot && (forceRootProbe || Date.now() >= session.nextRootCheck)) {
            session.nextRootCheck = Date.now() + 250;
            pendingRoot ??= probeMissingRoot();
            if (forceRootProbe)
                await pendingRoot;
            if (!lifecycle.active())
                return () => false;
        }
        const disk = session.missingTranscriptRoot ? null : await readPollingTranscript(session.convId, homeDir, () => !lifecycle.active());
        return (fallbackTrajSteps = null) => applySteps(disk?.entries ?? [], fallbackTrajSteps);
    };
    function applySteps(diskEntries, fallbackTrajSteps) {
        if (!lifecycle.active())
            return false;
        if (diskEntries.length > 0 || output.usingDiskTranscript) {
            output.usingDiskTranscript = true;
            output.processedIdx = processEntryList(diskEntries, output.processedIdx, 'transcript');
            return output.sawRunningOrNewStep && output.processedIdx > session.baselineCount;
        }
        if (Array.isArray(fallbackTrajSteps) && fallbackTrajSteps.length > 0) {
            const delta = output.trajectoryReader.read(fallbackTrajSteps);
            if (delta.length)
                processEntryList(delta, 0, 'trajectory');
            output.inFlightMinStepIdx = Math.max(output.inFlightMinStepIdx, output.trajectoryReader.next);
            return output.trajectoryReader.progressed;
        }
        return false;
    }
    async function consumeAvailableSteps(steps = null, forceRootProbe = false) {
        const consume = await prepareAvailableSteps(forceRootProbe);
        return consume(steps);
    }
    return { ...input, consumeAvailableSteps, prepareAvailableSteps };
}
