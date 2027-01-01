// 在仓库根目录运行 node scripts/repair-recheck.mjs。使用临时数据库与模拟连接。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const read = file => readFileSync(resolve(root, file), 'utf8')
assert.equal(JSON.parse(read('package.json')).name, 'agy-hakimipara', '请在仓库根目录执行')
const load = file => import(pathToFileURL(resolve(root, 'src', file)).href)
const { atomicWriteJson } = await load('bridge/bootstrap-fs-and-lock.js')
const { createRuntimeDb } = await load('runtime-db.js')
const { createSocialV2Persistence } = await load('bridge/social-v2-persistence.js')
const { watchWakeMessages, cancelPendingRowsByCorrection, isExplicitCorrectionCancelText } = await load('bridge/message-intake.js')
const { selectWakeWindow } = await load('bridge/send-chain-utils.js')
const { createMuxPendingAndNoticeHelpers } = await load('bridge/mux-pending-and-notices.js')
const { createSendChainAndPromptQueue } = await load('bridge/qq-send-chain-and-prompt-queue.js')
const { OneBotClient, postOneBotJsonKeepAlive } = await load('onebot-client.js')
const { classifyGroupSendError } = await load('onebot/group-send-recovery.js')
const { createAutoHealWatchdog } = await load('auto-heal-watchdog.js')

const A = 'qq:group:10001', B = 'qq:group:10002', dm = 'qq:private:10003'
const noop = () => {}
const fresh = () => ({paused:false, conversations:new Map(), quarantinedConversations:new Map()})
const conv = () => ({recentMessages:[], unread:[], wakeTimes:[], sendTimes:[]})
function persistence(socialV2, runtimeDb, socialV2File) {
  return createSocialV2Persistence({
    socialV2, runtimeDb, socialV2File, atomicWriteJson, cfg:{}, seenForwardIds:new Map(),
    sessionTransportMap:new Map(), qqEntityIds:{groups:new Set(),friends:new Set()},
    readJsonSafe: file => JSON.parse(readFileSync(file,'utf8')), seedContactsCacheFromDisk:noop,
    defaultWakeConfigV2:()=>({triggers:{}}), pickWakeTriggersV2:()=>({}), normalizeSpeakerIdsV2:()=>[],
    refreshDefaultWakeConfigV2:noop, rememberAgentToken:noop,
    ensureWakeableV2:noop, scheduleProactiveCheckV2:noop, log:console.warn
  })
}
test('01 新增会话与 JSON 导出碰在一起，重启仍保留两个群及未读', async t => {
  const stateDir = mkdtempSync(join(tmpdir(),'agy-state-check-'))
  const file = join(stateDir,'social-v2.json')
  const old = globalThis.__qqCatFlushSocialV2State
  let db
  t.after(() => {
    db?.close()
    if (old === undefined) delete globalThis.__qqCatFlushSocialV2State
    else globalThis.__qqCatFlushSocialV2State = old
    rmSync(stateDir, {recursive:true,force:true,maxRetries:3})
  })
  // 只加速计时器。文件、SQLite、恢复和落盘均使用原实现。
  t.mock.timers.enable({apis:['setTimeout']})
  const tick = ms => t.mock.timers.tick(ms)
  db = createRuntimeDb({stateDir})
  const s = fresh(), p = persistence(s,db,file)
  s.conversations.set(A,conv())
  p.saveSocialV2State({immediate:true})
  const add = (key,text) => {
    s.conversations.get(key).unread.push({text})
    p.saveSocialV2State({key})
  }
  add(A,'a1')
  tick(350)
  tick(3650)
  add(A,'a2')
  tick(350)
  tick(800)
  s.conversations.set(B,conv())
  add(B,'b1')
  tick(200)
  tick(150)
  await p.socialV2AsyncWriter.flushAsync()
  globalThis.__qqCatFlushSocialV2State()
  const persisted = Object.keys(db.loadAllSessionStates().conversations)
  const exported = Object.keys(JSON.parse(readFileSync(file,'utf8')).conversations)
  db.close()
  db = createRuntimeDb({stateDir})
  const next = fresh(), p2 = persistence(next,db,file)
  p2.loadSocialV2State()
  await p2.socialV2AsyncWriter.flushAsync()
  const after = Object.keys(JSON.parse(readFileSync(file,'utf8')).conversations)
  t.diagnostic(JSON.stringify({persisted,exported,restored:[...next.conversations.keys()],after}))
  assert.equal(next.conversations.get(A)?.unread.length, 2)
  assert.equal(next.conversations.get(B)?.unread[0]?.text, 'b1')
})

