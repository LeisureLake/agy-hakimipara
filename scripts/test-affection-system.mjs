// MaiBot 风格六级好感度系统（-20 ~ 100）、高好感阻尼防崩、条目锁定与路由/MCP 接线离线单测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  AFFECTION_STAGES,
  DEFAULT_AFFECTION_CONFIG,
  computeAffectionBarPercent,
  computeDampedAffectionDelta,
  normalizeAffectionConfig,
  resolveAffectionStage,
  roundAffectionScore,
} from '../src/affection-system.js';
import { EventEmitter } from 'node:events';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createMemoryV2Routes } from '../src/routes/memory-v2.js';
import { executeAgyCliPrintTurn } from '../src/agy-client.js';

test('affection-system: 六级关系划分 (-20~100：不喜/正常/熟悉/亲近/亲密/思慕) 与边界夹紧', () => {
  assert.equal(AFFECTION_STAGES.length, 6);
  assert.deepEqual(AFFECTION_STAGES.map((s) => s.label), ['不喜', '正常', '熟悉', '亲近', '亲密', '思慕']);

  assert.equal(roundAffectionScore(-99), -20);
  assert.equal(roundAffectionScore(999), 100);
  assert.equal(computeAffectionBarPercent(-20), 0);
  assert.equal(computeAffectionBarPercent(40), 50);
  assert.equal(computeAffectionBarPercent(100), 100);

  assert.equal(resolveAffectionStage(-20).label, '不喜');
  assert.equal(resolveAffectionStage(-0.5).label, '不喜');
  assert.equal(resolveAffectionStage(0).label, '正常');
  assert.equal(resolveAffectionStage(19.9).label, '正常');
  assert.equal(resolveAffectionStage(20).label, '熟悉');
  assert.equal(resolveAffectionStage(39.9).label, '熟悉');
  assert.equal(resolveAffectionStage(40).label, '亲近');
  assert.equal(resolveAffectionStage(59.9).label, '亲近');
  assert.equal(resolveAffectionStage(60).label, '亲密');
  assert.equal(resolveAffectionStage(79.9).label, '亲密');
  assert.equal(resolveAffectionStage(80).label, '思慕');
  assert.equal(resolveAffectionStage(100).label, '思慕');
});

test('affection-system: 高好感阶梯负向阻尼、熟人善意斗嘴免伤与同日负面螺旋防崩', () => {
  const cfg = normalizeAffectionConfig({
    highDamperThreshold: 40,
    highDamperMultiplier: 0.5,
    negativeSpiralLimit: 2,
    negativeSpiralDecay: 0.5,
    dailyMaxDrop: 12,
  });

  // 1) 普通阶段 (15分「正常」) 受 -6 负面评价：无高好感阻尼，原样扣 6 分 -> 9 分
  const hitNormal = computeDampedAffectionDelta({ currentScore: 15, rawDelta: -6, config: cfg });
  assert.equal(hitNormal.appliedDelta, -6);
  assert.equal(hitNormal.afterScore, 9);
  assert.equal(hitNormal.damped, false);

  // 2) 亲近阶段 (48分) 受 -6 负面评价：乘以 0.5 阻尼 -> 仅扣 -3 分 -> 45 分
  const hitClose = computeDampedAffectionDelta({ currentScore: 48, rawDelta: -6, config: cfg });
  assert.equal(hitClose.appliedDelta, -3);
  assert.equal(hitClose.afterScore, 45);
  assert.equal(hitClose.damped, true);

  // 3) 亲密阶段 (68分) 与 思慕阶段 (88分) 承受更大缓冲
  const hitIntimate = computeDampedAffectionDelta({ currentScore: 68, rawDelta: -6, config: cfg });
  assert.ok(Math.abs(hitIntimate.appliedDelta) < 2.5);
  const hitYearning = computeDampedAffectionDelta({ currentScore: 88, rawDelta: -6, config: cfg });
  assert.equal(hitYearning.appliedDelta, -1.5);
  assert.equal(hitYearning.afterScore, 86.5);

  // 4) 熟人善意玩梗/日常斗嘴 (isFriendlyBanter=true)：熟悉阶段最多扣 0.5，亲密/思慕免伤 (0)
  const banterFamiliar = computeDampedAffectionDelta({
    currentScore: 28,
    rawDelta: -5,
    isFriendlyBanter: true,
    config: cfg,
  });
  assert.equal(banterFamiliar.appliedDelta, -0.5);

  const banterIntimate = computeDampedAffectionDelta({
    currentScore: 72,
    rawDelta: -5,
    isFriendlyBanter: true,
    config: cfg,
  });
  assert.equal(banterIntimate.appliedDelta, 0);

  // 5) 同日负面螺旋阻尼 + 单日最大扣分封顶 (dailyMaxDrop = 12)
  const spiralHit = computeDampedAffectionDelta({
    currentScore: 18,
    rawDelta: -6,
    dailyNegativeCount: 3, // 已超 negativeSpiralLimit=2 两步 -> ×0.25
    dailyNegativeDropUsed: 10,
    config: cfg,
  });
  assert.equal(spiralHit.appliedDelta, -1.5);

  const cappedHit = computeDampedAffectionDelta({
    currentScore: 18,
    rawDelta: -8,
    dailyNegativeCount: 0,
    dailyNegativeDropUsed: 11.2, // 当日仅剩 0.8 可扣空间
    config: cfg,
  });
  assert.equal(cappedHit.appliedDelta, -0.8);
});

