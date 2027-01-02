import { runtimeResources } from './v5-resource-scope.js';
import { CODE_ROOT, } from '../runtime-paths.js';
import { proxyAwareFetch, } from '../system-proxy.js';
import { mdToPlain, truncateText, } from '../md-to-plain.js';
import { parsePlatformKey, } from '../platform-key.js';
import { createRuntimeDb, } from '../runtime-db.js';
import { createSlowWorkerPool, } from '../slow-worker-pool.js';
import { compressImageForSticker, } from '../media-normalize.js';
import { computeImageDHash, computeImageDHashAsync, importStickerBatch, importStickerBatchAsync, } from '../sticker-ops.js';
import { SENSITIVE_RE, } from '../sensitive.js';
import { sanitizeUntrustedText, } from '../qq-model-view.js';
import { safeFetchBuffer, } from '../safe-fetch.js';
import { createStickerVectorIndex, } from '../sticker-vector-index.js';
import { saveStickerStore, normalizeStickerEntry, findSticker, stickerForScope, applyStickerNote, normalizeNoteScope, noteScopeVisible, getStickerPrivacyScope, } from '../sticker-lib.js';
import { normalizeModeInput, settingFromDshNamespace, readJsonSafe, atomicWriteJson, isSilentMarker, isSendToolName, escapeCqText, normalizeOwnerQQ, sleep, convKey, withTimeout, } from './bootstrap-fs-and-lock.js';
import { SEND_TIMEOUT_MS, DSH_CONTROL_TIMEOUT_MS, } from './config-and-token-guard.js';
import { createStickerLibraryRuntime, } from './sticker-library-runtime.js';
import { createVoiceAndMusicRuntime, } from './voice-and-music-runtime.js';
import { createMediaAndVoiceActions, assembleMediaAndVoiceActions, } from './v2-media-and-voice-actions.js';
import { createStickerCollectAndNotesRuntime, assembleStickerCollectAndNotesRuntime, } from './sticker-collect-and-notes.js';
import { createDeliveryCursorManager, } from './delivery-cursors.js';
import { createCompanionAndSlowRuntime, assembleCompanionAndSlowRuntime, } from './companion-and-slow-runtime.js';
import { createTokenAndModeLifecycle, assembleTokenAndModeLifecycle, } from './token-and-mode-lifecycle.js';
import { createSendChainAndPromptQueue, assembleSendChainAndPromptQueue, } from './qq-send-chain-and-prompt-queue.js';
import { createBurstAndV2Sender, } from './burst-and-v2-sender.js';
import { syncV1SocialLoopForMode, } from './domain-context-facade.js';
import { createBiliRoamCoverRuntime, createSemanticAndRolloverRuntime, } from './aux-runtime-wiring.js';
import { live, fallbackChannel } from './v5-bridge-bootstrap.js';
export function wireCompanion(ctx) {
    const { STATE_DIR, log, ROOT, resolveSessionRole, readRoleState, readRoleContent, canonicalV2Key, hasKnownTokenFragment, rememberProtectedCredential, appendActivity, } = ctx.files;
    const { cfg, socialV2, genericWakeCounter, genericChannelLocks, pendingNcmEventByKey, learnerSessions, learnerCollectors, refImageStore, getSocialV2State, } = ctx.stores;
    const { api, isAgyBackend, extensionManager, fetchMediaData, } = ctx.backend;
    const { sharedMemory, } = ctx.identity;
    const { sqliteMemory, } = ctx.memory;
    const runtimeDb = createRuntimeDb({ stateDir: STATE_DIR, log });
    runtimeResources().register('storage', runtimeDb, () => runtimeDb.close());
    const slowWorkerPool = createSlowWorkerPool({
        enabled: cfg.socialV2?.fastPath?.workerOffload !== false,
        log,
    });
    runtimeResources().register('workers', slowWorkerPool, () => slowWorkerPool.close());
    const { semanticAux, elasticRollover, hasActiveSemanticAuxTurns } = createSemanticAndRolloverRuntime({
        ROOT, STATE_DIR, getCfg: () => cfg, getApi: () => api, getState: () => ctx.files.state, getIsAgyBackend: () => isAgyBackend, runtimeDb,
        slowWorkerPool, proxyAwareFetch,
        compressPrivateSessionSummaryV2: (k, st, guard) => ctx.wake.compressPrivateSessionSummaryV2(k, live(st), guard),
        resolveSessionRole, getSelfDisplayName: () => ctx.stores.selfDisplayName, sanitizeUntrustedText, truncateText, log,
    });
    const companionHost = {
        extensionManager, ROOT, CODE_ROOT, STATE_DIR, getCfg: () => cfg, getApi: () => api, getBot: () => ctx.stores.bot,
        getIsAgyBackend: () => isAgyBackend, getDshReady: () => ctx.stores.dshReady, getCurrentMode: () => ctx.stores.currentMode, getSocialV2: () => socialV2,
        getSelfDisplayName: () => ctx.stores.selfDisplayName, getSelfUserId: () => ctx.stores.selfUserId, getSemanticAux: () => semanticAux,
        getFetchMediaData: () => (items, opts) => fetchMediaData(items, opts),
        proxyAwareFetch,
    };
    const learningSessions = {
        genericWakeCounter, genericChannelLocks, pendingNcmEventByKey, learnerSessions, learnerCollectors,
        waitLearnerTurn: (...a) => ctx.social.waitLearnerTurn(...a), ensureChatModel: (...a) => ctx.contacts.ensureChatModel(...a),
        currentRoleHintV2: (...a) => ctx.outbound.currentRoleHintV2(...a), resolveSessionRole: (...a) => resolveSessionRole(...a) ?? '',
    };
    const companionStorage = {
        sharedMemory,
        refImageStore, runtimeDb, slowWorkerPool, sqliteMemory, readRoleState, readRoleContent, readJsonSafe, atomicWriteJson,
    };
    const wakeSessions = {
        convKey,
        canonicalV2Key, isSessionAllowedInCurrentMode: (k) => ctx.delivery.isSessionAllowedInCurrentMode(k),
        ensureWakeableV2: (st, ...a) => ctx.social.ensureWakeableV2(live(st), ...a), getSocialV2State: (k) => getSocialV2State(k),
        saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a), sendWakePromptV2: (...a) => ctx.wake.sendWakePromptV2(...a), isSilentMarker,
    };
    const companionSafety = {
        hasKnownTokenFragment, rememberProtectedCredential, resolveSelfAvatarPath: (...a) => ctx.media.resolveSelfAvatarPath(...a),
        redactKnownTokensOnly: (t) => ctx.outbound.redactKnownTokensOnly(t), isOwnerUpdateNotifyDisabled: () => cfg.updater?.notifyOwnerQQ !== true,
        appendActivity, log,
    };
    const { genericAdapter, ncmTogether, companionState, agyDailySchedule, groupStyleManager, currentEmbeddingModelLabel, embedSingleFactQuietly, runSleepWithSemantic, drainSlowRuntimeQueue, autoHealWatchdog, douyinCdp, douyinWatch, qzoneClient, runAutonomousQzonePost, resolveDynamicQzoneImages, syncQzoneAutoScheduler, stopQzoneAutoScheduler, } = assembleCompanionAndSlowRuntime({
        companionHost,
        learningSessions,
        companionStorage,
        wakeSessions,
        companionSafety,
    });
    if (!cfg.liteRuntime)
        agyDailySchedule.startAutoScheduler();
    globalThis.__qqCatStopAgySchedule = () => {
        stopQzoneAutoScheduler?.();
        return agyDailySchedule.stopAutoScheduler();
    };
    globalThis.__qqCatStopDouyin = () => {
        douyinWatch.stopChatPoller?.();
        return douyinWatch.stopAutonomousWatch('桥接退出', { pauseBrowser: true });
    };
    return {
        companionState, runtimeDb, semanticAux, elasticRollover, agyDailySchedule, slowWorkerPool, groupStyleManager,
        ncmTogether, hasActiveSemanticAuxTurns, genericAdapter, douyinCdp, douyinWatch, qzoneClient,
        runAutonomousQzonePost, resolveDynamicQzoneImages, syncQzoneAutoScheduler, autoHealWatchdog,
        drainSlowRuntimeQueue, runSleepWithSemantic, embedSingleFactQuietly, currentEmbeddingModelLabel,
    };
}
export function wireDelivery(ctx) {
    const { STATE_DIR, hasKnownTokenFragment, appendActivity, log, TOKEN_USAGE_FILE, allowed, rememberAgentToken, saveState, } = ctx.files;
    const { reverse, TURN_BUSY_LEASE_MS, RESTORED_TURN_GRACE_MS, cfg, learnerSessions, collectors, v2TurnStartAt, turnLeaseNoted, toolCallNames, pendingWakeKeys, pendingWakeLeaseTimers, modelAppliedSessions, sendToolSucceededSessions, pendingSendToolCalls, activeWaits, slangSubmitTimes, feedbackTimes, turnNoticeTimes, wakeConfigMissCount, wakeConfigUpdatedKeys, markReadCalledKeys, slangWindows, qqEntityIds, wechatEntityIds, social, socialV2, genericWakeCounter, genericChannelLocks, } = ctx.stores;
    const { api, isAgyBackend, } = ctx.backend;
    const { runtimeDb, } = ctx.companion;
    const { isOwnerQqSessionKey, isOwnerChatSessionKey, resolveOwnerWechatUid, ownerContext, } = ctx.identity;
    // ── 投递游标、模式生命周期与发送链/投递队列 ──────────────────────────────
    const { markTurnStarted, markTurnDelivered, forgetDeliveryCursor, handleSessionSnapshot, replayDeferredDeliveries, } = createDeliveryCursorManager({
        stateDir: STATE_DIR, reverse, readJsonSafe, atomicWriteJson, isSendToolName, getCurrentMode: () => ctx.stores.currentMode,
        getModeKnown: () => ctx.stores.modeKnown, isCurrentSession: (k, sid) => isCurrentSession(k, sid), mdToPlain, isSilentMarker,
        shouldBlockSilentReply: (k) => ctx.outbound.shouldBlockSilentReply(k), shouldAuditKey: (k) => ctx.outbound.shouldAuditKey(k), sensitiveRe: SENSITIVE_RE,
        hasKnownTokenFragment, sendToQQ: (key, text, opts) => ctx.outbound.sendToQQ(key, text, opts),
        lastSendSucceeded: (k) => ctx.outbound.lastSendSucceeded(k), appendActivity,
        recordSessionSnapshot: (sid, snap) => recordSessionSnapshot(sid, snap),
        log,
    });
    const lifecycleHost = {
        STATE_DIR, TOKEN_USAGE_FILE, TURN_BUSY_LEASE_MS, RESTORED_TURN_GRACE_MS, DSH_CONTROL_TIMEOUT_MS, getCfg: () => cfg, getState: () => ctx.files.state,
        getApi: () => api, getIsAgyBackend: () => isAgyBackend, reverse, learnerSessions, getSlangLearnerSessionId: () => ctx.stores.slangLearnerSessionId,
        runtimeDb,
    };
    const turnActivity = {
        collectors, v2TurnStartAt, turnLeaseNoted, toolCallNames, pendingWakeKeys, pendingWakeLeaseTimers,
        getModelAppliedSessions: () => modelAppliedSessions, sendToolSucceededSessions, pendingSendToolCalls,
        getLastSendFailed: () => ctx.outbound.lastSendFailed, activeWaits,
    };
    const interactionState = {
        slangSubmitTimes, feedbackTimes, turnNoticeTimes, wakeConfigMissCount,
        wakeConfigUpdatedKeys, markReadCalledKeys, getPending: () => ctx.stores.pending, slangWindows, getQqEntityIds: () => qqEntityIds,
        getWechatEntityIds: () => wechatEntityIds, getSocial: () => social, getSocialV2: () => socialV2,
    };
    const modeSettings = {
        getDshReady: () => ctx.stores.dshReady,
        setDshReady: (v) => {
            ctx.stores.dshReady = v;
        },
        getCurrentMode: () => ctx.stores.currentMode,
        setCurrentMode: (v) => {
            ctx.stores.currentMode = v;
            if (typeof ctx.notices.startSocialLoop === 'function') {
                syncV1SocialLoopForMode({
                    currentMode: v, socialEnabled: cfg.social?.enabled !== false, social, startSocialLoop: ctx.notices.startSocialLoop,
                });
            }
        },
        setModeKnown: (v) => {
            ctx.stores.modeKnown = v;
        },
        getClosedAgentPreset: () => ctx.stores.closedAgentPreset,
        setClosedAgentPreset: (v) => {
            ctx.stores.closedAgentPreset = v;
        },
        getDshPresetIds: () => ctx.stores.dshPresetIds,
        setDshPresetIds: (v) => {
            ctx.stores.dshPresetIds = v;
        },
        getDshDefaultPreset: () => ctx.stores.dshDefaultPreset,
        setDshDefaultPreset: (v) => {
            ctx.stores.dshDefaultPreset = v;
        },
        settingFromDshNamespace, normalizeModeInput,
    };
    const ownerPolicy = {
        normalizeOwnerQQ, isOwnerQqSessionKey, isOwnerChatSessionKey, resolveOwnerWechatUid,
        allowed: (k, id, access, plat) => allowed(k, id, access, plat),
    };
    const sessionStorage = {
        readJsonSafe, withTimeout, forgetDeliveryCursor,
        cancelPendingEntry: (...a) => ctx.mux.cancelPendingEntry(...a), clearSocialV2Timers: (k) => ctx.wake.clearSocialV2Timers(k),
        cancelSocialTimers: (k) => ctx.notices.cancelSocialTimers(k), rememberAgentToken, saveState, saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
    };
    const dispatchLifecycle = {
        sendToQQ: (key, text, opts) => ctx.outbound.sendToQQ(key, text, opts), deliverPrompt: (...a) => ctx.outbound.deliverPrompt(...a),
        setupSleepTimerV2: (k) => ctx.wake.setupSleepTimerV2(k), syncProactiveTimersV2: () => ctx.wake.syncProactiveTimersV2(),
        triggerOwnerStartupProactiveCheckV2: (r) => ctx.social.triggerOwnerStartupProactiveCheckV2(r),
        maybeQueueSlangExtraction: (k) => ctx.social.maybeQueueSlangExtraction(k), cleanupSocialForModeChange: () => ctx.notices.cleanupSocialForModeChange(),
        clearAllSocialV2Timers: () => ctx.wake.clearAllSocialV2Timers(), drainAllPromptQueues: (m) => ctx.outbound.drainAllPromptQueues(m), replayDeferredDeliveries,
        onForgetConversation: (key) => {
            genericWakeCounter.delete(key);
            genericChannelLocks.delete(key);
            ownerContext.resetSession(key);
        },
        stopSessionWorkFn: async (sessionId) => {
            await api.stopSessionWork?.(sessionId);
        },
        log,
    };
    const { priceTable, tokenLedger, sessionModels, recordSessionUsage, recordSessionSnapshot, armPendingWakeLease, disarmPendingWakeLease, clearAllPendingWakeLeases, queued, queuedHintAt, QUEUE_MAX, getLastMode, setLastMode, sendQueueHintOnce, enqueueForRetry, refreshMode, refreshPresetList, modeAllowed, resolvePresetName, modePreset, isSessionAllowedInCurrentMode, sessionPolicy, isCurrentSession, stopRetiredSessionWork, retireSession, reconcileSessionPolicies, isAgyEngineReady, checkDsh, startDshWatch, } = assembleTokenAndModeLifecycle({
        lifecycleHost,
        turnActivity,
        interactionState,
        modeSettings,
        ownerPolicy,
        sessionStorage,
        dispatchLifecycle,
    });
    ctx.backend.pluginControls.bindPluginAccounting(() => cfg.semanticAux, recordSessionUsage);
    return {
        isSessionAllowedInCurrentMode, QUEUE_MAX, queued, sessionPolicy, disarmPendingWakeLease, enqueueForRetry,
        isCurrentSession, retireSession, resolvePresetName, stopRetiredSessionWork, modeAllowed, armPendingWakeLease,
        clearAllPendingWakeLeases, modePreset, getLastMode, setLastMode, queuedHintAt, sessionModels, tokenLedger,
        priceTable, isAgyEngineReady, checkDsh, forgetDeliveryCursor, reconcileSessionPolicies, sendQueueHintOnce,
        markTurnStarted, markTurnDelivered, refreshMode, refreshPresetList, handleSessionSnapshot, recordSessionUsage,
        startDshWatch,
    };
}
export function wireOutbound(ctx) {
    const { QUEUE_MAX, queued, sessionPolicy, isSessionAllowedInCurrentMode, disarmPendingWakeLease, enqueueForRetry, isCurrentSession, retireSession, } = ctx.delivery;
    const { KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS, hasKnownTokenFragment, redactSensitiveText, canonicalV2Key, allowed, readRoleState, resolveSessionRole, appendActivity, log, } = ctx.files;
    const { cfg, social, socialV2, wechatHealth, pendingWakeKeys, pendingCarryoverReasons, turnNoticeTimes, promptQueues, getBotForKey, getSocialV2State, biliRuntime, } = ctx.stores;
    const { api, isAgyBackend, resolveMediaList, } = ctx.backend;
    const { botPermissions, sqliteMemory, promptAudit, } = ctx.memory;
    const { semanticAux, elasticRollover, } = ctx.companion;
    const { sharedMemory, isOwnerQqSessionKey, isOwnerChatSessionKey, isOwnerPrivateSessionKey, getOwnerInteropContext, ownerContext, } = ctx.identity;
    const outboundHost = {
        SEND_TIMEOUT_MS, QUEUE_MAX, KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS, cfg, api, isAgyBackend, social, socialV2, botPermissions,
        sqliteMemory, semanticAux, sharedMemory, promptAudit, elasticRollover,
    };
    const promptBacklog = {
        wechatHealth, pendingWakeKeys, pendingCarryoverReasons, queued,
        turnNoticeTimes, promptQueues,
    };
    const botIdentity = {
        getBot: () => ctx.stores.bot, getBotForKey: (k) => getBotForKey(k), isWechatKey: (k) => ctx.contacts.isWechatKey(k),
        getState: () => ctx.files.state, getDshReady: () => ctx.stores.dshReady, getCurrentMode: () => ctx.stores.currentMode, getSelfUserId: () => ctx.stores.selfUserId,
        getSelfDisplayName: () => ctx.stores.selfDisplayName, getSelfNickname: () => ctx.stores.selfNickname,
        getCachedSelfGroupCard: (k) => typeof ctx.memory.getCachedGroupMemberNameRef === 'function' ? ctx.memory.getCachedGroupMemberNameRef(k, ctx.stores.selfUserId) : '',
    };
    const outboundPolicy = {
        hasKnownTokenFragment, redactSensitiveText, canonicalV2Key, allowed, isOwnerQqSessionKey, isOwnerChatSessionKey, isOwnerPrivateSessionKey,
        getOwnerInteropContext,
    };
    const conversationFlow = {
        groupStateDir: ctx.files.STATE_DIR,
        rememberSelfSentMessageId: (k, id) => ctx.media.rememberSelfSentMessageId(k, id),
        markGroupMuted: (...a) => ctx.notices.markGroupMuted(...a), sessionPolicy, isSessionAllowedInCurrentMode, readRoleState, resolveSessionRole,
        isDirectedAtAi: (...a) => ctx.notices.isDirectedAtAi(...a), saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
        proactiveTargetEnabled: (k) => ctx.wake.proactiveTargetEnabled(k), disarmPendingWakeLease, ensureSession: (k) => ctx.contacts.ensureSession(k), enqueueForRetry,
    };
    const wakeContext = {
        getSocialV2State: (k) => getSocialV2State(k), extractContextQueryV2: (st, ...a) => ctx.social.extractContextQueryV2(live(st), ...a),
        prepareWakePromptV2: (...a) => ctx.wake.prepareWakePromptV2(...a),
        buildWakePromptV2: (...a) => ctx.wake.buildWakePromptV2(...a), buildWakeSnapshotV2: (...a) => ctx.notices.buildWakeSnapshotV2(...a),
        preCacheWakeSnapshotImages: (...a) => ctx.notices.preCacheWakeSnapshotImages(...a), wakeReasonSeq: (...a) => ctx.notices.wakeReasonSeq(...a) ?? 0,
        currentRoleHint: (...a) => ctx.social.currentRoleHint(...a), buildContextBlock: (...a) => ctx.notices.buildContextBlock(...a),
        withSlangContext: (...a) => ctx.social.withSlangContext(...a), resolveMediaList,
    };
    const roleInjection = {
        isCurrentSession,
        noteModelMessagesV2: (...a) => ctx.notices.noteModelMessagesV2(...a), auditAndSend: (...a) => ctx.contacts.auditAndSend(...a),
        roleCardSignature: (...a) => ctx.social.roleCardSignature(...a), roleInjectStore: () => ctx.social.roleInjectStore() || {},
        saveRoleInjectStore: () => ctx.social.saveRoleInjectStore(), roleHintForMode: (...a) => ctx.social.roleHintForMode(...a),
        resolveRoleAnchorText: (...a) => ctx.social.resolveRoleAnchorText(...a), convertExampleSpacesToComma: (...a) => ctx.social.convertExampleSpacesToComma(...a),
    };
    const outboundHooks = {
        beforeAiTextSend: (k) => queuePendingRoamCoverIfAny(k),
        scheduleSocialReplyImpl: (...a) => ctx.notices.socialV1Engine.scheduleSocialReply(...a),
        retireSession: (k) => retireSession(k), ownerContext, appendActivity, log,
    };
    const { activeSendChainStore, lastSendFailed, sendChains, sendChainKey, sendChainFor, rememberSendChain, resetSendChain, redactKnownTokensOnly, trySendGroupForward, sendToQQ, lastSendSucceeded, shouldAuditKey, captureSendGuard, shouldBlockSilentReply, reportTurnFailure, resolveSessionPromptHintsV2, formatParticipationV2, suggestQuietMsV2, appendMemoryV2, getSelfNickCandidates, prewarmWakeTransport, prewarmWakeInputs, deliverPrompt, scheduleSocialReply, drainPromptQueue, drainAllPromptQueues, roleForWake, currentRoleHintV2, } = assembleSendChainAndPromptQueue({
        outboundHost,
        promptBacklog,
        botIdentity,
        outboundPolicy,
        conversationFlow,
        wakeContext,
        roleInjection,
        outboundHooks,
    });
    const { clearPendingRoamCoverByKey, queuePendingRoamCoverIfAny } = createBiliRoamCoverRuntime({
        biliRuntime, canonicalV2Key, parsePlatformKey, sendChainFor, rememberSendChain, getSendWebImageV2: () => ctx.media.sendWebImageV2, log,
    });
    // ── 分条发送、表情库、语音/TTS/生图动作与黑话运行时 ───────────────────────
    return {
        currentRoleHintV2, redactKnownTokensOnly, shouldBlockSilentReply, shouldAuditKey, sendToQQ, lastSendSucceeded,
        lastSendFailed, deliverPrompt, drainAllPromptQueues, sendChainFor, sendChainKey, rememberSendChain,
        activeSendChainStore, captureSendGuard, trySendGroupForward, queuePendingRoamCoverIfAny,
        clearPendingRoamCoverByKey, getSelfNickCandidates, drainPromptQueue, suggestQuietMsV2, roleForWake,
        resolveSessionPromptHintsV2, formatParticipationV2, sendChains, prewarmWakeTransport, prewarmWakeInputs,
        appendMemoryV2, resetSendChain, scheduleSocialReply, reportTurnFailure,
    };
}
function wireStickerLibrary(ctx, storage) {
    const { cfg, BUILTIN_STICKERS_DIR, USER_STICKERS_DIR, STICKER_FILE, log, MAX_MEDIA_BYTES, MEDIA_FETCH_ALLOW_PORTS } = storage;
    let stickerVectorIndexRef = null;
    const { getStickerSyncedAt, setStickerSyncedAt, scanLocalStickerEntries, mergeLocalStickersIntoLibrary, readStickerImageBuffer, stickerEnabled, saveStickerStoreSafe, commitStickerEntries, syncStickerLibrary, getVisibleStickerEntries, getStickerImageData, } = createStickerLibraryRuntime({
        cfg, stickerFile: STICKER_FILE, builtinStickersDir: BUILTIN_STICKERS_DIR, userStickersDir: USER_STICKERS_DIR,
        maxMediaBytes: MAX_MEDIA_BYTES, mediaFetchAllowPorts: MEDIA_FETCH_ALLOW_PORTS, getStickerEntries: () => ctx.stores.stickerEntries,
        setStickerEntries: (list) => {
            ctx.stores.stickerEntries = Array.isArray(list) ? list : [];
            void stickerVectorIndexRef
                ?.syncMissingStickerEmbeddings?.(ctx.stores.stickerEntries, { maxPerRun: 20 })
                ?.catch?.((cause) => fallbackChannel.publish('bridge.v5-bridge-delivery:write:______getStickerSyncedAt__setStickerSyncedAt__scanLocalStickerEntries__mergeLocalStickersIntoLibrary______readStickerImageBuffer__sticker', cause));
        },
        isStickerStoreWritable: () => ctx.stores.stickerStoreWritable, getBot: () => ctx.stores.bot, log,
    });
    ctx.stores.stickerEntries = mergeLocalStickersIntoLibrary(ctx.stores.stickerEntries);
    if (ctx.stores.stickerEntries.length > 0 && ctx.stores.stickerStoreWritable) {
        try {
            saveStickerStore(STICKER_FILE, ctx.stores.stickerEntries);
        }
        catch (cause) {
            fallbackChannel.publish('bridge:write:main.saveStickerStore', cause);
        }
    }
    return {
        getStickerSyncedAt, setStickerSyncedAt, scanLocalStickerEntries, mergeLocalStickersIntoLibrary,
        readStickerImageBuffer, stickerEnabled, saveStickerStoreSafe, commitStickerEntries, syncStickerLibrary,
        getVisibleStickerEntries, getStickerImageData,
        get stickerVectorIndexRef() { return stickerVectorIndexRef; }, set stickerVectorIndexRef(value) { stickerVectorIndexRef = value; },
    };
}
function wireStickerNotes(ctx, library, services) {
    const { mimeFromBuffer, getImageDimensions, canonicalV2Key, log, cfg, USER_STICKERS_DIR, getSocialV2State, captureSendGuard, MAX_MEDIA_PIXELS, MEDIA_FETCH_ALLOW_PORTS, fetchOneBotImage, fetchFaceMedia } = services;
    const { getVisibleStickerEntries, mergeLocalStickersIntoLibrary, syncStickerLibrary, saveStickerStoreSafe, readStickerImageBuffer } = library;
    const stickerRuntime = {
        USER_STICKERS_DIR, MAX_MEDIA_PIXELS, MEDIA_FETCH_ALLOW_PORTS, getCfg: () => cfg, getBot: () => ctx.stores.bot,
        getStickerEntries: () => ctx.stores.stickerEntries,
        setStickerEntries: (list) => {
            ctx.stores.stickerEntries = Array.isArray(list) ? list : [];
        },
    };
    const noteVisibility = {
        findSticker, getVisibleStickerEntries, applyStickerNote, normalizeStickerEntry, normalizeNoteScope, getStickerPrivacyScope,
        noteScopeVisible, stickerForScope,
    };
    const stickerImports = {
        importStickerBatch, importStickerBatchAsync, mergeLocalStickersIntoLibrary, syncStickerLibrary,
        saveStickerStoreSafe,
    };
    const stickerSession = {
        canonicalV2Key, captureSendGuard, getSocialV2State: (k) => getSocialV2State(k),
    };
    const stickerImages = {
        safeFetchBuffer, mimeFromBuffer,
        getImageDimensions, fetchOneBotImage, fetchFaceMedia, compressImageForSticker, computeImageDHash, computeImageDHashAsync,
        readStickerImageBuffer,
    };
    const collectionPolicy = {
        shouldForkScopedSticker: (existingScope, key) => existingScope === 'global' || !noteScopeVisible(existingScope, key),
        log,
    };
    return assembleStickerCollectAndNotesRuntime({
        stickerRuntime,
        noteVisibility,
        stickerImports,
        stickerSession,
        stickerImages,
        collectionPolicy,
    });
}
export function wireMedia(ctx) {
    const { mimeFromBuffer, getImageDimensions } = ctx.files;
    const { cfg, socialV2, getBotForKey, randInt, BUILTIN_STICKERS_DIR, USER_STICKERS_DIR, getSocialV2State, sendToolSucceededSessions, markReadCalledKeys, refImageStore, slangResearchingIds, SLANG_RESEARCH_COOLDOWN_MS, } = ctx.stores;
    const { sendChainFor, sendChainKey, rememberSendChain, activeSendChainStore, captureSendGuard, redactKnownTokensOnly, lastSendFailed, trySendGroupForward, queuePendingRoamCoverIfAny, shouldAuditKey, clearPendingRoamCoverByKey, } = ctx.outbound;
    const { hasKnownTokenFragment, log, STICKER_FILE, ROOT, appendActivity, STATE_DIR, resolveSessionRole, canonicalV2Key, } = ctx.files;
    const { companionState, } = ctx.companion;
    const { MAX_MEDIA_BYTES, MEDIA_FETCH_ALLOW_PORTS, MAX_MEDIA_PIXELS, api, isAgyBackend, fetchOneBotImage, fetchFaceMedia, } = ctx.backend;
    const { isOwnerChatSessionKey, musicClient, isOwnerQqSessionKey, v2ToolEnabled, ownerContext, } = ctx.identity;
    const { sqliteMemory, botPermissions, } = ctx.memory;
    const { planSocialTimeline, sendBurstToQQ, computeGapsV2, sendMessagesV2 } = createBurstAndV2Sender({
        SEND_TIMEOUT_MS, getCfg: () => cfg, getSocialV2: () => socialV2, getBotForKey: (k) => getBotForKey(k), sendChainFor, sendChainKey,
        rememberSendChain, runInActiveSendChain: (activeKey, fn) => activeSendChainStore.run(activeKey, fn), captureSendGuard,
        redactKnownTokensOnly, hasKnownTokenFragment, escapeCqText, withTimeout, lastSendFailed, trySendGroupForward,
        rememberSelfSentMessageId: (k, id) => rememberSelfSentMessageId(k, id), cancelProactiveCheckV2: (k) => ctx.wake.cancelProactiveCheckV2(k),
        markGroupMuted: (...a) => ctx.notices.markGroupMuted(...a), getTypingScale: () => companionState?.getTypingScale?.() ?? 1,
        beforeAiTextSend: (k) => queuePendingRoamCoverIfAny(k),
        isProactiveSessionTurn: (k) => Boolean(ctx.stores.findSocialV2StateReadOnly(k)?.ownerProactive?.pendingProactiveTurn ||
            ctx.stores.findSocialV2StateReadOnly(k)?.lastWakeReason === 'proactiveCheck'),
        sleep, randInt, log,
    });
    const stickerStorage = { cfg, BUILTIN_STICKERS_DIR, USER_STICKERS_DIR, STICKER_FILE, log, MAX_MEDIA_BYTES, MEDIA_FETCH_ALLOW_PORTS };
    const library = wireStickerLibrary(ctx, stickerStorage);
    const { getStickerSyncedAt, setStickerSyncedAt, scanLocalStickerEntries, mergeLocalStickersIntoLibrary, readStickerImageBuffer, stickerEnabled, saveStickerStoreSafe, commitStickerEntries, syncStickerLibrary, getVisibleStickerEntries, getStickerImageData, } = library;
    const { voiceCfg, voiceLibrary, resolveVoicePathForV2, resolveVoicePathForOperator, VoiceRateLimitError, voiceBudgetCheck, voiceBudgetCommit, sendVoiceV2, shareMusicCardV2, } = createVoiceAndMusicRuntime({
        isOwnerChatSessionKey, ROOT, getCfg: () => cfg, getState: () => ctx.files.state, getMusicClient: () => musicClient,
        getBotForKey: (k) => getBotForKey(k), getSocialV2State: (k) => getSocialV2State(k), saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a),
        hasKnownTokenFragment, shouldAuditKey, captureSendGuard, sendChainFor, rememberSendChain,
        rememberSelfSentMessageId: (k, id) => rememberSelfSentMessageId(k, id), recordSentMessagesV2: (k, m) => ctx.notices.recordSentMessagesV2(k, m),
        sendMessagesV2, getSendToolSucceededSessions: () => sendToolSucceededSessions, getMarkReadCalledKeys: () => markReadCalledKeys,
        requestedReadThroughSeqV2: (st, opts, strict) => ctx.notices.requestedReadThroughSeqV2(live(st), opts, strict) ?? 0,
        acknowledgeMessagesV2: (st, ...a) => ctx.notices.acknowledgeMessagesV2(live(st), ...a), isSleepingConfigV2: (...a) => ctx.social.isSleepingConfigV2(...a),
        preSleepWaitBlockedV2: (st, ...a) => ctx.social.preSleepWaitBlockedV2(live(st), ...a),
        ensureWakeableV2: (st, ...a) => ctx.social.ensureWakeableV2(live(st), ...a), cancelReplyCheckV2: (k) => ctx.wake.cancelReplyCheckV2(k),
        scheduleReplyCheckV2: (k) => ctx.wake.scheduleReplyCheckV2(k), sleep, randInt, appendActivity, log,
    });
    const mediaHost = {
        ROOT, CODE_ROOT, STATE_DIR, MAX_MEDIA_BYTES, MAX_MEDIA_PIXELS, MEDIA_FETCH_ALLOW_PORTS, cfg, api, isAgyBackend, sqliteMemory,
        botPermissions, refImageStore,
    };
    const mediaSessions = {
        markReadCalledKeys, sendToolSucceededSessions, slangResearchingIds, activeSendChainStore,
        getBot: () => ctx.stores.bot, getBotForKey: (k) => getBotForKey(k), getState: () => ctx.files.state, getDshReady: () => ctx.stores.dshReady,
    };
    const libraryState = {
        getStickerEntries: () => ctx.stores.stickerEntries,
        setStickerEntries: (list) => {
            ctx.stores.stickerEntries = Array.isArray(list) ? list : [];
        },
        getSlangEntries: () => ctx.stores.slangEntries, getSelfDisplayName: () => ctx.stores.selfDisplayName, getSelfUserId: () => ctx.stores.selfUserId,
    };
    const ownerMessaging = {
        getSocialV2State: (k) => getSocialV2State(k), saveSocialV2State: (...a) => ctx.notices.saveSocialV2State(...a), isOwnerQqSessionKey,
        isOwnerChatSessionKey, onOwnerPrivateSentV2: (k, st, msgs) => ctx.social.onOwnerPrivateSentV2(k, live(st), msgs),
        onOwnerRawSleepTagV2: (...a) => ctx.social.onOwnerRawSleepTagV2(...a),
    };
    const voiceDelivery = {
        voiceCfg, resolveVoicePathForV2,
        voiceBudgetCheck: (key, opts) => voiceBudgetCheck(key, opts),
        voiceBudgetCommit, sendVoiceV2,
    };
    const mediaGuard = {
        redactKnownTokensOnly, shouldAuditKey, hasKnownTokenFragment,
        isSleepingConfigV2: (...a) => ctx.social.isSleepingConfigV2(...a), preSleepWaitBlockedV2: (st, ...a) => ctx.social.preSleepWaitBlockedV2(live(st), ...a),
        onManualWebImageSent: (k) => clearPendingRoamCoverByKey(k), acknowledgeMessagesV2: (st, ...a) => ctx.notices.acknowledgeMessagesV2(live(st), ...a),
        ensureWakeableV2: (st, ...a) => ctx.social.ensureWakeableV2(live(st), ...a), cancelReplyCheckV2: (k) => ctx.wake.cancelReplyCheckV2(k),
    };
    const sendActions = {
        sendMessagesV2,
        recordSentMessagesV2: (k, m) => ctx.notices.recordSentMessagesV2(k, m), captureSendGuard, assertGroupMember: (...a) => ctx.notices.assertGroupMember(...a),
        v2ToolEnabled, getStickerImageData, readStickerImageBuffer, saveStickerStoreSafe, sendChainKey, sendChainFor, rememberSendChain,
    };
    const slangLearning = {
        resolveSessionRole, canonicalV2Key, ensureSlangLearnerSession: (...a) => ctx.social.ensureSlangLearnerSession(...a),
        waitLearnerTurn: (...a) => ctx.social.waitLearnerTurn(...a), saveSlangStore: () => ctx.social.saveSlangStore(),
        invalidateSlangLearnerSession: () => ctx.social.invalidateSlangLearnerSession(), ownerContext, randInt, appendActivity, log,
    };
    const { preparePrivateImage, selfRefShownSessions, verifyVoiceMessageSent, sendVoiceForV2, speakVoiceV2, prewarmAutoVoiceV2, rememberSelfSentMessageId, isSelfSentMessageId, sendStickerV2, sendFastPokeV2, resolveSelfAvatarPath, getSelfAvatarThumbForSession, sendSelfImageV2, sendGeneratedImageV2, sendWebImageV2, sendExtractedVideoV2, sendBiliDigestForwardV2, runSlangResearch, } = assembleMediaAndVoiceActions({
        mediaHost,
        mediaSessions,
        libraryState,
        ownerMessaging,
        voiceDelivery,
        mediaGuard,
        sendActions,
        slangLearning,
    });
    const { applyStickerNoteV2, setStickerRemarkV2, collectStickerV2 } = wireStickerNotes(ctx, library, {
        cfg, USER_STICKERS_DIR, getSocialV2State, mimeFromBuffer, getImageDimensions, canonicalV2Key, log, captureSendGuard,
        MAX_MEDIA_PIXELS, MEDIA_FETCH_ALLOW_PORTS, fetchOneBotImage, fetchFaceMedia,
    });
    function maybeQueueSlangResearch(candidates) {
        if (!Array.isArray(candidates) || candidates.length === 0)
            return;
        if (cfg.liteRuntime || cfg.slang?.enabled !== true || cfg.slang?.autoResearch !== true)
            return;
        const now = Date.now();
        if (now - ctx.stores.slangResearchCooldownAt < SLANG_RESEARCH_COOLDOWN_MS)
            return;
        ctx.stores.slangResearchCooldownAt = now;
        ctx.social.queueSlangTask(() => runSlangResearch(candidates));
    }
    return {
        preparePrivateImage, resolveSelfAvatarPath, rememberSelfSentMessageId, sendWebImageV2, maybeQueueSlangResearch, selfRefShownSessions,
        getVisibleStickerEntries, mergeLocalStickersIntoLibrary, getStickerImageData, readStickerImageBuffer,
        VoiceRateLimitError, getStickerSyncedAt, setStickerSyncedAt, syncStickerLibrary, scanLocalStickerEntries,
        saveStickerStoreSafe, getSelfAvatarThumbForSession, applyStickerNoteV2, collectStickerV2, computeGapsV2,
        isSelfSentMessageId, resolveVoicePathForOperator, resolveVoicePathForV2, runSlangResearch, sendGeneratedImageV2,
        sendMessagesV2, sendSelfImageV2, sendStickerV2, sendVoiceForV2, speakVoiceV2, shareMusicCardV2, sendVoiceV2,
        sendExtractedVideoV2, sendBiliDigestForwardV2, setStickerRemarkV2, stickerEnabled, commitStickerEntries,
        verifyVoiceMessageSent, voiceBudgetCheck, voiceBudgetCommit, voiceCfg, voiceLibrary, sendBurstToQQ,
        planSocialTimeline, sendFastPokeV2, prewarmAutoVoiceV2,
        get stickerVectorIndexRef() { return library.stickerVectorIndexRef; },
        set stickerVectorIndexRef(value) { library.stickerVectorIndexRef = value; },
    };
}
