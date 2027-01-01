import {access, manage, valid} from './access.mjs';
import {control, muted, ownerOnly, ignored, videoMode, isVideoMessage, videoPrompt} from './groups.mjs';
import {parse, commands, names} from './parse.mjs';
import {sessionActions, sessionSetting, globalTarget} from './session.mjs';
import {drawing, drawActions} from './drawing.mjs';
import {billActions, consoleAction} from './console.mjs';
import {reviews,reviewRequest,finishRequest} from './approval.mjs';
import {propose,consume,needsConfirmation,preview} from './confirm.mjs';
import {recognize} from './intent.mjs';

const menu = [
  '哈基米·主人特权',
  '群控支持自然语言。私聊管理指定群时先填群号。',
  '/当前模型  /当前角色  /本群恢复默认  /重置会话',
  '/今日花费 或 /今日用量（群内公开全部会话的 Token 总数和预估费用）',
  '私聊：/运行状态  /今日日程  /成长管理',
  '私聊：/全局模型  /全局角色  /思考强度  /全局静默  /全局恢复',
  '私聊：/待审列表  /同意申请 J1  /拒绝申请 J1',
  '邀群并放行：同意邀请 J1 并加白',
  '配套控制台群内：把 @成员 禁言半小时、解禁 @成员、踢出 @成员、改名片 @成员 小明',
  '需确认时发送 /确认执行 六位码 或 /取消执行',
  '可选：/智能控制 一句话（需先配置模型）',
  '/安静 [30分钟]  /出来  /取消安静',
  '/只听我的  /取消只听我的  /群状态',
  '/无视 @成员  /解除无视 @成员',
  '/本群模型 2  /本群角色 女仆（不填查询，填“默认”跟随全局）',
  '私聊查看 /模型列表  /角色列表',
  '/仅主人画图  /禁止画图  /允许画图  /画图白名单',
  '/画图授权 @成员  /取消画图授权 @成员  /画图限额 5',
  '/仅主人看视频  /禁止看视频  /允许看视频  /看视频状态（默认仅主人，非允许静默无视）',
  '仅私聊：/全体安静  /全体恢复',
  '/白名单  /黑名单  /加白 群 123456  /加黑 私聊 123456',
  '也可以说：请查看白名单、把群 123456 加入白名单。',
].join('\n');
const lists = new Set(['白名单','黑名单','加白','加黑']);
const settings = new Set([...sessionActions,'当前模型','当前角色','全局模型','全局角色','思考强度','本群恢复默认']);
const admin = new Set(['运行状态','今日日程','全局静默','全局恢复','待审列表','同意申请','拒绝申请','成长管理']);
const privateOnly = new Set([...lists,...admin,...reviews,'全局模型','全局角色','思考强度','全体安静','全体恢复','模型列表','角色列表']);
const noArgs = new Set(['重置会话','全局静默','全局恢复','当前模型','当前角色','运行状态',...billActions,'今日日程']);
const session = /^(?:qq:)?(group|private):([1-9]\d{0,15})$/;
const denied = {block:true, handled:true,recordToHistory:false};
const answer = reply => ({...denied,reply});
const unavailable = '无法核验主人或确认操作结果，请检查插件设置中的本机端口和控制台授权，并核对当前状态。';

// 不让只读查询占用写队列。名单读改写和确认、取消仍保持原来的先后顺序。
const queries = new Set(['主人菜单','群状态','看视频状态','白名单','黑名单','画图白名单','待审列表',
  '模型列表','角色列表','当前模型','当前角色','运行状态',...billActions,'今日日程']);
const optionalSettings = new Set(['本群模型','本群角色','全局模型','全局角色','思考强度']);
function isQuery([action,args],group) {
  if (queries.has(action)) return true;
  if (action==='成长管理') return !args || args==='状态';
  return optionalSettings.has(action) && (!args || (!group && action.startsWith('本群') && valid(args)));
}

const localGroupOnly = new Set(['安静','出来','取消安静','只听我的','取消只听我的','无视','解除无视','群状态','仅主人看视频','禁止看视频','允许看视频','看视频状态']);
const localAnyActions = new Set(['全体安静','全体恢复','主人菜单','功能介绍','取消执行']);
function canSkipConsoleAuth(ctx, group, action) {
  if (ctx.isOwner !== true || !valid(String(ctx.userId ?? ''))) return false;
  if (String(ctx.config?.accessKey || '').trim()) return false;
  return localAnyActions.has(action) || (Boolean(group) && localGroupOnly.has(action));
}

