import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectLocalNcm,
  enrichTrackWithNetease,
  formatSourceAppLabel,
  getLyricsWindowAt,
  listMediaSources,
  sendWindowsMediaKey,
} from './ncm-detector.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(here)) === '.hakimi-cache' ? path.resolve(here, '../..') : here;
const cacheDir = path.join(root, '.hakimi-cache');
const stateFile = path.join(cacheDir, 'local-ncm-state.json');

const DEFAULT_CONFIG = {
  enabled: true,
  injectMode: 'smart',
  allowGroups: false,
  matchNeteaseMeta: true,
  pollIntervalSec: 8,
  processName: 'cloudmusic',
};

function normalizeConfig(raw = {}) {
  const poll = Number(raw?.pollIntervalSec);
  const mode = ['smart', 'always', 'off'].includes(String(raw?.injectMode || ''))
    ? String(raw.injectMode)
    : 'smart';
  return {
    enabled: raw?.enabled !== false,
    injectMode: mode,
    allowGroups: raw?.allowGroups === true,
    matchNeteaseMeta: raw?.matchNeteaseMeta !== false,
    pollIntervalSec: Number.isFinite(poll) ? Math.min(60, Math.max(3, Math.round(poll))) : 8,
    processName: String(raw?.processName || 'cloudmusic').trim().slice(0, 48) || 'cloudmusic',
  };
}

let liveConfig = { ...DEFAULT_CONFIG };
let pollTimer = null;
let pollInFlight = false;
let enrichInFlightKey = '';

const state = {
  running: false,
  source: 'idle',
  sourceTarget: 'auto', // 'auto' | 'smtc:<appId>' | 'win:<processName>'
  sourceLabel: '',
  sources: [],
  lastPollAt: 0,
  lastError: '',
  current: null, // { key, title, artist, album, playing, positionSec, positionSyncedAt, durationSec, source, sourceApp, sourceLabel, detectedAt, meta }
  prevTrack: null, // { title, artist, switchedAt }
  together: {
    active: false,
    startedAt: 0,
    tracks: [], // [{ key, title, artist, album, startedAt }]
  },
  history: [],   // [{ key, title, artist, album, songId, songUrl, detectedAt }]
  metaCache: {}, // key -> { songId, matchedName, matchedArtist, album, durationSec, coverDataUrl, lyrics, timedLyrics, tLyrics, songUrl, cachedAt }
};

function loadPersistedState() {
  try {
    if (!fs.existsSync(stateFile)) return;
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (Array.isArray(parsed?.history)) state.history = parsed.history.slice(0, 30);
    if (parsed?.metaCache && typeof parsed.metaCache === 'object') {
      state.metaCache = parsed.metaCache;
    }
    if (typeof parsed?.sourceTarget === 'string' && parsed.sourceTarget.trim()) {
      state.sourceTarget = parsed.sourceTarget.trim();
    }
    if (parsed?.together && typeof parsed.together === 'object') {
      state.together = {
        active: Boolean(parsed.together.active),
        startedAt: Number(parsed.together.startedAt) || 0,
        tracks: Array.isArray(parsed.together.tracks) ? parsed.together.tracks.slice(0, 40) : [],
      };
    }
  } catch {}
}

function savePersistedState() {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const entries = Object.entries(state.metaCache);
    if (entries.length > 50) {
      entries.sort((a, b) => (b[1]?.cachedAt || 0) - (a[1]?.cachedAt || 0));
      state.metaCache = Object.fromEntries(entries.slice(0, 50));
    }
    const payload = JSON.stringify({
      sourceTarget: state.sourceTarget || 'auto',
      history: state.history.slice(0, 30),
      together: {
        active: state.together.active,
        startedAt: state.together.startedAt,
        tracks: state.together.tracks.slice(0, 40),
      },
      metaCache: state.metaCache,
    });
    fs.writeFileSync(stateFile + '.tmp', payload, 'utf8');
    fs.renameSync(stateFile + '.tmp', stateFile);
  } catch {}
}

