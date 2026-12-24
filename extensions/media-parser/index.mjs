// 流媒体聚合解析（AGY哈基米控制台扩展 · Author: seele · License: AGPL-3.0）
//
// 适用环境：AGY哈基米控制台 (agy-hakimipara) extensions/ 目录
// 依赖条件：
//   1. 本地 Python 解析引擎（默认 http://127.0.0.1:3199，若未运行会自动拉起）
//   2. config.json 中已配置 onebot.httpUrl（如 SnowLuma hybrid 模式的 http://127.0.0.1:3400）
//
// 设计说明：
//   - agy-hakimipara 扩展钩子有 3 秒超时限制，因此 onMessage 仅做链接提取后立即返回，
//     实际解析与媒体发送在后台异步链中完成。
//   - 解析出的「标题 → 视频/图集 → 简介」优先合成为 QQ 合并转发聊天记录卡片；
//     若协议端提示媒体指纹未缓存（SnowLuma 常见行为），自动降级为「文字卡片 + 单独媒体」。

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = path.join(EXT_DIR, '.runtime');
const EXT_CONFIG_FILE = path.join(DATA_ROOT, 'media-parser-ext.json');
const EXT_LOG_FILE = path.join(DATA_ROOT, 'media-parser-ext.log');
const ENGINE_PID_FILE = path.join(DATA_ROOT, 'media-parser-engine.pid');
const ENGINE_LOG_FILE = path.join(DATA_ROOT, 'media-parser-engine.log');
const BUNDLED_ARCHIVE = path.join(EXT_DIR, 'engine.tar.gz');
const MAX_TAR_EXTRACT_BYTES = 20 * 1024 * 1024;

const DEFAULT_ENGINE_URL = 'http://127.0.0.1:3199';
const CARD_TEXT_CHUNK = 3500;
const RECENT_MEDIA_TTL_MS = 30000;
const SEND_GAP_MS = 600;
const READY_MARK = '.engine-ready';

const DEFAULT_SETTINGS = {
  engineUrl: DEFAULT_ENGINE_URL,
  onebotHttpUrl: '',
  onebotToken: '',
  autoStartEngine: false,
  pythonPath: '',
  maxMB: 300,
  timeoutMs: 300000,
  sendCaption: true,
  sendAsCard: true,
  claimTextOnly: false,
  recognizeQQCard: true,
  maxLinksPerMessage: 3,
};

const CONFIG_SCHEMA = {
  engineUrl: {
    type: 'string',
    label: '解析引擎地址',
    description: '本地 Python 引擎的地址，默认 http://127.0.0.1:3199。',
    placeholder: 'http://127.0.0.1:3199',
  },
  onebotHttpUrl: {
    type: 'string',
    label: '本机 OneBot HTTP 地址（仅回环）',
    description: '显式填写本机 OneBot HTTP API 地址（如 http://127.0.0.1:3000，仅允许回环地址），留空则不发送媒体。',
    placeholder: 'http://127.0.0.1:3000',
  },
  onebotToken: {
    type: 'string',
    label: 'OneBot HTTP Token（可选）',
    description: '若协议端启用了 HTTP Bearer 鉴权，在此填入对应 Token。',
    placeholder: '可选',
  },
  autoStartEngine: {
    type: 'boolean',
    label: '自动启动解析引擎',
    description: '默认关闭。显式开启后，引擎离线时将在扩展自有目录内后台拉起本地 Python 解析引擎。',
  },
  pythonPath: {
    type: 'string',
    label: 'Python 解释器路径（可选）',
    description: '留空自动检测；仅首次自动建虚拟环境时需要，Windows 若遇到微软商店占位符可填真实 python.exe 路径。',
    placeholder: '留空自动检测',
  },
  maxMB: {
    type: 'number',
    label: '单个媒体体积上限（MB）',
    description: '默认 300。超过就跳过该文件并在日志/文案里说明；0 表示不限制。',
    min: 0,
    max: 4096,
    step: 10,
  },
  timeoutMs: {
    type: 'number',
    label: '解析+下载超时（毫秒）',
    description: '默认 300000（5 分钟）。DASH 视频要下载并合并音视频轨，慢网络下别调太小。',
    min: 5000,
    max: 1800000,
    step: 5000,
  },
  sendCaption: {
    type: 'boolean',
    label: '发送标题/正文文案（分条模式）',
    description: '仅在关闭「解析结果发成聊天记录卡片」时生效。开启时按文案 + 媒体分条发送；卡片模式始终包含标题和简介。',
  },
  sendAsCard: {
    type: 'boolean',
    label: '解析结果发成聊天记录卡片',
    description: '默认开启。把「标题 → 视频/图集内容 → 简介」合成一张 QQ「群聊的聊天记录」卡片，避免分条刷屏；语音、文件仍单独发送。',
  },
  claimTextOnly: {
    type: 'boolean',
    label: '仅文本链接也认领',
    description: '默认关闭。知乎回答、V2EX 帖子这类纯文字链接关闭时跳过；打开后由本扩展认领并发送正文。',
  },
  recognizeQQCard: {
    type: 'boolean',
    label: '识别 QQ 卡片',
    description: '默认开启。从桥接解析出的 QQ 小程序分享卡片文本中提取原始 URL 继续走无 Token 解析；关闭后仅解析普通消息里的链接。',
  },
  maxLinksPerMessage: {
    type: 'number',
    label: '单条消息最多解析链接数',
    description: '默认 3。防止群友一次发一屏链接把下载队列压满。',
    min: 1,
    max: 10,
    step: 1,
  },
};

