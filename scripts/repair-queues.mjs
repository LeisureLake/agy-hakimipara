import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMuxAndNoticeRuntime } from '../src/bridge/mux-and-notice-runtime.js';
import { createSendChainAndPromptQueue } from '../src/bridge/qq-send-chain-and-prompt-queue.js';
import { createBurstAndV2Sender } from '../src/bridge/burst-and-v2-sender.js';
import { createContactsAndSessionRunner } from '../src/bridge/contacts-and-session-runner.js';
import { createDeliveryCursorManager } from '../src/bridge/delivery-cursors.js';
import { createMuxPendingAndNoticeHelpers } from '../src/bridge/mux-pending-and-notices.js';
import {
  cancelPendingRowsByCorrection, cancelRecalledMessage, isExplicitCorrectionCancelText, watchWakeMessages,
} from '../src/bridge/message-intake.js';

const dm = 'qq:private:101';
const group = 'qq:group:102';
const noop = () => {};
const no = () => false;

function sender(bot, log = noop) {
  return createSendChainAndPromptQueue({
    cfg: { sendDelayMs: 0 }, getBot: () => bot, sessionPolicy: () => 'allow',
    isSessionAllowedInCurrentMode: () => true, rememberSelfSentMessageId: noop,
    KNOWN_AGENT_TOKENS: [], EXTRA_PROTECTED_TOKENS: [], hasKnownTokenFragment: no,
    botPermissions: { evaluate: () => ({ allowed: true }) }, log, SEND_TIMEOUT_MS: 15000,
  });
}

test('纠正可重复，但不会复活真实平台撤回或影响其他发言人', () => {
  const a = { userId: 1, messageId: 11 };
  const b = { userId: 2, messageId: 22 };
  const rows = [a, b];
  const other = watchWakeMessages([b]);
  for (const correction of ['不对我说错了', '不对改成周五', '等等：有改动', '刚才那个不算']) {
    const before = watchWakeMessages(rows);
    assert.equal(before.aborted, false);
    assert.equal(cancelPendingRowsByCorrection(rows, 1, correction), 1);
    assert.equal(before.aborted, true);
    assert.equal(other.aborted, false);
  }
  const fresh = watchWakeMessages([a]);
  cancelRecalledMessage(a);
  assert.equal(fresh.aborted, true);
  assert.equal(cancelPendingRowsByCorrection(rows, 1, '撤回'), 0);
  assert.equal(watchWakeMessages([a]).aborted, true);
  for (const word of ['撤回功能在哪', '等等我', '别回头', '不对等关系']) {
    assert.equal(isExplicitCorrectionCancelText(word), false);
  }
});

test('中段失败保留已确认段数，停止尾段，下一条独立消息继续出队', async () => {
  const calls = [], ids = [], logs = [];
  const q = sender({ async sendPrivateMessage(_, segments) {
    calls.push(segments[0].data.text[0]);
    if (calls.length === 2) throw Error('模拟中段拒绝');
    return { message_id: calls.length };
  } }, (...msg) => logs.push(msg.join(' ')));
  assert.deepEqual(await Promise.all([
    q.sendToQQ(dm, '甲'.repeat(4000) + '乙'.repeat(4000) + '丙', { onSentMessageId: id => ids.push(id) }),
    q.sendToQQ(dm, '丁'),
  ]), [false, true]);
  assert.deepEqual(calls, ['甲', '乙', '丁']);
  assert.deepEqual(ids, [1]);
  assert.ok(logs.some(line => line.includes('已确认 1/3 段')));
  await q.sendChainFor(dm);
});

test('后续分段未获准时，队列不发送剩余内容，末次状态在完成后更新', async () => {
  let count = 0;
  const q = sender({ async sendPrivateMessage() { return { message_id: ++count }; } });
  assert.equal(await q.sendToQQ(dm, '旧'.repeat(8001), { checkCurrentTarget: () => count === 0 }), false);
  const next = q.sendToQQ(dm, '', { segments: [{ type: 'text', data: { text: '后续' } }] });
  assert.equal(q.lastSendSucceeded(dm), false);
  assert.equal(await next, true);
  assert.equal(count, 2);
  await q.sendChainFor(dm);
});

