import {request,access,valid,manage,numbers} from './access.mjs';
import {validApplication} from './console.mjs';

export const reviews=['同意申请','拒绝申请','同意邀群并加白'];
const labels={friend_add:'好友申请',group_add:'入群申请',group_invite:'群邀请'};

async function lookup(config,code,{recover=false,any=false}={}) {
  const status=code && (recover || any) ? 'all' : 'pending';
  const limit=200;
  const route='join-requests/list?status='+status+'&limit='+limit+(code?'&q='+code:'');
  let items,previousLast;
  // 控制台的 q 也匹配留言和编号前缀，必须逐页核对完整编号。
  for (let offset=0;;offset+=limit) {
    const result=await request(config,route+'&offset='+offset);
    if (!result.ok || !result.enabled) return '请先在控制台开启入群与好友审批。';
    if (!code && result.counts?.pending!==1) return result.counts?.pending===0
      ? '暂无待审申请。':'请用 /待审列表 核对并指定一个申请编号。';
    items=result.items.filter(x=>code ? x.shortCode===code : x.status==='pending');
    if (items.length || !code || result.items.length<limit) break;
    const last=result.items.at(-1).shortCode;
    if (!last || last===previousLast) return '申请列表翻页异常，请在控制台核对编号。';
    previousLast=last;
  }
  if (items.length!==1) return '未找到唯一的待审申请，请重新查看 /待审列表。';
  const {shortCode,reqKind,userId,groupId,status:itemStatus}=items[0];
  if (typeof shortCode!=='string' || !validApplication(shortCode) || !Object.hasOwn(labels,reqKind)
      || !valid(userId) || (reqKind!=='friend_add' && !valid(groupId))) return '申请信息不完整。';
  if (!any && itemStatus!=='pending' && !(recover && reqKind==='group_invite' && itemStatus==='approved')) {
    return itemStatus==='processing' ? '申请 '+shortCode+' 仍在处理中，请稍后核对审批记录再操作。'
      : '申请已处理，请核对控制台审批记录。';
  }
  return {code:shortCode,type:reqKind,uid:String(userId),gid:reqKind==='friend_add'?'':String(groupId),status:itemStatus};
}

const same=(item,task)=>item?.type===task.type && item.uid===task.uid && item.gid===task.gid;
const retry=task=>task.add ? '稍后重新发送“同意邀请 '+task.code+' 并加白”并确认，可核对状态并补加白，不会重复提交已通过的审批。'
  : '请先核对控制台中 '+task.code+' 的审批记录，未确认结果前不要重复提交。';

export async function reviewRequest(ctx,data,action,args) {
  const code=args.toUpperCase();
  if (code && !validApplication(code)) return '请指定一个申请编号，例如 J1。';
  const add=action==='同意邀群并加白';
  const item=await lookup(ctx.config,code,{recover:add});
  if (typeof item==='string') return item;
  const approve=action!=='拒绝申请';
  const text=ctx.text || ctx.rawText || '';
  const expected=add || /邀群|群邀请|邀请/.test(text)?'group_invite':/好友/.test(text)?'friend_add':
    /加群|入群/.test(text)?'group_add':'';
  if (expected && expected!==item.type) return '申请类型不匹配，请核对编号。';
  if (approve && item.gid && numbers(data.deny,'groups').includes(item.gid)) return '该群在黑名单内。';
  if (add && !data.revision) return '控制台不支持名单版本校验，未执行。';
  const description=(approve?'同意':'拒绝')+labels[item.type]+' '+item.code+'，QQ '+item.uid+
    (item.gid?'，群 '+item.gid:'')+(add?(item.status==='approved'?'，审批已通过，本次仅补加白':'，通过后将该群加入白名单'):'');
  return {...item,approve,add,description};
}

export async function finishRequest(ctx,data,task) {
  const latest=await lookup(ctx.config,task.code,{recover:task.add});
  if (!same(latest,task) ||
      (task.approve && task.gid && numbers(data.deny,'groups').includes(task.gid)) ||
      (task.add && !data.revision)) return '申请或准入设置已变化，请重新查看待审列表。';
  const expected=task.approve?'approved':'rejected';
  if (latest.status!==expected) {
    let item;
    try { ({item}=await request(ctx.config,'join-requests/decide',{shortCode:task.code,approve:task.approve})); }
    catch {
      // HTTP 超时并不表示宿主已取消决定，只读核对，绝不自动重发审批。
      let observed;
      try { observed=await lookup(ctx.config,task.code,{any:true}); } catch {}
      if (!same(observed,task) || observed.status!==expected) return '审批结果尚未确认。'+retry(task);
      item={shortCode:observed.code,reqKind:observed.type,userId:observed.uid,groupId:observed.gid,status:observed.status};
    }
    if (item?.status!==expected || item.shortCode!==task.code ||
        item.reqKind!==task.type || String(item.userId)!==task.uid || String(item.groupId||'')!==task.gid) {
      return '未确认审批结果。'+retry(task);
    }
  }
  const reply=(task.approve?'已同意':'已拒绝')+labels[task.type]+' '+task.code+'。';
  if (!task.add) return reply;
  try {
    // 审批可能耗时，写入前重新取版本、黑名单及主人账号，保留期间的其他编辑。
    const fresh=await access(ctx.config);
    if (String(fresh.ownerQQ)!==String(ctx.userId)) return reply+'主人账号已变化，未执行加白，请核对控制台。';
    return reply+await manage(fresh,ctx.config,'加白','群 '+task.gid);
  }
  catch { return reply+'未确认加白结果，请核对群白名单。'+retry(task); }
}
