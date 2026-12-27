import {groupAllowed, request, valid} from './access.mjs';

const shortCode = /^J[1-9]\d{0,7}$/;
export const validApplication = value => shortCode.test(value.toUpperCase());
const pageSize = 10;
const kinds = new Map([['friend_add','好友'],['group_add','入群'],['group_invite','邀群']]);
const growthItems = new Set(['摄影','音乐','美食','星空','散步','阅读','水族','绘画','俏皮句尾','睡前道别','到家报平安','早安招呼']);
const count = n => Number.isSafeInteger(n) && n >= 0;

export const billActions = new Set(['今日用量','今日花费']);

function dailyBill({ok,minDay,days,totals,symbol},group) {
  const unavailable='今日账单暂不可用，请检查控制台的「令牌与花费」。';
  if (!ok || typeof minDay!=='string' || !/^\d{4}-\d\d-\d\d$/.test(minDay)) return unavailable;
  // 控制台的 totals 省略缓存写入，优先使用北京时间当天的明细。
  if (days!==undefined && !Array.isArray(days)) return unavailable;
  const today=days?.find(row=>row?.day===minDay);
  if (days?.length && !today) return unavailable;
  const {turns,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens=0,estimatedCost}=today ?? totals ?? {};
  if (![turns,inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens].every(count)) return unavailable;
  // 思考 Token 已经包含在输出中。
  const total=inputTokens+cacheReadTokens+cacheWriteTokens+outputTokens;
  if (!count(total)) return unavailable;
  let cost='暂不可用';
  if (['$','¥','￥'].includes(symbol) && Number.isFinite(estimatedCost) && estimatedCost>=0) {
    cost=symbol+estimatedCost.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
  }
  const summary='消耗 '+total.toLocaleString('en-US')+' Token，预估花费 '+cost;
  if (group) return '控制台全部会话今日合计（北京时间 '+minDay+'）\n'+summary;
  return '今日花费（北京时间 '+minDay+'）\n'+summary+
    '\n共 '+turns+' 轮，未命中输入 '+inputTokens+'，输出 '+outputTokens+
    '，缓存读取 '+cacheReadTokens+'，缓存写入 '+cacheWriteTokens+'。';
}
const ready = state => state === true ? '已连接' : state === false ? '未连接' : '状态未知';

async function pending(config,args) {
  const n = Number(args || 1);
  if ((args && !valid(args)) || !Number.isSafeInteger(n * pageSize)) return '请输入有效的待审页码。';
  const result = await request(config,'join-requests/list?status=pending&limit='+pageSize+'&offset='+(n-1)*pageSize);
  if (!result.ok || !Array.isArray(result.items) || !count(result.counts?.pending)) throw new Error('format');
  const pages = Math.max(1,Math.ceil(result.counts.pending / pageSize));
  if (n > pages) return '页码范围 1 至 '+pages;
  const rows = result.items.map(item => {
    const kind = kinds.get(item.reqKind);
    const group = item.reqKind !== 'friend_add';
    if (item.status !== 'pending' || !kind || !shortCode.test(item.shortCode) ||
        !valid(item.userId) || (group && !valid(item.groupId))) throw new Error('format');
    return item.shortCode+' '+kind+' QQ '+item.userId+(group ? ' 群 '+item.groupId : '');
  });
  return '待审列表（'+n+'/'+pages+'）'+(result.enabled ? '' : ' 审批未开启')+'\n'+(rows.join('\n') || '暂无待审申请。');
}

async function decide(config,action,args) {
  const code = args.toUpperCase();
  if (!validApplication(code)) return '请指定一个申请编号，例如 /'+action+' J1。';
  const approve = action === '同意申请';
  try {
    const {item} = await request(config,'join-requests/decide',{shortCode:code,approve});
    if (item?.shortCode !== code || item.status !== (approve ? 'approved' : 'rejected')) throw new Error('verify');
    return (approve ? '已同意' : '已拒绝')+'申请 '+code+'。';
  } catch (error) {
    if (error.message === 'conflict') return '申请状态已变化，请重新查看待审列表。';
    throw error;
  }
}

