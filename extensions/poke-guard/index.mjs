import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SANDBOX_HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();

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

const SOCIAL_V2_STATE_FILE = path.join(resolveDataStateDir(), 'social-v2.json');
const CURVE_CONFIG_FILE = path.join(SANDBOX_HOME, 'poke-guard-curve-config.json');
const PRESETS_FILE = path.join(SANDBOX_HOME, 'poke-guard-presets.json');
const RUNTIME_STATE_FILE = path.join(SANDBOX_HOME, 'poke-guard-state.json');
const PERSIST_DEBOUNCE_MS = 1_500;
const MAX_PERSIST_WINDOW_MS = 120 * 60 * 1000;
const MAX_POKEBACK_PERSIST_MS = 24 * 60 * 60 * 1000;
const MAX_CUSTOM_PRESETS = 20;
const MAX_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_SOCIAL_STATE_READ_BYTES = 4 * 1024 * 1024; // 大存档体积熔断上限（4 MiB），超出跳过全量 JSON 解析

let persistTimer = null;
let persistSuspended = false;
let persistenceError = '';
let stateLoadBlocked = false;

const EXTENSION_META = Object.freeze({
  id: 'poke-guard',
  name: '群聊防狂戳节流',
  capsuleLabel: '防狂戳',
  version: '1.5.1',
});

export const BUILTIN_PRESETS = Object.freeze([
  Object.freeze({
    id: 'balanced',
    name: '日常均衡',
    builtin: true,
    cooldownHint: '建议冷却：个人 180s / 全群 300s',
    params: Object.freeze({
      baseProbability: 0.80,
      userDecayFactor: 0.60,
      groupDecayFactor: 0.72,
      cooldownThreshold: 0.12,
      decayWindowMin: 12,
    }),
  }),
  Object.freeze({
    id: 'anti-relay',
    name: '严防轮流戳',
    builtin: true,
    cooldownHint: '建议冷却：个人 300s / 全群 600s',
    params: Object.freeze({
      baseProbability: 0.80,
      userDecayFactor: 0.55,
      groupDecayFactor: 0.65,
      cooldownThreshold: 0.18,
      decayWindowMin: 20,
    }),
  }),
]);

const DEFAULT_CURVE_CONFIG = BUILTIN_PRESETS[0].params;

const FILLER_WORDS_EXACT = new Set([
  'ok', 'okay', 'kk', 'yes', 'no', 'yep', 'nope', 'lol', 'lmao', 'haha', 'hahaha',
  'test', 'testing', '测试', '收到', '好的', '好滴', '好哒', '行吧', '可以',
  '嗯嗯', '哦哦', '噢噢', '啊啊', '哈哈', '哈哈哈', '嘻嘻', '呵呵', '嘿嘿',
  '草', '艹', '卧槽', '我草', '牛', '强', '赞', '在吗', '在么', '在不在',
  '戳', '戳戳', '戳一下', '戳你', '拍', '拍拍', '拍一下', '冒泡', '路过',
]);

let curveFileCache = { mtimeMs: -1, size: -1, data: null };

const MAX_RECENT_LOGS = 40;
const MAX_GROUPS = 200;
const MAX_USERS_PER_GROUP = 500;
const USER_ANNOUNCE_COOLDOWN_MS = 10 * 60 * 1000; // 同群每 10 分钟最多触发 1 次个人冷却吐槽
const POKE_META_FRESHNESS_MS = 15_000;            // 仅信任 15 秒内的磁盘 poke 记录

// 只为滑窗设置容量上限。到期时间独立存储，窗口淘汰不能提前解禁。
const windows = new Map(); // sessionKey -> { group: number[], users: Map<actorKey, number[]> }
const groupCooldownUntil = new Map();
const userCooldownUntil = new Map();
const groupLastUserAnnounceAt = new Map();
const userLastPokeBackAt = new Map();

// Lightweight mtime+size slim cache + single-flight promise for social-v2.json
let diskStateCache = null;
let diskStateInFlight = null;

const recentLogs = [];

const EMPTY_STATS = Object.freeze({
  totalGroupPokes: 0,
  allowed: 0,
  skipped: 0,
  skippedGroupCooldown: 0,
  skippedUserCooldown: 0,
  skippedProbability: 0,
  pokeBacked: 0,
  triggeredGroupCooldown: 0,
  triggeredUserCooldown: 0,
  announcedGroupCooldown: 0,
  announcedUserCooldown: 0,
  exemptedOwner: 0,
  exemptedName: 0,
  allowedWithUnread: 0,
});
const stats = { ...EMPTY_STATS };

function clampNum(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeCurveParams(raw = {}, fallback = DEFAULT_CURVE_CONFIG) {
  const baseProbability = Number(clampNum(raw?.baseProbability, fallback.baseProbability, 0.05, 1.0).toFixed(4));
  const userDecayFactor = Number(clampNum(raw?.userDecayFactor, fallback.userDecayFactor, 0.1, 0.99).toFixed(4));
  const groupDecayFactor = Number(clampNum(raw?.groupDecayFactor, fallback.groupDecayFactor, 0.1, 0.99).toFixed(4));
  const rawThreshold = clampNum(raw?.cooldownThreshold, fallback.cooldownThreshold, 0.01, 0.9);
  const cooldownThreshold = Number(Math.min(rawThreshold, Math.max(0.01, Number((baseProbability - 0.01).toFixed(4)))).toFixed(4));
  const decayWindowMin = Math.round(clampNum(raw?.decayWindowMin, fallback.decayWindowMin, 1, 120));
  return {
    baseProbability,
    userDecayFactor,
    groupDecayFactor,
    cooldownThreshold,
    decayWindowMin,
  };
}

function readCurveConfigFromDisk(filePath = CURVE_CONFIG_FILE) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const st = fs.statSync(filePath);
    if (curveFileCache.data && curveFileCache.mtimeMs === st.mtimeMs && curveFileCache.size === st.size) {
      return curveFileCache.data;
    }
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const normalized = normalizeCurveParams(parsed, DEFAULT_CURVE_CONFIG);
    curveFileCache = { mtimeMs: st.mtimeMs, size: st.size, data: normalized };
    return normalized;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}

function writeCurveConfigToDisk(raw, filePath = CURVE_CONFIG_FILE) {
  const normalized = normalizeCurveParams(raw, DEFAULT_CURVE_CONFIG);
  writeJsonAtomic(filePath, normalized);
  try {
    const st = fs.statSync(filePath);
    curveFileCache = { mtimeMs: st.mtimeMs, size: st.size, data: normalized };
  } catch {
    curveFileCache = { mtimeMs: -1, size: -1, data: normalized };
  }
  return normalized;
}

function normalizeCustomPresetEntry(raw = {}, idx = 0) {
  const name = String(raw?.name || '').trim().slice(0, 24);
  if (!name) return null;
  const rawId = String(raw?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const id = rawId || `custom_${Date.now().toString(36)}_${idx}`;
  const params = normalizeCurveParams(raw?.params || raw, DEFAULT_CURVE_CONFIG);
  return { id, name, builtin: false, params };
}

export function writeCustomPresetsToDisk(list, filePath = PRESETS_FILE) {
  const normalized = [];
  const seenIds = new Set();
  for (let i = 0; i < (Array.isArray(list) ? list.length : 0); i += 1) {
    const item = normalizeCustomPresetEntry(list[i], i);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    normalized.push(item);
    if (normalized.length >= MAX_CUSTOM_PRESETS) break;
  }
  writeJsonAtomic(filePath, { version: 1, presets: normalized });
  return normalized;
}

export function readCustomPresetsFromDisk(filePath = PRESETS_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('预设文件读取失败，已暂停修改。请检查文件权限。');
  }
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    const list = Array.isArray(parsed) ? parsed : parsed.presets;
    if (parsed.version !== undefined && parsed.version !== 1) throw new Error();
    if (!Array.isArray(list) || list.length > MAX_CUSTOM_PRESETS) throw new Error();
    const ids = new Set();
    return list.map((value, i) => {
      if (typeof value?.name !== 'string') throw new Error();
      const params = Object.hasOwn(value, 'params') ? value.params : value;
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error();
      for (const key of Object.keys(DEFAULT_CURVE_CONFIG)) {
        if (Object.hasOwn(params, key) && !Number.isFinite(params[key])) throw new Error();
      }
      const item = normalizeCustomPresetEntry(value, i);
      if (!item || ids.has(item.id)) throw new Error();
      ids.add(item.id);
      return item;
    });
  } catch {
    throw new Error('预设文件解析失败，已保留原文件。请先修复再保存或删除。');
  }
}

export function saveCustomPreset(payload = {}, filePath = PRESETS_FILE) {
  const name = String(payload?.name || '').trim().slice(0, 24);
  if (!name) throw new Error('请输入预设名称');
  const params = normalizeCurveParams(payload?.params || payload, DEFAULT_CURVE_CONFIG);
  const current = readCustomPresetsFromDisk(filePath);
  const existingIdx = current.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existingIdx >= 0) {
    current[existingIdx] = { ...current[existingIdx], name, params };
  } else {
    if (current.length >= MAX_CUSTOM_PRESETS) {
      throw new Error(`最多保存 ${MAX_CUSTOM_PRESETS} 个自定义预设`);
    }
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    current.push({ id, name, builtin: false, params });
  }
  return writeCustomPresetsToDisk(current, filePath);
}

export function deleteCustomPreset(id, filePath = PRESETS_FILE) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('缺少预设 ID');
  const current = readCustomPresetsFromDisk(filePath);
  const next = current.filter((p) => p.id !== targetId);
  return writeCustomPresetsToDisk(next, filePath);
}

export function isSubstantiveUnreadText(rawText) {
  let s = String(rawText || '').trim();
  if (!s) return false;
  if (!/[\r\n]/.test(s) && /你[，。！]?$/.test(s) && extractPokeActorFromText(s)) return false;
  s = s.replace(/\[(?:拍一拍|CQ:[^\]]+|表情(?::[^\]]*)?|表情包[^\]]*|动画表情[^\]]*|图片[^\]]*|语音[^\]]*|视频[^\]]*|文件[^\]]*|引用[^\]]*|卡片[^\]]*|分享[^\]]*|合并转发[^\]]*|转发消息[^\]]*|转发|红包[^\]]*|位置[^\]]*|音乐[^\]]*|未知[^\]]*)\]/gi, ' ');
  // 数字提及可能紧贴中文正文，不能把整段非空白字符一并删掉。
  s = s.replace(/@\d+|@(?!\d)\S+/gu, ' ');
  // Keep only letters, digits, CJK ideographs
  const cleaned = s.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
  if (cleaned.length < 2) return false;
  // Pure digits (e.g. "111", "666", "2333")
  if (/^\d+$/.test(cleaned)) return false;
  // Single repeated character (e.g. "哈哈哈哈", "嗯嗯嗯", "aaaa")
  if (/^(.)\1+$/.test(cleaned)) return false;
  // Common filler words
  if (FILLER_WORDS_EXACT.has(cleaned)) return false;
  return true;
}

function hasActorSubstantiveUnread(unread, uid, nameLower) {
  return unread.some(m => {
    if (!m || m.isSelf || m.recalled || isPokeEvent(m)) return false;
    const otherId = String(m.userId ?? '').trim();
    const matches = uid && otherId
      ? uid === otherId
      : nameLower && String(m.sender || '').trim().toLowerCase() === nameLower;
    return matches && isSubstantiveUnreadText(m.plain || m.text);
  });
}

