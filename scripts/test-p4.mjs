import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';
import { channelRoute, botConversation, channelMessage } from '../src/channel-message.js';
import { createPluginWorkQuota } from '../src/extensions/work-quota.js';
import { createPerformanceWindow } from '../src/turn-performance.js';

test('same channel contract across QQ, WeChat, Telegram and Discord without losing large IDs', () => {
  for (const platform of ['qq','wechat','telegram','discord']) {
    for (const group of [false,true]) {
      const kind = group ? 'group' : 'private';
      let key = platform + ':' + kind + ':12345';
      if (['telegram','discord'].includes(platform)) {
        const chat = platform === 'telegram' ? '-100001' : '1234567891234567890';
        const route = botConversation(platform,{bot:22,chat,group,thread:group ? 9 : null});
        key = route.sessionKey;
        assert.ok(key.endsWith(chat+(group ? ':9' : '')));
      }
      assert.deepEqual(channelRoute(key),{platform,kind});
      assert.deepEqual(channelMessage(key,'hello'), {version:1,platform,kind,source:'message',text:'hello'});
    }
  }
  assert.equal(channelRoute('qq:private:bad'),null);
  assert.equal(channelRoute('ext:bot~telegram:22:dm:1~owner~5'),null);
});

test('plugin work quota rejects excess before dispatch and releases on failures', async () => {
  const pool = createPluginWorkQuota({perPlugin:2,total:3});
  const hold = Promise.withResolvers();
  const wait = () => hold.promise;
  const tasks = [pool.run('a',wait),pool.run('a',wait)];
  let invoked = 0;
  await assert.rejects(pool.run('a',()=>invoked++),{code:'EPLUGIN_BUSY'});
  tasks.push(pool.run('b',wait));
  await assert.rejects(pool.run('c',()=>invoked++),{code:'EPLUGIN_BUSY'});
  assert.equal(invoked,0);
  hold.resolve();
  await Promise.all(tasks);
  await assert.rejects(pool.run('b',()=>{throw Error('offline');}),/offline/);
  assert.deepEqual(pool.snapshot(),{perPlugin:2,total:3,peak:3,running:0,rejected:2,plugins:0});
});

test('first text latency is grouped by conversation and skips incomplete clocks', () => {
  const window = createPerformanceWindow(100,(v,p)=>v[Math.ceil(v.length*p/100)-1]);
  for (const chat of ['group','private']) {
    window.record({chat,receivedAt:100,sentAt:120,textAt:chat==='group'?190:150,ackAt:300},'acknowledged');
  }
  window.record({chat:'private',receivedAt:100,ackAt:200},'acknowledged');
  const {groups,stages} = window.snapshot();
  assert.equal(stages.inboundToTextMs.n,2);
  assert.equal(groups.chat.private.stages.inboundToTextMs.p50,50);
  assert.equal(groups.chat.group.stages.inboundToTextMs.p50,90);
});

test('memory quality: correction follows a visible chain, erasure and cross-session links cannot revive facts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'p4-recall-'));
  const engine = createSqliteMemoryEngine({stateDir:dir});
  const db = new DatabaseSync(engine.dbPath);
  t.after(()=>{ db.close(); engine.close(); fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  const scope = 'group:30001';
  const add = (content, target = scope) => engine.addFact({scope:target,content,importance:4}).id;
  const old = add('小周一直在杭州滨江买花');
  const current = add('现在小周定居深圳南山');
  const foreign = add('其他群的深圳南山住址', 'group:30002');
  const privateId = add('隔离的私聊地址', 'private:30002');
  const link = db.prepare('UPDATE memory_facts SET archived=1, superseded_by=? WHERE id=?');
  const ids = () => engine.recall({scope,query:'小周不是在杭州滨江买花吗',limit:10}).map(x=>x.id);
  link.run(current,old);
  assert.ok(ids().includes(current));
  assert.ok(!ids().includes(old));
  for (const target of [foreign,privateId]) {
    link.run(target,old);
    assert.ok(!ids().includes(target));
  }
  link.run(current,old);
  const now = Date.now();
  const transient = engine.addFact({scope,content:'小周刚下班在等车',importance:3,nowMs:now});
  const prepared = {scope,query:'小周下班了吗',precomputedFacts:[{id:transient.id}]};
  assert.match(engine.buildPromptInjection({...prepared,nowMs:now}),/刚下班/);
  assert.doesNotMatch(engine.buildPromptInjection({...prepared,nowMs:now+37*3600000}),/刚下班/);
  assert.ok(engine.deleteFact(current));
  assert.ok(!ids().includes(current));
});

test('fixed retrieval corpus: top-3 recall and zero cross-group results', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'p4-quality-'));
  const engine = createSqliteMemoryEngine({stateDir:dir});
  t.after(() => { engine.close(); fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  const cases = [
    ['小周偏爱深蓝色机械键盘', '机械键盘是什么颜色'],
    ['小雪最近参加苏州马拉松比赛', '苏州马拉松谁参加了'],
    ['露营清单里有黄色帐篷和睡袋', '露营清单的帐篷'],
    ['阿飞喜欢用胶片相机拍日落', '谁用胶片相机'],
    ['音乐节门票放在书桌抽屉里', '音乐节门票在哪里'],
    ['小明喜欢喝焦糖拿铁', '焦糖拿铁谁喜欢'],
    ['奶奶的花园种了紫色薰衣草', '花园里种的薰衣草'],
    ['下次旅行路线是长沙到桂林', '长沙到桂林旅行路线'],
  ];
  const nowMs = 1767000000000;
  const scope = 'group:88001';
  const ids = cases.map(([content]) => {
    engine.addFact({scope:'group:88002',content,importance:5,nowMs});
    return engine.addFact({scope,content,importance:3,nowMs}).id;
  });
  let hit = 0;
  for (const [i, [,query]] of cases.entries()) {
    const rows = engine.recall({scope,query,nowMs,limit:3});
    assert.ok(rows.every(row=>row.scope===scope));
    if (rows.slice(0,3).some(row=>row.id===ids[i])) hit++;
  }
  t.diagnostic('Top-3: ' + hit + '/' + cases.length);
  assert.equal(hit,cases.length);
});
test('a memory deletion separates simultaneous identical recalls', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-epoch-'));
  const engine = createSqliteMemoryEngine({ stateDir: dir });
  t.after(() => { engine.close(); fs.rmSync(dir, { recursive:true, force:true, maxRetries:5 }); });
  const scope = 'group:30001';
  const id = engine.addFact({ scope, content:'小周定居深圳南山', importance:4 }).id;
  const opts = { scope, query:'小周定居深圳南山' };
  const before = engine.recallAsync(opts);
  assert.ok(engine.deleteFact(id));
  const after = engine.recallAsync(opts);
  assert.ok((await before).some(row => row.id === id));
  assert.ok(!(await after).some(row => row.id === id));
});
