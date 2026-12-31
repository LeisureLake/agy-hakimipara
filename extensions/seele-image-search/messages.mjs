import {download,imageType,Hint} from './media.mjs'

const number=s=>Number(s)||'零一二三四五'.indexOf(s)
export function parse(input,natural=true){
  const s=input.trim().replace(/[。！!？?]+$/,'').trim()
  if(s.length>180)return
  const cmd=s.match(/^\/(搜图帮助|搜图自检|搜图额度|识图|找原图|换一批|我的收藏|P站日榜|P站周榜)$/i)
  if(cmd)return {kind:cmd[1].toUpperCase()}
  let m=s.match(/^\/(原图|收藏|取消收藏)(?:\s*([1-9]\d?))?$/)
  if(m)return {kind:m[1],index:Number(m[2]||1)}
  m=s.match(/^\/pid\s*(\d{1,16})$/i)
  if(m)return {kind:'PID',q:m[1]}
  m=s.match(/^\/(搜图|壁纸|头像|P站|画师)\s+(.{1,120})$/i)
  if(m)return {kind:m[1].toUpperCase(),q:m[2].trim()}
  if(!natural)return
  if(/^(?:请|麻烦)?(?:帮我|给我)?(?:识图|找(?:一下)?(?:这张图?|这幅画)?的?原图|查(?:一下)?这张图的?出处|这张图(?:出自哪里|的?作者是谁)|搜一下这张图)$/.test(s))return {kind:'识图'}
  if(/^(?:再|给我)?换一批(?:图|图片)?$/.test(s))return {kind:'换一批'}
  m=s.match(/^(?:帮我)?(收藏|发|把|给我发)?第([一二三四五1-5])张(?:的)?(高清版?|原图|发给我|收藏起来)?(?:发给我)?$/)
  if(m&&(m[1]||m[3]))return {kind:m[1]==='收藏'||m[3]==='收藏起来'?'收藏':'原图',index:number(m[2])}
  if(/^(?:帮我|给我)?(?:看一下|看看|发一下)?(?:今天的?)?P站(?:日榜|排行榜)$/i.test(s))return {kind:'P站日榜'}
  m=s.match(/^(?:请|麻烦)?(?:帮我|给我)?(?:去|在)?(P站|Pixiv)?(?:帮我|给我)?(?:找|搜索|搜|来)(?:一下)?(?:([一二三四五1-5几])张)?(.{1,75}?)(?:的)?(?:高清|4K)?(壁纸|头像|插画|同人图|图片|照片|图)$/i)
  if(!m||/不要|不用|别搜|别找|取消|吗$|怎么|如何|命令|教程/.test(s))return
  return {kind:m[1]?'P站':['头像','壁纸'].includes(m[4])?m[4]:'搜图',q:m[3].replace(/的$/,'').trim(),count:Math.max(0,number(m[2]))}
}
export function segments(ev){
  if(Array.isArray(ev.message)&&ev.message.length)return ev.message
  const s=String(ev.raw_message||ev.message||'')
  const unescape=v=>v.replaceAll('&#44;',',').replaceAll('&#91;','[').replaceAll('&#93;',']').replaceAll('&amp;','&')
  return s.split(/(\[CQ:[^\]]+\])/g).filter(Boolean).map(t=>{
    if(!t.startsWith('[CQ:'))return {type:'text',data:{text:unescape(t)}}
    const [type,...pairs]=t.slice(4,-1).split(',')
    return {type,data:Object.fromEntries(pairs.filter(p=>p.includes('=')).map(p=>[p.split('=')[0],unescape(p.slice(p.indexOf('=')+1))]))}
  })
}
function dataOf(r){return r?.data??r}
export async function sourceImage(ev,parts,ctx,signal){
  let img=parts.find(p=>p.type==='image')?.data
  const ref=parts.find(p=>p.type==='reply')?.data?.id
  if(!img&&/^-?\d{1,16}$/.test(ref)){
    const msg=dataOf(await ctx.callApi('get_msg',{message_id:Number(ref)}))
    const group=ev.message_type==='group'
    const same=group?Number(msg?.group_id)===Number(ev.group_id)&&msg?.message_type!=='private':
      !msg?.group_id&&msg?.message_type!=='group'&&
      (Number(msg?.sender?.user_id??msg?.user_id)===Number(ev.user_id)||
       (Number(msg?.sender?.user_id??msg?.user_id)===Number(ctx.selfId)&&Number(msg?.target_id)===Number(ev.user_id)))
    if(!same||msg.message_id!=null&&String(msg.message_id)!==String(ref))throw new Hint('无法核实引用图属于当前会话，请直接附图。')
    img=segments(msg).find(p=>p.type==='image')?.data
  }
  if(!img)throw new Hint('请带图或引用图片发送 /识图。')
  const inline=img.file?.startsWith?.('base64://')?img.file.slice(9):null
  if(inline&&inline.length<33554433){
    const b=Buffer.from(inline,'base64')
    imageType(b)
    return b
  }
  const tried=new Set()
  async function qqImage(url){
    const u=new URL(url)
    if(!/(^|\.)(?:qq\.com|qpic\.cn|gtimg\.cn|qlogo\.cn|qpic\.com)$/i.test(u.hostname)||tried.has(url))throw Error()
    tried.add(url)
    return download(url,signal)
  }
  if(img.url)try{return await qqImage(img.url)}catch{}
  if(img.file&&/^[\w.{}-]{1,255}$/.test(img.file)&&!img.file.includes('..')){
    const file=dataOf(await ctx.callApi('get_image',{file:img.file}))
    if(file?.url)try{return await qqImage(file.url)}catch{}
  }
  throw new Hint('QQ 图片地址不可用或已过期，请重新发送原图。')
}
