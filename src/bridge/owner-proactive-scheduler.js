import { fallbackChannel } from '../runtime-error-telemetry.js';
import { getBeijingTimeParts, resolveOwnerProactiveSlot, computeNextNonSleepStartAt, containsGoodnightKeyword, takePrivateTopic, } from '../owner-proactive.js';
import { computeDeterministicGapJitter, computeReceptivityProfile, detectFarewellSignal, enqueueOutboxThought, extractTransientUserState, getActiveTransientUserState, markProactiveRepliedOnIncoming, recordProactiveSentAttempt, transitionOutboxThought, } from '../autonomy-v20.js';
import { isGroupSessionKey } from '../platform-key.js';
import { isInNightQuietHours } from '../group-enhancements.js';
import { isTier, createOwnerContext, normalizeOwnerPorts, } from './v5-owner-state.js';
import { createAlarms, createSleepMode, createScheduleEdits, } from './v5-owner-alarms.js';
import { createOwnerCheck, createStartupCheck, createOwnerStatus } from './v5-owner-checks.js';
function createIncomingHandler(ctx, { cancelOwnerEventAlarmV2 }, scheduleOwnerProactiveV2) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, getOwnerProactiveSchedule, companionState, pushOwnerProactiveLog, proactiveTargetEnabled, } = ctx;
    function onOwnerPrivateIncomingV2(key, st, msgText) {
        const { hostSt } = getCanonicalOwnerTimerHost();
        const targetSt = hostSt || st;
        const op = ensureOwnerProactiveState(st);
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        op.lastChatTime = now;
        op.lastOwnerIncomingAt = now;
        op.pendingProactiveTurn = false;
        op.pendingProactiveCategory = '';
        op.pendingProactiveEventLabel = '';
        op.receptivityHistory = markProactiveRepliedOnIncoming(op.receptivityHistory, now);
        const recProf = computeReceptivityProfile(op.receptivityHistory, now, sched.maxUnanswered);
        const wasPausedByUnanswered = op.unansweredProactiveCount >= Math.min(sched.maxUnanswered, recProf.effectiveMaxUnanswered);
        op.unansweredProactiveCount = 0;
        op.consecutiveSilentCount = 0;
        const farewell = detectFarewellSignal(msgText);
        if (farewell.isFarewell || containsGoodnightKeyword(msgText, sched.goodnightKeywords)) {
            op.lastFarewellAt = now;
            if (farewell.isNightSleep || containsGoodnightKeyword(msgText, sched.goodnightKeywords)) {
                op.ownerGoodnightAt = now;
            }
        }
        else {
            op.lastFarewellAt = 0;
        }
        const transient = extractTransientUserState(msgText, now);
        if (transient)
            op.transientUserState = transient;
        else
            op.transientUserState = getActiveTransientUserState(op.transientUserState, now);
        try {
            companionState?.recordChatInteraction?.({ scope: key, userText: msgText, nowMs: now });
        }
        catch (cause) {
            fallbackChannel.publish('bridge.owner-proactive-scheduler:fallback:onOwnerPrivateIncomingV2.recordChatInteraction', cause);
        }
        const respondedAlarms = op.eventAlarms.filter((a) => a.status === 'active' && (a.nagCount || 0) > 0);
        for (const a of respondedAlarms) {
            cancelOwnerEventAlarmV2(key, a.id, '主人已回复，自动结束追催');
        }
        let needReschedule = false;
        if (op.morningAlarmSent) {
            op.isSleeping = false;
            op.lastWokeUpAt = now;
            op.wakeUpAt = 0;
            op.morningAlarmSent = false;
            op.lastFarewellAt = 0;
            pushOwnerProactiveLog(targetSt, '早安提醒后主人已回复 -> 确认醒来，进入起床醒神过渡并恢复 6 时段作息循环');
            needReschedule = true;
        }
        else if (wasPausedByUnanswered) {
            pushOwnerProactiveLog(targetSt, '主人主动回复 -> 解除读空气暂停，恢复主动搭话');
            needReschedule = true;
        }
        const resolved = resolveOwnerProactiveSlot(sched, now);
        if (resolved.tierKey === 'sleep' && !op.isSleeping) {
            const unlockMs = Math.max(30 * 60 * 1000, Math.round(sched.daytimeUnlockHours * 3600 * 1000));
            const wasTemp = op.tempActiveUntil > now;
            op.tempActiveUntil = now + unlockMs;
            const tierLabel = (isTier(sched.daytimeUnlockTier) ? sched.tiers[sched.daytimeUnlockTier] : undefined)?.label || '中档';
            if (!wasTemp) {
                pushOwnerProactiveLog(targetSt, `休眠时段检测到主人开口 -> 开启 ${sched.daytimeUnlockHours} 小时临时活跃模式（${tierLabel}）`);
                needReschedule = true;
            }
        }
        if (proactiveTargetEnabled(key) && (needReschedule || targetSt?.proactiveTimer)) {
            scheduleOwnerProactiveV2(key, { reschedule: true, silent: !needReschedule });
        }
    }
    return onOwnerPrivateIncomingV2;
}
function createSentHandler(ctx, { enterOwnerSleepModeV2 }, scheduleOwnerProactiveV2) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, getOwnerProactiveSchedule, cfg, sqliteMemory, log, pushOwnerProactiveLog, clearOwnerProactiveTimerOnly, proactiveTargetEnabled, } = ctx;
    function onOwnerPrivateSentV2(key, st, sentList) {
        const { hostSt } = getCanonicalOwnerTimerHost();
        const targetSt = hostSt || st;
        const op = ensureOwnerProactiveState(st);
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        op.lastChatTime = now;
        const joined = (Array.isArray(sentList) ? sentList : []).map((x) => String(x ?? '')).join('\n');
        const sentTopic = takePrivateTopic(st, key, joined, now);
        const hasSleepTag = /\[sleep\]/i.test(joined);
        const aiSaidGoodnight = containsGoodnightKeyword(joined, sched.goodnightKeywords);
        const ownerRecentlyGoodnight = op.ownerGoodnightAt > 0 && now - op.ownerGoodnightAt <= 20 * 60 * 1000;
        if (!op.isSleeping && (hasSleepTag || (aiSaidGoodnight && ownerRecentlyGoodnight))) {
            op.ownerGoodnightAt = 0;
            enterOwnerSleepModeV2(key, hasSleepTag ? '模型触发休眠标记' : '检测到互道晚安');
            return;
        }
        if (op.pendingProactiveTurn) {
            op.pendingProactiveTurn = false;
            op.consecutiveSilentCount = 0;
            op.unansweredProactiveCount += 1;
            const tierLabel = op.pendingProactiveTierLabel || '当前档位';
            const evtCat = String(op.pendingProactiveCategory || '').trim();
            if (sentTopic && evtCat === 'memory_echo' && cfg.socialV2?.memoryV2?.enabled !== false) {
                try {
                    sqliteMemory?.recordTopicSent?.(key, sentTopic, now);
                }
                catch {
                    log('[ownerProactive] 话题反馈记录失败');
                }
            }
            const evtLabel = String(op.pendingProactiveEventLabel || '').trim();
            op.pendingProactiveTierLabel = '';
            op.pendingProactiveCategory = '';
            op.pendingProactiveEventLabel = '';
            op.receptivityHistory = recordProactiveSentAttempt(op.receptivityHistory, {
                nowTs: now,
                category: evtCat,
            });
            if (op.activeOutboxId) {
                const step1 = transitionOutboxThought(op.thoughtOutbox, op.activeOutboxId, 'platform_accepted', {
                    nowTs: now,
                });
                const step2 = transitionOutboxThought(step1.outbox, op.activeOutboxId, 'delivered', {
                    nowTs: now,
                });
                op.thoughtOutbox = step2.outbox;
                if (step2.updated && step2.updated.promiseId > 0) {
                    try {
                        sqliteMemory?.markPromiseNotified?.(step2.updated.promiseId, { nowMs: now });
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.owner-proactive-scheduler:fallback:onOwnerPrivateSentV2.markPromiseNotified', cause);
                    }
                }
                op.activeOutboxId = '';
            }
            const pendingPromiseId = Number(op.pendingPromiseId);
            if (pendingPromiseId > 0) {
                try {
                    sqliteMemory?.markPromiseNotified?.(pendingPromiseId, { nowMs: now });
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.owner-proactive-scheduler:fallback:onOwnerPrivateSentV2.markPromiseNotified', cause);
                }
                op.pendingPromiseId = 0;
            }
            if (op.pendingSpecialDayGreetTag) {
                op.lastSpecialDayGreetTag = String(op.pendingSpecialDayGreetTag);
                op.pendingSpecialDayGreetTag = '';
            }
            if (evtCat) {
                op.lastProactiveCategory = evtCat;
                if (!Array.isArray(op.recentProactiveEvents))
                    op.recentProactiveEvents = [];
                op.recentProactiveEvents.push({
                    category: evtCat,
                    label: evtLabel || evtCat,
                    summary: joined.replace(/\s+/g, ' ').trim().slice(0, 80),
                    ts: now,
                });
                if (op.recentProactiveEvents.length > 8) {
                    op.recentProactiveEvents.splice(0, op.recentProactiveEvents.length - 8);
                }
            }
            const recProf = computeReceptivityProfile(op.receptivityHistory, now, sched.maxUnanswered);
            const effMaxUnanswered = recProf.effectiveMaxUnanswered;
            const evtTag = evtLabel ? ` [${evtLabel}]` : '';
            const chanBadge = String(key || '').startsWith('wechat:') ? '微信' : 'QQ';
            pushOwnerProactiveLog(targetSt, `${tierLabel}${evtTag} -> 模型决定在${chanBadge}主动搭话并已发送（连续未回复 ${op.unansweredProactiveCount}/${effMaxUnanswered}，买账度 ${Math.round(recProf.score * 100)}%）`);
            if (op.unansweredProactiveCount >= effMaxUnanswered) {
                clearOwnerProactiveTimerOnly(targetSt);
                pushOwnerProactiveLog(targetSt, `连续 ${op.unansweredProactiveCount} 条主动消息未获回复 -> 读空气自动暂停，等待主人主动开口`);
                return;
            }
        }
        if (proactiveTargetEnabled(key) && targetSt?.proactiveTimer) {
            scheduleOwnerProactiveV2(key, { reschedule: true, silent: true });
        }
    }
    return onOwnerPrivateSentV2;
}
function createTurnEndHandler(ctx, scheduleOwnerProactiveV2) {
    const { checkOwnerChat, getCanonicalOwnerTimerHost, socialV2, ensureOwnerProactiveState, pushOwnerProactiveLog, } = ctx;
    function onOwnerProactiveTurnEndedV2(key, turnReplied) {
        if (!checkOwnerChat(key))
            return;
        const { hostSt } = getCanonicalOwnerTimerHost();
        const st = hostSt || socialV2.conversations.get(key);
        if (!st)
            return;
        const op = ensureOwnerProactiveState(st);
        op.forceTestWake = false;
        if (op.pendingProactiveTurn) {
            const tierLabel = op.pendingProactiveTierLabel || '当前档位';
            const evtLabel = String(op.pendingProactiveEventLabel || '').trim();
            op.pendingProactiveTurn = false;
            op.pendingProactiveTierLabel = '';
            op.pendingProactiveCategory = '';
            op.pendingProactiveEventLabel = '';
            if (!turnReplied) {
                if (op.activeOutboxId) {
                    const tr = transitionOutboxThought(op.thoughtOutbox, op.activeOutboxId, 'failed', {
                        nowTs: Date.now(),
                        error: 'model_chose_silence',
                    });
                    op.thoughtOutbox = tr.outbox;
                    op.activeOutboxId = '';
                }
                op.pendingPromiseId = 0;
                op.pendingSpecialDayGreetTag = '';
                op.consecutiveSilentCount = (op.consecutiveSilentCount || 0) + 1;
                const evtTag = evtLabel ? ` [${evtLabel}]` : '';
                pushOwnerProactiveLog(st, `${tierLabel}${evtTag} -> 模型思考后决定保持沉默（连续沉默 ${op.consecutiveSilentCount} 次，自动退避拉长下次检查间隔）`);
                scheduleOwnerProactiveV2(key, { reschedule: true, silent: true });
            }
        }
        if (op.pendingAlarmId) {
            op.pendingAlarmId = '';
        }
    }
    return onOwnerProactiveTurnEndedV2;
}
function createThoughtQueue(ctx) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, saveSocialV2State } = ctx;
    function enqueueOwnerProactiveThoughtV2(thoughtOpts = {}) {
        const { hostSt } = getCanonicalOwnerTimerHost();
        if (!hostSt)
            return { ok: false };
        const op = ensureOwnerProactiveState(hostSt);
        op.thoughtOutbox = enqueueOutboxThought(op.thoughtOutbox, thoughtOpts);
        saveSocialV2State();
        return { ok: true, outbox: op.thoughtOutbox };
    }
    return enqueueOwnerProactiveThoughtV2;
}
function createOwnerTimer(ctx, { syncOwnerEventAlarmsV2 }, runOwnerProactiveCheckNowV2) {
    const { computeOwnerProactiveEffectiveState, getCanonicalOwnerTimerHost, ensureOwnerProactiveState, isOwnerProactiveAnyTargetEnabled, cfg, clearOwnerProactiveTimerOnly, clearOwnerWakeUpTimer, clearOwnerAlarmTimers, socialV2, getCurrentMode, getOwnerProactiveSchedule, pushOwnerProactiveLog, saveSocialV2State, } = ctx;
    function scheduleOwnerProactiveV2(_key, { reschedule = false, silent = false } = {}) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return 0;
        const op = ensureOwnerProactiveState(hostSt);
        if (!isOwnerProactiveAnyTargetEnabled() || cfg.socialV2?.enabled === false) {
            clearOwnerProactiveTimerOnly(hostSt);
            clearOwnerWakeUpTimer(hostSt);
            clearOwnerAlarmTimers(hostSt);
            return 0;
        }
        if (socialV2.paused || getCurrentMode() !== 'reserved2')
            return 0;
        syncOwnerEventAlarmsV2(hostKey);
        if (hostSt.proactiveTimer && !reschedule)
            return Math.max(0, (op.proactiveNextAt || 0) - Date.now());
        clearOwnerProactiveTimerOnly(hostSt);
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        const info = computeOwnerProactiveEffectiveState(hostSt, sched, now);
        if (op.isSleeping || op.unansweredProactiveCount >= info.effMaxUnanswered) {
            return 0;
        }
        let delay = 0;
        if (info.effectiveTierKey === 'sleep') {
            const wakeTs = computeNextNonSleepStartAt(sched, now);
            delay = Math.max(60 * 1000, wakeTs - now);
            op.proactiveNextAt = now + delay;
            hostSt.proactiveTimer = setTimeout(() => {
                hostSt.proactiveTimer = null;
                op.proactiveNextAt = 0;
                if (!isOwnerProactiveAnyTargetEnabled())
                    return;
                scheduleOwnerProactiveV2(hostKey, { reschedule: true });
            }, Math.min(delay, 2147483647));
            hostSt.proactiveTimer.unref?.();
            if (!silent) {
                const wakeBj = getBeijingTimeParts(op.proactiveNextAt);
                pushOwnerProactiveLog(hostSt, `${info.resolved.slot.name}（休眠）-> 暂不唤醒，将于 ${wakeBj.hhmm} 恢复作息循环`);
            }
            saveSocialV2State();
            return delay;
        }
        const minMs = Math.max(60 * 1000, Number(info.effectiveTierCfg.minMs) || 75 * 60 * 1000);
        const maxMs = Math.max(minMs, Number(info.effectiveTierCfg.maxMs) || minMs);
        const baseDelay = Math.floor(minMs + Math.random() * (maxMs - minMs));
        const recMult = info.receptivity?.intervalMultiplier ?? 1.0;
        const dayJitter = computeDeterministicGapJitter(hostKey, now, info.resolved.slotIndex);
        const floorMs = recMult < 1.0 ? Math.max(Math.round(minMs * 0.55), Math.round(minMs * recMult)) : minMs;
        delay = Math.max(floorMs, Math.min(8 * 3600 * 1000, Math.round(baseDelay * recMult * dayJitter)));
        if ((op.consecutiveSilentCount || 0) >= 1) {
            const mult = Math.min(3.5, 1 + 0.5 * op.consecutiveSilentCount);
            delay = Math.min(8 * 3600 * 1000, Math.round(delay * mult));
        }
        if (info.cooldownUntil > now + delay) {
            delay = info.cooldownUntil - now + 5000;
        }
        op.proactiveNextAt = now + delay;
        hostSt.proactiveTimer = setTimeout(() => {
            hostSt.proactiveTimer = null;
            op.proactiveNextAt = 0;
            if (!isOwnerProactiveAnyTargetEnabled())
                return;
            runOwnerProactiveCheckNowV2('');
        }, Math.min(delay, 2147483647));
        hostSt.proactiveTimer.unref?.();
        if (!silent) {
            const nextMin = Math.max(1, Math.round(delay / 60000));
            const nextBj = getBeijingTimeParts(op.proactiveNextAt);
            const tierLabel = info.isTempActive
                ? `临时活跃(${info.effectiveTierCfg.label})`
                : `${info.effectiveTierCfg.label}时段`;
            pushOwnerProactiveLog(hostSt, `${tierLabel} -> 已安排下次唤醒思考：约 ${nextMin} 分钟后（${nextBj.hhmm}，买账度×${recMult}）`);
        }
        saveSocialV2State();
        return delay;
    }
    return scheduleOwnerProactiveV2;
}
function createGroupTimer(ctx, scheduleOwnerProactiveV2) {
    const { checkOwnerChat, proactiveTargetEnabled, cfg, socialV2, getCurrentMode, getSocialV2State, boundedTimerDelay, ensureWakeableV2, isConversationBusyV2, sendWakePromptV2, log, } = ctx;
    function scheduleProactiveCheckV2(key) {
        if (checkOwnerChat(key)) {
            scheduleOwnerProactiveV2(key);
            return;
        }
        if (!proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false)
            return;
        if (socialV2.paused || getCurrentMode() !== 'reserved2')
            return;
        const st = getSocialV2State(key);
        if (st.notInGroup || st.proactiveTimer)
            return;
        const p = cfg.socialV2?.proactive ?? {};
        const min = boundedTimerDelay(Number(p.checkIntervalMinMs) || 1800000, 1800000, 60000);
        const max = boundedTimerDelay(Number(p.checkIntervalMaxMs) || 5400000, 5400000, min);
        const delay = boundedTimerDelay(Math.floor(min + Math.random() * (max - min)), min, 60000);
        st.proactiveTimer = setTimeout(() => {
            st.proactiveTimer = null;
            if (!proactiveTargetEnabled(key))
                return;
            const isGrpKey = typeof isGroupSessionKey === 'function'
                ? isGroupSessionKey(key)
                : /^(?:(?:qq|wechat):)?group:/.test(String(key));
            if (isGrpKey &&
                typeof isInNightQuietHours === 'function' &&
                isInNightQuietHours(Date.now(), cfg.socialV2?.smartChime)) {
                scheduleProactiveCheckV2(key);
                return;
            }
            ensureWakeableV2(st, { key });
            const idleThreshold = Number(p.idleThresholdMs) || 15 * 60 * 1000;
            const idle = Date.now() - (st.lastIncomingAt || 0);
            const probBase = Number(p.probability);
            let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
            const pendingThoughts = Array.isArray(st.pendingThoughts)
                ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length
                : 0;
            if (pendingThoughts > 0)
                prob = Math.min(1, prob * 1.4);
            if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000)
                prob *= 0.5;
            const hour = new Date().getHours();
            if (hour >= 23 || hour < 8)
                prob *= 0.3;
            const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
            const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
            if (aiCount >= 5)
                prob *= 0.3;
            if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
                void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
            }
            scheduleProactiveCheckV2(key);
        }, delay);
        st.proactiveTimer.unref?.();
        log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
    }
    return scheduleProactiveCheckV2;
}
/**
 * 主人私聊 6 时段作息主动关怀、闹钟追催与群聊主动搭话调度器
 * (src/bridge/owner-proactive-scheduler.js)
 *
 * 从 src/bridge.js 渐进剥离的高内聚时间状态机：
 * - 北京时间 6 时段作息档位计算、读空气退避与晚安休眠模式
 * - 双平台主人状态共享（QQ `ownerQQ` + 微信 `wechat.ownerWechatId` 共享同一份休眠/闹钟/冷却态）
 * - 支持首选平台选择（`last_active` 按最近活跃端 / `qq` 优先 QQ / `wechat` 优先微信，对端离线自动降级）
 * - 事件/早安催醒闹钟创建、持久化恢复、离线顺延与追催上限管理
 * - 启动连上 QQ/微信 首检与群聊主动机会检查定时器
 */
