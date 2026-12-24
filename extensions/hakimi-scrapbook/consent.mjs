import {createHash,randomUUID} from 'node:crypto'

export const minute=60_000
export const ownerId=k=>typeof k==='string' && /^qq:private:[1-9]\d{4,12}$/.test(k) ? k.slice(11) : ''
export const owner=c=>c?.isOwner===true && c.kind==='private' && !!ownerId(c.sessionKey) &&
  String(c.userId)===ownerId(c.sessionKey) && (c.id==null || String(c.id)===String(c.userId))
export const modes=['推荐','推荐带旧评','开启']
export const help='主人 QQ 私聊可选 /私藏 推荐（不带批注）、/私藏 推荐带旧评 或 /私藏 开启（只收录）。查看 /私藏 状态，停止用 /私藏 暂停。'
export function explain(mode) {
  const detail=mode==='开启'?'只收录。猫猫明确想收的作品和批注在本机明文保存。不提供旧页资料，也不主动选题。':
    '作品与批注在本机明文保存。相关话题可给聊天模型一页标题、版本、最多两个心情签和一个通用情境。'+
    (mode==='推荐'?'不带批注。完成验证会开启主动候选，即使之前关过。原先获准的「随缘」页也可能再次入选。如需关闭请发 /私藏 关闭主动。':
      '仅在支持逐轮回执的宿主上，你用《书名号》明确重提同一作品时，可多给一句本次授权且该页获准后新写、已核验送达、从未经编辑的猫猫短评，最多 60 字，可能包含私人细节。用 /私藏 关闭旧评 撤回。')+
    '仅授权后猫猫新收且明确折角「随缘」的页自动参加已有主动机会，可逐页排除。主动与偶遇共用每 24 小时一次的灵感，主动不带旧评，她可以不说。宿主和模型服务可能保留会话。'
  return detail+'同一主人保留原册重装沿用原选择，恢复备份一律暂停。/私藏 暂停 可撤回。五分钟内单独发一句普通文字验证，再用 /私藏 状态 核对。/私藏 取消 可取消申请。'
}
export function scope(b) {
  const enabled=!!b?.enabled
  const recall=enabled && !!b.recall && !!(b.grant || b.schema===1 || b.legacy)
  const quotes=recall && !!b.grant?.verifiedQuote
  const active=recall && b.grant?.active===true
  const mode=!b?'未绑定':!enabled?'暂停':!recall?'基础':!b.grant?'原有回忆':quotes?'推荐带旧评':'推荐'
  return {mode,enabled,recall,quotes,active}
}
export function status(b) {
  const s=scope(b),flag=x=>x?'开':'关'
  const last=b.last?b.last.kind+' · '+new Date(b.last.at).toISOString().slice(0,10)+' UTC':'暂无可核对的记录'
  return s.mode+' · 收录'+flag(s.enabled)+'，回忆'+flag(s.recall)+'，旧评'+flag(s.quotes)+'，主动候选'+flag(s.active)+'。最近落笔 '+last+'。/私藏 暂停 可停止。'
}
export function reduce(b,op) {
  if(op==='quotes' || op==='active') {
    if(b.grant) {
      if(op==='active') b.grant.active=false
      else { delete b.grant.quote; delete b.grant.since; delete b.grant.verifiedQuote }
    }
    return
  }
  if(op==='pause') b.enabled=false
  b.recall=false
  delete b.legacy
  delete b.grant
}
export function authorize(b,mode,now) {
  b.enabled=true
  if(b.retryAfter!==undefined && b.retryAfter<=now) delete b.retryAfter
  if(mode==='开启') return reduce(b,'recall')
  b.schema=2
  delete b.legacy
  b.recall=true
  // A continuous recommendation grant can gain or lose quotes independently.
  b.grant??={id:randomUUID(),at:now,active:true}
  if(mode==='推荐') {
    b.grant.active=true
    reduce(b,'quotes')
  } else if(!b.grant.verifiedQuote) {
    // Legacy grants did not distinguish a late bubble from a current reply.
    // Renew only the quote grant. Ordinary page selections stay in force.
    reduce(b,'quotes')
    b.grant.verifiedQuote={id:randomUUID(),since:now}
  }
}

const digest=text=>createHash('sha256').update(text).digest('hex')
const unsafeInput=/^[\/#>]|[\r\n“”「」『』"]|转发|引用|回复了|照读|照抄|复述|逐字|示例|原样回复|请重复|替我说|^\[|管理员插话/
function ownerText(c) {
  if(!owner(c) || typeof c.text!=='string' || typeof c.rawText!=='string') return ''
  const q=c.text.trim()
  return q.length<300 && c.rawText.trim()===q ? q : ''
}
// A multi-line refusal can only narrow consent. Check every line for quotes
// and commands without joining the lines or creating a proof for the wake.
export function multilineNotice(c) {
  const q=ownerText(c)
  if(!q.includes('\n') || /[\[\]@\u2028\u2029]|\r(?!\n)|转述|原话|有人说/.test(q)) return false
  return q.split(/\r?\n/).every(line=>{
    // Only an isolated acknowledgement at the start of a line. Still check
    // what follows for reported speech, quoted text and command prefixes.
    const rest=line.trim().replace(/^你说得对(?:[，。！？,.!?]\s*|$)/u,'')
    return !/[他她你]说/.test(rest) && !unsafeInput.test(rest)
  })
}
// Short-lived proof, no original text retained. A wake without the corresponding
// incoming private message (including console interjections) cannot claim a turn.
export function evidence(c,now) {
  const q=ownerText(c)
  if(!q || unsafeInput.test(q)) return null
  return {key:c.sessionKey,at:now,sum:digest(q)}
}
export function verified(proof,c,q,now) {
  return proof && proof.key===c.sessionKey && c.isOwnerSession===true &&
    ['private','bootstrap'].includes(c.reason) && c.unreadCount===1 &&
    now>=proof.at && now-proof.at<minute && digest(q)===proof.sum
}
