import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';

// 每次导入都指向隔离的沙箱，绝不读取或清空真实插件状态。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poke-guard-test-'));
const home = path.join(root, 'plugin-sandbox-home');
fs.mkdirSync(home);
const state = path.join(home, 'poke-guard-state.json');
const presets = path.join(home, 'poke-guard-presets.json');
const social = path.join(root, 'social-v2.json');
const key = 'qq:group:101';
const time = Date.now();
const request = { firstPokeBackEnabled: true };
let imports = 0;

async function fresh() {
  const prev = process.env.HOME;
  try {
    process.env.HOME = home;
    return await import('../index.mjs?test=' + ++imports);
  } finally {
    if (prev === undefined) delete process.env.HOME;
    else process.env.HOME = prev;
  }
}

const pg = await fresh();
const { actions, hooks } = pg.default;
const snapshot = async (config = {}, mod = pg) => mod.default.actions.fetchDashboardData.run({ config });
const actor = (sender, userId, extra = {}) => ({
  sender, userId, time, kind: 'poke', poke: { targetIsSelf: true },
  plain: '[拍一拍] ' + sender + ' 拍了拍 你', ...extra,
});
const context = (config = {}, sessionKey = key) => ({
  sessionKey, config, reason: 'poke', unreadCount: 1, recentUserText: actor('甲', '11').plain,
});
function fromDisk(messages, config = {}) {
  fs.writeFileSync(social, JSON.stringify({ conversations: { [key]: { unread: messages } } }));
  const text = messages.filter(m => !m.isSelf).slice(-3).map(m => m.plain).join('\n').slice(0, 300);
  return pg.evaluatePokeWake({ ...context(config), unreadCount: messages.length, recentUserText: text },
    { now: () => time, random: () => 0.99 });
}
function wake(uid = '11', config = {}, delta = 0, sessionKey = key, overrides = {}) {
  const who = actor('成员' + uid, uid, { time: time + delta });
  return pg.evaluatePokeWake({ ...context(config, sessionKey), recentUserText: who.plain }, {
    now: () => time + delta, random: () => 0, readPokeMeta: () => who, ...overrides,
  });
}
function stored() {
  return JSON.parse(fs.readFileSync(state, 'utf8'));
}

beforeEach(() => {
  for (const f of [state, social, presets, path.join(home, 'poke-guard-curve-config.json')]) {
    fs.rmSync(f, { force: true });
  }
  pg.loadPersistedState();
  pg.resetInternalState();
});
after(() => {
  pg.resetInternalState();
  fs.rmSync(root, { recursive: true, force: true });
});

test('只认拍机器人的成员，保留含空格昵称，排除自身、他人目标和撤回事件', async () => {
  const other = actor('乙', '12', { poke: { targetIsSelf: false }, plain: '[拍一拍] 乙 拍了拍 另一人' });
  const self = actor('我', '13', { isSelf: true });
  const recalled = actor('旧', '14', { recalled: true, plain: '' });
  fromDisk([actor('小 甲', '11', { isOwner: true }), other, self, recalled]);
  const d = await snapshot();
  assert.equal(d.stats.exemptedOwner, 1);
  assert.equal(d.recentLogs[0].actor, '小 甲');
  assert.equal(fromDisk([other, self], request).pokeBack, undefined);
  const misleading = actor('乙', '12', { poke: { targetIsSelf: false } });
  assert.equal(fromDisk([misleading], request).pokeBack, undefined);
  assert.equal(fromDisk([actor('丙', '13', { recalled: true })], request).pokeBack, undefined);
  assert.equal((await snapshot()).stats.totalGroupPokes, 1);
});

test('主人豁免只对当前事件生效，不缓存身份或从过期记录认领昵称', async () => {
  fromDisk([actor('小 李', '11', { isOwner: true })]);
  assert.equal(fromDisk([actor('小 李', '11')], request).pokeBack, true);
  assert.equal(fromDisk([actor('小 李', '12', { isOwner: true, time: time - 20000 })], request).pokeBack, true);
  assert.equal((await snapshot()).stats.exemptedOwner, 1);
});

