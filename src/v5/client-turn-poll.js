import fs from 'node:fs';
import path from 'node:path';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { UNSUPPORTED_CONV_SERVICE_ADDRS, forgetTrajectoryBaseline, createTranscriptFileWatcher, transcriptWatchDirs, createTrajectoryReader, mapCascadeRunStatus, detectCascadeWaitingApproval, } from '../client-ls/transcript-and-trajectory.js';
async function presentTarget(target, present) {
    try {
        await fs.promises.access(target);
        present.add(target);
        return true;
    }
    catch (cause) {
        const code = cause.code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR')
            fallbackChannel.publish('client-turn-poll:lookup:presentTarget', cause);
        return false;
    }
}
async function locateWatchTargets(dir, present) {
    if (await presentTarget(dir, present)) {
        await Promise.all(['transcript_full.jsonl', 'transcript.jsonl'].map(name => presentTarget(path.join(dir, name), present)));
    }
    else {
        const parent = path.dirname(dir);
        if (!await presentTarget(parent, present))
            await presentTarget(path.dirname(parent), present);
    }
}
// Never wait for filesystem discovery before starting the status RPC. Multiple
// timer wakes share the pending scan, and a closed turn drops its result.
export function createTurnWatcher(cid, home) {
    return createTranscriptFileWatcher(cid, home, async (closed) => {
        const dirs = await transcriptWatchDirs(cid, home);
        const present = new Set();
        for (let i = 0; i < dirs.length && !closed(); i += 8) {
            await Promise.all(dirs.slice(i, i + 8).map(dir => locateWatchTargets(dir, present)));
        }
        return { dirs, present };
    });
}
export function createCadence(input, pollLoopStartedAt, lastKnownRunState) {
    const { liveThinkingProbeIntervalMs, output, thinkingStartByStep, onTextDelta, needsFirstBubble, basePollMs, metrics, approvalCheckIntervalMs, session, } = input;
    const nowTs = Date.now();
    const pollElapsed = nowTs - pollLoopStartedAt;
    const configuredProbeMs = Number(liveThinkingProbeIntervalMs) || 550;
    const awaitingStatus = !lastKnownRunState && !output.sawPlannerSuccess && !output.lastSystemError;
    const mayBeRunning = awaitingStatus || lastKnownRunState === 'RUN_STATE_RUNNING' || !output.sawRunningOrNewStep;
    // Speedup 3: 推理模型正处于思考阶段 (thinkingStartByStep.size > 0) 时自动续期首泡冲刺窗口至 6500ms；
    // 首泡捕获后若已有磁盘 transcript 监听 (usingDiskTranscript)，立即停掉 180ms 高频轨迹采样，交由 fs.watch 零 RPC 驱动。
    const streaming = typeof onTextDelta === 'function' && mayBeRunning;
    const getSprintWindowMs = () => (thinkingStartByStep.size > 0 ? 6500 : 2500);
    const wantLiveStreamPre = streaming && pollElapsed < 8000 && (!output.usingDiskTranscript || needsFirstBubble());
    const inFirstBubbleSprint = wantLiveStreamPre && pollElapsed < getSprintWindowMs() && needsFirstBubble();
    const ultraEarlySprint = inFirstBubbleSprint && pollElapsed < 750;
    const effectivePollMs = basePollMs >= 100 && pollElapsed < 3500
        ? Math.min(basePollMs, ultraEarlySprint ? (metrics.pollTicks <= 2 ? 18 : 28) : inFirstBubbleSprint ? 42 : 55)
        : basePollMs;
    const defaultSprint = inFirstBubbleSprint && configuredProbeMs >= 350;
    const resolveFastProbeMs = () => {
        const curElapsed = Date.now() - pollLoopStartedAt;
        const activeSprint = streaming && configuredProbeMs >= 350 && curElapsed < getSprintWindowMs() && needsFirstBubble();
        if (activeSprint) {
            return curElapsed < 750 && output.totalStreamedRespChars < 32 ? 35 : 65;
        }
        const activeLivePre = streaming && curElapsed < 8000 && (!output.usingDiskTranscript || needsFirstBubble());
        return ((!output.usingDiskTranscript && curElapsed < 4000) || activeLivePre) && configuredProbeMs >= 350 ? 180 : Math.max(150, configuredProbeMs);
    };
    const fastProbeMs = resolveFastProbeMs();
    const preTrajInterval = mayBeRunning ? Math.min(fastProbeMs, approvalCheckIntervalMs) : approvalCheckIntervalMs;
    const supportsConvSvc = !UNSUPPORTED_CONV_SERVICE_ADDRS.has(session.endpoint.address);
    const shouldParallelProbeTraj = !supportsConvSvc || !output.usingDiskTranscript || nowTs - session.lastApprovalProbeAt >= preTrajInterval;
    if (defaultSprint && shouldParallelProbeTraj)
        metrics.sprintProbes += 1;
    return {
        supportsConvSvc,
        shouldParallelProbeTraj,
        mayBeRunning,
        wantLiveStreamPre,
        inFirstBubbleSprint,
        defaultSprint,
        resolveFastProbeMs,
        getSprintWindowMs,
        configuredProbeMs,
        effectivePollMs,
        preTrajInterval,
        fastProbeMs,
    };
}
function startProbe(input) {
    const { callClientLsRpc, session, fetchImpl, lifecycle, output, stateDir, consumeAvailableSteps, streamInFlightThinkingFromTrajectory, watchGuidedBubble, } = input.turn;
    const { supportsConvSvc, probe, shouldParallelProbeTraj } = input;
    const convPromise = supportsConvSvc
        ? callClientLsRpc(session.endpoint, 'product.v1.ConversationService/GetConversation', { conversationId: session.convId }, 6000, fetchImpl)
            .then((st) => ({ ok: true, st }))
            .catch((err) => ({ ok: false, err }))
        : Promise.resolve({ ok: false, skipped: true, err: undefined });
    let streamedTrajEarly = false;
    const processObservedTrajSteps = async (steps) => {
        if (!lifecycle.active() || !Array.isArray(steps))
            return;
        if (steps.length)
            session.lastObservedTrajLength = steps.length;
        if (session.usedCachedTrajBaseline && steps.length > 0 && steps.length < session.rawTrajBaselineLen && !output.trajectoryReader.progressed) {
            forgetTrajectoryBaseline(session.endpoint.address, session.convId, stateDir || '');
            session.usedCachedTrajBaseline = false;
            session.rawTrajBaselineLen = steps.findLastIndex((s) => s?.type === 'CORTEX_STEP_TYPE_USER_INPUT') + 1;
            output.trajectoryReader = createTrajectoryReader(session.rawTrajBaselineLen);
            output.inFlightMinStepIdx = session.rawTrajBaselineLen;
        }
        await consumeAvailableSteps(steps);
        if (lifecycle.active())
            streamInFlightThinkingFromTrajectory(steps);
    };
    const probeTrajectory = async () => {
        if (watchGuidedBubble && output.totalStreamedRespChars >= 64)
            output.guidedTailProbes++;
        session.lastApprovalProbeAt = Date.now();
        let res;
        try {
            res = await probe.read();
        }
        catch {
            return { ok: false, res: null };
        }
        const steps = res?.trajectory?.steps;
        if (Array.isArray(steps) && steps.length && lifecycle.active()) {
            try {
                await processObservedTrajSteps(steps);
                streamedTrajEarly = true;
            }
            catch (error) {
                return { ok: false, callbackError: error };
            }
        }
        return { ok: true, res };
    };
    const trajPromise = shouldParallelProbeTraj
        ? probeTrajectory()
        : Promise.resolve(null);
    return {
        probeTrajectory,
        convPromise,
        trajPromise,
        processObservedTrajSteps,
        get streamedTrajEarly() {
            return streamedTrajEarly;
        },
    };
}
async function sampleTrajectory(input, probes) {
    const { onTextDelta, metrics, needsFirstBubble, output, thinkingStartByStep, session, streamedThinkingByStep, pendingToolBatch, lifecycle, absoluteMaxDeadline, firstOutputStallLimit, basePollMs, consumeAvailableSteps, } = input.turn;
    const { mayBeRunning, wantLiveStreamPre, inFirstBubbleSprint, shouldParallelProbeTraj, defaultSprint, resolveFastProbeMs, transcriptWatcher, pollLoopStartedAt, getSprintWindowMs, configuredProbeMs, } = input;
    const { convPromise, probeTrajectory } = probes;
    let { trajPromise } = probes;
    let sampledAgain = false;
    const watchForFirstText = typeof onTextDelta === 'function' && mayBeRunning && (!metrics.firstTextAt || (wantLiveStreamPre && needsFirstBubble()));
    if (inFirstBubbleSprint || watchForFirstText) {
        let statusReady = false;
        let trajectoryReady = !shouldParallelProbeTraj;
        let stopSampling = false;
        const onTrajectory = (out) => {
            trajectoryReady = true;
            stopSampling = Boolean(output.thinkingGuardReason || out?.callbackError || (out?.ok && detectCascadeWaitingApproval(out.res)));
            const probeDue = (defaultSprint || thinkingStartByStep.size > 0) && out?.ok && Date.now() >= session.lastApprovalProbeAt + resolveFastProbeMs();
            if (statusReady || stopSampling || probeDue || !needsFirstBubble())
                transcriptWatcher.wakeForRpc();
            return out;
        };
        convPromise.then(() => {
            statusReady = true;
            if (trajectoryReady)
                transcriptWatcher.wakeForRpc();
        });
        if (shouldParallelProbeTraj)
            trajPromise = trajPromise.then(onTrajectory);
        const zeroProgressNow = () => !metrics.firstTextAt &&
            streamedThinkingByStep.size === 0 &&
            output.totalStreamedRespChars === 0 &&
            output.finalResponseText.length === 0 &&
            pendingToolBatch.length === 0 &&
            metrics.toolSteps === 0 &&
            !session.unarchivedForApproval &&
            !output.sawPlannerSuccess;
        while ((!statusReady || !trajectoryReady) &&
            lifecycle.active() &&
            !output.thinkingGuardReason &&
            !stopSampling &&
            Date.now() <
                Math.min(output.idleDeadline, absoluteMaxDeadline, firstOutputStallLimit > 0 && metrics.turnDispatchedAt > 0 && zeroProgressNow()
                    ? metrics.turnDispatchedAt + firstOutputStallLimit
                    : Infinity)) {
            const curSprintEnd = Math.min(pollLoopStartedAt + getSprintWindowMs(), output.idleDeadline, absoluteMaxDeadline);
            const sprint = (inFirstBubbleSprint || thinkingStartByStep.size > 0) && Date.now() < curSprintEnd && needsFirstBubble();
            const waitingBubble = Date.now() - pollLoopStartedAt < 8000 && needsFirstBubble();
            if (!sprint && metrics.firstTextAt && !waitingBubble)
                break;
            const memoryOnly = !sprint && waitingBubble && !output.usingDiskTranscript && metrics.lateMemoryProbes < 8;
            const curFastProbeMs = resolveFastProbeMs();
            const interval = sprint ? curFastProbeMs : Math.max(350, configuredProbeMs);
            const untilProbe = session.lastApprovalProbeAt + interval - Date.now();
            const canSample = (sprint || memoryOnly) && !statusReady && trajectoryReady;
            if (canSample && untilProbe <= 0) {
                trajectoryReady = false;
                sampledAgain = true;
                if (sprint)
                    metrics.sprintProbes += 1;
                else
                    metrics.lateMemoryProbes += 1;
                trajPromise = probeTrajectory().then(onTrajectory);
            }
            const diskWait = Math.min(150, Math.max(55, basePollMs));
            const waitMs = sprint
                ? Math.min(curSprintEnd - Date.now(), untilProbe > 0 ? untilProbe : curFastProbeMs)
                : canSample && untilProbe > 0
                    ? Math.min(diskWait, untilProbe)
                    : diskWait;
            const kind = await transcriptWatcher.wait(Math.max(5, waitMs));
            if (lifecycle.active() && kind !== 'rpc') {
                if (kind === 'fs_event')
                    metrics.fsWatchWakes += 1;
                await consumeAvailableSteps(null, kind === 'fs_event');
            }
        }
    }
    return { sampledAgain, trajPromise };
}
export async function readCycle(input) {
    const { lifecycle, session, onWaitingApproval, convTitle, log, archive, effectiveTags, fetchImpl } = input.turn;
    const { probe } = input;
    let runState = '';
    let latestTrajSteps = null;
    let waitingApproval = false;
    let convArchivedNow = null;
    let trajRes = null;
    if (!lifecycle.active())
        return null;
    const probes = startProbe(input);
    const { convPromise, processObservedTrajSteps } = probes;
    const { sampledAgain, trajPromise } = await sampleTrajectory(input, probes);
    const trajOut = await trajPromise;
    if (!lifecycle.active())
        return null;
    if (trajOut?.callbackError)
        throw trajOut.callbackError;
    // 冲刺采样期间若已命中思考超限熔断，不再阻塞等待慢速 GetConversation，确保单拍瞬时退出
    const convOut = input.turn.output.thinkingGuardReason ? null : await convPromise;
    if (!lifecycle.active())
        return null;
    if (convOut?.ok) {
        const st = convOut.st;
        runState = String(st?.state?.runState || st?.conversation?.state?.runState || '');
        const rawArchived = st?.conversation?.annotations?.archived ?? st?.annotations?.archived;
        if (typeof rawArchived === 'boolean')
            convArchivedNow = rawArchived;
    }
    else if (convOut?.err) {
        const errCode = Number(convOut.err?.status) || 0;
        const errMsg = String(convOut.err?.message || '');
        if (errCode === 501 || /unimplemented|unknown service|unknown method/i.test(errMsg)) {
            UNSUPPORTED_CONV_SERVICE_ADDRS.add(session.endpoint.address);
        }
    }
    if (trajOut?.ok) {
        trajRes = trajOut.res;
    }
    else if (!trajOut && !runState) {
        session.lastApprovalProbeAt = Date.now();
        try {
            trajRes = await probe.read();
        }
        catch (cause) {
            fallbackChannel.publish('client-ls-runner:lookup:runPollLoop.read', cause);
        }
    }
    if (!lifecycle.active())
        return null;
    if (trajRes) {
        latestTrajSteps = trajRes?.trajectory?.steps || null;
        if (detectCascadeWaitingApproval(trajRes)) {
            waitingApproval = true;
            runState = 'RUN_STATE_RUNNING';
            if (!session.unarchivedForApproval) {
                session.unarchivedForApproval = true;
                onWaitingApproval?.({ conversationId: session.convId, title: session.freshTitle || convTitle });
                if (session.pendingArchivePromise) {
                    await session.pendingArchivePromise.catch(() => null);
                }
                if (!lifecycle.active())
                    return null;
                log(`[client-ls] 会话 ${session.convId} (${convTitle}) 正在等待客户端权限审批，已自动取消归档并浮现至左侧栏`);
                await archive.update(session.endpoint, session.convId, false, {
                    title: `[需授权] ${convTitle}`,
                    tags: [...effectiveTags, 'needs-approval'],
                    fetchImpl,
                    log,
                });
            }
        }
        else if (!runState) {
            runState = mapCascadeRunStatus(trajRes?.status || trajRes?.trajectory?.status);
        }
        else if (sampledAgain &&
            runState === 'RUN_STATE_IDLE' &&
            mapCascadeRunStatus(trajRes?.status || trajRes?.trajectory?.status) === 'RUN_STATE_RUNNING') {
            runState = 'RUN_STATE_RUNNING';
        }
    }
    if (!lifecycle.active())
        return null;
    if (latestTrajSteps && !probes.streamedTrajEarly) {
        await processObservedTrajSteps(latestTrajSteps);
        if (!lifecycle.active())
            return null;
    }
    return { runState, latestTrajSteps, waitingApproval, convArchivedNow, convOut, trajOut };
}
