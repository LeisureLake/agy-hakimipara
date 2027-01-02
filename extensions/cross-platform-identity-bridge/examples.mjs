import assert from 'node:assert/strict';
import plugin from './index.mjs';

const config = {
  mappingsText: [
    'qq:group:1001 | wechat | 2001 | 老王vx | 老王 | 10001',
    'wechat:group:2001 | qq | 1001 | 明哥 | 微信小明',
    'qq:group:1001 | discord | 999888 | AliceDC | 爱丽丝 | 10002',
    'qq:group:1001 | telegram | -100123456 | BobTG | 小波 | 10003',
    // 兼容旧版 5 列格式（默认 douyin）
    'qq:group:1001 | 深夜茶话会 | 橘猫控 | 阿橘 | 10004',
  ].join('\n'),
  injectMode: 'smart',
  autoCaptureOnMessage: true,
  maxMemoryPerSession: 5,
  maxPromptChars: 360,
  recordSyncToHistory: true,
};

// 1. onMessage 实时跨端自动捕获：微信 -> QQ
assert.deepEqual(
  await plugin.hooks.onMessage({
    sessionKey: 'wechat:group:2001',
    senderName: '老王vx',
    text: '我刚买完菜马上回家',
    config,
  }),
  {},
);

// QQ -> 微信
assert.deepEqual(
  await plugin.hooks.onMessage({
    sessionKey: 'qq:group:1001',
    senderName: '明哥',
    text: '今晚群里一起打副本',
    config,
  }),
  {},
);

// 宿主原生 Discord 会话键 -> QQ
assert.deepEqual(
  await plugin.hooks.onMessage({
    sessionKey: 'ext:bot~discord:1:group:999888',
    senderName: 'AliceDC',
    text: 'Discord 这边语音已开',
    config,
  }),
  {},
);

// 宿主原生 Telegram 负数群会话键 -> QQ
assert.deepEqual(
  await plugin.hooks.onMessage({
    sessionKey: 'ext:bot~telegram:2:group:-100123456',
    senderName: 'BobTG',
    text: 'Telegram 频道文档更新了',
    config,
  }),
  {},
);

// 抖音透传兼容 -> QQ
assert.deepEqual(
  await plugin.hooks.onMessage({
    sessionKey: 'douyin:group:深夜茶话会',
    senderName: '橘猫控',
    text: '周末去吃火锅吗',
    config,
  }),
  {},
);

const qqMem = await plugin.commands['/xmem']({
  command: '/xmem',
  args: 'list',
  rawText: '/xmem list',
  sessionKey: 'qq:group:1001',
  config,
});
assert.match(qqMem.reply, /老王vx/);
assert.match(qqMem.reply, /AliceDC/);
assert.match(qqMem.reply, /BobTG/);
assert.match(qqMem.reply, /橘猫控/);
// 不应回写 QQ 自身发言
assert.doesNotMatch(qqMem.reply, /今晚群里一起打副本/);

const wxMem = await plugin.commands['/xmem']({
  command: '/xmem',
  args: 'list',
  rawText: '/xmem list',
  sessionKey: 'wechat:group:2001',
  config,
});
assert.match(wxMem.reply, /今晚群里一起打副本/);
// 不应回写微信自身发言
assert.doesNotMatch(wxMem.reply, /我刚买完菜马上回家/);

// 2. actions 批量导入（多平台混合行）
const batch = await plugin.actions.importMessages.run({
  config,
  payload: {
    targetSessionKey: 'tg:-100123456',
    sourcePlatform: 'douyin',
    sourceScope: '*',
    rawText: [
      'wx 2001 老王vx：微信测试1',
      'ds 999888 AliceDC：DS测试2',
      'ds 999888 AliceDC：DS测试2',
      '坏格式无冒号',
    ].join('\n'),
  },
});
assert.equal(batch.ok, true);
assert.equal(batch.imported, 2);
assert.equal(batch.duplicates, 1);
assert.equal(batch.skipped, 1);

const preview = await plugin.actions.previewPrompt.run({
  config,
  payload: { targetSessionKey: 'qq:group:1001', recentUserText: '微信和discord那边聊啥了' },
});
assert.equal(preview.ok, true);
assert.ok(preview.extraPrompt.length > 0 && preview.extraPrompt.length <= 360);

// 3. setupGuide 与沙箱面板安全检查
const guide = await plugin.setupGuide({ config });
assert.equal(guide.panelAction, 'renderPanel');

const panel = await plugin.actions.renderPanel.run({ config, payload: {} });
assert.equal(panel.ok, true);
assert.ok(panel.html.length < 512 * 1024);
assert.doesNotMatch(panel.html, /https?:\/\//i);
assert.match(panel.html, /hakimi-ext-action/);

// 4. 清理
await plugin.actions.clearSessionMemory.run({ config, payload: { targetSessionKey: 'qq:group:1001' } });
await plugin.actions.clearSessionMemory.run({ config, payload: { targetSessionKey: 'wechat:group:2001' } });
await plugin.actions.clearSessionMemory.run({ config, payload: { targetSessionKey: 'tg:-100123456' } });

console.log('examples.mjs 全平台 onMessage 自动捕获、隔离、导入与面板断言通过');
