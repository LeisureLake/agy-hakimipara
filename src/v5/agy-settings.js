import { CODEX_MODE, codexConfig, selectCodexModel, safeCodexError } from '../codex-app-server.js';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { getClientLsHostStatus } from '../client-ls-runner.js';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnDetached } from 'node:child_process';
import { BRIDGE_BACKEND_MODES, buildIsolatedAgyLoginCommand, buildWindowsDetachedLoginSpawnSpec, DEFAULT_AGY_MODEL, inspectBotAgyHomeCredentials, normalizeMaxConcurrentTurns, resolveDefaultBotAgyHome, resolveEffectiveBotAgyHome, syncBotAgyHomeCredentials, validateSafeAgyBinaryPath, validateSafeBotAgyHomePath, } from '../agy-client.js';
import { isExternalChatBackendMode, maskExternalApiConfig, normalizeExternalApiConfig, probeExternalChatModels, testExternalChatConnectivity, } from '../external-chat-backend.js';
// The embedded console proxy times out at 30 s. A slow probe must never commit
// settings after the console has reported a failed save.
const CODEX_PROBE_MS = 25000;
function proposeCodexRepair(status, next, epoch, mode) {
    const changes = [];
    const describe = s => [s.model, s.effort].filter(Boolean).join(' / ');
    const repair = (label, saved, fallback) => {
        try { return selectCodexModel(status, saved); }
        catch {
            // An effort can disappear while the model remains available.
            const replacement = status.models.some(m => m.id === saved.model)
                ? selectCodexModel(status, { model: saved.model }) : fallback;
            changes.push(label + '：' + describe(saved) + ' → ' + (replacement ? describe(replacement) : '跟随全局'));
            return replacement;
        }
    };
    Object.assign(next, repair('全局默认', next, selectCodexModel(status)));
    for (const [key, saved] of Object.entries(next.sessionModelOverrides)) {
        const valid = repair(key, saved, null);
        if (!valid) delete next.sessionModelOverrides[key];
        else if (saved.effort && saved.effort !== valid.effort) next.sessionModelOverrides[key] = valid;
    }
    if (!changes.length) return null;
    // Re-check the exact proposed changes after the user confirms in the UI.
    const id = createHash('sha256').update(JSON.stringify([epoch, mode, changes, next])).digest('hex');
    return { id, changes };
}

