// Cap optional management work before it can allocate IPC waiters. Decision
// hooks, user commands and reload/configuration are never shed by this pool.
export function createPluginWorkQuota({ perPlugin = 8, total = 32 } = {}) {
    const active = new Map();
    let running = 0, rejected = 0, peak = 0;
    async function run(id, perform) {
        const count = active.get(id) || 0;
        if (count >= perPlugin || running >= total) {
            rejected++;
            throw Object.assign(new Error('插件管理任务已满，请稍后重试'), { code: 'EPLUGIN_BUSY' });
        }
        active.set(id, count + 1);
        peak = Math.max(peak, ++running);
        try {
            return await perform();
        }
        finally {
            running--;
            const left = active.get(id) - 1;
            if (left)
                active.set(id, left);
            else
                active.delete(id);
        }
    }
    return { run, snapshot: () => ({ perPlugin, total, running, peak, rejected, plugins: active.size }) };
}
