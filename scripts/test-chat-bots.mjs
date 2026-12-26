import test from 'node:test';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { botConfigStore } from '../src/bot-credentials.js';
function fakeVault() {
  const entries = new Map();
  return file => ({
    getPassword: () => entries.get(file) ?? null,
    setPassword: value => entries.set(file, value),
    deleteCredential: () => entries.delete(file),
  });
}
import { settings, createChatBots, telegramMessage, discordMessage } from '../src/chat-bots.js';
import { createSharedMemoryAndGenericRoutes } from '../src/routes/shared-memory.js';
import { atomicWriteJson, readConfigObject } from '../src/bridge/bootstrap-fs-and-lock.js';

const token = '9:' + 'x'.repeat(30);
const tg = { enabled: true, token, groups: '-1', dm: true, users: '3' };
const dc = { ...tg, token: token.slice(2), groups: '1', guilds: '8' };

test('default off, deny empty allowlists, retain credentials only when requested', () => {
  assert.equal(settings('discord', {}).enabled, false);
  assert.throws(() => settings('telegram', { enabled: true, token }));
  assert.throws(() => settings('telegram', { ...tg, groups: '1' }));
  assert.equal(settings('telegram', { token: '' }, tg).token, token);
  assert.equal(settings('telegram', { clearToken: true }, tg).token, '');
});

test('platform events ignore bots, recognize direct mentions and preserve topics', () => {
  const m = { text: '/ask@cat hello', entities: [{ type: 'bot_command', offset: 0, length: 8 }],
    is_topic_message: true, message_thread_id: 42, chat: { type: 'supergroup', id: -1 }, from: { id: 3 } };
  const msg = telegramMessage(m, { id: 9, username: 'Cat' });
  assert.equal(msg.addressed, true);
  assert.equal(msg.thread, 42);
  assert.equal(telegramMessage({ ...m, from: { is_bot: true } }, {}), undefined);
  const d = { content: '<@!9> hello', author: { id: '3' }, guildId: '8', channelId: '1', mentions: {} };
  assert.equal(discordMessage(d, { id: '9' }).text, 'hello');
  assert.equal(discordMessage(d, { id: '9' }).addressed, true);
  assert.equal(discordMessage({ ...d, webhookId: '1' }, {}), undefined);
});

test('independent sessions, scoped access, deduplication and cancellation', async () => {
  const events = {}, sessions = [], sent = [];
  const listen = k => async (_, signal, receive) => { events[k] = receive; };
  const bots = createChatBots({ connect: { telegram: listen('t'), discord: listen('d') },
    reply: async m => { sessions.push(m.sessionKey); return { ok: true, replyText: m.text }; } });
  bots.apply('discord', settings('discord', dc));
  bots.apply('telegram', settings('telegram', tg));
  const m = { text: 'hi', id: 1, bot: 9, chat: '3', user: '3' };
  const send = s => sent.push(s);
  events.d({ ...m, user: '7' }, send);
  events.d({ ...m, group: true, addressed: true, chat: '1', guild: '7' }, send);
  events.t({ ...m, group: true, chat: -1 }, send);
  events.t(m, send);
  events.t(m, send);
  events.d(m, send);
  events.t({ ...m, group: true, chat: -1, thread: 42, addressed: true }, send);
  events.t({ ...m, id: 2, text: token }, send);
  await tick();
  assert.equal(sent.length, 3);
  assert.equal(new Set(sessions).size, 3);
  assert.match(sessions[2], /:42$/);
  events.d({ ...m, id: 3 }, send);
  bots.close();
  await tick();
  assert.equal(sent.length, 3);
});

