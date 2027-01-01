import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createImageSearchCache, imageCacheKey } from '../../src/bridge/image-search-cache.js';

const settings = {
  enabled: true, cacheEnabled: true, persistentCacheEnabled: true, allowPublicUpload: true,
  engine: 'lens', apiKey: 'fake-vkey', sauceApiKey: 'fake-skey',
};
const key = 'qq:group:987612345', self = '135790246', refs = ['234569871', '875612349'];
const image = Buffer.from('cache-fixture-image');
const result = 'Google Lens\n匹配网页\nhttps://example.org/image';
const id = imageCacheKey({ key, self, settings, hint: '', buffer: image });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-cache-'));
  let cache, time = 1000;
  const file = path.join(dir, 'reverse-image-search-cache.json');
  t.after(() => {
    cache?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    file, advance: ms => { time += ms; },
    boot(config = settings) {
      cache?.close();
      cache = createImageSearchCache(() => time, dir);
      cache.configure(config);
      return cache;
    },
  };
}

export function registerCacheStorageTests() {
  describe('P2-18 · 以图搜图本机缓存', () => {
    it('未授权持久化时只在内存保留 15 分钟', t => {
      const f = fixture(t);
      const config = { ...settings, persistentCacheEnabled: false };
      const cache = f.boot(config);
      cache.put(id, result, key, refs, config);
      f.advance(899999);
      assert.equal(cache.get(id), result);
      f.advance(1);
      assert.equal(cache.get(id), null);
      assert.equal(fs.existsSync(f.file), false);
    });

    it('稳定结果跨重启命中，读取不顺延三天期限，文件不含图片、原始标识或设置', t => {
      const f = fixture(t);
      f.boot().put(id, result, key, refs, settings);
      const raw = fs.readFileSync(f.file, 'utf8');
      for (const needle of [key, self, ...refs, settings.apiKey, settings.sauceApiKey, 'allowPublicUpload',
        image.toString(), image.toString('hex'), image.toString('base64')]) assert.equal(raw.includes(needle), false);
      if (process.platform !== 'win32') assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
      f.advance(3 * 86400000 - 1);
      assert.equal(f.boot().get(id), result);
      f.advance(1);
      assert.equal(f.boot().get(id), null);
      assert.equal(fs.existsSync(f.file), false);
    });

    it('重启后按会话匹配撤回，撤回指令或原图、手动清理均删除持久记录', t => {
      const f = fixture(t);
      for (const ref of refs) {
        f.boot().put(id, result, key, refs, settings);
        const cache = f.boot();
        cache.recall('qq:group:55555', ref);
        assert.equal(cache.get(id), result);
        cache.recall(key, Number(ref));
        assert.equal(f.boot().get(id), null);
      }
      const cache = f.boot();
      cache.put(id, result, key, refs, settings);
      cache.clear();
      assert.equal(cache.get(id), null);
      assert.equal(fs.existsSync(f.file), false);
    });

    it('启动或运行中更换密钥、切换引擎或关闭授权会清除旧记录，拒绝迟到的旧结果', t => {
      const f = fixture(t);
      for (const change of [{ apiKey: 'other' }, { sauceApiKey: 'other' }, { engine: 'google_vision' },
        { cacheEnabled: false }, { enabled: false }, { allowPublicUpload: false }, { persistentCacheEnabled: false }]) {
        f.boot().put(id, result, key, refs, settings);
        assert.equal(f.boot({ ...settings, ...change }).get(id), null);
        assert.equal(fs.existsSync(f.file), false);
      }
      const cache = f.boot();
      cache.put(id, result, key, refs, settings);
      cache.configure({ ...settings, allowMembers: true });
      cache.put(id, result, key, refs, settings);
      assert.equal(cache.get(id), null);
      assert.equal(fs.existsSync(f.file), false);
    });

    it('最多 128 条，按最近使用淘汰，临时链接、下载地址和密钥不落盘', t => {
      const f = fixture(t);
      const cache = f.boot();
      const ids = Array.from({ length: 129 }, (_, i) => imageCacheKey({ key, self, settings, buffer: Buffer.from([i]) }));
      for (const entry of ids.slice(0, 128)) cache.put(entry, result, key, refs, settings);
      assert.equal(cache.get(ids[0]), result);
      cache.put(ids[128], result, key, refs, settings);
      assert.equal(cache.get(ids[1]), null);
      assert.ok(fs.statSync(f.file).size <= 512 * 1024);
      assert.equal(JSON.parse(fs.readFileSync(f.file)).rows.length, 128);
      const restarted = f.boot();
      assert.equal(restarted.get(ids[0]), result);
      assert.equal(restarted.get(ids[1]), null);
      for (const url of ['https://example.org/img?token=private', 'https://lens.google.com/session',
        'https://gchat.qpic.cn/temporary', 'https://example.org/tmp/upload', 'https://example.org/' + settings.apiKey]) {
        restarted.put(id, result + '\n' + url, key, refs, settings);
        assert.equal(fs.readFileSync(f.file, 'utf8').includes(url), false);
      }
      assert.equal(f.boot().get(id), null);
    });

    it('损坏、超限或篡改的缓存不回传，不跟随符号链接', t => {
      const f = fixture(t);
      f.boot().put(id, result, key, refs, settings);
      const data = JSON.parse(fs.readFileSync(f.file));
      data.rows[0].text = '[CQ:at,qq=all]\nhttps://example.org';
      for (const invalid of ['{', JSON.stringify(data), 'x'.repeat(512 * 1024 + 1)]) {
        fs.writeFileSync(f.file, invalid, { mode: 0o600 });
        assert.equal(f.boot().get(id), null);
        assert.equal(fs.existsSync(f.file), false);
      }
      if (process.platform === 'win32') return;
      const target = f.file + '.other';
      fs.writeFileSync(target, 'untouched');
      fs.symlinkSync(target, f.file);
      f.boot().put(id, result, key, refs, settings);
      assert.equal(fs.readFileSync(target, 'utf8'), 'untouched');
    });
  });
}
