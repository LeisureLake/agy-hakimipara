import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * Client-LS 首字节 / 零输出 SSE 假死快速检测与单次零副作用自动重试辅助模块
 * (src/client-ls/first-output-stall.js)
 */
export const DEFAULT_FIRST_OUTPUT_STALL_TIMEOUT_MS = 60_000;
export const RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS = 90_000;
export const DEFAULT_FIRST_OUTPUT_RETRY_DELAY_MS = 1000;
const HIGH_THINKING_EFFORT_RE = /\b(?:high|xhigh|max)\b/i;
const HIGH_THINKING_MODEL_RE = /(?:-(?:high|xhigh|max)\b|pro-orchestrator|opus)/i;
/**
 * 解析本轮首字节假死超时预算（0 表示显式关闭；未传时默认 60_000ms，高思考档位或大上下文自动放宽至 90_000ms）。
 */
export function resolveFirstOutputStallTimeoutMs({ firstOutputStallTimeoutMs, model = '', reasoningEffort = '', contextPromptTokens = 0, promptChars = 0, } = {}) {
    if (firstOutputStallTimeoutMs !== undefined &&
        firstOutputStallTimeoutMs !== null &&
        firstOutputStallTimeoutMs !== '') {
        const parsed = Number(firstOutputStallTimeoutMs);
        if (!Number.isFinite(parsed) || parsed <= 0)
            return 0;
        return Math.round(parsed);
    }
    const isHighThinking = HIGH_THINKING_EFFORT_RE.test(String(reasoningEffort || '').trim()) ||
        HIGH_THINKING_MODEL_RE.test(String(model || '').trim());
    const isLargeContext = (Number(contextPromptTokens) || 0) >= 80_000 || (Number(promptChars) || 0) >= 60_000;
    return isHighThinking || isLargeContext
        ? RELAXED_FIRST_OUTPUT_STALL_TIMEOUT_MS
        : DEFAULT_FIRST_OUTPUT_STALL_TIMEOUT_MS;
}
/**
 * 判定当前回合是否已收到任何有效首字节或执行进展。
 * 满足任一条件即视为已有进展，后续交由 thinkingGuard 与 toolStallTimeoutMs 接管。
 */
export function computeHasAnyTurnOutput({ streamedThinkingCount = 0, totalStreamedRespChars = 0, finalResponseLength = 0, pendingToolCount = 0, toolSteps = 0, waitingOnApproval = false, sawPlannerSuccess = false, } = {}) {
    return Boolean(streamedThinkingCount > 0 ||
        totalStreamedRespChars > 0 ||
        finalResponseLength > 0 ||
        pendingToolCount > 0 ||
        toolSteps > 0 ||
        waitingOnApproval === true ||
        sawPlannerSuccess === true);
}
export function createFirstOutputStallError(elapsedMs, limitMs, conversationId = '') {
    const safeElapsed = Math.max(0, Math.round(Number(elapsedMs) || 0));
    const sec = Math.max(1, Math.round(safeElapsed / 1000));
    const limitSec = Math.max(1, Math.round((Number(limitMs) || 0) / 1000));
    const err = new Error(`客户端上游 SSE 首字节零输出假死 (${sec}s >= ${limitSec}s)`);
    err.firstOutputStallTripped = true;
    err.elapsedMs = safeElapsed;
    err.limitMs = Number(limitMs) || 0;
    if (conversationId)
        err.conversationId = String(conversationId);
    return err;
}
export async function waitAbortableRetryDelay(delayMs, turnState) {
    let remaining = Math.max(0, Math.round(Number(delayMs) || 0));
    while (remaining > 0 && !turnState?.aborted) {
        const slice = Math.min(50, remaining);
        remaining -= slice;
        await new Promise((resolve) => setTimeout(resolve, slice));
    }
}
/**
 * 检查主动取消后的会话是否仍僵死在 RUN_STATE_RUNNING；若未能回到 IDLE，重试时应新建备用空会话。
 */
export async function isCascadeStillRunningOnEndpoint(endpoint, convId, { turnState, callClientLsRpc, mapCascadeRunStatus, unsupportedConvServiceAddrs, fetchImpl, requireIdle = false } = {}) {
    if (turnState?.aborted || !endpoint?.address || !convId || typeof callClientLsRpc !== 'function')
        return false;
    const deadline = Date.now() + 2500;
    if (!unsupportedConvServiceAddrs?.has?.(endpoint.address)) {
        try {
            const st = await callClientLsRpc(endpoint, 'product.v1.ConversationService/GetConversation', { conversationId: convId }, 2500, fetchImpl);
            const rs = String(st?.state?.runState || st?.conversation?.state?.runState || '');
            if (rs)
                return requireIdle ? rs !== 'RUN_STATE_IDLE' : rs === 'RUN_STATE_RUNNING';
        }
        catch (cause) {
            fallbackChannel.publish('client-ls.first-output-stall:fallback:isCascadeStillRunningOnEndpoint.callClientLsRpc', cause);
        }
    }
    const remaining = deadline - Date.now();
    if (turnState?.aborted || remaining <= 0)
        return requireIdle;
    try {
        const traj = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', { cascadeId: convId }, remaining, fetchImpl);
        const mapped = typeof mapCascadeRunStatus === 'function'
            ? mapCascadeRunStatus(traj?.status || traj?.trajectory?.status)
            : '';
        return requireIdle ? mapped !== 'RUN_STATE_IDLE' : mapped === 'RUN_STATE_RUNNING';
    }
    catch {
        return requireIdle;
    }
}
