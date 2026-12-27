import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SANDBOX_HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const STORE_FILE = path.join(SANDBOX_HOME, 'group-duel-state.json');
const LUCK_STORE_FILE = path.join(SANDBOX_HOME, 'daily-luck-state.json');
const BAN_STORE_FILE = path.join(SANDBOX_HOME, 'group-ban-state.json');

function resolveDataStateDir() {
  if (path.basename(SANDBOX_HOME) === 'plugin-sandbox-home') {
    return path.dirname(SANDBOX_HOME);
  }
  let cur = __dirname;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'state');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(__dirname, '..', 'state');
}

const DATA_STATE_DIR = resolveDataStateDir();
const DATA_ROOT_DIR = path.dirname(DATA_STATE_DIR);
const EXTENSIONS_DIR = path.join(DATA_ROOT_DIR, 'extensions');
const BRIDGE_CONFIG_FILE = path.join(DATA_ROOT_DIR, 'config.json');

function resolveRenderScript() {
  const bundled = path.join(__dirname, 'assets', 'render_duel_card.py');
  if (fs.existsSync(bundled)) return bundled;
  return path.join(DATA_ROOT_DIR, 'assets', 'duel', 'render_duel_card.py');
}

const DEFAULT_MAX_HP = 4;
const DEFAULT_MIN_STAKE = 5;
const DEFAULT_MAX_STAKE = 20;
const DEFAULT_STAKE = 10;
const HARD_MIN_STAKE = 1;
const HARD_MAX_STAKE = 500;
const MAX_ITEMS = 3;
const CHALLENGE_TIMEOUT_MS = 60_000;
const DEFAULT_TURN_TIMEOUT_SEC = 120;
const CANCEL_REQUEST_TIMEOUT_MS = 30_000;
const MIN_LUCK_SCORE = -100;
const MAX_LUCK_SCORE = 100;
const DEFAULT_STANDALONE_POINTS = 100;
const MAX_STANDALONE_POINTS = 9999;
const DEBT_COMEBACK_BONUS = 3;
const LUCK_DETECT_TTL_MS = 15_000;
const BOT_META_TTL_MS = 30_000;

// 每个群的内存自动超时定时器（重启后仍有 cleanupStaleMatch 磁盘兜底）
const activeTimers = new Map();
let luckDetectCache = { checkedAt: 0, available: false };
let botMetaCache = { checkedAt: 0, selfIds: new Set(), nameHints: ['猫猫', '小猫'] };
let identityMapCache = { checkedAt: 0, wxToQq: new Map() };

function loadCrossPlatformIdentityMap() {
  const now = Date.now();
  if (identityMapCache.checkedAt > 0 && (now - identityMapCache.checkedAt) < LUCK_DETECT_TTL_MS) {
    return identityMapCache.wxToQq;
  }
  const wxToQq = new Map();
  const cfg = readJsonSafe(BRIDGE_CONFIG_FILE) || {};
  const idMapRaw = readJsonSafe(path.join(DATA_STATE_DIR, 'wechat-id-map.json')) || {};
  const idEntries = (idMapRaw.entries && typeof idMapRaw.entries === 'object') ? idMapRaw.entries : idMapRaw;

  const collectWxTokens = (rawRef) => {
    const clean = String(rawRef ?? '').trim().replace(/^wechat:(?:private:)?/i, '').replace(/^private:/i, '').trim();
    const out = new Set();
    if (!clean) return out;
    out.add(clean);
    out.add(clean.toLowerCase());
    if (idEntries && typeof idEntries === 'object') {
      for (const [k, entry] of Object.entries(idEntries)) {
        if (!entry || typeof entry !== 'object' || entry.is_group === true || String(k).startsWith('g:')) continue;
        const cands = [entry.id, entry.wxid, entry.wechatId, entry.key, entry.raw_id, entry.rawId]
          .map((v) => String(v ?? '').trim())
          .filter(Boolean);
        if (cands.some((c) => c === clean || c.toLowerCase() === clean.toLowerCase())) {
          for (const c of cands) {
            out.add(c);
            out.add(c.toLowerCase());
          }
        }
      }
    }
    return out;
  };

  const bind = (qqRaw, wxRaw) => {
    const qq = String(qqRaw ?? '').trim().replace(/^qq:(?:private:)?/i, '').replace(/^private:/i, '').trim();
    if (!/^\d{4,20}$/.test(qq)) return;
    for (const tok of collectWxTokens(wxRaw)) {
      if (!wxToQq.has(tok)) wxToQq.set(tok, qq);
    }
  };

  if (cfg.ownerQQ && cfg.wechat?.ownerWechatId) {
    bind(cfg.ownerQQ, cfg.wechat.ownerWechatId);
  }
  if (Array.isArray(cfg.socialV2?.identityLinks)) {
    for (const link of cfg.socialV2.identityLinks) {
      if (link && link.enabled !== false) bind(link.qq ?? link.qqId, link.wechat ?? link.wechatId ?? link.wx);
    }
  }
  if (Array.isArray(cfg.socialV2?.memoryV2?.linkedGroups)) {
    for (const grp of cfg.socialV2.memoryV2.linkedGroups) {
      if (!grp || grp.enabled === false || !Array.isArray(grp.memberAliases)) continue;
      for (const a of grp.memberAliases) {
        if (a && a.qqUserId && a.wxUserId) bind(a.qqUserId, a.wxUserId);
      }
    }
  }
  identityMapCache = { checkedAt: now, wxToQq };
  return wxToQq;
}

function resolveCanonicalUserKey(sessionKey, userId, config = null) {
  const platform = detectPlatform(sessionKey);
  const uid = String(userId ?? '').trim();
  if (!uid) return `${platform}:`;
  if (config?.syncCrossPlatformIdentity !== false && platform === 'wechat') {
    const wxToQq = loadCrossPlatformIdentityMap();
    const qqUid = wxToQq.get(uid) || wxToQq.get(uid.toLowerCase());
    if (qqUid) return `qq:${qqUid}`;
  }
  return `${platform}:${uid}`;
}

const ITEMS = Object.freeze({
  drink: { code: 'drink', name: '饮料', icon: '🍺', desc: '退掉并丢弃枪膛最前面这 1 发子弹（不放回），同时公开它是实弹还是空弹' },
  saw: { code: 'saw', name: '锯子', icon: '🪚', desc: '锯短枪管，使本发实弹伤害变为 2 血（不可叠加，开完这一枪失效）' },
  cuffs: { code: 'cuffs', name: '手铐', icon: '⛓️', desc: '铐住对手，跳过对方下一回合让你连动（不能连铐）' },
  cig: { code: 'cig', name: '华子', icon: '🚬', desc: '立刻回复 1 点血量（不超过血量上限）' },
  inverter: { code: 'inverter', name: '逆转', icon: '🔄', desc: '把枪膛最前面这 1 发子弹的属性反转（实弹↔空弹，战局不泄露结果）' },
});
const ITEM_KEYS = Object.keys(ITEMS);

const ITEM_ALIASES = new Map([
  ['饮料', 'drink'],
  ['锯子', 'saw'],
  ['手铐', 'cuffs'],
  ['华子', 'cig'],
  ['逆转', 'inverter'],
]);

const LUCK_TIERS = [
  { min: -100, max: -100, label: '地心非酋' },
  { min: -99, max: -51, label: '破产' },
  { min: -50, max: -21, label: '血亏' },
  { min: -20, max: -1, label: '欠运' },
  { min: 0, max: 0, label: '非酋' },
  { min: 1, max: 15, label: '极凶' },
  { min: 16, max: 30, label: '凶' },
  { min: 31, max: 45, label: '小凶' },
  { min: 46, max: 60, label: '正常' },
  { min: 61, max: 75, label: '吉' },
  { min: 76, max: 90, label: '大吉' },
  { min: 91, max: 99, label: '欧皇' },
  { min: 100, max: 100, label: '天选欧皇' },
];

