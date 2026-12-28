import { fallbackChannel } from './runtime-error-telemetry.js';
/**
 * 后台慢任务 `worker_threads` 剥离池 (src/slow-worker-pool.js)
 *
 * 将重型 JSON 序列化、记忆防反馈防火墙批量清洗、Bigram 相似度聚簇去重与预洗白摘要提炼
 * 从主进程 WebSocket/HTTP 事件循环剥离到独立 Worker 线程执行，确保高频消息零卡顿。
 */
import { Worker } from 'node:worker_threads';
const workerUrl = new URL('./v5/slow-tasks.js', import.meta.url);
export function createSlowWorkerPool({ enabled = true, taskTimeoutMs = 15_000, idleShutdownMs = 120_000, log = () => { }, } = {}) {
    let worker = null;
    let closed = false;
    let seq = 0;
    let idleTimer = null;
    const pending = new Map(); // id -> { resolve, reject, timer }
    function touchIdle() {
        if (idleTimer)
            clearTimeout(idleTimer);
        if (idleShutdownMs > 0) {
            idleTimer = setTimeout(() => {
                if (pending.size === 0 && worker) {
                    terminateWorker();
                }
            }, idleShutdownMs);
            idleTimer.unref?.();
        }
    }
    function terminateWorker(reasonErr = null) {
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
        const w = worker;
        worker = null;
        stopWorker(w);
        if (reasonErr) {
            for (const [, entry] of pending.entries()) {
                clearTimeout(entry.timer);
                entry.reject(reasonErr);
            }
            pending.clear();
        }
    }
    function syncWorkerRef(w = worker) {
        if (!w)
            return;
        if (pending.size > 0) {
            w.ref?.();
        }
        else {
            w.unref?.();
        }
    }
    function ensureWorker() {
        if (worker)
            return worker;
        const w = new Worker(workerUrl);
        w.unref?.();
        w.on('message', (msg) => {
            const entry = pending.get(msg?.id);
            if (!entry)
                return;
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            syncWorkerRef(w);
            touchIdle();
            if (msg.ok)
                entry.resolve(msg.result);
            else
                entry.reject(new Error(msg.error || 'slow worker error'));
        });
        w.on('error', (cause) => {
            if (worker !== w)
                return;
            const err = cause instanceof Error ? cause : new Error(String(cause));
            log(`[slow-worker] Worker 线程异常: ${err?.message ?? err}`);
            terminateWorker(err);
        });
        w.on('exit', (code) => {
            if (worker === w) {
                terminateWorker(code !== 0 ? new Error(`slow worker exited with code ${code}`) : null);
            }
        });
        worker = w;
        touchIdle();
        return w;
    }
    function runTask(op, payload = {}, timeoutOverrideMs = 0) {
        if (closed || !enabled) {
            return Promise.reject(new Error('slow worker pool disabled or closed'));
        }
        const id = ++seq;
        const w = ensureWorker();
        const budget = Math.max(500, Number(timeoutOverrideMs) || taskTimeoutMs);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                terminateWorker(new Error(`slow worker task "${op}" timed out (${budget}ms)`));
                reject(new Error(`slow worker task "${op}" timed out (${budget}ms)`));
            }, budget);
            pending.set(id, { resolve, reject, timer });
            syncWorkerRef(w);
            try {
                w.postMessage({ id, op, payload });
            }
            catch (err) {
                clearTimeout(timer);
                pending.delete(id);
                syncWorkerRef(w);
                touchIdle();
                reject(err);
            }
        });
    }
    async function stringifyJsonOffThread(data, { pretty = true } = {}) {
        if (closed || !enabled) {
            return `${JSON.stringify(data, null, pretty ? 2 : 0)}\n`;
        }
        try {
            return await runTask('json_stringify', { data, pretty });
        }
        catch {
            return `${JSON.stringify(data, null, pretty ? 2 : 0)}\n`;
        }
    }
    async function sanitizeEventsOffThread(events = []) {
        // The worker copies each retained event and normalizes only text and isSelf.
        const out = await runTask('anti_feedback_sanitize', { events });
        return { ...out, events: out.events };
    }
    async function clusterDuplicateFactsOffThread(facts = [], threshold = 0.78) {
        return runTask('cluster_duplicate_facts', { facts, threshold });
    }
    function close() {
        closed = true;
        terminateWorker(new Error('slow worker pool closed'));
    }
    return {
        runTask,
        stringifyJsonOffThread,
        sanitizeEventsOffThread,
        clusterDuplicateFactsOffThread,
        isWorkerAlive: () => Boolean(worker),
        close,
    };
}
function stopWorker(w) {
    if (w) {
        try {
            void w.terminate();
        }
        catch (cause) {
            fallbackChannel.publish('slow-worker-pool:cleanup:terminateWorker.terminate', cause);
        }
    }
}
