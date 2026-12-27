import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAMPIONS, FALLBACK_ITEM_NAMES } from './champion-aliases.mjs';
import { AUGMENTS } from './augment-aliases.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE_URL = 'https://haidoubang.com';
const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const PARTIAL_CACHE_TTL_MS = 3 * 60 * 1000;
const SINGLE_FETCH_TIMEOUT_MS = 4500;

const SANDBOX_HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const CACHE_DIR = path.join(SANDBOX_HOME, 'haidou-hex-cache');
const RESOLVED_CACHE_DIR = path.resolve(CACHE_DIR);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]{1,80}$/;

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

function readExternalJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function isExtensionDisabled(extId = 'haidou-hex') {
  const extState = readExternalJsonSafe(path.join(DATA_STATE_DIR, 'extensions-state.json'));
  const disabled = Array.isArray(extState?.disabled) ? extState.disabled : [];
  return disabled.includes(extId);
}

export function parseValidWinRate(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return null;
  return n;
}

export function isSafeSegment(value, { allowEmpty = false } = {}) {
  const s = String(value ?? '').trim();
  if (!s) return allowEmpty;
  if (s === '.' || s === '..' || s.includes('..')) return false;
  return SAFE_SEGMENT_RE.test(s);
}

function assertSafeSegment(value, fieldName, { allowEmpty = false } = {}) {
  const s = String(value ?? '').trim();
  if (!isSafeSegment(s, { allowEmpty })) {
    throw new Error(`非法快照元数据字段: ${fieldName}`);
  }
  return s;
}

export function isInsideCacheDir(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  const rel = path.relative(RESOLVED_CACHE_DIR, resolved);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveCacheFilePath(fileName) {
  const name = String(fileName || '').trim();
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('非法缓存文件名');
  }
  const target = path.resolve(RESOLVED_CACHE_DIR, name);
  if (!isInsideCacheDir(target)) {
    throw new Error('缓存路径越界');
  }
  return target;
}

const STRICT_ALIAS_MAP = new Map();
const LOOSE_ALIAS_MAP = new Map();
const LOOSE_ALIAS_CANDIDATES = new Map();
const HERO_BY_ID = new Map();

for (const h of CHAMPIONS) {
  HERO_BY_ID.set(String(h.id), h);
  for (const a of h.strict) {
    if (!STRICT_ALIAS_MAP.has(a)) STRICT_ALIAS_MAP.set(a, h);
  }
  for (const a of h.loose) {
    if (!LOOSE_ALIAS_MAP.has(a)) LOOSE_ALIAS_MAP.set(a, h);
    let bucket = LOOSE_ALIAS_CANDIDATES.get(a);
    if (!bucket) {
      bucket = [];
      LOOSE_ALIAS_CANDIDATES.set(a, bucket);
    }
    if (!bucket.includes(h)) bucket.push(h);
  }
}

const STRICT_AUG_MAP = new Map();
const LOOSE_AUG_MAP = new Map();
const AUG_BY_ID = new Map();
const AUG_WINRATE_BY_SNAPSHOT = new Map();
const AUG_LIST = [];

function cleanAugSymbol(s) {
  return String(s || '').replace(/[\s！!，,。.\-—:：？?、()（）]/g, '').toLowerCase();
}

export function getSnapshotAugmentEntry(snapshotId, augId) {
  const sid = String(snapshotId || '').trim();
  const aid = String(augId || '').trim();
  if (!sid || !aid) return null;
  const snapMap = AUG_WINRATE_BY_SNAPSHOT.get(sid);
  return snapMap ? (snapMap.get(aid) || null) : null;
}

export function getSnapshotAugmentWinRate(snapshotId, augId) {
  const rec = getSnapshotAugmentEntry(snapshotId, augId);
  return parseValidWinRate(rec?.winRate);
}

export function registerAugmentEntry(entry, { snapshotId = '' } = {}) {
  if (!entry || !entry.id || !entry.name) return;
  const id = String(entry.id);
  const nextName = String(entry.name);
  const parsedWinRate = parseValidWinRate(entry.winRate);
  const sid = String(snapshotId || '').trim();

  if (sid) {
    let snapMap = AUG_WINRATE_BY_SNAPSHOT.get(sid);
    if (!snapMap) {
      snapMap = new Map();
      AUG_WINRATE_BY_SNAPSHOT.set(sid, snapMap);
    }
    snapMap.set(id, {
      winRate: parsedWinRate,
      games: Number(entry.games || 0),
      rarity: String(entry.rarity || ''),
      column: String(entry.column || ''),
      name: nextName,
    });
  }

  const existing = AUG_BY_ID.get(id);
  if (existing) {
    const lowerNm = nextName.toLowerCase();
    const cleanNm = cleanAugSymbol(nextName);
    for (const alias of [lowerNm, cleanNm.length >= 2 ? cleanNm : '']) {
      if (!alias) continue;
      if (!existing.strict.includes(alias)) existing.strict.push(alias);
      if (!STRICT_AUG_MAP.has(alias) && !STRICT_ALIAS_MAP.has(alias)) {
        STRICT_AUG_MAP.set(alias, existing);
      }
    }
    if (!sid) {
      existing.name = nextName || existing.name;
      if (entry.rarity) existing.rarity = String(entry.rarity);
      if (entry.column) existing.column = String(entry.column);
      if (parsedWinRate !== null) existing.winRate = parsedWinRate;
    }
    return;
  }
  const rec = {
    id,
    name: nextName,
    rarity: String(entry.rarity || ''),
    column: String(entry.column || ''),
    winRate: sid ? null : parsedWinRate,
    games: Number(entry.games || 0),
    strict: Array.isArray(entry.strict) ? [...entry.strict] : [nextName.toLowerCase()],
    loose: Array.isArray(entry.loose) ? [...entry.loose] : [],
  };
  const cleanNm = cleanAugSymbol(rec.name);
  if (cleanNm.length >= 2 && !rec.strict.includes(cleanNm) && !STRICT_ALIAS_MAP.has(cleanNm)) {
    rec.strict.push(cleanNm);
  }
  AUG_BY_ID.set(id, rec);
  AUG_LIST.push(rec);
  for (const a of rec.strict) {
    if (!STRICT_AUG_MAP.has(a) && !STRICT_ALIAS_MAP.has(a)) STRICT_AUG_MAP.set(a, rec);
  }
  for (const a of rec.loose) {
    if (!LOOSE_AUG_MAP.has(a)) LOOSE_AUG_MAP.set(a, rec);
  }
}

for (const a of AUGMENTS) {
  registerAugmentEntry(a);
}

let memorySnapshot = null;
const memoryItemsByPatch = new Map();
const memoryHeroCache = new Map();
const memoryHeroSummaryCache = new Map();
const memoryAugCache = new Map();
const memoryHeroAugCache = new Map();
const inFlightHeroJobs = new Map();
const inFlightHeroSummaryJobs = new Map();
const inFlightAugJobs = new Map();
const inFlightHeroAugJobs = new Map();
const loadedBoardSnapshots = new Set();
let warmupStarted = false;
let warmupTimer = null;
let cacheGeneration = 0;
let snapshotRequestSeq = 0;
let snapshotCommitSeq = 0;
let inFlightSnapshotRefresh = null;
let inFlightForceSnapshot = null;
let inFlightColdSnapshot = null;

function isCacheEntryFresh(entry, partialTtlMs = PARTIAL_CACHE_TTL_MS) {
  if (!entry || typeof entry !== 'object') return false;
  if (!entry.partial) return true;
  const cachedAt = Number(entry.cachedAt || 0);
  return cachedAt > 0 && (Date.now() - cachedAt) < partialTtlMs;
}

function hasCompleteCachedEntry(memCache, memKey, diskFile, isValidComplete) {
  const mem = memCache.get(memKey);
  if (mem && !mem.partial && isValidComplete(mem)) return true;
  const disk = readJsonSafe(diskFile);
  return Boolean(disk && !disk.partial && isValidComplete(disk));
}

function ensureCacheDir() {
  try {
    fs.mkdirSync(RESOLVED_CACHE_DIR, { recursive: true });
  } catch {}
}

