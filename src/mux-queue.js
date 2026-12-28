import { fallbackChannel } from './runtime-error-telemetry.js';
import { loadMonitor } from './load-monitor.js';
function supersedes(prev, next) {
    if (prev?.type !== 'session/event' ||
        next?.type !== 'session/event' ||
        prev.event?.type !== 'assistant/text_delta' ||
        next.event?.type !== 'assistant/text_delta')
        return false;
    const a = prev.event.data, b = next.event.data;
    return (!!a &&
        !!b &&
        Number.isSafeInteger(a.turn) &&
        Number.isSafeInteger(a.step) &&
        a.turn === b.turn &&
        a.step === b.step &&
        !!a.fullText &&
        typeof a.fullText === 'string' &&
        typeof b.fullText === 'string' &&
        b.fullText.startsWith(a.fullText));
}
export function createMuxQueue(consume, { maxBacklog, burstReserve = 0, onError, monitor = loadMonitor }) {
    const cap = Math.max(16, Math.round(Number(maxBacklog) || 512));
    const reserve = Math.min(cap, 128, Math.max(0, Math.floor(burstReserve) || 0));
    const lanes = new Map();
    let pending = 0;
    let capacity = null;
    function waitForCapacity() {
        if (pending < cap * 3)
            return null;
        if (capacity)
            return capacity.promise;
        if (pending < cap * 3 + reserve) {
            for (const lane of lanes.values())
                if (lane.queue.length - lane.head >= cap * 2)
                    return null;
        }
        monitor.pause();
        capacity = Promise.withResolvers();
        return capacity.promise;
    }
    async function drain(key, lane) {
        try {
            while (lane.head < lane.queue.length) {
                const item = lane.queue[lane.head];
                lane.queue[lane.head++] = undefined;
                if (lane.head >= 64 && lane.head * 2 >= lane.queue.length) {
                    lane.queue = lane.queue.slice(lane.head);
                    lane.head = 0;
                }
                pending--;
                monitor.change('mux', -1);
                monitor.sample('muxQueueMs', performance.now() - item.at);
                if (capacity && pending <= 2 * cap) {
                    capacity.resolve();
                    capacity = null;
                }
                try {
                    await consume(item.envelope);
                }
                catch (e) {
                    try {
                        onError(key, e);
                    }
                    catch (cause) {
                        /* Reporting errors must not orphan queued turns. */
                        fallbackChannel.publish('mux-queue:fallback:drain.onError', cause);
                    }
                }
            }
        }
        finally {
            lanes.delete(key);
            monitor.change('lanes', -1);
        }
    }
    function enqueue(envelope) {
        const frame = envelope?.payload;
        const key = frame?.sessionId ? String(frame.sessionId) : '__global__';
        let lane = lanes.get(key);
        const fresh = !lane;
        if (!lane) {
            lane = { queue: [], head: 0, drainPromise: null };
            lanes.set(key, lane);
            monitor.change('lanes', 1);
        }
        const last = lane.queue.at(-1);
        if (frame?.sessionId &&
            last &&
            lane.queue.length - lane.head >= 8 &&
            supersedes(last.envelope.payload, frame)) {
            last.envelope = envelope;
            monitor.merge();
            return lane;
        }
        lane.queue.push({ envelope, at: performance.now() });
        pending++;
        monitor.change('mux', 1);
        // A synchronous consume callback can itself enqueue a frame before drain returns.
        if (fresh)
            lane.drainPromise = drain(key, lane);
        return lane;
    }
    async function flushAll() {
        while (lanes.size)
            await Promise.allSettled(Array.from(lanes.values(), (lane) => lane.drainPromise));
    }
    return { enqueue, flushAll, waitForCapacity, getActiveLaneCount: () => lanes.size };
}
