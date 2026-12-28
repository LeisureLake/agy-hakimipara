function codeOf(error) {
    return error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
}
/**
 * 运行时数据目录与隔离沙箱初始化模块
 *
 * 设计目标：
 * 1. 当作为 Antigravity 客户端插件（Sidecar）运行时，配置、会话状态、角色卡与隔离工作区统一存放在
 *    ~/.gemini/agy-hakimipara/ 下，与插件源码仓库彻底分离：
 *    - 升级/重装插件不会丢失用户的白名单、Token、黑话词库与猫猫记忆；
 *    - 插件源码仓库内永远不产生 config.json 或 state/，从根源杜绝个人隐私与 API 泄露。
 * 2. 支持通过环境变量 QQ_CAT_DATA_DIR 覆盖数据目录（方便多开或单元测试沙箱隔离）。
 */
import { channel } from 'node:diagnostics_channel';
// The lightweight OneBot host can be deployed without bridge telemetry.
const runtimeEvents = channel('hakimi.fallback');
export const fallbackChannel = {
    publish(label, cause) {
        const category = cause instanceof SyntaxError ? 'parse' : cause instanceof TypeError ? 'type' : 'failed';
        runtimeEvents.publish(label + '.' + category);
    },
};
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 插件/代码包根目录（只读模板、静态控制台页面、MCP 脚本与内置贴纸所在位置） */
export const CODE_ROOT = path.resolve(__dirname, '..');
// 历代原厂预设（统一 BOM/换行后计算），避免把手改过的文件当成默认模板，同时允许未手改的旧版模板自动升级。
const LEGACY_STOCK_AGENTS_SHA256_SET = new Set([
    'cd3ac4a9039b4b08c296ef3d3560fbc956acd5b9c63d31a22b1d03eea0ac02a6',
    '7f643b1cc651f21fd747c881f0591e229ffe67fd046ba84cd3e4f5772845b4e4',
    '803990863a38209ad5f6f5087eacc6a88b71be8d388035cc8f15177e7ed00c8c',
    '497d25f60be9e1de22882ac57c641c58ba30f4cd36ba13905a345229a65bee73',
]);
function isLegacyStockAgentsPrompt(text) {
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    return LEGACY_STOCK_AGENTS_SHA256_SET.has(createHash('sha256').update(normalized).digest('hex'));
}
/** 读取用户自定义的跨盘数据目录指针（~/.gemini/agy-hakimipara-datadir.json） */
export function readDataDirRedirect(homeDir = os.homedir()) {
    const pointerFile = path.join(homeDir, '.gemini', 'agy-hakimipara-datadir.json');
    try {
        if (!fs.existsSync(pointerFile))
            return '';
        const raw = JSON.parse(fs.readFileSync(pointerFile, 'utf8').replace(/^\uFEFF/, ''));
        const target = String(raw?.dataDir || '').trim();
        return target ? path.resolve(target) : '';
    }
    catch {
        return '';
    }
}
/** 解析可写运行时数据目录 */
export function resolveDataDir(explicitDir = '') {
    const fromArg = String(explicitDir || '').trim();
    if (fromArg)
        return path.resolve(fromArg);
    const redirected = readDataDirRedirect();
    const defaultHomeDataDir = path.join(os.homedir(), '.gemini', 'agy-hakimipara');
    const fromEnv = String(process.env.QQ_CAT_DATA_DIR || '').trim();
    if (fromEnv) {
        const resolvedEnv = path.resolve(fromEnv);
        // 若由尚未重启的常驻 Sidecar 传入了默认路径，而用户已配置跨盘重定向，则优先采用重定向目录
        if (!(redirected &&
            process.env.QQ_CAT_SIDECAR_MODE === '1' &&
            resolvedEnv.toLowerCase() === defaultHomeDataDir.toLowerCase())) {
            return resolvedEnv;
        }
    }
    if (redirected)
        return redirected;
    // 若当前代码目录位于 ~/.gemini/config/plugins/ 下，或由 Antigravity Sidecar 拉起，默认使用 ~/.gemini/agy-hakimipara
    const normalizedRoot = CODE_ROOT.replace(/\\/g, '/').toLowerCase();
    const isPluginInstall = normalizedRoot.includes('/.gemini/config/plugins/') ||
        Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ||
            process.env.ANTIGRAVITY_SIDECAR_PORT ||
            process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR);
    if (isPluginInstall) {
        return path.join(os.homedir(), '.gemini', 'agy-hakimipara');
    }
    // 在源码仓库直跑 node src/bridge.js 且仓库已有 config.json 时兼容本地目录；否则同样使用 ~/.gemini/agy-hakimipara
    if (fs.existsSync(path.join(CODE_ROOT, 'config.json'))) {
        return CODE_ROOT;
    }
    return path.join(os.homedir(), '.gemini', 'agy-hakimipara');
}
/**
 * 解析适合后台无界面子进程（如 MCP stdio 服务、Sidecar 守护桥接等）使用的 Node 运行时与环境变量。
 *
 * 背景（Windows / 桌面端抢焦点问题）：
 * 当本模块在 Antigravity / Electron 桌面宿主内被调用时，`process.execPath` 指向 `Antigravity.exe`（或 `Electron.exe`）。
 * 若直接把 `Antigravity.exe` 写入 `mcp_config.json` 的 `command` 且未附带 `ELECTRON_RUN_AS_NODE=1`，
 * `agy.exe` 拉起 3 个 MCP 服务时会连续启动 3 个完整 Electron GUI 实例，触发主进程 `second-instance`
 * （`win.restore(); win.show(); win.focus(); app.focus({ steal: true })`），导致最小化的主窗口反复跳到最前方。
 *
 * 策略：
 * 1. 若当前 `execPath` 本身就是独立 `node` / `node.exe`（且无 `versions.electron`），直接复用 `execPath`；
 * 2. 若处于 Electron / Antigravity 宿主下，优先从 `PATH` 及常见系统安装目录查找独立 `node` / `node.exe`，从根源彻底脱离桌面主程序；
 * 3. 若用户机器未安装独立 Node.js，则回退使用宿主 `execPath` 并强制注入 `ELECTRON_RUN_AS_NODE: "1"`，确保以纯无头 Node 模式运行而不唤起 GUI。
 */
