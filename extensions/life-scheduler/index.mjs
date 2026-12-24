/**
 * 拟人化生活日程 · 今日穿搭与作息 (life-scheduler)
 * 移植自 muyouzhi6/astrbot_plugin_life_scheduler (MIT, Copyright (c) 2025 木有知)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WARDROBE,
  buildCharacterStatePrompt,
  extractScheduleActivities,
  formatDateYMD,
  generateDailySchedule,
  resolveBusinessNow,
  selectCurrentActivity,
  timeDesc,
} from './schedule-core.mjs';
import { buildLifePanelHtml } from './panel.mjs';

const EXTENSION_META = {
  id: 'life-scheduler',
  name: '拟人化生活日程 · 今日穿搭与作息',
  version: '1.0.0',
  description: '移植自 muyouzhi6/astrbot_plugin_life_scheduler：按日期/节日与创意池生成每日穿搭和带时间点的生活日程，支持固定编号衣柜、当前状态实时提取、按话题 <character_state> 注入与控制台衣柜日程面板。',
  module: 'daily',
  capsuleId: 'life-scheduler',
  capsuleLabel: '生活日程',
  author: '木有知 / muyouzhi6 (Ported by guyuedai)',
  license: 'MIT',
  homepage: 'https://github.com/muyouzhi6/astrbot_plugin_life_scheduler',
};

const TOPIC_RE = /(?:在干嘛|在做什么|干什么呢|忙什么|穿什么|穿的什么|今日穿搭|穿搭|日程|安排|打算|今天过得|起床了吗|睡了吗|出门|在家)/i;

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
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
  const base = root ? path.join(root, '.hakimi-cache') : path.join(os.tmpdir(), 'hakimi-life-scheduler');
  return path.join(base, 'life-scheduler-v1.json');
}

function loadStore(extensionDir) {
  const fp = resolveStorePath(extensionDir);
  if (cachedStore && cachedStorePath === fp) return cachedStore;
  cachedStorePath = fp;
  try {
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.wardrobe)) {
        cachedStore = parsed;
        return cachedStore;
      }
    }
  } catch {}
  cachedStore = {
    schema: 1,
    nextOutfitNum: DEFAULT_WARDROBE.length + 1,
    wardrobe: DEFAULT_WARDROBE.map((w) => ({ ...w })),
    schedules: {},
    history: [],
    nonce: 0,
  };
  return cachedStore;
}

function saveStore(extensionDir, store) {
  if (Array.isArray(store.history) && store.history.length > 30) {
    store.history = store.history.slice(-30);
  }
  const keys = Object.keys(store.schedules || {}).sort();
  if (keys.length > 30) {
    for (const oldKey of keys.slice(0, keys.length - 30)) {
      delete store.schedules[oldKey];
    }
  }
  const fp = resolveStorePath(extensionDir);
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, fp);
  } catch {}
}

function ensureTodaySchedule(store, config, extensionDir, { force = false, outfitNum = null, requirement = '' } = {}) {
  const scheduleTime = String(config?.scheduleTime || '07:00').trim();
  const now = new Date();
  const bizNow = resolveBusinessNow(scheduleTime, now);
  const dateKey = formatDateYMD(bizNow);

  if (!force && store.schedules?.[dateKey]) {
    return { entry: store.schedules[dateKey], bizNow, now, scheduleTime };
  }

  store.nonce = (Number(store.nonce) || 0) + 1;
  const entry = generateDailySchedule({
    businessDate: bizNow,
    wardrobe: store.wardrobe,
    recentHistory: store.history || [],
    forcedOutfitNum: outfitNum,
    customRequirement: requirement,
    nonce: store.nonce,
  });
  store.schedules[dateKey] = entry;
  store.history = (store.history || []).filter((h) => h.date !== dateKey);
  store.history.push({
    date: dateKey,
    dailyTheme: entry.dailyTheme,
    moodColor: entry.moodColor,
    scheduleType: entry.scheduleType,
    outfitNum: entry.outfitNum,
  });
  saveStore(extensionDir, store);
  return { entry, bizNow, now, scheduleTime };
}

function formatScheduleMessage(entry, now = new Date(), scheduleTime = '07:00') {
  const biz = resolveBusinessNow(scheduleTime, now);
  const cur = selectCurrentActivity(entry.schedule, now, { wrapPreviousDay: formatDateYMD(biz) < formatDateYMD(now) });
  return [
    `🗓️ 今日生活日程 · ${entry.date} ${entry.weekday}（${entry.holiday}）`,
    `✨ 主题：${entry.dailyTheme} ｜ 色彩：${entry.moodColor} ｜ 类型：${entry.scheduleType}`,
    `👗 今日穿搭（穿搭${entry.outfitNum}）：${entry.outfit}`,
    `📍 当前时段（${timeDesc(now.getHours())}）：${cur ? cur.full : '自由活动中'}`,
    '',
    '📋 全天时间线：',
    entry.schedule,
  ].join('\n');
}

function buildLifeHelpText() {
  return [
    '🗓️ 拟人化生活日程 · 指令指南（移植自 muyouzhi6）',
    '• /查看日程（别名 /life）— 查看今日穿搭、当前状态与全天安排',
    '• /重写日程 [穿搭N] [补充要求] — 重写今日日程（主人权限）',
    '• /查看衣柜 — 查看所有固定编号穿搭方案',
    '• /放进衣柜 <描述> — 新增一套穿搭到衣柜末尾（主人权限）',
    '• /删除穿搭 <编号> — 移除指定编号穿搭（主人权限）',
  ].join('\n');
}

export default {
  ...EXTENSION_META,
  capabilities: ['filesystem'],
  menuGroup: '拟人日常',
  menuAliases: ['日程', '穿搭', '衣柜', 'life'],
  menuCommands: [
    { cmd: '/查看日程', usage: '/查看日程', desc: '查看今日穿搭与生活时间线', scope: 'all' },
    { cmd: '/重写日程', usage: '/重写日程 [穿搭N] [补充要求]', desc: '重新生成今日日程', scope: 'all', ownerOnly: true },
    { cmd: '/查看衣柜', usage: '/查看衣柜', desc: '查看固定编号衣柜方案', scope: 'all' },
    { cmd: '/放进衣柜', usage: '/放进衣柜 <描述>', desc: '追加新穿搭到衣柜', scope: 'all', ownerOnly: true },
  ],

  settings: [
    {
      key: 'scheduleTime',
      label: '每日日程切换时间 (HH:MM)',
      type: 'text',
      default: '07:00',
      description: '凌晨早于该时间点时自动沿用前一天晚间日程，防止熬夜穿帮',
    },
    {
      key: 'injectMode',
      label: '对话上下文注入策略',
      type: 'select',
      default: 'topic',
      options: [
        { label: '按话题按需注入（推荐，闲聊 0 额外 Token）', value: 'topic' },
        { label: '主人私聊常驻 + 群聊按话题注入', value: 'owner_always' },
        { label: '仅通过指令查看（关闭自动注入）', value: 'off' },
      ],
    },
    {
      key: 'allowGroupView',
      label: '允许群聊触发 /查看日程',
      type: 'boolean',
      default: true,
    },
  ],

  commands: {
    '/查看日程': async ({ sessionKey, config, extensionDir }) => {
      const isGroup = String(sessionKey || '').includes(':group:');
      if (isGroup && config?.allowGroupView === false) {
        return { handled: true, reply: '当前已关闭群聊查看日程，请在主人私聊中使用。' };
      }
      const store = loadStore(extensionDir);
      const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir);
      return {
        handled: true,
        reply: formatScheduleMessage(entry, now, scheduleTime),
        recordToHistory: true,
        historySummary: `[生活日程 ${entry.date}] ${entry.dailyTheme}/${entry.outfitStyle}`,
      };
    },
    '/life': async ({ config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir);
      return { handled: true, reply: formatScheduleMessage(entry, now, scheduleTime) };
    },
    '/重写日程': async ({ isOwner, sessionKey, argsText, config, extensionDir }) => {
      const isGroup = String(sessionKey || '').includes(':group:');
      if (isGroup && !isOwner) {
        return { handled: true, reply: '只有主人可以重写今日日程哦~' };
      }
      const raw = String(argsText || '').trim();
      const outfitMatch = raw.match(/(?:^|\s)穿搭\s*(\d+)(?:\s|$)/);
      const outfitNum = outfitMatch ? Number(outfitMatch[1]) : null;
      const requirement = outfitMatch ? raw.replace(outfitMatch[0], ' ').trim() : raw;

      const store = loadStore(extensionDir);
      const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir, {
        force: true,
        outfitNum,
        requirement,
      });
      return {
        handled: true,
        reply: `✨ 已重写今日日程！\n\n${formatScheduleMessage(entry, now, scheduleTime)}`,
      };
    },
    '/查看衣柜': async ({ extensionDir }) => {
      const store = loadStore(extensionDir);
      if (!store.wardrobe.length) {
        return { handled: true, reply: '👗 衣柜空空如也，快用 `/放进衣柜 <描述>` 添置新衣服吧！' };
      }
      const lines = [`👗 专属衣柜（共 ${store.wardrobe.length} 套固定编号方案）`];
      for (const w of store.wardrobe) {
        lines.push(`• 【穿搭${w.num} · ${w.style || '自定义'}】${w.description}`);
      }
      lines.push('\n💡 发送 `/重写日程 穿搭2` 即可指定今日穿搭！');
      return { handled: true, reply: lines.join('\n') };
    },
    '/放进衣柜': async ({ isOwner, sessionKey, argsText, extensionDir }) => {
      const isGroup = String(sessionKey || '').includes(':group:');
      if (isGroup && !isOwner) return { handled: true, reply: '只有主人可以往衣柜里放新衣服哦~' };
      const desc = String(argsText || '').trim().slice(0, 200);
      if (!desc) return { handled: true, reply: '用法：`/放进衣柜 浅蓝牛仔外套内搭白色连衣裙，小白鞋，半扎公主头`' };
      const store = loadStore(extensionDir);
      const num = Math.max(store.nextOutfitNum || 1, ...store.wardrobe.map((w) => w.num + 1));
      store.nextOutfitNum = num + 1;
      store.wardrobe.push({ num, style: '自定义穿搭', description: desc });
      saveStore(extensionDir, store);
      return { handled: true, reply: `👗 已收录为【穿搭${num}】：${desc}` };
    },
    '/删除穿搭': async ({ isOwner, sessionKey, argsText, extensionDir }) => {
      const isGroup = String(sessionKey || '').includes(':group:');
      if (isGroup && !isOwner) return { handled: true, reply: '只有主人可以整理衣柜哦~' };
      const num = Number(String(argsText || '').replace(/[^\d]/g, ''));
      if (!num) return { handled: true, reply: '用法：`/删除穿搭 <编号>`（例如 `/删除穿搭 3`）' };
      const store = loadStore(extensionDir);
      if (store.wardrobe.length <= 1) return { handled: true, reply: '至少保留 1 套穿搭方案哦~' };
      const before = store.wardrobe.length;
      store.wardrobe = store.wardrobe.filter((w) => w.num !== num);
      if (store.wardrobe.length === before) return { handled: true, reply: `未找到编号为「穿搭${num}」的方案。` };
      saveStore(extensionDir, store);
      return { handled: true, reply: `🗑️ 已删除【穿搭${num}】（其余穿搭编号保持不变）。` };
    },
    '/日程帮助': async () => ({ handled: true, reply: buildLifeHelpText() }),
  },

  hooks: {
    onBeforeWake: async ({ isOwnerSession, recentUserText, config, extensionDir }) => {
      const mode = String(config?.injectMode || 'topic');
      if (mode === 'off') return {};
      const topicHit = TOPIC_RE.test(String(recentUserText || ''));
      const shouldInject = mode === 'owner_always'
        ? (Boolean(isOwnerSession) || topicHit)
        : topicHit;
      if (!shouldInject) return {};

      const store = loadStore(extensionDir);
      const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir);
      return {
        extraPrompt: buildCharacterStatePrompt(entry, now, scheduleTime),
      };
    },
  },

  setupGuide: async ({ config, extensionDir }) => {
    const store = loadStore(extensionDir);
    const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir);
    const cur = selectCurrentActivity(entry.schedule, now);
    return {
      title: '拟人化生活日程 · 今日穿搭与作息',
      summary: '移植自 muyouzhi6/astrbot_plugin_life_scheduler (MIT)。为猫猫维护每日穿搭、当前时段活动与固定编号衣柜，支持按话题低 Token 注入。',
      panelAction: 'renderPanel',
      panelTitle: '今日日程与衣柜管理',
      panelHeight: 650,
      checks: [
        {
          id: 'today',
          label: `今日基调 (${entry.date})`,
          status: 'ok',
          detail: `${entry.dailyTheme} · ${entry.moodColor} · 穿搭${entry.outfitNum}（当前：${cur ? cur.full : '自由活动'}）`,
        },
        {
          id: 'wardrobe',
          label: '衣柜穿搭数量',
          status: 'info',
          detail: `当前共收录 ${store.wardrobe.length} 套固定编号穿搭方案`,
        },
      ],
      links: [
        {
          label: '原项目仓库 · muyouzhi6/astrbot_plugin_life_scheduler',
          url: 'https://github.com/muyouzhi6/astrbot_plugin_life_scheduler',
          license: 'MIT',
        },
      ],
    };
  },

  actions: {
    getState: {
      label: '读取日程与衣柜',
      hidden: true,
      run: async ({ config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const { entry, now, scheduleTime } = ensureTodaySchedule(store, config, extensionDir);
        const biz = resolveBusinessNow(scheduleTime, now);
        const wrapPrev = formatDateYMD(biz) < formatDateYMD(now);
        const cur = selectCurrentActivity(entry.schedule, now, { wrapPreviousDay: wrapPrev });
        const activities = extractScheduleActivities(entry.schedule).map((a) => ({
          ...a,
          isCurrent: Boolean(cur && cur.full === a.full),
        }));
        return {
          ok: true,
          today: entry,
          currentActivity: cur ? cur.full : '自由活动中',
          activities,
          wardrobe: store.wardrobe,
        };
      },
    },
    regenerateToday: {
      label: '重写今日日程',
      description: '立即根据创意池重新生成今日穿搭和日程',
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const { entry } = ensureTodaySchedule(store, config, extensionDir, {
          force: true,
          outfitNum: payload?.outfitNum || null,
          requirement: payload?.requirement || '',
        });
        return { ok: true, today: entry };
      },
    },
    addOutfit: {
      label: '新增穿搭方案',
      hidden: true,
      run: async ({ payload, extensionDir }) => {
        const desc = String(payload?.description || '').trim().slice(0, 200);
        if (!desc) return { ok: false, error: '穿搭描述不能为空' };
        const style = String(payload?.style || '自定义穿搭').trim().slice(0, 24) || '自定义穿搭';
        const store = loadStore(extensionDir);
        const num = Math.max(store.nextOutfitNum || 1, ...store.wardrobe.map((w) => w.num + 1));
        store.nextOutfitNum = num + 1;
        store.wardrobe.push({ num, style, description: desc });
        saveStore(extensionDir, store);
        return { ok: true, num, message: `已加入穿搭${num}（${style}）` };
      },
    },
    deleteOutfit: {
      label: '删除穿搭方案',
      hidden: true,
      run: async ({ payload, extensionDir }) => {
        const num = Number(payload?.num);
        const store = loadStore(extensionDir);
        if (store.wardrobe.length <= 1) return { ok: false, message: '至少保留 1 套穿搭方案' };
        store.wardrobe = store.wardrobe.filter((w) => w.num !== num);
        saveStore(extensionDir, store);
        return { ok: true, message: `已删除穿搭${num}` };
      },
    },
    renderPanel: {
      label: '渲染日程衣柜面板',
      hidden: true,
      run: async () => ({ ok: true, html: buildLifePanelHtml() }),
    },
  },
};
