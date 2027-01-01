import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyGroupSendError,
  createConfirmedGroupMessageRegistry,
  extractGroupMessageFingerprint,
  matchRecoveredGroupHistory,
  probeGroupSendRecovery,
} from '../src/onebot/group-send-recovery.js';
import { alignStreamedTailBubbles } from '../src/bridge/reply-delivery.js';
import { computeTurnReadOnlyLeaseMs, evaluateScopedMcpAccess } from '../src/v2-hybrid-speedup.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { AgyApiClient } from '../src/agy-client.js';
import {
  evaluatePrivateCompactDecision,
  buildExtendedPrivateHandover,
} from '../src/agy/private-compact.js';
import {
  computePartitionCropRect,
  validateVisionDecodeBudget,
  createMediaDeadlineTracker,
  createMediaAnalysisCache,
  resolveExplicitImageReferences,
  computeImageTimeouts,
} from '../src/media/compact-preview-and-budget.js';
import {
  createTtsCredentialPool,
  buildIsolatedTtsCacheKey,
  cleanAndBoundTtsText,
  readBoundedRegularFileSync,
  reduceTurnDeliveryState,
} from '../src/voice/tts-pool-and-safety.js';
import {
  createBiliAutoShareQueue,
  searchSearxng,
  formatBoundedSearchJson,
  evaluateReverseImageSearchAccess,
  validateVoiceCaptionPair,
  resolveEffectiveTurnCapabilities,
  isShortMusicRequest,
} from '../src/p2-enhancements.js';
import { sniffOptionalChatToolIntents } from '../src/optional-chat-tool-intents.js';

import { describe, it } from 'node:test';
import './fixtures/specialist-tests.mjs';
import http from 'node:http';
import { proxyAwareFetch } from '../src/system-proxy.js';
import { registerCacheStorageTests } from './fixtures/cache-storage-tests.mjs';
import { registerSerpApiTests } from './fixtures/serpapi-tests.mjs';
import { registerQuotaTests } from './fixtures/serpapi-quota-tests.mjs';
import { classifyDrawing, imageSearchTransport } from '../src/reverse-image-routing.js';
import { lensRequestPolicy, searchGoogleLens } from '../src/google-lens.js';
import { GoogleWebDetectionError, searchGoogleWeb } from '../src/google-web-detection.js';
import { createReverseImageRoutes, readReverseImageSettings } from '../src/reverse-image-settings.js';
import { createReverseImageSearch } from '../src/bridge/reverse-image-search.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';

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

console.log('=== 20 项上游生产优化提案行为回归测试 (P0/P1/P2) ===');

await test('P0-01: 群消息 241 回查去重：120/110 永久优先、指纹归一与有界已确认 ID 集合', async () => {
  assert.equal(classifyGroupSendError({ retcode: 120, message: 'muted' }), 'permanent');
  assert.equal(classifyGroupSendError({ retcode: 110, message: 'kicked' }), 'permanent');
  assert.equal(classifyGroupSendError({ message: 'PbSendMsg result=241' }), 'ambiguous');
  assert.equal(classifyGroupSendError({ message: 'delivery was not confirmed' }), 'ambiguous');

  const fp1 = extractGroupMessageFingerprint('[CQ:reply,id=55]你好&#91;猫猫&#93;\r\n');
  const fp2 = extractGroupMessageFingerprint([{ type: 'reply', data: { id: '55' } }, { type: 'text', data: { text: '你好[猫猫]' } }]);
  assert.equal(fp1.text, fp2.text);
  assert.equal(fp1.replyId, '55');

  const reg = createConfirmedGroupMessageRegistry();
  const now = Date.now();
  const history = [
    { user_id: '1000', message_id: '9001', time: Math.floor(now / 1000), message: '你好[猫猫]' },
  ];
  const hit1 = await probeGroupSendRecovery({
    groupId: '888',
    sentMessage: '你好[猫猫]',
    startedAtMs: now - 500,
    getSelfId: () => '1000',
    fetchHistory: async () => ({ messages: history }),
    registry: reg,
    config: { delaysMs: [10], probeTimeoutMs: 1000 },
    sleepImpl: async () => {},
  });
  assert.equal(hit1?.message_id, '9001');
  assert.equal(hit1?.recovered, true);

  // 相同正文再次回查不能重复消费已确认的 9001
  const hit2 = matchRecoveredGroupHistory({
    historyMessages: history,
    selfId: '1000',
    groupId: '888',
    sentMessage: '你好[猫猫]',
    startedAtMs: now - 500,
    nowMs: now,
    registry: reg,
  });
  assert.equal(hit2, null);
});

await test('P0-02: 流式尾段续发：按实际 sentTexts 顺序对齐，兼容前插新段与有意重复短句', () => {
  const aligned1 = alignStreamedTailBubbles(['前插一句', '第一句', '第二句'], ['第一句'], 1);
  assert.deepEqual(aligned1, ['前插一句', '第二句']);

  const aligned2 = alignStreamedTailBubbles(['哈哈', '哈哈', '收尾'], ['哈哈'], 1);
  assert.deepEqual(aligned2, ['哈哈', '收尾']);
});