test('未读总数相同但内容已变更时，旧消息不能豁免本人且未核实时不盲目回戳', async () => {
  const old = [{ userId: '11', sender: '甲', plain: '明天开会吗' }, actor('甲', '11')];
  fs.writeFileSync(social, JSON.stringify({ conversations: { [key]: { unread: old } } }));
  const c = context(request);
  const result = pg.evaluatePokeWake({ ...c, unreadCount: 2, recentUserText: '好的\n' + c.recentUserText },
    { now: () => time, random: () => 0 });
  assert.equal(result.pokeBack, undefined);
  assert.equal(result.skip, false);
  assert.equal((await snapshot()).stats.allowedWithUnread, 0);
});

test('同名且 UID 不同不能继承主人、有效未读或冷却', async () => {
  const owner = { sender: '阿白', userId: '10', isOwner: true, plain: '明天开会吗' };
  const user = actor('阿白', '11');
  assert.equal(fromDisk([owner, user], request).pokeBack, true);
  const d = await snapshot();
  assert.equal(d.stats.exemptedOwner, 0);
  assert.equal(d.stats.allowedWithUnread, 0);
  assert.equal(fromDisk([actor('阿白', '12')], request).pokeBack, true);
});

test('原始正文里的姓名不能冒充发送者，只有本人有效未读才免计', async () => {
  const msg = { sender: '乙', userId: '12', plain: '甲：明天交表吗' };
  assert.equal(fromDisk([msg, actor('甲', '11')], request).pokeBack, true);
  fromDisk([{ sender: '甲', userId: '11', plain: '明天交表吗' }, actor('甲', '11')], request);
  const d = await snapshot();
  assert.equal(d.stats.allowedWithUnread, 1);
  assert.match(d.recentLogs[0].reason, /u:1→1/);
});

test('数字昵称与真实 UID 分开，身份切换不搬迁原桶', async () => {
  assert.equal(fromDisk([actor('甲', '10001')], request).pokeBack, true);
  assert.equal(fromDisk([actor('10001', '10002')], request).pokeBack, true);
  assert.equal(fromDisk([actor('甲', '10001')], request).pokeBack, undefined);
  pg.flushPersistedState();
  const buckets = stored().userPokeTimes;
  assert.equal(buckets[key + '::uid:10001'].length, 2);
  assert.equal(buckets[key + '::uid:10002'].length, 1);
  pg.resetInternalState();
  pg.evaluatePokeWake({ ...context(), recentUserText: '[拍一拍] 小 甲 拍了拍 你' },
    { now: () => time, readPokeMeta: () => null });
  pg.flushPersistedState();
  assert.equal(stored().userPokeTimes[key + '::name:小 甲'].length, 1);
});

test('水词与媒体过滤保留紧邻提及的正文、普通拍一拍话题', () => {
  for (const text of ['[表情]', '[表情:小狗]', '111', '好的', '[图片]', '@40001', '[拍一拍] 甲 拍了拍 你']) {
    assert.equal(pg.isSubstantiveUnreadText(text), false, text);
  }
  for (const text of ['@40001明天交表吗', '[拍一拍]这个提示怎么关？', '请关闭[拍一拍]提示', '[拍一拍] 甲 拍了拍 你 是什么意思？']) {
    assert.equal(pg.isSubstantiveUnreadText(text), true, text);
  }
});

test('关闭未读直通后恢复个人计数，但有正文时仍不请求纯戳回戳', async () => {
  const config = { ...request, allowWithUnreadMessages: false };
  const msg = { userId: '11', sender: '甲', plain: '还有材料需要准备吗' };
  const r = fromDisk([msg, actor('甲', '11')], config);
  assert.equal(r.pokeBack, undefined);
  assert.match((await snapshot(config)).recentLogs[0].reason, /u:0→1/);
});

test('临界值 36% 和镜像均在第二戳进入个人冷却', async () => {
  for (const [userDecayFactor, groupDecayFactor] of [[0.6, 0.75], [0.75, 0.6]]) {
    pg.resetInternalState();
    const cfg = { baseProbability: 0.8, userDecayFactor, groupDecayFactor, cooldownThreshold: 0.36 };
    wake('11', cfg);
    assert.equal(wake('11', cfg, 1).skip, true);
    const d = await snapshot(cfg);
    assert.equal(d.stats.triggeredUserCooldown, 1);
    const { solo } = pg.simulatePokeCurves(d.config);
    assert.equal(solo.points[1].probability, 0.36);
    assert.equal(solo.points[1].y, 0);
    assert.deepEqual(solo.firstCooldown, { scope: '个人', at: 2 });
  }
});

