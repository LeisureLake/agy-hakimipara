import { CODEX_MODE } from '../codex-app-server.js';
import { isExternalChatBackendMode, maskExternalApiConfig } from '../external-chat-backend.js';
export function buildAgyLiveStatusSnapshot(client, cliOk = client._binaryExists()) {
    const useCodex = client.backendMode === CODEX_MODE;
    let activeTurns = 0;
    const sessions = [];
    for (const s of client._sessions.values()) {
        if (s.running)
            activeTurns += 1;
        sessions.push({
            sessionId: s.sessionId,
            key: client._resolveSessionKey(s.sessionId),
            conversationId: s.conversationId || null,
            lastBackend: s.lastBackend || null,
            model: s.model || client.defaultModel,
            effort: s.effort ?? client.defaultEffort,
            ...(useCodex && client.codexSelection(client._resolveSessionKey(s.sessionId), s)),
            running: Boolean(s.running),
            queued: s.queue.length,
            currentTool: s.currentTool || null,
            updatedAt: s.updatedAt,
        });
    }
    sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    const lsOk = Boolean(client._clientLsStatus?.connected);
    const cbStatus = client.getCircuitStatus();
    const extMasked = maskExternalApiConfig(client.externalApi);
    const configuredFallback = client.getFallbackExternalBackend();
    const externalMode = useCodex || isExternalChatBackendMode(client.backendMode);
    const defaultQuotaSnap = client._getQuotaSnapshotForModel(client.defaultModel);
    const quotaThresholdTriggered = !externalMode &&
        client._isQuotaThresholdTriggered(defaultQuotaSnap, client.defaultModel);
    const quotaRateLimitTriggered = !externalMode &&
        cbStatus.open &&
        cbStatus.kind === 'rate_limit' &&
        Boolean(configuredFallback);
    const quotaFallbackBackend = quotaRateLimitTriggered || quotaThresholdTriggered ? configuredFallback : '';
    const quotaFallbackReason = quotaRateLimitTriggered
        ? 'rate_limit'
        : quotaThresholdTriggered
            ? 'threshold'
            : '';
    let resolvedBackend;
    if (externalMode) {
        resolvedBackend = client.backendMode;
    }
    else if (quotaFallbackBackend) {
        resolvedBackend = quotaFallbackBackend;
    }
    else if (client._hasCustomSpawn) {
        resolvedBackend = 'agy-cli';
    }
    else {
        resolvedBackend =
            client.backendMode === 'client-ls'
                ? 'client-ls'
                : client.backendMode === 'agy-cli'
                    ? 'agy-cli'
                    : lsOk || !cliOk
                        ? 'client-ls'
                        : 'agy-cli';
    }
    const effectiveDefaultModel = resolvedBackend === 'openai-compat'
        ? client.externalApi.openaiModel || client.defaultModel
        : resolvedBackend === 'gemini-api'
            ? client.externalApi.geminiModel || client.defaultModel
            : client.defaultModel;
    return {
        backend: resolvedBackend,
        backendMode: client.backendMode,
        clientLsConnected: lsOk,
        clientLsAddress: client._clientLsStatus?.address || '',
        clientLsVersion: client._clientLsStatus?.lsVersion || '',
        binaryPath: client.binaryPath,
        binaryExists: cliOk,
        botAgyHome: client.botAgyHome || '',
        botAgyHomeIsolated: Boolean(client.botAgyHome),
        workspaceDir: client.workspaceDir,
        defaultModel: useCodex ? client.codex.model : effectiveDefaultModel,
        agyDefaultModel: client.defaultModel,
        defaultEffort: useCodex ? client.codex.effort : client.defaultEffort,
        modelsSource: useCodex ? CODEX_MODE : client._modelsSource,
        ...(useCodex && { codex: {
            model: client.codex.model, effort: client.codex.effort, ready: client.codexChat.status.ready,
            version: client.codexChat.status.version, isolated: client.codexChat.status.isolated, error: client.codexChat.status.error,
        } }),
        externalApi: extMasked,
        quotaFallbackActive: Boolean(quotaFallbackBackend),
        quotaFallbackBackend: quotaFallbackBackend || '',
        quotaFallbackReason,
        quotaPercent: defaultQuotaSnap?.remainingPercent ?? null,
        quotaThresholdPercent: client.getQuotaThresholdPercent(),
        quotaSource: defaultQuotaSnap?.source || '',
        activeTurns,
        backgroundRunningSlots: client._backgroundRunningSlots,
        slotPressure: {
            foregroundCap: client._effectiveTotalSlotCap(),
            backgroundCap: client._maxBackgroundSlots(),
            waiting: client._globalSlotWaiters.filter((w) => !w.settled && !w.isBackground).length,
            waitingBackground: client._globalSlotWaiters.filter((w) => !w.settled && w.isBackground).length,
        },
        warmPoolSize: useCodex ? client.codexChat.threads.size : client._warmPool.size,
        maxConcurrentTurns: client.maxConcurrentTurns,
        circuitBreaker: cbStatus,
        sessions,
    };
}
