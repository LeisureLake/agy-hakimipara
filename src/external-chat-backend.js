/**
 * QQ 主聊天外部推理后端引擎：OpenAI 兼容 API & Google Gemini 官方 API (src/external-chat-backend.js)
 *
 * 对应 Issue #30：
 * 1. 支持手动切换至 OpenAI 兼容后端 (`openai-compat`) 或 Google Gemini 官方后端 (`gemini-api`)；
 * 2. 支持 Antigravity (`client-ls` / `agy-cli`) 明确返回 429 / 配额耗尽时自动无感降级接管 (`autoFallbackOnQuota`)；
 * 3. 原生适配二代仿真 (`reserved2`) 单轮极速协议 (`<cat-reply>` / `<cat-silent/>` / `<lookup/>`)、流式首气泡抢发、
 *    多轮增量瘦身 (`promptDiet`)、本地预缓存图片多模态看图 (`preCachedImages`)、角色卡/世界书/猫的记忆与实时围观账本。
 */
import { fallbackChannel } from './runtime-error-telemetry.js';
import { createExternalChatProbeMethods } from './external-chat-probe.js';
import crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { parseV2FastEnvelope } from './v5/fast-envelope.js';
import { CURATED_OPENAI_MODELS, CURATED_GEMINI_API_MODELS, normalizeExternalApiConfig, isExternalProviderConfigured, buildOpenAiChatUrl, buildOpenAiModelsUrl, buildGeminiGenerateUrl, buildGeminiModelsUrl, resolveExternalTurnModel, redactSecretsFromError, resolveExternalReasoning, routerLevels, } from './v5/external-config.js';
import { isSocialV2WakePrompt, buildExternalTurnDynamicAnchor, buildExternalSystemInstruction, loadTurnImages, normalizeExternalV2Response, } from './v5/external-history.js';
import { mergeNormalizedUsage } from './v5/external-protocol.js';
export { EXTERNAL_CHAT_PROVIDERS, DEFAULT_EXTERNAL_API_CONFIG, CURATED_OPENAI_MODELS, CURATED_GEMINI_API_MODELS, prewarmExternalChatEndpoint, isExternalChatBackendMode, isAgyInternalOnlyModelId, isQuotaExhaustedError, sanitizeExternalUrlBase, isLoopbackEndpointUrl, maskApiKeyPreview, normalizeExternalApiConfig, isExternalProviderConfigured, resolveConfiguredFallbackProvider, maskExternalApiConfig, buildOpenAiChatUrl, buildOpenAiModelsUrl, buildGeminiGenerateUrl, buildGeminiModelsUrl, resolveExternalTurnModel, resolveExternalReasoning, } from './v5/external-config.js';
export { ExternalConversationStore, parseSnapshotFromWakePrompt, isSocialV2WakePrompt, isGroupWakePrompt, buildExternalTurnDynamicAnchor, buildExternalSystemInstruction, extractPreCachedImagesFromPrompt, normalizeExternalV2Response, } from './v5/external-history.js';
export { clearUnsupportedCacheControlOrigins, isParallelSafeReadOnlyTool, executeToolCallsWithReadOnlyFanOut, shouldAttachExplicitPromptCacheControl, formatOpenAiSystemMessageContent, } from './v5/external-protocol.js';
// Probes, ordinary turns and inline follow-ups share these two boundaries.
// Cache only the ESM code. Credentials, callbacks and abort signals belong to each request.
async function runOpenAiCompatRequest(options) {
    const adapter = await import('./v5/external-openai.js');
    return adapter.runOpenAiCompatRequest({ ...options, extCfg: { ...options.extCfg, geminiApiKey: '' } });
}
async function runGeminiNativeRequest(options) {
    const adapter = await import('./v5/external-gemini.js');
    return adapter.runGeminiNativeRequest({ ...options, extCfg: { ...options.extCfg, openaiApiKey: '' } });
}
function shouldMountBuiltinExternalTools(sessionKey = '', enableBuiltinTools = 'auto') {
    if (enableBuiltinTools === false)
        return false;
    if (enableBuiltinTools === true)
        return true;
    const clean = String(sessionKey || '').trim();
    if (!clean)
        return false;
    if (clean === 'semantic-aux' || clean === 'slang:learner' || clean === 'whale-wx:vision' || clean.startsWith('internal:'))
        return false;
    return true;
}
function initializeTurn({ provider = 'openai-compat', extCfg = {}, conversationStore, conversationId = '', sessionKey = '', boundToken = '', incomingBiliDmReply = null, bridgeControlUrl = '', requestedModel = '', isQuotaFallback = false, promptText = '', workspaceDir = '', stateDir = '', tools = null, executeToolCall = null, enableBuiltinTools = 'auto', maxToolRounds, timeoutMs = 120_000, turnState = null, timeline = null, fetchImpl = fetch, onConversationId = null, onInit = null, onThinking = null, onTextDelta = null, onToolCall = null, onToolResult = null, onAssistantStep = null, onInlineHostLookup = null, } = {}) {
    const startedAt = Date.now();
    const normCfg = normalizeExternalApiConfig(extCfg);
    const effProvider = provider === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    if (!isExternalProviderConfigured(normCfg, effProvider)) {
        throw new Error(effProvider === 'gemini-api'
            ? 'Google Gemini API 尚未配置 API Key，请在控制台「模型与思考 -> AI 推理引擎」中填写后再试'
            : 'OpenAI 兼容 API 尚未配置 Base URL 或 API Key，请在控制台「模型与思考 -> AI 推理引擎」中填写后再试');
    }
    const resolvedModel = resolveExternalTurnModel(effProvider, normCfg, requestedModel, { isQuotaFallback });
    const prefix = effProvider === 'gemini-api' ? 'ext-gemini-' : 'ext-openai-';
    const hadExistingExtConv = Boolean(typeof conversationId === 'string' && conversationId.startsWith(prefix) && conversationStore?.has(conversationId));
    let activeConvId = hadExistingExtConv ? conversationId : `${prefix}${randomUUID()}`;
    onConversationId?.(activeConvId);
    onInit?.({ conversationId: activeConvId, model: resolvedModel });
    const abortCtrl = new AbortController();
    if (turnState && typeof turnState === 'object') {
        const cancel = async () => {
            if (turnState.cancelClientLs !== cancel)
                return;
            turnState.aborted = true;
            try {
                abortCtrl.abort(new Error('turn aborted'));
            }
            catch (cause) {
                fallbackChannel.publish('external-chat-backend:cleanup:executeExternalChatTurn.abort', cause);
            }
        };
        turnState.cancelClientLs = cancel;
        if (turnState.aborted) {
            try {
                abortCtrl.abort(new Error('turn aborted'));
            }
            catch (cause) {
                fallbackChannel.publish('external-chat-backend:cleanup:executeExternalChatTurn.abort', cause);
            }
        }
    }
    return {
        enableBuiltinTools,
        extCfg,
        promptText,
        tools,
        executeToolCall,
        sessionKey,
        boundToken,
        incomingBiliDmReply,
        bridgeControlUrl,
        stateDir,
        workspaceDir,
        fetchImpl,
        effProvider,
        normCfg,
        resolvedModel,
        conversationStore,
        activeConvId,
        timeline,
        roundLimit: maxToolRounds === undefined ? {} : { maxToolRounds },
        timeoutMs,
        abortCtrl,
        onThinking,
        onTextDelta,
        onToolCall,
        onToolResult,
        onAssistantStep,
        onInlineHostLookup,
        turnState,
        hadExistingExtConv,
        startedAt,
    };
}
function turnImages(options, vision, input) {
    if (!vision)
        return [];
    const { stateDir, workspaceDir, promptText } = input;
    return options.botImages ?? loadTurnImages(promptText, { stateDir, workspaceDir, sessionKey: input.sessionKey, signal: input.abortCtrl.signal });
}
async function prepareTurn(options, input) {
    const { enableBuiltinTools, extCfg, promptText, tools, executeToolCall, sessionKey, boundToken, incomingBiliDmReply, bridgeControlUrl, stateDir, workspaceDir, fetchImpl, effProvider, normCfg, resolvedModel, conversationStore, activeConvId, } = input;
    const effectiveEnableBuiltinTools = enableBuiltinTools !== 'auto' ? enableBuiltinTools : extCfg?.enableBuiltinTools !== undefined ? extCfg.enableBuiltinTools : 'auto';
    const isV2EnvelopeTurn = isSocialV2WakePrompt(promptText);
    let activeTools = [];
    let activeExecutor = null;
    if (Array.isArray(tools) && typeof executeToolCall === 'function') {
        activeTools = tools;
        activeExecutor = executeToolCall;
    }
    else if (shouldMountBuiltinExternalTools(sessionKey, effectiveEnableBuiltinTools)) {
        const externalTools = await import('./external-chat-tools.js');
        const useIntentGate = effectiveEnableBuiltinTools === 'auto' && isV2EnvelopeTurn;
        const hasBridgeSessionAuth = Boolean(sessionKey && boundToken && sessionKey !== 'semantic-aux' && !String(sessionKey).startsWith('internal:'));
        const intentRes = externalTools.sniffExternalToolIntents(promptText, { hasBridgeSessionAuth });
        if (!input.abortCtrl.signal.aborted && (!useIntentGate || intentRes.hasAnyIntent || incomingBiliDmReply)) {
            const built = externalTools.buildDefaultExternalChatToolset({
                sessionKey,
                boundToken,
                incomingBiliDmReply,
                bridgeControlUrl,
                stateDir,
                workspaceDir,
                fetchImpl,
                includeReminder: !isV2EnvelopeTurn || intentRes.matchedTools.has('qq_reminder_add'),
                includeStickerCollection: intentRes.matchedTools.has('qq_collect_sticker'),
                ...(useIntentGate ? { intentFilter: intentRes.matchedTools } : {}),
            });
            activeTools = built.tools;
            activeExecutor = built.executeToolCall;
        }
    }
    const hasFunctionTools = activeTools.length > 0 && typeof activeExecutor === 'function';
    const reasoning = effProvider === 'openai-compat' ? resolveExternalReasoning(normCfg, resolvedModel) : null;
    const acctFp = normCfg.openaiApiKey
        ? crypto.createHash('sha256').update(`${normCfg.openaiBaseUrl}|${normCfg.openaiApiKey}`).digest('hex').slice(0, 12)
        : '';
    const reasoningModel = reasoning?.name === 'DeepSeek' && (reasoning.protocol === 'deepseek' || reasoning.protocol === 'disabled') && reasoning.effort !== 'off'
        ? acctFp
            ? `${resolvedModel}@${acctFp}`
            : resolvedModel
        : '';
    const historyMessages = conversationStore ? conversationStore.getMessages(activeConvId, { reasoningModel }) : [];
    const useStaticSystemPrefix = isV2EnvelopeTurn;
    const systemInstruction = buildExternalSystemInstruction({
        promptText,
        workspaceDir,
        sessionKey,
        hasFunctionTools,
        staticPrefix: useStaticSystemPrefix,
    });
    const effectiveUserPrompt = useStaticSystemPrefix ? `${promptText}${buildExternalTurnDynamicAnchor(promptText)}` : promptText;
    const canSeeImages = normCfg.visionEnabled && (!reasoning || reasoning.vision);
    const images = await turnImages(options, canSeeImages, input);
    return {
        ...input,
        systemInstruction,
        historyMessages,
        effectiveUserPrompt,
        canSeeImages,
        fromBot: options.botImages !== undefined,
        images,
        activeTools,
        activeExecutor,
        isV2EnvelopeTurn,
        reasoningModel,
        useStaticSystemPrefix,
    };
}
function retryTurnImages(ctx) {
    if (ctx.fromBot || !ctx.canSeeImages || ctx.images.length)
        return ctx.images;
    return loadTurnImages(ctx.promptText, { signal: ctx.abortCtrl.signal, stateDir: ctx.stateDir, workspaceDir: ctx.workspaceDir, sessionKey: ctx.sessionKey });
}
async function continueTurn(ctx, runner, rawResult, firstDeltaRecorded) {
    const { promptText, sessionKey, isV2EnvelopeTurn, onInlineHostLookup, turnState, onAssistantStep, resolvedModel, conversationStore, hadExistingExtConv, activeConvId, effProvider, reasoningModel, historyMessages, useStaticSystemPrefix, normCfg, systemInstruction, activeTools, activeExecutor, roundLimit, timeoutMs, abortCtrl, fetchImpl, onThinking, timeline, onTextDelta, onToolCall, onToolResult, } = ctx;
    let finalRawResult = rawResult;
    let normalizedResponse = normalizeExternalV2Response(rawResult.response, {
        promptText,
        sessionKey,
    });
    let inlineLookupHops = 0;
    if (isV2EnvelopeTurn && typeof onInlineHostLookup === 'function' && !turnState?.aborted && (Number(rawResult.toolRoundsUsed) || 0) === 0) {
        const hop1Env = parseV2FastEnvelope(normalizedResponse);
        if (hop1Env?.kind === 'lookup') {
            const inlineLookup = await onInlineHostLookup({
                sessionKey,
                lookupEnv: hop1Env,
                rawResponse: normalizedResponse,
            });
            if (inlineLookup?.handled && inlineLookup?.continuationPrompt && !turnState?.aborted) {
                inlineLookupHops = 1;
                const hop1Usage = rawResult.lastRoundUsage || rawResult.usage;
                const hop1StepOffset = (Number.isInteger(rawResult.finalStepIndex) ? rawResult.finalStepIndex : 0) + 1;
                onAssistantStep?.({
                    stepIndex: Math.max(0, hop1StepOffset - 1),
                    text: '',
                    model: rawResult.model || resolvedModel,
                    usage: hop1Usage,
                    cacheKnown: Boolean(hop1Usage?.cacheKnown),
                });
                if (conversationStore && (!hadExistingExtConv || conversationStore.has(activeConvId))) {
                    conversationStore.appendTurn(activeConvId, {
                        provider: effProvider,
                        model: rawResult.model || resolvedModel,
                        userText: promptText,
                        reasoning: rawResult.reasoning,
                        reasoningFor: reasoningModel,
                        assistantText: normalizedResponse,
                    });
                }
                const hop2History = conversationStore && conversationStore.has(activeConvId)
                    ? conversationStore.getMessages(activeConvId, { reasoningModel })
                    : [
                        ...historyMessages,
                        { role: 'user', text: promptText },
                        { role: 'assistant', text: normalizedResponse, reasoning: rawResult.reasoning },
                    ];
                const hop2UserPrompt = useStaticSystemPrefix
                    ? `${inlineLookup.continuationPrompt}${buildExternalTurnDynamicAnchor(inlineLookup.continuationPrompt)}`
                    : inlineLookup.continuationPrompt;
                const hop2Raw = await runner({
                    extCfg: normCfg,
                    model: resolvedModel,
                    systemInstruction,
                    historyMessages: hop2History,
                    promptText: hop2UserPrompt,
                    images: await retryTurnImages(ctx),
                    tools: activeTools,
                    executeToolCall: activeExecutor,
                    ...roundLimit,
                    isV2EnvelopeTurn,
                    timeoutMs,
                    signal: abortCtrl.signal,
                    fetchImpl,
                    onThinking,
                    onTextDelta: (delta, stepIdx, fullSoFar) => {
                        if (!firstDeltaRecorded && delta && delta.trim()) {
                            firstDeltaRecorded = true;
                            if (timeline)
                                timeline.textAt ??= Date.now();
                        }
                        onTextDelta?.(delta, hop1StepOffset + (Number(stepIdx) || 0), fullSoFar);
                    },
                    onToolCall: (ev) => {
                        if (timeline)
                            timeline.tools = true;
                        onToolCall?.(ev);
                    },
                    onToolResult,
                    onIntermediateStep: ({ stepIndex, model: stepModel, usage: stepUsage, cacheKnown }) => {
                        onAssistantStep?.({
                            stepIndex: hop1StepOffset + (Number(stepIndex) || 0),
                            text: '',
                            model: stepModel || resolvedModel,
                            usage: stepUsage,
                            cacheKnown: Boolean(cacheKnown),
                        });
                    },
                });
                if (timeline)
                    timeline.completedAt = Date.now();
                const merged = mergeNormalizedUsage(rawResult.usage, hop2Raw.usage);
                const mergedUsage = { ...merged, cached_tokens: merged.cache_read_tokens };
                finalRawResult = {
                    ...hop2Raw,
                    usage: mergedUsage,
                    toolRoundsUsed: (Number(rawResult.toolRoundsUsed) || 0) + (Number(hop2Raw.toolRoundsUsed) || 0),
                    finalStepIndex: hop1StepOffset + (Number.isInteger(hop2Raw.finalStepIndex) ? hop2Raw.finalStepIndex : 0),
                };
                normalizedResponse = normalizeExternalV2Response(hop2Raw.response, {
                    promptText: inlineLookup.continuationPrompt,
                    sessionKey,
                });
                if (conversationStore && !turnState?.aborted && normalizedResponse && conversationStore.has(activeConvId)) {
                    conversationStore.appendTurn(activeConvId, {
                        provider: effProvider,
                        model: hop2Raw.model || resolvedModel,
                        userText: inlineLookup.continuationPrompt,
                        reasoning: hop2Raw.reasoning,
                        reasoningFor: reasoningModel,
                        assistantText: normalizedResponse,
                    });
                }
            }
        }
    }
    return { inlineLookupHops, normalizedResponse, finalRawResult };
}
/**
 * 执行单轮或多步受控 Function Calling 外部聊天 API 请求（OpenAI 兼容 / Google Gemini 官方 API），
 * 完整对齐 `executeClientLsTurn` 的流式回调、工具事件与会话轮转语义。
 */
