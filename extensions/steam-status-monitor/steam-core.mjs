/**
 * Steam 状态监控核心：ID 解析、Steam API/XML 客户端与 180s 防抖游玩会话状态机 (steam-core.mjs)
 * 移植自 Maoer233/astrbot_plugin_steam_status_monitor (MIT, Copyright (c) 2025 Maoer)
 */

export const STEAM_ID64_BASE = 76561197960265728n;
export const NETWORK_FLUCTUATION_WINDOW_SEC = 180;

const PERSONA_STATE_MAP = {
  0: { label: '离线', emoji: '⚫', online: false },
  1: { label: '在线', emoji: '🟢', online: true },
  2: { label: '忙碌', emoji: '🔴', online: true },
  3: { label: '离开', emoji: '🌙', online: true },
  4: { label: '打盹', emoji: '💤', online: true },
  5: { label: '想交易', emoji: '💱', online: true },
  6: { label: '想玩游戏', emoji: '🎮', online: true },
};

export function parseSteamInput(rawInput = '') {
  const raw = String(rawInput || '').trim();
  if (!raw) return { kind: 'invalid', error: '输入不能为空' };

  // 1. Direct 17-digit SteamID64
  if (/^7656119\d{10}$/.test(raw)) {
    return { kind: 'steamid64', steamId64: raw };
  }

  // 2. Steam profile URL with SteamID64
  const profileMatch = raw.match(/steamcommunity\.com\/profiles\/(7656119\d{10})/i);
  if (profileMatch) {
    return { kind: 'steamid64', steamId64: profileMatch[1] };
  }

  // 3. Steam custom vanity URL
  const vanityUrlMatch = raw.match(/steamcommunity\.com\/id\/([A-Za-z0-9_-]{2,64})/i);
  if (vanityUrlMatch) {
    return { kind: 'vanity', vanity: vanityUrlMatch[1] };
  }

  // 4. s.team/p/xxxx or friend code numeric (5..10 digits -> AccountID32)
  if (/^\d{5,10}$/.test(raw)) {
    try {
      const id64 = (STEAM_ID64_BASE + BigInt(raw)).toString();
      if (/^7656119\d{10}$/.test(id64)) {
        return { kind: 'steamid64', steamId64: id64, fromFriendCode: raw };
      }
    } catch {}
  }

  // 5. Plain vanity handle
  if (/^[A-Za-z0-9_-]{2,64}$/.test(raw)) {
    return { kind: 'vanity', vanity: raw };
  }

  return { kind: 'invalid', error: '无法识别该 SteamID、好友码或主页链接' };
}

export function formatPersonaState(snapshot) {
  if (!snapshot) return { label: '未知', emoji: '❔', online: false, inGame: false };
  const gameName = String(snapshot.gameextrainfo || '').trim();
  const gameId = normalizeGameId(snapshot.gameid);
  if (gameId || gameName) {
    return { label: `正在游玩 ${gameName || `App ${gameId}`}`, emoji: '🎮', online: true, inGame: true };
  }
  const code = Number(snapshot.personastate) || 0;
  const info = PERSONA_STATE_MAP[code] || PERSONA_STATE_MAP[0];
  return { ...info, inGame: false };
}

export function normalizeGameId(gameid) {
  if (gameid === null || gameid === undefined) return '';
  const s = String(gameid).trim();
  if (!s || s === '0') return '';
  return s;
}

/**
 * 忠实移植 Maoer233 的纯函数游玩会话状态机：
 * idle / playing / confirming_exit / closed
 * - 同一游戏退出后进入 180 秒 confirming_exit 防抖，窗口内重连视为网络波动不重复推结束
 * - 切换到另一款游戏立即结算上一局并开启新局
 */