test('02 取消旧轮次后，新快照不应沿用已取消的信号', t => {
  const rows=[{seq:1,userId:'11',messageId:'101',plain:'今天有课吗？'}]
  const signal=()=>watchWakeMessages(selectWakeWindow(rows,{messages:rows.map(({seq})=>({seq}))},{},false,false).rows)
  const before = signal()
  rows.push({seq:2,userId:'11',messageId:'102',plain:'不对，明天有课吗？'})
  cancelPendingRowsByCorrection(rows,'11',rows[1].plain)
  const second = signal()
  rows.push({seq:3,userId:'22',messageId:'103',plain:'在吗？'})
  const flags = [before.aborted,!!second?.aborted,!!signal()?.aborted]
  t.diagnostic('三轮已取消标志 ' + flags)
  assert.deepEqual(flags,[true,false,false])
})
test('03 普通问题不应被识别成取消指令', () => {
  assert.equal(isExplicitCorrectionCancelText('不对，改成周五'),true)
  assert.equal(isExplicitCorrectionCancelText('不对称图形怎么画？'),false)
})
test('04 带只读租约的查询结束后应能继续回答',async () => {
  const leases=new Map([[A,{expiresAt:1}]])
  let submitted=0
  const mux=createMuxPendingAndNoticeHelpers({
    getCfg:()=>({}),getSocialV2:()=>({paused:false}),canonicalV2Key:key=>key,
    v2SessionAllowed:()=>true,activeTurnReadOnlyLeases:leases,hostLookupUsedKeys:new Set(),
    readThroughSeqV2:()=>1,armPendingWakeLease:noop,log:noop,
    deliverPrompt:async()=>{submitted++;return {ok:true}},
    sqliteMemory:{}
  })
  const out = await mux.handleFastSilentOrLookupEnvelope({
    frame:{sessionId:'fixture'}, key:A,fastEnv:{kind:'lookup',lookupType:'history',query:'作业'},
    stFast:{recentMessages:[]},v2TurnStartAt:new Map(),collectors:new Map(),turnLeaseNoted:new Set(),
    sendToolSucceededSessions:new Set(),pendingSendToolCalls:new Map(),toolCallNames:new Map()
  })
  assert.equal(out.continuingLookup,true)
  assert.equal(submitted,1)
  assert.ok(leases.get(A).expiresAt>1)
})

