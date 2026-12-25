import {numbers, page, request, valid} from './access.mjs';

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

export async function sessionSetting(config, data, group, action, args) {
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

  const target = group ? null : /^(\d+)(?:\s+(.+))?$/.exec(args);
  const id = group || target?.[1];
  if (!valid(id)) return '请先指定群号，例如 /本群'+label+' 123456 2。';
  if (numbers(data.deny,'groups').includes(id) || (!group &&
      (data.groupAccessMode ?? data.accessMode) !== 'blacklist' && !numbers(data.allow,'groups').includes(id))) {
    return '该群未放行，请先检查控制台准入设置。';
  }
  const key = 'qq:group:'+id;
  const title = (group ? '本群' : '群 '+id+' ')+label;
  const value = group ? args : target[2] || '';
  const inherit = ['默认','恢复默认','跟随全局','恢复全局'].includes(value);
  let selected;
  if (!inherit) {
    const catalog = await request(config,route).catch(onTimeout);
    if (catalog === undefined) return readTimeout;
    if (!value) {
      const map = model ? catalog.sessionModelOverrides : catalog.overrides;
      const entry = map?.[key] ?? map?.['group:'+id];
      const current = model ? entry?.model : entry;
      const fallback = model ? catalog.model : catalog.current;
      return title+'：'+(current || '跟随全局（'+(fallback || '未设置')+'）');
    }
    const items = choices(catalog,model);
    if (/^\d+$/.test(value)) selected = items[Number(value)-1];
    else {
      const hits = items.filter(item=>item.id === value || item.name === value);
      if (hits.length > 1) return '名称有重复，请用列表编号选择。';
      selected = hits[0];
    }
    if (!selected) return '未找到该'+label+'，请私聊查看 /'+label+'列表。';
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
