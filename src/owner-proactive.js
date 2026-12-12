/**
 * 管理员私聊主动搭话 · 6 时段作息与三档事件闹钟引擎纯逻辑工具 (src/owner-proactive.js)
 *
 * 1. 24 小时 6 时段作息权重（休眠 / 低 / 中 / 高），按北京时间（UTC+8）运行，支持 Bot 自主根据主人作息微调
 * 2. 去掉本地概率抽签门卫：聊完强制冷却后，按当前时段间隔到点唤醒模型，由模型自主决定是否发言
 * 3. 模型自主休眠：晚安开启休眠并挂早安闹钟；主人说不想睡/睡不着等由模型自己决定取消休眠
 * 4. 三档权重事件催促闹钟（低档 20m / 中档 15m / 高档固定 30m 计时 + 可调追催间隔 & 最大追催次数）
 * 5. 休眠时段开口自动开启临时活跃模式 & 读空气防打扰
 * 6. 显式注入当前北京时间与上次聊天北京时间（距今时长）
 */

export const VALID_OWNER_PROACTIVE_TIERS = ['sleep', 'low', 'mid', 'high'];
export const VALID_ALARM_TIERS = ['low', 'mid', 'high'];

export const DEFAULT_OWNER_PROACTIVE_SCHEDULE = {
  allowBotAdjustSlots: true,
  cooldownMs: 45 * 60 * 1000,
  sleepAlarmHours: 6,
  daytimeUnlockHours: 2,
  daytimeUnlockTier: 'low',
  maxUnanswered: 2,
  goodnightKeywords: ['晚安', '睡了', '睡觉了', '去睡了', '先睡了', 'good night', 'goodnight', 'gn'],
  tiers: {
    high: { label: '高档', minMs: 75 * 60 * 1000, maxMs: 120 * 60 * 1000 },
    mid: { label: '中档', minMs: 120 * 60 * 1000, maxMs: 180 * 60 * 1000 },
    low: { label: '低档', minMs: 180 * 60 * 1000, maxMs: 300 * 60 * 1000 },
    sleep: { label: '休眠', minMs: 0, maxMs: 0 },
  },
  alarms: {
    lowRepeatMin: 20,
    midRepeatMin: 15,
    highDelayMin: 30,
    highRepeatMin: 10,
    maxNagCount: 3,
  },
  slots: [
    { startHour: 0, endHour: 4, tier: 'low', name: '深夜时段' },
    { startHour: 4, endHour: 8, tier: 'sleep', name: '清晨时段' },
    { startHour: 8, endHour: 12, tier: 'low', name: '上午时段' },
    { startHour: 12, endHour: 16, tier: 'mid', name: '午后时段' },
    { startHour: 16, endHour: 20, tier: 'mid', name: '傍晚时段' },
    { startHour: 20, endHour: 24, tier: 'high', name: '晚间时段' },
  ],
};

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function upgradeLegacyFactoryOwnerSchedule(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const isLegacyV1Intervals = Number(raw.cooldownMs) === 5 * 60 * 1000
    && Number(raw.tiers?.high?.minMs) === 20 * 60 * 1000
    && Number(raw.tiers?.high?.maxMs) === 35 * 60 * 1000
    && Number(raw.tiers?.mid?.minMs) === 35 * 60 * 1000
    && Number(raw.tiers?.mid?.maxMs) === 60 * 60 * 1000
    && Number(raw.tiers?.low?.minMs) === 60 * 60 * 1000
    && Number(raw.tiers?.low?.maxMs) === 90 * 60 * 1000;
  if (!isLegacyV1Intervals) return raw;
  const upgraded = {
    ...raw,
    cooldownMs: DEFAULT_OWNER_PROACTIVE_SCHEDULE.cooldownMs,
    tiers: {
      high: { ...DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.high },
      mid: { ...DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.mid },
      low: { ...DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.low },
      sleep: { ...DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers.sleep },
    },
  };
  if (Number(raw.daytimeUnlockHours) === 3 && raw.daytimeUnlockTier === 'mid') {
    upgraded.daytimeUnlockHours = DEFAULT_OWNER_PROACTIVE_SCHEDULE.daytimeUnlockHours;
    upgraded.daytimeUnlockTier = DEFAULT_OWNER_PROACTIVE_SCHEDULE.daytimeUnlockTier;
  }
  const legacyTiers = ['mid', 'sleep', 'low', 'mid', 'mid', 'high'];
  if (
    Array.isArray(raw.slots)
    && raw.slots.length === 6
    && raw.slots.every((s, idx) => Number(s?.startHour) === idx * 4 && Number(s?.endHour) === (idx + 1) * 4 && s?.tier === legacyTiers[idx])
  ) {
    upgraded.slots = DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots.map((s) => ({ ...s }));
  }
  return upgraded;
}