// 客户端的传输层只使用内存中的模拟对端。
function fakeClient(t, onAction) {
  const bot=new OneBotClient({mode:'ws-reverse'})
  const actions=[]
  const timer=setInterval(noop,1000)
  t.after(()=>{clearInterval(timer);bot.close()})
  const peer={peerId:'sim',role:'universal',selfId:'23',conn:{readyState:1,send(raw){
    const {action,echo}=JSON.parse(raw)
    actions.push(action)
    const reply=body=>bot._handleIncomingRaw(JSON.stringify({status:'ok',retcode:0,echo,...body}),bot._connectionEpoch,peer)
    if(action==='get_login_info') return reply({data:{user_id:23}})
    if(action==='get_version_info') return reply({data:{app_name:'mock'}})
    return onAction(action,reply)
  }}}
  bot._reverseClients.add(peer)
  return {bot,actions}
}
test('05 相同内容再次发送遇到 241 时，不能把首次已确认的消息 ID 当作新回执',async t=>{
  let n=0
  const {bot}=fakeClient(t,(action,reply)=>{
    if(action==='send_group_msg')return ++n===1?reply({data:{message_id:111}}):reply({status:'failed',retcode:241})
    if(action==='get_group_msg_history')reply({data:{messages:[{message_id:111,user_id:23,message:'收到',time:Math.floor(Date.now()/1000)}]}})
  })
  await bot._refreshPeerMetadata()
  const first=await bot.sendGroupMessage(123,'收到')
  assert.equal(first.message_id,111)
  const second=await bot.sendGroupMessage(123,'收到').catch(err=>({error:err.message}))
  t.diagnostic(JSON.stringify({first,second}))
  assert.notEqual(second?.message_id,first.message_id)
})
test('06 WS 发送超时后应回查群历史，不能直接重发',async t=>{
  const {bot,actions}=fakeClient(t,(action,reply)=>{
    if(action==='get_group_msg_history')reply({data:{messages:[{message_id:222,user_id:23,message:'好',time:Math.floor(Date.now()/1000)}]}})
  })
  await bot._refreshPeerMetadata()
  actions.length=0
  const out=await bot.sendGroupMessage(123,'好',{timeoutMs:30}).catch(err=>({error:err.message}))
  t.diagnostic(JSON.stringify({out,actions}))
  assert.equal(actions.filter(x=>x==='send_group_msg').length,1)
  assert.ok(actions.includes('get_group_msg_history'))
  assert.equal(out.message_id,222)
})
test('07 HTTP 超时应归为送达待确认', async t=>{
  const timer=setInterval(noop,1000)
  t.after(()=>clearInterval(timer))
  const err=await postOneBotJsonKeepAlive('http://unused.invalid','{}',{},30,{
    requestFn:()=>Object.assign(new EventEmitter(),{end:noop,destroy:noop})
  }).catch(e=>e)
  t.diagnostic(err.message)
  assert.equal(classifyGroupSendError(err),'ambiguous')
})

function queuedSender() {
  const calls=[]
  const bot={sendPrivateMessage:async(id,msg)=>{
    calls.push(msg)
    if(calls.length===1)throw Error('模拟第一条未发送')
    return {message_id:calls.length}
  }}
  const queue=createSendChainAndPromptQueue({
    cfg:{sendDelayMs:1},getBot:()=>bot,KNOWN_AGENT_TOKENS:[],EXTRA_PROTECTED_TOKENS:[],
    hasKnownTokenFragment:()=>false,sessionPolicy:()=>'allow',isSessionAllowedInCurrentMode:()=>true,
    rememberSelfSentMessageId:noop,log:noop,SEND_TIMEOUT_MS:15000
  })
  return {queue,calls}
}
test('08 前一条失败不应影响后一条已成功的回执', async t=>{
  const {queue}=queuedSender()
  const results=await Promise.all([queue.sendToQQ(dm,'第一条'),queue.sendToQQ(dm,'第二条')])
  assert.deepEqual(results,[false,true])
  if(typeof queue.lastSendSucceeded==='function'){
    const last=queue.lastSendSucceeded(dm)
    t.diagnostic(JSON.stringify({results,last}))
    assert.equal(last,true)
  }
})
test('09 一条长消息首段发送失败后，应停止继续发送尾段',async t=>{
  const {queue,calls}=queuedSender()
  const ok=await queue.sendToQQ(dm,'A'.repeat(4000)+'B'.repeat(4000)+'C')
  t.diagnostic(JSON.stringify({ok,partCount:calls.length}))
  assert.equal(ok,false)
  assert.equal(calls.length,1)
})
test('10 所有刷新请求都被拒绝时不能报告恢复成功',async t=>{
  let refresh=0
  const watch=createAutoHealWatchdog({
    discoverLsFn:async()=>({}),callLsRpcFn:async(_,method)=>{
      if(method.endsWith('/GetMcpServerStates'))return {states:[]}
      refresh++
      throw Error('模拟刷新失败')
    }
  })
  const {stats}=await watch.runCheckOnce({forceMcpCheck:true})
  watch.stop()
  t.diagnostic(JSON.stringify({refresh,summary:stats.lastSummary}))
  assert.ok(refresh>0)
  assert.equal(stats.healedCounts.mcpRefreshes,0)
  assert.doesNotMatch(stats.lastSummary,/已自动热刷新|全链路正常/)
})
test('11 状态查询失败时不应宣告全链路正常',async t=>{
  const watch=createAutoHealWatchdog({discoverLsFn:async()=>({}),callLsRpcFn:async()=>{throw Error('模拟查询超时')}})
  const {stats}=await watch.runCheckOnce({forceMcpCheck:true})
  watch.stop()
  t.diagnostic(stats.lastSummary)
  assert.doesNotMatch(stats.lastSummary,/全链路正常/)
})
test('12 已耗尽尝试次数的任务超时后不应再被领取',t=>{
  const db=createRuntimeDb()
  t.after(()=>db.close())
  const nowMs=Date.now()
  db.enqueueTask({taskType:'offline',maxAttempts:1,nowMs})
  assert.equal(db.claimNextTask({nowMs}).attempts,1)
  db.recoverStaleRunningTasks({staleAfterMs:1000,nowMs:nowMs+2000})
  const next=db.claimNextTask({nowMs:nowMs+2000})
  t.diagnostic(JSON.stringify({attempts:next?.attempts,maxAttempts:next?.maxAttempts}))
  assert.equal(next,null)
})
test('13 按群筛选用量时，分组列表应与总数范围一致',t=>{
  const db=createRuntimeDb()
  t.after(()=>db.close())
  db.recordTokenTurn({sessionKey:A,inputTokens:1})
  db.recordTokenTurn({sessionKey:B,inputTokens:10})
  const bill=db.queryDailyBill({sessionKey:A})
  t.diagnostic(JSON.stringify({total:bill.totals.inputTokens,rows:bill.bySession.map(r=>[r.sessionKey,r.inputTokens])}))
  assert.equal(bill.totals.inputTokens,1)
  assert.deepEqual(bill.bySession.map(r=>r.sessionKey),[A])
})
test('14 工作流文档副本应与生效的工作流一致',t=>{
  const lines = file=>read(file).replaceAll('\r\n','\n').split('\n')
  const doc=lines('docs/workflows/mods-registry.yml'),live=lines('.github/workflows/mods-registry.yml')
  const index=Array.from({length:Math.max(doc.length,live.length)}).findIndex((_,i)=>doc[i]!==live[i])
  t.diagnostic('首次差异行号 '+(index+1))
  assert.equal(index,-1)
})

