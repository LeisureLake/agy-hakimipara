import crypto from 'node:crypto';
import { DEFAULT_IMAGEGEN_GUARD_CONFIG, normalizeImagegenAllowList, sanitizePerGroupUserLimitsText, normalizeImagegenGuardConfig, parsePerGroupUserLimits, resolveGroupMemberDailyLimit, resolveTurnImageCallerContext, isSessionWhitelistedForImagegen, resolveSessionDescriptor, checkIsOwnerAccount, getBeijingDateKey, secondsUntilNextBeijingMidnight, } from './v5/imagegen-policy.js';
export { DEFAULT_IMAGEGEN_GUARD_CONFIG, normalizeImagegenAllowList, sanitizePerGroupUserLimitsText, normalizeImagegenGuardConfig, parsePerGroupUserLimits, resolveGroupMemberDailyLimit, resolveTurnImageCallerContext, isSessionWhitelistedForImagegen, };
function evaluateLimits(state, params) {
    const { desc, guardCfg, uid, dayKey, now, sk, commit } = params;
    const { memberDailyTokens, sessionTokens, globalDailyTokens } = state; // 2. 群成员精确禁令 (`=0`) 与单群单人每日上限先行校验（被明确禁用的群友直接 403）
    let memberKey = '';
    let memberLimitInfo = null;
    if (desc.kind === 'group') {
        const parsedRules = parsePerGroupUserLimits(guardCfg.perGroupUserLimits);
        memberLimitInfo = resolveGroupMemberDailyLimit({
            guardCfg,
            parsedRules,
            groupId: desc.id,
            platform: desc.platform,
            userId: uid,
        });
        if (memberLimitInfo.forbidden) {
            return {
                allowed: false,
                exemptedByOwner: false,
                status: 403,
                code: 'group_member_forbidden',
                error: `生图配额限制：当前群成员 (${uid || '未知'}) 在本群的每日生图配额已设为 0（禁止生图）。请勿再次调用生图工具重试，改用纯文字回复即可。`,
                retryAfterSeconds: 0,
                reservation: null,
            };
        }
        if (!memberLimitInfo.unlimited && uid) {
            const gNorm = desc.platform === 'qq' ? desc.id : `${desc.platform}:group:${desc.id}`;
            memberKey = `${dayKey}::${gNorm.toLowerCase()}::${uid.toLowerCase()}`;
            const curMemberList = (memberDailyTokens.get(memberKey) || []).filter((t) => !t.rolledBack);
            if (curMemberList.length >= memberLimitInfo.limit) {
                const retrySec = secondsUntilNextBeijingMidnight(now);
                return {
                    allowed: false,
                    exemptedByOwner: false,
                    status: 429,
                    code: 'group_member_daily_limit',
                    error: `生图限流：成员 (${uid}) 今日在本群已达生图上限（${memberLimitInfo.limit} 张/日）。请勿再次调用生图工具重试，改用纯文字说明即可。`,
                    retryAfterSeconds: retrySec,
                    reservation: null,
                };
            }
        }
    }
    // 3. 单会话冷却（秒）
    const sessList = (sessionTokens.get(sk) || []).filter((t) => !t.rolledBack);
    const latest = sessList.at(-1);
    if (latest && !latest.cooldownCleared && guardCfg.sessionCooldownSec > 0) {
        const latestAt = latest.at;
        const cooldownMs = guardCfg.sessionCooldownSec * 1000;
        const elapsed = now - latestAt;
        if (elapsed < cooldownMs) {
            const retrySec = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
            return {
                allowed: false,
                exemptedByOwner: false,
                status: 429,
                code: 'session_cooldown',
                error: `生图冷却中：当前会话两次生图需间隔 ${guardCfg.sessionCooldownSec} 秒（还需等待约 ${retrySec} 秒）。请勿在本轮重复调用生图工具，直接用文字回复即可。`,
                retryAfterSeconds: retrySec,
                reservation: null,
            };
        }
    }
    // 4. 单会话每小时上限（张）
    if (guardCfg.sessionHourlyLimit > 0) {
        const withinHour = sessList.filter((t) => now - t.at < 3_600_000);
        if (withinHour.length >= guardCfg.sessionHourlyLimit) {
            const oldestAt = withinHour[0]?.at ?? now;
            const retrySec = Math.max(1, Math.ceil((3_600_000 - (now - oldestAt)) / 1000));
            return {
                allowed: false,
                exemptedByOwner: false,
                status: 429,
                code: 'session_hourly_limit',
                error: `生图限流：当前会话最近 1 小时生图已达上限（${guardCfg.sessionHourlyLimit} 张/小时，约 ${retrySec} 秒后释放名额）。请勿再次调用生图工具重试，改用纯文字回复即可。`,
                retryAfterSeconds: retrySec,
                reservation: null,
            };
        }
    }
    // 5. 全局每日上限（张）
    const globalList = (globalDailyTokens.get(dayKey) || []).filter((t) => !t.rolledBack);
    if (guardCfg.globalDailyLimit > 0 && globalList.length >= guardCfg.globalDailyLimit) {
        const retrySec = secondsUntilNextBeijingMidnight(now);
        return {
            allowed: false,
            exemptedByOwner: false,
            status: 429,
            code: 'global_daily_limit',
            error: `生图限流：今日全局生图总张数已达上限（${guardCfg.globalDailyLimit} 张/日）。请勿再次调用生图工具重试，改用纯文字回复即可。`,
            retryAfterSeconds: retrySec,
            reservation: null,
        };
    }
    if (!commit) {
        return {
            allowed: true,
            exemptedByOwner: false,
            status: 200,
            code: 'ok',
            error: '',
            retryAfterSeconds: 0,
            reservation: null,
        };
    }
    const tokenObj = {
        id: `ig_${crypto.randomBytes(6).toString('hex')}`,
        at: now,
        sessionKey: sk,
        dayKey,
        memberKey,
        rolledBack: false,
    };
    const nextSess = [...sessList, tokenObj];
    sessionTokens.set(sk, nextSess);
    globalDailyTokens.set(dayKey, [...globalList, tokenObj]);
    if (memberKey) {
        const curM = (memberDailyTokens.get(memberKey) || []).filter((t) => !t.rolledBack);
        memberDailyTokens.set(memberKey, [...curM, tokenObj]);
    }
    return {
        allowed: true,
        exemptedByOwner: false,
        status: 200,
        code: 'ok',
        error: '',
        retryAfterSeconds: 0,
        reservation: tokenObj,
    };
}
function createGuardState() {
    const sessionTokens = new Map();
    const globalDailyTokens = new Map();
    const memberDailyTokens = new Map();
    function pruneOldRecords(nowMs, activeDayKey) {
        const hourCutoff = nowMs - 3_600_000;
        for (const [sk, list] of sessionTokens.entries()) {
            const kept = list.filter((t) => !t.rolledBack && nowMs - t.at < 3_600_000 && t.at >= hourCutoff);
            if (kept.length > 0)
                sessionTokens.set(sk, kept);
            else
                sessionTokens.delete(sk);
        }
        for (const dk of [...globalDailyTokens.keys()]) {
            if (dk !== activeDayKey)
                globalDailyTokens.delete(dk);
        }
        for (const mk of [...memberDailyTokens.keys()]) {
            if (!mk.startsWith(`${activeDayKey}::`))
                memberDailyTokens.delete(mk);
        }
    }
    return { pruneOldRecords, sessionTokens, globalDailyTokens, memberDailyTokens };
}
function createEvaluator(state, { getConfig, getRootCfg, nowFn }) {
    const { pruneOldRecords } = state;
    function evaluateInternal({ sessionKey = '', callerUserId = '', isOwner = false, commit = true, nowMs = undefined, } = {}) {
        const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : nowFn();
        const guardCfg = normalizeImagegenGuardConfig(getConfig?.() || DEFAULT_IMAGEGEN_GUARD_CONFIG);
        const rootCfg = getRootCfg?.() || {};
        const desc = resolveSessionDescriptor(sessionKey);
        const sk = desc.canonicalKey || String(sessionKey || '').trim();
        const uid = String(callerUserId ?? '').trim() || (desc.kind === 'private' ? desc.id : '');
        const effectiveOwner = Boolean(isOwner || checkIsOwnerAccount({ cfg: rootCfg, platform: desc.platform, userId: uid }));
        const dayKey = getBeijingDateKey(now);
        pruneOldRecords(now, dayKey);
        if (effectiveOwner && guardCfg.ownerExempt) {
            return {
                allowed: true,
                exemptedByOwner: true,
                status: 200,
                code: 'owner_exempt',
                error: '',
                retryAfterSeconds: 0,
                reservation: null,
            };
        }
        // 1. 生图白名单门控
        const wl = isSessionWhitelistedForImagegen(guardCfg, {
            sessionKey: sk,
            cfg: rootCfg,
            callerUserId: uid,
            isOwner: effectiveOwner,
        });
        if (!wl.allowed) {
            return {
                allowed: false,
                exemptedByOwner: false,
                status: 403,
                code: 'whitelist_denied',
                error: wl.reason,
                retryAfterSeconds: 0,
                reservation: null,
            };
        }
        return evaluateLimits(state, { desc, guardCfg, uid, dayKey, now, sk, commit });
    }
    return evaluateInternal;
}
/**
 * 创建带原子预占与失败无损回滚的生图白名单与限流状态机。
 */
