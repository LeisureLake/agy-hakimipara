import { fallbackChannel } from './runtime-error-telemetry.js';
function errorMessage(err) {
    return String(err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err);
}
// @ts-check
/**
 * P5-6 生产环境长期挂机稳定性内核 (src/runtime-stability.js)
 *
 * 为 7×24 长期挂机提供三大基础设施：
 * 1. SQLite 自动维护（runSqliteMaintenance）：PRAGMA quick_check + WAL 截断检查点；
 * 2. 内存增长趋势与事件循环延迟监控（createMemoryAndLoopMonitor）：RSS / Heap 趋势采样与异常预警；
 * 3. 崩溃现场与运行状态一键脱敏诊断快照（buildSanitizedDiagnosticBundle）：剥离令牌/密钥/本机路径。
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
/**
 * 执行 SQLite 完整性自检与 WAL 截断检查点，防止长期挂机后 .sqlite-wal 无限制膨胀。
 */
export function runSqliteMaintenance(db) {
    if (!db || typeof db.prepare !== 'function') {
        return { ok: false, integrityOk: false, error: 'invalid_db' };
    }
    const startedAt = Date.now();
    try {
        const qcRows = db.prepare('PRAGMA quick_check').all();
        const integrityOk = Array.isArray(qcRows) &&
            qcRows.length === 1 &&
            String(Object.values(qcRows[0] || {})[0] || '').toLowerCase() === 'ok';
        let walBusy = 0;
        let walLog = 0;
        let walCheckpointed = 0;
        try {
            const cp = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
            if (cp && typeof cp === 'object') {
                walBusy = Number(cp.busy) || 0;
                walLog = Number(cp.log) || 0;
                walCheckpointed = Number(cp.checkpointed) || 0;
            }
        }
        catch (cause) {
            fallbackChannel.publish('runtime-stability:fallback:runSqliteMaintenance.prepare', cause);
        }
        return {
            ok: integrityOk,
            integrityOk,
            walBusy,
            walLog,
            walCheckpointed,
            durationMs: Date.now() - startedAt,
            checkedAt: Date.now(),
        };
    }
    catch (err) {
        return {
            ok: false,
            integrityOk: false,
            error: errorMessage(err).slice(0, 200),
            durationMs: Date.now() - startedAt,
            checkedAt: Date.now(),
        };
    }
}
/**
 * 内存增长趋势与事件循环延迟监控器。
 */
export function createMemoryAndLoopMonitor({ maxSamples = 60, heapGrowthWarnMiB = 64, eventLoopP95WarnMs = 120, } = {}) {
    const cap = Math.max(5, Math.min(360, Math.round(Number(maxSamples) || 60)));
    const warnMiB = Math.max(8, Number(heapGrowthWarnMiB) || 64);
    const loopWarnMs = Math.max(10, Number(eventLoopP95WarnMs) || 120);
    /** @type {Array<{ ts: number, rssMiB: number, heapUsedMiB: number, externalMiB: number, eventLoopP95Ms: number }>} */
    const samples = [];
    let histogram = null;
    try {
        histogram = monitorEventLoopDelay({ resolution: 20 });
        histogram.enable();
    }
    catch (cause) {
        fallbackChannel.publish('runtime-stability:fallback:createMemoryAndLoopMonitor.monitorEventLoopDelay', cause);
    }
    function sampleNow(overrideMem = null) {
        const mem = overrideMem || process.memoryUsage();
        const toMiB = (b) => Number(((Number(b) || 0) / (1024 * 1024)).toFixed(2));
        let p95Ms = 0;
        if (histogram) {
            p95Ms = Number((Number(histogram.percentile(95) || 0) / 1e6).toFixed(2));
            try {
                histogram.reset();
            }
            catch (cause) {
                fallbackChannel.publish('runtime-stability:cleanup:sampleNow.reset', cause);
            }
        }
        const item = {
            ts: Date.now(),
            rssMiB: toMiB(mem.rss),
            heapUsedMiB: toMiB(mem.heapUsed),
            externalMiB: toMiB(mem.external),
            eventLoopP95Ms: p95Ms,
        };
        samples.push(item);
        if (samples.length > cap)
            samples.splice(0, samples.length - cap);
        return item;
    }
    function getHealthSummary() {
        if (samples.length === 0)
            sampleNow();
        const first = samples[0];
        const latest = samples[samples.length - 1];
        const heapGrowthMiB = Number((latest.heapUsedMiB - first.heapUsedMiB).toFixed(2));
        const rssGrowthMiB = Number((latest.rssMiB - first.rssMiB).toFixed(2));
        const warnings = [];
        if (heapGrowthMiB >= warnMiB)
            warnings.push(`heap_growth_high:+${heapGrowthMiB}MiB`);
        if (latest.eventLoopP95Ms >= loopWarnMs)
            warnings.push(`event_loop_lag:${latest.eventLoopP95Ms}ms`);
        return {
            status: warnings.length > 0 ? 'warn' : 'ok',
            sampleCount: samples.length,
            latest,
            heapGrowthMiB,
            rssGrowthMiB,
            warnings,
            recentSamples: samples.slice(-12),
        };
    }
    function stop() {
        try {
            histogram?.disable?.();
        }
        catch (cause) {
            fallbackChannel.publish('runtime-stability:fallback:stop.disable', cause);
        }
    }
    return { sampleNow, getHealthSummary, stop };
}
/**
 * 一键生成脱敏现场诊断快照（剥离密钥、令牌、本地路径）。
 */
