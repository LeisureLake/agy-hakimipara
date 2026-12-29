import { createClientSessionApi, ensureClientLsSlimMcpConfigSynced } from './client-session.js';
import { archiveWriter, shouldDeferArchiveUntilIdle } from '../client-ls-maintenance.js';
import os from 'node:os';
import { performanceOptions } from '../turn-performance.js';
import { extractSafeSentencePrefix } from './fast-envelope.js';
export const integration = await import('../client-ls/model-catalog-and-bootstrap.js');
export const hasClientIntegration = typeof integration.setClientLsHost !== 'function';
export const { callClientLsRpc, discoverClientLanguageServer } = integration;
export const { createTrajectoryProbe, bindSandboxRegistrationHandlers, fetchClientLsQuotaSummary, fetchClientCascadeModelCatalog, buildCascadeConfigForModel, probeClientLsAvailableModels, getCachedOnebotMcpServerName, ensureOnebotMcpReady, prewarmClientLsSessionEnv, createStandbyClientLsCascade, refreshClientLsOnebotMcp, probeClientLsSpeedupHealth, createClientConversationWithFallback, writeConversationAnnotations, setClientConversationArchived, archiveClientConversationOnEndpoint, archiveClientConversationQuietly, pruneRotatedArchiveQuietly, } = hasClientIntegration
    ? createClientSessionApi({
        createTransportProbe: integration.createTrajectoryProbe,
        callClientLsRpc,
        discoverClientLanguageServer,
        ensureClientLsSlimMcpConfigSynced,
    })
    : integration;
export function hasPendingGuidedBubble(text) {
    if (typeof text !== 'string' || text.length > 360)
        return false;
    const match = /^\s*<cat-reply\b(?<attrs>[^>]{1,220})>(?<body>[^<>&\x00-\x1f|{}[\]\x60]+)(?<tail>.*)$/u.exec(text);
    if (!match)
        return false;
    const { attrs, body, tail } = match.groups;
    const seqMatch = /(?:^|\s)seq=(["'])(?<seq>\d+)\1/.exec(attrs);
    if (!seqMatch)
        return false;
    const seqNum = Number(seqMatch.groups.seq);
    if (!Number.isSafeInteger(seqNum) || seqNum <= 0)
        return false;
    const strippedAttrs = attrs
        .replace(/\s+(?:seq|reply|quote|at)=(["'])-?\d+\1/g, '')
        .replace(/\s+(?:sticker|kaomoji|affection|poke|voice)=(["'])[^"<>]{0,80}\1/g, '')
        .trim();
    if (strippedAttrs.length > 0)
        return false;
    if (body.length > 160 || !body.trim())
        return false;
    if (tail !== '|' && (tail === '</cat-reply>' || !'</cat-reply>'.startsWith(tail)))
        return false;
    return !extractSafeSentencePrefix(body + tail);
}
export { archiveHintForLegacyCaller as shouldDeferArchiveUntilIdle } from '../client-ls-maintenance.js';
export function normalizeTurnOptions({ perf, timeline, archive, hasForegroundWaiter, workspaceDir = '', stateDir = '', conversationId: existingConvId, sessionKey = '', model = 'flash', promptText = '', guidedWake = false, timeoutMs = 600_000, turnState = {}, onConversationId, onInit, onThinking, onTextDelta, onToolCall, onToolResult, onAssistantStep, fetchImpl = fetch, homeDir = os.homedir(), approvalCheckIntervalMs = 2000, liveThinkingProbeIntervalMs = 550, maxThinkingMs = 75_000, maxThinkingChars = 5500, firstOutputStallTimeoutMs = undefined, reasoningEffort = '', contextPromptTokens = 0, _isFirstOutputRetry = false, toolStallTimeoutMs = 150_000, toolStallSlowTimeoutMs = 300_000, asyncImageGraceMs = 120_000, standbyBootstrap = false, standbyCascadeConfig = null, rawEnvelope = false, registerSandbox = undefined, customTitle = '', customTags = null, archiveConversation = true, deleteCompletedSemanticTurn = false, onWaitingApproval = null, endpointOverride = null, log = () => { }, }, pollIntervalMs) {
    return {
        discoverClientLanguageServer,
        hasClientIntegration,
        shouldDeferArchiveUntilIdle,
        callClientLsRpc,
        getCachedOnebotMcpServerName,
        buildCascadeConfigForModel,
        archiveClientConversationQuietly,
        ensureOnebotMcpReady,
        fetchClientCascadeModelCatalog,
        createClientConversationWithFallback,
        hasPendingGuidedBubble,
        createTrajectoryProbe,
        perf,
        timeline,
        archive,
        hasForegroundWaiter,
        workspaceDir,
        stateDir,
        existingConvId,
        sessionKey,
        model,
        promptText,
        guidedWake,
        timeoutMs,
        turnState,
        onConversationId,
        onInit,
        onThinking,
        onTextDelta,
        onToolCall,
        onToolResult,
        onAssistantStep,
        fetchImpl,
        homeDir,
        pollIntervalMs,
        approvalCheckIntervalMs,
        liveThinkingProbeIntervalMs,
        maxThinkingMs,
        maxThinkingChars,
        firstOutputStallTimeoutMs,
        reasoningEffort,
        contextPromptTokens,
        _isFirstOutputRetry,
        toolStallTimeoutMs,
        toolStallSlowTimeoutMs,
        asyncImageGraceMs,
        standbyBootstrap,
        standbyCascadeConfig,
        rawEnvelope,
        registerSandbox,
        customTitle,
        customTags,
        archiveConversation,
        deleteCompletedSemanticTurn,
        onWaitingApproval,
        endpointOverride,
        log,
    };
}
