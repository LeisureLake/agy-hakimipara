import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EMPTY,
  BLACK,
  WHITE,
  createBoard,
  inBounds,
  formatCoord,
  parseCoord,
  checkWin,
  isBoardFull,
  checkForbiddenBlack,
  computeAiMove,
  pickCatLine,
  difficultyLabel,
} from './engine.mjs';
import { renderBoardPng } from './board-png.mjs';

const meta = JSON.parse(readFileSync(new URL('./extension.json', import.meta.url), 'utf8'));
const cacheDir = fileURLToPath(new URL('./.hakimi-cache/', import.meta.url));
const statsFile = join(cacheDir, 'stats.json');

const DEFAULT_GITHUB_WEB_URL = 'https://seele1018149-max.github.io/gemini-gomoku';

const settingsSchema = [
  { key: 'defaultDifficulty', label: '默认 AI 难度', type: 'select', default: 'normal', options: [
    { value: 'easy', label: '放水陪玩（简单）' },
    { value: 'normal', label: '正常切磋（普通）' },
    { value: 'hard', label: '认真屠杀（困难）' },
  ] },
  { key: 'defaultForbidden', label: '默认开启黑棋禁手', type: 'boolean', default: false },
  { key: 'bareCoordMove', label: '对局中允许直接发坐标落子（如 H8，无需斜杠）', type: 'boolean', default: true },
  { key: 'webMode', label: '网页对战模式（/五子棋 网页）', type: 'select', default: 'github', options: [
    { value: 'github', label: 'GitHub Pages 在线版（默认 · 零配置即用）' },
    { value: 'tunnel', label: '自建本地服务 + 内网穿透（需自行部署 server.mjs 并配好穿透后使用）' },
  ] },
  { key: 'githubWebUrl', label: 'GitHub Pages 在线版地址（默认模式生效，可填自建静态站地址）', type: 'string', default: DEFAULT_GITHUB_WEB_URL },
  { key: 'tunnelPublicUrl', label: '内网穿透公网地址（仅「自建内网穿透」模式必填，如 https://xxx:端口，需自行配置 SakuraFrp/cpolar 等）', type: 'string', default: '' },
  { key: 'webServerUrl', label: '本地网页后端地址（仅「自建内网穿透」模式需要，需自行启动 server.mjs）', type: 'string', default: 'http://127.0.0.1:3188' },
  { key: 'obFallback', label: '私聊/降级启用本机 OneBot HTTP 发棋盘图', type: 'boolean', default: true },
  { key: 'obPort', label: '本机 OneBot HTTP 端口（如 3002）', type: 'number', default: 3002 },
  { key: 'obToken', label: '本机 OneBot HTTP 鉴权令牌（私聊发图用，可选）', type: 'password', default: '' },
];

function readSettings(ctx) {
  const out = {};
  for (const item of settingsSchema) {
    const v = ctx?.config?.[item.key];
    if (item.type === 'boolean') out[item.key] = v == null ? item.default : [true, 'true', 1, '1'].includes(v);
    else if (item.type === 'number') out[item.key] = v == null || v === '' || !Number.isFinite(Number(v)) ? item.default : Number(v);
    else out[item.key] = String(v ?? item.default).trim();
  }
  return out;
}

// Active games keyed by sessionKey (one board per group/private chat)
const games = new Map();
const GAME_IDLE_MS = 30 * 60_000;

function cleanupExpiredGames() {
  const now = Date.now();
  for (const [k, g] of games) {
    if (now - g.updatedAt > GAME_IDLE_MS) games.delete(k);
  }
}

async function loadStats() {
  try {
    return JSON.parse(await readFile(statsFile, 'utf8'));
  } catch {
    return {};
  }
}

async function recordStats(userId, userName, result) {
  // result: 'win' | 'lose' | 'draw' (from player's perspective vs Cat)
  if (!userId) return;
  try {
    await mkdir(cacheDir, { recursive: true });
    const all = await loadStats();
    const key = String(userId);
    const cur = all[key] || { name: userName || key, win: 0, lose: 0, draw: 0 };
    if (userName) cur.name = userName;
    if (result === 'win') cur.win += 1;
    else if (result === 'lose') cur.lose += 1;
    else if (result === 'draw') cur.draw += 1;
    all[key] = cur;
    const tmp = statsFile + '.tmp';
    await writeFile(tmp, JSON.stringify(all, null, 2), 'utf8');
    await rename(tmp, statsFile);
  } catch {}
}

