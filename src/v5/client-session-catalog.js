import { fallbackChannel } from '../runtime-error-telemetry.js';
import os from 'node:os';
import { filterAccessibleClientModels, formatClientModelDisplayName } from './client-models.js';
import { DEFAULT_ONEBOT_SERVER } from './client-session-support.js';
const ONEBOT_MCP_CHECK_TTL_MS = 3 * 60_000;
function slugifyModelLabel(label) {
    return String(label || '')
        .trim()
        .toLowerCase()
        .replace(/[\(\[（【]\s*(low|medium|high|xhigh|max)\s*[\)\]）】]/gi, '-$1')
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
}
function shareStartupProbe(pending, endpoint, fetchImpl, load) {
    const hit = pending.get(endpoint);
    if (hit?.fetchImpl === fetchImpl)
        return hit.promise;
    const promise = load().finally(() => {
        if (pending.get(endpoint)?.promise === promise)
            pending.delete(endpoint);
    });
    pending.set(endpoint, { fetchImpl, promise });
    return promise;
}
function catalogLabels(cfg) {
    const allowedSortLabels = new Set();
    for (const sort of Array.isArray(cfg.clientModelSorts) ? cfg.clientModelSorts : []) {
        for (const group of Array.isArray(sort?.groups) ? sort.groups : []) {
            for (const label of Array.isArray(group?.modelLabels) ? group.modelLabels : []) {
                if (typeof label === 'string' && label.trim())
                    allowedSortLabels.add(label.trim());
            }
        }
    }
    return allowedSortLabels;
}
function catalogCandidates(cfg, user) {
    const status = user?.response ?? user;
    const userTeamsTier = String(status?.userStatus?.planStatus?.planInfo?.teamsTier || status?.planStatus?.planInfo?.teamsTier || '').trim();
    const configured = Array.isArray(cfg.clientModelConfigs) ? cfg.clientModelConfigs : [];
    const fallback = cfg.defaultOverrideModelConfig;
    // A server-declared default can supply its own ID when a host omits the
    // directory. Never guess an ID from an opaque modelOrAlias placeholder.
    const entries = !configured.length && fallback?.modelId ? [fallback] : configured;
    return filterAccessibleClientModels(entries, { userTeamsTier, allowedSortLabels: catalogLabels(cfg), allowUnfilteredFallback: false });
}
function createCatalogCache(callClientLsRpc) {
    let cachedProbedModels = null;
    let cachedDefaultModelOrAlias = null;
    let cachedProbedAddress = '';
    let cachedProbedAt = 0;
    const PROBED_MODELS_TTL_MS = 5 * 60_000;
    const catalogProbes = new WeakMap();
    async function fetchClientCascadeModelCatalog(endpoint, { force = false, fetchImpl = fetch } = {}) {
        if (!endpoint)
            return { models: [], defaultModelOrAlias: null };
        const now = Date.now();
        if (!force && cachedProbedModels && cachedProbedAddress === endpoint.address && now - cachedProbedAt < PROBED_MODELS_TTL_MS) {
            return {
                models: cachedProbedModels.map((m) => ({ ...m })),
                defaultModelOrAlias: cachedDefaultModelOrAlias,
            };
        }
        const load = () => readModelCatalog(endpoint, fetchImpl);
        return force ? load() : shareStartupProbe(catalogProbes, endpoint, fetchImpl, load);
    }
    async function readModelCatalog(endpoint, fetchImpl) {
        try {
            const [response, userRes] = await Promise.all([
                callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData', {}, 4000, fetchImpl),
                callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetUserStatus', {}, 2500, fetchImpl).catch(() => null),
            ]);
            const cfg = response?.response ?? response ?? {};
            const list = catalogCandidates(cfg, userRes);
            const defaultMoa = cfg?.defaultOverrideModelConfig?.modelOrAlias && typeof cfg.defaultOverrideModelConfig.modelOrAlias === 'object'
                ? cfg.defaultOverrideModelConfig.modelOrAlias
                : null;
            const seen = new Set();
            const models = [];
            for (const item of list) {
                const label = String(item?.label || '').trim();
                const rawId = String(item?.modelId || '').trim() || slugifyModelLabel(label);
                if (!rawId || !/^[A-Za-z0-9._:/-]+$/.test(rawId))
                    continue;
                if (rawId.toLowerCase() === 'gemini-pro-orchestrator-argon')
                    continue;
                if (/-tiered-(?:low|medium|high|xhigh|max)$/i.test(rawId))
                    continue;
                if (seen.has(rawId))
                    continue;
                seen.add(rawId);
                const name = label || formatClientModelDisplayName(rawId);
                const modelOrAlias = item?.modelOrAlias && typeof item.modelOrAlias === 'object' ? item.modelOrAlias : null;
                models.push({ id: rawId, name, modelOrAlias });
            }
            if (models.length > 0 || defaultMoa) {
                cachedProbedModels = models;
                cachedDefaultModelOrAlias = defaultMoa || models.find((m) => m.modelOrAlias)?.modelOrAlias || null;
                cachedProbedAddress = endpoint.address;
                cachedProbedAt = Date.now();
                return {
                    models: models.map((m) => ({ ...m })),
                    defaultModelOrAlias: cachedDefaultModelOrAlias,
                };
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:fallback:readModelCatalog.all', cause);
            return { models: [], defaultModelOrAlias: null, failed: true };
        }
        return { models: [], defaultModelOrAlias: null };
    }
    function rememberDiscoveredModels(activeEndpoint, discoveredIds) {
        if (discoveredIds.length > 0) {
            const prevMoaMap = new Map((Array.isArray(cachedProbedModels) ? cachedProbedModels : [])
                .filter((m) => m && m.id && m.modelOrAlias)
                .map((m) => [m.id.toLowerCase(), m.modelOrAlias]));
            cachedProbedModels = discoveredIds.map((id) => ({
                id,
                name: formatClientModelDisplayName(id),
                modelOrAlias: prevMoaMap.get(id.toLowerCase()) || null,
            }));
            cachedProbedAddress = activeEndpoint.address;
            cachedProbedAt = Date.now();
        }
    }
    return {
        fetchClientCascadeModelCatalog,
        rememberDiscoveredModels,
        get cachedProbedAddress() {
            return cachedProbedAddress;
        },
        get cachedProbedAt() {
            return cachedProbedAt;
        },
    };
}
export function createSessionCatalog({ callClientLsRpc, discoverClientLanguageServer, }) {
    const cache = createCatalogCache(callClientLsRpc);
    const { fetchClientCascadeModelCatalog, rememberDiscoveredModels } = cache;
    const CASCADE_CONFIG_CACHE = new Map();
    const CASCADE_CONFIG_TTL_MS = 10 * 60_000;
    async function buildCascadeConfigForModel(endpoint, requestedModel, { preferDefault = false, fetchImpl = fetch } = {}) {
        const req = String(requestedModel || '')
            .trim()
            .toLowerCase();
        const addrKey = String(endpoint?.address || '');
        const cacheKey = `${addrKey}::${req}::${preferDefault ? '1' : '0'}`;
        if (addrKey && cache.cachedProbedAddress === addrKey && cache.cachedProbedAt > 0) {
            const hit = CASCADE_CONFIG_CACHE.get(cacheKey);
            if (hit && hit.probedStamp === cache.cachedProbedAt && Date.now() - hit.cachedAt < CASCADE_CONFIG_TTL_MS) {
                return hit.value;
            }
        }
        const { models, defaultModelOrAlias } = await fetchClientCascadeModelCatalog(endpoint, {
            force: false,
            fetchImpl,
        });
        let chosen = null;
        if (!preferDefault && models.length > 0) {
            chosen = models.find((m) => m.id.toLowerCase() === req || slugifyModelLabel(m.name) === req) || null;
            if (!chosen && req.includes('flash')) {
                chosen =
                    models.find((m) => /flash/i.test(m.id) && !/lite/i.test(m.id) && m.modelOrAlias) ||
                        models.find((m) => /flash/i.test(m.id) && m.modelOrAlias) ||
                        null;
            }
            if (!chosen && req.includes('opus')) {
                chosen = models.find((m) => /opus/i.test(m.id) && m.modelOrAlias) || null;
            }
            if (!chosen && req.includes('sonnet')) {
                chosen = models.find((m) => /sonnet/i.test(m.id) && m.modelOrAlias) || null;
            }
            if (!chosen && /(?:pro|neon|carbon|hydrogen|orchestrator)/i.test(req)) {
                const effMatch = req.match(/-(low|medium|high|xhigh|max)$/);
                const suffix = '-' + (effMatch?.[1] ?? 'medium');
                chosen =
                    models.find((m) => m.id.toLowerCase().endsWith(suffix) && /gemini/i.test(m.id) && m.modelOrAlias) ||
                        models.find((m) => /(?:pro|neon|carbon|hydrogen)/i.test(m.id) && m.modelOrAlias) ||
                        null;
            }
        }
        const moa = chosen?.modelOrAlias || defaultModelOrAlias || models.find((m) => m.modelOrAlias)?.modelOrAlias || null;
        if (!moa)
            return null;
        const resolvedValue = {
            resolvedModelId: chosen?.id || requestedModel || 'default',
            cascadeConfig: {
                plannerConfig: {
                    conversational: { agenticMode: true },
                    requestedModel: moa,
                },
            },
        };
        if (addrKey) {
            CASCADE_CONFIG_CACHE.set(cacheKey, {
                value: resolvedValue,
                cachedAt: Date.now(),
                probedStamp: cache.cachedProbedAt,
            });
            if (CASCADE_CONFIG_CACHE.size > 64) {
                const oldest = CASCADE_CONFIG_CACHE.keys().next().value;
                if (oldest)
                    CASCADE_CONFIG_CACHE.delete(oldest);
            }
        }
        return resolvedValue;
    }
    async function probeClientLsAvailableModels({ force = false, fetchImpl = fetch, homeDir = os.homedir(), log } = {}) {
        const endpoint = await discoverClientLanguageServer({ force, fetchImpl, homeDir });
        if (!endpoint) {
            log?.('[client-ls] models unavailable');
            return [];
        }
        const { models, failed } = await fetchClientCascadeModelCatalog(endpoint, { force, fetchImpl });
        const stage = failed ? 'rpc_failed' : models.length ? 'ready' : 'empty';
        log?.(`[client-ls] models ${stage} count=${models.length}`);
        return models.map(({ id, name }) => ({ id, name }));
    }
    return { fetchClientCascadeModelCatalog, rememberDiscoveredModels, buildCascadeConfigForModel, probeClientLsAvailableModels };
}
export function createMcpReadiness(callClientLsRpc) {
    const mcpProbes = new WeakMap();
    let cachedOnebotMcp = { address: '', serverName: DEFAULT_ONEBOT_SERVER, ready: false, checkedAt: 0 };
    function getCachedOnebotMcpServerName(endpointAddress = '') {
        return cachedOnebotMcp.address === endpointAddress && cachedOnebotMcp.serverName ? cachedOnebotMcp.serverName : DEFAULT_ONEBOT_SERVER;
    }
    async function ensureOnebotMcpReady(endpoint, { fetchImpl = fetch, log = () => { }, forceRefresh = false } = {}) {
        if (!endpoint?.address) {
            return { serverName: DEFAULT_ONEBOT_SERVER, ready: false, refreshed: false };
        }
        const now = Date.now();
        if (!forceRefresh &&
            cachedOnebotMcp.address === endpoint.address &&
            cachedOnebotMcp.ready &&
            now - cachedOnebotMcp.checkedAt < ONEBOT_MCP_CHECK_TTL_MS) {
            return { serverName: cachedOnebotMcp.serverName, ready: true, refreshed: false };
        }
        const load = () => probeOnebotMcp(endpoint, fetchImpl, log, forceRefresh);
        return forceRefresh ? load() : shareStartupProbe(mcpProbes, endpoint, fetchImpl, load);
    }
    async function probeOnebotMcp(endpoint, fetchImpl, log, forceRefresh) {
        let serverName = cachedOnebotMcp.address === endpoint.address ? cachedOnebotMcp.serverName : DEFAULT_ONEBOT_SERVER;
        let ready = false;
        let refreshed = false;
        try {
            const res = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetMcpServerStates', {}, 4000, fetchImpl);
            const states = Array.isArray(res?.states) ? res.states : [];
            const match = states.find((s) => {
                const orig = String(s?.spec?.originalServerName || '')
                    .trim()
                    .toLowerCase();
                const name = String(s?.spec?.serverName || '').trim();
                return orig === 'onebot' || /(?:^|[_:/-])onebot$/i.test(name);
            });
            if (match?.spec?.serverName) {
                serverName = String(match.spec.serverName).trim();
            }
            const status = String(match?.status || '');
            const toolCount = Array.isArray(match?.tools) ? match.tools.length : 0;
            ready = Boolean(match) && status === 'MCP_SERVER_STATUS_READY' && toolCount > 0;
            if (!ready || forceRefresh) {
                log(`[client-ls] 检测到 OneBot MCP (${serverName}) ${forceRefresh ? '需要刷新' : `未就绪 (${status || 'missing'}, tools=${toolCount})`}，正在自动刷新客户端 MCP…`);
                try {
                    await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName }, 6000, fetchImpl);
                    refreshed = true;
                }
                catch (caught) {
                    const refErr = caught;
                    log(`[client-ls] 自动刷新 MCP (${serverName}) 失败: ${refErr?.message ?? refErr}`);
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:fallback:probeOnebotMcp.callClientLsRpc', cause);
        }
        cachedOnebotMcp = {
            address: endpoint.address,
            serverName,
            ready: ready || refreshed,
            checkedAt: Date.now(),
        };
        return { serverName, ready: ready || refreshed, refreshed };
    }
    return { ensureOnebotMcpReady, getCachedOnebotMcpServerName };
}