function normalizeConfig(config = {}, { preferExplicitCurve = false } = {}) {
  const diskCurve = preferExplicitCurve ? null : readCurveConfigFromDisk();
  const curveSource = diskCurve
    ? diskCurve
    : normalizeCurveParams(config, DEFAULT_CURVE_CONFIG);
  const userCooldownSec = Math.round(clampNum(config?.userCooldownSec, 180, 0, 3600));
  const groupCooldownSec = Math.round(clampNum(config?.groupCooldownSec, 300, 0, 3600));
  const allowWithUnreadMessages = config?.allowWithUnreadMessages !== false;
  const firstPokeBackEnabled = config?.firstPokeBackEnabled === true;
  const firstPokeBackCooldownMin = Math.round(clampNum(config?.firstPokeBackCooldownMin, 30, 1, 1440));
  const firstPokeBackMaxGroupPokes = Math.round(clampNum(config?.firstPokeBackMaxGroupPokes, 2, 0, 20));
  const announceGroupCooldown = config?.announceGroupCooldown === true;
  const announceUserCooldown = config?.announceUserCooldown === true;
  const exemptNames = String(config?.exemptNames || '');
  return {
    ...curveSource,
    userCooldownSec,
    groupCooldownSec,
    allowWithUnreadMessages,
    firstPokeBackEnabled,
    firstPokeBackCooldownMin,
    firstPokeBackMaxGroupPokes,
    announceGroupCooldown,
    announceUserCooldown,
    exemptNames,
  };
}

function parseExemptSet(raw) {
  const text = String(raw || '').trim();
  if (!text) return new Set();
  return new Set(
    text
      .split(/[\r\n,，;；]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function isGroupSessionKey(sessionKey) {
  const key = String(sessionKey || '').trim().toLowerCase();
  return key.startsWith('group:') || key.includes(':group:');
}

function extractPokeActorFromText(recentUserText) {
  const lines = String(recentUserText || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    // 宿主格式为「[拍一拍] 昵称 动作 目标 [后缀]」。中文动词与空格之间没有 \b。
    const match = /^\[拍一拍\]\s+(.+?)\s+(?:拍了拍|戳了戳|拍了|戳了|拍拍|戳戳)\s*你(?=\s|$|[，。！])/.exec(lines[i].trim());
    if (match) return match[1].trim();
  }
  return '';
}

function slimPokeMessage(m) {
  if (!m || typeof m !== 'object') return null;
  const out = {
    kind: m.kind,
    isPoke: m.isPoke === true,
    isSelf: m.isSelf === true,
    recalled: m.recalled === true,
    userId: m.userId ?? null,
    sender: m.sender ?? '',
    isOwner: m.isOwner === true,
    time: m.time,
    plain: m.plain ?? '',
    text: m.text ?? '',
  };
  if (m.poke && typeof m.poke === 'object') {
    out.poke = { targetIsSelf: m.poke.targetIsSelf };
  }
  return out;
}

function projectSocialConversations(rawConversations) {
  const out = Object.create(null);
  if (!rawConversations || typeof rawConversations !== 'object') return out;
  for (const [sk, conv] of Object.entries(rawConversations)) {
    if (!isGroupSessionKey(sk) || !conv || typeof conv !== 'object') continue;
    const unread = Array.isArray(conv.unread)
      ? conv.unread.slice(-100).map(slimPokeMessage).filter(Boolean)
      : [];
    const recentPokes = Array.isArray(conv.recentMessages)
      ? conv.recentMessages.filter(isPokeEvent).slice(-10).map(slimPokeMessage).filter(Boolean)
      : [];
    out[sk] = { unread, recentMessages: recentPokes };
  }
  return out;
}

function normalizeHostPokeMeta(rawPoke) {
  if (!rawPoke || typeof rawPoke !== 'object') return null;
  const targetIsSelf = rawPoke.targetIsSelf ?? rawPoke.poke?.targetIsSelf;
  return {
    kind: 'poke',
    isPoke: true,
    isSelf: rawPoke.isSelf === true,
    recalled: rawPoke.recalled === true,
    userId: rawPoke.userId ?? rawPoke.senderId ?? null,
    sender: rawPoke.sender ?? rawPoke.senderName ?? '',
    isOwner: rawPoke.isOwner === true,
    time: rawPoke.time ?? rawPoke.ts ?? null,
    plain: rawPoke.plain ?? rawPoke.text ?? '',
    text: rawPoke.text ?? rawPoke.plain ?? '',
    poke: { targetIsSelf: targetIsSelf !== false },
  };
}

function extractHostConversationSnapshot(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  const snap = [ctx.conversation, ctx.sessionSnapshot, ctx.snapshot]
    .find((v) => v && typeof v === 'object' && (Array.isArray(v.unread) || Array.isArray(v.recentMessages)));
  const unreadSrc = Array.isArray(snap?.unread) ? snap.unread : (Array.isArray(ctx.unread) ? ctx.unread : null);
  const recentSrc = Array.isArray(snap?.recentMessages) ? snap.recentMessages
    : (Array.isArray(ctx.recentMessages) ? ctx.recentMessages : null);
  const pokeMeta = normalizeHostPokeMeta(ctx.poke || ctx.trigger);
  if (!unreadSrc && !recentSrc && !pokeMeta) return null;
  const unread = unreadSrc ? unreadSrc.map(slimPokeMessage).filter(Boolean) : [];
  const recentMessages = recentSrc ? recentSrc.filter(isPokeEvent).slice(-10).map(slimPokeMessage).filter(Boolean) : [];
  return { unread, recentMessages, pokeMeta, fromHost: true };
}

function readConversation(sessionKey, maxBytes = MAX_SOCIAL_STATE_READ_BYTES) {
  try {
    const st = fs.statSync(SOCIAL_V2_STATE_FILE, { throwIfNoEntry: false });
    if (!st) {
      diskStateCache = null;
      return null;
    }
    const stamp = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
    if (st.size > maxBytes) {
      diskStateCache = { stamp, skippedLargeFile: true, conversations: null };
      return null;
    }
    if (stamp !== diskStateCache?.stamp || diskStateCache?.skippedLargeFile) {
      const raw = fs.readFileSync(SOCIAL_V2_STATE_FILE, 'utf8').replace(/^\uFEFF/, '');
      diskStateCache = {
        stamp,
        skippedLargeFile: false,
        conversations: projectSocialConversations(JSON.parse(raw)?.conversations),
      };
    }
    return diskStateCache.conversations?.[sessionKey] || null;
  } catch {
    diskStateCache = null;
    return null;
  }
}

async function readConversationAsync(sessionKey, { signal = null, maxBytes = MAX_SOCIAL_STATE_READ_BYTES } = {}) {
  if (signal?.aborted) return null;
  try {
    let st;
    try {
      st = await fs.promises.stat(SOCIAL_V2_STATE_FILE);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        diskStateCache = null;
        return null;
      }
      throw err;
    }
    if (!st || signal?.aborted) return null;
    const stamp = [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
    if (st.size > maxBytes) {
      diskStateCache = { stamp, skippedLargeFile: true, conversations: null };
      return null;
    }
    if (stamp === diskStateCache?.stamp && !diskStateCache?.skippedLargeFile) {
      return diskStateCache.conversations?.[sessionKey] || null;
    }
    if (diskStateInFlight?.stamp === stamp) {
      const conversations = await diskStateInFlight.promise;
      return conversations?.[sessionKey] || null;
    }
    const promise = fs.promises.readFile(SOCIAL_V2_STATE_FILE, 'utf8')
      .then((raw) => {
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
        const conversations = projectSocialConversations(parsed?.conversations);
        diskStateCache = { stamp, skippedLargeFile: false, conversations };
        return conversations;
      })
      .catch(() => {
        diskStateCache = null;
        return null;
      })
      .finally(() => {
        if (diskStateInFlight?.stamp === stamp) diskStateInFlight = null;
      });
    diskStateInFlight = { stamp, promise };
    const conversations = await promise;
    return conversations?.[sessionKey] || null;
  } catch {
    diskStateCache = null;
    return null;
  }
}

async function resolveFallbackGroupMemberUid(ctx, parsedName) {
  const target = String(parsedName || '').trim().toLowerCase();
  if (!target || typeof ctx?.getGroupMembers !== 'function' || ctx?.signal?.aborted) return '';
  try {
    const members = await ctx.getGroupMembers();
    if (!Array.isArray(members) || members.length === 0) return '';
    const matchedIds = new Set();
    for (const m of members) {
      if (!m || typeof m !== 'object') continue;
      const uid = String(m.userId ?? m.user_id ?? m.id ?? '').trim();
      if (!uid) continue;
      const names = [m.card, m.groupCard, m.displayName, m.nickname, m.nick, m.name]
        .map((v) => String(v ?? '').trim().toLowerCase())
        .filter(Boolean);
      if (names.includes(target)) matchedIds.add(uid);
      if (matchedIds.size > 1) return '';
    }
    return matchedIds.size === 1 ? [...matchedIds][0] : '';
  } catch {
    return '';
  }
}

function isPokeEvent(m) {
  return m?.kind === 'poke' || m?.isPoke === true;
}

function isIncomingPoke(m) {
  return isPokeEvent(m) && !m.isSelf && !m.recalled && m.poke?.targetIsSelf !== false;
}

// 仅凭总条数相等无法确认是同一批未读。按宿主生成摘要的顺序再核对一次。
function matchesUnreadSummary(unread, ctx) {
  if (unread.length !== Number(ctx.unreadCount)) return false;
  const summary = unread.filter(m => m && !m.isSelf).slice(-3)
    .map(m => String(m.plain || m.text || '').trim()).filter(Boolean).join('\n').slice(0, 300);
  return summary === String(ctx.recentUserText || '').trim();
}

function resolvePokeActor(ctx, deps, nowMs) {
  const { sessionKey, recentUserText = '' } = ctx;
  const hostSnap = deps.readPokeMeta ? null : extractHostConversationSnapshot(ctx);
  const conv = deps.readPokeMeta
    ? null
    : (hostSnap || (Object.hasOwn(deps, 'resolvedConv')
      ? deps.resolvedConv
      : readConversation(sessionKey, deps.maxSocialStateBytes ?? MAX_SOCIAL_STATE_READ_BYTES)));
  const unread = Array.isArray(conv?.unread) ? conv.unread : [];
  const recent = Array.isArray(conv?.recentMessages) ? conv.recentMessages : [];
  const hasUnreadPoke = unread.some(isPokeEvent);
  const source = hasUnreadPoke ? unread : recent;
  const meta = deps.readPokeMeta
    ? deps.readPokeMeta(sessionKey)
    : (conv?.pokeMeta || source.findLast(isIncomingPoke));
  if (meta && (meta.isSelf || meta.recalled || meta.poke?.targetIsSelf === false)) return null;
  // 不能让文本兜底把明确排除的事件重新认作对机器人的戳。
  const lines = String(recentUserText || '').split('\n');
  const isFresh = m => Math.abs(nowMs - Number(m.time)) <= POKE_META_FRESHNESS_MS;
  const excluded = source.filter(m => isPokeEvent(m) && !isIncomingPoke(m) && isFresh(m));
  const eligibleText = excluded.length ? lines.filter(line =>
    !excluded.some(m => (m.plain || m.text) === line)).join('\n') : recentUserText;
  const parsedName = extractPokeActorFromText(eligibleText);
  const diskName = String(meta?.sender || '').trim();
  const trustedMetaSource = Boolean(deps.readPokeMeta) || Boolean(conv?.fromHost);
  const fresh = meta && ((trustedMetaSource && meta.time == null) || isFresh(meta));
  const sameActor = parsedName
    ? !diskName || diskName.toLowerCase() === parsedName.toLowerCase()
    : !recentUserText || Boolean(meta?.plain && eligibleText.split('\n').includes(meta.plain));
  const matched = fresh && sameActor;
  const fallbackUid = !matched && deps.fallbackUid ? String(deps.fallbackUid).trim() : '';
  const uid = (matched ? String(meta.userId ?? '').trim() : '') || fallbackUid;
  const name = (matched && diskName) || parsedName;
  if (!name && !uid) return null;
  const lower = name.toLowerCase();
  // 昵称只是临时桶，不能据此迁移已有 UID 的冷却或恢复角色权限。
  const actorKey = uid ? 'uid:' + uid : 'name:' + lower;
  const current = matched && hasUnreadPoke && matchesUnreadSummary(unread, ctx);
  const hostDirectOwner = Boolean(conv?.fromHost && conv?.pokeMeta && matched && meta.isOwner === true);
  const trustedOwner = matched && meta.isOwner === true && (Boolean(deps.readPokeMeta) || current || hostDirectOwner);
  return { uid, name, lower, actorKey, isOwner: trustedOwner,
    unread: current ? unread : [], unreadVerified: current };
}

function pruneWindow(arr, nowMs, windowMs) {
  if (!arr?.length) return [];
  let start = 0;
  let end = arr.length;
  while (start < end && arr[start] <= nowMs - windowMs) start++;
  while (end > start && arr[end - 1] > nowMs) end--;
  return start === 0 && end === arr.length ? arr : arr.slice(start, end);
}

function countWindow(arr, nowMs, windowMs) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= nowMs - windowMs) lo = mid + 1;
    else hi = mid;
  }
  return arr.length - lo;
}

