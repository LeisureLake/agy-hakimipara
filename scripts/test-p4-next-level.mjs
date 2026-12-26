/**
 * P4 进阶架构纯行为回归测试 (scripts/test-p4-next-level.mjs)
 *
 * 严格零源码字符串匹配：验证多槽会话路由、表情向量后台自动增量计算、
 * 轻量前端状态仓行为契约与 MOD 沙箱原生目录权限参数构造。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SESSION_SLOTS, classifyWakeSlot, createSessionSlotRouter } from '../src/bridge/session-slot-router.js';
import { buildSandboxPermissionArgs } from '../src/plugin-host.js';
import { createStickerVectorIndex } from '../src/sticker-vector-index.js';

test('session-slot-router: isolates chat/verify/work slots, enforces 180s stickiness and handoff summary consumption', () => {
  const state = { sessions: { 'qq:group:100': 'sess-chat-1' } };
  let saves = 0;
  const router = createSessionSlotRouter({
    getState: () => state,
    saveState: () => { saves += 1; },
  });

  const t0 = 1_700_000_000_000;
  assert.equal(classifyWakeSlot({ reason: 'atMention' }), SESSION_SLOTS.CHAT);
  assert.equal(router.resolveSlotForTurn('qq:group:100', { reason: 'fact_check', nowMs: t0 }), SESSION_SLOTS.VERIFY);
  // 180s 粘性窗口内继续命中 verify 槽，不切回 chat 打穿 KV 缓存
  assert.equal(router.resolveSlotForTurn('qq:group:100', { reason: 'atMention', nowMs: t0 + 60_000 }), SESSION_SLOTS.VERIFY);
  // 超过 180s 后自动回到 chat 主槽
  assert.equal(router.resolveSlotForTurn('qq:group:100', { reason: 'atMention', nowMs: t0 + 300_000 }), SESSION_SLOTS.CHAT);

  // 槽位会话 ID 读写互相隔离
  router.setSlotSessionId('qq:group:100', SESSION_SLOTS.VERIFY, 'sess-verify-9');
  assert.equal(router.getSlotSessionId('qq:group:100', SESSION_SLOTS.CHAT), 'sess-chat-1');
  assert.equal(router.getSlotSessionId('qq:group:100', SESSION_SLOTS.VERIFY), 'sess-verify-9');
  assert.ok(saves >= 1);

  // 副槽结论摘要仅一次性回注给 chat 主槽
  router.recordHandoffSummary('qq:group:100', SESSION_SLOTS.VERIFY, '经核查该消息为去年的旧闻剪辑', t0);
  const lines = router.consumeHandoffSummaryLines('qq:group:100', 15 * 60_000, t0 + 5000);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[查证结论\]/);
  assert.deepEqual(router.consumeHandoffSummaryLines('qq:group:100', 15 * 60_000, t0 + 6000), []);

  router.clearSessionSlots('qq:group:100');
  assert.equal(router.getSlotSessionId('qq:group:100', SESSION_SLOTS.VERIFY), '');
  assert.equal(router.getSlotSessionId('qq:group:100', SESSION_SLOTS.CHAT), 'sess-chat-1');
});

test('sticker-vector-index: syncMissingStickerEmbeddings incrementally embeds new/changed entries and skips unchanged', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-stk-sync-'));
  try {
    let calls = 0;
    const idx = createStickerVectorIndex({
      stateDir: tmpDir,
      getCfg: () => ({ semanticAux: { embeddingEnabled: true, embeddingBackend: 'openai-compatible', embeddingModel: 'bge-m3' } }),
      semanticAux: {
        embedText: async (text) => {
          calls += 1;
          return text.includes('困') ? [1, 0, 0] : [0, 1, 0];
        },
      },
    });

    const entries = [
      { id: 's1', desc: '小猫困到睁不开眼', tags: ['睡觉'] },
      { id: 's2', desc: '开心撒花转圈圈', tags: ['庆祝'] },
    ];
    const r1 = await idx.syncMissingStickerEmbeddings(entries, { maxPerRun: 10 });
    assert.equal(r1.embedded, 2);
    assert.equal(r1.failed, 0);
    assert.equal(calls, 2);

    // 二次运行未变更条目应全部跳过（0 次额外 embed 调用）
    const r2 = await idx.syncMissingStickerEmbeddings(entries, { maxPerRun: 10 });
    assert.equal(r2.embedded, 0);
    assert.equal(r2.skipped, 2);
    assert.equal(calls, 2);

    // 同步落盘后立刻可用于语义检索
    const scores = await idx.queryStickerVectorScores('好困想睡');
    assert.ok(scores instanceof Map && scores.get('s1') > 0.9);

    // 描述变更后仅重算变更的那一条
    entries[1].desc = '困得趴在键盘上';
    const r3 = await idx.syncMissingStickerEmbeddings(entries, { maxPerRun: 10 });
    assert.equal(r3.embedded, 1);
    assert.equal(r3.skipped, 1);
    const st = idx.getStats(entries);
    assert.equal(st.enabled, true);
    assert.equal(st.totalStickers, 2);
    assert.equal(st.embeddedStickers, 2);
    assert.equal(st.missingStickers, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('plugin-host: buildSandboxPermissionArgs locks Node --permission to declared sandbox directories', () => {
  const args = buildSandboxPermissionArgs({
    workerPath: '/app/src/plugin-host-worker.mjs',
    extensionsDir: '/data/extensions',
    sandboxHomeDir: '/data/plugin-sandbox-home',
    allowChildProcess: false,
  });
  assert.equal(args[0], '--permission');
  assert.ok(args.some((a) => a.startsWith('--allow-fs-read=') && a.includes('extensions')));
  assert.ok(args.some((a) => a.startsWith('--allow-fs-write=') && a.includes('plugin-sandbox-home')));
  assert.equal(args.includes('--allow-child-process'), false);
  assert.ok(args[args.length - 1].endsWith('plugin-host-worker.mjs'));
});

test('frontend HakimiStore: state subscribe, dirty flags and single-flight lock work deterministically', async () => {
  await import('../public/views/store.js');
  const store = globalThis.HakimiStore;
  assert.ok(store);

  const changes = [];
  const off = store.subscribe('activePage', (next, prev) => changes.push([prev, next]));
  store.set('activePage', 'market');
  store.set('activePage', 'market'); // 相同值不重复广播
  store.set('activePage', 'memory');
  off();
  store.set('activePage', 'persona');
  assert.deepEqual(changes, [[undefined, 'market'], ['market', 'memory']]);

  store.markDirty('social-v2', true);
  assert.equal(store.isDirty('social-v2'), true);
  assert.equal(store.isDirty(), true);
  store.markDirty('social-v2', false);
  assert.equal(store.isDirty(), false);

  let runs = 0;
  const p1 = store.runSingleFlight('poll:status', async () => {
    runs += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'ok';
  });
  const p2 = store.runSingleFlight('poll:status', async () => {
    runs += 1;
    return 'dup';
  });
  assert.equal(await p1, 'ok');
  assert.equal(await p2, undefined);
  assert.equal(runs, 1);
});
