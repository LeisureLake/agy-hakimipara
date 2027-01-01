import { wakeDecision, wakeDeliveryDecision } from './wake-policy.js';
import { releaseWake, captureWake } from './wake-ownership.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { channelMessage } from '../channel-message.js';
import { createExtensionVoiceDeliveryTicket } from './delivery-guards.js';
import { ownerReplySource } from './reply-ticket.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { mergeBuiltinHeartExtraPrompts } from '../memory/hakimi-heart-core.js';
import { isTimerWakeReason, capturePokeTrigger, executeControlledPokeBackV2, } from './wake-scheduler-helpers.js';
function messageOf(e) {
    return e && typeof e === 'object' && 'message' in e ? (e.message ?? e) : e;
}
function prepareWake(deps, runtime, checkOwnerChat, key, reason) {
    const { cfg, socialV2, getCurrentMode, getSocialV2State, isGroupMutedNow, ensureOwnerProactiveState, rollbackFactCheckAutoCooldown, isSessionAllowedInCurrentMode, log, } = deps;
    const readDecision = () => {
        if (socialV2.paused || cfg.socialV2?.enabled === false)
            return 'skip';
        const mode = typeof getCurrentMode === 'function'
            ? getCurrentMode()
            : typeof currentMode !== 'undefined' ? currentMode : 'chat';
        return wakeDecision(mode, false, true, reason);
    };
    const decision = readDecision();
    if (decision === 'skip') {
        rollbackFactCheckAutoCooldown(key, reason);
        return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
        rollbackFactCheckAutoCooldown(key, reason);
        log(`[reserved2] 跳过唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
        return;
    }
    if (isGroupMutedNow(key)) {
        rollbackFactCheckAutoCooldown(key, reason);
        log(`[reserved2] 跳过唤醒 ${key}（${reason}）：该群当前处于禁言退避期`);
        return;
    }
    if (decision === 'check-target' &&
        !runtime().proactiveTargetEnabled(key) &&
        !(checkOwnerChat(key) && ensureOwnerProactiveState(getSocialV2State(key))?.forceTestWake)) {
        if (checkOwnerChat(key)) {
            const stOwner = socialV2.conversations.get(key);
            const opOwner = stOwner ? ensureOwnerProactiveState(stOwner) : null;
            if (opOwner) {
                opOwner.pendingProactiveTurn = false;
                opOwner.pendingProactiveTierLabel = '';
            }
        }
        rollbackFactCheckAutoCooldown(key, reason);
        return;
    }
    const st = getSocialV2State(key);
    if (!isTimerWakeReason(reason) &&
        String(reason ?? '').split(':')[0] !== 'poke' &&
        !(Array.isArray(st.unread) && st.unread.length > 0)) {
        rollbackFactCheckAutoCooldown(key, reason);
        log(`[reserved2] 跳过空唤醒 ${key}（${reason}）：当前无未读消息 (unreadCount=0)`);
        return;
    }
    st.pendingExtExtraPrompt = null;
    return { canWake: () => readDecision() !== 'skip', st };
}
function prepareHook(deps, checkOwnerChat, st, { key, retry, triggerSeqArg, reason }) {
    const { cfg, sqliteMemory, companionState, isOwnerQqSessionKey, ownerContext = null } = deps;
    const trigger = reason === 'poke' ? capturePokeTrigger(st, triggerSeqArg) : null;
    const recentUserText = (Array.isArray(st.unread) ? st.unread : [])
        .filter((m) => m && !m.isSelf)
        .slice(-3)
        .map((m) => String(m.plain || m.text || '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 300);
    const ownerWake = Boolean(typeof checkOwnerChat === 'function' && checkOwnerChat(key));
    const profile = ownerWake && cfg.socialV2?.memoryV2?.enabled !== false && !ownerContext?.isTargetKey?.(key)
        ? sqliteMemory?.growth?.snapshot(key, Date.now(), st.unread?.findLast((m) => m && !m.isSelf)?.time)
        : null;
    let heartSnapshot = null;
    if (profile?.enabled && profile.linked) {
        const snap = companionState?.getSnapshot?.();
        const m = snap?.config?.moodEnabled === false ? null : snap?.mood;
        heartSnapshot = {
            ...profile,
            samples: m ? profile.samples : [],
            mood: m ? { name: m.label, v: m.valence, energy: m.arousal } : null,
            sleeping: Boolean(st.ownerProactive?.isSleeping || snap?.circadian?.phase === 'sleeping'),
        };
    }
    const replySource = !retry && ownerWake && !ownerContext?.isTargetKey?.(key)
        ? ownerReplySource(key, st, isOwnerQqSessionKey?.(key))
        : null;
    const livePort = Number(cfg?.consolePort || cfg?.port) || 3847;
    let voiceDelivery = null;
    if (key && !/^wechat:/i.test(String(key))) {
        try {
            const issued = createExtensionVoiceDeliveryTicket({
                sessionKey: key,
                extensionId: 'wake_hook',
            });
            voiceDelivery = {
                callbackUrl: `http://127.0.0.1:${livePort}/api/socialV2/ext-deliver-voice`,
                deliveryTicket: issued.ticket,
                expiresAt: issued.expiresAt,
            };
        }
        catch (cause) {
            fallbackChannel.publish('v5.wake-delivery:fallback:sendWakePromptV2.createExtensionVoiceDeliveryTicket', cause);
        }
    }
    return { trigger, recentUserText, ownerWake, heartSnapshot, replySource, voiceDelivery };
}
// Bind before awaiting extension hooks. A removed target cannot become a later speaker's retry.
function pinWakeTarget(st, seq, reason) {
    if (!seq || isTimerWakeReason(reason))
        return undefined;
    const row = st.unread.find(m => m.seq === seq);
    if (!row)
        return () => false;
    const sender = row.userId ?? row.senderId;
    const messageId = row.messageId;
    return () => st.unread.some(m => m.seq === seq && !m.isSelf && !('recalled' in m && m.recalled) &&
        (m.userId ?? m.senderId) === sender && m.messageId === messageId);
}
function resolveTriggerSeq(retry, explicit, reason, lookup) {
    return Number(retry?.triggerSeq || explicit || lookup?.(reason)) || 0;
}
async function finishWake(deps, runtime, wakeRateLimitV2, onQueued, sendWakePromptV2, request, st, replyDelivery) {
    const { pendingWakeKeys, saveSocialV2State, rollbackFactCheckAutoCooldown, clearPendingFactCheckCooldown, armPendingWakeLease, disarmPendingWakeLease, deliverPrompt, log, } = deps;
    const { key, reason, scheduledAt, retry, prepTicket, triggerSeqArg: effectiveTriggerSeq, promptText, wakeAt } = request;
    if (request.targetValid?.() === false) {
        rollbackFactCheckAutoCooldown(key, reason);
        return;
    }
    if (runtime().isConversationBusyV2(key, st)) {
        runtime().queueBusyWakeV2(key, st, reason, scheduledAt, effectiveTriggerSeq);
        return;
    }
    const now = Date.now();
    const { waitMs, isDirectWake } = wakeRateLimitV2(key, reason, st, now);
    if (waitMs) {
        if (!st.rateLimitRetryTimer) {
            const triggerSeq = effectiveTriggerSeq ||
                st.unread?.findLast((msg) => msg && !msg.isSelf && Number(msg.receivedAt) <= scheduledAt)?.seq;
            const targetValid = request.targetValid ?? pinWakeTarget(st, triggerSeq ?? 0, reason);
            st.rateLimitRetryTimer = setTimeout(() => {
                st.rateLimitRetryTimer = null;
                if (deps.getSocialV2State(key) !== st)
                    return;
                if (targetValid?.() === false) {
                    rollbackFactCheckAutoCooldown(key, reason);
                    return;
                }
                if (!isTimerWakeReason(reason) &&
                    !deps.isDirectedWakeReason(reason) &&
                    !(Array.isArray(st.unread) && st.unread.length > 0)) {
                    log(`[reserved2] 限频重试前发现未读已清空，跳过 ${key}（${reason}）`);
                    return;
                }
                void sendWakePromptV2(key, reason, scheduledAt, {
                    triggerSeq,
                    firstWakeAt: retry?.firstWakeAt ?? wakeAt,
                    count: (retry?.count ?? 0) + 1,
                }).catch((error) => log(`[reserved2] 限频重试唤醒异常 ${key}:`, messageOf(error)));
            }, waitMs);
            st.rateLimitRetryTimer.unref?.();
        }
        log(`[reserved2] ${isDirectWake ? '直接点名唤醒触发防轰炸上限' : '常规唤醒频率超限（直接 @/引用仍可唤醒）'}，${Math.round(waitMs / 1000)}s 后重试 ${key}（${reason}）`);
        return;
    }
    if (st.rateLimitRetryTimer) {
        clearTimeout(st.rateLimitRetryTimer);
        st.rateLimitRetryTimer = null;
    }
    st.preSleepWaitSatisfiedAt = 0;
    st.preSleepWaitObservedAt = 0;
    st.preSleepWaitAccumMs = 0;
    runtime().cancelReplyCheckV2(key);
    const wakeTime = now;
    st.wakeTimes.push(wakeTime);
    if (st.wakeTimes.length > 200)
        st.wakeTimes = st.wakeTimes.slice(-200);
    const prevSleepUntil = st.wakeConfig.sleepUntil;
    const hadFiniteSleep = !st.wakeConfig.infinite && !!prevSleepUntil && Number.isFinite(Date.parse(String(prevSleepUntil)));
    if (st.sleepTimer) {
        clearTimeout(st.sleepTimer);
        st.sleepTimer = null;
    }
    st.wakeConfig.sleepUntil = null;
    st.wakeConfig.lastWakeAt = now;
    st.wakeConfig.wakeCount = (st.wakeConfig.wakeCount || 0) + 1;
    st.lastWakeReason = reason;
    saveSocialV2State({ key });
    log(`[reserved2] 唤醒 ${key}（${reason}）`);
    pendingWakeKeys.add(key);
    const canSettle = captureWake(pendingWakeKeys, key, true);
    const ownsLease = captureWake(pendingWakeKeys, key);
    const rollback = () => {
        releaseWake(pendingWakeKeys, key, disarmPendingWakeLease, ownsLease);
        const idx = st.wakeTimes.lastIndexOf(wakeTime);
        if (idx >= 0)
            st.wakeTimes.splice(idx, 1);
        rollbackFactCheckAutoCooldown(key, reason);
        if (hadFiniteSleep) {
            st.wakeConfig.sleepUntil = prevSleepUntil;
            st.wakeConfig.infinite = false;
        }
        saveSocialV2State({ key });
        if (hadFiniteSleep)
            runtime().setupSleepTimerV2(key);
    };
    try {
        let result;
        try {
            armPendingWakeLease(key);
            result = await deliverPrompt(key, promptText, {
                wakeReason: reason,
                ownsLease,
                ...(replyDelivery ? { replyDelivery } : {}),
                scheduledAt,
                wakeAt,
                retry,
                prepTicket,
                ...(effectiveTriggerSeq > 0 ? { triggerSeq: effectiveTriggerSeq } : {}),
            });
        }
        catch (error) {
            if (!canSettle())
                return;
            rollback();
            log(`[reserved2] 唤醒投递失败 ${key}: ${messageOf(error)}`);
            return;
        }
        if (!canSettle())
            return;
        const decision = wakeDeliveryDecision(result);
        if (decision === 'rollback') {
            rollback();
            log(`[reserved2] 唤醒${result?.skipped ? '已跳过' : '投递被拒'} ${key}: ${result?.error || 'skipped'}`);
        }
        else if (decision === 'queued') {
            onQueued(key, reason);
        }
        else {
            clearPendingFactCheckCooldown(key, reason);
        }
    }
    finally {
        canSettle.dispose();
    }
}
export function createWakeDelivery(deps, runtime, checkOwnerChat, wakeRateLimitV2, onQueued) {
    const { STATE_DIR = '', cfg, extensionManager, botPermissions = null, getBotForKey, captureSendGuard = null, getSocialV2State, saveSocialV2State, isGroupMutedNow, v2ToolEnabled, rollbackFactCheckAutoCooldown, isSessionAllowedInCurrentMode, ownerContext = null, log, } = deps;
    return async function sendWakePromptV2(key, reason, scheduledAt = 0, retry = null, prepTicket = null, triggerSeqArg = 0, promptText = '') {
        const wakeAt = Date.now();
        const ready = prepareWake(deps, runtime, checkOwnerChat, key, reason);
        if (!ready)
            return;
        const { canWake, st } = ready;
        triggerSeqArg = resolveTriggerSeq(retry, triggerSeqArg, reason, deps.wakeReasonSeq);
        const targetValid = pinWakeTarget(st, triggerSeqArg, reason);
        const request = { key, reason, scheduledAt, retry, prepTicket, triggerSeqArg, promptText, wakeAt, targetValid };
        let replyDelivery;
        if (extensionManager) {
            const { trigger, recentUserText, ownerWake, heartSnapshot, replySource, voiceDelivery } = prepareHook(deps, checkOwnerChat, st, request);
            const wakeHook = await extensionManager.runHook('onBeforeWake', {
                sessionKey: key,
                reason,
                unreadCount: Array.isArray(st.unread) ? st.unread.length : 0,
                isOwnerSession: ownerWake,
                recentUserText,
                channelMessage: recentUserText ? channelMessage(key, recentUserText, 'recent') : null,
                ...(voiceDelivery ? { voiceDelivery } : {}),
            }, { heartSnapshot, replySource });
            // Drop stale hook effects before installing extra prompts or dispatching a poke.
            const stillCurrent = () => getSocialV2State(key) === st && targetValid?.() !== false;
            if (targetValid && !stillCurrent()) {
                rollbackFactCheckAutoCooldown(key, reason);
                return;
            }
            if (replySource && typeof wakeHook?.replyDelivery === 'function') {
                replyDelivery = { source: replySource, deliver: wakeHook.replyDelivery };
            }
            if (wakeHook?.skip) {
                // 跳过模型唤醒和执行扩展动作是两个结果。失败保留未读，不自动重发或转交大模型。
                const requested = reason === 'poke' && wakeHook?.pokeBack === true;
                const canPokeBack = () => canWake() &&
                    isSessionAllowedInCurrentMode(key) &&
                    !isGroupMutedNow(key) &&
                    stillCurrent();
                const poked = requested &&
                    (await executeControlledPokeBackV2({
                        key,
                        st,
                        trigger,
                        cfg,
                        canPokeBack,
                        v2ToolEnabled,
                        getBotForKey,
                        captureSendGuard,
                        botPermissions,
                        saveSocialV2State,
                        log,
                    }));
                rollbackFactCheckAutoCooldown(key, reason);
                log(`[extensions] 扩展钩子跳过唤醒 ${key}（${reason}）${requested && !poked ? '，回戳未完成' : ''}`);
                return;
            }
            const mergedExtra = mergeBuiltinHeartExtraPrompts({
                stateDir: STATE_DIR,
                log,
                key,
                ownerWake,
                isPrivate: isPrivateSessionKey(key),
                isTargetKey: Boolean(ownerContext?.isTargetKey?.(key)),
                reason,
                unreadCount: Array.isArray(st.unread) ? st.unread.length : 0,
                recentUserText,
                heartSnapshot,
                extraPrompts: wakeHook?.extraPrompts ?? [],
            });
            if (mergedExtra)
                st.pendingExtExtraPrompt = { text: mergedExtra, at: Date.now() };
        }
        return finishWake(deps, runtime, wakeRateLimitV2, onQueued, sendWakePromptV2, request, st, replyDelivery);
    };
}
export function wakeDeliveryPorts(parts, isDirectedWakeReason) {
    return {
        isDirectedWakeReason,
        ...(parts.wakeServices.STATE_DIR !== undefined ? { STATE_DIR: parts.wakeServices.STATE_DIR } : {}),
        cfg: parts.wakeServices.cfg,
        extensionManager: parts.wakeServices.extensionManager,
        ...(parts.wakeIdentity.botPermissions !== undefined ? { botPermissions: parts.wakeIdentity.botPermissions } : {}),
        getBotForKey: parts.wakeIdentity.getBotForKey,
        ...(parts.wakeIdentity.captureSendGuard !== undefined ? { captureSendGuard: parts.wakeIdentity.captureSendGuard } : {}),
        getSocialV2State: parts.wakeIntake.getSocialV2State,
        saveSocialV2State: parts.wakeIntake.saveSocialV2State,
        isGroupMutedNow: parts.wakeIntake.isGroupMutedNow,
        v2ToolEnabled: parts.promptFormatting.v2ToolEnabled,
        rollbackFactCheckAutoCooldown: parts.wakeDispatch.rollbackFactCheckAutoCooldown,
        isSessionAllowedInCurrentMode: parts.wakeDispatch.isSessionAllowedInCurrentMode,
        ...(parts.wakeDispatch.ownerContext !== undefined ? { ownerContext: parts.wakeDispatch.ownerContext } : {}),
        log: parts.wakeDispatch.log,
        getCurrentMode: parts.wakeIdentity.getCurrentMode,
        socialV2: parts.wakeServices.socialV2,
        ensureOwnerProactiveState: parts.promptFormatting.ensureOwnerProactiveState,
        sqliteMemory: parts.wakeServices.sqliteMemory,
        companionState: parts.wakeServices.companionState,
        isOwnerQqSessionKey: parts.wakeIdentity.isOwnerQqSessionKey,
        pendingWakeKeys: parts.wakeTurnState.pendingWakeKeys,
        deliverPrompt: parts.wakeDispatch.deliverPrompt,
        disarmPendingWakeLease: parts.wakeDispatch.disarmPendingWakeLease,
        armPendingWakeLease: parts.wakeDispatch.armPendingWakeLease,
        wakeReasonSeq: parts.wakeDispatch.wakeReasonSeq,
        clearPendingFactCheckCooldown: parts.wakeDispatch.clearPendingFactCheckCooldown,
    };
}
