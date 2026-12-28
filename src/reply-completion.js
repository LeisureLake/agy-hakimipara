import { parsePlatformKey } from './platform-key.js';
// Called after transport acceptance. Keep first reply and final action clocks separate.
// Streaming bubbles update activity, but only the completed turn clears no-action state.
export function recordReplySuccess(state, replyAt, actionAt = replyAt, { partial = false } = {}) {
    state.lastAiReplyAt = replyAt;
    state.lastActionAt = actionAt;
    if (!partial && state.wakeConfig)
        state.wakeConfig.noActionCount = 0;
}
export function finishReplyTurn({ receipt, sendToolHit, turnStart, st, streamSt, fastReplyFirstSentAt, clock, key, ended, loadMonitor, runtimeMetrics, frame, wakeTiming, fastEnvelopeHandled, }) {
    const turnReplied = Boolean(receipt?.ackAt || sendToolHit || (turnStart > 0 && st.lastAiReplyAt >= turnStart));
    const turnLatencyMs = turnStart > 0 ? Math.max(0, Date.now() - turnStart) : 0;
    const streamedFirst = Number(streamSt?.sentCount) > 0;
    const firstBubbleAt = receipt?.ackAt || streamSt?.firstSentAt || fastReplyFirstSentAt;
    const firstBubbleMs = turnStart > 0 && firstBubbleAt >= turnStart ? Math.max(1, firstBubbleAt - turnStart) : 0;
    if (clock) {
        if (receipt?.readyAt)
            clock.readyAt = Math.min(clock.readyAt || Infinity, receipt.readyAt);
        if (receipt?.sendAt)
            clock.sendAt = receipt.sendAt;
        if (receipt?.ackAt && !sendToolHit && parsePlatformKey(key)?.platform === 'qq') {
            clock.qqTextReadyAt = receipt.readyAt;
        }
        if (firstBubbleAt > 0)
            clock.ackAt = firstBubbleAt;
        const reason = ended.reason || {};
        const message = String(reason.message || reason.error?.message || '');
        clock.sendFailed ||= receipt?.failed;
        clock.timedOut = receipt?.timedOut || /timeout|timed out|超时/i.test(message);
        clock.rateLimited = receipt?.rateLimited || /\b429\b|限流|rate limit/i.test(message);
        const status = reason.kind === 'aborted'
            ? 'cancelled'
            : reason.kind === 'error' || (clock.sendFailed && !clock.ackAt)
                ? 'failed'
                : clock.ackAt
                    ? 'acknowledged'
                    : clock.silent
                        ? 'silent'
                        : 'missingReceipt';
        if (status === 'acknowledged')
            loadMonitor.record(key, clock);
        runtimeMetrics.recordPerformance?.(clock, status);
    }
    const rawLsTimings = frame.event?.data?.timings || null;
    runtimeMetrics.recordTurnOutcome({
        replied: turnReplied,
        latencyMs: turnLatencyMs,
        delivery: wakeTiming && firstBubbleMs
            ? {
                intakeMs: wakeTiming.scheduledAt - wakeTiming.receivedAt,
                debounceMs: wakeTiming.wakeAt - wakeTiming.scheduledAt - (wakeTiming.retryWaitMs || 0),
                retryWaitMs: wakeTiming.retryWaitMs || 0,
                retryCount: wakeTiming.retryCount || 0,
                chat: wakeTiming.chat,
                content: wakeTiming.content,
                prepareMs: (wakeTiming.originalEnqueuedAt ?? wakeTiming.enqueuedAt) - wakeTiming.wakeAt,
                queueMs: turnStart - wakeTiming.enqueuedAt,
                endToEndMs: firstBubbleAt - wakeTiming.receivedAt,
                ...(receipt?.ackAt
                    ? {
                        beforeSendMs: receipt.readyAt - turnStart,
                        sendQueueMs: receipt.sendAt - receipt.readyAt,
                        transportMs: receipt.ackAt - receipt.sendAt,
                    }
                    : {}),
            }
            : null,
        key,
        backend: String(frame.event?.data?.backend || ''),
        stageTimings: rawLsTimings
            ? {
                ...rawLsTimings,
                firstBubbleMs: turnReplied ? firstBubbleMs : 0,
                totalTurnMs: turnLatencyMs || rawLsTimings.totalTurnMs || 0,
            }
            : turnReplied && turnStart > 0
                ? { firstBubbleMs, totalTurnMs: turnLatencyMs }
                : null,
        streamedFirstBubble: streamedFirst,
        streamSplitMode: streamedFirst ? String(streamSt?.splitMode || '') : '',
        fastTagUsed: Boolean(fastEnvelopeHandled),
    });
}
