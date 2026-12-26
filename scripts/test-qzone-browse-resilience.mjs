import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createQzoneBrowseRunner } from '../src/bridge/companion-and-slow-runtime.js';
import { createSemanticAndRolloverRuntime } from '../src/bridge/aux-runtime-wiring.js';
import { registerConfigSnapshotHook } from '../src/bridge/bootstrap-fs-and-lock.js';
import { createQzoneClient, DEFAULT_QZONE_CONFIG, normalizeQzoneConfig } from '../src/qzone-client.js';
import { createQzoneRoutes } from '../src/routes/qzone.js';
import { createSemanticAuxClient } from '../src/semantic-backend.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';

const feed = { tid: 'post_1', uin: '20001', content: '今天的晚霞很好看' };
const nextFeed = { ...feed, uin: '20002' };
const nowMs = Date.UTC(2026, 0, 1, 4); // 北京时间正午

function fixture({ feeds = [feed], qzone = {}, semantic = {}, isChatReady, judge = () => ({ decision: 'like' }), client = {} } = {}) {
  const cfg = {
    qzone: { enabled: true, autoBrowseEnabled: true, commentProbability: 1, ...qzone },
    semanticAux: { enabled: true, backend: 'antigravity', ...semantic },
  };
  const logs = [], calls = [], events = [], memories = [], seen = new Set();
  const key = (tid, uin) => `${uin}:${tid}`;
  const qzoneClient = {
    getLedgerSummary: () => ({ interactions: 0 }),
    listFriendFeeds: async () => ({ ok: true, selfUin: '10001', feeds }),
    hasSeenFeed: (tid, uin) => seen.has(key(tid, uin)),
    markFeedSeen(tid, uin) { events.push('seen'); seen.add(key(tid, uin)); },
    likeFeed: async () => { events.push('like'); return { ok: true }; },
    validateOutboundQzoneText: text => ({ ok: text !== '不可公开', text }),
    commentFeed: async () => { events.push('comment'); return { ok: true }; },
    ...client,
  };
  const browse = createQzoneBrowseRunner({
    qzoneClient, getCfg: () => cfg, getSocialV2: () => ({ paused: false }),
    getSemanticAux: () => ({ isChatReady, chatJson: async args => { calls.push(args); return judge(calls.length); } }),
    getSelfUserId: () => '10001', readRoleState: () => ({ role: '测试角色' }),
    currentRoleHintV2: () => '甲'.repeat(3499) + '乙丙',
    sharedMemory: { upsert: row => memories.push(row) },
    log: line => logs.push(line),
  });
  const run = (options = {}) => browse({ nowMs, rng: () => 0, ...options });
  return { cfg, qzoneClient, calls, events, logs, memories, seen, run };
}

test('默认超时不标已读、不点赞、不写占位见闻，下一轮恢复后先点赞再标记', async () => {
  const f = fixture({ judge(n) {
    if (n === 1) throw new DOMException('请求超时', 'TimeoutError');
    return { decision: 'like', reason: '值得捧场', sighting: '好友拍到晚霞' };
  } });
  await f.run();
  assert.match(f.logs.join('\n'), /qzone-browse.*post_1.*超时/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.memories, []);
  const out = await f.run();
  assert.equal(out.liked, 1);
  assert.deepEqual(f.events, ['like', 'seen']);
  assert.deepEqual(f.memories, [{ content: '好友拍到晚霞', category: 'qzone', source: 'qzone_plaza',
    visibility: 'public', pinned: false, canWriteOwner: false }]);
  assert.match(f.logs.join('\n'), /值得捧场/);
  await f.run();
  assert.equal(f.calls.length, 2);
});

test('同一批次不重复计数，不同好友同 tid 独立重试，第二次失败放弃并清除计数', async () => {
  const f = fixture({ feeds: [feed, feed, nextFeed], judge() {
    throw Object.assign(new Error('私密上游正文'), { status: 429 });
  } });
  await f.run();
  assert.equal(f.calls.length, 2);
  assert.equal(f.seen.size, 0);
  await f.run();
  assert.deepEqual(f.events, ['seen', 'seen']);
  assert.equal(f.seen.size, 2);
  assert.match(f.logs.join('\n'), /429/);
  assert.doesNotMatch(f.logs.join('\n'), /私密上游正文/);
  f.seen.clear(); // 模拟从有限已读账本淘汰后重新出现
  await f.run();
  assert.equal(f.seen.size, 0);
  assert.equal(f.memories.length, 0);
});

