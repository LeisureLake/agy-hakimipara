import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { channelMessage } from '../src/channel-message.js';

import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
const view = name => readConsoleViewSource(name, { includeCompanions: false });

test('pending GETs share transport only inside a credential and mutation boundary', async () => {
  const core = view('core');
  let token = 'one', calls = 0;
  const read = vm.runInNewContext(core.slice(core.indexOf('const consoleRead ='), core.indexOf('async function api(path')) + '\nconsoleRead',
    { window: {}, safeStorageGet: () => token, structuredClone });
  const get = (method = 'GET', path = 'api/status') =>
    read(path, method, undefined, 0, async () => ({ n: ++calls, rows: [] }));
  const a = get(), b = get();
  token = 'two';
  const c = get(), d = get('POST'), e = get();
  const results = await Promise.all([a,b,c,d,e]);
  assert.deepEqual(results.map(r => r.n), [1,1,2,3,4]);
  assert.notEqual(results[0].rows, results[1].rows);
  await Promise.all([get('GET','api/status?verify=true'),get('GET','api/status?verify=true')]);
  assert.equal(calls, 6);
  await assert.rejects(read('api/status','GET',undefined,0,async () => { throw Error('offline'); }));
  assert.equal((await get()).n, 7);
});

test('four channel adapters expose only the v1 message fields', () => {
  for (const [key, platform, kind] of [
    ['private:1','qq','private'], ['qq:group:2','qq','group'], ['wechat:private:3','wechat','private'],
    ['ext:bot~discord:1:group:4:thread','discord','group'], ['ext:bot~telegram:2:dm:5','telegram','private'],
  ]) {
    const event = channelMessage(key, 'hello');
    assert.deepEqual(event, {version:1, platform, kind, source:'message', text:'hello'});
    assert.ok(Object.isFrozen(event));
  }
  assert.equal(channelMessage('ext:unknown','test'), null);
});
test('session pages reset on search and clamp when contacts disappear', () => {
  const source = view('sessions');
  const page = vm.runInNewContext(source.slice(source.indexOf('function sessionPageWindow'), source.indexOf('function renderUnifiedSessionsTableCore')) + '\nsessionPageWindow');
  const state = page(null, 'group', 101);
  assert.equal(state.pages, 3);
  state.index = 2;
  assert.equal(page(state, 'group', 101).start, 100);
  assert.equal(page(state, 'group', 58).start, 50);
  assert.equal(page(state, 'private', 101).start, 0);
});

test('leaving a bot page stops polling and fences late reads', async () => {
  const panel = {}, fields = {querySelectorAll: () => []}, refresh = {};
  const root = { dataset:{}, querySelector: s => ({ fieldset:fields, '[data-refresh]':refresh, '[data-chat]':panel }[s] || {}) };
  let resolve, stops = 0;
  const context = {
    window:{ HakimiPollScheduler:{ register: () => ({ stop() { stops++; } }) } },
    document:{ getElementById: id => id === 'botChatStyles' ? null : root },
    api: () => new Promise(r => { resolve = r; }),
  };
  vm.runInNewContext(view('bot-chat'), context);
  const read = context.loadChatBotSettings('telegram');
  context.leaveChatBotSettings('telegram');
  resolve({ok:true, config:{}});
  await read;
  assert.equal(stops, 1);
  assert.equal(root.dataset.loaded, undefined);
  assert.equal(refresh.disabled, false);
  assert.equal(panel.request, null);
});

test('navigation discards stale hydration, keeps warm pages and permits forced refresh', () => {
  const source = view('router');
  const queue = [];
  const create = vm.runInNewContext(source.slice(source.indexOf('function createPageLifecycle()'),
    source.indexOf('const pageLifecycle =')) + '\ncreatePageLifecycle', {
    setTimeout: fn => queue.push(fn), clearTimeout() {},
  });
  const state = create();
  const seen = [];
  state.hydrate('a', true, false, () => seen.push('stale'));
  state.hydrate('b', true, false, () => seen.push('b'));
  for (const run of queue.splice(0)) run();
  state.hydrate('b', true, false, () => seen.push('duplicate'));
  assert.equal(queue.length, 0);
  state.hydrate('b', true, true, () => seen.push('forced'));
  queue.shift()();
  state.hydrate('a', false, false, () => seen.push('a'));
  assert.deepEqual(seen, ['b','forced','a']);
});