test('群优先，群冷却关闭后个人阈值也先于首戳请求', async () => {
  for (const groupCooldownSec of [300, 0]) {
    pg.resetInternalState();
    const cfg = { ...request, groupCooldownSec, groupDecayFactor: 0.1 };
    assert.equal(wake('11', cfg).pokeBack, true);
    assert.deepEqual(wake('12', cfg), { skip: true });
    const { stats } = await snapshot(cfg);
    assert.equal(stats.triggeredGroupCooldown, groupCooldownSec ? 1 : 0);
    assert.equal(stats.triggeredUserCooldown, groupCooldownSec ? 0 : 1);
  }
});

test('关闭硬冷却立即失效，未过滑窗时冷却结束仍可再次触发', async () => {
  for (let i = 0; i < 4; i++) wake('11', {}, i);
  assert.equal(wake('11', { userCooldownSec: 0 }, 5).skip, false);
  assert.equal(wake('11', {}, 181000).skip, true);
  assert.equal((await snapshot()).stats.triggeredUserCooldown, 2);
  pg.resetInternalState();
  for (let i = 0; i < 7; i++) wake(String(i + 1));
  assert.equal(wake('41', { groupCooldownSec: 0, userCooldownSec: 0 }, 1).skip, false);
});

test('窗口缩短后放大，群和个人都能恢复窗口内历史，左边界排除', async () => {
  wake('11');
  wake('12', { decayWindowMin: 1 }, 120000);
  wake('11', { decayWindowMin: 12 }, 132000);
  assert.match((await snapshot()).recentLogs[0].reason, /25%.*u:1→2,g:2→3/);
  wake('11', { decayWindowMin: 12 }, 720000);
  assert.match((await snapshot()).recentLogs[0].reason, /u:1→2,g:2→3/);
});

test('真实 hook 在返回前写入请求时间与冷却截止，普通事件走延迟写入', async () => {
  await hooks.onBeforeWake(context());
  assert.equal(fs.existsSync(state), false);
  pg.resetInternalState();
  assert.equal((await hooks.onBeforeWake(context(request))).pokeBack, true);
  assert.equal(Object.keys(stored().userLastPokeBackAt).length, 1);
  const reloaded = await fresh();
  assert.equal((await snapshot({}, reloaded)).stats.pokeBacked, 1);
  assert.equal(reloaded.evaluatePokeWake(context(request), { now: () => Date.now() + 13 * 60000 }).pokeBack, undefined);
  pg.resetInternalState();
  for (let i = 0; i < 4; i++) await hooks.onBeforeWake(context());
  assert.equal(Object.keys(stored().userCooldownUntil).length, 1);
  const again = await fresh();
  assert.match((await snapshot({}, again)).recentLogs[0].reason, /个人冷却/);
});

test('预设损坏拒绝写回，面板仍能读取统计', async () => {
  for (const raw of ['{', '{"presets":null}', '{"presets":[{}]}', '{"presets":[{"name":"旧","params":null}]}',
    '{"version":2,"presets":[]}', '[{"name":"旧","params":{"baseProbability":"?"}}]']) {
    fs.writeFileSync(presets, raw);
    await assert.rejects(actions.saveCustomPreset.run({ payload: { name: '新增' } }), /预设/);
    await assert.rejects(actions.deleteCustomPreset.run({ payload: { id: 'x' } }), /预设/);
    assert.equal(fs.readFileSync(presets, 'utf8'), raw);
    assert.match((await snapshot()).presetError, /预设/);
  }
});

test('重置及关键写入失败必须可见，恢复写入后清除告警', async t => {
  const original = fs.writeFileSync;
  const failure = t.mock.method(fs, 'writeFileSync', (f, ...args) => {
    if (String(f).startsWith(state + '.')) throw Object.assign(new Error('test'), { code: 'EACCES' });
    return original(f, ...args);
  });
  await hooks.onBeforeWake(context(request));
  assert.match((await snapshot()).persistenceError, /失败/);
  await assert.rejects(actions.resetStats.run(), /失败/);
  assert.equal((await snapshot()).stats.pokeBacked, 1);
  failure.mock.restore();
  await actions.resetStats.run();
  assert.equal((await snapshot()).persistenceError, '');
  assert.equal(stored().stats.totalGroupPokes, 0);
});

