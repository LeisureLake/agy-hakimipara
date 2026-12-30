import { createTurnLifecycle } from './client-turn-lifecycle.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { buildFirstTurnSystemEnvelope } from './client-models.js';
import { updateClientConversationRegistration } from '../client-ls/conversation-registry.js';
import { lookupCachedTrajectoryBaseline, rememberTrajectoryBaseline, readTranscriptState, resolveGeminiRootDirs, resolveGeminiRootDirsAsync } from '../client-ls/transcript-and-trajectory.js';
import { resolveFirstOutputStallTimeoutMs } from '../client-ls/first-output-stall.js';
export function createTurnTiming(input) {
    const { firstOutputStallTimeoutMs, model, reasoningEffort, contextPromptTokens, promptText } = input;
    const turnStartedAt = Date.now();
    const firstOutputStallLimit = resolveFirstOutputStallTimeoutMs({
        firstOutputStallTimeoutMs: firstOutputStallTimeoutMs ?? null,
        model,
        reasoningEffort,
        contextPromptTokens,
        promptChars: String(promptText ?? '').length,
    });
    const lifecycle = createTurnLifecycle(input);
    const { submitted, confirmed } = lifecycle;
    const noteFirstText = (value, source) => {
        if (!metrics.firstTextAt && value.trim()) {
            metrics.firstTextAt = Date.now();
            metrics.firstTextSource = source;
        }
    };
    const noteFirstDelta = () => {
        if (!metrics.firstDeltaAt)
            metrics.firstDeltaAt = Date.now();
    };
    const metrics = {
        rpcDispatchedAt: 0,
        turnDispatchedAt: 0,
        observationBaseline: undefined,
        firstDeltaAt: 0,
        firstTextAt: 0,
        firstTextSource: '',
        transcriptWatchErrors: 0,
        toolSteps: 0,
        toolCallsTotal: 0,
        fsWatchWakes: 0,
        pollTicks: 0,
        sprintProbes: 0,
        lateMemoryProbes: 0,
    };
    return { ...input, metrics, turnStartedAt, firstOutputStallLimit, lifecycle, submitted, confirmed, noteFirstText, noteFirstDelta };
}
export function openSession(input, candidate) {
    const { existingConvId, model, registerSandbox, rawEnvelope, archiveConversation, shouldDeferArchiveUntilIdle, customTags, customTitle, sessionKey, onConversationId, fetchImpl, archive, log, } = input;
    const endpoint = candidate;
    const convId = existingConvId ? String(existingConvId).trim() : '';
    const effectiveModel = model || 'flash';
    const shouldRegisterSandbox = registerSandbox !== undefined ? Boolean(registerSandbox) : !rawEnvelope;
    const shouldArchive = archiveConversation !== false;
    const deferMidTurnArchive = shouldArchive && shouldDeferArchiveUntilIdle(endpoint, fetchImpl);
    const effectiveTags = Array.isArray(customTags) && customTags.length > 0 ? customTags : shouldRegisterSandbox ? ['qq-cat'] : ['im-task'];
    const convTitle = String(customTitle || '').trim() || (sessionKey ? `[QQ猫猫] ${sessionKey}` : '[QQ猫猫] 会话');
    const reportConversationIdOnce = (cid) => {
        const clean = String(cid || '').trim();
        if (!clean || session.reportedConvId === clean)
            return;
        session.reportedConvId = clean;
        onConversationId?.(clean);
    };
    const { bind: bindClientLsCancelHook } = input.lifecycle;
    const rearchiveDeferredAfterStop = async () => {
        if (!session.convId || !shouldArchive || !session.deferMidTurnArchive || session.unarchivedForApproval)
            return;
        if (!input.lifecycle.current() || !archive.current())
            return;
        await archive
            .update(session.endpoint, session.convId, true, {
            title: session.freshTitle || convTitle,
            tags: effectiveTags,
            fetchImpl,
            log,
        }, true)
            .catch(() => null);
    };
    const session = {
        endpoint,
        convId,
        baselineCount: 0,
        missingTranscriptRoot: false,
        nextRootCheck: 0,
        rawTrajBaselineLen: 0,
        maxDiskStepIdx: -1,
        effectiveModel,
        wasCreatedFresh: false,
        deferMidTurnArchive,
        freshTitle: '',
        pendingArchivePromise: null,
        unarchivedForApproval: false,
        lastApprovalProbeAt: 0,
        followUpRunningReArchived: false,
        midTurnReArchiveCount: 0,
        lastMidTurnReArchiveAt: 0,
        reportedConvId: '',
        usedStandbyCascade: false,
        usedCachedTrajBaseline: false,
        lastObservedTrajLength: 0,
    };
    return {
        ...input,
        session,
        shouldRegisterSandbox,
        shouldArchive,
        effectiveTags,
        convTitle,
        reportConversationIdOnce,
        bindClientLsCancelHook,
        rearchiveDeferredAfterStop,
    };
}
// Caller-owned v4 transports with a bare descriptor require a first RPC in
// the same event-loop turn when there is no local transcript. Only check
// primary existence for that compatibility path, never enumerate profiles.
async function readDiskBaseline({ session, homeDir, lifecycle, endpointOverride }) {
    const detached = endpointOverride && !('source' in session.endpoint || 'version' in session.endpoint || 'lsVersion' in session.endpoint || 'ideVersion' in session.endpoint);
    const roots = detached ? resolveGeminiRootDirs(homeDir, { existingPrimaryOnly: true })
        : await resolveGeminiRootDirsAsync(homeDir, { existingPrimaryOnly: true });
    const disk = roots.length ? await readTranscriptState(session.convId, homeDir, () => !lifecycle.active()) : null;
    return { missing: !roots.length, disk };
}
export async function readBaseline(input) {
    const { session, shouldRegisterSandbox, stateDir, turnState, standbyBootstrap, metrics, callClientLsRpc, fetchImpl, } = input;
    if (stateDir)
        await updateClientConversationRegistration(stateDir, session.convId, shouldRegisterSandbox, input.lifecycle.active);
    if (turnState?.aborted) {
        return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
    }
    if (standbyBootstrap) {
        session.baselineCount = 0;
        session.rawTrajBaselineLen = 0;
        session.maxDiskStepIdx = -1;
    }
    else {
        const { missing, disk } = await readDiskBaseline(input);
        if (!input.lifecycle.active()) {
            return { conversationId: session.convId, model: session.effectiveModel, aborted: true };
        }
        session.missingTranscriptRoot = missing;
        session.nextRootCheck = Date.now() + 250;
        metrics.observationBaseline = disk?.entries ?? [];
        session.baselineCount = metrics.observationBaseline.length;
        session.maxDiskStepIdx = disk?.maxStep ?? -1;
        if (session.baselineCount === 0) {
            const cachedLen = lookupCachedTrajectoryBaseline(session.endpoint.address, session.convId, Date.now(), stateDir || '');
            if (cachedLen > 0) {
                session.rawTrajBaselineLen = cachedLen;
                session.usedCachedTrajBaseline = true;
            }
            else {
                try {
                    const preTraj = await callClientLsRpc(session.endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', { cascadeId: session.convId }, 4000, fetchImpl);
                    const preSteps = preTraj?.trajectory?.steps;
                    session.rawTrajBaselineLen = Array.isArray(preSteps) ? preSteps.length : 0;
                    if (session.rawTrajBaselineLen > 0) {
                        rememberTrajectoryBaseline(session.endpoint.address, session.convId, session.rawTrajBaselineLen, stateDir || '');
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('client-ls-runner:fallback:runClientTurn.callClientLsRpc', cause);
                }
            }
        }
    }
}
export async function createFresh(input) {
    const { session, ensureOnebotMcpReady, fetchImpl, log, fetchClientCascadeModelCatalog, turnState, convTitle, rawEnvelope, promptText, workspaceDir, guidedWake, createClientConversationWithFallback, model, stateDir, shouldRegisterSandbox, effectiveTags, homeDir, submitted, confirmed, bindClientLsCancelHook, metrics, shouldArchive, shouldDeferArchiveUntilIdle, rearchiveDeferredAfterStop, archive, reportConversationIdOnce, } = input;
    session.wasCreatedFresh = true;
    const [mcpState, catalog] = await Promise.all([
        ensureOnebotMcpReady(session.endpoint, { fetchImpl, log }),
        fetchClientCascadeModelCatalog(session.endpoint, { fetchImpl }),
    ]);
    if (turnState?.aborted) {
        return { conversationId: '', model: session.effectiveModel, aborted: true };
    }
    session.freshTitle = convTitle;
    const firstTurnText = rawEnvelope
        ? String(promptText ?? '')
        : buildFirstTurnSystemEnvelope(workspaceDir, promptText, {
            onebotServerName: mcpState.serverName,
            guidedWake,
        });
    const bootstrap = await createClientConversationWithFallback({
        endpoint: session.endpoint,
        title: session.freshTitle,
        requestedModel: model,
        knownModels: catalog.models.map((m) => (typeof m === 'string' ? m : m.id)),
        firstTurnText,
        stateDir,
        registerSandbox: shouldRegisterSandbox,
        tags: effectiveTags,
        fetchImpl,
        homeDir,
        turnState,
        submitted,
        confirmed,
        onBindCancel: bindClientLsCancelHook,
        log,
    });
    metrics.rpcDispatchedAt = Date.now();
    metrics.turnDispatchedAt = metrics.rpcDispatchedAt;
    session.convId = bootstrap.convId;
    session.endpoint = bootstrap.endpoint;
    session.deferMidTurnArchive = shouldArchive && shouldDeferArchiveUntilIdle(session.endpoint, input.fetchImpl);
    session.effectiveModel = bootstrap.effectiveModel;
    if (bootstrap.aborted || turnState?.aborted) {
        if (session.convId) {
            bindClientLsCancelHook(session.endpoint, session.convId);
            await turnState?.cancelClientLs?.();
            await rearchiveDeferredAfterStop();
        }
        return {
            conversationId: '',
            tempConversationId: session.convId || '',
            model: session.effectiveModel,
            aborted: true,
        };
    }
    if (session.convId) {
        bindClientLsCancelHook(session.endpoint, session.convId);
        reportConversationIdOnce(session.convId);
        if (stateDir)
            await updateClientConversationRegistration(stateDir, session.convId, shouldRegisterSandbox, input.lifecycle.active);
        if (!input.lifecycle.active()) {
            await rearchiveDeferredAfterStop();
            return { conversationId: '', tempConversationId: session.convId, model: session.effectiveModel, aborted: true };
        }
    }
    if (!session.deferMidTurnArchive) {
        session.pendingArchivePromise = archive.update(session.endpoint, session.convId, shouldArchive, {
            title: session.freshTitle,
            tags: effectiveTags,
            fetchImpl,
            log,
        });
    }
}
