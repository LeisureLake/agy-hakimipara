/**
 * 普通好友私聊主动搭话 · 按人独立配置规范化工具
 * (src/friend-proactive.js)
 *
 * 设计约束：
 * - 默认总开关 friendPrivateEnabled = false，且 friendPrivateConfigs = {}（默认只主动私聊主人）
 * - 仅手动添加到 friendPrivateConfigs 的好友才拥有独立参数与主动搭话机会
 * - 统一使用显式会话 key（如 `qq:private:<id>` / `wechat:private:<id>`），兼容纯数字 QQ 号与旧版 `private:<id>`
 */
import { parsePlatformKey, makePlatformKey } from './platform-key.js';
export const DEFAULT_FRIEND_PROACTIVE_ITEM = Object.freeze({
    enabled: true,
    checkIntervalMinMs: 30 * 60 * 1000,
    checkIntervalMaxMs: 90 * 60 * 1000,
    idleThresholdMs: 15 * 60 * 1000,
    probability: 0.3,
    nightQuiet: true,
    maxUnanswered: 2,
    remark: '',
});
/**
 * 将用户输入（纯 QQ 号 / `private:<id>` / `qq:private:<id>` / `wechat:private:<id>`）
 * 规范化为显式私聊会话 key。
 */
export function normalizeFriendProactiveKey(raw, defaultPlatform = 'qq') {
    const s = String(raw ?? '').trim();
    if (!s)
        return '';
    if (/^\d{5,15}$/.test(s)) {
        const plat = defaultPlatform === 'wechat' ? 'wechat' : 'qq';
        try {
            return makePlatformKey(plat, 'private', s);
        }
        catch {
            return '';
        }
    }
    const parsed = parsePlatformKey(s);
    if (!parsed || parsed.kind !== 'private')
        return '';
    const plat = parsed.explicit ? parsed.platform : defaultPlatform === 'wechat' ? 'wechat' : 'qq';
    try {
        return makePlatformKey(plat, 'private', parsed.id);
    }
    catch {
        return '';
    }
}
function clampMs(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
/**
 * 规范化单个好友的主动搭话参数。
 */
export function normalizeFriendProactiveItem(raw, fallback = DEFAULT_FRIEND_PROACTIVE_ITEM) {
    const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_FRIEND_PROACTIVE_ITEM;
    const src = raw && typeof raw === 'object' ? raw : {};
    const enabled = src.enabled !== undefined ? src.enabled === true : base.enabled !== false;
    const minMs = clampMs(src.checkIntervalMinMs, base.checkIntervalMinMs ?? DEFAULT_FRIEND_PROACTIVE_ITEM.checkIntervalMinMs, 60 * 1000, 24 * 60 * 60 * 1000);
    const rawMax = clampMs(src.checkIntervalMaxMs, base.checkIntervalMaxMs ?? DEFAULT_FRIEND_PROACTIVE_ITEM.checkIntervalMaxMs, 60 * 1000, 24 * 60 * 60 * 1000);
    const maxMs = Math.max(minMs, rawMax);
    const idleThresholdMs = clampMs(src.idleThresholdMs, base.idleThresholdMs ?? DEFAULT_FRIEND_PROACTIVE_ITEM.idleThresholdMs, 60 * 1000, 24 * 60 * 60 * 1000);
    const rawProb = src.probability !== undefined ? Number(src.probability) : Number(base.probability);
    const probability = Number.isFinite(rawProb)
        ? Math.min(1, Math.max(0, Math.round(rawProb * 100) / 100))
        : DEFAULT_FRIEND_PROACTIVE_ITEM.probability;
    const nightQuiet = src.nightQuiet !== undefined ? src.nightQuiet !== false : base.nightQuiet !== false;
    const rawMaxUnans = src.maxUnanswered !== undefined ? Number(src.maxUnanswered) : Number(base.maxUnanswered);
    const maxUnanswered = Number.isFinite(rawMaxUnans)
        ? Math.min(10, Math.max(0, Math.round(rawMaxUnans)))
        : DEFAULT_FRIEND_PROACTIVE_ITEM.maxUnanswered;
    const rawRemark = src.remark !== undefined ? src.remark : base.remark;
    const remark = String(rawRemark ?? '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 120);
    return {
        enabled,
        checkIntervalMinMs: minMs,
        checkIntervalMaxMs: maxMs,
        idleThresholdMs,
        probability,
        nightQuiet,
        maxUnanswered,
        remark,
    };
}
/**
 * 规范化整张按好友区分的主动搭话配置表。
 */
export function normalizeFriendProactiveConfigs(rawMap) {
    const out = {};
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap))
        return out;
    for (const [k, v] of Object.entries(rawMap)) {
        const normKey = normalizeFriendProactiveKey(k);
        if (!normKey)
            continue;
        out[normKey] = normalizeFriendProactiveItem(v);
    }
    return out;
}
/**
 * 根据会话 key 查找对应的好友独立主动搭话配置（兼容显式 key 与裸 private:<id>）。
 */
export function lookupFriendProactiveConfig(cfg, rawKey) {
    const map = cfg?.socialV2?.proactive?.friendPrivateConfigs;
    if (!map || typeof map !== 'object')
        return null;
    const direct = map[rawKey];
    if (direct && typeof direct === 'object')
        return direct;
    const normKey = normalizeFriendProactiveKey(rawKey);
    if (normKey && map[normKey] && typeof map[normKey] === 'object')
        return map[normKey];
    return null;
}
