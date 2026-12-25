import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SANDBOX_HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const STORE_FILE = path.join(SANDBOX_HOME, 'group-ban-state.json');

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
  return path.resolve(__dirname, '..', '..', 'state');
}

const DATA_STATE_DIR = resolveDataStateDir();
const DATA_ROOT_DIR = path.dirname(DATA_STATE_DIR);

const MAX_DURATION_MS = 3650 * 86_400_000;
const COUNT_FLUSH_INTERVAL_MS = 3_000;
const IDENTITY_CACHE_TTL_MS = 15_000;

let lastValidStore = null;
let lastStoreMtimeMs = -1;
let lastCountFlushAt = 0;
let pendingFlushTimer = null;
const pendingCountIncrements = new Map(); // key: "g:<sk>:<uid>" | "G:<uid>" -> { count, lastBlockedAt }

function emptyStore() {
  return {
    version: 1,
    updatedAt: Date.now(),
    groups: Object.create(null), // sessionKey -> { [userId]: { id, name, bannedAt, expiresAt, by, reason, blockedCount, lastBlockedAt } }
    global: Object.create(null), // userId -> { id, name, bannedAt, expiresAt, by, reason, blockedCount, lastBlockedAt }
  };
}

function normalizeStoreObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('invalid ban store root');
  }
  const store = emptyStore();
  if (Number.isFinite(Number(raw.updatedAt))) store.updatedAt = Number(raw.updatedAt);
  if (raw.groups && typeof raw.groups === 'object' && !Array.isArray(raw.groups)) {
    for (const [sk, map] of Object.entries(raw.groups)) {
      if (!sk || !map || typeof map !== 'object' || Array.isArray(map)) continue;
      store.groups[sk] = Object.create(null);
      for (const [uid, rec] of Object.entries(map)) {
        if (uid && rec && typeof rec === 'object' && !Array.isArray(rec)) {
          store.groups[sk][String(uid)] = { ...rec, id: String(uid) };
        }
      }
    }
  }
  if (raw.global && typeof raw.global === 'object' && !Array.isArray(raw.global)) {
    for (const [uid, rec] of Object.entries(raw.global)) {
      if (uid && rec && typeof rec === 'object' && !Array.isArray(rec)) {
        store.global[String(uid)] = { ...rec, id: String(uid) };
      }
    }
  }
  return store;
}

function applyPendingIncrementsToStore(store) {
  let applied = false;
  for (const [key, delta] of pendingCountIncrements.entries()) {
    if (!delta || delta.count <= 0) continue;
    let rec = null;
    if (key.startsWith('G:')) {
      rec = store.global?.[key.slice(2)] || null;
    } else if (key.startsWith('g:')) {
      const sep = key.lastIndexOf('\u0000');
      if (sep > 2) {
        const sk = key.slice(2, sep);
        const uid = key.slice(sep + 1);
        rec = store.groups?.[sk]?.[uid] || null;
      }
    }
    if (rec) {
      rec.blockedCount = (Number(rec.blockedCount) || 0) + delta.count;
      rec.lastBlockedAt = Math.max(Number(rec.lastBlockedAt) || 0, delta.lastBlockedAt || 0);
      applied = true;
    }
  }
  pendingCountIncrements.clear();
  return applied;
}