test('admin API persists settings without returning tokens and rejects agent access', async t => {
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-bots-'));
  t.after(() => fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const scope = 'ext:bot~telegram:9:group:-1';
  let liveRates;
  const bots = { apply() {}, status: () => 'test', history: () => [{ sessionKey:scope, user:'3' }],
    setRates: (_, rates) => { liveRates = rates; } };
  const route = createSharedMemoryAndGenericRoutes({ ROOT, botEntry: fakeVault(), getCfg: () => ({}), atomicWriteJson,
    readConfigObject, genericAdapter: { bots } });
  async function request(method, headers = {}, body = tg, suffix = '') {
    let result;
    await route({ method, headers }, null, new URL('http://localhost/api/generic/admin/telegram' + suffix),
      { readBody: async () => body, sendJson: r => { result = r; } });
    assert.ok(!JSON.stringify(result).includes(token));
    return result;
  }
  assert.equal((await request('POST', { 'x-agent-token': 'x' })).ok, false);
  assert.equal((await request('POST')).config.hasToken, true);
  assert.equal((await request('GET')).config.enabled, true);
  const rate = { daily:2, passive:50 };
  const save = (scope, rate) => request('POST', {}, { scope, rate }, '/history');
  assert.equal((await save(scope+'/8', rate)).ok, false);
  assert.equal((await save(scope+'/3', rate)).ok, true);
  assert.ok(!fs.readFileSync(path.join(ROOT, 'state', 'telegram-bot.json'), 'utf8').includes(token));
  assert.deepEqual(liveRates[scope+'/3'], rate);
  assert.deepEqual((await request('POST', {}, { ...tg, token:'' })).config.rates, liveRates);
  assert.deepEqual((await save(scope+'/3', null)).rates, {});
  assert.equal((await request('POST', {}, { clearToken: true })).config.hasToken, false);
});

test('Discord client forwards text only to the original channel', async t => {
  const { Client, Events } = await import('discord.js');
  const sent = Promise.withResolvers();
  t.mock.method(Client.prototype, 'login', async function () {
    this.user = { id: '9', username: 'cat' };
    this.emit(Events.ClientReady);
    this.emit(Events.MessageCreate, {
      author: { id: '3', username: 'user' }, content: '<@9> hello', mentions: {}, id: '77',
      channelId: '1', guildId: '8', channel: { send: sent.resolve },
    });
  });
  const bots = createChatBots({ reply: async m => ({ ok: true, replyText: m.text }) });
  t.after(() => bots.close());
  bots.apply('discord', settings('discord', { ...dc, quote:true }));
  await tick();
  assert.match(bots.status('discord'), /cat/);
  assert.deepEqual(await sent.promise, { content: 'hello', reply:{ messageReference:'77', failIfNotExists:false } });
});

test('Telegram leaves existing Webhooks alone and sends replies in the original topic', async t => {
  const { Api } = await import('grammy');
  const sent = Promise.withResolvers();
  let count = 0, webhook = true;
  t.mock.method(Api.prototype, 'getMe', async () => ({ id: 9, username: 'cat' }));
  t.mock.method(Api.prototype, 'getWebhookInfo', async () => ({ url: webhook ? 'existing' : '' }));
  t.mock.method(Api.prototype, 'getUpdates', async (opts, signal) => {
    if (count++) return new Promise(resolve => signal.addEventListener('abort', () => resolve([])));
    return [{ update_id: 1, message: { message_id: 5, chat: { id: -1, type: 'supergroup' },
      text: 'hi', is_topic_message: true, message_thread_id: 22, from: { id: 3 },
      reply_to_message: { from: { id: 9 } } } }];
  });
  t.mock.method(Api.prototype, 'sendMessage', async (chat, text, opts) => sent.resolve([chat, text, opts]));
  const bots = createChatBots({ reply: async m => ({ ok: true, replyText: m.text }) });
  t.after(() => bots.close());
  bots.apply('telegram', settings('telegram', tg));
  await tick();
  assert.match(bots.status('telegram'), /Webhook/);
  assert.equal(count, 0);
  webhook = false;
  bots.apply('telegram', settings('telegram', { ...tg, quote:true }));
  assert.deepEqual(await sent.promise, [-1, 'hi', { message_thread_id: 22, reply_parameters:{ message_id:5, allow_sending_without_reply:true } }]);
});

test('assembled console exposes both standard tabs with disabled initial controls', async () => {
  const { assembleConsoleTemplate } = await import('../src/console-template-assembler.js');
  const html = assembleConsoleTemplate(new URL('../public/console.html', import.meta.url));
  for (const key of ['discord', 'telegram']) {
    const id = 'section-' + key + '-bot';
    assert.ok(!html.includes('data-jump-target="' + id + '"'));
    assert.ok(html.includes('data-view="' + key + '" class="nav-item"'));
    assert.ok(html.includes('id="' + id + '" data-page="' + key + '"'));
    const panel = html.split('<section id="' + id + '"')[1].split('</section>')[0];
    assert.match(panel, /<fieldset disabled/);
    assert.match(panel, /type="password"/);
    assert.ok(!panel.includes('data-dev-only'));
  }
});

test('bot thought events stay with the same session and turn', async () => {
  const { watchBotTurn } = await import('../src/chat-bots.js');
  const row = { thinking: '' };
  let receive;
  const close = watchBotTurn({ subscribeLive(fn) { receive = fn; return () => { receive = null; }; } }, 'a', row);
  receive({ type: 'turn_start', sessionId: 'a', turnId: 'one', model: 'test' });
  for (const [sessionId, turnId, delta] of [['a','one','A'], ['b','one','B'], ['a','two','C'], ['a','one','D']])
    receive({ type: 'thinking_delta', sessionId, turnId, delta });
  assert.deepEqual(row, { thinking: 'AD', model: 'test' });
  close();
  assert.equal(receive, null);
});

test('async previews match their own bubbles, do not gate replies, and reset on stop', async () => {
  let receive;
  const predictions = [], sent = [];
  const bots = createChatBots({
    connect: { telegram: async (_, signal, fn) => { receive = fn; } },
    predict: ({ recentMessages }) => {
      const p = Promise.withResolvers();
      predictions.push({ ...p, recentMessages });
      return p.promise;
    },
    reply: async ({ row }) => {
      row.thinking = 'test ' + token;
      return { ok: true, replyText: 'reply' };
    },
  });
  bots.apply('telegram', settings('telegram', { ...tg, preview: true }));
  for (const id of [1, 2]) receive({ text: 'msg' + id, user: '3', bot: 9, chat: id, id }, text => sent.push(text));
  await tick();
  assert.deepEqual(sent, ['reply', 'reply']);
  assert.deepEqual(predictions[1].recentMessages, []);
  predictions[1].resolve({ speak: false, confidence: 0.8, reason: 'second' });
  predictions[0].resolve({ speak: true, confidence: 0.9, reason: 'first' });
  await tick();
  const rows = bots.history('telegram');
  assert.match(rows[0].prediction, /90%.*first/);
  assert.match(rows[1].prediction, /80%.*second/);
  assert.ok(!JSON.stringify(rows).includes(token));
  assert.deepEqual(bots.history('discord'), []);
  bots.close();
  assert.deepEqual(bots.history('telegram'), []);
});

test('console shows the matching preview on the left and reply trace on the right', async () => {
  const vm = await import('node:vm');
  const source = readConsoleViewSource('bot-chat');
  const rows = [1, 2].map(n => ({ sessionKey: 'ext:bot~discord:1:dm:' + n, sender: 'user' + n,
    time: 0, text: '<img>', prediction: 'preview' + n, answer: 'answer' + n, thinking: 'think' + n }));
  const elements = new Map();
  class Element {
    children = []; dataset = {}; style = {}; value = '';
    append(...children) {
      for (const child of children) {
        child.remove();
        child.parent = this;
        this.children.push(child);
      }
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
    }
    before() {}
    replaceChildren() { this.children = []; }
    setAttribute(key, value) { this[key] = value; }
    querySelector(key) {
      if (key === '.bc-pop') return null;
      if (!elements.has(key)) elements.set(key, new Element());
      return elements.get(key);
    }
  }
  const panel = new Element();
  const context = { panel, document: { createElement: () => new Element() }, api: async () => ({ ok:true, rows, rates:{} }) };
  await vm.runInNewContext(source.slice(source.indexOf('async function renderBotHistory')) + '\nrenderBotHistory(panel,"")', context);
  const log = elements.get('.bc-log');
  const bubble = i => log.children[i].children[1].children[1].children;
  assert.equal(log.children.length, 3);
  assert.match(bubble(1)[1].textContent, /preview1/);
  assert.match(bubble(2)[1].textContent, /think1/);
  assert.match(log.children[2].className, /bc-out/);
  elements.get('aside div').children[1].onclick();
  assert.match(bubble(2)[0].textContent, /answer2/);
  elements.get('input').value = 'user2';
  elements.get('input').oninput();
  assert.equal(elements.get('aside div').children.length, 1);
  elements.get('input').value = '';
  rows.splice(0, rows.length, ...Array.from({length: 45}, (_, i) => ({ ...rows[1], answer: 'round' + i })));
  await vm.runInNewContext('renderBotHistory(panel,"")', context);
  assert.equal(log.children.length, 61);
  assert.equal(bubble(3)[0].textContent, 'round25');
  log.children[0].onclick();
  assert.equal(log.children.length, 121);
  log.children[0].onclick();
  assert.equal(log.children.length, 135);
  assert.equal(bubble(2)[0].textContent, 'round0');
  assert.equal(bubble(134)[0].textContent, 'round44');
});

test('group and member overrides, directed bypass, idle follow-up and daily cap', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 0, 2, 10).getTime() });
  const key = 'ext:bot~telegram:9:group:-1';
  const rates = { [key]: { daily:1, passive:0 }, [key+'/3']: { daily:0, passive:100 } };
  assert.throws(() => settings('telegram', { ...tg, rates: { [key]:{daily:25, passive:50} } }));
  let receive;
  const sent = [];
  const bots = createChatBots({ connect: { telegram: async (_, signal, fn) => { receive = fn; } },
    reply: async m => ({ ok:true, replyText:m.proactive ? '主动' : '回复' }) });
  t.after(() => bots.close());
  bots.apply('telegram', settings('telegram', { ...tg, mention:false, rates }));
  function message(id, user, addressed=false) {
    receive({ text:'hello', group:true, bot:9, chat:-1, user, id, addressed }, s => sent.push(s));
  }
  message(1, 2);
  message(2, 3);
  message(3, 2, true);
  await tick();
  assert.deepEqual(sent, ['回复','回复']);
  t.mock.timers.tick(3600000);
  await tick();
  assert.equal(sent.at(-1), '主动');
  message(4, 2, true);
  await tick();
  t.mock.timers.tick(3600000);
  await tick();
  assert.equal(sent.filter(v => v === '主动').length, 1);
  bots.setRates('telegram', {});
  message(5, 2);
  await tick();
  assert.equal(sent.length, 5);
});

