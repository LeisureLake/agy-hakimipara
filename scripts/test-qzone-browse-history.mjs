import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createQzoneBrowseRunner } from '../src/bridge/companion-and-slow-runtime.js';
import { createQzoneBrowseHistory } from '../src/qzone-browse-history.js';
import { createQzoneClient, parseQzoneFriendFeedsPayload } from '../src/qzone-client.js';
import { createQzoneRoutes } from '../src/routes/qzone.js';
import { createSemanticAuxClient } from '../src/semantic-backend.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';

const nowMs = Date.UTC(2026, 0, 10, 4);
const feed = { tid: 'post_1', uin: '20001', nickname: '小雨', content: '刚拍到一片晚霞', createdTime: 1798254300 };
const model = { enabled: true, backend: 'openai-compatible', openaiBaseUrl: 'https://model.example', openaiChatModel: 'primary' };
const completion = (content, reasoning_content = '') => Response.json({ choices: [{ message: { content, reasoning_content } }] });
const historyFile = dir => path.join(dir, 'qzone-browse-history.json');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qzone-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }));
  return dir;
}

function record(ts, items = [feed]) {
  return { ts, trigger: 'auto', summary: { fetched: items.length, inspected: items.length }, items };
}

test('历史独立落盘，最近 30 轮、每轮 20 条，空轮不挤占，支持重载和清空', t => {
  const stateDir = temp(t);
  const history = createQzoneBrowseHistory({ stateDir });
  assert.equal(history.append(record(1, [])), null);
  assert.equal(fs.existsSync(historyFile(stateDir)), false);
  for (let n = 0; n < 31; n++) history.append(record(nowMs + n));
  const id = history.append(record(nowMs + 31, Array(23).fill(feed)));
  const restored = createQzoneBrowseHistory({ stateDir });
  const all = restored.list({ limit: 999 });
  assert.equal(all.total, 30);
  assert.equal(all.runs.length, 30);
  assert.equal(all.runs.at(-1).ts, nowMs + 2);
  assert.equal(restored.list().runs.length, 15);
  assert.equal(all.runs[0].runId, id);
  assert.equal(all.runs[0].items.length, 20);
  assert.equal(all.runs[0].summary.inspected, 23);
  all.runs[0].items[0].nickname = '外部改动';
  assert.equal(restored.detail(id).items[0].nickname, feed.nickname);
  assert.deepEqual(fs.readdirSync(stateDir), ['qzone-browse-history.json']);
  const generation = restored.generation;
  restored.clear();
  assert.equal(restored.append(record(nowMs), generation), null);
  assert.equal(restored.detail(id), null);
  assert.deepEqual(createQzoneBrowseHistory({ stateDir }).list(), { total: 0, runs: [] });
});

test('命中缓存后按当前凭据重新脱敏，详情、列表和下一次写盘均不泄露旧值', t => {
  const stateDir = temp(t);
  const keys = [];
  let protectedText = '';
  const history = createQzoneBrowseHistory({
    stateDir, getSecrets: () => keys,
    hasKnownTokenFragment: text => Boolean(protectedText && text.includes(protectedText)),
  });
  const item = { ...feed, nickname: 'later-protected', content: '后来登记 new-value',
    imageUrls: ['https://img.example/new-value.jpg'],
    llm: { rawOutput: 'new-value', reasoning: 'later-protected' },
    actions: [{ type: 'comment', ok: true, content: 'new-value' }] };
  const sample = { ...record(nowMs, [item]), model: 'new-value', commentReplies: [item] };
  const first = history.append(sample);
  const second = history.append({ ...sample, ts: nowMs + 1 });
  const third = history.append({ ...sample, ts: nowMs + 2 });
  assert.equal(history.detail(first).items[0].nickname, 'later-protected');
  assert.equal(history.list().runs[0].model, 'new-value');
  keys.push('new-value');
  protectedText = 'later-protected';
  const hidden = /new-value|later-protected/;
  assert.doesNotMatch(JSON.stringify(history.list({ summaryOnly: true })), hidden);
  assert.doesNotMatch(JSON.stringify(history.detail(first)), hidden);
  assert.doesNotMatch(JSON.stringify(history.list({ limit: 1, includeRaw: true })), hidden);
  assert.deepEqual(history.detail(third).items[0].imageUrls, []);
  history.append(record(nowMs + 3));
  assert.doesNotMatch(fs.readFileSync(historyFile(stateDir), 'utf8'), hidden);
  assert.doesNotMatch(JSON.stringify(history.detail(second)), hidden);
  assert.doesNotMatch(JSON.stringify(history.list()), hidden);
});

test('启动和清空只清理本历史遗留的临时文件，清理失败不得报告清空成功', t => {
  const stateDir = temp(t);
  const file = historyFile(stateDir);
  const tmp = file + '.1234.012345abcdef.tmp';
  const other = [file + '.bak', file + '.1234.abcdef.tmp', path.join(stateDir, 'qzone-state.json.1234.012345abcdef.tmp')];
  const directory = file + '.4321.012345abcdef.tmp';
  fs.mkdirSync(directory);
  for (const name of [tmp, ...other]) fs.writeFileSync(name, 'fixture');
  const history = createQzoneBrowseHistory({ stateDir });
  assert.equal(fs.existsSync(tmp), false);
  const id = history.append(record(nowMs));
  fs.writeFileSync(tmp, 'another fixture');
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, 'unlinkSync', name => {
    if (name === tmp) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return unlink(name);
  });
  try {
    assert.throws(() => history.clear(), /busy/);
    assert.equal(history.detail(id).runId, id);
    assert.equal(history.generation, 0);
  } finally { mock.mock.restore(); }
  history.clear();
  assert.equal(fs.existsSync(tmp), false);
  assert.equal(history.list().total, 0);
  assert.ok(fs.statSync(directory).isDirectory());
  for (const name of other) assert.equal(fs.readFileSync(name, 'utf8'), 'fixture');
});

