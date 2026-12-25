import {access, manage, valid} from './access.mjs';
import {control, muted, ownerOnly, ignored} from './groups.mjs';
import {parse, commands, names} from './parse.mjs';

const menu = [
  '哈基米·主人特权',
  '本群指令可省略 /，私聊控制时在指令后先填群号。',
  '/安静 [30分钟]  /出来  /取消安静',
  '/只听我的  /取消只听我的  /群状态',
  '/无视 @成员  /解除无视 @成员',
  '仅私聊：/全体安静  /全体恢复',
  '/白名单  /黑名单  /加白 群 123456  /加黑 私聊 123456',
  '也可以说：请查看白名单、把群 123456 加入白名单。',
].join('\n');
const lists = new Set(['白名单','黑名单','加白','加黑']);
const session = /^(?:qq:)?(group|private):([1-9]\d{0,15})$/;
const denied = {block:true, handled:true, recordToHistory:false};
const answer = reply => ({...denied, reply});
const unavailable = '无法核验主人或确认操作结果，请检查插件设置中的本机端口和控制台授权，并核对当前状态。';

// 名单接口按列替换，串行化插件内的读改写，避免两条指令互相覆盖。
let queue = Promise.resolve();
async function execute(ctx, group, [action, args]) {
  const data = await access(ctx.config);
  if (String(data.ownerQQ) !== String(ctx.userId)) return denied;
  if (group && (lists.has(action) || action.startsWith('全体'))) return answer('请在主人私聊中操作。');
  if (action === '主人菜单') return answer(menu);
  if (lists.has(action)) return answer(await manage(data, ctx.config, action, args));
  return answer(control(ctx, group, data, action, args));
}

async function handle(ctx) {
  const key = session.exec(ctx.sessionKey);
  if (!key || (ctx.kind && key[1] !== ctx.kind)) return {};
  const group = key[1] === 'group' ? key[2] : '';
  const candidate = ctx.isOwner === true && valid(String(ctx.userId ?? '')) && (Boolean(group) || key[2] === String(ctx.userId));
  const rawInput = ctx.command ? String(ctx.rawText || ctx.command) : String(ctx.text || '');
  const parsed = parse(rawInput, { allowNaturalLanguage: candidate });
  if (parsed) {
    if (!candidate) return denied;
    queue = queue.then(() => execute(ctx, group, parsed)).catch(() => answer(unavailable));
    return queue;
  }
  if (group && muted(group)) return denied;
  if (group && ownerOnly(group)) {
    if (!candidate) return denied;
    try {
      return String((await access(ctx.config)).ownerQQ) === String(ctx.userId) ? {} : denied;
    } catch { return denied; }
  }
  if (group && ignored(group, String(ctx.userId ?? ''))) return denied;
  return {};
}

export default {
  id: 'owner-quiet',
  name: '哈基米·主人特权',
  version: '1.1.1',
  author: 'seele',
  menuGroup: '群管运维',
  settings: [
    {key:'port', label:'本机哈基米控制台端口', type:'number', min:1, max:65535, default:3120},
    {key:'accessKey', label:'本机控制台访问令牌（核验主账号及管理名单）', type:'password', secret:true, default:''},
  ],
  menuCommands: names.map(name => ({
    cmd: '/' + name,
    desc: name,
    ownerOnly: true,
    scope: lists.has(name) || name.startsWith('全体') ? 'private' : 'all',
  })),
  commands: Object.fromEntries(commands.map(cmd => [cmd, handle])),
  hooks: {
    onMessage: handle,
    onBeforeWake: ({sessionKey}) => {
      const m = session.exec(sessionKey);
      return m?.[1] === 'group' && muted(m[2]) ? {skip:true} : {};
    },
  },
};