function getBeijingDateKey(nowMs = Date.now()) {
  const shifted = new Date(nowMs + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function detectPlatform(sessionKey) {
  return String(sessionKey || '').toLowerCase().startsWith('wechat:') ? 'wechat' : 'qq';
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function readJsonStrict(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, data: null };
    throw err;
  }
  return { exists: true, data: JSON.parse(raw.replace(/^\uFEFF/, '')) };
}

function writeJsonAtomic(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

/**
 * 轻量缓存检测今日人品（daily-luck）插件是否已安装且启用。
 * 已安装时仅每 15 秒校验一次，热路径零额外磁盘 I/O。
 */
function isDailyLuckInstalled({ bypassCache = false } = {}) {
  const now = Date.now();
  const skipCache = bypassCache || process.env.GROUP_DUEL_NO_DETECT_CACHE === '1';
  if (!skipCache && luckDetectCache.checkedAt > 0 && (now - luckDetectCache.checkedAt) < LUCK_DETECT_TTL_MS) {
    return luckDetectCache.available;
  }

  let available = false;
  const extState = readJsonSafe(path.join(DATA_STATE_DIR, 'extensions-state.json'));
  const disabled = Array.isArray(extState?.disabled) ? extState.disabled : [];
  if (!disabled.includes('daily-luck')) {
    available = fs.existsSync(path.join(EXTENSIONS_DIR, 'daily-luck', 'index.mjs'))
      || fs.existsSync(path.join(EXTENSIONS_DIR, 'daily-luck', 'index.js'))
      || fs.existsSync(path.join(EXTENSIONS_DIR, 'daily-luck.mjs'))
      || fs.existsSync(path.join(EXTENSIONS_DIR, 'daily-luck.js'));
  }

  luckDetectCache = { checkedAt: now, available };
  return available;
}

function isUserBannedByGroupBan(sessionKey, userId, isOwner) {
  if (isOwner) return false;
  const uid = String(userId ?? '').trim();
  if (!uid) return false;
  const banStore = readJsonSafe(BAN_STORE_FILE);
  if (!banStore || typeof banStore !== 'object') return false;
  const now = Date.now();
  const active = (rec) => Boolean(rec && (!rec.expiresAt || Number(rec.expiresAt) <= 0 || Number(rec.expiresAt) > now));
  return active(banStore.groups?.[sessionKey]?.[uid]) || active(banStore.global?.[uid]);
}

function emptyStore(today = getBeijingDateKey()) {
  return {
    version: 1,
    updatedAt: Date.now(),
    active: Object.create(null), // sessionKey -> match
    daily: { date: today, counts: Object.create(null) }, // uid -> count
    stats: Object.create(null), // sessionKey -> { [uid]: { id, name, wins, losses, stolen, lost, points? } }
  };
}

function loadStore(today = getBeijingDateKey()) {
  const raw = readJsonSafe(STORE_FILE);
  const store = emptyStore(today);
  if (!raw || typeof raw !== 'object') return store;
  if (raw.active && typeof raw.active === 'object' && !Array.isArray(raw.active)) {
    for (const [k, v] of Object.entries(raw.active)) {
      if (k && v && typeof v === 'object') store.active[k] = v;
    }
  }
  if (raw.daily && raw.daily.date === today && raw.daily.counts && typeof raw.daily.counts === 'object') {
    for (const [k, v] of Object.entries(raw.daily.counts)) {
      const n = Number(v);
      if (k && Number.isFinite(n) && n > 0) store.daily.counts[k] = n;
    }
  }
  if (raw.stats && typeof raw.stats === 'object' && !Array.isArray(raw.stats)) {
    for (const [sk, map] of Object.entries(raw.stats)) {
      if (!sk || !map || typeof map !== 'object') continue;
      store.stats[sk] = Object.create(null);
      for (const [uid, rec] of Object.entries(map)) {
        if (uid && rec && typeof rec === 'object') store.stats[sk][String(uid)] = { ...rec, id: String(uid) };
      }
    }
  }
  return store;
}

function saveStore(store) {
  writeJsonAtomic(STORE_FILE, {
    version: 1,
    updatedAt: Date.now(),
    active: store.active,
    daily: store.daily,
    stats: store.stats,
  });
}

function normalizeNamePriority(config) {
  const v = String(config?.namePriority || 'group_card').trim();
  if (v === 'remark' || v === 'group_card_then_remark' || v === 'group_card') return v;
  return 'group_card';
}

const ADMIN_ABORT_CMD_RE = /^终止决斗$/i;

async function fetchLiveGroupMembers(getGroupMembers) {
  if (typeof getGroupMembers !== 'function') return [];
  try {
    const list = await getGroupMembers();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function isGroupAdminMember(liveMembers, uid) {
  if (!uid || !Array.isArray(liveMembers) || liveMembers.length === 0) return false;
  for (const m of liveMembers) {
    if (!m || typeof m !== 'object') continue;
    const mid = String(m.userId ?? m.user_id ?? m.id ?? '').trim();
    if (mid !== uid) continue;
    const role = String(m.role ?? m.groupRole ?? '').trim().toLowerCase();
    if (role === 'admin' || role === 'owner') return true;
  }
  return false;
}

function collectKnownMembers(sessionKey, config = null, currentSender = null, liveMembers = null) {
  const platform = detectPlatform(sessionKey);
  const mode = normalizeNamePriority(config);
  const byId = new Map();
  const add = (uid, name, priority = 0, inCurrentSession = false) => {
    const id = String(uid ?? '').trim();
    if (!id) return;
    let rec = byId.get(id);
    if (!rec) {
      rec = { id, names: new Set(), primaryName: '', priority: -1, inCurrentSession: false };
      byId.set(id, rec);
    }
    if (inCurrentSession) rec.inCurrentSession = true;
    const clean = String(name ?? '').trim();
    if (clean) {
      rec.names.add(clean);
      if (priority >= rec.priority || !rec.primaryName) {
        rec.primaryName = clean;
        rec.priority = priority;
      }
    }
  };

  const pCurrent = mode === 'group_card_then_remark' ? 5 : 4;
  const pSession = mode === 'group_card_then_remark' ? 4 : 3;
  const pNick = mode === 'group_card_then_remark' ? 3 : 2;
  const pRemark = mode === 'remark' ? 5 : (mode === 'group_card_then_remark' ? 2 : 0);

  if (currentSender?.userId != null && currentSender?.name) {
    add(currentSender.userId, currentSender.name, pCurrent, true);
  }

  if (Array.isArray(liveMembers)) {
    for (const m of liveMembers) {
      if (!m || typeof m !== 'object') continue;
      const mid = m.userId ?? m.user_id ?? m.id;
      if (mid == null) continue;
      const card = String(m.card ?? m.groupCard ?? m.displayName ?? m.name ?? '').trim();
      const nick = String(m.nickname ?? m.nick ?? '').trim();
      if (card) add(mid, card, pSession, true);
      if (nick) add(mid, nick, pNick, true);
    }
  }

  const sv2 = readJsonSafe(path.join(DATA_STATE_DIR, 'social-v2.json'));
  const conv = sv2?.conversations?.[sessionKey];
  if (conv) {
    for (const pool of [conv.recentMessages, conv.unread]) {
      if (!Array.isArray(pool)) continue;
      for (const m of pool) {
        if (m && !m.isSelf && m.userId != null) add(m.userId, m.sender, pSession, true);
      }
    }
  }
  const luck = readJsonSafe(LUCK_STORE_FILE);
  if (luck?.groups?.[sessionKey]?.entries) {
    for (const item of Object.values(luck.groups[sessionKey].entries)) {
      if (item && item.id) add(item.id, item.name, 1, true);
    }
  }
  const cc = readJsonSafe(path.join(DATA_STATE_DIR, 'contacts-cache.json'));
  if (Array.isArray(cc?.friends)) {
    for (const f of cc.friends) {
      if (!f || f.user_id == null) continue;
      if (f.platform && String(f.platform).toLowerCase() !== platform) continue;
      const fid = String(f.user_id).trim();
      if (!byId.has(fid)) continue;
      if (pRemark > 0 && f.remark) add(fid, f.remark, pRemark, true);
      if (f.nickname) add(fid, f.nickname, pNick, true);
    }
  }
  return byId;
}

function resolveDisplayName(sessionKey, userId, config = null, senderName = '', liveMembers = null) {
  const uid = String(userId ?? '').trim();
  if (!uid) return '匿名群友';
  const currentSender = senderName ? { userId: uid, name: senderName } : null;
  const members = collectKnownMembers(sessionKey, config, currentSender, liveMembers);
  return members.get(uid)?.primaryName || uid;
}

function resolveMemberTarget(rawTarget, sessionKey, config = null, liveMembers = null) {
  const cleaned = String(rawTarget || '').trim().replace(/^[@＠]+/, '').trim();
  if (!cleaned) return { ok: false, error: '请先 @一位群友再发起决斗哦' };
  const members = collectKnownMembers(sessionKey, config, null, liveMembers);
  const hasLiveList = Array.isArray(liveMembers) && liveMembers.length > 0;
  const liveIdSet = hasLiveList
    ? new Set(liveMembers.map((m) => String(m?.userId ?? m?.user_id ?? m?.id ?? '').trim()).filter(Boolean))
    : null;
  if (/^\d{5,20}$/.test(cleaned) || /^wxid_[a-zA-Z0-9_-]+$/.test(cleaned)) {
    if (hasLiveList) {
      if (!liveIdSet.has(cleaned)) {
        return { ok: false, error: '对方不在本群中哦，只能向本群群友发起决斗' };
      }
    } else if (!members.has(cleaned)) {
      return { ok: false, error: '本小姐还没在本群见过这位群友呢，让对方先在群里说句话吧' };
    }
    return { ok: true, id: cleaned, name: members.get(cleaned)?.primaryName || cleaned, liveVerified: hasLiveList };
  }
  const lower = cleaned.toLowerCase();
  const exact = [];
  const partial = [];
  for (const rec of members.values()) {
    if (!rec.inCurrentSession) continue;
    if (hasLiveList && !liveIdSet.has(rec.id)) continue;
    let ex = false;
    let pt = false;
    for (const nm of rec.names) {
      const nl = nm.toLowerCase();
      if (nl === lower) ex = true;
      else if (nl.includes(lower)) pt = true;
    }
    if (ex) exact.push(rec);
    else if (pt) partial.push(rec);
  }
  const hits = exact.length > 0 ? exact : partial;
  if (hits.length === 1) return { ok: true, id: hits[0].id, name: hits[0].primaryName || hits[0].id, liveVerified: hasLiveList };
  if (hits.length > 1) return { ok: false, error: `「${cleaned}」匹配到好几个人啦，请直接 @对方 或填 QQ 号` };
  return { ok: false, error: `本小姐还不认识「${cleaned}」呢，让对方先在群里说句话吧` };
}

function loadBotMeta() {
  const now = Date.now();
  if (botMetaCache.checkedAt > 0 && (now - botMetaCache.checkedAt) < BOT_META_TTL_MS) {
    return botMetaCache;
  }
  const selfIds = new Set();
  const hints = new Set(['猫猫', '小猫', '哈基米']);
  const sv2 = readJsonSafe(path.join(DATA_STATE_DIR, 'social-v2.json'));
  if (sv2?.selfId) {
    const sid = String(sv2.selfId).trim();
    if (sid) {
      selfIds.add(sid);
      hints.add(sid);
    }
  }
  if (sv2?.selfNickname) hints.add(String(sv2.selfNickname).trim());
  const roleState = readJsonSafe(path.join(DATA_STATE_DIR, 'role-state.json'));
  if (roleState?.role) hints.add(String(roleState.role).trim());
  const cfg = readJsonSafe(BRIDGE_CONFIG_FILE);
  if (cfg?.wechat?.selfName) hints.add(String(cfg.wechat.selfName).trim());
  const wakeNames = cfg?.socialV2?.wake?.botNames;
  if (Array.isArray(wakeNames)) {
    for (const n of wakeNames) {
      const clean = String(n || '').trim();
      if (clean) hints.add(clean);
    }
  }
  botMetaCache = {
    checkedAt: now,
    selfIds,
    nameHints: [...hints].filter(Boolean),
  };
  return botMetaCache;
}

function getSelfBotIds() {
  return loadBotMeta().selfIds;
}

function recordSelfIdsFromMentions(mentions) {
  if (!Array.isArray(mentions) || mentions.length === 0) return [];
  const meta = loadBotMeta();
  const selfMentions = [];
  for (const m of mentions) {
    if (!m || m.isSelf !== true) continue;
    selfMentions.push(m);
    for (const raw of [m.userId, m.qq, m.id]) {
      const sid = String(raw ?? '').trim();
      if (sid && sid !== 'undefined' && sid !== 'null') {
        meta.selfIds.add(sid);
      }
    }
    for (const rawName of [m.name, m.card, m.nickname]) {
      const cleanName = String(rawName ?? '').trim();
      if (cleanName && !meta.nameHints.includes(cleanName)) {
        meta.nameHints.push(cleanName);
      }
    }
  }
  return selfMentions;
}

function isBotSelfTarget({ targetRaw = '', targetId = '', targetName = '', mentions = [] } = {}) {
  const selfMentions = recordSelfIdsFromMentions(mentions);
  const meta = loadBotMeta();
  const tid = String(targetId || '').trim();
  const rawClean = String(targetRaw || '').trim().replace(/^[@＠]+/, '').trim();
  const tName = String(targetName || '').trim();

  if (tid) {
    if (tid.toLowerCase() === 'self' || meta.selfIds.has(tid)) return true;
    for (const m of selfMentions) {
      if ([m.userId, m.qq, m.id].some((v) => v != null && String(v).trim() === tid)) {
        return true;
      }
    }
    // 若用户实际 @ 了机器人（存在 isSelf 提及且无指向 tid 的非 self 提及），且输入文本匹配机器人提及名，仍判为机器人自身
    if (selfMentions.length > 0 && rawClean) {
      const hasExplicitNonSelfTarget = Array.isArray(mentions) && mentions.some(
        (m) => m && !m.isSelf && [m.userId, m.qq, m.id].some((v) => v != null && String(v).trim() === tid),
      );
      if (!hasExplicitNonSelfTarget) {
        const rawLower = rawClean.toLowerCase();
        for (const m of selfMentions) {
          for (const v of [m.userId, m.qq, m.id, m.name, m.card, m.nickname]) {
            const s = String(v ?? '').trim().toLowerCase();
            if (s && s === rawLower) return true;
          }
        }
      }
    }
    // 已可靠解析出真实群友 ID，跳过 nameHints 兜底，避免群名片含「猫猫/小猫/哈基米」的群友被误判
    return false;
  }

  const lowerCandidates = new Set([rawClean, tName].map((s) => s.toLowerCase()).filter(Boolean));
  for (const c of lowerCandidates) {
    if (meta.selfIds.has(c)) return true;
    if (meta.nameHints.some((h) => String(h || '').trim().toLowerCase() === c)) return true;
  }
  for (const m of selfMentions) {
    for (const v of [m.userId, m.qq, m.id, m.name, m.card, m.nickname]) {
      const s = String(v ?? '').trim().toLowerCase();
      if (s && lowerCandidates.has(s)) return true;
    }
  }
  return false;
}

function getTierLabel(score) {
  for (const t of LUCK_TIERS) {
    if (score >= t.min && score <= t.max) return t.label;
  }
  return score > 100 ? '超神' : '正常';
}

function resolveLuckAccountKey(sessionKey, userId, luck, config = null) {
  const platform = detectPlatform(sessionKey);
  const uid = String(userId ?? '').trim();
  const rawKey = `${platform}:${uid}`;
  if (config?.syncCrossPlatformIdentity === false) return rawKey;
  const canonKey = resolveCanonicalUserKey(sessionKey, uid, config);
  if (luck?.users?.[canonKey]) return canonKey;
  if (luck?.users?.[rawKey]) return rawKey;
  return canonKey;
}

function resolveEffectiveLuckKey(sessionKey, userId, luck, config = null, preferredKey = '') {
  if (preferredKey && luck?.users?.[preferredKey]) return preferredKey;
  return resolveLuckAccountKey(sessionKey, userId, luck, config);
}

function getTodayLuckScore(sessionKey, userId, config = null, preferredKey = '') {
  const today = getBeijingDateKey();
  const luck = readJsonSafe(LUCK_STORE_FILE);
  if (!luck || luck.date !== today) return null;
  const key = resolveEffectiveLuckKey(sessionKey, userId, luck, config, preferredKey);
  const rec = luck.users?.[key];
  if (!rec || !Number.isFinite(Number(rec.score))) return null;
  return Number(rec.score);
}

function getTodayLuckEntry(sessionKey, userId, config = null, preferredKey = '', expectedDate = '') {
  const targetDate = expectedDate || getBeijingDateKey();
  const luck = readJsonSafe(LUCK_STORE_FILE);
  if (!luck || luck.date !== targetDate) return null;
  const key = resolveEffectiveLuckKey(sessionKey, userId, luck, config, preferredKey);
  const rec = luck.users?.[key];
  if (!rec || !Number.isFinite(Number(rec.score))) return null;
  return { key, score: Number(rec.score) };
}

function getStandalonePoints(store, sessionKey, userId) {
  const rec = store.stats?.[sessionKey]?.[String(userId)];
  if (rec && Number.isFinite(Number(rec.points))) return Number(rec.points);
  return DEFAULT_STANDALONE_POINTS;
}

function recalcLuckKing(grp) {
  if (!grp || !grp.entries) return;
  const list = Object.values(grp.entries);
  if (list.length === 0) {
    grp.kingId = '';
    grp.kingScore = -9999;
    return;
  }
  list.sort((a, b) => (b.score - a.score) || ((a.joinedAt || 0) - (b.joinedAt || 0)));
  grp.kingId = list[0].id;
  grp.kingScore = list[0].score;
}

function transferLuckPoints(sessionKey, winner, loser, stake, {
  config = null,
  settlementId = '',
  expectedDate = '',
  verdict = null,
  keepSettlementIds = null,
} = {}) {
  const today = getBeijingDateKey();
  const { data: luck } = readJsonStrict(LUCK_STORE_FILE);
  if (settlementId && luck && luck.settledDuels && typeof luck.settledDuels === 'object' && luck.settledDuels[settlementId]) {
    if (!expectedDate || luck.date === expectedDate) {
      return { ...luck.settledDuels[settlementId], replayed: true };
    }
  }
  if (!isDailyLuckInstalled({ bypassCache: true })) {
    return { applied: false, reason: '「今日人品」插件已停用，未改写其存档（按荣誉战结算）' };
  }
  if (expectedDate && today !== expectedDate) {
    return { applied: false, reason: `对局已跨北京时间零点（发起日 ${expectedDate}），为避免误扣新一天人品分按不扣分结算` };
  }
  const requiredDate = expectedDate || today;
  if (!luck || luck.date !== requiredDate) {
    return { applied: false, reason: '今日人品数据已跨日刷新' };
  }
  const wKey = resolveEffectiveLuckKey(sessionKey, winner.id, luck, config, winner.luckKey || '');
  const lKey = resolveEffectiveLuckKey(sessionKey, loser.id, luck, config, loser.luckKey || '');
  if (wKey === lKey) {
    return { applied: false, reason: '双方绑定至同一积分账户，不进行积分转移' };
  }
  const wUser = luck.users?.[wKey];
  const lUser = luck.users?.[lKey];
  if (!wUser || !lUser) {
    return { applied: false, reason: '双方人品记录不完整' };
  }

  const wBefore = Number(wUser.score) || 0;
  const lBefore = Number(lUser.score) || 0;
  const actualLost = Math.min(stake, Math.max(0, lBefore - MIN_LUCK_SCORE));
  const actualGain = Math.min(MAX_LUCK_SCORE - wBefore, actualLost);
  const lAfter = Math.max(MIN_LUCK_SCORE, lBefore - actualLost);
  let wAfter = Math.min(MAX_LUCK_SCORE, wBefore + actualGain);
  // 负债翻盘回血：赢家原本处于负分，结算后若仍为负分，系统额外补贴最多 +3 分（最高补至 0 分，不额外扣输家、不凭空刷正分）
  const comebackBonus = (wBefore < 0 && actualLost > 0 && wAfter < 0)
    ? Math.min(DEBT_COMEBACK_BONUS, -wAfter)
    : 0;
  wAfter += comebackBonus;

  if (!Number.isFinite(Number(wUser.baseScore))) wUser.baseScore = wBefore;
  if (!Number.isFinite(Number(lUser.baseScore))) lUser.baseScore = lBefore;
  wUser.duelDelta = (Number(wUser.duelDelta) || 0) + (wAfter - wBefore);
  lUser.duelDelta = (Number(lUser.duelDelta) || 0) - (lBefore - lAfter);
  wUser.score = wAfter;
  wUser.tier = getTierLabel(wAfter);
  lUser.score = lAfter;
  lUser.tier = getTierLabel(lAfter);

  if (!luck.groups || typeof luck.groups !== 'object') luck.groups = Object.create(null);
  let grp = luck.groups[sessionKey];
  if (!grp) {
    grp = { entries: Object.create(null), kingId: '', kingScore: -9999 };
    luck.groups[sessionKey] = grp;
  }
  const prevKingId = grp.kingId || '';
  if (!grp.entries[winner.id]) {
    grp.entries[winner.id] = { id: winner.id, name: winner.name, score: wAfter, joinedAt: Date.now() };
  } else {
    grp.entries[winner.id].score = wAfter;
    if (winner.name) grp.entries[winner.id].name = winner.name;
  }
  if (!grp.entries[loser.id]) {
    grp.entries[loser.id] = { id: loser.id, name: loser.name, score: lAfter, joinedAt: Date.now() };
  } else {
    grp.entries[loser.id].score = lAfter;
    if (loser.name) grp.entries[loser.id].name = loser.name;
  }

  recalcLuckKing(grp);

  let kingNotice = '';
  if (grp.kingId && grp.kingId !== prevKingId) {
    const newKing = grp.entries[grp.kingId];
    kingNotice = `👑 运气王换人了：[${newKing?.name || grp.kingId}] (${grp.kingScore})`;
  }

  const result = {
    applied: true,
    mode: 'luck',
    verdict: verdict || {
      winnerId: winner.id,
      loserId: loser.id,
      effectiveStake: stake,
    },
    wBefore,
    wAfter,
    lBefore,
    lAfter,
    actualLost,
    actualGain,
    comebackBonus,
    enteredDebt: lBefore >= 0 && lAfter < 0,
    deepenedDebt: lBefore < 0 && lAfter < lBefore,
    clearedDebt: wBefore < 0 && wAfter >= 0,
    hitFloor: lBefore <= MIN_LUCK_SCORE,
    kingNotice,
  };

  if (settlementId) {
    if (!luck.settledDuels || typeof luck.settledDuels !== 'object' || Array.isArray(luck.settledDuels)) {
      luck.settledDuels = Object.create(null);
    }
    luck.settledDuels[settlementId] = result;
    const keys = Object.keys(luck.settledDuels);
    const removable = keys.filter((k) => k !== settlementId && !keepSettlementIds?.has(k));
    if (removable.length > 200) {
      for (const oldKey of removable.slice(0, removable.length - 200)) delete luck.settledDuels[oldKey];
    }
  }

  luck.updatedAt = Date.now();
  writeJsonAtomic(LUCK_STORE_FILE, luck);

  return result;
}

function transferStandalonePoints(store, sessionKey, winner, loser, stake) {
  if (!store.stats[sessionKey]) store.stats[sessionKey] = Object.create(null);
  const g = store.stats[sessionKey];
  const ensure = (p) => {
    if (!g[p.id]) {
      g[p.id] = { id: p.id, name: p.name, wins: 0, losses: 0, stolen: 0, lost: 0, points: DEFAULT_STANDALONE_POINTS };
    } else if (!Number.isFinite(Number(g[p.id].points))) {
      g[p.id].points = DEFAULT_STANDALONE_POINTS;
    }
    if (p.name) g[p.id].name = p.name;
    return g[p.id];
  };

  const ws = ensure(winner);
  const ls = ensure(loser);
  const wBefore = Number(ws.points);
  const lBefore = Number(ls.points);
  const actualLost = Math.min(stake, Math.max(0, lBefore - MIN_LUCK_SCORE));
  const actualGain = Math.min(MAX_STANDALONE_POINTS - wBefore, actualLost);
  const lAfter = Math.max(MIN_LUCK_SCORE, lBefore - actualLost);
  let wAfter = Math.min(MAX_STANDALONE_POINTS, wBefore + actualGain);
  const comebackBonus = (wBefore < 0 && actualLost > 0 && wAfter < 0)
    ? Math.min(DEBT_COMEBACK_BONUS, -wAfter)
    : 0;
  wAfter += comebackBonus;

  ws.points = wAfter;
  ls.points = lAfter;

  return {
    applied: true,
    mode: 'standalone',
    wBefore,
    wAfter,
    lBefore,
    lAfter,
    actualLost,
    actualGain,
    comebackBonus,
    enteredDebt: lBefore >= 0 && lAfter < 0,
    deepenedDebt: lBefore < 0 && lAfter < lBefore,
    clearedDebt: wBefore < 0 && wAfter >= 0,
    hitFloor: lBefore <= MIN_LUCK_SCORE,
    kingNotice: '',
  };
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildChamber() {
  const presets = [
    [2, 3], // 5 发：2 实 3 空
    [3, 2], // 5 发：3 实 2 空
    [2, 4], // 6 发：2 实 4 空
    [3, 3], // 6 发：3 实 3 空
  ];
  const [liveCount, blankCount] = presets[crypto.randomInt(0, presets.length)];
  const shells = [];
  for (let i = 0; i < liveCount; i += 1) shells.push('live');
  for (let i = 0; i < blankCount; i += 1) shells.push('blank');
  shuffleInPlace(shells);
  return { shells, liveCount, blankCount };
}

function dealItems(currentItems, count) {
  const next = Array.isArray(currentItems) ? [...currentItems] : [];
  for (let i = 0; i < count && next.length < MAX_ITEMS; i += 1) {
    next.push(ITEM_KEYS[crypto.randomInt(0, ITEM_KEYS.length)]);
  }
  return next;
}

function formatItems(itemIds) {
  if (!Array.isArray(itemIds) || itemIds.length === 0) return '无';
  return itemIds.map((id) => {
    const it = ITEMS[id];
    return it ? `${it.icon}${it.name}` : id;
  }).join(' ');
}

function formatHp(hp, maxHp = DEFAULT_MAX_HP) {
  const filled = Math.max(0, Math.min(maxHp, hp));
  return '❤️'.repeat(filled) + '🖤'.repeat(Math.max(0, maxHp - filled));
}

function extractQqGroupId(sessionKey) {
  const m = /^(?:qq:)?group:(\d+)$/i.exec(String(sessionKey || '').trim());
  return m ? m[1] : '';
}

function readOneBotHttpConfig() {
  const cfg = readJsonSafe(BRIDGE_CONFIG_FILE);
  const ob = cfg?.onebot;
  const httpUrl = String(ob?.httpUrl || '').trim().replace(/\/+$/, '');
  const token = String(ob?.httpAccessToken || ob?.accessToken || '').trim();
  return { httpUrl, token };
}

function resolveTurnTimeoutMs(config) {
  const sec = Math.round(Number(config?.turnTimeoutSec) || DEFAULT_TURN_TIMEOUT_SEC);
  return Math.max(30, Math.min(300, sec)) * 1000;
}

function getMatchTurnTimeoutMs(match, config) {
  const ms = Number(match?.turnTimeoutMs);
  if (Number.isFinite(ms) && ms >= 30_000 && ms <= 300_000) return ms;
  return resolveTurnTimeoutMs(config);
}

function clearMatchTimer(sessionKey) {
  const old = activeTimers.get(sessionKey);
  if (old) {
    clearTimeout(old);
    activeTimers.delete(sessionKey);
  }
}

function isLanHttpOneBotAllowedNow() {
  const extCfg = readJsonSafe(path.join(DATA_STATE_DIR, 'extensions-config.json'));
  return extCfg?.configs?.['group-duel']?.allowLanHttpOneBot === true;
}

function scheduleMatchTimer(sessionKey, matchSnapshot, log) {
  clearMatchTimer(sessionKey);
  if (!matchSnapshot) return;
  const timeoutMs = matchSnapshot.status === 'waiting'
    ? CHALLENGE_TIMEOUT_MS
    : getMatchTurnTimeoutMs(matchSnapshot);
  const expectedUpdatedAt = Number(matchSnapshot.updatedAt) || Date.now();
  const expectedStatus = matchSnapshot.status;
  const groupId = extractQqGroupId(sessionKey);
  const waitMs = Math.max(0, (expectedUpdatedAt + timeoutMs) - Date.now()) + 200;

  const timer = setTimeout(() => {
    activeTimers.delete(sessionKey);
    const store = loadStore();
    const cur = store.active[sessionKey];
    if (!cur) return;

    let notice = '';
    const allowLanHttp = isLanHttpOneBotAllowedNow();
    try {
      const committedSettlement = (cur.status === 'settling' || cur.pendingVerdict)
        ? null
        : findCommittedLuckSettlement(cur);
      if (cur.status === 'settling' || cur.pendingVerdict || committedSettlement) {
        notice = finalizePendingVerdict(store, sessionKey, cur, null, committedSettlement).reply;
      } else if (cur.status !== expectedStatus || cur.updatedAt !== expectedUpdatedAt) {
        return;
      } else if (cur.status === 'waiting') {
        invalidateBattleCard(sessionKey);
        delete store.active[sessionKey];
        saveStore(store);
        notice = `⏱️ [${cur.players[0].name}] 发起的决斗超过 ${Math.round(CHALLENGE_TIMEOUT_MS / 1000)} 秒没人接战，已自动取消`;
      } else if (cur.status === 'playing') {
        const loserIdx = cur.turnIdx;
        const winnerIdx = 1 - loserIdx;
        const loser = cur.players[loserIdx];
        const sec = Math.round(timeoutMs / 1000);
        const halfStake = Math.max(1, Math.floor((Number(cur.stake) || 10) / 2));
        notice = finishMatch(
          store,
          sessionKey,
          cur,
          winnerIdx,
          `⏱️ [${loser.name}] 超过 ${sec} 秒没操作，自动按超时判负（折半结算）`,
          { stakeOverride: halfStake, timeoutHalf: true, summaryTag: '超时折半' },
        ).reply;
      }
    } catch (err) {
      log?.(`[group-duel] 超时结算写盘失败，已保留待结算状态 (${sessionKey}): ${err?.message || err}`);
      return;
    }

    const obCfg = readOneBotHttpConfig();
    if (notice && groupId && obCfg.httpUrl && isAllowedOneBotHttpUrl(obCfg.httpUrl, { allowLanHttp })) {
      void postOneBotGroupMessage(groupId, notice, { allowLanHttp }).catch((err) => {
        log?.(`[group-duel] 超时自动播报失败: ${err?.message || err}`);
      });
    }
  }, waitMs);
  if (typeof timer.unref === 'function') timer.unref();
  activeTimers.set(sessionKey, timer);
}

function restoreActiveTimers(log = null) {
  const initialStore = loadStore();
  const sessionKeys = Object.keys(initialStore.active);
  for (const sessionKey of sessionKeys) {
    const freshStore = loadStore();
    const match = freshStore.active[sessionKey];
    if (!match) continue;
    const committedSettlement = (match.status === 'settling' || match.pendingVerdict)
      ? null
      : findCommittedLuckSettlement(match);
    if (match.status === 'settling' || match.pendingVerdict || committedSettlement) {
      try {
        finalizePendingVerdict(freshStore, sessionKey, match, null, committedSettlement);
      } catch (err) {
        log?.(`[group-duel] 恢复待结算对局失败 (${sessionKey}): ${err?.message || err}`);
      }
      continue;
    }
    if (match.status !== 'waiting' && match.status !== 'playing') continue;
    scheduleMatchTimer(sessionKey, match, log);
  }
}

function resolveMaxHp(config) {
  const n = Math.round(Number(config?.maxHp) || DEFAULT_MAX_HP);
  return Math.max(3, Math.min(6, n));
}

function resolveStakeConfig(config) {
  const rawMin = Number(config?.minStake);
  const rawMax = Number(config?.maxStake);
  const rawDefault = Number(config?.defaultStake);
  let minStake = Number.isFinite(rawMin) ? Math.round(rawMin) : DEFAULT_MIN_STAKE;
  let maxStake = Number.isFinite(rawMax) ? Math.round(rawMax) : DEFAULT_MAX_STAKE;
  minStake = Math.max(HARD_MIN_STAKE, Math.min(HARD_MAX_STAKE, minStake));
  maxStake = Math.max(HARD_MIN_STAKE, Math.min(HARD_MAX_STAKE, maxStake));
  if (minStake > maxStake) [minStake, maxStake] = [maxStake, minStake];
  let defaultStake = Number.isFinite(rawDefault) ? Math.round(rawDefault) : DEFAULT_STAKE;
  defaultStake = Math.max(minStake, Math.min(maxStake, defaultStake));
  return { minStake, maxStake, defaultStake };
}

function getMatchMaxHp(match) {
  const n = Math.round(Number(match?.maxHp) || DEFAULT_MAX_HP);
  return Math.max(2, Math.min(6, n));
}

function buildCompactItemCheatSheet() {
  return '🍺饮料(退1发并展示膛中子弹类型)｜🪚锯子(下发实弹2伤)｜⛓️手铐(对手下回无法行动)｜🚬华子(回1血)｜🔄逆转(反转膛中子弹种类)';
}

function buildItemGuideText(match, uid) {
  const lines = [
    `🎒 恶魔轮盘道具说明（每人最多同时持有 ${MAX_ITEMS} 件，轮到你时直接发道具名即可使用）：`,
    ...ITEM_KEYS.map((k) => {
      const it = ITEMS[k];
      return `• ${it.icon} ${it.name}：${it.desc}`;
    }),
  ];
  if (match && match.status === 'playing') {
    const me = match.players.find((p) => p.id === uid);
    if (me) {
      lines.push('', `👉 你当前手里的道具（${me.items.length}/${MAX_ITEMS}）：${formatItems(me.items)}`);
    }
  }
  lines.push('', '💡 查完整规则发「决斗规则」，查当前面板发「战局」');
  return lines.join('\n');
}

function renderBattleCardBase64(match) {
  return new Promise((resolve, reject) => {
    const renderScript = resolveRenderScript();
    if (!fs.existsSync(renderScript)) {
      reject(new Error('战况图渲染脚本缺失'));
      return;
    }
    const maxHp = getMatchMaxHp(match);
    const payload = JSON.stringify({
      round: match.round || 1,
      stake: match.stake || 10,
      stakeUnit: match.scoreMode === 'standalone' ? '决斗积分' : '人品分',
      publicLive: Number.isFinite(match.publicLive)
        ? match.publicLive
        : match.shells.filter((s) => s === 'live').length,
      publicBlank: Number.isFinite(match.publicBlank)
        ? match.publicBlank
        : match.shells.filter((s) => s !== 'live').length,
      turnIdx: match.turnIdx || 0,
      sawActive: Boolean(match.sawActive),
      shellInverted: Boolean(match.shellInverted),
      cuffedIdx: Number.isInteger(match.cuffedIdx) ? match.cuffedIdx : -1,
      players: (match.players || []).map((p) => ({
        name: p.name || p.id,
        hp: p.hp,
        maxHp,
        items: Array.isArray(p.items) ? p.items : [],
      })),
    });

    const py = spawn('python', [renderScript], {
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks = [];
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { py.kill(); } catch {}
      reject(new Error('渲染战况图超时'));
    }, 5000);

    py.stdout.on('data', (d) => chunks.push(d));
    py.stderr.on('data', (d) => errChunks.push(d));
    py.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    py.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const out = Buffer.concat(chunks).toString('utf8').trim();
      if (code === 0 && out.length > 100) {
        resolve(out);
      } else {
        const errText = Buffer.concat(errChunks).toString('utf8').trim();
        reject(new Error(`渲染脚本退出码 ${code}${errText ? `: ${errText.slice(0, 160)}` : ''}`));
      }
    });
    py.stdin.end(payload, 'utf8');
  });
}

function isAllowedOneBotHttpUrl(rawUrl, { allowLanHttp = false } = {}) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return true;
  if (u.protocol !== 'http:') return false;
  const host = String(u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 127) return true;
  if (!allowLanHttp) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

async function postOneBotGroupMessage(groupId, message, { allowLanHttp = false } = {}) {
  const { httpUrl, token } = readOneBotHttpConfig();
  if (!httpUrl) throw new Error('未配置 OneBot HTTP 地址');
  if (!isAllowedOneBotHttpUrl(httpUrl, { allowLanHttp })) {
    throw new Error('拒绝向非回环明文 HTTP OneBot 地址发送请求（默认仅允许本机回环 HTTP 或 HTTPS；内网明文 HTTP 需开启 allowLanHttpOneBot）');
  }
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const resp = await fetch(`${httpUrl}/send_group_msg`, {
    method: 'POST',
    headers,
    redirect: 'error',
    body: JSON.stringify({ group_id: Number(groupId), message }),
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json().catch(() => null);
  if (data && data.status && data.status !== 'ok') {
    throw new Error(`OneBot status=${data.status} retcode=${data.retcode}`);
  }
  return data;
}

function canUseBattleCard(sessionKey, config) {
  if (config?.enableBattleCard === false) return false;
  if (!extractQqGroupId(sessionKey)) return false;
  if (!fs.existsSync(resolveRenderScript())) return false;
  const { httpUrl } = readOneBotHttpConfig();
  return Boolean(httpUrl && isAllowedOneBotHttpUrl(httpUrl, { allowLanHttp: Boolean(config?.allowLanHttpOneBot) }));
}

const MAX_CONCURRENT_RENDERS = 2;
let activeRenderCount = 0;
const renderSlotQueue = [];
const groupCardSeq = new Map();
const groupCardQueue = new Map();

if (process.env.QQ_CAT_PLUGIN_SANDBOX === '1' || process.env.GROUP_DUEL_RESTORE_TIMERS === '1') {
  restoreActiveTimers();
}

function computeBattleCardSignature(match) {
  if (!match) return '';
  return JSON.stringify({
    sid: match.settlementId || '',
    round: match.round || 0,
    turnIdx: match.turnIdx || 0,
    sawActive: Boolean(match.sawActive),
    shellInverted: Boolean(match.shellInverted),
    cuffedIdx: Number.isInteger(match.cuffedIdx) ? match.cuffedIdx : -1,
    shellsLen: Array.isArray(match.shells) ? match.shells.length : 0,
    publicLive: match.publicLive,
    publicBlank: match.publicBlank,
    players: (match.players || []).map((p) => ({
      id: p.id,
      hp: p.hp,
      items: Array.isArray(p.items) ? p.items : [],
    })),
  });
}

function invalidateBattleCard(sessionKey) {
  groupCardSeq.set(sessionKey, (groupCardSeq.get(sessionKey) || 0) + 1);
  const state = groupCardQueue.get(sessionKey);
  if (state) {
    state.pending = null;
    state.activeSig = '';
  }
}

function isMatchStillValidForCard(sessionKey, expectedSettlementId, expectedSig) {
  const latestStore = loadStore();
  const liveMatch = latestStore.active[sessionKey];
  if (!liveMatch || liveMatch.status !== 'playing') return false;
  if (expectedSettlementId && liveMatch.settlementId !== expectedSettlementId) return false;
  if (expectedSig && computeBattleCardSignature(liveMatch) !== expectedSig) return false;
  return true;
}

function acquireRenderSlot() {
  if (activeRenderCount < MAX_CONCURRENT_RENDERS) {
    activeRenderCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => renderSlotQueue.push(resolve));
}

function releaseRenderSlot() {
  const next = renderSlotQueue.shift();
  if (next) {
    next();
  } else {
    activeRenderCount = Math.max(0, activeRenderCount - 1);
  }
}

function dispatchBattleCardAsync(sessionKey, matchSnapshot, log, fallbackText = '', { allowLanHttp = false, isQuery = false } = {}) {
  const groupId = extractQqGroupId(sessionKey);
  if (!groupId) return;
  const sig = computeBattleCardSignature(matchSnapshot);
  const expectedSettlementId = matchSnapshot?.settlementId || '';

  let state = groupCardQueue.get(sessionKey);
  if (isQuery && state && (state.running || state.pending)) {
    if (state.pending && state.pending.sig === sig) return;
    if (!state.pending && state.running && state.activeSig === sig) return;
  }

  const seq = (groupCardSeq.get(sessionKey) || 0) + 1;
  groupCardSeq.set(sessionKey, seq);
  const cloned = JSON.parse(JSON.stringify(matchSnapshot));

  if (!state) {
    state = { running: false, pending: null, activeSig: '' };
    groupCardQueue.set(sessionKey, state);
  }
  state.pending = { seq, sig, expectedSettlementId, groupId, cloned, log, fallbackText, allowLanHttp };
  if (state.running) return;

  state.running = true;
  void (async () => {
    try {
      while (state.pending) {
        const job = state.pending;
        state.pending = null;
        if (job.seq !== groupCardSeq.get(sessionKey)) continue;
        if (!isMatchStillValidForCard(sessionKey, job.expectedSettlementId, job.sig)) continue;
        state.activeSig = job.sig;
        await acquireRenderSlot();
        let b64 = '';
        let renderErr = null;
        try {
          if (job.seq === groupCardSeq.get(sessionKey) && isMatchStillValidForCard(sessionKey, job.expectedSettlementId, job.sig)) {
            b64 = await renderBattleCardBase64(job.cloned);
          }
        } catch (err) {
          renderErr = err;
        } finally {
          releaseRenderSlot();
        }
        if (job.seq !== groupCardSeq.get(sessionKey) || !isMatchStillValidForCard(sessionKey, job.expectedSettlementId, job.sig)) {
          state.activeSig = '';
          // 若同一对局仍在进行中但状态已被锯子/华子/手铐/逆转更新，且没有后续排队的任务，则自动补排最新面板
          if (!state.pending && job.seq === groupCardSeq.get(sessionKey)) {
            const latestMatch = loadStore().active[sessionKey];
            if (
              latestMatch
              && latestMatch.status === 'playing'
              && (!job.expectedSettlementId || latestMatch.settlementId === job.expectedSettlementId)
            ) {
              const latestSig = computeBattleCardSignature(latestMatch);
              if (latestSig !== job.sig) {
                const nextSeq = (groupCardSeq.get(sessionKey) || 0) + 1;
                groupCardSeq.set(sessionKey, nextSeq);
                state.pending = {
                  ...job,
                  seq: nextSeq,
                  sig: latestSig,
                  cloned: JSON.parse(JSON.stringify(latestMatch)),
                  fallbackText: formatStatusPanel(latestMatch),
                };
              }
            }
          }
          continue;
        }
        try {
          if (renderErr) throw renderErr;
          if (!b64) {
            state.activeSig = '';
            continue;
          }
          const liveAllowLanHttp = job.allowLanHttp && isLanHttpOneBotAllowedNow();
          await postOneBotGroupMessage(job.groupId, [
            { type: 'image', data: { file: `base64://${b64}` } },
          ], { allowLanHttp: liveAllowLanHttp });
        } catch (err) {
          job.log?.(`[group-duel] 战况图发送失败，降级纯文字: ${err?.message || err}`);
          if (
            job.fallbackText
            && job.seq === groupCardSeq.get(sessionKey)
            && isMatchStillValidForCard(sessionKey, job.expectedSettlementId, job.sig)
          ) {
            try {
              const liveAllowLanHttp = job.allowLanHttp && isLanHttpOneBotAllowedNow();
              await postOneBotGroupMessage(job.groupId, job.fallbackText, { allowLanHttp: liveAllowLanHttp });
            } catch {}
          }
        } finally {
          state.activeSig = '';
        }
      }
    } finally {
      state.running = false;
      state.activeSig = '';
      if (!state.pending) groupCardQueue.delete(sessionKey);
    }
  })();
}

async function trySendBattleCardForQuery(sessionKey, matchSnapshot, log, { allowLanHttp = false } = {}) {
  const groupId = extractQqGroupId(sessionKey);
  if (!groupId) return false;
  const sig = computeBattleCardSignature(matchSnapshot);
  const expectedSettlementId = matchSnapshot?.settlementId || '';
  const cloned = JSON.parse(JSON.stringify(matchSnapshot));

  await acquireRenderSlot();
  let b64 = '';
  try {
    if (!isMatchStillValidForCard(sessionKey, expectedSettlementId, sig)) return false;
    b64 = await renderBattleCardBase64(cloned);
  } catch (err) {
    log?.(`[group-duel] 战局查询渲染战况图失败，回退宿主纯文字: ${err?.message || err}`);
    return false;
  } finally {
    releaseRenderSlot();
  }
  if (!b64 || !isMatchStillValidForCard(sessionKey, expectedSettlementId, sig)) return false;
  try {
    const liveAllowLanHttp = allowLanHttp && isLanHttpOneBotAllowedNow();
    await postOneBotGroupMessage(groupId, [
      { type: 'image', data: { file: `base64://${b64}` } },
    ], { allowLanHttp: liveAllowLanHttp });
    return true;
  } catch (err) {
    log?.(`[group-duel] 战局查询发送战况图失败，回退宿主纯文字: ${err?.message || err}`);
    return false;
  }
}

function formatStatusPanel(match) {
  const [p0, p1] = match.players;
  const cur = match.players[match.turnIdx];
  const maxHp = getMatchMaxHp(match);
  const liveLeft = Number.isFinite(match.publicLive)
    ? match.publicLive
    : match.shells.filter((s) => s === 'live').length;
  const blankLeft = Number.isFinite(match.publicBlank)
    ? match.publicBlank
    : (match.shells.length - liveLeft);
  const tags = [];
  if (match.sawActive) tags.push('🪚 锯子双倍伤');
  if (match.shellInverted) tags.push('🔄 当前发已逆转');
  const tagNote = tags.length > 0 ? `（${tags.join(' · ')}）` : '';
  return [
    `🔫 第 ${match.round} 轮弹仓：剩余 ${match.shells.length} 发（原装余 ${liveLeft} 实 / ${blankLeft} 空）${tagNote}`,
    `• ${p0.name}：${formatHp(p0.hp, maxHp)} ｜ 道具：${formatItems(p0.items)}`,
    `• ${p1.name}：${formatHp(p1.hp, maxHp)} ｜ 道具：${formatItems(p1.items)}`,
    `👉 轮到 [${cur.name}]：发「打他」「打自己」或直接发道具名（查道具发「道具说明」）`,
  ].join('\n');
}

function recordStats(store, sessionKey, winner, loser, actualLost) {
  if (!store.stats[sessionKey]) store.stats[sessionKey] = Object.create(null);
  const g = store.stats[sessionKey];
  const ensure = (p) => {
    if (!g[p.id]) g[p.id] = { id: p.id, name: p.name, wins: 0, losses: 0, stolen: 0, lost: 0 };
    if (p.name) g[p.id].name = p.name;
    return g[p.id];
  };
  const ws = ensure(winner);
  const ls = ensure(loser);
  ws.wins += 1;
  ws.stolen += actualLost;
  ls.losses += 1;
  ls.lost += actualLost;
}

function finishMatch(store, sessionKey, match, winnerIdx, reasonLine, { stakeOverride = null, timeoutHalf = false, summaryTag = '', config = null } = {}) {
  clearMatchTimer(sessionKey);
  invalidateBattleCard(sessionKey);
  const parsedOverride = stakeOverride !== null && stakeOverride !== undefined ? Number(stakeOverride) : NaN;
  const computedStake = Number.isFinite(parsedOverride) && parsedOverride > 0 ? parsedOverride : match.stake;

  if (!match.settlementId) {
    match.settlementId = crypto.randomUUID();
  }
  if (!match.pendingVerdict) {
    const initialWinner = match.players[winnerIdx];
    const initialLoser = match.players[1 - winnerIdx];
    match.status = 'settling';
    match.pendingVerdict = {
      winnerIdx,
      winnerId: initialWinner.id,
      loserId: initialLoser.id,
      effectiveStake: computedStake,
      timeoutHalf: Boolean(timeoutHalf),
      summaryTag: summaryTag || '',
      reasonLine,
    };
    saveStore(store);
  } else if (match.status !== 'settling') {
    match.status = 'settling';
    saveStore(store);
  }

  let resolvedVerdict = { ...match.pendingVerdict };
  let resolvedWinnerIdx = Number.isInteger(resolvedVerdict.winnerIdx) ? resolvedVerdict.winnerIdx : winnerIdx;
  if (resolvedVerdict.winnerId) {
    const idxById = match.players.findIndex((p) => p.id === resolvedVerdict.winnerId);
    if (idxById !== -1) resolvedWinnerIdx = idxById;
  }
  let winner = match.players[resolvedWinnerIdx];
  let loser = match.players[1 - resolvedWinnerIdx];
  let effectiveStake = Number.isFinite(Number(resolvedVerdict.effectiveStake)) && Number(resolvedVerdict.effectiveStake) > 0
    ? Number(resolvedVerdict.effectiveStake)
    : computedStake;
  let effectiveTimeoutHalf = Boolean(resolvedVerdict.timeoutHalf);
  let effectiveSummaryTag = resolvedVerdict.summaryTag || '';
  let effectiveReasonLine = resolvedVerdict.reasonLine || reasonLine;

  const isStandalone = match.scoreMode === 'standalone';
  const keepSettlementIds = new Set(
    Object.values(store.active || {})
      .map((m) => m?.settlementId)
      .filter(Boolean),
  );
  const transfer = isStandalone
    ? transferStandalonePoints(store, sessionKey, winner, loser, effectiveStake)
    : transferLuckPoints(sessionKey, winner, loser, effectiveStake, {
      config: config || (typeof match.syncCrossPlatformIdentity === 'boolean'
        ? { syncCrossPlatformIdentity: match.syncCrossPlatformIdentity }
        : null),
      settlementId: match.settlementId,
      expectedDate: match.luckDate || '',
      verdict: {
        winnerIdx: resolvedWinnerIdx,
        winnerId: winner.id,
        loserId: loser.id,
        effectiveStake,
        timeoutHalf: effectiveTimeoutHalf,
        summaryTag: effectiveSummaryTag,
        reasonLine: effectiveReasonLine,
      },
      keepSettlementIds,
    });

  if (transfer?.replayed) {
    const rv = transfer.verdict && typeof transfer.verdict === 'object' ? transfer.verdict : null;
    const replayedWinnerId = rv?.winnerId || transfer.winnerId || '';
    const replayedLoserId = rv?.loserId || transfer.loserId || '';
    let rvIdx = (rv && Number.isInteger(rv.winnerIdx)) ? rv.winnerIdx : resolvedWinnerIdx;
    if (replayedWinnerId) {
      const idxById = match.players.findIndex((p) => p.id === replayedWinnerId);
      if (idxById !== -1) rvIdx = idxById;
    } else if (replayedLoserId) {
      const loserIdxById = match.players.findIndex((p) => p.id === replayedLoserId);
      if (loserIdxById !== -1) rvIdx = 1 - loserIdxById;
    }
    resolvedWinnerIdx = rvIdx;
    winner = match.players[resolvedWinnerIdx];
    loser = match.players[1 - resolvedWinnerIdx];
    if (rv) {
      if (Number.isFinite(Number(rv.effectiveStake)) && Number(rv.effectiveStake) > 0) {
        effectiveStake = Number(rv.effectiveStake);
      }
      if (typeof rv.timeoutHalf === 'boolean') effectiveTimeoutHalf = rv.timeoutHalf;
      if (typeof rv.summaryTag === 'string') effectiveSummaryTag = rv.summaryTag;
      if (typeof rv.reasonLine === 'string' && rv.reasonLine) effectiveReasonLine = rv.reasonLine;
    }
  }

  recordStats(store, sessionKey, winner, loser, transfer.applied ? transfer.actualLost : 0);
  delete store.active[sessionKey];
  saveStore(store);

  const unitName = isStandalone ? '决斗积分' : '今日人品';
  const unitShort = isStandalone ? '积分' : '人品分';
  const scoreCap = isStandalone ? MAX_STANDALONE_POINTS : MAX_LUCK_SCORE;
  const lines = [
    effectiveReasonLine,
    '',
    `🏆 胜者：[${winner.name}]`,
  ];
  const summaryParts = [
    `恶魔轮盘结算：[${winner.name}] 击败 [${loser.name}]${effectiveSummaryTag ? `（${effectiveSummaryTag}）` : ''}`,
  ];
  if (transfer.applied) {
    const halfTag = effectiveTimeoutHalf ? `（超时折半：原赌注 ${match.stake} 分 → 结算 ${effectiveStake} 分）` : '';
    if (transfer.actualLost > 0) {
      const capNote = transfer.actualGain < transfer.actualLost ? `（上限 ${scoreCap}，实际入账 +${transfer.actualGain}）` : '';
      lines.push(
        `💰 ${isStandalone ? '积分掠夺' : '人品掠夺'}：[${winner.name}] 抢走了 [${loser.name}] ${transfer.actualLost} 点${unitName}${halfTag}${capNote}`,
      );
      if (transfer.comebackBonus > 0) {
        lines.push(`⚡ 负债翻盘回血：[${winner.name}] 触发还债补贴，额外 +${transfer.comebackBonus} 分`);
      }
      lines.push(
        `   ${winner.name}：${transfer.wBefore} → ${transfer.wAfter} ｜ ${loser.name}：${transfer.lBefore} → ${transfer.lAfter}`,
      );
      if (transfer.enteredDebt) {
        lines.push(`📉 [${loser.name}] ${unitName}跌破 0 分，正式进入负债状态（${getTierLabel(transfer.lAfter)}）！`);
      } else if (transfer.deepenedDebt) {
        lines.push(`📉 [${loser.name}] ${unitName}负债雪上加霜（${transfer.lAfter} 分 · ${getTierLabel(transfer.lAfter)}）`);
      }
      if (transfer.clearedDebt) {
        lines.push(`✨ [${winner.name}] 成功还清欠债，重回正数啦！`);
      }
      const gainSeg = transfer.actualGain < transfer.actualLost
        ? `掠夺 ${transfer.actualLost} ${unitShort}（实际入账 +${transfer.actualGain}）`
        : `掠夺 ${transfer.actualLost} ${unitShort}`;
      summaryParts.push(gainSeg);
      if (transfer.comebackBonus > 0) {
        summaryParts.push(`触发负债翻盘还债补贴额外 +${transfer.comebackBonus} 分`);
      }
      summaryParts.push(`${winner.name} ${transfer.wBefore}→${transfer.wAfter}，${loser.name} ${transfer.lBefore}→${transfer.lAfter}`);
    } else if (transfer.hitFloor) {
      lines.push(`💸 [${loser.name}] ${unitName}已经跌穿地心（${MIN_LUCK_SCORE} 分 · 地心非酋），连欠条都打不动了${halfTag}`);
      summaryParts.push(`[${loser.name}] 已跌至底线 ${MIN_LUCK_SCORE} 分未再扣分`);
    }
    if (transfer.kingNotice) lines.push('', transfer.kingNotice);
  } else if (transfer.reason) {
    lines.push(`ℹ️ 本局未转移${unitName}（${transfer.reason}）`);
    summaryParts.push(`未转移${unitShort}（${transfer.reason}）`);
  }
  return {
    reply: lines.join('\n'),
    summary: summaryParts.join('，'),
  };
}

function findCommittedLuckSettlement(match) {
  if (!match || match.scoreMode === 'standalone' || !match.settlementId) return null;
  const luck = readJsonSafe(LUCK_STORE_FILE);
  if (!luck || !luck.settledDuels || typeof luck.settledDuels !== 'object') return null;
  if (match.luckDate && luck.date !== match.luckDate) return null;
  const committed = luck.settledDuels[match.settlementId];
  return (committed && typeof committed === 'object') ? committed : null;
}

function finalizePendingVerdict(store, sessionKey, match, config = null, committedSettlement = null) {
  const pv = match?.pendingVerdict || committedSettlement?.verdict || {};
  let fallbackIdx = Number.isInteger(pv.winnerIdx) ? pv.winnerIdx : 0;
  const committedWinnerId = pv.winnerId || committedSettlement?.winnerId || '';
  const committedLoserId = pv.loserId || committedSettlement?.loserId || '';
  if (committedWinnerId) {
    const idxById = match.players.findIndex((p) => p.id === committedWinnerId);
    if (idxById !== -1) fallbackIdx = idxById;
  } else if (committedLoserId) {
    const loserIdx = match.players.findIndex((p) => p.id === committedLoserId);
    if (loserIdx !== -1) fallbackIdx = 1 - loserIdx;
  }
  return finishMatch(
    store,
    sessionKey,
    match,
    fallbackIdx,
    pv.reasonLine || '⚖️ 恢复并完成先前已提交的决斗结算',
    {
      stakeOverride: pv.effectiveStake ?? null,
      timeoutHalf: Boolean(pv.timeoutHalf),
      summaryTag: pv.summaryTag || '',
      config,
    },
  );
}

function cleanupStaleMatch(store, sessionKey, now = Date.now(), config = null) {
  const match = store.active[sessionKey];
  if (!match) return null;
  const committedSettlement = (match.status === 'settling' || match.pendingVerdict)
    ? null
    : findCommittedLuckSettlement(match);
  if (match.status === 'settling' || match.pendingVerdict || committedSettlement) {
    try {
      const finished = finalizePendingVerdict(store, sessionKey, match, config, committedSettlement);
      return {
        reply: finished.reply,
        summary: finished.summary,
        isTimeoutSettle: true,
      };
    } catch {
      return {
        reply: '⚠️ 上一局恶魔轮盘结算写盘暂时失败，已保留原裁决结果，请稍后再发决斗指令重试',
        summary: '',
        isTimeoutSettle: true,
      };
    }
  }
  if (match.status === 'waiting' && now - match.updatedAt > CHALLENGE_TIMEOUT_MS) {
    clearMatchTimer(sessionKey);
    invalidateBattleCard(sessionKey);
    delete store.active[sessionKey];
    saveStore(store);
    return {
      reply: `⏱️ 上一局 [${match.players[0].name}] 发起的决斗超过 60 秒没人接战，已自动取消`,
      summary: '',
      isTimeoutSettle: false,
    };
  }
  const turnMs = getMatchTurnTimeoutMs(match, config);
  if (match.status === 'playing' && now - match.updatedAt > turnMs) {
    const loserIdx = match.turnIdx;
    const winnerIdx = 1 - loserIdx;
    const loser = match.players[loserIdx];
    const halfStake = Math.max(1, Math.floor((Number(match.stake) || 10) / 2));
    try {
      const finished = finishMatch(
        store,
        sessionKey,
        match,
        winnerIdx,
        `⏱️ [${loser.name}] 磨蹭超过 ${Math.round(turnMs / 1000)} 秒没操作，自动按超时判负（折半结算）`,
        { stakeOverride: halfStake, timeoutHalf: true, summaryTag: '超时折半' },
      );
      return {
        reply: finished.reply,
        summary: finished.summary,
        isTimeoutSettle: true,
      };
    } catch {
      return {
        reply: '⚠️ 上一局超时结算写盘暂时失败，已保留裁决结果，请稍后再发决斗指令重试',
        summary: '',
        isTimeoutSettle: true,
      };
    }
  }
  return null;
}

function stripLeadingBotMention(rawText) {
  let s = String(rawText || '').trim();
  const { nameHints } = loadBotMeta();
  let changed = true;
  while (changed) {
    changed = false;
    const m = /^@([^\s]+)\s*/.exec(s);
    if (!m) break;
    const tag = m[1].toLowerCase();
    if (nameHints.some((h) => tag === h.toLowerCase() || tag.includes(h.toLowerCase()))) {
      s = s.slice(m[0].length).trim();
      changed = true;
    }
  }
  if (s.startsWith('/')) s = s.slice(1).trim();
  return s;
}

function parseDuelChallenge(cleanText) {
  const m = /^决斗(?:\s+|(?=[@＠]))(.+)$/i.exec(cleanText);
  if (!m) return null;
  let rest = m[1].trim();
  let stake = null;
  const tailNum = /\s+(\d{1,4})$/.exec(rest);
  if (tailNum) {
    const candidate = Number(tailNum[1]);
    const prefix = rest.slice(0, tailNum.index).trim();
    // 1~4 位尾数字视为赌注（QQ 号至少 5 位，不会误判）
    if (prefix && Number.isFinite(candidate)) {
      stake = candidate;
      rest = prefix;
    }
  }
  return { targetRaw: rest, stake };
}

function buildRulesText(config) {
  const { minStake, maxStake, defaultStake } = resolveStakeConfig(config);
  const stakeRangeText = minStake === maxStake
    ? `固定 ${minStake} 分`
    : `${minStake}~${maxStake} 分，默认 ${defaultStake} 分`;
  const maxDaily = Math.max(1, Math.min(30, Math.round(Number(config?.maxDailyPerUser) || 5)));
  const maxHp = resolveMaxHp(config);
  const turnSec = Math.round(resolveTurnTimeoutMs(config) / 1000);
  const hasLuck = isDailyLuckInstalled();
  const scorePrereqLine = hasLuck
    ? `• 双方需先测过今日「人品」，同群同时只开 1 局，每人每天限玩 ${maxDaily} 局`
    : `• 独立积分模式（每人初始 ${DEFAULT_STANDALONE_POINTS} 分，无需先测人品），同群同时只开 1 局，每人每天限玩 ${maxDaily} 局`;
  const bonusLine = hasLuck
    ? `• 双方各 ${maxHp} 血，随机先手；今日人品领先 ≥15 分开局多拿 1 件道具`
    : `• 双方各 ${maxHp} 血，随机先手；决斗积分领先 ≥15 分开局多拿 1 件道具`;
  const settleLine = hasLuck
    ? `• 某方血量归 0 或发「认输」：赢家掠夺输家全部赌注人品分并刷新运气榜（可扣至负分，最低 ${MIN_LUCK_SCORE} 分）`
    : `• 某方血量归 0 或发「认输」：赢家掠夺输家全部赌注决斗积分（可扣至负分，最低 ${MIN_LUCK_SCORE} 分）`;

  return [
    '🔫 恶魔轮盘决斗 · 玩法规则',
    '',
    '【怎么开局】',
    `• 发「决斗 @某人」或「决斗 @某人 赌注」（${stakeRangeText}），对方 60 秒内发「接战」开打`,
    scorePrereqLine,
    bonusLine,
    '',
    '【怎么玩】',
    `• 每轮公开弹仓里的实弹 / 空弹数量（发射顺序完全随机），打空自动换弹并每人补 1 件道具（每人最多持有 ${MAX_ITEMS} 件，满格不补）`,
    '• 轮到你时发「打他」或「打自己」：',
    '  - 打他：实弹扣 1 血（锯子状态扣 2 血），空弹无事发生，换对手回合',
    '  - 打自己：空弹无伤且保留你的回合继续行动！实弹扣自己血并换对手回合',
    '',
    `【道具（每人最多持 ${MAX_ITEMS} 件；开枪前直接发道具名，可连用）】`,
    ...ITEM_KEYS.map((k) => `• ${ITEMS[k].icon} ${ITEMS[k].name}：${ITEMS[k].desc}`),
    '',
    '【胜负 / 负债 / 取消 / 超时】',
    settleLine,
    `• 负债翻盘回血：开局负分的一方赢下对局时，若结算后仍未回正，额外获赠 +${DEBT_COMEBACK_BONUS} 分还债补贴（最高补至 0 分）`,
    `• 单回合 ${turnSec} 秒未操作：自动判超时负，只结算设定赌注的一半`,
    '• 双方协商平局：发「取消决斗」，对方 30 秒内回复「同意取消」即散桌不扣分',
    '• 管理员可随时发「终止决斗」强制中止（不扣分）；随时可发「道具」「战局」「决斗榜」',
  ].join('\n');
}

function handleBoard(store, sessionKey, config = null, liveMembers = null) {
  const g = store.stats[sessionKey];
  const list = Object.values(g || {});
  if (list.length === 0) {
    return '本群还没打过恶魔轮盘呢，发「决斗 @某人」来开第一枪吧';
  }
  const members = collectKnownMembers(sessionKey, config, null, liveMembers);
  for (const r of list) {
    const fresh = members.get(r.id)?.primaryName;
    if (fresh) r.name = fresh;
  }
  const showPoints = !isDailyLuckInstalled();
  list.sort((a, b) => (b.wins - a.wins) || (b.stolen - a.stolen) || (a.losses - b.losses));
  const top = list.slice(0, 10);
  const lines = [`🔫 本群恶魔轮盘战绩榜 (${list.length} 人)`];
  top.forEach((r, i) => {
    const medal = i === 0 ? '🏆' : `${i + 1}.`;
    const total = r.wins + r.losses;
    const rate = total > 0 ? Math.round((r.wins / total) * 100) : 0;
    const ptsText = showPoints
      ? ` ｜ 积分 ${Number.isFinite(Number(r.points)) ? Number(r.points) : DEFAULT_STANDALONE_POINTS}`
      : '';
    lines.push(`${medal} ${r.name || r.id} ｜ ${r.wins}胜 ${r.losses}负 (${rate}%)${ptsText} ｜ 累计掠夺 ${r.stolen} 分`);
  });
  return lines.join('\n');
}

async function handleDuelMessage({ sessionKey, kind, userId, senderName, isOwner, text, mentions, config, log, getGroupMembers }) {
  const clean = stripLeadingBotMention(text);
  if (!clean) return { block: false };

  const uid = String(userId ?? '').trim();
  const today = getBeijingDateKey();
  const store = loadStore(today);

  if (/^决斗规则$/i.test(clean)) {
    return { block: true, reply: buildRulesText(config) };
  }
  if (/^道具说明$/i.test(clean)) {
    return { block: true, reply: buildItemGuideText(store.active[sessionKey], uid) };
  }
  if (/^决斗榜$/i.test(clean)) {
    if (kind !== 'group') return { block: true, reply: '恶魔轮盘战绩榜只在群聊里统计哦' };
    const liveMembers = await fetchLiveGroupMembers(getGroupMembers);
    return { block: true, reply: handleBoard(store, sessionKey, config, liveMembers) };
  }

  // 0. 管理员强制中止指令（支持机器人管理员与本群管理员/群主，等待或进行中均可生效）
  if (kind === 'group' && ADMIN_ABORT_CMD_RE.test(clean)) {
    const liveMembers = isOwner ? [] : await fetchLiveGroupMembers(getGroupMembers);
    const canAdminAbort = Boolean(isOwner) || isGroupAdminMember(liveMembers, uid);
    const freshStore = loadStore(today);
    const activeMatch = freshStore.active[sessionKey];
    if (!canAdminAbort) {
      if (!activeMatch) return { block: false };
      return { block: true, reply: '强制中止只有管理员能用哦，选手想平局散场可以发「取消决斗」让对方回复「同意取消」，或发「认输」' };
    }
    if (!activeMatch) {
      return { block: true, reply: '当前本群没有正在进行的恶魔轮盘对局哦' };
    }
    const committedSettlement = (activeMatch.status === 'settling' || activeMatch.pendingVerdict)
      ? null
      : findCommittedLuckSettlement(activeMatch);
    if (activeMatch.status === 'settling' || activeMatch.pendingVerdict || committedSettlement) {
      try {
        const finished = finalizePendingVerdict(freshStore, sessionKey, activeMatch, config, committedSettlement);
        return {
          block: true,
          reply: finished.reply,
          recordToHistory: true,
          recordUserMessage: false,
          historySummary: finished.summary,
        };
      } catch {
        return {
          block: true,
          reply: '⚠️ 当前对局已确定胜负裁决，但结算写盘暂时失败（可能是人品存档暂不可读），已保留原裁决结果，请检查后重试',
        };
      }
    }
    clearMatchTimer(sessionKey);
    invalidateBattleCard(sessionKey);
    const [ap0, ap1] = activeMatch.players;
    const phaseLabel = activeMatch.status === 'waiting' ? '决斗邀请' : '恶魔轮盘对局';
    delete freshStore.active[sessionKey];
    saveStore(freshStore);
    return {
      block: true,
      reply: `🛑 管理员强制中止了当前${phaseLabel}（[${ap0.name}] vs [${ap1.name}]），不扣分`,
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: `恶魔轮盘已由管理员中止：[${ap0.name}] vs [${ap1.name}]（不扣分）`,
    };
  }

  // 1. 发起决斗
  const challenge = parseDuelChallenge(clean);
  if (challenge) {
    if (kind !== 'group') {
      return { block: true, reply: '决斗要在群里打才有围观的乐子嘛，去群里 @人开打吧' };
    }
    const liveMembers = await fetchLiveGroupMembers(getGroupMembers);
    const freshStore = loadStore(today);
    const stale = cleanupStaleMatch(freshStore, sessionKey, Date.now(), config);
    const staleNotice = stale?.reply || '';
    if (freshStore.active[sessionKey]) {
      const m = freshStore.active[sessionKey];
      const msg = `本群正在进行 [${m.players[0].name}] vs [${m.players[1].name}] 的对局，等这局打完再排吧`;
      return { block: true, reply: staleNotice ? `${staleNotice}\n\n${msg}` : msg };
    }

    const target = resolveMemberTarget(challenge.targetRaw, sessionKey, config, liveMembers);
    if (!target.ok) {
      if (isBotSelfTarget({ targetRaw: challenge.targetRaw, mentions })) {
        return { block: true, reply: '哼，想跟本小姐拔枪？先赢过群里其他人再说吧' };
      }
      return { block: true, reply: staleNotice ? `${staleNotice}\n\n${target.error}` : target.error };
    }
    if (target.id === uid) {
      return { block: true, reply: '跟自己决斗是什么中二行为呀，快去 @别人' };
    }
    if (isBotSelfTarget({ targetRaw: challenge.targetRaw, targetId: target.id, targetName: target.name, mentions })) {
      return { block: true, reply: '哼，想跟本小姐拔枪？先赢过群里其他人再说吧' };
    }
    if (isUserBannedByGroupBan(sessionKey, target.id, false)) {
      return { block: true, reply: '对方现在被禁入小黑屋啦，换个人挑战吧' };
    }

    const myCanonKey = resolveCanonicalUserKey(sessionKey, uid, config);
    const targetCanonKey = resolveCanonicalUserKey(sessionKey, target.id, config);
    if (myCanonKey === targetCanonKey) {
      return { block: true, reply: '这两个账号绑定在同一个积分账户下，不能跟自己决斗刷分哦' };
    }

    const maxDaily = Math.max(1, Math.min(30, Math.round(Number(config?.maxDailyPerUser) || 5)));
    const myCount = Number(freshStore.daily.counts[uid]) || 0;
    const targetCount = Number(freshStore.daily.counts[target.id]) || 0;
    if (myCount >= maxDaily) {
      return { block: true, reply: `你今天已经打了 ${myCount} 局啦，歇会儿明天再赌命吧` };
    }
    if (targetCount >= maxDaily) {
      return { block: true, reply: `[${target.name}] 今天已经打满 ${maxDaily} 局啦，放过人家吧` };
    }

    const myName = resolveDisplayName(sessionKey, uid, config, senderName, liveMembers);
    const useLuckMode = isDailyLuckInstalled({ bypassCache: true });
    let myScore;
    let targetScore = null;
    let myLuckKey = '';
    let targetLuckKey = '';
    let scoreMode = 'luck';
    let showTargetScoreInInvite = true;

    if (useLuckMode) {
      const myEntry = getTodayLuckEntry(sessionKey, uid, config, '', today);
      if (!target.liveVerified) {
        // 无法确认对方实时在群时，不在应战前读取或披露对方的今日人品分
        if (!myEntry) {
          return {
            block: true,
            reply: `${myName} 今天还没测「人品」呢，先发「人品」再开决斗哦`,
          };
        }
        myScore = myEntry.score;
        myLuckKey = myEntry.key;
        targetScore = null;
        targetLuckKey = '';
        showTargetScoreInInvite = false;
      } else {
        const targetEntry = getTodayLuckEntry(sessionKey, target.id, config, '', today);
        if (!myEntry || !targetEntry) {
          const missing = [];
          if (!myEntry) missing.push(myName);
          if (!targetEntry) missing.push(target.name);
          return {
            block: true,
            reply: `${missing.join('、')} 今天还没测「人品」呢，双方先发「人品」再开决斗哦`,
          };
        }
        if (myEntry.key === targetEntry.key) {
          return { block: true, reply: '双方指向同一个今日人品账户，不能跟自己决斗刷分哦' };
        }
        myScore = myEntry.score;
        targetScore = targetEntry.score;
        myLuckKey = myEntry.key;
        targetLuckKey = targetEntry.key;
      }
    } else {
      scoreMode = 'standalone';
      myScore = getStandalonePoints(freshStore, sessionKey, uid);
      targetScore = getStandalonePoints(freshStore, sessionKey, target.id);
    }

    const { minStake, maxStake, defaultStake } = resolveStakeConfig(config);
    const stake = challenge.stake !== null
      ? Math.max(minStake, Math.min(maxStake, Math.round(challenge.stake)))
      : defaultStake;
    const maxHp = resolveMaxHp(config);
    const turnTimeoutMs = resolveTurnTimeoutMs(config);

    freshStore.active[sessionKey] = {
      settlementId: crypto.randomUUID(),
      status: 'waiting',
      scoreMode,
      luckDate: scoreMode === 'luck' ? today : '',
      syncCrossPlatformIdentity: config?.syncCrossPlatformIdentity !== false,
      allowLanHttpOneBot: Boolean(config?.allowLanHttpOneBot),
      stake,
      maxHp,
      turnTimeoutMs,
      round: 0,
      turnIdx: 0,
      shells: [],
      sawActive: false,
      cuffedIdx: -1,
      cuffUsedThisTurn: false,
      cancelRequest: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      players: [
        { id: uid, name: myName, hp: maxHp, items: [], luck: myScore, luckKey: myLuckKey },
        { id: target.id, name: target.name, hp: maxHp, items: [], luck: targetScore, luckKey: targetLuckKey },
      ],
    };
    saveStore(freshStore);
    scheduleMatchTimer(sessionKey, freshStore.active[sessionKey], log);

    const prefix = staleNotice ? `${staleNotice}\n\n` : '';
    const scoreTag = scoreMode === 'standalone' ? '积分' : '人品';
    const stakeUnit = scoreMode === 'standalone' ? '点决斗积分' : '点今日人品分';
    const targetDisplay = showTargetScoreInInvite
      ? `[${target.name}]（${scoreTag} ${targetScore}）`
      : `[${target.name}]`;
    const deferredHint = showTargetScoreInInvite ? '' : '（对方接战后校验今日人品并开局）';
    return {
      block: true,
      reply: [
        `${prefix}🔫 [${myName}]（${scoreTag} ${myScore}）向 ${targetDisplay} 发起了恶魔轮盘决斗！${deferredHint}`,
        `💰 赌注：${stake} ${stakeUnit}`,
        `👉 请 [${target.name}] 在 60 秒内发「接战」应战，或发「拒绝」认怂（发起方发「取消决斗」可撤回）`,
      ].join('\n'),
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: `恶魔轮盘发起：[${myName}] 向 [${target.name}] 发起决斗（赌注 ${stake} ${stakeUnit}）`,
    };
  }

  // 以下仅在当前群有活跃对局时响应
  if (kind !== 'group') return { block: false };
  const match = store.active[sessionKey];
  if (!match) return { block: false };

  // 先检查是否已超时（如果是对局相关词才触发播报，避免普通聊天被误打断）
  const isWaitingCmd = /^(?:接战|拒绝|取消决斗|规则|道具)$/i.test(clean);
  const isPlayingCmd = /^(?:打他|打自己|认输|战局|催一下|取消决斗|同意取消|规则|道具)$/i.test(clean)
    || ITEM_ALIASES.has(clean);
  if (!isWaitingCmd && !isPlayingCmd) return { block: false };

  const stale = cleanupStaleMatch(store, sessionKey, Date.now(), config);
  if (stale?.reply) {
    if (stale.isTimeoutSettle) {
      return {
        block: true,
        reply: stale.reply,
        recordToHistory: true,
        recordUserMessage: false,
        historySummary: stale.summary || '恶魔轮盘超时判负结算',
      };
    }
    return { block: true, reply: stale.reply };
  }

  if (/^规则$/i.test(clean)) {
    return { block: true, reply: buildRulesText(config) };
  }
  if (/^道具$/i.test(clean)) {
    return { block: true, reply: buildItemGuideText(match, uid) };
  }

  const pIdx = match.players.findIndex((p) => p.id === uid);

  // 2. 等待应战阶段
  if (match.status === 'waiting') {
    if (/^取消决斗$/i.test(clean)) {
      if (pIdx !== 0 && !isOwner) return { block: false };
      clearMatchTimer(sessionKey);
      invalidateBattleCard(sessionKey);
      delete store.active[sessionKey];
      saveStore(store);
      return { block: true, reply: `🏳️ [${match.players[0].name}] 的决斗邀请已取消，虚惊一场` };
    }
    if (/^拒绝$/i.test(clean)) {
      if (pIdx !== 1) return { block: false };
      clearMatchTimer(sessionKey);
      invalidateBattleCard(sessionKey);
      delete store.active[sessionKey];
      saveStore(store);
      return { block: true, reply: `🏃 [${match.players[1].name}] 选择了战略性撤退，拒绝了 [${match.players[0].name}] 的决斗` };
    }
    if (/^接战$/i.test(clean)) {
      if (pIdx !== 1) return { block: false };
      const [p0, p1] = match.players;
      const maxDaily = Math.max(1, Math.min(30, Math.round(Number(config?.maxDailyPerUser) || 5)));
      const p0Count = Number(store.daily.counts[p0.id]) || 0;
      const p1Count = Number(store.daily.counts[p1.id]) || 0;
      if (p0Count >= maxDaily || p1Count >= maxDaily) {
        clearMatchTimer(sessionKey);
        invalidateBattleCard(sessionKey);
        delete store.active[sessionKey];
        saveStore(store);
        const overName = p1Count >= maxDaily ? p1.name : p0.name;
        return { block: true, reply: `[${overName}] 今天已经打满 ${maxDaily} 局啦，本局邀请已自动取消` };
      }

      if (match.scoreMode === 'standalone') {
        p0.luck = getStandalonePoints(store, sessionKey, p0.id);
        p1.luck = getStandalonePoints(store, sessionKey, p1.id);
      } else {
        if (!isDailyLuckInstalled({ bypassCache: true })) {
          clearMatchTimer(sessionKey);
          invalidateBattleCard(sessionKey);
          delete store.active[sessionKey];
          saveStore(store);
          return { block: true, reply: '「今日人品」插件已被停用或卸载，本局联动邀请已自动取消，重新发起将使用独立积分模式' };
        }
        const expectedLuckDate = match.luckDate || today;
        if (expectedLuckDate !== today) {
          clearMatchTimer(sessionKey);
          invalidateBattleCard(sessionKey);
          delete store.active[sessionKey];
          saveStore(store);
          return { block: true, reply: '今日人品已跨北京时间零点刷新，本局邀请已自动取消，请双方重新测「人品」后再开决斗' };
        }
        const syncCfg = typeof match.syncCrossPlatformIdentity === 'boolean'
          ? { syncCrossPlatformIdentity: match.syncCrossPlatformIdentity }
          : config;
        const e0 = getTodayLuckEntry(sessionKey, p0.id, syncCfg, p0.luckKey || '', expectedLuckDate);
        const e1 = getTodayLuckEntry(sessionKey, p1.id, syncCfg, p1.luckKey || '', expectedLuckDate);
        if (!e0 || !e1) {
          clearMatchTimer(sessionKey);
          invalidateBattleCard(sessionKey);
          delete store.active[sessionKey];
          saveStore(store);
          const missing = [];
          if (!e0) missing.push(p0.name);
          if (!e1) missing.push(p1.name);
          return { block: true, reply: `${missing.join('、')} 今天还没测「人品」或记录不完整，本局邀请已取消，请双方先发「人品」后再开决斗` };
        }
        if (e0.key === e1.key) {
          clearMatchTimer(sessionKey);
          invalidateBattleCard(sessionKey);
          delete store.active[sessionKey];
          saveStore(store);
          return { block: true, reply: '双方指向同一个今日人品账户，本局邀请已自动取消' };
        }
        p0.luck = e0.score;
        p0.luckKey = e0.key;
        p1.luck = e1.score;
        p1.luckKey = e1.key;
      }

      const chamber = buildChamber();
      const p0Bonus = (p0.luck - p1.luck >= 15) ? 1 : 0;
      const p1Bonus = (p1.luck - p0.luck >= 15) ? 1 : 0;
      p0.items = dealItems([], 2 + p0Bonus);
      p1.items = dealItems([], 2 + p1Bonus);

      match.status = 'playing';
      match.allowLanHttpOneBot = Boolean(config?.allowLanHttpOneBot ?? match.allowLanHttpOneBot);
      match.round = 1;
      match.shells = chamber.shells;
      match.publicLive = chamber.liveCount;
      match.publicBlank = chamber.blankCount;
      match.shellInverted = false;
      match.turnIdx = crypto.randomInt(0, 2); // 随机先手
      match.sawActive = false;
      match.cuffedIdx = -1;
      match.cuffUsedThisTurn = false;
      match.cancelRequest = null;
      match.updatedAt = Date.now();

      store.daily.counts[p0.id] = (Number(store.daily.counts[p0.id]) || 0) + 1;
      store.daily.counts[p1.id] = (Number(store.daily.counts[p1.id]) || 0) + 1;
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);

      const bonusMetric = match.scoreMode === 'standalone' ? '决斗积分' : '今日人品';
      const bonusNote = p0Bonus
        ? `✨ [${p0.name}] ${bonusMetric}领先 ≥15，开局多拿 1 件道具`
        : (p1Bonus ? `✨ [${p1.name}] ${bonusMetric}领先 ≥15，开局多拿 1 件道具` : '');
      const maxHp = getMatchMaxHp(match);
      const turnSec = Math.round(getMatchTurnTimeoutMs(match, config) / 1000);
      const introLines = [
        `▶ 行动：发「打他」或「打自己」（空弹打自己继续行动），空仓自动换弹并各补 1 道具（每人最多持 ${MAX_ITEMS} 件）`,
        `▶ 道具：${buildCompactItemCheatSheet()}`,
        `💡 超时 ${turnSec}s 判负（折半扣分）；可发「规则 / 道具 / 战局 / 取消决斗 / 认输」`,
      ];

      const cur = match.players[match.turnIdx];
      const startSummary = `恶魔轮盘开局：[${p0.name}] vs [${p1.name}]（赌注 ${match.stake} 分，[${cur.name}] 先手）`;
      if (canUseBattleCard(sessionKey, config)) {
        dispatchBattleCardAsync(sessionKey, match, log, formatStatusPanel(match), {
          allowLanHttp: Boolean(config?.allowLanHttpOneBot),
        });
        const lines = [
          `🔥 恶魔轮盘开局！[${p0.name}] vs [${p1.name}]（赌注 ${match.stake} 分 · 各 ${maxHp} 血）`,
          ...(bonusNote ? [bonusNote] : []),
          ...introLines,
          `👉 先手：[${cur.name}]（战况图马上送到）`,
        ];
        return { block: true, reply: lines.join('\n'), recordToHistory: true, recordUserMessage: false, historySummary: startSummary };
      }

      const lines = [
        `🔥 恶魔轮盘开局！[${p0.name}] vs [${p1.name}]（赌注 ${match.stake} 分 · 各 ${maxHp} 血）`,
        ...(bonusNote ? [bonusNote] : []),
        ...introLines,
        '',
        formatStatusPanel(match),
      ];
      return { block: true, reply: lines.join('\n'), recordToHistory: true, recordUserMessage: false, historySummary: startSummary };
    }
    return { block: false };
  }

  // 3. 对战进行阶段
  if (/^战局$/i.test(clean)) {
    if (canUseBattleCard(sessionKey, config)) {
      const sent = await trySendBattleCardForQuery(sessionKey, match, log, {
        allowLanHttp: Boolean(config?.allowLanHttpOneBot),
      });
      if (sent) return { block: true, reply: '' };
    }
    return { block: true, reply: formatStatusPanel(match) };
  }
  if (/^催一下$/i.test(clean)) {
    const turnMs = getMatchTurnTimeoutMs(match, config);
    const leftSec = Math.max(0, Math.ceil((turnMs - (Date.now() - match.updatedAt)) / 1000));
    const cur = match.players[match.turnIdx];
    return { block: true, reply: `⏳ 现在轮到 [${cur.name}] 行动，距离超时自动判负还有 ${leftSec} 秒` };
  }

  if (pIdx === -1) return { block: false };

  // 双方协商平局取消（30 秒内对方回复「同意取消」即解散，不扣分）
  if (/^(?:取消决斗|同意取消)$/i.test(clean)) {
    const now = Date.now();
    const pending = match.cancelRequest && (now - match.cancelRequest.at <= CANCEL_REQUEST_TIMEOUT_MS)
      ? match.cancelRequest
      : null;

    if (/^同意取消$/i.test(clean)) {
      if (!pending || pending.byIdx === pIdx) return { block: false };
      clearMatchTimer(sessionKey);
      invalidateBattleCard(sessionKey);
      const [cp0, cp1] = match.players;
      delete store.active[sessionKey];
      saveStore(store);
      return {
        block: true,
        reply: '🤝 双方同意取消，本局恶魔轮盘已平局解散，不扣分',
        recordToHistory: true,
        recordUserMessage: false,
        historySummary: `恶魔轮盘平局取消：[${cp0.name}] vs [${cp1.name}]（不扣分）`,
      };
    }

    if (pending && pending.byIdx !== pIdx) {
      clearMatchTimer(sessionKey);
      invalidateBattleCard(sessionKey);
      const [cp0, cp1] = match.players;
      delete store.active[sessionKey];
      saveStore(store);
      return {
        block: true,
        reply: '🤝 双方同意取消，本局恶魔轮盘已平局解散，不扣分',
        recordToHistory: true,
        recordUserMessage: false,
        historySummary: `恶魔轮盘平局取消：[${cp0.name}] vs [${cp1.name}]（不扣分）`,
      };
    }
    match.cancelRequest = { byIdx: pIdx, at: now };
    saveStore(store);
    const requester = match.players[pIdx];
    const other = match.players[1 - pIdx];
    return {
      block: true,
      reply: `🤝 [${requester.name}] 请求平局取消本局（不扣分），请 [${other.name}] 在 30 秒内回复「同意取消」确认；单方退出请发「认输」`,
    };
  }

  if (/^认输$/i.test(clean)) {
    const loser = match.players[pIdx];
    const finished = finishMatch(store, sessionKey, match, 1 - pIdx, `🏳️ [${loser.name}] 当场举手投降啦`, { summaryTag: '对方认输', config });
    return {
      block: true,
      reply: finished.reply,
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: finished.summary,
    };
  }

  if (pIdx !== match.turnIdx) {
    const cur = match.players[match.turnIdx];
    return { block: true, reply: `别急嘛，现在是 [${cur.name}] 的回合哦` };
  }

  const me = match.players[pIdx];
  const opp = match.players[1 - pIdx];

  // 3a. 使用道具
  const itemKey = ITEM_ALIASES.get(clean);
  if (itemKey) {
    const idx = me.items.indexOf(itemKey);
    if (idx === -1) {
      return { block: true, reply: `你包里没有「${ITEMS[itemKey].name}」哦（当前道具：${formatItems(me.items)}）` };
    }

    if (itemKey === 'saw') {
      if (match.sawActive) {
        return { block: true, reply: '枪管已经锯短啦，这发本来就是双倍伤害，省着点用' };
      }
      me.items.splice(idx, 1);
      match.sawActive = true;
      match.updatedAt = Date.now();
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);
      return {
        block: true,
        reply: `🪚 [${me.name}] 锯短了枪管！下一发如果是实弹将造成 2 点伤害\n👉 请继续发「打他」「打自己」或使用其他道具`,
      };
    }

    if (itemKey === 'cig') {
      const maxHp = getMatchMaxHp(match);
      if (me.hp >= maxHp) {
        return { block: true, reply: `你现在已经满血（${maxHp} 血）啦，抽华子也回不了血，先留着吧` };
      }
      me.items.splice(idx, 1);
      me.hp = Math.min(maxHp, me.hp + 1);
      match.updatedAt = Date.now();
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);
      return {
        block: true,
        reply: `🚬 [${me.name}] 深吸一口华子，血量回复至 ${formatHp(me.hp, maxHp)}\n👉 请继续发「打他」「打自己」或使用其他道具`,
      };
    }

    if (itemKey === 'cuffs') {
      if (match.cuffedIdx === 1 - pIdx || match.cuffUsedThisTurn) {
        return { block: true, reply: '对方已经被铐住了，不能无限连铐哦' };
      }
      me.items.splice(idx, 1);
      match.cuffedIdx = 1 - pIdx;
      match.cuffUsedThisTurn = true;
      match.updatedAt = Date.now();
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);
      return {
        block: true,
        reply: `⛓️ [${me.name}] 给 [${opp.name}] 戴上了手铐！对手下回合将被跳过\n👉 请继续发「打他」「打自己」或使用其他道具`,
      };
    }

    if (itemKey === 'inverter') {
      if (match.shells.length === 0) {
        return { block: true, reply: '弹仓已经空啦' };
      }
      me.items.splice(idx, 1);
      match.shells[0] = match.shells[0] === 'live' ? 'blank' : 'live';
      match.shellInverted = !match.shellInverted;
      match.updatedAt = Date.now();
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);
      return {
        block: true,
        reply: `🔄 [${me.name}] 启动了逆转器！当前枪膛这发子弹的实/空属性已反转\n👉 请继续发「打他」「打自己」或使用其他道具`,
      };
    }

    if (itemKey === 'drink') {
      me.items.splice(idx, 1);
      const popped = match.shells.shift();
      const origPopped = match.shellInverted ? (popped === 'live' ? 'blank' : 'live') : popped;
      match.shellInverted = false;
      if (origPopped === 'live') match.publicLive = Math.max(0, (match.publicLive || 0) - 1);
      else match.publicBlank = Math.max(0, (match.publicBlank || 0) - 1);
      const label = popped === 'live' ? '💥 实弹' : '💨 空弹';
      let reloadNote = '';
      if (match.shells.length === 0) {
        const chamber = buildChamber();
        match.round += 1;
        match.shells = chamber.shells;
        match.publicLive = chamber.liveCount;
        match.publicBlank = chamber.blankCount;
        match.shellInverted = false;
        match.sawActive = false;
        match.players[0].items = dealItems(match.players[0].items, 1);
        match.players[1].items = dealItems(match.players[1].items, 1);
        reloadNote = `\n🔄 弹仓退空了，自动装填第 ${match.round} 轮新弹仓并每人补发 1 件道具（最多持 ${MAX_ITEMS} 件）！`;
      }
      match.updatedAt = Date.now();
      saveStore(store);
      scheduleMatchTimer(sessionKey, match, log);
      if (canUseBattleCard(sessionKey, config)) {
        dispatchBattleCardAsync(sessionKey, match, log, formatStatusPanel(match), {
          allowLanHttp: Boolean(config?.allowLanHttpOneBot),
        });
        return {
          block: true,
          reply: `🍺 [${me.name}] 吨吨喝完饮料拉栓退弹——退出来的是一发【${label}】！${reloadNote}\n👉 接下来继续由 [${me.name}] 行动`,
        };
      }
      return {
        block: true,
        reply: `🍺 [${me.name}] 吨吨喝完饮料拉栓退弹——退出来的是一发【${label}】！${reloadNote}\n\n${formatStatusPanel(match)}`,
      };
    }
  }

  // 3b. 开枪
  const shootOpp = /^打他$/i.test(clean);
  const shootSelf = /^打自己$/i.test(clean);
  if (!shootOpp && !shootSelf) return { block: false };

  const shell = match.shells.shift();
  const origShell = match.shellInverted ? (shell === 'live' ? 'blank' : 'live') : shell;
  match.shellInverted = false;
  if (origShell === 'live') match.publicLive = Math.max(0, (match.publicLive || 0) - 1);
  else match.publicBlank = Math.max(0, (match.publicBlank || 0) - 1);
  const dmg = match.sawActive ? 2 : 1;
  match.sawActive = false;

  const events = [];
  let keepTurn = false;

  const maxHp = getMatchMaxHp(match);
  if (shootOpp) {
    if (shell === 'live') {
      opp.hp = Math.max(0, opp.hp - dmg);
      events.push(`💥 砰！！[${me.name}] 朝 [${opp.name}] 开枪——是实弹！造成 ${dmg} 点伤害（${opp.name} 剩余 ${formatHp(opp.hp, maxHp)}）`);
    } else {
      events.push(`💨 咔哒……[${me.name}] 朝 [${opp.name}] 扣下扳机——是空弹，啥事没发生`);
    }
  } else {
    if (shell === 'live') {
      me.hp = Math.max(0, me.hp - dmg);
      events.push(`💥 砰！！[${me.name}] 狠心朝自己开枪——居然是实弹！！自损 ${dmg} 血（${me.name} 剩余 ${formatHp(me.hp, maxHp)}）`);
    } else {
      keepTurn = true;
      events.push(`😎 咔哒！[${me.name}] 朝自己开枪——是空弹！赌命成功，继续保持行动权`);
    }
  }

  // 胜负判定
  if (opp.hp <= 0) {
    const finished = finishMatch(store, sessionKey, match, pIdx, events.join('\n'), { config });
    return {
      block: true,
      reply: finished.reply,
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: finished.summary,
    };
  }
  if (me.hp <= 0) {
    const finished = finishMatch(store, sessionKey, match, 1 - pIdx, events.join('\n'), { summaryTag: '自爆出局', config });
    return {
      block: true,
      reply: finished.reply,
      recordToHistory: true,
      recordUserMessage: false,
      historySummary: finished.summary,
    };
  }

  // 决定下一回合归属
  if (!keepTurn) {
    if (match.cuffedIdx === 1 - pIdx) {
      match.cuffedIdx = -1;
      events.push(`⛓️ [${opp.name}] 手铐生效跳过一回合`);
    } else {
      match.turnIdx = 1 - pIdx;
      match.cuffUsedThisTurn = false;
    }
  }

  // 弹仓打空自动换弹 + 补道具
  if (match.shells.length === 0) {
    const chamber = buildChamber();
    match.round += 1;
    match.shells = chamber.shells;
    match.publicLive = chamber.liveCount;
    match.publicBlank = chamber.blankCount;
    match.shellInverted = false;
    match.players[0].items = dealItems(match.players[0].items, 1);
    match.players[1].items = dealItems(match.players[1].items, 1);
    events.push(`🔄 弹仓打空！重新装填第 ${match.round} 轮弹仓，双方各补发 1 件道具（最多持 ${MAX_ITEMS} 件）`);
  }

  match.updatedAt = Date.now();
  saveStore(store);
  scheduleMatchTimer(sessionKey, match, log);

  if (canUseBattleCard(sessionKey, config)) {
    const nextPlayer = match.players[match.turnIdx];
    events.push(
      match.turnIdx === pIdx
        ? `👉 接下来继续由 [${nextPlayer.name}] 行动`
        : `👉 接下来轮到 [${nextPlayer.name}] 的回合`,
    );
    dispatchBattleCardAsync(sessionKey, match, log, formatStatusPanel(match), {
      allowLanHttp: Boolean(config?.allowLanHttpOneBot),
    });
    return {
      block: true,
      reply: events.join('\n'),
    };
  }

  return {
    block: true,
    reply: `${events.join('\n')}\n\n${formatStatusPanel(match)}`,
  };
}

