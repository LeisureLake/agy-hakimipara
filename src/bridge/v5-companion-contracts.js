import { memoryReady } from '../v5/semantic-memory-channel.js';
export function memoryTaskReady(sc, allowBuiltin = false) {
    return memoryReady({
        enabled: allowBuiltin || !!sc?.enabled, backend: sc?.backend ?? 'antigravity', openaiBaseUrl: sc?.openaiBaseUrl ?? '',
        memoryModelBackend: sc?.memoryModelBackend ?? 'inherit', memoryAntigravityModel: sc?.memoryAntigravityModel ?? '',
        memoryOpenaiBaseUrl: sc?.memoryOpenaiBaseUrl ?? '', memoryOpenaiModel: sc?.memoryOpenaiModel ?? '',
    });
}
export function browseError(e) {
    return e && typeof e === 'object' ? e : {};
}
export function messageOf(e) {
    return e && typeof e === 'object' && 'message' in e ? String(e.message ?? e) : String(e);
}
export function record(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
// 上游错误消息可能包含响应正文或模型原文，只记录可诊断的错误类别。
export function describeBrowseError(input) {
    const err = browseError(input);
    if (err instanceof SyntaxError)
        return '模型返回的 JSON 或决策无效';
    if (err?.uncertain)
        return '发送结果待确认，已暂停自动重发';
    if (err?.paused)
        return '触发风控，已暂停';
    if (err?.reason === 'auth_unavailable')
        return '空间凭据不可用';
    if (err?.reason === 'cookie_expired')
        return '空间凭据已过期';
    if (err?.reason === 'network_error')
        return '网络连接失败';
    if (err?.reason === 'daily_limit')
        return '今日互动已达上限';
    const status = String(err?.status ?? err?.statusCode ?? '');
    if (/^[45]\d\d$/.test(status))
        return `HTTP ${status}`;
    const code = err?.code || err?.cause?.code || '';
    if (['TimeoutError', 'AbortError'].includes(err?.name || '') ||
        err?.timedOut ||
        err?.toolStallTripped ||
        /^(?:ETIMEDOUT|UND_ERR_.*_TIMEOUT)$/.test(code))
        return '请求超时';
    if (/^(?:ECONN|ENOTFOUND|EAI_AGAIN|UND_ERR_SOCKET|NETWORK_ERROR)/.test(code))
        return '网络连接失败';
    return '调用异常';
}
