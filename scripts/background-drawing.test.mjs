// Offline route-to-OneBot checks. Never spawn a model or connect to QQ.
import { test } from 'node:test';
import { ImageRateLimitError } from '../src/image-send-limits.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createSocialV2MediaRoutes } from '../src/routes/social-v2-media.js';
import { createMediaAndVoiceActions } from '../src/bridge/v2-media-and-voice-actions.js';
import { createBurstAndV2Sender } from '../src/bridge/burst-and-v2-sender.js';
import { createBackgroundDrawings, pendingDrawingHint } from '../src/bridge/background-drawing.js';
import { registerExtendedMediaTools } from '../src/onebot-mcp/extended-agent-tools.js';
import { canonicalPlatformSessionKey } from '../src/platform-key.js';
import { createRefImageStore } from '../src/ref-image-lib.js';
import { createWakeMediaHints } from '../src/bridge/v5-wake-media-hints.js';
import { runStudioChain } from '../src/v5/studio-fallback.js';
import { usesBackgroundDrawing } from '../src/v5/ref-image-settings.js';

const A = 'qq:group:101', B = 'qq:group:202', DM = 'qq:private:303';
const apiPath = '/api/socialV2/codex-generate-image';
const img = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const part = (call, name) => call?.message.find(v => v.type === name)?.data;
async function until(predicate, tag = '') {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await wait(8);
  }
  assert.fail('Did not observe ' + tag);
}

function setup(t, { background = true, provider = 'codex' } = {}) {
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-draw-test-'));
  t.after(() => {
    assert.equal(path.dirname(ROOT), path.resolve(os.tmpdir()));
    assert.ok(path.basename(ROOT).startsWith('hakimi-draw-test-'));
    fs.rmSync(ROOT, { recursive: true, force: true });
  });
  const STATE_DIR = path.join(ROOT, 'state');
  fs.mkdirSync(STATE_DIR);
  const journal = path.join(STATE_DIR, 'background-drawings.json');
  const pending = () => JSON.parse(fs.readFileSync(journal, 'utf8'));
  const sent = [], calls = [], wakes = [], logs = [], released = [], busy = new Set();
  const sessions = {}, chains = new Map(), conversations = new Map(), v2TurnStartAt = new Map();
  for (const [n, key] of [A,B,DM].entries()) {
    sessions[key] = 'session-' + n;
    v2TurnStartAt.set(sessions[key], Date.now() - 100);
    conversations.set(key, { key, agentToken: 'fake-secret-' + n, sendTimes: [], seen: 1,
      unread: [{seq: 1, messageId: String(-50 - n)}, {seq: 2, messageId: '903'}], recentMessages: [] });
  }
  const cfg = { socialV2: { enabled: true, send: { maxImagesPerMinute: 2 } } };
  const socialV2 = { paused: false, conversations };
  const getSocialV2State = key => conversations.get(key);
  const bot = { async call(action, params) {
    sent.push({action, ...params});
    return { message_id: sent.length };
  }};
  const studio = { provider, backgroundDrawing: background };
  if (provider === 'comfyui') Object.assign(studio, { comfyuiBaseUrl: 'http://127.0.0.1:8188', comfyuiSteps: 17 });
  if (provider === 'openai-compat') Object.assign(studio, { apiBaseUrl: 'https://offline.invalid/v1', apiKey: 'placeholder', model: 'test' });
  const deps = {
    CODE_ROOT: ROOT,
    refImageStore:{ getStudioConfig: () => ({ ...studio }), matchByText: () => [], getSelfEntry: () => null },
    ROOT, STATE_DIR, cfg, socialV2, getSocialV2State, v2TurnStartAt, state:{ sessions },
    getCfg: () => cfg, getSocialV2: () => socialV2, getBotForKey: () => bot,
    sendChainFor: key => chains.get(key) || Promise.resolve(),
    rememberSendChain(key, chain) { chains.set(key, chain); return chain; },
    captureSendGuard: () => () => {}, log: (...args) => logs.push(args.join(' ')),
    canonicalV2Key: canonicalPlatformSessionKey, hasKnownTokenFragment: v => String(v).includes('fake-secret'),
    escapeCqText: v => v, redactKnownTokensOnly: v => v, MAX_MEDIA_BYTES: 1024 * 1024,
    sleep: async () => {}, randInt: () => 0, isOwnerChatSessionKey: () => false,
    trySendGroupForward: async () => false, rememberSelfSentMessageId: () => {},
    botPermissions: {
      evaluate: () => ({allowed:true, reservation:'mock'}),
      releaseImageQuota: entry => released.push(entry.sessionKey),
    },
    saveSocialV2State() {},
  };
  const ctx = {
    ...deps, ...createMediaAndVoiceActions(deps), ...createBurstAndV2Sender(deps),
    currentMode:'reserved2', dshReady: true, selfUserId:'1234', readThroughSeqV2: st => st.seen,
    agentTokenOk: (k, tok) => getSocialV2State(k)?.agentToken === tok, v2SessionAllowed: () => true,
    v2ToolEnabled: () => true, modeAllowed: () => true, shouldBlockSilentReply: () => false,
    recordSentMessagesV2(key, rows) {
      for (const plain of rows) getSocialV2State(key).recentMessages.push({isSelf:true, time:Date.now(), plain});
    },
    appendActivity() {}, buildV2TargetTokenHeader: (key, token) => key + ' ' + token + '\n',
    isConversationBusyV2: key => busy.has(key),
    deliverPrompt: async (key,prompt,opts) => { wakes.push({key,prompt,opts}); return {ok:true}; },
    findMessageMedia: () => [], resolveReplyInfo: async () => null,
  };
  async function render(engine, args, cli) {
    const waitFor = Promise.withResolvers();
    const outputPath = path.join(args.outputDir, 'mock-' + calls.length + '.png');
    calls.push({...waitFor, args, outputPath, engine, cli});
    await waitFor.promise;
    fs.mkdirSync(args.outputDir, {recursive:true});
    fs.writeFileSync(outputPath, img);
    return {outputPath, elapsedMs: 500, bytes: img.length, engine};
  }
  const route = createSocialV2MediaRoutes(ctx, {
    drawingOptions: { retryMs: 8 },
    renderers: {
      studio: (config, args, active, read, cli) => runStudioChain(config, name => render(name, args, cli), active),
      openai: args => render('openai-compat', args),
      comfy: args => render('comfyui', args),
    },
  });
  async function submit(key = A, extra = {}, token = getSocialV2State(key).agentToken) {
    let resp;
    const handled = await route({method:'POST', headers:{'x-agent-token':token}}, {},
      new URL(apiPath, 'http://offline.invalid'), {
        readBody: async () => ({key,prompt:'offline drawing', ...extra}),
        sendJson(data, status = 200) { resp = {status, ...data}; },
      });
    assert.equal(handled, true);
    return resp;
  }
  const done = () => until(() => !pending().length, 'job cleanup ' + logs.join('|'));
  return { ctx, studio, submit, sent, calls, wakes, busy, pending, released, logs, bot, done, journal,
    st: getSocialV2State, hint: (k=A) => pendingDrawingHint(getSocialV2State(k)) };
}