test('无效模型结果走失败重试，恢复后的正常 skip 即使开启降级也不会点赞', async () => {
  for (const bad of [null, {}, [], { decision: 'unknown' }]) {
    const f = fixture({ judge: n => n === 1 ? bad : { decision: 'skip', reason: '广告' } });
    await f.run();
    assert.deepEqual(f.events, []);
    assert.equal(f.memories.length, 0);
    f.cfg.qzone.fallbackLikeOnAuxError = true;
    await f.run();
    await f.run();
    assert.deepEqual(f.events, ['seen']);
    assert.match(f.logs.join('\n'), /skip.*广告/);
    assert.equal(f.calls.length, 2);
  }
});

test('0-Token 与无效后端不会调用模型，手动试刷也不能绕过降级开关', async () => {
  for (const semantic of [{ enabled: false }, { enabled: undefined }, { backend: 'openai-compatible', openaiBaseUrl: '' }]) {
    const f = fixture({ semantic, qzone: { interactStrategy: 'like_only' } });
    await f.run();
    await f.run({ force: true });
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.events, []);
    assert.equal(f.logs.filter(s => s.includes('跳过 AI 判定')).length, 1);
    f.cfg.qzone.fallbackLikeOnAuxError = true;
    await f.run();
    assert.deepEqual(f.events, ['like', 'seen']);
    assert.equal(f.calls.length, 0);
    assert.equal(f.memories.length, 0);
  }
});

