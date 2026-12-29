import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCommands} from './commands.mjs';
import {createRuntimeInstaller,createRuntimeService,runtimePreparationMessage} from './runtime.mjs';
import {deliverViaOneBot,hasDeliveryChannel,isLoopbackHttpUrl,testOneBotHttp} from './onebot-delivery.mjs';
import {findBrowserExecutable,inlineOfficialImageBatch,renderHtmlCard} from './card-renderer.mjs';
import {
  bh3BattlesuitCard,
  bh3BattlesuitsListCard,
  bh3OverviewCard,
  bh3ReportCard,
  collectCardImageUrls,
  genshinCharacterCard,
  rosterOverviewCard,
  starrailCharacterCard,
  zzzAgentCard,
} from './html-cards.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const installer=createRuntimeInstaller({sourceDir:path.join(root,'runtime')});
let preparation;
function prepare(){
  if(!preparation)preparation=installer.prepare().catch(error=>{preparation=null;throw error;});
  return preparation;
}
// 导入插件后检测系统 Python，并在沙箱持久目录准备独立依赖；不读取任何 Bot 凭据。
void prepare().catch(()=>{});
const service=createRuntimeService({prepare,status:installer.status});
const startupMessage=runtimePreparationMessage;

function buildHtmlForCard(kind,payload,imgMap){
  switch(kind){
    case 'genshin_char':return genshinCharacterCard({...payload,imgMap});
    case 'hsr_char':return starrailCharacterCard({...payload,imgMap});
    case 'zzz_agent':return zzzAgentCard({...payload,imgMap});
    case 'roster':return rosterOverviewCard({...payload,imgMap});
    case 'bh3_overview':return bh3OverviewCard(payload);
    case 'bh3_suit':return bh3BattlesuitCard({...payload,imgMap});
    case 'bh3_suits':return bh3BattlesuitsListCard({...payload,imgMap});
    case 'bh3_arena':return bh3ReportCard({kind:'记忆战场',...payload});
    case 'bh3_abyss':return bh3ReportCard({kind:'超弦空间',...payload});
    default:return null;
  }
}

async function renderRichCard(kind,payload,config={}){
  if(config?.enableRichHtmlCard===false)return null;
  const browserPath=String(config?.browserPath||'').trim();
  if(!findBrowserExecutable(browserPath))return null;
  const urls=collectCardImageUrls(kind,payload);
  const imgMap=urls.length
    ?await inlineOfficialImageBatch(urls,{enabled:config?.officialImages!==false})
    :new Map();
  const html=buildHtmlForCard(kind,payload,imgMap);
  if(!html)return null;
  const width=(kind==='roster'||kind==='bh3_suits')?860:840;
  const rendered=await renderHtmlCard(html,{width,browserPath,timeoutMs:22000});
  return rendered?.base64||null;
}

