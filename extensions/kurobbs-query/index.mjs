import {
  initCore,
  updateCoreConfig,
  dispatchCoreAction,
  runAutoSignTick,
  getStatusSnapshot,
  renderSampleCard,
  looksLikeToken,
} from './core.mjs';
import {
  isLoopbackHttpUrl,
  callOneBot,
  sendOneBotImage,
  sendOneBotText,
  testOneBotConnection,
} from './adapter-onebot.mjs';

const FAST_BUDGET_MS = 1800;

const BUILTIN_COMMAND_MAP = Object.freeze({
  库街区帮助: 'help',
  鸣潮帮助: 'help',
  库街区绑定状态: 'status',
  库街区状态: 'status',
  鸣潮状态: 'status',
  库街区登录: 'login',
  库街区登陆: 'login',
  鸣潮登录: 'login',
  鸣潮登陆: 'login',
  库街区绑定: 'bind',
  鸣潮绑定: 'bind',
  库街区自动签到: 'autosign',
  鸣潮自动签到: 'autosign',
  库街区签到: 'sign',
  鸣潮签到: 'sign',
  战双签到: 'sign',
  库街区解绑: 'unbind',
  库街区退出: 'unbind',
  鸣潮解绑: 'unbind',
  库街区自检: 'diagnose',
  库街区诊断: 'diagnose',
  库街区清缓存: 'reset_cache',
  库街区查: 'query_other',
  鸣潮查: 'query_other',
  库街区查询: 'query',
  鸣潮练度: 'query',
  库街区: 'query',
  鸣潮: 'query',
});

const CUSTOM_ACTION_ALIASES = Object.freeze({
  login: 'login', 登录: 'login', 手机验证码登录: 'login',
  sign: 'sign', 签到: 'sign', 全游戏每日签到: 'sign',
  autosign: 'autosign', 自动签到: 'autosign',
  query: 'query', 查询: 'query', 鸣潮: 'query', 练度: 'query',
  query_other: 'query_other', 查群友: 'query_other', 鸣潮查: 'query_other',
  status: 'status', 状态: 'status', 绑定状态: 'status',
  unbind: 'unbind', 解绑: 'unbind', 退出: 'unbind',
  diagnose: 'diagnose', 自检: 'diagnose', 诊断: 'diagnose',
  reset_cache: 'reset_cache', 清缓存: 'reset_cache',
  help: 'help', 帮助: 'help',
  bind: 'bind', 绑定: 'bind',
});

function parseCustomCommands(raw) {
  const out = new Map();
  const s = String(raw || '').trim();
  if (!s) return out;
  for (const piece of s.split(/\r?\n|[;；]/)) {
    const line = piece.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([^=＝:：→]+?)\s*[=＝:：→]\s*(.+)$/);
    if (!m) continue;
    const cmd = m[1].trim().replace(/^[/／]+/, '').split(/\s+/)[0];
    const tgtRaw = m[2].trim();
    const action = CUSTOM_ACTION_ALIASES[tgtRaw] || CUSTOM_ACTION_ALIASES[tgtRaw.toLowerCase()];
    if (cmd && action) out.set(cmd, action);
  }
  return out;
}

function buildCoreContext(ctx, config) {
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const onebotReady = isLoopbackHttpUrl(onebotUrl);
  const canSendImage = config?.enableImageCard !== false && onebotReady && Boolean(ctx?.sessionKey);

  return {
    sessionKey: ctx?.sessionKey || '',
    chatKey: ctx?.sessionKey || '',
    kind: ctx?.kind || '',
    id: ctx?.id ?? '',
    chatId: ctx?.id ?? '',
    userId: ctx?.userId ?? '',
    senderId: String(ctx?.userId ?? ''),
    isOwner: ctx?.isOwner === true,
    messageId: ctx?.messageId ?? ctx?.message_id ?? null,
    getGroupMembers: typeof ctx?.getGroupMembers === 'function' ? ctx.getGroupMembers : undefined,
    config,
    sender: canSendImage
      ? {
          sendImage: async (chatKey, { file, buffer }) => {
            return await sendOneBotImage({
              onebotHttpUrl: onebotUrl,
              accessToken: onebotToken,
              sessionKey: chatKey,
              filePath: file,
              buffer,
            });
          },
        }
      : null,
    onebot: onebotReady
      ? {
          call: (action, payload) => callOneBot(onebotUrl, onebotToken, action, payload, 10_000),
        }
      : null,
  };
}