export function applySessionTransition(prevSession, snapshot, nowSec = Math.floor(Date.now() / 1000)) {
  const sid = String(snapshot?.steamid || prevSession?.sid || '');
  const currentGameId = normalizeGameId(snapshot?.gameid);
  const currentGameName = String(snapshot?.gameextrainfo || '').trim();
  const effectiveGameKey = currentGameId || (currentGameName ? `name:${currentGameName}` : '');
  const events = [];

  if (!prevSession || prevSession.state === 'closed') {
    if (!effectiveGameKey) return { session: prevSession || null, events };
    const opened = {
      sid,
      gameId: effectiveGameKey,
      gameName: currentGameName || `App ${currentGameId}`,
      startedAt: nowSec,
      state: 'playing',
      exitedAt: null,
      exitDeadline: null,
      closedAt: null,
    };
    events.push({ kind: 'started', session: opened });
    return { session: opened, events };
  }

  if (prevSession.state === 'playing') {
    if (effectiveGameKey === prevSession.gameId) {
      if (currentGameName && prevSession.gameName !== currentGameName) {
        return { session: { ...prevSession, gameName: currentGameName }, events };
      }
      return { session: prevSession, events };
    }
    if (!effectiveGameKey) {
      return {
        session: {
          ...prevSession,
          state: 'confirming_exit',
          exitedAt: nowSec,
          exitDeadline: nowSec + NETWORK_FLUCTUATION_WINDOW_SEC,
        },
        events,
      };
    }
    const closed = {
      ...prevSession,
      state: 'closed',
      exitedAt: nowSec,
      closedAt: nowSec,
      exitDeadline: null,
      durationMin: Math.max(0, Math.round(((nowSec - prevSession.startedAt) / 60) * 10) / 10),
    };
    const opened = {
      sid,
      gameId: effectiveGameKey,
      gameName: currentGameName || `App ${currentGameId}`,
      startedAt: nowSec,
      state: 'playing',
      exitedAt: null,
      exitDeadline: null,
      closedAt: null,
    };
    events.push({ kind: 'closed', session: closed }, { kind: 'started', session: opened });
    return { session: opened, events };
  }

  if (prevSession.state === 'confirming_exit') {
    const deadline = Number(prevSession.exitDeadline) || nowSec;
    if (effectiveGameKey === prevSession.gameId) {
      if (nowSec <= deadline) {
        const resumed = {
          ...prevSession,
          state: 'playing',
          exitedAt: null,
          exitDeadline: null,
        };
        events.push({ kind: 'fluctuation', session: resumed });
        return { session: resumed, events };
      }
      const endTs = prevSession.exitedAt || nowSec;
      const closed = {
        ...prevSession,
        state: 'closed',
        closedAt: nowSec,
        exitDeadline: null,
        durationMin: Math.max(0, Math.round(((endTs - prevSession.startedAt) / 60) * 10) / 10),
      };
      const opened = {
        sid,
        gameId: effectiveGameKey,
        gameName: currentGameName || `App ${currentGameId}`,
        startedAt: nowSec,
        state: 'playing',
        exitedAt: null,
        exitDeadline: null,
        closedAt: null,
      };
      events.push({ kind: 'closed', session: closed }, { kind: 'started', session: opened });
      return { session: opened, events };
    }
    if (!effectiveGameKey) {
      if (nowSec >= deadline) {
        const endTs = prevSession.exitedAt || nowSec;
        const closed = {
          ...prevSession,
          state: 'closed',
          closedAt: nowSec,
          exitDeadline: null,
          durationMin: Math.max(0, Math.round(((endTs - prevSession.startedAt) / 60) * 10) / 10),
        };
        events.push({ kind: 'closed', session: closed });
        return { session: closed, events };
      }
      return { session: prevSession, events };
    }
    // Switched directly to another game during confirming_exit
    const endTs = prevSession.exitedAt || nowSec;
    const closed = {
      ...prevSession,
      state: 'closed',
      closedAt: nowSec,
      exitDeadline: null,
      durationMin: Math.max(0, Math.round(((endTs - prevSession.startedAt) / 60) * 10) / 10),
    };
    const opened = {
      sid,
      gameId: effectiveGameKey,
      gameName: currentGameName || `App ${currentGameId}`,
      startedAt: nowSec,
      state: 'playing',
      exitedAt: null,
      exitDeadline: null,
      closedAt: null,
    };
    events.push({ kind: 'closed', session: closed }, { kind: 'started', session: opened });
    return { session: opened, events };
  }

  return { session: prevSession, events };
}

/**
 * 凌晨 04:00 日界线（与原版一致：00:00~03:59 计入前一天）
 */
