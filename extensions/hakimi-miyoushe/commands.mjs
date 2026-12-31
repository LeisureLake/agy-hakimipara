// 原生指令立即接管。账号身份只来自宿主校验的发送者，发送由宿主合法回复通道完成。
import {runtimePreparationMessage} from './runtime.mjs';
import {matchCharacterInList} from './html-cards.mjs';

const games={原神:'hk4e',崩铁:'hkrpg',星铁:'hkrpg','崩坏：星穹铁道':'hkrpg',绝区零:'nap',崩坏3:'bh3',崩3:'bh3',崩三:'bh3',崩坏学园2:'bh2',未定事件簿:'nxx',星布谷地:'hyg'};
const sections={资料:'profile',角色:'characters',体力:'notes',深渊:'abyss',剧诗:'theater',虚构:'fiction',末日:'shadow',战场:'arena',乐土:'realm',女武神:'characters'};
const charLookupGames=new Set(['hk4e','hkrpg','nap','bh3']);
const rosterMeta={
  hk4e:{gameTitle:'原神',accent:'#38bdf8',cmdHint:'发 /原神 角色名 查看圣遗物与双暴评分一图流'},
  hkrpg:{gameTitle:'崩坏：星穹铁道',accent:'#a78bfa',cmdHint:'发 /崩铁 角色名 查看遗器与光锥一图流'},
  nap:{gameTitle:'绝区零',accent:'#fbbf24',cmdHint:'发 /绝区零 代理人名 查看驱动盘与音擎一图流'},
};
const names={uid:'UID',level:'等级',nickname:'昵称',stats:'账号统计',characters:'角色',name:'名称',active_days:'活跃天数',achievements:'成就',days_active:'活跃天数',achievement_number:'成就',current_resin:'当前树脂',max_resin:'树脂上限',current_stamina:'当前体力',max_stamina:'体力上限'};
const statuses={signed:'签到成功',already_signed:'今日已签到',unsupported:'尚未适配',verification_required:'需要官方验证',login_expired:'登录失效',rate_limited:'请求受限',timeout:'请求超时',submitted_unverified:'结果未确认',permission:'接口未授权',request_failed:'请求失败',invalid_input:'资料不完整'};
const stops=new Set(['verification_required','login_expired','rate_limited','timeout','submitted_unverified']);
const CACHE_MS=300000,POLL_MS=2000,LOGIN_MS=120000,LOGIN_BUDGET_MS=135000,TASK_BUDGET_MS=130000,CHECKIN_BUDGET_MS=120000,MAX_IMAGE_LENGTH=12*1024*1024;
const help=[
  '/米游登录：使用米游社 APP 扫码，将账号绑定到发送者本人的 QQ',
  '/米游退出：清除本 QQ 的登录与缓存；/米游刷新：刷新本 QQ 的角色',
  '/米游签到：签到本人账号下全部已发现的游戏角色',
  '/米游账号、/米游游戏、/米游体力',
  '/原神 <角色名>：生成单角色练度一图流（圣遗物/武器/天赋/双暴分）',
  '/崩铁 <角色名>：生成单角色练度一图流（光锥/遗器/位面饰品/行迹）',
  '/绝区零 <代理人名>：生成代理人一图流（音擎/6号位驱动盘/技能）',
  '/崩坏3 [女武神名|女武神|战场|深渊]：舰长总览/单装甲圣痕/战场/超弦',
  '/原神 [UID] [资料|角色|体力|深渊|剧诗] · /崩铁 [UID] [资料|角色|体力|深渊|虚构|末日]',
  '/崩坏学园2、/未定事件簿、/星布谷地',
  '/米游结果：重发本人五分钟内的最近查询或签到结果',
  '群内登录二维码只会私发给发送者；扫码成功后可继续在群中查询。',
  '群内查询结果会发到该群，图片包含游戏 UID。不会索要或发送 Cookie、密码、验证码。',
];

