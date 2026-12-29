import { fallbackChannel } from '../runtime-error-telemetry.js';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { CODE_ROOT, resolveDataDir } from '../runtime-paths.js';
import { DAEMON_PRODUCT_DIRS, resolveGeminiRootDirs } from '../client-ls/transcript-and-trajectory.js';
import { createClientConversationArchiver } from '../client-ls/conversation-archiver.js';
import { extractConversationId } from './client-models.js';
import { DEFAULT_ONEBOT_SERVER, isPermissionFailure, isFields, } from './client-session-support.js';
import { createSessionCatalog, createMcpReadiness } from './client-session-catalog.js';
import { createSessionTrajectoryProbe, createClientHealthChecks, createClientQuotaReader } from './client-session-probes.js';
import { createConversationStarter } from './client-session-conversation.js';
function createSessionSetup({ callClientLsRpc, discoverClientLanguageServer, fetchClientCascadeModelCatalog, buildCascadeConfigForModel, ensureOnebotMcpReady, setClientConversationArchived, registerSandboxFn, unregisterSandboxFn, }) {
    async function prewarmClientLsSessionEnv({ fetchImpl = fetch, homeDir = os.homedir(), log = () => { } } = {}) {
        const endpoint = await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
        if (!endpoint?.address) {
            return { ok: false, address: '', mcpReady: false };
        }
        const [mcpRes] = await Promise.all([
            ensureOnebotMcpReady(endpoint, { fetchImpl, log, forceRefresh: false }).catch(() => ({
                ready: false,
                serverName: DEFAULT_ONEBOT_SERVER,
            })),
            fetchClientCascadeModelCatalog(endpoint, { force: false, fetchImpl }).catch(() => null),
        ]);
        return {
            ok: true,
            address: endpoint.address,
            mcpReady: Boolean(mcpRes?.ready),
            serverName: mcpRes?.serverName || DEFAULT_ONEBOT_SERVER,
        };
    }
    async function createStandbyClientLsCascade({ stateDir = '', sessionKey = '', model = 'flash', registerSandbox = true, customTitle = '', customTags = null, archiveConversation = true, fetchImpl = fetch, homeDir = os.homedir(), log = () => { }, } = {}) {
        const endpoint = await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
        if (!endpoint?.address) {
            return { ok: false, reason: 'ls_not_found', cascadeId: '' };
        }
        const [mcpRes, resolvedCascadeCfg] = await Promise.all([
            ensureOnebotMcpReady(endpoint, { fetchImpl, log, forceRefresh: false }).catch(() => ({
                ready: false,
                serverName: DEFAULT_ONEBOT_SERVER,
            })),
            buildCascadeConfigForModel(endpoint, model, { fetchImpl }).catch(() => null),
        ]);
        const shouldRegisterSandbox = registerSandbox !== false;
        const standbyTitle = String(customTitle || '').trim() ||
            (shouldRegisterSandbox
                ? sessionKey
                    ? `[QQ猫猫] ${sessionKey}`
                    : '[QQ猫猫] 会话'
                : sessionKey
                    ? `[远程任务预热] ${sessionKey}`
                    : '[远程任务预热] 会话');
        const standbyTags = Array.isArray(customTags) && customTags.length > 0 ? customTags : shouldRegisterSandbox ? ['qq-cat', 'standby'] : ['im-task', 'standby'];
        for (const srcEnum of ['CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT', 'CORTEX_TRAJECTORY_SOURCE_IDE']) {
            try {
                const started = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/StartCascade', { source: srcEnum }, 10_000, fetchImpl);
                const casId = extractConversationId(started);
                if (!casId)
                    continue;
                if (stateDir) {
                    if (shouldRegisterSandbox)
                        registerSandboxFn(stateDir, casId);
                    else
                        unregisterSandboxFn(stateDir, casId);
                }
                await setClientConversationArchived(endpoint, casId, archiveConversation !== false, {
                    title: standbyTitle,
                    tags: standbyTags,
                    fetchImpl,
                    log,
                }).catch((cause) => fallbackChannel.publish('v5.client-session:fallback:createStandbyClientLsCascade.setClientConversationArchived', cause));
                return {
                    ok: true,
                    cascadeId: casId,
                    endpointAddress: endpoint.address,
                    requestedModel: model || 'flash',
                    resolvedModelId: resolvedCascadeCfg?.resolvedModelId || model || 'flash',
                    cascadeConfig: resolvedCascadeCfg?.cascadeConfig || null,
                    serverName: mcpRes?.serverName || DEFAULT_ONEBOT_SERVER,
                    createdAt: Date.now(),
                };
            }
            catch (error) {
                if (isPermissionFailure(error))
                    return { ok: false, reason: 'permission_denied', cascadeId: '' };
            }
        }
        return { ok: false, reason: 'start_cascade_failed', cascadeId: '' };
    }
    return { prewarmClientLsSessionEnv, createStandbyClientLsCascade };
}
// Each host owns its model, readiness and pending RPC caches.
export function createClientSessionApi({ createTransportProbe, callClientLsRpc, discoverClientLanguageServer, ensureClientLsSlimMcpConfigSynced, }) {
    let registerSandboxFn = () => { };
    let unregisterSandboxFn = () => false;
    function bindSandboxRegistrationHandlers({ registerCatClientConversation, unregisterCatClientConversation, } = {}) {
        if (typeof registerCatClientConversation === 'function') {
            registerSandboxFn = registerCatClientConversation;
        }
        if (typeof unregisterCatClientConversation === 'function') {
            unregisterSandboxFn = unregisterCatClientConversation;
        }
    }
    const transport = { callClientLsRpc, discoverClientLanguageServer };
    const createTrajectoryProbe = createSessionTrajectoryProbe({ ...transport, createTransportProbe });
    const { fetchClientCascadeModelCatalog, buildCascadeConfigForModel, probeClientLsAvailableModels, rememberDiscoveredModels } = createSessionCatalog(transport);
    const { ensureOnebotMcpReady, getCachedOnebotMcpServerName } = createMcpReadiness(callClientLsRpc);
    const { writeConversationAnnotations, setClientConversationArchived, archiveClientConversationOnEndpoint, archiveClientConversationQuietly, pruneRotatedArchiveQuietly, } = createClientConversationArchiver({
        callClientLsRpc,
        discoverClientLanguageServer,
    });
    const { refreshClientLsOnebotMcp, probeClientLsSpeedupHealth } = createClientHealthChecks({
        discoverClientLanguageServer,
        ensureClientLsSlimMcpConfigSynced,
        ensureOnebotMcpReady,
        callClientLsRpc,
    });
    const starter = {
        ...transport,
        buildCascadeConfigForModel,
        registerSandboxFn: (dir, id) => registerSandboxFn(dir, id),
        unregisterSandboxFn: (dir, id) => unregisterSandboxFn(dir, id),
    };
    const { prewarmClientLsSessionEnv, createStandbyClientLsCascade } = createSessionSetup({
        ...starter,
        fetchClientCascadeModelCatalog,
        ensureOnebotMcpReady,
        setClientConversationArchived,
    });
    const createClientConversationWithFallback = createConversationStarter({ ...starter, rememberDiscoveredModels });
    const { fetchClientLsQuotaSummary } = createClientQuotaReader({ callClientLsRpc });
    return {
        createTrajectoryProbe,
        bindSandboxRegistrationHandlers,
        fetchClientCascadeModelCatalog,
        buildCascadeConfigForModel,
        probeClientLsAvailableModels,
        getCachedOnebotMcpServerName,
        ensureOnebotMcpReady,
        prewarmClientLsSessionEnv,
        createStandbyClientLsCascade,
        refreshClientLsOnebotMcp,
        probeClientLsSpeedupHealth,
        createClientConversationWithFallback,
        fetchClientLsQuotaSummary,
        writeConversationAnnotations,
        setClientConversationArchived,
        archiveClientConversationOnEndpoint,
        archiveClientConversationQuietly,
        pruneRotatedArchiveQuietly,
    };
}
export function ensureClientLsSlimMcpConfigSynced({ homeDir = os.homedir(), pluginDirs = [], extraMcpConfigPaths = [], log = () => { }, } = {}) {
    const candidates = new Set();
    for (const p of extraMcpConfigPaths) {
        if (p && typeof p === 'string')
            candidates.add(path.resolve(p));
    }
    for (const dir of pluginDirs) {
        if (dir && typeof dir === 'string')
            candidates.add(path.resolve(dir, 'mcp_config.json'));
    }
    if (homeDir && typeof homeDir === 'string') {
        for (const geminiRoot of resolveGeminiRootDirs(homeDir)) {
            candidates.add(path.join(geminiRoot, 'config', 'plugins', 'agy-hakimipara', 'mcp_config.json'));
            for (const prod of DAEMON_PRODUCT_DIRS) {
                candidates.add(path.join(geminiRoot, prod, 'mcp_config.json'));
            }
        }
    }
    const patchedPaths = [];
    const shimScript = path.join(CODE_ROOT, 'src', 'mcp-qq-file-bridge-shim.mjs');
    let shimExists;
    let checkedCount = 0;
    for (const cfgFile of candidates) {
        try {
            if (!fs.existsSync(cfgFile))
                continue;
            checkedCount += 1;
            const rawText = fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '');
            const parsed = JSON.parse(rawText);
            if (!isFields(parsed))
                continue;
            const servers = parsed?.mcpServers;
            if (!isFields(servers))
                continue;
            let dirty = false;
            for (const [srvKey, srvVal] of Object.entries(servers)) {
                if (!isFields(srvVal))
                    continue;
                const isOnebotKey = /(?:^|[_:/-])onebot$/i.test(srvKey);
                const isFileBridgeKey = /(?:^|[_:/-])qq-file-bridge$/i.test(srvKey);
                if (!isOnebotKey && !isFileBridgeKey)
                    continue;
                const argsArr = Array.isArray(srvVal.args) ? srvVal.args.map(String) : [];
                if (isFileBridgeKey) {
                    const targetsRawBridge = argsArr.some((a) => /qq-file-bridge[\\/]mcp[\\/]mcp-server\.mjs$/i.test(a));
                    if (targetsRawBridge && (shimExists ??= fs.existsSync(shimScript))) {
                        srvVal.args = [shimScript];
                        const curFbEnv = isFields(srvVal.env) ? srvVal.env : {};
                        if (!String(curFbEnv.QQ_CAT_DATA_DIR || '').trim()) {
                            srvVal.env = { ...curFbEnv, QQ_CAT_DATA_DIR: resolveDataDir() };
                        }
                        dirty = true;
                    }
                    continue;
                }
                const targetsOnebotSafe = argsArr.some((a) => /(?:^|[\\/])mcp-onebot-safe\.js$/i.test(a));
                if (!targetsOnebotSafe)
                    continue;
                const curEnv = isFields(srvVal.env) ? srvVal.env : {};
                if (!String(curEnv.QQ_MCP_HOST || '').trim()) {
                    srvVal.env = { ...curEnv, QQ_MCP_HOST: 'client-ls' };
                    dirty = true;
                }
            }
            if (dirty) {
                const tmpFile = `${cfgFile}.slim-${process.pid}.tmp`;
                fs.writeFileSync(tmpFile, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
                fs.renameSync(tmpFile, cfgFile);
                patchedPaths.push(cfgFile);
                log(`[client-ls] ⚡ 已自动为旧版 MCP 配置补齐 QQ_MCP_HOST=client-ls: ${cfgFile}`);
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:write:ensureClientLsSlimMcpConfigSynced.writeFileSync', cause);
        }
    }
    return { checkedCount, patchedPaths };
}
