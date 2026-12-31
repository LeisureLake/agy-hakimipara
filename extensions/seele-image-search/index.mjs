import {readFileSync} from 'node:fs'
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import schema from './settings.mjs'
import {Hint,hasFF,download,chatImage,dhash,hamming} from './media.mjs'
import {webSearch,pix,sauce,rank} from './sources.mjs'
import {parse} from './messages.mjs'
import {readPicture,canSendViaOneBot,sendViaOneBot,testOneBot} from './qq.mjs'
const meta=JSON.parse(readFileSync(new URL('./extension.json',import.meta.url),'utf8'))
const dataDir=fileURLToPath(new URL('./.hakimi-cache/',import.meta.url))
const clamp=(x,min,max)=>Math.min(max,Math.max(min,x))
const contains=(v,id)=>String(v||'').split(/[,，\s]+/).includes(String(id))
const hash=b=>createHash('sha256').update(b).digest('hex')
export function settings(ctx){
  const c={}
  for(const item of schema){
    const value=ctx.config?.[item.key]
    const d=item.default
    if(item.type==='boolean')c[item.key]=value==null?d:[true,'true',1,'1'].includes(value)
    else if(item.type==='number')c[item.key]=value==null||value===''||!Number.isFinite(Number(value))?d:Math.max(0,Number(value))
    else c[item.key]=String(value??d).trim()
  }

  c.count=clamp(Math.floor(c.count),1,3)
  c.limit=clamp(c.limit,0.25,4)
  c.candidates=clamp(Math.floor(c.candidates),5,40)
  c.high=clamp(c.high,0,100)
  c.low=Math.min(c.high,c.low)
  return c
}
async function favorites(ctx,who,cmd,prev,say){
  await mkdir(dataDir,{recursive:true})
  const path=join(dataDir,'favorites-'+hash(who)+'.json')
  let list=[]
  try{list=JSON.parse(await readFile(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(cmd.kind==='我的收藏'){
    if(!list.length)return say('尚未收藏。')
    return say(list.map((v,i)=>(i+1)+'. '+v.title+'\n'+v.page).join('\n'))
  }
  if(cmd.kind==='取消收藏'){
    if(!list[cmd.index-1])return say('收藏中没有这个序号。')
    list.splice(cmd.index-1,1)
  }else{
    const row=prev?.shown[cmd.index-1]
    if(!row?.page||row.page.length>400)return say('没有对应图片或可保存的作品链接。')
    if(list.some(v=>v.page===row.page))return say('已经收藏过了。')
    if(list.length>=20)return say('已达 20 条，请先删除旧收藏。')
    list.push({title:row.title||row.source,page:row.page})
  }
  await writeFile(path+'.tmp',JSON.stringify(list),{mode:0o600})
  await rename(path+'.tmp',path)
  return say(cmd.kind==='收藏'?'作品链接已收藏，私聊发送 /我的收藏 查看。':'已删除该收藏。')
}
const help='全网搜图 · /搜图 关键词、/壁纸 星空、/头像 角色、/P站 标签、/PID 编号、/画师 名字、/P站日榜、/P站周榜\n随图或引用发 /识图 或 /找原图 会将首图交给 SauceNAO。\n/换一批、/原图 2、/收藏 1、私聊 /我的收藏、/取消收藏 1。自然语言请求用 /取图 确认，原图遵循聊天压缩设置。'

function authorized(ctx,c){
  if(!['private','group'].includes(ctx.kind)||!/^\d+$/.test(ctx.userId)||!/^\d+$/.test(ctx.id))return false
  if(ctx.kind==='private'&&String(ctx.userId)!==String(ctx.id))return false
  if(ctx.kind==='group'&&c.groups&&!contains(c.groups,ctx.id))return false
  return !contains(c.blocked,ctx.userId)&&(ctx.isOwner===true||c.access==='all'||c.access==='list'&&contains(c.allowed,ctx.userId))
}
const identity=ctx=>[ctx.sessionKey,ctx.kind,ctx.id,ctx.userId].join(':')
const clean=s=>String(s||'').replaceAll('[图片]','').trim()
export function createExtension(io={webSearch,pix,sauce,download,rank,readPicture,sendViaOneBot}){
  const pending=new Map(),sessions=new Map(),active=new Set(),usage=new Map()
  let day,quota
  function prune(){
    for(const m of [sessions,pending])for(const [key,a] of m)if(a.until<Date.now())m.delete(key)
  }
  async function execute(ctx,c,request){
    const {cmd}=request
    const group=ctx.kind==='group',target=ctx.id,master=ctx.isOwner===true
    const who=String(ctx.userId),key=identity(ctx)
    const prev=sessions.get(key)
    let failed=false
    const signal=AbortSignal.timeout(105000)
    const reply=async payload=>{
      try{
        if(typeof ctx.replyToCommand==='function')await ctx.replyToCommand(payload)
        else await (io.sendViaOneBot||sendViaOneBot)(ctx,c,payload,signal)
      }catch{failed=true;throw Error('回复未确认')}
    }
    const say=s=>reply({text:String(s).slice(0,2000)})
    if(cmd.kind==='搜图帮助')return say(help)
    if(['搜图自检','搜图额度'].includes(cmd.kind)){
      if(!master)return say('仅主人可用。')
      if(group)return say('请私聊查询。')
      if(cmd.kind==='搜图额度')return say(quota&&quota.key===hash(c.sauceKey)?
        '上次查询 '+quota.time+'，短期剩余 '+quota.values[0]+'，长期剩余 '+quota.values[1]:'当前密钥还没有成功查询记录。')
      const channel=typeof ctx.replyToCommand==='function'?'宿主原生 replyToCommand':(canSendViaOneBot(c)?'本机 OneBot HTTP 兼容回图 (127.0.0.1:'+c.port+')':'未配置回图通道')
      return say('FFmpeg '+(await hasFF()?'可用':'不可用')+'，回图通道：'+channel+'，大图压缩'+(c.compress?'开启，阈值 '+c.limit+' MiB':'关闭')+
        '\nSauceNAO '+(c.sauceKey?'已填写':'未填写')+'，Pixiv '+(c.pixivToken||c.refresh?'已填写':'未填写')+'。未远程验证授权。')
    }

    if(active.has(who)||active.size>=3)return say('搜图忙，请稍后重试。')
    active.add(who)
    try{
      if(cmd.kind.includes('收藏')){
        if(group&&cmd.kind!=='收藏')return await say('请在私聊管理收藏。')
        return await favorites(ctx,who,cmd,prev,say)
      }
      const reverse=cmd.kind==='识图'||cmd.kind==='找原图'
      const more=cmd.kind==='换一批',original=cmd.kind==='原图'
      if(more&&!prev?.job||original&&!prev?.shown[cmd.index-1])return await say('没有对应的近期搜索结果，请重新搜索。')
      if(reverse&&(!c.reverse||!c.sauceKey))return await say('请先在插件设置中启用识图并配置 SauceNAO API Key。')
      const now=Date.now(),today=new Date().toDateString()
      if(day!==today){day=today;usage.clear()}
      if(!(master&&c.exempt)){
        const u=usage.get(who)||{count:0,time:0}
        const gkey='g-'+target,gn=usage.get(gkey)||0
        if(now-u.time<c.cooldown*1000)return await say('操作太快，请稍后再搜。')
        if(c.daily&&u.count>=c.daily||group&&c.groupDaily&&gn>=c.groupDaily)return await say('已达到插件今日使用上限。')
        usage.set(who,{count:u.count+1,time:now})
        if(group)usage.set(gkey,gn+1)
      }
      let job=more?{...prev.job,page:prev.job.page+1}:{...cmd,page:1}
      let rows,caption=''
      if(reverse){

        const b=await io.readPicture(ctx,c,request,signal)
        const result=await io.sauce(b,c,signal)
        quota={key:hash(c.sauceKey),time:new Date().toLocaleString('zh-CN'),values:result.quota}
        const best=result.rows[0]
        if(!best)return await say('没有达到相似度阈值的匹配，未认定原图。')
        const high=best.score>=c.high
        caption=(high?'最相似的作品':'可能的出处，尚未确认')+'\n'+result.rows.slice(0,high?1:3)
          .map(a=>a.score+'% '+a.title+'\n'+a.page).join('\n')
        if(!high||!best.pid||!c.pixiv||!(c.pixivToken||c.refresh))return await say(caption)
        job={kind:'PID',q:best.pid,page:1}
        try{rows=await io.pix(job,c,signal)}catch{return await say(caption+'\nPixiv 暂时无法下载。')}
      }else if(original)rows=[prev.shown[cmd.index-1]]
      else if(['搜图','壁纸','头像'].includes(job.kind)){
        rows=await io.webSearch(job,c,signal)
        if(c.smart&&rows.length)rows=await io.rank(rows,job.q,signal,c)
      }else rows=await io.pix(job,c,signal)
      const count=original||reverse?1:Math.min(3,job.count||c.count)
      const used=new Set(more?prev.used:[])
      const visuals=[...(more&&Array.isArray(prev.visuals)?prev.visuals:[])]
      const pendingHashBufs=[]
      const shown=[],notes=[]
      let attempts=0,lastProblem=''
      for(const row of rows){
        if(shown.length>=count||signal.aborted||attempts>=count+14)break
        if(!row.url||used.has(row.url))continue
        attempts++
        let b,digest,vhash='',out
        try{
          b=await io.download(row.url,signal)
          digest=hash(b)
          if(used.has(digest))continue
          if(!original&&(visuals.length||pendingHashBufs.length)){
            const needPrev=pendingHashBufs.splice(0)
            const computed=await Promise.all([
              ...needPrev.map(pb=>dhash(pb,signal).catch(()=>'')),
              dhash(b,signal).catch(()=>''),
            ])
            vhash=computed.pop()||''
            for(const ph of computed)if(ph)visuals.push(ph)
            if(vhash&&visuals.some(v=>hamming(v,vhash)<=8)){used.add(row.url);used.add(digest);continue}
          }
          out=await chatImage(b,c,signal)
        }catch(e){if(e instanceof Hint)lastProblem=e.message;continue}
        if(signal.aborted)break
        const details=c.sources&&!reverse?row.source+' '+row.title+(row.page?'\n'+row.page:''):''

        if(details)notes.push((shown.length+1)+'. '+details.slice(0,600))
        await reply({image:out.toString('base64')})
        shown.push(row)
        used.add(row.url)
        used.add(digest)
        if(vhash)visuals.push(vhash)
        else if(!original)pendingHashBufs.push(b)
        if(!original){
          if(sessions.size>=300)sessions.delete(sessions.keys().next().value)
          sessions.set(key,{job,shown,used:[...used].slice(-120),visuals:visuals.slice(-120),until:Date.now()+600000})
        }
      }

      if(shown.length&&(caption||notes.length))await say(caption||notes.join('\n'))
      if(!original&&pendingHashBufs.length&&!signal.aborted){
        const tail=await Promise.all(pendingHashBufs.splice(0).map(pb=>dhash(pb,signal).catch(()=>'')))
        for(const ph of tail)if(ph)visuals.push(ph)
        const cur=sessions.get(key)
        if(cur)cur.visuals=visuals.slice(-120)
      }
      if(!shown.length)await say([caption,lastProblem||'没有可发送的新图，请换关键词或检查来源网络。',c.sources?rows[0]?.page:''].filter(Boolean).join('\n'))
    }catch(e){
      if(!failed)await say(e instanceof Hint?e.message:'搜图未完成，请检查网络、授权或本机取图接口。')
    }finally{active.delete(who)}
  }
  const done=reply=>reply?{handled:true,reply}:{handled:true}
  function run(ctx){
    prune()
    const c=settings(ctx)
    if(!authorized(ctx,c))return done('当前用户或会话未获搜图权限。')
    const rawArgs=ctx.argsText??(Array.isArray(ctx.args)?ctx.args.join(' '):(ctx.args||''))
    const input=clean(ctx.command+' '+rawArgs)
    if(input==='/搜图帮助')return done(help)
    if(typeof ctx.replyToCommand!=='function'&&!canSendViaOneBot(c)){
      return done('请在支持异步回图的哈基米版本中使用真实 QQ 指令，或在插件设置中开启「兼容官方 4.9.10 回图」并填写本机 OneBot HTTP 端口（如 3002）。')
    }
    const key=identity(ctx)
    const original=input==='/取图'?pending.get(key):{input,time:Date.now(),cmd:parse(input,false)}
    if(!original?.cmd)return done(input==='/取图'?'没有待确认的请求。':help)
    pending.delete(key)
    void execute(ctx,c,original).catch(()=>{})
    return done()
  }
  const triggers='搜图 P站 p站 PID pid P站日榜 p站日榜 P站周榜 p站周榜 画师 壁纸 头像 换一批 原图 收藏 我的收藏 取消收藏 识图 找原图 取图 搜图帮助 搜图额度 搜图自检 识图[图片] 找原图[图片]'.split(' ')
  return {...meta,settings:schema,
    commands:Object.fromEntries(triggers.map(name=>['/'+name,run])),
    actions:{
      diagnostics:{label:'检查 FFmpeg 与配置',async run({config}){
        const c=settings({config})
        return {ok:true,message:'FFmpeg '+(await hasFF()?'可用':'未找到')+'，压缩'+(c.compress?'开启':'关闭')+'，SauceNAO '+(c.sauceKey?'已填写':'未填写')+'，4.9.10 兼容回图'+(canSendViaOneBot(c)?'已就绪 (127.0.0.1:'+c.port+')':'未配置端口')+'，识图取图'+(c.port&&c.bot?'已配置':'未配置')+'。未请求外部接口。'}
      }},
      testOneBot:{label:'测试本机 OneBot HTTP 通道',async run({config}){
        const c=settings({config})
        if(!canSendViaOneBot(c))return {ok:false,message:'请先开启兼容回图并填写本机 OneBot HTTP 端口（如 3002）。'}
        try{
          const info=await testOneBot(c)
          return {ok:true,message:'本机 OneBot HTTP 连通正常：'+(info.nickname||'Bot')+' ('+info.userId+')',...info}
        }catch(e){
          return {ok:false,message:e instanceof Hint?e.message:'本机 OneBot HTTP 连接失败，请检查端口与鉴权令牌。'}
        }
      }},
    },
    hooks:{onMessage(ctx){
      let input=clean(ctx.text)
      if(Array.isArray(ctx.mentions)&&ctx.mentions.some(m=>m&&m.isSelf===true)){
        input=input.replace(/^(?:@\S+\s*)+/,'').trim()
      }
      const cmd=parse(input)
      if(!cmd)return {}
      const c=settings(ctx)
      if(!authorized(ctx,c)||!input.startsWith('/')&&!c.natural)return {}
      prune()
      if(pending.size>=200)pending.delete(pending.keys().next().value)
      pending.set(identity(ctx),{input,time:Date.now(),until:Date.now()+120000,cmd})
      return {block:true,reply:(['识图','找原图'].includes(cmd.kind)?'会把首张图片交给 SauceNAO 查询。':'')+'请在两分钟内发 /取图 确认。'}
    }}
  }
}
export default createExtension()
