import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExtensionManager } from '../src/extensions-loader.js';
import { attachOneBotEventDispatch } from '../src/events/onebot-dispatch.js';
import { createBurstAndV2Sender } from '../src/bridge/burst-and-v2-sender.js';
import { createMuxAndNoticeRuntime } from '../src/bridge/mux-and-notice-runtime.js';
import { createRuntimeMetrics } from '../src/runtime-metrics.js';
import { createSessionsAndLiveRoutes } from '../src/routes/sessions-and-live.js';
import { convKey, escapeCqText, ignoredSender } from '../src/bridge/bootstrap-fs-and-lock.js';
import { createConfigAndTokenGuard } from '../src/bridge/config-and-token-guard.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { createWakePromptAndScheduler } from '../src/bridge/wake-prompt-and-scheduler.js';
import { createReplySubscriptions } from '../src/extensions/reply-subscriptions.js';
import { sanitizeDisplayName } from '../src/memory-sqlite.js';
import * as tickets from '../src/bridge/reply-ticket.js';
import { extractStreamableFastReplyPrefix, parseV2FastEnvelope } from '../src/v2-hybrid-speedup.js';
import { createReplyReceipt } from '../src/bridge/reply-delivery.js';
import { REQUIRED_RUNTIME_FILES } from '../src/install-manifest.js';
import { verifyStagingIntegrity } from '../src/self-updater.js';

test('updates reject a missing reply delivery module before installation', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-staging-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  for (const parts of REQUIRED_RUNTIME_FILES) {
    const file = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'stub');
  }
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"4.5.6"}');
  verifyStagingIntegrity(root);
  for (const rel of ['src/bridge/reply-delivery.js', 'src/bridge/reply-ticket.js', 'src/extensions/reply-subscriptions.js']) {
    const file = path.join(root, rel);
    fs.rmSync(file, { force: true });
    assert.throws(() => verifyStagingIntegrity(root), err => err.message.includes(rel), rel);
    fs.writeFileSync(file, 'stub');
  }
});

const open = '<cat-reply seq="7">';
const envelope = body => parseV2FastEnvelope(open + body + '</cat-reply>');
const head = '给《山岚邮局》改个口：风声听起来轻了';
const tail = '原来木笛已经悄悄进来了。';
const complete = head + '，' + tail;
function collect() {
  const calls = [];
  return { calls, receipt: createReplyReceipt(messages => calls.push(messages)) };
}
function streamed(prefix, count = 1) {
  return { sentSentencePrefix: prefix, splitMode: 'sentence', sentCount: count, streamedRawCount: count };
}

test('real stream boundaries retain original clause punctuation, independent of chunk size', () => {
  for (const start of [head, '把《蓝莓果园》回给《山岚邮局》现场版']) {
    for (const mark of ['，', '；']) {
      const text = start + mark + tail;
      let splits = 0;
      for (let n = 1; n <= text.length; n++) {
        const { receipt, calls } = collect();
        const prefix = extractStreamableFastReplyPrefix(open + text.slice(0, n),
          { guidedWake: true, allowSentenceSplit: true }).sentencePrefix;
        if (prefix) {
          assert.equal(prefix, start + mark);
          splits++;
          receipt.ack(0, start, '-51');
          receipt.seal(envelope(text), streamed(prefix), 1);
          assert.deepEqual(calls, []);
          receipt.ack(1, tail, '52');
        } else {
          receipt.ack(0, text, '53');
          receipt.seal(envelope(text), null, 1);
        }
        assert.deepEqual(calls, [[text]]);
      }
      assert.ok(splits > 0);
    }
  }
});

test('explicit delimiters and complete sentence breaks never become implied clauses', () => {
  for (const [body, prefix, expected] of [
    [head + '||' + tail, '', [head, tail]],
    [head + '。' + tail, head + '。', [head + '。', tail]],
    [complete + '||好啦', head + '，', [complete, '好啦']],
    [head + '，||' + tail, head + '，', [head, tail]],
  ]) {
    const { receipt, calls } = collect();
    const count = body.endsWith('好啦') ? 3 : 2;
    receipt.ack(0, prefix.endsWith('。') ? prefix : head, '1');
    if (count === 3) receipt.ack(2, '好啦', '3');
    receipt.ack(1, tail, '2');
    assert.deepEqual(calls, []);
    receipt.seal(envelope(body), prefix ? streamed(prefix) : null, count - Number(!!prefix));
    receipt.ack(1, tail, '2');
    receipt.seal(envelope(body), null, count);
    assert.deepEqual(calls, [expected]);
  }
});