const STATE_KEY = Symbol.for('hakimipara.mediaParser.state.v1');
const shared = (globalThis[STATE_KEY] ??= {
  recentMediaKeys: new Map(),
  sendChains: new Map(),
  startingEngine: null,
  lastEngineError: '',
  lastWarnAt: 0,
  selfInfo: null,
  selfInfoAt: 0,
  stats: {
    parsedOk: 0,
    parsedFail: 0,
    skipped: 0,
    lastUrl: '',
    lastPlatform: '',
    lastError: '',
  },
});

function appendLog(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${String(message ?? '')}`;
  try {
    fs.mkdirSync(path.dirname(EXT_LOG_FILE), { recursive: true });
    fs.appendFileSync(EXT_LOG_FILE, `${line}\n`, 'utf8');
  } catch {}
  if (level === 'WARN' || level === 'ERROR') {
    console.warn(`[media-parser] ${message}`);
  } else {
    console.log(`[media-parser] ${message}`);
  }
}

function logInfo(msg) {
  appendLog('INFO', msg);
}

function logWarn(msg) {
  appendLog('WARN', msg);
}

function warnThrottled(msg) {
  const now = Date.now();
  if (now - shared.lastWarnAt < 30000) return;
  shared.lastWarnAt = now;
  logWarn(msg);
}

function readJsonFile(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function getSettings() {
  const stored = readJsonFile(EXT_CONFIG_FILE, null);
  if (!stored || typeof stored !== 'object') {
    try {
      fs.mkdirSync(path.dirname(EXT_CONFIG_FILE), { recursive: true });
      fs.writeFileSync(EXT_CONFIG_FILE, `${JSON.stringify(DEFAULT_SETTINGS, null, 2)}\n`, 'utf8');
    } catch {}
    return { ...DEFAULT_SETTINGS };
  }
  return { ...DEFAULT_SETTINGS, ...stored };
}

function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  fs.mkdirSync(path.dirname(EXT_CONFIG_FILE), { recursive: true });
  fs.writeFileSync(EXT_CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

function isLoopbackHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function getOneBotHttpConfig(settingsOverride = null) {
  const s = settingsOverride && typeof settingsOverride === 'object' ? settingsOverride : getSettings();
  const rawUrl = String(s.onebotHttpUrl || '').trim().replace(/\/+$/, '');
  const httpUrl = rawUrl && isLoopbackHttpUrl(rawUrl) ? rawUrl : '';
  const token = String(s.onebotToken || '').trim();
  return { httpUrl, token, ownerQQ: '' };
}

// ── 链接提取与去重 ──────────────────────────────────────────────────────────

function shortLinkKey(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'b23.tv' || host === 'v.douyin.com') {
      return `${host}${parsed.pathname.replace(/\/+$/, '')}`;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return String(url || '');
  }
}

function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

function extractCandidateUrls(text, max = 3, recognizeQQCard = true) {
  let s = String(text || '');
  if (!s) return [];
  if (!recognizeQQCard) {
    s = s.replace(/\[分享卡片\s*\|[^\]]*\]/g, ' ');
  }
  const found = [
    ...(s.match(/https?:\/\/[^\s"'<>[\]，。！？）)】]+/gi) || []),
    ...(s.match(/(?:b23\.tv|v\.douyin\.com)\/[A-Za-z0-9_-]+/gi) || []).map((u) => `https://${u}`),
  ];
  const seen = new Set();
  const out = [];
  const limit = Math.max(1, Number(max) || 3);
  for (const raw of found) {
    const u = String(raw).replace(/[.,;:)\]]+$/, '').replace(/\/+$/, '');
    if (!u || isLocalUrl(u)) continue;
    const key = shortLinkKey(u);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
    if (out.length >= limit) break;
  }
  return out;
}

// ── Python 解析引擎托管 ────────────────────────────────────────────────────

function looksLikeEngine(dir) {
  return Boolean(
    dir &&
      fs.existsSync(path.join(dir, 'run_engine.py')) &&
      fs.existsSync(path.join(dir, 'vendor', 'core')),
  );
}

function engineCandidates() {
  const list = [];
  if (process.env.MEDIA_PARSER_HOME) list.push(path.resolve(process.env.MEDIA_PARSER_HOME));
  list.push(path.join(DATA_ROOT, 'media-parser-engine'));
  return list;
}

function findExistingEngineDir() {
  return engineCandidates().find((dir) => looksLikeEngine(dir)) || '';
}

function enginePython(dir) {
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(dir, '.venv', 'Scripts', 'pythonw.exe'),
          path.join(dir, '.venv', 'Scripts', 'python.exe'),
        ]
      : [path.join(dir, '.venv', 'bin', 'python')];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function venvConsolePython(dir) {
  const candidates =
    process.platform === 'win32'
      ? [path.join(dir, '.venv', 'Scripts', 'python.exe')]
      : [path.join(dir, '.venv', 'bin', 'python')];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function runProcess(command, args, { cwd, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? error.code ?? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      },
    );
  });
}