test('memory-sqlite + routes: 好感度手动改分、条目锁定保护、被动升温封顶、态度注入与 AI 评估路由', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-affection-test-'));
  const mem = createSqliteMemoryEngine({ stateDir: tmpDir, affectionConfig: DEFAULT_AFFECTION_CONFIG });
  try {
    const now = Date.now();

    // 1) 被动日常互动升温最高停在 passiveWarmupCap (默认 24「熟悉」门槛)，绝不刷屏冲到 100
    for (let i = 0; i < 20; i += 1) {
      mem.recordEvent({
        scope: 'group:3001',
        groupId: '3001',
        userId: '66001',
        nickname: '话痨阿伟',
        text: `测试刷屏消息第 ${i} 条`,
        isSelf: false,
        isDirectToBot: true,
        ts: now + i * 100,
      });
    }
    const pWarm = mem.getMemberDetail({ groupId: '3001', userId: '66001' }).profile;
    assert.equal(pWarm.affinity, 24);
    assert.equal(pWarm.affinityStage.label, '熟悉');

    // 2) 通过 LLM 动态加分突破被动上限进入「亲密 / 思慕」，并验证高好感阻尼账本记录
    const up1 = mem.applyAffectionDelta({
      groupId: '3001',
      userId: '66001',
      delta: 6,
      reason: '深夜耐心帮忙排查代码 Bug',
      nowMs: now + 5000,
    });
    assert.equal(up1.ok, true);
    assert.equal(up1.afterScore, 30);

    // 管理员手动设置到 85（思慕）
    const setHigh = mem.setMemberAffection({
      groupId: '3001',
      userId: '66001',
      nickname: '话痨阿伟',
      affinity: 85,
      note: '老搭子',
      nowMs: now + 6000,
    });
    assert.equal(setHigh.ok, true);
    assert.equal(setHigh.afterScore, 85);
    assert.equal(setHigh.stage.label, '思慕');

    // 85 分「思慕」下偶发 -6 摩擦：阻尼保护仅扣 -1.5 -> 83.5
    const dampedDrop = mem.applyAffectionDelta({
      groupId: '3001',
      userId: '66001',
      delta: -6,
      reason: '打游戏抢人头拌嘴',
      nowMs: now + 7000,
    });
    assert.equal(dampedDrop.ok, true);
    assert.equal(dampedDrop.damped, true);
    assert.equal(dampedDrop.appliedDelta, -1.5);
    assert.equal(dampedDrop.afterScore, 83.5);

    // 3) 锁定条目后：LLM 自动加减与日常刷屏均不得改动分值
    mem.setMemberAffection({
      groupId: '3001',
      userId: '66001',
      locked: true,
      nowMs: now + 8000,
    });
    const blockedByLock = mem.applyAffectionDelta({
      groupId: '3001',
      userId: '66001',
      delta: -8,
      reason: '试图扣分',
      nowMs: now + 9000,
    });
    assert.equal(blockedByLock.ok, false);
    assert.equal(blockedByLock.locked, true);
    assert.equal(mem.getMemberDetail({ groupId: '3001', userId: '66001' }).profile.affinity, 83.5);

    // 4) 负好感「不喜」(-12) 不会被普通发消息洗白，且 Prompt 注入明确带「不喜」冷淡态度提示
    mem.setMemberAffection({
      groupId: '3001',
      userId: '66002',
      nickname: '杠精路人',
      affinity: -12,
      locked: false,
      nowMs: now + 10000,
    });
    mem.recordEvent({
      scope: 'group:3001',
      groupId: '3001',
      userId: '66002',
      nickname: '杠精路人',
      text: '喂喂喂理我一下',
      isSelf: false,
      isDirectToBot: true,
      ts: now + 11000,
    });
    assert.equal(mem.getMemberDetail({ groupId: '3001', userId: '66002' }).profile.affinity, -12);

    const dislikePrompt = mem.buildPromptInjection({
      scope: 'group:3001',
      query: '理我一下',
      speakerId: '66002',
    });
    assert.match(dislikePrompt, /不喜/);
    assert.match(dislikePrompt, /-12/);
    assert.match(dislikePrompt, /距离感/);

    // 5) 隐藏 QQ 号模式下按群友昵称反查真实数字 UID 调整好感
    const byNick = mem.applyAffectionDelta({
      groupId: '3001',
      nickname: '杠精路人',
      delta: 4,
      reason: '诚恳道歉缓和气氛',
      nowMs: now + 12000,
    });
    assert.equal(byNick.ok, true);
    assert.equal(byNick.userId, '66002');
    assert.equal(byNick.afterScore, -8);

    // 6) WebUI 路由测试 (/api/memory-v2/affection, /set, /eval, /config)
    const cfgObj = { allow: { groups: ['3001'] }, socialV2: { affection: { ...DEFAULT_AFFECTION_CONFIG } } };
    const handle = createMemoryV2Routes({
      getCfg: () => cfgObj,
      ROOT: tmpDir,
      readConfigObject: () => ({}),
      atomicWriteJson: (fp, d) => fs.writeFileSync(fp, JSON.stringify(d), 'utf8'),
      botPermissions: { getConfig: () => ({}), updateConfig: (x) => x },
      silenceJudge: { getStats: () => ({}), getConfig: () => ({}), updateConfig: (x) => x },
      sqliteMemory: mem,
      semanticAux: {
        evaluateAffectionWithLlm: async () => ({ delta: 3.5, isFriendlyBanter: false, reason: '真诚致谢并分享零食' }),
      },
      getMemContactsCached: async () => ({ friends: [], friendMap: new Map(), groupMap: new Map([['3001', '测试群']]) }),
      sanitizeDisplayName: (s) => String(s || '').trim(),
      getRoleName: () => '哈基米',
    });

    let ovResp = null;
    await handle({ method: 'GET', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/memory-v2/affection'), {
      readBody: async () => ({}),
      sendJson: (o) => { ovResp = o; },
    });
    assert.equal(ovResp?.ok, true);
    assert.equal(ovResp?.stageCounts?.yearning, 1);
    assert.equal(ovResp?.stageCounts?.dislike, 1);
    assert.equal(ovResp?.stageCounts?.locked, 1);

    // 已锁定成员调用 /eval 应返回 409 locked
    let lockedEvalCode = 200;
    await handle({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/memory-v2/affection/eval'), {
      readBody: async () => ({ groupId: '3001', userId: '66001' }),
      sendJson: (_o, code = 200) => { lockedEvalCode = code; },
    });
    assert.equal(lockedEvalCode, 409);

    // 未锁定成员调用 /eval 成功加 3.5 分 (-8 -> -4.5)
    let okEval = null;
    await handle({ method: 'POST', headers: {} }, {}, new URL('http://127.0.0.1:3120/api/memory-v2/affection/eval'), {
      readBody: async () => ({ groupId: '3001', userId: '66002' }),
      sendJson: (o) => { okEval = o; },
    });
    assert.equal(okEval?.ok, true);
    assert.equal(okEval?.result?.afterScore, -4.5);
  } finally {
    mem.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});

