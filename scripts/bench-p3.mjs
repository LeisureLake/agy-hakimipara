import assert from 'node:assert/strict';
import { selectHybridMemories, fuseRrfAndMmr } from '../src/bm25-search.js';
import { resolvePrivateFastMergeWaitMs, resolveSmartDirectMergeWaitMs, } from '../src/message-merge.js';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createLoadMonitor } from '../src/load-monitor.js';
import { appendFileSync } from 'node:fs';
const queryText = '周末你还记得我们上个月在河边一起讨论的那台夜景摄影相机叫什么名字吗？';
const items = Array.from({ length: 48 }, (_, id) => ({
    id,
    content: '周末摄影相机 夜景构图 河边散步 ' + id + ' 旅行随记和拍照技巧',
}));
const baseline = { limit: 8, queryText };
const cached = { ...baseline, getDocumentKey: (item) => item };
const checks = [];
const report = [
    '### 本地回复路径性能（合成样本）',
    '',
    '| 阶段 | P50 ms | P95 ms | P95 上限 ms |',
    '|---|---:|---:|---:|',
];
function stats(label, times, limit) {
    times.sort((a, b) => a - b);
    const pct = (p) => times[Math.ceil(times.length * p) - 1];
    const p95 = pct(0.95);
    report.push('| ' + label + ' | ' + pct(0.5).toFixed(3) + ' | ' + p95.toFixed(3) + ' | ' + limit + ' |');
    if (p95 > limit)
        checks.push(label + ' P95 exceeded ' + limit + ' ms');
    return pct(0.5);
}
for (const [name, run] of [
    ['上下文检索', (opts) => selectHybridMemories(items, opts)],
    ['记忆融合', (opts) => fuseRrfAndMmr([{ items }], opts)],
]) {
    const reference = run(baseline);
    assert.ok(reference.length > 0);
    assert.deepEqual(run(cached), reference);
    const times = [[], []];
    for (let i = 0; i < 240; i++) {
        for (const j of i % 2 ? [1, 0] : [0, 1]) {
            const start = performance.now();
            run(j ? cached : baseline);
            if (i >= 40)
                times[j].push(performance.now() - start);
        }
    }
    const cold = stats(name + ' · 无缓存', times[0], 25);
    const warm = stats(name + ' · 缓存', times[1], 10);
    if (warm > cold * 0.9)
        checks.push(name + ' 缓存 P50 改善不足 10%');
}
const queue = createMessageIntake({ loadMonitor: createLoadMonitor(), convKey: (_, id) => id });
const batches = [];
for (let i = 0; i < 45; i++) {
    const start = performance.now();
    const jobs = [];
    for (let g = 0; g < 32; g++) {
        for (let m = 1; m <= 16; m++) {
            const ticket = {};
            queue.reserve(ticket, String(g), { message_id: m });
            jobs.push(queue.waitForTurn(ticket, true).then(() => ticket.release()));
        }
    }
    await Promise.all(jobs);
    if (i >= 5)
        batches.push(performance.now() - start);
}
stats('32 群 512 条入队与释放', batches, 80);
const opts = {
    lastMessageText: queryText,
    smartMerge: true,
    adaptiveQuestions: true,
    punctFastMs: 220,
};
assert.equal(resolvePrivateFastMergeWaitMs(opts), 120);
assert.equal(resolveSmartDirectMergeWaitMs({ ...opts, isGroup: true, reason: 'atMention' }), 150);
const output = report.join('\n') + '\n';
console.log(output);
if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, output);
assert.deepEqual(checks, []);