function replyTextOf(result) {
  if (!result || typeof result !== 'object') return '';
  if (result._cardSent) return '';
  if (typeof result._directText === 'string') return result._directText;
  return String(result.content || '').trim();
}

async function executeWithSandboxBudget(ctx, action, argsStr, cmdLabel) {
  const config = ctx?.config || {};
  initCore({
    config,
    log: (m) => ctx?.log?.(`[kurobbs-query] ${m}`),
    warn: (m) => ctx?.log?.(`[kurobbs-query] WARN: ${m}`),
  });
  updateCoreConfig(config);

  const coreCtx = buildCoreContext(ctx, config);
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const canAsyncSend = isLoopbackHttpUrl(onebotUrl) && Boolean(ctx?.sessionKey);

  let settledBeforeBudget = false;
  const jobPromise = dispatchCoreAction(coreCtx, action, argsStr, cmdLabel, ctx?.rawText || ctx?.text || '')
    .catch((err) => ({ content: `库街区命令执行出错：${err?.message ?? err}`, isError: true }));

  if (!canAsyncSend) {
    const res = await jobPromise;
    return {
      handled: true,
      block: true,
      recordToHistory: false,
      recordUserMessage: false,
      reply: replyTextOf(res),
    };
  }

  const raced = await Promise.race([
    jobPromise.then((res) => ({ done: true, res })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), FAST_BUDGET_MS)),
  ]);

  if (raced.done) {
    settledBeforeBudget = true;
    return {
      handled: true,
      block: true,
      recordToHistory: false,
      recordUserMessage: false,
      reply: replyTextOf(raced.res),
    };
  }

  void jobPromise.then(async (res) => {
    if (settledBeforeBudget) return;
    const text = replyTextOf(res);
    if (text) {
      try {
        await sendOneBotText({
          onebotHttpUrl: onebotUrl,
          accessToken: onebotToken,
          sessionKey: ctx.sessionKey,
          text,
        });
      } catch (err) {
        ctx?.log?.(`[kurobbs-query] 后台回发文本失败: ${err?.message ?? err}`);
      }
    }
  }).catch(() => {});

  return {
    handled: true,
    block: true,
    recordToHistory: false,
    recordUserMessage: false,
    reply: '',
  };
}

function matchNaturalTrigger(ctx) {
  const config = ctx?.config || {};
  if (config.enableNaturalTrigger === false) return null;
  const raw = String(ctx?.text || '').trim();
  if (!raw || raw.startsWith('/')) return null;

  const isPrivate = ctx?.kind === 'private';
  const mentionedSelf = Array.isArray(ctx?.mentions) && ctx.mentions.some((m) => m?.isSelf === true);
  const text = raw.replace(/^@\S+\s*/g, '').trim();
  if (!text) return null;

  const hasKeyword = /库街区|鸣潮|战双/.test(text);
  if (!isPrivate && !mentionedSelf && !hasKeyword) return null;

  if (/^(?:库街区|鸣潮)(?:帮助|怎么用|有哪些命令|命令|菜单)$/.test(text)) {
    return { action: 'help', args: '', cmd: '库街区帮助' };
  }
  if (/^(?:帮我)?(?:库街区|鸣潮|战双)签到$/.test(text)) {
    return { action: 'sign', args: '', cmd: '库街区签到' };
  }
  if (/^(?:查一下|看看|看下)?我的?(?:鸣潮|库街区)(?:练度|面板|探索度|角色)?$/.test(text)) {
    return { action: 'query', args: '', cmd: '鸣潮' };
  }
  const mChar = text.match(/^(?:查一下|看看)?(?:我的)?鸣潮(?:练度|面板)?\s+([\u4e00-\u9fa5A-Za-z0-9·]{1,16})$/);
  if (mChar) {
    return { action: 'query', args: mChar[1].trim(), cmd: '鸣潮' };
  }
  return null;
}

const staticCommands = Object.fromEntries(
  Object.entries(BUILTIN_COMMAND_MAP).map(([name, action]) => [
    `/${name}`,
    async (ctx) => executeWithSandboxBudget(ctx, action, ctx?.args || '', name),
  ]),
);

