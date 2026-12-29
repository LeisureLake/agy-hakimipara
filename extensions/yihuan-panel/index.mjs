import {
  initCore,
  updateCoreConfig,
  dispatchCoreCommand,
  runAutoSignTick,
  getCommandBook,
  getStatusSnapshot,
  __internals,
} from './core.mjs';
import { renderHtmlToPng, findBrowserExecutable } from './adapter-render.mjs';
import {
  isLoopbackHttpUrl,
  sendOneBotImage,
  sendOneBotText,
  testOneBotConnection,
} from './adapter-onebot.mjs';

const FAST_BUDGET_MS = 1800;
let coreBootPromise = null;

function ensureCoreReady(config, log) {
  updateCoreConfig(config || {});
  if (!coreBootPromise) {
    coreBootPromise = initCore({
      config: config || {},
      log: (m) => log?.(`[yihuan-panel] ${m}`),
      warn: (m) => log?.(`[yihuan-panel] WARN: ${m}`),
    }).catch((err) => {
      coreBootPromise = null;
      throw err;
    });
  }
  return coreBootPromise;
}

function buildCoreContext(ctx, config) {
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const canUseOneBot = config?.enableImageCard !== false && isLoopbackHttpUrl(onebotUrl) && Boolean(ctx?.sessionKey);
  const browserPath = String(config?.browserPath || '').trim();
  const browserAvailable = canUseOneBot && Boolean(findBrowserExecutable(browserPath));

  return {
    sessionKey: ctx?.sessionKey || '',
    chatKey: ctx?.sessionKey || '',
    kind: ctx?.kind || '',
    id: ctx?.id ?? '',
    chatId: ctx?.id ?? '',
    userId: ctx?.userId ?? '',
    senderId: String(ctx?.userId ?? ''),
    isOwner: ctx?.isOwner === true,
    renderCard: browserAvailable
      ? (html, opts = {}) => renderHtmlToPng(html, { width: opts.width || 720, browserPath })
      : null,
    sender: browserAvailable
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
  };
}

function replyTextOf(result) {
  if (!result) return '';
  if (typeof result._directText === 'string') return result._directText;
  return String(result.content || '').trim();
}

/**
 * 适配 AGY 哈基米沙箱 3000ms 命令超时：
 * - 若命令在 1.8s 内完成，直接通过宿主的 { handled: true, reply } 返回；
 * - 若因请求塔吉多/异环工坊或无头浏览器截图超过 1.8s，先立刻返回 { handled: true } 不触发沙箱超时熔断，
 *   后台任务完成后自动把图片和/或文本通过本机 OneBot HTTP 发回原会话。
 */
