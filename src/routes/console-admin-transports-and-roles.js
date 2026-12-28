import { postRole, postRoleMode, getRoles, postRolesSession, getRolesContent, postRolesLimit, postRolesCreate, postRolesUpdate, postRolesRename, postRolesDelete, getRolesSnapshots, getRolesSnapshotContent, postRolesRollback, } from '../v5/role-management.js';
import { postOnebotReset, postOnebotTest, getContactsCache, getOnebotContacts, postOnebotProxy, getOnebotLauncher, postOnebotLauncherConfig, postOnebotLauncherAction, } from '../v5/onebot-contacts.js';
import { postAgyConfig, postAgyExternalTest, postAgyBotHomeSync, postAgyBotHomeLogin } from '../v5/agy-settings.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBundledWechatBridge } from '../bridge/bootstrap-fs-and-lock.js';
import { execFile } from 'node:child_process';
import { ONEBOT_PRESETS, ONEBOT_MODES, normalizeOneBotConfig, discoverLocalOneBotConfig } from '../onebot-client.js';
import { buildIsolatedAgyLoginCommand, DEFAULT_AGY_MODEL, inspectBotAgyHomeCredentials, resolveEffectiveBotAgyHome } from '../agy-client.js';
import { maskExternalApiConfig } from '../external-chat-backend.js';
import { resolveNodeRuntimeExecutable } from '../runtime-paths.js';
import { handleWechat } from '../v5/admin-wechat.js';
const BUNDLED_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AGY_DEFAULT_MODEL = DEFAULT_AGY_MODEL;
const AGY_DEFAULT_EFFORT = 'low';
export function createConsoleAdminTransportsAndRolesRoutes(ctx) {
    return async function handleConsoleAdminTransportsAndRoles(req, _res, url, { readBody, sendJson }) {
        const cfg = ctx.cfg;
        const ROOT = ctx.ROOT;
        const STATE_DIR = ctx.STATE_DIR;
        const api = ctx.api;
        const bot = ctx.bot;
        const readConfigObject = ctx.readConfigObject;
        const readJsonSafe = ctx.readJsonSafe;
        const atomicWriteJson = ctx.atomicWriteJson;
        const unwrap = ctx.unwrap;
        const log = ctx.log;
        // ── OneBot v11 可视化接入配置、在线测试、联系人拉取与内部只读代理 ─────
        if (req.method === 'GET' && url.pathname === '/api/onebot/config')
            return getOnebotConfig({ cfg, sendJson, ctx, bot, api, readConfigObject, ROOT });
        if (req.method === 'POST' && url.pathname === '/api/onebot/config')
            return postOnebotConfig({ readBody, cfg, bot, log, ROOT, readConfigObject, atomicWriteJson, ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/onebot/reset')
            return postOnebotReset({ cfg, bot, ROOT, readConfigObject, atomicWriteJson, ctx, log, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/onebot/test')
            return postOnebotTest({ readBody, cfg, bot, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/onebot/import-local') {
            const body = await readBody();
            const detected = await discoverLocalOneBotConfig(body.path ?? '', {
                preferredPreset: body.preset ?? '',
            });
            sendJson(detected, detected.ok ? 200 : 404);
            return true;
        }
        const contactsCacheControls = () => ctx.getContactsCacheControls?.() || {
            epoch: 0,
            paused: { qq: { contacts: false, groups: false }, wechat: { contacts: false, groups: false } },
        };
        if ((req.method === 'GET' && url.pathname === '/api/contacts/cache') ||
            (req.method === 'POST' && ['/api/contacts/cache/clear', '/api/contacts/cache/resume'].includes(url.pathname)))
            return getContactsCache({ req, sendJson, contactsCacheControls, readBody, ctx, url, log });
        if (req.method === 'GET' && url.pathname === '/api/onebot/contacts')
            return getOnebotContacts({ contactsCacheControls, bot, cfg, ctx, sendJson });
        if (req.method === 'POST' && url.pathname === '/api/onebot/proxy')
            return postOnebotProxy({ readBody, sendJson, bot, cfg });
        if (req.method === 'GET' && url.pathname === '/api/onebot/launcher/wechat-info')
            return getOnebotLauncherWechatInfo({ req, sendJson, cfg, ctx, ROOT });
        const input = {
            cfg,
            sendJson,
            ctx,
            bot,
            api,
            readConfigObject,
            ROOT,
            readBody,
            log,
            atomicWriteJson,
            req,
            contactsCacheControls,
            url,
            unwrap,
            readJsonSafe,
            STATE_DIR,
        };
        if (url.pathname.startsWith('/api/wechat/'))
            return handleWechat(input);
        return handleLauncherAndRoles(input);
    };
}
function handleLauncherAndRoles({ req, url, sendJson, cfg, ctx, readBody, ROOT, readConfigObject, log, api, atomicWriteJson, unwrap, readJsonSafe, STATE_DIR, }) {
    if (req.method === 'GET' && url.pathname === '/api/onebot/launcher')
        return getOnebotLauncher({ req, sendJson, cfg, ctx });
    if (req.method === 'POST' && url.pathname === '/api/onebot/launcher/config')
        return postOnebotLauncherConfig({ req, sendJson, readBody, cfg, ROOT, readConfigObject, ctx, log });
    if (req.method === 'POST' && url.pathname === '/api/onebot/launcher/action')
        return postOnebotLauncherAction({ req, sendJson, ctx, readBody });
    if (req.method === 'POST' && url.pathname === '/api/agy/config')
        return postAgyConfig({
            req,
            sendJson,
            readBody,
            api,
            cfg,
            ROOT,
            readConfigObject,
            ctx,
            atomicWriteJson,
            log,
        });
    if (req.method === 'POST' && (url.pathname === '/api/agy/external-test' || url.pathname === '/api/agy/external-models'))
        return postAgyExternalTest({ req, sendJson, readBody, api, cfg, ctx, url });
    if (req.method === 'POST' && url.pathname === '/api/agy/bot-home/sync')
        return postAgyBotHomeSync({ req, sendJson, readBody, cfg, ROOT, api, log });
    if (req.method === 'POST' && url.pathname === '/api/agy/bot-home/login')
        return postAgyBotHomeLogin({ req, sendJson, readBody, cfg, ROOT, api, log });
    if (req.method === 'GET' && url.pathname === '/api/presets')
        return getPresets({ unwrap, api, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/mode')
        return postMode({ readBody, ctx, sendJson, readJsonSafe, STATE_DIR, atomicWriteJson, unwrap, api, log });
    if (req.method === 'POST' && url.pathname === '/api/role')
        return postRole({ readBody, ctx, sendJson, log });
    if (req.method === 'POST' && url.pathname === '/api/role-mode')
        return postRoleMode({ readBody, ctx, log, sendJson });
    // ── 人格管理 ──────────────────────────────────────────────────────────
    if (req.method === 'GET' && url.pathname === '/api/roles')
        return getRoles({ ctx, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/roles/session')
        return postRolesSession({ req, sendJson, readBody, ctx, log });
    if (req.method === 'GET' && url.pathname === '/api/roles/content')
        return getRolesContent({ ctx, url, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/roles/limit')
        return postRolesLimit({ readBody, ctx, ROOT, readConfigObject, atomicWriteJson, cfg, log, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/roles/create')
        return postRolesCreate({ req, sendJson, readBody, ctx, log });
    if (req.method === 'POST' && (url.pathname === '/api/roles/update' || url.pathname === '/api/roles'))
        return postRolesUpdate({ req, sendJson, readBody, ctx, url, log });
    if (req.method === 'POST' && url.pathname === '/api/roles/rename')
        return postRolesRename({ readBody, ctx, sendJson, log });
    if (req.method === 'POST' && url.pathname === '/api/roles/delete')
        return postRolesDelete({ readBody, ctx, sendJson, log });
    if (req.method === 'GET' && url.pathname === '/api/roles/snapshots')
        return getRolesSnapshots({ ctx, url, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/roles/snapshot-content')
        return getRolesSnapshotContent({ req, sendJson, ctx, url });
    if (req.method === 'POST' && url.pathname === '/api/roles/rollback')
        return postRolesRollback({ readBody, ctx, sendJson, log });
    return false;
}
async function getOnebotConfig({ cfg, sendJson, ctx, bot, api, readConfigObject, ROOT, }) {
    const ob = normalizeOneBotConfig(cfg.onebot);
    sendJson({
        ok: true,
        onebot: {
            preset: ob.preset,
            mode: ob.mode,
            wsUrl: ob.wsUrl,
            httpUrl: ob.httpUrl,
            reversePath: ob.reversePath,
            hasToken: Boolean(ob.accessToken),
            hasHttpToken: Boolean(ob.httpAccessToken),
            tokenInQuery: ob.tokenInQuery,
            silenceWarnMs: ob.silenceWarnMs,
        },
        consolePort: ctx.boundBridgePort,
        reverseWsUrl: `ws://127.0.0.1:${ctx.boundBridgePort}${ob.reversePath}`,
        presets: ONEBOT_PRESETS.filter((p) => !p.hiddenInOnebotOnboarding),
        modes: ONEBOT_MODES,
        health: ctx.onebotHealthSnapshot(),
        self: bot?.selfInfo || (ctx.selfUserId ? { user_id: ctx.selfUserId, nickname: ctx.selfDisplayName } : null),
        implementation: bot?.peerImplementation || null,
        agy: await (async () => {
            const ls = await api.refreshClientLsStatus({ force: false });
            await api.refreshQuotaFallbackState?.({ force: false });
            const live = api.getLiveStatus?.() || {};
            const fileAgyBin = String(readConfigObject(path.join(ROOT, 'config.json'))?.agy?.binaryPath ?? '').trim();
            const iso = resolveEffectiveBotAgyHome(cfg.agy || {}, { dataDir: ROOT });
            const targetHome = iso.effectiveHome || iso.defaultHome;
            const targetCreds = inspectBotAgyHomeCredentials(targetHome);
            const desktopCreds = inspectBotAgyHomeCredentials(os.homedir());
            const loginCommand = buildIsolatedAgyLoginCommand({
                binaryPath: live.binaryPath || fileAgyBin || cfg.agy?.binaryPath || '',
                botAgyHome: targetHome,
            });
            return {
                backendMode: api.backendMode || cfg.agy?.backendMode || 'auto',
                activeBackend: live.backend || 'client-ls',
                clientLsConnected: Boolean(ls.connected),
                clientLsAddress: ls.address || '',
                binaryPath: fileAgyBin,
                resolvedBinaryPath: live.binaryPath || '',
                binaryExists: Boolean(live.binaryExists),
                model: live.defaultModel || cfg.agy?.model || AGY_DEFAULT_MODEL,
                agyModel: cfg.agy?.model || AGY_DEFAULT_MODEL,
                effort: cfg.agy?.effort || AGY_DEFAULT_EFFORT,
                externalApi: api.getExternalApiConfig?.({ maskSecret: true }) || maskExternalApiConfig(cfg.agy?.externalApi),
                quotaFallbackActive: Boolean(live.quotaFallbackActive),
                quotaFallbackBackend: live.quotaFallbackBackend || '',
                quotaFallbackReason: live.quotaFallbackReason || '',
                quotaPercent: live.quotaPercent ?? null,
                quotaThresholdPercent: live.quotaThresholdPercent ?? 0,
                quotaSource: live.quotaSource || '',
                botAgyHomeEnabled: iso.enabled,
                botAgyHome: iso.effectiveHome,
                botAgyHomePath: iso.customPath,
                botAgyHomeDefault: iso.defaultHome,
                botAgyHomeStatus: {
                    isolated: iso.enabled,
                    effectiveHome: iso.effectiveHome,
                    targetHome,
                    exists: targetCreds.exists,
                    interactiveOnly: targetCreds.interactiveOnly,
                    requiresInteractiveLogin: targetCreds.requiresInteractiveLogin,
                    hasCredentials: targetCreds.hasCredentials,
                    credentialFilesCount: targetCreds.credentialFiles.length,
                    credentialFiles: targetCreds.credentialFiles,
                    hasThirdPartyPluginsOrHooks: targetCreds.hasThirdPartyPluginsOrHooks,
                    lastSyncedAt: targetCreds.lastSyncedAt,
                    desktopHasCredentials: desktopCreds.hasCredentials,
                    desktopCredentialFilesCount: desktopCreds.credentialFiles.length,
                    loginCommand,
                },
            };
        })(),
        dataDir: ROOT,
    });
    return true;
}
function createOnebotReconfigure(bot) {
    const runReconfigure = async (targetOb) => {
        let t = null;
        try {
            return await Promise.race([
                bot.reconfigure(targetOb),
                new Promise((resolve) => {
                    t = setTimeout(() => resolve({
                        ...bot.activeTransportSummary,
                        lastError: bot.lastError || '连接切换耗时较长，后台继续重连中',
                    }), 11_000);
                }),
            ]);
        }
        finally {
            if (t)
                clearTimeout(t);
        }
    };
    return runReconfigure;
}
async function postOnebotConfig({ readBody, cfg, bot, log, ROOT, readConfigObject, atomicWriteJson, ctx, sendJson, }) {
    const body = await readBody();
    const prev = normalizeOneBotConfig(cfg.onebot);
    const hasExplicitAccessToken = typeof body.accessToken === 'string' && body.accessToken.trim() !== '';
    const hasExplicitHttpToken = typeof body.httpAccessToken === 'string' && body.httpAccessToken.trim() !== '';
    let nextToken = prev.accessToken;
    let nextHttpTok = prev.httpAccessToken;
    if (body.clearToken === true) {
        nextToken = '';
        nextHttpTok = '';
    }
    else {
        if (hasExplicitAccessToken) {
            nextToken = body.accessToken.trim();
            nextHttpTok = hasExplicitHttpToken ? body.httpAccessToken.trim() : '';
        }
        else if (hasExplicitHttpToken) {
            nextHttpTok = body.httpAccessToken.trim();
        }
    }
    let nextOb = normalizeOneBotConfig({
        preset: body.preset ?? prev.preset,
        mode: body.mode ?? prev.mode,
        wsUrl: body.wsUrl !== undefined ? body.wsUrl : prev.wsUrl,
        httpUrl: body.httpUrl !== undefined ? body.httpUrl : prev.httpUrl,
        reversePath: body.reversePath !== undefined ? body.reversePath : prev.reversePath,
        accessToken: nextToken,
        httpAccessToken: nextHttpTok,
        tokenInQuery: body.tokenInQuery !== undefined ? Boolean(body.tokenInQuery) : prev.tokenInQuery,
        silenceWarnMs: body.silenceWarnMs ?? prev.silenceWarnMs,
    });
    const runReconfigure = createOnebotReconfigure(bot);
    let summary = await runReconfigure(nextOb);
    let autoImportedFrom = null;
    if (!hasExplicitAccessToken &&
        !body.clearToken &&
        nextOb.mode !== 'ws-reverse' &&
        !bot.isConnected &&
        (!nextOb.accessToken || /401|403|鉴权/.test(String(summary?.lastError || '')))) {
        try {
            const autoCfg = await discoverLocalOneBotConfig('', { preferredPreset: nextOb.preset });
            if (autoCfg?.ok && autoCfg.accessToken) {
                const foundTok = autoCfg.accessToken;
                const foundHTok = autoCfg.httpAccessToken || '';
                const candidateOb = normalizeOneBotConfig({
                    ...nextOb,
                    wsUrl: body.wsUrl || autoCfg.wsUrl || nextOb.wsUrl,
                    httpUrl: body.httpUrl !== undefined ? body.httpUrl || autoCfg.httpUrl : autoCfg.httpUrl || nextOb.httpUrl,
                    accessToken: foundTok,
                    httpAccessToken: foundHTok,
                });
                const retrySummary = await bot.reconfigure(candidateOb);
                if (bot.isConnected) {
                    nextOb = candidateOb;
                    summary = retrySummary;
                    autoImportedFrom = `${autoCfg.framework} (${autoCfg.fileName})`;
                    log(`控制台：已自动从本机 ${autoImportedFrom} 同步令牌并成功建立连接`);
                }
                else {
                    await bot.reconfigure(nextOb);
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:fallback:handleConsoleAdminTransportsAndRoles.discoverLocalOneBotConfig', cause);
        }
    }
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    const existingLauncher = file.onebot && typeof file.onebot === 'object' ? file.onebot.launcher : undefined;
    file.onebot = existingLauncher !== undefined ? { ...nextOb, launcher: existingLauncher } : nextOb;
    atomicWriteJson(configFile, file);
    cfg.onebot = nextOb;
    if (ctx.wechatBot && prev.accessToken !== nextOb.accessToken) {
        try {
            const { accessToken } = nextOb;
            await ctx.wechatBot.reconfigure({
                mode: 'ws-reverse',
                reversePath: cfg.wechat?.reversePath || '/onebot/v11/wechat',
                strictReversePath: true,
                accessToken,
            });
        }
        catch (cause) {
            fallbackChannel.publish('routes.console-admin-transports-and-roles:fallback:handleConsoleAdminTransportsAndRoles.reconfigure', cause);
        }
    }
    ctx.onebotHealth.connected = Boolean(bot.isConnected);
    if (bot.selfInfo?.nickname) {
        ctx.selfNickname = String(bot.selfInfo.nickname).toLowerCase();
        ctx.selfDisplayName = String(bot.selfInfo.nickname).trim();
    }
    if (bot.selfInfo?.user_id != null) {
        ctx.selfUserId = String(bot.selfInfo.user_id);
    }
    log(`控制台：已更新 OneBot 接入配置（preset=${nextOb.preset}, mode=${nextOb.mode}, connected=${Boolean(bot.isConnected)}）`);
    sendJson({
        ok: true,
        autoImportedFrom,
        onebot: {
            ...nextOb,
            accessToken: undefined,
            httpAccessToken: undefined,
            hasToken: Boolean(nextOb.accessToken),
            hasHttpToken: Boolean(nextOb.httpAccessToken),
        },
        reverseWsUrl: `ws://127.0.0.1:${ctx.boundBridgePort}${nextOb.reversePath}`,
        transport: summary,
        self: bot.selfInfo || (ctx.selfUserId ? { user_id: ctx.selfUserId, nickname: ctx.selfDisplayName } : null),
        implementation: bot.peerImplementation || null,
        health: ctx.onebotHealthSnapshot(),
    });
    return true;
}
async function getOnebotLauncherWechatInfo({ req, sendJson, cfg, ctx, ROOT, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const bundled = resolveBundledWechatBridge(BUNDLED_ROOT, cfg.wechat?.desktopBridge);
    const bridgeScript = bundled.script;
    const bridgeDir = path.dirname(bridgeScript);
    const stateDir = ctx.STATE_DIR || path.join(ROOT, 'state');
    const configFile = path.join(ROOT, 'config.json');
    const port = Number(cfg.consolePort) || 3120;
    const revPathRaw = String(cfg.onebot?.reversePath || '/onebot/v11/ws').trim();
    const revPath = (revPathRaw.startsWith('/') ? revPathRaw : `/${revPathRaw}`).replace(/\/+$/, '') || '/onebot/v11/ws';
    const wsUrl = `ws://127.0.0.1:${port}${revPath}`;
    const nodeRuntime = resolveNodeRuntimeExecutable();
    const envInfo = await new Promise((resolve) => {
        execFile(nodeRuntime.command, [bridgeScript, '--check-env'], {
            timeout: 7000,
            windowsHide: true,
            env: { ...process.env, ...nodeRuntime.env },
        }, (err, stdout) => {
            if (err || !stdout) {
                resolve(null);
                return;
            }
            try {
                const parsed = JSON.parse(String(stdout).trim());
                resolve(parsed && typeof parsed === 'object' ? parsed : null);
            }
            catch {
                resolve(null);
            }
        });
    });
    const executablePath = nodeRuntime.command;
    const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
    const args = [q(bridgeScript), '--mode', 'auto', '--ws-url', wsUrl, '--state-dir', q(stateDir), '--config-file', q(configFile)].join(' ');
    const dualRevRaw = String(cfg.wechat?.reversePath || '/onebot/v11/wechat').trim();
    const dualRevPath = (dualRevRaw.startsWith('/') ? dualRevRaw : `/${dualRevRaw}`).replace(/\/+$/, '') || '/onebot/v11/wechat';
    const dualWsUrl = `ws://127.0.0.1:${port}${dualRevPath}`;
    sendJson({
        ok: true,
        platform: process.platform,
        zeroDep: !bundled.typescript,
        bridgeScript,
        executablePath,
        args,
        cwd: bridgeDir,
        wsUrl,
        dualWsUrl,
        env: envInfo || {
            ok: true,
            platform: process.platform,
            nodeVersion: process.versions.node,
            nativeEngine: process.platform === 'win32' ? 'dotnet-uia' : process.platform === 'darwin' ? 'macos-ax' : 'none',
            nativeReady: process.platform === 'win32' || process.platform === 'darwin',
            wechatRunning: false,
            wechatProcess: '',
        },
    });
    return true;
}
async function getPresets({ unwrap, api, sendJson }) {
    let presets = [];
    try {
        const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPreset.list');
        presets = list.map((p) => ({ id: p.id, trust: p.trust ?? 'system' }));
    }
    catch (cause) {
        fallbackChannel.publish('routes.console-admin-transports-and-roles:fallback:handleConsoleAdminTransportsAndRoles.unwrap', cause);
    }
    sendJson({ presets });
    return true;
}
async function postMode({ readBody, ctx, sendJson, readJsonSafe, STATE_DIR, atomicWriteJson, unwrap, api, log, }) {
    const body = await readBody();
    const requestedMode = ctx.normalizeModeInput(body.mode);
    if (!requestedMode) {
        sendJson({
            ok: false,
            error: `mode 必须是 ${ctx.VALID_MODES.join(' / ')}（simulation 为 reserved2 的规范名）`,
        }, 400);
        return true;
    }
    const existing = readJsonSafe(path.join(STATE_DIR, 'mode.json'), {});
    const next = {
        mode: requestedMode,
        ...(body.closedAgentPreset !== undefined
            ? { closedAgentPreset: String(body.closedAgentPreset ?? '') }
            : { closedAgentPreset: String(existing.closedAgentPreset ?? '') }),
    };
    atomicWriteJson(path.join(STATE_DIR, 'mode.json'), next);
    ctx.closedAgentPreset = next.closedAgentPreset;
    let dshSynced = false;
    try {
        unwrap(await api.settings.update({ ns: 'qq-mode', patch: { mode: requestedMode } }), 'settings.update');
        dshSynced = true;
    }
    catch (failure) {
        const error = failure;
        log(`控制台：模式写穿 DSH 设置失败（${error?.message ?? error}）；本次仅写本地，下次 DSH 轮询会覆盖回滚`);
    }
    if (ctx.currentMode === 'reserved' && requestedMode !== 'reserved') {
        ctx.cleanupSocialForModeChange();
        log('控制台：模式离开一代仿真模式，清理社交状态');
    }
    if (ctx.currentMode === 'reserved2' && requestedMode !== 'reserved2') {
        ctx.clearAllSocialV2Timers();
        ctx.drainAllPromptQueues('模式切换，已取消排队中的投递');
        log('控制台：模式离开二代仿真模式，清理 reserved2 定时器与排队投递');
    }
    ctx.currentMode = requestedMode;
    ctx.lastMode = requestedMode;
    ctx.reconcileSessionPolicies();
    if (requestedMode === 'reserved2') {
        for (const key of ctx.socialV2.conversations.keys()) {
            ctx.setupSleepTimerV2(key);
        }
        ctx.syncProactiveTimersV2?.();
        log('控制台：模式进入二代仿真模式，重建有限睡眠定时器');
    }
    log(`控制台：模式已设置为 ${requestedMode}${next.closedAgentPreset ? `（closed-agent preset: ${next.closedAgentPreset}）` : ''}${dshSynced ? '' : ' [仅本地，DSH 未同步]'}`);
    sendJson({ ok: true, mode: requestedMode, closedAgentPreset: next.closedAgentPreset, dshSynced });
    return true;
}
