// Each session has an independent FIFO. A recall must never unblock a later
// ticket ahead of an earlier, still-running message.
export function createMessageIntake({ convKey, extensionManager, loadMonitor }) {
  const intake = new Map();

  function reserve(ticket, key, event) {
    let lane = intake.get(key);
    if (!lane) {
      lane = { tail: null, pending: new Set(), waiting: 0 };
      intake.set(key, lane);
    }
    ticket.id = String(event.message_id ?? event.msg_id ?? '');
    ticket.previous = lane.tail;
    ticket.lane = lane;
    lane.pending.add(ticket);
    loadMonitor.change('intake', 1);
    let resolve;
    const done = new Promise(r => { resolve = r; });
    lane.tail = ticket.previous ? Promise.all([ticket.previous, done]).then(() => {}) : done;
    ticket.release = () => {
      if (!lane.pending.has(ticket)) return;
      resolve();
      lane.pending.delete(ticket);
      if (ticket.waiting) lane.waiting--;
      const next = lane.pending.values().next().value;
      if (lane.waiting && next && !next.waiting && !next.dispatching) {
        next.textWaiting = true;
        next.pressure?.abort();
      }
      loadMonitor.change('intake', -1);
      if (!lane.pending.size) intake.delete(key);
    };
  }

  function recallIncoming(event) {
    const group = event.group_id ?? event.groupId;
    const key = convKey(group != null ? 'group' : 'private', String(group ?? event.user_id),
      event._channel === 'wechat' ? 'wechat' : 'qq');
    if (event.notice_type === 'friend_recall') extensionManager?.interruptReplyDelivery?.(key);
    for (const ticket of intake.get(key)?.pending ?? []) {
      const recalled = String(event.message_id);
      if (ticket.quotes?.has(recalled) && !ticket.dispatching) {
        ticket.quotes.delete(recalled);
        // 引用正文已拼入待提交消息时，宁可放弃该条也不能提交撤回的媒体和转发权限。
        if (ticket.resolvedQuotes.has(recalled)) ticket.staleQuote = true;
      }
      if (!ticket.id || ticket.id !== recalled) continue;
      ticket.recalled = true;
      if (!ticket.dispatching) ticket.release();
    }
  }

  async function waitForTurn(ticket, hasText) {
    // Only the oldest pending message can unblock this lane.
    if (!ticket.recalled && hasText && ticket.lane) {
      const first = ticket.lane.pending.values().next().value;
      if (first && first !== ticket && !first.dispatching) {
        ticket.waiting = true;
        ticket.lane.waiting++;
        first.textWaiting = true;
        first.pressure?.abort();
      }
    }
    const waitAt = performance.now();
    await ticket.previous;
    loadMonitor.sample('intakeQueueMs', performance.now() - waitAt);
  }

  return { reserve, recallIncoming, waitForTurn, isClear: key => !intake.has(key) };
}
// A recall replaces the message object. Track the original, never a platform-wide ID.
const recallControllers = new WeakMap();
export function watchWakeMessages(rows) {
  const signals = [];
  for (const row of rows) {
    if (!row || row.isSelf || row.recalled || row.messageId == null) continue;
    if (!recallControllers.has(row)) recallControllers.set(row, new AbortController());
    signals.push(recallControllers.get(row).signal);
  }
  return signals.length ? AbortSignal.any(signals) : null;
}

export function cancelRecalledMessage(row) {
  recallControllers.get(row)?.abort();
}

// “不对称”“撤回功能”等普通词组不触发取消，保留无标点的明确纠正。
const EXPLICIT_CORRECTION_CANCEL_RE = /^(?:不对|等等|等一下|慢着|先别回|别回|撤回|当我没说|算了不用了|我说错了|刚才(?:那个|那句|说的)(?:不算|发错了|搞错了|说错了|作废))(?=$|[，,！!。.；;：:、…\s]|我(?:说|写|打|发)错了|改成|应该是|刚才(?:那个|那句|说的)不算)/;

export function isExplicitCorrectionCancelText(rawText = '') {
  const s = String(rawText ?? '').trim();
  if (!s || s.length > 48) return false;
  return EXPLICIT_CORRECTION_CANCEL_RE.test(s);
}

/**
 * 同发言人紧跟发来明确纠正/撤回口令时，取消该发言人仍在排队/生成中的未发旧消息回合。
 */
export function cancelPendingRowsByCorrection(rows = [], senderId = '', incomingText = '') {
  const uid = String(senderId ?? '').trim();
  if (!uid || !isExplicitCorrectionCancelText(incomingText)) return 0;
  let cancelled = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.isSelf || row.recalled) continue;
    if (String(row.userId ?? '').trim() !== uid) continue;
    const previous = recallControllers.get(row);
    if (!previous || previous.signal.aborted) continue;
    // 纠正只取消旧轮。先解绑再通知，后续快照即便复用同一条未读也能获得新信号。
    // 平台撤回保留已取消的控制器，避免通过纠正口令重新激活它。
    recallControllers.delete(row);
    previous.abort();
    cancelled += 1;
  }
  return cancelled;
}
