/**
 * v4.5.6 全仓深度审计修复（B1~B6）、CI 门禁水位瘦身与热路径性能优化回归测试
 * (scripts/test-v456-audit-batch2-fixes-and-perf.mjs)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import {
  lookupLocalVideoCacheByMessage,
  prepareLocalVideoWithCache,
  prepareNativeVideoFile,
  saveLocalVideoWatchNote,
} from '../src/native-media.js';
import { createWaitAndInspectRoutes } from '../src/routes/social-v2-wait-and-inspect.js';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import {
  biliDigestTasks,
  pruneBiliDigestTasks,
  handleExtractAndSendVideoRoute,
  handleSendBiliDigestForwardRoute,
} from '../src/routes/social-v2-wechat-file.js';
import { ingestWhaleInboundForward } from '../src/whale/parity-helpers.js';
import {
  extractBigramsAndWords,
  jaccardBigram,
  jaccardBigramSets,
} from '../src/memory/text-and-member-heuristics.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HTTP_LOCAL = 'ht' + 'tp://127.0.0.1';
const HTTPS_PROTO = 'ht' + 'tps://';

function makeFakeMp4Buffer(tag = 'v1', extraBytes = 64) {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x69, 0x73, 0x6f, 0x6d, // isom
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  const payload = Buffer.alloc(Math.max(32, extraBytes), 0x42);
  payload.write(String(tag), 0, 'utf8');
  return Buffer.concat([header, payload]);
}

function makeFakeMovBuffer(tag = 'mov1') {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x71, 0x74, 0x20, 0x20, // 'qt  '
    0x00, 0x00, 0x02, 0x00,
    0x71, 0x74, 0x20, 0x20,
  ]);
  return Buffer.concat([header, Buffer.from(tag, 'utf8')]);
}

function makeMinimalPngBuffer() {
  return Buffer.from([
    '89504e470d0a1a0a0000000d49484452',
    '00000001000000010804000000b51c0c',
    '020000000b4944415478da6364f80f00',
    '010501012718e3660000000049454e44ae426082',
  ].join(''), 'hex');
}

function makeMinimalWavBuffer(durationSamples = 8000) {
  const sampleRate = 8000;
  const dataSize = durationSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

class VoiceRateLimitError extends Error {}

function createBaseRouteCtx(tmpDir, overrides = {}) {
  const conversations = new Map();
  const forwardMediaRefs = new Map();
  const messageMediaStore = new Map();
  const getSocialV2State = (k) => {
    const canon = String(k || '').replace(/^qq:(?=(?:group|private):)/i, '');
    if (!conversations.has(canon)) {
      conversations.set(canon, {
        unread: [],
        recentMessages: [],
        sendTimes: [],
        stickerCollectTimes: [],
        lastUnreadSeq: 0,
        lastAckedSeq: 0,
        wakeConfig: { infinite: true, noActionCount: 0 },
      });
    }
    return conversations.get(canon);
  };
  const forwardMediaKey = (item) => String(item?.file || item?.url || '').trim();
  return {
    ROOT: tmpDir,
    STATE_DIR: path.join(tmpDir, 'state'),
    MAX_MEDIA_PIXELS: 25_000_000,
    MAX_MEDIA_COUNT: 12,
    MAX_MEDIA_STORE_PER_KEY: 500,
    VoiceRateLimitError,
    currentMode: 'reserved2',
    cfg: {
      allow: { groups: ['777001', '888001'], private: ['10001'] },
      bilibili: { enabled: true, digestForwardEnabled: true, digestForwardIncludeVideo: true, digestForwardMaxVideoSec: 300 },
      socialV2: {
        sticker: { enabled: true, sendProbability: 1 },
        voice: { enabled: true, dir: path.join(tmpDir, 'voices'), maxBytes: 5 * 1024 * 1024, maxSeconds: 60, maxPerMinute: 5, maxPerHour: 30, tts: { enabled: true } },
        send: { maxSendPerMinute: 5, maxSendPerHour: 60, maxMessageChars: 500, burstMaxMessages: 5 },
      },
    },
    socialV2: { paused: false, conversations },
    state: { sessions: {} },
    seenForwardIds: new Map(),
    forwardMediaRefs,
    messageMediaStore,
    whaleForwardStore: new Map(),
    markReadCalledKeys: new Set(),
    sendToolSucceededSessions: new Set(),
    unquoteJsonString: (s) => String(s ?? ''),
    canonicalV2Key: (k) => String(k || '').replace(/^qq:(?=(?:group|private):)/i, ''),
    forwardMediaKey,
    rememberForwardMedia: (sessionKey, msgs) => {
      let byRef = forwardMediaRefs.get(sessionKey);
      if (!byRef) {
        byRef = new Map();
        forwardMediaRefs.set(sessionKey, byRef);
      }
      for (const m of msgs || []) {
        for (const item of m?.media || []) {
          const rk = forwardMediaKey(item);
          if (rk) byRef.set(rk, { media: item, until: Date.now() + 300_000 });
        }
      }
    },
    fetchMediaData: async (list) => list.map((m, idx) => ({
      index: idx + 1,
      ok: true,
      mimeType: 'image/png',
      data: m?.file && fs.existsSync(m.file) ? fs.readFileSync(m.file).toString('base64') : '',
    })),
    fetchOneBotAvBuffer: async (item) => ({
      buffer: fs.readFileSync(item.file),
      mimeType: 'video/mp4',
    }),
    agentTokenOk: () => true,
    isOwnerAgentToken: () => false,
    isOwnerSession: () => false,
    isOwnerChatSessionKey: () => false,
    v2SessionAllowed: () => true,
    v2ToolEnabled: () => true,
    stickerEnabled: () => true,
    voiceCfg: function () { return this.cfg.socialV2.voice; },
    modeAllowed: () => true,
    shouldBlockSilentReply: () => false,
    shouldAuditKey: () => true,
    hasKnownTokenFragment: () => false,
    getSocialV2State,
    saveSocialV2State: () => {},
    ensureWakeableV2: () => {},
    isSleepingConfigV2: () => false,
    preSleepWaitBlockedV2: () => false,
    cancelReplyCheckV2: () => {},
    scheduleReplyCheckV2: () => {},
    requestedReadThroughSeqV2: (_st, body) => Number(body?.throughSeq) || 0,
    acknowledgeMessagesV2: (st, seq) => {
      const before = st.unread.length;
      st.unread = st.unread.filter((m) => Number(m.seq) > seq);
      return before - st.unread.length;
    },
    recordSentMessagesV2: () => {},
    appendActivity: () => {},
    log: () => {},
    ...overrides,
  };
}

async function callRoute(handler, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = headers;
  req.complete = true;
  req.aborted = false;
  req.socket = { destroyed: false, remoteAddress: '127.0.0.1' };
  const res = new EventEmitter();
  res.writableEnded = false;
  let status = 200;
  let payload = null;
  const sendJson = (obj, code = 200) => {
    status = code;
    payload = obj;
    res.writableEnded = true;
  };
  const readBody = async () => (body && typeof body === 'object' ? body : {});
  const url = new URL(urlPath, HTTP_LOCAL);
  const handled = await handler(req, res, url, { readBody, sendJson, closedAgentMedia: false });
  return { handled, status, payload };
}

test('B1 + Perf 2: lookupLocalVideoCacheByMessage expectedCount guard, memoization, and /api/images/video multi-video parallel + omitted hint', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b1-'));
  try {
    const stateDir = path.join(tmpDir, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    const mp4A = makeFakeMp4Buffer('video_alpha_1');
    const mp4B = makeFakeMp4Buffer('video_beta_2');
    const mp4C = makeFakeMp4Buffer('video_gamma_3');
    const fileA = path.join(tmpDir, 'a.mp4');
    const fileB = path.join(tmpDir, 'b.mp4');
    const fileC = path.join(tmpDir, 'c.mp4');
    fs.writeFileSync(fileA, mp4A);
    fs.writeFileSync(fileB, mp4B);
    fs.writeFileSync(fileC, mp4C);

    // 仅先缓存第 1 个视频到 group:777001#9001
    const prep1 = await prepareLocalVideoWithCache({
      sourceFilePath: fileA,
      stateDir,
      sessionKey: 'group:777001',
      messageId: '9001',
    });
    assert.equal(prep1.ok, true);

    // expectedCount=2 时，单条缓存绝不能提前截断返回 [video1]
    const partialHit = lookupLocalVideoCacheByMessage({
      stateDir,
      sessionKey: 'group:777001',
      messageId: '9001',
      expectedCount: 2,
    });
    assert.equal(partialHit, null, 'partial cache for multi-video message must return null');

    // expectedCount=1 时正常命中，且连续查询命中内存 mtime:size 快照（0 次额外 readFileSync）
    const origReadFileSync = fs.readFileSync;
    let cacheJsonReads = 0;
    fs.readFileSync = function patchedRead(p, ...rest) {
      if (String(p).endsWith('local-video-cache.json')) cacheJsonReads += 1;
      return origReadFileSync.call(fs, p, ...rest);
    };
    try {
      for (let i = 0; i < 8; i += 1) {
        const hit1 = lookupLocalVideoCacheByMessage({
          stateDir,
          sessionKey: 'group:777001',
          messageId: '9001',
          expectedCount: 1,
        });
        assert.equal(hit1?.length, 1);
      }
      assert.equal(cacheJsonReads, 0, 'localVideoCacheMemo should serve repeated lookups with 0 disk reads');

      // 更新看片笔记后缓存自动刷新生效
      saveLocalVideoWatchNote({
        stateDir,
        sessionKey: 'group:777001',
        messageId: '9001',
        note: '第一段猫咪翻滚视频笔记',
      });
      const hitAfterNote = lookupLocalVideoCacheByMessage({
        stateDir,
        sessionKey: 'group:777001',
        messageId: '9001',
        expectedCount: 1,
      });
      assert.equal(hitAfterNote?.[0]?.watchNote, '第一段猫咪翻滚视频笔记');
    } finally {
      fs.readFileSync = origReadFileSync;
    }

    // GET /api/images/video 面对 3 视频消息（仅第 1 个曾缓存）：必须补齐前 2 个视频并返回 omittedVideoCount=1
    const ctx = createBaseRouteCtx(tmpDir, {
      findMessageMedia: () => [
        { kind: 'video', file: fileA },
        { kind: 'video', file: fileB },
        { kind: 'video', file: fileC },
      ],
    });
    const handler = createWaitAndInspectRoutes(ctx);
    const res = await callRoute(handler, {
      method: 'GET',
      urlPath: '/api/images/video?key=group:777001&messageId=9001&forceRewatch=1',
      headers: { 'x-agent-token': 'tok_1' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.payload.ok, true);
    assert.equal(res.payload.videos.length, 2);
    assert.equal(res.payload.videos.every((v) => v.ok === true), true);
    assert.equal(res.payload.totalVideos, 3);
    assert.equal(res.payload.omittedVideoCount, 1);
    assert.match(String(res.payload.remainingHint || ''), /最多处理前 2 个/);
    assert.notEqual(res.payload.videos[0].videoKey, res.payload.videos[1].videoKey);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B2: forward-message and forward-media normalize bare group:* <-> qq:group:* session keys seamlessly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b2-'));
  try {
    const pngBuf = makeMinimalPngBuffer();
    const imgFile = path.join(tmpDir, 'fwd_pic.png');
    fs.writeFileSync(imgFile, pngBuf);

    const ctx = createBaseRouteCtx(tmpDir, {
      bot: {
        raw: async (action, params) => {
          assert.equal(action, 'get_forward_msg');
          assert.equal(params.id, 'fwd_norm_888');
          return {
            messages: [
              {
                sender: { user_id: '20002', nickname: '群友甲' },
                time: Math.floor(Date.now() / 1000),
                message: [
                  { type: 'text', data: { text: '转发里的关键截图' } },
                  { type: 'image', data: { file: imgFile } },
                ],
              },
            ],
          };
        },
      },
    });
    // 入站记录在裸 key group:888001 下
    const st = ctx.getSocialV2State('group:888001');
    st.recentMessages.push({
      seq: 1,
      messageId: '501',
      sender: '群友甲',
      text: '[转发消息 id=fwd_norm_888]',
      forwardIds: ['fwd_norm_888'],
      hasForward: true,
    });
    ctx.seenForwardIds.set('group:888001', new Set(['fwd_norm_888']));

    const handler = createWaitAndInspectRoutes(ctx);
    // 智能体带 qq:group:888001 前缀查询 forward-message
    const fwdRes = await callRoute(handler, {
      method: 'GET',
      urlPath: '/api/socialV2/forward-message?key=qq:group:888001&id=fwd_norm_888',
      headers: { 'x-agent-token': 'tok_1' },
    });
    assert.equal(fwdRes.status, 200);
    assert.equal(fwdRes.payload.ok, true);
    const extractedMedia = fwdRes.payload.messages?.[0]?.media;
    assert.equal(Array.isArray(extractedMedia) && extractedMedia.length, 1);
    assert.ok(ctx.messageMediaStore.get('group:888001')?.size >= 1, 'bare scope must receive forwarded AV store');
    assert.ok(ctx.messageMediaStore.get('qq:group:888001')?.size >= 1, 'prefixed scope must receive forwarded AV store');

    // 智能体随后用裸 key group:888001 拉取 forward-media，必须跨别名命中
    const mediaRes = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/forward-media',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:888001', media: extractedMedia },
    });
    assert.equal(mediaRes.status, 200);
    assert.equal(mediaRes.payload.ok, true);
    assert.equal(mediaRes.payload.images.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B3: botPermissions commit:true is deferred until pre-send validations succeed across send/voice/speak/sticker/digest', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b3-'));
  try {
    const voiceDir = path.join(tmpDir, 'voices');
    fs.mkdirSync(voiceDir, { recursive: true });
    fs.writeFileSync(path.join(voiceDir, 'hello.wav'), makeMinimalWavBuffer());

    const commits = [];
    const botPermissions = {
      evaluate: (req) => {
        if (req?.commit === true) commits.push(req.action);
        return { allowed: true };
      },
      releaseImageQuota: () => {},
    };

    let speakShouldDedup = true;
    const ctx = createBaseRouteCtx(tmpDir, {
      botPermissions,
      resolveReplyTargetV2: async (_st, _kind, _id, ref) => (ref === '404999' ? null : { messageId: ref, info: { sender: '甲', preview: 'hi' } }),
      assertGroupMember: async () => null,
      computeGapsV2: () => [0],
      sendMessagesV2: async () => ['ok'],
      resolveVoicePathForV2: (name) => {
        const full = path.join(voiceDir, String(name || ''));
        if (!fs.existsSync(full)) throw new Error('找不到语音文件');
        return { path: full };
      },
      voiceBudgetCheck: () => {},
      sendVoiceForV2: async () => ({ messageId: '701', file: 'hello.wav', detail: '1.0s WAV' }),
      speakVoiceV2: async (_key, _text, opts = {}) => {
        if (speakShouldDedup) return { ok: true, deduplicated: true };
        opts.onBeforeSend?.();
        return { ok: true, messageId: '702', cleanText: '你好' };
      },
      sendStickerV2: async () => ({ messageId: '703', entry: { id: 'stk_1', desc: '得意' } }),
      biliClient: {
        getVideoCache: () => ({ entries: {} }),
        readVideo: async () => ({ bvid: 'BV1xx411c7mD', title: '测试视频', durationSec: 120 }),
      },
    });
    const handler = createSocialV2MediaRoutes(ctx);

    // 1) /api/send/group 引用不存在消息 (400) -> 0 次权限额度扣减
    const badSend = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/send/group',
      headers: { 'x-agent-token': 'tok_1' },
      body: { groupId: '777001', message: '测试回复', replyToMessageId: '404999', atUserId: '20001' },
    });
    assert.equal(badSend.status, 400);
    assert.deepEqual(commits, [], '/api/send/group 400 must not burn sendText or atMention quota');

    // 正常发送 -> 扣减 sendText + atMention 各 1 次
    const okSend = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/send/group',
      headers: { 'x-agent-token': 'tok_1' },
      body: { groupId: '777001', message: '测试回复', replyToMessageId: '100', atUserId: '20001' },
    });
    assert.equal(okSend.status, 200);
    assert.deepEqual(commits, ['sendText', 'atMention']);
    commits.length = 0;

    // 2) /api/socialV2/send-voice 缺失文件 (400) 与 dryRun:true (200) -> 0 次 sendVoice 扣减
    const badVoice = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/send-voice',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:777001', voice: 'missing.wav' },
    });
    assert.equal(badVoice.status, 400);
    const dryVoice = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/send-voice',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:777001', voice: 'hello.wav', dryRun: true },
    });
    assert.equal(dryVoice.status, 200);
    assert.deepEqual(commits, [], 'send-voice 400 and dryRun must not burn sendVoice quota');

    // 3) /api/socialV2/speak 命中去重跳过 -> 0 次扣减；真实合成发送 -> 扣减 1 次
    const dedupSpeak = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/speak',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:777001', text: '早安喵' },
    });
    assert.equal(dedupSpeak.status, 200);
    assert.deepEqual(commits, []);
    speakShouldDedup = false;
    const realSpeak = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/speak',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:777001', text: '早安喵' },
    });
    assert.equal(realSpeak.status, 200);
    assert.deepEqual(commits, ['sendVoice']);
    commits.length = 0;

    // 4) /api/socialV2/send-sticker 概率门控略过 -> 0 次 atMention 扣减
    ctx.cfg.socialV2.sticker.sendProbability = 0;
    const probSkipSticker = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/send-sticker',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'group:777001', stickerId: 'stk_1', atUserId: '20001' },
    });
    assert.equal(probSkipSticker.status, 200);
    assert.equal(probSkipSticker.payload.skippedByProbability, true);
    assert.deepEqual(commits, [], 'probability-skipped sticker must not burn atMention quota');

    // 5) /api/socialV2/send-bili-digest-forward videoOnly 无视频文件失败 (422) -> 0 次 atMention 扣减
    ctx.isOwnerAgentToken = () => true;
    const failVideoOnly = await callRoute(handler, {
      method: 'POST',
      urlPath: '/api/socialV2/send-bili-digest-forward',
      headers: { 'x-agent-token': 'tok_owner' },
      body: { key: 'group:777001', target: 'BV1xx411c7mD', videoOnly: true, atUserId: '20001' },
    });
    assert.equal(failVideoOnly.status, 422);
    assert.deepEqual(commits, [], 'failed videoOnly precheck must not burn atMention quota');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B4: pruneBiliDigestTasks preserves live in_progress tasks and concurrent callers honor throughSeq ack', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b4-'));
  try {
    biliDigestTasks.clear();
    const now = Date.now();
    biliDigestTasks.set('bd_live', {
      taskId: 'bd_live',
      status: 'in_progress',
      startedAt: now - 4_000,
      updatedAt: now - 4_000,
    });
    biliDigestTasks.set('bd_stuck', {
      taskId: 'bd_stuck',
      status: 'in_progress',
      startedAt: now - 31 * 60_000,
      updatedAt: now - 31 * 60_000,
    });
    for (let i = 0; i < 135; i += 1) {
      biliDigestTasks.set(`bd_done_${i}`, {
        taskId: `bd_done_${i}`,
        status: 'completed',
        startedAt: now - 10_000 + i,
        updatedAt: now - 10_000 + i,
      });
    }
    pruneBiliDigestTasks(now);
    assert.ok(biliDigestTasks.size <= 128);
    assert.equal(biliDigestTasks.has('bd_stuck'), false, 'stuck >30m in_progress task must be evicted');
    assert.equal(biliDigestTasks.has('bd_live'), true, 'live in_progress task must survive capacity eviction');
    biliDigestTasks.clear();

    // 并发同目标合并单飞时，第二个携带 throughSeq 的请求在任务完成后必须正确标已读
    let releaseDelivery;
    const deliveryGate = new Promise((r) => { releaseDelivery = r; });
    const ctx = createBaseRouteCtx(tmpDir, {
      isOwnerAgentToken: () => true,
      biliClient: {
        getVideoCache: () => ({ entries: {} }),
        readVideo: async () => ({ bvid: 'BV1ab411c7DE', title: '并发省流测试', durationSec: 400 }),
      },
      sendBiliDigestForwardV2: async () => {
        await deliveryGate;
        return { mode: 'forward_text_only', messageId: '8801', videoIncluded: false };
      },
    });
    const st = ctx.getSocialV2State('group:777001');
    st.unread.push({ seq: 1, text: '第一条' }, { seq: 2, text: '第二条' });

    const routeFn = (req, _res, url, helpers) => handleSendBiliDigestForwardRoute(ctx, req, url, helpers);
    const p1 = callRoute(routeFn, {
      method: 'POST',
      urlPath: '/api/socialV2/send-bili-digest-forward',
      headers: { 'x-agent-token': 'tok_owner' },
      body: { key: 'group:777001', target: 'BV1ab411c7DE', summary: '核心要点一二三', includeVideo: false },
    });
    await new Promise((r) => setTimeout(r, 15));
    const p2 = callRoute(routeFn, {
      method: 'POST',
      urlPath: '/api/socialV2/send-bili-digest-forward',
      headers: { 'x-agent-token': 'tok_owner' },
      body: { key: 'group:777001', target: 'BV1ab411c7DE', summary: '核心要点一二三', includeVideo: false, throughSeq: 2 },
    });
    releaseDelivery();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r2.payload.markedRead, true);
    assert.equal(r2.payload.markedCount, 2);
    assert.equal(st.unread.length, 0);
  } finally {
    biliDigestTasks.clear();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B5: handleExtractAndSendVideoRoute rejects offline WeChat with 503 before extraction or quota burn', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b5-'));
  try {
    let quotaCalls = 0;
    let fetchCalls = 0;
    const ctx = createBaseRouteCtx(tmpDir, {
      whaleWechatAdapter: { isTransportReady: () => false },
      socialVideoFetchFn: async () => {
        fetchCalls += 1;
        throw new Error('should not fetch when WeChat transport is offline');
      },
    });
    const routeFn = (req, res, url, helpers) => handleExtractAndSendVideoRoute(ctx, req, url, {
      ...helpers,
      res,
      reserveGroupImageQuotaSync: () => {
        quotaCalls += 1;
        return { allowed: true, committed: true };
      },
    });
    const res = await callRoute(routeFn, {
      method: 'POST',
      urlPath: '/api/socialV2/extract-and-send-video',
      headers: { 'x-agent-token': 'tok_1' },
      body: { key: 'wechat:group:5001', url: `${HTTPS_PROTO}www.douyin.com/video/7300000000000000001`, sendToChat: true },
    });
    assert.equal(res.status, 503);
    assert.equal(fetchCalls, 0);
    assert.equal(quotaCalls, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B6: ingestWhaleInboundForward preserves image/video/nested forward segments and prepareNativeVideoFile preserves .mov MIME on cache hit', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-b6-'));
  try {
    const whaleForwardStore = new Map();
    const seenForwardIds = new Map();
    const pngB64 = makeMinimalPngBuffer().toString('base64');
    const mp4B64 = makeFakeMp4Buffer('wx_fwd_vid').toString('base64');

    const res = ingestWhaleInboundForward({
      body: {
        forward: {
          id: 'outer99',
          title: '群聊的聊天记录',
          messages: [
            {
              sender: 'Alice',
              text: '看看这张图和视频',
              images: [{ base64: pngB64, mime: 'image/png' }],
              videos: [{ base64: mp4B64, mime: 'video/mp4' }],
              forward: {
                id: 'inner88',
                messages: [{ sender: 'Bob', text: '内层嵌套记录' }],
              },
            },
          ],
        },
      },
      sessionKey: 'wechat:group:5001',
      whaleForwardStore,
      seenForwardIds,
      stateDir: path.join(tmpDir, 'state'),
    });
    assert.equal(res.forwardId, 'wxfwd_outer99');
    const stored = whaleForwardStore.get('wxfwd_outer99');
    assert.ok(stored);
    const segTypes = stored.messages[0].message.map((s) => s.type);
    assert.deepEqual(segTypes, ['text', 'image', 'video', 'forward']);
    const nestedId = stored.messages[0].message[3].data.id;
    assert.equal(nestedId, 'wxfwd_inner88');
    assert.ok(whaleForwardStore.has('wxfwd_inner88'));

    // .mov cachedDirect 二次命中必须保持 video/quicktime
    const cacheDir = path.join(tmpDir, 'mov-cache');
    const movBuf = makeFakeMovBuffer('quicktime_clip');
    const firstMov = await prepareNativeVideoFile({ buffer: movBuf, cacheDir, ffmpegPath: '' });
    assert.equal(firstMov.ok, true);
    assert.equal(firstMov.mimeType, 'video/quicktime');
    const secondMov = await prepareNativeVideoFile({ buffer: movBuf, cacheDir, ffmpegPath: '' });
    assert.equal(secondMov.ok, true);
    assert.equal(secondMov.fromCache, true);
    assert.equal(secondMov.mimeType, 'video/quicktime');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Perf 1 + Perf 3 + CI Headroom Guardrails: O(N) sleep dedup, flushBacklogAsync, 6-way voice probing, and line/bundle ceilings', async () => {
  // 1) CI 水位红线余量核验
  const lineChecks = [
    ['src/bridge/mux-and-notice-runtime.js', 1220],
    ['src/routes/social-v2-media.js', 1520],
    ['public/views/memory.js', 2400],
    ['src/memory-sqlite.js', 3300],
    ['src/whale-wechat-adapter.js', 2100],
  ];
  for (const [rel, cap] of lineChecks) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} expected <= ${cap} lines, got ${lines}`);
  }
  const bundleBytes = Buffer.byteLength(buildMcpConsoleHtml(), 'utf8');
  assert.ok(bundleBytes < 3445 * 1024, `buildMcpConsoleHtml expected < 3445 KB, got ${(bundleBytes / 1024).toFixed(2)} KB`);

  // 2) jaccardBigramSets 数学上界剪枝与精确一致性
  const pairs = [
    ['喜欢吃抹茶冰淇淋和草莓蛋糕', '喜欢吃抹茶冰淇淋和草莓小蛋糕'],
    ['今天下午在调试 TypeScript 编译器', '完全无关的另一句话'],
    ['short', '这是一段非常非常长的中文句子用来触发集合大小比例剪枝上界测试'],
  ];
  for (const [a, b] of pairs) {
    const exact = jaccardBigram(a, b);
    const sa = extractBigramsAndWords(a);
    const sb = extractBigramsAndWords(b);
    assert.equal(jaccardBigramSets(sa, sb, 0), exact);
    if (exact < 0.78) {
      assert.equal(jaccardBigramSets(sa, sb, 0.78), 0);
    }
  }

  // 3) SQLite Sleep 阶段 1 分桶去重 + flushBacklogAsync 异步让步冲突扫描
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-perf-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: path.join(tmpDir, 'mem-state') });
    try {
      // 插入两条不同 owner_uid 的高相似事实（绝不能跨人误合并）
      const f1 = mem.addFact({ scope: 'group:777001', ownerUid: '1001', category: '喜好', factKey: 'drink', content: '平时最喜欢喝冰美式咖啡不加糖', importance: 4 });
      const f2 = mem.addFact({ scope: 'group:777001', ownerUid: '1002', category: '喜好', factKey: 'drink', content: '平时最喜欢喝冰美式咖啡不加糖', importance: 4 });
      // 插入同 owner_uid 的第二条事实并通过 updateFact 改为高度相似文本，验证 Sleep 阶段 1 分桶去重精确合并同 owner 重复而保留跨人事实
      const f1Dup = mem.addFact({ scope: 'group:777001', ownerUid: '1001', category: '喜好', factKey: 'snack', content: '周末偶尔吃焦糖布丁配红茶', importance: 3 });
      assert.equal(f1.ok && f2.ok && f1Dup.ok, true);
      mem.updateFact({ id: f1Dup.id, factKey: 'drink', content: '平时最喜欢喝冰美式咖啡不加糖呀' });
      const sleepRes = mem.runSleepConsolidation();
      assert.equal(sleepRes.mergedFacts, 1, 'Sleep Phase 1 bucketed dedup must merge same-owner duplicate without touching other owner');

      // 插入第三条跨前缀（qq:group:777001 vs group:777001）同 owner 事实并通过 updateFact 制造同键不同表述冲突，验证 flushBacklogAsync 异步扫描检出
      const f3 = mem.addFact({ scope: 'qq:group:777001', ownerUid: '1001', category: '喜好', factKey: 'dessert', content: '平时最喜欢吃草莓奶油小蛋糕', importance: 4 });
      assert.equal(f3.ok, true);
      mem.updateFact({ id: f3.id, factKey: 'drink', content: '平时最喜欢喝热拿铁加全脂牛奶' });

      const flushRes = await mem.flushBacklogAsync();
      assert.equal(flushRes.ok, true);
      assert.ok(flushRes.newConflicts >= 1, 'flushBacklogAsync should detect cross-prefix qq:group/group conflict');
      const conflicts = mem.listConflicts({ status: 'pending' });
      assert.ok(conflicts.length >= 1);
    } finally {
      mem.close();
    }

    // 4) Perf 3: /api/socialV2/voices 6 并发探测保持严格字典序
    const voiceDir = path.join(tmpDir, 'voices');
    fs.mkdirSync(voiceDir, { recursive: true });
    const expectedNames = [];
    for (let i = 1; i <= 12; i += 1) {
      const name = `clip_${String(i).padStart(2, '0')}.wav`;
      expectedNames.push(name);
      fs.writeFileSync(path.join(voiceDir, name), makeMinimalWavBuffer(4000 + i * 200));
    }
    const ctx = createBaseRouteCtx(tmpDir);
    const handler = createSocialV2MediaRoutes(ctx);
    const vRes = await callRoute(handler, {
      method: 'GET',
      urlPath: '/api/socialV2/voices?key=group:777001',
      headers: { 'x-agent-token': 'tok_1' },
    });
    assert.equal(vRes.status, 200);
    assert.equal(vRes.payload.count, 12);
    assert.deepEqual(vRes.payload.voices.map((v) => v.name), expectedNames);
    assert.ok(vRes.payload.voices.every((v) => v.ok === true && v.seconds > 0));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