function extractTarGz(archive, dest) {
  const raw = zlib.gunzipSync(fs.readFileSync(archive), { maxOutputLength: MAX_TAR_EXTRACT_BYTES });
  const root = path.resolve(dest);
  let offset = 0;
  let totalWritten = 0;
  const readText = (buffer, start, length) => {
    const slice = buffer.subarray(start, start + length);
    const zero = slice.indexOf(0);
    return slice.subarray(0, zero === -1 ? slice.length : zero).toString('utf8');
  };
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = readText(header, 0, 100);
    const prefix = readText(header, 345, 155);
    const size = parseInt(readText(header, 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    offset += 512;

    const relative = path.posix.normalize(prefix ? `${prefix}/${name}` : name);
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`压缩包越界路径: ${relative}`);
    }
    if (type === '5' || relative.endsWith('/')) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    if (type === '0' || type === '\0' || type === '48') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, raw.subarray(offset, offset + size));
    }
    offset += Math.ceil(size / 512) * 512;
  }
}

async function probePython(command, prefix) {
  const res = await runProcess(
    command,
    [...prefix, '-c', 'import sys;print(sys.version_info[0]*100+sys.version_info[1])'],
    { timeoutMs: 20000 },
  );
  if (res.code !== 0) return 0;
  const ver = Number(res.stdout.trim()) || 0;
  return ver >= 310 ? ver : 0;
}

async function ensureVenv(dir, pythonPath = '') {
  const hasVenv = Boolean(enginePython(dir));
  if (hasVenv && fs.existsSync(path.join(dir, READY_MARK))) return true;

  let created = hasVenv;
  if (!created) {
    const candidates = [];
    const explicit = String(pythonPath || '').trim() || String(process.env.MEDIA_PARSER_PYTHON || '').trim();
    if (explicit) candidates.push([explicit, []]);
    if (process.platform === 'win32') {
      candidates.push(['py', ['-3']], ['python', []], ['python3', []]);
    } else {
      candidates.push(['python3', []], ['python', []]);
    }
    for (const [cmd, prefix] of candidates) {
      if (!(await probePython(cmd, prefix))) continue;
      const res = await runProcess(cmd, [...prefix, '-m', 'venv', '.venv'], { cwd: dir, timeoutMs: 120000 });
      if (res.code === 0 && enginePython(dir)) {
        created = true;
        break;
      }
    }
  }
  if (!created) {
    shared.lastEngineError = '找不到 Python 3.10+ 或创建虚拟环境失败';
    return false;
  }

  const pipPython = venvConsolePython(dir) || enginePython(dir);
  const pipArgs = ['-m', 'pip', 'install', '-r', 'requirements.txt', '--disable-pip-version-check', '--no-input'];
  let pip = await runProcess(pipPython, pipArgs, { cwd: dir, timeoutMs: 600000 });
  if (pip.code !== 0) {
    pip = await runProcess(pipPython, [...pipArgs, '-i', 'https://pypi.tuna.tsinghua.edu.cn/simple'], {
      cwd: dir,
      timeoutMs: 600000,
    });
  }
  if (pip.code !== 0) {
    shared.lastEngineError = `安装引擎依赖失败: ${(pip.stderr || '').slice(-200)}`;
    return false;
  }
  try {
    fs.writeFileSync(path.join(dir, READY_MARK), new Date().toISOString(), 'utf8');
  } catch {}
  return true;
}

async function prepareEngineDir(pythonPath = '') {
  const existing = findExistingEngineDir();
  if (existing) {
    const ok = await ensureVenv(existing, pythonPath);
    return ok ? existing : '';
  }
  const archiveFile = fs.existsSync(BUNDLED_ARCHIVE) ? BUNDLED_ARCHIVE : '';
  if (!archiveFile) {
    shared.lastEngineError = '未找到可用的 media-parser-engine 目录或随包 engine.tar.gz';
    return '';
  }
  const dest = path.join(DATA_ROOT, 'media-parser-engine');
  fs.mkdirSync(dest, { recursive: true });
  logInfo(`首次解压内置解析引擎 -> ${dest}`);
  extractTarGz(archiveFile, dest);
  if (!looksLikeEngine(dest)) {
    shared.lastEngineError = '解压引擎失败：缺少 run_engine.py';
    return '';
  }
  const cfgPath = path.join(dest, 'config.json');
  const examplePath = path.join(dest, 'config.example.json');
  if (!fs.existsSync(cfgPath) && fs.existsSync(examplePath)) {
    try {
      fs.copyFileSync(examplePath, cfgPath);
    } catch {}
  }
  const ok = await ensureVenv(dest, pythonPath);
  return ok ? dest : '';
}

function enginePort(engineUrl) {
  try {
    const u = new URL(engineUrl);
    return Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  } catch {
    return 3199;
  }
}