await test('P0-03: 群工具授权有效期：对齐回合超时 + auto 无租约受管群默认只读兜底', () => {
  const leaseMs = computeTurnReadOnlyLeaseMs({ agy: { turnTimeoutMs: 600_000 } });
  assert.ok(leaseMs >= 660_000, `期望租约 >= 660000ms，实际 ${leaseMs}`);

  const denied = evaluateScopedMcpAccess({
    boundKey: 'qq:group:12345',
    requestedKey: 'qq:group:12345',
    toolName: 'qq_send_message',
    scopedReadOnlyMcp: 'auto',
    turnPolicy: null,
    denyWritesWithoutLease: true,
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'scoped_mcp_readonly_enforced');

  // 私聊不受群只读无租约兜底影响
  const privOk = evaluateScopedMcpAccess({
    boundKey: 'qq:private:10001',
    requestedKey: 'qq:private:10001',
    toolName: 'qq_send_message',
    scopedReadOnlyMcp: 'auto',
    turnPolicy: null,
    denyWritesWithoutLease: true,
  });
  assert.equal(privOk.allowed, true);
});

await test('P0-04: 记忆开关与手账会话隔离：共享记忆关闭拒绝写入、群聊手账不串入他群或私聊', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p0-04-'));
  try {
    const shared = createSharedMemoryStore({
      filePath: path.join(tmpDir, 'shared.json'),
      getConfig: () => ({ enabled: false, allowDesktopWrite: true }),
    });
    const up = shared.upsert({ content: '测试关闭时不写入', visibility: 'owner', canWriteOwner: true });
    assert.equal(up.ok, false);
    assert.equal(up.reason, 'shared_memory_disabled');

    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    mem.addRoleDiaryEntry({ roleName: '猫猫', scope: 'qq:group:111', userId: '2001', entry: '群111的专属秘密' });
    mem.addRoleDiaryEntry({ roleName: '猫猫', scope: 'qq:group:222', userId: '2001', entry: '群222的专属秘密' });

    const lines111 = mem.buildRoleBondPromptLines({ roleName: '猫猫', scope: 'qq:group:111', userId: '', isPrivate: false });
    assert.ok(lines111.some((l) => l.includes('群111的专属秘密')), '群聊无 userId 时也应能读出本群手账');
    assert.equal(lines111.some((l) => l.includes('群222的专属秘密')), false, '绝不能串入其他群手账');
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('P0-05: CLI 常驻进程调度：小并发自动收紧 warm 池并跳过 CLI 备用预热', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p0-05-'));
  try {
    const client = new AgyApiClient({
      stateFile: path.join(tmpDir, 'agy.json'),
      workspaceDir: tmpDir,
      maxWarmProcesses: 4,
      maxConcurrentTurns: 2,
      warmPoolEnabled: true,
      warmPool: { followConcurrency: true, disableStandbyAtOrBelow: 2 },
      backendMode: 'agy-cli',
    });
    assert.equal(client._effectiveMaxWarmProcesses(), 2);
    client._sessions.set('s1', { sessionId: 's1', conversationId: 'c1', convTurns: 5 });
    const standby = client.prepareStandbySession('s1');
    assert.equal(standby.prepared, false);
    assert.equal(standby.reason, 'small_concurrency_pool');

    // maxConcurrentTurns=0（不限并发）保留原 maxWarmProcesses
    client.maxConcurrentTurns = 0;
    assert.equal(client._effectiveMaxWarmProcesses(), 4);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('P1-06 & P1-07: 私聊原生压缩判定（前 3 次原地压缩、第 4 次换新大交接）与交接块构建', () => {
  const cfg = { enabled: true, tokenThreshold: 200_000, maxCompactsBeforeRotate: 3 };
  assert.equal(evaluatePrivateCompactDecision({ session: { conversationId: 'c1', lastPromptTokens: 210_000, privateCompactCount: 0 }, config: cfg, isPrivate: true }).action, 'compact');
  assert.equal(evaluatePrivateCompactDecision({ session: { conversationId: 'c1', lastPromptTokens: 210_000, privateCompactCount: 3 }, config: cfg, isPrivate: true }).action, 'rotate_with_handover');
  assert.equal(evaluatePrivateCompactDecision({ session: { conversationId: 'c1', lastPromptTokens: 210_000, privateCompactCount: 0 }, config: cfg, isPrivate: false }).action, 'none');

  const handover = buildExtendedPrivateHandover({
    recentMessages: [
      { seq: 1, sender: '主人', isSelf: false, text: '明天记得看体检报告' },
      { seq: 2, sender: '我', isSelf: true, text: '好哒我记下来啦' },
      { seq: 3, sender: '主人', isSelf: false, text: '这条是未读' },
    ],
    unreadSeqs: new Set([3]),
    summaryText: '双方约定明天查看体检报告。',
  });
  assert.match(handover, /前序长对话交接摘要/);
  assert.match(handover, /体检报告/);
  assert.equal(handover.includes('这条是未读'), false);
});

await test('P1-08~12: 紧凑分区裁剪、解码预算、媒体总时限单飞缓存、精确引用图与生图超时协调', async () => {
  const rect = computePartitionCropRect(800, 1600, 2, 4);
  assert.equal(rect.width, 800);
  assert.ok(rect.y < 400 && (rect.y + rect.height) > 800, '分区 2 应包含上下 1/32 重叠带');
  assert.equal(validateVisionDecodeBudget({ byteLength: 9 * 1024 * 1024 }).ok, false);
  assert.equal(validateVisionDecodeBudget({ byteLength: 1024, width: 5000, height: 4000 }).ok, false);

  const tracker = createMediaDeadlineTracker({ budgetSec: 165, externalDeadlineMs: Date.now() + 60_000 });
  assert.ok(tracker.stageTimeoutMs(95) <= 60_000);
  assert.equal(tracker.canStartAnalysis(), true);

  let runs = 0;
  const cache = createMediaAnalysisCache({});
  const [r1, r2] = await Promise.all([
    cache.getOrCompute({ kind: 'video', sourceDigest: 'abc', question: '讲啥' }, async () => { runs += 1; return { ok: true, summary: '猫猫视频' }; }),
    cache.getOrCompute({ kind: 'video', sourceDigest: 'abc', question: '讲啥' }, async () => { runs += 1; return { ok: true, summary: '猫猫视频' }; }),
  ]);
  assert.equal(runs, 1);
  assert.equal(r1.summary, '猫猫视频');
  assert.equal(r2.summary, '猫猫视频');

  const refs = resolveExplicitImageReferences({
    references: [{ messageId: 'm1', imageIndex: 3 }],
    findMessageMedia: () => [{ file: '1.png' }, { file: '2.png' }, { file: '3.png' }],
  });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].file, '3.png');

  const t = computeImageTimeouts({});
  assert.ok(t.toolBudgetSec >= t.generateSec + t.uploadSec + t.receiptReserveSec);
  assert.ok(t.sendChainGuardSec >= t.uploadSec + 20);
});

await test('P1-13~15: TTS 多凭据轮询分级冷却、缓存隔离、短句清洗、安全句柄读取与投递状态归并', () => {
  const pool = createTtsCredentialPool({ credentials: ['k1', 'k2', 'k1'], maxAttempts: 2 });
  assert.equal(pool.size(), 2);
  const c1 = pool.pickCandidates(1000);
  assert.equal(c1[0].slot, 1);
  const f401 = pool.reportFailure(1, { statusCode: 401, nowMs: 1000 });
  assert.equal(f401.rotatable, true);
  const f400 = pool.reportFailure(2, { statusCode: 400, nowMs: 1000 });
  assert.equal(f400.rotatable, false);
  const c2 = pool.pickCandidates(2000);
  assert.equal(c2.length, 1);
  assert.equal(c2[0].slot, 2);

  assert.notEqual(
    buildIsolatedTtsCacheKey({ engine: 'a', model: 'm1', text: 'hi' }),
    buildIsolatedTtsCacheKey({ engine: 'b', model: 'm1', text: 'hi' }),
  );

  const cleaned = cleanAndBoundTtsText('看这个 https://example.com/a?b=1哈哈哈哈！！！', { maxChars: 20 });
  assert.match(cleaned, /哈哈哈哈/);

  const tmpFile = path.join(os.tmpdir(), `hakimi-bounded-${Date.now()}.bin`);
  fs.writeFileSync(tmpFile, Buffer.from('hello-voice'));
  try {
    assert.equal(readBoundedRegularFileSync(tmpFile, 2048).toString(), 'hello-voice');
    assert.throws(() => readBoundedRegularFileSync(tmpFile, 5), /file_too_large/);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }

  assert.equal(reduceTurnDeliveryState([{ type: 'turn_end', hasReply: true }]).state, 'waiting_receipt');
  assert.equal(reduceTurnDeliveryState([{ type: 'fast_reply', entries: ['a'] }, { type: 'fast_reply_failed' }]).state, 'partial_delivery');
  assert.equal(reduceTurnDeliveryState([{ type: 'fast_reply_failed' }]).state, 'fast_reply_failed');
});

await test('P2-16~20: B站自动回传去重队列、SearXNG 不截坏 JSON、按图查出处双授权、多语译文校验与短点歌识别', async () => {
  const q = createBiliAutoShareQueue({ group: false, private: true, concurrency: 2, cooldownSec: 30 });
  assert.equal(q.tryAcquire({ key: 'qq:group:1', isGroup: true, bvid: 'BV1' }).accepted, false);
  const acq1 = q.tryAcquire({ key: 'qq:private:1', isGroup: false, bvid: 'BV1', nowMs: 1000 });
  assert.equal(acq1.accepted, true);
  assert.equal(q.tryAcquire({ key: 'qq:private:1', isGroup: false, bvid: 'BV1', nowMs: 40_000 }).reason, 'duplicate');
  acq1.release({ failed: true });
  assert.equal(q.tryAcquire({ key: 'qq:private:1', isGroup: false, bvid: 'BV1', nowMs: 40_000 }).accepted, true);

  const sx = await searchSearxng({
    baseUrl: 'https://search.example.invalid',
    query: 'test',
    fetchImpl: async () => ({
      ok: true,
      async text() {
        return JSON.stringify({
          results: [
            { title: 'A', url: 'https://a.example.com/p#1', content: 'ok' },
            { title: 'A dup', url: 'https://a.example.com/p#2', content: 'dup' },
            { title: 'Bad', url: ['https://', 'demo', ':', 'cred', '@b.example.com/'].join(''), content: 'cred' },
          ],
        });
      },
    }),
  });
  assert.equal(sx.ok, true);
  assert.equal(sx.items.length, 1);

  const boundedJson = formatBoundedSearchJson(Array.from({ length: 20 }, (_, i) => ({ title: `T${i}`, snippet: 'x'.repeat(80) })), 350);
  const parsedJson = JSON.parse(boundedJson);
  assert.equal(parsedJson.truncated, true);
  assert.ok(parsedJson.results.length >= 1);

  assert.equal(evaluateReverseImageSearchAccess({ config: { enabled: true, allowedEngines: ['lens'], allowPublicUpload: false }, engines: ['lens'] }).allowed, false);
  assert.equal(evaluateReverseImageSearchAccess({ config: { enabled: true, allowedEngines: ['lens'], allowPublicUpload: true }, engines: ['lens'] }).allowed, true);

  assert.equal(validateVoiceCaptionPair({ text: 'hello', translation: '你好||分段' }).ok, false);
  assert.equal(validateVoiceCaptionPair({ text: 'hello', translation: '你好', hasVoicePerm: true, hasTextPerm: true }).ok, true);

  const caps = resolveEffectiveTurnCapabilities({
    enabledTools: { sendSticker: true, sendVoice: true },
    turnPolicy: { enforceActionGate: true, allowedCategories: ['sticker'] },
    visibleResources: { stickerCount: 0 },
  });
  assert.equal(caps.canSendSticker, false, '空表情库应隐藏表情能力');
  assert.equal(caps.canSendVoice, false, '未授权语音应隐藏语音能力');

  assert.equal(isShortMusicRequest('想听《晴天》'), true);
  assert.equal(isShortMusicRequest('不想听你说故事'), false);
  assert.equal(sniffOptionalChatToolIntents('想听《晴天》').needsSongTools, true);
});

console.log(`=== 完成：${passed} 项通过 ===`);

describe('P2-18 · Google Web Detection', () => {
  const buffer = Buffer.from([
    'iVBORw0KGgoAAAANSUhEUgAA',
    'AAEAAAABCAQAAAC1HAwCAAAA',
    'C0lEQVR42mNk+A8AAQUBAScY',
    '42YAAAAASUVORK5CYII=',
  ].join(''), 'base64');
  const apiKey = 'fixture-tmp';
  const run = (fetchImpl, options = {}) => searchGoogleWeb({ buffer, apiKey, fetchImpl, ...options });
  const reply = webDetection => () => Response.json({ responses: [{ webDetection }] });

  it('固定 Google 接口只上传一张图，按网页、同图、局部匹配、相似图展示，忽略置信分数', async () => {
    let request;
    const answer = await run(async (url, init) => {
      request = { url, init };
      return reply({
        bestGuessLabels: [{ label: '大熊猫' }],
        webEntities: [{ description: '大熊猫' }, { description: '动物园', score: 0.95 }],
        pagesWithMatchingImages: [{ pageTitle: '<b>大熊猫</b> &amp; 竹子', url: 'https://example.org/panda' }],
        fullMatchingImages: [{ url: 'https://example.org/full' }],
        partialMatchingImages: [{ url: 'https://example.org/part' }],
        visuallySimilarImages: [{ url: 'https://example.org/similar' }],
      })();
    }, { maxResults: 4 });
    assert.equal(request.url, 'https://vision.googleapis.com/v1/images:annotate');
    const { method, redirect, signal, headers, body } = request.init;
    assert.equal(method, 'POST');
    assert.equal(redirect, 'error');
    assert.ok(signal instanceof AbortSignal);
    assert.equal(headers['x-goog-api-key'], apiKey);
    assert.deepEqual(JSON.parse(body), { requests: [{
      image: { content: buffer.toString('base64') },
      features: [{ type: 'WEB_DETECTION', maxResults: 4 }],
    }] });
    assert.match(answer, /可能相关：大熊猫、动物园/);
    assert.match(answer, /匹配网页 · 大熊猫 & 竹子\nhttps:\/\/example.org\/panda/);
    assert.match(answer, /同图\n.*full\n局部匹配\n.*part\n相似图\n.*similar/);
    assert.match(answer, /无法确认首发/);
    assert.doesNotMatch(answer, /<b>|0\.95|95%/);
  });

  it('过滤含凭据、本机、非网页协议和 CQ 的链接，按去除锚点后的地址去重', async () => {
    const userInfo = new URL('https://example.org/abc');
    userInfo.username = 'user';
    userInfo.password = 'pwd';
    const unsafe = [
      'javascript:alert(1)', 'file:///abc', 'https://localhost/abc', 'https://127.1/abc',
      'http://[::1]/abc', 'https://a.local/abc', userInfo.href,
      'https://example.org:4443/abc', 'https://example.org/[CQ:at,qq=all]',
      'https://example.org/?key=' + apiKey, 'https://example.org/abc\nfoo',
    ];
    const answer = await run(reply({
      bestGuessLabels: [{ label: apiKey }, { label: '[CQ:at,qq=all]' }],
      pagesWithMatchingImages: [
        ...unsafe.map(url => ({ url })),
        { url: 'https://example.org/ok#heading', pageTitle: '熊猫\n\u202e＠馆' },
        { url: 'https://example.org/next', pageTitle: apiKey },
      ],
      fullMatchingImages: [{ url: 'https://example.org/ok' }],
      visuallySimilarImages: [{ url: 'https://example.org/similar' }],
    }));
    assert.doesNotMatch(answer, /CQ:|abc|localhost|fixture-tmp|heading|\u202e/);
    assert.equal(answer.match(/example\.org\/ok/g)?.length, 1);
    assert.ok(answer.includes('https://example.org/next'));
    assert.ok(answer.includes('https://example.org/similar'));
  });

  it('限制链接数量与总字数，链接不会从中间截断，空结果不伪造出处', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ url: 'https://example.org/' + i }));
    const response = reply({ fullMatchingImages: items });
    assert.equal((await run(response)).match(/https:/g)?.length, 3);
    assert.equal((await run(response, { maxResults: 100 })).match(/https:/g)?.length, 10);
    const long = items.map(({ url }) => ({ url: url + 'x'.repeat(333), pageTitle: '标题'.repeat(100) }));
    const answer = await run(reply({ pagesWithMatchingImages: long }), { maxResults: 10 });
    assert.ok(answer.length <= 900);
    assert.ok(answer.includes(long[0].url));
    for (const line of answer.split('\n').filter(l => l.startsWith('https:'))) {
      assert.ok(long.some(row => row.url === line));
    }
    assert.match(await run(reply(undefined)), /没有找到/);
  });

  it('无密钥、无效图片和超出大小限制时不会请求网络', async () => {
    let calls = 0;
    const tooLarge = Buffer.alloc(6 * 1024 * 1024 + 1);
    buffer.copy(tooLarge);
    for (const options of [
      { apiKey: '  ' }, { apiKey: 'bad\nkey' }, { buffer: Buffer.from('not an image') },
      { buffer: null }, { buffer: tooLarge },
    ]) {
      await assert.rejects(run(() => { calls++; }, options), GoogleWebDetectionError);
    }
    assert.equal(calls, 0);
  });

  it('识别 HTTP 错误与单图错误，隐藏密钥、图片内容、上游和网络错误', async () => {
    const sensitive = apiKey + buffer.toString('base64');
    const cases = [
      [() => new Response(sensitive, { status: 403 }), /授权/],
      [() => new Response(sensitive, { status: 429 }), /配额/],
      [() => new Response(sensitive, { status: 502 }), /暂时不可用/],
      [() => Response.json({ responses: [{ error: { code: 3, message: sensitive } }] }), /格式/],
      [() => Response.json({ responses: [{ error: { code: 8, message: sensitive } }] }), /配额/],
      [() => Response.json({ error: sensitive }), /暂时不可用/],
      [() => new Response(sensitive), /暂时不可用/],
      [() => { throw new TypeError(sensitive); }, /暂时不可用/],
    ];
    for (const [fetchImpl, hint] of cases) {
      await assert.rejects(run(fetchImpl), error => {
        assert.ok(error instanceof GoogleWebDetectionError);
        assert.match(error.message, hint);
        assert.ok(!error.message.includes(apiKey));
        assert.ok(!error.message.includes(buffer.toString('base64')));
        return true;
      });
    }
  });

  it('按声明和实际读取的字节分别限制响应大小', async () => {
    const size = 2 * 1024 * 1024 + 1;
    await assert.rejects(run(() => new Response('{}', { headers: { 'Content-Length': String(size) } })), /过大/);
    await assert.rejects(run(() => new Response(Buffer.alloc(size))), /过大/);
  });

  it('超时覆盖连接与响应读取，取消请求', async () => {
    for (const stallBody of [false, true]) {
      let signal;
      await assert.rejects(run((_, init) => {
        signal = init.signal;
        if (!stallBody) return new Promise(() => {});
        return new Response(new ReadableStream({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
          },
        }));
      }, { timeoutMs: 20 }), /超时/);
      assert.equal(signal.aborted, true);
    }
  });
});

