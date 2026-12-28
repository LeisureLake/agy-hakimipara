/**
 * 轻量跨视图状态仓 (public/views/store.js)
 *
 * 为免构建原生视图提供统一的状态读写、脏标记管理、订阅通知与单飞轮询锁，
 * 逐步收敛散落的 window.__* 隐式全局状态，同时保持 100% 向后兼容。
 */
(function initHakimiConsoleStore(globalScope) {
    if (globalScope.HakimiStore)
        return;
    const state = Object.create(null);
    const listeners = new Map(); // key -> Set<fn>
    const dirtyFlags = new Set();
    const inflightLocks = new Set();
    function get(key, fallback = undefined) {
        return Object.prototype.hasOwnProperty.call(state, key) ? state[key] : fallback;
    }
    function set(key, value) {
        const prev = state[key];
        if (Object.is(prev, value))
            return value;
        state[key] = value;
        const subs = listeners.get(key);
        if (subs) {
            for (const fn of [...subs]) {
                try {
                    fn(value, prev, key);
                }
                catch {
                    globalThis.noteFallback?.('store:fallback:set.fn');
                }
            }
        }
        return value;
    }
    function subscribe(key, fn) {
        if (typeof fn !== 'function')
            return () => { };
        let subs = listeners.get(key);
        if (!subs) {
            subs = new Set();
            listeners.set(key, subs);
        }
        subs.add(fn);
        return () => {
            subs.delete(fn);
            if (!subs.size && listeners.get(key) === subs)
                listeners.delete(key);
        };
    }
    function markDirty(scope, dirty = true) {
        const k = String(scope || '').trim();
        if (!k)
            return;
        if (dirty)
            dirtyFlags.add(k);
        else
            dirtyFlags.delete(k);
    }
    function isDirty(scope = '') {
        if (!scope)
            return dirtyFlags.size > 0;
        return dirtyFlags.has(String(scope).trim());
    }
    async function runSingleFlight(lockKey, taskFn) {
        const k = String(lockKey || '').trim();
        if (!k || typeof taskFn !== 'function')
            return undefined;
        if (inflightLocks.has(k))
            return undefined;
        inflightLocks.add(k);
        try {
            return await taskFn();
        }
        finally {
            inflightLocks.delete(k);
        }
    }
    function trimIdleDomContainers(maxChildren = 120) {
        if (typeof document === 'undefined' || !document.getElementById)
            return 0;
        const cap = Math.max(20, Number(maxChildren) || 120);
        let removed = 0;
        for (const id of ['v2ActList', 'liveLog', 'v2ToolLogList']) {
            const el = document.getElementById(id);
            if (!el || !el.children || el.children.length <= cap)
                continue;
            while (el.children.length > cap) {
                el.lastElementChild?.remove?.();
                removed += 1;
            }
        }
        return removed;
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
            if (document.hidden)
                trimIdleDomContainers(120);
        });
        if (typeof setInterval === 'function') {
            const timer = setInterval(() => trimIdleDomContainers(150), 10 * 60 * 1000);
            timer?.unref?.();
        }
    }
    globalScope.HakimiStore = Object.freeze({
        get,
        set,
        subscribe,
        markDirty,
        isDirty,
        runSingleFlight,
        trimIdleDomContainers,
        snapshot: () => ({ ...state }),
    });
})(typeof window !== 'undefined' ? window : globalThis);