test('第 201 群不会淘汰刚访问的窗口，也不会解除其他群的硬冷却', async () => {
  wake('1');
  for (let i = 0; i < 199; i++) wake('1', {}, 0, 'qq:group:' + (200 + i));
  for (let i = 2; i < 7; i++) wake(String(i));
  wake('1', {}, 0, 'qq:group:500');
  assert.equal(wake('7').skip, true);
  for (let i = 0; i < 201; i++) {
    for (let j = 0; j < 7; j++) wake(String(j + 1), {}, 0, 'qq:group:' + (600 + i));
  }
  wake('8');
  assert.match((await snapshot()).recentLogs[0].reason, /全群冷却中/);
});

test('单群个人窗口达到 500 人上限时，独立冷却和请求间隔跨重载保留', async () => {
  const cfg = { ...request, groupCooldownSec: 0, groupDecayFactor: 0.99 };
  for (let i = 0; i < 5; i++) wake('11', cfg);
  for (let i = 0; i < 500; i++) wake(String(i + 100), cfg);
  const uk = key + '::uid:11';
  assert.ok(pg.flushPersistedState());
  const persisted = stored();
  assert.equal(Object.keys(persisted.userPokeTimes).length, 500);
  assert.equal(persisted.userPokeTimes[uk], undefined);
  assert.ok(persisted.userCooldownUntil[uk] > time);
  assert.equal(persisted.userLastPokeBackAt[uk], time);
  assert.ok(pg.loadPersistedState());
  assert.equal(wake('11', cfg).skip, true);
  assert.match((await snapshot(cfg)).recentLogs[0].reason, /个人冷却中/);
});

test('重置替换文件失败时保留原快照和内存冷却，不遗留临时文件', async t => {
  await hooks.onBeforeWake(context());
  await hooks.onBeforeWake(context({ groupDecayFactor: 0.1 }));
  const before = fs.readFileSync(state, 'utf8');
  const rename = fs.renameSync;
  const fail = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === state) throw Object.assign(new Error('test'), { code: 'EPERM' });
    return rename(from, to);
  });
  await assert.rejects(actions.resetStats.run(), /EPERM/);
  assert.equal(fs.readFileSync(state, 'utf8'), before);
  assert.equal(fs.readdirSync(home).some(f => f.endsWith('.tmp')), false);
  assert.equal((await hooks.onBeforeWake(context())).skip, true);
  assert.match((await snapshot()).recentLogs[0].reason, /全群冷却中/);
  fail.mock.restore();
  await actions.resetStats.run();
  assert.equal((await snapshot()).activeGroupCount, 0);
});

test('乱序、未来及异常时间戳不会干扰恢复，冷却可独立于窗口存在', async () => {
  const now = Date.now();
  const uk = key + '::uid:11';
  const second = 'wechat:group:101';
  fs.writeFileSync(state, JSON.stringify({
    version: 2, groupPokeTimes: { [key]: [now-40000, now-90000, now-20000, now-5000, now+60000, 'NaN'] },
    groupCooldownUntil: { [key]: now + 100000000, [second]: now + 120000 },
    userCooldownUntil: { [uk]: now + 80000, [key + '::uid:12']: now + 100000000 },
    userLastPokeBackAt: { [uk]: now + 400000 },
  }));
  assert.equal(pg.loadPersistedState(state, now), true);
  const d = await snapshot({ decayWindowMin: 1 });
  const g = d.activeGroups.find(row => row.sessionKey === key);
  assert.equal(g.windowPokes, 3);
  assert.equal(g.coolingUsers, 1);
  assert.equal(g.groupCooldownRemainSec, 0);
  assert.ok(d.activeGroups.some(row => row.sessionKey === second && row.groupCooldownRemainSec > 0));
  pg.flushPersistedState();
  assert.deepEqual(stored().userLastPokeBackAt, {});
});

test('两平台同号群独立，私聊及其他唤醒不消耗计数', async () => {
  assert.equal(wake('11', request).pokeBack, true);
  assert.equal(wake('11', request, 0, 'wechat:group:101').pokeBack, true);
  assert.equal(wake('11', request, 0, 'wechat:private:101').pokeBack, undefined);
  assert.equal((await hooks.onBeforeWake({ ...context(request), reason: 'atMention' })).skip, false);
  assert.equal((await snapshot()).stats.totalGroupPokes, 2);
});

