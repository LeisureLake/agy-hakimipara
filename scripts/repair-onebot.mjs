// node --test scripts/repair-onebot.mjs  （仅使用内存内模拟对端）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { OneBotClient, postOneBotJsonKeepAlive } from '../src/onebot-client.js';
import { classifyGroupSendError, createConfirmedGroupMessageRegistry, matchRecoveredGroupHistory } from '../src/onebot/group-send-recovery.js';

const failure = { status: 'failed', retcode: 241 };
const row = (id, uid = 23) => ({ user_id: uid, message_id: id, group_id: 456, message: '收到', time: Date.now() });
function setup(t, handle) {
  const bot = new OneBotClient({ mode: 'ws-reverse', groupSendRecovery: { delaysMs: [50] } });
  const actions = [];
  const keepAlive = setInterval(() => {}, 500);
  t.after(() => { clearInterval(keepAlive); bot.close(); });
  const attach = (uid = 23) => {
    const peer = { peerId: 'test-' + uid, selfId: String(uid), role: 'universal' };
    peer.conn = { readyState: 1, send(raw) {
      const { action, echo } = JSON.parse(raw);
      actions.push(action);
      const ack = body => bot._handleIncomingRaw(JSON.stringify({ status: 'ok', retcode: 0, echo, ...body }), bot._connectionEpoch, peer);
      if (action === 'get_login_info') return ack({ data: { user_id: uid } });
      if (action === 'get_version_info') return ack({ data: { app_name: 'mock' } });
      handle(action, ack);
    } };
    bot._reverseClients.add(peer);
    return peer;
  };
  return { bot, peer: attach(), attach, actions };
}

for (const loggedIn of [true, false]) {
  test('相同正文第二次失败，不能挪用第一次回执。已登录=' + loggedIn, async t => {
    let count = 0;
    const { bot } = setup(t, (action, ack) => {
      if (action === 'send_group_msg') return ack(++count === 1 ? { data: { message_id: 11 } } : failure);
      ack({ data: { messages: [row(11)] } });
    });
    if (loggedIn) await bot._refreshPeerMetadata();
    assert.equal((await bot.sendGroupMessage(456, '收到')).message_id, 11);
    await assert.rejects(bot.sendGroupMessage(456, '收到'), { retcode: 241 });
  });
}

test('WS 超时只读回查，群消息不会再次投递', async t => {
  const { bot, actions } = setup(t, (action, ack) => {
    if (action === 'get_group_msg_history') ack({ data: { messages: [row(12)] } });
  });
  await bot._refreshPeerMetadata();
  actions.length = 0;
  assert.deepEqual(await bot.sendGroupMessage(456, '收到', { timeoutMs: 15 }), { message_id: 12, recovered: true });
  assert.deepEqual(actions, ['send_group_msg', 'get_group_msg_history']);
  assert.equal(bot._pending.size, 0);
});

test('回查在途切换账号，旧连接的历史不能当作回执', async t => {
  const { bot, attach } = setup(t, (action, ack) => {
    if (action === 'send_group_msg') return ack(failure);
    attach(44);
    ack({ data: { messages: [row(99)] } });
  });
  await assert.rejects(bot.sendGroupMessage(456, '收到'), { retcode: 241 });
  assert.equal(bot.getActivePeerIdentity().selfId, '44');
});

test('回查遇到重配置不应查询新连接', async t => {
  const { bot, actions } = setup(t, (action, ack) => {
    ack(failure);
    void bot.reconfigure({ reversePath: '/test/new-peer' });
  });
  await assert.rejects(bot.sendGroupMessage(456, '收到'), { retcode: 241 });
  assert.deepEqual(actions, ['send_group_msg']);
});

test('HTTP 超时按错误码分类，禁言优先', async t => {
  setup(t, () => {});
  const error = await postOneBotJsonKeepAlive('http://unused.invalid', '{}', {}, 15, {
    requestFn: () => Object.assign(new EventEmitter(), { end() {}, destroy() {} }),
  }).catch(err => err);
  assert.equal(error.code, 'ONEBOT_TIMEOUT');
  assert.equal(classifyGroupSendError(error), 'ambiguous');
  assert.equal(classifyGroupSendError({ code: error.code, retcode: 120 }), 'permanent');
});

test('HTTP 回查固定原地址和对端，不随并发连入的 WS 切换', async t => {
  const { bot, peer, attach, actions } = setup(t, () => assert.fail('不能转到 WS'));
  bot._reverseClients.delete(peer);
  bot.httpUrl = 'http://unused.invalid';
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url.split('/').pop());
    if (calls.length === 1) { attach(44); throw new DOMException('超时', 'TimeoutError'); }
    return { ok: true, json: async () => ({
      status: 'ok', data: calls.length === 2 ? { user_id: 23 } : { messages: [row(42)] },
    }) };
  };
  assert.deepEqual(await bot.sendGroupMessage(456, '收到', { fetchImpl }), { message_id: 42, recovered: true });
  assert.deepEqual(calls, ['send_group_msg', 'get_login_info', 'get_group_msg_history']);
  assert.deepEqual(actions, []);
});

test('截止时间已过时不投递，剩余不足时不再回查', async t => {
  const { bot, actions } = setup(t, (_, ack) => ack(failure));
  await assert.rejects(bot.sendGroupMessage(456, '收到', { deadlineMs: Date.now() - 1 }), { code: 'ONEBOT_DEADLINE' });
  await assert.rejects(bot.sendGroupMessage(456, '收到', { deadlineMs: Date.now() + 15 }), { retcode: 241 });
  assert.deepEqual(actions, ['send_group_msg']);
});

