import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSilenceJudge } from '../src/silence-judge.js';
import { evaluateSilence } from '../src/bridge/wake-policy.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import {
  createMemoryAndLoopMonitor,
  buildSanitizedDiagnosticBundle,
} from '../src/runtime-stability.js';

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

console.log('=== P5 第五批（主链路接线 + P5-6 长期挂机稳定性）行为回归测试 ===');

await test('1. P5-4 主链路接线：evaluateSilence 透传 senderId/mentionedUserIds 拦截他人双人对话防抢话', async () => {
  const judge = createSilenceJudge({ mode: 'active', threshold: 0.45, judgeDriver: 'rule-only' });
  const res = await evaluateSilence({
    cfg: { socialV2: { silenceJudge: { judgeDriver: 'rule-only' } } },
    silenceJudge: judge,
    semanticAux: null,
    key: 'qq:group:77777',
    reason: 'random',
    plainContent: '你把刚才那份表格发我看看吧',
    recentMessages: [],
    isDirect: false,
    senderId: '1001',
    mentionedUserIds: ['2002'],
    selfUserId: '9999',
  });
  assert.equal(res.blocked, true, '群内 @ 他人的消息经 evaluateSilence 透传后应被拦截防抢话');
  assert.match(res.reason, /他人对话防抢话/);
});

await test('2. P5-2 主链路接线：addFact 拦截明显玩笑覆盖已确认事实 + 主动回忆提示带 12h 冷却', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-p5-b5-mem-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    const first = mem.addFact({
      scope: 'qq:private:10001',
      ownerUid: '10001',
      category: '计划',
      factKey: 'exam.plan',
      content: '主人准备年底参加计算机考研',
      importance: 5,
      nowMs: now - 20 * 86_400_000,
    });
    assert.equal(first.ok, true);

    // 明显玩笑不能覆盖同 factKey 的已确认事实
    const jokeAttempt = mem.addFact({
      scope: 'qq:private:10001',
      ownerUid: '10001',
      category: '计划',
      factKey: 'exam.plan',
      content: '其实我要去火星考研，开玩笑的哈哈',
      importance: 4,
      nowMs: now,
    });
    assert.equal(jokeAttempt.ok, false);
    assert.equal(jokeAttempt.reason, 'joke_cannot_override_confirmed');

    // 私聊召回时触发主动回忆提示，短时间内再次召回受 12h 冷却不刷屏
    const inj1 = mem.buildPromptInjection({
      scope: 'qq:private:10001',
      query: '最近考研复习好累呀',
      speakerId: '10001',
      maxChars: 900,
      nowMs: now,
    });
    assert.match(inj1, /主动回忆提示/);
    const inj2 = mem.buildPromptInjection({
      scope: 'qq:private:10001',
      query: '最近考研复习好累呀',
      speakerId: '10001',
      maxChars: 900,
      nowMs: now + 60_000,
    });
    assert.equal(inj2.includes('主动回忆提示'), false, '12 小时冷却期内不得重复注入主动回忆提示');

    // P5-6: SQLite 自动维护 quick_check + wal_checkpoint
    const maint = mem.runMaintenance();
    assert.equal(maint.ok, true);
    assert.equal(maint.integrityOk, true);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

await test('3. P5-6 内存增长趋势预警、事件循环监控与脱敏诊断包导出', () => {
  const mon = createMemoryAndLoopMonitor({ maxSamples: 10, heapGrowthWarnMiB: 32, eventLoopP95WarnMs: 200 });
  mon.sampleNow({ rss: 100 * 1024 * 1024, heapUsed: 40 * 1024 * 1024, external: 5 * 1024 * 1024 });
  mon.sampleNow({ rss: 160 * 1024 * 1024, heapUsed: 80 * 1024 * 1024, external: 6 * 1024 * 1024 });
  const health = mon.getHealthSummary();
  assert.equal(health.status, 'warn');
  assert.ok(health.warnings.some((w) => w.startsWith('heap_growth_high')));
  mon.stop();

  const fakeKey = ['sk', '-', 'abcdefgh12345678'].join('');
  const diag = buildSanitizedDiagnosticBundle({
    version: '4.8.2',
    memoryHealth: health,
    sqliteHealth: { ok: true, integrityOk: true },
    recentErrors: [{ ts: Date.now(), stage: 'fetch', message: `failed with ${fakeKey} at C:\\Users\\test\\secret.json` }],
  });
  const serialized = JSON.stringify(diag);
  assert.equal(serialized.includes(fakeKey), false, '诊断包不得泄露 API Key');
  assert.equal(serialized.includes('secret.json'), false, '诊断包不得泄露本机绝对路径');
  assert.match(serialized, /REDACTED_KEY/);
  assert.match(serialized, /REDACTED_PATH/);
});

console.log(`=== 完成：${passed} 项通过 ===`);
