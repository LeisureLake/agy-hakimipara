/**
 * DSH 会话断线重连交付游标与漏回合补发引擎 (src/bridge/delivery-cursors.js)
 *
 * 从 src/bridge.js 渐进剥离：
 * - state/delivery-cursors.json 会话在途/已交付水位持久化
 * - 断线快照 records 折叠为已完成回合并串行补发 chat / closed-agent 消息
 */
import path from 'node:path';

const VIDEO_TOOL_SUFFIX = '__qq_extract_and_send_video';

function parsePayload(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

// 实时流与重连快照共用这两个判断。仅观看不占发送队列，不在队列里保存工具参数。
export function isPendingSendCall(data, isSendToolName) {
  const name = data?.name;
  if (typeof name !== 'string' || !isSendToolName(name)) return false;
  if (!name.endsWith(VIDEO_TOOL_SUFFIX)) return true;
  const args = parsePayload(data.arguments ?? data.input ?? data);
  return args?.sendToChat !== false;
}

// 已匹配的非错误调用中，视频工具还需确认已发送。客户端可能只返回 {"ok":true}。
export function confirmsDelivery(name, resultBlock) {
  if (!name.endsWith(VIDEO_TOOL_SUFFIX)) return true;
  const text = resultBlock?.text;
  // MCP 可能在单行 JSON 后另附 read_file 提示，不能从标题或提示中匹配字段。
  const result = parsePayload(text) ?? (typeof text === 'string' && text.includes('\n')
    ? parsePayload(text.split('\n', 1)[0]) : null);
  return result?.ok !== false && result?.sent === true;
}

export function createDeliveryCursorManager({
  stateDir,
  reverse,
  readJsonSafe,
  atomicWriteJson,
  isSendToolName,
  getCurrentMode,
  getModeKnown,
  isCurrentSession,
  mdToPlain,
  isSilentMarker,
  shouldBlockSilentReply,
  shouldAuditKey,
  sensitiveRe,
  hasKnownTokenFragment,
  sendToQQ,
  lastSendSucceeded,
  appendActivity,
  recordSessionSnapshot,
  log = () => {},
}) {
  const DELIVERY_CURSOR_FILE = path.join(stateDir, 'delivery-cursors.json');
  const deliveryCursors = new Map();
  const pendingDeliveryReplays = new Map();
  const deliveryLocks = new Map();

  const eventSeq = (value) => {
    if (value === null || value === undefined || value === '') return -1;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : -1;
  };

  function runWithDeliveryLock(sessionId, task) {
    const previous = deliveryLocks.get(sessionId) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    let tail;
    tail = run.catch(() => {}).finally(() => {
      if (deliveryLocks.get(sessionId) === tail) deliveryLocks.delete(sessionId);
    });
    deliveryLocks.set(sessionId, tail);
    return run;
  }

  function loadDeliveryCursors() {
    const raw = readJsonSafe(DELIVERY_CURSOR_FILE, null);
    const sessions = raw?.sessions;
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return;
    for (const [sessionId, value] of Object.entries(sessions)) {
      if (!sessionId || !value || typeof value !== 'object') continue;
      const deliveredTurn = typeof value.deliveredTurn === 'string' ? value.deliveredTurn : '';
      const inflightTurn = typeof value.inflightTurn === 'string' ? value.inflightTurn : '';
      const deliveredSeq = eventSeq(value.deliveredSeq);
      const inflightSeq = eventSeq(value.inflightSeq);
      if (deliveredTurn || inflightTurn || deliveredSeq >= 0 || inflightSeq >= 0) {
        deliveryCursors.set(sessionId, { deliveredTurn, deliveredSeq, inflightTurn, inflightSeq });
      }
    }
  }

  function saveDeliveryCursors() {
    const sessions = {};
    for (const [sessionId, value] of deliveryCursors) {
      if (!reverse.has(sessionId)) continue;
      if (!value?.deliveredTurn && !value?.inflightTurn && !(value?.deliveredSeq >= 0) && !(value?.inflightSeq >= 0)) continue;
      sessions[sessionId] = {
        ...(value.deliveredTurn ? { deliveredTurn: value.deliveredTurn } : {}),
        ...(value.deliveredSeq >= 0 ? { deliveredSeq: value.deliveredSeq } : {}),
        ...(value.inflightTurn ? { inflightTurn: value.inflightTurn } : {}),
        ...(value.inflightSeq >= 0 ? { inflightSeq: value.inflightSeq } : {}),
      };
    }
    try {
      atomicWriteJson(DELIVERY_CURSOR_FILE, { version: 1, sessions });
    } catch (error) {
      log(`交付游标写入失败（重连补发可能重复一次）：${error?.message ?? error}`);
    }
  }

  function markTurnStarted(sessionId, turn, seq) {
    if (!sessionId || !turn) return;
    const value = String(turn);
    const seqValue = eventSeq(seq);
    const current = deliveryCursors.get(sessionId) ?? { deliveredTurn: '', deliveredSeq: -1, inflightTurn: '', inflightSeq: -1 };
    if (current.inflightTurn === value && current.inflightSeq === seqValue) return;
    current.inflightTurn = value;
    if (seqValue >= 0) current.inflightSeq = seqValue;
    deliveryCursors.set(sessionId, current);
    saveDeliveryCursors();
  }

  function markTurnDelivered(sessionId, turn, seq) {
    if (!sessionId || !turn) return;
    const value = String(turn);
    const seqValue = eventSeq(seq);
    const current = deliveryCursors.get(sessionId) ?? { deliveredTurn: '', deliveredSeq: -1, inflightTurn: '', inflightSeq: -1 };
    const currentSeq = eventSeq(current.deliveredSeq);
    const nextSeq = Math.max(currentSeq, seqValue);
    const advanceTurn = currentSeq < 0 || seqValue >= currentSeq;
    const changed = (advanceTurn && current.deliveredTurn !== value)
      || nextSeq !== currentSeq
      || (current.inflightTurn === value);
    if (!changed) return;
    if (advanceTurn) current.deliveredTurn = value;
    current.deliveredSeq = nextSeq;
    if (current.inflightTurn === value) current.inflightTurn = '';
    deliveryCursors.set(sessionId, current);
    saveDeliveryCursors();
  }

  function forgetDeliveryCursor(sessionId) {
    if (!sessionId || !deliveryCursors.delete(sessionId)) return;
    saveDeliveryCursors();
  }

  loadDeliveryCursors();

  function completedTurnsFromRecords(records) {
    if (!Array.isArray(records) || records.length === 0) return [];
    const turns = [];
    const pendingSends = new Map();
    let current = null;
    for (const entry of records) {
      const event = entry?.type === 'event' ? entry.event : entry;
      if (!event || typeof event !== 'object') continue;
      const seq = eventSeq(entry?.seq ?? event.seq);
      if (event.type === 'turn/start') {
        const turn = String(event.data?.turn ?? '');
        current = turn
          ? { turn, text: '', reasonKind: '', sendToolSucceeded: false, maxSeq: seq, endSeq: -1 }
          : null;
        if (current) turns.push(current);
        pendingSends.clear();
        continue;
      }
      if (!current) continue;
      if (seq >= 0) current.maxSeq = Math.max(current.maxSeq, seq);
      if (event.type === 'assistant/message') {
        if (String(event.data?.turn ?? '') !== current.turn) continue;
        for (const block of event.data?.message?.content ?? []) {
          if (block?.type === 'text' && typeof block.text === 'string') current.text += block.text;
        }
      } else if (event.type === 'tool/call') {
        const callId = event.data?.callId;
        if (callId != null && isPendingSendCall(event.data, isSendToolName)) {
          pendingSends.set(String(callId), event.data.name);
        }
      } else if (event.type === 'tool/result') {
        const callId = event.data?.message?.source?.callId;
        const toolName = callId != null ? pendingSends.get(String(callId)) : null;
        const resultBlock = event.data?.message?.content?.[0];
        const isError = event.data?.message?.isError === true || resultBlock?.isError === true;
        if (!isError && toolName && confirmsDelivery(toolName, resultBlock)) current.sendToolSucceeded = true;
        if (callId != null) pendingSends.delete(String(callId));
      } else if (event.type === 'turn/end') {
        if (String(event.data?.turn ?? '') !== current.turn) continue;
        current.reasonKind = String(event.data?.reason?.kind ?? '');
        current.endSeq = Math.max(current.maxSeq, seq);
        current = null;
        pendingSends.clear();
      }
    }
    return turns.filter((turn) => turn.reasonKind);
  }

  async function replayCompletedTurns(sessionId, records) {
    const currentMode = getCurrentMode();
    if (currentMode !== 'chat' && currentMode !== 'closed-agent') return;
    const key = reverse.get(sessionId);
    if (!key || !isCurrentSession(key, sessionId)) return;
    const completed = completedTurnsFromRecords(records);
    if (completed.length === 0) return;

    const cursor = deliveryCursors.get(sessionId);
    const watermark = cursor && cursor.deliveredSeq >= 0 ? cursor.deliveredSeq : null;
    const hasAllSeqs = completed.every((turn) => turn.endSeq >= 0);
    let missed = null;
    if (watermark != null && hasAllSeqs) {
      missed = completed.filter((turn) => turn.endSeq > watermark);
    } else {
      if (cursor?.deliveredTurn) {
        const index = completed.findIndex((turn) => turn.turn === cursor.deliveredTurn);
        if (index >= 0) missed = completed.slice(index + 1);
      }
      if (missed == null && (cursor?.inflightTurn || cursor?.inflightSeq >= 0)) {
        if (cursor.inflightTurn) {
          const index = completed.findIndex((turn) => turn.turn === cursor.inflightTurn);
          if (index >= 0) missed = completed.slice(index);
        }
        if (!missed && cursor.inflightSeq >= 0 && hasAllSeqs) {
          missed = completed.filter((turn) => turn.endSeq >= cursor.inflightSeq);
        }
      }
    }
    if (missed == null) {
      if (!cursor?.deliveredTurn && watermark == null) {
        const last = completed[completed.length - 1];
        markTurnDelivered(sessionId, last.turn, last.endSeq);
        log(`重连快照：初始化 ${key} 的交付游标（跳过窗口内 ${completed.length} 个历史回合）`);
      }
      return;
    }

    for (const turn of missed) {
      if (turn.reasonKind !== 'completed' || !turn.text.trim()) {
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      const plain = mdToPlain(turn.text);
      if (!plain.trim() || isSilentMarker(plain)) {
        if (isSilentMarker(plain)) log(`重连补发跳过 ${key} turn ${turn.turn}：模型选择了静默标记`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (turn.sendToolSucceeded) {
        log(`重连补发跳过 ${key} turn ${turn.turn}：该回合已通过 MCP 发送工具发出`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (shouldBlockSilentReply(key)) {
        log(`静默模式，重连补发跳过在途回复 (${key})`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      if (shouldAuditKey(key) && (sensitiveRe.test(plain) || hasKnownTokenFragment(plain))) {
        log(`⚠️ 断线期间的回复被安全策略拦截 (${key})，未补发`);
        appendActivity(`${key} 断线期间 agent 回复被拦截（疑似敏感信息/会话令牌）`);
        markTurnDelivered(sessionId, turn.turn, turn.endSeq);
        continue;
      }
      log(`重连补发断线期间完成的回复 (${key}, turn ${turn.turn}, seq ${turn.endSeq}, ${plain.length} 字)`);
      await sendToQQ(key, plain, { ai: true });
      if (!lastSendSucceeded(key)) {
        log(`重连补发发送失败，保留游标以便下次重连重试 (${key}, turn ${turn.turn})`);
        return;
      }
      appendActivity(`${key} 重连补发 agent 回复：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);
      markTurnDelivered(sessionId, turn.turn, turn.endSeq);
    }
  }

  async function handleSessionSnapshot(sessionId, snapshot) {
    recordSessionSnapshot(sessionId, snapshot);
    const records = snapshot?.records;
    if (!getModeKnown()) {
      if (Array.isArray(records) && records.length > 0) pendingDeliveryReplays.set(sessionId, records);
      return;
    }
    try {
      await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
    } catch (error) {
      log(`重连补发快照失败 ${sessionId}: ${error?.message ?? error}`);
    }
  }

  async function replayDeferredDeliveries() {
    if (!getModeKnown() || pendingDeliveryReplays.size === 0) return;
    const pending = [...pendingDeliveryReplays.entries()];
    pendingDeliveryReplays.clear();
    for (const [sessionId, records] of pending) {
      try {
        await runWithDeliveryLock(sessionId, () => replayCompletedTurns(sessionId, records));
      } catch (error) {
        log(`暂存快照补发失败 ${sessionId}: ${error?.message ?? error}`);
      }
    }
  }

  return {
    deliveryCursors,
    pendingDeliveryReplays,
    eventSeq,
    runWithDeliveryLock,
    loadDeliveryCursors,
    saveDeliveryCursors,
    markTurnStarted,
    markTurnDelivered,
    forgetDeliveryCursor,
    completedTurnsFromRecords,
    replayCompletedTurns,
    handleSessionSnapshot,
    replayDeferredDeliveries,
  };
}
