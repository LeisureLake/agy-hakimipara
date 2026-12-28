import { authorizeDigest, validateDigestOptions, checkDigestIntent, auditDigest, } from './bili-digest-validation.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import { deliverDigest, finalizeDigestSessionAck } from './bili-digest-delivery.js';
const BILI_DIGEST_TASK_TTL_MS = 15 * 60 * 1000;
const BILI_DIGEST_STUCK_IN_PROGRESS_TTL_MS = 30 * 60 * 1000;
const BILI_DIGEST_TASK_MAX = 128;
export const biliDigestTasks = new Map();
const biliDigestInFlight = new Map();
export function pruneBiliDigestTasks(now = Date.now()) {
    for (const [tid, entry] of biliDigestTasks.entries()) {
        const ageMs = now - (entry.updatedAt || entry.startedAt || 0);
        if (entry.status !== 'in_progress' && ageMs > BILI_DIGEST_TASK_TTL_MS) {
            biliDigestTasks.delete(tid);
        }
        else if (entry.status === 'in_progress' && ageMs > BILI_DIGEST_STUCK_IN_PROGRESS_TTL_MS) {
            biliDigestTasks.delete(tid);
        }
    }
    while (biliDigestTasks.size > BILI_DIGEST_TASK_MAX) {
        let victimKey = '';
        for (const [tid, entry] of biliDigestTasks.entries()) {
            if (entry.status !== 'in_progress') {
                victimKey = tid;
                break;
            }
        }
        if (!victimKey) {
            victimKey = biliDigestTasks.keys().next().value || '';
        }
        if (!victimKey)
            break;
        biliDigestTasks.delete(victimKey);
    }
}
async function verifyDigestReferences(input) {
    const { body, platform, sendJson, kind, ctx, id, canonicalKey, stPre } = input;
    let verifiedAtUserId = '';
    if (body?.atUserId !== undefined && body?.atUserId !== null && String(body.atUserId).trim() !== '') {
        if (platform === 'wechat') {
            sendJson({ ok: false, error: '微信省流通道不支持 QQ atUserId 参数' }, 400);
            return true;
        }
        if (kind === 'private') {
            sendJson({ ok: false, error: '私聊不支持 atUserId 点名' }, 400);
            return true;
        }
        verifiedAtUserId = String(body.atUserId).trim();
        if (!/^[1-9]\d{3,19}$/.test(verifiedAtUserId)) {
            sendJson({ ok: false, error: 'atUserId 必须是有效的正整数 QQ 号，且不能为 all' }, 400);
            return true;
        }
        if (typeof ctx.botPermissions?.evaluate === 'function') {
            const preAt = ctx.botPermissions.evaluate({
                action: 'atMention',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: canonicalKey,
                atCount: 1,
                commit: false,
            });
            if (!preAt.allowed) {
                sendJson({ ok: false, error: preAt.reason || '当前群聊不允许 @ 提及群成员' }, 403);
                return true;
            }
        }
        if (typeof ctx.assertGroupMember === 'function') {
            const memberErr = await ctx.assertGroupMember(id, verifiedAtUserId, platform);
            if (memberErr) {
                sendJson({ ok: false, error: typeof memberErr === 'string' ? memberErr : '目标成员不在当前群聊内' }, 400);
                return true;
            }
        }
    }
    let verifiedReplyId = '';
    if (body?.replyToMessageId !== undefined &&
        body?.replyToMessageId !== null &&
        String(body.replyToMessageId).trim() !== '') {
        if (platform === 'wechat') {
            sendJson({ ok: false, error: '微信省流通道不支持 QQ replyToMessageId 引用参数' }, 400);
            return true;
        }
        verifiedReplyId = String(body.replyToMessageId).trim();
        if (!/^-?[1-9]\d*$/.test(verifiedReplyId)) {
            sendJson({ ok: false, error: 'replyToMessageId 必须是非零整数（消息 id 可能为负数）' }, 400);
            return true;
        }
        if (typeof ctx.resolveReplyTargetV2 === 'function') {
            let resolvedReply = null;
            try {
                resolvedReply = await ctx.resolveReplyTargetV2(stPre, kind, id, verifiedReplyId);
            }
            catch (replyErrValue) {
                const replyErr = replyErrValue;
                sendJson({ ok: false, error: `无效的引用消息：${replyErr?.message ?? replyErr}` }, 400);
                return true;
            }
            if (!resolvedReply || resolvedReply.error) {
                sendJson({ ok: false, error: resolvedReply?.error || '找不到要引用的当前会话消息' }, 400);
                return true;
            }
            if (resolvedReply.messageId != null)
                verifiedReplyId = String(resolvedReply.messageId).trim();
        }
        else {
            const pool = [...(stPre?.unread || []), ...(stPre?.recentMessages || [])].filter(Boolean);
            if (pool.length > 0) {
                const hit = pool.find((m) => String(m?.messageId ?? '') === verifiedReplyId || String(m?.seq ?? '') === verifiedReplyId);
                if (!hit) {
                    sendJson({ ok: false, error: '找不到要引用的当前会话消息（replyToMessageId 不属于当前会话）' }, 400);
                    return true;
                }
                if (hit.messageId !== undefined &&
                    hit.messageId !== null &&
                    /^-?[1-9]\d*$/.test(String(hit.messageId).trim())) {
                    verifiedReplyId = String(hit.messageId).trim();
                }
            }
        }
    }
    return { verifiedAtUserId, verifiedReplyId };
}
function captureGuard(input) {
    const { ctx, canonicalKey, key, token } = input;
    // 在进入耗时的 视频读取和提取 之前捕获会话身份与发送守卫，投递前严格复核
    const capturedSessionId = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
    const preCapturedSendGuard = typeof ctx.captureSendGuard === 'function'
        ? ctx.captureSendGuard(canonicalKey, { ai: true, explicitAllow: true })
        : null;
    const assertRouteSendStillValid = () => {
        const fail = (msg) => {
            const e = new Error(msg);
            e._notSentOverWs = true;
            throw e;
        };
        if (ctx.currentMode !== 'reserved2')
            fail('运行模式已切换，已取消滞后的省流发送');
        if (ctx.socialV2?.paused)
            fail('二代 AI 已暂停，已取消滞后的省流发送');
        if (ctx.shouldBlockSilentReply?.(canonicalKey))
            fail('会话已进入静默模式，已取消滞后的省流发送');
        if (!ctx.agentTokenOk(key, token))
            fail('会话令牌已轮换或失效，已取消滞后的省流发送');
        const liveSid = ctx.state?.sessions?.[canonicalKey] || ctx.state?.sessions?.[key] || '';
        if (capturedSessionId && liveSid && liveSid !== capturedSessionId) {
            fail('会话已重置换新，已取消旧回合滞后的省流发送');
        }
        if (typeof preCapturedSendGuard === 'function')
            preCapturedSendGuard();
    };
    return assertRouteSendStillValid;
}
export async function runDigestForward(input) {
    const authorized = authorizeDigest(input);
    if (authorized === true)
        return true;
    pruneBiliDigestTasks();
    if (authorized.queryTaskId)
        return sendDigestTaskStatus(authorized.queryTaskId, authorized.canonicalKey, input.sendJson, input.body);
    const options = validateDigestOptions(authorized);
    if (options === true)
        return true;
    const target = checkDigestIntent(options);
    if (target === true)
        return true;
    const { body } = input;
    const refs = body?.atUserId != null || body?.replyToMessageId != null
        ? await verifyDigestReferences(target)
        : { verifiedAtUserId: '', verifiedReplyId: '' };
    if (refs === true)
        return true;
    const audited = auditDigest({ ...target, ...refs });
    if (audited === true)
        return true;
    const assertRouteSendStillValid = captureGuard(audited);
    const { canonicalKey, parsedTarget, videoOnly } = audited;
    const inFlightSig = `${canonicalKey}::${parsedTarget.canonicalUrl}#p=${parsedTarget.page}::${videoOnly ? 'videoOnly' : 'full'}`;
    let sharedTask = biliDigestInFlight.get(inFlightSig) || null;
    const joinedExistingInFlight = Boolean(sharedTask);
    if (!sharedTask) {
        const taskId = `bd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
        const taskRecord = {
            taskId,
            key: canonicalKey,
            target: parsedTarget.canonicalUrl,
            status: 'in_progress',
            startedAt: Date.now(),
            updatedAt: Date.now(),
            httpStatus: 200,
            payload: null,
            error: '',
            promise: null,
        };
        sharedTask = taskRecord;
        biliDigestTasks.set(taskId, taskRecord);
        biliDigestInFlight.set(inFlightSig, taskRecord);
        const { req: _req, sendJson: _send, stPre: _stPre, token: _token, ...job } = audited;
        taskRecord.promise = deliverDigest({ ...job, assertRouteSendStillValid, taskRecord, taskId })
            .then((res) => {
            taskRecord.status = 'completed';
            taskRecord.httpStatus = res.httpStatus || 200;
            taskRecord.payload = res.payload;
            taskRecord.updatedAt = Date.now();
            return res;
        })
            .catch((err) => {
            taskRecord.status = 'failed';
            taskRecord.httpStatus = err?.httpStatus || (err?._notSentOverWs ? 409 : 500);
            taskRecord.error = `发送 B 站省流合并转发失败：${err?.message ?? err}`;
            taskRecord.updatedAt = Date.now();
            throw err;
        })
            .finally(() => {
            if (biliDigestInFlight.get(inFlightSig) === taskRecord) {
                biliDigestInFlight.delete(inFlightSig);
            }
        });
    }
    return waitDigest(audited, sharedTask, joinedExistingInFlight);
}
async function waitDigest(input, taskRecord, joinedExistingInFlight) {
    const { body, sendJson, canonicalKey, ctx, key } = input;
    const waitBudgetRaw = Number(body?.waitBudgetMs);
    const hasWaitBudget = Number.isFinite(waitBudgetRaw) && waitBudgetRaw > 0;
    const waitBudgetMs = hasWaitBudget ? Math.max(15, Math.min(235_000, Math.round(waitBudgetRaw))) : 0;
    try {
        if (hasWaitBudget) {
            const TIMEOUT_SENTINEL = Symbol('wait_budget_elapsed');
            const raced = await Promise.race([
                taskRecord.promise,
                new Promise((resolve) => setTimeout(() => resolve(TIMEOUT_SENTINEL), waitBudgetMs)),
            ]);
            if (raced === TIMEOUT_SENTINEL && taskRecord.status === 'in_progress') {
                sendJson({
                    ok: true,
                    key: canonicalKey,
                    taskId: taskRecord.taskId,
                    status: 'in_progress',
                    pendingDelivery: true,
                    target: taskRecord.target,
                    startedAt: taskRecord.startedAt,
                }, 202);
                return true;
            }
        }
        const completed = await taskRecord.promise;
        let outPayload = completed.payload;
        if (joinedExistingInFlight &&
            outPayload &&
            !outPayload.queued &&
            !outPayload.partialSuccess &&
            body?.throughSeq !== undefined &&
            body?.throughSeq !== null &&
            String(body.throughSeq).trim() !== '') {
            const callerAck = finalizeDigestSessionAck(ctx, {
                key,
                canonicalKey,
                body,
                confirmedBy: 'send_bili_digest_forward_inflight_join_through_seq',
                summaryLine: '',
            });
            if (callerAck.autoMarkedRead) {
                outPayload = {
                    ...outPayload,
                    markedRead: true,
                    markedCount: Math.max(Number(outPayload.markedCount) || 0, callerAck.markedCount),
                    unreadCount: callerAck.st?.unread?.length ?? 0,
                    turnCompleted: true,
                };
            }
        }
        sendJson(outPayload, completed.httpStatus || 200);
    }
    catch (errValue) {
        const err = errValue;
        const status = taskRecord.httpStatus || err?.httpStatus || (err?._notSentOverWs ? 409 : 500);
        sendJson({
            ok: false,
            taskId: taskRecord.taskId,
            error: `发送 B 站省流合并转发失败：${err?.message ?? err}`,
        }, status);
    }
    return true;
}
async function sendDigestTaskStatus(queryTaskId, canonicalKey, sendJson, body) {
    const existingTask = biliDigestTasks.get(queryTaskId);
    if (!existingTask || existingTask.key !== canonicalKey) {
        sendJson({ ok: false, error: '未找到当前会话对应的省流打包任务或任务已过期' }, 404);
        return true;
    }
    const pollWaitMs = Number.isFinite(Number(body?.waitBudgetMs))
        ? Math.max(0, Math.min(15_000, Math.round(Number(body.waitBudgetMs))))
        : 0;
    if (existingTask.status === 'in_progress' && existingTask.promise && pollWaitMs > 0) {
        await Promise.race([
            existingTask.promise.catch(() => fallbackChannel.publish('routes.social-v2-wechat-file:poll:digestFailed')),
            new Promise((r) => setTimeout(r, pollWaitMs)),
        ]);
    }
    if (existingTask.status === 'in_progress') {
        sendJson({
            ok: true,
            key: canonicalKey,
            taskId: existingTask.taskId,
            status: 'in_progress',
            pendingDelivery: true,
            target: existingTask.target,
            startedAt: existingTask.startedAt,
        }, 202);
        return true;
    }
    if (existingTask.status === 'failed') {
        sendJson({
            ok: false,
            key: canonicalKey,
            taskId: existingTask.taskId,
            status: 'failed',
            error: existingTask.error || '省流打包任务失败',
        }, existingTask.httpStatus || 500);
        return true;
    }
    sendJson({
        ...existingTask.payload,
        taskId: existingTask.taskId,
        status: existingTask.payload?.deliveryStatus === 'queued' ? 'queued' : 'completed',
        fromTaskQuery: true,
    }, existingTask.httpStatus || 200);
    return true;
}
