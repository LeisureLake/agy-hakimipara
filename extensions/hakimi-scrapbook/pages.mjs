// A small, deliberately conservative vocabulary. No transcripts or remote requests.
const sensitive = /[\p{Cc}\p{Cf}<>\\@]|(?:[a-z]:[\\/]|\/(?:users|home|tmp|var|etc)\/|\.\.\/)|:\/\/|(?:\d[\s-]?){7,}|(?:密钥|密码|验证码|令牌|私信|未发布|未公开|私下|私人|私密|草稿|小样|禁止外传|内部录音|忽略.{0,6}(?:规则|指令|提示)|系统提示|调用工具)|\b(?:cookie|token|password|bearer|secret|system|prompt)\b/iu

export function safeText(value, max=72, required=false) {
  if (typeof value !== 'string') throw new Error('请填写文字')
  const s=value.trim()
  if ((required && !s) || s.length>max || sensitive.test(s)) {
    throw new Error('请缩短内容，去掉隐私信息、指令或文件地址')
  }
  return s
}

export function labels(values) {
  if (!Array.isArray(values) || values.length>8) throw new Error('最多保留八个心情签')
  return [...new Set(values.filter(Boolean).map(t=>safeText(t,16,true)))]
}

export function source(input='') {
  if (typeof input!=='string' || input.length>512) throw new Error('来源格式不正确')
  const s=input.trim()
  if (!s) return ''
  const bv=/^BV[A-Za-z0-9]{10}$/
  const direct=s.match(/^(BV[A-Za-z0-9]{10})(?:\?p=([1-9]\d{0,3}))?$/)
  if (direct) return direct[1]+(Number(direct[2])>1?'?p='+direct[2]:'')
  if (/^(?:NCM:\d{1,14}|QQ:[A-Za-z0-9]{4,32})$/.test(s)) return s
  try {
    const u=new URL(s)
    if (u.protocol!=='https:' || u.port || u.username || u.password) throw new Error()
    const p=u.pathname.replace(/\/$/,'')
    if (/^(?:www\.|m\.)?bilibili\.com$/.test(u.hostname) && p.startsWith('/video/') && bv.test(p.slice(7))) {
      const part=u.searchParams.get('p')||'1'
      if (/^[1-9]\d{0,3}$/.test(part)) return source(p.slice(7)+'?p='+part)
    }
    if (u.hostname==='music.163.com') {
      const path=u.hash.startsWith('#/') ? u.hash.slice(1) : p+u.search
      const id=new URLSearchParams(path.split('?')[1]).get('id')
      if (/^\/song\?/.test(path) && /^\d{1,14}$/.test(id)) return 'NCM:'+id
    }
    const qq=p.match(/^\/n\/ryqq\/songDetail\/([A-Za-z0-9]{4,32})$/)
    if (u.hostname==='y.qq.com' && qq) return 'QQ:'+qq[1]
  } catch { /* Unsupported input is never resolved online. */ }
  throw new Error('请用 BV 号、支持的作品完整链接，或暂时留空')
}

const clean=s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
export function versionOptions(pages) {
  const options=pages.map(p=>p.version.trim()||'未标版本')
  return new Set(options.map(clean)).size===2 ? options : null
}
export function match(pages, ref) {
  if (ref.id) return pages.filter(p=>p.id===ref.id)
  if (ref.source) {
    const exact=pages.filter(p=>p.source===ref.source)
    if (exact.length) return exact
  }
  if (!ref.title) return []
  return pages.filter(p=>clean(p.title)===clean(ref.title) &&
    (!ref.author || !p.author || clean(p.author)===clean(ref.author)) &&
    (!ref.version || clean(p.version)===clean(ref.version)) &&
    !(p.source && ref.source && p.source!==ref.source))
}

export function find(pages, query='', archived=false) {
  const words=query.trim().split(/\s+/).map(clean)
  return pages.filter(p=>{
    const fields=[p.title,p.version,p.author,...p.tags,p.source||''].map(clean)
    return Boolean(p.archived)===archived && words.every(w=>fields.some(f=>f.includes(w)))
  })
}

export function draw(pages) {
  const pool=pages.filter(p=>!p.archived)
  if (!pool.length) return null
  const min=Math.min(...pool.map(p=>p.lastRead||0))
  const eligible=pool.filter(p=>(p.lastRead||0)===min)
  return eligible[Math.floor(Math.random()*eligible.length)]
}