test('真实通道探测区分客户端、CLI 和外部回退，离线不扣重试次数，也不影响独立 OpenAI 通道', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzone-ready-'));
  const globals = ['__runtimeDbClose', '__hakimiDecisionTrace', '__hakimiConfigSnapshots'].map(key => [key, globalThis[key]]);
  t.after(() => {
    registerConfigSnapshotHook('', null);
    for (const [key, value] of globals) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  let connected = false, external = false, probes = 0;
  const missing = path.join(root, 'not-installed');
  const cfg = { agy: { backendMode: 'auto', binaryPath: missing }, semanticAux: { enabled: true, backend: 'antigravity' } };
  const api = {
    async refreshClientLsStatus() { probes++; return { connected }; },
    getFallbackExternalBackend: () => external ? 'openai-compat' : '',
    getExternalApiConfig: () => external ? { openaiBaseUrl: 'http://localhost:9000', openaiModel: 'local' } : {},
  };
  const { semanticAux } = createSemanticAndRolloverRuntime({
    ROOT: root, STATE_DIR: root, getCfg: () => cfg, getApi: () => api, log() {},
  });
  const isChatReady = options => semanticAux.isChatReady(options);
  const f = fixture({ isChatReady, judge(n) {
    if (n === 1) throw new DOMException('网络超时', 'TimeoutError');
    return { decision: 'like', reason: '小明失恋了' };
  } });
  await f.run();
  await f.run({ force: true });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.events, []);
  assert.equal(f.logs.length, 1);
  const fallback = fixture({ isChatReady, qzone: { fallbackLikeOnAuxError: true } });
  await fallback.run();
  assert.deepEqual(fallback.events, ['like', 'seen']);
  assert.equal(fallback.calls.length, 0);
  connected = true;
  await f.run();
  assert.deepEqual(f.events, []);
  connected = false;
  await f.run();
  assert.deepEqual(f.events, []);
  const binDir = path.join(root, 'test bin');
  const binary = path.join(binDir, process.platform === 'win32' ? 'agy.exe' : 'agy');
  fs.mkdirSync(binDir);
  fs.writeFileSync(binary, '', { mode: 0o700 }); // 只探测，不启动进程
  cfg.agy.binaryPath = binary;
  await f.run();
  assert.deepEqual(f.events, ['like', 'seen']);
  assert.doesNotMatch(f.logs.join('\n'), /小明|失恋/);
  const originalPath = process.env.PATH;
  try {
    cfg.agy.binaryPath = 'agy';
    process.env.PATH = [missing, binDir].join(path.delimiter);
    assert.equal(await isChatReady(), true);
    cfg.agy.backendMode = 'agy-cli';
    assert.equal(await isChatReady(), true);
    process.env.PATH = root;
    assert.equal(await isChatReady(), false);
    cfg.agy.binaryPath = path.join('..', 'test bin', 'agy');
    assert.equal(await isChatReady(), true);
    cfg.agy.binaryPath = process.execPath;
    assert.equal(await isChatReady(), false);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
  cfg.agy.backendMode = 'auto';
  cfg.agy.binaryPath = missing;
  external = true;
  assert.equal(await isChatReady(), true);
  cfg.agy.backendMode = 'client-ls';
  assert.equal(await isChatReady(), false);
  cfg.agy.backendMode = 'agy-cli';
  assert.equal(await isChatReady(), false);
  cfg.agy.backendMode = 'openai-compat';
  assert.equal(await isChatReady(), true);
  external = false;
  assert.equal(await isChatReady(), false);
  const before = probes;
  cfg.agy.backendMode = 'auto';
  cfg.semanticAux = { enabled: true, backend: 'openai-compatible', openaiBaseUrl: 'https://model.example' };
  assert.equal(await isChatReady(), true);
  assert.equal(probes, before);
});

test('判定期间客户端掉线时不扣重试次数，恢复后仍能正常互动', async () => {
  let online = true;
  const f = fixture({ isChatReady: () => online, judge(n) {
    if (n <= 2) {
      online = false;
      throw new Error('通道不可用');
    }
    return { decision: 'like' };
  } });
  for (let i = 0; i < 3; i++) {
    online = true;
    await f.run();
  }
  assert.deepEqual(f.events, ['like', 'seen']);
});

test('开启降级后超时只点赞，点赞失败保留未读，成功后才标记', async () => {
  let attempts = 0;
  const f = fixture({
    qzone: { fallbackLikeOnAuxError: true }, judge() { throw new Error('timeout'); },
    client: { likeFeed: async () => ({ ok: ++attempts > 1 }) },
  });
  assert.equal((await f.run()).liked, 0);
  assert.deepEqual(f.events, []);
  assert.equal((await f.run()).liked, 1);
  assert.deepEqual(f.events, ['seen']);
  assert.equal(f.memories.length, 0);
});

test('点赞或评论触发风控时立即结束，当前及后续动态均不标已读，也不继续楼中楼', async () => {
  for (const method of ['likeFeed', 'commentFeed']) {
    const f = fixture({
      feeds: [feed, nextFeed], qzone: { replyToCommentsEnabled: true },
      judge: () => ({ decision: 'comment', comment: '漂亮的晚霞' }),
      client: { [method]: async () => ({ ok: false, paused: true }),
        getTrackedFeeds() { assert.fail('暂停后不得继续读取评论'); }, listFeedComments: async () => ({}) },
    });
    await f.run();
    assert.equal(f.calls.length, 1);
    assert.equal(f.seen.size, 0);
    assert.equal(f.memories.length, 0);
    assert.deepEqual(f.events, method === 'likeFeed' ? [] : ['like']);
  }
});

test('评论为空、被拦截、仅点赞或未命中评论概率时均保留点赞', async () => {
  for (const [comment, qzone] of [['', {}], ['不可公开', {}], ['好看', { interactStrategy: 'like_only' }], ['好看', { commentProbability: 0 }]]) {
    const f = fixture({ qzone, judge: () => ({ decision: 'comment', comment }) });
    await f.run();
    assert.deepEqual(f.events, ['like', 'seen']);
  }
});

test('一级互动与楼中楼共用 3500 字人设，判定包含理由，二次回复失败不误标', async () => {
  const f = fixture({
    qzone: { replyToCommentsEnabled: true },
    judge(n) {
      if (n === 1) return { decision: 'comment', comment: '晚霞真的好美' };
      if (n === 2) throw Object.assign(new Error('上游故障'), { status: 502 });
      return { decision: 'reply', reply: '下次一起去看' };
    },
    client: {
      getTrackedFeeds: () => [{ tid: 'old_1', hostUin: '10001', isSelfFeed: true }],
      listFeedComments: async () => ({ ok: true, comments: [{ uin: '20001', commentId: 'c1', content: '下次一起吗' }] }),
      markCommentReplied() { assert.fail('模型错误不能把回复标为已处理'); },
    },
  });
  await f.run();
  assert.deepEqual(f.events, ['like', 'comment', 'seen']);
  assert.match(f.logs.join('\n'), /502/);
  assert.equal((await f.run()).repliedComments, 1);
  assert.match(f.calls[0].systemPrompt, /reason/);
  for (const call of f.calls) {
    assert.ok(call.systemPrompt.includes('甲'.repeat(3499) + '乙'));
    assert.ok(!call.systemPrompt.includes('乙丙'));
    assert.equal(call.timeoutMs, 20_000);
  }
});

test('降级开关仅接受显式 true，控制台保存、局部更新与关闭后都能正确回读', async () => {
  assert.equal(DEFAULT_QZONE_CONFIG.fallbackLikeOnAuxError, false);
  assert.equal(normalizeQzoneConfig({ fallbackLikeOnAuxError: 'true' }).fallbackLikeOnAuxError, false);
  const cfg = { qzone: normalizeQzoneConfig({ enabled: true }) };
  let disk;
  const route = createQzoneRoutes({ getCfg: () => cfg, ROOT: '.', readConfigObject: () => ({}),
    atomicWriteJson: (_, data) => { disk = data; }, qzoneClient: { getStatusSnapshot: async () => ({}) } });
  for (const [config, expected] of [[{ fallbackLikeOnAuxError: true }, true], [{ browseBatchSize: 3 }, true], [{ fallbackLikeOnAuxError: false }, false]]) {
    let result;
    await route({ method: 'POST', headers: {} }, null, new URL('http://localhost/api/qzone/config'),
      { readBody: async () => ({ config }), sendJson: r => { result = r; } });
    assert.equal(result.config.fallbackLikeOnAuxError, expected);
    assert.equal(disk.qzone.fallbackLikeOnAuxError, expected);
    assert.equal(cfg.qzone.fallbackLikeOnAuxError, expected);
  }
});

test('手动与定时浏览不重入，判定中撤销降级授权后不会自动点赞', async () => {
  const response = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const f = fixture({
    qzone: { fallbackLikeOnAuxError: true },
    judge() { entered.resolve(); return response.promise; },
  });
  const scheduled = f.run();
  await entered.promise;
  assert.equal((await f.run({ force: true })).skipped, true);
  f.cfg.qzone.fallbackLikeOnAuxError = false;
  response.reject(new Error('timeout'));
  await scheduled;
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.events, []);
  await f.run({ force: true });
  assert.deepEqual(f.events, ['seen']);
});

