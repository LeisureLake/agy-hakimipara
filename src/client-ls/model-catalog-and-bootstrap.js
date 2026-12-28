export { extractConversationId, parseAvailableModelsFromError, formatClientModelDisplayName, resolveCompatibleClientLsModel, filterAccessibleClientModels, resolveQuotaModelFamily, buildFirstTurnSystemEnvelope, buildFollowUpEnvelope, } from '../v5/client-models.js';
import { createClientSessionApi, ensureClientLsSlimMcpConfigSynced } from '../v5/client-session.js';
import { createHostRpc, fromHostEnvironment } from '../v5/host-rpc.js';
export { ensureClientLsSlimMcpConfigSynced };
const registry = {};
function open(host) {
    const transport = createHostRpc(host);
    const session = createClientSessionApi({
        createTransportProbe: transport.createTrajectoryProbe,
        callClientLsRpc: transport.callClientLsRpc,
        discoverClientLanguageServer: transport.discoverClientLanguageServer,
        ensureClientLsSlimMcpConfigSynced,
    });
    session.bindSandboxRegistrationHandlers(registry);
    return { ...session, ...transport };
}
let source = 'none';
let current = open(null);
export function getClientLsHostStatus() {
    const configured = source === 'environment' || source === 'injected';
    const hint = configured
        ? '已配置授权宿主。若连接失败，请检查宿主状态和本机服务是否可用。'
        : source === 'invalid'
            ? '本机宿主配置无效。请由桌面宿主重新提供有效的本机地址与授权，或切换为 CLI 模式。'
            : '未配置授权宿主。请通过桌面宿主启动并提供本机地址与授权，或切换为 CLI 模式。';
    return { source, configured, hint };
}
export function setClientLsHost(host) {
    // A different owner can use the same address. Revoke old probes even if the new setup fails.
    current.setClientLsHost(null);
    current = open(null);
    source = 'none';
    if (!host || (Array.isArray(host) && !host.length))
        return;
    source = 'invalid';
    current.setClientLsHost(host);
    source = 'injected';
}
// Process-local configuration only. Never accept transport settings from an HTTP request.
export function reloadClientLsHostFromEnvironment() {
    setClientLsHost(null);
    try {
        const host = fromHostEnvironment(process.env);
        if (host) {
            current.setClientLsHost(host);
            source = 'environment';
        }
        else if (process.env.ANTIGRAVITY_LS_ADDRESS || process.env.ANTIGRAVITY_CSRF_TOKEN) {
            source = 'invalid';
        }
    }
    catch {
        source = 'invalid';
    }
    return getClientLsHostStatus();
}
reloadClientLsHostFromEnvironment();
export function bindSandboxRegistrationHandlers(handlers = {}) {
    if (typeof handlers.registerCatClientConversation === 'function')
        registry.registerCatClientConversation = handlers.registerCatClientConversation;
    if (typeof handlers.unregisterCatClientConversation === 'function')
        registry.unregisterCatClientConversation = handlers.unregisterCatClientConversation;
    current.bindSandboxRegistrationHandlers(registry);
}
// Stable function references let callers replace an authorized host without inheriting its caches.
function delegate(select) {
    return (...args) => select(current)(...args);
}
export const callClientLsRpc = delegate((api) => api.callClientLsRpc);
export const discoverClientLanguageServer = delegate((api) => api.discoverClientLanguageServer);
export const createTrajectoryProbe = delegate((api) => api.createTrajectoryProbe);
export const fetchClientCascadeModelCatalog = delegate((api) => api.fetchClientCascadeModelCatalog);
export const buildCascadeConfigForModel = delegate((api) => api.buildCascadeConfigForModel);
export const probeClientLsAvailableModels = delegate((api) => api.probeClientLsAvailableModels);
export const getCachedOnebotMcpServerName = delegate((api) => api.getCachedOnebotMcpServerName);
export const ensureOnebotMcpReady = delegate((api) => api.ensureOnebotMcpReady);
export const prewarmClientLsSessionEnv = delegate((api) => api.prewarmClientLsSessionEnv);
export const createStandbyClientLsCascade = delegate((api) => api.createStandbyClientLsCascade);
export const refreshClientLsOnebotMcp = delegate((api) => api.refreshClientLsOnebotMcp);
export const probeClientLsSpeedupHealth = delegate((api) => api.probeClientLsSpeedupHealth);
export const createClientConversationWithFallback = delegate((api) => api.createClientConversationWithFallback);
export const fetchClientLsQuotaSummary = delegate((api) => api.fetchClientLsQuotaSummary);
export const writeConversationAnnotations = delegate((api) => api.writeConversationAnnotations);
export const setClientConversationArchived = delegate((api) => api.setClientConversationArchived);
export const archiveClientConversationOnEndpoint = delegate((api) => api.archiveClientConversationOnEndpoint);
export const archiveClientConversationQuietly = delegate((api) => api.archiveClientConversationQuietly);
export const pruneRotatedArchiveQuietly = delegate((api) => api.pruneRotatedArchiveQuietly);