function trackKeyOf(title, artist) {
  return `${String(title || '').trim().toLowerCase()}::${String(artist || '').trim().toLowerCase()}`;
}

function getEstimatedPositionSec(cur = state.current, now = Date.now()) {
  if (!cur) return 0;
  let pos = Number(cur.positionSec) || 0;
  if (cur.playing && cur.positionSyncedAt) {
    pos += Math.max(0, (now - cur.positionSyncedAt) / 1000);
  }
  const dur = Number(cur.durationSec) || Number(cur.meta?.durationSec) || 0;
  if (dur > 0) pos = Math.min(dur, pos);
  return Math.max(0, Math.round(pos * 10) / 10);
}

function recordTogetherTrack(track) {
  if (!state.together.active || !track?.title) return;
  const top = state.together.tracks[0];
  if (top && top.key === track.key) {
    if (track.album && !top.album) top.album = track.album;
    return;
  }
  state.together.tracks.unshift({
    key: track.key,
    title: track.title,
    artist: track.artist || '',
    album: track.album || track.meta?.album || '',
    startedAt: Date.now(),
  });
  state.together.tracks = state.together.tracks.slice(0, 40);
  savePersistedState();
}

function recordHistory(track) {
  if (!track?.title) return;
  const top = state.history[0];
  if (top && top.key === track.key) {
    if (track.meta?.songId && !top.songId) {
      top.songId = track.meta.songId;
      top.songUrl = track.meta.songUrl || '';
      top.album = track.meta.album || top.album || '';
      savePersistedState();
    }
    return;
  }
  state.history.unshift({
    key: track.key,
    title: track.title,
    artist: track.artist || '',
    album: track.album || track.meta?.album || '',
    songId: track.meta?.songId || '',
    songUrl: track.meta?.songUrl || '',
    detectedAt: track.detectedAt || Date.now(),
  });
  state.history = state.history.slice(0, 30);
  savePersistedState();
}

async function ensureMetaEnriched(track, cfg) {
  if (!cfg.matchNeteaseMeta || !track?.title) return;
  const key = track.key;
  const cached = state.metaCache[key];
  // 如果旧缓存缺少 timedLyrics，则重新拉取一次补全时间戳歌词
  if (cached && Array.isArray(cached.timedLyrics)) {
    track.meta = cached;
    if (!track.album && cached.album) track.album = cached.album;
    if (!track.durationSec && cached.durationSec) track.durationSec = cached.durationSec;
    recordHistory(track);
    return;
  }
  if (enrichInFlightKey === key) return;
  enrichInFlightKey = key;
  try {
    const meta = await enrichTrackWithNetease(track.title, track.artist);
    if (meta) {
      state.metaCache[key] = { ...meta, cachedAt: Date.now() };
      if (state.current && state.current.key === key) {
        state.current.meta = state.metaCache[key];
        if (!state.current.album && meta.album) state.current.album = meta.album;
        if (!state.current.durationSec && meta.durationSec) state.current.durationSec = meta.durationSec;
        recordHistory(state.current);
        recordTogetherTrack(state.current);
      } else {
        savePersistedState();
      }
    }
  } finally {
    if (enrichInFlightKey === key) enrichInFlightKey = '';
  }
}

