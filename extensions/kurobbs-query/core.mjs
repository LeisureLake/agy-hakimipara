// 库街区查询（LLM 型技能 / skills/）
//
// ── 类型判定：为什么这是「技能」而不是「插件」─────────────────────────────
//   用户要的是「我问 → 机器人去查」。什么算"在问练度"只有模型判断得准：
//   「我练度怎么样」「看看我角色」「这号养得如何」「查一下鸣潮」都能表达同一个意思，
//   写死关键词必然漏一半。所以这里 registerTool，工具进模型的 function 列表，
//   由模型决定什么时候调。
//   （对照：如果需求是"群里出现库街区链接就自动展开"，那才是条件确定型 → plugins/。）
//
// ── 分层 ──────────────────────────────────────────────────────────────────
//   lib/kurobbs.js  接口路径 / 两套请求头 / b-at / 响应解密 / 字段容错
//   lib/card.js     排版与画图（只认归一化后的数据）
//   lib/render.js   TrueType + PNG 渲染引擎（零依赖、不联网）
//   lib/store.js    图片落盘与清理
//   本文件负责：读配置 → 挑账号 → 调接口 → 归一化 → 出图 → 发送 → 回执
//
// ── 库街区的三处真实坑（都是靠前端的 axios 拦截器核对出来的）───────────────
//   ① 全部接口是 form-urlencoded，不是 JSON body
//   ② /aki/roleBox/akiBox/* 的响应 data 是「字符串 JSON」，甚至可能是 AES 密文
//   ③ 练度查询要两个 id：roleId = 账号的，id = 角色的；b-at 过期返回 10903
//
// ── 必须守住的约定（从项目源码核出来的，别凭直觉改）──────────────────────
//   · 联网要用 api.fetch（清单 permissions 里声明 web_fetch 才是真 fetch）
//   · 配置一律执行时用 cfg() 现读，setup 时快照会导致"改了设置不生效"
//   · available() 必须是同步函数（可用性判定走同步链）
//   · 图片走 ctx.sender.sendImage（自带限频/去重/留档），不要直接碰 onebot
//   · 工具失败要返回 isError: true 并把真实原因给模型，别让它以为已经查好了

import {
  callApi, ensureBAt, fetchIp, pick, redact, callLog, isTokenError,
  clearBAtCache, parseDataField, ENDPOINTS,
  randomDevCode, randomDistinctId, requestSmsCode, loginWithSmsCode,
  listAllGameRoles, signGameRole, signCommunity
} from './lib/kurobbs.js';
import {
  renderReport, renderRoleListCard, renderNoticeCard, renderInfoCard, renderSignCard,
  setCustomFontPath, resolveSystemFont
} from './lib/card.js';
import { saveImage } from './lib/store.js';
import {
  bindUser, unbindUser, getUser, listUsers, updateUserMeta, maskToken, resolveMemberId, looksLikeToken,
  cryptoKind, stateFile
} from './lib/bindings.js';

const BUILD_TAG = 'kurobbs-query v1.6.0-hakimipara';
const PENDING_SMS_TTL_MS = 10 * 60 * 1000;
const ACCOUNTS_CACHE_TTL_MS = 10 * 60 * 1000;
const pendingSmsLogins = new Map(); // qq -> { mobile, devCode, distinctId, at }
const accountsCache = new Map();    // tokenFp:gameId -> { accounts, at }
let autoSignRunning = false;

let cfg = () => ({});
let log = () => {};
let warn = () => {};
let apiFetch = null;
// 注入的 api 本体要留着：api.capability 之类的软依赖入口靠它
let api = null;

const GAME_ID = 3;              // 3 = 鸣潮，2 = 战双
const MAX_ROSTER_FETCH = 200;   // 防御：接口异常返回超大数组时不要拖死渲染

// ══════════════════════════════════════════════════════════════════════════
// 「本轮是谁在说话」——库街区是**按人**查的，所以必须知道调用者是谁
// ══════════════════════════════════════════════════════════════════════════
//
// ⚠️ 工具拿到的 ctx 里**没有**"本轮发言人"，只有 chatKey/kind/chatId/onebot/
//    sender/session…。能拿到发言人的两个地方：
//      ① 提示词文本里（模型看得见，代码拿不到）
//      ② ctx.session.trigger[]（代码能拿到，项目里 affinity 技能用的就是它）
//    所以这里统一用 ②，并在拿不到时回退到"私聊对端"，最后才回退到模型
//    从聊天记录里带回来的 caller_id —— 与 group-admin 技能同一套兜底思路。

/** 本轮最后一位非机器人发言者（私聊就是对方） */
function lastSpeakerId(ctx) {
  try {
    const entries = Array.isArray(ctx?.session?.trigger) ? ctx.session.trigger : [];
    const self = String(ctx?.selfId || '');
    for (let i = entries.length - 1; i >= 0; i--) {
      const m = entries[i];
      const id = String(m?.senderId ?? m?.userId ?? '').trim();
      if (id && id !== self) return id;
    }
  } catch { /* 拿不到就算了 */ }
  return '';
}

/** 当前会话的对端 QQ（私聊才有） */
function privatePeerId(ctx) {
  const ck = String(ctx?.chatKey || ctx?.sessionKey || '');
  const m = /^(?:qq:)?private:(\d{5,15})$/i.exec(ck);
  return m ? m[1] : '';
}

/**
 * 「谁在问」：指令直达的 ctx.senderId / ctx.userId > 本轮发言人 > 私聊对端 > 模型带回来的 caller_id。
 */
function callerId(ctx, args) {
  const explicit = qqOf(args?.caller_id);
  return qqOf(ctx?.senderId ?? ctx?.userId) || lastSpeakerId(ctx) || privatePeerId(ctx) || explicit;
}

function qqOf(v) {
  const s = String(v ?? '').trim();
  return /^\d{5,15}$/.test(s) ? s : '';
}

/** 从参数里提取 CQ:at 或纯 QQ 号（例如 `[CQ:at,qq=123456]` → `'123456'`） */
function extractQqFromArg(v) {
  const s = String(v ?? '').trim();
  const cq = /^\[CQ:at,[^\]]*?qq=(\d{5,15})[^\]]*\]$/i.exec(s);
  if (cq) return cq[1];
  return qqOf(s);
}

/** 解析 `/鸣潮查 <目标> [角色名]` 或 `/鸣潮 [CQ:at,qq=...] [角色名]` */
function splitFirstTargetArg(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { target: '', rest: '' };
  const cq = /^(\[CQ:at,[^\]]*?qq=(\d{5,15})[^\]]*\])\s*(.*)$/i.exec(s);
  if (cq) return { target: cq[2], rest: cq[3].trim(), isExplicitQq: true };
  const m = /^(\S+)\s*(.*)$/.exec(s);
  if (!m) return { target: '', rest: '' };
  const first = m[1].replace(/^@/, '').trim();
  return { target: first, rest: m[2].trim(), isExplicitQq: /^\d{5,15}$/.test(first) };
}

function maskMobile(mobile) {
  const s = String(mobile || '').trim();
  if (/^\d{11}$/.test(s)) return `${s.slice(0, 3)}****${s.slice(-4)}`;
  return s ? `${s.slice(0, 2)}****` : '****';
}

function getPendingSms(qq) {
  const item = pendingSmsLogins.get(String(qq || ''));
  if (!item) return null;
  if (Date.now() - item.at > PENDING_SMS_TTL_MS) {
    pendingSmsLogins.delete(String(qq || ''));
    return null;
  }
  return item;
}

/**
 * 清理刚收到的敏感登录消息（手机号/验证码/token）：
 *   1) 把本地聊天存档里的原文替换成占位符，避免后续模型上下文看到手机号/验证码；
 *   2) 群聊场景下，若机器人有管理员权限则尝试立即撤回原消息，撤回不了则静默降级为提醒用户自撤。
 */
async function scrubAndMaybeRecallLoginMsg(ctx, caller, rawText, placeholder = '/库街区登录 [已隐藏]', { autoRecall = true } = {}) {
  let recalled = false;
  try {
    if (autoRecall && String(ctx?.kind) === 'group' && ctx?.messageId != null && typeof ctx?.onebot?.call === 'function') {
      try {
        await ctx.onebot.call('delete_msg', { message_id: Number(ctx.messageId) });
        recalled = true;
      } catch {
        recalled = false;
      }
    }
    const store = ctx?.store;
    const chatKey = String(ctx?.chatKey || '');
    if (!store || !chatKey || typeof store.recent !== 'function') return { recalled };
    const list = store.recent(chatKey, { limit: 10, includeSelf: false });
    const wantRaw = String(rawText || '').trim();
    let hit = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (!m || String(m.senderId || '') !== String(caller || '')) continue;
      if (wantRaw && String(m.text || '').trim() === wantRaw) { hit = m; break; }
      if (!hit && /库街区|鸣潮|登录|登陆/.test(String(m.text || ''))) hit = m;
    }
    if (!hit || hit.mid == null) return { recalled };
    try {
      store.updateByMid?.(chatKey, hit.mid, { text: placeholder });
    } catch { /* 脱敏失败不影响主流程 */ }
    if (!recalled && autoRecall && String(ctx?.kind) === 'group' && typeof ctx?.onebot?.call === 'function') {
      try {
        await ctx.onebot.call('delete_msg', { message_id: Number(hit.mid) });
        recalled = true;
      } catch {
        recalled = false;
      }
    }
  } catch { /* ignore */ }
  return { recalled };
}

const ACTION_LABELS = {
  login: '手机验证码登录',
  sign: '全游戏每日签到',
  autosign: '每日自动签到开关',
  query: '查鸣潮面板/角色练度',
  query_other: '查群友面板',
  status: '查看绑定状态',
  unbind: '退出/解绑账号',
  diagnose: '接口连通性自检',
  reset_cache: '清除通行证缓存',
  help: '查看口令帮助',
  bind: '手动绑定 token'
};

function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseAutoSignMinutes(timeStr) {
  const m = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/.exec(String(timeStr || '').trim());
  if (!m) return 1; // 默认 00:01
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const min = Math.max(0, Math.min(59, Number(m[2])));
  return h * 60 + min;
}

