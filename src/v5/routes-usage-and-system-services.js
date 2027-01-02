import path from 'node:path';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { cleanupArchivedCatConversations } from '../client-ls-maintenance.js';
import { unregisterCatClientConversation } from '../client-ls-runner.js';
import { createBridgeRuntimeOwnerState } from '../bridge-lifecycle.js';
export { fallbackChannel };
export const host = globalThis;
export function resolveSystemPorts(ctx) {
    const { getCfg, CODE_ROOT, ROOT, readConfigObject, atomicWriteJson, tokenLedger, runtimeDb = null, sqliteMemory = null, elasticRollover = null, isOnebotConnected = null, promptAudit, runtimeMetrics, silenceJudge, getDefaultModel, priceTable, getConsoleAssetVer = null, getLocalVersionInfo, getInstalledPluginDir, checkPluginUpdate, performOnlineUpdate, discoverClientLanguageServer, callClientLsRpc, saveState, saveSocialV2State, releaseLock, spawnDetached, appendActivity, log, } = ctx;
    const resolveStateDir = () => ctx.STATE_DIR || (ROOT ? path.join(ROOT, 'state') : '');
    const collectLiveActiveConvIds = () => {
        const ids = new Set();
        const live = (ctx.getApi?.() ?? ctx.api)?.getLiveStatus?.();
        if (!Array.isArray(live?.sessions))
            throw new Error('实时会话快照不可用');
        for (const s of live.sessions) {
            for (const v of [s.sessionId, s.conversationId, s.convId, s.cascadeId, s.standbyConvId]) {
                if (typeof v === 'string' && v.trim())
                    ids.add(v.trim());
            }
        }
        const tasks = ctx.remoteTaskRunner ? ctx.remoteTaskRunner.listTasks({ includeBindings: true }) : [];
        if (!Array.isArray(tasks))
            throw new Error('远程任务快照不可用');
        for (const task of tasks) {
            if (task.status !== 'running' && task.status !== 'queued')
                continue;
            const id = task.conversationId;
            if (typeof id === 'string' && id.trim())
                ids.add(id.trim());
        }
        return [...ids];
    };
    if (ctx.enableFullBridgeRoutes === true && resolveStateDir()) {
        const autoTimer = setInterval(() => {
            const curCfg = typeof getCfg === 'function' ? getCfg() : null;
            const hrs = Number(curCfg?.agy?.autoCleanupArchivedHours) || 0;
            if (hrs <= 0)
                return;
            void cleanupArchivedCatConversations({
                stateDir: resolveStateDir(),
                getActiveIds: collectLiveActiveConvIds,
                maxAgeMs: Math.max(1, hrs) * 3600_000,
                discoverClientLanguageServer,
                callClientLsRpc,
                unregisterSandbox: unregisterCatClientConversation,
                log,
            })
                .then((r) => {
                if (!r.ok)
                    log?.('[client-ls] 已跳过自动清理，无法核实会话状态');
                if (r?.deleted > 0)
                    log?.(`[client-ls] 定时自动清理已废弃猫猫归档会话 ${r.deleted} 条（保留阈值 ${hrs}h）`);
            })
                .catch(() => {
                fallbackChannel.publish('routes.usage-and-system:cleanup:archived-sessions');
            });
        }, 3600_000);
        autoTimer.unref?.();
    }
    const resolveOwnerState = () => {
        if (!host.__qqCatBridgeOwnerState) {
            host.__qqCatBridgeOwnerState = createBridgeRuntimeOwnerState(process.env, {
                codeRoot: CODE_ROOT,
            });
        }
        return host.__qqCatBridgeOwnerState;
    };
    return {
        ctx,
        resolveOwnerState,
        resolveStateDir,
        collectLiveActiveConvIds,
        getCfg,
        CODE_ROOT,
        ROOT,
        readConfigObject,
        atomicWriteJson,
        tokenLedger,
        runtimeDb,
        sqliteMemory,
        elasticRollover,
        isOnebotConnected,
        promptAudit,
        runtimeMetrics,
        silenceJudge,
        getDefaultModel,
        priceTable,
        getConsoleAssetVer,
        getLocalVersionInfo,
        getInstalledPluginDir,
        checkPluginUpdate,
        performOnlineUpdate,
        discoverClientLanguageServer,
        callClientLsRpc,
        saveState,
        saveSocialV2State,
        releaseLock,
        spawnDetached,
        appendActivity,
        log,
    };
}