test('普通、合并转发、旧版连发和 V2 各自从出队时计算截止时间，保留微信参数', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const calls = [];
  const send = async (_, _msg, opts) => {
    calls.push(opts);
    return { message_id: calls.length };
  };
  const bot = { sendPrivateMessage: send, sendGroupMessage: send, call: send };
  const q = sender(bot);
  const waiting = Promise.withResolvers();
  q.rememberSendChain(group, waiting.promise);
  const out = q.sendToQQ(group, '先排队');
  t.mock.timers.setTime(120000);
  waiting.resolve();
  assert.equal(await out, true);
  assert.equal(await q.sendToQQ(dm, '私聊'), true);
  assert.equal(await q.sendToQQ(group, '合并转发', { forwardMode: 'force' }), true);
  assert.equal(await q.sendToQQ('wechat:group:22', '微信'), true);
  const burst = createBurstAndV2Sender({
    getCfg: () => ({}), getBotForKey: () => bot, hasKnownTokenFragment: no,
    sendChainFor: q.sendChainFor, rememberSendChain: q.rememberSendChain,
    captureSendGuard: () => noop, redactKnownTokensOnly: s => s, escapeCqText: s => s,
    withTimeout: p => p, lastSendFailed: q.lastSendFailed, SEND_TIMEOUT_MS: 15000, log: noop,
  });
  await burst.sendBurstToQQ(group, ['连发'], 0, 0);
  await burst.onebotSend('group', '102', '二代', null, null, group);
  await burst.onebotSend('group', '22', '微信二代', null, null, 'wechat:group:22');
  const normal = { timeoutMs: 14900, deadlineMs: 134900 };
  const probe = { timeoutMs: 10500, deadlineMs: 134900 };
  assert.deepEqual(calls, [probe, normal, normal, undefined, probe, probe, { timeoutMs: 20000 }]);
  await Promise.all([...q.sendChains.values()]);
});

test('私聊兜底只按当前发送回执确认已读和历史，旧状态不参与判断', async () => {
  const marked = [], recorded = [];
  let delivered = false;
  const mux = createMuxPendingAndNoticeHelpers({
    getCfg: () => ({}), getCurrentMode: () => 'reserved2', getSocialV2: () => ({}),
    getSocialV2State: () => ({ unread: [{ seq: 3 }] }), readThroughSeqV2: () => 3,
    acknowledgeMessagesV2: (_, seq) => marked.push(seq), recordSentMessagesV2: (_, texts) => recorded.push(texts),
    sendToQQ: async () => delivered, lastSendSucceeded: () => !delivered,
    isSocialEnabled: no, isSilentMarker: no, isInternalSummaryOutput: no, isTimerWakeReason: no,
    shouldBlockSilentReply: no, shouldAuditKey: no, hasKnownTokenFragment: no,
    log: noop, saveSocialV2State: noop, appendActivity: noop,
  });
  const turn = text => mux.handleLegacyOrFallbackTurnEnd({ key: dm, ended: { reason: { kind: 'completed' }, text } });
  await turn('失败的回复');
  assert.deepEqual(marked, []);
  delivered = true;
  await turn('确认的回复');
  assert.deepEqual(marked, [3]);
  assert.deepEqual(recorded, [['确认的回复']]);
});

test('审核通过但实际发送失败时，命令回执仍为失败', async () => {
  const runner = createContactsAndSessionRunner({
    getCfg: () => ({}), shouldAuditKey: no, hasKnownTokenFragment: no, sendToQQ: async () => false,
  });
  assert.equal(await runner.auditAndSend(dm, '普通文字'), false);
});

