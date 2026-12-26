import test from 'node:test';
import assert from 'node:assert/strict';
import { resolvePrivateFastMergeWaitMs as privateWait, resolveSmartDirectMergeWaitMs as groupWait } from '../src/message-merge.js';
import { fuseRrfAndMmr, selectHybridMemories } from '../src/bm25-search.js';
import { recordReplySuccess, finishReplyTurn } from '../src/reply-completion.js';
import { dispatchExtensionHook } from '../src/extensions/loader-helpers.js';

const question = '周末你还记得我们上个月在河边一起讨论的那台夜景摄影相机叫什么名字吗？';
const options = { lastMessageText: question, smartMerge: true, adaptiveQuestions: true, punctFastMs: 220 };

test('single complete long questions without punctuation use the same short window', () => {
  const opts = { ...options, lastMessageText: question.slice(0, -1) };
  assert.equal(privateWait(opts), 120);
  assert.equal(groupWait({ ...opts, isGroup:true, reason:'atMention' }), 150);
  for (const extra of [{ hasMedia:true }, { isBurstContinuation:true }, { cadenceStyle:'burst' },
    { accelerateQuestions:false }, { smartMerge:false }, { adaptiveQuestions:false },
    { lastMessageText:'还有呢？' + opts.lastMessageText }, { lastMessageText:opts.lastMessageText + '然后，' }]) {
    assert.ok(privateWait({ ...opts, ...extra }) >= 220);
  }
});

test('speed up complete direct questions without overriding explicit or burst windows', () => {
  assert.equal(privateWait(options), 120);
  assert.equal(groupWait({ ...options, isGroup:true, reason:'atMention' }), 150);
  assert.equal(privateWait({ ...options, accelerateQuestions:false }), 220);
  assert.equal(privateWait({ ...options, privateWaitMs:1500 }), 1500);
  assert.equal(privateWait({ ...options, punctFastMs:400 }), 400);
  assert.equal(privateWait({ ...options, lastMessageText:'在吗' }), 50);
  for (const extra of [{hasMedia:true}, {isBurstContinuation:true}, {cadenceStyle:'burst'},
    {lastMessageText:question+'然后，'}, {lastMessageText:question+question}, {adaptiveQuestions:false}]) {
    assert.ok(privateWait({...options,...extra}) >= 220);
  }
});

test('context and diversity reuse never return stale, removed or cross-scope candidates', () => {
  const rows = Array.from({length:18}, (_, id) => ({id, content:'夜景摄影相机' + id}));
  const key = x => x;
  for (let i=0;i<6;i++) {
    const opts = { queryText:question, limit:4 };
    const cached = { ...opts, getDocumentKey:key };
    const before = rows.map(x => x.content);
    assert.deepEqual(selectHybridMemories(rows,cached), selectHybridMemories(rows,opts));
    assert.deepEqual(fuseRrfAndMmr([{items:rows}],cached), fuseRrfAndMmr([{items:rows}],opts));
    assert.deepEqual(rows.map(x=>x.content),before);
    rows.pop();
    rows[i].content = '江边散步音乐' + i;
  }
});

test('optional quota refresh cannot hold up mandatory wake interception', async () => {
  let finished = false;
  const result = await dispatchExtensionHook({
    hookTimeoutMs: 30, hasActiveHook:()=>true, hasMatchingMenuConsumer:()=>false,
    maybeSyncQuotaSense:()=>new Promise(resolve=>setTimeout(()=>{ finished = true; resolve(); }, 250)),
    useSandbox:true, getMatchingConfigs:()=>({}), registry:new Map(), disabledIds:new Set(),
    log:()=>{}, sandboxHost:{runHook:async()=>({results:[{pluginId:'guard', output:{skip:true}}]})},
  }, 'onBeforeWake', {});
  assert.equal(result.skip,true);
  assert.equal(finished,false);
});

test('stream, tool and fast replies share acknowledgement and timing boundaries', () => {
  const st = {wakeConfig:{noActionCount:3}};
  recordReplySuccess(st, 1200, 1200, {partial:true});
  assert.equal(st.wakeConfig.noActionCount,3);
  recordReplySuccess(st,1200,1300);
  assert.deepEqual(st,{lastAiReplyAt:1200,lastActionAt:1300,wakeConfig:{noActionCount:0}});
  let outcome, status;
  finishReplyTurn({st, key:'qq:private:123', receipt:{readyAt:1100,sendAt:1150,ackAt:1200},
    turnStart:1000, ended:{}, clock:{}, frame:{}, loadMonitor:{record(){}},
    runtimeMetrics:{recordPerformance:(_,s)=>{status=s;},recordTurnOutcome:r=>{outcome=r;}},
    wakeTiming:{receivedAt:550,scheduledAt:600,wakeAt:750,enqueuedAt:850}});
  assert.equal(status,'acknowledged');
  assert.equal(outcome.delivery.endToEndMs,650);
  assert.equal(outcome.delivery.transportMs,50);
  assert.equal(outcome.stageTimings.firstBubbleMs,200);
});
