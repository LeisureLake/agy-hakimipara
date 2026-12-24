/**
 * Steam 状态监控 · 开黑雷达 (steam-status-monitor)
 * 移植自 Maoer233/astrbot_plugin_steam_status_monitor (MIT, Copyright (c) 2025 Maoer)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySessionTransition,
  fetchPlayerSummaries,
  fetchRecentlyPlayedGames,
  formatDuration,
  formatPersonaState,
  parseSteamInput,
  resolveLogicalDayKey,
  resolveVanityViaSteam,
} from './steam-core.mjs';
import { buildSteamPanelHtml } from './panel.mjs';

const EXTENSION_META = {
  id: 'steam-status-monitor',
  name: 'Steam 状态监控 · 开黑雷达',
  version: '1.0.0',
  description: '移植自 Maoer233/astrbot_plugin_steam_status_monitor：支持 SteamID64/好友码/自定义链接多格式绑定、批量状态查询、180秒防抖游玩会话状态机、凌晨4点分界时长排行与控制台雷达面板。',
  module: 'channels',
  capsuleId: 'steam-status-monitor',
  capsuleLabel: 'Steam 监控',
  author: 'Maoer233 (Ported by guyuedai)',
  license: 'MIT',
  homepage: 'https://github.com/Maoer233/astrbot_plugin_steam_status_monitor',
};

const WAKE_TOPIC_RE = /(?:steam|开黑|上号|在玩什么|打什么游戏|谁在玩|玩啥游戏|喜加一)/i;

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
  const base = root ? path.join(root, '.hakimi-cache') : path.join(os.tmpdir(), 'hakimi-steam-status-monitor');
  return path.join(base, 'steam-monitor-v1.json');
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
  cachedStore = {
    schema: 1,
    groups: {},
    snapshots: {},
    sessions: {},
    playLogs: [],
    events: [],
    lastPollAt: 0,
  };
  return cachedStore;
}

function saveStore(extensionDir, store) {
  if (Array.isArray(store.events) && store.events.length > 80) {
    store.events = store.events.slice(-80);
  }
  if (Array.isArray(store.playLogs) && store.playLogs.length > 600) {
    store.playLogs = store.playLogs.slice(-600);
  }
  const fp = resolveStorePath(extensionDir);
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, fp);
  } catch {}
}

function getGroupBucket(store, groupKey) {
  const k = String(groupKey || 'default').trim() || 'default';
  if (!store.groups[k]) {
    store.groups[k] = { enabled: true, players: [] };
  }
  return store.groups[k];
}

function formatTimeHHMM(tsMs) {
  const d = new Date(tsMs);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function resolveSteamIdAny(rawInput, apiKey) {
  const parsed = parseSteamInput(rawInput);
  if (parsed.kind === 'steamid64') return parsed.steamId64;
  if (parsed.kind === 'vanity') {
    return resolveVanityViaSteam(parsed.vanity, apiKey);
  }
  throw new Error(parsed.error || '无法识别的 Steam 标识');
}

function findPlayerInGroup(bucket, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  const parsed = parseSteamInput(query);
  const directId = parsed.kind === 'steamid64' ? parsed.steamId64 : '';
  return (bucket.players || []).find(
    (p) => p.steamId64 === directId
      || p.steamId64 === q
      || String(p.alias || '').toLowerCase() === q
      || String(p.personaName || '').toLowerCase() === q,
  ) || null;
}

async function pollSteamIds(store, steamIds, config) {
  const apiKey = String(config?.steamApiKey || '').trim();
  if (!steamIds.length) return { updated: [], notices: [] };
  const summaries = await fetchPlayerSummaries(steamIds, apiKey);
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const notices = [];

  for (const snap of summaries) {
    const sid = snap.steamid;
    store.snapshots[sid] = { ...snap, fetchedAt: nowMs };

    // Update cached personaName across groups
    for (const g of Object.values(store.groups || {})) {
      for (const p of g.players || []) {
        if (p.steamId64 === sid && snap.personaname) {
          p.personaName = snap.personaname;
        }
      }
    }

    const prevSession = store.sessions[sid] || null;
    const { session: nextSession, events } = applySessionTransition(prevSession, snap, nowSec);
    store.sessions[sid] = nextSession;

    for (const ev of events) {
      if (ev.kind === 'started') {
        const msg = `🎮 ${snap.personaname} 开始游玩《${ev.session.gameName}》`;
        store.events.push({ ts: nowMs, sid, kind: 'started', text: msg });
        notices.push(msg);
      } else if (ev.kind === 'closed') {
        const dur = Number(ev.session.durationMin) || 0;
        const msg = `🏁 ${snap.personaname} 结束了《${ev.session.gameName}》（约 ${formatDuration(dur)}）`;
        store.events.push({ ts: nowMs, sid, kind: 'closed', text: msg });
        if (dur >= 1) {
          store.playLogs.push({
            sid,
            name: snap.personaname,
            gameName: ev.session.gameName,
            durationMin: dur,
            dayKey: resolveLogicalDayKey((ev.session.startedAt || nowSec) * 1000),
            ts: nowMs,
          });
        }
      }
    }
  }
  store.lastPollAt = nowMs;
  return { updated: summaries, notices };
}

function buildGroupRanking(store, groupKey, days = 7) {
  const clampedDays = Math.max(1, Math.min(90, Number(days) || 7));
  const cutoffDay = resolveLogicalDayKey(Date.now() - (clampedDays - 1) * 24 * 3600_000);
  const bucket = getGroupBucket(store, groupKey);
  const memberSet = new Set((bucket.players || []).map((p) => p.steamId64));
  const nameMap = new Map((bucket.players || []).map((p) => [p.steamId64, p.alias || p.personaName || p.steamId64]));

  const agg = new Map();
  for (const log of store.playLogs || []) {
    if (memberSet.size > 0 && !memberSet.has(log.sid)) continue;
    if (log.dayKey < cutoffDay) continue;
    const cur = agg.get(log.sid) || { sid: log.sid, name: nameMap.get(log.sid) || log.name || log.sid, totalMin: 0, sessions: 0 };
    cur.totalMin += Number(log.durationMin) || 0;
    cur.sessions += 1;
    agg.set(log.sid, cur);
  }
  // Include active playing sessions so ongoing gameplay shows up
  const nowSec = Math.floor(Date.now() / 1000);
  for (const sid of memberSet) {
    const s = store.sessions?.[sid];
    if (s && s.state === 'playing' && s.startedAt) {
      const ongoingMin = Math.max(0, (nowSec - s.startedAt) / 60);
      if (ongoingMin >= 1) {
        const cur = agg.get(sid) || { sid, name: nameMap.get(sid) || sid, totalMin: 0, sessions: 0 };
        cur.totalMin += ongoingMin;
        cur.sessions += 1;
        agg.set(sid, cur);
      }
    }
  }

  return [...agg.values()]
    .sort((a, b) => b.totalMin - a.totalMin)
    .map((item) => ({
      ...item,
      totalMin: Math.round(item.totalMin),
      durationLabel: formatDuration(item.totalMin),
    }));
}

function formatGroupListText(store, groupKey) {
  const bucket = getGroupBucket(store, groupKey);
  if (!bucket.players.length) {
    return '🎮 本群尚未绑定任何 Steam 账号。\n使用 `/steam add <SteamID64|好友码|主页链接> [备注]` 添加关注！';
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = bucket.players.map((p) => {
    const snap = store.snapshots?.[p.steamId64] || null;
    const st = formatPersonaState(snap);
    const sess = store.sessions?.[p.steamId64];
    const displayName = p.alias ? `${p.alias} (${snap?.personaname || p.personaName || p.steamId64})` : (snap?.personaname || p.personaName || p.steamId64);
    let durHint = '';
    if (st.inGame && sess?.state === 'playing' && sess.startedAt) {
      durHint = ` · 已玩 ${formatDuration((nowSec - sess.startedAt) / 60)}`;
    }
    return {
      order: st.inGame ? 0 : (st.online ? 1 : 2),
      line: `${st.emoji} ${displayName} — ${st.label}${durHint}`,
    };
  }).sort((a, b) => a.order - b.order);

  const inGameCnt = rows.filter((r) => r.order === 0).length;
  const onlineCnt = rows.filter((r) => r.order <= 1).length;
  return [
    `🎮 Steam 实时开黑雷达（游戏中 ${inGameCnt} / 在线 ${onlineCnt} / 共 ${rows.length} 人）`,
    bucket.enabled === false ? '⏸️ 当前群监控开关已暂停（发送 /steam on 恢复）' : '',
    ...rows.map((r) => r.line),
  ].filter(Boolean).join('\n');
}

function buildSteamHelpText() {
  return [
    '🎮 Steam 状态监控 · 指令指南（移植自 Maoer233）',
    '• /steam 或 /steam list — 刷新并查看本群玩家实时状态',
    '• /steam add <SteamID64|好友码|主页链接> [备注] — 添加监控',
    '• /steam del <SteamID64|好友码|备注> — 移除监控',
    '• /steam check <SteamID64|好友码|主页链接> — 临时单查状态',
    '• /steam recent <SteamID64|好友码|备注> — 查看近两周常玩（需 API Key）',
    '• /steam rank [天数] — 游玩时长排行（默认 7 天，凌晨 04:00 分界）',
    '• /steam on / /steam off — 开启或暂停本群监控',
  ].join('\n');
}

export default {
  ...EXTENSION_META,
  capabilities: ['network', 'filesystem'],
  menuGroup: '游戏订阅',
  menuAliases: ['steam', '开黑', '游玩排行'],
  menuCommands: [
    { cmd: '/steam', usage: '/steam [list|who]', desc: '查看本群 Steam 玩家在线与游玩状态', scope: 'all' },
    { cmd: '/steam add', usage: '/steam add <SteamID/好友码/链接> [备注]', desc: '绑定 Steam 账号', scope: 'all' },
    { cmd: '/steam del', usage: '/steam del <SteamID/备注>', desc: '取消绑定 Steam 账号', scope: 'all' },
    { cmd: '/steam check', usage: '/steam check <SteamID/好友码/链接>', desc: '临时单查玩家状态', scope: 'all' },
    { cmd: '/steam recent', usage: '/steam recent <SteamID/备注>', desc: '查看近两周常玩游戏', scope: 'all' },
    { cmd: '/steam rank', usage: '/steam rank [天数]', desc: '群友游玩时长排行榜', scope: 'all' },
  ],

  settings: [
    {
      key: 'steamApiKey',
      label: 'Steam Web API Key',
      type: 'password',
      secret: true,
      default: '',
      placeholder: '在 steamcommunity.com/dev/apikey 获取（留空自动回退公开 XML 模式）',
      description: '配置后支持百人批量高速查询与近两周常玩统计；留空时自动使用 Steam 社区公开 XML',
    },
    {
      key: 'maxGroupSize',
      label: '单群最大监控人数',
      type: 'number',
      default: 20,
      min: 1,
      max: 100,
      step: 1,
    },
    {
      key: 'cacheTtlSeconds',
      label: '查询缓存秒数',
      type: 'number',
      default: 60,
      min: 15,
      max: 600,
      step: 15,
      description: '防止高频重复调用 Steam API 触发 429 限流',
    },
    {
      key: 'enableWakeInject',
      label: '开启开黑话题唤醒联动',
      type: 'boolean',
      default: true,
      description: '仅当群聊提及 Steam/开黑/打游戏时注入当前在线游玩名单，闲聊 0 额外 Token',
    },
    {
      key: 'tickPollMinutes',
      label: '后台定时轮询间隔（分钟）',
      type: 'number',
      default: 5,
      min: 2,
      max: 60,
      step: 1,
      description: '授权 onTick 定时调度后，后台检测游戏启动并通知主人私聊的最小间隔',
    },
  ],

  commands: {
    '/steam': async ({ sessionKey, argsText, config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const groupKey = String(sessionKey || 'default');
      const bucket = getGroupBucket(store, groupKey);
      const parts = String(argsText || '').trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || 'list').toLowerCase();
      const apiKey = String(config?.steamApiKey || '').trim();

      if (sub === 'help' || sub === '帮助') {
        return { handled: true, reply: buildSteamHelpText() };
      }

      if (sub === 'on' || sub === '开启') {
        bucket.enabled = true;
        saveStore(extensionDir, store);
        return { handled: true, reply: '✅ 已开启本群 Steam 状态监控。' };
      }

      if (sub === 'off' || sub === '关闭') {
        bucket.enabled = false;
        saveStore(extensionDir, store);
        return { handled: true, reply: '⏸️ 已暂停本群 Steam 状态监控（历史时长数据已保留）。' };
      }

      if (sub === 'add' || sub === 'addid' || sub === '绑定') {
        const target = parts[1] || '';
        const alias = parts.slice(2).join(' ').trim().slice(0, 24);
        if (!target) {
          return { handled: true, reply: '用法：`/steam add <SteamID64|8位好友码|主页链接> [备注]`' };
        }
        const maxSize = Math.max(1, Math.min(100, Number(config?.maxGroupSize) || 20));
        if (bucket.players.length >= maxSize) {
          return { handled: true, reply: `本群监控人数已达上限（${maxSize} 人），请先移除不活跃账号。` };
        }
        try {
          const sid = await resolveSteamIdAny(target, apiKey);
          const existing = bucket.players.find((p) => p.steamId64 === sid);
          if (existing) {
            if (alias) existing.alias = alias;
            saveStore(extensionDir, store);
            return { handled: true, reply: `ℹ️ SteamID \`${sid}\` 已在本群列表中${alias ? `，备注已更新为「${alias}」` : ''}。` };
          }
          bucket.players.push({ steamId64: sid, alias, personaName: '', addedAt: Date.now() });
          try {
            await pollSteamIds(store, [sid], config);
          } catch {}
          saveStore(extensionDir, store);
          const snap = store.snapshots?.[sid];
          const st = formatPersonaState(snap);
          return {
            handled: true,
            reply: `✅ 已绑定 ${alias || snap?.personaname || sid} (\`${sid}\`)\n当前状态：${st.emoji} ${st.label}`,
          };
        } catch (err) {
          return { handled: true, reply: `❌ 绑定失败：${err?.message || err}` };
        }
      }

      if (sub === 'del' || sub === 'delid' || sub === 'remove' || sub === '解绑') {
        const target = parts.slice(1).join(' ').trim();
        if (!target) return { handled: true, reply: '用法：`/steam del <SteamID64|好友码|备注>`' };
        const hit = findPlayerInGroup(bucket, target);
        if (!hit) return { handled: true, reply: `未在本群监控列表中找到「${target}」。` };
        bucket.players = bucket.players.filter((p) => p.steamId64 !== hit.steamId64);
        saveStore(extensionDir, store);
        return { handled: true, reply: `🗑️ 已移除 ${hit.alias || hit.personaName || hit.steamId64} (\`${hit.steamId64}\`)。` };
      }

      if (sub === 'check' || sub === '查') {
        const target = parts[1] || '';
        if (!target) return { handled: true, reply: '用法：`/steam check <SteamID64|好友码|主页链接>`' };
        try {
          const hit = findPlayerInGroup(bucket, target);
          const sid = hit ? hit.steamId64 : await resolveSteamIdAny(target, apiKey);
          const list = await fetchPlayerSummaries([sid], apiKey);
          const snap = list[0];
          if (!snap) return { handled: true, reply: `未查询到 SteamID \`${sid}\` 的公开资料。` };
          const st = formatPersonaState(snap);
          return {
            handled: true,
            reply: `🔎 Steam 状态查询\n昵称：${snap.personaname}\nID：${snap.steamid}\n状态：${st.emoji} ${st.label}\n主页：${snap.profileurl}`,
          };
        } catch (err) {
          return { handled: true, reply: `❌ 查询失败：${err?.message || err}` };
        }
      }

      if (sub === 'recent' || sub === '最近') {
        const target = parts[1] || '';
        if (!target) return { handled: true, reply: '用法：`/steam recent <SteamID64|好友码|备注>`' };
        try {
          const hit = findPlayerInGroup(bucket, target);
          const sid = hit ? hit.steamId64 : await resolveSteamIdAny(target, apiKey);
          const games = await fetchRecentlyPlayedGames(sid, apiKey);
          if (!games.length) {
            return { handled: true, reply: `🕹️ \`${sid}\` 近两周没有公开的 Steam 游玩记录（或游戏详情设为私密）。` };
          }
          const lines = [`🕹️ ${hit?.alias || hit?.personaName || sid} 近两周常玩 Top ${games.length}`];
          games.slice(0, 8).forEach((g, idx) => {
            lines.push(`${idx + 1}. ${g.name} — 近两周 ${formatDuration(g.playtime2WeeksMin)}（总计 ${formatDuration(g.playtimeForeverMin)}）`);
          });
          return { handled: true, reply: lines.join('\n') };
        } catch (err) {
          return { handled: true, reply: `❌ 获取失败：${err?.message || err}` };
        }
      }

      if (sub === 'rank' || sub === '排行') {
        const days = Number(parts[1]) || 7;
        const ranks = buildGroupRanking(store, groupKey, days);
        if (!ranks.length) {
          return { handled: true, reply: `🏆 近 ${days} 日 Steam 游玩排行\n暂无已记录的游玩时长，绑定好友并刷新后会自动累计~` };
        }
        const medals = ['🥇', '🥈', '🥉'];
        const lines = [`🏆 本群近 ${days} 日 Steam 游玩时长榜（凌晨 04:00 日界线）`];
        ranks.slice(0, 10).forEach((r, idx) => {
          lines.push(`${medals[idx] || `${idx + 1}.`} ${r.name} — ${r.durationLabel}（${r.sessions} 局）`);
        });
        return { handled: true, reply: lines.join('\n') };
      }

      // Default: list / who / refresh
      const force = sub === 'refresh' || sub === '刷新';
      const ttlMs = Math.max(15, Number(config?.cacheTtlSeconds) || 60) * 1000;
      const ids = bucket.players.map((p) => p.steamId64);
      if (ids.length && (force || Date.now() - (store.lastPollAt || 0) >= ttlMs)) {
        try {
          await pollSteamIds(store, ids, config);
          saveStore(extensionDir, store);
        } catch (err) {
          return { handled: true, reply: `⚠️ 刷新 Steam 状态失败（${err?.message || err}），以下为缓存状态：\n\n${formatGroupListText(store, groupKey)}` };
        }
      }
      return {
        handled: true,
        reply: formatGroupListText(store, groupKey),
        recordToHistory: true,
        historySummary: `[steam-status-monitor] 已返回本群 ${ids.length} 名 Steam 玩家实时状态`,
      };
    },
  },

  hooks: {
    onBeforeWake: async ({ sessionKey, recentUserText, config, extensionDir }) => {
      if (config?.enableWakeInject === false) return {};
      if (!WAKE_TOPIC_RE.test(String(recentUserText || ''))) return {};
      const store = loadStore(extensionDir);
      const bucket = store.groups?.[sessionKey];
      if (!bucket || !bucket.players?.length) return {};
      const playing = [];
      const online = [];
      for (const p of bucket.players) {
        const snap = store.snapshots?.[p.steamId64];
        const st = formatPersonaState(snap);
        const nm = p.alias || snap?.personaname || p.personaName || p.steamId64;
        if (st.inGame) playing.push(`${nm}正在玩《${snap.gameextrainfo || '未知游戏'}》`);
        else if (st.online) online.push(nm);
      }
      if (!playing.length && !online.length) return {};
      const parts = [];
      if (playing.length) parts.push(`正在游戏：${playing.slice(0, 5).join('、')}`);
      if (online.length) parts.push(`在线空闲：${online.slice(0, 5).join('、')}`);
      return {
        extraPrompt: `[steam-status-monitor] 本群关注好友最新 Steam 状态：${parts.join('；')}。若群友在聊开黑或打游戏，可自然顺口提及。`,
      };
    },

    onTick: async ({ nowMs, config, extensionDir }) => {
      const store = loadStore(extensionDir);
      const intervalMs = Math.max(2, Number(config?.tickPollMinutes) || 5) * 60_000;
      const now = Number(nowMs) || Date.now();
      if (now - (store.lastPollAt || 0) < intervalMs) return {};

      const allIds = [];
      for (const g of Object.values(store.groups || {})) {
        if (g?.enabled === false) continue;
        for (const p of g?.players || []) allIds.push(p.steamId64);
      }
      if (!allIds.length) return {};
      try {
        const { notices } = await pollSteamIds(store, allIds, config);
        saveStore(extensionDir, store);
        if (!notices.length) return {};
        return {
          deliveries: [
            {
              target: 'owner_private',
              text: `🎮 Steam 开黑动态提醒\n${notices.slice(0, 6).join('\n')}`.slice(0, 480),
            },
          ],
        };
      } catch {
        return {};
      }
    },
  },

  setupGuide: async ({ config, extensionDir }) => {
    const store = loadStore(extensionDir);
    const hasKey = Boolean(String(config?.steamApiKey || '').trim());
    const totalTracked = new Set(
      Object.values(store.groups || {}).flatMap((g) => (g?.players || []).map((p) => p.steamId64)),
    ).size;
    return {
      title: 'Steam 状态监控 · 开黑雷达',
      summary: '移植自 Maoer233/astrbot_plugin_steam_status_monitor (MIT)。支持多格式 SteamID 绑定、批量状态拉取、180s 防抖会话状态机与凌晨 04:00 分界游玩排行。',
      panelAction: 'renderPanel',
      panelTitle: 'Steam 开黑雷达面板',
      panelHeight: 680,
      checks: [
        {
          id: 'api-key',
          label: 'Steam Web API Key',
          status: hasKey ? 'ok' : 'info',
          detail: hasKey
            ? '已配置官方 API Key（支持百人批量查询与近两周常玩）'
            : '未填写 API Key，当前自动使用 Steam 公开 XML 主页兜底（仍可绑定与查状态）',
        },
        {
          id: 'tracked',
          label: '已关注 Steam 账号',
          status: totalTracked > 0 ? 'ok' : 'info',
          detail: `当前共监控 ${totalTracked} 个独立 Steam 账号`,
        },
      ],
      links: [
        {
          label: '原项目仓库 · Maoer233/astrbot_plugin_steam_status_monitor',
          url: 'https://github.com/Maoer233/astrbot_plugin_steam_status_monitor',
          license: 'MIT',
        },
        {
          label: '申请官方 Steam Web API Key',
          url: 'https://steamcommunity.com/dev/apikey',
        },
      ],
    };
  },

  actions: {
    getRadarState: {
      label: '读取雷达状态',
      hidden: true,
      timeoutMs: 15_000,
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const groups = Object.keys(store.groups || {});
        if (!groups.length) groups.push('default');
        const selectedGroup = (payload?.groupKey && store.groups?.[payload.groupKey])
          ? payload.groupKey
          : groups[0];
        const bucket = getGroupBucket(store, selectedGroup);
        let notice = '';
        if (payload?.refresh && bucket.players.length) {
          try {
            const { updated } = await pollSteamIds(store, bucket.players.map((p) => p.steamId64), config);
            saveStore(extensionDir, store);
            notice = `已刷新 ${updated.length} 位玩家状态`;
          } catch (err) {
            notice = `刷新遇错：${err?.message || err}`;
          }
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const players = bucket.players.map((p) => {
          const snap = store.snapshots?.[p.steamId64] || null;
          const st = formatPersonaState(snap);
          const sess = store.sessions?.[p.steamId64];
          const sessionHint = st.inGame && sess?.state === 'playing' && sess.startedAt
            ? `已玩 ${formatDuration((nowSec - sess.startedAt) / 60)}`
            : (snap?.fetchedAt ? `更新于 ${formatTimeHHMM(snap.fetchedAt)}` : '未刷新');
          return {
            steamId64: p.steamId64,
            displayName: p.alias || snap?.personaname || p.personaName || p.steamId64,
            inGame: st.inGame,
            online: st.online,
            stateEmoji: st.emoji,
            stateLabel: st.label,
            sessionHint,
          };
        });
        const ranking = buildGroupRanking(store, selectedGroup, 7).slice(0, 10);
        const events = (store.events || []).slice(-12).reverse().map((e) => ({
          timeLabel: formatTimeHHMM(e.ts),
          text: e.text,
        }));
        return { ok: true, groups, selectedGroup, players, ranking, events, notice };
      },
    },
    addPlayer: {
      label: '绑定 Steam 玩家',
      hidden: true,
      timeoutMs: 12_000,
      run: async ({ payload, config, extensionDir }) => {
        const store = loadStore(extensionDir);
        const groupKey = String(payload?.groupKey || 'default').trim() || 'default';
        const bucket = getGroupBucket(store, groupKey);
        const apiKey = String(config?.steamApiKey || '').trim();
        try {
          const sid = await resolveSteamIdAny(payload?.input || '', apiKey);
          const alias = String(payload?.alias || '').trim().slice(0, 24);
          const hit = bucket.players.find((p) => p.steamId64 === sid);
          if (hit) {
            if (alias) hit.alias = alias;
          } else {
            bucket.players.push({ steamId64: sid, alias, personaName: '', addedAt: Date.now() });
          }
          try { await pollSteamIds(store, [sid], config); } catch {}
          saveStore(extensionDir, store);
          return { ok: true, steamId64: sid, message: `已绑定 ${alias || sid}` };
        } catch (err) {
          return { ok: false, error: err?.message || String(err) };
        }
      },
    },
    removePlayer: {
      label: '移除 Steam 玩家',
      hidden: true,
      run: async ({ payload, extensionDir }) => {
        const store = loadStore(extensionDir);
        const groupKey = String(payload?.groupKey || 'default').trim() || 'default';
        const bucket = getGroupBucket(store, groupKey);
        const target = String(payload?.target || '').trim();
        bucket.players = bucket.players.filter((p) => p.steamId64 !== target);
        saveStore(extensionDir, store);
        return { ok: true, message: `已移除 ${target}` };
      },
    },
    renderPanel: {
      label: '渲染 Steam 雷达面板',
      hidden: true,
      run: async () => ({ ok: true, html: buildSteamPanelHtml() }),
    },
  },
};