test('判定期间触发风控，不能消耗第二次重试或转为降级点赞', async () => {
  for (const fallback of [false, true]) {
    let pausedReason = '';
    const f = fixture({
      client: { getLedgerSummary: () => ({ interactions: 0, pausedReason }) },
      judge(n) {
        if (n === 2) pausedReason = '风控暂停';
        throw new Error('timeout');
      },
    });
    await f.run();
    f.cfg.qzone.fallbackLikeOnAuxError = fallback;
    assert.equal((await f.run()).paused, true);
    assert.deepEqual(f.events, []);
    pausedReason = '';
    f.cfg.qzone.fallbackLikeOnAuxError = false;
    await f.run();
    assert.deepEqual(f.events, ['seen']);
  }
});

test('判定等待期间收紧互动范围、评论策略或见闻开关，当前轮立即遵守', async () => {
  for (const [change, events, writes, force] of [
    [{ recordSightingsToSharedMemory: false }, ['like', 'comment', 'seen'], 0],
    [{ interactStrategy: 'like_only' }, ['like', 'seen'], 1],
    [{ commentProbability: 0 }, ['like', 'seen'], 1],
    [{ autoBrowseEnabled: false }, [], 0],
    [{ enabled: false }, [], 0, true],
    [{ friendFilterMode: 'blacklist', friendBlacklist: [feed.uin] }, [], 0, true],
  ]) {
    const f = fixture({ judge() {
      Object.assign(f.cfg.qzone, change);
      return { decision: 'comment', comment: '真漂亮呀' };
    } });
    await f.run({ force });
    assert.deepEqual(f.events, events, JSON.stringify(change));
    assert.equal(f.memories.length, writes, JSON.stringify(change));
  }
});

