import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupRotatedArchive, selectOverflowRotatedIds } from '../src/client-ls-maintenance.js';
import { AgyApiClient, normalizeContextGuardConfig } from '../src/agy-client.js';

test('normalizeContextGuardConfig: pruneRotatedArchives 默认关闭且严格布尔开启，keepRotatedArchives 钳制 0..20', () => {
  const def = normalizeContextGuardConfig({});
  assert.equal(def.pruneRotatedArchives, undefined);
  assert.equal(def.keepRotatedArchives, undefined);

  const nonBool = normalizeContextGuardConfig({ pruneRotatedArchives: 'true' });
  assert.equal(nonBool.pruneRotatedArchives, undefined);

  const onDefault = normalizeContextGuardConfig({ pruneRotatedArchives: true });
  assert.equal(onDefault.pruneRotatedArchives, true);
  assert.equal(onDefault.keepRotatedArchives, 3);

  const clampedLow = normalizeContextGuardConfig({ pruneRotatedArchives: true, keepRotatedArchives: -5 });
  assert.equal(clampedLow.keepRotatedArchives, 0);

  const clampedHigh = normalizeContextGuardConfig({ pruneRotatedArchives: true, keepRotatedArchives: 99 });
  assert.equal(clampedHigh.keepRotatedArchives, 20);
});

test('selectOverflowRotatedIds: 按 FIFO 返回超出保留数的最旧归档 ID', () => {
  assert.deepEqual(selectOverflowRotatedIds(['c1', 'c2'], 3), []);
  assert.deepEqual(selectOverflowRotatedIds(['c1', 'c2', 'c3'], 3), []);
  assert.deepEqual(selectOverflowRotatedIds(['c1', 'c2', 'c3', 'c4'], 2), ['c1', 'c2']);
  assert.deepEqual(selectOverflowRotatedIds(['c1', 'c2'], 0), ['c1', 'c2']);
});

test('cleanupRotatedArchive: 绝不枚举历史，仅在显式开启、非受保护、IDLE、archived=true 且标签严格为 [qq-cat, rotated] 时删除', async () => {
  const deletedCalls = [];
  const baseAnn = { archived: true, title: '[QQ猫猫] qq:group:100', tags: ['qq-cat', 'rotated'] };
  const baseInfo = { conversationId: 'rot-1', state: { runState: 'RUN_STATE_IDLE' }, annotations: baseAnn };

  const run = (opts = {}, data = baseInfo) => cleanupRotatedArchive({
    enabled: true,
    id: 'rot-1',
    isProtected: () => false,
    rpc: async (name, body) => {
      if (name.endsWith('/GetConversation')) return { conversation: data };
      deletedCalls.push([name, body]);
      return {};
    },
    ...opts,
  });

  // 各类拒绝场景：均不得触发 DeleteCascadeTrajectory
  assert.deepEqual(await run({ enabled: false }), { deleted: false, gone: false });
  assert.deepEqual(await run({ id: '' }), { deleted: false, gone: false });
  assert.deepEqual(await run({ isProtected: () => true }), { deleted: false, gone: false });

  // 异步 GetConversation 期间变为受保护会话，必须取消删除
  let checks = 0;
  assert.deepEqual(await run({ isProtected: () => ++checks >= 2 }), { deleted: false, gone: false });

  // 不支持 ConversationService 的老客户端：保留归档且不标记 gone
  assert.deepEqual(await run({
    rpc: async () => { throw new Error('405 Unimplemented method'); },
  }), { deleted: false, gone: false });

  // 会话本身已不存在（404 / NOT_FOUND）：标记 gone=true 以便清理本地残留队列，且不调 Delete
  assert.deepEqual(await run({
    rpc: async () => { throw new Error('HTTP 404 NOT_FOUND'); },
  }), { deleted: false, gone: true });

  // 各种元数据不符：不得删除
  for (const patch of [
    { archived: false },
    { tags: ['qq-cat'] },
    { tags: ['qq-cat', 'semantic-aux'] },
    { tags: ['qq-cat', 'rotated', 'pinned'] },
    { tags: ['user-tag', 'rotated'] },
  ]) {
    assert.deepEqual(
      await run({}, { ...baseInfo, annotations: { ...baseAnn, ...patch } }),
      { deleted: false, gone: false },
    );
  }
  for (const badData of [
    {},
    { ...baseInfo, conversationId: 'other-id' },
    { ...baseInfo, state: { runState: 'RUN_STATE_RUNNING' } },
  ]) {
    assert.deepEqual(await run({}, badData), { deleted: false, gone: false });
  }
  assert.deepEqual(deletedCalls, []);

  // 全部校验通过：精确删除
  assert.deepEqual(await run({}), { deleted: true, gone: true });
  assert.deepEqual(deletedCalls, [
    ['exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: 'rot-1' }],
  ]);
});

test('AgyApiClient: 换新后登记 rotatedArchiveIds 并按 FIFO 精准修剪，同时保护活跃与预热会话且支持持久化恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-155-rot-'));
  const stateFile = path.join(dir, 'agy-sessions.json');
  try {
    const pruned = [];
    const client = new AgyApiClient({
      stateFile,
      contextGuard: { enabled: true, pruneRotatedArchives: true, keepRotatedArchives: 2 },
    });
    client._archiveRotatedConversation = async () => true;
    client._pruneRotatedArchive = async (cid, opts) => {
      if (opts.isProtected(cid)) return { deleted: false, gone: false };
      pruned.push(cid);
      return { deleted: true, gone: true };
    };

    const sessionId = 'sess-group-1';
    client._sessions.set(sessionId, {
      sessionId,
      sessionKey: 'qq:group:100',
      conversationId: 'conv-1',
      convTurns: 5,
      lastPromptTokens: 30000,
      rotationCount: 0,
      rotatedArchiveIds: [],
      queue: [],
      running: false,
    });

    // 连续 4 次换新：保留最近 2 个（conv-3, conv-4），按 FIFO 清理 conv-1, conv-2
    for (let i = 1; i <= 4; i += 1) {
      const s = client._sessions.get(sessionId);
      s.conversationId = `conv-${i}`;
      s.convTurns = 5;
      const rot = client.rotateSessionConversation(sessionId, `rot-${i}`);
      assert.equal(rot.rotated, true);
      await new Promise((r) => setTimeout(r, 10));
      if (s._rotatePruneChain) await s._rotatePruneChain;
    }

    assert.deepEqual(pruned, ['conv-1', 'conv-2']);
    assert.deepEqual(client._sessions.get(sessionId).rotatedArchiveIds, ['conv-3', 'conv-4']);

    // 保护规则：若 conv-3 正在预热池里，即使把 keepRotatedArchives 降到 0 也绝不删除 conv-3
    client._standbyClientLsCascades.set('other-sess', { cascadeId: 'conv-3', createdAt: Date.now() });
    client.setContextGuard({ enabled: true, pruneRotatedArchives: true, keepRotatedArchives: 0 });
    await client._sessions.get(sessionId)._rotatePruneChain;
    assert.deepEqual(pruned, ['conv-1', 'conv-2', 'conv-4']);
    assert.deepEqual(client._sessions.get(sessionId).rotatedArchiveIds, ['conv-3']);

    // 持久化与重启恢复验证
    client.flushStateSync();
    const reloaded = new AgyApiClient({
      stateFile,
      contextGuard: { enabled: true, pruneRotatedArchives: false },
    });
    assert.deepEqual(reloaded._sessions.get(sessionId).rotatedArchiveIds, ['conv-3']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
