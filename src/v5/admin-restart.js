import { inOrder, writeJsonAsync } from './atomic-json-writer.js';
import { runtimeModeStatus } from './lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { spawn as spawnDetached } from 'node:child_process';
import { normalizeOneBotConfig } from '../onebot-client.js';
import { normalizeOneBotLauncherConfig } from '../onebot-launcher.js';
import { normalizeFfmpegPathInput, resetFfmpegProbeCache } from '../voice-core.js';
import { CODE_ROOT, resolveNodeRuntimeExecutable } from '../runtime-paths.js';
import { PROCESS_BOOT_ID, readLiveSidecarGuardian, spawnReplacementBridgeDetached } from '../bridge-lifecycle.js';
import { normalizeBiliConfig } from '../bili-client.js';
const host = globalThis;
async function reloadConfiguration({ ctx, readConfigObject, ROOT, cfg, bot, log, sendJson }) {
    try {
        ctx.saveState();
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin:write:handleConsoleAdminRoutes.saveState', cause);
    }
    try {
        ctx.saveSocialV2State({ immediate: true });
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin:write:handleConsoleAdminRoutes.saveSocialV2State', cause);
    }
    try {
        const fresh = readConfigObject(path.join(ROOT, 'config.json'));
        if (fresh.onebot) {
            cfg.onebot = normalizeOneBotConfig(fresh.onebot);
            await bot.reconfigure(cfg.onebot);
            ctx.onebotHealth.connected = Boolean(bot.isConnected);
        }
        if (fresh.onebot?.launcher !== undefined || fresh.onebotLauncher !== undefined) {
            cfg.onebotLauncher = normalizeOneBotLauncherConfig(fresh.onebot?.launcher ?? fresh.onebotLauncher ?? cfg.onebotLauncher);
        }
        if (fresh.bilibili) {
            cfg.bilibili = normalizeBiliConfig(fresh.bilibili);
            ctx.scheduleBiliWatch();
        }
        if (fresh.socialV2?.voice && Object.prototype.hasOwnProperty.call(fresh.socialV2.voice, 'ffmpegPath')) {
            if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
                cfg.socialV2 = {};
            if (!cfg.socialV2.voice || typeof cfg.socialV2.voice !== 'object')
                cfg.socialV2.voice = {};
            cfg.socialV2.voice.ffmpegPath = normalizeFfmpegPathInput(fresh.socialV2.voice.ffmpegPath);
        }
        resetFfmpegProbeCache();
        await ctx.checkDsh();
    }
    catch (caught) {
        const err = caught;
        log('控制台热重载提示:', err?.message ?? err);
    }
    sendJson({
        ok: true,
        inPlace: true,
        bootId: PROCESS_BOOT_ID,
        message: '已在当前面板进程内完成热重载与重连！',
    });
    return true;
}
export function handleRuntimeRequest(input) {
    const { req, url } = input;
    if (url.pathname === '/api/restart')
        return req.method === 'POST' && postRestart(input);
    return (req.method === 'POST' || req.method === 'GET') && handleRuntimeMode(input);
}
export async function handleRuntimeMode({ req, ROOT, readBody, readConfigObject, atomicWriteJson, sendJson }) {
    if (req.headers['x-agent-token'] !== undefined || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '仅控制台管理员可以管理运行模式' }, 403);
        return true;
    }
    try {
        const file = path.join(ROOT, 'config.json');
        const update = req.method === 'POST';
        const body = update ? await readBody() : null;
        const requested = body?.liteRuntime;
        if (update && typeof requested !== 'boolean') {
            sendJson({ ok: false, error: '请选择轻量或完整运行模式' }, 400);
            return true;
        }
        // Keep the existing read/replace transaction together, after reading the request.
        await inOrder(file, async () => {
            const disk = readConfigObject(file);
            const before = runtimeModeStatus(disk.liteRuntime);
            if (update && before.closing) {
                sendJson({ ok: false, error: '桥接正在退出，请重连后再试' }, 409);
                return true;
            }
            if (update && requested !== disk.liteRuntime) {
                await writeJsonAsync(atomicWriteJson, file, { ...disk, liteRuntime: requested });
            }
            sendJson({ ok: true, ...runtimeModeStatus(update ? requested : disk.liteRuntime), bootId: PROCESS_BOOT_ID });
        });
    }
    catch {
        sendJson({ ok: false, error: '配置读取或保存失败，请检查配置文件和备份，当前模式未改变' }, 500);
    }
    return true;
}
export async function postRestart(input) {
    const { req, sendJson, url, ctx, ROOT, log, STATE_DIR } = input;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (url.searchParams.get('inPlace') === '1') {
        return reloadConfiguration(input);
    }
    const noSelfSpawn = url.searchParams.get('noSelfSpawn') === '1';
    const effStateDir = STATE_DIR || path.join(ROOT, 'state');
    const hasLiveSidecar = Boolean(process.env.QQ_CAT_SIDECAR_MODE && readLiveSidecarGuardian(effStateDir).alive);
    const isSupervised = process.env.QQ_CAT_SUPERVISED === '1';
    const willSelfSpawn = !noSelfSpawn && !hasLiveSidecar && !process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && !isSupervised;
    const ownerState = host.__qqCatBridgeOwnerState || null;
    if (ownerState)
        ownerState.restarting = true;
    sendJson({
        ok: true,
        restarting: true,
        previousBootId: PROCESS_BOOT_ID,
        selfRespawn: willSelfSpawn,
        message: noSelfSpawn ? '正在平滑终止旧桥接进程以供新守护接管…' : '正在重启桥接后台进程，数秒内自动恢复…',
    });
    setTimeout(async () => {
        log('控制台：重启桥接进程');
        const preservedMcpJson = ownerState?.serializeLiveMcpClients?.() || '';
        try {
            await ctx.onebotLauncher?.stop?.();
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.stop', cause);
        }
        try {
            await ctx.wechatLauncher?.stop?.();
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.stop', cause);
        }
        try {
            ctx.wechatBot?.close?.();
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:cleanup:handleConsoleAdminRoutes.close', cause);
        }
        try {
            await host.__qqCatGracefulStopSubsystems?.({ closeServers: true });
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin:fallback:handleConsoleAdminRoutes.__qqCatGracefulStopSubsystems', cause);
        }
        try {
            ctx.saveState();
        }
        catch (failure) {
            const error = failure;
            log('重启前保存会话映射失败:', error?.message ?? error);
        }
        try {
            ctx.saveSocialV2State({ immediate: true });
        }
        catch (failure) {
            const error = failure;
            log('重启前保存二代会话状态失败:', error?.message ?? error);
        }
        await ctx.releaseLock();
        if (willSelfSpawn) {
            try {
                const codeDir = ctx.CODE_ROOT || CODE_ROOT;
                const nextBridge = path.join(codeDir, 'src', 'bridge.js');
                const nodeRuntime = resolveNodeRuntimeExecutable();
                spawnReplacementBridgeDetached({
                    nextBridgePath: nextBridge,
                    dataDir: ROOT,
                    nodeRuntime,
                    spawnFn: ctx.spawnDetached || spawnDetached,
                    delayMs: 280,
                    extraEnv: {
                        QQ_CAT_OWNER_KIND: 'self-restart',
                        QQ_CAT_OWNER_PID: '0',
                        QQ_CAT_OWNER_PPID: '0',
                        QQ_CAT_ATTACHED_MCP_JSON: preservedMcpJson,
                    },
                });
            }
            catch (caught) {
                const err = caught;
                log('重启桥接自拉起失败:', err?.message ?? err);
            }
        }
        process.exit(0);
    }, 120);
    return true;
}
