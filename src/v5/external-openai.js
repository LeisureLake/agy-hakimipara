import { fallbackChannel } from '../runtime-error-telemetry.js';
import { DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS, finalizeOpenAiToolCalls, isUnsupportedToolsErrorText, mergeOpenAiToolCallDeltas, toOpenAiToolsPayload, truncateToolResultText, } from '../external-chat-tools.js';
import { applyReasoning, buildOpenAiChatUrl, redactSecretsFromError, resolveExternalReasoning } from './external-config.js';
import { consumeSseDataEvents, normalizeOpenAiUsagePayload, mergeNormalizedUsage, unsupportedCacheControlOrigins, executeToolCallsWithReadOnlyFanOut, shouldAttachExplicitPromptCacheControl, formatOpenAiSystemMessageContent, } from './external-protocol.js';
function prepareRequest({ extCfg, model, systemInstruction, historyMessages, promptText, images, tools = [], executeToolCall = null, maxToolRounds = DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS, isV2EnvelopeTurn = false, timeoutMs, signal, fetchImpl, onThinking, onTextDelta, onToolCall, onToolResult, onIntermediateStep, }) {
    const endpoint = buildOpenAiChatUrl(extCfg.openaiBaseUrl);
    const reasoning = resolveExternalReasoning(extCfg, model);
    const keepReasoning = reasoning.name === 'DeepSeek' && (reasoning.protocol === 'deepseek' || reasoning.protocol === 'disabled') && reasoning.effort !== 'off';
    const nativeOpenAI = reasoning.name === 'OpenAI' && reasoning.protocol === 'openai';
    const apiKey = String(extCfg.openaiApiKey || '').trim();
    const headers = {
        'content-type': 'application/json',
        accept: 'text/event-stream, application/json',
    };
    if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`;
    }
    const useExplicitCacheControl = Boolean(systemInstruction && shouldAttachExplicitPromptCacheControl(endpoint, model, extCfg));
    const messages = [];
    if (systemInstruction) {
        messages.push({ role: 'system', content: formatOpenAiSystemMessageContent(systemInstruction, useExplicitCacheControl) });
    }
    for (const h of historyMessages) {
        if (h?.text) {
            messages.push({
                role: h.role === 'assistant' ? 'assistant' : 'user',
                content: h.text,
                ...(keepReasoning && h.role === 'assistant' ? { reasoning_content: h.reasoning || '' } : {}),
            });
        }
    }
    if (images.length > 0) {
        const contentParts = [{ type: 'text', text: promptText }];
        for (const img of images) {
            contentParts.push({
                type: 'image_url',
                image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            });
        }
        messages.push({ role: 'user', content: contentParts });
    }
    else {
        messages.push({ role: 'user', content: promptText });
    }
    const openAiTools = typeof executeToolCall === 'function' ? toOpenAiToolsPayload(tools) : undefined;
    const safeMaxRounds = Math.max(0, Math.min(8, Number.isFinite(Number(maxToolRounds)) ? Math.round(Number(maxToolRounds)) : DEFAULT_MAX_EXTERNAL_TOOL_ROUNDS));
    const withStreamOptions = true;
    const withTools = Boolean(openAiTools && openAiTools.length > 0);
    const actualModel = model;
    const basePromptChars = (systemInstruction?.length || 0) + historyMessages.reduce((acc, m) => acc + (m?.text?.length || 0), 0) + promptText.length;
    const buildBody = (useStreamOpts, useTools, forceNoToolCall) => {
        const payload = {
            model,
            messages: keepReasoning && !useTools ? messages.map(({ reasoning_content, ...message }) => message) : messages,
            stream: true,
            ...(useStreamOpts ? { stream_options: { include_usage: true } } : {}),
            ...(useTools
                ? {
                    tools: openAiTools,
                    ...(forceNoToolCall ? { tool_choice: 'none' } : {}),
                }
                : {}),
        };
        applyReasoning(payload, reasoning);
        if (!keepReasoning && !nativeOpenAI && extCfg.temperature !== null && Number.isFinite(Number(extCfg.temperature))) {
            payload.temperature = Number(extCfg.temperature);
        }
        if (Number(extCfg.maxTokens) > 0) {
            payload[nativeOpenAI ? 'max_completion_tokens' : 'max_tokens'] = Number(extCfg.maxTokens);
        }
        return payload;
    };
    const doFetch = async (useStreamOpts, useTools, forceNoToolCall) => {
        const timeoutSig = AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 120_000));
        const combinedSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
        return fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(buildBody(useStreamOpts, useTools, forceNoToolCall)),
            signal: combinedSignal,
        });
    };
    return {
        safeMaxRounds,
        signal,
        withTools,
        doFetch,
        withStreamOptions,
        useExplicitCacheControl,
        endpoint,
        messages,
        systemInstruction,
        apiKey,
        actualModel,
        keepReasoning,
        onThinking,
        onTextDelta,
        stepCounter: 0,
        isV2EnvelopeTurn,
        basePromptChars,
        onIntermediateStep,
        executeToolCall,
        onToolCall,
        onToolResult,
    };
}
async function readRound(request, res) {
    const { apiKey, keepReasoning, onThinking, onTextDelta, isV2EnvelopeTurn } = request;
    const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
    let roundText = '';
    let roundReasoning = '';
    let rawUsage = null;
    let roundToolCalls = [];
    if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
        const data = await res.json();
        if (data?.error) {
            const msg = typeof data.error === 'string' ? data.error : data.error.message || JSON.stringify(data.error);
            throw new Error(`OpenAI 兼容接口返回错误: ${redactSecretsFromError(msg, [apiKey])}`);
        }
        if (typeof data?.model === 'string' && data.model.trim())
            request.actualModel = data.model.trim();
        const choice = data?.choices?.[0];
        const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '';
        if (typeof reasoning === 'string' && reasoning) {
            if (keepReasoning)
                roundReasoning = reasoning;
            onThinking?.(reasoning);
        }
        if (Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length > 0) {
            roundToolCalls = finalizeOpenAiToolCalls(choice.message.tool_calls);
        }
        const content = choice?.message?.content;
        const textOut = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('') : '';
        if (textOut) {
            roundText = textOut;
            if (roundToolCalls.length === 0) {
                onTextDelta?.(textOut, request.stepCounter, roundText);
            }
        }
        rawUsage = data?.usage || null;
    }
    else {
        const toolCallAcc = new Map();
        const gatePreToolChatter = Boolean(request.withTools && isV2EnvelopeTurn);
        let streamUnlocked = !gatePreToolChatter;
        await consumeSseDataEvents(res.body, (jsonStr) => {
            let chunk;
            try {
                chunk = JSON.parse(jsonStr);
            }
            catch {
                return;
            }
            if (!chunk || typeof chunk !== 'object')
                return;
            if (chunk.error) {
                const msg = typeof chunk.error === 'string' ? chunk.error : chunk.error.message || JSON.stringify(chunk.error);
                throw new Error('OpenAI 兼容流式错误: ' + redactSecretsFromError(msg, [apiKey]));
            }
            if (typeof chunk.model === 'string' && chunk.model.trim())
                request.actualModel = chunk.model.trim();
            if (chunk.usage && typeof chunk.usage === 'object')
                rawUsage = chunk.usage;
            const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
            const delta = choice?.delta ?? choice?.message ?? null;
            if (!delta || typeof delta !== 'object')
                return;
            const rDelta = delta.reasoning_content ?? delta.reasoning ?? '';
            if (typeof rDelta === 'string' && rDelta) {
                if (keepReasoning)
                    roundReasoning += rDelta;
                onThinking?.(rDelta);
            }
            if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
                mergeOpenAiToolCallDeltas(toolCallAcc, delta.tool_calls);
            }
            const tDelta = typeof delta.content === 'string'
                ? delta.content
                : Array.isArray(delta.content)
                    ? delta.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('')
                    : '';
            if (tDelta) {
                roundText += tDelta;
                if (toolCallAcc.size === 0) {
                    if (!streamUnlocked) {
                        if (/^<(?:cat-reply|reply)\b[^>]*>/i.test(roundText.trimStart())) {
                            streamUnlocked = true;
                            onTextDelta?.(roundText, request.stepCounter, roundText);
                        }
                    }
                    else {
                        onTextDelta?.(tDelta, request.stepCounter, roundText);
                    }
                }
            }
        });
        if (toolCallAcc.size > 0) {
            roundToolCalls = finalizeOpenAiToolCalls(toolCallAcc);
        }
        else if (!streamUnlocked && roundText) {
            onTextDelta?.(roundText, request.stepCounter, roundText);
        }
    }
    return { roundToolCalls, rawUsage, roundText, roundReasoning };
}
async function runRoundTools(request, roundToolCalls) {
    const { executeToolCall, apiKey, signal, onToolCall, onToolResult, messages } = request;
    await executeToolCallsWithReadOnlyFanOut(roundToolCalls, async (tc) => {
        const t0 = Date.now();
        let isError = false;
        let errMsg = '';
        let outputText = '';
        try {
            const resObj = await executeToolCall({ name: tc.name, args: tc.args, callId: tc.callId });
            isError = Boolean(resObj && typeof resObj === 'object' && resObj.ok === false && resObj.error);
            if (isError)
                errMsg = String(resObj.error);
            outputText = truncateToolResultText(resObj);
        }
        catch (err) {
            isError = true;
            errMsg = redactSecretsFromError(err instanceof Error ? err.message : String(err), [apiKey]);
            outputText = JSON.stringify({ ok: false, error: errMsg });
        }
        const durationSeconds = Number(((Date.now() - t0) / 1000).toFixed(3));
        return { isError, errMsg, outputText, durationSeconds };
    }, {
        signal,
        allocateStep: () => {
            request.stepCounter += 1;
            return request.stepCounter;
        },
        onAnnounceCall: (tc, toolStepIdx) => {
            onToolCall?.({
                stepIndex: toolStepIdx,
                callId: tc.callId,
                name: tc.name,
                args: tc.args,
            });
        },
        onCompleteCall: (tc, toolStepIdx, outcome) => {
            onToolResult?.({
                stepIndex: toolStepIdx,
                callId: tc.callId,
                name: tc.name,
                output: outcome.outputText,
                isError: outcome.isError,
                error: outcome.isError ? outcome.errMsg : undefined,
                durationSeconds: outcome.durationSeconds,
            });
            messages.push({
                role: 'tool',
                tool_call_id: tc.callId,
                content: outcome.outputText,
            });
        },
    });
}
export async function runOpenAiCompatRequest(options) {
    const request = prepareRequest(options);
    const { safeMaxRounds, signal, doFetch, endpoint, messages, systemInstruction, apiKey, basePromptChars, onIntermediateStep, keepReasoning } = request;
    let cumUsage = null;
    let lastRoundUsage = null;
    let lastStepPromptTokens = 0;
    let lastNonEmptyText = '';
    for (let round = 0; round <= safeMaxRounds; round += 1) {
        if (signal?.aborted)
            break;
        let forceNoToolCall = request.withTools && round >= safeMaxRounds;
        let res = await doFetch(request.withStreamOptions, request.withTools, forceNoToolCall);
        for (let retry400 = 0; !res.ok && res.status === 400 && retry400 < 4; retry400 += 1) {
            const errTxt = await res.text().catch(() => '');
            if (request.useExplicitCacheControl && /cache_control|content.*string|array|ephemeral|invalid.*type/i.test(errTxt)) {
                request.useExplicitCacheControl = false;
                try {
                    unsupportedCacheControlOrigins.add(new URL(endpoint).origin.toLowerCase());
                }
                catch (cause) {
                    fallbackChannel.publish('external-chat-backend:lookup:runOpenAiCompatRequest.URL', cause);
                }
                if (messages[0]?.role === 'system')
                    messages[0].content = systemInstruction;
                res = await doFetch(request.withStreamOptions, request.withTools, forceNoToolCall);
                continue;
            }
            if (request.withTools && round === 0 && isUnsupportedToolsErrorText(errTxt)) {
                request.withTools = false;
                forceNoToolCall = false;
                res = await doFetch(request.withStreamOptions, false, false);
                continue;
            }
            if (forceNoToolCall && /tool_choice/i.test(errTxt)) {
                forceNoToolCall = false;
                res = await doFetch(request.withStreamOptions, request.withTools, false);
                continue;
            }
            if (request.withStreamOptions && /stream_options|include_usage|unknown.*field|extra_forbidden|unrecognized/i.test(errTxt)) {
                request.withStreamOptions = false;
                res = await doFetch(false, request.withTools, forceNoToolCall);
                continue;
            }
            throw new Error(`OpenAI 兼容接口 HTTP 400: ${redactSecretsFromError(errTxt || res.statusText, [apiKey])}`);
        }
        if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`OpenAI 兼容接口 HTTP ${res.status}: ${redactSecretsFromError(errTxt || res.statusText, [apiKey])}`);
        }
        const { roundToolCalls, rawUsage, roundText, roundReasoning } = await readRound(request, res);
        const toolArgChars = roundToolCalls.reduce((n, tc) => n + (tc.argumentsText?.length || 0), 0);
        const stepUsage = normalizeOpenAiUsagePayload(rawUsage, basePromptChars, roundText.length + toolArgChars);
        cumUsage = mergeNormalizedUsage(cumUsage, stepUsage);
        lastRoundUsage = stepUsage;
        lastStepPromptTokens = Number(stepUsage.input_tokens) || 0;
        if (roundToolCalls.length === 0 && roundText.trim())
            lastNonEmptyText = roundText;
        if (!request.withTools || roundToolCalls.length === 0 || round >= safeMaxRounds) {
            return {
                response: roundText || lastNonEmptyText,
                reasoning: roundReasoning,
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
        messages.push({
            role: 'assistant',
            content: roundText || '',
            ...(keepReasoning ? { reasoning_content: roundReasoning } : {}),
            tool_calls: roundToolCalls.map((tc) => ({
                id: tc.callId,
                type: 'function',
                function: {
                    name: tc.name,
                    arguments: tc.argumentsText,
                },
            })),
        });
        await runRoundTools(request, roundToolCalls);
        request.stepCounter += 1;
    }
    const fallbackUsage = cumUsage || normalizeOpenAiUsagePayload(null, basePromptChars, lastNonEmptyText.length);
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