async function sendBoardImage(ctx, cfg, game) {
  const png = renderBoardPng({
    board: game.board,
    moves: game.moves,
    winLine: game.winLine,
    turn: game.turn,
    winner: game.winner,
    mode: game.mode,
    difficulty: game.difficulty,
  });

  // 1. Prefer Hakimipara v5.0+ native ctx.sendGroupImage
  if (typeof ctx.sendGroupImage === 'function' && ctx.kind === 'group') {
    try {
      const ok = await ctx.sendGroupImage(png);
      if (ok) return true;
    } catch {}
  }

  // 2. Fallback to loopback OneBot HTTP (supports private chat too)
  if (cfg.obFallback && cfg.obPort > 0 && /^\d+$/.test(String(ctx.id || ''))) {
    const endpoint = ctx.kind === 'group' ? '/send_group_msg' : '/send_private_msg';
    const body = ctx.kind === 'group'
      ? { group_id: Number(ctx.id), message: [{ type: 'image', data: { file: `base64://${png.toString('base64')}` } }] }
      : { user_id: Number(ctx.id), message: [{ type: 'image', data: { file: `base64://${png.toString('base64')}` } }] };
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (cfg.obToken) headers.Authorization = `Bearer ${cfg.obToken}`;
    try {
      const res = await fetch(`http://127.0.0.1:${cfg.obPort}${endpoint}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        if (j && j.retcode === 0) return true;
      }
    } catch {}
  }
  return false;
}

function senderLabel(ctx) {
  return String(ctx.senderName || ctx.nickname || ctx.userName || ctx.userId || '棋友').trim();
}

function parseStartArgs(rawArgs, cfg) {
  const s = String(rawArgs || '').trim();
  const mode = /双人|pvp|对战|好友/i.test(s) ? 'pvp' : 'ai';
  let difficulty = cfg.defaultDifficulty || 'normal';
  if (/简单|放水|easy|萌新/i.test(s)) difficulty = 'easy';
  else if (/困难|地狱|认真|屠杀|hard/i.test(s)) difficulty = 'hard';
  else if (/普通|正常|normal/i.test(s)) difficulty = 'normal';
  const aiFirst = /后手|猫先|白棋|执白/i.test(s);
  const forbidden = /禁手/.test(s) ? !/无禁手|关禁手/.test(s) : Boolean(cfg.defaultForbidden);
  const wantsWeb = /网页|链接|房间|web|url/i.test(s);
  return { mode, difficulty, aiFirst, forbidden, wantsWeb };
}

function buildStaticWebUrl(baseUrl, opts) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  const u = new URL(base.endsWith('.html') ? base : `${base}/`);
  if (opts.mode === 'pvp') {
    const rid = Math.random().toString(36).slice(2, 7) + Math.random().toString(36).slice(2, 7);
    u.searchParams.set('room', rid);
    if (opts.forbidden) u.searchParams.set('forbidden', '1');
    return { roomId: rid, url: u.toString(), isStatic: true };
  }
  u.searchParams.set('mode', 'ai');
  u.searchParams.set('diff', opts.difficulty);
  if (opts.aiFirst) u.searchParams.set('side', '2');
  if (opts.forbidden) u.searchParams.set('forbidden', '1');
  return { roomId: 'ai', url: u.toString(), isStatic: true };
}

async function createWebRoom(ctx, cfg, opts) {
  const mode = String(cfg.webMode || 'github').trim().toLowerCase();
  // Default: GitHub Pages static online edition (zero local setup required)
  if (mode !== 'tunnel') {
    const ghUrl = String(cfg.githubWebUrl || DEFAULT_GITHUB_WEB_URL).trim() || DEFAULT_GITHUB_WEB_URL;
    return buildStaticWebUrl(ghUrl, opts);
  }

  // Manual Tunnel mode: requires user's own local server.mjs + FRP/tunnel public URL
  const pub = String(cfg.tunnelPublicUrl || ctx?.config?.publicWebUrl || '').trim().replace(/\/+$/, '');
  if (!pub) {
    throw new Error('未填写「内网穿透公网地址」。请先自行启动本地 server.mjs 并配置好 SakuraFrp / cpolar 等内网穿透后填入公网地址，或在插件设置中切回默认的「GitHub Pages 在线版」');
  }
  const base = String(cfg.webServerUrl || 'http://127.0.0.1:3188').replace(/\/+$/, '');
  const payload = {
    mode: opts.mode,
    difficulty: opts.difficulty,
    playerColor: opts.aiFirst ? WHITE : BLACK,
    forbidden: opts.forbidden,
    creatorName: senderLabel(ctx),
    qqGroupId: ctx.kind === 'group' ? String(ctx.id) : null,
    qqUserId: ctx.kind === 'private' ? String(ctx.userId) : null,
  };
  let res;
  try {
    res = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000),
    });
  } catch (e) {
    throw new Error(`无法连接本地五子棋后端 (${base})：${e.message}。自建内网穿透模式需先自行运行 node server.mjs 并开启穿透；不想自建可在插件设置切回默认的 GitHub Pages 在线版`);
  }
  if (!res.ok) throw new Error(`本地后端返回 HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.ok || !data?.roomId) throw new Error(data?.error || '创建房间失败');
  const url = `${pub}/room/${data.roomId}`;
  return { roomId: data.roomId, url, isStatic: false };
}

async function startGame(ctx, rawArgs) {
  cleanupExpiredGames();
  const cfg = readSettings(ctx);
  const opts = parseStartArgs(rawArgs, cfg);

  if (opts.wantsWeb) {
    try {
      const { roomId, url, isStatic } = await createWebRoom(ctx, cfg, opts);
      const modeDesc = opts.mode === 'pvp'
        ? '好友联机双人房'
        : `人机对战（${difficultyLabel(opts.difficulty)}${opts.aiFirst ? ' · 猫先手' : ''}）`;
      const tail = isStatic
        ? (opts.mode === 'pvp'
          ? '（GitHub 在线版：首位打开执黑、第二位执白，多余人自动观战；若需国内免梯直连可在插件设置切换自建内网穿透模式）'
          : '（GitHub 在线版：点开链接即可和猫猫下棋，支持 30 秒倒计时、认输、求和、悔棋）')
        : '（自建内网穿透模式：国内直连实时对战，对局结束自动把终局高清棋盘战报发回这里哦喵~）';
      return `🎮 Gemini 猫猫五子棋网页房间已开好！\n模式：${modeDesc}${opts.forbidden ? ' · 含黑棋禁手' : ''}${opts.mode === 'pvp' ? `\n房间号：${roomId}` : ''}\n点开即玩：${url}\n${tail}`;
    } catch (e) {
      return `⚠️ 网页房间启动失败：${e.message}\n提示：直接发「/五子棋」也可以在 QQ 群内零配置玩高清棋盘图版！`;
    }
  }

  const key = ctx.sessionKey;
  const game = {
    mode: opts.mode,
    difficulty: opts.difficulty,
    forbidden: opts.forbidden,
    board: createBoard(),
    moves: [],
    turn: BLACK,
    winner: 0,
    winLine: null,
    aiColor: opts.mode === 'ai' ? (opts.aiFirst ? BLACK : WHITE) : 0,
    players: {
      1: opts.mode === 'ai'
        ? (opts.aiFirst ? { uid: 'AI', name: 'Gemini 猫猫' } : { uid: String(ctx.userId), name: senderLabel(ctx) })
        : { uid: String(ctx.userId), name: senderLabel(ctx) },
      2: opts.mode === 'ai'
        ? (opts.aiFirst ? { uid: String(ctx.userId), name: senderLabel(ctx) } : { uid: 'AI', name: 'Gemini 猫猫' })
        : null,
    },
    updatedAt: Date.now(),
  };

  let openingLine = opts.mode === 'ai' ? pickCatLine(`start_${opts.difficulty}`) : pickCatLine('pvp_start');
  if (game.mode === 'ai' && game.aiColor === BLACK) {
    const ai = computeAiMove(game.board, BLACK, game.difficulty, { forbidden: game.forbidden });
    if (ai) {
      game.board[ai.r][ai.c] = BLACK;
      game.moves.push({ r: ai.r, c: ai.c, color: BLACK, coord: ai.coord, by: 'Gemini 猫猫' });
      game.turn = WHITE;
      openingLine = `星芒猫先手落子 ${ai.coord} 啦！轮到你执白接招喵~`;
    }
  }

  games.set(key, game);
  const imgSent = await sendBoardImage(ctx, cfg, game);

  const ruleHint = `${game.mode === 'ai' ? `人机 · ${difficultyLabel(game.difficulty)}` : '群友双人对战'}${game.forbidden ? ' · 黑棋禁手' : ''}`;
  const moveHint = cfg.bareCoordMove ? '直接发坐标（如 H8）即可落子' : '发 /落子 H8 即可落子';
  return `${openingLine}\n[${ruleHint}] ${moveHint}｜支持 /悔棋 /认输 /棋盘${imgSent ? '' : '\n（提示：当前会话未配置发图通道，棋盘图未送达）'}`;
}

async function handleMove(ctx, coordStr) {
  cleanupExpiredGames();
  const cfg = readSettings(ctx);
  const key = ctx.sessionKey;
  const game = games.get(key);
  if (!game) return '当前没有进行中的五子棋，发 /五子棋 即可开局喵~';

  const parsed = parseCoord(coordStr);
  if (!parsed) return '坐标格式不对哦，请发类似 H8（列 A-O，行 1-15）~';
  const { r, c, coord } = parsed;

  if (!inBounds(r, c)) return '坐标超出棋盘范围啦（A1~O15）~';
  if (game.board[r][c] !== EMPTY) return `${coord} 已经有棋子啦，换个空位吧喵~`;

  const uid = String(ctx.userId || '');
  const uname = senderLabel(ctx);
  const curColor = game.turn;

  // Player seat checks
  if (game.mode === 'ai') {
    const humanColor = game.aiColor === BLACK ? WHITE : BLACK;
    if (curColor !== humanColor) return '稍等一下，现在轮到猫猫落子哦~';
    // Allow anyone in group to co-op or restrict to starter? Keep starter priority unless starter hasn't moved
    if (game.players[humanColor]?.uid && game.players[humanColor].uid !== uid && !ctx.isOwner) {
      return `这盘棋正在由 ${game.players[humanColor].name} 对战星芒猫哦~ 等这局结束或发 /五子棋 重开一局吧！`;
    }
  } else {
    // PvP mode: first white move claims White seat!
    if (curColor === WHITE && !game.players[WHITE]) {
      if (game.players[BLACK]?.uid === uid) {
        return '你是黑棋哦，等另一位群友发坐标加入白棋吧~';
      }
      game.players[WHITE] = { uid, name: uname };
    }
    const seat = game.players[curColor];
    if (seat && seat.uid && seat.uid !== uid) {
      return `现在轮到${curColor === BLACK ? '黑棋' : '白棋'}（${seat.name}）落子哦~`;
    }
  }

  if (game.forbidden && curColor === BLACK) {
    const fb = checkForbiddenBlack(game.board, r, c);
    if (fb) return `⚠️ 触发黑棋${fb}，不能落在 ${coord}，请换个位置！`;
  }

  game.board[r][c] = curColor;
  game.moves.push({ r, c, color: curColor, coord, by: uname });
  game.updatedAt = Date.now();

  const winLine = checkWin(game.board, r, c, curColor);
  if (winLine) {
    game.winner = curColor;
    game.winLine = winLine;
    await sendBoardImage(ctx, cfg, game);
    games.delete(key);
    if (game.mode === 'ai') {
      await recordStats(uid, uname, 'win');
      return `🎉 ${uname} 第 ${game.moves.length} 手落子 ${coord} 五连获胜！\n${pickCatLine('lose')}`;
    }
    return `🎉 五连绝杀！恭喜 ${uname}（${curColor === BLACK ? '黑棋' : '白棋'}）第 ${game.moves.length} 手落子 ${coord} 获胜喵~`;
  }

  if (isBoardFull(game.board)) {
    game.winner = 3;
    await sendBoardImage(ctx, cfg, game);
    games.delete(key);
    if (game.mode === 'ai') await recordStats(uid, uname, 'draw');
    return `🤝 棋盘下满，握手言和！${pickCatLine('draw')}`;
  }

  game.turn = curColor === BLACK ? WHITE : BLACK;

  // AI move
  if (game.mode === 'ai' && game.turn === game.aiColor) {
    const ai = computeAiMove(game.board, game.aiColor, game.difficulty, { forbidden: game.forbidden });
    if (ai) {
      game.board[ai.r][ai.c] = game.aiColor;
      game.moves.push({ r: ai.r, c: ai.c, color: game.aiColor, coord: ai.coord, by: 'Gemini 猫猫' });
      const aiWin = checkWin(game.board, ai.r, ai.c, game.aiColor);
      if (aiWin) {
        game.winner = game.aiColor;
        game.winLine = aiWin;
        await sendBoardImage(ctx, cfg, game);
        games.delete(key);
        await recordStats(uid, uname, 'lose');
        return `😼 星芒猫第 ${game.moves.length} 手落子 ${ai.coord} 五连获胜！\n${pickCatLine('win')}`;
      }
      if (isBoardFull(game.board)) {
        game.winner = 3;
        await sendBoardImage(ctx, cfg, game);
        games.delete(key);
        await recordStats(uid, uname, 'draw');
        return `🤝 棋盘下满平局！${pickCatLine('draw')}`;
      }
      game.turn = game.aiColor === BLACK ? WHITE : BLACK;
      await sendBoardImage(ctx, cfg, game);
      return `你下 ${coord}，星芒猫落子 ${ai.coord}（第 ${game.moves.length} 手）\n${pickCatLine(ai.tag)}`;
    }
  }

  // PvP move
  await sendBoardImage(ctx, cfg, game);
  const nextSeat = game.players[game.turn];
  const nextDesc = nextSeat ? `${nextSeat.name}（${game.turn === BLACK ? '黑棋' : '白棋'}）` : '任意群友（执白加入）';
  return `${uname} 落子 ${coord}（第 ${game.moves.length} 手），轮到 ${nextDesc} 落子~`;
}

async function handleUndo(ctx) {
  const cfg = readSettings(ctx);
  const game = games.get(ctx.sessionKey);
  if (!game || !game.moves.length) return '当前没有可以悔棋的步数哦~';
  const steps = game.mode === 'ai' ? Math.min(2, game.moves.length) : 1;
  for (let i = 0; i < steps; i++) {
    const last = game.moves.pop();
    if (last) {
      game.board[last.r][last.c] = EMPTY;
      game.turn = last.color;
    }
  }
  game.updatedAt = Date.now();
  await sendBoardImage(ctx, cfg, game);
  return `${pickCatLine('undo')}（已退回至第 ${game.moves.length} 手）`;
}

async function handleSurrender(ctx) {
  const game = games.get(ctx.sessionKey);
  if (!game) return '当前没有进行中的五子棋哦~';
  const uid = String(ctx.userId || '');
  const uname = senderLabel(ctx);
  games.delete(ctx.sessionKey);
  if (game.mode === 'ai') {
    await recordStats(uid, uname, 'lose');
    return `🏳️ ${uname} 投子认负（共 ${game.moves.length} 手）。${pickCatLine('surrender')}`;
  }
  return `🏳️ ${uname} 认输了，本局双人五子棋结束！`;
}

async function handleShowBoard(ctx) {
  const cfg = readSettings(ctx);
  const game = games.get(ctx.sessionKey);
  if (!game) return '当前没有进行中的五子棋，发 /五子棋 开一局吧喵~';
  await sendBoardImage(ctx, cfg, game);
  const last = game.moves[game.moves.length - 1];
  return `当前第 ${game.moves.length} 手${last ? `（上一手：${last.coord}）` : ''}，轮到 ${game.turn === BLACK ? '黑棋' : '白棋'} 落子~`;
}

async function handleLeaderboard() {
  const all = await loadStats();
  const rows = Object.values(all)
    .map((r) => ({ ...r, total: (r.win || 0) + (r.lose || 0) + (r.draw || 0) }))
    .filter((r) => r.total > 0)
    .sort((a, b) => (b.win - a.win) || (a.lose - b.lose))
    .slice(0, 10);
  if (!rows.length) return '还没有人跟星芒猫分出胜负呢，发 /五子棋 来当第一个挑战者吧喵~';
  const lines = rows.map((r, i) => `${i + 1}. ${r.name}：${r.win}胜 ${r.lose}负 ${r.draw}平`);
  return `🏆 猫猫五子棋人机战绩榜\n${lines.join('\n')}`;
}

const HELP_TEXT = [
  '🎮 哈基米·猫猫五子棋玩法',
  '• /五子棋 [简单|普通|困难] [后手] [禁手] — 和猫猫下高清棋盘图五子棋',
  '• /五子棋 双人 — 群友双人对战（猫猫当裁判画图）',
  '• /五子棋 网页 [简单|普通|困难|双人] — 生成可视化网页对战房间链接',
  '• 对局中直接发坐标（如 H8）或 /落子 H8 落子',
  '• /悔棋 · /认输 · /棋盘 · /五子棋排行',
].join('\n');

const BARE_COORD_RE = /^(?:[A-Oa-o]\s*(?:1[0-5]|[1-9])|(?:1[0-5]|[1-9])\s*[A-Oa-o])$/;

export default {
  ...meta,
  id: 'gemini-gomoku',
  version: '1.0.0',
  settings: settingsSchema,
  commands: {
    '/五子棋': async (ctx) => {
      const arg = String(ctx.args ?? '').trim();
      if (/^(?:help|帮助|\?)$/i.test(arg)) return HELP_TEXT;
      return startGame(ctx, arg);
    },
    '/下棋': async (ctx) => startGame(ctx, ctx.args),
    '/落子': async (ctx) => handleMove(ctx, ctx.args),
    '/悔棋': async (ctx) => handleUndo(ctx),
    '/认输': async (ctx) => handleSurrender(ctx),
    '/棋盘': async (ctx) => handleShowBoard(ctx),
    '/五子棋排行': async () => handleLeaderboard(),
    '/五子棋帮助': async () => HELP_TEXT,
  },
  actions: {
    checkWebServer: {
      label: '检测当前网页对战模式状态',
      async run({ config }) {
        const cfg = readSettings({ config });
        if (cfg.webMode !== 'tunnel') {
          return {
            ok: true,
            message: `当前为默认的「GitHub Pages 在线版」模式（零配置即用），目标地址：${cfg.githubWebUrl || DEFAULT_GITHUB_WEB_URL}。如需国内免梯直连，请自行运行 server.mjs 并配好内网穿透后切为自建模式。`,
          };
        }
        const base = String(cfg.webServerUrl || 'http://127.0.0.1:3188').replace(/\/+$/, '');
        try {
          const r = await fetch(`${base}/api/info`, { signal: AbortSignal.timeout(3000) });
          const j = await r.json();
          return {
            ok: Boolean(j?.ok),
            message: j?.ok
              ? `自建后端在线 (${base})，公网穿透地址：${cfg.tunnelPublicUrl || '（未填，请先填写！）'}，当前房间数：${j.activeRooms}，本地语音：${j.ttsReady ? '就绪' : '未连'}`
              : '自建网页后端响应异常',
          };
        } catch (e) {
          return { ok: false, message: `无法连接本地网页后端 (${base})：${e.message}（请先自行运行 node server.mjs）` };
        }
      },
    },
  },
  hooks: {
    async onMessage(ctx) {
      const cfg = readSettings(ctx);
      if (!cfg.bareCoordMove) return {};
      const text = String(ctx.text || '').trim();
      if (!text || text.startsWith('/')) return {};
      if (!games.has(ctx.sessionKey)) return {};
      if (!BARE_COORD_RE.test(text)) return {};
      const reply = await handleMove(ctx, text);
      return { block: true, reply };
    },
  },
};
