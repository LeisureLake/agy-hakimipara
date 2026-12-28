import { DispatchNotice, chooseRemoteTaskSession, normalizeSessionKeyForRouting, normalizeTaskIdToken, selectReusableCandidates, } from '../remote-task-routing.js';
import { normalizeRemoteTaskConfig, isGroupSessionKey, detectPlatformFromKey, normalizeModelFlag } from '../remote-task/command-and-prompt.js';
import {} from './remote-runner-context.js';
export function createOwnerActions({ getCfg, semanticAux, routeSessionFn, log, tasksById, recentTaskIds, pendingDecisionsById, isEnabled, pruneOldTasks, dispatchTask, cancelTask, }) {
    async function handleOwnerChatAction({ sessionKey, userId = '', action = 'dispatch', taskText = '', modelOverride = '', fresh = false, taskId = '', cfg = getCfg(), } = {}) {
        if (!isEnabled()) {
            const err = new Error('物理关闭拦截：远程派活总开关已在控制台关闭');
            err.statusCode = 403;
            throw err;
        }
        const rtCfg = normalizeRemoteTaskConfig(cfg?.remoteTask);
        if (!rtCfg.allowChatDispatch) {
            const err = new Error('配置关闭拦截：已在控制台关闭「对话中自然语言派活」开关');
            err.statusCode = 403;
            throw err;
        }
        const cleanKey = String(sessionKey ?? '').trim();
        if (!cleanKey || isGroupSessionKey(cleanKey)) {
            const err = new Error('安全拦截：对话代理派活仅限主人私聊会话使用');
            err.statusCode = 403;
            throw err;
        }
        const act = String(action || '')
            .trim()
            .toLowerCase();
        if (act === 'status') {
            pruneOldTasks();
            const normKey = normalizeSessionKeyForRouting(cleanKey);
            const running = [...tasksById.values()]
                .filter((t) => t.status === 'running')
                .map((t) => ({ taskId: t.taskId, phase: t.phase, model: t.model, subject: t.subject }));
            const recent = recentTaskIds
                .map((id) => tasksById.get(id))
                .filter((t) => !!t && normalizeSessionKeyForRouting(t.originKey) === normKey)
                .reverse()
                .slice(0, 6)
                .map((t) => ({ taskId: t.taskId, status: t.status, phase: t.phase, model: t.model, subject: t.subject }));
            return { ok: true, running, recent, pendingDecisions: pendingDecisionsById.size };
        }
        if (act === 'cancel') {
            const cancelled = await cancelTask(normalizeTaskIdToken(taskId), cleanKey);
            return cancelled
                ? { ok: true, cancelled: true, taskId: cancelled.taskId, message: `已中止远程任务 ${cancelled.taskId}` }
                : { ok: false, cancelled: false, error: '当前没有匹配的可取消运行中任务' };
        }
        if (act === 'dispatch') {
            const cleanTask = String(taskText ?? '').trim();
            if (!cleanTask) {
                const err = new Error('缺少任务内容 task');
                err.statusCode = 400;
                throw err;
            }
            const refTid = normalizeTaskIdToken(taskId);
            const allTaskRecords = recentTaskIds.map((id) => tasksById.get(id)).filter((t) => t !== undefined);
            const reuseCandidates = fresh
                ? []
                : selectReusableCandidates(allTaskRecords, {
                    originKey: cleanKey,
                    userId: String(userId),
                    refTaskId: refTid,
                    maxAgeMs: rtCfg.sessionReuseMaxAgeMs,
                });
            let routeDecision = { action: 'new', chosen: null, reason: 'chat_dispatch_new' };
            try {
                routeDecision = await chooseRemoteTaskSession({
                    op: { kind: 'dispatch', taskText: cleanTask, fresh: Boolean(fresh), refTaskId: refTid },
                    candidates: reuseCandidates,
                    smartRouting: rtCfg.smartRouting,
                    semanticAux: cfg?.semanticAux?.enabled ? semanticAux : null,
                    routerFn: routeSessionFn,
                    routerTimeoutMs: rtCfg.routerTimeoutMs,
                    maxAgeMs: rtCfg.sessionReuseMaxAgeMs,
                    commandPrefix: '/agy',
                    log,
                });
            }
            catch (routeErr) {
                if (routeErr instanceof DispatchNotice) {
                    return { ok: false, error: routeErr.message };
                }
            }
            const chosenTarget = routeDecision.action === 'resume' ? routeDecision.chosen : null;
            const dispatched = dispatchTask({
                originKey: cleanKey,
                platform: detectPlatformFromKey(cleanKey),
                userId,
                taskText: cleanTask,
                modelOverride: normalizeModelFlag(modelOverride),
                initialTaintReasons: [],
                reuseTarget: chosenTarget,
                routingReason: routeDecision.reason || 'chat_dispatch',
            });
            return {
                ok: true,
                taskId: dispatched.taskId,
                model: dispatched.model,
                phase: dispatched.phase,
                queued: dispatched.phase === 'queued',
                reusedFrom: dispatched.parentTaskId || '',
                message: `已派发远程任务 ${dispatched.taskId}（${dispatched.model}），完成后将直接回传结果`,
            };
        }
        const err = new Error(`不支持的对话派活动作: ${act}`);
        err.statusCode = 400;
        throw err;
    }
    return { handleOwnerChatAction };
}
