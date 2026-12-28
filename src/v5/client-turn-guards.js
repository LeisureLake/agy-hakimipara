import { fallbackChannel } from '../runtime-error-telemetry.js';
import { formatCascadeErrorMessage } from '../client-ls/transcript-and-trajectory.js';
import { computeHasAnyTurnOutput, createFirstOutputStallError } from '../client-ls/first-output-stall.js';
export async function checkGuards(input) {
    const { pendingToolBatch, output, regularToolLimit, turnState, onToolResult, checkThinkingDurationOnly, streamedThinkingByStep, metrics, firstOutputStallLimit, session, } = input.turn;
    const { waitingApproval, runState } = input;
    const pendingTool = pendingToolBatch.find((item) => item.plannerStep === output.activeToolPlannerStep);
    const waitingOnApproval = waitingApproval || /WAITING_FOR_(?:APPROVAL|USER)|(?:PENDING|REQUIRES)_APPROVAL/i.test(runState);
    if (pendingTool && waitingOnApproval) {
        // 审批是人工等待，不计入工具执行预算，恢复执行后从头计时。
        for (const item of pendingToolBatch)
            item.startedAt = Date.now();
    }
    else if (regularToolLimit > 0 && pendingTool && runState === 'RUN_STATE_RUNNING') {
        const elapsedMs = Date.now() - pendingTool.startedAt;
        if (elapsedMs >= pendingTool.timeoutMs) {
            await turnState.cancelClientLs?.();
            const error = new Error(`客户端工具调用超时（${Math.round(elapsedMs / 1000)} 秒），已停止本轮，未自动重试。`);
            error.toolStallTripped = true;
            while (input.turn.lifecycle.current() && pendingToolBatch.length > 0) {
                const item = pendingToolBatch.shift();
                onToolResult?.(item.syntheticStep, item.rawName, { output: '', error: error.message }, true);
            }
            throw error;
        }
    }
    if (!output.thinkingGuardReason && runState === 'RUN_STATE_RUNNING' && !pendingTool && !waitingOnApproval) {
        checkThinkingDurationOnly();
    }
    if (output.thinkingGuardReason) {
        if (turnState?.cancelClientLs)
            await turnState.cancelClientLs();
        const guardErr = new Error(output.thinkingGuardReason);
        guardErr.thinkingGuardTripped = true;
        guardErr.thinkingChars = output.thinkingGuardMeta?.thinkingChars || 0;
        guardErr.thinkingSeconds = output.thinkingGuardMeta?.thinkingSeconds || 0;
        throw guardErr;
    }
    const hasAnyTurnOutput = computeHasAnyTurnOutput({
        streamedThinkingCount: streamedThinkingByStep.size,
        totalStreamedRespChars: output.totalStreamedRespChars,
        finalResponseLength: output.finalResponseText.length,
        pendingToolCount: pendingToolBatch.length,
        toolSteps: metrics.toolSteps,
        waitingOnApproval,
        sawPlannerSuccess: output.sawPlannerSuccess,
    });
    if (firstOutputStallLimit > 0 &&
        (runState === 'RUN_STATE_RUNNING' || !runState) &&
        !waitingOnApproval &&
        !hasAnyTurnOutput &&
        metrics.turnDispatchedAt > 0 &&
        Date.now() - metrics.turnDispatchedAt >= firstOutputStallLimit) {
        await turnState?.cancelClientLs?.();
        const stallErr = createFirstOutputStallError(Date.now() - metrics.turnDispatchedAt, firstOutputStallLimit, session.convId);
        stallErr.endpoint = session.endpoint;
        throw stallErr;
    }
    return waitingOnApproval;
}
export function updateRunning(input) {
    const { output, absoluteMaxDeadline, stepIdleTimeoutMs, shouldArchive, session, archive, convTitle, effectiveTags, fetchImpl, log } = input.turn;
    const { waitingApproval, convArchivedNow } = input;
    output.sawRunningOrNewStep = true;
    output.idlePollsAfterNewUserInput = 0;
    if (output.waitingForAsyncImageSubagent) {
        output.waitingForAsyncImageSubagent = false;
        output.asyncImageSubagentWoke = true;
        output.idleDeadline = Math.min(absoluteMaxDeadline, Date.now() + stepIdleTimeoutMs);
    }
    if (shouldArchive && !session.deferMidTurnArchive && !waitingApproval && !session.unarchivedForApproval) {
        if (!session.wasCreatedFresh && !session.followUpRunningReArchived) {
            session.followUpRunningReArchived = true;
            session.pendingArchivePromise = archive.update(session.endpoint, session.convId, true, {
                title: session.freshTitle || convTitle,
                tags: effectiveTags,
                fetchImpl,
                log,
            }, convArchivedNow === false);
        }
        else if (convArchivedNow === false && session.midTurnReArchiveCount < 3 && Date.now() - session.lastMidTurnReArchiveAt >= 1500) {
            session.midTurnReArchiveCount += 1;
            session.lastMidTurnReArchiveAt = Date.now();
            session.pendingArchivePromise = archive.update(session.endpoint, session.convId, true, {
                title: session.freshTitle || convTitle,
                tags: effectiveTags,
                fetchImpl,
                log,
            }, true);
        }
    }
}
export async function checkFinal(input) {
    const { output, callClientLsRpc, session, fetchImpl } = input;
    if (input.lifecycle.active() && !output.sawPlannerSuccess && !output.lastSystemError) {
        try {
            const checkTraj = await callClientLsRpc(session.endpoint, 'exa.language_server_pb.LanguageServerService/GetCascadeTrajectory', { cascadeId: session.convId }, 5000, fetchImpl);
            if (!input.lifecycle.active())
                return;
            const allSteps = Array.isArray(checkTraj?.trajectory?.steps) ? checkTraj.trajectory.steps : [];
            let scanFrom = session.rawTrajBaselineLen;
            if (scanFrom === 0 && session.baselineCount > 0 && allSteps.length > 0) {
                const lastUserIdx = allSteps.findLastIndex((s) => s?.type === 'CORTEX_STEP_TYPE_USER_INPUT');
                scanFrom = lastUserIdx >= 0 ? lastUserIdx + 1 : Math.min(allSteps.length, Math.max(0, session.maxDiskStepIdx));
            }
            const newSteps = allSteps.slice(scanFrom);
            for (const s of newSteps) {
                if (s?.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') {
                    const detail = formatCascadeErrorMessage(s.errorMessage?.error || s.errorMessage || s.error || {});
                    if (detail)
                        output.lastSystemError = detail;
                }
            }
            session.rawTrajBaselineLen = allSteps.length;
        }
        catch (cause) {
            fallbackChannel.publish('client-ls-runner:fallback:runPollLoop.callClientLsRpc', cause);
        }
    }
}