registerCacheStorageTests();
registerSerpApiTests();
registerQuotaTests();

describe('P2-18 · QQ 指令与控制台授权', () => {
  const apiKey = 'fake-key';
  const enabled = { enabled: true, allowPublicUpload: true, apiKey, engine: 'google_vision' };
  const at = { type: 'at', data: { qq: '88' } };
  const pic = { type: 'image', data: { file: 'pic.png' } };
  const quote = { type: 'reply', data: { id: '32' } };
  const text = value => ({ type: 'text', data: { text: value } });
  const env = 'HAKIMI_GOOGLE_VISION_API_KEY';

  function fixture(t, overrides = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-lookup-'));
    const savedSerp = process.env.HAKIMI_SERPAPI_KEY;
    delete process.env.HAKIMI_SERPAPI_KEY;
    const savedSauce = process.env.HAKIMI_SAUCENAO_API_KEY;
    delete process.env.HAKIMI_SAUCENAO_API_KEY;
    const saved = process.env[env];
    delete process.env[env];
    t.after(() => {
      if (savedSerp === undefined) delete process.env.HAKIMI_SERPAPI_KEY;
      else process.env.HAKIMI_SERPAPI_KEY = savedSerp;
      if (savedSauce === undefined) delete process.env.HAKIMI_SAUCENAO_API_KEY;
      else process.env.HAKIMI_SAUCENAO_API_KEY = savedSauce;
      if (saved === undefined) delete process.env[env];
      else process.env[env] = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const route = createReverseImageRoutes({ STATE_DIR: dir });
    async function config(body, auth = true, headers = {}) {
      let response;
      await route({ method: body ? 'POST' : 'GET', headers }, {}, { pathname: '/api/reverse-image-search/config' }, {
        consoleAuthenticated: auth, readBody: async () => body,
        sendJson: (data, status = 200) => { response = { status, ...data }; },
      });
      return response;
    }
    const sent = [], fetched = [], requests = [];
    const bot = {};
    const deps = {
      stateDir: dir, getCfg: () => ({}), getBot: () => bot, getSelfUserId: () => '88', getSocialV2: () => ({}),
      isSessionAllowedInCurrentMode: () => true, isGroupMutedNow: () => false, isOwnerUser: uid => uid === '4',
      ignoredSender: () => false,
      extractMediaFromSegments: list => list.filter(s => ['image', 'mface'].includes(s.type))
        .map(s => ({ kind: s.type === 'image' ? 'image' : 'sticker', file: s.data.file })),
      fetchOneBotImage: async (m, opts) => { fetched.push({ m, opts }); return { buffer: Buffer.from(m.file) }; },
      search: async args => { requests.push(args); return 'Google 搜图'; },
      sendToQQ: async (key, value) => { sent.push([key, value]); return true; },
      ...overrides,
    };
    const args = {
      kind: 'group', id: '7', ticket: { liveOneBot: true },
      event: {
        post_type: 'message', message_type: 'group', user_id: '4', self_id: '88', message_id: 44, group_id: '7',
        message: [at, text('/搜图'), pic],
      },
      prep: { key: 'qq:group:7', isOwner: true, incomingChannel: 'qq' },
    };
    return { dir, config, deps, bot, sent, fetched, requests, args, ...createReverseImageSearch(deps) };
  }

  const lensOnly = { enabled: true, allowPublicUpload: true };
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const getImage = async () => ({ buffer: png });

  const hit = 'Google Lens\n匹配网页\nhttps://example.org/match';
  const specialists = { ...lensOnly, traceMoeEnabled: true, sauceNaoEnabled: true, sauceApiKey: 'test-sauce' };
  it('代理握手失败后不重放搜图；序列化期间失去授权则不写请求体', async t => {
    let tunnels = 0, received = 0, active = true;
    const proxy = http.createServer((req, res) => {
      req.on('data', buf => { received += buf.length; });
      req.on('end', () => res.end('ok'));
    });
    proxy.on('connect', (_req, socket) => {
      tunnels++;
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
    await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
    t.after(() => proxy.close());
    const proxyUrl = 'http://127.0.0.1:' + proxy.address().port;
    const send = imageSearchTransport(() => active, new AbortController().signal, (url, init, options) =>
      proxyAwareFetch(url, init, { ...options, proxyUrl, directFetch: () => assert.fail('unexpected direct request') }));
    await assert.rejects(send('https://lookup.example.org/search', { method: 'POST', body: png }), /502/);
    assert.equal(tunnels, 1);
    const body = { arrayBuffer: async () => { active = false; return png; } };
    await assert.rejects(send('http://lookup.example.org/search', { method: 'POST', body }), { name: 'AbortError' });
    assert.equal(received, 0);
  });

  it('撤回、设置变更、退出都会中断在途请求并阻止后续备用搜图', async t => {
    for (const action of ['recall', 'refresh', 'close']) {
      let aborted = false;
      const f = fixture(t, { fetchOneBotImage: getImage, lens: async () => assert.fail('unexpected fallback'),
        trace: async ({ fetchImpl }) => {
          // The request is cancelled before it can reach a transport.
          if (action === 'recall') f.recall(f.args.prep.key, 44);
          else await f[action]();
          try { await fetchImpl('https://lookup.example.org/', { method: 'POST', body: png }); }
          catch (e) { aborted = e.name === 'AbortError'; }
        } });
      await f.config(specialists);
      f.args.event.message = [at, text('/搜图 动漫'), pic];
      await f.start(f.args);
      assert.equal(aborted, true);
      assert.equal(f.sent.length, 0);
    }
    const cancel = new AbortController();
    const deadline = new AbortController();
    let combined;
    const send = imageSearchTransport(() => true, cancel.signal, (_url, init) => { combined = init.signal; });
    send('https://lookup.example.org/', { signal: deadline.signal });
    cancel.abort();
    assert.equal(combined.aborted, true);
    assert.equal(deadline.signal.aborted, false);
  });

  it('SerpApi 独立授权，与 Vision 互斥，限制与凭据只能由控制台维护', async t => {
    const f = fixture(t);
    const start = (await f.config(lensOnly)).config;
    assert.deepEqual([start.serpApiFallback, start.naturalLanguageEnabled, start.persistentCacheEnabled], [false, false, false]);
    assert.deepEqual([start.serpDailyLimit, start.serpMonthlyLimit, start.serpDailyUsed, start.serpMonthlyUsed], [8, 240, 0, 0]);
    for (const bad of [{ serpApiFallback: true }, { serpApiFallback: 1 }, { serpDailyLimit: 0 },
      { serpMonthlyLimit: 100001 }, { serpDailyLimit: 1.5 }, { persistentCacheEnabled: 1 },
      { naturalLanguageEnabled: 'true' }, { serpApiKey: 'a b' }, { clearSerpApiKey: '1' }]) {
      assert.equal((await f.config(bad)).status, 400);
    }
    const saved = await f.config({ serpApiKey: 'test-serp', serpDailyLimit: 4, serpMonthlyLimit: 51 });
    assert.equal(saved.config.serpApiFallback, false);
    assert.equal(saved.config.serpKeySource, 'file');
    assert.ok(!JSON.stringify(saved).includes('test-serp'));
    assert.equal((await f.config({ serpApiFallback: true })).config.serpDailyLimit, 4);
    assert.equal((await f.config({ visionFallback: true, apiKey })).status, 400);
    const removed = await f.config({ clearSerpApiKey: true });
    assert.deepEqual([removed.config.hasSerpApiKey, removed.config.serpApiFallback], [false, false]);
    process.env.HAKIMI_SERPAPI_KEY = 'env-serp';
    const env = await f.config({ serpApiFallback: true });
    assert.equal(env.config.serpKeySource, 'env');
    assert.ok(!JSON.stringify(env).includes('env-serp'));
    assert.ok(!fs.readFileSync(path.join(f.dir, 'reverse-image-search.json'), 'utf8').includes('env-serp'));
    assert.equal((await f.config({ serpApiKey: 'new' })).status, 400);
  });

  it('仅明确自然语言和指定图片可触发。普通聊天、否定句、群聊无 @ 和多图都不上传', async t => {
    const seen = [];
    let time = 42;
    const f = fixture(t, { now: () => time, fetchOneBotImage: getImage, classify: async () => '通用',
      trace: async () => { seen.push('trace'); return 'ok'; },
      sauce: async () => { seen.push('sauce'); return 'ok'; },
      lens: async () => { seen.push('lens'); return 'ok'; } });
    const send = (...message) => {
      f.args.event.message = message;
      f.args.event.message_id++;
      time += 11000;
      return f.start(f.args);
    };
    const explicit = text('帮我搜一下这张图');
    await f.config(specialists);
    assert.equal(send(at, explicit, pic), null);
    await f.config({ naturalLanguageEnabled: true });
    for (const msg of [[at, explicit], [explicit, pic], [at, pic, text('不要帮我搜一下这张图')],
      [at, pic, text('这是啥')], [at, pic, text('转发：这是哪部动漫？')], [at, explicit, pic, { type: 'json' }]]) {
      assert.equal(send(...msg), null);
    }
    await send(at, explicit, pic, pic);
    assert.match(f.sent.at(-1)[1], /指定/);
    assert.deepEqual(seen, []);
    await send(at, explicit, pic);
    await send(at, text('请问，这是哪部动漫？'), pic);
    f.bot.getMessage = async () => ({ message_id: 32, group_id: '7', message: [pic] });
    await send(at, text('这张图的画师是谁'), quote);
    await send(at, text('谷歌搜下这个'), pic);
    await f.config({ smartRouting: false });
    await send(at, text('这是什么番？'), pic);
    assert.deepEqual(seen, ['lens', 'trace', 'sauce', 'lens', 'lens']);
  });

  it('Lens 未命中或验证受阻才调用 SerpApi，通用指令跳过，重复图不扣额度', async t => {
    let time = new Date(2026, 5, 12, 12).getTime(), attempts = 0, uploads = 0, mode = 'hit';
    const f = fixture(t, { fetchOneBotImage: getImage, now: () => time,
      lens: async () => {
        if (mode === 'error') throw new GoogleWebDetectionError('验证');
        return mode === 'hit' ? hit : null;
      },
      serp: async opts => {
        assert.equal(opts.apiKey, 'only-serp');
        assert.ok(opts.current());
        attempts++;
        if (!opts.reserve()) throw new GoogleWebDetectionError('没有额度');
        uploads++;
        return 'SerpApi\nhttps://example.org/search';
      } });
    const send = async (cmd = '/搜图') => {
      f.args.event.message = [at, text(cmd), pic];
      f.args.event.message_id++;
      time += 11000;
      await f.start(f.args);
      return f.sent.at(-1)[1];
    };
    await f.config({ ...lensOnly, apiKey, serpApiKey: 'only-serp', serpApiFallback: true, serpDailyLimit: 2 });
    await send();
    assert.equal(attempts, 0);
    mode = 'empty';
    await send('/搜图 通用');
    assert.equal(attempts, 0);
    f.recall(f.args.prep.key, 45);
    assert.match(await send(), /SerpApi/);
    assert.match(await send(), /SerpApi/);
    assert.equal(attempts, 1);
    mode = 'error';
    await f.config({ cacheEnabled: false });
    assert.match(await send(), /SerpApi/);
    assert.match(await send(), /没有额度/);
    assert.deepEqual([attempts, uploads, f.requests.length], [3, 2, 0]);
  });

  it('跨重启命中三天本地缓存，原消息撤回和配置保存均清除', async t => {
    let calls = 0;
    const f = fixture(t, { fetchOneBotImage: getImage, lens: async () => hit + ++calls });
    await f.config({ ...lensOnly, persistentCacheEnabled: true });
    await f.start(f.args);
    await f.close();
    const file = path.join(f.dir, 'reverse-image-search-cache.json');
    assert.equal(fs.existsSync(file), true);
    const again = createReverseImageSearch(f.deps);
    again.initialize();
    f.args.event.message_id++;
    await again.start(f.args);
    assert.equal(f.sent.length, 2);
    assert.equal(calls, 1);
    again.recall(f.args.prep.key, 44);
    assert.equal(fs.existsSync(file), false);
    await again.close();
    const last = createReverseImageSearch(f.deps);
    f.args.event.message_id++;
    await last.start(f.args);
    assert.equal(calls, 2);
    assert.equal(fs.existsSync(file), true);
    last.refresh();
    assert.equal(fs.existsSync(file), false);
    await last.close();
  });

  it('下载慢时，十秒冷却从外部检索开始计算', async t => {
    let time = 500, count = 0;
    const f = fixture(t, { now: () => time, fetchOneBotImage: async () => {
      if (!count) time += 11000;
      return { buffer: png };
    }, lens: async () => { count++; return null; } });
    await f.config(lensOnly);
    await f.start(f.args);
    f.args.event.message_id++;
    await f.start(f.args);
    assert.equal(count, 1);
    assert.match(f.sent.at(-1)[1], /频繁/);
  });


  it('默认仅 Google，关闭智能调度撤销第三方授权，保护两个独立密钥', async t => {
    const f = fixture(t);
    const defaults = (await f.config(lensOnly)).config;
    for (const flag of ['cacheEnabled', 'prewarmEnabled', 'smartRouting']) assert.equal(defaults[flag], true);
    for (const flag of ['traceMoeEnabled', 'sauceNaoEnabled']) assert.equal(defaults[flag], false);
    for (const bad of [{ cacheEnabled: 1 }, { smartRouting: 'true' }, { traceMoeEnabled: 'yes' },
      { sauceNaoEnabled: true }, { sauceApiKey: 1 }, { clearSauceApiKey: 'no' }, { prewarmEnabled: [] }]) {
      assert.equal((await f.config(bad)).status, 400);
    }
    const saved = await f.config(specialists);
    assert.equal(saved.config.sauceKeySource, 'file');
    assert.ok(!JSON.stringify(saved).includes(specialists.sauceApiKey));
    const disabled = (await f.config({ smartRouting: false })).config;
    assert.equal(disabled.traceMoeEnabled || disabled.sauceNaoEnabled, false);
    assert.equal((await f.config({ smartRouting: true })).config.sauceNaoEnabled, false);
    const cleared = (await f.config({ clearSauceApiKey: true })).config;
    assert.equal(cleared.hasSauceApiKey, false);
    assert.equal(cleared.enabled, true);
    process.env.HAKIMI_SAUCENAO_API_KEY = 'env-test';
    assert.equal((await f.config({ sauceNaoEnabled: true })).config.sauceKeySource, 'env');
    assert.equal((await f.config({ sauceApiKey: 'replace' })).status, 400);
    assert.ok(!fs.readFileSync(path.join(f.dir, 'reverse-image-search.json'), 'utf8').includes('env-test'));
  });

  it('同图冷却期内复用，错图不会误命中。撤回、跨群、过期或关闭缓存重新搜索', async t => {
    let count = 0, time = 100, data = png;
    const f = fixture(t, { now: () => time, fetchOneBotImage: async () => ({ buffer: Buffer.from(data) }),
      lens: async () => hit + ++count });
    await f.config(lensOnly);
    const send = async (ms = 11000) => {
      time += ms;
      f.args.event.message_id++;
      const before = f.sent.length;
      await f.start(f.args);
      assert.equal(f.sent.length, before + 1);
      return f.sent.at(-1)[1];
    };
    assert.equal(await send(), hit + '1');
    assert.equal(await send(200), hit + '1');
    data = Buffer.concat([png, Buffer.from([4])]);
    assert.match(await send(200), /频繁/);
    assert.equal(await send(), hit + '2');
    data = png;
    f.recall(f.args.prep.key, 45);
    assert.equal(await send(), hit + '3');
    f.args.id = f.args.event.group_id = '9';
    f.args.prep.key = 'qq:group:9';
    assert.equal(await send(), hit + '4');
    assert.equal(await send(900001), hit + '5');
    await f.config({ cacheEnabled: false });
    assert.equal(await send(), hit + '6');
    assert.equal(await send(), hit + '7');
  });

  it('未获授权的专用指令不取图。自动选择一个引擎，通用指令跳过分类', async t => {
    const seen = [];
    let time = 0;
    const f = fixture(t, {
      fetchOneBotImage: getImage, classify: async () => { seen.push('classify'); return '动漫'; },
      trace: async opts => { seen.push(opts.apiKey || 'trace'); return 'anime'; },
      sauce: async opts => { seen.push(opts.apiKey); return 'art'; },
      lens: async () => { seen.push('lens'); return hit; }, now: () => time,
    });
    const run = async value => {
      time += 11000;
      f.args.event.message_id++;
      f.args.event.message = [at, text(value), pic];
      await f.start(f.args);
    };
    await f.config(lensOnly);
    await run('/搜图 插画');
    assert.match(f.sent.at(-1)[1], /未启用/);
    await run('/搜图');
    assert.deepEqual(seen, ['lens']);
    await f.config({ ...specialists, apiKey });
    await run('/搜图');
    await run('/搜图 插画 1');
    await run('/搜图 通用');
    assert.deepEqual(seen, ['lens', 'classify', 'trace', 'test-sauce', 'lens']);
  });

  it('专用引擎未命中后回到首选，等待时失去授权或撤回不再发送', async t => {
    for (const action of ['empty', 'error', 'revoke', 'recall']) {
      let calls = 0;
      const f = fixture(t, {
        fetchOneBotImage: getImage, lens: async () => { calls++; return hit; },
        trace: async () => {
          if (action === 'revoke') await f.config({ traceMoeEnabled: false });
          if (action === 'recall') f.recall(f.args.prep.key, 44);
          if (action === 'error') throw new Error('private details');
          return null;
        },
      });
      await f.config(specialists);
      f.args.event.message = [at, text('/搜图 动漫'), pic];
      await f.start(f.args);
      const expected = Number(['empty', 'error'].includes(action));
      assert.equal(calls, expected);
      assert.equal(f.sent.length, expected);
      if (expected) assert.equal(f.sent[0][1], hit);
    }
  });

  it('启用时预热，缓存命中不再次预热，关闭后释放且不响应新任务', async t => {
    const steps = [];
    const f = fixture(t, { fetchOneBotImage: getImage, lensPool: {
      prewarm: async () => { steps.push('warm'); },
      close: async () => { steps.push('close'); },
      search: async () => { steps.push('search'); return hit; },
    } });
    const tick = () => new Promise(resolve => setImmediate(resolve));
    f.refresh();
    await tick();
    await f.config(lensOnly);
    f.refresh();
    await tick();
    await f.start(f.args);
    f.args.event.message_id++;
    await f.start(f.args);
    await f.config({ prewarmEnabled: false });
    f.refresh();
    await tick();
    await f.close();
    assert.equal(f.start(f.args), null);
    assert.deepEqual(steps, ['close', 'close', 'warm', 'search', 'warm', 'close', 'close']);
  });

  it('Lens 验证失败后两分钟内不反复拉起浏览器，失败不缓存', async t => {
    let time = 0, attempts = 0;
    const f = fixture(t, { now: () => time, fetchOneBotImage: getImage, lens: async () => {
      if (++attempts === 1) throw Object.assign(new GoogleWebDetectionError('验证'), { code: 'LENS_VERIFICATION' });
      return hit;
    } });
    await f.config(lensOnly);
    await f.start(f.args);
    time += 15000;
    f.args.event.message_id++;
    await f.start(f.args);
    assert.equal(attempts, 1);
    assert.match(f.sent.at(-1)[1], /暂停/);
    time += 110000;
    f.args.event.message_id++;
    await f.start(f.args);
    assert.equal(f.sent.at(-1)[1], hit);
  });

  it('平涂、锐边、颜色及比例共同判定，单凭 16:9 不会把照片送去查番', () => {
    const data = Buffer.alloc(96 * 96 * 3, 170);
    assert.equal(classifyDrawing(data, 1920, 1080), '通用');
    for (let i = 0; i < data.length; i += 3) {
      const v = Math.floor(i / 18);
      data.set([v * 41 % 256, v * 9 % 256, v * 135 % 256], i);
    }
    assert.equal(classifyDrawing(data, 1920, 1080), '动漫');
    assert.equal(classifyDrawing(data, 800, 1200), '插画');
    assert.equal(classifyDrawing(data, 2000, 600), '通用');
  });

  it('新配置免密钥使用 Lens，未允许外发或未启用时不会打开浏览器', async t => {
    const calls = [];
    const f = fixture(t, { fetchOneBotImage: getImage, lens: async args => { calls.push(args); return 'Google Lens · 测试'; } });
    const { config } = await f.config();
    assert.equal(config.engine, 'lens');
    assert.equal(config.visionFallback, false);
    assert.equal((await f.config({ enabled: true })).status, 400);
    await f.start(f.args);
    assert.equal(calls.length, 0);
    assert.equal((await f.config(lensOnly)).status, 200);
    await f.start(f.args);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].buffer, png);
    assert.deepEqual(Object.keys(calls[0]).sort(), ['buffer', 'current', 'maxResults']);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.sent, [[f.args.prep.key, 'Google Lens · 测试']]);
  });

  it('之前已启用的 Vision 不被改为浏览器搜索。清除备用密钥仍可用 Lens', async t => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.dir, 'reverse-image-search.json'), JSON.stringify({ ...lensOnly, apiKey }));
    assert.equal((await f.config()).config.engine, 'google_vision');
    const saved = await f.config({ engine: 'lens', visionFallback: true });
    assert.equal(saved.config.visionFallback, true);
    assert.ok(!JSON.stringify(saved).includes(apiKey));
    const { config } = await f.config({ clearApiKey: true });
    assert.equal(config.hasApiKey, false);
    assert.equal(config.visionFallback, false);
    assert.equal(config.enabled, true);
    assert.equal(config.allowPublicUpload, true);
  });

  it('Lens 有结果不回退，失败或空结果仅在明确勾选备用时使用同图一次', async t => {
    for (const visionFallback of [false, true]) {
      for (const scenario of ['ok', 'empty', 'verify']) {
        const f = fixture(t, {
          fetchOneBotImage: getImage,
          lens: async opts => {
            assert.equal(opts.apiKey, undefined);
            if (scenario === 'verify') throw new GoogleWebDetectionError('需要验证');
            return scenario === 'ok' ? 'Lens 匹配' : null;
          },
        });
        await f.config({ ...lensOnly, visionFallback, apiKey });
        await f.start(f.args);
        const expected = visionFallback && scenario !== 'ok';
        assert.equal(f.requests.length, Number(expected));
        if (expected) {
          assert.equal(f.requests[0].buffer, png);
          assert.equal(f.requests[0].apiKey, apiKey);
          assert.match(f.requests[0].source, /备用/);
        }
        assert.equal(f.sent.length, 1);
        assert.equal(f.sent[0][1].includes(apiKey), false);
        if (!expected) assert.match(f.sent[0][1], { ok: /Lens 匹配/, empty: /没有找到/, verify: /需要验证/ }[scenario]);
      }
    }
  });

  it('在等待 Lens 时撤回、关备用或更改引擎，均不再上传或回复', async t => {
    for (const action of ['recall', 'disable', 'switch']) {
      let allowed;
      const f = fixture(t, {
        fetchOneBotImage: getImage,
        lens: async ({ current }) => {
          if (action === 'recall') f.recall(f.args.prep.key, '44');
          else await f.config(action === 'disable' ? { visionFallback: false } : { engine: 'google_vision' });
          allowed = current();
          throw new Error('stopped');
        },
      });
      await f.config({ ...lensOnly, visionFallback: true, apiKey });
      await f.start(f.args);
      assert.equal(allowed, false);
      assert.deepEqual([f.sent, f.requests], [[], []]);
    }
  });

  it('图片本地校验失败不会打开浏览器或触发计费备用', async t => {
    let called = false;
    const f = fixture(t, { lens: async () => { called = true; } });
    await f.config({ ...lensOnly, visionFallback: true, apiKey });
    await f.start(f.args);
    assert.equal(called, false);
    assert.equal(f.requests.length, 0);
    assert.match(f.sent[0][1], /图片/);
  });

  it('仅控制台能读写。Cloud Vision 须授权和密钥，保留、替换和清除均不回显', async t => {
    const { dir, config } = fixture(t);
    assert.equal((await config()).config.enabled, false);
    assert.equal((await config(enabled, false)).status, 403);
    assert.equal((await config(enabled, true, { 'x-agent-token': '' })).status, 403);
    assert.equal((await config(undefined, true, { 'x-agent-call': '1' })).status, 403);
    for (const body of [{ enabled: true, apiKey }, { enabled: true, allowPublicUpload: true, engine: 'google_vision' },
      { enabled: true, allowPublicUpload: true, visionFallback: true }, { engine: 'other' }, { visionFallback: 'true' },
      { enabled: 'true' }, { maxResultsPerEngine: 6 }]) assert.equal((await config(body)).status, 400);
    assert.deepEqual(fs.readdirSync(dir), []);
    const saved = await config(enabled);
    assert.equal(saved.config.keySource, 'file');
    assert.ok(!JSON.stringify(saved).includes(apiKey));
    assert.equal((await config({ apiKey: '', maxResultsPerEngine: 4 })).config.maxResultsPerEngine, 4);
    assert.equal(readReverseImageSettings(dir).apiKey, apiKey);
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'reverse-image-search.json')).mode & 0o777, 0o600);
    await config({ apiKey: 'second' });
    assert.equal(readReverseImageSettings(dir).apiKey, 'second');
    process.env[env] = 'test-env';
    assert.equal((await config()).config.keySource, 'env');
    assert.equal(readReverseImageSettings(dir).apiKey, 'test-env');
    assert.equal((await config({ apiKey })).status, 400);
    delete process.env[env];
    const cleared = await config({ clearApiKey: true });
    assert.equal(cleared.config.enabled, false);
    assert.equal(cleared.config.hasApiKey, false);
    assert.equal(cleared.config.allowPublicUpload, false);
  });

  it('默认关闭。非指令、关键词搜索、引用正文、伪造来源、普通群聊不触发上传', async t => {
    const { config, args, start, fetched, sent } = fixture(t);
    assert.equal(start(args), null);
    await config(enabled);
    const engines = ['google_vision'];
    assert.equal(evaluateReverseImageSearchAccess({ config: { enabled: true, allowedEngines: engines }, engines }).allowed, false);
    for (const message of [[pic], [at, text('这是什么'), pic], [at, text('/搜图 海滩')], [at, quote],
      [at, text('不要以图搜图')], [text('/搜图'), pic], [{ type: 'at', data: { qq: 'all' } }, text('/搜图'), pic]]) {
      assert.equal(start({ ...args, event: { ...args.event, message } }), null);
    }
    for (const override of [{ post_type: 'message_sent' }, { sender: { user_id: '77' } }, { user_id: '88' }]) {
      assert.equal(start({ ...args, event: { ...args.event, ...override } }), null);
    }
    assert.equal(start({ ...args, ticket: { liveOneBot: false } }), null);
    assert.equal(start({ ...args, prep: { ...args.prep, incomingChannel: 'wechat' } }), null);
    args.prep.isOwner = false;
    args.event.user_id = '99';
    await start(args);
    assert.deepEqual([fetched.length, sent.length], [0, 0]);
    await config({ allowMembers: true });
    await start(args);
    assert.equal(fetched.length, 1);
  });

  it('附图优先，单次只发选中的图片，重复投递去重，同会话限频', async t => {
    const { config, args, start, fetched, requests, sent } = fixture(t);
    await config({ ...enabled, maxResultsPerEngine: 4 });
    args.event.message = [quote, at, pic, { type: 'mface', data: { file: 'second' } }, text('/搜图 2')];
    await start(args);
    await start(args);
    assert.equal(fetched[0].opts.sessionKey, args.prep.key);
    assert.equal(requests[0].buffer.toString(), 'second');
    assert.equal(requests[0].maxResults, 4);
    assert.equal(requests[0].apiKey, apiKey);
    assert.deepEqual(sent, [[args.prep.key, 'Google 搜图']]);
    args.event.message_id++;
    await start(args);
    assert.equal(requests.length, 1);
    assert.match(sent.at(-1)[1], /频繁/);
  });

  it('私聊引用只选同一会话的指定消息，拒绝串号和嵌套引用', async t => {
    const { config, args, start, requests, sent, bot } = fixture(t);
    await config(enabled);
    Object.assign(args, { kind: 'private', id: '4' });
    Object.assign(args.event, { message_type: 'private', message: [quote, text('以图搜图')] });
    args.prep.key = 'qq:private:4';
    args.prep.quotedMetaList = [{ messageId: '32', media: [{ kind: 'image', file: 'other' }] }];
    const source = { message_id: 32, user_id: '4', message: [pic] };
    for (const change of [{ group_id: '9' }, { message_id: 6 }, { user_id: '8' }, { recalled: true },
      { self_id: '91' }, { message: [quote, text('看这个')] }]) {
      bot.getMessage = async () => ({ ...source, ...change });
      await start(args);
      assert.match(sent.at(-1)[1], /随图/);
    }
    bot.getMessage = async () => source;
    args.event.message = [quote, text('/搜图 2')];
    await start(args);
    assert.match(sent.at(-1)[1], /序号/);
    args.event.message = [quote, text('以图搜图')];
    await start(args);
    assert.deepEqual(requests.map(r => r.buffer.toString()), ['pic.png']);
  });

  it('暂停、禁言、读图权限及会话授权拦截请求', async t => {
    for (const guard of [{ getSocialV2: () => ({ paused: true }) }, { isGroupMutedNow: () => true },
      { getCfg: () => ({ socialV2: { tools: { getImages: false } } }) }, { isSessionAllowedInCurrentMode: () => false }]) {
      const { config, args, start, fetched } = fixture(t, guard);
      await config(enabled);
      await start(args);
      assert.equal(fetched.length, 0);
    }
  });

  it('取图期间撤回、换号或撤销授权时丢弃，搜图期间撤回不发送结果', async t => {
    for (const action of ['recall', 'reconnect', 'disable', 'late']) {
      const f = fixture(t, {
        fetchOneBotImage: async () => {
          if (action === 'recall') f.recall(f.args.prep.key, '44');
          if (action === 'reconnect') f.bot._connectionEpoch = 2;
          if (action === 'disable') await f.config({ enabled: false });
          return { buffer: Buffer.from('img') };
        },
        search: async () => { f.requests.push(1); f.recall(f.args.prep.key, '44'); return 'discard'; },
      });
      await f.config(enabled);
      await f.start(f.args);
      assert.equal(f.requests.length, Number(action === 'late'));
      assert.equal(f.sent.length, 0);
    }
  });

  it('群聊引用拒绝跨群图片，原消息撤回后不再上传', async t => {
    const f = fixture(t);
    await f.config(enabled);
    f.args.event.message = [quote, at, text('/搜图')];
    const original = { group_id: '7', message_id: 32, message: [pic] };
    f.bot.getMessage = async () => ({ ...original, group_id: '9' });
    await f.start(f.args);
    f.bot.getMessage = async () => { f.recall(f.args.prep.key, 32); return original; };
    await f.start(f.args);
    assert.equal(f.fetched.length, 0);
    f.bot.getMessage = async () => original;
    await f.start(f.args);
    assert.equal(f.fetched.length, 0, '已撤回的原图即使 get_msg 仍可返回也不能再查');
    f.args.event.message = [{ type: 'reply', data: { id: '33' } }, at, text('/搜图')];
    f.bot.getMessage = async () => ({ ...original, message_id: 33 });
    await f.start(f.args);
    assert.equal(f.fetched.length, 1);
  });

  it('真实桥接入口命中群聊指令，跳过聊天模型和历史上下文，不阻塞入站队列', async t => {
    const { config, args, dir, deps } = fixture(t);
    await config(enabled);
    let complete;
    const pulled = new Promise(r => { complete = r; });
    let delivered;
    const reply = new Promise(r => { delivered = r; });
    const handler = createIncomingCommandAndChatHandler({
      ...deps, ROOT: dir, STATE_DIR: dir, MAX_MEDIA_COUNT: 4, MAX_MEDIA_STORE_PER_KEY: 10,
      getState: () => ({}), getApi: () => ({}), getSocial: () => ({}), getCurrentMode: () => 'reserved2',
      getSelfDisplayName: () => '猫', getSocialV2State: () => ({}), readRoleState: () => ({}),
      sessionTransportMap: new Map(), qqEntityIds: { groups: new Set(), friends: new Set() },
      messageMediaStore: new Map(), pending: new Map(), modeAllowed: () => true,
      convKey: (kind, id) => 'qq:' + kind + ':' + id,
      sanitizeDisplayName: String, appendActivity: () => {}, log: () => {},
      fetchOneBotImage: async () => pulled,
      sendToQQ: async (key, message) => { delivered([key, message]); return true; },
      appendSocialV2Message: () => assert.fail('不应进入模型处理'),
    });
    await handler.handleIncoming('group', '7', args.event, {}, { liveOneBot: true });
    complete(null);
    const [key, message] = await reply;
    assert.equal(key, args.prep.key);
    assert.match(message, /无法读取/);
  });

  it('私聊引用机器人发图需明确匹配收件人，不接受缺失、错号或群消息', async t => {
    const f = fixture(t);
    await f.config(enabled);
    Object.assign(f.args, { kind: 'private', id: '4' });
    Object.assign(f.args.event, { message_type: 'private', message: [quote, text('/搜图')] });
    f.args.prep.key = 'qq:private:4';
    const source = { message_id: 32, user_id: 88, message: [pic] };
    for (const change of [{}, { target_id: 5 }, { target_id: 4, group_id: 7 }, { target_id: 4, user_id: 6 }]) {
      f.bot.getMessage = async () => ({ ...source, ...change });
      await f.start(f.args);
    }
    assert.equal(f.fetched.length, 0);
    f.bot.getMessage = async () => ({ ...source, target_id: 4 });
    await f.start(f.args);
    assert.equal(f.requests.length, 1);
  });

  it('任务登记前收到的撤回按会话生效，命令和引用图均静默丢弃', async t => {
    const f = fixture(t);
    await f.config(enabled);
    f.bot.getMessage = () => assert.fail('已撤回的引用不应回查');
    f.recall(f.args.prep.key, '44');
    await f.start(f.args);
    f.args.event.message_id = 45;
    f.args.event.message = [quote, at, text('/搜图')];
    f.recall(f.args.prep.key, 32);
    await f.start(f.args);
    assert.deepEqual([f.fetched, f.requests, f.sent], [[], [], []]);
    f.args.prep.key = 'qq:group:8';
    f.args.id = f.args.event.group_id = '8';
    f.args.event.message_id = 44;
    f.args.event.message = [at, text('/搜图'), pic];
    await f.start(f.args);
    assert.equal(f.requests.length, 1);
  });

  it('取图超时仍占并发槽，底层下载结束才允许新取图，迟到的图片不上传', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const downloads = [];
    const f = fixture(t, { fetchOneBotImage: () => new Promise(resolve => downloads.push(resolve)) });
    await f.config(enabled);
    const run = id => f.start({
      ...f.args, id, prep: { ...f.args.prep, key: 'qq:group:' + id }, event: { ...f.args.event, group_id: id },
    });
    const first = run('7'), second = run('8');
    t.mock.timers.tick(12000);
    await Promise.all([first, second]);
    assert.equal(f.sent.length, 2);
    const third = run('9');
    assert.equal(downloads.length, 2);
    await third;
    assert.match(f.sent.at(-1)[1], /频繁/);
    downloads[0]({ buffer: Buffer.from('late') });
    await Promise.resolve();
    const retry = run('9');
    assert.equal(downloads.length, 3);
    downloads[1](null);
    downloads[2]({ buffer: Buffer.from('new') });
    await retry;
    assert.deepEqual(f.requests.map(r => r.buffer.toString()), ['new']);
  });
});