test('bounded image loading validates host, byte size, format and avatar conversion', async () => {
  const { botImage } = await import('../src/bot-images.js');
  const png = fs.readFileSync(new URL('../assets/cat-avatar.png', import.meta.url));
  const url = 'https://cdn.discordapp.com/attachments/example.png';
  const load = (body, avatar=false, href=url) => botImage(href, {}, undefined, avatar, async () => new Response(body));
  assert.equal((await load(png)).mediaType, 'image/png');
  assert.match(await load(fs.readFileSync(new URL('../assets/author-avatar.jpg', import.meta.url)), true), /^data:image\/jpeg;base64,/);
  await assert.rejects(load(png, false, 'https://example.org/photo'));
  await assert.rejects(load('<svg></svg>'));
  await assert.rejects(load(Buffer.alloc(131073), true));
  await assert.rejects(load(Buffer.alloc(4194305)));
});

test('photo opt-in retains Telegram mentions, ignores oversized and unsupported Discord files', () => {
  const m = { photo:[{file_id:'small'}, {file_id:'big',file_size:5000000}], caption:'@cat hi',
    caption_entities:[{type:'mention',offset:0,length:4}], from:{id:3}, chat:{id:-1,type:'group'} };
  const bot = { id:9, username:'cat' };
  assert.equal(telegramMessage(m, bot), undefined);
  assert.equal(telegramMessage(m, bot, true).photo, 'small');
  assert.equal(telegramMessage(m, bot, true).addressed, true);
  const d = { content:'', author:{id:'3'}, mentions:{}, attachments:[{ contentType:'image/jpeg', size:100 }] };
  assert.equal(discordMessage(d, bot), undefined);
  assert.equal(typeof discordMessage(d, bot, true).loadImage, 'function');
  d.attachments[0].contentType = 'image/svg+xml';
  assert.equal(discordMessage(d, bot, true), undefined);
});

