export async function consumeSseDataEvents(responseBody, onDataPayload) {
    if (!responseBody || typeof responseBody[Symbol.asyncIterator] !== 'function') {
        return;
    }
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let eventDataLines = [];
    const flushEvent = () => {
        if (eventDataLines.length === 0)
            return;
        const joined = eventDataLines.join('\n').trim();
        eventDataLines = [];
        if (!joined || joined === '[DONE]')
            return;
        onDataPayload(joined);
    };
    for await (const chunk of responseBody) {
        const textChunk = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
        buffer += textChunk;
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
            const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, '');
            buffer = buffer.slice(nlIdx + 1);
            if (rawLine === '') {
                flushEvent();
                continue;
            }
            if (rawLine.startsWith(':'))
                continue;
            if (rawLine.startsWith('data:')) {
                const payload = rawLine.slice(5).trimStart();
                if (payload === '[DONE]') {
                    flushEvent();
                    return;
                }
                eventDataLines.push(payload);
            }
        }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
        for (const rawLine of buffer.split(/\r?\n/)) {
            if (rawLine.startsWith('data:')) {
                const payload = rawLine.slice(5).trimStart();
                if (payload && payload !== '[DONE]')
                    eventDataLines.push(payload);
            }
        }
    }
    flushEvent();
}
export function normalizeOpenAiUsagePayload(usage, promptChars = 0, outputChars = 0) {
    if (!usage || typeof usage !== 'object') {
        const estIn = Math.max(1, Math.ceil(promptChars / 3));
        const estOut = Math.max(0, Math.ceil(outputChars / 3));
        return {
            input_tokens: estIn,
            cache_read_tokens: 0,
            output_tokens: estOut,
            thinking_tokens: 0,
            total_tokens: estIn + estOut,
            estimated: true,
        };
    }
    const promptTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const completionTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
    const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cache_read_input_tokens ?? usage.cache_read_tokens ?? 0) || 0;
    const reasoningTokens = Number(usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens ?? usage.thinking_tokens ?? 0) || 0;
    const totalTokens = Number(usage.total_tokens ?? 0) || promptTokens + completionTokens;
    return {
        input_tokens: Math.max(0, promptTokens),
        cache_read_tokens: Math.max(0, cachedTokens),
        output_tokens: Math.max(0, completionTokens),
        thinking_tokens: Math.max(0, reasoningTokens),
        total_tokens: Math.max(0, totalTokens),
        cacheKnown: cachedTokens > 0 || usage.prompt_tokens_details?.cached_tokens !== undefined || usage.prompt_cache_hit_tokens !== undefined,
    };
}
export function normalizeGeminiUsagePayload(usageMeta, promptChars = 0, outputChars = 0) {
    if (!usageMeta || typeof usageMeta !== 'object') {
        const estIn = Math.max(1, Math.ceil(promptChars / 3));
        const estOut = Math.max(0, Math.ceil(outputChars / 3));
        return {
            input_tokens: estIn,
            cache_read_tokens: 0,
            output_tokens: estOut,
            thinking_tokens: 0,
            total_tokens: estIn + estOut,
            estimated: true,
        };
    }
    const promptTokens = Number(usageMeta.promptTokenCount ?? 0) || 0;
    const cachedTokens = Number(usageMeta.cachedContentTokenCount ?? 0) || 0;
    const outputTokens = Number(usageMeta.candidatesTokenCount ?? 0) || 0;
    const thoughtTokens = Number(usageMeta.thoughtsTokenCount ?? 0) || 0;
    const totalTokens = Number(usageMeta.totalTokenCount ?? 0) || promptTokens + outputTokens + thoughtTokens;
    return {
        input_tokens: Math.max(0, promptTokens),
        cache_read_tokens: Math.max(0, cachedTokens),
        output_tokens: Math.max(0, outputTokens),
        thinking_tokens: Math.max(0, thoughtTokens),
        total_tokens: Math.max(0, totalTokens),
        cacheKnown: cachedTokens > 0 || usageMeta.cachedContentTokenCount !== undefined,
    };
}
export function mergeNormalizedUsage(acc, next) {
    if (!acc)
        return { ...next };
    if (!next)
        return { ...acc };
    return {
        input_tokens: (Number(acc.input_tokens) || 0) + (Number(next.input_tokens) || 0),
        cache_read_tokens: (Number(acc.cache_read_tokens) || 0) + (Number(next.cache_read_tokens) || 0),
        output_tokens: (Number(acc.output_tokens) || 0) + (Number(next.output_tokens) || 0),
        thinking_tokens: (Number(acc.thinking_tokens) || 0) + (Number(next.thinking_tokens) || 0),
        total_tokens: (Number(acc.total_tokens) || 0) + (Number(next.total_tokens) || 0),
        cacheKnown: Boolean(acc.cacheKnown || next.cacheKnown),
        ...(acc.estimated && next.estimated ? { estimated: true } : {}),
    };
}
const PARALLEL_SAFE_READ_ONLY_TOOLS = new Set([
    'cat_memory_lookup',
    'qq_get_unread',
    'qq_get_recent',
    'qq_search_history',
    'qq_get_history_context',
    'qq_get_group_member_info',
    'qq_get_group_member_list',
    'qq_get_friend_list',
    'qq_get_group_list',
    'qq_get_msg',
    'qq_social_state',
    'qq_get_prompt',
    'web_search',
    'web_fetch',
    'fact_check_lookup',
]);
export const unsupportedCacheControlOrigins = new Set();
export function clearUnsupportedCacheControlOrigins() {
    unsupportedCacheControlOrigins.clear();
}
export function isParallelSafeReadOnlyTool(toolName = '') {
    const clean = String(toolName || '').trim();
    if (!clean)
        return false;
    if (PARALLEL_SAFE_READ_ONLY_TOOLS.has(clean))
        return true;
    const bare = clean.replace(/^mcp__[A-Za-z0-9_-]+__/, '');
    return PARALLEL_SAFE_READ_ONLY_TOOLS.has(bare);
}
/**
 * 对同一轮模型返回的多个工具调用按顺序切分批次：
 * - 相邻的纯只读工具（如 `cat_memory_lookup` + `qq_get_recent` + `web_search`）使用 `Promise.all` 并发执行；
 * - 带有写状态或发消息副作用的工具（如 `qq_send_message`、`qq_mark_read`）严格串行保序；
 * - 始终保持 `stepIndex`、`onToolCall`、`onToolResult` 与返回结果顺序与模型声明顺序 100% 一致。
 */
