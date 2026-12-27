import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { weaveMainMjs } from '../sidecars/pet/lib/interop-weaver.mjs';
import { executeControlledPokeBackV2 } from '../src/bridge/wake-scheduler-runtime.js';
import { createWakePromptAndScheduler } from '../src/bridge/wake-prompt-and-scheduler.js';
import { createBotPermissionsManager } from '../src/bot-permissions.js';
import { OneBotClient } from '../src/onebot-client.js';
import { createWhaleOutboxAndTransport } from '../src/whale/outbox-and-transport.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== v4.8.0 遗漏热修回归测试 (#312 / #313 / #296) ===');

await test('1. #312 桌宠 interop-weaver 兼容上游 v0.2.10 多行连续注释并正确注入 boundPanelPort 与 syncSidecarManifest', () => {
  const upstreamV0210Sample = `
import { trustSystemCerts } from './lib/system-ca.mjs';
import { RendererBridge } from './lib/cdp.mjs';
const { geminiDir, appDataDir, dataDir, desktopRuntimeDir } = hagemiPaths();
const settings = new SettingsStore(join(dataDir, 'settings.json'));
const panelPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.HAGEMI_PANEL_PORT) || 0;
const panelToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
const preloadFile = join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
const scripts = { pane: 'a', desktop: 'b' };
const panel = panelPort ? new PanelServer({
  port: panelPort,
  token: panelToken,
  onMessage: onPetMessage,
  script: host => scripts[host] || scripts.pane,
}) : null;
function placeHer() {
  pets.broadcast({ t: 'desktop', desktop: desktop.status() });
}
function chatFacts() { return []; }
pollModel().then(pollQuota);
if (settings.value.balance.enabled) pollBalance();
monitor.start();
if (panel) {
  panel.start().then(port => {
    log(\`side pane on 127.0.0.1:\${port}\`);
    // Upstream v0.2.10 comment line 1
    // Upstream v0.2.10 comment line 2
    desktop.port = port;
    desktop.token = panelToken;
    desktop.sync();
    placeHer();
    bridge.start();
  }).catch(error => {
    // Error comment line 1
    // Error comment line 2
    log(\`side pane unavailable: \${error.message}\`);
    bridge.start();
  });
} else {
  bridge.start();
}
// Timer comment line 1
// Timer comment line 2
timers.push(setInterval(() => { desktop.sync(); }, 10000));
`;
  const woven = weaveMainMjs(upstreamV0210Sample);
  assert.match(woven, /boundPanelPort = port;/, '必须成功注入 boundPanelPort = port');
  assert.match(woven, /syncSidecarManifest\(\)/, '必须成功注入 syncSidecarManifest()');
});

await test('2. #313 零 Token 回戳仅移除当前 poke 条目，保留此前普通消息未读队列', async () => {
  const poked = [];
  const st = {
    lastUnreadSeq: 12,
    unread: [
      { seq: 10, sender: '路人甲', userId: '10001', isSelf: false, isPoke: false, text: '在吗，帮我看看这个问题' },
      { seq: 11, sender: '路人乙', userId: '10002', isSelf: false, isPoke: true, text: '[拍了拍你]' },
      { seq: 12, sender: '路人丙', userId: '10003', isSelf: false, isPoke: false, text: '我也问一句' },
    ],
    recentMessages: [],
  };
  let saved = false;
  const ok = await executeControlledPokeBackV2({
    key: 'qq:group:998877',
    st,
    v2ToolEnabled: (name) => name === 'sendPoke',
    getBotForKey: () => ({
      async raw(action, params) {
        poked.push({ action, params });
      },
    }),
    saveSocialV2State: () => { saved = true; },
    log: () => {},
  });
  assert.equal(ok, true);
  assert.equal(saved, true);
  assert.equal(poked.length, 1);
  assert.equal(poked[0].action, 'group_poke');
  assert.equal(poked[0].params.user_id, 10002);
  // 关键断言：仅移除 seq=11 的 poke，seq=10 和 seq=12 的普通消息必须保留！
  assert.deepEqual(st.unread.map((m) => m.seq), [10, 12], '普通消息未读队列不得被回戳顺带清空');
});

