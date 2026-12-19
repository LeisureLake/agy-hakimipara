import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { createExtensionManager } from '../src/extensions-loader.js';
const day = 86400000,
  at = Date.UTC(2026, 1, 1, 8);
const scope = 'private:10001';
test('主体单独运行、同人隔离、原话校验、停用恢复、持久化', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-'));
  const open = () =>
    createSqliteMemoryEngine({
      stateDir: tmp,
      getGrowthMood: () => ({ valence: 24 }),
      getOwnerQq: () => 10001,
      getOwnerWechatId: () => 10001,
    });
  let m = open();
  try {
    const add = (text, ts, fields = {}) =>
      m.recordEvent({ scope, userId: '10001', text, ts, habitEvidence: true, ...fields });
    add('拍照', at);
    assert.equal(m.growth.snapshot(scope), null);
    assert.match(m.growth.command('group:10001', '开启'), /仅支持/);
    m.growth.command(scope, '开启', '', at);
    assert.equal(m.growth.snapshot(scope).linked, false);
    m.growth.command(scope, '联动', '', at);
    add('去拍照', at);
    add('去拍照', at + 5);
    add('拍照', at + day, { isSelf: true });
    add('拍照', at + day, { habitEvidence: false });
    add('她说拍照', at + day);
    add('拍照', at + day, { userId: '20002' });
    add('拍照', at + day, { scope: 'wechat:private:10001' });
    assert.deepEqual(m.growth.snapshot(scope, at + day).interests, []);
    assert.equal(m.growth.snapshot('wechat:private:10001'), null);
    add('收工咯', at + 6);
    add('开饭咯', at + day);
    add('到家咯', at + 2 * day);
    const t = at + 2 * day + 1;
    add('下次一起拍照，隐私样本', t);
    const v = m.growth.snapshot(scope, t, t);
    assert.deepEqual(v.interests, ['摄影']);
    assert.deepEqual(v.habits, ['俏皮句尾']);
    assert.equal(v.interaction.wish, true);
    assert.deepEqual(
      v.samples.map((p) => p.v),
      [24, 24, 24],
    );
    assert.deepEqual(m.growth.snapshot(scope, t + 8 * day).samples, []);
    assert.doesNotMatch(JSON.stringify(v), /隐私样本|10001/);
    assert.match(m.growth.hint(scope, '拍照', t, t), /摄影/);
    assert.equal(m.growth.hint(scope, '拍照', t, t - 1), '');
    assert.equal(m.growth.hint(scope, '做饭', t, t), '');
    m.close();
    m = open();
    assert.deepEqual(m.growth.snapshot(scope, t).interests, ['摄影']);
    assert.equal(m.growth.preview(scope, t).selected, '摄影');
    assert.equal(m.growth.preview('group:10001', t), null);
    assert.match(m.growth.preview(scope, t + day).reason, /没有可用/);
    add('今天不想聊摄影', t + 1);
    assert.equal(m.growth.snapshot(scope, t + 1).quiet, true);
    assert.match(m.growth.preview(scope, t + 1).reason, /安静/);
    assert.equal(m.growth.hint(scope, '摄影', t + 1, t + 1), '');
    assert.equal(m.growth.snapshot(scope, t + day).quiet, false);
    add('别再提摄影', t + 2);
    assert.deepEqual(m.growth.snapshot(scope, t + 2).interests, []);
    m.growth.command(scope, '恢复', '摄影', t + 3);
    assert.equal(m.growth.snapshot(scope, t + 3).evidence.摄影, undefined);
    add('放假咯', t + day + 4);
    assert.equal(m.growth.preview(scope, t + day + 4).selected, '俏皮句尾');
    add('别再这么叫我', t + day + 5);
    add('放假咯', t + day + 6);
    assert.match(m.growth.preview(scope, t + day + 6).reason, /停用/);
    assert.equal(m.growth.hint(scope, '放假咯', t + day + 6, t + day + 6), '');
    m.growth.command(scope, '暂停', '', t + day + 7);
    add('拍照', t + day + 8);
    assert.equal(m.growth.snapshot(scope, t + day + 8).linked, false);
    assert.equal(m.growth.snapshot(scope, t + day + 8).evidence.摄影, undefined);
    m.growth.command(scope, '清空', '确认', t + day + 9);
    assert.equal(m.growth.snapshot(scope), null);
  } finally {
    m.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
for (const sandbox of [true, false])
  test('只有指定 MOD 可见授权摘要，sandbox=' + sandbox, async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-hook-'));
    const dir = path.join(tmp, 'extensions');
    fs.mkdirSync(dir);
    for (const id of ['hakimi-heart', 'other-plugin'])
      fs.writeFileSync(
        path.join(dir, id + '.mjs'),
        "export default {id:'" +
          id +
          "',hooks:{onBeforeWake:ctx=>({extraPrompt:ctx.heartSnapshot?.probe||'none'})}}",
      );
    const mgr = createExtensionManager({ stateDir: tmp, extensionsDir: dir, sandbox });
    try {
      await mgr.init();
      const run = async (owner) =>
        (
          await mgr.runHook(
            'onBeforeWake',
            { sessionKey: scope, isOwnerSession: owner },
            { heartSnapshot: { probe: 'only-heart' } },
          )
        ).extraPrompts;
      const r = await run(true);
      assert.equal(r.find((x) => x.extensionId === 'hakimi-heart').text, 'only-heart');
      assert.equal(r.find((x) => x.extensionId === 'other-plugin').text, 'none');
      const linked = await mgr.runHook('onBeforeWake', { sessionKey:scope, isOwnerSession:true },
        { heartOnly:true, heartSnapshot:{ probe:'linked-owner' } });
      assert.deepEqual(linked.extraPrompts.map(p => [p.extensionId,p.text]), [['hakimi-heart','linked-owner']]);
      assert.ok((await run(false)).every((x) => x.text === 'none'));
    } finally {
      await mgr.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