test('损坏历史可恢复，写入出错时不发布尚未落盘的轮次', t => {
  const stateDir = temp(t);
  const file = historyFile(stateDir);
  fs.writeFileSync(file, '{broken');
  const history = createQzoneBrowseHistory({ stateDir });
  assert.equal(history.list().total, 0);
  history.append(record(nowMs));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 1);
  let unavailable = true;
  const guarded = createQzoneBrowseHistory({
    stateDir,
    hasKnownTokenFragment() {
      if (unavailable) throw new Error('guard offline');
      return false;
    },
  });
  assert.throws(() => guarded.list(), /guard offline/);
  unavailable = false;
  assert.equal(guarded.list().total, 1);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.throws(() => history.append(record(nowMs + 1)));
  assert.equal(history.list().total, 1);
  assert.deepEqual(fs.readdirSync(stateDir), ['qzone-browse-history.json']);
});

test('动态提取配图并过滤头像、非 HTTP、私有地址、认证参数和重复 URL', () => {
  const pics = [
    { url2: 'https://img.example/a?P_SKEY=fixture', url3: 'https://img.example/a.jpg' },
    { url: 'data:text/html,unsafe' }, { smallurl: 'http://127.0.0.1/a' },
    { url: 'https://img.example/b?%67%5Ftk=fixture' }, { url: 'https://img.example/a.jpg' },
    ...Array.from({ length: 12 }, (_, i) => ({ url: `https://img.example/${i}.jpg` })),
  ];
  const html = '<img class="avatar" src="https://img.example/user"><img data-src="http://img.example/photo?a=1&amp;b=2">'
    + '<img src="https://img.example/unsafe?skey=fixture">';
  const result = parseQzoneFriendFeedsPayload({ feeds: [
    { ...feed, pics }, { ...feed, tid: 'post_2', html },
    { ...feed, tid: 'post_3', pic: [{ smallurl: 'https://img.example/s.jpg' }] },
  ] });
  assert.equal(result[0].imageCount, pics.length);
  assert.equal(result[0].imageUrls.length, 9);
  assert.equal(result[0].imageUrls[0], 'https://img.example/a.jpg');
  assert.deepEqual(result[1].imageUrls, ['http://img.example/photo?a=1&b=2']);
  assert.deepEqual(result[2].imageUrls, ['https://img.example/s.jpg']);
  assert.doesNotMatch(JSON.stringify(result), /fixture|unsafe|127\.0\.0\.1/);
});

test('敏感字段、转义凭据与整页 HTML 不落盘，原始摘要限 2KB，模型副本各限 2000 字', t => {
  const stateDir = temp(t);
  const opts = { stateDir, hasKnownTokenFragment: s => s.includes('fixture-protected'), getSecrets: () => ['fixture-key'] };
  const history = createQzoneBrowseHistory(opts);
  const withCredentials = new URL('https://img.example/s.jpg');
  withCredentials.username = 'name';
  withCredentials.password = 'fixture';
  const dirty = {
    ...feed, nickname: 'fixture-protected', content: 'Cookie: private=fixture-value',
    imageUrls: ['https://img.example/s.jpg?g%255ftk=fixture', withCredentials.href],
    rawFeed: { unikey: 'https://user.qzone.qq.com/mood/post_1?token=fixture', html: '<html>fixture</html>' },
    llm: { reason: 'p_skey=fixture', error: 'fixture-key', reasoning: 'Authorization: Bearer fixture',
      rawOutput: '{"apiKey":"fixture"}', comment: 'skey=fixture', sighting: '<!DOCTYPE html><html>fixture</html>' },
    actions: [{ type: 'comment', ok: false, error: 'g_tk=fixture', content: 'fixture-protected' }],
  };
  const full = {
    ...feed, content: '汉'.repeat(360), imageUrls: Array(12).fill('https://img.example/a.jpg'),
    rawFeed: { unikey: 'https://user.qzone.qq.com/' + 'a'.repeat(950), curkey: 'https://user.qzone.qq.com/' + 'b'.repeat(950) },
    llm: { rawOutput: '文'.repeat(2300), reasoning: '思'.repeat(3000) },
  };
  const mixed = {
    ...feed, nickname: '%5Cu0070%5Fskey=fixture', content: withCredentials.href,
    llm: { reason: 'g&#95;tk=fixture', rawOutput: '{"ref":"https://img.example/x?a=1&amp;token=fixture"}' },
  };
  const id = history.append({ ...record(nowMs, [dirty, full, mixed]), commentReplies: [dirty], extra: 'fixture' });
  const file = historyFile(stateDir);
  const disk = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(disk, /fixture|cookie|skey|g_tk|apiKey|<html>/i);
  const item = history.detail(id).items[1];
  assert.equal(item.llm.rawOutput.length, 2000);
  assert.equal(item.llm.reasoning.length, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(item.rawFeed)) <= 2048);
  const old = JSON.parse(disk);
  old.runs[0].items[0].rawFeed.html = 'fixture';
  old.runs[0].items[0].llm.reasoning = 'api_key=fixture';
  fs.writeFileSync(file, JSON.stringify(old));
  assert.doesNotMatch(JSON.stringify(createQzoneBrowseHistory(opts).detail(id)), /fixture/);
});