async function pollOnce(cfgOverride = null, { waitForMeta = false } = {}) {
  const cfg = cfgOverride ? normalizeConfig(cfgOverride) : liveConfig;
  if (pollInFlight) return getSnapshot();
  pollInFlight = true;
  try {
    const res = await detectLocalNcm({ processName: cfg.processName, sourceTarget: state.sourceTarget });
    const now = Date.now();
    state.running = Boolean(res.running);
    state.source = res.source || 'idle';
    state.sourceLabel = res.sourceLabel || '';
    state.lastPollAt = now;
    state.lastError = res.error || '';

    if (!res.running || !res.track?.title) {
      if (!res.running) {
        state.current = null;
        if (state.together.active) {
          state.together.active = false;
          savePersistedState();
          restartPoller(liveConfig);
        }
      } else if (res.source === 'idle') {
        state.current = null;
      }
      return getSnapshot();
    }

    const key = trackKeyOf(res.track.title, res.track.artist);
    const isSame = state.current && state.current.key === key;
    if (!isSame && state.current?.title) {
      state.prevTrack = {
        title: state.current.title,
        artist: state.current.artist || '',
        switchedAt: now,
      };
    }

    const cachedMeta = state.metaCache[key] || (isSame ? state.current.meta : null);
    const hasValidTimed = Boolean(cachedMeta && Array.isArray(cachedMeta.timedLyrics));

    let positionSec = 0;
    let positionSyncedAt = now;
    let playing = res.track.playing !== false;

    if (res.source === 'smtc') {
      positionSec = Number(res.track.positionSec) || 0;
      positionSyncedAt = now;
      playing = Boolean(res.track.playing);
    } else if (isSame) {
      // 窗口标题模式保留已推算/手动校准的进度与暂停状态
      positionSec = Number(state.current.positionSec) || 0;
      positionSyncedAt = state.current.positionSyncedAt || now;
      playing = state.current.playing !== false;
    } else {
      positionSec = 0;
      positionSyncedAt = now;
      playing = true;
    }

    state.current = {
      key,
      title: res.track.title,
      artist: res.track.artist || '',
      album: res.track.album || cachedMeta?.album || '',
      playing,
      positionSec,
      positionSyncedAt,
      durationSec: Number(res.track.durationSec) || Number(cachedMeta?.durationSec) || 0,
      source: res.source,
      sourceApp: res.sourceApp || '',
      sourceLabel: res.sourceLabel || formatSourceAppLabel(res.sourceApp || cfg.processName),
      detectedAt: isSame ? state.current.detectedAt : now,
      meta: cachedMeta || null,
    };

    recordHistory(state.current);
    recordTogetherTrack(state.current);

    if (cfg.matchNeteaseMeta && !hasValidTimed) {
      if (waitForMeta) {
        await ensureMetaEnriched(state.current, cfg);
      } else {
        void ensureMetaEnriched(state.current, cfg);
      }
    }
    return getSnapshot();
  } finally {
    pollInFlight = false;
  }
}

function effectivePollSec(cfg) {
  const base = cfg.pollIntervalSec;
  // 一起听模式下自动加速到最多 4 秒一次，切歌反馈更跟手
  return state.together.active ? Math.min(base, 4) : base;
}

function restartPoller(cfg) {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  liveConfig = normalizeConfig(cfg);
  if (!liveConfig.enabled) return;
  const ms = effectivePollSec(liveConfig) * 1000;
  pollTimer = setInterval(() => {
    void pollOnce(liveConfig);
  }, ms);
  pollTimer.unref?.();
}

function setTogetherActive(active, cfg = liveConfig) {
  const next = Boolean(active);
  if (next === state.together.active) return;
  state.together.active = next;
  if (next) {
    state.together.startedAt = Date.now();
    state.together.tracks = [];
    if (state.current?.title) {
      recordTogetherTrack(state.current);
    }
  }
  savePersistedState();
  restartPoller(cfg);
}

