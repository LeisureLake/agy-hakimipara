/**
 * 是啊，吃什么 · 干饭决策器 (what-to-eat)
 * 移植自 Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat (MIT, Copyright (c) 2026 C₂₂H₂₅NO₆)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_FOODS,
  ECHO_RESPONSE,
  buildEffectiveFoodPool,
  createRateLimiter,
  formatRecommendation,
  parseKeywordList,
  pickFood,
} from './core.mjs';
import { buildEatPanelHtml } from './panel.mjs';

const EXTENSION_META = {
  id: 'what-to-eat',
  name: '是啊，吃什么 · 干饭决策器',
  version: '1.0.0',
  description: '移植自 Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat：内置原版50种日常美食库，支持关键词接梗复读与概率推荐、防多Bot循环频控、复读冷却、群自建加菜/忌口与控制台抽奖转盘。',
  module: 'behavior',
  capsuleId: 'what-to-eat',
  capsuleLabel: '是啊吃什么',
  author: 'C₂₂H₂₅NO₆ (Ported by guyuedai)',
  license: 'MIT',
  homepage: 'https://github.com/Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat',
};

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
const limiter = createRateLimiter();
let cachedStore = null;
let cachedStorePath = '';

function resolveExtRoot(extensionDir) {
  if (extensionDir) return extensionDir;
  if (path.basename(path.dirname(SELF_DIR)) === '.hakimi-cache') {
    return path.resolve(SELF_DIR, '..', '..');
  }
  return SELF_DIR;
}

function resolveStorePath(extensionDir) {
  const root = resolveExtRoot(extensionDir);
  const base = root ? path.join(root, '.hakimi-cache') : path.join(os.tmpdir(), 'hakimi-what-to-eat');
  return path.join(base, 'what-to-eat-v1.json');
}

function loadStore(extensionDir) {
  const fp = resolveStorePath(extensionDir);
  if (cachedStore && cachedStorePath === fp) return cachedStore;
  cachedStorePath = fp;
  try {
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.groups) {
        cachedStore = parsed;
        return cachedStore;
      }
    }
  } catch {}
  cachedStore = { schema: 1, groups: {}, stats: { recommendCount: 0, echoCount: 0 } };
  return cachedStore;
}

function saveStore(extensionDir, store) {
  const fp = resolveStorePath(extensionDir);
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, fp);
  } catch {}
}

function getGroupData(store, sessionKey) {
  const k = String(sessionKey || 'default').trim() || 'default';
  if (!store.groups[k]) {
    store.groups[k] = { customFoods: [], dislikes: [], lastFood: '' };
  }
  return store.groups[k];
}

function recommendForSession(store, sessionKey, config) {
  const g = getGroupData(store, sessionKey);
  const pool = buildEffectiveFoodPool({
    configCustom: config?.customFoods || '',
    groupCustom: g.customFoods,
    groupDislikes: g.dislikes,
  });
  if (!pool.length) {
    return { food: '', reply: '美食库已经被全部拉黑啦，先用 /加菜 或 /取消忌口 放几个菜进来吧~' };
  }
  const food = pickFood(pool, g.lastFood);
  g.lastFood = food;
  store.stats.recommendCount = (store.stats.recommendCount || 0) + 1;
  return { food, reply: formatRecommendation(food) };
}

export default {
  ...EXTENSION_META,
  capabilities: ['filesystem'],
  menuGroup: '接梗互动',
  menuAliases: ['吃什么', '吃啥', '干饭', '菜单'],
  menuCommands: [
    { cmd: '/吃什么', usage: '/吃什么', desc: '立即抽取一道今日美食推荐', scope: 'all' },
    { cmd: '/加菜', usage: '/加菜 <菜名1> [菜名2 ...]', desc: '向本群美食库添加新菜品', scope: 'all' },
    { cmd: '/删菜', usage: '/删菜 <菜名>', desc: '删除本群自定义菜品', scope: 'all' },
    { cmd: '/忌口', usage: '/忌口 <菜名|列表>', desc: '屏蔽不喜欢的菜品或查看忌口名单', scope: 'all' },
    { cmd: '/菜单', usage: '/菜单', desc: '查看当前美食库与自定义加菜', scope: 'all' },
  ],

  settings: [
    {
      key: 'enableKeywordTrigger',
      label: '开启关键词自动接梗',
      type: 'boolean',
      default: true,
      description: '消息包含下方触发词时 0-Token 自动推荐或复读「是啊，吃什么」',
    },
    {
      key: 'triggerKeywords',
      label: '触发关键词（逗号分隔）',
      type: 'text',
      default: '吃什么,吃啥,吃点什么',
      description: '配置多个关键词，命中任意一个即可触发',
    },
    {
      key: 'recommendProbability',
      label: '推荐美食概率 (0.0 - 1.0)',
      type: 'number',
      default: 0.3,
      min: 0,
      max: 1,
      step: 0.05,
      description: '原版默认 0.3：30% 推荐具体美食，70% 一起复读「是啊，吃什么」',
    },
    {
      key: 'customFoods',
      label: '全局额外美食（逗号分隔）',
      type: 'textarea',
      default: '',
      placeholder: '例如：潮汕牛肉火锅, 铁锅炖大鹅, 烤冷面加肠',
    },
    {
      key: 'rateLimitEnabled',
      label: '启用防多 Bot 循环频控',
      type: 'boolean',
      default: true,
      description: '时间窗口内超过最大次数后强制 100% 推荐美食，防止多 Bot 无限互复读',
    },
    {
      key: 'rateLimitMax',
      label: '窗口内最大响应次数',
      type: 'number',
      default: 3,
      min: 1,
      max: 20,
      step: 1,
    },
    {
      key: 'rateLimitWindowSeconds',
      label: '频控时间窗口（秒）',
      type: 'number',
      default: 60,
      min: 10,
      max: 300,
      step: 5,
    },
    {
      key: 'echoCooldownEnabled',
      label: '启用复读冷却',
      type: 'boolean',
      default: true,
      description: '复读「是啊，吃什么」后在冷却期内强制推荐美食，避免刷屏复读',
    },
    {
      key: 'echoCooldownSeconds',
      label: '复读冷却时长（秒）',
      type: 'number',
      default: 15,
      min: 3,
      max: 180,
      step: 1,
    },
  ],

  commands: {
    '/吃什么': async ({ sessionKey, config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const { food, reply } = recommendForSession(store, sessionKey, config);
      saveStore(extensionDir, store);
      return {
        handled: true,
        reply,
        recordToHistory: true,
        historySummary: food ? `[吃什么] 向群友推荐了「${food}」` : '[吃什么] 美食库为空',
      };
    },
    '/eat': async ({ sessionKey, config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const { food, reply } = recommendForSession(store, sessionKey, config);
      saveStore(extensionDir, store);
      return {
        handled: true,
        reply,
        recordToHistory: true,
        historySummary: food ? `[吃什么] 推荐了「${food}」` : '',
      };
    },
    '/加菜': async ({ sessionKey, argsText, extensionDir }) => {
      const items = String(argsText || '').split(/[,，、\s]+/).map((s) => s.trim().slice(0, 24)).filter(Boolean);
      if (!items.length) return { handled: true, reply: '用法：`/加菜 潮汕牛肉火锅 螺蛳粉`（可空格或逗号分隔多个）' };
      const store = loadStore(extensionDir);
      const g = getGroupData(store, sessionKey);
      const added = [];
      for (const item of items) {
        if (g.customFoods.length >= 200) break;
        if (!g.customFoods.includes(item)) {
          g.customFoods.push(item);
          added.push(item);
        }
        g.dislikes = g.dislikes.filter((d) => d !== item);
      }
      saveStore(extensionDir, store);
      return {
        handled: true,
        reply: added.length
          ? `🍽️ 已向本群菜单加入：${added.join('、')}（当前自定义 ${g.customFoods.length} 道）`
          : '这些菜已经在菜单里啦~',
      };
    },
    '/删菜': async ({ sessionKey, argsText, extensionDir }) => {
      const name = String(argsText || '').trim();
      if (!name) return { handled: true, reply: '用法：`/删菜 <菜名>`' };
      const store = loadStore(extensionDir);
      const g = getGroupData(store, sessionKey);
      const before = g.customFoods.length;
      g.customFoods = g.customFoods.filter((x) => x !== name);
      if (g.customFoods.length === before) {
        return { handled: true, reply: `「${name}」不在本群自定义加菜中（若是内置菜品请使用 \`/忌口 ${name}\` 屏蔽）。` };
      }
      saveStore(extensionDir, store);
      return { handled: true, reply: `🗑️ 已从本群自定义菜单移除「${name}」。` };
    },
    '/忌口': async ({ sessionKey, argsText, extensionDir }) => {
      const arg = String(argsText || '').trim();
      const store = loadStore(extensionDir);
      const g = getGroupData(store, sessionKey);
      if (!arg || arg === '列表' || arg === 'list') {
        return {
          handled: true,
          reply: g.dislikes.length
            ? `🚫 本群当前忌口屏蔽（${g.dislikes.length}）：${g.dislikes.join('、')}\n使用 \`/取消忌口 <菜名>\` 可恢复。`
            : '本群目前没有设置忌口，什么都吃！',
        };
      }
      if (!g.dislikes.includes(arg)) g.dislikes.push(arg.slice(0, 24));
      saveStore(extensionDir, store);
      return { handled: true, reply: `🚫 已将「${arg}」加入本群忌口名单，不会再推荐它啦。` };
    },
    '/取消忌口': async ({ sessionKey, argsText, extensionDir }) => {
      const arg = String(argsText || '').trim();
      if (!arg) return { handled: true, reply: '用法：`/取消忌口 <菜名>`' };
      const store = loadStore(extensionDir);
      const g = getGroupData(store, sessionKey);
      const before = g.dislikes.length;
      g.dislikes = g.dislikes.filter((x) => x !== arg);
      if (g.dislikes.length === before) return { handled: true, reply: `忌口名单里没有「${arg}」。` };
      saveStore(extensionDir, store);
      return { handled: true, reply: `✅ 已将「${arg}」移出忌口名单。` };
    },
    '/菜单': async ({ sessionKey, config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const g = getGroupData(store, sessionKey);
      const pool = buildEffectiveFoodPool({
        configCustom: config?.customFoods || '',
        groupCustom: g.customFoods,
        groupDislikes: g.dislikes,
      });
      const lines = [
        `🍜 当前生效美食库：共 ${pool.length} 道菜品`,
        `• 内置经典：${BUILTIN_FOODS.length} 道`,
        `• 本群自定义加菜（${g.customFoods.length}）：${g.customFoods.length ? g.customFoods.slice(0, 15).join('、') : '暂无（可用 /加菜 添加）'}`,
        `• 本群忌口屏蔽（${g.dislikes.length}）：${g.dislikes.length ? g.dislikes.join('、') : '无'}`,
        `• 抽样预览：${pool.slice(0, 12).join(' / ')} ...`,
      ];
      return { handled: true, reply: lines.join('\n') };
    },
  },

  hooks: {
    onMessage: async ({ sessionKey, plain, text, config, extensionDir }) => {
      if (config?.enableKeywordTrigger === false) return {};
      const body = String(plain ?? text ?? '').trim();
      if (!body || body.startsWith('/') || body.length > 60) return {};
      // 防止接自己或其他 Bot 的精确复读句
      if (body === ECHO_RESPONSE) return {};

      const keywords = parseKeywordList(config?.triggerKeywords);
      if (!keywords.some((kw) => body.includes(kw))) return {};

      const evalRes = limiter.evaluateAndRecord(sessionKey, {
        rateLimitEnabled: config?.rateLimitEnabled !== false,
        rateLimitMax: Number(config?.rateLimitMax ?? 3),
        rateLimitWindowSeconds: Number(config?.rateLimitWindowSeconds ?? 60),
        echoCooldownEnabled: config?.echoCooldownEnabled !== false,
        echoCooldownSeconds: Number(config?.echoCooldownSeconds ?? 15),
      });

      const prob = Math.max(0, Math.min(1, Number(config?.recommendProbability ?? 0.3)));
      const shouldRecommend = evalRes.forceRecommend || Math.random() < prob;
      const store = loadStore(extensionDir);

      if (shouldRecommend) {
        const { food, reply } = recommendForSession(store, sessionKey, config);
        saveStore(extensionDir, store);
        return {
          block: true,
          reply,
          recordToHistory: true,
          historySummary: food ? `[吃什么] 回复推荐：${food}` : '',
        };
      }

      limiter.recordEcho(sessionKey);
      store.stats.echoCount = (store.stats.echoCount || 0) + 1;
      saveStore(extensionDir, store);
      return {
        block: true,
        reply: ECHO_RESPONSE,
        recordToHistory: true,
        historySummary: `[吃什么] 接梗复读：${ECHO_RESPONSE}`,
      };
    },
  },

  setupGuide: async ({ config, extensionDir }) => {
    const store = loadStore(extensionDir);
    const kws = parseKeywordList(config?.triggerKeywords);
    return {
      title: '是啊，吃什么 · 干饭决策器',
      summary: '移植自 Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat (MIT)。支持关键词 0-Token 接梗复读/概率推荐、防多 Bot 循环频控与复读冷却。',
      panelAction: 'renderPanel',
      panelTitle: '干饭抽签与菜单管理',
      panelHeight: 600,
      checks: [
        {
          id: 'keywords',
          label: '触发关键词与概率',
          status: 'ok',
          detail: `关键词：${kws.join(' / ')} ｜ 推荐概率 ${Math.round(Number(config?.recommendProbability ?? 0.3) * 100)}%`,
        },
        {
          id: 'stats',
          label: '累计服务统计',
          status: 'info',
          detail: `推荐美食 ${store.stats?.recommendCount || 0} 次 · 复读「是啊，吃什么」${store.stats?.echoCount || 0} 次`,
        },
      ],
      links: [
        {
          label: '原项目仓库 · Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat',
          url: 'https://github.com/Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat',
          license: 'MIT',
        },
      ],
    };
  },

  actions: {
    getMenuState: {
      label: '读取菜单状态',
      hidden: true,
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const groups = Object.keys(store.groups || {});
        if (!groups.length) groups.push('default');
        const selectedGroup = (payload?.groupKey && store.groups?.[payload.groupKey]) ? payload.groupKey : groups[0];
        const g = getGroupData(store, selectedGroup);
        const pool = buildEffectiveFoodPool({
          configCustom: config?.customFoods || '',
          groupCustom: g.customFoods,
          groupDislikes: g.dislikes,
        });
        return {
          ok: true,
          groups,
          selectedGroup,
          poolCount: pool.length,
          customFoods: g.customFoods,
          dislikes: g.dislikes,
          stats: store.stats || { recommendCount: 0, echoCount: 0 },
        };
      },
    },
    spinPick: {
      label: '随机抽一道菜',
      description: '从当前美食库中抽取一道菜品',
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const gKey = String(payload?.groupKey || 'default');
        const res = recommendForSession(store, gKey, config);
        saveStore(extensionDir, store);
        return { ok: true, ...res };
      },
    },
    mutateMenu: {
      label: '增删菜单项',
      hidden: true,
      run: async ({ payload, extensionDir }) => {
        const store = loadStore(extensionDir);
        const g = getGroupData(store, payload?.groupKey || 'default');
        const op = String(payload?.op || '');
        const items = Array.isArray(payload?.items) ? payload.items.map((x) => String(x || '').trim().slice(0, 24)).filter(Boolean) : [];
        if (op === 'addCustom') {
          for (const it of items) if (!g.customFoods.includes(it)) g.customFoods.push(it);
        } else if (op === 'removeCustom') {
          g.customFoods = g.customFoods.filter((x) => !items.includes(x));
        } else if (op === 'addDislike') {
          for (const it of items) if (!g.dislikes.includes(it)) g.dislikes.push(it);
        } else if (op === 'removeDislike') {
          g.dislikes = g.dislikes.filter((x) => !items.includes(x));
        }
        saveStore(extensionDir, store);
        return { ok: true, customFoods: g.customFoods, dislikes: g.dislikes };
      },
    },
    renderPanel: {
      label: '渲染干饭面板',
      hidden: true,
      run: async () => ({ ok: true, html: buildEatPanelHtml() }),
    },
  },
};