function portOpen(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function listeningPid(port) {
  const res = await runProcess('netstat', ['-ano'], { timeoutMs: 15000 });
  if (res.code !== 0) return 0;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.includes('LISTENING')) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    if (cols[1] !== `127.0.0.1:${port}` && cols[1] !== `0.0.0.0:${port}`) continue;
    const pid = Number(cols[4]);
    if (pid > 0) return pid;
  }
  return 0;
}

async function checkEngineHealth(engineUrl, timeoutMs = 1000) {
  try {
    const res = await fetch(`${String(engineUrl).replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureEngine(settings) {
  const engineUrl = String(settings.engineUrl || DEFAULT_ENGINE_URL).replace(/\/+$/, '');
  const info = await checkEngineHealth(engineUrl, 1000);
  if (info) return true;
  if (!settings.autoStartEngine) return false;
  if (shared.startingEngine) return shared.startingEngine;

  shared.startingEngine = (async () => {
    const dir = await prepareEngineDir(settings.pythonPath);
    if (!dir) {
      logWarn(shared.lastEngineError || '找不到解析引擎目录');
      return false;
    }
    const port = enginePort(engineUrl);
    if (await portOpen(port)) {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        if (await checkEngineHealth(engineUrl, 1200)) return true;
        await new Promise((r) => setTimeout(r, 500));
      }
      shared.lastEngineError = `端口 ${port} 已被其它程序占用`;
      logWarn(shared.lastEngineError);
      return false;
    }

    const python = enginePython(dir);
    if (!python) {
      shared.lastEngineError = '解析引擎缺少 .venv';
      logWarn(shared.lastEngineError);
      return false;
    }

    try {
      fs.mkdirSync(DATA_ROOT, { recursive: true });
      const fd = fs.openSync(ENGINE_LOG_FILE, 'a');
      const child = spawn(python, ['run_engine.py'], {
        cwd: dir,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', fd, fd],
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          MEDIA_PARSER_PORT: String(port),
        },
      });
      child.unref();
      fs.closeSync(fd);
      logInfo(`正在后台拉起解析引擎 (port=${port}, launcherPid=${child.pid})`);
    } catch (err) {
      shared.lastEngineError = `启动引擎失败: ${err?.message ?? err}`;
      logWarn(shared.lastEngineError);
      return false;
    }

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const ready = await checkEngineHealth(engineUrl, 1200);
      if (ready) {
        const realPid = await listeningPid(port);
        if (realPid) {
          try {
            fs.writeFileSync(ENGINE_PID_FILE, String(realPid), 'utf8');
          } catch {}
        }
        logInfo(`解析引擎就绪 (${ready.platforms} 个平台, pid=${realPid || '未知'})`);
        return true;
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    shared.lastEngineError = '解析引擎 25 秒内未就绪';
    logWarn(shared.lastEngineError);
    return false;
  })().finally(() => {
    shared.startingEngine = null;
  });

  return shared.startingEngine;
}

async function restartEngine(settings) {
  const port = enginePort(settings.engineUrl || DEFAULT_ENGINE_URL);
  const pid = (await listeningPid(port)) || Number(readJsonFile(ENGINE_PID_FILE, 0) || 0);
  if (pid > 0) {
    if (process.platform === 'win32') {
      await runProcess('taskkill', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 10000 });
    } else {
      try {
        process.kill(pid);
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return ensureEngine({ ...settings, autoStartEngine: true });
}

// ── OneBot HTTP 发送通道 ────────────────────────────────────────────────────

async function callOneBotHttp(action, params = {}, timeoutMs = 45000) {
  const { httpUrl, token } = getOneBotHttpConfig();
  if (!httpUrl) {
    throw new Error('扩展设置未配置本机 OneBot HTTP 回环地址 (onebotHttpUrl)，无法发送媒体');
  }
  const cleanAction = String(action).replace(/^\/+/, '');
  const res = await fetch(`${httpUrl}/${cleanAction}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`OneBot HTTP ${cleanAction} 响应 ${res.status}`);
  }
  const body = await res.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    throw new Error(`OneBot HTTP ${cleanAction} 返回非 JSON`);
  }
  const ok = body.status === 'ok' || body.status === 'async' || body.retcode === 0 || body.retcode === 1;
  if (!ok || (typeof body.retcode === 'number' && body.retcode !== 0 && body.retcode !== 1)) {
    throw new Error(body.wording || body.message || `OneBot ${cleanAction} retcode=${body.retcode}`);
  }
  return body.data;
}

async function getSelfBotInfo() {
  const now = Date.now();
  if (shared.selfInfo && now - shared.selfInfoAt < 300000) {
    return shared.selfInfo;
  }
  try {
    const info = await callOneBotHttp('get_login_info', {}, 5000);
    if (info && typeof info === 'object') {
      shared.selfInfo = {
        selfId: info.user_id || 0,
        selfNickname: info.nickname || '解析结果',
      };
      shared.selfInfoAt = now;
      return shared.selfInfo;
    }
  } catch {}
  const { ownerQQ } = getOneBotHttpConfig();
  return { selfId: Number(ownerQQ) || 10000, selfNickname: '解析结果' };
}

