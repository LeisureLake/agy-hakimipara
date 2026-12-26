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
