// 第一批群聊增强（0 Token 跟风复读、超长回复合并转发、报错屏蔽护栏）与 Prompt 预算回归红线单测。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBridgeSourceTree } from './helpers/read-bridge-source.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
import {
  buildLongForwardNodes,
  createGroupWelcomeTracker,
  createRepeatChainTracker,
  isUpstreamQuotaOrAuthError,
  normalizeGroupWelcomeConfig,
  shouldPackLongForward,
} from '../src/group-enhancements.js';
import { buildFirstTurnSystemEnvelope, buildFollowUpEnvelope } from '../src/client-ls-runner.js';

test('repeat_chain: 3位不同群友连发短句触发，单人刷屏/冷却期/命令/多媒体不触发', () => {
  const tracker = createRepeatChainTracker();
  const baseTs = 1_700_000_000_000;

  // 同一人连发 3 次，不触发
  assert.equal(tracker.observe('group:1001', 'u1', '确实', {}, baseTs).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u1', '确实', {}, baseTs + 1000).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u1', '确实', {}, baseTs + 2000).shouldRepeat, false);

  // 换第二个群友再发一次，触发跟风复读
  const hit = tracker.observe('group:1001', 'u2', '确实', {}, baseTs + 3000);
  assert.equal(hit.shouldRepeat, true);
  assert.equal(hit.text, '确实');

  // 冷却期内即使再连续刷相同话，不再重复触发
  assert.equal(tracker.observe('group:1001', 'u3', '确实', {}, baseTs + 4000).shouldRepeat, false);

  // 冷却过后新句子达到阈值可再次触发，私聊/斜杠命令/CQ 码永不触发
  assert.equal(tracker.observe('private:1001', 'u1', '哈哈', {}, baseTs + 300_000).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u1', '/reset', {}, baseTs + 300_000).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u2', '/reset', {}, baseTs + 300_100).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u3', '/reset', {}, baseTs + 300_200).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u1', '[图片]', {}, baseTs + 300_300).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u2', '[图片]', {}, baseTs + 300_400).shouldRepeat, false);
  assert.equal(tracker.observe('group:1001', 'u3', '[图片]', {}, baseTs + 300_500).shouldRepeat, false);
});

