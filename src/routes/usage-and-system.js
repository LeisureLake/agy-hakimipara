import { fallbackChannel, host, resolveSystemPorts } from '../v5/routes-usage-and-system-services.js';
/**
 * 用量分析（Token / Prompt Audit）、环境体检 Doctor 与系统版本热更新 HTTP 路由模块 (src/routes/usage-and-system.js)
 */
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeInitialized, resolveNodeRuntimeExecutable } from '../runtime-paths.js';
import { isSafeGitBranchName, normalizeUpdaterConfig, resolveUpdaterTarget } from '../self-updater.js';
import { PROCESS_BOOT_AT, PROCESS_BOOT_ID, computeBridgeCodeFingerprint, readLiveSidecarGuardian, spawnReplacementBridgeDetached } from '../bridge-lifecycle.js';
// Keep the staging directory alive until every in-flight copy settles.
async function copyUpdateFiles(root, stage, files, optional = false) {
    for (let i = 0; i < files.length; i += 4) {
        const batch = files.slice(i, i + 4);
        const results = await Promise.allSettled(batch.map(rel => fs.promises.copyFile(path.join(root, rel), path.join(stage, rel))));
        for (const result of results) {
            if (result.status === 'fulfilled')
                continue;
            if (optional && result.reason.code === 'ENOENT')
                continue;
            throw result.reason;
        }
    }
}
/**
 * 在线热更新前静默备份用户配置、角色状态与角色卡，防止升级中断或外部覆盖导致配置丢失。
 * 保留最近 5 份快照。
 */
async function backupUserDataBeforeUpdate(dataDir, log) {
    if (!dataDir)
        return;
    const backupsRoot = path.join(dataDir, 'state', 'update-backups');
    let pending = '';
    try {
        await fs.promises.mkdir(backupsRoot, { recursive: true });
        pending = await fs.promises.mkdtemp(path.join(backupsRoot, '.pending-'));
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const snapDir = path.join(backupsRoot, 'backup-' + stamp + '-' + path.basename(pending).slice(-6));
        await fs.promises.mkdir(path.join(pending, 'state'));
        await copyUpdateFiles(dataDir, pending, ['config.json', 'state/current-role.json', 'state/mode.json'], true);
        const roles = await fs.promises.readdir(path.join(dataDir, 'roles'), { withFileTypes: true }).catch((err) => {
            if (err.code === 'ENOENT')
                return null;
            throw err;
        });
        if (roles) {
            await fs.promises.mkdir(path.join(pending, 'roles'));
            const files = roles.filter(entry => entry.isFile() && entry.name.endsWith('.md'))
                .map(entry => path.join('roles', entry.name));
            await copyUpdateFiles(dataDir, pending, files);
        }
        await fs.promises.rename(pending, snapDir);
        pending = '';
        const allSnaps = (await fs.promises.readdir(backupsRoot, { withFileTypes: true }))
            .filter((d) => d.isDirectory() && d.name.startsWith('backup-'))
            .map((d) => d.name)
            .sort();
        while (allSnaps.length > 5) {
            const oldest = allSnaps.shift();
            try {
                await fs.promises.rm(path.join(backupsRoot, oldest), { recursive: true, force: true });
            }
            catch (cause) {
                fallbackChannel.publish('routes.usage-and-system:cleanup:backupUserDataBeforeUpdate.rmSync', cause);
            }
        }
        log?.(`[updater] 已在更新前自动备份用户配置与角色卡 -> ${snapDir}`);
    }
    catch (caught) {
        const full = caught?.code === 'ENOSPC';
        throw Error(full ? '更新前备份空间不足，请释放空间后重试' : '更新前备份失败，请检查文件与权限后重试');
    }
    finally {
        if (pending)
            await fs.promises.rm(pending, { recursive: true, force: true }).catch(cause => fallbackChannel.publish('routes.usage-and-system:cleanup:pending-backup', cause));
    }
}
/**
 * 创建用量账本、Prompt 构成剖析与系统热更新路由处理器。
 * @param {object} ctx
 */