test('studio switch defaults off, persists, and survives partial saves without clearing credentials', t => {
  const h = setup(t);
  const reopen = () => createRefImageStore({rootDir:h.ctx.ROOT});
  assert.equal(reopen().getStudioConfig().backgroundDrawing, false);
  const cfg = reopen().updateStudioConfig({provider:'openai-compat', backgroundDrawing:true, apiKey:'placeholder'});
  assert.equal(cfg.apiKey, '');
  assert.equal(usesBackgroundDrawing(cfg, A), true);
  assert.equal(usesBackgroundDrawing(cfg, 'wechat:private:101'), false);
  assert.equal(usesBackgroundDrawing(cfg, 'qq:group:0'), false);
  const legacy = platform => ({ resolveSessionPlatform: () => ({ok: !!platform, platform}) });
  assert.equal(usesBackgroundDrawing(cfg, 'group:101', legacy('qq')), true);
  assert.equal(usesBackgroundDrawing(cfg, 'group:101', legacy('wechat')), false);
  assert.equal(usesBackgroundDrawing(cfg, 'group:101', legacy('')), false);
  assert.equal(usesBackgroundDrawing(cfg, 'group:101'), false);
  assert.equal(reopen().updateStudioConfig({autoSelfRefInImages:false}).backgroundDrawing, true);
  assert.equal(reopen().getStudioConfig().apiKey, 'placeholder');
  reopen().updateStudioConfig({backgroundDrawing:false});
  assert.equal(reopen().getStudioConfig().backgroundDrawing, false);
  assert.equal(reopen().updateStudioConfig({backgroundDrawing:'true'}).backgroundDrawing, false);
});

