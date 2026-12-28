import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * HTTP 长请求真实断连守卫、会话未读水位事件即时唤醒与非静默异常诊断辅助
 * (src/routes/http-abort-and-error-helpers.js)
 *
 * 解决痛点：
 * 1. Node 18+/22+ 中 IncomingMessage ('req') 在读取完 POST body 后即立即触发 'close'，
 *    若不检查 `req.complete && !req.aborted && !req.socket?.destroyed` 会误判客户端断连，
 *    导致合并转发视频转码被误杀或 qq_wait_for_messages 提前释放 activeWaits 租约。
 * 2. 将 qq_wait_for_messages 的 100ms/200ms 固定睡眠轮询升级为「未读水位推进 0ms 事件唤醒 + 低频安全心跳兜底」，
 *    既在生产环境消除 0-100ms 轮询尾延迟与无效 Timer 回调，又 100% 兼容单元测试直接改写 st.lastUnreadSeq 的场景。
 */
const SESSION_SEQ_WAITERS = new WeakMap();
/**
 * 在请求真实中途断开（而非 POST 请求体正常读毕）且响应尚未结束时触发回调。
 * 返回幂等的解绑清理函数，避免长连接复用的监听器残留。
 */
export function attachRequestDisconnectGuard(req, res, onClientDisconnected) {
    let fired = false;
    const trigger = () => {
        if (fired || res?.writableEnded)
            return;
        fired = true;
        try {
            onClientDisconnected?.();
        }
        catch (cause) {
            fallbackChannel.publish('routes.http-abort-and-error-helpers:fallback:trigger.onClientDisconnected', cause);
        }
    };
    const onReqClose = () => {
        if (req?.complete === true && !req?.aborted && !req?.socket?.destroyed)
            return;
        trigger();
    };
    const onResClose = () => {
        trigger();
    };
    req?.on?.('close', onReqClose);
    res?.on?.('close', onResClose);
    return () => {
        req?.off?.('close', onReqClose);
        res?.off?.('close', onResClose);
    };
}
/**
 * 当会话 st.lastUnreadSeq 推进时立即唤醒所有挂起中的 qq_wait_for_messages 等待者（0ms 延迟）。
 */
export function notifySessionUnreadAdvancement(st) {
    if (!st || typeof st !== 'object')
        return;
    const waiters = SESSION_SEQ_WAITERS.get(st);
    if (!waiters || waiters.size === 0)
        return;
    for (const wake of [...waiters]) {
        waiters.delete(wake);
        try {
            wake();
        }
        catch (cause) {
            fallbackChannel.publish('routes.http-abort-and-error-helpers:fallback:notifySessionUnreadAdvancement.wake', cause);
        }
    }
}
/**
 * 等待会话新消息事件、客户端断连或预算到期（0ms 事件响应；对直接修改 st.lastUnreadSeq 的测试保留可注入 sleepFn 兜底）。
 */
export function waitForSessionActivityOrBudget(st, maxWaitMs, { sleepFn = null, fallbackTickMs = 250, registerAbortWake = null } = {}) {
    const budget = Math.max(1, Math.round(Number(maxWaitMs) || 1));
    const stepMs = Math.max(1, Math.min(budget, fallbackTickMs));
    // 若测试显式传入自定义虚拟时钟 ctx.sleep（非默认真实定时器或短步进测试），同时监听事件与 sleepFn 竞速，保证虚拟时钟零挂起
    return new Promise((resolve, reject) => {
        let settled = false;
        let waiters;
        let unbindAbort;
        let fallbackTimer = null;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            if (waiters)
                waiters.delete(finish);
            if (typeof unbindAbort === 'function') {
                try {
                    unbindAbort();
                }
                catch (cause) {
                    fallbackChannel.publish('routes.http-abort-and-error-helpers:fallback:finish.unbindAbort', cause);
                }
            }
            if (fallbackTimer) {
                clearTimeout(fallbackTimer);
                fallbackTimer = null;
            }
            resolve();
        };
        if (st && typeof st === 'object') {
            waiters = SESSION_SEQ_WAITERS.get(st);
            if (!waiters) {
                waiters = new Set();
                SESSION_SEQ_WAITERS.set(st, waiters);
            }
            waiters.add(finish);
        }
        if (typeof registerAbortWake === 'function') {
            try {
                unbindAbort = registerAbortWake(finish);
            }
            catch (err) {
                reject(err);
                finish();
                return;
            }
            if (settled) {
                try {
                    unbindAbort?.();
                }
                catch (cause) {
                    fallbackChannel.publish('routes.http-abort-and-error-helpers:fallback:waitForSessionActivityOrBudget.unbindAbort', cause);
                }
                return;
            }
        }
        if (typeof sleepFn === 'function') {
            try {
                Promise.resolve(sleepFn(stepMs)).then(finish, finish);
            }
            catch (error) {
                reject(error);
                finish();
            }
        }
        else {
            fallbackTimer = setTimeout(finish, stepMs);
            fallbackTimer.unref?.();
        }
    });
}
/**
 * 轻量级非关键异常记录器：用于替代关键 I/O 路径上的全黑洞 `catch {}`，默认忽略 ENOENT 等预期文件缺失错误。
 */
export function logNonFatalError(logFn, scope, err, { ignoreCodes = ['ENOENT'] } = {}) {
    const code = err && typeof err === 'object' && 'code' in err && err.code ? String(err.code) : '';
    if (code && Array.isArray(ignoreCodes) && ignoreCodes.includes(code))
        return;
    if (typeof logFn === 'function') {
        try {
            logFn(`[warn:${scope}] ${err && typeof err === 'object' && 'message' in err ? (err.message ?? err) : err}`);
        }
        catch (cause) {
            fallbackChannel.publish('routes.http-abort-and-error-helpers:fallback:logNonFatalError.logFn', cause);
        }
    }
}
