import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createMemoryAndLoopMonitor,
  createStabilityMaintenanceScheduler,
  buildSanitizedDiagnosticBundle,
} from '../src/runtime-stability.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createUsageAndSystemRoutes } from '../src/routes/usage-and-system.js';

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

console.log('=== P5 第六批（定时维护调度 + 诊断 API + 脱敏包）行为回归测试 ===');

await test('1. createStabilityMaintenanceScheduler 立即执行 SQLite 自检维护并安全启停不阻塞进程', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p5-b6-sched-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const mon = createMemoryAndLoopMonitor({ maxSamples: 8 });
    const sched = createStabilityMaintenanceScheduler({
      memoryMonitor: mon,
      sqliteMemory: mem,
      sampleIntervalMs: 60_000,
      maintenanceIntervalMs: 3600_000,
      log: () => {},
    });
    sched.start();
    const res = sched.runMaintenanceNow();
    assert.equal(res.ok, true);
    assert.equal(res.integrityOk, true);
    assert.equal(sched.getLastMaintenance().ok, true);
    sched.stop();
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('2. GET /api/system/stability-diagnostics 返回完整脱敏诊断包与沉默判官统计并支持 maintain=1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p5-b6-api-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    let captured = null;
    const url = new URL('http://127.0.0.1:8787/api/system/stability-diagnostics?maintain=1');
    const liveTask = { id: 'active', status: 'running' };
    const handler = createUsageAndSystemRoutes({
      remoteTaskRunner: { listTasks: () => [liveTask] },
      getCfg: () => ({}),
      getApi: () => ({}),
      getIsAgyBackend: () => true,
      getDshReady: () => true,
      getState: () => ({}),
      getCurrentMode: () => 'reserved2',
      sqliteMemory: mem,
      silenceJudge: { getStats: () => ({ mode: 'active', totalEvaluated: 10, actuallyBlocked: 4 }) },
      getLocalVersionInfo: () => ({ version: '4.8.2' }),
      redactSensitiveText: (s) => String(s || ''),
      log: () => {},
    });
    const handled = await handler(
      { method: 'GET', headers: {} },
      {},
      url,
      { sendJson: (payload, code = 200) => { captured = { payload, code }; } },
    );
    assert.equal(handled, true);
    assert.equal(captured.code, 200);
    assert.equal(captured.payload.ok, true);
    assert.equal(captured.payload.diagnostics.sqliteHealth.ok, true);
    assert.equal(liveTask.status, 'running');
    assert.equal(captured.payload.diagnostics.startupRecovery, null);
    assert.equal(captured.payload.diagnostics.silenceJudgeStats.actuallyBlocked, 4);
    assert.ok(captured.payload.diagnostics.memoryHealth.latest.rssMiB > 0);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('3. buildSanitizedDiagnosticBundle 对多形态密钥与跨平台路径均脱敏', () => {
  const ghp = ['ghp', '_', '1234567890abcdef1234'].join('');
  const bundle = buildSanitizedDiagnosticBundle({
    version: '4.8.2',
    recentErrors: [`err ${ghp} in /Users/alice/private.key`],
  });
  const txt = JSON.stringify(bundle);
  assert.equal(txt.includes(ghp), false);
  assert.equal(txt.includes('private.key'), false);
});

console.log(`=== 完成：${passed} 项通过 ===`);
