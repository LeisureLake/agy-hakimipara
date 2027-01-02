import { requireUpdateChannel } from '../self-updater.js';
import { createDomainContextFacade } from './domain-context-facade.js';
import { createRoleCoCreateLlmRunner } from '../role-cocreate-and-share.js';
import { boundPortOf } from './v5-console-response.js';
import { capture } from './v5-console-bindings.js';
function memoryContext({ deps, getCfg, ROOT, CODE_ROOT, readConfigObject, atomicWriteJson, botPermissions, silenceJudge, sqliteMemory, semanticAux, getSelfDisplayName, resolveSessionRole, readRoleState, genericAdapter, whaleWechatAdapter, ownerContext, biliRuntime, isOwnerAgentToken, canonicalV2Key, socialV2, tokenEq, v2SessionAllowed, isOwnerQqSessionKey, isOwnerWechatSessionKey, isOwnerChatSessionKey, isOwnerPrivateSessionKey, isOwnerUser, resolveWechatUid, resolveOwnerWechatUid, getResolvedIdentityLinks, resolveLinkedPeer, getServer, port, biliClient, resolveAgentTokenIdentity, }) {
    return {
        sessionRegistry: deps.sessionRegistry,
        onImageSearchSettingsChanged: deps.onImageSearchSettingsChanged,
        getCfg,
        ROOT,
        CODE_ROOT,
        readConfigObject,
        atomicWriteJson,
        botPermissions,
        silenceJudge,
        sqliteMemory,
        stability: deps.stability,
        remoteTaskRunner: deps.remoteTaskRunner,
        joinRequestManager: deps.joinRequestManager,
        semanticAux,
        normalizeSemanticAuxConfig: deps.normalizeSemanticAuxConfig,
        maskSemanticAuxConfig: deps.maskSemanticAuxConfig,
        runSleepWithSemantic: deps.runSleepWithSemantic,
        embedSingleFactQuietly: deps.embedSingleFactQuietly,
        currentEmbeddingModelLabel: deps.currentEmbeddingModelLabel,
        getMemContactsCached: deps.getMemContactsCached,
        getContactsCacheControls: deps.getContactsCacheControls,
        setContactsCachePaused: deps.setContactsCachePaused,
        dismissFriendProfile: deps.dismissFriendProfile,
        undismissFriendProfile: deps.undismissFriendProfile,
        sanitizeDisplayName: deps.sanitizeDisplayName,
        getSelfDisplayName,
        getRoleName: (sessionKey) => {
            const r = sessionKey ? resolveSessionRole(sessionKey) : readRoleState()?.role;
            return r?.trim() || getSelfDisplayName?.()?.trim() || '当前角色';
        },
        sharedMemory: deps.sharedMemory,
        normalizeSharedMemoryConfig: deps.normalizeSharedMemoryConfig,
        normalizeGenericChannelConfig: deps.normalizeGenericChannelConfig,
        genericAdapter,
        whaleWechatAdapter,
        ownerContext,
        biliRuntime,
        getAllowedBiliMids: deps.getAllowedBiliMids,
        isOwnerBiliSessionKey: deps.isOwnerBiliSessionKey,
        isOwnerAgentToken,
        sendToQQ: deps.sendToQQ,
        canonicalV2Key,
        socialV2,
        tokenEq,
        v2SessionAllowed,
        isOwnerQqSessionKey,
        isOwnerWechatSessionKey,
        isOwnerChatSessionKey,
        isOwnerPrivateSessionKey,
        isOwnerUser,
        resolveWechatUid,
        resolveOwnerWechatUid,
        getResolvedIdentityLinks,
        resolveLinkedPeer,
        getBoundBridgePort: () => boundPortOf(getServer()) ?? port,
        biliClient,
        BiliAuthError: deps.BiliAuthError,
        normalizeBiliConfig: deps.normalizeBiliConfig,
        parseRoamShareTargets: deps.parseRoamShareTargets,
        companionState: deps.companionState,
        agyDailySchedule: deps.agyDailySchedule,
        normalizeCompanionConfig: deps.normalizeCompanionConfig,
        groupStyleManager: deps.groupStyleManager,
        normalizeGroupStyleConfig: deps.normalizeGroupStyleConfig,
        getGroupRecentMessagesForStyle: deps.getGroupRecentMessagesForStyle,
        learnStyleChatJsonFn: ({ systemPrompt, userPrompt, timeoutMs, }) => {
            const sc = getCfg().semanticAux || {};
            if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
                return Promise.resolve(null);
            }
            return semanticAux.chatJson({ systemPrompt, userPrompt, timeoutMs });
        },
        getBiliShareCandidates: deps.getBiliShareCandidates,
        isSessionAllowedInCurrentMode: deps.isSessionAllowedInCurrentMode,
        resolveAgentTokenIdentity,
    };
}
function integrationsContext({ deps, verifyDesktopOwnerCall, getCfg, getDshReady, getIsAgyBackend, getApi, semanticAux, log, getConsoleToken, runtimeDb, elasticRollover, onebotHealthSnapshot, runtimeMetrics, getLocalVersionInfo, extensionManager, getStickerEntries, setStickerEntries, getStickerStoreWritable, setStickerStoreWritable, selfRefShownSessions, releaseLock, }) {
    return {
        hasActiveNonOwnerCatTurn: deps.hasActiveNonOwnerCatTurn,
        verifyDesktopOwnerCall,
        douyinCdp: deps.douyinCdp,
        douyinWatch: deps.douyinWatch,
        normalizeDouyinConfig: deps.normalizeDouyinConfig,
        qzoneClient: deps.qzoneClient,
        runAutonomousQzonePost: deps.runAutonomousQzonePost,
        resolveDynamicQzoneImages: deps.resolveDynamicQzoneImages,
        syncQzoneAutoScheduler: deps.syncQzoneAutoScheduler,
        desktopPetRuntime: deps.desktopPetRuntime,
        chatWithDesktopPet: deps.chatWithDesktopPet,
        roleCoCreateLlmFn: deps.roleCoCreateLlmFn ||
            createRoleCoCreateLlmRunner({
                getCfg,
                getDshReady,
                getIsAgyBackend,
                getApi,
                semanticAux,
                genericChannelLocks: deps.genericChannelLocks,
                learnerSessions: deps.learnerSessions,
                learnerCollectors: deps.learnerCollectors,
                waitLearnerTurn: deps.waitLearnerTurn,
                ensureChatModel: deps.ensureChatModel,
                log,
            }),
        getConsoleToken,
        appendActivity: deps.appendActivity,
        scheduleBiliWatch: deps.scheduleBiliWatch,
        triggerBiliRoamShare: deps.triggerBiliRoamShare,
        resolveBiliStickerFilePath: deps.resolveBiliStickerFilePath,
        SENSITIVE_RE: deps.SENSITIVE_RE,
        rememberProtectedCredential: deps.rememberProtectedCredential || (() => { }),
        hasKnownTokenFragment: deps.hasKnownTokenFragment,
        redactSensitiveText: deps.redactSensitiveText,
        redactKnownTokensOnly: deps.redactKnownTokensOnly,
        tokenLedger: deps.tokenLedger,
        runtimeDb,
        elasticRollover,
        isOnebotConnected: () => Boolean(onebotHealthSnapshot()?.connected),
        promptAudit: deps.promptAudit,
        runtimeMetrics,
        getDefaultModel: () => {
            const api = getApi();
            const cfg = getCfg();
            return ((getIsAgyBackend() && typeof api?.getLiveStatus === 'function'
                ? api.getLiveStatus()?.defaultModel
                : cfg.agy?.model) || '');
        },
        onebotLauncher: deps.onebotLauncher,
        priceTable: deps.priceTable,
        getLocalVersionInfo,
        getInstalledPluginDir: deps.getInstalledPluginDir,
        checkPluginUpdate: deps.checkPluginUpdate,
        requireUpdateChannel,
        performOnlineUpdate: deps.performOnlineUpdate,
        discoverClientLanguageServer: deps.discoverClientLanguageServer,
        callClientLsRpc: deps.callClientLsRpc,
        saveState: deps.saveState,
        saveSocialV2State: deps.saveSocialV2State,
        extensionManager,
        extensionMarket: deps.extensionMarket,
        getStickerEntries,
        setStickerEntries,
        get stickerStoreWritable() {
            return getStickerStoreWritable();
        },
        set stickerStoreWritable(v) {
            setStickerStoreWritable(v);
        },
        syncStickerLibrary: deps.syncStickerLibrary,
        stickerVectorIndex: deps.stickerVectorIndex,
        scanLocalStickerEntries: deps.scanLocalStickerEntries,
        saveStickerStoreSafe: deps.saveStickerStoreSafe,
        readStickerImageBuffer: deps.readStickerImageBuffer,
        USER_STICKERS_DIR: deps.USER_STICKERS_DIR,
        BUILTIN_STICKERS_DIR: deps.BUILTIN_STICKERS_DIR,
        refImageStore: deps.refImageStore,
        getSelfAvatarThumbForSession: deps.getSelfAvatarThumbForSession,
        clearSelfRefShownSessions: () => selfRefShownSessions.clear(),
        releaseLock,
        spawnDetached: deps.spawnDetached,
        log,
        enableFullBridgeRoutes: true,
    };
}
function constantsContext({ getServer, port, ACTIVE_WAIT_LEASE_MS, ACTIVITY_LOG, CONVERSATION_TOKENS, DSH_CONTROL_TIMEOUT_MS, FEEDBACK_FILE, KNOWN_AGENT_TOKENS, MAX_MEDIA_COUNT, MAX_MEDIA_PIXELS, PRESET_BACKUP_DIR, PRESET_NAMES, ROLE_CONTENT_MAX_BYTES, ROLE_NAME_MAX, ROLE_SNAPSHOTS_DIR, SOCIAL_V2_FILE, STATE_DIR, TOOL_LOG_FILE, VALID_MODES, VoiceRateLimitError, WAKE_TRIGGER_KEYS, deps, activeTurnReadOnlyLeases, activeWaits, agentMemberView, agentTokenOk, allowed, getApi, }) {
    return {
        get boundBridgePort() {
            return boundPortOf(getServer()) ?? port;
        },
        get ACTIVE_WAIT_LEASE_MS() {
            return ACTIVE_WAIT_LEASE_MS;
        },
        get ACTIVITY_LOG() {
            return ACTIVITY_LOG;
        },
        get CONVERSATION_TOKENS() {
            return CONVERSATION_TOKENS;
        },
        get DSH_CONTROL_TIMEOUT_MS() {
            return DSH_CONTROL_TIMEOUT_MS;
        },
        get FEEDBACK_FILE() {
            return FEEDBACK_FILE;
        },
        get KNOWN_AGENT_TOKENS() {
            return KNOWN_AGENT_TOKENS;
        },
        get MAX_MEDIA_COUNT() {
            return MAX_MEDIA_COUNT;
        },
        get MAX_MEDIA_PIXELS() {
            return MAX_MEDIA_PIXELS;
        },
        get PRESET_BACKUP_DIR() {
            return PRESET_BACKUP_DIR;
        },
        get PRESET_NAMES() {
            return PRESET_NAMES;
        },
        get ROLE_CONTENT_MAX_BYTES() {
            return ROLE_CONTENT_MAX_BYTES;
        },
        get ROLE_NAME_MAX() {
            return ROLE_NAME_MAX;
        },
        get ROLE_SNAPSHOTS_DIR() {
            return ROLE_SNAPSHOTS_DIR;
        },
        get SOCIAL_V2_FILE() {
            return SOCIAL_V2_FILE;
        },
        get STATE_DIR() {
            return STATE_DIR;
        },
        get TOOL_LOG_FILE() {
            return TOOL_LOG_FILE;
        },
        get VALID_MODES() {
            return VALID_MODES;
        },
        get VoiceRateLimitError() {
            return VoiceRateLimitError;
        },
        get WAKE_TRIGGER_KEYS() {
            return WAKE_TRIGGER_KEYS;
        },
        acknowledgeMessagesV2: deps.acknowledgeMessagesV2,
        get activeTurnReadOnlyLeases() {
            return activeTurnReadOnlyLeases;
        },
        get activeWaits() {
            return activeWaits;
        },
        get agentMemberView() {
            return agentMemberView;
        },
        get agentTokenOk() {
            return agentTokenOk;
        },
        agyEffortOptions: deps.agyEffortOptions,
        allowSlangSubmit: deps.allowSlangSubmit,
        allowed,
        get api() {
            return getApi();
        },
        appendFeedbackEntry: deps.appendFeedbackEntry,
        appendMemoryV2: deps.appendMemoryV2,
        applyContactsSnapshot: deps.applyContactsSnapshot,
        applyRoleInjectLimit: deps.applyRoleInjectLimit,
        applyStickerNoteV2: deps.applyStickerNoteV2,
        assertGroupMember: deps.assertGroupMember,
        atomicWriteText: deps.atomicWriteText,
        backupPresetFile: deps.backupPresetFile,
        invalidateRolePresetCache: deps.invalidateRolePresetCache,
    };
}
function adaptersContext({ getBot, getWechatBot, getWechatLauncher, wechatHealth, wechatHealthSnapshot, deps, getCfg, checkDsh, getClosedAgentPreset, setClosedAgentPreset, collectors, getConsoleToken, setConsoleToken, getCurrentMode, setCurrentMode, getDshReady, setDshReady, }) {
    return {
        get bot() {
            return getBot();
        },
        get wechatBot() {
            return getWechatBot();
        },
        get wechatLauncher() {
            return getWechatLauncher();
        },
        get wechatHealth() {
            return wechatHealth;
        },
        wechatHealthSnapshot,
        resolveWechatLauncherConfig: deps.resolveWechatLauncherConfig,
        normalizeWechatConfig: deps.normalizeWechatConfig,
        isWechatKey: deps.isWechatKey,
        getBotForKey: deps.getBotForKey,
        resolveSessionPlatform: deps.resolveSessionPlatform,
        parsePlatformKey: deps.parsePlatformKey,
        makePlatformKey: deps.makePlatformKey,
        contactCompositeKey: deps.contactCompositeKey,
        isGroupSessionKey: deps.isGroupSessionKey,
        isPrivateSessionKey: deps.isPrivateSessionKey,
        sessionTransportMap: deps.sessionTransportMap,
        qqEntityIds: deps.qqEntityIds,
        wechatEntityIds: deps.wechatEntityIds,
        buildLiveSessionDisplayPayload: deps.buildLiveSessionDisplayPayload,
        buildV2TargetTokenHeader: deps.buildV2TargetTokenHeader,
        isCliProcessIdentityBound: deps.isCliProcessIdentityBound,
        cancelAllSocialTimers: deps.cancelAllSocialTimers,
        cancelPendingEntry: deps.cancelPendingEntry,
        cancelProactiveCheckV2: deps.cancelProactiveCheckV2,
        cancelReplyCheckV2: deps.cancelReplyCheckV2,
        cancelSocialTimers: deps.cancelSocialTimers,
        captureSendGuard: deps.captureSendGuard,
        isConversationBusyV2: deps.isConversationBusyV2,
        catAgentsMdPath: deps.catAgentsMdPath,
        get cfg() {
            return getCfg();
        },
        get checkDsh() {
            return checkDsh;
        },
        cleanupSocialForModeChange: deps.cleanupSocialForModeChange,
        clearAllPendingWakeLeases: deps.clearAllPendingWakeLeases,
        disarmPendingWakeLease: deps.disarmPendingWakeLease,
        resetSendChain: deps.resetSendChain,
        clearAllSocialV2Timers: deps.clearAllSocialV2Timers,
        clearSocialV2Timers: deps.clearSocialV2Timers,
        get closedAgentPreset() {
            return getClosedAgentPreset();
        },
        set closedAgentPreset(v) {
            setClosedAgentPreset(v);
        },
        collectStickerV2: deps.collectStickerV2,
        get collectors() {
            return collectors;
        },
        computeGapsV2: deps.computeGapsV2,
        computeWakeSafetyV2: deps.computeWakeSafetyV2,
        confirmedSlangListV2: deps.confirmedSlangListV2,
        get consoleToken() {
            return getConsoleToken();
        },
        set consoleToken(v) {
            setConsoleToken(v);
            deps.desktopPetRuntime?.syncManifest?.();
        },
        get currentMode() {
            return getCurrentMode();
        },
        set currentMode(v) {
            setCurrentMode(v);
        },
        currentRoleHint: deps.currentRoleHint,
        currentRoleHintV2: deps.currentRoleHintV2,
        deliverPrompt: deps.deliverPrompt,
        dispatchBiliWakePrompt: deps.dispatchBiliWakePrompt,
        drainAllPromptQueues: deps.drainAllPromptQueues,
        drainPromptQueue: deps.drainPromptQueue,
        get dshReady() {
            return getDshReady();
        },
        set dshReady(v) {
            setDshReady(v);
        },
        ensureMissingGroupNames: deps.ensureMissingGroupNames,
        ensureSession: deps.ensureSession,
        ensureWakeableV2: deps.ensureWakeableV2,
        enterActive: deps.enterActive,
        escapeCqText: deps.escapeCqText,
    };
}
function mediaContext({ feedbackTimes, fetchImpl, proxyAwareFetch, fetchMediaData, deps, fetchOneBotAvBuffer, findMessageMedia, forwardMediaRefs, initialPrompts, getInitialPromptsWritable, setInitialPromptsWritable, getIsAgyBackend, getLastMode, setLastMode, markReadCalledKeys, memContactsCache, messageMediaStore, modelAppliedSessions, getModelSelectionEpoch, setModelSelectionEpoch, }) {
    return {
        get feedbackTimes() {
            return feedbackTimes;
        },
        fetchImpl: fetchImpl || proxyAwareFetch,
        get fetchMediaData() {
            return fetchMediaData;
        },
        fetchModelCatalog: deps.fetchModelCatalog,
        get fetchOneBotAvBuffer() {
            return fetchOneBotAvBuffer;
        },
        findCjkSpaceWarning: deps.findCjkSpaceWarning,
        get findMessageMedia() {
            return findMessageMedia;
        },
        findSplitBoundaryWarning: deps.findSplitBoundaryWarning,
        flushSummaries: deps.flushSummaries,
        forgetAgentToken: deps.forgetAgentToken,
        forgetDeliveryCursor: deps.forgetDeliveryCursor,
        formatMemoryV2: deps.formatMemoryV2,
        formatParticipationV2: deps.formatParticipationV2,
        resolveSessionPromptHintsV2: deps.resolveSessionPromptHintsV2,
        resolveSessionWakeOverrideV2: deps.resolveSessionWakeOverrideV2,
        resolveSessionWakeCustomV2: deps.resolveSessionWakeCustomV2,
        applySessionWakeOverrideNowV2: deps.applySessionWakeOverrideNowV2,
        defaultWakeConfigV2: deps.defaultWakeConfigV2,
        forwardMediaKey: deps.forwardMediaKey,
        get forwardMediaRefs() {
            return forwardMediaRefs;
        },
        getSocialV2State: deps.getSocialV2State,
        getStickerImageData: deps.getStickerImageData,
        hardenStateDirAcl: deps.hardenStateDirAcl,
        initialPromptMaxChars: deps.initialPromptMaxChars,
        get initialPrompts() {
            return initialPrompts;
        },
        get initialPromptsWritable() {
            return getInitialPromptsWritable();
        },
        set initialPromptsWritable(v) {
            setInitialPromptsWritable(v);
        },
        invalidateSlangLearnerSession: deps.invalidateSlangLearnerSession,
        get isAgyBackend() {
            return getIsAgyBackend();
        },
        isSelfSentMessageId: deps.isSelfSentMessageId,
        isSleepingConfigV2: deps.isSleepingConfigV2,
        knownPresetName: deps.knownPresetName,
        get lastMode() {
            return getLastMode();
        },
        set lastMode(v) {
            setLastMode(v);
        },
        leaveActive: deps.leaveActive,
        listPresetBackups: deps.listPresetBackups,
        get markReadCalledKeys() {
            return markReadCalledKeys;
        },
        maybeQueueSlangResearch: deps.maybeQueueSlangResearch,
        get memContactsCache() {
            return memContactsCache;
        },
        get messageMediaStore() {
            return messageMediaStore;
        },
        modeAllowed: deps.modeAllowed,
        get modelAppliedSessions() {
            return modelAppliedSessions;
        },
        get modelSelectionEpoch() {
            return getModelSelectionEpoch();
        },
        set modelSelectionEpoch(v) {
            setModelSelectionEpoch(v);
        },
        normalizeModeInput: deps.normalizeModeInput,
        normalizeOwnerQQ: deps.normalizeOwnerQQ,
        normalizeAdminQQs: deps.normalizeAdminQQs,
        normalizeAccessMode: deps.normalizeAccessMode,
        normalizeReasoningEffort: deps.normalizeReasoningEffort,
        normalizeSpeakerIdsV2: deps.normalizeSpeakerIdsV2,
        noteModelMessagesV2: deps.noteModelMessagesV2,
    };
}
function rolesContext({ onebotHealth, onebotHealthSnapshot, getPending, setPending, pendingCarryoverReasons, pendingSendToolCalls, deps, pendingWakeKeys, queued, queuedHintAt, readRoleState, reverse, getRoleInjectMaxChars, setRoleInjectMaxChars, seenForwardIds, getSelfDisplayName, setSelfDisplayName, getSelfNickname, setSelfNickname, getSelfUserId, setSelfUserId, }) {
    return {
        get onebotHealth() {
            return onebotHealth;
        },
        onebotHealthSnapshot,
        get pending() {
            return getPending();
        },
        set pending(v) {
            setPending(v);
        },
        get pendingCarryoverReasons() {
            return pendingCarryoverReasons;
        },
        get pendingSendToolCalls() {
            return pendingSendToolCalls;
        },
        pickWakeTriggersV2: deps.pickWakeTriggersV2,
        get pendingWakeKeys() {
            return pendingWakeKeys;
        },
        preSleepWaitBlockedV2: deps.preSleepWaitBlockedV2,
        presetPromptWarnings: deps.presetPromptWarnings,
        presetStatus: deps.presetStatus,
        publicSlangEntry: deps.publicSlangEntry,
        queueSlangTask: deps.queueSlangTask,
        get queued() {
            return queued;
        },
        get queuedHintAt() {
            return queuedHintAt;
        },
        readFeedbackEntries: deps.readFeedbackEntries,
        readJsonSafe: deps.readJsonSafe,
        readPresetPromptText: deps.readPresetPromptText,
        readRoleContent: deps.readRoleContent,
        readRoleState,
        readThroughSeqV2: deps.readThroughSeqV2,
        readToolLog: deps.readToolLog,
        reconcileSessionPolicies: deps.reconcileSessionPolicies,
        recordSentMessagesV2: deps.recordSentMessagesV2,
        refreshAllDefaultWakeConfigsV2: deps.refreshAllDefaultWakeConfigsV2,
        rememberForwardMedia: deps.rememberForwardMedia,
        replyTimingV2: deps.replyTimingV2,
        requestedReadThroughSeqV2: deps.requestedReadThroughSeqV2,
        resolveReplyInfo: deps.resolveReplyInfo,
        resolveReplyTargetV2: deps.resolveReplyTargetV2,
        resolveSelfAvatarPath: deps.resolveSelfAvatarPath,
        resolveSessionDisplayMeta: deps.resolveSessionDisplayMeta,
        resolveVoicePathForOperator: deps.resolveVoicePathForOperator,
        resolveVoicePathForV2: deps.resolveVoicePathForV2,
        get reverse() {
            return reverse;
        },
        roleFilePath: deps.roleFilePath,
        roleForWake: deps.roleForWake,
        get roleInjectMaxChars() {
            return getRoleInjectMaxChars();
        },
        set roleInjectMaxChars(v) {
            setRoleInjectMaxChars(v);
        },
        roleSummaries: deps.roleSummaries,
        roleWarnings: deps.roleWarnings,
        runSlangExtraction: deps.runSlangExtraction,
        runSlangResearch: deps.runSlangResearch,
        safeResolveAgyBinary: deps.safeResolveAgyBinary,
        sanitizeRoleName: deps.sanitizeRoleName,
        saveSlangStore: deps.saveSlangStore,
        scheduleProactiveCheckV2: deps.scheduleProactiveCheckV2,
        scheduleReplyCheckV2: deps.scheduleReplyCheckV2,
        seedContactsCacheFromDisk: deps.seedContactsCacheFromDisk,
        get seenForwardIds() {
            return seenForwardIds;
        },
        get selfDisplayName() {
            return getSelfDisplayName();
        },
        set selfDisplayName(v) {
            setSelfDisplayName(v);
        },
        selfIdentityTextV2: deps.selfIdentityTextV2,
        get selfNickname() {
            return getSelfNickname();
        },
        set selfNickname(v) {
            setSelfNickname(v);
        },
        get selfUserId() {
            return getSelfUserId();
        },
        set selfUserId(v) {
            setSelfUserId(v);
        },
        sendGeneratedImageV2: deps.sendGeneratedImageV2,
        sendMessagesV2: deps.sendMessagesV2,
        sendSelfImageV2: deps.sendSelfImageV2,
        sendStickerV2: deps.sendStickerV2,
    };
}
function sessionsContext({ sendToolSucceededSessions, deps, maskTtsConfig, resolveSessionRole, getSessionEpoch, setSessionEpoch, sessionModels, sessionPromises, getSlangEntries, setSlangEntries, slangExtractionCooldowns, slangResearchingIds, getSlangStoreWritable, setSlangStoreWritable, }) {
    return {
        get sendToolSucceededSessions() {
            return sendToolSucceededSessions;
        },
        sendVoiceForV2: deps.sendVoiceForV2,
        speakVoiceV2: deps.speakVoiceV2,
        EDGE_TTS_VOICES: deps.EDGE_TTS_VOICES,
        DOUBAO_TTS_VOICES: deps.DOUBAO_TTS_VOICES,
        GOOGLECLOUD_TTS_VOICES: deps.GOOGLECLOUD_TTS_VOICES,
        DEFAULT_TTS_CONFIG: deps.DEFAULT_TTS_CONFIG,
        normalizeTtsConfig: deps.normalizeTtsConfig,
        maskTtsConfig,
        synthesizeSpeech: deps.synthesizeSpeech,
        trpgStore: deps.trpgStore,
        factCheckStore: deps.factCheckStore,
        idiomHistoryStore: deps.idiomHistoryStore,
        reminderStore: deps.reminderStore,
        triggerReminderNow: deps.triggerReminderNow,
        musicClient: deps.musicClient,
        ncmTogether: deps.ncmTogether,
        shareMusicCardV2: deps.shareMusicCardV2,
        sendVoiceV2: deps.sendVoiceV2,
        sendWakePromptV2: deps.sendWakePromptV2,
        syncProactiveTimersV2: deps.syncProactiveTimersV2,
        getOwnerProactiveStatusV2: deps.getOwnerProactiveStatusV2,
        scheduleOwnerProactiveV2: deps.scheduleOwnerProactiveV2,
        runOwnerProactiveCheckNowV2: deps.runOwnerProactiveCheckNowV2,
        runFriendProactiveCheckNowV2: deps.runFriendProactiveCheckNowV2,
        enterOwnerSleepModeV2: deps.enterOwnerSleepModeV2,
        cancelOwnerSleepModeV2: deps.cancelOwnerSleepModeV2,
        wakeResetOwnerProactiveV2: deps.wakeResetOwnerProactiveV2,
        createOwnerEventAlarmV2: deps.createOwnerEventAlarmV2,
        cancelOwnerEventAlarmV2: deps.cancelOwnerEventAlarmV2,
        adjustOwnerSlotByBotV2: deps.adjustOwnerSlotByBotV2,
        clearOwnerProactiveLogsV2: deps.clearOwnerProactiveLogsV2,
        onOwnerRawSleepTagV2: deps.onOwnerRawSleepTagV2,
        normalizeOwnerProactiveSchedule: deps.normalizeOwnerProactiveSchedule,
        stripHiddenProactiveTags: deps.stripHiddenProactiveTags,
        sendWebImageV2: deps.sendWebImageV2,
        sendExtractedVideoV2: deps.sendExtractedVideoV2,
        sendBiliDigestForwardV2: deps.sendBiliDigestForwardV2,
        resolveSessionRole,
        setSessionRoleOverride: deps.setSessionRoleOverride,
        get sessionEpoch() {
            return getSessionEpoch();
        },
        set sessionEpoch(v) {
            setSessionEpoch(v);
        },
        get sessionModels() {
            return sessionModels;
        },
        get sessionPromises() {
            return sessionPromises;
        },
        setInitialPrompt: deps.setInitialPrompt,
        setStickerRemarkV2: deps.setStickerRemarkV2,
        setupSleepTimerV2: deps.setupSleepTimerV2,
        shouldBlockSilentReply: deps.shouldBlockSilentReply,
        get slangEntries() {
            return getSlangEntries();
        },
        set slangEntries(v) {
            setSlangEntries(v);
        },
        get slangExtractionCooldowns() {
            return slangExtractionCooldowns;
        },
        get slangResearchingIds() {
            return slangResearchingIds;
        },
        get slangStoreWritable() {
            return getSlangStoreWritable();
        },
        set slangStoreWritable(v) {
            setSlangStoreWritable(v);
        },
    };
}
function stateContext({ slangSubmitTimes, slangWindows, sleep, social, getState, setState, getStateDirHardened, setStateDirHardened, deps, getStickerEntries, setStickerEntries, getStickerSyncedAt, setStickerSyncedAt, toModelMedia, toolCallNames, turnLeaseNoted, unwrap, v2TurnStartAt, wakeConfigMissCount, wakeConfigUpdatedKeys, }) {
    return {
        get slangSubmitTimes() {
            return slangSubmitTimes;
        },
        get slangWindows() {
            return slangWindows;
        },
        get sleep() {
            return sleep;
        },
        get social() {
            return social;
        },
        get state() {
            return getState();
        },
        set state(v) {
            setState(v);
        },
        get stateDirHardened() {
            return getStateDirHardened();
        },
        set stateDirHardened(v) {
            setStateDirHardened(v);
        },
        stickerEnabled: deps.stickerEnabled,
        commitStickerEntries: deps.commitStickerEntries,
        get stickerEntries() {
            return getStickerEntries();
        },
        set stickerEntries(v) {
            setStickerEntries(v);
        },
        getVisibleStickerEntries: deps.getVisibleStickerEntries,
        get stickerSyncedAt() {
            return getStickerSyncedAt();
        },
        set stickerSyncedAt(v) {
            setStickerSyncedAt(v);
        },
        stopRetiredSessionWork: deps.stopRetiredSessionWork,
        suggestQuietMsV2: deps.suggestQuietMsV2,
        get toModelMedia() {
            return toModelMedia;
        },
        get toolCallNames() {
            return toolCallNames;
        },
        get turnLeaseNoted() {
            return turnLeaseNoted;
        },
        unquoteJsonString: deps.unquoteJsonString,
        get unwrap() {
            return unwrap;
        },
        v2ToolEnabled: deps.v2ToolEnabled,
        get v2TurnStartAt() {
            return v2TurnStartAt;
        },
        validateRoleContent: deps.validateRoleContent,
        validateRoleName: deps.validateRoleName,
        verifyVoiceMessageSent: deps.verifyVoiceMessageSent,
        voiceBudgetCheck: deps.voiceBudgetCheck,
        voiceBudgetCommit: deps.voiceBudgetCommit,
        voiceCfg: deps.voiceCfg,
        voiceLibrary: deps.voiceLibrary,
        get wakeConfigMissCount() {
            return wakeConfigMissCount;
        },
        get wakeConfigUpdatedKeys() {
            return wakeConfigUpdatedKeys;
        },
        withTimeout: deps.withTimeout,
        writeRoleContent: deps.writeRoleContent,
        writeRoleState: deps.writeRoleState,
    };
}
// Project the live bridge state once, in the same order as the original route registry.
export const routeDomains = [
    memoryContext, integrationsContext, constantsContext, adaptersContext,
    mediaContext, rolesContext, sessionsContext, stateContext,
];
export function assembleConsoleRoutes(source, identity, getServer) {
    // Preserve the flat integration entry for embedders that do not run the HTTP server.
    const bindings = identity && getServer ? capture(source, identity, getServer) : undefined;
    const domains = bindings ? routeDomains.map(part => part(bindings)) : source.domains;
    const { createBridgeRouter } = source;
    const context = {};
    for (const domain of domains) {
        Object.defineProperties(context, Object.getOwnPropertyDescriptors(domain));
    }
    return createBridgeRouter(createDomainContextFacade(context));
}
