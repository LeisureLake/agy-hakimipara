/**
 * QQ 群 B 站视频直链自动解析器（AGY 哈基米控制台扩展）
 * 原作者：Unpppppppp(tob)
 *
 * 特性：
 * - 自动识别群消息中的 B 站链接（b23.tv / bili2233.cn / bilibili.com/video/BV... / av...）及 QQ 分享卡片（0 Token）。
 * - 强制国内直连：调用底层 Python 解析器时清空代理环境变量，电脑开着梯子也不影响下载。
 * - 防爆群保护：默认限制 ≤480p、50MB / 10 分钟；超限或下载失败时自动降级发送「封面图 + 标题 + UP主 + 原链接」。
 * - 60 秒防复读：同群 60 秒内重复链接自动跳过。
 * - 阅后即焚：视频发完立刻删除 .runtime/cache/ 下的临时文件。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = path.join(EXT_DIR, '.runtime');
const CACHE_DIR = path.join(DATA_ROOT, 'cache');
const SETTINGS_FILE = path.join(DATA_ROOT, 'bili-qq-parser-settings.json');
const PY_HELPER = path.join(EXT_DIR, 'bili_parser.py');

const BILI_URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:b23\.tv|bili2233\.cn|bilibili\.com)\/[^\s<>"'`　、，。；！？）】》]+/gi;
const TRAILING_PUNCT_RE = /[)\]}>.,;:!?，。、；：！？）】》」』"'`]+$/;

const DEFAULT_SETTINGS = {
  onebotHttpUrl: 'http://127.0.0.1:3000',
  onebotToken: '',
  biliSessdata: '',
  groupWhitelist: '',
  groupBlacklist: '',
  maxVideoMb: 50,
  maxDurationSec: 600,
  dedupSec: 60,
  downloadTimeoutSec: 150,
  pythonPath: '',
  ffmpegPath: '',
};

const CONFIG_SCHEMA = {
  onebotHttpUrl: {
    type: 'string',
    label: '本机 OneBot HTTP 地址（仅回环）',
    description: '用于发送视频与图文卡片的本机 OneBot v11 HTTP API 地址（如 http://127.0.0.1:3000，仅允许回环地址）。',
    placeholder: 'http://127.0.0.1:3000',
  },
  onebotToken: {
    type: 'string',
    label: 'OneBot HTTP Token（可选）',
    description: '协议端开启 HTTP Bearer 鉴权时填写，未开启留空。',
    placeholder: '可选',
    secret: true,
  },
  biliSessdata: {
    type: 'string',
    label: 'B 站 SESSDATA（可选但强烈建议）',
    description: '浏览器登录 bilibili.com 后在 F12 -> Application -> Cookies 中复制 SESSDATA，可大幅降低风控失败率。',
    placeholder: '可选',
    secret: true,
  },
  groupWhitelist: {
    type: 'string',
    label: '生效群白名单（逗号分隔，留空全群）',
    description: '例如 123456,654321；留空表示所有已接入群聊均生效。',
    placeholder: '留空表示所有群都生效',
  },
  groupBlacklist: {
    type: 'string',
    label: '禁用群黑名单（逗号分隔，可选）',
    description: '填写不想启用自动解析的群号，逗号分隔。',
    placeholder: '可选',
  },
  maxVideoMb: {
    type: 'number',
    label: '视频最大体积上限（MB）',
    description: '默认 50MB；超过则自动降级为封面图文卡片。',
    min: 5,
    max: 500,
    step: 5,
  },
  maxDurationSec: {
    type: 'number',
    label: '视频最大时长上限（秒）',
    description: '默认 600 秒（10 分钟）；超过则自动降级为封面图文卡片。',
    min: 30,
    max: 7200,
    step: 30,
  },
  dedupSec: {
    type: 'number',
    label: '同群防复读冷却（秒）',
    description: '默认 60 秒；同一群内短时间重复发送相同链接不重复解析。',
    min: 0,
    max: 3600,
    step: 10,
  },
  downloadTimeoutSec: {
    type: 'number',
    label: '下载超时时间（秒）',
    description: '默认 150 秒；超时自动清理残留并降级图文。',
    min: 30,
    max: 600,
    step: 15,
  },
  pythonPath: {
    type: 'string',
    label: 'Python 路径（可选）',
    description: '留空自动探测本机 python / python3 / py；需已安装 yt-dlp 与 httpx。',
    placeholder: '留空自动检测',
  },
  ffmpegPath: {
    type: 'string',
    label: 'ffmpeg 路径（可选）',
    description: '留空自动使用系统 PATH 中的 ffmpeg；未安装时自动回退单文件 MP4。',
    placeholder: '留空自动检测',
  },
};

const STATE_KEY = Symbol.for('hakimipara.biliQqParser.state.v1');
const shared = (globalThis[STATE_KEY] ??= {
  dedupMap: new Map(),
  queue: Promise.resolve(),
  stats: {
    videoSent: 0,
    fallbackSent: 0,
    skippedDedup: 0,
    failed: 0,
    lastUrl: '',
    lastError: '',
  },
});

function ensureDirs() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function normalizeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clampNum = (v, def, min, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  return {
    onebotHttpUrl: String(src.onebotHttpUrl ?? DEFAULT_SETTINGS.onebotHttpUrl).trim(),
    onebotToken: String(src.onebotToken ?? DEFAULT_SETTINGS.onebotToken).trim(),
    biliSessdata: String(src.biliSessdata ?? DEFAULT_SETTINGS.biliSessdata).trim(),
    groupWhitelist: String(src.groupWhitelist ?? DEFAULT_SETTINGS.groupWhitelist).trim(),
    groupBlacklist: String(src.groupBlacklist ?? DEFAULT_SETTINGS.groupBlacklist).trim(),
    maxVideoMb: clampNum(src.maxVideoMb, DEFAULT_SETTINGS.maxVideoMb, 5, 500),
    maxDurationSec: clampNum(src.maxDurationSec, DEFAULT_SETTINGS.maxDurationSec, 30, 7200),
    dedupSec: clampNum(src.dedupSec, DEFAULT_SETTINGS.dedupSec, 0, 3600),
    downloadTimeoutSec: clampNum(src.downloadTimeoutSec, DEFAULT_SETTINGS.downloadTimeoutSec, 30, 600),
    pythonPath: String(src.pythonPath ?? DEFAULT_SETTINGS.pythonPath).trim(),
    ffmpegPath: String(src.ffmpegPath ?? DEFAULT_SETTINGS.ffmpegPath).trim(),
  };
}

function getSettings() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      return normalizeSettings(parsed);
    }
  } catch {
    // 忽略损坏配置，回落默认值
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(next = {}) {
  ensureDirs();
  const merged = normalizeSettings({ ...getSettings(), ...(next && typeof next === 'object' ? next : {}) });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

function parseGroupIdSet(csv) {
  return new Set(
    String(csv || '')
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s)),
  );
}

function isGroupAllowed(groupId, settings) {
  const gid = String(groupId || '').trim();
  if (!gid) return false;
  const black = parseGroupIdSet(settings.groupBlacklist);
  if (black.size > 0 && black.has(gid)) return false;
  const white = parseGroupIdSet(settings.groupWhitelist);
  if (white.size > 0 && !white.has(gid)) return false;
  return true;
}

function parseLoopbackHttpUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = (u.hostname || '').toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
      return '';
    }
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isBiliVideoUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = (u.hostname || '').toLowerCase();
    const isBili = host === 'b23.tv' || host.endsWith('.b23.tv')
      || host === 'bili2233.cn' || host.endsWith('.bili2233.cn')
      || host === 'bilibili.com' || host.endsWith('.bilibili.com');
    if (!isBili) return false;
    const pathname = u.pathname || '/';
    if (host.endsWith('b23.tv') || host.endsWith('bili2233.cn')) return pathname.length > 1;
    return /^\/(?:video|s\/video)\//i.test(pathname);
  } catch {
    return false;
  }
}

function extractBiliLinks(rawText, limit = 3) {
  const s = String(rawText || '').replace(/\\\//g, '/');
  if (!s) return [];
  const out = [];
  const seen = new Set();
  for (const m of s.matchAll(BILI_URL_RE)) {
    const cleaned = String(m[0] || '').trim().replace(TRAILING_PUNCT_RE, '');
    if (!cleaned) continue;
    const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    if (!isBiliVideoUrl(candidate)) continue;
    try {
      const u = new URL(candidate);
      const normalized = `${u.protocol}//${u.host}${u.pathname}${u.search || ''}`;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
      if (out.length >= limit) break;
    } catch {
      // 忽略非法 URL
    }
  }
  return out;
}

function reserveDedup(groupId, link, dedupSec) {
  const now = Date.now();
  for (const [k, exp] of shared.dedupMap.entries()) {
    if (exp <= now) shared.dedupMap.delete(k);
  }
  if (dedupSec <= 0) return true;
  const key = `${groupId}:${link.toLowerCase()}`;
  const exp = shared.dedupMap.get(key);
  if (exp && exp > now) return false;
  shared.dedupMap.set(key, now + dedupSec * 1000);
  if (shared.dedupMap.size > 500) {
    const first = shared.dedupMap.keys().next().value;
    if (first) shared.dedupMap.delete(first);
  }
  return true;
}

function buildDirectEnv(sessdata = '') {
  const env = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    delete env[k];
  }
  env.NO_PROXY = '*';
  env.no_proxy = '*';
  env.PYTHONIOENCODING = 'utf-8';
  if (sessdata) env.BILI_PARSER_SESSDATA = sessdata;
  else delete env.BILI_PARSER_SESSDATA;
  return env;
}

function runPythonJson(args, settings, timeoutMs = 20000) {
  const candidates = settings.pythonPath
    ? [settings.pythonPath]
    : (process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']);
  const env = buildDirectEnv(settings.biliSessdata);

  return new Promise((resolve) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= candidates.length) {
        resolve({ ok: false, error: '未找到可用的 Python 解释器（可在插件设置中指定 pythonPath）' });
        return;
      }
      const bin = candidates[idx++];
      const finalArgs = bin === 'py' ? ['-3', PY_HELPER, ...args] : [PY_HELPER, ...args];
      execFile(bin, finalArgs, { env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err && (err.code === 'ENOENT' || /not recognized|找不到/i.test(String(err.message || '')))) {
          tryNext();
          return;
        }
        const txt = String(stdout || '').trim();
        const lastLine = txt.split(/\r?\n/).filter(Boolean).pop() || '';
        try {
          resolve(JSON.parse(lastLine));
        } catch {
          resolve({
            ok: false,
            error: String(stderr || err?.message || 'Python 解析器返回异常').trim().slice(0, 260),
          });
        }
      });
    };
    tryNext();
  });
}

async function callOneBotSendGroup(groupId, messageSegments, settings, timeoutMs = 60000) {
  const baseUrl = parseLoopbackHttpUrl(settings.onebotHttpUrl);
  if (!baseUrl) {
    throw new Error('未配置合法的本机回环 OneBot HTTP 地址（仅允许 127.0.0.1 / localhost）');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (settings.onebotToken) headers.Authorization = `Bearer ${settings.onebotToken}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}/send_group_msg`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ group_id: Number(groupId), message: messageSegments }),
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json().catch(() => ({}));
    if (data && data.status === 'failed') {
      throw new Error(data.wording || data.message || `retcode=${data.retcode}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function sendFallbackCard(groupId, meta, link, note, settings) {
  const lines = [];
  if (note) lines.push(`【${note}】`);
  if (meta?.title) lines.push(`标题：${meta.title}`);
  if (meta?.author) lines.push(`UP主：${meta.author}`);
  lines.push(`链接：${link}`);
  const textSeg = { type: 'text', data: { text: lines.join('\n') } };
  const cover = String(meta?.cover || '');
  const segments = /^https?:\/\//i.test(cover)
    ? [{ type: 'image', data: { file: cover } }, textSeg]
    : [textSeg];
  try {
    await callOneBotSendGroup(groupId, segments, settings, 30000);
    shared.stats.fallbackSent += 1;
  } catch {
    try {
      await callOneBotSendGroup(groupId, [textSeg], settings, 20000);
      shared.stats.fallbackSent += 1;
    } catch (err2) {
      shared.stats.failed += 1;
      shared.stats.lastError = String(err2?.message || err2).slice(0, 180);
    }
  }
}

function safeUnlinkCacheFile(filePath) {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    const cacheRoot = path.resolve(CACHE_DIR);
    if (!resolved.startsWith(cacheRoot + path.sep)) return;
    if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
  } catch {
    // 忽略清理异常
  }
}

async function processSingleLink(groupId, link, settings) {
  ensureDirs();
  shared.stats.lastUrl = link;

  // 1) 获取元信息（标题 / UP主 / 时长 / 封面）
  const meta = await runPythonJson(['--action', 'meta', '--url', link], settings, 20000);
  if (!meta?.ok) {
    shared.stats.lastError = String(meta?.error || '元信息获取失败');
    await sendFallbackCard(groupId, meta, link, '视频解析失败，发送图文预览', settings);
    return;
  }

  // 2) 时长防爆群检查
  if (meta.duration && Number(meta.duration) > settings.maxDurationSec) {
    await sendFallbackCard(
      groupId,
      meta,
      link,
      `视频时长超过 ${Math.round(settings.maxDurationSec)} 秒上限，发送图文预览`,
      settings,
    );
    return;
  }

  // 3) yt-dlp 下载（≤480p、H.264/aac、直连、限制体积）
  const dlArgs = [
    '--action', 'download',
    '--url', link,
    '--max-mb', String(settings.maxVideoMb),
    '--timeout', String(settings.downloadTimeoutSec),
    '--cache-dir', CACHE_DIR,
  ];
  if (settings.ffmpegPath) dlArgs.push('--ffmpeg', settings.ffmpegPath);
  const dl = await runPythonJson(dlArgs, settings, (settings.downloadTimeoutSec + 15) * 1000);
  if (!dl?.ok || !dl.video_path) {
    shared.stats.lastError = String(dl?.error || '下载失败');
    await sendFallbackCard(groupId, meta, link, '视频下载失败，发送图文预览', settings);
    return;
  }

  // 4) 回发视频（file:/// URI），发完立刻删除缓存
  try {
    const fileUri = pathToFileURL(path.resolve(dl.video_path)).href;
    await callOneBotSendGroup(groupId, [{ type: 'video', data: { file: fileUri } }], settings, 60000);
    shared.stats.videoSent += 1;
    shared.stats.lastError = '';
  } catch (err) {
    shared.stats.lastError = String(err?.message || err).slice(0, 180);
    await sendFallbackCard(groupId, meta, link, '视频发送失败，发送图文预览', settings);
  } finally {
    safeUnlinkCacheFile(dl.video_path);
  }
}

function enqueueGroupLinks(groupId, links, settings) {
  shared.queue = shared.queue
    .then(async () => {
      for (const link of links) {
        if (!reserveDedup(groupId, link, settings.dedupSec)) {
          shared.stats.skippedDedup += 1;
          continue;
        }
        await processSingleLink(groupId, link, settings);
      }
    })
    .catch((err) => {
      shared.stats.failed += 1;
      shared.stats.lastError = String(err?.message || err).slice(0, 180);
    });
}

function extractGroupIdFromCtx(ctx) {
  const direct = String(ctx?.groupId ?? '').trim();
  if (/^\d+$/.test(direct)) return direct;
  const key = String(ctx?.sessionKey ?? ctx?.key ?? '').trim();
  const m = key.match(/(?:^|:)group:(\d+)$/i);
  return m ? m[1] : '';
}

export default {
  id: 'bili-qq-parser',
  name: 'QQ 群 B 站视频直链自动解析',
  version: '1.0.0',
  author: 'Unpppppppp(tob)',
  license: 'MIT',
  module: 'channels',
  description:
    '自动识别 QQ 群里的 B 站链接（b23.tv / bili2233.cn / BV / av）与分享卡片（0 Token），强制国内直连下载 ≤480p MP4 发群，超限或失败自动降级封面图文并阅后即焚清理缓存。',
  detail:
    '丢进群里的 B 站链接和小程序卡片，自动转成能直接点开播放的 MP4 发到群里（全程 0-Token，不经过模型）。\n' +
    '• 自动识别：支持 b23.tv、bili2233.cn、bilibili.com/video/BV... / av... 及 QQ 群 B 站分享卡片。\n' +
    '• 国内直连不走代理：执行下载时自动屏蔽系统代理变量，电脑开着梯子也不影响下载。\n' +
    '• 防爆群保护：默认限制 ≤480p、50MB / 10 分钟；超限或失败自动降级发送「封面图 + 标题 + UP主 + 原链接」。\n' +
    '• 60 秒防复读 + 阅后即焚：同群 60 秒内重复链接跳过，视频发完立刻删除缓存文件。\n' +
    '• 使用提示：本机需安装 Python 3（pip install yt-dlp httpx），推荐安装 ffmpeg，并在插件设置中确认 OneBot HTTP 回环地址。',
  settings: { ...DEFAULT_SETTINGS },
  configSchema: CONFIG_SCHEMA,
  getSettings: () => getSettings(),
  onSettingsChange: (next) => saveSettings(next),
  commands: {
    '/bili-parser': async ({ args }) => {
      const sub = String(args || '').trim().toLowerCase();
      const settings = getSettings();
      if (sub === 'help') {
        return {
          handled: true,
          reply: [
            'QQ 群 B 站视频直链自动解析 (by Unpppppppp(tob))：',
            '• 群内发送 B 站链接或分享卡片自动解析发送 MP4（0-Token）',
            '• /bili-parser：查看运行状态与依赖自检',
            '• /bili-parser help：显示本帮助',
          ].join('\n'),
        };
      }
      const checkArgs = ['--action', 'check'];
      if (settings.ffmpegPath) checkArgs.push('--ffmpeg', settings.ffmpegPath);
      const envCheck = await runPythonJson(checkArgs, settings, 8000);
      const obUrl = parseLoopbackHttpUrl(settings.onebotHttpUrl);
      const lines = [
        'QQ 群 B 站视频直链自动解析 v1.0.0（Author: Unpppppppp(tob)）',
        `• 环境自检：Python=${envCheck?.python ? '正常' : '未就绪'} | yt-dlp=${envCheck?.yt_dlp ? '有' : '缺失'} | httpx=${envCheck?.httpx ? '有' : '缺失'} | ffmpeg=${envCheck?.ffmpeg ? '有' : '无(回退单文件MP4)'}`,
        `• OneBot HTTP：${obUrl || '未配置合法回环地址'}`,
        `• 防爆群上限：${settings.maxVideoMb}MB / ${settings.maxDurationSec}秒 | 防复读：${settings.dedupSec}秒`,
        `• 统计：视频直发 ${shared.stats.videoSent} | 图文降级 ${shared.stats.fallbackSent} | 去重跳过 ${shared.stats.skippedDedup} | 失败 ${shared.stats.failed}`,
      ];
      if (shared.stats.lastError) lines.push(`• 最近异常：${shared.stats.lastError}`);
      return { handled: true, reply: lines.join('\n') };
    },
  },
  hooks: {
    onMessage: async (ctx) => {
      if (ctx?.kind && ctx.kind !== 'group') return { block: false };
      const groupId = extractGroupIdFromCtx(ctx);
      if (!groupId) return { block: false };
      const settings = getSettings();
      if (!isGroupAllowed(groupId, settings)) return { block: false };
      const links = extractBiliLinks(ctx?.text, 3);
      if (links.length === 0) return { block: false };
      enqueueGroupLinks(groupId, links, settings);
      return { block: false };
    },
  },
};
