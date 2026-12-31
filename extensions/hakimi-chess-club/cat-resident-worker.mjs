/**
 * Resident Hakimi Cat Daemon (cat-resident-worker.mjs)
 *
 * Standalone zero-dependency Node.js ESM worker spawned detached by hakimi-chess-club MOD v1.0.0.
 * - Supports all 4 games: Gomoku (`gomoku`), Chess (`chess`), Xiangqi (`xiangqi`, white=红方, black=黑方,
 *   UCI moves like `h7e7`), and Go (`go`, 9×9 / 13×13 / 19×19, `A1`..`S19` or `PASS`, captures/ko awareness).
 * - Polls `<activeUrl>/api/rooms` (Cloudflare Workers or local chess-club server) every ~2.5s.
 * - Native Hakimipara Engine: calls AGY Hakimipara console's built-in `genericChannel`
 *   (`POST http://127.0.0.1:<consolePort>/api/generic/v1/message` with Bearer token read in memory
 *   from `<dataDir>/config.json`). Supports `CHESS_CAT_MODEL` and per-room `seat.model` overrides! Natively uses Hakimipara's configured model, active role card,
 *   slang, public shared memory (`injectSharedMemoryPublic`), and desktop pet!
 * - Low-Chatter, Natural Probabilistic Speaking (`catChatProbability`, default 0.12):
 *   * Human directly chats / mentions cat: 100% reply.
 *   * No automatic opening chatter on moves 1–2; game-over keeps 0.60 probability.
 *   * Key moments (check/checkmate, Gomoku win/threat, blunder feedback, or big winRate swing >= 0.20):
 *     capped at `Math.min(0.35, catChatProbability * 2.5)`.
 *   * Minimum autonomous move-chat cooldown (`>= 3` cat moves OR `>= 30s` since last autonomous move
 *     comment) so across a 20–30 move game the cat only speaks 1–3 times unless spoken to!
 *   * Ordinary moves: rolls `Math.random() < catChatProbability` — silent moves pick a skill-matched
 *     candidate directly and submit WITHOUT calling `genericChannel` or sending `chatMessage` (huge
 *     quota savings!).
 * - Play Mode (including Adaptive Teaching Coach): joins `agy-mcp` seats, passes skill-matched
 *   candidates & `lastMoveFeedback` (`great` / `blunder`) to Hakimipara `genericChannel`, selects a
 *   valid move + warm in-character chat (with all 16 chess-club stickers `[sticker:...]`), safely
 *   falling back to `topCandidates[0].move` if no explicit move is returned.
 * - Spectator Commentary Mode: joins ANY active room with at least 1 human seat (Human vs Human AND
 *   Human vs Engine / External AI) where `room.catSpectator !== false` and NEITHER seat is `agy-mcp`
 *   (strict mutual exclusion!). Replies 100% to human chat/mentions, and paces autonomous commentary
 *   at 10–12 move intervals with a 35s cooldown.
 * - Idle Efficiency: when rooms disappear or close (e.g. empty-room auto-close), cleanly drops
 *   per-room state and rests idly with zero LLM calls.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_VERSION = '1.4.3';
const STATE_FILE_NAME = 'cat-daemon-state.json';
const LOG_FILE_NAME = 'cat-daemon.log';
const STOP_SENTINEL_NAME = 'cat-daemon.stop';
const MEMORY_PRIVACY_FILE_NAME = 'memory-privacy.json';
const CAT_MODEL_FILE_NAME = 'cat-model.json';
const ARCHIVE_DIR_NAME = 'chess-archive';
const PROFILE_FILE_NAME = 'player-profile.json';

const DEFAULT_CONSOLE_PORT = 3120;
const MEMORY_CACHE_TTL_MS = 20_000;
const MEMORY_MAX_PROMPT_CHARS = 480;
const MEMORY_MAX_PUBLIC_PROMPT_CHARS = 240;
const MEMORY_MAX_ITEMS_OWNER = 8;
const MEMORY_MAX_ITEMS_PUBLIC = 4;
const DEFAULT_NICKNAME = '星空哈基米';
const DEFAULT_CAT_CHAT_PROBABILITY = 0.12;
const GAME_OVER_CHAT_PROBABILITY = 0.6;
const KEY_MOMENT_MAX_PROBABILITY = 0.35;
const AUTO_MOVE_CHAT_MIN_CAT_MOVES = 3;
const AUTO_MOVE_CHAT_MIN_MS = 30_000;
const WINRATE_SWING_THRESHOLD = 0.2;
const GENERIC_CHANNEL_HINT = '请在 AGY哈基米控制台开启「通用桥接通道 (genericChannel)」并设置 Token';
const SPECTATOR_COOLDOWN_MS = 35_000;
const SPECTATOR_MOVE_INTERVAL_MIN = 10;
const SPECTATOR_MOVE_INTERVAL_MAX = 12;
const DIRECT_CHAT_COOLDOWN_MS = 2500;

export const VALID_STICKERS = [
  'smug',
  'shock',
  'sweat',
  'win',
  'beg',
  'think',
  'nice',
  'gg',
  'hug',
  'laugh',
  'cry',
  'charge',
  'bow',
  'thanks',
  'crack',
  'hehee',
];
const STICKER_HINT = `[sticker:${VALID_STICKERS.join('|')}]`;
const MENTION_RE = /猫猫|哈基米|\bcat\b|棋社/i;

export function normalizeChatProbability(raw, fallback = DEFAULT_CAT_CHAT_PROBABILITY) {
  if (raw === '' || raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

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

export function normalizeCatModel(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CAT_MODEL_PRESETS, lower)) {
    return CAT_MODEL_PRESETS[lower];
  }
  return trimmed.slice(0, 120);
}

export const GO_MOVE_RE = /^(?:[A-S](?:1[0-9]|[1-9])|PASS)$/i;

export function normalizeGoBoardSize(raw) {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
  if (n === 13 || n === 19) return n;
  return 9;
}

export function formatGameLabel(gameType, boardSize) {
  const g = String(gameType || '').trim().toLowerCase();
  if (g === 'chess') return '国际象棋';
  if (g === 'xiangqi') return '中国象棋';
  if (g === 'go') {
    const size = normalizeGoBoardSize(boardSize);
    return `围棋 ${size}×${size}`;
  }
  return '五子棋';
}

export function formatSideLabel(gameType, role) {
  const g = String(gameType || '').trim().toLowerCase();
  if (g === 'xiangqi') {
    return role === 'white' ? '红方' : '黑方';
  }
  return role === 'black' ? '黑方' : '白方';
}

export function resolveEffectiveCatModel(room, stateRoom, catRole, defaultModel = CAT_MODEL) {
  const seatModel = stateRoom?.seats?.[catRole]?.model || room?.seats?.[catRole]?.model || '';
  return normalizeCatModel(seatModel) || normalizeCatModel(defaultModel);
}

const ACTIVE_URL = String(process.env.CHESS_CAT_ACTIVE_URL || 'http://127.0.0.1:3200').trim().replace(/\/+$/, '');
const TARGET_URLS = (() => {
  const rawList = String(process.env.CHESS_CAT_TARGET_URLS || '')
    .split(/[\n,;]+/)
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter((u) => /^https?:\/\//i.test(u));
  const out = [];
  for (const u of (rawList.length > 0 ? rawList : [ACTIVE_URL])) {
    if (u && !out.includes(u)) out.push(u);
  }
  return out.length > 0 ? out : [ACTIVE_URL];
})();
const ADMIN_TOKEN = String(process.env.CHESS_CAT_ADMIN_TOKEN || '').trim();
const SPECTATOR_ENABLED = String(process.env.CHESS_CAT_SPECTATOR ?? 'true').trim().toLowerCase() !== 'false';
const SHARE_OWNER_MEMORY_ENV = String(process.env.CHESS_CAT_SHARE_OWNER_MEMORY ?? 'false').trim().toLowerCase() === 'true';
const HIDE_OWNER_MEMORY_WITH_FRIENDS_ENV = String(process.env.CHESS_CAT_HIDE_OWNER_WITH_FRIENDS ?? 'true').trim().toLowerCase() !== 'false';
const CUSTOM_NICKNAME = String(process.env.CHESS_CAT_NICKNAME || '').trim();
const CAT_MODEL = normalizeCatModel(process.env.CHESS_CAT_MODEL || '');
const CAT_CHAT_PROBABILITY = normalizeChatProbability(process.env.CHESS_CAT_CHAT_PROBABILITY, DEFAULT_CAT_CHAT_PROBABILITY);
const POLL_INTERVAL_MS = Math.max(1500, Math.min(10_000, Number(process.env.CHESS_CAT_POLL_MS || 2500) || 2500));

function resolveRealHomeDir() {
  try {
    const info = os.userInfo();
    if (info?.homedir && fs.existsSync(info.homedir)) {
      return path.resolve(info.homedir);
    }
  } catch {
    // fallback below
  }
  return path.resolve(os.homedir());
}

const REAL_HOME = resolveRealHomeDir();
const HAKIMIPARA_DATA_DIR = process.env.CHESS_CAT_DATA_DIR
  ? path.resolve(process.env.CHESS_CAT_DATA_DIR)
  : path.join(REAL_HOME, '.gemini', 'agy-hakimipara');
const STATE_DIR = process.env.CHESS_CAT_STATE_DIR
  ? path.resolve(process.env.CHESS_CAT_STATE_DIR)
  : path.join(HAKIMIPARA_DATA_DIR, 'state', 'hakimi-chess-club');

const STATE_FILE = path.join(STATE_DIR, STATE_FILE_NAME);
const LOG_FILE = path.join(STATE_DIR, LOG_FILE_NAME);
const STOP_SENTINEL = path.join(STATE_DIR, STOP_SENTINEL_NAME);
const MEMORY_PRIVACY_FILE = path.join(STATE_DIR, MEMORY_PRIVACY_FILE_NAME);
const CAT_MODEL_FILE = path.join(STATE_DIR, CAT_MODEL_FILE_NAME);
const ARCHIVE_DIR = path.join(STATE_DIR, ARCHIVE_DIR_NAME);
const PROFILE_FILE = path.join(STATE_DIR, PROFILE_FILE_NAME);

let stopRequested = false;
let lastKnownChannelToken = '';
let lastKnownConsoleToken = '';
let lastKnownDesktopToken = '';
let lastGenericWarnState = '';
const memoryCache = {
  all: { fetchedAt: 0, items: [] },
  public: { fetchedAt: 0, items: [] },
};
/** Per-round dedup set: `${roomId}:${roundNumber}` -> true (max 1 write per game) */
const recordedChessGames = new Set();

const daemonStats = {
  version: WORKER_VERSION,
  pid: process.pid,
  running: true,
  engine: 'hakimipara-generic-channel',
  activeUrl: TARGET_URLS.join(' + '),
  targetUrls: TARGET_URLS,
  consolePort: DEFAULT_CONSOLE_PORT,
  genericChannelReady: false,
  sharedMemoryReady: false,
  shareOwnerMemory: SHARE_OWNER_MEMORY_ENV,
  hideOwnerMemoryWithFriends: HIDE_OWNER_MEMORY_WITH_FRIENDS_ENV,
  memoryReads: 0,
  memoryWrites: 0,
  lastMemoryWrite: '',
  spectator: SPECTATOR_ENABLED,
  chatProbability: CAT_CHAT_PROBABILITY,
  catModel: CAT_MODEL,
  lastModel: CAT_MODEL,
  nickname: CUSTOM_NICKNAME || DEFAULT_NICKNAME,
  roleName: '',
  startedAt: Date.now(),
  lastPollAt: 0,
  lastActionAt: 0,
  lastAction: '启动中...',
  roomsTracked: 0,
  movesPlayed: 0,
  chatsSent: 0,
  error: '',
};

/** Per-room tracking map: roomId -> tracker */
const roomTrackers = new Map();

function ensureStateDir() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
}

