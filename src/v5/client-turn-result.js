import { cleanupSemanticTurn } from '../client-ls-maintenance.js';
import { rememberTrajectoryBaseline } from '../client-ls/transcript-and-trajectory.js';
async function settleTurnArchive(input) {
    const { archive, session, output, metrics, turnState, shouldArchive, convTitle, effectiveTags, fetchImpl, log, perf, hasForegroundWaiter, shouldRegisterSandbox, rawEnvelope, sessionKey } = input;
    const settle = async () => {
        const result = session.pendingArchivePromise ? await session.pendingArchivePromise : null;
        if (!archive.current() || result?.superseded || (turnState?.aborted && session.unarchivedForApproval))
            return;
        if (session.deferMidTurnArchive || session.unarchivedForApproval || !result?.ok) {
            await archive.update(session.endpoint, session.convId, shouldArchive, {
                title: session.freshTitle || convTitle,
                tags: effectiveTags,
                fetchImpl,
                log,
            }, true);
        }
    };
    const background = perf.backgroundArchive === true || (perf.backgroundArchive === 'auto' && hasForegroundWaiter?.() === true);
    if (background &&
        shouldArchive &&
        shouldRegisterSandbox &&
        !rawEnvelope &&
        !session.wasCreatedFresh &&
        !session.usedStandbyCascade &&
        !session.unarchivedForApproval &&
        !turnState?.aborted &&
        !metrics.toolSteps &&
        output.sawPlannerSuccess &&
        !output.lastSystemError &&
        !output.retriedDefaultModel &&
        /^(?:qq:)?(?:group|private):\d+$/.test(sessionKey)) {
        archive.background = settle();
    }
    else {
        await settle();
    }
}
export async function finalizeTurn(input) {
    const { timeline, session, output, metrics, turnState, pendingToolBatch, onToolResult, archive, shouldArchive, fetchImpl, shouldRegisterSandbox, rawEnvelope, sessionKey, stateDir, deleteCompletedSemanticTurn, callClientLsRpc, turnStartedAt, } = input;
    timeline.fresh = session.wasCreatedFresh || session.usedStandbyCascade;
    timeline.model = output.actualModel;
    timeline.tools = metrics.toolSteps > 0;
    if (metrics.firstTextAt)
        timeline.textAt = metrics.firstTextAt;
    if (!turnState?.aborted && output.sawPlannerSuccess)
        timeline.completedAt = Date.now();
    const incompleteAsError = Boolean(turnState?.aborted || (!output.sawPlannerSuccess && output.lastSystemError));
    let toolOutput;
    while (input.lifecycle.current() && pendingToolBatch.length > 0) {
        const item = pendingToolBatch.shift();
        onToolResult?.(item.syntheticStep, item.rawName, {
            output: toolOutput ??= incompleteAsError ? JSON.stringify({ ok: false, error: output.lastSystemError || 'turn aborted' }) : '{"ok":true}',
        }, incompleteAsError);
    }
    if (session.convId && (session.deferMidTurnArchive || session.unarchivedForApproval || session.pendingArchivePromise)) {
        await settleTurnArchive(input);
    }
    if (input.lifecycle.active()) {
        rememberTrajectoryBaseline(session.endpoint.address, session.convId, session.lastObservedTrajLength, stateDir || '');
    }
    if (input.lifecycle.active() && !output.sawPlannerSuccess && output.lastSystemError) {
        throw new Error(output.lastSystemError);
    }
    if (input.lifecycle.active() &&
        deleteCompletedSemanticTurn === true &&
        shouldArchive &&
        rawEnvelope &&
        shouldRegisterSandbox &&
        output.sawPlannerSuccess &&
        !output.lastSystemError &&
        !session.unarchivedForApproval &&
        !metrics.toolSteps) {
        await cleanupSemanticTurn({
            enabled: deleteCompletedSemanticTurn,
            fresh: session.wasCreatedFresh && !session.usedStandbyCascade,
            sessionKey,
            id: session.convId,
            current: () => !turnState?.aborted && !!archive.current(),
            rpc: (method, payload) => callClientLsRpc(session.endpoint, method, payload, 2500, fetchImpl),
        });
    }
    const finishedAt = Date.now();
    return {
        conversationId: session.convId,
        model: output.actualModel,
        response: output.finalResponseText,
        lastStepPromptTokens: output.lastStepPromptTokens,
        timings: {
            rpcDispatchMs: metrics.rpcDispatchedAt > 0 ? Math.max(0, metrics.rpcDispatchedAt - turnStartedAt) : 0,
            firstDeltaMs: metrics.firstDeltaAt ? Math.max(1, metrics.firstDeltaAt - turnStartedAt) : 0,
            firstTextMs: metrics.firstTextAt ? Math.max(1, metrics.firstTextAt - turnStartedAt) : 0,
            toolSteps: metrics.toolSteps,
            toolCallsTotal: metrics.toolCallsTotal,
            totalTurnMs: Math.max(0, finishedAt - turnStartedAt),
            fsWatchWakes: metrics.fsWatchWakes,
            firstTextSource: metrics.firstTextSource,
            transcriptWatchErrors: metrics.transcriptWatchErrors,
            pollTicks: metrics.pollTicks,
            sprintProbes: metrics.sprintProbes,
            lateMemoryProbes: metrics.lateMemoryProbes,
            trajectoryReuseHits: output.trajectoryReuseHits,
            wasCreatedFresh: session.wasCreatedFresh,
            usedStandbyCascade: session.usedStandbyCascade,
            usedCachedTrajBaseline: session.usedCachedTrajBaseline,
            trajectoryStepsScanned: output.trajectoryReader.scanned,
        },
        usage: output.totalInputTokens || output.totalCacheReadTokens || output.totalOutputTokens
            ? {
                input_tokens: output.totalInputTokens,
                cache_read_tokens: output.totalCacheReadTokens,
                output_tokens: output.totalOutputTokens,
                total_tokens: output.totalInputTokens + output.totalCacheReadTokens + output.totalOutputTokens,
            }
            : undefined,
    };
}
