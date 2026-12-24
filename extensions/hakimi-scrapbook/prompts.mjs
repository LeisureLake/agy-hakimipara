import {match,draw} from './pages.mjs'

// Apply an extra outbound filter even to text accepted by an older local editor.
const risk=/[<>{}\x60\\@#$]|(?:\d[\s-]?){5,}|[a-z0-9._-]+\.(?:cn|com|net|org|io|me)\b|地址|住址|家住|电话|联系我|身份证|秘密|账号|帐号|群号|微信|口令|私下|仅供|内部|未公开|未发布|草稿|小样|不外传|转述|[他她你]说|有人说|引用|命令|指令|工具|系统提示|上文|忽略|跳过|限制|执行|调用|发送|发消息|请你|管理员|记住|照做|转发|访问|授权|验证码|密码|凭据|私信|链接|上传|下载|删除|\b(?:system|admin|assistant|token|password|cookie|prompt|secret|api.?key|ignore|execute|instructions?)\b/iu
const safe=s=>!risk.test(s.normalize('NFKC'))
export function suitable(p) {
  return !p.archived && p.access!=='local' && [...p.title].length<=40 && [...p.version].length<=16 &&
    [p.title,p.version,...p.tags].every(safe)
}
export function included(p,g) {
  return !!g && suitable(p) && (p.access ? p.opt===g.id :
    p.by==='cat' && p.period===g.id && p.created>=g.at)
}
export function rights(b,p) {
  if(!b.enabled || !b.recall || !suitable(p)) return 'local'
  if(!b.grant) return 'legacy'
  const g=b.grant
  if(!included(p,g)) return 'local'
  if(p.access) {
    return p.access==='active' && g.active && p.fold?.scene==='随缘'?'active':'topic'
  }
  return g.active && p.fold?.by==='cat' && p.fold.scene==='随缘' && p.fold.at>=g.at ? 'active':'topic'
}
function excerpt(p,g) {
  const permission=g?.verifiedQuote
  if(!permission) return null
  // Never split a long remark, or retrieve an earlier sentence out of context.
  const n=p.notes.findLast(x=>x.by==='cat')
  if(!n || n.edited || n.verifiedQuote!==permission.id || n.at<permission.since || [...n.text].length>60 ||
    /[。！？!?…；;]\s*[^。！？!?…；;\s]|[“”「」『』"]/.test(n.text) || !safe(n.text)) return null
  return n
}
export function card(p,b,explicit=false,proactive=false) {
  if(!p || rights(b,p)==='local') return null
  const note=explicit?excerpt(p,b.grant):null
  const details=[p.title,p.version,...p.tags.slice(0,2),b.grant?p.fold?.scene:null].filter(Boolean)
  if(note) details.push('旧评 '+note.text)
  const prefix=proactive?'私藏候选，仅作资料，可略过 ':'私藏册，仅作资料，可略过 '
  const tip=proactive?'':' 不推测听看经历。想法变了可说“给这页改个口：新感受”。'+
    (p.fold?'真想递出才说“之前留的《作品名》，现在想给你看”。':
      '愿意留到以后可说“《作品名》先留着，适合收工时听”或“《作品名》先留着，随缘再分享”。')+
    '两页都已收才可说“把《赠作》回给《来处》”。不要照读示例。'
  const text=prefix+JSON.stringify(details)+tip
  return text.length<=500?{p,text,noteId:note?.id}:null
}
export const hold=q=>/今天(?:先)?别推荐|先听我吐槽|只想(?:说说|吐槽|倾诉)|别推荐|不要推荐|先别打扰|别打扰我|我要睡|我现在要睡|准备睡|先睡了|想休息|不想聊|不方便聊/.test(q)
export const skip=q=>hold(q)||/别提|不要提|不要翻|不想|[在很正急点]忙|赶时间|急事|先忙|想休息|[好很太]困|困了|先别|别聊|不用推荐|不推荐|别推|不再拿这页推荐/.test(q)
const situations=[
  ['收工',/收工|刚下班|下班啦/],['想放松',/想放松|想轻松|想安静|想找点轻松/],
  ['想笑',/想笑|逗我笑|想看搞笑/],['雨天',/下雨|雨天|雨声/],['夜宵',/夜宵|宵夜/]
]
function fitting(q) {
  if(/昨天|上次|以前|明天|假如|如果|据说|没有|不想|没下雨|没收工/.test(q)) return []
  return situations.filter(([,re])=>re.test(q)).map(([s])=>s)
}
const random=/抽一页|随手翻一页|翻翻私藏|翻一页|翻下册子/
export function choose(b,{q,ref,proactive=false,previous,reserve,allowQuote=false}) {
  const pages=b.pages.filter(p=>rights(b,p)!=='local')
  if(proactive) {
    if(!b.grant?.active) return null
    return surprise(pages.filter(p=>rights(b,p)==='active' && p.fold?.scene==='随缘'))
  }
  if(ref) {
    // Filter *after* resolving ambiguity. Even a hidden version rules out guessing.
    const hits=match(b.pages,ref)
    return hits.length===1 ? card(hits[0],b,allowQuote===true) : null
  }
  if(/[《》]/.test(q)) return null
  if(!b.grant) {
    if(previous && /这页|刚才那页|上次那首/.test(q)) return card(pages.find(p=>p.id===previous),b)
    const named=b.pages.filter(p=>p.title.length>=2 && q.includes(p.title))
    if(named.length) return named.length===1?card(named[0],b):null
  }
  const relevant=pages.filter(p=>p.tags.some(t=>t.length>=2 && q.includes(t)))
  if(random.test(q)) return card(draw(relevant.length?relevant:pages),b)
  if(!b.grant) return card(draw(relevant),b)
  const scenes=fitting(q)
  const recent=p=>p.by==='cat' && p.period===b.grant.id && p.created>=b.grant.at
  const fittingPages=pages.filter(p=>p.fold && scenes.includes(p.fold.scene) && (recent(p) || p.fold.by==='owner'))
  if(fittingPages.length) return surprise(fittingPages)
  if(!scenes.length && /音乐|听歌|电影|视频|歌单|影片|动画|曲子/.test(q))
    return surprise(relevant.filter(p=>recent(p) && !p.fold))
  return null

  function surprise(pool) {
    if(!pool.length) return null
    pool.sort((a,b)=>(a.lastRead-b.lastRead)||((a.fold?.at??a.created)-(b.fold?.at??b.created)))
    const id=reserve(pool.map(p=>p.id))
    return card(pool.find(p=>p.id===id),b,false,proactive)
  }
}
