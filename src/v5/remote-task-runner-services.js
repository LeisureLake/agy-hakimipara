import { resolveRunnerOptions } from './remote-runner-context.js';
import { createStorage } from './remote-runner-store.js';
import { sanitizeForWechatUia, neutralizeCqCodes, isPrivateSessionKeyLocal, detectPlatformFromKey, STANDBY_MAX_AGE_MS, DEFAULT_DECISION_TIMEOUT_SEC, MAX_DECISION_TIMEOUT_SEC, MAX_TAINT_REASONS, MAX_RECENT_TASKS_HISTORY, normalizeModelFlag, parseExtraAllowedIds } from '../remote-task/command-and-prompt.js';
import { executeAgyCliPrintTurn, validateSafeAgyBinaryPath } from '../agy-client.js';
import crypto from 'node:crypto';
import { createTaskDecisions } from './remote-runner-decisions.js';
function createSupport(input) {
    const { getCfg, tasksByToken, redactSensitiveText, sendToQQ, rememberTaskMessageId, executeAgyCliTurnFn, resolveAgyBinaryFn, ROOT, stateDir, homeDir, fetchImpl, createStandbyCascadeFn, log, standbyPool, standbyInFlight, tasksById, recentTaskIds, } = input;
    function resolveConfiguredModel(overrideModel = '') {
        const ov = normalizeModelFlag(overrideModel);
        if (ov)
            return ov;
        const cfgModel = normalizeModelFlag(getCfg()?.remoteTask?.model);
        return cfgModel || 'pro';
    }
    function isEnabled() {
        return getCfg()?.remoteTask?.enabled === true;
    }
    function isAuthorizedAdmin({ userId, isOwner = false, channel = 'qq', cfg = getCfg(), } = {}) {
        if (!isEnabled())
            return false;
        if (channel === 'wechat' && cfg?.remoteTask?.allowWechat !== true) {
            return false;
        }
        if (isOwner)
            return true;
        const uid = String(userId ?? '').trim();
        if (!uid)
            return false;
        if (channel === 'qq') {
            if (cfg?.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && uid === String(cfg.ownerQQ).trim()) {
                return true;
            }
            if (Array.isArray(cfg?.adminQQs) && cfg.adminQQs.some((a) => String(a ?? '').trim() === uid)) {
                return true;
            }
        }
        const extra = parseExtraAllowedIds(cfg);
        return extra.has(uid);
    }
    function redactTaskSecrets(rawText, task = null) {
        let out = String(rawText ?? '');
        if (!out)
            return '';
        if (task?.taskToken) {
            out = out.split(task.taskToken).join('[REDACTED_TASK_TOKEN]');
        }
        for (const tok of tasksByToken.keys()) {
            if (tok && out.includes(tok)) {
                out = out.split(tok).join('[REDACTED_TASK_TOKEN]');
            }
        }
        out = out.replace(/\brtk_[0-9a-f]{24,64}\b/gi, '[REDACTED_TASK_TOKEN]');
        out = neutralizeCqCodes(out);
        out = redactSensitiveText(out);
        return out;
    }
    async function sendDirectIm(targetKey, textMsg, task = null) {
        const key = String(targetKey ?? '').trim();
        if (!key)
            return false;
        let clean = redactTaskSecrets(textMsg, task).trim();
        if (!clean)
            return false;
        const platform = detectPlatformFromKey(key);
        if (platform === 'wechat') {
            clean = sanitizeForWechatUia(clean);
        }
        const sent = await sendToQQ(key, clean, {
            ai: false,
            onSentMessageId: task?.taskId ? (mid) => rememberTaskMessageId(mid, task.taskId) : null,
        });
        if (task?.taskId) {
            const mid = sent && typeof sent === 'object'
                ? (sent.message_id ?? sent.messageId ?? sent.data?.message_id ?? '')
                : typeof sent === 'number' || typeof sent === 'string'
                    ? sent
                    : '';
            if (mid !== '' && mid !== true && mid !== false)
                rememberTaskMessageId(mid, task.taskId);
        }
        return Boolean(sent);
    }
    function resolveRemoteBackendMode() {
        const raw = String(getCfg()?.agy?.backendMode || 'auto')
            .trim()
            .toLowerCase();
        if (raw === 'agy-cli' || raw === 'client-ls')
            return raw;
        return 'auto';
    }
    function hasUsableAgyCli() {
        if (executeAgyCliTurnFn !== executeAgyCliPrintTurn)
            return true;
        try {
            const agyCfg = getCfg()?.agy || {};
            const candidate = resolveAgyBinaryFn(agyCfg.binaryPath || '', { dataDir: ROOT });
            if (!candidate)
                return false;
            const check = validateSafeAgyBinaryPath(candidate, { checkExists: true });
            return Boolean(check.ok && check.value);
        }
        catch {
            return false;
        }
    }
    const { prewarmStandby, popStandbyOrNull, pruneOldTasks, verifyTaskToken, markTaskTainted } = createTaskStandby({
        stateDir,
        homeDir,
        fetchImpl,
        createStandbyCascadeFn,
        log,
        standbyPool,
        standbyInFlight,
        resolveConfiguredModel,
        isEnabled,
        resolveRemoteBackendMode,
        tasksById,
        tasksByToken,
        recentTaskIds,
    });
    return {
        isEnabled,
        isAuthorizedAdmin,
        resolveConfiguredModel,
        resolveRemoteBackendMode,
        hasUsableAgyCli,
        sendDirectIm,
        prewarmStandby,
        popStandbyOrNull,
        pruneOldTasks,
        verifyTaskToken,
        markTaskTainted,
    };
}
function createPending(input) {
    const { pendingDecisionsById, pendingIdsBySession, sendDirectIm } = input;
    let decisionSeq = 0;
    function removePendingDecisionRecord(rec) {
        if (!rec)
            return;
        if (rec.timer) {
            clearTimeout(rec.timer);
            rec.timer = null;
        }
        pendingDecisionsById.delete(rec.decisionId);
        const list = pendingIdsBySession.get(rec.sessionKey);
        if (Array.isArray(list)) {
            const next = list.filter((id) => id !== rec.decisionId);
            if (next.length > 0)
                pendingIdsBySession.set(rec.sessionKey, next);
            else
                pendingIdsBySession.delete(rec.sessionKey);
        }
    }
    function hasPendingDecision(sessionKey) {
        const key = String(sessionKey ?? '').trim();
        const list = pendingIdsBySession.get(key);
        if (!Array.isArray(list) || list.length === 0)
            return false;
        const now = Date.now();
        for (let i = list.length - 1; i >= 0; i -= 1) {
            const rec = pendingDecisionsById.get(list[i]);
            if (rec && rec.status === 'pending' && now <= rec.expiresAt)
                return true;
        }
        return false;
    }
    async function requestOwnerDecision({ task, targetKey = '', question, options = [], timeoutSeconds = DEFAULT_DECISION_TIMEOUT_SEC, taintEnforced = false, taintActionSummary = '', }) {
        const cleanQ = String(question ?? '').trim();
        if (!cleanQ) {
            return { ok: false, error: 'question 不能为空' };
        }
        const sessionKey = String(targetKey || task?.originKey || '').trim();
        if (!sessionKey) {
            return { ok: false, error: '缺少目标会话 sessionKey' };
        }
        const timeoutSec = Math.min(MAX_DECISION_TIMEOUT_SEC, Math.max(5, Number(timeoutSeconds) || DEFAULT_DECISION_TIMEOUT_SEC));
        const cleanOptions = Array.isArray(options)
            ? options
                .map((o) => String(o ?? '').trim())
                .filter(Boolean)
                .slice(0, 9)
            : [];
        decisionSeq += 1;
        const decisionId = `D${decisionSeq}`;
        const createdAt = Date.now();
        const expiresAt = createdAt + timeoutSec * 1000;
        const isPriv = isPrivateSessionKeyLocal(sessionKey);
        const header = taintEnforced
            ? `【⚠️ 污染态高危动作确认 #${decisionId} · 任务 ${task?.taskId || ''}】`
            : `【需要管理员拍板 #${decisionId} · 任务 ${task?.taskId || ''}】`;
        const lines = [header, cleanQ];
        if (taintEnforced && taintActionSummary) {
            lines.push(`触发原因：${[...(task?.taintReasons || [])].join(', ') || 'untrusted_context'}`);
            lines.push(`待执行动作：${taintActionSummary}`);
        }
        if (cleanOptions.length > 0) {
            lines.push('');
            cleanOptions.forEach((opt, idx) => {
                lines.push(`${idx + 1}. ${opt}`);
            });
        }
        lines.push('');
        const activeCountInSession = (pendingIdsBySession.get(sessionKey)?.length || 0) + 1;
        if (isPriv && activeCountInSession === 1) {
            lines.push(`请直接回复你的决定（如「1」或文字说明，也可回复「#答 ${decisionId} 1」），${timeoutSec} 秒内有效。`);
        }
        else {
            lines.push(`请管理员回复「#答 ${activeCountInSession > 1 ? `${decisionId} ` : ''}你的决定」（例如：#答 ${activeCountInSession > 1 ? `${decisionId} ` : ''}1），${timeoutSec} 秒内有效。`);
        }
        let resolvePromise;
        const waitPromise = new Promise((resolve) => {
            resolvePromise = resolve;
        });
        const rec = {
            decisionId,
            taskId: task?.taskId || '',
            sessionKey,
            question: cleanQ,
            options: cleanOptions,
            taintEnforced,
            status: 'pending',
            createdAt,
            expiresAt,
            resolve: resolvePromise,
            timer: null,
        };
        rec.timer = setTimeout(() => {
            if (rec.status !== 'pending')
                return;
            rec.status = 'expired';
            removePendingDecisionRecord(rec);
            rec.resolve({
                ok: false,
                timedOut: true,
                decisionId,
                error: `等待管理员回复拍板超时（${timeoutSec}s）`,
            });
        }, timeoutSec * 1000);
        pendingDecisionsById.set(decisionId, rec);
        const existingIds = pendingIdsBySession.get(sessionKey) || [];
        existingIds.push(decisionId);
        pendingIdsBySession.set(sessionKey, existingIds);
        await sendDirectIm(sessionKey, lines.join('\n'), task);
        return waitPromise;
    }
    return { removePendingDecisionRecord, requestOwnerDecision, hasPendingDecision };
}
export function composeServices(deps) {
    const options = resolveRunnerOptions(deps);
    const runtime = { ...options, ...createStorage(options) };
    const support = { ...runtime, ...createSupport(runtime) };
    const input = { ...support, ...createPending(support) };
    const { pendingDecisionsById, pendingIdsBySession, removePendingDecisionRecord, ROOT, stateDir, getSocialV2, getBot, getCfg, isAuthorizedAdmin, markTaskTainted, log, sendDirectIm, verifyTaskToken, requestOwnerDecision, } = input;
    const { tryResolvePendingDecision, handleMcpAction } = createTaskDecisions({
        pendingDecisionsById,
        pendingIdsBySession,
        removePendingDecisionRecord,
        ROOT,
        stateDir,
        getSocialV2,
        getBot,
        getCfg,
        isAuthorizedAdmin,
        markTaskTainted,
        log,
        sendDirectIm,
        verifyTaskToken,
        requestOwnerDecision,
    });
    return { ...input, tryResolvePendingDecision, handleMcpAction };
}
function createTaskStandby({ stateDir, homeDir, fetchImpl, createStandbyCascadeFn, log, standbyPool, standbyInFlight, resolveConfiguredModel, isEnabled, resolveRemoteBackendMode, tasksById, tasksByToken, recentTaskIds, }) {
    function prewarmStandby(requestedModel = '') {
        if (!isEnabled())
            return Promise.resolve(null);
        // agy-cli 模式下无桌面端 Language Server，跳过预热以免无谓报错
        if (resolveRemoteBackendMode() === 'agy-cli')
            return Promise.resolve(null);
        const model = resolveConfiguredModel(requestedModel);
        const existing = standbyPool.get(model);
        if (existing && Date.now() - existing.createdAt < STANDBY_MAX_AGE_MS) {
            return Promise.resolve(existing);
        }
        if (existing)
            standbyPool.delete(model);
        const inflight = standbyInFlight.get(model);
        if (inflight)
            return inflight;
        const p = (async () => {
            try {
                const created = await createStandbyCascadeFn({
                    stateDir,
                    sessionKey: `remote-task:${model}`,
                    model,
                    registerSandbox: false,
                    customTitle: `[远程任务预热] ${model}`,
                    customTags: ['im-task', 'standby'],
                    fetchImpl,
                    homeDir,
                    log,
                });
                if (created?.ok && created.cascadeId) {
                    const entry = {
                        cascadeId: created.cascadeId,
                        cascadeConfig: created.cascadeConfig || null,
                        resolvedModelId: created.resolvedModelId || model,
                        createdAt: Number(created.createdAt) || Date.now(),
                    };
                    if (!standbyPool.has(model)) {
                        standbyPool.set(model, entry);
                    }
                    return entry;
                }
            }
            catch (err) {
                log(`[remote-task] 预热备用任务会话失败 (${model}): ${err?.message ?? err}`);
            }
            finally {
                standbyInFlight.delete(model);
            }
            return null;
        })();
        standbyInFlight.set(model, p);
        return p;
    }
    async function popStandbyOrNull(model) {
        const cached = standbyPool.get(model);
        if (cached) {
            standbyPool.delete(model);
            if (Date.now() - cached.createdAt < STANDBY_MAX_AGE_MS) {
                // 0ms 弹出后立即在后台异步补满下一发备用槽
                void prewarmStandby(model);
                return { entry: cached, source: 'pool_ready' };
            }
        }
        const inflight = standbyInFlight.get(model);
        if (inflight) {
            const joined = await inflight.catch(() => null);
            if (joined && standbyPool.get(model)?.cascadeId === joined.cascadeId) {
                standbyPool.delete(model);
            }
            if (joined?.cascadeId) {
                void prewarmStandby(model);
                return { entry: joined, source: 'inflight_joined' };
            }
        }
        // 本次走 executeClientLsTurn 自建，同时后台预热下一单
        void prewarmStandby(model);
        return { entry: null, source: 'cold_fallback' };
    }
    function pruneOldTasks() {
        const now = Date.now();
        for (const [tok, rec] of tasksByToken.entries()) {
            if (rec.revoked || (rec.tokenExpiresAt > 0 && now > rec.tokenExpiresAt && rec.status !== 'running')) {
                tasksByToken.delete(tok);
            }
        }
        while (recentTaskIds.length > MAX_RECENT_TASKS_HISTORY) {
            const oldestId = recentTaskIds.shift();
            const rec = oldestId ? tasksById.get(oldestId) : null;
            if (rec && rec.status !== 'running') {
                tasksById.delete(oldestId);
                if (rec.taskToken)
                    tasksByToken.delete(rec.taskToken);
            }
        }
    }
    function verifyTaskToken(rawToken) {
        pruneOldTasks();
        const supplied = String(rawToken ?? '').trim();
        if (!supplied || !supplied.startsWith('rtk_'))
            return null;
        const suppliedBuf = Buffer.from(supplied, 'utf8');
        for (const [tok, rec] of tasksByToken.entries()) {
            const tokBuf = Buffer.from(tok, 'utf8');
            if (tokBuf.length === suppliedBuf.length && crypto.timingSafeEqual(tokBuf, suppliedBuf)) {
                if (rec.revoked)
                    return null;
                if (rec.tokenExpiresAt > 0 && Date.now() > rec.tokenExpiresAt)
                    return null;
                return rec;
            }
        }
        return null;
    }
    function markTaskTainted(task, reason) {
        if (!task || !reason)
            return;
        const cleanReason = String(reason).trim().slice(0, 80);
        if (!cleanReason)
            return;
        if (task.taintReasons.size < MAX_TAINT_REASONS && !task.taintReasons.has(cleanReason)) {
            const wasClean = task.taintReasons.size === 0;
            task.taintReasons.add(cleanReason);
            if (wasClean) {
                log(`[remote-task] 任务 ${task.taskId} 已进入因果污染保护态 (reason=${cleanReason})`);
            }
        }
    }
    return { prewarmStandby, popStandbyOrNull, pruneOldTasks, verifyTaskToken, markTaskTainted };
}