test('发出互动后并发熔断，保留已成功的动作计数，恢复时不重复发送', async () => {
  for (const interrupt of ['like', 'comment']) {
    const records = [];
    let pausedReason = '';
    function send(type) {
      records.push({ type, tid: feed.tid, targetUin: feed.uin });
      if (type === interrupt) pausedReason = '风控暂停';
      return { ok: true };
    }
    const f = fixture({
      judge: () => ({ decision: 'comment', comment: '晚霞很美呀' }),
      client: {
        getLedgerSummary: () => ({ interactions: records.length, pausedReason, records: records.slice() }),
        hasFeedInteraction: (type, tid, uin) => records.some(r => r.type === type && r.tid === tid && r.targetUin === uin),
        likeFeed: async () => send('like'),
        commentFeed: async () => send('comment'),
      },
    });
    const first = await f.run();
    assert.equal(first.paused, true);
    assert.equal(first.liked, 1);
    assert.equal(first.commented, Number(interrupt === 'comment'));
    assert.equal(f.seen.size, 0);
    assert.equal(f.memories.length, 0);
    pausedReason = '';
    const second = await f.run();
    assert.equal(second.liked, 0);
    assert.equal(second.commented, Number(interrupt === 'like'));
    assert.deepEqual(records.map(r => r.type), ['like', 'comment']);
    assert.equal(f.seen.size, 1);
    assert.equal(f.memories.length, 1);
  }
});

test('拉取楼中楼评论期间触发风控，停止本轮且不再调用模型', async () => {
  let pausedReason = '';
  const f = fixture({ feeds: [], qzone: { replyToCommentsEnabled: true }, client: {
    getLedgerSummary: () => ({ interactions: 0, pausedReason }),
    getTrackedFeeds: () => [{ tid: 'old_1', hostUin: '10001', isSelfFeed: true }],
    listFeedComments: async () => {
      pausedReason = '风控暂停';
      return { ok: true, comments: [{ uin: '20001', commentId: 'c1', content: '下次一起吗' }] };
    },
  } });
  assert.equal((await f.run()).paused, true);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.events, []);
});

test('被屏蔽、已点赞或不记录见闻的动态遵循原有过滤与开关', async () => {
  const f = fixture({
    feeds: [{ ...feed, alreadyLiked: true }, nextFeed],
    qzone: { friendFilterMode: 'blacklist', friendBlacklist: [nextFeed.uin], recordSightingsToSharedMemory: false },
    judge: () => ({ decision: 'like', reason: '账号 12345678' }),
  });
  await f.run();
  assert.deepEqual(f.events, ['seen']);
  assert.equal(f.calls.length, 1);
  assert.equal(f.memories.length, 0);
  assert.doesNotMatch(f.logs.join('\n'), /12345678/);
});

test('一级评论跟踪已落盘而已读尚未保存时重启，仍可补赞但不重发评论', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzone-comment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deps = { stateDir: root, getConfig: () => ({ enabled: true }) };
  createQzoneClient(deps).trackFeedForReplies({ tid: feed.tid, hostUin: feed.uin, myComment: '好美的晚霞' }, nowMs);
  const reloaded = createQzoneClient(deps);
  assert.equal(reloaded.hasSeenFeed(feed.tid, feed.uin, nowMs), false);
  const f = fixture({
    feeds: [feed, nextFeed], judge: () => ({ decision: 'comment', comment: '真的很好看' }),
    client: { hasFeedInteraction: reloaded.hasFeedInteraction },
  });
  const result = await f.run();
  assert.deepEqual(result.actions.map(a => [a.type, a.uin]), [
    ['like', feed.uin], ['like', nextFeed.uin], ['comment', nextFeed.uin],
  ]);
  assert.equal(f.seen.size, 2);
  const like = fixture({ client: { hasFeedInteraction: reloaded.hasFeedInteraction } });
  await like.run();
  assert.deepEqual(like.events, ['like', 'seen']);
});

function guardedClient(t, respond, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzone-guard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }));
  const sent = [], logs = [];
  const current = { ...feed };
  const load = () => createQzoneClient({
    stateDir: root, getSelfUserId: () => '10001', log: line => logs.push(line),
    getConfig: () => ({ enabled: true, cookieMode: 'webhook', webhookUrl: 'https://gateway.example' }),
    fetchImpl: async (_, init) => {
      const { action } = JSON.parse(init.body);
      if (action === 'list_friend_feeds') return Response.json({ ok: true, feeds: [current] });
      sent.push(action);
      return respond(action);
    },
    ...overrides,
  });
  const run = () => fixture({ client: load(), judge: () => ({ decision: 'comment', comment: '晚霞真的很好看' }) }).run();
  return { root, load, run, sent, logs, current };
}

