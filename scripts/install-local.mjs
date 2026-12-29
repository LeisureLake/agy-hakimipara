#!/usr/bin/env node
/**
 * AGY哈基米控制台 (agy-hakimipara) 本地安装器 (scripts/install-local.mjs)
 *
 * 将当前开源插件安装到 ~/.gemini/config/plugins/agy-hakimipara（真实目录复制，不使用 NTFS Junction），
 * 并自动安装生产环境依赖，安装后即可直接在 Antigravity 客户端侧边栏打开「AGY哈基米控制台」！
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyTreeSafeSync, inferUpdateChannel, INSTALL_META_FILE, readGitHeadMeta, resolveRepoSlug, sameDependencies, } from '../src/self-updater.js';
import { SIDECAR_PROFILE, desktopEntryAllowed, PRE_MANIFEST_SYNC_ITEMS, REQUIRED_DEP_FILES, verifyPluginRuntimeFiles, } from '../src/install-manifest.js';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
// A new profile never overwrites an existing desktop's hooks or user skills.
function selectDesktopProfile(dst, requested) {
    const marker = path.join(dst, SIDECAR_PROFILE);
    if (fs.lstatSync(marker, { throwIfNoEntry: false }))
        return true;
    if (!requested)
        return false;
    if (fs.readdirSync(dst).length)
        throw Error('请先将旧插件目录完整备份并移出 plugins，再安装仅侧车模式。');
    fs.writeFileSync(marker, '1', { flag: 'wx' });
    return true;
}
export function installLocalPlugin({ destRoot = '', sidecarOnly = false } = {}) {
    const pluginsDir = destRoot
        ? path.resolve(destRoot)
        : path.join(process.env.ANTIGRAVITY_CONFIG_DIR
            ? path.resolve(process.env.ANTIGRAVITY_CONFIG_DIR)
            : path.join(os.homedir(), '.gemini', 'config'), 'plugins');
    const dstDir = path.join(pluginsDir, 'agy-hakimipara');
    fs.mkdirSync(pluginsDir, { recursive: true });
    // 磁盘空间预检：防止在系统盘满（ENOSPC）时覆盖写入导致已安装目录出现 0 字节或缺文件损坏
    if (typeof fs.statfsSync === 'function') {
        try {
            const st = fs.statfsSync(pluginsDir);
            const freeBytes = Number(st.bavail) * Number(st.bsize);
            if (Number.isFinite(freeBytes) && freeBytes > 0 && freeBytes < 100 * 1024 * 1024) {
                throw new Error(`目标磁盘可用空间不足 100MB（当前仅剩 ${(freeBytes / 1024 / 1024).toFixed(1)}MB），已中止安装以保护现有插件文件`);
            }
        }
        catch (err) {
            if (String(err instanceof Error ? err.message : String(err)).includes('可用空间不足'))
                throw err;
        }
    }
    if (fs.lstatSync(dstDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (sidecarOnly)
            throw Error('仅侧车安装不覆盖链接目录');
        fs.rmSync(dstDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
    fs.mkdirSync(dstDir, { recursive: true });
    // 注意顺序：必须先复制 assets 等静态资源并完成 node_modules 依赖安装与校验，最后再写入 plugin.json！
    // 防止客户端目录监听器在 plugin.json 落盘瞬间立即激活插件：
    // 1) 避免尚未拷入 author-avatar.jpg 导致缓存为默认拼图图标；
    // 2) 避免客户端提前拉起 MCP 服务（报 ERR_MODULE_NOT_FOUND）及 sidecar（并发触发第二次 npm install 写坏 node_modules）。
    const minimal = selectDesktopProfile(dstDir, sidecarOnly);
    const itemsToCopy = minimal ? PRE_MANIFEST_SYNC_ITEMS.filter(desktopEntryAllowed) : PRE_MANIFEST_SYNC_ITEMS;
    const sourcePackage = path.join(repoRoot, 'package.json');
    const targetPackage = path.join(dstDir, 'package.json');
    const hasValidDeps = (dir) => REQUIRED_DEP_FILES.every((segs) => fs.existsSync(path.join(dir, ...segs)));
    const depsReusable = hasValidDeps(dstDir) &&
        sameDependencies(targetPackage, sourcePackage);
    for (const rel of itemsToCopy) {
        const src = path.join(repoRoot, rel);
        if (!fs.existsSync(src))
            continue;
        copyTreeSafeSync(src, path.join(dstDir, rel), {
            filter: (p) => !p.includes('node_modules') && !p.endsWith('.tmp') && !p.endsWith('.bak'),
            skipExisting: rel === 'roles',
        });
    }
    copyTreeSafeSync(sourcePackage, targetPackage);
    // 清理历史版本遗留的废弃微信桥脚本与已迁移为按需下载的旧版内置表情包目录（仅清理插件代码目录，绝不触碰独立数据目录）
    for (const oldWxFile of [
        'bridge.py',
        'id_map.py',
        'ws_client.py',
        'wx_driver.py',
        'requirements.txt',
    ]) {
        try {
            fs.rmSync(path.join(dstDir, 'sidecars', 'wechat-bridge', oldWxFile), { force: true });
        }
        catch {
            traceFallback('scripts.install-local:cleanup:installLocalPlugin.rmSync');
        }
    }
    for (const retiredBuiltinPack of ['gemini-neko', 'gemini-flash']) {
        if (!fs.existsSync(path.join(repoRoot, 'assets', 'stickers', retiredBuiltinPack))) {
            const stalePackDir = path.join(dstDir, 'assets', 'stickers', retiredBuiltinPack);
            try {
                if (fs.lstatSync(stalePackDir, { throwIfNoEntry: false })?.isDirectory()) {
                    fs.rmSync(stalePackDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
                }
            }
            catch {
                traceFallback('scripts.install-local:cleanup:installLocalPlugin.rmSync');
            }
        }
    }
    // 避免在中文路径下调用 Node 24 存在原生崩溃缺陷的 fs.cpSync 整包复制 node_modules：
    // 若目标目录已有一致的生产依赖则直接复用；否则优先在纯英文目标目录执行 npm install --omit=dev，离线环境再用 copyTreeSafeSync 兜底
    const srcNodeModules = path.join(repoRoot, 'node_modules');
    const dstNodeModules = path.join(dstDir, 'node_modules');
    if (!depsReusable) {
        const lockFile = path.join(dstDir, '.npm-install.lock');
        try {
            fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), 'utf8');
        }
        catch {
            traceFallback('scripts.install-local:write:installLocalPlugin.writeFileSync');
        }
        try {
            fs.rmSync(dstNodeModules, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
            // Windows 上超时结束 cmd.exe 不会结束 npm，遗留进程会和离线复制、清理争用目录。
            const npmCli = [
                process.env.npm_execpath,
                path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
            ].find((p) => p && path.isAbsolute(p) && path.basename(p) === 'npm-cli.js' && fs.existsSync(p));
            const opts = { cwd: dstDir, stdio: 'inherit', timeout: 120_000, windowsHide: true };
            const args = ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline'];
            if (npmCli)
                execFileSync(process.execPath, [npmCli, ...args], opts);
            else
                execSync('npm ' + args.join(' '), opts);
        }
        catch (npmErr) {
            if (hasValidDeps(repoRoot)) {
                copyTreeSafeSync(srcNodeModules, dstNodeModules);
            }
            else {
                throw npmErr;
            }
        }
        finally {
            try {
                fs.rmSync(lockFile, { force: true });
            }
            catch {
                traceFallback('scripts.install-local:cleanup:installLocalPlugin.rmSync');
            }
        }
    }
    // 注意：不要在此处改写已安装的 sidecars/cat_studio/sidecar.json 时间戳！
    // sidecars/cat_studio/main.mjs 已是常驻无状态反向代理守护壳，保持其进程存活可避免客户端 plugin:// 网关动态端口漂移；
    // 升级后台桥接逻辑只需平滑重启被托管的 bridge.js 子进程即可自动重连。
    // 安装后核心入口完整性校验
    verifyPluginRuntimeFiles(dstDir, {
        requireFull: true,
        includeDeps: true,
        errorPrefix: '安装完整性校验失败',
    });
    writeInstallMetadata(dstDir);
    // 所有代码、依赖、资源与元数据均就绪后，最后再写入 plugin.json 触发客户端插件加载
    copyTreeSafeSync(path.join(repoRoot, 'plugin.json'), path.join(dstDir, 'plugin.json'));
    return { dstDir, minimal };
}
async function hotReloadInstalledRuntime(dstDir, dataDir) {
    const { execFileSync, spawn } = await import('node:child_process');
    const { ensureRuntimeInitialized, resolveNodeRuntimeExecutable } = await import('../src/runtime-paths.js');
    try {
        ensureRuntimeInitialized(dataDir);
    }
    catch {
        traceFallback('scripts.install-local:fallback:hotReloadInstalledRuntime.ensureRuntimeInitialized');
    }
    // 1. 平滑热重启正在运行的 bridge.js 子进程（Sidecar 守护壳会在 5 秒内自动拉起新版代码；独立运行模式则自动补拉起）
    const lockFile = path.join(dataDir, 'state', 'bridge.lock');
    try {
        if (fs.existsSync(lockFile)) {
            const lockPid = Number(fs.readFileSync(lockFile, 'utf8').trim());
            if (Number.isInteger(lockPid) && lockPid > 1 && lockPid !== process.pid) {
                let cmdLine = '';
                let parentCmd = '';
                if (process.platform === 'win32') {
                    try {
                        const psOut = execFileSync('powershell.exe', [
                            '-NoProfile',
                            '-NonInteractive',
                            '-WindowStyle',
                            'Hidden',
                            '-Command',
                            `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${lockPid}" -ErrorAction SilentlyContinue; if ($p) { $pp = if ($p.ParentProcessId) { Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ParentProcessId)" -ErrorAction SilentlyContinue } else { $null }; [Console]::Out.WriteLine([string]$p.CommandLine); [Console]::Out.WriteLine([string]($pp.CommandLine)) }`,
                        ], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
                        const lines = psOut.split(/\r?\n/);
                        cmdLine = String(lines[0] || '').trim();
                        parentCmd = String(lines[1] || '').trim();
                    }
                    catch {
                        traceFallback('scripts.install-local:fallback:hotReloadInstalledRuntime.execFileSync');
                    }
                }
                else {
                    try {
                        cmdLine = execFileSync('ps', ['-p', String(lockPid), '-o', 'command='], {
                            encoding: 'utf8',
                            timeout: 2000,
                        }).trim();
                        const ppid = Number(execFileSync('ps', ['-p', String(lockPid), '-o', 'ppid='], {
                            encoding: 'utf8',
                            timeout: 2000,
                        }).trim());
                        if (Number.isInteger(ppid) && ppid > 1) {
                            parentCmd = execFileSync('ps', ['-p', String(ppid), '-o', 'command='], {
                                encoding: 'utf8',
                                timeout: 2000,
                            }).trim();
                        }
                    }
                    catch {
                        traceFallback('scripts.install-local:fallback:hotReloadInstalledRuntime.execFileSync');
                    }
                }
                if (cmdLine && /(?:^|[\\/\s"'])bridge\.js\b/i.test(cmdLine)) {
                    const managedBySidecar = /sidecars[\\/]cat_studio[\\/]main\.mjs\b/.test(parentCmd);
                    try {
                        process.kill(lockPid, 'SIGTERM');
                    }
                    catch {
                        traceFallback('scripts.install-local:cleanup:hotReloadInstalledRuntime.kill');
                    }
                    for (let i = 0; i < 20; i += 1) {
                        await new Promise((r) => setTimeout(r, 150));
                        try {
                            process.kill(lockPid, 0);
                        }
                        catch {
                            break;
                        }
                    }
                    if (managedBySidecar) {
                        console.log(`  桥接热重载    : 已通知 Sidecar 平滑重启旧 bridge.js (PID ${lockPid})，正在自动加载新版代码`);
                    }
                    else {
                        const nodeRt = resolveNodeRuntimeExecutable();
                        const nextBridge = path.join(dstDir, 'src', 'bridge.js');
                        spawn(nodeRt.command, [nextBridge], {
                            cwd: dataDir,
                            env: { ...process.env, ...nodeRt.env, QQ_CAT_DATA_DIR: dataDir },
                            detached: true,
                            stdio: 'ignore',
                            windowsHide: true,
                        }).unref();
                        console.log(`  桥接热重载    : 已重启独立后台 bridge.js（旧 PID ${lockPid}）`);
                    }
                }
            }
        }
    }
    catch {
        traceFallback('scripts.install-local:cleanup:hotReloadInstalledRuntime.kill');
    }
    // 2. 自动为已安装插件目录与用户级 mcp_config.json 补齐 QQ_MCP_HOST=client-ls，并通知运行中的客户端热刷新 MCP 服务
    try {
        const { discoverClientLanguageServer, callClientLsRpc, ensureClientLsSlimMcpConfigSynced } = await import('../src/client-ls-runner.js');
        const syncRes = ensureClientLsSlimMcpConfigSynced({ pluginDirs: [dstDir] });
        if (syncRes.patchedPaths.length > 0) {
            console.log(`  极速配置迁移  : 已自动补齐 ${syncRes.patchedPaths.length} 处 mcp_config.json 的 QQ_MCP_HOST=client-ls`);
        }
        const ep = await discoverClientLanguageServer({ force: true });
        if (ep) {
            await Promise.allSettled([
                'agy-hakimipara_onebot',
                'agy-hakimipara_onebot-host',
                'agy-hakimipara_web-search-safe',
            ].map((serverName) => callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName }, 3500)));
            console.log('  MCP 热刷新    : 已通知正在运行的 Antigravity 客户端刷新插件 MCP 服务');
        }
    }
    catch {
        traceFallback('scripts.install-local:fallback:hotReloadInstalledRuntime.ensureClientLsSlimMcpConfigSynced');
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const { dstDir, minimal } = installLocalPlugin({ sidecarOnly: process.argv.includes('--sidecar-only') });
    const { resolveDataDir } = await import('../src/runtime-paths.js');
    const dataDir = resolveDataDir();
    console.log(`[install] ✅ 已成功将 AGY哈基米控制台 (agy-hakimipara) 安装至: ${dstDir}`);
    console.log(`  客户端面板入口: [AGY哈基米控制台](sidecar://agy-hakimipara/cat_studio/)`);
    console.log(`  插件管理页入口: [AGY哈基米控制台](customization://agy-hakimipara)`);
    console.log(`  独立数据目录  : ${dataDir}`);
    if (!minimal && !process.argv.includes('--no-reload')) {
        await hotReloadInstalledRuntime(dstDir, dataDir);
    }
}
// A failed stamp must fail the install before activating the new plugin.
export function writeInstallMetadata(dstDir) {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const gitMeta = readGitHeadMeta(repoRoot);
    const version = String(pkg?.version || '2.0.0');
    const channel = inferUpdateChannel({ branch: gitMeta?.branch || '', version });
    const branch = gitMeta?.branch || (channel === 'beta' ? 'beta' : 'main');
    const meta = {
        version, channel, branch,
        commitSha: gitMeta?.commitSha || '',
        commitDate: gitMeta?.commitDate || '',
        commitMessage: gitMeta?.commitMessage || '',
        installedAt: new Date().toISOString(),
        repo: resolveRepoSlug(repoRoot),
        method: 'local-install',
    };
    const file = path.join(dstDir, INSTALL_META_FILE);
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(meta, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    try {
        fs.renameSync(temp, file);
    }
    catch (cause) {
        fs.rmSync(temp, { force: true });
        throw cause;
    }
}