export function createOwnerProactiveScheduler(ports) {
    const ctx = createOwnerContext(normalizeOwnerPorts(ports));
    const alarms = createAlarms(ctx);
    // 定时器触发检查，检查结束后再安排下一次。通过回调连接同一实例的两个方法。
    const scheduleOwnerProactiveV2 = createOwnerTimer(ctx, alarms, (key) => {
        runOwnerProactiveCheckNowV2(key);
    });
    const runOwnerProactiveCheckNowV2 = createOwnerCheck(ctx, scheduleOwnerProactiveV2);
    const sleep = createSleepMode(ctx, alarms, scheduleOwnerProactiveV2);
    const edits = createScheduleEdits(ctx, sleep, scheduleOwnerProactiveV2);
    const { getOwnerProactiveSchedule, ensureOwnerProactiveState, getCombinedOwnerContextV2, pushOwnerProactiveLog, clearOwnerWakeUpTimer, clearOwnerAlarmTimers, clearOwnerProactiveTimerOnly, getOwnerPrivateSessionKey, resolveOwnerProactiveTargetKey, parseBeijingTargetTime, computeOwnerProactiveEffectiveState, } = ctx;
    const { scheduleSingleOwnerAlarmTimerV2, syncOwnerEventAlarmsV2, fireOwnerEventAlarmNowV2, createOwnerEventAlarmV2, cancelOwnerEventAlarmV2, } = alarms;
    const { enterOwnerSleepModeV2, cancelOwnerSleepModeV2, wakeResetOwnerProactiveV2 } = sleep;
    const { adjustOwnerSlotByBotV2, clearOwnerProactiveLogsV2, onOwnerRawSleepTagV2 } = edits;
    const onOwnerPrivateIncomingV2 = createIncomingHandler(ctx, alarms, scheduleOwnerProactiveV2);
    const onOwnerPrivateSentV2 = createSentHandler(ctx, sleep, scheduleOwnerProactiveV2);
    const onOwnerProactiveTurnEndedV2 = createTurnEndHandler(ctx, scheduleOwnerProactiveV2);
    const enqueueOwnerProactiveThoughtV2 = createThoughtQueue(ctx);
    const triggerOwnerStartupProactiveCheckV2 = createStartupCheck(ctx);
    const getOwnerProactiveStatusV2 = createOwnerStatus(ctx);
    const scheduleProactiveCheckV2 = createGroupTimer(ctx, scheduleOwnerProactiveV2);
    return {
        getOwnerProactiveSchedule,
        ensureOwnerProactiveState,
        getCombinedOwnerContextV2,
        pushOwnerProactiveLog,
        clearOwnerWakeUpTimer,
        clearOwnerAlarmTimers,
        clearOwnerProactiveTimerOnly,
        getOwnerPrivateSessionKey,
        resolveOwnerProactiveTargetKey,
        parseBeijingTargetTime,
        scheduleSingleOwnerAlarmTimerV2,
        syncOwnerEventAlarmsV2,
        fireOwnerEventAlarmNowV2,
        createOwnerEventAlarmV2,
        cancelOwnerEventAlarmV2,
        enterOwnerSleepModeV2,
        cancelOwnerSleepModeV2,
        wakeResetOwnerProactiveV2,
        adjustOwnerSlotByBotV2,
        clearOwnerProactiveLogsV2,
        onOwnerRawSleepTagV2,
        onOwnerPrivateIncomingV2,
        onOwnerPrivateSentV2,
        onOwnerProactiveTurnEndedV2,
        computeOwnerProactiveEffectiveState,
        enqueueOwnerProactiveThoughtV2,
        triggerOwnerStartupProactiveCheckV2,
        runOwnerProactiveCheckNowV2,
        scheduleOwnerProactiveV2,
        getOwnerProactiveStatusV2,
        scheduleProactiveCheckV2,
    };
}
