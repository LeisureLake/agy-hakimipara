import { normalizeSemanticAuxConfig } from '../semantic-backend.js';
import { buildApiUrl } from './semantic-provider.js';
function tokens(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        throw Error('missing usage');
    return value;
}
// Only the configured auxiliary provider is available. Never inherit the
// conversation, owner profile, arbitrary URLs, tools or fallback credentials.
export function createPluginModel(read, record, send = fetch) {
    return async (id, prompt, signal) => {
        const cfg = normalizeSemanticAuxConfig(read());
        const model = cfg.openaiChatModel;
        if (!cfg.enabled || cfg.backend !== 'openai-compatible' || !model)
            throw Error('aux disabled');
        const endpoint = new URL(buildApiUrl(cfg.openaiBaseUrl, '/chat/completions'));
        if (endpoint.username || endpoint.password || (endpoint.protocol !== 'https:' &&
            !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))))
            throw Error('invalid endpoint');
        signal.throwIfAborted();
        const res = await send(endpoint, { method: 'POST', redirect: 'error', signal,
            headers: { 'Content-Type': 'application/json', ...(cfg.openaiApiKey ? { Authorization: 'Bearer ' + cfg.openaiApiKey } : {}) },
            body: JSON.stringify({ model, max_tokens: 256, stream: false, messages: [{ role: 'user', content: prompt }] }) });
        if (!res.ok)
            throw Error('provider failure');
        const data = await res.json();
        const inputTokens = tokens(data.usage?.prompt_tokens), outputTokens = tokens(data.usage?.completion_tokens);
        record('plugin:' + id, { type: 'assistant/message', data: { model, usage: { inputTokens, outputTokens } } });
        signal.throwIfAborted();
        const text = data.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim())
            throw Error('no content');
        return text;
    };
}
