import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_BILI_CONFIG, normalizeBiliConfig } from '../src/bili-client.js';
import {
  buildBiliDigestForwardNodes,
  createMediaAndVoiceActions,
} from '../src/bridge/v2-media-and-voice-actions.js';
import { handleSendBiliDigestForwardRoute } from '../src/routes/social-v2-wechat-file.js';
import { extractVideoFromSocialUrl, validatePublicTargetUrl } from '../src/social-video-extractor.js';
import {
  evaluateScopedMcpAccess,
  hasExplicitBiliDigestIntent,
  hasExplicitBiliWatchIntent,
  resolveTurnReadOnlyPolicy,
  sniffWakePromptIntents,
} from '../src/v2-hybrid-speedup.js';
import { classifyExternalSessionRequest } from '../src/bridge/external-session-authorization.js';
import {
  buildDefaultExternalChatToolset,
  sniffExternalToolIntents,
} from '../src/external-chat-tools.js';
import { createConsoleAdminRoutes } from '../src/routes/console-admin.js';

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function buildFakeMp4Buffer(label = 'bili-digest-video') {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x69, 0x73, 0x6f, 0x32,
  ]);
  return Buffer.concat([header, Buffer.from(label.repeat(24), 'utf8')]);
}

function makeMediaActionsFixture(stateDir, botCallImpl) {
  const remembered = [];
  const actions = createMediaAndVoiceActions({
    ROOT: stateDir,
    CODE_ROOT: stateDir,
    STATE_DIR: stateDir,
    MAX_MEDIA_BYTES: 10 * 1024 * 1024,
    MAX_MEDIA_PIXELS: 40_000_000,
    MEDIA_FETCH_ALLOW_PORTS: new Set([80, 443]),
    cfg: { sendDelayMs: 0, socialV2: { tools: {} } },
    api: null,
    isAgyBackend: false,
    sqliteMemory: null,
    botPermissions: null,
    refImageStore: null,
    markReadCalledKeys: new Set(),
    sendToolSucceededSessions: new Set(),
    slangResearchingIds: new Set(),
    activeSendChainStore: { getStore: () => undefined },
    getBot: () => ({ call: botCallImpl }),
    getBotForKey: () => ({ call: botCallImpl }),
    getState: () => ({ sessions: {} }),
    getDshReady: () => true,
    getStickerEntries: () => [],
    setStickerEntries: () => {},
    getSlangEntries: () => [],
    getSelfDisplayName: () => '哈基米',
    getSelfUserId: () => '123456789',
    getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: {} }),
    saveSocialV2State: () => {},
    isOwnerQqSessionKey: () => false,
    onOwnerPrivateSentV2: () => {},
    onOwnerRawSleepTagV2: () => {},
    voiceCfg: () => ({}),
    resolveVoicePathForV2: () => '',
    voiceBudgetCheck: () => {},
    voiceBudgetCommit: () => {},
    sendVoiceV2: async () => ({}),
    redactKnownTokensOnly: (s) => String(s ?? ''),
    shouldAuditKey: () => true,
    hasKnownTokenFragment: () => false,
    isSleepingConfigV2: () => false,
    preSleepWaitBlockedV2: () => false,
    acknowledgeMessagesV2: () => 0,
    ensureWakeableV2: () => {},
    cancelReplyCheckV2: () => {},
    sendMessagesV2: async () => ({}),
    recordSentMessagesV2: () => {},
    captureSendGuard: () => () => {},
    v2ToolEnabled: () => true,
    getStickerImageData: async () => null,
    readStickerImageBuffer: async () => null,
    saveStickerStoreSafe: () => {},
    sendChainKey: (k) => String(k),
    sendChainFor: () => Promise.resolve(),
    rememberSendChain: () => {},
    resolveSessionRole: () => '',
    canonicalV2Key: (k) => String(k),
    ensureSlangLearnerSession: async () => {},
    waitLearnerTurn: async () => {},
    saveSlangStore: () => {},
    invalidateSlangLearnerSession: () => {},
    ownerContext: null,
    randInt: (a) => a,
    appendActivity: (x) => remembered.push(x),
    log: () => {},
  });
  return { actions, remembered };
}

test('normalizeBiliConfig handles digestForwardEnabled, digestForwardIncludeVideo, and digestForwardMaxVideoSec defaults and overrides', () => {
  assert.equal(DEFAULT_BILI_CONFIG.digestForwardEnabled, false);
  assert.equal(DEFAULT_BILI_CONFIG.digestForwardIncludeVideo, true);
  assert.equal(DEFAULT_BILI_CONFIG.digestForwardMaxVideoSec, 300);

  const def = normalizeBiliConfig({});
  assert.equal(def.digestForwardEnabled, false);
  assert.equal(def.digestForwardIncludeVideo, true);
  assert.equal(def.digestForwardMaxVideoSec, 300);

  const custom = normalizeBiliConfig({ digestForwardEnabled: true, digestForwardIncludeVideo: false, digestForwardMaxVideoSec: 0 });
  assert.equal(custom.digestForwardEnabled, true);
  assert.equal(custom.digestForwardIncludeVideo, false);
  assert.equal(custom.digestForwardMaxVideoSec, 0);

  const custom180 = normalizeBiliConfig({ digestForwardMaxVideoSec: 180 });
  assert.equal(custom180.digestForwardMaxVideoSec, 180);

  const capped = normalizeBiliConfig({ digestForwardMaxVideoSec: 9999 });
  assert.equal(capped.digestForwardMaxVideoSec, 1800);
});

