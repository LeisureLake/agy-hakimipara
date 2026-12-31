import {sessionActions} from './session.mjs';
import {drawActions} from './drawing.mjs';
import {videoActions} from './groups.mjs';

const slashOnly = ['确认执行','取消执行','智能控制'];
export const names = [...sessionActions,...drawActions,...videoActions,'安静','出来','取消安静','只听我的','取消只听我的','无视','解除无视',
  '全体安静','全体恢复','群状态','主人菜单','白名单','黑名单','加白','加黑',
  '运行状态','当前模型','当前角色','今日用量','今日花费','今日日程','重置会话','全局静默','全局恢复',
  '全局模型','全局角色','思考强度','本群恢复默认','待审列表','同意申请','拒绝申请','成长管理','功能介绍','同意邀群并加白',...slashOnly];
const aliases = {本群角色卡:'本群角色',角色卡列表:'角色列表',查看白名单:'白名单',查看黑名单:'黑名单',加入白名单:'加白',加入黑名单:'加黑',
  查看群状态:'群状态',查看主人菜单:'主人菜单',群列表:'群状态',恢复正常:'出来',
  关闭看视频:'禁止看视频',禁用看视频:'禁止看视频',开启看视频:'允许看视频',打开看视频:'允许看视频',恢复看视频:'允许看视频',开放看视频:'允许看视频',查看看视频状态:'看视频状态'};
export const commands = [...names,...Object.keys(aliases)].map(n=>'/'+n);

function numberOf(text) {
  if (/^\d+$/.test(text)) return text;
  const digits = '零一二三四五六七八九';
  const n = text.replace('两','二');
  if (/^[一二三四五六七八九]$/.test(n)) return String(digits.indexOf(n));
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(n);
  return tens ? String(10 * digits.indexOf(tens[1] || '一') + digits.indexOf(tens[2] || '零')) : null;
}

function ordinal(value) {
  const match = /^第(.+?)个?$/.exec(value);
  return match && numberOf(match[1]);
}

function duration(text) {
  if (/^半个?小时$/.test(text)) return '30分钟';
  const match = /^(\S+?)\s*(个?小时|分钟|秒|天)$/.exec(text);
  const n = match && numberOf(match[1]);
  return n ? n + match[2].replace('个','') : null;
}

function intensity(value) {
  return value === '最高' ? 'max' : ordinal(value) || value;
}

function parseSession(sentence, brief) {
  const prefix = /^(?:把|让|将)?(本群|这个群|群\s*(\d+)|全局|所有群|全部群)\s*(?:以后|今后)?/.exec(sentence);
  if (!prefix) return null;
  const global = ['全局','所有群','全部群'].includes(prefix[1]);
  const tail = sentence.slice(prefix[0].length);
  const short = brief.slice(prefix[0].length);
  if (!global && /^恢复默认(?:设置)?$/.test(short)) return ['本群恢复默认',prefix[2] || ''];
  // 名称在句末时保留语气词。只有明确的指令、编号或恢复操作才接受紧邻标签的参数。
  const setting = /^(模型|角色卡?)(.*)$/.exec(tail);
  let label, value;
  if (setting) {
    label = setting[1];
    const rest = setting[2];
    const change = /^\s*(?:切换到|切换成|换成|设为|设置为|改成|使用|用)\s*(.+)$/.exec(rest);
    value = (change ? change[1] : rest).trim();
    if (!change && !/^\s/.test(rest)) {
      value = short.slice(label.length);
      if (value && !ordinal(value) && !/^(?:\d+|默认|恢复默认|跟随全局|恢复全局)$/.test(value)) return null;
    }
  } else {
    const choice = /^(?:默认)?(?:使用|用|换成|切换到|切换成)\s*(.+?)\s*(模型|角色卡?)$/.exec(short);
    if (!choice) return null;
    label = choice[2];
    value = choice[1].trim();
  }
  if (/^(?:的是|是否|能否|[的是]?(?:谁|什么|哪|怎么|如何|为何|为什么))|(?:吗|么|呢)$/.test(value)) return null;
  return [(global?'全局':'本群')+label.replace('卡',''), [prefix[2],ordinal(value) || value].filter(Boolean).join(' ')];
}