describe('P2-18 · Google Lens 网页', () => {
  it('只允许指定上传入口，拦截站外跳转、非 HTTPS 与登录/验证页', () => {
    const action = (url, method = 'GET', type = 'Document') => lensRequestPolicy({ url, method }, type);
    assert.equal(action('https://www.google.com/search?vsrid=test'), 'allow');
    assert.equal(action('https://lens.google.com/v3/upload?hl=en', 'POST'), 'upload');
    assert.equal(action('https://www.gstatic.com/asset.js', 'GET', 'Script'), 'allow');
    for (const url of ['https://lens.google.com.example.org/v3/upload', 'http://lens.google.com/upload',
      'https://lens.google.com:81/upload', 'https://www.google.com/url', 'https://www.gstatic.com/upload']) {
      assert.equal(action(url, 'POST'), 'block');
    }
    assert.equal(action('https://example.org/match'), 'block');
    for (const host of ['accounts.google.com', 'www.google.com/sorry', 'consent.google.com']) {
      assert.equal(action('https://' + host + '/'), 'verify');
    }
  });

  it('启动超时后关闭迟到的浏览器，不回显路径、密钥或异常内容', async () => {
    const buffer = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    let finish, closed = false, options;
    await assert.rejects(searchGoogleLens({
      buffer, timeoutMs: 15, launch: opts => { options = opts; return new Promise(r => { finish = r; }); },
    }), /超时/);
    assert.equal(options.chromiumSandbox, true);
    assert.equal('HAKIMI_GOOGLE_VISION_API_KEY' in options.env, false);
    finish({ close: async () => { closed = true; } });
    await new Promise(r => setImmediate(r));
    assert.equal(closed, true);
    await assert.rejects(searchGoogleLens({
      buffer, launch: async () => { throw new Error('secret-path'); },
    }), err => err instanceof GoogleWebDetectionError && !err.message.includes('secret-path'));
  });
});

