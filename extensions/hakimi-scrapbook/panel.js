'use strict'
const $=id=>document.getElementById(id)
const node=(name,text,css='')=>{
  const e=document.createElement(name)
  e.textContent=text
  e.className=css
  return e
}
const btn=(text,fn,css='')=>{
  const b=node('button',text,css)
  b.type='button'
  b.onclick=fn
  return b
}
const pending=new Map()
let serial=0
window.addEventListener('message',e=>{
  if(e.source!==window.parent || e.data?.type!=='hakimi-ext-result') return
  const p=pending.get(e.data.reqId)
  if(!p) return
  clearTimeout(p.timer)
  pending.delete(e.data.reqId)
  if(e.data.ok) p.resolve(e.data.result)
  else p.reject(new Error(e.data.error||'请检查插件是否已启用'))
})
function call(action,payload={}) {
  return new Promise((resolve,reject)=>{
    const reqId='book-'+(++serial)
    const timer=setTimeout(()=>{
      pending.delete(reqId)
      reject(new Error('等候超时，请刷新确认结果后再试'))
    },10000)
    pending.set(reqId,{resolve,reject,timer})
    window.parent.postMessage({type:'hakimi-ext-action',reqId,action,payload},'*')
  })
}
let book={pages:[]},sample=false,box=false,current='',busy=false
let dialogId=0,previewId=0,returnFocus
const ownsDialog=id=>$('popup').open && dialogId===id
const notice=s=>{ $('status').textContent=s }
function report(err) {
  const s=err.message||'操作失败，请刷新检查'
  if($('popup').open) $('error').textContent=s
  else notice(s)
}
const pages=()=>book.pages
const selected=()=>pages().find(p=>p.id===current)
const date=t=>new Date(t).toLocaleDateString('zh-CN',{year:'numeric',month:'short',day:'numeric'})
const nameOf=p=>'《'+p.title+'》'+p.version+(p.author?' · '+p.author:'')
const credit=n=>(n.by==='cat'?'猫猫':n.by==='owner'?'主人':'旧手记')+(n.edited?' · 经整理':'')
const clean=s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
function matching() {
  const words=$('search').value.trim().split(/\s+/).map(clean)
  return pages().filter(p=>p.archived===box &&
    words.every(q=>[p.title,p.author,p.version,p.source,...p.tags].some(s=>clean(s).includes(q))))
}
function filterTag(t) {
  $('search').value=t
  render()
}
function picker(open) {
  $('picker').setAttribute('aria-expanded',String(open))
  $('index').setAttribute('data-open',String(open))
}
function turn(id) {
  current=id
  if(!matching().some(p=>p.id===id)) $('search').value=''
  picker(false)
  render()
  $('title').focus()
}
function disclosure(title,children) {
  const d=node('details','')
  d.append(node('summary',title),...children)
  return d
}
function noteRow(card,n,i) {
  const section=node('section','','entry'+(n.type==='rethink'?' rethink':''))
  const type=n.type==='rethink'?'我改主意了':i?'重温':'初记'
  section.append(node('time',date(n.at)+'　'+type+' · '+credit(n)+(i<card.priorCount?' · 整理前':'')))
  const correct=btn('改字',()=>{
    const input=field('note','更正批注，保留原日期。改过的原话不再交给模型。',n.text,160)
    input.querySelector('textarea').required=true
    modal('改一处字',[input],'保存',(f,rev)=>change('correct',{rev,id:card.id,index:i,note:f.get('note')}))
  },'correct')
  correct.setAttribute('aria-label','更正第 '+(i+1)+' 条批注')
  section.append(correct,node('p',n.text))
  const original=n.replyTo && card.notes.find(x=>x.id===n.replyTo)
  if(original) section.append(disclosure('↩ 回看当时那句'+(n.linkedBy?' · 主人整理':''),
    [node('small',date(original.at)+' · '+credit(original)),node('p',original.text)]))
  if(n.type==='rethink') {
    const earlier=card.notes.slice(0,i).filter(x=>x.by==='cat' && !x.edited)
    if(earlier.length && (!original || earlier.length>1)) section.append(btn('指定原句',()=>{
      const choices=earlier.map(x=>[x.id,date(x.at)+'　'+x.text])
      modal('这条追评回应哪一句',[select('replyTo','此前的猫猫批注',choices,n.replyTo||'',true)],'关联',
        (f,rev)=>change('linkNote',{rev,id:card.id,index:i,replyTo:f.get('replyTo')}))
    },'smallLink'))
  }
  return section
}
function relations(card,{organizing=false}={}) {
  if(card.archived && !organizing) return []
  const visible=(card.archived||organizing)?pages():pages().filter(p=>!p.archived)
  const byId=new Map(visible.map(x=>[x.id,x]))
  const rows=[]
  for(const p of visible) for(const g of p.gifts||[]) {
    if(!byId.has(g.from) || (p!==card && g.from!==card.id)) continue
    const from=p===card
    rows.push({g,gift:p,other:from?byId.get(g.from):p,label:from?'从这页想起':'后来送给你'})
  }
  return rows.sort((x,y)=>y.g.at-x.g.at)
}
function connections(card) {
  const links=relations(card).map(({g,other,label})=>{
    const part=node('div','','pair')
    part.append(btn(label+'　'+nameOf(other)+' ↗',()=>turn(other.id),'related'))
    if(g.reason || g.by==='owner') part.append(node('small',(g.by==='owner'?'主人整理　':'')+g.reason))
    return part
  })
  const list=links.slice(0,1)
  if(links.length>1) list.push(disclosure('再看 '+(links.length-1)+' 条关联',links.slice(1)))
  if(card.offered && !card.archived)
    list.push(disclosure('曾经递出',[node('small',date(card.offered.at)+'　'+card.offered.scene+' · 仅记录当时的表达')]))
  $('connections').replaceChildren(...list)
  $('connections').hidden=!list.length
}
function render() {
  const visible=matching(), pos=$('list').scrollTop
  if(!visible.some(p=>p.id===current)) current=visible[0]?.id||''
  const card=selected()
  $('state').textContent=book.failure?'读取失败':sample?'虚构试阅':!book.bound?'未绑定':book.enabled?'已绑定 · '+(book.mode||'收录中'):'已暂停'
  $('privacy').textContent='本机明文保存 · '+(book.quotes?'引用旧评需逐轮回执':book.recall?'回忆不带批注':'不提供旧页资料')
  $('album').hidden=sample || !book.bound
  $('trial').hidden=!sample
  $('intro').hidden=!book.showIntro || sample
  $('first').hidden=!sample
  $('readTrial').textContent=book.bound?'回到我的册子':'先翻一页'
  $('begin').hidden=book.bound
  $('new').disabled=sample||!book.bound
  $('undo').disabled=sample||!book.canUndo
  if(sample || !book.bound) return
  $('shelf').setAttribute('aria-pressed',String(!box))
  $('box').setAttribute('aria-pressed',String(box))
  const tags=[...new Set(pages().filter(p=>p.archived===box).flatMap(p=>p.tags))]
  const moods=tags.slice(0,6).map(t=>btn('#'+t,()=>filterTag(t)))
  if(tags.length>6) moods.push(btn('更多',()=>modal('按心情翻找',tags.map(t=>btn('#'+t,()=>{
    $('popup').close();filterTag(t)
  })))))
  $('moods').replaceChildren(...moods)
  $('list').replaceChildren(...visible.map(p=>{
    const row=btn('',()=>turn(p.id),'row')
    row.setAttribute('aria-current',String(current===p.id))
    row.append(node('strong',p.title),node('small',[p.kind,p.version||p.author].filter(Boolean).join(' · ')))
    return row
  }))
  $('list').scrollTop=pos
  $('position').textContent=card?('第 '+(visible.indexOf(card)+1)+' 页 / 共 '+visible.length+' 页'):'暂无书页'
  $('draw').disabled=box||!card
  $('page').hidden=!card
  $('empty').hidden=!!card
  if(!card) {
    const [title,hint]=$('empty').children
    title.textContent=$('search').value?'没有找到这一页':box?'抽屉是空的':'等一件想留下的作品'
    hint.textContent=$('search').value?'试试别的标题，或清空搜索框。':box?'收进抽屉的作品会留在这里，不会被抽到。':'在主人私聊聊起喜欢的歌，或点击「补收一页」开始。'
    return
  }
  $('title').textContent=card.title
  $('title').className=[...card.title].length>10?'long':''
  $('byline').textContent=[card.kind,card.author,card.version,card.range==='local'?'仅本地':''].filter(Boolean).join(' · ')
  const picture=card===pages()[0]?'tram':card.kind==='影片'?'cinema':'window'
  for(const name of ['tram','window','cinema']) $('picture-'+name).hidden=picture!==name
  $('corner').hidden=!card.fold
  $('corner').textContent=card.fold?'留到'+(card.fold.scene==='随缘'?'合适的时候 · 随缘':card.fold.scene)+'　'+credit(card.fold):''
  $('tags').replaceChildren(...card.tags.map(t=>btn('#'+t,()=>filterTag(t))))
  $('entries').replaceChildren(...card.notes.map((n,i)=>noteRow(card,n,i)))
  if(!card.notes.length) $('entries').append(node('p',date(card.created)+' 收入册中，还没有批注。'))
  $('entries').scrollTop=0
  connections(card)
}
function show(b) {
  book=b
  sample=!b.bound && !b.failure
  if(sample) startStory()
  render()
}
async function refresh() {
  if(busy) return
  busy=true
  try {
    const b=await call('view')
    show(b)
    notice(b.canIsolate?'备份暂存副本损坏或失配，请在册子设置中隔离或恢复。':
      b.warning?b.warning:
      b.rateWarning?'限频记录不可用，自动候选已暂停。请保全原册，核对备份。':
      b.problem?'记录或备份曾遇到问题，请核对册页并预览备份。':
      b.feedback||(!b.bound?'':!b.enabled?'聊天已暂停，书页仍可在本机整理。':
      b.last && Date.now()-b.last.at<120000?'最近落笔　'+b.last.kind+' · '+date(b.last.at):''))
  } catch(e) {
    show({pages:[],bound:false,failure:true})
    notice('本机册子无法读取。请在「册子设置」中检查备份。')
  } finally { busy=false }
}
async function change(op,data={},message='已保存') {
  if(busy) return
  busy=true
  const dialog=$('popup').open?dialogId:null
  try {
    const b=await call('change',{op,rev:book.rev,...data})
    if(op==='draw') current=b.selected||current
    if(op==='add' || op==='edit' || op==='undo') {
      $('search').value=''
      if(op==='add') { box=false; current=b.pages.at(-1).id }
    }
    if(ownsDialog(dialog)) $('popup').close()
    show(b)
    if(op==='draw' && b.selected) turn(b.selected)
    if(op==='note') $('entries').scrollTop=$('entries').scrollHeight
    notice(op==='draw' && !b.selected?'没有找到符合条件的书页':message)
  } catch(e){
    if(ownsDialog(dialog)) {
      if(/版本|相同作品/.test(e.message)) for(const d of $('fields').children) if(d.tagName==='DETAILS') d.open=true
      report(e)
    }
    else notice(e.message||'请刷新核对结果')
  }
  finally { busy=false }
}
function modal(title,children,label,submit,rev=book.rev) {
  if(!$('popup').open) returnFocus=document.activeElement
  dialogId++
  $('dialogTitle').textContent=title
  $('fields').replaceChildren(...children)
  $('error').textContent=''
  $('confirm').hidden=!submit
  $('confirm').textContent=label||''
  $('close').textContent=submit?'取消':'关闭'
  // Host iframe allows scripts only. Native form submissions are blocked.
  $('editor').onsubmit=e=>e.preventDefault()
  $('confirm').onclick=()=>{
    const form=$('editor')
    if(submit && !busy && form.reportValidity()) submit(new FormData(form),rev)
  }
  if(!$('popup').open) $('popup').showModal()
  $('popup').scrollTop=0
  $('fields').querySelector('input,textarea,select,button')?.focus?.()
}
function field(name,title,value='',maxLength=72) {
  const label=node('label',title)
  const input=document.createElement(name==='note'?'textarea':name==='kind'?'select':'input')
  input.name=name
  if(name==='kind') for(const option of ['音乐','影片','其他']) input.append(node('option',option))
  if(name==='note') input.rows=3
  input.maxLength=maxLength
  input.value=value
  input.required=name==='title'
  label.append(input)
  return label
}
function select(name,title,options,value='',required=false) {
  const label=node('label',title),input=node('select','')
  input.name=name
  input.required=required
  input.append(node('option',required?'请选择':'不指定'))
  input.children[0].value=''
  for(const [id,text] of options) {
    const option=node('option',text)
    option.value=id
    input.append(option)
  }
  input.value=value
  label.append(input)
  return label
}
function edit(p,revAtOpen=book.rev) {
  const id=p?.id
  const title=field('title','作品名',p?.title)
  const extra=disclosure('更多资料',[
    field('author','作者或演唱者',p?.author,48),field('version','版本',p?.version,24),
    field('tags','心情签，用空格分开',p?.tags.join(' '),136),
    field('source','作品来源，可用 BV 号或支持的完整链接',p?.source,512)
  ])
  extra.open=!!p
  title.children[0].oninput=e=>{
    if(book.pages.some(x=>x.id!==id && clean(x.title)===clean(e.target.value))) extra.open=true
  }
  const inputs=[title,field('kind','类型',p?.kind||'音乐')]
  if(!p) inputs.push(field('note','第一句感想，可留空','',160))
  else {
    if(p.offered || p.gifts?.length || pages().some(x=>x.gifts?.some(g=>g.from===p.id))) {
      title.children[0].readOnly=true
      for(const label of extra.children) {
        const input=label.children[0]
        if(['source','version'].includes(input?.name)) input.readOnly=true
      }
      inputs.push(node('p',p.offered?'这页曾经递出，名称、版本和来源已锁定。新作品请另建一页。':
        '为保留回礼来处，名称、版本和来源已锁定。请先解除关联或另建一页。'))
    }
    inputs.push(node('p','更改名称、版本、作者或来源后，此页仅留本地，取消折角。此前的批注不再自动关联到新追评。'))
  }
  inputs.push(extra)
  modal(p?'修改这一页':'补收一页',inputs,'保存',(f,rev)=>{
    const data=Object.fromEntries(f)
    data.tags=data.tags.split(/[\s#,，、]+/).filter(Boolean)
    change(id?'edit':'add',{...data,id,rev})
  },revAtOpen)
}
const scenes=['收工','想放松','想笑','雨天','夜宵','随缘'].map(t=>[t,t])
function organize(p) {
  const {id,archived}=p,{rev}=book
  const items=[btn('修改资料',()=>edit(p,rev))]
  if(!archived) {
    const others=pages().filter(x=>x!==p && !x.archived && !p.gifts?.some(g=>g.from===x.id))
    if(others.length) items.push(btn('关联回礼',()=>{
      const source=select('fromId','从哪一页想起它',others.map(x=>[x.id,nameOf(x)]),'',true)
      modal('把这页作为回礼',[node('p','回赠作品是'+nameOf(p)+'，关联将标为主人整理。'),
        source,field('reason','理由，可不填','',80)],'关联',(f,r)=>{
          if(f.get('fromId')) change('gift',{id,rev:r,fromId:f.get('fromId'),reason:f.get('reason')})
        },rev)
    }))
  }
  const links=relations(p,{organizing:true})
  if(links.length) items.push(disclosure('解除关联',links.map(({other,g,gift})=>{
    const name=nameOf(other)
    const pair=!archived?'与'+name:gift===p?'本页回给'+name:name+'回给本页'
    return btn('解除'+pair+'的关联',()=>change('unlink',{id:gift.id,fromId:g.from,rev}))
  })))
  if(!archived) {
    if(p.access!=='local') {
      items.push(btn('留到…',()=>{
        const scene=select('scene','折角情境',scenes,p.fold?.scene,true)
        modal('留到合适的时候',[scene,node('p','标为主人整理。普通折角不给这一页增加主动分享权限。')],'保存',
          (f,r)=>change('fold',{rev:r,id,scene:f.get('scene')}),rev)
      }))
    }
    if(p.fold) items.push(btn('取消折角',()=>change('unfold',{rev,id})))
    items.push(node('p','当前范围　'+({local:'只在册子里看',topic:'相关话题',legacy:'原有回忆',active:'相关话题与随缘主动候选'}[p.range]||'只在册子里看')))
    if(book.mode?.startsWith('推荐')) items.push(btn('选择这页的分享范围',()=>{
      const options=[['topic','仅相关话题']]
      if(book.active) options.push(['active','相关话题与随缘主动候选'])
      const access=select('access','主人明确允许',options,'',true)
      const scene=select('scene','情境折角，可留空',scenes,p.fold?.scene)
      access.children[0].onchange=e=>{
        scene.children[0].disabled=e.target.value==='active'
        if(scene.children[0].disabled) scene.children[0].value='随缘'
      }
      modal('选入这页',[node('p','允许提供标题、版本、最多两个标签和通用情境。主动仅用随缘折角。超过长度或有风险的书页仍会跳过。手工选入不补授历史短评。'),
        access,scene],'确认选入',(f,r)=>change('access',{id,rev:r,access:f.get('access'),
          scene:f.get('access')==='active'?'随缘':f.get('scene')}),rev)
    }))
    if(p.access!=='local') items.push(btn('这页只在册子里看',()=>modal('仅在本机保留',[
      node('p','停止用这页推荐并取消折角。已给出的内容无法收回。以后可重新选入，撤销不会恢复权限。')
    ],'确认排除',()=>change('access',{id,rev,access:'local'}),rev)))
  }
  items.push(btn(archived?'放回书架':'收进抽屉',()=>change(archived?'restore':'archive',{id,rev},
    archived?'已放回书架，当前仅本地':'已移入抽屉，取消折角与分享资格')))
  modal('整理此页',items)
}
const keepLabel='保留当前册，只隔离损坏副本'
async function preview(name) {
  const dialog=dialogId,request=++previewId
  const active=()=>ownsDialog(dialog) && request===previewId
  try {
    const x=await call('preview',{name})
    if(!active()) return
    if(name==='current') {
      modal('隔离前确认',[
        node('p','当前册 · '+date(x.at)+' · 共 '+x.count+' 页。'),
        node('p','保留当前书页、绑定、收录和回忆开关。手动快照与上次备份不变。'),
        node('p','损坏的暂存副本会在本机原样保留为 interrupted.json。若已有同名文件，操作会停止。')
      ],'确认隔离',()=>change('isolate',{ticket:x.ticket},'已隔离损坏副本，当前册和开关保持不变。'))
      return
    }
    const label=name==='snapshot'?'手动快照':x.staged?'上次写入前的备份（暂存的上一版）':
      x.canIsolate?'自动备份（可能较早）':'上次写入前的备份'
    const details=[node('p',label+' · '+date(x.at)+' · 共 '+x.count+' 页。恢复将替换当前内容，并暂停聊天和回忆。')]
    if(x.staged) details.push(node('p','预览未改动备份。确认恢复会先完成上次的备份切换，替换较早的自动备份。恢复成功后，可回退到当前册。'))
    else if(x.canIsolate) details.push(node('p','损坏的暂存副本将另存为 interrupted.json。若只想解除写入阻塞，请取消并在册子设置中选择「'+keepLabel+'」。'))
    else if(x.pending) details.push(node('p','检测到上次备份切换中断。确认后会在本机另存中断副本，只恢复上面选定的内容。'))
    details.push(node('p','恢复后请重新在主人私聊开启。'))
    modal('恢复前确认',details,'确认恢复',()=>change('recover',{name,ticket:x.ticket},'已恢复，聊天和回忆已暂停。'))
  } catch(e){if(active()) report(e)}
}
function guide() {
  modal('在 QQ 里开启',[
    node('p','已有普通推荐，无需重选。首次开启或切换模式时，在主人 QQ 私聊发一条指令。收到说明后，五分钟内单独发一句普通文字验证，再回来刷新。'),
    node('p','/私藏 推荐　旧宿主也可用。相关话题给模型一页标题、版本、最多两个心情签与一个情境，不带批注。重新验证此模式会开启主动候选。用 /私藏 状态 核对，如需关闭请发 /私藏 关闭主动。'),
    node('p','/私藏 推荐带旧评　需宿主支持逐轮回执。点名时只可附带重新授权后核验送达的一句原评，最多 60 字。单独重验旧评会保留主动候选的原设置。'),
    node('p','两种推荐都只借已有主动机会，自动选题与情境偶遇共用每 24 小时一次的名额。主动不带批注。'),
    node('p','/私藏 开启　只在本机收录。三档均明文保存。/私藏 暂停 可停止。')
  ])
}
function prefs() {
  const {rev,recall}=book
  const items=[node('p','当前　'+(book.failure?'读取失败':book.mode||'未绑定'))]
  if(book.warning) items.push(node('p',book.warning))
  if(book.bound) {
    items.push(node('p',!recall?'不会把旧页资料交给模型。':
      '模型最多看到一页的标题、版本、两个心情签'+(book.mode==='原有回忆'?'。':'和一项通用情境。')+
      (book.quotes?'支持逐轮回执时，明确点名可带一句本次授权后核验送达的原评，最多 60 字。':'不带批注。')))
    if(book.enabled) items.push(btn('暂停聊天收录',()=>change('pause',{rev},'已暂停收录与互动'),'primary'))
    if(book.canIsolate) items.push(node('p','已发现损坏或失配的暂存副本。'),btn(keepLabel,()=>preview('current')))
    if(recall) {
      const permissions=[]
      if(book.active) permissions.push(btn('关闭主动候选',()=>change('active',{rev,value:false})))
      if(book.quotes) permissions.push(btn('关闭旧评',()=>change('quotes',{rev,value:false})))
      permissions.push(btn('只保留收录',()=>change('recall',{rev,value:false})))
      items.push(disclosure('调整回忆与主动候选',[
        node('p',book.rateWarning?'限频异常。自动候选已暂停。':
          book.active?'已有主动机会只用获准的随缘折角，主动与偶遇每 24 小时合计最多一次，不附旧评。':'主动候选已关。'),
        ...permissions]))
    }
  }
  items.push(btn('在 QQ 里选择模式',guide),
    disclosure('猫猫可以怎么说',[
      node('p','以下是虚构例子，只有猫猫在主人私聊里明确表达才有机会记入。'),
      node('p','《夜航》收进册子，贴个夜车。批注：这段风声真轻。'),
      node('p','给《夜航》改个口：最后一段最耐听。'),
      node('p','《夜航》先留着，适合收工时听。也可以说「《夜航》先留着，随缘再分享」。'),
      node('p','之前留的《夜航》，现在想给你听。'),
      node('p','两页都已收录时，可以说「把《夜航》回给《星河》」。')
    ]),
    node('p','本机明文保存。同一主人保留原册重装会延续选择。恢复备份一律暂停。切换角色前请暂停。'))
  const backups=[node('p','同机备份。保存快照会替换上次手动快照。恢复前请核对册子归属。')]
  if(book.bound) backups.push(btn('保存本机快照',()=>change('backup',{rev},'本机快照已保存')))
  backups.push(btn('查看手动快照',()=>preview('snapshot')),btn('查看上次写入前的备份',()=>preview('previous')))
  items.push(disclosure('备份与恢复',backups))
  if(book.bound) items.push(btn('翻看虚构试阅',demo))
  modal('册子设置',items)
}
function demo() {
  $('popup').close()
  sample=true
  startStory()
  render()
  notice('')
}
$('close').onclick=()=>$('popup').close()
$('popup').onclose=()=>{if(!$('popup').open) returnFocus?.focus?.()}
$('search').oninput=render
$('picker').onclick=()=>picker($('picker').getAttribute('aria-expanded')!=='true')
$('new').onclick=()=>edit()
$('organize').onclick=()=>organize(selected())
$('begin').onclick=guide
$('readTrial').onclick=()=>{
  if(book.bound) { sample=false;render();$('title').focus() }
  else $('sampleName').focus()
}
$('more').onclick=demo
$('dismiss').onclick=()=>change('dismiss',{},'已收起，可在册子设置中试阅')
$('note').onclick=()=>{
  const id=current
  const text=field('note','写下这次的感受','',160)
  text.querySelector('textarea').required=true
  const items=[text]
  const earlier=selected().notes.filter(n=>n.id)
  if(earlier.length) items.push(disclosure('回应哪一句',[select('replyTo','选择旧评',earlier.map(n=>[n.id,date(n.at)+'　'+n.text]))]))
  modal('给这一页添一句',items,'落笔',(f,rev)=>change('note',{rev,id,note:f.get('note'),replyTo:f.get('replyTo')}))
}
$('prefs').onclick=prefs
$('undo').onclick=()=>change('undo',{},'已撤销上次书页操作，权限保持收紧')
$('refresh').onclick=refresh
$('shelf').onclick=()=>{box=false;filterTag('')}
$('box').onclick=()=>{box=true;filterTag('')}
$('draw').onclick=()=>change('draw',{query:$('search').value},'已翻到一页')
if(window.parent!==window) {
  new ResizeObserver(()=>{
    window.parent.postMessage({type:'hakimi-ext-resize',height:document.body.offsetHeight+12},'*')
  }).observe(document.body)
  refresh()
} else {
  $('prefs').hidden=$('refresh').hidden=true
  show({bound:false,pages:[]})
}