function readJsonSafe(filePath) {
  try {
    if (!isInsideCacheDir(filePath)) return null;
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    if (!isInsideCacheDir(filePath)) return false;
    ensureCacheDir();
    fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function clearAllCaches() {
  cacheGeneration += 1;
  snapshotRequestSeq += 1;
  snapshotCommitSeq = snapshotRequestSeq;
  if (warmupTimer) {
    clearTimeout(warmupTimer);
    warmupTimer = null;
  }
  memorySnapshot = null;
  memoryItemsByPatch.clear();
  memoryHeroCache.clear();
  memoryHeroSummaryCache.clear();
  memoryAugCache.clear();
  memoryHeroAugCache.clear();
  AUG_WINRATE_BY_SNAPSHOT.clear();
  loadedBoardSnapshots.clear();
  inFlightHeroJobs.clear();
  inFlightHeroSummaryJobs.clear();
  inFlightAugJobs.clear();
  inFlightHeroAugJobs.clear();
  inFlightSnapshotRefresh = null;
  inFlightForceSnapshot = null;
  inFlightColdSnapshot = null;
  warmupStarted = false;
  try {
    if (fs.existsSync(RESOLVED_CACHE_DIR)) {
      for (const name of fs.readdirSync(RESOLVED_CACHE_DIR)) {
        if (name.endsWith('.json') || (name.startsWith('warmup-') && name.endsWith('.done'))) {
          try {
            const target = resolveCacheFilePath(name);
            fs.unlinkSync(target);
          } catch {}
        }
      }
    }
  } catch {}
}

function cleanHeroQuery(rawText, { allowWrapper = false } = {}) {
  let s = String(rawText || '').trim();
  s = s.replace(/^[\s,，。!?！？:：~～、()（）\[\]【】]+|[\s,，。!?！？:：~～、()（）\[\]【】]+$/g, '');
  if (!s) return '';
  if (allowWrapper) {
    const stripped = s
      .replace(/^(?:帮忙?查一下|查一下|帮我?查|查下|看看|问下|推荐一下|推荐|求)\s*/i, '')
      .replace(/\s*(?:的)?(?:海克斯大乱斗|海克斯|大乱斗|出装|符文|怎么玩|怎么出|怎么选|推荐)$/i, '')
      .trim();
    if (stripped) s = stripped;
  }
  return s.toLowerCase();
}

export function resolveChampion(rawText, { strict = true } = {}) {
  const qExact = cleanHeroQuery(rawText, { allowWrapper: false });
  if (!qExact) return null;
  if (STRICT_ALIAS_MAP.has(qExact)) return STRICT_ALIAS_MAP.get(qExact);

  const qWrapped = cleanHeroQuery(rawText, { allowWrapper: true });
  if (qWrapped && STRICT_ALIAS_MAP.has(qWrapped)) return STRICT_ALIAS_MAP.get(qWrapped);

  if (strict) return null;

  if (HERO_BY_ID.has(qExact)) return HERO_BY_ID.get(qExact);
  if (LOOSE_ALIAS_MAP.has(qExact)) return LOOSE_ALIAS_MAP.get(qExact);
  if (qWrapped && LOOSE_ALIAS_MAP.has(qWrapped)) return LOOSE_ALIAS_MAP.get(qWrapped);

  if (qWrapped.length >= 2) {
    const prefixHits = CHAMPIONS.filter(
      (h) => h.name.toLowerCase().includes(qWrapped) || h.title.toLowerCase().includes(qWrapped),
    );
    if (prefixHits.length === 1) return prefixHits[0];
  }
  return null;
}

const COMBO_HERO_STOP_CHARS = new Set([
  '这', '那', '有', '没', '拿', '选', '带', '配', '看', '给', '我', '你', '他', '她', '它',
  '的', '了', '吗', '啊', '呀', '呢', '吧', '是', '在', '和', '与', '或', '把', '被', '让',
  '好', '强', '弱', '用', '玩', '出', '买', '问', '查', '求',
]);

function resolveChampionUniqueInCombo(rawText) {
  const q = cleanHeroQuery(rawText, { allowWrapper: true });
  if (!q || COMBO_HERO_STOP_CHARS.has(q)) return null;
  if (HERO_BY_ID.has(q)) return HERO_BY_ID.get(q);
  const looseHits = LOOSE_ALIAS_CANDIDATES.get(q);
  if (looseHits) return looseHits.length === 1 ? looseHits[0] : null;

  // 仅在唯一命中时放行（优先前缀，其次包含），避免歧义乱猜
  const prefixHits = CHAMPIONS.filter(
    (h) => h.name.toLowerCase().startsWith(q)
      || h.title.toLowerCase().startsWith(q)
      || (Array.isArray(h.strict) && h.strict.some((a) => a.toLowerCase().startsWith(q))),
  );
  if (prefixHits.length === 1) return prefixHits[0];

  const subHits = CHAMPIONS.filter(
    (h) => h.name.toLowerCase().includes(q)
      || h.title.toLowerCase().includes(q)
      || (Array.isArray(h.strict) && h.strict.some((a) => a.toLowerCase().includes(q))),
  );
  if (subHits.length === 1) return subHits[0];
  return null;
}

function cleanAugQuery(rawText, { allowWrapper = false } = {}) {
  let s = String(rawText || '').trim();
  s = s.replace(/^[\s,，。!?！？:：~～、()（）\[\]【】]+|[\s,，。!?！？:：~～、()（）\[\]【】]+$/g, '');
  if (!s) return '';
  if (allowWrapper) {
    const stripped = s
      .replace(/^(?:帮忙?查一下|查一下|帮我?查|查下|看看|问下|推荐一下|推荐|求)\s*/i, '')
      .replace(/\s*(?:适合什么英雄|适合谁用|适合谁|最强英雄|谁用好|胜率排名|排行|排名|英雄|推荐|怎么样|咋样)$/i, '')
      .trim();
    if (stripped) s = stripped;
  }
  return s.toLowerCase();
}

export function resolveAugment(rawText, { strict = true } = {}) {
  const qExact = cleanAugQuery(rawText, { allowWrapper: false });
  if (!qExact) return null;
  if (STRICT_AUG_MAP.has(qExact)) return STRICT_AUG_MAP.get(qExact);

  const qExactClean = cleanAugSymbol(qExact);
  if (qExactClean && STRICT_AUG_MAP.has(qExactClean)) return STRICT_AUG_MAP.get(qExactClean);

  const qWrapped = cleanAugQuery(rawText, { allowWrapper: true });
  if (qWrapped && STRICT_AUG_MAP.has(qWrapped)) return STRICT_AUG_MAP.get(qWrapped);

  const qWrappedClean = cleanAugSymbol(qWrapped);
  if (qWrappedClean && STRICT_AUG_MAP.has(qWrappedClean)) return STRICT_AUG_MAP.get(qWrappedClean);

  if (strict) return null;

  if (AUG_BY_ID.has(qExact)) return AUG_BY_ID.get(qExact);
  if (LOOSE_AUG_MAP.has(qExact)) return LOOSE_AUG_MAP.get(qExact);
  if (qWrapped && LOOSE_AUG_MAP.has(qWrapped)) return LOOSE_AUG_MAP.get(qWrapped);

  const needle = qWrappedClean || qWrapped;
  if (needle.length >= 2) {
    const hits = AUG_LIST.filter((a) => a.name.toLowerCase().includes(needle) || cleanAugSymbol(a.name).includes(needle));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

async function ensureAugmentBoardForSnapshot(meta, { forceRefresh = false } = {}) {
  const snapshotId = assertSafeSegment(meta?.snapshotId, 'snapshotId');
  const patch = assertSafeSegment(meta?.patch, 'patch');
  const gen = cacheGeneration;
  const key = `${snapshotId}:${patch}`;
  if (!forceRefresh && loadedBoardSnapshots.has(key)) return { loaded: true };

  const diskFile = resolveCacheFilePath(`augment-board-${snapshotId}.json`);
  if (!forceRefresh) {
    const disk = readJsonSafe(diskFile);
    if (Array.isArray(disk) && disk.length > 50) {
      if (gen !== cacheGeneration) return { loaded: false };
      for (const e of disk) registerAugmentEntry(e, { snapshotId });
      loadedBoardSnapshots.add(key);
      return { loaded: true };
    }
  }

  const board = await fetchJson(`${BASE_URL}/snapshots/${snapshotId}/${patch}/augment-board.json`, 4000);
  const slim = (Array.isArray(board?.entries) ? board.entries : []).map((e) => ({
    id: String(e.id),
    name: String(e.name || ''),
    rarity: String(e.rarity || ''),
    column: String(e.column || ''),
    winRate: parseValidWinRate(e.winRate),
    games: Number(e.games || 0),
  }));
  if (slim.length > 50) {
    if (gen !== cacheGeneration) return { loaded: false };
    for (const e of slim) registerAugmentEntry(e, { snapshotId });
    loadedBoardSnapshots.add(key);
    writeJsonSafe(diskFile, slim);
    return { loaded: true };
  }
  return { loaded: false };
}

export function resolveHeroAugmentCombo(rawText, { strict = true } = {}) {
  let s = String(rawText || '').trim();
  s = s.replace(/^[\s,，。!?！？:：~～、()（）\[\]【】]+|[\s,，。!?！？:：~～、()（）\[\]【】]+$/g, '');
  if (!s) return null;

  s = s
    .replace(/^(?:帮忙?查一下|查一下|帮我?查|查下|看看|问下|推荐一下|推荐|求)\s*/i, '')
    .replace(/\s*(?:怎么出装|怎么出|出什么装|出什么|出装|配什么|胜率|强不强|好不好|怎么样|咋样|行不行|能拿吗)$/i, '')
    .trim();
  if (!s) return null;

  const tryPair = (left, right) => {
    const a = String(left || '').trim();
    const b = String(right || '').trim();
    if (!a || !b) return null;

    const augSecond = resolveAugment(b, { strict });
    if (augSecond) {
      const heroFirst = resolveChampion(a, { strict }) || resolveChampionUniqueInCombo(a);
      if (heroFirst) return { hero: heroFirst, augment: augSecond };
    }

    const augFirst = resolveAugment(a, { strict });
    if (augFirst) {
      const heroSecond = resolveChampion(b, { strict }) || resolveChampionUniqueInCombo(b);
      if (heroSecond) return { hero: heroSecond, augment: augFirst };
    }
    return null;
  };

  // 1. 优先尝试显式分隔符（+ / × / 配 / 带 / 搭配）
  for (const sepRe of [/\s*[+×＋]\s*/, /\s*(?:搭配|配|带)\s*/]) {
    const idx = s.search(sepRe);
    if (idx > 0) {
      const m = s.match(sepRe);
      if (m) {
        const left = s.slice(0, idx);
        const right = s.slice(idx + m[0].length);
        const hit = tryPair(left, right);
        if (hit) return hit;
      }
    }
  }

  // 2. 枚举空白位置切分（兼容“鼓声暴起 低音轰鸣”等含空格的海克斯名）
  const spaceMatches = [...s.matchAll(/\s+/g)];
  for (const m of spaceMatches) {
    const left = s.slice(0, m.index);
    const right = s.slice(m.index + m[0].length);
    const hit = tryPair(left, right);
    if (hit) return hit;
  }

  return null;
}

function splitMultiTokens(rawText, { strict = true, preserveAugments = false } = {}) {
  let s = String(rawText || '').trim();
  s = s.replace(/^[\s,，。!?！？:：~～、()（）\[\]【】]+|[\s,，。!?！？:：~～、()（）\[\]【】]+$/g, '');
  if (!s) return [];
  s = s
    .replace(/^(?:帮忙?查一下|查一下|帮我?查|查下|看看|问下|对比一下|对比|比较|推荐|求)\s*/i, '')
    .replace(/\s*(?:哪个好|选哪个|选谁|胜率|对比|排名|推荐|怎么样|咋样)$/i, '')
    .trim();
  if (!s) return [];

  const segments = s.split(/(?:\s*[,，、/|｜+＋×]\s*|\s+(?:和|与|跟)\s+)/).map((x) => x.trim()).filter(Boolean);
  const tokens = [];
  for (const seg of segments) {
    if (preserveAugments && resolveAugment(seg, { strict })) {
      tokens.push(seg);
      continue;
    }
    if (!preserveAugments && resolveChampion(seg, { strict })) {
      tokens.push(seg);
      continue;
    }
    const words = seg.split(/\s+/).filter(Boolean);
    if (!preserveAugments || words.length <= 1) {
      tokens.push(...words);
      continue;
    }
    let i = 0;
    while (i < words.length) {
      let matchedSpan = '';
      let matchedEnd = i + 1;
      const maxEnd = Math.min(words.length, i + 6);
      for (let j = maxEnd; j >= i + 2; j -= 1) {
        const span = words.slice(i, j).join(' ');
        if (resolveAugment(span, { strict })) {
          matchedSpan = span;
          matchedEnd = j;
          break;
        }
      }
      if (matchedSpan) {
        tokens.push(matchedSpan);
        i = matchedEnd;
      } else {
        tokens.push(words[i]);
        i += 1;
      }
    }
  }
  return tokens;
}

/**
 * 解析多个英雄列表（2~6个），要求所有词元均严格命中英雄，避免普通聊天误触发。
 */
export function resolveChampionList(rawText, { strict = true } = {}) {
  const tokens = splitMultiTokens(rawText, { strict, preserveAugments: false });
  if (tokens.length < 2 || tokens.length > 6) return null;
  const result = [];
  const seen = new Set();
  for (const tok of tokens) {
    const h = resolveChampion(tok, { strict });
    if (!h) return null;
    if (!seen.has(h.id)) {
      seen.add(h.id);
      result.push(h);
    }
  }
  return result.length >= 2 ? result : null;
}

/**
 * 解析多个海克斯列表（2~8个），要求所有词元均严格命中海克斯，避免普通聊天误触发。
 */
export function resolveAugmentList(rawText, { strict = true } = {}) {
  const tokens = splitMultiTokens(rawText, { strict, preserveAugments: true });
  if (tokens.length < 2 || tokens.length > 8) return null;
  const result = [];
  const seen = new Set();
  for (const tok of tokens) {
    const a = resolveAugment(tok, { strict });
    if (!a) return null;
    if (!seen.has(a.id)) {
      seen.add(a.id);
      result.push(a);
    }
  }
  return result.length >= 2 ? result : null;
}

async function fetchJson(url, timeoutMs = SINGLE_FETCH_TIMEOUT_MS) {
  const resp = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} for ${url}`);
  }
  return resp.json();
}

async function fetchAndStoreSnapshotMeta(gen, diskFile, seq) {
  const cur = await fetchJson(`${BASE_URL}/snapshots/current.json?schema=2`);
  const patch = assertSafeSegment(cur?.defaultPatch, 'defaultPatch');
  const patchObj = (cur?.patches || []).find((p) => p.patch === patch) || {};
  const snapshotId = assertSafeSegment(patchObj.generation || cur?.generation, 'snapshotId');
  const derivedObj = cur?.derived?.[patch] || {};
  const derivedId = assertSafeSegment(derivedObj.id || '', 'derivedId', { allowEmpty: true });
  const derivedGen = assertSafeSegment(derivedObj.generation || snapshotId, 'derivedGen');
  const top20Gen = assertSafeSegment(derivedObj.samples?.top20 || snapshotId, 'top20Gen');

  const meta = {
    fetchedAt: Date.now(),
    patch,
    snapshotId,
    derivedId,
    derivedGen,
    top20Gen,
  };
  if (gen === cacheGeneration && seq === snapshotRequestSeq) {
    memorySnapshot = meta;
    snapshotCommitSeq = seq;
    writeJsonSafe(diskFile, meta);
    return meta;
  }
  // 仅当有更新序号的请求已经成功提交时才复用 memorySnapshot；若后者尚在进行或失败，返回本次成功取得的 meta
  if (gen === cacheGeneration && snapshotCommitSeq > seq && memorySnapshot) {
    return memorySnapshot;
  }
  return meta;
}

function triggerBackgroundSnapshotRefresh(prevSnapshotId, gen, diskFile) {
  if (inFlightSnapshotRefresh || inFlightForceSnapshot || isExtensionDisabled('haidou-hex')) return;
  const seq = ++snapshotRequestSeq;
  const job = (async () => {
    try {
      const nextMeta = await fetchAndStoreSnapshotMeta(gen, diskFile, seq);
      if (gen === cacheGeneration && seq === snapshotRequestSeq && nextMeta.snapshotId !== prevSnapshotId) {
        scheduleBackgroundWarmup({ delayMs: 500, force: true });
      }
    } catch {
    } finally {
      if (inFlightSnapshotRefresh === job) {
        inFlightSnapshotRefresh = null;
      }
    }
  })();
  inFlightSnapshotRefresh = job;
}

export async function getSnapshotMeta({ forceRefresh = false } = {}) {
  const now = Date.now();
  const gen = cacheGeneration;
  const diskFile = resolveCacheFilePath('snapshot-current.json');

  if (!forceRefresh && memorySnapshot) {
    if ((now - memorySnapshot.fetchedAt) >= SNAPSHOT_TTL_MS) {
      triggerBackgroundSnapshotRefresh(memorySnapshot.snapshotId, gen, diskFile);
    }
    return memorySnapshot;
  }

  if (!forceRefresh) {
    const disk = readJsonSafe(diskFile);
    const diskValid = disk
      && isSafeSegment(disk.patch)
      && isSafeSegment(disk.snapshotId)
      && isSafeSegment(disk.derivedId, { allowEmpty: true })
      && isSafeSegment(disk.derivedGen, { allowEmpty: true })
      && isSafeSegment(disk.top20Gen, { allowEmpty: true });
    if (diskValid) {
      if (gen === cacheGeneration) memorySnapshot = disk;
      if ((now - Number(disk.fetchedAt || 0)) >= SNAPSHOT_TTL_MS) {
        triggerBackgroundSnapshotRefresh(disk.snapshotId, gen, diskFile);
      }
      return disk;
    }
    if (inFlightColdSnapshot) {
      return inFlightColdSnapshot;
    }
    const coldJob = (async () => {
      const seq = ++snapshotRequestSeq;
      try {
        return await fetchAndStoreSnapshotMeta(gen, diskFile, seq);
      } finally {
        if (inFlightColdSnapshot === coldJob) {
          inFlightColdSnapshot = null;
        }
      }
    })();
    inFlightColdSnapshot = coldJob;
    return coldJob;
  }

  if (inFlightForceSnapshot) {
    return inFlightForceSnapshot;
  }
  const forceJob = (async () => {
    const seq = ++snapshotRequestSeq;
    try {
      return await fetchAndStoreSnapshotMeta(gen, diskFile, seq);
    } finally {
      if (inFlightForceSnapshot === forceJob) {
        inFlightForceSnapshot = null;
      }
    }
  })();
  inFlightForceSnapshot = forceJob;
  return forceJob;
}

async function getDdragonItemMap(patch) {
  const safePatch = assertSafeSegment(patch, 'patch');
  const gen = cacheGeneration;
  if (memoryItemsByPatch.has(safePatch)) return memoryItemsByPatch.get(safePatch);
  const diskFile = resolveCacheFilePath(`dd-items-${safePatch}.json`);
  const disk = readJsonSafe(diskFile);
  if (disk && typeof disk === 'object' && Object.keys(disk).length > 100) {
    if (gen === cacheGeneration) memoryItemsByPatch.set(safePatch, disk);
    return disk;
  }

  let ddVer = `${safePatch}.1`;
  let itemJson = null;
  try {
    itemJson = await fetchJson(`https://ddragon.leagueoflegends.com/cdn/${ddVer}/data/zh_CN/item.json`, 4500);
  } catch {
    try {
      const recent = await fetchJson(`${BASE_URL}/champion-patches/recent.json`, 3500);
      if (recent?.ddragon && isSafeSegment(recent.ddragon) && recent.ddragon !== ddVer) {
        ddVer = String(recent.ddragon).trim();
        itemJson = await fetchJson(`https://ddragon.leagueoflegends.com/cdn/${ddVer}/data/zh_CN/item.json`, 4500);
      }
    } catch {}
  }

  const map = {};
  if (itemJson?.data && typeof itemJson.data === 'object') {
    for (const [id, info] of Object.entries(itemJson.data)) {
      if (info?.name) map[String(id)] = String(info.name);
    }
    if (Object.keys(map).length > 100 && gen === cacheGeneration) {
      memoryItemsByPatch.set(safePatch, map);
      writeJsonSafe(diskFile, map);
    }
  }
  return map;
}

function buildItemNameResolver(heroAll, ddMap) {
  const names = { ...FALLBACK_ITEM_NAMES, ...(ddMap || {}) };
  for (const item of heroAll?.detail?.groups?.items || []) {
    if (item?.id != null && item?.name) names[String(item.id)] = String(item.name);
  }
  for (const boot of heroAll?.detail?.groups?.boots || []) {
    if (boot?.id != null && boot?.name) names[String(boot.id)] = String(boot.name);
  }
  return (id) => names[String(id)] || null;
}

function pickTopAugments(list, limit = 3) {
  const arr = Array.isArray(list) ? list : [];
  const valid = arr.filter((x) => !x?.lowSample && Number.isFinite(x?.winRate));
  const rest = arr.filter((x) => x?.lowSample && Number.isFinite(x?.winRate));
  const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.games || 0) - (a.games || 0));
  valid.sort(sortFn);
  rest.sort(sortFn);
  return [...valid, ...rest].slice(0, limit).map((x) => ({
    id: String(x.id),
    name: String(x.name || ''),
    winRate: Number(x.winRate),
    games: Number(x.games || 0),
    lowSample: Boolean(x?.lowSample),
  }));
}

