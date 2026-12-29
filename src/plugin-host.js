import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPluginRuntime } from './v5/plugin-transport.js';
export { OFFICIAL_HOST_DOWNLOAD_ASSETS, downloadOfficialAssetOnHost } from './v5/plugin-assets.js';
/**
 * 无密钥独立子进程插件沙箱宿主 (src/plugin-host.js)
 *
 * 设计目标（对标 `qq-bot-hakimi` `plugin_host.py`）：
 * 1. 环境变量净室隔离 (`stripSensitiveEnv`)：剥离所有包含 TOKEN / SECRET / KEY / PASSWORD / COOKIE /
 *    SESSDATA / BILI_JCT / CSRF / CREDENTIAL 等敏感凭据的环境变量，防止第三方社区扩展脚本窃取密钥；
 * 2. 独立进程故障与超时熔断：在受限子进程内动态加载 `.mjs` / `.js` 扩展，单次命令/钩子/动作超时自动强杀并拉起新沙箱，
 *    绝不拖垮或阻塞 `bridge.js` 主事件循环；
 * 3. 全量协议兼容：同时兼容数组式 `commands: [{ trigger, handler }]` 与映射式 `commands: { '/cmd': fn }`、
 *    可视化配置项 (`settings` / `defaultConfig`)、调试动作 (`actions`)、`onConfigChange` 与停用预跳过；
 * 4. 空闲零句柄阻塞：无活动扩展文件时不常驻子进程；空闲期自动 `unref` 子进程与 stdio 管道，不阻塞宿主优雅退出。
 */
const SENSITIVE_ENV_KEY_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL|COOKIE|SESSDATA|BILI_JCT|CSRF|AUTH|BEARER|SESSION_KEY)/i;
const SAFE_ENV_ALLOWLIST = new Set([
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'NODE_ENV',
    'ELECTRON_RUN_AS_NODE',
]);
/**
 * 构建剥离全部密钥与宿主敏感路径后的最小化净室环境变量。
 */
export function stripSensitiveEnv(rawEnv = process.env, { sandboxHomeDir = '' } = {}) {
    const clean = Object.create(null);
    const src = rawEnv && typeof rawEnv === 'object' ? rawEnv : {};
    for (const [k, v] of Object.entries(src)) {
        if (typeof v !== 'string')
            continue;
        if (SENSITIVE_ENV_KEY_RE.test(k))
            continue;
        if (SAFE_ENV_ALLOWLIST.has(k) || SAFE_ENV_ALLOWLIST.has(k.toUpperCase())) {
            clean[k] = v;
        }
    }
    clean.QQ_CAT_PLUGIN_SANDBOX = '1';
    if (sandboxHomeDir) {
        const abs = path.resolve(String(sandboxHomeDir));
        try {
            fs.mkdirSync(abs, { recursive: true });
        }
        catch (cause) {
            fallbackChannel.publish('plugin-host:write:stripSensitiveEnv.mkdirSync', cause);
        }
        clean.HOME = abs;
        clean.USERPROFILE = abs;
        // Windows Python Install Manager resolves managed installs under this profile.
        // Never pass through the desktop user's roaming or local application paths.
        if (process.platform === 'win32') {
            clean.LOCALAPPDATA = path.join(abs, 'AppData', 'Local');
            clean.APPDATA = path.join(abs, 'AppData', 'Roaming');
        }
    }
    return clean;
}
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', '.hakimi-cache', '.hakimi-downloads', '.trash']);
const MARKET_SOURCE_FILE = '.hakimi-source.json';
function readHostJsonSafe(filePath) {
    try {
        if (!fs.existsSync(filePath))
            return null;
        const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    catch {
        return null;
    }
}
export function listCandidateExtensionFiles(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath))
        return [];
    try {
        return fs
            .readdirSync(dirPath, { withFileTypes: true })
            .filter((e) => {
            const fn = e.name;
            if (fn.startsWith('_') || fn.startsWith('.'))
                return false;
            if (e.isFile()) {
                if (/\.example\./i.test(fn))
                    return false;
                return /\.(?:mjs|js)$/i.test(fn);
            }
            if (e.isDirectory()) {
                if (SKIP_DIR_NAMES.has(fn))
                    return false;
                const dirFull = path.join(dirPath, fn);
                const manifest = readHostJsonSafe(path.join(dirFull, 'extension.json'));
                const entryName = String(manifest?.entry || 'index.mjs').trim();
                const resolvedEntry = entryName && !entryName.includes('\0') ? path.resolve(dirFull, entryName) : '';
                const relEntry = resolvedEntry ? path.relative(dirFull, resolvedEntry) : '';
                const entrySafe = Boolean(relEntry && !relEntry.startsWith('..') && !path.isAbsolute(relEntry));
                return ((entrySafe && fs.existsSync(resolvedEntry)) ||
                    fs.existsSync(path.join(dirFull, 'index.mjs')) ||
                    fs.existsSync(path.join(dirFull, 'index.js')));
            }
            return false;
        })
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((e) => ({ name: e.name, isDirectory: e.isDirectory() }));
    }
    catch {
        return [];
    }
}
// 两种运行模式共享预算。过期后原 Promise 可能仍在执行，结束前禁止重入。
export { runObservation } from './plugin-host-worker.mjs';
export const PLUGIN_HOST_WORKER_PATH = fileURLToPath(new URL('./plugin-host-worker.mjs', import.meta.url));
export const PLUGIN_HOST_SPAWN_ARGS = Object.freeze([PLUGIN_HOST_WORKER_PATH]);
/**
 * 构建 Node 22+ 原生权限模型 (--permission) 沙箱启动参数，将插件子进程物理锁死在声明目录边界内。
 */