function enqueueSend(sessionKey, fn) {
  const prev = shared.sendChains.get(sessionKey) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(fn)
    .then(async (res) => {
      await new Promise((r) => setTimeout(r, SEND_GAP_MS));
      return res;
    });
  shared.sendChains.set(sessionKey, next);
  const cleanup = () => {
    if (shared.sendChains.get(sessionKey) === next) {
      shared.sendChains.delete(sessionKey);
    }
  };
  next.then(cleanup, cleanup);
  return next;
}

async function sendSegmentsToSession(sessionKey, segments) {
  const [kind, id] = String(sessionKey).split(':');
  if ((kind !== 'group' && kind !== 'private') || !id) {
    throw new Error(`非法会话: ${sessionKey}`);
  }
  return enqueueSend(sessionKey, () => {
    const allNodes = Array.isArray(segments) && segments.length > 0 && segments.every((s) => s?.type === 'node');
    if (allNodes) {
      const action = kind === 'private' ? 'send_private_forward_msg' : 'send_group_forward_msg';
      const params =
        kind === 'private' ? { user_id: Number(id), messages: segments } : { group_id: Number(id), messages: segments };
      return callOneBotHttp(action, params, 120000);
    }
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const params =
      kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    return callOneBotHttp(action, params, 120000);
  });
}

async function sendTextToSession(sessionKey, text) {
  const content = String(text || '').trim();
  if (!content) return null;
  return sendSegmentsToSession(sessionKey, [{ type: 'text', data: { text: content } }]);
}

// ── 投递计划构造与发送（同步保留 media-parser v1.0.4 卡片与降级逻辑） ────────

function planToItems(plan) {
  const items = [];
  const pushSegments = (segments) => {
    for (const seg of segments || []) {
      if (!seg || !seg.type) continue;
      if (seg.type === 'text') {
        const text = String(seg.data?.text || '').trim();
        if (text) items.push({ type: 'text', text });
        continue;
      }
      const last = items[items.length - 1];
      if (seg.type === 'image' && last?.type === 'media' && last.onlyImages) {
        last.segments.push(seg);
        continue;
      }
      items.push({ type: 'media', segments: [seg], onlyImages: seg.type === 'image' });
    }
  };

  for (const msg of plan?.messages || []) {
    if (msg.kind === 'forward') {
      for (const node of msg.nodes || []) pushSegments(node?.data?.content);
    } else {
      pushSegments(msg.segments);
    }
  }
  return items;
}

function sizeOfSegment(segment) {
  const file = segment?.data?.file;
  if (!file || /^https?:\/\//i.test(file) || /^base64:\/\//i.test(file)) return null;
  try {
    return fs.statSync(file).size / (1024 * 1024);
  } catch {
    return null;
  }
}

function describeSegment(segment) {
  if (segment.type === 'record') return '语音';
  if (segment.type === 'video') return '视频';
  if (segment.type === 'file') return '文件';
  return '图片';
}

function isCaptionStart(text) {
  return /^\s*标题：/m.test(String(text || ''));
}

function isSeparatorLine(text) {
  return /^\s*-{3,}\s*$/.test(String(text || '').trim());
}

function parseCaptionText(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  let desc = '';
  let inDesc = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (inDesc) desc += '\n';
      continue;
    }
    if (!inDesc && line.startsWith('标题：')) {
      title = line.slice('标题：'.length).trim();
      continue;
    }
    if (!inDesc && line.startsWith('简介/正文：')) {
      inDesc = true;
      const rest = line.slice('简介/正文：'.length).trim();
      if (rest) desc += (desc ? '\n' : '') + rest;
      continue;
    }
    if (inDesc) desc += (desc ? '\n' : '') + line;
  }
  return { title, desc: desc.trim() };
}

function cardNode(content, selfInfo) {
  const userId = Number(selfInfo?.selfId || 10000);
  const nickname =
    String(selfInfo?.selfNickname || '解析结果')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 32) || '解析结果';
  return { type: 'node', data: { user_id: userId, nickname, content } };
}

function cardTextNodes(label, text, selfInfo) {
  const value = String(text || '').trim();
  if (!value) return [];
  const nodes = [];
  for (let i = 0; i < value.length; i += CARD_TEXT_CHUNK) {
    const part = value.slice(i, i + CARD_TEXT_CHUNK);
    nodes.push(cardNode([{ type: 'text', data: { text: `${i === 0 ? label : ''}${part}` } }], selfInfo));
  }
  return nodes;
}

function cardSectionsFromPlan(plan) {
  const sections = [];
  let current = null;
  for (const item of planToItems(plan)) {
    if (!item) continue;
    if (item.type === 'text') {
      const text = String(item.text || '').trim();
      if (!text || isSeparatorLine(text)) continue;
      if (isCaptionStart(text)) {
        current = { caption: text, media: [] };
        sections.push(current);
        continue;
      }
      if (current) {
        current.caption += (current.caption ? '\n' : '') + text;
        continue;
      }
      if (/简介\/正文：/.test(text)) {
        current = { caption: text, media: [] };
        sections.push(current);
      }
      continue;
    }
    if (!current) {
      current = { caption: '', media: [] };
      sections.push(current);
    }
    current.media.push(...(item.segments || []));
  }
  return sections.filter((s) => s.caption.trim() || s.media.length);
}