import { handleUsage, handleDiagnostics } from '../v5/usage-diagnostics.js';
export function createUsageAndSystemRoutes(ctx) {
    const ports = resolveSystemPorts(ctx);
    // Pin the loaded generation. Re-reading disk per request hides same-version updates from the MCP owner.
    const codeFingerprint = computeBridgeCodeFingerprint(ports.CODE_ROOT);
    const { getCfg } = ports;
    return async function handleUsageAndSystemRoutes(req, _res, url, { readBody, sendJson }) {
        const cfg = getCfg();
        const input = { ...ports, cfg, req, url, readBody, sendJson };
        if (!url.pathname.startsWith('/api/system/'))
            return handleUsage(input);
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return true;
        }
        switch (url.pathname) {
            case '/api/system/version':
            case '/api/system/claim-owner':
            case '/api/system/update-check':
                return handleVersion(input, codeFingerprint);
            case '/api/system/update-notify-config':
            case '/api/system/update-channel':
                return handleUpdateSettings(input);
            case '/api/system/update-progress':
            case '/api/system/update-apply':
                return handleUpdate(input);
            default:
                return handleDiagnostics(input);
        }
    };
}
function pathExists(file) {
    return fs.promises.access(file).then(() => true, () => false);
}
async function handleVersion({ req, url, resolveOwnerState, sendJson, CODE_ROOT, getConsoleAssetVer, getLocalVersionInfo, cfg, getInstalledPluginDir, readBody, checkPluginUpdate, }, codeFingerprint) {
    if (req.method === 'GET' && url.pathname === '/api/system/version') {
        const ownerState = resolveOwnerState();
        const consoleAssetVer = typeof getConsoleAssetVer === 'function' ? getConsoleAssetVer() : '';
        sendJson({
            ok: true,
            bootId: PROCESS_BOOT_ID,
            bootAt: PROCESS_BOOT_AT,
            pid: process.pid,
            codeRoot: CODE_ROOT,
            codeFingerprint,
            restarting: Boolean(ownerState.restarting),
            ownerState: ownerState.snapshot(),
            uiAssetVer: consoleAssetVer,
            consoleAssetVer,
            local: await getLocalVersionInfo(CODE_ROOT),
            updaterConfig: normalizeUpdaterConfig(cfg?.updater),
            installedDir: getInstalledPluginDir(),
        });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/system/claim-owner') {
        const body = (await readBody()) || {};
        const ownerState = resolveOwnerState();
        const snap = ownerState.claim({
            kind: body?.kind ?? '',
            pid: body?.pid ?? 0,
            ppid: body?.ppid ?? 0,
        });
        sendJson({
            ok: true,
            bootId: PROCESS_BOOT_ID,
            bootAt: PROCESS_BOOT_AT,
            pid: process.pid,
            ownerState: snap,
        });
        return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/system/update-check') {
        try {
            const qBeta = String(url.searchParams.get('beta') ?? '')
                .trim()
                .toLowerCase();
            let qChannel = String(url.searchParams.get('channel') ?? '')
                .trim()
                .toLowerCase();
            if (!qChannel && qBeta) {
                if (qBeta === '1' || qBeta === 'true')
                    qChannel = 'beta';
                else if (qBeta === '0' || qBeta === 'false')
                    qChannel = 'stable';
                else {
                    sendJson({ ok: false, error: '无效的 beta 参数，仅支持 0/1 或 true/false' }, 400, {
                        safeError: true,
                    });
                    return true;
                }
            }
            const qBranch = String(url.searchParams.get('branch') ?? '').trim();
            if (qChannel && qChannel !== 'stable' && qChannel !== 'beta') {
                sendJson({ ok: false, error: '无效的更新通道，仅支持 stable 或 beta' }, 400, {
                    safeError: true,
                });
                return true;
            }
            if (qBranch && !isSafeGitBranchName(qBranch)) {
                sendJson({ ok: false, error: `非法的分支名称：${qBranch}` }, 400, { safeError: true });
                return true;
            }
            const installedDir = getInstalledPluginDir();
            const targetRoot = await pathExists(installedDir) ? installedDir : CODE_ROOT;
            const rawUpd = cfg?.updater && typeof cfg.updater === 'object' ? cfg.updater : {};
            const hasExplicitCfgChannel = typeof rawUpd.betaEnabled === 'boolean' || Boolean(rawUpd.channel) || Boolean(rawUpd.branch);
            let effChannel = qChannel;
            if (!effChannel && !qBranch && !hasExplicitCfgChannel) {
                const localInfo = await getLocalVersionInfo(targetRoot);
                if (/^5\.\d+\.\d+-(?:beta|alpha|rc)(?:$|[.-])/i.test(String(localInfo?.version || ''))) {
                    effChannel = 'beta';
                }
            }
            const updCfg = normalizeUpdaterConfig(cfg?.updater);
            const target = resolveUpdaterTarget(updCfg, {
                channel: effChannel,
                branch: qBranch,
            });
            const checkRes = await checkPluginUpdate({
                codeRoot: targetRoot,
                repo: target.repo,
                branch: target.branch,
                channel: target.channel,
                betaBranch: updCfg.betaBranch,
            });
            sendJson({
                ...checkRes,
                betaEnabled: checkRes.channel === 'beta',
                notifyOwnerQQ: updCfg.notifyOwnerQQ,
                updaterConfig: updCfg,
            });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 502, { safeError: true });
        }
        return true;
    }
    return false;
}
async function handleUpdateSettings({ req, url, readBody, cfg, sendJson, ROOT, readConfigObject, atomicWriteJson, log, }) {
    if (req.method === 'POST' &&
        (url.pathname === '/api/system/update-notify-config' || url.pathname === '/api/system/update-channel')) {
        try {
            const body = (await readBody()) || {};
            const prevUpd = normalizeUpdaterConfig(cfg?.updater);
            const nextPatch = { ...prevUpd };
            if (body.notifyOwnerQQ !== undefined) {
                nextPatch.notifyOwnerQQ = body.notifyOwnerQQ === true;
            }
            if (body.betaEnabled !== undefined) {
                if (typeof body.betaEnabled !== 'boolean') {
                    sendJson({ ok: false, error: 'betaEnabled 必须为布尔值' }, 400, { safeError: true });
                    return true;
                }
                nextPatch.betaEnabled = body.betaEnabled;
                nextPatch.channel = body.betaEnabled ? 'beta' : 'stable';
            }
            else if (body.channel !== undefined) {
                const rawCh = String(body.channel ?? '')
                    .trim()
                    .toLowerCase();
                if (rawCh !== 'stable' && rawCh !== 'beta') {
                    sendJson({ ok: false, error: '无效的更新通道，仅支持 stable 或 beta' }, 400, {
                        safeError: true,
                    });
                    return true;
                }
                nextPatch.betaEnabled = rawCh === 'beta';
                nextPatch.channel = rawCh;
            }
            if (body.branch !== undefined) {
                const rawBr = String(body.branch ?? '').trim();
                if (rawBr && !isSafeGitBranchName(rawBr)) {
                    sendJson({ ok: false, error: `非法的正式版分支名称：${rawBr}` }, 400, { safeError: true });
                    return true;
                }
                nextPatch.branch = rawBr || 'main';
            }
            if (body.betaBranch !== undefined) {
                const rawBetaBr = String(body.betaBranch ?? '').trim();
                if (rawBetaBr && !isSafeGitBranchName(rawBetaBr)) {
                    sendJson({ ok: false, error: `非法的 Beta 分支名称：${rawBetaBr}` }, 400, {
                        safeError: true,
                    });
                    return true;
                }
                nextPatch.betaBranch = rawBetaBr || 'beta';
            }
            const normalized = normalizeUpdaterConfig(nextPatch);
            const configFile = path.join(ROOT, 'config.json');
            const file = readConfigObject(configFile);
            file.updater = {
                ...(file.updater && typeof file.updater === 'object' && !Array.isArray(file.updater)
                    ? file.updater
                    : {}),
                ...normalized,
            };
            atomicWriteJson(configFile, file);
            cfg.updater = { ...normalized };
            if (body.betaEnabled !== undefined || body.channel !== undefined || body.betaBranch !== undefined) {
                log(`控制台：Beta 尝鲜版更新开关已${normalized.betaEnabled ? `开启 (${normalized.betaBranch})` : `关闭 (跟随正式版 ${normalized.branch})`}`);
            }
            if (body.notifyOwnerQQ !== undefined) {
                log(`控制台：已${normalized.notifyOwnerQQ ? '开启' : '关闭'}新版本 QQ 私聊主动提醒`);
            }
            sendJson({
                ok: true,
                betaEnabled: normalized.betaEnabled,
                notifyOwnerQQ: normalized.notifyOwnerQQ,
                updaterConfig: normalized,
            });
        }
        catch (caught) {
            const err = caught;
            sendJson({ ok: false, error: err?.message ?? String(err) }, 500, { safeError: true });
        }
        return true;
    }
    return false;
}
async function prepareUpdate({ ctx, readBody, sendJson, cfg, ROOT, CODE_ROOT, readConfigObject, atomicWriteJson, getInstalledPluginDir, log, }, setProgress) {
    const body = (await readBody()) || {};
    const reqCh = typeof body?.betaEnabled === 'boolean'
        ? body.betaEnabled
            ? 'beta'
            : 'stable'
        : String(body?.channel ?? '')
            .trim()
            .toLowerCase();
    if (reqCh && reqCh !== 'stable' && reqCh !== 'beta') {
        sendJson({ ok: false, error: '无效的更新通道，仅支持 stable 或 beta' }, 400, {
            safeError: true,
        });
        return null;
    }
    const reqBr = String(body?.branch ?? '').trim();
    if (reqBr && !isSafeGitBranchName(reqBr)) {
        sendJson({ ok: false, error: `非法的分支名称：${reqBr}` }, 400, { safeError: true });
        return null;
    }
    const targetPluginDir = getInstalledPluginDir();
    const rawUpd = cfg?.updater && typeof cfg.updater === 'object' ? cfg.updater : {};
    const hasExplicitCfgChannel = typeof rawUpd.betaEnabled === 'boolean' || Boolean(rawUpd.channel) || Boolean(rawUpd.branch);
    let effReqCh = reqCh;
    if (!effReqCh && !reqBr && !hasExplicitCfgChannel) {
        const localInfo = await ctx.getLocalVersionInfo?.(await pathExists(targetPluginDir) ? targetPluginDir : CODE_ROOT);
        if (/^5\.\d+\.\d+-(?:beta|alpha|rc)(?:$|[.-])/i.test(String(localInfo?.version || ''))) {
            effReqCh = 'beta';
        }
    }
    const updCfg = normalizeUpdaterConfig(cfg?.updater);
    const target = resolveUpdaterTarget(updCfg, {
        channel: effReqCh,
        branch: reqBr,
        repo: body?.repo,
    });
    try {
        ctx.requireUpdateChannel?.(CODE_ROOT, targetPluginDir, target.repo);
    }
    catch (error) {
        sendJson({ ok: false, error: error instanceof Error ? error.message : '无法验证更新目录' }, 409, {
            safeError: true,
        });
        return null;
    }
    setProgress({
        running: true,
        stage: 'prepare',
        percent: 5,
        detail: '准备开始在线更新…',
        speedBps: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        lastDataAt: 0,
        ok: null,
        error: '',
    });
    if ((reqCh === 'stable' || reqCh === 'beta') &&
        body?.persistChannel !== false &&
        ROOT &&
        typeof readConfigObject === 'function' &&
        typeof atomicWriteJson === 'function') {
        try {
            const configFile = path.join(ROOT, 'config.json');
            const file = readConfigObject(configFile);
            const nextUpd = normalizeUpdaterConfig({
                ...(file.updater && typeof file.updater === 'object' ? file.updater : updCfg),
                betaEnabled: reqCh === 'beta',
                channel: reqCh,
                ...(reqCh === 'beta' && reqBr ? { betaBranch: reqBr } : {}),
            });
            file.updater = {
                ...(file.updater && typeof file.updater === 'object' ? file.updater : {}),
                ...nextUpd,
            };
            atomicWriteJson(configFile, file);
            cfg.updater = { ...nextUpd };
        }
        catch (cause) {
            fallbackChannel.publish('routes.usage-and-system:write:handleUsageAndSystemRoutes.atomicWriteJson', cause);
        }
    }
    const shouldRecycle = body?.restart !== false;
    const runAsyncMode = body?.async === true;
    log(`[updater] 管理员触发在线更新（通道: ${target.channel} · 分支: ${target.branch}${runAsyncMode ? ' · 异步受理' : ''}）...`);
    return { targetPluginDir, shouldRecycle, target, updCfg, runAsyncMode };
}
function createPostApply({ ROOT, discoverClientLanguageServer, callClientLsRpc, resolveOwnerState, log, saveState, saveSocialV2State, releaseLock, CODE_ROOT, spawnDetached, }, { targetPluginDir, shouldRecycle }) {
    const schedulePostApply = () => {
        const postApplyTimer = setTimeout(() => {
            void (async () => {
                if (await pathExists(ROOT)) {
                    try {
                        ensureRuntimeInitialized(ROOT);
                    }
                    catch (cause) {
                        fallbackChannel.publish('routes.usage-and-system:fallback:schedulePostApply.ensureRuntimeInitialized', cause);
                    }
                }
                const refreshMcp = async () => {
                    try {
                        const ep = await discoverClientLanguageServer({ force: true });
                        if (!ep)
                            return;
                        // 仅刷新后台业务 MCP；严禁对 agy-hakimipara_console 调用 RefreshMcpServers，
                        // 否则宿主 mcpc 会杀掉正在承载当前内嵌面板的 stdio 进程导致 mcpc 断连报错并打断 __catMcpReloadInPlace 原地自动重开！
                        await Promise.allSettled(['agy-hakimipara_onebot', 'agy-hakimipara_onebot-host', 'agy-hakimipara_web-search-safe'].map((sName) => callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: sName }, 3500)));
                    }
                    catch (cause) {
                        fallbackChannel.publish('routes.usage-and-system:fallback:refreshMcp.discoverClientLanguageServer', cause);
                    }
                };
                let raceTimer = null;
                try {
                    await Promise.race([
                        refreshMcp(),
                        new Promise((resolve) => {
                            raceTimer = setTimeout(resolve, 4500);
                            raceTimer.unref?.();
                        }),
                    ]);
                }
                finally {
                    if (raceTimer)
                        clearTimeout(raceTimer);
                }
                if (shouldRecycle) {
                    const ownerState = resolveOwnerState();
                    ownerState.restarting = true;
                    log('[updater] 在线更新完成，正在平滑退出子进程以便守护器加载新版代码…');
                    try {
                        await host.__qqCatGracefulStopSubsystems?.({ closeServers: true });
                    }
                    catch (cause) {
                        fallbackChannel.publish('routes.usage-and-system:fallback:schedulePostApply.__qqCatGracefulStopSubsystems', cause);
                    }
                    try {
                        saveState();
                    }
                    catch (cause) {
                        fallbackChannel.publish('routes.usage-and-system:write:schedulePostApply.saveState', cause);
                    }
                    try {
                        saveSocialV2State({ immediate: true });
                    }
                    catch (cause) {
                        fallbackChannel.publish('routes.usage-and-system:write:schedulePostApply.saveSocialV2State', cause);
                    }
                    await releaseLock();
                    const stateDir = ROOT ? path.join(ROOT, 'state') : '';
                    const hasLiveSidecar = Boolean(process.env.QQ_CAT_SIDECAR_MODE && readLiveSidecarGuardian(stateDir).alive);
                    if (!hasLiveSidecar &&
                        !process.env.ANTIGRAVITY_SIDECAR_WEB_PORT &&
                        process.env.QQ_CAT_SUPERVISED !== '1') {
                        try {
                            const nextBridge = path.join(await pathExists(targetPluginDir) ? targetPluginDir : CODE_ROOT, 'src', 'bridge.js');
                            const nodeRuntime = resolveNodeRuntimeExecutable();
                            spawnReplacementBridgeDetached({
                                nextBridgePath: nextBridge,
                                dataDir: ROOT,
                                nodeRuntime,
                                spawnFn: spawnDetached,
                                delayMs: 420,
                                extraEnv: {
                                    QQ_CAT_OWNER_KIND: 'self-update',
                                    QQ_CAT_OWNER_PID: '0',
                                    QQ_CAT_OWNER_PPID: '0',
                                    QQ_CAT_MCP_CONSOLE_PID: '',
                                    QQ_CAT_MCP_CONSOLE_PPID: '',
                                    QQ_CAT_ATTACHED_MCP_JSON: '',
                                },
                            });
                        }
                        catch (cause) {
                            fallbackChannel.publish('routes.usage-and-system:fallback:schedulePostApply.resolveNodeRuntimeExecutable', cause);
                        }
                    }
                    process.exit(0);
                }
            })();
        }, 250);
        if (!shouldRecycle)
            postApplyTimer.unref?.();
    };
    return schedulePostApply;
}
function createPipeline({ performOnlineUpdate, CODE_ROOT, appendActivity }, { targetPluginDir, target, updCfg, shouldRecycle }, setProgress) {
    const executeUpdatePipeline = async () => {
        const res = await performOnlineUpdate({
            codeRoot: CODE_ROOT,
            targetPluginDir,
            repo: target.repo,
            branch: target.branch,
            channel: target.channel,
            betaBranch: updCfg.betaBranch,
            onProgress: (ev) => {
                if (!ev)
                    return;
                const stage = String(ev.stage || 'sync');
                const isNetStage = stage === 'remote' || stage === 'download';
                setProgress({
                    running: true,
                    stage,
                    percent: Math.min(99, Math.max(0, Math.round(Number(ev.percent) || 0))),
                    detail: String(ev.detail || ''),
                    speedBps: isNetStage ? Math.max(0, Number(ev.speedBps) || 0) : 0,
                    ...(ev.downloadedBytes !== undefined
                        ? { downloadedBytes: Math.max(0, Number(ev.downloadedBytes) || 0) }
                        : {}),
                    ...(ev.totalBytes !== undefined ? { totalBytes: Math.max(0, Number(ev.totalBytes) || 0) } : {}),
                    ...(ev.lastDataAt !== undefined ? { lastDataAt: Number(ev.lastDataAt) || 0 } : {}),
                });
            },
        });
        appendActivity(`插件已在线更新至 v${res.current.version} (${res.current.shortSha})`);
        setProgress({
            running: shouldRecycle,
            stage: shouldRecycle ? 'restart' : 'done',
            percent: shouldRecycle ? 97 : 100,
            detail: shouldRecycle ? '桥接正在平滑热重启…' : '更新完成（重开控制台标签页即自动加载新版界面）',
            ok: true,
            error: '',
            result: {
                current: res.current,
                previousBootId: PROCESS_BOOT_ID,
                restarting: shouldRecycle,
            },
        });
        return res;
    };
    return executeUpdatePipeline;
}
async function handleUpdate(input) {
    const { req, url, sendJson, log } = input;
    if (req.method === 'GET' && url.pathname === '/api/system/update-progress') {
        const cur = host.__qqCatUpdateProgress || {
            running: false,
            stage: 'idle',
            percent: 0,
            detail: '',
            speedBps: 0,
            downloadedBytes: 0,
            totalBytes: 0,
            lastDataAt: 0,
            ok: null,
            error: '',
            updatedAt: 0,
        };
        sendJson({ ok: true, progress: { ...cur } });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/system/update-apply') {
        if (host.__qqCatUpdateBusy) {
            sendJson({ ok: false, error: '正在执行在线更新，请勿重复点击' }, 409, { safeError: true });
            return true;
        }
        host.__qqCatUpdateBusy = true;
        let accepted = false;
        let handoffToBackground = false;
        const setProgress = (patch) => {
            const prev = host.__qqCatUpdateProgress || {};
            host.__qqCatUpdateProgress = {
                running: true,
                stage: 'prepare',
                percent: 0,
                detail: '',
                speedBps: 0,
                downloadedBytes: 0,
                totalBytes: 0,
                lastDataAt: 0,
                ok: null,
                error: '',
                ...prev,
                ...patch,
                updatedAt: Date.now(),
            };
        };
        const recordFailure = (caught) => {
            const err = caught;
            const error = err?.message ?? String(err);
            log('[updater] 在线更新失败:', error);
            setProgress({
                running: false,
                stage: 'error',
                detail: '更新失败',
                ok: false,
                error,
            });
            return error;
        };
        try {
            const plan = await prepareUpdate(input, setProgress);
            if (!plan)
                return true;
            const { runAsyncMode, target, shouldRecycle } = plan;
            const schedulePostApply = createPostApply(input, plan);
            const executeUpdatePipeline = createPipeline(input, plan, setProgress);
            if (runAsyncMode) {
                // 异步受理：立刻回包避免撞上 Antigravity MCP SDK 60 秒单次工具调用超时，前端通过 /api/system/update-progress 持续轮询
                sendJson({
                    ok: true,
                    accepted: true,
                    running: true,
                    previousBootId: PROCESS_BOOT_ID,
                    restarting: shouldRecycle,
                    channel: target.channel,
                    branch: target.branch,
                });
                accepted = true;
            }
            // HTTP acceptance is immediate. Hand off only a complete, published snapshot.
            await backupUserDataBeforeUpdate(input.ROOT, log);
            if (runAsyncMode) {
                setImmediate(() => {
                    void executeUpdatePipeline()
                        .then(() => {
                        if (!shouldRecycle) {
                            host.__qqCatUpdateBusy = false;
                        }
                        schedulePostApply();
                    })
                        .catch((err) => {
                        recordFailure(err);
                        host.__qqCatUpdateBusy = false;
                    });
                });
                handoffToBackground = true;
                return true;
            }
            const res = await executeUpdatePipeline();
            if (shouldRecycle) {
                handoffToBackground = true;
            }
            // 先回包彻底结束当前控制台 MCP 代理请求；切勿同步强杀 agy-hakimipara_console 自身导致客户端 MCP error 无法重开
            sendJson({
                ...res,
                previousBootId: PROCESS_BOOT_ID,
                restarting: shouldRecycle,
                message: shouldRecycle
                    ? `已成功更新至 v${res.current.version} (${res.current.shortSha})，桥接正在热重启并自动刷新界面…`
                    : `已成功更新至 v${res.current.version} (${res.current.shortSha})`,
            });
            schedulePostApply();
        }
        catch (caught) {
            const error = recordFailure(caught);
            if (!accepted)
                sendJson({ ok: false, error }, 500, { safeError: true });
            handoffToBackground = false;
        }
        finally {
            if (!handoffToBackground) {
                host.__qqCatUpdateBusy = false;
            }
        }
        return true;
    }
    return false;
}
