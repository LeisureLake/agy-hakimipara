import { allowsBackground } from './lite-runtime-mode.js';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeExtensionModule } from '../extension-modules.js';
import { buildExtensionScaffoldFiles } from '../extension-scaffold-templates.js';
import { EXT_ID_RE, coerceSettingValue, createDirPollFallbackWatcher, isPlainObject, reloadExtensionsInProcess, reloadExtensionsSandboxed, snapshotExtensionDirEntries, withTimeout, } from '../extensions/loader-helpers.js';
import { hostForEntry } from '../plugin-hosts.js';
import { HOOK_TIMEOUT_MS, codeOf, fallbackChannel, reason, extensionTargets, mutateExtensionRoot } from './extension-common.js';
export function createReloadQueue(runtime) {
    const { log, extDir, useSandbox, sandboxHost, disabledIds, registry, subscriptions, pendingReloads, lifecycle, loadDisabledState, loadConfigStore, ensureDirAndTemplate, list, } = runtime;
    const { discardObservations } = runtime.observations;
    async function doReload(scope, warm, validate) {
        if (!warm) {
            for (const [id, rec] of registry) {
                if (!scope || hostForEntry(rec.fileName) === scope)
                    discardObservations(id);
            }
        }
        ensureDirAndTemplate();
        loadDisabledState();
        loadConfigStore();
        const prevStats = new Map();
        for (const [id, rec] of registry.entries()) {
            prevStats.set(id, {
                name: rec.name,
                version: rec.version,
                description: rec.description,
                capsuleId: rec.capsuleId || '',
                capsuleLabel: rec.capsuleLabel || '',
                settings: rec.settings,
                defaultConfig: rec.defaultConfig,
                errorCount: rec.errorCount || 0,
                lastError: rec.lastError || '',
                hitCount: rec.hitCount || 0,
            });
        }
        const nextMap = sandboxHost
            ? await reloadExtensionsSandboxed({
                sandboxHost,
                prevStats,
                scope,
                warm,
                validate,
                disabledIds,
                registry,
                log,
            })
            : await reloadExtensionsInProcess({
                extDir,
                prevStats,
                disabledIds,
                log,
            });
        if (lifecycle.closed)
            return list();
        for (const [id, rec] of registry) {
            if (nextMap.get(id) === rec)
                continue;
            discardObservations(id);
            const next = nextMap.get(id);
            if (warm && next && !next.loadFailed) {
                next.hitCount = rec.hitCount;
                next.errorCount = rec.errorCount;
                next.lastError = rec.lastError;
            }
        }
        registry.clear();
        for (const [k, v] of nextMap.entries()) {
            registry.set(k, v);
        }
        await runtime.services.refresh(registry);
        return list();
    }
    let initialized = false;
    async function reload({ changedEntry, warm = true, validate } = {}) {
        if (lifecycle.closed)
            return list();
        subscriptions.reset();
        const scope = useSandbox && initialized && changedEntry ? hostForEntry(changedEntry) : null;
        const rolling = Boolean(scope && warm);
        const run = async () => {
            if (!allowsBackground() || lifecycle.closed)
                return list();
            const result = await doReload(scope, rolling, validate);
            initialized = true;
            return result;
        };
        const job = lifecycle.reloadChain.then(run, run);
        lifecycle.reloadChain = job.catch((cause) => fallbackChannel.publish('v5.extension-management:fallback:reload', cause));
        if (!rolling)
            lifecycle.servingBarrier = lifecycle.reloadChain;
        const barrier = lifecycle.reloadChain;
        pendingReloads.set(barrier, scope);
        try {
            return await job;
        }
        finally {
            pendingReloads.delete(barrier);
        }
    }
    async function init() {
        return reload();
    }
    return { reload, init };
}
const matchesWatchEntry = (entry, rawFn) => {
    if (!entry)
        return true;
    if (!rawFn)
        return false;
    if (entry === rawFn)
        return true;
    const top = rawFn.split(/[\\/]/)[0];
    return top === entry || (top ?? '').replace(/\.(?:mjs|js)$/i, '') === entry;
};
export function createExtensionWatch(base, reload) {
    const { log, watchRetryBaseMs, lifecycle } = base;
    let watcher = null;
    let watchDesired = false;
    let watchRetryCount = 0;
    let watchRetryTimer = null;
    let reloadTimer = null;
    const pausedEntries = [];
    const watchedChanges = new Map();
    const watchCooldownUntil = new Map();
    function pauseWatch(entry = '') {
        if (entry)
            watchCooldownUntil.delete(entry);
        pausedEntries.push(entry);
        if (reloadTimer) {
            clearTimeout(reloadTimer);
            reloadTimer = null;
        }
    }
    function resumeWatch() {
        const popped = pausedEntries.pop();
        if (popped) {
            watchCooldownUntil.set(popped, Date.now() + 320);
        }
        if (!pausedEntries.length && watchedChanges.size)
            scheduleWatchReload();
    }
    function scheduleWatchReload() {
        if (reloadTimer)
            clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
            reloadTimer = null;
            const changedEntry = watchedChanges.size === 1 ? watchedChanges.values().next().value : null;
            watchedChanges.clear();
            void reload({ changedEntry }).catch((err) => log('[extensions] 自动重载失败 ' + err.message));
        }, 200);
        reloadTimer.unref?.();
    }
    function scheduleWatcherRecovery(err) {
        if (watcher) {
            try {
                watcher.close();
            }
            catch (cause) {
                fallbackChannel.publish('extensions-loader:cleanup:scheduleWatcherRecovery.close', cause);
            }
            watcher = null;
        }
        if (lifecycle.closed || !watchDesired || watchRetryTimer)
            return;
        if (watchRetryCount >= 6) {
            watchDesired = false;
            log('[extensions] 热监听连续重试达上限，已降级关闭: ' + reason(err));
            return;
        }
        watchRetryCount += 1;
        const baseMs = Math.max(20, Number(watchRetryBaseMs) || 200);
        const delayMs = Math.min(3200, baseMs * 2 ** (watchRetryCount - 1));
        log('[extensions] 热监听遇瞬时句柄异常 (' +
            (codeOf(err) || reason(err)) +
            ')，将在 ' +
            delayMs +
            'ms 后自愈重挂 (#' +
            watchRetryCount +
            ')');
        watchRetryTimer = setTimeout(() => {
            watchRetryTimer = null;
            if (lifecycle.closed || !watchDesired)
                return;
            if (attachWatcher({ isRecovery: true })) {
                watchedChanges.set('*', '');
                if (!pausedEntries.length)
                    scheduleWatchReload();
            }
        }, delayMs);
        watchRetryTimer.unref?.();
    }
    const attachWatcher = createWatcherBinding(base, {
        watchCooldownUntil,
        matchesWatchEntry,
        scheduleWatchReload,
        watchedChanges,
        pausedEntries,
        scheduleWatcherRecovery,
        get watcher() {
            return watcher;
        },
        set watcher(value) {
            watcher = value;
        },
        get watchDesired() {
            return watchDesired;
        },
        resetRetry: () => {
            watchRetryCount = 0;
        },
    });
    function startWatch() {
        if (!allowsBackground() || lifecycle.closed)
            return;
        watchDesired = true;
        if (watcher || watchRetryTimer)
            return;
        watchRetryCount = 0;
        attachWatcher({ isRecovery: false });
    }
    function stopWatch() {
        watchDesired = false;
        watchRetryCount = 0;
        if (watchRetryTimer) {
            clearTimeout(watchRetryTimer);
            watchRetryTimer = null;
        }
        watchedChanges.clear();
        if (reloadTimer) {
            clearTimeout(reloadTimer);
            reloadTimer = null;
        }
        if (watcher) {
            try {
                watcher.close();
            }
            catch (cause) {
                fallbackChannel.publish('extensions-loader:cleanup:stopWatch.close', cause);
            }
            watcher = null;
        }
    }
    return {
        startWatch,
        stopWatch,
        pauseWatch,
        resumeWatch,
        get active() {
            return Boolean(watcher);
        },
        get recovering() {
            return Boolean(watchRetryTimer);
        },
    };
}
function createWatcherBinding(base, state) {
    const { log, extDir, watchImpl, lifecycle, ensureDirAndTemplate } = base;
    const { watchCooldownUntil, matchesWatchEntry, scheduleWatchReload, watchedChanges, pausedEntries, scheduleWatcherRecovery, } = state;
    let darwinFsEventsUnavailable = false;
    const onWatchedFsEvent = (_eventType, fileName) => {
        const fn = String(fileName || '');
        if (pausedEntries.some((entry) => matchesWatchEntry(entry, fn)))
            return;
        if (fn && watchCooldownUntil.size > 0) {
            const nowMs = Date.now();
            for (const [entry, untilMs] of watchCooldownUntil) {
                if (untilMs <= nowMs)
                    watchCooldownUntil.delete(entry);
                else if (matchesWatchEntry(entry, fn))
                    return;
            }
        }
        if (fn && (fn.startsWith('_') || fn.startsWith('.') || /\.example\./i.test(fn)))
            return;
        watchedChanges.set(fn ? hostForEntry(fn) : '*', fn);
        if (!pausedEntries.length)
            scheduleWatchReload();
    };
    function attachWatcher({ isRecovery = false } = {}) {
        if (state.watcher || lifecycle.closed || !state.watchDesired)
            return Boolean(state.watcher);
        ensureDirAndTemplate();
        const canFallbackDarwinPoll = process.platform === 'darwin' && watchImpl === fs.watch;
        if (canFallbackDarwinPoll && darwinFsEventsUnavailable) {
            state.watcher = createDirPollFallbackWatcher(extDir, snapshotExtensionDirEntries(extDir), onWatchedFsEvent);
            state.resetRetry();
            return true;
        }
        const baselineSnap = canFallbackDarwinPoll ? snapshotExtensionDirEntries(extDir) : null;
        try {
            const handle = watchImpl(extDir, onWatchedFsEvent);
            state.watcher = handle;
            state.resetRetry();
            handle.on?.('error', (err) => {
                if (state.watcher !== handle)
                    return;
                if (canFallbackDarwinPoll && codeOf(err) === 'EMFILE') {
                    darwinFsEventsUnavailable = true;
                    try {
                        handle.close?.();
                    }
                    catch (cause) {
                        fallbackChannel.publish('extensions-loader:cleanup:attachWatcher.close', cause);
                    }
                    if (!lifecycle.closed && state.watchDesired) {
                        state.watcher = createDirPollFallbackWatcher(extDir, baselineSnap, onWatchedFsEvent);
                    }
                    else {
                        state.watcher = null;
                    }
                    return;
                }
                scheduleWatcherRecovery(err);
            });
            handle.unref?.();
            if (isRecovery)
                log('[extensions] ✨ 扩展目录热监听已自愈恢复');
            return true;
        }
        catch (err) {
            if (canFallbackDarwinPoll && codeOf(err) === 'EMFILE') {
                darwinFsEventsUnavailable = true;
                state.watcher = createDirPollFallbackWatcher(extDir, baselineSnap, onWatchedFsEvent);
                state.resetRetry();
                return true;
            }
            scheduleWatcherRecovery(err);
            return false;
        }
    }
    return attachWatcher;
}
export function createExtensionAdmin(runtime, reload, watch, getStats) {
    const { extDir, useSandbox, disabledIds, configsById, registry, subscriptions, saveDisabledState, } = runtime;
    const { discardObservations } = runtime.observations;
    const { pauseWatch, resumeWatch } = watch;
    function persistEnabled(clean, enabled) {
        const wasDisabled = disabledIds.has(clean);
        if (enabled)
            disabledIds.delete(clean);
        else
            disabledIds.add(clean);
        if (saveDisabledState())
            return true;
        if (wasDisabled)
            disabledIds.add(clean);
        else
            disabledIds.delete(clean);
        return false;
    }
    function purgeState(id) {
        const clean = String(id || '').trim();
        if (!clean)
            return false;
        let changed = false;
        if (configsById.has(clean)) {
            if (!commitExtensionConfig(runtime, clean))
                return false;
            changed = true;
        }
        if (disabledIds.has(clean))
            return persistEnabled(clean, true);
        return changed;
    }
    async function createScaffold({ id = '', name = '', description = '', module = 'ops', author = 'Local Developer', } = {}) {
        const cleanId = String(id || '').trim();
        if (!EXT_ID_RE.test(cleanId)) {
            return {
                ok: false,
                status: 400,
                error: '插件 ID 必须以小写字母开头，仅含小写字母、数字和短横线（2~40 字符）',
            };
        }
        const targetDir = path.join(extDir, cleanId);
        const cleanName = String(name || cleanId)
            .trim()
            .slice(0, 60) || cleanId;
        const cleanDesc = String(description || `${cleanName} 本地扩展模板`)
            .trim()
            .slice(0, 200);
        const cleanAuthor = String(author || 'Local Developer')
            .trim()
            .slice(0, 60) || 'Local Developer';
        const modNorm = normalizeExtensionModule(module);
        const { manifest, indexSource, readmeSource, mitLicense } = buildExtensionScaffoldFiles({
            cleanId,
            cleanName,
            cleanDesc,
            cleanAuthor,
            modNorm,
        });
        await fs.promises.mkdir(extDir, { recursive: true });
        const stage = await fs.promises.mkdtemp(path.join(extDir, '.scaffold-'));
        let committed = false;
        try {
            const files = {
                'extension.json': JSON.stringify(manifest, null, 2) + '\n',
                'index.mjs': indexSource,
                'README.md': readmeSource,
                LICENSE: mitLicense,
            };
            // Settle all four independent writes before publishing or removing the
            // staging directory, including when another write already failed.
            const writes = await Promise.allSettled(Object.entries(files).map(([file, text]) => fs.promises.writeFile(path.join(stage, file), text, { encoding: 'utf8', flag: 'wx' })));
            const failure = writes.find(result => result.status === 'rejected');
            if (failure)
                throw failure.reason;
            return await mutateExtensionRoot(extDir, async () => {
                const conflict = { ok: false, status: 409, error: `扩展 ${cleanId} 已存在，请更换 ID` };
                if ((await extensionTargets(extDir, cleanId)).length)
                    return conflict;
                pauseWatch(cleanId);
                try {
                    await fs.promises.rename(stage, targetDir);
                    committed = true;
                }
                catch (cause) {
                    // A concurrent process can publish between the probe and rename.
                    if ((await extensionTargets(extDir, cleanId)).length)
                        return conflict;
                    throw cause;
                }
                finally {
                    resumeWatch();
                }
                const nextList = await reload({ changedEntry: cleanId });
                return {
                    ok: true,
                    id: cleanId,
                    dir: targetDir,
                    module: modNorm.module,
                    moduleLabel: modNorm.moduleLabel,
                    extensions: nextList,
                    stats: getStats(),
                };
            });
        }
        finally {
            if (!committed)
                await fs.promises.rm(stage, { recursive: true, force: true });
        }
    }
    function setEnabled(id, enabled) {
        subscriptions.reset();
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        if (!rec)
            return { ok: false, error: '扩展不存在' };
        if (!persistEnabled(clean, enabled)) {
            return { ok: false, error: '扩展启停状态保存失败，请检查文件或权限' };
        }
        if (!enabled) {
            runtime.services.invalidate(clean);
            discardObservations(clean);
        }
        const wasEnabled = rec.enabled;
        rec.enabled = Boolean(enabled) && !rec.loadFailed;
        if ((enabled && rec.skippedDisabled) ||
            (wasEnabled !== rec.enabled && useSandbox && hostForEntry(rec.fileName) !== 'shared')) {
            void reload({ changedEntry: rec.fileName, warm: false }).catch((cause) => fallbackChannel.publish('v5.extension-management:fallback:setEnabled.reload', cause));
        }
        return { ok: true, id: clean, enabled: rec.enabled };
    }
    return { purgeState, createScaffold, setEnabled, updateConfig: createConfigUpdater(runtime) };
}
function commitExtensionConfig(runtime, id, next) {
    const { configsById, saveConfigStore } = runtime;
    const previous = configsById.get(id);
    if (next)
        configsById.set(id, next);
    else
        configsById.delete(id);
    if (saveConfigStore())
        return true;
    if (previous)
        configsById.set(id, previous);
    else
        configsById.delete(id);
    return false;
}
function createConfigUpdater(runtime) {
    const { log, useSandbox, sandboxHost, disabledIds, registry, subscriptions, waitForPlugin, getConfig, getSecretConfiguredMap, } = runtime;
    async function updateConfig(id, patch = {}, { clearSecrets = [], replaceAll = false } = {}) {
        subscriptions.reset();
        await waitForPlugin(id);
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        if (!rec)
            return { ok: false, status: 404, error: '扩展不存在' };
        if (!isPlainObject(patch))
            return { ok: false, status: 400, error: 'config 必须是 JSON 对象' };
        const prevFull = getConfig(clean, { maskSecrets: false });
        let nextFull = replaceAll ? {} : { ...prevFull };
        if (Array.isArray(rec.settings) && rec.settings.length > 0) {
            const clearSet = new Set(Array.isArray(clearSecrets) ? clearSecrets.map((x) => String(x || '').trim()) : []);
            for (const s of rec.settings) {
                const hasVal = Object.hasOwn(patch, s.key);
                if (s.secret) {
                    if (clearSet.has(s.key)) {
                        nextFull[s.key] = '';
                        continue;
                    }
                    const value = hasVal ? String(patch[s.key] ?? '').trim() : '';
                    nextFull[s.key] = value ? value.slice(0, 4000) : prevFull[s.key] ?? '';
                }
                else {
                    nextFull[s.key] = coerceSettingValue(s, hasVal ? patch[s.key] : undefined, prevFull[s.key]);
                }
            }
        }
        else {
            nextFull = { ...nextFull, ...patch };
        }
        if (!commitExtensionConfig(runtime, clean, nextFull)) {
            return { ok: false, status: 500, error: '扩展配置保存失败，请检查文件或权限' };
        }
        let hookError = '';
        if (sandboxHost && rec.hasOnConfigChange && !disabledIds.has(clean) && !rec.loadFailed) {
            try {
                const res = await sandboxHost.runConfigChange(clean, {
                    config: { ...nextFull },
                    timeoutMs: HOOK_TIMEOUT_MS,
                });
                if (res && res.ok === false) {
                    hookError = String(res.error || 'onConfigChange failed').slice(0, 200);
                    rec.errorCount = (rec.errorCount || 0) + 1;
                    rec.lastError = hookError;
                    log(`[extensions] 扩展 ${clean} onConfigChange 异常: ${hookError}`);
                }
            }
            catch (err) {
                hookError = String(reason(err)).slice(0, 200);
                rec.errorCount = (rec.errorCount || 0) + 1;
                rec.lastError = hookError;
                log(`[extensions] 扩展 ${clean} onConfigChange 沙箱异常: ${hookError}`);
            }
        }
        else if (!useSandbox && typeof rec.onConfigChange === 'function') {
            try {
                await withTimeout(rec.onConfigChange({ config: { ...nextFull }, log }), HOOK_TIMEOUT_MS, `ext:${clean}:onConfigChange`);
            }
            catch (err) {
                hookError = String(reason(err)).slice(0, 200);
                rec.errorCount = (rec.errorCount || 0) + 1;
                rec.lastError = hookError;
                log(`[extensions] 扩展 ${clean} onConfigChange 异常: ${hookError}`);
            }
        }
        return {
            ok: true,
            id: clean,
            config: getConfig(clean, { maskSecrets: true }),
            secretConfigured: getSecretConfiguredMap(clean),
            ...(hookError ? { hookError } : {}),
        };
    }
    return updateConfig;
}
