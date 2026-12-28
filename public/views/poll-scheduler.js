'use strict';
/**
 * 控制台统一可见性与页签感知轮询调度器 (public/views/poll-scheduler.js)
 */
{
    const globalScope = typeof window !== 'undefined' ? window : globalThis;
    if (globalScope && !globalScope.HakimiPollScheduler) {
        const tasks = new Map();
        const scopedListeners = new Map();
        let totalTicks = 0;
        let skippedHidden = 0;
        let skippedPageMismatch = 0;
        let skippedInFlight = 0;
        let backgroundThrottled = 0;
        let notifiedPage = '';
        const { startTimer, invokeTask, stopTimer, isDocHidden, effectiveIntervalMs } = (function createTaskTimers() {
            function getActivePage() {
                if (notifiedPage)
                    return notifiedPage;
                if (typeof globalScope.currentConsolePage === 'string' && globalScope.currentConsolePage) {
                    return globalScope.currentConsolePage;
                }
                return '';
            }
            function isDocHidden() {
                return Boolean(globalScope.document && globalScope.document.hidden);
            }
            function shouldTaskRun(task, { ignorePage = false } = {}) {
                if (!task || !task.enabled)
                    return false;
                if (!task.allowWhenHidden && isDocHidden()) {
                    skippedHidden += 1;
                    return false;
                }
                if (!ignorePage && Array.isArray(task.pages) && task.pages.length > 0) {
                    const cur = getActivePage();
                    const extraPred = typeof task.activePredicate === 'function' && Boolean(task.activePredicate());
                    if (cur && !task.pages.includes(cur) && !extraPred) {
                        skippedPageMismatch += 1;
                        return false;
                    }
                }
                else if (typeof task.activePredicate === 'function' && !task.activePredicate()) {
                    skippedPageMismatch += 1;
                    return false;
                }
                return true;
            }
            function invokeTask(task, opts = {}) {
                if (!shouldTaskRun(task, opts))
                    return Promise.resolve(false);
                if (task.inFlight) {
                    skippedInFlight += 1;
                    return Promise.resolve(false);
                }
                task.inFlight = true;
                task.lastRunAt = Date.now();
                totalTicks += 1;
                let out;
                try {
                    out = task.fn();
                }
                catch {
                    task.inFlight = false;
                    return Promise.resolve(false);
                }
                return Promise.resolve(out)
                    .then(() => true, () => false)
                    .finally(() => {
                    task.inFlight = false;
                });
            }
            function effectiveIntervalMs(task) {
                if (!task)
                    return 3000;
                if (task.allowWhenHidden && isDocHidden()) {
                    const mult = Math.max(1, Number(task.backgroundMultiplier) || 4);
                    return Math.round(task.intervalMs * mult);
                }
                return task.intervalMs;
            }
            function startTimer(task) {
                if (task.timer !== null || !task.enabled)
                    return;
                if (!task.allowWhenHidden && isDocHidden())
                    return;
                // Predicate-driven tasks can become active without another navigation.
                const page = getActivePage();
                if (page && task.pages?.length && !task.pages.includes(page) && !task.activePredicate)
                    return;
                const ms = effectiveIntervalMs(task);
                task.activeIntervalMs = ms;
                task.timer = setInterval(() => {
                    if (task.allowWhenHidden && isDocHidden() && task.activeIntervalMs !== effectiveIntervalMs(task)) {
                        backgroundThrottled += 1;
                        stopTimer(task);
                        startTimer(task);
                    }
                    void invokeTask(task);
                }, ms);
            }
            function stopTimer(task) {
                if (task.timer === null)
                    return;
                clearInterval(task.timer);
                task.timer = null;
                task.activeIntervalMs = 0;
            }
            return { startTimer, invokeTask, stopTimer, isDocHidden, effectiveIntervalMs };
        })();
        const { notifyVisibilityChange, register, unregister, setEnabled } = (function createTaskRegistry() {
            function register(id, fn, options = {}) {
                const cleanId = String(id || '').trim();
                if (!cleanId || typeof fn !== 'function') {
                    throw new Error('HakimiPollScheduler.register 需要有效的 id 与回调函数');
                }
                unregister(cleanId);
                const intervalMs = Math.max(250, Math.round(Number(options.intervalMs) || 3000));
                const pages = Array.isArray(options.pages)
                    ? options.pages.map((p) => String(p || '').trim()).filter(Boolean)
                    : null;
                const task = {
                    id: cleanId,
                    fn,
                    intervalMs,
                    pages,
                    activePredicate: typeof options.activePredicate === 'function' ? options.activePredicate : null,
                    allowWhenHidden: options.allowWhenHidden === true,
                    backgroundMultiplier: Math.max(1, Number(options.backgroundMultiplier) || 4),
                    immediateOnShow: options.immediateOnShow !== false,
                    enabled: options.enabled !== false,
                    inFlight: false,
                    lastRunAt: 0,
                    activeIntervalMs: 0,
                    timer: null,
                };
                tasks.set(cleanId, task);
                if (task.enabled) {
                    startTimer(task);
                    if (options.immediate === true) {
                        void invokeTask(task);
                    }
                }
                return {
                    stop: () => tasks.get(cleanId) === task && unregister(cleanId),
                    pause: () => tasks.get(cleanId) === task && setEnabled(cleanId, false),
                    resume: () => tasks.get(cleanId) === task && setEnabled(cleanId, true),
                    triggerNow: () => invokeTask(task, { ignorePage: true }),
                };
            }
            function unregister(id) {
                const task = tasks.get(String(id || '').trim());
                if (!task)
                    return false;
                task.enabled = false;
                stopTimer(task);
                tasks.delete(task.id);
                return true;
            }
            function setEnabled(id, enabled) {
                const task = tasks.get(String(id || '').trim());
                if (!task)
                    return false;
                task.enabled = Boolean(enabled);
                if (task.enabled)
                    startTimer(task);
                else
                    stopTimer(task);
                return true;
            }
            function notifyVisibilityChange() {
                const hidden = isDocHidden();
                const now = Date.now();
                for (const task of tasks.values()) {
                    if (!task.enabled)
                        continue;
                    if (task.allowWhenHidden) {
                        const nextMs = effectiveIntervalMs(task);
                        if (task.timer !== null && task.activeIntervalMs !== nextMs) {
                            if (hidden)
                                backgroundThrottled += 1;
                            stopTimer(task);
                            startTimer(task);
                        }
                        continue;
                    }
                    if (hidden) {
                        stopTimer(task);
                    }
                    else {
                        startTimer(task);
                        if (task.immediateOnShow && now - task.lastRunAt >= Math.min(task.intervalMs, 1200)) {
                            void invokeTask(task);
                        }
                    }
                }
            }
            return { notifyVisibilityChange, register, unregister, setEnabled };
        })();
        function registerScopedListener(scopeId, target, event, handler, options) {
            const cleanScope = String(scopeId || '').trim();
            if (!cleanScope || !target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') {
                return () => { };
            }
            target.addEventListener(event, handler, options);
            let list = scopedListeners.get(cleanScope);
            if (!list) {
                list = [];
                scopedListeners.set(cleanScope, list);
            }
            const entry = { target, event, handler, options };
            list.push(entry);
            return () => {
                try {
                    target.removeEventListener(event, handler, options);
                }
                catch {
                    globalThis.noteFallback?.('poll-scheduler:cleanup:registerScopedListener.removeEventListener');
                }
                const idx = list.indexOf(entry);
                if (idx >= 0)
                    list.splice(idx, 1);
                if (list.length === 0)
                    scopedListeners.delete(cleanScope);
            };
        }
        function cleanupScopeListeners(scopeId) {
            const cleanScope = String(scopeId || '').trim();
            const list = scopedListeners.get(cleanScope);
            if (!list)
                return 0;
            let removed = 0;
            for (const entry of list) {
                try {
                    if (entry.target && typeof entry.target.removeEventListener === 'function') {
                        entry.target.removeEventListener(entry.event, entry.handler, entry.options);
                        removed += 1;
                    }
                }
                catch {
                    globalThis.noteFallback?.('poll-scheduler:cleanup:cleanupScopeListeners.removeEventListener');
                }
            }
            scopedListeners.delete(cleanScope);
            return removed;
        }
        function notifyPageChange(nextPage) {
            const page = String(nextPage || '').trim();
            if (!page)
                return;
            notifiedPage = page;
            const now = Date.now();
            for (const task of tasks.values()) {
                if (!task.enabled)
                    continue;
                if (task.pages?.length && !task.pages.includes(page) && !task.activePredicate) {
                    stopTimer(task);
                }
                else if (task.pages?.includes(page)) {
                    startTimer(task);
                    if (!isDocHidden() && task.immediateOnShow && now - task.lastRunAt >= Math.min(task.intervalMs, 1500)) {
                        void invokeTask(task);
                    }
                }
            }
        }
        function getStats() {
            let scopedListenerCount = 0;
            for (const list of scopedListeners.values())
                scopedListenerCount += list.length;
            return {
                registeredTasks: tasks.size,
                activeTimers: Array.from(tasks.values()).filter((t) => t.timer !== null).length,
                totalTicks,
                skippedHidden,
                skippedPageMismatch,
                skippedInFlight,
                backgroundThrottled,
                scopedListenerCount,
                taskIds: Array.from(tasks.keys()),
            };
        }
        if (globalScope.document && typeof globalScope.document.addEventListener === 'function') {
            globalScope.document.addEventListener('visibilitychange', notifyVisibilityChange);
        }
        const api = Object.freeze({
            register,
            unregister,
            setEnabled,
            notifyVisibilityChange,
            notifyPageChange,
            registerScopedListener,
            cleanupScopeListeners,
            getStats,
        });
        globalScope.HakimiPollScheduler = api;
        if (globalScope.HakimiViews && typeof globalScope.HakimiViews.register === 'function') {
            try {
                globalScope.HakimiViews.register('pollScheduler', api);
            }
            catch {
                globalThis.noteFallback?.('poll-scheduler:fallback:initHakimiPollScheduler.register');
            }
        }
    }
}
