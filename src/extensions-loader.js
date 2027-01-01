import { createPluginModel } from './v5/plugin-model.js';
import { createPluginServices } from './v5/plugin-services.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EXAMPLE_EXTENSION_SOURCE } from './extension-scaffold-templates.js';
import { MARKET_SOURCE_FILE, formatExtensionRegistryEntry, isPlainObject, } from './extensions/loader-helpers.js';
import { buildMenuCatalogFromRegistry, hasMatchingMenuConsumerInRegistry, } from './extensions/menu-metadata.js';
import { createReplySubscriptions } from './extensions/reply-subscriptions.js';
import { createPluginHosts, hostForEntry } from './plugin-hosts.js';
import { syncQuotaSenseSnapshots as defaultSyncQuotaSenseSnapshots } from './quota-sense-sync.js';
export { MARKET_SOURCE_FILE };
import { createExecution, createExtensionActions, createObservations } from './v5/extension-execution.js';
import { createExtensionAdmin, createExtensionWatch, createReloadQueue } from './v5/extension-management.js';
const controls = new WeakMap();
export function extensionHostControls(manager) {
    const control = controls.get(manager);
    if (!control)
        throw Error('扩展宿主未初始化或已关闭');
    return control;
}
export function createExtensionManager(options = {}) {
    const base = createExtensionBase(options);
    const { extDir, stateDir, registry, disabledIds, useSandbox, sandboxHost, list, getMenuCatalog, getConfig, lifecycle, } = base;
    const observations = createObservations(base);
    const { observers, discardObservations, chatDiagnostics } = observations;
    const subscriptions = createReplySubscriptions({
        registry,
        disabledIds,
        dispatch: (...args) => execution.dispatchHook(...args),
    });
    const runtime = { ...base, subscriptions, observations };
    const { init, reload } = createReloadQueue(runtime);
    const watch = createExtensionWatch(base, reload);
    const { pauseWatch, resumeWatch, startWatch, stopWatch } = watch;
    const { setEnabled, updateConfig, purgeState, createScaffold } = createExtensionAdmin(runtime, reload, watch, getStats);
    const { maybeSyncQuotaSense, runAction, getSetupGuide, testCommand } = createExtensionActions(base);
    const execution = createExecution(runtime, maybeSyncQuotaSense);
    const { runCommand, observeIncomingMessage, runHook, hasActiveHook } = execution;
    function close() {
        subscriptions.reset();
        lifecycle.closed = true;
        base.services.close();
        controls.delete(manager);
        registry.clear();
        for (const id of observers.keys())
            discardObservations(id);
        stopWatch();
        return sandboxHost ? Promise.resolve(sandboxHost.close()) : Promise.resolve();
    }
    function getStats() {
        const items = list();
        return {
            extensionsDir: extDir,
            total: items.length,
            enabledCount: items.filter((x) => x.enabled).length,
            errorTotal: items.reduce((acc, x) => acc + (Number(x.errorCount) || 0), 0),
            sandboxed: useSandbox,
            watchActive: watch.active,
            watchRecovering: watch.recovering,
            sandboxPid: sandboxHost?.getChildPid?.() || 0,
            diagnostics: sandboxHost?.diagnostics() ?? null,
            hookDiagnostics: items
                .filter((item) => item.hookHealth || item.tickHealth)
                .map(({ id, hookHealth, tickHealth }) => ({ id, hookHealth, tickHealth })),
            chatDiagnostics: chatDiagnostics(),
        };
    }
    const manager = {
        extensionsDir: extDir,
        stateDir: stateDir ? path.resolve(stateDir) : '',
        getExtensionsDir: () => extDir,
        getStateDir: () => (stateDir ? path.resolve(stateDir) : ''),
        interruptReplyDelivery: subscriptions.reset,
        init,
        reload,
        syncQuotaSense: (opts = {}) => maybeSyncQuotaSense(opts),
        pauseWatch,
        resumeWatch,
        startWatch,
        stopWatch,
        close,
        list,
        getMenuCatalog,
        setEnabled,
        getConfig,
        updateConfig,
        purgeState,
        createScaffold,
        runAction,
        getSetupGuide,
        testCommand,
        runCommand,
        observeIncomingMessage,
        runHook,
        prewarmWakeQuota: () => maybeSyncQuotaSense({ force: false, maxAgeMs: 90_000 }),
        canRunTick(id) {
            const rec = registry.get(id);
            return !!(rec && !rec.loadFailed && !disabledIds.has(id) && rec.hooks?.onTick);
        },
        async hasHook(name, { tickAllowlist = [] } = {}) {
            await lifecycle.servingBarrier;
            return hasActiveHook(name, name === 'onTick' ? new Set(tickAllowlist) : null);
        },
        getStats,
    };
    base.services.bindPolicies(manager, runAction, base.configsById);
    controls.set(manager, {
        repeatRules: () => base.services.repeatRules(base.configsById),
        setHostAccess: base.services.setHostAccess,
        bindPluginAccounting(...args) { base.services.bindModel(createPluginModel(...args)); },
    });
    return manager;
}
function createExtensionBase({ extensionsDir = '', stateDir = '', sandboxHomeDir = '', sandbox = true, baseEnv = process.env, watchImpl = fs.watch, watchRetryBaseMs = 200, quotaSyncFn = defaultSyncQuotaSenseSnapshots, getCfg = null, getGroupMemberName = null, getGroupMembers = null, sendGroupImage = null, getIdentityLinks = null, getPublicContacts = null, log = () => { }, } = {}) {
    const extDir = path.resolve(extensionsDir || path.join(stateDir || process.cwd(), 'extensions'));
    const stateFile = stateDir ? path.join(path.resolve(stateDir), 'extensions-state.json') : '';
    const configFile = stateDir ? path.join(path.resolve(stateDir), 'extensions-config.json') : '';
    const resolvedSandboxHome = sandboxHomeDir
        ? path.resolve(String(sandboxHomeDir))
        : stateDir
            ? path.join(path.resolve(stateDir), 'plugin-sandbox-home')
            : path.join(os.tmpdir(), 'qq-cat-plugin-sandbox');
    const useSandbox = sandbox !== false;
    const groupReaders = { getGroupMemberName, getGroupMembers, getIdentityLinks, getPublicContacts };
    const sandboxHost = useSandbox
        ? createPluginHosts({
            extensionsDir: extDir,
            sandboxHomeDir: resolvedSandboxHome,
            callTimeoutMs: HOOK_TIMEOUT_MS,
            baseEnv,
            getGroupMemberName,
            getGroupMembers,
            sendGroupImage,
            log,
        })
        : null;
    const disabledIds = new Set();
    const configsById = new Map(); // id -> plain config object
    const registry = new Map(); // id -> record
    const pendingReloads = new Map();
    function waitForPlugin(id) {
        const rec = registry.get(String(id || '').trim());
        if (!rec || !useSandbox || !pendingReloads.size)
            return lifecycle.reloadChain;
        const scope = hostForEntry(rec.fileName);
        let barrier;
        for (const [job, affected] of pendingReloads) {
            if (!affected || affected === scope)
                barrier = job;
        }
        return barrier;
    }
    const initial = Promise.resolve(undefined);
    const lifecycle = { reloadChain: initial, servingBarrier: initial, closed: false };
    const storage = createExtensionStorage({
        stateFile,
        disabledIds,
        log,
        configFile,
        configsById,
        registry,
        extDir,
    });
    const { getConfig, getSecretConfiguredMap } = storage;
    const services = createPluginServices(stateDir, rec => !lifecycle.closed && registry.get(rec.id) === rec && !disabledIds.has(rec.id));
    const list = () => [...registry.values()].map((r) => ({ ...formatExtensionRegistryEntry(r, { disabledIds, useSandbox, getConfig, getSecretConfiguredMap }), ...services.describe(r.id) }));
    const getMenuCatalog = () => buildMenuCatalogFromRegistry(registry, disabledIds, typeof getCfg === 'function' ? getCfg() : null);
    const hasMatchingMenuConsumer = (field, name, selected = null) => hasMatchingMenuConsumerInRegistry(registry, disabledIds, field, name, selected);
    return {
        ...storage,
        services,
        list,
        getMenuCatalog,
        hasMatchingMenuConsumer,
        waitForPlugin,
        lifecycle,
        extDir,
        stateDir,
        useSandbox,
        registry,
        disabledIds,
        configsById,
        log,
        sandboxHost,
        groupReaders,
        resolvedSandboxHome,
        pendingReloads,
        getCfg,
        quotaSyncFn,
        watchImpl,
        watchRetryBaseMs,
    };
}
function createExtensionStorage({ stateFile, disabledIds, log, configFile, configsById, registry, extDir, }) {
    let stateWritable = true, configWritable = true;
    function loadDisabledState() {
        if (!stateFile)
            return;
        try {
            const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''));
            if (!Array.isArray(raw?.disabled))
                throw Error('无效的扩展启停记录');
            disabledIds.clear();
            for (const id of raw.disabled) {
                const clean = String(id || '').trim();
                if (clean)
                    disabledIds.add(clean);
            }
            stateWritable = true;
        }
        catch (cause) {
            stateWritable = cause.code === 'ENOENT';
            if (stateWritable)
                disabledIds.clear();
            else
                fallbackChannel.publish('extensions-loader:lookup:loadDisabledState.parse', cause);
        }
    }
    function loadConfigStore() {
        if (!configFile)
            return;
        try {
            const raw = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
            if (!isPlainObject(raw?.configs))
                throw Error('无效的扩展配置');
            const entries = Object.entries(raw.configs);
            if (entries.some(([, cfg]) => !isPlainObject(cfg)))
                throw Error('无效的扩展配置项');
            configsById.clear();
            for (const [id, cfg] of entries) {
                if (id.trim())
                    configsById.set(id.trim(), { ...cfg });
            }
            configWritable = true;
        }
        catch (err) {
            configWritable = err.code === 'ENOENT';
            if (configWritable)
                configsById.clear();
            else
                log(`[extensions] 读取扩展配置失败: ${reason(err)}`);
        }
    }
    function saveDisabledState() {
        return stateWritable && saveConfigStore(stateFile, { disabled: [...disabledIds].sort() });
    }
    // Both extension configuration files use the same atomic commit and cleanup.
    function saveConfigStore(file = configFile, data = { configs: Object.fromEntries(configsById) }) {
        if (file === configFile && !configWritable)
            return false;
        if (!file)
            return true;
        const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(tmp, `${JSON.stringify({ updatedAt: Date.now(), ...data }, null, 2)}\n`, {
                encoding: 'utf8', mode: 0o600,
            });
            fs.renameSync(tmp, file);
            return true;
        }
        catch (err) {
            log(`[extensions] 保存扩展数据失败: ${reason(err)}`);
            return false;
        }
        finally {
            try {
                if (fs.existsSync(tmp))
                    fs.unlinkSync(tmp);
            }
            catch (cause) {
                fallbackChannel.publish('extensions-loader:cleanup:saveConfigStore.unlinkSync', cause);
            }
        }
    }
    function ensureDirAndTemplate() {
        fs.mkdirSync(extDir, { recursive: true });
        const tplPath = path.join(extDir, '_example-ping.example.mjs');
        if (!fs.existsSync(tplPath)) {
            try {
                fs.writeFileSync(tplPath, EXAMPLE_EXTENSION_SOURCE, 'utf8');
            }
            catch (cause) {
                fallbackChannel.publish('extensions-loader:write:ensureDirAndTemplate.writeFileSync', cause);
            }
        }
    }
    return {
        loadDisabledState,
        saveDisabledState,
        loadConfigStore,
        saveConfigStore,
        ...createConfigReaders(registry, configsById, disabledIds),
        ensureDirAndTemplate,
    };
}
import { HOOK_TIMEOUT_MS, fallbackChannel, reason } from './v5/extension-common.js';
function createConfigReaders(registry, configsById, disabledIds) {
    function getConfig(id, { maskSecrets = false } = {}) {
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        const persisted = configsById.get(clean) || {};
        const merged = { ...(rec?.defaultConfig || {}) };
        if (Array.isArray(rec?.settings)) {
            for (const s of rec.settings) {
                if (merged[s.key] === undefined)
                    merged[s.key] = s.default;
            }
        }
        for (const [k, v] of Object.entries(persisted)) {
            merged[k] = v;
        }
        if (!maskSecrets)
            return merged;
        const secretSet = new Set((rec?.settings || []).filter((s) => s.secret).map((s) => s.key));
        const out = {};
        for (const [k, v] of Object.entries(merged)) {
            out[k] = secretSet.has(k) ? '' : v;
        }
        return out;
    }
    function getMatchingConfigs(field, name, selected = null) {
        const out = Object.create(null);
        for (const [id, rec] of registry) {
            if (rec.loadFailed || disabledIds.has(id) || !rec[field]?.[name] || (selected && !selected.has(id)))
                continue;
            out[id] = getConfig(id, { maskSecrets: false });
        }
        return out;
    }
    function getSecretConfiguredMap(id) {
        const clean = String(id || '').trim();
        const rec = registry.get(clean);
        const full = getConfig(clean, { maskSecrets: false });
        const map = {};
        for (const s of rec?.settings || []) {
            if (s.secret) {
                map[s.key] = Boolean(String(full[s.key] ?? '').trim());
            }
        }
        return map;
    }
    return { getConfig, getMatchingConfigs, getSecretConfiguredMap };
}