test('断线补发遇到失败保留游标，本次发送成功后才推进', async () => {
  let delivered = false;
  const cursors = createDeliveryCursorManager({
    stateDir: '.', reverse: new Map([['s', dm]]), readJsonSafe: () => null, atomicWriteJson: noop,
    getCurrentMode: () => 'chat', isCurrentSession: () => true, mdToPlain: s => s, isSilentMarker: no,
    shouldBlockSilentReply: no, shouldAuditKey: no, appendActivity: noop,
    sendToQQ: async () => delivered, lastSendSucceeded: () => !delivered,
  });
  const records = [
    { seq: 3, type: 'turn/start', data: { turn: 1 } },
    { seq: 4, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '补发' }] } } },
    { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  cursors.markTurnStarted('s', '1', 3);
  await cursors.replayCompletedTurns('s', records);
  assert.equal(cursors.deliveryCursors.get('s').deliveredSeq, -1);
  delivered = true;
  await cursors.replayCompletedTurns('s', records);
  assert.equal(cursors.deliveryCursors.get('s').deliveredSeq, 5);
});

test('无只读租约且宿主查询失败时，续答一次并标明未命中，不虚构租约', async () => {
  const leases = new Map(), prompts = [];
  let queries = 0;
  const mux = createMuxPendingAndNoticeHelpers({
    getCfg: () => ({}), getSocialV2: () => ({}), v2SessionAllowed: () => true,
    canonicalV2Key: k => k, hostLookupUsedKeys: new Set(), activeTurnReadOnlyLeases: leases,
    readThroughSeqV2: () => 4, armPendingWakeLease: noop, log: noop,
    webLookupFn: async () => { queries++; throw Error('离线查询失败'); },
    deliverPrompt: async (_, prompt) => { prompts.push(prompt); return { ok: true }; },
  });
  const out = await mux.handleFastSilentOrLookupEnvelope({
    key: group, frame: { sessionId: 'session' }, stFast: { recentMessages: [] },
    fastEnv: { kind: 'lookup', lookupType: 'web', query: '今天的天气' },
    v2TurnStartAt: new Map(), collectors: new Map(), turnLeaseNoted: new Set(),
    sendToolSucceededSessions: new Set(), pendingSendToolCalls: new Map(), toolCallNames: new Map(),
  });
  assert.equal(out.continuingLookup, true);
  assert.equal(queries, 1);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /hits="0"/);
  assert.equal(leases.size, 0);
});

function v2Sender(st, call) {
  const queue = sender({ call });
  return createBurstAndV2Sender({
    getCfg: () => ({}), getSocialV2: () => ({ conversations: new Map([[group, st]]) }),
    getBotForKey: () => ({ call }), hasKnownTokenFragment: no, captureSendGuard: () => noop,
    sendChainFor: queue.sendChainFor, rememberSendChain: queue.rememberSendChain,
    sendChainKey: k => k, runInActiveSendChain: (_, f) => f(), escapeCqText: s => s,
    rememberSelfSentMessageId: noop, sleep: async () => {}, log: noop,
  });
}

test('二代单条与首条快返都保留原始异常类型、错误码和实际发送列表', async () => {
  const cause = Object.assign(Error('确认超时'), { code: 'ONEBOT_TIMEOUT', retcode: 241 });
  const sender = v2Sender({}, async () => { throw cause; });
  for (const messages of [['单条'], ['首条', '尾条']]) {
    await assert.rejects(sender.sendMessagesV2(group, messages, [], null, null, { returnAfterFirst: true }), err => {
      assert.equal(err.cause, cause);
      assert.equal(err.code, cause.code);
      assert.equal(err.retcode, 241);
      assert.equal(err.sent.length, 0);
      assert.deepEqual(err.sent.messageIds, []);
      return true;
    });
  }
});

