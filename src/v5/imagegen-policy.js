function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
/**
 * AGY 生图工作室 —— 官方生图白名单与多维防烧钱限流守卫 (src/imagegen-guard.js)
 *
 * 统一保护所有生图通道（OpenAI 兼容接口 gpt-image-2.6-* / Codex CLI / 本地 ComfyUI / AGY 原生生图）：
 * 1. 会话白名单（allowGroups / allowPrivate）与管理员（ownerQQ / 微信管理员）私聊+群内豁免；
 * 2. 单会话冷却（秒）、单会话每小时滚动上限（张）、全局每日上限（北京时间自然日）；
 * 3. 单群单人每日默认上限 + 每群精确到成员每日限额（`群号:QQ号=每日张数`，支持 `*` 通配与 `0` 禁用）；
 * 4. 原子预占与失败无损回滚：生图 API 报错/超时或未实际发往协议端时，冷却、会话、全局及成员配额全部自动回滚。
 */
import { getBeijingParts } from '../agy-daily-schedule.js';
import { parsePlatformKey } from '../platform-key.js';
export const DEFAULT_IMAGEGEN_GUARD_CONFIG = Object.freeze({
    whitelistEnabled: false,
    ownerExempt: true,
    allowGroups: Object.freeze([]),
    allowPrivate: Object.freeze([]),
    sessionCooldownSec: 0,
    sessionHourlyLimit: 0,
    globalDailyLimit: 0,
    groupMemberDailyLimit: 0,
    perGroupUserLimits: '',
});
const IMAGE_INTENT_HINT_RE = /画|生图|生成.*(?:图|画)|自拍|写真|照片|立绘|头像|穿搭|改图|重绘|换装|image|draw/i;
function clampInt(raw, min, max, fallback = 0) {
    if (raw === undefined || raw === null || raw === '')
        return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}
/**
 * 规范化群聊或私聊白名单 ID 列表（兼容纯数字 ID、`group:123456`、`qq:group:123456`、`wechat:group:xxx`）。
 */
export function normalizeImagegenAllowList(raw, expectedKind = 'group') {
    const arr = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\r\n,，、;\s]+/);
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const s = String(item ?? '')
            .replace(/[\0\u0001-\u001f\u007f]+/g, '')
            .trim();
        if (!s)
            continue;
        if (s === '*') {
            if (!seen.has('*')) {
                seen.add('*');
                out.push('*');
            }
            continue;
        }
        const parsed = parsePlatformKey(s);
        let norm = s;
        if (parsed) {
            if (parsed.kind !== expectedKind)
                continue;
            norm = parsed.platform === 'qq' ? String(parsed.id) : `${parsed.platform}:${parsed.kind}:${parsed.id}`;
        }
        else {
            const mPlatShort = /^(qq|wechat):(\S+)$/i.exec(s);
            if (mPlatShort?.[1] && mPlatShort[2]) {
                const plat = mPlatShort[1].toLowerCase();
                const idPart = mPlatShort[2];
                norm = plat === 'qq' ? idPart : `${plat}:${expectedKind}:${idPart}`;
            }
        }
        const dedupKey = norm.toLowerCase();
        if (seen.has(dedupKey))
            continue;
        seen.add(dedupKey);
        out.push(norm);
        if (out.length >= 500)
            break;
    }
    return out;
}
/**
 * 规范化多行「每群精确到 QQ 号每日限额」规则文本（保留可读注释与换行，剔除控制字符）。
 */
export function sanitizePerGroupUserLimitsText(raw, fallback = '') {
    if (raw === undefined || raw === null)
        return String(fallback || '');
    return String(raw)
        .replace(/\0/g, '')
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .slice(0, 500)
        .join('\n')
        .slice(0, 24_000);
}
/**
 * 规范化生图白名单与限流配置（兼容嵌套 `raw.imagegenGuard` 或扁平字段合并）。
 */
