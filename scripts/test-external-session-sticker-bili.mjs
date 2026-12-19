import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDefaultExternalChatToolset, sniffExternalToolIntents } from '../src/external-chat-tools.js';
import { classifyExternalSessionRequest } from '../src/bridge/external-session-authorization.js';
import { createBilibiliRoutes } from '../src/routes/bilibili.js';
import { buildStickerContext } from '../src/sticker-lib.js';
import { runStickerBatchAutoTag } from '../src/sticker-ops.js';
import { pickContextualAutoSticker } from '../src/group-enhancements.js';

test('scope, method and token type keep operator access closed', () => {
  const env = {
    isLoopback: true,
    lookupSocialSession: (t) => t === 'social' ? ['group:101'] : null,
    lookupBiliSession: (t) => t === 'dm' ? ['bili-dm:202'] : t === 'inbox' ? ['bili-inbox:202'] : null,
  };
  const auth = (method, route, t, options = {}, marker = '1') => classifyExternalSessionRequest({
    method, headers: { 'x-agent-call': '1', 'x-hakimi-external-turn': marker, 'x-agent-token': t },
  }, route, { ...env, ...options }).allowed;
  const collect = '/api/socialV2/collect-sticker';
  const dm = '/api/bili/agent/send-dm';
  assert(auth('POST', collect, 'social'));
  assert(!auth('GET', collect, 'social'));
  assert(!auth('POST', collect, 'dm'));
  assert(!auth('POST', collect, 'bogus'));
  assert(!auth('POST', collect, ''));
  assert(!auth('POST', collect, 'social', { isLoopback: false }));
  assert(!auth('POST', collect, 'social', { isSidecarReq: true }));
  assert(!auth('POST', collect, 'social', {}, '0'));
  assert(auth('GET', '/api/bili/agent/video', 'social'));
  assert(auth('POST', dm, 'dm'));
  assert(!auth('POST', dm, 'social'));
  assert(!auth('POST', dm, 'inbox'));
  assert(!auth('GET', '/api/bili/agent/dm-history', 'dm'));
  assert(!auth('GET', '/api/bili/admin/status', 'dm'));
  assert(!auth('POST', '/api/stickers/auto-tag', 'social'));
});

test('Bili external route binds current recipient and preserves outbound checks', async () => {
  const sends = [];
  const options = { enabled: true, listenDm: true, allowSendDm: true };
  let kind = 'bili-owner-dm';
  const route = createBilibiliRoutes({
    getCfg: () => ({ bilibili: options }),
    normalizeBiliConfig: (cfg) => cfg,
    resolveAgentTokenIdentity: () => ({ valid: true, kind, mid: '202' }),
    resolveBiliStickerFilePath: () => '',
    getAllowedBiliMids: () => new Set(['202']),
    biliClient: { sendDm: async (data) => { sends.push(data); return { ok: true }; } },
    SENSITIVE_RE: /fake-sensitive-credential/,
    log: () => {}, appendActivity: () => {},
  });
  const request = async (body) => {
    let result;
    await route({ method: 'POST', headers: { 'x-hakimi-external-turn': '1', 'x-agent-token': 'dm' } }, null, new URL('/api/bili/agent/send-dm', 'http://localhost'), {
      readBody: async () => body,
      sendJson: (payload, status = 200) => { result = { payload, status }; },
    });
    return result.status;
  };
  assert.equal(await request({ toMid: '303', text: 'wrong peer' }), 403);
  assert.equal(await request({ toMid: '202', text: 'ok', stickerId: 'img' }), 403);
  assert.equal(await request({ toMid: '202', text: 'fake-sensitive-credential' }), 403);
  options.allowSendDm = false;
  assert.equal(await request({ toMid: '202', text: 'ok' }), 403);
  options.allowSendDm = true;
  options.listenDm = false;
  assert.equal(await request({ toMid: '202', text: 'ok' }), 403);
  options.listenDm = true;
  kind = 'bili-inbox';
  assert.equal(await request({ toMid: '202', text: 'ok' }), 403);
  assert.equal(sends.length, 0);
  kind = 'bili-friend-dm';
  assert.equal(await request({ toMid: '202', text: 'ok' }), 200);
  assert.deepEqual(sends[0], { toMid: '202', text: 'ok', imagePath: '', allowedMids: new Set(['202']) });
});