const _validatedNodeBinaryCache = new Map();
function isNodeVersionStringCompatible(verStr) {
    const parts = String(verStr || '')
        .trim()
        .replace(/^v/i, '')
        .split('.')
        .map(Number);
    const maj = parts[0] || 0;
    const min = parts[1] || 0;
    return maj > 22 || (maj === 22 && min >= 13);
}
function defaultProbeNodeSqliteCapable(candidatePath, statObj) {
    const sig = `${candidatePath}|${Number(statObj?.mtimeMs) || 0}|${Number(statObj?.size) || 0}`;
    if (_validatedNodeBinaryCache.has(sig)) {
        return _validatedNodeBinaryCache.get(sig);
    }
    let ok = false;
    try {
        execFileSync(candidatePath, [
            '-e',
            'const [maj,min]=process.versions.node.split(".").map(Number);if(!(maj>22||(maj===22&&min>=5)))process.exit(1);require("node:sqlite");',
        ], { timeout: 1500, windowsHide: true, stdio: 'ignore' });
        ok = true;
    }
    catch {
        ok = false;
    }
    _validatedNodeBinaryCache.set(sig, ok);
    return ok;
}
export function resolveNodeRuntimeExecutable({ execPath = process.execPath, versions = process.versions, platform = process.platform, env = process.env, statSyncFn = fs.statSync, probeNodeFn = null, } = {}) {
    const isWin = platform === 'win32';
    const p = isWin ? path.win32 : path.posix;
    const pathDelim = isWin ? ';' : ':';
    const binName = isWin ? 'node.exe' : 'node';
    const rawExec = String(execPath || '').trim();
    const normForBase = isWin ? rawExec.replace(/\//g, '\\') : rawExec;
    const execBase = normForBase ? p.basename(normForBase).toLowerCase() : '';
    const currentNodeCompatible = !versions?.node || isNodeVersionStringCompatible(versions.node);
    const isStandaloneNodeExec = !versions?.electron && currentNodeCompatible && (execBase === 'node' || execBase === 'node.exe');
    if (rawExec && isStandaloneNodeExec) {
        return {
            command: rawExec,
            env: {},
            needsElectronRunAsNode: false,
            isElectronHost: false,
        };
    }
    const rawPathVar = String(env?.PATH ?? env?.Path ?? env?.path ?? '');
    const candidateDirs = rawPathVar
        .split(pathDelim)
        .map((dir) => dir.trim().replace(/^"+|"+$/g, ''))
        .filter((dir) => dir && p.isAbsolute(dir));
    const candidates = candidateDirs.map((dir) => p.join(dir, binName));
    if (isWin) {
        if (env?.NVM_SYMLINK && p.isAbsolute(String(env.NVM_SYMLINK).trim())) {
            candidates.push(p.join(String(env.NVM_SYMLINK).trim(), binName));
        }
        if (env?.VOLTA_HOME && p.isAbsolute(String(env.VOLTA_HOME).trim())) {
            candidates.push(p.join(String(env.VOLTA_HOME).trim(), 'bin', binName));
        }
        if (env?.ProgramFiles && p.isAbsolute(String(env.ProgramFiles).trim())) {
            candidates.push(p.join(String(env.ProgramFiles).trim(), 'nodejs', binName));
        }
        if (env?.['ProgramFiles(x86)'] && p.isAbsolute(String(env['ProgramFiles(x86)']).trim())) {
            candidates.push(p.join(String(env['ProgramFiles(x86)']).trim(), 'nodejs', binName));
        }
        if (env?.LOCALAPPDATA && p.isAbsolute(String(env.LOCALAPPDATA).trim())) {
            candidates.push(p.join(String(env.LOCALAPPDATA).trim(), 'Programs', 'nodejs', binName));
        }
    }
    else {
        if (env?.VOLTA_HOME && p.isAbsolute(String(env.VOLTA_HOME).trim())) {
            candidates.push(p.join(String(env.VOLTA_HOME).trim(), 'bin', binName));
        }
        candidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node');
    }
    const normKey = (fp) => (isWin ? p.normalize(fp).toLowerCase() : p.normalize(fp));
    const selfKey = rawExec ? normKey(normForBase) : '';
    const seen = new Set();
    const checkNodeCompat = typeof probeNodeFn === 'function'
        ? probeNodeFn
        : statSyncFn === fs.statSync
            ? defaultProbeNodeSqliteCapable
            : null;
    for (const cand of candidates) {
        if (!cand)
            continue;
        const key = normKey(cand);
        if (seen.has(key) || (selfKey && key === selfKey))
            continue;
        seen.add(key);
        try {
            const st = statSyncFn(cand);
            if (st && typeof st.isFile === 'function' && st.isFile() && (st.size === undefined || st.size > 0)) {
                if (checkNodeCompat && !checkNodeCompat(cand, st)) {
                    continue;
                }
                return {
                    command: cand,
                    env: {},
                    needsElectronRunAsNode: false,
                    isElectronHost: Boolean(rawExec || versions?.electron),
                };
            }
        }
        catch (cause) {
            // ignore missing/inaccessible candidate
            fallbackChannel.publish('runtime-paths:lookup:resolveNodeRuntimeExecutable.statSyncFn', cause);
        }
    }
    if (rawExec) {
        return {
            command: rawExec,
            env: { ELECTRON_RUN_AS_NODE: '1' },
            needsElectronRunAsNode: true,
            isElectronHost: true,
        };
    }
    return {
        command: binName,
        env: {},
        needsElectronRunAsNode: false,
        isElectronHost: Boolean(versions?.electron),
    };
}
// Windows 上的共享冲突通常是短暂的。只重试这些错误，不吞掉不同版本的守卫文件。
const RUNTIME_REPLACE_RETRY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RUNTIME_REPLACE_RETRY_DELAYS_MS = [20, 50, 100, 200];
function syncRuntimeFileIfChanged(target, content) {
    const expected = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    for (let retry = 0;; retry += 1) {
        let stagedFile;
        try {
            try {
                // 每次重试重新比对：另一启动入口可能已完成同一份同步。
                if (fs.readFileSync(target).equals(expected))
                    return;
            }
            catch (err) {
                if (codeOf(err) !== 'ENOENT')
                    throw err;
            }
            // 先写同目录下的独立临时文件，再原子替换，不直接截断正在被使用的目标。
            stagedFile = `${target}.${process.pid}.${randomUUID()}.tmp`;
            fs.writeFileSync(stagedFile, expected, { flag: 'wx', mode: 0o600 });
            fs.renameSync(stagedFile, target);
            return;
        }
        catch (err) {
            if (!RUNTIME_REPLACE_RETRY_CODES.has(codeOf(err)) || retry >= RUNTIME_REPLACE_RETRY_DELAYS_MS.length) {
                if (RUNTIME_REPLACE_RETRY_CODES.has(codeOf(err))) {
                    try {
                        if (fs.readFileSync(target).equals(expected))
                            return;
                    }
                    catch (cause) {
                        fallbackChannel.publish('runtime-paths:lookup:syncRuntimeFileIfChanged.readFileSync', cause);
                    }
                }
                if (codeOf(err) === 'ENOSPC' && fs.existsSync(target))
                    return;
                throw err;
            }
        }
        finally {
            if (stagedFile) {
                try {
                    fs.unlinkSync(stagedFile);
                }
                catch (cause) {
                    /* 清理失败不覆盖原错误 */
                    fallbackChannel.publish('runtime-paths:cleanup:syncRuntimeFileIfChanged.unlinkSync', cause);
                }
            }
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RUNTIME_REPLACE_RETRY_DELAYS_MS[retry]);
    }
}
function readRuntimeTextIfExists(target) {
    for (let retry = 0;; retry += 1) {
        try {
            return fs.readFileSync(target, 'utf8');
        }
        catch (err) {
            if (codeOf(err) === 'ENOENT')
                return null;
            if (!RUNTIME_REPLACE_RETRY_CODES.has(codeOf(err)) || retry >= RUNTIME_REPLACE_RETRY_DELAYS_MS.length) {
                throw err;
            }
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RUNTIME_REPLACE_RETRY_DELAYS_MS[retry]);
    }
}
function writeRuntimeFileIfMissing(target, content, { mode = 0o600, ignoreEnospc = false } = {}) {
    const expected = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    if (fs.existsSync(target))
        return;
    for (let retry = 0;; retry += 1) {
        let stagedFile;
        try {
            if (fs.existsSync(target))
                return;
            stagedFile = `${target}.${process.pid}.${randomUUID()}.tmp`;
            fs.writeFileSync(stagedFile, expected, { flag: 'wx', mode });
            try {
                fs.linkSync(stagedFile, target);
                return;
            }
            catch (linkErr) {
                if (codeOf(linkErr) === 'EEXIST')
                    return;
                if (codeOf(linkErr) === 'EXDEV' || codeOf(linkErr) === 'ENOTSUP' || codeOf(linkErr) === 'ENOSYS') {
                    try {
                        fs.writeFileSync(target, expected, { flag: 'wx', mode });
                    }
                    catch (wxErr) {
                        if (codeOf(wxErr) === 'EEXIST')
                            return;
                        throw wxErr;
                    }
                    return;
                }
                throw linkErr;
            }
        }
        catch (err) {
            if (codeOf(err) === 'EEXIST')
                return;
            if (codeOf(err) === 'ENOSPC' && (ignoreEnospc || fs.existsSync(target)))
                return;
            if (RUNTIME_REPLACE_RETRY_CODES.has(codeOf(err))) {
                if (fs.existsSync(target))
                    return;
                if (retry < RUNTIME_REPLACE_RETRY_DELAYS_MS.length) {
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RUNTIME_REPLACE_RETRY_DELAYS_MS[retry]);
                    continue;
                }
            }
            throw err;
        }
        finally {
            if (stagedFile) {
                try {
                    fs.unlinkSync(stagedFile);
                }
                catch (cause) {
                    /* 清理失败不覆盖原错误 */
                    fallbackChannel.publish('runtime-paths:cleanup:writeRuntimeFileIfMissing.unlinkSync', cause);
                }
            }
        }
    }
}
/**
 * 确保运行时数据目录、默认 config.json、默认角色卡与隔离 cat-workspace 已就绪。
 * 幂等安全：已存在的用户文件绝不覆盖（仅刷新隔离沙箱的 MCP 脚本路径与守卫钩子，确保插件搬迁后仍指向最新代码）。
 */
