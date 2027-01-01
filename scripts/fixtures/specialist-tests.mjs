import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GoogleWebDetectionError } from '../../src/google-web-detection.js';
import { searchSauceNao, searchTraceMoe } from '../../src/reverse-image-specialists.js';
import { normalizeBodyWithContentType } from '../../src/system-proxy.js';

// All providers use fake transports, including error and timeout paths.
const buffer = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const apiKey = 'fixture-key';
const anime = { id: 42, isAdult: false, title: { native: '测试动画' } };
const scene = { anilist: anime, from: 68.33, episode: 4, similarity: 0.909 };
const art = 'https://www.pixiv.net/artworks/123';
const artwork = (url = art, header = {}, data = {}) => ({
  header: { index_id: 5, similarity: '90.47', hidden: 0, ...header },
  data: { title: '插画', member_name: '作者', ext_urls: [url], ...data },
});
const trace = (result, options) => searchTraceMoe({ buffer, fetchImpl: () => Response.json({ result }), ...options });
const sauce = (results, options) => searchSauceNao({
  buffer, apiKey, fetchImpl: () => Response.json({ results, header: { status: 0 } }), ...options,
});

describe('P2-18 · 动画截图和插画检索', () => {
  it('trace.moe 只发图片字节，返回片名、时间与 AniList，忽略预览资源', async () => {
    let sent;
    const answer = await searchTraceMoe({
      buffer, apiKey, fetchImpl: (url, init) => {
        sent = { url, ...init };
        return Response.json({ error: '', result: [{ ...scene, video: 'secret-media', filename: 'private-path' }] });
      },
    });
    assert.equal(sent.url, 'https://api.trace.moe/search?anilistInfo&cutBorders=1');
    assert.equal(sent.method, 'POST');
    assert.equal(sent.redirect, 'error');
    assert.deepEqual(sent.headers, { 'Content-Type': 'image/png' });
    assert.deepEqual(sent.body, buffer);
    assert.match(answer, /测试动画.*90\.9%.*第 4 集.*1:08/);
    assert.match(answer, /https:\/\/anilist\.co\/anime\/42/);
    assert.doesNotMatch(answer, /secret-media|private-path|fixture-key/);
  });

  it('trace.moe 拒绝低相似、成人、无安全标记、损坏的编号和评分', async () => {
    assert.equal(await trace([]), null);
    assert.equal(await trace([
      { ...scene, anilist: { ...anime, isAdult: true } },
      { ...scene, anilist: { ...anime, isAdult: undefined } },
      { ...scene, anilist: { ...anime, id: '42/redirect' } },
      ...[0.899, 1.01, null, '0.99'].map(similarity => ({ ...scene, similarity })),
    ]), null);
    const answer = await trace([{ ...scene, similarity: 0.90 }, scene, { ...scene, anilist: { ...anime, id: 24 } }]);
    assert.equal(answer.match(/anime\/42/g)?.length, 1);
    assert.match(answer, /anime\/24/);
  });

  it('SauceNAO 密钥和图片仅出现在请求体，经过本项目代理的 multipart 序列化后仍可读取', async () => {
    let sent;
    const answer = await searchSauceNao({
      buffer, apiKey, fetchImpl: (url, init) => {
        sent = { url, ...init };
        return Response.json({ header: { status: 0 }, results: [artwork()] });
      },
    });
    assert.equal(sent.url, 'https://saucenao.com/search.php');
    assert.equal(sent.method, 'POST');
    assert.equal(sent.redirect, 'error');
    assert.equal(new Headers(sent.headers).has('content-type'), false);
    const encoded = await normalizeBodyWithContentType(sent.body);
    assert.match(encoded.contentType, /^multipart\/form-data; boundary=/);
    const form = await new Response(encoded.buffer, { headers: { 'Content-Type': encoded.contentType } }).formData();
    assert.equal(form.get('api_key'), apiKey);
    assert.equal(form.get('output_type'), '2');
    assert.equal(form.get('hide'), '3');
    assert.equal(form.get('url'), null);
    assert.equal(form.get('file').name, 'image.png');
    assert.equal(form.get('file').type, 'image/png');
    assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), buffer);
    assert.match(answer, /插画.*作者/);
    assert.ok(answer.includes(art));
    assert.ok(!answer.includes(apiKey));
  });

  it('SauceNAO 仅显示可信作品页，隐藏、低分和不适合的内容均丢弃', async () => {
    assert.equal(await sauce([]), null);
    assert.equal(await sauce([
      ...[{ hidden: 1 }, { hidden: undefined }, { index_id: 22 }, { similarity: '84.99' },
        { similarity: '101' }, { similarity: '98abc' }].map(h => artwork(art, h)),
      artwork(art, {}, { title: 'R-18' }), artwork(art, {}, { rating: 'explicit' }),
      artwork(art, { index_id: [5] }), artwork(art, { similarity: ['95'] }),
      ...['http://127.0.0.1/x', 'https://www.pixiv.net.example.org/artworks/123',
        'https://www.pixiv.net/redirect?goto=foo', 'https://bad@www.pixiv.net/artworks/123',
        'https://www.pixiv.net:4443/artworks/123', art + '?s=' + apiKey].map(url => artwork(url)),
    ]), null);
    const answer = await sauce([
      artwork('https://www.pixiv.net/member_illust.php?mode=medium&illust_id=123', { similarity: '85.0' }),
      artwork(art + '?untrusted=discard'), artwork('https://www.artstation.com/artwork/abc', { index_id: '39' }),
      artwork('https://seiga.nicovideo.jp/seiga/im456', { index_id: 8 }),
    ], { maxResults: 2 });
    assert.equal(answer.match(/https:/g)?.length, 2);
    assert.match(answer, /85\.0%/);
    assert.ok(answer.includes(art));
    assert.match(answer, /artstation\.com\/artwork\/abc/);
    assert.doesNotMatch(answer, /discard|untrusted|illust_id|nicovideo/);
  });

  it('标题不透传 CQ 指令、外链与密钥', async () => {
    const answer = await sauce([artwork(art, {}, { member_name: apiKey })]);
    assert.ok(!answer.includes(apiKey));
    const spam = await trace([
      { ...scene, anilist: { ...anime, title: { native: '[CQ:at,qq=all] https://bad.test' } } },
      { ...scene, anilist: { ...anime, id: 43, title: { native: apiKey } } },
    ], { apiKey });
    assert.doesNotMatch(spam, /CQ:|bad\.test|fixture-key/);
  });

  it('缺失密钥、无效图片和已撤销的请求不上传', async () => {
    let sent = 0;
    const fetchImpl = () => { sent++; throw new Error(); };
    await assert.rejects(searchSauceNao({ buffer, fetchImpl }), /密钥/);
    for (const search of [searchTraceMoe, searchSauceNao]) {
      await assert.rejects(search({ buffer: Buffer.alloc(30), apiKey, fetchImpl }), /图片/);
      assert.equal(await search({ buffer, apiKey, fetchImpl, current: () => false }), null);
    }
    assert.equal(sent, 0);
  });

  it('请求中途取消不发回复，服务端报错、超限、网络故障不回显详情', async () => {
    for (const search of [searchTraceMoe, searchSauceNao]) {
      let live = true;
      const cancelled = await search({ buffer, apiKey, current: () => live, fetchImpl: () => {
        live = false;
        return Response.json({ result: [scene], header: { status: 0 }, results: [artwork()] });
      } });
      assert.equal(cancelled, null);
      for (const fetchImpl of [
        () => { throw new GoogleWebDetectionError(apiKey); },
        () => new Response(apiKey, { status: 429 }),
        () => new Response(apiKey, { status: 302 }),
        () => new Response(apiKey),
        () => Response.json({ header: { status: -1 }, error: apiKey, result: [], results: [] }),
        () => new Response('x'.repeat(1024 * 1024 + 1)),
        () => new Response(apiKey, { headers: { 'Content-Length': '9000000' } }),
      ]) {
        await assert.rejects(search({ buffer, apiKey, fetchImpl }),
          err => err instanceof GoogleWebDetectionError && !err.message.includes(apiKey));
      }
    }
  });

  it('超时撤销 POST 信号，覆盖等待响应头和等待响应体两个阶段', async () => {
    for (const search of [searchTraceMoe, searchSauceNao]) {
      for (const body of [false, true]) {
        let signal;
        const fetchImpl = (_, init) => {
          signal = init.signal;
          return body ? new Response(new ReadableStream()) : new Promise(() => {});
        };
        await assert.rejects(search({ buffer, apiKey, timeoutMs: 10, fetchImpl }), /超时/);
        assert.ok(signal.aborted);
      }
    }
  });
});
