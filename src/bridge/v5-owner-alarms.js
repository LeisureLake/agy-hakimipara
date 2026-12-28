import path from 'node:path';
import { VALID_ALARM_TIERS, normalizeOwnerProactiveSchedule, normalizeOwnerEventAlarm, getBeijingTimeParts, } from '../owner-proactive.js';
import { isTier } from './v5-owner-state.js';
function createAlarmTimers(ctx) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, isOwnerProactiveAnyTargetEnabled, cfg, socialV2, getCurrentMode, pushOwnerProactiveLog, saveSocialV2State, resolveOwnerProactiveTargetKey, getSocialV2State, proactiveTargetEnabled, isTargetKeyOnline, ensureWakeableV2, sendWakePromptV2, log, } = ctx;
    function scheduleSingleOwnerAlarmTimerV2(_key, alarm) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return;
        const op = ensureOwnerProactiveState(hostSt);
        const prev = hostSt.ownerAlarmTimers.get(alarm.id);
        if (prev) {
            clearTimeout(prev);
            hostSt.ownerAlarmTimers.delete(alarm.id);
        }
        if (!alarm || alarm.status !== 'active')
            return;
        if (!isOwnerProactiveAnyTargetEnabled() || cfg.socialV2?.enabled === false)
            return;
        if (socialV2.paused || getCurrentMode() !== 'reserved2')
            return;
        const now = Date.now();
        if (alarm.nextFireAt > 0 && now - alarm.nextFireAt > 4 * 3600 * 1000) {
            alarm.status = 'cancelled';
            if (alarm.kind === 'morning' && op.isSleeping) {
                op.isSleeping = false;
                op.wakeUpAt = 0;
            }
            pushOwnerProactiveLog(hostSt, `闹钟「${alarm.title}」已过期超过 4 小时，自动结束并恢复正常作息`);
            saveSocialV2State();
            return;
        }
        const delay = Math.max(2000, (alarm.nextFireAt || now) - now);
        const timer = setTimeout(() => {
            hostSt.ownerAlarmTimers.delete(alarm.id);
            fireOwnerEventAlarmNowV2('', alarm.id);
        }, Math.min(delay, 2147483647));
        timer.unref?.();
        hostSt.ownerAlarmTimers.set(alarm.id, timer);
    }
    function fireOwnerEventAlarmNowV2(key, alarmId) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const deliveryKey = resolveOwnerProactiveTargetKey(key);
        if (!deliveryKey)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const deliverySt = getSocialV2State(deliveryKey);
        const op = ensureOwnerProactiveState(deliverySt);
        const alarm = op.eventAlarms.find((a) => a.id === alarmId && a.status === 'active');
        if (!alarm)
            return { ok: false, error: '闹钟不存在或已结束' };
        if (!proactiveTargetEnabled(deliveryKey) || cfg.socialV2?.enabled === false) {
            return { ok: false, skipped: true, reason: '总开关未开启' };
        }
        const now = Date.now();
        if (!isTargetKeyOnline(deliveryKey)) {
            alarm.nextFireAt = now + 60 * 1000;
            if (alarm.kind === 'morning')
                op.wakeUpAt = alarm.nextFireAt;
            scheduleSingleOwnerAlarmTimerV2(hostKey, alarm);
            const chanName = deliveryKey.startsWith('wechat:') ? '微信' : 'QQ';
            pushOwnerProactiveLog(hostSt, `闹钟「${alarm.title}」到点但${chanName}通道当前离线 -> 不扣追催次数，顺延 1 分钟后重试`);
            saveSocialV2State();
            return { ok: true, deferred: true, alarm };
        }
        alarm.nagCount = (alarm.nagCount || 0) + 1;
        alarm.lastFiredAt = now;
        if (alarm.kind === 'morning') {
            op.morningAlarmSent = true;
        }
        const tierName = alarm.tier === 'high' ? '高档' : alarm.tier === 'mid' ? '中档' : '低档';
        const chanBadge = deliveryKey.startsWith('wechat:') ? '微信' : 'QQ';
        const reachedMax = alarm.nagCount >= alarm.maxNagCount;
        if (reachedMax) {
            alarm.status = 'done';
            alarm.nextFireAt = 0;
            if (alarm.kind === 'morning')
                op.wakeUpAt = 0;
            pushOwnerProactiveLog(hostSt, `闹钟触发 [${tierName}·${chanBadge}]「${alarm.title}」（第 ${alarm.nagCount}/${alarm.maxNagCount} 次，已达追催上限，发完后结束）`);
        }
        else {
            alarm.nextFireAt = now + Math.max(1, alarm.repeatMin) * 60 * 1000;
            if (alarm.kind === 'morning')
                op.wakeUpAt = alarm.nextFireAt;
            const nextBj = getBeijingTimeParts(alarm.nextFireAt);
            pushOwnerProactiveLog(hostSt, `闹钟触发 [${tierName}·${chanBadge}]「${alarm.title}」（第 ${alarm.nagCount}/${alarm.maxNagCount} 次）-> 若未回复，将于 ${nextBj.hhmm}（${alarm.repeatMin}分钟后）再次提醒`);
            scheduleSingleOwnerAlarmTimerV2(hostKey, alarm);
        }
        op.pendingAlarmId = alarm.id;
        ensureWakeableV2(deliverySt, { key: deliveryKey });
        void sendWakePromptV2(deliveryKey, 'ownerEventAlarm').catch((error) => {
            log(`[ownerProactive] 事件闹钟唤醒异常 ${deliveryKey}:`, error?.message ?? error);
        });
        saveSocialV2State();
        return { ok: true, alarm, targetKey: deliveryKey };
    }
    return { scheduleSingleOwnerAlarmTimerV2, fireOwnerEventAlarmNowV2 };
}
function createAlarmSync(ctx, { scheduleSingleOwnerAlarmTimerV2 }) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, clearOwnerAlarmTimers, clearOwnerWakeUpTimer, isOwnerProactiveAnyTargetEnabled, cfg, getOwnerProactiveSchedule, pushOwnerProactiveLog, saveSocialV2State, } = ctx;
    function syncOwnerEventAlarmsV2(_key) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return;
        const op = ensureOwnerProactiveState(hostSt);
        clearOwnerAlarmTimers(hostSt);
        clearOwnerWakeUpTimer(hostSt);
        if (!isOwnerProactiveAnyTargetEnabled() || cfg.socialV2?.enabled === false)
            return;
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        const hasMorning = op.eventAlarms.some((a) => a.status === 'active' && a.kind === 'morning');
        if (op.isSleeping && !hasMorning) {
            if (op.wakeUpAt > 0 && now - op.wakeUpAt > 4 * 3600 * 1000) {
                op.isSleeping = false;
                op.wakeUpAt = 0;
                pushOwnerProactiveLog(hostSt, '重启检测到休眠早安闹钟已过期超过 4 小时 -> 自动解除休眠，恢复正常作息');
            }
            else {
                const fireAt = op.wakeUpAt > 0 ? op.wakeUpAt : now + Math.round(sched.sleepAlarmHours * 3600 * 1000);
                const migrated = normalizeOwnerEventAlarm({
                    kind: 'morning',
                    tier: 'low',
                    title: '早安催醒',
                    nextFireAt: fireAt,
                    repeatMin: sched.alarms.lowRepeatMin,
                    maxNagCount: sched.alarms.maxNagCount,
                }, sched);
                op.eventAlarms.push(migrated);
                op.wakeUpAt = fireAt;
            }
        }
        op.eventAlarms = op.eventAlarms.filter((a) => a && a.status === 'active').slice(-20);
        for (const alarm of op.eventAlarms) {
            scheduleSingleOwnerAlarmTimerV2(hostKey, alarm);
        }
        saveSocialV2State();
    }
    return syncOwnerEventAlarmsV2;
}
function createAlarmOperations(ctx, { scheduleSingleOwnerAlarmTimerV2 }) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, getOwnerProactiveSchedule, parseBeijingTargetTime, pushOwnerProactiveLog, saveSocialV2State, } = ctx;
    function createOwnerEventAlarmV2(_key, { title = '', tier = 'low', delayMin = 0, targetTime = '', kind = 'event' } = {}) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        const sched = getOwnerProactiveSchedule();
        const now = Date.now();
        const cleanTier = VALID_ALARM_TIERS.includes(tier) ? tier : 'low';
        const cleanTitle = String(title || (cleanTier === 'high' ? '约定来陪你' : '提醒事项'))
            .trim()
            .slice(0, 120);
        let fireAt = parseBeijingTargetTime(targetTime, now);
        if (!fireAt) {
            const dMin = Number(delayMin);
            if (Number.isFinite(dMin) && dMin > 0) {
                fireAt = now + Math.round(dMin * 60 * 1000);
            }
            else if (cleanTier === 'high') {
                fireAt = now + Math.round(sched.alarms.highDelayMin * 60 * 1000);
            }
            else if (cleanTier === 'mid') {
                fireAt = now + Math.round(sched.alarms.midRepeatMin * 60 * 1000);
            }
            else {
                fireAt = now + Math.round(sched.alarms.lowRepeatMin * 60 * 1000);
            }
        }
        const repeatMin = cleanTier === 'high'
            ? sched.alarms.highRepeatMin
            : cleanTier === 'mid'
                ? sched.alarms.midRepeatMin
                : sched.alarms.lowRepeatMin;
        const alarm = normalizeOwnerEventAlarm({
            kind: kind === 'morning' ? 'morning' : 'event',
            tier: cleanTier,
            title: cleanTitle,
            createdAt: now,
            nextFireAt: fireAt,
            repeatMin,
            nagCount: 0,
            maxNagCount: sched.alarms.maxNagCount,
            status: 'active',
        }, sched);
        op.eventAlarms = op.eventAlarms.filter((a) => a && a.status === 'active');
        op.eventAlarms.push(alarm);
        if (op.eventAlarms.length > 20)
            op.eventAlarms.splice(0, op.eventAlarms.length - 20);
        scheduleSingleOwnerAlarmTimerV2(hostKey, alarm);
        const fireBj = getBeijingTimeParts(fireAt);
        const tierName = cleanTier === 'high' ? '高档' : cleanTier === 'mid' ? '中档' : '低档';
        pushOwnerProactiveLog(hostSt, `已创建 [${tierName}] 闹钟「${cleanTitle}」-> 预计 ${fireBj.hhmm} 首次提醒，未回则每 ${repeatMin} 分钟追催（上限 ${alarm.maxNagCount} 次）`);
        saveSocialV2State();
        return { ok: true, alarm };
    }
    function cancelOwnerEventAlarmV2(_key, alarmId, reason = '已取消/完成') {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        const idx = op.eventAlarms.findIndex((a) => a.id === alarmId);
        if (idx < 0)
            return { ok: false, error: '未找到对应闹钟' };
        const removed = op.eventAlarms.splice(idx, 1)[0];
        const t = hostSt.ownerAlarmTimers.get(alarmId);
        if (t) {
            clearTimeout(t);
            hostSt.ownerAlarmTimers.delete(alarmId);
        }
        if (removed.kind === 'morning')
            op.wakeUpAt = 0;
        pushOwnerProactiveLog(hostSt, `闹钟「${removed.title}」已结束（${reason}）`);
        saveSocialV2State();
        return { ok: true, removed };
    }
    return { createOwnerEventAlarmV2, cancelOwnerEventAlarmV2 };
}
export function createAlarms(ctx) {
    const timers = createAlarmTimers(ctx);
    const syncOwnerEventAlarmsV2 = createAlarmSync(ctx, timers);
    return { ...timers, syncOwnerEventAlarmsV2, ...createAlarmOperations(ctx, timers) };
}
export function createSleepMode(ctx, { createOwnerEventAlarmV2 }, scheduleOwnerProactiveV2) {
    const { getCanonicalOwnerTimerHost, ensureOwnerProactiveState, getOwnerProactiveSchedule, clearOwnerProactiveTimerOnly, clearOwnerWakeUpTimer, pushOwnerProactiveLog, saveSocialV2State, } = ctx;
    function enterOwnerSleepModeV2(key, reason = '开启休眠', { alarmDelayMin = 0, targetTime = '', tier = 'low', title = '早安催醒' } = {}) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        const sched = getOwnerProactiveSchedule();
        clearOwnerProactiveTimerOnly(hostSt);
        clearOwnerWakeUpTimer(hostSt);
        for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
            const t = hostSt.ownerAlarmTimers.get(a.id);
            if (t) {
                clearTimeout(t);
                hostSt.ownerAlarmTimers.delete(a.id);
            }
        }
        op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');
        const sleepNow = Date.now();
        op.isSleeping = true;
        op.sleepEnteredAt = sleepNow;
        op.morningAlarmSent = false;
        op.tempActiveUntil = 0;
        op.pendingProactiveTurn = false;
        op.pendingProactiveCategory = '';
        op.pendingProactiveEventLabel = '';
        const delayMin = Number(alarmDelayMin) > 0 ? Number(alarmDelayMin) : Math.round(sched.sleepAlarmHours * 60);
        const created = createOwnerEventAlarmV2(key || hostKey, {
            kind: 'morning',
            tier: VALID_ALARM_TIERS.includes(tier) ? tier : 'low',
            title: title || '早安催醒',
            delayMin: targetTime ? 0 : delayMin,
            targetTime,
        });
        op.wakeUpAt = created?.alarm?.nextFireAt || 0;
        const wakeBj = op.wakeUpAt ? getBeijingTimeParts(op.wakeUpAt).hhmm : '--';
        pushOwnerProactiveLog(hostSt, `${reason} -> 进入休眠模式 -> 早安催醒闹钟已定在 ${wakeBj}`);
        saveSocialV2State();
        return { ok: true, wakeUpAt: op.wakeUpAt, alarm: created?.alarm };
    }
    function cancelOwnerSleepModeV2(key, reason = '模型判断取消休眠') {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        const wasSleeping = op.isSleeping === true;
        clearOwnerWakeUpTimer(hostSt);
        for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
            const t = hostSt.ownerAlarmTimers.get(a.id);
            if (t) {
                clearTimeout(t);
                hostSt.ownerAlarmTimers.delete(a.id);
            }
        }
        op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');
        op.isSleeping = false;
        if (wasSleeping)
            op.lastWokeUpAt = Date.now();
        op.wakeUpAt = 0;
        op.morningAlarmSent = false;
        pushOwnerProactiveLog(hostSt, `${reason} -> 已关闭休眠，恢复 6 时段作息循环`);
        scheduleOwnerProactiveV2(key || hostKey, { reschedule: true });
        saveSocialV2State();
        return { ok: true };
    }
    function wakeResetOwnerProactiveV2(key, reason = '手动解除休眠/重置状态') {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        const wasSleeping = op.isSleeping === true;
        clearOwnerWakeUpTimer(hostSt);
        clearOwnerProactiveTimerOnly(hostSt);
        for (const a of op.eventAlarms.filter((x) => x.kind === 'morning')) {
            const t = hostSt.ownerAlarmTimers.get(a.id);
            if (t) {
                clearTimeout(t);
                hostSt.ownerAlarmTimers.delete(a.id);
            }
        }
        op.eventAlarms = op.eventAlarms.filter((x) => x.kind !== 'morning');
        op.isSleeping = false;
        if (wasSleeping)
            op.lastWokeUpAt = Date.now();
        op.wakeUpAt = 0;
        op.morningAlarmSent = false;
        op.unansweredProactiveCount = 0;
        op.consecutiveSilentCount = 0;
        op.pendingProactiveTurn = false;
        op.pendingProactiveCategory = '';
        op.pendingProactiveEventLabel = '';
        pushOwnerProactiveLog(hostSt, `${reason} -> 恢复正常 6 时段作息循环`);
        scheduleOwnerProactiveV2(key || hostKey, { reschedule: true });
        saveSocialV2State();
        return { ok: true };
    }
    return { enterOwnerSleepModeV2, cancelOwnerSleepModeV2, wakeResetOwnerProactiveV2 };
}
export function createScheduleEdits(ctx, { enterOwnerSleepModeV2 }, scheduleOwnerProactiveV2) {
    const { getCanonicalOwnerTimerHost, getOwnerProactiveSchedule, rootDir, readConfigObject, cfg, atomicWriteJson, log, ensureOwnerProactiveState, pushOwnerProactiveLog, saveSocialV2State, checkOwnerChat, } = ctx;
    function adjustOwnerSlotByBotV2(key, { slotIndex, tier, name, reason = '', } = {}) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const sched = getOwnerProactiveSchedule();
        if (!sched.allowBotAdjustSlots) {
            return { ok: false, error: '控制台已关闭「允许 Bot 自动调整作息权重」' };
        }
        const idx = Math.round(Number(slotIndex));
        if (!Number.isFinite(idx) || idx < 0 || idx >= sched.slots.length) {
            return { ok: false, error: `slotIndex 必须为 0 ~ ${sched.slots.length - 1}` };
        }
        if (!isTier(tier)) {
            return { ok: false, error: 'tier 必须为 sleep / low / mid / high' };
        }
        const nextSlots = sched.slots.map((s, i) => i === idx ? { ...s, tier, ...(name ? { name: String(name).trim().slice(0, 20) } : {}) } : { ...s });
        if (!nextSlots.some((s) => s.tier !== 'sleep')) {
            return { ok: false, error: '不能将全部 6 个时段均设为休眠，请至少保留 1 个非休眠活跃时段' };
        }
        const nextSched = normalizeOwnerProactiveSchedule({ ...sched, slots: nextSlots });
        try {
            const configFile = path.join(rootDir, 'config.json');
            const file = readConfigObject(configFile);
            const fileV2 = file.socialV2 && typeof file.socialV2 === 'object' && !Array.isArray(file.socialV2)
                ? file.socialV2
                : {};
            file.socialV2 = {
                ...fileV2,
                proactive: {
                    ...(fileV2.proactive ?? cfg.socialV2?.proactive ?? {}),
                    ownerSchedule: nextSched,
                },
            };
            atomicWriteJson(configFile, file);
        }
        catch (err) {
            log(`[ownerProactive] 写入 Bot 作息调整失败: ${(err instanceof Error ? err.message : undefined) ?? err}`);
        }
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
            cfg.socialV2 = {};
        if (!cfg.socialV2.proactive || typeof cfg.socialV2.proactive !== 'object')
            cfg.socialV2.proactive = {};
        cfg.socialV2.proactive.ownerSchedule = nextSched;
        const op = ensureOwnerProactiveState(hostSt);
        const slot = nextSched.slots[idx];
        const tierLabel = nextSched.tiers[tier]?.label || tier;
        const note = `Bot 将「${slot.name} (${slot.startHour}:00-${slot.endHour}:00)」调整为 ${tierLabel}${reason ? `（原因：${String(reason).slice(0, 60)}）` : ''}`;
        op.lastBotSlotAdjustNote = `[${getBeijingTimeParts(Date.now()).full}] ${note}`;
        pushOwnerProactiveLog(hostSt, note);
        scheduleOwnerProactiveV2(key || hostKey, { reschedule: true });
        return { ok: true, slot, schedule: nextSched };
    }
    function clearOwnerProactiveLogsV2(_key) {
        const { hostKey, hostSt } = getCanonicalOwnerTimerHost();
        if (!hostKey || !hostSt)
            return { ok: false, error: '未配置主人 QQ 或主人微信' };
        const op = ensureOwnerProactiveState(hostSt);
        op.logs = [];
        saveSocialV2State();
        return { ok: true };
    }
    function onOwnerRawSleepTagV2(key) {
        if (!checkOwnerChat(key))
            return;
        enterOwnerSleepModeV2(key, '模型触发隐藏休眠标记 [SLEEP]');
    }
    return { adjustOwnerSlotByBotV2, clearOwnerProactiveLogsV2, onOwnerRawSleepTagV2 };
}
