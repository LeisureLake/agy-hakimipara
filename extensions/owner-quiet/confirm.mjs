import {randomInt} from 'node:crypto';

const pending = new Map();
const lifetime = 60_000;

export function propose(key,task,now=Date.now()) {
  for (const [id,entry] of pending) if (entry.until<=now) pending.delete(id);
  let code;
  do { code=String(randomInt(100000,1000000)); } while (pending.get(key)?.code===code);
  pending.set(key,{code,task,until:now+lifetime});
  return code;
}

export function consume(key,code,now=Date.now()) {
  const entry=pending.get(key);
  if (!entry) return null;
  if (code===null || now>=entry.until || code===entry.code) pending.delete(key);
  return now<entry.until && code===entry.code ? entry.task : null;
}

export function needsConfirmation(action,args) {
  if (['重置会话','本群恢复默认','同意申请','拒绝申请','全局静默','全局恢复'].includes(action)) return true;
  if (action==='成长管理') return !!args && args!=='状态';
  return !!args && ['全局模型','全局角色','思考强度'].includes(action);
}

export function preview(action,args) {
  if (action==='重置会话') return '重置当前会话，将结束当前上下文和待处理的回复';
  if (action==='本群恢复默认') return (args?'群 '+args:'本群')+'的模型和角色将恢复跟随全局';
  if (action==='成长管理' && args==='联动') return '允许哈基米之心读取兴趣、习惯、日期和心情摘要';
  if (action==='全局静默') return '全局静默，仅管理员可对话';
  if (action==='全局恢复') return '关闭全局静默，恢复正常接话';
  return [action,args].filter(Boolean).join(' ');
}