export function normalizeImagegenGuardConfig(raw = {}, prev = DEFAULT_IMAGEGEN_GUARD_CONFIG) {
    const previous = isRecord(prev) ? prev : DEFAULT_IMAGEGEN_GUARD_CONFIG;
    const baseSrc = 'imagegenGuard' in previous && isRecord(previous.imagegenGuard) ? previous.imagegenGuard : previous;
    const top = isRecord(raw) ? raw : {};
    const nested = isRecord(top.imagegenGuard) ? top.imagegenGuard : {};
    const pick = (k) => (nested[k] !== undefined ? nested[k] : top[k]);
    const whitelistEnabled = pick('whitelistEnabled') !== undefined
        ? Boolean(pick('whitelistEnabled'))
        : Boolean(baseSrc.whitelistEnabled ?? DEFAULT_IMAGEGEN_GUARD_CONFIG.whitelistEnabled);
    const ownerExempt = pick('ownerExempt') !== undefined
        ? pick('ownerExempt') !== false
        : baseSrc.ownerExempt !== undefined
            ? baseSrc.ownerExempt !== false
            : true;
    const allowGroups = pick('allowGroups') !== undefined
        ? normalizeImagegenAllowList(pick('allowGroups'), 'group')
        : normalizeImagegenAllowList(baseSrc.allowGroups ?? [], 'group');
    const allowPrivate = pick('allowPrivate') !== undefined
        ? normalizeImagegenAllowList(pick('allowPrivate'), 'private')
        : normalizeImagegenAllowList(baseSrc.allowPrivate ?? [], 'private');
    const sessionCooldownSec = clampInt(pick('sessionCooldownSec'), 0, 3600, clampInt(baseSrc.sessionCooldownSec, 0, 3600, 0));
    const sessionHourlyLimit = clampInt(pick('sessionHourlyLimit'), 0, 200, clampInt(baseSrc.sessionHourlyLimit, 0, 200, 0));
    const globalDailyLimit = clampInt(pick('globalDailyLimit'), 0, 1000, clampInt(baseSrc.globalDailyLimit, 0, 1000, 0));
    const groupMemberDailyLimit = clampInt(pick('groupMemberDailyLimit'), 0, 1000, clampInt(baseSrc.groupMemberDailyLimit, 0, 1000, 0));
    const perGroupUserLimits = pick('perGroupUserLimits') !== undefined
        ? sanitizePerGroupUserLimitsText(pick('perGroupUserLimits'), '')
        : sanitizePerGroupUserLimitsText(baseSrc.perGroupUserLimits, '');
    return {
        whitelistEnabled,
        ownerExempt,
        allowGroups,
        allowPrivate,
        sessionCooldownSec,
        sessionHourlyLimit,
        globalDailyLimit,
        groupMemberDailyLimit,
        perGroupUserLimits,
    };
}
function normalizeRuleGroupKey(rawGroup) {
    const g = String(rawGroup ?? '').trim();
    if (!g)
        return '';
    if (g === '*')
        return '*';
    const parsed = parsePlatformKey(g);
    if (parsed && parsed.kind === 'group') {
        return parsed.platform === 'qq' ? String(parsed.id) : `${parsed.platform}:group:${parsed.id}`;
    }
    const mShort = /^(qq|wechat):(\S+)$/i.exec(g);
    if (mShort?.[1] && mShort[2]) {
        const plat = mShort[1].toLowerCase();
        return plat === 'qq' ? mShort[2] : `${plat}:group:${mShort[2]}`;
    }
    return g;
}
function normalizeRuleUserKey(rawUser) {
    const u = String(rawUser ?? '').trim();
    if (!u)
        return '';
    if (u === '*')
        return '*';
    const parsed = parsePlatformKey(u);
    if (parsed && parsed.kind === 'private')
        return String(parsed.id);
    return u;
}
/**
 * 解析 `群号:QQ号=每日张数` 规则列表（忽略空行与 `#` 开头注释行）。
 */
