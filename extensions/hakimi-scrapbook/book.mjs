import {randomUUID} from 'node:crypto'
import {safeText,source,labels,match,scenes} from './pages.mjs'
import {included} from './prompts.mjs'

const requireValue=(ok,msg='无法确认这次整理，请刷新后重试')=>{ if(!ok) throw new Error(msg) }
const original=n=>n.by==='cat' && !n.edited && n.id
const stripQuote=n=>{
  const copy={...n}
  delete copy.quote
  delete copy.verifiedQuote
  return copy
}
function local(p) {
  p.access='local'
  delete p.opt
  delete p.fold
  p.notes=p.notes.map(stripQuote)
}
function metadata(old,d,now,by,grant) {
  const src=source(d.source??old?.source)
  const kind=d.kind??old?.kind??(src.startsWith('BV')?'影片':src?'音乐':'其他')
  requireValue(['音乐','影片','其他'].includes(kind),'请选择作品类型')
  const base=old || {id:randomUUID(),created:now,by,lastRead:0,archived:false,notes:[]}
  if(!old && by==='cat' && grant) base.period=grant.id
  const p={...base,kind,source:src,title:safeText(d.title??old?.title,72,true),
    author:safeText(d.author??old?.author??'',48),version:safeText(d.version??old?.version??'',24),
    tags:labels(d.tags??old?.tags??[])}
  if(old && ['title','version','author','source'].some(k=>old[k]!==p[k])) {
    local(p)
    if(p.notes.length) p.priorCount=p.notes.length
  }
  return p
}
export function appendNote(p,d,now,by,deliveredGrant) {
  requireValue(p.notes.length<150,'此页已写满批注')
  const n={id:randomUUID(),by,at:now,text:safeText(d.note,160,true),type:d.op==='rethink'?'rethink':'note'}
  const permission=deliveredGrant?.verifiedQuote
  if(by==='cat' && permission && now>=permission.since && included(p,deliveredGrant))
    n.verifiedQuote=permission.id
  if(d.replyTo) {
    requireValue(p.notes.some(x=>x.id===d.replyTo && (n.type!=='rethink' || original(x))),'找不到原句')
    n.replyTo=d.replyTo
  } else if(n.type==='rethink') {
    const originals=p.notes.slice(p.priorCount||0).filter(original)
    if(originals.length===1) n.replyTo=originals[0].id
  }
  p.notes=[...p.notes,n]
}
function undo(b) {
  const u=b.undo
  requireValue(u,'没有可撤销的操作')
  const i=b.pages.findIndex(p=>p.id===u.id)
  requireValue(i>=0,'找不到原页')
  if(u.before) b.pages[i]=u.before
  else b.pages.splice(i,1)
  const entry=b.seen.find(x=>x.key===u.chatKey && !x.undone)
  if(entry) entry.undone=true
  b.undo=null
}
function fold(p,scene,at,by) {
  requireValue(scenes.includes(scene) && !p.archived && p.access!=='local','请先确认书页范围和折角情境')
  p.fold={by,at,scene}
}
function offer(p,at,by) {
  requireValue(p.fold && !p.archived,'此页没有预留')
  p.offered={at,by,scene:p.fold.scene}
  delete p.fold
}
// Only trusted call sites choose the actor. Form fields never set provenance.
export function apply(b,d,now,by='owner',delivered=false) {
  if(d.op==='undo') return undo(b)
  if(b.schema===1 && !b.grant) {
    b.fresh=true
    if(b.recall) b.legacy=true
  }
  const i=d.op==='add'?-1:b.pages.findIndex(x=>x.id===d.id)
  const old=b.pages[i]
  requireValue(old || d.op==='add','找不到这一页')
  let p={...old}, before=old??null
  switch(d.op) {
    case 'access': {
      requireValue(by==='owner' && !p.archived && ['local','topic','active'].includes(d.access))
      if(d.access==='local') local(p)
      else {
        requireValue(b.grant && (d.access!=='active' || (b.grant.active && d.scene==='随缘')),'请先在主人私聊验证推荐范围')
        p.access=d.access
        p.opt=b.grant.id
        if(d.scene) fold(p,d.scene,now,by)
        else delete p.fold
      }
      // Changing visibility is not a page undo. Do not re-enable a revoked permission.
      if(b.undo?.id===p.id && b.undo.before) local(b.undo.before)
      b.pages[i]=p
      b.schema=2
      return
    }
    case 'restore': case 'archive':
      p.archived=d.op==='archive'
      local(p)
      before={...old}
      local(before)
      break
    case 'linkNote': case 'correct': {
      requireValue(Number.isInteger(d.index) && old.notes[d.index],'找不到这条批注')
      p.notes=old.notes.slice()
      const n=p.notes[d.index]
      if(d.op==='linkNote') {
        requireValue(n.type==='rethink' && p.notes.slice(0,d.index).some(x=>original(x) && x.id===d.replyTo),'找不到可关联的原句')
        p.notes[d.index]={...n,replyTo:d.replyTo,linkedBy:'owner'}
      } else {
        p.notes[d.index]={...stripQuote(n),edited:true,text:safeText(d.note,160,true)}
        before={...old,notes:old.notes.slice()}
        before.notes[d.index]=stripQuote(n)
      }
      break
    }
    case 'rethink': case 'note':
      requireValue(by==='cat' || d.op==='note')
      appendNote(p,d,now,by,delivered===true?b.grant:null)
      break
    case 'add': case 'edit': {
      p=metadata(old,d,now,by,b.grant)
      if(old && ['title','version','source'].some(k=>old[k]!==p[k])) {
        requireValue(!old.offered,'已有递出记录，请为新作品另建一页')
        requireValue(!old.gifts?.length && !b.pages.some(x=>x.gifts?.some(g=>g.from===old.id)),
          '请先解除两页关联或另建一页')
      }
      if(match(b.pages.filter(x=>x.id!==p.id),{...p,id:undefined}).length)
        throw new Error('已有相同作品，请补充版本或在原页添字')
      if(old && p.access==='local' && old.access!=='local') {
        before={...old}
        local(before)
      }
      if(d.note) appendNote(p,d,now,by,delivered===true?b.grant:null)
      break
    }
    case 'fold': fold(p,d.scene,now,by); break
    case 'unfold': delete p.fold; break
    case 'offer': offer(p,now,by); break
    case 'gift': {
      requireValue(!p.archived && p.id!==d.fromId && b.pages.some(x=>x.id===d.fromId && !x.archived),'请选另一张可见的书页')
      requireValue(!p.gifts?.some(x=>x.from===d.fromId),'两页已经关联')
      p.gifts=[...p.gifts||[],{from:d.fromId,at:now,by,reason:safeText(d.reason??'',80)}]
      if(p.fold && by==='cat' && (!d.maxFoldAt || p.fold.at<=d.maxFoldAt)) offer(p,now,by)
      break
    }
    case 'unlink':
      requireValue(p.gifts?.some(x=>x.from===d.fromId))
      p.gifts=p.gifts.filter(x=>x.from!==d.fromId)
      break
    default: throw new Error('未知操作')
  }
  b.schema=2
  b.undo={id:p.id,before}
  if(i===-1) b.pages.push(p)
  else b.pages[i]=p
}