function hasMissingSampleFlag(list) {
  return Array.isArray(list) && list.some((x) => x && typeof x === 'object' && x.lowSample === undefined);
}

function pickFirstHighSample(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const hit = list.find((x) => x && !x.lowSample && parseValidWinRate(x.winRate) !== null);
  return hit ? { name: String(hit.name || ''), winRate: parseValidWinRate(hit.winRate) } : null;
}

function pickTopPairs(entries, limit = 2) {
  const arr = Array.isArray(entries) ? entries : [];
  const valid = arr.filter((x) => !x?.lowSample && Number.isFinite(x?.winRate) && Array.isArray(x?.runes) && x.runes.length >= 2);
  const rest = arr.filter((x) => x?.lowSample && Number.isFinite(x?.winRate) && Array.isArray(x?.runes) && x.runes.length >= 2);
  const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.games || 0) - (a.games || 0));
  valid.sort(sortFn);
  rest.sort(sortFn);
  return [...valid, ...rest].slice(0, limit).map((x) => ({
    id: String(x.id),
    name: String(x.name || x.runes.map((r) => r.name).join(' + ')),
    runeIds: x.runes.map((r) => String(r.id)),
    winRate: Number(x.winRate),
    games: Number(x.games || 0),
  }));
}

function pickBestBoots(bootsList) {
  const arr = Array.isArray(bootsList) ? bootsList : [];
  const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.games || 0) - (a.games || 0));
  // 排除 -1 (无鞋) 与 1001 (草鞋)，优先推荐正式成品鞋
  const fullBoots = arr.filter(
    (b) => !b?.lowSample && String(b?.id) !== '-1' && String(b?.id) !== '1001' && Number(b?.pickRate || 0) >= 0.02 && Number.isFinite(b?.winRate),
  );
  if (fullBoots.length > 0) {
    fullBoots.sort(sortFn);
    return { id: String(fullBoots[0].id), name: String(fullBoots[0].name || '') };
  }
  const fallback = arr.filter((b) => !b?.lowSample && String(b?.id) !== '1001' && Number.isFinite(b?.winRate));
  fallback.sort(sortFn);
  if (fallback.length > 0) return { id: String(fallback[0].id), name: String(fallback[0].name || '') };
  return null;
}

