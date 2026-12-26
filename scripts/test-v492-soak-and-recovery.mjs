import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStartupRecoveryAudit } from '../src/startup-recovery.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';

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

console.log('=== v4.9.2 重启自恢复校验与 SQLite 自检回归测试 ===');

await test('1. 异常重启自恢复：识别宽限期内错过提醒、归档超 24h 陈旧一次性提醒、标记孤儿运行任务', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-recovery-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    const removedIds = [];
    const mockReminderStore = {
      list: () => [
        { id: 'r-recent', key: 'qq:private:1001', scheduleType: 'once', nextFireAt: now - 30 * 60_000, message: '记得喝水' },
        { id: 'r-stale', key: 'qq:private:1001', scheduleType: 'once', nextFireAt: now - 48 * 3600_000, message: '前天的旧提醒' },
        { id: 'r-future', key: 'qq:private:1001', scheduleType: 'daily', nextFireAt: now + 3600_000, message: '未来提醒' },
      ],
      remove: (id) => removedIds.push(id),
    };
    const interruptedIds = [];
    const mockRemoteTaskRunner = {
      listTasks: () => [
        { id: 't-orphan-1', originKey: 'qq:private:1001', status: 'running' },
        { id: 't-done-2', originKey: 'qq:private:1001', status: 'completed' },
      ],
      markInterrupted: (id) => interruptedIds.push(id),
    };

    const res = runStartupRecoveryAudit({
      reminderStore: mockReminderStore,
      remoteTaskRunner: mockRemoteTaskRunner,
      sqliteMemory: mem,
      nowMs: now,
    });

    assert.equal(res.ok, true);
    assert.equal(res.sqliteHealth.ok, true);
    assert.equal(res.recoveredMissedReminders.length, 1);
    assert.equal(res.recoveredMissedReminders[0].id, 'r-recent');
    assert.equal(res.expiredStaleRemindersCount, 1);
    assert.deepEqual(removedIds, ['r-stale']);
    assert.equal(res.interruptedTasks.length, 1);
    assert.deepEqual(interruptedIds, ['t-orphan-1']);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

console.log(`=== 完成：${passed} 项通过 ===`);