function buildCardNodes(outcome, { maxMB = 0, selfInfo = null, includeVideos = true, includeImages = true } = {}) {
  const sections = cardSectionsFromPlan(outcome?.plan);
  const metas = Array.isArray(outcome?.items) ? outcome.items : [];
  const nodes = [];
  const standalone = [];
  const skipped = [];
  let images = 0;
  let videos = 0;

  sections.forEach((section, index) => {
    const meta = metas[index] || {};
    const parsed = parseCaptionText(section.caption);
    const title = String(parsed.title || meta.title || '').replace(/\s+/g, ' ').trim();
    const desc = String(parsed.desc || meta.desc || '').trim();

    if (title) nodes.push(...cardTextNodes('标题：', title, selfInfo));

    let imageBuffer = [];
    const flushImages = () => {
      if (!imageBuffer.length) return;
      nodes.push(cardNode(imageBuffer, selfInfo));
      images += imageBuffer.length;
      imageBuffer = [];
    };

    for (const segment of section.media) {
      if (!segment?.type) continue;
      const size = sizeOfSegment(segment);
      if (maxMB > 0 && size != null && size > maxMB) {
        skipped.push(`${describeSegment(segment)} ${size.toFixed(1)}MB 超过上限 ${maxMB}MB`);
        continue;
      }
      if (segment.type === 'image') {
        if (!includeImages) {
          standalone.push(segment);
          images += 1;
          continue;
        }
        imageBuffer.push(segment);
        continue;
      }
      flushImages();
      if (segment.type === 'video') {
        if (!includeVideos) {
          standalone.push(segment);
          videos += 1;
          continue;
        }
        nodes.push(cardNode([segment], selfInfo));
        videos += 1;
      } else {
        standalone.push(segment);
      }
    }
    flushImages();

    if (desc) nodes.push(...cardTextNodes('简介：', desc, selfInfo));
  });

  return { nodes, standalone, skipped, images, videos };
}

async function deliverAsCard(outcome, { sessionKey, selfInfo, maxMB }) {
  let built = buildCardNodes(outcome, { maxMB, selfInfo });
  if (!built.nodes.length) return null;

  try {
    await sendSegmentsToSession(sessionKey, built.nodes);
  } catch (err) {
    const message = String(err?.message || err);
    if (!/forward (video|image) fingerprint not cached|forward .*fingerprint not cached/i.test(message)) {
      throw err;
    }
    logWarn(`卡片媒体缺少转发指纹，自动降级为「文字卡片 + 单独媒体」: ${message}`);
    built = buildCardNodes(outcome, { maxMB, selfInfo, includeVideos: false, includeImages: false });
    if (built.nodes.length) {
      await sendSegmentsToSession(sessionKey, built.nodes);
    }
  }

  let sentMedia = built.nodes.length ? 1 : 0;
  const groups = [];
  for (const segment of built.standalone) {
    const last = groups[groups.length - 1];
    if (segment.type === 'image' && last?.every((x) => x.type === 'image')) {
      last.push(segment);
    } else {
      groups.push([segment]);
    }
  }

  for (const rawGroup of groups) {
    const usable = [];
    for (const seg of rawGroup) {
      const size = sizeOfSegment(seg);
      if (maxMB > 0 && size != null && size > maxMB) {
        built.skipped.push(`${describeSegment(seg)} ${size.toFixed(1)}MB 超过上限 ${maxMB}MB`);
        continue;
      }
      usable.push(seg);
    }
    if (!usable.length) continue;
    await sendSegmentsToSession(sessionKey, usable);
    sentMedia += 1;
  }

  return {
    sentText: built.nodes.some((n) => n?.data?.content?.some((s) => s.type === 'text')) ? 1 : 0,
    sentMedia,
    images: built.images,
    videos: built.videos,
    skipped: built.skipped,
  };
}

async function deliverOutcome(outcome, { sessionKey, settings, selfInfo }) {
  const maxMB = Number(settings.maxMB) || 0;
  if (settings.sendAsCard !== false) {
    const card = await deliverAsCard(outcome, { sessionKey, selfInfo, maxMB });
    if (card) return card;
  }

  const items = planToItems(outcome.plan);
  const skipped = [];
  let sentText = 0;
  let sentMedia = 0;
  let images = 0;
  let videos = 0;

  if (!settings.sendCaption) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].type === 'text') items.splice(i, 1);
    }
  }

  for (const item of items) {
    if (item.type === 'text') {
      await sendTextToSession(sessionKey, item.text);
      sentText += 1;
      continue;
    }
    const usable = [];
    for (const seg of item.segments) {
      const size = sizeOfSegment(seg);
      if (maxMB > 0 && size != null && size > maxMB) {
        skipped.push(`${describeSegment(seg)} ${size.toFixed(1)}MB 超过上限 ${maxMB}MB`);
        continue;
      }
      usable.push(seg);
      if (seg.type === 'image') images += 1;
      if (seg.type === 'video') videos += 1;
    }
    if (!usable.length) continue;
    await sendSegmentsToSession(sessionKey, usable);
    sentMedia += 1;
  }

  return { sentText, sentMedia, images, videos, skipped };
}

// ── 引擎调用与后台流程 ────────────────────────────────────────────────────