function pickBestChildItem(children, minShare = 0.05) {
  if (!Array.isArray(children) || children.length === 0) return null;
  const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.share || 0) - (a.share || 0));
  const qualified = children.filter((c) => !c?.lowSample && Number(c?.share || 0) >= minShare && Number.isFinite(c?.winRate));
  if (qualified.length > 0) {
    qualified.sort(sortFn);
    return qualified[0];
  }
  const nonLow = children.filter((c) => !c?.lowSample && Number.isFinite(c?.winRate));
  if (nonLow.length > 0) {
    nonLow.sort(sortFn);
    return nonLow[0];
  }
  const valid = children.filter((c) => Number.isFinite(c?.winRate));
  valid.sort(sortFn);
  return valid[0] || null;
}

function pickTopCoreBuild(buildOrders, resolveItemName) {
  const routes = Array.isArray(buildOrders?.hero?.routes) ? buildOrders.hero.routes : [];
  if (routes.length === 0) return { itemIds: [], itemNames: [] };

  const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.games || 0) - (a.games || 0));
  let pool = routes.filter((r) => !r?.lowSample && (Number(r?.share || 0) >= 0.02 || Number(r?.games || 0) >= 300) && Number.isFinite(r?.winRate));
  if (pool.length === 0) pool = routes.filter((r) => !r?.lowSample && Number.isFinite(r?.winRate));
  if (pool.length === 0) pool = routes.filter((r) => Number.isFinite(r?.winRate));
  pool.sort(sortFn);

  const best = pool[0];
  if (!best || !Array.isArray(best.items)) return { itemIds: [], itemNames: [] };

  const seq = best.items.map((id) => String(id));
  const third = pickBestChildItem(best.thirds, 0.05);
  if (third?.item != null && !seq.includes(String(third.item))) {
    seq.push(String(third.item));
    const fourth = pickBestChildItem(third.fourths, 0.05);
    if (fourth?.item != null && !seq.includes(String(fourth.item))) {
      seq.push(String(fourth.item));
    }
  }

  const resolvedIds = [];
  const resolvedNames = [];
  for (const id of seq) {
    const nm = resolveItemName(id);
    if (nm) {
      resolvedIds.push(id);
      resolvedNames.push(nm);
    }
  }
  return { itemIds: resolvedIds, itemNames: resolvedNames };
}

function safeLogit(p) {
  const clamped = Math.min(1 - 1e-6, Math.max(1e-6, Number(p) || 0.5));
  return Math.log(clamped / (1 - clamped));
}

function getAugEffect(augData, stageKey, gammaKey, itemId) {
  if (!augData) return { beta: 0, gamma: 0 };
  const beta = Number(augData.beta?.[stageKey]?.[itemId] || 0);
  const gamma = Number(augData.gamma?.[gammaKey]?.[itemId] || 0);
  return { beta, gamma };
}