export function resolveLogicalDayKey(tsMs = Date.now()) {
  const shifted = new Date(tsMs - 4 * 3600_000);
  const y = shifted.getFullYear();
  const m = String(shifted.getMonth() + 1).padStart(2, '0');
  const d = String(shifted.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDuration(minutes = 0) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (total < 60) return `${total} 分钟`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

function decodeXmlTag(xml, tag) {
  const re = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</${tag}>`, 'i');
  const m = xml.match(re);
  if (!m) return '';
  return String(m[1] ?? m[2] ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

export async function resolveVanityViaSteam(vanity, apiKey = '', timeoutMs = 8000) {
  const clean = String(vanity || '').trim();
  if (!clean) throw new Error('自定义 ID 不能为空');

  if (apiKey) {
    const u = `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(apiKey)}&vanityurl=${encodeURIComponent(clean)}`;
    const res = await fetch(u, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Steam ResolveVanityURL 失败 (HTTP ${res.status})`);
    const data = await res.json();
    if (data?.response?.success === 1 && data.response.steamid) {
      return String(data.response.steamid);
    }
    throw new Error(`未找到 Steam 自定义 ID「${clean}」`);
  }

  // Fallback: public Steam Community XML profile
  const xmlUrl = `https://steamcommunity.com/id/${encodeURIComponent(clean)}/?xml=1`;
  const res = await fetch(xmlUrl, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Steam 公开主页查询失败 (HTTP ${res.status})`);
  const xml = await res.text();
  const id64 = decodeXmlTag(xml, 'steamID64');
  if (!/^7656119\d{10}$/.test(id64)) {
    throw new Error(`未找到 Steam 自定义 ID「${clean}」，可尝试直接输入 17 位 SteamID64 或 8 位好友码`);
  }
  return id64;
}

async function fetchPublicXmlSummary(steamId64, timeoutMs = 8000) {
  const url = `https://steamcommunity.com/profiles/${encodeURIComponent(steamId64)}/?xml=1`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Steam 公开主页请求失败 (HTTP ${res.status})`);
  const xml = await res.text();
  const parsedId = decodeXmlTag(xml, 'steamID64');
  if (!parsedId) throw new Error(`SteamID ${steamId64} 不存在或主页不可访问`);
  const personaName = decodeXmlTag(xml, 'steamID') || steamId64;
  const onlineState = decodeXmlTag(xml, 'onlineState').toLowerCase();
  const inGameName = decodeXmlTag(xml, 'gameName');
  const gameLink = decodeXmlTag(xml, 'gameLink');
  const appIdMatch = gameLink.match(/\/app\/(\d+)/);
  const avatar = decodeXmlTag(xml, 'avatarMedium');
  const personaState = onlineState === 'in-game' ? 1 : (onlineState === 'online' ? 1 : 0);
  return {
    steamid: parsedId,
    personaname: personaName,
    personastate: personaState,
    gameid: appIdMatch ? appIdMatch[1] : (inGameName ? 'xml' : ''),
    gameextrainfo: inGameName,
    avatar,
    profileurl: `https://steamcommunity.com/profiles/${parsedId}/`,
    source: 'public-xml',
  };
}

/**
 * 批量拉取最多 100 个 SteamID 的实时状态（与原版批量防 429 策略一致）。
 */
export async function fetchPlayerSummaries(steamIds = [], apiKey = '', timeoutMs = 10000) {
  const uniqueIds = [...new Set(steamIds.map((s) => String(s || '').trim()).filter((s) => /^7656119\d{10}$/.test(s)))];
  if (!uniqueIds.length) return [];

  if (apiKey) {
    const out = [];
    for (let i = 0; i < uniqueIds.length; i += 100) {
      const batch = uniqueIds.slice(i, i + 100);
      const url = `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(apiKey)}&steamids=${encodeURIComponent(batch.join(','))}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        throw new Error(`Steam GetPlayerSummaries 失败 (HTTP ${res.status})`);
      }
      const data = await res.json();
      const players = Array.isArray(data?.response?.players) ? data.response.players : [];
      for (const p of players) {
        out.push({
          steamid: String(p.steamid || ''),
          personaname: String(p.personaname || p.steamid || ''),
          personastate: Number(p.personastate) || 0,
          gameid: normalizeGameId(p.gameid),
          gameextrainfo: String(p.gameextrainfo || '').trim(),
          lastlogoff: Number(p.lastlogoff) || 0,
          avatar: String(p.avatarmedium || p.avatar || ''),
          profileurl: String(p.profileurl || `https://steamcommunity.com/profiles/${p.steamid}/`),
          source: 'steam-web-api',
        });
      }
    }
    return out;
  }

  // Fallback without API key (capped to 10 concurrent to stay polite)
  const limited = uniqueIds.slice(0, 10);
  const results = await Promise.allSettled(limited.map((id) => fetchPublicXmlSummary(id, timeoutMs)));
  return results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
}

export async function fetchRecentlyPlayedGames(steamId64, apiKey = '', timeoutMs = 9000) {
  if (!apiKey) {
    throw new Error('查询近两周游玩记录需要配置 Steam Web API Key（可在控制台扩展设置中填写）');
  }
  const url = `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${encodeURIComponent(apiKey)}&steamid=${encodeURIComponent(steamId64)}&count=10`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Steam GetRecentlyPlayedGames 失败 (HTTP ${res.status})`);
  const data = await res.json();
  const games = Array.isArray(data?.response?.games) ? data.response.games : [];
  return games.map((g) => ({
    appid: String(g.appid || ''),
    name: String(g.name || `App ${g.appid}`),
    playtime2WeeksMin: Number(g.playtime_2weeks) || 0,
    playtimeForeverMin: Number(g.playtime_forever) || 0,
  }));
}