// 只有下列只读句式可带问号，避免把提问当成写操作。
function query(text) {
  if (/^你(?:能做(?:到)?什么|会什么|有哪些功能|能干什么)$/.test(text)) return '功能介绍';
  const s = text.replace(/^(?:看一下|查一下|看看|查询|查看|显示)\s*/,'').replace(/\s+/g,'');
  if (/^你?(?:现在|当前)?的?(?:运行状态|状态(?:怎么样|如何))$/.test(s)) return '运行状态';
  if (/^你?(?:现在|当前)(?:用|使用)?的?是?(?:什么|哪个|哪一个)?模型$/.test(s)) return '当前模型';
  if (/^你?(?:现在|当前)(?:用|使用)?的?是?(?:什么|哪个|哪一个)?角色卡?$/.test(s)) return '当前角色';
  const daily=/^你?(?:今天|今日)你?(?:一共|总共|总计)?(.+?)[呢呀啊]?$/.exec(s);
  if (daily) {
    const detail=daily[1];
    const usage=/^(?:的?(?:tokens?)?用量|(?:用|消耗)了?多少个?tokens?|的?tokens?(?:用量|消耗)(?:是?多少)?)$/i;
    const cost=/^(?:的?(?:tokens?)?(?:花费|费用|开销|账单)(?:是?多少(?:钱)?)?|(?:tokens?)?(?:花费?|用|消耗)了?多少钱)$/i;
    if (usage.test(detail)) return '今日用量';
    if (cost.test(detail)) return '今日花费';
    const parts=detail.split(/(?:[，,、]|以及|和)/);
    if (parts.length===2 && ((usage.test(parts[0]) && cost.test(parts[1])) ||
        (cost.test(parts[0]) && usage.test(parts[1])))) return '今日花费';
  }
  if (/^你?(?:今天|今日)(?:的|有什么)?(?:日程|安排)$/.test(s)) return '今日日程';
  if (/^(?:待审列表|(?:有没有)?(?:新的|待处理的)?(?:好友|加群|入群)申请)$/.test(s)) return '待审列表';
}

function management(sentence, s) {
  if (/^(?:重置|重新开始)(?:我们)?(?:的|这段|当前)?(?:会话|对话)$/.test(s)) return ['重置会话',''];
  if (/^(?:打开|开启)全局静默$/.test(s)) return ['全局静默',''];
  if (/^(?:关闭|取消|解除)全局静默$/.test(s)) return ['全局恢复',''];
  if (/^(?:所有|全部)群恢复(?:正常)?$/.test(s)) return ['全体恢复',''];
  if (/^你?先?只听我(?:一个人)?的$/.test(s)) return ['只听我的',''];
  if (/^(?:本群|这个群)?只允许(?:我|主人)画图$/.test(s)) return ['仅主人画图',''];
  const videoPrefix = /^(?:(?:把|让|将)?(?:群聊?|群号)\s*(\d+)|(?:本群|这个群))\s*/.exec(s);
  const videoGid = videoPrefix?.[1] || '';
  const videoRest = videoPrefix ? s.slice(videoPrefix[0].length) : s;
  if (/^(?:只(?:允许|准|许)(?:我|主人)|仅(?:我|主人))看视频$/.test(videoRest)) return ['仅主人看视频',videoGid];
  if (/^(?:全员)?(?:禁止|关闭|禁用|停止)看视频(?:功能|权限)?$/.test(videoRest)) return ['禁止看视频',videoGid];
  if (/^(?:允许|开启|打开|恢复|开放)看视频(?:功能|权限)?$/.test(videoRest)) return ['允许看视频',videoGid];
  if (/^(?:查看|看看|查询)?看视频(?:状态|权限|设置)$/.test(videoRest)) return ['看视频状态',videoGid];
  const grant = /^(?:以后)?允许\s*(他|她|@\S+|\d+)\s*画图$/.exec(s);
  if (grant) return ['画图授权',/^[他她]$/.test(grant[1]) ? '' : grant[1]];
  const ban = /^(?:把|将)(?:这个)?QQ号?\s*(\d*)\s*拉黑$/i.exec(s);
  if (ban) return ['加黑',ban[1]];
  const add = /^同意(?:邀请|群邀请|邀群)\s*(J\d+)\s*并(?:加白|加入白名单)$/i.exec(s);
  if (add) return ['同意邀群并加白',add[1].toUpperCase()];
  const review = /^(同意|拒绝)(?:(?:好友|加群|入群)?申请|群邀请|邀请|邀群)?(?:\s*(J\d+))?$/i.exec(s);
  if (review) return [review[1]+'申请',(review[2]||'').toUpperCase()];
  const strength = /^(?:把|将)?思考强度(?:\s*(?:调到|设为|改成|调整为|调成)\s*|\s+)(\S+)$/.exec(s);
  if (strength) return ['思考强度',intensity(strength[1])];
  const growth = /^成长管理\s+(.+)$/.exec(sentence);
  if (growth) return ['成长管理',growth[1]];
}