function rememberWindow(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}

function expire(map, cutoff) {
  for (const [key, value] of map) if (value <= cutoff) map.delete(key);
}

function expireDeadlines(nowMs) {
  expire(groupCooldownUntil, nowMs);
  expire(userCooldownUntil, nowMs);
  expire(groupLastUserAnnounceAt, nowMs - USER_ANNOUNCE_COOLDOWN_MS);
  expire(userLastPokeBackAt, nowMs - MAX_POKEBACK_PERSIST_MS);
}

function serializeRuntimeState(nowMs) {
  expireDeadlines(nowMs);
  const groupPokeTimes = {}, userPokeTimes = {};
  for (const [sk, bucket] of windows) {
    bucket.group = pruneWindow(bucket.group, nowMs, MAX_PERSIST_WINDOW_MS);
    if (!bucket.group.length) {
      windows.delete(sk);
      continue;
    }
    groupPokeTimes[sk] = bucket.group;
    for (const [actor, times] of bucket.users) {
      const valid = pruneWindow(times, nowMs, MAX_PERSIST_WINDOW_MS);
      if (!valid.length) {
        bucket.users.delete(actor);
        continue;
      }
      bucket.users.set(actor, valid);
      userPokeTimes[sk + '::' + actor] = valid;
    }
  }
  return {
    version: 2, updatedAt: nowMs, stats, recentLogs, groupPokeTimes, userPokeTimes,
    groupCooldownUntil: Object.fromEntries(groupCooldownUntil),
    userCooldownUntil: Object.fromEntries(userCooldownUntil),
    groupLastUserAnnounceAt: Object.fromEntries(groupLastUserAnnounceAt),
    userLastPokeBackAt: Object.fromEntries(userLastPokeBackAt),
  };
}

export function flushPersistedState(filePath = RUNTIME_STATE_FILE, nowMs = Date.now(), { reset = false } = {}) {
  clearTimeout(persistTimer);
  persistTimer = null;
  if (!reset && stateLoadBlocked) {
    if (!persistenceError) {
      persistenceError = '节流状态读取失败，已暂停覆盖写入以保护原文件，请检查状态文件或点击重置。';
    }
    return false;
  }
  try {
    const snapshot = reset
      ? { version: 2, updatedAt: nowMs, stats: EMPTY_STATS, recentLogs: [],
        groupPokeTimes: {}, userPokeTimes: {}, groupCooldownUntil: {}, userCooldownUntil: {},
        groupLastUserAnnounceAt: {}, userLastPokeBackAt: {} }
      : serializeRuntimeState(nowMs);
    writeJsonAtomic(filePath, snapshot);
    stateLoadBlocked = false;
    persistenceError = '';
    return true;
  } catch (error) {
    persistenceError = '节流状态保存失败' + (error.code ? '（' + error.code + '）' : '') +
      '。内存状态仍有效，重启后可能丢失变更。请检查存储空间和写入权限。';
    return false;
  }
}

function schedulePersistState() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!flushPersistedState()) console.warn('[poke-guard]', persistenceError);
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

function persistCriticalState(nowMs) {
  if (persistSuspended) return true;
  if (flushPersistedState(RUNTIME_STATE_FILE, nowMs)) return true;
  schedulePersistState(); // 瞬时失败再尝试一次，持续失败通过面板告警。
  return false;
}

function restoreActorKey(key, version) {
  const sep = key.indexOf('::');
  if (sep < 1 || !isGroupSessionKey(key.slice(0, sep))) return null;
  const actor = key.slice(sep + 2);
  if (version === 2) return /^(?:name|uid):.+$/.test(actor) ? key : null;
  // v1 的纯数字键可能是昵称，也可能是 UID，不能安全归属给任何一个人。
  if (!actor || actor === 'unknown' || /^\d+$/.test(actor)) return null;
  return key.slice(0, sep + 2) + 'name:' + actor;
}

export function loadPersistedState(filePath = RUNTIME_STATE_FILE, nowMs = Date.now()) {
  try {
    if (!filePath) {
      stateLoadBlocked = false;
      return false;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        ![1, 2].includes(parsed.version ?? 1)) throw new Error('invalid state');

    const history = arr => Array.isArray(arr)
      ? arr.filter(ts => Number.isSafeInteger(ts) && ts > 0 && ts > nowMs - MAX_PERSIST_WINDOW_MS && ts <= nowMs)
        .sort((a, b) => a - b) : [];
    resetInternalState();
    for (const k of Object.keys(stats)) {
      const n = parsed.stats?.[k];
      if (Number.isSafeInteger(n) && n >= 0) stats[k] = n;
    }
    if (Array.isArray(parsed.recentLogs)) {
      for (const row of parsed.recentLogs.slice(0, MAX_RECENT_LOGS)) {
        if (!Number.isSafeInteger(row?.ts) || row.ts <= 0 || row.ts > nowMs) continue;
        if (row.verdict === 'pokeback' && !String(row.reason).includes('请求回戳')) {
          row.reason = '曾请求回戳（旧记录）';
        }
        recentLogs.push(row);
      }
    }
    for (const [sk, arr] of Object.entries(parsed.groupPokeTimes || {})) {
      if (!isGroupSessionKey(sk)) continue;
      const group = history(arr);
      if (group.length) rememberWindow(windows, sk, { group, users: new Map() }, MAX_GROUPS);
    }
    for (const [key, arr] of Object.entries(parsed.userPokeTimes || {})) {
      const normalized = restoreActorKey(key, parsed.version);
      if (!normalized) continue;
      const sep = normalized.indexOf('::');
      const bucket = windows.get(normalized.slice(0, sep));
      if (!bucket) continue;
      const valid = history(arr);
      if (valid.length) rememberWindow(bucket.users, normalized.slice(sep + 2), valid, MAX_USERS_PER_GROUP);
    }
    const restoreTimes = (source, map, personal, min, max) => {
      for (const [k, ts] of Object.entries(source || {})) {
        if (!Number.isSafeInteger(ts) || ts <= min || ts > max) continue;
        const key = personal ? restoreActorKey(k, parsed.version) : isGroupSessionKey(k) && k;
        if (key) map.set(key, ts);
      }
    };
    restoreTimes(parsed.groupCooldownUntil, groupCooldownUntil, false, nowMs, nowMs + MAX_COOLDOWN_MS);
    restoreTimes(parsed.userCooldownUntil, userCooldownUntil, true, nowMs, nowMs + MAX_COOLDOWN_MS);
    restoreTimes(parsed.groupLastUserAnnounceAt, groupLastUserAnnounceAt, false, nowMs - USER_ANNOUNCE_COOLDOWN_MS, nowMs);
    restoreTimes(parsed.userLastPokeBackAt, userLastPokeBackAt, true, nowMs - MAX_POKEBACK_PERSIST_MS, nowMs);
    stateLoadBlocked = false;
    persistenceError = '';
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') {
      stateLoadBlocked = false;
      return false;
    }
    stateLoadBlocked = true;
    persistenceError = '节流状态读取失败，已暂停覆盖写入以保护原文件，请检查状态文件或点击重置。';
    return false;
  }
}

loadPersistedState();

function pushLog(entry, critical = false) {
  recentLogs.unshift(entry);
  if (recentLogs.length > MAX_RECENT_LOGS) recentLogs.length = MAX_RECENT_LOGS;
  if (persistSuspended) return;
  if (critical) persistCriticalState(entry.ts);
  else schedulePersistState();
}

function formatTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatPct(p) {
  return `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
}

export function resetInternalState({ persist = false } = {}) {
  // 先提交空快照。写入失败时不解除任何人的冷却，也不丢掉内存统计。
  if (persist && !flushPersistedState(RUNTIME_STATE_FILE, Date.now(), { reset: true })) {
    schedulePersistState();
    return false;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  windows.clear();
  groupCooldownUntil.clear();
  userCooldownUntil.clear();
  groupLastUserAnnounceAt.clear();
  userLastPokeBackAt.clear();
  diskStateCache = null;
  diskStateInFlight = null;
  recentLogs.length = 0;
  Object.assign(stats, EMPTY_STATS);
  return true;
}

export async function evaluatePokeWakeAsync(ctx = {}, deps = {}) {
  if (String(ctx?.reason || '').toLowerCase() !== 'poke' || ctx?.isOwnerSession || !isGroupSessionKey(ctx?.sessionKey)) {
    return { skip: false };
  }
  if (deps.readPokeMeta) {
    return evaluatePokeWake(ctx, deps);
  }
  const hostSnap = extractHostConversationSnapshot(ctx);
  const resolvedConv = hostSnap || (Object.hasOwn(deps, 'resolvedConv')
    ? deps.resolvedConv
    : await readConversationAsync(ctx.sessionKey, {
      signal: ctx.signal,
      maxBytes: deps.maxSocialStateBytes ?? MAX_SOCIAL_STATE_READ_BYTES,
    }));
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  let fallbackUid = deps.fallbackUid || '';
  if (!fallbackUid && typeof ctx?.getGroupMembers === 'function') {
    const preview = resolvePokeActor(ctx, { ...deps, resolvedConv }, nowMs);
    if (preview && !preview.uid && preview.name) {
      fallbackUid = await resolveFallbackGroupMemberUid(ctx, preview.name);
    }
  }
  return evaluatePokeWake(ctx, { ...deps, resolvedConv, fallbackUid });
}

export function evaluatePokeWake(ctx = {}, deps = {}) {
  const prevSuspended = persistSuspended;
  if (typeof deps.now === 'function' && deps.persist !== true) {
    persistSuspended = true;
  }
  try {
    return evaluatePokeWakeInner(ctx, deps);
  } finally {
    persistSuspended = prevSuspended;
  }
}

// 同一函数也随面板脚本发给沙箱。只接收判定前计数，不依赖外部状态。
export function decidePokeStep(cfg, u, g, {
  hasUnread = false, unreadUnverified = false, requestReady = true, announceReady = true,
} = {}) {
  const group = cfg.baseProbability * Math.pow(cfg.groupDecayFactor, g);
  const groupProb = Number(group.toFixed(12));
  const probability = Number((group * Math.pow(cfg.userDecayFactor, u)).toFixed(12));
  const cooldown = cfg.groupCooldownSec > 0 && groupProb <= cfg.cooldownThreshold ? 'group'
    : cfg.userCooldownSec > 0 && probability <= cfg.cooldownThreshold ? 'user' : '';
  const allowUnread = cfg.allowWithUnreadMessages && hasUnread;
  const requestPoke = !cooldown && cfg.firstPokeBackEnabled && !hasUnread && !unreadUnverified && u === 0
    && requestReady && g <= cfg.firstPokeBackMaxGroupPokes;
  const announce = !allowUnread && (cooldown === 'group'
    ? cfg.announceGroupCooldown : cooldown === 'user' && cfg.announceUserCooldown && announceReady);
  const chance = allowUnread || announce ? 1 : cooldown || requestPoke ? 0 : probability;
  return { groupProb, probability, cooldown, allowUnread, requestPoke, announce, chance };
}

// 同一窗口内连续纯戳，不跨越已有冷却截止。跟风者沿用前一个人的群计数。
export function simulatePokeCurves(cfg) {
  function series(limit, distinct, g = 0, announced = false) {
    const points = [];
    let stopped = '', firstCooldown = null;
    for (let k = 1; k <= limit; k++) {
      if (stopped) {
        points.push({ x: k, y: 0, label: stopped + '冷却中' });
        continue;
      }
      const step = decidePokeStep(cfg, distinct ? 0 : k - 1, g, { announceReady: !announced });
      g++;
      const scope = step.cooldown === 'group' ? '全群' : '个人';
      const label = step.requestPoke ? '请求回戳' : step.cooldown
        ? scope + '冷却' + (step.announce ? '，请求吐槽' : '') : '';
      points.push({ x: k, y: step.chance, label, probability: step.probability });
      if (step.cooldown) {
        firstCooldown ??= { at: k, scope };
        if (step.announce && step.cooldown === 'user') announced = true;
        if (!distinct || step.cooldown === 'group') stopped = scope;
      }
    }
    return { points, firstCooldown, g, announced };
  }
  const solo = series(12, false);
  const follower = solo.firstCooldown?.scope === '个人' ? series(6, false, solo.g, solo.announced) : null;
  return { solo, follower, group: series(12, true) };
}

function clearDisabledCooldowns(cfg, nowMs) {
  let changed = false;
  if (cfg.groupCooldownSec === 0 && groupCooldownUntil.size) {
    groupCooldownUntil.clear();
    changed = true;
  }
  if (cfg.userCooldownSec === 0 && userCooldownUntil.size) {
    userCooldownUntil.clear();
    changed = true;
  }
  return !changed || persistCriticalState(nowMs);
}

function evaluatePokeWakeInner(ctx, deps) {
  const { sessionKey, reason, unreadCount = 0, recentUserText = '', config = {} } = ctx;
  if (String(reason || '').toLowerCase() !== 'poke' || ctx.isOwnerSession || !isGroupSessionKey(sessionKey)) {
    return { skip: false };
  }
  const nowMs = typeof deps.now === 'function' ? deps.now() : Date.now();
  const actor = resolvePokeActor(ctx, deps, nowMs);
  if (!actor) return { skip: false };
  const preferExplicitCurve = deps.ignoreCurveFile === true ||
    (typeof deps.now === 'function' && Object.keys(DEFAULT_CURVE_CONFIG).some(k => Object.hasOwn(config || {}, k)));
  const cfg = normalizeConfig(config, { preferExplicitCurve });
  clearDisabledCooldowns(cfg, nowMs);
  const userMapKey = sessionKey + '::' + actor.actorKey;
  const base = { ts: nowMs, sessionKey, actor: actor.name || actor.uid };
  stats.totalGroupPokes++;
  function finish(verdict, reason, critical = false, extraPrompt = '') {
    const skip = verdict === 'skip' || verdict === 'pokeback';
    if (skip) stats.skipped++;
    else stats.allowed++;
    pushLog({ ...base, verdict, reason }, critical);
    if (verdict === 'pokeback') return { skip: true, pokeBack: true };
    return extraPrompt ? { skip, extraPrompt } : { skip };
  }

  if (actor.isOwner) {
    stats.exemptedOwner++;
    return finish('allow', '主人自动豁免');
  }
  if (actor.lower && parseExemptSet(cfg.exemptNames).has(actor.lower)) {
    stats.exemptedName++;
    return finish('allow', '豁免名单直通');
  }
  const gUntil = groupCooldownUntil.get(sessionKey) || 0;
  const uUntil = userCooldownUntil.get(userMapKey) || 0;
  if (gUntil > nowMs || uUntil > nowMs) {
    const group = gUntil > nowMs;
    if (group) stats.skippedGroupCooldown++;
    else stats.skippedUserCooldown++;
    const wait = Math.ceil(((group ? gUntil : uUntil) - nowMs) / 1000);
    return finish('skip', `${group ? '全群' : '个人'}冷却中(剩${wait}s)`);
  }

  const bucket = windows.get(sessionKey) || { group: [], users: new Map() };
  const groupTimes = pruneWindow(bucket.group, nowMs, MAX_PERSIST_WINDOW_MS);
  const userTimes = pruneWindow(bucket.users.get(actor.actorKey), nowMs, MAX_PERSIST_WINDOW_MS);
  const windowMs = cfg.decayWindowMin * 60_000;
  const g = countWindow(groupTimes, nowMs, windowMs);
  const u = countWindow(userTimes, nowMs, windowMs);
  const unreadVerified = Boolean(deps.hasActorSubstantiveUnread) || actor.unreadVerified;
  const unreadUnverified = Number(unreadCount) > 1 && !unreadVerified;
  const hasUnread = Number(unreadCount) > 1 && (deps.hasActorSubstantiveUnread
    ? Boolean(deps.hasActorSubstantiveUnread(sessionKey, {
      actorId: actor.uid || actor.lower, actorName: actor.name, actorNameLower: actor.lower, recentUserText,
    }))
    : hasActorSubstantiveUnread(actor.unread, actor.uid, actor.lower));
  const lastRequest = userLastPokeBackAt.get(userMapKey);
  const lastAnnounce = groupLastUserAnnounceAt.get(sessionKey);
  const step = decidePokeStep(cfg, u, g, {
    hasUnread,
    unreadUnverified,
    requestReady: lastRequest == null || nowMs - lastRequest >= cfg.firstPokeBackCooldownMin * 60_000,
    announceReady: lastAnnounce == null || nowMs - lastAnnounce >= USER_ANNOUNCE_COOLDOWN_MS,
  });

  // 仅按最大窗口裁剪历史，切换预设不能让群和个人的记录各自消失。
  groupTimes.push(nowMs);
  bucket.group = groupTimes;
  if (!step.allowUnread) {
    userTimes.push(nowMs);
    rememberWindow(bucket.users, actor.actorKey, userTimes, MAX_USERS_PER_GROUP);
  }
  rememberWindow(windows, sessionKey, bucket, MAX_GROUPS);
  const transition = `u:${u}→${step.allowUnread ? u : u + 1},g:${g}→${g + 1}`;

  const group = step.cooldown === 'group';
  const scope = group ? '全群' : '个人';
  const duration = group ? cfg.groupCooldownSec : cfg.userCooldownSec;
  if (step.cooldown) {
    if (group) {
      groupCooldownUntil.set(sessionKey, nowMs + duration * 1000);
      stats.triggeredGroupCooldown++;
    } else {
      userCooldownUntil.set(userMapKey, nowMs + duration * 1000);
      stats.triggeredUserCooldown++;
    }
  }
  if (step.allowUnread) {
    stats.allowedWithUnread++;
    const note = step.cooldown ? ' · 已触发' + scope + '冷却' : '';
    return finish('allow', `本人有有效未读(${transition}${note})`, Boolean(step.cooldown));
  }
  if (step.cooldown) {
    const prob = group ? '群氛围' + formatPct(step.groupProb) : '概率' + formatPct(step.probability);
    const detail = `触发${scope}冷却(${duration}s · ${prob} · ${transition})`;
    if (step.announce) {
      if (group) stats.announcedGroupCooldown++;
      else {
        groupLastUserAnnounceAt.set(sessionKey, nowMs);
        stats.announcedUserCooldown++;
      }
      const prompt = group
        ? '【戳一戳防刷屏提示】群里大家最近连续频繁戳你，你已经有点被戳烦了。请用符合自己人设的简短一句话自然吐槽一句（表达别再戳了、接下来暂时不理戳一戳了），说完即可，不要长篇大论。'
        : '【戳一戳防刷屏提示】刚刚戳你的这位群友最近连续频繁戳你，你有点被戳烦了。请用符合自己人设的简短一句话自然吐槽对方（表达别再一直戳了、接下来暂时不理他戳一戳了），说完即可，不要长篇大论。';
      return finish('announce', detail + ' · 请求吐槽', true, prompt);
    }
    if (group) stats.skippedGroupCooldown++;
    else stats.skippedUserCooldown++;
    return finish('skip', detail, true);
  }
  if (step.requestPoke) {
    // 宿主暂无回执。只记录请求并限制重复请求，不推断是否送达。
    userLastPokeBackAt.set(userMapKey, nowMs);
    stats.pokeBacked++;
    return finish('pokeback', `首戳 0-Token 请求回戳(${transition})`, true);
  }
  const rand = typeof deps.random === 'function' ? deps.random() : Math.random();
  const roll = `${formatPct(step.probability)} · ${transition}`;
  if (rand >= step.probability) {
    stats.skippedProbability++;
    return finish('skip', `概率略过(${roll})`);
  }
  return finish('allow', `放行(${roll})`);
}

function buildDashboardSnapshot(config = {}) {
  const nowMs = Date.now();
  const cfg = normalizeConfig(config);
  const windowMs = cfg.decayWindowMin * 60 * 1000;

  const byGroup = new Map();
  for (const [uk, until] of userCooldownUntil) {
    if (until <= nowMs) {
      userCooldownUntil.delete(uk);
      continue;
    }
    if (!cfg.userCooldownSec) continue;
    const sk = uk.slice(0, uk.indexOf('::'));
    byGroup.set(sk, (byGroup.get(sk) || 0) + 1);
  }
  const activeGroups = [];
  const groups = new Set([...windows.keys(), ...groupCooldownUntil.keys(), ...byGroup.keys()]);
  for (const sk of groups) {
    const times = windows.get(sk)?.group || [];
    const count = countWindow(times, nowMs, windowMs);
    const cdUntil = cfg.groupCooldownSec && groupCooldownUntil.get(sk) || 0;
    const coolingUsers = byGroup.get(sk) || 0;
    if (count || cdUntil > nowMs || coolingUsers) {
      const groupProb = decidePokeStep(cfg, 0, count).groupProb;
      activeGroups.push({
        sessionKey: sk,
        windowPokes: count,
        groupProb: Number(groupProb.toFixed(4)),
        groupCooldownRemainSec: cdUntil > nowMs ? Math.ceil((cdUntil - nowMs) / 1000) : 0,
        coolingUsers,
      });
    }
  }
  activeGroups.sort((a, b) => b.windowPokes - a.windowPokes || b.groupCooldownRemainSec - a.groupCooldownRemainSec);

  let customPresets = [], presetError = '';
  try { customPresets = readCustomPresetsFromDisk(); }
  catch (error) { presetError = error.message; }

  return {
    ok: true,
    nowMs,
    config: cfg,
    builtinPresets: BUILTIN_PRESETS,
    customPresets, presetError, persistenceError,
    activeGroupCount: activeGroups.length,
    stats: { ...stats },
    activeGroups: activeGroups.slice(0, 12),
    recentLogs: recentLogs.slice(0, 24),
  };
}

function buildPanelHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root {
    --surface: #f8fafd;
    --surface-2: #ffffff;
    --border: rgba(15, 23, 42, 0.08);
    --border-strong: rgba(15, 23, 42, 0.14);
    --text: #182234;
    --muted: #64748b;
    --primary: #2563eb;
    --primary-hover: #1d4ed8;
    --primary-soft: rgba(37, 99, 235, 0.10);
    --c1: #2563eb;
    --c2: #d97706;
    --c3: #059669;
    --danger: #dc2626;
    --danger-soft: rgba(220, 38, 38, 0.07);
    --ok-bg: rgba(5, 150, 105, 0.10);
    --ok-fg: #047857;
    --skip-bg: rgba(220, 38, 38, 0.10);
    --skip-fg: #b91c1c;
    --ann-bg: rgba(217, 119, 6, 0.12);
    --ann-fg: #b45309;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --surface: rgba(30, 41, 59, 0.55);
      --surface-2: rgba(15, 23, 42, 0.65);
      --border: rgba(148, 163, 184, 0.14);
      --border-strong: rgba(148, 163, 184, 0.24);
      --text: #e2e8f0;
      --muted: #94a3b8;
      --primary: #60a5fa;
      --primary-hover: #3b82f6;
      --primary-soft: rgba(96, 165, 250, 0.14);
      --c1: #60a5fa;
      --c2: #fbbf24;
      --c3: #34d399;
      --danger: #f87171;
      --danger-soft: rgba(248, 113, 113, 0.10);
      --ok-bg: rgba(52, 211, 153, 0.14);
      --ok-fg: #6ee7b7;
      --skip-bg: rgba(248, 113, 113, 0.14);
      --skip-fg: #fca5a5;
      --ann-bg: rgba(251, 191, 36, 0.14);
      --ann-fg: #fcd34d;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.45;
  }
  #panelRoot {
    width: 100%;
    padding: 2px 2px 4px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 2px 2px 0;
  }
  .status-line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
  }
  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c3);
    box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.16);
    flex-shrink: 0;
  }
  .toolbar-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .notice { padding: 9px 12px; border-radius: 8px; background: var(--danger-soft); color: var(--danger); }
  #clearConfirm .toolbar-actions { margin-top: 8px; }
  #btnConfirmClear { color: var(--danger); }
  .note { font-size: 11.5px; color: var(--muted); overflow-wrap: anywhere; }
  #policyNote { margin: 0 0 6px; }

  .btn {
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    border-radius: 8px;
    padding: 5px 11px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background .15s, border-color .15s, opacity .15s;
  }
  .btn:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary {
    background: var(--primary);
    border-color: var(--primary);
    color: #fff;
  }
  .btn-primary:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); color: #fff; }
  .btn-ghost {
    border-color: transparent;
    background: transparent;
    color: var(--muted);
    padding: 5px 8px;
  }
  .btn-ghost:hover:not(:disabled) { color: var(--text); background: var(--surface); border-color: transparent; }

  .kpis {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
  }
  .kpi {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 9px 12px;
  }
  .kpi-k { font-size: 11px; color: var(--muted); }
  .kpi-v { font-size: 20px; font-weight: 700; margin-top: 2px; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .kpi-s { font-size: 11px; color: var(--muted); margin-top: 2px; overflow-wrap: anywhere; }

  .section {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .sec-title { font-size: 13px; font-weight: 600; color: var(--text); }

  .legend {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    font-size: 11.5px;
    color: var(--muted);
  }
  .lg { display: inline-flex; align-items: center; gap: 5px; }
  .lg-line { width: 12px; height: 2.5px; border-radius: 2px; display: inline-block; }
  .lg-dash { width: 12px; height: 0; border-top: 2px dashed var(--danger); display: inline-block; }

  .chart-shell {
    position: relative;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px 4px;
  }
  .chart-svg { width: 100%; height: 225px; display: block; overflow: visible; }
  .chart-tip {
    position: absolute;
    top: 10px;
    right: 12px;
    background: var(--surface-2);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 5px 9px;
    font-size: 11.5px;
    color: var(--text);
    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
    pointer-events: none;
    display: none;
    gap: 4px 10px;
    flex-wrap: wrap;
    max-width: calc(100% - 24px);
    align-items: center;
    font-variant-numeric: tabular-nums;
  }
  .chart-tip.show { display: flex; }

  .milestones {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin-top: 10px;
  }
  .ms {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 7px 10px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .ms-k { font-size: 11px; color: var(--muted); }
  .ms-v { font-size: 12.5px; font-weight: 600; color: var(--text); font-variant-numeric: tabular-nums; }

  .controls {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;
    margin-top: 10px;
  }
  .ctrl {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 8px 9px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ctrl-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .ctrl-label { font-size: 11.5px; color: var(--muted); white-space: nowrap; }
  .num-wrap {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 1px 5px;
  }
  .num-wrap:focus-within { border-color: var(--primary); }
  .num-input {
    width: 44px;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--primary);
    font-size: 12px;
    font-weight: 600;
    text-align: right;
    font-variant-numeric: tabular-nums;
    padding: 1px 0;
  }
  .num-unit { font-size: 11px; color: var(--muted); user-select: none; }
  input[type="range"] {
    width: 100%;
    height: 4px;
    accent-color: var(--primary);
    cursor: pointer;
    margin: 2px 0 0;
  }

  .save-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  .save-status { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  .save-status.dirty { color: var(--c2); font-weight: 500; }
  .save-status.saved { color: var(--c3); font-weight: 500; }
  .save-status.error { color: var(--danger); font-weight: 500; }
  .save-btns { display: flex; gap: 6px; align-items: center; }

  .preset-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 9px;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .preset-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1;
    min-width: 0;
  }
  .preset-label {
    font-size: 11.5px;
    color: var(--muted);
    font-weight: 600;
    margin-right: 2px;
    white-space: nowrap;
  }
  .preset-chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--text);
    border-radius: 999px;
    padding: 0 5px 0 0;
    font-size: 11.5px;
    transition: all .15s ease;
    max-width: 190px;
  }
  .preset-chip:hover, .preset-chip:focus-within { border-color: var(--primary); color: var(--primary); }
  .preset-chip.active {
    background: var(--primary-soft);
    border-color: var(--primary);
    color: var(--primary);
    font-weight: 600;
  }
  .preset-chip-btn {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    padding: 3px 6px 3px 9px;
    border-radius: 999px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    outline: none;
  }
  .preset-chip-btn:only-child { padding-right: 9px; }
  .preset-chip-btn:focus-visible, .preset-chip-del:focus-visible {
    box-shadow: 0 0 0 2px var(--primary-soft);
  }
  .preset-chip-del {
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
    padding: 0 2px;
    border-radius: 50%;
  }
  .preset-chip-del:hover { color: var(--danger); background: var(--danger-soft); }
  .preset-add-wrap {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .preset-input {
    width: 128px;
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
    font-size: 12px;
    padding: 4px 8px;
    outline: none;
  }
  .preset-input:focus { border-color: var(--primary); }
  .preset-hint {
    width: 100%;
    font-size: 11px;
    color: var(--muted);
    margin-top: 2px;
  }

  .monitor-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr);
    gap: 10px;
  }
  .group-list, .log-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 195px;
    overflow-y: auto;
  }
  .g-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 9px;
    border-radius: 8px;
    background: var(--surface-2);
    border: 1px solid var(--border);
  }
  .g-key { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11.5px; color: var(--muted); min-width: 88px; overflow-wrap: anywhere; }
  .bar-wrap { flex: 1; height: 6px; background: rgba(148, 163, 184, 0.20); border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; transition: width .25s ease; }
  .g-meta { font-size: 11.5px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }

  .log-item {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 9px;
    border-radius: 8px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    font-size: 12px;
    flex-wrap: wrap;
    overflow-wrap: anywhere;
  }
  .log-session {
    margin-left: auto;
    text-align: right;
    flex-shrink: 0;
  }
  .badge { padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 600; }
  .badge.allow { background: var(--ok-bg); color: var(--ok-fg); }
  .badge.skip { background: var(--skip-bg); color: var(--skip-fg); }
  .badge.announce { background: var(--ann-bg); color: var(--ann-fg); }
  .badge.pokeback { background: var(--primary-soft); color: var(--primary); }
  .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; color: var(--muted); font-size: 11.5px; }
  .empty { text-align: center; color: var(--muted); padding: 16px 8px; font-size: 12px; }

  @media (max-width: 900px) {
    .controls { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .monitor-grid { grid-template-columns: 1fr; }
  }
  @media (max-width: 640px) {
    .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .g-row, .preset-add-wrap, .ctrl-top { flex-wrap: wrap; }
    .bar-wrap { min-width: 45px; }
    .milestones { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div id="panelRoot">
  <div class="toolbar">
    <div class="status-line">
      <span class="live-dot"></span>
      <span id="syncPill">加载中...</span>
      <span>·</span>
      <span id="cfgNote">读取生效参数...</span>
    </div>
    <div class="toolbar-actions">
      <button class="btn" id="btnRefresh" type="button">刷新数据</button>
      <button class="btn" id="btnClear" type="button" aria-expanded="false" aria-controls="clearConfirm">重置冷却与统计</button>
    </div>
  </div>
  <div id="panelError" class="notice" role="alert" hidden></div>
  <div id="clearConfirm" class="notice" hidden>
    确定清空所有群的统计、日志、滑动窗口、个人及全群冷却、请求回戳与吐槽间隔吗？参数和预设会保留。
    <div class="toolbar-actions">
      <button class="btn" id="btnCancelClear" type="button">取消</button>
      <button class="btn" id="btnConfirmClear" type="button">确认重置所有群</button>
    </div>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="kpi-k">群戳判定次数</div><div class="kpi-v" id="kTotal">0</div><div class="kpi-s" id="kAllow">放行 0 次</div></div>
    <div class="kpi"><div class="kpi-k">跳过唤醒</div><div class="kpi-v" id="kSkip">0</div><div class="kpi-s" id="kRate">拦截率 0%</div></div>
    <div class="kpi"><div class="kpi-k">冷却触发</div><div class="kpi-v" id="kCd">0</div><div class="kpi-s" id="kCdSub">个人 0 · 全群 0</div></div>
    <div class="kpi"><div class="kpi-k">直通豁免</div><div class="kpi-v" id="kEx">0</div><div class="kpi-s" id="kExSub">主人 0 · 名单 0 · 未读 0</div></div>
  </div>

  <div class="section">
    <div class="sec-head">
      <span class="sec-title">双因子衰减曲线与参数调节</span>
      <div class="legend">
        <span class="lg"><i class="lg-line" style="background:var(--c1)"></i>单人狂戳</span>
        <span class="lg"><i class="lg-line" style="background:var(--c2)"></i>跟风戳（前人已冷却）</span>
        <span class="lg"><i class="lg-line" style="background:var(--c3)"></i>全群氛围（不同人）</span>
        <span class="lg"><i class="lg-dash"></i>冷却阈值</span>
      </div>
    </div>

    <div id="policyNote" class="note"></div>
    <div class="chart-shell">
      <div id="chartTip" class="chart-tip"></div>
      <div id="chartWrap"></div>
    </div>

    <div class="milestones" id="milestones"></div>

    <div class="controls">
      <div class="ctrl">
        <div class="ctrl-top">
          <span class="ctrl-label">初始概率</span>
          <span class="num-wrap"><input class="num-input" id="nBase" type="number" min="5" max="100" step="1" value="80" /><span class="num-unit">%</span></span>
        </div>
        <input id="sBase" type="range" min="5" max="100" step="1" value="80" />
      </div>
      <div class="ctrl">
        <div class="ctrl-top">
          <span class="ctrl-label">个人衰减</span>
          <span class="num-wrap"><input class="num-input" id="nUser" type="number" min="0.10" max="0.99" step="0.01" value="0.60" /><span class="num-unit">×</span></span>
        </div>
        <input id="sUser" type="range" min="0.10" max="0.99" step="0.01" value="0.60" />
      </div>
      <div class="ctrl">
        <div class="ctrl-top">
          <span class="ctrl-label">群衰减</span>
          <span class="num-wrap"><input class="num-input" id="nGroup" type="number" min="0.10" max="0.99" step="0.01" value="0.72" /><span class="num-unit">×</span></span>
        </div>
        <input id="sGroup" type="range" min="0.10" max="0.99" step="0.01" value="0.72" />
      </div>
      <div class="ctrl">
        <div class="ctrl-top">
          <label class="ctrl-label" for="nThresh" title="阈值至少低于初始概率 1 个百分点">冷却阈值</label>
          <span class="num-wrap"><input class="num-input" id="nThresh" type="number" min="1" max="90" step="1" value="12" /><span class="num-unit">%</span></span>
        </div>
        <input id="sThresh" type="range" min="1" max="90" step="1" value="12" />
      </div>
      <div class="ctrl">
        <div class="ctrl-top">
          <span class="ctrl-label">滑动窗口</span>
          <span class="num-wrap"><input class="num-input" id="nWin" type="number" min="1" max="120" step="1" value="12" /><span class="num-unit">分</span></span>
        </div>
        <input id="sWin" type="range" min="1" max="120" step="1" value="12" />
      </div>
    </div>

    <div class="preset-bar">
      <div class="preset-chips" id="presetChips">
        <span class="preset-label">方案预设</span>
      </div>
      <div class="preset-add-wrap">
        <button class="btn btn-ghost" id="btnAddPresetToggle" type="button">+ 存为预设</button>
        <input class="preset-input" id="presetNameInput" type="text" maxlength="24" placeholder="输入预设名称..." hidden />
        <button class="btn btn-primary" id="btnConfirmAddPreset" type="button" hidden>保存预设</button>
        <button class="btn" id="btnCancelAddPreset" type="button" hidden>取消</button>
      </div>
      <div class="preset-hint" id="presetCooldownHint" hidden></div>
    </div>

    <div class="save-bar">
      <span id="saveStatus" class="save-status">拖动滑块、输入数字或点击上方预设预览曲线，点击右侧保存后生效</span>
      <div class="save-btns">
        <button class="btn btn-ghost" id="btnDefaults" type="button">恢复默认</button>
        <button class="btn" id="btnReset" type="button" disabled>重置</button>
        <button class="btn btn-primary" id="btnSave" type="button" disabled>保存参数</button>
      </div>
    </div>
  </div>

  <div class="monitor-grid">
    <div class="section">
      <div class="sec-head">
        <span class="sec-title">活跃群氛围</span><span id="groupCount" class="note"></span>
      </div>
      <div id="groupList" class="group-list"><div class="empty">当前没有活跃群戳记录</div></div>
    </div>
    <div class="section">
      <div class="sec-head">
        <span class="sec-title">最近判定记录</span>
      </div>
      <div id="logList" class="log-list"><div class="empty">暂无群戳判定记录</div></div>
    </div>
  </div>
</div>

<script>
  const DEFAULT_CURVE_CONFIG = ${JSON.stringify(DEFAULT_CURVE_CONFIG)};
  const clampNum = ${clampNum.toString()};
  const normalizeCurveParams = ${normalizeCurveParams.toString()};
  const decidePokeStep = ${decidePokeStep.toString()};
  const simulatePokeCurves = ${simulatePokeCurves.toString()};
  let policy = ${JSON.stringify(normalizeConfig({}, { preferExplicitCurve: true }))};
  let builtinPresets = ${JSON.stringify(BUILTIN_PRESETS)};
  let customPresets = [];
  let seq = 0;
  const pending = new Map();
  let savedCurve = { ...DEFAULT_CURVE_CONFIG };
  let dirty = false;
  let draftVersion = 0, refreshVersion = 0, saveVersion = 0;
  let saving = false, changingPreset = false, clearing = false;
  let lastReportedHeight = 0;

  function callExtAction(action, payload = {}) {
    return new Promise((resolve, reject) => {
      const reqId = 'pg_' + (++seq) + '_' + Date.now();
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error('action timeout'));
      }, 10000);
      pending.set(reqId, { resolve, reject, timer });
      window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload }, '*');
    });
  }

  window.addEventListener('message', (ev) => {
    const msg = ev && ev.data;
    if (ev.source !== window.parent || !msg || msg.type !== 'hakimi-ext-result' || !msg.reqId) return;
    const item = pending.get(msg.reqId);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(msg.reqId);
    if (msg.ok) item.resolve(msg.result);
    else item.reject(new Error(msg.error || 'action failed'));
  });

  function postResize() {
    const root = document.getElementById('panelRoot');
    if (!root) return;
    const rectH = Math.ceil(root.getBoundingClientRect().height) + 8;
    const clamped = Math.max(320, Math.min(1200, rectH));
    if (Math.abs(clamped - lastReportedHeight) >= 2) {
      lastReportedHeight = clamped;
      window.parent.postMessage({ type: 'hakimi-ext-resize', height: clamped }, '*');
    }
  }

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => postResize());
    ro.observe(document.getElementById('panelRoot'));
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function pct(v) { return Math.round(Math.max(0, Math.min(1, v)) * 100) + '%'; }
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function fmtDateTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + fmtTime(ts);
  }

  const fields = [
    { key: 'baseProbability', s: document.getElementById('sBase'), n: document.getElementById('nBase'), min: 5, max: 100, step: 1, scale: 100, decimals: 0 },
    { key: 'userDecayFactor', s: document.getElementById('sUser'), n: document.getElementById('nUser'), min: 0.10, max: 0.99, step: 0.01, scale: 1, decimals: 2 },
    { key: 'groupDecayFactor', s: document.getElementById('sGroup'), n: document.getElementById('nGroup'), min: 0.10, max: 0.99, step: 0.01, scale: 1, decimals: 2 },
    { key: 'cooldownThreshold', s: document.getElementById('sThresh'), n: document.getElementById('nThresh'), min: 1, max: 90, step: 1, scale: 100, decimals: 0 },
    { key: 'decayWindowMin', s: document.getElementById('sWin'), n: document.getElementById('nWin'), min: 1, max: 120, step: 1, scale: 1, decimals: 0 },
  ];

  function readDraftCurve() {
    const values = Object.fromEntries(fields.map(f => [f.key, Number(f.s.value) / f.scale]));
    return normalizeCurveParams(values);
  }

  function sameCurve(a, b) {
    return fields.every(f => a[f.key] === b[f.key]);
  }

  function updateDirtyUI(statusText, statusClass) {
    const draft = readDraftCurve();
    dirty = !sameCurve(draft, savedCurve);
    document.getElementById('btnSave').disabled = saving || !dirty;
    document.getElementById('btnReset').disabled = !dirty;
    const st = document.getElementById('saveStatus');
    if (statusText) {
      st.textContent = statusText;
      st.className = 'save-status ' + (statusClass || '');
    } else if (dirty) {
      st.textContent = '● 参数已修改（仅预览），点击「保存参数」生效';
      st.className = 'save-status dirty';
    } else {
      st.textContent = '当前参数已生效 · 可拖动滑块或直接输入数字调整';
      st.className = 'save-status';
    }
  }

  function writeControls(cfg) {
    const curve = normalizeCurveParams(cfg);
    for (const f of fields) {
      const max = f.key === 'cooldownThreshold'
        ? Math.min(f.max, Math.round(curve.baseProbability * 100) - 1) : f.max;
      f.s.max = f.n.max = String(max);
      const value = (curve[f.key] * f.scale).toFixed(f.decimals);
      f.s.value = f.n.value = value;
    }
  }

  function applyCurveToControls(cfg) {
    draftVersion++;
    writeControls(cfg);
    renderChart();
    updateDirtyUI();
  }

  function renderChart() {
    const c = { ...policy, ...readDraftCurve() };
    const thresh = c.cooldownThreshold;
    const curves = simulatePokeCurves(c);
    const solo = curves.solo.points;
    const follower = curves.follower?.points || [];
    const group = curves.group.points;
    const maxSteps = solo.length;
    const soloCdAt = curves.solo.firstCooldown?.at;
    const folCdAt = curves.follower?.firstCooldown?.at;
    const grpCdAt = curves.group.firstCooldown?.at;
    const seconds = n => n > 0 ? n + ' 秒' : '关闭';
    document.getElementById('policyNote').textContent =
      '折线展示窗口内连续纯戳的双因子衰减概率（空心圈为 0-Token 请求回戳，高亮圈为触发冷却）。个人冷却' +
      seconds(c.userCooldownSec) + '，全群冷却' + seconds(c.groupCooldownSec) +
      (c.firstPokeBackEnabled ? '，首戳可请求回戳（g ≤ ' + c.firstPokeBackMaxGroupPokes + '）' : '，首戳请求回戳关闭') + '。';

    const W = 760, H = 225, padL = 42, padR = 16, padT = 16, padB = 28;
    const pw = W - padL - padR, ph = H - padT - padB;
    const sx = (k) => padL + ((k - 1) / (maxSteps - 1)) * pw;
    const sy = (p) => padT + (1 - Math.max(0, Math.min(1, p))) * ph;
    const plotY = (pt) => (pt.probability != null ? pt.probability : 0);
    const linePath = (pts) => pts.map((pt, i) => (i ? 'L' : 'M') + sx(pt.x).toFixed(1) + ' ' + sy(plotY(pt)).toFixed(1)).join(' ');
    const areaPath = (pts) => {
      if (!pts.length) return '';
      return linePath(pts) + ' L' + sx(pts[pts.length - 1].x).toFixed(1) + ' ' + sy(0).toFixed(1) + ' L' + sx(pts[0].x).toFixed(1) + ' ' + sy(0).toFixed(1) + ' Z';
    };

    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const gridHtml = yTicks.map((t) => {
      const y = sy(t).toFixed(1);
      return '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="var(--border)" stroke-dasharray="' + (t === 0 ? '' : '3 4') + '"/>' +
        '<text x="' + (padL - 8) + '" y="' + (Number(y) + 4) + '" text-anchor="end" fill="var(--muted)" font-size="10.5">' + Math.round(t * 100) + '%</text>';
    }).join('');

    const xTicks = Array.from({ length: maxSteps }, (_, i) => i + 1).map((k) =>
      '<text x="' + sx(k).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="var(--muted)" font-size="10.5">' + k + '</text>'
    ).join('');

    const ty = sy(thresh).toFixed(1);
    const cdZoneH = Math.max(0, sy(0) - Number(ty)).toFixed(1);

    const drawDots = (pts, color, highlightPred) => pts.map((pt) => {
      const isPokeReq = pt.label === '请求回戳';
      const hi = highlightPred(pt);
      const r = hi ? 4.4 : (isPokeReq ? 3.8 : 2.6);
      const fill = isPokeReq ? 'var(--surface-2)' : color;
      const stroke = isPokeReq
        ? ' stroke="' + color + '" stroke-width="2"'
        : (hi ? ' stroke="var(--surface-2)" stroke-width="1.8"' : '');
      return '<circle cx="' + sx(pt.x).toFixed(1) + '" cy="' + sy(plotY(pt)).toFixed(1) + '" r="' + r + '" fill="' + fill + '"' + stroke + '/>';
    }).join('');

    const hitCols = Array.from({ length: maxSteps }, (_, i) => {
      const k = i + 1;
      const cx = sx(k);
      const colW = pw / (maxSteps - 1);
      return '<rect class="hit-col" data-k="' + k + '" x="' + (cx - colW / 2).toFixed(1) + '" y="' + padT + '" width="' + colW.toFixed(1) + '" height="' + ph + '" fill="transparent" style="cursor:crosshair"/>';
    }).join('');

    document.getElementById('chartWrap').innerHTML =
      '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' +
        '<defs>' +
          '<linearGradient id="gSolo" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--c1)" stop-opacity="0.14"/><stop offset="100%" stop-color="var(--c1)" stop-opacity="0"/></linearGradient>' +
        '</defs>' +
        (c.userCooldownSec || c.groupCooldownSec ? '<rect x="' + padL + '" y="' + ty + '" width="' + pw + '" height="' + cdZoneH + '" fill="var(--danger-soft)" rx="2"/>' : '') +
        gridHtml + xTicks +
        '<line x1="' + padL + '" y1="' + ty + '" x2="' + (W - padR) + '" y2="' + ty + '" stroke="var(--danger)" stroke-width="1.4" stroke-dasharray="5 4"/>' +
        '<text x="' + (W - padR - 4) + '" y="' + (Number(ty) - 5) + '" text-anchor="end" fill="var(--danger)" font-size="10.5" font-weight="600">' +
        (c.userCooldownSec || c.groupCooldownSec ? '冷却线 ' : '阈值未启用 ') + pct(thresh) + '</text>' +
        '<path d="' + areaPath(solo) + '" fill="url(#gSolo)"/>' +
        '<path d="' + linePath(group) + '" fill="none" stroke="var(--c3)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="' + linePath(follower) + '" fill="none" stroke="var(--c2)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="' + linePath(solo) + '" fill="none" stroke="var(--c1)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>' +
        drawDots(group, 'var(--c3)', (pt) => pt.x === grpCdAt) +
        drawDots(follower, 'var(--c2)', (pt) => pt.x === 1 || pt.x === folCdAt) +
        drawDots(solo, 'var(--c1)', (pt) => pt.x === soloCdAt) +
        '<line id="hoverGuide" x1="0" y1="' + padT + '" x2="0" y2="' + (padT + ph) + '" stroke="var(--border-strong)" stroke-dasharray="3 3" visibility="hidden"/>' +
        hitCols +
      '</svg>';

    const tip = document.getElementById('chartTip');
    tip.classList.remove('show');
    const guide = document.getElementById('hoverGuide');
    document.querySelectorAll('.hit-col').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        const k = Number(el.getAttribute('data-k'));
        const sPt = solo[k - 1];
        const gPt = group[k - 1];
        const fPt = follower[k - 1];
        if (guide) {
          guide.setAttribute('x1', sx(k).toFixed(1));
          guide.setAttribute('x2', sx(k).toFixed(1));
          guide.setAttribute('visibility', 'visible');
        }
        const describe = pt => {
          const base = pct(plotY(pt));
          if (!pt.label) return base;
          if (pt.label === '请求回戳') return base + ' · 0-Token 请求回戳（不唤醒模型）';
          if (pt.y === 1) return base + ' · ' + pt.label + '（本次放行）';
          return base + ' · ' + pt.label;
        };
        tip.innerHTML =
          '<strong>第 ' + k + ' 戳</strong>' +
          '<span style="color:var(--c1)">单人 ' + describe(sPt) + '</span>' +
          (fPt ? ('<span style="color:var(--c2)">跟风 ' + describe(fPt) + '</span>') : '') +
          '<span style="color:var(--c3)">群氛围 ' + describe(gPt) + '</span>';
        tip.classList.add('show');
      });
    });
    document.getElementById('chartWrap').onmouseleave = () => {
      tip.classList.remove('show');
      if (guide) guide.setAttribute('visibility', 'hidden');
    };

    const milestone = series => series.firstCooldown
      ? '第 ' + series.firstCooldown.at + ' 戳进' + series.firstCooldown.scope + '冷却'
      : series.points.length + ' 戳内未进冷却';
    const followerHint = curves.follower
      ? '首戳 ' + (follower[0].label || pct(follower[0].y)) + ' · ' + milestone(curves.follower)
      : (curves.solo.firstCooldown ? '已全群冷却，跟风戳也被拦截' : '未触发个人冷却，暂无跟风场景');
    document.getElementById('milestones').innerHTML =
      '<div class="ms"><span class="ms-k">单人狂戳</span><span class="ms-v">' + milestone(curves.solo) + '</span></div>' +
      '<div class="ms"><span class="ms-k">前人冷却后他人跟风</span><span class="ms-v">' + followerHint + '</span></div>' +
      '<div class="ms"><span class="ms-k">不同成员 · ' + c.decayWindowMin + ' 分钟滑窗</span><span class="ms-v">' + milestone(curves.group) + '</span></div>';
  }

  for (const f of fields) {
    f.s.addEventListener('input', () => {
      applyCurveToControls(readDraftCurve());
      renderPresets();
    });
    f.n.addEventListener('input', () => {
      draftVersion++;
      if (!Number.isFinite(f.n.valueAsNumber)) return;
      const v = clamp(f.n.valueAsNumber, f.min, Number(f.n.max));
      f.s.value = v.toFixed(f.decimals);
      if (f.n.valueAsNumber > Number(f.n.max)) f.n.value = f.s.value;
      renderChart();
      updateDirtyUI();
      renderPresets();
    });
    f.n.addEventListener('blur', () => {
      writeControls(readDraftCurve());
      renderChart();
      updateDirtyUI();
      renderPresets();
    });
  }

  function renderPresets() {
    const box = document.getElementById('presetChips');
    const hintEl = document.getElementById('presetCooldownHint');
    if (!box) return;
    const draft = readDraftCurve();
    const all = [...(Array.isArray(builtinPresets) ? builtinPresets : []), ...(Array.isArray(customPresets) ? customPresets : [])];
    let matchedHint = '';
    const html = ['<span class="preset-label">方案预设</span>'];
    for (const p of all) {
      const isMatch = p && p.params && sameCurve(draft, p.params);
      if (isMatch && p.cooldownHint) matchedHint = p.cooldownHint;
      const tip = [
        p.name,
        '初始 ' + pct(p.params.baseProbability),
        '个人 ' + Number(p.params.userDecayFactor).toFixed(2),
        '群 ' + Number(p.params.groupDecayFactor).toFixed(2),
        '阈值 ' + pct(p.params.cooldownThreshold),
        '窗口 ' + p.params.decayWindowMin + '分',
        p.cooldownHint || '',
      ].filter(Boolean).join(' · ');
      html.push(
        '<span class="preset-chip' + (isMatch ? ' active' : '') + '">' +
          '<button type="button" class="preset-chip-btn" data-preset-id="' + esc(p.id) + '" title="' + esc(tip) + '" aria-pressed="' + (isMatch ? 'true' : 'false') + '">' + esc(p.name) + '</button>' +
          (p.builtin ? '' : '<button type="button" class="preset-chip-del" data-del-preset-id="' + esc(p.id) + '" title="删除自定义预设" aria-label="删除自定义预设">×</button>') +
        '</span>'
      );
    }
    box.innerHTML = html.join('');
    if (hintEl) {
      if (matchedHint) {
        hintEl.textContent = matchedHint + '（可在下方冷却时长设置中同步调整）';
        hintEl.hidden = false;
      } else {
        hintEl.hidden = true;
      }
    }
    box.querySelectorAll('.preset-chip-btn').forEach((chip) => {
      chip.addEventListener('click', () => {
        const pid = chip.getAttribute('data-preset-id');
        const hit = all.find((x) => x.id === pid);
        if (!hit || !hit.params) return;
        applyCurveToControls(hit.params);
        renderPresets();
        if (sameCurve(readDraftCurve(), savedCurve)) {
          updateDirtyUI('已匹配当前生效参数（' + hit.name + '）');
        } else {
          updateDirtyUI('● 已载入预设「' + hit.name + '」，点击「保存参数」生效', 'dirty');
        }
      });
    });
    box.querySelectorAll('.preset-chip-del').forEach((btn) => {
      btn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const pid = btn.getAttribute('data-del-preset-id');
        if (!pid || changingPreset) return;
        changingPreset = true;
        refreshVersion++;
        try {
          const res = await callExtAction('deleteCustomPreset', { id: pid });
          if (res && Array.isArray(res.customPresets)) {
            customPresets = res.customPresets;
            renderPresets();
            updateDirtyUI('已删除自定义预设');
            postResize();
          }
        } catch (e) {
          updateDirtyUI('删除失败：' + (e?.message || e), 'error');
        } finally {
          changingPreset = false;
        }
      });
    });
  }

  function setAddPresetOpen(open) {
    const toggleBtn = document.getElementById('btnAddPresetToggle');
    const inp = document.getElementById('presetNameInput');
    const okBtn = document.getElementById('btnConfirmAddPreset');
    const cancelBtn = document.getElementById('btnCancelAddPreset');
    if (!toggleBtn || !inp || !okBtn || !cancelBtn) return;
    toggleBtn.hidden = open;
    inp.hidden = !open;
    okBtn.hidden = !open;
    cancelBtn.hidden = !open;
    if (open) {
      inp.value = '';
      inp.focus();
    }
    postResize();
  }

  document.getElementById('btnAddPresetToggle').addEventListener('click', () => setAddPresetOpen(true));
  document.getElementById('btnCancelAddPreset').addEventListener('click', () => setAddPresetOpen(false));
  document.getElementById('presetNameInput').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') document.getElementById('btnConfirmAddPreset').click();
    if (ev.key === 'Escape') setAddPresetOpen(false);
  });
  document.getElementById('btnConfirmAddPreset').addEventListener('click', async () => {
    const inp = document.getElementById('presetNameInput');
    const name = String(inp?.value || '').trim();
    if (!name) {
      updateDirtyUI('请先输入自定义预设名称', 'error');
      inp?.focus();
      return;
    }
    if (changingPreset) return;
    changingPreset = true;
    refreshVersion++;
    try {
      const res = await callExtAction('saveCustomPreset', { name, params: readDraftCurve() });
      if (res && Array.isArray(res.customPresets)) {
        customPresets = res.customPresets;
        setAddPresetOpen(false);
        renderPresets();
        updateDirtyUI('✓ 已保存自定义预设「' + name + '」', 'saved');
      }
    } catch (e) {
      updateDirtyUI('保存预设失败：' + (e?.message || e), 'error');
    } finally {
      changingPreset = false;
    }
  });

  function renderDashboard(data, editAtSend) {
    if (!data || !data.stats) return;
    const st = data.stats;
    policy = data.config || policy;
    const cfg = policy;
    savedCurve = normalizeCurveParams(cfg);
    const warning = document.getElementById('panelError');
    warning.textContent = [data.persistenceError, data.presetError].filter(Boolean).join(' ');
    warning.hidden = !warning.textContent;
    document.getElementById('btnAddPresetToggle').disabled = Boolean(data.presetError);
    document.getElementById('btnConfirmAddPreset').disabled = Boolean(data.presetError);

    document.getElementById('syncPill').textContent = '已同步 ' + fmtTime(data.nowMs || Date.now());
    document.getElementById('cfgNote').textContent =
      '初始 ' + pct(cfg.baseProbability) +
      ' · 个人 ' + Number(cfg.userDecayFactor).toFixed(2) +
      ' · 群 ' + Number(cfg.groupDecayFactor).toFixed(2) +
      ' · 阈值 ' + pct(cfg.cooldownThreshold) +
      ' · 窗口 ' + cfg.decayWindowMin + '分';

    if (Array.isArray(data.builtinPresets) && data.builtinPresets.length > 0) {
      builtinPresets = data.builtinPresets;
    }
    if (Array.isArray(data.customPresets)) {
      customPresets = data.customPresets;
    }

    if (editAtSend === draftVersion && !dirty && !fields.some(f => f.n === document.activeElement)) {
      writeControls(savedCurve);
    }
    renderChart();
    updateDirtyUI();
    renderPresets();

    const rate = st.totalGroupPokes > 0 ? Math.round((st.skipped / st.totalGroupPokes) * 100) : 0;
    document.getElementById('kTotal').textContent = String(st.totalGroupPokes || 0);
    document.getElementById('kAllow').textContent = '放行 ' + (st.allowed || 0) + ' 次';
    document.getElementById('kSkip').textContent = String(st.skipped || 0);
    document.getElementById('kRate').textContent = '拦截率 ' + rate + '% · 请求回戳 ' + (st.pokeBacked || 0) + ' · 略过 ' + (st.skippedProbability || 0);
    document.getElementById('kCd').textContent = String((st.triggeredUserCooldown || 0) + (st.triggeredGroupCooldown || 0));
    document.getElementById('kCdSub').textContent = '个人 ' + (st.triggeredUserCooldown || 0) + ' · 全群 ' + (st.triggeredGroupCooldown || 0) + ' · 吐槽 ' + ((st.announcedUserCooldown || 0) + (st.announcedGroupCooldown || 0));
    document.getElementById('kEx').textContent = String((st.exemptedOwner || 0) + (st.exemptedName || 0) + (st.allowedWithUnread || 0));
    document.getElementById('kExSub').textContent = '主人 ' + (st.exemptedOwner || 0) + ' · 名单 ' + (st.exemptedName || 0) + ' · 本人未读 ' + (st.allowedWithUnread || 0);

    const groups = Array.isArray(data.activeGroups) ? data.activeGroups : [];
    const total = data.activeGroupCount ?? groups.length;
    document.getElementById('groupCount').textContent = total > groups.length
      ? '显示前 ' + groups.length + ' / ' + total + ' 群' : '共 ' + total + ' 群';
    const gBox = document.getElementById('groupList');
    if (groups.length === 0) {
      gBox.innerHTML = '<div class="empty">当前没有活跃群戳记录</div>';
    } else {
      gBox.innerHTML = groups.map((g) => {
        const w = Math.max(4, Math.round(g.groupProb * 100));
        const fill = g.groupCooldownRemainSec > 0 ? 'var(--danger)' : (g.groupProb <= cfg.cooldownThreshold * 1.5 ? 'var(--c2)' : 'var(--c3)');
        const cdStr = g.groupCooldownRemainSec > 0 ? (' · 冷却剩 ' + g.groupCooldownRemainSec + 's') : '';
        const uStr = g.coolingUsers > 0 ? (' · ' + g.coolingUsers + '人冷却') : '';
        return '<div class="g-row">' +
          '<span class="g-key">' + esc(g.sessionKey) + '</span>' +
          '<div class="bar-wrap"><div class="bar-fill" style="width:' + w + '%;background:' + fill + '"></div></div>' +
          '<span class="g-meta">' + g.windowPokes + '戳 · ' + pct(g.groupProb) + cdStr + uStr + '</span>' +
        '</div>';
      }).join('');
    }

    const logs = Array.isArray(data.recentLogs) ? data.recentLogs : [];
    const lBox = document.getElementById('logList');
    if (logs.length === 0) {
      lBox.innerHTML = '<div class="empty">暂无群戳判定记录</div>';
    } else {
      lBox.innerHTML = logs.map((it) => {
        const cls = it.verdict === 'skip' ? 'skip' : (it.verdict === 'announce' ? 'announce' : (it.verdict === 'pokeback' ? 'pokeback' : 'allow'));
        const txt = it.verdict === 'skip' ? '拦截' : (it.verdict === 'announce' ? '吐槽' : (it.verdict === 'pokeback' ? '回戳' : '放行'));
        return '<div class="log-item">' +
          '<span class="mono">' + fmtDateTime(it.ts) + '</span>' +
          '<span class="badge ' + cls + '">' + txt + '</span>' +
          '<strong>' + esc(it.actor || '未知') + '</strong>' +
          '<span>' + esc(it.reason) + '</span>' +
          '<span class="mono log-session">' + esc(it.sessionKey || '未知群') + '</span>' +
        '</div>';
      }).join('');
    }
    postResize();
  }

  async function refresh() {
    if (saving || clearing || changingPreset) return;
    const version = ++refreshVersion;
    const editAtSend = draftVersion;
    try {
      const res = await callExtAction('fetchDashboardData');
      if (version === refreshVersion) renderDashboard(res, editAtSend);
    } catch (e) {
      if (version === refreshVersion) document.getElementById('syncPill').textContent = '同步失败，请重试';
    }
  }

  document.getElementById('btnSave').addEventListener('click', async () => {
    if (saving || !dirty) return;
    const draft = readDraftCurve();
    const editAtSend = draftVersion;
    const version = ++saveVersion;
    refreshVersion++; // 已发出的读请求不能覆盖此次提交。
    saving = true;
    updateDirtyUI('正在保存…');
    try {
      const res = await callExtAction('saveCurveConfig', draft);
      if (version !== saveVersion) return;
      if (!res?.config) throw new Error('宿主没有返回生效参数');
      policy = res.config;
      savedCurve = normalizeCurveParams(policy);
      if (draftVersion === editAtSend) writeControls(savedCurve);
      renderChart();
      renderPresets();
      saving = false;
      updateDirtyUI();
      await refresh();
    } catch (e) {
      if (version !== saveVersion) return;
      saving = false;
      updateDirtyUI('保存失败：' + (e?.message || e), 'error');
    }
  });

  document.getElementById('btnReset').addEventListener('click', () => {
    applyCurveToControls(savedCurve);
    renderPresets();
    updateDirtyUI('已重置为当前生效参数');
  });

  document.getElementById('btnDefaults').addEventListener('click', () => {
    applyCurveToControls(DEFAULT_CURVE_CONFIG);
    renderPresets();
    if (dirty) updateDirtyUI('● 已载入默认参数（日常均衡），点击「保存参数」生效', 'dirty');
  });

  document.getElementById('btnRefresh').addEventListener('click', refresh);
  function showClearConfirm(open) {
    document.getElementById('clearConfirm').hidden = !open;
    document.getElementById('btnClear').setAttribute('aria-expanded', String(open));
    if (open) document.getElementById('btnCancelClear').focus();
  }
  document.getElementById('btnClear').addEventListener('click', () => showClearConfirm(true));
  document.getElementById('btnCancelClear').addEventListener('click', () => showClearConfirm(false));
  document.getElementById('btnConfirmClear').addEventListener('click', async () => {
    if (clearing) return;
    clearing = true;
    refreshVersion++;
    showClearConfirm(false);
    const button = document.getElementById('btnClear');
    button.disabled = true;
    try {
      await callExtAction('resetStats');
    } catch (error) {
      const warning = document.getElementById('panelError');
      warning.textContent = '重置未完成：' + error.message;
      warning.hidden = false;
      return;
    } finally {
      clearing = false;
      button.disabled = false;
    }
    await refresh();
  });

  applyCurveToControls(savedCurve);
  renderPresets();
  refresh();
  setInterval(refresh, 10000);
</script>
</body>
</html>`;
}

