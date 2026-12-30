import { channel } from 'node:diagnostics_channel';
const failures = channel('hakimi.fallback');
export function createResourceScope() {
    const stack = {
        timers: new Map(),
        workers: new Map(),
        storage: new Map(),
    };
    let stopped = false;
    let closed = false;
    const pending = [];
    function drain(phase) {
        const resources = stack[phase];
        for (const [resource, dispose] of [...resources].reverse()) {
            resources.delete(resource);
            try {
                const result = dispose();
                if (result instanceof Promise)
                    pending.push(result.catch(() => failures.publish('bridge:cleanup:' + phase)));
            }
            catch {
                failures.publish('bridge:cleanup:' + phase);
            }
        }
    }
    function stopTimers() {
        if (stopped)
            return;
        stopped = true;
        drain('timers');
    }
    function close() {
        if (closed)
            return;
        closed = true;
        stopTimers();
        drain('workers');
        drain('storage');
        if (pending.length)
            return Promise.all(pending).then(() => undefined);
    }
    function register(phase, resource, dispose) {
        if (closed || (phase === 'timers' && stopped)) {
            dispose();
            throw Error('运行资源已停止，不能继续初始化');
        }
        stack[phase].set(resource, dispose);
    }
    return { register, stopTimers, close };
}
// Maintain the legacy shutdown callback while giving each resource its own entry.
let active;
export function runtimeResources() {
    if (!active || globalThis.__runtimeDbClose !== active.close) {
        active = createResourceScope();
        globalThis.__runtimeDbClose = active.close;
    }
    return active;
}
export function stopRuntimeTimers() {
    if (active && globalThis.__runtimeDbClose === active.close)
        active.stopTimers();
}