export function buildSanitizedDiagnosticBundle({ version = '', uptimeSec = Math.round(process.uptime()), memoryHealth = null, sqliteHealth = null, queueStats = null, pluginStats = null, recentErrors = [], redactFn = (s) => String(s ?? ''), } = {}) {
    const safeStr = (v, max = 240) => {
        const raw = redactFn(String(v ?? ''));
        return raw
            .replace(/(?:sk-|ghp_|AIza)[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
            .replace(/(?:[A-Za-z]:\\|\/Users\/|\/home\/)[^\s"'`]+/g, '[REDACTED_PATH]')
            .slice(0, max);
    };
    const cleanErrors = (Array.isArray(recentErrors) ? recentErrors : []).slice(-20).map((e) => typeof e === 'string'
        ? safeStr(e, 240)
        : {
            ts: Number(e?.ts) || 0,
            stage: safeStr(e?.stage || '', 48),
            message: safeStr(e?.message || e?.error || '', 240),
        });
    return {
        generatedAt: new Date().toISOString(),
        nodeVersion: process.version,
        platform: process.platform,
        version: safeStr(version, 32),
        uptimeSec: Math.max(0, Math.round(Number(uptimeSec) || 0)),
        memoryHealth: memoryHealth || null,
        sqliteHealth: sqliteHealth || null,
        queueStats: queueStats || null,
        pluginStats: pluginStats || null,
        recentErrors: cleanErrors,
    };
}
/**
 * 7x24 长期挂机定时维护调度器：
 * - 默认每 5 分钟采样内存与事件循环延迟；
 * - 默认每 6 小时执行一次 SQLite quick_check + WAL checkpoint；
 * - 所有定时器均 unref()，绝不阻塞测试或进程退出。
 */
export function createStabilityMaintenanceScheduler({ memoryMonitor = null, sqliteMemory = null, sampleIntervalMs = 5 * 60_000, maintenanceIntervalMs = 6 * 3600_000, log = () => { }, } = {}) {
    let sampleTimer = null;
    let maintTimer = null;
    let lastMaintenance = null;
    function runMaintenanceNow() {
        if (typeof sqliteMemory?.runMaintenance !== 'function')
            return null;
        try {
            lastMaintenance = sqliteMemory.runMaintenance();
            if (lastMaintenance && !lastMaintenance.ok) {
                log(`[stability] ⚠️ SQLite 定期自检异常: ${lastMaintenance.error || 'integrity_failed'}`);
            }
            return lastMaintenance;
        }
        catch (err) {
            lastMaintenance = {
                ok: false,
                integrityOk: false,
                error: errorMessage(err),
                checkedAt: Date.now(),
            };
            return lastMaintenance;
        }
    }
    function start() {
        if (!sampleTimer && memoryMonitor && sampleIntervalMs > 0) {
            sampleTimer = setInterval(() => {
                try {
                    memoryMonitor.sampleNow();
                }
                catch (cause) {
                    fallbackChannel.publish('runtime-stability:fallback:start.sampleNow', cause);
                }
            }, Math.max(10_000, Number(sampleIntervalMs) || 300_000));
            sampleTimer.unref?.();
        }
        if (!maintTimer && sqliteMemory && maintenanceIntervalMs > 0) {
            maintTimer = setInterval(() => {
                runMaintenanceNow();
            }, Math.max(60_000, Number(maintenanceIntervalMs) || 6 * 3600_000));
            maintTimer.unref?.();
        }
    }
    function stop() {
        if (sampleTimer) {
            clearInterval(sampleTimer);
            sampleTimer = null;
        }
        if (maintTimer) {
            clearInterval(maintTimer);
            maintTimer = null;
        }
        try {
            memoryMonitor?.stop?.();
        }
        catch (cause) {
            fallbackChannel.publish('runtime-stability:cleanup:stop', cause);
        }
    }
    return {
        start,
        stop,
        runMaintenanceNow,
        getLastMaintenance: () => lastMaintenance,
    };
}
