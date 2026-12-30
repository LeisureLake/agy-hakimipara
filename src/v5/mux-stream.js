import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createMuxQueue } from '../mux-queue.js';
import { createTurnCollector } from '../turn-collector.js';
import { parsePlatformKey } from '../platform-key.js';
import { errorMessage } from './mux-contracts.js';
export const DEFAULT_MAX_SESSION_LANE_BACKLOG = 512;
export function createVoicePlan(ports) {
    const { getCfg, speakVoiceV2, botPermissions, autoVoiceRng, wakeTimings, markTurnStarted, collectors, markTurnDelivered, v2TurnStartAt, turnLeaseNoted, } = ports;
    function canSessionAutoVoice(targetKey) {
        const cfg = getCfg();
        const sc = cfg?.socialV2?.smartChime;
        if (!sc || typeof sc !== 'object')
            return false;
        const pt = parsePlatformKey(targetKey);
        if (!pt || pt.platform !== 'qq')
            return false;
        const prob = pt.kind === 'private' ? Number(sc.privateAutoVoiceProb) || 0 : Number(sc.groupAutoVoiceProb) || 0;
        if (!(prob > 0))
            return false;
        if (cfg?.socialV2?.voice?.tts?.enabled !== true)
            return false;
        if (typeof speakVoiceV2 !== 'function')
            return false;
        if (pt.kind === 'group' && typeof botPermissions?.evaluate === 'function') {
            const perm = botPermissions.evaluate({
                action: 'sendVoice',
                actorRole: 'autonomous',
                groupId: String(pt.id),
                sessionKey: targetKey,
                commit: false,
            });
            if (!perm.allowed)
                return false;
        }
        return true;
    }
    function rollTurnAutoVoicePlan(targetKey) {
        if (!canSessionAutoVoice(targetKey)) {
            return { reserved: false, preRoll: undefined };
        }
        const cfg = getCfg();
        const sc = cfg?.socialV2?.smartChime;
        const pt = parsePlatformKey(targetKey);
        const prob = pt?.kind === 'private' ? Number(sc?.privateAutoVoiceProb) || 0 : Number(sc?.groupAutoVoiceProb) || 0;
        if (!(prob > 0))
            return { reserved: false, preRoll: undefined };
        const roll = Number(autoVoiceRng());
        const safeRoll = Number.isFinite(roll) ? roll : 1;
        return { reserved: safeRoll < prob, preRoll: safeRoll };
    }
    function isTurnAutoVoiceReserved(sessionId, targetKey) {
        if (!canSessionAutoVoice(targetKey))
            return false;
        const live = wakeTimings.get(sessionId);
        if (live && typeof live.autoVoiceReserved === 'boolean') {
            return live.autoVoiceReserved;
        }
        return true;
    }
    function trackTurnEvent(sessionId, event) {
        const persisted = event?.type === 'turn/start' ? markTurnStarted(sessionId, event.data?.turn, event.seq) : undefined;
        let collector = collectors.get(sessionId);
        if (!collector && event?.type === 'turn/start') {
            collector = createTurnCollector();
            collectors.set(sessionId, collector);
        }
        const ended = collector ? collector.push(event) : null;
        if (ended) {
            collectors.delete(sessionId);
        }
        else if (event?.type === 'turn/end' && (!collector || collector.size?.() === 0)) {
            collectors.delete(sessionId);
            v2TurnStartAt.delete(sessionId);
            turnLeaseNoted.delete(sessionId);
        }
        // The per-session mux queue waits for completion before consuming the next snapshot.
        const acknowledge = () => ended && markTurnDelivered(sessionId, ended.turn, event?.seq);
        return { collector, ended, persisted, acknowledge };
    }
    function emitFastReplyLive(apiInst, { sessionId, key: sessionKey, turnId, text, entries, streamed = false }) {
        if (typeof apiInst?.emitLive !== 'function')
            return;
        const normalizedEntries = Array.isArray(entries)
            ? entries.map((x) => String(x ?? '').trim()).filter(Boolean)
            : String(text ?? '').trim()
                ? [String(text).trim()]
                : [];
        if (normalizedEntries.length === 0)
            return;
        try {
            apiInst.emitLive({
                type: 'fast_reply',
                sessionId,
                key: sessionKey,
                ...(turnId ? { turnId } : {}),
                text: normalizedEntries[0],
                entries: normalizedEntries,
                streamed: Boolean(streamed),
            });
        }
        catch (cause) {
            fallbackChannel.publish('bridge.mux-pending-and-notices:notify:emitFastReplyLive.emitLive', cause);
        }
    }
    return { canSessionAutoVoice, rollTurnAutoVoicePlan, isTurnAutoVoiceReserved, trackTurnEvent, emitFastReplyLive };
}
function createDisconnectCleanup(ports) {
    const { getSocial, fastStreamStates, wakeTimings, activeTurnIds, collectors, learnerCollectors, onStreamFinally, learnerWaiters, sendToolSucceededSessions, pendingSendToolCalls, v2TurnStartAt, toolCallNames, pendingWakeKeys, clearAllPendingWakeLeases, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, activeWaits, } = ports;
    return function clearDisconnectedStream() {
        const social = getSocial();
        fastStreamStates.clear();
        wakeTimings.clear();
        activeTurnIds.clear();
        collectors.clear();
        learnerCollectors.clear();
        onStreamFinally?.();
        for (const [, waiters] of learnerWaiters.entries()) {
            for (const w of Array.isArray(waiters) ? waiters : []) {
                try {
                    clearTimeout(w.timer);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.mux-pending-and-notices:cleanup:pumpMux.clearTimeout', cause);
                }
                try {
                    w.reject?.(new Error('事件流已断开'));
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.mux-pending-and-notices:fallback:pumpMux.reject', cause);
                }
            }
        }
        learnerWaiters.clear();
        social?.silentTurns?.clear();
        sendToolSucceededSessions.clear();
        pendingSendToolCalls.clear();
        v2TurnStartAt.clear();
        toolCallNames.clear();
        pendingWakeKeys.clear();
        clearAllPendingWakeLeases();
        social?.exitingSessions?.clear();
        wakeConfigUpdatedKeys.clear();
        markReadCalledKeys.clear();
        wakeConfigMissCount.clear();
        activeWaits.clear();
    };
}
export function createStream(ports, disconnect) {
    const { getApi, getState, withTimeout, refreshMode, DSH_CONTROL_TIMEOUT_MS, refreshPresetList, reconcileSessionPolicies, getProcessMuxEnvelope, log, getCfg, getIsAgyBackend, sleep, } = ports;
    async function* sessionEvents() {
        const api = getApi();
        const state = getState();
        await withTimeout(refreshMode({ requireOnline: true }), DSH_CONTROL_TIMEOUT_MS, '恢复会话模式校验');
        await withTimeout(refreshPresetList({ requireOnline: true }), DSH_CONTROL_TIMEOUT_MS, '恢复会话 preset 校验');
        reconcileSessionPolicies();
        for (const sessionId of Object.values(state.sessions))
            api.events.follow(sessionId);
        yield* api.events.mux({});
    }
    function createMuxSessionDispatcher({ maxBacklog = DEFAULT_MAX_SESSION_LANE_BACKLOG } = {}) {
        return createMuxQueue((env) => getProcessMuxEnvelope()(env), {
            maxBacklog,
            burstReserve: 128,
            onError: (key, error) => log('会话事件处理异常 (' + key + '):', errorMessage(error) ?? error),
        });
    }
    async function pumpMux() {
        let retryMs = 3000;
        let failureStreak = 0;
        for (;;) {
            let framesThisStream = 0;
            const maxBacklogCfg = Number(getCfg()?.socialV2?.fastPath?.maxMuxSessionBacklog) || DEFAULT_MAX_SESSION_LANE_BACKLOG;
            const dispatcher = createMuxSessionDispatcher({ maxBacklog: maxBacklogCfg });
            try {
                log(getIsAgyBackend() ? '连接 AGY CLI 事件流…' : '连接 DSH 事件流…');
                for await (const envelope of sessionEvents()) {
                    framesThisStream += 1;
                    dispatcher.enqueue(envelope);
                    const capacity = dispatcher.waitForCapacity();
                    if (capacity)
                        await capacity;
                }
                await dispatcher.flushAll();
                log(`推理引擎事件流已结束（本次收到 ${framesThisStream} 帧）`);
            }
            catch (error) {
                log('事件流中断:', errorMessage(error) ?? error);
                await dispatcher.flushAll();
            }
            finally {
                disconnect();
            }
            if (framesThisStream > 0) {
                failureStreak = 0;
                retryMs = 3000;
            }
            else {
                failureStreak += 1;
                retryMs = Math.min(30000, retryMs * 2);
                if (failureStreak === 3) {
                    log('⚠️ 连续多次连上 DSH 事件流后一帧都没收到就断开：多半是 DSH 侧事件流协议/版本不匹配' +
                        '（可在 DSH 里核对版本，或查看 issue #34）。已改为指数退避重连，不再每 3 秒刷屏。');
                }
            }
            await sleep(retryMs);
        }
    }
    return { createMuxSessionDispatcher, pumpMux };
}
export function createMuxStreamPumpAndAutoVoice(ports) {
    return { ...createVoicePlan(ports), ...createStream(ports, createDisconnectCleanup(ports)) };
}
