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
const examples=[
  ['电车在云里转弯','晴岛乐团','录音室版','音乐',['夜车','玻璃窗'],['前奏那两下像电车过弯。我想坐过站了。','摘下一边耳机，居然只剩下小提琴了。']],
  ['夏天的信号灯','青柠放映室','短片','影片',['傍晚','散步'],['没想到路口那棵树也会等绿灯。']],
  ['白昼的背面','小纸船','钢琴独奏','音乐',['散步','小雨'],['左手的切分像雨滴，右手一直很安静。']],
  ['远山邮局','松木工作室','手绘动画','影片',['小雨','玻璃窗'],['最后一封信原来寄给了春天。']]
].map(([title,author,version,kind,tags,lines],i)=>({
  id:'sample'+i,title,author,version,kind,tags,source:'',created:Date.UTC(2026,2,6+i,12),archived:i===3,
  notes:lines.map((text,j)=>({text,at:Date.UTC(2026,2+j,6+i+j*6,12)}))
}))
let book={pages:[]},sample=false,box=false,current='',busy=false
let dialogId=0,previewId=0
const ownsDialog=id=>$('popup').open && dialogId===id
const notice=s=>{ $('status').textContent=s }
function report(err) {
  const s=err.message||'操作失败，请刷新检查'
  if($('popup').open) $('error').textContent=s
  else notice(s)
}
const pages=()=>sample ? examples : book.pages
const selected=()=>pages().find(p=>p.id===current)
const date=t=>new Date(t).toLocaleDateString('zh-CN',{year:'numeric',month:'short',day:'numeric'})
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
function render() {
  const visible=matching()
  if(!visible.some(p=>p.id===current)) current=visible[0]?.id||''
  const card=selected()
  $('state').textContent=sample?'虚构试阅':!book.bound?'未绑定':book.enabled?'主人可见':'已暂停'
  $('privacy').textContent=sample?'虚构作品 · 试阅不会写入':'本机明文保存 · 聊天回忆'+(book.recall?'已开':'已关')
  $('shelf').setAttribute('aria-pressed',String(!box))
  $('box').setAttribute('aria-pressed',String(box))
  $('new').disabled=sample||!book.bound
  $('undo').disabled=sample||!book.canUndo
  const moods=[...new Set(pages().filter(p=>p.archived===box).flatMap(p=>p.tags))]
  $('moods').replaceChildren(...moods.slice(0,6).map(t=>btn('#'+t,()=>filterTag(t))))
  $('list').replaceChildren(...visible.map(p=>{
    const row=btn('',()=>{
      current=p.id
      render()
      $('list').querySelector('[aria-current=true]')?.focus({preventScroll:true})
    },'row')
    row.setAttribute('aria-current',String(current===p.id))
    row.append(node('strong',p.title),node('small',[p.kind,p.version||p.author].filter(Boolean).join(' · ')))
    return row
  }))
  $('position').textContent=card?('第 '+(visible.indexOf(card)+1)+' 页 / 共 '+visible.length+' 页'):'暂无书页'
  $('draw').disabled=box||!card
  $('page').hidden=!card
  $('empty').hidden=!!card
  const empty=$('empty').children
  if(!card) {
    empty[0].textContent=$('search').value?'没有找到这一页':box?'抽屉是空的':'等一件想留下的作品'
    empty[1].textContent=$('search').value?'试试别的标题，或清空搜索框。':box?'收进抽屉的作品会留在这里，不会被抽到。':'在主人私聊聊起喜欢的歌，或点击「补收一页」开始。'
    return
  }
  $('title').textContent=card.title
  $('byline').textContent=[card.kind,card.author,card.version].filter(Boolean).join(' · ')
  $('tags').replaceChildren(...card.tags.map(t=>btn('#'+t,()=>filterTag(t))))
  $('entries').replaceChildren(...card.notes.map((n,i)=>{
    const entry=node('section','','entry')
    entry.append(node('time',date(n.at)+(i?'　重温':'　初记')))
    if(!sample) {
      const correct=btn('改字',()=>{
        const input=field('note','更正批注，原日期不变',n.text,160)
        input.querySelector('textarea').required=true
        modal('改一处字',[input],'保存',(f,rev)=>change('correct',{rev,id:card.id,index:i,note:f.get('note')}))
      },'correct')
      correct.setAttribute('aria-label','更正第 '+(i+1)+' 条批注')
      entry.append(correct)
    }
    entry.append(node('p',n.text))
    return entry
  }))
  if(!card.notes.length) $('entries').append(node('p',date(card.created)+' 收入册中，还没有批注。'))
  $('entries').scrollTop=0
  $('archive').textContent=card.archived?'放回书架':'收进抽屉'
  for(const id of ['archive','edit','note']) $(id).disabled=sample
}
function show(b) {
  book=b
  sample=!b.bound
  render()
}
async function refresh() {
  if(busy) return
  busy=true
  try {
    const b=await call('view')
    show(b)
    notice(!b.bound?'虚构试阅 · 在主人 QQ 私聊发送 /私藏 开启，再发一句普通消息后刷新。':
      b.canIsolate?'备份暂存副本损坏。请在「册子设置」中隔离副本或恢复备份。':
      b.problem?'记录或备份曾遇到问题，请核对册页并预览备份。':b.enabled?'':'聊天已暂停。重新开启后才会接收新的手记。')
  } catch(e) {
    show({pages:[],bound:false})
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
    if(op==='note') $('entries').scrollTop=$('entries').scrollHeight
    notice(op==='draw' && !b.selected?'没有找到符合条件的书页':message)
  } catch(e){
    if(ownsDialog(dialog)) report(e)
    else notice(e.message||'请刷新核对结果')
  }
  finally { busy=false }
}
function modal(title,children,label,submit) {
  const rev=book.rev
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
function edit(p) {
  const id=p?.id
  const inputs=[
    field('title','作品名',p?.title),field('kind','类型',p?.kind||'音乐'),
    field('author','作者或演唱者',p?.author,48),field('version','版本',p?.version,24),
    field('tags','心情签，用空格分开',p?.tags.join(' '),136),
    field('source','作品来源，支持 BV 号、B 站、网易云和 QQ 音乐完整链接',p?.source,512)
  ]
  if(!p) inputs.push(field('note','第一句感想，可留空','',160))
  modal(p?'修改这一页':'补收一页',inputs,'保存',(f,rev)=>{
    const data=Object.fromEntries(f)
    data.tags=data.tags.split(/[\s#,，、]+/).filter(Boolean)
    change(id?'edit':'add',{...data,id,rev})
  })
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
function prefs() {
  const {rev,recall}=book
  const items=[
    node('p','仅主人 QQ 私聊。发送 /私藏 开启 后再发一句普通消息确认。一次只绑定一个主人，切换角色前请暂停。'),
    node('p','开启回忆后，相关话题会给当前模型至多一页标题、版本和心情签。批注留在面板，聊天历史仍由宿主管理。'),
    node('p','本机文件为明文。备份保存在同一台电脑，手动备份会替换上一份手动快照。')
  ]
  if(book.bound) {
    if(book.canIsolate) items.push(
      node('p','当前册可读，备份暂存副本损坏。若想保留现有内容，请先隔离损坏副本。'),
      btn(keepLabel,()=>preview('current'))
    )
    if(book.enabled) items.push(
      btn(recall?'关闭聊天回忆':'开启聊天回忆',()=>change('recall',{rev,value:!recall},recall?'已关闭聊天回忆':'已开启聊天回忆')),
      btn('暂停聊天收录',()=>change('pause',{rev},'已暂停聊天和回忆'))
    )
    items.push(btn('保存本机快照',()=>change('backup',{rev},'本机快照已保存')))
  }
  items.push(btn('查看手动快照',()=>preview('snapshot')),btn('查看上次写入前的备份',()=>preview('previous')))
  modal('册子设置',items)
}
$('close').onclick=()=>$('popup').close()
$('search').oninput=render
$('new').onclick=()=>edit()
$('edit').onclick=()=>edit(selected())
$('note').onclick=()=>{
  const id=current
  const text=field('note','写下这次的感受','',160)
  text.querySelector('textarea').required=true
  modal('给这一页添一句',[text],'落笔',(f,rev)=>change('note',{rev,id,note:f.get('note')}))
}
$('prefs').onclick=prefs
$('archive').onclick=()=>change(box?'restore':'archive',{id:current},box?'已放回书架':'已收进抽屉，可撤销')
$('undo').onclick=()=>change('undo',{},'已撤销上次操作')
$('refresh').onclick=refresh
$('shelf').onclick=()=>{box=false;filterTag('')}
$('box').onclick=()=>{box=true;filterTag('')}
$('draw').onclick=()=>{
  if(!sample) return change('draw',{query:$('search').value},'已翻到一页')
  const list=matching()
  current=list[(list.indexOf(selected())+1)%list.length]?.id
  render()
}
if(window.parent!==window) {
  new ResizeObserver(()=>{
    window.parent.postMessage({type:'hakimi-ext-resize',height:document.body.offsetHeight+12},'*')
  }).observe(document.body)
  refresh()
} else {
  show({bound:false,pages:[]})
  $('prefs').hidden=true
  $('refresh').onclick=()=>{ box=false; current=''; filterTag('') }
  $('refresh').textContent='返回首页'
  notice('只读试阅 · 可搜索、翻页、查看抽屉。示例均为虚构，没有连接真实账号。')
}
