import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runStartupRecoveryAudit } from '../src/startup-recovery.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createAgyDailySchedule } from '../src/agy-daily-schedule.js';
import { createSemanticAuxClient } from '../src/semantic-backend.js';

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

await test('2. #318 日程兜底分支传递 fixedBackground 且默认角色名不硬编码“猫猫”，语义归纳注入反破壁红线', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-318-'));
  try {
    const sched = createAgyDailySchedule({
      rootDir: tmpDir,
      getRoleName: () => '',
      getRoleText: () => '',
    });
    sched.updateConfig({ enabled: true, fixedBackground: '星际空间站档案馆管理员' });
    const day = sched.getCurrentSlot(Date.parse('2026-12-27T12:00:00+08:00')).day;
    const joined = JSON.stringify(day.slots || []);
    assert.equal(joined.includes('猫猫'), false, '未配置角色名时日程兜底不得硬编码“猫猫”');
    assert.match(joined, /日常起居空间|日常着装/, '配置 fixedBackground 后 ensureDaySync 兜底应走自定义背景文案');

    const capturedPrompts = [];
    const sem = createSemanticAuxClient({
      getConfig: () => ({ enabled: true, backend: 'openai-compatible', openaiBaseUrl: 'http://127.0.0.1:9999/v1', openaiApiKey: 'test', openaiModel: 'm1' }),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body || '{}'));
        capturedPrompts.push(String(body.messages?.[0]?.content || ''));
        return {
          ok: true,
          async text() {
            return JSON.stringify({ choices: [{ message: { content: '{"summary":"正常近况","facts":[],"relation":"朋友","aliases":[],"tags":[],"jokes":[],"relations":[]}' } }] });
          },
        };
      },
    });
    await sem.consolidateEventsWithLlm({ scope: 'qq:private:1001', roleName: '林晚', events: [{ userId: '1001', nickname: '小王', text: '今天去看展了' }] });
    await sem.consolidateMemberProfileWithLlm({ groupId: 'private', userId: '1001', nickname: '小王', roleName: '林晚', messages: ['今天去看展了'] });
    assert.equal(capturedPrompts.length, 2);
    assert.match(capturedPrompts[0], /反破壁与反元调试红线/);
    assert.match(capturedPrompts[1], /反破壁与反元调试红线/);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

console.log(`=== 完成：${passed} 项通过 ===`);
