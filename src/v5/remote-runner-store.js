import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SESSION_REUSE_MAX_AGE_MS, normalizeSessionKeyForRouting, normalizeTaskIdToken, shortGoal } from '../remote-task-routing.js';
import { detectPlatformFromKey, MAX_TAINT_REASONS, MAX_RECENT_TASKS_HISTORY, MAX_PERSISTED_HISTORY_AGE_MS, normalizeModelFlag, } from '../remote-task/command-and-prompt.js';
import {} from './remote-runner-context.js';
function restoredDelivery(value) {
    if (value === 'pending')
        return { deliveryStatus: 'unknown' };
    if (value === 'delivered' || value === 'failed' || value === 'partial' || value === 'unknown') {
        return { deliveryStatus: value };
    }
    // Keep pre-receipt records byte-compatible with the old reader on round trips.
    return {};
}
function serializeTaskForState(task) {
    return {
        taskId: task.taskId,
        originKey: task.originKey,
        platform: task.platform,
        userId: task.userId,
        taskText: task.taskText,
        rootTaskId: String(task.rootTaskId || task.taskId),
        parentTaskId: String(task.parentTaskId || ''),
        subject: String(task.subject || shortGoal(task.taskText)),
        routingReason: String(task.routingReason || ''),
        reusedConversation: Boolean(task.reusedConversation),
        archiveConversation: Boolean(task.archiveConversation),
        model: task.model,
        status: task.status,
        deliveryStatus: task.deliveryStatus,
        phase: task.phase || task.status,
        taintReasons: [...task.taintReasons],
        standbySource: task.standbySource,
        conversationId: String(task.conversationId || ''),
        createdAt: task.createdAt,
        lastActivityAt: task.lastActivityAt || task.finishedAt || task.createdAt,
        firstBubbleAt: task.firstBubbleAt,
        finishedAt: task.finishedAt,
        revoked: Boolean(task.revoked),
        sentToOriginViaTool: Number(task.sentToOriginViaTool) || 0,
        error: String(task.error || ''),
    };
}
function openRegistry(stateDir) {
    const multiturnSessions = new Map();
    // normModel -> { cascadeId, cascadeConfig, resolvedModelId, createdAt }
    const standbyPool = new Map();
    // normModel -> Promise<entry | null>
    const standbyInFlight = new Map();
    // taskToken -> TaskRecord
    const tasksByToken = new Map();
    // taskId -> TaskRecord
    const tasksById = new Map();
    const recentTaskIds = [];
    // decisionId -> DecisionRecord
    const pendingDecisionsById = new Map();
    // sessionKey -> string[] (decisionIds in FIFO order)
    const pendingIdsBySession = new Map();
    const stateFilePath = stateDir ? path.join(stateDir, 'remote-tasks.json') : '';
    const counter = { taskSeq: 0 };
    return {
        multiturnSessions,
        standbyPool,
        standbyInFlight,
        tasksByToken,
        tasksById,
        recentTaskIds,
        pendingDecisionsById,
        pendingIdsBySession,
        stateFilePath,
        counter,
    };
}
function createWriter({ stateFilePath, recentTaskIds, tasksById, multiturnSessions, counter }) {
    let persistTimer = null;
    function flushState() {
        if (persistTimer) {
            clearTimeout(persistTimer);
            persistTimer = null;
        }
        if (!stateFilePath)
            return;
        try {
            fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
            const payload = {
                version: 1,
                taskSeq: counter.taskSeq,
                updatedAt: Date.now(),
                tasks: recentTaskIds
                    .map((id) => tasksById.get(id))
                    .filter((t) => t !== undefined)
                    .slice(-MAX_RECENT_TASKS_HISTORY)
                    .map(serializeTaskForState),
                multiturnSessions: [...multiturnSessions.entries()]
                    .filter(([k, v]) => k && v && v.active)
                    .map(([k, v]) => ({
                    sessionKey: k,
                    active: true,
                    paused: Boolean(v.paused),
                    taskId: String(v.taskId || ''),
                    rootTaskId: String(v.rootTaskId || ''),
                    conversationId: String(v.conversationId || ''),
                    model: String(v.model || ''),
                    userId: String(v.userId || ''),
                    updatedAt: Number(v.updatedAt) || Date.now(),
                })),
            };
            const tmpFile = `${stateFilePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
            fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
            fs.renameSync(tmpFile, stateFilePath);
        }
        catch (cause) {
            fallbackChannel.publish('remote-task-runner:write:flushState.mkdirSync', cause);
        }
    }
    function schedulePersist(immediate = false) {
        if (!stateFilePath)
            return;
        if (immediate) {
            flushState();
            return;
        }
        if (persistTimer)
            return;
        persistTimer = setTimeout(() => {
            persistTimer = null;
            flushState();
        }, 150);
        persistTimer.unref?.();
    }
    return { schedulePersist, flushState };
}
function restoreRegistry({ stateFilePath, tasksById, recentTaskIds, multiturnSessions, counter }, getCfg) {
    if (!stateFilePath)
        return;
    try {
        const raw = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
        if (!raw || typeof raw !== 'object')
            return;
        const now = Date.now();
        const maxHistoryAgeMs = Math.max(MAX_PERSISTED_HISTORY_AGE_MS, Number(getCfg()?.remoteTask?.sessionReuseMaxAgeMs) || DEFAULT_SESSION_REUSE_MAX_AGE_MS);
        if (Number.isInteger(raw.taskSeq) && raw.taskSeq > counter.taskSeq) {
            counter.taskSeq = raw.taskSeq;
        }
        const items = Array.isArray(raw.tasks) ? raw.tasks : [];
        const loadRegistryItems = () => {
            for (const item of items) {
                if (!item || typeof item !== 'object')
                    continue;
                const tid = normalizeTaskIdToken(item.taskId);
                const originKey = String(item.originKey || '').trim();
                const taskText = String(item.taskText || '').trim();
                if (!tid || !originKey || !taskText)
                    continue;
                const num = Number(tid.slice(1));
                if (Number.isSafeInteger(num) && num > counter.taskSeq)
                    counter.taskSeq = num;
                const createdAt = Number(item.createdAt) || now;
                const finishedAt = Number(item.finishedAt) || 0;
                const activityTs = finishedAt || Number(item.lastActivityAt) || createdAt;
                if (now - activityTs > maxHistoryAgeMs)
                    continue;
                const rawStatus = String(item.status || 'completed');
                const status = rawStatus === 'running' ? 'interrupted' : rawStatus;
                const taintReasons = new Set(Array.isArray(item.taintReasons)
                    ? item.taintReasons
                        .map((r) => String(r || '').trim())
                        .filter(Boolean)
                        .slice(0, MAX_TAINT_REASONS)
                    : []);
                const rec = {
                    taskId: tid,
                    taskToken: '',
                    originKey,
                    platform: String(item.platform || detectPlatformFromKey(originKey)),
                    userId: String(item.userId ?? ''),
                    taskText,
                    rootTaskId: String(item.rootTaskId || tid),
                    parentTaskId: String(item.parentTaskId || ''),
                    subject: String(item.subject || shortGoal(taskText)),
                    routingReason: String(item.routingReason || ''),
                    reusedConversation: Boolean(item.reusedConversation),
                    archiveConversation: Boolean(item.archiveConversation),
                    model: String(item.model || 'pro'),
                    status,
                    phase: status,
                    ...restoredDelivery(item.deliveryStatus),
                    taintReasons,
                    standbySource: String(item.standbySource || 'persisted'),
                    conversationId: String(item.conversationId || '').trim(),
                    createdAt,
                    lastActivityAt: activityTs,
                    firstBubbleAt: Number(item.firstBubbleAt) || 0,
                    finishedAt: finishedAt || activityTs,
                    tokenExpiresAt: 0,
                    revoked: true,
                    sentToOriginViaTool: Number(item.sentToOriginViaTool) || 0,
                    error: String(item.error || ''),
                    timings: null,
                    waitPriorPromise: null,
                    settledChain: null,
                    turnState: { aborted: false, cancelClientLs: null, wakeQueue: null },
                    promise: null,
                };
                tasksById.set(tid, rec);
                if (!recentTaskIds.includes(tid))
                    recentTaskIds.push(tid);
            }
        };
        loadRegistryItems();
        if (Array.isArray(raw.multiturnSessions)) {
            for (const ms of raw.multiturnSessions) {
                if (!ms || typeof ms !== 'object' || !ms.active)
                    continue;
                const sk = normalizeSessionKeyForRouting(ms.sessionKey);
                if (!sk)
                    continue;
                const ts = Number(ms.updatedAt) || now;
                if (now - ts > maxHistoryAgeMs)
                    continue;
                multiturnSessions.set(sk, {
                    active: true,
                    paused: Boolean(ms.paused),
                    taskId: normalizeTaskIdToken(ms.taskId) || '',
                    rootTaskId: normalizeTaskIdToken(ms.rootTaskId) || '',
                    conversationId: String(ms.conversationId || ''),
                    model: String(ms.model || ''),
                    userId: String(ms.userId || ''),
                    updatedAt: ts,
                });
            }
        }
    }
    catch (cause) {
        if (cause?.code === 'ENOENT')
            return;
        fallbackChannel.publish('remote-task-runner:lookup:loadPersistedState.parse', cause);
    }
}
function indexMessages() {
    const sentMessageIdToTaskId = new Map();
    const MAX_SENT_MSG_MAP = 200;
    function rememberTaskMessageId(rawMsgId, taskId) {
        const mid = String(rawMsgId ?? '').trim();
        const tid = String(taskId ?? '')
            .trim()
            .toUpperCase();
        if (!mid || !tid)
            return;
        sentMessageIdToTaskId.set(mid, tid);
        while (sentMessageIdToTaskId.size > MAX_SENT_MSG_MAP) {
            sentMessageIdToTaskId.delete(sentMessageIdToTaskId.keys().next().value);
        }
    }
    function resolveTaskIdByQuotedMessage(rawQuotedId) {
        const mid = String(rawQuotedId ?? '').trim();
        if (!mid)
            return '';
        return sentMessageIdToTaskId.get(mid) || '';
    }
    // 连续多轮对话桥状态（整合自 agy-multiturn）：normSessionKey -> { active, paused, taskId, rootTaskId, conversationId, model, userId, updatedAt }
    return { rememberTaskMessageId, resolveTaskIdByQuotedMessage };
}
export function createStorage(options) {
    const { stateDir, getCfg } = options;
    const registry = openRegistry(stateDir);
    const writer = createWriter(registry);
    restoreRegistry(registry, getCfg);
    const { tasksById, multiturnSessions } = registry;
    const { schedulePersist } = writer;
    function parseMultiturnCommand(rawText) {
        const raw = String(rawText ?? '').trim();
        if (!raw)
            return null;
        const m = raw.match(/^([/#!])mt(?:-(pause|continue|resume|cancel|end|new|status))?(?:\s+([\s\S]*))?$/i);
        if (!m)
            return null;
        const sub = String(m[2] || '').toLowerCase();
        const rest = String(m[3] || '').trim();
        if (sub === 'pause')
            return { action: 'pause' };
        if (sub === 'cancel')
            return { action: 'cancel' };
        if (sub === 'end')
            return { action: 'end' };
        if (sub === 'status')
            return { action: 'status' };
        let modelOverride = '';
        let taskText = rest;
        const modelM = taskText.match(/^--([a-z0-9_.-]+)(?:\s+([\s\S]*))?$/i);
        if (modelM) {
            modelOverride = normalizeModelFlag(modelM[1]);
            taskText = String(modelM[2] || '').trim();
        }
        if (sub === 'continue' || sub === 'resume')
            return { action: 'continue', modelOverride, taskText };
        if (sub === 'new')
            return { action: 'new', modelOverride, taskText };
        return { action: 'mt', modelOverride, taskText };
    }
    function syncMultiturnAfterDispatch(normKey, task, userId) {
        const prev = multiturnSessions.get(normKey);
        if (!prev || !prev.active)
            return;
        prev.taskId = task.taskId;
        prev.rootTaskId = task.rootTaskId || task.taskId;
        if (task.conversationId)
            prev.conversationId = task.conversationId;
        prev.model = task.model || prev.model;
        if (userId)
            prev.userId = String(userId);
        prev.updatedAt = Date.now();
        schedulePersist();
    }
    function getMultiturnRunningTask(mt) {
        if (!mt)
            return null;
        const direct = mt.taskId ? tasksById.get(mt.taskId) : null;
        if (direct && direct.status === 'running')
            return direct;
        for (const t of tasksById.values()) {
            if (t &&
                t.status === 'running' &&
                ((mt.rootTaskId && t.rootTaskId === mt.rootTaskId) || (mt.conversationId && t.conversationId === mt.conversationId))) {
                return t;
            }
        }
        return null;
    }
    function buildMultiturnReuseTarget(mt) {
        if (!mt)
            return null;
        const linked = mt.taskId ? tasksById.get(mt.taskId) : null;
        if (linked && (linked.conversationId || linked.status === 'running')) {
            return {
                taskId: linked.taskId,
                rootTaskId: linked.rootTaskId || linked.taskId,
                conversationId: linked.conversationId || mt.conversationId || '',
                pendingParentTaskId: !linked.conversationId && linked.status === 'running' ? linked.taskId : '',
                model: linked.model || mt.model,
                subject: linked.subject || linked.taskText,
                taintReasons: [...(linked.taintReasons || [])],
            };
        }
        if (mt.conversationId) {
            return {
                taskId: mt.taskId || '',
                rootTaskId: mt.rootTaskId || mt.taskId || '',
                conversationId: mt.conversationId,
                model: mt.model,
                subject: '',
                taintReasons: [],
            };
        }
        return null;
    }
    return {
        ...registry,
        ...writer,
        ...indexMessages(),
        parseMultiturnCommand,
        syncMultiturnAfterDispatch,
        getMultiturnRunningTask,
        buildMultiturnReuseTarget,
    };
}
