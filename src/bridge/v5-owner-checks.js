import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { deriveOwnerSleepWindow, classifyOwnerProactiveEvent, getBeijingTimeParts, validateOwnerScheduleCoverage, } from '../owner-proactive.js';
import { claimNextOutboxThought, enqueueOutboxThought, evaluateLocalZeroTokenProactiveGate, getActiveTransientUserState, normalizeThoughtOutbox, transitionOutboxThought, } from '../autonomy-v20.js';
import { resolveCircadianPhase } from '../companion-state.js';
import {} from './v5-owner-state.js';
function pendingPromises({ sqliteMemory }, deliveryKey, now) {
    const duePromises = typeof sqliteMemory?.listDuePromises === 'function'
        ? sqliteMemory.listDuePromises({ scope: deliveryKey, nowMs: now, limit: 3 })
        : [];
    return duePromises;
}
function upcomingDays({ sqliteMemory }, deliveryKey, now) {
    const upcomingSpecialDays = typeof sqliteMemory?.listUpcomingSpecialDays === 'function'
        ? sqliteMemory.listUpcomingSpecialDays({ scope: deliveryKey, withinDays: 0, nowMs: now })
        : [];
    return upcomingSpecialDays;
}
function idleFact({ sqliteMemory }, deliveryKey, now) {
    const dormantFact = typeof sqliteMemory?.pickDormantFact === 'function'
        ? sqliteMemory.pickDormantFact({
            scope: deliveryKey,
            minIdleDays: 7,
            includeDm: true,
            nowMs: now,
        })
        : null;
    return dormantFact;
}
function bootPolicy(ctx, deliveryKey, sched, now, info, duePromises) {
    const { op } = info;
    const { getCompanionSnapshot, companionState } = ctx;
    const circCtx = {
        sleepWindow: deriveOwnerSleepWindow(sched),
        isSleeping: Boolean(op.isSleeping),
        lastWokeUpAt: Number(op.lastWokeUpAt) || 0,
    };
    const companionSnapshot = typeof getCompanionSnapshot === 'function'
        ? getCompanionSnapshot(now, circCtx)
        : (companionState?.getSnapshot?.(now, circCtx) ?? null);
    const upcomingSpecialDays = upcomingDays(ctx, deliveryKey, now);
    const preCandidate = classifyOwnerProactiveEvent({
        nowTs: now,
        schedule: sched,
        op,
        lastChatTime: info.lastChat,
        lastOwnerAt: info.lastOwnerAt,
        recentMessages: info.recentMessages,
        companionSnapshot,
        duePromises,
        upcomingSpecialDays,
        transientUserState: op.transientUserState,
    });
    const localGate = evaluateLocalZeroTokenProactiveGate({
        nowTs: now,
        op,
        candidateEvent: preCandidate,
        duePromises,
        socialEnergy: companionSnapshot?.mood?.social ?? 0.88,
        force: false,
    });
    return localGate;
}
function runStartupCheck(ctx, source) {
    const { computeOwnerProactiveEffectiveState, resolveOwnerProactiveTargetKey, proactiveTargetEnabled, socialV2, getCurrentMode, isTargetKeyOnline, getCanonicalOwnerTimerHost, getSocialV2State, getOwnerProactiveSchedule, isDesktopPetFocusMode, pushOwnerProactiveLog, isConversationBusyV2, ensureWakeableV2, sendWakePromptV2, log, } = ctx;
    const deliveryKey = resolveOwnerProactiveTargetKey();
    if (!deliveryKey ||
        !proactiveTargetEnabled(deliveryKey) ||
        socialV2.paused ||
        getCurrentMode() !== 'reserved2')
        return;
    if (!isTargetKeyOnline(deliveryKey))
        return;
    const { hostSt } = getCanonicalOwnerTimerHost();
    const deliverySt = getSocialV2State(deliveryKey);
    const logSt = hostSt || deliverySt;
    const sched = getOwnerProactiveSchedule();
    const now = Date.now();
    const info = computeOwnerProactiveEffectiveState(deliverySt, sched, now);
    const { op, resolved, isTempActive, effectiveTierKey, effectiveTierCfg, lastChat, cooldownUntil } = info;
    const chanBadge = deliveryKey.startsWith('wechat:') ? '微信' : 'QQ';
    const periodLabel = isTempActive
        ? `${resolved.slot.name}·临时活跃(${effectiveTierCfg.label})`
        : `${resolved.slot.name}·${effectiveTierCfg.label}`;
    if (typeof isDesktopPetFocusMode === 'function' && isDesktopPetFocusMode()) {
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 桌宠专注免打扰 (focusMode) 开启中，暂不打扰`);
        return;
    }
    if (op.isSleeping || effectiveTierKey === 'sleep') {
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 当前处于休眠时段/晚安休眠中，暂不打扰`);
        return;
    }
    if (op.unansweredProactiveCount >= info.effMaxUnanswered) {
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 读空气暂停中（连续 ${op.unansweredProactiveCount} 条未回），等待主人先开口`);
        return;
    }
    const duePromises = pendingPromises(ctx, deliveryKey, now);
    const minBootQuietMs = Math.max(Number(sched.cooldownMs) || 0, Number(effectiveTierCfg?.minMs) || 75 * 60 * 1000);
    const bootQuietUntil = Math.max(cooldownUntil, lastChat > 0 ? lastChat + minBootQuietMs : 0);
    if (bootQuietUntil > now && duePromises.length === 0) {
        const remainMin = Math.max(1, Math.ceil((bootQuietUntil - now) / 60000));
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 距上次互动未满当前档位静默期（剩约 ${remainMin} 分钟），按正常排期等待不立即打扰`);
        return;
    }
    const localGate = bootPolicy(ctx, deliveryKey, sched, now, info, duePromises);
    if (!localGate.allowWake) {
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> [0-Token 本地门卫·${localGate.gate}] ${localGate.reason}`);
        return;
    }
    if (isConversationBusyV2(deliveryKey, deliverySt)) {
        pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 当前对话繁忙，跳过本次启动检查`);
        return;
    }
    pushOwnerProactiveLog(logSt, `启动连上${chanBadge}（${periodLabel}）-> 结合当前时段与上次聊天时间，唤醒模型思考一次是否主动联系`);
    ensureWakeableV2(deliverySt, { key: deliveryKey });
    op.pendingProactiveTurn = true;
    op.pendingProactiveTierLabel = `启动检查(${periodLabel})`;
    void sendWakePromptV2(deliveryKey, 'proactiveCheck').catch((error) => {
        op.pendingProactiveTurn = false;
        op.pendingProactiveTierLabel = '';
        log(`[ownerProactive] 启动主动思考唤醒异常 (${source}):`, error?.message ?? error);
    });
}
export function createStartupCheck(ctx) {
    const { getDshReady, getCurrentMode, socialV2, cfg, isAnyOwnerChannelOnline, resolveOwnerProactiveTargetKey, proactiveTargetEnabled, isTargetKeyOnline, } = ctx;
    let ownerStartupCheckDone = false;
    function triggerOwnerStartupProactiveCheckV2(source = 'startup') {
        if (!allowsBackground() || ownerStartupCheckDone)
            return;
        if (!getDshReady() ||
            getCurrentMode() !== 'reserved2' ||
            socialV2.paused ||
            cfg.socialV2?.enabled === false)
            return;
        if (!isAnyOwnerChannelOnline())
            return;
        const targetKey = resolveOwnerProactiveTargetKey();
        if (!targetKey || !proactiveTargetEnabled(targetKey) || !isTargetKeyOnline(targetKey))
            return;
        ownerStartupCheckDone = true;
        const timer = setTimeout(() => runStartupCheck(ctx, source), 3000);
        timer.unref?.();
    }
    return triggerOwnerStartupProactiveCheckV2;
}
function prepareOwnerCheck(ctx, deliveryKey, now, sched, info) {
    const { op } = info;
    const { getCompanionSnapshot, companionState, getDailyScheduleSlot } = ctx;
    const duePromises = pendingPromises(ctx, deliveryKey, now);
    if (duePromises.length > 0) {
        op.thoughtOutbox = enqueueOutboxThought(op.thoughtOutbox, {
            category: 'due_promise',
            title: duePromises[0].content,
            promiseId: duePromises[0].id,
            priority: 98,
            nowTs: now,
        });
    }
    const circCtx = {
        sleepWindow: deriveOwnerSleepWindow(sched),
        isSleeping: op.isSleeping === true,
        lastWokeUpAt: Number(op.lastWokeUpAt) || 0,
    };
    const companionSnapshot = typeof getCompanionSnapshot === 'function'
        ? getCompanionSnapshot(now, circCtx)
        : (companionState?.getSnapshot?.(now, circCtx) ?? null);
    const dailyScheduleSlot = typeof getDailyScheduleSlot === 'function' ? getDailyScheduleSlot(now) : null;
    const dormantFact = idleFact(ctx, deliveryKey, now);
    const upcomingSpecialDays = upcomingDays(ctx, deliveryKey, now);
    const preCandidate = classifyOwnerProactiveEvent({
        nowTs: now,
        schedule: sched,
        op,
        lastChatTime: info.lastChat,
        lastOwnerAt: info.lastOwnerAt,
        recentMessages: info.recentMessages,
        companionSnapshot,
        dailyScheduleSlot,
        duePromises,
        upcomingSpecialDays,
        dormantFact,
        transientUserState: op.transientUserState,
    });
    return { duePromises, preCandidate, companionSnapshot };
}
function deliverOwnerWake(ctx, scheduleOwnerProactiveV2, turn) {
    const { op, now, duePromises, deliverySt, deliveryKey, tierName, hostKey, chanBadge } = turn;
    const { ensureWakeableV2, sendWakePromptV2, log } = ctx;
    const claimedRes = claimNextOutboxThought(op.thoughtOutbox, now);
    op.thoughtOutbox = claimedRes.outbox;
    op.activeOutboxId = claimedRes.claimed?.id || '';
    op.pendingPromiseId = Number(duePromises[0]?.id || claimedRes.claimed?.promiseId || 0);
    ensureWakeableV2(deliverySt, { key: deliveryKey });
    op.pendingProactiveTurn = true;
    op.pendingProactiveTierLabel = tierName;
    void sendWakePromptV2(deliveryKey, 'proactiveCheck').catch((error) => {
        op.forceTestWake = false;
        op.pendingProactiveTurn = false;
        op.pendingProactiveTierLabel = '';
        if (op.activeOutboxId) {
            op.thoughtOutbox = transitionOutboxThought(op.thoughtOutbox, op.activeOutboxId, 'failed', {
                nowTs: Date.now(),
                error: error?.message ?? 'wake_error',
            }).outbox;
            op.activeOutboxId = '';
        }
        log(`[ownerProactive] proactive 唤醒异常 ${deliveryKey}:`, error?.message ?? error);
    });
    scheduleOwnerProactiveV2(hostKey, { reschedule: true, silent: true });
    return {
        ok: true,
        triggered: true,
        targetKey: deliveryKey,
        platform: chanBadge === '微信' ? 'wechat' : 'qq',
    };
}
export function createOwnerCheck(ctx, scheduleOwnerProactiveV2) {
    const { computeOwnerProactiveEffectiveState, getCanonicalOwnerTimerHost, resolveOwnerProactiveTargetKey, getSocialV2State, getOwnerProactiveSchedule, proactiveTargetEnabled, isDesktopPetFocusMode, pushOwnerProactiveLog, isTargetKeyOnline, isConversationBusyV2, } = ctx;
    function runOwnerProactiveCheckNowV2(key, { force = false, ignoreCooldown = false } = {}) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        const deliveryKey = resolveOwnerProactiveTargetKey(key);
        if (!hostKey || !hostSt || !deliveryKey)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const deliverySt = getSocialV2State(deliveryKey);
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        const info = computeOwnerProactiveEffectiveState(deliverySt, sched, now);
        const { op, resolved, isTempActive, effectiveTierKey, effectiveTierCfg, cooldownUntil, effMaxUnanswered, } = info;
        const chanBadge = deliveryKey.startsWith('wechat:') ? '微信' : 'QQ';
        const tierName = isTempActive ? `临时活跃(${effectiveTierCfg.label})` : `${effectiveTierCfg.label}时段`;
        const { duePromises, preCandidate, companionSnapshot } = prepareOwnerCheck(ctx, deliveryKey, now, sched, info);
        if (!force) {
            if (!proactiveTargetEnabled(deliveryKey))
                return { ok: false, skipped: true, reason: '管理员私聊主动搭话未开启' };
            if (typeof isDesktopPetFocusMode === 'function' && isDesktopPetFocusMode()) {
                pushOwnerProactiveLog(hostSt, `${tierName} -> 桌宠专注免打扰 (focusMode) 开启中，跳过主动搭话`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
                return { ok: true, triggered: false, reason: '桌宠专注免打扰中' };
            }
            if (op.isSleeping)
                return { ok: true, triggered: false, reason: '晚安休眠中' };
            if (op.unansweredProactiveCount >= effMaxUnanswered) {
                pushOwnerProactiveLog(hostSt, `${tierName} -> 读空气暂停中（连续 ${op.unansweredProactiveCount} 条未回复）`);
                return { ok: true, triggered: false, reason: '读空气暂停中' };
            }
            if (effectiveTierKey === 'sleep') {
                pushOwnerProactiveLog(hostSt, `${resolved.slot.name}（休眠）-> 跳过唤醒`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
                return { ok: true, triggered: false, reason: '当前为休眠时段' };
            }
            if (!ignoreCooldown && cooldownUntil > now && duePromises.length === 0) {
                const remainMin = Math.max(1, Math.ceil((cooldownUntil - now) / 60000));
                pushOwnerProactiveLog(hostSt, `${tierName} -> 距上次聊天未满冷却期，${remainMin} 分钟后再检查`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
                return { ok: true, triggered: false, reason: `冷却期剩余约 ${remainMin} 分钟` };
            }
            // v20 零空转本地静默门卫（忙碌免打扰 / 道别 8h 静默 / 精力耗尽直接本地短路，0 LLM 消耗）
            const localGate = evaluateLocalZeroTokenProactiveGate({
                nowTs: now,
                op,
                candidateEvent: preCandidate,
                duePromises,
                socialEnergy: companionSnapshot?.mood?.social ?? 0.88,
                force: false,
            });
            if (!localGate.allowWake) {
                pushOwnerProactiveLog(hostSt, `${tierName} -> [0-Token 本地门卫·${localGate.gate}] ${localGate.reason}`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true, silent: true });
                return {
                    ok: true,
                    triggered: false,
                    localGateSkipped: true,
                    gate: localGate.gate,
                    reason: localGate.reason,
                };
            }
            if (!isTargetKeyOnline(deliveryKey)) {
                pushOwnerProactiveLog(hostSt, `${tierName} -> 首选${chanBadge}通道当前离线，顺延至下一轮检查`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
                return { ok: true, triggered: false, reason: `${chanBadge}通道离线` };
            }
            if (isConversationBusyV2(deliveryKey, deliverySt)) {
                pushOwnerProactiveLog(hostSt, `${tierName} -> 当前对话正在处理中，顺延至下一轮`);
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
                return { ok: true, triggered: false, reason: '对话繁忙' };
            }
            pushOwnerProactiveLog(hostSt, `${tierName} -> 到达检查时间，唤醒模型在${chanBadge}思考是否搭话`);
        }
        else {
            op.forceTestWake = true;
            pushOwnerProactiveLog(hostSt, `${tierName} -> 手动立即唤醒模型在${chanBadge}思考是否搭话`);
        }
        return deliverOwnerWake(ctx, scheduleOwnerProactiveV2, {
            op,
            now,
            duePromises,
            deliverySt,
            deliveryKey,
            tierName,
            hostKey,
            chanBadge,
        });
    }
    return runOwnerProactiveCheckNowV2;
}
function inspectOwnerStatus(ctx, hostSt, deliveryKey, sched, now) {
    const { computeOwnerProactiveEffectiveState, getCompanionSnapshot, companionState, getDailyScheduleSlot } = ctx;
    const info = computeOwnerProactiveEffectiveState(hostSt, sched, now);
    const activeAlarms = (info.op.eventAlarms || []).filter((a) => a.status === 'active');
    const circCtx = {
        sleepWindow: deriveOwnerSleepWindow(sched),
        isSleeping: info.op.isSleeping === true,
        lastWokeUpAt: Number(info.op.lastWokeUpAt) || 0,
    };
    const circadian = resolveCircadianPhase(now, circCtx);
    const companionSnapshot = typeof getCompanionSnapshot === 'function'
        ? getCompanionSnapshot(now, circCtx)
        : (companionState?.getSnapshot?.(now, circCtx) ?? null);
    const dailyScheduleSlot = typeof getDailyScheduleSlot === 'function' ? getDailyScheduleSlot(now) : null;
    const duePromises = pendingPromises(ctx, deliveryKey, now);
    const dormantFact = idleFact(ctx, deliveryKey, now);
    const upcomingSpecialDays = upcomingDays(ctx, deliveryKey, now);
    const activeTransient = getActiveTransientUserState(info.op.transientUserState, now);
    const nextCandidateEvent = classifyOwnerProactiveEvent({
        nowTs: now,
        schedule: sched,
        op: info.op,
        lastChatTime: info.lastChat,
        lastOwnerAt: info.lastOwnerAt,
        recentMessages: info.recentMessages,
        circadian,
        companionSnapshot,
        dailyScheduleSlot,
        duePromises,
        upcomingSpecialDays,
        dormantFact,
        transientUserState: activeTransient,
    });
    const localGate = evaluateLocalZeroTokenProactiveGate({
        nowTs: now,
        op: info.op,
        candidateEvent: nextCandidateEvent,
        duePromises,
        socialEnergy: companionSnapshot?.mood?.social ?? 0.88,
        force: false,
    });
    return {
        info,
        activeAlarms,
        circadian,
        companionSnapshot,
        duePromises,
        activeTransient,
        nextCandidateEvent,
        localGate,
    };
}
export function createOwnerStatus(ctx) {
    const { getOwnerCandidates, resolveOwnerProactiveTargetKey, getCanonicalOwnerTimerHost, getOwnerProactiveSchedule, cfg, isOnebotOnline, checkWechatOnline, } = ctx;
    function getOwnerProactiveStatusV2() {
        const { ownerQq, ownerWx } = getOwnerCandidates();
        const deliveryKey = resolveOwnerProactiveTargetKey();
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        const bj = getBeijingTimeParts(now);
        if (!hostKey || !hostSt || !deliveryKey) {
            return {
                ok: true,
                configured: false,
                enabled: cfg.socialV2?.proactive?.ownerPrivateEnabled === true,
                ownerQQ: ownerQq,
                ownerWechatId: ownerWx,
                ownerWechatRaw: String(cfg.wechat?.ownerWechatId || ''),
                resolvedOwnerWechatUid: ownerWx,
                qqOnline: Boolean(isOnebotOnline()),
                wechatOnline: Boolean(checkWechatOnline()),
                preferredPlatform: sched.preferredPlatform,
                activePlatform: '',
                activeTargetKey: '',
                sessionKey: '',
                nowTs: now,
                nowBj: bj.full,
                schedule: sched,
                eventAlarms: [],
                logs: [],
            };
        }
        const { info, activeAlarms, circadian, companionSnapshot, duePromises, activeTransient, nextCandidateEvent, localGate, } = inspectOwnerStatus(ctx, hostSt, deliveryKey, sched, now);
        return {
            ok: true,
            configured: true,
            enabled: cfg.socialV2?.proactive?.ownerPrivateEnabled === true,
            ownerQQ: ownerQq,
            ownerWechatId: ownerWx,
            ownerWechatRaw: String(cfg.wechat?.ownerWechatId || ''),
            resolvedOwnerWechatUid: ownerWx,
            qqOnline: Boolean(isOnebotOnline()),
            wechatOnline: Boolean(checkWechatOnline()),
            preferredPlatform: sched.preferredPlatform,
            activePlatform: deliveryKey.startsWith('wechat:') ? 'wechat' : 'qq',
            activeTargetKey: deliveryKey,
            sessionKey: deliveryKey,
            nowTs: now,
            nowBj: bj.full,
            statusMode: info.statusMode,
            currentSlotIndex: info.resolved.slotIndex,
            currentSlot: info.resolved.slot,
            currentTierKey: info.resolved.tierKey,
            effectiveTierKey: info.effectiveTierKey,
            effectiveTierLabel: info.effectiveTierCfg.label,
            isTempActive: info.isTempActive,
            nextCheckAt: info.op.proactiveNextAt || 0,
            lastChatTime: info.lastChat,
            lastOwnerAt: info.lastOwnerAt,
            lastAiAt: info.lastAiAt,
            cooldownUntil: info.cooldownUntil,
            isSleeping: info.op.isSleeping === true,
            sleepEnteredAt: Number(info.op.sleepEnteredAt) || 0,
            lastWokeUpAt: Number(info.op.lastWokeUpAt) || 0,
            circadian,
            receptivity: info.receptivity,
            socialEnergy: companionSnapshot?.mood?.social ?? 0.88,
            transientUserState: activeTransient,
            localGate,
            thoughtOutbox: normalizeThoughtOutbox(info.op.thoughtOutbox, now),
            duePromisesCount: duePromises.length,
            lastProactiveCategory: info.op.lastProactiveCategory || '',
            recentProactiveEvents: Array.isArray(info.op.recentProactiveEvents)
                ? info.op.recentProactiveEvents.slice(-8)
                : [],
            nextCandidateEvent: {
                category: nextCandidateEvent.category,
                label: nextCandidateEvent.label,
                summary: nextCandidateEvent.summary,
                recommendSilence: nextCandidateEvent.recommendSilence || !localGate.allowWake,
            },
            wakeUpAt: info.op.wakeUpAt || 0,
            morningAlarmSent: info.op.morningAlarmSent === true,
            tempActiveUntil: info.op.tempActiveUntil || 0,
            unansweredProactiveCount: info.op.unansweredProactiveCount || 0,
            consecutiveSilentCount: info.op.consecutiveSilentCount || 0,
            maxUnanswered: info.effMaxUnanswered,
            lastBotSlotAdjustNote: info.op.lastBotSlotAdjustNote || '',
            coverage: validateOwnerScheduleCoverage(sched.slots),
            eventAlarms: activeAlarms,
            schedule: sched,
            logs: Array.isArray(info.op.logs) ? info.op.logs.slice(-60).reverse() : [],
        };
    }
    return getOwnerProactiveStatusV2;
}