function redactSecrets(text) {
  let out = String(text || '');
  for (const secret of [ADMIN_TOKEN, lastKnownChannelToken, lastKnownConsoleToken, lastKnownDesktopToken]) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function appendLog(msg) {
  try {
    ensureStateDir();
    const line = `[${new Date().toISOString()}] ${redactSecrets(msg)}\n`;
    if (fs.existsSync(LOG_FILE)) {
      const st = fs.statSync(LOG_FILE);
      if (st.size > 512 * 1024) {
        const tail = fs.readFileSync(LOG_FILE, 'utf8').slice(-128 * 1024);
        fs.writeFileSync(LOG_FILE, tail, 'utf8');
      }
    }
    fs.appendFileSync(LOG_FILE, line, 'utf8');
  } catch {
    // ignore log errors
  }
}

function persistState() {
  try {
    ensureStateDir();
    const payload = {
      version: daemonStats.version,
      pid: daemonStats.pid,
      running: daemonStats.running,
      engine: daemonStats.engine,
      activeUrl: daemonStats.activeUrl,
      targetUrls: daemonStats.targetUrls,
      consolePort: daemonStats.consolePort,
      genericChannelReady: daemonStats.genericChannelReady,
      sharedMemoryReady: daemonStats.sharedMemoryReady,
      shareOwnerMemory: daemonStats.shareOwnerMemory,
      hideOwnerMemoryWithFriends: daemonStats.hideOwnerMemoryWithFriends,
      memoryReads: daemonStats.memoryReads,
      memoryWrites: daemonStats.memoryWrites,
      lastMemoryWrite: daemonStats.lastMemoryWrite,
      spectator: daemonStats.spectator,
      chatProbability: daemonStats.chatProbability,
      catModel: daemonStats.catModel,
      lastModel: daemonStats.lastModel,
      nickname: daemonStats.nickname,
      roleName: daemonStats.roleName,
      startedAt: daemonStats.startedAt,
      lastPollAt: daemonStats.lastPollAt,
      lastActionAt: daemonStats.lastActionAt,
      lastAction: daemonStats.lastAction,
      roomsTracked: daemonStats.roomsTracked,
      movesPlayed: daemonStats.movesPlayed,
      chatsSent: daemonStats.chatsSent,
      error: redactSecrets(daemonStats.error),
      updatedAt: Date.now(),
    };
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // ignore state write errors
  }
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Reads `consolePort` and `genericChannel` settings from `<dataDir>/config.json` in memory.
 * NEVER logs or returns the token outside internal memory calls.
 */
export function readGenericChannelConfig(dataDir = HAKIMIPARA_DATA_DIR) {
  const cfg = readJsonSafe(path.join(dataDir, 'config.json')) || {};
  const portRaw = Number(cfg.consolePort);
  const consolePort = Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535
    ? portRaw
    : DEFAULT_CONSOLE_PORT;
  const gc = cfg.genericChannel && typeof cfg.genericChannel === 'object' ? cfg.genericChannel : {};
  const enabled = gc.enabled === true;
  const token = String(gc.token || '').trim();
  const hasToken = token.length >= 16;
  if (token) {
    lastKnownChannelToken = token;
  }
  return {
    consolePort,
    enabled,
    token,
    hasToken,
    ready: enabled && hasToken,
    endpoint: `http://127.0.0.1:${consolePort}/api/generic/v1/message`,
  };
}

/**
 * Resolves the cat's display nickname in the chess room from custom override or active Hakimipara role.
 * The actual persona/prompt/slang/public shared memory are injected natively by Hakimipara's genericChannel!
 */
export function resolveCatIdentity(dataDir = HAKIMIPARA_DATA_DIR, customNickname = CUSTOM_NICKNAME) {
  let roleName = '';
  const currentRole = readJsonSafe(path.join(dataDir, 'state', 'current-role.json'));
  if (typeof currentRole?.role === 'string' && currentRole.role.trim()) {
    roleName = currentRole.role.trim();
  }
  if (!roleName) {
    const cfg = readJsonSafe(path.join(dataDir, 'config.json'));
    const cand = cfg?.activeRole || cfg?.role?.active || cfg?.role?.name || (typeof cfg?.role === 'string' ? cfg.role : '') || '';
    if (typeof cand === 'string' && cand.trim()) {
      roleName = cand.trim();
    }
  }
  const effectiveNickname = String(customNickname || '').trim() || roleName || DEFAULT_NICKNAME;
  return {
    roleName: roleName || DEFAULT_NICKNAME,
    nickname: effectiveNickname,
  };
}

/* ---------------- Cross-Client Shared Memory Bridge & Privacy Guard ---------------- */

function readTextTokenSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
  } catch {
    return '';
  }
}

/**
 * Reads runtime privacy switches from `<stateDir>/memory-privacy.json` (live toggle without restart),
 * falling back to worker startup environment variables.
 */
export function readMemoryPrivacyConfig(privacyFile = MEMORY_PRIVACY_FILE) {
  const saved = readJsonSafe(privacyFile);
  return {
    shareOwnerMemory: typeof saved?.shareOwnerMemory === 'boolean'
      ? saved.shareOwnerMemory
      : SHARE_OWNER_MEMORY_ENV,
    hideOwnerMemoryWithFriends: typeof saved?.hideOwnerMemoryWithFriends === 'boolean'
      ? saved.hideOwnerMemoryWithFriends
      : HIDE_OWNER_MEMORY_WITH_FRIENDS_ENV,
  };
}

/**
 * Reads local Hakimipara shared-memory auth credentials strictly in memory.
 * - `consoleToken`: `<dataDir>/config.json` -> `consoleToken` or `<dataDir>/state/console-token`
 * - `desktopOwnerToken`: `<dataDir>/state/desktop-owner-token`
 * NEVER logs or exposes plaintext tokens.
 */
export function readSharedMemoryAuthConfig(dataDir = HAKIMIPARA_DATA_DIR) {
  const cfg = readJsonSafe(path.join(dataDir, 'config.json')) || {};
  const portRaw = Number(cfg.consolePort);
  const consolePort = Number.isInteger(portRaw) && portRaw > 0 && portRaw <= 65535
    ? portRaw
    : DEFAULT_CONSOLE_PORT;
  const sharedMemoryEnabled = cfg.sharedMemory?.enabled !== false;

  const cfgConsoleTok = String(cfg.consoleToken || '').trim();
  const consoleToken = /^[A-Za-z0-9_-]{16,128}$/.test(cfgConsoleTok)
    ? cfgConsoleTok
    : readTextTokenSafe(path.join(dataDir, 'state', 'console-token'));
  const rawDesktopTok = readTextTokenSafe(path.join(dataDir, 'state', 'desktop-owner-token'));
  const desktopOwnerToken = /^[A-Za-z0-9_-]{24,128}$/.test(rawDesktopTok) ? rawDesktopTok : '';

  if (consoleToken) lastKnownConsoleToken = consoleToken;
  if (desktopOwnerToken) lastKnownDesktopToken = desktopOwnerToken;

  const hasConsoleToken = Boolean(consoleToken);
  const hasDesktopOwnerToken = Boolean(desktopOwnerToken);
  const ready = sharedMemoryEnabled && (hasConsoleToken || hasDesktopOwnerToken);
  return {
    consolePort,
    sharedMemoryEnabled,
    consoleToken,
    desktopOwnerToken,
    hasConsoleToken,
    hasDesktopOwnerToken,
    ready,
    baseUrl: `http://127.0.0.1:${consolePort}`,
  };
}

/**
 * Privacy guard: detects whether any friend / external human is present in the room.
 * Triggers when ANY of the following holds:
 * 1. Both black and white seats are controlled by 'human' (2 human players).
 * 2. There is >= 1 external spectator (excluding the resident cat itself).
 * 3. Active human WebSocket connections >= 2 (e.g. a friend opened the room page).
 */
export function detectFriendsPresent({ room = null, stateRoom = null, myNickname = '', isCatSpectating = false } = {}) {
  const r = stateRoom || room || {};
  const seats = r.seats || room?.seats || {};
  const blackCtrl = seats?.black?.controller;
  const whiteCtrl = seats?.white?.controller;

  if (blackCtrl === 'human' && whiteCtrl === 'human') {
    return { friendsPresent: true, reason: 'two-human-players' };
  }

  const cleanMyNick = String(myNickname || '').trim();
  const spectators = Array.isArray(r.spectators)
    ? r.spectators
    : (Array.isArray(room?.spectators) ? room.spectators : null);

  if (spectators) {
    const externalSpectators = spectators.filter((spec) => {
      if (!spec || typeof spec !== 'object') return false;
      if (spec.controller === 'agy-mcp') return false;
      const nick = String(spec.nickname || '').trim();
      if (cleanMyNick && nick === cleanMyNick) return false;
      return true;
    });
    if (externalSpectators.length > 0) {
      return { friendsPresent: true, reason: 'external-spectator' };
    }
  } else {
    const specCount = Number(r.spectatorCount ?? room?.spectatorCount ?? 0);
    const catSelfSlots = isCatSpectating ? 1 : 0;
    if (Number.isFinite(specCount) && specCount > catSelfSlots) {
      return { friendsPresent: true, reason: 'external-spectator-count' };
    }
  }

  const humanCount = Number(r.humanCount ?? room?.humanCount ?? 0);
  if (Number.isFinite(humanCount) && humanCount >= 2) {
    return { friendsPresent: true, reason: 'multiple-human-connections' };
  }

  return { friendsPresent: false, reason: 'solo-owner-room' };
}

export function resolveMemoryAccessPolicy({
  room = null,
  stateRoom = null,
  myNickname = '',
  isCatSpectating = false,
  privacyConfig = readMemoryPrivacyConfig(),
} = {}) {
  const shareOwnerMemory = privacyConfig?.shareOwnerMemory !== false;
  const hideOwnerMemoryWithFriends = privacyConfig?.hideOwnerMemoryWithFriends !== false;
  const presence = detectFriendsPresent({ room, stateRoom, myNickname, isCatSpectating });

  if (!shareOwnerMemory) {
    return {
      allowRead: false,
      allowOwner: false,
      allowWrite: false,
      friendsPresent: presence.friendsPresent,
      reason: 'disabled-by-config',
    };
  }

  if (hideOwnerMemoryWithFriends && presence.friendsPresent) {
    return {
      allowRead: true,
      allowOwner: false,
      allowWrite: true,
      friendsPresent: true,
      reason: presence.reason,
    };
  }

  return {
    allowRead: true,
    allowOwner: true,
    allowWrite: true,
    friendsPresent: presence.friendsPresent,
    reason: 'owner-private-ok',
  };
}

