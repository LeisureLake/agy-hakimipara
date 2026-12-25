import {sessionActions} from './session.mjs';
import {drawActions} from './drawing.mjs';

export const names = [...sessionActions,...drawActions,'安静','出来','取消安静','只听我的','取消只听我的','无视','解除无视',
  '全体安静','全体恢复','群状态','主人菜单','白名单','黑名单','加白','加黑'];
const aliases = {本群角色卡:'本群角色',角色卡列表:'角色列表',查看白名单:'白名单',查看黑名单:'黑名单',加入白名单:'加白',加入黑名单:'加黑',
  查看群状态:'群状态',查看主人菜单:'主人菜单',群列表:'群状态',恢复正常:'出来'};
export const commands = [...names,...Object.keys(aliases)].map(n=>'/'+n);
const ordinalPattern = /^第(\d+|[一二两三四五六七八九十])个?$/;

function parseSession(sentence, brief) {
  const prefix = /^(?:把|让)?(?:本群|这个群|群\s*(\d+))\s*/.exec(sentence);
  if (!prefix) return null;
  const tail = sentence.slice(prefix[0].length);
  // 名称在句末时保留语气词。只有明确的指令、编号或恢复操作才接受紧邻标签的参数。
  const setting = /^(模型|角色卡?)(.*)$/.exec(tail);
  let label, value;
  if (setting) {
    label = setting[1];
    const rest = setting[2];
    const change = /^\s*(?:切换到|换成|设为|改成|使用|用)\s*(.+)$/.exec(rest);
    value = (change ? change[1] : rest).trim();
    if (!change && !/^\s/.test(rest)) {
      value = brief.slice(prefix[0].length + label.length);
      if (value && !ordinalPattern.test(value) && !/^(?:\d+|默认|恢复默认|跟随全局|恢复全局)$/.test(value)) return null;
    }
  } else {
    const choice = /^(?:使用|用|换成|切换到)\s*(.+?)\s*(模型|角色卡?)$/.exec(brief.slice(prefix[0].length));
    if (!choice) return null;
    label = choice[2];
    value = choice[1].trim();
  }
  if (/^(?:的是|是否|能否|[的是]?(?:谁|什么|哪|怎么|如何|为何|为什么))|(?:吗|么|呢)$/.test(value)) return null;
  const ordinal = ordinalPattern.exec(value);
  if (ordinal) value = /^\d+$/.test(ordinal[1]) ? ordinal[1] :
    String('一二三四五六七八九十'.indexOf(ordinal[1].replace('两','二'))+1);
  return ['本群'+label.replace('卡',''), [prefix[1],value].filter(Boolean).join(' ')];
}

export function parse(text, { allowNaturalLanguage = true } = {}) {
  const line = String(text ?? '').trim();
  if (!line || line.length > 200) return null;
  if (line.startsWith('/')) {
    const [name, ...args] = line.slice(1).split(/\s+/);
    if (!commands.includes('/'+name)) return null;
    const action = aliases[name] || name;
    return [action,action.startsWith('本群') ? line.slice(name.length+1).trim() : args.join(' ')];
  }
  if (!allowNaturalLanguage || /[？?]/.test(line)) return null;
  const sentence = line.replace(/^哈基米[，,！!\s]{0,8}/,'').replace(/^(?:请\s*)?(?:(?:帮我|给我)\s*)?/,'')
    .replace(/[。！!]{1,8}$/,'').trim();
  const s = sentence.replace(/(?:一下|吧|啦|哦)$/,'').trim();
  const draw = /^(仅主人画图|禁止画图|允许画图|(?:查看)?画图白名单|取消画图授权|画图授权|画图限额)(?:\s*(\d+(?:\s+\d+)?|@\S+))?$/u.exec(s);
  if (draw) return [draw[1].replace(/^查看/,''),draw[2] || ''];
  if (names.includes(s)) return [s,''];
  if (Object.hasOwn(aliases,s)) return [aliases[s],''];
  const list = /^(?:查看|看看|你有哪些)(模型|角色)(?:卡)?(?:列表)?$/.exec(s);
  if (list) return [list[1]+'列表',''];
  const setting = parseSession(sentence, s);
  if (setting) return setting;
  let m = /^(?:(?:把|将)\s*)?((?:(?:私聊|群聊|群号|群)\s*)?(?:QQ号?\s*)?\d+)\s*(?:加入|加到|添加到|放进)(白|黑)名单$/i.exec(s);
  if (m) return ['加'+m[2],m[1]];
  m = /^(加入白名单|加入黑名单|加白|加黑|无视|解除无视|取消无视)\s*((?:(?:私聊|QQ|群聊|群号|群)\s*)?\d+|@\S+)$/i.exec(s);
  if (m) return [m[1]==='取消无视'?'解除无视':aliases[m[1]] || m[1],m[2]];
  m = /^(?:让\s*)?(?:(?:群聊?|群号)\s*(\d+)\s*|(?:本群|这个群)\s*)?(安静|取消安静|出来|恢复正常|只听我的|取消只听我的)(?:\s*(\d+\s*(?:分钟|小时|秒|天)))?$/.exec(s);
  if (m && (!m[3] || m[2]==='安静')) return [aliases[m[2]] || m[2],[m[1],m[3]].filter(Boolean).join(' ')];
  m = /^(?:看一下|查看一下|看看|查询|查看|显示|打开)\s*(?:我的)?(白名单|黑名单|群状态|主人菜单|群列表)(?:\s*第?(\d+)页?)?$/.exec(s);
  return m ? [aliases[m[1]] || m[1],m[2] || ''] : null;
}
