import { inOrder, writeJsonAsync } from '../v5/atomic-json-writer.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * DSH 会话断线重连交付游标与漏回合补发引擎 (src/bridge/delivery-cursors.js)
 *
 * 从 src/bridge.js 渐进剥离：
 * - state/delivery-cursors.json 会话在途/已交付水位持久化
 * - 断线快照 records 折叠为已完成回合并串行补发 chat / closed-agent 消息
 */
import path from 'node:path';
import { isSuppressedSendToolArgs, isSuppressedSendToolResult } from './bootstrap-fs-and-lock.js';
function setupDelivery({ stateDir, reverse, readJsonSafe, atomicWriteJson, isSendToolName, getCurrentMode, getModeKnown, isCurrentSession, mdToPlain, isSilentMarker, shouldBlockSilentReply, shouldAuditKey, sensitiveRe, hasKnownTokenFragment, sendToQQ, lastSendSucceeded, appendActivity, recordSessionSnapshot, log = () => { }, }) {
    const DELIVERY_CURSOR_FILE = path.join(stateDir, 'delivery-cursors.json');
    const deliveryCursors = new Map();
    const pendingDeliveryReplays = new Map();
    const deliveryLocks = new Map();
    return {
        deliveryLocks,
        readJsonSafe,
        DELIVERY_CURSOR_FILE,
        deliveryCursors,
        reverse,
        atomicWriteJson,
        log,
        isSendToolName,
        getCurrentMode,
        isCurrentSession,
        mdToPlain,
        isSilentMarker,
        shouldBlockSilentReply,
        shouldAuditKey,
        sensitiveRe,
        hasKnownTokenFragment,
        appendActivity,
        sendToQQ,
        lastSendSucceeded,
        recordSessionSnapshot,
        getModeKnown,
        pendingDeliveryReplays,
    };
}
function createCursorState({ deliveryLocks, readJsonSafe, DELIVERY_CURSOR_FILE, deliveryCursors, reverse, atomicWriteJson, log, }) {
    const eventSeq = (value) => {
        if (value === null || value === undefined || value === '')
            return -1;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : -1;
    };
    function runWithDeliveryLock(sessionId, task) {
        const previous = deliveryLocks.get(sessionId) ?? Promise.resolve();
        const run = previous.catch((cause) => fallbackChannel.publish('bridge.delivery-cursors:fallback:run', cause)).then(task);
        let tail;
        tail = run
            .then(() => { }, () => { })
            .finally(() => {
            if (deliveryLocks.get(sessionId) === tail)
                deliveryLocks.delete(sessionId);
        });
        deliveryLocks.set(sessionId, tail);
        return run;
    }
    function loadDeliveryCursors() {
        const raw = readJsonSafe(DELIVERY_CURSOR_FILE, null);
        const sessions = raw?.sessions;
        if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions))
            return;
        for (const [sessionId, value] of Object.entries(sessions)) {
            if (!sessionId || !value || typeof value !== 'object')
                continue;
            const deliveredTurn = typeof value.deliveredTurn === 'string' ? value.deliveredTurn : '';
            const inflightTurn = typeof value.inflightTurn === 'string' ? value.inflightTurn : '';
            const deliveredSeq = eventSeq(value.deliveredSeq);
            const inflightSeq = eventSeq(value.inflightSeq);
            if (deliveredTurn || inflightTurn || deliveredSeq >= 0 || inflightSeq >= 0) {
                deliveryCursors.set(sessionId, { deliveredTurn, deliveredSeq, inflightTurn, inflightSeq });
            }
        }
    }
    function cursorPayload(rows) {
        const sessions = {};
        for (const [sessionId, value] of rows) {
            if (!reverse.has(sessionId))
                continue;
            if (!value?.deliveredTurn && !value?.inflightTurn && !(value?.deliveredSeq >= 0) && !(value?.inflightSeq >= 0))
                continue;
            sessions[sessionId] = {
                ...(value.deliveredTurn ? { deliveredTurn: value.deliveredTurn } : {}),
                ...(value.deliveredSeq >= 0 ? { deliveredSeq: value.deliveredSeq } : {}),
                ...(value.inflightTurn ? { inflightTurn: value.inflightTurn } : {}),
                ...(value.inflightSeq >= 0 ? { inflightSeq: value.inflightSeq } : {}),
            };
        }
        return { version: 1, sessions };
    }
    let writing = false;
    let retired = 0;
    const uncommitted = new Map();
    function saveDeliveryCursors() {
        atomicWriteJson(DELIVERY_CURSOR_FILE, cursorPayload(deliveryCursors));
    }
    async function commit(id, next) {
        const rows = new Map(deliveryCursors);
        rows.set(id, next);
        writing = true;
        try {
            let generation;
            do {
                generation = retired;
                await writeJsonAsync(atomicWriteJson, DELIVERY_CURSOR_FILE, cursorPayload(rows));
            } while (generation !== retired);
            if (reverse.has(id))
                deliveryCursors.set(id, next);
            uncommitted.delete(id);
        }
        catch (error) {
            if (reverse.has(id))
                uncommitted.set(id, next);
            log('交付游标未写入，待重试');
            throw error;
        }
        finally {
            writing = false;
        }
    }
    function unchanged(old, next) {
        return old && old.deliveredTurn === next.deliveredTurn && old.deliveredSeq === next.deliveredSeq &&
            old.inflightTurn === next.inflightTurn && old.inflightSeq === next.inflightSeq;
    }
    function advance(id, turn, seq, delivered) {
        if (!id || !turn)
            return;
        const originalKey = reverse.get(id);
        return inOrder(DELIVERY_CURSOR_FILE, async () => {
            if (!originalKey || reverse.get(id) !== originalKey)
                return;
            const old = uncommitted.get(id) ?? deliveryCursors.get(id);
            const current = old ? { ...old } : { deliveredTurn: '', deliveredSeq: -1, inflightTurn: '', inflightSeq: -1 };
            const value = String(turn);
            const n = eventSeq(seq);
            if (delivered) {
                if (current.deliveredSeq < 0 || n >= current.deliveredSeq)
                    current.deliveredTurn = value;
                current.deliveredSeq = Math.max(current.deliveredSeq, n);
                if (current.inflightTurn === value)
                    current.inflightTurn = '';
            }
            else {
                current.inflightTurn = value;
                if (n >= 0)
                    current.inflightSeq = n;
            }
            if (!uncommitted.has(id) && unchanged(old, current))
                return;
            await commit(id, current);
        });
    }
    function markTurnStarted(id, turn, seq) {
        return advance(id, turn, seq, false);
    }
    function markTurnDelivered(id, turn, seq) {
        return advance(id, turn, seq, true);
    }
    function flushSession(id) {
        return inOrder(DELIVERY_CURSOR_FILE, async () => {
            const row = uncommitted.get(id);
            if (row && reverse.has(id))
                await commit(id, row);
        });
    }
    function forgetDeliveryCursor(sessionId) {
        if (!sessionId)
            return;
        uncommitted.delete(sessionId);
        const removed = deliveryCursors.delete(sessionId);
        retired++;
        if (!writing && removed) {
            try {
                saveDeliveryCursors();
            }
            catch (error) {
                log('注销交付游标写入失败，重启后按有效会话过滤');
                fallbackChannel.publish('bridge.delivery-cursors:forget', error);
            }
        }
    }
    loadDeliveryCursors();
    return { eventSeq, flushSession, markTurnDelivered, runWithDeliveryLock, loadDeliveryCursors, saveDeliveryCursors, markTurnStarted, forgetDeliveryCursor };
}
function createTurnReader({ isSendToolName }, { eventSeq }) {
    function recordToolCall(calls, data) {
        if (data?.callId == null)
            return;
        const args = data.arguments ?? data.input ?? data;
        calls.set(String(data.callId), isSuppressedSendToolArgs(args) ? '' : String(data.name ?? ''));
    }
    function consumeSendReceipt(calls, data) {
        const message = data?.message;
        const callId = message?.source?.callId;
        if (callId == null)
            return false;
        const id = String(callId);
        const name = calls.get(id) ?? '';
        calls.delete(id);
        const block = message?.content?.[0];
        return message?.isError !== true && block?.isError !== true &&
            isSendToolName(name) && !isSuppressedSendToolResult(block?.text, name);
    }
    function completedTurnsFromRecords(records) {
        if (!Array.isArray(records) || records.length === 0)
            return [];
        const turns = [];
        const callNames = new Map();
        let current = null;
        for (const entry of records) {
            const event = entry?.type === 'event' ? entry.event : entry;
            if (!event || typeof event !== 'object')
                continue;
            const seq = eventSeq(entry?.seq ?? event.seq);
            if (event.type === 'turn/start') {
                const turn = String(event.data?.turn ?? '');
                current = turn ? { turn, text: '', reasonKind: '', sendToolSucceeded: false, maxSeq: seq, endSeq: -1 } : null;
                if (current)
                    turns.push(current);
                callNames.clear();
                continue;
            }
            if (!current)
                continue;
            if (seq >= 0)
                current.maxSeq = Math.max(current.maxSeq, seq);
            if (event.type === 'assistant/message') {
                if (String(event.data?.turn ?? '') !== current.turn)
                    continue;
                for (const block of event.data?.message?.content ?? []) {
                    if (block?.type === 'text' && typeof block.text === 'string')
                        current.text += block.text;
                }
            }
            else if (event.type === 'tool/call') {
                recordToolCall(callNames, event.data);
            }
            else if (event.type === 'tool/result') {
                if (consumeSendReceipt(callNames, event.data))
                    current.sendToolSucceeded = true;
            }
            else if (event.type === 'turn/end') {
                if (String(event.data?.turn ?? '') !== current.turn)
                    continue;
                current.reasonKind = String(event.data?.reason?.kind ?? '');
                current.endSeq = Math.max(current.maxSeq, seq);
                current = null;
                callNames.clear();
            }
        }
        return turns.filter((turn) => turn.reasonKind);
    }
    return { completedTurnsFromRecords };
}
function hasDelivery(cursor) {
    return cursor && (cursor.deliveredTurn || cursor.deliveredSeq >= 0);
}
function selectMissedTurns(completed, cursor) {
    if (!cursor)
        return null;
    const sequenced = completed.every(turn => turn.endSeq >= 0);
    if (cursor.deliveredSeq >= 0 && sequenced)
        return completed.filter(turn => turn.endSeq > cursor.deliveredSeq);
    if (cursor.deliveredTurn) {
        const end = completed.findIndex(turn => turn.turn === cursor.deliveredTurn);
        if (end >= 0)
            return completed.slice(end + 1);
    }
    if (cursor.inflightTurn) {
        const start = completed.findIndex(turn => turn.turn === cursor.inflightTurn);
        if (start >= 0)
            return completed.slice(start);
    }
    if (cursor.inflightSeq >= 0 && sequenced)
        return completed.filter(turn => turn.endSeq >= cursor.inflightSeq);
    return null;
}
function createReplay({ getCurrentMode, reverse, isCurrentSession, deliveryCursors, log, mdToPlain, isSilentMarker, shouldBlockSilentReply, shouldAuditKey, sensitiveRe, hasKnownTokenFragment, appendActivity, sendToQQ, lastSendSucceeded, }, { markTurnDelivered, flushSession }, { completedTurnsFromRecords }) {
    function replayText(key, turn) {
        if (turn.reasonKind !== 'completed' || !turn.text.trim()) {
            return null;
        }
        const plain = mdToPlain(turn.text);
        if (!plain.trim() || isSilentMarker(plain)) {
            if (isSilentMarker(plain))
                log(`重连补发跳过 ${key} turn ${turn.turn}：模型选择了静默标记`);
            return null;
        }
        if (turn.sendToolSucceeded) {
            log(`重连补发跳过 ${key} turn ${turn.turn}：该回合已通过 MCP 发送工具发出`);
            return null;
        }
        if (shouldBlockSilentReply(key)) {
            log(`静默模式，重连补发跳过在途回复 (${key})`);
            return null;
        }
        if (shouldAuditKey(key) && (sensitiveRe.test(plain) || hasKnownTokenFragment(plain))) {
            log(`⚠️ 断线期间的回复被安全策略拦截 (${key})，未补发`);
            appendActivity(`${key} 断线期间 agent 回复被拦截（疑似敏感信息/会话令牌）`);
            return null;
        }
        return plain;
    }
    async function replayCompletedTurns(sessionId, records) {
        const currentMode = getCurrentMode();
        if (currentMode !== 'chat' && currentMode !== 'closed-agent')
            return;
        const key = reverse.get(sessionId);
        if (!key || !isCurrentSession(key, sessionId))
            return;
        const completed = completedTurnsFromRecords(records);
        if (completed.length === 0)
            return;
        await flushSession(sessionId);
        const bound = () => reverse.get(sessionId) === key && isCurrentSession(key, sessionId);
        const current = () => bound() && getCurrentMode() === currentMode;
        if (!current())
            return;
        const cursor = deliveryCursors.get(sessionId);
        const missed = selectMissedTurns(completed, cursor);
        if (missed == null) {
            if (!hasDelivery(cursor)) {
                const last = completed[completed.length - 1];
                await markTurnDelivered(sessionId, last.turn, last.endSeq);
                log(`重连快照：初始化 ${key} 的交付游标（跳过窗口内 ${completed.length} 个历史回合）`);
            }
            return;
        }
        for (const turn of missed) {
            if (!current())
                return;
            const plain = replayText(key, turn);
            if (plain !== null) {
                log(`重连补发断线期间完成的回复 (${key}, turn ${turn.turn}, seq ${turn.endSeq}, ${plain.length} 字)`);
                const receipt = await sendToQQ(key, plain, { ai: true });
                // A receipt belongs to the original conversation, even if the host reused its id.
                if (!bound())
                    return;
                const delivered = typeof receipt === 'boolean' ? receipt : lastSendSucceeded(key);
                if (!delivered) {
                    log(`重连补发发送失败，保留游标以便下次重连重试 (${key}, turn ${turn.turn})`);
                    return;
                }
                appendActivity(`${key} 重连补发 agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
            }
            await markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        }
    }
    return { replayCompletedTurns };
}
function createSnapshotHandler({ recordSessionSnapshot, getModeKnown, pendingDeliveryReplays, log, }, { runWithDeliveryLock }, { replayCompletedTurns }) {
    async function handleSessionSnapshot(sessionId, snapshot) {
        recordSessionSnapshot(sessionId, snapshot);
        const records = snapshot?.records;
        if (!getModeKnown()) {
            if (Array.isArray(records) && records.length > 0)
                pendingDeliveryReplays.set(sessionId, records);
            return;
        }
        try {
            await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
        }
        catch (error) {
            log(`重连补发快照失败 ${sessionId}: ${error instanceof Error ? error.message : error}`);
        }
    }
    async function replayDeferredDeliveries() {
        if (!getModeKnown() || pendingDeliveryReplays.size === 0)
            return;
        const pending = [...pendingDeliveryReplays.entries()];
        pendingDeliveryReplays.clear();
        for (const [sessionId, records] of pending) {
            try {
                await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
            }
            catch (error) {
                log(`暂存快照补发失败 ${sessionId}: ${error instanceof Error ? error.message : error}`);
            }
        }
    }
    return { handleSessionSnapshot, replayDeferredDeliveries };
}
export function createDeliveryCursorManager(options) {
    const input = setupDelivery(options);
    const cursorState = createCursorState(input);
    const turnReader = createTurnReader(input, cursorState);
    const replay = createReplay(input, cursorState, turnReader);
    const snapshotHandler = createSnapshotHandler(input, cursorState, replay);
    return {
        deliveryCursors: input.deliveryCursors,
        pendingDeliveryReplays: input.pendingDeliveryReplays,
        eventSeq: cursorState.eventSeq,
        runWithDeliveryLock: cursorState.runWithDeliveryLock,
        loadDeliveryCursors: cursorState.loadDeliveryCursors,
        saveDeliveryCursors: cursorState.saveDeliveryCursors,
        markTurnStarted: cursorState.markTurnStarted,
        markTurnDelivered: cursorState.markTurnDelivered,
        forgetDeliveryCursor: cursorState.forgetDeliveryCursor,
        completedTurnsFromRecords: turnReader.completedTurnsFromRecords,
        replayCompletedTurns: replay.replayCompletedTurns,
        handleSessionSnapshot: snapshotHandler.handleSessionSnapshot,
        replayDeferredDeliveries: snapshotHandler.replayDeferredDeliveries,
    };
}