function getSnapshot() {
  const now = Date.now();
  const cur = state.current;
  const posSec = cur ? getEstimatedPositionSec(cur, now) : 0;
  const timedLyrics = Array.isArray(cur?.meta?.timedLyrics) ? cur.meta.timedLyrics : [];
  const lyricsWindow = timedLyrics.length ? getLyricsWindowAt(timedLyrics, posSec, 3) : { currentIndex: -1, lines: [] };

  return {
    running: state.running,
    source: state.source,
    sourceTarget: state.sourceTarget || 'auto',
    sourceLabel: state.sourceLabel || '',
    sources: state.sources,
    lastPollAt: state.lastPollAt,
    lastError: state.lastError,
    together: {
      active: state.together.active,
      startedAt: state.together.startedAt,
      elapsedMin: state.together.active && state.together.startedAt
        ? Math.max(0, Math.floor((now - state.together.startedAt) / 60_000))
        : 0,
      trackCount: state.together.tracks.length,
      tracks: state.together.tracks.slice(0, 20),
    },
    current: cur
      ? {
          title: cur.title,
          artist: cur.artist,
          album: cur.album,
          playing: cur.playing,
          positionSec: posSec,
          positionSyncedAt: now,
          durationSec: Number(cur.durationSec) || Number(cur.meta?.durationSec) || 0,
          source: cur.source,
          sourceApp: cur.sourceApp || '',
          sourceLabel: cur.sourceLabel || '',
          detectedAt: cur.detectedAt,
          songId: cur.meta?.songId || '',
          songUrl: cur.meta?.songUrl || '',
          coverDataUrl: cur.meta?.coverDataUrl || '',
          lyrics: Array.isArray(cur.meta?.lyrics) ? cur.meta.lyrics : [],
          timedLyrics,
          lyricsWindow,
        }
      : null,
    history: state.history.slice(0, 20),
    config: liveConfig,
  };
}

function isMusicTopic(text = '') {
  const s = String(text || '').slice(-260).toLowerCase();
  if (!s) return false;
  return /听歌|在听|一起听|放的什么|放什么歌|什么歌|这首歌|哪首歌|网易云|歌名|歌手|歌词|单曲循环|切歌|歌单|bgm|music|song|音乐|旋律|好听/.test(s);
}

function formatBeijingHm(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts) + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function fmtMmSs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

loadPersistedState();
restartPoller(DEFAULT_CONFIG);
setTimeout(() => {
  void pollOnce(liveConfig);
}, 1200).unref?.();

const hidden = (label, run, extra = {}) => ({ label, hidden: true, run, ...extra });

async function handleTogetherCommand(ctx) {
  if (ctx.isOwner !== true) return { handled: true };
  const arg = String(ctx.args || '').trim();
  if (/^(?:退出|关闭|停止|结束|off|stop|leave)$/i.test(arg)) {
    if (!state.together.active) return { handled: true, reply: '当前没有开启本机一起听模式。' };
    const mins = Math.max(1, Math.floor((Date.now() - state.together.startedAt) / 60_000));
    const cnt = state.together.tracks.length;
    setTogetherActive(false, ctx.config);
    return { handled: true, reply: `已退出本机一起听模式（本次共一起听了约 ${mins} 分钟、${cnt} 首歌）。` };
  }
  if (/^(?:状态|status)$/i.test(arg)) {
    const snap = getSnapshot();
    if (!snap.together.active) return { handled: true, reply: '本机一起听未开启。发送 /一起听 即可开始陪听。' };
    const cur = snap.current;
    return {
      handled: true,
      reply: cur
        ? `正在本机一起听（已陪听 ${snap.together.elapsedMin} 分钟 · 共 ${snap.together.trackCount} 首）：\n《${cur.title}》${cur.artist ? ' - ' + cur.artist : ''}（${fmtMmSs(cur.positionSec)} / ${fmtMmSs(cur.durationSec)}）`
        : `正在本机一起听（已陪听 ${snap.together.elapsedMin} 分钟），等待网易云播放歌曲…`,
    };
  }
  // 默认开启一起听
  setTogetherActive(true, ctx.config);
  const snap = await pollOnce(ctx.config, { waitForMeta: true });
  const cur = snap.current;
  if (!snap.running) {
    return { handled: true, reply: '已开启「本机一起听」模式！检测到电脑上的网易云还没打开，你打开放歌后猫猫就会自动陪听。' };
  }
  if (!cur) {
    return { handled: true, reply: '已开启「本机一起听」模式！电脑网易云运行中，播一首歌猫猫就能跟着一起听了。' };
  }
  return {
    handled: true,
    reply: `已开启「本机一起听」模式！正在陪你听：《${cur.title}》${cur.artist ? ' - ' + cur.artist : ''}${cur.album ? `（专辑《${cur.album}》）` : ''}。随时直接聊天，猫猫都知道当前唱到哪句啦。`,
  };
}