test('元数据使用实际回退模型与总耗时，完整解析长结果，旧 chat 和 chatJson 保持返回类型', async () => {
  const cfg = { ...model, openaiFallbacks: [{ model: 'backup', baseUrl: 'https://backup.example' }] };
  const raw = JSON.stringify({ decision: 'skip', reason: '很长'.repeat(1200) });
  let calls = 0;
  const aux = createSemanticAuxClient({ getConfig: () => cfg, fetchImpl: async () => {
    calls++;
    return calls === 1 ? new Response('', { status: 429 }) : completion(raw, '分析'.repeat(1200));
  } });
  const meta = await aux.chatJsonWithMeta({ userPrompt: '动态' });
  assert.equal(calls, 2);
  assert.equal(meta.model, 'backup');
  assert.equal(meta.data.reason.length, 2400);
  assert.equal(meta.rawText, raw.slice(0, 2000));
  assert.equal(meta.reasoning, '分析'.repeat(1000));
  assert.ok(Number.isInteger(meta.latencyMs) && meta.latencyMs >= 0);
  assert.deepEqual(await aux.chatJson(), JSON.parse(raw));
  assert.equal(await aux.chat(), raw);
  const local = createSemanticAuxClient({ antigravityChatFn: async () => ({ response: '{"ok":true}', model: 'local' }) });
  assert.equal((await local.chatJsonWithMeta()).model, 'local');
  assert.equal(await local.chat(), '{"ok":true}');
});

function fixture(t, { feeds = [feed], qzone = {}, respond, overrides, sharedMemory } = {}) {
  const stateDir = temp(t);
  const cfg = {
    semanticAux: model,
    qzone: { enabled: true, autoBrowseEnabled: true, commentProbability: 1,
      cookieMode: 'webhook', webhookUrl: 'https://gateway.example', ...qzone },
  };
  const sent = [], logs = [];
  let requests = 0;
  const aux = createSemanticAuxClient({
    getConfig: () => cfg.semanticAux,
    fetchImpl: async () => respond ? respond(++requests) : completion('{"decision":"skip"}'),
  });
  const client = createQzoneClient({
    stateDir, getSelfUserId: () => '10001', getConfig: () => cfg.qzone,
    hasKnownTokenFragment: s => s.includes('fixture-protected'),
    fetchImpl: async (_, init) => {
      const { action } = JSON.parse(init.body);
      if (action === 'list_friend_feeds') return Response.json({ ok: true, feeds });
      sent.push(action);
      return Response.json({ ok: true });
    },
  });
  Object.assign(client, overrides);
  const browse = createQzoneBrowseRunner({
    qzoneClient: client, getCfg: () => cfg, getSemanticAux: () => aux, getSocialV2: () => ({}),
    readRoleState: () => ({ role: '测试角色' }), currentRoleHintV2: () => '不应保存的人设原文',
    sharedMemory: sharedMemory || createSharedMemoryStore({ filePath: path.join(stateDir, 'shared.json') }),
    log: line => logs.push(line),
  });
  return { client, history: client.browseHistory, stateDir, sent, logs, isRunning: browse.isRunning,
    run: (options = {}) => browse({ nowMs, rng: () => 0.2, ...options }) };
}

test('真实巡检器从 Webhook 读取三条动态，评论、仅赞、超时的模型信息和实际结果分开记录', async t => {
  const f = fixture(t, {
    feeds: [
      { ...feed, unikey: 'https://user.qzone.qq.com/20001/mood/post_1', pics: [{ url2: 'https://img.example/view.jpg' }] },
      { ...feed, tid: 'post_2', nickname: 'fixture-protected', content: 'p_skey=fixture-raw' },
      { ...feed, tid: 'post_3' },
    ],
    respond(n) {
      if (n === 1) return completion(JSON.stringify({
        decision: 'comment', reason: '晒图', comment: '晚霞真好看呀', sighting: '好友拍了晚霞',
      }), '画面色彩很好看');
      if (n === 2) return completion('{"decision":"like","reason":"值得捧场"}', 'g_tk=fixture-remote');
      throw new DOMException('fixture-upstream', 'TimeoutError');
    },
  });
  const result = await f.run({ force: true });
  assert.deepEqual(f.sent, ['like', 'comment', 'like']);
  const run = f.history.detail(result.historyRunId);
  assert.equal(run.trigger, 'manual');
  assert.equal(run.model, 'primary');
  assert.deepEqual(run.summary, { fetched: 3, inspected: 3, liked: 2, commented: 1, skipped: 0, errors: 1, repliedComments: 0 });
  const [comment, like, timeout] = run.items;
  assert.equal(comment.allowCommentRoll, true);
  assert.equal(comment.commentRoll, 0.2);
  assert.deepEqual(comment.imageUrls, ['https://img.example/view.jpg']);
  assert.equal(comment.rawFeed.unikey, 'https://user.qzone.qq.com/20001/mood/post_1');
  assert.equal(comment.llm.reason, '晒图');
  assert.equal(comment.llm.reasoning, '画面色彩很好看');
  assert.equal(JSON.parse(comment.llm.rawOutput).comment, '晚霞真好看呀');
  assert.equal(comment.actions[1].content, '晚霞真好看呀');
  assert.equal(comment.savedSighting, '好友拍了晚霞');
  assert.equal(like.actions[0].ok, true);
  assert.equal(like.llm.decision, 'like');
  assert.equal(timeout.llm.status, 'error');
  assert.match(timeout.llm.error, /超时/);
  assert.equal(timeout.seen, false);
  assert.equal(timeout.actions.length, 0);
  assert.equal(timeout.savedSighting, '');
  assert.doesNotMatch(fs.readFileSync(historyFile(f.stateDir), 'utf8'), /fixture|p_skey|g_tk|人设原文/);
  assert.doesNotMatch(f.logs.join(' '), /画面色彩|fixture/);
  await f.run();
  const retry = f.history.list({ limit: 1 }).runs[0];
  assert.equal(retry.trigger, 'auto');
  assert.equal(retry.summary.inspected, 1);
  assert.equal(retry.items[0].seen, true);
  await f.run();
  assert.equal(f.history.list().total, 2);
});

