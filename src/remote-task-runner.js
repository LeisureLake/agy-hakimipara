import { DEFAULT_REMOTE_TASK_CONFIG, normalizeRemoteTaskConfig, sanitizeForWechatUia, neutralizeCqCodes, isGroupSessionKey, isPrivateSessionKeyLocal, detectPlatformFromKey, normalizeRemoteTaskModel, parseRemoteTaskCommand, normalizeAgyKeywordToCommand } from './remote-task/command-and-prompt.js';
import { composeServices } from './v5/remote-task-runner-services.js';
/**
 * 原生极速反重力远程派活引擎 (src/remote-task-runner.js)
 *
 * 核心特性：
 * 1. 进程内 O(1) 命令拦截（QQ `/agy` · `#agy`，微信 `#agy` · `!agy`），0-Token 异步秒回接单确认；
 * 2. 独立 Standby Cascade Pool 预热会话池接管：0ms 建连握手，单次 SendUserCascadeMessage RPC 直发；
 * 3. client-ls 轨迹 `||` 首泡流式抢跑 + 完结 0-Token 原生直发回传（砍掉外挂方案「任务调 im_send + 唤醒猫猫复读」两轮大模型延迟）；
 * 4. 内存 Promise 秒级（<1ms）`#答` / `/答` / 私聊免前缀直回拍板闭环（零磁盘 JSON 轮询）；
 * 5. 单次任务专属 `taskToken`（rtk_*）隔离 + 因果污染追踪（Taint Tracking）：凡群内触发、带合并转发/非管理员引用、
 *    或中途读取过跨群/不可信消息，自动进入 `tainted` 污染态——硬拦截外部带参链接数据外带，并对跨会话外发强制挂起手机端 `#答` 人工确认。
 */
import {} from './v5/remote-runner-context.js';
import { createOwnerActions } from './v5/remote-runner-owner.js';
import { createInbox, formatTaskPhaseLabel } from './v5/remote-runner-inbox.js';
import { createLifecycle } from './v5/remote-runner-lifecycle.js';
export { DEFAULT_REMOTE_TASK_CONFIG, normalizeRemoteTaskConfig, sanitizeForWechatUia, neutralizeCqCodes, isGroupSessionKey, isPrivateSessionKeyLocal, detectPlatformFromKey, normalizeRemoteTaskModel, parseRemoteTaskCommand, normalizeAgyKeywordToCommand, };
function createStatus(input) {
    const { pruneOldTasks, recentTaskIds, tasksById, pendingDecisionsById, multiturnSessions, isEnabled, resolveConfiguredModel, standbyPool, standbyInFlight, } = input;
    function getStatusSnapshot() {
        pruneOldTasks();
        const tasks = recentTaskIds
            .map((id) => tasksById.get(id))
            .filter((t) => t !== undefined)
            .reverse()
            .map((t) => ({
            taskId: t.taskId,
            rootTaskId: String(t.rootTaskId || t.taskId),
            parentTaskId: String(t.parentTaskId || ''),
            subject: String(t.subject || ''),
            reusedConversation: Boolean(t.reusedConversation),
            routingReason: String(t.routingReason || ''),
            originKey: t.originKey,
            platform: t.platform,
            model: t.model,
            status: t.status,
            deliveryStatus: t.deliveryStatus,
            phase: t.phase || t.status,
            phaseLabel: formatTaskPhaseLabel(t),
            standbySource: t.standbySource,
            tainted: t.taintReasons.size > 0,
            taintReasons: [...t.taintReasons],
            conversationId: t.conversationId,
            createdAt: t.createdAt,
            firstBubbleAt: t.firstBubbleAt,
            finishedAt: t.finishedAt,
            error: t.error,
            timings: t.timings,
        }));
        const pendingDecisions = [...pendingDecisionsById.values()].map((d) => ({
            decisionId: d.decisionId,
            taskId: d.taskId,
            sessionKey: d.sessionKey,
            question: d.question,
            options: d.options,
            taintEnforced: d.taintEnforced,
            createdAt: d.createdAt,
            expiresAt: d.expiresAt,
        }));
        const activeMultiturn = [...multiturnSessions.entries()].map(([sk, mt]) => ({
            sessionKey: sk,
            active: Boolean(mt.active),
            paused: Boolean(mt.paused),
            taskId: mt.taskId || '',
            rootTaskId: mt.rootTaskId || '',
            conversationId: mt.conversationId || '',
            model: mt.model || '',
            updatedAt: mt.updatedAt || 0,
        }));
        return {
            enabled: isEnabled(),
            defaultModel: resolveConfiguredModel(),
            standbyModelsReady: [...standbyPool.keys()],
            standbyInFlightModels: [...standbyInFlight.keys()],
            pendingDecisions,
            multiturnSessions: activeMultiturn,
            tasks,
        };
    }
    return getStatusSnapshot;
}
export function createRemoteTaskRunner(deps = {}) {
    const services = composeServices(deps);
    const input = { ...services, ...createLifecycle(services) };
    const tryHandleIncomingMessage = createInbox(input);
    const getStatusSnapshot = createStatus(services);
    const { getCfg, semanticAux, routeSessionFn, log, tasksById, recentTaskIds, pendingDecisionsById, isEnabled, pruneOldTasks, dispatchTask, cancelTask, prewarmStandby, shutdownPhysical, verifyTaskToken, markTaskTainted, requestOwnerDecision, tryResolvePendingDecision, hasPendingDecision, handleMcpAction, rememberTaskMessageId, resolveTaskIdByQuotedMessage, isAuthorizedAdmin, flushState, } = input;
    const { handleOwnerChatAction } = createOwnerActions({
        getCfg,
        semanticAux,
        routeSessionFn,
        log,
        tasksById,
        recentTaskIds,
        pendingDecisionsById,
        isEnabled,
        pruneOldTasks,
        dispatchTask,
        cancelTask,
    });
    return {
        listTasks: ({ includeBindings = false } = {}) => Array.from(tasksById.values(), ({ taskId, status, conversationId }) => includeBindings ? { taskId, status, conversationId } : { taskId, status }),
        isEnabled,
        prewarmStandby,
        shutdownPhysical,
        verifyTaskToken,
        markTaskTainted,
        requestOwnerDecision,
        tryResolvePendingDecision,
        hasPendingDecision,
        handleMcpAction,
        handleOwnerChatAction,
        rememberTaskMessageId,
        resolveTaskIdByQuotedMessage,
        dispatchTask,
        cancelTask,
        tryHandleIncomingMessage,
        getStatusSnapshot,
        isAuthorizedAdmin,
        flushState,
    };
}