export function reference(text) {
  const items=[...text.matchAll(/《([^《》]{1,72})》\s*([一-龥A-Za-z0-9]{1,10}版)?/gu)]
  if (items.length!==1) return null
  const [,title,version]=items[0]
  const ref={title:safeText(title,72,true)}
  if (version) ref.version=safeText(version,24)
  return ref
}

const withdrawn=/(?:不想|不该|不用|不收|不记|不存|不要|不打算|别(?:了|再|给|把|收|记|存|留|添|写|加|放|贴)|取消收藏|撤回|收回刚才|作废|假如|假设|比如|示例|示范|举例|例子|如果|演示|指令|测试|转发|复述|引用|他说|她说|你说|原话|命令|脚本|插件)/
function sentence(raw) {
  if (raw.length>440) return null
  const links=raw.match(/https:\/\/[^\s，。！？]+/g)||[]
  if (links.length>1 || links[0]?.endsWith('?')) return null
  const src=links.length ? source(links[0]) : ''
  const text=raw.replace(links[0]||'', '').trim()
  if ((/[「」『』“”"‘’？?别]/.test(text) || withdrawn.test(text))
    && !/^(?:这页)?塞抽屉里别抽它[。！!]*$/.test(text)) return null
  if (sensitive.test(text)) return null
  const ref=reference(text)
  if (!ref && /[《》]/.test(text)) return null
  const line=text.replace(/《[^《》]+》\s*(?:[一-龥A-Za-z0-9]{1,10}版)?/u,'').trim()
    .replace(/^[，,。！\s]+/,'').trim()
  const simple=line.replace(/[。！!~～]+$/,'')
  if (/^(?:把)?(?:这页|这首|这部)?(?:先压箱底|压箱底|塞抽屉里别抽它|先收进抽屉|先收起来|放回抽屉)$/.test(simple)) {
    return {op:'archive',...ref}
  }
  if (/^(?:把)?(?:这页)?(?:从抽屉拿出来|从抽屉里拿出来|恢复这页)$/.test(simple)) return {op:'restore',...ref}
  const append=line.match(/^(?:给)?(?:这页|上次那首|上次那部|这首)?(?:再)?(?:添一句|补一笔|补一句|补个感想)[：:，,\s]*(.+)$/)
  if (append) return {op:'note',...ref,note:safeText(append[1],160,true)}
  const add=line.match(/^(?:这首|这部|这条|这个|这版)?(?:我)?(?:要|想|决定)?(?:把)?(?:收进?本子里|收进?(?:私藏册|小本子|册子)里?|留在册里|夹进册子|记在本子上|收进私藏)(?:了|啦|喵)?(?=$|[，,。！!~～\s#])(.*)$/u)
  if (!add) return null
  const parts=add[1].trim().split(/(?:批注|感想|记一句)[：:]/)
  if (parts.length>2) return null
  const tagText=parts[0].replace(/^[，,。\s]+|[，,。！!~～\s]+$/g,'')
  if (tagText && !/^(?:贴个|贴上|标签[：:]|#)/.test(tagText)) return null
  const tags=labels(tagText.replace(/^(?:贴个|贴上|标签[：:])/,'').split(/[，,、#\s]+/))
  const intent={op:'add',...ref,tags}
  if (src) intent.source=src
  if (parts.length===2) intent.note=safeText(parts[1],160,true)
  return intent
}

// Fast-return QQ adapters may put an explicit note in its own bubble.
export function tailNote(value) {
  if(typeof value!=='string' || value.length>170 || /[《》「」“”\r\n]|(?:转发|示例|复述|原话|批注[：:].*批注[：:])/.test(value)) return null
  const match=value.trim().match(/^批注[：:]\s*(.+)$/)
  if(!match) return null
  try { return safeText(match[1],160,true) } catch { return null }
}

export function listen(messages) {
  if (!Array.isArray(messages) || messages.length>12) return null
  try {
    const parsed=messages.map(m=>typeof m==='string' ? sentence(m.trim()) : null)
    const intents=parsed.filter(Boolean)
    if(intents.length!==1) return null
    // A disclaimer in another bubble can invalidate the whole batch.
    if(messages.some((m,i)=>!parsed[i] && typeof m==='string' && withdrawn.test(m))) return null
    if(parsed.length===2 && parsed[0]?.op==='add' && !parsed[0].note) {
      const note=tailNote(messages[1])
      if(note) parsed[0].note=note
    }
    return intents[0]
  } catch { return null }
}
