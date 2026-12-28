import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createMessageIntake } from '../src/bridge/message-intake.js';
import { createLoadMonitor } from '../src/load-monitor.js';
import { createPluginWorkQuota } from '../src/extensions/work-quota.js';
import { createPerformanceWindow } from '../src/turn-performance.js';
import { createSilenceJudge } from '../src/silence-judge.js';
import { createBotLoopGuard, computeDynamicGroupCadence } from '../src/group-intelligence.js';
import { buildProactiveMemoryRecallHint } from '../src/memory/memory-v3-intelligence.js';
import { createMemoryAndLoopMonitor } from '../src/runtime-stability.js';
const seconds = Number(process.argv[2] || 120);
assert.ok(Number.isFinite(seconds) && seconds >= 10 && seconds <= 86400 && global.gc, 'Use npm run perf:soak -- <seconds>, 10 to 86400');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-soak-'));
let memory;
try {
    const active = (memory = createSqliteMemoryEngine({ stateDir: dir }));
    const monitor = createLoadMonitor(128);
    const queue = createMessageIntake({
        loadMonitor: monitor,
        convKey: (kind, id) => kind + ':' + id,
    });
    const pool = createPluginWorkQuota();
    const history = createPerformanceWindow(256, (v, p) => v[Math.ceil((v.length * p) / 100) - 1]);
    const judge = createSilenceJudge({ mode: 'active', threshold: 0.45, judgeDriver: 'rule-only' });
    const loopGuard = createBotLoopGuard({ knownBotIds: ['8888'], maxAlternatingTurns: 3 });
    const stabMonitor = createMemoryAndLoopMonitor({ maxSamples: 60 });
    const scopes = Array.from({ length: 16 }, (_, i) => 'group:' + (10001 + i));
    const nowBase = Date.now();
    const facts = scopes.map((scope) => active.addFact({
        scope,
        factKey: 'camera.hobby',
        content: '上周在河边拍摄夜景相机照片',
        importance: 5,
        nowMs: nowBase - 20 * 86_400_000,
    }));
    const dmPlanFact = active.addFact({
        scope: 'qq:private:10001',
        ownerUid: '10001',
        visibility: 'dm',
        factKey: 'dm.exam',
        content: '主人计划年底参加个人考试',
        importance: 5,
        nowMs: nowBase - 20 * 86_400_000,
    });
    let rounds = 0, p5PeerBlocked = 0, p5MaintRuns = 0;
    async function batch() {
        const scope = scopes[rounds % 16];
        const hits = active.recall({ scope, query: '夜景相机照片' });
        assert.ok(hits.some((row) => row.id === facts[rounds % 16].id));
        assert.ok(hits.every((row) => row.scope === scope));
        // P5-2: 置信度防玩笑覆盖 + 群聊主动回忆严守私聊隐私隔离
        const jokeRes = active.addFact({
            scope,
            factKey: 'camera.hobby',
            content: '其实我讨厌相机，开玩笑的哈哈',
            importance: 4,
        });
        assert.equal(jokeRes.reason, 'joke_cannot_override_confirmed');
        const grpProactive = buildProactiveMemoryRecallHint({
            facts: [
                {
                    id: dmPlanFact.id,
                    content: '主人计划年底参加个人考试',
                    scope: 'qq:private:10001',
                    visibility: 'private',
                    importance: 5,
                    updatedAt: nowBase - 20 * 86_400_000,
                },
            ],
            currentScope: scope,
            isPrivateSession: false,
            queryText: '最近考试好累',
            nowMs: Date.now(),
        });
        assert.equal(grpProactive, null, '群聊主动回忆严禁泄露私聊秘密');
        // P5-4: 群聊他人对话防抢话 + 多机器人防互聊 + 动态调频
        const vPeer = judge.evaluate({
            key: scope,
            reason: 'random',
            text: '你把文档发我一下',
            senderId: '1001',
            mentionedUserIds: ['2002'],
            selfUserId: '9999',
        });
        if (vPeer.blocked)
            p5PeerBlocked += 1;
        loopGuard.noteSelfReply(scope, Date.now());
        loopGuard.evaluateIncoming(scope, {
            userId: '8888',
            senderName: '某Bot',
            nowMs: Date.now() + 1000,
        });
        computeDynamicGroupCadence([{ isSelf: false, userId: '1001', time: Date.now() - 1000 }], Date.now());
        await Promise.all(scopes.map(async (key, i) => {
            const ticket = {};
            queue.reserve(ticket, key, { message_id: rounds * 16 + i + 1 });
            try {
                await queue.waitForTurn(ticket, true);
                await pool.run('p' + i, async () => {
                    const now = Date.now();
                    const t = { receivedAt: now, textAt: now + 10, ackAt: now + 15, chat: 'group' };
                    history.record(t, 'acknowledged');
                    monitor.record(key, t);
                });
            }
            finally {
                ticket.release();
            }
            assert.ok(queue.isClear(key));
        }));
        assert.equal(pool.snapshot().plugins, 0);
        assert.equal(monitor.snapshot().live.intake, 0);
        if (++rounds % 20 === 0)
            assert.ok(history.snapshot().n <= 256);
        if (rounds % 80 === 0) {
            const mRes = active.runMaintenance();
            assert.equal(mRes.ok, true, 'SQLite 压测定期维护 quick_check 必须通过');
            p5MaintRuns += 1;
            stabMonitor.sampleNow();
        }
    }
    for (let n = 0; n < 120; n++)
        await batch();
    function sample() {
        global.gc?.();
        const { heapUsed, heapTotal, external, rss } = process.memoryUsage();
        return { heapUsed, heapTotal, external, rss };
    }
    const initial = sample();
    const start = performance.now();
    let next = start + 5000, samples = 0;
    while (performance.now() - start < seconds * 1000) {
        await batch();
        await wait(5);
        if (performance.now() >= next) {
            const current = sample();
            samples++;
            if (samples % 6 === 0)
                console.log({ rounds, rssMiB: Math.round(current.rss / 1048576) });
            next += 5000;
        }
    }
    const final = sample();
    const delta = (key) => Math.round((final[key] - initial[key]) / 1024);
    const stabSummary = stabMonitor.getHealthSummary();
    stabMonitor.stop();
    const result = {
        seconds,
        messages: (rounds - 120) * 16,
        samples: samples + 2,
        p5PeerBlocked,
        p5MaintRuns,
        eventLoopP95Ms: stabSummary.latest?.eventLoopP95Ms ?? 0,
        heapCapacityKiB: delta('heapTotal'),
        heapKiB: delta('heapUsed'),
        externalKiB: delta('external'),
        rssKiB: delta('rss'),
    };
    console.log(result);
    // RSS includes V8's reserved heap. Limit resident growth beyond new capacity
    // separately, since heapUsed alone misses native allocations.
    assert.ok(result.rssKiB - Math.max(0, result.heapCapacityKiB) < 96 * 1024, 'native RSS growth exceeded budget');
    assert.ok(result.heapKiB < 16384 && result.externalKiB < 16384, 'retained memory growth exceeded 16 MiB');
}
finally {
    memory?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
}