async function callEngineParse(engineUrl, body, timeoutMs) {
  const base = String(engineUrl || DEFAULT_ENGINE_URL).replace(/\/+$/, '');
  let response;
  try {
    response = await fetch(`${base}/parse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Math.max(5000, Number(timeoutMs) || 300000)),
    });
  } catch (cause) {
    const reason = cause?.name === 'TimeoutError' ? '请求超时' : cause?.message ?? cause;
    const err = new Error(`解析引擎不可达 (${base}): ${reason}`);
    err.engineUnreachable = true;
    throw err;
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok === false) {
    throw new Error(payload?.error || `解析引擎返回 ${response.status}`);
  }
  return payload;
}

function classifyError(error) {
  const msg = String(error?.message || '');
  if (/没有识别到受支持的链接|输出均已关闭/.test(msg)) return 'skip';
  if (/频率限制/.test(msg)) return 'quiet';
  if (/超过.*限制|超过大小|超出大小/.test(msg)) return 'friendly';
  return 'error';
}

async function processSingleUrl(url, ctx, settings) {
  const sessionKey = ctx.sessionKey;
  const dedupeKey = `${sessionKey}|${shortLinkKey(url)}`;
  const now = Date.now();
  const prevAt = shared.recentMediaKeys.get(dedupeKey);
  if (prevAt && now - prevAt < RECENT_MEDIA_TTL_MS) {
    shared.stats.skipped += 1;
    return;
  }
  shared.recentMediaKeys.set(dedupeKey, now);
  if (shared.recentMediaKeys.size > 500) {
    for (const [k, at] of shared.recentMediaKeys) {
      if (now - at > RECENT_MEDIA_TTL_MS) shared.recentMediaKeys.delete(k);
    }
  }

  const selfInfo = await getSelfBotInfo();
  const payload = {
    text: String(url || ''),
    userKey: `hakimipara:${sessionKey}`,
    senderId: String(selfInfo.selfId || ''),
    quoteFirstText: false,
  };

  let outcome;
  try {
    outcome = await callEngineParse(settings.engineUrl, payload, settings.timeoutMs);
  } catch (err) {
    if (err?.engineUnreachable && settings.autoStartEngine) {
      const ok = await ensureEngine(settings);
      if (ok) {
        try {
          outcome = await callEngineParse(settings.engineUrl, payload, settings.timeoutMs);
        } catch (retryErr) {
          err = retryErr;
        }
      }
    }
    if (!outcome) {
      const verdict = classifyError(err);
      if (verdict === 'skip' || verdict === 'quiet') {
        shared.stats.skipped += 1;
        return;
      }
      if (verdict === 'friendly') {
        shared.stats.parsedFail += 1;
        shared.stats.lastError = String(err?.message || err);
        await sendTextToSession(sessionKey, shared.stats.lastError).catch(() => {});
        return;
      }
      if (err?.engineUnreachable) {
        shared.stats.parsedFail += 1;
        shared.stats.lastError = String(err?.message || err);
        warnThrottled(shared.stats.lastError);
        return;
      }
      shared.stats.parsedFail += 1;
      shared.stats.lastError = String(err?.message || err);
      logWarn(`解析 ${url} 失败: ${shared.stats.lastError}`);
      return;
    }
  }

  const item = (outcome.items || [])[0] || {};
  const plan = outcome.plan || {};
  const onlyText = !plan.messages?.some(
    (m) =>
      (m.segments || []).some((s) => s.type !== 'text' && s.type !== 'reply') ||
      (m.nodes || []).length > 0,
  );
  const expectsMedia =
    Number(item.videoCount || 0) + Number(item.imageCount || 0) + Number(item.audioCount || 0) > 0;

  if (onlyText && !expectsMedia && !settings.claimTextOnly) {
    shared.stats.skipped += 1;
    logInfo(`${url} 只有纯文本，按设置跳过`);
    return;
  }

  try {
    const result = await deliverOutcome(outcome, { sessionKey, settings, selfInfo });
    shared.stats.parsedOk += 1;
    shared.stats.lastUrl = url;
    shared.stats.lastPlatform = item.platform || '未知平台';
    logInfo(
      `${url} -> ${shared.stats.lastPlatform} | 文案 ${result.sentText} / 媒体 ${result.sentMedia}` +
        (result.skipped.length ? ` / 跳过 ${result.skipped.length} (${result.skipped[0]})` : ''),
    );
    if (expectsMedia && result.sentMedia === 0) {
      const reason = result.skipped[0] || '媒体未发送';
      logWarn(`${url} 应发媒体但实际 0 条: ${reason}`);
    }
  } catch (sendErr) {
    shared.stats.parsedFail += 1;
    shared.stats.lastError = String(sendErr?.message || sendErr);
    logWarn(`发送 ${url} 失败: ${shared.stats.lastError}`);
  }
}

async function processUrlsBackground(urls, ctx, settings) {
  const ob = getOneBotHttpConfig();
  if (!ob.httpUrl) {
    warnThrottled('config.json 未配置 onebot.httpUrl（当前需要协议端 HTTP API 才能发送解析媒体）');
    return;
  }
  for (const url of urls) {
    await processSingleUrl(url, ctx, settings);
  }
}

// 启动加载时若需要则预热引擎（不阻塞模块导入）
{
  const initSettings = getSettings();
  if (initSettings.autoStartEngine) {
    void ensureEngine(initSettings).catch(() => {});
  }
}

export default {
  id: 'media-parser',
  name: '流媒体聚合解析',
  version: '1.0.5',
  author: 'seele',
  license: 'AGPL-3.0',
  module: 'channels',
  description:
    '自动识别群/私聊里的 B站、抖音、小红书等 31 个平台链接与 QQ 分享卡片（0 Token），自动下载并以聊天记录卡片或媒体直接发群。',
  detail:
    '群里有人贴 B站、抖音、小红书等 31 个平台的链接，自动把视频、图集、语音和正文发进群，全程不经过模型、不消耗 token。\n' +
    '【主要功能】① 31 个平台：B站、抖音、快手、AcFun、红果短剧、网易云音乐、喜马拉雅、微博、小红书、闲鱼、今日头条、小黑盒、雪球、微信公众号/视频号、知乎、百度贴吧、NGA、虎扑、豆瓣、V2EX、掘金、CSDN、博客园、Gitee、TikTok、YouTube、Steam、Twitter/X、Pixiv、GitHub、GitLab。\n' +
    '② 默认把「标题 → 视频/图集内容 → 简介」合成一张 QQ「群聊的聊天记录」卡片（若协议端缺少媒体指纹自动降级为「文字卡片 + 单独媒体」）；语音、文件仍单独发送。\n' +
    '③ 通过当前 OneBot HTTP 通道发送（如 SnowLuma hybrid 模式），并支持 /mp 查看引擎状态或开关模式。',
  settings: { ...DEFAULT_SETTINGS },
  configSchema: CONFIG_SCHEMA,
  getSettings: () => getSettings(),
  onSettingsChange: (next) => saveSettings(next),
  commands: {
    '/mp': async ({ args, isOwner }) => {
      const parts = String(args || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const sub = (parts[0] || 'status').toLowerCase();
      const val = (parts[1] || '').toLowerCase();
      const settings = getSettings();

      if (sub === 'help') {
        return {
          handled: true,
          reply: [
            '流媒体聚合解析扩展指令：',
            '• /mp 或 /mp status：查看引擎与发送通道状态',
            '• /mp card on|off：开关合并转发聊天记录卡片（仅管理员）',
            '• /mp textonly on|off：开关知乎/V2EX纯文本链接认领（仅管理员）',
            '• /mp restart：重启本地 Python 解析引擎（仅管理员）',
          ].join('\n'),
        };
      }

      if (sub === 'card' || sub === 'textonly' || sub === 'restart') {
        if (!isOwner) {
          return { handled: true, reply: '仅管理员可执行该操作。' };
        }
        if (sub === 'restart') {
          void restartEngine(settings).catch((e) => logWarn(`重启引擎失败: ${e?.message ?? e}`));
          return { handled: true, reply: '已在后台触发重启解析引擎，约 2~5 秒后就绪。' };
        }
        if (val !== 'on' && val !== 'off') {
          return { handled: true, reply: `用法: /mp ${sub} on|off` };
        }
        const boolVal = val === 'on';
        if (sub === 'card') {
          saveSettings({ sendAsCard: boolVal });
          return { handled: true, reply: `已${boolVal ? '开启' : '关闭'}聊天记录卡片模式。` };
        }
        saveSettings({ claimTextOnly: boolVal });
        return { handled: true, reply: `已${boolVal ? '开启' : '关闭'}纯文本链接认领。` };
      }

      const health = await checkEngineHealth(settings.engineUrl, 1200);
      const ob = getOneBotHttpConfig();
      const lines = [
        `流媒体聚合解析 v1.0.5`,
        `• 解析引擎 (${settings.engineUrl})：${health ? `在线 (${health.platforms} 个平台, ffmpeg=${health.ffmpeg ? '有' : '无'})` : '离线'}`,
        `• OneBot HTTP 通道：${ob.httpUrl ? `已配置 (${ob.httpUrl})` : '未配置 (需开启协议端 HTTP API)'}`,
        `• 模式：卡片=${settings.sendAsCard ? '开' : '关'} | 纯文本认领=${settings.claimTextOnly ? '开' : '关'} | 上限=${settings.maxMB}MB`,
        `• 统计：成功 ${shared.stats.parsedOk} | 跳过 ${shared.stats.skipped} | 失败 ${shared.stats.parsedFail}`,
      ];
      if (shared.stats.lastPlatform) {
        lines.push(`• 最近一次：${shared.stats.lastPlatform} (${shared.stats.lastUrl})`);
      }
      return { handled: true, reply: lines.join('\n') };
    },
  },
  hooks: {
    onMessage: async (ctx) => {
      const settings = getSettings();
      const urls = extractCandidateUrls(
        ctx?.text,
        settings.maxLinksPerMessage,
        settings.recognizeQQCard !== false,
      );
      if (urls.length === 0) return { block: false };
      void processUrlsBackground(urls, ctx, settings);
      return { block: false };
    },
  },
};