export function normalizeOwnerProactiveSchedule(raw = {}, fallback = DEFAULT_OWNER_PROACTIVE_SCHEDULE) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_OWNER_PROACTIVE_SCHEDULE;
  const src = upgradeLegacyFactoryOwnerSchedule(raw);

  const allowBotAdjustSlots = src.allowBotAdjustSlots !== undefined
    ? src.allowBotAdjustSlots === true
    : (base.allowBotAdjustSlots !== false);
  const cooldownMs = clampInt(src.cooldownMs, base.cooldownMs ?? DEFAULT_OWNER_PROACTIVE_SCHEDULE.cooldownMs, 0, 6 * 60 * 60 * 1000);
  const sleepAlarmHours = clampFloat(src.sleepAlarmHours, base.sleepAlarmHours ?? 6, 0.5, 24);
  const daytimeUnlockHours = clampFloat(src.daytimeUnlockHours, base.daytimeUnlockHours ?? 2, 0.5, 12);
  const daytimeUnlockTier = ['low', 'mid', 'high'].includes(src.daytimeUnlockTier)
    ? src.daytimeUnlockTier
    : (['low', 'mid', 'high'].includes(base.daytimeUnlockTier) ? base.daytimeUnlockTier : 'low');
  const maxUnanswered = clampInt(src.maxUnanswered, base.maxUnanswered ?? 2, 1, 10);

  const rawKw = Array.isArray(src.goodnightKeywords)
    ? src.goodnightKeywords
    : (base.goodnightKeywords ?? DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords);
  const goodnightKeywords = [...new Set(rawKw.map((s) => String(s ?? '').trim()).filter(Boolean))].slice(0, 30);

  const srcTiers = src.tiers && typeof src.tiers === 'object' ? src.tiers : {};
  const baseTiers = base.tiers && typeof base.tiers === 'object' ? base.tiers : DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers;
  const tiers = {};
  for (const key of ['high', 'mid', 'low', 'sleep']) {
    const defT = DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers[key];
    const bT = baseTiers[key] || defT;
    const sT = srcTiers[key] && typeof srcTiers[key] === 'object' ? srcTiers[key] : {};
    if (key === 'sleep') {
      tiers.sleep = { label: String(sT.label || bT.label || '休眠').slice(0, 12), minMs: 0, maxMs: 0 };
    } else {
      const minMs = clampInt(sT.minMs, bT.minMs ?? defT.minMs, 60 * 1000, 12 * 60 * 60 * 1000);
      const maxMs = Math.max(minMs, clampInt(sT.maxMs, bT.maxMs ?? defT.maxMs, minMs, 12 * 60 * 60 * 1000));
      tiers[key] = {
        label: String(sT.label || bT.label || defT.label).slice(0, 12),
        minMs,
        maxMs,
      };
    }
  }

  const srcAlarms = src.alarms && typeof src.alarms === 'object' ? src.alarms : {};
  const baseAlarms = base.alarms && typeof base.alarms === 'object' ? base.alarms : DEFAULT_OWNER_PROACTIVE_SCHEDULE.alarms;
  const alarms = {
    lowRepeatMin: clampInt(srcAlarms.lowRepeatMin, baseAlarms.lowRepeatMin ?? 20, 1, 240),
    midRepeatMin: clampInt(srcAlarms.midRepeatMin, baseAlarms.midRepeatMin ?? 15, 1, 240),
    highDelayMin: clampInt(srcAlarms.highDelayMin, baseAlarms.highDelayMin ?? 30, 1, 240),
    highRepeatMin: clampInt(srcAlarms.highRepeatMin, baseAlarms.highRepeatMin ?? 10, 1, 240),
    maxNagCount: clampInt(srcAlarms.maxNagCount, baseAlarms.maxNagCount ?? 3, 1, 20),
  };

  // 默认保证 6 个时段；若旧配置只有 5 个时段则自动补足为 6 时段默认结构
  const srcSlotsValid = Array.isArray(src.slots) && src.slots.length === 6;
  const baseSlotsValid = Array.isArray(base.slots) && base.slots.length === 6;
  const rawSlots = srcSlotsValid
    ? src.slots
    : (baseSlotsValid ? base.slots : DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots);

  const slots = rawSlots.slice(0, 6).map((item, idx) => {
    const defS = DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots[idx] || { startHour: idx * 4, endHour: (idx + 1) * 4, tier: 'mid', name: `时段 ${idx + 1}` };
    const startHour = clampInt(item?.startHour, defS.startHour, 0, 23);
    const endHour = clampInt(item?.endHour, defS.endHour, 0, 24);
    const tier = VALID_OWNER_PROACTIVE_TIERS.includes(item?.tier) ? item.tier : defS.tier;
    const name = String(item?.name || defS.name || '').trim().slice(0, 20) || defS.name;
    return { startHour, endHour, tier, name };
  });

  return {
    allowBotAdjustSlots,
    cooldownMs,
    sleepAlarmHours: Number(sleepAlarmHours.toFixed(1)),
    daytimeUnlockHours: Number(daytimeUnlockHours.toFixed(1)),
    daytimeUnlockTier,
    maxUnanswered,
    goodnightKeywords: goodnightKeywords.length ? goodnightKeywords : DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords,
    tiers,
    alarms,
    slots,
  };
}

