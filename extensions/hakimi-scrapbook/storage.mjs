import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { safeText, source, labels } from './pages.mjs'

const limit=4*1024*1024
export const NO_CHANGE=Symbol('no change')
const hash=s=>createHash('sha256').update(s).digest('hex')
const validId=s=>typeof s==='string' && /^[0-9a-f-]{36}$/.test(s)
const digest=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s)
const date=n=>Number.isSafeInteger(n) && n>=0 && n<8640000000000000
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
    check(st.size<=limit,'文件超出容量，请检查备份')
    return fs.readFileSync(f,'utf8')
  }
  function read() {
    const s=raw('book')
    if(s===null) {
      check(raw('snapshot')===null && raw('previous')===null && !inspect(file('rollback')),'册子缺失，请先从备份恢复')
      return null
    }
    return validate(JSON.parse(s))
  }
  function save(n,b) {
    const data=JSON.stringify(validate(b))
    check(Buffer.byteLength(data)<=limit,'已达到容量上限，原文件未改动')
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
  function finishRestore() {
    const pending=raw('rollback')
    if(pending===null) return
    const prior=validate(JSON.parse(pending)), active=read()
    check(active && active.binding===prior.binding,'请先检查恢复中的备份')
    if(active.rev===prior.rev) {
      check(JSON.stringify(active)===pending,'请先检查恢复中的备份')
      fs.unlinkSync(file('rollback'))
      return
    }
    check(active.rollbackRev===prior.rev,'请先检查恢复中的备份')
    inspect(file('previous'))
    fs.renameSync(file('rollback'),file('previous'))
  }
  function locked(fn) {
    ensure()
    const lock=path.join(dir,'.writing')
    const prior=inspect(lock)
    if(prior && Date.now()-prior.mtimeMs>120000) fs.unlinkSync(lock)
    const fd=fs.openSync(lock,'wx',0o600)
    try {
      finishRestore()
      return fn()
    } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
  }
  function bind(key) {
    return locked(()=>{
      let b=read()
      if(b) {
        check(belongs(b,key),'请检查原有绑定')
        if(b.enabled) return b
        return change(b,next=>{ next.enabled=true },{keepPrevious:true})
      }
      const salt=randomUUID()
      b={schema:1,salt,binding:hash(salt+'|'+key),rev:randomUUID(),updated:Date.now(),
        enabled:true,recall:false,pages:[],undo:null,seen:[]}
      save('book',b)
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
    validate(next)
    if(!keepPrevious) save('previous',b)
    save('book',next)
    return next
  }
  function snapshot(name) {
    check(['snapshot','previous'].includes(name),'请选择本机备份')
    const s=raw(name)
    check(s!==null,'该备份尚不存在')
    const data=validate(JSON.parse(s))
    const st=inspect(file('book'))
    // Never load an oversized file. Bind confirmation to its filesystem identity.
    const oversized=st && st.size>limit
    const active=oversized ? [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs] : raw('book')
    let b
    if(typeof active==='string') {
      try { b=validate(JSON.parse(active)) } catch { /* manual recovery only */ }
    }
    if (b) check(b.binding===data.binding,'不允许跨册恢复')
    return { data,b,damaged:!!st && !b,ticket:hash(JSON.stringify([name,s,active])) }
  }
  return {
    read,bind,belongs:key=>belongs(read(),key),
    write:(rev,fn)=>locked(()=>change(current(rev),fn)),
    backup:rev=>locked(()=>{ const b=current(rev); save('snapshot',b); return b }),
    preview:name=>locked(()=>{
      const {data,ticket}=snapshot(name)
      return {ticket,count:data.pages.length,at:data.updated}
    }),
    restore:(name,ticket)=>locked(()=>{
      const s=snapshot(name)
      check(s.ticket===ticket,'请重新预览备份')
      const next={...s.data,rev:randomUUID(),updated:Date.now(),recall:false,enabled:false}
      delete next.rollbackRev
      if(s.b) {
        inspect(file('previous'))
        next.rollbackRev=s.b.rev
        save('rollback',s.b)
      } else if(s.damaged) {
        check(!inspect(file('damaged')),'请先另存已有的损坏副本')
        fs.renameSync(file('book'),file('damaged'))
      }
      try { save('book',next) }
      catch(error) {
        if(s.damaged && !inspect(file('book'))) fs.renameSync(file('damaged'),file('book'))
        throw error
      }
      if(s.b) finishRestore()
      return next
    })
  }
}
