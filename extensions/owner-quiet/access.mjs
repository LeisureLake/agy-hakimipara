export const valid = value => /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));

export async function access({ port = 3120, accessKey }, patch) {
  if (!accessKey || !Number.isInteger(Number(port)) || port < 1 || port > 65535) throw new Error('auth');
  const response = await fetch('http://127.0.0.1:' + Number(port) + '/api/whitelist', {
    method: patch ? 'POST' : 'GET',
    headers: {'x-console-token':accessKey, 'content-type':'application/json'},
    redirect:'error', signal:AbortSignal.timeout(950),
    body:patch ? JSON.stringify(patch) : undefined,
  });
  if (!response.ok) throw new Error('auth');
  const data = await response.json();
  if (patch && !data.ok) throw new Error('write');
  for (const list of [data.allow, data.deny]) {
    if (!Array.isArray(list?.private) || !Array.isArray(list.groups)) throw new Error('format');
  }
  return data;
}

export function numbers(list, field) {
  const pattern = field === 'groups' ? /^(?:qq:(?:group:)?)?(\d+)$/i : /^(?:qq:(?:private:)?)?(\d+)$/i;
  return [...new Set(list[field].map(item => pattern.exec(String(item))?.[1]).filter(Boolean))];
}

export function page(rows, index, title) {
  const size = 20;
  const total = Math.max(1,Math.ceil(rows.length / size));
  const n = Number(index || 1);
  if (!Number.isSafeInteger(n) || n < 1 || n > total) return '页码范围 1 至 ' + total;
  return title + '（' + n + '/' + total + '）\n' + (rows.slice((n-1)*size,n*size).join('\n') || '暂无记录');
}

export async function manage(data, config, action, args) {
  const white = action.includes('白');
  const key = white ? 'allow' : 'deny';
  const name = white ? '白名单' : '黑名单';
  const list = data[key];
  if (action === name) {
    return page([...numbers(list,'private').map(id=>'私聊 '+id),
      ...numbers(list,'groups').map(id=>'群聊 '+id)],args,'QQ '+name);
  }
  const match = /^(群聊|群号|群|私聊)?\s*(?:QQ号?)?\s*(\d+)$/i.exec(args);
  if (!match || !valid(match[2])) return '请指定一个目标，例如 /加白 群 123456 或 /加黑 私聊 123456。';
  const id = match[2];
  const group = match[1]?.startsWith('群');
  const field = group ? 'groups' : 'private';
  if (!white && !group && id === String(data.ownerQQ)) return '不能将主人自己加入黑名单。';
  if (numbers(list,field).includes(id)) return '已在'+name+'中。';
  if (white && numbers(data.deny,field).includes(id)) return '该号码已在黑名单内，请先在控制台移出黑名单。';
  // 仅提交本次变更的一列，保留其他渠道的原值和准入模式。
  const saved = await access(config,{[key]:{[field]:[...list[field],Number(id)]}});
  if (!numbers(saved[key],field).includes(id)) throw new Error('verify');
  const alsoWhite = !white && numbers(data.allow,field).includes(id);
  return (group?'群聊 ':'私聊 ')+id+' 已加入'+name+'。'+(alsoWhite?'黑名单优先，原白名单记录保留。':'');
}