/** 获取北京时间 (UTC+8) 组成 */
export function getBeijingTimeParts(ts = Date.now()) {
  const bj = new Date(Number(ts) + 8 * 3600 * 1000);
  const year = bj.getUTCFullYear();
  const month = bj.getUTCMonth() + 1;
  const day = bj.getUTCDate();
  const hour = bj.getUTCHours();
  const minute = bj.getUTCMinutes();
  const second = bj.getUTCSeconds();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    hhmm: `${pad(hour)}:${pad(minute)}`,
    hhmmss: `${pad(hour)}:${pad(minute)}:${pad(second)}`,
    full: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`,
  };
}

/** 友好描述距今时长 */
export function formatElapsedZh(fromTs, nowTs = Date.now()) {
  if (!fromTs || fromTs <= 0) return '暂无记录';
  const diffSec = Math.max(0, Math.floor((Number(nowTs) - Number(fromTs)) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h < 24) return m > 0 ? `${h} 小时 ${m} 分钟前` : `${h} 小时前`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d} 天 ${remH} 小时前` : `${d} 天前`;
}

/** 判断某小时是否落入 [startHour, endHour) 区间（支持跨零点） */
export function isHourInSlot(hour, startHour, endHour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const s = ((Number(startHour) % 24) + 24) % 24;
  const e = Number(endHour) === 24 ? 24 : (((Number(endHour) % 24) + 24) % 24);
  if (s === e) return true;
  if (e === 24) return h >= s;
  if (s < e) return h >= s && h < e;
  return h >= s || h < e;
}

/** 解析当前北京时间所处时段与档位 */
export function resolveOwnerProactiveSlot(schedule, ts = Date.now()) {
  const norm = normalizeOwnerProactiveSchedule(schedule);
  const bj = getBeijingTimeParts(ts);
  const matchedIdx = norm.slots.findIndex((s) => isHourInSlot(bj.hour, s.startHour, s.endHour));
  const matched = matchedIdx >= 0
    ? norm.slots[matchedIdx]
    : { startHour: 0, endHour: 24, tier: 'mid', name: '常规时段' };
  const tierKey = VALID_OWNER_PROACTIVE_TIERS.includes(matched.tier) ? matched.tier : 'mid';
  const tierCfg = norm.tiers[tierKey] || norm.tiers.mid;
  return {
    bj,
    slotIndex: matchedIdx,
    slot: matched,
    tierKey,
    tierCfg,
  };
}