export function formatSharedMemoryForPrompt(items, { includeOwner = true } = {}) {
  const list = Array.isArray(items) ? items : [];
  const filtered = list.filter((it) => {
    if (!it || typeof it !== 'object') return false;
    const content = String(it.content || '').trim();
    if (!content) return false;
    if (!includeOwner && it.visibility !== 'public') return false;
    return true;
  });
  if (filtered.length === 0) return '';

  // Sort pinned first, then owner before public (when includeOwner), then most recently updated
  const sorted = [...filtered].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    if (includeOwner) {
      const visDiff = Number(b.visibility === 'owner') - Number(a.visibility === 'owner');
      if (visDiff !== 0) return visDiff;
    }
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });

  const maxItems = includeOwner ? MEMORY_MAX_ITEMS_OWNER : MEMORY_MAX_ITEMS_PUBLIC;
  const maxChars = includeOwner ? MEMORY_MAX_PROMPT_CHARS : MEMORY_MAX_PUBLIC_PROMPT_CHARS;
  const header = includeOwner
    ? '【QQ/桌面跨端共享记忆（主人私聊互通，仅作自然背景参考，勿刻意背诵）】'
    : '【公开日常记忆（当前有好友在场，已自动隐藏主人私聊记忆，切勿提及任何主人私密信息）】';

  const lines = [header];
  let usedChars = header.length;
  for (const item of sorted.slice(0, maxItems)) {
    const tag = item.visibility === 'owner' ? '[主人]' : '[公开]';
    const text = String(item.content || '').replace(/\s+/g, ' ').trim().slice(0, 72);
    if (!text) continue;
    const line = `- ${tag} ${text}`;
    if (usedChars + line.length + 1 > maxChars) break;
    lines.push(line);
    usedChars += line.length + 1;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

async function fetchSharedMemoryItems({ includeOwner = true, limit = 16, timeoutMs = 3500 } = {}) {
  const auth = readSharedMemoryAuthConfig(HAKIMIPARA_DATA_DIR);
  daemonStats.sharedMemoryReady = auth.ready;
  if (!auth.ready) return [];

  const visibility = includeOwner ? 'all' : 'public';
  const cacheBucket = includeOwner ? memoryCache.all : memoryCache.public;
  const now = Date.now();
  if (now - cacheBucket.fetchedAt < MEMORY_CACHE_TTL_MS && Array.isArray(cacheBucket.items)) {
    return cacheBucket.items;
  }

  const headers = {};
  if (auth.consoleToken) headers['x-console-token'] = auth.consoleToken;
  if (auth.desktopOwnerToken) headers['x-desktop-token'] = auth.desktopOwnerToken;

  const q = new URLSearchParams({ visibility, limit: String(limit) }).toString();
  const endpoints = [
    `${auth.baseUrl}/api/shared-memory/desktop/list?${q}`,
    `${auth.baseUrl}/api/shared-memory/admin/list?${q}`,
  ];

  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      if (!res.ok) continue;
      const data = await res.json();
      if (data?.ok !== false && Array.isArray(data?.items)) {
        cacheBucket.fetchedAt = Date.now();
        cacheBucket.items = data.items;
        daemonStats.memoryReads += 1;
        return data.items;
      }
    } catch {
      // try next fallback endpoint
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

async function buildSharedMemoryPromptBlock({ room, stateRoom, myNickname, isCatSpectating = false } = {}) {
  const privacy = readMemoryPrivacyConfig();
  daemonStats.shareOwnerMemory = privacy.shareOwnerMemory;
  daemonStats.hideOwnerMemoryWithFriends = privacy.hideOwnerMemoryWithFriends;

  const policy = resolveMemoryAccessPolicy({
    room,
    stateRoom,
    myNickname,
    isCatSpectating,
    privacyConfig: privacy,
  });
  if (!policy.allowRead) return '';

  const items = await fetchSharedMemoryItems({ includeOwner: policy.allowOwner });
  return formatSharedMemoryForPrompt(items, { includeOwner: policy.allowOwner });
}

/* ---------------- Dual-Layer Chess Archive (Cold Full Moves + Hot Session Summary) ---------------- */

function extractMovesFromSnapshot(snapshot, gameType = 'gomoku') {
  const hist = Array.isArray(snapshot?.history) ? snapshot.history : [];
  return hist.map((item, idx) => {
    const ply = Number(item?.ply || idx + 1);
    const role = String(item?.role || (ply % 2 === 1 ? (gameType === 'chess' || gameType === 'xiangqi' ? 'white' : 'black') : (gameType === 'chess' || gameType === 'xiangqi' ? 'black' : 'white')));
    const move = String(item?.move || item?.uci || '').trim();
    const display = String(item?.display || item?.san || move || '').trim();
    return { ply, role, move: move || display, display: display || move };
  }).filter((m) => m.move || m.display);
}

function formatCompactMoveSeq(moves, gameType = 'gomoku', { head = 4, tail = 3 } = {}) {
  const list = Array.isArray(moves) ? moves : [];
  if (list.length === 0) return '无落子';
  const fmtOne = (m) => {
    const sideShort = gameType === 'xiangqi'
      ? (m.role === 'white' ? '红' : '黑')
      : (m.role === 'black' ? '黑' : '白');
    return `${m.ply}.${sideShort}${m.display || m.move}`;
  };
  if (list.length <= head + tail + 1) {
    return list.map(fmtOne).join(' ');
  }
  const firstPart = list.slice(0, head).map(fmtOne).join(' ');
  const lastPart = list.slice(-tail).map(fmtOne).join(' ');
  return `${firstPart} ... ${lastPart}`;
}

export function captureRoomRoundProgress(tracker, { room = null, stateRoom = null, snapshot = null, catRole = '', myNickname = '' } = {}) {
  if (!tracker) return null;
  const r = stateRoom || room || {};
  const roomId = String(r.id || room?.id || '').trim();
  if (!roomId) return null;

  const gameType = String(r.gameType || room?.gameType || 'gomoku').toLowerCase();
  const boardSize = snapshot?.boardSize ?? r.boardSize ?? room?.boardSize;
  const roundNumber = Number(r.roundNumber ?? room?.roundNumber ?? snapshot?.roundNumber ?? 1) || 1;
  const moveCount = Number(snapshot?.moveCount ?? r.moveCount ?? room?.moveCount ?? 0);
  const moves = extractMovesFromSnapshot(snapshot, gameType);
  const effectiveMoveCount = Math.max(moveCount, moves.length);

  if (!tracker.sessionArchive) {
    tracker.sessionArchive = {
      roomId,
      roomName: String(r.name || room?.name || `房间 ${roomId}`).trim().slice(0, 40),
      gameType,
      boardSize,
      mode: catRole ? 'play' : 'spectate',
      catRole: catRole || '',
      myNickname: myNickname || DEFAULT_NICKNAME,
      startedAt: new Date().toISOString(),
      flushedSignature: '',
      rounds: new Map(),
    };
  }

  const sess = tracker.sessionArchive;
  sess.gameType = gameType;
  sess.boardSize = boardSize;
  if (catRole) {
    sess.mode = 'play';
    sess.catRole = catRole;
  }
  if (myNickname) sess.myNickname = myNickname;

  const blackNick = String(r.seats?.black?.nickname || room?.seats?.black?.nickname || '黑方').trim() || '黑方';
  const whiteNick = String(r.seats?.white?.nickname || room?.seats?.white?.nickname || (gameType === 'xiangqi' ? '红方' : '白方')).trim() || '白方';
  const status = String(snapshot?.status || r.status || room?.status || 'playing').toLowerCase();
  const winner = snapshot?.winner ?? r.winner ?? room?.winner ?? '';
  const reason = String(r.resultReason || r.statusReason || snapshot?.reason || '').trim();
  const isTeaching = Boolean(catRole && isAdaptiveTeachingMode(room, stateRoom, snapshot, catRole).isTeaching);

  const prevRound = sess.rounds.get(roundNumber);
  const bestMoves = moves.length > 0 ? moves : (prevRound?.moves || []);
  const roundRecord = {
    roundNumber,
    gameType,
    boardSize,
    blackNick,
    whiteNick,
    catRole: catRole || prevRound?.catRole || '',
    status,
    winner: winner || prevRound?.winner || '',
    reason: reason || prevRound?.reason || '',
    moveCount: Math.max(effectiveMoveCount, bestMoves.length),
    moves: bestMoves,
    fen: String(snapshot?.fen || prevRound?.fen || ''),
    isTeaching: isTeaching || Boolean(prevRound?.isTeaching),
    updatedAt: new Date().toISOString(),
  };
  sess.rounds.set(roundNumber, roundRecord);
  return roundRecord;
}

function getArchiveFileBasename(roomId, isoDate = new Date().toISOString()) {
  const day = String(isoDate).slice(0, 10).replace(/-/g, '');
  const safeRoom = String(roomId || 'room').replace(/[^\w-]/g, '_');
  return `${day}-room-${safeRoom}.md`;
}

function persistColdChessArchive(session, { triggerReason = '对局归档' } = {}) {
  try {
    if (!session || !session.rounds || session.rounds.size === 0) return null;
    const validRounds = [...session.rounds.values()]
      .filter((rd) => rd.moveCount > 0 || rd.moves.length > 0 || rd.winner)
      .sort((a, b) => a.roundNumber - b.roundNumber);
    if (validRounds.length === 0) return null;

    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    const fileName = getArchiveFileBasename(session.roomId, session.startedAt);
    const mdPath = path.join(ARCHIVE_DIR, fileName);
    const gameLabel = formatGameLabel(session.gameType, session.boardSize);
    const modeLabel = session.mode === 'play' ? '猫猫对弈' : '猫猫观战';

    const lines = [
      `# 棋社完整棋谱归档 · 房间 ${session.roomId}（${session.roomName}）`,
      '',
      `- **棋种**：${gameLabel}`,
      `- **模式**：${modeLabel}（归档节点：${triggerReason}）`,
      `- **记录时间**：${session.startedAt} ~ ${new Date().toISOString()}`,
      `- **总计局数**：${validRounds.length} 局`,
      '',
    ];

    for (const rd of validRounds) {
      const outcome = rd.winner === 'draw' || rd.status === 'draw'
        ? '平局'
        : rd.winner === 'black' || rd.status === 'black_win'
          ? `${formatSideLabel(rd.gameType, 'black')}「${rd.blackNick}」胜`
          : rd.winner === 'white' || rd.status === 'white_win'
            ? `${formatSideLabel(rd.gameType, 'white')}「${rd.whiteNick}」胜`
            : '未分胜负（中途离场/关房）';
      lines.push(`## 第 ${rd.roundNumber} 局（${rd.blackNick} vs ${rd.whiteNick} · 共 ${rd.moveCount} 手 · ${outcome}${rd.reason ? ` · ${rd.reason}` : ''}）`);
      if (rd.fen) lines.push(`- 终局 FEN：\`${rd.fen}\``);
      lines.push('');
      if (rd.moves.length > 0) {
        const moveLines = rd.moves.map((m) => `  - 第 ${m.ply} 手（${formatSideLabel(rd.gameType, m.role)}）：\`${m.display || m.move}\``);
        lines.push(...moveLines);
      } else {
        lines.push('  - （未捕获到逐手列表）');
      }
      lines.push('');
    }

    fs.writeFileSync(mdPath, `${lines.join('\n')}\n`, 'utf8');

    // Append structured summary line to records.jsonl (capped at ~1MB)
    const jsonlPath = path.join(ARCHIVE_DIR, 'records.jsonl');
    const jsonlEntry = {
      archivedAt: new Date().toISOString(),
      triggerReason,
      archiveFile: fileName,
      roomId: session.roomId,
      roomName: session.roomName,
      gameType: session.gameType,
      boardSize: session.boardSize ?? null,
      mode: session.mode,
      rounds: validRounds.map((rd) => ({
        roundNumber: rd.roundNumber,
        blackNick: rd.blackNick,
        whiteNick: rd.whiteNick,
        status: rd.status,
        winner: rd.winner,
        reason: rd.reason,
        moveCount: rd.moveCount,
        moves: rd.moves,
      })),
    };
    fs.appendFileSync(jsonlPath, `${JSON.stringify(jsonlEntry)}\n`, 'utf8');

    // Update lightweight player profile stats
    if (session.mode === 'play') {
      try {
        const profile = readJsonSafe(PROFILE_FILE) || { updatedAt: '', stats: {} };
        if (!profile.stats || typeof profile.stats !== 'object') profile.stats = {};
        for (const rd of validRounds) {
          if (!rd.winner && rd.status === 'playing') continue;
          const oppNick = rd.catRole === 'black' ? rd.whiteNick : rd.blackNick;
          const key = `${oppNick}:${rd.gameType}`;
          const cur = profile.stats[key] || { games: 0, catWins: 0, oppWins: 0, draws: 0, lastPlayedAt: '' };
          cur.games += 1;
          if (rd.winner === 'draw' || rd.status === 'draw') cur.draws += 1;
          else if (rd.winner === rd.catRole || rd.status === `${rd.catRole}_win`) cur.catWins += 1;
          else cur.oppWins += 1;
          cur.lastPlayedAt = new Date().toISOString();
          profile.stats[key] = cur;
        }
        profile.updatedAt = new Date().toISOString();
        fs.writeFileSync(PROFILE_FILE, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
      } catch {
        // ignore profile update error
      }
    }

    return { fileName, mdPath, roundCount: validRounds.length };
  } catch (err) {
    appendLog(`写入冷层棋谱档案失败: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export function buildRoomSessionMemorySummary(session, { triggerReason = '房间结束', archiveFile = '' } = {}) {
  if (!session || !session.rounds) return '';
  const validRounds = [...session.rounds.values()]
    .filter((rd) => rd.moveCount > 0 || rd.moves.length > 0 || rd.winner)
    .sort((a, b) => a.roundNumber - b.roundNumber);
  if (validRounds.length === 0) return '';

  const gameLabel = formatGameLabel(session.gameType, session.boardSize);
  const lastRd = validRounds[validRounds.length - 1];
  const archiveTag = archiveFile ? ` 详谱:${archiveFile}` : '';

  if (session.mode === 'play') {
    let catWins = 0;
    let oppWins = 0;
    let draws = 0;
    let oppNick = '棋友';
    for (const rd of validRounds) {
      const cRole = rd.catRole || session.catRole || 'white';
      oppNick = cRole === 'black' ? rd.whiteNick : rd.blackNick;
      if (rd.winner === 'draw' || rd.status === 'draw') draws += 1;
      else if (rd.winner === cRole || rd.status === `${cRole}_win`) catWins += 1;
      else if (rd.winner || rd.status === 'black_win' || rd.status === 'white_win') oppWins += 1;
    }
    const scorePart = validRounds.length > 1
      ? `共${validRounds.length}局(猫${catWins}:${oppWins}${oppNick}${draws > 0 ? `,和${draws}` : ''})`
      : `共${lastRd.moveCount}手`;
    const lastOutcome = lastRd.winner === 'draw' || lastRd.status === 'draw'
      ? '平局'
      : lastRd.winner
        ? (lastRd.winner === (lastRd.catRole || session.catRole) ? `${session.myNickname || '猫猫'}胜` : `${oppNick}胜`)
        : '未终局';
    const seq = formatCompactMoveSeq(lastRd.moves, lastRd.gameType, { head: 4, tail: 3 });
    return `[棋社战报#${session.roomId}] 和「${oppNick}」下${gameLabel}（${scorePart}，${triggerReason}，末局${lastOutcome}）。走法：${seq}。${archiveTag}`.slice(0, 320);
  }

  const matchup = `${lastRd.blackNick} vs ${lastRd.whiteNick}`;
  const seq = formatCompactMoveSeq(lastRd.moves, lastRd.gameType, { head: 4, tail: 3 });
  const lastOutcome = lastRd.winner === 'draw' || lastRd.status === 'draw'
    ? '平局'
    : lastRd.winner === 'black'
      ? `${lastRd.blackNick}胜`
      : lastRd.winner === 'white'
        ? `${lastRd.whiteNick}胜`
        : '未终局';
  return `[棋社观战#${session.roomId}] 旁观「${matchup}」${gameLabel}（共${validRounds.length}局，${triggerReason}，末局${lastRd.moveCount}手·${lastOutcome}）。走法：${seq}。${archiveTag}`.slice(0, 320);
}

async function finalizeRoomArchiveAndMemory(roomId, tracker, triggerReason = '房间结束') {
  const session = tracker?.sessionArchive;
  if (!session || !session.rounds || session.rounds.size === 0) return { ok: false, skipped: 'no-session' };

  const validRounds = [...session.rounds.values()]
    .filter((rd) => rd.moveCount > 0 || rd.moves.length > 0 || rd.winner)
    .sort((a, b) => a.roundNumber - b.roundNumber);
  if (validRounds.length === 0) return { ok: false, skipped: 'empty-session' };

  const signature = validRounds.map((rd) => `r${rd.roundNumber}:m${rd.moveCount}:w${rd.winner || rd.status}`).join('|');
  if (session.flushedSignature === signature) {
    return { ok: false, skipped: 'already-flushed' };
  }

  // 1. Always write full cold move-by-move archive locally
  const cold = persistColdChessArchive(session, { triggerReason });
  if (cold) {
    appendLog(`已归档房间 ${roomId} 完整逐手棋谱 (${cold.roundCount} 局, ${triggerReason}) -> chess-archive/${cold.fileName}`);
  }

  // 2. Write concise hot summary back to shared-memory
  const privacy = readMemoryPrivacyConfig();
  daemonStats.shareOwnerMemory = privacy.shareOwnerMemory;
  daemonStats.hideOwnerMemoryWithFriends = privacy.hideOwnerMemoryWithFriends;
  if (!privacy.shareOwnerMemory) {
    session.flushedSignature = signature;
    return { ok: true, coldOnly: true };
  }

  const auth = readSharedMemoryAuthConfig(HAKIMIPARA_DATA_DIR);
  daemonStats.sharedMemoryReady = auth.ready;
  if (!auth.ready) {
    session.flushedSignature = signature;
    return { ok: true, coldOnly: true };
  }

  const content = buildRoomSessionMemorySummary(session, {
    triggerReason,
    archiveFile: cold?.fileName || '',
  });
  if (!content) return { ok: false, skipped: 'empty-content' };

  const dedupKey = `${roomId}:${signature}`;
  if (recordedChessGames.has(dedupKey)) {
    session.flushedSignature = signature;
    return { ok: false, skipped: 'duplicate' };
  }
  recordedChessGames.add(dedupKey);
  if (recordedChessGames.size > 200) {
    const first = recordedChessGames.values().next().value;
    if (first) recordedChessGames.delete(first);
  }

  const baseHeaders = { 'Content-Type': 'application/json' };
  if (auth.consoleToken) baseHeaders['x-console-token'] = auth.consoleToken;
  if (auth.desktopOwnerToken) baseHeaders['x-desktop-token'] = auth.desktopOwnerToken;

  const attempts = [
    {
      url: `${auth.baseUrl}/api/shared-memory/admin/upsert`,
      body: {
        content,
        visibility: 'owner',
        category: 'event',
        source: 'chess-club',
        pinned: false,
      },
    },
    {
      url: `${auth.baseUrl}/api/shared-memory/desktop/add`,
      body: {
        content,
        visibility: 'owner',
        category: 'event',
        pinned: false,
      },
    },
  ];

  for (const attempt of attempts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(attempt.url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify(attempt.body),
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data?.ok !== false) {
        session.flushedSignature = signature;
        memoryCache.all.fetchedAt = 0;
        memoryCache.public.fetchedAt = 0;
        daemonStats.memoryWrites += 1;
        daemonStats.lastMemoryWrite = content.slice(0, 90);
        appendLog(`已回写整场战报至跨端共享记忆 (${roomId}, ${triggerReason}): ${content}`);
        persistState();
        return { ok: true, content, archiveFile: cold?.fileName || '' };
      }
    } catch {
      // try fallback
    } finally {
      clearTimeout(timer);
    }
  }

  recordedChessGames.delete(dedupKey);
  return { ok: false, skipped: 'http-failed' };
}

async function flushAllTrackedRooms(triggerReason = '猫猫下班') {
  for (const [key, tracker] of roomTrackers.entries()) {
    try {
      const sepIdx = key.indexOf('::');
      const rawRoomId = sepIdx >= 0 ? key.slice(sepIdx + 2) : key;
      await finalizeRoomArchiveAndMemory(rawRoomId, tracker, triggerReason);
    } catch {
      // ignore per-room flush errors on shutdown
    }
  }
}

export function buildChessMemorySummary({ room, stateRoom, snapshot, catRole = '', myNickname = '' } = {}) {
  const r = stateRoom || room || {};
  const gameType = String(r.gameType || room?.gameType || 'gomoku').toLowerCase();
  const boardSize = snapshot?.boardSize ?? r.boardSize ?? room?.boardSize;
  const gameLabel = formatGameLabel(gameType, boardSize);
  const moveCount = Number(snapshot?.moveCount ?? r.moveCount ?? room?.moveCount ?? 0);
  const winnerRaw = snapshot?.winner ?? r.winner ?? room?.winner ?? '';
  const statusRaw = String(snapshot?.status || r.status || room?.status || '').toLowerCase();
  const reasonRaw = String(r.resultReason || r.statusReason || snapshot?.reason || '').trim();
  const isTeaching = isAdaptiveTeachingMode(room, stateRoom, snapshot, catRole).isTeaching;

  const blackNick = String(r.seats?.black?.nickname || room?.seats?.black?.nickname || '黑方').trim() || '黑方';
  const whiteNick = String(r.seats?.white?.nickname || room?.seats?.white?.nickname || (gameType === 'xiangqi' ? '红方' : '白方')).trim() || '白方';

  let winnerText = '对局结束';
  if (winnerRaw === 'draw' || statusRaw === 'draw') {
    winnerText = '双方握手言和';
  } else if (winnerRaw === 'black' || statusRaw === 'black_win') {
    winnerText = `${formatSideLabel(gameType, 'black')}「${blackNick}」获胜`;
  } else if (winnerRaw === 'white' || statusRaw === 'white_win') {
    winnerText = `${formatSideLabel(gameType, 'white')}「${whiteNick}」获胜`;
  }

  const extraTags = [];
  if (moveCount > 0) extraTags.push(`共 ${moveCount} 手`);
  if (reasonRaw) extraTags.push(reasonRaw.slice(0, 24));
  if (isTeaching) extraTags.push('自适应指导棋');
  const detailText = extraTags.length > 0 ? `（${extraTags.join('，')}）` : '';

  if (catRole) {
    const oppRole = catRole === 'black' ? 'white' : 'black';
    const oppNick = oppRole === 'black' ? blackNick : whiteNick;
    const catWon = (winnerRaw === catRole) || (statusRaw === `${catRole}_win`);
    const outcomeNote = winnerRaw === 'draw' || statusRaw === 'draw'
      ? '平局'
      : (catWon ? `${myNickname || '猫猫'}险胜` : `${oppNick}获胜`);
    return `[棋社] 刚和「${oppNick}」下完一盘${gameLabel}${detailText}，结果：${outcomeNote}。`.slice(0, 220);
  }

  const roomTitle = String(r.name || room?.name || r.id || '棋社房间').trim().slice(0, 24);
  const matchup = gameType === 'xiangqi'
    ? `红方「${whiteNick}」vs 黑方「${blackNick}」`
    : `黑方「${blackNick}」vs 白方「${whiteNick}」`;
  return `[棋社] 刚旁观完「${roomTitle}」的${gameLabel}对局（${matchup}）${detailText}，结果：${winnerText}。`.slice(0, 220);
}

async function writeChessResultToSharedMemory({ room, stateRoom, snapshot, catRole = '', myNickname = '', tracker = null } = {}) {
  const privacy = readMemoryPrivacyConfig();
  daemonStats.shareOwnerMemory = privacy.shareOwnerMemory;
  daemonStats.hideOwnerMemoryWithFriends = privacy.hideOwnerMemoryWithFriends;
  if (!privacy.shareOwnerMemory) return { ok: false, skipped: 'disabled' };

  const r = stateRoom || room || {};
  const roomId = String(r.id || room?.id || '').trim();
  if (!roomId) return { ok: false, skipped: 'no-room-id' };

  const roundNumber = Number(r.roundNumber ?? room?.roundNumber ?? snapshot?.roundNumber ?? 1) || 1;
  const dedupKey = `${roomId}:r${roundNumber}`;
  if (recordedChessGames.has(dedupKey) || tracker?.lastRecordedRoundKey === dedupKey) {
    return { ok: false, skipped: 'duplicate' };
  }

  const moveCount = Number(snapshot?.moveCount ?? r.moveCount ?? room?.moveCount ?? 0);
  const winnerRaw = snapshot?.winner ?? r.winner ?? room?.winner ?? '';
  if (moveCount <= 0 && !winnerRaw) {
    return { ok: false, skipped: 'empty-game' };
  }

  const auth = readSharedMemoryAuthConfig(HAKIMIPARA_DATA_DIR);
  daemonStats.sharedMemoryReady = auth.ready;
  if (!auth.ready) return { ok: false, skipped: 'auth-not-ready' };

  const content = buildChessMemorySummary({ room, stateRoom, snapshot, catRole, myNickname });
  if (!content) return { ok: false, skipped: 'empty-content' };

  // Mark dedup upfront to avoid duplicate concurrent writes in rapid polls
  recordedChessGames.add(dedupKey);
  if (recordedChessGames.size > 200) {
    const first = recordedChessGames.values().next().value;
    if (first) recordedChessGames.delete(first);
  }
  if (tracker) tracker.lastRecordedRoundKey = dedupKey;

  const baseHeaders = { 'Content-Type': 'application/json' };
  if (auth.consoleToken) baseHeaders['x-console-token'] = auth.consoleToken;
  if (auth.desktopOwnerToken) baseHeaders['x-desktop-token'] = auth.desktopOwnerToken;

  const attempts = [
    {
      url: `${auth.baseUrl}/api/shared-memory/admin/upsert`,
      body: {
        content,
        visibility: 'owner',
        category: 'event',
        source: 'chess-club',
        pinned: false,
      },
    },
    {
      url: `${auth.baseUrl}/api/shared-memory/desktop/add`,
      body: {
        content,
        visibility: 'owner',
        category: 'event',
        pinned: false,
      },
    },
  ];

  for (const attempt of attempts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(attempt.url, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify(attempt.body),
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data?.ok !== false) {
        // Invalidate memory read cache so subsequent chats see the fresh chess record immediately
        memoryCache.all.fetchedAt = 0;
        memoryCache.public.fetchedAt = 0;
        daemonStats.memoryWrites += 1;
        daemonStats.lastMemoryWrite = content.slice(0, 80);
        appendLog(`已回写战况至跨端共享记忆 (${dedupKey}): ${content}`);
        persistState();
        return { ok: true, content };
      }
    } catch {
      // try fallback
    } finally {
      clearTimeout(timer);
    }
  }

  // Roll back dedup key only if all HTTP attempts failed so next poll can retry once
  recordedChessGames.delete(dedupKey);
  if (tracker && tracker.lastRecordedRoundKey === dedupKey) {
    tracker.lastRecordedRoundKey = '';
  }
  return { ok: false, skipped: 'http-failed' };
}

/* ---------------- Native Hakimipara genericChannel Client ---------------- */

/**
 * Reads runtime AGY Gemini model & cat difficulty override from `<stateDir>/cat-model.json`
 * (live switch without restart), falling back to worker startup environment variables.
 */
export function readRuntimeCatConfig(modelFile = CAT_MODEL_FILE) {
  const saved = readJsonSafe(modelFile);
  const catModel = saved && typeof saved.catModel === 'string'
    ? normalizeCatModel(saved.catModel)
    : CAT_MODEL;
  const rawDiff = String(saved?.catDifficulty || process.env.CHESS_CAT_DIFFICULTY || '').trim().toLowerCase();
  const catDifficulty = ['adaptive', 'easy', 'medium', 'hard'].includes(rawDiff) ? rawDiff : '';
  return { catModel, catDifficulty };
}

export function readRuntimeCatModel(modelFile = CAT_MODEL_FILE) {
  return readRuntimeCatConfig(modelFile).catModel;
}

async function askHakimiparaCat({
  roomId,
  senderId = 'chess-club-host',
  senderName = '棋室裁判',
  text,
  isGroup = true,
  model = '',
  timeoutMs = 45_000,
}) {
  const gc = readGenericChannelConfig(HAKIMIPARA_DATA_DIR);
  daemonStats.consolePort = gc.consolePort;
  daemonStats.genericChannelReady = gc.ready;
  const runtimeModel = readRuntimeCatModel();
  daemonStats.catModel = runtimeModel;
  const effectiveModel = normalizeCatModel(model || runtimeModel);
  if (effectiveModel) {
    daemonStats.lastModel = effectiveModel;
  }

  if (!gc.ready) {
    if (lastGenericWarnState !== 'not-ready') {
      lastGenericWarnState = 'not-ready';
      appendLog(GENERIC_CHANNEL_HINT);
    }
    daemonStats.error = GENERIC_CHANNEL_HINT;
    persistState();
    return { ok: false, text: '', silent: false, error: GENERIC_CHANNEL_HINT };
  }
  lastGenericWarnState = 'ready';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const effectiveThreadId = isGroup
      ? `room-${String(roomId || 'lobby').replace(/[^\w.:-]/g, '_')}`
      : 'main';
    const reqPayload = {
      channelId: 'chess-club',
      threadId: effectiveThreadId,
      senderId: String(senderId || 'chess-club-host').slice(0, 64),
      senderName: String(senderName || '棋室裁判').slice(0, 64),
      text: String(text || '').slice(0, 3900),
      isGroup: Boolean(isGroup),
      timeoutMs,
      ...(effectiveModel ? { model: effectiveModel } : {}),
    };
    const res = await fetch(gc.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${gc.token}`,
      },
      body: JSON.stringify(reqPayload),
      signal: controller.signal,
    });
    const rawText = await res.text();
    let parsed = {};
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { raw: rawText };
      }
    }
    if (!res.ok || parsed?.ok === false) {
      const errMsg = String(parsed?.error || `HTTP ${res.status}`);
      if (res.status === 401 || res.status === 503) {
        daemonStats.error = `${GENERIC_CHANNEL_HINT} (${errMsg})`;
      } else {
        daemonStats.error = `genericChannel 调用失败: ${errMsg}`;
      }
      persistState();
      return { ok: false, text: '', silent: false, error: errMsg };
    }

    if (daemonStats.error === GENERIC_CHANNEL_HINT || daemonStats.error.startsWith('genericChannel')) {
      daemonStats.error = '';
    }
    const replyText = String(
      parsed?.replyText
        || (Array.isArray(parsed?.segments) ? parsed.segments.join(' ') : '')
        || '',
    ).trim();
    return {
      ok: true,
      text: replyText,
      silent: Boolean(parsed?.silent),
      error: '',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, text: '', silent: false, error: `连接 AGY哈基米控制台失败 (${gc.endpoint}): ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- Chess Club HTTP Client ---------------- */

async function chessApi(method, apiPath, body = null, timeoutMs = 8000, baseUrl = ACTIVE_URL) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const rootUrl = String(baseUrl || ACTIVE_URL).replace(/\/+$/, '');
  try {
    const headers = {};
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (ADMIN_TOKEN) headers['x-admin-token'] = ADMIN_TOKEN;
    const res = await fetch(`${rootUrl}${apiPath}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = {};
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err), data: null };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- Parsing & Prompt Builders ---------------- */

export function parseMoveJsonReply(rawText) {
  const cleaned = String(rawText || '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();
  if (!cleaned) return null;

  const tryParse = (str) => {
    try {
      const obj = JSON.parse(str);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return {
          move: typeof obj.move === 'string' ? obj.move.trim() : '',
          chat: typeof obj.chat === 'string' ? obj.chat.trim() : '',
        };
      }
    } catch {
      // ignore
    }
    return null;
  };

  const direct = tryParse(cleaned);
  if (direct) return direct;

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const nested = tryParse(cleaned.slice(firstBrace, lastBrace + 1));
    if (nested) return nested;
  }

  // Support lightweight tagged line: "MOVE: h8 | 看招喵~ [sticker:smug]"
  const tagged = cleaned.match(/^(?:MOVE|走法)\s*[:：]\s*([A-Za-z0-9+=#-]{2,8})(?:\s*[|｜\n]\s*([\s\S]*))?$/i);
  if (tagged) {
    return {
      move: String(tagged[1] || '').trim(),
      chat: String(tagged[2] || '').trim(),
    };
  }

  return null;
}

function extractMoveFromFreeText(rawText, snapshot) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  const topCandidates = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates : [];
  for (const cand of topCandidates) {
    const mv = String(cand?.move || '').trim();
    if (!mv) continue;
    const escaped = mv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i');
    if (re.test(text)) return mv;
  }
  if (String(snapshot?.gameType || '').trim().toLowerCase() === 'go') {
    const goMatch = text.match(/(?:^|[^A-Za-z0-9])([A-S](?:1[0-9]|[1-9])|PASS)(?=$|[^A-Za-z0-9])/i);
    if (goMatch?.[1] && GO_MOVE_RE.test(goMatch[1])) {
      return goMatch[1].toUpperCase();
    }
  }
  return '';
}

function extractLegalMoveStrings(snapshot) {
  if (!Array.isArray(snapshot?.legalMoves)) return [];
  return snapshot.legalMoves
    .map((m) => (typeof m === 'string' ? m.trim() : String(m?.move || '').trim()))
    .filter(Boolean);
}

function resolveValidMove(candidateMove, snapshot, rawReplyText = '') {
  const legalMoves = extractLegalMoveStrings(snapshot);
  const topCandidates = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates : [];
  const raw = String(candidateMove || '').trim() || extractMoveFromFreeText(rawReplyText, snapshot);

  if (raw) {
    if (legalMoves.length > 0) {
      const exact = legalMoves.find((m) => m === raw);
      if (exact) return exact;
      const ci = legalMoves.find((m) => m.toLowerCase() === raw.toLowerCase());
      if (ci) return ci;
    }
    const candHit = topCandidates.find(
      (c) => String(c?.move || '').toLowerCase() === raw.toLowerCase()
        || String(c?.display || '').toLowerCase() === raw.toLowerCase(),
    );
    if (candHit?.move) return String(candHit.move);
  }

  if (topCandidates[0]?.move) return String(topCandidates[0].move);
  if (legalMoves[0]) return legalMoves[0];
  return '';
}

function formatCandidatesForPrompt(snapshot) {
  const cands = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates.slice(0, 3) : [];
  if (cands.length === 0) return '（无引擎候选）';
  return cands
    .map((c, idx) => {
      const mv = String(c.move || '');
      const win = typeof c.winRate === 'number' ? `${Math.round(c.winRate * 100)}%` : '-';
      const reason = String(c.reason || '').slice(0, 48);
      return `${idx + 1}. ${mv} (胜率 ${win}${reason ? `, ${reason}` : ''})`;
    })
    .join('\n');
}

function formatRecentChat(chat, limit = 5) {
  const list = Array.isArray(chat) ? chat.slice(-limit) : [];
  if (list.length === 0) return '（暂无聊天）';
  return list
    .map((m) => `${String(m.sender || '棋友')}(${String(m.role || '')}): ${String(m.text || '').slice(0, 80)}`)
    .join('\n');
}

function isAdaptiveTeachingMode(room, stateRoom, snapshot, catRole) {
  const runtimeCfg = readRuntimeCatConfig();
  const effectiveRoom = stateRoom || room || {};
  const seat = effectiveRoom.seats?.[catRole] || room?.seats?.[catRole] || {};
  const difficulty = String(runtimeCfg.catDifficulty || seat.difficulty || effectiveRoom.difficulty || room?.difficulty || '').trim().toLowerCase();
  const teachingFlag =
    effectiveRoom.teachingMode === true
    || room?.teachingMode === true
    || snapshot?.teachingMode === true;
  return {
    isTeaching: teachingFlag || difficulty === 'adaptive' || difficulty === 'easy',
    difficulty: difficulty || (teachingFlag ? 'adaptive' : 'medium'),
    teachingFlag,
  };
}

function formatLastMoveFeedback(rawFeedback) {
  if (!rawFeedback) return '';
  const type = typeof rawFeedback === 'string'
    ? rawFeedback.trim().toLowerCase()
    : String(rawFeedback.type || rawFeedback.rating || rawFeedback.kind || rawFeedback.quality || '').trim().toLowerCase();
  const detail = typeof rawFeedback === 'object'
    ? String(rawFeedback.message || rawFeedback.reason || rawFeedback.tip || rawFeedback.note || '').trim()
    : '';
  const bestMove = typeof rawFeedback === 'object'
    ? String(rawFeedback.bestMove || rawFeedback.suggestedMove || rawFeedback.betterMove || '').trim()
    : '';
  const extraParts = [detail, bestMove ? `参考更好点位: ${bestMove}` : ''].filter(Boolean).join('；');

  if (type === 'great' || type === 'brilliant' || type === 'good') {
    return `🌟 玩家上一手评价：好棋 (${type})${extraParts ? ` — ${extraParts}` : ''}。请真心夸奖鼓励玩家！`;
  }
  if (type === 'blunder' || type === 'mistake' || type === 'miss') {
    return `💡 玩家上一手评价：小失误/漏着 (${type})${extraParts ? ` — ${extraParts}` : ''}。请用温柔俏皮的教练口吻轻声提醒威胁或好点，并暖心告诉对方随时可以点「悔棋」重来，不要打击信心！`;
  }
  if (type || extraParts) {
    return `玩家上一手反馈：${type || '一般'}${extraParts ? `（${extraParts}）` : ''}`;
  }
  return '';
}

function formatGameSpecificContext(gameType, snapshot, boardSize) {
  const g = String(gameType || '').trim().toLowerCase();
  if (g === 'xiangqi') {
    const notes = ['中国象棋规则提示：white=红方（先手），black=黑方（后手），走法使用 UCI 坐标（如 h7e7 / b0c2）。'];
    if (snapshot?.inCheck) notes.push('⚠️ 当前处于被将军状态，必须应将！');
    return notes.join(' ');
  }
  if (g === 'go') {
    const size = normalizeGoBoardSize(snapshot?.boardSize ?? boardSize);
    const maxCol = size === 19 ? 'S' : size === 13 ? 'M' : 'I';
    const parts = [`${size}×${size} 围棋规则提示：走法为坐标 A1..${maxCol}${size} 或 PASS（停一手）。`];
    const caps = snapshot?.captures;
    if (caps && typeof caps === 'object') {
      const bCap = Number(caps.black ?? 0);
      const wCap = Number(caps.white ?? 0);
      parts.push(`当前提子数：黑提白 ${bCap} 子，白提黑 ${wCap} 子。`);
    }
    const koPt = snapshot?.koPoint || snapshot?.ko || '';
    if (koPt) parts.push(`当前劫争禁着点：${String(koPt)}。`);
    if (Number(snapshot?.consecutivePasses || 0) > 0) {
      parts.push('对手刚停一手 (PASS)，若双方均停一手将进入终局数子。');
    }
    return parts.join(' ');
  }
  return '';
}

export function buildMovePrompt({ room, stateRoom, snapshot, chat, catRole, memoryBlock = '' }) {
  const gameType = String(stateRoom?.gameType || room?.gameType || 'gomoku').toLowerCase();
  const boardSize = snapshot?.boardSize ?? stateRoom?.boardSize ?? room?.boardSize;
  const sideLabel = formatSideLabel(gameType, catRole);
  const gameLabel = formatGameLabel(gameType, boardSize);
  const gameContextLine = formatGameSpecificContext(gameType, snapshot, boardSize);
  const { isTeaching, difficulty } = isAdaptiveTeachingMode(room, stateRoom, snapshot, catRole);
  const feedbackRaw = snapshot?.lastMoveFeedback ?? stateRoom?.lastMoveFeedback ?? room?.lastMoveFeedback ?? null;
  const feedbackLine = formatLastMoveFeedback(feedbackRaw);
  const playerSkillRaw = snapshot?.playerSkill ?? stateRoom?.playerSkill ?? room?.playerSkill;
  const skillLine = typeof playerSkillRaw === 'number' && Number.isFinite(playerSkillRaw)
    ? `当前玩家棋力评估：${Math.round(playerSkillRaw <= 1 ? playerSkillRaw * 100 : playerSkillRaw)}/100（难度模式：${difficulty}）`
    : (isTeaching ? `难度模式：${difficulty}（自适应陪练/教学模式）` : '');

  if (isTeaching) {
    const lines = [
      `【网页棋社·自适应陪练教学】房间「${room.name}」· ${gameLabel} · 你执${sideLabel} · 第 ${snapshot.moveCount ?? 0} 手`,
      gameContextLine,
      skillLine,
      feedbackLine,
      memoryBlock,
      snapshot.fen ? `FEN: ${snapshot.fen}` : '',
      snapshot.asciiBoard ? `当前棋盘:\n${String(snapshot.asciiBoard).slice(0, 1100)}` : '',
      '服务端已按玩家当前水平筛选的陪练候选走法（非大师碾压，请自然陪练）：',
      formatCandidatesForPrompt(snapshot),
      '最近聊天：',
      formatRecentChat(chat, 5),
      `请从上述适配棋力的候选中选一步自然落子，并给出温暖俏皮的教学陪练发言（不超过 55 字：夸奖好棋或温柔提醒威胁/建议需要时点「悔棋」，句尾可选附带一个棋社表情包标签如 ${STICKER_HINT}）。`,
      '请严格只输出一行 JSON：{"move":"<走法>","chat":"<你的发言>"}',
    ];
    return lines.filter(Boolean).join('\n');
  }

  const lines = [
    `【网页棋社·轮到你落子】房间「${room.name}」· ${gameLabel} · 你执${sideLabel} · 第 ${snapshot.moveCount ?? 0} 手`,
    gameContextLine,
    feedbackLine,
    memoryBlock,
    snapshot.fen ? `FEN: ${snapshot.fen}` : '',
    snapshot.asciiBoard ? `当前棋盘:\n${String(snapshot.asciiBoard).slice(0, 1100)}` : '',
    '引擎 Top-3 候选走法：',
    formatCandidatesForPrompt(snapshot),
    '最近聊天：',
    formatRecentChat(chat, 5),
    `请从 Top-3 候选中选一步并配一句简短俏皮的棋室发言（不超过 35 字，可在句尾可选附带一个棋社表情包标签如 ${STICKER_HINT}）。`,
    '请严格只输出一行 JSON：{"move":"<走法>","chat":"<你的发言>"}',
  ];
  return lines.filter(Boolean).join('\n');
}

function buildChatReplyPrompt({ room, snapshot, chat, modeLabel, triggerReason, memoryBlock = '' }) {
  const gameType = String(room?.gameType || 'gomoku').toLowerCase();
  const boardSize = snapshot?.boardSize ?? room?.boardSize;
  const gameLabel = formatGameLabel(gameType, boardSize);
  const gameContextLine = formatGameSpecificContext(gameType, snapshot, boardSize);
  const lines = [
    `【网页棋社·${modeLabel}】房间「${room.name}」· ${gameLabel} · 第 ${snapshot.moveCount ?? 0} 手 · 状态：${snapshot.status || room.status}`,
    gameContextLine,
    snapshot.winner ? `对局结果：${snapshot.winner}` : '',
    memoryBlock,
    `触发事件：${triggerReason}`,
    '最近聊天：',
    formatRecentChat(chat, 5),
    `请用你自己的性格直接回复一句简短自然的棋室发言（10~45 字，可选在句尾附带一个棋社表情包标签 ${STICKER_HINT}，不要加引号或多余前缀）。`,
  ];
  return lines.filter(Boolean).join('\n');
}

function sanitizeChatText(raw, fallback = '') {
  const cleaned = String(raw || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^["'「『]+|["'」』]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^\[SILENT\]$/i.test(cleaned)) return fallback;
  if (cleaned.length <= 120) return cleaned;
  // Avoid cutting a [sticker:xxx] tag in half
  const sliced = cleaned.slice(0, 120);
  const brokenSticker = sliced.lastIndexOf('[sticker:');
  if (brokenSticker >= 0 && sliced.indexOf(']', brokenSticker) === -1) {
    return sliced.slice(0, brokenSticker).trim() || fallback;
  }
  return sliced.trim();
}

/* ---------------- Room Loop Logic ---------------- */

function pickSpectatorMoveInterval() {
  return SPECTATOR_MOVE_INTERVAL_MIN
    + Math.floor(Math.random() * (SPECTATOR_MOVE_INTERVAL_MAX - SPECTATOR_MOVE_INTERVAL_MIN + 1));
}

function getOrCreateTracker(roomId) {
  let tr = roomTrackers.get(roomId);
  if (!tr) {
    tr = {
      joinedPlayRole: '',
      joinedSpectator: false,
      lastPlayedMoveCount: -1,
      lastPlayedTurnKey: '',
      lastObservedMoveCount: -1,
      lastObservedRoundNumber: 0,
      catMoveCount: 0,
      lastAutoMoveChatAt: 0,
      lastAutoMoveChatCatMove: -999,
      lastWinRate: null,
      lastChatSeq: 0,
      chatInitialized: false,
      lastReplyAt: 0,
      lastSpectatorCommentAt: 0,
      lastCommentMoveCount: 0,
      nextSpectatorInterval: pickSpectatorMoveInterval(),
      commentedFinished: false,
      commentedCheckMove: -1,
      commentedThreatMove: -1,
      lastRecordedRoundKey: '',
    };
    roomTrackers.set(roomId, tr);
  }
  return tr;
}

export function buildCatTurnKey({ room = null, stateRoom = null, snapshot = null, catRole = '' } = {}) {
  const round = Number(stateRoom?.roundNumber ?? room?.roundNumber ?? snapshot?.roundNumber ?? 1) || 1;
  const moveCount = Number(snapshot?.moveCount ?? stateRoom?.moveCount ?? room?.moveCount ?? 0);
  const lastMove = typeof snapshot?.lastMove === 'string'
    ? snapshot.lastMove
    : String(snapshot?.lastMove?.uci || '');
  const eventTag = String(
    stateRoom?.latestEventId
    ?? stateRoom?.updatedAt
    ?? room?.updatedAt
    ?? lastMove
    ?? '',
  );
  return `${round}:${catRole}:${moveCount}:${eventTag}`;
}

export function syncTrackerForUndoOrReset(tracker, {
  moveCount = 0,
  roundNumber = 1,
  isPlaying = true,
  isCatTurn = false,
} = {}) {
  if (!tracker) return;
  const roundChanged = tracker.lastObservedRoundNumber > 0 && roundNumber !== tracker.lastObservedRoundNumber;
  const movedBackward = tracker.lastObservedMoveCount >= 0 && moveCount < tracker.lastObservedMoveCount;

  if (roundChanged || movedBackward) {
    tracker.lastPlayedMoveCount = -1;
    tracker.lastPlayedTurnKey = '';
    tracker.commentedFinished = false;
    tracker.commentedCheckMove = -1;
    tracker.commentedThreatMove = -1;
    tracker.lastCommentMoveCount = Math.min(Number(tracker.lastCommentMoveCount || 0), moveCount);
  }

  if (!isPlaying || !isCatTurn) {
    tracker.lastPlayedMoveCount = -1;
    tracker.lastPlayedTurnKey = '';
  }

  tracker.lastObservedMoveCount = moveCount;
  tracker.lastObservedRoundNumber = roundNumber;
}

export function extractPrimaryWinRate(snapshot) {
  const top = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates[0] : null;
  if (typeof top?.winRate === 'number' && Number.isFinite(top.winRate)) {
    return top.winRate;
  }
  if (typeof snapshot?.winRate === 'number' && Number.isFinite(snapshot.winRate)) {
    return snapshot.winRate;
  }
  return null;
}

export function detectMoveKeyMoment({ room, stateRoom, snapshot, moveCount = 0, lastWinRate = null }) {
  const currentWinRate = extractPrimaryWinRate(snapshot);
  const gameType = String(stateRoom?.gameType || room?.gameType || '').toLowerCase();
  const top0 = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates[0] : null;
  const topMove = String(top0?.move || '');
  const topReason = String(top0?.reason || '');

  if (snapshot?.status && snapshot.status !== 'playing') {
    return { isKeyMoment: true, reason: 'game-over', currentWinRate };
  }
  if (
    snapshot?.inCheck === true
    || snapshot?.isCheckmate === true
    || snapshot?.status === 'checkmate'
    || /[+#]$/.test(topMove)
    || /将军|将杀|checkmate|\bcheck\b/i.test(topReason)
  ) {
    return { isKeyMoment: true, reason: 'check-or-checkmate', currentWinRate };
  }
  const fbRaw = snapshot?.lastMoveFeedback ?? stateRoom?.lastMoveFeedback ?? room?.lastMoveFeedback ?? null;
  const fbType = typeof fbRaw === 'string'
    ? fbRaw.trim().toLowerCase()
    : String(fbRaw?.type || fbRaw?.rating || fbRaw?.kind || fbRaw?.quality || '').trim().toLowerCase();
  if (fbType === 'blunder' || fbType === 'mistake' || fbType === 'miss') {
    return { isKeyMoment: true, reason: 'blunder-feedback', currentWinRate };
  }

  if (gameType === 'gomoku') {
    const threat = detectGomokuThreat(snapshot);
    if (
      threat
      || (currentWinRate !== null && currentWinRate >= 0.92)
      || /五连|绝杀|冲四|活三|必胜|\bwin\b/i.test(topReason)
    ) {
      return { isKeyMoment: true, reason: 'gomoku-threat-or-win', currentWinRate };
    }
  }

  if (gameType === 'xiangqi') {
    if (/抽车|吃车|挂角|当头炮|绝杀|将死|将杀|将军/i.test(topReason)) {
      return { isKeyMoment: true, reason: 'xiangqi-tactic', currentWinRate };
    }
  }

  if (gameType === 'go') {
    const koPt = snapshot?.koPoint || snapshot?.ko || '';
    const lastMv = String(snapshot?.lastMove || '').trim().toUpperCase();
    if (
      koPt
      || lastMv === 'PASS'
      || /提子|打劫|劫争|吃子|收官|capture|\bko\b/i.test(topReason)
    ) {
      return { isKeyMoment: true, reason: 'go-capture-or-ko', currentWinRate };
    }
  }

  if (
    typeof lastWinRate === 'number'
    && Number.isFinite(lastWinRate)
    && currentWinRate !== null
    && Math.abs(currentWinRate - lastWinRate) >= WINRATE_SWING_THRESHOLD
  ) {
    return { isKeyMoment: true, reason: 'winrate-swing', currentWinRate };
  }

  return { isKeyMoment: false, reason: 'ordinary-move', currentWinRate };
}

export function shouldSpeakOnMove({
  room,
  stateRoom,
  snapshot,
  moveCount = 0,
  lastWinRate = null,
  catMoveCount = 0,
  lastAutoMoveChatAt = 0,
  lastAutoMoveChatCatMove = -999,
  now = Date.now(),
  chatProbability = CAT_CHAT_PROBABILITY,
  rng = Math.random,
}) {
  const baseProb = normalizeChatProbability(chatProbability, DEFAULT_CAT_CHAT_PROBABILITY);
  const keyMoment = detectMoveKeyMoment({ room, stateRoom, snapshot, moveCount, lastWinRate });

  if (keyMoment.reason === 'game-over') {
    const probability = GAME_OVER_CHAT_PROBABILITY;
    const roll = typeof rng === 'function' ? Number(rng()) : Math.random();
    return {
      shouldSpeak: roll < probability,
      probability,
      isKeyMoment: true,
      reason: 'game-over',
      currentWinRate: keyMoment.currentWinRate,
    };
  }

  // Minimum autonomous move-chat cooldown: require >= 3 cat moves OR >= 30s since last autonomous comment
  if (lastAutoMoveChatAt > 0) {
    const movesSince = catMoveCount - lastAutoMoveChatCatMove;
    const msSince = now - lastAutoMoveChatAt;
    if (movesSince < AUTO_MOVE_CHAT_MIN_CAT_MOVES && msSince < AUTO_MOVE_CHAT_MIN_MS) {
      return {
        shouldSpeak: false,
        probability: 0,
        isKeyMoment: keyMoment.isKeyMoment,
        reason: 'cooldown',
        currentWinRate: keyMoment.currentWinRate,
      };
    }
  }

  const probability = keyMoment.isKeyMoment
    ? Math.min(KEY_MOMENT_MAX_PROBABILITY, baseProb * 2.5)
    : baseProb;
  const roll = typeof rng === 'function' ? Number(rng()) : Math.random();
  return {
    shouldSpeak: roll < probability,
    probability,
    isKeyMoment: keyMoment.isKeyMoment,
    reason: keyMoment.reason,
    currentWinRate: keyMoment.currentWinRate,
  };
}

export function pickSkillMatchedMove(snapshot) {
  const topCandidates = Array.isArray(snapshot?.topCandidates) ? snapshot.topCandidates : [];
  const primary = topCandidates.find((c) => c && typeof c.move === 'string' && c.move.trim());
  return resolveValidMove(primary?.move || '', snapshot, '');
}

export function findCatPlayRole(room) {
  if (room?.seats?.black?.controller === 'agy-mcp') return 'black';
  if (room?.seats?.white?.controller === 'agy-mcp') return 'white';
  return '';
}

/**
 * Determines whether the resident cat should enter a room as spectator commentator.
 * Rules:
 * - room.catSpectator !== false
 * - STRICT MUTUAL EXCLUSION: neither black nor white is 'agy-mcp'
 * - At least 1 seat is 'human' (covers BOTH Human vs Human AND Human vs Engine / External AI)
 */
export function shouldSpectateRoom(room) {
  if (!room || typeof room !== 'object') return false;
  if (room.catSpectator === false) return false;
  const b = room?.seats?.black?.controller;
  const w = room?.seats?.white?.controller;
  if (b === 'agy-mcp' || w === 'agy-mcp') return false;
  return b === 'human' || w === 'human';
}

function detectGomokuThreat(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  if (Array.isArray(snapshot.winningLine) && snapshot.winningLine.length >= 5) {
    return '五子连珠绝杀！';
  }
  if (snapshot.threat || snapshot.gomokuThreat) {
    return String(snapshot.threat || snapshot.gomokuThreat);
  }
  const fb = snapshot.lastMoveFeedback;
  const fbType = typeof fb === 'string'
    ? fb.toLowerCase()
    : String(fb?.type || fb?.rating || '').toLowerCase();
  if (fbType === 'blunder') return '场上出现关键漏防或危险攻势';
  if (fbType === 'great') return '刚刚落下一记犀利好棋！';

  // Lightweight 4-in-a-row / open-3 check on 2D board if provided
  const board = Array.isArray(snapshot.board) ? snapshot.board : null;
  if (board && board.length >= 5 && Array.isArray(board[0])) {
    const n = board.length;
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    let maxRun = 0;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < board[r].length; c += 1) {
        const cell = board[r][c];
        if (!cell || cell === '.' || cell === 0) continue;
        for (const [dr, dc] of dirs) {
          let run = 1;
          for (let step = 1; step < 5; step += 1) {
            const nr = r + dr * step;
            const nc = c + dc * step;
            if (nr < 0 || nr >= n || nc < 0 || nc >= board[nr].length) break;
            if (board[nr][nc] === cell) run += 1;
            else break;
          }
          if (run > maxRun) maxRun = run;
        }
      }
    }
    if (maxRun >= 4) return '棋盘出现四连冲四杀机，一触即发！';
  }
  return '';
}

function collectNewHumanMessages(chat, tracker, myNickname) {
  const list = Array.isArray(chat) ? chat : [];
  if (!tracker.chatInitialized) {
    const maxSeq = list.reduce((m, item) => Math.max(m, Number(item?.seq || 0)), 0);
    tracker.lastChatSeq = maxSeq;
    tracker.chatInitialized = true;
    return [];
  }
  const fresh = [];
  let maxSeq = tracker.lastChatSeq;
  for (const msg of list) {
    const seq = Number(msg?.seq || 0);
    if (seq <= tracker.lastChatSeq) continue;
    if (seq > maxSeq) maxSeq = seq;
    if (msg.controller === 'agy-mcp' || msg.role === 'system') continue;
    if (String(msg.sender || '').trim() === myNickname) continue;
    if (!String(msg.text || '').trim()) continue;
    fresh.push(msg);
  }
  tracker.lastChatSeq = maxSeq;
  return fresh;
}

async function handlePlayRoom(room, tracker, identity, baseUrl = ACTIVE_URL) {
  const catRole = findCatPlayRole(room);
  if (!catRole) return;

  const seat = room.seats?.[catRole];
  if (tracker.joinedPlayRole !== catRole || seat?.nickname !== identity.nickname) {
    const joinRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/join`, {
      role: catRole,
      controller: 'agy-mcp',
      nickname: identity.nickname,
    }, 8000, baseUrl);
    if (joinRes.ok) {
      tracker.joinedPlayRole = catRole;
      appendLog(`已以「${identity.nickname}」入座房间 ${room.id} (${catRole} · ${baseUrl})`);
    }
  }

  const runtimeCfg = readRuntimeCatConfig();
  const diffQuery = runtimeCfg.catDifficulty ? `&difficulty=${encodeURIComponent(runtimeCfg.catDifficulty)}` : '';
  const stateRes = await chessApi('GET', `/api/rooms/${encodeURIComponent(room.id)}/state?includeCandidates=true${diffQuery}`, null, 8000, baseUrl);
  if (!stateRes.ok || !stateRes.data?.snapshot) return;

  const stateRoom = stateRes.data.room || room;
  const snapshot = stateRes.data.snapshot;
  const chat = Array.isArray(stateRes.data.chat) ? stateRes.data.chat : [];
  const moveCount = Number(snapshot.moveCount ?? room.moveCount ?? 0);
  const roundNumber = Number(stateRoom.roundNumber ?? room.roundNumber ?? snapshot.roundNumber ?? 1) || 1;
  const oppRole = catRole === 'black' ? 'white' : 'black';
  const opponentName = String(stateRoom.seats?.[oppRole]?.nickname || room.seats?.[oppRole]?.nickname || '棋友').trim() || '棋友';
  const isGroupRoom = Number(room.spectatorCount || 0) > 0;

  syncTrackerForUndoOrReset(tracker, {
    moveCount,
    roundNumber,
    isPlaying: snapshot.status === 'playing',
    isCatTurn: snapshot.turn === catRole,
  });

  captureRoomRoundProgress(tracker, {
    room,
    stateRoom,
    snapshot,
    catRole,
    myNickname: identity.nickname,
  });

  if (snapshot.status !== 'playing' && moveCount > 0) {
    const coldKey = `${room.id}:r${roundNumber}:m${moveCount}`;
    if (tracker.lastColdArchivedKey !== coldKey) {
      tracker.lastColdArchivedKey = coldKey;
      persistColdChessArchive(tracker.sessionArchive, { triggerReason: `第 ${roundNumber} 局结束` });
    }
  }

  // 1. If it is the cat's turn, decide probabilistically whether to speak or make a silent move
  const turnKey = buildCatTurnKey({ room, stateRoom, snapshot, catRole });
  if (snapshot.status === 'playing' && snapshot.turn === catRole && tracker.lastPlayedTurnKey !== turnKey) {
    const decisionNow = Date.now();
    const decision = shouldSpeakOnMove({
      room,
      stateRoom,
      snapshot,
      moveCount,
      lastWinRate: tracker.lastWinRate,
      catMoveCount: tracker.catMoveCount,
      lastAutoMoveChatAt: tracker.lastAutoMoveChatAt,
      lastAutoMoveChatCatMove: tracker.lastAutoMoveChatCatMove,
      now: decisionNow,
      chatProbability: CAT_CHAT_PROBABILITY,
    });

    if (!decision.shouldSpeak) {
      // Silent ordinary move: skip genericChannel completely and pick skill-matched topCandidate
      const chosenMove = pickSkillMatchedMove(snapshot);
      if (chosenMove) {
        const moveRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/move`, {
          role: catRole,
          controller: 'agy-mcp',
          move: chosenMove,
        }, 8000, baseUrl);
        if (moveRes.ok) {
          tracker.lastPlayedMoveCount = moveCount;
          tracker.lastPlayedTurnKey = turnKey;
          tracker.catMoveCount += 1;
          if (decision.currentWinRate !== null) {
            tracker.lastWinRate = decision.currentWinRate;
          }
          daemonStats.movesPlayed += 1;
          daemonStats.lastActionAt = Date.now();
          daemonStats.lastAction = `房间 ${room.id} 静默落子 ${chosenMove}`;
          appendLog(
            `房间 ${room.id} (${catRole}) 静默落子 ${chosenMove} (p=${decision.probability.toFixed(2)}, reason=${decision.reason}, 跳过 genericChannel)`,
          );
          persistState();
          const postSnap = moveRes.data?.snapshot;
          const postRoom = moveRes.data?.room || stateRoom;
          captureRoomRoundProgress(tracker, {
            room,
            stateRoom: postRoom,
            snapshot: postSnap || snapshot,
            catRole,
            myNickname: identity.nickname,
          });
          if ((postSnap && postSnap.status !== 'playing') || postRoom?.status === 'finished') {
            persistColdChessArchive(tracker.sessionArchive, { triggerReason: `第 ${roundNumber} 局结束` });
          }
        } else {
          appendLog(`房间 ${room.id} 静默落子 ${chosenMove} 失败: ${moveRes.error || moveRes.data?.error || moveRes.status}`);
        }
        return;
      }
    }

    const memoryBlock = await buildSharedMemoryPromptBlock({
      room,
      stateRoom,
      myNickname: identity.nickname,
      isCatSpectating: false,
    });
    const prompt = buildMovePrompt({ room, stateRoom, snapshot, chat, catRole, memoryBlock });
    const effectiveModel = resolveEffectiveCatModel(room, stateRoom, catRole);
    const aiRes = await askHakimiparaCat({
      roomId: room.id,
      senderId: `player-${oppRole}`,
      senderName: opponentName,
      text: prompt,
      isGroup: isGroupRoom,
      model: effectiveModel,
      timeoutMs: 45_000,
    });
    const parsed = aiRes.ok && !aiRes.silent ? parseMoveJsonReply(aiRes.text) : null;
    const chosenMove = resolveValidMove(parsed?.move, snapshot, aiRes.ok ? aiRes.text : '');

    if (chosenMove) {
      const rawChat = parsed?.chat || (!parsed && aiRes.ok && !aiRes.silent ? aiRes.text : '');
      const fallbackChat = '轮到我落子啦，看招喵~ [sticker:think]';
      const chatMessage = sanitizeChatText(rawChat, fallbackChat);
      const movePayload = {
        role: catRole,
        controller: 'agy-mcp',
        move: chosenMove,
        ...(chatMessage ? { chatMessage } : {}),
      };
      const moveRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/move`, movePayload, 8000, baseUrl);
      if (moveRes.ok) {
        tracker.lastPlayedMoveCount = moveCount;
        tracker.lastPlayedTurnKey = turnKey;
        tracker.catMoveCount += 1;
        if (chatMessage) {
          tracker.lastAutoMoveChatAt = Date.now();
          tracker.lastAutoMoveChatCatMove = tracker.catMoveCount;
        }
        if (decision.currentWinRate !== null) {
          tracker.lastWinRate = decision.currentWinRate;
        }
        daemonStats.movesPlayed += 1;
        if (chatMessage) daemonStats.chatsSent += 1;
        daemonStats.lastActionAt = Date.now();
        daemonStats.lastAction = `房间 ${room.id} 落子 ${chosenMove}`;
        const tag = decision.isKeyMoment ? ` [关键:${decision.reason}]` : '';
        appendLog(`房间 ${room.id} (${catRole}) 落子 ${chosenMove}${tag} | ${chatMessage}`);
        persistState();
        const postSnap = moveRes.data?.snapshot;
        const postRoom = moveRes.data?.room || stateRoom;
        captureRoomRoundProgress(tracker, {
          room,
          stateRoom: postRoom,
          snapshot: postSnap || snapshot,
          catRole,
          myNickname: identity.nickname,
        });
        if ((postSnap && postSnap.status !== 'playing') || postRoom?.status === 'finished') {
          persistColdChessArchive(tracker.sessionArchive, { triggerReason: `第 ${roundNumber} 局结束` });
        }
      } else {
        appendLog(`房间 ${room.id} 落子 ${chosenMove} 失败: ${moveRes.error || moveRes.data?.error || moveRes.status}`);
      }
      return;
    }
  }

  // 2. Human directly chats / mentions cat: 100% reply!
  const freshMsgs = collectNewHumanMessages(chat, tracker, identity.nickname);
  const now = Date.now();
  if (freshMsgs.length > 0 && now - tracker.lastReplyAt >= DIRECT_CHAT_COOLDOWN_MS) {
    const latest = freshMsgs[freshMsgs.length - 1];
    const senderName = String(latest.sender || '棋友').trim() || '棋友';
    const memoryBlock = await buildSharedMemoryPromptBlock({
      room,
      stateRoom,
      myNickname: identity.nickname,
      isCatSpectating: false,
    });
    const prompt = buildChatReplyPrompt({
      room: stateRoom,
      snapshot,
      chat,
      modeLabel: `对弈${formatSideLabel(stateRoom.gameType || room.gameType, catRole)}`,
      triggerReason: `棋友「${senderName}」说：${String(latest.text || '').slice(0, 80)}`,
      memoryBlock,
    });
    const effectiveModel = resolveEffectiveCatModel(room, stateRoom, catRole);
    const aiRes = await askHakimiparaCat({
      roomId: room.id,
      senderId: `chat-${latest.role || 'human'}`,
      senderName,
      text: prompt,
      isGroup: isGroupRoom,
      model: effectiveModel,
      timeoutMs: 35_000,
    });
    const fallbackReply = '收到啦喵~ 专心下棋的同时也在认真听你说话哦！ [sticker:nice]';
    const reply = sanitizeChatText(aiRes.ok && !aiRes.silent ? aiRes.text : '', fallbackReply);
    if (reply) {
      const sendRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/chat`, {
        sender: identity.nickname,
        role: catRole,
        controller: 'agy-mcp',
        message: reply,
      }, 8000, baseUrl);
      if (sendRes.ok) {
        tracker.lastReplyAt = now;
        daemonStats.chatsSent += 1;
        daemonStats.lastActionAt = now;
        daemonStats.lastAction = `房间 ${room.id} 回复聊天`;
        appendLog(`房间 ${room.id} 回复 ${senderName}: ${reply}`);
        persistState();
      }
    }
  }
}

async function handleSpectatorRoom(room, tracker, identity, baseUrl = ACTIVE_URL) {
  if (!SPECTATOR_ENABLED || !shouldSpectateRoom(room)) return;

  if (!tracker.joinedSpectator) {
    const joinRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/join`, {
      role: 'spectator',
      controller: 'agy-mcp',
      nickname: identity.nickname,
    }, 8000, baseUrl);
    if (joinRes.ok) {
      tracker.joinedSpectator = true;
      const bCtrl = room?.seats?.black?.controller;
      const wCtrl = room?.seats?.white?.controller;
      const matchTag = (bCtrl === 'human' && wCtrl === 'human') ? '人人对局' : '人机对局';
      appendLog(`已以「${identity.nickname}」进入${matchTag} ${room.id} 观战 (${baseUrl})`);
    }
  }

  const stateRes = await chessApi('GET', `/api/rooms/${encodeURIComponent(room.id)}/state?includeCandidates=false`, null, 8000, baseUrl);
  if (!stateRes.ok || !stateRes.data?.snapshot) return;

  const stateRoom = stateRes.data.room || room;
  // Double-check strict mutual exclusion & catSpectator against latest room state
  if (!shouldSpectateRoom(stateRoom)) return;

  const snapshot = stateRes.data.snapshot;
  const chat = Array.isArray(stateRes.data.chat) ? stateRes.data.chat : [];
  const freshMsgs = collectNewHumanMessages(chat, tracker, identity.nickname);
  const moveCount = Number(snapshot.moveCount ?? room.moveCount ?? 0);
  const roundNumber = Number(stateRoom.roundNumber ?? room.roundNumber ?? snapshot.roundNumber ?? 1) || 1;
  const now = Date.now();

  syncTrackerForUndoOrReset(tracker, {
    moveCount,
    roundNumber,
    isPlaying: snapshot.status === 'playing',
    isCatTurn: false,
  });

  captureRoomRoundProgress(tracker, {
    room,
    stateRoom,
    snapshot,
    catRole: '',
    myNickname: identity.nickname,
  });

  if (snapshot.status !== 'playing' && moveCount > 0) {
    const coldKey = `${room.id}:r${roundNumber}:m${moveCount}`;
    if (tracker.lastColdArchivedKey !== coldKey) {
      tracker.lastColdArchivedKey = coldKey;
      persistColdChessArchive(tracker.sessionArchive, { triggerReason: `观战第 ${roundNumber} 局结束` });
    }
  }

  const bCtrl = stateRoom?.seats?.black?.controller;
  const wCtrl = stateRoom?.seats?.white?.controller;
  const isHumanVsBot = !(bCtrl === 'human' && wCtrl === 'human');

  // Direct human chat / mentions: 100% reply (short debounce only); autonomous commentary respects 35s cooldown
  const mentionMsg = freshMsgs.find((m) => MENTION_RE.test(String(m.text || '')));
  const latestHumanMsg = freshMsgs.length > 0 ? freshMsgs[freshMsgs.length - 1] : null;
  const hasDirectHumanChat = Boolean(mentionMsg || latestHumanMsg);
  const cooldownMs = hasDirectHumanChat ? DIRECT_CHAT_COOLDOWN_MS : SPECTATOR_COOLDOWN_MS;
  if (now - tracker.lastSpectatorCommentAt < cooldownMs) return;

  const gomokuThreat = stateRoom.gameType === 'gomoku' ? detectGomokuThreat(snapshot) : '';
  const goSpecialEvent = stateRoom.gameType === 'go'
    ? (snapshot.koPoint || snapshot.ko
      ? `棋盘出现打劫争锋（禁着点 ${snapshot.koPoint || snapshot.ko}）`
      : (String(snapshot.lastMove || '').trim().toUpperCase() === 'PASS' ? '一方选择了停一手 (PASS)，临近终局收官' : ''))
    : '';
  const isCheckEvent = snapshot.inCheck === true || snapshot.isCheckmate === true || snapshot.status === 'checkmate';
  const keyMomentProb = Math.min(KEY_MOMENT_MAX_PROBABILITY, CAT_CHAT_PROBABILITY * 2.5);
  const spectatorInterval = Number(tracker.nextSpectatorInterval) || SPECTATOR_MOVE_INTERVAL_MIN;

  let triggerReason = '';
  let triggerSender = '棋室裁判';
  let isDirectHumanChat = false;

  if (mentionMsg) {
    isDirectHumanChat = true;
    triggerSender = String(mentionMsg.sender || '棋友').trim() || '棋友';
    triggerReason = `棋友「${triggerSender}」在聊天里提到了你：${String(mentionMsg.text || '').slice(0, 80)}`;
  } else if (latestHumanMsg) {
    isDirectHumanChat = true;
    triggerSender = String(latestHumanMsg.sender || '棋友').trim() || '棋友';
    triggerReason = `棋友「${triggerSender}」在棋室里发言：${String(latestHumanMsg.text || '').slice(0, 80)}，请自然热情地搭话互动`;
  } else if (snapshot.status !== 'playing' && !tracker.commentedFinished && moveCount > 0) {
    tracker.commentedFinished = true;
    if (Math.random() < GAME_OVER_CHAT_PROBABILITY) {
      triggerReason = `对局刚刚结束，胜负结果：${snapshot.winner || '平局'}`;
    }
  } else if (isCheckEvent && tracker.commentedCheckMove !== moveCount) {
    tracker.commentedCheckMove = moveCount;
    if (Math.random() < keyMomentProb) {
      triggerReason = snapshot.isCheckmate || snapshot.status === 'checkmate'
        ? `第 ${moveCount} 手绝杀将死！太精彩了`
        : `第 ${moveCount} 手出现将军！局势很紧张`;
    }
  } else if (gomokuThreat && tracker.commentedThreatMove !== moveCount && moveCount >= 3) {
    tracker.commentedThreatMove = moveCount;
    if (Math.random() < keyMomentProb) {
      triggerReason = `第 ${moveCount} 手五子棋关键时刻：${gomokuThreat}`;
    }
  } else if (goSpecialEvent && tracker.commentedThreatMove !== moveCount && moveCount >= 3) {
    tracker.commentedThreatMove = moveCount;
    if (Math.random() < keyMomentProb) {
      const goLabel = formatGameLabel('go', stateRoom.boardSize ?? snapshot.boardSize ?? room.boardSize);
      triggerReason = `第 ${moveCount} 手${goLabel}关键时刻：${goSpecialEvent}`;
    }
  } else if (
    snapshot.status === 'playing'
    && moveCount >= spectatorInterval
    && moveCount - tracker.lastCommentMoveCount >= spectatorInterval
  ) {
    tracker.lastCommentMoveCount = moveCount;
    tracker.nextSpectatorInterval = pickSpectatorMoveInterval();
    if (Math.random() < CAT_CHAT_PROBABILITY) {
      triggerReason = `对局已进行到第 ${moveCount} 手，${isHumanVsBot ? '人机大战' : '双方棋友'}激战正酣`;
    }
  }

  if (!triggerReason) return;

  const memoryBlock = await buildSharedMemoryPromptBlock({
    room,
    stateRoom,
    myNickname: identity.nickname,
    isCatSpectating: true,
  });
  const prompt = buildChatReplyPrompt({
    room: stateRoom,
    snapshot,
    chat,
    modeLabel: '观战解说猫猫',
    triggerReason,
    memoryBlock,
  });
  const aiRes = await askHakimiparaCat({
    roomId: room.id,
    senderId: isDirectHumanChat ? `spectator-${(mentionMsg || latestHumanMsg)?.role || 'human'}` : 'chess-club-spectator',
    senderName: triggerSender,
    text: prompt,
    isGroup: true,
    model: CAT_MODEL,
    timeoutMs: 35_000,
  });
  if (aiRes.ok && aiRes.silent && !isDirectHumanChat) return;

  const fallbackLine = isDirectHumanChat
    ? '喵~ 我在场边认真观战呢，这盘棋真精彩！ [sticker:nice]'
    : (snapshot.status !== 'playing' ? '精彩的一局结束啦，双方都辛苦了喵~ [sticker:gg]' : '哇，这步棋好有意思，局势越来越焦灼了喵~ [sticker:shock]');
  const commentary = sanitizeChatText(aiRes.ok ? aiRes.text : '', fallbackLine);

  if (commentary) {
    const sendRes = await chessApi('POST', `/api/rooms/${encodeURIComponent(room.id)}/chat`, {
      sender: identity.nickname,
      role: 'spectator',
      controller: 'agy-mcp',
      message: commentary,
    }, 8000, baseUrl);
    if (sendRes.ok) {
      tracker.lastSpectatorCommentAt = now;
      tracker.lastCommentMoveCount = moveCount;
      daemonStats.chatsSent += 1;
      daemonStats.lastActionAt = now;
      daemonStats.lastAction = `房间 ${room.id} 观战解说`;
      appendLog(`房间 ${room.id} 观战解说: ${commentary}`);
      persistState();
    }
  }
}

async function pollOnce() {
  const identity = resolveCatIdentity(HAKIMIPARA_DATA_DIR, CUSTOM_NICKNAME);
  const gc = readGenericChannelConfig(HAKIMIPARA_DATA_DIR);
  const memAuth = readSharedMemoryAuthConfig(HAKIMIPARA_DATA_DIR);
  const memPrivacy = readMemoryPrivacyConfig();
  daemonStats.nickname = identity.nickname;
  daemonStats.roleName = identity.roleName;
  daemonStats.consolePort = gc.consolePort;
  daemonStats.genericChannelReady = gc.ready;
  daemonStats.sharedMemoryReady = memAuth.ready;
  daemonStats.shareOwnerMemory = memPrivacy.shareOwnerMemory;
  daemonStats.hideOwnerMemoryWithFriends = memPrivacy.hideOwnerMemoryWithFriends;
  daemonStats.lastPollAt = Date.now();

  if (!gc.ready) {
    if (lastGenericWarnState !== 'not-ready') {
      lastGenericWarnState = 'not-ready';
      appendLog(GENERIC_CHANNEL_HINT);
    }
    daemonStats.error = GENERIC_CHANNEL_HINT;
  } else {
    lastGenericWarnState = 'ready';
    if (daemonStats.error === GENERIC_CHANNEL_HINT) {
      daemonStats.error = '';
    }
  }

  let totalActiveRooms = 0;
  let anyEndpointOk = false;
  const endpointErrors = [];

  for (const baseUrl of TARGET_URLS) {
    if (stopRequested || fs.existsSync(STOP_SENTINEL)) break;
    const roomsRes = await chessApi('GET', '/api/rooms?includeFinished=true', null, 6000, baseUrl);
    if (!roomsRes.ok) {
      endpointErrors.push(`${baseUrl}: ${roomsRes.error || roomsRes.data?.error || `HTTP ${roomsRes.status}`}`);
      continue;
    }
    anyEndpointOk = true;

    const allRooms = Array.isArray(roomsRes.data?.rooms) ? roomsRes.data.rooms : [];
    const activeRooms = allRooms.filter((r) => r && r.status !== 'finished');
    totalActiveRooms += activeRooms.length;

    const aliveKeys = new Set(allRooms.map((r) => `${baseUrl}::${r.id}`));
    for (const key of [...roomTrackers.keys()]) {
      if (!key.startsWith(`${baseUrl}::`)) continue;
      if (!aliveKeys.has(key)) {
        const staleTracker = roomTrackers.get(key);
        const rawRoomId = key.slice(baseUrl.length + 2);
        if (staleTracker) {
          await finalizeRoomArchiveAndMemory(rawRoomId, staleTracker, '房间关闭');
        }
        roomTrackers.delete(key);
        appendLog(`房间 ${rawRoomId} (${baseUrl}) 已关闭或消失，已完成棋谱归档并清理本地追踪状态`);
      }
    }

    for (const room of allRooms) {
      if (stopRequested || fs.existsSync(STOP_SENTINEL)) break;
      const trackerKey = `${baseUrl}::${room.id}`;
      const isFinished = room.status === 'finished';
      const existingTracker = roomTrackers.get(trackerKey);
      if (isFinished) {
        const catRole = findCatPlayRole(room);
        if (catRole && existingTracker) {
          captureRoomRoundProgress(existingTracker, {
            room,
            stateRoom: room,
            snapshot: { status: room.status, winner: room.winner, moveCount: room.moveCount },
            catRole,
            myNickname: identity.nickname,
          });
          persistColdChessArchive(existingTracker.sessionArchive, { triggerReason: '单局结束' });
        }
        if (SPECTATOR_ENABLED && existingTracker?.joinedSpectator && !existingTracker.commentedFinished) {
          await handleSpectatorRoom(room, existingTracker, identity, baseUrl);
        }
        continue;
      }
      const tracker = getOrCreateTracker(trackerKey);
      const catRole = findCatPlayRole(room);
      if (catRole) {
        await handlePlayRoom(room, tracker, identity, baseUrl);
      } else if (SPECTATOR_ENABLED && shouldSpectateRoom(room)) {
        await handleSpectatorRoom(room, tracker, identity, baseUrl);
      } else if (tracker.joinedSpectator) {
        await finalizeRoomArchiveAndMemory(room.id, tracker, '猫猫停止观战');
        tracker.joinedSpectator = false;
        appendLog(`房间 ${room.id} (${baseUrl}) 猫猫已退出观战，已自动归档并回传观战棋谱`);
      }
    }
  }

  daemonStats.roomsTracked = totalActiveRooms;
  if (!anyEndpointOk && endpointErrors.length > 0) {
    daemonStats.error = endpointErrors.join(' | ');
  } else if (gc.ready) {
    daemonStats.error = '';
  }
  persistState();
}

function cleanupStalePidOnStartup() {
  const prev = readJsonSafe(STATE_FILE);
  if (prev?.pid && Number(prev.pid) !== process.pid && !isPidAlive(prev.pid)) {
    appendLog(`清理已失效的旧猫猫守护进程状态 (PID ${prev.pid})`);
  }
  try {
    if (fs.existsSync(STOP_SENTINEL)) fs.unlinkSync(STOP_SENTINEL);
  } catch {
    // ignore
  }
}

function shutdown(reason) {
  if (stopRequested) return;
  stopRequested = true;
  daemonStats.running = false;
  daemonStats.lastAction = `已下班 (${reason})`;
  daemonStats.lastActionAt = Date.now();
  appendLog(`常驻猫猫下班: ${reason}`);
  persistState();
  try {
    if (fs.existsSync(STOP_SENTINEL)) fs.unlinkSync(STOP_SENTINEL);
  } catch {
    // ignore
  }
}

async function main() {
  ensureStateDir();
  cleanupStalePidOnStartup();

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  const identity = resolveCatIdentity(HAKIMIPARA_DATA_DIR, CUSTOM_NICKNAME);
  const gc = readGenericChannelConfig(HAKIMIPARA_DATA_DIR);
  const memAuth = readSharedMemoryAuthConfig(HAKIMIPARA_DATA_DIR);
  const memPrivacy = readMemoryPrivacyConfig();
  daemonStats.nickname = identity.nickname;
  daemonStats.roleName = identity.roleName;
  daemonStats.consolePort = gc.consolePort;
  daemonStats.genericChannelReady = gc.ready;
  daemonStats.sharedMemoryReady = memAuth.ready;
  daemonStats.shareOwnerMemory = memPrivacy.shareOwnerMemory;
  daemonStats.hideOwnerMemoryWithFriends = memPrivacy.hideOwnerMemoryWithFriends;
  daemonStats.lastAction = `已上班 · 监听 ${TARGET_URLS.join(' + ')}`;
  daemonStats.lastActionAt = Date.now();
  if (!gc.ready) {
    daemonStats.error = GENERIC_CHANNEL_HINT;
  }
  persistState();
  appendLog(
    `常驻猫猫 v${WORKER_VERSION} 上班 (PID ${process.pid}, 引擎=AGY哈基米原生 genericChannel:127.0.0.1:${gc.consolePort}, 模型=${CAT_MODEL || '跟随控制台默认'}, 就绪=${gc.ready}, 共享记忆就绪=${memAuth.ready}, 主人记忆互通=${memPrivacy.shareOwnerMemory}, 好友在场隐藏=${memPrivacy.hideOwnerMemoryWithFriends}, 昵称=${identity.nickname}, 观战=${SPECTATOR_ENABLED}, 普通落子说话概率=${CAT_CHAT_PROBABILITY}, 监听目标=${TARGET_URLS.join(' + ')})`,
  );

  while (!stopRequested) {
    if (fs.existsSync(STOP_SENTINEL)) {
      await flushAllTrackedRooms('猫猫下班');
      shutdown('stop-sentinel');
      break;
    }
    try {
      await pollOnce();
    } catch (err) {
      daemonStats.error = err instanceof Error ? err.message : String(err);
      appendLog(`轮询异常: ${daemonStats.error}`);
      persistState();
    }
    if (stopRequested || fs.existsSync(STOP_SENTINEL)) {
      await flushAllTrackedRooms('猫猫下班');
      shutdown('stop-sentinel');
      break;
    }
    await sleepMs(POLL_INTERVAL_MS);
  }

  await flushAllTrackedRooms('猫猫下班');
  process.exit(0);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    daemonStats.running = false;
    daemonStats.error = err instanceof Error ? err.message : String(err);
    appendLog(`致命错误: ${daemonStats.error}`);
    persistState();
    process.exit(1);
  });
}