test('流式首泡超时或返回 241 后，不重发、不误报已读；明确未发送时仍能补发', async () => {
  for (const failure of [{ code: 'ONEBOT_TIMEOUT' }, { retcode: 241 }, { _notSentOverWs: true }]) {
    const st = { unread: [{ seq: 1, plain: '什么安排？' }], sendTimes: [], recentMessages: [], wakeConfig: { infinite: true } };
    const sent = [], ack = [], recorded = [];
    const pending = new Set([group]);
    const sender = v2Sender(st, async (_, params) => {
      sent.push(params.message.at(-1).data.text);
      if (sent.length === 1) throw Object.assign(Error('模拟异常'), failure);
      return { message_id: sent.length };
    });
    const yes = () => true;
    const runtime = createMuxAndNoticeRuntime({
      getCfg: () => ({ socialV2: { sticker: { enabled: false }, send: { fastReturnAfterFirst: false } } }),
      getState: () => ({ sessions: { [group]: 's' } }), getApi: () => ({}), getCurrentMode: () => 'reserved2',
      getIsAgyBackend: no, getSocial: () => ({ silentTurns: new Map(), exitingSessions: new Set() }),
      getSocialV2: () => ({ conversations: new Map([[group, st]]) }), getSocialV2State: () => st,
      reverse: new Map([['s', group]]), collectors: new Map(), v2TurnStartAt: new Map(), turnLeaseNoted: new Map(),
      sendToolSucceededSessions: new Set(), pendingSendToolCalls: new Map(), toolCallNames: new Map(),
      biliRuntime: { activeTurns: new Map() }, markReadCalledKeys: new Set(), wakeConfigUpdatedKeys: new Set(),
      wakeConfigMissCount: new Map(), pendingWakeKeys: pending, activeTurnReadOnlyLeases: new Map(),
      hostLookupUsedKeys: new Set(), activeWaits: new Map(), canonicalV2Key: k => k,
      botPermissions: { resetTurnCounters: noop, evaluate: () => ({ allowed: true }) },
      runtimeMetrics: { recordTurnOutcome: noop }, saveSocialV2State: noop, markTurnStarted: noop,
      markTurnDelivered: noop, recordSessionUsage: noop, isCurrentSession: yes, isSendToolName: no,
      v2SessionAllowed: yes, v2ToolEnabled: yes, shouldBlockSilentReply: no, shouldAuditKey: no,
      hasKnownTokenFragment: no, isSleepingConfigV2: no, readThroughSeqV2: () => 1, requestedReadThroughSeqV2: () => 1,
      acknowledgeMessagesV2: (_, seq) => ack.push(seq), ensureWakeableV2: noop, cancelReplyCheckV2: noop,
      computeGapsV2: () => [], sendMessagesV2: sender.sendMessagesV2,
      recordSentMessagesV2: (_, msgs) => recorded.push(...msgs), disarmPendingWakeLease: noop,
      defaultWakeConfigV2: () => ({ infinite: true }), replayPendingWakeReasonsV2: noop,
      isSilentMarker: no, isSocialEnabled: no, isTimerWakeReason: no, appendActivity: noop, log: noop,
    });
    const emit = (type, data) => runtime.processMuxEnvelope({ payload: {
      type: 'session/event', sessionId: 's', event: { type, time: Date.now(), data: { turn: 1, ...data } },
    } });
    const prefix = '<cat-reply seq="1">明天休息||';
    await emit('turn/start', { turnId: 't' });
    await emit('assistant/text_delta', { step: 1, fullText: prefix });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, ['明天休息']);
    await emit('assistant/message', { step: 1, message: { content: [{ type: 'text', text: prefix + '周一再来</cat-reply>' }] } });
    await emit('turn/end', { turnId: 't', reason: { kind: 'completed' } });
    assert.equal(pending.size, 0);
    assert.deepEqual(sent, failure._notSentOverWs ? ['明天休息', '明天休息', '周一再来'] : ['明天休息']);
    assert.deepEqual(ack, failure._notSentOverWs ? [1] : []);
    assert.deepEqual(recorded, failure._notSentOverWs ? ['明天休息', '周一再来'] : []);
  }
});
