import {groupAllowed, page, request, valid} from './access.mjs';

export const sessionActions = ['本群模型','本群角色','模型列表','角色列表'];

function onTimeout(error) {
  if (error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
  return undefined;
}

function choices(data, model) {
  const items = model ? data.models : data.roles;
  if (!Array.isArray(items)) return [];
  return items.map(item => typeof item === 'string' ? {id:item,name:item} :
    {id:item?.id, name:item?.name || item?.id})
    .filter(item => typeof item.id === 'string' && item.id.trim() && typeof item.name === 'string');
}

function selectTarget(catalog,model,value,pinned) {
  const items=choices(catalog,model);
  if (pinned) {
    const match=items.find(item=>item.id===pinned.id && item.name===pinned.name);
    return match || '已确认的目标已变更或不存在，请重新选择。';
  }
  const matches=/^\d+$/.test(value) ? [items[Number(value)-1]]
    : items.filter(item=>item.id===value || item.name===value);
  if (matches.length>1) return '名称有重复，请用列表编号选择。';
  const label=model?'模型':'角色';
  return matches[0] || '未找到该'+label+'，请私聊查看 /'+label+'列表。';
}

export async function globalTarget(config,action,value) {
  const model=action==='全局模型';
  const catalog=await request(config,model?'engine/model':'roles');
  return selectTarget(catalog,model,value);
}

function currentSetting(catalog,model,key) {
  const map = model ? catalog.sessionModelOverrides : catalog.overrides;
  const entry = map?.[key] ?? map?.[key.slice(3)];
  const fallback = model ? catalog.model || '未设置' : catalog.current || '内置哈基米';
  if (model) {
    const target = Array.isArray(catalog.sessionTargets) && catalog.sessionTargets.find(item=>item?.key === key);
    if (target?.effectiveModel) return target.override ? target.effectiveModel : '跟随全局（'+target.effectiveModel+'）';
    if (entry?.model) return entry.model;
  } else if (entry && (!Array.isArray(catalog.roles) || choices(catalog,false).some(item=>item.id === entry))) {
    return entry;
  }
  return '跟随全局（'+fallback+'）';
}

async function restoreGroup(config,key,title) {
  // 控制台分开保存模型和角色，一个请求失败时仍需核对另一个结果。
  const [model,role] = await Promise.allSettled([
    request(config,'engine/session-model',{key,inherit:true}),
    request(config,'roles/session',{key,role:null}),
  ]);
  const modelOk = model.value?.key === key && model.value.inherit === true;
  const roleOk = role.value?.key === key && role.value.role === null;
  if (modelOk && roleOk) return title+'模型和角色已恢复跟随全局。';
  return title+'模型'+(modelOk?'已恢复':'未确认')+'，角色'+(roleOk?'已恢复':'未确认')+'。请查询未确认的设置。';
}

async function effortSetting(config,args) {
  const catalog = await request(config,'engine/model').catch(onTimeout);
  if (!catalog) return '读取思考强度超时，请稍后重试。';
  const options = Array.isArray(catalog.options) ? catalog.options.filter(x=>typeof x === 'string') : [];
  const available = options.length ? '可选 '+options.join(' / ')+'。' : '当前后端未提供可选强度。';
  if (!args) return '全局思考强度：'+(catalog.reasoningEffort || '未设置')+'。'+available;
  const aliases = {低:'low',中:'medium',高:'high',极高:'xhigh',最大:'max',关闭:'none'};
  const value = Object.hasOwn(aliases,args) ? aliases[args] : args.toLowerCase();
  if (!options.includes(value)) return '当前后端不支持该思考强度。'+available;
  if (catalog.reasoningEffort === value) return '全局思考强度已是 '+value+'。';
  const result = await request(config,'engine/model',{reasoningEffort:value}).catch(onTimeout);
  return result?.reasoningEffort === value ? '全局思考强度已设为 '+value+'。' : '未能确认保存结果，请查询 /思考强度。';
}

export async function sessionSetting(config, data, group, action, args = '', pinned) {
  const global = action.startsWith('全局');
  const current = action.startsWith('当前');
  const restore = action === '本群恢复默认';
  if (group && (global || action === '思考强度')) return '请在主人私聊中操作。';
  if (action === '思考强度') return effortSetting(config,args);
  if (current && args) return '/'+action+' 仅查询当前会话，请勿附加参数。';
  if (restore && group && args) return '请在目标群内直接发送 /本群恢复默认。';
  const model = action.includes('模型');
  const label = model ? '模型' : '角色';
  const route = model ? 'engine/model' : 'roles';
  const readTimeout = '读取'+label+'列表超时，请稍后重试。';
  if (action.endsWith('列表')) {
    if (group) return '请在主人私聊中查看列表。';
    const catalog = await request(config,route).catch(onTimeout);
    if (catalog === undefined) return readTimeout;
    const rows = choices(catalog,model);
    return page(rows.map((item,i)=> (i+1)+'. '+item.name),args,action);
  }

  const privatePeer = current && !group;
  const target = !global && !current && !group ? /^(\d+)(?:\s+(.+))?$/.exec(args) : null;
  const id = privatePeer ? String(data.ownerQQ) : group || target?.[1];
  if (privatePeer && !valid(id)) return '无法确认主人私聊账号。';
  if (restore && (!valid(id) || target?.[2])) return '请指定群号，例如 /本群恢复默认 123456。';
  if (!global && !valid(id)) return '请先指定群号，例如 /本群'+label+' 123456 2。';
  if (!global && !privatePeer && !groupAllowed(data,id,group)) {
    return '该群未放行，请先检查控制台准入设置。';
  }
  const key = (privatePeer ? 'qq:private:' : 'qq:group:')+id;
  const scope = global ? '全局' : privatePeer ? '主人私聊' : group ? '本群' : '群 '+id+' ';
  if (restore) return restoreGroup(config,key,scope);
  const title = scope+label;
  const value = target ? target[2] || '' : args;
  const inherit = !global && ['默认','恢复默认','跟随全局','恢复全局'].includes(value);
  let selected;
  if (!inherit) {
    const catalog = await request(config,route).catch(onTimeout);
    if (catalog === undefined) return readTimeout;
    if (!value) {
      const base = model ? catalog.model || '未设置' : catalog.current || '内置哈基米';
      return title+'：'+(global ? base : currentSetting(catalog,model,key));
    }
    selected=selectTarget(catalog,model,value,pinned);
    if (typeof selected==='string') return selected;
  }
  if (global) {
    const patch = model ? {model:selected.id} : {role:selected.id};
    const result = await request(config,model ? 'engine/model' : 'role',patch).catch(onTimeout);
    const expected = model && result?.backendMode === 'gemini-api' ? selected.id.replace(/^models\//i,'') : selected.id;
    if ((model ? result?.model : result?.role) !== expected) return '未能确认保存结果，请查询 /'+title+'。';
    return title+'已设为「'+selected.name+'」。';
  }
  const patch = model ? (inherit ? {key,inherit:true} : {key,model:selected.id})
    : {key,role:inherit ? null : selected.id};
  const result = await request(config, model ? 'engine/session-model' : 'roles/session',patch).catch(onTimeout);
  if (result === undefined) return '保存'+label+'设置超时，请先查询该群设置，再决定是否重试。';
  const confirmed = model ? (inherit ? result.inherit === true : result.model === selected.id && !result.inherit)
    : result.role === patch.role;
  if (result.key !== key || !confirmed) return '未能确认保存结果，请查询本群设置。';
  return title+(inherit ? '已恢复跟随全局。' : '已设为「'+selected.name+'」。');
}
