import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {groupAllowed, numbers, page, valid} from './access.mjs';

const here = import.meta.dirname;
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here,'../..') : here;
// 市场更新会替换扩展目录，沙箱用户目录在升级后仍可用。
const cache = path.join(homedir(),'.owner-quiet');
const legacy = path.join(root,'.hakimi-cache');
const imported = path.join(cache,'migrated-v1');
if (!fs.existsSync(imported)) {
  fs.mkdirSync(cache,{recursive:true,mode:0o700});
  if (fs.lstatSync(legacy,{throwIfNoEntry:false})?.isDirectory()) {
    for (const name of fs.readdirSync(legacy)) {
      if (!/^(?:all-quiet|(?:quiet|only|ignore)-[a-f0-9]{64})$/.test(name)) continue;
      const old = path.join(legacy,name);
      const info = fs.lstatSync(old);
      if (!info.isFile() || info.size > 16) continue;
      const value = fs.readFileSync(old,'utf8');
      if (/^\d*$/.test(value) && !fs.existsSync(path.join(cache,name))) {
        fs.writeFileSync(path.join(cache,name),value,{flag:'wx',mode:0o600});
      }
    }
  }
  fs.writeFileSync(imported,'',{mode:0o600});
}
const hash = id => createHash('sha256').update(id).digest('hex');
const file = name => path.join(cache,name);
const all = file('all-quiet');
const quiet = id => file('quiet-'+hash(id));
const only = id => file('only-'+hash(id));
const ignore = (id,uid) => file('ignore-'+hash(id+':'+uid));
function setFlag(target,on,value='') {
  if (!on) return fs.rmSync(target,{force:true});
  fs.mkdirSync(cache,{recursive:true});
  fs.writeFileSync(target+'.tmp',value,{mode:0o600});
  fs.renameSync(target+'.tmp',target);
}
function paused(id) {
  const target = quiet(id);
  if (!fs.existsSync(target)) return false;
  // 旧版的空文件表示永久安静。
  const until = fs.readFileSync(target,'utf8');
  if (!until || Date.now() < Number(until)) return true;
  setFlag(target,false);
  return false;
}
export const muted = id => fs.existsSync(all) || paused(id);
export const ownerOnly = id => fs.existsSync(only(id));
export const ignored = (id,userId) => fs.existsSync(ignore(id,userId));
function status(id) {
  return [fs.existsSync(all) && '全体安静',paused(id) && '安静',ownerOnly(id) && '只听主人'].filter(Boolean).join('、') || '正常';
}
const units = {秒:1000,分钟:60000,小时:3600000,天:86400000};

export function control(ctx,group,data,action,args) {
  if (action === '全体安静' || action === '全体恢复') {
    if (args) return '请单独发送指令。';
    setFlag(all,action==='全体安静');
    return action === '全体安静' ? '所有群已安静。' : '已恢复各群原有设置。';
  }
  if (action === '群状态') {
    if (group) return '本群'+status(group);
    const ids = numbers(data.allow,'groups');
    return page(ids.map(id=>id+' · '+status(id)),args,'白名单群状态');
  }
  const target = group ? null : /^(\d+)(?:\s+(.+))?$/.exec(args);
  const id = group || target?.[1];
  if (!valid(id)) return '私聊时请先填群号，例如 /安静 123456 30分钟。';
  if (!groupAllowed(data,id,group)) return '该群未放行，请检查控制台准入设置。';
  const arg = group ? args : target[2] || '';
  const label = group ? '本群' : '群 '+id;
  if (action==='无视' || action==='解除无视') {
    const mentions = (ctx.mentions || []).filter(m=>!m.isSelf);
    const who = mentions.length === 1 && (!arg || /^@\S+$/.test(arg)) ? String(mentions[0].userId)
      : mentions.length ? '' : arg.replace(/^@/,'');
    if (!valid(who) || who===String(data.ownerQQ)) return '请指定一位其他成员。';
    setFlag(ignore(id,who),action==='无视');
    return label+'已'+action+'指定成员。';
  }
  if (action==='安静') {
    const duration = /^(\d+)\s*(秒|分钟|小时|天)$/.exec(arg);
    const end = duration && Date.now()+Number(duration[1])*units[duration[2]];
    if (arg && (!duration || !valid(duration[1]) || !Number.isSafeInteger(end))) return '时间示例：/安静 30分钟';
    setFlag(quiet(id),true,end?String(end):'');
    return label+'已安静'+arg+'，发 /出来 恢复。';
  }
  if (arg) return '请检查指令参数。';
  if (action==='只听我的' || action==='取消只听我的') {
    setFlag(only(id),action==='只听我的');
    return label+'已'+action+'。';
  }
  if (action==='出来'||action==='取消安静') {
    setFlag(quiet(id),false);
    return label+'已恢复单群设置，当前'+status(id)+'。';
  }
}
