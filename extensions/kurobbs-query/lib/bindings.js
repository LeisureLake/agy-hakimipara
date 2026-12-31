// 按人存库街区 token（群友绑定）。
//
// ── 为什么需要这一层 ──────────────────────────────────────────────────────
// 库街区的数据是**跟着 token 走**的：一个 token 只能查它自己账号的数据。
// 所以"让群友也能查"只有一条路：每个群友绑自己的 token，查自己的账号。
//
// ── 存取约定（照抄 affinity 技能，项目内一致）──────────────────────────────
//   · 存档 <APP_ROOT>/data/kurobbs-tokens.json，原子写（tmp + rename），
//     避免写到一半掉电留下半个坏文件 —— 那会让所有人的绑定一起失效
//   · 不是技能目录下的文件，卸载技能不会连坐删掉用户的绑定
//   · token 只在本机这个文件与内存里，不写日志、不进提示词、不随消息发出
//
// ── 安全设计（有意为之，别简化）───────────────────────────────────────────
//   ① 任何面向用户的文本都只出现**打码后的 token**（maskToken），永不打全
//   ② 打码保留前 4 / 后 4 位：既能让人确认"绑的是哪个号"，又不足以被利用
//   ③ FILE_MODE 0600：同机其它用户读不到这个文件
//   ④ QQ 号只当索引用，不写进库街区请求体

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSecretBox } from '../adapter-crypto.mjs';

// 沙箱持久化目录（AGY 哈基米插件升级/热重载不会丢失用户绑定）
const DATA_DIR = path.join(os.homedir(), 'kurobbs-query');
const FILE = path.join(DATA_DIR, 'kurobbs-tokens.json');
const TMP = `${FILE}.tmp`;

let secretBox = null;
let secretBoxInitialized = false;

function getSecretBox() {
  if (!secretBoxInitialized) {
    secretBoxInitialized = true;
    try {
      secretBox = createSecretBox({ dataDir: DATA_DIR });
    } catch {
      secretBox = null;
    }
  }
  return secretBox;
}

export function cryptoKind() {
  const box = getSecretBox();
  return box ? box.kind : 'plaintext';
}

const MAX_USERS = 500;

/**
 * 打码：只留前 4 后 4。
 * 短于 12 位的一律全遮 —— 短串留头尾等于没遮。
 */