await test('受控回戳使用实际入队的 kind 与目标，保留群友互戳、其他未读及发送期间的新消息', async () => {
  for (const platform of ['qq', 'wechat']) {
    const key = `${platform}:group:12001`;
    const st = { unread: [], recentMessages: [] };
    const { appendSocialV2PokeImpl: append } = createSnapshotAndNoticesRuntime({
      getCfg: () => ({}), getSocialV2State: () => st, saveSocialV2State() {}, isOwnerChatSessionKey: () => false,
    });
    const poke = (userId, targetIsSelf) => append(key, { sender: '小梨', userId, groupId: '12001', targetIsSelf });
    const first = poke('12002', true);
    const latest = poke('12003', true);
    assert.equal(latest.kind, 'poke');
    assert.ok(!Object.hasOwn(latest, 'isPoke'));
    const other = poke('12004', false);
    const sent = [], saves = [];
    const raw = (...args) => {
      sent.push(args);
      // 模拟发送期间状态经序列化重载，必须按序号清理，不能按对象引用或队尾删除。
      st.unread = structuredClone(st.unread);
      poke('12005', true);
    };
    const ok = await executeControlledPokeBackV2({
      key, st, v2ToolEnabled: name => name === 'sendPoke',
      getBotForKey: () => ({ raw }),
      saveSocialV2State: args => saves.push(args),
    });
    assert.equal(ok, true);
    assert.deepEqual(sent, [['group_poke', { group_id: 12001, user_id: 12003 }]]);
    assert.deepEqual(st.unread.map(m => m.seq), [first.seq, other.seq, 4]);
    assert.equal(st.recentMessages.at(-1).isSelf, true);
    assert.match(st.recentMessages.at(-1).plain, /回戳了 小梨/);
    const replySeq = st.recentMessages.at(-1).seq;
    assert.equal(poke('12006', true).seq, replySeq + 1, '下一条未读不能和回戳记录重号');
    assert.deepEqual(saves, [{ key }]);
  }
});

await test('受控回戳不回应自己或群友互戳，发送失败也保留原未读', async () => {
  const other = { seq: 1, kind: 'poke', userId: '12101', isSelf: false, poke: { targetIsSelf: false } };
  const st = { unread: [other, { ...other, isPoke: true }, { ...other, isSelf: true, poke: { targetIsSelf: true } }], recentMessages: [], sendTimes: [] };
  let sent = 0;
  const args = {
    key: 'qq:group:12102', st, v2ToolEnabled: () => true,
    getBotForKey: () => ({ raw() { sent++; throw new Error('offline'); } }),
  };
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(sent, 0);
  st.unread.push({ ...other, seq: 2, poke: { targetIsSelf: true } });
  const before = structuredClone(st);
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(sent, 1);
  assert.deepEqual(st, before);
  args.getBotForKey = () => ({ send() { sent++; } });
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(sent, 1, '不能把 send(data) 当作动作接口');
  assert.deepEqual(st, before);
  args.getBotForKey = () => ({ raw() { sent++; } });
  assert.equal(await executeControlledPokeBackV2(args), true, '失败和缺少接口都不能消耗成功冷却');
  assert.equal(sent, 2);
});

await test('OneBot 回戳仅在动作成功后消费未读并冷却，发送中禁止并发重发', async () => {
  const bot = new OneBotClient();
  const requests = [];
  const pending = Promise.withResolvers();
  bot.request = async (action, params) => {
    requests.push([action, params]);
    if (requests.length === 1) return { status: 'failed', retcode: 100 };
    return pending.promise;
  };
  const poke = { kind: 'poke', userId: '12201', seq: 1 };
  const st = { unread: [poke], recentMessages: [] };
  const args = { key: 'qq:group:12202', st, v2ToolEnabled: () => true, getBotForKey: () => bot };
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.deepEqual(st.unread, [poke]);
  assert.deepEqual(st.recentMessages, []);
  const second = executeControlledPokeBackV2(args);
  assert.equal(await executeControlledPokeBackV2(args), false);
  pending.resolve({ status: 'ok', retcode: 0, data: null });
  assert.equal(await second, true);
  assert.deepEqual(st.unread, []);
  st.unread.push({ ...poke, seq: 2 });
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(st.unread[0].seq, 2);
  assert.deepEqual(requests, Array(2).fill(['group_poke', { group_id: 12202, user_id: 12201 }]));
});

