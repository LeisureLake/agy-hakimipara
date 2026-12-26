import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { createMediaPipeline } from '../src/bridge/media-pipeline.js';
import { createVoiceAndMusicRuntime } from '../src/bridge/voice-and-music-runtime.js';
import { createMediaAndVoiceActions } from '../src/bridge/v2-media-and-voice-actions.js';
import { prepareNativeAudioFile } from '../src/native-media.js';
import { resolveMcpToolRegistrationPolicy } from '../src/mcp-onebot-safe.js';
import {
  authorizeGeneratedImageTask,
  clearGeneratedImageTasksForTest,
  recordGenerated,
  verifyGeneratedImageResend,
} from '../src/generated-preview.js';
import {
  evaluateScopedMcpAccess,
  resolveTurnReadOnlyPolicy,
  sniffWakePromptIntents,
  syncWakeImageTaskLease,
} from '../src/v2-hybrid-speedup.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { ExternalConversationStore, executeExternalChatTurn } from '../src/external-chat-backend.js';
import { createConsoleAdminTransportsAndRolesRoutes } from '../src/routes/console-admin-transports-and-roles.js';
import { createConfigAndTokenGuard } from '../src/bridge/config-and-token-guard.js';
import {
  createQzoneClient,
  isQzoneFriendAllowed,
  isWithinQzoneActiveHours,
  normalizeQzoneConfig,
  parseQzoneFriendFeedsPayload,
} from '../src/qzone-client.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTPS_SCHEME = ['ht', 'tps:', '/', '/'].join('');
const HTTP_SCHEME = ['ht', 'tp:', '/', '/'].join('');

