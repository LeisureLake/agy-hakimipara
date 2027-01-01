import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reserveSerpUpload, serpUsage } from '../../src/serpapi-quota.js';

const allowed = {
  engine: 'lens', enabled: true, allowPublicUpload: true,
  serpApiFallback: true, serpApiKey: 'fixture-key',
};
const today = new Date(2028, 1, 28, 23, 59, 59).getTime();
const used = (daily, monthly) => ({ serpDailyUsed: daily, serpMonthlyUsed: monthly });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-serp-quota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'reverse-image-serp-usage.json') };
}

export function registerQuotaTests() {
  describe('P2-18 · SerpApi 本地额度', () => {
    it('读取不会创建文件，未授权或限额无效时禁止预留', t => {
      const { dir } = fixture(t);
      assert.deepEqual(serpUsage(dir, today), used(0, 0));
      for (const flags of [
        { enabled: false }, { engine: 'google_vision' }, { allowPublicUpload: false },
        { serpApiFallback: false }, { serpApiKey: ' ' }, { serpApiKey: null },
        { serpDailyLimit: 0 }, { serpMonthlyLimit: -1 }, { serpDailyLimit: '8' }, { serpMonthlyLimit: 2.5 },
      ]) assert.equal(reserveSerpUpload(dir, { ...allowed, ...flags }, today), false);
      assert.equal(reserveSerpUpload(dir, allowed, NaN), false);
      assert.deepEqual(serpUsage(dir, NaN), used(null, null));
      assert.deepEqual(fs.readdirSync(dir), []);
    });

    it('默认每日八次，切换密钥、群、进程实例及修改限额不清空用量', async t => {
      const { file, dir } = fixture(t);
      for (let i = 0; i < 8; i++) {
        assert.equal(reserveSerpUpload(dir, { ...allowed, group: 'room-' + i, serpApiKey: 'fixture-' + i }, today), true);
      }
      const fresh = await import('../../src/serpapi-quota.js?restart');
      assert.deepEqual(fresh.serpUsage(dir, today), used(8, 8));
      assert.equal(fresh.reserveSerpUpload(dir, allowed, today), false);
      assert.equal(fresh.reserveSerpUpload(dir, { ...allowed, serpDailyLimit: 9 }, today), true);
      assert.deepEqual(serpUsage(dir, today), used(9, 9));
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { date: '2028-02-28', daily: 9, monthly: 9 });
    });

    it('按本地午夜滚动，闰日保留月计数，跨月、跨年重置，时钟退回前一日拒绝', t => {
      const { file, dir } = fixture(t);
      const settings = { ...allowed, serpDailyLimit: 1, serpMonthlyLimit: 2 };
      const midnight = today + 1000;
      const march = new Date(2028, 2, 1);
      assert.equal(reserveSerpUpload(dir, settings, today), true);
      assert.deepEqual(serpUsage(dir, midnight), used(0, 1));
      assert.equal(reserveSerpUpload(dir, settings, midnight), true);
      const snapshot = fs.readFileSync(file, 'utf8');
      assert.deepEqual(serpUsage(dir, today), used(null, null));
      assert.equal(reserveSerpUpload(dir, settings, today), false);
      assert.deepEqual(serpUsage(dir, march), used(0, 0));
      assert.equal(fs.readFileSync(file, 'utf8'), snapshot);
      assert.equal(reserveSerpUpload(dir, settings, march), true);
      assert.deepEqual(serpUsage(dir, march), used(1, 1));
      assert.equal(reserveSerpUpload(dir, settings, midnight), false);
      assert.deepEqual(serpUsage(dir, new Date(2029, 2, 1)), used(0, 0));
    });

    it('月限额独立生效，次日仍禁止超额', t => {
      const { dir, file } = fixture(t);
      fs.writeFileSync(file, JSON.stringify({ date: '2028-02-27', daily: 1, monthly: 239 }));
      assert.equal(reserveSerpUpload(dir, allowed, today), true);
      assert.deepEqual(serpUsage(dir, today), used(1, 240));
      assert.equal(reserveSerpUpload(dir, allowed, today), false);
      assert.equal(reserveSerpUpload(dir, allowed, today + 1000), false);
      assert.deepEqual(serpUsage(dir, today + 1000), used(0, 240));
    });

    it('损坏和不合理的旧记录不会被重置或覆盖', t => {
      const { dir, file } = fixture(t);
      const saved = { date: '2028-01-01', daily: 1, monthly: 5 };
      for (const raw of [
        'not JSON', 'null', '[]', '{}', ' '.repeat(1025),
        ...[{ daily: -1 }, { daily: 1.1 }, { daily: 6 }, { monthly: '5' },
          { date: '2027-02-29' }, { date: '2028-01-00' }, { monthly: 1e25 }].map(x => JSON.stringify({ ...saved, ...x })),
      ]) {
        fs.writeFileSync(file, raw);
        assert.deepEqual(serpUsage(dir, today), used(null, null));
        assert.equal(reserveSerpUpload(dir, allowed, today), false);
        assert.equal(fs.readFileSync(file, 'utf8'), raw);
      }
    });

    it('原子替换失败时不放行、不改写已有计数、不残留临时文件', t => {
      const { dir, file } = fixture(t);
      assert.equal(reserveSerpUpload(dir, allowed, today), true);
      const original = fs.renameSync;
      const mock = t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === file) throw Object.assign(new Error('file busy'), { code: 'EBUSY' });
        return original(from, to);
      });
      try { assert.equal(reserveSerpUpload(dir, allowed, today), false); }
      finally { mock.mock.restore(); }
      assert.deepEqual(serpUsage(dir, today), used(1, 1));
      assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
    });
  });
}
