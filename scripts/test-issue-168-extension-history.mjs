import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createExtensionManager } from '../src/extensions-loader.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';
import { compactModelMessage } from '../src/qq-model-view.js';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMinimalSnapshotRuntime(stByKey = new Map()) {
  let savedCount = 0;
  const getState = (key) => {
    if (!stByKey.has(key)) {
      stByKey.set(key, {
        recentMessages: [],
        unread: [],
        lastUnreadSeq: 0,
        lastReadThroughSeq: 0,
        modelSeenSeqs: new Set(),
      });
    }
    return stByKey.get(key);
  };
  const rt = createSnapshotAndNoticesRuntime({
    STATE_DIR: os.tmpdir(),
    SEND_TIMEOUT_MS: 5000,
    getCfg: () => ({
      ownerQQ: 10001,
      socialV2: {
        context: {
          recentLimit: 50,
          unreadLimit: 30,
          inlineWakeMessages: true,
          wakeMessageLimit: 12,
          wakeRecentLimit: 6,
          wakeMaxChars: 6000,
        },
      },
    }),
    getCurrentMode: () => 'reserved2',
    getSocialV2: () => ({ paused: false }),
    getSelfUserId: () => '99999',
    getSelfDisplayName: () => '猫猫',
    isGroupSessionKey: (k) => String(k).includes('group:'),
    getSocialV2State: getState,
    saveSocialV2State: () => { savedCount += 1; },
    isOwnerQqSessionKey: () => false,
    onOwnerPrivateIncomingV2: () => {},
    onOwnerPrivateSentV2: () => {},
    recordSmartChimeReply: () => {},
    redactKnownTokensOnly: (s) => String(s ?? '').replace(/secret-tok-\w+/g, '[REDACTED]'),
    sanitizeDisplayName: (s) => String(s ?? '').trim(),
    describeAge: () => '0s',
    compactModelMessage,
    v2ToolEnabled: () => true,
    suggestQuietMsV2: () => 5000,
    appendActivity: () => {},
    log: () => {},
  });
  return { rt, getState, getSavedCount: () => savedCount };
}