await test('受控回戳遵守平台与权限限制，只有平台受理才提交冷却，状态保存异常不重复发送', async () => {
  const botPermissions = createBotPermissionsManager();
  const key = 'qq:group:12502';
  const probe = { action: 'sendPoke', groupId: '12502', sessionKey: key };
  const st = { unread: [{ kind: 'poke', userId: '12501' }], recentMessages: [] };
  let sent = 0;
  const args = {
    key, st, botPermissions, v2ToolEnabled: () => true,
    getBotForKey: () => ({ raw: () => ({ ok: ++sent > 1 }) }),
    saveSocialV2State: async () => { throw new Error('disk busy'); },
  };
  for (const override of [
    { key: 'group:12502' }, { key: 'qq:private:12502' }, { v2ToolEnabled: () => false },
    { captureSendGuard: () => () => { throw new Error('silent'); } },
    { st: { unread: [{ kind: 'poke', userId: '1e4' }] } },
  ]) {
    assert.equal(await executeControlledPokeBackV2({ ...args, ...override }), false);
  }
  botPermissions.updateConfig({ groups: { 'qq:12502': { sendPoke: false } } });
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(sent, 0);
  botPermissions.updateConfig({ groups: { 'qq:12502': { sendPoke: true } } });
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(st.unread.length, 1);
  assert.equal(botPermissions.evaluate(probe).allowed, true);
  assert.equal(await executeControlledPokeBackV2(args), true);
  assert.equal(st.unread.length, 0);
  assert.equal(botPermissions.evaluate(probe).source, 'limit:pokeCooldown');
  assert.equal(botPermissions.evaluate({ ...probe, sessionKey: 'wechat:group:12502' }).allowed, true);
  st.unread.push({ kind: 'poke', userId: '12503' });
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(sent, 2);
});

await test('受控回戳和常规发送共享分钟、小时额度与在途冷却，失败只释放自己的占位', async () => {
  const botPermissions = createBotPermissionsManager();
  const key = 'qq:group:12602';
  const probe = { action: 'sendPoke', groupId: '12602', sessionKey: key, commit: true };
  const cfg = { socialV2: { send: { maxSendPerMinute: 1, maxSendPerHour: 1 } } };
  const st = { unread: [{ kind: 'poke', userId: '12601' }], recentMessages: [], sendTimes: [] };
  const pending = Promise.withResolvers();
  let sent = 0;
  const args = { key, st, cfg, botPermissions, v2ToolEnabled: () => true,
    getBotForKey: () => ({ raw() { sent++; return pending.promise; } }) };
  st.sendTimes = [Date.now()];
  cfg.socialV2.send.maxSendPerHour = 0;
  const minute = executeControlledPokeBackV2(args);
  assert.equal(sent, 0);
  assert.equal(await minute, false);
  cfg.socialV2.send.maxSendPerHour = 1;
  st.sendTimes = [Date.now() - 120_000];
  const hour = executeControlledPokeBackV2(args);
  assert.equal(sent, 0);
  assert.equal(await hour, false);
  st.sendTimes = [];
  const result = executeControlledPokeBackV2(args);
  assert.equal(st.sendTimes.length, 1);
  assert.equal(botPermissions.evaluate(probe).allowed, false);
  const other = Date.now() + 1;
  st.sendTimes.push(other);
  pending.reject(new Error('offline'));
  assert.equal(await result, false);
  assert.deepEqual(st.sendTimes, [other]);
  assert.equal(st.unread.length, 1);
  assert.equal(botPermissions.evaluate(probe).allowed, true);
  st.sendTimes = [];
  assert.equal(await executeControlledPokeBackV2(args), false, '常规发送先占用冷却时受控路径也要避让');
  assert.equal(sent, 1);
});

