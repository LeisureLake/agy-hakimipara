import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SANDBOX_HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const STORE_FILE = path.join(SANDBOX_HOME, 'daily-luck-state.json');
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
const BRIDGE_CONFIG_FILE = path.join(DATA_ROOT_DIR, 'config.json');
const IDENTITY_CACHE_TTL_MS = 15_000;
let identityMapCache = { checkedAt: 0, wxToQq: new Map() };

function loadCrossPlatformIdentityMap() {
  const now = Date.now();
  if (identityMapCache.checkedAt > 0 && (now - identityMapCache.checkedAt) < IDENTITY_CACHE_TTL_MS) {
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

function resolveCanonicalKeyForStoreKey(storeKey, config = null) {
  const key = String(storeKey ?? '').trim();
  const sep = key.indexOf(':');
  if (sep <= 0) return key;
  const platform = key.slice(0, sep);
  const uid = key.slice(sep + 1);
  if (platform === 'wechat') {
    return resolveCanonicalUserKey('wechat:private:0', uid, config);
  }
  if (platform === 'qq') {
    return resolveCanonicalUserKey('private:0', uid, config);
  }
  return key;
}

const DEFAULT_CANDIDATES = [
  '摸鱼', '点外卖', '抽卡', '熬夜', '女装', '肯德基', '麦当劳', '写代码',
  '水群', '喝奶茶', '打排位', '补番', '听歌', '早睡', '拼多多', '偷懒',
  '学习', '逛街', '发呆', '干饭', '唱歌', '撸猫', '抢红包', '买彩票',
  '写作业', '摆烂', '健身', '喝冰美式', '买手办', '清购物车', '看小说',
  '刷视频', '午睡', '散步', '开黑', '吃火锅', '吃烧烤', '吃螺蛳粉',
  '吃夜宵', '打卡', '冲浪', '斗图', '拆快递', '晒太阳', '喝热茶',
  '整理桌面', '背单词', '刷题', '写周报', '改Bug', '发呆放空', '看电影',
  '逛B站', '吃甜品', '喝可乐', '拍自拍', '约饭', '断舍离', '夸夸群友',
  '给猫猫投喂', '买盲盒', '听播客', '泡澡', '早起', '买皮肤', '翻旧照',
];

const DEFAULT_LUCK_TRIGGERS = ['人品', 'jrrp'];
const DEFAULT_RANK_TRIGGERS = ['运气榜', '人品榜'];

const TIERS = [
  {
    min: -100, max: -100, label: '地心非酋',
    comments: [
      '负 100 分？！恭喜解锁隐藏地心非酋成就，今天还是低调行事吧',
      '居然真把人品打穿到 -100 分……今天请远离一切需要运气的活动',
    ],
    tsundereComments: [
      '负 100 分？！恭喜解锁隐藏地心非酋成就，本小姐都不忍心再催债了',
      '居然真把人品打穿到 -100 分……今天请远离一切需要运气的活动',
    ],
  },
  {
    min: -99, max: -51, label: '破产',
    comments: [
      '人品账户已经彻底破产啦，快去决斗赢一把翻盘回血吧',
      '欠了一笔不小的人品债，得找机会翻盘补回来才行',
    ],
    tsundereComments: [
      '人品账户已经彻底破产啦，快去决斗赢一把翻盘回血吧',
      '欠了一屁股人品债，本小姐的小本本都快记不下了哦',
    ],
  },
  {
    min: -50, max: -21, label: '血亏',
    comments: [
      '血亏负债中……看来刚才在轮盘桌上被狠狠教育了一顿',
      '人品已经透支成负数啦，再输下去真要变成群里头号老赖了',
    ],
  },
  {
    min: -20, max: -1, label: '欠运',
    comments: [
      '刚跌破 0 分进入欠运状态，赶紧赢把决斗回回血吧',
      '小额负债而已，趁欠条还没滚大赶紧翻盘还债吧',
    ],
  },
  {
    min: 0, max: 0, label: '非酋',
    comments: [
      '0 分？！恭喜解锁隐藏非酋成就，今天建议稳妥行事保平安',
      '居然真抽到了 0 分……今天千万别碰抽卡也别乱立 flag',
    ],
    tsundereComments: [
      '0 分？！恭喜解锁隐藏非酋成就，本小姐建议你今天原地封机保平安',
      '居然真能抽到 0 分……笨蛋，今天千万别碰抽卡也别立 flag 啦',
    ],
  },
  {
    min: 1, max: 15, label: '极凶',
    comments: [
      '这运气，今天还是老老实实稳着过吧',
      '今天运势偏低，凡事低调稳妥一点准没错',
      '手气有点背，抽卡什么的今天先忍一忍吧',
    ],
    tsundereComments: [
      '这运气，出门都不建议，老老实实窝着苟过今天吧',
      '啧，惨得本小姐都有点于心不忍了，今天凡事低调点准没错',
      '黑气都快溢出屏幕啦，抽卡什么的今天绝对别手痒',
    ],
  },
  {
    min: 16, max: 30, label: '凶',
    comments: [
      '有点小背，重要决定最好留到明天再拍板',
      '运气不太给面子，今天稳扎稳打比较划算',
      '今天手气一般，顺其自然别太较劲就好',
    ],
    tsundereComments: [
      '有点小背哦，重要决定最好留到明天再拍板',
      '运气不太给面子呢，今天专心摸鱼保命比较划算',
      '哼，看你这么倒霉，本小姐今天就不欺负你啦',
    ],
  },
  {
    min: 31, max: 45, label: '小凶',
    comments: [
      '稍微差了一点意思，稳扎稳打别搞冒险操作就行',
      '不算太惨但也别浪，平平安安过完今天就是胜利',
      '勉勉强强吧，记得多喝热水少跟概率较劲',
    ],
  },
  {
    min: 46, max: 60, label: '正常',
    comments: [
      '运气还行，干点正事吧',
      '四平八稳的一天，不好不坏全靠自己发挥',
      '中规中矩的分数，想做什么顺其自然就好',
    ],
  },
  {
    min: 61, max: 75, label: '吉',
    comments: [
      '手气挺顺的，今天可以试试平时没敢碰的小事',
      '还不错，顺风局记得趁热把计划推进一下',
      '运势挺稳的，说不定下午会有意外小惊喜',
    ],
    tsundereComments: [
      '手气挺顺的嘛，今天可以试试平时没敢碰的小事',
      '还不错哦，顺风局记得别光顾着摸鱼呀',
      '哼，运势挺稳的，说不定下午会有意外小惊喜呢',
    ],
  },
  {
    min: 76, max: 90, label: '大吉',
    comments: [
      '这手气很不错，拿去抽一发说不定真能出货',
      '今天欧气挺足的，适合放手去冲一波',
      '大吉开局！趁运气热乎赶紧把想做的事搞定吧',
    ],
    tsundereComments: [
      '哇哦，这手气拿去抽一发说不定真能出货呢',
      '今天欧气挺足的嘛，本小姐都稍微有点羡慕啦',
      '大吉开局！趁运气热乎赶紧把想做的事搞定吧',
    ],
  },
  {
    min: 91, max: 99, label: '欧皇',
    comments: [
      '欧气直接拉满了！今天手气实在太旺',
      '这分数简直是顺风顺水，今天干啥都有底气',
      '手气爆棚的一天，赶紧把拖延的事一口气解决掉吧',
    ],
    tsundereComments: [
      '离谱，欧气直接拉满了！分本小姐一半不过分吧？',
      '这分数简直是老天追着喂饭，今天干啥都顺风顺水啦',
      '哈——？凭什么你这么欧呀，赶紧去把拖延的事一口气解决掉',
    ],
  },
  {
    min: 100, max: 100, label: '天选欧皇',
    comments: [
      '100 分天选欧皇！！快截图留念，今天运气拉到最满了',
      '竟然真出了 100 分隐藏款！今天连风都在帮你',
    ],
    tsundereComments: [
      '100 分天选欧皇！！快截图留念，本小姐今天勉强认你当一次运气之神',
      '竟然真出了 100 分隐藏款！别愣着了，今天连风都在帮你的啦',
    ],
  },
];

function getToneStyle(config) {
  return config?.toneStyle === 'tsundere' ? 'tsundere' : 'neutral';
}

function getTierComments(tier, config) {
  if (getToneStyle(config) === 'tsundere' && Array.isArray(tier?.tsundereComments) && tier.tsundereComments.length > 0) {
    return tier.tsundereComments;
  }
  return tier?.comments || [];
}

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

function emptyStore(dateKey = getBeijingDateKey()) {
  return {
    version: 1,
    date: dateKey,
    updatedAt: Date.now(),
    users: Object.create(null),  // `${platform}:${userId}` -> { score, tier, comment, yi, ji, drawnAt }
    groups: Object.create(null), // sessionKey -> { entries: { [userId]: { id, name, score, joinedAt } }, kingId, kingScore }
    settledDuels: Object.create(null), // group-duel 同日幂等结算凭据（读写必须完整保留）
  };
}

function loadStore(todayKey = getBeijingDateKey()) {
  if (!fs.existsSync(STORE_FILE)) {
    return { ok: true, store: emptyStore(todayKey) };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return { ok: false, error: err?.message || 'STATE_READ_FAILED' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'STATE_INVALID_SHAPE' };
  }
  if (raw.date !== todayKey) {
    return { ok: true, store: emptyStore(todayKey) };
  }
  const store = emptyStore(todayKey);
  if (raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users)) {
    for (const [k, v] of Object.entries(raw.users)) {
      if (k && v && typeof v === 'object') store.users[k] = { ...v };
    }
  }
  if (raw.groups && typeof raw.groups === 'object' && !Array.isArray(raw.groups)) {
    for (const [sk, g] of Object.entries(raw.groups)) {
      if (!sk || !g || typeof g !== 'object') continue;
      const entries = Object.create(null);
      if (g.entries && typeof g.entries === 'object') {
        for (const [uid, rec] of Object.entries(g.entries)) {
          if (uid && rec && typeof rec === 'object') entries[String(uid)] = { ...rec, id: String(uid) };
        }
      }
      store.groups[sk] = {
        entries,
        kingId: g.kingId ? String(g.kingId) : '',
        kingScore: Number.isFinite(Number(g.kingScore)) ? Number(g.kingScore) : -9999,
      };
    }
  }
  if (raw.settledDuels && typeof raw.settledDuels === 'object' && !Array.isArray(raw.settledDuels)) {
    for (const [sid, rec] of Object.entries(raw.settledDuels)) {
      if (!sid || sid === '__proto__' || sid === 'constructor' || sid === 'prototype') continue;
      if (rec && typeof rec === 'object' && !Array.isArray(rec)) {
        store.settledDuels[sid] = { ...rec };
      }
    }
  }
  return { ok: true, store };
}

function buildResetStorePreservingSettlements(todayKey = getBeijingDateKey()) {
  const next = emptyStore(todayKey);
  const loaded = loadStore(todayKey);
  if (loaded.ok && loaded.store?.settledDuels && Object.keys(loaded.store.settledDuels).length > 0) {
    next.settledDuels = loaded.store.settledDuels;
  }
  return { store: next, rebuiltFromCorrupt: !loaded.ok };
}

function saveStore(store) {
  const payload = {
    version: 1,
    date: store.date,
    updatedAt: Date.now(),
    users: store.users,
    groups: store.groups,
    ...(store.settledDuels && typeof store.settledDuels === 'object' && Object.keys(store.settledDuels).length > 0
      ? { settledDuels: store.settledDuels }
      : {}),
  };
  fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
  const tmp = `${STORE_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(tmp, STORE_FILE);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

let lastValidBanStore = null;

function checkBanStoreActive(banStore, sessionKey, uid) {
  if (!banStore || typeof banStore !== 'object') return false;
  const now = Date.now();
  const active = (rec) => Boolean(rec && (!rec.expiresAt || Number(rec.expiresAt) <= 0 || Number(rec.expiresAt) > now));
  return active(banStore.groups?.[sessionKey]?.[uid]) || active(banStore.global?.[uid]);
}

function isUserBannedByGroupBan(sessionKey, userId, isOwner) {
  if (isOwner) return false;
  const uid = String(userId ?? '').trim();
  if (!uid) return false;
  let rawText;
  try {
    rawText = fs.readFileSync(BAN_STORE_FILE, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      lastValidBanStore = null;
      return false;
    }
    if (!lastValidBanStore) return true;
    return checkBanStoreActive(lastValidBanStore, sessionKey, uid);
  }
  try {
    const parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      lastValidBanStore = parsed;
      return checkBanStoreActive(parsed, sessionKey, uid);
    }
  } catch {
    // 封禁状态解析异常时回退历史有效快照；冷启动无快照时按 fail-closed 跳过
  }
  if (!lastValidBanStore) return true;
  return checkBanStoreActive(lastValidBanStore, sessionKey, uid);
}

function normalizeNamePriority(config) {
  const v = String(config?.namePriority || 'group_card').trim();
  if (v === 'remark' || v === 'group_card_then_remark' || v === 'group_card') return v;
  return 'group_card';
}

async function fetchLiveGroupMembers(getGroupMembers) {
  if (typeof getGroupMembers !== 'function') return [];
  try {
    const list = await getGroupMembers();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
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

function resolveDisplayName(sessionKey, userId, config = null, senderName = '') {
  const uid = String(userId ?? '').trim();
  if (!uid) return '匿名群友';
  const currentSender = senderName ? { userId: uid, name: senderName } : null;
  const members = collectKnownMembers(sessionKey, config, currentSender);
  return members.get(uid)?.primaryName || uid;
}

function parseListSetting(raw, fallbackList) {
  const text = String(raw || '').trim();
  if (!text) return [...fallbackList];
  const items = [...new Set(
    text
      .split(/[\r\n,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )];
  return items.length > 0 ? items : [...fallbackList];
}

function normalizeTriggerText(rawText) {
  let s = String(rawText || '').trim();
  // 去掉开头的 @机器人名（可能多个或带空格）
  while (/^@[^\s]+\s*/.test(s)) {
    const rest = s.replace(/^@[^\s]+\s*/, '').trim();
    if (!rest) break;
    s = rest;
  }
  // 去掉可选斜杠前缀
  if (s.startsWith('/')) s = s.slice(1).trim();
  return s.toLowerCase();
}

function getTierForScore(score) {
  for (const t of TIERS) {
    if (score >= t.min && score <= t.max) return t;
  }
  return TIERS[4];
}

function findTierIndexByScore(score) {
  for (let i = 0; i < TIERS.length; i += 1) {
    if (score >= TIERS[i].min && score <= TIERS[i].max) return i;
  }
  return 4;
}

function findTierIndexByComment(comment) {
  if (!comment) return -1;
  for (let i = 0; i < TIERS.length; i += 1) {
    if (TIERS[i].comments.includes(comment) || (Array.isArray(TIERS[i].tsundereComments) && TIERS[i].tsundereComments.includes(comment))) return i;
  }
  return -1;
}

function pickOne(list) {
  return list[crypto.randomInt(0, list.length)];
}

function resolveDisplayComment(rec, displayTier, config) {
  const score = Number(rec.score) || 0;
  const tone = getToneStyle(config);
  const isTsundere = tone === 'tsundere';
  const tierComments = getTierComments(displayTier, config);
  if (rec.comment && Number.isFinite(Number(rec.commentScore)) && Number(rec.commentScore) === score && rec.commentTone === tone) {
    return rec.comment;
  }

  const curIdx = findTierIndexByScore(score);
  const hasBase = Number.isFinite(Number(rec.baseScore));
  const baseScore = hasBase ? Number(rec.baseScore) : null;
  const delta = hasBase ? (score - baseScore) : (Number(rec.duelDelta) || 0);
  const origIdx = hasBase ? findTierIndexByScore(baseScore) : findTierIndexByComment(rec.comment);
  const tierDiff = origIdx >= 0 ? (curIdx - origIdx) : 0;

  if (delta === 0 && tierComments.includes(rec.comment)) {
    return rec.comment;
  }

  // 大幅上涨（净涨 >= 20 分且至少跨档，或旧数据上跨 >= 2 档）
  if ((delta >= 20 && (tierDiff >= 1 || origIdx < 0)) || (!hasBase && tierDiff >= 2)) {
    const gainTag = hasBase ? `（原 ${baseScore} → ${score}）` : '';
    const deltaTag = delta > 0 ? `+${delta}` : '';
    if (score >= 100) {
      return pickOne([
        `100 分天选欧皇竟是靠在轮盘桌上硬生生抢出来的${gainTag}？！这实力也是没谁了`,
        `好家伙，硬生生把运势抢到了 100 分天选欧皇${gainTag}！别人靠天吃饭，你全靠实力说话`,
      ]);
    }
    if (score >= 76) {
      return pickOne(hasBase ? [
        isTsundere
          ? `从 ${baseScore} 分一路反杀到 ${score} 分（${deltaTag}）！靠手艺抢来的欧气也是欧气，本小姐姑且承认你今天手热啦`
          : `从 ${baseScore} 分一路反杀到 ${score} 分（${deltaTag}）！靠实力赢来的欧气也是欧气，今天手气真热`,
        `硬生生从 ${baseScore} 分抢成了 ${score} 分（${deltaTag}）的高分，今天群里的欧气怕不是全被你收走了`,
      ] : [
        isTsundere
          ? `靠在轮盘桌上硬生生抢到了 ${score} 分！靠手艺赢来的欧气也是欧气，本小姐姑且承认你今天手热啦`
          : `靠在轮盘桌上硬生生赢到了 ${score} 分！靠实力打出来的欧气也是欧气，今天手气真热`,
        `这 ${score} 分看着就不像单靠抽出来的，怕不是在轮盘桌上把群友的欧气都收走了吧`,
      ]);
    }
    return pickOne(hasBase ? [
      `本来今天手气也就 ${baseScore} 分，硬是靠轮盘桌一路反杀到了 ${score} 分（${deltaTag}），逆天改命成功`,
      `从 ${baseScore} 分一路抢回 ${score} 分（${deltaTag}），虽然离欧皇还差口气，但硬气程度拉满了`,
    ] : [
      `这运势明显是在轮盘桌上赢回来的，一路涨到 ${score} 分，逆天改命成功`,
      `靠实力把运气硬拽到了 ${score} 分，虽然离欧皇还差口气，但硬气程度拉满了`,
    ]);
  }

  // 大幅下跌（净跌 <= -20 分且至少跨档，或旧数据下跨 >= 2 档）
  if ((delta <= -20 && (tierDiff <= -1 || origIdx < 0)) || (!hasBase && tierDiff <= -2)) {
    const deltaTag = delta < 0 ? `${delta}` : '';
    if (score < 0) {
      if (hasBase && baseScore >= 50) {
        return pickOne([
          isTsundere
            ? `离谱！原本好好的 ${baseScore} 分居然能在轮盘桌上输成 ${score} 分负债，这反向操作本小姐都看呆了`
            : `原本好好的 ${baseScore} 分居然在轮盘桌上输成了 ${score} 分负债，这波反转实在太狠了`,
          `从 ${baseScore} 分一路暴跌成 ${score} 分欠债（${deltaTag}）……看来还是得见好就收呀`,
        ]);
      }
      return pickOne(hasBase ? [
        `从 ${baseScore} 分一路输成了 ${score} 分负债（${deltaTag}），赶紧找机会翻盘还债吧`,
        isTsundere
          ? `本来还有 ${baseScore} 分打底，结果全交在轮盘桌上了（现 ${score} 分），惨得本小姐都不忍心嘲笑啦`
          : `本来还有 ${baseScore} 分打底，结果全交在轮盘桌上了（现 ${score} 分），下次记得稳一点`,
      ] : tierComments);
    }
    if (score <= 15) {
      return pickOne(hasBase ? [
        isTsundere
          ? `本来好端端的 ${baseScore} 分，硬生生在轮盘桌上输到只剩 ${score} 分（${deltaTag}）……笨蛋，早说过见好就收啦`
          : `本来好端端的 ${baseScore} 分，在轮盘桌上输到只剩 ${score} 分（${deltaTag}），下次记得见好就收`,
        `从 ${baseScore} 分暴跌到 ${score} 分（${deltaTag}），辛辛苦苦抽出来的运势全给别人做嫁衣了`,
      ] : [
        isTsundere
          ? `好端端的运势硬是在轮盘桌上输到只剩 ${score} 分……笨蛋，早说过见好就收啦`
          : `好端端的运势在轮盘桌上输到只剩 ${score} 分，下次记得见好就收`,
        `这 ${score} 分一看就是在赌桌上翻车跌下来的，辛辛苦苦抽的运势全给别人做嫁衣了`,
      ]);
    }
    return pickOne(hasBase ? [
      `从 ${baseScore} 分一路跌到 ${score} 分（${deltaTag}），在轮盘桌上交了不少学费`,
      `本来手气还行（${baseScore} 分），结果输掉了 ${Math.abs(delta)} 分，剩下的 ${score} 分省着点花吧`,
    ] : [
      `好端端的运势在轮盘桌上大缩水到 ${score} 分，今天交了不少学费`,
      `这波跳水有点狠，运势跌到 ${score} 分了，剩下的分省着点花吧`,
    ]);
  }

  if (tierComments.includes(rec.comment)) return rec.comment;
  return pickOne(tierComments);
}

function pickRandomDistinct(pool, count) {
  const arr = [...pool];
  const n = Math.min(arr.length, Math.max(0, count));
  for (let i = 0; i < n; i += 1) {
    const j = i + crypto.randomInt(0, arr.length - i);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, n);
}

function drawFortune(config) {
  const score = crypto.randomInt(0, 101); // 0..100 均匀随机
  const tier = getTierForScore(score);
  const tone = getToneStyle(config);
  const tierComments = getTierComments(tier, config);
  const comment = tierComments[crypto.randomInt(0, tierComments.length)];
  const candidates = parseListSetting(config?.candidates, DEFAULT_CANDIDATES);
  const itemCount = Math.max(1, Math.min(6, Math.round(Number(config?.itemsPerGroup) || 3)));
  const pool = candidates.length >= itemCount * 2 ? candidates : DEFAULT_CANDIDATES;
  const picked = pickRandomDistinct(pool, itemCount * 2);
  return {
    score,
    baseScore: score,
    tier: tier.label,
    comment,
    commentScore: score,
    commentTone: tone,
    yi: picked.slice(0, itemCount),
    ji: picked.slice(itemCount, itemCount * 2),
    drawnAt: Date.now(),
  };
}

function pickRankTailComment(kingScore, count, config) {
  if (getToneStyle(config) === 'tsundere') {
    if (kingScore === 100) {
      return '竟然真有人拉满 100 分，今天这榜首本小姐服气啦';
    }
    if (kingScore >= 90) {
      return `${kingScore} 分直接把榜首焊死了嘛，其他人怕是只能抢倒霉蛋位置啦`;
    }
    if (kingScore >= 70) {
      return `${kingScore} 就把榜首抢走了，本小姐的椅子都还没捂热呢哼`;
    }
    if (kingScore >= 50) {
      return count <= 2
        ? `才 ${count} 个人测过，${kingScore} 分就能当老大，群里其他人快出来挑战呀`
        : `${kingScore} 分居然也能稳坐第一，今天全群手气都挺佛系嘛`;
    }
    if (kingScore < 0) {
      return `全群最高分居然都是负数（${kingScore}）……你们今天到底打了多少把轮盘呀`;
    }
    return `最高分才 ${kingScore}……今天全群是被非酋结界笼罩了吗`;
  }
  if (kingScore === 100) {
    return '100 分满格登顶，今天的运气王实至名归';
  }
  if (kingScore >= 90) {
    return `${kingScore} 分稳居榜首，今天的手气相当亮眼`;
  }
  if (kingScore >= 70) {
    return `${kingScore} 分暂居今日榜首，手气相当不错`;
  }
  if (kingScore >= 50) {
    return count <= 2
      ? `目前只有 ${count} 人测过，${kingScore} 分暂列第一，欢迎群友继续挑战`
      : `${kingScore} 分暂居第一，今天大家手气整体比较平稳`;
  }
  if (kingScore < 0) {
    return `当前最高分为负数（${kingScore}），看来大家今天轮盘局打得挺激烈`;
  }
  return `当前最高分 ${kingScore}，今天整体手气偏低`;
}

function handleLuckDraw({ sessionKey, kind, userId, senderName, config }) {
  const today = getBeijingDateKey();
  const loaded = loadStore(today);
  if (!loaded.ok) {
    return { reply: '⚠️ 今日人品存储文件暂时无法读取，为避免覆盖当天记录本次未写入，请稍后再试', historySummary: '' };
  }
  const store = loaded.store;
  const platform = detectPlatform(sessionKey);
  const uid = String(userId ?? '').trim();
  const rawKey = `${platform}:${uid}`;
  const userKey = resolveCanonicalUserKey(sessionKey, uid, config);

  let rec = store.users[userKey];
  let mergedAliases = false;
  for (const candidateKey of Object.keys(store.users)) {
    if (candidateKey === userKey) continue;
    if (candidateKey === rawKey || resolveCanonicalKeyForStoreKey(candidateKey, config) === userKey) {
      if (!rec && store.users[candidateKey]) {
        rec = store.users[candidateKey];
        store.users[userKey] = rec;
      }
      delete store.users[candidateKey];
      mergedAliases = true;
    }
  }
  const isRepeat = Boolean(rec);
  if (!rec) {
    rec = drawFortune(config);
    store.users[userKey] = rec;
  }

  if (mergedAliases && rec) {
    for (const [grpSessionKey, otherGrp] of Object.entries(store.groups)) {
      if (grpSessionKey === sessionKey || !otherGrp?.entries) continue;
      let otherChanged = false;
      for (const [entryId, entry] of Object.entries(otherGrp.entries)) {
        if (resolveCanonicalUserKey(grpSessionKey, entryId, config) === userKey && Number(entry.score) !== Number(rec.score)) {
          entry.score = rec.score;
          otherChanged = true;
        }
      }
      if (otherChanged) recalcGroupKing(otherGrp);
    }
  }

  let kingNotice = '';
  let isQuerierNewKing = false;
  const showKingNotice = config?.announceKingChange !== false;

  if (kind === 'group') {
    let grp = store.groups[sessionKey];
    if (!grp) {
      grp = { entries: Object.create(null), kingId: '', kingScore: -9999 };
      store.groups[sessionKey] = grp;
    }
    const displayName = resolveDisplayName(sessionKey, uid, config, senderName);
    const hadEntries = Object.keys(grp.entries).length > 0;
    const prevKingId = grp.kingId;
    const alreadyInGroup = Boolean(grp.entries[uid]);
    let groupChanged = false;

    if (mergedAliases) {
      for (const [entryId, entry] of Object.entries(grp.entries)) {
        if (entryId === uid) continue;
        if (resolveCanonicalUserKey(sessionKey, entryId, config) === userKey && Number(entry.score) !== Number(rec.score)) {
          entry.score = rec.score;
          groupChanged = true;
        }
      }
    }

    if (!alreadyInGroup) {
      grp.entries[uid] = {
        id: uid,
        name: displayName,
        score: rec.score,
        joinedAt: Date.now(),
      };
      groupChanged = true;
    } else {
      if (displayName && displayName !== uid && grp.entries[uid].name !== displayName) {
        grp.entries[uid].name = displayName;
      }
      if (Number(grp.entries[uid].score) !== Number(rec.score)) {
        grp.entries[uid].score = rec.score;
        groupChanged = true;
      }
    }

    if (groupChanged) {
      recalcGroupKing(grp);
      if (grp.kingId && grp.kingId !== prevKingId) {
        isQuerierNewKing = (grp.kingId === uid);
        if (showKingNotice) {
          const newKingName = grp.entries[grp.kingId]?.name || grp.kingId;
          if (hadEntries && prevKingId) {
            kingNotice = `👑 运气王换人了：[${newKingName}] (${grp.kingScore})`;
          } else {
            kingNotice = `👑 暂居本群运气王：[${newKingName}] (${grp.kingScore})`;
          }
        }
      }
    }
  }

  const displayTier = getTierForScore(rec.score);
  const displayComment = resolveDisplayComment(rec, displayTier, config);
  rec.tier = displayTier.label;
  rec.comment = displayComment;
  rec.commentScore = rec.score;
  rec.commentTone = getToneStyle(config);

  try {
    saveStore(store);
  } catch {
    return { reply: '⚠️ 今日人品存储写入失败，请稍后再试', historySummary: '' };
  }

  const lines = [
    `今日你的幸运指数${rec.score < 0 ? '已跌至' : '高达'}[${rec.score}]（${displayTier.label}）！`,
    displayComment,
    '',
    `[宜]${rec.yi.join('、')}`,
    `[忌]${rec.ji.join('、')}`,
  ];
  if (isRepeat && config?.showRepeatHint !== false) {
    const hasChangedBase = Number.isFinite(Number(rec.baseScore)) && Number(rec.baseScore) !== rec.score;
    const repeatHint = rec.score < 0
      ? '（当前处于人品负债中，赢下恶魔轮盘可触发翻盘回血哦）'
      : (hasChangedBase
        ? `（今天最初抽的是 ${rec.baseScore} 分，当前为决斗结算后的最新分数哦）`
        : '（今天测过啦，还是这个数哦）');
    lines.push('', repeatHint);
  }
  if (kingNotice) {
    lines.push('', kingNotice);
  }
  const kingSuffix = (kingNotice && isQuerierNewKing) ? '，登顶本群运气王' : '';
  const summary = `今日人品：${rec.score}（${displayTier.label}），宜${rec.yi.join('、')}，忌${rec.ji.join('、')}${kingSuffix}`;
  return { reply: lines.join('\n'), historySummary: summary };
}

async function handleRankBoard({ sessionKey, kind, userId, config, getGroupMembers }) {
  const today = getBeijingDateKey();
  const loaded = loadStore(today);
  if (!loaded.ok) {
    return { reply: '⚠️ 今日人品存储文件暂时无法读取，请稍后再试', historySummary: '' };
  }
  const store = loaded.store;

  if (kind !== 'group') {
    const rec = store.users[resolveCanonicalUserKey(sessionKey, userId, config)];
    return {
      reply: rec
        ? `排行榜只在群聊里统计哦，你今天的人品是 [${rec.score}]（${rec.tier}）`
        : '排行榜只在群聊里统计哦，发「人品」可以先测测你今天的运势',
      historySummary: '',
    };
  }

  const grp = store.groups[sessionKey];
  const list = Object.values(grp?.entries || {});
  if (list.length === 0) {
    return {
      reply: '今天本群还没人测过人品呢，发个「人品」抢头香吧',
      historySummary: '',
    };
  }

  // 刷新最新昵称（优先结合 #222 只读群成员名片列表）
  const liveMembers = await fetchLiveGroupMembers(getGroupMembers);
  const members = collectKnownMembers(sessionKey, config, null, liveMembers);
  for (const item of list) {
    const fresh = members.get(item.id)?.primaryName;
    if (fresh) item.name = fresh;
  }

  list.sort((a, b) => (b.score - a.score) || ((a.joinedAt || 0) - (b.joinedAt || 0)));

  const lines = [`📊 今日人品榜 (${list.length} 人)`];
  const lastIdx = list.length - 1;
  const maxShown = 10;
  const truncated = list.length > maxShown + 1;
  const upperEnd = truncated ? maxShown : list.length;

  for (let i = 0; i < upperEnd; i += 1) {
    const item = list[i];
    const name = item.name || item.id;
    if (i === 0) {
      lines.push(`🏆 ${name} ${item.score}`);
    } else if (!truncated && i === lastIdx && list.length >= 2) {
      lines.push(`💀 ${name} ${item.score}`);
    } else {
      lines.push(`${i + 1}. ${name} ${item.score}`);
    }
  }
  if (truncated) {
    lines.push(`…（省略中间 ${list.length - maxShown - 1} 人）`);
    const last = list[lastIdx];
    lines.push(`💀 ${last.name || last.id} ${last.score}`);
  }

  const king = list[0];
  lines.push('');
  lines.push(`👑 运气王：${king.name || king.id} (${king.score})`);
  if (list.length >= 2) {
    const unlucky = list[lastIdx];
    const debtTag = unlucky.score < 0 ? '（负债中）' : '';
    lines.push(`💀 倒霉蛋${debtTag}：${unlucky.name || unlucky.id} (${unlucky.score})`);
  }

  if (config?.showBoardTail !== false) {
    lines.push('');
    lines.push(pickRankTailComment(king.score, list.length, config));
  }
  const kingPart = `运气王 ${king.name || king.id}(${king.score})`;
  const unluckyPart = list.length >= 2
    ? `，倒霉蛋 ${list[lastIdx].name || list[lastIdx].id}(${list[lastIdx].score})`
    : '';
  return {
    reply: lines.join('\n'),
    historySummary: `本群今日人品榜（${list.length}人）：${kingPart}${unluckyPart}`,
  };
}

function resolveMemberIdForReset(rawToken, sessionKey, store, config = null) {
  const cleaned = String(rawToken || '').trim().replace(/^@/, '').trim();
  if (!cleaned) return { ok: false, error: '目标为空' };
  if (/^\d{5,20}$/.test(cleaned) || /^wxid_[a-zA-Z0-9_-]+$/.test(cleaned)) {
    return { ok: true, id: cleaned };
  }
  const members = collectKnownMembers(sessionKey, config);
  const pool = new Map();
  for (const [id, rec] of members.entries()) {
    pool.set(id, { id, names: new Set(rec.names), primaryName: rec.primaryName, inCurrentSession: rec.inCurrentSession });
  }
  for (const item of Object.values(store.groups?.[sessionKey]?.entries || {})) {
    let rec = pool.get(item.id);
    if (!rec) {
      rec = { id: item.id, names: new Set(), primaryName: item.name || '', inCurrentSession: true };
      pool.set(item.id, rec);
    } else {
      rec.inCurrentSession = true;
    }
    if (item.name) rec.names.add(item.name);
  }
  const lower = cleaned.toLowerCase();
  const exact = [];
  const partial = [];
  for (const rec of pool.values()) {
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
  const pick = (arr) => {
    if (arr.length <= 1) return arr;
    const cur = arr.filter((x) => x.inCurrentSession);
    return cur.length > 0 ? cur : arr;
  };
  const hits = exact.length > 0 ? pick(exact) : pick(partial);
  if (hits.length === 1) return { ok: true, id: hits[0].id, name: hits[0].primaryName };
  if (hits.length > 1) {
    return { ok: false, error: `「${cleaned}」匹配到多位成员，请改用精确 QQ 号` };
  }
  return { ok: false, error: `找不到成员「${cleaned}」，请直接传 QQ 号` };
}

function recalcGroupKing(grp) {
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

export default {
  id: 'daily-luck',
  name: '今日人品',
  capsuleLabel: '今日人品',
  version: '1.4.1',
  description: '0-Token 秒回今日人品（0~100 均匀随机 + 宜/忌 + 运气王换人播报 + 今日人品榜，支持负分负债显示），每日北京时间 0 点重置。',
  author: 'evencyan',
  license: 'MIT',
  homepage: '',
  module: 'daily',
  tags: ['娱乐', '签到', '人品', '排行榜'],
  menuGroup: '娱乐互动',
  menuAliases: ['今日人品', '人品', '运气', '运气榜', '人品榜', 'jrrp'],
  menuCommands: [
    { cmd: '人品', usage: '人品 / jrrp', desc: '抽取今日 0~100 幸运指数与宜忌（北京时间 0 点重置）', scope: 'all' },
    { cmd: '运气榜', usage: '运气榜 / 人品榜', desc: '查看本群今日人品排行与运气王', scope: 'group' },
    { cmd: '/luck reset', usage: '/luck reset [@某人 | all]', desc: '重置本群 / 指定成员 / 全部今日人品记录', scope: 'all', ownerOnly: true },
  ],
  settings: [
    {
      key: 'luckTriggers',
      label: '测人品触发词',
      type: 'text',
      default: DEFAULT_LUCK_TRIGGERS.join(', '),
      description: '逗号分隔，支持直接发或带 @机器人 / 斜杠前缀触发（精准匹配防误触）。',
    },
    {
      key: 'rankTriggers',
      label: '查榜单触发词',
      type: 'text',
      default: DEFAULT_RANK_TRIGGERS.join(', '),
      description: '逗号分隔，群聊中查看今日人品榜的触发词。',
    },
    {
      key: 'itemsPerGroup',
      label: '宜 / 忌各抽取条数',
      type: 'number',
      default: 3,
      min: 1,
      max: 6,
      step: 1,
      description: '每次结果中 [宜] 和 [忌] 各自抽取的词条数（保证互不重复）。',
    },
    {
      key: 'candidates',
      label: '宜 / 忌候选词库',
      type: 'textarea',
      default: DEFAULT_CANDIDATES.join('、'),
      description: '用顿号、逗号或换行分隔，可随时自由增删整活词条（建议至少保留 10 个词）。',
    },
    {
      key: 'announceKingChange',
      label: '播报「运气王换人」提示',
      type: 'boolean',
      default: true,
      description: '群里有人抽到更高分刷新榜首时，在结果末尾追加 👑 运气王换人提示。',
    },
    {
      key: 'toneStyle',
      label: '文案风格',
      type: 'select',
      default: 'neutral',
      options: [
        { value: 'neutral', label: '中性普适（默认，不绑定特定角色人设）' },
        { value: 'tsundere', label: '傲娇人设（保留「本小姐」等经典吐槽口癖）' },
      ],
      description: '控制测人品评语与运气榜末尾点评的措辞风格；默认使用普适文案，适配任意角色卡。',
    },
    {
      key: 'showBoardTail',
      label: '榜单末尾附带点评语',
      type: 'boolean',
      default: true,
    },
    {
      key: 'showRepeatHint',
      label: '当日重复查询显示轻提示',
      type: 'boolean',
      default: true,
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
      description: '控制榜单和播报中显示成员名字的优先级；默认不读取机器人好友备注，避免在群聊暴露私密备注名。',
    },
    {
      key: 'syncCrossPlatformIdentity',
      label: '跨平台（QQ ↔ 微信）同步同人今日人品',
      type: 'boolean',
      default: true,
      description: '读取控制台的主人双端绑定、identityLinks 与联动群 memberAliases，让同一人在 QQ 与微信共享当天同一份人品分。',
    },
  ],

  commands: {
    '/人品': async (ctx) => {
      if (isUserBannedByGroupBan(ctx.sessionKey, ctx.userId, ctx.isOwner)) return { handled: true, reply: '' };
      const res = handleLuckDraw(ctx);
      return { handled: true, reply: res.reply, recordToHistory: true, historySummary: res.historySummary };
    },
    '/jrrp': async (ctx) => {
      if (isUserBannedByGroupBan(ctx.sessionKey, ctx.userId, ctx.isOwner)) return { handled: true, reply: '' };
      const res = handleLuckDraw(ctx);
      return { handled: true, reply: res.reply, recordToHistory: true, historySummary: res.historySummary };
    },
    '/运气榜': async (ctx) => {
      if (isUserBannedByGroupBan(ctx.sessionKey, ctx.userId, ctx.isOwner)) return { handled: true, reply: '' };
      const res = await handleRankBoard(ctx);
      return res.historySummary
        ? { handled: true, reply: res.reply, recordToHistory: true, historySummary: res.historySummary }
        : { handled: true, reply: res.reply };
    },
    '/人品榜': async (ctx) => {
      if (isUserBannedByGroupBan(ctx.sessionKey, ctx.userId, ctx.isOwner)) return { handled: true, reply: '' };
      const res = await handleRankBoard(ctx);
      return res.historySummary
        ? { handled: true, reply: res.reply, recordToHistory: true, historySummary: res.historySummary }
        : { handled: true, reply: res.reply };
    },
    '/luck': async ({ sessionKey, kind, isOwner, argsText, config }) => {
      if (!isOwner) return { handled: true, reply: '' };
      const tokens = String(argsText || '').trim().split(/\s+/).filter(Boolean);
      const sub = (tokens[0] || '').toLowerCase();
      if (sub !== 'reset') {
        return {
          handled: true,
          reply: [
            '管理员指令：',
            '• /luck reset（重置今天本群榜单与成员锁定）',
            '• /luck reset @某人 或 /luck reset QQ号（只重置该成员今日人品）',
            '• /luck reset all（清空今天全部记录）',
          ].join('\n'),
        };
      }
      const today = getBeijingDateKey();
      const platform = detectPlatform(sessionKey);
      const target = tokens[1] || '';

      if (/^(?:all|全部)$/i.test(target)) {
        const { store: nextStore, rebuiltFromCorrupt } = buildResetStorePreservingSettlements(today);
        saveStore(nextStore);
        return {
          handled: true,
          reply: rebuiltFromCorrupt
            ? `✅ 已强制重建今日（${today}）人品与榜单存档`
            : `✅ 已重置今日（${today}）全部人品与榜单记录`,
        };
      }

      const loaded = loadStore(today);
      if (!loaded.ok) {
        return { handled: true, reply: '⚠️ 今日人品存储文件暂时无法读取，请稍后重试或使用 /luck reset all 强制重建' };
      }
      const store = loaded.store;

      if (!target) {
        if (kind === 'group') {
          const grp = store.groups[sessionKey];
          const memberIds = Object.keys(grp?.entries || {});
          const targetCanonKeys = new Set();
          const targetRawKeys = new Set();
          for (const uid of memberIds) {
            const canonKey = resolveCanonicalUserKey(sessionKey, uid, config);
            const rawKey = `${platform}:${uid}`;
            targetCanonKeys.add(canonKey);
            targetRawKeys.add(rawKey);
            delete store.users[canonKey];
            delete store.users[rawKey];
          }
          for (const storeKey of Object.keys(store.users)) {
            if (targetRawKeys.has(storeKey) || targetCanonKeys.has(resolveCanonicalKeyForStoreKey(storeKey, config))) {
              delete store.users[storeKey];
            }
          }
          for (const [otherSk, otherGrp] of Object.entries(store.groups)) {
            if (otherSk === sessionKey || !otherGrp?.entries) continue;
            const otherPlatform = detectPlatform(otherSk);
            let changed = false;
            for (const otherUid of Object.keys(otherGrp.entries)) {
              const otherCanon = resolveCanonicalUserKey(otherSk, otherUid, config);
              const otherRaw = `${otherPlatform}:${otherUid}`;
              if (targetCanonKeys.has(otherCanon) || targetRawKeys.has(otherRaw)) {
                delete otherGrp.entries[otherUid];
                delete store.users[otherRaw];
                changed = true;
              }
            }
            if (changed) recalcGroupKing(otherGrp);
          }
          delete store.groups[sessionKey];
          saveStore(store);
          return { handled: true, reply: `✅ 已重置本群今日人品榜及 ${memberIds.length} 位成员的抽签记录` };
        }
        store.users = Object.create(null);
        store.groups = Object.create(null);
        saveStore(store);
        return { handled: true, reply: '✅ 已重置今日全部个人人品与群榜记录' };
      }

      const resolved = resolveMemberIdForReset(target, sessionKey, store, config);
      if (!resolved.ok) return { handled: true, reply: `⚠️ ${resolved.error}` };
      const uid = resolved.id;
      const canonKey = resolveCanonicalUserKey(sessionKey, uid, config);
      const rawKey = `${platform}:${uid}`;
      let existedUser = false;
      for (const storeKey of Object.keys(store.users)) {
        if (storeKey === canonKey || storeKey === rawKey || resolveCanonicalKeyForStoreKey(storeKey, config) === canonKey) {
          delete store.users[storeKey];
          existedUser = true;
        }
      }
      let removedFromGroups = 0;
      for (const [grpSk, grp] of Object.entries(store.groups)) {
        if (!grp?.entries) continue;
        const grpPlatform = detectPlatform(grpSk);
        let removedInGroup = false;
        for (const entryUid of Object.keys(grp.entries)) {
          const entryCanon = resolveCanonicalUserKey(grpSk, entryUid, config);
          const entryRaw = `${grpPlatform}:${entryUid}`;
          if (entryCanon === canonKey || entryRaw === rawKey) {
            delete grp.entries[entryUid];
            if (store.users[entryRaw]) {
              delete store.users[entryRaw];
              existedUser = true;
            }
            removedInGroup = true;
          }
        }
        if (removedInGroup) {
          recalcGroupKing(grp);
          removedFromGroups += 1;
        }
      }
      saveStore(store);
      const label = resolved.name ? `${resolved.name}(${uid})` : uid;
      if (!existedUser && removedFromGroups === 0) {
        return { handled: true, reply: `ℹ️ ${label} 今天还没测过人品哦` };
      }
      return { handled: true, reply: `✅ 已重置 ${label} 今日人品，可以重新抽一次啦` };
    },
  },

  hooks: {
    onMessage: async ({ sessionKey, kind, userId, senderName, isOwner, text, config, getGroupMembers }) => {
      if (isUserBannedByGroupBan(sessionKey, userId, isOwner)) {
        return { block: false };
      }
      const norm = normalizeTriggerText(text);
      if (!norm) return { block: false };

      const luckTriggers = parseListSetting(config?.luckTriggers, DEFAULT_LUCK_TRIGGERS).map((s) => s.toLowerCase());
      if (luckTriggers.includes(norm)) {
        const res = handleLuckDraw({ sessionKey, kind, userId, senderName, config });
        return {
          block: true,
          reply: res.reply,
          recordToHistory: true,
          historySummary: res.historySummary,
        };
      }

      const rankTriggers = parseListSetting(config?.rankTriggers, DEFAULT_RANK_TRIGGERS).map((s) => s.toLowerCase());
      if (rankTriggers.includes(norm)) {
        const res = await handleRankBoard({ sessionKey, kind, userId, config, getGroupMembers });
        return res.historySummary
          ? { block: true, reply: res.reply, recordToHistory: true, historySummary: res.historySummary }
          : { block: true, reply: res.reply };
      }

      return { block: false };
    },
  },

  actions: {
    viewToday: {
      label: '查看今日人品与榜单',
      description: '查看北京时间今日已抽签成员与各群排行榜',
      run: async () => {
        const today = getBeijingDateKey();
        const loaded = loadStore(today);
        if (!loaded.ok) {
          return { error: '⚠️ 今日人品存储文件暂时无法读取，请稍后再试' };
        }
        const store = loaded.store;
        return {
          date: today,
          storeFile: STORE_FILE,
          userCount: Object.keys(store.users).length,
          groupCount: Object.keys(store.groups).length,
          groups: store.groups,
          users: store.users,
        };
      },
    },
    resetToday: {
      label: '重置今日全部记录',
      description: '清空今日所有成员人品锁定与各群排行榜',
      run: async () => {
        const today = getBeijingDateKey();
        const { store: nextStore, rebuiltFromCorrupt } = buildResetStorePreservingSettlements(today);
        saveStore(nextStore);
        return { reset: true, date: today, rebuiltFromCorrupt };
      },
    },
  },
};