test('repeat_chain Issue #5: 还原 QQ face 表情段复读，拦截 [表情317]/mface/at/文件 等占位符', () => {
  const tracker = createRepeatChainTracker();
  const baseTs = 1_700_001_000_000;

  // 1. Issue #5 原例（文字 + QQ 表情 317）：应触发并返回真实 text + face 消息段，绝不把 [表情317] 当纯文本
  const segsMixed = [
    { type: 'text', data: { text: '群里有ai了，大家也不做题了' } },
    { type: 'face', data: { id: '317' } },
  ];
  const plainMixed = '群里有ai了，大家也不做题了[表情317]';
  assert.equal(tracker.observe('group:2001', 'u1', plainMixed, {}, baseTs, segsMixed).shouldRepeat, false);
  assert.equal(tracker.observe('group:2001', 'u2', plainMixed, {}, baseTs + 500, segsMixed).shouldRepeat, false);
  const hitMixed = tracker.observe('group:2001', 'u3', plainMixed, {}, baseTs + 1000, segsMixed);
  assert.equal(hitMixed.shouldRepeat, true);
  assert.equal(hitMixed.text, plainMixed);
  assert.deepEqual(hitMixed.segments, segsMixed);

  // 2. 纯 QQ 小黄脸表情接龙
  const segsFaceOnly = [{ type: 'face', data: { id: '277' } }];
  assert.equal(tracker.observe('group:2002', 'u1', '[表情277]', {}, baseTs, segsFaceOnly).shouldRepeat, false);
  assert.equal(tracker.observe('group:2002', 'u2', '[表情277]', {}, baseTs + 500, segsFaceOnly).shouldRepeat, false);
  const hitFace = tracker.observe('group:2002', 'u3', '[表情277]', {}, baseTs + 1000, segsFaceOnly);
  assert.equal(hitFace.shouldRepeat, true);
  assert.deepEqual(hitFace.segments, segsFaceOnly);

  // 3. 未传 rawSegments（或群友手打占位符 [表情317] / [表情:笑哭] / [文件a.zip]）一律拦截
  for (const literalPlaceholder of [
    '群里有ai了，大家也不做题了[表情317]',
    '哈哈[表情:笑哭]',
    '[文件report.zip]',
    '[引用消息]确实',
  ]) {
    tracker.reset('group:2003');
    assert.equal(tracker.observe('group:2003', 'u1', literalPlaceholder, {}, baseTs).shouldRepeat, false);
    assert.equal(tracker.observe('group:2003', 'u2', literalPlaceholder, {}, baseTs + 500).shouldRepeat, false);
    assert.equal(tracker.observe('group:2003', 'u3', literalPlaceholder, {}, baseTs + 1000).shouldRepeat, false);
  }

  // 4. 含非 text/face 段（mface / at / reply / image / file）一律拦截
  for (const nonFaceSegs of [
    [{ type: 'text', data: { text: '好耶' } }, { type: 'mface', data: { summary: '[给糖]' } }],
    [{ type: 'at', data: { qq: '10001' } }, { type: 'text', data: { text: '确实' } }],
    [{ type: 'reply', data: { id: '99' } }, { type: 'text', data: { text: '确实' } }],
    [{ type: 'image', data: { file: 'a.png' } }],
    [{ type: 'file', data: { name: 'a.txt' } }],
  ]) {
    tracker.reset('group:2004');
    assert.equal(tracker.observe('group:2004', 'u1', '确实', {}, baseTs, nonFaceSegs).shouldRepeat, false);
    assert.equal(tracker.observe('group:2004', 'u2', '确实', {}, baseTs + 500, nonFaceSegs).shouldRepeat, false);
    assert.equal(tracker.observe('group:2004', 'u3', '确实', {}, baseTs + 1000, nonFaceSegs).shouldRepeat, false);
  }

  // 5. 接线校验：bridge 模块树必须透传 event.message 且 sendToQQ 透传 segments: hit.segments
  const bridgeSrc = readBridgeSourceTree(REPO_ROOT);
  assert.match(bridgeSrc, /repeatChain\.observe\(key,\s*event\.user_id,\s*plainContent,\s*cfg\.socialV2\?\.repeatChain,\s*Date\.now\(\),\s*event\.message\)/);
  assert.match(bridgeSrc, /sendToQQ\(key,\s*hit\.text,\s*\{\s*ai:\s*false,\s*segments:\s*hit\.segments\s*\}\)/);
});

test('long_msg_forward: 短消息不打包，超长或超多行打包为标准 OneBot v11 node 节点', () => {
  assert.equal(shouldPackLongForward('今晚吃啥？'), false);
  assert.equal(shouldPackLongForward('一\n二\n三\n四\n五\n六\n七\n八'), true);

  const longText = [
    '第一段详细攻略：' + '测试说明内容。'.repeat(18),
    '第二段补充说明：' + '另一段长文解释。'.repeat(18),
  ].join('\n\n');
  assert.equal(shouldPackLongForward(longText), true);

  const nodes = buildLongForwardNodes(longText, { selfUserId: '123456', selfNickname: '小猫' });
  assert.ok(nodes.length >= 1);
  assert.equal(nodes[0].type, 'node');
  assert.equal(nodes[0].data.uin, '123456');
  assert.equal(nodes[0].data.nickname, '小猫');
  assert.equal(nodes[0].data.content[0].type, 'text');
});

