#!/usr/bin/env node
/**
 * P6-1 端到端本地预处理性能基准脚本 (scripts/bench-p6-e2e.mjs)
 *
 * 实测三项核心能力并校验本地预处理额外耗时 P95 < 100ms：
 * 1. RecallCoalescer 并发请求合并（16 并发同查询 -> 仅 1 次底层检索）与缓存命中耗时；
 * 2. PromptPrefixCache 冷/热前缀构建 P50/P95；
 * 3. 本地预处理端到端（MessageIntake + PromptPrefixCache + RecallCoalescer + HookBudget）。
 */
import assert from 'node:assert/strict';
import { createRecallCoalescer } from '../src/memory/recall-coalescer.js';
import { createPromptPrefixCache } from '../src/prompt-prefix-cache.js';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createLoadMonitor } from '../src/load-monitor.js';
import { recordHookExecution, hookBudgetHealth } from '../src/extensions/hook-budget.js';
function pct(sorted, p) {
    if (!sorted.length)
        return 0;
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
}
function summarize(label, samples, limitMs) {
    const sorted = [...samples].sort((a, b) => a - b);
    const p50 = pct(sorted, 0.5);
    const p95 = pct(sorted, 0.95);
    const max = sorted[sorted.length - 1] ?? 0;
    const pass = p95 < limitMs;
    return { label, p50, p95, max, limitMs, pass };
}
// 1) RecallCoalescer 并发合并 + 缓存命中
const coalescer = createRecallCoalescer({ ttlMs: 4000, maxEntries: 64 });
let underlyingCalls = 0;
const key = coalescer.buildKey('group:10001', { q: '周末摄影相机', lim: 6 });
const fetchSim = async () => {
    underlyingCalls += 1;
    await new Promise((r) => setTimeout(r, 8));
    return [
        { id: 1, content: '夜景摄影相机讨论' },
        { id: 2, content: '河边散步' },
    ];
};
const concurrentOut = await Promise.all(Array.from({ length: 16 }, () => coalescer.run(key, fetchSim)));
assert.equal(underlyingCalls, 1, `16 并发同查询应合并为 1 次底层调用，实际=${underlyingCalls}`);
assert.equal(concurrentOut.length, 16);
const warmRecallTimes = [];
for (let i = 0; i < 200; i += 1) {
    const t0 = performance.now();
    const rows = await coalescer.run(key, fetchSim);
    warmRecallTimes.push(performance.now() - t0);
    assert.equal(rows.length, 2);
}
assert.equal(underlyingCalls, 1, '缓存命中期间不应再次穿透底层检索');
// 2) PromptPrefixCache 冷/热对比
const prefixCache = createPromptPrefixCache({ maxEntries: 32, ttlMs: 60_000 });
const buildLargePrefix = () => Array.from({ length: 40 }, (_, i) => `规则段落_${i}：保持自然人设与清晰表达`).join('\n');
const coldPrefixTimes = [];
const warmPrefixTimes = [];
for (let i = 0; i < 200; i += 1) {
    const t0 = performance.now();
    prefixCache.getOrBuild(`cold-${i}`, buildLargePrefix);
    coldPrefixTimes.push(performance.now() - t0);
    const t1 = performance.now();
    prefixCache.getOrBuild('warm-shared-persona', buildLargePrefix);
    warmPrefixTimes.push(performance.now() - t1);
}
// 3) 本地预处理端到端 (MessageIntake + PromptPrefixCache + RecallCoalescer + HookBudget)
const intake = createMessageIntake({ loadMonitor: createLoadMonitor(), convKey: (_, id) => id });
const hookRecord = { id: 'bench-ext' };
const e2eTimes = [];
for (let i = 0; i < 120; i += 1) {
    const t0 = performance.now();
    const ticket = {};
    intake.reserve(ticket, 'group:10001', { message_id: i + 1 });
    await intake.waitForTurn(ticket, true);
    prefixCache.getOrBuild('e2e-persona', buildLargePrefix);
    await coalescer.run(key, fetchSim);
    recordHookExecution(hookRecord, 'onAfterReply', 1.2, { failed: false });
    ticket.release();
    if (i >= 20)
        e2eTimes.push(performance.now() - t0);
}
const hookHealth = hookBudgetHealth(hookRecord);
assert.ok(hookHealth && hookHealth.runs >= 100);
const rows = [
    summarize('RecallCoalescer 缓存命中', warmRecallTimes, 5),
    summarize('PromptPrefixCache 冷构建', coldPrefixTimes, 5),
    summarize('PromptPrefixCache 热命中', warmPrefixTimes, 2),
    summarize('本地预处理端到端 (E2E)', e2eTimes, 100),
];
const lines = [
    '### P6-1 端到端本地预处理性能基准',
    '',
    '| 阶段 | P50 ms | P95 ms | MAX ms | P95 上限 ms | 状态 |',
    '|---|---:|---:|---:|---:|:---:|',
    ...rows.map((r) => `| ${r.label} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.max.toFixed(3)} | ${r.limitMs} | ${r.pass ? 'PASS' : 'FAIL'} |`),
    '',
    `- 并发合并实测：16 并发同查询 -> 底层调用 ${underlyingCalls} 次，stats=${JSON.stringify(coalescer.getStats())}`,
    `- 前缀缓存实测：stats=${JSON.stringify(prefixCache.getStats())}`,
];
console.log(lines.join('\n'));
const failed = rows.filter((r) => !r.pass);
assert.deepEqual(failed, [], `性能门禁未通过: ${failed.map((f) => f.label).join(', ')}`);
