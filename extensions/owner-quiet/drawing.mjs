import {numbers, request, valid} from './access.mjs';

const modes = {仅主人画图:'owner',禁止画图:'disabled',允许画图:'all'};
const labels = {owner:'仅主人',disabled:'禁止画图',all:'跟随控制台',members:'主人和授权成员'};
export const drawActions = [...Object.keys(modes),'画图白名单','画图授权','取消画图授权','画图限额'];
const route = 'ref-images/studio-config';

export async function drawing(ctx,group,data,action,args) {
  const match = group ? null : /^(\d+)(?:\s+(.+))?$/.exec(args);
  const id = group || match?.[1];
  const arg = group ? args : match?.[2] || '';
  if (!valid(id)) return '私聊请在指令后先填群号，例如 /画图白名单 123456。';
  if (numbers(data.deny,'groups').includes(id) || (!group &&
    (data.groupAccessMode ?? data.accessMode) !== 'blacklist' && !numbers(data.allow,'groups').includes(id))) {
    return '该群未放行，请检查控制台准入设置。';
  }
  const policies = (await request(ctx.config,route)).config?.imagegenGuard?.groupPolicies;
  if (!policies) return '请升级到支持分群画图权限的控制台，当前未更改设置。';
  const current = policies[id] || {mode:'all',members:[],dailyLimit:0};
  const next = {...current};
  if (action==='画图授权' || action==='取消画图授权') {
    const mentions = (ctx.mentions || []).filter(m=>!m.isSelf);
    const member = mentions.length===1 && (!arg || /^@\S+$/.test(arg)) ? String(mentions[0].userId)
      : mentions.length ? '' : arg.replace(/^@/,'');
    if (!valid(member) || member===String(data.ownerQQ)) return '请指定一位其他成员。';
    if (action==='画图授权') {
      next.mode='members';
      next.members=[...new Set([...current.members,member])];
    } else {
      next.members=current.members.filter(m=>m!==member);
    }
  } else if (action==='画图限额') {
    if (!/^(0|[1-9]\d{0,3})$/.test(arg) || Number(arg)>1000) return '请填 0 至 1000 的整数，0 取消群总额。';
    next.dailyLimit=Number(arg);
  } else {
    if (arg) return '请检查群号和指令参数。';
    if (action!=='画图白名单') next.mode=modes[action];
  }
  if (action!=='画图白名单') {
    const result = await request(ctx.config,route,{
      imagegenGuard:{groupPolicies:{[id]:next}},expectedGroupPolicy:policies[id] ?? null,
    });
    const saved = result.config?.imagegenGuard?.groupPolicies?.[id];
    if (!saved || saved.mode!==next.mode || saved.dailyLimit!==next.dailyLimit ||
        JSON.stringify(saved.members)!==JSON.stringify(next.members)) return '未确认保存结果，请查询画图白名单。';
  }
  const members = !group && next.members.length ? '，名单：'+next.members.join('、') : '';
  const limit = next.dailyLimit ? '每天全群 '+next.dailyLimit+' 张' : '未加群总额';
  return (group?'本群':'群 '+id)+'画图：'+labels[next.mode]+'，'+limit+'，已登记 '+next.members.length+' 人'+members+'。';
}