test('hasExplicitBiliWatchIntent & hasExplicitBiliDigestIntent recognize 省流 / 课代表 on QQ Bilibili card', () => {
  const cardMsg = {
    isSelf: false,
    plain: '[分享卡片 | 来源: 哔哩哔哩 | 标题: 测试视频 | 链接: https://www.bilibili.com/video/BV1xx411c7mD]',
  };
  const digestMsg = { isSelf: false, plain: '[@哈基米] 帮我省流一下' };
  const leaderMsg = { isSelf: false, plain: '猫猫 课代表总结一下这个视频' };
  const casualMsg = { isSelf: false, plain: '哈哈这个太好笑了' };

  assert.equal(hasExplicitBiliWatchIntent({
    unreadMessages: [cardMsg, digestMsg],
    selfNames: ['哈基米'],
  }), true);
  assert.equal(hasExplicitBiliDigestIntent({
    unreadMessages: [cardMsg, digestMsg],
    selfNames: ['哈基米'],
  }), true);
  assert.equal(hasExplicitBiliDigestIntent({
    unreadMessages: [cardMsg, leaderMsg],
    selfNames: ['哈基米'],
  }), true);

  // 未 @ 或提及猫猫时不得误触发
  assert.equal(hasExplicitBiliWatchIntent({
    unreadMessages: [cardMsg, { isSelf: false, plain: '有人省流一下吗' }],
    selfNames: ['哈基米'],
  }), false);
  assert.equal(hasExplicitBiliDigestIntent({
    unreadMessages: [cardMsg, { isSelf: false, plain: '有人省流一下吗' }],
    selfNames: ['哈基米'],
  }), false);

  // 普通随口闲聊无省流意图
  assert.equal(hasExplicitBiliDigestIntent({
    unreadMessages: [cardMsg, casualMsg],
    selfNames: ['哈基米'],
  }), false);
});

