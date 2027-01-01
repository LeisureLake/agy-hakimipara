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
    let closing;
    function observe(phase, result) {
        if (result instanceof Promise)
            return result.catch(() => failures.publish('bridge:cleanup:' + phase));
    }
    function drain(phase) {
        const resources = stack[phase];
        for (const [resource, dispose] of [...resources].reverse()) {
            resources.delete(resource);
            try {
                const result = observe(phase, dispose());
                if (result)
                    pending.push(result);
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
            return closing;
        closed = true;
        stopTimers();
        drain('workers');
        drain('storage');
        if (pending.length)
            closing = Promise.all(pending).then(() => undefined);
        return closing;
    }
    function register(phase, resource, dispose) {
        if (closed || (phase === 'timers' && stopped)) {
            void observe(phase, dispose());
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