test('判定主动跳过、点赞失败但已评论、降级点赞和风控中断准确区分', async t => {
  const skip = fixture(t);
  await skip.run();
  assert.equal(skip.history.list().runs[0].summary.skipped, 1);
  const partial = fixture(t, {
    respond: () => completion('{"decision":"comment","comment":"夕阳真美呀"}'),
    overrides: { likeFeed: async () => ({ ok: false, statusCode: 403 }) },
  });
  await partial.run();
  const item = partial.history.list().runs[0].items[0];
  assert.deepEqual(item.actions.map(a => [a.type, a.ok]), [['like', false], ['comment', true]]);
  assert.equal(item.seen, false);
  const fallback = fixture(t, { qzone: { fallbackLikeOnAuxError: true }, respond: () => completion('缺少 JSON') });
  const fallbackResult = await fallback.run();
  const run = fallback.history.detail(fallbackResult.historyRunId);
  assert.equal(run.items[0].fallbackLike, true);
  assert.equal(run.items[0].llm.rawOutput, '缺少 JSON');
  assert.equal(run.summary.errors, 1);
  assert.equal(run.summary.liked, 1);
  const paused = fixture(t, {
    feeds: [feed, { ...feed, tid: 'post_2' }], respond: () => completion('{"decision":"like"}'),
    overrides: { likeFeed: async () => ({ ok: false, paused: true }) },
  });
  await paused.run();
  const stopped = paused.history.list().runs[0];
  assert.equal(stopped.paused, true);
  assert.equal(stopped.items.length, 1);
  assert.match(stopped.items[0].actions[0].error, /风控/);
});

test('拉取失败也留痕，历史不可写不影响互动，异常后释放巡检锁', async t => {
  const f = fixture(t);
  const list = f.client.listFriendFeeds;
  f.client.listFriendFeeds = async () => ({ ok: false, statusCode: 502, error: 'fixture-secret' });
  await f.run();
  const failed = f.history.list().runs[0];
  assert.equal(failed.summary.inspected, 0);
  assert.equal(failed.summary.errors, 1);
  assert.match(failed.error, /HTTP 502/);
  f.client.listFriendFeeds = async () => { throw new Error('fixture-sensitive'); };
  await assert.rejects(f.run(), /fixture-sensitive/);
  assert.equal(f.history.list().total, 2);
  assert.doesNotMatch(fs.readFileSync(historyFile(f.stateDir), 'utf8'), /fixture/);
  f.client.listFriendFeeds = list;
  f.history.append = () => { throw new Error('磁盘满'); };
  assert.equal((await f.run()).inspected, 1);
  assert.equal((await f.run()).inspected, 0);
  assert.match(f.logs.join(' '), /历史保存失败/);
});

test('慢请求中清空使旧轮次失效，并发试刷不会重复发送', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const f = fixture(t, { respond: () => {
    started.resolve();
    return gate.promise;
  } });
  const pending = f.run({ force: true });
  await started.promise;
  assert.equal(f.isRunning(), true);
  assert.equal((await f.run({ force: true })).statusCode, 409);
  f.history.clear();
  gate.resolve(completion('{"decision":"like"}'));
  const done = await pending;
  assert.equal(f.isRunning(), false);
  assert.equal(done.liked, 1);
  assert.deepEqual(f.sent, ['like']);
  assert.equal(done.historyRunId, undefined);
  assert.equal(f.history.list().total, 0);
});

test('楼中楼判定和实际发送独立记录，读取评论失败不吞掉已有动态', async t => {
  const f = fixture(t, {
    qzone: { replyToCommentsEnabled: true },
    respond: n => n === 1 ? completion('{"decision":"skip"}') : completion('{"decision":"reply","reply":"下次一起看晚霞呀"}', '适合接话'),
    overrides: {
      getTrackedFeeds: () => ['old_1', 'old_2'].map(tid => ({ tid, hostUin: '10001', isSelfFeed: true })),
      listFeedComments: async ({ tid }) => {
        if (tid === 'old_2') throw new DOMException('fixture-private', 'TimeoutError');
        return { ok: true, comments: [{ uin: '20002', commentId: 'c_1', content: '下次一起吗' }] };
      },
      commentFeed: async () => ({ ok: true }),
    },
  });
  const run = f.history.detail((await f.run()).historyRunId);
  assert.equal(run.summary.inspected, 1);
  assert.equal(run.summary.repliedComments, 1);
  assert.equal(run.summary.errors, 1);
  assert.match(run.error, /楼中楼.*超时/);
  const [reply] = run.commentReplies;
  assert.equal(reply.tid, 'old_1');
  assert.equal(reply.commentId, 'c_1');
  assert.equal(reply.llm.reasoning, '适合接话');
  assert.equal(reply.actions[0].type, 'reply_comment');
  assert.equal(reply.actions[0].content, '下次一起看晚霞呀');
  assert.equal(reply.actions[0].ok, true);
  assert.doesNotMatch(JSON.stringify(f.history.list()), /适合接话|fixture/);
});