async function growth(config,owner,args) {
  const [action,item,...extra] = args.split(/\s+/);
  const query = !action || action === '状态';
  const needsItem = ['撤销','停用','恢复'].includes(action);
  if (extra.length || (needsItem ? !growthItems.has(item) : item || (!query && !['开启','暂停','联动','断开'].includes(action)))) {
    return '用法为 /成长管理 状态、开启、暂停、联动、断开、撤销 摄影、停用 摄影 或 恢复 摄影。';
  }
  const route = 'memory-v2/growth';
  const result = await request(config,route);
  if (!result.ok || !Array.isArray(result.profiles)) throw new Error('format');
  const profile = result.profiles.find(p => p.scope === 'qq:private:'+owner) ??
    result.profiles.find(p => p.scope === 'private:'+owner);
  if (!profile || profile.group) return '尚无本人私聊成长档案。请先开启长期记忆，再私聊发送 /成长 开启。';
  if (query) {
    const list = items => Array.isArray(items) && items.filter(i=>growthItems.has(i)).join('、') || '无';
    return ['成长'+(profile.enabled ? '已开启' : '已暂停')+(profile.linked ? '，已联动' : '，未联动'),
      '兴趣 '+list(profile.interests),'习惯 '+list(profile.habits),'停用 '+list(profile.blocked)].join('\n');
  }
  if (action === '联动' && !profile.enabled) return '请先开启成长，再设置联动。';
  const {message} = await request(config,route,{scope:profile.scope,action,item});
  // 宿主对不适用的操作也可能返回 ok，只有明确的成功消息才能确认变更。
  const expected = '已'+action+(needsItem ? ' '+item : '')+'。';
  return typeof message === 'string' && message.startsWith(expected) ? expected : '未确认成长变更，请查看 /成长管理 状态。';
}

export async function consoleAction(ctx,group,data,action,args='') {
  const {config,sessionKey} = ctx;
  const owner = String(data.ownerQQ);
  const target = group ? 'group:'+group : 'private:'+owner;
  if (!valid(owner) || owner !== String(ctx.userId) || (group && !valid(group)) ||
      (sessionKey !== target && sessionKey !== 'qq:'+target)) return '请在主人当前 QQ 会话中操作。';
  if (billActions.has(action)) {
    if (group && !groupAllowed(data,group,false)) return '该群未放行。';
    return dailyBill(await request(config,'tokens/daily-bill?days=1'),group);
  }
  if (group && action !== '重置会话') return '请在主人私聊中操作。';
  args = args.trim();
  if (action === '待审列表') return pending(config,args);
  if (action === '同意申请' || action === '拒绝申请') return decide(config,action,args);
  if (action === '成长管理') return growth(config,owner,args);
  if (args) return '此指令不接受额外参数。';
  if (action === '重置会话') {
    const {key} = await request(config,'session/reset',{key:sessionKey});
    if (key !== target && key !== 'qq:'+target) throw new Error('verify');
    return group ? '已重置本群会话。' : '已重置当前私聊会话。';
  }
  if (action === '全局静默' || action === '全局恢复') {
    const mode = action === '全局静默' ? 'silent' : 'active';
    const {roleMode} = await request(config,'role-mode',{mode});
    if (roleMode !== mode) throw new Error('verify');
    return mode === 'silent' ? '已开启全局静默，仅管理员可对话。' : '已关闭全局静默，原有群限制仍生效。';
  }
  if (action === '运行状态') {
    const r = await request(config,'status');
    if (!['active','silent'].includes(r.roleMode)) throw new Error('format');
    return 'OneBot '+ready(r.onebot?.connected)+'，模型服务'+ready(r.dshConnected)+'，全局静默'+(r.roleMode === 'silent' ? '开启' : '关闭')+'。';
  }
  if (action === '今日日程') {
    const {ok,today} = await request(config,'agy-schedule/status');
    if (!ok || !Array.isArray(today?.slots) || !today.slots.length) return '暂无今日日程。';
    const rows = today.slots.slice(0,24).map(({start,end,activity}) => {
      if (![start,end].every(s=>/^\d\d:\d\d$/.test(s)) || typeof activity !== 'string') throw new Error('format');
      return start+'-'+end+' '+activity.replace(/[\[\]\p{Cc}]/gu,' ').slice(0,48);
    });
    return '今日日程（北京时间）\n'+rows.join('\n')+(today.slots.length > rows.length ? '\n其余日程请查看控制台。' : '');
  }
  return '未识别的控制台指令。';
}