export function maskToken(token) {
  const s = String(token || '').trim();
  if (!s) return '（空）';
  if (s.length < 12) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}（长度 ${s.length}）`;
}

function emptyState() {
  return { version: 1, savedAt: 0, users: {} };
}

export function stateFile() {
  return FILE;
}

/** 读存档；自动解密加密态并兼容旧明文结构 */
export function readState() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return emptyState();
    if (raw.enc && typeof raw.box === 'string') {
      const box = getSecretBox();
      if (!box) return emptyState();
      const inner = JSON.parse(box.decrypt(raw.box));
      if (!inner || typeof inner !== 'object' || !inner.users || typeof inner.users !== 'object') {
        return emptyState();
      }
      return {
        version: Number(raw.version) || 1,
        savedAt: Number(raw.savedAt) || 0,
        users: inner.users
      };
    }
    if (!raw.users || typeof raw.users !== 'object') {
      return emptyState();
    }
    return {
      version: Number(raw.version) || 1,
      savedAt: Number(raw.savedAt) || 0,
      users: raw.users
    };
  } catch {
    return emptyState();
  }
}

/** 原子写：优先走 DPAPI + AES-256-GCM 加密后先写 tmp 再 rename */
export function saveState(state) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    state.savedAt = Date.now();
    // 只保留最近 N 个绑定，防止文件无限增长
    const keys = Object.keys(state.users || {});
    if (keys.length > MAX_USERS) {
      const sorted = keys
        .map((k) => ({ k, at: Number(state.users[k]?.boundAt) || 0 }))
        .sort((a, b) => b.at - a.at);
      for (const { k } of sorted.slice(MAX_USERS)) delete state.users[k];
    }
    const box = getSecretBox();
    const payload = box
      ? { version: Number(state.version) || 1, savedAt: state.savedAt, enc: true, box: box.encrypt(JSON.stringify({ users: state.users })) }
      : state;
    fs.writeFileSync(TMP, JSON.stringify(payload, null, 1), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(TMP, FILE);
    return true;
  } catch {
    return false;
  }
}

/**
 * 绑定 / 更新某个 QQ 的 token。
 * @returns {{ ok: boolean, error?: string, entry?: object }}
 */
export function bindUser(qq, { token, devCode, did, kurobbsUserId, accountName }) {
  const id = String(qq || '').trim();
  const t = String(token || '').trim();
  if (!/^\d{5,15}$/.test(id)) return { ok: false, error: 'QQ 号不合法，无法绑定。' };
  if (!t) return { ok: false, error: 'token 是空的。' };
  if (t.length < 12) return { ok: false, error: 'token 看起来太短了，请确认复制完整。' };
  // 明显不是 token 的输入要在**存储前**拦掉，别写进文件才发现是别的东西
  if (/\s/.test(t)) return { ok: false, error: 'token 里不能有空格或换行，请确认只复制了 token 那一串。' };

  const state = readState();
  const prev = state.users[id] || {};
  const entry = {
    token: t,
    devCode: String(devCode || prev.devCode || '').trim(),
    did: String(did || prev.did || '').trim(),
    kurobbsUserId: String(kurobbsUserId || prev.kurobbsUserId || '').trim(),
    accountName: String(accountName || prev.accountName || '').trim(),
    autoSignOff: prev.autoSignOff === true,
    lastAutoSignDate: '',
    lastAutoSignResult: '',
    lastAutoSignSummary: '',
    lastAutoSignAt: 0,
    boundAt: Number(prev.boundAt) || Date.now(),
    updatedAt: Date.now()
  };
  state.users[id] = entry;
  if (!saveState(state)) {
    return { ok: false, error: '绑定写盘失败（data 目录不可写？），请把这条告诉管理员。' };
  }
  return { ok: true, entry };
}

/** 更新某个已绑定 QQ 的非凭据状态字段（如自动签到开关与最近签到记录） */
export function updateUserMeta(qq, patch = {}) {
  const id = String(qq || '').trim();
  if (!id || !patch || typeof patch !== 'object') return { ok: false };
  const state = readState();
  const prev = state.users[id];
  if (!prev || !prev.token) return { ok: false };
  const next = { ...prev };
  if (typeof patch.autoSignOff === 'boolean') next.autoSignOff = patch.autoSignOff;
  if (typeof patch.lastAutoSignDate === 'string') next.lastAutoSignDate = patch.lastAutoSignDate;
  if (typeof patch.lastAutoSignResult === 'string') next.lastAutoSignResult = patch.lastAutoSignResult;
  if (typeof patch.lastAutoSignSummary === 'string') next.lastAutoSignSummary = patch.lastAutoSignSummary;
  if (typeof patch.lastAutoSignAt === 'number') next.lastAutoSignAt = patch.lastAutoSignAt;
  if (typeof patch.accountName === 'string' && patch.accountName.trim()) next.accountName = patch.accountName.trim();
  state.users[id] = next;
  return { ok: saveState(state), entry: next };
}

/** 解绑。@returns {{ ok: boolean, username?: string }} */
export function unbindUser(qq) {
  const id = String(qq || '').trim();
  const state = readState();
  if (!state.users[id]) return { ok: false };
  const name = state.users[id]?.accountName || '';
  delete state.users[id];
  saveState(state);
  return { ok: true, username: name };
}

/** 取某个 QQ 的绑定（没有返回 null） */
export function getUser(qq) {
  const id = String(qq || '').trim();
  if (!id) return null;
  const entry = readState().users[id];
  return entry && entry.token ? { qq: id, ...entry } : null;
}

/** 只回 token（调用方通常只关心这个） */
export function tokenOf(qq) {
  return getUser(qq)?.token || '';
}

/** 已绑定的人数与列表（列表只含打码信息，用于「谁能被查」的提示） */
export function listUsers() {
  const state = readState();
  return Object.entries(state.users).map(([qq, e]) => ({
    qq,
    accountName: String(e?.accountName || ''),
    kurobbsUserId: String(e?.kurobbsUserId || ''),
    autoSignOff: e?.autoSignOff === true,
    lastAutoSignDate: String(e?.lastAutoSignDate || ''),
    lastAutoSignResult: String(e?.lastAutoSignResult || ''),
    lastAutoSignSummary: String(e?.lastAutoSignSummary || ''),
    boundAt: Number(e?.boundAt) || 0,
    updatedAt: Number(e?.updatedAt) || 0
  })).sort((a, b) => a.qq.localeCompare(b.qq));
}

export function countUsers() {
  return listUsers().length;
}

/**
 * 在群成员列表里按「QQ 号 / 群名片 / 昵称」找一个人，返回他的 QQ 号。
 * 判定顺序：纯数字先当 QQ 号 → 再当群名片/昵称精确匹配 → 最后做包含匹配。
 * 找不到返回 null（调用方给可操作提示，别静默当成没绑）。
 */
export function resolveMemberId(members, needle) {
  const s = String(needle || '').trim();
  if (!s) return null;
  if (/^\d{5,15}$/.test(s)) return s;
  const lower = s.toLowerCase();
  const list = Array.isArray(members) ? members : [];
  const nameOf = (m) => String(m?.card || m?.nickname || '').trim().toLowerCase();
  const exact = list.find((m) => nameOf(m) === lower);
  if (exact) return String(exact.user_id || exact.userId || '');
  const partial = list.find((m) => nameOf(m).includes(lower));
  if (partial) return String(partial.user_id || partial.userId || '');
  return null;
}

/**
 * 判断一段文本里有没有"疑似库街区 token"的串。
 *
 * 用途：群里有人直接把 token 贴出来时，给模型一条安全提醒（**不存储、不回显**）。
 *
 * ── 判定规则（宁漏不误报，因为误报会打断正常聊天）────────────────────────
 *   · 长度 ≥ 24（实测抓到的 token 有 28 位这么短的，所以不能按 40 位卡）
 *   · **不含中日韩文字**：正常聊天里夹的英文词不会有 24 位纯 ASCII 串
 *   · **至少 3 类字符**（大写/小写/数字/符号）：这是它跟"随手打的字"的关键区别。
 *     实测 token 形如 AbCd1234-efgh...（4 类）；
 *     纯 16 进制设备码只有 2 类，不提醒（那本来也不算凭据）
 *   · 排除纯数字（QQ 号/订单号）、排除几乎全是一种字符的串（aaaaaaaa…）
 */
export function looksLikeToken(text) {
  const s = String(text || '');
  const candidates = s.match(/[A-Za-z0-9+/=_.-]{24,}/g) || [];
  return candidates.some((t) => {
    if (/^\d+$/.test(t)) return false;                       // 纯数字：QQ 号、时间戳
    const classes = [/[A-Z]/, /[a-z]/, /\d/, /[+/=_.-]/].filter((re) => re.test(t)).length;
    if (classes < 3) return false;
    // 单一字符占比过高（aaaaaaaa…、0000…）直接排除
    const counts = new Map();
    for (const ch of t) counts.set(ch, (counts.get(ch) || 0) + 1);
    const maxRepeat = Math.max(...counts.values());
    if (maxRepeat / t.length > 0.5) return false;
    return true;
  });
}
