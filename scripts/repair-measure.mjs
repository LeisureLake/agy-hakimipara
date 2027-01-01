// 仓库根目录使用 Node.js 22+ 运行。全程使用合成数据，无需连接外部服务。
import {pathToFileURL} from 'node:url'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import {performance} from 'node:perf_hooks'
import {test} from 'node:test'
import assert from 'node:assert/strict'

const load = f => import(pathToFileURL(resolve('src',f)).href)
const {createRuntimeDb}=await load('runtime-db.js')
const {createSocialV2Persistence}=await load('bridge/social-v2-persistence.js')
const {OneBotClient}=await load('onebot-client.js')
const {createAgyDailySchedule}=await load('agy-daily-schedule.js')

test('分块传输一个 4 MiB 的合法文本帧，统计 concat 输出和显式 copy 字节',t=>{
  const bot=new OneBotClient({mode:'ws-reverse'})
  const socket=Object.assign(new EventEmitter(),{write(){},end(){},destroy(){}})
  const headers={'x-client-role':'event','sec-websocket-key':'aaaaaaaaaaaaaaaaaaaaaa=='}
  bot.handleUpgrade({url:'/onebot/v11/ws/event',headers},socket,new Uint8Array())
  const bytes=4*1024*1024, step=16*1024, frame=Buffer.alloc(bytes+14)
  frame[0]=0x81
  frame[1]=0xff
  frame.writeBigUInt64BE(BigInt(bytes),2)
  frame.fill(32,14)
  frame.write('{}',14)
  let calls=0,total=0,received=0
  let copied=0
  const copy=Buffer.prototype.copy
  const original=Buffer.concat
  bot.on('raw',s=>{received=s.length})
  try{
    Buffer.prototype.copy=function(...args){const n=copy.apply(this,args);copied+=n;return n}
    Buffer.concat=(...args)=>{const b=original(...args);calls++;total+=b.length;return b}
    for(let pos=0;pos<frame.length;pos+=step)socket.emit('data',frame.subarray(pos,pos+step))
  }finally{
    Buffer.prototype.copy=copy
    Buffer.concat=original
    bot.close()
  }
  assert.equal(received,bytes)
  t.diagnostic(JSON.stringify({received,calls,concatBytes:total,copyBytes:copied,concatMiB:total/1024/1024,copyMiB:copied/1024/1024}))
})

test('单个会话变化时，比较两种保存方式的同步耗时',t=>{
  const dir=mkdtempSync(join(tmpdir(),'agy-measure-'))
  const db=createRuntimeDb()
  const conversations=new Map()
  const previous=globalThis.__qqCatFlushSocialV2State
  t.after(()=>{
    db.close()
    if(previous===undefined)delete globalThis.__qqCatFlushSocialV2State
    else globalThis.__qqCatFlushSocialV2State=previous
    rmSync(dir,{recursive:true,force:true,maxRetries:3})
  })
  for(let i=0;i<100;i++)conversations.set('qq:group:'+(10000+i),{
    unread:[],recentMessages:Array.from({length:100},(_,j)=>({
      seq:j,messageId:String(i*100+j),text:'测试'.repeat(40),plain:'测试'.repeat(40),
      sender:'test',userId:i,media:[],hasMedia:false,forwardIds:[],time:Date.now()
    })),wakeTimes:[],sendTimes:[]
  })
  const p=createSocialV2Persistence({
    socialV2:{conversations,paused:false,quarantinedConversations:new Map()},
    socialV2File:join(dir,'social-v2.json'),runtimeDb:db,seenForwardIds:new Map(),
    atomicWriteJson(){},log:console.warn
  })
  p.saveSocialV2State({immediate:true})
  const key='qq:group:10000', target=conversations.get(key)
  const measurements={keyed:[],all:[]}
  // 同步调用计时器回调，排除 350 毫秒等待和后续 JSON 导出。
  const set=globalThis.setTimeout
  let batch
  globalThis.setTimeout=(fn,ms)=>{if(ms===350)batch=fn;return {unref(){}}}
  try{
    for(let i=0;i<18;i++)for(const label of i%2?['keyed','all']:['all','keyed']){
      target.lastUnreadSeq=(target.lastUnreadSeq||0)+1
      batch=null
      const start=performance.now()
      p.saveSocialV2State(label==='keyed'?{key}:{})
      if(typeof batch!=='function')throw Error('计时逻辑已改变，请重新核验基准')
      batch()
      const elapsed=performance.now()-start
      if(i>=3)measurements[label].push(elapsed)
    }
  }finally{globalThis.setTimeout=set}
  const median=xs=>Number(xs.sort((a,b)=>a-b)[7].toFixed(3))
  assert.equal(p.getPersistenceStats().incrementalCommits,36)
  t.diagnostic(JSON.stringify({conversations:100,rowsPerConversation:100,samples:15,keyedMs:median(measurements.keyed),allMs:median(measurements.all)}))
})

test('同一时段内，相邻两分钟的提示文本对比',t=>{
  const rootDir=mkdtempSync(join(tmpdir(),'agy-schedule-'))
  t.after(()=>rmSync(rootDir,{recursive:true,force:true,maxRetries:3}))
  const schedule=createAgyDailySchedule({rootDir})
  const at=Date.parse('2026-12-28T10:11:00+08:00')
  const metaA={},metaB={}
  const a=schedule.buildPromptInjection('qq:private:10003',at,{compact:true,scheduleMeta:metaA})
  const b=schedule.buildPromptInjection('qq:private:10003',at+60000,{compact:true,scheduleMeta:metaB})
  assert.ok(a&&b)
  assert.notEqual(a,b)
  assert.ok(metaA.slotText)
  assert.equal(metaA.slotText,metaB.slotText)
  t.diagnostic(JSON.stringify({sameText:a===b,sameSignatureInput:metaA.slotText===metaB.slotText,lengths:[a.length,b.length]}))
})