test('已确认 ID 有过期时间和容量上限，回查同时核验群、时间、引用、媒体', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  const reg = createConfirmedGroupMessageRegistry({ maxPerGroup: 1, ttlMs: 1000 });
  reg.mark('23', 456, 1);
  reg.mark('23', 456, 2);
  assert.equal(reg.has('23', 456, 1), false);
  assert.equal(reg.has('23', 456, 2), true);
  t.mock.timers.tick(1001);
  assert.equal(reg.has('23', 456, 2), false);
  for (const diff of [{ group_id: 777 }, { time: 0 }, { message: '[CQ:reply,id=3]收到' }, { message: '收到[CQ:image,file=a]' }]) {
    assert.equal(matchRecoveredGroupHistory({
      selfId: '23', groupId: 456, sentMessage: '收到', historyMessages: [{ ...row(7), ...diff }],
    }), null);
  }
});

function socketFor(t) {
  const bot = new OneBotClient({ mode: 'ws-reverse' });
  t.after(() => bot.close());
  const socket = Object.assign(new EventEmitter(), { write() {}, end() {}, destroy() {} });
  const headers = { 'x-client-role': 'event', 'sec-websocket-key': 'aaaaaaaaaaaaaaaaaaaaaa==' };
  bot.handleUpgrade({ url: '/onebot/v11/ws/event', headers }, socket, Buffer.alloc(0));
  const messages = [];
  bot.on('raw', data => messages.push(data));
  return { socket, messages, conn: [...bot._reverseClients][0].conn };
}
function frame(text, op = 0x81) {
  const data = Buffer.from(text);
  const len = data.length;
  const offset = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const buf = Buffer.alloc(offset + 4 + len);
  buf[0] = op;
  buf[1] = 0x80 | (offset === 2 ? len : offset === 4 ? 126 : 127);
  if (offset === 4) buf.writeUInt16BE(len, 2);
  if (offset === 10) buf.writeBigUInt64BE(BigInt(len), 2);
  buf.writeUInt32BE(0x12345678, offset);
  for (let i = 0; i < len; i++) buf[offset + 4 + i] = data[i] ^ buf[offset + (i % 4)];
  return buf;
}

test('分块、粘包、延续帧与 ping 混合时保序解析', t => {
  const { socket, messages } = socketFor(t);
  const text = '消息'.repeat(18000);
  const stream = Buffer.concat([frame(text), frame('开', 1), frame('', 0x89), frame('头', 0x80), frame('x'.repeat(500)), frame('尾')]);
  for (let i = 0; i < 14; i++) socket.emit('data', stream.subarray(i, i + 1));
  for (let i = 14; i < stream.length; i += 391) socket.emit('data', stream.subarray(i, i + 391));
  assert.deepEqual(messages, [text, '开头', 'x'.repeat(500), '尾']);
});

test('大帧逐段到达时按需扩容，断开后释放未完成帧', t => {
  const { socket, conn, messages } = socketFor(t);
  const data = frame('x'.repeat(1024 * 1024));
  socket.emit('data', data.subarray(0, 14));
  assert.ok(conn._partialFrame.buf.length < 4096);
  const allocations = new Set();
  for (let i = 14; i < data.length; i += 1024) {
    socket.emit('data', data.subarray(i, i + 1024));
    if (conn._partialFrame) allocations.add(conn._partialFrame.buf);
  }
  assert.ok(allocations.size <= 12);
  assert.equal(messages[0].length, 1024 * 1024);
  socket.emit('data', data.subarray(0, 4096));
  socket.emit('close');
  assert.equal(conn._partialFrame, null);
});

test('同一 WS 连接的并发登录查询只发送一次，后续查询及新对端独立', async t => {
  const { bot, actions, attach } = setup(t, () => {});
  const [a, b] = await Promise.all([bot.getLoginInfo({ timeoutMs: 6000 }), bot.getLoginInfo({ timeoutMs: 3500 })]);
  assert.equal(a.user_id, 23);
  assert.equal(b.user_id, 23);
  assert.deepEqual(actions, ['get_login_info']);
  const initial = bot.getLoginInfo({ timeoutMs: 6000 });
  attach(44);
  const newer = bot.getLoginInfo({ timeoutMs: 3500 });
  assert.equal((await initial).user_id, 23);
  assert.equal((await newer).user_id, 44);
  assert.deepEqual(actions, ['get_login_info', 'get_login_info', 'get_login_info']);
});

test('共享握手时较短的调用超时可独立走 HTTP，较长的 WS 仍能收到原回执', async t => {
  const { bot, peer } = setup(t, () => {});
  const calls = [];
  let echo;
  peer.conn.send = raw => { echo = JSON.parse(raw).echo; calls.push('ws'); };
  bot.httpUrl = 'http://unused.invalid';
  const fetchImpl = async () => {
    calls.push('http');
    return { ok: true, json: async () => ({ status: 'ok', data: { user_id: 44 } }) };
  };
  const long = bot.getLoginInfo({ timeoutMs: 1000, fetchImpl });
  const short = bot.getLoginInfo({ timeoutMs: 15, fetchImpl });
  assert.equal((await short).user_id, 44);
  assert.equal(bot._pending.size, 1);
  bot._handleIncomingRaw(JSON.stringify({ status: 'ok', echo, data: { user_id: 23 } }), bot._connectionEpoch, peer);
  assert.equal((await long).user_id, 23);
  assert.deepEqual(calls, ['ws', 'http']);
  assert.equal(bot._pending.size, 0);
  assert.equal(peer.loginQuery, undefined);
});