// Used by the engine picker, the global model page and per-chat overrides.
// No active settings change until account, model, effort and isolation are verified.
export async function saveCodexSettings(ctx, req, sendJson, patch, { key, bareKey, inherit, maxConcurrentTurns, fromPicker, confirmRepair } = {}) {
    if (req?.headers?.['x-agent-token'] || req?.headers?.['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const { api, cfg } = ctx;
    const previous = api.codex;
    const previousMode = api.backendMode;
    const epoch = ctx.modelSelectionEpoch;
    const next = codexConfig(previous);
    const expires = Date.now() + CODEX_PROBE_MS;
    let selected, timeout;
    try {
        const status = await Promise.race([
            api.probeCodex(null, { applyDefaults: false }),
            new Promise((_, reject) => {
                timeout = setTimeout(() => reject(new Error('Codex 检测超时')), CODEX_PROBE_MS);
            }),
        ]);
        if (fromPicker && patch?.model == null && patch?.effort == null) {
            const repair = proposeCodexRepair(status, next, epoch, previousMode);
            if (repair && repair.id !== confirmRepair) {
                sendJson({ ok: false, codexRepair: repair, error: '部分 Codex 设置已不可用，尚未切换引擎' }, 409);
                return true;
            }
        }
        const resolve = (base, patch) => {
            const model = patch?.model ?? base.model;
            return selectCodexModel(status, {
                model, effort: patch?.effort ?? (model === base.model ? base.effort : undefined),
            });
        };
        Object.assign(next, resolve(next, key ? null : patch));
        if (key) {
            const legacy = key.startsWith('qq:') && bareKey === key.slice(3) ? bareKey : null;
            const existing = next.sessionModelOverrides[key] || (legacy && next.sessionModelOverrides[legacy]) || next;
            if (legacy) delete next.sessionModelOverrides[legacy];
            if (inherit) delete next.sessionModelOverrides[key];
            else next.sessionModelOverrides[key] = resolve(existing, patch);
        }
        if (previousMode !== CODEX_MODE) {
            for (const override of Object.values(next.sessionModelOverrides)) selectCodexModel(status, override);
        }
        selected = (key && next.sessionModelOverrides[key]) || next;
    } catch (err) {
        sendJson({ ok: false, error: safeCodexError(err) + '。未更改原设置。' }, 400);
        return true;
    } finally {
        clearTimeout(timeout);
    }
    if (Date.now() >= expires || req?.aborted || req?.socket?.destroyed) {
        sendJson({ ok: false, error: 'Codex 检测已中止或超时，未更改原设置' }, 408);
        return true;
    }
    if (previous !== api.codex || previousMode !== api.backendMode || api !== ctx.api || epoch !== ctx.modelSelectionEpoch) {
        sendJson({ ok: false, error: '检测期间引擎设置已变，请刷新后重试' }, 409);
        return true;
    }
    const configFile = path.join(ctx.ROOT, 'config.json');
    const file = ctx.readConfigObject(configFile);
    const agy = { backendMode: CODEX_MODE, codex: next, ...(maxConcurrentTurns != null && { maxConcurrentTurns }) };
    const dsh = { provider: CODEX_MODE, model: next.model, reasoningEffort: next.effort };
    file.agy = { ...file.agy, ...agy };
    file.dsh = { ...file.dsh, ...dsh };
    ctx.atomicWriteJson(configFile, file);
    Object.assign(cfg.agy ??= {}, agy);
    cfg.dsh = { ...cfg.dsh, ...dsh };
    api.setCodexConfig(next);
    api.setBackendMode(CODEX_MODE);
    if (maxConcurrentTurns != null) api.setMaxConcurrentTurns(maxConcurrentTurns);
    ctx.modelSelectionEpoch = (Number(ctx.modelSelectionEpoch) || 0) + 1;
    await ctx.checkDsh?.();
    const live = api.getLiveStatus();
    ctx.log?.('控制台：Codex CLI 已启用 ' + selected.model + ' (' + selected.effort + ')' + (key ? ' · ' + key : ''));
    sendJson({
        ok: true, backend: cfg.backend, backendMode: CODEX_MODE, activeBackend: CODEX_MODE,
        provider: CODEX_MODE, codex: live.codex, model: selected.model, reasoningEffort: selected.effort,
        sessionModelOverrides: next.sessionModelOverrides, maxConcurrentTurns: cfg.agy.maxConcurrentTurns,
        ...(key && { key, inherit }), quotaFallbackActive: false,
    });
    return true;
}

export function describeClientConnection(ls) {
    return {
        hostStatus: getClientLsHostStatus(),
        clientLsConnected: Boolean(ls.connected),
        clientLsAddress: ls.address || '',
    };
}
function describeQuota(live) {
    return {
        quotaFallbackActive: Boolean(live.quotaFallbackActive),
        quotaFallbackBackend: live.quotaFallbackBackend || '',
        quotaFallbackReason: live.quotaFallbackReason || '',
        quotaPercent: live.quotaPercent ?? null,
        quotaThresholdPercent: live.quotaThresholdPercent ?? 0,
        quotaSource: live.quotaSource || '',
    };
}
export async function postAgyConfig(route) {
    const { req, sendJson, readBody, api, cfg, ROOT, readConfigObject, ctx, atomicWriteJson, log } = route;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const requested = String(body.backendMode ?? api.backendMode).trim();
    if (api.backendMode === CODEX_MODE && !BRIDGE_BACKEND_MODES.includes(requested)) {
        sendJson({ ok: false, error: '无效的推理引擎' }, 400);
        return true;
    }
    if (requested === CODEX_MODE) {
        const maxConcurrentTurns = body.maxConcurrentTurns !== undefined
            ? normalizeMaxConcurrentTurns(body.maxConcurrentTurns, 2) : undefined;
        return saveCodexSettings(ctx, req, sendJson, body.codex, {
            maxConcurrentTurns, fromPicker: true, confirmRepair: body.confirmCodexRepair,
        });
    }
    const settings = validateAgyPreferences({ api, cfg, ROOT, readConfigObject, sendJson }, body);
    if (!settings)
        return true;
    const { prevBackendMode, nextBackendMode, configFile, file, rawBin, nextIsoEnabled, normalizedCustomPath, effectiveBotHome, defaultIsoHome, } = settings;
    const prevExtCfg = api.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi);
    const nextExtCfg = body.externalApi && typeof body.externalApi === 'object' && !Array.isArray(body.externalApi)
        ? normalizeExternalApiConfig(body.externalApi, prevExtCfg)
        : prevExtCfg;
    if (nextExtCfg.openaiApiKey)
        ctx.rememberProtectedCredential?.(nextExtCfg.openaiApiKey);
    if (nextExtCfg.geminiApiKey)
        ctx.rememberProtectedCredential?.(nextExtCfg.geminiApiKey);
    const resolvedBin = ctx.safeResolveAgyBinary(rawBin);
    const nextAgy = {
        ...(file.agy ?? {}),
        backendMode: nextBackendMode,
        binaryPath: rawBin,
        botAgyHomeEnabled: nextIsoEnabled,
        botAgyHomePath: normalizedCustomPath,
        botAgyHome: effectiveBotHome,
        externalApi: nextExtCfg,
    };
    if (body.maxConcurrentTurns !== undefined) {
        const nextMax = normalizeMaxConcurrentTurns(body.maxConcurrentTurns, 2);
        nextAgy.maxConcurrentTurns = nextMax;
        if (!cfg.agy || typeof cfg.agy !== 'object')
            cfg.agy = {};
        cfg.agy.maxConcurrentTurns = nextMax;
        api.setMaxConcurrentTurns?.(nextMax);
    }
    const { activeDshProvider, activeDshModel } = selectDshModel(nextBackendMode, nextExtCfg, cfg);
    const restoreEffort = prevBackendMode === 'codex-cli'
        ? { reasoningEffort: isExternalChatBackendMode(nextBackendMode) ? 'none' : cfg.agy?.effort || 'low' } : {};
    file.agy = nextAgy;
    file.dsh = { ...(file.dsh ?? {}), provider: activeDshProvider, model: activeDshModel, ...restoreEffort };
    atomicWriteJson(configFile, file);
    if (!cfg.agy || typeof cfg.agy !== 'object')
        cfg.agy = {};
    cfg.agy.backendMode = nextBackendMode;
    cfg.agy.binaryPath = resolvedBin;
    cfg.agy.botAgyHomeEnabled = nextIsoEnabled;
    cfg.agy.botAgyHomePath = normalizedCustomPath;
    cfg.agy.botAgyHome = effectiveBotHome;
    cfg.agy.externalApi = nextExtCfg;
    cfg.dsh = { ...(cfg.dsh ?? {}), provider: activeDshProvider, model: activeDshModel, ...restoreEffort };
    api.setExternalApiConfig?.(nextExtCfg, { replace: true });
    api.setBackendMode(nextBackendMode);
    api.binaryPath = resolvedBin;
    api.setBotAgyHome?.(effectiveBotHome);
    if (prevBackendMode !== nextBackendMode ||
        prevExtCfg.openaiModel !== nextExtCfg.openaiModel ||
        prevExtCfg.geminiModel !== nextExtCfg.geminiModel) {
        ctx.modelSelectionEpoch = (Number(ctx.modelSelectionEpoch) || 0) + 1;
    }
    let credentialSync = null;
    if (nextIsoEnabled && effectiveBotHome && body.autoSyncCredentials === true) {
        const existingCreds = inspectBotAgyHomeCredentials(effectiveBotHome);
        if (!existingCreds.interactiveOnly && (!existingCreds.hasCredentials || body.syncCredentials === true)) {
            const syncRes = syncBotAgyHomeCredentials({
                targetHomeDir: effectiveBotHome,
                dataDir: ROOT,
                workspaceDir: cfg.agy?.workspaceDir || path.join(ROOT, 'cat-workspace'),
            });
            if (syncRes.ok) {
                credentialSync = {
                    syncedCount: syncRes.syncedCount,
                    hasCredentials: syncRes.hasCredentials,
                    desktopHasCredentials: syncRes.desktopHasCredentials,
                    syncedAt: syncRes.syncedAt,
                };
                log(`控制台：已为独立隔离目录同步桌面端登录凭据 (synced=${syncRes.syncedCount}, hasCreds=${syncRes.hasCredentials})`);
            }
        }
    }
    const ls = await api.refreshClientLsStatus({ force: true });
    await api.refreshQuotaFallbackState?.({ force: true });
    await ctx.checkDsh();
    const live = api.getLiveStatus?.() || {};
    const targetHomeForStatus = effectiveBotHome || defaultIsoHome;
    const targetCreds = inspectBotAgyHomeCredentials(targetHomeForStatus);
    const desktopCreds = inspectBotAgyHomeCredentials(os.homedir());
    const loginCommand = buildIsolatedAgyLoginCommand({
        binaryPath: resolvedBin || rawBin || '',
        botAgyHome: targetHomeForStatus,
    });
    log(`控制台：已更新 AI 推理引擎 -> mode=${nextBackendMode}, active=${live.backend}, isolatedHome=${nextIsoEnabled ? 'on' : 'off'}, clientLs=${ls.connected ? ls.address : 'offline'}, cli=${live.binaryExists ? 'ready' : 'missing'}, quota=${live.quotaPercent ?? 'n/a'}%/${live.quotaThresholdPercent ?? 0}%`);
    sendJson({
        ok: true,
        backendMode: nextBackendMode,
        activeBackend: live.backend,
        ...describeClientConnection(ls),
        binaryPath: rawBin,
        resolvedBinaryPath: live.binaryPath || resolvedBin,
        configuredPath: rawBin,
        binaryExists: Boolean(live.binaryExists),
        maxConcurrentTurns: cfg.agy.maxConcurrentTurns ?? 2,
        externalApi: maskExternalApiConfig(nextExtCfg),
        ...describeQuota(live),
        botAgyHomeEnabled: nextIsoEnabled,
        botAgyHome: effectiveBotHome,
        botAgyHomePath: normalizedCustomPath,
        botAgyHomeDefault: defaultIsoHome,
        credentialSync,
        botAgyHomeStatus: describeHome(nextIsoEnabled, effectiveBotHome, targetHomeForStatus, targetCreds, desktopCreds, loginCommand),
    });
    return true;
}
export async function postAgyExternalTest({ req, sendJson, readBody, api, cfg, ctx, url, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const prevExt = api.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi);
    const draftSrc = body?.externalApi && typeof body.externalApi === 'object' && !Array.isArray(body.externalApi)
        ? body.externalApi
        : body || {};
    const mergedExt = normalizeExternalApiConfig(draftSrc, prevExt);
    const rawProv = String(body?.provider ||
        draftSrc?.provider ||
        (api.backendMode === 'gemini-api' ? 'gemini-api' : 'openai-compat')).trim();
    const provider = rawProv === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    const fetchFn = ctx.proxyAwareFetch || ctx.fetchImpl || fetch;
    // 只读模型目录，不依赖旧模型可用，也不发起计费的对话请求。
    if (url.pathname === '/api/agy/external-models' ||
        (body?.modelsOnly === true && provider === 'openai-compat')) {
        const result = await probeExternalChatModels(mergedExt, provider, {
            fetchImpl: fetchFn,
            timeoutMs: 6000,
        });
        sendJson({ ok: result.probed, models: result.probed ? result.models : [] }, 200);
        return true;
    }
    const testRes = await testExternalChatConnectivity(mergedExt, provider, {
        fetchImpl: fetchFn,
        timeoutMs: 15_000,
    });
    let models = undefined;
    if (testRes.ok && body?.probeModels === true) {
        const probed = await probeExternalChatModels(mergedExt, provider, {
            fetchImpl: fetchFn,
            timeoutMs: 6000,
        });
        models = probed.models;
    }
    sendJson({
        ...testRes,
        ...(models ? { models } : {}),
        externalApi: maskExternalApiConfig(mergedExt),
    }, 200);
    return true;
}
export async function postAgyBotHomeSync({ req, sendJson, readBody, cfg, ROOT, api, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const iso = resolveEffectiveBotAgyHome(cfg.agy || {}, { dataDir: ROOT });
    const rawTarget = body?.botAgyHomePath !== undefined
        ? String(body.botAgyHomePath ?? '').trim()
        : iso.effectiveHome || iso.customPath || '';
    const targetCandidate = rawTarget || iso.defaultHome;
    const syncRes = syncBotAgyHomeCredentials({
        targetHomeDir: targetCandidate,
        dataDir: ROOT,
        workspaceDir: cfg.agy?.workspaceDir || path.join(ROOT, 'cat-workspace'),
    });
    if (!syncRes.ok) {
        sendJson({ ok: false, error: syncRes.error || '凭据同步失败' }, 400);
        return true;
    }
    if (api.botAgyHome && path.resolve(api.botAgyHome) === path.resolve(syncRes.targetHomeDir)) {
        api._modelsCache = null;
        api._modelsFetchedAt = 0;
        for (const [sid, entry] of [...(api._warmPool?.entries?.() || [])]) {
            if (!entry?.busy)
                api._closeWarmProcess?.(sid);
        }
    }
    const targetCreds = inspectBotAgyHomeCredentials(syncRes.targetHomeDir);
    const desktopCreds = inspectBotAgyHomeCredentials(os.homedir());
    const live = api.getLiveStatus?.() || {};
    const loginCommand = buildIsolatedAgyLoginCommand({
        binaryPath: live.binaryPath || cfg.agy?.binaryPath || '',
        botAgyHome: syncRes.targetHomeDir,
    });
    log(`控制台：手动同步桌面端登录凭据至 botAgyHome (files=${syncRes.syncedCount}, hasCredentials=${syncRes.hasCredentials})`);
    sendJson({
        ok: true,
        syncedCount: syncRes.syncedCount,
        syncedFiles: syncRes.syncedFiles,
        syncedAt: syncRes.syncedAt,
        hasCredentials: syncRes.hasCredentials,
        desktopHasCredentials: syncRes.desktopHasCredentials,
        botAgyHomeStatus: {
            isolated: iso.enabled,
            effectiveHome: iso.effectiveHome,
            targetHome: syncRes.targetHomeDir,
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
    });
    return true;
}
export async function postAgyBotHomeLogin({ req, sendJson, readBody, cfg, ROOT, api, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const iso = resolveEffectiveBotAgyHome(cfg.agy || {}, { dataDir: ROOT });
    const rawTarget = body?.botAgyHomePath !== undefined
        ? String(body.botAgyHomePath ?? '').trim()
        : iso.effectiveHome || iso.customPath || '';
    const check = validateSafeBotAgyHomePath(rawTarget || iso.defaultHome, {
        dataDir: ROOT,
        workspaceDir: cfg.agy?.workspaceDir || path.join(ROOT, 'cat-workspace'),
    });
    if (!check.ok || !check.value) {
        sendJson({ ok: false, error: check.error || '隔离目录路径无效' }, 400);
        return true;
    }
    const targetHome = check.value;
    await fs.promises.mkdir(path.join(targetHome, '.gemini'), { recursive: true, mode: 0o700 });
    const live = api.getLiveStatus?.() || {};
    const binPath = live.binaryPath || cfg.agy?.binaryPath || '';
    const loginCommand = buildIsolatedAgyLoginCommand({
        binaryPath: binPath,
        botAgyHome: targetHome,
    });
    if (!live.binaryExists || !binPath) {
        sendJson({
            ok: false,
            error: '未检测到本机 agy CLI 可执行文件，请先安装 agy CLI 或在上方填写路径',
            loginCommand,
        }, 400);
        return true;
    }
    let launched = false;
    try {
        if (process.platform === 'win32') {
            const winSpec = buildWindowsDetachedLoginSpawnSpec(loginCommand);
            spawnDetached(winSpec.command, winSpec.args, winSpec.options).unref();
            launched = true;
        }
        else if (process.platform === 'darwin') {
            const osaScript = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(loginCommand)}\nend tell`;
            spawnDetached('osascript', ['-e', osaScript], {
                detached: true,
                stdio: 'ignore',
            }).unref();
            launched = true;
        }
    }
    catch {
        launched = false;
    }
    log(`控制台：请求在隔离目录拉起终端引导 agy login (launched=${launched})`);
    sendJson({
        ok: true,
        launched,
        fallbackCopy: !launched,
        targetHome,
        loginCommand,
    });
    return true;
}
function validateAgyPreferences({ api, cfg, ROOT, readConfigObject, sendJson, }, body) {
    const validModes = BRIDGE_BACKEND_MODES;
    const prevBackendMode = api.backendMode || cfg.agy?.backendMode || 'auto';
    const nextBackendMode = validModes.includes(String(body.backendMode || '').trim())
        ? String(body.backendMode).trim()
        : prevBackendMode;
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    const savedFileBin = String(file.agy?.binaryPath ?? '').trim();
    const rawBin = body.binaryPath !== undefined ? String(body.binaryPath ?? '').trim() : savedFileBin;
    const requiresExistingBin = nextBackendMode === 'agy-cli' && Boolean(rawBin && /[\\/]/.test(rawBin));
    const binCheck = validateSafeAgyBinaryPath(rawBin, { checkExists: requiresExistingBin });
    if (!binCheck.ok) {
        sendJson({ ok: false, error: binCheck.error }, 400);
        return null;
    }
    const prevIso = resolveEffectiveBotAgyHome(cfg.agy || {}, { dataDir: ROOT });
    const defaultIsoHome = resolveDefaultBotAgyHome(ROOT);
    let nextIsoEnabled = prevIso.enabled;
    if (body.botAgyHomeEnabled !== undefined) {
        nextIsoEnabled = Boolean(body.botAgyHomeEnabled);
    }
    else if (body.botAgyHome !== undefined && body.botAgyHomePath === undefined) {
        nextIsoEnabled = Boolean(String(body.botAgyHome ?? '').trim());
    }
    let rawCustomHome = prevIso.customPath;
    if (body.botAgyHomePath !== undefined) {
        rawCustomHome = String(body.botAgyHomePath ?? '').trim();
    }
    else if (body.botAgyHome !== undefined) {
        rawCustomHome = String(body.botAgyHome ?? '').trim();
    }
    const homeCheck = validateSafeBotAgyHomePath(rawCustomHome, {
        dataDir: ROOT,
        workspaceDir: cfg.agy?.workspaceDir || path.join(ROOT, 'cat-workspace'),
    });
    if (!homeCheck.ok) {
        sendJson({ ok: false, error: homeCheck.error }, 400);
        return null;
    }
    const normalizedCustomPath = homeCheck.value && homeCheck.value !== defaultIsoHome ? rawCustomHome : '';
    const effectiveBotHome = nextIsoEnabled ? homeCheck.value || defaultIsoHome : '';
    return {
        prevBackendMode,
        nextBackendMode,
        configFile,
        file,
        rawBin,
        nextIsoEnabled,
        normalizedCustomPath,
        effectiveBotHome,
        defaultIsoHome,
    };
}
function selectDshModel(nextBackendMode, nextExtCfg, cfg) {
    const extModeActive = isExternalChatBackendMode(nextBackendMode);
    const activeDshProvider = extModeActive ? nextBackendMode : 'antigravity';
    const activeDshModel = nextBackendMode === 'openai-compat'
        ? nextExtCfg.openaiModel
        : nextBackendMode === 'gemini-api'
            ? nextExtCfg.geminiModel
            : cfg.agy?.model || DEFAULT_AGY_MODEL;
    return { activeDshProvider, activeDshModel };
}
function describeHome(nextIsoEnabled, effectiveBotHome, targetHomeForStatus, targetCreds, desktopCreds, loginCommand) {
    return {
        isolated: nextIsoEnabled,
        effectiveHome: effectiveBotHome,
        targetHome: targetHomeForStatus,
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
    };
}