test('only authorized users load media, avatar requests share a cache and stop clears it', async () => {
  let receive, photos=0, images=0;
  const bots = createChatBots({ connect:{ telegram:async (_, signal, fn) => {
    receive=fn;
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once:true }));
  } },
    reply: async m => { await m.loadImage(); return {ok:true, silent:true}; } });
  const config = settings('telegram', { ...tg, images:true });
  bots.apply('telegram', config);
  const message = { bot:9, id:1, text:'[图片]', chat:3, user:4,
    avatar: async () => { photos++; return 'photo'; }, loadImage: async () => { images++; } };
  receive(message);
  assert.equal(await bots.avatar('telegram','4'), '');
  receive({...message, user:3});
  await tick();
  await Promise.all([bots.avatar('telegram','3'),bots.avatar('telegram','3')]);
  assert.equal(images, 1);
  assert.equal(photos, 1);
  bots.apply('telegram', { ...config, preview:true, quote:true, images:false });
  assert.equal(bots.history('telegram').length, 1);
  assert.equal(bots.history('telegram')[0].loadImage, undefined);
  bots.close();
  assert.equal(await bots.avatar('telegram','3'), '');
});

test('daily quota survives restart and incoming traffic cancels a pending proactive send', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:new Date(2026,1,5,10).getTime()});
  const key='ext:bot~telegram:9:group:-1';
  const config=settings('telegram',{...tg,rates:{[key]:{daily:1,passive:100}}});
  let stored={}, receive, attempts=0;
  const ready=Promise.withResolvers(), sent=[];
  function start(){
    const bots=createChatBots({ loadQuota:()=>structuredClone(stored), saveQuota:q=>{stored=structuredClone(q);},
      connect:{telegram:async (_,signal,fn)=>{receive=fn;}},
      reply:async m=>{ if(!m.proactive) return {ok:true,silent:true}; attempts++; await ready.promise; return {ok:true,replyText:'hello'}; } });
    bots.apply('telegram',config);
    return bots;
  }
  const m={bot:9,chat:-1,group:true,user:3,text:'hi',addressed:true,id:1};
  const send=text=>sent.push(text);
  let bots=start();
  receive(m,send);
  await tick();
  t.mock.timers.tick(3600000);
  await tick();
  receive({...m,id:2,addressed:false},send);
  ready.resolve();
  await tick();
  assert.deepEqual(sent,[]);
  bots.close();
  bots=start();
  receive({...m,id:3},send);
  await tick();
  t.mock.timers.tick(3600000);
  await tick();
  assert.equal(attempts,1);
  bots.close();
});