test('quota_error_hidden: 识别上游 429/鉴权/熔断/超时且不误伤正常聊天，bridge 禁止往群聊发报错', () => {
  for (const errText of [
    'Error 429: RESOURCE_EXHAUSTED quota exceeded',
    'HTTP 401 Unauthorized',
    'permission_denied: invalid api_key',
    '触发 429 熔断保护冷却中，请稍后再试',
    'turn 超时 (600s)',
    '503 Service Unavailable',
  ]) {
    assert.equal(isUpstreamQuotaOrAuthError(errText), true, `应拦截上游报错: ${errText}`);
  }

  for (const okChat of [
    'B站 -403 那个视频我看过了',
    '哈哈我也觉得这波可以',
    '今晚八点打副本别迟到',
  ]) {
    assert.equal(isUpstreamQuotaOrAuthError(okChat), false, `不应误伤正常文本: ${okChat}`);
  }

  const bridgeSrc = readBridgeSourceTree(REPO_ROOT);
  assert.ok(
    /if\s*\(\s*(?:key\.startsWith\('group:'\)|isGroupSessionKey\(key\))\s*\|\|\s*isUpstreamQuotaOrAuthError\(detailStr\)\s*\)\s*return false;/.test(bridgeSrc),
    'reportTurnFailure 必须对群聊和上游配额/鉴权报错返回 false 阻止透传到 QQ',
  );
});

test('Prompt 预算回归红线：防止系统引导与续聊信封悄悄膨胀', () => {
  const samplePrompt = '【会话令牌】tok123\n\n用户消息：晚上好';
  const firstTurn = buildFirstTurnSystemEnvelope('', samplePrompt);
  const followUp = buildFollowUpEnvelope(samplePrompt);

  const firstOverhead = firstTurn.length - samplePrompt.length;
  const followUpOverhead = followUp.length - samplePrompt.length;

  assert.ok(firstOverhead > 0 && firstOverhead < 1200, `首轮引导信封附加开销应 < 1200 字符（实测 ${firstOverhead}）`);
  assert.ok(followUpOverhead > 0 && followUpOverhead < 400, `续聊信封附加开销应 < 400 字符（实测 ${followUpOverhead}）`);
});

test('group_welcome: 默认关闭、过滤自身入群、单群冷却防刷屏与模板/AI双模式', () => {
  const def = normalizeGroupWelcomeConfig();
  assert.equal(def.enabled, false);
  assert.equal(def.mode, 'template');

  const tracker = createGroupWelcomeTracker();
  const baseTs = 1_700_000_000_000;

  // 1. 默认关闭不触发
  assert.equal(
    tracker.evaluate({ groupId: '1001', userId: '2001', selfId: '9999', nickname: '新群友', rawCfg: def, nowMs: baseTs }).shouldWelcome,
    false,
  );

  // 2. 开启后过滤机器人自身入群
  const tplCfg = { enabled: true, mode: 'template', cooldownSec: 60, template: '欢迎 {name}({qq}) 进群玩~' };
  assert.equal(
    tracker.evaluate({ groupId: '1001', userId: '9999', selfId: '9999', nickname: '自己', rawCfg: tplCfg, nowMs: baseTs }).shouldWelcome,
    false,
  );

  // 3. 新群友正常触发模板替换并进入单群冷却
  const ok1 = tracker.evaluate({ groupId: '1001', userId: '2001', selfId: '9999', nickname: '小明', rawCfg: tplCfg, nowMs: baseTs });
  assert.equal(ok1.shouldWelcome, true);
  assert.equal(ok1.mode, 'template');
  assert.equal(ok1.text, '欢迎 小明(2001) 进群玩~');

  // 4. 冷却期内同群连续拉人不刷屏，但其他群可正常欢迎
  assert.equal(
    tracker.evaluate({ groupId: '1001', userId: '2002', selfId: '9999', nickname: '小红', rawCfg: tplCfg, nowMs: baseTs + 10_000 }).shouldWelcome,
    false,
  );
  const aiCfg = { enabled: true, mode: 'ai', cooldownSec: 60 };
  const okOtherGroup = tracker.evaluate({ groupId: '1002', userId: '2003', selfId: '9999', nickname: '阿强', rawCfg: aiCfg, nowMs: baseTs + 10_000 });
  assert.equal(okOtherGroup.shouldWelcome, true);
  assert.equal(okOtherGroup.mode, 'ai');
});