let queue = Promise.resolve();
async function execute(ctx,group,[action,args],explicit) {
  const data = canSkipConsoleAuth(ctx, group, action)
    ? { ownerQQ: String(ctx.userId), allow: { groups: group ? [group] : [] }, deny: { groups: [] } }
    : await access(ctx.config);
  if (String(data.ownerQQ) !== String(ctx.userId)) {
    return explicit ? denied : ordinary(ctx,group,false);
  }
  const key = data.ownerQQ+':'+ctx.sessionKey;
  const confirmed=action==='确认执行';
  let pinned;
  let inferred=false;
  if (confirmed) {
    const task=consume(key,args);
    if (!task) return answer('确认码无效或已过期，请重新发起。');
    [action,args,pinned]=task;
  } else if (action==='取消执行') {
    consume(key,null);
    return answer('本会话已无待确认操作。');
  } else if (action==='智能控制') {
    if (!ctx.config.aiEnabled) return answer('智能控制未启用。请先在插件设置中配置模型并启用。');
    if (!args) return answer('请在 /智能控制 后写一句请求。');
    let task;
    try { task=await recognize(ctx.config,args); }
    catch { return answer('智能识别失败或超时，请检查模型配置或使用本地指令。'); }
    if (!task) return answer('未识别到支持的操作，请查看 /主人菜单。');
    [action,args]=task;
    inferred=true;
  }
  if (group && privateOnly.has(action)) return answer('请在主人私聊中操作。');
  if (noArgs.has(action) && args) return answer('请单独发送 /'+action+'。');
  if (action==='本群恢复默认' && (group ? !!args : !valid(args))) return answer('在群内直接发送 /本群恢复默认，私聊时请附群号。');
  if (reviews.includes(action)) {
    if (confirmed) return answer(await finishRequest(ctx,data,pinned));
    const target=await reviewRequest(ctx,data,action,args);
    if (target==='暂无待审申请。' && !explicit && !args) return ordinary(ctx,group,true);
    if (typeof target==='string') return answer(target);
    const code=propose(key,[action,target.code,target]);
    return answer('待确认：'+target.description+'。60 秒内发送 /确认执行 '+code+'，或 /取消执行。');
  }
  if (inferred && !group && !privateOnly.has(action) && !billActions.has(action) && !['当前角色','当前模型','群状态'].includes(action)) {
    return answer('请在目标群内使用这项智能控制。');
  }
  if (!confirmed && (inferred || needsConfirmation(action,args))) {
    let description=preview(action,args);
    if (action==='全局模型' || action==='全局角色') {
      pinned=await globalTarget(ctx.config,action,args);
      if (typeof pinned==='string') return answer(pinned);
      description=action+'「'+pinned.name+'」'+(pinned.id===pinned.name?'':' ('+pinned.id+')');
    }
    const code=propose(key,[action,args,pinned]);
    return answer('待确认：'+description+'。60 秒内在这里发送 /确认执行 '+code+'，或 /取消执行。');
  }
  if (action === '主人菜单') return answer(menu);
  if (action === '功能介绍') return answer('主人，我可以帮你管理群聊、切换模型和角色。发 /今日花费 可查全部会话的 Token 总数和预估费用，群里会公开汇总，私聊可看分项、日程和待审申请。'+
    (ctx.ownerModeration ? '有权限时我还可以禁言、解禁、踢人和改群名片，执行前会请你确认。' : '群管确认与新群邀约提醒需要配套控制台。')+
    '画图权限和名单写入也需要控制台支持。发 /主人菜单 看用法。');
  if (action==='画图授权' && !args && /允许\s*[他她]\s*画图/.test(ctx.text || '')) return answer('请用 /画图授权 @成员 或填写 QQ 号。');
  if (billActions.has(action)||admin.has(action)||action==='重置会话') return answer(await consoleAction(ctx,group,data,action,args));
  if (drawActions.includes(action)) return answer(await drawing(ctx,group,data,action,args));
  if (settings.has(action)) return answer(await sessionSetting(ctx.config,data,group,action,args,pinned));
  if (lists.has(action)) return answer(await manage(data,ctx.config,action,args));
  return answer(control(ctx,group,data,action,args));
}

async function handle(ctx) {
  const key = session.exec(ctx.sessionKey);
  if (!key || (ctx.kind && key[1] !== ctx.kind)) return {};
  const group = key[1] === 'group' ? key[2] : '';
  const candidate = ctx.isOwner === true && valid(String(ctx.userId ?? '')) && (Boolean(group) || key[2] === String(ctx.userId));
  const rawInput = ctx.command ? String(ctx.rawText || ctx.command) : String(ctx.text || '');
  const parsed = parse(rawInput, { allowNaturalLanguage: candidate });
  if (parsed) {
    if (!candidate) return denied;
    if (ctx.ownerRequestUnsafe && (reviews.includes(parsed[0]) || parsed[0]==='确认执行')) return denied;
    if (group && /^(?:同意|拒绝)[。！!]*$/.test(rawInput.trim())) return ordinary(ctx,group,false);
    const timed = {...ctx,config:{...ctx.config,deadline:Date.now()+2700}};
    const run = () => execute(timed,group,parsed,rawInput.trim().startsWith('/')).catch(err=>{
      if (err.name==='TimeoutError' || err.name==='AbortError') {
        return answer('控制台请求超时，请先核对当前状态，再决定是否重试。');
      }
      return answer(err.message === 'conflict' ? '配置已变化，请刷新后重试。' : unavailable);
    });
    if (isQuery(parsed,group)) return run();
    queue = queue.then(run);
    return queue;
  }
  return ordinary(ctx,group,candidate);
}

