import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { safeText, source, labels, scenes } from './pages.mjs'
import { reduce } from './consent.mjs'

const limit=4*1024*1024
// v0.1.1 books could already occupy every byte. Only the variable cost of
// the two flags, timestamp and one rotation marker may exceed that budget.
const markerBytes=',"rollbackRev":""'.length+36
const maxFile=limit+2+15+markerBytes
const maxRhythm=2048
function fits(b,bytes) {
  const flags=Number(!b.enabled)+Number(!b.recall)
  return bytes<=limit+flags+String(b.updated).length-1+(b.rollbackRev ? markerBytes : 0)
}
export const NO_CHANGE=Symbol('no change')
// Only a failed backup promotion after the book rename carries a committed revision.
export class RotationPending extends Error {
  constructor(rev,cause) {
    super('原册已更新，备份切换未完成，请刷新并预览备份',{cause})
    this.rev=rev
  }
}
const hash=s=>createHash('sha256').update(s).digest('hex')
const validId=s=>typeof s==='string' && /^[0-9a-f-]{36}$/.test(s)
const digest=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s)
const date=n=>Number.isSafeInteger(n) && n>=0 && n<8640000000000000
const day=86_400_000
function diskIssue(error) {
  switch(error?.code) {
    case 'ENOSPC': case 'EDQUOT': return '空间不足'
    case 'EPERM': case 'EACCES': case 'EROFS': return '无写入权限'
    case 'EBUSY': return '文件被占用'
    case 'ENOENT': return '文件缺失'
    default: return '文件操作异常'
  }
}
const check=(ok,msg='册页损坏或版本不支持，请检查备份')=>{ if (!ok) throw new Error(msg) }
const actor=by=>by==='owner'||by==='cat'
function page(p,ids,modern) {
  check(p && validId(p.id) && date(p.created) && date(p.lastRead) && typeof p.archived==='boolean')
  check(['音乐','影片','其他'].includes(p.kind))
  check(source(p.source)===p.source)
  safeText(p.title,72,true)
  safeText(p.version,24)
  safeText(p.author,48)
  labels(p.tags)
  check(Array.isArray(p.notes) && p.notes.length<=150)
  check(p.priorCount===undefined || (modern && Number.isInteger(p.priorCount) && p.priorCount>0 && p.priorCount<=p.notes.length))
  if(!modern) check(!['by','access','opt','period','fold','offered','gifts'].some(k=>k in p))
  check(p.by===undefined || actor(p.by))
  check(p.access===undefined || ['topic','active','local'].includes(p.access))
  check(p.opt===undefined || validId(p.opt))
  check(p.period===undefined || (validId(p.period) && p.by==='cat'))
  for(const mark of [p.fold,p.offered]) if(mark!==undefined)
    check(actor(mark.by) && date(mark.at) && scenes.includes(mark.scene))
  if(p.gifts!==undefined) {
    check(Array.isArray(p.gifts) && new Set(p.gifts.map(g=>g.from)).size===p.gifts.length)
    for(const g of p.gifts) {
      check(ids.has(g.from) && g.from!==p.id && date(g.at) && actor(g.by))
      safeText(g.reason,80)
    }
  }
  const notes=new Map()
  for(const n of p.notes) {
    check(date(n.at))
    safeText(n.text,160,true)
    check(n.edited===undefined || (modern && n.edited===true))
    if(n.id===undefined) {
      check(n.by===undefined && n.quote===undefined && n.verifiedQuote===undefined && n.type===undefined && n.replyTo===undefined)
      continue
    }
    check(modern && validId(n.id) && !notes.has(n.id) && actor(n.by))
    check(n.type==='note' || (n.type==='rethink' && n.by==='cat'))
    check(n.quote===undefined || (validId(n.quote) && n.by==='cat' && !n.edited))
    if(n.verifiedQuote!==undefined)
      check(n.quote===undefined && validId(n.verifiedQuote) && n.by==='cat' && !n.edited)
    if(n.replyTo!==undefined) check(notes.has(n.replyTo) && (n.type!=='rethink' || notes.get(n.replyTo).by==='cat'))
    check(n.linkedBy===undefined || (n.linkedBy==='owner' && n.type==='rethink' && n.replyTo))
    notes.set(n.id,n)
  }
}
function validate(b) {
  check([1,2].includes(b?.schema) && validId(b.rev) && validId(b.salt) && digest(b.binding))
  check(b.rollbackRev===undefined || validId(b.rollbackRev))
  check(date(b.updated) && typeof b.enabled==='boolean' && typeof b.recall==='boolean')
  if(b.schema===1) check(b.grant===undefined && b.legacy===undefined && b.last===undefined)
  if(b.legacy!==undefined) check(b.legacy===true && b.enabled && b.recall)
  if(b.grant!==undefined) {
    const g=b.grant
    check(g && validId(g.id) && date(g.at) && typeof g.active==='boolean' && b.enabled && b.recall && !b.legacy)
    check((g.quote===undefined && g.since===undefined) || (validId(g.quote) && date(g.since) && g.since>=g.at))
    if(g.verifiedQuote!==undefined) {
      const permission=g.verifiedQuote
      check(g.quote===undefined && validId(permission?.id) && date(permission.since) && permission.since>=g.at)
    }
  }
  if(b.schema===2) check(!b.recall || b.legacy || b.grant)
  if(b.last!==undefined) check(date(b.last.at) && ['收下一页','添一句','添追评','整理','折角','递出','回礼','撤销'].includes(b.last.kind))
  check(b.dismissed===undefined || b.dismissed===true)
  check(b.fresh===undefined || (b.fresh===true && b.schema===2 && !b.grant))
  check(b.retryAfter===undefined || (b.schema===2 && date(b.retryAfter)))
  check(Array.isArray(b.pages) && b.pages.length<=2000 && new Set(b.pages.map(p=>p.id)).size===b.pages.length)
  const ids=new Set(b.pages.map(p=>p.id))
  for(const p of b.pages) page(p,ids,b.schema===2)
  if (b.undo!==null) {
    check(validId(b.undo?.id))
    check(b.undo.chatKey===undefined || digest(b.undo.chatKey))
    if (b.undo.before!==null) {
      page(b.undo.before,ids,b.schema===2)
      check(b.undo.before.id===b.undo.id)
    }
  }
  check(Array.isArray(b.seen) && b.seen.length<=32 && b.seen.every(x=>
    digest(x.key)&&date(x.at)&&(x.undone===undefined || typeof x.undone==='boolean')))
  return b
}