for (const provider of ['agy-native', 'codex', 'vertex-gemini', 'openai-compat', 'comfyui']) {
  test(`studio ${provider}: background uses the selected provider and the next request respects hot disable`, async t => {
    const h = setup(t, {provider});
    h.ctx.cfg.agy = {backendMode:'agy-cli'};
    const receipt = await h.submit(A, {caption:'画好了'});
    assert.equal(receipt.queued,true);
    assert.doesNotMatch(JSON.stringify(h.pending()), /placeholder|offline.invalid|画好了/);
    await until(() => h.calls.length);
    assert.equal(h.calls[0].engine,provider);
    assert.equal(h.calls[0].args.timeoutMs, 600_000);
    if (provider === 'agy-native') assert.equal(h.calls[0].cli.root, h.ctx.ROOT);
    if (provider === 'comfyui') assert.equal(h.calls[0].args.steps, 17);
    if (provider === 'openai-compat') assert.equal(h.calls[0].args.authToken, h.studio.apiKey);
    h.studio.backgroundDrawing = false;
    h.calls[0].resolve();
    await h.done();
    assert.equal(h.sent.length,3);
    assert.equal(part(h.sent[2],'text').text,'画好了');
    assert.equal(h.wakes.length,0);
    const second = h.submit(A, {prompt:'second job',startMessage:'只在后台发送'});
    await until(() => h.calls.length === 2);
    assert.equal(h.hint(),'');
    assert.equal(h.sent.length,3);
    assert.equal(h.calls[1].args.timeoutMs, provider === 'comfyui' ? 180_000 : 160_000);
    h.calls[1].resolve();
    const result = await second;
    assert.equal(result.queued,undefined);
    assert.equal(result.messageId,4);
  });
}

test('AGY drawing is independent of Codex chat and honors desktop-only AGY', async t => {
  const h = setup(t, {provider:'agy-native'});
  h.ctx.cfg.agy = {backendMode:'codex-cli'};
  await h.submit();
  await until(() => h.calls.length);
  assert.equal(h.calls[0].engine, 'agy-native');
  assert.equal(h.calls[0].cli.root, h.ctx.ROOT);
  h.calls[0].resolve();
  await h.done();
  h.ctx.cfg.agy = {backendMode:'client-ls'};
  await h.submit(B);
  await until(() => h.calls.length === 2);
  assert.equal(h.calls[1].engine, 'agy-native');
  assert.equal(h.calls[1].cli, undefined);
  h.calls[1].resolve();
  await h.done();
});

test('only the configured fallback can retry a background render, with one announcement and one image', async t => {
  const h = setup(t, {provider:'agy-native'});
  h.studio.fallbackCli = true;
  await h.submit();
  await until(() => h.calls.length);
  h.calls[0].reject(new Error('503'));
  await until(() => h.calls.length === 2);
  assert.deepEqual(h.calls.map(c => c.engine),['agy-native','codex']);
  h.calls[1].resolve();
  await h.done();
  assert.equal(h.sent.length,2);
  assert.equal(h.wakes.length,0);
});

test('incomplete API configuration and revoked endpoints do not silently dispatch elsewhere', async t => {
  const h = setup(t, {provider:'openai-compat'});
  h.studio.apiKey = '';
  assert.equal((await h.submit()).status,400);
  assert.equal(h.sent.length,0);
  h.studio.apiKey = 'placeholder';
  h.ctx.findMessageMedia = () => [{kind:'image'}];
  h.ctx.fetchMediaData = async () => {
    h.studio.apiBaseUrl = 'https://changed.invalid';
    return [{mimeType:'image/png',data:img.toString('base64')}];
  };
  assert.equal((await h.submit(A, {referenceMessageIds:['111']})).queued,true);
  await h.done();
  assert.equal(h.calls.length,0);
  assert.equal(h.wakes.length,1);
  assert.deepEqual(h.released,[A]);
});

