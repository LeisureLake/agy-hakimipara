import { fallbackChannel } from '../runtime-error-telemetry.js';
export const asMap = (value) => (value !== null && typeof value === 'object' ? value : {});
export const readRows = (value) => (Array.isArray(value) ? value : []);
/**
 * 稳健从模型输出文本提取严格 JSON 对象（自动剥离 ```json 围栏与前后闲聊）。
 */
export function parseStrictJsonObject(rawText) {
    const s = String(rawText ?? '').trim();
    if (!s)
        throw new SyntaxError('模型返回为空');
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
    const candidate = fenced ? fenced[1].trim() : s;
    try {
        const direct = JSON.parse(candidate);
        if (direct && typeof direct === 'object' && !Array.isArray(direct))
            return asMap(direct);
    }
    catch (cause) {
        fallbackChannel.publish('semantic-backend:lookup:parseStrictJsonObject.parse', cause);
    }
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        const sliced = candidate.slice(firstBrace, lastBrace + 1);
        const parsed = JSON.parse(sliced);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
            return asMap(parsed);
    }
    throw new SyntaxError('无法解析模型 JSON 输出');
}
/**
 * 规范化 LLM 产出的属性键（factKey）：
 * 保持「分类.属性」或精简属性标识（如 `外设.键盘`、`居住.城市`、`居住城市`），
 * 自动剥离误写入键名的 `=具体值` / `:具体值` 或第三段具体取值（如 `外设.键盘.青轴` -> `外设.键盘`）。
 */
export function sanitizeCanonicalFactKey(rawKey = '') {
    let k = String(rawKey ?? '')
        .trim()
        .replace(/^["'`「【]+|["'`」】]+$/g, '');
    if (!k)
        return '';
    k = k.split(/[=＝:：]/)[0].trim();
    if (!k || k.length > 28 || /[\s，,。！？!?；;（）()\[\]]/.test(k))
        return '';
    const parts = k
        .split(/[\.·\/]/)
        .map((p) => p.trim())
        .filter(Boolean);
    if (parts.length === 0)
        return '';
    if (parts.length >= 2) {
        return `${parts[0].slice(0, 12)}.${parts[1].slice(0, 14)}`;
    }
    return parts[0].slice(0, 24);
}