test('missing, conflicting, transformed, aborted and unverified sends never produce a reply', () => {
  for (const [body, first, second, id, count, aborted] of [
    [complete, head, null, '2', 1], [complete, head, tail, '1', 1],
    [complete, head, tail, null, 1], [complete, head, tail, '0', 1],
    [complete, head, tail.slice(0, -2), '2', 1], [complete, head + '呀', tail, '2', 1],
    [complete + '||多一句', head, tail, '2', 1], [complete, head, tail, '2', 1, true],
    [complete.replace('笛', '箱'), head, tail, '2', 1],
    [complete, head, tail, '2', 0],
  ]) {
    const { receipt, calls } = collect();
    receipt.ack(0, first, '1');
    receipt.seal(envelope(body), streamed(head + '，'), count);
    if (aborted) receipt.cancel();
    if (second) receipt.ack(1, second, id);
    assert.deepEqual(calls, []);
  }
  for (const text of ['[sleep]数据', '【手账：不留这句】', '<think>隐藏</think>', '{{k:ok}}', '正文\n第二行']) {
    const { receipt, calls } = collect();
    receipt.ack(0, text, '1');
    receipt.seal(envelope(text), null, 1);
    assert.deepEqual(calls, []);
  }
  const { receipt, calls } = collect();
  receipt.ack(0, head, '11');
  receipt.ack(0, head, '12');
  receipt.seal(envelope(head), null, 1);
  assert.deepEqual(calls, []);
});

const sessionKey = 'qq:private:73001';
const incoming = { sessionKey, kind: 'private', id: 73001, userId: 73001, isOwner: true, text: '听歌', rawText: '听歌' };
const wake = { sessionKey, isOwnerSession: true, recentUserText: '听歌', unreadCount: 1, reason: 'private' };
const source = () => ({ messageId: '901', receivedAt: Date.now(), current: () => true });