function computeAugmentsBiasBuild({ augIds, buildOrders, lockBuilds, baselineWinRate, defaultCoreIds, resolveItemName }) {
  const ids = (Array.isArray(augIds) ? augIds : []).map((x) => String(x || '')).filter(Boolean);
  if (ids.length === 0) return null;

  const lbList = ids.map((aid) => lockBuilds?.augments?.[aid] || null);
  const targets = buildOrders?.meta?.augmentTargets || {};

  const targetItemIds = new Set();
  for (const aid of ids) {
    const t = targets[aid] || null;
    if (!t) continue;
    for (const id of (t.items || [])) targetItemIds.add(String(id));
    if (t.reward != null) targetItemIds.add(String(t.reward));
  }

  const routes = Array.isArray(buildOrders?.hero?.routes) ? buildOrders.hero.routes : [];
  const candidateMap = new Map();

  const addCandidate = (items, baseWr, share, directPathLift = 0) => {
    const clean = [];
    for (const rawId of items) {
      const id = String(rawId);
      if (!id || clean.includes(id) || !resolveItemName(id)) continue;
      clean.push(id);
    }
    if (clean.length < 2) return;
    const key = clean.slice(0, 3).join(',');
    const prev = candidateMap.get(key);
    const entry = {
      items: clean.slice(0, 3),
      baseWr: Number.isFinite(baseWr) ? baseWr : baselineWinRate,
      share: Number(share || 0),
      directPathLift,
    };
    if (!prev || entry.directPathLift > prev.directPathLift || (entry.directPathLift === prev.directPathLift && entry.share > prev.share)) {
      candidateMap.set(key, entry);
    }
  };

  for (const r of routes) {
    if (!Array.isArray(r?.items) || r.items.length < 2) continue;
    if (r.lowSample && Number(r.games || 0) < 50) continue;
    const i1 = String(r.items[0]);
    const i2 = String(r.items[1]);
    const thirds = Array.isArray(r.thirds) ? r.thirds : [];
    if (thirds.length === 0) {
      addCandidate([i1, i2], r.winRate, r.share || 0.01);
      continue;
    }
    for (const t of thirds) {
      if (!t?.item) continue;
      const tShare = (Number(r.share || 0.01)) * (Number(t.share || 0.1));
      addCandidate([i1, i2, String(t.item)], t.winRate ?? r.winRate, tShare);
    }
  }

  // 从 lock-builds 真实观测路径补充黑科技/海克斯专属强路线
  for (const lb of lbList) {
    if (!lb?.paths) continue;
    for (const [prefix, rows] of Object.entries(lb.paths)) {
      if (prefix.includes(',') || !Array.isArray(rows)) continue;
      const firstId = String(prefix);
      for (const row of rows.slice(0, 5)) {
        if (!Array.isArray(row) || row.length < 5) continue;
        const secondId = String(row[0]);
        const pShare = Number(row[1] || 0);
        const pGames = Number(row[2] || 0);
        const pWr = Number(row[4] || 0);
        if (pGames < 40 || pShare < 0.03) continue;
        const thirdRows = lb.paths[`${firstId},${secondId}`];
        let thirdId = null;
        if (Array.isArray(thirdRows) && thirdRows.length > 0) {
          const bestThird = [...thirdRows]
            .filter((tr) => Array.isArray(tr) && Number(tr[2] || 0) >= 15)
            .sort((a, b) => Number(b[4] || 0) - Number(a[4] || 0))[0];
          if (bestThird) thirdId = String(bestThird[0]);
        }
        const seq = thirdId ? [firstId, secondId, thirdId] : [firstId, secondId];
        const lift = (pWr - baselineWinRate) * Math.min(1, pGames / 250);
        addCandidate(seq, pWr, Math.max(0.01, pShare * 0.2), lift);
      }
    }
  }

  if (candidateMap.size === 0) return null;

  let bestCand = null;
  let bestScore = -Infinity;

  for (const cand of candidateMap.values()) {
    let score = safeLogit(cand.baseWr) + cand.directPathLift * 2.2;
    if (cand.share < 0.005) score -= 0.08;

    cand.items.forEach((itemId, idx) => {
      const stage = idx === 0 ? '1' : (idx === 1 ? '2' : '3');
      for (const lb of lbList) {
        const eff = getAugEffect(lb, stage, stage, itemId);
        score += eff.gamma * 4.0 + eff.beta * 0.35;
      }
      if (targetItemIds.has(itemId)) score += 0.9;
    });

    // 若路径直接观测到前两件且场次充足，给予真实共现置信激励
    const [i1, i2] = cand.items;
    for (const lb of lbList) {
      const row = lb?.paths?.[i1]?.find((r) => String(r[0]) === i2);
      if (row && Number(row[2] || 0) >= 35) {
        score += (Number(row[4] || baselineWinRate) - baselineWinRate) * 1.8;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCand = cand;
    }
  }

  if (!bestCand) return null;
  const defaultTop3 = (defaultCoreIds || []).slice(0, 3);
  const sameAsDefault = bestCand.items.length === defaultTop3.length
    && bestCand.items.every((id, idx) => id === defaultTop3[idx]);

  return {
    isSameAsDefault: sameAsDefault,
    names: bestCand.items.map((id) => resolveItemName(id)).filter(Boolean),
  };
}

export async function fetchHeroRecommendData(heroInput, { forceRefresh = false, snapshotMeta = null } = {}) {
  const hero = typeof heroInput === 'object' ? heroInput : resolveChampion(heroInput, { strict: false });
  if (!hero) throw new Error('未识别的英雄名称');

  const gen = cacheGeneration;
  const meta = snapshotMeta || await getSnapshotMeta({ forceRefresh });
  const safeHeroId = assertSafeSegment(hero.id, 'heroId');
  const memKey = `${meta.snapshotId}:${safeHeroId}`;
  if (!forceRefresh && memoryHeroCache.has(memKey)) {
    const memHit = memoryHeroCache.get(memKey);
    if (isCacheEntryFresh(memHit)) {
      return { data: memHit, cached: true };
    }
  }

  const heroCacheFile = resolveCacheFilePath(`hero-${meta.snapshotId}-${safeHeroId}.json`);
  if (!forceRefresh) {
    const disk = readJsonSafe(heroCacheFile);
    const diskValid = disk
      && disk.heroId === hero.id
      && disk.snapshotId === meta.snapshotId
      && isCacheEntryFresh(disk)
      && (disk.partial || parseValidWinRate(disk.baselineWinRate) !== null);
    if (diskValid) {
      if (gen === cacheGeneration) memoryHeroCache.set(memKey, disk);
      return { data: disk, cached: true };
    }
  }

  if (!forceRefresh && inFlightHeroJobs.has(memKey)) {
    const data = await inFlightHeroJobs.get(memKey);
    return { data, cached: false };
  }

  const job = (async () => {
    const { patch, snapshotId, derivedId, derivedGen, top20Gen } = meta;
    const allUrl = `${BASE_URL}/snapshots/${snapshotId}/${patch}/hero-cohorts/${safeHeroId}/all.json`;
    const pairsUrl = `${BASE_URL}/snapshots/${snapshotId}/${patch}/hero-rune-pairs/${safeHeroId}.json`;
    const boUrlTop20 = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/build-orders/${top20Gen}/${safeHeroId}.json`;
    const boUrlAll = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/build-orders/${snapshotId}/${safeHeroId}.json`;
    const lbUrl = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/lock-builds/${safeHeroId}.json`;

    let pairsOk = true;
    let boOk = true;
    let lbOk = true;
    let ddOk = true;
    const hasDerived = Boolean(derivedId);

    const [heroAll, heroPairs, buildOrders, lockBuilds, ddMap] = await Promise.all([
      fetchJson(allUrl),
      fetchJson(pairsUrl).catch(() => { pairsOk = false; return null; }),
      hasDerived
        ? fetchJson(boUrlTop20).catch(() => fetchJson(boUrlAll).catch(() => { boOk = false; return null; }))
        : Promise.resolve(null),
      hasDerived
        ? fetchJson(lbUrl).catch(() => { lbOk = false; return null; })
        : Promise.resolve(null),
      getDdragonItemMap(patch).catch(() => { ddOk = false; return {}; }),
    ]);
    if (!ddMap || Object.keys(ddMap).length === 0) ddOk = false;

    const resolveItemName = buildItemNameResolver(heroAll, ddMap);
    const groups = heroAll?.detail?.groups || {};
    const baselineWinRate = parseValidWinRate(heroAll?.summary?.winRate);
    const partialFailure = !pairsOk || !boOk || !lbOk || !ddOk || baselineWinRate === null;

    const prismatic = pickTopAugments(groups.kPrismatic, 3);
    const gold = pickTopAugments(groups.kGold, 3);
    const silver = pickTopAugments(groups.kSilver, 3);

    const coreBuild = pickTopCoreBuild(buildOrders, resolveItemName);
    const boots = pickBestBoots(groups.boots);

    const topPairsRaw = pickTopPairs(heroPairs?.entries, 2);
    const topPairs = topPairsRaw.map((p) => {
      const bias = computeAugmentsBiasBuild({
        augIds: p.runeIds,
        buildOrders,
        lockBuilds,
        baselineWinRate: baselineWinRate ?? 0.5,
        defaultCoreIds: coreBuild.itemIds,
        resolveItemName,
      });
      return {
        name: p.name,
        winRate: p.winRate,
        games: p.games,
        biasBuild: bias,
      };
    });

    const result = {
      heroId: hero.id,
      heroName: hero.name,
      heroTitle: hero.title,
      patch,
      snapshotId,
      baselineWinRate,
      prismatic,
      gold,
      silver,
      topPairs,
      coreBuildNames: coreBuild.itemNames,
      bootsName: boots?.name || '',
    };

    if (gen === cacheGeneration) {
      if (partialFailure) {
        const keepExisting = hasCompleteCachedEntry(
          memoryHeroCache,
          memKey,
          heroCacheFile,
          (d) => d.heroId === hero.id && d.snapshotId === meta.snapshotId && parseValidWinRate(d.baselineWinRate) !== null,
        );
        if (keepExisting) return result;
        const toStore = { ...result, partial: true, cachedAt: Date.now() };
        memoryHeroCache.set(memKey, toStore);
        writeJsonSafe(heroCacheFile, toStore);
        return toStore;
      }
      memoryHeroCache.set(memKey, result);
      writeJsonSafe(heroCacheFile, result);
      return result;
    }
    return result;
  })();

  inFlightHeroJobs.set(memKey, job);
  try {
    const data = await job;
    return { data, cached: false };
  } finally {
    if (inFlightHeroJobs.get(memKey) === job) {
      inFlightHeroJobs.delete(memKey);
    }
  }
}

function fmtPct(v) {
  const n = parseValidWinRate(v);
  if (n === null) return '暂无数据';
  return `${(n * 100).toFixed(1)}%`;
}

function fmtAugList(list) {
  if (!Array.isArray(list) || list.length === 0) return '暂无足够样本';
  return list.map((x) => `${x.name} (${fmtPct(x.winRate)})`).join(' ｜ ');
}

export function formatHeroRecommendation(data) {
  const lines = [
    `📊 ${data.heroName} · 海克斯大乱斗 (${data.patch})`,
    '',
    `🌈 棱彩：${fmtAugList(data.prismatic)}`,
    `🥇 黄金：${fmtAugList(data.gold)}`,
    `🥈 白银：${fmtAugList(data.silver)}`,
    '',
    '🔥 双海克斯 Top2',
  ];

  if (!Array.isArray(data.topPairs) || data.topPairs.length === 0) {
    lines.push('暂无足够双海克斯样本');
  } else {
    data.topPairs.forEach((p, idx) => {
      let biasNote = '';
      if (p.biasBuild?.isSameAsDefault) {
        biasNote = ' ｜ 偏向：同常规核心';
      } else if (Array.isArray(p.biasBuild?.names) && p.biasBuild.names.length > 0) {
        biasNote = ` ｜ 偏向：${p.biasBuild.names.join(' → ')}`;
      }
      lines.push(`${idx + 1}. ${p.name}（${fmtPct(p.winRate)}${biasNote}）`);
    });
  }

  const buildStr = Array.isArray(data.coreBuildNames) && data.coreBuildNames.length > 0
    ? data.coreBuildNames.join(' → ')
    : '暂无足够出装样本';
  const bootStr = data.bootsName ? `（鞋：${data.bootsName}）` : '';
  lines.push('', '🛡️ 胜率最高核心出装', `${buildStr}${bootStr}`);

  return lines.join('\n');
}

async function runWithBudget(jobPromise, pendingReply, budgetMs = 2500) {
  const startedAt = Date.now();
  // 防止后台超时继续运行导致 unhandledRejection
  jobPromise.catch(() => {});

  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => resolve({ timedOut: true }), budgetMs);
  });

  const race = await Promise.race([
    jobPromise.then((res) => ({ timedOut: false, ...res })),
    timeoutPromise,
  ]);

  if (race.timedOut) {
    return {
      ok: true,
      pending: true,
      elapsedMs: Date.now() - startedAt,
      reply: pendingReply,
    };
  }

  return {
    ok: true,
    pending: false,
    cached: race.cached,
    elapsedMs: Date.now() - startedAt,
    data: race.data,
    reply: race.formattedReply,
  };
}

export async function fetchAugmentTopHeroesData(augInput, { forceRefresh = false } = {}) {
  const aug = typeof augInput === 'object' ? augInput : resolveAugment(augInput, { strict: false });
  if (!aug) throw new Error('未识别的海克斯名称');

  const gen = cacheGeneration;
  const meta = await getSnapshotMeta({ forceRefresh });
  const safeAugId = assertSafeSegment(aug.id, 'augId');
  const memKey = `${meta.snapshotId}:${safeAugId}`;
  if (!forceRefresh && memoryAugCache.has(memKey)) {
    const memHit = memoryAugCache.get(memKey);
    if (isCacheEntryFresh(memHit)) {
      return { data: memHit, cached: true };
    }
  }

  const diskFile = resolveCacheFilePath(`augment-${meta.snapshotId}-${safeAugId}.json`);
  if (!forceRefresh) {
    const disk = readJsonSafe(diskFile);
    if (disk && disk.augId === aug.id && disk.snapshotId === meta.snapshotId && isCacheEntryFresh(disk)) {
      if (gen === cacheGeneration) memoryAugCache.set(memKey, disk);
      return { data: disk, cached: true };
    }
  }

  if (!forceRefresh && inFlightAugJobs.has(memKey)) {
    const data = await inFlightAugJobs.get(memKey);
    return { data, cached: false };
  }

  const job = (async () => {
    const url = `${BASE_URL}/snapshots/${meta.snapshotId}/${meta.patch}/rune-heroes/${safeAugId}.json`;
    const [runeHeroes, boardRes] = await Promise.all([
      fetchJson(url),
      ensureAugmentBoardForSnapshot(meta, { forceRefresh }).catch(() => ({ loaded: false })),
    ]);
    const boardOk = Boolean(boardRes?.loaded);

    const latestAug = AUG_BY_ID.get(String(aug.id)) || aug;
    const snapEntry = boardOk ? getSnapshotAugmentEntry(meta.snapshotId, aug.id) : null;
    const snapWinRate = snapEntry ? parseValidWinRate(snapEntry.winRate) : null;
    const entries = Array.isArray(runeHeroes?.entries) ? runeHeroes.entries : [];
    const sortFn = (a, b) => (b.winRate - a.winRate) || ((b.games || 0) - (a.games || 0));
    const valid = entries.filter((x) => !x?.lowSample && parseValidWinRate(x?.winRate) !== null).sort(sortFn);
    const rest = entries.filter((x) => x?.lowSample && parseValidWinRate(x?.winRate) !== null).sort(sortFn);
    const topHeroes = [...valid, ...rest].slice(0, 10).map((x) => ({
      id: String(x.id),
      name: String(x.name || HERO_BY_ID.get(String(x.id))?.name || ''),
      winRate: parseValidWinRate(x.winRate),
      delta: Number(x.delta || 0),
      games: Number(x.games || 0),
    }));

    const result = {
      augId: latestAug.id,
      augName: snapEntry?.name || latestAug.name,
      column: snapEntry?.column || latestAug.column || '',
      rarity: snapEntry?.rarity || latestAug.rarity || '',
      overallWinRate: snapWinRate,
      patch: meta.patch,
      snapshotId: meta.snapshotId,
      topHeroes,
    };

    if (gen === cacheGeneration) {
      if (!boardOk) {
        const keepExisting = hasCompleteCachedEntry(
          memoryAugCache,
          memKey,
          diskFile,
          (d) => d.augId === aug.id && d.snapshotId === meta.snapshotId,
        );
        if (keepExisting) return result;
        const toStore = { ...result, partial: true, cachedAt: Date.now() };
        memoryAugCache.set(memKey, toStore);
        writeJsonSafe(diskFile, toStore);
        return toStore;
      }
      memoryAugCache.set(memKey, result);
      writeJsonSafe(diskFile, result);
      return result;
    }
    return result;
  })();

  inFlightAugJobs.set(memKey, job);
  try {
    const data = await job;
    return { data, cached: false };
  } finally {
    if (inFlightAugJobs.get(memKey) === job) {
      inFlightAugJobs.delete(memKey);
    }
  }
}

export function formatAugmentTopHeroes(data) {
  const iconMap = {
    kPrismatic: '🌈',
    棱彩: '🌈',
    kGold: '🥇',
    黄金: '🥇',
    kSilver: '🥈',
    白银: '🥈',
  };
  const ico = iconMap[data.rarity] || iconMap[data.column] || '✨';
  const tierLabel = data.column ? `${data.column}海克斯` : '海克斯';
  const lines = [`${ico} ${data.augName} · ${tierLabel} (${data.patch})`];
  const overallWr = parseValidWinRate(data.overallWinRate);
  if (overallWr !== null) {
    lines.push(`整体胜率：${fmtPct(overallWr)}`);
  }
  lines.push('', '🏆 胜率 Top10 英雄');

  if (!Array.isArray(data.topHeroes) || data.topHeroes.length === 0) {
    lines.push('暂无足够样本');
  } else {
    data.topHeroes.forEach((h, idx) => {
      lines.push(`${idx + 1}. ${h.name} — ${fmtPct(h.winRate)}`);
    });
  }
  return lines.join('\n');
}

export async function fetchHeroAugmentData(heroInput, augInput, { forceRefresh = false } = {}) {
  const hero = typeof heroInput === 'object' ? heroInput : resolveChampion(heroInput, { strict: false });
  if (!hero) throw new Error('未识别的英雄名称');
  const aug = typeof augInput === 'object' ? augInput : resolveAugment(augInput, { strict: false });
  if (!aug) throw new Error('未识别的海克斯名称');

  const gen = cacheGeneration;
  const meta = await getSnapshotMeta({ forceRefresh });
  const safeHeroId = assertSafeSegment(hero.id, 'heroId');
  const safeAugId = assertSafeSegment(aug.id, 'augId');
  const memKey = `${meta.snapshotId}:${safeHeroId}:${safeAugId}`;
  if (!forceRefresh && memoryHeroAugCache.has(memKey)) {
    const memHit = memoryHeroAugCache.get(memKey);
    if (isCacheEntryFresh(memHit)) {
      return { data: memHit, cached: true };
    }
  }

  const diskFile = resolveCacheFilePath(`hero-aug-${meta.snapshotId}-${safeHeroId}-${safeAugId}.json`);
  if (!forceRefresh) {
    const disk = readJsonSafe(diskFile);
    if (
      disk
      && disk.heroId === hero.id
      && disk.augId === aug.id
      && disk.snapshotId === meta.snapshotId
      && isCacheEntryFresh(disk)
      && (!disk.found || disk.partial || (parseValidWinRate(disk.winRate) !== null && parseValidWinRate(disk.baselineWinRate) !== null))
    ) {
      if (gen === cacheGeneration) memoryHeroAugCache.set(memKey, disk);
      return { data: disk, cached: true };
    }
  }

  if (!forceRefresh && inFlightHeroAugJobs.has(memKey)) {
    const data = await inFlightHeroAugJobs.get(memKey);
    return { data, cached: false };
  }

  const job = (async () => {
    const { patch, snapshotId, derivedId, derivedGen, top20Gen } = meta;
    const allUrl = `${BASE_URL}/snapshots/${snapshotId}/${patch}/hero-cohorts/${safeHeroId}/all.json`;
    const boUrlTop20 = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/build-orders/${top20Gen}/${safeHeroId}.json`;
    const boUrlAll = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/build-orders/${snapshotId}/${safeHeroId}.json`;
    const lbUrl = `${BASE_URL}/snapshots/${derivedGen}/derived/${derivedId}/lock-builds/${safeHeroId}.json`;

    let boOk = true;
    let lbOk = true;
    let ddOk = true;
    const hasDerived = Boolean(derivedId);

    const [heroAll, buildOrders, lockBuilds, ddMap] = await Promise.all([
      fetchJson(allUrl),
      hasDerived
        ? fetchJson(boUrlTop20).catch(() => fetchJson(boUrlAll).catch(() => { boOk = false; return null; }))
        : Promise.resolve(null),
      hasDerived
        ? fetchJson(lbUrl).catch(() => { lbOk = false; return null; })
        : Promise.resolve(null),
      getDdragonItemMap(patch).catch(() => { ddOk = false; return {}; }),
    ]);
    if (!ddMap || Object.keys(ddMap).length === 0) ddOk = false;

    const groups = heroAll?.detail?.groups || {};
    const baselineWinRate = parseValidWinRate(heroAll?.summary?.winRate);
    const partialFailure = !boOk || !lbOk || !ddOk || baselineWinRate === null;

    const tierConfigs = [
      { key: 'kPrismatic', column: '棱彩' },
      { key: 'kGold', column: '黄金' },
      { key: 'kSilver', column: '白银' },
    ];
    let matchedAug = null;
    let matchedTier = null;
    for (const tc of tierConfigs) {
      const hit = (Array.isArray(groups[tc.key]) ? groups[tc.key] : []).find((x) => String(x?.id) === String(aug.id));
      if (hit) {
        matchedAug = hit;
        matchedTier = tc;
        break;
      }
    }

    const matchedWinRate = parseValidWinRate(matchedAug?.winRate);
    if (!matchedAug || matchedWinRate === null) {
      const notFoundRes = {
        found: false,
        heroId: hero.id,
        heroName: hero.name,
        augId: aug.id,
        augName: aug.name,
        column: aug.column || '',
        rarity: aug.rarity || '',
        patch,
        snapshotId,
      };
      const hasValidGroups = heroAll?.detail?.groups && typeof heroAll.detail.groups === 'object';
      if (gen === cacheGeneration) {
        const isCompleteNotFound = hasValidGroups && baselineWinRate !== null;
        if (!isCompleteNotFound) {
          const keepExisting = hasCompleteCachedEntry(
            memoryHeroAugCache,
            memKey,
            diskFile,
            (d) => d.heroId === hero.id && d.augId === aug.id && d.snapshotId === meta.snapshotId && (!d.found || (parseValidWinRate(d.winRate) !== null && parseValidWinRate(d.baselineWinRate) !== null)),
          );
          if (keepExisting) return notFoundRes;
        }
        const toStore = isCompleteNotFound ? notFoundRes : { ...notFoundRes, partial: true, cachedAt: Date.now() };
        memoryHeroAugCache.set(memKey, toStore);
        writeJsonSafe(diskFile, toStore);
        return toStore;
      }
      return notFoundRes;
    }

    const resolveItemName = buildItemNameResolver(heroAll, ddMap);
    const coreBuild = pickTopCoreBuild(buildOrders, resolveItemName);
    const boots = pickBestBoots(groups.boots);
    const bias = computeAugmentsBiasBuild({
      augIds: [aug.id],
      buildOrders,
      lockBuilds,
      baselineWinRate: baselineWinRate ?? 0.5,
      defaultCoreIds: coreBuild.itemIds,
      resolveItemName,
    });

    const result = {
      found: true,
      heroId: hero.id,
      heroName: hero.name,
      augId: String(matchedAug.id),
      augName: String(matchedAug.name || aug.name),
      column: matchedTier.column || aug.column || '',
      rarity: matchedTier.key || aug.rarity || '',
      patch,
      snapshotId,
      baselineWinRate,
      winRate: matchedWinRate,
      delta: baselineWinRate === null ? null : (matchedWinRate - baselineWinRate),
      games: Number(matchedAug.games || 0),
      pickRate: Number(matchedAug.pickRate || 0),
      lowSample: Boolean(matchedAug.lowSample),
      biasBuild: bias,
      defaultBuildNames: coreBuild.itemNames,
      bootsName: boots?.name || '',
    };

    if (gen === cacheGeneration) {
      if (partialFailure) {
        const keepExisting = hasCompleteCachedEntry(
          memoryHeroAugCache,
          memKey,
          diskFile,
          (d) => d.heroId === hero.id && d.augId === aug.id && d.snapshotId === meta.snapshotId && (!d.found || (parseValidWinRate(d.winRate) !== null && parseValidWinRate(d.baselineWinRate) !== null)),
        );
        if (keepExisting) return result;
        const toStore = { ...result, partial: true, cachedAt: Date.now() };
        memoryHeroAugCache.set(memKey, toStore);
        writeJsonSafe(diskFile, toStore);
        return toStore;
      }
      memoryHeroAugCache.set(memKey, result);
      writeJsonSafe(diskFile, result);
      return result;
    }
    return result;
  })();

  inFlightHeroAugJobs.set(memKey, job);
  try {
    const data = await job;
    return { data, cached: false };
  } finally {
    if (inFlightHeroAugJobs.get(memKey) === job) {
      inFlightHeroAugJobs.delete(memKey);
    }
  }
}

export function formatHeroAugmentDetail(data) {
  const iconMap = {
    kPrismatic: '🌈',
    棱彩: '🌈',
    kGold: '🥇',
    黄金: '🥇',
    kSilver: '🥈',
    白银: '🥈',
  };
  const ico = iconMap[data.rarity] || iconMap[data.column] || '✨';
  const tierLabel = data.column ? `${data.column}海克斯` : '海克斯';

  if (!data.found) {
    return [
      `🎯 ${data.heroName} × ${data.augName} (${data.patch})`,
      '',
      '暂无该英雄携带此海克斯的有效统计数据（可能无法随机到或样本过少）。',
    ].join('\n');
  }

  let deltaLabel = '英雄均值暂无数据';
  if (data.delta !== null && data.delta !== undefined && Number.isFinite(Number(data.delta))) {
    const deltaPct = Number(data.delta) * 100;
    const deltaSign = deltaPct >= 0 ? '+' : '';
    deltaLabel = `较英雄均值 ${deltaSign}${deltaPct.toFixed(1)}%`;
  }
  const sampleNote = data.lowSample ? ' · 样本较少' : '';

  const buildNames = (Array.isArray(data.biasBuild?.names) && data.biasBuild.names.length > 0)
    ? data.biasBuild.names
    : (Array.isArray(data.defaultBuildNames) ? data.defaultBuildNames.slice(0, 3) : []);
  const buildStr = buildNames.length > 0 ? buildNames.join(' → ') : '暂无足够出装样本';

  const tailNotes = [];
  if (data.biasBuild?.isSameAsDefault) tailNotes.push('同常规核心');
  if (data.bootsName) tailNotes.push(`鞋：${data.bootsName}`);
  const tailStr = tailNotes.length > 0 ? `（${tailNotes.join(' ｜ ')}）` : '';

  return [
    `🎯 ${data.heroName} × ${data.augName} (${data.patch})`,
    `${ico} ${tierLabel}`,
    '',
    '📈 该海克斯表现',
    `胜率：${fmtPct(data.winRate)}（${deltaLabel}${sampleNote}）`,
    '',
    '🛡️ 偏向出装',
    `${buildStr}${tailStr}`,
  ].join('\n');
}

export async function queryHeroWithBudget(hero, { budgetMs = 2500, forceRefresh = false } = {}) {
  const jobPromise = fetchHeroRecommendData(hero, { forceRefresh })
    .then((res) => ({ ...res, formattedReply: formatHeroRecommendation(res.data) }));
  return runWithBudget(
    jobPromise,
    `⏳ 正在从海斗榜拉取【${hero.name}】最新数据，2 秒后再发一次就秒出啦～`,
    budgetMs,
  );
}

export async function queryAugmentWithBudget(aug, { budgetMs = 2500, forceRefresh = false } = {}) {
  const jobPromise = fetchAugmentTopHeroesData(aug, { forceRefresh })
    .then((res) => ({ ...res, formattedReply: formatAugmentTopHeroes(res.data) }));
  return runWithBudget(
    jobPromise,
    `⏳ 正在从海斗榜拉取【${aug.name}】适配英雄排行，2 秒后再发一次就秒出啦～`,
    budgetMs,
  );
}

export async function queryHeroAugmentWithBudget(hero, aug, { budgetMs = 2500, forceRefresh = false } = {}) {
  const jobPromise = fetchHeroAugmentData(hero, aug, { forceRefresh })
    .then((res) => ({ ...res, formattedReply: formatHeroAugmentDetail(res.data) }));
  return runWithBudget(
    jobPromise,
    `⏳ 正在从海斗榜拉取【${hero.name} × ${aug.name}】数据，2 秒后再发一次就秒出啦～`,
    budgetMs,
  );
}

/**
 * 轻量获取单英雄整体胜率与各阶 Top1 海克斯（仅 1 个网络文件）。
 */
export async function fetchHeroOverviewOnly(heroInput, { forceRefresh = false, snapshotMeta = null } = {}) {
  const hero = typeof heroInput === 'object' ? heroInput : resolveChampion(heroInput, { strict: false });
  if (!hero) throw new Error('未识别的英雄名称');

  const gen = cacheGeneration;
  const meta = snapshotMeta || await getSnapshotMeta({ forceRefresh });
  const safeHeroId = assertSafeSegment(hero.id, 'heroId');
  const memKey = `${meta.snapshotId}:${safeHeroId}`;

  // 优先复用完整英雄缓存
  if (!forceRefresh && memoryHeroCache.has(memKey)) {
    const full = memoryHeroCache.get(memKey);
    const fullWr = parseValidWinRate(full?.baselineWinRate);
    const unknownSample = hasMissingSampleFlag(full?.prismatic)
      || hasMissingSampleFlag(full?.gold)
      || hasMissingSampleFlag(full?.silver);
    if (full && !unknownSample && isCacheEntryFresh(full) && fullWr !== null) {
      return {
        data: {
          heroId: full.heroId,
          heroName: full.heroName,
          patch: full.patch,
          snapshotId: full.snapshotId,
          winRate: fullWr,
          topPrismatic: pickFirstHighSample(full.prismatic),
          topGold: pickFirstHighSample(full.gold),
          topSilver: pickFirstHighSample(full.silver),
        },
        cached: true,
      };
    }
  }

  if (!forceRefresh && memoryHeroSummaryCache.has(memKey)) {
    return { data: memoryHeroSummaryCache.get(memKey), cached: true };
  }

  const diskFile = resolveCacheFilePath(`hero-summary-${meta.snapshotId}-${safeHeroId}.json`);
  if (!forceRefresh) {
    const disk = readJsonSafe(diskFile);
    if (disk && disk.heroId === hero.id && disk.snapshotId === meta.snapshotId && parseValidWinRate(disk.winRate) !== null) {
      if (gen === cacheGeneration) memoryHeroSummaryCache.set(memKey, disk);
      return { data: disk, cached: true };
    }
    // 回退复用完整英雄预热磁盘缓存，避免重载后多英雄查询重复联网
    const fullDiskFile = resolveCacheFilePath(`hero-${meta.snapshotId}-${safeHeroId}.json`);
    const fullDisk = readJsonSafe(fullDiskFile);
    const fullDiskWr = parseValidWinRate(fullDisk?.baselineWinRate);
    const diskUnknownSample = hasMissingSampleFlag(fullDisk?.prismatic)
      || hasMissingSampleFlag(fullDisk?.gold)
      || hasMissingSampleFlag(fullDisk?.silver);
    if (fullDisk && !diskUnknownSample && fullDisk.heroId === hero.id && fullDisk.snapshotId === meta.snapshotId && isCacheEntryFresh(fullDisk) && fullDiskWr !== null) {
      if (gen === cacheGeneration) memoryHeroCache.set(memKey, fullDisk);
      return {
        data: {
          heroId: fullDisk.heroId,
          heroName: fullDisk.heroName,
          patch: fullDisk.patch,
          snapshotId: fullDisk.snapshotId,
          winRate: fullDiskWr,
          topPrismatic: pickFirstHighSample(fullDisk.prismatic),
          topGold: pickFirstHighSample(fullDisk.gold),
          topSilver: pickFirstHighSample(fullDisk.silver),
        },
        cached: true,
      };
    }
  }

  if (!forceRefresh && inFlightHeroSummaryJobs.has(memKey)) {
    const data = await inFlightHeroSummaryJobs.get(memKey);
    return { data, cached: false };
  }

  const job = (async () => {
    const allUrl = `${BASE_URL}/snapshots/${meta.snapshotId}/${meta.patch}/hero-cohorts/${safeHeroId}/all.json`;
    const heroAll = await fetchJson(allUrl);
    const groups = heroAll?.detail?.groups || {};
    const pick1 = (arr) => {
      const list = Array.isArray(arr) ? arr.filter((x) => !x?.lowSample && parseValidWinRate(x?.winRate) !== null) : [];
      list.sort((a, b) => b.winRate - a.winRate);
      return list[0] ? { name: String(list[0].name || ''), winRate: parseValidWinRate(list[0].winRate) } : null;
    };
    const winRate = parseValidWinRate(heroAll?.summary?.winRate);
    const summary = {
      heroId: hero.id,
      heroName: hero.name,
      patch: meta.patch,
      snapshotId: meta.snapshotId,
      winRate,
      topPrismatic: pick1(groups.kPrismatic),
      topGold: pick1(groups.kGold),
      topSilver: pick1(groups.kSilver),
    };
    if (winRate !== null && gen === cacheGeneration) {
      memoryHeroSummaryCache.set(memKey, summary);
      writeJsonSafe(diskFile, summary);
    }
    return summary;
  })();

  inFlightHeroSummaryJobs.set(memKey, job);
  try {
    const data = await job;
    return { data, cached: false };
  } finally {
    if (inFlightHeroSummaryJobs.get(memKey) === job) {
      inFlightHeroSummaryJobs.delete(memKey);
    }
  }
}

export function formatMultiHeroes(data) {
  const lines = [`📊 英雄胜率对比 (${data.patch})`, ''];
  const sorted = [...data.items].sort((a, b) => {
    const wa = parseValidWinRate(a.winRate);
    const wb = parseValidWinRate(b.winRate);
    if (wa === null && wb === null) return 0;
    if (wa === null) return 1;
    if (wb === null) return -1;
    return wb - wa;
  });
  sorted.forEach((item, idx) => {
    const topAugs = [
      item.topPrismatic ? `🌈${item.topPrismatic.name}` : '',
      item.topGold ? `🥇${item.topGold.name}` : '',
    ].filter(Boolean);
    const augHint = topAugs.length > 0 ? `   首选：${topAugs.join(' · ')}` : '';
    lines.push(`${idx + 1}. ${item.heroName} — ${fmtPct(item.winRate)}`);
    if (augHint) lines.push(augHint);
  });
  return lines.join('\n');
}

export async function queryMultiHeroesWithBudget(heroes, { budgetMs = 950, forceRefresh = false } = {}) {
  const jobPromise = (async () => {
    const meta = await getSnapshotMeta({ forceRefresh });
    const results = await Promise.all(
      heroes.map((h) => fetchHeroOverviewOnly(h, { forceRefresh, snapshotMeta: meta })),
    );
    const items = results.map((r) => r.data);
    const patch = meta.patch || items[0]?.patch || '16.24';
    return {
      data: { patch, items },
      cached: results.every((r) => r.cached),
      formattedReply: formatMultiHeroes({ patch, items }),
    };
  })();
  return runWithBudget(
    jobPromise,
    `⏳ 正在拉取 ${heroes.map((h) => h.name).join(' / ')} 的胜率数据，过 2 秒再发一次就秒出啦～`,
    budgetMs,
  );
}

export function formatMultiAugments(data) {
  const iconMap = { kPrismatic: '🌈', 棱彩: '🌈', kGold: '🥇', 黄金: '🥇', kSilver: '🥈', 白银: '🥈' };
  const lines = [`✨ 海克斯胜率对比 (${data.patch})`, ''];
  const sorted = [...data.items].sort((a, b) => {
    const wa = parseValidWinRate(a.winRate);
    const wb = parseValidWinRate(b.winRate);
    if (wa === null && wb === null) return 0;
    if (wa === null) return 1;
    if (wb === null) return -1;
    return wb - wa;
  });
  sorted.forEach((item, idx) => {
    const ico = iconMap[item.rarity] || iconMap[item.column] || '✨';
    const tier = item.column ? `${item.column}` : '';
    const wr = fmtPct(item.winRate);
    lines.push(`${idx + 1}. ${ico} ${item.name}${tier ? `（${tier}）` : ''} — ${wr}`);
  });
  return lines.join('\n');
}

export async function queryMultiAugmentsWithBudget(augments, { budgetMs = 950, forceRefresh = false } = {}) {
  const jobPromise = (async () => {
    const meta = await getSnapshotMeta({ forceRefresh });
    const alreadyLoaded = loadedBoardSnapshots.has(`${meta.snapshotId}:${meta.patch}`);
    const boardRes = await ensureAugmentBoardForSnapshot(meta, { forceRefresh }).catch(() => ({ loaded: false }));
    const boardLoaded = Boolean(boardRes?.loaded);
    const items = augments.map((a) => {
      const latest = AUG_BY_ID.get(String(a.id)) || a;
      const snapEntry = boardLoaded ? getSnapshotAugmentEntry(meta.snapshotId, latest.id) : null;
      return {
        id: latest.id,
        name: snapEntry?.name || latest.name,
        column: snapEntry?.column || latest.column || '',
        rarity: snapEntry?.rarity || latest.rarity || '',
        winRate: snapEntry ? parseValidWinRate(snapEntry.winRate) : null,
      };
    });
    return {
      data: { patch: meta.patch, items },
      cached: alreadyLoaded,
      formattedReply: formatMultiAugments({ patch: meta.patch, items }),
    };
  })();
  return runWithBudget(
    jobPromise,
    `⏳ 正在拉取海克斯胜率表，过 2 秒再发一次就秒出啦～`,
    budgetMs,
  );
}

/**
 * 后台静默限速预热当前快照：先预热海克斯总表与装备字典，再分批预热全部英雄完整推荐。
 */
export function scheduleBackgroundWarmup({
  delayMs = 2500,
  batchSleepMs = 250,
  force = false,
  isDisabled = () => isExtensionDisabled('haidou-hex'),
} = {}) {
  if (isDisabled()) return false;
  if (force) {
    if (warmupTimer) {
      clearTimeout(warmupTimer);
      warmupTimer = null;
    }
    warmupStarted = false;
  } else if (warmupStarted) {
    return false;
  }
  warmupStarted = true;
  const gen = cacheGeneration;
  const shouldAbort = () => gen !== cacheGeneration || isDisabled();

  warmupTimer = setTimeout(async () => {
    warmupTimer = null;
    try {
      if (shouldAbort()) {
        if (gen === cacheGeneration) warmupStarted = false;
        return;
      }
      const meta = await getSnapshotMeta();
      if (shouldAbort()) {
        if (gen === cacheGeneration) warmupStarted = false;
        return;
      }

      let allSucceeded = true;
      const boardRes = await ensureAugmentBoardForSnapshot(meta).catch(() => ({ loaded: false }));
      if (!boardRes?.loaded) allSucceeded = false;
      if (shouldAbort()) {
        if (gen === cacheGeneration) warmupStarted = false;
        return;
      }

      const ddMap = await getDdragonItemMap(meta.patch).catch(() => ({}));
      if (!ddMap || Object.keys(ddMap).length <= 100) allSucceeded = false;
      if (shouldAbort()) {
        if (gen === cacheGeneration) warmupStarted = false;
        return;
      }

      const doneMarker = resolveCacheFilePath(`warmup-full-${meta.snapshotId}.done`);
      const allHeroFilesExist = () => CHAMPIONS.every((h) => {
        try {
          const p = resolveCacheFilePath(`hero-${meta.snapshotId}-${h.id}.json`);
          return fs.existsSync(p);
        } catch {
          return false;
        }
      });
      if (fs.existsSync(doneMarker) && allHeroFilesExist()) return;

      const batchSize = 3;
      for (let i = 0; i < CHAMPIONS.length; i += batchSize) {
        if (shouldAbort() || (memorySnapshot && memorySnapshot.snapshotId !== meta.snapshotId)) {
          if (gen === cacheGeneration) warmupStarted = false;
          return;
        }
        const batch = CHAMPIONS.slice(i, i + batchSize);
        const batchRes = await Promise.all(
          batch.map((h) => fetchHeroRecommendData(h, { snapshotMeta: meta }).catch(() => null)),
        );
        for (const r of batchRes) {
          if (!r || r.data?.snapshotId !== meta.snapshotId || r.data?.partial || parseValidWinRate(r.data?.baselineWinRate) === null) {
            allSucceeded = false;
          }
        }
        if (batchSleepMs > 0) {
          await new Promise((r) => setTimeout(r, batchSleepMs));
        }
      }

      const activeMeta = await getSnapshotMeta().catch(() => null);
      if (!activeMeta || activeMeta.snapshotId !== meta.snapshotId || !allHeroFilesExist()) {
        allSucceeded = false;
      }

      if (allSucceeded && !shouldAbort()) {
        writeJsonSafe(doneMarker, { at: Date.now(), count: CHAMPIONS.length });
      } else if (gen === cacheGeneration) {
        warmupStarted = false;
      }
    } catch {
      if (gen === cacheGeneration) warmupStarted = false;
    }
  }, delayMs);
  warmupTimer.unref?.();
  return true;
}

export { ensureAugmentBoardForSnapshot };