function whalePokeHarness() {
  const records = new Map();
  const whale = createWhaleOutboxAndTransport({
    idStore: { getByNumericId: id => records.get(id) },
    verifyAuth: req => ({ ok: true, viaLoopbackSession: req.viaLoopbackSession }), runtimeState: { totalPatsSent: 0 },
  });
  async function route(name, body, { viaLoopbackSession = false, legacy = false } = {}) {
    const path = '/api/wechat/whale/bridge-actions/' + name;
    let payload;
    const url = new URL(path, 'http://localhost');
    if (!legacy) url.searchParams.set('controlledPat', '1');
    await whale.handleOutboxHttpRoutes({ method: body ? 'POST' : 'GET', viaLoopbackSession }, url, path, {}, {
      readBody: async () => body, sendJson: result => { payload = result; },
    });
    return payload;
  }
  return {
    whale, records, due: async options => (await route('due', null, options)).items,
    begin: ({ id, targetUid }) => route('ack', { id, phase: 'begin', targetUid }),
    ack: (id, ok) => route('ack', { id, ok }),
  };
}

await test('Whale 回戳等执行器确认后才清未读，明确失败可立即重试，普通动作仍可直接入队', async () => {
  const { whale, records, due, begin, ack } = whalePokeHarness();
  const bot = whale.virtualOneBotTransport;
  const st = { unread: [{ kind: 'poke', userId: '12301', seq: 1 }], recentMessages: [] };
  const args = { key: 'wechat:group:12302', st, v2ToolEnabled: () => true, getBotForKey: () => bot };
  assert.equal(await executeControlledPokeBackV2(args), false);
  assert.equal(st.unread.length, 1);
  assert.equal(whale.bridgeActionQueue.size, 0);
  records.set(12302, { wxid: 'demo@chatroom', sessionKey: args.key, is_group: true });
  whale.noteObservedGroupMember(12302, '12301', '小梨', '本群名片');
  whale.noteObservedGroupMember(12303, '12301', '小梨', '其他群名片');
  const failed = executeControlledPokeBackV2(args);
  assert.deepEqual(await due({ viaLoopbackSession: true }), []);
  assert.deepEqual(await due({ legacy: true }), []);
  const [first] = await due();
  assert.equal(first.controlledPat, true);
  assert.equal(first.targetUid, '12301');
  assert.equal(first.targetName, '本群名片');
  assert.deepEqual(await due(), []);
  assert.equal((await begin(first)).approved, true);
  await ack(first.id, false);
  assert.equal(await failed, false);
  assert.equal(st.unread.length, 1);
  assert.deepEqual(st.recentMessages, []);
  const retry = executeControlledPokeBackV2(args);
  const [id] = whale.bridgeActionQueue.keys();
  assert.equal((await ack(id, true)).accepted, false);
  const [next] = await due();
  assert.equal(next.id, id);
  assert.notEqual(first.id, next.id);
  assert.equal((await ack(first.id, true)).accepted, false);
  assert.equal((await ack(next.id, true)).accepted, false, '仅领取、未开始时不接受成功回执');
  assert.equal((await begin({ ...next, targetUid: '12304' })).approved, false);
  assert.equal((await begin(next)).approved, true);
  assert.equal((await begin(next)).approved, false);
  assert.equal(st.unread.length, 1);
  st.unread.push({ kind: 'poke', userId: '12304', seq: 2 });
  assert.equal((await ack(next.id, true)).accepted, true);
  assert.equal(await retry, true);
  assert.deepEqual(st.unread.map(m => m.seq), [2]);
  assert.equal(st.sendTimes.length, 1);
  assert.equal(whale.bridgeActionQueue.size, 0);
  await bot.raw('group_poke', { group_id: 12302, user_id: 12304 });
  records.set(12301, { wxid: 'demo_peer', sessionKey: 'wechat:private:12301' });
  await assert.rejects(bot.raw('group_poke', { user_id: 12301 }), /群号和成员号/);
  await assert.rejects(bot.raw('group_poke', { group_id: 12302 }), /群号和成员号/);
  await bot.raw('friend_poke', { user_id: 12301 });
  assert.deepEqual([...whale.bridgeActionQueue.values()].map(a => [a.kind, a.chatUsername, a.targetUid, a.targetName]), [
    ['pat', 'demo@chatroom', '12304', ''],
    ['pat', 'demo_peer', '', ''],
  ]);
});