export default {
  id: 'kurobbs-query',
  name: '库街区查询与签到',
  version: '1.6.0',
  description: '《鸣潮》库街区练度查询（角色总览 / 单角色详情 / 地图探索度）+ 全游戏每日签到（鸣潮、战双帕弥什等）与社区打卡。支持多用户独立绑定、每天 00:01 自动签到、纯 JS 零依赖 PNG 卡片渲染、DPAPI 加密凭据落盘与本机 OneBot HTTP 发图。',
  module: 'daily',
  menuGroup: '游戏查询',
  capabilities: ['network', 'filesystem', 'process', 'onebot'],

  settings: [
    {
      key: 'onebotHttpUrl',
      label: '本机 OneBot HTTP 地址（用于发卡片图与自动撤回）',
      type: 'string',
      default: 'http://127.0.0.1:3002',
      description: '仅允许本机回环地址（127.0.0.1 / localhost），用于发送 PNG 报告卡、后台异步回发与群聊登录消息自动撤回。',
    },
    {
      key: 'onebotAccessToken',
      label: 'OneBot HTTP Access Token（可选）',
      type: 'string',
      secret: true,
      default: '',
      description: '若 SnowLuma / NapCat 的 HTTP 接口启用了鉴权 Token，请填在此处（加密隐藏保存）。',
    },
    {
      key: 'enableImageCard',
      label: '启用纯 JS 卡片渲染发图',
      type: 'boolean',
      default: true,
      description: '内置纯 JS TrueType 渲染引擎生成高清深色 PNG 报告卡；关闭或渲染失败时自动退回纯文本。',
    },
    {
      key: 'fontPath',
      label: '自定义 TrueType 中文字体路径（留空自动读取系统字体）',
      type: 'string',
      default: '',
      description: '留空自动使用系统自带黑体 / 微软雅黑等 TrueType 字体；可按需指定 .ttf / .ttc 路径。',
    },
    {
      key: 'autoSign',
      label: '每天自动签到（全局开关）',
      type: 'boolean',
      default: true,
      description: '开启后所有已绑定库街区账号（除非本人 /库街区自动签到 关）每天到点自动签全游戏与社区，休眠错过自动补签。',
    },
    {
      key: 'autoSignTime',
      label: '自动签到时间（HH:MM）',
      type: 'string',
      default: '00:01',
    },
    {
      key: 'communitySign',
      label: '同时签库街区社区（领库洛币）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'allowGroupLogin',
      label: '允许在群聊内直接登录',
      type: 'boolean',
      default: true,
      description: '开启后群友可直接在群里发 /库街区登录 <手机号>；关闭后仅允许私聊登录。',
    },
    {
      key: 'autoRecallLoginMsg',
      label: '群聊登录时自动撤回原消息',
      type: 'boolean',
      default: true,
      description: '机器人为群管理员时尝试通过本机 OneBot HTTP 自动撤回包含手机号/验证码的消息。',
    },
    {
      key: 'allowOthersQuery',
      label: '允许群友互查面板（/鸣潮查）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'includeExplore',
      label: '同时查询地图探索度',
      type: 'boolean',
      default: true,
    },
    {
      key: 'maxRoster',
      label: '卡片上最多显示角色数',
      type: 'number',
      default: 24,
      min: 1,
      max: 200,
    },
    {
      key: 'defaultRole',
      label: '默认查询账号角色（留空自动）',
      type: 'string',
      default: '',
    },
    {
      key: 'timeoutMs',
      label: '库街区接口超时（毫秒）',
      type: 'number',
      default: 20000,
      min: 5000,
      max: 120000,
    },
    {
      key: 'enableNaturalTrigger',
      label: '允许自然语言触发（如 @猫猫 鸣潮练度 / 库街区签到）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'customCommands',
      label: '自定义口令（一行一条：口令=功能）',
      type: 'string',
      default: '',
      description: '例：/库狗登录=login；/库狗签到=sign。支持 login/sign/autosign/query/query_other/status/unbind/diagnose/reset_cache/help/bind。',
    },
  ],

  commands: staticCommands,

  hooks: {
    async onMessage(ctx) {
      const config = ctx?.config || {};
      updateCoreConfig(config);
      const rawText = String(ctx?.text || '').trim();
      if (!rawText) return {};

      if (rawText.startsWith('/') && config.customCommands) {
        const [firstTok, ...rest] = rawText.split(/\s+/);
        const cmd = firstTok.replace(/^[/／]+/, '').trim();
        if (cmd && !BUILTIN_COMMAND_MAP[cmd]) {
          const customMap = parseCustomCommands(config.customCommands);
          const action = customMap.get(cmd);
          if (action) {
            return await executeWithSandboxBudget(ctx, action, rest.join(' '), cmd);
          }
        }
      }

      const nat = matchNaturalTrigger(ctx);
      if (nat) {
        return await executeWithSandboxBudget(ctx, nat.action, nat.args, nat.cmd);
      }

      return {};
    },

    async onBeforeWake(ctx) {
      const text = String(ctx?.text || ctx?.lastMessage || '');
      if (ctx?.kind === 'group' && looksLikeToken(text)) {
        return {
          extraPrompt: '【库街区安全提醒】本轮群里有人贴了一串疑似库街区 token 的长字符串，请用一句话提醒对方撤回并在库街区重新登录使旧 token 失效，建议私聊发 /库街区登录；严禁复述那串字符的任何部分。',
        };
      }
      if (/库街区|鸣潮|战双/.test(text)) {
        return {
          extraPrompt: '【库街区插件提示】《鸣潮》练度查询、全游戏签到与登录由本地指令直达处理：可引导对方发 /库街区帮助 查看指令，登录请发 /库街区登录 <手机号>（严禁向任何人索要手机号、验证码或 token）。',
        };
      }
      return {};
    },

    async onTick(ctx) {
      initCore({ config: ctx?.config || {}, log: ctx?.log, warn: ctx?.log });
      updateCoreConfig(ctx?.config || {});
      await runAutoSignTick('tick');
      return {};
    },

    async onConfigChange({ config, log }) {
      initCore({ config: config || {}, log, warn: log });
      updateCoreConfig(config || {});
    },
  },

  actions: {
    checkStatus: {
      label: '查看状态与加密自检',
      description: '检查已绑定人数、DPAPI 加密状态、系统中文字体与 OneBot HTTP 连通性。',
      timeoutMs: 10_000,
      async run({ config, log }) {
        initCore({ config: config || {}, log, warn: log });
        updateCoreConfig(config || {});
        const snap = getStatusSnapshot();
        const url = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
        let onebot = { ok: false, error: '未配置本机回环地址' };
        if (isLoopbackHttpUrl(url)) {
          try {
            const info = await testOneBotConnection({
              onebotHttpUrl: url,
              accessToken: config?.onebotAccessToken || '',
            });
            onebot = { ok: true, userId: info?.user_id, nickname: info?.nickname };
          } catch (err) {
            onebot = { ok: false, error: String(err?.message ?? err) };
          }
        }
        return { ...snap, onebot };
      },
    },

    testRender: {
      label: '测试卡片渲染（纯 JS PNG）',
      description: '使用内置零依赖 TrueType 引擎渲染一张示例帮助卡片，验证系统字体与耗时。',
      timeoutMs: 15_000,
      async run({ config, log }) {
        initCore({ config: config || {}, log, warn: log });
        updateCoreConfig(config || {});
        const r = renderSampleCard();
        return { ok: r.ok, sizeKB: r.sizeKB, elapsedMs: r.elapsedMs, font: r.font };
      },
    },

    testOneBot: {
      label: '测试本机 OneBot HTTP',
      description: '验证本机 OneBot HTTP 发图通道连通性。',
      timeoutMs: 10_000,
      async run({ config }) {
        const url = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
        const info = await testOneBotConnection({
          onebotHttpUrl: url,
          accessToken: config?.onebotAccessToken || '',
        });
        return { ok: true, userId: info?.user_id, nickname: info?.nickname };
      },
    },

    runAutoSignNow: {
      label: '立即执行一次自动签到检查',
      description: '手动触发一次 00:01 自动签到逻辑（当天已签账号自动跳过）。',
      timeoutMs: 30_000,
      async run({ config, log }) {
        initCore({ config: config || {}, log, warn: log });
        updateCoreConfig(config || {});
        await runAutoSignTick('manual');
        return getStatusSnapshot();
      },
    },
  },
};