export default {
  id: 'poke-guard',
  name: '群聊防狂戳节流',
  capsuleLabel: '防狂戳',
  version: '1.5.1',
  description: '群聊戳一戳节流。按个人与全群近期次数计算唤醒概率，达到阈值时优先执行冷却。可选首戳 0-Token 请求回戳、有效未读放行和昵称豁免，内置曲线模拟与预设管理面板。',
  author: 'evencyan',
  license: 'MIT',
  module: 'behavior',
  tags: ['戳一戳', '拍一拍', '防刷屏', '节流', '省Token', '面板'],
  commands: [],
  settings: [
    {
      key: 'userCooldownSec',
      label: '个人冷却时长（秒）',
      type: 'number',
      min: 0, max: 3600, step: 1,
      default: 180,
      description: '综合概率小于或等于阈值时触发，默认 180 秒。设为 0 立即解除个人冷却。到期后仍按滑窗内的次数计算。',
    },
    {
      key: 'groupCooldownSec',
      label: '全群冷却时长（秒）',
      type: 'number',
      min: 0, max: 3600, step: 1,
      default: 300,
      description: '群氛围概率小于或等于阈值时优先触发，默认 300 秒。设为 0 立即解除全群冷却。到期后仍按滑窗内的次数计算。',
    },
    {
      key: 'announceGroupCooldown',
      label: '全群冷却前吐槽一句',
      type: 'boolean',
      default: false,
      description: '开启后，触发全群冷却的那一下会放行并提示模型按人设简短吐槽“别再戳了”，说完立即进入全群冷却。',
    },
    {
      key: 'announceUserCooldown',
      label: '个人冷却前吐槽一句',
      type: 'boolean',
      default: false,
      description: '开启后，触发个人冷却时提示模型按人设简短吐槽对方（内置护栏：同一群每 10 分钟最多触发 1 次个人吐槽，防多人轮流刷吐槽）。',
    },
    {
      key: 'allowWithUnreadMessages',
      label: '本人有有效未读消息时放行',
      type: 'boolean',
      default: true,
      description: '开启时本人有效未读直通且不计个人次数，仍计群次数并判定冷却。关闭后恢复个人计数与概率判定。已有硬冷却优先。',
    },
    {
      key: 'firstPokeBackEnabled',
      label: '首戳无本人消息时 0-Token 请求回戳',
      type: 'boolean',
      default: false,
      description: '本人无有效未读、窗口内首次纯戳且未触发冷却时，可向宿主请求回戳。仍计个人与群次数，实际执行受宿主权限和限频约束。',
    },
    {
      key: 'firstPokeBackCooldownMin',
      label: '个人首戳请求回戳间隔（分钟）',
      type: 'number',
      min: 1, max: 1440, step: 1,
      default: 30,
      description: '同一成员两次请求回戳之间的最短间隔，默认 30 分钟。宿主未提供动作回执，按请求时间计。',
    },
    {
      key: 'firstPokeBackMaxGroupPokes',
      label: '首戳请求回戳的群次数上限（g ≤ N）',
      type: 'number',
      min: 0, max: 20, step: 1,
      default: 2,
      description: '本次判定前，窗口内全群累计次数 g 不超过该值时才可请求回戳，默认 2。',
    },
    {
      key: 'exemptNames',
      label: '额外豁免群昵称（可选，逗号或换行分隔）',
      type: 'textarea',
      default: '',
      placeholder: '仅填写额外放行的群昵称',
      description: '私聊与已识别的主人自动放行。此处按昵称匹配，所有群里的同名成员都会被豁免。',
    },
  ],
  onConfigChange({ config } = {}) {
    if (!clearDisabledCooldowns(normalizeConfig(config))) throw new Error(persistenceError);
  },
  setupGuide: async () => ({
    title: '群聊防狂戳监控与曲线调参',
    summary: '在上方可视化曲线面板中直接调节并保存衰减概率参数；下方仅保留冷却时长、吐槽开关与豁免名单设置。',
    panelAction: 'renderPanel',
    panelTitle: '🛡️ 防狂戳监控与衰减曲线',
    panelHeight: 560,
  }),
  actions: {
    renderPanel: {
      label: '渲染监控面板',
      hidden: true,
      run: async () => ({ html: buildPanelHtml() }),
    },
    fetchDashboardData: {
      label: '拉取面板数据',
      hidden: true,
      run: async ({ config } = {}) => buildDashboardSnapshot(config),
    },
    saveCurveConfig: {
      label: '保存衰减曲线参数',
      hidden: true,
      run: async ({ payload, config } = {}) => {
        const saved = writeCurveConfigToDisk(payload || {});
        return {
          ok: true,
          config: { ...normalizeConfig(config), ...saved },
          message: '衰减曲线参数已保存并立即生效',
        };
      },
    },
    saveCustomPreset: {
      label: '保存自定义预设',
      hidden: true,
      run: async ({ payload } = {}) => {
        const customPresets = saveCustomPreset(payload || {});
        return { ok: true, customPresets };
      },
    },
    deleteCustomPreset: {
      label: '删除自定义预设',
      hidden: true,
      run: async ({ payload } = {}) => {
        const customPresets = deleteCustomPreset(payload?.id);
        return { ok: true, customPresets };
      },
    },
    viewStats: {
      label: '查看节流统计',
      description: '查看群聊戳一戳双因子节流统计、各群实时氛围与最近判定记录',
      run: async ({ config } = {}) => {
        const snap = buildDashboardSnapshot(config);
        const st = snap.stats;
        const rate = st.totalGroupPokes > 0
          ? (Math.round((st.skipped / st.totalGroupPokes) * 100) + '%')
          : '0%';
        const lines = [
          '📊 群聊防狂戳统计：共判定 ' + st.totalGroupPokes + ' 次群戳唤醒 | 已拦截 ' + st.skipped + ' 次（拦截率 ' + rate + '）| 放行 ' + st.allowed + ' 次',
          '• 拦截明细：个人冷却 ' + st.skippedUserCooldown + ' 次 / 全群冷却 ' + st.skippedGroupCooldown + ' 次 / 概率略过 ' + st.skippedProbability + ' 次 / 请求回戳 ' + (st.pokeBacked || 0) + ' 次',
          '• 冷却触发：个人冷却 ' + st.triggeredUserCooldown + ' 次（吐槽 ' + st.announcedUserCooldown + ' 次） / 全群冷却 ' + st.triggeredGroupCooldown + ' 次（吐槽 ' + st.announcedGroupCooldown + ' 次）',
          '• 豁免直通：主人自动豁免 ' + st.exemptedOwner + ' 次 / 名单豁免 ' + st.exemptedName + ' 次 / 本人未读 ' + st.allowedWithUnread + ' 次',
        ];
        if (snap.persistenceError) lines.push(snap.persistenceError);
        if (snap.presetError) lines.push(snap.presetError);
        if (snap.activeGroups.length > 0) {
          lines.push('', '🔥 当前活跃群氛围：');
          for (const g of snap.activeGroups.slice(0, 8)) {
            const cdText = g.groupCooldownRemainSec > 0 ? (' | 全群冷却剩 ' + g.groupCooldownRemainSec + 's') : '';
            lines.push('  - ' + g.sessionKey + '：窗口内 ' + g.windowPokes + ' 戳 · 当前群氛围概率 ' + formatPct(g.groupProb) + cdText);
          }
        }
        if (snap.recentLogs.length > 0) {
          lines.push('', '🕒 最近记录（最多 12 条）：');
          for (const item of snap.recentLogs.slice(0, 12)) {
            const badge = item.verdict === 'skip' ? '🚫 拦截' : (item.verdict === 'announce' ? '💬 吐槽' : (item.verdict === 'pokeback' ? '👉 请求回戳' : '✅ 放行'));
            lines.push('[' + formatTime(item.ts) + '] ' + badge + ' | ' + item.sessionKey + ' | ' + (item.actor || '未知') + ' | ' + item.reason);
          }
        }
        return { message: lines.join('\n') };
      },
    },
    resetStats: {
      label: '重置所有群的冷却与统计',
      description: '清空所有群的滑动窗口、冷却、请求回戳与吐槽间隔、日志及统计，保留参数和预设。',
      hidden: true, // 只通过内嵌面板的二次确认入口执行。
      run: async () => {
        if (!resetInternalState({ persist: true })) throw new Error(persistenceError);
        return { message: '已清空所有群聊戳一戳滑动窗口、冷却状态与统计' };
      },
    },
  },
  hooks: {
    onBeforeWake: async (ctx) => evaluatePokeWakeAsync(ctx),
  },
};