await test('Whale 领取前和开始前均检查暂停，过期未执行的动作不得凭迟到回执清未读', async () => {
  const { whale, records, due, begin, ack } = whalePokeHarness();
  const key = 'wechat:group:12702';
  records.set(12702, { wxid: 'test@chatroom', sessionKey: key, is_group: true });
  const st = { unread: [{ seq: 1, kind: 'poke', userId: '12701' }], recentMessages: [], sendTimes: [] };
  const socialV2 = { paused: false };
  const args = { key, st, botPermissions: createBotPermissionsManager(),
    v2ToolEnabled: () => true, getBotForKey: () => whale.virtualOneBotTransport };
  const scheduler = createWakePromptAndScheduler({
    ...args, cfg: {}, socialV2, getCurrentMode: () => 'reserved2',
    getSocialV2State: () => st, isGroupMutedNow: () => false, isSessionAllowedInCurrentMode: () => true,
    extensionManager: { runHook: async () => ({ skip: true, pokeBack: true }) },
    rollbackFactCheckAutoCooldown() {}, log() {},
  });
  const cancelled = scheduler.sendWakePromptV2(key, 'poke');
  await Promise.resolve();
  assert.equal(whale.bridgeActionQueue.size, 1);
  socialV2.paused = true;
  assert.deepEqual(await due(), []);
  await cancelled;
  assert.deepEqual(st.sendTimes, []);
  socialV2.paused = false;
  assert.deepEqual(await due(), []);
  const stopped = scheduler.sendWakePromptV2(key, 'poke');
  await Promise.resolve();
  const [claimed] = await due();
  socialV2.paused = true;
  assert.equal((await begin(claimed)).approved, false);
  await stopped;
  assert.deepEqual(st.sendTimes, []);
  socialV2.paused = false;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const expired = executeControlledPokeBackV2(args);
    assert.equal(whale.bridgeActionQueue.size, 1);
    mock.timers.tick(60_000);
    assert.equal(await expired, false);
    assert.deepEqual(await due(), []);
    assert.deepEqual(st.sendTimes, []);
    const closed = executeControlledPokeBackV2(args);
    assert.equal(whale.bridgeActionQueue.size, 1);
    whale.closeOutboxWaiters();
    assert.equal(await closed, false);
    assert.equal(whale.bridgeActionQueue.size, 0);
    const unstarted = executeControlledPokeBackV2(args);
    const [act] = await due();
    mock.timers.tick(60_000);
    assert.equal(await unstarted, false);
    assert.equal((await begin(act)).approved, false);
    assert.equal((await ack(act.id, true)).accepted, false);
    assert.deepEqual(await due(), []);
    assert.deepEqual(st.sendTimes, []);
  } finally {
    mock.timers.reset();
  }
  assert.equal(whale.bridgeActionQueue.size, 0);
  assert.equal(st.unread.length, 1);
  assert.deepEqual(st.recentMessages, []);
});

await test('Whale 已开始执行的动作超时不重发，迟到成功只核销原事件一次', async () => {
  const { whale, records, due, begin, ack } = whalePokeHarness();
  const key = 'wechat:group:12703';
  records.set(12703, { wxid: 'late@chatroom', sessionKey: key, is_group: true });
  const st = { unread: [{ seq: 1, kind: 'poke', userId: '12704' }], recentMessages: [], sendTimes: [], lastUnreadSeq: 1 };
  const args = { key, st, botPermissions: createBotPermissionsManager(), v2ToolEnabled: () => true,
    getBotForKey: () => whale.virtualOneBotTransport };
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const request = executeControlledPokeBackV2(args);
    const [act] = await due();
    assert.equal((await begin(act)).approved, true);
    mock.timers.tick(31_000);
    assert.equal(await request, false);
    assert.equal(st.unread.length, 1);
    assert.equal(st.sendTimes.length, 1);
    mock.timers.tick(61_000);
    assert.deepEqual(await due(), []);
    assert.equal(await executeControlledPokeBackV2(args), false, '冷却过去后仍不能重复执行同一事件');
    st.unread.push({ seq: ++st.lastUnreadSeq, kind: 'poke', userId: '12705' });
    assert.equal((await ack(act.id, true)).accepted, true);
    assert.equal((await ack(act.id, true)).accepted, false);
    assert.deepEqual(st.unread.map(m => m.seq), [2]);
    assert.equal(st.recentMessages.length, 1);
    assert.equal(whale.bridgeActionQueue.size, 0);
  } finally {
    mock.timers.reset();
  }
});