test('resolveTurnReadOnlyPolicy & evaluateScopedMcpAccess gate qq_send_bili_digest_forward by biliDigest intent', () => {
  const lockedPolicy = resolveTurnReadOnlyPolicy({
    isGroup: true,
    isOwnerSession: false,
    fastPathEnabled: true,
    intentSniff: { needsBili: false, needsBiliDigest: false },
  });
  const denied = evaluateScopedMcpAccess({
    boundKey: 'qq:group:900001',
    requestedKey: 'qq:group:900001',
    toolName: 'qq_send_bili_digest_forward',
    turnPolicy: lockedPolicy,
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.status, 403);

  // Plain Bilibili link / watch intent grants bili read, NOT qq_send_bili_digest_forward
  const readOnlyBiliPolicy = resolveTurnReadOnlyPolicy({
    isGroup: true,
    isOwnerSession: false,
    fastPathEnabled: true,
    intentSniff: { needsBili: true, needsBiliDigest: false },
  });
  const deniedOnPlainBili = evaluateScopedMcpAccess({
    boundKey: 'qq:group:900001',
    requestedKey: 'qq:group:900001',
    toolName: 'qq_send_bili_digest_forward',
    turnPolicy: readOnlyBiliPolicy,
  });
  assert.equal(deniedOnPlainBili.allowed, false);
  assert.equal(deniedOnPlainBili.status, 403);

  const sniffPlain = sniffWakePromptIntents({
    unreadMessages: [{ isSelf: false, plain: 'https://www.bilibili.com/video/BV1xx411c7mD' }],
    selfNames: ['哈基米'],
  });
  assert.equal(sniffPlain.needsBili, true);
  assert.equal(sniffPlain.needsBiliDigest, false);

  const digestPolicy = resolveTurnReadOnlyPolicy({
    isGroup: true,
    isOwnerSession: false,
    fastPathEnabled: true,
    intentSniff: { needsBili: true, needsBiliDigest: true },
  });
  const allowed = evaluateScopedMcpAccess({
    boundKey: 'qq:group:900001',
    requestedKey: 'qq:group:900001',
    toolName: '/api/socialV2/send-bili-digest-forward',
    turnPolicy: digestPolicy,
  });
  assert.equal(allowed.allowed, true);
});

test('buildBiliDigestForwardNodes splits long summaries and includes optional video node', () => {
  const longSummary = '第一段内容。'.repeat(200);
  const nodes = buildBiliDigestForwardNodes({
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    title: '超长测试视频',
    author: '测试UP',
    durationText: '05:20',
    summary: longSummary,
    selfUserId: '10086',
    selfNickname: '猫猫',
    videoFileArg: 'base64://AAAA',
  });
  assert.ok(nodes.length >= 4);
  assert.match(nodes[0].data.content[0].data.text, /超长测试视频（05:20）/);
  assert.match(nodes[0].data.content[0].data.text, /UP主：测试UP/);
  assert.match(nodes[0].data.content[0].data.text, /BV1xx411c7mD/);
  assert.match(nodes[1].data.content[0].data.text, /📝 省流总结/);
  const lastNode = nodes[nodes.length - 1];
  assert.equal(lastNode.data.content[0].type, 'video');
  assert.equal(lastNode.data.content[0].data.file, 'base64://AAAA');
});

test('sendBiliDigestForwardV2 sends embedded video, rejects traversal, falls back, and supports text-only', async () => {
  const tmpDir = makeTempDir('bili-digest-send-');
  try {
    const cacheDir = path.join(tmpDir, 'media-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachedMp4 = path.join(cacheDir, 'bili_0123456789abcdef.mp4');
    fs.writeFileSync(cachedMp4, buildFakeMp4Buffer('bili-native'));
    const outsideMp4 = path.join(tmpDir, 'outside.mp4');
    fs.writeFileSync(outsideMp4, buildFakeMp4Buffer('outside'));

    // 1. Direct embedded forward with video
    const calls1 = [];
    const { actions: a1 } = makeMediaActionsFixture(tmpDir, async (action, params) => {
      calls1.push({ action, params });
      return { message_id: 101 };
    });
    const r1 = await a1.sendBiliDigestForwardV2('qq:group:888001', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '测试视频',
      summary: '一句话省流：很可爱。',
      videoFilePath: cachedMp4,
      includeVideo: true,
    });
    assert.equal(r1.mode, 'forward_with_video');
    assert.equal(r1.videoIncluded, true);
    assert.equal(r1.videoEmbeddedInForward, true);
    assert.equal(calls1.length, 1);
    assert.equal(calls1[0].action, 'send_group_forward_msg');
    assert.equal(calls1[0].params.messages.at(-1).data.content[0].type, 'video');

    // 2. Reject path traversal outside media-cache
    await assert.rejects(
      () => a1.sendBiliDigestForwardV2('qq:group:888001', {
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        summary: '测试越界',
        videoFilePath: outsideMp4,
        includeVideo: true,
      }),
      /受控缓存目录/,
    );

    // 3. Fallback to forward_plus_video when embedded video forward fails
    const calls3 = [];
    const { actions: a3 } = makeMediaActionsFixture(tmpDir, async (action, params) => {
      calls3.push({ action, params });
      if (action === 'send_group_forward_msg' && params.messages.some((n) => n.data.content[0].type === 'video')) {
        throw new Error('unsupported video segment in forward');
      }
      return { message_id: action === 'send_group_forward_msg' ? 201 : 202 };
    });
    const r3 = await a3.sendBiliDigestForwardV2('qq:group:888001', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '降级测试',
      summary: '一句话省流：降级发送。',
      videoFilePath: cachedMp4,
      includeVideo: true,
    });
    assert.equal(r3.mode, 'forward_plus_video');
    assert.equal(r3.videoIncluded, true);
    assert.equal(r3.videoEmbeddedInForward, false);
    assert.equal(r3.messageId, 201);
    assert.equal(r3.videoMessageId, 202);
    assert.ok(calls3.some((c) => c.action === 'send_group_msg' && c.params.message[0].type === 'video'));

    // 4. Text-only forward when includeVideo is false
    const calls4 = [];
    const { actions: a4 } = makeMediaActionsFixture(tmpDir, async (action, params) => {
      calls4.push({ action, params });
      return { message_id: 301 };
    });
    const r4 = await a4.sendBiliDigestForwardV2('qq:group:888001', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: '纯文字',
      summary: '只有省流文字和链接。',
      videoFilePath: cachedMp4,
      includeVideo: false,
    });
    assert.equal(r4.mode, 'forward_text_only');
    assert.equal(r4.videoIncluded, false);
    assert.equal(r4.videoEmbeddedInForward, false);
    assert.equal(calls4[0].params.messages.some((n) => n.data.content[0].type === 'video'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('handleSendBiliDigestForwardRoute enforces switches, cache reuse, fallback on extract fail, permissions, and throughSeq', async () => {
  const tmpDir = makeTempDir('bili-digest-route-');
  try {
    const cacheDir = path.join(tmpDir, 'media-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachedMp4 = path.join(cacheDir, 'bili_abcdef0123456789.mp4');
    fs.writeFileSync(cachedMp4, buildFakeMp4Buffer('route-cache'));

    const runRoute = async (ctx, body, headers = { 'x-agent-token': 'tok-ok' }) => {
      let resp = null;
      const handled = await handleSendBiliDigestForwardRoute(
        ctx,
        { method: 'POST', headers },
        new URL('http://127.0.0.1/api/socialV2/send-bili-digest-forward'),
        {
          readBody: async () => body,
          sendJson: (payload, status = 200) => { resp = { status, payload }; },
        },
      );
      assert.equal(handled, true);
      return resp;
    };

    const st = {
      unread: [{ seq: 11, plain: 'test' }],
      recentMessages: [],
      wakeConfig: { infinite: true, noActionCount: 1 },
      lastAiReplyAt: 0,
      lastActionAt: 0,
    };
    const makeCtx = (overrides = {}) => ({
      STATE_DIR: tmpDir,
      currentMode: 'reserved2',
      cfg: { bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true } },
      socialV2: { paused: false },
      agentTokenOk: (_k, t) => t === 'tok-ok',
      v2SessionAllowed: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      shouldAuditKey: () => true,
      hasKnownTokenFragment: () => false,
      botPermissions: { evaluate: () => ({ allowed: true }) },
      biliClient: {
        getVideoCache: () => ({ entries: {} }),
        saveVideoWatchNote: async () => ({ ok: true }),
      },
      sendBiliDigestForwardV2: async (_k, opts) => ({
        messageId: 901,
        mode: opts.videoFilePath ? 'forward_with_video' : 'forward_text_only',
        videoIncluded: Boolean(opts.videoFilePath),
        videoEmbeddedInForward: Boolean(opts.videoFilePath),
      }),
      getSocialV2State: () => st,
      requestedReadThroughSeqV2: (_s, b) => Number(b.throughSeq),
      acknowledgeMessagesV2: (s, seq) => {
        const before = s.unread.length;
        s.unread = s.unread.filter((m) => m.seq > seq);
        return before - s.unread.length;
      },
      ensureWakeableV2: () => {},
      cancelReplyCheckV2: () => {},
      markReadCalledKeys: new Set(),
      sendToolSucceededSessions: new Set(),
      state: { sessions: { 'qq:group:888001': 'sess-1' } },
      recordSentMessagesV2: () => {},
      saveSocialV2State: () => {},
      log: () => {},
      appendActivity: () => {},
      ...overrides,
    });

    // 1. 403 when digestForwardEnabled is false
    const rDisabled = await runRoute(
      makeCtx({ cfg: { bilibili: { enabled: true, digestForwardEnabled: false } } }),
      { key: 'qq:group:888001', target: 'BV1xx411c7mD', summary: '省流测试' },
    );
    assert.equal(rDisabled.status, 403);
    assert.match(rDisabled.payload.error, /省流打包合并转发/);

    // 2. 403 when group sendForward permission denied
    const rPermDenied = await runRoute(
      makeCtx({ botPermissions: { evaluate: () => ({ allowed: false, reason: '群内禁止合并转发' }) } }),
      { key: 'qq:group:888001', target: 'BV1xx411c7mD', summary: '省流测试' },
    );
    assert.equal(rPermDenied.status, 403);
    assert.match(rPermDenied.payload.error, /禁止合并转发/);

    // 3. Reuses cached MP4 from biliClient.getVideoCache() and marks throughSeq read (NEVER auto-saves watchNote)
    let passedOpts = null;
    let watchNoteSaved = false;
    const rCached = await runRoute(
      makeCtx({
        biliClient: {
          getVideoCache: () => ({
            entries: {
              'BV1xx411c7mD:p1': {
                bvid: 'BV1xx411c7mD',
                page: 1,
                title: '缓存命中标题',
                durationSec: 120,
                filePath: cachedMp4,
              },
            },
          }),
          saveVideoWatchNote: async () => { watchNoteSaved = true; return { ok: true }; },
        },
        sendBiliDigestForwardV2: async (_k, opts) => {
          passedOpts = opts;
          return { messageId: 902, mode: 'forward_with_video', videoIncluded: true, videoEmbeddedInForward: true };
        },
      }),
      { key: 'qq:group:888001', target: 'BV1xx411c7mD', summary: '缓存视频省流总结', throughSeq: 11 },
    );
    assert.equal(rCached.status, 200);
    assert.equal(rCached.payload.ok, true);
    assert.equal(rCached.payload.videoReusedFromCache, true);
    assert.equal(rCached.payload.videoIncluded, true);
    assert.equal(rCached.payload.markedRead, true);
    assert.equal(rCached.payload.turnCompleted, true);
    assert.equal(passedOpts.title, '缓存命中标题');
    assert.equal(passedOpts.videoFilePath, cachedMp4);
    assert.equal(watchNoteSaved, false);
    assert.equal(st.wakeConfig.confirmedBy, 'send_bili_digest_forward_through_seq');

    // 4. Gracefully degrades to text-only forward when extractor fails
    const rDegraded = await runRoute(
      makeCtx({
        socialVideoLookupFn: async () => [{ address: '127.0.0.1', family: 4 }], // SSRF block triggers extract error
      }),
      { key: 'qq:group:888001', target: 'BV1yy411c7mD', summary: '降级纯文字省流' },
    );
    assert.equal(rDegraded.status, 200);
    assert.equal(rDegraded.payload.ok, true);
    assert.equal(rDegraded.payload.mode, 'forward_text_only');
    assert.equal(rDegraded.payload.videoIncluded, false);
    assert.ok(rDegraded.payload.videoSkippedReason);

    // 5. Skips video completely (even if cached MP4 exists) when duration > digestForwardMaxVideoSec (180s)
    let longExtractCalled = false;
    const rTooLong = await runRoute(
      makeCtx({
        cfg: { bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true, digestForwardMaxVideoSec: 180 } },
        biliClient: {
          getVideoCache: () => ({
            entries: {
              'BV1long12345:p1': {
                bvid: 'BV1long12345',
                page: 1,
                title: '超长视频测试',
                ownerName: '长片UP',
                durationSec: 520,
                transcoded: true,
                filePath: cachedMp4,
              },
            },
          }),
          saveVideoWatchNote: async () => ({ ok: true }),
        },
        socialVideoFetchFn: async () => {
          longExtractCalled = true;
          throw new Error('should not download');
        },
      }),
      { key: 'qq:group:888001', target: 'BV1long12345', summary: '长片仅发文字链接' },
    );
    assert.equal(rTooLong.status, 200);
    assert.equal(rTooLong.payload.ok, true);
    assert.equal(rTooLong.payload.mode, 'forward_text_only');
    assert.equal(rTooLong.payload.videoIncluded, false);
    assert.equal(rTooLong.payload.durationSec, 520);
    assert.equal(rTooLong.payload.maxVideoSec, 180);
    assert.match(rTooLong.payload.videoSkippedReason, /180s/);
    assert.equal(longExtractCalled, false);

    // 6. Prefers native extraction over transcoded=true cached MP4 when duration <= 180s, and falls back to cache if extract fails
    let transcodeFallbackUsed = false;
    const rNativePreferred = await runRoute(
      makeCtx({
        cfg: { bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true, digestForwardMaxVideoSec: 180 } },
        biliClient: {
          getVideoCache: () => ({
            entries: {
              'BV1trsc12345:p1': {
                bvid: 'BV1trsc12345',
                page: 1,
                title: '转码缓存片',
                ownerName: '短片UP',
                durationSec: 120,
                transcoded: true,
                filePath: cachedMp4,
              },
            },
          }),
          saveVideoWatchNote: async () => ({ ok: true }),
        },
        socialVideoLookupFn: async () => [{ address: '127.0.0.1', family: 4 }], // force native extract error to verify fallback
        sendBiliDigestForwardV2: async (_k, opts) => {
          transcodeFallbackUsed = opts.videoFilePath === cachedMp4;
          return { messageId: 909, mode: 'forward_with_video', videoIncluded: true, videoEmbeddedInForward: true };
        },
      }),
      { key: 'qq:group:888001', target: 'BV1trsc12345', summary: '短片优先原画失败兜底缓存' },
    );
    assert.equal(rNativePreferred.status, 200);
    assert.equal(rNativePreferred.payload.videoIncluded, true);
    assert.equal(transcodeFallbackUsed, true);

    // 7. Backfills duration/metadata via biliClient.readVideo(..., visual: 'none') using real durationSec contract and skips extractor
    let readVideoArgs = null;
    let metaExtractCalled = false;
    const rMetaBackfill = await runRoute(
      makeCtx({
        cfg: { bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true } },
        biliClient: {
          getVideoCache: () => ({ entries: {} }),
          readVideo: async (t, opts) => {
            readVideoArgs = { t, opts };
            return {
              bvid: 'BV1meta12345',
              title: '元信息回填标题',
              owner: { name: '元信息UP' },
              durationSec: 360,
              durationText: '6:00',
            };
          },
          saveVideoWatchNote: async () => ({ ok: true }),
        },
        socialVideoFetchFn: async () => {
          metaExtractCalled = true;
          throw new Error('must not enter extractor when readVideo reports durationSec > maxVideoSec');
        },
      }),
      { key: 'qq:group:888001', target: 'BV1meta12345', summary: '元信息回填省流' },
    );
    assert.equal(rMetaBackfill.status, 200);
    assert.equal(readVideoArgs.opts.visual, 'none');
    assert.equal(rMetaBackfill.payload.videoIncluded, false);
    assert.equal(rMetaBackfill.payload.durationSec, 360);
    assert.equal(rMetaBackfill.payload.maxVideoSec, 300);
    assert.match(rMetaBackfill.payload.videoSkippedReason, /300s/);
    assert.equal(metaExtractCalled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractVideoFromSocialUrl throws VIDEO_TOO_LONG before downloading video bytes when duration exceeds maxDurationSec', async () => {
  const tmpDir = makeTempDir('bili-ext-dur-');
  try {
    let streamRequested = false;
    await assert.rejects(
      () => extractVideoFromSocialUrl('https://www.bilibili.com/video/BV1xx411c7mD', {
        stateDir: tmpDir,
        maxDurationSec: 180,
        allowYtDlpFallback: false,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: async (urlStr) => {
          if (urlStr.includes('/x/web-interface/view')) {
            return {
              statusCode: 200,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                code: 0,
                data: { bvid: 'BV1xx411c7mD', aid: 1, cid: 2, title: '长视频', owner: { name: 'UP' }, duration: 240 },
              }),
            };
          }
          if (urlStr.includes('/x/player/playurl')) {
            return {
              statusCode: 200,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                code: 0,
                data: { durl: [{ url: 'https://cdn.example.com/long.mp4' }] },
              }),
            };
          }
          streamRequested = true;
          throw new Error('must not request video stream when duration exceeds limit');
        },
      }),
      (err) => err?.code === 'VIDEO_TOO_LONG' && err.durationSec === 240,
    );
    assert.equal(streamRequested, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validatePublicTargetUrl falls back via dohResolveFn on Clash Fake-IP and still blocks private DoH results', async () => {
  const fakeIpLookup = async () => [
    { address: '198.18.1.49', family: 4 },
    { address: 'fdfe:dcba:9876::125', family: 6 },
  ];

  // 1. Valid public IP returned by DoH resolves cleanly
  const okRes = await validatePublicTargetUrl('https://www.bilibili.com/video/BV1cgkezXEtK', {
    lookupFn: fakeIpLookup,
    dohResolveFn: async () => [{ address: '183.232.239.21', family: 4 }],
  });
  assert.equal(okRes.pinnedIp, '183.232.239.21');
  assert.equal(okRes.family, 4);

  // 2. Private IP returned by DoH must still be blocked
  await assert.rejects(
    () => validatePublicTargetUrl('https://www.bilibili.com/video/BV1cgkezXEtK', {
      lookupFn: fakeIpLookup,
      dohResolveFn: async () => [{ address: '10.0.0.1', family: 4 }],
    }),
    /安全拦截/,
  );

  // 3. Empty DoH result must still block Fake-IP
  await assert.rejects(
    () => validatePublicTargetUrl('https://www.bilibili.com/video/BV1cgkezXEtK', {
      lookupFn: fakeIpLookup,
      dohResolveFn: async () => [],
    }),
    /安全拦截/,
  );
});

test('console UI wires #biliDigestForwardEnabled, #biliDigestForwardIncludeVideo, and #biliDigestForwardMaxVideoSec', () => {
  const html = fs.readFileSync('public/partials/03-media-platforms.html', 'utf8');
  const js = fs.readFileSync('public/views/bilibili.js', 'utf8');
  assert.match(html, /id="biliDigestForwardEnabled"/);
  assert.match(html, /id="biliDigestForwardIncludeVideo"/);
  assert.match(html, /id="biliDigestForwardMaxVideoSec"/);
  assert.match(js, /biliDigestForwardEnabled/);
  assert.match(js, /biliDigestForwardIncludeVideo/);
  assert.match(js, /biliDigestForwardMaxVideoSec/);
  assert.match(js, /digestForwardEnabled/);
  assert.match(js, /digestForwardIncludeVideo/);
  assert.match(js, /digestForwardMaxVideoSec/);
});

test('bridge.js passes sendBiliDigestForwardV2 into launchBridgeConsoleServer runtimeParams', () => {
  const src = fs.readFileSync('src/bridge.js', 'utf8');
  const startIdx = src.indexOf('launchBridgeConsoleServer({');
  assert.ok(startIdx >= 0, 'launchBridgeConsoleServer call must exist');
  const endIdx = src.indexOf('function loadSocialV2State()', startIdx);
  assert.ok(endIdx > startIdx);
  const block = src.slice(startIdx, endIdx);
  assert.match(block, /\bsendBiliDigestForwardV2\b/, 'runtimeParams must include sendBiliDigestForwardV2');
});

test('CodeRabbit review regressions: auth, intent gating, reply/at rejection, timeout safety, guard re-check, partial success, WeChat audit, quota, multi-part, deadline, sidebar refresh', async () => {
  // Inline #7: classifyExternalSessionRequest allows social token for digest endpoints and rejects bili-dm token
  const authBase = {
    isLoopback: true,
    isSidecarReq: false,
    lookupSocialSession: (t) => (t === 'social-tok' ? ['qq:group:1'] : null),
    lookupBiliSession: (t) => (t === 'bili-dm-tok' ? ['bili-dm:202'] : null),
  };
  const mkReq = (method, tok) => ({
    method,
    headers: { 'x-agent-call': '1', 'x-hakimi-external-turn': '1', 'x-agent-token': tok },
  });
  assert.equal(classifyExternalSessionRequest(mkReq('POST', 'social-tok'), '/api/socialV2/send-bili-digest-forward', authBase).allowed, true);
  assert.equal(classifyExternalSessionRequest(mkReq('GET', 'social-tok'), '/api/socialV2/bili-digest-status', authBase).allowed, true);
  assert.equal(classifyExternalSessionRequest(mkReq('POST', 'bili-dm-tok'), '/api/socialV2/send-bili-digest-forward', authBase).allowed, false);
  assert.equal(classifyExternalSessionRequest(mkReq('GET', 'bili-dm-tok'), '/api/socialV2/bili-digest-status', authBase).allowed, false);

  // Arch #1: external-chat-tools exposes and executes qq_send_bili_digest_forward only on digest intent
  const extRead = sniffExternalToolIntents('帮我看下 BV1xx411c7mD', { hasBridgeSessionAuth: true });
  assert.equal(extRead.matchedTools.has('bili_read_video'), true);
  assert.equal(extRead.matchedTools.has('qq_send_bili_digest_forward'), false);
  const extDigest = sniffExternalToolIntents('帮我省流一下 BV1xx411c7mD', { hasBridgeSessionAuth: true });
  assert.equal(extDigest.matchedTools.has('qq_send_bili_digest_forward'), true);
  const tsDenied = buildDefaultExternalChatToolset({
    sessionKey: 'qq:group:888001',
    boundToken: 'tok-ext',
    intentFilter: extRead.matchedTools,
  });
  const tsDeniedRes = await tsDenied.executeToolCall('qq_send_bili_digest_forward', { target: 'BV1xx411c7mD', summary: 'test' });
  assert.equal(tsDeniedRes.ok, false);
  assert.match(tsDeniedRes.error, /未检出省流打包意图/);

  // Inline #2: MCP schema omits replyToMessageId and atUserId
  const extToolsSrc = fs.readFileSync('src/onebot-mcp/extended-agent-tools.js', 'utf8');
  const digestToolStart = extToolsSrc.indexOf("'qq_send_bili_digest_forward'");
  const digestToolEnd = extToolsSrc.indexOf("'qq_send_web_image'", digestToolStart);
  const digestToolBlock = extToolsSrc.slice(digestToolStart, digestToolEnd);
  assert.equal(/replyToMessageId|atUserId/.test(digestToolBlock), false);
  assert.match(digestToolBlock, /timeoutMs:\s*185000/);

  const tmpDir = makeTempDir('bili-cr-fix-');
  try {
    const cacheDir = path.join(tmpDir, 'media-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const cachedMp4 = path.join(cacheDir, 'bili_1122334455667788.mp4');
    fs.writeFileSync(cachedMp4, buildFakeMp4Buffer('cr-regression'));

    // Inline #3: WS timeout must NOT retry fileUrl or fallback to text forward
    let timeoutCalls = 0;
    const { actions: aTimeout } = makeMediaActionsFixture(tmpDir, async () => {
      timeoutCalls += 1;
      throw new Error('OneBot WS 请求 send_group_forward_msg 超时 (90000ms)');
    });
    await assert.rejects(
      () => aTimeout.sendBiliDigestForwardV2('qq:group:888001', {
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        summary: '超时不重试',
        videoFilePath: cachedMp4,
        includeVideo: true,
      }),
      /超时/,
    );
    assert.equal(timeoutCalls, 1);

    // Inline #4: assertSendAllowed re-runs before retry/fallback; stops immediately if tripped
    let guardCalls = 0;
    let botCallsOnGuard = 0;
    const { actions: aGuard } = makeMediaActionsFixture(tmpDir, async () => {
      botCallsOnGuard += 1;
      throw new Error('unsupported video segment in forward');
    });
    await assert.rejects(
      () => aGuard.sendBiliDigestForwardV2('qq:group:888001', {
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        summary: '中途暂停',
        videoFilePath: cachedMp4,
        includeVideo: true,
        assertSendAllowed: () => {
          guardCalls += 1;
          if (guardCalls >= 2) {
            const err = new Error('发送已取消：AI 已暂停');
            err.code = 'SEND_GUARD_BLOCKED';
            throw err;
          }
        },
      }),
      /发送已取消/,
    );
    assert.equal(botCallsOnGuard, 1);
    assert.equal(guardCalls, 2);

    // Inline #5: partial success when text forward succeeds and both video send attempts fail
    const { actions: aPartial } = makeMediaActionsFixture(tmpDir, async (action, params) => {
      if (action === 'send_group_forward_msg' && params.messages.some((n) => n.data.content[0].type === 'video')) {
        throw new Error('unsupported video segment in forward');
      }
      if (action === 'send_group_msg') {
        throw new Error('unsupported video upload');
      }
      return { message_id: 555 };
    });
    const rPartial = await aPartial.sendBiliDigestForwardV2('qq:group:888001', {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      summary: '部分成功测试',
      videoFilePath: cachedMp4,
      includeVideo: true,
    });
    assert.equal(rPartial.messageId, 555);
    assert.equal(rPartial.partialSuccess, true);
    assert.equal(rPartial.videoIncluded, false);
    assert.equal(rPartial.mode, 'forward_text_only_video_failed');
    assert.equal(rPartial.videoSendAmbiguous, false);
    assert.ok(rPartial.videoError);

    // Route helper
    const invokeRoute = async (ctx, { method = 'POST', pathname = '/api/socialV2/send-bili-digest-forward', query = '', body = null, headers = { 'x-agent-token': 'tok-ok' }, reserveGroupImageQuotaSync = undefined } = {}) => {
      let resp = null;
      const handled = await handleSendBiliDigestForwardRoute(
        ctx,
        { method, headers },
        new URL(`http://127.0.0.1${pathname}${query}`),
        {
          readBody: async () => body,
          sendJson: (payload, status = 200) => { resp = { status, payload }; },
          reserveGroupImageQuotaSync,
        },
      );
      assert.equal(handled, true);
      return resp;
    };
    const mkBaseCtx = (overrides = {}) => ({
      STATE_DIR: tmpDir,
      currentMode: 'reserved2',
      cfg: { bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true, digestForwardMaxVideoSec: 300 } },
      socialV2: { paused: false },
      agentTokenOk: (_k, t) => t === 'tok-ok',
      v2SessionAllowed: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      shouldAuditKey: () => true,
      hasKnownTokenFragment: (s) => String(s || '').includes('SECRET_TOK'),
      botPermissions: { evaluate: () => ({ allowed: true }), releaseImageQuota: () => {} },
      biliClient: { getVideoCache: () => ({ entries: {} }) },
      sendBiliDigestForwardV2: async (_k, opts) => ({
        messageId: 700,
        mode: opts.videoFilePath ? 'forward_with_video' : 'forward_text_only',
        videoIncluded: Boolean(opts.videoFilePath),
        videoEmbeddedInForward: Boolean(opts.videoFilePath),
      }),
      getSocialV2State: () => ({ unread: [], recentMessages: [], wakeConfig: { infinite: true, noActionCount: 0 } }),
      state: { sessions: { 'qq:group:888001': 'sess-a' } },
      recordSentMessagesV2: () => {},
      saveSocialV2State: () => {},
      log: () => {},
      appendActivity: () => {},
      ...overrides,
    });

    // Inline #2: route rejects replyToMessageId / atUserId with 400
    const rBadReply = await invokeRoute(mkBaseCtx(), {
      body: { key: 'qq:group:888001', target: 'BV1xx411c7mD', summary: 'test', replyToMessageId: 123 },
    });
    assert.equal(rBadReply.status, 400);

    // Inline #9: request durationText="0:01" / durationSec=1 cannot override cached durationSec=520
    const rSpoofDur = await invokeRoute(mkBaseCtx({
      biliClient: {
        getVideoCache: () => ({
          entries: {
            'BV1spf123456:p1': { bvid: 'BV1spf123456', page: 1, title: '长片', durationSec: 520, filePath: cachedMp4 },
          },
        }),
      },
    }), {
      body: { key: 'qq:group:888001', target: 'BV1spf123456', summary: '测试伪造时长', durationText: '0:01', durationSec: 1 },
    });
    assert.equal(rSpoofDur.status, 200);
    assert.equal(rSpoofDur.payload.videoIncluded, false);
    assert.equal(rSpoofDur.payload.durationSec, 520);

    // Arch #4: unknown duration under non-zero maxVideoSec does not attach unverified cached video
    const rUnknownDur = await invokeRoute(mkBaseCtx({
      biliClient: {
        getVideoCache: () => ({
          entries: {
            'BV1unk123456:p1': { bvid: 'BV1unk123456', page: 1, title: '未知时长', filePath: cachedMp4 },
          },
        }),
      },
      socialVideoLookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
    }), {
      body: { key: 'qq:group:888001', target: 'BV1unk123456', summary: '未知时长不附带视频' },
    });
    assert.equal(rUnknownDur.status, 200);
    assert.equal(rUnknownDur.payload.videoIncluded, false);

    // Inline #10: session reset during slow readVideo blocks delivery
    const sessionCtx = mkBaseCtx({
      biliClient: {
        getVideoCache: () => ({ entries: {} }),
        readVideo: async () => {
          sessionCtx.state.sessions['qq:group:888001'] = 'sess-b';
          return { bvid: 'BV1rst123456', title: '重置', owner: { name: 'UP' }, durationSec: 60 };
        },
      },
      sendBiliDigestForwardV2: async () => { throw new Error('must not deliver after reset'); },
    });
    const rReset = await invokeRoute(sessionCtx, {
      body: { key: 'qq:group:888001', target: 'BV1rst123456', summary: '重置测试', includeVideo: false },
    });
    assert.equal(rReset.status, 403);
    assert.match(rReset.payload.error, /会话已重置/);

    // Inline #14: WeChat full outbound audit blocks SECRET_TOK in title/author; strips short URL query
    let wechatTexts = [];
    const wxBase = mkBaseCtx({
      whaleWechatAdapter: {
        isTransportReady: () => true,
        enqueueAsyncTextMessage: (_k, txt) => { wechatTexts.push(txt); },
        enqueueFileSend: async () => { throw new Error('file queue boom'); },
      },
    });
    const rWxLeakTitle = await invokeRoute(wxBase, {
      body: { key: 'wechat:group:700000001', target: 'BV1xx411c7mD', title: 'Leak SECRET_TOK here', summary: '正常摘要', includeVideo: false },
    });
    assert.equal(rWxLeakTitle.status, 403);
    assert.equal(wechatTexts.length, 0);

    // Short URL query with token is sanitized and does not leak
    const rWxShort = await invokeRoute(wxBase, {
      body: { key: 'wechat:group:700000001', target: 'https://b23.tv/abc123?t=SECRET_TOK', title: '正常标题', summary: '正常摘要', includeVideo: false },
    });
    assert.equal(rWxShort.status, 200);
    assert.equal(rWxShort.payload.deliveryState, 'queued');
    assert.equal(wechatTexts[0].includes('SECRET_TOK'), false);

    // Inline #5 & Arch #6: WeChat partial success when enqueueFileSend throws
    const rWxPartial = await invokeRoute(mkBaseCtx({
      biliClient: {
        getVideoCache: () => ({
          entries: {
            'BV1wxp123456:p1': { bvid: 'BV1wxp123456', page: 1, title: '微信视频', durationSec: 60, filePath: cachedMp4 },
          },
        }),
      },
      whaleWechatAdapter: {
        isTransportReady: () => true,
        enqueueAsyncTextMessage: () => {},
        enqueueFileSend: async () => { throw new Error('file queue boom'); },
      },
    }), {
      body: { key: 'wechat:group:700000001', target: 'BV1wxp123456', summary: '微信部分成功' },
    });
    assert.equal(rWxPartial.status, 200);
    assert.equal(rWxPartial.payload.partialSuccess, true);
    assert.equal(rWxPartial.payload.videoIncluded, false);
    assert.equal(rWxPartial.payload.deliveryState, 'queued');
    assert.equal(rWxPartial.payload.mode, 'wechat_text_only_video_failed');

    // Arch #2: group media quota denied degrades digest forward to text-only
    const rQuotaDenied = await invokeRoute(mkBaseCtx({
      biliClient: {
        getVideoCache: () => ({
          entries: {
            'BV1qta123456:p1': { bvid: 'BV1qta123456', page: 1, title: '配额片', durationSec: 60, filePath: cachedMp4 },
          },
        }),
      },
    }), {
      body: { key: 'qq:group:888001', target: 'BV1qta123456', summary: '配额限制' },
      reserveGroupImageQuotaSync: () => ({ allowed: false, committed: false, reason: '群媒体配额已满' }),
    });
    assert.equal(rQuotaDenied.status, 200);
    assert.equal(rQuotaDenied.payload.videoIncluded, false);
    assert.match(rQuotaDenied.payload.videoSkippedReason, /配额/);

    // Inline #12: multi-part ?p=2 selects P2 cid & duration
    let requestedCid = '';
    const p2Buf = buildFakeMp4Buffer('part2-video');
    const p2Res = await extractVideoFromSocialUrl('https://www.bilibili.com/video/BV1mp1234567?p=2', {
      stateDir: tmpDir,
      maxDurationSec: 300,
      allowYtDlpFallback: false,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchFn: async (urlStr) => {
        if (urlStr.includes('/x/web-interface/view')) {
          return {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              code: 0,
              data: {
                bvid: 'BV1mp1234567',
                aid: 1,
                cid: 1001,
                duration: 60,
                title: '多P视频',
                owner: { name: 'UP' },
                pages: [
                  { page: 1, cid: 1001, duration: 60 },
                  { page: 2, cid: 2002, duration: 95 },
                ],
              },
            }),
          };
        }
        if (urlStr.includes('/x/player/playurl')) {
          requestedCid = new URL(urlStr).searchParams.get('cid');
          return {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code: 0, data: { durl: [{ url: 'https://cdn.example.com/p2.mp4' }] } }),
          };
        }
        return { statusCode: 200, headers: { 'content-type': 'video/mp4' }, body: p2Buf };
      },
    });
    assert.equal(requestedCid, '2002');
    assert.equal(p2Res.durationSec, 95);

    // Inline #15: view duration > maxDurationSec throws VIDEO_TOO_LONG even when playurl fails
    await assert.rejects(
      () => extractVideoFromSocialUrl('https://www.bilibili.com/video/BV1pfail1234', {
        stateDir: tmpDir,
        maxDurationSec: 180,
        allowYtDlpFallback: true,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchFn: async (urlStr) => {
          if (urlStr.includes('/x/web-interface/view')) {
            return {
              statusCode: 200,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                code: 0,
                data: { bvid: 'BV1pfail1234', aid: 2, cid: 3001, title: '长片playurl失败', owner: { name: 'UP' }, duration: 400 },
              }),
            };
          }
          throw new Error('playurl 500');
        },
      }),
      (err) => err?.code === 'VIDEO_TOO_LONG' && err.durationSec === 400,
    );

    // Inline #8: end-to-end deadline returns HTTP 202 pending taskId and status endpoint reports completion
    let releaseSend;
    const rPending = await invokeRoute(mkBaseCtx({
      sendBiliDigestForwardV2: () => new Promise((resolve) => {
        releaseSend = () => resolve({ messageId: 888, mode: 'forward_text_only', videoIncluded: false, videoEmbeddedInForward: false });
      }),
    }), {
      body: { key: 'qq:group:888001', target: 'BV1xx411c7mD', summary: '慢速投递', includeVideo: false, timeoutMs: 80 },
    });
    assert.equal(rPending.status, 202);
    assert.equal(rPending.payload.pending, true);
    assert.equal(rPending.payload.deliveryState, 'in_progress');
    assert.ok(rPending.payload.taskId);
    releaseSend();
    await new Promise((r) => setTimeout(r, 30));
    const rStatus = await invokeRoute(mkBaseCtx(), {
      method: 'GET',
      pathname: '/api/socialV2/bili-digest-status',
      query: `?key=${encodeURIComponent('qq:group:888001')}&taskId=${encodeURIComponent(rPending.payload.taskId)}`,
    });
    assert.equal(rStatus.status, 200);
    assert.equal(rStatus.payload.status, 'completed');
    assert.equal(rStatus.payload.result.messageId, 888);

    // Inline #6: sidebar toggle POST /api/ui-prefs featureToggles.bilibili triggers MCP hot-refresh
    let mcpRefreshed = 0;
    const adminRoute = createConsoleAdminRoutes({
      ROOT: tmpDir,
      STATE_DIR: tmpDir,
      cfg: { bilibili: { enabled: false, digestForwardEnabled: true } },
      refreshClientLsOnebotMcp: async () => { mcpRefreshed += 1; },
      scheduleBiliWatch: () => {},
      readConfigObject: () => ({}),
      atomicWriteJson: () => {},
      readJsonSafe: () => null,
      normalizeUiPrefs: (x) => x,
      normalizeUiOptics: (x) => x,
      normalizeWallpaperPrefs: (x) => x,
      normalizeUiSidebar: (x) => x,
      DEFAULT_UI_PREFS: {},
      DEFAULT_UI_OPTICS: {},
      DEFAULT_WALLPAPER_PREFS: {},
      DEFAULT_UI_SIDEBAR: {},
      findPersistedUiBgFile: () => null,
      log: () => {},
    });
    let uiResp = null;
    await adminRoute(
      { method: 'POST', headers: {} },
      null,
      new URL('http://127.0.0.1/api/ui-prefs'),
      {
        readBody: async () => ({ featureToggles: { bilibili: true } }),
        sendJson: (payload, status = 200) => { uiResp = { status, payload }; },
      },
    );
    assert.equal(uiResp.status, 200);
    assert.equal(mcpRefreshed, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
