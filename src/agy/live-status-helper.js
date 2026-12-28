import { isExternalChatBackendMode, maskExternalApiConfig } from '../external-chat-backend.js';
export function buildAgyLiveStatusSnapshot(client) {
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
            running: Boolean(s.running),
            queued: s.queue.length,
            currentTool: s.currentTool || null,
            updatedAt: s.updatedAt,
        });
    }
    sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    const cliOk = client._binaryExists();
    const lsOk = Boolean(client._clientLsStatus?.connected);
    const cbStatus = client.getCircuitStatus();
    const extMasked = maskExternalApiConfig(client.externalApi);
    const configuredFallback = client.getFallbackExternalBackend();
    const defaultQuotaSnap = client._getQuotaSnapshotForModel(client.defaultModel);
    const quotaThresholdTriggered = !isExternalChatBackendMode(client.backendMode) &&
        client._isQuotaThresholdTriggered(defaultQuotaSnap, client.defaultModel);
    const quotaRateLimitTriggered = !isExternalChatBackendMode(client.backendMode) &&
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
    if (isExternalChatBackendMode(client.backendMode)) {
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
        defaultModel: effectiveDefaultModel,
        agyDefaultModel: client.defaultModel,
        defaultEffort: client.defaultEffort,
        modelsSource: client._modelsSource,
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
        warmPoolSize: client._warmPool.size,
        maxConcurrentTurns: client.maxConcurrentTurns,
        circuitBreaker: cbStatus,
        sessions,
    };
}
