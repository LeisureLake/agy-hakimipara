import { fallbackChannel } from './runtime-error-telemetry.js';
// @ts-check
/**
 * 异常重启后挂起提醒与未完成任务启动自恢复校验 (src/startup-recovery.js)
 *
 * 在桥接进程启动阶段执行确定性自愈：
 * 1. 挂起提醒自恢复：识别离线期间错过的已到期未触发提醒（宽限窗默认 24h 内标记待补偿，
 *    超过 24h 的过期一次性提醒安全归档，避免重启瞬间炸屏）；
 * 2. 未完成任务自恢复：清理异常退出残留的 running / queued 孤儿任务并标记 interrupted_on_restart，
 *    释放并发锁且允许用户/系统继续恢复；
 * 3. SQLite 启动完整性自检：调用 sqliteMemory.runMaintenance() 确认表结构与 WAL 健康。
 */
const DEFAULT_MISSED_REMINDER_GRACE_MS = 24 * 3600_000;
function expireOnce(store, id) {
    try {
        // Preserve the disabled row on disk. Older stores may only support removal.
        if (store.toggle)
            return store.toggle(id, false, true).ok;
        const retire = store.disable ?? store.remove;
        if (!retire)
            return false;
        const result = retire.call(store, id);
        return !(result && typeof result === 'object' && 'ok' in result && result.ok === false);
    }
    catch (cause) {
        fallbackChannel.publish('startup-recovery:cleanup:expireOnce', cause);
        return false;
    }
}
export function runStartupRecoveryAudit({ reminderStore = null, remoteTaskRunner = null, sqliteMemory = null, nowMs = Date.now(), missedReminderGraceMs = DEFAULT_MISSED_REMINDER_GRACE_MS, log = () => { }, } = {}) {
    const graceMs = Math.max(60_000, Number(missedReminderGraceMs) || DEFAULT_MISSED_REMINDER_GRACE_MS);
    const recoveredMissedReminders = [];
    const expiredStaleReminders = [];
    const interruptedTasks = [];
    // 1) 扫描挂起提醒
    if (reminderStore && typeof reminderStore.list === 'function') {
        const items = reminderStore.list() || [];
        const auditPendingReminders = () => {
            for (const r of items) {
                if (!r || r.enabled === false || r.completed === true)
                    continue;
                const fireAt = reminderStore.recoverOccurrence?.(r.id, nowMs, graceMs) ?? Number(r.nextFireAt ?? r.fireAt ?? 0);
                if (!Number.isFinite(fireAt) || fireAt <= 0 || fireAt > nowMs)
                    continue;
                const overdueMs = nowMs - fireAt;
                if (overdueMs <= graceMs) {
                    recoveredMissedReminders.push({
                        id: String(r.id || ''),
                        key: String(r.key || r.sessionKey || ''),
                        message: String(r.message || '').slice(0, 80),
                        overdueSec: Math.round(overdueMs / 1000),
                    });
                }
                else if (String(r.scheduleType || r.type || '').toLowerCase() === 'once') {
                    if (expireOnce(reminderStore, r.id))
                        expiredStaleReminders.push(r.id);
                    else
                        log('[startup-recovery] 未能停用过期单次提醒，已保留原记录');
                }
            }
        };
        auditPendingReminders();
    }
    // 2) 扫描未完成孤儿任务
    if (remoteTaskRunner) {
        const tasks = typeof remoteTaskRunner.listTasks === 'function'
            ? remoteTaskRunner.listTasks() || []
            : Array.isArray(remoteTaskRunner.tasks)
                ? remoteTaskRunner.tasks
                : [];
        for (const task of tasks) {
            if (!task || typeof task !== 'object')
                continue;
            const st = String(task.status || '').toLowerCase();
            if (st === 'running' || st === 'queued' || st === 'in_progress') {
                const taskId = task.id || task.taskId;
                interruptedTasks.push({
                    id: String(taskId || ''),
                    originKey: String(task.originKey || ''),
                    prevStatus: st,
                });
                if (typeof remoteTaskRunner.markInterrupted === 'function') {
                    try {
                        remoteTaskRunner.markInterrupted(taskId, 'interrupted_on_restart');
                    }
                    catch (cause) {
                        fallbackChannel.publish('startup-recovery:fallback:runStartupRecoveryAudit.markInterrupted', cause);
                    }
                }
                else {
                    task.status = 'interrupted_on_restart';
                    task.interruptedAt = nowMs;
                }
            }
        }
    }
    // 3) SQLite 启动自检
    let sqliteHealth = null;
    if (sqliteMemory && typeof sqliteMemory.runMaintenance === 'function') {
        try {
            sqliteHealth = sqliteMemory.runMaintenance();
        }
        catch (err) {
            sqliteHealth = {
                ok: false,
                integrityOk: false,
                error: String(err instanceof Error ? err.message : err),
            };
        }
    }
    const summary = {
        checkedAt: nowMs,
        ok: sqliteHealth ? Boolean(sqliteHealth.ok) : true,
        recoveredMissedReminders,
        expiredStaleRemindersCount: expiredStaleReminders.length,
        interruptedTasks,
        sqliteHealth,
    };
    if (recoveredMissedReminders.length || expiredStaleReminders.length || interruptedTasks.length) {
        log(`[startup-recovery] 启动自恢复完成：待补偿提醒 ${recoveredMissedReminders.length} 条，` +
            `归档陈旧一次性提醒 ${expiredStaleReminders.length} 条，` +
            `标记重启中断任务 ${interruptedTasks.length} 个`);
    }
    return summary;
}