export async function executeToolCallsWithReadOnlyFanOut(calls = [], runSingleCall, { signal = null, allocateStep = () => 0, onAnnounceCall = null, onCompleteCall = null, } = {}) {
    const results = [];
    let idx = 0;
    while (idx < calls.length) {
        if (signal?.aborted)
            break;
        const cur = calls[idx];
        if (!isParallelSafeReadOnlyTool(cur?.name)) {
            const stepIdx = allocateStep();
            onAnnounceCall?.(cur, stepIdx);
            const outcome = await runSingleCall(cur, stepIdx);
            onCompleteCall?.(cur, stepIdx, outcome);
            results.push({ call: cur, stepIdx, outcome });
            idx += 1;
            continue;
        }
        const batch = [];
        while (idx < calls.length && isParallelSafeReadOnlyTool(calls[idx]?.name)) {
            const item = calls[idx];
            const stepIdx = allocateStep();
            batch.push({ call: item, stepIdx });
            idx += 1;
        }
        for (const entry of batch) {
            onAnnounceCall?.(entry.call, entry.stepIdx);
        }
        const outcomes = await Promise.all(batch.map((entry) => Promise.resolve().then(() => runSingleCall(entry.call, entry.stepIdx))));
        for (let b = 0; b < batch.length; b += 1) {
            onCompleteCall?.(batch[b].call, batch[b].stepIdx, outcomes[b]);
            results.push({ call: batch[b].call, stepIdx: batch[b].stepIdx, outcome: outcomes[b] });
        }
    }
    return results;
}
export function shouldAttachExplicitPromptCacheControl(baseUrl = '', model = '', extCfg = {}) {
    if (extCfg?.promptCacheControl === false)
        return false;
    let originKey = '';
    try {
        originKey = new URL(String(baseUrl || '').trim()).origin.toLowerCase();
    }
    catch {
        originKey = String(baseUrl || '')
            .trim()
            .toLowerCase();
    }
    if (originKey && unsupportedCacheControlOrigins.has(originKey))
        return false;
    if (extCfg?.promptCacheControl === true)
        return true;
    const hay = `${originKey} ${String(model || '').toLowerCase()}`;
    return /anthropic|claude|openrouter\.ai/.test(hay);
}
export function formatOpenAiSystemMessageContent(systemInstruction = '', useCacheControl = false) {
    const text = String(systemInstruction ?? '');
    if (!useCacheControl || text.length < 256)
        return text;
    return [
        {
            type: 'text',
            text,
            cache_control: { type: 'ephemeral' },
        },
    ];
}
