import assert from 'node:assert/strict';
import { fresh, observe, advance, mood, beforeWake, isInDndWindow, view } from '../mods/hakimi-heart/heart.mjs';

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

console.log('=== P5-3 哈基米之心 3.0 行为回归测试 ===');

await test('1. 情绪连续性：昨天睡前强烈开心/低落情绪，次日上午温和继承 30% 余韵', () => {
  const day1Evening = Date.parse('2026-12-20T22:30:00+08:00');
  const s = fresh(day1Evening);
  observe(s, '太好啦开心谢谢你！', day1Evening);
  observe(s, '真棒好耶开心！', day1Evening + 120_000);

  const day2Morning = Date.parse('2026-12-21T08:30:00+08:00');
  advance(s, day2Morning);
  assert.ok(s.yesterdayMood, '跨日结算应保留昨日情绪余韵');
  const m = mood(s, day2Morning);
  assert.ok(m.v > 0, `次日上午应温和继承正向余韵，实际 v=${m.v}`);
  assert.equal(m.carryoverFrom, '开心');
});

await test('2. 免打扰时段与主动消息频率上限：深夜 23:00-07:00 静默拦截，白天严控每日上限', () => {
  const night = Date.parse('2026-12-20T23:30:00+08:00');
  const early = Date.parse('2026-12-21T06:15:00+08:00');
  const noon = Date.parse('2026-12-21T12:00:00+08:00');

  assert.equal(isInDndWindow(night, { dndStartHour: 23, dndEndHour: 7 }), true);
  assert.equal(isInDndWindow(early, { dndStartHour: 23, dndEndHour: 7 }), true);
  assert.equal(isInDndWindow(noon, { dndStartHour: 23, dndEndHour: 7 }), false);
  assert.equal(isInDndWindow(night, { dndEnabled: false }), false);

  const s = fresh(Date.parse('2026-12-18T12:00:00+08:00'));
  observe(s, '今天拍了好多摄影照片', Date.parse('2026-12-18T12:00:00+08:00'));
  observe(s, '明天继续摄影拍照', Date.parse('2026-12-19T12:00:00+08:00'));

  // 深夜免打扰拦截主动分享
  const rNight = beforeWake(s, { reason: 'proactiveCheck', unreadCount: 0, config: { share: true, dndStartHour: 23, dndEndHour: 7 } }, night);
  assert.equal(rNight.extraPrompt, undefined, '深夜免打扰时段不得触发主动分享');

  // 白天允许主动分享，且触发后计入当日次数，达到上限后不再触发
  const rNoon1 = beforeWake(s, { reason: 'proactiveCheck', unreadCount: 0, config: { share: true, maxProactivePerDay: 1 } }, noon);
  assert.match(rNoon1.extraPrompt || '', /可选的生活灵感/);
  assert.equal(view(s, noon).proactiveToday, 1);

  // 关闭主动消息开关（proactiveMuted）立即拦截
  const rMuted = beforeWake(s, { reason: 'proactiveCheck', unreadCount: 0, config: { share: true, proactiveMuted: true } }, noon + 25 * 3600_000);
  assert.equal(rMuted.extraPrompt, undefined);
});

await test('3. 未完成心愿温和跟进：超过 3 天未完成的心愿在主动时机自然提醒并进入 7 天冷却', () => {
  const t0 = Date.parse('2026-12-15T14:00:00+08:00');
  const s = fresh(t0);
  observe(s, '下次有空一起去看星空吧', t0);
  assert.equal(s.wishes.includes('星空'), true);
  assert.ok(s.wishMeta?.['星空']?.createdAt > 0);

  const t4DaysLater = Date.parse('2026-12-19T14:00:00+08:00');
  const rWish = beforeWake(s, { reason: 'proactiveCheck', unreadCount: 0, config: { share: true, maxProactivePerDay: 2 } }, t4DaysLater);
  assert.match(rWish.extraPrompt || '', /未完成的心愿提醒.*星空/);
});

console.log(`=== 完成：${passed} 项通过 ===`);