test('关闭两种冷却时曲线只显示概率或首戳请求，群上限按判定前次数计算', async () => {
  const { config } = await snapshot({ ...request, userCooldownSec: 0, groupCooldownSec: 0,
    firstPokeBackMaxGroupPokes: 1, groupDecayFactor: 0.1 });
  const { solo, group, follower } = pg.simulatePokeCurves(config);
  assert.equal(follower, null);
  assert.equal(solo.firstCooldown, null);
  assert.equal(group.firstCooldown, null);
  assert.equal(solo.points[0].label, '请求回戳');
  assert.equal(solo.points[1].y, 0.048);
  assert.deepEqual(group.points.slice(0, 3).map(pt => pt.y), [0, 0, 0.008]);
  for (let i = 0; i < 3; i++) assert.equal(!!wake(String(i + 1), config).pokeBack, i < 2);
});

test('曲线中群冷却优先，跟风者继承群热度与同群吐槽限频', async () => {
  const { config } = await snapshot({ ...request, groupDecayFactor: 0.1, announceUserCooldown: true });
  const groupFirst = pg.simulatePokeCurves(config);
  assert.deepEqual(groupFirst.solo.firstCooldown, { scope: '全群', at: 2 });
  assert.equal(groupFirst.follower, null);
  assert.equal(groupFirst.group.points[1].label, '全群冷却');
  const individual = { ...config, groupCooldownSec: 0 };
  const { solo, follower } = pg.simulatePokeCurves(individual);
  assert.equal(solo.points[1].y, 1);
  assert.match(solo.points[1].label, /请求吐槽/);
  assert.equal(follower.points[0].label, '个人冷却');
  assert.equal(follower.points[0].y, 0);
  wake('11', individual);
  assert.ok(wake('11', individual).extraPrompt);
  assert.deepEqual(wake('12', individual), { skip: true });
});

test('配置改为 0 同步移除两类截止时间，重载和重新开启均不复活旧冷却', async () => {
  const config = { userCooldownSec: 0, groupCooldownSec: 0 };
  const uk = key + '::uid:11';
  fs.writeFileSync(state, JSON.stringify({ version: 2, groupCooldownUntil: { [key]: time + 180000 },
    userCooldownUntil: { [uk]: time + 120000 } }));
  assert.ok(pg.loadPersistedState());
  assert.equal(wake('11').skip, true);
  pg.default.onConfigChange({ config });
  assert.deepEqual(stored().groupCooldownUntil, {});
  assert.deepEqual(stored().userCooldownUntil, {});
  assert.ok(pg.loadPersistedState());
  assert.equal(wake('11').skip, false);
  assert.equal((await snapshot()).activeGroups[0].coolingUsers, 0);
});

test('普通日志等待 1.5 秒，触发全群冷却会抢先提交同批状态', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await hooks.onBeforeWake(context());
  t.mock.timers.tick(1499);
  assert.equal(fs.existsSync(state), false);
  t.mock.timers.tick(1);
  assert.equal(stored().stats.totalGroupPokes, 1);
  await hooks.onBeforeWake(context());
  assert.equal(stored().stats.totalGroupPokes, 1);
  await hooks.onBeforeWake(context({ groupDecayFactor: 0.1 }));
  assert.equal(stored().stats.totalGroupPokes, 3);
  assert.ok(stored().groupCooldownUntil[key] > Date.now());
});

test('首戳间隔随 UID 保留，跨重启不被改名和同名成员抢走', async () => {
  const cfg = { ...request, decayWindowMin: 1, firstPokeBackCooldownMin: 2 };
  assert.equal(wake('11', cfg, 0, key, { persist: true }).pokeBack, true);
  const restored = await fresh();
  const attempt = (delta, uid) => restored.evaluatePokeWake(context(cfg), {
    now: () => time + delta, random: () => 0, readPokeMeta: () => actor('甲', uid, { time: time + delta }),
  });
  assert.equal(attempt(61000, '11').pokeBack, undefined);
  assert.equal(attempt(61000, '12').pokeBack, true);
  assert.equal(attempt(121000, '11').pokeBack, true);
});