export default {
  id: 'group-duel',
  name: '恶魔轮盘',
  capsuleLabel: '恶魔轮盘',
  version: '1.12.1',
  description: '0-Token 群聊恶魔轮盘精简版：默认 4 血 + 5 种战术道具（每人最多持 3 件）+ 120s 超时折半结算 + 16-bit 像素战况卡自动出图；支持与今日人品（daily-luck）无缝联动掠夺，也支持未安装今日人品时自动切换独立决斗积分模式。',
  author: 'evencyan',
  license: 'MIT',
  homepage: '',
  module: 'daily',
  tags: ['娱乐', '游戏', '决斗', '轮盘', '人品联动'],
  menuGroup: '娱乐互动',
  menuAliases: ['恶魔轮盘', '轮盘', '决斗', '恶魔轮盘决斗'],
  menuCommands: [
    { cmd: '决斗', usage: '决斗 @某人 [赌注]', desc: '发起恶魔轮盘对决（赌注范围可配置，默认 5~20 分 / 押 10 分；装有人品插件时掠夺今日人品分，否则走独立积分）', scope: 'group' },
    { cmd: '接战 / 拒绝 / 取消决斗', usage: '接战 / 拒绝 / 取消决斗（局内可双方「同意取消」）', desc: '应战、拒绝或撤回邀请，局内协商平局散桌', scope: 'group' },
    { cmd: '打他 / 打自己', usage: '打他 / 打自己', desc: '轮到你时开枪（空弹打自己无伤且保留回合继续行动）', scope: 'group' },
    { cmd: '使用道具', usage: '饮料 / 锯子 / 手铐 / 华子 / 逆转', desc: '开枪前直接发道具名使用（每人最多持 3 件，可连用）', scope: 'group' },
    { cmd: '决斗规则 / 决斗榜', usage: '决斗规则 / 道具说明 / 战局 / 催一下 / 认输 / 决斗榜', desc: '查看规则、道具、当前战况图或本群战绩榜（局内可简发「规则」「道具」）', scope: 'group' },
    { cmd: '终止决斗', usage: '终止决斗', desc: '管理员（或群管理）强制中止本群当前恶魔轮盘对局（不扣分）', scope: 'group', ownerOnly: true },
  ],
  settings: [
    {
      key: 'enableBattleCard',
      label: '启用 16-bit 像素战况图卡片',
      type: 'boolean',
      default: true,
      description: '开局、开枪切换回合、饮料退弹及查「战局」时自动发送本地合成的像素战况图（失败自动回退纯文字）。',
    },
    {
      key: 'allowLanHttpOneBot',
      label: '允许向内网明文 HTTP OneBot 地址推送',
      type: 'boolean',
      default: false,
      description: '默认仅允许向本机回环 HTTP（127.0.0.1 / localhost / ::1）或 HTTPS OneBot 地址发送战况图与超时播报。开启此项后，如配置了 OneBot 访问令牌（httpAccessToken），令牌会随内网 HTTP 请求以明文传输；如需保护令牌请改用 HTTPS。',
    },
    {
      key: 'maxHp',
      label: '初始与血量上限',
      type: 'number',
      default: DEFAULT_MAX_HP,
      min: 3,
      max: 6,
      step: 1,
      description: '默认 4 血（实弹扣 1 血，锯子使本发实弹伤害变为 2 血且不可叠加）。',
    },
    {
      key: 'turnTimeoutSec',
      label: '单回合超时自动判负（秒）',
      type: 'number',
      default: DEFAULT_TURN_TIMEOUT_SEC,
      min: 30,
      max: 300,
      step: 10,
      description: '轮到某方超过该秒数未操作时自动判负，仅结算设定赌注的一半（默认 120 秒）。',
    },
    {
      key: 'minStake',
      label: '最小赌注（分）',
      type: 'number',
      default: DEFAULT_MIN_STAKE,
      min: HARD_MIN_STAKE,
      max: HARD_MAX_STAKE,
      step: 1,
      description: '单局允许下注的最低分数（默认 5 分，范围 1~500）。',
    },
    {
      key: 'maxStake',
      label: '最大赌注（分）',
      type: 'number',
      default: DEFAULT_MAX_STAKE,
      min: HARD_MIN_STAKE,
      max: HARD_MAX_STAKE,
      step: 1,
      description: '单局允许下注的最高分数（默认 20 分，范围 1~500；若小于最小赌注会自动互换）。',
    },
    {
      key: 'defaultStake',
      label: '默认赌注（分）',
      type: 'number',
      default: DEFAULT_STAKE,
      min: HARD_MIN_STAKE,
      max: HARD_MAX_STAKE,
      step: 1,
      description: '发起「决斗 @某人」未指定赌注时的默认押分（默认 10 分，超出最小/最大赌注时自动收束至范围内）。',
    },
    {
      key: 'maxDailyPerUser',
      label: '每人每日最多决斗局数',
      type: 'number',
      default: 5,
      min: 1,
      max: 30,
      step: 1,
      description: '限制每人每天可参与的决斗次数，防止反复刷分。',
    },
    {
      key: 'namePriority',
      label: '成员显示名优先策略',
      type: 'select',
      default: 'group_card',
      options: [
        { value: 'group_card', label: '仅群名片 / QQ 昵称（默认，不读取好友备注防泄露）' },
        { value: 'group_card_then_remark', label: '优先群名片 / QQ 昵称，查不到时回退好友备注' },
        { value: 'remark', label: '优先好友备注，查不到时回退群名片 / QQ 昵称' },
      ],
      description: '控制决斗播报与战绩榜显示成员名字的优先级；默认不读取机器人好友备注，避免在群聊暴露私密备注名。',
    },
    {
      key: 'syncCrossPlatformIdentity',
      label: '跨平台（QQ ↔ 微信）同步人品分联动',
      type: 'boolean',
      default: true,
      description: '读取控制台的主人双端绑定、identityLinks 与联动群 memberAliases，使已绑定的微信账号与 QQ 账号共享同一份今日人品分。',
    },
  ],

  hooks: {
    onMessage: async (ctx) => {
      if (isUserBannedByGroupBan(ctx.sessionKey, ctx.userId, ctx.isOwner)) {
        return { block: false };
      }
      return handleDuelMessage(ctx);
    },
  },

  actions: {
    viewStatus: {
      label: '查看活跃对局与战绩',
      description: '查看当前各群正在进行的恶魔轮盘对局及历史战绩统计',
      run: async () => {
        const store = loadStore();
        return {
          scoreMode: isDailyLuckInstalled() ? 'daily-luck' : 'standalone',
          storeFile: STORE_FILE,
          activeCount: Object.keys(store.active).length,
          active: store.active,
          daily: store.daily,
          stats: store.stats,
        };
      },
    },
    clearActive: {
      label: '清空卡住的活跃对局',
      description: '强制结束所有进行中的对局（对已确定裁决的待结算对局会优先补完结算，其余不扣分，保留历史战绩）',
      run: async () => {
        const initialStore = loadStore();
        const allKeys = Object.keys(initialStore.active);
        let cleared = 0;
        let finalized = 0;
        let failed = 0;
        const normalCandidates = [];
        for (const sk of allKeys) {
          const freshStore = loadStore();
          const m = freshStore.active[sk];
          if (!m) continue;
          const committed = !(m.status === 'settling' || m.pendingVerdict)
            ? findCommittedLuckSettlement(m)
            : null;
          if (m.status === 'settling' || m.pendingVerdict || committed) {
            try {
              finalizePendingVerdict(freshStore, sk, m, null, committed);
              finalized += 1;
            } catch {
              failed += 1;
            }
          } else {
            normalCandidates.push(sk);
          }
        }
        if (normalCandidates.length > 0) {
          const cleanStore = loadStore();
          const removedKeys = [];
          for (const sk of normalCandidates) {
            const m = cleanStore.active[sk];
            if (!m) continue;
            const committed = !(m.status === 'settling' || m.pendingVerdict)
              ? findCommittedLuckSettlement(m)
              : null;
            if (m.status === 'settling' || m.pendingVerdict || committed) continue;
            delete cleanStore.active[sk];
            removedKeys.push(sk);
          }
          if (removedKeys.length > 0) {
            saveStore(cleanStore);
            for (const sk of removedKeys) {
              clearMatchTimer(sk);
              invalidateBattleCard(sk);
              cleared += 1;
            }
          }
        }
        return { cleared, finalized, failed };
      },
    },
  },
};
