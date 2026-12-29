// 异环工坊（yh.zzzmap.com）数据层：角色索引 / 词条权重表 / 一图流配置
//
// 为什么要接这个上游（而不是继续只吃塔吉多）：
//   · 塔吉多面板只给"玩家自己拥有"的角色，且字段是游戏原始 id（1003/1076…），
//     没有中文名映射、没有一图流攻略、没有词条权重表。
//   · 异环工坊（第三方攻略站，wx1fdcb16b2331c657）把这三样都做成了公开接口：
//       GET /api/game-character?page=N            → 角色索引（itemId/名字/立绘/专武）
//       GET /api/game-character/weight-configs    → 每个角色的空幕词条权重表（练度评分用）
//       GET /api/game-character/{id}/one-chart-config → 角色一图流（队伍/技能/觉醒/武器/空幕）
//     三个接口都不需要登录，也不带任何玩家隐私。
//   · 它们的响应是自描述 AES 帧，解一次就能拿明文（见 yhDecrypt）。
//
// 缓存策略：进程内 TTL，角色索引/权重表 6 小时、一图流 6 小时 —— 工坊自己也是"每小时更新"，
// 新角色上线后最迟 6 小时自动出现在索引里（立绘走塔吉多 CDN，游戏一更新就有）。

import crypto from 'node:crypto';
import zlib from 'node:zlib';

const YH_BASE = 'https://yh.zzzmap.com';
const YH_SALT = 'saltiest';
const YH_IV = Buffer.from('the iv: 16 bytes', 'ascii');
const MAP_TTL_MS = 6 * 60 * 60 * 1000;

let fetchImpl = (...a) => globalThis.fetch(...a);
let log = () => {};

export function yhInit({ fetch: f, log: l } = {}) {
  if (typeof f === 'function') fetchImpl = f;
  if (typeof l === 'function') log = l;
}

/** 工坊响应帧：[1B tokenLen][token][16B iv][ciphertext]，key=SHA256(token)，明文可能再 gzip。 */
export function yhDecrypt(input) {
  let buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  // 服务端偶尔直接回 gzip 字节（没带 Content-Encoding，fetch 不会自动解）
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  if (buf[0] === 0x7b || buf[0] === 0x5b) return JSON.parse(buf.toString('utf8')); // 没加密
  const tokenLen = buf[0];
  const token = buf.subarray(1, 1 + tokenLen).toString('utf8');
  const iv = buf.subarray(1 + tokenLen, 1 + tokenLen + 16);
  const rest = buf.subarray(1 + tokenLen + 16);
  const key = crypto.createHash('sha256').update(token, 'utf8').digest();
  const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
  let plain = Buffer.concat([d.update(rest), d.final()]);
  if (plain[0] === 0x1f && plain[1] === 0x8b) plain = zlib.gunzipSync(plain);
  return JSON.parse(plain.toString('utf8'));
}