test('临时读取失败不覆盖预设，恢复后可正常新增、覆盖同名与删除', async t => {
  const first = pg.saveCustomPreset({ name: '日常', params: { baseProbability: 0.7 } })[0];
  const read = fs.readFileSync;
  const before = read(presets, 'utf8');
  const fail = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === presets) throw Object.assign(new Error('test'), { code: 'EBUSY' });
    return read(file, ...args);
  });
  assert.throws(() => pg.saveCustomPreset({ name: '新' }), /读取失败/);
  assert.throws(() => pg.deleteCustomPreset(first.id), /读取失败/);
  assert.match((await snapshot()).presetError, /读取失败/);
  fail.mock.restore();
  assert.equal(read(presets, 'utf8'), before);
  const saved = pg.saveCustomPreset({ name: '日常', params: { baseProbability: 0.5 } });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, first.id);
  assert.equal(saved[0].params.baseProbability, 0.5);
  assert.deepEqual(pg.deleteCustomPreset(first.id), []);
});

test('旧状态保留群记录和统计，旧纯数字个人键不自动归属给同号 UID', async () => {
  const alias = key + '::11';
  fs.writeFileSync(state, JSON.stringify({ version: 1, stats: { pokeBacked: 1 },
    recentLogs: [{ ts: time, verdict: 'pokeback', reason: '已回戳' }],
    groupPokeTimes: { [key]: [time] }, userPokeTimes: { [alias]: [time] },
    userCooldownUntil: { [alias]: time + 100000 }, userLastPokeBackAt: { [alias]: time } }));
  assert.ok(pg.loadPersistedState());
  const d = await snapshot();
  assert.equal(d.stats.pokeBacked, 1);
  assert.match(d.recentLogs[0].reason, /请求回戳/);
  assert.equal(d.activeGroups[0].windowPokes, 1);
  assert.equal(wake('11', request).pokeBack, true);
});

test('设置声明、实际边界及保存的曲线参数一致', async () => {
  const fields = pg.default.settings.filter(s => s.type === 'number');
  assert.equal(fields.length, 4);
  for (const field of fields) {
    assert.equal(field.step, 1);
    const min = (await snapshot({ [field.key]: -1 })).config[field.key];
    const max = (await snapshot({ [field.key]: 10000 })).config[field.key];
    assert.equal(min, field.min);
    assert.equal(max, field.max);
  }
  const payload = { baseProbability: 0.2, cooldownThreshold: 0.35, groupDecayFactor: 0, decayWindowMin: 125 };
  const saved = await actions.saveCurveConfig.run({ payload });
  assert.equal(saved.config.cooldownThreshold, 0.19);
  assert.equal(saved.config.groupDecayFactor, 0.1);
  assert.equal(saved.config.decayWindowMin, 120);
  assert.deepEqual(saved.config, (await snapshot()).config);
});

test('状态文件读取失败后暂停覆盖写盘，直到恢复读取或用户确认重置', async () => {
  const broken = '{corrupted-json';
  fs.writeFileSync(state, broken, 'utf8');
  assert.equal(pg.loadPersistedState(), false);
  assert.match((await snapshot()).persistenceError, /暂停覆盖写入/);
  assert.equal(pg.flushPersistedState(), false);
  assert.equal(fs.readFileSync(state, 'utf8'), broken);
  assert.equal(pg.resetInternalState({ persist: true }), true);
  assert.equal((await snapshot()).persistenceError, '');
  assert.equal(stored().version, 2);
});

test('unreadCount > 1 且磁盘快照无法核实本人未读时，不触发首戳 0-Token 请求回戳', async () => {
  fs.writeFileSync(social, JSON.stringify({ conversations: { [key]: { unread: [actor('甲', '11')] } } }));
  const c = context(request);
  const res = pg.evaluatePokeWake(
    { ...c, unreadCount: 2, recentUserText: '明天开会需要准备哪些材料\n' + c.recentUserText },
    { now: () => time, random: () => 0 },
  );
  assert.equal(res.pokeBack, undefined);
  assert.equal(res.skip, false);
});

test('状态目录权限错误(EACCES)时阻止覆盖写盘，磁盘快照不匹配时不沿用旧主人豁免', async (t) => {
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (p, ...rest) => {
    if (p === state) {
      const e = new Error('permission denied');
      e.code = 'EACCES';
      throw e;
    }
    return read.call(fs, p, ...rest);
  });
  assert.equal(pg.loadPersistedState(), false);
  assert.equal(pg.flushPersistedState(), false);
  assert.match((await snapshot()).persistenceError, /暂停覆盖写入/);
  t.mock.restoreAll();

  // 磁盘 recentMessages 保留 15 秒内同名主人记录，但当前 unread 不匹配时，不授予主人豁免
  fs.writeFileSync(social, JSON.stringify({
    conversations: { [key]: { unread: [], recentMessages: [actor('甲', '10', { isOwner: true })] } },
  }));
  const c = context();
  const r = pg.evaluatePokeWake(c, { now: () => time, random: () => 0 });
  assert.equal(r.skip, false);
  assert.equal((await snapshot()).stats.exemptedOwner, 0);
});