export function buildSandboxPermissionArgs({ workerPath = PLUGIN_HOST_WORKER_PATH, extensionsDir = '', sandboxHomeDir = '', extraReadDirs = [], extraWriteDirs = [], allowChildProcess = false, allowWorker = false, } = {}) {
    const workerDir = path.dirname(path.resolve(String(workerPath || PLUGIN_HOST_WORKER_PATH)));
    const readSet = new Set([workerDir]);
    const writeSet = new Set();
    if (extensionsDir)
        readSet.add(path.resolve(String(extensionsDir)));
    if (sandboxHomeDir) {
        const sb = path.resolve(String(sandboxHomeDir));
        readSet.add(sb);
        writeSet.add(sb);
    }
    for (const d of Array.isArray(extraReadDirs) ? extraReadDirs : []) {
        if (d)
            readSet.add(path.resolve(String(d)));
    }
    for (const d of Array.isArray(extraWriteDirs) ? extraWriteDirs : []) {
        if (d)
            writeSet.add(path.resolve(String(d)));
    }
    const args = ['--permission'];
    for (const r of readSet)
        args.push(`--allow-fs-read=${r}`);
    for (const w of writeSet)
        args.push(`--allow-fs-write=${w}`);
    if (allowChildProcess)
        args.push('--allow-child-process');
    if (allowWorker)
        args.push('--allow-worker');
    args.push(path.resolve(String(workerPath || PLUGIN_HOST_WORKER_PATH)));
    return args;
}
function createReload(targetDir, { host, killChild, dispatch }) {
    async function reload({ disabledIds = [], candidates } = {}) {
        if (host.closed)
            return [];
        host.loadPlan = null;
        host.restoring = null;
        host.retryAt = 0;
        await killChild('hot reload');
        if (host.closed)
            return [];
        const entries = candidates ?? listCandidateExtensionFiles(targetDir);
        if (entries.length === 0) {
            host.samples.clear();
            host.cachedManifests = [];
            return [];
        }
        const disabledSet = new Set(Array.isArray(disabledIds) ? disabledIds.map((x) => String(x || '').trim()) : []);
        const hasLoadable = entries.some((e) => {
            if (e.isDirectory) {
                const manifest = readHostJsonSafe(path.join(targetDir, e.name, 'extension.json'));
                const eid = String(manifest?.id || e.name).trim();
                return !disabledSet.has(eid) && !disabledSet.has(e.name);
            }
            return !disabledSet.has(e.name.replace(/\.(?:mjs|js)$/i, ''));
        });
        if (!hasLoadable) {
            host.samples.clear();
            host.cachedManifests = entries.map((e) => {
                if (e.isDirectory) {
                    const dirFull = path.join(targetDir, e.name);
                    const manifest = readHostJsonSafe(path.join(dirFull, 'extension.json'));
                    const marketSource = readHostJsonSafe(path.join(dirFull, MARKET_SOURCE_FILE));
                    const eid = String(manifest?.id || e.name).trim();
                    const entryName = String(manifest?.entry || 'index.mjs').trim();
                    return {
                        id: eid,
                        name: String(manifest?.name || eid).trim(),
                        version: String(manifest?.version || '-').trim(),
                        description: '已停用（未加载）',
                        author: String(manifest?.author || '').trim(),
                        license: String(manifest?.license || '').trim(),
                        homepage: String(manifest?.homepage || '').trim(),
                        api: Number(manifest?.api ?? 1) || 1,
                        module: String(manifest?.module || '').trim(),
                        capsuleId: String(manifest?.capsuleId || '')
                            .trim()
                            .slice(0, 64),
                        capsuleLabel: String(manifest?.capsuleLabel || '')
                            .trim()
                            .slice(0, 40),
                        tags: Array.isArray(manifest?.tags) ? manifest.tags : [],
                        capabilities: Array.isArray(manifest?.capabilities) ? manifest.capabilities : [],
                        source: marketSource ? 'market' : 'local',
                        marketSource: marketSource || null,
                        isDirectory: true,
                        dirPath: dirFull,
                        fileName: path.join(e.name, entryName),
                        filePath: path.join(dirFull, entryName),
                        commands: [],
                        commandTriggers: [],
                        hooks: [],
                        settings: [],
                        defaultConfig: {},
                        actions: [],
                        hasSetupGuide: false,
                        hasOnConfigChange: false,
                        skippedDisabled: true,
                        loadFailed: false,
                    };
                }
                const stem = e.name.replace(/\.(?:mjs|js)$/i, '');
                return {
                    id: stem,
                    name: stem,
                    version: '-',
                    description: '已停用（未加载）',
                    author: '',
                    license: '',
                    homepage: '',
                    api: 1,
                    module: '',
                    capsuleId: '',
                    capsuleLabel: '',
                    tags: [],
                    capabilities: [],
                    source: 'local',
                    marketSource: null,
                    isDirectory: false,
                    fileName: e.name,
                    filePath: path.join(targetDir, e.name),
                    commands: [],
                    commandTriggers: [],
                    hooks: [],
                    settings: [],
                    defaultConfig: {},
                    actions: [],
                    hasSetupGuide: false,
                    hasOnConfigChange: false,
                    skippedDisabled: true,
                    loadFailed: false,
                };
            });
            return host.cachedManifests;
        }
        const plan = {
            extensionsDir: targetDir,
            disabledIds: [...disabledSet],
            allowedNames: entries.map((e) => e.name),
        };
        host.cachedManifests = await dispatch('load', plan);
        host.loadPlan = plan;
        const ids = new Set(host.cachedManifests.map((m) => m.id));
        for (const id of host.samples.keys())
            if (!ids.has(id))
                host.samples.delete(id);
        return host.cachedManifests;
    }
    return reload;
}
function createWatch(targetDir, log, { host, killChild }, reload) {
    let watcher = null;
    let reloadTimer = null;
    async function init(opts = {}) {
        return reload(opts);
    }
    function startWatch({ debounceMs = 250 } = {}) {
        if (watcher || !targetDir || !fs.existsSync(targetDir))
            return;
        try {
            watcher = fs.watch(targetDir, (_eventType, filename) => {
                const fn = String(filename || '');
                if (fn && (fn.startsWith('_') || fn.startsWith('.')))
                    return;
                if (reloadTimer)
                    clearTimeout(reloadTimer);
                reloadTimer = setTimeout(() => {
                    reloadTimer = null;
                    void reload().catch((err) => log(`[plugin-host] 热重载失败: ${err?.message ?? err}`));
                }, debounceMs);
                reloadTimer.unref?.();
            });
            watcher.on?.('error', () => {
                stopWatch();
            });
            watcher.unref?.();
        }
        catch (cause) {
            fallbackChannel.publish('plugin-host:cleanup:startWatch.unref', cause);
        }
    }
    function stopWatch() {
        if (reloadTimer) {
            clearTimeout(reloadTimer);
            reloadTimer = null;
        }
        if (watcher) {
            try {
                watcher.close();
            }
            catch (cause) {
                fallbackChannel.publish('plugin-host:cleanup:stopWatch.close', cause);
            }
            watcher = null;
        }
    }
    function close() {
        host.closed = true;
        stopWatch();
        return killChild('plugin host closed');
    }
    return { startWatch, stopWatch, init, close };
}
export function createSandboxedPluginHost({ extensionsDir = '', sandboxHomeDir = '', callTimeoutMs = 5000, enforceFsPermission = false, allowChildProcess = false, extraReadDirs = [], extraWriteDirs = [], maxOldSpaceMiB = 512, nodeExecPath = process.execPath, baseEnv = process.env, fetchImpl = globalThis.fetch, downloadConnectTimeoutMs = 20_000, downloadChunkIdleTimeoutMs = 30_000, getGroupMemberName = null, getGroupMembers = null, log = () => { }, } = {}) {
    const targetDir = extensionsDir ? path.resolve(String(extensionsDir)) : '';
    function spawnWorker() {
        const cleanEnv = stripSensitiveEnv(baseEnv, { sandboxHomeDir });
        // 使用系统临时目录作为子进程工作目录，避免 Windows 下锁定临时 sandboxHomeDir 导致 rmSync EPERM
        const safeCwd = os.tmpdir();
        const spawnArgs = enforceFsPermission
            ? buildSandboxPermissionArgs({
                workerPath: PLUGIN_HOST_WORKER_PATH,
                extensionsDir: targetDir,
                sandboxHomeDir,
                extraReadDirs: [os.tmpdir(), ...extraReadDirs],
                extraWriteDirs: [os.tmpdir(), ...extraWriteDirs],
                allowChildProcess,
            })
            : [...PLUGIN_HOST_SPAWN_ARGS];
        // Bound V8 old space in both permission modes. Native buffers remain outside this budget.
        const budget = Number.isSafeInteger(maxOldSpaceMiB) ? Math.max(64, Math.min(4096, maxOldSpaceMiB)) : 512;
        spawnArgs.unshift('--max-old-space-size=' + budget);
        const proc = spawn(nodeExecPath, spawnArgs, {
            cwd: safeCwd,
            env: cleanEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return proc;
    }
    const runtime = createPluginRuntime({
        targetDir,
        spawnWorker,
        sandboxHomeDir,
        fetchImpl,
        downloadConnectTimeoutMs,
        downloadChunkIdleTimeoutMs,
        getGroupMemberName,
        getGroupMembers,
        callTimeoutMs,
        log,
    });
    const { host, diagnostics, callRpc, workQuota } = runtime;
    const reload = createReload(targetDir, runtime);
    const { startWatch, stopWatch, init, close } = createWatch(targetDir, log, runtime, reload);
    return {
        init,
        reload,
        diagnostics,
        ping: () => callRpc('ping'),
        list: () => [...host.cachedManifests],
        isChildAlive: () => Boolean(host.child && host.child.exitCode === null && !host.child.killed),
        getChildPid: () => (host.child && host.child.exitCode === null && !host.child.killed ? host.child.pid : 0),
        runCommand: (text, { ctx = {}, configs = {}, disabledIds = [], only = false, menuCatalog = null, timeoutMs = callTimeoutMs } = {}) => callRpc('runCommand', { text, ctx, configs, disabledIds, only, ...(menuCatalog ? { menuCatalog } : {}) }, timeoutMs),
        testCommand: (id, text, { ctx = {}, config = {}, menuCatalog = null, timeoutMs = callTimeoutMs } = {}) => workQuota.run(id, () => callRpc('testCommand', { id, text, ctx, config, ...(menuCatalog ? { menuCatalog } : {}) }, timeoutMs)),
        runAction: (id, actionId, { config = {}, payload = {}, timeoutMs = 10_000 } = {}) => workQuota.run(id, () => callRpc('runAction', { id, actionId, config, payload }, timeoutMs)),
        getSetupGuide: (id, { config = {}, timeoutMs = callTimeoutMs } = {}) => workQuota.run(id, () => callRpc('getSetupGuide', { id, config }, timeoutMs)),
        runConfigChange: (id, { config = {}, timeoutMs = callTimeoutMs } = {}) => callRpc('runConfigChange', { id, config }, timeoutMs),
        observeMessage: (id, ctx, config) => callRpc('observeMessage', { id, ctx, config }),
        runHook: (hookName, { ctx = {}, configs = {}, heartSnapshot = null, menuCatalog = null, disabledIds = [], only = false, timeoutMs = callTimeoutMs, perPluginTimeoutMs = 0, } = {}) => callRpc('runHook', {
            hookName,
            hostTimeoutMs: timeoutMs,
            ctx,
            configs,
            disabledIds,
            only,
            heartSnapshot,
            ...(perPluginTimeoutMs > 0 ? { perPluginTimeoutMs } : {}),
            ...(menuCatalog ? { menuCatalog } : {}),
        }, timeoutMs),
        startWatch,
        stopWatch,
        close,
        pathToFileURL,
    };
}
