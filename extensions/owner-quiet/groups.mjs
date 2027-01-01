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
const videoFlag = id => file('video-'+hash(id));
export const videoActions = ['仅主人看视频','禁止看视频','允许看视频','看视频状态'];
const videoLabels = {owner:'仅主人',deny:'禁止',all:'允许'};
const VIDEO_FILE_RE = /\[文件[^\]]*\.(?:mp4|mov|mkv|webm|avi|flv|m4v|wmv|ts|3gp|mpeg|mpg|rmvb)\s*\]/i;
const VIDEO_SEG_RE = /\[(?:短)?视频(?:[:：\s\]])|\[视频分享(?:卡片)?\]/i;
const VIDEO_CARD_RE = /\[分享卡片[^\]]*(?:哔哩哔哩|bilibili|b23\.tv|抖音|douyin|快手|kuaishou|小红书|xiaohongshu|视频号|西瓜视频|腾讯视频|爱奇艺|优酷|youtube|youtu\.be)[^\]]*\]/i;
const VIDEO_URL_RE = /https?:\/\/(?:[\w-]+\.)?(?:bilibili\.com\/video|b23\.tv|v\.douyin\.com|douyin\.com\/video|iesdouyin\.com|xhslink\.com|xiaohongshu\.com\/(?:explore|discovery\/item)|weibo\.com\/tv|video\.weibo\.com|youtu\.be|youtube\.com\/(?:watch|shorts))\b|\bBV[0-9A-Za-z]{10}\b/i;
const VIDEO_WATCH_RE = /(?:看|瞅|瞧|解析|分析|总结|省流|提炼|概括|提取|扒|转出|下载)(?:一下|下|看|个|这|那|上面)?(?:这个|这条|上面|那条)?(?:小|短)?视频|看片|视频(?:里|中|讲了|说了|演了|内容|总结|省流|啥|什么)|帮我看下?(?:这个|这条|上面|那条)?(?:视频|bv|b站)/i;
export function videoMode(id) {
  const target = videoFlag(id);
  if (!fs.existsSync(target)) return 'all';
  const v = fs.readFileSync(target,'utf8').trim();
  return v === 'owner' || v === 'deny' ? v : 'all';
}
export function isVideoMessage(ctx) {
  const raw = String(ctx?.rawText || '');
  const text = String(ctx?.text || '');
  const combined = raw && raw !== text ? `${raw}\n${text}` : (raw || text);
  if (!combined) return false;
  return VIDEO_SEG_RE.test(combined) || VIDEO_FILE_RE.test(combined) ||
    VIDEO_CARD_RE.test(combined) || VIDEO_URL_RE.test(combined) || VIDEO_WATCH_RE.test(text || combined);
}
export function videoPrompt(id) {
  const mode = videoMode(id);
  if (mode === 'all') return '';
  if (mode === 'deny') {
    return '【本群禁止看视频】主人已关闭本群看视频权限：严禁调用 qq_get_message_video、bili_read_video、qq_extract_and_send_video，也严禁使用 read_file 读取任何视频/mp4 文件；若有人让你看视频、解析或总结视频/B站卡片，一律自然婉拒，绝不调用任何视频工具。';
  }
  return '【本群仅主人可看视频】本群默认仅允许主人要求你看视频：对于非主人群友发送的视频、视频文件、B站卡片或看视频/总结视频请求，严禁调用 qq_get_message_video、bili_read_video、qq_extract_and_send_video，也严禁使用 read_file 读取任何视频/mp4 文件，遇到此类请求请直接婉拒或忽略；仅当发言人明确是主人时才允许调用看视频工具。';
}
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
  const base = [fs.existsSync(all) && '全体安静',paused(id) && '安静',ownerOnly(id) && '只听主人'].filter(Boolean).join('、') || '正常';
  return base+' · 看视频:'+videoLabels[videoMode(id)];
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
  if (action === '看视频状态') {
    if (group) {
      if (args) return '请检查指令参数。';
      return '本群看视频：'+videoLabels[videoMode(group)]+'（默认允许，可发 /仅主人看视频 或 /禁止看视频 限制）。';
    }
    if (!args || /^\d+$/.test(args) && args.length <= 2) {
      const ids = numbers(data.allow,'groups');
      return page(ids.map(id=>id+' · 看视频:'+videoLabels[videoMode(id)]),args,'白名单群看视频状态');
    }
    if (!valid(args)) return '请填写正确的群号或页码。';
    if (!groupAllowed(data,args,group)) return '该群未放行，请检查控制台准入设置。';
    return '群 '+args+' 看视频：'+videoLabels[videoMode(args)]+'。';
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
  if (action==='仅主人看视频' || action==='禁止看视频' || action==='允许看视频') {
    if (action==='允许看视频') setFlag(videoFlag(id),false);
    else setFlag(videoFlag(id),true,action==='仅主人看视频' ? 'owner' : 'deny');
    return label+'看视频已设为：'+videoLabels[videoMode(id)]+'。';
  }
  if (action==='出来'||action==='取消安静') {
    setFlag(quiet(id),false);
    return label+'已恢复单群设置，当前'+status(id)+'。';
  }
}
