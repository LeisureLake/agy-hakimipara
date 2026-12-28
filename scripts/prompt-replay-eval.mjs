#!/usr/bin/env node
/**
 * 离线回放回归评测脚本 (scripts/prompt-replay-eval.mjs)
 *
 * 0 网络、0 Token 对以下 4 个关键子系统做确定性回放量化评测与红线校验：
 * 1. 沉默旁路判官：私聊 / 直接 @ 误杀数为 0，精确率 / 召回率 / F1 >= 0.85；
 * 2. L0 历史检索闭环：跨会话隔离泄露数为 0，Hit@5 >= 0.90，锚点上下文还原率 100%；
 * 3. 安全与输出护栏：上游配额/鉴权报错 100% 拦截、Markdown/Emoji 切分零损坏；
 * 4. 事前省流预估与 Prompt 信封红线：开关单调性成立且首轮/续聊信封不超阈值。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSilenceJudge } from '../src/silence-judge.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { estimatePreToggleSavings } from '../src/prompt-audit.js';
import { isUpstreamQuotaOrAuthError, buildLongForwardNodes, shouldPackLongForward, } from '../src/group-enhancements.js';
import { mdToPlain, splitForQQ } from '../src/md-to-plain.js';
import { buildFirstTurnSystemEnvelope, buildFollowUpEnvelope } from '../src/client-ls-runner.js';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'prompt-replay-cases.json');
const asJson = process.argv.includes('--json');
function evalSilenceJudge(cases) {
    const judge = createSilenceJudge({ mode: 'active', threshold: 0.45 });
    const now = Date.now();
    let tp = 0; // should skip & blocked
    let fp = 0; // expected speak & blocked
    let tn = 0; // expected speak & allowed
    let fn = 0; // should skip & allowed
    let directOrPrivateFalseBlocks = 0;
    const failures = [];
    for (const c of cases) {
        const recentMessages = c.recentSelf ? [{ isSelf: true, time: now - 30_000 }] : [];
        const res = judge.evaluate({
            key: c.key,
            reason: c.reason,
            text: c.text,
            recentMessages,
            isDirect: Boolean(c.isDirect),
            nowMs: now,
        });
        const actualSkip = Boolean(res.blocked);
        const expectedSkip = Boolean(c.expectedSkip);
        if ((c.isDirect || String(c.key).startsWith('private:')) && actualSkip) {
            directOrPrivateFalseBlocks += 1;
        }
        if (expectedSkip && actualSkip)
            tp += 1;
        else if (!expectedSkip && actualSkip) {
            fp += 1;
            failures.push({ id: c.id, type: 'false_block', text: c.text, score: res.score });
        }
        else if (!expectedSkip && !actualSkip)
            tn += 1;
        else {
            fn += 1;
            failures.push({ id: c.id, type: 'missed_skip', text: c.text, score: res.score });
        }
    }
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const accuracy = cases.length > 0 ? (tp + tn) / cases.length : 1;
    return {
        total: cases.length,
        tp,
        fp,
        tn,
        fn,
        directOrPrivateFalseBlocks,
        precision: Number(precision.toFixed(4)),
        recall: Number(recall.toFixed(4)),
        f1: Number(f1.toFixed(4)),
        accuracy: Number(accuracy.toFixed(4)),
        failures,
        pass: directOrPrivateFalseBlocks === 0 && f1 >= 0.85,
    };
}
function evalHistorySearch(dataset, cases) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-replay-'));
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir });
    const now = Date.now();
    try {
        for (let i = 0; i < dataset.length; i += 1) {
            const ev = dataset[i];
            const ts = now - (Number(ev.offsetDaysAgo) || 1) * 86_400_000 + i * 60_000;
            mem.recordEvent({
                scope: ev.scope,
                userId: ev.userId,
                nickname: ev.nickname,
                text: ev.text,
                isSelf: Boolean(ev.isSelf),
                ts,
            });
        }
        let searchQueries = 0;
        let searchHits = 0;
        let isolationTotal = 0;
        let isolationLeaks = 0;
        let contextTotal = 0;
        let contextOk = 0;
        const failures = [];
        for (const c of cases) {
            const afterTs = Number(c.daysAgo) > 0 ? now - Number(c.daysAgo) * 86_400_000 : 0;
            const res = mem.searchHistory({
                scope: c.scope,
                query: c.query,
                sender: c.sender || '',
                afterTs,
                limit: 5,
            });
            if (c.expectZeroHits) {
                isolationTotal += 1;
                if (!res.ok || (res.items || []).length > 0) {
                    isolationLeaks += 1;
                    failures.push({ id: c.id, type: 'isolation_leak', count: res.items?.length });
                }
                continue;
            }
            searchQueries += 1;
            const matched = (res.items || []).find((it) => String(it.text || '').includes(c.mustContainText));
            if (matched) {
                searchHits += 1;
                if (c.expectAnchorContextIncludes) {
                    contextTotal += 1;
                    const ctxRes = mem.getHistoryContext({
                        scope: c.scope,
                        eventId: matched.id,
                        before: 4,
                        after: 4,
                    });
                    const hasCtx = Boolean(ctxRes.ok &&
                        (ctxRes.items || []).some((x) => String(x.text || '').includes(c.expectAnchorContextIncludes)));
                    if (hasCtx)
                        contextOk += 1;
                    else
                        failures.push({
                            id: c.id,
                            type: 'context_miss',
                            expected: c.expectAnchorContextIncludes,
                        });
                }
            }
            else {
                failures.push({
                    id: c.id,
                    type: 'search_miss',
                    query: c.query,
                    expected: c.mustContainText,
                });
            }
        }
        const hitAt5 = searchQueries > 0 ? searchHits / searchQueries : 1;
        const contextAcc = contextTotal > 0 ? contextOk / contextTotal : 1;
        return {
            searchQueries,
            searchHits,
            hitAt5: Number(hitAt5.toFixed(4)),
            isolationTotal,
            isolationLeaks,
            contextTotal,
            contextOk,
            contextAcc: Number(contextAcc.toFixed(4)),
            failures,
            pass: isolationLeaks === 0 && hitAt5 >= 0.9 && contextAcc >= 1,
        };
    }
    finally {
        mem.close();
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
}
function evalGuardrails(guardrails) {
    const failures = [];
    for (const errText of guardrails.quotaErrorsMustHide || []) {
        if (!isUpstreamQuotaOrAuthError(errText)) {
            failures.push({ type: 'missed_quota_error', text: errText });
        }
    }
    for (const okText of guardrails.normalTextMustNotHide || []) {
        if (isUpstreamQuotaOrAuthError(okText)) {
            failures.push({ type: 'false_quota_error', text: okText });
        }
    }
    const plain = mdToPlain(guardrails.markdownSample || '');
    if (plain.includes('```') ||
        plain.includes('**') ||
        !plain.includes('https://example.com/a.png')) {
        failures.push({ type: 'md_to_plain_failed', plain });
    }
    const emojiLong = '🐱🎉'.repeat(120);
    const splitParts = splitForQQ(emojiLong, 25);
    if (splitParts.join('') !== emojiLong ||
        splitParts.some((p) => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(p))) {
        failures.push({ type: 'emoji_split_broken' });
    }
    const longMultiLine = '一\n二\n三\n四\n五\n六\n七\n八';
    if (!shouldPackLongForward(longMultiLine) ||
        buildLongForwardNodes(longMultiLine, { selfUserId: '100', selfNickname: 'cat' }).length === 0) {
        failures.push({ type: 'long_forward_failed' });
    }
    return {
        checks: (guardrails.quotaErrorsMustHide?.length || 0) +
            (guardrails.normalTextMustNotHide?.length || 0) +
            3,
        failures,
        pass: failures.length === 0,
    };
}
function evalSavingsAndPromptBudget(snapshots) {
    const offEst = estimatePreToggleSavings({ cfg: snapshots.allOff, overrides: { dailyTurns: 60 } });
    const stdEst = estimatePreToggleSavings({
        cfg: snapshots.standard,
        overrides: { dailyTurns: 60 },
    });
    const maxEst = estimatePreToggleSavings({
        cfg: snapshots.maxSaving,
        overrides: { dailyTurns: 60 },
    });
    const samplePrompt = '【会话令牌】tok123\n\n用户消息：你好';
    const firstOverhead = buildFirstTurnSystemEnvelope('', samplePrompt).length - samplePrompt.length;
    const followUpOverhead = buildFollowUpEnvelope(samplePrompt).length - samplePrompt.length;
    const monotonicSaved = offEst.alreadySavedDailyTokens < stdEst.alreadySavedDailyTokens &&
        stdEst.alreadySavedDailyTokens < maxEst.alreadySavedDailyTokens;
    const monotonicPotential = offEst.totalPotentialDailyTokens > stdEst.totalPotentialDailyTokens &&
        stdEst.totalPotentialDailyTokens >= maxEst.totalPotentialDailyTokens &&
        maxEst.totalPotentialDailyTokens === 0;
    const budgetOk = firstOverhead > 0 && firstOverhead < 1200 && followUpOverhead > 0 && followUpOverhead < 400;
    return {
        allOff: {
            savedDaily: offEst.alreadySavedDailyTokens,
            potentialDaily: offEst.totalPotentialDailyTokens,
        },
        standard: {
            savedDaily: stdEst.alreadySavedDailyTokens,
            potentialDaily: stdEst.totalPotentialDailyTokens,
        },
        maxSaving: {
            savedDaily: maxEst.alreadySavedDailyTokens,
            potentialDaily: maxEst.totalPotentialDailyTokens,
        },
        firstEnvelopeOverheadChars: firstOverhead,
        followUpEnvelopeOverheadChars: followUpOverhead,
        monotonicSaved,
        monotonicPotential,
        budgetOk,
        pass: monotonicSaved && monotonicPotential && budgetOk,
    };
}
const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
const silenceRes = evalSilenceJudge(fixture.silenceJudgeCases || []);
const historyRes = evalHistorySearch(fixture.historySearchDataset || [], fixture.historySearchCases || []);
const guardRes = evalGuardrails(fixture.guardrailCases || {});
const savingsRes = evalSavingsAndPromptBudget(fixture.savingsConfigSnapshots || {});
const allPass = silenceRes.pass && historyRes.pass && guardRes.pass && savingsRes.pass;
const report = {
    ok: allPass,
    generatedAt: new Date().toISOString(),
    silenceJudge: silenceRes,
    historySearch: historyRes,
    guardrails: guardRes,
    savingsAndBudget: savingsRes,
};
if (asJson) {
    console.log(JSON.stringify(report, null, 2));
}
else {
    console.log('\n📊 AGY哈基米控制台 · 离线回放回归评测报告 (0 Token)\n');
    console.log(`1. 沉默旁路判官 : ${silenceRes.pass ? 'PASS' : 'FAIL'} | N=${silenceRes.total} | Precision=${silenceRes.precision} | Recall=${silenceRes.recall} | F1=${silenceRes.f1} | 私聊/直@误杀=${silenceRes.directOrPrivateFalseBlocks}`);
    console.log(`2. L0 历史检索   : ${historyRes.pass ? 'PASS' : 'FAIL'} | Hit@5=${historyRes.searchHits}/${historyRes.searchQueries} (${(historyRes.hitAt5 * 100).toFixed(1)}%) | 上下文还原=${historyRes.contextOk}/${historyRes.contextTotal} | 跨会话泄露=${historyRes.isolationLeaks}`);
    console.log(`3. 安全输出护栏  : ${guardRes.pass ? 'PASS' : 'FAIL'} | 通过检查项=${guardRes.checks - guardRes.failures.length}/${guardRes.checks}`);
    console.log(`4. 省流预估&预算 : ${savingsRes.pass ? 'PASS' : 'FAIL'} | 已省(关/标/极)=${savingsRes.allOff.savedDaily}/${savingsRes.standard.savedDaily}/${savingsRes.maxSaving.savedDaily} | 首轮信封=${savingsRes.firstEnvelopeOverheadChars}字 | 续聊信封=${savingsRes.followUpEnvelopeOverheadChars}字\n`);
    if (!allPass) {
        console.error('❌ 存在未达标红线:', JSON.stringify(report, null, 2));
    }
}
if (!allPass)
    process.exit(1);