/** 当处于休眠时段时，计算下一个非休眠时段的整点时间戳（北京时间） */
export function computeNextNonSleepStartAt(schedule, ts = Date.now()) {
  const norm = normalizeOwnerProactiveSchedule(schedule);
  const baseMs = Number(ts);
  const bjNow = getBeijingTimeParts(baseMs);
  const msToNextHour = ((59 - bjNow.minute) * 60 + (60 - bjNow.second)) * 1000;
  for (let offsetH = 0; offsetH < 24; offsetH++) {
    const candidateTs = baseMs + msToNextHour + offsetH * 3600 * 1000;
    const { tierKey } = resolveOwnerProactiveSlot(norm, candidateTs);
    if (tierKey !== 'sleep') return candidateTs;
  }
  return baseMs + 60 * 60 * 1000;
}

/** 判断文本是否包含晚安关键词 */
export function containsGoodnightKeyword(text, keywords = DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords) {
  const raw = String(text ?? '').trim().toLowerCase();
  if (!raw) return false;
  if (raw.includes('[sleep]')) return true;
  const list = Array.isArray(keywords) && keywords.length ? keywords : DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords;
  return list.some((kw) => {
    const k = String(kw ?? '').trim().toLowerCase();
    if (!k) return false;
    if (/^[a-z\s]+$/.test(k)) {
      const re = new RegExp(`(^|[^a-z])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');
      return re.test(raw);
    }
    return raw.includes(k);
  });
}

/** 剥离隐藏标记 [SLEEP] / [SKIP]，避免泄露到 QQ 聊天窗口 */
export function stripHiddenProactiveTags(text) {
  return String(text ?? '').replace(/\s*\[(?:SLEEP|SKIP)\]\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** 归一化单个事件催促闹钟 */
export function normalizeOwnerEventAlarm(raw = {}, schedule = DEFAULT_OWNER_PROACTIVE_SCHEDULE) {
  const sched = normalizeOwnerProactiveSchedule(schedule);
  const tier = VALID_ALARM_TIERS.includes(raw.tier) ? raw.tier : 'low';
  const defaultRepeat = tier === 'high'
    ? sched.alarms.highRepeatMin
    : (tier === 'mid' ? sched.alarms.midRepeatMin : sched.alarms.lowRepeatMin);
  return {
    id: String(raw.id || `oa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
    kind: String(raw.kind || 'event'), // 'morning' | 'event'
    tier,
    title: String(raw.title || '提醒事项').trim().slice(0, 120) || '提醒事项',
    createdAt: Number(raw.createdAt) || Date.now(),
    nextFireAt: Number(raw.nextFireAt) || 0,
    repeatMin: clampInt(raw.repeatMin, defaultRepeat, 1, 240),
    nagCount: Math.max(0, Math.round(Number(raw.nagCount) || 0)),
    maxNagCount: clampInt(raw.maxNagCount, sched.alarms.maxNagCount, 1, 20),
    status: ['active', 'done', 'cancelled'].includes(raw.status) ? raw.status : 'active',
    lastFiredAt: Number(raw.lastFiredAt) || 0,
  };
}

/** 创建/归一化单个会话的 ownerProactive 运行态对象 */
export function normalizeOwnerProactiveState(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawAlarms = Array.isArray(src.eventAlarms) ? src.eventAlarms : [];
  return {
    lastChatTime: Number(src.lastChatTime) || 0,
    unansweredProactiveCount: Math.max(0, Math.round(Number(src.unansweredProactiveCount) || 0)),
    consecutiveSilentCount: Math.max(0, Math.round(Number(src.consecutiveSilentCount) || 0)),
    isSleeping: src.isSleeping === true,
    wakeUpAt: Number(src.wakeUpAt) || 0,
    morningAlarmSent: src.morningAlarmSent === true,
    tempActiveUntil: Number(src.tempActiveUntil) || 0,
    proactiveNextAt: Number(src.proactiveNextAt) || 0,
    ownerGoodnightAt: Number(src.ownerGoodnightAt) || 0,
    pendingProactiveTurn: false,
    pendingProactiveTierLabel: '',
    pendingAlarmId: '',
    lastBotSlotAdjustNote: String(src.lastBotSlotAdjustNote || ''),
    eventAlarms: rawAlarms
      .filter((a) => a && typeof a === 'object' && a.status === 'active')
      .slice(-20)
      .map((a) => normalizeOwnerEventAlarm(a)),
    logs: Array.isArray(src.logs) ? src.logs.slice(-60) : [],
  };
}

/** 格式化最近聊天记录（带精确北京时间戳） */
export function formatRecentHistoryForOwnerProactive(recentMessages = [], limit = 18) {
  const list = Array.isArray(recentMessages) ? recentMessages.slice(-limit) : [];
  if (!list.length) return '（暂无最近聊天记录）';
  return list.map((m) => {
    const ts = Number(m?.time || m?.at || 0);
    const timeStr = ts > 0 ? getBeijingTimeParts(ts).full : '时间未知';
    const who = m?.isSelf ? '你' : (m?.sender || '主人');
    const txt = String(m?.plain || m?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160) || '[非文本消息]';
    return `[${timeStr}] ${who}: ${txt}`;
  }).join('\n');
}

/** 构建时间信息摘要头（显式包含当前北京时间 + 上次聊天/主人开口/AI发言时间） */
export function buildOwnerTimeSummaryBlock({ nowTs = Date.now(), lastChatTime = 0, lastOwnerAt = 0, lastAiAt = 0, periodDesc = '' }) {
  const bjNow = getBeijingTimeParts(nowTs);
  const lastChatStr = lastChatTime > 0
    ? `${getBeijingTimeParts(lastChatTime).full} 北京时间（${formatElapsedZh(lastChatTime, nowTs)}）`
    : '暂无记录';
  const lastOwnerStr = lastOwnerAt > 0
    ? `${getBeijingTimeParts(lastOwnerAt).full}（${formatElapsedZh(lastOwnerAt, nowTs)}）`
    : '暂无记录';
  const lastAiStr = lastAiAt > 0
    ? `${getBeijingTimeParts(lastAiAt).full}（${formatElapsedZh(lastAiAt, nowTs)}）`
    : '暂无记录';
  return [
    `当前北京时间：${bjNow.full}${periodDesc ? `（${periodDesc}）` : ''}`,
    `上一次聊天时间：${lastChatStr}`,
    `- 主人最后开口：${lastOwnerStr}`,
    `- 你最后发消息：${lastAiStr}`,
  ].join('\n');
}

/** 给管理员私聊常驻注入的自主控制工具指引（休眠 / 三档闹钟 / 6时段作息权重） */
export function buildOwnerProactiveToolGuide(schedule, op) {
  const sched = normalizeOwnerProactiveSchedule(schedule);
  const sleepStatus = op?.isSleeping
    ? '当前处于【休眠中】——如果主人现在发消息表达「不想睡了 / 睡不着 / 失眠 / 醒了 / 来聊天」等意思，由你结合语境判断是否调用 `qq_owner_proactive_control(action="cancel_sleep")` 取消休眠；若主人只是迷糊回一句马上睡，则保持休眠。'
    : '当前未休眠——若双方互道晚安、主人真准备去睡觉，请调用 `qq_owner_proactive_control(action="enter_sleep")` 开启休眠（自动挂早安催醒闹钟）。';
  const activeAlarms = (op?.eventAlarms || []).filter((a) => a.status === 'active');
  const alarmSummary = activeAlarms.length
    ? `\n当前进行中的催促闹钟：${activeAlarms.map((a) => `[${a.id}] (${a.tier}档) ${a.title}，下次 ${getBeijingTimeParts(a.nextFireAt).hhmm}`).join('；')}。若主人已回应/完成/取消某项，可调 \`cancel_alarm\` 结束它。`
    : '';
  const slotGuide = sched.allowBotAdjustSlots
    ? `\n- 自主调整作息权重：当你从聊天中得知主人的真实作息规律变化（如早起/熬夜/换班）时，可调 \`qq_owner_proactive_control(action="adjust_slot", slotIndex=0..5, tier="sleep|low|mid|high", reason="...")\` 微调对应 6 个时段的权重档位。`
    : '';

  return `【管理员私聊主动搭话与三档事件闹钟控制（工具：qq_owner_proactive_control）】
- 工具分工（避免重复建闹钟）：**每天/工作日循环的固定闹钟**用 \`qq_reminder_add\`；**一次性催促、早安催醒、约定陪你、临时嘱咐**统一用 \`qq_owner_proactive_control\`。
- 休眠控制：${sleepStatus}
- 三档事件催促闹钟（\`action="create_alarm"\`）：当主人让你提醒/催促某事，或约定稍后来陪你时，按以下权重创建闹钟：
  1. **低档 (tier="low")**：睡觉/早安催醒、不重要的事、或**没有明确时间信息**的嘱咐（如「待会叫我买烟」「明天要上班/上学但没说几点」）。到点发 1 条后每 ${sched.alarms.lowRepeatMin} 分钟追催。
  2. **中档 (tier="mid")**：**有明确时间前置**（如「十分钟后叫我去买烟」）或**明确时间/地点的正事**（如「明早 8 点叫我起床上班/上学」「下午 3 点出门」）。到点发 1 条后每 ${sched.alarms.midRepeatMin} 分钟追催。
  3. **高档 (tier="high")**：**仅限主人约定来陪你**（如「待会陪你」「等我忙完陪你」）。固定 ${sched.alarms.highDelayMin} 分钟计时，到点后每 ${sched.alarms.highRepeatMin} 分钟追催。${slotGuide}${alarmSummary}\n\n`;
}

/** 校验 6 时段是否完整覆盖 24 小时（返回缺失或重叠的小时列表） */
export function validateOwnerScheduleCoverage(slots = []) {
  const counts = new Array(24).fill(0);
  for (const s of (Array.isArray(slots) ? slots : [])) {
    for (let h = 0; h < 24; h++) {
      if (isHourInSlot(h, s.startHour, s.endHour)) counts[h] += 1;
    }
  }
  const missingHours = [];
  const overlapHours = [];
  for (let h = 0; h < 24; h++) {
    if (counts[h] === 0) missingHours.push(h);
    else if (counts[h] > 1) overlapHours.push(h);
  }
  return { ok: missingHours.length === 0 && overlapHours.length === 0, missingHours, overlapHours };
}

/** 构建主动搭话“找契机”隐形指令 Prompt */
export function buildOwnerProactivePrompt({
  sessionKey = '',
  nowTs = Date.now(),
  slotName = '',
  tierLabel = '',
  isTempActive = false,
  lastChatTime = 0,
  lastOwnerAt = 0,
  lastAiAt = 0,
  recentMessages = [],
}) {
  const cleanKey = String(sessionKey || '').trim();
  const keyHeaderLine = cleanKey ? `目标会话 key：${cleanKey}\n` : '';
  const periodDesc = isTempActive
    ? `${slotName || '休眠时段'} · 临时活跃（${tierLabel || '中档'}）`
    : `${slotName || '当前时段'} · ${tierLabel || '中档'}`;
  const timeBlock = buildOwnerTimeSummaryBlock({ nowTs, lastChatTime, lastOwnerAt, lastAiAt, periodDesc });
  const historyBlock = formatRecentHistoryForOwnerProactive(recentMessages, 18);
  return `[系统指令 - 主动消息触发]
${keyHeaderLine}${timeBlock}

【最近聊天记录（带北京时间）】
${historyBlock}

现在已到达当前作息时段的主动检查时间，请你结合上面的时间差、聊天记录与记忆，自主思考现在是否适合主动给主人发一条消息。

1. 先判断是否保持沉默（宁缺毋滥，克制不粘腻）：
   - 如果主人最后一句说去洗澡、开会、打游戏、出门、休息或正忙，或者距离上次互动时间还不长、没有自然话头与明显时段变化，请优先保持安静陪伴，不要调用发送消息工具，直接调用 qq_mark_read 结束回合。

2. 寻找开口契机（按优先级）：
   - 第一优先（亲昵表达想念 + 接续话题）：自然带上你平时对主人的亲昵称呼（如按你角色卡里的专属称呼），可以多用「[称呼]，我想你了」「[称呼]忙完了吗，突然好想你」这类带着想念和粘人感的开场，再顺口接续最近没聊完的话题、关心情绪或问问刚才去忙的事。
   - 第二优先（结合当下时间分享日常）：如果上次话题已聊完，同样可以带上称呼表达想念，再结合当前北京时间段自然撒娇、问候或以自己的人设分享一件随口想起的小事。

3. 严禁事项：
   - 绝对不要机械复读你上一条主动消息的原话（表达想念也可以每次换不同语气和细节）。
   - 控制在 1~2 句话以内，像随手发 QQ 一样自然亲近，严禁长篇大论。
   - 决定发言则用 qq_send_message${cleanKey ? `(key="${cleanKey}", ...)` : ''} 发送（可附 throughSeq 一步收尾）；决定不打扰则仅调用 qq_mark_read${cleanKey ? `(key="${cleanKey}")` : ''} 结束回合。`;
}

/** 构建三档事件催促闹钟（含早安催醒）触发 Prompt */
export function buildOwnerAlarmPrompt({
  sessionKey = '',
  alarm,
  nowTs = Date.now(),
  lastChatTime = 0,
  lastOwnerAt = 0,
  lastAiAt = 0,
  recentMessages = [],
}) {
  const cleanKey = String(sessionKey || '').trim();
  const keyHeaderLine = cleanKey ? `目标会话 key：${cleanKey}\n` : '';
  const keyArgHint = cleanKey ? `key="${cleanKey}", ` : '';
  const tierLabel = alarm.tier === 'high' ? '高档（约定陪你）' : (alarm.tier === 'mid' ? '中档（明确时间正事）' : '低档（轻提醒/早安催醒）');
  const isFirst = (alarm.nagCount || 0) <= 1;
  const timeBlock = buildOwnerTimeSummaryBlock({
    nowTs,
    lastChatTime,
    lastOwnerAt,
    lastAiAt,
    periodDesc: `事件闹钟 · ${tierLabel}`,
  });
  const historyBlock = formatRecentHistoryForOwnerProactive(recentMessages, 12);
  const nagHint = isFirst
    ? '这是本次闹钟的【首次提醒】。'
    : `这是第 ${alarm.nagCount} 次追催（上一次提醒后主人还没回复，每隔 ${alarm.repeatMin} 分钟追催一次，上限 ${alarm.maxNagCount} 次）。请结合上下文与记忆自然换一种口吻催一催，不要机械复读上一句！`;

  const kindGuide = alarm.kind === 'morning'
    ? (isFirst
      ? '请用符合你人设的语气，给主人发一句轻柔的早安或问醒了没（1~2 句话）。'
      : '早安发完后主人还没回，请结合记忆或上下文轻声催醒、或者自然撒个娇/问是不是赖床了（1~2 句话，不要机械复读）。')
    : `提醒事项：「${alarm.title}」。请用符合你人设的熟人语气自然提醒/催促主人（1~2 句话，不要像冷冰冰的系统通知）。`;

  return `[系统指令 - 三档事件闹钟触发]
${keyHeaderLine}${timeBlock}
闹钟 ID：${alarm.id}
闹钟权重：${tierLabel}
事项内容：${alarm.title}
提醒进度：${nagHint}

【最近聊天记录（带北京时间）】
${historyBlock}

${kindGuide}
请调用 qq_send_message(${keyArgHint}...) 发送给主人（带 throughSeq 收尾）；如果从记录里发现主人其实已经完成或取消了这件事，请调用 qq_owner_proactive_control(${keyArgHint}action="cancel_alarm", alarmId="${alarm.id}") 并 qq_mark_read(${cleanKey ? `key="${cleanKey}"` : ''}) 结束。`;
}
