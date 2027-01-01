import { stopBridgeMode } from '../v5/lite-runtime-mode.js';
import { stopRuntimeTimers } from './v5-resource-scope.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
// Resolve late-bound subsystem handles at shutdown, after bridge initialization.
export function bridgeShutdownHooks(host) {
    return {
        getStopHooks: () => [
            stopRuntimeTimers,
            host.__qqCatStopSidecarOwnerWatchdog,
            host.__qqCatStopReminders,
            host.__qqCatStopExtensionScheduler,
            host.__qqCatStopAgySchedule,
            host.__qqCatStopDouyin,
            host.__qqCatStopNcm,
            host.__qqCatStopOnebotLauncher,
            host.__qqCatStopWechatLauncher,
            host.__qqCatStopWechatBot,
            host.__qqCatStopWhaleWechat,
            host.__qqCatStopDesktopPet,
            host.__qqCatStopExtensions,
            host.__qqCatStopImageSearch,
        ],
        closeWarmProcesses: () => host.__agyApiInstance?.closeAllWarmProcesses?.(),
        flushSocialV2State: () => host.__qqCatFlushSocialV2State?.(),
        closeConsoleServers: () => host.__qqCatCloseConsoleServers?.(),
        closeRuntimeDb: () => host.__runtimeDbClose?.(),
        flushHeart: () => host.__hakimiBuiltinHeart?.flush?.(),
    };
}
/**
 * 修复 Bug 4：单飞异步优雅停机控制器，带超时兜底等待所有异步子进程/沙箱关闭后再落盘释放锁并退出，
 * 彻底消除同步 `process.exit(0)` 导致的孤儿桥接/扩展子进程残留。
 */
export function createGracefulShutdownController({ getStopHooks = () => [], flushHeart = () => { }, closeWarmProcesses = () => { }, flushSocialV2State = () => { }, closeConsoleServers = () => { }, closeSqliteMemory = () => { }, closeRuntimeDb = () => { }, saveState = () => { }, releaseLock = () => { }, log = () => { }, exitFn = (code) => process.exit(code), timeoutMs = 1500, } = {}) {
    let stopPromise = null;
    let fullStopPromise = null;
    async function closeServersOnce() {
        try {
            await closeConsoleServers();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:runStopSequence.closeConsoleServers', cause);
        }
    }
    let exitPromise = null;
    async function runStopSequence({ closeServers = true } = {}) {
        const pendingAsync = [];
        for (const fn of getStopHooks()) {
            if (typeof fn !== 'function')
                continue;
            try {
                const ret = fn();
                if (ret && typeof ret.then === 'function') {
                    pendingAsync.push(Promise.resolve(ret));
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:runStopSequence.fn', cause);
            }
        }
        try {
            const warmRet = closeWarmProcesses();
            if (warmRet && typeof warmRet.then === 'function') {
                pendingAsync.push(Promise.resolve(warmRet));
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:runStopSequence.closeWarmProcesses', cause);
        }
        try {
            const heartFlush = flushHeart();
            if (heartFlush)
                pendingAsync.push(heartFlush);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:write:runStopSequence.flushHeart', cause);
        }
        if (pendingAsync.length > 0 && timeoutMs <= 0)
            void Promise.allSettled(pendingAsync);
        if (pendingAsync.length > 0 && timeoutMs > 0) {
            let timer = null;
            await Promise.race([
                Promise.allSettled(pendingAsync),
                new Promise((resolve) => {
                    timer = setTimeout(resolve, timeoutMs);
                }),
            ]);
            if (timer)
                clearTimeout(timer);
        }
        try {
            await flushSocialV2State();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:write:runStopSequence.flushSocialV2State', cause);
        }
        if (closeServers)
            await closeServersOnce();
        try {
            await closeSqliteMemory();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:runStopSequence.closeSqliteMemory', cause);
        }
        try {
            await closeRuntimeDb();
        }
        catch (cause) {
            fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:runStopSequence.closeRuntimeDb', cause);
        }
    }
    function gracefulStopAllSubsystems({ closeServers = true } = {}) {
        if (fullStopPromise)
            return fullStopPromise;
        if (!stopPromise) {
            stopBridgeMode();
            // Publish the promise before a synchronous hook can request another exit.
            stopPromise = Promise.resolve().then(() => runStopSequence({ closeServers }));
            if (closeServers)
                fullStopPromise = stopPromise;
        }
        else if (closeServers) {
            fullStopPromise = stopPromise.then(closeServersOnce);
        }
        return fullStopPromise ?? stopPromise;
    }
    function exitBridgeGracefully(reason = '', exitCode = 0) {
        if (exitPromise)
            return exitPromise;
        const stopping = gracefulStopAllSubsystems({ closeServers: true });
        exitPromise = Promise.resolve().then(async () => {
            if (reason) {
                try {
                    log(reason);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:exitBridgeGracefully.log', cause);
                }
            }
            try {
                await stopping;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:fallback:exitBridgeGracefully.gracefulStopAllSubsystems', cause);
            }
            try {
                await saveState();
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:write:exitBridgeGracefully.saveState', cause);
            }
            try {
                await releaseLock();
            }
            catch (cause) {
                fallbackChannel.publish('bridge.lifecycle-and-whale-wiring:cleanup:exitBridgeGracefully.releaseLock', cause);
            }
            exitFn(exitCode);
        });
        return exitPromise;
    }
    return {
        gracefulStopAllSubsystems,
        exitBridgeGracefully,
    };
}
