import { parseStrictJsonObject, asMap } from './semantic-json.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
export function buildApiUrl(baseUrl, suffixPath) {
    const cleanBase = String(baseUrl || '')
        .trim()
        .replace(/\/+$/, '');
    if (!cleanBase)
        throw new Error('未配置 API Base URL');
    const cleanSuffix = suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`;
    if (cleanBase.toLowerCase().endsWith(cleanSuffix.toLowerCase())) {
        return cleanBase;
    }
    return `${cleanBase}${cleanSuffix}`;
}
function thinkingOffParams(model) {
    return /glm|^zhipu/i.test(model) ? { thinking: { type: 'disabled' } } : { enable_thinking: false };
}
function isThinkingRejection(value, field) {
    const err = asMap(value);
    const namesField = (value) => {
        if (typeof value !== 'string')
            return false;
        const key = value
            .trim()
            .toLowerCase()
            .replace(/^(?:body\.)?(?:extra_body\.)?/, '');
        return key === field || (field === 'thinking' && key === 'thinking.type');
    };
    const message = (typeof value === 'string' ? value : String(err?.message ?? err?.msg ?? '')).trim();
    const param = err?.param || err?.field || (Array.isArray(err?.loc) && err.loc.join('.'));
    if (param) {
        // 结构化错误以参数路径为准，不能用消息里提到的其他字段替代。
        if (!namesField(param))
            return false;
        const code = /^(?:extra_forbidden|(?:unknown|unrecognized|unsupported|unexpected)_(?:parameter|argument|field|keyword_argument))$/i;
        if (code.test(String(err.code)) || code.test(String(err.type)))
            return true;
        if (/^(?:(?:unknown|unrecognized|unsupported|unexpected) (?:parameter|argument|field)|未知参数|不支持该参数)[.!。！]?$/i.test(message))
            return true;
    }
    // 只识别以参数拒绝开头的诊断，不在提示词回显、示例或引文里搜索可重发的理由。
    const prefix = /^(?:(?:unknown|unrecognized|unsupported|unexpected)(?: (?:request|keyword))?(?: (?:parameter|argument|field|key)(?: supplied)?)?|(?:不支持|未知|无法识别)(?:的)?(?:参数|字段)?)[\s:：]+/i.exec(message);
    if (prefix) {
        const name = /^(['"`]?)([\w-]+(?:\.[\w-]+)*)\1(?=$|[\s,，;；。!！]|\.(?!\w))/.exec(message.slice(prefix[0].length));
        return namesField(name?.[2]);
    }
    const suffix = /^(?:(?:parameter|argument|field|参数|字段)\s*)?(['"`]?)([\w-]+(?:\.[\w-]+)*)\1\s+(?:is )?(?:unsupported|not (?:supported|allowed|permitted)|不支持)(?=$|[\s,，;；。.!！])/i;
    return namesField(suffix.exec(message)?.[2]);
}
// 只读少量 400 诊断，不记录或转发可能含提示词、密钥的上游正文。
async function rejectedThinkingParam(res, field) {
    const limit = 8192;
    let text;
    try {
        if (res.body?.[Symbol.asyncIterator]) {
            const chunks = [];
            let size = 0;
            for await (const chunk of res.body) {
                size += chunk.byteLength;
                if (size > limit)
                    return false;
                chunks.push(chunk);
            }
            text = Buffer.concat(chunks).toString('utf8');
        }
        else {
            text = await res.text();
            if (text.length > limit)
                return false;
        }
    }
    catch {
        return false;
    }
    let detail = text;
    try {
        const json = JSON.parse(text);
        detail = asMap(json).error ?? asMap(json).detail ?? json;
    }
    catch (cause) {
        /* 部分兼容接口返回纯文本 */
        fallbackChannel.publish('semantic-backend:lookup:rejectedThinkingParam.parse', cause);
    }
    return (Array.isArray(detail) ? detail : [detail]).some((err) => isThinkingRejection(err, field));
}
function redirectPolicy(position, channel) {
    return position > 1 || channel.memoryOnly ? 'manual' : 'follow';
}
function createSend({ fetchImpl, log }) {
    // 两次请求复用同一信号和原始载荷，不延长当前通道的总预算，也不改变下一通道的设置。
    async function postChat(endpoint, init, payload, { disableThinking, position = 1, stillActive }, timeout) {
        const withinBudget = (promise) => (timeout ? Promise.race([promise, timeout]) : promise);
        const send = (body) => withinBudget(fetchImpl(endpoint, { ...init, body: JSON.stringify(body) }));
        if (!disableThinking)
            return send(payload);
        const extra = thinkingOffParams(payload.model);
        const res = await send({ ...payload, ...extra });
        if (res.status !== 400 || init.signal.aborted)
            return res;
        // 已收到 400。诊断超时仍保留该拒绝，不能将原内容转发给备用通道。
        const rejected = await withinBudget(rejectedThinkingParam(res, Object.keys(extra)[0])).catch(() => false);
        if (!rejected || init.signal.aborted || !stillActive?.())
            return res;
        log(`[semantic-aux] #${position} 不支持关闭思考参数，移除参数重试一次`);
        return send(payload);
    }
    async function requestOpenAiChat(channel, messages, budget) {
        const { baseUrl, apiKey, model, position } = channel;
        const endpoint = buildApiUrl(baseUrl, '/chat/completions');
        const headers = { 'content-type': 'application/json' };
        if (apiKey)
            headers.authorization = `Bearer ${apiKey}`;
        const payload = { model, temperature: 0.1, messages };
        const controller = new AbortController();
        let timer;
        // 包含读取响应体的耗时。即便自定义 fetch 忽略 abort，也要按时释放调用方。
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                controller.abort();
                reject(new Error('timeout'));
            }, budget);
        });
        let res, text;
        try {
            const redirect = redirectPolicy(position, channel);
            const init = { method: 'POST', headers, signal: controller.signal, redirect };
            res = await postChat(endpoint, init, payload, channel, timeout);
            if (res.ok)
                text = await Promise.race([res.text(), timeout]);
            else
                controller.abort();
        }
        catch (err) {
            const timedOut = controller.signal.aborted || asMap(err).name === 'TimeoutError' || asMap(err).name === 'AbortError';
            // 不输出请求头、供应商错误正文或可能携带密钥的底层异常。
            throw Object.assign(new Error(timedOut ? 'OpenAI Chat 请求超时' : 'OpenAI Chat 网络错误'), {
                retryable: true,
                timedOut,
                code: timedOut ? 'ETIMEDOUT' : 'NETWORK_ERROR',
            });
        }
        finally {
            clearTimeout(timer);
        }
        if (!res.ok) {
            const status = Number(res.status);
            throw Object.assign(new Error(`OpenAI Chat HTTP ${status}`), {
                status,
                retryable: status === 429 || (status >= 500 && status < 600),
            });
        }
        let json;
        try {
            json = JSON.parse(text);
        }
        catch {
            throw new SyntaxError('OpenAI Chat 响应不是有效 JSON');
        }
        const message = json?.choices?.[0]?.message ?? json?.message;
        return {
            content: String(message?.content ?? json?.message?.content ?? ''),
            reasoning: typeof message?.reasoning_content === 'string' ? message.reasoning_content.slice(0, 2000) : '',
        };
    }
    return { postChat, requestOpenAiChat };
}
function createImageDescription({ readCfg, primaryUnchanged }, postChat) {
    /**
     * 后台异步视觉摘要器：当已启用 OpenAI 兼容多模态模型时，对群聊图片提取 <=45 字的一句话客观画面摘要；
     * 未启用或不支持视觉输入时返回空字符串，由上层无缝回退至零 Token 几何特征摘要。
     */
    async function describeImageWithLlm({ base64Data = '', mimeType = 'image/jpeg', sender = '群友', contextText = '', timeoutMs = 8000 } = {}) {
        const cfg = readCfg();
        if (!cfg.enabled || cfg.backend !== 'openai-compatible' || !cfg.openaiBaseUrl || !base64Data) {
            return '';
        }
        const endpoint = buildApiUrl(cfg.openaiBaseUrl, '/chat/completions');
        const model = cfg.openaiChatModel || 'gpt-4o-mini';
        const headers = { 'content-type': 'application/json' };
        if (cfg.openaiApiKey)
            headers.authorization = `Bearer ${cfg.openaiApiKey}`;
        const effTimeout = Math.min(20_000, Math.max(2000, Number(timeoutMs) || 8000));
        // 图片仍仅发送给主模型，不能因开启了文本备用通道而转发图片。
        const init = { method: 'POST', headers, signal: AbortSignal.timeout(effTimeout) };
        const payload = {
            model,
            temperature: 0.1,
            max_tokens: 120,
            messages: [
                {
                    role: 'system',
                    content: '你是群聊后台客观图片摘要器。请用一句话（15~45个汉字）客观概括图片核心内容（如截图文字重点、事物、表情包梗点），严禁编造，仅输出 JSON：{"caption":"客观画面摘要"}。',
                },
                {
                    role: 'user',
                    content: [
                        {
                            type: 'text',
                            text: `发送者: ${sender}${contextText ? ` | 附文: ${contextText.slice(0, 80)}` : ''}`,
                        },
                        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64Data}` } },
                    ],
                },
            ],
        };
        const res = await postChat(endpoint, init, payload, {
            disableThinking: cfg.disableThinking && cfg.disableThinkingScope === 'all',
            stillActive: () => primaryUnchanged(cfg),
        });
        if (!res.ok)
            return '';
        const json = JSON.parse(await res.text());
        const content = String(json?.choices?.[0]?.message?.content ?? '').trim();
        if (!content)
            return '';
        try {
            const obj = parseStrictJsonObject(content);
            return String(obj?.caption || '')
                .trim()
                .slice(0, 90);
        }
        catch {
            return content
                .replace(/^["'`]+|["'`]+$/g, '')
                .trim()
                .slice(0, 90);
        }
    }
    return describeImageWithLlm;
}
function authorizedFallbacks(cfg, images) {
    return images.length ? [] : cfg.openaiFallbacks;
}
function contentParts(text, images) {
    if (!images.length)
        return text;
    return [{ type: 'text', text }, ...images.slice(0, 2).map(img => ({
            type: 'image_url', image_url: { url: 'data:' + img.mimeType + ';base64,' + img.data },
        }))];
}
export function createSemanticProvider(context) {
    const { primaryUnchanged, sourceCfg, normalizeOpenaiFallbacks, thinkingScope, log } = context;
    const { postChat, requestOpenAiChat } = createSend(context);
    async function callOpenAiChat({ images, systemPrompt, userPrompt, cfg, saved, timeoutMs, taskKind, modelLabel }) {
        const { openaiBaseUrl: baseUrl, openaiApiKey: apiKey, openaiChatModel: model } = cfg;
        const inScope = (scope) => taskKind === 'silence_judge' || scope === 'all';
        const applyDisableThinking = inScope(cfg.disableThinkingScope);
        const channels = [
            {
                baseUrl,
                apiKey,
                model: model || 'gpt-4o-mini',
                position: 1,
                memoryOnly: taskKind === 'memory_override',
                disableThinking: cfg.disableThinking && applyDisableThinking,
                stillActive: () => primaryUnchanged(saved),
            },
            ...authorizedFallbacks(cfg, images)
                .map((entry, index) => ({
                ...entry,
                position: index + 2,
            }))
                .filter((entry) => entry.enabled),
        ];
        const messages = [...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []), { role: 'user', content: contentParts(userPrompt, images) }];
        // 带图片时只允许首个通道。
        // 总预算不随通道数增加。为每个可用通道留出时间，快速失败时剩余时间留给后续模型。
        const deadline = performance.now() + timeoutMs;
        // 手写配置可能没有 ID。只按唯一的地址和模型补齐 ID，绝不继承已撤销的密钥。
        const refs = cfg.openaiFallbacks.map(({ id, baseUrl, model }) => ({ id, baseUrl, model }));
        function currentFallback(channel) {
            const live = sourceCfg();
            if (live.backend !== cfg.backend || (cfg.enabled && !live.enabled) || !Array.isArray(live.openaiFallbacks))
                return;
            const active = normalizeOpenaiFallbacks(live.openaiFallbacks, refs);
            const row = active.find((entry) => entry.id === channel.id &&
                entry.enabled &&
                entry.baseUrl === channel.baseUrl &&
                entry.model === channel.model &&
                entry.apiKey === channel.apiKey);
            return row && { ...row, scope: thinkingScope(live.disableThinkingScope) };
        }
        let lastError;
        for (const [index, channel] of channels.entries()) {
            // 切换前复核授权并采用最新策略。若收到 400 时策略又变了，不再按旧设置重发。
            if (index > 0) {
                const live = currentFallback(channel);
                if (!live)
                    continue;
                // 保留本次调用的覆盖设置。等待主通道期间若收紧了范围，备用也须遵守。
                channel.disableThinking = live.disableThinking && applyDisableThinking && (live.scope === saved.disableThinkingScope || inScope(live.scope));
                channel.stillActive = () => {
                    const current = currentFallback(channel);
                    return current && current.disableThinking === live.disableThinking && current.scope === live.scope;
                };
            }
            const remaining = deadline - performance.now();
            if (remaining <= 0)
                throw Object.assign(new Error('OpenAI Chat 总请求超时'), { timedOut: true });
            const budget = Math.ceil(remaining / (channels.length - index));
            const { position } = channel;
            const model = modelLabel(channel.model);
            const label = `[semantic-aux] #${position} ${model || '未显示模型名'}`;
            if (lastError)
                log(`${label} 开始重试（${asMap(lastError).message}）`);
            try {
                const result = await requestOpenAiChat(channel, messages, budget);
                if (channels.length > 1)
                    log(`${label} 成功`);
                return { ...result, model, position };
            }
            catch (err) {
                Object.defineProperty(err, 'auxModel', { value: model });
                if (!asMap(err).retryable || index === channels.length - 1)
                    throw err;
                lastError = err;
            }
        }
        throw lastError;
    }
    return { callOpenAiChat, describeImageWithLlm: createImageDescription(context, postChat) };
}