test('external sticker tool uses fixed session and requires an explicit collection intent', async () => {
  const snap = (text) => '【本次消息快照】' + JSON.stringify({ messages: [{ messageId: '18', plain: text }] });
  const sniff = (text) => sniffExternalToolIntents(snap(text), { hasBridgeSessionAuth: true }).matchedTools;
  assert(sniff('收藏这张').has('qq_collect_sticker'));
  assert(!sniff('这是刚发来的梗图').has('qq_collect_sticker'));
  assert(!sniff('发个开心表情包').has('qq_sticker_note'));
  assert(sniff('给表情包写个备注').has('qq_sticker_note'));
  const calls = [];
  const common = {
    sessionKey: 'qq:group:101', boundToken: 'mock-session',
    fetchImpl: async (url, init) => { calls.push([new URL(url), init]); return Response.json({ ok: true }); },
    bridgeControlUrl: 'http://localhost:3120',
  };
  const noWrite = buildDefaultExternalChatToolset({ ...common, intentFilter: sniff('这是刚发来的梗图') });
  assert.equal((await noWrite.executeToolCall('qq_collect_sticker', { messageId: 18 })).ok, false);
  const tools = buildDefaultExternalChatToolset({ ...common });
  await tools.executeToolCall('qq_list_stickers', { query: '抱抱' });
  assert.equal(calls[0][0].pathname, '/api/socialV2/sticker-list');
  assert.equal(calls[0][0].searchParams.get('query'), '抱抱');
  await tools.executeToolCall('qq_collect_sticker', { messageId: 18, key: 'qq:group:99', usage: '安慰', imageUrl: 'https://example.com/not-used' });
  assert.equal(calls[1][1].headers['x-agent-token'], 'mock-session');
  assert.equal(calls[1][1].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[1][1].body), { key: 'qq:group:101', messageId: '18', usage: '安慰' });
  await tools.executeToolCall('qq_sticker_note', { stickerId: 's', note: '收到', token: 'not-used' });
  assert.deepEqual(JSON.parse(calls[2][1].body), { key: 'qq:group:101', stickerId: 's', note: '收到' });
  const remote = buildDefaultExternalChatToolset({ ...common, bridgeControlUrl: 'https://example.org' });
  await assert.rejects(remote.executeToolCall('qq_collect_sticker', { messageId: 18 }), /本机桥接/);
  const bili = buildDefaultExternalChatToolset({ ...common, sessionKey: 'bili-dm:202' });
  assert(!bili.tools.some((t) => t.name.startsWith('qq_')));
  assert.equal((await bili.executeToolCall('qq_collect_sticker', { messageId: 18 })).ok, false);
  assert.equal(calls.length, 3);
});

test('auto tagging fills missing use without replacing existing notes and tags', async () => {
  const entry = { id: 'fav-hug', localNote: '张开双臂求抱抱', tags: ['贴贴', '猫娘'], usage: '   ' };
  const complete = { id: 'done', localNote: '已有备注', tags: ['甲', '乙'], usage: '已有用途' };
  const res = await runStickerBatchAutoTag({ entries: [complete, entry] });
  assert.equal(res.updatedCount, 1);
  assert.equal(entry.localNote, '张开双臂求抱抱');
  assert.deepEqual(entry.tags, ['贴贴', '猫娘']);
  assert.match(entry.usage, /安慰/);
  assert.equal(complete.usage, '已有用途');
});

test('QQ favorites get reserved slots after filtering, and use participates in contextual selection', () => {
  const group = 'qq:group:101';
  const entries = Array.from({ length: 30 }, (_, i) => ({ id: 'local:custom/' + i, pack: 'custom' }));
  const personal = { id: 'global-fav', pack: 'qq', source: 'qq', useCount: 5 };
  const sameRoom = { id: 'scoped-fav', pack: 'qq', source: 'qq', collectedScope: group, useCount: 7, usage: '适合庆祝乔迁新居' };
  const otherRoom = { id: 'keep-private', pack: 'qq', source: 'qq', collectedScope: 'qq:private:202' };
  const context = buildStickerContext([...entries, personal, sameRoom, otherRoom], 8, group, { rng: () => 0 });
  assert.match(context, /global-fav/);
  assert.match(context, /scoped-fav/);
  assert.doesNotMatch(context, /keep-private/);
  const pick = pickContextualAutoSticker({
    config: { groupAutoStickerProb: 1 },
    stickerEntries: [...entries, sameRoom, otherRoom],
    currentKey: group,
    replyText: '庆祝乔迁新居',
    rng: () => 0,
  });
  assert.equal(pick?.id, 'scoped-fav');
});