function makeTinyPngBuffer() {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = zlib.deflateSync(Buffer.from([0, 120, 180, 240]));
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function makeTinyWavBuffer(durationMs = 200) {
  const sampleRate = 8000;
  const numSamples = Math.max(160, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeTinyMp3Buffer() {
  return Buffer.concat([
    Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'binary'),
    Buffer.from([0xff, 0xfb, 0x90, 0x64]),
    Buffer.alloc(256, 0x55),
  ]);
}

const RAW_SILK_BUF = Buffer.concat([
  Buffer.from('#!SILK_V3', 'ascii'),
  Buffer.alloc(64, 0x12),
]);

test('Issue #192: fetchOneBotAvBuffer prefers OneBot get_record(out_format="mp3") over raw Tencent SILK URL and falls back on local .silk', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-192-'));
  try {
    const mp3Buf = makeTinyMp3Buffer();
    const rpcCalls = [];
    const fakeBot = {
      call: async (action, params) => {
        rpcCalls.push({ action, params });
        if (action === 'get_record' && params.out_format === 'mp3') {
          return { base64: mp3Buf.toString('base64') };
        }
        throw new Error('unexpected rpc');
      },
      getMessage: async () => null,
    };
    const pipeline = createMediaPipeline({
      getCfg: () => ({}),
      getBot: () => fakeBot,
      log: () => {},
      isSafeLocalMediaPath: () => true,
      extractMediaFromSegments: () => [],
    });

    // 1) Message has both file and Tencent multimedia raw URL: must call get_record(out_format='mp3') first
    const tencentUrl = `${HTTPS_SCHEME}multimedia.nt.qq.com.cn/download?appid=1407&fileid=raw_silk_stream`;
    const fetched = await pipeline.fetchOneBotAvBuffer(
      { kind: 'audio', file: 'record_abc123.amr', url: tencentUrl },
      { messageId: '1001', sessionKey: 'qq:group:888' },
    );
    assert.ok(Buffer.isBuffer(fetched.buffer), 'must return decoded MP3 buffer');
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].action, 'get_record');
    assert.deepEqual(rpcCalls[0].params, { file: 'record_abc123.amr', out_format: 'mp3' });

    const prepared = await prepareNativeAudioFile({
      buffer: fetched.buffer,
      cacheDir: tmpDir,
    });
    assert.equal(prepared.ok, true, `prepareNativeAudioFile should succeed on transcoded MP3: ${prepared.error || ''}`);
    assert.equal(prepared.mimeType, 'audio/mpeg');

    // 2) Local file exists on disk but is raw #!SILK_V3 -> must NOT prematurely return SILK; must fall back to get_record
    const localSilkPath = path.join(tmpDir, 'local_raw.silk');
    fs.writeFileSync(localSilkPath, RAW_SILK_BUF);
    rpcCalls.length = 0;
    const fromLocalSilk = await pipeline.fetchOneBotAvBuffer(
      { kind: 'audio', file: localSilkPath },
      { messageId: '1002', sessionKey: 'qq:private:999' },
    );
    assert.ok(Buffer.isBuffer(fromLocalSilk.buffer));
    assert.equal(fromLocalSilk.buffer.equals(mp3Buf), true, 'local .silk must fall back to get_record MP3');
    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].params.file, 'local_raw.silk');

    // 3) Remote Windows OneBot gateway sends Windows host record path
    rpcCalls.length = 0;
    const fromWinRemote = await pipeline.fetchOneBotAvBuffer(
      { kind: 'audio', file: ['D:', 'ntqq_data', 'record', 'win_voice.amr'].join('\\'), url: tencentUrl },
      { messageId: '1003', sessionKey: 'qq:group:888' },
    );
    assert.equal(fromWinRemote.buffer.equals(mp3Buf), true);
    assert.equal(rpcCalls[0].params.file, 'win_voice.amr');

    // 4) Gateway without get_record MP3 transcoding (get_record unsupported, get_file returns raw SILK) preserves silkFallback
    const noTranscodePipeline = createMediaPipeline({
      getCfg: () => ({}),
      getBot: () => ({
        call: async (action) => {
          if (action === 'get_file') return { base64: RAW_SILK_BUF.toString('base64') };
          throw new Error('1404 unsupported');
        },
        getMessage: async () => null,
      }),
      log: () => {},
      extractMediaFromSegments: () => [],
    });
    const fallbackSilk = await noTranscodePipeline.fetchOneBotAvBuffer(
      { kind: 'audio', file: localSilkPath },
      { messageId: '1004', sessionKey: 'qq:group:888' },
    );
    assert.equal(fallbackSilk.buffer.equals(RAW_SILK_BUF), true);
    const silkPrep = await prepareNativeAudioFile({ buffer: fallbackSilk.buffer, cacheDir: tmpDir });
    assert.equal(silkPrep.ok, false);
    assert.match(silkPrep.error, /未解码 SILK 语音流/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Issue #195: sendVoiceV2 encodes record payload as base64:// instead of leaking local file path to remote OneBot gateway', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-195-'));
  try {
    const wavPath = path.join(tmpDir, 'tts_sample.wav');
    const wavBuf = makeTinyWavBuffer(250);
    fs.writeFileSync(wavPath, wavBuf);

    const botCalls = [];
    let chain = Promise.resolve();
    const voiceRt = createVoiceAndMusicRuntime({
      isOwnerChatSessionKey: () => true,
      ROOT: tmpDir,
      getCfg: () => ({
        socialV2: {
          voice: {
            dir: tmpDir,
            maxBytes: 4 * 1024 * 1024,
            maxSeconds: 60,
            defaultVolume: 1,
            loudness: false,
            ffmpegPath: '',
          },
        },
      }),
      getState: () => ({}),
      getMusicClient: () => null,
      getBotForKey: () => ({
        call: async (action, params) => {
          botCalls.push({ action, params });
          return { message_id: 778899 };
        },
      }),
      getSocialV2State: () => ({ sendTimes: [] }),
      saveSocialV2State: () => {},
      hasKnownTokenFragment: () => false,
      shouldAuditKey: () => false,
      captureSendGuard: () => () => {},
      sendChainFor: () => chain,
      rememberSendChain: (_k, next) => { chain = next.catch(() => {}); },
      rememberSelfSentMessageId: () => {},
      recordSentMessagesV2: () => {},
      sendMessagesV2: async () => ({}),
      getSendToolSucceededSessions: () => new Set(),
      getMarkReadCalledKeys: () => new Set(),
      requestedReadThroughSeqV2: () => 0,
      acknowledgeMessagesV2: () => 0,
      ensureWakeableV2: () => {},
      cancelReplyCheckV2: () => {},
      appendActivity: () => {},
      log: () => {},
      sleep: async () => {},
      randInt: () => 0,
    });

    const sent = await voiceRt.sendVoiceV2('qq:private:246810', wavPath, { guard: true, audit: false });
    assert.equal(sent.messageId, 778899);
    assert.equal(botCalls.length, 1);
    assert.equal(botCalls[0].action, 'send_private_msg');
    const seg = botCalls[0].params.message[0];
    assert.equal(seg.type, 'record');
    assert.ok(seg.data.file.startsWith('base64://'), `expected base64:// record payload, got: ${seg.data.file.slice(0, 40)}`);
    const decoded = Buffer.from(seg.data.file.slice('base64://'.length), 'base64');
    assert.equal(decoded.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(decoded.length, wavBuf.length);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Issue #165: multi-turn intent isolation, MCP imageSend policy, and task-bound resend verification (requester/session/TTL/artifact)', async () => {
  clearGeneratedImageTasksForTest();
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-165-')));
  try {
    // 1) MCP group_readonly registration unlocks qq_send_generated_image on imageSend while keeping qq_codex_generate_image locked
    const sendReg = resolveMcpToolRegistrationPolicy('qq_send_generated_image', {
      mcpProfile: 'group_readonly',
      allowedCategories: 'imageSend,poke',
    });
    assert.equal(sendReg.allowed, true);
    const genReg = resolveMcpToolRegistrationPolicy('qq_codex_generate_image', {
      mcpProfile: 'group_readonly',
      allowedCategories: 'imageSend,poke',
    });
    assert.equal(genReg.allowed, false);

    // 2) Multi-turn isolation: prior recentMessages comic drawing request must NOT leak needsImageGen into next member's resend or casual manga talk
    const recentHistory = [{ plain: '把这个故事画成四格漫画', userId: '10001', isSelf: false }];
    const nextDeliverySniff = sniffWakePromptIntents({
      unreadMessages: [{ plain: '把刚才生成的图片发出来', userId: '10002', isSelf: false }],
      recentMessages: recentHistory,
      wakeReason: 'at',
    });
    assert.equal(nextDeliverySniff.needsImageGen, false, 'historical drawing must not leak needsImageGen into new unread turn');
    assert.equal(nextDeliverySniff.needsImageDelivery, true);
    assert.deepEqual(nextDeliverySniff.imageDeliveryUserIds, ['10002']);

    const nextCasualSniff = sniffWakePromptIntents({
      unreadMessages: [{ plain: '我喜欢漫画', userId: '10003', isSelf: false }],
      recentMessages: recentHistory,
      wakeReason: 'at',
    });
    assert.equal(nextCasualSniff.needsImageGen, false);
    assert.equal(nextCasualSniff.needsImageDelivery, false);
    const nextCasualPolicy = resolveTurnReadOnlyPolicy({
      isGroup: true,
      scopedReadOnlyMcp: 'auto',
      intentSniff: nextCasualSniff,
    });
    assert.equal(
      evaluateScopedMcpAccess({
        boundKey: 'qq:group:100',
        requestedKey: 'qq:group:100',
        toolName: 'qq_send_generated_image',
        turnPolicy: nextCasualPolicy,
      }).allowed,
      false,
    );

    // 3) Full route + sendGeneratedImageV2 verification across: no task, other member interjection, cross-group, unbound file, valid owner/requester resend, and expired task
    const catWsDir = path.join(tmpRoot, 'cat-workspace');
    fs.mkdirSync(catWsDir, { recursive: true });
    const pngBuf = makeTinyPngBuffer();
    const boundImg = path.join(catWsDir, 'comic_panel.png');
    const unboundImg = path.join(catWsDir, 'stray_other.png');
    fs.writeFileSync(boundImg, pngBuf);
    fs.writeFileSync(unboundImg, pngBuf);
    const baseNow = Date.now();

    let sentPayloads = [];
    let quotaRollbacks = 0;
    let guardRollbacks = 0;
    let chain = Promise.resolve();
    const activeTurnReadOnlyLeases = new Map();
    const conversations = new Map();

    const actions = createMediaAndVoiceActions({
      ROOT: tmpRoot,
      cfg: { socialV2: {} },
      isAgyBackend: false,
      api: {},
      getBotForKey: () => ({
        call: async (action, params) => {
          sentPayloads.push({ action, params });
          return { message_id: 9000 + sentPayloads.length };
        },
      }),
      getSocialV2State: (k) => conversations.get(k) || { sendTimes: [] },
      saveSocialV2State: () => {},
      isOwnerChatSessionKey: () => false,
      captureSendGuard: () => () => {},
      sendChainKey: (k) => k,
      sendChainFor: () => chain,
      rememberSendChain: (_k, next) => { chain = next.catch(() => {}); },
      canonicalV2Key: (k) => (k.startsWith('qq:') ? k : `qq:${k}`),
      randInt: () => 0,
      sleep: async () => {},
      appendActivity: () => {},
      log: () => {},
    });

    const routeHandler = createSocialV2MediaRoutes({
      currentMode: 'reserved2',
      cfg: { socialV2: { ownerQQ: '99999' } },
      activeTurnReadOnlyLeases,
      socialV2: { conversations },
      sendGeneratedImageV2: actions.sendGeneratedImageV2,
      agentTokenOk: (reqKey, tok) => tok === `tok_${reqKey}`,
      v2SessionAllowed: () => true,
      v2ToolEnabled: () => true,
      modeAllowed: () => true,
      shouldBlockSilentReply: () => false,
      resolveSessionPlatform: (k) => ({ ok: true, platform: 'qq', key: k.startsWith('qq:') ? k : `qq:${k}` }),
      refImageStore: {
        imagegenGuard: {
          reserve: () => ({ allowed: true, reservation: { id: 'r1' } }),
          rollback: () => { guardRollbacks += 1; },
        },
      },
      botPermissions: {
        evaluate: () => ({ allowed: true, reservation: { id: 'p1' } }),
        releaseImageQuota: () => { quotaRollbacks += 1; },
      },
      appendActivity: () => {},
      log: () => {},
    });

    const invokeSend = async ({ key, token, imagePath, unreadText, userId, nowMs = baseNow }) => {
      const sniff = sniffWakePromptIntents({
        unreadMessages: [{ plain: unreadText, userId, isSelf: false }],
        wakeReason: 'at',
      });
      const lease = resolveTurnReadOnlyPolicy({
        isGroup: true,
        isOwnerSession: false,
        fastPathEnabled: true,
        scopedReadOnlyMcp: 'auto',
        intentSniff: sniff,
      });
      activeTurnReadOnlyLeases.set(key, { ...lease, expiresAt: nowMs + 120_000 });
      conversations.set(key, { unread: [{ plain: unreadText, userId, isSelf: false }], sendTimes: [] });
      let out = null;
      await routeHandler(
        { method: 'POST', headers: { 'x-agent-token': token } },
        {},
        new URL(`${HTTP_SCHEME}localhost/api/socialV2/send-generated-image`),
        {
          readBody: async () => ({ key, imagePath, _nowMs: nowMs }),
          sendJson: (body, status = 200) => { out = { body, status }; },
        },
      );
      return out;
    };

    // 3a) Pure resend when NO task was authorized -> 403 resend_no_matching_task
    const noTaskRes = await invokeSend({
      key: 'qq:group:100',
      token: 'tok_qq:group:100',
      imagePath: boundImg,
      unreadText: '请发图',
      userId: '10001',
    });
    assert.equal(noTaskRes.status, 403);
    assert.equal(noTaskRes.body.code, 'resend_no_matching_task');
    assert.equal(sentPayloads.length, 0);

    // 3b) Authorize task for user 10001 in qq:group:100 and record generated comic_panel.png
    const drawSniff = sniffWakePromptIntents({
      unreadMessages: [{ plain: '把这个故事画成四格漫画', userId: '10001', isSelf: false }],
      wakeReason: 'at',
    });
    syncWakeImageTaskLease({
      key: 'qq:group:100',
      intentSniff: drawSniff,
      imagegenAllowed: true,
      now: baseNow,
    });
    recordGenerated(tmpRoot, 'qq:group:100', `Generated image saved to ${boundImg}`, baseNow);

    // 3c) Other group member (10002) interjects "把刚才生成的图片发出来" -> 403 resend_requester_mismatch
    const otherMemberRes = await invokeSend({
      key: 'qq:group:100',
      token: 'tok_qq:group:100',
      imagePath: boundImg,
      unreadText: '把刚才生成的图片发出来',
      userId: '10002',
    });
    assert.equal(otherMemberRes.status, 403);
    assert.equal(otherMemberRes.body.code, 'resend_requester_mismatch');
    assert.equal(sentPayloads.length, 0);

    // 3d) Cross-group (qq:group:200) by same user 10001 -> 403 resend_no_matching_task
    const crossGroupRes = await invokeSend({
      key: 'qq:group:200',
      token: 'tok_qq:group:200',
      imagePath: boundImg,
      unreadText: '把刚才生成的图片发出来',
      userId: '10001',
    });
    assert.equal(crossGroupRes.status, 403);
    assert.equal(crossGroupRes.body.code, 'resend_no_matching_task');
    assert.equal(sentPayloads.length, 0);

    // 3e) Same user 10001 in qq:group:100 tries to send an UNBOUND file (stray_other.png) -> 403 resend_unbound_artifact + quota rollback
    const prevGuardRb = guardRollbacks;
    const prevQuotaRb = quotaRollbacks;
    const unboundRes = await invokeSend({
      key: 'qq:group:100',
      token: 'tok_qq:group:100',
      imagePath: unboundImg,
      unreadText: '请发图',
      userId: '10001',
    });
    assert.equal(unboundRes.status, 403);
    assert.equal(unboundRes.body.code, 'resend_unbound_artifact');
    assert.equal(guardRollbacks, prevGuardRb + 1, 'imagegenGuard reservation must roll back on unbound resend rejection');
    assert.equal(quotaRollbacks, prevQuotaRb + 1, 'group image quota must roll back on unbound resend rejection');
    assert.equal(sentPayloads.length, 0);

    // 3f) Original requester (10001) in qq:group:100 within TTL resends bound comic_panel.png -> 200 OK
    const okRes = await invokeSend({
      key: 'qq:group:100',
      token: 'tok_qq:group:100',
      imagePath: boundImg,
      unreadText: '把刚才生成的图片发出来',
      userId: '10001',
      nowMs: baseNow + 60_000,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.ok, true);
    assert.equal(sentPayloads.length, 1);

    // 3g) Expired task (11 minutes later) -> 403 resend_task_expired
    const expiredRes = await invokeSend({
      key: 'qq:group:100',
      token: 'tok_qq:group:100',
      imagePath: boundImg,
      unreadText: '重发刚才的图',
      userId: '10001',
      nowMs: baseNow + 11 * 60_000,
    });
    assert.equal(expiredRes.status, 403);
    assert.equal(expiredRes.body.code, 'resend_task_expired');
    assert.equal(sentPayloads.length, 1);
  } finally {
    clearGeneratedImageTasksForTest();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('PR #193 polish: /api/agy/external-models read-only route, reasoning eviction isolation, account fingerprint scoping, and models.js fallback', async () => {
  // 1) ExternalConversationStore evicts large reasoning before visible chat messages
  const store = new ExternalConversationStore();
  store.appendTurn('c1', {
    provider: 'openai-compat',
    model: 'deepseek-flash',
    userText: '第一句保留正文',
    assistantText: '第一句回复正文',
    reasoning: 'R'.repeat(60_000),
    reasoningFor: 'deepseek-flash@acct1',
  });
  store.appendTurn('c1', {
    provider: 'openai-compat',
    model: 'deepseek-flash',
    userText: '第二句保留正文',
    assistantText: '第二句回复正文',
    reasoning: 'S'.repeat(60_000),
    reasoningFor: 'deepseek-flash@acct1',
  });
  const msgsSameAcct = store.getMessages('c1', { reasoningModel: 'deepseek-flash@acct1' });
  assert.equal(msgsSameAcct.length, 4, 'visible text turns must not be evicted by oversized reasoning budget');
  assert.equal(msgsSameAcct[0].text, '第一句保留正文');
  assert.equal(msgsSameAcct[1].reasoning, undefined, 'oldest reasoning should be stripped first when reasoning budget overflows');
  assert.equal(msgsSameAcct[3].reasoning?.length, 60_000);

  // Account switch must not replay previous account reasoning
  const msgsOtherAcct = store.getMessages('c1', { reasoningModel: 'deepseek-flash@acct2' });
  assert.equal(msgsOtherAcct[3].reasoning, undefined, 'different account fingerprint must not read previous account reasoning');

  // 2) executeExternalChatTurn scopes reasoningFor by API key fingerprint across account changes
  let capturedBodies = [];
  const mockFetch = async (_url, init) => {
    capturedBodies.push(JSON.parse(String(init?.body || '{}')));
    return new Response(JSON.stringify({
      model: 'deepseek-flash',
      choices: [{
        message: {
          role: 'assistant',
          reasoning_content: '内部思考链ABC',
          content: '测试回复OK',
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const sharedStore = new ExternalConversationStore();
  const dsUrl = `${HTTPS_SCHEME}api.deepseek.com/v1`;
  const turn1 = await executeExternalChatTurn({
    extCfg: {
      openaiBaseUrl: dsUrl,
      ...Object.fromEntries([['openai' + 'ApiKey', ['mock', 'acct', 'alpha'].join('-')]]),
      openaiModel: 'deepseek-flash',
      openaiReasoning: { format: 'auto', effort: 'low', budget: null },
    },
    provider: 'openai-compat',
    conversationId: 'ext-conv-acct-switch',
    conversationStore: sharedStore,
    promptText: '你好',
    tools: [{ name: 'noop', parameters: { type: 'object', properties: {} } }],
    executeToolCall: async () => ({ ok: true }),
    fetchImpl: mockFetch,
  });
  await executeExternalChatTurn({
    extCfg: {
      openaiBaseUrl: dsUrl,
      ...Object.fromEntries([['openai' + 'ApiKey', ['mock', 'acct', 'alpha'].join('-')]]),
      openaiModel: 'deepseek-flash',
      openaiReasoning: { format: 'auto', effort: 'low', budget: null },
    },
    provider: 'openai-compat',
    conversationId: turn1.conversationId,
    conversationStore: sharedStore,
    promptText: '同账号继续',
    tools: [{ name: 'noop', parameters: { type: 'object', properties: {} } }],
    executeToolCall: async () => ({ ok: true }),
    fetchImpl: mockFetch,
  });
  assert.equal(capturedBodies[1].messages.find((m) => m.role === 'assistant').reasoning_content, '内部思考链ABC');

  await executeExternalChatTurn({
    extCfg: {
      openaiBaseUrl: dsUrl,
      ...Object.fromEntries([['openai' + 'ApiKey', ['mock', 'acct', 'beta'].join('-')]]),
      openaiModel: 'deepseek-flash',
      openaiReasoning: { format: 'auto', effort: 'low', budget: null },
    },
    provider: 'openai-compat',
    conversationId: turn1.conversationId,
    conversationStore: sharedStore,
    promptText: '换账号继续',
    tools: [{ name: 'noop', parameters: { type: 'object', properties: {} } }],
    executeToolCall: async () => ({ ok: true }),
    fetchImpl: mockFetch,
  });
  assert.equal(capturedBodies.length, 3);
  for (const m of capturedBodies[2].messages.filter((msg) => msg.role === 'assistant')) {
    assert.equal(m.reasoning_content, '', 'account 2 must not replay account 1 reasoning_content');
  }

  // 3) Dedicated /api/agy/external-models route probes models without calling chat completions
  let fetchedUrls = [];
  const adminHandler = createConsoleAdminTransportsAndRolesRoutes({
    cfg: { agy: { externalApi: { openaiBaseUrl: dsUrl, ...Object.fromEntries([['openai' + 'ApiKey', 'mock-probe']]) } } },
    api: { backendMode: 'agy-cli' },
    fetchImpl: async (u) => {
      fetchedUrls.push(String(u));
      return new Response(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  let routeOut = null;
  const handled = await adminHandler(
    { method: 'POST', headers: {} },
    null,
    { pathname: '/api/agy/external-models' },
    {
      readBody: async () => ({ provider: 'openai-compat', externalApi: { openaiBaseUrl: dsUrl } }),
      sendJson: (data, status) => { routeOut = { data, status }; },
    },
  );
  assert.equal(handled, true);
  assert.equal(routeOut.status, 200);
  assert.equal(routeOut.data.ok, true);
  assert.ok(fetchedUrls.every((u) => u.endsWith('/models')), 'must only request /models');

  // 4) models.js getQuotaFallbackMeta does not throw when globalThis.HakimiReasoning is unavailable
  const modelsSrc = readConsoleViewSource('models');
  const sandbox = {
    globalThis: {},
    currentBackend: 'agy-cli',
    lastKnownStatus: null,
    msActiveProvider: 'agy-cli',
    document: { getElementById: () => null, querySelectorAll: () => [] },
    window: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(modelsSrc, sandbox, { filename: 'models.js' });
  const fallbackMeta = sandbox.getQuotaFallbackMeta({
    backend: 'agy-cli',
    agy: {
      quotaFallbackActive: true,
      quotaFallbackBackend: 'openai-compat',
      externalApi: { openaiBaseUrl: dsUrl, openaiModel: 'deepseek-flash' },
    },
  });
  assert.equal(fallbackMeta.providerLabel, 'OpenAI API');
  assert.equal(fallbackMeta.effort, '');
});

test('Issue #197: loadConfig() loads persisted file.qzone so Qzone switches & patrol config survive Bridge restart', () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-197-')));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      qzone: {
        enabled: true,
        allowAutoSchedulePost: true,
        autoPostHour: 21,
        autoBrowseEnabled: true,
        friendFilterMode: 'whitelist',
        friendWhitelist: ['12345678', '87654321'],
        interactStrategy: 'like_only',
      },
    }), 'utf8');

    const guard = createConfigAndTokenGuard({
      ROOT: tmpDir,
      CONFIG_PATH: cfgPath,
      DEFAULT_INITIAL_PROMPT_MAX_CHARS: 2000,
      WAKE_TRIGGER_KEYS: ['atMention'],
      getCfg: () => ({}),
      getCurrentMode: () => 'reserved2',
      getSocialV2: () => ({ conversations: new Map() }),
      getBiliClient: () => null,
      getGenericAdapter: () => null,
      safeResolveAgyBinary: () => '',
      applyRoleInjectLimit: (n) => Number(n) || 4000,
      setRoleInjectMaxChars: () => {},
      log: () => {},
    });
    const loaded = guard.loadConfig();
    assert.ok(loaded.qzone, 'loadConfig() must populate cfg.qzone');
    assert.equal(loaded.qzone.enabled, true);
    assert.equal(loaded.qzone.allowAutoSchedulePost, true);
    assert.equal(loaded.qzone.autoPostHour, 21);
    assert.equal(loaded.qzone.autoBrowseEnabled, true);
    assert.equal(loaded.qzone.friendFilterMode, 'whitelist');
    assert.deepEqual(loaded.qzone.friendWhitelist, ['12345678', '87654321']);
    assert.equal(loaded.qzone.interactStrategy, 'like_only');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

test('Issue #198: Qzone list_friend_feeds (HTML/JSON + whitelist fallback), friend filters, seenTids dedup across restarts, and autonomous browse guardrails', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-198-')));
  try {
    // 1) Defaults stay strictly disabled (0 extra requests / 0 tokens by default)
    const defCfg = normalizeQzoneConfig({});
    assert.equal(defCfg.enabled, false);
    assert.equal(defCfg.autoBrowseEnabled, false);
    assert.equal(defCfg.friendFilterMode, 'all');

    // 2) Active hours window supports normal & cross-midnight Beijing windows
    const bjNoon = Date.UTC(2026, 11, 22, 4, 30, 0); // 12:30 Beijing
    const bjLateNight = Date.UTC(2026, 11, 22, 17, 30, 0); // 01:30 Beijing
    assert.equal(isWithinQzoneActiveHours('09:00-23:00', bjNoon), true);
    assert.equal(isWithinQzoneActiveHours('09:00-23:00', bjLateNight), false);
    assert.equal(isWithinQzoneActiveHours('22:00-02:00', bjLateNight), true);

    // 3) Friend filter modes: all / whitelist / blacklist + always skip selfUin
    assert.equal(isQzoneFriendAllowed('10001', { friendFilterMode: 'all' }, '10001'), false);
    assert.equal(isQzoneFriendAllowed('20002', { friendFilterMode: 'all' }, '10001'), true);
    assert.equal(isQzoneFriendAllowed('20002', { friendFilterMode: 'whitelist', friendWhitelist: ['30003'] }, '10001'), false);
    assert.equal(isQzoneFriendAllowed('30003', { friendFilterMode: 'whitelist', friendWhitelist: ['30003'] }, '10001'), true);
    assert.equal(isQzoneFriendAllowed('40004', { friendFilterMode: 'blacklist', friendBlacklist: ['40004'] }, '10001'), false);
    assert.equal(isQzoneFriendAllowed('50005', { friendFilterMode: 'blacklist', friendBlacklist: ['40004'] }, '10001'), true);

    // 4) Parse feeds3_html_more embedded HTML items & exclude selfUin
    const sampleFeedsPayload = {
      code: 0,
      data: {
        data: [
          {
            uin: '10001',
            tid: 'tid_self_skip',
            nickname: '猫猫自己',
            html: '<div class="f-info">自己发的说说应跳过</div>',
          },
          {
            opuin: '20002',
            key: 'tid_friend_a',
            nick: '阿杰',
            abstime: '1766400100',
            html: '<div class="f-info">今晚烤肉太香啦！<img src="' + HTTPS_SCHEME + 'qzonestyle.gtimg.cn/a.jpg"></div>',
          },
          {
            uin: '40004',
            tid: 'tid_blocked_b',
            nickname: '黑名单路人',
            content: '广告动态',
          },
        ],
      },
    };
    const parsedFeeds = parseQzoneFriendFeedsPayload(sampleFeedsPayload, '10001');
    assert.equal(parsedFeeds.length, 2);
    assert.equal(parsedFeeds[0].uin, '20002');
    assert.equal(parsedFeeds[0].tid, 'tid_friend_a');
    assert.equal(parsedFeeds[0].content, '今晚烤肉太香啦！');
    assert.equal(parsedFeeds[0].imageCount, 1);

    // 5) list_friend_feeds + blacklist filter + seenTids persistence + like & comment + sharedMemory sighting
    let liveQCfg = normalizeQzoneConfig({
      enabled: true,
      cookieMode: 'manual',
      manualCookie: 'uin=o10001; p_uin=o10001; p_skey=test_pskey_value_12345;',
      autoBrowseEnabled: true,
      friendFilterMode: 'blacklist',
      friendBlacklist: ['40004'],
      dailyInteractLimit: 10,
    });
    const qzoneApiCalls = [];
    const mockQzFetch = async (url, init = {}) => {
      const u = String(url);
      qzoneApiCalls.push({ url: u, method: init.method || 'GET', body: String(init.body || '') });
      if (u.includes('feeds3_html_more')) {
        return new Response(`_Callback(${JSON.stringify(sampleFeedsPayload)});`, { status: 200 });
      }
      if (u.includes('internal_dolike_app')) {
        return new Response('_Callback({"code":0,"message":"ok"});', { status: 200 });
      }
      if (u.includes('emotion_cgi_re_feeds')) {
        return new Response('_Callback({"code":0,"message":"ok"});', { status: 200 });
      }
      return new Response('_Callback({"code":0,"msglist":[{"tid":"tid_wl_fallback","uin":"30003","name":"白名单挚友","content":"降级轮询说说","created_time":1766400200}]});', { status: 200 });
    };

    const qzClient = createQzoneClient({
      rootDir: tmpDir,
      codeRoot: REPO_ROOT,
      stateDir: tmpDir,
      getConfig: () => liveQCfg,
      fetchImpl: mockQzFetch,
      hasKnownTokenFragment: (s) => String(s || '').includes('SECRET_TOKEN_XYZ'),
    });

    const plazaOut = await qzClient.executeAction({ action: 'list_friend_feeds', count: 5, applyFilter: true }, bjNoon);
    assert.equal(plazaOut.ok, true);
    assert.equal(plazaOut.feeds.length, 1, 'blacklist friend 40004 and self 10001 must be filtered out');
    assert.equal(plazaOut.feeds[0].uin, '20002');
    assert.equal(plazaOut.feeds[0].seen, false);

    // Mark seen, like & comment, verify sensitive comment is rejected by outbound guard
    qzClient.markFeedSeen('tid_friend_a', '20002', bjNoon);
    assert.equal(qzClient.hasSeenFeed('tid_friend_a', '20002', bjNoon), true);

    const badComment = await qzClient.commentFeed({ tid: 'tid_friend_a', targetUin: '20002', content: '泄露 SECRET_TOKEN_XYZ' }, bjNoon);
    assert.equal(badComment.ok, false);
    assert.equal(badComment.reason, 'sensitive_content');

    const okLike = await qzClient.likeFeed({ tid: 'tid_friend_a', targetUin: '20002' }, bjNoon);
    assert.equal(okLike.ok, true);
    const okComment = await qzClient.commentFeed({ tid: 'tid_friend_a', targetUin: '20002', content: '看起来超好吃，流口水啦～' }, bjNoon);
    assert.equal(okComment.ok, true);

    // Reload client from stateDir & rollover to next day: seenTids must still remember 20002:tid_friend_a
    const qzReloaded = createQzoneClient({
      rootDir: tmpDir,
      codeRoot: REPO_ROOT,
      stateDir: tmpDir,
      getConfig: () => liveQCfg,
      fetchImpl: mockQzFetch,
    });
    const nextDayNoon = bjNoon + 24 * 3600_000;
    assert.equal(qzReloaded.hasSeenFeed('tid_friend_a', '20002', nextDayNoon), true, 'seenTids must survive restart & next-day ledger rollover');

    // Whitelist msglist_v6 fallback when feeds3_html_more returns empty
    liveQCfg = normalizeQzoneConfig({
      ...liveQCfg,
      friendFilterMode: 'whitelist',
      friendWhitelist: ['30003'],
    });
    const fallbackClient = createQzoneClient({
      rootDir: tmpDir,
      codeRoot: REPO_ROOT,
      stateDir: tmpDir,
      getConfig: () => liveQCfg,
      fetchImpl: async (url) => {
        if (String(url).includes('feeds3_html_more')) {
          return new Response('_Callback({"code":0,"data":{"data":[]}});', { status: 200 });
        }
        return new Response('_Callback({"code":0,"msglist":[{"tid":"tid_wl_fallback","uin":"30003","name":"白名单挚友","content":"降级轮询说说","created_time":1766400200}]});', { status: 200 });
      },
    });
    const fbRes = await fallbackClient.listFriendFeeds({ count: 5, applyFilter: true }, bjNoon);
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.source, 'msglist_fallback');
    assert.equal(fbRes.feeds.length, 1);
    assert.equal(fbRes.feeds[0].tid, 'tid_wl_fallback');

    // SharedMemory public sighting integration check
    const sm = createSharedMemoryStore({
      filePath: path.join(tmpDir, 'shared-memory.json'),
      getConfig: () => ({ enabled: true, allowCatWritePublic: true, maxEntries: 50 }),
    });
    sm.upsert({
      content: '刷空间看到阿杰去吃烤肉了',
      visibility: 'public',
      category: 'qzone',
      source: 'qzone_plaza',
      pinned: false,
      canWriteOwner: false,
    });
    const pubItems = sm.query({ canReadOwner: false, visibility: 'public' }).items;
    assert.equal(pubItems.length, 1);
    assert.equal(pubItems[0].category, 'qzone');
    assert.equal(sm.query({ category: 'group_fun' }).totalVisible, 0);
    assert.match(pubItems[0].content, /阿杰去吃烤肉/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});