async function yhRequest(pathname) {
  const res = await fetchImpl(YH_BASE + pathname, {
    headers: { 'x-encrypt-response': 'true', 'user-agent': 'okhttp/4.12.0' }
  });
  if (!res.ok) throw new Error(`工坊接口 ${pathname} 返回 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const json = yhDecrypt(buf);
  if (json && json.code && json.code !== 200) throw new Error(`工坊接口 ${pathname} code=${json.code}`);
  return json?.data ?? json;
}

// ───────────────────────────── 角色索引 ─────────────────────────────

let indexCache = { at: 0, list: [], map: new Map() };

/** 全部角色（分页拉齐，工坊每页 10 条）。 */
export async function allCharacters(force = false) {
  if (!force && indexCache.list.length && Date.now() - indexCache.at < MAP_TTL_MS) return indexCache.list;
  const out = [];
  for (let page = 1; page <= 12; page += 1) {
    const d = await yhRequest(`/api/game-character?page=${page}`);
    const rows = Array.isArray(d) ? d : (d?.data ?? []);
    if (!rows.length) break;
    out.push(...rows);
    const total = Number(d?.total ?? 0);
    if (total && out.length >= total) break;
    if (rows.length < 10 && !total) break;
  }
  const map = new Map(out.map((c) => [String(c.itemId), c]));
  indexCache = { at: Date.now(), list: out, map };
  log(`工坊角色索引就绪：${out.length} 个`);
  return out;
}

/** 角色索引（itemId → 角色对象），带模糊名查找。 */
export async function characterIndex(force = false) {
  await allCharacters(force);
  return indexCache;
}

/** 按名字/id 找角色（先精确，再包含）。 */
export function findCharacterByName(index, wanted) {
  const key = String(wanted ?? '').trim().toLowerCase();
  if (!key) return null;
  const list = index?.list ?? [];
  return list.find((c) => String(c.name ?? '').toLowerCase() === key)
    || list.find((c) => String(c.itemId ?? '') === key)
    || list.find((c) => String(c.shortName ?? '').toLowerCase() === key)
    || list.find((c) => String(c.nameEn ?? '').toLowerCase() === key)
    || list.find((c) => key.length >= 2 && String(c.name ?? '').toLowerCase().includes(key))
    || list.find((c) => key.length >= 2 && key.includes(String(c.name ?? '').toLowerCase()))
    || null;
}

// ───────────────────────────── 词条权重表 ─────────────────────────────

let weightCache = { at: 0, map: new Map() };

/** 工坊的角色空幕词条权重表（练度评分的唯一数据源）。 */
export async function weightConfigs(force = false) {
  if (!force && weightCache.map.size && Date.now() - weightCache.at < MAP_TTL_MS) return weightCache.map;
  const d = await yhRequest('/api/game-character/weight-configs');
  const rows = Array.isArray(d) ? d : (d?.data ?? []);
  const map = new Map();
  for (const row of rows) {
    const key = String(row?.itemId ?? '');
    const weights = row?.weightConfig?.weights ?? row?.weights ?? [];
    if (key && Array.isArray(weights) && weights.length) map.set(key, weights);
  }
  weightCache = { at: Date.now(), map };
  log(`工坊权重表就绪：${map.size} 个角色`);
  return map;
}

export async function weightsOf(itemId) {
  const map = await weightConfigs();
  return map.get(String(itemId ?? '')) ?? null;
}

// ───────────────────────────── 一图流 ─────────────────────────────

const oneChartCache = new Map();

export async function oneChartOf(itemId) {
  const key = String(itemId ?? '');
  if (!key) return null;
  const hit = oneChartCache.get(key);
  if (hit && Date.now() - hit.at < MAP_TTL_MS) return hit.data;
  const d = await yhRequest(`/api/game-character/${encodeURIComponent(key)}/one-chart-config`);
  const data = d?.oneChartConfig ?? d ?? null;
  oneChartCache.set(key, { at: Date.now(), data });
  return data;
}

/** 角色立绘（塔吉多 CDN）—— 和异环工坊抽卡分析用的是同一套图，游戏更新新角色自动有。 */
export function tallImageUrl(charid) {
  const id = String(charid ?? '').trim();
  if (!id) return '';
  return `https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/character/tall/${id}.PNG`;
}

/** 弧盘（武器）图，工坊抽卡分析里挂专武用的同一套。 */
export function forkImageUrl(forkId) {
  const id = String(forkId ?? '').trim();
  if (!id) return '';
  return `https://webstatic.tajiduo.com/bbs/yh-game-records-web-source/character/fork/${id}.png`;
}

// ───────────────────────────── 弧盘（武器）索引 ─────────────────────────────

let arcCache = { at: 0, map: new Map(), byGameId: new Map() };

/** 弧盘列表：itemId / gameId 两套键都能查到名字。抽卡「弧盘池」出金用它。 */
export async function arcDiscIndex(force = false) {
  if (!force && arcCache.map.size && Date.now() - arcCache.at < MAP_TTL_MS) return arcCache;
  const map = new Map();
  const byGameId = new Map();
  for (let page = 1; page <= 10; page += 1) {
    const d = await yhRequest(`/api/game-arc-disc?page=${page}`);
    const rows = Array.isArray(d) ? d : (d?.data ?? []);
    if (!rows.length) break;
    for (const a of rows) {
      if (a?.itemId) map.set(String(a.itemId), { name: a.name, image: a.image });
      if (a?.gameId) byGameId.set(String(a.gameId), { name: a.name, image: a.image });
    }
    const total = Number(d?.total ?? 0);
    if (total && map.size >= total) break;
  }
  arcCache = { at: Date.now(), map, byGameId };
  log(`工坊弧盘索引就绪：${map.size} 个`);
  return arcCache;
}

/**
 * 抽卡记录里的 charid → { name, imgUrl }。
 * 角色池给的是角色 id；弧盘池给的是弧盘 id 或专武 gameId（fork_xxx），三种都要认。
 */
export async function resolveGachaItem(id, charIndex) {
  const key = String(id ?? '').trim();
  if (!key) return { name: '', imgUrl: '' };

  const hitChar = charIndex?.map?.get(key);
  if (hitChar) return { name: String(hitChar.name || key), imgUrl: tallImageUrl(key) };

  // 角色索引里的专武（gameId 形如 fork_elyms）
  for (const c of charIndex?.list || []) {
    const w = c?.exclusiveWeapon;
    if (w && String(w.gameId) === key) {
      return { name: String(w.name || key), imgUrl: /^fork_/i.test(key) ? forkImageUrl(key) : (w.image || '') };
    }
  }

  try {
    const arcs = await arcDiscIndex();
    const a = arcs.map.get(key) || arcs.byGameId.get(key);
    if (a) {
      return { name: String(a.name || key), imgUrl: /^fork_/i.test(key) ? forkImageUrl(key) : (a.image || '') };
    }
  } catch { /* 弧盘索引挂了不影响出图 */ }

  if (/^fork_/i.test(key)) return { name: key, imgUrl: forkImageUrl(key) };
  return { name: key, imgUrl: '' };
}

export const YIHUAN_API = { YH_BASE, YH_SALT, YH_IV };
