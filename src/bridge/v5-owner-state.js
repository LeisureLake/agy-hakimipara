import { VALID_OWNER_PROACTIVE_TIERS, normalizeOwnerProactiveSchedule, normalizeOwnerProactiveState, normalizeOwnerEventAlarm, deriveOwnerSleepWindow, getBeijingTimeParts, resolveOwnerProactiveSlot, } from '../owner-proactive.js';
import { computeReceptivityProfile } from '../autonomy-v20.js';
import { isGroupSessionKey } from '../platform-key.js';
import { isInNightQuietHours } from '../group-enhancements.js';
export function isTier(value) {
    return !!value && VALID_OWNER_PROACTIVE_TIERS.includes(value);
}
function logEntry(raw) {
    return raw && typeof raw === 'object'
        ? { ts: 'ts' in raw ? raw.ts : 0, text: 'text' in raw ? raw.text : '' }
        : { ts: 0, text: '' };
}
export function normalizeOwnerPorts({ rootDir, cfg, socialV2, convKey, boundedTimerDelay, readConfigObject, atomicWriteJson, getCurrentMode, getDshReady, isOnebotOnline, isWechatOnline = null, isOwnerQqSessionKey, isOwnerChatSessionKey = null, resolveOwnerWechatUid = null, proactiveTargetEnabled, getSocialV2State, saveSocialV2State, ensureWakeableV2, isConversationBusyV2, sendWakePromptV2, sqliteMemory = null, companionState = null, getCompanionSnapshot = null, getDailyScheduleSlot = null, isDesktopPetFocusMode = null, log = () => { }, }) {
    const checkOwnerChat = typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey;
    const checkWechatOnline = typeof isWechatOnline === 'function' ? isWechatOnline : () => false;
    return {
        rootDir,
        cfg,
        socialV2,
        convKey,
        boundedTimerDelay,
        readConfigObject,
        atomicWriteJson,
        getCurrentMode,
        getDshReady,
        isOnebotOnline,
        isWechatOnline,
        isOwnerQqSessionKey,
        isOwnerChatSessionKey,
        resolveOwnerWechatUid,
        proactiveTargetEnabled,
        getSocialV2State,
        saveSocialV2State,
        ensureWakeableV2,
        isConversationBusyV2,
        sendWakePromptV2,
        sqliteMemory,
        companionState,
        getCompanionSnapshot,
        getDailyScheduleSlot,
        isDesktopPetFocusMode,
        log,
        checkOwnerChat,
        checkWechatOnline,
    };
}
function createRouting({ cfg, convKey, resolveOwnerWechatUid, isOnebotOnline, checkWechatOnline, socialV2, checkOwnerChat, getSocialV2State, proactiveTargetEnabled, }) {
    function getOwnerProactiveSchedule() {
        return normalizeOwnerProactiveSchedule(cfg.socialV2?.proactive?.ownerSchedule);
    }
    function getOwnerCandidates() {
        const ownerQq = cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' ? String(cfg.ownerQQ).trim() : '';
        const ownerWx = typeof resolveOwnerWechatUid === 'function' ? String(resolveOwnerWechatUid() || '').trim() : '';
        const qqKey = ownerQq ? convKey('private', ownerQq, 'qq') : '';
        const wxKey = ownerWx ? convKey('private', ownerWx, 'wechat') : '';
        const primaryKey = qqKey || wxKey;
        return { ownerQq, ownerWx, qqKey, wxKey, primaryKey };
    }
    function isTargetKeyOnline(targetKey) {
        if (String(targetKey || '').startsWith('wechat:'))
            return Boolean(checkWechatOnline());
        return Boolean(isOnebotOnline());
    }
    function isAnyOwnerChannelOnline() {
        const { qqKey, wxKey } = getOwnerCandidates();
        if (qqKey && isOnebotOnline())
            return true;
        if (wxKey && checkWechatOnline())
            return true;
        return false;
    }
    /**
     * 按 `ownerSchedule.preferredPlatform` (`last_active` / `qq` / `wechat`) 与各通道在线状态，
     * 决定下一次主动搭话 / 催醒闹钟投递到哪一个主人私聊端。
     */
    function resolveOwnerProactiveTargetKey(hintKey = '', { honorExplicitHint = false } = {}) {
        const { qqKey, wxKey } = getOwnerCandidates();
        if (honorExplicitHint && hintKey && checkOwnerChat(hintKey))
            return hintKey;
        if (qqKey && !wxKey)
            return qqKey;
        if (wxKey && !qqKey)
            return wxKey;
        if (!qqKey && !wxKey)
            return '';
        const sched = getOwnerProactiveSchedule();
        const qqOnline = Boolean(isOnebotOnline());
        const wxOnline = Boolean(checkWechatOnline());
        const lastAct = (k) => {
            const s = k ? socialV2.conversations.get(k) : null;
            return s ? Math.max(Number(s.lastIncomingAt) || 0, Number(s.lastAiReplyAt) || 0) : 0;
        };
        let desired = 'qq';
        if (sched.preferredPlatform === 'wechat') {
            desired = 'wechat';
        }
        else if (sched.preferredPlatform === 'qq') {
            desired = 'qq';
        }
        else {
            const qqTs = lastAct(qqKey);
            const wxTs = lastAct(wxKey);
            if (wxTs > qqTs)
                desired = 'wechat';
            else if (qqTs > wxTs)
                desired = 'qq';
            else if (hintKey && String(hintKey).startsWith('wechat:'))
                desired = 'wechat';
            else if (!qqOnline && wxOnline)
                desired = 'wechat';
        }
        if (desired === 'wechat') {
            if (wxOnline || !qqOnline)
                return wxKey;
            return qqKey;
        }
        if (qqOnline || !wxOnline)
            return qqKey;
        return wxKey;
    }
    function getOwnerPrivateSessionKey() {
        return resolveOwnerProactiveTargetKey();
    }
    function getCanonicalOwnerTimerHost() {
        const { primaryKey } = getOwnerCandidates();
        if (!primaryKey)
            return { hostKey: '', hostSt: null };
        return { hostKey: primaryKey, hostSt: getSocialV2State(primaryKey) };
    }
    function isOwnerProactiveAnyTargetEnabled() {
        const { qqKey, wxKey } = getOwnerCandidates();
        if (qqKey && proactiveTargetEnabled(qqKey))
            return true;
        if (wxKey && proactiveTargetEnabled(wxKey))
            return true;
        return false;
    }
    return {
        getOwnerProactiveSchedule,
        getOwnerCandidates,
        isTargetKeyOnline,
        isAnyOwnerChannelOnline,
        resolveOwnerProactiveTargetKey,
        getOwnerPrivateSessionKey,
        getCanonicalOwnerTimerHost,
        isOwnerProactiveAnyTargetEnabled,
    };
}
function normalizeLocalOwnerProactiveObject(st) {
    if (!st.ownerProactive || typeof st.ownerProactive !== 'object') {
        st.ownerProactive = normalizeOwnerProactiveState();
    }
    if (!Array.isArray(st.ownerProactive.logs))
        st.ownerProactive.logs = [];
    if (!Array.isArray(st.ownerProactive.eventAlarms))
        st.ownerProactive.eventAlarms = [];
    if (!Array.isArray(st.ownerProactive.recentProactiveEvents))
        st.ownerProactive.recentProactiveEvents = [];
    if (!Array.isArray(st.ownerProactive.receptivityHistory))
        st.ownerProactive.receptivityHistory = [];
    if (!Array.isArray(st.ownerProactive.thoughtOutbox))
        st.ownerProactive.thoughtOutbox = [];
    if (!(st.ownerAlarmTimers instanceof Map))
        st.ownerAlarmTimers = new Map();
    return st.ownerProactive;
}
function mergeSiblingOwnerProactiveInto(canonOp, siblingOp) {
    if (!siblingOp || typeof siblingOp !== 'object' || siblingOp === canonOp)
        return;
    canonOp.lastChatTime = Math.max(Number(canonOp.lastChatTime) || 0, Number(siblingOp.lastChatTime) || 0);
    canonOp.lastOwnerIncomingAt = Math.max(Number(canonOp.lastOwnerIncomingAt) || 0, Number(siblingOp.lastOwnerIncomingAt) || 0);
    canonOp.lastFarewellAt = Math.max(Number(canonOp.lastFarewellAt) || 0, Number(siblingOp.lastFarewellAt) || 0);
    canonOp.ownerGoodnightAt = Math.max(Number(canonOp.ownerGoodnightAt) || 0, Number(siblingOp.ownerGoodnightAt) || 0);
    canonOp.tempActiveUntil = Math.max(Number(canonOp.tempActiveUntil) || 0, Number(siblingOp.tempActiveUntil) || 0);
    if (!canonOp.lastSpecialDayGreetTag && siblingOp.lastSpecialDayGreetTag) {
        canonOp.lastSpecialDayGreetTag = String(siblingOp.lastSpecialDayGreetTag);
    }
    const canonSleepTs = Math.max(Number(canonOp.sleepEnteredAt) || 0, Number(canonOp.lastWokeUpAt) || 0);
    const sibSleepTs = Math.max(Number(siblingOp.sleepEnteredAt) || 0, Number(siblingOp.lastWokeUpAt) || 0);
    if (sibSleepTs > canonSleepTs) {
        canonOp.isSleeping = siblingOp.isSleeping === true;
        canonOp.sleepEnteredAt = Number(siblingOp.sleepEnteredAt) || canonOp.sleepEnteredAt;
        canonOp.lastWokeUpAt = Number(siblingOp.lastWokeUpAt) || canonOp.lastWokeUpAt;
        canonOp.wakeUpAt = Number(siblingOp.wakeUpAt) || canonOp.wakeUpAt;
        canonOp.morningAlarmSent = siblingOp.morningAlarmSent === true;
    }
    if (Array.isArray(siblingOp.eventAlarms) && siblingOp.eventAlarms.length) {
        const seenIds = new Set((canonOp.eventAlarms || []).map((a) => a?.id).filter(Boolean));
        for (const a of siblingOp.eventAlarms) {
            if (a && a.status === 'active' && a.id && !seenIds.has(a.id)) {
                seenIds.add(a.id);
                canonOp.eventAlarms.push(normalizeOwnerEventAlarm(a));
            }
        }
        if (canonOp.eventAlarms.length > 20) {
            canonOp.eventAlarms = canonOp.eventAlarms.slice(-20);
        }
    }
    if (Array.isArray(siblingOp.logs) && siblingOp.logs.length) {
        const existingTexts = new Set((canonOp.logs || []).map((l) => `${logEntry(l).ts || 0}:${logEntry(l).text || ''}`));
        const mergedLogs = [...(canonOp.logs || [])];
        for (const l of siblingOp.logs) {
            if (!l || typeof l !== 'object')
                continue;
            const sig = `${logEntry(l).ts || 0}:${logEntry(l).text || ''}`;
            if (!existingTexts.has(sig)) {
                existingTexts.add(sig);
                mergedLogs.push(l);
            }
        }
        mergedLogs.sort((a, b) => (Number(logEntry(a).ts) || 0) - (Number(logEntry(b).ts) || 0));
        canonOp.logs = mergedLogs.slice(-60);
    }
}
function createOwnerStore({ socialV2, getSocialV2State, checkOwnerChat, log, saveSocialV2State }, { getOwnerCandidates }) {
    function ensureOwnerProactiveState(st) {
        if (!st)
            return normalizeOwnerProactiveState();
        const { qqKey, wxKey, primaryKey } = getOwnerCandidates();
        if (primaryKey) {
            const primarySt = getSocialV2State(primaryKey);
            const canonOp = normalizeLocalOwnerProactiveObject(primarySt);
            const qqSt = qqKey ? socialV2.conversations.get(qqKey) : null;
            const wxSt = wxKey ? socialV2.conversations.get(wxKey) : null;
            const isOwnerSt = st === primarySt || st === qqSt || st === wxSt || (st.key && checkOwnerChat(st.key));
            if (isOwnerSt) {
                for (const sibSt of [qqSt, wxSt, st]) {
                    if (!sibSt || sibSt === primarySt)
                        continue;
                    if (!(sibSt.ownerAlarmTimers instanceof Map))
                        sibSt.ownerAlarmTimers = new Map();
                    if (sibSt.ownerProactive && sibSt.ownerProactive !== canonOp) {
                        mergeSiblingOwnerProactiveInto(canonOp, sibSt.ownerProactive);
                    }
                    sibSt.ownerProactive = canonOp;
                    if (sibSt.proactiveTimer) {
                        clearTimeout(sibSt.proactiveTimer);
                        sibSt.proactiveTimer = null;
                    }
                    if (sibSt.ownerWakeUpTimer) {
                        clearTimeout(sibSt.ownerWakeUpTimer);
                        sibSt.ownerWakeUpTimer = null;
                    }
                    if (sibSt.ownerAlarmTimers.size > 0) {
                        for (const t of sibSt.ownerAlarmTimers.values())
                            clearTimeout(t);
                        sibSt.ownerAlarmTimers.clear();
                    }
                }
                return canonOp;
            }
        }
        return normalizeLocalOwnerProactiveObject(st);
    }
    function pushOwnerProactiveLog(st, message) {
        const op = ensureOwnerProactiveState(st);
        const bj = getBeijingTimeParts(Date.now());
        const line = `[${bj.hhmm}] ${String(message || '').trim()}`;
        op.logs.push({ ts: Date.now(), time: bj.hhmm, text: line });
        if (op.logs.length > 60)
            op.logs.splice(0, op.logs.length - 60);
        log(`[ownerProactive] ${line}`);
        saveSocialV2State();
        return line;
    }
    return { ensureOwnerProactiveState, pushOwnerProactiveLog };
}
function createRecentContext({ cfg, socialV2, getSocialV2State }, { getOwnerCandidates }, { ensureOwnerProactiveState }) {
    function getCombinedOwnerContextV2() {
        const { qqKey, wxKey, primaryKey } = getOwnerCandidates();
        const qqSt = qqKey ? socialV2.conversations.get(qqKey) : null;
        const wxSt = wxKey ? socialV2.conversations.get(wxKey) : null;
        const primarySt = primaryKey ? getSocialV2State(primaryKey) : null;
        const op = primarySt ? ensureOwnerProactiveState(primarySt) : normalizeOwnerProactiveState();
        let lastOwnerAt = Math.max(Number(qqSt?.lastIncomingAt) || 0, Number(wxSt?.lastIncomingAt) || 0);
        let lastAiAt = Math.max(Number(qqSt?.lastAiReplyAt) || 0, Number(wxSt?.lastAiReplyAt) || 0);
        let lastOwnerGroupActiveAt = 0;
        let lastOwnerGroupSnippet = '';
        const combined = [];
        if (Array.isArray(qqSt?.recentMessages)) {
            for (const m of qqSt.recentMessages.slice(-20)) {
                if (m)
                    combined.push(m);
            }
        }
        if (Array.isArray(wxSt?.recentMessages)) {
            for (const m of wxSt.recentMessages.slice(-20)) {
                if (m)
                    combined.push(m);
            }
        }
        // #281: 感知白名单群聊中近期与主人的互动，避免群里刚聊完私聊却误判失联/睡醒没
        if (cfg?.socialV2?.context?.privateReadGroupMemory !== false && socialV2?.conversations instanceof Map) {
            const nowMs = Date.now();
            const recentGroupWindowMs = 6 * 3600_000;
            const snippetWindowMs = 2 * 3600_000;
            for (const [gKey, gSt] of socialV2.conversations.entries()) {
                if (!gSt || !isGroupSessionKey(gKey))
                    continue;
                const msgs = Array.isArray(gSt.recentMessages) ? gSt.recentMessages.slice(-20) : [];
                let groupOwnerLastAt = 0;
                let groupOwnerLastText = '';
                let groupAiNearOwnerAt = 0;
                for (const m of msgs) {
                    if (!m)
                        continue;
                    const ts = Number(m.time || m.at) || 0;
                    if (!ts || nowMs - ts > recentGroupWindowMs)
                        continue;
                    if (m.isOwner) {
                        if (ts > groupOwnerLastAt) {
                            groupOwnerLastAt = ts;
                            groupOwnerLastText = String(m.plain || m.text || '')
                                .trim()
                                .slice(0, 60);
                        }
                    }
                    else if (m.isSelf && groupOwnerLastAt > 0 && Math.abs(ts - groupOwnerLastAt) <= 15 * 60_000) {
                        if (ts > groupAiNearOwnerAt)
                            groupAiNearOwnerAt = ts;
                    }
                }
                if (groupOwnerLastAt > lastOwnerAt)
                    lastOwnerAt = groupOwnerLastAt;
                if (groupOwnerLastAt > lastOwnerGroupActiveAt) {
                    lastOwnerGroupActiveAt = groupOwnerLastAt;
                    lastOwnerGroupSnippet = groupOwnerLastText;
                }
                if (groupAiNearOwnerAt > lastAiAt)
                    lastAiAt = groupAiNearOwnerAt;
                if (groupOwnerLastAt > 0 && nowMs - groupOwnerLastAt <= snippetWindowMs) {
                    for (const m of msgs.slice(-6)) {
                        if (!m || (!m.isOwner && !m.isSelf))
                            continue;
                        const ts = Number(m.time || m.at) || 0;
                        if (!ts || nowMs - ts > snippetWindowMs)
                            continue;
                        const rawText = String(m.plain || m.text || '').trim();
                        if (!rawText)
                            continue;
                        combined.push({
                            ...m,
                            text: `[群聊] ${rawText}`,
                            plain: `[群聊] ${rawText}`,
                            time: ts,
                        });
                    }
                }
            }
        }
        const lastChatTime = Math.max(Number(op.lastChatTime) || 0, lastOwnerAt, lastAiAt);
        combined.sort((a, b) => (Number(a?.time || a?.at) || 0) - (Number(b?.time || b?.at) || 0));
        return {
            op,
            lastOwnerAt,
            lastAiAt,
            lastChatTime,
            lastOwnerGroupActiveAt,
            lastOwnerGroupSnippet,
            recentMessages: combined.slice(-24),
        };
    }
    return getCombinedOwnerContextV2;
}
function clearOwnerWakeUpTimer(st) {
    if (st && st.ownerWakeUpTimer) {
        clearTimeout(st.ownerWakeUpTimer);
        st.ownerWakeUpTimer = null;
    }
}
function clearOwnerAlarmTimers(st) {
    if (st?.ownerAlarmTimers instanceof Map) {
        for (const timer of st.ownerAlarmTimers.values())
            clearTimeout(timer);
        st.ownerAlarmTimers.clear();
    }
}
function clearOwnerProactiveTimerOnly(st) {
    if (st && st.proactiveTimer) {
        clearTimeout(st.proactiveTimer);
        st.proactiveTimer = null;
    }
    if (st?.ownerProactive)
        st.ownerProactive.proactiveNextAt = 0;
}
/** 解析北京时间 HH:MM 或 YYYY-MM-DD HH:MM 为目标时间戳 */
function parseBeijingTargetTime(rawStr, now = Date.now()) {
    const s = String(rawStr || '').trim();
    if (!s)
        return 0;
    const fullM = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})$/.exec(s);
    if (fullM) {
        const ts = Date.UTC(Number(fullM[1]), Number(fullM[2]) - 1, Number(fullM[3]), Number(fullM[4]) - 8, Number(fullM[5]), 0);
        return Number.isFinite(ts) ? ts : 0;
    }
    const hm = /^(\d{1,2}):(\d{1,2})$/.exec(s);
    if (hm) {
        const h = Math.min(23, Math.max(0, Number(hm[1])));
        const m = Math.min(59, Math.max(0, Number(hm[2])));
        const bj = getBeijingTimeParts(now);
        let ts = Date.UTC(bj.year, bj.month - 1, bj.day, h - 8, m, 0);
        if (ts <= now + 30 * 1000)
            ts += 24 * 3600 * 1000;
        return ts;
    }
    return 0;
}
export function createOwnerContext(ports) {
    const routing = createRouting(ports);
    const store = createOwnerStore(ports, routing);
    const getCombinedOwnerContextV2 = createRecentContext(ports, routing, store);
    const { ensureOwnerProactiveState } = store;
    const { cfg } = ports;
    function computeOwnerProactiveEffectiveState(st, sched, now = Date.now()) {
        const op = ensureOwnerProactiveState(st);
        const combined = getCombinedOwnerContextV2();
        const resolved = resolveOwnerProactiveSlot(sched, now);
        const isTempActive = resolved.tierKey === 'sleep' && op.tempActiveUntil > now;
        const effectiveTierKey = isTempActive ? sched.daytimeUnlockTier : resolved.tierKey;
        const effectiveTierCfg = (isTier(effectiveTierKey) ? sched.tiers[effectiveTierKey] : null) || sched.tiers.mid;
        const lastChat = Math.max(Number(combined.lastChatTime) || 0, Number(st?.lastIncomingAt) || 0, Number(st?.lastAiReplyAt) || 0);
        const cooldownUntil = lastChat > 0 ? lastChat + sched.cooldownMs : 0;
        const receptivity = computeReceptivityProfile(op.receptivityHistory, now, sched.maxUnanswered);
        const effMaxUnanswered = receptivity.effectiveMaxUnanswered;
        let statusMode = 'active';
        if (cfg.socialV2?.proactive?.ownerPrivateEnabled !== true)
            statusMode = 'disabled';
        else if (op.isSleeping)
            statusMode = 'sleeping';
        else if (op.unansweredProactiveCount >= effMaxUnanswered)
            statusMode = 'paused_unanswered';
        else if (isTempActive)
            statusMode = 'temp_active';
        else if (resolved.tierKey === 'sleep')
            statusMode = 'slot_sleep';
        return {
            op,
            resolved,
            isTempActive,
            effectiveTierKey,
            effectiveTierCfg,
            lastChat,
            lastOwnerAt: Math.max(Number(combined.lastOwnerAt) || 0, Number(st?.lastIncomingAt) || 0),
            lastAiAt: Math.max(Number(combined.lastAiAt) || 0, Number(st?.lastAiReplyAt) || 0),
            recentMessages: combined.recentMessages,
            cooldownUntil,
            receptivity,
            effMaxUnanswered,
            statusMode,
        };
    }
    return {
        ...ports,
        ...routing,
        ...store,
        getCombinedOwnerContextV2,
        computeOwnerProactiveEffectiveState,
        clearOwnerWakeUpTimer,
        clearOwnerAlarmTimers,
        clearOwnerProactiveTimerOnly,
        parseBeijingTargetTime,
    };
}
