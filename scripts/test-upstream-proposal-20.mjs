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