function slash(line) {
  const [name, ...args] = line.slice(1).split(/\s+/);
  if (!commands.includes('/'+name)) return null;
  const action = aliases[name] || name;
  const value = line.slice(name.length+1).trim();
  if (action==='思考强度') return [action,intensity(value)];
  if (action==='安静') {
    const match = /^(?:(\d+)\s+)?(.+)$/.exec(value);
    const time = match && duration(match[2]);
    if (time) return [action,[match[1],time].filter(Boolean).join(' ')];
  }
  if (/^(?:本群|全局|成长管理|智能控制)/.test(action)) return [action,value];
  return [action,args.join(' ')];
}

export function parse(text, { allowNaturalLanguage = true } = {}) {
  const line = String(text ?? '').trim();
  if (!line || line.length > 200) return null;
  if (line.startsWith('/')) return slash(line);
  if (!allowNaturalLanguage) return null;
  const sentence = line.replace(/^哈基米[，,！!\s]{0,8}/,'').replace(/^(?:请\s*)?(?:(?:帮我|给我)\s*)?/,'')
    .replace(/[。！!？?]{1,8}$/,'').trim();
  const s = sentence.replace(/(?:一下|吧|啦|哦)$/,'').trim();
  const read = query(s);
  if (read) return [read,''];
  if (/[？?]/.test(line) || /(?:吗|呢)$|还是|什么|怎么|能否|是否/.test(s)) return null;
  // 只接受整句明确要求安静的否定式，其他否定表达不进入管理操作。
  if (/^(?:所有|全部)群(?:暂时)?(?:不要说话|安静)$/.test(s)) return ['全体安静',''];
  const quiet = /^(?:(?:这个群|本群)(?:最近)?太吵了[，,]\s*)?你?先?别搭理他们了[，,]\s*(.+?)以?后再出来$/.exec(s);
  if (quiet) {
    const time = duration(quiet[1]);
    return time ? ['安静',time] : null;
  }
  const noVideo = /^(?:(?:本群|这个群|(?:群聊?|群号)\s*(\d+))\s*)?(?:不要|别|不许|不能)(?:在(?:本群|这个群))?看视频了?$/.exec(s);
  if (noVideo) return ['禁止看视频',noVideo[1] || ''];
  if (/不要|别|不用|不想|不能|不许/.test(s)) return null;
  const operation = management(sentence,s);
  if (operation) return operation;
  const videoCmd = /^(仅主人看视频|禁止看视频|允许看视频|关闭看视频|禁用看视频|开启看视频|打开看视频|恢复看视频|开放看视频|(?:查看)?看视频状态)(?:\s*(\d+))?$/.exec(s);
  if (videoCmd) {
    const act = videoCmd[1].replace(/^查看/,'');
    return [aliases[act] || act, videoCmd[2] || ''];
  }
  const draw = /^(仅主人画图|禁止画图|允许画图|(?:查看)?画图白名单|取消画图授权|画图授权|画图限额)(?:\s*(\d+(?:\s+\d+)?|@\S+))?$/u.exec(s);
  if (draw) return [draw[1].replace(/^查看/,''),draw[2] || ''];
  if (names.includes(s) && !slashOnly.includes(s)) return [s,''];
  if (Object.hasOwn(aliases,s)) return [aliases[s],''];
  const list = /^(?:查看|看看|你有哪些)(模型|角色)(?:卡)?(?:列表)?$/.exec(s);
  if (list) return [list[1]+'列表',''];
  const setting = parseSession(sentence, s);
  if (setting) return setting;
  let m = /^(?:(?:把|将)\s*)?((?:(?:私聊|群聊|群号|群)\s*)?(?:QQ号?\s*)?\d+)\s*(?:加入|加到|添加到|放进)(白|黑)名单$/i.exec(s);
  if (m) return ['加'+m[2],m[1]];
  m = /^(加入白名单|加入黑名单|加白|加黑|无视|解除无视|取消无视)\s*((?:(?:私聊|QQ|群聊|群号|群)\s*)?\d+|@\S+)$/i.exec(s);
  if (m) return [m[1]==='取消无视'?'解除无视':aliases[m[1]] || m[1],m[2]];
  m = /^(?:让\s*)?(?:(?:群聊?|群号)\s*(\d+)\s*|(?:本群|这个群)\s*)?(安静|取消安静|出来|恢复正常|只听我的|取消只听我的)(.*)$/.exec(s);
  if (m) {
    const time = m[3] && duration(m[3].trim());
    if (m[3] && (m[2]!=='安静' || !time)) return null;
    return [aliases[m[2]] || m[2],[m[1],time].filter(Boolean).join(' ')];
  }
  m = /^(?:看一下|查看一下|看看|查询|查看|显示|打开)\s*(?:我的)?(白名单|黑名单|群状态|主人菜单|群列表)(?:\s*第?(\d+)页?)?$/.exec(s);
  return m ? [aliases[m[1]] || m[1],m[2] || ''] : null;
}