export function parsePerGroupUserLimits(rawText = '') {
    const lines = String(rawText ?? '')
        .replace(/\r\n?/g, '\n')
        .split('\n');
    const exactGroupUser = new Map();
    const exactGroupWildcard = new Map();
    const wildcardGroupExactUser = new Map();
    const rules = [];
    for (let idx = 0; idx < lines.length; idx += 1) {
        const rawLine = (lines[idx] ?? '').trim();
        if (!rawLine || rawLine.startsWith('#'))
            continue;
        const cleanLine = rawLine.replace(/\s+#.*$/, '').trim();
        const eqIdx = cleanLine.lastIndexOf('=');
        if (eqIdx <= 0)
            continue;
        const lhs = cleanLine.slice(0, eqIdx).trim();
        const rhs = cleanLine.slice(eqIdx + 1).trim();
        if (!/^\d+$/.test(rhs))
            continue;
        const limit = clampInt(Number(rhs), 0, 1000, 0);
        const colonIdx = lhs.lastIndexOf(':');
        if (colonIdx <= 0)
            continue;
        const groupKey = normalizeRuleGroupKey(lhs.slice(0, colonIdx));
        const userKey = normalizeRuleUserKey(lhs.slice(colonIdx + 1));
        if (!groupKey || !userKey)
            continue;
        const gLower = groupKey.toLowerCase();
        const uLower = userKey.toLowerCase();
        rules.push({ line: idx + 1, groupKey, userKey, limit });
        if (gLower !== '*' && uLower !== '*') {
            exactGroupUser.set(`${gLower}::${uLower}`, limit);
        }
        else if (gLower !== '*' && uLower === '*') {
            exactGroupWildcard.set(gLower, limit);
        }
        else if (gLower === '*' && uLower !== '*') {
            wildcardGroupExactUser.set(uLower, limit);
        }
    }
    return {
        rules,
        exactGroupUser,
        exactGroupWildcard,
        wildcardGroupExactUser,
    };
}
/**
 * 按 4 级优先级计算群成员单日生图配额：
 * 1. `精确群号:精确QQ号`
 * 2. `精确群号:*`
 * 3. `*:精确QQ号`
 * 4. `groupMemberDailyLimit`（0 表示不限制；而精确规则填 0 表示禁止该成员在该群生图）
 */
export function resolveGroupMemberDailyLimit({ guardCfg = DEFAULT_IMAGEGEN_GUARD_CONFIG, parsedRules = null, groupId = '', platform = 'qq', userId = '', } = {}) {
    const rulesObj = parsedRules || parsePerGroupUserLimits(guardCfg?.perGroupUserLimits || '');
    const rawGid = String(groupId ?? '').trim();
    const rawUid = String(userId ?? '').trim();
    const plat = String(platform || 'qq').toLowerCase();
    const groupCandidates = [];
    if (rawGid) {
        if (plat !== 'qq')
            groupCandidates.push(`${plat}:group:${rawGid}`.toLowerCase());
        groupCandidates.push(rawGid.toLowerCase());
        groupCandidates.push(`${plat}:group:${rawGid}`.toLowerCase());
    }
    const uLower = rawUid.toLowerCase();
    if (uLower) {
        for (const gk of groupCandidates) {
            const k = `${gk}::${uLower}`;
            if (rulesObj.exactGroupUser.has(k)) {
                const lim = rulesObj.exactGroupUser.get(k) ?? 0;
                return {
                    matched: true,
                    priority: 1,
                    source: 'exact_group_user',
                    limit: lim,
                    forbidden: lim === 0,
                    unlimited: false,
                };
            }
        }
    }
    for (const gk of groupCandidates) {
        if (rulesObj.exactGroupWildcard.has(gk)) {
            const lim = rulesObj.exactGroupWildcard.get(gk) ?? 0;
            return {
                matched: true,
                priority: 2,
                source: 'exact_group_wildcard',
                limit: lim,
                forbidden: lim === 0,
                unlimited: false,
            };
        }
    }
    if (uLower && rulesObj.wildcardGroupExactUser.has(uLower)) {
        const lim = rulesObj.wildcardGroupExactUser.get(uLower) ?? 0;
        return {
            matched: true,
            priority: 3,
            source: 'wildcard_group_user',
            limit: lim,
            forbidden: lim === 0,
            unlimited: false,
        };
    }
    const fallback = clampInt(guardCfg?.groupMemberDailyLimit, 0, 1000, 0);
    return {
        matched: false,
        priority: 4,
        source: 'default_group_member_limit',
        limit: fallback,
        forbidden: false,
        unlimited: fallback <= 0,
    };
}
export function resolveSessionDescriptor(sessionKey, fallbackPlatform = 'qq') {
    const parsed = parsePlatformKey(sessionKey);
    if (parsed) {
        const canonicalKey = parsed.platform === 'qq'
            ? `${parsed.kind}:${parsed.id}`
            : `${parsed.platform}:${parsed.kind}:${parsed.id}`;
        return {
            ok: true,
            platform: parsed.platform,
            kind: parsed.kind,
            id: String(parsed.id),
            canonicalKey,
        };
    }
    return {
        ok: false,
        platform: String(fallbackPlatform || 'qq').toLowerCase(),
        kind: '',
        id: '',
        canonicalKey: String(sessionKey || '').trim(),
    };
}
export function checkIsOwnerAccount({ cfg = {}, platform = 'qq', userId = '', isOwnerFlag = false, } = {}) {
    if (isOwnerFlag === true)
        return true;
    const uid = String(userId ?? '').trim();
    if (!uid)
        return false;
    const plat = String(platform || 'qq').toLowerCase();
    if (plat === 'wechat') {
        const wxOwners = [
            cfg?.wechat?.ownerWechatId,
            cfg?.wechat?.ownerId,
            cfg?.wechatDual?.ownerId,
            cfg?.wechatDual?.ownerWechatId,
        ]
            .map((x) => String(x ?? '').trim())
            .filter(Boolean);
        return wxOwners.includes(uid);
    }
    const ownerQq = String(cfg?.ownerQQ ?? '').trim();
    return Boolean(ownerQq && uid === ownerQq);
}
/**
 * 从会话状态与请求参数解析本次生图的触发成员与管理员身份（兼容私聊、群内引用、生图意图消息与当前唤醒发起人）。
 */
export function resolveTurnImageCallerContext({ st = null, cfg = {}, sessionKey = '', isOwnerSession = false, isOwnerUserFn = null, replyToMessageId = null, atUserId = null, nowMs = Date.now(), } = {}) {
    const desc = resolveSessionDescriptor(sessionKey);
    const checkUidOwner = (uid, explicitFlag = false) => {
        if (explicitFlag === true)
            return true;
        if (uid && typeof isOwnerUserFn === 'function' && isOwnerUserFn(uid, desc.platform))
            return true;
        return checkIsOwnerAccount({ cfg, platform: desc.platform, userId: uid });
    };
    if (desc.kind === 'private') {
        const isOwner = Boolean(isOwnerSession || checkUidOwner(desc.id));
        return { userId: desc.id, isOwner, source: 'private_peer' };
    }
    const unread = (Array.isArray(st?.unread) ? st.unread : []).filter((m) => m && !m.isSelf);
    const recent = (Array.isArray(st?.recentMessages) ? st.recentMessages : []).filter((m) => m && !m.isSelf);
    const repStr = String(replyToMessageId ?? '').trim();
    if (repStr) {
        const matches = (m) => String(m.messageId ?? '') === repStr || String(m.seq ?? '') === repStr;
        const hit = recent.findLast(matches) ?? unread.findLast(matches);
        if (hit) {
            const uid = String(hit.userId ?? hit.senderId ?? '').trim();
            return { userId: uid, isOwner: checkUidOwner(uid, hit.isOwner === true), source: 'reply_target' };
        }
    }
    const pool = unread.length > 0 ? unread : recent.slice(-5);
    const intentMsgs = pool.filter((m) => IMAGE_INTENT_HINT_RE.test(String(m.plain || m.text || '')));
    if (intentMsgs.length > 0) {
        const ownerIntent = intentMsgs.find((m) => checkUidOwner(String(m.userId ?? m.senderId ?? '').trim(), m.isOwner === true));
        if (ownerIntent) {
            const uid = String(ownerIntent.userId ?? ownerIntent.senderId ?? '').trim();
            return { userId: uid, isOwner: true, source: 'group_image_intent_owner', messageId: ownerIntent.messageId };
        }
        const lastIntent = intentMsgs[intentMsgs.length - 1];
        const uid = String(lastIntent?.userId ?? lastIntent?.senderId ?? '').trim();
        return {
            userId: uid,
            isOwner: checkUidOwner(uid, lastIntent?.isOwner === true),
            source: 'group_image_intent_member',
            messageId: lastIntent.messageId,
        };
    }
    if (st?.lastWakeOwnerCtx && nowMs - (Number(st.lastWakeOwnerCtx.at) || 0) < 15 * 60_000) {
        const uid = String(st.lastWakeOwnerCtx.triggerUserId || '').trim();
        const isOw = Boolean(st.lastWakeOwnerCtx.isOwner || checkUidOwner(uid));
        if (uid || isOw) {
            return { userId: uid, isOwner: isOw, source: 'wake_owner_ctx' };
        }
    }
    const cleanAt = atUserId !== undefined && atUserId !== null ? String(atUserId).trim() : '';
    if (cleanAt && cleanAt !== 'all') {
        return { userId: cleanAt, isOwner: checkUidOwner(cleanAt), source: 'at_target' };
    }
    if (pool.length > 0) {
        const latest = pool[pool.length - 1];
        const uid = String(latest?.userId ?? latest?.senderId ?? '').trim();
        return {
            userId: uid,
            isOwner: checkUidOwner(uid, latest?.isOwner === true),
            source: 'latest_speaker',
        };
    }
    return { userId: '', isOwner: Boolean(isOwnerSession), source: 'unknown' };
}
/**
 * 判断指定会话在当前生图白名单设置下是否允许生图。
 */
export function isSessionWhitelistedForImagegen(guardCfg = DEFAULT_IMAGEGEN_GUARD_CONFIG, { sessionKey = '', cfg = {}, callerUserId = '', isOwner = false } = {}) {
    const normCfg = normalizeImagegenGuardConfig(guardCfg);
    const desc = resolveSessionDescriptor(sessionKey);
    const effectiveOwner = Boolean(isOwner ||
        checkIsOwnerAccount({
            cfg,
            platform: desc.platform,
            userId: callerUserId || (desc.kind === 'private' ? desc.id : ''),
        }));
    if (effectiveOwner && normCfg.ownerExempt) {
        return { allowed: true, exemptedByOwner: true, reason: '' };
    }
    if (!normCfg.whitelistEnabled) {
        return { allowed: true, exemptedByOwner: false, reason: '' };
    }
    if (!desc.ok || (desc.kind !== 'group' && desc.kind !== 'private')) {
        return { allowed: false, exemptedByOwner: false, reason: '当前会话不在生图白名单内' };
    }
    const list = desc.kind === 'group' ? normCfg.allowGroups : normCfg.allowPrivate;
    const targetCandidates = new Set([
        '*',
        desc.id.toLowerCase(),
        `${desc.kind}:${desc.id}`.toLowerCase(),
        `${desc.platform}:${desc.kind}:${desc.id}`.toLowerCase(),
        `${desc.platform}:${desc.id}`.toLowerCase(),
    ]);
    const hit = list.some((entry) => targetCandidates.has(String(entry || '')
        .trim()
        .toLowerCase()));
    if (hit) {
        return { allowed: true, exemptedByOwner: false, reason: '' };
    }
    return {
        allowed: false,
        exemptedByOwner: false,
        reason: desc.kind === 'group'
            ? `生图白名单拦截：当前群聊 (${desc.id}) 未列入允许生图的群聊白名单。请勿再次调用生图工具重试，改用纯文字自然回复即可。`
            : `生图白名单拦截：当前私聊 (${desc.id}) 未列入允许生图的好友白名单。请勿再次调用生图工具重试，改用纯文字自然回复即可。`,
    };
}
export function getBeijingDateKey(nowMs) {
    const p = getBeijingParts(nowMs);
    return p?.dateStr || new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}
export function secondsUntilNextBeijingMidnight(nowMs) {
    const p = getBeijingParts(nowMs);
    if (!p)
        return 3600;
    const passedSec = (Number(p.hour) || 0) * 3600 + (Number(p.minute) || 0) * 60 + (Number('second' in p ? p.second : 0) || 0);
    return Math.max(1, 86_400 - passedSec);
}