function identityFor(ctx){
  const session=/^(?:qq:)?(private|group):([1-9]\d{3,19})$/.exec(String(ctx.sessionKey||''));
  const raw=ctx.userId;
  if(!session||!['string','number'].includes(typeof raw))return null;
  if(typeof raw==='number'&&!Number.isSafeInteger(raw))return null;
  const userId=String(raw);
  if(!/^[1-9]\d{3,19}$/.test(userId))return null;
  if(session[1]==='private'&&session[2]!==userId)return null;
  return {actor:'qq:'+userId,userId,group:session[1]==='group'};
}
function parametersFor(command,args){
  const parts=args.trim().split(/\s+/).filter(Boolean);
  const gamePrefix=games[command.slice(1)];
  if(!gamePrefix&&command!=='/米游体力')return parts.length?null:{};
  if(command==='/米游体力'){
    if(parts.length>1||(parts.length===1&&!/^\d{1,20}$/.test(parts[0])))return null;
    return {uid:parts[0],section:'notes',character:''};
  }
  const uidTokens=parts.filter(p=>/^\d{1,20}$/.test(p));
  if(uidTokens.length>1)return null;
  const uid=uidTokens[0];
  const rest=parts.filter(p=>!/^\d{1,20}$/.test(p));
  if(rest.length===0)return {uid,section:'profile',character:''};
  if(rest.length===1&&Object.hasOwn(sections,rest[0]))return {uid,section:sections[rest[0]],character:''};
  if(charLookupGames.has(gamePrefix)&&rest.length<=2&&!rest.some(p=>Object.hasOwn(sections,p))){
    const character=rest.join(' ').trim();
    if(character.length>=1&&character.length<=24&&!/[\x00-\x1f<>]/.test(character)&&!/^qq[:：]/i.test(character)){
      return {uid,section:'characters',character};
    }
  }
  return null;
}
function extractList(value,keys){
  if(Array.isArray(value))return value;
  if(value&&typeof value==='object'){
    for(const k of keys){
      if(Array.isArray(value[k]))return value[k];
    }
  }
  return [];
}
function extractZzzAgent(value,fallback){
  if(!value||typeof value!=='object')return fallback;
  if(Array.isArray(value))return value[0]||fallback;
  if(Array.isArray(value.avatar_list)&&value.avatar_list[0])return value.avatar_list[0];
  if(Array.isArray(value.characters)&&value.characters[0])return value.characters[0];
  if(value.agent&&typeof value.agent==='object')return value.agent;
  return value;
}
function summarize(value,out=[],depth=0){
  if(out.length>=85||depth>4)return out;
  if(Array.isArray(value)){
    for(const item of value){if(out.length>=85)break;summarize(item,out,depth+1);}
  }else if(value&&typeof value==='object'){
    for(const [key,v]of Object.entries(value)){
      if(out.length>=85)break;
      if(/cookie|token|ticket|password|authorization|authkey|device|icon|image|url|secret|credential/i.test(key))continue;
      if(v&&typeof v==='object')summarize(v,out,depth+1);
      else if(v!==null&&!/^https?:/i.test(String(v)))out.push(`${names[key]||key}：${String(v).slice(0,120)}`);
    }
  }
  return out;
}
function bounded(lines){
  const out=[];let size=0;
  for(const line of lines){
    const s=String(line).replace(/[\x00-\x1f]/g,' ').replace(/(?:cookie|[a-z_]*token[a-z_]*|ticket|password|authorization|authkey)\s*[:=]\s*\S+/gi,'[凭据已隐藏]').slice(0,150);
    size+=Buffer.byteLength(s,'utf8')+8;
    if(size>5600||out.length>=95){out.push('图片为摘要；请附本人UID或查询项目缩小范围。');break;}
    out.push(s);
  }
  return out;
}
function imageData(value){
  if(typeof value!=='string'||value.length>MAX_IMAGE_LENGTH)throw new Error('图片格式无效');
  const match=/^(?:data:image\/(?:png|jpeg|webp);base64,)?([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match)throw new Error('图片格式无效');
  return match[1];
}
function charFallbackLines(gameLabel,role,obj,extra=[]){
  const lines=[`${gameLabel} · ${role.nickname||''} · UID ${role.uid} · ${role.region_name||role.region}`,...extra,...summarize(obj)];
  return lines;
}

// deliver(ctx,{image:原始base64}|{text},{private:boolean,userId:可信QQ字符串})。
// private=true 只能发给该发送者本人，宿主拒绝时不得降级把二维码发到群内。
export function createCommands({request,deliver,renderRichCard=null,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}){
  const users=new Map(),pending=new Set();
  function userState(actor){
    if(!users.has(actor))users.set(actor,{epoch:0,running:null,last:null,failure:'',expiry:null});
    return users.get(actor);
  }
  function clearLast(state){clearTimeout(state.expiry);state.expiry=null;state.last=null;}
  function invalidate(actor){
    const states=actor===undefined?users.values():[users.get(actor)];
    for(const state of states){if(!state)continue;clearLast(state);state.failure='';state.epoch++;state.running=null;}
  }
  async function work(command,params,ctx,identity,state,generation){
    const startAt=now(),businessDeadline=startAt+(command==='/米游登录'?LOGIN_BUDGET_MS:TASK_BUDGET_MS);
    const active=()=>state.epoch===generation;
    const data=async(op,p={})=>{
      if(!active())throw new Error('登录会话已变化');
      // 只停止启动新业务请求；已经发出的请求无法在此撤回，也不能把它伪报为已取消。
      // 本地身份复核和制图保留收尾机会，已取得的真实结果仍可缓存或重发。
      if(!['status','render'].includes(op)&&now()>=businessDeadline)throw Object.assign(new Error('本次操作时间预算已用完'),{code:'task_budget_exhausted'});
      // actor 最后写入，任何调用参数均不能覆盖发送者身份。
      const result=await request(op,{...p,actor:identity.actor},ctx.config);
      if(!active())throw new Error('登录会话已变化');
      if(!result?.ok)throw new Error('本地服务未完成请求');
      return result.data;
    };
    const send=async(payload,privateOnly=false)=>{
      if(!active())return;
      const receipt=await deliver(ctx,payload,{private:privateOnly,userId:identity.userId});
      if(receipt===false||receipt?.ok===false)throw new Error('宿主回复未完成');
    };
    const render=async result=>{
      if(result.htmlKind&&typeof renderRichCard==='function'&&ctx.config?.enableRichHtmlCard!==false){
        try{
          const rich=await renderRichCard(result.htmlKind,result.htmlPayload,ctx.config);
          if(rich)return imageData(rich);
        }catch{}
      }
      return imageData((await data('render',{title:result.title,lines:bounded(result.lines)})).image);
    };
    const loginState=async(title,lines)=>send({image:await render({title,lines})},true);
    async function login(){
      const qr=await data('login');
      const qrDeadline=now()+LOGIN_MS,deadline=Math.min(qrDeadline,businessDeadline);
      let officiallyExpired=false,scanNotified=false;
      const notifyScan=async confirmed=>{
        if(scanNotified)return;
        scanNotified=true;
        // 中间提示只尝试一次；送达失败也继续等待官方确认，不把它当作登录失败。
        const lines=confirmed?['已完成手机米游社 APP 扫码确认。']:['请在手机米游社 APP 中确认登录。','确认并保存成功后，Bot 会另行提示登录成功。'];
        try{await loginState('米游社扫码成功',lines);}catch{}
      };
      const finishWaiting=()=>officiallyExpired||deadline===qrDeadline
        ?loginState('二维码已失效',['请发送 /米游登录 重新生成二维码。'])
        :loginState('本次登录等待已结束',['已达到本次回复时间预算，请发送 /米游登录 重新生成二维码。']);
      if(now()>=deadline){await finishWaiting();return;}
      if(typeof qr?.id!=='string'||!qr.id)throw new Error('二维码无效');
      const image=imageData(qr.qr);
      try{await send({image},true);}catch{
        if(active())await send({text:'登录二维码私聊发送失败，请先加好友私聊登录。群中不会展示登录二维码。'});
        return;
      }
      for(let attempt=0;attempt<LOGIN_MS/POLL_MS;attempt++){
        if(!active())return;
        const remaining=deadline-now();
        if(remaining<=0)break;
        await sleep(Math.min(POLL_MS,remaining));
        if(!active())return;
        if(now()>=deadline)break;
        const result=await data('poll',{id:qr.id,defer_refresh:true});
        if(result.status==='Confirmed'){
          // 用户确认很快时，官方轮询可能直接返回 Confirmed；此时也补齐扫码提示。
          await notifyScan(true);
          await loginState('米游社登录成功',['已绑定到发送者本人的 QQ。','现在可在私聊或群中使用 /米游账号、/原神 角色名、/崩铁 角色名、/绝区零 代理人名、/崩坏3、/米游签到。']);
          return;
        }
        if(result.status==='Expired'){officiallyExpired=true;break;}
        if(result.status==='Scanned')await notifyScan(false);
        if(!['Created','Scanned'].includes(result.status)){
          await loginState('米游社登录未完成',['本次扫码未完成，请发送 /米游登录 重新生成二维码。']);
          return;
        }
      }
      if(active())await finishWaiting();
    }
    async function executeRichGame(prefix,matched,account){
      if(prefix==='bh3'){
        const role=matched[0];
        if(params.character){
          const res=await data('data',{account,role:role.key,section:'characters'});
          if(res.status!=='ok')return {account,title:`崩坏3 · ${params.character}`,lines:[`${role.nickname||''} · UID ${role.uid}`,statuses[res.status]||'查询未完成']};
          const suits=extractList(res.data,['battlesuits','characters','valkyries','list']);
          const hit=matchCharacterInList(suits,params.character);
          if(!hit){
            const sample=suits.slice(0,12).map(s=>s?.name).filter(Boolean).join('、');
            return {account,title:`崩坏3 · 未找到「${params.character}」`,lines:[`${role.nickname||''} · UID ${role.uid}`,`已拥有女武神（${suits.length} 套）中未匹配到「${params.character}」。`,sample?`可选示例：${sample}`:'请确认名称或发送 /崩坏3 女武神 查看列表。']};
          }
          return {
            account,
            htmlKind:'bh3_suit',
            htmlPayload:{role,battlesuit:hit},
            title:`崩坏3 · ${hit.name||params.character}`,
            lines:charFallbackLines('崩坏3',role,hit),
          };
        }
        if(params.section==='characters'){
          const res=await data('data',{account,role:role.key,section:'characters'});
          if(res.status!=='ok')return {account,title:'崩坏3 · 女武神',lines:[`${role.nickname||''} · UID ${role.uid}`,statuses[res.status]||'查询未完成']};
          const suits=extractList(res.data,['battlesuits','characters','valkyries','list']);
          return {
            account,
            htmlKind:'bh3_suits',
            htmlPayload:{role,battlesuits:suits},
            title:'崩坏3 · 女武神列表',
            lines:[`${role.nickname||''} · UID ${role.uid} · 共 ${suits.length} 套`,...suits.slice(0,20).map(s=>`${s.name} Lv.${s.level??'?'} · 武器：${s.weapon?.name||'无'}`)],
          };
        }
        if(params.section==='arena'||params.section==='abyss'){
          const isArena=params.section==='arena';
          const res=await data('data',{account,role:role.key,section:params.section});
          if(res.status!=='ok')return {account,title:`崩坏3 · ${isArena?'记忆战场':'超弦空间'}`,lines:[`${role.nickname||''} · UID ${role.uid}`,statuses[res.status]||'查询未完成']};
          const reports=extractList(res.data,['reports','list']);
          return {
            account,
            htmlKind:isArena?'bh3_arena':'bh3_abyss',
            htmlPayload:{role,reports},
            title:`崩坏3 · ${isArena?'记忆战场':'超弦空间'}`,
            lines:charFallbackLines(`崩坏3 ${isArena?'记忆战场':'超弦空间'}`,role,reports),
          };
        }
        if(params.section==='profile'){
          const profRes=await data('data',{account,role:role.key,section:'profile'});
          if(profRes.status!=='ok')return {account,title:'崩坏3 · 舰长总览',lines:[`${role.nickname||''} · UID ${role.uid}`,statuses[profRes.status]||'查询未完成']};
          let notesData=null,abyssData=null;
          try{
            if(role.sections?.some(s=>s.id==='notes')){
              const nr=await data('data',{account,role:role.key,section:'notes'});
              if(nr.status==='ok')notesData=nr.data;
            }
          }catch{}
          try{
            if(role.sections?.some(s=>s.id==='abyss')){
              const ar=await data('data',{account,role:role.key,section:'abyss'});
              if(ar.status==='ok')abyssData=ar.data;
            }
          }catch{}
          return {
            account,
            htmlKind:'bh3_overview',
            htmlPayload:{role,user:profRes.data,notes:notesData,abyss:abyssData},
            title:'崩坏3 · 舰长总览',
            lines:charFallbackLines('崩坏3',role,{profile:profRes.data,notes:notesData}),
          };
        }
        return null;
      }

      if(!['hk4e','hkrpg','nap'].includes(prefix))return null;
      if(!params.character&&params.section!=='characters')return null;

      if(params.character){
        let firstList=[],firstRole=matched[0],lastErr='';
        for(const role of matched){
          if(!active())return null;
          const res=await data('data',{account,role:role.key,section:'characters'});
          if(res.status!=='ok'){lastErr=statuses[res.status]||'查询未完成';continue;}
          const list=extractList(res.data,['characters','avatar_list','agents','list']);
          if(!firstList.length){firstList=list;firstRole=role;}
          const hit=matchCharacterInList(list,params.character);
          if(!hit)continue;
          if(prefix==='hk4e'){
            return {
              account,
              htmlKind:'genshin_char',
              htmlPayload:{role,character:hit},
              title:`原神 · ${hit.name||params.character}`,
              lines:charFallbackLines('原神',role,hit),
            };
          }
          if(prefix==='hkrpg'){
            return {
              account,
              htmlKind:'hsr_char',
              htmlPayload:{role,character:hit},
              title:`崩坏：星穹铁道 · ${hit.name||params.character}`,
              lines:charFallbackLines('崩铁',role,hit),
            };
          }
          // 绝区零：需二次拉取 agent 详情获取驱动盘与音擎
          let detail=hit;
          if(hit.id!==undefined&&hit.id!==null){
            try{
              const detailRes=await data('data',{account,role:role.key,section:'agent',character_id:Number(hit.id)});
              if(detailRes.status==='ok'&&detailRes.data){
                detail=extractZzzAgent(detailRes.data,hit);
              }
            }catch{}
          }
          const agentName=detail.name_mi18n||detail.full_name_mi18n||detail.name||hit.name||params.character;
          return {
            account,
            htmlKind:'zzz_agent',
            htmlPayload:{role,agent:detail},
            title:`绝区零 · ${agentName}`,
            lines:charFallbackLines('绝区零',role,detail),
          };
        }
        const gameLabel=rosterMeta[prefix]?.gameTitle||command.slice(1);
        const sample=firstList.slice(0,12).map(c=>c?.name||c?.name_mi18n||c?.full_name_mi18n).filter(Boolean).join('、');
        return {
          account,
          title:`${gameLabel} · 未找到「${params.character}」`,
          lines:[
            `${firstRole.nickname||''} · UID ${firstRole.uid}`,
            lastErr&&!firstList.length?`查询失败：${lastErr}`:`已拥有的 ${firstList.length} 名角色中未匹配到「${params.character}」。`,
            sample?`可选示例：${sample}`:`可发送 /${command.slice(1)} 角色 查看完整角色列表。`,
          ],
        };
      }

      // 全角色列表卡片（/原神 角色、/崩铁 角色、/绝区零 角色）
      const role=matched[0];
      const res=await data('data',{account,role:role.key,section:'characters'});
      if(res.status!=='ok')return {account,title:`${command.slice(1)} · 角色列表`,lines:[`${role.nickname||''} · UID ${role.uid}`,statuses[res.status]||'查询未完成']};
      const list=extractList(res.data,['characters','avatar_list','agents','list']);
      const meta=rosterMeta[prefix]||{gameTitle:command.slice(1),accent:'#a78bfa',cmdHint:''};
      return {
        account,
        htmlKind:'roster',
        htmlPayload:{...meta,role,characters:list},
        title:`${meta.gameTitle} · 角色列表`,
        lines:[`${role.nickname||''} · UID ${role.uid} · 共 ${list.length} 名`,...list.slice(0,24).map(c=>`${c.name||c.name_mi18n||c.full_name_mi18n} · Lv.${c.level??'?'}`)],
      };
    }
    async function execute(){
      if(command==='/米游帮助')return {title:'米游社助手 · 指令帮助',lines:help};
      if(command==='/米游退出'){
        await data('logout');
        return {cache:false,title:'米游社已退出',lines:['已清除本 QQ 的登录与结果缓存，其他 QQ 的绑定不受影响。']};
      }
      let snapshot=await data('status');
      if(!snapshot?.profile?.uid)return {cache:false,title:'请先扫码登录',lines:['请发送 /米游登录，用米游社 APP 扫码确认。','群内登录二维码只私发给发送者本人。不会要求输入 Cookie、密码或验证码。']};
      const account=snapshot.profile.uid;
      if(command==='/米游刷新'||!snapshot.roles?.length)snapshot=await data('refresh');
      const roles=snapshot.roles||[],lines=[];
      for(const source of snapshot.sources||[])if(source.status!=='ok')lines.push(`${source.name}：${statuses[source.status]||'来源查询未完成'}，角色列表可能不完整。`);
      if(command==='/米游账号'||command==='/米游刷新')return {account,title:command==='/米游刷新'?'米游社角色已刷新':'米游社账号',lines:[...lines,`昵称：${snapshot.profile?.nickname||'未返回'}`,`米游社 UID：${account}`,`已发现角色：${roles.length}`]};
      if(command==='/米游游戏')return {account,title:'全部游戏与角色',lines:[...lines,...roles.map(r=>`${r.game_name} · ${r.nickname||''} · UID ${r.uid} · ${r.region_name||r.region} · 等级 ${r.level??'未返回'}`)]};
      if(command==='/米游签到'){
        let stopped=false,budgetStopped=false;
        for(const role of new Map(roles.map(r=>[r.key,r])).values()){
          if(!active())return;
          const label=`${role.game_name} · ${role.uid} · ${role.region_name||role.region}`;
          if(now()-startAt>=CHECKIN_BUDGET_MS){stopped=true;budgetStopped=true;}
          if(stopped){lines.push(label+'：未执行');continue;}
          const result=await data('checkin',{account,role:role.key});
          lines.push(label+'：'+(statuses[result.status]||'未完成'));
          if(stops.has(result.status))stopped=true;
        }
        if(budgetStopped)lines.push('本次签到已达到时间预算，剩余角色未执行，请稍后重查。');
        return {account,title:'米游社每日签到',lines:lines.length?lines:['没有已发现的角色，请发送 /米游刷新 并查看来源状态。']};
      }
      const notes=command==='/米游体力',prefix=games[command.slice(1)];
      const matched=roles.filter(r=>(notes||String(r.game_biz).split('_')[0]===prefix)&&(!params.uid||String(r.uid)===params.uid));
      if(!notes&&matched.length){
        const richResult=await executeRichGame(prefix,matched,account);
        if(richResult)return richResult;
      }
      if(matched.length)lines.push('图片为摘要；请附本人UID或查询项目缩小范围。');
      for(const role of matched){
        if(!active())return;
        lines.push(`${role.game_name} · ${role.nickname||''} · UID ${role.uid} · ${role.region_name||role.region}`);
        if(now()>=businessDeadline){lines.push('未执行：本次查询已达到时间预算，请稍后重查。');continue;}
        const supported=role.sections?.some(s=>s.id===params.section);
        const result=await data('data',{account,role:role.key,section:supported?params.section:'card'});
        if(!supported)lines.push('该详细接口未适配，以下为基础资料摘要。');
        if(result.status!=='ok')lines.push(statuses[result.status]||'查询未完成');
        else lines.push(...summarize(result.data));
      }
      return {account,title:notes?'实时体力与每日状态':command.slice(1)+' · 游戏资料',lines:lines.length?lines:['当前角色列表未匹配到此游戏或 UID；请发送 /米游刷新 核对数据来源。']};
    }
    try{
      if(command==='/米游登录'){
        try{await login();}catch{
          if(active())await loginState('米游社登录未完成',['本地服务或扫码查询未完成，请重新发送 /米游登录。','不会向聊天发送 Cookie、token 或登录票据。']);
        }
        return;
      }
      if(command==='/米游结果'){
        const current=await data('status'),last=state.last;
        if(!last||now()-last.time>CACHE_MS||(last.account&&last.account!==current.profile?.uid)){
          clearLast(state);
          await send({image:await render({title:'米游社助手 · 最近结果',lines:[state.failure||'本人没有五分钟内可重发的结果，请重新执行查询。']})});
        }else await send({image:last.image});
        state.failure='';return;
      }
      let result;
      try{result=await execute();}catch(error){
        result={cache:false,title:'米游社操作未完成',lines:[error?.code==='task_budget_exhausted'?'本次操作已达到时间预算，未启动后续请求，请稍后重查。':'本地服务或上游查询未完成，请检查登录和接口状态。','未完成的操作不会报告成功；请勿连续重试领奖。']};
      }
      if(!active()||!result)return;
      if(result.account&&(await data('status')).profile?.uid!==result.account){
        clearLast(state);
        result={cache:false,title:'米游社账号已变化',lines:['旧账号结果已丢弃，请使用当前账号重新查询。']};
      }
      const image=await render(result);
      if(result.account&&(await data('status')).profile?.uid!==result.account){clearLast(state);return;}
      if(!active())return;
      if(result.cache!==false){
        clearLast(state);
        state.last={account:result.account,image,time:now()};
        state.expiry=setTimeout(()=>clearLast(state),CACHE_MS);state.expiry.unref?.();
      }
      await send({image});state.failure='';
    }catch(error){
      if(!active())return;
      state.failure='上次图片未确认送达，请检查宿主回复通道；查询结果可用 /米游结果 重发。';
      if(error?.name==='RuntimePreparationError'){
        state.failure=runtimePreparationMessage(error);
        try{await send({text:state.failure},command==='/米游登录');}catch{}
      }
    }
  }
  const commands={};
  const triggers=['/米游帮助','/米游登录','/米游退出','/米游刷新','/米游签到','/米游账号','/米游游戏','/米游体力','/米游结果',...Object.keys(games).map(game=>'/'+game)];
  for(const trigger of triggers)commands[trigger]=async(ctx={})=>{
    const reply=text=>({handled:true,recordToHistory:false,reply:text});
    const identity=identityFor(ctx);
    if(!identity)return reply('无法确认 QQ 发送者身份。私聊身份必须与会话一致；群聊必须由宿主提供发送者 QQ，请升级宿主后重试。');
    const args=ctx.argsText??ctx.args??'';
    const params=typeof args==='string'?parametersFor(trigger,args):null;
    if(!params)return reply('指令参数无法识别；只能查询本人绑定账号，不能指定其他 QQ。请发 /米游帮助 查看用法。');
    if(typeof deliver!=='function')return reply('宿主回复通道不可用，请升级支持图片和本人私聊回复的宿主后重试。');
    const state=userState(identity.actor);
    if(trigger==='/米游登录'||trigger==='/米游退出')invalidate(identity.actor);
    else if(state.running)return reply('本 QQ 的米游社指令正在处理，请等待结果，避免重复签到。');
    const generation=state.epoch,context={...ctx,userId:identity.userId,config:{...ctx.config}};
    const job={actor:identity.actor,promise:null};
    job.promise=new Promise(resolve=>setTimeout(resolve,0)).then(()=>work(trigger,params,context,identity,state,generation)).finally(()=>{
      pending.delete(job);if(state.running===job)state.running=null;
    });
    state.running=job;pending.add(job);
    if(trigger==='/米游登录')return reply(identity.group?'已接管登录，二维码将私聊发送给你。请先加好友以接收私聊，扫码成功后可在群中继续查询。':'已接管登录，稍后私聊发送二维码；请用米游社 APP 扫码确认。');
    return reply('已接管指令，完成后发送结果图片；未收到可发 /米游结果。');
  };
  return {
    commands,invalidate,
    whenIdle:async actor=>{for(;;){const jobs=[...pending].filter(job=>actor===undefined||job.actor===actor);if(!jobs.length)return;await Promise.allSettled(jobs.map(job=>job.promise));}},
    menuCommands:triggers.map(cmd=>({cmd,desc:cmd==='/米游签到'?'签到本人绑定账号下全部已发现角色':'米游社个人绑定与角色一图流查询；/米游帮助 查看用法',scope:'all',ownerOnly:false})),
  };
}