test('MCP, bridge & WebUI affection wiring completeness', () => {
  const mcpSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'mcp-onebot-safe.js'), 'utf8');
  const bridgeSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'bridge.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'console.html'), 'utf8');
  const memViewSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'views', 'memory.js'), 'utf8');
  assert.match(mcpSrc, /'qq_adjust_affection'/);
  assert.match(mcpSrc, /affectionDelta:/);
  assert.match(bridgeSrc, /六级好感度\(-20~100\)/);
  assert.match(bridgeSrc, /executeAgyCliPrintTurn/);
  assert.match(bridgeSrc, /cfg\.updater\?\.notifyOwnerQQ !== true/);
  assert.match(htmlSrc, /id="memPaneAffection"/);
  assert.match(memViewSrc, /loadMemAffectionTab/);
});

test('executeAgyCliPrintTurn: Linux/无桌面端 agy-cli --print 单轮语义调用兼容测试', async () => {
  const spawned = [];
  const mockSpawn = (bin, args, opts) => {
    spawned.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit('data', JSON.stringify({ event: 'init', init: { conversation_id: 'conv_cli_1' } }) + '\n');
      child.stdout.emit('data', JSON.stringify({ event: 'step_update', step_update: { step_index: 0, text_delta: '{"delta":2,' } }) + '\n');
      child.stdout.emit('data', JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', conversation_id: 'conv_cli_1', response: '{"delta":2,"reason":"ok"}' },
      }) + '\n');
      child.emit('close', 0);
    });
    return child;
  };

  const out = await executeAgyCliPrintTurn({
    binaryPath: '/usr/local/bin/agy',
    workspaceDir: os.tmpdir(),
    model: 'gemini-4-hydrogen-low',
    promptText: '测试单轮画像整理',
    timeoutMs: 20000,
    spawnImpl: mockSpawn,
  });

  assert.equal(out.conversationId, 'conv_cli_1');
  assert.equal(out.response, '{"delta":2,"reason":"ok"}');
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].bin, '/usr/local/bin/agy');
  assert.ok(spawned[0].args.includes('--print=测试单轮画像整理'));
});
