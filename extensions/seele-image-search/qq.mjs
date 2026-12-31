import {Hint} from './media.mjs'
import {segments,sourceImage} from './messages.mjs'
const normalize=s=>String(s||'').replaceAll('[图片]','').replace(/\s+/g,' ').trim()
const MAX_B64_LEN=16*1024*1024
const verifiedBotCache=new Map()
export function hasOneBotPort(c){
  return Number.isInteger(c?.port)&&c.port>=1&&c.port<=65535
}
export function canSendViaOneBot(c){
  return c?.obFallback!==false&&hasOneBotPort(c)
}
async function callOneBot(c,action,params={},signal,timeoutMs=8000){
  if(!hasOneBotPort(c))throw new Hint('请先在扩展设置中填写本机 OneBot HTTP 端口（如 3002）。')
  const signals=[AbortSignal.timeout(timeoutMs),...(signal?[signal]:[])]
  const r=await fetch('http://127.0.0.1:'+c.port+'/'+action,{
    method:'POST',redirect:'error',headers:{'content-type':'application/json',...(c.obKey?{authorization:'Bearer '+c.obKey}:{})},
    body:JSON.stringify(params),signal:AbortSignal.any(signals)
  })
  if(!r.ok)throw new Hint('本机 OneBot 未响应，请检查端口及授权。')
  const chunks=[]
  let size=0
  for await(const b of r.body){
    if((size+=b.length)>8388608)throw new Hint('本机接口返回内容过大。')
    chunks.push(b)
  }
  const out=JSON.parse(Buffer.concat(chunks))
  if(Number(out.retcode)!==0||out.status==='failed')throw new Hint('协议端未成功执行 '+action+'。')
  return out.data
}
export async function testOneBot(c,signal){
  const info=await callOneBot(c,'get_login_info',{},signal,5000)
  const uid=String(info?.user_id??'')
  if(c.bot&&/^\d{5,15}$/.test(c.bot)&&uid!==c.bot)throw new Hint('当前机器人 QQ ('+uid+') 与插件绑定的 QQ ('+c.bot+') 不匹配。')
  return {userId:uid,nickname:String(info?.nickname||'')}
}
export async function sendViaOneBot(ctx,c,payload,signal){
  if(!canSendViaOneBot(c))throw new Hint('未开启本机 OneBot HTTP 兼容回图或未填写端口。')
  if(!['group','private'].includes(ctx?.kind)||!/^\d+$/.test(String(ctx?.id??'')))throw new Hint('目标会话无效。')
  if(ctx.kind==='private'&&String(ctx.userId)!==String(ctx.id))throw new Hint('私聊发送目标不一致。')
  if(c.bot&&/^\d{5,15}$/.test(c.bot)){
    const cacheKey=c.port+':'+c.bot
    const cached=verifiedBotCache.get(cacheKey)||0
    if(Date.now()-cached>60000){
      await testOneBot(c,signal)
      verifiedBotCache.set(cacheKey,Date.now())
    }
  }
  const message=[]
  if(payload?.image!=null){
    const raw=String(payload.image)
    const m=/^(?:data:image\/(?:png|jpeg|webp|gif);base64,)?([A-Za-z0-9+/]+={0,2})$/.exec(raw)
    if(!m||m[1].length>MAX_B64_LEN)throw new Hint('待发送图片数据无效。')
    message.push({type:'image',data:{file:'base64://'+m[1]}})
  }
  if(payload?.text!=null&&String(payload.text).trim()){
    message.push({type:'text',data:{text:String(payload.text).slice(0,2000)}})
  }
  if(!message.length)throw new Hint('没有可发送的消息内容。')
  const group=ctx.kind==='group'
  const target=Number(ctx.id)
  return callOneBot(c,group?'send_group_msg':'send_private_msg',
    {...(group?{group_id:target}:{user_id:target}),message},signal,15000)
}
export function matchHistory(list,ctx,c,original){
  const group=ctx.kind==='group'
  const matches=list.filter(m=>{
    if(group?(String(m.group_id)!==String(ctx.id)||m.message_type==='private'):(m.group_id||m.message_type==='group'))return false
    if(m.self_id!=null&&String(m.self_id)!==c.bot)return false
    if(String(m.sender?.user_id??m.user_id)!==String(ctx.userId))return false
    if(!(Math.abs(Number(m.time)*1000-original.time)<8000))return false
    const parts=segments(m)
    if(parts.some(p=>!['text','image','reply','at'].includes(p.type)))return false
    const input=parts.filter(p=>p.type==='text').map(p=>p.data.text).join('')
    return normalize(input)===normalize(original.input)
  })
  if(matches.length!==1)throw new Hint('未唯一匹配本次消息。请稍候重新引用图片发送 /识图。')
  return segments(matches[0])
}
export async function readPicture(ctx,c,original,signal){
  if(!hasOneBotPort(c)||!/^\d{5,15}$/.test(c.bot))throw new Hint('识图需在扩展设置中填写本机 OneBot HTTP 端口和机器人 QQ。')
  const callApi=(action,params={})=>callOneBot(c,action,params,signal,5000)
  const online=await callApi('get_login_info')
  if(String(online?.user_id)!==c.bot)throw new Hint('当前机器人与插件绑定的 QQ 不匹配，已停止取图。')
  const group=ctx.kind==='group'
  const target=Number(ctx.id)
  const history=await callApi(group?'get_group_msg_history':'get_friend_msg_history',
    {...(group?{group_id:target}:{user_id:target}),count:12})
  const parts=matchHistory(history?.messages??history??[],ctx,c,original)
  const ev={message_type:ctx.kind,user_id:ctx.userId,group_id:group?target:undefined}
  return sourceImage(ev,parts,{callApi,selfId:c.bot},signal)
}