export async function executeExternalChatTurn(options = {}) {
    const input = initializeTurn(options);
    const state = input.turnState;
    const cancel = state?.cancelClientLs;
    try {
        return await runPreparedTurn(await prepareTurn(options, input));
    }
    finally {
        if (state && state.cancelClientLs === cancel)
            state.cancelClientLs = null;
    }
}
async function runPreparedTurn(ctx) {
    const { timeline, effProvider, normCfg, resolvedModel, systemInstruction, historyMessages, effectiveUserPrompt, images, activeTools, activeExecutor, roundLimit, isV2EnvelopeTurn, timeoutMs, abortCtrl, fetchImpl, onThinking, onTextDelta, onToolCall, onToolResult, onAssistantStep, conversationStore, turnState, hadExistingExtConv, activeConvId, promptText, reasoningModel, startedAt, } = ctx;
    if (timeline)
        timeline.sentAt ??= Date.now();
    const runner = effProvider === 'gemini-api' ? runGeminiNativeRequest : runOpenAiCompatRequest;
    let firstDeltaRecorded = false;
    const rawResult = await runner({
        extCfg: normCfg,
        model: resolvedModel,
        systemInstruction,
        historyMessages,
        promptText: effectiveUserPrompt,
        images,
        tools: activeTools,
        executeToolCall: activeExecutor,
        ...roundLimit,
        isV2EnvelopeTurn,
        timeoutMs,
        signal: abortCtrl.signal,
        fetchImpl,
        onThinking,
        onTextDelta: (delta, stepIdx, fullSoFar) => {
            if (!firstDeltaRecorded && delta && delta.trim()) {
                firstDeltaRecorded = true;
                if (timeline)
                    timeline.textAt ??= Date.now();
            }
            onTextDelta?.(delta, stepIdx, fullSoFar);
        },
        onToolCall: (ev) => {
            if (timeline)
                timeline.tools = true;
            onToolCall?.(ev);
        },
        onToolResult,
        onIntermediateStep: ({ stepIndex, model: stepModel, usage: stepUsage, cacheKnown }) => {
            onAssistantStep?.({
                stepIndex,
                text: '',
                model: stepModel || resolvedModel,
                usage: stepUsage,
                cacheKnown: Boolean(cacheKnown),
            });
        },
    });
    if (timeline)
        timeline.completedAt = Date.now();
    const { inlineLookupHops, normalizedResponse, finalRawResult } = await continueTurn(ctx, runner, rawResult, firstDeltaRecorded);
    if (inlineLookupHops === 0 &&
        conversationStore &&
        !turnState?.aborted &&
        normalizedResponse &&
        (!hadExistingExtConv || conversationStore.has(activeConvId))) {
        conversationStore.appendTurn(activeConvId, {
            provider: effProvider,
            model: finalRawResult.model || resolvedModel,
            userText: promptText,
            reasoning: finalRawResult.reasoning,
            reasoningFor: reasoningModel,
            assistantText: normalizedResponse,
        });
    }
    const finalStepUsage = finalRawResult.lastRoundUsage || finalRawResult.usage;
    onAssistantStep?.({
        stepIndex: Number.isInteger(finalRawResult.finalStepIndex) ? finalRawResult.finalStepIndex : 0,
        text: normalizedResponse,
        model: finalRawResult.model || resolvedModel,
        usage: finalStepUsage,
        cacheKnown: Boolean(finalStepUsage?.cacheKnown),
    });
    const totalTurnMs = Math.max(1, Date.now() - startedAt);
    const lastStepPromptTokens = Number(finalRawResult.lastStepPromptTokens ?? finalRawResult.usage?.input_tokens) || 0;
    return {
        conversationId: activeConvId,
        model: finalRawResult.model || resolvedModel,
        response: normalizedResponse,
        usage: finalRawResult.usage,
        lastStepPromptTokens,
        toolRoundsUsed: Number(finalRawResult.toolRoundsUsed) || 0,
        inlineLookupHops,
        timings: {
            backend: effProvider,
            totalTurnMs,
        },
    };
}
const { probeExternalChatModels, testExternalChatConnectivity, prewarmExternalChatConnection } = createExternalChatProbeMethods({
    normalizeExternalApiConfig,
    isExternalProviderConfigured,
    CURATED_GEMINI_API_MODELS,
    CURATED_OPENAI_MODELS,
    buildGeminiModelsUrl,
    buildOpenAiModelsUrl,
    routerLevels,
    resolveExternalReasoning,
    buildGeminiGenerateUrl,
    buildOpenAiChatUrl,
    runGeminiNativeRequest,
    runOpenAiCompatRequest,
    redactSecretsFromError,
});
export { probeExternalChatModels, testExternalChatConnectivity, prewarmExternalChatConnection };
