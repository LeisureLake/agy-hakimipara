export const names = ['安静','出来','取消安静','只听我的','取消只听我的','无视','解除无视',
  '全体安静','全体恢复','群状态','主人菜单','白名单','黑名单','加白','加黑'];
const aliases = {查看白名单:'白名单',查看黑名单:'黑名单',加入白名单:'加白',加入黑名单:'加黑',
  查看群状态:'群状态',查看主人菜单:'主人菜单',群列表:'群状态',恢复正常:'出来'};
export const commands = [...names,...Object.keys(aliases)].map(n=>'/'+n);
const commandSet = new Set(commands);

export function parse(text, { allowNaturalLanguage = true } = {}) {
  const line = String(text ?? '').trim();
  if (!line || line.length > 200) return null;
  if (line.startsWith('/')) {
    const [name, ...args] = line.slice(1).split(/\s+/);
    if (commandSet.has('/' + name)) return [aliases[name] || name, args.join(' ')];
    return null;
  }
  if (!allowNaturalLanguage) return null;
  const s = line
    .replace(/^哈基米[，,！!\s]{0,8}/, '')
    .replace(/^(?:请\s*)?(?:(?:帮我|给我)\s*)?/, '')
    .replace(/[。！!？?]{1,8}$/, '')
    .replace(/(?:一下|吧|啦|哦)$/, '')
    .trim();
  if (!s) return null;
  if (names.includes(s)) return [s, ''];
  if (Object.hasOwn(aliases, s)) return [aliases[s], ''];
  let m = /^(?:(?:把|将)\s*)?((?:(?:私聊|群聊|群号|群)\s*)?(?:QQ号?\s*)?\d+)\s*(?:加入|加到|添加到|放进)(白|黑)名单$/i.exec(s);
  if (m) return ['加' + m[2], m[1].trim()];
  m = /^(加入白名单|加入黑名单|加白|加黑|无视|解除无视|取消无视)\s*((?:(?:私聊|QQ|群聊|群号|群)\s*)?\d+|@\S+)$/i.exec(s);
  if (m) return [m[1] === '取消无视' ? '解除无视' : (aliases[m[1]] || m[1]), m[2].trim()];
  m = /^(?:让\s*)?(?:(?:群聊?|群号)\s*(\d+)\s*|(?:本群|这个群)\s*)?(安静|取消安静|出来|恢复正常|只听我的|取消只听我的)(?:\s*(\d+\s*(?:分钟|小时|秒|天)))?$/.exec(s);
  if (m && (!m[3] || m[2] === '安静')) return [aliases[m[2]] || m[2], [m[1], m[3]].filter(Boolean).join(' ')];
  m = /^(?:看一下|查看一下|看看|查询|查看|显示|打开)\s*(?:我的)?(白名单|黑名单|群状态|主人菜单|群列表)(?:\s*第?(\d+)页?)?$/.exec(s);
  return m ? [aliases[m[1]] || m[1], m[2] || ''] : null;
}