function encode(b) {
  const data=JSON.stringify(validate(b))
  check(fits(b,Buffer.byteLength(data)),'已达到容量上限，原文件未改动')
  return data
}
function decode(data) {
  const bytes=Buffer.byteLength(data)
  try {
    const b=JSON.parse(data)
    // A restorable snapshot must also fit when reserialized.
    encode(b)
    check(fits(b,bytes),'文件超出容量，请检查备份')
    return b
  } catch(error) {
    if(bytes>limit) throw new Error('文件超出容量，请检查备份')
    throw error
  }
}

export function belongs(b, key) {
  return !!b && b.binding===hash(b.salt+'|'+key)
}
export function fingerprint(b, intent) {
  return hash(b.salt+JSON.stringify(intent))
}

// All names except the atomic temporary suffix are fixed. Never accept a caller's path.
export function storage(home) {
  check(typeof home==='string' && path.isAbsolute(home) && path.basename(home)==='plugin-sandbox-home',
    '未找到插件沙箱，已停止读写')
  const dir=path.join(home,'hakimi-scrapbook')
  const file=n=>path.join(dir,n+'.json')
  const inspect=(f,folder=false)=>{
    const st=fs.lstatSync(f,{throwIfNoEntry:false})
    if(st) check(!st.isSymbolicLink() && (folder ? st.isDirectory() : st.isFile() && st.nlink===1),
      '存储位置异常，已停止读写')
    return st
  }
  function ensure() {
    check(inspect(home,true),'未找到插件沙箱')
    if (!inspect(dir,true)) fs.mkdirSync(dir,{mode:0o700})
    check(inspect(dir,true))
  }
  function raw(n) {
    ensure()
    const f=file(n)
    const st=inspect(f)
    if(!st) return null
    check(st.size<=maxFile,'文件超出容量，请检查备份')
    return fs.readFileSync(f,'utf8')
  }
  function read() {
    const s=raw('book')
    if(s===null) {
      check(!['snapshot','previous','rollback','interrupted','damaged','rhythm'].some(n=>inspect(file(n))),
        '册子缺失，请先从备份恢复')
      return null
    }
    return decode(s)
  }
  function replace(n,data) {
    const f=file(n)
    inspect(f)
    const tmp=path.join(dir,randomUUID()+'.tmp')
    const fd=fs.openSync(tmp,'wx',0o600)
    try {
      try {
        fs.writeFileSync(fd,data,'utf8')
        fs.fsyncSync(fd)
      } finally { fs.closeSync(fd) }
      fs.renameSync(tmp,f)
    } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp) }
  }
  // The active book is the commit point. Before that rename the source is
  // untouched. After it, a matching staged copy is the next automatic backup.
  function isNextBackup(active,prior,identity) {
    check(active && active.binding===prior.binding,'请先检查恢复中的备份')
    if(active.rev===prior.rev) {
      check(hash(JSON.stringify(active))===identity,'请先检查恢复中的备份')
      return false
    }
    check(active.rollbackRev===prior.rev,'请先检查恢复中的备份')
    return true
  }
  function finishRotation() {
    const pending=raw('rollback')
    if(pending===null) return
    if(!isNextBackup(read(),decode(pending),hash(pending))) {
      fs.unlinkSync(file('rollback'))
      return
    }
    inspect(file('previous'))
    fs.renameSync(file('rollback'),file('previous'))
  }
  function commit(prior,next,{isolate=false,staged=false}={}) {
    // Preflight both images before settling a confirmed restore. If staging
    // the new book fails, the last committed rollback target stays available.
    next.rollbackRev=prior.rev
    const data=encode(next)
    const backup=encode(prior)
    inspect(file('previous'))
    if(isolate) preservePending()
    else if(staged) finishRotation()
    replace('rollback',backup)
    replace('book',data)
    try {
      inspect(file('previous'))
      fs.renameSync(file('rollback'),file('previous'))
    } catch(cause) {
      throw new RotationPending(next.rev,cause)
    }
    return next
  }
  function underLock(fn) {
    ensure()
    const lock=path.join(dir,'.writing')
    const prior=inspect(lock)
    if(prior && Date.now()-prior.mtimeMs>120000) fs.unlinkSync(lock)
    const fd=fs.openSync(lock,'wx',0o600)
    try { return fn() } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
  }
  function withRotation(fn) {
    return underLock(()=>{
      finishRotation()
      return fn()
    })
  }
  function bind(key,approval) {
    return withRotation(()=>{
      let b=read()
      if(approval) check(approval.rev===(b?.rev??null),'册子刚有变化，请重新验证')
      let initialJournal
      const grant=d=>{
        const first=d.schema===1 || d.fresh===true
        approval.apply(d)
        if(d.grant) {
          if(!inspect(file('rhythm'))) {
            const at=approval.now
            check(date(at) && date(at+7*day))
            initialJournal={v:1,book:fingerprint(d,'rhythm'),at,until:first?0:at+7*day,items:[]}
            if(!first) initialJournal.rebuiltAt=at
          }
          delete d.fresh
        }
      }
      // Commit consent first. Interruption here leaves automatic hints OFF.
      function activated(next) {
        if(initialJournal) {
          check(!inspect(file('rhythm')),'限频记录已变化，请重新核对')
          replace('rhythm',JSON.stringify(initialJournal))
        }
        return next
      }
      if(b) {
        check(belongs(b,key),'请检查原有绑定')
        if(approval) return activated(change(b,grant,{keepPrevious:!b.enabled && !approval.migrate}))
        if(b.enabled) return b
        return change(b,next=>{ next.enabled=true },{keepPrevious:true})
      }
      const salt=randomUUID()
      b={schema:1,salt,binding:hash(salt+'|'+key),rev:randomUUID(),updated:Date.now(),
        enabled:true,recall:false,pages:[],undo:null,seen:[]}
      if(approval) {
        b.schema=2
        b.fresh=true
        b.dismissed=true
        grant(b)
      }
      replace('book',encode(b))
      return activated(b)
    })
  }
  function current(rev) {
    const b=read()
    check(b && b.rev===rev,'册子刚有变化，请先刷新')
    return b
  }
  function change(b,fn,{keepPrevious=false}={}) {
    const next=structuredClone(b)
    delete next.rollbackRev
    if(fn(next)===NO_CHANGE) return b
    next.rev=randomUUID()
    next.updated=Date.now()
    if(!keepPrevious) return commit(b,next)
    replace('book',encode(next))
    return next
  }
  // Only explicit recovery can inspect an unreadable book. Never follow a
  // link or load an oversized file. A corrupt image is evidence, not a source.
  function fileImage(n) {
    const f=file(n)
    const st=inspect(f)
    if(!st) return null
    if(st.size>maxFile) return {identity:[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs]}
    const bytes=fs.readFileSync(f)
    return {identity:hash(bytes),bytes}
  }
  function recoveryImage(n) {
    const image=fileImage(n)
    if(!image?.bytes) return image
    const {bytes,identity}=image
    try { return {identity,book:decode(bytes.toString('utf8'))} }
    catch { return {identity} }
  }
  function preservePending() {
    // Never promote an unreadable file. Leave the original bytes available
    // even if a later write fails. Only called under the lock after confirmation.
    check(!inspect(file('interrupted')),'请先停用插件，另存并移走原位置的中断副本')
    fs.renameSync(file('rollback'),file('interrupted'))
  }
  function classifyStage(activeBook,pending) {
    if(!activeBook || !pending?.book) return {verified:false,staged:false}
    try { return {verified:true,staged:isNextBackup(activeBook,pending.book,pending.identity)} }
    catch { return {verified:false,staged:false} }
  }
  function isolation() {
    const active=recoveryImage('book')
    check(active?.book,'当前册不可用，请先检查备份')
    const pending=recoveryImage('rollback')
    check(pending && !classifyStage(active.book,pending).verified,'未发现可隔离的损坏副本，请刷新')
    const ticket=hash(JSON.stringify(['current',active.identity,pending.identity]))
    return {data:active.book,ticket}
  }
  function snapshot(name) {
    check(['snapshot','previous'].includes(name),'请选择本机备份')
    const active=recoveryImage('book')
    const b=active?.book
    const pending=recoveryImage('rollback')
    // Resolve the logical previous revision without moving either backup.
    // A duplicate from before the commit point is not a recovery source.
    const {verified,staged}=classifyStage(b,pending)
    const preserved=!b && !pending ? recoveryImage('interrupted') : null
    const previous=(b || name==='previous') ? fileImage('previous') : null
    let data,source
    if(name==='previous' && staged) {
      data=pending.book
      source=pending.identity
    } else {
      const selected=name==='previous'?previous:fileImage(name)
      check(selected,'该备份尚不存在')
      check(selected.bytes,'文件超出容量，请检查备份')
      data=decode(selected.bytes.toString('utf8'))
      source=selected.identity
    }
    const known=b || pending?.book || preserved?.book
    if(known) check(known.binding===data.binding,'不允许跨册恢复')
    // Also bind the physical backup that a successful restore would replace.
    const ticket=hash(JSON.stringify([name,source,active?.identity,pending?.identity,
      previous?.identity,preserved?.identity]))
    return {data,b,damaged:!!active && !b,pending:!!pending && !verified,staged,ticket}
  }
  // This small journal never rotates a book backup and never participates in undo.
  function rhythm(b) {
    const f=inspect(file('rhythm'))
    check(f && f.size<=maxRhythm,'限频记录不可用，自动候选已暂停')
    const r=JSON.parse(raw('rhythm'))
    check(r?.v===1 && r.book===fingerprint(b,'rhythm') && date(r.at) && date(r.until))
    if(r.rebuiltAt!==undefined) check(date(r.rebuiltAt) && r.rebuiltAt<=r.at && r.until>=r.rebuiltAt+7*day)
    check(Array.isArray(r.items) && r.items.length<=7 && r.items.every(x=>digest(x.key) &&
      date(x.at) && x.at<=r.at && x.at+day<=r.until))
    return r
  }
  // Only after a confirmed same-book restore, under the write lock. A failed
  // reservation may have left the only copy of the deadline in the active book.
  function keepQuiet(prior,next,now) {
    const until=prior.retryAfter
    if(!(until>now) || next.retryAfter>=until) return
    check(prior.salt===next.salt,'不允许跨册恢复')
    const candidate={...next,retryAfter:until}
    if(fits(candidate,Buffer.byteLength(JSON.stringify(candidate)))) {
      next.retryAfter=until
      return
    }
    // A full snapshot has no metadata budget left. Never replace an unverified
    // journal. Extending an existing one first is safe even if commit then fails.
    try {
      const r=rhythm(prior)
      if(r.until>=until) return
      const data=JSON.stringify({...r,until})
      check(Buffer.byteLength(data)<=maxRhythm)
      replace('rhythm',data)
    } catch {
      throw new Error('册子已满，无法保留静默，请检查限频记录或等静默结束再恢复')
    }
  }
  function reserve(rev,now,ids) {
    return underLock(()=>{
      const b=current(rev)
      if(!b.enabled || !b.grant || !date(now)) return null
      const r=rhythm(b)
      if(now<r.at || now<b.grant.at || inspect(file('rollback'))) return null
      if(ids && (now<r.until || now<b.retryAfter)) return null
      const items=r.items.filter(x=>now-x.at<7*day)
      let id=null
      if(ids) {
        if(items.length>=7) return null
        const keys=new Set(items.map(x=>x.key))
        const fresh=p=>r.rebuiltAt===undefined || p.created>=r.rebuiltAt ||
          (p.fold?.by==='owner' && p.fold.at>=r.rebuiltAt)
        const marks=new Map(b.pages.filter(fresh).map(p=>[p.id,fingerprint(b,[p.title,p.version]
          .map(s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'')))]))
        id=ids.find(x=>marks.has(x) && !keys.has(marks.get(x)))
        if(!id) return null
        items.push({key:marks.get(id),at:now})
      }
      const until=Math.max(r.until,now+day)
      check(date(until))
      const next={v:1,book:r.book,at:now,until,items}
      if(r.rebuiltAt!==undefined) next.rebuiltAt=r.rebuiltAt
      replace('rhythm',JSON.stringify(next))
      return id || true
    })
  }
  return {
    read,bind,belongs:key=>belongs(read(),key),reserve,
    rhythmState(b,now) {
      try {
        const r=rhythm(b)
        return now<r.rebuiltAt+7*day?'rebuilt':'ok'
      } catch { return 'unavailable' }
    },
    // A read-only UI hint. Isolation always rechecks both files under lock.
    hasDamagedStage() {
      ensure()
      const pending=recoveryImage('rollback')
      if(!pending) return false
      if(!pending.book) return true
      const active=recoveryImage('book')?.book
      return !!active && !classifyStage(active,pending).verified
    },
    write:(rev,fn)=>withRotation(()=>change(current(rev),fn)),
    backup:rev=>withRotation(()=>{ const b=current(rev); replace('snapshot',encode(b)); return b }),
    preview:name=>underLock(()=>{
      const {data,ticket,pending,b,staged}=name==='current'?isolation():snapshot(name)
      return {ticket,count:data.pages.length,at:data.updated,pending:!!pending,canIsolate:!!(b && pending),staged:!!staged}
    }),
    isolate:ticket=>underLock(()=>{
      const current=isolation()
      check(current.ticket===ticket,'请重新预览当前册')
      preservePending()
      return current.data
    }),
    restore:(name,ticket,now=Date.now())=>underLock(()=>{
      const s=snapshot(name)
      check(s.ticket===ticket,'请重新预览备份')
      const next={...s.data,rev:randomUUID(),updated:Date.now()}
      reduce(next,'pause')
      // Only a provably fresh album can initialize a missing journal immediately.
      if(!s.b || (s.b.schema===2 && !s.b.fresh)) {
        next.schema=2
        delete next.fresh
      }
      delete next.rollbackRev
      if(s.b) {
        keepQuiet(s.b,next,now)
        return commit(s.b,next,{isolate:s.pending,staged:s.staged})
      }
      const data=encode(next)
      if(s.damaged) check(!inspect(file('damaged')),'请先停用插件，另存并移走原位置的损坏副本')
      if(s.pending) preservePending()
      if(s.damaged) fs.renameSync(file('book'),file('damaged'))
      try { replace('book',data) }
      catch(error) {
        if(s.damaged) {
          try {
            check(!inspect(file('book')),'原册位置已被占用')
            fs.renameSync(file('damaged'),file('book'))
          } catch(rollbackError) {
            const detail='恢复写入失败，'+diskIssue(error)+'。原件回退失败，'+diskIssue(rollbackError)
            throw new AggregateError([error,rollbackError],detail+'。请停用插件并检查数据目录的损坏副本')
          }
        }
        throw error
      }
      return next
    })
  }
}
