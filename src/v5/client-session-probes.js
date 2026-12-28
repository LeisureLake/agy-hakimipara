import { fallbackChannel } from '../runtime-error-telemetry.js';
import { loadMonitor } from '../load-monitor.js';
import os from 'node:os';
import { resolveQuotaModelFamily } from './client-models.js';
import { DEFAULT_ONEBOT_SERVER } from './client-session-support.js';
const MIN_TRAJECTORY_BYTES = 64 * 1024;
const MAX_TRAJECTORY_BYTES = 4 * 1024 * 1024;
const TRAJECTORY_BUDGET = 16 * 1024 * 1024;
let retainedTrajectoryBytes = 0;
export function createSessionTrajectoryProbe({ createTransportProbe, callClientLsRpc, }) {
    function createTrajectoryProbe(endpoint, convId, fetchImpl = fetch, enabled = true) {
        if (enabled && createTransportProbe)
            return createTransportProbe(endpoint, convId, fetchImpl, true);
        let cached = null;
        let hits = 0;
        let closed = false;
        let generation = 0;
        function clear() {
            retainedTrajectoryBytes -= cached?.bytes ?? 0;
            cached = null;
        }
        function dispatch(request) {
            return callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', { cascadeId: convId }, 6000, request);
        }
        return {
            async read() {
                if (!enabled || closed)
                    return dispatch(fetchImpl);
                const ticket = ++generation;
                let text = '';
                // Observe exactly the bytes decoded by the SDK. The SDK still validates every response.
                const observedFetch = async (...args) => {
                    const response = await fetchImpl(...args);
                    return new Proxy(response, {
                        get(target, key) {
                            if (key === 'text')
                                return async () => {
                                    const body = await target.text();
                                    if (ticket === generation && !closed && body.length <= MAX_TRAJECTORY_BYTES)
                                        text = body;
                                    return body;
                                };
                            const value = Reflect.get(target, key, target);
                            return typeof value === 'function' ? value.bind(target) : value;
                        },
                    });
                };
                try {
                    const parsed = await dispatch(observedFetch);
                    if (closed || ticket !== generation)
                        return parsed;
                    if (cached && text === cached.text) {
                        hits++;
                        loadMonitor.trajectory(true, true);
                        return cached.parsed;
                    }
                    clear();
                    if (Array.isArray(parsed?.trajectory?.steps) && text) {
                        const bytes = Buffer.byteLength(text);
                        if (bytes >= MIN_TRAJECTORY_BYTES && bytes <= MAX_TRAJECTORY_BYTES && retainedTrajectoryBytes + bytes <= TRAJECTORY_BUDGET) {
                            cached = { parsed, text, bytes };
                            retainedTrajectoryBytes += bytes;
                        }
                    }
                    return parsed;
                }
                catch (error) {
                    if (ticket === generation)
                        clear();
                    throw error;
                }
            },
            get hits() {
                return hits;
            },
            close() {
                closed = true;
                generation++;
                clear();
            },
        };
    }
    return createTrajectoryProbe;
}
export function createClientHealthChecks({ discoverClientLanguageServer, ensureClientLsSlimMcpConfigSynced, ensureOnebotMcpReady, callClientLsRpc, }) {
    async function refreshClientLsOnebotMcp({ fetchImpl = fetch, homeDir = os.homedir(), log = () => { } } = {}) {
        const syncRes = ensureClientLsSlimMcpConfigSynced({ homeDir, log });
        const endpoint = await discoverClientLanguageServer({ force: false, fetchImpl, homeDir });
        if (!endpoint?.address) {
            return {
                ok: false,
                refreshed: false,
                ready: false,
                serverName: DEFAULT_ONEBOT_SERVER,
                patchedMcpConfigs: syncRes.patchedPaths.length,
            };
        }
        const res = await ensureOnebotMcpReady(endpoint, { fetchImpl, log, forceRefresh: true });
        return {
            ok: true,
            refreshed: Boolean(res?.refreshed),
            ready: Boolean(res?.ready),
            serverName: res?.serverName || DEFAULT_ONEBOT_SERVER,
            patchedMcpConfigs: syncRes.patchedPaths.length,
        };
    }
    async function probeClientLsSpeedupHealth({ fetchImpl = fetch, homeDir = os.homedir(), refreshMcp = false, log = () => { }, } = {}) {
        const startedAt = Date.now();
        const syncRes = refreshMcp ? ensureClientLsSlimMcpConfigSynced({ homeDir, log }) : { checkedCount: 0, patchedPaths: [] };
        const endpoint = await discoverClientLanguageServer({ force: true, fetchImpl, homeDir });
        if (!endpoint?.address) {
            return {
                ok: false,
                connected: false,
                address: '',
                lsVersion: '',
                rpcPingMs: 0,
                mcpServerName: DEFAULT_ONEBOT_SERVER,
                mcpStatus: 'DISCONNECTED',
                mcpReady: false,
                mcpToolCount: 0,
                slimActive: false,
                refreshed: false,
                patchedMcpConfigs: syncRes.patchedPaths.length,
                durationMs: Date.now() - startedAt,
            };
        }
        const pingStart = Date.now();
        try {
            await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetWorkspaceInfos', {}, 2500, fetchImpl);
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:fallback:probeClientLsSpeedupHealth.callClientLsRpc', cause);
        }
        const rpcPingMs = Math.max(1, Date.now() - pingStart);
        let refreshed = false;
        let mcpServerName = DEFAULT_ONEBOT_SERVER;
        let mcpStatus = 'UNKNOWN';
        let mcpToolCount = 0;
        let mcpReady = false;
        const readMcpStates = async () => {
            const statesRes = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetMcpServerStates', {}, 4000, fetchImpl);
            const list = Array.isArray(statesRes?.states) ? statesRes.states : [];
            const match = list.find((s) => String(s?.spec?.originalServerName || '')
                .trim()
                .toLowerCase() === 'onebot' || /(?:^|[_:/-])onebot$/i.test(String(s?.spec?.serverName || '')));
            if (match?.spec?.serverName)
                mcpServerName = String(match.spec.serverName).trim();
            mcpStatus = String(match?.status || 'MISSING');
            mcpToolCount = Array.isArray(match?.tools) ? match.tools.length : 0;
            mcpReady = Boolean(match) && mcpStatus === 'MCP_SERVER_STATUS_READY' && mcpToolCount > 0;
        };
        try {
            await readMcpStates();
            if (refreshMcp || !mcpReady || syncRes.patchedPaths.length > 0) {
                await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: mcpServerName }, 6000, fetchImpl);
                refreshed = true;
                await readMcpStates().catch((cause) => fallbackChannel.publish('v5.client-session-probes:fallback:probeClientLsSpeedupHealth.readMcpStates', cause));
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:lookup:probeClientLsSpeedupHealth.readMcpStates', cause);
        }
        return {
            ok: true,
            connected: true,
            address: endpoint.address,
            lsVersion: endpoint.lsVersion || '',
            product: endpoint.product || 'antigravity',
            rpcPingMs,
            mcpServerName,
            mcpStatus,
            mcpReady,
            mcpToolCount,
            slimActive: mcpToolCount > 0 && mcpToolCount <= 55,
            refreshed,
            patchedMcpConfigs: syncRes.patchedPaths.length,
            durationMs: Date.now() - startedAt,
        };
    }
    return { refreshClientLsOnebotMcp, probeClientLsSpeedupHealth };
}
function clampQuotaFraction(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}
function selectQuotaBucketsForModel(buckets, modelLabel = '') {
    const family = resolveQuotaModelFamily(modelLabel);
    const specific = buckets.filter((b) => {
        const group = String(b.group || '').toLowerCase();
        const id = String(b.id || '').toLowerCase();
        if (family === 'claude_third')
            return /claude|gpt|third/.test(group) || /claude|gpt|third/.test(id);
        if (family === 'argon')
            return /argon/.test(group) || /argon/.test(id);
        return (/gemini/.test(group) || /gemini/.test(id)) && !/argon/.test(group) && !/argon/.test(id);
    });
    return specific.length > 0 ? specific : buckets;
}
function summarizeBuckets(resp, modelLabel, now) {
    const root = resp?.response || resp || {};
    const buckets = [];
    for (const group of Array.isArray(root.groups) ? root.groups : []) {
        for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
            const remaining = clampQuotaFraction(bucket?.remainingFraction);
            if (remaining == null)
                continue;
            const resetTime = String(bucket?.resetTime || '').trim();
            const resetAt = Date.parse(resetTime);
            buckets.push({
                id: String(bucket?.bucketId || ''),
                group: String(group?.displayName || ''),
                window: String(bucket?.window || (/-(5h|weekly)$/.exec(String(bucket?.bucketId || ''))?.[1] ?? '')),
                remaining,
                resetAt: Number.isFinite(resetAt) && resetAt > now ? resetAt : null,
                resetTime,
            });
        }
    }
    if (buckets.length > 0) {
        const matched = selectQuotaBucketsForModel(buckets, modelLabel);
        const minBucket = matched.reduce((acc, cur) => (cur.remaining < acc.remaining ? cur : acc), matched[0]);
        return {
            ok: true,
            remainingFraction: minBucket.remaining,
            remainingPercent: Math.round(minBucket.remaining * 100),
            source: 'RetrieveUserQuotaSummary',
            resetTime: minBucket.resetTime || '',
            buckets: matched,
        };
    }
}
export function createClientQuotaReader({ callClientLsRpc }) {
    /**
     * 读取当前 Antigravity 客户端 Language Server 的剩余额度桶百分比：
     * 1. 优先调用 RetrieveUserQuotaSummary（与桌宠 sidecar 同一接口，含 5h/weekly 桶）；
     * 2. 若不可用或无有效桶，兜底读取 GetCascadeModelConfigData 中的 quotaInfo.remainingFraction。
     */
    async function fetchClientLsQuotaSummary(endpoint, { modelLabel = '', fetchImpl = fetch } = {}) {
        if (!endpoint?.address) {
            return {
                ok: false,
                remainingFraction: null,
                remainingPercent: null,
                source: '',
                resetTime: '',
                buckets: [],
            };
        }
        const now = Date.now();
        try {
            const resp = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary', {}, 3500, fetchImpl);
            const summary = summarizeBuckets(resp, modelLabel, now);
            if (summary)
                return summary;
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:lookup:fetchClientLsQuotaSummary.parse', cause);
        }
        try {
            const cfg = await callClientLsRpc(endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData', {}, 3500, fetchImpl);
            const rawList = Array.isArray(cfg?.clientModelConfigs) ? cfg.clientModelConfigs : [];
            const targetLower = String(modelLabel || '')
                .trim()
                .toLowerCase();
            const entries = rawList
                .map((item) => {
                const remaining = clampQuotaFraction(item?.quotaInfo?.remainingFraction);
                if (remaining == null)
                    return null;
                return {
                    id: String(item?.modelOrAlias?.model || '').trim(),
                    label: String(item?.label || '').trim(),
                    remaining,
                    resetTime: String(item?.quotaInfo?.resetTime || '').trim(),
                };
            })
                .filter((entry) => entry !== null);
            if (entries.length > 0) {
                const matched = targetLower
                    ? entries.filter((e) => {
                        const idLow = e.id.toLowerCase();
                        const lblLow = e.label.toLowerCase();
                        return idLow === targetLower || lblLow === targetLower || idLow.includes(targetLower) || lblLow.includes(targetLower);
                    })
                    : [];
                const pool = matched.length > 0
                    ? matched
                    : entries.filter((e) => {
                        const combo = `${e.id} ${e.label}`.toLowerCase();
                        if (/claude|gpt|openai|anthropic/.test(targetLower))
                            return /claude|gpt/.test(combo);
                        if (/argon/.test(targetLower))
                            return /argon/.test(combo);
                        return /gemini/.test(combo) && !/argon/.test(combo);
                    });
                const finalPool = pool.length > 0 ? pool : entries;
                const minEntry = finalPool.reduce((acc, cur) => (cur.remaining < acc.remaining ? cur : acc), finalPool[0]);
                return {
                    ok: true,
                    remainingFraction: minEntry.remaining,
                    remainingPercent: Math.round(minEntry.remaining * 100),
                    source: 'GetCascadeModelConfigData',
                    resetTime: minEntry.resetTime || '',
                    buckets: finalPool,
                };
            }
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:fallback:fetchClientLsQuotaSummary.callClientLsRpc', cause);
        }
        return {
            ok: false,
            remainingFraction: null,
            remainingPercent: null,
            source: '',
            resetTime: '',
            buckets: [],
        };
    }
    return { fetchClientLsQuotaSummary };
}