test('opt-in restart restores redacted text only and changing access removes the archive', async t => {
  const {botHistoryStore}=await import('../src/bot-history.js');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bot-history-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let receive;
  const bots=createChatBots({archive:botHistoryStore(dir,atomicWriteJson),
    connect:{ telegram:async (_,s,fn)=>{receive=fn;} },
    reply:async ({row})=>{row.thinking='internal-only';return {ok:true,replyText:'hello'};}});
  const config=settings('telegram',{...tg,persist:true});
  bots.apply('telegram',config);
  receive({bot:9,chat:3,user:3,text:'secret ' + token,id:1},async()=>{});
  await tick();
  bots.close();
  const raw=fs.readFileSync(path.join(dir,'telegram-chat-history.json'),'utf8');
  assert.ok(!raw.includes('internal-only') && !raw.includes(token));
  bots.apply('telegram',config);
  assert.equal(bots.history('telegram')[0].answer,'hello');
  bots.apply('telegram',{...config,users:['5']});
  assert.equal(bots.history('telegram').length,0);
  bots.apply('telegram',{...config,persist:false});
  assert.equal(fs.readdirSync(dir).length,0);
  bots.close();
});

test('voice is opt-in, queued before text and TTS failure falls back to text', async () => {
  const event={voice:{duration:3,file_id:'abc'},chat:{id:3,type:'private'},from:{id:3},message_id:5};
  const bot={id:9,username:'bot'};
  assert.equal(telegramMessage(event,bot),undefined);
  const m=telegramMessage(event,bot,false,true);
  let receive, fail=false;
  const sent=[];
  const bots=createChatBots({connect:{telegram:async(_,s,fn)=>{receive=fn;}},
    transcribe:async()=> '早上好',synthesize:async()=>{if(fail)throw Error();return {name:'voice.mp3'};},
    reply:async({text})=>({ok:true,replyText:text})});
  bots.apply('telegram',settings('telegram',{...tg,voice:true,speak:true}));
  const send=(s,q,a)=>sent.push(a?.name||s);
  m.loadVoice=async()=>Buffer.from('OggS');
  receive(m,send);
  receive({...m,id:6,loadVoice:null,text:'next'},send);
  await tick();
  assert.deepEqual(sent,['voice.mp3','next']);
  fail=true;
  receive({...m,id:7},send);
  await tick();
  assert.equal(sent.at(-1),'[语音] 早上好');
  bots.close();
});