test('点赞被拒仍可独立评论，重启且短期流水过期后只补赞，不重发评论', async t => {
  let likes = 0;
  const g = guardedClient(t, type => Response.json({ ok: type !== 'like' || ++likes > 1 }));
  const first = await g.run();
  assert.equal(first.liked, 0);
  assert.equal(first.commented, 1);
  assert.equal(g.load().hasSeenFeed(feed.tid, feed.uin, nowMs), false);
  const stateFile = path.join(g.root, 'qzone-state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  state.ledger.records = [];
  state.ledger.trackedFeeds = [];
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const second = await g.run();
  assert.equal(second.liked, 1);
  assert.equal(second.commented, 0);
  assert.equal(g.load().hasSeenFeed(feed.tid, feed.uin, nowMs), true);
  assert.deepEqual(g.sent, ['like', 'comment', 'like']);
  assert.equal((await g.run()).inspected, 0);
});

test('楼中楼回执丢失时重启不重发，同一父评论下另一条新回复不受影响', async t => {
  const g = guardedClient(t, () => { throw new Error('连接中断'); });
  const run = cid => fixture({
    qzone: { replyToCommentsEnabled: true },
    judge: () => ({ decision: 'reply', reply: '下次一起去看' }),
    client: {
      ...g.load(),
      listFriendFeeds: async () => ({ ok: true, feeds: [], selfUin: '10001' }),
      getTrackedFeeds: () => [{ tid: feed.tid, hostUin: '10001', isSelfFeed: true }],
      listFeedComments: async () => ({ ok: true, comments: [
        { uin: feed.uin, commentId: cid, parentCommentId: 'parent', content: '下次一起吗' },
      ] }),
    },
  }).run();
  await run('reply-1');
  await run('reply-1');
  assert.deepEqual(g.sent, ['reply_comment']);
  await run('reply-2');
  assert.deepEqual(g.sent, ['reply_comment', 'reply_comment']);
});

test('上游接收后断连、502 或回包损坏，重启和跨日后不重复自动发送，保留未读', async t => {
  for (const action of ['like', 'comment']) {
    for (const failure of ['disconnect', '502', 'malformed']) {
      let beforeResponse;
      const g = guardedClient(t, type => {
        if (type !== action) return Response.json({ ok: true });
        beforeResponse = fs.readFileSync(path.join(g.root, 'qzone-state.json'), 'utf8');
        if (failure === 'disconnect') throw new Error('网关内部诊断');
        if (failure === '502') return Response.json({ ok: false }, { status: 502 });
        return new Response('not-json');
      });
      await g.run();
      assert.deepEqual(JSON.parse(beforeResponse).ledger.pendingBrowse, [`10001:${action}:20001:post_1`]);
      assert.doesNotMatch(beforeResponse, /晚霞真的很好看/);
      const client = g.load();
      assert.equal(client.hasSeenFeed(feed.tid, feed.uin, nowMs), false);
      assert.equal(client.hasUnconfirmedBrowse(feed, '10001', nowMs + 86400000), true);
      assert.equal(client.hasUnconfirmedBrowse(nextFeed, '10001', nowMs), false);
      assert.equal(client.hasUnconfirmedBrowse(feed, '10002', nowMs), false);
      assert.equal((await g.run()).inspected, 0);
      assert.deepEqual(g.sent, action === 'like' ? ['like'] : ['like', 'comment']);
      assert.doesNotMatch(g.logs.join('\n'), /网关内部诊断/);
      if (action === 'like') {
        g.current.alreadyLiked = true;
        assert.equal((await g.run()).commented, 1);
        assert.deepEqual(g.sent, ['like', 'comment']);
        assert.equal(g.load().hasSeenFeed(feed.tid, feed.uin, nowMs), true);
      }
    }
  }
});

test('直连空间 HTTP 回包缺少结果码时不重发，明确风控仍优先熔断', async t => {
  for (const paused of [false, true]) {
    let requests = 0;
    const g = guardedClient(t, null, {
      getConfig: () => ({ enabled: true, cookieMode: 'manual', manualCookie: 'uin=o10001; skey=test' }),
      fetchImpl: async () => {
        requests++;
        return paused ? Response.json({ code: -10001 }, { status: 503 }) : Response.json({});
      },
    });
    const client = g.load();
    const result = await client.likeFeed({ tid: feed.tid, targetUin: feed.uin }, nowMs, { browseAs: '10001' });
    assert.equal(result.ok, false);
    assert.equal(Boolean(result.paused), paused);
    assert.equal(g.load().hasUnconfirmedBrowse(feed, '10001', nowMs), !paused);
    assert.equal(requests, 1);
  }
});

test('待确认标记写入失败不外发，明确拒绝则解除标记，不影响手工互动', async t => {
  const blocked = guardedClient(t, () => Response.json({ ok: true }), {
    atomicWriteJson() { throw new Error('不可写'); },
  });
  assert.equal((await blocked.run()).liked, 0);
  assert.deepEqual(blocked.sent, []);
  assert.equal(blocked.load().hasSeenFeed(feed.tid, feed.uin, nowMs), false);
  const args = { tid: feed.tid, targetUin: feed.uin };
  assert.equal((await blocked.load().executeAction({ action: 'like', ...args }, nowMs)).ok, true);
  assert.deepEqual(blocked.sent, ['like']);
  const declined = guardedClient(t, type => Response.json({ ok: type === 'comment' }));
  assert.equal((await declined.run()).commented, 1);
  assert.deepEqual(declined.sent, ['like', 'comment']);
  assert.equal(declined.load().hasUnconfirmedBrowse(feed, '10001', nowMs), false);
});

test('巡检停止后，旧回调不能在等待模型结束后发出互动', async () => {
  let generation = 1;
  const f = fixture({ judge() { generation++; return { decision: 'like' }; } });
  await f.run({ isCurrent: () => generation === 1 });
  assert.deepEqual(f.events, []);
  assert.equal(f.memories.length, 0);
  await f.run({ force: true });
  assert.deepEqual(f.events, ['like', 'seen']);
});

test('真实客户端、账本和共享记忆在 502 或无效 JSON 后恢复，重载后不重复互动', async t => {
  for (const status of [502, 200]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qzone-retry-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }));
    const cfg = {
      qzone: normalizeQzoneConfig({ enabled: true, autoBrowseEnabled: true,
        cookieMode: 'webhook', webhookUrl: 'https://gateway.example', interactStrategy: 'like_only' }),
      semanticAux: { enabled: true, backend: 'openai-compatible', openaiBaseUrl: 'https://model.example' },
    };
    const sent = [], logs = [];
    const deps = {
      stateDir: root, getConfig: () => cfg.qzone, getSelfUserId: () => '10001',
      fetchImpl: async (_, init) => {
        const action = JSON.parse(init.body).action;
        sent.push(action);
        return Response.json({ ok: true, feeds: [feed] });
      },
    };
    const filePath = path.join(root, 'shared-memory.json');
    let attempts = 0;
    const aux = createSemanticAuxClient({ getConfig: () => cfg.semanticAux, fetchImpl: async () => {
      attempts++;
      const content = attempts === 1 ? '503 Service Unavailable timeout 上游诊断内容' : JSON.stringify({ decision: 'like', sighting: '傍晚的云很好看' });
      return Response.json({ choices: [{ message: { content } }] }, { status: attempts === 1 ? status : 200 });
    } });
    const run = () => createQzoneBrowseRunner({
      qzoneClient: createQzoneClient(deps), sharedMemory: createSharedMemoryStore({ filePath }),
      getCfg: () => cfg, getSocialV2: () => ({}), getSemanticAux: () => aux,
      readRoleState: () => ({ role: '测试角色' }), currentRoleHintV2: () => '', log: line => logs.push(line),
    })({ nowMs });
    await run();
    assert.equal(createQzoneClient(deps).hasSeenFeed(feed.tid, feed.uin, nowMs), false);
    assert.equal(fs.existsSync(filePath), false);
    assert.match(logs.join('\n'), status === 502 ? /502/ : /JSON/);
    assert.doesNotMatch(logs.join('\n'), /上游诊断内容|HTTP 503|请求超时/);
    assert.equal((await run()).liked, 1);
    assert.equal((await run()).inspected, 0);
    assert.equal(attempts, 2);
    assert.equal(sent.filter(x => x === 'like').length, 1);
    assert.equal(createQzoneClient(deps).getLedgerSummary(nowMs).interactions, 1);
    const store = createSharedMemoryStore({ filePath });
    assert.equal(store.query({ category: 'qzone' }).items[0].content, '傍晚的云很好看');
    assert.equal(store.query({ category: 'group_fun' }).totalVisible, 0);
  }
});