function loadStoreStrict({ useCache = false } = {}) {
  try {
    let st = null;
    try {
      st = fs.statSync(STORE_FILE);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        lastStoreMtimeMs = -1;
        const empty = emptyStore();
        lastValidStore = empty;
        pendingCountIncrements.clear();
        return { ok: true, existed: false, store: empty };
      }
      throw err;
    }
    if (useCache && lastValidStore && st.mtimeMs === lastStoreMtimeMs) {
      return { ok: true, existed: true, store: lastValidStore };
    }
    const rawText = fs.readFileSync(STORE_FILE, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(rawText);
    const store = normalizeStoreObject(parsed);
    applyPendingIncrementsToStore(store);
    lastValidStore = store;
    lastStoreMtimeMs = st.mtimeMs;
    return { ok: true, existed: true, store };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function writeJsonAtomic(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const rand = crypto.randomBytes(4).toString('hex');
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  const data = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function saveStore(store) {
  applyPendingIncrementsToStore(store);
  const payload = {
    version: 1,
    updatedAt: Date.now(),
    groups: store.groups,
    global: store.global,
  };
  writeJsonAtomic(STORE_FILE, payload);
  lastValidStore = store;
  try {
    lastStoreMtimeMs = fs.statSync(STORE_FILE).mtimeMs;
  } catch {
    lastStoreMtimeMs = -1;
  }
  if (pendingFlushTimer) {
    clearTimeout(pendingFlushTimer);
    pendingFlushTimer = null;
  }
}

function schedulePendingCountFlush() {
  if (pendingFlushTimer) return;
  const timer = setTimeout(() => {
    pendingFlushTimer = null;
    if (pendingCountIncrements.size === 0) return;
    const loaded = loadStoreStrict();
    if (!loaded.ok) return;
    try {
      saveStore(loaded.store);
    } catch {}
  }, COUNT_FLUSH_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  pendingFlushTimer = timer;
}

function pruneExpired(store, now = Date.now()) {
  let changed = false;
  for (const [uid, rec] of Object.entries(store.global)) {
    if (rec?.expiresAt && Number(rec.expiresAt) > 0 && Number(rec.expiresAt) <= now) {
      delete store.global[uid];
      changed = true;
    }
  }
  for (const [sk, map] of Object.entries(store.groups)) {
    for (const [uid, rec] of Object.entries(map)) {
      if (rec?.expiresAt && Number(rec.expiresAt) > 0 && Number(rec.expiresAt) <= now) {
        delete map[uid];
        changed = true;
      }
    }
    if (Object.keys(map).length === 0) {
      delete store.groups[sk];
      changed = true;
    }
  }
  return changed;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function isGroupSession(sessionKey, kind, isGroup) {
  if (kind === 'group' || isGroup === true) return true;
  if (kind === 'private' || isGroup === false) return false;
  return /(?:^|:)group:/i.test(String(sessionKey || ''));
}

function detectPlatform(sessionKey) {
  const s = String(sessionKey || '').toLowerCase();
  if (s.startsWith('wechat:')) return 'wechat';
  return 'qq';
}

function normalizeNamePriority(config) {
  const v = String(config?.namePriority || 'group_card').trim();
  if (v === 'remark' || v === 'group_card_then_remark' || v === 'group_card') return v;
  return 'group_card';
}

let banIdentityCache = { checkedAt: 0, peersById: new Map(), wxIdEntries: null };

function loadIdentityCache() {
  const now = Date.now();
  const skipCache = process.env.GROUP_BAN_NO_CACHE === '1';
  if (!skipCache && banIdentityCache.checkedAt > 0 && (now - banIdentityCache.checkedAt) < IDENTITY_CACHE_TTL_MS) {
    return banIdentityCache;
  }
  const peersById = new Map();
  const cfg = readJsonSafe(path.join(DATA_ROOT_DIR, 'config.json')) || {};
  const idMapRaw = readJsonSafe(path.join(DATA_STATE_DIR, 'wechat-id-map.json')) || {};
  const idEntries = (idMapRaw.entries && typeof idMapRaw.entries === 'object') ? idMapRaw.entries : idMapRaw;

  const linkGroup = (ids) => {
    const clean = [...new Set(ids.map((x) => String(x ?? '').trim()).filter(Boolean))];
    if (clean.length < 2) return;
    for (const a of clean) {
      const k = a.toLowerCase();
      let set = peersById.get(k);
      if (!set) {
        set = new Set();
        peersById.set(k, set);
      }
      for (const b of clean) set.add(b);
    }
  };

  const expandWx = (rawRef) => {
    const clean = String(rawRef ?? '').trim()
      .replace(/^wechat:(?:private:)?/i, '')
      .replace(/^private:/i, '')
      .trim();
    const res = clean ? [clean] : [];
    if (clean && idEntries && typeof idEntries === 'object') {
      const cleanLow = clean.toLowerCase();
      for (const [k, entry] of Object.entries(idEntries)) {
        if (!entry || typeof entry !== 'object' || entry.is_group === true || String(k).startsWith('g:')) continue;
        const cands = [entry.id, entry.wxid, entry.wechatId, entry.alias, entry.key, entry.raw_id, entry.rawId]
          .map((v) => String(v ?? '').trim())
          .filter(Boolean);
        if (cands.some((c) => c.toLowerCase() === cleanLow)) {
          res.push(...cands);
        }
      }
    }
    return res;
  };

  const bindPair = (qqRaw, wxRaw) => {
    const qq = String(qqRaw ?? '').trim()
      .replace(/^qq:(?:private:)?/i, '')
      .replace(/^private:/i, '')
      .trim();
    if (!/^\d{4,20}$/.test(qq)) return;
    linkGroup([qq, ...expandWx(wxRaw)]);
  };

  if (Array.isArray(cfg.socialV2?.identityLinks)) {
    for (const l of cfg.socialV2.identityLinks) {
      if (l && l.enabled !== false) {
        bindPair(l.qq ?? l.qqId, l.wechat ?? l.wechatId ?? l.wx);
      }
    }
  }
  if (Array.isArray(cfg.socialV2?.memoryV2?.linkedGroups)) {
    for (const g of cfg.socialV2.memoryV2.linkedGroups) {
      if (!g || g.enabled === false || !Array.isArray(g.memberAliases)) continue;
      for (const a of g.memberAliases) {
        if (a && a.qqUserId && a.wxUserId) bindPair(a.qqUserId, a.wxUserId);
      }
    }
  }
  // 同一微信用户在 wechat-id-map.json 中的多种标识（数字映射 ID / wxid / wechatId）也互相打通
  if (idEntries && typeof idEntries === 'object') {
    for (const [k, entry] of Object.entries(idEntries)) {
      if (!entry || typeof entry !== 'object' || entry.is_group === true || String(k).startsWith('g:')) continue;
      const cands = [entry.id, entry.wxid, entry.wechatId, entry.alias, entry.raw_id, entry.rawId]
        .map((v) => String(v ?? '').trim())
        .filter(Boolean);
      if (cands.length >= 2) linkGroup(cands);
    }
  }

  banIdentityCache = { checkedAt: now, peersById, wxIdEntries: idEntries };
  return banIdentityCache;
}

function getLinkedPeerIds(userId) {
  const uid = String(userId ?? '').trim();
  const out = new Set(uid ? [uid] : []);
  if (!uid) return out;
  const cache = loadIdentityCache();
  const peers = cache.peersById.get(uid.toLowerCase());
  if (peers) {
    for (const p of peers) out.add(p);
  }
  return out;
}

function expandStaticIdWithWxMap(rawToken) {
  const clean = String(rawToken || '').trim().replace(/^[@＠]/, '');
  if (!clean) return [];
  if (/^\d{4,20}$/.test(clean) || /^wxid_[a-zA-Z0-9_-]+$/i.test(clean)) {
    return [clean, ...getLinkedPeerIds(clean)];
  }
  // 兼容微信号/别名（通过 wechat-id-map.json 解析）
  if (/^[a-zA-Z][a-zA-Z0-9_-]{3,31}$/.test(clean)) {
    const peers = getLinkedPeerIds(clean);
    if (peers.size > 1) return [...peers];
    return [clean];
  }
  return [];
}

function parseConfigGlobalIds(config) {
  const raw = String(config?.globalBannedIds || '').trim();
  if (!raw) return { rawIds: [], matchLowerSet: new Set() };
  const rawList = raw
    .split(/[\r\n\s,，;；]+/)
    .map((s) => s.trim().replace(/^[@＠]/, ''))
    .filter((s) => /^\d{4,20}$/.test(s) || /^wxid_[a-zA-Z0-9_-]+$/i.test(s) || /^[a-zA-Z][a-zA-Z0-9_-]{3,31}$/.test(s));
  const rawIds = [...new Set(rawList)];
  const matchLowerSet = new Set();
  for (const token of rawIds) {
    matchLowerSet.add(token.toLowerCase());
    for (const expanded of expandStaticIdWithWxMap(token)) {
      matchLowerSet.add(String(expanded).toLowerCase());
    }
  }
  return { rawIds, matchLowerSet };
}

function parseDurationSpec(token) {
  const s = String(token || '').trim();
  if (!s) return null;
  if (/^(?:永久|perm|permanent|forever)$/i.test(s)) {
    return { permanent: true, ms: 0 };
  }
  if (/^(?:半小时|半个小时|半钟头)$/u.test(s)) {
    return { permanent: false, ms: 30 * 60_000 };
  }
  if (/^一刻钟$/u.test(s)) {
    return { permanent: false, ms: 15 * 60_000 };
  }
  const partRe = /(\d{1,5})(s|sec|秒|m|min|分钟|分|h|hr|小时|时|d|day|天)/gi;
  let totalMs = 0;
  let consumed = 0;
  let matchedAny = false;
  let m;
  while ((m = partRe.exec(s)) !== null) {
    if (m.index !== consumed) return null;
    consumed = m.index + m[0].length;
    matchedAny = true;
    const n = Number(m[1]);
    if (!Number.isFinite(n) || n <= 0) return null;
    const unit = m[2].toLowerCase();
    if (unit === 's' || unit === 'sec' || unit === '秒') totalMs += n * 1000;
    else if (unit === 'm' || unit === 'min' || unit === '分' || unit === '分钟') totalMs += n * 60_000;
    else if (unit === 'h' || unit === 'hr' || unit === '小时' || unit === '时') totalMs += n * 3_600_000;
    else if (unit === 'd' || unit === 'day' || unit === '天') totalMs += n * 86_400_000;
  }
  if (!matchedAny || consumed !== s.length || totalMs <= 0) return null;
  return { permanent: false, ms: Math.min(totalMs, MAX_DURATION_MS) };
}

function formatDurationLeft(expiresAt, now = Date.now()) {
  if (!expiresAt || Number(expiresAt) <= 0) return '永久';
  const leftMs = Math.max(0, Number(expiresAt) - now);
  if (leftMs < 60_000) return `剩余 ${Math.max(1, Math.ceil(leftMs / 1000))}秒`;
  if (leftMs < 3_600_000) return `剩余 ${Math.ceil(leftMs / 60_000)}分钟`;
  if (leftMs < 86_400_000) return `剩余 ${(leftMs / 3_600_000).toFixed(1)}小时`;
  return `剩余 ${(leftMs / 86_400_000).toFixed(1)}天`;
}

function sanitizeReason(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 80);
}

function isExplicitIdToken(token) {
  const s = String(token || '').trim().replace(/^[@＠]/, '');
  return /^\d{4,20}$/.test(s) || /^wxid_[a-zA-Z0-9_-]+$/i.test(s);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripMentionsFromArgs(argsText, mentions) {
  let rest = String(argsText || '').trim();
  const mentionTargets = [];
  if (!Array.isArray(mentions) || mentions.length === 0) {
    return { rest, mentionTargets };
  }

  const seenIds = new Set();
  const stripTokens = [];
  for (const m of mentions) {
    if (!m || typeof m !== 'object') continue;
    const uid = String(m.userId ?? m.user_id ?? '').trim();
    const nm = String(m.name ?? '').trim();
    if (nm) stripTokens.push(nm);
    if (uid) stripTokens.push(uid);
    if (m.isSelf === true) continue;
    if (uid && !seenIds.has(uid)) {
      seenIds.add(uid);
      mentionTargets.push({ id: uid, name: nm });
    }
  }

  // 先按长度倒序剥离 @群名片 / @QQ号（支持含空格的群名片）
  const uniqueTokens = [...new Set(stripTokens)].sort((a, b) => b.length - a.length);
  for (const tok of uniqueTokens) {
    const re = new RegExp(`[@＠]${escapeRegExp(tok)}(?=\\s|$)`, 'gi');
    rest = rest.replace(re, ' ');
  }
  rest = rest.replace(/\s{2,}/g, ' ').trim();
  return { rest, mentionTargets };
}

function extractExplicitReason(text) {
  const m = /(?:^|\s)(?:原因|理由|reason)[：:]\s*(.+)$/i.exec(text);
  if (!m) return { before: text, reason: '' };
  return {
    before: text.slice(0, m.index).trim(),
    reason: sanitizeReason(m[1]),
  };
}

function parseBanCommandArgs(argsText, mentions, isGroupNow) {
  const { rest: afterMentions, mentionTargets } = stripMentionsFromArgs(argsText, mentions);
  const { before: textWithoutExplicitReason, reason: explicitReason } = extractExplicitReason(afterMentions);

  let tokens = textWithoutExplicitReason ? textWithoutExplicitReason.split(/\s+/).filter(Boolean) : [];
  let isGlobal = false;
  if (tokens.length > 0 && /^(?:global|all|全局)$/i.test(tokens[0])) {
    isGlobal = true;
    tokens.shift();
  }
  if (!isGlobal && !isGroupNow) {
    isGlobal = true;
  }

  let durationSpec = null;
  let reason = explicitReason;
  const textTargetTokens = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i];
    const hasTargetAlready = mentionTargets.length > 0 || textTargetTokens.length > 0;
    if (!durationSpec && hasTargetAlready) {
      const parsedDur = parseDurationSpec(tk);
      if (parsedDur) {
        durationSpec = parsedDur;
        const tail = tokens.slice(i + 1).join(' ').trim();
        if (tail && !reason) reason = sanitizeReason(tail);
        break;
      }
    }
    if (mentionTargets.length > 0 && !isExplicitIdToken(tk) && !/^[@＠]/.test(tk)) {
      const tail = tokens.slice(i).join(' ').trim();
      if (tail && !reason) reason = sanitizeReason(tail);
      break;
    }
    textTargetTokens.push(tk);
  }

  return {
    isGlobal,
    mentionTargets,
    textTargetTokens,
    durationMs: durationSpec && !durationSpec.permanent ? durationSpec.ms : 0,
    reason,
  };
}

function collectKnownMembers(sessionKey, config = null) {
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

  const pSession = mode === 'group_card_then_remark' ? 4 : 3;
  const pNick = mode === 'group_card_then_remark' ? 3 : 2;
  const pRemark = mode === 'remark' ? 5 : (mode === 'group_card_then_remark' ? 2 : 0);

  // 1. 当前会话最近消息（包含实时群名片）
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
  // 2. 同平台其他会话兜底
  if (sv2?.conversations && typeof sv2.conversations === 'object') {
    for (const [sk, c] of Object.entries(sv2.conversations)) {
      if (sk === sessionKey || !c || detectPlatform(sk) !== platform) continue;
      if (Array.isArray(c.recentMessages)) {
        for (const m of c.recentMessages) {
          if (m && !m.isSelf && m.userId != null) add(m.userId, m.sender, 1, false);
        }
      }
    }
  }
  // 3. 同平台联系人缓存兜底
  const cc = readJsonSafe(path.join(DATA_STATE_DIR, 'contacts-cache.json'));
  if (Array.isArray(cc?.friends)) {
    for (const f of cc.friends) {
      if (!f || f.user_id == null) continue;
      if (f.platform && String(f.platform).toLowerCase() !== platform) continue;
      if (pRemark > 0 && f.remark) add(f.user_id, f.remark, pRemark, false);
      if (f.nickname) add(f.user_id, f.nickname, pNick, false);
    }
  }
  return byId;
}

function resolveTarget(rawToken, sessionKey, store, config = null, membersCache = null) {
  const token = String(rawToken || '').trim();
  if (!token) return { ok: false, error: '目标为空' };
  const cleaned = token.replace(/^[@＠]/, '').trim();
  if (!cleaned) return { ok: false, error: '目标为空' };

  const members = membersCache || collectKnownMembers(sessionKey, config);

  // 直接给 QQ 号 / 微信映射 ID / wxid
  if (/^\d{4,20}$/.test(cleaned) || /^wxid_[a-zA-Z0-9_-]+$/i.test(cleaned)) {
    const known = members.get(cleaned);
    const existing = store.groups?.[sessionKey]?.[cleaned] || store.global?.[cleaned];
    return {
      ok: true,
      id: cleaned,
      name: known?.primaryName || existing?.name || '',
    };
  }

  // 把现有封禁记录里记过的名字也并入搜索池（方便 /unban @昵称）
  const searchPool = new Map();
  for (const [id, rec] of members.entries()) {
    searchPool.set(id, { id, names: new Set(rec.names), primaryName: rec.primaryName, inCurrentSession: rec.inCurrentSession });
  }
  for (const [isGroupBucket, map] of [[true, store.groups?.[sessionKey]], [false, store.global]]) {
    if (!map) continue;
    for (const [id, rec] of Object.entries(map)) {
      let item = searchPool.get(id);
      if (!item) {
        item = { id, names: new Set(), primaryName: rec.name || '', inCurrentSession: isGroupBucket };
        searchPool.set(id, item);
      } else if (isGroupBucket) {
        item.inCurrentSession = true;
      }
      if (rec.name) item.names.add(rec.name);
    }
  }

  const lower = cleaned.toLowerCase();
  const exact = [];
  const partial = [];
  for (const item of searchPool.values()) {
    let matchedExact = false;
    let matchedPartial = false;
    for (const nm of item.names) {
      const nl = nm.toLowerCase();
      if (nl === lower) matchedExact = true;
      else if (nl.includes(lower)) matchedPartial = true;
    }
    if (matchedExact) exact.push(item);
    else if (matchedPartial) partial.push(item);
  }

  const pickBest = (list) => {
    if (list.length <= 1) return list;
    const inCur = list.filter((x) => x.inCurrentSession);
    return inCur.length > 0 ? inCur : list;
  };

  const hits = exact.length > 0 ? pickBest(exact) : pickBest(partial);
  if (hits.length === 1) {
    return { ok: true, id: hits[0].id, name: hits[0].primaryName || cleaned };
  }
  if (hits.length > 1) {
    const list = hits.slice(0, 5).map((h) => `${h.primaryName || '未知'}(${h.id})`).join('、');
    return { ok: false, error: `「${cleaned}」匹配到多位成员，请改用精确 ID：${list}` };
  }
  return { ok: false, error: `找不到成员「${cleaned}」（可能近期未在本群发过言），请直接 @对方 或使用 QQ 号，如 /ban 123456789` };
}

function formatEntry(rec, now = Date.now()) {
  const label = rec.name ? `${rec.name}(${rec.id})` : rec.id;
  const dur = formatDurationLeft(rec.expiresAt, now);
  const cnt = Number(rec.blockedCount) > 0 ? `，已拦截 ${rec.blockedCount} 条` : '';
  const rsn = rec.reason ? ` | 原因：${rec.reason}` : '';
  return `${label} [${dur}${cnt}${rsn}]`;
}

function denyNonOwner(config) {
  if (config?.silentForNonOwner !== false) return { handled: true, reply: '' };
  return { handled: true, reply: '仅管理员可使用封禁指令' };
}

function findGlobalRecordKeyCaseInsensitive(globalMap, candidateId) {
  if (!globalMap || !candidateId) return null;
  if (globalMap[candidateId]) return candidateId;
  const low = String(candidateId).toLowerCase();
  for (const k of Object.keys(globalMap)) {
    if (k.toLowerCase() === low) return k;
  }
  return null;
}

export default {
  id: 'group-ban',
  name: '隐身封禁 (Ban)',
  capsuleLabel: '隐身封禁',
  version: '1.4.0',
  module: 'ops',
  description: '管理员可在群聊/私聊用 /ban、/unban、/banlist 隐身屏蔽指定成员（支持 @精准定位、复合时长、封禁原因与 QQ/微信跨端联动），直接拒收其消息，不入未读与记忆，模型完全不可见。',
  author: 'evencyan',
  license: 'MIT',
  tags: ['群管', '屏蔽', '黑名单', '风控'],
  menuGroup: '群管运维',
  menuAliases: ['成员封禁', '封禁', '隐身封禁', 'ban'],
  menuCommands: [
    {
      cmd: '/ban',
      usage: '/ban @某人 [时长如30m/1h30m/1d/永久] [原因]（支持 /ban global）',
      desc: '本群或全局隐身屏蔽该成员（机器人完全拒收其消息）',
      scope: 'all',
      ownerOnly: true,
    },
    {
      cmd: '/unban',
      usage: '/unban @某人 | /unban all | /unban global @某人',
      desc: '解除成员的隐身屏蔽（支持跨端联动解封）',
      scope: 'all',
      ownerOnly: true,
    },
    {
      cmd: '/banlist',
      usage: '/banlist [all]',
      desc: '查看本群/全局（或跨群全部）封禁名单、剩余时长与拦截计数',
      scope: 'all',
      ownerOnly: true,
    },
  ],
  settings: [
    {
      key: 'globalBannedIds',
      label: '静态全局封禁 ID（可选）',
      type: 'textarea',
      default: '',
      description: '用逗号或换行分隔多个 QQ 号 / 微信映射 ID / wxid / 微信号，所有群和私聊均直接拒收其消息。',
      placeholder: '例如：123456789, 987654321',
    },
    {
      key: 'syncCrossPlatformGlobalBan',
      label: '全局封禁跨平台联动（QQ ↔ 微信）',
      type: 'boolean',
      default: true,
      description: '开启后，对已绑定 QQ/微信身份的成员执行全局封禁或解封时，另一端绑定账号也会同步生效。',
    },
    {
      key: 'silentForNonOwner',
      label: '非管理员输入 /ban 时静默忽略',
      type: 'boolean',
      default: true,
      description: '开启后，普通群友尝试发送 /ban 等指令不会得到任何回复，避免被刷屏试探。',
    },
    {
      key: 'replyOnCommand',
      label: '管理员操作后在群内回执',
      type: 'boolean',
      default: true,
      description: '关闭后管理员发送 /ban 或 /unban 将静默生效，不在群里发提示。',
    },
    {
      key: 'namePriority',
      label: '成员显示名优先策略',
      type: 'select',
      default: 'group_card',
      options: [
        { value: 'group_card', label: '仅群名片 / 昵称（默认，不读取好友备注防泄露）' },
        { value: 'group_card_then_remark', label: '优先群名片 / 昵称，查不到时回退好友备注' },
        { value: 'remark', label: '优先好友备注，查不到时回退群名片 / 昵称' },
      ],
      description: '控制封禁回执与名单中显示成员名字的优先级；默认不读取机器人好友备注，避免在群聊暴露私密备注名。',
    },
  ],
  commands: {
    '/ban': async ({ sessionKey, kind, isGroup, userId, isOwner, argsText, mentions, config }) => {
      if (!isOwner) return denyNonOwner(config);
      const rawArgs = String(argsText || '').trim();
      const hasMentionTarget = Array.isArray(mentions) && mentions.some((m) => m && m.isSelf !== true && (m.userId ?? m.user_id));
      if (!rawArgs && !hasMentionTarget) {
        return {
          handled: true,
          reply: [
            '用法（仅管理员）：',
            '• /ban @某人 [时长，如 30m / 1h30m / 1d / 永久] [原因]',
            '• /ban global @某人或ID [时长] [原因]（全局封禁）',
            '• /unban @某人 | /unban ID | /unban all | /unban global @某人',
            '• /banlist [all]（查看本群或全部封禁名单）',
          ].join('\n'),
        };
      }

      const inGroup = isGroupSession(sessionKey, kind, isGroup);
      const parsed = parseBanCommandArgs(rawArgs, mentions, inGroup);
      if (parsed.mentionTargets.length === 0 && parsed.textTargetTokens.length === 0) {
        return { handled: true, reply: '请指定要封禁的成员（@某人 或 QQ 号 / ID）' };
      }

      const loaded = loadStoreStrict();
      if (!loaded.ok) {
        return { handled: true, reply: `⚠️ 读取封禁记录失败（已保护原文件不覆盖）：${loaded.error}` };
      }
      const store = loaded.store;
      const now = Date.now();
      pruneExpired(store, now);

      const members = collectKnownMembers(sessionKey, config);
      const resolvedList = [];
      const seenTargetIds = new Set();
      const errors = [];

      for (const mt of parsed.mentionTargets) {
        if (seenTargetIds.has(mt.id)) continue;
        seenTargetIds.add(mt.id);
        const known = members.get(mt.id);
        const existing = store.groups?.[sessionKey]?.[mt.id] || store.global?.[mt.id];
        resolvedList.push({
          id: mt.id,
          name: known?.primaryName || mt.name || existing?.name || '',
        });
      }
      for (const tk of parsed.textTargetTokens) {
        const res = resolveTarget(tk, sessionKey, store, config, members);
        if (!res.ok) {
          errors.push(res.error);
          continue;
        }
        if (seenTargetIds.has(res.id)) continue;
        seenTargetIds.add(res.id);
        resolvedList.push({ id: res.id, name: res.name });
      }

      const added = [];
      const selfOwnerId = String(userId ?? '').trim();
      const ownerPeers = selfOwnerId ? getLinkedPeerIds(selfOwnerId) : new Set();

      for (const target of resolvedList) {
        if (selfOwnerId && (target.id === selfOwnerId || ownerPeers.has(target.id))) {
          errors.push('不能封禁管理员自己');
          continue;
        }
        const bucket = parsed.isGlobal
          ? store.global
          : (store.groups[sessionKey] || (store.groups[sessionKey] = Object.create(null)));
        const prev = bucket[target.id];
        bucket[target.id] = {
          id: target.id,
          name: target.name || prev?.name || '',
          bannedAt: now,
          expiresAt: parsed.durationMs > 0 ? now + parsed.durationMs : 0,
          by: selfOwnerId,
          ...(parsed.reason ? { reason: parsed.reason } : {}),
          blockedCount: Number(prev?.blockedCount) || 0,
          ...(prev?.lastBlockedAt ? { lastBlockedAt: prev.lastBlockedAt } : {}),
        };
        added.push(formatEntry(bucket[target.id], now));
      }

      if (added.length > 0) {
        try {
          saveStore(store);
        } catch (err) {
          return { handled: true, reply: `⚠️ 保存封禁记录失败：${err?.message || err}` };
        }
      }

      if (config?.replyOnCommand === false && errors.length === 0) {
        return { handled: true, reply: '' };
      }
      const lines = [];
      if (added.length > 0) {
        lines.push(`🚫 已${parsed.isGlobal ? '全局' : '在本群'}拒收：${added.join('、')}（模型将完全看不到其消息）`);
      }
      if (errors.length > 0) {
        lines.push(`⚠️ ${errors.join('；')}`);
      }
      return { handled: true, reply: lines.join('\n') };
    },

    '/unban': async ({ sessionKey, kind, isGroup, isOwner, argsText, mentions, config }) => {
      if (!isOwner) return denyNonOwner(config);
      const rawArgs = String(argsText || '').trim();
      const { rest: afterMentions, mentionTargets } = stripMentionsFromArgs(rawArgs, mentions);
      const tokens = afterMentions ? afterMentions.split(/\s+/).filter(Boolean) : [];
      if (tokens.length === 0 && mentionTargets.length === 0) {
        return { handled: true, reply: '用法：/unban @某人 | /unban ID | /unban all | /unban global @某人' };
      }

      const loaded = loadStoreStrict();
      if (!loaded.ok) {
        return { handled: true, reply: `⚠️ 读取封禁记录失败（已保护原文件不覆盖）：${loaded.error}` };
      }
      const store = loaded.store;
      const now = Date.now();
      let changed = pruneExpired(store, now);

      let isGlobal = false;
      if (tokens.length > 0 && /^(?:global|全局)$/i.test(tokens[0])) {
        isGlobal = true;
        tokens.shift();
      }

      const inGroup = isGroupSession(sessionKey, kind, isGroup);
      if (mentionTargets.length === 0 && tokens.length === 1 && /^(?:all|全部)$/i.test(tokens[0])) {
        if (isGlobal || !inGroup) {
          const count = Object.keys(store.global).length;
          store.global = Object.create(null);
          if (count > 0 || changed) saveStore(store);
          return {
            handled: true,
            reply: count > 0
              ? (config?.replyOnCommand === false ? '' : `✅ 已清空全局封禁名单（共 ${count} 人）`)
              : '全局封禁名单本来就是空的',
          };
        }
        const count = Object.keys(store.groups[sessionKey] || {}).length;
        delete store.groups[sessionKey];
        if (count > 0 || changed) saveStore(store);
        return {
          handled: true,
          reply: count > 0
            ? (config?.replyOnCommand === false ? '' : `✅ 已清空本群封禁名单（共 ${count} 人）`)
            : '本群封禁名单本来就是空的',
        };
      }

      const members = collectKnownMembers(sessionKey, config);
      const targets = [];
      const seenIds = new Set();
      const errors = [];

      for (const mt of mentionTargets) {
        if (seenIds.has(mt.id)) continue;
        seenIds.add(mt.id);
        targets.push({ id: mt.id, name: members.get(mt.id)?.primaryName || mt.name || '' });
      }
      for (const tk of tokens) {
        const res = resolveTarget(tk, sessionKey, store, config, members);
        if (!res.ok) {
          errors.push(res.error);
          continue;
        }
        if (seenIds.has(res.id)) continue;
        seenIds.add(res.id);
        targets.push({ id: res.id, name: res.name });
      }

      const removed = [];
      const notFound = [];
      const staticHits = [];
      const { matchLowerSet: staticLower } = parseConfigGlobalIds(config);
      const syncCross = config?.syncCrossPlatformGlobalBan !== false;

      for (const target of targets) {
        let hit = false;
        let label = target.name ? `${target.name}(${target.id})` : target.id;
        if (!isGlobal && store.groups[sessionKey]?.[target.id]) {
          const rec = store.groups[sessionKey][target.id];
          if (rec.name) label = `${rec.name}(${target.id})`;
          delete store.groups[sessionKey][target.id];
          if (Object.keys(store.groups[sessionKey]).length === 0) delete store.groups[sessionKey];
          hit = true;
        }

        const peerIds = syncCross ? getLinkedPeerIds(target.id) : new Set([target.id]);
        if (isGlobal || !hit) {
          const removedGlobalKeys = [];
          for (const pid of peerIds) {
            const gKey = findGlobalRecordKeyCaseInsensitive(store.global, pid);
            if (gKey && store.global[gKey]) {
              const rec = store.global[gKey];
              if (rec.name && gKey === target.id) label = `${rec.name}(${target.id})`;
              delete store.global[gKey];
              removedGlobalKeys.push(gKey);
              hit = true;
            }
          }
          if (removedGlobalKeys.length > 1) {
            label = `${label}（含跨端联动 ${removedGlobalKeys.length} 个账号）`;
          }
        }

        if (hit) {
          changed = true;
          removed.push(label);
        } else {
          notFound.push(label);
          for (const pid of peerIds) {
            if (staticLower.has(String(pid).toLowerCase())) {
              staticHits.push(label);
              break;
            }
          }
        }
      }

      if (changed) {
        try {
          saveStore(store);
        } catch (err) {
          return { handled: true, reply: `⚠️ 保存封禁记录失败：${err?.message || err}` };
        }
      }

      if (config?.replyOnCommand === false && errors.length === 0 && notFound.length === 0) {
        return { handled: true, reply: '' };
      }
      const lines = [];
      if (removed.length > 0) lines.push(`✅ 已解除拒收：${removed.join('、')}`);
      if (notFound.length > 0) lines.push(`ℹ️ 未在动态封禁名单中：${notFound.join('、')}`);
      if (staticHits.length > 0) lines.push('💡 提示：静态全局封禁 ID 请在控制台扩展设置中移除');
      if (errors.length > 0) lines.push(`⚠️ ${errors.join('；')}`);
      return { handled: true, reply: lines.join('\n') };
    },

    '/banlist': async ({ sessionKey, kind, isGroup, isOwner, argsText, config }) => {
      if (!isOwner) return denyNonOwner(config);
      const loaded = loadStoreStrict();
      if (!loaded.ok) {
        return { handled: true, reply: `⚠️ 读取封禁记录失败：${loaded.error}` };
      }
      const store = loaded.store;
      const now = Date.now();
      if (pruneExpired(store, now)) {
        try { saveStore(store); } catch {}
      }

      const showAll = /^(?:all|全部|汇总)$/i.test(String(argsText || '').trim());
      const inGroup = isGroupSession(sessionKey, kind, isGroup);
      const globalEntries = Object.values(store.global || {});
      const { rawIds: staticGlobal } = parseConfigGlobalIds(config);

      const lines = [];
      if (showAll) {
        const groupKeys = Object.keys(store.groups || {}).filter((sk) => Object.keys(store.groups[sk] || {}).length > 0);
        if (groupKeys.length > 0) {
          lines.push(`📋 各群拒收汇总（${groupKeys.length} 个群）：`);
          for (const sk of groupKeys) {
            const entries = Object.values(store.groups[sk] || {});
            lines.push(`【${sk}】(${entries.length})`);
            for (const r of entries) lines.push(`- ${formatEntry(r, now)}`);
          }
        } else {
          lines.push('各群拒收：无');
        }
      } else if (inGroup) {
        const groupEntries = Object.values(store.groups[sessionKey] || {});
        if (groupEntries.length > 0) {
          lines.push(`本群拒收 (${groupEntries.length})：`);
          for (const r of groupEntries) lines.push(`- ${formatEntry(r, now)}`);
        } else {
          lines.push('本群拒收：无');
        }
      } else {
        const otherGroupsCount = Object.keys(store.groups || {}).filter((sk) => Object.keys(store.groups[sk] || {}).length > 0).length;
        if (otherGroupsCount > 0) {
          lines.push(`ℹ️ 当前有 ${otherGroupsCount} 个群存在分群封禁，发送 /banlist all 可查看全部`);
        }
      }

      if (globalEntries.length > 0 || staticGlobal.length > 0) {
        const existingGlobalLow = new Set(Object.keys(store.global || {}).map((k) => k.toLowerCase()));
        const items = [
          ...globalEntries.map((r) => formatEntry(r, now)),
          ...staticGlobal
            .filter((id) => !existingGlobalLow.has(id.toLowerCase()))
            .map((id) => `${id} [控制台静态配置]`),
        ];
        lines.push(`全局拒收 (${items.length})：`);
        for (const s of items) lines.push(`- ${s}`);
      } else if (!inGroup && !showAll) {
        lines.push('全局拒收：无');
      }
      return { handled: true, reply: lines.join('\n') };
    },
  },

  hooks: {
    onMessage: async ({ sessionKey, userId, isOwner, config }) => {
      if (isOwner) return { block: false };
      const uid = String(userId ?? '').trim();
      if (!uid) return { block: false };

      const syncCross = config?.syncCrossPlatformGlobalBan !== false;
      const peerIds = syncCross ? getLinkedPeerIds(uid) : new Set([uid]);
      const { matchLowerSet: staticGlobals } = parseConfigGlobalIds(config);
      for (const pid of peerIds) {
        if (staticGlobals.has(String(pid).toLowerCase())) return { block: true };
      }

      const loaded = loadStoreStrict({ useCache: true });
      const store = loaded.ok ? loaded.store : lastValidStore;
      if (!store) return { block: false };

      const now = Date.now();
      const dirty = pruneExpired(store, now);

      let rec = null;
      let pendingKey = '';
      if (store.groups?.[sessionKey]?.[uid]) {
        rec = store.groups[sessionKey][uid];
        pendingKey = `g:${sessionKey}\u0000${uid}`;
      } else {
        const directGlobalKey = findGlobalRecordKeyCaseInsensitive(store.global, uid);
        if (directGlobalKey) {
          rec = store.global[directGlobalKey];
          pendingKey = `G:${directGlobalKey}`;
        } else if (syncCross) {
          for (const pid of peerIds) {
            const gKey = findGlobalRecordKeyCaseInsensitive(store.global, pid);
            if (gKey) {
              rec = store.global[gKey];
              pendingKey = `G:${gKey}`;
              break;
            }
          }
        }
      }

      if (rec) {
        if (loaded.ok && (process.env.GROUP_BAN_IMMEDIATE_FLUSH === '1' || (now - lastCountFlushAt) >= COUNT_FLUSH_INTERVAL_MS)) {
          rec.blockedCount = (Number(rec.blockedCount) || 0) + 1;
          rec.lastBlockedAt = now;
          lastCountFlushAt = now;
          try { saveStore(store); } catch {}
        } else if (pendingKey) {
          const cur = pendingCountIncrements.get(pendingKey) || { count: 0, lastBlockedAt: 0 };
          cur.count += 1;
          cur.lastBlockedAt = now;
          pendingCountIncrements.set(pendingKey, cur);
          schedulePendingCountFlush();
        }
        return { block: true };
      }

      if (dirty && loaded.ok) {
        try { saveStore(store); } catch {}
      }
      return { block: false };
    },
  },

  actions: {
    viewList: {
      label: '查看全部封禁名单',
      description: '显示所有群与全局当前生效的封禁记录、原因与拦截次数',
      run: async ({ config }) => {
        const loaded = loadStoreStrict();
        if (!loaded.ok) return { error: loaded.error, storeFile: STORE_FILE };
        const store = loaded.store;
        const now = Date.now();
        if (pruneExpired(store, now)) {
          try { saveStore(store); } catch {}
        }
        return {
          storeFile: STORE_FILE,
          staticGlobalIds: parseConfigGlobalIds(config).rawIds,
          global: store.global,
          groups: store.groups,
        };
      },
    },
    pruneExpired: {
      label: '清理已过期封禁',
      description: '立即扫描并清除所有已到期的临时封禁记录',
      run: async () => {
        const loaded = loadStoreStrict();
        if (!loaded.ok) return { error: loaded.error, storeFile: STORE_FILE };
        const store = loaded.store;
        const changed = pruneExpired(store, Date.now());
        if (changed) saveStore(store);
        return { pruned: changed, storeFile: STORE_FILE };
      },
    },
    clearAll: {
      label: '清空全部动态封禁',
      description: '移除所有通过 /ban 添加的群与全局封禁记录（不影响控制台静态配置）',
      run: async () => {
        pendingCountIncrements.clear();
        const store = emptyStore();
        saveStore(store);
        return { cleared: true, storeFile: STORE_FILE };
      },
    },
  },
};