export function createImagegenGuard({ getConfig = () => DEFAULT_IMAGEGEN_GUARD_CONFIG, getRootCfg = () => ({}), nowFn = () => Date.now(), } = {}) {
    const state = createGuardState();
    const { pruneOldRecords, sessionTokens, globalDailyTokens, memberDailyTokens } = state;
    const evaluateInternal = createEvaluator(state, { getConfig, getRootCfg, nowFn });
    function reserve(opts = {}) {
        return evaluateInternal({ ...opts, commit: true });
    }
    function check(opts = {}) {
        return evaluateInternal({ ...opts, commit: false });
    }
    function rollback(reservation) {
        if (!reservation || typeof reservation !== 'object' || reservation.rolledBack)
            return false;
        reservation.rolledBack = true;
        const { sessionKey: sk, dayKey, memberKey } = reservation;
        function release(pool, key) {
            if (!key)
                return;
            const list = pool.get(key);
            if (!list)
                return;
            const kept = list.filter((t) => t !== reservation && !t.rolledBack);
            if (kept.length)
                pool.set(key, kept);
            else
                pool.delete(key);
        }
        release(sessionTokens, sk);
        release(globalDailyTokens, dayKey);
        release(memberDailyTokens, memberKey);
        return true;
    }
    function isSessionWhitelisted(opts = {}) {
        const guardCfg = normalizeImagegenGuardConfig(getConfig?.() || DEFAULT_IMAGEGEN_GUARD_CONFIG);
        const rootCfg = getRootCfg?.() || {};
        return isSessionWhitelistedForImagegen(guardCfg, {
            cfg: rootCfg,
            ...opts,
        });
    }
    // Preserve quota accounting, even if the newest reservation is rolled back.
    function clearCooldown(key = '') {
        const target = key ? resolveSessionDescriptor(key).canonicalKey || key : '';
        let cleared = 0;
        for (const [session, tokens] of sessionTokens) {
            if (target && target !== session)
                continue;
            if (!tokens.some(t => !t.rolledBack && !t.cooldownCleared))
                continue;
            for (const token of tokens)
                token.cooldownCleared = true;
            cleared++;
        }
        return cleared;
    }
    function resetAll() {
        sessionTokens.clear();
        globalDailyTokens.clear();
        memberDailyTokens.clear();
    }
    function getStats(nowMs) {
        const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : nowFn();
        const dayKey = getBeijingDateKey(now);
        pruneOldRecords(now, dayKey);
        const globalUsedToday = (globalDailyTokens.get(dayKey) || []).filter((t) => !t.rolledBack).length;
        return {
            dayKey,
            globalUsedToday,
            activeSessions: sessionTokens.size,
            activeMemberBuckets: memberDailyTokens.size,
        };
    }
    return {
        check,
        reserve,
        rollback,
        isSessionWhitelisted,
        clearCooldown,
        resetAll,
        getStats,
    };
}
