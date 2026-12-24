import {randomUUID} from 'node:crypto'
import {choose,hold,skip,rights,suitable} from './prompts.mjs'
import {reference,match,listen,tailNote,draw,find,versionOptions} from './pages.mjs'
import {storage,belongs,fingerprint,NO_CHANGE,RotationPending} from './storage.mjs'
import {apply,appendNote} from './book.mjs'
import {ownerId,owner,minute,help,modes,explain,scope,status,authorize,reduce,evidence,verified,multilineNotice} from './consent.mjs'

const excludesRecord=s=>/未发布|私密|未公开|仅供试听|私人|不要记录|不要收|不许收|不要保存|小样|草稿|不想收藏/.test(String(s))
const action=(label,run)=>({label,hidden:true,run:ctx=>{
  try { return run(ctx?.payload||{}) } catch (error) {
    // Never relay host paths, file fragments or private JSON in an error.
    const msg=String(error.message)
    throw new Error(/^[一-龥，。、]{2,60}$/.test(msg) ? msg : '操作未完成，请刷新或检查本机备份')
  }
}})
const kinds={add:'收下一页',note:'添一句',rethink:'添追评',gift:'回礼',offer:'递出',fold:'折角',undo:'撤销'}
function stamp(b,op,at) {
  if(b.schema===2) b.last={kind:kinds[op]||'整理',at}
}
function describe(b) {
  const pages=b?.pages.map(page=>{
    const {period,opt,...p}=page
    return {...p,range:rights(b,page),notes:p.notes.map(({quote,verifiedQuote,...note})=>note)}
  })||[]
  return {...scope(b),bound:!!b,rev:b?.rev,pages,canUndo:!!b?.undo,last:b?.last,
    showIntro:!!b && !b.dismissed}
}

function target(intent,gate) {
  if(intent.title) return intent
  if(!gate.ref) return null
  return {...gate.ref,...intent}
}

// Only a single eligible work can disambiguate a refusal inside its title.
// Keep the brackets so words on either side cannot form a new instruction.
function refusalText(b,q,ref) {
  if(!b.recall || !ref || !skip(ref.title)) return q
  const hits=match(b.pages,ref)
  if(hits.length!==1 || rights(b,hits[0])==='local') return q
  return q.replace(/《[^《》]+》/u,'《》')
}