test('owner context applies to one bound DM only and stops on owner change', async()=>{
  let receive,qq='123456';
  const seen=[];
  const bots=createChatBots({currentOwner:()=>qq,connect:{telegram:async(_,s,fn)=>{receive=fn;}},
    reply:async m=>{seen.push(m);return {ok:true,silent:true};}});
  const cfg={...tg,users:'3,4',ownerUser:'3',ownerQQ:qq};
  assert.throws(()=>settings('telegram',{...cfg,ownerUser:'9'}));
  bots.apply('telegram',settings('telegram',cfg));
  const m={bot:9,chat:3,user:3,text:'hi',id:1};
  receive(m);
  receive({...m,user:4,chat:4});
  receive({...m,chat:-1,group:true,addressed:true});
  await tick();
  assert.deepEqual(seen.map(m=>m.owner),[qq,'','']);
  qq='987654';
  receive({...m,id:2});
  await tick();
  assert.equal(seen.length,3);
  bots.close();
});

test('stickers stay within a session, support manual and keyword sending, reject invalid files', async t=>{
  const {botStickerShelf}=await import('../src/bot-stickers.js');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stickers-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stickers=botStickerShelf(dir,atomicWriteJson);
  const data=fs.readFileSync(new URL('../assets/author-avatar.jpg',import.meta.url)).toString('base64');
  let receive;
  const sent=[];
  const bots=createChatBots({stickers,connect:{telegram:async(_,s,fn)=>{receive=fn;}},
    reply:async()=>({ok:true,replyText:'hello'})});
  bots.apply('telegram',settings('telegram',tg));
  const m={bot:9,chat:3,user:3,text:'hi',id:1};
  const send=(s,q,a)=>sent.push(a?.method||s);
  receive(m,send);
  await tick();
  const scope=bots.history('telegram')[0].sessionKey;
  const manage=(action,id)=>bots.manageSticker('telegram',{scope,action,id,data,keyword:'hello'});
  assert.throws(()=>stickers.add(scope,'bad',''));
  const [{id}]=await manage('add');
  assert.equal(stickers.match(scope+'x','hello'),null);
  await manage('send',id);
  receive({...m,id:2},send);
  await tick();
  assert.deepEqual(sent,['hello','sendPhoto','hello','sendPhoto']);
  assert.deepEqual(await manage('remove',id),[]);
  bots.close();
});

test('Bot credentials migrate, survive restart, roll back and clear per platform', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const deps = { readConfigObject, atomicWriteJson, botEntry: fakeVault() };
  for (const [key, initial] of [['telegram', tg], ['discord', dc]]) {
    const file = path.join(dir, key + '-bot.json');
    atomicWriteJson(file, initial);
    const store = botConfigStore(deps);
    const config = store.load(file, key);
    assert.equal(config.token, initial.token);
    assert.equal(readConfigObject(file).token, undefined);
    const broken = botConfigStore({ ...deps, atomicWriteJson() { throw Error(); } });
    assert.throws(() => broken.save(file, { ...config, token: initial.token + '1' }));
    assert.equal(botConfigStore(deps).load(file, key).token, initial.token);
    store.save(file, settings(key, { clearToken: true }, config));
    assert.equal(deps.botEntry(file).getPassword(), null);
    assert.equal(store.load(file, key).token, '');
  }
});

test('unavailable credential store blocks saving without exposing secrets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-offline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }));
  const file = path.join(dir, 'telegram-bot.json');
  const store = botConfigStore({ readConfigObject, atomicWriteJson, botEntry() { throw Error(token); } });
  assert.throws(() => store.save(file, tg), e => !e.message.includes(token));
  assert.equal(fs.existsSync(file), false);
  atomicWriteJson(file, tg);
  assert.throws(() => store.load(file, 'telegram'), /凭据/);
  assert.deepEqual(readConfigObject(file), tg);
});