await test('扩展等待期间切换模式或暂停，保留原来的跳过唤醒决定且不回戳', async () => {
  for (const change of ['mode', 'pause']) {
    const st = { unread: [{ kind: 'poke', userId: '12801' }], recentMessages: [] };
    const hook = Promise.withResolvers();
    const socialV2 = { paused: false };
    let mode = 'reserved2', calls = 0;
    const scheduler = createWakePromptAndScheduler({
      cfg: {}, socialV2, getCurrentMode: () => mode, isSessionAllowedInCurrentMode: () => true,
      isGroupMutedNow: () => false, getSocialV2State: () => st, rollbackFactCheckAutoCooldown() {}, log() {},
      extensionManager: { runHook: () => hook.promise }, v2ToolEnabled: () => true,
      getBotForKey: () => ({ raw() { calls++; } }), deliverPrompt: () => assert.fail('不应唤醒'),
    });
    const wake = scheduler.sendWakePromptV2('wechat:group:12802', 'poke');
    if (change === 'mode') mode = 'chat';
    else socialV2.paused = true;
    hook.resolve({ skip: true, pokeBack: true });
    await wake;
    assert.equal(calls, 0, change);
    assert.equal(st.unread.length, 1);
  }
});

await test('受控回戳绑定钩子开始时的触发事件，新到的拍一拍不替换原目标', async () => {
  const st = { unread: [], recentMessages: [] };
  const sent = [];
  const hook = Promise.withResolvers();
  const scheduler = createWakePromptAndScheduler({
    cfg: {}, socialV2: {}, getCurrentMode: () => 'reserved2',
    getSocialV2State: () => st, isGroupMutedNow: () => false, isSessionAllowedInCurrentMode: () => true,
    extensionManager: { runHook: () => hook.promise }, v2ToolEnabled: () => true,
    getBotForKey: () => ({ raw: (action, params) => sent.push(params.user_id) }),
    rollbackFactCheckAutoCooldown() {}, log() {},
  });
  const poke = seq => ({ kind: 'poke', seq, userId: String(12900 + seq) });
  st.unread = [poke(1), poke(2)];
  const original = scheduler.sendWakePromptV2('qq:group:12911', 'poke', 0, null, null, 1);
  st.unread.push(poke(3));
  hook.resolve({ skip: true, pokeBack: true });
  await original;
  assert.deepEqual(sent, [12901]);
  assert.deepEqual(st.unread.map(m => m.seq), [2, 3]);
  const removed = scheduler.sendWakePromptV2('qq:group:12912', 'poke');
  st.unread.pop();
  await removed;
  assert.deepEqual(sent, [12901], '原事件已被移除时不能换人');
});

await test('扩展跳过唤醒与回戳结果分别处理，回戳失败保留未读且不调用大模型', async () => {
  const st = { unread: [{ kind: 'poke', userId: '12401' }], recentMessages: [] };
  const logs = [];
  let calls = 0;
  const scheduler = createWakePromptAndScheduler({
    cfg: {}, socialV2: {}, getCurrentMode: () => 'reserved2',
    isSessionAllowedInCurrentMode: () => true, isGroupMutedNow: () => false,
    getSocialV2State: () => st, rollbackFactCheckAutoCooldown() {}, log: line => logs.push(line),
    extensionManager: { runHook: async () => ({ skip: true, pokeBack: true }) },
    v2ToolEnabled: () => true,
    getBotForKey: () => ({ raw: async () => { calls++; throw new Error('offline'); } }),
    deliverPrompt: () => assert.fail('扩展要求跳过唤醒'),
  });
  await scheduler.sendWakePromptV2('wechat:group:12402', 'poke');
  assert.equal(calls, 1);
  assert.equal(st.unread.length, 1);
  assert.deepEqual(st.recentMessages, []);
  assert.ok(logs.some(line => line.includes('回戳失败')));
  assert.ok(logs.some(line => line.includes('跳过唤醒') && line.includes('回戳未完成')));
});