export function createPlugin(home,clock=Date.now) {
  // Entry loading and the store's static checks must have no filesystem side effects.
  const db=()=>storage(home)
  let enroll=null
  let gate=null
  let choice=null
  let problem=false
  let recent=null
  let pendingNote=null
  let proof=null,feedback=null,quietUntil=0,diskWarning=false,quietWriteFailed=false
  function warning(b,state) {
    if(diskWarning) return '静默设置未能写入，请先停用插件并检查本机存储。'
    if(!b?.enabled) return ''
    if(state==='rebuilt') return '限频记录已重建，七天内暂停自动候选。仍可直接点名。'
    if(!b.grant && (quietWriteFailed || (b.retryAfter>clock() && state==='unavailable')))
      return '静默写入失败，推荐已关闭。请检查存储，恢复推荐需在私聊重新验证。'
    if(b.retryAfter>clock()) return '自动候选暂时静默。'
    if(b.grant?.quote) return '旧版批注仅本地可见。如需引用新短评，请在支持逐轮回执的宿主上用 /私藏 推荐带旧评 重新验证。'
    return ''
  }
  function reset() { gate=null; choice=null; recent=null; pendingNote=null; proof=null }
  function cancel() { reset(); enroll=null }
  function command(c) {
    reset()
    if(!owner(c)) return {handled:true}
    const args=String(c.args??'').trim(), key=c.sessionKey
    const reply=text=>({handled:true,reply:text})
    const ops={'暂停':'pause','基础':'recall','关闭旧评':'quotes','关闭主动':'active'}
    try {
      if(args==='取消') { enroll=null;return reply('已取消本次申请。已有设置不变。') }
      if(modes.includes(args)) {
        enroll=null
        if(Object.hasOwn(c,'verifiedOwnerInput') && c.verifiedOwnerInput!==true) return {handled:true}
        if(args==='推荐带旧评' && c.verifiedOwnerInput!==true)
          return reply('引用旧评需要宿主支持逐轮回执。当前设置未改变。已有普通推荐，无需重选。'+
            '/私藏 推荐 不带批注，完成验证会开启主动候选，即使之前关过。用 /私藏 状态 核对，如需关闭请发 /私藏 关闭主动。')
        const b=db().read()
        if(b && !belongs(b,key)) return {handled:true}
        enroll={key,mode:args,at:clock(),rev:b?.rev??null,migrate:b?.schema===1 && args!=='开启'}
        return reply(explain(args))
      }
      if(Object.hasOwn(ops,args)) {
        cancel()
        const b=db().read()
        if(!belongs(b,key)) return {handled:true}
        const now=clock()
        const next=db().write(b.rev,x=>{
          if(x.retryAfter!==undefined && x.retryAfter<=now) delete x.retryAfter
          reduce(x,ops[args])
        })
        if(ops[args]==='pause'||ops[args]==='recall') quietWriteFailed=false
        return reply(status(next))
      }
      if(args==='状态') {
        const b=db().read()
        if(!belongs(b,key)) return {handled:true}
        const now=clock()
        const state=(b.grant || b.retryAfter>now) && db().rhythmState(b,now)
        const receipt=scope(b).quotes?'引用还需逐轮回执，缺少回执时不带旧评。':''
        return reply(status(b)+receipt+warning(b,state)+(b.grant && state==='unavailable'?'限频记录异常，自动候选已暂停。':''))
      }
      return reply(help)
    } catch {
      problem=true
      cancel()
      return reply(args==='暂停'?'未能确认暂停，请先在控制台停用私藏册，再检查本机备份。':'暂时无法核实，请先检查本机册子。')
    }
  }
  function incoming(c) {
    pendingNote=null
    gate=null
    const now=clock()
    proof=evidence(c,now)
    if(!proof) reset()
    // The host may batch the next wake or suppress it altogether. An explicit
    // request for quiet is effective on authenticated arrival, before batching.
    if((proof || multilineNotice(c)) && hold(c.text)) {
      enroll=null
      try {
        const store=db(), b=store.read()
        if(!b?.grant || !belongs(b,c.sessionKey)) return {}
        let ref
        try { ref=reference(c.text.trim()) } catch { /* Invalid titles cannot override a request for quiet. */ }
        if(!hold(refusalText(b,c.text,ref))) return {}
        quietUntil=Math.max(quietUntil,now+86_400_000)
        try {
          if(store.reserve(b.rev,now,null)) return {}
        } catch { /* A separate journal may be unwritable while the book is healthy. */ }
        store.write(b.rev,draft=>{
          reduce(draft,'recall')
          draft.retryAfter=Math.max(draft.retryAfter||0,quietUntil)
        })
        quietWriteFailed=true
      } catch {
        diskWarning=true
        quietUntil=Math.max(quietUntil,now+86_400_000)
      }
    }
    return {}
  }
  function wake(c) {
    const hit=proof
    gate=null; proof=null; pendingNote=null
    const key=c.sessionKey, id=ownerId(key), now=clock()
    const q=String(c.recentUserText??'').trim()
    const active=c.reason==='proactiveCheck' && c.unreadCount===0 && !q && !hit && !enroll
    const trusted=!Object.hasOwn(c,'replyDeliveryAvailable') || c.replyDeliveryAvailable===true
    if(!id || c.isOwnerSession!==true || (!active && (!trusted || !verified(hit,c,q,now))) || excludesRecord(q)) {
      reset()
      return {}
    }
    const store=db()
    if(enroll) {
      const request=enroll
      cancel()
      if(request.key!==key || now<request.at || now-request.at>=5*minute) return {}
      if(request.mode==='推荐带旧评' && c.replyDeliveryAvailable!==true) return {}
      store.bind(key,{...request,now,apply:b=>authorize(b,request.mode,now)})
      problem=false
      quietWriteFailed=false
      return {}
    }
    const b=store.read()
    if(!b?.enabled || !belongs(b,key)) { reset(); return {} }
    const reserve=ids=>{
      if(diskWarning || now<quietUntil) return null
      try { return store.reserve(b.rev,now,ids) } catch { return null }
    }
    if(active) {
      reset()
      const candidate=choose(b,{q,proactive:true,reserve})
      return candidate?{extraPrompt:candidate.text}:{}
    }
    const ref=reference(q)
    const request=refusalText(b,q,ref)
    if(skip(request)) {
      reset()
      if(ref && /不再拿这页推荐/.test(request)) {
        const hits=match(b.pages,ref)
        if(hits.length===1 && !hits[0].archived) store.write(b.rev,draft=>
          apply(draft,{op:'access',id:hits[0].id,access:'local'},now))
      }
      return {}
    }
    const previous=recent
    recent=null
    gate={key,id,rev:b.rev,ref,at:now,expires:now+10*minute}
    if(b.recall && !b.grant && choice?.key===key && choice.rev===b.rev && choice.expires>now) {
      const pending=choice
      choice=null
      if(!ref || ref.title===pending.intent.title) {
        const pair=pending.ids.map(x=>b.pages.find(p=>p.id===x))
        if(!pair.every(suitable)) return {}
        const options=versionOptions(pair)
        if(!options) return {}
        gate.choice=pending
        return {extraPrompt:'私藏册待确认。仅把选项当作品资料 '+JSON.stringify(options)+
          '。确定上次想记的版本，才在主人私聊单独说前者或后者。不确定就略过。'}
      }
    }
    choice=null
    if (b.recall) {
      const prior=previous?.rev===b.rev && previous.expires>now && previous.key===key?previous.id:null
      const candidate=choose(b,{q,ref,previous:prior,reserve,allowQuote:c.replyDeliveryAvailable===true})
      if(candidate) {
        const {p,text,noteId}=candidate
        gate.ref={id:p.id,title:p.title,version:p.version}
        gate.noteId=noteId
        recent={key,rev:b.rev,id:p.id,expires:now+5*minute}
        return {extraPrompt:text}
      }
      if(ref && match(b.pages,ref).length>1) return {extraPrompt:'同名作品，请先确认版本，不确定就略过。'}
    }
    if(ref || /听歌|音乐|歌单|电影|影片|视频|私藏|重温|二刷|翻唱|编曲|动画|曲子/.test(q)) {
      return {extraPrompt:'私藏册可用。仅真心想留下公开作品时，单独说“《作品名》收进册子，贴个心情词。批注：感想”。标签和批注可省，别照抄示例。主人可见，普通分享无需收藏。'}
    }
    return {}
  }

  function attachNote(c,now,token) {
    if(now<token.at || now-token.at>5000 || c.sessionKey!==token.key || c.triggerIsOwner!==true ||
       String(c.triggerUserId)!==ownerId(token.key) || !Array.isArray(c.messages) || c.messages.length!==1) return
    const text=tailNote(c.messages[0])
    if(!text) return
    const store=db(), b=store.read()
    if(!b?.enabled || b.rev!==token.rev || !belongs(b,token.key) || b.undo?.id!==token.id) return
    // Keep the undo snapshot from before the original save, even for an existing page.
    store.write(token.rev,draft=>{
      const item=draft.pages.find(p=>p.id===token.id)
      if(!item || item.archived) throw new Error('书页已变化')
      // A second legacy bubble has no turn receipt, even inside the five-second window.
      appendNote(item,{note:text},now,'cat')
    })
  }
  function before(c) {
    const out=wake(c)
    // On capable hosts, a missing receipt is never permission to save the first bubble.
    if(!gate || c.replyDeliveryAvailable!==true) return out
    gate.delivery=randomUUID()
    return {...out,requestReplyDelivery:gate.delivery}
  }
  function after(c,delivered=false) {
    const g=gate,now=clock()
    if(delivered) {
      if(!g?.delivery || c.replyDelivery!==g.delivery) return
    } else if(g?.delivery) {
      return
    } else {
      const activeKey=g?.key || pendingNote?.key
      if(!activeKey || c.sessionKey!==activeKey) return
    }
    gate=null
    const token=pendingNote
    pendingNote=null
    if(token) {
      if(Array.isArray(c.messages) && !c.messages.some(excludesRecord)) attachNote(c,now,token)
      return
    }
    if(!g || g.key!==c.sessionKey) return
    if(now<g.at || g.expires<=now || (!delivered && (c.triggerIsOwner!==true || String(c.triggerUserId)!==g.id))) return
    if(!Array.isArray(c.messages) || c.messages.some(s=>typeof s!=='string'||excludesRecord(s))) {
      reset()
      return
    }
    let d
    if(g.choice && c.messages.length===1 && /^(?:前者|后者)[！。!]*$/.test(String(c.messages[0]).trim())) {
      d={...g.choice.intent,id:g.choice.ids[String(c.messages[0]).trim().startsWith('前')?0:1]}
    } else {
      const intent=listen(c.messages)
      if(!intent) { gate=null; return }
      if(!intent.title && c.messages.some(s=>String(s).includes('《'))) { gate=null; return }
      d=target(intent,g)
    }
    gate=null
    if(!d) return
    const store=db(),b=store.read()
    if(!b?.enabled || !belongs(b,g.key) || b.rev!==g.rev) return
    const hits=match(b.pages,d)
    if (hits.length>1) {
      feedback={rev:b.rev,at:now,text:'暂未写入，版本还分不清'}
      if(hits.length===2 && !hits.some(p=>p.archived || p.access==='local') && b.recall && !b.grant && ['note','add'].includes(d.op)) {
        choice={key:g.key,rev:b.rev,ids:hits.map(p=>p.id),intent:d,expires:now+5*minute}
      }
      return
    }
    const page=hits[0]
    if(d.op==='rethink' && g.noteId && g.ref?.id===page?.id) d.replyTo=g.noteId
    if(d.op==='gift') {
      const origin=match(b.pages,d.from)
      if(origin.length!==1 || origin[0].archived || !page || page.id===origin[0].id ||
        page.gifts?.some(x=>x.from===origin[0].id)) return
      if(!delivered && (!g.ref || (g.ref.id!==page.id && g.ref.id!==origin[0].id))) return
      d={...d,fromId:origin[0].id,...(!delivered?{maxFoldAt:g.at}:{})}
    }
    if(d.op==='offer' && (!page?.fold || (!delivered && page.fold.at>g.at))) return
    if(d.op==='fold' && page?.access==='local') return
    if(page?.archived && d.op!=='restore') return
    if(d.op!=='add' && !page) return
    if(d.op==='add' && page) {
      if(page.title!==d.title || (d.version && d.version!==page.version) || (d.source && d.source!==page.source)) return
      d={...d,id:page.id,op:'edit',tags:[...new Set([...page.tags,...d.tags])].slice(0,8)}
    } else if(page) d.id=page.id
    const fields=[d.op==='edit'?'add':d.op,d.title,d.version||page?.version||'',d.source||page?.source||'',d.note,d.tags]
    if(d.fromId || d.scene) fields.push(d.fromId||d.scene)
    const tagFor=id=>fingerprint(b,[id,...fields])
    const existing=page && tagFor(page.id)
    if(existing) {
      // Pre-0.1.2 keys have no page id. Read them for the original window only.
      const legacy=fingerprint(b,fields)
      if(b.seen.some(x=>!x.undone && (x.key===existing || x.key===legacy) &&
          x.at<=now && now-x.at<2*minute)) return
    }
    const capture=draft=>{
      apply(draft,d,now,'cat',delivered)
      stamp(draft,d.op,now)
      const tag=existing || tagFor(draft.undo.id)
      draft.undo.chatKey=tag
      draft.seen=[{key:tag,at:now},...draft.seen.slice(0,31)]
    }
    let saved
    try { saved=store.write(b.rev,capture) }
    catch(error) {
      if(!(error instanceof RotationPending)) throw error
      problem=true
      // The write committed. Never replay it or infer success from the title.
      // A later note must still pass every normal check in attachNote.
      saved=store.read()
      if(!saved?.enabled || saved.rev!==error.rev || !belongs(saved,g.key) || !saved.undo) return
    }
    if(!delivered && c.messages.length===1 && !d.note && !g.choice && (d.op==='add'||d.op==='edit')) {
      pendingNote={key:g.key,at:now,id:saved.undo.id,rev:saved.rev}
    }
  }

  function change(d) {
    const store=db()
    // A disk error can occur after the new book has become authoritative.
    // Revoke pending consent before either operation can commit.
    if(['recover','pause','isolate','active','quotes','recall','access'].includes(d.op)) {
      reset()
      enroll=null
    }
    if(d.op==='recover'||d.op==='isolate') {
      const b=d.op==='isolate'?store.isolate(d.ticket):store.restore(d.name,d.ticket,clock())
      problem=false
      quietWriteFailed=false
      return describe(b)
    }
    if(d.op==='backup') return describe(store.backup(d.rev))
    let selected
    const b=store.write(d.rev,b=>{
      if(d.op==='draw') {
        const query=d.query===undefined?'':d.query
        if(typeof query!=='string' || query.length>80) throw new Error('请缩短搜索内容')
        const pick=draw(find(b.pages,query))
        if(!pick) return NO_CHANGE
        pick.lastRead=clock()
        selected=pick.id
      } else if(['pause','recall','active','quotes'].includes(d.op)) {
        if(d.op!=='pause' && d.value!==false) throw new Error('请在主人私聊重新选择并验证')
        if(b.retryAfter!==undefined && b.retryAfter<=clock()) delete b.retryAfter
        reduce(b,d.op)
      } else if(d.op==='dismiss') b.dismissed=true
      else {
        if(!['undo','archive','restore','edit','add','note','correct','linkNote','fold','unfold','access','gift','unlink'].includes(d.op))
          throw new Error('未知操作')
        const now=clock()
        apply(b,d,now)
        stamp(b,d.op,now)
      }
    })
    if(d.op==='pause'||d.op==='recall') quietWriteFailed=false
    reset()
    return {...describe(b),selected}
  }

  function view() {
    const store=db(), b=store.read()
    const result={...describe(b),problem}
    const now=clock()
    const state=(b?.grant || b?.retryAfter>now) && store.rhythmState(b,now)
    const alert=warning(b,state)
    if(alert) result.warning=alert
    if(state==='unavailable') result.rateWarning=true
    if(feedback && feedback.rev===b?.rev && clock()-feedback.at<5*minute) result.feedback=feedback.text
    // An inaccessible sidecar must not hide a readable book or offer a repair.
    try { if(b && store.hasDamagedStage()) result.canIsolate=true }
    catch { result.problem=true }
    return result
  }

  return {
    id:'hakimi-scrapbook',name:'猫猫的私藏册',version:'0.2.2',module:'daily',
    capsuleId:'hakimi-scrapbook',capsuleLabel:'私藏册',
    description:'上个月还嫌前奏太长，今天她却给那段写了追评。和猫猫留一本音乐与影片手账，也许哪天，她会挑个好时候把那一页递给你。主人 QQ 私聊 · 本地保存。',
    commands:{'/私藏':command},
    hooks:{
      onMessage:incoming,
      onBeforeWake(c){ try { return before(c) } catch { problem=true; cancel(); return {} } },
      onAfterReply(c){ try { after(c) } catch { problem=true; reset() } },
      onReplyDelivered(c){ try { after(c,true) } catch { problem=true; reset() } }
    },
    setupGuide:()=>({
      title:'猫猫的私藏册',summary:'先翻一页虚构手记。'+help+'收到说明后，五分钟内再发一句普通文字验证。',
      panelAction:'panel',panelTitle:'猫猫的私藏册',panelHeight:750,
      checks:[{id:'local',status:'ok',label:'本机明文存储 · 无需网络或密钥'}]
    }),
    actions:{
      view:action('读取书页',view),
      preview:action('预览本机备份',d=>db().preview(d.name)),
      change:action('更新私藏册',change)
    }
  }
}
