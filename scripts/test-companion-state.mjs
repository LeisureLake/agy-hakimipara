// 动态二维心情状态机与每日 Checkpoint 生活日程引擎单元测试
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_COMPANION_CONFIG,
  classifyMood,
  createCompanionStateManager,
  normalizeCompanionConfig,
} from '../src/companion-state.js';

test('companion-state: 配置归一化与八象限情绪映射', () => {
  const def = normalizeCompanionConfig({});
  assert.deepEqual(def, DEFAULT_COMPANION_CONFIG);

  const clamped = normalizeCompanionConfig({
    moodEnabled: false,
    moodHalfLifeHours: 999,
    baselineValence: -999,
    baselineArousal: 2,
  });
  assert.equal(clamped.moodEnabled, false);
  assert.equal(clamped.moodHalfLifeHours, 24);
  assert.equal(clamped.baselineValence, -50);
  assert.equal(clamped.baselineArousal, 15);

  assert.equal(classifyMood(60, 70).key, 'ecstatic');
  assert.equal(classifyMood(25, 45).key, 'cozy');
  assert.equal(classifyMood(10, 20).key, 'sleepy');
  assert.equal(classifyMood(5, 75).key, 'hyper');
  assert.equal(classifyMood(-30, 62).key, 'annoyed');
  assert.equal(classifyMood(-40, 40).key, 'down');
  assert.equal(classifyMood(-18, 45).key, 'gloomy');
  assert.equal(classifyMood(5, 48).key, 'calm');
});

test('companion-state: 心情半衰期衰减、深夜犯困、日程幂等与真实动态覆盖', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'comp-state-'));
  try {
    // 2026-12-07 14:00:00 Beijing = 2026-12-07T06:00:00Z
    let fakeNow = Date.parse('2026-12-07T06:00:00Z');
    let cfg = normalizeCompanionConfig({ moodHalfLifeHours: 3, baselineValence: 10, baselineArousal: 50 });

    const mgr = createCompanionStateManager({
      stateDir: tmpDir,
      getConfig: () => cfg,
      getRoleName: () => '哈基米',
      now: () => fakeNow,
    });

    const snap1 = mgr.nudgeMood({ dValence: 30, dArousal: 20, reason: '看片笑麻了' });
    assert.equal(snap1.mood.valence, 40);
    assert.equal(snap1.mood.arousal, 70);
    assert.equal(snap1.schedule.slots.length, 6);
    assert.equal(snap1.schedule.dateStr, '2026-12-07');
    const origSlotsJson = JSON.stringify(snap1.schedule.slots);

    // 同日重复读取日程必须幂等一致
    fakeNow += 10_000;
    assert.equal(JSON.stringify(mgr.getSnapshot(fakeNow).schedule.slots), origSlotsJson);

    // 经过 1 个半衰期 (3 小时 -> 17:00 北京时间)：应向基线收敛一半左右
    fakeNow += 3 * 3600_000;
    const decayed = mgr.getSnapshot(fakeNow);
    assert.ok(decayed.mood.valence < 40 && decayed.mood.valence >= 22, `Expected decayed valence ~25, got ${decayed.mood.valence}`);
    assert.ok(decayed.mood.arousal < 70 && decayed.mood.arousal >= 57, `Expected decayed arousal ~60, got ${decayed.mood.arousal}`);

    // 北京时间凌晨 02:30 (2026-12-08T02:30+08:00 = 2026-12-07T18:30:00Z) 换日且自动压低精力
    fakeNow = Date.parse('2026-12-07T18:30:00Z');
    const lateSnap = mgr.getSnapshot(fakeNow);
    assert.equal(lateSnap.schedule.dateStr, '2026-12-08');
    assert.equal(lateSnap.mood.isLateNight, true);
    assert.ok(lateSnap.mood.arousal <= 32, `深夜精力应自然下滑，当前=${lateSnap.mood.arousal}`);

    // 真实媒体活动在 2 小时内优先注入，过期后回落到日程
    mgr.recordRealActivity({ activity: '刚逛B站看了《猫猫踩奶合集》', source: 'bilibili', nowMs: fakeNow });
    const promptWithReal = mgr.buildPromptLine(fakeNow);
    assert.ok(promptWithReal.includes('猫猫踩奶合集'));
    assert.ok(promptWithReal.length <= 130);

    fakeNow += 3 * 3600_000; // 3小时后过期
    const promptAfterExpire = mgr.buildPromptLine(fakeNow);
    assert.equal(promptAfterExpire.includes('猫猫踩奶合集'), false);

    // 重新生成今日日程应改变内容，关闭注入开关时返回空字符串
    const regenSnap = mgr.regenerateSchedule(fakeNow);
    assert.equal(regenSnap.schedule.slots.length, 6);

    cfg = normalizeCompanionConfig({ ...cfg, injectPrompt: false });
    assert.equal(mgr.buildPromptLine(fakeNow), '');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch {}
  }
});
