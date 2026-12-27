// 模型仅返回候选动作，不接触宿主管理接口和聊天历史。
const empty = new Set(['当前模型','当前角色','群状态','运行状态','今日用量','今日日程','出来',
  '只听我的','取消只听我的','仅主人画图','禁止画图','允许画图','画图白名单',
  '仅主人看视频','禁止看视频','允许看视频','看视频状态']);
const prompt = '你是中文指令分类器。只返回 JSON 对象 {"action":"动作","args":""}。'
  +'无参数动作有 '+[...empty].join('、')+'。安静的参数为空或正整数和秒、分钟、小时、天，如2小时。'
  +'不得添加群号或人名。否定、闲聊、歧义、多项操作或无法识别返回 null。';

export async function recognize(config,text) {
  if (config.aiEnabled!==true || !config.aiModel?.trim() || !config.aiUrl) throw new Error('disabled');
  const url=new URL(config.aiUrl);
  const local=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if ((url.protocol!=='https:' && !(local && url.protocol==='http:')) ||
      url.username || url.password || url.search || url.hash) throw new Error('address');
  const timeout=Math.min(2400,(config.deadline??Infinity)-Date.now());
  if (timeout<=0) throw new Error('timeout');
  const headers={'content-type':'application/json'};
  if (config.aiKey) headers.authorization='Bearer '+config.aiKey;
  const response=await fetch(url,{
    method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(timeout),
    body:JSON.stringify({model:config.aiModel,messages:[
      {role:'system',content:prompt},{role:'user',content:text},
    ],max_tokens:80,stream:false}),
  });
  if (!response.ok) throw new Error('api');
  const result=JSON.parse((await response.json()).choices[0].message.content);
  if (!result || typeof result!=='object' || Object.keys(result).length!==2) return null;
  const {action,args}=result;
  if (empty.has(action) && args==='') return [action,args];
  if (action==='安静' && typeof args==='string' && (!args || /^[1-9]\d{0,5}(秒|分钟|小时|天)$/.test(args))) {
    return [action,args];
  }
  return null;
}
