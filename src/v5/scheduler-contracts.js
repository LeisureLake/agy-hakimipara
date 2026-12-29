import { evaluateGroupSmartChime } from '../group-enhancements.js';
import { parsePlatformKey, isPrivateSessionKey } from '../platform-key.js';
import { canShortenQuestionWindow, normalizeMessageMergeConfig } from '../message-merge.js';
import { buildStickerContext } from '../sticker-lib.js';
import { evaluateQuotaBrake } from './quota-brake.js';
import { lookupFriendProactiveConfig } from '../friend-proactive.js';
import { recordCatchReplyParticipant, evaluateCatchReplyFollowup } from './wake-scheduler-helpers.js';
export function resolveSchedulerPorts(parts) {
    const { TURN_BUSY_LEASE_MS, ACTIVE_WAIT_LEASE_MS = 900_000, cfg, socialV2, sqliteMemory, semanticAux, stickerVectorIndex = null, extensionManager, ownerProactiveScheduler, lorebookManager, } = parts.policy;
    const { activeWaits, pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount, messageMediaStore, promptQueues, v2TurnStartAt, collectors, turnLeaseNoted, } = parts.activity;
    const { getState, getCurrentMode, getStickerEntries, getBotForKey, canonicalV2Key, checkOwnerChat, isOwnerQqSessionKey, isOwnerPrivateSessionKey, getOwnerInteropContext, } = parts.identity;
    const { getSocialV2State, saveSocialV2State = null, resolveSessionWakeOverrideV2, resolveSessionRole, extractContextQueryV2, getVisibleStickerEntries, rollbackFactCheckAutoCooldown, isSessionAllowedInCurrentMode, isGroupMutedNow, clearAllPendingWakeLeases, ensureWakeableV2, } = parts.conversation;
    const { isIdleAgyGroup, prewarmSessionForWake, ownerContext = null, prewarmWakeTransport, prewarmWakeInputs, scheduleOwnerProactiveV2, clearOwnerAlarmTimers, wakeRateLimitV2, sendWakePromptV2, log, } = parts.dispatch;
    return {
        TURN_BUSY_LEASE_MS,
        ACTIVE_WAIT_LEASE_MS,
        cfg,
        socialV2,
        sqliteMemory,
        semanticAux,
        stickerVectorIndex,
        extensionManager,
        ownerProactiveScheduler,
        lorebookManager,
        activeWaits,
        pendingWakeKeys,
        wakeConfigUpdatedKeys,
        markReadCalledKeys,
        wakeConfigMissCount,
        messageMediaStore,
        promptQueues,
        v2TurnStartAt,
        collectors,
        turnLeaseNoted,
        getState,
        getCurrentMode,
        getStickerEntries,
        getBotForKey,
        canonicalV2Key,
        checkOwnerChat,
        isOwnerQqSessionKey,
        isOwnerPrivateSessionKey,
        getOwnerInteropContext,
        getSocialV2State,
        saveSocialV2State,
        resolveSessionWakeOverrideV2,
        resolveSessionRole,
        extractContextQueryV2,
        getVisibleStickerEntries,
        rollbackFactCheckAutoCooldown,
        isSessionAllowedInCurrentMode,
        isGroupMutedNow,
        clearAllPendingWakeLeases,
        ensureWakeableV2,
        isIdleAgyGroup,
        prewarmSessionForWake,
        ownerContext,
        prewarmWakeTransport,
        prewarmWakeInputs,
        scheduleOwnerProactiveV2,
        clearOwnerAlarmTimers,
        wakeRateLimitV2,
        sendWakePromptV2,
        log,
    };
}