test('extensions-loader: onMessage & runCommand 仅在显式 recordToHistory=true 时收集历史记录（含沙箱模式与进程内模式）', async () => {
  for (const sandbox of [false, true]) {
    const dir = makeTempDir(`hakimi-168-ext-${sandbox ? 'sb' : 'inproc'}-`);
    const extDir = path.join(dir, 'extensions');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(extDir, { recursive: true });
    fs.writeFileSync(path.join(extDir, 'demo-history.mjs'), `
export default {
  id: 'demo-history',
  name: 'Demo History',
  version: '1.0.0',
  commands: {
    '/optin': async () => ({
      handled: true,
      reply: '今日运势 88 分（大吉）',
      recordToHistory: true,
      historySummary: '[人品] 88 分大吉\\n第二行',
    }),
    '/optout': async () => ({
      handled: true,
      reply: '菜单内容不入历史',
    }),
  },
  hooks: {
    onMessage: async ({ text }) => {
      if (text === '吃什么') {
        return {
          block: true,
          reply: '午餐推荐：黄焖鸡米饭',
          recordToHistory: true,
        };
      }
      if (text === '恶魔轮盘结算') {
        return {
          block: true,
          reply: '超长战报内容...',
          recordToHistory: true,
          historySummary: '[恶魔轮盘] 甲 击败 乙 赢得 10 分',
        };
      }
      if (text === '仅摘要') {
        return {
          block: true,
          recordToHistory: true,
          historySummary: '[画卡] 已发送战况图',
        };
      }
      if (text === '静默屏蔽') {
        return { block: true };
      }
      if (text === '字符串真值误传') {
        return { block: true, reply: '普通秒回', recordToHistory: 'true' };
      }
      return { block: false };
    },
  },
};
`, 'utf8');

    const mgr = createExtensionManager({ extensionsDir: extDir, stateDir, sandbox });
    try {
      await mgr.init();

      // 1. 显式 recordToHistory: true（无自定义摘要 -> 自动用 reply）
      const r1 = await mgr.runHook('onMessage', { sessionKey: 'qq:group:100', text: '吃什么' });
      assert.equal(r1.blocked, true);
      assert.equal(r1.replies.length, 1);
      assert.equal(r1.replies[0].recordToHistory, true);
      assert.deepEqual(r1.historyRecords, [
        { extensionId: 'demo-history', reply: '午餐推荐：黄焖鸡米饭' },
      ]);

      // 2. 显式 recordToHistory: true + 自定义 historySummary
      const r2 = await mgr.runHook('onMessage', { sessionKey: 'qq:group:100', text: '恶魔轮盘结算' });
      assert.equal(r2.blocked, true);
      assert.deepEqual(r2.historyRecords, [
        {
          extensionId: 'demo-history',
          reply: '超长战报内容...',
          historySummary: '[恶魔轮盘] 甲 击败 乙 赢得 10 分',
        },
      ]);

      // 3. 仅返回 historySummary（无文字 reply）也能记录
      const r3 = await mgr.runHook('onMessage', { sessionKey: 'qq:group:100', text: '仅摘要' });
      assert.equal(r3.blocked, true);
      assert.equal(r3.replies.length, 0);
      assert.deepEqual(r3.historyRecords, [
        { extensionId: 'demo-history', historySummary: '[画卡] 已发送战况图' },
      ]);

      // 4. 默认关闭：静默拦截和非布尔真值均不入历史
      const r4 = await mgr.runHook('onMessage', { sessionKey: 'qq:group:100', text: '静默屏蔽' });
      assert.equal(r4.blocked, true);
      assert.deepEqual(r4.historyRecords, []);

      const r5 = await mgr.runHook('onMessage', { sessionKey: 'qq:group:100', text: '字符串真值误传' });
      assert.equal(r5.blocked, true);
      assert.equal(r5.replies[0].recordToHistory, undefined);
      assert.deepEqual(r5.historyRecords, []);

      // 5. 斜杠命令对称支持
      const c1 = await mgr.runCommand('/optin', { sessionKey: 'qq:group:100' });
      assert.equal(c1.handled, true);
      assert.equal(c1.recordToHistory, true);
      assert.equal(c1.historySummary, '[人品] 88 分大吉 第二行');

      const c2 = await mgr.runCommand('/optout', { sessionKey: 'qq:group:100' });
      assert.equal(c2.handled, true);
      assert.equal(c2.recordToHistory, undefined);
      assert.equal(c2.historySummary, undefined);
    } finally {
      await mgr.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('recordExtensionHistoryV2 仅写已读 recentMessages（绝不进 unread），且在续聊快照与已读游标下保持完整可见', () => {
  const { rt, getState, getSavedCount } = createMinimalSnapshotRuntime();
  const key = 'qq:group:555001';
  const st = getState(key);

  // 模拟之前已有 1 条已读普通消息（seq=10）
  st.lastUnreadSeq = 10;
  st.lastReadThroughSeq = 10;
  st.recentMessages.push({
    seq: 10,
    sender: '小明',
    userId: '20001',
    text: '早安',
    plain: '早安',
    isSelf: false,
    time: Date.now() - 60_000,
  });

  // 扩展拦截写入已读历史（含脱敏 + 优先使用 historySummary）
  const wrote = rt.recordExtensionHistoryV2(key, {
    userMessage: {
      sender: '小红',
      userId: '20002',
      text: '中午吃什么',
      plain: '中午吃什么',
      messageId: 'm-eat-1',
    },
    replies: [
      {
        extensionId: 'what-to-eat',
        reply: '很长的默认回复 secret-tok-xyz',
        historySummary: '[吃什么] 午餐推荐：隆江猪脚饭 secret-tok-abc',
      },
    ],
  });

  assert.equal(wrote, 2);
  assert.equal(getSavedCount(), 1);
  assert.equal(st.unread.length, 0, '绝不写入 unread，保持 0-Token');
  assert.equal(st.lastUnreadSeq, 12);
  assert.equal(st.lastReadThroughSeq, 12);
  assert.equal(st.recentMessages.length, 3);
  assert.equal(st.recentMessages[1].sender, '小红');
  assert.equal(st.recentMessages[1].text, '中午吃什么');
  assert.equal(st.recentMessages[2].isSelf, true);
  assert.equal(st.recentMessages[2].text, '[吃什么] 午餐推荐：隆江猪脚饭 [REDACTED]');

  // 紧接着群友 @ 机器人追问（seq=13），模拟热续聊 minRecentAfterSeq=10
  const followUp = {
    seq: 13,
    sender: '小红',
    userId: '20002',
    text: '@猫猫 猪脚饭太腻了换一个',
    plain: '@猫猫 猪脚饭太腻了换一个',
    isSelf: false,
    time: Date.now(),
  };
  st.lastUnreadSeq = 13;
  st.recentMessages.push(followUp);
  st.unread.push(followUp);

  const snap = rt.buildWakeSnapshotV2(key, { minRecentAfterSeq: 10 });
  assert.equal(snap.unreadCount, 1);
  assert.equal(snap.messages.length, 1);
  assert.equal(snap.messages[0].seq, 13);
  assert.equal(snap.readThroughSeq, 13);
  assert.equal(snap.recent.length, 2, '热续聊快照应带上扩展写入的 2 条已读近期历史');
  assert.equal(snap.recent[0].text, '中午吃什么');
  assert.equal(snap.recent[1].text, '[吃什么] 午餐推荐：隆江猪脚饭 [REDACTED]');
});

test('createReadCursor 在已有旧未读 + 中间插入扩展已读历史 + 后续新未读时，readThroughSeq 不会卡死', () => {
  const { rt, getState } = createMinimalSnapshotRuntime();
  const key = 'qq:group:555002';
  const st = getState(key);

  // 先有一条旧未读 seq=1
  const u1 = { seq: 1, sender: 'A', userId: '1', text: 'hi', plain: 'hi', isSelf: false, time: Date.now() - 5000 };
  st.lastUnreadSeq = 1;
  st.recentMessages.push(u1);
  st.unread.push(u1);

  // 期间穿插扩展已读历史 seq=2, 3（不进 unread）
  rt.recordExtensionHistoryV2(key, {
    userMessage: { sender: 'B', userId: '2', text: '人品', plain: '人品' },
    replies: [{ extensionId: 'daily-luck', reply: '今日人品 9 分（极凶）' }],
  });
  assert.equal(st.unread.length, 1);
  assert.equal(st.lastReadThroughSeq, 0, '存在更早未读时不得提前推进 lastReadThroughSeq');

  // 又来一条新未读 seq=4
  const u4 = { seq: 4, sender: 'B', userId: '2', text: '@猫猫 我才 9 分好惨', plain: '@猫猫 我才 9 分好惨', isSelf: false, time: Date.now() };
  st.lastUnreadSeq = 4;
  st.recentMessages.push(u4);
  st.unread.push(u4);

  const snap = rt.buildWakeSnapshotV2(key);
  assert.deepEqual(snap.messages.map((m) => m.seq), [1, 4]);
  assert.equal(snap.readThroughSeq, 4, '中间的已读扩展历史不应阻塞 readThroughSeq 推进到 4');
  assert.equal(snap.recent.some((m) => m.text === '今日人品 9 分（极凶）'), true);

  const acked = rt.acknowledgeMessagesV2(st, snap.readThroughSeq);
  assert.equal(acked, 2);
  assert.equal(st.unread.length, 0);
  assert.equal(st.lastReadThroughSeq, 4);
});
