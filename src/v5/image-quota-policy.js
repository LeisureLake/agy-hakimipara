import { resolveTurnImageCallerContext } from '../imagegen-guard.js';
const host = globalThis;
const PRE_SEND_IMAGE_ERR_RE = /(?:找不到|不存在|缺失|损坏|为空|目录之外|禁止访问|未配置|未设置|未选中|未启用|无法读取|空图|不支持|格式|不能为空|下载.*失败|网络图片.*失败|Codex.*失败|未生成|unsafe|invalid|unsupported|ENOTFOUND|ECONNREFUSED)/i;
const AMBIGUOUS_SEND_ERR_RE = /(?:超时|timeout|timed?\s*out|ETIMEDOUT|AbortError|ONEBOT_RECONFIGURED|ONEBOT_RESET|ONEBOT_CLOSED|WebSocket 已断开|已断开|socket|ECONNRESET|EPIPE)/i;
export function shouldRollbackImageQuota(err, { qqSendStarted = false } = {}) {
    if (!qqSendStarted)
        return true;
    if (!err || typeof err !== 'object')
        return false;
    if ('_notSentOverWs' in err && err._notSentOverWs === true)
        return true;
    const code = String(err.code || '').trim();
    if (code === 'ONEBOT_RECONFIGURED' ||
        code === 'ONEBOT_RESET' ||
        code === 'ONEBOT_CLOSED' ||
        code === 'ETIMEDOUT' ||
        code === 'ABORT_ERR')
        return false;
    const msg = String(err.message ?? err ?? '');
    if (AMBIGUOUS_SEND_ERR_RE.test(msg))
        return false;
    return PRE_SEND_IMAGE_ERR_RE.test(msg);
}
export function reserveImagegenGuardOrReject(ctx, canonicalKey, body, sendJson) {
    const guard = ctx.refImageStore?.imagegenGuard;
    if (!guard || typeof guard.reserve !== 'function')
        return { allowed: true, reservation: null };
    const st = ctx.socialV2?.conversations?.get?.(canonicalKey) || null;
    const caller = resolveTurnImageCallerContext({
        st,
        cfg: ctx.cfg || {},
        sessionKey: canonicalKey,
        isOwnerSession: typeof ctx.isOwnerSession === 'function' ? Boolean(ctx.isOwnerSession(canonicalKey)) : false,
        replyToMessageId: body?.replyToMessageId ?? null,
        atUserId: body?.atUserId ?? null,
    });
    const res = guard.reserve({
        sessionKey: canonicalKey,
        callerUserId: caller.userId,
        isOwner: caller.isOwner,
    });
    if (!res.allowed) {
        ctx.log?.(`[imagegen-guard] 拦截生图 ${canonicalKey} (${res.code || 'blocked'}): ${res.error}`);
        const payload = { ok: false, error: res.error, code: res.code };
        if (res.retryAfterSeconds > 0)
            payload.retryAfterSeconds = res.retryAfterSeconds;
        sendJson(payload, res.status || 429);
    }
    // Delayed delivery must recheck the original caller, not whoever spoke most recently.
    return { ...res, callerUserId: caller.userId };
}
/**
 * 生图前置限流检查辅助函数（供 social-v2-media.js 复用，保持主路由行数精简）。
 * 命中发图滑动窗口上限时同步回滚工作室与群配额并写入决策追踪，返回 true 表示已拦截响应。
 */
export function precheckImageBudgetOrReject({ ctx, canonicalKey, id, promptText, igGuardRes, codexReserve, sendJson, pending = 0 }) {
    const preCheckBudget = ctx?.checkImageBudget || host.__hakimiMediaBudget?.checkImageBudget;
    if (typeof preCheckBudget !== 'function')
        return false;
    try {
        preCheckBudget(canonicalKey, pending);
        return false;
    }
    catch (error) {
        const budgetErr = error;
        if (igGuardRes?.reservation)
            ctx?.refImageStore?.imagegenGuard?.rollback?.(igGuardRes.reservation);
        if (codexReserve?.committed) {
            ctx?.botPermissions?.releaseImageQuota?.({
                groupId: String(id),
                sessionKey: canonicalKey,
                reservation: codexReserve.reservation,
            });
        }
        (ctx?.decisionTrace || host.__hakimiDecisionTrace)?.record?.({
            key: canonicalKey,
            category: 'image',
            outcome: 'blocked',
            stage: 'image_rate_limit_precheck',
            reason: budgetErr?.message || '生图发送频率超限（已在调用生图前拦截）',
            detail: String(promptText || '').slice(0, 80),
            actionHint: { label: '查看限流与清零冷却', view: 'live', targetId: 'liveActiveOpsBar' },
        });
        sendJson({ ok: false, error: budgetErr?.message || '生图发送频率超限，已在调用生图前拦截' }, 429);
        return true;
    }
}
