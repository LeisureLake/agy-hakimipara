import assert from 'node:assert/strict';
import {
  watchWakeMessages,
  isExplicitCorrectionCancelText,
  cancelPendingRowsByCorrection,
} from '../src/bridge/message-intake.js';
import {
  analyzeAddresseeTarget,
  detectTopicClosure,
  createBotLoopGuard,
  computeDynamicGroupCadence,
} from '../src/group-intelligence.js';
import { createSilenceJudge } from '../src/silence-judge.js';
import {
  classifyMemoryConfidence,
  classifyTimelinePhase,
  buildProactiveMemoryRecallHint,
  buildConflictConfirmationHint,
} from '../src/memory/memory-v3-intelligence.js';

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

console.log('=== P5 第四批（纠正取消 + P5-4 群聊智能 + P5-2 长期记忆 3.0）行为回归测试 ===');

await test('1. P5-1 明确纠正消息复用 recallSignal 取消同发言人未发旧回合，不误杀他人消息', () => {
  assert.equal(isExplicitCorrectionCancelText('不对我说错了'), true);
  assert.equal(isExplicitCorrectionCancelText('刚才那个不算'), true);
  assert.equal(isExplicitCorrectionCancelText('今天晚饭吃什么好呢'), false);

  const rowA = { seq: 1, messageId: 'm1', userId: '1001', isSelf: false, text: '帮我查一下明天天气' };
  const rowB = { seq: 2, messageId: 'm2', userId: '2002', isSelf: false, text: '我也问个事' };
  const sigA = watchWakeMessages([rowA]);
  const sigB = watchWakeMessages([rowB]);
  assert.equal(sigA.aborted, false);
  assert.equal(sigB.aborted, false);

  const count = cancelPendingRowsByCorrection([rowA, rowB], '1001', '刚才那个不算');
  assert.equal(count, 1);
  assert.equal(sigA.aborted, true, '同发言人旧消息应被取消');
  assert.equal(sigB.aborted, false, '其他发言人消息不得被误杀');
});

await test('2. P5-4 多人对话目标识别：区分 to_bot / peer_to_peer（@他人、引用他人、双人连续互聊）/ open_group', () => {
  const now = Date.now();
  assert.equal(
    analyzeAddresseeTarget({ text: '在吗', senderId: '1001', mentionedUserIds: ['9999'], selfUserId: '9999' }).target,
    'to_bot',
  );
  assert.equal(
    analyzeAddresseeTarget({ text: '你来看下这个', senderId: '1001', mentionedUserIds: ['2002'], selfUserId: '9999' }).target,
    'peer_to_peer',
  );
  const twoPersonRecent = [
    { userId: '1001', isSelf: false, time: now - 30_000, text: '你到哪了' },
    { userId: '2002', isSelf: false, time: now - 20_000, text: '快到地铁站了' },
    { userId: '1001', isSelf: false, time: now - 10_000, text: '那我在出口等你' },
  ];
  const rDialogue = analyzeAddresseeTarget({
    text: '好，三分钟后见',
    senderId: '2002',
    selfUserId: '9999',
    recentMessages: twoPersonRecent,
    nowMs: now,
  });
  assert.equal(rDialogue.target, 'peer_to_peer');
  assert.equal(rDialogue.reason, 'active_two_person_dialogue');

  assert.equal(
    analyzeAddresseeTarget({ text: '大家周末准备去哪玩？', senderId: '3003', selfUserId: '9999', recentMessages: [] }).target,
    'open_group',
  );
});

