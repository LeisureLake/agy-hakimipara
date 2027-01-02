import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import { resolveEffectiveBotAgyHome } from '../agy-client.js';
import { normalizeSessionKeyForRouting, shortGoal, titleForRemoteTask } from '../remote-task-routing.js';
import { isGroupSessionKey, detectPlatformFromKey, TASK_TOKEN_AFTER_DONE_GRACE_MS, DEFAULT_TASK_TIMEOUT_MS, MAX_TAINT_REASONS, normalizeModelFlag, buildRemoteTaskSystemPrompt, buildRemoteTaskContinuationPrompt, } from '../remote-task/command-and-prompt.js';
import {} from './remote-runner-context.js';
async function deliverResult(input, task, text) {
    try {
        return await input.sendDirectIm(task.originKey, text, task) ? 'delivered' : 'failed';
    }
    catch (cause) {
        // No automatic replay on an ambiguous transport exception.
        fallbackChannel.publish('remote-task-runner:delivery:unknown', cause);
        return 'unknown';
    }
}
function createTurnExecution(input, task, model, originKey, platform, streamFirstBubble) {
    const { resolveRemoteBackendMode, getCfg, sendDirectIm, ROOT, executeAgyCliTurnFn, workspaceDir, schedulePersist, executeClientLsTurnFn, stateDir, fetchImpl, homeDir, log, } = input;
    let firstDelivery;
    let streamedRawPrefix = '';
    let sentWaitingApprovalHint = false;
    const backendMode = resolveRemoteBackendMode();
    const promptText = buildRemoteTaskSystemPrompt(task);
    const timeoutMs = Number(getCfg()?.remoteTask?.timeoutMs) || DEFAULT_TASK_TIMEOUT_MS;
    const handleTextDelta = (_delta, stepOrFull, maybeFull) => {
        if (!streamFirstBubble || firstDelivery || task.turnState.aborted || task.status !== 'running')
            return;
        const textNow = typeof maybeFull === 'string' ? maybeFull : typeof stepOrFull === 'string' ? stepOrFull : '';
        const sepIdx = textNow.indexOf('||');
        if (sepIdx >= 4) {
            const headBubble = textNow.slice(0, sepIdx).trim();
            if (headBubble) {
                streamedRawPrefix = textNow.slice(0, sepIdx + 2);
                firstDelivery = deliverResult(input, task, headBubble).then(receipt => {
                    if (receipt === 'delivered' && !task.turnState.aborted)
                        task.firstBubbleAt = Date.now();
                    return receipt;
                });
            }
        }
    };
    const runViaAgyCli = async (sourceTag, promptOverride = '', conversationId = '') => {
        task.standbySource = sourceTag;
        task.phase = 'running';
        const agyCfg = getCfg()?.agy || {};
        const botAgyHomeInfo = resolveEffectiveBotAgyHome(agyCfg, { dataDir: ROOT });
        const botAgyHome = botAgyHomeInfo?.enabled ? botAgyHomeInfo.effectiveHome || '' : '';
        const cliModel = !/[-\/]/.test(String(model || '')) && agyCfg.model ? String(agyCfg.model).trim() : model;
        return executeAgyCliTurnFn({
            binaryPath: agyCfg.binaryPath || '',
            dataDir: ROOT,
            workspaceDir,
            botAgyHome,
            conversationId,
            model: cliModel,
            effort: String(agyCfg.effort || 'medium').trim() || 'medium',
            promptText: promptOverride || promptText,
            timeoutMs,
            turnState: task.turnState,
            onConversationId: (cid) => {
                task.conversationId = cid;
                task.lastActivityAt = Date.now();
                schedulePersist(false);
            },
            onTextDelta: handleTextDelta,
        });
    };
    const platformTag = platform === 'wechat' ? '微信任务' : 'QQ任务';
    const customTitle = titleForRemoteTask(platformTag, task.rootTaskId || task.taskId, task.subject || task.taskText);
    const customTags = ['im-task', platform === 'wechat' ? 'wechat-task' : 'qq-task'];
    const invokeClientLs = async ({ conversationId = '', standbyBootstrap = false, standbyCascadeConfig = null, promptOverride = '', } = {}) => {
        task.phase = 'running';
        return executeClientLsTurnFn({
            workspaceDir,
            stateDir,
            conversationId,
            standbyBootstrap,
            standbyCascadeConfig,
            sessionKey: originKey,
            model,
            promptText: promptOverride || promptText,
            timeoutMs,
            turnState: task.turnState,
            rawEnvelope: true,
            registerSandbox: false,
            customTitle,
            customTags,
            archiveConversation: task.archiveConversation === true,
            maxThinkingMs: 0,
            maxThinkingChars: 0,
            fetchImpl,
            homeDir,
            log,
            onConversationId: (cid) => {
                task.conversationId = cid;
                task.lastActivityAt = Date.now();
                schedulePersist(false);
            },
            onWaitingApproval: () => {
                task.phase = 'waiting_approval';
                if (sentWaitingApprovalHint || task.turnState.aborted)
                    return;
                sentWaitingApprovalHint = true;
                void sendDirectIm(originKey, `⚠️ 远程任务 [${task.taskId}] 正在等待桌面端 Antigravity 本地工具权限弹窗确认（请在电脑端点击 Allow，或在权限设置中开启自动允许）。`, task);
            },
            onTextDelta: handleTextDelta,
        });
    };
    return {
        backendMode,
        runViaAgyCli,
        invokeClientLs,
        get streamedRawPrefix() {
            return streamedRawPrefix;
        },
        get firstDelivery() {
            return firstDelivery;
        },
    };
}
function unsentResult(raw, head, first, streamed) {
    if (!streamed)
        return raw;
    if (head && raw.startsWith(streamed))
        return raw.slice(streamed.length);
    if (head && raw.trim() === head)
        return '';
    // A failed head must not silently disappear, even when only the tail is returned.
    if (first === 'failed' && !raw.startsWith(streamed))
        return streamed + raw;
    return raw;
}
async function finishDelivery(input, task, res, first, streamed, prefix, platform) {
    const head = first === 'delivered' ? streamed.slice(0, -2).trim() : '';
    const viaTool = task.sentToOriginViaTool > 0;
    if (first === 'unknown')
        return { state: 'unknown', confirmed: '' };
    const body = unsentResult(String(res?.response ?? ''), head, first, streamed)
        .replace(/\|\|/g, platform === 'wechat' ? ' ' : '\n\n').trim();
    if (!body && (head || viaTool))
        return { state: 'delivered', confirmed: head };
    const elapsed = ((task.finishedAt - task.createdAt) / 1000).toFixed(1);
    const text = body || `✅ 远程任务 [${task.taskId}] 已执行完成（耗时 ${elapsed}s）。`;
    const receipt = await deliverResult(input, task, prefix + text);
    if (receipt === 'delivered')
        return { state: receipt, confirmed: [head, text].filter(Boolean).join('\n') };
    return { state: head || viaTool ? 'partial' : receipt, confirmed: head };
}
async function finishTurn(input, task, res, execution, originKey, platform) {
    const { schedulePersist, multiturnSessions, appendActivity } = input;
    const first = await execution.firstDelivery;
    if (task.turnState.aborted || res?.aborted) {
        task.status = 'cancelled';
        task.phase = 'cancelled';
        task.finishedAt = Date.now();
        task.lastActivityAt = task.finishedAt;
        task.tokenExpiresAt = Date.now();
        schedulePersist(true);
        return;
    }
    task.status = 'completed';
    task.deliveryStatus = 'pending';
    task.phase = 'completed';
    task.finishedAt = Date.now();
    task.lastActivityAt = task.finishedAt;
    task.tokenExpiresAt = Date.now() + TASK_TOKEN_AFTER_DONE_GRACE_MS;
    task.timings = res?.timings || null;
    if (res?.conversationId)
        task.conversationId = res.conversationId;
    const mtAfterDone = multiturnSessions.get(normalizeSessionKeyForRouting(originKey));
    if (mtAfterDone &&
        mtAfterDone.active &&
        (mtAfterDone.taskId === task.taskId || (mtAfterDone.rootTaskId && mtAfterDone.rootTaskId === task.rootTaskId))) {
        if (task.conversationId)
            mtAfterDone.conversationId = task.conversationId;
        mtAfterDone.updatedAt = Date.now();
    }
    const prefix = mtAfterDone?.active && mtAfterDone.paused ? `[后台连续任务 ${task.taskId} 已完成]\n` : '';
    const result = await finishDelivery(input, task, res, first, execution.streamedRawPrefix, prefix, platform);
    task.deliveryStatus = result.state;
    schedulePersist(true);
    if (result.confirmed && !task.turnState.aborted && !task.revoked) {
        try {
            input.onTaskResultDelivered?.(task, `[远程任务 ${task.taskId} 已完成] ${result.confirmed.slice(0, 180)}`);
        }
        catch (cause) {
            fallbackChannel.publish('remote-task-runner:fallback:runTaskLifecycle.onTaskResultDelivered', cause);
        }
    }
    appendActivity(`${originKey} 远程任务 ${task.taskId} 完成 (${Math.round((task.finishedAt - task.createdAt) / 100) / 10}s, source=${task.standbySource}, delivery=${task.deliveryStatus})`);
}
async function runTaskLifecycle(input, task) {
    const { getCfg, schedulePersist, tasksById, hasUsableAgyCli, log, popStandbyOrNull, sendDirectIm } = input;
    const { model, originKey, platform } = task;
    const streamFirstBubble = getCfg()?.remoteTask?.streamFirstBubble !== false;
    try {
        const execution = createTurnExecution(input, task, model, originKey, platform, streamFirstBubble);
        const { backendMode, runViaAgyCli, invokeClientLs } = execution;
        if (task.waitPriorPromise) {
            task.phase = 'queued';
            task.lastActivityAt = Date.now();
            schedulePersist(true);
            await new Promise((resolve) => {
                let settled = false;
                const finish = () => {
                    if (settled)
                        return;
                    settled = true;
                    task.turnState.wakeQueue = null;
                    resolve();
                };
                task.turnState.wakeQueue = finish;
                if (task.turnState.aborted) {
                    finish();
                    return;
                }
                Promise.resolve(task.waitPriorPromise).then(finish, finish);
            });
            task.waitPriorPromise = null;
            if (task.turnState.aborted) {
                task.status = 'cancelled';
                task.phase = 'cancelled';
                task.finishedAt = Date.now();
                task.lastActivityAt = task.finishedAt;
                task.tokenExpiresAt = Date.now();
                schedulePersist(true);
                return;
            }
            task.phase = 'starting';
            if (!task.conversationId && task.parentTaskId) {
                const parentRec = tasksById.get(task.parentTaskId);
                if (parentRec?.conversationId) {
                    task.conversationId = parentRec.conversationId;
                    task.reusedConversation = true;
                }
            }
            task.lastActivityAt = Date.now();
            schedulePersist(true);
        }
        let res;
        if (task.reusedConversation && task.conversationId) {
            const contPrompt = buildRemoteTaskContinuationPrompt(task);
            if (backendMode === 'agy-cli') {
                res = await runViaAgyCli('agy_cli_reuse', contPrompt, task.conversationId);
            }
            else {
                task.standbySource = 'reused_session';
                try {
                    res = await invokeClientLs({
                        conversationId: task.conversationId,
                        standbyBootstrap: false,
                        standbyCascadeConfig: null,
                        promptOverride: contPrompt,
                    });
                }
                catch (lsErr) {
                    const msg = String(lsErr?.message ?? lsErr);
                    const isMissingDesktopLs = /未检测到运行中的.*Antigravity|client-ls.*unavailable|No running Antigravity/i.test(msg);
                    if (backendMode === 'auto' && isMissingDesktopLs && !task.turnState.aborted && hasUsableAgyCli()) {
                        log(`[remote-task] 续接任务 ${task.taskId} 未检测到桌面端 LS，自动回退 agy-cli --conversation 续跑`);
                        res = await runViaAgyCli('agy_cli_reuse_fallback', contPrompt, task.conversationId);
                    }
                    else {
                        throw lsErr;
                    }
                }
            }
        }
        else if (backendMode === 'agy-cli') {
            res = await runViaAgyCli('agy_cli');
        }
        else {
            const standbyPick = await popStandbyOrNull(model);
            task.standbySource = standbyPick.source;
            const standbyEntry = standbyPick.entry;
            try {
                res = await invokeClientLs({
                    conversationId: standbyEntry?.cascadeId || '',
                    standbyBootstrap: Boolean(standbyEntry?.cascadeId),
                    standbyCascadeConfig: standbyEntry?.cascadeConfig || null,
                });
            }
            catch (lsErr) {
                const msg = String(lsErr?.message ?? lsErr);
                const isMissingDesktopLs = /未检测到运行中的.*Antigravity|client-ls.*unavailable|No running Antigravity/i.test(msg);
                if (backendMode === 'auto' && isMissingDesktopLs && !task.turnState.aborted && hasUsableAgyCli()) {
                    log(`[remote-task] 未检测到桌面端 Antigravity LS，任务 ${task.taskId} 自动回退至 agy-cli 执行`);
                    res = await runViaAgyCli('agy_cli_fallback');
                }
                else {
                    throw lsErr;
                }
            }
        }
        await finishTurn(input, task, res, execution, originKey, platform);
    }
    catch (err) {
        task.finishedAt = Date.now();
        task.lastActivityAt = task.finishedAt;
        task.tokenExpiresAt = Date.now();
        if (task.turnState.aborted) {
            task.status = 'cancelled';
            task.phase = 'cancelled';
            schedulePersist(true);
            return;
        }
        task.status = 'failed';
        task.phase = 'failed';
        task.error = String(err?.message ?? err).slice(0, 240);
        schedulePersist(true);
        log(`[remote-task] 任务 ${task.taskId} 执行失败: ${task.error}`);
        await sendDirectIm(originKey, `❌ 远程任务 [${task.taskId}] 执行失败：${task.error}`, task);
    }
}
function announceTask(input, task, willQueue) {
    const { getCfg, sendDirectIm, appendActivity } = input;
    const { reusedConversation, parentTaskId, rootTaskId, taskId, model, originKey } = task;
    let ackMsg = '';
    if (reusedConversation) {
        const linkLabel = parentTaskId || rootTaskId;
        ackMsg = willQueue
            ? `⏳ 已排队 [${taskId}]（续接 ${linkLabel} · ${model}），原会话空闲后自动接续~`
            : `🔗 已接单 [${taskId}]（续接 ${linkLabel} · ${model}），复用原会话上下文与缓存，完成后自动直发回传~`;
    }
    else {
        const tpl = String(getCfg()?.remoteTask?.ackText || '⚡ 已接单 [{taskId}]（{model}），完成后自动直发回传~');
        ackMsg = tpl.replace(/\{taskId\}/g, taskId).replace(/\{model\}/g, model);
    }
    // 进程内 0-Token 异步秒回确认：不等待 LS 建连握手，直接发出回执气泡并并行派单
    void sendDirectIm(originKey, ackMsg, task);
    appendActivity(`${originKey} 触发远程派活 ${taskId}${reusedConversation ? ` (续接 ${parentTaskId || rootTaskId})` : ''} (${model}): ${task.taskText.slice(0, 60)}`);
}
function createDispatcher(input) {
    const { isEnabled, pruneOldTasks, counter, resolveConfiguredModel, getCfg, tasksById, tasksByToken, recentTaskIds, schedulePersist } = input;
    function dispatchTask({ originKey, platform = detectPlatformFromKey(originKey), userId = '', taskText, modelOverride = '', initialTaintReasons = [], reuseTarget = null, routingReason = 'direct_dispatch', }) {
        if (!isEnabled()) {
            const err = new Error('物理关闭拦截：远程派活总开关未开启');
            err.statusCode = 403;
            throw err;
        }
        pruneOldTasks();
        counter.taskSeq += 1;
        const taskId = `T${counter.taskSeq}`;
        const taskToken = `rtk_${crypto.randomBytes(24).toString('hex')}`;
        const reuseConvId = String(reuseTarget?.conversationId || '').trim();
        const pendingParentId = String(reuseTarget?.pendingParentTaskId || '')
            .trim()
            .toUpperCase();
        const reusedConversation = Boolean(reuseConvId || pendingParentId);
        let model;
        if (modelOverride) {
            model = resolveConfiguredModel(modelOverride);
        }
        else {
            const inherited = reusedConversation && normalizeModelFlag(reuseTarget?.model);
            model = inherited || resolveConfiguredModel('');
        }
        const taintReasons = new Set();
        if (isGroupSessionKey(originKey)) {
            taintReasons.add('group_origin');
        }
        if (reusedConversation && Array.isArray(reuseTarget?.taintReasons) && reuseTarget?.taintReasons.length > 0) {
            taintReasons.add('parent_tainted');
            for (const pr of reuseTarget?.taintReasons) {
                if (pr && taintReasons.size < MAX_TAINT_REASONS)
                    taintReasons.add(String(pr));
            }
        }
        for (const r of initialTaintReasons) {
            if (r && taintReasons.size < MAX_TAINT_REASONS)
                taintReasons.add(String(r));
        }
        const now = Date.now();
        const cleanTaskText = String(taskText ?? '').trim();
        const timeoutMs = Number(getCfg()?.remoteTask?.timeoutMs) || DEFAULT_TASK_TIMEOUT_MS;
        const rootTaskId = reusedConversation ? String(reuseTarget?.rootTaskId || reuseTarget?.taskId || taskId) : taskId;
        const parentTaskId = reusedConversation ? String(reuseTarget?.taskId || '') : '';
        const subject = reusedConversation ? shortGoal(reuseTarget?.subject || reuseTarget?.goal || cleanTaskText) : shortGoal(cleanTaskText);
        const priorConvPromises = reusedConversation
            ? [...tasksById.values()]
                .filter((t) => t &&
                t.status === 'running' &&
                t.settledChain &&
                ((reuseConvId && String(t.conversationId || '').trim() === reuseConvId) ||
                    (pendingParentId && (t.taskId === pendingParentId || t.rootTaskId === rootTaskId))))
                .map((t) => t.settledChain)
            : [];
        const priorConvQueue = priorConvPromises.length > 0 ? Promise.allSettled(priorConvPromises) : null;
        const willQueue = Boolean(priorConvQueue);
        const task = {
            taskId,
            taskToken,
            originKey,
            platform,
            userId: String(userId ?? ''),
            taskText: cleanTaskText,
            rootTaskId,
            parentTaskId,
            subject,
            routingReason: String(routingReason || ''),
            reusedConversation,
            archiveConversation: getCfg()?.remoteTask?.archiveConversation === true,
            model,
            status: 'running',
            phase: willQueue ? 'queued' : 'starting',
            taintReasons,
            standbySource: reusedConversation ? 'reused_session' : 'pending',
            conversationId: reuseConvId,
            createdAt: now,
            lastActivityAt: now,
            firstBubbleAt: 0,
            finishedAt: 0,
            tokenExpiresAt: now + timeoutMs + TASK_TOKEN_AFTER_DONE_GRACE_MS,
            revoked: false,
            sentToOriginViaTool: 0,
            error: '',
            timings: null,
            waitPriorPromise: priorConvQueue,
            settledChain: null,
            turnState: { aborted: false, cancelClientLs: null, wakeQueue: null },
            promise: null,
        };
        tasksByToken.set(taskToken, task);
        tasksById.set(taskId, task);
        recentTaskIds.push(taskId);
        schedulePersist(true);
        announceTask(input, task, willQueue);
        let releaseQueue;
        const settledChain = new Promise((r) => {
            releaseQueue = r;
        });
        task.settledChain = settledChain;
        const runPromise = runTaskLifecycle(input, task).finally(() => {
            releaseQueue();
        });
        task.promise = runPromise;
        return task;
    }
    return dispatchTask;
}
export function createLifecycle(input) {
    const dispatchTask = createDispatcher(input);
    const { tasksById, recentTaskIds, schedulePersist, pendingDecisionsById, removePendingDecisionRecord, standbyPool, standbyInFlight, multiturnSessions, tasksByToken, flushState, } = input;
    async function cancelTask(targetTaskId = '', originKey = '') {
        let target = null;
        if (targetTaskId) {
            const hit = tasksById.get(String(targetTaskId).toUpperCase());
            if (hit && hit.status === 'running')
                target = hit;
        }
        else {
            for (let i = recentTaskIds.length - 1; i >= 0; i -= 1) {
                const cand = tasksById.get(recentTaskIds[i]);
                if (cand && cand.status === 'running' && (!originKey || cand.originKey === originKey)) {
                    target = cand;
                    break;
                }
            }
        }
        if (!target)
            return null;
        target.turnState.aborted = true;
        target.turnState.wakeQueue?.();
        target.revoked = true;
        target.status = 'cancelled';
        target.phase = 'cancelled';
        target.finishedAt = Date.now();
        target.lastActivityAt = target.finishedAt;
        target.tokenExpiresAt = Date.now();
        schedulePersist(true);
        // 同步取消该任务名下挂起的拍板 Promise
        for (const rec of [...pendingDecisionsById.values()]) {
            if (rec.taskId === target.taskId && rec.status === 'pending') {
                rec.status = 'cancelled';
                removePendingDecisionRecord(rec);
                rec.resolve({ ok: false, cancelled: true, decisionId: rec.decisionId, error: '任务已取消' });
            }
        }
        try {
            await target.turnState.cancelClientLs?.();
        }
        catch (cause) {
            fallbackChannel.publish('remote-task-runner:cleanup:cancelTask.cancelClientLs', cause);
        }
        return target;
    }
    async function shutdownPhysical(reason = '远程派活总开关已物理关闭') {
        standbyPool.clear();
        standbyInFlight.clear();
        multiturnSessions.clear();
        for (const rec of [...pendingDecisionsById.values()]) {
            rec.status = 'cancelled';
            removePendingDecisionRecord(rec);
            rec.resolve({ ok: false, cancelled: true, decisionId: rec.decisionId, error: reason });
        }
        const cancelPromises = [];
        let abortedTasks = 0;
        for (const task of tasksById.values()) {
            task.revoked = true;
            task.tokenExpiresAt = 0;
            if (task.status === 'running') {
                abortedTasks += 1;
                task.turnState.aborted = true;
                task.status = 'cancelled';
                task.finishedAt = Date.now();
                task.error = reason;
                if (typeof task.turnState.cancelClientLs === 'function') {
                    cancelPromises.push(Promise.resolve(task.turnState.cancelClientLs()).catch((cause) => fallbackChannel.publish('v5.remote-runner-lifecycle:fallback:shutdownPhysical.resolve', cause)));
                }
                task.turnState.wakeQueue?.();
            }
        }
        tasksByToken.clear();
        flushState();
        if (cancelPromises.length > 0) {
            await Promise.all(cancelPromises);
        }
        return { abortedTasks };
    }
    /**
     * 在入站消息最前端进行 O(1) 同步/极速拦截。
     * 返回 `{ handled: true }` 表示已闭环消费，主聊天队列无需再入队或唤醒猫猫。
     */
    return { dispatchTask, cancelTask, shutdownPhysical };
}