// Do not launch a desktop browser on machines without an explicit test binary.
if (process.env.HAKIMI_TEST_BROWSER) {
  const { lensBrowserFixture, lensWarmupFixture } = await import('./fixtures/lens-browser.mjs');
  it('Lens 预热空白页面、独占上传、闲置回收与退出清理', lensWarmupFixture);
  it('Lens browser returns deduplicated safe links in order, limited to two', async t => {
    const result = await lensBrowserFixture(t, 'matches');
    assert.equal(typeof result, 'string');
    assert.match(result, /Japan/);
    assert.deepEqual(result.match(/https?:\/\/\S+/g), ['https://example.org/abc', 'https://example.org/flag']);
    assert.doesNotMatch(result, /bad-|password|secret|again|Beyond limit/);
  });
  it('Lens browser returns null on a page without usable results', async t => {
    assert.equal(await lensBrowserFixture(t, 'empty'), null);
  });
  it('Lens browser stops at verification and does not echo request URLs', async t => {
    await assert.rejects(lensBrowserFixture(t, 'captcha'), err => {
      assert.match(err.message, /验证/);
      assert.doesNotMatch(err.message, /secret|https?:/);
      return true;
    });
  });
  it('revoking access during page load prevents upload', async t => {
    const result = await lensBrowserFixture(t, 'cancel');
    assert.equal(result, null);
  });
}
