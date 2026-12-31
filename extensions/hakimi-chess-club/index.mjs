/**
 * 实时聊天网页棋社 · AGY 棋室 (hakimi-chess-club/index.mjs)
 *
 * AGY Hakimipara 控制台扩展（MOD v1.0.0）— 云端 Cloudflare Workers / 本地双模 + 四大棋种 + 原生 genericChannel 常驻猫猫：
 * - 四大棋种全支持：五子棋 (gomoku)、国际象棋 (chess)、中国象棋 (xiangqi)、围棋 9×9 (go)
 * - 原生哈基米猫猫守护进程：直连 AGY哈基米控制台内置 `genericChannel`（共用控制台模型、活跃角色卡、黑话梗、公开共享记忆与桌宠，支持 catModel 与房间座位模型选择、自然概率发言与静默落子省额度、16 款棋社表情包、自适应陪练教学与人人/人机全场景观战解说）
 * - 双模支持：填写 cloudUrl 即进入云端 Cloudflare 模式（零本地常驻进程与隧道）；留空自动回退本地模式
 * - 0-Token 快捷命令：/chess 与 /棋社（cat / help / status / rooms / new / close / url / tunnel）
 * - 控制台操作：startCatBot / stopCatBot / catBotStatus / checkStatus / listRooms / createRoom / closeRoom / startServer / stopServer / startTunnel / stopTunnel / showMcpSnippet / renderPanel
 * - 内嵌可视化沙箱面板：一键让猫猫上班/下班、猫猫模型选择器、原生 genericChannel 引擎状态指示、云端/本地模式指示、一键新建五子棋/国象/象棋/围棋 9×9 房、实时房间列表与关闭房间、MCP 配置片段
 *
 * Pure Node.js ESM, zero external dependencies.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const EXTENSION_META = {
  id: 'hakimi-chess-club',
  name: '实时聊天网页棋社 · AGY 棋室',
  version: '1.4.3',
  description:
    '云端 Cloudflare Workers / 本地双模实时聊天网页棋社，支持五子棋、国际象棋、中国象棋与围棋（9×9 / 13×13 / 19×19）及 456+ 经典残局联网题库。采用移动端优先的液态玻璃极简界面，常驻哈基米猫猫原生直连控制台 genericChannel，支持本地+云端双端同时上班、模型与棋力免重启热控、双层完整逐手棋谱归档与离场战报回传、好友在场自动隐私降级，内置 /chess 双路线 0-Token 命令与 Antigravity 一句话全自动部署指南。',
  module: 'daily',
  capsuleId: 'hakimi-chess-club',
  capsuleLabel: '网页棋社',
  tags: ['棋社', '五子棋', '国际象棋', '中国象棋', '围棋', '常驻猫猫', 'genericChannel', 'Cloudflare', 'WebSocket', 'MCP', '小游戏'],
  author: 'HAKIMI☆PARA Community',
  license: 'MIT',
  homepage: 'https://github.com/LeisureLake/agy-hakimipara',
  api: 1,
  minPluginVersion: '4.1.6',
  requires: [],
  capabilities: ['process', 'filesystem', 'network', 'onebot', 'external-mcp'],
};

const DEFAULT_CHESS_CLUB_URL = 'http://127.0.0.1:3200';
const DEFAULT_ADMIN_TOKEN_ENV = 'CHESS_CLUB_ADMIN_TOKEN';
const DEFAULT_TUNNEL_PROTOCOL = 'http2';
const DEFAULT_CONSOLE_PORT = 3120;
const DEFAULT_CAT_CHAT_PROBABILITY = 0.12;
const GENERIC_CHANNEL_HINT = '请在 AGY哈基米控制台开启「通用桥接通道 (genericChannel)」并设置 Token';
const VALID_GAME_TYPES = new Set(['gomoku', 'chess', 'xiangqi', 'go']);
const VALID_DIFFICULTIES = new Set(['adaptive', 'easy', 'medium', 'hard']);
const CAT_MODEL_PRESETS = Object.freeze({
  default: '',
  neon: 'gemini-4-neon-medium',
  'neon-low': 'gemini-4-neon-low',
  'neon-medium': 'gemini-4-neon-medium',
  'neon-high': 'gemini-4-neon-high',
  helium: 'gemini-helium-low',
  'helium-low': 'gemini-helium-low',
  'helium-medium': 'gemini-helium-medium',
  hydrogen: 'gemini-4-hydrogen-low',
  'hydrogen-low': 'gemini-4-hydrogen-low',
  'hydrogen-medium': 'gemini-4-hydrogen-medium',
  carbon: 'gemini-4-carbon-medium',
  'carbon-low': 'gemini-4-carbon-low',
  'carbon-medium': 'gemini-4-carbon-medium',
  flash: 'gemini-3.8-flash',
  pro: 'gemini-4-carbon-medium',
});
const VALID_TUNNEL_PROTOCOLS = new Set(['http2', 'quic', 'auto']);
const VALID_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TRYCLOUDFLARE_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const TUNNEL_REGISTERED_RE = /Registered tunnel connection/i;
const TUNNEL_TLS_EOF_RE = /TLS handshake with edge error|Unable to establish connection with Cloudflare edge|\bEOF\b/i;
const FAKE_IP_RE = /\b198\.18\.\d+\.\d+\b/;
const TUNNEL_STATE_FILE = 'tunnel-state.json';
const TUNNEL_LOG_FILE = 'cloudflared.log';
const CAT_DAEMON_STATE_FILE = 'cat-daemon-state.json';
const CAT_DAEMON_LOG_FILE = 'cat-daemon.log';
const CAT_DAEMON_STOP_FILE = 'cat-daemon.stop';
const MEMORY_PRIVACY_FILE = 'memory-privacy.json';
const CAT_MODEL_FILE = 'cat-model.json';

let managedServerPid = null;
let managedServerDir = '';

function normalizeBaseUrl(raw, fallback = DEFAULT_CHESS_CLUB_URL) {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return fallback;
  if (!/^https?:\/\//i.test(cleaned)) return fallback;
  return cleaned;
}

function normalizeOptionalUrl(raw) {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned)) return '';
  return cleaned;
}

function normalizeDifficulty(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return VALID_DIFFICULTIES.has(val) ? val : 'medium';
}

function normalizeTunnelProtocol(raw) {
  const val = String(raw || '').trim().toLowerCase();
  return VALID_TUNNEL_PROTOCOLS.has(val) ? val : DEFAULT_TUNNEL_PROTOCOL;
}

export function normalizeChatProbability(raw, fallback = DEFAULT_CAT_CHAT_PROBABILITY) {
  if (raw === '' || raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function normalizeCatModel(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CAT_MODEL_PRESETS, lower)) {
    return CAT_MODEL_PRESETS[lower];
  }
  return trimmed.slice(0, 120);
}

export function normalizeGameType(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (!val || val === 'gomoku' || val === '五子棋' || val === '五子') return 'gomoku';
  if (val === 'chess' || val === '国际象棋' || val === '国象') return 'chess';
  if (val === 'xiangqi' || val === '中国象棋' || val === '象棋' || val === '中象') return 'xiangqi';
  if (val === 'go' || val === '围棋' || val === '9x9' || val === '围棋9x9' || val === '围棋9×9') return 'go';
  return val;
}

export function readGenericChannelStatus(opts = {}) {
  const dataDir = resolveHakimiparaDataDir(opts);
  const cfgPath = path.join(dataDir, 'config.json');
  let consolePort = DEFAULT_CONSOLE_PORT;
  let enabled = false;
  let hasToken = false;
  let injectSharedMemoryPublic = true;
  try {
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
      const portNum = Number(raw?.consolePort);
      if (Number.isInteger(portNum) && portNum > 0 && portNum <= 65535) {
        consolePort = portNum;
      }
      const gc = raw?.genericChannel && typeof raw.genericChannel === 'object' ? raw.genericChannel : {};
      enabled = gc.enabled === true;
      hasToken = String(gc.token || '').trim().length >= 16;
      injectSharedMemoryPublic = gc.injectSharedMemoryPublic !== false;
    }
  } catch {
    // ignore unreadable config
  }
  const ready = enabled && hasToken;
  return {
    consolePort,
    enabled,
    hasToken,
    ready,
    injectSharedMemoryPublic,
    endpoint: `http://127.0.0.1:${consolePort}/api/generic/v1/message`,
    hint: ready ? '' : GENERIC_CHANNEL_HINT,
  };
}

/**
 * Checks whether local Hakimipara shared-memory HTTP endpoints can be authenticated in memory.
 * NEVER returns or logs any token value.
 */
export function readSharedMemoryBridgeStatus(opts = {}) {
  const dataDir = resolveHakimiparaDataDir(opts);
  const cfgPath = path.join(dataDir, 'config.json');
  let consolePort = DEFAULT_CONSOLE_PORT;
  let sharedMemoryEnabled = true;
  let hasConsoleToken = false;
  let hasDesktopOwnerToken = false;
  try {
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
      const portNum = Number(raw?.consolePort);
      if (Number.isInteger(portNum) && portNum > 0 && portNum <= 65535) {
        consolePort = portNum;
      }
      sharedMemoryEnabled = raw?.sharedMemory?.enabled !== false;
      const cfgTok = String(raw?.consoleToken || '').trim();
      if (/^[A-Za-z0-9_-]{16,128}$/.test(cfgTok)) {
        hasConsoleToken = true;
      }
    }
    if (!hasConsoleToken) {
      const ctFile = path.join(dataDir, 'state', 'console-token');
      if (fs.existsSync(ctFile)) {
        hasConsoleToken = fs.readFileSync(ctFile, 'utf8').trim().length >= 16;
      }
    }
    const dtFile = path.join(dataDir, 'state', 'desktop-owner-token');
    if (fs.existsSync(dtFile)) {
      hasDesktopOwnerToken = /^[A-Za-z0-9_-]{24,128}$/.test(fs.readFileSync(dtFile, 'utf8').trim());
    }
  } catch {
    // ignore unreadable state
  }
  const ready = sharedMemoryEnabled && (hasConsoleToken || hasDesktopOwnerToken);
  return {
    consolePort,
    sharedMemoryEnabled,
    hasConsoleToken,
    hasDesktopOwnerToken,
    ready,
    endpoint: `http://127.0.0.1:${consolePort}/api/shared-memory/desktop/list`,
  };
}