await test('3. #296 L0 原始流裁剪按 scope 独立水位线保护，不被死水群全局最小水位线拖死', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-wm-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    // 1) 死水群只有 1 条很旧的事件，水位线停在 id=1
    mem.recordEvent({
      scope: 'qq:group:90001',
      userId: '1001',
      nickname: '旧群友',
      text: '一条很早以前的死水群消息',
      ts: now - 10 * 86_400_000,
    });
    mem.setWatermark('qq:group:90001', 1);

    // 2) 活跃群灌入 260 条事件，水位线推进到最新
    for (let i = 1; i <= 260; i += 1) {
      mem.recordEvent({
        scope: 'qq:group:90002',
        userId: '2002',
        nickname: '水群群友',
        text: `活跃群日常消息编号 ${i}`,
        ts: now - (260 - i) * 1000,
      });
    }
    mem.setWatermark('qq:group:90002', 261);

    const res = mem.runSleepConsolidation({ nowMs: now, maxRawEvents: 200 });
    assert.ok(res.trimmedEvents >= 50, `活跃群应被正常裁剪至少 50 条，实际 trimmedEvents=${res.trimmedEvents}`);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('4. 群聊 0-Token 跟风复读写入 recordExtensionHistoryV2 必达通道（含 messageId 且增量唤醒可见）', () => {
  const st = {
    lastUnreadSeq: 6,
    lastReadThroughSeq: 5,
    lastDeliveredExtSeq: 5,
    unread: [{ seq: 6, sender: '群友D', userId: '4004', isSelf: false, text: '哈哈你也复读了', plain: '哈哈你也复读了', time: Date.now() }],
    recentMessages: [
      { seq: 1, sender: '群友A', userId: '1001', isSelf: false, text: '确实', plain: '确实', time: Date.now() - 5000 },
      { seq: 2, sender: '群友B', userId: '2002', isSelf: false, text: '确实', plain: '确实', time: Date.now() - 4000 },
      { seq: 3, sender: '群友C', userId: '3003', isSelf: false, text: '确实', plain: '确实', time: Date.now() - 3000 },
    ],
  };
  const snap = createSnapshotAndNoticesRuntime({
    getCfg: () => ({ socialV2: { context: { recentLimit: 100 }, memoryV2: { enabled: false } } }),
    getSocialV2State: () => st,
    saveSocialV2State: () => {},
    v2ToolEnabled: () => true,
    redactKnownTokensOnly: (s) => String(s || ''),
    isGroupSessionKey: () => true,
    parsePlatformKey: () => ({ platform: 'qq', kind: 'group', id: '88888' }),
    getSelfUserId: () => '99999',
    getSelfDisplayName: () => '哈基米',
    describeAge: () => '刚刚',
    compactModelMessage: (m) => m,
    sanitizeDisplayName: (s) => String(s || ''),
    notifySessionUnreadAdvancement: () => {},
  });
  const wrote = snap.recordExtensionHistoryV2('qq:group:88888', {
    replies: [{ reply: '确实', historySummary: '[跟风复读] 确实', messageId: 'msg-repeat-77' }],
  });
  assert.equal(wrote, 1);
  const packet = snap.buildWakeSnapshotV2('qq:group:88888', st, {
    maxRecent: 1,
    deltaSeenSeqs: new Set([1, 2, 3]),
    deltaAnchorRecent: 1,
  });
  const repeatMsg = packet.recent.find((m) => m.isSelf && m.extensionEvent === true);
  assert.ok(repeatMsg, '增量续聊时 0-Token 跟风复读必须通过 unseenExt 必达通道出现在模型上下文中');
  assert.match(repeatMsg.text, /\[跟风复读\] 确实/);
  assert.equal(repeatMsg.messageId, 'msg-repeat-77');
});

console.log(`=== 完成：${passed} 项通过 ===`);