async function executeWithSandboxBudget(ctx, commandName, argsStr) {
  const config = ctx?.config || {};
  await ensureCoreReady(config, ctx?.log);
  const coreCtx = buildCoreContext(ctx, config);
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const canAsyncSend = isLoopbackHttpUrl(onebotUrl) && Boolean(ctx?.sessionKey);

  let settledBeforeBudget = false;

  const jobPromise = (async () => {
    try {
      return await dispatchCoreCommand(coreCtx, commandName, argsStr);
    } catch (err) {
      return { content: `异环命令执行出错：${err?.message ?? err}`, isError: true };
    }
  })();

  if (!canAsyncSend) {
    // 未配置本机 OneBot HTTP 时，直接等待（若超时会走宿主兜底，一般纯文本接口 <2s）
    const res = await jobPromise;
    return {
      handled: true,
      block: true,
      recordToHistory: false,
      recordUserMessage: false,
      reply: replyTextOf(res),
    };
  }

  const raceResult = await Promise.race([
    jobPromise.then((res) => ({ done: true, res })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), FAST_BUDGET_MS)),
  ]);

  if (raceResult.done) {
    settledBeforeBudget = true;
    return {
      handled: true,
      block: true,
      recordToHistory: false,
      recordUserMessage: false,
      reply: replyTextOf(raceResult.res),
    };
  }

  // 超过 1.8s：转入后台完成，避免触发沙箱 3000ms 强杀；完成后自动回发结果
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
        ctx?.log?.(`[yihuan-panel] 后台回发文本失败: ${err?.message ?? err}`);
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

  // 群聊里只在 @机器人 或明确带「异环」关键词时触发自然语言，避免误抢普通聊天
  const isPrivate = ctx?.kind === 'private';
  const mentionedSelf = Array.isArray(ctx?.mentions) && ctx.mentions.some((m) => m?.isSelf === true);
  const text = raw.replace(/^@\S+\s*/g, '').trim();
  if (!text) return null;

  const hasYihuan = /异环/.test(text);
  if (!isPrivate && !mentionedSelf && !hasYihuan) return null;

  if (/^(?:异环)?(?:怎么用|有什么命令|有哪些命令|命令一览|指令一览|帮助|菜单)$/.test(text)) {
    return { cmd: '异环帮助', args: '' };
  }
  if (/^(?:异环)?(?:抽卡分析|抽卡总结|看抽卡|查抽卡)$/.test(text)) {
    return { cmd: '异环抽卡', args: '' };
  }
  if (/^(?:异环)?(?:练度总览|查练度|异环练度)$/.test(text)) {
    return { cmd: '异环练度', args: '' };
  }
  const panelChar = text.match(/^(?:异环)?(?:角色练度|角色面板)\s*(.*)$/);
  if (panelChar) {
    return { cmd: '角色练度', args: panelChar[1].trim() };
  }
  const guideFront = text.match(/^(?:异环)?(?:角色)?攻略\s*(.*)$/);
  if (guideFront && (hasYihuan || mentionedSelf || isPrivate)) {
    return { cmd: '异环攻略', args: guideFront[1].trim() };
  }
  const guideTail = text.match(/^([\u4e00-\u9fa5A-Za-z0-9·]{1,12})的?(?:异环)?攻略$/);
  if (guideTail && (hasYihuan || mentionedSelf)) {
    const name = guideTail[1].replace(/^异环/, '').trim();
    return { cmd: '异环攻略', args: name };
  }
  if (/^(?:异环|塔吉多)签到$/.test(text)) {
    return { cmd: '异环签到', args: '' };
  }
  return null;
}

function buildStaticCommands() {
  const cmds = {};
  const book = getCommandBook();
  const seen = new Set();
  for (const group of book?.groups || []) {
    if (group.natural || !group.tool) continue;
    for (const entry of group.commands || []) {
      const route = __internals.routeCommandOf(entry.text);
      if (!route || seen.has(route)) continue;
      seen.add(route);
      cmds[`/${route}`] = async (ctx) => executeWithSandboxBudget(ctx, route, ctx?.args || '');
    }
  }
  // 兼容旧别名 /塔吉多签到 与 /异环解绑
  if (!cmds['/塔吉多签到']) {
    cmds['/塔吉多签到'] = async (ctx) => executeWithSandboxBudget(ctx, '异环签到', ctx?.args || '');
  }
  cmds['/异环解绑'] = async (ctx) => executeWithSandboxBudget(ctx, '异环解绑', ctx?.args || '');
  return cmds;
}

const staticCommands = buildStaticCommands();