test('onBeforeWake 优先复用宿主传入会话快照（零磁盘 IO），且降级读盘全程异步无同步阻塞', async (t) => {
  const origStatSyncFn = fs.statSync;
  const origReadSyncFn = fs.readFileSync;
  let syncSocialHits = 0;
  t.mock.method(fs, 'statSync', (p, ...args) => {
    if (p === social) syncSocialHits += 1;
    return origStatSyncFn.call(fs, p, ...args);
  });
  t.mock.method(fs, 'readFileSync', (p, ...args) => {
    if (p === social) syncSocialHits += 1;
    return origReadSyncFn.call(fs, p, ...args);
  });

  // 1. 宿主直接传入 conversation 快照：完全不触发磁盘 stat/readFile
  let asyncSocialHits = 0;
  const origPromiseStat = fs.promises.stat;
  t.mock.method(fs.promises, 'stat', async (p, ...args) => {
    if (p === social) asyncSocialHits += 1;
    return origPromiseStat.call(fs.promises, p, ...args);
  });
  const ownerPoke = actor('主人甲', '1001', { isOwner: true, time: Date.now() });
  const rHost = await hooks.onBeforeWake({
    ...context(request),
    unreadCount: 1,
    recentUserText: ownerPoke.plain,
    conversation: { unread: [ownerPoke] },
  });
  assert.equal(rHost.skip, false);
  assert.equal((await snapshot()).stats.exemptedOwner, 1);
  assert.equal(syncSocialHits, 0);
  assert.equal(asyncSocialHits, 0);

  // 2. 宿主未传快照时走异步 fs.promises 读盘，不调用任何同步 statSync/readFileSync
  const nowPoke = actor('乙', '1002', { time: Date.now() });
  fs.writeFileSync(social, JSON.stringify({ conversations: { [key]: { unread: [nowPoke] } } }));
  const rDisk = await hooks.onBeforeWake({
    ...context(request),
    unreadCount: 1,
    recentUserText: nowPoke.plain,
  });
  assert.equal(rDisk.pokeBack, true);
  assert.equal(syncSocialHits, 0);
  assert.equal(asyncSocialHits, 1);
});

test('大体积 social-v2.json 自动熔断跳过全量解析，并通过 getGroupMembers 安全补全唯一 UID', async (t) => {
  const nowPoke = actor('唯一小张', '88001', { time: Date.now() });
  fs.writeFileSync(social, JSON.stringify({ conversations: { [key]: { unread: [nowPoke] } } }));
  let asyncReadHits = 0;
  const origPromiseRead = fs.promises.readFile;
  t.mock.method(fs.promises, 'readFile', async (p, ...args) => {
    if (p === social) asyncReadHits += 1;
    return origPromiseRead.call(fs.promises, p, ...args);
  });

  // 设 maxSocialStateBytes=16 模拟大存档超过阈值，验证跳过 readFile 且从 getGroupMembers 识别唯一 UID
  const r1 = await pg.evaluatePokeWakeAsync({
    ...context(request),
    recentUserText: nowPoke.plain,
    getGroupMembers: async () => [
      { userId: '88001', card: '唯一小张', nickname: '张' },
      { userId: '88002', card: '同名路人', nickname: '同名路人' },
      { userId: '88003', card: '同名路人', nickname: '同名路人' },
    ],
  }, { now: () => time, random: () => 0, maxSocialStateBytes: 16 });
  assert.equal(r1.pokeBack, true);
  assert.equal(asyncReadHits, 0);

  // 重名成员不可误归属给任意一个 UID，安全落入独立临时昵称桶
  const dupPoke = actor('同名路人', '88002', { time });
  await pg.evaluatePokeWakeAsync({
    ...context(request),
    recentUserText: dupPoke.plain,
    getGroupMembers: async () => [
      { userId: '88002', card: '同名路人' },
      { userId: '88003', card: '同名路人' },
    ],
  }, { now: () => time, random: () => 0, maxSocialStateBytes: 16 });

  pg.flushPersistedState();
  const saved = stored().userPokeTimes;
  assert.equal(saved[key + '::uid:88001'].length, 1);
  assert.equal(saved[key + '::name:同名路人'].length, 1);
  assert.equal(saved[key + '::uid:88002'], undefined);
});