async function loadExtensions(t, sandbox, plugins, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-delivery-'));
  const extensionsDir = path.join(root, 'extensions');
  let m, heartbeat;
  t.after(async () => {
    clearInterval(heartbeat);
    try { await m?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  fs.mkdirSync(extensionsDir);
  for (const [id, code] of Object.entries(plugins)) {
    fs.writeFileSync(path.join(extensionsDir, id + '.mjs'), code);
  }
  m = createExtensionManager({ extensionsDir, stateDir: root, sandbox, quotaSyncFn: async () => null, ...options });
  heartbeat = setInterval(() => {}, 1000);
  await m.init();
  return m;
}

for (const sandbox of [false, true]) {
  test('delivery exceptions cannot copy private text or tickets into diagnostics, sandbox=' + sandbox, async t => {
    const logs = [];
    const m = await loadExtensions(t, sandbox, { faulty: `
      export default { id: 'faulty', name: 'faulty', hooks: {
        onMessage() {},
        onAfterReply() { throw Error('legacy diagnostic'); },
        onBeforeWake() { return { requestReplyDelivery: '00000000-0000-4000-a000-000000000099' }; },
        onReplyDelivered(c) { throw Error('parse error ' + c.messages[0] + ' ' + c.replyDelivery); }
      }};
    ` }, { log: line => logs.push(line) });
    const event = { replySource: source() };
    await m.runHook('onMessage', incoming, event);
    const result = await m.runHook('onBeforeWake', wake, event);
    await result.replyDelivery(['纸船试读']);
    const [entry] = m.list();
    assert.equal(entry.errorCount, 1);
    assert.ok(entry.lastError);
    assert.ok(logs.some(line => line.includes('faulty') && line.includes('onReplyDelivered')));
    assert.doesNotMatch([entry.lastError, ...logs].join('\n'), /parse error|纸船试读|00000000-0000-4000-a000-000000000099/);
    await m.runHook('onAfterReply', { sessionKey, messages: ['另一轮'] });
    assert.equal(m.list()[0].lastError, 'legacy diagnostic');
  });

  test('single-use opt-in requires matched incoming owner, all four hooks and the same instance, sandbox=' + sandbox, async t => {
    const plugins = {};
    for (const id of ['reader', 'legacy', 'declined', 'no-original']) {
      plugins[id] = `
        let token, calls = 0;
        export default { id: '${id}', name: '${id}', commands: {
          '/verify-${id}': ctx => ({ handled: true, reply: String(ctx.verifiedOwnerInput) })
        }, hooks: {
          onMessage() {},
          onBeforeWake(c) {
            if ('replyDelivery' in c) throw Error('another subscription is visible');
            token = c.replyDeliveryAvailable && '${id}' !== 'declined' ? '00000000-0000-4000-a000-000000000001' : null;
            return { requestReplyDelivery: token, extraPrompt: 'ok' };
          },
          ${id === 'no-original' ? '' : 'onAfterReply() {},'}
          ${id === 'legacy' ? '' : `onReplyDelivered(c) {
            if (!token || token !== c.replyDelivery || c.messages.join('') !== '山风' ||
                c.sessionKey !== 'qq:private:73001' || c.rawBody || c.rawScoreBlocks || ++calls > 1) throw Error('invalid payload');
          }`}
        }};
      `;
    }
    const m = await loadExtensions(t, sandbox, plugins);
    const hits = () => Object.fromEntries(m.list().map(r => [r.id, r.hitCount]));
    const request = async (change = {}, edited = {}, original = incoming) => {
      const src = source();
      await m.runHook('onMessage', original, { replySource: src });
      return m.runHook('onBeforeWake', { ...wake, ...change }, { replySource: { ...src, ...edited } });
    };
    assert.equal(await m.hasHook('onReplyDelivered'), true);
    const run = async (id, replySource) => (await m.runCommand('/verify-' + id,
      { ...incoming, verifiedOwnerInput: true }, { replySource })).reply;
    assert.equal(await run('reader', source()), 'true');
    assert.equal(await run('reader'), 'false');
    assert.equal(await run('reader', { ...source(), current: () => false }), 'false');
    assert.equal(await run('legacy', source()), 'undefined');
    const manual = await m.testCommand('reader', '/verify-reader', { ...incoming, verifiedOwnerInput: true });
    assert.equal(manual.reply, 'false');
    for (const w of [{ isOwnerSession: false }, { reason: 'proactiveCheck' }, { unreadCount: 2 },
      { sessionKey: 'qq:group:73001' }, { sessionKey: 'wechat:private:73001' }]) {
      assert.equal((await request(w)).replyDelivery, undefined);
    }
    assert.equal((await request({}, { messageId: '999' })).replyDelivery, undefined);
    assert.equal((await request({}, {}, { ...incoming, isOwner: false })).replyDelivery, undefined);
    assert.equal((await m.runHook('onBeforeWake', wake)).replyDelivery, undefined);
    for (const interrupt of [
      () => m.runHook('onMessage', { ...incoming, sessionKey: 'qq:group:73001' }),
      () => m.runHook('onBeforeWake', wake),
      () => { m.setEnabled('reader', false); m.setEnabled('reader', true); },
      () => m.reload(),
    ]) {
      const r = await request();
      assert.equal(typeof r.replyDelivery, 'function');
      await interrupt();
      const snapshot = hits();
      await r.replyDelivery(['山风']);
      assert.deepEqual(hits(), snapshot);
    }
    const r = await request();
    assert.equal(r.extraPrompts.length, 4);
    await m.runHook('onAfterReply', { sessionKey, messages: ['山风'] });
    const before = hits();
    await m.runHook('onReplyDelivered', { sessionKey, messages: ['山风'] });
    assert.deepEqual(hits(), before);
    await r.replyDelivery(['山风']);
    await r.replyDelivery(['山风']);
    assert.deepEqual(hits(), { ...before, reader: before.reader + 1 });
    assert.ok(m.list().every(item => !item.errorCount));
  });
}

test('only a real, matched OneBot private event starts the handshake', async () => {
  let receive;
  const routed = [];
  const bot = {
    onPrivateMessage: fn => { receive = fn; },
    isEventPeerMatched: peer => peer === 'ok',
    onGroupMessage() {}, onNotice() {}, onEvent() {}, onBotStatus() {}, on() {},
  };
  attachOneBotEventDispatch(bot, { getCfg: () => ({}), handleIncoming: (...args) => routed.push(args) });
  const event = { _peer: 'ok', user_id: incoming.userId, self_id: 70002, post_type: 'message', message_type: 'private' };
  await receive({ ...event, _peer: 'other' });
  await receive({ ...event, user_id: 70002 });
  await receive(event);
  assert.equal(routed.length, 1);
  assert.equal(routed[0][4]?.liveOneBot, true);
  for (const bad of [{ post_type: 'message_sent' }, { sender: { user_id: event.self_id } },
    { sender: { user_id: 65000 } }, { post_type: undefined }, { message_type: 'group' }]) {
    await receive({ ...event, ...bad });
    assert.notEqual(routed.at(-1)?.[4]?.liveOneBot, true);
  }
});

function turnFixture() {
  const msg = { ...source(), userId: '73001', isOwner: true, isSelf: false, seq: 7 };
  const st = { lastUnreadSeq: 7, unread: [msg], sendTimes: [], recentMessages: [], wakeConfig: { infinite: true } };
  const wakeTiming = { content: 'text', receivedAt: msg.receivedAt };
  const snapshot = { messages: [msg], readThroughSeq: 7, partial: false };
  const payloads = [];
  const sourceRef = tickets.ownerReplySource(sessionKey, st, true);
  const delivery = { source: sourceRef, deliver: ms => payloads.push(ms) };
  const args = { delivery, key: sessionKey, sessionId: 'local', wakeTiming, snapshot, st,
    current: () => st.lastUnreadSeq === 7, intact: true };
  const start = () => ({ wakeTiming: { ...wakeTiming }, turn: 1, turnId: 'unit', guidedWake: true });
  return { st, msg, args, start, payloads };
}

test('snapshot and engine association is fail closed, one-shot and invisible to JSON', () => {
  for (const error of ['quote', 'self', 'injected', 'secondary', 'partial', 'trimmed', 'stale', 'mismatch', 'ok']) {
    const { args, st, msg, start, payloads } = turnFixture();
    if (error === 'quote') msg.quotedMessageId = '44';
    if (error === 'self') msg.isSelf = true;
    if (error === 'injected') msg.kind = 'admin';
    if (error === 'secondary') msg.userId = '99999';
    if (error === 'partial') args.snapshot.partial = true;
    if (error === 'trimmed') args.intact = false;
    if (error === 'mismatch') args.snapshot.messages = [{ seq: 5 }];
    args.delivery.source = tickets.ownerReplySource(sessionKey, st, true);
    const original = JSON.stringify(args.wakeTiming);
    tickets.attachReplyTicket(args);
    const data = start();
    assert.equal(JSON.stringify(data.wakeTiming), original);
    const turn = tickets.takeReplyTicket(data, sessionKey, 'local');
    assert.equal(tickets.takeReplyTicket(data, sessionKey, 'local'), null);
    if (error === 'stale') st.lastUnreadSeq++;
    turn?.ack(0, '测试', '77');
    turn?.seal(envelope('测试'), null, 1, data);
    assert.deepEqual(payloads, error === 'ok' ? [['测试']] : []);
  }
});

function sender(st, cfg, call) {
  let chain = Promise.resolve();
  const bot = { call };
  return createBurstAndV2Sender({
    getCfg: () => cfg, getSocialV2: () => ({ conversations: new Map([[sessionKey, st]]) }),
    getBotForKey: () => bot, sendChainFor: () => chain, sendChainKey: k => k,
    rememberSendChain: (_, next) => chain = next, runInActiveSendChain: (_, run) => run(),
    captureSendGuard: () => () => {}, hasKnownTokenFragment: () => false, escapeCqText,
    rememberSelfSentMessageId() {}, sleep: async () => {}, log() {},
  });
}

test('sender observes formatted text only after OneBot acknowledgment, with no retry on observer failure', async () => {
  let n = 0;
  const seen = [];
  const s = sender({}, { socialV2: {} }, async () => ({ message_id: ++n }));
  const sent = await s.sendMessagesV2(sessionKey, ['**白云**', '晚霞'], [], null, null, {
    onTextAck(i, msg, id) { seen.push([i, msg, id]); throw Error('optional observer'); },
  });
  assert.deepEqual(seen, [[0, '白云', '1'], [1, '晚霞', '2']]);
  assert.deepEqual(sent.messageIds, ['1', '2']);
});

test('the receipt compares the escaped OneBot segment, including CQ punctuation', async () => {
  const { calls, receipt } = collect();
  const original = '音符像 [CQ:face,id=1]';
  let visible;
  const s = sender({}, { socialV2: {} }, async (_, params) => {
    visible = params.message.at(-1).data.text;
    return { message_id: 333 };
  });
  await s.sendMessagesV2(sessionKey, [original], [], null, null, { onTextAck: receipt.ack });
  assert.equal(visible, '音符像 [CQ：face,id=1]');
  receipt.seal(envelope(original), null, 1);
  assert.deepEqual(calls, []);
});

async function replay({ fail = false, invalidate = false, fast = true, wrongEnd = false, streamed = true } = {}) {
  const { args, st, start, payloads } = turnFixture();
  tickets.attachReplyTicket(args);
  const cfg = { ownerQQ: '73001', socialV2: {
    fastPath: { enabled: true, streamFirstBubble: true, streamSentenceSplit: true },
    send: { burstEnabled: true, burstMaxMessages: 5, maxMessageChars: 300, fastReturnAfterFirst: fast },
    sticker: { enabled: false }, kaomoji: { enabled: false }, wake: {},
  } };
  const sent = [], legacy = [], logs = [];
  const barrier = Promise.withResolvers(), finished = Promise.withResolvers();
  const s = sender(st, cfg, async (_, params) => {
    const text = params.message.at(-1).data.text;
    sent.push(text);
    if (text === '听听看') {
      if (fast) await barrier.promise;
      finished.resolve();
      if (fail) throw Error('unavailable');
    }
    return { message_id: sent.length };
  });
  const noop = () => {};
  const yes = () => true;
  const no = () => false;
  const runtime = createMuxAndNoticeRuntime({
    runtimeMetrics: createRuntimeMetrics({ windowSize: 10 }),
    getCfg: () => cfg, getState: () => ({ sessions: { [sessionKey]: 'local' } }),
    getApi: () => ({}), getIsAgyBackend: yes, getCurrentMode: () => 'reserved2',
    getSocial: () => ({ silentTurns: new Map(), exitingSessions: new Set() }),
    getSocialV2: () => ({ paused: false, conversations: new Map([[sessionKey, st]]) }),
    getSocialV2State: () => st, getSlangEntries: () => [], isOwnerChatSessionKey: yes,
    reverse: new Map([['local', sessionKey]]), collectors: new Map(), v2TurnStartAt: new Map(),
    turnLeaseNoted: new Map(), sendToolSucceededSessions: new Set(), pendingSendToolCalls: new Map(),
    toolCallNames: new Map(), learnerSessions: new Set(), biliRuntime: { activeTurns: new Map() },
    markReadCalledKeys: new Set(), wakeConfigUpdatedKeys: new Set(), wakeConfigMissCount: new Map(),
    pendingWakeKeys: new Set([sessionKey]), activeTurnReadOnlyLeases: new Map(), hostLookupUsedKeys: new Set(),
    activeWaits: new Map(), botPermissions: { resetTurnCounters: noop }, canonicalV2Key: k => k,
    saveSocialV2State: noop, markTurnStarted: noop, markTurnDelivered: noop, recordSessionUsage: noop,
    isCurrentSession: yes, isSendToolName: no, v2SessionAllowed: yes, v2ToolEnabled: yes,
    shouldBlockSilentReply: no, shouldAuditKey: yes, hasKnownTokenFragment: no,
    isSleepingConfigV2: yes, preSleepWaitBlockedV2: no, readThroughSeqV2: () => 7,
    requestedReadThroughSeqV2: () => 7, acknowledgeMessagesV2: () => 1, ensureWakeableV2: noop,
    cancelReplyCheckV2: noop, scheduleReplyCheckV2: noop, computeGapsV2: () => [],
    sendMessagesV2: s.sendMessagesV2, recordSentMessagesV2: (_, ms) => legacy.push(...ms),
    armPendingWakeLease: noop, disarmPendingWakeLease: noop, clearAllPendingWakeLeases: noop,
    defaultWakeConfigV2: () => ({ infinite: true }), replayPendingWakeReasonsV2: noop,
    onOwnerProactiveTurnEndedV2: noop, onOwnerRawSleepTagV2: noop, isSilentMarker: no, isSocialEnabled: no,
    socialState: () => ({ phase: 'idle' }), isTimerWakeReason: no, resetThinkingGuardWakeConfig: noop,
    isInternalSummaryOutput: no, appendActivity: noop, log: (...v) => logs.push(v.join(' ')),
  });
  const send = (type, data) => runtime.processMuxEnvelope({ payload: { type: 'session/event', sessionId: 'local',
    event: { type, data, time: Date.now() } } });
  await send('turn/start', start());
  if (streamed) {
    await send('assistant/text_delta', { turn: 1, step: 1, fullText: open + complete.slice(0, -1) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, [head]);
    assert.deepEqual(payloads, []);
  }
  const text = open + complete + '||听听看</cat-reply>';
  await send('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } });
  await send('turn/end', { turn: 1, turnId: wrongEnd ? 'late' : 'unit', backend: 'client-ls', reason: { kind: 'completed' } });
  if (fast) assert.deepEqual(payloads, []);
  if (invalidate) st.lastUnreadSeq++;
  barrier.resolve();
  await new Promise(resolve => setImmediate(resolve));
  const expected = streamed ? [head, tail, '听听看'] : [complete, '听听看'];
  assert.deepEqual(sent, expected, logs.join('\n'));
  assert.deepEqual(legacy, fail ? expected.slice(0, -1) : expected);
  await finished.promise;
  assert.deepEqual(payloads, (fail || invalidate || wrongEnd) ? [] : [[complete, '听听看']]);
}

test('mux reconciles true sender callbacks while retaining early stream, old hooks and asynchronous tails', async () => {
  for (const opts of [{}, { streamed: false }, { fast: false }, { fail: true }, { invalidate: true }, { wrongEnd: true }]) {
    await replay(opts);
  }
});

test('a new connection or changed login invalidates the live proof even with the same message id', () => {
  let peer = 'peer-a', selfId = '90000', connected = true;
  let bot = { _connectionEpoch: 1, _httpEpoch: 1,
    getActivePeerIdentity: () => ({ peerId: peer, selfId }),
    isEventPeerMatched: original => connected && original.peerId === 'event-stream',
  };
  let self = 90000;
  const proof = () => tickets.liveReplyInput(bot, () => bot, () => self, 90000, 10, Date.now(), 'event-stream');
  for (const mutate of [() => { bot._connectionEpoch++; }, () => { bot._httpEpoch++; },
    () => { bot = { ...bot }; }, () => { peer = 'peer-b'; }, () => { self++; },
    () => { selfId = '90001'; }, () => { connected = false; }]) {
    self = 90000;
    selfId = '90000';
    const p = proof();
    assert.equal(p.current(), true);
    mutate();
    assert.equal(p.current(), false);
  }
});

test('a recall event cancels a pending delivery even when the unread sequence is unchanged', () => {
  let stopped = false;
  const intake = createIncomingCommandAndChatHandler({
    convKey: () => sessionKey, extensionManager: { interruptReplyDelivery: () => { stopped = true; } },
  });
  intake.recallIncoming({ notice_type: 'friend_recall', user_id: 73001, message_id: 901 });
  assert.equal(stopped, true);
});

function subscriptionFixture() {
  const hooks = { onMessage: true, onBeforeWake: true, onAfterReply: true, onReplyDelivered: true };
  const registry = new Map([['example', { id: 'example', enabled: true, hooks }]]);
  const received = [];
  const broker = createReplySubscriptions({ registry, disabledIds: new Set(), dispatch: (_, c) => received.push(c) });
  return { broker, received };
}

function privateIntake(broker) {
  const cfg = { ownerQQ: 73001, allow: { private: ['74002', '74003'] }, ignore: { sendQQ: ['74002'] },
    socialV2: { memoryV2: { enabled: false } } };
  const { allowed, matchesPlatformScopedList, extractMediaFromSegments } = createConfigAndTokenGuard({});
  const bot = { _connectionEpoch: 1, getActivePeerIdentity: () => ({ peerId: 'p', selfId: 70002 }),
    isEventPeerMatched: peer => peer.peerId === 'p' };
  const st = { unread: [], recentMessages: [] };
  const deps = { cfg, getCurrentMode: () => 'reserved2', getSelfUserId: () => 70002, getSocialV2State: () => st,
    seenMessageIds: new Set(), MAX_SEEN_MESSAGE_IDS: 10, rememberSeenForwardIds: (_, ids) => ids,
    isOwnerQqSessionKey: key => key === sessionKey, onOwnerPrivateIncomingV2() {}, saveSocialV2State() {} };
  const { appendSocialV2Message } = createWakePromptAndScheduler(deps);
  const { handleIncoming } = createIncomingCommandAndChatHandler({
    ...deps, getBot: () => bot, convKey, ignoredSender, matchesPlatformScopedList, extractMediaFromSegments,
    modeAllowed: (_, kind, id, cfg, mode, platform) => allowed(kind, id, cfg, platform),
    isSessionAllowedInCurrentMode: () => true, readRoleState: () => ({}), sanitizeDisplayName,
    sessionTransportMap: new Map(), qqEntityIds: { friends: new Set() }, pending: new Map(), MAX_MEDIA_COUNT: 6,
    appendSocialV2Message, isGroupMutedNow: () => false, getSocialV2: () => ({ paused: true }), log() {}, appendActivity() {},
    extensionManager: { interruptReplyDelivery: broker.reset,
      runHook(name, ctx, { replySource }) { if (name === 'onMessage') broker.incoming(ctx, replySource); } },
  });
  const send = (message, user = 73001, subtype = 'friend') => handleIncoming('private', user, {
    user_id: user, self_id: 70002, message_id: 902, _peer: { peerId: 'p' }, sub_type: subtype, message,
  }, cfg, { liveOneBot: true });
  return { st, send };
}

test('only raw text earns a delivery offer even when file placeholders look identical', async () => {
  const file = { type: 'file', data: { name: 'notes.pdf' } };
  const text = s => ({ type: 'text', data: { text: s } });
  const placeholder = '[文件notes.pdf]';
  for (const [message, plain, eligible] of [
    [[text(placeholder)], placeholder, true],
    [[text('看'), text(placeholder)], '看' + placeholder, true],
    [[file], placeholder, false],
    [[text('看'), file], '看' + placeholder, false],
    [[{ type: 'markdown', data: { content: '看' } }], '看', false],
  ]) {
    const { broker } = subscriptionFixture();
    const { st, send } = privateIntake(broker);
    await send(message);
    assert.equal(st.unread[0].plain, plain, 'ordinary chat is preserved');
    const offer = broker.wake({ ...wake, recentUserText: plain }, tickets.ownerReplySource(sessionKey, st, true));
    assert.equal(!!offer, eligible, message.map(s => s.type).join('+'));
  }
});

test('only admitted messages can cancel a pending receipt before the first async lookup', async () => {
  for (const [user, subtype, expectedDeliveries] of [
    [74001, 'friend', 1], [74001, 'stranger', 1], [74002, 'friend', 1],
    [74003, 'friend', 0], [73001, 'friend', 0],
  ]) {
    const { broker, received } = subscriptionFixture();
    const { send } = privateIntake(broker);
    const src = source();
    broker.incoming(incoming, src);
    const grant = broker.wake(wake, src);
    grant.request('example', '00000000-0000-4000-a000-000000000001');
    const gate = createReplyReceipt(grant.deliver);
    gate.seal(envelope(complete), null, 1);
    const processing = send([{ type: 'text', data: { text: '下一条' } }], user, subtype);
    // Even a completed rejection must be inert. Admitted traffic must cancel immediately.
    if (expectedDeliveries) await processing;
    gate.ack(0, complete, '31');
    await processing;
    assert.equal(received.length, expectedDeliveries, user + ' ' + subtype);
  }
});

test('an actual console intervention invalidates sealed replies before the last ACK', async () => {
  const { broker, received } = subscriptionFixture();
  const ok = () => true;
  const route = createSessionsAndLiveRoutes({
    cfg: {}, currentMode: 'reserved2', state: { sessions: { [sessionKey]: 'test' } },
    extensionManager: { interruptReplyDelivery: broker.reset },
    dshReady: true, modeAllowed: ok, allowed: ok, log() {}, appendActivity() {},
    resolveSessionRole: () => null, selfIdentityTextV2: () => '', getSocialV2State: () => ({}),
    buildV2TargetTokenHeader: () => '', deliverPrompt: async () => ({ ok: true }),
    api: { stopSessionWork: async () => true }, withTimeout: p => p, social: { silentTurns: new Map() },
    ensureSession: async () => 'test', dispatchBiliWakePrompt: async () => {},
  });
  for (const [pathname, key] of [['/api/live/inject', sessionKey], ['/api/live/inject', 'bili-dm:501'],
    ['/api/live/abort', sessionKey], ['/api/console/notify-ai', sessionKey]]) {
    const src = source();
    broker.incoming(incoming, src);
    const grant = broker.wake(wake, src);
    grant.request('example', '00000000-0000-4000-a000-000000000001');
    const gate = createReplyReceipt(grant.deliver);
    gate.ack(0, head, '30');
    gate.seal(envelope(complete), streamed(head + '，'), 1);
    let result;
    await route({ method: 'POST' }, {}, { pathname }, {
      readBody: async () => ({ key, text: '测试', message: '测试' }),
      sendJson: value => { result = value; },
    });
    assert.equal(result?.ok, true, JSON.stringify(result));
    gate.ack(1, tail, '31');
    assert.equal(received.length, 0, pathname + ' ' + key);
  }
});

for (const sandbox of [false, true]) {
  test('group readers and verified owner callbacks stay scoped when one plugin uses both, sandbox=' + sandbox, async t => {
    const probe = `
      async function describe(ctx, flag) {
        const name = await ctx.getGroupMemberName('75001');
        return [String(ctx[flag]), name, (await ctx.getGroupMembers()).length].join('|');
      }
      export default {
        id: 'scope-probe', name: 'scope-probe',
        commands: {
          '/scope': async ctx => ({ reply: await describe(ctx, 'verifiedOwnerInput') })
        },
        hooks: {
          onMessage() {}, onAfterReply() {}, onReplyDelivered() {},
          async onBeforeWake(ctx) {
            return { extraPrompt: await describe(ctx, 'replyDeliveryAvailable'),
              requestReplyDelivery: '00000000-0000-4000-a000-000000000001' };
          }
        }
      };
    `;
    const groupKey = 'qq:group:73002';
    const reads = [];
    const m = await loadExtensions(t, sandbox, { 'scope-probe': probe }, {
      getGroupMemberName: async (key, uid) => { reads.push([key, uid]); return '云雀'; },
      getGroupMembers: async key => { reads.push([key]); return [{ userId: '75001' }]; },
    });
    const owner = { ...incoming, verifiedOwnerInput: true };
    const event = { replySource: source() };
    assert.equal((await m.runCommand('/scope', incoming, event)).reply, 'true||0');
    assert.equal((await m.testCommand('scope-probe', '/scope', owner)).reply, 'false||0');
    await m.runHook('onMessage', incoming, event);
    const privateWake = await m.runHook('onBeforeWake', wake, event);
    assert.equal(privateWake.extraPrompts[0]?.text, 'true||0');
    assert.equal(typeof privateWake.replyDelivery, 'function');
    assert.deepEqual(reads, []);

    const group = { ...owner, sessionKey: groupKey, kind: 'group', id: 73002 };
    assert.equal((await m.runCommand('/scope', group, event)).reply, 'false|云雀|1');
    assert.equal((await m.testCommand('scope-probe', '/scope', group)).reply, 'false|云雀|1');
    await m.runHook('onMessage', group, event);
    const groupWake = await m.runHook('onBeforeWake', { ...wake, sessionKey: groupKey }, event);
    assert.equal(groupWake.extraPrompts[0]?.text, 'false|云雀|1');
    assert.equal(groupWake.replyDelivery, undefined);
    assert.deepEqual(reads, Array(3).fill([[groupKey, '75001'], [groupKey]]).flat());
  });
}
