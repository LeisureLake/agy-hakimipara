import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createQzoneBrowseRunner } from '../src/bridge/companion-and-slow-runtime.js';
import { createQzoneClient, DEFAULT_QZONE_CONFIG, normalizeQzoneConfig } from '../src/qzone-client.js';
import { createQzoneRoutes } from '../src/routes/qzone.js';
import { createSemanticAuxClient } from '../src/semantic-backend.js';
import { createSharedMemoryStore } from '../src/shared-memory.js';

const feed = { tid: 'post_1', uin: '20001', content: '今天的晚霞很好看' };
const nextFeed = { ...feed, uin: '20002' };
const nowMs = Date.UTC(2026, 0, 1, 4); // 北京时间正午

function fixture({ feeds = [feed], qzone = {}, semantic = {}, judge = () => ({ decision: 'like' }), client = {} } = {}) {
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
    getSemanticAux: () => ({ chatJson: async args => { calls.push(args); return judge(calls.length); } }),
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
    if (n === 1) throw new Error('请求超时');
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
  const f = fixture({ feeds: [feed, feed, nextFeed], judge() { throw new Error('OpenAI Chat HTTP 429: 私密上游正文'); } });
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
      if (n === 2) throw new Error('HTTP 502');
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
      const content = attempts === 1 ? '上游诊断内容' : JSON.stringify({ decision: 'like', sighting: '傍晚的云很好看' });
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
    assert.doesNotMatch(logs.join('\n'), /上游诊断内容/);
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
