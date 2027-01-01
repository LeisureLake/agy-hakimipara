import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchSerpApiLens } from '../../src/serpapi-lens.js';
import { GoogleWebDetectionError } from '../../src/google-web-detection.js';
import { normalizeBodyWithContentType } from '../../src/system-proxy.js';
import { probeFfmpegExecutable } from '../../src/voice-core.js';

const imageId = 'fake-image-id';
const key = 'fake-key-for-tests';
const png = Buffer.from([
  'iVBORw0KGgoAAAANSUhEUgAA', 'AAEAAAABCAQAAAC1HAwCAAAA',
  'C0lEQVR42mNk+A8AAQUBAScY', '42YAAAAASUVORK5CYII=',
].join(''), 'base64');
const image = () => Response.json({ image_id: imageId });
const result = () => Response.json({ visual_matches: [{ title: '插画', link: 'https://example.org/art' }] });
const run = (fetchImpl, options = {}) => searchSerpApiLens({
  buffer: png, apiKey: key, reserve: () => true, ...options, fetchImpl,
});
const safeFailure = error => error instanceof GoogleWebDetectionError
  && !error.message.includes(key) && !error.message.includes(imageId) && !error.message.includes('https://');

// All HTTP calls are intercepted. No live data or credentials are required.
export function registerSerpApiTests() {
  describe('P2-18 · SerpApi 图片上传与 Lens 检索', () => {
    it('上传前只预留一次，密钥和单张本地图放入表单，查询仅传临时编号', async () => {
      const events = [];
      const requests = [];
      const buffer = Buffer.concat([png, Buffer.alloc(500_000 - png.length)]);
      const answer = await run((url, init) => {
        events.push(init.method);
        requests.push({ url, ...init });
        return init.method === 'POST' ? image() : result();
      }, { buffer, reserve: () => { events.push('reserve'); return true; } });
      assert.deepEqual(events, ['reserve', 'POST', 'GET']);
      const [upload, search] = requests;
      assert.equal(upload.url, 'https://serpapi.com/image');
      assert.equal(upload.redirect, 'error');
      assert.equal(search.redirect, 'error');
      assert.equal(upload.signal, search.signal);
      const encoded = await normalizeBodyWithContentType(upload.body);
      const form = await new Response(encoded.buffer, { headers: { 'Content-Type': encoded.contentType } }).formData();
      assert.deepEqual([...form.keys()].sort(), ['api_key', 'image']);
      assert.equal(form.get('api_key'), key);
      assert.equal(form.get('image').name, 'image.png');
      assert.deepEqual(Buffer.from(await form.get('image').arrayBuffer()), buffer);
      const url = new URL(search.url);
      assert.equal(url.origin + url.pathname, 'https://serpapi.com/search.json');
      assert.equal(url.searchParams.get('image_id'), imageId);
      assert.equal(url.searchParams.get('api_key'), key);
      assert.equal(url.searchParams.get('engine'), 'google_lens');
      assert.equal(url.searchParams.get('safe'), 'active');
      assert.equal(url.searchParams.has('url'), false);
      assert.equal(search.body, undefined);
      assert.match(answer, /插画\nhttps:\/\/example\.org\/art/);
    });

    it('预留失败、未配置限额或持久化异常均不会上传，也不泄露细节', async () => {
      let sent = 0;
      for (const reserve of [undefined, () => false, () => 1, () => { throw new Error(key); }]) {
        await assert.rejects(run(() => { sent++; }, { reserve }),
          error => safeFailure(error) && /额度|用量/.test(error.message));
      }
      assert.equal(sent, 0);
    });

    it('输入、凭据或解码尺寸无效时不计费，不发起请求', async () => {
      let calls = 0;
      const huge = Buffer.concat([png, Buffer.alloc(500_000)]);
      huge.writeUInt32BE(8193, 16);
      for (const options of [{ apiKey: '' }, { apiKey: 'x\ny' }, { buffer: Buffer.alloc(100) }, { buffer: huge }]) {
        await assert.rejects(run(() => { calls++; }, { ...options, reserve: () => { calls++; return true; } }), safeFailure);
      }
      assert.equal(calls, 0);
    });

    it('撤回后不再上传、查图或回复', async () => {
      for (const stop of ['initial', 'reserve', 'POST', 'GET']) {
        const steps = [];
        let active = stop !== 'initial';
        const step = name => {
          steps.push(name);
          if (stop === name) active = false;
        };
        const answer = await run((_, { method }) => {
          step(method);
          return method === 'POST' ? image() : result();
        }, { current: () => active, reserve: () => { step('reserve'); return true; } });
        assert.equal(answer, null);
        assert.deepEqual(steps, ['reserve', 'POST', 'GET'].slice(0, ['initial', 'reserve', 'POST', 'GET'].indexOf(stop)));
      }
    });

    it('结果只发来源页，去重、限制数量、拒绝内部链接、密钥、临时编号和指令', async () => {
      const payload = {
        search_metadata: { status: 'Success', id: imageId },
        exact_matches: [{ link: 'https://example.org/a', title: '原图候选' }],
        visual_matches: [
          { link: 'https://example.org/a#again' }, { link: 'https://serpapi.com/searches/private' },
          { link: 'http://127.0.0.1/page' }, { link: 'https://example.org/' + key },
          { link: 'https://example.org/' + imageId.replaceAll('-', '%252D') },
          { link: 'https://www.google.com/search?vsrid=private' },
          { link: 'https://example.org/b', title: '[CQ:at,qq=all]', thumbnail: 'https://example.org/private' },
          { link: 'https://example.org/c', title: imageId }, { link: 'https://example.org/d', title: key },
          { link: 'https://example.org/beyond' },
        ],
      };
      const answer = await run((_, init) => init.method === 'POST' ? image() : Response.json(payload), { maxResults: 4 });
      assert.match(answer, /原图候选/);
      assert.equal(answer.match(/https:/g)?.length, 4);
      assert.doesNotMatch(answer, /private|fake|again|127\.0|beyond|CQ:|image_id|api_key/);
      for (const data of [{}, { visual_matches: [] }, { knowledge_graph: { title: '无链接' } }]) {
        assert.equal(await run((_, init) => init.method === 'POST' ? image() : Response.json(data)), null);
      }
    });

    it('上传结果缺失、错误或临时编号不合法时绝不启动第二步', async () => {
      for (const data of [{}, { error: key, image_id: imageId }, { image_id: '../bad' }, { image_id: [] }]) {
        let count = 0;
        await assert.rejects(run(() => { count++; return Response.json(data); }), safeFailure);
        assert.equal(count, 1);
      }
    });

    it('两个阶段均限制响应大小和转址，服务端报错不透传', async () => {
      for (const stage of ['POST', 'GET']) {
        for (const fail of [
          () => { throw new GoogleWebDetectionError('https://example.org/' + key + imageId); },
          () => new Response(key, { status: 302 }),
          () => new Response(imageId, { status: 429 }),
          () => Response.json({ error: key + imageId }),
          () => new Response(key, { headers: { 'Content-Length': '9999999' } }),
          () => new Response('x'.repeat((stage === 'POST' ? 64 : 2048) * 1024 + 1)),
        ]) {
          await assert.rejects(run((_, init) => init.method === stage ? fail() : image()), safeFailure);
        }
      }
    });

    it('共用超时限制，超时后延迟到达的上传响应不能触发查询', async () => {
      for (const stage of ['POST', 'GET']) {
        const requests = [];
        let unblock;
        const runSearch = run((_, init) => {
          requests.push(init);
          return init.method === stage ? new Promise(resolve => { unblock = resolve; }) : image();
        }, { timeoutMs: 15 });
        await assert.rejects(runSearch, /超时/);
        assert.ok(requests.at(-1).signal.aborted);
        unblock(image());
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, stage === 'POST' ? 1 : 2);
      }
    });

    it('可用 FFmpeg 在内存中将大图和 GIF 首帧转为限额内的 JPEG', async t => {
      const ff = probeFfmpegExecutable({ includeDriveScan: false });
      if (!ff.available) return t.skip('本环境无 FFmpeg');
      for (const buffer of [Buffer.concat([png, Buffer.alloc(500_000)]),
        Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')]) {
        let file;
        await run((_, init) => {
          if (init.method === 'GET') return result();
          file = init.body.get('image');
          return image();
        }, { buffer, ffmpegPath: ff.path });
        assert.equal(file.type, 'image/jpeg');
        assert.ok(file.size <= 500_000);
        assert.deepEqual([...new Uint8Array(await file.slice(0, 3).arrayBuffer())], [255, 216, 255]);
      }
    });
  });
}