test('保留只有楼中楼判定或回复的巡检，主动态为零时也能查看详情', async t => {
  for (const reply of [true, false]) {
    const f = fixture(t, {
      feeds: [], qzone: { replyToCommentsEnabled: true },
      respond: () => completion(reply ? '{"decision":"reply","reply":"很期待下一次哦"}' : '{"decision":"skip"}'),
      overrides: {
        getTrackedFeeds: () => [{ tid: 'old_1', hostUin: '10001', isSelfFeed: true }],
        listFeedComments: async () => ({ ok: true, comments: [{ uin: '20002', commentId: 'c_1', content: '下回再约' }] }),
        commentFeed: async () => ({ ok: true }),
      },
    });
    const run = f.history.detail((await f.run()).historyRunId);
    assert.equal(run.summary.inspected, 0);
    assert.equal(run.summary.errors, 0);
    assert.equal(run.summary.repliedComments, Number(reply));
    assert.equal(run.commentReplies[0].llm.decision, reply ? 'reply' : 'skip');
  }
});

async function serveQzone(t, f, extra = {}) {
  const handler = createQzoneRoutes({
    qzoneClient: f.client, runAutonomousQzoneBrowse: Object.assign(f.run, { isRunning: f.isRunning }), ...extra,
  });
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    await handler(req, res, new URL(req.url, 'http://localhost'), {
      readBody: async () => JSON.parse(body || '{}'),
      sendJson(data, status = 200) {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/api/qzone`;
}

test('试刷重放复用进行中与已完成的回执，其他并发请求拒绝执行，空轮及清空不冒认其他轮次', async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const f = fixture(t, { respond: () => { started.resolve(); return gate.promise; } });
  const base = await serveQzone(t, f);
  const trigger = requestId => fetch(base + '/action', {
    method: 'POST', body: JSON.stringify({ action: 'auto_browse_now', requestId }),
  });
  const list = async id => (await fetch(base + '/browse-history?summaryOnly=1&requestId=' + id)).json();
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  assert.equal((await trigger('invalid')).status, 400);
  const pending = trigger(a);
  await started.promise;
  try {
    assert.equal((await list(a)).receipt.running, true);
    const replay = await trigger(a);
    assert.equal(replay.status, 202);
    assert.deepEqual(await replay.json(), { ok: true, receipt: { running: true, historyRunId: null } });
    assert.equal((await trigger(b)).status, 409);
    assert.equal((await list(b)).receipt, null);
  } finally { gate.resolve(completion('{"decision":"like"}')); }
  const first = await (await pending).json();
  assert.ok(first.historyRunId);
  const replay = await trigger(a);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { ok: true, receipt: { running: false, historyRunId: first.historyRunId } });
  assert.equal(f.history.list().total, 1);
  assert.equal((await (await trigger(b)).json()).inspected, 0);
  const other = f.history.append(record(nowMs + 50));
  const after = await list(a);
  assert.equal(after.runs[0].runId, other);
  assert.deepEqual(after.receipt, { running: false, historyRunId: first.historyRunId });
  assert.deepEqual((await list(b)).receipt, { running: false, historyRunId: null });
  await fetch(base + '/browse-history/clear', { method: 'POST' });
  assert.equal((await list(a)).receipt, null);
  assert.deepEqual(f.sent, ['like']);
});

test('网关抛错时仍按回执关联本次错误轮次，原异常继续向上抛出', async t => {
  const f = fixture(t);
  const failure = Object.freeze(new Error('fixture-timeout'));
  f.client.listFriendFeeds = async () => { throw failure; };
  const handler = createQzoneRoutes({ qzoneClient: f.client, runAutonomousQzoneBrowse: f.run });
  const requestId = 'c'.repeat(32);
  let response;
  const call = (method, path) => handler({ method, headers: {} }, {}, new URL('/api/qzone/' + path, 'http://localhost'), {
    readBody: async () => ({ action: 'auto_browse_now', requestId }),
    sendJson(data) { response = data; },
  });
  await assert.rejects(call('POST', 'action'), err => err === failure);
  const failed = f.history.list().runs[0];
  assert.equal(failed.summary.errors, 1);
  const other = f.history.append(record(nowMs + 1));
  await call('GET', 'browse-history?summaryOnly=1&requestId=' + requestId);
  assert.equal(response.runs[0].runId, other);
  assert.deepEqual(response.receipt, { running: false, historyRunId: failed.runId });
  assert.doesNotMatch(JSON.stringify(response), /fixture-timeout/);
});

test('配图按详情标识取图，限制域名、协议与端口，拒绝私网解析、重定向和非图片', async t => {
  const f = fixture(t);
  const imageUrls = ['https://a.qpic.cn/image', 'https://a.qpic.cn.example/image',
    'http://a.qpic.cn/image', 'https://a.qpic.cn:8080/image', 'https://b.qpic.cn/redirect',
    'https://c.qpic.cn/private', 'https://a.qpic.cn/invalid'];
  const id = f.history.append(record(nowMs, [{ ...feed, imageUrls }]));
  // 用隔离的抓取模块测试真实的 DNS、直连与重定向校验，不发起外网连接。
  const ip = '93.184.216.34';
  t.mock.method(dns.promises, 'lookup', async host => [{ address: host === 'c.qpic.cn' ? '127.0.0.1' : ip, family: 4 }]);
  const { safeFetchBuffer } = await import('../src/safe-fetch.js?qzone-history-test');
  const calls = [];
  const png = fs.readFileSync(new URL('../assets/cat-avatar.png', import.meta.url));
  t.mock.method(https, 'request', (opts, respond) => {
    calls.push(opts);
    const req = new EventEmitter();
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = opts.path === '/redirect' ? 302 : 200;
      res.headers = { location: 'https://a.qpic.cn/image' };
      res.destroy = () => {};
      respond(res);
      if (res.statusCode === 200) {
        res.emit('data', opts.path === '/invalid' ? Buffer.from('<svg>not a photo</svg>') : png);
        res.emit('end');
      }
    };
    return req;
  });
  const base = await serveQzone(t, f, { safeFetchBuffer });
  const detail = await (await fetch(base + '/browse-history/detail?runId=' + id)).json();
  const { imageIds } = detail.run.items[0];
  const path = base + '/browse-history/image?runId=' + id + '&item=0&imageId=';
  const photo = await fetch(path + imageIds[0]);
  assert.equal(photo.headers.get('cache-control'), 'no-store');
  assert.equal((await photo.json()).image, 'data:image/png;base64,' + png.toString('base64'));
  for (const key of [...imageIds.slice(1), '', '0', 'length', '0'.repeat(64)]) assert.equal((await fetch(path + key)).status, 404);
  assert.equal((await fetch(path + imageIds[0], { headers: { 'x-agent-call': '1' } })).status, 403);
  assert.deepEqual(calls.map(c => c.path), ['/image', '/redirect', '/invalid']);
  assert.ok(calls.every(c => c.hostname === ip && typeof c.createConnection === 'function' && !c.headers.cookie));
  f.history.clear();
  assert.equal((await fetch(path + imageIds[0])).status, 404);
});

test('详情返回后新增敏感值不会导致配图错位，下载途中被隐藏也不返回图片', async t => {
  const f = fixture(t);
  const secrets = [];
  const history = createQzoneBrowseHistory({ stateDir: f.stateDir, getSecrets: () => secrets });
  f.client.browseHistory = history;
  const imageUrls = ['https://a.qpic.cn/first-img', 'https://a.qpic.cn/next-img'];
  const id = history.append(record(nowMs, [{ ...feed, imageUrls }]));
  const calls = [];
  const base = await serveQzone(t, f, { safeFetchBuffer: async src => {
    calls.push(src);
    if (calls.length === 2) secrets.push('next-img');
    return { buffer: fs.readFileSync(new URL('../assets/cat-avatar.png', import.meta.url)) };
  } });
  const { run } = await (await fetch(base + '/browse-history/detail?runId=' + id)).json();
  const [first, next] = run.items[0].imageIds;
  const photo = base + '/browse-history/image?runId=' + id + '&item=0&imageId=';
  secrets.push('first-img');
  assert.equal((await fetch(photo + first)).status, 404);
  assert.equal(calls.length, 0);
  assert.equal((await fetch(photo + next)).status, 200);
  assert.equal((await fetch(photo + next)).status, 404);
  assert.deepEqual(calls, [imageUrls[1], imageUrls[1]]);
});

function historyPanel(api) {
  const nodes = new Map();
  const makeNode = () => ({
    children: [], dataset: {}, classList: { toggle() {} },
    addEventListener(type, handler) { this[type] = handler; },
    setAttribute(key, value) { this[key] = value; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
  });
  const document = {
    createElement: makeNode, createDocumentFragment: makeNode,
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    },
  };
  const window = {};
  vm.runInNewContext(readConsoleViewSource('qzone-browse-history', { includeCompanions: false }), {
    window, document, api, uiConfirm: async () => true, setTimeout: resolve => resolve(),
  });
  return { refresh: window.qzoneBrowseHistoryPanel.refresh, node: name => nodes.get('qzHistory' + name) };
}

test('面板超时接续只选中本次结果，更新列表时作废旧详情，丢失回执时不选中其他轮次', async () => {
  const runs = ['other', 'mine'].map(runId => ({ runId, summary: {}, items: [], commentReplies: [] }));
  const details = [];
  const receipts = [{ running: true }, { running: false, historyRunId: 'mine' }, null, { historyRunId: 'expired' }];
  const panel = historyPanel(async path => {
    const params = new URL(path, 'http://localhost').searchParams;
    if (path.includes('/detail')) {
      const id = params.get('runId');
      details.push(id);
      return { ok: true, run: runs.find(run => run.runId === id) };
    }
    return { ok: true, running: true, runs, receipt: params.get('requestId') ? receipts.shift() : null };
  });
  await panel.refresh(undefined, 'request');
  assert.deepEqual(details, ['mine']);
  await panel.refresh('mine');
  assert.deepEqual(details, ['mine', 'mine']);
  for (const id of ['missing', 'expired']) {
    await panel.refresh(undefined, id);
    assert.match(panel.node('Status').textContent, /未确认/);
    assert.equal(panel.node('Runs').children.some(button => button['aria-pressed'] === 'true'), false);
  }
  assert.equal(details.length, 2);
});

test('直连重试拿到已有回执时继续跟踪原请求，不误报未启动或巡检零条', async () => {
  const code = readConsoleViewSource('social-v2-addons', { includeCompanions: false });
  const fn = code.slice(code.indexOf('async function runQzoneBrowseNow()'), code.indexOf("\ndocument.getElementById('qzAutoBrowseNowBtn')"));
  for (const receipt of [{ running: true, historyRunId: null }, { running: false, historyRunId: 'mine' }]) {
    const button = {}, message = {}, statuses = [];
    let id, followed;
    await vm.runInNewContext(fn + '\nrunQzoneBrowseNow()', {
      document: { getElementById: name => name === 'qzStatusMsg' ? message : button },
      window: { qzoneBrowseHistoryPanel: { status: text => statuses.push(text) } },
      crypto,
      api: async (_, method, body) => { id = body.requestId; return { ok: true, receipt }; },
      refreshQzoneBrowseHistory: async (_, requestId) => { followed = requestId; return 'mine'; },
      loadQzoneStatus: async () => {},
    });
    assert.match(id, /^[a-f0-9]{32}$/);
    assert.equal(followed, id);
    assert.doesNotMatch(statuses.join(' '), /未启动|巡逻 0/);
    assert.match(message.textContent, /已找到/);
    assert.equal(button.disabled, false);
  }
});

test('刷新等待期间保留新选择，旧详情晚到不覆盖它，已移除轮次回退到首条', async () => {
  const runs = ['latest', 'older'].map(runId => ({ runId, summary: {}, items: [], commentReplies: [] }));
  const oldDetail = Promise.withResolvers();
  let waiting, olderRequests = 0;
  const panel = historyPanel(async path => {
    if (!path.includes('/detail')) return waiting ? waiting.promise : { ok: true, runs };
    const id = new URL(path, 'http://localhost').searchParams.get('runId');
    if (id === 'older' && ++olderRequests === 1) return oldDetail.promise;
    return { ok: true, run: { ...runs.find(run => run.runId === id), error: id } };
  });
  await panel.refresh();
  const refresh = async result => {
    waiting = Promise.withResolvers();
    const pending = panel.refresh();
    panel.node('Runs').children[1].click();
    waiting.resolve({ ok: true, runs: result });
    await pending;
  };
  await refresh(runs);
  assert.equal(panel.node('Runs').children[1]['aria-pressed'], 'true');
  oldDetail.resolve({ ok: true, run: { ...runs[1], error: '旧详情' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.node('Detail').children[0].children[0].textContent, 'older');
  await refresh(runs.slice(0, 1));
  assert.equal(panel.node('Runs').children[0]['aria-pressed'], 'true');
});

test('清空失败后恢复仍在请求的详情，旧响应不能覆盖重新加载的记录', async () => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const run = { runId: 'selected', summary: {}, items: [], commentReplies: [] };
  let count = 0;
  const panel = historyPanel(async path => {
    if (path.endsWith('/clear')) return { ok: false };
    if (!path.includes('/detail')) return { ok: true, runs: [run] };
    if (++count === 1) { started.resolve(); return pending.promise; }
    return { ok: true, run: { ...run, error: '重新获取的结果' } };
  });
  const loading = panel.refresh();
  await started.promise;
  await panel.node('Clear').click();
  pending.resolve({ ok: true, run: { ...run, error: '旧响应' } });
  await loading;
  assert.equal(count, 2);
  assert.match(panel.node('Status').textContent, /清空结果未确认/);
  assert.equal(panel.node('Detail').children[0].children[0].textContent, '重新获取的结果');
});

test('HTTP 控制台历史默认精简、详情按需取、代理拒绝访问，清空不影响已读和互动账本', async t => {
  const f = fixture(t, {
    feeds: [{ ...feed, nickname: 'fixture-protected', content: 'fixture-manual-value', unikey: 'https://user.qzone.qq.com/demo?g_tk=fixture' }],
    qzone: { manualCookie: 'uin=o10001; p_skey=fixture-manual-value' },
    respond: () => completion('{"decision":"like"}', '模型说明'),
  });
  const base = await serveQzone(t, f);
  const stream = await fetch(base + '/action', { method: 'POST', body: '{"action":"list_friend_feeds"}' });
  const payload = await stream.json();
  assert.equal(payload.feeds.length, 1);
  assert.doesNotMatch(JSON.stringify(payload), /fixture|g_tk/);
  const start = await fetch(base + '/action', { method: 'POST', body: '{"action":"auto_browse_now"}' });
  const triggered = await start.json();
  const { historyRunId } = triggered;
  assert.equal(triggered.actions.length, 1);
  assert.doesNotMatch(JSON.stringify(triggered), /fixture/);
  const url = base + '/browse-history';
  const pathDetail = url + '/detail?runId=' + historyRunId;
  const brief = await fetch(url + '?limit=15&includeRaw=0');
  assert.equal(brief.headers.get('cache-control'), 'no-store');
  const list = await brief.json();
  assert.equal(list.total, 1);
  assert.equal(list.running, false);
  assert.equal(list.runs[0].trigger, 'manual');
  assert.doesNotMatch(JSON.stringify(list), /rawFeed|rawOutput|reasoning|模型说明/);
  const detail = (await (await fetch(pathDetail)).json()).run;
  assert.equal(detail.items[0].llm.reasoning, '模型说明');
  assert.doesNotMatch(JSON.stringify([list, detail]), /fixture|g_tk/);
  assert.equal((await (await fetch(url + '?includeRaw=1')).json()).runs[0].items[0].rawFeed.tid, feed.tid);
  assert.equal('items' in (await (await fetch(url + '?summaryOnly=1')).json()).runs[0], false);
  for (const headers of [{ 'x-agent-call': '1' }, { 'x-agent-token': 'fake' }]) {
    for (const target of [url, pathDetail, url + '/clear']) {
      assert.equal((await fetch(target, { headers, method: target.endsWith('clear') ? 'POST' : 'GET' })).status, 403);
    }
  }
  assert.equal((await fetch(url + '/detail')).status, 400);
  assert.equal((await fetch(url + '/clear')).status, 405);
  assert.equal((await fetch(url + '/clear', { method: 'POST' })).status, 200);
  assert.equal((await (await fetch(url)).json()).total, 0);
  assert.equal((await fetch(pathDetail)).status, 404);
  assert.equal(f.client.hasSeenFeed(feed.tid, feed.uin, nowMs), true);
  assert.equal(f.client.getLedgerSummary(nowMs).interactions, 1);
});

test('listFeedComments 使用 parseQzoneJsonp 正常解析楼中楼，并正确处理空评论、HTML 异常与 Cookie 过期', async t => {
  const dir = temp(t);
  let mode = 'ok';
  const client = createQzoneClient({
    statePath: path.join(dir, 'qzone-state.json'),
    getConfig: () => ({ enabled: true, manualCookie: 'uin=o10001; p_skey=test_skey_123456' }),
    fetchImpl: async () => {
      if (mode === 'http502') return new Response('Bad Gateway', { status: 502 });
      if (mode === 'html200') return new Response('<html><body>请先登录</body></html>', { status: 200 });
      if (mode === 'empty200') return new Response('_Callback({"code":0,"commentlist":[]});', { status: 200 });
      if (mode === 'expired') return new Response('_Callback({"code":-3000,"message":"请先登录","commentlist":[]})', { status: 200 });
      return new Response('_Callback(' + JSON.stringify({
        code: 0,
        commentlist: [
          {
            tid: 'c_101',
            uin: 20002,
            name: '阿明',
            content: '这张拍得真好看',
            create_time: 1798254310,
            list_3: [
              {
                tid: 'c_101_sub_1',
                uin: 20003,
                name: '小红',
                content: '@{uin:10001,nick:哈基米,who:1} 下次一起去呀',
                create_time: 1798254320,
              },
            ],
          },
        ],
      }) + ');', { status: 200 });
    },
  });

  const okRes = await client.listFeedComments({ tid: 'post_1', targetUin: '10001' }, nowMs);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.comments.length, 2);
  assert.equal(okRes.comments[0].commentId, 'c_101');
  assert.equal(okRes.comments[0].content, '这张拍得真好看');
  assert.equal(okRes.comments[1].commentId, 'c_101_sub_1');
  assert.equal(okRes.comments[1].parentCommentId, 'c_101');
  assert.equal(okRes.comments[1].replyToUin, '10001');

  mode = 'empty200';
  const emptyRes = await client.listFeedComments({ tid: 'post_1', targetUin: '10001' }, nowMs);
  assert.equal(emptyRes.ok, true);
  assert.deepEqual(emptyRes.comments, []);

  mode = 'html200';
  const htmlRes = await client.listFeedComments({ tid: 'post_1', targetUin: '10001' }, nowMs);
  assert.equal(htmlRes.ok, false);
  assert.equal(htmlRes.statusCode, 502);

  mode = 'expired';
  const expRes = await client.listFeedComments({ tid: 'post_1', targetUin: '10001' }, nowMs);
  assert.equal(expRes.ok, false);
  assert.equal(expRes.reason, 'cookie_expired');
  assert.equal(expRes.statusCode, 400);

  mode = 'http502';
  const errRes = await client.listFeedComments({ tid: 'post_1', targetUin: '10001' }, nowMs);
  assert.equal(errRes.ok, false);
  assert.equal(errRes.statusCode, 502);
});

test('parseQzoneFriendFeedsPayload 过滤 HTML 与 pics 中的 qzone_v6 懒加载占位图', () => {
  const feeds = parseQzoneFriendFeedsPayload({
    feeds: [
      {
        tid: 'post_img_html',
        uin: '20001',
        nickname: '小雨',
        html: '<img src="http://qzonestyle.gtimg.cn/qzone_v6/img/feed/loading.gif"><img src="https://a1.qpic.cn/psc?/demo/real_photo_1/c"><img src="https://a1.qpic.cn/psc?/demo/real_photo_2/c">',
      },
      {
        tid: 'post_img_pics',
        uin: '20002',
        nickname: '阿明',
        pics: [
          { url: 'http://qzonestyle.gtimg.cn/qzone_v6/img/feed/loading.gif' },
          { url2: 'https://a1.qpic.cn/psc?/demo/real_photo_3/c' },
        ],
      },
      {
        tid: 'post_only_placeholder',
        uin: '20003',
        nickname: '小红',
        pics: [{ url: 'http://qzonestyle.gtimg.cn/qzone_v6/img/feed/loading.gif' }],
      },
    ],
  }, '10001');
  assert.equal(feeds.length, 2);
  assert.equal(feeds[0].imageCount, 2);
  assert.deepEqual(feeds[0].imageUrls, [
    'https://a1.qpic.cn/psc?/demo/real_photo_1/c',
    'https://a1.qpic.cn/psc?/demo/real_photo_2/c',
  ]);
  assert.equal(feeds[1].imageCount, 1);
  assert.deepEqual(feeds[1].imageUrls, ['https://a1.qpic.cn/psc?/demo/real_photo_3/c']);
});