await test('3. P5-4 话题结束判定、防多机器人互聊熔断与群活跃度动态调频', () => {
  assert.equal(detectTopicClosure('好哒谢谢，那先这样散会吧').closed, true);
  assert.equal(detectTopicClosure('那明天几点集合呀？').closed, false);

  // 沉默判官接入：双人对话防抢话 + 话题收尾扣分
  const judge = createSilenceJudge({ mode: 'active', threshold: 0.45 });
  const now = Date.now();
  const verdictPeer = judge.evaluate({
    key: 'qq:group:10086',
    reason: 'random',
    text: '你待会把文档发我一下吧',
    senderId: '1001',
    mentionedUserIds: ['2002'],
    selfUserId: '9999',
    nowMs: now,
  });
  assert.equal(verdictPeer.blocked, true, '群友 @ 他人对话时应被沉默判官拦截防抢话');

  // 多机器人互聊熔断
  const loopGuard = createBotLoopGuard({ knownBotIds: ['8888'], maxAlternatingTurns: 3, pingPongWindowMs: 15_000, cooldownMs: 60_000 });
  loopGuard.noteSelfReply('qq:group:1', 1000);
  assert.equal(loopGuard.evaluateIncoming('qq:group:1', { userId: '8888', senderName: '某Bot', nowMs: 3000 }).blocked, false);
  loopGuard.noteSelfReply('qq:group:1', 4000);
  assert.equal(loopGuard.evaluateIncoming('qq:group:1', { userId: '8888', senderName: '某Bot', nowMs: 6000 }).blocked, false);
  loopGuard.noteSelfReply('qq:group:1', 7000);
  const tripped = loopGuard.evaluateIncoming('qq:group:1', { userId: '8888', senderName: '某Bot', nowMs: 9000 });
  assert.equal(tripped.blocked, true);
  assert.equal(tripped.reason, 'bot_loop_tripped');

  // 动态调频：水群刷屏克制 vs 冷清群提权
  const floodMsgs = Array.from({ length: 65 }, (_, i) => ({ isSelf: false, userId: String(i % 8), time: now - i * 1000 }));
  const floodCad = computeDynamicGroupCadence(floodMsgs, now);
  assert.equal(floodCad.level, 'flood');
  assert.ok(floodCad.probabilityScale < 0.6 && floodCad.cooldownScale > 1.5);

  const quietCad = computeDynamicGroupCadence([{ isSelf: false, userId: '1', time: now - 10_000 }], now);
  assert.equal(quietCad.level, 'quiet');
  assert.ok(quietCad.probabilityScale > 1.0);
});

await test('4. P5-2 长期记忆 3.0：置信度分级、时间线识别、隐私隔离的主动回忆与冲突确认', () => {
  assert.equal(classifyMemoryConfidence('我下个月准备考研').level, 'confirmed');
  assert.equal(classifyMemoryConfidence('我准备去火星买房，开玩笑的哈哈').level, 'joke');
  assert.equal(classifyMemoryConfidence('好像听说他喜欢喝拿铁').level, 'inferred');

  assert.equal(classifyTimelinePhase('最近准备考研冲刺').phase, 'future_plan');
  assert.equal(classifyTimelinePhase('以前在上海住过两年').phase, 'past');

  const now = Date.now();
  const facts = [
    { id: 1, content: '主人计划年底参加考研', scope: 'qq:private:10001', visibility: 'private', importance: 5, updatedAt: now - 20 * 86_400_000 },
    { id: 2, content: '群友打算下个月去川西自驾旅行', scope: 'qq:group:50001', visibility: 'public', importance: 4, updatedAt: now - 15 * 86_400_000 },
  ];

  // 群聊严禁召回私聊记忆
  const grpHint = buildProactiveMemoryRecallHint({
    facts,
    currentScope: 'qq:group:50001',
    isPrivateSession: false,
    queryText: '最近好累想出去旅行',
    nowMs: now,
  });
  assert.ok(grpHint);
  assert.equal(grpHint.factId, 2);
  assert.match(grpHint.hint, /川西自驾旅行/);

  // 私聊可以自然提起 20 天前的考研计划
  const dmHint = buildProactiveMemoryRecallHint({
    facts,
    currentScope: 'qq:private:10001',
    isPrivateSession: true,
    queryText: '今天复习得有点头大',
    nowMs: now,
  });
  assert.ok(dmHint);
  assert.equal(dmHint.factId, 1);
  assert.match(dmHint.hint, /考研/);

  // 冲突确认：真实变更触发确认，明显玩笑不触发
  const confReal = buildConflictConfirmationHint({ oldContent: '不喝咖啡', newContent: '现在每天早上喝美式' });
  assert.match(confReal, /记忆核实提示/);
  const confJoke = buildConflictConfirmationHint({ oldContent: '住在上海', newContent: '其实我住在月球开玩笑的' });
  assert.equal(confJoke, '');
});

console.log(`=== 完成：${passed} 项通过 ===`);