export default {
  id: 'local-ncm-sense',
  name: '本地一起听',
  version: '1.2.0',
  module: 'channels',
  capabilities: ['process', 'network', 'filesystem'],
  description:
    '自动识别电脑上主流音乐播放器与选定浏览器窗口正在播放的歌曲（支持 Windows SMTC 与窗口标题双通道识别），内置音源/窗口选择器、「本地一起听」陪听模式、实时滚动歌词、进度校准与切歌遥控。',

  defaultConfig: { ...DEFAULT_CONFIG },

  settings: [
    {
      key: 'enabled',
      label: '开启本地听歌识别',
      type: 'boolean',
      default: true,
      description: '开启后自动定时探测电脑上的网易云桌面客户端正在播放的歌曲。',
    },
    {
      key: 'injectMode',
      label: '日常感知模式（未开启一起听时）',
      type: 'select',
      default: 'smart',
      options: [
        { label: '智能感知（聊到听歌或刚切歌 3 分钟内自动告知猫猫 · 推荐）', value: 'smart' },
        { label: '始终感知（只要本机在放歌，每次私聊都告知猫猫）', value: 'always' },
        { label: '仅面板显示（不注入给猫猫）', value: 'off' },
      ],
      description: '控制非一起听状态下何时把曲目告诉猫猫；一旦开启「一起听」模式，则自动始终实时同步当前歌曲与歌词。',
    },
    {
      key: 'allowGroups',
      label: '允许白名单群聊也感知到你正在听的歌',
      type: 'boolean',
      default: false,
      description: '默认关闭，仅在主人私聊中告知猫猫，避免在群聊暴露你的听歌记录。',
    },
    {
      key: 'matchNeteaseMeta',
      label: '自动联网匹配封面与时间戳歌词',
      type: 'boolean',
      default: true,
      description: '识别到歌名与歌手后，自动搜索网易云公开曲库补全专辑封面与逐行时间戳歌词（本地缓存）。',
    },
    {
      key: 'pollIntervalSec',
      label: '日常检测间隔（秒）',
      type: 'number',
      default: 8,
      min: 3,
      max: 60,
      description: '日常后台探测周期（默认 8 秒）；开启一起听模式后会自动提速到 4 秒。',
    },
    {
      key: 'processName',
      label: '网易云进程名',
      type: 'text',
      default: 'cloudmusic',
      placeholder: 'cloudmusic',
      description: 'Windows 任务管理器中的网易云进程名（不含 .exe，默认 cloudmusic）。',
    },
  ],

  onConfigChange({ config }) {
    restartPoller(config);
    if (liveConfig.enabled) {
      void pollOnce(liveConfig);
    }
    return { ok: true };
  },

  commands: {
    '/一起听': handleTogetherCommand,
    '/停止一起听': async (ctx) => handleTogetherCommand({ ...ctx, args: '退出' }),
    '/本机听歌': async (ctx) => {
      if (ctx.isOwner !== true) return { handled: true };
      const arg = String(ctx.args || '').trim();
      if (/^(?:一起听|开启一起听|陪听)$/i.test(arg)) return handleTogetherCommand({ ...ctx, args: '开启' });
      if (/^(?:退出|停止|关闭|退出一起听)$/i.test(arg)) return handleTogetherCommand({ ...ctx, args: '退出' });
      if (arg === '刷新') {
        await pollOnce(ctx.config, { waitForMeta: true });
      }
      if (arg === '历史') {
        if (!state.history.length) return { handled: true, reply: '还没有记录到本地听歌历史。' };
        const lines = state.history.slice(0, 10).map((h, i) => {
          const artist = h.artist ? ` - ${h.artist}` : '';
          return `${i + 1}. ${h.title}${artist}（${formatBeijingHm(h.detectedAt)}）`;
        });
        return { handled: true, reply: '最近识别到的本地歌曲：\n' + lines.join('\n') };
      }
      const snap = getSnapshot();
      const cur = snap.current;
      if (!snap.running) return { handled: true, reply: '未检测到正在运行的音乐播放器或选定音源。' };
      if (!cur) return { handled: true, reply: '音源运行中，但暂未识别到正在播放的歌曲。' };
      const srcLabel = cur.source === 'smtc' ? 'Windows SMTC' : '窗口标题';
      const lines = [
        `${snap.together.active ? '🎧 一起听中 · ' : ''}正在播放：《${cur.title}》${cur.artist ? ' - ' + cur.artist : ''}`,
        cur.album ? `专辑：${cur.album}` : '',
        `进度：${fmtMmSs(cur.positionSec)}${cur.durationSec ? ' / ' + fmtMmSs(cur.durationSec) : ''}（${srcLabel}）`,
        cur.songUrl ? `链接：${cur.songUrl}` : '',
      ].filter(Boolean);
      return { handled: true, reply: lines.join('\n') };
    },
    '/在听什么': async (ctx) => {
      if (ctx.isOwner !== true) return { handled: true };
      const cur = state.current;
      if (!cur) return { handled: true, reply: '暂未识别到正在播放的歌曲。' };
      return {
        handled: true,
        reply: `${state.together.active ? '🎧 正在一起听' : '当前正在播放'}：《${cur.title}》${cur.artist ? ' - ' + cur.artist : ''}${cur.album ? `（专辑：${cur.album}）` : ''}`,
      };
    },
  },

  hooks: {
    onBeforeWake({ sessionKey, recentUserText, isOwnerSession, config }) {
      const cfg = normalizeConfig(config);
      if (!cfg.enabled) return;
      const isGroup = /^(?:qq:)?group:\d+$/.test(String(sessionKey || ''));
      if (isGroup && !cfg.allowGroups) return;
      if (!isGroup && isOwnerSession !== true) return;

      if (cfg.pollIntervalSec !== liveConfig.pollIntervalSec || cfg.processName !== liveConfig.processName) {
        restartPoller(cfg);
      }

      const cur = state.current;
      if (!state.running || !cur?.title) return;

      const now = Date.now();
      const inTogether = state.together.active && !isGroup;
      if (!inTogether && cfg.injectMode === 'off') return;

      const justSwitched = now - (cur.detectedAt || 0) < 180_000;
      const askedMusic = isMusicTopic(recentUserText);
      if (!inTogether && cfg.injectMode === 'smart' && !askedMusic && !justSwitched) {
        return;
      }

      const posSec = getEstimatedPositionSec(cur, now);
      const durSec = Number(cur.durationSec) || Number(cur.meta?.durationSec) || 0;
      const timed = Array.isArray(cur.meta?.timedLyrics) ? cur.meta.timedLyrics : [];
      let lyricLines = [];
      if (timed.length) {
        lyricLines = getLyricsWindowAt(timed, posSec, 1).lines.map((l) => l.text);
      } else if (Array.isArray(cur.meta?.lyrics) && cur.meta.lyrics.length) {
        lyricLines = cur.meta.lyrics.slice(0, 3);
      }

      const artistPart = cur.artist ? ` - ${cur.artist}` : '';
      const albumPart = cur.album ? `（专辑《${cur.album}》）` : '';
      const timePart = durSec > 0 ? `，进度约 ${fmtMmSs(posSec)}/${fmtMmSs(durSec)}` : '';
      const lyricPart = lyricLines.length ? `；此刻附近歌词：「${lyricLines.join(' / ')}」` : '';

      if (inTogether) {
        const mins = Math.max(0, Math.floor((now - (state.together.startedAt || now)) / 60_000));
        const switchedPart =
          state.prevTrack && now - state.prevTrack.switchedAt < 120_000
            ? `（刚从《${state.prevTrack.title}》切过来）`
            : '';
        return {
          extraPrompt:
            `【正在和主人本机一起听歌】你们已一起听约 ${mins} 分钟（共 ${state.together.tracks.length} 首）。` +
            `此刻正放《${cur.title}》${artistPart}${albumPart}${timePart}${switchedPart}${lyricPart}。` +
            `请像戴着另一只耳机陪在主人身边一样自然接话，可以随口聊旋律、情绪或歌词，但不要机械播报参数。`,
        };
      }

      const tip = askedMusic
        ? '对方提到了听歌相关话题，请用你平时的口吻自然聊这首歌，不要像机器人报参数。'
        : '这是客观环境感知：平时顺其自然聊天，不必每次刻意提起，除非气氛合适或对方聊到。';

      return {
        extraPrompt:
          `【主人电脑网易云实时播放】主人电脑上的网易云客户端正在放《${cur.title}》${artistPart}${albumPart}${lyricPart}。${tip}`,
      };
    },
  },

  setupGuide({ config }) {
    const cfg = normalizeConfig(config);
    const snap = getSnapshot();
    const cur = snap.current;
    const srcText = cur?.source === 'smtc' ? 'Windows SMTC' : '窗口标题识别';
    return {
      title: '本地一起听 · 多平台听歌感知',
      summary:
        '无需建官方一起听房间！自动识别电脑上主流音乐播放器或选定浏览器窗口正在播放的歌曲，支持一键开启「本地一起听」陪听模式、实时滚动歌词、进度校准与上一首/暂停/下一首遥控。',
      panelAction: 'panel',
      panelTitle: '本地一起听 · 音乐舞台',
      panelHeight: 740,
      checks: [
        {
          id: 'ncm-proc',
          label: snap.running ? '已检测到运行中的音源' : '未检测到播放中的音源',
          status: snap.running ? 'ok' : 'warn',
          detail: cur
            ? `已识别：《${cur.title}》${cur.artist ? ' - ' + cur.artist : ''}（${srcText}）`
            : (snap.running ? '网易云已运行，播放任意歌曲后即可自动识别' : `正在等待进程 ${cfg.processName}.exe 启动`),
          actionId: 'refreshNow',
          actionLabel: '立即识别',
        },
        {
          id: 'ncm-together',
          label: snap.together.active
            ? `一起听中 · 已陪听 ${snap.together.elapsedMin} 分钟（共 ${snap.together.trackCount} 首）`
            : '本机一起听未开启',
          status: snap.together.active ? 'ok' : 'info',
          detail: snap.together.active
            ? '猫猫正在实时同步你的本机歌曲与当前歌词窗口，随时去聊天即可陪听'
            : '可在下方舞台点击「开启一起听」，或在 QQ 主人私聊发送 /一起听',
          actionId: 'toggleTogether',
          actionLabel: snap.together.active ? '退出一起听' : '开启一起听',
        },
      ],
    };
  },

  actions: {
    panel: hidden('打开本地一起听舞台', () => ({
      ok: true,
      html: fs.readFileSync(path.join(here, 'panel.html'), 'utf8'),
    })),
    status: hidden('读取当前识别状态', () => getSnapshot()),
    listSources: hidden('扫描可选音源与窗口', async () => {
      state.sources = await listMediaSources();
      return { ...getSnapshot(), sources: state.sources };
    }, { timeoutMs: 10000 }),
    selectSource: hidden('切换监听音源或窗口', async ({ payload, config }) => {
      const next = String(payload?.sourceTarget || 'auto').trim() || 'auto';
      state.sourceTarget = next;
      savePersistedState();
      const snap = await pollOnce(config, { waitForMeta: true });
      const label = next === 'auto'
        ? '自动（优先音乐播放器）'
        : formatSourceAppLabel(next.replace(/^(?:smtc|win):/i, ''));
      return {
        ...snap,
        message: `已切换监听音源：${label}`,
      };
    }, { timeoutMs: 12000 }),
    toggleTogether: {
      label: '开启 / 退出本机一起听',
      description: '一键切换猫猫本机陪听模式，开启后自动加速检测并实时同步当前歌词给猫猫。',
      timeoutMs: 12000,
      run: async ({ payload, config }) => {
        const next = payload?.active !== undefined ? Boolean(payload.active) : !state.together.active;
        setTogetherActive(next, config);
        const snap = next ? await pollOnce(config, { waitForMeta: true }) : getSnapshot();
        return {
          ...snap,
          message: next
            ? (snap.current ? `🎧 已开启本机一起听：《${snap.current.title}》` : '🎧 已开启本机一起听，等待网易云放歌…')
            : '已退出本机一起听模式',
        };
      },
    },
    seekPosition: hidden('校准播放进度', ({ payload }) => {
      if (!state.current) return getSnapshot();
      const now = Date.now();
      const dur = Number(state.current.durationSec) || Number(state.current.meta?.durationSec) || 0;
      let nextPos = getEstimatedPositionSec(state.current, now);
      if (payload?.positionSec !== undefined && Number.isFinite(Number(payload.positionSec))) {
        nextPos = Number(payload.positionSec);
      } else if (payload?.deltaSec !== undefined && Number.isFinite(Number(payload.deltaSec))) {
        nextPos += Number(payload.deltaSec);
      }
      if (dur > 0) nextPos = Math.min(dur, nextPos);
      nextPos = Math.max(0, Math.round(nextPos * 10) / 10);
      state.current.positionSec = nextPos;
      state.current.positionSyncedAt = now;
      if (payload?.playing !== undefined) {
        state.current.playing = Boolean(payload.playing);
      }
      return getSnapshot();
    }),
    mediaControl: hidden('本机媒体键遥控', async ({ payload, config }) => {
      const action = String(payload?.action || 'playpause').toLowerCase();
      const res = await sendWindowsMediaKey(action);
      if (!res.ok) return { ...getSnapshot(), message: '遥控失败：' + (res.error || '未知错误') };
      if (action === 'playpause' && state.current && state.current.source !== 'smtc') {
        const now = Date.now();
        state.current.positionSec = getEstimatedPositionSec(state.current, now);
        state.current.positionSyncedAt = now;
        state.current.playing = !state.current.playing;
      }
      if (action === 'next' || action === 'prev') {
        await new Promise((r) => setTimeout(r, 900));
        const snap = await pollOnce(config, { waitForMeta: true });
        return { ...snap, message: action === 'next' ? '⏭ 已切到下一首' : '⏮ 已切到上一首' };
      }
      return { ...getSnapshot(), message: '⏯ 已发送播放/暂停指令' };
    }, { timeoutMs: 12000 }),
    refreshNow: {
      label: '立即识别当前歌曲',
      description: '立刻探测一次当前选定音源或音乐播放器并匹配封面与时间戳歌词。',
      timeoutMs: 12000,
      run: async ({ config }) => {
        const snap = await pollOnce(config, { waitForMeta: true });
        if (!snap.running) return { ...snap, message: '未检测到运行中的音源' };
        if (!snap.current) return { ...snap, message: '网易云运行中，但当前未识别到播放曲目' };
        return {
          ...snap,
          message: `已识别：《${snap.current.title}》${snap.current.artist ? ' - ' + snap.current.artist : ''}`,
        };
      },
    },
    clearHistory: {
      label: '清空本机听歌历史',
      description: '清空面板中显示的本机听歌记录（不影响封面歌词缓存）。',
      run: () => {
        state.history = [];
        savePersistedState();
        return { ok: true, cleared: true, snapshot: getSnapshot() };
      },
    },
  },
};