export default {
  id: 'yihuan-panel',
  name: '异环练度与签到',
  version: '1.8.2',
  description: '《异环》练度查询、抽卡分析、角色攻略一图流、塔吉多社区+游戏自动签到插件（支持多用户隔离、DPAPI 加密登录态、无头浏览器卡片渲染与 OneBot 发图）。',
  module: 'daily',
  menuGroup: '游戏查询',
  capabilities: ['network', 'filesystem', 'process', 'onebot'],

  settings: [
    {
      key: 'onebotHttpUrl',
      label: '本机 OneBot HTTP 地址（用于发送卡片图片与异步回发）',
      type: 'string',
      default: 'http://127.0.0.1:3002',
      description: '仅允许本机回环地址（127.0.0.1 / localhost），用于直接向 QQ 发送 PNG 卡片图片与耗时超过 1.8 秒的异步回发结果。',
    },
    {
      key: 'onebotAccessToken',
      label: 'OneBot HTTP Access Token（可选）',
      type: 'string',
      secret: true,
      default: '',
      description: '如 SnowLuma / NapCat 的 HTTP 服务启用了鉴权 Token，请填在此处（加密隐藏显示，不写进插件源码）。',
    },
    {
      key: 'enableImageCard',
      label: '启用 HTML 卡片渲染发图',
      type: 'boolean',
      default: true,
      description: '使用本机 Chrome/Edge 无头模式将 HTML 卡片渲染为高清 PNG 发送；渲染失败会自动回退为纯文本。',
    },
    {
      key: 'browserPath',
      label: '无头浏览器路径（留空自动查找 Chrome/Edge）',
      type: 'string',
      default: '',
      description: '留空自动检测系统 Chrome / Edge 可执行文件；自定义安装路径可在此指定。',
    },
    {
      key: 'multiUser',
      label: '允许多人绑定（群友用自己的号）',
      type: 'boolean',
      default: false,
      description: '默认关（仅主人可用）。打开后群友可各自发 /异环登录 → /异环验证，各人数据按 users/<QQ>.json 隔离；也可在群里用 /异环多人 开|关 切换。',
    },
    {
      key: 'maxUsers',
      label: '最多允许绑定用户数',
      type: 'number',
      default: 10,
      min: 1,
      max: 100,
    },
    {
      key: 'ownerId',
      label: '主人 QQ 号（可选）',
      type: 'string',
      default: '',
      description: '留空则由宿主 isOwner 标识与首次绑定者共同认定主人。',
    },
    {
      key: 'autoSignEnabled',
      label: '每日自动签到（塔吉多社区 + 异环游戏）',
      type: 'boolean',
      default: true,
      description: '默认每天 00:01 自动签到，错过（关机/重启）自动补签；也可发 /异环自动签到 开|关 切换。',
    },
    {
      key: 'autoSignTime',
      label: '自动签到时间（HH:MM）',
      type: 'string',
      default: '00:01',
    },
    {
      key: 'enableNaturalTrigger',
      label: '允许无斜杠自然语言触发（如 @猫猫 早雾攻略）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'customCommands',
      label: '自定义口令（一行一条：口令=功能）',
      type: 'string',
      default: '',
      description: '例：/我的抽卡=抽卡分析；用分号或换行分隔，支持目标写分组名或 id，立即生效。',
    },
    {
      key: 'roleId',
      label: '手动指定异环角色 ID（可选）',
      type: 'string',
      default: '',
    },
    {
      key: 'areaCodeId',
      label: '手机号区号 ID（中国大陆默认 1）',
      type: 'string',
      default: '1',
    },
    {
      key: 'overviewTtlMinutes',
      label: '总览缓存（分钟）',
      type: 'number',
      default: 10,
      min: 0,
      max: 120,
    },
    {
      key: 'characterTtlMinutes',
      label: '角色面板缓存（分钟）',
      type: 'number',
      default: 60,
      min: 0,
      max: 720,
    },
    {
      key: 'maxCharacters',
      label: '纯文本模式最多列出角色数',
      type: 'number',
      default: 40,
      min: 1,
      max: 200,
    },
    {
      key: 'maskIds',
      label: '默认对 roleId / 塔吉多 uid 打码',
      type: 'boolean',
      default: true,
    },
    {
      key: 'pendingTtlMinutes',
      label: '验证码流程暂存手机号分钟数',
      type: 'number',
      default: 10,
      min: 1,
      max: 60,
    },
    {
      key: 'tightenAcl',
      label: '收紧数据目录权限到当前 Windows 用户',
      type: 'boolean',
      default: true,
    },
    {
      key: 'autoBindMainRole',
      label: '登录后自动设塔吉多主绑定角色',
      type: 'boolean',
      default: true,
    },
    {
      key: 'logEnabled',
      label: '写入本地查询日志（不含 token，手机号自动打码）',
      type: 'boolean',
      default: true,
    },
  ],

  commands: staticCommands,

  hooks: {
    async onMessage(ctx) {
      const config = ctx?.config || {};
      updateCoreConfig(config);
      const rawText = String(ctx?.text || '').trim();
      if (!rawText) return {};

      // 1) 自定义口令（settings.customCommands 动态匹配）
      if (rawText.startsWith('/') && config.customCommands) {
        const [firstTok, ...rest] = rawText.split(/\s+/);
        const route = __internals.routeCommandOf(firstTok);
        if (route && !staticCommands[`/${route}`]) {
          await ensureCoreReady(config, ctx?.log);
          if (__internals.commandGroupOf(route)) {
            return await executeWithSandboxBudget(ctx, route, rest.join(' '));
          }
        }
      }

      // 2) 自然语言直达（不经过大模型，0-Token）
      const nat = matchNaturalTrigger(ctx);
      if (nat) {
        return await executeWithSandboxBudget(ctx, nat.cmd, nat.args);
      }

      return {};
    },

    async onBeforeWake(ctx) {
      const text = String(ctx?.text || ctx?.lastMessage || '');
      if (!/异环|塔吉多/.test(text)) return {};
      return {
        extraPrompt: '【异环练度插件提示】《异环》绑定、练度、抽卡、攻略、签到均由本地命令直达处理：可引导对方发 /异环帮助 查看命令表，绑定请让对方直接发 /异环登录 <手机号> 与 /异环验证 <验证码>（严禁向任何人索要手机号或验证码）。',
      };
    },

    async onTick(ctx) {
      await ensureCoreReady(ctx?.config || {}, ctx?.log);
      await runAutoSignTick();
      return {};
    },

    async onConfigChange({ config, log }) {
      updateCoreConfig(config || {});
      await ensureCoreReady(config || {}, log);
    },
  },

  actions: {
    checkStatus: {
      label: '查看状态与加密自检',
      description: '检查绑定状态（打码）、DPAPI 加密状态、无头浏览器与 OneBot HTTP 连通性。',
      timeoutMs: 10_000,
      async run({ config, log }) {
        await ensureCoreReady(config || {}, log);
        const snap = getStatusSnapshot();
        const browser = findBrowserExecutable(config?.browserPath || '');
        let onebot = { ok: false, error: '未配置回环地址' };
        if (isLoopbackHttpUrl(config?.onebotHttpUrl || 'http://127.0.0.1:3002')) {
          try {
            const info = await testOneBotConnection({
              onebotHttpUrl: config?.onebotHttpUrl || 'http://127.0.0.1:3002',
              accessToken: config?.onebotAccessToken || '',
            });
            onebot = { ok: true, userId: info?.user_id, nickname: info?.nickname };
          } catch (err) {
            onebot = { ok: false, error: String(err?.message ?? err) };
          }
        }
        return { ...snap, browser: browser || '未找到', onebot };
      },
    },

    testRender: {
      label: '测试卡片渲染（HTML → PNG）',
      description: '使用当前无头浏览器渲染一张 /异环帮助 卡片，验证分辨率与耗时。',
      timeoutMs: 25_000,
      async run({ config, log }) {
        await ensureCoreReady(config || {}, log);
        const book = getCommandBook();
        const html = __internals.helpCard({
          title: book?.title || '异环 · 命令一览',
          subtitle: book?.subtitle || '',
          footer: book?.footer || '',
          groups: book?.groups || [],
          total: (book?.groups || []).reduce((n, g) => n + g.commands.length, 0),
          topic: '',
          generatedAt: new Date().toLocaleString('zh-CN'),
          editHint: __internals.COMMAND_FILE_NOTE,
        });
        const shot = await renderHtmlToPng(html, { width: 720, browserPath: config?.browserPath || '' });
        return {
          ok: true,
          width: shot.width,
          height: shot.height,
          sizeKB: Math.round(shot.buffer.length / 1024),
          elapsedMs: shot.ms,
          browser: shot.browser,
        };
      },
    },

    runAutoSignNow: {
      label: '立即执行一次自动签到检查',
      description: '手动触发一次 00:01 自动签到逻辑（已签不会重复签）。',
      timeoutMs: 20_000,
      async run({ config, log }) {
        await ensureCoreReady(config || {}, log);
        await runAutoSignTick();
        return getStatusSnapshot();
      },
    },
  },
};
