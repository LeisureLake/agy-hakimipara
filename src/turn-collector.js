// 通用 RPC 解包与回合文本收集器（零外部依赖，兼容 AGY CLI 与可选后端）。
/** 把 RpcResponse 的结果槽解出来；业务错误直接抛出。 */
export function unwrap(response, label) {
    const result = response?.result;
    if (result?.ok)
        return result.value;
    const code = result?.error?.code ?? 'unknown';
    const message = result?.error?.message ?? 'unknown error';
    throw new Error(`${label} failed: ${code}: ${message}`);
}
/** 在会话事件流里收集一次 turn 的 assistant 文本（按 turn 分组）。 */
export function createTurnCollector() {
    const turns = new Map();
    return {
        push(event) {
            if (event.type === 'turn/start') {
                turns.set(event.data.turn, { text: '' });
                return null;
            }
            if (event.type === 'assistant/chunk') {
                return null;
            }
            if (event.type === 'assistant/message') {
                const t = turns.get(event.data.turn);
                if (!t)
                    return null;
                for (const block of event.data.message?.content ?? []) {
                    if (block?.type === 'text' && typeof block.text === 'string')
                        t.text += block.text;
                }
                return null;
            }
            if (event.type === 'turn/end') {
                const t = turns.get(event.data.turn);
                turns.delete(event.data.turn);
                if (!t)
                    return null;
                return { turn: event.data.turn, reason: event.data.reason, text: t.text };
            }
            return null;
        },
        has(turn) {
            return turns.has(turn);
        },
        size() {
            return turns.size;
        },
    };
}
/** 从 assistant 消息的 ContentBlock[] 中提取纯文本。 */
export function blocksToText(content) {
    return (content ?? [])
        .filter((b) => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('');
}
