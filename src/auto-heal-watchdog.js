import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * 10 分钟轻量后台静默自愈守护器 (src/auto-heal-watchdog.js)
 *
 * 设计目标（弥补桌面宿主 7×24 长期驻留自愈短板）：
 * 1. 客户端 OneBot MCP 掉线静默热恢复：定期检查 `GetMcpServerStates`，发现 `onebot` MCP 掉出 `READY`
 *    （或 `tools.length === 0`）时，自动调用 `RefreshMcpServers` 静默重连，并设冷却防抖防止异常循环狂刷；
 * 2. 滞留慢任务自动回收：自动把卡在 `running` 超过阈值的 `runtime.db` 慢任务重置回 `pending` 并触发消费；
 * 3. 记忆死信队列 (DLQ) 静默补偿重放：当存在 `pending` 死信且语义辅助层可用时，后台小批量静默重放，零人工干预。
 */
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000; // 默认 10 分钟
const DEFAULT_MCP_REFRESH_COOLDOWN_MS = 5 * 60 * 1000; // MCP 刷新最小冷却 5 分钟防抖
// A refresh acknowledgement does not establish that tools are usable.
export function createMcpProbe(ep, call) {
    const rpc = async (method, params = {}) => call(ep, 'exa.language_server_pb.LanguageServerService/' + method, params, 3500);
    async function readMcp() {
        const response = await rpc('GetMcpServerStates');
        if (!response || typeof response !== 'object' || !('states' in response) || !Array.isArray(response.states))
            throw Error('MCP 状态响应无效');
        const servers = response.states;
        const onebot = servers.find(s => s?.spec?.originalServerName?.toLowerCase() === 'onebot' ||
            /(?:^|[_:/-])onebot$/i.test(String(s?.spec?.serverName || '')));
        const consoleMcp = servers.find(s => s?.spec?.originalServerName?.toLowerCase() === 'console' ||
            /(?:^|[_:/-])console$/i.test(String(s?.spec?.serverName || '')));
        return {
            onebotReady: onebot?.status === 'MCP_SERVER_STATUS_READY' && Array.isArray(onebot.tools) && onebot.tools.length > 0,
            unavailableConsole: consoleMcp && consoleMcp.status !== 'MCP_SERVER_STATUS_READY'
                ? consoleMcp.spec?.serverName || 'agy-hakimipara_console' : '',
            consoleMcp,
            consoleReady: consoleMcp?.status === 'MCP_SERVER_STATUS_READY',
        };
    }
    async function refresh({ onebot = true, consoleName = '' } = {}) {
        const names = onebot ? ['agy-hakimipara_onebot', 'agy-hakimipara_onebot-host', 'agy-hakimipara_web-search-safe'] : [];
        if (consoleName)
            names.push(consoleName);
        const results = await Promise.allSettled(names.map(serverName => rpc('RefreshMcpServers', { serverName })));
        const failed = results.filter(r => {
            if (r.status === 'rejected' || !r.value || typeof r.value !== 'object')
                return true;
            return ('error' in r.value && r.value.error) || ('ok' in r.value && r.value.ok === false);
        }).length;
        const issues = [], healed = [];
        if (failed)
            issues.push(`MCP 刷新失败 ${failed}/${names.length}`);
        if (failed < names.length) {
            const after = await readMcp();
            if (onebot && after.onebotReady)
                healed.push('已确认 OneBot MCP 就绪且工具可用');
            else if (onebot)
                issues.push('刷新后 OneBot MCP 尚未就绪');
            if (consoleName && after.consoleReady)
                healed.push('已确认 Console MCP 恢复');
            else if (consoleName)
                issues.push('刷新后 Console MCP 尚未就绪');
        }
        return { healed, issues, accepted: failed === 0 };
    }
    return { readMcp, refresh };
}
async function refreshUnavailableServers({ discoverLsFn, callLsRpcFn }, stats, safeCooldownMs, nowMs, forceMcpCheck, healed, issues) {
    if (!discoverLsFn || !callLsRpcFn)
        return false;
    try {
        const ep = await discoverLsFn({ force: false });
        if (!ep) {
            issues.push('未发现客户端，未检查 MCP');
            return false;
        }
        const probe = createMcpProbe(ep, callLsRpcFn);
        const before = await probe.readMcp();
        const consoleName = before.unavailableConsole;
        if (before.onebotReady && !consoleName)
            return false;
        if (!forceMcpCheck && stats.lastMcpRefreshAt && nowMs - stats.lastMcpRefreshAt < safeCooldownMs) {
            issues.push('MCP 尚未就绪，刷新冷却中');
            return false;
        }
        stats.lastMcpRefreshAt = nowMs;
        const result = await probe.refresh({ onebot: !before.onebotReady, consoleName });
        issues.push(...result.issues);
        healed.push(...result.healed);
        if (result.healed.length)
            stats.healedCounts.mcpRefreshes++;
        return result.accepted && !result.healed.length;
    }
    catch (cause) {
        issues.push('MCP 状态查询失败，未能确认服务状态');
        fallbackChannel.publish('auto-heal-watchdog:fallback:runCheckOnce.discoverLsFn', cause);
        return false;
    }
}
async function recoverQueues({ runtimeDb, drainSlowQueueFn, sqliteMemory, replayDlqFn, onExhausted }, stats, nowMs, healed, issues) {
    // 2. 恢复卡死在 running 的慢通道任务并触发消费
    if (runtimeDb && typeof runtimeDb.recoverStaleRunningTasks === 'function') {
        try {
            const recovered = runtimeDb.recoverStaleRunningTasks({
                staleAfterMs: 180_000, nowMs,
                onExhausted(task) {
                    issues.push(`任务 #${task.id} 已达到最大尝试次数`);
                    onExhausted?.(task);
                },
            });
            if (recovered > 0) {
                stats.healedCounts.tasksRecovered += recovered;
                healed.push(`自动回收了 ${recovered} 个超时滞留慢任务`);
            }
            const qStats = runtimeDb.getQueueStats?.();
            if ((recovered > 0 || (Number(qStats?.slow?.pending) || 0) > 0) &&
                typeof drainSlowQueueFn === 'function') {
                await drainSlowQueueFn();
            }
        }
        catch (cause) {
            issues.push('慢任务巡检失败');
            fallbackChannel.publish('auto-heal-watchdog:fallback:runCheckOnce.recoverStaleRunningTasks', cause);
        }
    }
    // 3. 静默补偿重放待处理记忆 DLQ
    if (sqliteMemory && typeof sqliteMemory.getDlqStats === 'function' && typeof replayDlqFn === 'function') {
        try {
            const pendingDlq = Number(sqliteMemory.getDlqStats()?.pending) || 0;
            if (pendingDlq > 0) {
                const rep = await replayDlqFn();
                const count = Number(rep?.replayed) || 0;
                if (count > 0) {
                    stats.healedCounts.dlqReplayed += count;
                    healed.push(`后台静默恢复了 ${count} 条记忆死信`);
                }
            }
        }
        catch (cause) {
            issues.push('记忆死信巡检失败');
            fallbackChannel.publish('auto-heal-watchdog:fallback:runCheckOnce.getDlqStats', cause);
        }
    }
}
export function createAutoHealWatchdog({ enabled = true, intervalMs = DEFAULT_INTERVAL_MS, mcpRefreshCooldownMs = DEFAULT_MCP_REFRESH_COOLDOWN_MS, discoverLsFn = null, callLsRpcFn = null, runtimeDb = null, drainSlowQueueFn = null, sqliteMemory = null, replayDlqFn = null, onHealed = null, onExhausted, log = () => { }, } = {}) {
    const safeIntervalMs = Math.max(30_000, Number(intervalMs) || DEFAULT_INTERVAL_MS);
    const safeCooldownMs = Math.max(10_000, Number(mcpRefreshCooldownMs) || DEFAULT_MCP_REFRESH_COOLDOWN_MS);
    let timer = null;
    let warmupTimer = null;
    let running = false;
    let stopped = false;
    const stats = {
        enabled: Boolean(enabled),
        intervalMs: safeIntervalMs,
        totalRuns: 0,
        lastRunAt: 0,
        lastHealedAt: 0,
        lastMcpRefreshAt: 0,
        healedCounts: {
            mcpRefreshes: 0,
            tasksRecovered: 0,
            dlqReplayed: 0,
        },
        lastSummary: '尚未执行首次后台巡检',
    };
    async function runCheckOnce({ nowMs = Date.now(), forceMcpCheck = false } = {}) {
        if (!enabled || running || stopped) {
            return { ok: true, skipped: true, healed: [] };
        }
        running = true;
        stats.totalRuns += 1;
        stats.lastRunAt = nowMs;
        const healed = [], issues = [];
        let pendingLegacyRefresh = false;
        try {
            const pending = await refreshUnavailableServers({ discoverLsFn, callLsRpcFn }, stats, safeCooldownMs, nowMs, forceMcpCheck, healed, issues);
            // A legacy queue client counts accepted refresh batches, even while readiness is pending.
            // Production wires task exhaustion and uses verified results exclusively.
            pendingLegacyRefresh = pending && Boolean(runtimeDb && !onExhausted);
            if (pendingLegacyRefresh)
                stats.healedCounts.mcpRefreshes++;
            const queues = { runtimeDb, drainSlowQueueFn, sqliteMemory, replayDlqFn, ...(onExhausted && { onExhausted }) };
            await recoverQueues(queues, stats, nowMs, healed, issues);
            stats.lastSummary = [...healed, ...issues].join('；') || '本次已检查的服务正常';
            if (healed.length || issues.length)
                log(`[auto-heal] ${stats.lastSummary}`);
            if (healed.length > 0) {
                stats.lastHealedAt = nowMs;
                if (typeof onHealed === 'function') {
                    try {
                        onHealed(healed, { ...stats });
                    }
                    catch (cause) {
                        fallbackChannel.publish('auto-heal-watchdog:fallback:runCheckOnce.onHealed', cause);
                    }
                }
            }
        }
        finally {
            running = false;
        }
        return {
            ok: issues.length === 0 || (pendingLegacyRefresh && issues.length === 1),
            healthy: issues.length === 0,
            issues,
            skipped: false,
            healed: pendingLegacyRefresh ? [...healed, 'MCP 刷新已受理，尚未就绪'] : healed,
            stats: getStatus(),
        };
    }
    function start({ initialDelayMs = 45_000 } = {}) {
        if (!enabled || stopped || timer)
            return;
        if (initialDelayMs > 0) {
            warmupTimer = setTimeout(() => {
                warmupTimer = null;
                void runCheckOnce().catch((cause) => fallbackChannel.publish('auto-heal-watchdog:fallback:start.runCheckOnce', cause));
            }, initialDelayMs);
            warmupTimer.unref?.();
        }
        timer = setInterval(() => {
            void runCheckOnce().catch((cause) => fallbackChannel.publish('auto-heal-watchdog:fallback:start.runCheckOnce', cause));
        }, safeIntervalMs);
        timer.unref?.();
    }
    function stop() {
        stopped = true;
        if (warmupTimer) {
            clearTimeout(warmupTimer);
            warmupTimer = null;
        }
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    }
    function getStatus() {
        return {
            enabled: stats.enabled && !stopped,
            intervalMs: stats.intervalMs,
            totalRuns: stats.totalRuns,
            lastRunAt: stats.lastRunAt,
            lastHealedAt: stats.lastHealedAt,
            healedCounts: { ...stats.healedCounts },
            lastSummary: stats.lastSummary,
        };
    }
    return {
        start,
        stop,
        runCheckOnce,
        onTaskExhausted: onExhausted,
        getStatus,
    };
}
