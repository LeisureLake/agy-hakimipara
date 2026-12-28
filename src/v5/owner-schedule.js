export const VALID_OWNER_PROACTIVE_TIERS = ['sleep', 'low', 'mid', 'high'];
export const VALID_ALARM_TIERS = ['low', 'mid', 'high'];
export const VALID_OWNER_PROACTIVE_PLATFORMS = ['last_active', 'qq', 'wechat'];
const isTier = (key) => VALID_OWNER_PROACTIVE_TIERS.includes(key);
export const DEFAULT_OWNER_PROACTIVE_SCHEDULE = {
    preferredPlatform: 'last_active',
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
export function clampInt(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
function clampFloat(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, n));
}
function upgradeLegacyFactoryOwnerSchedule(raw) {
    if (!raw || typeof raw !== 'object')
        return {};
    const isLegacyV1Intervals = Number(raw.cooldownMs) === 5 * 60 * 1000 &&
        Number(raw.tiers?.high?.minMs) === 20 * 60 * 1000 &&
        Number(raw.tiers?.high?.maxMs) === 35 * 60 * 1000 &&
        Number(raw.tiers?.mid?.minMs) === 35 * 60 * 1000 &&
        Number(raw.tiers?.mid?.maxMs) === 60 * 60 * 1000 &&
        Number(raw.tiers?.low?.minMs) === 60 * 60 * 1000 &&
        Number(raw.tiers?.low?.maxMs) === 90 * 60 * 1000;
    if (!isLegacyV1Intervals)
        return raw;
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
    if (Array.isArray(raw.slots) &&
        raw.slots.length === 6 &&
        raw.slots.every((s, idx) => Number(s?.startHour) === idx * 4 &&
            Number(s?.endHour) === (idx + 1) * 4 &&
            s?.tier === legacyTiers[idx])) {
        upgraded.slots = DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots.map((s) => ({ ...s }));
    }
    return upgraded;
}
export function normalizeOwnerProactiveSchedule(raw = {}, fallback = DEFAULT_OWNER_PROACTIVE_SCHEDULE) {
    const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_OWNER_PROACTIVE_SCHEDULE;
    const src = upgradeLegacyFactoryOwnerSchedule(raw);
    const preferredPlatform = VALID_OWNER_PROACTIVE_PLATFORMS.includes(src.preferredPlatform ?? '')
        ? src.preferredPlatform
        : VALID_OWNER_PROACTIVE_PLATFORMS.includes(base.preferredPlatform)
            ? base.preferredPlatform
            : 'last_active';
    const allowBotAdjustSlots = src.allowBotAdjustSlots !== undefined
        ? src.allowBotAdjustSlots === true
        : base.allowBotAdjustSlots !== false;
    const cooldownMs = clampInt(src.cooldownMs, base.cooldownMs ?? DEFAULT_OWNER_PROACTIVE_SCHEDULE.cooldownMs, 0, 6 * 60 * 60 * 1000);
    const sleepAlarmHours = clampFloat(src.sleepAlarmHours, base.sleepAlarmHours ?? 6, 0.5, 24);
    const daytimeUnlockHours = clampFloat(src.daytimeUnlockHours, base.daytimeUnlockHours ?? 2, 0.5, 12);
    const daytimeUnlockTier = ['low', 'mid', 'high'].includes(src.daytimeUnlockTier ?? '')
        ? src.daytimeUnlockTier
        : ['low', 'mid', 'high'].includes(base.daytimeUnlockTier)
            ? base.daytimeUnlockTier
            : 'low';
    const maxUnanswered = clampInt(src.maxUnanswered, base.maxUnanswered ?? 2, 1, 10);
    const rawKw = Array.isArray(src.goodnightKeywords)
        ? src.goodnightKeywords
        : (base.goodnightKeywords ?? DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords);
    const goodnightKeywords = [...new Set(rawKw.map((s) => String(s ?? '').trim()).filter(Boolean))].slice(0, 30);
    const srcTiers = src.tiers && typeof src.tiers === 'object' ? src.tiers : {};
    const baseTiers = base.tiers && typeof base.tiers === 'object' ? base.tiers : DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers;
    const tiers = { ...DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers };
    for (const key of ['high', 'mid', 'low', 'sleep']) {
        const defT = DEFAULT_OWNER_PROACTIVE_SCHEDULE.tiers[key];
        const bT = baseTiers[key] || defT;
        const sT = srcTiers[key] && typeof srcTiers[key] === 'object' ? srcTiers[key] : {};
        if (key === 'sleep') {
            tiers.sleep = { label: String(sT.label || bT.label || '休眠').slice(0, 12), minMs: 0, maxMs: 0 };
        }
        else {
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
        : baseSlotsValid
            ? base.slots
            : DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots;
    const slots = rawSlots.slice(0, 6).map((item, idx) => {
        const defS = DEFAULT_OWNER_PROACTIVE_SCHEDULE.slots[idx] || {
            startHour: idx * 4,
            endHour: (idx + 1) * 4,
            tier: 'mid',
            name: `时段 ${idx + 1}`,
        };
        const startHour = clampInt(item?.startHour, defS.startHour, 0, 23);
        const endHour = clampInt(item?.endHour, defS.endHour, 0, 24);
        const tier = VALID_OWNER_PROACTIVE_TIERS.includes(item?.tier ?? '') ? item.tier : defS.tier;
        const name = String(item?.name || defS.name || '')
            .trim()
            .slice(0, 20) || defS.name;
        return { startHour, endHour, tier, name };
    });
    return {
        preferredPlatform,
        allowBotAdjustSlots,
        cooldownMs,
        sleepAlarmHours: Number(sleepAlarmHours.toFixed(1)),
        daytimeUnlockHours: Number(daytimeUnlockHours.toFixed(1)),
        daytimeUnlockTier,
        maxUnanswered,
        goodnightKeywords: goodnightKeywords.length
            ? goodnightKeywords
            : DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords,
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
    if (!fromTs || fromTs <= 0)
        return '暂无记录';
    const diffSec = Math.max(0, Math.floor((Number(nowTs) - Number(fromTs)) / 1000));
    if (diffSec < 60)
        return `${diffSec} 秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60)
        return `${diffMin} 分钟前`;
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    if (h < 24)
        return m > 0 ? `${h} 小时 ${m} 分钟前` : `${h} 小时前`;
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return remH > 0 ? `${d} 天 ${remH} 小时前` : `${d} 天前`;
}
/** 判断某小时是否落入 [startHour, endHour) 区间（支持跨零点） */
export function isHourInSlot(hour, startHour, endHour) {
    const h = ((Number(hour) % 24) + 24) % 24;
    const s = ((Number(startHour) % 24) + 24) % 24;
    const e = Number(endHour) === 24 ? 24 : ((Number(endHour) % 24) + 24) % 24;
    if (s === e)
        return true;
    if (e === 24)
        return h >= s;
    if (s < e)
        return h >= s && h < e;
    return h >= s || h < e;
}
/** 解析当前北京时间所处时段与档位 */
export function resolveOwnerProactiveSlot(schedule, ts = Date.now()) {
    const norm = normalizeOwnerProactiveSchedule(schedule);
    const bj = getBeijingTimeParts(ts);
    const matchedIdx = norm.slots.findIndex((s) => isHourInSlot(bj.hour, s.startHour, s.endHour));
    const matched = matchedIdx >= 0 ? norm.slots[matchedIdx] : { startHour: 0, endHour: 24, tier: 'mid', name: '常规时段' };
    const tierKey = isTier(matched.tier) ? matched.tier : 'mid';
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
        if (tierKey !== 'sleep')
            return candidateTs;
    }
    return baseMs + 60 * 60 * 1000;
}
/** 判断文本是否包含晚安关键词 */
export function containsGoodnightKeyword(text, keywords = DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords) {
    const raw = String(text ?? '')
        .trim()
        .toLowerCase();
    if (!raw)
        return false;
    if (raw.includes('[sleep]'))
        return true;
    const list = Array.isArray(keywords) && keywords.length
        ? keywords
        : DEFAULT_OWNER_PROACTIVE_SCHEDULE.goodnightKeywords;
    return list.some((kw) => {
        const k = String(kw ?? '')
            .trim()
            .toLowerCase();
        if (!k)
            return false;
        if (/^[a-z\s]+$/.test(k)) {
            const re = new RegExp(`(^|[^a-z])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');
            return re.test(raw);
        }
        return raw.includes(k);
    });
}