test('15 下载图片暂时返回空结果，不应同时显示任务完成、消息仍在排队',async t=>{
  const {createCompanionAndSlowRuntime}=await load('bridge/companion-and-slow-runtime.js')
  const stateDir=mkdtempSync(join(tmpdir(),'agy-backfill-'))
  const db=createRuntimeDb()
  const status={messageId:'123',seq:1,visionStatus:'queued'}
  const state=fresh()
  state.conversations.set(A,{...conv(),unread:[status],recentMessages:[status]})
  const cfg={doctor:{autoHeal:false},socialV2:{memoryV2:{enabled:false}},ncm:{enabled:false},qzone:{enabled:false},douyin:{enabled:false}}
  let rt
  t.after(()=>{
    rt?.stopQzoneAutoScheduler()
    globalThis.__qqCatStopNcm?.()
    globalThis.__runtimeDbClose?.()
    db.close()
    rmSync(stateDir,{recursive:true,force:true,maxRetries:3})
  })
  rt=createCompanionAndSlowRuntime({
    ROOT:stateDir,STATE_DIR:stateDir,CODE_ROOT:stateDir,runtimeDb:db,getCfg:()=>cfg,
    getSocialV2:()=>state,getSemanticAux:()=>null,getFetchMediaData:()=>async()=>[],
    readRoleState:()=>({}),readJsonSafe:(_,v)=>v,atomicWriteJson:noop,canonicalV2Key:k=>k,
    getSelfUserId:()=>'',getSelfDisplayName:()=>'',saveSocialV2State:noop,
    proxyAwareFetch:async()=>{throw Error('离线测试禁止网络调用')},log:noop
  })
  db.enqueueTask({taskType:'vision_backfill',payload:{key:A,messageId:'123',seq:1,items:[{kind:'image'}]}})
  await rt.drainSlowRuntimeQueue()
  const stats=db.getQueueStats().slow
  t.diagnostic(JSON.stringify({stats,status:status.visionStatus}))
  assert.equal(stats.completed===1&&status.visionStatus==='queued',false)
})