test('native AGY with matching references uses just the studio tool when the switch is on', t => {
  const h = setup(t, {provider:'agy-native'});
  const st = h.st(A);
  const request = '帮我画一张小狗的图片';
  st.unread = [{text:request, plain:request, userId:'9', messageId:'1', seq:1}];
  const build = createWakeMediaHints({
    ...h.ctx, resolveSessionRole: () => '测试角色', getVisibleStickerEntries: () => [],
    agyDailySchedule: {getActiveStudioLinkText: () => ''},
  }, () => false, () => ({isAgyNativeStudio:true}));
  h.ctx.refImageStore.matchByText = () => [{id: 'dog',name:'dog',filePath:'/fake/illustration.png'}];
  const wake = () => build({key:A, reason:'atMention', st, scopedSt:st, contextQuery:request, triggerUserId:'9'});
  const on = wake();
  assert.match(on.imageGenLine, /qq_codex_generate_image.*startMessage.*queued/);
  assert.match(on.refImageLine,/工作室参考图/);
  assert.doesNotMatch(on.refImageLine,/ImagePaths|invoke_subagent|\/fake\//);
  h.studio.backgroundDrawing = false;
  const off = wake();
  assert.match(off.imageGenLine,/AGY 原生生图/);
  assert.match(off.refImageLine,/ImagePaths/);
  h.studio.backgroundDrawing = true;
  h.ctx.refImageStore.imagegenGuard = {isSessionWhitelisted:() => ({allowed:false})};
  assert.match(wake().imageGenLine,/生图限制/);
});

test('synchronous Codex rendering stays below the MCP deadline', async t => {
  const h = setup(t, { background: false });
  const result = h.submit();
  await until(() => h.calls.length === 1);
  h.calls[0].resolve();
  const response = await result;
  assert.equal(response.ok, true);
  assert.equal(response.queued, undefined);
  assert.equal(response.messageId, 1);
  assert.equal(h.sent.length, 1);
  assert.equal(fs.existsSync(h.journal), false);
  assert.equal(h.calls[0].args.timeoutMs, 160_000);
});

test('queues once, says one line and allows same-group chat before the renderer finishes', {timeout:5000}, async t => {
  const h = setup(t);
  const body = { startMessage:'等我画只猫！', atUserId: '77' };
  const first = await h.submit(A, body);
  assert.ok(first.queued && first.jobId, JSON.stringify(first));
  assert.equal(first.messageId, undefined);
  assert.equal((await h.submit(A, body)).jobId, first.jobId);
  await until(() => h.calls.length, 'render: ' + h.logs.join('|'));
  assert.equal(h.calls.length, 1);
  assert.equal(h.sent.length, 1);
  assert.equal(part(h.sent[0], 'text').text, body.startMessage);
  assert.equal(part(h.sent[0], 'reply').id, '-50');
  assert.match(h.hint(), /1 张图正在后台画/);
  assert.equal(h.hint(B), '');
  assert.doesNotMatch(JSON.stringify(h.pending()), /offline drawing|fake-secret|等我画/);
  h.st(A).agentToken = 'new-turn';
  h.st(A).seen = 2;
  h.st(A).unread = [];
  h.ctx.v2TurnStartAt.set(h.ctx.state.sessions[A], Date.now());
  await h.ctx.sendMessagesV2(A, ['在呢，什么事'], [], '903');
  assert.equal(part(h.sent[1], 'text').text, '在呢，什么事');
  h.calls[0].resolve();
  await h.done();
  assert.equal(h.sent.length, 3);
  assert.equal(h.sent[2].group_id, 101);
  assert.equal(part(h.sent[2], 'at').qq, '77');
  assert.equal(part(h.sent[2], 'reply').id, '-50');
  assert.ok(part(h.sent[2], 'image'));
  assert.equal(h.wakes.length, 0);
  assert.equal(h.hint(), '');
  assert.equal(fs.existsSync(h.calls[0].outputPath), false);
  assert.deepEqual(h.released, []);
});

test('failure waits for a busy group, briefly offline bridge and pause, then wakes only that conversation', async t => {
  const h = setup(t);
  h.busy.add(A);
  const first = await h.submit();
  assert.ok(first.queued);
  await until(() => h.calls.length, 'first render');
  h.calls[0].reject(new Error('timeout /fake/path/secret <cat-reply>raw diagnostic</cat-reply>'));
  await until(() => h.pending()[0]?.failure, 'journalled failure');
  await wait(30);
  assert.equal(h.wakes.length, 0);
  h.ctx.dshReady = false;
  h.busy.clear();
  await wait(30);
  assert.equal(h.wakes.length, 0);
  h.ctx.socialV2.paused = true;
  h.ctx.dshReady = true;
  await wait(30);
  assert.equal(h.wakes.length, 0);
  h.ctx.socialV2.paused = false;
  await h.done();
  assert.equal(h.wakes.length, 1);
  const { key, prompt, opts } = h.wakes[0];
  assert.equal(key, A);
  assert.match(prompt, /原请求消息 ID -50.*超时/);
  assert.doesNotMatch(prompt, /fake\/path|raw diagnostic|offline drawing/);
  assert.equal(opts.beforeDispatch(), true);
  assert.equal(h.sent.length, 1);
  assert.match(part(h.sent[0], 'text').text, /开画/);
  assert.equal(h.hint(), '');
  assert.deepEqual(h.released, [A]);
});

test('disableAutoRef keeps explicit library IDs alongside message images without matching the prompt or self', async t => {
  const h = setup(t);
  const seen = [];
  h.ctx.findMessageMedia = () => [{kind:'image'}];
  h.ctx.fetchMediaData = async () => [{mimeType:'image/png', data: Buffer.from('chat-ref').toString('base64')}];
  h.ctx.refImageStore.getSelfEntry = () => ({id:'unwanted-self'});
  h.ctx.refImageStore.matchByText = (text, opts) => {
    seen.push({ text, ...opts });
    return opts.explicitIds.map(id => ({id, name:id}));
  };
  h.ctx.refImageStore.readFileBuffer = id => ({ buffer: Buffer.from(id) });
  h.st(A).recentMessages.push({ plain:'画一下猫猫现在的穿搭' });
  const receipt = await h.submit(A, { prompt:'猫猫头像', disableAutoRef:true, referenceTagIds:[' chosen '], referenceMessageIds:['123'] });
  assert.equal(receipt.queued, true);
  await until(() => h.calls.length === 1);
  h.calls[0].resolve();
  await h.done();
  assert.deepEqual(seen, [{text:'', maxCount:2, explicitIds:['chosen']}]);
  assert.deepEqual(h.calls[0].args.referenceImages.map(r => r.buffer.toString()), ['chat-ref','chosen']);
  assert.equal(h.wakes.length, 0);
});

test('reverse completions preserve group, references, reply and @; DM is silent on start', async t => {
  const h = setup(t);
  h.ctx.findMessageMedia = (key, id) => [{kind:'image', source: key + '/' + id}];
  h.ctx.fetchMediaData = async ([m]) => [{mimeType:'image/png', data: Buffer.from(m.source).toString('base64')}];
  for (const [key, id] of [[A,1],[B,2],[DM,3]]) {
    const r = await h.submit(key, {referenceMessageIds:[id], replyToMessageId:String(501+id)});
    assert.equal(r.queued,true);
    await until(() => h.calls.length === id);
    assert.equal(h.calls.at(-1).args.timeoutMs, 600_000);
    assert.equal(h.calls.at(-1).args.referenceImages[0].buffer.toString(), key + '/' + id);
  }
  assert.equal(h.sent.length, 2);
  for (const i of [2,1,0]) {
    h.calls[i].resolve();
    await until(() => h.sent.length === 5-i);
    assert.equal(h.sent.at(-1).group_id ?? h.sent.at(-1).user_id, (i+1)*101);
    assert.equal(part(h.sent.at(-1), 'reply').id, String(502+i));
    assert.ok(part(h.sent.at(-1),'image'));
  }
  await h.done();
  assert.equal(h.wakes.length, 0);
});

test('denied or rate-limited jobs never start; failed jobs release slots for a new request', async t => {
  const h = setup(t);
  assert.equal((await h.submit(A, {}, 'bad')).status, 403);
  assert.equal((await h.submit(A, {replyToMessageId:'nope'})).status, 400);
  assert.equal((await h.submit(A, {atUserId:'all'})).status, 400);
  const evaluate = h.ctx.botPermissions.evaluate;
  h.ctx.botPermissions.evaluate = () => ({allowed:false, reason:'disabled'});
  assert.equal((await h.submit()).status, 403);
  assert.equal(h.sent.length + h.calls.length, 0);
  h.ctx.botPermissions.evaluate = evaluate;
  for (const id of ['1','2']) assert.equal((await h.submit(A, {replyToMessageId:id})).queued, true);
  await until(() => h.calls.length === 2);
  const before = h.sent.length;
  assert.equal((await h.submit(A, {replyToMessageId:'3'})).status, 429);
  assert.equal(h.sent.length, before);
  assert.equal(h.calls.length, 2);
  h.calls[0].reject(new Error('未检测到 Codex'));
  await until(() => h.wakes.length === 1);
  assert.match(h.wakes[0].prompt, /没能启动/);
  assert.equal((await h.submit(A, {replyToMessageId:'3'})).queued, true);
  await until(() => h.calls.length === 3);
  h.calls[1].resolve();
  h.calls[2].resolve();
  await h.done();
  assert.equal(h.sent.filter(m => part(m,'image')).length, 2);
  assert.equal((await h.submit(A, {replyToMessageId:'4'})).status, 429);
  assert.deepEqual(h.released,[A]);
});

test('late group and studio permission changes cancel delivery without charging the next speaker', async t => {
  for (const deny of ['image','at','studio']) {
    const h = setup(t);
    let allowed = true, charges = 0, refunds = 0;
    h.st(A).unread[0].userId = '11';
    h.st(A).unread[1].userId = '22';
    const guard = {
      reserve({callerUserId}) {
        assert.equal(callerUserId,'11');
        charges++;
        return {allowed:true, reservation:{}};
      },
      rollback() { refunds++; },
      isSessionWhitelisted({callerUserId}) {
        assert.equal(callerUserId,'11');
        return {allowed: allowed || deny !== 'studio'};
      },
    };
    h.ctx.refImageStore.imagegenGuard = guard;
    h.ctx.botPermissions.resolveActionAllowed = () => ({allowed:allowed || deny !== 'image'});
    h.ctx.botPermissions.evaluate = ({action}) => ({allowed:allowed || deny !== 'at' || action !== 'atMention'});
    const req = {atUserId:'11'};
    const first = await h.submit(A,req);
    assert.equal(first.queued,true);
    assert.equal((await h.submit(A,req)).jobId,first.jobId);
    await until(() => h.calls.length);
    allowed = false;
    h.st(A).unread = [{seq:3, userId:'33', messageId:'42'}];
    h.calls[0].resolve();
    await h.done();
    assert.equal(h.sent.length,1);
    assert.equal(charges,1);
    assert.equal(refunds,1);
    assert.equal(h.wakes.length,1);
  }
});

test('missing reference wakes once and does not draw a replacement without the specified image', async t => {
  const h = setup(t);
  assert.equal((await h.submit(A, {referenceMessageIds:['404']})).queued, true);
  await h.done();
  assert.equal(h.calls.length, 0);
  assert.equal(h.sent.length, 1);
  assert.equal(h.wakes.length, 1);
  assert.match(h.wakes[0].prompt, /参考图/);
  assert.deepEqual(h.released,[A]);
});

test('new account or a removed group cannot receive a pending image or its notification', async t => {
  for (const replace of [
    ctx => ctx.selfUserId = '888',
    ctx => ctx.state.sessions[A] = 'other',
    ctx => ctx.v2SessionAllowed = () => false,
    ctx => ctx.currentMode = 'manual',
  ]) {
    const h = setup(t);
    await h.submit();
    await until(() => h.calls.length);
    replace(h.ctx);
    h.calls[0].resolve();
    await h.done();
    assert.equal(h.wakes.length, 0);
    assert.equal(h.sent.length, 1);
    assert.equal(fs.existsSync(h.calls[0].outputPath), false);
    assert.deepEqual(h.released,[A]);
  }
});

test('opening text goes through chat filtering and cannot duplicate a same-turn wait message', async t => {
  const h = setup(t);
  h.st(A).recentMessages.push({isSelf:true,time:Date.now(),plain:'我去画一张，稍等'});
  await h.submit(A);
  await h.submit(B, {startMessage:'[CQ:at,qq=all] || fake-secret'});
  await until(() => h.calls.length === 2);
  assert.equal(h.sent.length,1);
  assert.equal(h.sent[0].group_id,202);
  assert.match(part(h.sent[0],'text').text,/开画/);
  for (const c of h.calls) c.resolve();
  await h.done();
  assert.equal(h.wakes.length,0);
});

test('recovery never redraws or resends an uncertain send, and serializes a transient notification retry', async t => {
  const h = setup(t);
  fs.writeFileSync(h.journal, JSON.stringify([
    {id:'i', key:A, sid:'session-0', bot:'1234', phase:'generating', reply:'31'},
    {id:'j', key:B, sid:'session-1', bot:'1234', phase:'sending', reply:'32'},
    {id:'k', key:DM, sid:'session-2', bot:'1234', phase:'delivered', reply:'33'},
  ]));
  let offline = true;
  const deliver = h.ctx.deliverPrompt;
  h.ctx.deliverPrompt = (...args) => {
    if (offline) { offline = false; return {ok:false,transient:true}; }
    return deliver(...args);
  };
  createBackgroundDrawings(h.ctx, {retryMs: 8});
  await h.done();
  assert.equal(h.wakes.length,3);
  assert.match(h.wakes.find(w => w.key === DM).prompt,/33.*图片已经发出/);
  assert.match(h.wakes.find(w => w.key === A).prompt,/31.*中断/);
  assert.match(h.wakes.find(w => w.key === B).prompt,/32.*没有确认/);
  assert.equal(h.sent.length + h.calls.length, 0);
});

test('MCP tool returns the pending receipt and forwards only the drawing payload to the route', async t => {
  const h = setup(t);
  let draw;
  registerExtendedMediaTools({
    cfg:h.ctx.cfg, serializeModelData:JSON.stringify,
    server:{ tool(name,desc,schema,handler) {
      if (name === 'qq_codex_generate_image') draw = {desc,schema,handler};
    }},
    agentApiLongPoll:async (path, opts) => {
      assert.equal(path, apiPath);
      const payload = JSON.parse(opts.body);
      assert.ok(!('token' in payload));
      return h.submit(A,payload,opts.headers['x-agent-token']);
    },
  });
  assert.ok(draw.schema.startMessage);
  assert.match(draw.desc, /queued/);
  fs.mkdirSync(path.join(h.ctx.ROOT,'assets'));
  h.ctx.resolveSelfAvatarPath = () => path.join(h.ctx.ROOT,'assets','cat-avatar.png');
  fs.writeFileSync(h.ctx.resolveSelfAvatarPath(), img);
  const r = await draw.handler({key:A,token:h.st(A).agentToken,prompt:'draw a cat',startMessage:'这就给你画'});
  assert.equal(JSON.parse(r.content[0].text).queued,true);
  await until(() => h.calls.length || h.wakes.length);
  assert.equal(h.calls.length, 1, JSON.stringify([h.logs, h.sent]));
  assert.deepEqual(h.calls[0].args.referenceImages[0].buffer, img);
  assert.equal(part(h.sent[0],'text').text, '这就给你画');
  h.calls[0].resolve();
  await h.done();
});

test('unconfirmed QQ delivery is reported as uncertain without another image or chargeable render', async t => {
  for (const outcome of ['missing-id','timeout','rejected']) {
    const h = setup(t);
    await h.submit(A);
    await until(() => h.calls.length);
    let attempts = 0;
    h.bot.call = async () => {
      attempts++;
      if (outcome === 'missing-id') return {};
      if (outcome === 'rejected') throw Object.assign(new Error('rejected'), {retcode: 100});
      throw new Error('socket timeout');
    };
    h.calls[0].resolve();
    await h.done();
    assert.equal(h.wakes.length,1);
    assert.match(h.wakes[0].prompt, outcome === 'rejected' ? /发送失败/ : /没有确认回执/);
    assert.equal(attempts,1);
    assert.equal(h.calls.length,1);
    assert.equal(fs.existsSync(h.calls[0].outputPath),false);
  }
});

test('the last-moment permission check runs inside the QQ send chain and releases an unsent slot', async t => {
  const h = setup(t);
  await h.submit(A);
  await until(() => h.calls.length);
  const original = h.ctx.sendGeneratedImageV2;
  h.ctx.sendGeneratedImageV2 = (...args) => {
    const running = original(...args);
    h.ctx.v2ToolEnabled = name => name !== 'sendGeneratedImage';
    return running;
  };
  h.calls[0].resolve();
  await h.done();
  assert.equal(h.sent.length,1);
  assert.deepEqual(h.released,[A]);
  assert.equal(h.wakes.length,1);
  assert.match(h.wakes[0].prompt, /发送失败/);
});

test('an old engine notification cannot be dispatched with a rotated token', async t => {
  const h = setup(t);
  let checks = 0;
  h.ctx.deliverPrompt = async (key, prompt, opts) => {
    if (++checks === 1) {
      h.st(key).agentToken = 'replaced';
      assert.equal(opts.beforeDispatch(),false);
      return {skipped:true};
    }
    assert.equal(opts.beforeDispatch(),true);
    assert.ok(prompt.includes('replaced'));
    return {ok:true};
  };
  await h.submit(A);
  await until(() => h.calls.length);
  h.calls[0].reject(new Error('Codex 在 160s 内未能触发 image_gen 出图'));
  await h.done();
  assert.equal(checks,2);
  assert.ok(h.logs.some(line => line.includes('超时')));
});

test('implicit quote and quota follow the visible drawing request, not a later speaker', async t => {
  const h = setup(t);
  const st = h.st(A);
  h.ctx.cfg.ownerQQ = '33';
  st.unread = [
    {seq:1, messageId:'111', userId:'11', plain:'画一张日出'},
    {seq:2, messageId:'222', userId:'33', plain:'好的'},
    {seq:3, messageId:'333', userId:'33', plain:'画一张日落'},
  ];
  st.seen = 2;
  const reservations = [];
  h.ctx.refImageStore.imagegenGuard = {
    reserve(input) { reservations.push(input); return {allowed:true}; },
  };
  await h.submit();
  await until(() => h.calls.length);
  h.calls[0].resolve();
  await h.done();
  assert.equal(reservations[0].callerUserId, '11');
  assert.equal(reservations[0].isOwner, false);
  assert.deepEqual(h.sent.map(m => part(m, 'reply').id), ['111','111']);
  const explicit = await h.submit(A,{prompt:'explicit', replyToMessageId:'222'});
  assert.equal(explicit.queued,true);
  await until(() => h.calls.length === 2);
  h.calls[1].resolve();
  await h.done();
  assert.equal(reservations[1].callerUserId,'33');
  assert.equal(part(h.sent.at(-1),'reply').id,'222');
});

test('retry only an explicit pre-enqueue rejection, never a failure with unknown dispatch status', async t => {
  for (const code of ['PROMPT_QUEUE_FULL', 'ETIMEDOUT']) {
    const h = setup(t);
    let n = 0;
    h.ctx.deliverPrompt = async () => {
      if (++n === 1) throw Object.assign(new Error('dispatch failed'), {code});
      return {ok:true};
    };
    await h.submit();
    await until(() => h.calls.length);
    h.calls[0].reject(new Error('generation failed'));
    await h.done();
    assert.equal(n, code === 'PROMPT_QUEUE_FULL' ? 2 : 1);
    assert.equal(h.calls.length,1);
  }
});

test('a delivered image waiting for a caption stays deduplicated but uses only one budget slot', async t => {
  const h = setup(t);
  const gate = Promise.withResolvers();
  const send = h.ctx.sendMessagesV2;
  let waiting = false;
  h.ctx.sendMessagesV2 = async (key, messages, ...rest) => {
    if (messages[0] === 'caption') {
      waiting = true;
      await gate.promise;
    }
    return send(key, messages, ...rest);
  };
  const first = await h.submit(A, {caption:'caption'});
  await until(() => h.calls.length);
  h.calls[0].resolve();
  await until(() => waiting);
  let duplicate, next;
  try {
    assert.equal(h.pending()[0].phase, 'delivered');
    duplicate = await h.submit(A, {caption:'caption'});
    next = await h.submit(A, {prompt:'another image'});
  } finally { gate.resolve(); }
  assert.equal(duplicate.jobId, first.jobId);
  assert.equal(next.queued, true);
  await until(() => h.calls.length === 2);
  h.calls[1].resolve();
  await h.done();
  assert.equal(h.sent.filter(m => part(m,'image')).length, 2);
});

test('background rendering keeps the schedule reference advertised at wake even when the schedule changes', async t => {
  const h = setup(t, {provider:'agy-native'});
  const st = h.st(A);
  const request = '帮我画一张小狗的图片';
  st.unread = [{plain:request, userId:'9', messageId:'111', seq:1}];
  let tag = 'park';
  h.ctx.agyDailySchedule = {getActiveStudioLinkText: () => tag};
  const build = createWakeMediaHints({
    ...h.ctx, resolveSessionRole: () => '测试角色', getVisibleStickerEntries: () => [],
  }, () => false, () => ({isAgyNativeStudio:true}));
  h.ctx.refImageStore.matchByText = (text, {explicitIds = []}) =>
    ['park','beach'].filter(id => text.includes(id) || explicitIds.includes(id))
      .map(id => ({id, name:id, filePath:'/fake/' + id + '.png'}));
  h.ctx.refImageStore.readFileBuffer = async id => ({buffer: Buffer.from(id)});
  const on = build({key:A, reason:'atMention', st, scopedSt:st, contextQuery:request, triggerUserId:'9'});
  assert.match(on.refImageLine,/park/);
  tag = 'beach';
  await h.submit();
  await until(() => h.calls.length);
  h.calls[0].resolve();
  await h.done();
  assert.deepEqual(h.calls[0].args.referenceImages.map(x => x.buffer.toString()),['park']);
});

test('ordinary image sends honor a held drawing slot and its owner can still send', async t => {
  const h = setup(t);
  h.ctx.cfg.socialV2.send.maxImagesPerMinute = 1;
  await h.submit();
  await until(() => h.calls.length);
  assert.throws(() => h.ctx.checkImageBudget(A), ImageRateLimitError);
  assert.doesNotThrow(() => h.ctx.checkImageBudget(B));
  h.calls[0].resolve();
  await h.done();
  assert.ok(part(h.sent.at(-1),'image'));
  assert.equal(h.wakes.length,0);
  assert.throws(() => h.ctx.checkImageBudget(A), ImageRateLimitError);
});

test('a built-in avatar selected at wake survives a rewritten prompt without a self keyword', async t => {
  const h = setup(t);
  const avatar = path.join(h.ctx.ROOT, 'avatar.png');
  fs.writeFileSync(avatar, img);
  h.ctx.resolveSelfAvatarPath = () => avatar;
  const st = h.st(A);
  const request = '画一张你自己的头像';
  st.unread = [{plain:request, userId:'9', messageId:'111', seq:1}];
  const build = createWakeMediaHints({
    ...h.ctx, resolveSessionRole: () => '测试角色', getVisibleStickerEntries: () => [],
    agyDailySchedule: {getActiveStudioLinkText: () => ''},
  }, () => false, () => ({available:true}));
  const wake = build({key:A, reason:'atMention', st, scopedSt:st, contextQuery:request, triggerUserId:'9'});
  assert.equal(wake.turnRefs[0].id, '__builtin_self_avatar__');
  await h.submit(A,{prompt:'portrait in watercolor'});
  await until(() => h.calls.length);
  h.calls[0].resolve();
  await h.done();
  assert.deepEqual(h.calls[0].args.referenceImages.map(x => x.buffer), [img]);
  await h.submit(A,{prompt:'portrait without ref',disableAutoRef:true});
  await until(() => h.calls.length === 2);
  h.calls[1].resolve();
  await h.done();
  assert.equal(h.calls[1].args.referenceImages.length,0);
});