test('与 5.0 内置 #333 连续提及/戳一戳共用冷却同时启用时串行互补、无状态冲突', async () => {
  // 按 5.0 src/v5/mention-guard.js + createPokeFilter 同款规则模拟入站层前置过滤
  const policy = { enabled: true, threshold: 4, windowSec: 15, cooldownSec: 120, warning: '请不要连续刷屏', exemptOwner: true };
  const counters = new Map();
  const warnings = [];
  function checkMentionGuard333({ userId, isOwner, nowMs }) {
    if (!policy.enabled || isOwner) return null;
    const row = counters.get(userId) ?? { count: 0, start: nowMs, until: 0 };
    if (row.until > nowMs) return '';
    if (row.until || nowMs - row.start > policy.windowSec * 1000) {
      row.count = 0; row.start = nowMs; row.until = 0;
    }
    counters.set(userId, row);
    if (++row.count < policy.threshold) return null;
    row.until = nowMs + policy.cooldownSec * 1000;
    return policy.warning;
  }

  let pokeGuardCalls = 0;
  async function simulateGroupPoke({ userId, name, isOwner = false, nowMs }) {
    // 1. 宿主 5.0 入站层先走 #333 rejectPoke；拦截后直接 return，不写 unread、不进 onBeforeWake
    const w = checkMentionGuard333({ userId, isOwner, nowMs });
    if (w !== null) {
      if (w) warnings.push({ userId, text: w });
      return { stage: 'mention-guard-333', blocked: true, warned: Boolean(w) };
    }
    // 2. 放行后才进入 poke-guard onBeforeWake
    pokeGuardCalls += 1;
    const ev = actor(name, userId, { isOwner, time: nowMs });
    const res = await pg.evaluatePokeWakeAsync({
      ...context(request),
      recentUserText: ev.plain,
      conversation: { unread: [ev] },
    }, { now: () => nowMs, random: () => 0 });
    return { stage: 'poke-guard', ...res };
  }

  // 场景 A：先纯 @ 2 次 + 15 秒内连续戳 3 次（第 4 次触发 #333，第 5 次在 #333 冷却期内静默拦截）
  assert.equal(checkMentionGuard333({ userId: '301', isOwner: false, nowMs: time }), null);
  assert.equal(checkMentionGuard333({ userId: '301', isOwner: false, nowMs: time + 1000 }), null);
  const p1 = await simulateGroupPoke({ userId: '301', name: '甲', nowMs: time + 2000 });
  assert.equal(p1.stage, 'poke-guard');
  assert.equal(p1.pokeBack, true); // 第 3 次未达 #333 阈值，由 poke-guard 首戳回戳
  const p2 = await simulateGroupPoke({ userId: '301', name: '甲', nowMs: time + 3000 });
  assert.equal(p2.stage, 'mention-guard-333');
  assert.equal(p2.warned, true);   // 第 4 次由 #333 截断并警告，不进入 poke-guard
  const p3 = await simulateGroupPoke({ userId: '301', name: '甲', nowMs: time + 5000 });
  assert.equal(p3.stage, 'mention-guard-333');
  assert.equal(p3.warned, false);  // #333 冷却期内静默拦截
  assert.equal(pokeGuardCalls, 1);
  assert.equal(warnings.length, 1);

  // 场景 B：多人轮流跟风戳（每人只戳 1 次，均不触发 #333）仍由 poke-guard 全群冷却兜底
  for (let i = 1; i <= 7; i += 1) {
    const r = await simulateGroupPoke({ userId: String(400 + i), name: '跟风' + i, nowMs: time + 10_000 + i * 100 });
    assert.equal(r.stage, 'poke-guard');
  }
  assert.ok((await snapshot()).stats.triggeredGroupCooldown >= 1);

  // 场景 C：主人豁免在两层均放行
  const own = await simulateGroupPoke({ userId: '999', name: '主人', isOwner: true, nowMs: time + 12_000 });
  assert.equal(own.stage, 'poke-guard');
  assert.equal(own.skip, false);
  assert.equal((await snapshot()).stats.exemptedOwner, 1);
});