export function ensureRuntimeInitialized(dataDir = resolveDataDir(), runtimeOpts = {}) {
    if (fs.existsSync(path.join(dataDir, '.hakimi-import-pending')))
        throw Error('存在未完成的迁移，请先启动桥接服务恢复数据。');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'state'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'audio'), { recursive: true });
    // 1. 初始化 config.json
    const cfgPath = path.join(dataDir, 'config.json');
    const examplePath = path.join(CODE_ROOT, 'config.example.json');
    if (!fs.existsSync(cfgPath) && fs.existsSync(examplePath)) {
        const raw = JSON.parse(fs.readFileSync(examplePath, 'utf8').replace(/^\uFEFF/, ''));
        // 默认端口设为 3120，避免与用户本机可能已有的 3000/3001/3100 服务冲突
        if (!raw.consolePort || raw.consolePort === 3100) {
            raw.consolePort = 3120;
        }
        writeRuntimeFileIfMissing(cfgPath, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
    }
    // 2. 初始化默认角色卡（仅在目标不存在时复制，保留用户自定义修改）
    const srcRolesDir = path.join(CODE_ROOT, 'roles');
    const dstRolesDir = path.join(dataDir, 'roles');
    fs.mkdirSync(dstRolesDir, { recursive: true });
    if (fs.existsSync(srcRolesDir)) {
        for (const entry of fs.readdirSync(srcRolesDir, { withFileTypes: true })) {
            if (!entry.isFile() || !entry.name.endsWith('.md'))
                continue;
            const dstFile = path.join(dstRolesDir, entry.name);
            if (!fs.existsSync(dstFile)) {
                writeRuntimeFileIfMissing(dstFile, fs.readFileSync(path.join(srcRolesDir, entry.name)), {
                    mode: 0o644,
                });
            }
        }
    }
    // 首次初始化时若未选择角色，默认启用「双子星猫」人格卡（依次回退「星空猫娘」/「小猫」）；默认运行模式设为 reserved2（二代仿真）
    const roleStatePath = path.join(dataDir, 'state', 'current-role.json');
    if (!fs.existsSync(roleStatePath)) {
        const defaultRole = fs.existsSync(path.join(dstRolesDir, '双子星猫.md'))
            ? '双子星猫'
            : fs.existsSync(path.join(dstRolesDir, '星空猫娘.md'))
                ? '星空猫娘'
                : fs.existsSync(path.join(dstRolesDir, '小猫.md'))
                    ? '小猫'
                    : '';
        if (defaultRole) {
            writeRuntimeFileIfMissing(roleStatePath, `${JSON.stringify({ role: defaultRole, mode: 'active' }, null, 2)}\n`, { mode: 0o600 });
        }
    }
    const modeStatePath = path.join(dataDir, 'state', 'mode.json');
    if (!fs.existsSync(modeStatePath)) {
        writeRuntimeFileIfMissing(modeStatePath, `${JSON.stringify({ mode: 'reserved2' }, null, 2)}\n`, {
            mode: 0o600,
        });
    }
    // 2b. 初始化默认内置形象图 assets/cat-avatar.png（仅在数据目录缺失时同步一份，保留用户自定义替换）
    const srcAvatar = path.join(CODE_ROOT, 'assets', 'cat-avatar.png');
    const dstAssetsDir = path.join(dataDir, 'assets');
    const dstAvatar = path.join(dstAssetsDir, 'cat-avatar.png');
    if (path.resolve(dataDir) !== path.resolve(CODE_ROOT) &&
        fs.existsSync(srcAvatar) &&
        !fs.existsSync(dstAvatar)) {
        fs.mkdirSync(dstAssetsDir, { recursive: true });
        writeRuntimeFileIfMissing(dstAvatar, fs.readFileSync(srcAvatar), { mode: 0o644, ignoreEnospc: true });
    }
    // 3. 初始化/同步隔离沙箱工作区 cat-workspace（同步系统协议 AGENTS.md，绝不触碰 roles/ 用户角色卡）
    const dstCatWs = path.join(dataDir, 'cat-workspace');
    const dstPluginDir = path.join(dstCatWs, '.agents', 'plugins', 'qq-cat-runtime');
    fs.mkdirSync(dstPluginDir, { recursive: true });
    const srcAgentsMd = path.join(CODE_ROOT, 'cat-workspace', 'AGENTS.md');
    const dstAgentsMd = path.join(dstCatWs, 'AGENTS.md');
    if (fs.existsSync(srcAgentsMd)) {
        try {
            const presetBackupDir = path.join(dataDir, 'state', 'preset-backups');
            const hasUserAgentsBackup = fs.existsSync(dstAgentsMd) &&
                fs.existsSync(presetBackupDir) &&
                fs.readdirSync(presetBackupDir).some((name) => name.includes('.AGENTS.md.'));
            if (!hasUserAgentsBackup) {
                const nextText = fs.readFileSync(srcAgentsMd, 'utf8');
                const curText = readRuntimeTextIfExists(dstAgentsMd);
                if (curText === null || (nextText !== curText && isLegacyStockAgentsPrompt(curText))) {
                    syncRuntimeFileIfChanged(dstAgentsMd, nextText);
                }
            }
        }
        catch (err) {
            if (codeOf(err) !== 'ENOSPC' || !fs.existsSync(dstAgentsMd))
                throw err;
        }
    }
    // 同步运行时插件守卫脚本与 MCP 路由（注入当前 CODE_ROOT 与 QQ_CAT_DATA_DIR，支持任意安装位置；磁盘满 ENOSPC 时保留既有文件优雅降级）
    for (const fn of ['plugin.json', 'hooks.json', 'guard-hook.mjs']) {
        const srcFile = path.join(CODE_ROOT, 'cat-workspace', '.agents', 'plugins', 'qq-cat-runtime', fn);
        const dstFile = path.join(dstPluginDir, fn);
        if (fs.existsSync(srcFile)) {
            syncRuntimeFileIfChanged(dstFile, fs.readFileSync(srcFile));
        }
    }
    syncExternalMcpConfig(dataDir, runtimeOpts, dstPluginDir);
    return {
        codeRoot: CODE_ROOT,
        dataDir,
        configPath: cfgPath,
        stateDir: path.join(dataDir, 'state'),
        rolesDir: dstRolesDir,
        catWorkspaceDir: dstCatWs,
    };
}
function syncExternalMcpConfig(dataDir, runtimeOpts, dstPluginDir) {
    // 当数据目录就是 CODE_ROOT（仓库源码目录）时保留干净的相对模板，不写本机绝对路径；
    // 当数据目录位于外部（如 ~/.gemini/agy-hakimipara）时写入精确的运行时路由与环境变量。
    if (path.resolve(dataDir) !== path.resolve(CODE_ROOT)) {
        const nodeRuntime = resolveNodeRuntimeExecutable(runtimeOpts);
        const mcpEnv = {
            QQ_CAT_DATA_DIR: dataDir,
            ...nodeRuntime.env,
        };
        const mcpServers = {
            onebot: {
                command: nodeRuntime.command,
                args: [path.join(CODE_ROOT, 'src', 'mcp-onebot-safe.js')],
                env: { ...mcpEnv },
            },
            'onebot-host': {
                command: nodeRuntime.command,
                args: [path.join(CODE_ROOT, 'src', 'mcp-host-server.js')],
                env: { ...mcpEnv },
            },
            'web-search-safe': {
                command: nodeRuntime.command,
                args: [path.join(CODE_ROOT, 'src', 'mcp-web-search-safe.js')],
                env: { ...mcpEnv },
            },
        };
        const qqFbMcpEntry = path.join(dataDir, 'extensions', 'qq-file-bridge', 'mcp', 'mcp-server.mjs');
        if (fs.existsSync(qqFbMcpEntry)) {
            let qqFbEnabled = true;
            try {
                const extStateFile = path.join(dataDir, 'state', 'extensions-state.json');
                if (fs.existsSync(extStateFile)) {
                    const extState = JSON.parse(fs.readFileSync(extStateFile, 'utf8').replace(/^\uFEFF/, ''));
                    const rec = extState?.extensions?.['qq-file-bridge'] ?? extState?.['qq-file-bridge'];
                    if (rec && rec.enabled === false)
                        qqFbEnabled = false;
                }
            }
            catch (cause) {
                fallbackChannel.publish('runtime-paths:lookup:ensureRuntimeInitialized.parse', cause);
            }
            if (qqFbEnabled) {
                mcpServers['qq-file-bridge'] = {
                    command: nodeRuntime.command,
                    args: [path.join(CODE_ROOT, 'src', 'mcp-qq-file-bridge-shim.mjs')],
                    env: { ...mcpEnv },
                };
            }
        }
        const mcpConfig = { mcpServers };
        const dstMcpCfg = path.join(dstPluginDir, 'mcp_config.json');
        syncRuntimeFileIfChanged(dstMcpCfg, `${JSON.stringify(mcpConfig, null, 2)}\n`);
    }
}
const jsonFileCache = new Map();
const textFileCache = new Map();
export function readJsonFileStatCached(filePath, fallback = {}) {
    try {
        const st = fs.statSync(filePath, { throwIfNoEntry: false });
        if (!st || !st.isFile()) {
            jsonFileCache.delete(filePath);
            return fallback;
        }
        const sig = `${st.mtimeMs}:${st.size}:${st.ino}`;
        const hit = jsonFileCache.get(filePath);
        if (hit && hit.sig === sig) {
            return hit.value;
        }
        let text = fs.readFileSync(filePath, 'utf8');
        if (text.charCodeAt(0) === 0xfeff)
            text = text.slice(1);
        const parsed = JSON.parse(text);
        jsonFileCache.set(filePath, { sig, value: parsed });
        return parsed;
    }
    catch {
        return fallback;
    }
}
export function readTextFileStatCached(filePath, fallback = '') {
    try {
        const st = fs.statSync(filePath, { throwIfNoEntry: false });
        if (!st || !st.isFile()) {
            textFileCache.delete(filePath);
            return fallback;
        }
        const sig = `${st.mtimeMs}:${st.size}:${st.ino}`;
        const hit = textFileCache.get(filePath);
        if (hit && hit.sig === sig) {
            return hit.value;
        }
        const val = fs.readFileSync(filePath, 'utf8').trim();
        textFileCache.set(filePath, { sig, value: val });
        return val;
    }
    catch {
        return fallback;
    }
}
export function getStatCacheSizes() {
    return { jsonFiles: jsonFileCache.size, textFiles: textFileCache.size };
}
export function createRuntimeConfig(rootDir) {
    const configPath = path.join(rootDir, 'config.json');
    const contactsCachePath = path.join(rootDir, 'state', 'contacts-cache.json');
    const wechatIdMapPath = path.join(rootDir, 'state', 'wechat-id-map.json');
    function getConfig() {
        return readJsonFileStatCached(configPath, {});
    }
    function resolveOwnerWechatUidForMcp(c = getConfig()) {
        const raw = String(c?.wechat?.ownerWechatId ?? '')
            .trim()
            .replace(/^wechat:(?:private:)?/i, '')
            .replace(/^private:/i, '')
            .trim();
        if (!raw)
            return '';
        if (/^\d+$/.test(raw))
            return raw;
        const contacts = readJsonFileStatCached(contactsCachePath, null);
        const friends = Array.isArray(contacts?.friends) ? contacts.friends : [];
        const hit = friends.find((f) => f &&
            (!f.platform || f.platform === 'wechat') &&
            (f.rawId === raw ||
                f.wxid === raw ||
                String(f.id ?? f.user_id ?? '') === raw ||
                f.remark === raw ||
                f.nickname === raw));
        const mapped = hit ? String(hit.id ?? hit.user_id ?? '').trim() : '';
        if (/^\d+$/.test(mapped))
            return mapped;
        const idMapRaw = readJsonFileStatCached(wechatIdMapPath, null);
        const entries = (idMapRaw?.entries && typeof idMapRaw.entries === 'object' ? idMapRaw.entries : idMapRaw);
        if (entries && typeof entries === 'object') {
            for (const dk of [raw, `u:${raw}`]) {
                const e = entries[dk];
                if (e && e.is_group !== true && !String(dk).startsWith('g:') && /^\d+$/.test(String(e.id ?? '')))
                    return String(e.id);
            }
            for (const [k, e] of Object.entries(entries)) {
                if (!e || e.is_group === true || String(k).startsWith('g:'))
                    continue;
                if (/^\d+$/.test(String(e.id ?? '')) &&
                    (e.wxid === raw || e.raw_id === raw || e.rawId === raw || e.name === raw))
                    return String(e.id);
            }
        }
        return '';
    }
    function getAccess() {
        const c = getConfig();
        const owner = c.ownerQQ != null && String(c.ownerQQ).trim() !== '' ? String(c.ownerQQ).trim() : '';
        const adminQQs = Array.isArray(c.adminQQs)
            ? c.adminQQs.map((x) => String(x ?? '').trim()).filter(Boolean)
            : [];
        const ownerWx = resolveOwnerWechatUidForMcp(c);
        const allowPrivate = (c.allow?.private ?? []).map(String);
        if (owner && !allowPrivate.includes(owner))
            allowPrivate.push(owner);
        for (const adm of adminQQs) {
            if (!allowPrivate.includes(adm))
                allowPrivate.push(adm);
        }
        if (ownerWx && !allowPrivate.includes(`wechat:private:${ownerWx}`))
            allowPrivate.push(`wechat:private:${ownerWx}`);
        const baseAccessMode = String(c.accessMode ?? '')
            .trim()
            .toLowerCase() === 'blacklist'
            ? 'blacklist'
            : 'whitelist';
        const groupAccessMode = c.groupAccessMode !== undefined
            ? String(c.groupAccessMode ?? '')
                .trim()
                .toLowerCase() === 'blacklist'
                ? 'blacklist'
                : 'whitelist'
            : baseAccessMode;
        const privateAccessMode = c.privateAccessMode !== undefined
            ? String(c.privateAccessMode ?? '')
                .trim()
                .toLowerCase() === 'blacklist'
                ? 'blacklist'
                : 'whitelist'
            : baseAccessMode;
        return {
            accessMode: baseAccessMode,
            groupAccessMode,
            privateAccessMode,
            allowGroups: (c.allow?.groups ?? []).map(String),
            allowPrivate,
            denyGroups: (c.deny?.groups ?? []).map(String),
            denyPrivate: (c.deny?.private ?? []).map(String),
            allowAllWhenEmpty: c.allowAllWhenEmpty === true,
        };
    }
    function getOneBotConfig() {
        const c = getConfig();
        const ob = c.onebot ?? {};
        return {
            httpUrl: String(ob.httpUrl ?? '')
                .trim()
                .replace(/\/+$/, ''),
            token: String(ob.accessToken ?? '').trim(),
        };
    }
    function agentApiBase() {
        const port = Number(getConfig().consolePort) || 3120;
        return `http://127.0.0.1:${port}`;
    }
    return { getConfig, resolveOwnerWechatUidForMcp, getAccess, getOneBotConfig, agentApiBase };
}
export function serviceAvailability(cfg, ROOT) {
    function detectDefaultDouyinActive(c = cfg) {
        if (c?.douyin?.enabled === false)
            return false;
        if (c?.douyin?.exposeInClientLs === true)
            return true;
        if (Array.isArray(c?.douyin?.allowedFriends) && c.douyin.allowedFriends.length > 0)
            return true;
        try {
            return fs.existsSync(path.join(ROOT, 'state', 'douyin-state.json'));
        }
        catch {
            return false;
        }
    }
    function detectDefaultRemoteTaskActive(c = cfg) {
        return c?.remoteTask?.enabled === true;
    }
    const GROUP_ADMIN_PERM_KEYS = ['kickMember', 'muteMember', 'setGroupCard'];
    function detectDefaultGroupAdminActive() {
        try {
            let raw = fs.readFileSync(path.join(ROOT, 'state', 'bot-permissions.json'), 'utf8');
            if (raw.charCodeAt(0) === 0xfeff)
                raw = raw.slice(1);
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object')
                return false;
            for (const act of GROUP_ADMIN_PERM_KEYS) {
                if (parsed.global?.[act] === true)
                    return true;
                if (parsed.roles?.owner?.[act] === true || parsed.roles?.autonomous?.[act] === true)
                    return true;
            }
            if (parsed.groups && typeof parsed.groups === 'object') {
                for (const gMap of Object.values(parsed.groups)) {
                    if (!gMap || typeof gMap !== 'object')
                        continue;
                    for (const act of GROUP_ADMIN_PERM_KEYS) {
                        if (gMap[act] === true)
                            return true;
                    }
                }
            }
            return false;
        }
        catch {
            return false;
        }
    }
    function detectDefaultComposerActive() {
        try {
            const extDir = path.join(ROOT, 'extensions', 'fluidsynth-composer');
            if (!fs.existsSync(extDir))
                return false;
            const statePath = path.join(ROOT, 'state', 'extensions-state.json');
            if (fs.existsSync(statePath)) {
                const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, ''));
                const disabled = Array.isArray(parsed?.disabled) ? parsed.disabled : [];
                if (disabled.includes('fluidsynth-composer'))
                    return false;
            }
            return true;
        }
        catch {
            return false;
        }
    }
    function detectDefaultQzoneActive(c = cfg) {
        return c?.qzone?.enabled === true;
    }
    return {
        detectDefaultDouyinActive,
        detectDefaultGroupAdminActive,
        detectDefaultQzoneActive,
        detectDefaultComposerActive,
        detectDefaultRemoteTaskActive,
    };
}
export function shouldRegisterLegacyReadTools(ROOT) {
    // Read the bridge mode synchronously during registration. With no persisted mode,
    // keep the tools visible and let the existing per-call mode check decide.
    const bootBridgeMode = (() => {
        try {
            const raw = fs.readFileSync(path.join(ROOT, 'state', 'mode.json'), 'utf8');
            const parsed = JSON.parse(raw);
            return String(parsed?.mode ?? '').trim();
        }
        catch {
            return '';
        }
    })();
    const registerLegacyReadTools = bootBridgeMode === '' || bootBridgeMode === 'closed-agent';
    if (!registerLegacyReadTools) {
        console.error(`[onebot-safe] 当前桥接模式 ${bootBridgeMode}：不注册旧只读工具（qq_list_groups / qq_get_group_history），改用带令牌的 v2 读工具`);
    }
    return registerLegacyReadTools;
}