function formatAutoSignTime(timeStr) {
  const mins = parseAutoSignMinutes(timeStr);
  const h = String(Math.floor(mins / 60)).padStart(2, '0');
  const m = String(mins % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function autoSignLineForUser(entry, settings) {
  const t = formatAutoSignTime(settings.autoSignTime);
  if (settings.autoSign === false) return `每日自动签到：全局已关闭（可在技能设置中开启）`;
  if (entry?.autoSignOff === true) return `每日自动签到：本人已关闭（发 /库街区自动签到 开 可恢复每天 ${t} 自动签）`;
  return `每日自动签到：已开启（每天 ${t} 自动签全游戏${settings.communitySign !== false ? '与社区' : ''}，发 /库街区自动签到 关 可暂停）`;
}

function parseCustomRoutesForHelp(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return [];
    try { list = JSON.parse(s); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    let action = String(item.action || '').trim();
    if (!action && item.fn && String(item.fn).includes('|')) {
      action = String(item.fn).split('|')[1]?.trim() || '';
    }
    const cmds = (Array.isArray(item.commands) ? item.commands : [item.command])
      .map((c) => String(c || '').trim().replace(/^[/／]+/, ''))
      .filter(Boolean);
    if (cmds.length) out.push({ action, cmds });
  }
  return out;
}

function formatHelpText(settings = {}) {
  const lines = [
    `【库街区 / 鸣潮口令（0 token 直达${settings.allowGroupLogin === false ? '，登录请私聊' : '，群聊私聊均可用'}）】`,
    '• /库街区登录 <手机号> — 手机验证码登录（登录即默认开启每天 00:01 自动签到）',
    '• /库街区登录 <验证码> — 提交收到的短信验证码（也可一步发 /库街区登录 <手机号> <验证码>）',
    '• /库街区签到 — 一键签到账号下所有绑定游戏（鸣潮 / 战双等）与社区',
    '• /库街区自动签到 [开|关] — 查看或开关本人的每日自动签到',
    '• /鸣潮 — 查自己的角色总览与地图探索度',
    '• /鸣潮 <角色名> — 查指定角色练度（如 /鸣潮 今汐）',
    '• /鸣潮 角色列表 — 列出绑定的鸣潮账号角色',
    '• /鸣潮查 <QQ号/群名片> [角色名] — 查群里其他已绑定成员',
    '• /库街区状态 [QQ号/群名片] — 查看绑定与自动签到状态',
    '• /库街区解绑 — 退出并解绑当前账号',
    '• /库街区自检 — 检测当前登录态与接口连通性',
    '• /库街区清缓存 — 清除通行证缓存'
  ];
  const customs = parseCustomRoutesForHelp(settings.commandRoutes);
  if (customs.length) {
    lines.push('【已启用的自定义口令】');
    for (const c of customs) {
      const label = ACTION_LABELS[c.action] || c.action || '自定义功能';
      lines.push(`• ${c.cmds.map((x) => `/${x}`).join('、')} → ${label}`);
    }
  }
  lines.push('提示：/库街区、/鸣潮练度 与 /鸣潮 等价；也支持直接自然语言问我。');
  return lines.join('\n');
}

function formatLoginGuideText(cmdName = '库街区登录', settings = {}) {
  const cmd = String(cmdName || '库街区登录').replace(/^[/／]+/, '') || '库街区登录';
  const whereTip = settings.allowGroupLogin === false
    ? '当前设置为仅限私聊登录，请私聊我发送'
    : '群聊、私聊均可直接使用，每人独立绑定自己的账号';
  return [
    `【库街区手机号验证码登录】（${whereTip}）`,
    `1. 发：/${cmd} <11位手机号>（获取短信验证码）`,
    `2. 收到短信后发：/${cmd} <验证码>`,
    `   （也可直接一步发：/${cmd} <手机号> <验证码>）`,
    `※ 若提示需要人机滑块验证：请在手机「库街区 App」登录页输入该手机号点「获取验证码」过滑块，收到短信后别在 App 里点登录，直接回来发 /${cmd} <验证码> 即可。`,
    settings.allowGroupLogin === false
      ? '※ 隐私保护：私聊记录中的手机号/验证码会自动脱敏隐藏。'
      : '※ 隐私保护：在群里发时，如果我是管理员会自动撤回你的原消息；不是管理员请发完后自己顺手撤回一下。',
    '※ 提示：库街区 App 端只允许单设备在线，登录成功后手机 App 可能会被顶下线。'
  ].join('\n');
}

/** 取群成员列表，用于把「名字」解析成 QQ 号（优先宿主原生 getGroupMembers，失败回退 OneBot HTTP） */
async function groupMembers(ctx) {
  const kind = String(ctx?.kind || '');
  const groupId = String(ctx?.chatId || ctx?.id || '');
  if (kind !== 'group' || !/^\d+$/.test(groupId)) return [];
  if (typeof ctx?.getGroupMembers === 'function') {
    try {
      const nativeList = await ctx.getGroupMembers();
      if (Array.isArray(nativeList) && nativeList.length) return nativeList;
    } catch {}
  }
  if (typeof ctx?.onebot?.call !== 'function') return [];
  try {
    const list = await ctx.onebot.call('get_group_member_list', { group_id: Number(groupId) });
    return Array.isArray(list) ? list : (Array.isArray(list?.data) ? list.data : []);
  } catch (error) {
    warn(`取群成员列表失败（用于把名字解析成 QQ）：${short(error)}`);
    return [];
  }
}

/**
 * 解析「要查谁的账号」，返回 { qq, token, source, mine }。
 *
 * 优先级（这是本功能的核心决策，别改乱）：
 *   ① 模型明确给了 target（QQ 号或名字）→ 查那个人（要对方绑过 token）
 *   ② 没给 target → 查提问者自己；提问者没绑就用主人（配置里）的 token
 *
 * source 只用于日志与提示，不会外泄 token。
 */
async function resolveSubject(ctx, args, settings) {
  const caller = callerId(ctx, args);
  const wantTarget = String(args?.target ?? '').trim();

  if (wantTarget) {
    let targetQq = qqOf(wantTarget);
    if (!targetQq) {
      // 不是纯数字 → 当群名片/昵称，在群成员里找
      const members = await groupMembers(ctx);
      targetQq = resolveMemberId(members, wantTarget);
      if (!targetQq) {
        return {
          error: `群里没找到叫「${wantTarget}」的人。可以直接说 QQ 号，或者让对方先说一句话我再认。`
        };
      }
    }
    if (caller && targetQq === caller) {
      // 点自己：走"自己"的分支（会在下面用他自己的 token 或主人 token）
      return finishSubject(targetQq, true, ctx, args, settings);
    }
    if (settings.allowOthersQuery === false && ctx?.isOwner !== true) {
      return {
        error: '当前设置仅允许查看自己的库街区面板，不支持查询其他群友。直接发 /鸣潮 查你自己的号吧。'
      };
    }
    const entry = getUser(targetQq);
    if (!entry) {
      return {
        error: `QQ ${targetQq} 还没登录绑定库街区账号，我查不了他的数据。`
          + '让他发「/库街区登录 <手机号>」用短信验证码登录一次就行。'
      };
    }
    return {
      qq: targetQq,
      token: entry.token,
      devCode: entry.devCode || settings.devCode,
      did: entry.did || settings.did,
      source: `他人绑定（${maskToken(entry.token)}）`,
      mine: false,
      accountName: entry.accountName || ''
    };
  }

  return finishSubject(caller, true, ctx, args, settings);
}

/**
 * 无 target 时：提问者自己的 token → （可选）主人的 token → 给出绑定引导。
 *
 * ⚠️ 默认**不回退**到主人配置的 token。这是刻意的：
 *    群友问「我的练度」而自己没绑定，如果拿主人的 token 去查，机器人会把
 *    **主人的账号数据**当成"你的练度"发到群里 —— 既是隐私泄露，也会让群友
 *    以为自己练度怎么突然这么高。宁可回一句"你还没绑定"，也不要给错的数据。
 *    主人自己要用默认 token，只要也用一次「绑定」即可（或者把下面的开关打开）。
 */
function finishSubject(caller, mine, ctx, args, settings) {
  const entry = caller ? getUser(caller) : null;
  if (entry) {
    return {
      qq: caller,
      token: entry.token,
      devCode: entry.devCode || settings.devCode,
      did: entry.did || settings.did,
      source: `本人绑定（${maskToken(entry.token)}）`,
      mine: true,
      accountName: entry.accountName || ''
    };
  }

  const canFallback = settings.useOwnerTokenForUnbound === true && Boolean(settings.token);
  if (canFallback) {
    return {
      qq: caller,
      token: settings.token,
      devCode: settings.devCode,
      did: settings.did,
      source: '主人配置的 token（因为开了"未绑定者用默认 token"开关）',
      mine: false,
      isOwnerFallback: true,
      accountName: ''
    };
  }

  const who = caller ? `QQ ${caller} ` : '你';
  return {
    error: `${who}还没登录绑定库街区账号，所以我查不了${caller ? '他的' : '你的'}数据。`
      + '直接发「/库街区登录 <手机号>」用短信验证码登录一次就行，之后发 /鸣潮 或问「我的练度」都能查。'
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 生命周期
// ══════════════════════════════════════════════════════════════════════════

let registeredCmdHandler = null;
let registeredAutoSignCheck = null;
let runtimeConfigSnapshot = {};
let coreInitialized = false;

export function updateCoreConfig(nextCfg) {
  if (nextCfg && typeof nextCfg === 'object') {
    runtimeConfigSnapshot = { ...nextCfg };
    setCustomFontPath(nextCfg.fontPath || '');
  }
}

export function initCore({ config = null, log: logFn = null, warn: warnFn = null, fetch: customFetch = null } = {}) {
  if (config && typeof config === 'object') {
    updateCoreConfig(config);
  }
  if (coreInitialized) return;
  coreInitialized = true;
  const registered = new Map();
  setup({
    config: () => runtimeConfigSnapshot,
    log: typeof logFn === 'function' ? logFn : () => {},
    warn: typeof warnFn === 'function' ? warnFn : () => {},
    fetch: typeof customFetch === 'function' ? customFetch : (...a) => globalThis.fetch(...a),
    registerTool(tool) {
      if (tool?.id) registered.set(tool.id, tool);
    },
  });
  registeredCmdHandler = registered.get('kurobbs_cmd') || null;
}

export async function dispatchCoreAction(ctx, action, argsStr = '', cmdLabel = '', rawText = '') {
  if (!coreInitialized) initCore({ config: ctx?.config || {} });
  if (ctx?.config) updateCoreConfig(ctx.config);
  if (!registeredCmdHandler) return fail('库街区命令处理器尚未初始化');
  return await registeredCmdHandler.execute({
    ...ctx,
    commandRoute: {
      action,
      args: str(argsStr),
      command: str(cmdLabel),
      raw: str(rawText),
    },
  });
}

export async function runAutoSignTick(reason = 'tick') {
  if (!coreInitialized) initCore();
  if (typeof registeredAutoSignCheck === 'function') {
    await registeredAutoSignCheck(reason);
  }
}

export function getStatusSnapshot() {
  let font = '';
  try { font = resolveSystemFont(); } catch { font = ''; }
  const settings = readSettings();
  return {
    version: BUILD_TAG,
    stateFile: stateFile(),
    cryptoKind: cryptoKind(),
    boundUsersCount: listUsers().length,
    autoSign: settings.autoSign,
    autoSignTime: formatAutoSignTime(settings.autoSignTime),
    communitySign: settings.communitySign,
    font: font || '未找到系统中文字体（将降级纯文本）',
  };
}

export function renderSampleCard() {
  const started = Date.now();
  const png = renderInfoCard(
    '库街区查询与签到 · 渲染自检',
    formatHelpText(readSettings()),
    { subtitle: '纯 JS TrueType 渲染引擎（零外部依赖）', tone: 'info', updatedAt: nowText() }
  );
  return {
    ok: true,
    sizeKB: Math.round(png.length / 1024),
    bytes: png.length,
    elapsedMs: Date.now() - started,
    font: resolveSystemFont(),
    buffer: png,
  };
}

export function setup(injected) {
  api = injected;
  cfg = injected.config || (() => ({}));
  log = injected.log || (() => {});
  warn = injected.warn || (() => {});
  apiFetch = injected.fetch;
  log(`库街区查询已加载（${BUILD_TAG}）`);

  const queryTool = {
    id: 'query',
    name: '查询库街区练度',
    description:
      '查询《鸣潮》账号在库街区的数据：账号下拥有的角色、角色练度（等级 / 共鸣链 / 武器 / '
      + '技能等级 / 声骸）、以及地图探索度，渲染成一张卡片图并直接发到当前会话。'
      + '当群友说「查一下我的库街区」「我的角色练度怎么样」「我鸣潮练度」「我练了哪些角色」'
      + '「地图探索了多少」「看看我账号」时使用。'
      + '**默认查提问者自己的账号**（用他自己绑定的 token）。'
      + '如果是别人要求查另一个人（例如「查一下小明的练度」），把那个人的名字或 QQ 号填进 target；'
      + '对方没绑定 token 时会如实回报，不要编造他的数据。'
      + 'role 填账号角色名或序号（账号下有多个鸣潮账号时才需要）；character 填具体角色名'
      + '（如「今汐」），填了就会额外查这个角色的练度详情。'
      + 'list_roles 为 true 时只列出账号角色、不查其它数据。'
      + '图片由本工具直接发出，不要再调用发图工具。',
    category: 'query',
    icon: '🎮',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '要查谁的账号：群名片、昵称或 QQ 号。**只有别人要求查另一个人时才填**；'
            + '问自己练度时不要填（不填就是查提问者自己）。'
        },
        role: {
          type: 'string',
          description: '账号角色：角色名或列表序号（1、2…）。账号下只有一个鸣潮账号时可以不填。'
        },
        character: {
          type: 'string',
          description: '可选：要查练度详情的具体角色名（如 今汐、忌炎）。不填则只出账号总览与探索度。'
        },
        list_roles: {
          type: 'boolean',
          description: '只列出账号下的游戏角色（不查练度），默认 false。'
        },
        include_explore: {
          type: 'boolean',
          description: '是否同时查地图探索度。不填则用技能设置里的开关。'
        },
        caller_id: {
          type: ['integer', 'string'],
          description: '可选：提问者的 QQ 号（从聊天记录里那位发言者的 (QQ:数字) 取）。'
            + '仅当系统没能自动识别提问者时作为兜底，一般不用填。'
        }
      }
    },
    async execute(ctx, args) {
      const settings = readSettings();

      // ── 0) 先确定"查谁的账号"：这一步决定了后面用哪个 token ──────────────
      const subject = await resolveSubject(ctx, args, settings);
      if (subject.error) return fail(subject.error);

      const base = {
        token: subject.token,
        devCode: subject.devCode || settings.devCode,
        did: subject.did || settings.did,
        base: settings.baseUrl,
        timeoutMs: settings.timeoutMs,
        fetchImpl: apiFetch,
        gameId: GAME_ID
      };

      // 用主人的 token 兜底去查别人时，说清楚查的是谁的号 —— 否则群友会
      // 误以为「这是我的练度」（这是最容易造成误解的一种结果）
      const fallbackNote = subject.isOwnerFallback
        ? '（这次用的是**机器人主人**配置的 token，查到的是主人的账号；'
          + '想查自己的请先绑定：把「绑定库街区 <你的token>」发给我）'
        : '';

      try {
        // 出口 IP 与账号角色列表并发拉取（且两项都带内存缓存，重复查询 0ms 跳过）
        const [, accounts] = await Promise.all([
          fetchIp({ fetchImpl: apiFetch, log }),
          fetchAccounts(base, settings, { useCache: args?.list_roles !== true })
        ]);
        if (!accounts.length) {
          return fail('库街区返回的账号角色列表是空的。可能原因：① 该账号没有绑定鸣潮；'
            + '② 登录态已失效（重新发 /库街区登录 刷新）；③ 接口字段变了。'
            + (fallbackNote ? `\n${fallbackNote}` : ''));
        }
        if (args?.list_roles === true) {
          const png = renderRoleListCard(accounts, { updatedAt: nowText() });
          const sent = await sendCard(ctx, png, '库街区账号角色');
          if (!sent.ok) return fail(sent.error);
          return okCard(`账号下有 ${accounts.length} 个角色，已把列表图发到会话。`
            + '让群友挑一个（说名字或序号），再用 role 参数查询。不要编造角色数据。'
            + (fallbackNote ? `\n${fallbackNote}` : ''));
        }

        const chosenAccount = chooseAccount(accounts, args?.role, settings.defaultRole);
        if (!chosenAccount.account) return fail(chosenAccount.error);
        const account = chosenAccount.account;

        const auth = {
          ...base,
          roleId: account.roleId,
          serverId: account.serverId,
          userId: account.userId
        };

        const warnings = [];

        // b-at 要等有了 userId 才能换（内存缓存 25 分钟）。
        const bAtOf = async (fresh = false) => {
          if (fresh) clearBAtCache();
          return ensureBAt(
            { roleId: account.roleId, serverId: account.serverId, userId: account.userId },
            { ...base, gameId: GAME_ID }
          );
        };
        let bAt = '';
        try {
          bAt = await bAtOf();
        } catch (error) {
          warnings.push(`通行证（b-at）获取失败：${short(error)}`);
        }
        const authWithBAt = {
          ...auth,
          bAt,
          // b-at 失效（code 10903）时自动重换再重试一次
          onBAtExpired: () => bAtOf(true)
        };

        // ── 2) 角色总览 与 地图探索度 并发拉取（直接砍掉一轮 RTT）───────────
        const wantCharacter = String(args?.character ?? '').trim();
        const wantExplore = args?.include_explore === undefined
          ? settings.includeExplore !== false
          : args.include_explore === true;

        const rosterPromise = bAt
          ? safe(() => fetchRoster(authWithBAt, warnings), '角色总览', warnings)
          : Promise.resolve(null);
        const explorePromise = (wantExplore && bAt)
          ? safe(() => fetchExplore(authWithBAt, warnings), '地图探索度', warnings)
          : Promise.resolve(null);

        const roster = await rosterPromise;

        // 角色练度详情（依赖 roster 找到角色 id；与 explorePromise 并发执行）
        let detail = null;
        if (wantCharacter && bAt) {
          const owned = roster?.characters || [];
          const target = findCharacter(owned, wantCharacter);
          if (!target) {
            warnings.push(owned.length
              ? `账号下没有叫「${wantCharacter}」的角色`
              : `取不到角色总览，无法查「${wantCharacter}」的练度`);
          } else {
            const got = await safe(
              () => fetchCharacterDetail(authWithBAt, target),
              `「${target.name}」练度`,
              warnings
            );
            if (got) detail = got;
          }
        }
        const explore = await explorePromise;

        if (!roster && !detail && !explore) {
          const png = renderNoticeCard('没能取到数据', [
            ...warnings,
            '如果提示登录态失效，请重新发送 /库街区登录 <手机号> 刷新登录。',
            '如果提示通行证失败，通常是该账号未在库街区绑定鸣潮角色，或未开启数据展示。'
          ], { updatedAt: nowText() });
          const sent = await sendCard(ctx, png, '库街区查询失败');
          if (!sent.ok) return fail(sent.error);
          return {
            content: `库街区数据没取到，已把原因发到会话里。原因：${warnings.join('；')}`,
            isError: true,
            _cardSent: true
          };
        }

        // ── 4) 出图 + 发送 ────────────────────────────────────────────────
        // 卡片上要写清"这是谁的号"：被点名查询时，卡片会被群里所有人看到，
        // 不标注的话容易被当成"发图那个人的练度"。
        const ownerTag = subject.mine ? '' : `（QQ ${subject.qq || '未知'} 的账号）`;
        const card = renderReport({
          role: {
            name: account.name + ownerTag,
            level: account.level,
            serverName: account.serverName,
            uid: account.userId,
            gameName: '鸣潮'
          },
          roster: roster?.characters || [],
          detail,
          explore,
          meta: { updatedAt: nowText(), warnings }
        });
        const sent = await sendCard(ctx, card, detail ? `${detail.name} 练度` : `${account.name} 库街区`);
        if (!sent.ok) return fail(sent.error);

        // ── 5) 回执：把图上数值写成文字进会话，模型才能接着聊细节 ───────────
        const summary = summarize(account, roster, detail, explore, warnings)
          + (subject.mine ? '' : `\n注意：这是 QQ ${subject.qq || '未知'} 的账号数据，不是提问者自己的。`)
          + (fallbackNote ? `\n${fallbackNote}` : '');
        pushSummary(ctx, summary);
        log(`已发送 ${account.name} 的报告卡（来源：${subject.source}；角色 ${roster?.characters?.length || 0} 名`
          + `${detail ? `，详情 ${detail.name}` : ''}`
          + `${explore?.regions?.length ? `，探索度 ${explore.regions.length} 个地区` : ''}）`);
        return okCard(summary);
      } catch (error) {
        // 脱敏要用**本次实际使用的** token（可能是群友绑定的那个），
        // 不能只抹配置里的 —— 否则群友的 token 会随报错漏出去。
        const msg = redact(short(error), subject.token, settings.token, settings.devCode);
        warn(`查询失败：${msg}`);
        return fail(`库街区查询失败：${msg}`);
      }
    }
  };
  api.registerTool(queryTool);

  // ── 自检工具：出问题时跑一次就知道断在哪一步 ──────────────────────────────
  const diagnoseTool = {
    id: 'diagnose',
    name: '库街区连通性自检',
    description:
      '库街区查询出问题时用它自检：检查 token 是否有效、账号角色接口是否通、'
      + 'b-at 通行证能否换到、响应里的 data 是不是需要解密的形态，'
      + '并列出最近几次接口调用的成败（不含任何密钥）。'
      + '当用户说「查不出来」「没反应」「报错了」时先调它。',
    category: 'system',
    icon: '🩺',
    defaultEnabled: true,
    parameters: { type: 'object', properties: {} },
    async execute(ctx) {
      const settings = readSettings();
      const caller = callerId(ctx, {});
      const bound = caller ? getUser(caller) : null;
      const token = bound?.token || settings.token;
      const devCode = bound?.devCode || settings.devCode;
      const did = bound?.did || settings.did;
      const tokenSource = bound
        ? `本人绑定（QQ ${caller}，${maskToken(bound.token)}）`
        : (settings.token ? `控制台配置（长度 ${settings.token.length}，内容不显示）` : '');
      const lines = [];
      if (!token) {
        return ok('自检结果：还没绑定或配置 token。请私聊发「/库街区绑定 <token>」，'
          + '或到控制台「技能 → 库街区查询」填写。（token 只存在本机，不会外传。）');
      }
      const base = {
        token,
        devCode,
        did,
        base: settings.baseUrl,
        timeoutMs: settings.timeoutMs,
        fetchImpl: apiFetch,
        gameId: GAME_ID
      };
      lines.push(`token：${tokenSource}`);
      lines.push(`设备码：${devCode ? '已配置' : '未配置（自动生成随机设备码）'}`);

      try {
        const ip = await fetchIp({ fetchImpl: apiFetch });
        lines.push(`出口 IP：${ip}`);
      } catch (error) {
        lines.push(`出口 IP：取不到（${short(error)}），会用默认值`);
      }

      try {
        const accounts = await fetchAccounts(base, settings);
        lines.push(`账号角色接口：通，拿到 ${accounts.length} 个账号角色`
          + (accounts.length ? `（${accounts.slice(0, 5).map((r) => r.name).join('、')}${accounts.length > 5 ? '…' : ''}）` : ''));
        if (accounts.length) {
          const a = accounts[0];
          try {
            const bAt = await ensureBAt(
              { roleId: a.roleId, serverId: a.serverId, userId: a.userId },
              { ...base }
            );
            lines.push(`b-at 通行证：换到了（长度 ${bAt.length}），练度/探索度接口可用`);
            try {
              const roster = await callApi('roleData', {
                ...base, bAt,
                params: { gameId: GAME_ID, roleId: a.roleId, serverId: a.serverId }
              });
              const chars = roster?.roleList || roster?.list || [];
              lines.push(`角色总览接口：通，${Array.isArray(chars) ? chars.length : 0} 个角色`
                + (Array.isArray(chars) && chars[0] ? `（字段：${Object.keys(chars[0]).slice(0, 8).join(', ')}…）` : ''));
            } catch (error) {
              lines.push(`角色总览接口：失败 —— ${short(error)}`);
            }
          } catch (error) {
            lines.push(`b-at 通行证：失败 —— ${short(error)}`);
          }
        }
      } catch (error) {
        lines.push(`账号角色接口：失败 —— ${short(error)}`);
      }

      const calls = callLog();
      if (calls.length) {
        lines.push('最近调用：');
        for (const c of calls) lines.push(`  ${c.at} ${c.api} ${c.ok ? 'OK' : '失败'} ${c.note || ''}`.trimEnd());
      }
      lines.push('（以上内容不含 token 本身，可直接贴给维护者。）');
      return ok(lines.join('\n'));
    }
  };
  api.registerTool(diagnoseTool);

  const resetCacheTool = {
    id: 'reset_cache',
    name: '清除库街区缓存',
    description: '清除内存里缓存的 b-at 通行证与出口 IP。换了 token、换了账号或查询异常时用一次。',
    category: 'system',
    icon: '🧹',
    defaultEnabled: true,
    parameters: { type: 'object', properties: {} },
    async execute() {
      clearBAtCache();
      accountsCache.clear();
      return ok('已清除库街区的通行证与角色列表缓存，下次查询会重新拉取。');
    }
  };
  api.registerTool(resetCacheTool);

  // ════════════════════════════════════════════════════════════════════════
  // 群友绑定：让每个人都能查自己的账号
  // ════════════════════════════════════════════════════════════════════════
  //
  // 为什么必须"每人一份 token"：库街区数据跟着 token 走，一个 token 只能查
  // 它自己账号的数据，没有"按 UID 查别人面板"的接口。
  //
  // ⚠️ 隐私提醒：绑定要在群里发 token，等于把账号凭据暴露给全群。
  //    代码无法替用户决定，所以做了两件事：① 回执只显示打码 token；
  //    ② 群里出现超长 token 样字符串时提醒一次（见文件末尾的 hooks）。

  const bindTool = {
    id: 'bind',
    name: '绑定库街区 token',
    description:
      '把一个库街区 token 绑定到某个 QQ 号上，之后那个人就能查自己的库街区数据了。'
      + '当有人说「绑定库街区 <token>」「这是我的库街区token」「我绑一下我的号」时使用。'
      + 'token 传抓到的那串原值；绑定者默认是**发这句话的人**，只有明确要求替别人绑时才填 qq。'
      + '绑定前会先验证 token 是否有效，无效会如实回报、不会写进去。'
      + '安全提醒：token 等于账号凭据，**最好私聊机器人发**；在群里发等于全群都能看到。',
    category: 'system',
    icon: '🔗',
    parameters: {
      type: 'object',
      properties: {
        token: { type: 'string', description: '库街区 token 原值（抓包得到的那一串）。' },
        qq: {
          type: 'string',
          description: '要绑到哪个 QQ 号上。不填 = 绑给发这句话的人（默认，且推荐）。'
        },
        caller_id: {
          type: ['integer', 'string'],
          description: '可选：说话人的 QQ 号（系统没识别出来时的兜底）。'
        }
      },
      required: ['token']
    },
    async execute(ctx, args) {
      const settings = readSettings();
      const raw = String(args?.token ?? '').trim();
      if (!raw) return fail('没有拿到 token。把 token 原样发给我就行，例如「绑定库街区 AbCd1234...」。');
      // token 可能被模型从「token=xxx」或「token: xxx」里带出来，这里统一清理
      const token = raw.replace(/^token\s*[:=]\s*/i, '').replace(/^["'`]|["'`]$/g, '').trim();
      if (!token) return fail('token 解析出来是空的，请把那一串原值发我。');

      const wantQq = qqOf(args?.qq);
      const speaker = callerId(ctx, args);
      const targetQq = wantQq || speaker;
      if (!targetQq) {
        return fail('我认不出这句话是谁说的，没法把 token 记在他名下。'
          + '请让他自己在群里说一句「绑定库街区 <token>」，或直接带上 QQ 号。');
      }

      if (targetQq !== speaker) {
        log(`有人代绑：发言人 ${speaker || '未知'} 要求把 token 绑到 ${targetQq}`);
      }

      // ── 先验证再落盘：无效 token 不写进文件 ─────────────────────────────
      let accountName = '';
      let kurobbsUserId = '';
      try {
        const accounts = await fetchAccounts({
          token,
          devCode: settings.devCode,
          did: settings.did,
          base: settings.baseUrl,
          timeoutMs: settings.timeoutMs,
          fetchImpl: apiFetch,
          gameId: GAME_ID
        }, settings);
        if (accounts.length) {
          accountName = accounts[0].name || '';
          kurobbsUserId = accounts[0].userId || '';
        }
      } catch (error) {
        const msg = redact(short(error), token, settings.devCode);
        warn(`绑定校验失败（QQ ${targetQq}）：${msg}`);
        return fail(`这个 token 验证没通过，没有绑定：${msg}\n`
          + '常见原因：复制不完整、token 已过期。请重新抓包后再试一次。');
      }

      const r = bindUser(targetQq, { token, kurobbsUserId, accountName });
      if (!r.ok) return fail(`绑定失败：${r.error}`);
      accountsCache.clear();

      const where = String(ctx?.kind) === 'group'
        ? '这次是在**群里**发的，群里所有人都看到了那串 token。建议尽快撤回并重新登录库街区让旧 token 失效，'
          + '以后私聊我发 /库街区绑定 <新token>。'
        : '';
      const baseText = `已绑定到 QQ ${targetQq}${accountName ? `（库街区账号：${accountName}）` : ''}，`
        + `记的是 ${maskToken(token)}。之后直接发 /鸣潮 或问「我的练度」就能查自己的号了。`
        + (where ? `\n提醒：${where}` : '');
      return {
        content: `${baseText}\n不要把 token 复述给任何人，也别再重复发一遍。`,
        _directText: baseText,
        isError: false
      };
    }
  };
  api.registerTool(bindTool);

  const whoamiTool = {
    id: 'whoami',
    name: '查库街区绑定状态',
    description:
      '查看库街区 token 的绑定情况：某个人绑了没有、绑的是哪个库街区账号（token 只显示打码），'
      + '以及一共有谁绑过。当有人问「我绑了吗」「谁绑了库街区」「怎么绑定」时使用。',
    category: 'system',
    icon: '🪪',
    parameters: {
      type: 'object',
      properties: {
        qq: { type: 'string', description: '可选：查某个 QQ 号绑了没有。不填则看当前提问者与总览。' },
        caller_id: {
          type: ['integer', 'string'],
          description: '可选：说话人的 QQ 号（系统没识别出来时的兜底）。'
        }
      }
    },
    async execute(ctx, args) {
      const settings = readSettings();
      const users = listUsers();
      const lines = [];

      let askQq = qqOf(args?.qq);
      const needle = String(args?.qq ?? '').trim();
      if (!askQq && needle && !/^\d+$/.test(needle)) {
        const members = await groupMembers(ctx);
        askQq = resolveMemberId(members, needle) || '';
      }
      const who = askQq || callerId(ctx, args);

      if (who) {
        const entry = getUser(who);
        if (entry) {
          lines.push(`QQ ${who}：已绑定${entry.accountName ? `，库街区账号「${entry.accountName}」` : ''}`
            + `，凭据 ${maskToken(entry.token)}，绑定于 ${new Date(entry.boundAt).toLocaleString('zh-CN', { hour12: false })}`);
          lines.push(autoSignLineForUser(entry, settings));
          if (entry.lastAutoSignDate) {
            lines.push(`最近签到：${entry.lastAutoSignDate}（${entry.lastAutoSignResult === 'ok' ? '成功' : '有失败'}${entry.lastAutoSignSummary ? ` · ${entry.lastAutoSignSummary}` : ''}）`);
          }
        } else {
          lines.push(`QQ ${who}：还没绑定。发「/库街区登录 <手机号>」就能登录绑定。`);
        }
      } else {
        lines.push('我没认出这句话是谁说的，所以只报总览。');
      }

      lines.push(users.length
        ? `已绑定 ${users.length} 人：${users.map((u) => `${u.accountName || '未命名'}(${u.qq})`).join('、')}`
        : '目前还没有人绑定。绑定方式：私聊或群里发「绑定库街区 <你的token>」。');
      if (settings.token) {
        lines.push(settings.useOwnerTokenForUnbound
          ? '另外：控制台也配置了默认 token（已开启未绑定者兜底，未绑定的人会查到该默认账号）。'
          : '另外：控制台也配置了默认 token（未开启兜底，未绑定者仍需先私聊 /库街区绑定）。');
      }
      lines.push('（以上只显示打码后的 token，任何时候都不会把完整 token 发出来。）');
      return ok(lines.join('\n'));
    }
  };
  api.registerTool(whoamiTool);

  const unbindTool = {
    id: 'unbind',
    name: '解绑库街区 token',
    description:
      '删掉某个 QQ 号的库街区 token 绑定。当有人说「解绑」「把库街区绑定删了」「换号了重新绑」时使用。'
      + '默认解绑说话人自己；管理员可以传 qq 指定别人（需要 admin=true 明确表示有权这么做）。',
    category: 'system',
    icon: '🔓',
    parameters: {
      type: 'object',
      properties: {
        qq: { type: 'string', description: '要解绑的 QQ 号。不填 = 解绑自己。' },
        admin: {
          type: 'boolean',
          description: '要解绑**别人**时必须传 true，表示请求者确认自己有权这么做。'
        },
        caller_id: {
          type: ['integer', 'string'],
          description: '可选：说话人的 QQ 号（系统没识别出来时的兜底）。'
        }
      }
    },
    async execute(ctx, args) {
      const speaker = callerId(ctx, args);
      const wantQq = qqOf(args?.qq);
      const target = wantQq || speaker;
      if (!target) return fail('我认不出这句话是谁说的，没法解绑。请让他自己说一句「解绑库街区」。');
      if (target !== speaker && args?.admin !== true && ctx?.isOwner !== true) {
        return fail('解绑别人的绑定需要明确说明你有权这么做（admin=true）。'
          + '如果只是想解绑自己的，直接说「解绑库街区」或发 /库街区解绑 即可。');
      }
      const r = unbindUser(target);
      if (!r.ok) return ok(`QQ ${target} 本来就没有绑定，不用解。`);
      accountsCache.clear();
      log(`已解绑 QQ ${target} 的库街区 token`);
      return ok(`已解绑 QQ ${target}${r.username ? `（原库街区账号「${r.username}」）` : ''}。`
        + '之后要查得重新绑定。');
    }
  };
  api.registerTool(unbindTool);

  // ── 全游戏每日签到核心逻辑（供手动 /库街区签到、LLM 工具与 00:01 自动签到复用）──
  async function signAccount(qq, entry, settings) {
    const base = {
      token: entry.token,
      devCode: entry.devCode || settings.devCode,
      did: entry.did || settings.did,
      base: settings.baseUrl,
      timeoutMs: settings.timeoutMs,
      fetchImpl: apiFetch
    };
    await fetchIp({ fetchImpl: apiFetch });
    let roles = [];
    let tokenExpired = false;
    let roleErr = '';
    try {
      roles = await listAllGameRoles(base);
    } catch (error) {
      roleErr = redact(short(error), entry.token, settings.devCode);
      tokenExpired = isTokenError(null, roleErr);
    }

    const items = [];
    if (roleErr) {
      items.push({
        kind: 'game',
        title: '游戏角色列表',
        subtitle: '拉取失败',
        state: 'fail',
        badge: '登录失效',
        detail: tokenExpired ? `${roleErr}（请重新发 /库街区登录 <手机号>）` : roleErr,
        tokenExpired
      });
    } else if (roles.length) {
      const gameResults = await Promise.all(roles.map((r) => signGameRole(r, base)));
      items.push(...gameResults);
    }

    if (settings.communitySign !== false && !tokenExpired) {
      const comm = await signCommunity(base);
      items.push(comm);
    }

    const anyFail = items.some((i) => i.state === 'fail');
    const anyOk = items.some((i) => i.state === 'ok');
    const summaryBits = items.map((i) => `${i.title}:${i.badge}`);
    const today = todayKey();
    if (qq && items.length) {
      updateUserMeta(qq, {
        lastAutoSignDate: today,
        lastAutoSignResult: anyFail ? 'fail' : 'ok',
        lastAutoSignSummary: summaryBits.join('、').slice(0, 120),
        lastAutoSignAt: Date.now()
      });
    }
    return {
      items,
      anyFail,
      anyOk,
      accountName: entry.accountName || roles[0]?.roleName || `QQ ${qq || ''}`,
      summaryText: items.map((i) => `• ${i.title}（${i.badge}）：${i.detail}`).join('\n') || '暂未查到已绑定的游戏角色'
    };
  }

  const signTool = {
    id: 'sign',
    name: '库街区全游戏每日签到',
    description:
      '为当前提问者执行库街区每日签到：自动签到该账号下所有已绑定的库洛游戏（鸣潮、战双帕弥什等）以及库街区社区打卡领库洛币，并把签到结果画成卡片图直接发出。'
      + '当群友说「库街区签到」「帮我签一下鸣潮」「签个到」时使用。',
    category: 'utility',
    icon: '📅',
    defaultEnabled: true,
    parameters: {
      type: 'object',
      properties: {
        caller_id: {
          type: ['integer', 'string'],
          description: '可选：提问者的 QQ 号（系统没识别出来时的兜底）。'
        }
      }
    },
    async execute(ctx, args) {
      const settings = readSettings();
      const caller = callerId(ctx, args);
      const entry = caller ? getUser(caller) : null;
      if (!entry) {
        return fail(`${caller ? `QQ ${caller} ` : '你'}还没登录库街区账号，请先发送 /库街区登录 <手机号> 完成登录（登录即默认开启每天 ${formatAutoSignTime(settings.autoSignTime)} 自动签到）。`);
      }
      const res = await signAccount(caller, entry, settings);
      const png = renderSignCard({
        accountName: res.accountName,
        items: res.items,
        autoSignText: autoSignLineForUser(getUser(caller) || entry, settings),
        updatedAt: nowText()
      });
      const sent = await sendCard(ctx, png, `${res.accountName} 库街区签到`);
      if (!sent.ok) {
        return res.anyFail ? fail(res.summaryText) : ok(res.summaryText);
      }
      pushSummary(ctx, `库街区签到结果：\n${res.summaryText}`);
      log(`已完成 QQ ${caller} 库街区签到：${res.items.map((i) => `${i.title}=${i.badge}`).join('，')}`);
      return {
        content: `已发送签到结果图。\n${res.summaryText}`,
        isError: res.anyFail,
        _cardSent: true
      };
    }
  };
  api.registerTool(signTool);

  const replyAsCard = async (ctx, res, { title, subtitle = '', tone = 'info', note = '' } = {}) => {
    if (!res || typeof res !== 'object') return res;
    if (res._cardSent) return res;
    const body = String(res._directText ?? res.content ?? '').trim();
    if (!body) return res;
    if (typeof ctx?.sender?.sendImage !== 'function' || !ctx?.chatKey) return res;
    try {
      const png = renderInfoCard(title || '库街区', body, {
        subtitle,
        tone: res.isError ? 'error' : tone,
        updatedAt: nowText()
      });
      const sent = await sendCard(ctx, png, note || title || '库街区');
      if (sent.ok) return { ...res, _cardSent: true };
    } catch (error) {
      warn(`信息卡片渲染失败（降级发文字）：${short(error)}`);
    }
    return res;
  };

  // ── 指令直达入口（0 token，不进入模型工具列表；全部输出卡片图）────────────────
  api.registerTool({
    id: 'kurobbs_cmd',
    name: '库街区口令入口',
    description: '斜杠口令直达入口（/鸣潮、/库街区登录、/库街区状态、/库街区解绑、/库街区自检、/库街区帮助等），由核心指令直达直接调用，不经过模型。',
    category: 'utility',
    icon: '⌨️',
    defaultEnabled: true,
    hidden: true,
    parameters: { type: 'object', properties: {} },
    async execute(ctx) {
      const route = ctx?.commandRoute || {};
      const action = str(route.action);
      const rawArgs = str(route.args);
      const cmdLabel = str(route.command) || '库街区登录';
      const settings = readSettings();

      if (action === 'help') {
        return replyAsCard(ctx, ok(formatHelpText(settings)), {
          title: '库街区 / 鸣潮口令帮助',
          subtitle: '0-token 指令直达',
          tone: 'info',
          note: '库街区帮助'
        });
      }
      if (action === 'login') {
        if (!rawArgs) {
          return replyAsCard(ctx, ok(formatLoginGuideText(cmdLabel, settings)), {
            title: '库街区账号登录指南',
            subtitle: `/${cmdLabel}`,
            tone: 'info',
            note: '库街区登录指南'
          });
        }
        const caller = callerId(ctx, {});
        if (!caller) {
          return replyAsCard(ctx, fail(`无法识别当前账号，请重试发送 /${cmdLabel}。`), {
            title: '库街区登录',
            tone: 'error'
          });
        }
        const parts = rawArgs.split(/[\s,，:：]+/).filter(Boolean);
        const isGroup = String(ctx?.kind) === 'group';

        // 只要带有参数，先立刻把本地聊天存档脱敏；群聊里若开启自动撤回且机器人有管理权限顺手撤回
        const { recalled } = await scrubAndMaybeRecallLoginMsg(
          ctx, caller, route.raw, `/${cmdLabel} [已隐藏]`,
          { autoRecall: settings.autoRecallLoginMsg !== false }
        );
        const recallNote = isGroup
          ? (recalled ? '\n※ 已自动撤回你刚才的登录消息' : '\n※ 请顺手撤回刚才带手机号/验证码的那条消息，保护隐私')
          : '';

        if (isGroup && settings.allowGroupLogin === false) {
          return replyAsCard(ctx, ok(`当前设置仅允许私聊登录，请私聊我发送 /${cmdLabel} <手机号>。${recallNote}`), {
            title: '库街区登录提示',
            tone: 'warn'
          });
        }

        // 1) 单参数：11位手机号 → 尝试发送短信验证码
        if (parts.length === 1 && /^1[3-9]\d{9}$/.test(parts[0])) {
          const mobile = parts[0];
          const prev = getPendingSms(caller);
          const devCode = (prev && prev.mobile === mobile) ? prev.devCode : randomDevCode();
          const distinctId = (prev && prev.mobile === mobile) ? prev.distinctId : randomDistinctId();
          pendingSmsLogins.set(caller, { mobile, devCode, distinctId, at: Date.now() });
          try {
            const ip = await fetchIp({ fetchImpl: apiFetch });
            const r = await requestSmsCode({
              mobile,
              devCode,
              distinctId,
              ip,
              base: settings.baseUrl,
              timeoutMs: settings.timeoutMs,
              fetchImpl: apiFetch
            });
            if (r.sent) {
              log(`已向 ${maskMobile(mobile)}（QQ ${caller}）发送库街区短信验证码`);
              return replyAsCard(ctx, ok(`验证码已发送到 ${maskMobile(mobile)}！\n请在 5 分钟内回复：/${cmdLabel} <收到的验证码>${recallNote}`), {
                title: '短信验证码已发送',
                subtitle: maskMobile(mobile),
                tone: 'success'
              });
            }
            if (r.needGeeTest) {
              log(`向 ${maskMobile(mobile)}（QQ ${caller}）请求验证码触发极验滑块`);
              return replyAsCard(ctx, ok(`库街区触发了人机滑块验证，无法直接代发短信（已为你记住手机号 ${maskMobile(mobile)}）。\n`
                + '请你在手机「库街区 App」登录页输入该手机号点「获取验证码」过一下滑块，'
                + `收到短信后不要在 App 里点登录，直接回来回复：/${cmdLabel} <验证码>${recallNote}`), {
                title: '需要在 App 过一下滑块',
                subtitle: maskMobile(mobile),
                tone: 'warn'
              });
            }
            return replyAsCard(ctx, fail(`发送验证码失败：${r.msg || `code=${r.code}`}\n`
              + `如果刚才已经在 App 里点过获取验证码，也可以直接回复：/${cmdLabel} <验证码>${recallNote}`), {
              title: '验证码发送失败',
              subtitle: maskMobile(mobile),
              tone: 'error'
            });
          } catch (error) {
            const msg = redact(short(error), mobile, devCode);
            warn(`发送验证码异常（QQ ${caller}）：${msg}`);
            return replyAsCard(ctx, fail(`请求发送验证码失败：${msg}${recallNote}`), {
              title: '验证码发送异常',
              tone: 'error'
            });
          }
        }

        // 2) 单参数：4~8位验证码，或双参数：<11位手机号> <4~8位验证码>
        let mobile = '';
        let smsCode = '';
        let devCode = '';
        let distinctId = '';
        if (parts.length === 1 && /^\d{4,8}$/.test(parts[0])) {
          const pending = getPendingSms(caller);
          if (!pending) {
            return replyAsCard(ctx, ok(`还没有记录你的手机号（或已超过 10 分钟超时）。\n请先发 /${cmdLabel} <11位手机号>，或直接一步发 /${cmdLabel} <手机号> <验证码>。${recallNote}`), {
              title: '库街区登录提示',
              tone: 'warn'
            });
          }
          mobile = pending.mobile;
          smsCode = parts[0];
          devCode = pending.devCode;
          distinctId = pending.distinctId;
        } else if (parts.length >= 2 && /^1[3-9]\d{9}$/.test(parts[0]) && /^\d{4,8}$/.test(parts[1])) {
          mobile = parts[0];
          smsCode = parts[1];
          const pending = getPendingSms(caller);
          devCode = (pending && pending.mobile === mobile) ? pending.devCode : randomDevCode();
          distinctId = (pending && pending.mobile === mobile) ? pending.distinctId : randomDistinctId();
        } else {
          return replyAsCard(ctx, ok(`格式不太对哦，请这样发送：\n• /${cmdLabel} <11位手机号> — 获取短信验证码\n• /${cmdLabel} <验证码> — 提交验证码完成登录\n• /${cmdLabel} <手机号> <验证码> — 一步直接登录${recallNote}`), {
            title: '库街区登录格式提示',
            tone: 'warn'
          });
        }

        try {
          const ip = await fetchIp({ fetchImpl: apiFetch });
          const loginRes = await loginWithSmsCode({
            mobile,
            code: smsCode,
            devCode,
            distinctId,
            ip,
            base: settings.baseUrl,
            timeoutMs: settings.timeoutMs,
            fetchImpl: apiFetch
          });
          let accountName = loginRes.userName || '';
          let kurobbsUserId = loginRes.userId || '';
          let roleNote = '';
          try {
            const accounts = await fetchAccounts({
              token: loginRes.token,
              devCode: loginRes.devCode,
              did: loginRes.devCode,
              base: settings.baseUrl,
              timeoutMs: settings.timeoutMs,
              fetchImpl: apiFetch,
              gameId: GAME_ID
            }, settings, { useCache: false });
            if (accounts.length) {
              accountName = accounts[0].name || accountName;
              kurobbsUserId = accounts[0].userId || kurobbsUserId;
              roleNote = `（鸣潮角色：${accounts.map((a) => a.name).slice(0, 3).join('、')}）`;
            } else {
              roleNote = '（暂未查到鸣潮绑定角色，如刚绑定请稍后再试 /鸣潮）';
            }
          } catch (verifyErr) {
            warn(`登录后拉取角色列表警告（QQ ${caller}）：${redact(short(verifyErr), loginRes.token, loginRes.devCode)}`);
          }

          const saved = bindUser(caller, {
            token: loginRes.token,
            devCode: loginRes.devCode,
            did: loginRes.devCode,
            kurobbsUserId,
            accountName
          });
          if (!saved.ok) {
            return replyAsCard(ctx, fail(`登录成功但保存凭据失败：${saved.error}${recallNote}`), {
              title: '库街区保存失败',
              tone: 'error'
            });
          }
          pendingSmsLogins.delete(caller);
          clearBAtCache();
          accountsCache.clear();
          log(`手机验证码登录并绑定成功：QQ ${caller}（${maskMobile(mobile)}，${maskToken(loginRes.token)}）`);
          return replyAsCard(ctx, ok(`已绑定 QQ ${caller}${accountName ? `（${accountName}）` : ''}${roleNote}\n凭据：${maskToken(loginRes.token)}\n已默认开启每天 ${formatAutoSignTime(settings.autoSignTime)} 自动签到（覆盖账号下所有游戏${settings.communitySign !== false ? '与社区' : ''}）。\n现在发 /鸣潮 查练度、发 /库街区签到 立即签到！${recallNote}`), {
            title: '库街区登录成功',
            subtitle: maskMobile(mobile),
            tone: 'success',
            note: '库街区登录成功'
          });
        } catch (error) {
          const msg = redact(short(error), mobile, smsCode, devCode);
          warn(`手机验证码登录失败（QQ ${caller}，${maskMobile(mobile)}）：${msg}`);
          return replyAsCard(ctx, fail(`库街区登录失败：${msg}\n如果提示验证码过期或错误，请重新获取验证码后再发 /${cmdLabel} <新验证码>。${recallNote}`), {
            title: '库街区登录失败',
            subtitle: maskMobile(mobile),
            tone: 'error'
          });
        }
      }
      if (action === 'sign') {
        const res = await signTool.execute(ctx, {});
        return replyAsCard(ctx, res, { title: '库街区签到提示', tone: res.isError ? 'error' : 'info', note: '库街区签到' });
      }
      if (action === 'autosign') {
        const caller = callerId(ctx, {});
        const entry = caller ? getUser(caller) : null;
        if (!entry) {
          return replyAsCard(ctx, fail('你还没登录库街区账号，请先发送 /库街区登录 <手机号> 登录（登录后默认开启每天 00:01 自动签到）。'), {
            title: '库街区自动签到',
            tone: 'warn'
          });
        }
        const t = formatAutoSignTime(settings.autoSignTime);
        if (/^(?:开|开启|启用|on|true|1)$/i.test(rawArgs)) {
          updateUserMeta(caller, { autoSignOff: false });
          return replyAsCard(ctx, ok(`已为 QQ ${caller} 开启每日自动签到！\n每天 ${t} 会自动签到你库街区账号下的所有游戏${settings.communitySign !== false ? '与社区' : ''}。\n※ 如需立即签今天，直接发 /库街区签到。`), {
            title: '每日自动签到已开启',
            subtitle: `每天 ${t}`,
            tone: 'success'
          });
        }
        if (/^(?:关|关闭|停用|暂停|off|false|0)$/i.test(rawArgs)) {
          updateUserMeta(caller, { autoSignOff: true });
          return replyAsCard(ctx, ok(`已为 QQ ${caller} 关闭每日自动签到。\n之后不再自动执行，随时发 /库街区自动签到 开 即可恢复。`), {
            title: '每日自动签到已关闭',
            tone: 'warn'
          });
        }
        const lines = [
          autoSignLineForUser(entry, settings),
          entry.lastAutoSignDate
            ? `最近一次签到：${entry.lastAutoSignDate}（${entry.lastAutoSignResult === 'ok' ? '成功' : '有失败'}${entry.lastAutoSignSummary ? ` · ${entry.lastAutoSignSummary}` : ''}）`
            : '最近一次签到：暂无记录（可发 /库街区签到 立即测试）',
          '• /库街区自动签到 开 — 开启本人每日自动签到',
          '• /库街区自动签到 关 — 暂停本人每日自动签到'
        ];
        return replyAsCard(ctx, ok(lines.join('\n')), {
          title: '库街区自动签到设置',
          subtitle: `定时 ${t}`,
          tone: 'info'
        });
      }
      if (action === 'bind') {
        if (!rawArgs) {
          return replyAsCard(ctx, ok('推荐直接发 /库街区登录 <手机号> 用短信验证码登录；如果你已有 token，也可私聊发 /库街区绑定 <token>。'), {
            title: '库街区绑定提示',
            tone: 'info'
          });
        }
        const caller = callerId(ctx, {});
        if (caller) {
          await scrubAndMaybeRecallLoginMsg(ctx, caller, route.raw, '/库街区绑定 [已隐藏]', { autoRecall: settings.autoRecallLoginMsg !== false });
        }
        const res = await bindTool.execute(ctx, { token: rawArgs });
        return replyAsCard(ctx, res, { title: res.isError ? '库街区绑定失败' : '库街区绑定成功', tone: 'success' });
      }
      if (action === 'status') {
        const maybeQq = rawArgs ? extractQqFromArg(rawArgs) : '';
        const res = await whoamiTool.execute(ctx, rawArgs ? { qq: maybeQq || rawArgs } : {});
        return replyAsCard(ctx, res, { title: '库街区绑定状态', tone: 'info', note: '库街区状态' });
      }
      if (action === 'unbind') {
        if (!rawArgs) {
          const res = await unbindTool.execute(ctx, {});
          return replyAsCard(ctx, res, { title: '库街区账号解绑', tone: 'success', note: '库街区解绑' });
        }
        const maybeQq = extractQqFromArg(rawArgs);
        if (!maybeQq) {
          return replyAsCard(ctx, fail('用法：/库街区解绑（解绑自己），主人也可发 /库街区解绑 <QQ号>。'), {
            title: '解绑格式提示',
            tone: 'warn'
          });
        }
        const res = await unbindTool.execute(ctx, { qq: maybeQq, admin: ctx?.isOwner === true });
        return replyAsCard(ctx, res, { title: '库街区账号解绑', tone: 'success', note: '库街区解绑' });
      }
      if (action === 'diagnose') {
        const res = await diagnoseTool.execute(ctx, {});
        return replyAsCard(ctx, res, { title: '库街区连通性自检', tone: 'info', note: '库街区自检' });
      }
      if (action === 'reset_cache') {
        const res = await resetCacheTool.execute(ctx, {});
        return replyAsCard(ctx, res, { title: '清除库街区缓存', tone: 'success', note: '清除缓存' });
      }
      if (action === 'query_other') {
        const { target, rest } = splitFirstTargetArg(rawArgs);
        if (!target) {
          return replyAsCard(ctx, ok('用法：/鸣潮查 <QQ号或群名片> [角色名]\n例如：/鸣潮查 小明 或 /鸣潮查 小明 今汐'), {
            title: '查询群友面板用法',
            tone: 'info'
          });
        }
        const res = /^(?:角色列表|账号列表|账号|列表)$/i.test(rest)
          ? await queryTool.execute(ctx, { target, list_roles: true })
          : await queryTool.execute(ctx, rest ? { target, character: rest } : { target });
        return replyAsCard(ctx, res, { title: '鸣潮查询提示', tone: 'warn' });
      }
      // action === 'query'（默认：/鸣潮、/库街区、/鸣潮练度、/库街区查询）
      if (!rawArgs) {
        const res = await queryTool.execute(ctx, {});
        return replyAsCard(ctx, res, { title: '鸣潮查询提示', tone: 'warn' });
      }
      if (/^(?:帮助|help|菜单|用法)$/i.test(rawArgs)) {
        return replyAsCard(ctx, ok(formatHelpText(settings)), {
          title: '库街区 / 鸣潮口令帮助',
          subtitle: '0-token 指令直达',
          tone: 'info',
          note: '库街区帮助'
        });
      }
      if (/^(?:角色列表|账号列表|账号|列表)$/i.test(rawArgs)) {
        const res = await queryTool.execute(ctx, { list_roles: true });
        return replyAsCard(ctx, res, { title: '鸣潮账号列表提示', tone: 'warn' });
      }
      const parsed = splitFirstTargetArg(rawArgs);
      if (parsed.isExplicitQq) {
        const res = /^(?:角色列表|账号列表|账号|列表)$/i.test(parsed.rest)
          ? await queryTool.execute(ctx, { target: parsed.target, list_roles: true })
          : await queryTool.execute(ctx, parsed.rest ? { target: parsed.target, character: parsed.rest } : { target: parsed.target });
        return replyAsCard(ctx, res, { title: '鸣潮查询提示', tone: 'warn' });
      }
      const res = await queryTool.execute(ctx, { character: rawArgs });
      return replyAsCard(ctx, res, { title: '鸣潮查询提示', tone: 'warn' });
    }
  });

  // ── 每日定时自动签到调度器（默认 00:01，启动后 15 秒补签一次，每分钟巡检）──
  async function checkAutoSign(reason = 'tick') {
    if (autoSignRunning) return;
    if (typeof api?.isSkillActive === 'function' && !api.isSkillActive('kurobbs-query')) return;
    const settings = readSettings();
    if (settings.autoSign === false) return;
    const now = new Date();
    const targetMins = parseAutoSignMinutes(settings.autoSignTime);
    const nowMins = now.getHours() * 60 + now.getMinutes();
    if (nowMins < targetMins) return;

    const today = todayKey(now);
    const users = listUsers();
    const due = users.filter((u) => {
      if (u.autoSignOff) return false;
      if (u.lastAutoSignDate === today) return false; // 今天已成功或已尝试失败，不再刷接口
      return true;
    });
    if (!due.length) return;

    autoSignRunning = true;
    try {
      log(`[自动签到] 触发（${reason}，${today} ${formatAutoSignTime(settings.autoSignTime)}），待签 ${due.length} 个账号`);
      for (let i = 0; i < due.length; i++) {
        const qq = due[i].qq;
        // 每次执行前重读磁盘状态，防止多开实例重复签到
        const fresh = getUser(qq);
        if (!fresh || fresh.autoSignOff || fresh.lastAutoSignDate === today) continue;
        try {
          const r = await signAccount(qq, fresh, settings);
          log(`[自动签到] QQ ${qq}（${r.accountName}）完成：${r.items.map((x) => `${x.title}=${x.badge}`).join('，') || '无绑定游戏'}`);
        } catch (err) {
          warn(`[自动签到] QQ ${qq} 异常：${redact(short(err), fresh.token, fresh.devCode)}`);
          updateUserMeta(qq, {
            lastAutoSignDate: today,
            lastAutoSignResult: 'fail',
            lastAutoSignSummary: short(err).slice(0, 80),
            lastAutoSignAt: Date.now()
          });
        }
        if (i < due.length - 1) {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    } finally {
      autoSignRunning = false;
    }
  }

  function startAutoSign() {
    stopAutoSign();
    const g = globalThis;
    g.__kurobbsAutoSignTimer = setInterval(() => {
      checkAutoSign('tick').catch((e) => warn(`[自动签到] 定时检查异常：${short(e)}`));
    }, 60_000);
    g.__kurobbsAutoSignTimer.unref?.();
    // 启动/热重载 15 秒后做一次补签检查（防电脑 00:01 休眠错过）
    g.__kurobbsAutoSignStartup = setTimeout(() => {
      checkAutoSign('startup').catch((e) => warn(`[自动签到] 启动补签异常：${short(e)}`));
    }, 15_000);
    g.__kurobbsAutoSignStartup.unref?.();
  }

  registeredAutoSignCheck = checkAutoSign;
  startAutoSign();
  log(`绑定与自动签到已就绪（当前已绑定 ${listUsers().length} 人，定时 ${formatAutoSignTime(readSettings().autoSignTime)}）`);
}

function stopAutoSign() {
  const g = globalThis;
  if (g.__kurobbsAutoSignTimer) { clearInterval(g.__kurobbsAutoSignTimer); g.__kurobbsAutoSignTimer = null; }
  if (g.__kurobbsAutoSignStartup) { clearTimeout(g.__kurobbsAutoSignStartup); g.__kurobbsAutoSignStartup = null; }
}

/**
 * 动态提示词片段：本轮群里出现疑似 token 时，临时补一条提醒。
 *
 * ⚠️ 为什么不用 before-context 钩子：`skillManager.runHook()` 执行完就
 *    **把返回值丢掉了**（orchestrator 里 `await skillManager.runHook(...)` 不接结果），
 *    所以钩子里 `return { notices: [...] }` 是**无效**的——写了也不会出现在提示词里。
 *    而 `promptSections(context)` 的返回值是被真正合并进提示词的（manager 会收集），
 *    所以注入提醒必须走这里。
 *
 * 判断与提示只针对**本批消息**，不记录、不回显那一串疑似 token。
 */
export function promptSections(context = {}) {
  try {
    if (String(context?.kind) !== 'group') return [];
    const entries = Array.isArray(context?.triggerEntries) ? context.triggerEntries : [];
    if (!entries.some((e) => looksLikeToken(e?.text || e?.raw || ''))) return [];
    warn('群里出现疑似库街区 token 的长串，已注入一条安全提醒（原值未记录）');
    return [{
      id: 'kurobbs-token-warning',
      title: '安全提醒',
      priority: 90,     // 安全相关，排在同技能普通片段之上（上限 99）
      content: '本轮群里有人贴了一串很长的字符，**很像库街区的 token**。'
        + 'token 等于账号凭据：请用一句话提醒他「这种 token 别在群里发，建议撤回」，'
        + '并告诉他正确的绑定方式是**私聊机器人**发「绑定库街区 <token>」，'
        + '或者去库街区重新登录让旧 token 失效。'
        + '你自己**绝对不要复述**那串字符的任何部分。'
    }];
  } catch (error) {
    warn(`token 提醒片段生成失败（已忽略）：${short(error)}`);
    return [];
  }
}

/**
 * 自检：**必须同步**（可用性判定走同步调用链）。
 *
 * ── 这里必须恒返回"可用"，这是个刻意的决定 ─────────────────────────────────
 * 本项目里 Skill 一旦判定 available=false，它注册的**所有工具都会从模型列表里
 * 消失**（见 tool-registry 的 getAbility 第 2 步）。而这个技能的功能入口就是
 * 「绑定 token」这个工具本身 —— 如果"没人绑定"就判不可用，就会出现死锁：
 *
 *     没人绑定 → 技能不可用 → 绑定工具看不见 → 永远没人能绑定
 *
 * （实测确实如此：加载后 available=false，`bind` 工具压根不出现在工具列表里。）
 *
 * 所以判断依赖只放到**执行时**：谁没绑 token，查询工具会返回一句可操作的话
 * （"把「绑定库街区 <token>」发给我"），而不是让整个技能消失。
 * 可用性判定本身也不该发网络请求 —— 会把同步调用链卡死。
 */
export function available(context = {}) {
  void context;
  return { ok: true };
}

export const dispose = () => {
  stopAutoSign();
  clearBAtCache();
  pendingSmsLogins.clear();
  accountsCache.clear();
};

// ══════════════════════════════════════════════════════════════════════════
// 配置
// ══════════════════════════════════════════════════════════════════════════

function readSettings() {
  const c = cfg() || {};
  return {
    commandRoutes: c.commandRoutes ?? '',
    autoSign: c.autoSign !== false,
    autoSignTime: String(c.autoSignTime || '00:01').trim() || '00:01',
    communitySign: c.communitySign !== false,
    allowGroupLogin: c.allowGroupLogin !== false,
    autoRecallLoginMsg: c.autoRecallLoginMsg !== false,
    allowOthersQuery: c.allowOthersQuery !== false,
    // 兼容旧配置（不在新版 UI 暴露，但若旧配置里填过仍保留读取）
    token: String(c.token ?? '').trim(),
    devCode: String(c.devCode ?? '').trim(),
    did: String(c.did ?? '').trim(),
    baseUrl: String(c.baseUrl ?? '').trim(),
    defaultRole: String(c.defaultRole ?? '').trim(),
    useOwnerTokenForUnbound: c.useOwnerTokenForUnbound === true,
    maxRoster: clampNum(c.maxRoster, 1, 200, 24),
    includeExplore: c.includeExplore !== false,
    timeoutMs: clampNum(c.timeoutMs, 5000, 120000, 20000)
  };
}

// ══════════════════════════════════════════════════════════════════════════
// 接口 → 归一化数据
// ══════════════════════════════════════════════════════════════════════════

/** 账号级角色列表（gamer/role/list，失败则退到 user/role/findRoleList；默认内存缓存 10 分钟提速） */
async function fetchAccounts(base, settings, { useCache = true } = {}) {
  const token = String(base?.token || '');
  const cacheKey = `${token.length}_${token.slice(-8)}:${base?.gameId ?? GAME_ID}`;
  if (useCache) {
    const hit = accountsCache.get(cacheKey);
    if (hit && Date.now() - hit.at < ACCOUNTS_CACHE_TTL_MS) return hit.accounts;
  }
  let data;
  try {
    data = await callApi('roleList', base);
  } catch (error) {
    if (isTokenError(null, error?.message)) throw error;
    warn(`账号角色主接口失败（${short(error)}），改用备用接口`);
    data = await callApi('roleListAlt', base);
  }
  const list = Array.isArray(data) ? data : (data?.list || data?.roleList || []);
  const accounts = list.map((raw) => ({
    roleId: str(pick(raw, 'roleId', 'role_id', 'id')),
    serverId: str(pick(raw, 'serverId', 'server_id')),
    userId: str(pick(raw, 'userId', 'user_id', 'uid')),
    name: str(pick(raw, 'roleName', 'role_name', 'name')) || '未命名角色',
    level: num(pick(raw, 'gameLevel', 'game_level', 'level')),
    serverName: str(pick(raw, 'serverName', 'server_name')),
    isDefault: pick(raw, 'isDefault', 'is_default') === true,
    gameId: num(pick(raw, 'gameId', 'game_id'))
  })).filter((a) => a.roleId && a.serverId);

  if (list.length && !accounts.length) {
    // 拿到列表却一条都过不了校验 = 字段名变了。必须报出来，不能静默返回空。
    warn(`账号角色列表拿到 ${list.length} 条，但没有一条能取出 roleId/serverId。`
      + `实际字段：${Object.keys(list[0] || {}).join(', ')}`);
  }
  void settings;
  if (accounts.length) accountsCache.set(cacheKey, { accounts, at: Date.now() });
  return accounts;
}

/**
 * 账号下「拥有的可玩角色」列表。
 * 响应形如 { roleList: [...], showToGuest: bool }，roleList[].roleId 是**角色的 id**。
 */
async function fetchRoster(auth, warnings) {
  const data = await callApi('roleData', {
    ...auth,
    params: { gameId: GAME_ID, roleId: auth.roleId, serverId: auth.serverId }
  });
  const list = (Array.isArray(data?.roleList) ? data.roleList : null)
    || (Array.isArray(data?.list) ? data.list : null)
    || (Array.isArray(data) ? data : []);
  if (!list.length) {
    warnings.push('角色总览接口返回空（该账号可能没有公开角色数据）');
    return null;
  }
  const characters = list.slice(0, MAX_ROSTER_FETCH).map((raw) => ({
    id: str(pick(raw, 'roleId', 'role_id', 'id')),
    name: str(pick(raw, 'roleName', 'role_name', 'name')) || '？',
    level: num(pick(raw, 'level', 'roleLevel')),
    breach: num(pick(raw, 'breach', 'breakthrough')),
    star: num(pick(raw, 'starLevel', 'star', 'quality')),
    attribute: str(pick(raw, 'attributeName', 'attribute')),
    weaponType: str(pick(raw, 'weaponTypeName', 'weaponType'))
  })).filter((c) => c.name !== '？');
  // 练满的排前面，同等级按星级
  characters.sort((a, b) => (b.level || 0) - (a.level || 0) || (b.star || 0) - (a.star || 0));
  return { characters };
}

/**
 * 单个角色的练度详情。
 * ⚠️ getRoleDetail 要两个 id：roleId=账号的（auth 里），id=角色的（这里传 characterId）。
 */
async function fetchCharacterDetail(auth, target) {
  const data = await callApi('roleDetail', {
    ...auth,
    params: {
      gameId: GAME_ID,
      roleId: auth.roleId,
      serverId: auth.serverId,
      characterId: target.id
    }
  });
  // 风控：触发极验时 data 里会带 geeTest，此时没有真实数据
  if (data?.geeTest) {
    throw new Error('库街区要求人机验证（极验），暂无法查询。稍后再试，'
      + '或在库街区 App 里打开一次数据终端页面。');
  }
  return normalizeDetail(data, target);
}

/** 练度详情归一化（字段名全部来自 Haiyu 的 GamerRoilDetily 模型） */
function normalizeDetail(data, target) {
  const role = data?.role || {};
  const chainList = Array.isArray(data?.chainList) ? data.chainList : [];
  const weaponData = data?.weaponData || {};
  const weapon = weaponData.weapon || {};
  const skillList = Array.isArray(data?.skillList) ? data.skillList : [];
  const phantomData = data?.phantomData || {};
  const echoes = Array.isArray(phantomData.equipPhantomList) ? phantomData.equipPhantomList : [];

  return {
    name: str(pick(role, 'roleName', 'name')) || target.name,
    level: num(pick(role, 'level')) ?? num(data?.level) ?? target.level ?? undefined,
    star: num(pick(role, 'starLevel')) ?? target.star ?? undefined,
    chainTotal: chainList.length || 6,
    chainUnlocked: chainList.filter((c) => c?.unlocked === true).length,
    weapon: {
      name: str(pick(weapon, 'weaponName', 'name')),
      level: num(pick(weaponData, 'level', 'weaponLevel')),
      // resonLevel = 精炼等级（共鸣链）
      rank: num(pick(weaponData, 'resonLevel', 'resonanceLevel', 'refine')),
      star: num(pick(weapon, 'weaponStarLevel', 'starLevel'))
    },
    skills: skillList.map((s) => ({
      name: str(pick(s?.skill, 'name', 'skillName')) || '技能',
      level: num(pick(s, 'level')),
      kind: num(pick(s?.skill, 'type'))
    })).filter((s) => s.name),
    echoes: echoes.slice(0, 5).map((e) => {
      const main = Array.isArray(e?.mainProps) ? e.mainProps[0] : null;
      return {
        cost: num(pick(e, 'cost')),
        level: num(pick(e, 'level')),
        main: str(pick(main, 'attributeName', 'name')),
        mainValue: str(pick(main, 'attributeValue', 'value'))
      };
    }),
    bindCount: echoes.length
  };
}

/**
 * 探索度归一化。
 * 结构：exploreList[]（每个国家一条）
 *   → country.countryName + countryProgress(字符串百分比，如 "18.40")
 *   → areaInfoList[].areaName + areaProgress(数字百分比，如 11)
 * 注意两者类型不一致：一个字符串一个小数，都要按「0~100 的百分数」解析。
 */
async function fetchExplore(auth, warnings) {
  const data = await callApi('explore', {
    ...auth,
    params: { gameId: GAME_ID, roleId: auth.roleId, serverId: auth.serverId }
  });
  const list = Array.isArray(data?.exploreList) ? data.exploreList
    : (Array.isArray(data) ? data : []);
  const countries = [];
  const regions = [];
  for (const item of list) {
    const countryName = str(pick(item?.country, 'countryName', 'name'));
    const cp = parsePercent(pick(item, 'countryProgress', 'progress'));
    if (countryName) countries.push({ name: countryName, percent: cp });
    const areas = Array.isArray(item?.areaInfoList) ? item.areaInfoList : [];
    for (const a of areas) {
      const name = str(pick(a, 'areaName', 'name'));
      if (!name) continue;
      regions.push({ name, percent: parsePercent(pick(a, 'areaProgress', 'progress')) });
    }
  }
  if (!regions.length && !countries.length) {
    warnings.push('探索度接口返回空（可能该账号未开启数据展示）');
    return null;
  }
  // 地区很多（几十个），按探索度从高到低排，图上只看前若干个最直观
  regions.sort((a, b) => b.percent - a.percent);
  const valid = regions.filter((r) => r.percent > 0);
  const totalPercent = valid.length
    ? valid.reduce((a, r) => a + r.percent, 0) / valid.length
    : 0;
  return { countries, regions, totalPercent };
}

// ══════════════════════════════════════════════════════════════════════════
// 发送与会话回执
// ══════════════════════════════════════════════════════════════════════════

async function sendCard(ctx, png, note) {
  if (typeof ctx?.sender?.sendImage !== 'function' || !ctx?.chatKey) {
    return { ok: false, error: '当前会话没有可用的图片发送器，无法发图。' };
  }
  const file = saveImage(png, 'kurobbs');
  try {
    // file 优先（协议端自己读盘，body 极小）；dataUrl 作为协议端不同机时的回退
    await ctx.sender.sendImage(
      ctx.chatKey,
      { file, buffer: png, dataUrl: `base64://${png.toString('base64')}` },
      { note }
    );
  } catch (error) {
    return { ok: false, error: `图片发送失败：${short(error)}（图已存本地：${file}）` };
  }
  ctx.session?.sent?.push({
    type: 'image',
    text: `[图片:${note}]`,
    at: new Date().toLocaleTimeString('zh-CN', { hour12: false })
  });
  try { ctx.emit?.('session-update', ctx.session?.id); } catch { /* 上报失败不影响已发的图 */ }
  return { ok: true };
}

/**
 * 把图上的关键数值写成一条「自己发过的消息」进会话。
 *
 * 为什么需要它：模型**看不到**图片内容。不上报的话，群友追问「今汐几命」时
 * 模型只能瞎猜（这类幻觉比"不知道"更糟）。写进 session.sent 之后，
 * 后续轮次的提示词里就有这些数字了。
 */
function pushSummary(ctx, summary) {
  try {
    const text = `[库街区查询结果] ${summary.replace(/\n/g, ' / ')}`.slice(0, 700);
    ctx.session?.sent?.push({
      type: 'text',
      text,
      at: new Date().toLocaleTimeString('zh-CN', { hour12: false })
    });
    ctx.emit?.('session-update', ctx.session?.id);
  } catch { /* 回执失败不影响已发的图 */ }
}

function summarize(account, roster, detail, explore, warnings) {
  const parts = [];
  parts.push(`账号「${account.name}」${account.level != null ? `（账号等级 Lv.${account.level}）` : ''}`);
  const chars = roster?.characters || [];
  if (chars.length) {
    const top = chars.slice(0, 8).map((c) => `${c.name} Lv.${c.level ?? '?'}${c.star ? ` ${c.star}★` : ''}`);
    parts.push(`拥有角色 ${chars.length} 名，图上显示：${top.join('；')}${chars.length > 8 ? ' 等' : ''}`);
  }
  if (detail) {
    const bits = [`${detail.name} Lv.${detail.level ?? '?'}`];
    if (detail.chainUnlocked != null) bits.push(`共鸣链 ${detail.chainUnlocked}/${detail.chainTotal}`);
    if (detail.weapon?.name) {
      bits.push(`武器 ${detail.weapon.name}${detail.weapon.level != null ? ` Lv.${detail.weapon.level}` : ''}`
        + `${detail.weapon.rank != null ? ` 精${detail.weapon.rank}` : ''}`);
    }
    if (detail.skills?.length) {
      bits.push(`技能 ${detail.skills.slice(0, 5).map((s) => `${s.name}${s.level ?? '?'}`).join(' ')}`);
    }
    if (detail.bindCount) bits.push(`声骸 ${detail.bindCount} 件`);
    parts.push(bits.join('，'));
  }
  const regions = explore?.regions || [];
  if (regions.length) {
    parts.push(`地图探索度：${regions.slice(0, 8).map((r) => `${r.name} ${Math.round(r.percent * 100)}%`).join('、')}`
      + `${regions.length > 8 ? ' 等' : ''}`);
  }
  if (warnings.length) parts.push(`未能取到：${warnings.join('；')}`);
  parts.push('（以上数字来自接口，已渲染成图片发到会话；不要编造图中没有的数值。）');
  return parts.join('\n');
}

// ══════════════════════════════════════════════════════════════════════════
// 挑选与杂项
// ══════════════════════════════════════════════════════════════════════════

/** 挑账号角色：显式传的 role → 设置默认 → isDefault → 第一个 */
function chooseAccount(accounts, want, fallback) {
  const describe = () => accounts
    .map((r, i) => `${i + 1}.${r.name}${r.level != null ? `(Lv.${r.level})` : ''}`)
    .join('  ');
  const match = (needle) => {
    const s = String(needle || '').trim();
    if (!s) return null;
    if (/^\d+$/.test(s)) {
      const idx = Number(s) - 1;
      if (idx >= 0 && idx < accounts.length) return accounts[idx];
    }
    const lower = s.toLowerCase();
    return accounts.find((r) => r.name.toLowerCase() === lower)
      || accounts.find((r) => r.name.toLowerCase().includes(lower))
      || accounts.find((r) => r.roleId === s)
      || null;
  };
  if (want) {
    const hit = match(want);
    if (hit) return { account: hit };
    return { error: `账号下没有叫「${want}」的角色。可选：${describe()}（让群友说名字或序号。）` };
  }
  if (fallback) {
    const hit = match(fallback);
    if (hit) return { account: hit };
  }
  return { account: accounts.find((r) => r.isDefault) || accounts[0] };
}

/** 在拥有的角色里按名字/序号找目标（找不到返回 null，由调用方给可操作提示） */
function findCharacter(characters, want) {
  const s = String(want || '').trim();
  if (!s || !characters.length) return null;
  const lower = s.toLowerCase();
  return characters.find((c) => c.name.toLowerCase() === lower)
    || characters.find((c) => c.name.toLowerCase().includes(lower))
    || characters.find((c) => String(c.id) === s)
    || null;
}

async function safe(fn, label, warnings) {
  try {
    const r = await fn();
    if (r == null) return null;      // 具体原因由 fn 自己 warning
    return r;
  } catch (error) {
    warnings.push(`${label}查询失败：${short(error)}`);
    return null;
  }
}

/**
 * 百分比解析：接口这里**类型不一致** ——
 *   countryProgress 是字符串百分数（"18.40"）
 *   areaProgress 是数字百分数（11）
 * 所以统一解释为「0~100 的百分数」，再除以 100 归一化。
 */
function parsePercent(v) {
  const n = Number(String(v ?? '').replace('%', '').trim());
  if (!Number.isFinite(n)) return 0;
  return clampNum(n / 100, 0, 1, 0);
}

function str(v) {
  return v == null ? '' : String(v).trim();
}

function num(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function nowText() {
  return new Date().toLocaleString('zh-CN', { hour12: false });
}

function short(error) {
  return String(error?.message || error || '未知错误').slice(0, 200);
}

const ok = (content) => ({ content: String(content), isError: false });
const okCard = (content) => ({ content: String(content), isError: false, _cardSent: true });
const fail = (content) => ({ content: String(content), isError: true });

// 供测试/排障引用（不要删：导出点被桩测试用来核对路径表）
export { ENDPOINTS, parseDataField, looksLikeToken };