async function request(op,payload={},config={}) {
  const state = await service.start();
  try {
    const panelStatus=op==='status'&&!payload.actor;
    const response = await fetch(`http://127.0.0.1:${state.port}/api/${panelStatus?'status':'operations'}`,{
      method:panelStatus?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(145000),
      headers:{Authorization:`Bearer ${state.token}`,'Content-Type':'application/json'},
      ...(panelStatus?{}:{body:JSON.stringify({...payload,op})})
    });
    if (!response.ok) return {ok:false,message:'本地服务拒绝请求，请重新打开插件面板。'};
    const result = await response.json();
    return {ok:result.code===0,...result};
  } catch { return {ok:false,message:'本地服务连接中断或查询超时，请重试。'}; }
}
const actions = {
  renderPanel:{label:'米游社管理面板',hidden:true,run:async({config}={})=>({ok:true,html:(await readFile(path.join(root,'panel.html'),'utf8')).replace('<body>','<body data-images="'+(config?.officialImages===false?'off':'on')+'">')})},
  start:{label:'启动 / 检查本地服务',timeoutMs:150000,run:async({config}={})=>{
    if(installer.status().state==='error')void prepare().catch(()=>{});
    try{return await request('status',{},config);}catch(error){return {ok:false,message:startupMessage(error)};}
  }},
  testOneBot:{label:'测试本机 OneBot HTTP 回图通道',timeoutMs:10000,run:async({config}={})=>{
    if(config?.enableOneBotFallback===false)return {ok:false,message:'兼容回图开关已关闭。若宿主支持原生 replyToCommand 可保持关闭。'};
    const url=String(config?.onebotHttpUrl||'').trim();
    if(!isLoopbackHttpUrl(url))return {ok:false,message:'请先在插件设置中填写本机回环 OneBot HTTP 地址（如 http://127.0.0.1:3002）。'};
    try{
      const info=await testOneBotHttp({onebotHttpUrl:url,onebotAccessToken:config?.onebotAccessToken||''});
      return {ok:true,message:`OneBot HTTP 连通正常：${info.nickname||'Bot'} (${info.userId||'unknown'})`,...info};
    }catch(error){
      return {ok:false,message:`OneBot HTTP 连接失败：${error?.message||error}`};
    }
  }},
  testRichCard:{label:'测试角色一图流渲染引擎',timeoutMs:30000,run:async({config}={})=>{
    if(config?.enableRichHtmlCard===false)return {ok:false,message:'高清角色一图流渲染已关闭（当前将回退纯文本摘要卡）。'};
    const browserPath=String(config?.browserPath||'').trim();
    const exe=findBrowserExecutable(browserPath);
    if(!exe)return {ok:false,message:'未在本机检测到 Chrome / Edge，将自动回退 Pillow 摘要卡。可在设置中手动指定浏览器路径。'};
    const t0=Date.now();
    try{
      const html=genshinCharacterCard({
        role:{nickname:'旅行者',uid:'100000000',region_name:'天空岛'},
        character:{
          name:'芙宁娜',element:'Hydro',rarity:5,level:90,friendship:10,constellation:2,
          weapon:{name:'静水流涌之辉',level:90,rarity:5,refinement:1,main_property:{name:'基础攻击力',final:'542'},sub_property:{name:'暴击伤害',final:'88.2%'}},
          selected_properties:[{name:'生命值上限',final:'38,420'},{name:'暴击率',final:'78.6%'},{name:'暴击伤害',final:'218.4%'},{name:'元素充能效率',final:'162.5%'}],
          skills:[{name:'普通攻击',level:6},{name:'孤心沙龙',level:10},{name:'万众狂欢',level:10}],
          artifacts:[{name:'黄金乐曲的变奏',pos_name:'生之花',level:20,rarity:5,set:{name:'黄金剧团'},main_property:{name:'生命值',final:'4,780'},sub_properties:[{name:'暴击率',final:'10.5%',times:2},{name:'暴击伤害',final:'21.0%',times:2},{name:'生命值百分比',final:'9.9%',times:1},{name:'元素充能效率',final:'5.8%',times:0}]}],
        },
      });
      const rendered=await renderHtmlCard(html,{width:840,browserPath,timeoutMs:20000});
      const bytes=rendered?.buffer?.length||0;
      const elapsedMs=rendered?.ms||(Date.now()-t0);
      return {ok:true,message:`渲染正常（${rendered.width}x${rendered.height}@2x · ${Math.round(bytes/1024)} KB · ${elapsedMs}ms）`,browser:exe,width:rendered.width,height:rendered.height,bytes,elapsedMs};
    }catch(error){
      return {ok:false,message:`高清一图流渲染失败（实际查询时会自动回退 Pillow 摘要卡）：${error?.message||error}`};
    }
  }},
};
for (const op of ['status','login','poll','refresh','logout','data','checkin']) {
  actions[op]={label:op,hidden:true,timeoutMs:150000,run:async({payload,config}={})=>{
    // 控制台面板只操作自己的独立账号，聊天身份只取自真实入站发送者。
    const {actor:_ignored,...panelPayload}=payload||{};
    try {return await request(op,panelPayload,config);}catch(error){return {ok:false,message:startupMessage(error)};}
  }};
}
const chat=createCommands({
  request,
  renderRichCard,
  deliver:async(ctx,message,options={})=>{
    if(typeof ctx.replyToCommand==='function'){
      return ctx.replyToCommand({...message,privateToSender:options.private===true});
    }
    return deliverViaOneBot(ctx,message,options);
  },
});
const commands=Object.fromEntries(Object.entries(chat.commands).map(([name,handler])=>[name,async(ctx={})=>{
  if(!hasDeliveryChannel(ctx)){
    return {
      handled:true,
      recordToHistory:false,
      reply:'当前控制台未提供原生图片回复接口，且未配置本机 OneBot HTTP 兼容回图地址。请在插件设置中开启「兼容回图」并填写本机回环 OneBot HTTP 地址（如 http://127.0.0.1:3002）。',
    };
  }
  return handler(ctx);
}]));
export default {
  id:'hakimi-miyoushe',name:'哈基米·米游社助手',version:'1.0.0',author:'seele',license:'MIT',module:'daily',
  capabilities:['network','filesystem','process','onebot'],
  commands,menuGroup:'米游社助手',menuCommands:chat.menuCommands,
  settings:[
    {key:'enableOneBotFallback',label:'兼容官方 4.9.10：启用本机 OneBot HTTP 回图通道',type:'boolean',default:true,description:'当宿主尚未提供原生 replyToCommand 接口时，自动通过下方本机回环 OneBot HTTP 发送二维码与查询卡片；若宿主已原生支持，则优先走原生通道。'},
    {key:'onebotHttpUrl',label:'本机 OneBot HTTP 地址（仅限 127.0.0.1 / localhost）',type:'string',default:'http://127.0.0.1:3002',description:'填写 SnowLuma / NapCat 等本机协议端的 OneBot v11 HTTP 地址；仅在宿主缺少原生 replyToCommand 时启用。'},
    {key:'onebotAccessToken',label:'OneBot HTTP Access Token（可选）',type:'string',secret:true,default:'',description:'若本机 OneBot HTTP 开启了鉴权令牌，请填在此处（加密隐藏保存）。'},
    {key:'enableRichHtmlCard',label:'启用高清角色一图流渲染（原神/星铁/绝区零/崩坏3）',type:'boolean',default:true,description:'开启后使用本机 Chrome / Edge 无头渲染单角色圣遗物/遗器/驱动盘/圣痕一图流与崩坏3战绩卡；关闭或未检测到浏览器时自动回退 Pillow 摘要图。'},
    {key:'browserPath',label:'自定义浏览器路径（可选）',type:'string',default:'',description:'留空时自动检测系统已安装的 Edge / Chrome / Chromium；仅在自动检测不到时手动填写可执行文件路径。'},
    {key:'officialImages',label:'显示官方接口图片',type:'boolean',default:true,description:'关闭后不请求游戏头像、立绘与装备图标。修改后重新打开面板生效。'},
  ],
  setupGuide:async({config}={})=>{
    const state=installer.status();
    const phases={checking:'正在校验服务文件',python:'正在检测电脑上的 Python',venv:'正在创建插件独立环境',dependencies:'首次正在下载并安装依赖',verifying:'正在检查运行依赖',ready:'本地运行环境已就绪'};
    const check={id:'service',label:'系统 Python 与本地服务',status:state.state==='ready'?'ok':'missing',
      detail:state.state==='ready'?'已识别兼容 Python，独立依赖已就绪，无需填写程序路径。账号数据保存在沙箱持久目录。':state.state==='error'?startupMessage(state):`${phases[state.phase]||'正在准备本地运行环境'}。请稍后重新检查；首次准备需要联网，不会安装或修改系统 Python。`};
    const onebotUrl=String(config?.onebotHttpUrl||'').trim();
    const fallbackEnabled=config?.enableOneBotFallback!==false;
    const deliveryCheck={
      id:'delivery',
      label:'QQ 回图与私发二维码通道',
      status:fallbackEnabled&&isLoopbackHttpUrl(onebotUrl)?'ok':'missing',
      detail:fallbackEnabled&&isLoopbackHttpUrl(onebotUrl)
        ?`已启用官方 4.9.10 兼容回图通道（${onebotUrl}；若宿主支持原生 replyToCommand 将自动优先走原生通道）。可点击「测试本机 OneBot HTTP 回图通道」验证连通性。`
        :'未配置本机回环 OneBot HTTP 地址；在官方 4.9.10 上请开启兼容回图并填写本机地址（如 http://127.0.0.1:3002）。',
    };
    const richEnabled=config?.enableRichHtmlCard!==false;
    const detectedBrowser=findBrowserExecutable(String(config?.browserPath||'').trim());
    const cardCheck={
      id:'richCard',
      label:'角色一图流高清渲染引擎',
      status:!richEnabled||detectedBrowser?'ok':'missing',
      detail:!richEnabled
        ?'已关闭高清 HTML 一图流渲染，所有查询使用 Pillow 摘要图。'
        :detectedBrowser
          ?`已检测到本机浏览器（${detectedBrowser}），支持原神/星铁/绝区零单角色装备双暴一图流与崩坏3舰长/女武神/战场/深渊高清卡片。`
          :'未检测到 Chrome / Edge，将自动回退 Pillow 摘要图；可在设置中指定浏览器路径。',
    };
    return {title:'哈基米·米游社助手',summary:'自动识别电脑上已有的 Python 3.11+（64 位），首次联网准备独立依赖。支持双通道发图（优先宿主原生 replyToCommand，自动兼容官方 4.9.10 本机 OneBot HTTP），并内置原神/星铁/绝区零/崩坏3单角色练度一图流与战绩卡片渲染。',
      panelAction:'renderPanel',panelTitle:'我的提瓦特与星海',panelHeight:900,checks:[check,deliveryCheck,cardCheck]};
  },
  actions,
};
