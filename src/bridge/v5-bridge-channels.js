import path from 'node:path';
import { selectRoleText, } from '../role-card.js';
import { OneBotClient, text, } from '../onebot-client.js';
import { createOneBotLauncher, } from '../onebot-launcher.js';
import { selectHybridMemories, } from '../bm25-search.js';
import { recordSmartChimeReply, transcribeIncomingVoiceSegments, } from '../group-enhancements.js';
import { detectAudioFormat, } from '../native-media.js';
import { sanitizeDisplayName, } from '../memory-sqlite.js';
import { proxyAwareFetch, } from '../system-proxy.js';
import { truncateText, } from '../md-to-plain.js';
import { normalizeOwnerProactiveState, } from '../owner-proactive.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey, } from '../platform-key.js';
import { compactModelMessage, describeAge, sanitizeUntrustedText, } from '../qq-model-view.js';
import { attachOneBotEventDispatch, } from '../events/onebot-dispatch.js';
import { startBridgeExtensionScheduler, } from '../extensions/scheduler.js';
import { DESKTOP_PET_SESSION_KEY, resolveOwnerChannelPersonaSignature, createDesktopPetRuntime, normalizeDesktopPetConfig, } from '../desktop-pet.js';
import { sanitizeForwardId, } from '../forward.js';
import { readJsonSafe, readConfigObject, atomicWriteJson, SILENT_MARKER, SPACE_SPLIT_HINT, DIRECTION_HINT, agyEffortOptions, normalizeReasoningEffort, sanitizeRoleName, ignoredSender, boundedTimerDelay, convKey, withTimeout, segmentsToText, startBridgeTransportLaunchers, } from './bootstrap-fs-and-lock.js';
import { SEND_TIMEOUT_MS, DSH_CONTROL_TIMEOUT_MS, } from './config-and-token-guard.js';
import { createSlangRuntime, assembleSlangRuntime } from './slang-runtime.js';
import { createWakeAndRoleHelpers, } from './social-v2-wake-and-role-helpers.js';
import { createOwnerProactiveScheduler, } from './owner-proactive-scheduler.js';
import { createSocialV2Persistence, } from './social-v2-persistence.js';
import { createSocialV1Engine, } from './social-v1-engine.js';
import { createGroupMemberAndReplyResolver, } from './group-member-reply-resolver.js';
import { createSnapshotAndNoticesRuntime, assembleSnapshotAndNoticesRuntime, } from './social-v2-snapshot-and-notices.js';
import { createIncomingCommandAndChatHandler, assembleIncomingCommandAndChatHandler, } from './incoming-command-and-chat-handler.js';
import { createAdminModelCommandHandler, } from '../admin-model-command.js';
import { syncV1SocialLoopForMode, } from './domain-context-facade.js';
import { createRemoteTaskRunner, } from '../remote-task-runner.js';
import { createJoinRequestManager, } from '../join-requests.js';
import { SESSION_WAKE_PRESETS, createModelCatalogAndWakeGuards, } from './lifecycle-and-whale-wiring.js';
import { live, fallbackChannel } from './v5-bridge-bootstrap.js';
function slangStorage(ctx) {
    const { STATE_DIR, SLANG_FILE, SLANG_SESSION_FILE, log } = ctx.files;
    return {
        STATE_DIR, SLANG_FILE, SLANG_SESSION_FILE,
        getSlangEntries: () => ctx.stores.slangEntries,
        setSlangEntries: (list) => {
            ctx.stores.slangEntries = Array.isArray(list) ? list : [];
        },
        getSlangStoreWritable: () => ctx.stores.slangStoreWritable, readJsonSafe, atomicWriteJson, log
    };
}
function slangLearning(ctx) {
    const { cfg, learnerSessions, learnerCollectors, learnerWaiters, modelAppliedSessions } = ctx.stores;
    const { api, isAgyBackend } = ctx.backend;
    const { resolvePresetName, stopRetiredSessionWork } = ctx.delivery;
    return {
        getCfg: () => cfg, getApi: () => api, getIsAgyBackend: () => isAgyBackend,
        getDshReady: () => ctx.stores.dshReady, getCurrentMode: () => ctx.stores.currentMode,
        getSlangLearnerSessionId: () => ctx.stores.slangLearnerSessionId,
        setSlangLearnerSessionId: (sid) => {
            ctx.stores.slangLearnerSessionId = sid;
        }, learnerSessions,
        learnerCollectors, learnerWaiters, getModelAppliedSessions: () => modelAppliedSessions, resolvePresetName,
        stopRetiredSessionWork, ensureChatModel: (...a) => ctx.contacts.ensureChatModel(...a)
    };
}
function slangConversation(ctx) {
    const { canonicalV2Key } = ctx.files;
    const { slangWindows, slangExtractionCooldowns, slangSubmitTimes, getSocialV2State } = ctx.stores;
    const { maybeQueueSlangResearch } = ctx.media;
    const { semanticAux } = ctx.companion;
    return {
        slangWindows, slangExtractionCooldowns, slangSubmitTimes, canonicalV2Key,
        getSocialV2State: (k) => getSocialV2State(k), maybeQueueSlangResearch, semanticAux
    };
}
function noticeRuntime(ctx) {
    const { cfg, socialV2, getBotForKey, wechatHealth } = ctx.stores;
    const { log, STATE_DIR, appendActivity } = ctx.files;
    const { botLoopGuard } = ctx.memory;
    return {
        botLoopGuard, STATE_DIR, SEND_TIMEOUT_MS, getCfg: () => cfg,
        getCurrentMode: () => ctx.stores.currentMode, getSocialV2: () => socialV2,
        getSelfUserId: () => ctx.stores.selfUserId, getSelfDisplayName: () => ctx.stores.selfDisplayName,
        getWechatSelfName: () => String(wechatHealth?.nickname || cfg.wechat?.selfName || '').trim(),
        getBot: () => ctx.stores.bot, getBotForKey: (k) => getBotForKey(k),
        getJoinRequestManager: () => ctx.stores.joinRequestManager, wechatHealth, appendActivity, log
    };
}
function noticeMemory(ctx) {
    const { pendingFactCheckByKey, getSocialV2State } = ctx.stores;
    const { semanticAux, companionState } = ctx.companion;
    const { recordSlangUsedOnSendV2 } = ctx.social;
    const { extensionManager } = ctx.backend;
    const { factCheckStore, trpgStore } = ctx.identity;
    const { sqliteMemory } = ctx.memory;
    return {
        sqliteMemory, semanticAux, companionState, extensionManager, factCheckStore,
        trpgStore, pendingFactCheckByKey, recordSlangUsedOnSendV2, getSocialV2State
    };
}
function noticeOwner(ctx) {
    const { resolveSessionRole } = ctx.files;
    const { onOwnerPrivateIncomingV2, onOwnerPrivateSentV2, desktopPetRuntime } = ctx.social;
    const { redactKnownTokensOnly } = ctx.outbound;
    const { ownerContext, isOwnerQqSessionKey, isOwnerChatSessionKey, isOwnerWechatSessionKey } = ctx.identity;
    return {
        isOwnerQqSessionKey, isOwnerChatSessionKey,
        onOwnerPrivateIncomingV2: (k, st, ...args) => onOwnerPrivateIncomingV2(k, live(st), ...args),
        onOwnerPrivateSentV2: (k, st, ...args) => onOwnerPrivateSentV2(k, live(st), ...args),
        onOwnerCrossChannelBubble: (k, dir, txt) => {
            if (isOwnerQqSessionKey(k))
                desktopPetRuntime?.notifyCrossChannelOwnerMessage?.({
                    channel: 'qq', sourceKey: k, direction: dir, text: txt,
                });
            else if (isOwnerWechatSessionKey(k))
                desktopPetRuntime?.notifyCrossChannelOwnerMessage?.({
                    channel: 'wechat', sourceKey: k, direction: dir, text: txt,
                });
        },
        ownerContext, resolveSessionRole, redactKnownTokensOnly
    };
}
function noticeGroups(ctx) {
    const { canonicalV2Key, allowed } = ctx.files;
    const { resolveSessionWakeOverrideV2 } = ctx.social;
    const { shouldBlockSilentReply } = ctx.outbound;
    const { groupWelcomeTracker } = ctx.identity;
    const { modeAllowed } = ctx.delivery;
    return {
        groupWelcomeTracker, parsePlatformKey, isGroupSessionKey, convKey, canonicalV2Key,
        allowed, modeAllowed, shouldBlockSilentReply,
        isLiftBanEvent: (sub, duration) => {
            if (sub === 'lift_ban' || (sub !== 'ban' && duration <= 0))
                return true;
            return false;
        },
        shouldWelcomeGroupSession: (cfg, key) => ctx.files.shouldWelcomeGroupSession(resolveSessionWakeOverrideV2, cfg, key),
        sanitizeDisplayName
    };
}
function noticeDelivery(ctx) {
    const { drainPromptQueue, captureSendGuard, suggestQuietMsV2 } = ctx.outbound;
    const { rememberSelfSentMessageId } = ctx.media;
    return {
        recordSmartChimeReply: (st, opts) => recordSmartChimeReply(live(st), opts),
        clearSocialV2Timers: (k) => ctx.wake.clearSocialV2Timers(k), drainPromptQueue,
        appendSocialV2Message: (...a) => ctx.wake.appendSocialV2Message(...a),
        scheduleWakeV2: (...a) => ctx.wake.scheduleWakeV2(...a), captureSendGuard, text, withTimeout,
        rememberSelfSentMessageId, suggestQuietMsV2: (st) => suggestQuietMsV2(live(st))
    };
}
function noticeContext(ctx) {
    const { findMessageMedia, fetchMediaData } = ctx.backend;
    const { v2ToolEnabled } = ctx.identity;
    return {
        describeAge,
        compactModelMessage: (row, opts) => compactModelMessage(row, opts),
        preferAnimatedVideo: () => ctx.backend.isAgyBackend && ctx.backend.api.backendMode === 'agy-cli' &&
            !ctx.backend.api.isExternalBackendActive(),
        findMessageMedia, fetchMediaData, v2ToolEnabled
    };
}
function inboundRuntime(ctx) {
    const { ROOT, STATE_DIR, appendActivity, log } = ctx.files;
    const { cfg, wechatHealth } = ctx.stores;
    const { api } = ctx.backend;
    return {
        ROOT, STATE_DIR, DSH_CONTROL_TIMEOUT_MS, getCfg: () => cfg,
        getState: () => ctx.files.state, getApi: () => api, getBot: () => ctx.stores.bot,
        getWechatBot: () => ctx.stores.wechatBot, getWhaleWechatAdapter: () => ctx.stores.whaleWechatAdapter,
        getDshReady: () => ctx.stores.dshReady, getCurrentMode: () => ctx.stores.currentMode,
        getSelfUserId: () => ctx.stores.selfUserId, getSelfDisplayName: () => ctx.stores.selfDisplayName,
        wechatHealth, appendActivity, log
    };
}
function inboundSessions(ctx) {
    const { sessionTransportMap, qqEntityIds, wechatEntityIds, modelAppliedSessions, reverse, collectors, sendToolSucceededSessions, pendingSendToolCalls, v2TurnStartAt, turnLeaseNoted, toolCallNames, sessionPromises, pendingWakeKeys, wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount } = ctx.stores;
    const { sessionRegistry } = ctx.memory;
    const { selfRefShownSessions } = ctx.media;
    return {
        sessionRegistry, sessionTransportMap, qqEntityIds, wechatEntityIds,
        modelAppliedSessions, reverse, collectors, sendToolSucceededSessions, pendingSendToolCalls, v2TurnStartAt,
        turnLeaseNoted, toolCallNames, sessionPromises, selfRefShownSessions, pendingWakeKeys,
        wakeConfigUpdatedKeys, markReadCalledKeys, wakeConfigMissCount,
        bumpSessionEpoch: () => {
            ctx.stores.sessionEpoch += 1;
        }
    };
}
function inboundSocial(ctx) {
    const { socialV2, slangWindows, slangExtractionCooldowns, slangSubmitTimes, social } = ctx.stores;
    const { scheduleSocialReply } = ctx.outbound;
    const { cancelSocialTimers, isSocialEnabled, appendRecentMessage, socialState, appendSummary, triggerActiveDurationExit, isDirectAddress, enterActive, buildContextBlock } = ctx.notices;
    const { feedSlangWindow } = ctx.social;
    return {
        slangWindows, slangExtractionCooldowns, slangSubmitTimes, getSocial: () => social,
        getSocialV2: () => socialV2, feedSlangWindow, isSocialEnabled, appendRecentMessage, socialState,
        appendSummary, triggerActiveDurationExit, scheduleSocialReply, isDirectAddress, enterActive,
        buildContextBlock, cancelSocialTimers
    };
}
function inboundKnowledge(ctx) {
    const { pendingFactCheckByKey, pendingIdiomByKey } = ctx.stores;
    const { sqliteMemory, factCheckAutoCooldown, pendingFactCheckPrevCooldown, silenceJudge } = ctx.memory;
    const { semanticAux, agyDailySchedule, ncmTogether } = ctx.companion;
    const { trpgStore, repeatChain, factCheckStore, idiomHistoryStore } = ctx.identity;
    const { extensionManager } = ctx.backend;
    return {
        agyDailySchedule, ncmTogether, extensionManager, sqliteMemory, trpgStore,
        repeatChain, factCheckStore, idiomHistoryStore, factCheckAutoCooldown, pendingFactCheckPrevCooldown,
        pendingFactCheckByKey, pendingIdiomByKey, silenceJudge, semanticAux
    };
}
function inboundMessages(ctx) {
    const { matchesPlatformScopedList, allowed, redactSensitiveText } = ctx.files;
    const { botLoopGuard } = ctx.memory;
    const { isOwnerUser, ownerContext } = ctx.identity;
    const { resolveGroupMemberName, rememberGroupMemberCard, resolveReplyInfo, isQuoteTargetSelf, isGroupMutedNow, hasAtAllWithoutExplicitSelf } = ctx.notices;
    const { modeAllowed, isSessionAllowedInCurrentMode } = ctx.delivery;
    return {
        botLoopGuard, convKey, matchesPlatformScopedList, modeAllowed, allowed,
        ignoredSender, isSessionAllowedInCurrentMode, resolveGroupMemberName, rememberGroupMemberCard,
        resolveReplyInfo,
        warmSelfGroupCard: async (k, uid) => {
            await resolveGroupMemberName(k, uid, 'qq');
        },
        segmentsToText, isQuoteTargetSelf, sanitizeDisplayName, sanitizeUntrustedText, isGroupMutedNow,
        hasAtAllWithoutExplicitSelf, isOwnerUser, ownerContext, redactSensitiveText
    };
}
function inboundMedia(ctx) {
    const { extractMediaFromSegments } = ctx.files;
    const { messageMediaStore, seenForwardIds } = ctx.stores;
    const { warmIncomingMediaForWake } = ctx.notices;
    const { MAX_MEDIA_COUNT, MAX_MEDIA_STORE_PER_KEY, fetchOneBotImage, fetchOneBotAvBuffer, mediaHintFor } = ctx.backend;
    const { sendExtractedVideoV2 } = ctx.media;
    return {
        preparePrivateImage: ctx.media.preparePrivateImage, imagegenGuard: ctx.stores.refImageStore?.imagegenGuard,
        v2ToolEnabled: ctx.identity.v2ToolEnabled,
        MAX_MEDIA_COUNT, MAX_MEDIA_STORE_PER_KEY, messageMediaStore, seenForwardIds,
        extractMediaFromSegments,
        transcribeIncomingVoiceSegments: (options) => transcribeIncomingVoiceSegments(options),
        fetchOneBotImage, fetchOneBotAvBuffer, detectAudioFormat, sendExtractedVideoV2, mediaHintFor, warmIncomingMediaForWake
    };
}
function inboundRoles(ctx) {
    const { readRoleState, writeRoleState, resolveSessionRole } = ctx.files;
    const { currentRoleHint } = ctx.social;
    return {
        readRoleState, writeRoleState, resolveSessionRole, sanitizeRoleName,
        currentRoleHint, readConfigObject, atomicWriteJson
    };
}
function inboundDelivery(ctx) {
    const { forgetAgentToken, saveState } = ctx.files;
    const { sendToQQ, drainPromptQueue, lastSendSucceeded, deliverPrompt } = ctx.outbound;
    const { recordSentMessagesV2, recordExtensionHistoryV2 } = ctx.notices;
    const { queued, queuedHintAt, forgetDeliveryCursor, sendQueueHintOnce } = ctx.delivery;
    return {
        SILENT_MARKER, DIRECTION_HINT, SPACE_SPLIT_HINT, queued, queuedHintAt,
        handlePendingAnswer: (...a) => ctx.mux.handlePendingAnswer(...a),
        cancelPendingEntry: (...a) => ctx.mux.cancelPendingEntry(...a), forgetDeliveryCursor, drainPromptQueue,
        forgetAgentToken, saveState, withTimeout, sendToQQ, lastSendSucceeded, recordSentMessagesV2,
        recordExtensionHistoryV2, deliverPrompt, sendQueueHintOnce
    };
}
function inboundWake(ctx) {
    const { getSocialV2State } = ctx.stores;
    const { saveSocialV2State, readThroughSeqV2, acknowledgeMessagesV2 } = ctx.notices;
    const { disarmPendingWakeLease } = ctx.delivery;
    const { resolveSessionWakeOverrideV2 } = ctx.social;
    const { clearSocialV2Timers, appendSocialV2Message, evaluateWakeTriggerV2, isDirectedWakeReason, extendPendingMessageMergeV2, appendSocialV2Poke, scheduleWakeV2 } = ctx.wake;
    return {
        clearSocialV2Timers, disarmPendingWakeLease, saveSocialV2State,
        appendSocialV2Message, resolveSessionWakeOverrideV2,
        readThroughSeqV2: (st, ...args) => readThroughSeqV2(live(st), ...args),
        acknowledgeMessagesV2: (st, ...args) => acknowledgeMessagesV2(live(st), ...args),
        evaluateWakeTriggerV2: (k, st, ...args) => evaluateWakeTriggerV2(k, live(st), ...args),
        isDirectedWakeReason,
        extendPendingMessageMergeV2: (k, st, ...args) => extendPendingMessageMergeV2(k, live(st), ...args),
        appendSocialV2Poke, getSocialV2State, scheduleWakeV2,
        isPokeBlockedByOverride: (a, b) => resolveSessionWakeOverrideV2(b || a)?.preset === 'at_only'
    };
}
function createInboundCommands(ctx) {
    const { ROOT, STATE_DIR, appendActivity, log } = ctx.files;
    const { cfg, socialV2 } = ctx.stores;
    const { sendToQQ, redactKnownTokensOnly } = ctx.outbound;
    const { sqliteMemory, botPermissions } = ctx.memory;
    const { semanticAux, runtimeDb } = ctx.companion;
    const { isOwnerPrivateSessionKey, isOwnerUser } = ctx.identity;
    const { recordSentMessagesV2 } = ctx.notices;
    const { api, isAgyBackend } = ctx.backend;
    const remoteTaskRunner = createRemoteTaskRunner({
        ROOT, stateDir: STATE_DIR, workspaceDir: ROOT, fetchImpl: proxyAwareFetch, getCfg: () => cfg,
        sendToQQ: (key, text, opts) => sendToQQ(key, text, opts), getSocialV2: () => socialV2,
        getBot: () => ctx.stores.bot, sqliteMemory, semanticAux, redactSensitiveText: redactKnownTokensOnly,
        onTaskResultDelivered: (task, summary) => {
            if (task?.originKey &&
                summary &&
                isOwnerPrivateSessionKey(task.originKey) &&
                typeof recordSentMessagesV2 === 'function') {
                recordSentMessagesV2(task.originKey, [summary]);
            }
        },
        appendActivity, log,
    });
    ctx.stores.joinRequestManager = createJoinRequestManager({
        runtimeDb, getCfg: () => cfg, getBot: () => ctx.stores.bot, getSelfUserId: () => ctx.stores.selfUserId, botPermissions, isOwnerUser,
        sendToQQ: (key, text, opts) => sendToQQ(key, text, opts), convKey, appendActivity, log,
    });
    const handleAdminModelCommand = createAdminModelCommandHandler({
        ROOT, getCfg: () => cfg, getState: () => ctx.files.state, getApi: () => api, getIsAgyBackend: () => isAgyBackend, readConfigObject, atomicWriteJson,
        agyEffortOptions, normalizeReasoningEffort,
        bumpModelSelectionEpoch: () => {
            ctx.files.modelSelectionEpoch += 1;
        },
        log,
    });
    return { remoteTaskRunner, handleAdminModelCommand, joinRequestManager: ctx.stores.joinRequestManager };
}
export function wireSocial(ctx) {
    const { STATE_DIR, canonicalV2Key, log, ROLES_DIR, ROLE_STATE_FILE, rememberAgentToken, readRoleState, resolveSessionRole, ROOT } = ctx.files;
    const { cfg, getSocialV2State, ROLE_INJECT_FILE, socialV2, seenForwardIds, forwardMediaRefs, onebotHealth, wechatHealth } = ctx.stores;
    const { api } = ctx.backend;
    const { companionState, agyDailySchedule } = ctx.companion;
    const { sqliteMemory } = ctx.memory;
    const { getOwnerInteropContext, ownerContext, isOwnerQqSessionKey, isOwnerChatSessionKey, resolveOwnerWechatUid } = ctx.identity;
    const slangInputs = {
        storage: slangStorage(ctx),
        learning: slangLearning(ctx),
        conversation: slangConversation(ctx),
    };
    const { saveSlangStore, queueSlangTask, ensureSlangLearnerSession, invalidateSlangLearnerSession, waitLearnerTurn, runSlangExtraction, maybeQueueSlangExtraction, feedSlangWindow, allowSlangSubmit, publicSlangEntry, confirmedSlangListV2, withSlangContext, recordSlangUsedOnSendV2, observeIncomingSlangReactionV2, } = assembleSlangRuntime(slangInputs);
    sqliteMemory.setQuerySlangFn?.((sc, query = '') => confirmedSlangListV2(sc, { query, limit: 1000 }));
    // ── 社交引擎（V1 & V2 状态机、主人主动关怀、持久化、唤醒提示词与调度器） ─
    const { WAKE_TRIGGER_KEYS, rememberSeenForwardIds, forwardMediaKey, rememberForwardMedia, normalizeSpeakerIdsV2, pickWakeTriggersV2, resolveSessionWakeOverrideV2, resolveSessionWakeCustomV2, defaultWakeConfigV2, refreshDefaultWakeConfigV2, applySessionWakeOverrideNowV2, hasExplicitEndV2, isSleepingConfigV2, computeWakeSafetyV2, findSocialV2StateReadOnly: findV2StateReadOnly, getSocialV2State: getLiveState, extractContextQueryV2, formatMemoryV2, roleHintForMode, resolveRoleAnchorText, currentRoleHint, convertExampleSpacesToComma, findCjkSpaceWarning, findSplitBoundaryWarning, roleCardSignature, roleInjectStore, saveRoleInjectStore, } = createWakeAndRoleHelpers({
        ROLES_DIR, ROLE_STATE_FILE, ROLE_INJECT_FILE, SESSION_WAKE_PRESETS, getCfg: () => cfg, getSocialV2: () => socialV2, seenForwardIds,
        forwardMediaRefs, getRoleInjectMaxChars: () => ctx.files.roleInjectMaxChars, sanitizeForwardId, canonicalV2Key, parsePlatformKey,
        resolveSessionPlatform: (k) => ctx.contacts.resolveSessionPlatform(k), normalizeOwnerProactiveState, rememberAgentToken,
        saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a), cancelReplyCheckV2: (k) => ctx.wake.cancelReplyCheckV2(k),
        cancelProactiveCheckV2: (k) => ctx.wake.cancelProactiveCheckV2(k), scheduleProactiveCheckV2: (k) => ctx.wake.scheduleProactiveCheckV2(k),
        setupSleepTimerV2: (k) => ctx.wake.setupSleepTimerV2(k), selectHybridMemories, sanitizeUntrustedText, readRoleState, resolveSessionRole,
        sanitizeRoleName, selectRoleText, truncateText, atomicWriteJson,
    });
    ctx.stores.findSocialV2StateReadOnly = findV2StateReadOnly;
    const { fetchModelCatalog, resolveBotForMedia, refreshAllDefaultWakeConfigsV2, preSleepWaitBlockedV2, ensureWakeableV2, } = createModelCatalogAndWakeGuards({
        getApi: () => api, getCfg: () => cfg, getSocialV2: () => socialV2, getBot: () => ctx.stores.bot, getWechatBot: () => ctx.stores.wechatBot,
        resolveSessionPlatform: (k) => ctx.contacts.resolveSessionPlatform(k), isPrivateSessionKey, hasExplicitEndV2, normalizeSpeakerIdsV2,
        defaultWakeConfigV2, refreshDefaultWakeConfigV2, saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
        setupSleepTimerV2: (k) => ctx.wake.setupSleepTimerV2(k), log,
    });
    cfg.desktopPet = normalizeDesktopPetConfig(cfg.desktopPet);
    const desktopPetRuntime = createDesktopPetRuntime({
        stateDir: STATE_DIR, getConfig: () => cfg.liteRuntime ? { ...cfg.desktopPet, enabled: false } : cfg.desktopPet,
        saveConfig: (nextPetCfg) => {
            cfg.desktopPet = nextPetCfg;
            try {
                const diskCfg = readConfigObject(path.join(ROOT, 'config.json'));
                diskCfg.desktopPet = nextPetCfg;
                atomicWriteJson(path.join(ROOT, 'config.json'), diskCfg);
            }
            catch (cause) {
                fallbackChannel.publish('bridge:write:saveConfig.atomicWriteJson', cause);
            }
        },
        getOwnerIdentity: () => getOwnerInteropContext(), getCompanionContext: () => companionState?.getSnapshot?.() ?? null,
        getRoleName: () => resolveSessionRole(DESKTOP_PET_SESSION_KEY) || '哈基米',
        isChannelPersonaAligned: (sourceKey) => {
            const petSig = resolveOwnerChannelPersonaSignature(DESKTOP_PET_SESSION_KEY, {
                resolveSessionRole,
                readRoleState,
                ownerContext,
            });
            const srcSig = resolveOwnerChannelPersonaSignature(sourceKey, {
                resolveSessionRole,
                readRoleState,
                ownerContext,
            });
            return !petSig || !srcSig || petSig === srcSig;
        },
        fetchImpl: proxyAwareFetch, log,
    });
    ctx.files.lateGetOwnerRoleFallbackContext = () => {
        const ownerInfo = getOwnerInteropContext?.() || {};
        return {
            syncMemoryWithChat: cfg.desktopPet?.syncMemoryWithChat !== false,
            followOwnerPrivateRole: cfg.desktopPet?.followOwnerPrivateRole !== false,
            ownerQq: String(ownerInfo.ownerQq || cfg.ownerQQ || '').trim(),
            ownerWechatId: String(ownerInfo.ownerWechatId || cfg.wechat?.ownerWechatId || '').trim(),
            isMaskTarget: (k) => Boolean(ownerContext?.isTargetKey?.(k)),
        };
    };
    globalThis.__qqCatStopDesktopPet = () => {
        desktopPetRuntime.close();
        globalThis.__qqCatStopFloatingPetSidecar?.();
    };
    const ownerProactiveScheduler = createOwnerProactiveScheduler({
        manualGroupAccess: true,
        rootDir: ROOT, cfg, socialV2, convKey, boundedTimerDelay, readConfigObject, atomicWriteJson, getCurrentMode: () => ctx.stores.currentMode,
        getDshReady: () => ctx.stores.dshReady, isOnebotOnline: () => Boolean(onebotHealth.connected || ctx.stores.bot?.isConnected),
        isWechatOnline: () => Boolean(wechatHealth.connected || ctx.stores.wechatBot?.isConnected || ctx.stores.whaleWechatAdapter?.isOnline?.()),
        isOwnerQqSessionKey, isOwnerChatSessionKey, resolveOwnerWechatUid, proactiveTargetEnabled: (k) => ctx.wake.proactiveTargetEnabled(k),
        getSocialV2State, saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
        ensureWakeableV2: (st, ...args) => ensureWakeableV2(live(st), ...args),
        isConversationBusyV2: (k, st) => ctx.wake.isConversationBusyV2(k, live(st)), sendWakePromptV2: (k, r) => ctx.wake.sendWakePromptV2(k, r), sqliteMemory,
        companionState, getCompanionSnapshot: (ts, circCtx) => companionState?.getSnapshot?.(ts, circCtx) ?? null,
        getDailyScheduleSlot: (ts) => agyDailySchedule?.getCurrentSlot?.(ts)?.current ?? null,
        isDesktopPetFocusMode: () => Boolean(desktopPetRuntime?.isFocusModeActive?.()), log,
    });
    const { ensureOwnerProactiveState, clearOwnerAlarmTimers, createOwnerEventAlarmV2, cancelOwnerEventAlarmV2, enterOwnerSleepModeV2, cancelOwnerSleepModeV2, wakeResetOwnerProactiveV2, adjustOwnerSlotByBotV2, clearOwnerProactiveLogsV2, onOwnerRawSleepTagV2, onOwnerPrivateIncomingV2, onOwnerPrivateSentV2, onOwnerProactiveTurnEndedV2, triggerOwnerStartupProactiveCheckV2, runOwnerProactiveCheckNowV2, scheduleOwnerProactiveV2, getOwnerProactiveStatusV2, } = ownerProactiveScheduler;
    return {
        getLiveState, resolveBotForMedia, roleHintForMode, waitLearnerTurn, ensureWakeableV2,
        triggerOwnerStartupProactiveCheckV2, maybeQueueSlangExtraction, extractContextQueryV2, currentRoleHint,
        withSlangContext, roleCardSignature, roleInjectStore, saveRoleInjectStore, resolveRoleAnchorText,
        convertExampleSpacesToComma, isSleepingConfigV2, preSleepWaitBlockedV2, onOwnerPrivateSentV2,
        onOwnerRawSleepTagV2, ensureSlangLearnerSession, saveSlangStore, invalidateSlangLearnerSession, queueSlangTask,
        defaultWakeConfigV2, pickWakeTriggersV2, normalizeSpeakerIdsV2, refreshDefaultWakeConfigV2,
        rememberSeenForwardIds, recordSlangUsedOnSendV2, onOwnerPrivateIncomingV2, desktopPetRuntime,
        resolveSessionWakeOverrideV2, observeIncomingSlangReactionV2, ownerProactiveScheduler, confirmedSlangListV2,
        formatMemoryV2, ensureOwnerProactiveState, scheduleOwnerProactiveV2, clearOwnerAlarmTimers, WAKE_TRIGGER_KEYS,
        allowSlangSubmit, computeWakeSafetyV2, fetchModelCatalog, findCjkSpaceWarning, findSplitBoundaryWarning,
        resolveSessionWakeCustomV2, applySessionWakeOverrideNowV2, forwardMediaKey, publicSlangEntry,
        refreshAllDefaultWakeConfigsV2, rememberForwardMedia, runSlangExtraction, getOwnerProactiveStatusV2,
        runOwnerProactiveCheckNowV2, enterOwnerSleepModeV2, cancelOwnerSleepModeV2, wakeResetOwnerProactiveV2,
        createOwnerEventAlarmV2, cancelOwnerEventAlarmV2, adjustOwnerSlotByBotV2, clearOwnerProactiveLogsV2,
        feedSlangWindow, onOwnerProactiveTurnEndedV2,
    };
}
export function wireNotices(ctx) {
    const { cfg, socialV2, seenForwardIds, sessionTransportMap, qqEntityIds, wechatEntityIds, social, messageMediaStore, promptQueues, randInt, getBotForKey, memContactsCache } = ctx.stores;
    const { SOCIAL_V2_FILE, INITIAL_PROMPTS_FILE, canonicalV2Key, rememberAgentToken, log, extractMediaFromSegments } = ctx.files;
    const { runtimeDb, slowWorkerPool } = ctx.companion;
    const { defaultWakeConfigV2, pickWakeTriggersV2, normalizeSpeakerIdsV2, refreshDefaultWakeConfigV2, ensureWakeableV2, currentRoleHint, rememberSeenForwardIds } = ctx.social;
    const { getSelfNickCandidates, deliverPrompt } = ctx.outbound;
    const { mediaHintFor } = ctx.backend;
    const { ownerContext, getResolvedIdentityLinks } = ctx.identity;
    const socialV2Persistence = createSocialV2Persistence({
        cfg, socialV2, socialV2File: SOCIAL_V2_FILE, initialPromptsFile: INITIAL_PROMPTS_FILE, runtimeDb, slowWorkerPool, seenForwardIds,
        sessionTransportMap, qqEntityIds, wechatEntityIds, seedContactsCacheFromDisk: () => ctx.contacts.seedContactsCacheFromDisk(), readJsonSafe,
        atomicWriteJson, canonicalV2Key, defaultWakeConfigV2, pickWakeTriggersV2, normalizeSpeakerIdsV2, refreshDefaultWakeConfigV2,
        rememberAgentToken, ensureWakeableV2, scheduleProactiveCheckV2: (k) => ctx.wake.scheduleProactiveCheckV2(k), log,
    });
    const { initialPrompts, getInitialPromptsWritable, setInitialPromptsWritable, initialPromptMaxChars, loadInitialPrompts, setInitialPrompt, formatInitialPromptV2, saveSocialV2State, } = socialV2Persistence;
    const socialV1Engine = createSocialV1Engine({
        cfg, social, state: ctx.files.state, messageMediaStore, promptQueues, getCurrentMode: () => ctx.stores.currentMode, getSelfNickname: () => ctx.stores.selfNickname,
        getSelfNickCandidates, mediaHintFor, randInt, boundedTimerDelay, currentRoleHint, ensureSession: (k) => ctx.contacts.ensureSession(k), deliverPrompt,
        ownerContext, silentMarker: SILENT_MARKER, spaceSplitHint: SPACE_SPLIT_HINT, directionHintText: DIRECTION_HINT, log,
    });
    const { isSocialEnabled, socialState, isDirectAddress, isDirectedAtAi, appendRecentMessage, appendSummary, buildContextBlock, enterActive, cancelSocialTimers, cancelAllSocialTimers, cleanupSocialForModeChange, leaveActive, triggerActiveDurationExit, startSocialLoop, flushSummaries, } = socialV1Engine;
    syncV1SocialLoopForMode({
        currentMode: ctx.stores.currentMode, socialEnabled: cfg.social?.enabled !== false, social, startSocialLoop,
    });
    const { replyInfoCache, assertGroupMember, getCachedGroupMemberName, resolveGroupMemberName, rememberGroupMemberCard, listGroupMembersPublic, resolveGroupMemberNamePublic, resolveReplyInfo, resolveReplyTargetV2, isQuoteTargetSelf, } = createGroupMemberAndReplyResolver({
        archiveOptions: { cfg, stateDir: ctx.files.STATE_DIR, store: messageMediaStore, account: () => String(ctx.stores.selfUserId || '') },
        getBotForKey: (k) => getBotForKey(k), segmentsToText, extractMediaFromSegments, rememberSeenForwardIds, log,
    });
    ctx.memory.getCachedGroupMemberNameRef = getCachedGroupMemberName;
    const getGroupNameByKey = (sessionKey) => ctx.files.lookupGroupName(memContactsCache, sessionKey);
    ctx.backend.extGroupReaders = {
        name: resolveGroupMemberNamePublic, list: listGroupMembersPublic,
        identityLinks: async () => (getResolvedIdentityLinks({ includeUnresolved: false }) || [])
            .map((l) => ({ qq: String(l?.qq || ''), wechat: String(l?.wechat || '') }))
            .filter((l) => l.qq || l.wechat),
        publicContacts: async (plat) => [
            ...(Array.isArray(memContactsCache?.friends) ? memContactsCache.friends : []),
            ...(Array.isArray(ctx.files.state?.contacts?.friends) ? ctx.files.state.contacts.friends : []),
        ]
            .filter((f) => f && (!plat || (f.platform === 'wechat' ? 'wechat' : 'qq') === plat))
            .map((f) => ({
            userId: String(f.id ?? f.user_id ?? '').trim(),
            platform: f.platform === 'wechat' ? 'wechat' : 'qq',
            nickname: String(f.nickname || f.name || '')
                .replace(/^\[微信\]\s*/, '')
                .trim(),
        }))
            .filter((f) => f.userId),
    };
    const { appendSocialV2PokeImpl, recordSentMessagesV2, recordExtensionHistoryV2, hasAtAllWithoutExplicitSelf, isGroupMutedNow, markGroupMuted, handleGroupBanNotice, handleGroupIncreaseNotice, handleGroupDecreaseNotice, readThroughSeqV2, noteModelMessagesV2, requestedReadThroughSeqV2, acknowledgeMessagesV2, wakeReasonSeq, findV2MessageBySeq, buildTimeSenseLine, warmIncomingMediaForWake, preCacheWakeSnapshotImages, buildWakeSnapshotV2, replyTimingV2, selfIdentityTextV2, } = assembleSnapshotAndNoticesRuntime({
        noticeRuntime: noticeRuntime(ctx),
        noticeMemory: noticeMemory(ctx),
        noticeOwner: noticeOwner(ctx),
        noticeGroups: noticeGroups(ctx),
        noticeDelivery: noticeDelivery(ctx),
        noticeContext: noticeContext(ctx),
        bindings: { getCachedSelfGroupCard: (k) => getCachedGroupMemberName(k, ctx.stores.selfUserId), getGroupNameByKey, saveSocialV2State, cancelSocialTimers, resolveGroupMemberName },
    });
    return {
        saveSocialV2State, startSocialLoop, cancelSocialTimers, cleanupSocialForModeChange, markGroupMuted, isDirectedAtAi,
        buildWakeSnapshotV2, preCacheWakeSnapshotImages, wakeReasonSeq, buildContextBlock, noteModelMessagesV2,
        socialV1Engine, recordSentMessagesV2, requestedReadThroughSeqV2, acknowledgeMessagesV2, assertGroupMember,
        appendSocialV2PokeImpl, isGroupMutedNow, hasAtAllWithoutExplicitSelf, selfIdentityTextV2, replyTimingV2,
        formatInitialPromptV2, buildTimeSenseLine, findV2MessageBySeq, getInitialPromptsWritable,
        setInitialPromptsWritable, initialPrompts, cancelAllSocialTimers, enterActive, flushSummaries,
        initialPromptMaxChars, leaveActive, readThroughSeqV2, resolveReplyInfo, resolveReplyTargetV2, setInitialPrompt,
        socialV2Persistence, loadInitialPrompts, resolveGroupMemberName, rememberGroupMemberCard, isQuoteTargetSelf,
        recordExtensionHistoryV2, isSocialEnabled, appendRecentMessage, socialState, appendSummary,
        triggerActiveDurationExit, isDirectAddress, warmIncomingMediaForWake, replyInfoCache, handleGroupBanNotice,
        handleGroupIncreaseNotice, handleGroupDecreaseNotice,
    };
}
export function wireInbound(ctx) {
    const { remoteTaskRunner, handleAdminModelCommand, joinRequestManager } = createInboundCommands(ctx);
    // ── 入站消息处理、事件多路复用与 OneBot 双通道启动 ─────────────────────────
    const { handleIncoming, handlePokeNotice, recallIncoming, imageSearch } = assembleIncomingCommandAndChatHandler({
        inboundRuntime: inboundRuntime(ctx),
        inboundSessions: inboundSessions(ctx),
        inboundSocial: inboundSocial(ctx),
        inboundKnowledge: inboundKnowledge(ctx),
        inboundMessages: inboundMessages(ctx),
        inboundMedia: inboundMedia(ctx),
        inboundRoles: inboundRoles(ctx),
        inboundDelivery: inboundDelivery(ctx),
        inboundWake: inboundWake(ctx),
        bindings: { pending: ctx.stores.pending, remoteTaskRunner, joinRequestManager, handleAdminModelCommand },
    });
    return {
        handleIncoming, remoteTaskRunner, handlePokeNotice, recallIncoming, imageSearch,
    };
}
export async function wireTransport(ctx) {
    const { cfg, onebotHealth, socialV2, } = ctx.stores;
    const { log, allowed, hasKnownTokenFragment, appendActivity, } = ctx.files;
    const { handleIncoming, handlePokeNotice, recallIncoming, remoteTaskRunner, } = ctx.inbound;
    const { handleGroupBanNotice, handleGroupIncreaseNotice, handleGroupDecreaseNotice, recordExtensionHistoryV2, } = ctx.notices;
    const { handleRecallNotice, pumpMux, } = ctx.mux;
    const { noteUpstreamPacket, noteReceiveHealth, reportOnebotHealth, pollOnebotStatus, resolveWechatLauncherConfig, attachWechatBotDispatch, startOnebotWatch, scheduleBiliWatch, scheduleReminderWatch, } = ctx.contacts;
    const { runtimeMetrics, stability, } = ctx.memory;
    const { triggerOwnerStartupProactiveCheckV2, } = ctx.social;
    const { reminderStore, isOwnerQqSessionKey, } = ctx.identity;
    const startConsoleServer = ctx.console;
    const { isAgyBackend, extensionManager, } = ctx.backend;
    const { isSessionAllowedInCurrentMode, startDshWatch, } = ctx.delivery;
    const { sendToQQ, } = ctx.outbound;
    const { syncStickerLibrary, } = ctx.media;
    ctx.stores.onebotLauncher = createOneBotLauncher({ getConfig: () => cfg.onebotLauncher, log });
    globalThis.__qqCatStopOnebotLauncher = () => ctx.stores.onebotLauncher?.stop();
    ctx.stores.bot = new OneBotClient({ ...cfg.onebot, reconnect: true });
    function dispatchMessage(kind, id, event, config, meta) {
        if (id == null)
            return;
        return handleIncoming(kind, id, event, config, meta);
    }
    attachOneBotEventDispatch(ctx.stores.bot, {
        getCfg: () => cfg, handleIncoming: dispatchMessage, handlePokeNotice,
        handleGroupBanNotice: (event) => handleGroupBanNotice(event),
        handleGroupIncreaseNotice: (event) => handleGroupIncreaseNotice(event),
        handleGroupDecreaseNotice: (event) => handleGroupDecreaseNotice(event),
        handleRecallNotice: (event) => {
            recallIncoming(event);
            return handleRecallNotice(event);
        },
        handleRequestEvent: (ev) => ctx.stores.joinRequestManager?.handleOneBotRequestEvent(ev), noteUpstreamPacket, noteReceiveHealth, reportOnebotHealth,
        onebotHealth, runtimeMetrics, pollOnebotStatus, getSelfUserId: () => ctx.stores.selfUserId,
        setSelfUserId: (uid) => {
            ctx.stores.selfUserId = uid;
        },
        setSelfIdentity: (nick) => {
            ctx.stores.selfNickname = String(nick).toLowerCase();
            ctx.stores.selfDisplayName = String(nick).trim();
        },
        onOnebotConnected: () => {
            triggerOwnerStartupProactiveCheckV2('qq_connected');
            if (cfg.joinRequests?.enabled === true && cfg.joinRequests?.syncOnConnect !== false) {
                void ctx.stores.joinRequestManager?.syncFromOneBot().catch((cause) => fallbackChannel.publish('bridge:fallback:syncFromOneBot', cause));
            }
        },
        log,
    });
    ctx.stores.wechatLauncher = createOneBotLauncher({ getConfig: () => resolveWechatLauncherConfig(), log });
    globalThis.__qqCatStopWechatLauncher = () => ctx.stores.wechatLauncher?.stop();
    if (!cfg.liteRuntime) {
        ctx.stores.wechatBot = new OneBotClient({
            mode: 'ws-reverse', reversePath: cfg.wechat?.reversePath || '/onebot/v11/wechat', strictReversePath: true,
            accessToken: cfg.onebot?.accessToken || '', reconnect: true,
        });
        globalThis.__qqCatStopWechatBot = () => ctx.stores.wechatBot?.close?.();
        attachWechatBotDispatch(ctx.stores.wechatBot);
    }
    stability.start({ reminderStore, remoteTaskRunner });
    startConsoleServer();
    if (!cfg.liteRuntime)
        void ctx.stores.whaleWechatAdapter.syncDedicatedServer().catch((cause) => fallbackChannel.publish('bridge:fallback:syncDedicatedServer', cause));
    if (isAgyBackend && cfg.agy?.backendMode !== 'codex-cli' && cfg.remoteTask?.enabled === true && cfg.remoteTask?.bootPrewarm !== false) {
        setTimeout(() => {
            remoteTaskRunner.prewarmStandby().catch((cause) => fallbackChannel.publish('bridge:fallback:prewarmStandby', cause));
        }, 1500).unref?.();
    }
    const extensionScheduler = startBridgeExtensionScheduler({
        extensionManager, getCfg: () => cfg, getSocialV2: () => socialV2, isOwnerQqSessionKey, allowed, isSessionAllowedInCurrentMode,
        hasKnownTokenFragment, sendToQQ: (key, text, opts) => sendToQQ(key, text, opts),
        recordExtensionHistoryV2, appendActivity, log,
    });
    globalThis.__qqCatStopExtensionScheduler = () => extensionScheduler.stop();
    startDshWatch();
    startOnebotWatch();
    scheduleBiliWatch();
    scheduleReminderWatch();
    startBridgeTransportLaunchers({ cfg, bot: ctx.stores.bot, onebotLauncher: ctx.stores.onebotLauncher, wechatLauncher: ctx.stores.wechatLauncher, whaleWechatAdapter: ctx.stores.whaleWechatAdapter, log });
    if (cfg.socialV2?.sticker?.enabled !== false) {
        syncStickerLibrary(true).catch((cause) => fallbackChannel.publish('bridge:fallback:syncStickerLibrary', cause));
    }
    await pumpMux();
}