export function readMemoryPrivacySettings(config = {}, opts = {}) {
  const { stateDir } = getCatDaemonPaths(opts);
  const filePath = path.join(stateDir, MEMORY_PRIVACY_FILE);
  let saved = null;
  try {
    if (fs.existsSync(filePath)) {
      saved = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    saved = null;
  }
  return {
    shareOwnerMemory: typeof saved?.shareOwnerMemory === 'boolean'
      ? saved.shareOwnerMemory
      : config?.shareOwnerMemory !== false,
    hideOwnerMemoryWithFriends: typeof saved?.hideOwnerMemoryWithFriends === 'boolean'
      ? saved.hideOwnerMemoryWithFriends
      : config?.hideOwnerMemoryWithFriends !== false,
    updatedAt: Number(saved?.updatedAt || 0),
  };
}

export function writeMemoryPrivacySettings(patch = {}, config = {}, opts = {}) {
  const current = readMemoryPrivacySettings(config, opts);
  const next = {
    shareOwnerMemory: typeof patch?.shareOwnerMemory === 'boolean'
      ? patch.shareOwnerMemory
      : current.shareOwnerMemory,
    hideOwnerMemoryWithFriends: typeof patch?.hideOwnerMemoryWithFriends === 'boolean'
      ? patch.hideOwnerMemoryWithFriends
      : current.hideOwnerMemoryWithFriends,
    updatedAt: Date.now(),
  };
  const { stateDir } = getCatDaemonPaths(opts);
  fs.mkdirSync(stateDir, { recursive: true });
  const filePath = path.join(stateDir, MEMORY_PRIVACY_FILE);
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
  return next;
}

export function readRuntimeCatConfig(config = {}, opts = {}) {
  const { stateDir } = getCatDaemonPaths(opts);
  const filePath = path.join(stateDir, CAT_MODEL_FILE);
  let saved = null;
  try {
    if (fs.existsSync(filePath)) {
      saved = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    saved = null;
  }
  const catModel = typeof saved?.catModel === 'string'
    ? normalizeCatModel(saved.catModel)
    : normalizeCatModel(config?.catModel || '');
  const rawDiff = String(saved?.catDifficulty || config?.catDifficulty || 'adaptive').trim().toLowerCase();
  const catDifficulty = VALID_DIFFICULTIES.has(rawDiff) ? rawDiff : 'adaptive';
  return { catModel, catDifficulty, updatedAt: Number(saved?.updatedAt || 0) };
}

export function writeRuntimeCatModel(catModelOrPatch = '', opts = {}) {
  const { stateDir } = getCatDaemonPaths(opts);
  fs.mkdirSync(stateDir, { recursive: true });
  const filePath = path.join(stateDir, CAT_MODEL_FILE);
  const prev = readRuntimeCatConfig({}, opts);
  const patch = (catModelOrPatch && typeof catModelOrPatch === 'object')
    ? catModelOrPatch
    : { catModel: catModelOrPatch };
  const nextModel = patch.catModel !== undefined ? normalizeCatModel(patch.catModel) : prev.catModel;
  const rawDiff = patch.catDifficulty !== undefined ? String(patch.catDifficulty).trim().toLowerCase() : prev.catDifficulty;
  const nextDiff = VALID_DIFFICULTIES.has(rawDiff) ? rawDiff : prev.catDifficulty;
  const next = {
    catModel: nextModel,
    catDifficulty: nextDiff,
    updatedAt: Date.now(),
  };
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
  return next;
}

function resolveHakimiparaDataDir(opts = {}) {
  const explicitState = String(opts?.stateDir || '').trim();
  if (explicitState) {
    const parent1 = path.dirname(path.resolve(explicitState));
    if (path.basename(parent1).toLowerCase() === 'state') {
      return path.dirname(parent1);
    }
  }
  const homeDir = getSafeHomeDir();
  if (homeDir) {
    return path.join(homeDir, '.gemini', 'agy-hakimipara');
  }
  return path.join(os.tmpdir(), 'agy-hakimipara');
}

function getCatDaemonPaths(opts = {}) {
  const stateDir = resolveTunnelStateDir(opts);
  return {
    stateDir,
    dataDir: resolveHakimiparaDataDir(opts),
    stateFile: path.join(stateDir, CAT_DAEMON_STATE_FILE),
    logFile: path.join(stateDir, CAT_DAEMON_LOG_FILE),
    stopFile: path.join(stateDir, CAT_DAEMON_STOP_FILE),
  };
}

export function readCatDaemonState(opts = {}, config = {}) {
  const { stateFile, logFile } = getCatDaemonPaths(opts);
  const genericChannel = readGenericChannelStatus(opts);
  const sharedMemory = readSharedMemoryBridgeStatus(opts);
  const memoryPrivacy = readMemoryPrivacySettings(config, opts);
  const empty = {
    version: EXTENSION_META.version,
    running: false,
    pid: null,
    engine: 'hakimipara-generic-channel',
    activeUrl: '',
    consolePort: genericChannel.consolePort,
    genericChannelReady: genericChannel.ready,
    genericChannel,
    sharedMemoryReady: sharedMemory.ready,
    sharedMemory,
    shareOwnerMemory: memoryPrivacy.shareOwnerMemory,
    hideOwnerMemoryWithFriends: memoryPrivacy.hideOwnerMemoryWithFriends,
    memoryReads: 0,
    memoryWrites: 0,
    lastMemoryWrite: '',
    spectator: true,
    chatProbability: DEFAULT_CAT_CHAT_PROBABILITY,
    catModel: '',
    lastModel: '',
    nickname: '',
    roleName: '',
    startedAt: 0,
    lastPollAt: 0,
    lastActionAt: 0,
    lastAction: '休班中',
    roomsTracked: 0,
    movesPlayed: 0,
    chatsSent: 0,
    error: genericChannel.ready ? '' : GENERIC_CHANNEL_HINT,
    logFile,
  };
  try {
    if (!fs.existsSync(stateFile)) return empty;
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const pid = Number(raw?.pid || 0);
    const alive = isProcessAlive(pid);
    if (!alive) {
      return {
        ...empty,
        nickname: String(raw?.nickname || ''),
        roleName: String(raw?.roleName || ''),
        spectator: raw?.spectator !== false,
        chatProbability: normalizeChatProbability(raw?.chatProbability),
        catModel: String(raw?.catModel || ''),
        lastModel: String(raw?.lastModel || ''),
        memoryReads: Number(raw?.memoryReads || 0),
        memoryWrites: Number(raw?.memoryWrites || 0),
        lastMemoryWrite: String(raw?.lastMemoryWrite || ''),
        movesPlayed: Number(raw?.movesPlayed || 0),
        chatsSent: Number(raw?.chatsSent || 0),
        lastAction: String(raw?.lastAction || '已下班'),
        error: String(raw?.error || (genericChannel.ready ? '' : GENERIC_CHANNEL_HINT)),
      };
    }
    return {
      version: String(raw?.version || EXTENSION_META.version),
      running: true,
      pid,
      engine: 'hakimipara-generic-channel',
      activeUrl: String(raw?.activeUrl || ''),
      consolePort: Number(raw?.consolePort || genericChannel.consolePort),
      genericChannelReady: genericChannel.ready,
      genericChannel,
      sharedMemoryReady: sharedMemory.ready,
      sharedMemory,
      shareOwnerMemory: memoryPrivacy.shareOwnerMemory,
      hideOwnerMemoryWithFriends: memoryPrivacy.hideOwnerMemoryWithFriends,
      memoryReads: Number(raw?.memoryReads || 0),
      memoryWrites: Number(raw?.memoryWrites || 0),
      lastMemoryWrite: String(raw?.lastMemoryWrite || ''),
      spectator: raw?.spectator !== false,
      chatProbability: normalizeChatProbability(raw?.chatProbability),
      catModel: String(raw?.catModel || ''),
      lastModel: String(raw?.lastModel || ''),
      nickname: String(raw?.nickname || '星空哈基米'),
      roleName: String(raw?.roleName || ''),
      startedAt: Number(raw?.startedAt || 0),
      lastPollAt: Number(raw?.lastPollAt || 0),
      lastActionAt: Number(raw?.lastActionAt || 0),
      lastAction: String(raw?.lastAction || '监听棋室中'),
      roomsTracked: Number(raw?.roomsTracked || 0),
      movesPlayed: Number(raw?.movesPlayed || 0),
      chatsSent: Number(raw?.chatsSent || 0),
      error: String(raw?.error || (genericChannel.ready ? '' : GENERIC_CHANNEL_HINT)),
      logFile,
    };
  } catch {
    return empty;
  }
}

export async function startCatDaemon(config = {}, opts = {}) {
  const existing = readCatDaemonState(opts);
  if (existing.running && existing.pid) {
    return {
      ok: true,
      alreadyRunning: true,
      message: `常驻猫猫「${existing.nickname}」已在上班中 (PID ${existing.pid} · 原生 genericChannel:${existing.consolePort} · 目标 ${existing.activeUrl || getModeInfo(config).activeUrl})`,
      data: existing,
    };
  }

  const extDir = opts?.extensionDir ? path.resolve(opts.extensionDir) : __dirname;
  const workerPath = path.join(extDir, 'cat-resident-worker.mjs');
  if (!fs.existsSync(workerPath)) {
    return {
      ok: false,
      error: `未找到常驻猫猫守护脚本 cat-resident-worker.mjs（期望目录：${extDir}）`,
    };
  }

  const modeInfo = getModeInfo(config);
  const tokenInfo = resolveAdminToken(config);
  const { stateDir, dataDir, stopFile } = getCatDaemonPaths(opts);
  const gcStatus = readGenericChannelStatus(opts);
  fs.mkdirSync(stateDir, { recursive: true });
  try {
    if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
  } catch {
    // ignore
  }

  const catSpectator = config?.catSpectator !== false;
  const catDualListen = config?.catDualListen === true;
  const catNickname = String(config?.catNickname || '').trim();
  const catChatProbability = normalizeChatProbability(config?.catChatProbability);
  const catModel = normalizeCatModel(opts?.catModel !== undefined ? opts.catModel : config?.catModel);
  const memoryPrivacy = readMemoryPrivacySettings(config, opts);
  const catTargetUrls = (() => {
    if (catDualListen && modeInfo.cloudUrl && modeInfo.localUrl && modeInfo.cloudUrl !== modeInfo.localUrl) {
      return modeInfo.isCloud
        ? [modeInfo.cloudUrl, modeInfo.localUrl]
        : [modeInfo.localUrl, modeInfo.cloudUrl];
    }
    return [modeInfo.activeUrl];
  })();

  let child;
  try {
    child = spawn(process.execPath, [workerPath], {
      cwd: extDir,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        CHESS_CAT_ACTIVE_URL: modeInfo.activeUrl,
        CHESS_CAT_TARGET_URLS: catTargetUrls.join(','),
        ...(tokenInfo.token ? { CHESS_CAT_ADMIN_TOKEN: tokenInfo.token } : {}),
        CHESS_CAT_STATE_DIR: stateDir,
        CHESS_CAT_DATA_DIR: dataDir,
        CHESS_CAT_SPECTATOR: catSpectator ? 'true' : 'false',
        CHESS_CAT_SHARE_OWNER_MEMORY: memoryPrivacy.shareOwnerMemory ? 'true' : 'false',
        CHESS_CAT_HIDE_OWNER_WITH_FRIENDS: memoryPrivacy.hideOwnerMemoryWithFriends ? 'true' : 'false',
        CHESS_CAT_NICKNAME: catNickname,
        CHESS_CAT_CHAT_PROBABILITY: String(catChatProbability),
        CHESS_CAT_MODEL: catModel,
      },
    });
    child.unref();
  } catch (err) {
    return {
      ok: false,
      error: `启动常驻猫猫失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const pid = child.pid || 0;
  for (let i = 0; i < 12; i += 1) {
    await sleepMs(250);
    const st = readCatDaemonState(opts);
    if (st.running && st.pid === pid) {
      const gcNote = gcStatus.ready
        ? `原生 genericChannel (127.0.0.1:${gcStatus.consolePort}) 已就绪`
        : `⚠️ ${GENERIC_CHANNEL_HINT}`;
      return {
        ok: true,
        alreadyRunning: false,
        message: `🐱 猫猫「${st.nickname}」已上班常驻棋室！(PID ${pid} · ${gcNote} · 观战 ${st.spectator ? '开' : '关'} · 目标 ${st.activeUrl})`,
        data: st,
      };
    }
    if (pid > 0 && !isProcessAlive(pid)) {
      return {
        ok: false,
        error: `常驻猫猫进程启动后意外退出 (PID ${pid})，请检查 ${path.join(stateDir, CAT_DAEMON_LOG_FILE)}`,
      };
    }
  }

  const fallbackState = readCatDaemonState(opts);
  return {
    ok: isProcessAlive(pid),
    message: isProcessAlive(pid)
      ? `🐱 已启动常驻猫猫进程 (PID ${pid})，正在连接 ${modeInfo.activeUrl}`
      : `常驻猫猫启动超时 (PID ${pid})`,
    data: fallbackState,
  };
}

export async function stopCatDaemon(opts = {}) {
  const { stateDir, stateFile, stopFile } = getCatDaemonPaths(opts);
  const current = readCatDaemonState(opts);
  if (!current.running || !current.pid) {
    try {
      if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
    } catch {
      // ignore
    }
    return {
      ok: true,
      message: '😴 常驻猫猫当前未在上班',
      data: { ...current, running: false, stopped: false },
    };
  }

  const pid = current.pid;
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(stopFile, `${Date.now()}\n`, 'utf8');
  } catch {
    // ignore sentinel write error
  }

  for (let i = 0; i < 10; i += 1) {
    await sleepMs(250);
    if (!isProcessAlive(pid)) break;
  }

  if (isProcessAlive(pid)) {
    try {
      await terminateProcessTree(pid);
    } catch {
      // ignore
    }
  }

  try {
    if (fs.existsSync(stopFile)) fs.unlinkSync(stopFile);
    if (fs.existsSync(stateFile)) {
      const prev = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      prev.running = false;
      prev.lastAction = '已下班';
      prev.updatedAt = Date.now();
      fs.writeFileSync(stateFile, `${JSON.stringify(prev, null, 2)}\n`, 'utf8');
    }
  } catch {
    // ignore cleanup error
  }

  return {
    ok: true,
    message: `😴 常驻猫猫「${current.nickname || '星空哈基米'}」已下班休息 (PID ${pid})`,
    data: { ...current, running: false, stopped: true, pid },
  };
}

function getSafeHomeDir() {
  try {
    const info = os.userInfo();
    if (info && info.homedir) return info.homedir;
  } catch {
    // fallback below
  }
  return os.homedir();
}

export function getModeInfo(config = {}) {
  const cloudUrl = normalizeOptionalUrl(config?.cloudUrl);
  const localUrl = normalizeBaseUrl(config?.chessClubUrl);
  const pref = String(config?.primaryMode || 'auto').trim().toLowerCase();
  const isCloud = pref === 'local'
    ? false
    : pref === 'cloud'
      ? Boolean(cloudUrl)
      : Boolean(cloudUrl);
  const dualListen = config?.catDualListen === true && Boolean(cloudUrl) && cloudUrl !== localUrl;
  return {
    mode: isCloud ? 'cloud' : 'local',
    primaryMode: pref,
    isCloud,
    dualListen,
    cloudUrl,
    localUrl,
    activeUrl: isCloud ? cloudUrl : localUrl,
  };
}

export function resolveAdminToken(config = {}) {
  const rawEnvName = String(config?.adminTokenEnv || DEFAULT_ADMIN_TOKEN_ENV).trim();
  const envName = VALID_ENV_NAME_RE.test(rawEnvName) ? rawEnvName : DEFAULT_ADMIN_TOKEN_ENV;
  const fromEnv = String(process.env[envName] || '').trim();
  if (fromEnv) {
    return { token: fromEnv, source: 'env', envName };
  }

  const rawFile = String(config?.adminTokenFile || '').trim();
  if (rawFile) {
    try {
      const expanded = rawFile.replace(/^~(?=$|[\\/])/, getSafeHomeDir());
      const resolved = path.resolve(expanded);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const content = fs.readFileSync(resolved, 'utf8');
        const firstLine = content
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean);
        if (firstLine) {
          return { token: firstLine, source: 'file', envName };
        }
      }
    } catch {
      // ignore unreadable token file
    }
  }

  return { token: '', source: 'none', envName };
}

function buildAdminHeaders(config = {}, extra = {}) {
  const headers = { ...extra };
  const { token } = resolveAdminToken(config);
  if (token) {
    headers['x-admin-token'] = token;
  }
  return headers;
}

function isOwnerOrAdmin(ctx, config = {}) {
  if (!ctx || typeof ctx !== 'object') return true;
  if (ctx.isOwner === true || ctx.isAdmin === true) return true;
  if (ctx.source === 'console' || ctx.fromConsole === true) return true;

  const ownerQQ = String(config?.ownerQQ || '').trim();
  const senderId = String(ctx.senderId ?? ctx.userId ?? ctx.qq ?? '').trim();
  if (ownerQQ && senderId && ownerQQ === senderId) return true;

  // If the caller explicitly indicates non-owner/non-admin, reject privileged commands
  if (ctx.isOwner === false && ctx.isAdmin !== true) return false;
  if (ownerQQ && senderId && ownerQQ !== senderId) return false;

  return true;
}

function isChessClubProjectDir(dirPath) {
  if (!dirPath) return false;
  try {
    return (
      fs.existsSync(path.join(dirPath, 'server', 'index.ts')) &&
      fs.existsSync(path.join(dirPath, 'mcp', 'server.ts'))
    );
  } catch {
    return false;
  }
}

export function resolveChessClubDir(config = {}, extensionDir = '') {
  const configured = String(config?.chessClubDir || '').trim();
  if (configured) {
    const expanded = configured.replace(/^~(?=$|[\\/])/, getSafeHomeDir());
    return path.resolve(expanded);
  }

  const candidates = [];
  if (extensionDir) {
    candidates.push(path.resolve(extensionDir, '..', '..'));
    candidates.push(path.resolve(extensionDir, '..'));
  }
  const homeDir = getSafeHomeDir();
  if (homeDir) {
    candidates.push(path.join(homeDir, '.gemini', 'antigravity', 'scratch', 'hakimi-chess-club'));
  }

  for (const cand of candidates) {
    if (isChessClubProjectDir(cand)) return cand;
  }
  return candidates[candidates.length - 1] || '';
}

function resolveTunnelStateDir(opts = {}) {
  const explicit = String(opts?.stateDir || '').trim();
  if (explicit) return path.resolve(explicit);
  const homeDir = getSafeHomeDir();
  if (homeDir) {
    return path.join(homeDir, '.gemini', 'agy-hakimipara', 'state', 'hakimi-chess-club');
  }
  return path.join(os.tmpdir(), 'hakimi-chess-club');
}

function getTunnelPaths(opts = {}) {
  const stateDir = resolveTunnelStateDir(opts);
  return {
    stateDir,
    stateFile: path.join(stateDir, TUNNEL_STATE_FILE),
    logFile: path.join(stateDir, TUNNEL_LOG_FILE),
  };
}

export function findCloudflaredBinary() {
  const isWin = process.platform === 'win32';
  const binName = isWin ? 'cloudflared.exe' : 'cloudflared';
  const pathEnv = String(process.env.PATH || '');
  for (const dir of pathEnv.split(path.delimiter)) {
    const cleanDir = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!cleanDir) continue;
    const candidate = path.join(cleanDir, binName);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore unreadable PATH segments
    }
  }

  const fallbacks = isWin
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'cloudflared', 'cloudflared.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', 'cloudflared.exe'),
        process.env.LOCALAPPDATA
          ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe')
          : '',
        process.env.LOCALAPPDATA
          ? path.join(process.env.LOCALAPPDATA, 'GeminiBridge', 'install', 'bin', 'cloudflared.exe')
          : '',
      ]
    : ['/usr/local/bin/cloudflared', '/usr/bin/cloudflared', '/opt/homebrew/bin/cloudflared'];

  for (const cand of fallbacks) {
    if (!cand) continue;
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        return cand;
      }
    } catch {
      // ignore
    }
  }
  return '';
}

function inspectTunnelLog(logFile) {
  try {
    if (!fs.existsSync(logFile)) {
      return { publicUrl: '', connected: false, hasTlsEof: false, fakeIpDetected: false, tail: '' };
    }
    const content = fs.readFileSync(logFile, 'utf8');
    const urlMatch = content.match(TRYCLOUDFLARE_URL_RE);
    return {
      publicUrl: urlMatch ? urlMatch[0] : '',
      connected: TUNNEL_REGISTERED_RE.test(content),
      hasTlsEof: TUNNEL_TLS_EOF_RE.test(content),
      fakeIpDetected: FAKE_IP_RE.test(content),
      tail: content.trim().slice(-300),
    };
  } catch {
    return { publicUrl: '', connected: false, hasTlsEof: false, fakeIpDetected: false, tail: '' };
  }
}

function writeTunnelState(state, opts = {}) {
  const { stateDir, stateFile } = getTunnelPaths(opts);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function clearTunnelState(opts = {}) {
  const { stateFile } = getTunnelPaths(opts);
  try {
    if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
  } catch {
    // ignore cleanup error
  }
}

export function readTunnelState(opts = {}) {
  const { stateFile, logFile } = getTunnelPaths(opts);
  try {
    if (!fs.existsSync(stateFile)) {
      return { running: false, connected: false, pid: null, publicUrl: '', targetUrl: '', protocol: DEFAULT_TUNNEL_PROTOCOL, startedAt: 0 };
    }
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const pid = Number(raw?.pid || 0);
    if (!isProcessAlive(pid)) {
      clearTunnelState(opts);
      return { running: false, connected: false, pid: null, publicUrl: '', targetUrl: '', protocol: DEFAULT_TUNNEL_PROTOCOL, startedAt: 0 };
    }
    const protocol = normalizeTunnelProtocol(raw?.protocol);
    let publicUrl = normalizeOptionalUrl(raw?.publicUrl);
    let connected = raw?.connected === true;
    if (!publicUrl || !connected) {
      const info = inspectTunnelLog(logFile);
      const nextUrl = publicUrl || info.publicUrl;
      const nextConnected = connected || info.connected;
      if (nextUrl !== publicUrl || nextConnected !== connected) {
        publicUrl = nextUrl;
        connected = nextConnected;
        writeTunnelState(
          {
            pid,
            publicUrl,
            targetUrl: String(raw?.targetUrl || ''),
            protocol,
            connected,
            startedAt: Number(raw?.startedAt || Date.now()),
          },
          opts,
        );
      }
    }
    return {
      running: true,
      connected,
      pid,
      publicUrl,
      targetUrl: String(raw?.targetUrl || ''),
      protocol,
      startedAt: Number(raw?.startedAt || 0),
    };
  } catch {
    return { running: false, connected: false, pid: null, publicUrl: '', targetUrl: '', protocol: DEFAULT_TUNNEL_PROTOCOL, startedAt: 0 };
  }
}

function getEffectivePublicUrl(config = {}, opts = {}) {
  const modeInfo = getModeInfo(config);
  const tunnel = readTunnelState(opts);
  const configuredLocalPublic = normalizeOptionalUrl(config?.publicUrl);
  const localPublicBase = (tunnel.running && tunnel.connected && tunnel.publicUrl)
    ? tunnel.publicUrl
    : configuredLocalPublic;
  const localPublicSource = (tunnel.running && tunnel.connected && tunnel.publicUrl)
    ? 'tunnel'
    : (configuredLocalPublic ? 'config' : '');

  if (modeInfo.isCloud) {
    return {
      publicUrl: modeInfo.cloudUrl,
      source: 'cloud',
      localPublicUrl: localPublicBase,
      localPublicSource,
      tunnel,
    };
  }
  if (localPublicBase) {
    return {
      publicUrl: localPublicBase,
      source: localPublicSource,
      localPublicUrl: localPublicBase,
      localPublicSource,
      tunnel,
    };
  }
  return { publicUrl: '', source: '', localPublicUrl: '', localPublicSource: '', tunnel };
}

function buildShareUrls(config = {}, roomId = '', opts = {}) {
  const modeInfo = getModeInfo(config);
  const { publicUrl: publicBase, source: publicUrlSource, localPublicUrl: localPubBase, localPublicSource, tunnel } = getEffectivePublicUrl(config, opts);
  const suffix = roomId ? `/?room=${encodeURIComponent(roomId)}` : '/';
  return {
    mode: modeInfo.mode,
    isCloud: modeInfo.isCloud,
    dualListen: modeInfo.dualListen,
    localUrl: `${modeInfo.localUrl}${suffix}`,
    localPublicUrl: localPubBase ? `${localPubBase}${suffix}` : '',
    localPublicSource,
    cloudUrl: modeInfo.cloudUrl ? `${modeInfo.cloudUrl}${suffix}` : '',
    publicUrl: publicBase ? `${publicBase}${suffix}` : '',
    primaryUrl: publicBase ? `${publicBase}${suffix}` : `${modeInfo.activeUrl}${suffix}`,
    publicUrlSource,
    tunnelRunning: Boolean(tunnel?.running),
  };
}

async function terminateProcessTree(pid) {
  if (!isProcessAlive(pid)) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    await new Promise((resolve) => killer.on('close', resolve));
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      process.kill(pid, 'SIGTERM');
    }
  }
}

async function ensureLocalServerRunning(config = {}, extensionDir = '', maxWaitMs = 5000) {
  const localOnlyCfg = { ...config, cloudUrl: '' };
  const probe = await probeChessClub(localOnlyCfg);
  if (probe.online) {
    return {
      ok: true,
      online: true,
      alreadyRunning: true,
      autoStarted: false,
      baseUrl: probe.baseUrl,
      health: probe.health,
    };
  }

  const dir = resolveChessClubDir(config, extensionDir);
  if (!isChessClubProjectDir(dir)) {
    return {
      ok: false,
      online: false,
      autoStarted: false,
      baseUrl: probe.baseUrl,
      error: `未找到 hakimi-chess-club 项目目录（检测路径：${dir || '空'}），请在插件设置中填写 chessClubDir`,
    };
  }

  const baseUrl = normalizeBaseUrl(config?.chessClubUrl);
  const port = parsePortFromUrl(baseUrl);
  const isWin = process.platform === 'win32';
  const child = spawn(
    isWin ? 'cmd.exe' : 'npx',
    isWin ? ['/c', 'npx', 'tsx', 'server/index.ts'] : ['tsx', 'server/index.ts'],
    {
      cwd: dir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
      },
    },
  );
  child.unref();
  managedServerPid = child.pid || null;
  managedServerDir = dir;

  const deadline = Date.now() + Math.max(1000, Number(maxWaitMs || 5000));
  while (Date.now() < deadline) {
    await sleepMs(250);
    const check = await probeChessClub(localOnlyCfg);
    if (check.online) {
      return {
        ok: true,
        online: true,
        alreadyRunning: false,
        autoStarted: true,
        pid: managedServerPid,
        baseUrl: check.baseUrl,
        health: check.health,
      };
    }
  }

  return {
    ok: false,
    online: false,
    autoStarted: true,
    pid: managedServerPid,
    baseUrl,
    dir: managedServerDir,
    error: `已尝试自动启动棋社服务 (PID ${managedServerPid || '-'})，但 ${Math.round(maxWaitMs / 1000)}s 内 ${baseUrl}/api/health 仍未就绪`,
  };
}

export async function startCloudflareTunnel(config = {}, opts = {}) {
  const modeInfo = getModeInfo(config);
  if (modeInfo.isCloud) {
    return {
      ok: true,
      connected: true,
      message: `当前为云端 Cloudflare 模式（${modeInfo.cloudUrl}），无需启动本地 cloudflared 隧道`,
      data: {
        mode: 'cloud',
        running: false,
        connected: true,
        publicUrl: modeInfo.cloudUrl,
      },
    };
  }

  // 1. 始终先清理先前追踪的隧道 PID，避免出现重复 cloudflared 进程
  const existing = readTunnelState(opts);
  if (existing.running && existing.pid) {
    try {
      await terminateProcessTree(existing.pid);
    } catch {
      // ignore cleanup error
    }
  }
  clearTunnelState(opts);

  // 2. 自动检测 chessClubUrl (/api/health) 是否在线；若离线则先自动拉起本机棋社服务并最多等待 5s
  const serverRes = await ensureLocalServerRunning(config, opts?.extensionDir || '', 5000);
  if (!serverRes.online) {
    return {
      ok: false,
      connected: false,
      error: `无法开启公网隧道：本地棋社服务未在线（${serverRes.error || '请先启动棋社服务'}）`,
      data: { running: false, connected: false, serverOnline: false },
    };
  }
  const serverAutoStarted = Boolean(serverRes.autoStarted);

  const binPath = findCloudflaredBinary();
  if (!binPath) {
    return {
      ok: false,
      connected: false,
      error:
        '未检测到 cloudflared，请先安装 Cloudflare Tunnel CLI（Windows 可运行 winget install Cloudflare.cloudflared）',
      data: { running: false, connected: false, serverOnline: true, serverAutoStarted },
    };
  }

  const targetUrl = normalizeBaseUrl(config?.chessClubUrl);
  const protocol = normalizeTunnelProtocol(config?.tunnelProtocol);
  const { stateDir, logFile } = getTunnelPaths(opts);
  fs.mkdirSync(stateDir, { recursive: true });

  const cfArgs = [
    'tunnel',
    '--no-autoupdate',
    '--protocol',
    protocol,
    '--edge-ip-version',
    '4',
    '--url',
    targetUrl,
  ];

  let logFd = null;
  let child = null;
  try {
    logFd = fs.openSync(logFile, 'w');
    child = spawn(binPath, cfArgs, {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
    child.unref();
  } catch (err) {
    return {
      ok: false,
      connected: false,
      error: `启动 cloudflared 失败：${err instanceof Error ? err.message : String(err)}`,
      data: { running: false, connected: false, serverOnline: true, serverAutoStarted },
    };
  } finally {
    if (logFd !== null) {
      try {
        fs.closeSync(logFd);
      } catch {
        // ignore
      }
    }
  }

  const pid = child.pid || 0;
  const startedAt = Date.now();
  let info = { publicUrl: '', connected: false, hasTlsEof: false, fakeIpDetected: false, tail: '' };

  // 3. 最多等待 12s，同时确认分配到 trycloudflare.com 域名且日志出现 Registered tunnel connection
  for (let i = 0; i < 48; i += 1) {
    await sleepMs(250);
    info = inspectTunnelLog(logFile);
    if (info.publicUrl && info.connected) break;
    if (pid > 0 && !isProcessAlive(pid)) {
      return {
        ok: false,
        connected: false,
        error: `cloudflared 进程意外退出${info.tail ? `：${info.tail.slice(-220)}` : ''}`,
        data: { running: false, connected: false, pid, protocol, serverAutoStarted, logFile },
      };
    }
  }

  if (info.publicUrl && info.connected) {
    const state = { pid, publicUrl: info.publicUrl, targetUrl, protocol, connected: true, startedAt };
    writeTunnelState(state, opts);
    return {
      ok: true,
      connected: true,
      message: `Cloudflare 公网隧道已连通：${info.publicUrl} (协议 ${protocol} · PID ${pid}${serverAutoStarted ? ' · 已自动启动本机棋社服务' : ''})`,
      data: { running: true, ...state, serverAutoStarted, logFile },
    };
  }

  if (pid > 0 && isProcessAlive(pid)) {
    try {
      await terminateProcessTree(pid);
    } catch {
      // ignore
    }
  }
  clearTunnelState(opts);

  if (info.hasTlsEof) {
    const fakeIpHint = info.fakeIpDetected ? '（检测到本机代理 TUN/Fake-IP 地址 198.18.0.x）' : '';
    const urlHint = info.publicUrl ? `虽已分配临时域名 ${info.publicUrl}，但` : '';
    return {
      ok: false,
      connected: false,
      error:
        `Cloudflare 公网隧道未能连通（TLS 握手 EOF）：${urlHint}未收到 Registered tunnel connection${fakeIpHint}。` +
        '建议：在代理分流规则中添加 DOMAIN-SUFFIX,argotunnel.com,DIRECT，或直接部署 Cloudflare Workers 并配置 cloudUrl。' +
        `本地棋社服务已就绪：${targetUrl}`,
      data: {
        running: false,
        connected: false,
        pid,
        publicUrl: info.publicUrl,
        targetUrl,
        protocol,
        fakeIpDetected: info.fakeIpDetected,
        tlsHandshakeEof: true,
        serverOnline: true,
        serverAutoStarted,
        logFile,
      },
    };
  }

  return {
    ok: false,
    connected: false,
    error: `cloudflared 等待 12s 仍未完成边缘连接注册（Registered tunnel connection）${info.publicUrl ? `，已分配域名 ${info.publicUrl} 但暂不可达` : ''}。请检查网络或代理设置后重试。`,
    data: {
      running: false,
      connected: false,
      pid,
      publicUrl: info.publicUrl,
      targetUrl,
      protocol,
      serverOnline: true,
      serverAutoStarted,
      logFile,
    },
  };
}

export async function stopCloudflareTunnel(opts = {}) {
  const current = readTunnelState(opts);
  if (!current.running || !current.pid) {
    clearTunnelState(opts);
    return {
      ok: true,
      message: '当前无运行中的 Cloudflare 公网隧道',
      data: { stopped: false, running: false },
    };
  }

  const { pid, publicUrl } = current;
  try {
    await terminateProcessTree(pid);
    clearTunnelState(opts);
    return {
      ok: true,
      message: `已停止 Cloudflare 公网隧道 (PID ${pid})`,
      data: { stopped: true, running: false, pid, previousUrl: publicUrl },
    };
  } catch (err) {
    clearTunnelState(opts);
    return {
      ok: false,
      error: `停止公网隧道失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function extractCommandArgsText(ctx) {
  if (typeof ctx?.argsText === 'string') return ctx.argsText.trim();
  if (typeof ctx?.args === 'string') return ctx.args.trim();
  if (Array.isArray(ctx?.argsList)) return ctx.argsList.join(' ').trim();
  const raw = String(ctx?.text || '').trim();
  const spaceIdx = raw.indexOf(' ');
  return spaceIdx >= 0 ? raw.slice(spaceIdx + 1).trim() : '';
}

async function fetchJson(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
      data: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeChessClub(config = {}) {
  const modeInfo = getModeInfo(config);
  const timeoutMs = modeInfo.isCloud ? 5000 : 2500;
  const health = await fetchJson(`${modeInfo.activeUrl}/api/health`, { method: 'GET' }, timeoutMs);
  if (!health.ok) {
    return {
      online: false,
      mode: modeInfo.mode,
      isCloud: modeInfo.isCloud,
      baseUrl: modeInfo.activeUrl,
      localUrl: modeInfo.localUrl,
      cloudUrl: modeInfo.cloudUrl,
      health: null,
      error: health.error || `HTTP ${health.status}`,
    };
  }
  return {
    online: true,
    mode: modeInfo.mode,
    isCloud: modeInfo.isCloud,
    baseUrl: modeInfo.activeUrl,
    localUrl: modeInfo.localUrl,
    cloudUrl: modeInfo.cloudUrl,
    health: health.data,
    error: '',
  };
}

async function fetchRoomsList(config = {}) {
  const modeInfo = getModeInfo(config);
  const res = await fetchJson(`${modeInfo.activeUrl}/api/rooms`, { method: 'GET' }, modeInfo.isCloud ? 6000 : 3500);
  if (!res.ok) {
    return {
      ok: false,
      rooms: [],
      error: res.error || res.data?.error || `HTTP ${res.status}`,
    };
  }
  const rooms = Array.isArray(res.data?.rooms) ? res.data.rooms : [];
  return { ok: true, rooms, error: '' };
}

async function createChessClubRoom(config = {}, { gameType = 'gomoku', name = '', difficulty = '', model = '' } = {}) {
  const modeInfo = getModeInfo(config);
  const cleanGame = normalizeGameType(gameType || 'gomoku');
  if (!VALID_GAME_TYPES.has(cleanGame)) {
    return { ok: false, error: '棋种仅支持 gomoku（五子棋）、chess（国际象棋）、xiangqi（中国象棋）或 go（围棋 9×9）' };
  }
  const diff = normalizeDifficulty(difficulty || config?.defaultDifficulty);
  const resolvedModel = normalizeCatModel(model || config?.catModel);
  const defaultRoomNames = {
    gomoku: '五子棋约局',
    chess: '国际象棋约局',
    xiangqi: '中国象棋约局',
    go: '围棋 9×9 约局',
  };
  const seats = cleanGame === 'xiangqi'
    ? {
        white: { controller: 'human', nickname: '红方棋手', difficulty: diff },
        black: { controller: 'engine', nickname: '内置引擎', difficulty: diff, ...(resolvedModel ? { model: resolvedModel } : {}) },
      }
    : {
        black: { controller: 'human', nickname: '黑方棋手', difficulty: diff },
        white: { controller: 'engine', nickname: '内置引擎', difficulty: diff, ...(resolvedModel ? { model: resolvedModel } : {}) },
      };
  const body = {
    gameType: cleanGame,
    name: String(name || '').trim() || defaultRoomNames[cleanGame] || '棋社约局',
    seats,
  };
  const headers = buildAdminHeaders(config, { 'Content-Type': 'application/json' });
  const res = await fetchJson(
    `${modeInfo.activeUrl}/api/rooms`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    6000,
  );
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || res.data?.error || `HTTP ${res.status}`,
    };
  }
  return {
    ok: true,
    room: res.data?.room || null,
    hostToken: res.data?.hostToken || '',
    snapshot: res.data?.snapshot || null,
  };
}

async function closeChessClubRoom(config = {}, { roomId = '', hostToken = '', reason = '' } = {}) {
  const cleanId = String(roomId || '').trim();
  if (!cleanId) {
    return { ok: false, error: '请提供要关闭的房间 ID（例如 /chess close <roomId>）' };
  }
  const modeInfo = getModeInfo(config);
  const tokenInfo = resolveAdminToken(config);
  const headers = buildAdminHeaders(config, { 'Content-Type': 'application/json' });
  const body = {
    reason: String(reason || '').trim() || '管理员通过 Hakimipara 棋社控制台关闭房间',
  };
  if (hostToken && String(hostToken).trim()) {
    body.hostToken = String(hostToken).trim();
    headers['x-host-token'] = String(hostToken).trim();
  } else if (!modeInfo.isCloud && !tokenInfo.token) {
    // 本地 loopback 管理模式自动附带 force: true
    body.force = true;
  }

  const res = await fetchJson(
    `${modeInfo.activeUrl}/api/rooms/${encodeURIComponent(cleanId)}/close`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    6000,
  );
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || res.data?.error || `HTTP ${res.status}`,
    };
  }
  return {
    ok: true,
    roomId: cleanId,
    data: res.data,
  };
}

function buildMcpConfigSnippet(config = {}, extensionDir = '') {
  const modeInfo = getModeInfo(config);
  const tokenInfo = resolveAdminToken(config);
  const detectedDir = resolveChessClubDir(config, extensionDir);
  const mcpPath = detectedDir
    ? path.join(detectedDir, 'mcp', 'server.ts')
    : '<PATH_TO_HAKIMI_CHESS_CLUB>/mcp/server.ts';

  const envObj = {
    CHESS_CLUB_URL: modeInfo.activeUrl,
  };
  if (modeInfo.isCloud || tokenInfo.source !== 'none') {
    envObj.CHESS_CLUB_ADMIN_TOKEN = '<SET_YOUR_ADMIN_TOKEN_OR_OMIT>';
  }

  const snippetObj = {
    mcpServers: {
      'hakimi-chess-club': {
        command: 'npx',
        args: ['tsx', mcpPath],
        env: envObj,
      },
    },
  };
  return {
    mode: modeInfo.mode,
    isCloud: modeInfo.isCloud,
    mcpPath,
    baseUrl: modeInfo.activeUrl,
    adminTokenConfigured: Boolean(tokenInfo.token),
    adminTokenSource: tokenInfo.source,
    snippetObj,
    snippetText: JSON.stringify(snippetObj, null, 2),
  };
}

function buildDualRouteUrlLines(urls) {
  const lines = [];
  if (urls.localPublicUrl) {
    lines.push(`• 🚀 本地直连路线（公网穿透）：${urls.localPublicUrl}`);
  } else {
    lines.push(`• 🏠 本地访问路线：${urls.localUrl}`);
  }
  if (urls.cloudUrl) {
    lines.push(`• ☁️ 云端备用路线（Cloudflare）：${urls.cloudUrl}`);
  }
  return lines;
}

function buildHelpText(config = {}, opts = {}) {
  const modeInfo = getModeInfo(config);
  const urls = buildShareUrls(config, '', opts);
  const modeLabel = modeInfo.dualListen
    ? `${modeInfo.isCloud ? '云端优先' : '本地主力'} · 双端猫猫同时上班`
    : (modeInfo.isCloud ? '云端 Cloudflare 模式' : '本地模式');
  const lines = [
    `♟️ 实时聊天网页棋社 · AGY 棋室 v${EXTENSION_META.version}（0-Token 命令）`,
    `当前模式：${modeLabel}`,
    ...buildDualRouteUrlLines(urls),
    '',
    '常用命令（可用 /棋社 替代 /chess）：',
    '• /chess cat start|stop|status — 让常驻猫猫上班/下班/查状态（或 /棋社 猫猫 上班|下班|状态）',
    '• /chess status — 查看当前模式（云端/本地）、在线状态、房间数与猫猫状态',
    '• /chess rooms — 查看当前活跃房间列表',
    '• /chess new gomoku|chess|xiangqi|go [房间名] — 新建五子棋/国际象棋/中国象棋/围棋 9×9 房间',
    '• /棋社 新建 五子棋|国象|象棋|围棋 [房间名] — 中文快捷建房并生成分享链接',
    '• /chess close <roomId> — 关闭指定房间（或 /棋社 关闭 <roomId>）',
    '• /chess url — 获取本地与云端双路线入室链接',
    '• /chess tunnel start|stop|status — 本地模式下启停 Cloudflare 公网隧道',
    '• /chess help — 显示本帮助信息',
  ];
  return lines.join('\n');
}

function formatGameLabel(gameType) {
  if (gameType === 'gomoku') return '五子棋';
  if (gameType === 'chess') return '国际象棋';
  if (gameType === 'xiangqi') return '中国象棋';
  if (gameType === 'go') return '围棋 9×9';
  return String(gameType || '未知');
}

async function handleChessCommand(ctx) {
  const cfg = ctx?.config || {};
  const modeInfo = getModeInfo(cfg);
  const stateOpts = {
    ...(ctx?.stateDir ? { stateDir: ctx.stateDir } : {}),
    ...(ctx?.extensionDir ? { extensionDir: ctx.extensionDir } : {}),
  };
  const rawArgs = extractCommandArgsText(ctx);
  const tokens = rawArgs ? rawArgs.split(/\s+/).filter(Boolean) : [];
  const sub = String(tokens[0] || '').toLowerCase();

  if (!sub || sub === 'help' || sub === '帮助') {
    return buildHelpText(cfg, stateOpts);
  }

  if (sub === 'cat' || sub === '猫猫' || sub === 'bot' || sub === '哈基米') {
    const action = String(tokens[1] || 'status').toLowerCase();
    if (action === 'start' || action === 'on' || action === '上班' || action === '开启' || action === '启动') {
      if (!isOwnerOrAdmin(ctx, cfg)) {
        return '⛔ 仅限主人或管理员让常驻猫猫上班。';
      }
      const res = await startCatDaemon(cfg, stateOpts);
      if (!res.ok) return `❌ 让猫猫上班失败：${res.error || '未知错误'}`;
      return res.message;
    }
    if (action === 'stop' || action === 'off' || action === '下班' || action === '关闭' || action === '停止') {
      if (!isOwnerOrAdmin(ctx, cfg)) {
        return '⛔ 仅限主人或管理员让常驻猫猫下班。';
      }
      const res = await stopCatDaemon(stateOpts);
      if (!res.ok) return `❌ 让猫猫下班失败：${res.error || '未知错误'}`;
      return res.message;
    }
    const st = readCatDaemonState(stateOpts, cfg);
    const gcLabel = st.genericChannelReady
      ? `AGY哈基米原生 genericChannel (127.0.0.1:${st.consolePort} · 已就绪)`
      : `AGY哈基米原生 genericChannel (未就绪：${GENERIC_CHANNEL_HINT})`;
    const memLabel = `共享记忆互通：${st.shareOwnerMemory ? '开启' : '关闭'} · 好友在场隐藏私聊记忆：${st.hideOwnerMemoryWithFriends ? '开启' : '关闭'}（已读 ${st.memoryReads || 0} / 回写 ${st.memoryWrites || 0}）`;
    if (st.running) {
      return [
        `🐱 常驻猫猫「${st.nickname}」正在上班中 (PID ${st.pid})`,
        `• 推理引擎：${gcLabel}${st.catModel ? ` · 模型偏好：${st.catModel}` : ''}`,
        `• ${memLabel}`,
        `• 监听棋社：${st.activeUrl || modeInfo.activeUrl}`,
        `• 观战解说：${st.spectator ? '开启' : '关闭'} · 普通落子说话概率 ${Math.round(normalizeChatProbability(st.chatProbability) * 100)}% · 16 款棋社表情包 + 自适应陪练已启用`,
        `• 战绩统计：已落子 ${st.movesPlayed} 步 · 已发言 ${st.chatsSent} 次 · 活跃房 ${st.roomsTracked} 个`,
        `• 最近动态：${st.lastAction || '监听中'}`,
      ].join('\n');
    }
    return [
      '😴 常驻猫猫当前休班中。发送 `/chess cat start`（或 `/棋社 猫猫 上班`）即可让猫猫常驻棋室自动对弈与观战！',
      `• 推理引擎：${gcLabel}`,
      `• ${memLabel}`,
    ].join('\n');
  }

  if (sub === 'tunnel' || sub === '公网' || sub === '隧道') {
    const action = String(tokens[1] || 'status').toLowerCase();
    if (modeInfo.isCloud) {
      return [
        '☁️ 当前为【云端 Cloudflare 模式】，无需启动本地 cloudflared 隧道！',
        `• 云端直连链接：${modeInfo.cloudUrl}/`,
        '直接把上方链接发给 QQ 好友即可实时对战与聊天。',
      ].join('\n');
    }
    if (action === 'start' || action === 'on' || action === 'open' || action === '开启' || action === '启动') {
      if (!isOwnerOrAdmin(ctx, cfg)) {
        return '⛔ 仅限主人或管理员开启公网隧道。';
      }
      const res = await startCloudflareTunnel(cfg, stateOpts);
      if (!res.ok) return `❌ 开启公网隧道失败：${res.error || '未知错误'}`;
      if (res.data?.publicUrl) {
        return [
          '🌐 Cloudflare 公网隧道已开启！',
          `• 好友直连链接：${res.data.publicUrl}/`,
          `• 本机映射目标：${res.data.targetUrl || modeInfo.localUrl}`,
          '直接把上方链接发给 QQ 好友，打开输入昵称即可实时对战与聊天！',
        ].join('\n');
      }
      return `⏳ ${res.message}`;
    }
    if (action === 'stop' || action === 'off' || action === 'close' || action === '关闭' || action === '停止') {
      if (!isOwnerOrAdmin(ctx, cfg)) {
        return '⛔ 仅限主人或管理员停止公网隧道。';
      }
      const res = await stopCloudflareTunnel(stateOpts);
      if (!res.ok) return `❌ 停止公网隧道失败：${res.error || '未知错误'}`;
      return `🛑 ${res.message}`;
    }
    const st = readTunnelState(stateOpts);
    if (st.running && st.publicUrl) {
      return `🌐 Cloudflare 公网隧道运行中 (PID ${st.pid})\n• 公网链接：${st.publicUrl}/\n• 停止命令：/chess tunnel stop`;
    }
    return '🌐 当前未开启 Cloudflare 公网隧道。发送 `/chess tunnel start`（或 `/棋社 公网 开启`）即可一键生成公网分享链接。';
  }

  if (sub === 'url' || sub === 'link' || sub === '链接' || sub === '地址') {
    const urls = buildShareUrls(cfg, '', stateOpts);
    const lines = ['🔗 网页棋社入室链接（好友打开输入昵称即可入座或观战）：'];
    lines.push(...buildDualRouteUrlLines(urls));
    if (urls.localPublicUrl && !modeInfo.isCloud) {
      lines.push(`• 🏠 本机局域网直连：${urls.localUrl}`);
    }
    if (!urls.localPublicUrl && !urls.cloudUrl) {
      lines.push('提示：配置 `publicUrl` 或 `cloudUrl` 后可同时展示双路线公网链接，或发送 `/chess tunnel start` 开启临时隧道。');
    }
    return lines.join('\n');
  }

  if (sub === 'status' || sub === '状态') {
    const status = await probeChessClub(cfg);
    const urls = buildShareUrls(cfg, '', stateOpts);
    const modeLabel = modeInfo.isCloud ? '云端 Cloudflare 模式' : '本地模式';
    const tokenInfo = resolveAdminToken(cfg);
    const tokenHint =
      tokenInfo.source === 'env'
        ? `已配置 (${tokenInfo.envName})`
        : tokenInfo.source === 'file'
          ? '已配置 (本地令牌文件)'
          : '未配置';

    let tunnelLine = '';
    if (!modeInfo.isCloud) {
      const tunnel = readTunnelState(stateOpts);
      tunnelLine =
        tunnel.running && tunnel.publicUrl
          ? `• 公网隧道：运行中 (PID ${tunnel.pid}) · ${tunnel.publicUrl}/`
          : urls.publicUrl
            ? `• 公网链接：${urls.publicUrl}`
            : '• 公网隧道：未开启（可发送 /chess tunnel start 一键开启）';
    }

    if (!status.online) {
      const lines = [
        `♟️ 网页棋社当前未在线（${modeLabel}）`,
        `• 目标地址：${status.baseUrl}`,
        `• 管理令牌：${tokenHint}`,
      ];
      if (tunnelLine) lines.push(tunnelLine);
      lines.push(`• 详情：${status.error}`);
      lines.push(
        modeInfo.isCloud
          ? '提示：请检查 cloudUrl 是否可访问以及 Cloudflare Worker 部署状态。'
          : '提示：请在 Hakimipara 控制台点击「启动棋社服务」或运行 `npm start`。',
      );
      return lines.join('\n');
    }

    const h = status.health || {};
    const catSt = readCatDaemonState(stateOpts);
    const catEngineTag = catSt.genericChannelReady
      ? `原生 genericChannel:${catSt.consolePort}`
      : 'genericChannel 未开启';
    const catLine = catSt.running
      ? `• 常驻猫猫：🐱 上班中「${catSt.nickname}」(${catEngineTag} · PID ${catSt.pid} · 落子 ${catSt.movesPlayed} / 发言 ${catSt.chatsSent})`
      : `• 常驻猫猫：😴 休班中 (${catEngineTag} · 发送 /chess cat start 让猫猫上班)`;
    const uptimeSec = Math.floor(Number(h.uptimeMs || 0) / 1000);
    const lines = [
      `♟️ 网页棋社在线运行中 (v${h.version || EXTENSION_META.version})`,
      `• 当前模式：${modeLabel}`,
      `• 目标地址：${status.baseUrl}`,
      `• 管理令牌：${tokenHint}`,
      catLine,
    ];
    if (tunnelLine) lines.push(tunnelLine);
    lines.push(
      `• 活跃房间：${h.roomsCount ?? 0} 个${uptimeSec > 0 ? ` · 运行时长：${uptimeSec}s` : ''}`,
    );
    return lines.join('\n');
  }

  if (sub === 'rooms' || sub === 'list' || sub === '房间') {
    const res = await fetchRoomsList(cfg);
    if (!res.ok) {
      return `⚠️ 获取房间列表失败：${res.error}（当前目标：${modeInfo.activeUrl}）`;
    }
    if (res.rooms.length === 0) {
      return '♟️ 当前暂无活跃房间，发送 `/chess new gomoku 休闲五子棋` 立即开一局！';
    }
    const modeLabel = modeInfo.isCloud ? '云端' : '本地';
    const lines = [`♟️ 当前活跃房间（${modeLabel} · 共 ${res.rooms.length} 个）：`];
    for (const r of res.rooms.slice(0, 10)) {
      const urls = buildShareUrls(cfg, r.id, stateOpts);
      const blackName = r.seats?.black?.nickname || '黑方';
      const whiteName = r.seats?.white?.nickname || '白方';
      lines.push(
        `• [${formatGameLabel(r.gameType)}] ${r.name} (${r.id}) | ${blackName} vs ${whiteName} | 手数 ${r.moveCount ?? 0} | 观战 ${r.spectatorCount ?? 0}`,
      );
      lines.push(`  入室：${urls.primaryUrl}`);
    }
    return lines.join('\n');
  }

  if (sub === 'new' || sub === 'create' || sub === '建房' || sub === '开局' || sub === '新建') {
    if (!isOwnerOrAdmin(ctx, cfg)) {
      return '⛔ 仅限主人或管理员创建棋社房间。';
    }
    const rawGame = String(tokens[1] || 'gomoku').toLowerCase();
    const gameType = normalizeGameType(rawGame);
    const roomName = tokens.slice(2).join(' ').trim();
    const created = await createChessClubRoom(cfg, { gameType, name: roomName });
    if (!created.ok || !created.room) {
      return `❌ 创建房间失败：${created.error || '未知错误'}`;
    }
    const room = created.room;
    const urls = buildShareUrls(cfg, room.id, stateOpts);
    const lines = [
      `✅ 已创建${formatGameLabel(room.gameType)}房间：「${room.name}」(${room.id})`,
      `• 好友入室链接：${urls.primaryUrl}`,
    ];
    if (!modeInfo.isCloud && urls.publicUrl) {
      lines.push(`• 本机链接：${urls.localUrl}`);
    }
    lines.push('打开链接输入昵称即可直接落子、切换座位或观战聊天！');
    return lines.join('\n');
  }

  if (sub === 'close' || sub === 'delete' || sub === 'rm' || sub === '关闭' || sub === '关房') {
    if (!isOwnerOrAdmin(ctx, cfg)) {
      return '⛔ 仅限主人或管理员关闭棋社房间。';
    }
    const roomId = String(tokens[1] || '').trim();
    if (!roomId) {
      return '用法：`/chess close <roomId>`（或 `/棋社 关闭 <roomId>`）';
    }
    const reason = tokens.slice(2).join(' ').trim();
    const closed = await closeChessClubRoom(cfg, { roomId, reason });
    if (!closed.ok) {
      return `❌ 关闭房间 ${roomId} 失败：${closed.error || '未知错误'}`;
    }
    return `🗑️ 已关闭房间 ${roomId}（模式：${modeInfo.isCloud ? '云端 Cloudflare' : '本地'}）`;
  }

  return `❓ 未识别的子命令「${sub}」。发送 \`/chess help\` 查看全部用法。`;
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function parsePortFromUrl(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (u.port) return Number(u.port);
    return u.protocol === 'https:' ? 443 : 80;
  } catch {
    return 3200;
  }
}

async function sleepMs(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSandboxPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>实时聊天网页棋社 · AGY 棋室</title>
  <style>
    :root {
      --bg: #f8fafc;
      --card: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --accent: #2563eb;
      --cloud-bg: #dbeafe;
      --cloud: #1d4ed8;
      --ok-bg: #dcfce7;
      --ok: #166534;
      --warn-bg: #fef3c7;
      --warn: #92400e;
      --err-bg: #fee2e2;
      --err: #991b1b;
      --code-bg: #f1f5f9;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f172a;
        --card: #1e293b;
        --border: #334155;
        --text: #f1f5f9;
        --muted: #94a3b8;
        --accent: #3b82f6;
        --cloud-bg: #1e3a8a;
        --cloud: #93c5fd;
        --ok-bg: #14532d;
        --ok: #86efac;
        --warn-bg: #451a03;
        --warn: #fcd34d;
        --err-bg: #450a0a;
        --err: #fca5a5;
        --code-bg: #0f172a;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.5;
    }
    .header { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
    .title { font-size: 16px; font-weight: 700; margin: 0; }
    .pills { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--code-bg); color: var(--muted); }
    .pill { font-size: 11px; padding: 3px 10px; border-radius: 999px; font-weight: 600; background: var(--warn-bg); color: var(--warn); }
    .pill.ok { background: var(--ok-bg); color: var(--ok); }
    .pill.err { background: var(--err-bg); color: var(--err); }
    .pill.cloud { background: var(--cloud-bg); color: var(--cloud); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 12px; }
    .label { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
    .val { font-size: 13px; font-weight: 600; word-break: break-all; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; align-items: center; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select {
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
    }
    button {
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.cat { background: #16a34a; border-color: #16a34a; color: #fff; }
    button.danger { background: var(--err-bg); border-color: var(--err); color: var(--err); }
    button.sm { padding: 3px 8px; font-size: 11px; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .section-title { font-size: 13px; font-weight: 700; margin: 0 0 8px 0; }
    .banner { display: none; padding: 8px 12px; border-radius: 8px; margin-bottom: 10px; font-size: 12px; }
    .banner.show { display: block; }
    .banner.ok { background: var(--ok-bg); color: var(--ok); }
    .banner.err { background: var(--err-bg); color: var(--err); }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); }
    th { color: var(--muted); font-size: 11px; }
    pre {
      margin: 6px 0 0 0;
      padding: 10px;
      border-radius: 8px;
      background: var(--code-bg);
      overflow-x: auto;
      font-size: 11px;
      font-family: ui-monospace, Consolas, monospace;
    }
    code { background: var(--code-bg); padding: 1px 5px; border-radius: 4px; font-family: ui-monospace, Consolas, monospace; }
    a { color: var(--accent); text-decoration: none; }
    .empty { color: var(--muted); font-size: 12px; }
    .actions-cell { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .toggle-list { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
    .toggle-item { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; font-size: 12px; }
    .toggle-item input[type="checkbox"] { margin-top: 2px; width: 15px; height: 15px; cursor: pointer; }
    .toggle-desc { color: var(--muted); font-size: 11px; display: block; margin-top: 2px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="title">♟️ 实时聊天网页棋社 · AGY 棋室控制台</h1>
      <span class="badge">v${EXTENSION_META.version} · 云端 Cloudflare / 本地双模 · 五子棋 / 国象 / 象棋 / 围棋 9×9 + 原生 MCP</span>
    </div>
    <div class="pills">
      <span id="catPill" class="pill">猫猫检测中...</span>
      <span id="modePill" class="pill">检测模式...</span>
      <span id="statusPill" class="pill">检测中...</span>
    </div>
  </div>
  <div id="banner" class="banner"></div>

  <div class="card">
    <div class="section-title">🐱 原生 AGY哈基米常驻猫猫（直连控制台 genericChannel · 自动对弈 + 表情包聊天 + 观战解说）</div>
    <div class="row" style="justify-content: space-between; margin-bottom: 8px;">
      <div id="catStatusSummary" class="val">检测中...</div>
      <div class="row">
        <select id="selCatModelPreset" title="选择猫猫 AGY 引擎模型（热生效）">
          <option value="">默认 (跟随控制台)</option>
          <option value="gemini-4-neon">Neon</option>
          <option value="gemini-helium">Helium 氦</option>
          <option value="gemini-4-hydrogen">Hydrogen 氢</option>
          <option value="gemini-4-carbon">Carbon 碳</option>
          <option value="gemini-3.8-flash">Flash (gemini-3.8-flash)</option>
          <option value="__custom__">自定义模型...</option>
        </select>
        <select id="selCatEffort" title="选择思考强度（热生效）" style="display:none;">
          <option value="low">思考：低 Low</option>
          <option value="medium" selected>思考：中 Medium</option>
          <option value="high">思考：高 High</option>
          <option value="xhigh">思考：极高 XHigh</option>
        </select>
        <input id="inpCatModelCustom" type="text" placeholder="自定义 AGY 模型 ID" style="display:none; width: 150px;" />
        <select id="selCatDifficulty" title="选择猫猫对弈棋力（热生效）">
          <option value="adaptive" selected>棋力：指导/自适应</option>
          <option value="easy">棋力：简单</option>
          <option value="medium">棋力：中等</option>
          <option value="hard">棋力：困难</option>
        </select>
        <button id="btnCatStart" class="cat">🐱 让猫猫上班（常驻棋室）</button>
        <button id="btnCatStop" class="danger">😴 让猫猫下班</button>
      </div>
    </div>
    <div id="catStatusDetail" class="empty">读取原生 genericChannel 与常驻猫猫状态中...</div>
  </div>

  <div class="card">
    <div class="row" style="justify-content: space-between; margin-bottom: 4px;">
      <div class="section-title" style="margin: 0;">🧠 QQ 跨端共享记忆与隐私保护（即时生效，无需重启猫猫）</div>
      <span id="memPill" class="pill">检测中...</span>
    </div>
    <div id="memStatusDetail" class="empty">检测本地共享记忆通道状态中...</div>
    <div class="toggle-list">
      <label class="toggle-item">
        <input id="chkShareOwnerMemory" type="checkbox" checked />
        <span>
          <strong>开启 QQ 主人私聊记忆互通</strong> (<code>shareOwnerMemory</code>)
          <span class="toggle-desc">开启后，棋社猫猫可参考 QQ/桌面共享记忆自然搭话，并在对局结束时自动回写一条 <code>[棋社]</code> 战况记录（每局去重 1 条）。</span>
        </span>
      </label>
      <label class="toggle-item">
        <input id="chkHideOwnerWithFriends" type="checkbox" checked />
        <span>
          <strong>好友在场自动关闭私聊记忆</strong> (<code>hideOwnerMemoryWithFriends</code>)
          <span class="toggle-desc">检测到房间内有 2 位人类玩家对弈、存在外部观战者或多人同时在线时，自动降级为仅使用 <code>public</code> 公开记忆，严防泄露主人私聊内容。</span>
        </span>
      </label>
    </div>
  </div>

  <div class="grid">
    <div class="card"><div class="label">当前模式与入口</div><div id="stUrl" class="val">-</div></div>
    <div class="card"><div class="label">活跃房间 / 状态</div><div id="stRooms" class="val">-</div></div>
    <div class="card"><div class="label">管理令牌 (x-admin-token)</div><div id="stToken" class="val">-</div></div>
    <div class="card"><div class="label">公网分享 / 隧道</div><div id="stPublic" class="val">-</div></div>
  </div>

  <div class="toolbar">
    <button id="btnRefresh" class="primary">刷新状态</button>
    <button id="btnQuickGomoku" class="primary">新建五子棋房</button>
    <button id="btnQuickChess" class="primary">新建国际象棋房</button>
    <button id="btnQuickXiangqi" class="primary">新建中国象棋房</button>
    <button id="btnQuickGo" class="primary">新建围棋 9×9 房</button>
    <button id="btnStart">启动本地服务</button>
    <button id="btnStop" class="danger">停止本地服务</button>
    <button id="btnTunnelStart">开启公网隧道</button>
    <button id="btnTunnelStop" class="danger">停止公网隧道</button>
    <span id="openLinkWrap"></span>
  </div>

  <div class="card">
    <div class="section-title">自定义创建对局房间</div>
    <div class="row">
      <select id="selGame">
        <option value="gomoku">五子棋 (15×15 Alpha-Beta)</option>
        <option value="chess">国际象棋 (chess.js + 引擎)</option>
        <option value="xiangqi">中国象棋 (红先黑后 · 9×10)</option>
        <option value="go">围棋 9×9 (提子/劫争/贴目)</option>
      </select>
      <input id="inpName" type="text" placeholder="房间名称（可选）" />
      <select id="selDiff">
        <option value="adaptive">自适应陪练 (adaptive)</option>
        <option value="easy">初级 (easy)</option>
        <option value="medium" selected>中级 (medium)</option>
        <option value="hard">高级 (hard)</option>
      </select>
      <button id="btnCreate" class="primary">创建房间</button>
    </div>
  </div>

  <div class="card">
    <div class="section-title">实时房间列表</div>
    <div id="roomsBox" class="empty">加载中...</div>
  </div>

  <div class="card">
    <div class="section-title">Antigravity 原生 MCP 配置片段 (<code>mcp_config.json</code>)</div>
    <div id="mcpHint" class="empty">自动根据云端 <code>cloudUrl</code> 或本地 <code>chessClubUrl</code> 填充 <code>CHESS_CLUB_URL</code>：</div>
    <pre id="mcpSnippet">加载中...</pre>
  </div>

  <div class="card">
    <div class="section-title">☁️ Cloudflare Workers 云端部署速览（推荐）</div>
    <div class="empty">部署至 Cloudflare Workers + Durable Objects 后，填入插件设置 <code>cloudUrl</code> 即可零本地常驻进程运行，完整指南见 <code>cloudflare-worker/DEPLOY_GUIDE.md</code>：</div>
    <pre>cd cloudflare-worker
npm install
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy</pre>
  </div>

  <script>
    (function () {
      let seq = 0;
      const pending = new Map();
      window.addEventListener('message', (ev) => {
        const d = ev.data || {};
        if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
          const resolve = pending.get(d.reqId);
          pending.delete(d.reqId);
          resolve(d);
        }
      });
      function callAction(action, payload) {
        return new Promise((resolve) => {
          const reqId = 'hcc_' + (++seq);
          pending.set(reqId, resolve);
          window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload: payload || {} }, '*');
        });
      }
      function notifyResize() {
        const h = Math.max(520, Math.min(1300, document.body.scrollHeight + 28));
        window.parent.postMessage({ type: 'hakimi-ext-resize', height: h }, '*');
      }
      function esc(s) {
        return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      }
      function showBanner(msg, ok) {
        const el = document.getElementById('banner');
        el.textContent = msg;
        el.className = 'banner show ' + (ok ? 'ok' : 'err');
        notifyResize();
      }
      async function refreshAll() {
        const [stRes, roomsRes, mcpRes, catRes] = await Promise.all([
          callAction('checkStatus'),
          callAction('listRooms'),
          callAction('showMcpSnippet'),
          callAction('catBotStatus'),
        ]);
        const st = stRes.result?.data || {};
        const cat = catRes.result?.data || st.catDaemon || {};
        const catRunning = Boolean(cat.running);
        const gcReady = Boolean(cat.genericChannelReady);
        const gcPort = cat.consolePort || 3120;
        const gcStatusText = gcReady
          ? 'AGY哈基米原生 genericChannel (127.0.0.1:' + gcPort + ' · 已就绪)'
          : 'genericChannel 未开启（请在控制台开启通用桥接通道并设置 Token）';
        const catPill = document.getElementById('catPill');
        catPill.textContent = catRunning ? '🐱 猫猫上班中' : '😴 猫猫休班';
        catPill.className = 'pill ' + (catRunning ? (gcReady ? 'ok' : 'err') : '');
        document.getElementById('catStatusSummary').textContent = catRunning
          ? '上班中 · 「' + (cat.nickname || '星空哈基米') + '」(PID ' + (cat.pid || '-') + ')'
          : '当前休班中 · 点击右侧按钮即可让猫猫常驻棋室';
        const chatProbPct = Math.round((typeof cat.chatProbability === 'number' ? cat.chatProbability : 0.12) * 100);
        const catModelTag = cat.catModel || '跟随控制台默认';
        document.getElementById('catStatusDetail').textContent = catRunning
          ? '引擎：' + gcStatusText
            + ' | 模型：' + catModelTag
            + ' | 观战解说：' + (cat.spectator ? '开启' : '关闭')
            + ' | 说话概率：' + chatProbPct + '%'
            + ' | 已落子 ' + (cat.movesPlayed || 0) + ' 步 · 已发言 ' + (cat.chatsSent || 0) + ' 次'
            + ' | 最近动态：' + (cat.lastAction || '监听中')
            + (cat.error ? ' | 提示：' + cat.error : '')
          : '引擎：' + gcStatusText + ' · 模型：' + catModelTag + ' · 支持五子棋/国际象棋/中国象棋/围棋 9×9，上班后直接复用控制台模型、活跃角色卡、黑话梗、公开共享记忆与桌宠，支持低打扰自然概率发言（普通落子默认 12% 开口 + 3步/30s 自主冷却，静默落子不耗 LLM 额度）、16 款棋社表情包与自适应陪练教学。';
        const btnCatStart = document.getElementById('btnCatStart');
        const btnCatStop = document.getElementById('btnCatStop');
        if (btnCatStart) btnCatStart.disabled = catRunning;
        if (btnCatStop) btnCatStop.disabled = !catRunning;

        const memReady = Boolean(cat.sharedMemoryReady);
        const shareOwner = cat.shareOwnerMemory !== false;
        const hideWithFriends = cat.hideOwnerMemoryWithFriends !== false;
        const memPill = document.getElementById('memPill');
        if (memPill) {
          memPill.textContent = !shareOwner
            ? '已关闭互通'
            : (memReady ? '共享记忆已就绪' : '未检测到本地令牌');
          memPill.className = 'pill ' + (!shareOwner ? '' : (memReady ? 'ok' : 'err'));
        }
        const chkShare = document.getElementById('chkShareOwnerMemory');
        const chkHide = document.getElementById('chkHideOwnerWithFriends');
        if (chkShare) chkShare.checked = shareOwner;
        if (chkHide) {
          chkHide.checked = hideWithFriends;
          chkHide.disabled = !shareOwner;
        }
        const memDetail = document.getElementById('memStatusDetail');
        if (memDetail) {
          const writes = Number(cat.memoryWrites || 0);
          const reads = Number(cat.memoryReads || 0);
          const lastWrite = cat.lastMemoryWrite ? ' | 最近回写：' + cat.lastMemoryWrite : '';
          memDetail.textContent = (memReady
            ? '本机共享记忆通道 (127.0.0.1:' + gcPort + ') 已连接'
            : '未检测到本机控制台/桌面共享记忆令牌，请确认 AGY哈基米控制台已启动')
            + ' | 已读取 ' + reads + ' 次 · 已回写战况 ' + writes + ' 条'
            + lastWrite;
        }
        const isCloud = Boolean(st.isCloud);
        const modePill = document.getElementById('modePill');
        modePill.textContent = isCloud ? '当前模式：云端 Cloudflare 模式' : '当前模式：本地模式';
        modePill.className = 'pill ' + (isCloud ? 'cloud' : '');

        const pill = document.getElementById('statusPill');
        pill.textContent = st.online ? '在线运行中' : '离线 / 未连接';
        pill.className = 'pill ' + (st.online ? 'ok' : 'err');

        const activeUrl = st.activeUrl || st.baseUrl || '-';
        const stUrlEl = document.getElementById('stUrl');
        stUrlEl.innerHTML = activeUrl && activeUrl.startsWith('http')
          ? '<a href="' + esc(activeUrl) + '" target="_blank" rel="noopener">' + esc(activeUrl) + ' ↗</a>'
          : esc(activeUrl);

        const upSec = st.health ? Math.floor((st.health.uptimeMs || 0) / 1000) : 0;
        document.getElementById('stRooms').textContent = st.online
          ? (st.health?.roomsCount ?? 0) + ' 个房间' + (upSec > 0 ? ' · ' + upSec + 's' : '')
          : '服务离线';

        const tokSourceMap = { env: '环境变量已就绪', file: '本地令牌文件已就绪', none: '未配置' };
        document.getElementById('stToken').textContent = tokSourceMap[st.adminTokenSource] || '未配置';

        const pubEl = document.getElementById('stPublic');
        if (isCloud) {
          pubEl.innerHTML = '<a href="' + esc(st.cloudUrl) + '" target="_blank" rel="noopener">云端直连（无需隧道）↗</a>';
        } else if (st.publicUrl) {
          const srcTag = st.tunnel?.running ? ' (隧道运行中)' : ' (手动配置)';
          pubEl.innerHTML = '<a href="' + esc(st.publicUrl) + '" target="_blank" rel="noopener">' + esc(st.publicUrl) + ' ↗</a>' + esc(srcTag);
        } else if (st.tunnel?.running) {
          pubEl.textContent = '隧道启动中，请稍候刷新...';
        } else {
          pubEl.textContent = '未开启（可开启隧道或配置 cloudUrl）';
        }

        // Disable local-only buttons in cloud mode
        ['btnStart', 'btnStop', 'btnTunnelStart', 'btnTunnelStop'].forEach((id) => {
          const btn = document.getElementById(id);
          if (btn) btn.disabled = isCloud;
        });

        const linkWrap = document.getElementById('openLinkWrap');
        const primaryOpen = st.publicUrl || (st.online ? activeUrl : '');
        linkWrap.innerHTML = primaryOpen
          ? '<a href="' + esc(primaryOpen) + '" target="_blank" rel="noopener">打开网页棋社 ↗</a>'
          : '';

        const rooms = roomsRes.result?.data?.rooms || [];
        const box = document.getElementById('roomsBox');
        if (!st.online) {
          box.innerHTML = isCloud
            ? '<div class="empty">无法连接云端棋社，请检查 <code>cloudUrl</code> 与 Worker 状态。</div>'
            : '<div class="empty">本地棋社服务未启动，点击上方「启动本地服务」或配置 <code>cloudUrl</code> 切换云端模式。</div>';
        } else if (rooms.length === 0) {
          box.innerHTML = '<div class="empty">暂无活跃房间，点击上方按钮新建五子棋、国际象棋、中国象棋或围棋 9×9 房间开始对局。</div>';
        } else {
          const gameLabels = { gomoku: '五子棋', chess: '国际象棋', xiangqi: '中国象棋', go: '围棋 9×9' };
          let html = '<table><thead><tr><th>房间</th><th>棋种</th><th>对阵</th><th>手数 / 观战</th><th>操作</th></tr></thead><tbody>';
          for (const r of rooms) {
            const gLabel = gameLabels[r.gameType] || r.gameType;
            const b = r.seats?.black?.nickname || '黑方';
            const w = r.seats?.white?.nickname || (r.gameType === 'xiangqi' ? '红方' : '白方');
            const matchup = r.gameType === 'xiangqi' ? (w + ' (红) vs ' + b + ' (黑)') : (b + ' vs ' + w);
            const joinBase = st.publicUrl || activeUrl || '';
            const joinUrl = joinBase + '/?room=' + encodeURIComponent(r.id);
            html += '<tr><td>' + esc(r.name) + ' <code>' + esc(r.id) + '</code></td>'
              + '<td>' + esc(gLabel) + '</td>'
              + '<td>' + esc(matchup) + '</td>'
              + '<td>' + (r.moveCount || 0) + ' / ' + (r.spectatorCount || 0) + '</td>'
              + '<td class="actions-cell"><a href="' + esc(joinUrl) + '" target="_blank" rel="noopener">入室 ↗</a>'
              + '<button class="danger sm btn-close-room" data-room-id="' + esc(r.id) + '">关闭房间</button></td></tr>';
          }
          html += '</tbody></table>';
          box.innerHTML = html;
          box.querySelectorAll('.btn-close-room').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const rid = btn.getAttribute('data-room-id') || '';
              if (!rid) return;
              btn.disabled = true;
              const res = await callAction('closeRoom', { roomId: rid });
              showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
              await refreshAll();
            });
          });
        }

        document.getElementById('mcpSnippet').textContent = mcpRes.result?.data?.snippetText || '';
        notifyResize();
      }

      const EFFORT_FAMILIES = new Set(['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-carbon']);
      function getSelectedCatModel() {
        const preset = document.getElementById('selCatModelPreset').value;
        if (preset === '__custom__') {
          return document.getElementById('inpCatModelCustom').value.trim();
        }
        if (EFFORT_FAMILIES.has(preset)) {
          const effort = document.getElementById('selCatEffort').value || 'medium';
          return preset + '-' + effort;
        }
        return preset;
      }
      function getSelectedCatDifficulty() {
        return document.getElementById('selCatDifficulty')?.value || 'adaptive';
      }
      function updateModelSubControlsVisibility() {
        const preset = document.getElementById('selCatModelPreset').value;
        document.getElementById('inpCatModelCustom').style.display = preset === '__custom__' ? 'inline-block' : 'none';
        document.getElementById('selCatEffort').style.display = EFFORT_FAMILIES.has(preset) ? 'inline-block' : 'none';
      }
      async function pushCatRuntimeConfig() {
        const res = await callAction('setCatModel', {
          catModel: getSelectedCatModel(),
          catDifficulty: getSelectedCatDifficulty(),
        });
        showBanner(res.result?.message || res.result?.error || '猫猫后台配置已生效', Boolean(res.result?.ok));
        await refreshAll();
      }
      document.getElementById('selCatModelPreset').addEventListener('change', async () => {
        updateModelSubControlsVisibility();
        if (document.getElementById('selCatModelPreset').value !== '__custom__') {
          await pushCatRuntimeConfig();
        }
      });
      document.getElementById('selCatEffort').addEventListener('change', pushCatRuntimeConfig);
      document.getElementById('selCatDifficulty').addEventListener('change', pushCatRuntimeConfig);
      document.getElementById('inpCatModelCustom').addEventListener('change', pushCatRuntimeConfig);
      document.getElementById('btnRefresh').addEventListener('click', () => refreshAll());
      async function saveMemoryPrivacyFromPanel() {
        const shareOwnerMemory = Boolean(document.getElementById('chkShareOwnerMemory').checked);
        const hideOwnerMemoryWithFriends = Boolean(document.getElementById('chkHideOwnerWithFriends').checked);
        const res = await callAction('setMemoryPrivacy', { shareOwnerMemory, hideOwnerMemoryWithFriends });
        showBanner(res.result?.message || res.result?.error || '隐私开关已更新', Boolean(res.result?.ok));
        await refreshAll();
      }
      document.getElementById('chkShareOwnerMemory').addEventListener('change', saveMemoryPrivacyFromPanel);
      document.getElementById('chkHideOwnerWithFriends').addEventListener('change', saveMemoryPrivacyFromPanel);
      document.getElementById('btnCatStart').addEventListener('click', async () => {
        showBanner('正在唤醒常驻哈基米猫猫上班...', true);
        const res = await callAction('startCatBot', { catModel: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnCatStop').addEventListener('click', async () => {
        showBanner('正在通知常驻猫猫下班...', true);
        const res = await callAction('stopCatBot');
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnQuickGomoku').addEventListener('click', async () => {
        const res = await callAction('createRoom', { gameType: 'gomoku', model: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        if (res.result?.ok) await refreshAll();
      });
      document.getElementById('btnQuickChess').addEventListener('click', async () => {
        const res = await callAction('createRoom', { gameType: 'chess', model: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        if (res.result?.ok) await refreshAll();
      });
      document.getElementById('btnQuickXiangqi').addEventListener('click', async () => {
        const res = await callAction('createRoom', { gameType: 'xiangqi', model: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        if (res.result?.ok) await refreshAll();
      });
      document.getElementById('btnQuickGo').addEventListener('click', async () => {
        const res = await callAction('createRoom', { gameType: 'go', model: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        if (res.result?.ok) await refreshAll();
      });
      document.getElementById('btnStart').addEventListener('click', async () => {
        showBanner('正在启动本地棋社服务...', true);
        const res = await callAction('startServer');
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnStop').addEventListener('click', async () => {
        const res = await callAction('stopServer');
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnTunnelStart').addEventListener('click', async () => {
        showBanner('正在开启 Cloudflare 公网隧道（约 3~8 秒）...', true);
        const res = await callAction('startTunnel');
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnTunnelStop').addEventListener('click', async () => {
        const res = await callAction('stopTunnel');
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        await refreshAll();
      });
      document.getElementById('btnCreate').addEventListener('click', async () => {
        const gameType = document.getElementById('selGame').value;
        const name = document.getElementById('inpName').value.trim();
        const difficulty = document.getElementById('selDiff').value;
        const res = await callAction('createRoom', { gameType, name, difficulty, model: getSelectedCatModel() });
        showBanner(res.result?.message || res.result?.error || '操作完成', Boolean(res.result?.ok));
        if (res.result?.ok) {
          document.getElementById('inpName').value = '';
          await refreshAll();
        }
      });
      refreshAll();
    })();
  </script>
</body>
</html>`;
}

const extension = {
  ...EXTENSION_META,

  settings: [
    {
      key: 'cloudUrl',
      label: '云端 Cloudflare Workers 地址（推荐）',
      type: 'text',
      default: '',
      placeholder: 'https://chess.yourdomain.com',
      description: '填写后自动进入云端 Cloudflare 模式，无需启动本机棋社服务或 cloudflared 隧道；留空则使用本地模式。',
    },
    {
      key: 'adminTokenEnv',
      label: '管理令牌环境变量名',
      type: 'text',
      default: DEFAULT_ADMIN_TOKEN_ENV,
      placeholder: DEFAULT_ADMIN_TOKEN_ENV,
      description: '从本机环境变量安全读取 x-admin-token（用于建房/关房鉴权），默认 CHESS_CLUB_ADMIN_TOKEN。',
    },
    {
      key: 'adminTokenFile',
      label: '管理令牌文件路径（可选）',
      type: 'text',
      default: '',
      placeholder: '留空仅使用环境变量；可填写本地只读令牌文件路径',
      description: '若未设置环境变量，可指定一个本机文件路径安全读取管理令牌（取首行内容）。',
    },
    {
      key: 'chessClubUrl',
      label: '本地棋社服务地址 (HTTP/WS)',
      type: 'text',
      default: DEFAULT_CHESS_CLUB_URL,
      placeholder: DEFAULT_CHESS_CLUB_URL,
      description: '本地回退模式使用的单端口棋社地址，默认 http://127.0.0.1:3200。',
    },
    {
      key: 'chessClubDir',
      label: 'hakimi-chess-club 本地目录（可选）',
      type: 'text',
      default: '',
      placeholder: '留空自动探测本机 hakimi-chess-club 目录',
      description: '用于本地模式一键启动服务与生成 MCP 配置路径。',
    },
    {
      key: 'publicUrl',
      label: '本地模式手动公网地址（可选）',
      type: 'text',
      default: '',
      placeholder: 'https://your-tunnel.trycloudflare.com',
      description: '本地公网穿透地址（如 SakuraFrp / OpenFrp / 手动隧道），配置后 /chess 与 /chess url 会与 cloudUrl 一起返回双路线链接。',
    },
    {
      key: 'primaryMode',
      label: '主力运行路线 (primaryMode)',
      type: 'select',
      default: 'auto',
      options: [
        { value: 'auto', label: '自动（填写 cloudUrl 时优先云端，否则本地）' },
        { value: 'local', label: '本地主力优先（推荐搭配穿透 + 云端备用）' },
        { value: 'cloud', label: '云端 Cloudflare 优先' },
      ],
      description: '同时配置了本地与云端 cloudUrl 时，用于指定建房/控制台默认操作的主力路线。',
    },
    {
      key: 'catDualListen',
      label: '常驻猫猫双端同时上班 (catDualListen)',
      type: 'boolean',
      default: false,
      description: '开启后，当同时配置了本地服务与云端 cloudUrl 时，常驻猫猫会同时监听本地与云端两条路线，两边建房均自动入座与观战。',
    },
    {
      key: 'tunnelProtocol',
      label: '本地 Cloudflare 隧道协议 (tunnelProtocol)',
      type: 'select',
      default: DEFAULT_TUNNEL_PROTOCOL,
      options: [
        { value: 'http2', label: 'http2（推荐，规避 UDP 7844 丢包）' },
        { value: 'quic', label: 'quic（UDP 7844）' },
        { value: 'auto', label: 'auto（自动协商）' },
      ],
      description: '本地模式一键开启 Cloudflare 隧道时使用的传输协议（http2 / quic / auto），默认 http2。',
    },
    {
      key: 'catSpectator',
      label: '开启人人/人机对局观战解说 (catSpectator)',
      type: 'boolean',
      default: true,
      description: '开启后，常驻猫猫会自动进入含人类棋手的人人对局与人机对局观战（猫猫亲自下棋时严格互斥不观战），开局暖场并在关键节点或人类聊天时通过原生 genericChannel 互动解说。',
    },
    {
      key: 'shareOwnerMemory',
      label: '开启 QQ 主人私聊记忆互通 (shareOwnerMemory)',
      type: 'boolean',
      default: true,
      description: '开启后，常驻猫猫会按需拉取本机跨端共享记忆摘要融入棋室对话，并在对局结束时自动回写一条 [棋社] 战况记录（每局去重 1 条，来源 chess-club），让 QQ 私聊猫猫立刻知道刚下过棋。',
    },
    {
      key: 'hideOwnerMemoryWithFriends',
      label: '好友在场自动关闭私聊记忆 (hideOwnerMemoryWithFriends)',
      type: 'boolean',
      default: true,
      description: '强烈建议开启：当检测到房间内有 2 位人类玩家对弈、存在除主人外的外部观战者或多人同时在线时，自动降级为仅使用 public 公开记忆，绝不把主人私聊记忆泄露给好友。',
    },
    {
      key: 'catNickname',
      label: '常驻猫猫棋室昵称 (catNickname)',
      type: 'text',
      default: '',
      placeholder: '留空自动使用当前活跃角色卡名（默认 星空哈基米）',
      description: '可选：自定义常驻猫猫在棋室中显示的昵称；留空自动读取 Hakimipara 当前活跃角色卡名称。',
    },
    {
      key: 'catModel',
      label: '常驻猫猫 AGY 模型偏好 (catModel)',
      type: 'text',
      default: '',
      placeholder: '留空跟随控制台；可填 neon / helium / hydrogen / carbon / flash 或完整模型 ID',
      description: '可选：指定常驻猫猫请求 AGY 引擎 genericChannel 时使用的 Gemini 模型（如 neon -> gemini-4-neon-medium、helium -> gemini-helium-low、hydrogen -> gemini-4-hydrogen-low、carbon -> gemini-4-carbon-medium、flash -> gemini-3.8-flash，或直接填完整模型 ID，保存即热生效）；房间座位 seat.model 优先级更高。',
    },
    {
      key: 'catDifficulty',
      label: '常驻猫猫默认棋力 (catDifficulty)',
      type: 'select',
      default: 'adaptive',
      options: [
        { value: 'adaptive', label: '指导/自适应 (adaptive)' },
        { value: 'easy', label: '简单 (easy)' },
        { value: 'medium', label: '中等 (medium)' },
        { value: 'hard', label: '困难 (hard)' },
      ],
      description: '控制常驻猫猫的对弈棋力等级（在沙箱面板切换后立即热生效，无需重启猫猫）。',
    },
    {
      key: 'catChatProbability',
      label: '普通落子说话概率',
      type: 'number',
      default: 0.12,
      min: 0,
      max: 1,
      step: 0.02,
      description: '普通落子时猫猫开口说话的概率（0~1，步长 0.02，默认 0.12 即 12%）；未命中或处于自主发言冷却（至少间隔 3 步猫棋或 30s）时直接静默落子且不调用 LLM，大幅节省额度。无开局自动寒暄，关键时刻概率上限 35%，终局 60%，人类直接聊天或点名时 100% 回复。',
    },
    {
      key: 'defaultDifficulty',
      label: '默认内置引擎难度',
      type: 'text',
      default: 'medium',
      placeholder: 'adaptive / easy / medium / hard',
      description: '快捷建房时内置引擎的默认棋力等级（adaptive / easy / medium / hard）。',
    },
    {
      key: 'ownerQQ',
      label: '主人 QQ 号（可选）',
      type: 'text',
      default: '',
      placeholder: '留空自动使用控制台默认配置',
      description: '可选：用于对 /chess new、/chess close 与隧道控制命令进行主人鉴权。',
    },
  ],

  commands: {
    '/chess': handleChessCommand,
    '/棋社': handleChessCommand,
  },

  onConfigChange({ config, stateDir } = {}) {
    try {
      writeMemoryPrivacySettings(
        {
          ...(typeof config?.shareOwnerMemory === 'boolean' ? { shareOwnerMemory: config.shareOwnerMemory } : {}),
          ...(typeof config?.hideOwnerMemoryWithFriends === 'boolean'
            ? { hideOwnerMemoryWithFriends: config.hideOwnerMemoryWithFriends }
            : {}),
        },
        config,
        { stateDir },
      );
      if (config?.catModel !== undefined || config?.catDifficulty !== undefined) {
        writeRuntimeCatModel(
          {
            ...(config?.catModel !== undefined ? { catModel: config.catModel } : {}),
            ...(config?.catDifficulty !== undefined ? { catDifficulty: config.catDifficulty } : {}),
          },
          { stateDir },
        );
      }
    } catch {
      // ignore sync error
    }
  },

  setupGuide({ config, extensionDir, stateDir }) {
    const modeInfo = getModeInfo(config);
    const detectedDir = resolveChessClubDir(config, extensionDir);
    const dirReady = isChessClubProjectDir(detectedDir);
    const gcStatus = readGenericChannelStatus({ stateDir });
    return {
      title: `实时聊天网页棋社 · AGY 棋室 (v${EXTENSION_META.version})`,
      summary:
        '支持云端 Cloudflare Workers（零本地进程）与本地单端口双模运行，常驻猫猫原生直连 AGY哈基米控制台 genericChannel，提供五子棋 + 国际象棋 + 中国象棋 + 9×9 围棋实时对战聊天、模型选择、0-Token 建房/关房命令及原生 AGY MCP 接入。',
      notice: modeInfo.isCloud
        ? `当前为云端 Cloudflare 模式：${modeInfo.cloudUrl}，好友打开链接即玩，无需启动本地服务或隧道。`
        : '当前为本地模式（默认 127.0.0.1:3200）。推荐部署 cloudflare-worker 并填写 cloudUrl 切换至零依赖云端模式。',
      panelAction: 'renderPanel',
      panelTitle: '实时聊天网页棋社 · 双模控制台面板',
      panelHeight: 740,
      checks: [
        {
          id: 'generic-channel',
          label: 'AGY哈基米原生 genericChannel 引擎',
          status: gcStatus.ready ? 'ok' : 'missing',
          detail: gcStatus.ready
            ? `已就绪 (${gcStatus.endpoint} · 公开记忆注入=${gcStatus.injectSharedMemoryPublic ? '开' : '关'})`
            : GENERIC_CHANNEL_HINT,
          actionId: 'catBotStatus',
          actionLabel: '查看猫猫状态',
        },
        {
          id: 'mode-check',
          label: modeInfo.isCloud ? '云端 Cloudflare 模式' : '本地棋社项目目录',
          status: modeInfo.isCloud ? 'ok' : dirReady ? 'ok' : 'missing',
          detail: modeInfo.isCloud
            ? `已配置云端入口 (${modeInfo.cloudUrl})`
            : dirReady
              ? `已定位本地项目目录 (${detectedDir})`
              : '未检测到 server/index.ts，可填写 cloudUrl 使用云端模式或填写 chessClubDir',
          actionId: 'checkStatus',
          actionLabel: '检测在线状态',
        },
        {
          id: 'mcp-bridge',
          label: 'Antigravity 原生 MCP 接入',
          status: 'info',
          detail: `目标服务：${modeInfo.activeUrl}（可点击右侧查看 mcp_config.json 片段）`,
          actionId: 'showMcpSnippet',
          actionLabel: '查看 MCP 配置',
        },
      ],
      steps: [
        {
          title: '第 1 步：选择云端 Cloudflare 模式或本地模式',
          detail: '推荐在设置中填入 Cloudflare Workers 地址 (cloudUrl)；或留空后点击「启动本地服务」。',
          actionId: 'checkStatus',
          actionLabel: '检测服务状态',
        },
        {
          title: '第 2 步：在 QQ 发送 /chess new gomoku、/chess close <id> 或 /chess url',
          detail: '0-Token 命令直接建房、关房与分享直连链接，AGY 猫猫可通过 MCP 随时加入对弈。',
        },
      ],
    };
  },

  actions: {
    checkStatus: {
      label: '检查棋社服务状态',
      description: '检测当前模式（云端/本地）、/api/health 在线状态、管理令牌状态与隧道状态',
      timeoutMs: 8000,
      run: async ({ config, extensionDir, stateDir }) => {
        const modeInfo = getModeInfo(config);
        const probe = await probeChessClub(config);
        const dir = resolveChessClubDir(config, extensionDir);
        const tokenInfo = resolveAdminToken(config);
        const { publicUrl, source: publicUrlSource, tunnel } = getEffectivePublicUrl(config);
        const modeLabel = modeInfo.isCloud ? '云端 Cloudflare 模式' : '本地模式';
        return {
          ok: true,
          message: probe.online
            ? `[${modeLabel}] 棋社在线 (${probe.baseUrl} · ${probe.health?.roomsCount ?? 0} 个房间)`
            : `[${modeLabel}] 棋社未在线 (${probe.baseUrl})`,
          data: {
            mode: modeInfo.mode,
            isCloud: modeInfo.isCloud,
            cloudUrl: modeInfo.cloudUrl,
            localUrl: modeInfo.localUrl,
            activeUrl: modeInfo.activeUrl,
            online: probe.online,
            baseUrl: probe.baseUrl,
            publicUrl,
            publicUrlSource,
            adminTokenConfigured: Boolean(tokenInfo.token),
            adminTokenSource: tokenInfo.source,
            tunnel,
            cloudflaredAvailable: Boolean(findCloudflaredBinary()),
            health: probe.health,
            error: probe.error,
            chessClubDir: dir,
            dirExists: isChessClubProjectDir(dir),
            managedPid: isProcessAlive(managedServerPid) ? managedServerPid : null,
            catDaemon: readCatDaemonState({ stateDir }, config),
          },
        };
      },
    },

    startCatBot: {
      label: '🐱 让猫猫上班（常驻棋室）',
      description: '后台启动常驻哈基米猫猫守护进程，自动监听云端/本地棋社对弈与观战',
      timeoutMs: 10000,
      run: async ({ config, extensionDir, stateDir, payload }) =>
        startCatDaemon(config, {
          extensionDir,
          stateDir,
          ...(payload?.catModel !== undefined ? { catModel: payload.catModel } : {}),
        }),
    },

    stopCatBot: {
      label: '😴 让猫猫下班',
      description: '优雅停止常驻哈基米猫猫守护进程并清理状态',
      timeoutMs: 8000,
      run: async ({ stateDir }) => stopCatDaemon({ stateDir }),
    },

    catBotStatus: {
      label: '查看常驻猫猫状态',
      description: '查询原生 genericChannel 引擎就绪状态、共享记忆互通状态及常驻猫猫运行统计',
      timeoutMs: 5000,
      run: async ({ config, stateDir }) => {
        const st = readCatDaemonState({ stateDir }, config);
        const gcTag = st.genericChannelReady
          ? `原生 genericChannel:${st.consolePort} 就绪`
          : 'genericChannel 未开启';
        return {
          ok: true,
          message: st.running
            ? `🐱 常驻猫猫 v${st.version || EXTENSION_META.version}「${st.nickname}」上班中 (${gcTag} · PID ${st.pid} · 落子 ${st.movesPlayed} / 发言 ${st.chatsSent} · 记忆回写 ${st.memoryWrites || 0})`
            : `😴 常驻猫猫 v${EXTENSION_META.version} 当前休班中 (${gcTag})`,
          data: st,
        };
      },
    },

    setCatModel: {
      label: '热切换猫猫模型与棋力',
      description: '实时切换常驻猫猫的 AGY 模型、思考强度与对弈棋力，无需重启猫猫',
      timeoutMs: 5000,
      hidden: true,
      run: async ({ payload, stateDir }) => {
        const next = writeRuntimeCatModel(
          {
            ...(payload?.catModel !== undefined ? { catModel: payload.catModel } : {}),
            ...(payload?.catDifficulty !== undefined ? { catDifficulty: payload.catDifficulty } : {}),
          },
          { stateDir },
        );
        return {
          ok: true,
          message: `已热更新猫猫后台配置（立即生效）：模型=${next.catModel || '跟随控制台默认'}，棋力=${next.catDifficulty}`,
          data: next,
        };
      },
    },

    setMemoryPrivacy: {
      label: '更新跨端共享记忆与隐私开关',
      description: '实时切换 QQ 主人私聊记忆互通与好友在场自动降级保护开关（无需重启猫猫）',
      timeoutMs: 5000,
      run: async ({ config, stateDir, payload }) => {
        const next = writeMemoryPrivacySettings(
          {
            ...(typeof payload?.shareOwnerMemory === 'boolean' ? { shareOwnerMemory: payload.shareOwnerMemory } : {}),
            ...(typeof payload?.hideOwnerMemoryWithFriends === 'boolean'
              ? { hideOwnerMemoryWithFriends: payload.hideOwnerMemoryWithFriends }
              : {}),
          },
          config,
          { stateDir },
        );
        return {
          ok: true,
          message: `已更新共享记忆隐私开关（立即生效）：私聊记忆互通=${next.shareOwnerMemory ? '开' : '关'}，好友在场隐藏私聊=${next.hideOwnerMemoryWithFriends ? '开' : '关'}`,
          data: next,
        };
      },
    },

    listRooms: {
      label: '列出实时房间',
      description: '从当前模式（云端或本地）棋社服务拉取活跃房间列表',
      timeoutMs: 8000,
      run: async ({ config }) => {
        const res = await fetchRoomsList(config);
        if (!res.ok) {
          return {
            ok: true,
            message: `棋社离线或暂不可达 (${res.error})`,
            data: { count: 0, rooms: [], offline: true },
          };
        }
        return {
          ok: true,
          message: `当前共有 ${res.rooms.length} 个活跃房间`,
          data: { count: res.rooms.length, rooms: res.rooms, offline: false },
        };
      },
    },

    createRoom: {
      label: '创建对局房间',
      description: '在云端或本地棋社创建五子棋/国际象棋/中国象棋/围棋 9×9 房间并返回可分享链接',
      timeoutMs: 8000,
      run: async ({ config, payload }) => {
        const created = await createChessClubRoom(config, {
          gameType: payload?.gameType || 'gomoku',
          name: payload?.name || '',
          difficulty: payload?.difficulty || config?.defaultDifficulty || 'medium',
          model: payload?.model || config?.catModel || '',
        });
        if (!created.ok || !created.room) {
          return {
            ok: false,
            error: created.error || '创建房间失败',
          };
        }
        const urls = buildShareUrls(config, created.room.id);
        return {
          ok: true,
          message: `已创建${formatGameLabel(created.room.gameType)}房间「${created.room.name}」(${created.room.id})`,
          data: {
            room: created.room,
            urls,
          },
        };
      },
    },

    closeRoom: {
      label: '关闭对局房间',
      description: '调用 /api/rooms/:id/close 关闭指定房间（自动附带 x-admin-token 或本地管理授权）',
      timeoutMs: 8000,
      run: async ({ config, payload }) => {
        const roomId = String(payload?.roomId || '').trim();
        const res = await closeChessClubRoom(config, {
          roomId,
          hostToken: payload?.hostToken || '',
          reason: payload?.reason || '',
        });
        if (!res.ok) {
          return {
            ok: false,
            error: res.error || `关闭房间 ${roomId} 失败`,
          };
        }
        return {
          ok: true,
          message: `已关闭房间 ${roomId}`,
          data: res.data || { roomId, closed: true },
        };
      },
    },

    startTunnel: {
      label: '开启公网链接 (Cloudflare)',
      description: '本地模式下启动 cloudflared 隧道（云端模式下无需启动）',
      timeoutMs: 25000,
      run: async ({ config, extensionDir }) => startCloudflareTunnel(config, { extensionDir }),
    },

    stopTunnel: {
      label: '停止公网隧道',
      description: '停止正在运行的本地 Cloudflare 公网隧道进程并清理状态',
      timeoutMs: 8000,
      run: async () => stopCloudflareTunnel(),
    },

    startServer: {
      label: '启动本地棋社服务',
      description: '本地模式下后台独立进程启动 hakimi-chess-club 单端口 HTTP + WebSocket 服务',
      timeoutMs: 12000,
      run: async ({ config, extensionDir }) => {
        const modeInfo = getModeInfo(config);
        if (modeInfo.isCloud) {
          return {
            ok: true,
            message: `当前为云端 Cloudflare 模式 (${modeInfo.cloudUrl})，无需启动本地棋社服务`,
            data: { mode: 'cloud', online: true, activeUrl: modeInfo.cloudUrl },
          };
        }
        const res = await ensureLocalServerRunning(config, extensionDir, 5000);
        if (res.alreadyRunning) {
          return {
            ok: true,
            message: `本地棋社服务已在运行 (${res.baseUrl})`,
            data: { online: true, alreadyRunning: true, baseUrl: res.baseUrl, health: res.health },
          };
        }
        if (res.online) {
          return {
            ok: true,
            message: `本地棋社服务已启动 (${res.baseUrl} · PID ${res.pid || '-'})`,
            data: {
              online: true,
              pid: res.pid,
              baseUrl: res.baseUrl,
              health: res.health,
            },
          };
        }
        if (res.autoStarted) {
          return {
            ok: true,
            message: `已触发后台启动 (PID ${res.pid || '-'})，请稍候点击刷新确认在线状态`,
            data: { online: false, pid: res.pid, baseUrl: res.baseUrl, dir: res.dir },
          };
        }
        return {
          ok: false,
          error: res.error || '启动本地棋社服务失败',
        };
      },
    },

    stopServer: {
      label: '停止本地棋社服务',
      description: '停止由本扩展拉起的本地棋社后台进程',
      timeoutMs: 6000,
      run: async () => {
        if (!isProcessAlive(managedServerPid)) {
          managedServerPid = null;
          return {
            ok: true,
            message: '当前无由本扩展托管运行中的本地棋社进程',
            data: { stopped: false },
          };
        }
        const pid = managedServerPid;
        try {
          await terminateProcessTree(pid);
          managedServerPid = null;
          return {
            ok: true,
            message: `已停止本地棋社服务进程 (PID ${pid})`,
            data: { stopped: true, pid },
          };
        } catch (err) {
          managedServerPid = null;
          return {
            ok: false,
            error: `停止进程失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      },
    },

    showMcpSnippet: {
      label: '生成 Antigravity MCP 配置片段',
      description: '自动使用 cloudUrl（或本地 chessClubUrl）输出 mcp_config.json 配置片段',
      run: async ({ config, extensionDir }) => {
        const snippet = buildMcpConfigSnippet(config, extensionDir);
        return {
          ok: true,
          message: `已生成 hakimi-chess-club MCP 配置片段 (${snippet.baseUrl})`,
          data: snippet,
        };
      },
    },

    renderPanel: {
      label: '渲染内嵌沙箱面板 HTML',
      description: '返回运行于隔离沙箱 iframe 中的双模网页棋社控制台页面',
      hidden: true,
      run: async () => ({
        ok: true,
        html: buildSandboxPanelHtml(),
      }),
    },
  },
};

export default extension;
