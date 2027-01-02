import assert from 'node:assert/strict';
import plugin from './index.mjs';

const baseConfig = {
  mappingsText: [
    '# 合成多平台测试映射',
    'qq:group:1001 | douyin | 深夜茶话会 | 小明同学,阿明 | 明哥 | 123456',
    'qq:group:1001 | wechat | 2001 | 老王vx,王哥 | 老王 | 222333',
    'qq:group:1001 | discord | 999888 | AliceDC,alice | 爱丽丝 | 333444',
    'qq:group:1001 | telegram | -100123456 | BobTG,波波 | 小波 | 444555',
    'wechat:group:2001 | qq | 1001 | 明哥 | 微信小明',
    'qq:group:1002 | douyin | 摸鱼群 | 小明同学 | 另一位小明 | 654321',
    'qq:private:2002 | telegram | * | SecretFriend | 好友A | 999888',
  ].join('\n'),
  injectMode: 'smart',
  autoCaptureOnMessage: true,
  maxMemoryPerSession: 24,
  maxPromptChars: 460,
  recordSyncToHistory: true,
  allowNonOwnerManage: false,
};

async function runCmd(command, args, sessionKey, extra = {}) {
  return plugin.commands[command]({
    command,
    args,
    rawText: args ? `${command} ${args}` : command,
    sessionKey,
    config: extra.config ?? baseConfig,
    isOwner: extra.isOwner ?? true,
  });
}

// 1. 全平台映射查询与群聊/私聊严格隔离
const listAll = await runCmd('/xid', 'list', 'qq:group:1001');
assert.equal(listAll.handled, true);
assert.match(listAll.reply, /小明同学/);
assert.match(listAll.reply, /老王vx/);
assert.match(listAll.reply, /AliceDC/);
assert.match(listAll.reply, /BobTG/);
assert.doesNotMatch(listAll.reply, /另一位小明/);
assert.doesNotMatch(listAll.reply, /好友A/);

const listTg = await runCmd('/xid', 'list tg', 'qq:group:1001');
assert.match(listTg.reply, /BobTG/);
assert.doesNotMatch(listTg.reply, /AliceDC/);

const whoWx = await runCmd('/xid', 'who wx [2001] 王哥', 'qq:group:1001');
assert.match(whoWx.reply, /老王\(222333\)/);

const whoDs = await runCmd('/xid', 'who ds [999888] alice', 'qq:group:1001');
assert.match(whoDs.reply, /爱丽丝\(333444\)/);

const whoTg = await runCmd('/xid', 'who tg [-100123456] 波波', 'qq:group:1001');
assert.match(whoTg.reply, /小波\(444555\)/);

// 2. 权限校验
const denyAdd = await runCmd('/xid', 'add tg|-100123|路人TG|路人甲', 'qq:group:1001', { isOwner: false });
assert.match(denyAdd.reply, /权限不足/);

const allowAdd = await runCmd('/xid', 'add tg|-100123|路人TG|路人甲', 'qq:group:1001', {
  isOwner: false,
  config: { ...baseConfig, allowNonOwnerManage: true },
});
assert.match(allowAdd.reply, /已绑定/);

const okDel = await runCmd('/xid', 'del tg 路人TG', 'qq:group:1001', { isOwner: true });
assert.match(okDel.reply, /已移除/);

// 3. /xsync 与兼容别名 /dy-sync
const syncDs = await runCmd('/xsync', 'ds 999888 AliceDC：今晚\u0000开黑吗', 'qq:group:1001');
assert.equal(syncDs.handled, true);
assert.equal(syncDs.recordToHistory, true);
assert.match(syncDs.reply, /Discord\/999888/);
assert.match(syncDs.reply, /爱丽丝\/333444/);
assert.doesNotMatch(syncDs.reply, /\u0000/);

const syncTg = await runCmd('/xsync', 'tg -100123456 BobTG：我晚十分钟', 'qq:group:1001');
assert.match(syncTg.reply, /Telegram\/-100123456/);
assert.match(syncTg.reply, /小波\/444555/);

const syncDyAlias = await runCmd('/dy-sync', '[深夜茶话会] 小明同学：我先上线', 'qq:group:1001');
assert.match(syncDyAlias.reply, /抖音\/深夜茶话会/);
assert.match(syncDyAlias.reply, /明哥\/123456/);

// 群 1002 与私聊 2002 不应看到群 1001 的记忆
const memG2 = await runCmd('/xmem', 'list', 'qq:group:1002');
assert.match(memG2.reply, /暂无已同步/);

const memP2 = await runCmd('/xmem', 'list', 'qq:private:2002');
assert.match(memP2.reply, /暂无已同步/);

// 按平台过滤查看记忆
const memDs = await runCmd('/xmem', 'list ds', 'qq:group:1001');
assert.match(memDs.reply, /AliceDC/);
assert.doesNotMatch(memDs.reply, /BobTG/);

// 4. onBeforeWake：新记录 -> 闲聊 0 Token -> 各平台话题与别名唤醒
const wakeNew = await plugin.hooks.onBeforeWake({
  sessionKey: 'qq:group:1001',
  recentUserText: '晚上好呀',
  config: baseConfig,
});
assert.ok(wakeNew.extraPrompt);
assert.ok(wakeNew.extraPrompt.length <= 500);

const wakeIdle = await plugin.hooks.onBeforeWake({
  sessionKey: 'qq:group:1001',
  recentUserText: '今天天气真不错',
  config: baseConfig,
});
assert.deepEqual(wakeIdle, {});

const wakeTopicTg = await plugin.hooks.onBeforeWake({
  sessionKey: 'qq:group:1001',
  recentUserText: 'tg那边怎么说',
  config: baseConfig,
});
assert.ok(wakeTopicTg.extraPrompt);

const wakeMember = await plugin.hooks.onBeforeWake({
  sessionKey: 'qq:group:1001',
  recentUserText: '问问波波到哪了',
  config: baseConfig,
});
assert.ok(wakeMember.extraPrompt);

const wakeOff = await plugin.hooks.onBeforeWake({
  sessionKey: 'qq:group:1001',
  recentUserText: 'tg那边怎么说',
  config: { ...baseConfig, injectMode: 'off' },
});
assert.deepEqual(wakeOff, {});

// 5. 异常输入与清空权限
const badSession = await runCmd('/xid', 'list', 'bad::key');
assert.match(badSession.reply, /会话标识无效/);

const denyClear = await runCmd('/xmem', 'clear', 'qq:group:1001', { isOwner: false });
assert.match(denyClear.reply, /权限不足/);

const okClear = await runCmd('/xmem', 'clear', 'qq:group:1001', { isOwner: true });
assert.match(okClear.reply, /已清空/);

console.log('dev.mjs 全平台命令、权限、隔离与唤醒断言通过');
