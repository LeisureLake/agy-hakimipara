import { randomUUID } from 'node:crypto';
import { DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS, isUnsupportedToolsErrorText, toGeminiToolsPayload, truncateToolResultText, } from '../external-chat-tools.js';
import { buildGeminiGenerateUrl, redactSecretsFromError } from './external-config.js';
import { consumeSseDataEvents, normalizeGeminiUsagePayload, mergeNormalizedUsage, executeToolCallsWithReadOnlyFanOut } from './external-protocol.js';
function prepareRequest({ extCfg, model, systemInstruction, historyMessages, promptText, images, tools = [], executeToolCall = null, maxToolRounds = DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS, isV2EnvelopeTurn = false, timeoutMs, signal, fetchImpl, onThinking, onTextDelta, onToolCall, onToolResult, onIntermediateStep, }) {
    const endpoint = buildGeminiGenerateUrl(extCfg.geminiBaseUrl, model, { stream: true });
    const apiKey = String(extCfg.geminiApiKey || '').trim();
    const headers = {
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
    };
    if (apiKey) {
        headers['x-goog-api-key'] = apiKey;
    }
    // Gemini contents 要求 user / model 严格交替，相邻同角色自动合并 parts
    const contents = [];
    const pushContent = (role, parts) => {
        if (!Array.isArray(parts) || parts.length === 0)
            return;
        const gemRole = role === 'assistant' || role === 'model' ? 'model' : 'user';
        const prev = contents[contents.length - 1];
        if (prev && prev.role === gemRole) {
            prev.parts.push(...parts);
        }
        else {
            contents.push({ role: gemRole, parts: [...parts] });
        }
    };
    for (const h of historyMessages) {
        if (h?.text) {
            pushContent(h.role, [{ text: h.text }]);
        }
    }
    const currentParts = [{ text: promptText }];
    for (const img of images) {
        currentParts.push({
            inlineData: {
                mimeType: img.mimeType,
                data: img.base64,
            },
        });
    }
    pushContent('user', currentParts);
    const generationConfig = {};
    if (extCfg.temperature !== null && Number.isFinite(Number(extCfg.temperature))) {
        generationConfig.temperature = Number(extCfg.temperature);
    }
    if (Number(extCfg.maxTokens) > 0) {
        generationConfig.maxOutputTokens = Number(extCfg.maxTokens);
    }
    const geminiTools = typeof executeToolCall === 'function' ? toGeminiToolsPayload(tools) : undefined;
    const safeMaxRounds = Math.max(0, Math.min(8, Number.isFinite(Number(maxToolRounds)) ? Math.round(Number(maxToolRounds)) : DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS));
    const withTools = Boolean(geminiTools && geminiTools.length > 0);
    const GEMINI_COMPLEX_PROMPT_CUE_RE = /(?:代码|编程|函数|报错|异常|bug|sql|python|javascript|typescript|正则|数学|方程|推导|证明|计算|为什么|怎么回事|分析一下|详细解释|攻略|对比|评测|<lookup\b|```)/i;
    const tailPromptSlice = String(promptText || '').slice(-600);
    if (Number.isInteger(extCfg.geminiThinkingBudget)) {
        generationConfig.thinkingConfig = { thinkingBudget: extCfg.geminiThinkingBudget };
    }
    else if (isV2EnvelopeTurn &&
        !withTools &&
        (!Array.isArray(images) || images.length === 0) &&
        /^gemini-2\.5-flash(?!-thinking)/i.test(String(model || '').trim()) &&
        !GEMINI_COMPLEX_PROMPT_CUE_RE.test(tailPromptSlice)) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    const actualModel = model;
    const basePromptChars = (systemInstruction?.length || 0) + historyMessages.reduce((acc, m) => acc + (m?.text?.length || 0), 0) + promptText.length;
    const doGeminiFetch = async (useTools, forceModeNone) => {
        const body = {
            ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
            contents,
            ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
            ...(useTools
                ? {
                    tools: geminiTools,
                    ...(forceModeNone ? { toolConfig: { functionCallingConfig: { mode: 'NONE' } } } : {}),
                }
                : {}),
        };
        const timeoutSig = AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 120_000));
        const combinedSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
        return fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: combinedSignal,
        });
    };
    return {
        safeMaxRounds,
        signal,
        withTools,
        doGeminiFetch,
        generationConfig,
        apiKey,
        isV2EnvelopeTurn,
        actualModel,
        onThinking,
        onTextDelta,
        stepCounter: 0,
        basePromptChars,
        onIntermediateStep,
        pushContent,
        executeToolCall,
        onToolCall,
        onToolResult,
    };
}
async function readRound(request, res) {
    const { isV2EnvelopeTurn, apiKey, onThinking, onTextDelta } = request;
    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    let roundText = '';
    let rawUsageMeta = null;
    const modelParts = [];
    const roundFunctionCalls = [];
    const gatePreToolChatter = Boolean(request.withTools && isV2EnvelopeTurn);
    let streamUnlocked = !gatePreToolChatter;
    const ingestGeminiFrame = (frame) => {
        if (!frame || typeof frame !== 'object')
            return;
        if (frame.error) {
            const msg = typeof frame.error === 'string' ? frame.error : frame.error.message || JSON.stringify(frame.error);
            throw new Error(`Google Gemini API 错误: ${redactSecretsFromError(msg, [apiKey])}`);
        }
        const version = typeof frame.modelVersion === 'string' ? frame.modelVersion.trim() : '';
        if (version)
            request.actualModel = version;
        if (frame.usageMetadata && typeof frame.usageMetadata === 'object') {
            rawUsageMeta = frame.usageMetadata;
        }
        const cand = Array.isArray(frame.candidates) ? frame.candidates[0] : null;
        const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
        for (const part of parts) {
            if (!part || typeof part !== 'object')
                continue;
            if (part.functionCall && typeof part.functionCall === 'object') {
                const fcName = String(part.functionCall.name || '').trim();
                if (fcName) {
                    const rawId = typeof part.functionCall.id === 'string' ? part.functionCall.id.trim() : '';
                    const callId = rawId || `gem_call_${randomUUID().slice(0, 12)}`;
                    const fcArgs = part.functionCall.args && typeof part.functionCall.args === 'object' && !Array.isArray(part.functionCall.args)
                        ? part.functionCall.args
                        : {};
                    roundFunctionCalls.push({ callId, rawId, name: fcName, args: fcArgs });
                    modelParts.push({ ...part });
                }
                continue;
            }
            if (typeof part.text === 'string' && part.text.length > 0) {
                if (part.thought === true) {
                    onThinking?.(part.text);
                }
                else {
                    roundText += part.text;
                    if (roundFunctionCalls.length === 0) {
                        if (!streamUnlocked) {
                            if (/^<(?:cat-reply|reply)\b[^>]*>/i.test(roundText.trimStart())) {
                                streamUnlocked = true;
                                onTextDelta?.(roundText, request.stepCounter, roundText);
                            }
                        }
                        else {
                            onTextDelta?.(part.text, request.stepCounter, roundText);
                        }
                    }
                }
                const prevPart = modelParts[modelParts.length - 1];
                if (prevPart &&
                    typeof prevPart.text === 'string' &&
                    !prevPart.functionCall &&
                    !prevPart.thoughtSignature &&
                    !part.thoughtSignature &&
                    Boolean(prevPart.thought) === Boolean(part.thought)) {
                    prevPart.text += part.text;
                }
                else {
                    modelParts.push({ ...part });
                }
                continue;
            }
            if (part.thoughtSignature) {
                modelParts.push({ ...part });
            }
        }
    };
    if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
        const data = await res.json();
        if (Array.isArray(data)) {
            for (const item of data)
                ingestGeminiFrame(item);
        }
        else {
            ingestGeminiFrame(data);
        }
    }
    else {
        await consumeSseDataEvents(res.body, (jsonStr) => {
            let parsed;
            try {
                parsed = JSON.parse(jsonStr);
            }
            catch {
                return;
            }
            if (Array.isArray(parsed)) {
                for (const item of parsed)
                    ingestGeminiFrame(item);
            }
            else {
                ingestGeminiFrame(parsed);
            }
        });
    }
    if (roundFunctionCalls.length === 0 && !streamUnlocked && roundText) {
        onTextDelta?.(roundText, request.stepCounter, roundText);
    }
    return { roundFunctionCalls, rawUsageMeta, roundText, modelParts };
}
async function runRoundTools(request, roundFunctionCalls) {
    const { executeToolCall, apiKey, signal, onToolCall, onToolResult, pushContent } = request;
    const responseParts = [];
    await executeToolCallsWithReadOnlyFanOut(roundFunctionCalls, async (fc) => {
        const t0 = Date.now();
        let isError = false;
        let errMsg = '';
        let outputText = '';
        let responseObj = {};
        try {
            const resObj = await executeToolCall({ name: fc.name, args: fc.args, callId: fc.callId });
            isError = Boolean(resObj && typeof resObj === 'object' && resObj.ok === false && resObj.error);
            if (isError)
                errMsg = String(resObj.error);
            outputText = truncateToolResultText(resObj);
            responseObj =
                resObj && typeof resObj === 'object' && !Array.isArray(resObj)
                    ? JSON.parse(truncateToolResultText(JSON.stringify(resObj)))
                    : { result: outputText };
        }
        catch (err) {
            if (err instanceof SyntaxError && outputText) {
                responseObj = { result: outputText };
            }
            else {
                isError = true;
                errMsg = redactSecretsFromError(err instanceof Error ? err.message : String(err), [apiKey]);
                outputText = JSON.stringify({ ok: false, error: errMsg });
                responseObj = { ok: false, error: errMsg };
            }
        }
        const durationSeconds = Number(((Date.now() - t0) / 1000).toFixed(3));
        return { isError, errMsg, outputText, responseObj, durationSeconds };
    }, {
        signal,
        allocateStep: () => {
            request.stepCounter += 1;
            return request.stepCounter;
        },
        onAnnounceCall: (fc, toolStepIdx) => {
            onToolCall?.({
                stepIndex: toolStepIdx,
                callId: fc.callId,
                name: fc.name,
                args: fc.args,
            });
        },
        onCompleteCall: (fc, toolStepIdx, outcome) => {
            onToolResult?.({
                stepIndex: toolStepIdx,
                callId: fc.callId,
                name: fc.name,
                output: outcome.outputText,
                isError: outcome.isError,
                error: outcome.isError ? outcome.errMsg : undefined,
                durationSeconds: outcome.durationSeconds,
            });
            responseParts.push({
                functionResponse: {
                    ...(fc.rawId ? { id: fc.rawId } : {}),
                    name: fc.name,
                    response: outcome.responseObj,
                },
            });
        },
    });
    pushContent('user', responseParts);
}
export async function runGeminiNativeRequest(options) {
    const request = prepareRequest(options);
    const { safeMaxRounds, signal, doGeminiFetch, generationConfig, apiKey, basePromptChars, onIntermediateStep, pushContent } = request;
    let cumUsage = null;
    let lastRoundUsage = null;
    let lastStepPromptTokens = 0;
    let lastNonEmptyText = '';
    for (let round = 0; round <= safeMaxRounds; round += 1) {
        if (signal?.aborted)
            break;
        const forceModeNone = request.withTools && round >= safeMaxRounds;
        let res = await doGeminiFetch(request.withTools, forceModeNone);
        if (!res.ok && res.status === 400 && round === 0 && (request.withTools || generationConfig.thinkingConfig)) {
            let errTxt = await res.text().catch(() => '');
            let retried400 = false;
            if (generationConfig.thinkingConfig && /thinkingConfig|thinking_budget|thinkingBudget|Unknown name/i.test(errTxt)) {
                delete generationConfig.thinkingConfig;
                res = await doGeminiFetch(request.withTools, forceModeNone);
                retried400 = true;
                if (!res.ok && res.status === 400 && request.withTools) {
                    errTxt = await res.text().catch(() => '');
                }
            }
            if (!res.ok && res.status === 400 && request.withTools && isUnsupportedToolsErrorText(errTxt)) {
                request.withTools = false;
                res = await doGeminiFetch(false, false);
                retried400 = true;
            }
            if (!res.ok && !retried400) {
                throw new Error(`Google Gemini API HTTP 400: ${redactSecretsFromError(errTxt || res.statusText, [apiKey])}`);
            }
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`Google Gemini API HTTP ${res.status}: ${redactSecretsFromError(errTxt || res.statusText, [apiKey])}`);
        }
        const { roundFunctionCalls, rawUsageMeta, roundText, modelParts } = await readRound(request, res);
        const fcChars = roundFunctionCalls.reduce((n, fc) => n + JSON.stringify(fc.args || {}).length, 0);
        const stepUsage = normalizeGeminiUsagePayload(rawUsageMeta, basePromptChars, roundText.length + fcChars);
        cumUsage = mergeNormalizedUsage(cumUsage, stepUsage);
        lastRoundUsage = stepUsage;
        lastStepPromptTokens = Number(stepUsage.input_tokens) || 0;
        if (roundFunctionCalls.length === 0 && roundText.trim())
            lastNonEmptyText = roundText;
        if (!request.withTools || roundFunctionCalls.length === 0 || round >= safeMaxRounds) {
            return {
                response: roundText || lastNonEmptyText,
                model: request.actualModel,
                usage: cumUsage,
                lastRoundUsage: stepUsage,
                lastStepPromptTokens,
                finalStepIndex: request.stepCounter,
                toolRoundsUsed: round,
            };
        }
        onIntermediateStep?.({
            stepIndex: request.stepCounter,
            model: request.actualModel,
            usage: stepUsage,
            cacheKnown: Boolean(stepUsage.cacheKnown),
        });
        pushContent('model', modelParts);
        await runRoundTools(request, roundFunctionCalls);
        request.stepCounter += 1;
    }
    const fallbackUsage = cumUsage || normalizeGeminiUsagePayload(null, basePromptChars, lastNonEmptyText.length);
    return {
        response: lastNonEmptyText,
        model: request.actualModel,
        usage: fallbackUsage,
        lastRoundUsage: lastRoundUsage || fallbackUsage,
        lastStepPromptTokens,
        finalStepIndex: request.stepCounter,
        toolRoundsUsed: 0,
    };
}
