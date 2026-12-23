import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { safeText, source, labels } from './pages.mjs'

const limit=4*1024*1024
// v0.1.1 books could already occupy every byte. Only the variable cost of
// the two flags, timestamp and one rotation marker may exceed that budget.
const markerBytes=',"rollbackRev":""'.length+36
const maxFile=limit+2+15+markerBytes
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
function page(p) {
  check(p && validId(p.id) && date(p.created) && date(p.lastRead) && typeof p.archived==='boolean')
  check(['音乐','影片','其他'].includes(p.kind))
  check(source(p.source)===p.source)
  safeText(p.title,72,true)
  safeText(p.version,24)
  safeText(p.author,48)
  labels(p.tags)
  check(Array.isArray(p.notes) && p.notes.length<=150)
  for(const n of p.notes) {
    check(date(n.at))
    safeText(n.text,160,true)
  }
}
function validate(b) {
  check(b?.schema===1 && validId(b.rev) && validId(b.salt) && digest(b.binding))
  check(b.rollbackRev===undefined || validId(b.rollbackRev))
  check(date(b.updated) && typeof b.enabled==='boolean' && typeof b.recall==='boolean')
  check(Array.isArray(b.pages) && b.pages.length<=2000 && new Set(b.pages.map(p=>p.id)).size===b.pages.length)
  b.pages.forEach(page)
  if (b.undo!==null) {
    check(validId(b.undo?.id))
    check(b.undo.chatKey===undefined || digest(b.undo.chatKey))
    if (b.undo.before!==null) {
      page(b.undo.before)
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
      check(!['snapshot','previous','rollback','interrupted','damaged'].some(n=>inspect(file(n))),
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
  function bind(key) {
    return withRotation(()=>{
      let b=read()
      if(b) {
        check(belongs(b,key),'请检查原有绑定')
        if(b.enabled) return b
        return change(b,next=>{ next.enabled=true },{keepPrevious:true})
      }
      const salt=randomUUID()
      b={schema:1,salt,binding:hash(salt+'|'+key),rev:randomUUID(),updated:Date.now(),
        enabled:true,recall:false,pages:[],undo:null,seen:[]}
      replace('book',encode(b))
      return b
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
  return {
    read,bind,belongs:key=>belongs(read(),key),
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
    restore:(name,ticket)=>underLock(()=>{
      const s=snapshot(name)
      check(s.ticket===ticket,'请重新预览备份')
      const next={...s.data,rev:randomUUID(),updated:Date.now(),recall:false,enabled:false}
      delete next.rollbackRev
      if(s.b) return commit(s.b,next,{isolate:s.pending,staged:s.staged})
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
