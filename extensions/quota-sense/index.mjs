import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveDataDir() {
  const envDir = String(process.env.QQ_CAT_DATA_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  return path.join(os.homedir(), '.gemini', 'agy-hakimipara');
}

export const STATE_DIR = path.join(resolveDataDir(), 'state', 'quota-sense');
export const SNAPSHOT_FILE = path.join(STATE_DIR, 'snapshot.json');
export const REFRESH_REQ_FILE = path.join(STATE_DIR, 'refresh.req');

const recentAskedBySession = new Map();
const FOLLOWUP_WINDOW_MS = 180_000;

export function readQuotaSnapshot() {
  try {
    if (!fs.existsSync(SNAPSHOT_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    if (!Number.isFinite(raw.fiveHourPct) || !Number.isFinite(raw.weeklyPct)) return null;
    return raw;
  } catch {
    return null;
  }
}

export function requestQuotaRefresh() {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(REFRESH_REQ_FILE, String(Date.now()), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function formatRelativeRemaining(isoStr, now = Date.now()) {
  const target = Date.parse(isoStr || '');
  if (!Number.isFinite(target)) return '';
  const diffMin = Math.max(1, Math.round((target - now) / 60_000));
  if (diffMin < 60) return `约 ${diffMin} 分钟后`;
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hrs < 24) return mins > 0 ? `约 ${hrs} 小时 ${mins} 分钟后` : `约 ${hrs} 小时后`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `约 ${days} 天 ${remHrs} 小时后` : `约 ${days} 天后`;
}

export function isAskingAboutQuota(text, sessionKey, now = Date.now()) {
  const raw = String(text || '').slice(-320);
  const s = raw.replace(/[\s，。！？、?!~～,.:：;；"'“”‘’()（）【】\[\]]/g, '').toLowerCase();
  if (!s) return false;

  // 排除无关的日常金融/手机流量话题（除非同时提到了猫猫或模型关键词）
  const hasBotOrModelWord = /基米|金米|猫猫|小猫|氦基咪|猫粮|gemini|token|agy|antigravity|你的额度|剩多少额度/.test(s);
  if (!hasBotOrModelWord && /信用卡|银行卡|贷款|花呗|借呗|房贷|转账|手机流量|网盘|提现|退款/.test(s)) {
    return false;
  }

  const directSubject = /额度|配额|限额|用量|余量|剩余量|quota|token|点数|猫粮|体力|精力|电量/.test(s);
  const directQuery = /多少|还有|还剩|剩下|剩余|查|看|够|几成|几时|几点|多久|时候|何时|用完|用光|耗尽|恢复|重置|回满|刷新|用掉|耗了|怎么样|没了|百分之|报一下|撑得住|撑住/.test(s);
  const staminaAsk = /(基米|金米|猫猫|小猫|氦基咪|你).{0,10}(撑住|撑得住|累不累|困不困|还能聊多久|还能说多久|还能回几句|还有力气吗)/.test(s)
    || /还能(聊|说|回|水)(多久|多少|几句)/.test(s);

  const lastAt = recentAskedBySession.get(sessionKey) || 0;
  const isFollowUp = (now - lastAt < FOLLOWUP_WINDOW_MS)
    && /(什么时候|多久|几时|几点|何时|回满|恢复|重置|刷新|补满|本周|这周|周额度|五小时|5小时|还剩多少|那你呢)/.test(s);

  for (const [k, t] of recentAskedBySession) {
    if (now - t >= FOLLOWUP_WINDOW_MS) recentAskedBySession.delete(k);
  }

  if ((directSubject && directQuery) || staminaAsk || isFollowUp || /^\/?(额度|查额度|剩余额度|quota|usage)$/.test(s)) {
    recentAskedBySession.set(sessionKey, now);
    return true;
  }
  return false;
}

function clampThreshold(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function normalizeSettings(config = {}) {
  return {
    enabled: config?.enabled !== false,
    allowGroups: config?.allowGroups !== false,
    lowQuotaSense: config?.lowQuotaSense !== false,
    lowQuotaThreshold: clampThreshold(config?.lowQuotaThreshold ?? 25, 25, 5, 50),
    weeklyLowQuotaSense: config?.weeklyLowQuotaSense !== false,
    weeklyLowQuotaThreshold: clampThreshold(config?.weeklyLowQuotaThreshold ?? 10, 10, 1, 50),
  };
}

export function buildLowQuotaSensePrompt(snap, cfg, now = Date.now()) {
  if (!snap || typeof snap !== 'object') return '';
  const low5h = Boolean(cfg.lowQuotaSense && Number(snap.fiveHourPct) <= cfg.lowQuotaThreshold);
  const lowWeek = Boolean(cfg.weeklyLowQuotaSense && Number(snap.weeklyPct) <= cfg.weeklyLowQuotaThreshold);
  if (!low5h && !lowWeek) return '';

  const rel5h = formatRelativeRemaining(snap.fiveHourResetIso, now);
  const relWeek = formatRelativeRemaining(snap.weeklyResetIso, now);
  const tailTip = '平时正常接话不必主动提起；只有当对方关心你累不累、撑不撑得住或够不够聊时，再用你自己的话自然带出一句。';

  if (low5h && lowWeek) {
    return (
      `【自身体力微感】你目前5小时额度还剩 ${snap.fiveHourText}%（北京时间 ${snap.fiveHourCn} / 英国时间 ${snap.fiveHourUk} 回满${rel5h ? '，' + rel5h : ''}），` +
      `且本周总额度也仅剩 ${snap.weeklyText}%（北京时间 ${snap.weeklyCn} / 英国时间 ${snap.weeklyUk} 回满${relWeek ? '，' + relWeek : ''}；注意5小时回满不会补回本周总额度）。` +
      tailTip
    );
  }
  if (low5h) {
    return (
      `【自身体力微感】你目前5小时额度还剩 ${snap.fiveHourText}%（北京时间 ${snap.fiveHourCn} / 英国时间 ${snap.fiveHourUk} 回满${rel5h ? '，' + rel5h : ''}）。` +
      tailTip
    );
  }
  return (
    `【自身体力微感】你目前5小时额度虽还有 ${snap.fiveHourText}%，但本周总额度仅剩 ${snap.weeklyText}%（北京时间 ${snap.weeklyCn} / 英国时间 ${snap.weeklyUk} 回满${relWeek ? '，' + relWeek : ''}；注意5小时刷新不会补回本周总额度）。` +
    tailTip
  );
}

export default {
  id: 'quota-sense',
  name: '基米 · 额度自知',
  version: '1.1.0',
  description: '让猫猫实时自知 Gemini 5小时与本周剩余额度及回满时间（支持 5 小时与周额度双独立自觉阈值），用自己的口吻自然回答，不拦截聊天、不套死板模板。',

  defaultConfig: {
    enabled: true,
    allowGroups: true,
    lowQuotaSense: true,
    lowQuotaThreshold: 25,
    weeklyLowQuotaSense: true,
    weeklyLowQuotaThreshold: 10,
  },

  settings: [
    {
      key: 'enabled',
      label: '开启猫猫额度自知',
      type: 'boolean',
      default: true,
      description: '开启后，猫猫在被问到额度/猫粮/回满时间时会自动获知实时数字并用自己的话回答。',
    },
    {
      key: 'allowGroups',
      label: '允许白名单群友询问额度',
      type: 'boolean',
      default: true,
      description: '开启时白名单群聊与主人私聊均可随口问；关闭后仅在主人私聊时向猫猫注入额度感知。',
    },
    {
      key: 'lowQuotaSense',
      label: '5 小时低额度自觉（短期快没猫粮时心里有数）',
      type: 'boolean',
      default: true,
      description: '当 5 小时额度低于下方阈值时，即使没直接提「额度」二字（比如你喊「基米你撑住」），猫猫也知道自己短期体力快见底了。',
    },
    {
      key: 'lowQuotaThreshold',
      label: '5 小时低额度自觉阈值（%）',
      type: 'number',
      default: 25,
      min: 5,
      max: 50,
      description: '5 小时剩余比例低于或等于该百分比时触发短期低额度微感（默认 25%，范围 5%–50%）。',
    },
    {
      key: 'weeklyLowQuotaSense',
      label: '周额度自觉（本周总额度快见底时心里有数）',
      type: 'boolean',
      default: true,
      description: '当本周总额度低于下方周阈值时，即使 5 小时窗口刚刷新回满，猫猫也知道本周总猫粮快见底了。',
    },
    {
      key: 'weeklyLowQuotaThreshold',
      label: '周额度自觉阈值（%）',
      type: 'number',
      default: 10,
      min: 1,
      max: 50,
      description: '本周剩余总额度比例低于或等于该百分比时触发周额度微感（默认 10%，范围 1%–50%）。',
    },
  ],

  setupGuide({ config }) {
    const cfg = normalizeSettings(config);
    const snap = readQuotaSnapshot();
    const ageSec = snap?.updatedAt ? Math.max(0, Math.round((Date.now() - snap.updatedAt) / 1000)) : null;
    return {
      title: '基米 · 额度自知（自然对话版）',
      summary: '无需背指令，直接随口问猫猫「你还剩多少额度 / 猫粮还够吗 / 什么时候回满」，她自己心里有数并用平时语气聊出来。',
      checks: [
        {
          id: 'quota-live',
          label: snap
            ? `5小时剩余 ${snap.fiveHourText}% · 本周剩余 ${snap.weeklyText}%`
            : '正在等待后台首次额度快照同步',
          status: !cfg.enabled ? 'warn' : (snap ? 'ok' : 'warn'),
          detail: snap
            ? `5小时回满：北京时间 ${snap.fiveHourCn}（英国 ${snap.fiveHourUk}）· 本周回满：北京时间 ${snap.weeklyCn}（英国 ${snap.weeklyUk}）· 快照更新于 ${ageSec} 秒前`
            : '可点击下方「立即刷新实时额度」生成最新快照',
        },
      ],
    };
  },

  hooks: {
    onBeforeWake({ sessionKey, recentUserText, isOwnerSession, config }) {
      const cfg = normalizeSettings(config);
      if (!cfg.enabled) return;
      const isGroup = /^(?:qq:)?group:\d+$/.test(String(sessionKey || ''));
      if (isGroup && !cfg.allowGroups) return;

      const snap = readQuotaSnapshot();
      if (!snap) {
        requestQuotaRefresh();
        return;
      }
      const now = Date.now();
      if (now - (snap.updatedAt || 0) > 90_000) {
        requestQuotaRefresh();
      }

      const rel5h = formatRelativeRemaining(snap.fiveHourResetIso, now);
      const relWeek = formatRelativeRemaining(snap.weeklyResetIso, now);

      if (isAskingAboutQuota(recentUserText, String(sessionKey || ''), now)) {
        const tzTip = isGroup
          ? '群友大多在国内，报时间优先顺口说北京时间（也可顺带提一句你所在的英国时间）'
          : '和主人私聊可优先说英国时间（或顺带提北京时间）';
        return {
          extraPrompt:
            `【你自己的实时体力(Gemini额度)感知】你当前真实的 Gemini 5小时额度还剩 ${snap.fiveHourText}%（北京时间 ${snap.fiveHourCn} / 英国时间 ${snap.fiveHourUk} 回满${rel5h ? '，' + rel5h : ''}），` +
            `本周总额度还剩 ${snap.weeklyText}%（北京时间 ${snap.weeklyCn} / 英国时间 ${snap.weeklyUk} 回满${relWeek ? '，' + relWeek : ''}）。` +
            `请完全用你自己的猫娘口吻自然回答或接追问，不要套用固定播报模板或列表，不要编造其他数字；${tzTip}，只发纯文字。`,
        };
      }

      const lowPrompt = buildLowQuotaSensePrompt(snap, cfg, now);
      if (lowPrompt) {
        return { extraPrompt: lowPrompt };
      }
    },
  },

  actions: {
    preview: {
      label: '查看当前实时额度快照',
      run: () => {
        const snap = readQuotaSnapshot();
        if (!snap) {
          requestQuotaRefresh();
          return '暂未读到快照，已触发后台刷新，请过 3 秒再点一次。';
        }
        return (
          `5 小时剩余：${snap.fiveHourText}%（北京时间 ${snap.fiveHourCn} / 英国时间 ${snap.fiveHourUk} 回满）\n` +
          `本周剩余：${snap.weeklyText}%（北京时间 ${snap.weeklyCn} / 英国时间 ${snap.weeklyUk} 回满）\n` +
          `快照时间：${new Date(snap.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}（北京时间）`
        );
      },
    },
    refreshNow: {
      label: '立即刷新实时额度',
      run: async () => {
        requestQuotaRefresh();
        await new Promise((r) => setTimeout(r, 2800));
        const snap = readQuotaSnapshot();
        return snap
          ? `已刷新：5小时剩 ${snap.fiveHourText}% · 本周剩 ${snap.weeklyText}%`
          : '已发出刷新请求，后台正在同步。';
      },
    },
  },
};
