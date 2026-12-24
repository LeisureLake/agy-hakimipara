/**
 * 群聊日常分析 · 活跃日报 (group-daily-analysis)
 * 移植自 SXP-Simon/astrbot_plugin_qq_group_daily_analysis (MIT, Copyright (c) 2025 Helian Nuits)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeAnalytics,
  createEmptyDayBucket,
  formatDailyReportText,
  formatHotWordsText,
  formatHoursText,
  formatLocalDate,
  formatRankingText,
  formatTitlesText,
  recordMessageIntoBucket,
  resolveDateArg,
} from './engine.mjs';
import { buildDashboardHtml } from './panel.mjs';

const EXTENSION_META = {
  id: 'group-daily-analysis',
  name: '群聊日常分析 · 活跃日报',
  version: '1.0.0',
  description: '移植自 SXP-Simon/astrbot_plugin_qq_group_daily_analysis：0阻塞静默统计群聊活跃度、24h分布、龙王/熬夜冠军等趣味称号与热词榜，自带交互式控制台看板与话题唤醒联动。',
  module: 'daily',
  capsuleId: 'group-daily-analysis',
  capsuleLabel: '群聊日报',
  author: 'SXP-Simon (Ported by guyuedai)',
  license: 'MIT',
  homepage: 'https://github.com/SXP-Simon/astrbot_plugin_qq_group_daily_analysis',
};

const WAKE_TOPIC_RE = /(?:群日报|群分析|水王|龙王|谁最水|谁最活跃|活跃度|热词榜|群排行|群称号|今天聊了啥|昨天聊了啥)/i;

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
  const base = root ? path.join(root, '.hakimi-cache') : path.join(os.tmpdir(), 'hakimi-group-daily-analysis');
  return path.join(base, 'stats-v1.json');
}

function loadStore(extensionDir) {
  const fp = resolveStorePath(extensionDir);
  if (cachedStore && cachedStorePath === fp) return cachedStore;
  cachedStorePath = fp;
  try {
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.groups && typeof parsed.groups === 'object') {
        cachedStore = parsed;
        return cachedStore;
      }
    }
  } catch {}
  cachedStore = { schema: 1, groups: {}, lastDailyPushDate: '' };
  return cachedStore;
}

function saveStore(extensionDir, store, retentionDays = 14) {
  const keepDays = Math.max(3, Math.min(60, Number(retentionDays) || 14));
  const cutoff = formatLocalDate(Date.now() - keepDays * 24 * 3600_000);
  for (const gKey of Object.keys(store.groups || {})) {
    const days = store.groups[gKey]?.days || {};
    for (const dKey of Object.keys(days)) {
      if (dKey < cutoff) delete days[dKey];
    }
  }
  const fp = resolveStorePath(extensionDir);
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store)}\n`, 'utf8');
    fs.renameSync(tmp, fp);
  } catch {}
}

function isGroupSessionKey(sessionKey = '') {
  const s = String(sessionKey || '').trim();
  return s.includes(':group:') || s.startsWith('group:');
}

function formatGroupLabel(sessionKey = '') {
  const m = String(sessionKey || '').match(/(?:group:)([^:\s]+)$/);
  return m ? `群 ${m[1]}` : (String(sessionKey || '本群') || '本群');
}

function getOrCreateGroupDay(store, sessionKey, dateStr) {
  if (!store.groups[sessionKey]) {
    store.groups[sessionKey] = {
      label: formatGroupLabel(sessionKey),
      days: {},
    };
  }
  const g = store.groups[sessionKey];
  if (!g.days[dateStr]) {
    g.days[dateStr] = createEmptyDayBucket(dateStr);
  }
  return g.days[dateStr];
}

function isGroupAllowed(sessionKey, config) {
  const raw = String(config?.excludeGroups || '').trim();
  if (!raw) return true;
  const excluded = raw.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  return !excluded.some((ex) => sessionKey === ex || sessionKey.endsWith(`:${ex}`));
}

function buildHelpText() {
  return [
    '📊 群聊日常分析 · 指令指南（移植自 SXP-Simon）',
    '• /群日报 [昨日|YYYY-MM-DD] — 完整群聊日报（别名 /群分析）',
    '• /今日水王 [昨日|YYYY-MM-DD] — 活跃发言排行 Top 10（别名 /群排行）',
    '• /活跃时段 [昨日|YYYY-MM-DD] — 24小时发言曲线与峰值',
    '• /热词榜 [昨日|YYYY-MM-DD] — 当日高频讨论热词',
    '• /群称号 [昨日|YYYY-MM-DD] — 龙王/熬夜冠军/复读机等称号',
  ].join('\n');
}

export default {
  ...EXTENSION_META,
  capabilities: ['filesystem'],
  observeMessages: true,
  menuGroup: '群聊分析',
  menuAliases: ['群日报', '水王', '活跃度', '热词'],
  menuCommands: [
    { cmd: '/群日报', usage: '/群日报 [昨日|YYYY-MM-DD]', desc: '生成本群活跃日报与趣味称号', scope: 'group' },
    { cmd: '/今日水王', usage: '/今日水王 [昨日]', desc: '查看本群发言 Top 10', scope: 'group' },
    { cmd: '/活跃时段', usage: '/活跃时段 [昨日]', desc: '查看 24 小时活跃分布', scope: 'group' },
    { cmd: '/热词榜', usage: '/热词榜 [昨日]', desc: '查看本群当日热词', scope: 'group' },
    { cmd: '/群称号', usage: '/群称号 [昨日]', desc: '查看趣味群聊称号', scope: 'group' },
  ],

  settings: [
    {
      key: 'topCount',
      label: '日报展示水王人数',
      type: 'number',
      default: 5,
      min: 3,
      max: 10,
      step: 1,
      description: '/群日报 中默认展示的排行榜人数（3-10）',
    },
    {
      key: 'retentionDays',
      label: '历史数据保留天数',
      type: 'number',
      default: 14,
      min: 3,
      max: 60,
      step: 1,
      description: '自动清理超过该天数的历史日统计',
    },
    {
      key: 'enableWakeInject',
      label: '开启话题唤醒联动',
      type: 'boolean',
      default: true,
      description: '仅当群友问到“群日报/水王/热词”时向猫猫注入精简统计，闲聊 0 额外 Token',
    },
    {
      key: 'excludeGroups',
      label: '跳过统计的群号',
      type: 'text',
      default: '',
      placeholder: '多个群号用逗号分隔，留空统计全部白名单群',
    },
    {
      key: 'dailyPushTime',
      label: '定时简报时间 (HH:MM)',
      type: 'text',
      default: '22:30',
      description: '需在主配置 extensions.scheduler 授权本插件后生效，向主人私聊推送当日全群简报',
    },
  ],

  commands: {
    '/群日报': async ({ sessionKey, argsText, config, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const bucket = store.groups?.[sessionKey]?.days?.[dateStr] || null;
      const analytics = computeAnalytics(bucket || createEmptyDayBucket(dateStr));
      return {
        handled: true,
        reply: formatDailyReportText(analytics, {
          groupLabel: formatGroupLabel(sessionKey),
          topN: Number(config?.topCount) || 5,
        }),
        recordToHistory: true,
        historySummary: `[群日报 ${dateStr}] 总发言 ${analytics.totalMessages} 条，活跃 ${analytics.participantCount} 人，峰值 ${analytics.peakPeriod}`,
      };
    },
    '/群分析': async (ctx) => {
      const dateStr = resolveDateArg(ctx.argsText);
      const store = loadStore(ctx.extensionDir);
      const bucket = store.groups?.[ctx.sessionKey]?.days?.[dateStr] || null;
      const analytics = computeAnalytics(bucket || createEmptyDayBucket(dateStr));
      return {
        handled: true,
        reply: formatDailyReportText(analytics, {
          groupLabel: formatGroupLabel(ctx.sessionKey),
          topN: Number(ctx.config?.topCount) || 5,
        }),
        recordToHistory: true,
        historySummary: `[群分析 ${dateStr}] 总发言 ${analytics.totalMessages} 条，活跃 ${analytics.participantCount} 人`,
      };
    },
    '/今日水王': async ({ sessionKey, argsText, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const analytics = computeAnalytics(store.groups?.[sessionKey]?.days?.[dateStr] || createEmptyDayBucket(dateStr));
      return { handled: true, reply: formatRankingText(analytics, formatGroupLabel(sessionKey)) };
    },
    '/群排行': async ({ sessionKey, argsText, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const analytics = computeAnalytics(store.groups?.[sessionKey]?.days?.[dateStr] || createEmptyDayBucket(dateStr));
      return { handled: true, reply: formatRankingText(analytics, formatGroupLabel(sessionKey)) };
    },
    '/活跃时段': async ({ sessionKey, argsText, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const analytics = computeAnalytics(store.groups?.[sessionKey]?.days?.[dateStr] || createEmptyDayBucket(dateStr));
      return { handled: true, reply: formatHoursText(analytics, formatGroupLabel(sessionKey)) };
    },
    '/热词榜': async ({ sessionKey, argsText, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const analytics = computeAnalytics(store.groups?.[sessionKey]?.days?.[dateStr] || createEmptyDayBucket(dateStr));
      return { handled: true, reply: formatHotWordsText(analytics, formatGroupLabel(sessionKey)) };
    },
    '/群称号': async ({ sessionKey, argsText, extensionDir }) => {
      const dateStr = resolveDateArg(argsText);
      const store = loadStore(extensionDir);
      const analytics = computeAnalytics(store.groups?.[sessionKey]?.days?.[dateStr] || createEmptyDayBucket(dateStr));
      return { handled: true, reply: formatTitlesText(analytics, formatGroupLabel(sessionKey)) };
    },
    '/群分析帮助': async () => ({ handled: true, reply: buildHelpText() }),
  },

  hooks: {
    onMessage: async ({ sessionKey, userId, sender, senderName, text, plain, config, extensionDir }) => {
      if (!sessionKey || !isGroupSessionKey(sessionKey)) return;
      if (!isGroupAllowed(sessionKey, config)) return;
      const body = String(plain ?? text ?? '').trim();
      if (!body || body.startsWith('/')) return;

      const store = loadStore(extensionDir);
      const today = formatLocalDate();
      const bucket = getOrCreateGroupDay(store, sessionKey, today);
      recordMessageIntoBucket(bucket, {
        userId: userId ?? 'unknown',
        senderName: sender || senderName || String(userId || '群友'),
        text: body,
        timestamp: Date.now(),
      });
      saveStore(extensionDir, store, config?.retentionDays);
    },

    onBeforeWake: async ({ sessionKey, recentUserText, config, extensionDir }) => {
      if (config?.enableWakeInject === false) return {};
      const snippet = String(recentUserText || '');
      if (!WAKE_TOPIC_RE.test(snippet)) return {};
      const store = loadStore(extensionDir);
      const dateStr = /昨天|昨日/.test(snippet) ? resolveDateArg('昨日') : formatLocalDate();
      const bucket = store.groups?.[sessionKey]?.days?.[dateStr];
      if (!bucket || !bucket.totalMessages) return {};
      const a = computeAnalytics(bucket);
      const top3 = a.topUsers.slice(0, 3).map((u, i) => `${i + 1}.${u.name}(${u.msgCount}条)`).join('、');
      const words = a.hotWords.slice(0, 5).map((w) => w.word).join('/');
      const titleStr = a.titles.slice(0, 3).map((t) => `${t.title}:${t.name}`).join('；');
      return {
        extraPrompt: `[group-daily-analysis ${dateStr}] 本群今日共 ${a.totalMessages} 条消息、${a.participantCount} 人参与，峰值 ${a.peakPeriod}。水王：${top3 || '暂无'}。称号：${titleStr || '暂无'}。热词：${words || '暂无'}。请结合人设自然点评，不要生硬背诵。`,
      };
    },

    onTick: async ({ nowMs, config, extensionDir }) => {
      const targetHHMM = String(config?.dailyPushTime || '22:30').trim();
      if (!/^\d{2}:\d{2}$/.test(targetHHMM)) return {};
      const d = new Date(Number(nowMs) || Date.now());
      const curHHMM = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      if (curHHMM !== targetHHMM) return {};
      const today = formatLocalDate(d.getTime());
      const store = loadStore(extensionDir);
      if (store.lastDailyPushDate === today) return {};

      const summaries = [];
      for (const [gKey, gObj] of Object.entries(store.groups || {})) {
        const b = gObj?.days?.[today];
        if (!b || !b.totalMessages) continue;
        const a = computeAnalytics(b);
        const top = a.topUsers[0] ? `龙王:${a.topUsers[0].name}(${a.topUsers[0].msgCount}条)` : '';
        summaries.push(`• ${gObj.label || formatGroupLabel(gKey)}：${a.totalMessages}条/${a.participantCount}人 ${top}`);
      }
      if (!summaries.length) return {};
      store.lastDailyPushDate = today;
      saveStore(extensionDir, store, config?.retentionDays);
      return {
        deliveries: [
          {
            target: 'owner_private',
            text: `📊 群聊每日活跃简报 (${today})\n${summaries.slice(0, 8).join('\n')}`.slice(0, 480),
          },
        ],
      };
    },
  },

  setupGuide: async ({ extensionDir }) => {
    const store = loadStore(extensionDir);
    const groupCount = Object.keys(store.groups || {}).length;
    const today = formatLocalDate();
    let todayMsgs = 0;
    for (const g of Object.values(store.groups || {})) {
      todayMsgs += Number(g?.days?.[today]?.totalMessages || 0);
    }
    return {
      title: '群聊日常分析 · 活跃日报',
      summary: '移植自 SXP-Simon/astrbot_plugin_qq_group_daily_analysis (MIT)。0 阻塞静默观察群消息，支持 /群日报、/今日水王、/活跃时段、/热词榜、/群称号 及下方可视化看板。',
      panelAction: 'renderPanel',
      panelTitle: '群聊日常分析看板',
      panelHeight: 720,
      checks: [
        {
          id: 'observer',
          label: '0 阻塞旁路观察器',
          status: 'ok',
          detail: `已开启 observeMessages，累计跟踪 ${groupCount} 个群，今日已记录 ${todayMsgs} 条消息`,
        },
        {
          id: 'commands',
          label: '0-Token 群内指令',
          status: 'ok',
          detail: '/群日报、/今日水王、/活跃时段、/热词榜、/群称号 已就绪',
        },
      ],
      links: [
        {
          label: '原项目仓库 · SXP-Simon/astrbot_plugin_qq_group_daily_analysis',
          url: 'https://github.com/SXP-Simon/astrbot_plugin_qq_group_daily_analysis',
          license: 'MIT',
        },
      ],
    };
  },

  actions: {
    getDashboardData: {
      label: '读取看板数据',
      hidden: true,
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const groups = Object.entries(store.groups || {}).map(([key, g]) => ({
          key,
          label: g.label || formatGroupLabel(key),
          days: Object.keys(g.days || {}).sort().reverse(),
        }));
        const selectedGroup = (payload?.groupKey && store.groups?.[payload.groupKey])
          ? payload.groupKey
          : (groups[0]?.key || '');
        const dates = selectedGroup
          ? Object.keys(store.groups[selectedGroup]?.days || {}).sort().reverse()
          : [formatLocalDate()];
        const selectedDate = (payload?.date && dates.includes(payload.date))
          ? payload.date
          : (dates[0] || formatLocalDate());
        const bucket = selectedGroup ? store.groups[selectedGroup]?.days?.[selectedDate] : null;
        const analytics = computeAnalytics(bucket || createEmptyDayBucket(selectedDate));
        const reportText = formatDailyReportText(analytics, {
          groupLabel: selectedGroup ? formatGroupLabel(selectedGroup) : '本群',
          topN: Number(config?.topCount) || 5,
        });
        return {
          ok: true,
          groups: groups.map(({ key, label }) => ({ key, label })),
          dates,
          selectedGroup,
          selectedDate,
          analytics,
          reportText,
        };
      },
    },
    renderPanel: {
      label: '渲染群聊日报看板',
      hidden: true,
      run: async () => ({ ok: true, html: buildDashboardHtml() }),
    },
    previewToday: {
      label: '预览今日全群汇总',
      description: '快速输出今日已记录的各群活跃概况',
      run: async ({ extensionDir }) => {
        const store = loadStore(extensionDir);
        const today = formatLocalDate();
        const rows = [];
        for (const [k, g] of Object.entries(store.groups || {})) {
          const b = g?.days?.[today];
          if (!b) continue;
          const a = computeAnalytics(b);
          rows.push({ group: g.label || k, messages: a.totalMessages, participants: a.participantCount, peak: a.peakPeriod });
        }
        return { date: today, groups: rows };
      },
    },
  },
};
