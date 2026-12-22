import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  authorizeGeneratedImageTask,
  clearGeneratedImageTasksForTest,
  recordGenerated,
  verifyGeneratedImageResend,
} from '../src/generated-preview.js';
import {
  buildSuspectedMemeTurnHint,
  detectSuspectedMeme,
} from '../src/meme-suspect.js';
import {
  evaluateScopedMcpAccess,
  resolveTurnReadOnlyPolicy,
  sniffWakePromptIntents,
} from '../src/v2-hybrid-speedup.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createSnapshotAndNoticesRuntime } from '../src/bridge/social-v2-snapshot-and-notices.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { createExtensionManager } from '../src/extensions-loader.js';
import { compactModelMessage } from '../src/qq-model-view.js';
import { isGroupSessionKey, parsePlatformKey } from '../src/platform-key.js';

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x50,
  0x0f, 0x00, 0x04, 0x85, 0x01, 0x80, 0x84, 0xa9,
  0x8c, 0x21, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePng(filePath, mtimeMs) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, TINY_PNG);
  if (Number.isFinite(mtimeMs)) {
    const sec = mtimeMs / 1000;
    fs.utimesSync(filePath, sec, sec);
  }
  return fs.realpathSync(filePath);
}

test('Issue #165: same-group multi-user image tasks and artifacts stay strictly isolated across cat-workspace and shared brain conv dir', () => {
  clearGeneratedImageTasksForTest();
  const tmpRoot = makeTempDir('hakimi-165-multi-');
  const brainRoot = path.join(tmpRoot, '.gemini', 'antigravity', 'brain');
  const convId = 'shared-group-conv-1';
  const baseNow = Date.now();
  const key = 'qq:group:900100';

  try {
    const wsA = writePng(path.join(tmpRoot, 'cat-workspace', 'user_a_panel.png'), baseNow);
    const wsB = writePng(path.join(tmpRoot, 'cat-workspace', 'user_b_panel.png'), baseNow + 100);
    const brainA = writePng(path.join(brainRoot, convId, 'brain_a.png'), baseNow + 200);
    const brainB = writePng(path.join(brainRoot, convId, 'brain_b.png'), baseNow + 300);
    const brainUnrecorded = writePng(path.join(brainRoot, convId, 'brain_unrecorded.png'), baseNow + 400);

    // 1) cat-workspace isolation with explicit taskId + requesterUserIds
    const taskA = authorizeGeneratedImageTask({
      key,
      requesterUserIds: ['10001'],
      conversationId: convId,
      now: baseNow,
    });
    const taskB = authorizeGeneratedImageTask({
      key,
      requesterUserIds: ['10002'],
      conversationId: convId,
      now: baseNow + 50,
    });
    assert.ok(taskA?.id && taskB?.id && taskA.id !== taskB.id, 'each authorized image task must have a unique taskId');

    recordGenerated(tmpRoot, key, `saved ${wsA}`, baseNow + 100, {
      taskId: taskA.id,
      requesterUserIds: ['10001'],
    });
    recordGenerated(tmpRoot, key, `saved ${wsB}`, baseNow + 150, {
      taskId: taskB.id,
      requesterUserIds: ['10002'],
    });

    assert.equal(verifyGeneratedImageResend({ file: wsA, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 200 }).allowed, true);
    assert.equal(verifyGeneratedImageResend({ file: wsB, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 200 }).allowed, true);

    const aResendB = verifyGeneratedImageResend({ file: wsB, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 200 });
    assert.equal(aResendB.allowed, false);
    assert.equal(aResendB.code, 'resend_unbound_artifact');

    const bResendA = verifyGeneratedImageResend({ file: wsA, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 200 });
    assert.equal(bResendA.allowed, false);
    assert.equal(bResendA.code, 'resend_unbound_artifact');

    // 2) Shared brain/<convId> directory isolation: receipt mismatch must NOT fall through to directory+mtime fallback
    recordGenerated(tmpRoot, key, `saved ${brainA}`, baseNow + 220, {
      taskId: taskA.id,
      requesterUserIds: ['10001'],
    });
    recordGenerated(tmpRoot, key, `saved ${brainB}`, baseNow + 320, {
      taskId: taskB.id,
      requesterUserIds: ['10002'],
    });

    assert.equal(verifyGeneratedImageResend({ file: brainA, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 }).allowed, true);
    assert.equal(verifyGeneratedImageResend({ file: brainB, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 }).allowed, true);

    const aResendBrainB = verifyGeneratedImageResend({ file: brainB, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 });
    assert.equal(aResendBrainB.allowed, false);
    assert.equal(aResendBrainB.code, 'resend_unbound_artifact');

    const bResendBrainA = verifyGeneratedImageResend({ file: brainA, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 });
    assert.equal(bResendBrainA.allowed, false);
    assert.equal(bResendBrainA.code, 'resend_unbound_artifact');

    // 3) Competing active tasks from different requesters must disable loose brain/<convId> mtime fallback for unrecorded files
    const aResendUnrecorded = verifyGeneratedImageResend({ file: brainUnrecorded, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 });
    assert.equal(aResendUnrecorded.allowed, false);
    assert.equal(aResendUnrecorded.code, 'resend_unbound_artifact');

    // 4) Owner override still works across tasks
    assert.equal(verifyGeneratedImageResend({ file: brainB, key, requesterUserIds: ['99999'], isOwner: true, brainRoots: [brainRoot], conversationId: convId, now: baseNow + 500 }).allowed, true);

    // 5) Legacy recordGenerated without meta binds ONLY to the single latest active task (never broadcasts to older task)
    const wsLegacy = writePng(path.join(tmpRoot, 'cat-workspace', 'legacy_latest.png'), baseNow + 550);
    recordGenerated(tmpRoot, key, `saved ${wsLegacy}`, baseNow + 560);
    assert.equal(verifyGeneratedImageResend({ file: wsLegacy, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 600 }).allowed, true);
    const aResendLegacy = verifyGeneratedImageResend({ file: wsLegacy, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 600 });
    assert.equal(aResendLegacy.allowed, false);
    assert.equal(aResendLegacy.code, 'resend_unbound_artifact');

    // 6) recordGenerated with requesterUserIds (no taskId) binds to matching requester's task, not newer unrelated task
    const wsForA = writePng(path.join(tmpRoot, 'cat-workspace', 'match_by_uid_a.png'), baseNow + 610);
    recordGenerated(tmpRoot, key, `saved ${wsForA}`, baseNow + 620, { requesterUserIds: ['10001'] });
    assert.equal(verifyGeneratedImageResend({ file: wsForA, key, requesterUserIds: ['10001'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 650 }).allowed, true);
    assert.equal(verifyGeneratedImageResend({ file: wsForA, key, requesterUserIds: ['10002'], brainRoots: [brainRoot], conversationId: convId, now: baseNow + 650 }).allowed, false);
  } finally {
    clearGeneratedImageTasksForTest();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Issue #204: system notices (poke/join/tabletop) never trigger meme-suspect, and localAlreadyMatched/hasLocalHit both work', () => {
  // 1) Single & repeated poke with alphanumeric nickname and preceding short chat sentence
  const repeatedPoke = detectSuspectedMeme({
    unreadMessages: [
      { seq: 1, sender: '路人甲', plain: '今晚吃火锅', text: '今晚吃火锅', isSelf: false },
      { seq: 2, sender: 'ksk99', kind: 'poke', plain: '[拍一拍] ksk99 戳了戳 你', text: '[拍一拍] ksk99 戳了戳 你', isSelf: false },
      { seq: 3, sender: 'ksk99', kind: 'poke', plain: '[拍一拍] ksk99 戳了戳 你', text: '[拍一拍] ksk99 戳了戳 你', isSelf: false },
    ],
    wakeReason: 'poke',
    directedWake: true, // even if caller passes directedWake=true, poke wakeReason must suppress short_drop
  });
  assert.equal(repeatedPoke.suspected, false);

  // 2) Group join & tabletop system directives (sender: '系统', no kind field)
  const joinAndTabletop = detectSuspectedMeme({
    unreadMessages: [
      { seq: 10, sender: '系统', plain: '[新人入群] Alice123 (10001) 刚刚加入了群聊', text: '[新人入群] Alice123 (10001) 刚刚加入了群聊', isSelf: false },
      { seq: 11, sender: '系统', plain: '[海龟汤汤主指令] 开局提示测试', text: '[海龟汤汤主指令] 开局提示测试', isSelf: false },
    ],
    wakeReason: 'group_increase',
    directedWake: false,
  });
  assert.equal(joinAndTabletop.suspected, false);

  // 3) Real memes are still detected
  const realMeme = detectSuspectedMeme({
    unreadMessages: [{ seq: 20, sender: '群友', plain: '康神开播了', text: '康神开播了', isSelf: false }],
    wakeReason: 'atMention',
    directedWake: true,
  });
  assert.equal(realMeme.suspected, true);
  assert.equal(realMeme.candidate, '康神开播了');

  const abbrevMeme = detectSuspectedMeme({
    unreadMessages: [{ seq: 21, sender: '群友', plain: 'kskbl', text: 'kskbl', isSelf: false }],
    wakeReason: 'atMention',
    directedWake: true,
  });
  assert.equal(abbrevMeme.suspected, true);

  // 4) buildSuspectedMemeTurnHint accepts both hasLocalHit and localAlreadyMatched
  const hintCanonical = buildSuspectedMemeTurnHint(realMeme, { hasLocalHit: true, hasNativeSearchWeb: true });
  const hintLegacy = buildSuspectedMemeTurnHint(realMeme, { localAlreadyMatched: true, hasNativeSearchWeb: true });
  const hintMiss = buildSuspectedMemeTurnHint(realMeme, { hasLocalHit: false, hasNativeSearchWeb: true });
  assert.match(hintCanonical, /^【接梗提示】/);
  assert.match(hintLegacy, /^【接梗提示】/);
  assert.match(hintMiss, /^【疑似梗先查后接】/);
});

test('Issue #207: VOICE_INTENT_RE covers common spoken voice requests without unlocking on casual mentions', () => {
  const positives = [
    '发句语音听听',
    '发一句语音',
    '发一条语音',
    '发段语音',
    '来段语音',
    '录条语音',
    '用语音说',
    '用语音回我',
    '语音说一下',
    '语音回复',
    '念给我听',
    '念出来',
    '读出来',
    '读给我听',
    '朗读一下',
    '听听你的声音',
    '听你说话',
    '说一句话',
    '讲一句',
    '开口说',
  ];
  for (const text of positives) {
    const intentSniff = sniffWakePromptIntents({ unreadMessages: [{ text, isSelf: false }], wakeReason: 'atMention' });
    assert.equal(intentSniff.needsVoice, true, `expected needsVoice=true for "${text}"`);
    const turnPolicy = resolveTurnReadOnlyPolicy({ isGroup: true, intentSniff });
    const access = evaluateScopedMcpAccess({
      boundKey: 'qq:group:12345',
      requestedKey: 'qq:group:12345',
      toolName: 'qq_speak',
      scopedReadOnlyMcp: 'auto',
      turnPolicy,
    });
    assert.equal(access.allowed, true, `expected qq_speak allowed for "${text}"`);
  }

  const negatives = [
    '刚才那条语音听不清',
    '那条语音消息太长了',
    '读一下这个文档',
    '今天天气不错',
  ];
  for (const text of negatives) {
    const intentSniff = sniffWakePromptIntents({ unreadMessages: [{ text, isSelf: false }], wakeReason: 'atMention' });
    assert.equal(intentSniff.needsVoice, false, `expected needsVoice=false for "${text}"`);
    const turnPolicy = resolveTurnReadOnlyPolicy({ isGroup: true, intentSniff });
    const access = evaluateScopedMcpAccess({
      boundKey: 'qq:group:12345',
      requestedKey: 'qq:group:12345',
      toolName: 'qq_speak',
      scopedReadOnlyMcp: 'auto',
      turnPolicy,
    });
    assert.equal(access.allowed, false, `expected qq_speak locked for "${text}"`);
    assert.equal(access.code, 'scoped_mcp_intent_locked');
  }
});

test('Issue #205: recordExtensionHistoryV2 writes SQLite raw_events (respecting config/owner guard) and handler logs appendActivity', async () => {
  const tmpDir = makeTempDir('hakimi-205-sqlite-');
  const dbDir = path.join(tmpDir, 'state');
  const extDir = path.join(tmpDir, 'extensions');
  fs.mkdirSync(dbDir, { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });

  const sqliteMemory = createSqliteMemoryEngine({ stateDir: dbDir, log: () => {} });
  try {
    const conversations = new Map();
    const getState = (key) => {
      if (!conversations.has(key)) {
        conversations.set(key, {
          recentMessages: [],
          unread: [],
          modelSeenSeqs: [],
          lastUnreadSeq: 0,
          lastReadThroughSeq: 0,
        });
      }
      return conversations.get(key);
    };
    const cfgRef = {
      ownerQQ: '99999',
      socialV2: { context: { recentLimit: 100 }, memoryV2: { enabled: true } },
    };
    let isOwnerTarget = false;

    const rt = createSnapshotAndNoticesRuntime({
      getCfg: () => cfgRef,
      getCurrentMode: () => 'reserved2',
      getSocialV2: () => ({ conversations }),
      getSelfUserId: () => '88888',
      getSelfDisplayName: () => '哈基米',
      sqliteMemory,
      parsePlatformKey,
      isGroupSessionKey,
      getSocialV2State: getState,
      saveSocialV2State: () => {},
      isOwnerQqSessionKey: () => false,
      onOwnerPrivateIncomingV2: () => {},
      onOwnerPrivateSentV2: () => {},
      recordSmartChimeReply: () => {},
      redactKnownTokensOnly: (s) => String(s ?? ''),
      sanitizeDisplayName: (s) => String(s ?? '').trim(),
      describeAge: () => '0s',
      compactModelMessage,
      v2ToolEnabled: () => true,
      suggestQuietMsV2: () => 5000,
      ownerContext: {
        isTargetKey: () => isOwnerTarget,
        getActiveScopeId: () => '',
      },
      appendActivity: () => {},
      log: () => {},
    });

    const key = 'qq:group:777001';
    rt.recordExtensionHistoryV2(key, {
      userMessage: { sender: '小明', userId: '20001', text: '查询天气北京', plain: '查询天气北京', messageId: 'm1' },
      replies: [{ extensionId: 'weather', reply: '北京晴转多云 22℃', historySummary: '[天气] 北京晴转多云 22℃' }],
    });

    const userHits = sqliteMemory.searchHistory({ scope: key, query: '查询天气北京', limit: 10 });
    const botHits = sqliteMemory.searchHistory({ scope: key, query: '晴转多云', limit: 10 });
    const userItem = userHits.items.find((it) => it.text === '查询天气北京');
    assert.ok(userItem, 'user message should be persisted to raw_events');
    assert.equal(userItem.isSelf, false);
    assert.equal(botHits.items.length, 1, 'extension reply summary should be persisted to raw_events');
    assert.equal(botHits.items[0].text, '[天气] 北京晴转多云 22℃');
    assert.equal(botHits.items[0].isSelf, true);

    // memoryV2.enabled === false -> skip SQLite
    cfgRef.socialV2.memoryV2.enabled = false;
    rt.recordExtensionHistoryV2(key, {
      userMessage: { sender: '小明', userId: '20001', text: '禁用记忆关键词', plain: '禁用记忆关键词', messageId: 'm2' },
      replies: [{ extensionId: 'weather', reply: '禁用记忆回复摘要', historySummary: '禁用记忆回复摘要' }],
    });
    assert.equal(sqliteMemory.searchHistory({ scope: key, query: '禁用记忆关键词', limit: 10 }).items.length, 0);
    assert.equal(sqliteMemory.searchHistory({ scope: key, query: '禁用记忆回复摘要', limit: 10 }).items.length, 0);

    // ownerContext.isTargetKey === true -> skip SQLite
    cfgRef.socialV2.memoryV2.enabled = true;
    isOwnerTarget = true;
    rt.recordExtensionHistoryV2(key, {
      userMessage: { sender: '主人', userId: '99999', text: '主人隔离关键词', plain: '主人隔离关键词', messageId: 'm3' },
      replies: [{ extensionId: 'weather', reply: '主人隔离回复', historySummary: '主人隔离回复' }],
    });
    assert.equal(sqliteMemory.searchHistory({ scope: key, query: '主人隔离关键词', limit: 10 }).items.length, 0);

    // Verify incoming-command-and-chat-handler logs appendActivity & doesn't double-write userMessage on non-blocking onMessage
    isOwnerTarget = false;
    fs.writeFileSync(path.join(extDir, 'act-ext.mjs'), `
export default {
  id: 'act-ext',
  name: 'Activity Ext',
  version: '1.0.0',
  commands: {
    '/rolltest': () => ({ handled: true, reply: '掷出 6 点', recordToHistory: true, historySummary: '[骰子] 6点' }),
  },
  hooks: {
    onMessage({ text }) {
      if (text === '阻断测试') {
        return { block: true, reply: '已由扩展答复', recordToHistory: true, historySummary: '[拦截] 已答复' };
      }
      if (text === '旁路提示') {
        return { block: false, reply: '旁路补充一句', recordToHistory: true, historySummary: '[旁路] 补充一句' };
      }
    },
  },
};
`, 'utf8');

    const mgr = createExtensionManager({ extensionsDir: extDir, stateDir: dbDir, sandbox: true });
    await mgr.init();
    try {
      const activities = [];
      const historyCalls = [];
      const st = getState('qq:group:777002');
      const testCfg = { ownerQQ: '99999', socialV2: { context: { recentLimit: 50 }, memoryV2: { enabled: true } } };
      const handler = createIncomingCommandAndChatHandler({
        MAX_MEDIA_COUNT: 4,
        MAX_MEDIA_STORE_PER_KEY: 50,
        getCfg: () => testCfg,
        getState: () => ({ sessions: {}, sessionPolicies: {} }),
        getApi: () => ({}),
        getBot: () => null,
        getWechatBot: () => null,
        getCurrentMode: () => 'reserved2',
        getSocial: () => ({}),
        getSocialV2: () => ({ paused: false, conversations }),
        getSocialV2State: () => st,
        saveSocialV2State: () => {},
        getSelfUserId: () => '88888',
        getSelfDisplayName: () => '哈基米',
        wechatHealth: {},
        sessionTransportMap: new Map(),
        qqEntityIds: { groups: new Set(), friends: new Set() },
        wechatEntityIds: { groups: new Set(), friends: new Set() },
        messageMediaStore: new Map(),
        seenForwardIds: new Map(),
        pending: new Map(),
        factCheckAutoCooldown: new Map(),
        pendingFactCheckPrevCooldown: new Map(),
        pendingFactCheckByKey: new Map(),
        pendingIdiomByKey: new Map(),
        pendingWakeKeys: new Set(),
        repeatChain: { observe: () => ({ shouldRepeat: false }) },
        convKey: (kind, id) => `qq:${kind}:${id}`,
        matchesPlatformScopedList: () => true,
        modeAllowed: () => true,
        allowed: () => true,
        ignoredSender: () => false,
        isOwnerUser: (uid) => String(uid) === '99999',
        isSessionAllowedInCurrentMode: () => true,
        resolveGroupMemberName: async (_gid, qq) => String(qq),
        resolveReplyInfo: async () => null,
        extractMediaFromSegments: () => [],
        readRoleState: () => ({}),
        sendToQQ: async () => true,
        lastSendSucceeded: () => true,
        recordSentMessagesV2: () => {},
        recordExtensionHistoryV2: (k, payload) => {
          historyCalls.push({ key: k, payload });
          rt.recordExtensionHistoryV2(k, payload);
        },
        appendSocialV2Message: () => {},
        feedSlangWindow: () => {},
        readThroughSeqV2: () => 0,
        acknowledgeMessagesV2: () => 0,
        resolveSessionWakeOverrideV2: () => null,
        isGroupMutedNow: () => false,
        hasAtAllWithoutExplicitSelf: () => false,
        isDirectedWakeReason: () => false,
        extendPendingMessageMergeV2: () => false,
        evaluateWakeTriggerV2: () => null,
        scheduleWakeV2: () => {},
        sanitizeDisplayName: (s) => String(s || '').trim(),
        sanitizeUntrustedText: (s) => String(s || ''),
        extensionManager: mgr,
        sqliteMemory,
        appendActivity: (msg) => activities.push(msg),
        log: () => {},
      });

      const makeEvent = (id, text) => ({
        post_type: 'message',
        message_type: 'group',
        group_id: 777002,
        user_id: 30001,
        self_id: 88888,
        message_id: id,
        raw_message: text,
        message: [{ type: 'text', data: { text } }],
        sender: { card: '阿喵', nickname: '阿喵' },
      });

      await handler.handleIncoming('group', '777002', makeEvent(1, '/rolltest'), testCfg);
      assert.ok(activities.some((a) => a.includes('[ext:act-ext]') && a.includes('/rolltest') && a.includes('[骰子] 6点')));

      await handler.handleIncoming('group', '777002', makeEvent(2, '阻断测试'), testCfg);
      assert.ok(activities.some((a) => a.includes('[ext:act-ext]') && a.includes('阻断测试') && a.includes('[拦截] 已答复')));

      await handler.handleIncoming('group', '777002', makeEvent(3, '旁路提示'), testCfg);
      assert.ok(activities.some((a) => a.includes('[ext:act-ext]') && a.includes('旁路提示') && a.includes('[旁路] 补充一句')));
      assert.equal(historyCalls[2].payload.userMessage, null, 'non-blocking onMessage must not duplicate userMessage in extension history');
    } finally {
      await mgr.close();
    }
  } finally {
    sqliteMemory.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