async function verifyOwnerOrdinary(ctx, candidate) {
  if (!candidate) return false;
  if (!String(ctx.config?.accessKey || '').trim()) return true;
  try {
    return String((await access(ctx.config)).ownerQQ) === String(ctx.userId);
  } catch {
    return candidate;
  }
}

async function ordinary(ctx,group,candidate) {
  if (group && muted(group)) return denied;
  if (group && ownerOnly(group)) {
    return (await verifyOwnerOrdinary(ctx, candidate)) ? {} : denied;
  }
  if (group && ignored(group,String(ctx.userId ?? ''))) return denied;
  if (group && isVideoMessage(ctx)) {
    const mode = videoMode(group);
    if (mode === 'deny') return denied;
    if (mode === 'owner') {
      return (await verifyOwnerOrdinary(ctx, candidate)) ? {} : denied;
    }
  }
  return {};
}

const OWNER_HELP_RE = /命令|指令|菜单|安静|闭嘴|别说话|闭麦|静音|静默|只听|无视|看视频|画图|白名单|黑名单|模型|角色|重置|花费|用量|日程|待审|插件|主人特权|怎么(?:让|控制|管理|关|开|设|查|禁)/;
const ownerHelpPrompt = [
  '【主人特权插件指令参考（仅主人私聊可见；主人询问用法时请按人设自然告知对应指令，勿编造未列指令）】',
  '本机已启用「哈基米·主人特权」插件，主人可直接发送斜杠指令或自然语言（群内发不要带 @；私聊管理指定群时在指令后先写群号）：',
  '· 群安静与群控：/安静 [时长]（如 /安静 30分钟，私聊发 /安静 群号 30分钟）、/出来、/只听我的、/取消只听我的、/无视 @成员、/解除无视 @成员、/群状态、/全体安静、/全体恢复',
  '· 看视频权限（默认允许，可按需限制）：/仅主人看视频、/禁止看视频、/允许看视频、/看视频状态',
  '· 模型与角色：/当前模型、/当前角色、/本群模型、/本群角色、/模型列表、/角色列表、/全局模型、/全局角色、/思考强度、/本群恢复默认、/重置会话',
  '· 查询与运维：/今日花费、/今日用量、/运行状态、/今日日程、/待审列表、/同意申请、/拒绝申请、/白名单、/黑名单、/主人菜单',
].join('\n');

export default {
  id:'owner-quiet',name:'哈基米·主人特权',version:'1.5.6',author:'seele',
  menuGroup:'群管运维',
  settings:[
    {key:'port',label:'本机哈基米控制台端口',type:'number',min:1,max:65535,default:3120},
    {key:'accessKey',label:'本机控制台访问令牌（核验主人、管理名单及群设置）',type:'password',secret:true,default:''},
    {key:'aiEnabled',label:'启用 /智能控制，仅把主动提交的指令发给下方模型',type:'boolean',default:false},
    {key:'aiUrl',label:'模型完整地址（HTTPS 或本机 HTTP，含 /v1/chat/completions）',type:'text',default:''},
    {key:'aiModel',label:'模型 ID',type:'text',default:''},
    {key:'aiKey',label:'模型 API 密钥（本机免鉴权可留空）',type:'password',secret:true,default:''},
  ],
  menuCommands:names.map(name=>({cmd:'/'+name,desc:name,ownerOnly:true,
    scope:privateOnly.has(name)?'private':'all'})),
  commands:Object.fromEntries(commands.map(cmd=>[cmd,handle])),
  hooks:{
    onMessage:handle,
    onBeforeWake:({sessionKey,isOwnerSession,recentUserText})=>{
      if (isOwnerSession && OWNER_HELP_RE.test(String(recentUserText || ''))) {
        return {extraPrompt:ownerHelpPrompt};
      }
      const m = session.exec(sessionKey);
      if (m?.[1] !== 'group') return {};
      if (muted(m[2])) return {skip:true};
      const extraPrompt = videoPrompt(m[2]);
      return extraPrompt ? {extraPrompt} : {};
    },
  },
};
