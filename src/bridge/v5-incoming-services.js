import { bindOwnerControl } from './v5-owner-control-host.js';
import { createDirectReply } from './v5-incoming-reply.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createIncomingExtensions } from './incoming-extensions.js';
import { createPriorityCommands } from './priority-commands.js';
import { createMessageIntake } from './message-intake.js';
import { createBotLoopGuard } from '../group-intelligence.js';
import { assembleIntake } from './incoming-preprocess.js';
import { assembleAdminHandlers, createPokeFilter } from './admin-legacy-and-poke.js';
import { loadMonitor } from '../load-monitor.js';
import { createTabletopStage } from './incoming-tabletop.js';
function bindTabletopNotices({ trpgStore, sendToQQ, getCurrentMode, recordSentMessagesV2, appendActivity, }) {
    trpgStore?.tabletop?.setTimeoutNotifier?.(async ({ sessionKey, publicReply, reason }) => {
        if (!sessionKey || !publicReply)
            return;
        try {
            await sendToQQ(sessionKey, publicReply, { ai: false });
            if (getCurrentMode() === 'reserved2') {
                recordSentMessagesV2(sessionKey, [publicReply], { skipTrpgLog: true });
            }
            appendActivity(`${sessionKey} [tabletop] ${reason === 'idle_timeout' ? '15分钟无操作自动散桌' : '桌游通知'}：${publicReply.slice(0, 60)}`);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.incoming-command-and-chat-handler:notify:createIncomingCommandAndChatHandler.sendToQQ', cause);
        }
    });
}
function createIntake(sources, startOrder) {
    const { inboundMessages, inboundSessions, inboundRuntime, inboundKnowledge, inboundWake, inboundMedia, inboundRoles, bindings, inboundDelivery, } = sources;
    // Reserve after authorization, before the first asynchronous lookup. A skipped
    // middle event must not release a successor ahead of its predecessor.
    const { reserve, recallIncoming, waitForTurn, isClear } = createMessageIntake({
        convKey: inboundMessages.convKey,
        extensionManager: inboundKnowledge.extensionManager,
        loadMonitor,
    });
    bindTabletopNotices({
        trpgStore: inboundKnowledge.trpgStore,
        sendToQQ: inboundDelivery.sendToQQ,
        getCurrentMode: inboundRuntime.getCurrentMode,
        recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
        appendActivity: inboundRuntime.appendActivity,
    });
    const preprocessIncomingMessage = assembleIntake({
        admission: {
            convKey: inboundMessages.convKey,
            sessionTransportMap: inboundSessions.sessionTransportMap,
            wechatEntityIds: inboundSessions.wechatEntityIds,
            qqEntityIds: inboundSessions.qqEntityIds,
            isOwnerUser: inboundMessages.isOwnerUser ?? null,
            matchesPlatformScopedList: inboundMessages.matchesPlatformScopedList,
            log: inboundRuntime.log,
            getCurrentMode: inboundRuntime.getCurrentMode,
            modeAllowed: inboundMessages.modeAllowed,
            ignoredSender: inboundMessages.ignoredSender,
            extensionManager: inboundKnowledge.extensionManager,
        },
        contacts: {
            getBot: inboundRuntime.getBot,
            isSessionAllowedInCurrentMode: inboundMessages.isSessionAllowedInCurrentMode,
            wechatHealth: inboundRuntime.wechatHealth,
            getSelfDisplayName: inboundRuntime.getSelfDisplayName,
            getSelfUserId: inboundRuntime.getSelfUserId,
            resolveGroupMemberName: inboundMessages.resolveGroupMemberName,
        },
        replies: {
            getSocialV2State: inboundWake.getSocialV2State,
            getSelfUserId: inboundRuntime.getSelfUserId,
            resolveReplyInfo: inboundMessages.resolveReplyInfo,
            MAX_MEDIA_COUNT: inboundMedia.MAX_MEDIA_COUNT,
        },
        voice: {
            extractMediaFromSegments: inboundMedia.extractMediaFromSegments,
            MAX_MEDIA_COUNT: inboundMedia.MAX_MEDIA_COUNT,
            getWechatBot: inboundRuntime.getWechatBot,
            getBot: inboundRuntime.getBot,
            transcribeIncomingVoiceSegments: inboundMedia.transcribeIncomingVoiceSegments,
            isSessionAllowedInCurrentMode: inboundMessages.isSessionAllowedInCurrentMode,
            fetchOneBotAvBuffer: inboundMedia.fetchOneBotAvBuffer,
            detectAudioFormat: inboundMedia.detectAudioFormat,
            log: inboundRuntime.log,
        },
        message: {
            segmentsToText: inboundMessages.segmentsToText,
            isQuoteTargetSelf: inboundMessages.isQuoteTargetSelf,
            MAX_MEDIA_COUNT: inboundMedia.MAX_MEDIA_COUNT,
            rememberGroupMemberCard: inboundMessages.rememberGroupMemberCard ?? null,
            sanitizeDisplayName: inboundMessages.sanitizeDisplayName,
            messageMediaStore: inboundMedia.messageMediaStore,
            MAX_MEDIA_STORE_PER_KEY: inboundMedia.MAX_MEDIA_STORE_PER_KEY,
        },
        control: {
            startOrder,
            ncmTogether: inboundKnowledge.ncmTogether,
            log: inboundRuntime.log,
            getSocialV2State: inboundWake.getSocialV2State,
            readRoleState: inboundRoles.readRoleState,
            pending: bindings.pending,
            handlePendingAnswer: inboundDelivery.handlePendingAnswer,
            appendActivity: inboundRuntime.appendActivity,
            sendToQQ: inboundDelivery.sendToQQ,
        },
    }, { reserve, waitForTurn, stateDir: inboundRuntime.STATE_DIR, muted: inboundMessages.isGroupMutedNow });
    return { recallIncoming, isClear, preprocessIncomingMessage };
}
function wireLegacy(sources) {
    const { inboundRuntime, inboundSocial, inboundRoles, inboundDelivery, inboundMessages, inboundKnowledge, bindings, inboundSessions, inboundMedia, inboundWake, } = sources;
    return assembleAdminHandlers({
        commands: {
            log: inboundRuntime.log,
            getState: inboundRuntime.getState,
            getApi: inboundRuntime.getApi,
            getSocial: inboundSocial.getSocial,
            getSocialV2: inboundSocial.getSocialV2,
            readRoleState: inboundRoles.readRoleState,
            resolveSessionRole: inboundRoles.resolveSessionRole,
            sendToQQ: inboundDelivery.sendToQQ,
            allowed: inboundMessages.allowed,
            sanitizeRoleName: inboundRoles.sanitizeRoleName,
            writeRoleState: inboundRoles.writeRoleState,
            ROOT: inboundRuntime.ROOT,
            agyDailySchedule: inboundKnowledge.agyDailySchedule,
            handleAdminModelCommand: bindings.handleAdminModelCommand ?? null,
        },
        activeSession: {
            bumpSessionEpoch: inboundSessions.bumpSessionEpoch,
            modelAppliedSessions: inboundSessions.modelAppliedSessions,
            reverse: inboundSessions.reverse,
            forgetDeliveryCursor: inboundDelivery.forgetDeliveryCursor,
            collectors: inboundSessions.collectors,
            sendToolSucceededSessions: inboundSessions.sendToolSucceededSessions,
            pendingSendToolCalls: inboundSessions.pendingSendToolCalls,
            v2TurnStartAt: inboundSessions.v2TurnStartAt,
            turnLeaseNoted: inboundSessions.turnLeaseNoted,
            toolCallNames: inboundSessions.toolCallNames,
            pending: bindings.pending,
            cancelPendingEntry: inboundDelivery.cancelPendingEntry,
            queued: inboundDelivery.queued,
            queuedHintAt: inboundDelivery.queuedHintAt,
            sessionPromises: inboundSessions.sessionPromises,
            drainPromptQueue: inboundDelivery.drainPromptQueue,
        },
        conversation: {
            messageMediaStore: inboundMedia.messageMediaStore,
            slangWindows: inboundSocial.slangWindows,
            slangExtractionCooldowns: inboundSocial.slangExtractionCooldowns,
            slangSubmitTimes: inboundSocial.slangSubmitTimes,
            cancelSocialTimers: inboundSocial.cancelSocialTimers,
            clearSocialV2Timers: inboundWake.clearSocialV2Timers,
            disarmPendingWakeLease: inboundWake.disarmPendingWakeLease,
            selfRefShownSessions: inboundSessions.selfRefShownSessions,
            pendingWakeKeys: inboundSessions.pendingWakeKeys,
            wakeConfigUpdatedKeys: inboundSessions.wakeConfigUpdatedKeys,
            markReadCalledKeys: inboundSessions.markReadCalledKeys,
            wakeConfigMissCount: inboundSessions.wakeConfigMissCount,
            forgetAgentToken: inboundDelivery.forgetAgentToken,
            ownerContext: inboundMessages.ownerContext ?? null,
            seenForwardIds: inboundMedia.seenForwardIds,
            sessionRegistry: inboundSessions.sessionRegistry ?? null,
            saveSocialV2State: inboundWake.saveSocialV2State,
            saveState: inboundDelivery.saveState,
        },
        shutdown: {
            withTimeout: inboundDelivery.withTimeout,
            DSH_CONTROL_TIMEOUT_MS: inboundRuntime.DSH_CONTROL_TIMEOUT_MS,
            log: inboundRuntime.log,
            sendToQQ: inboundDelivery.sendToQQ,
        },
        legacy: {
            ownerContext: inboundMessages.ownerContext ?? null,
            isGroupMutedNow: inboundMessages.isGroupMutedNow,
            log: inboundRuntime.log,
            getCurrentMode: inboundRuntime.getCurrentMode,
            getSelfUserId: inboundRuntime.getSelfUserId,
            hasAtAllWithoutExplicitSelf: inboundMessages.hasAtAllWithoutExplicitSelf,
            SILENT_MARKER: inboundDelivery.SILENT_MARKER,
            DIRECTION_HINT: inboundDelivery.DIRECTION_HINT,
            SPACE_SPLIT_HINT: inboundDelivery.SPACE_SPLIT_HINT,
            getDshReady: inboundRuntime.getDshReady,
            sendToQQ: inboundDelivery.sendToQQ,
            feedSlangWindow: inboundSocial.feedSlangWindow,
            sanitizeDisplayName: inboundMessages.sanitizeDisplayName,
            currentRoleHint: inboundRoles.currentRoleHint,
            sanitizeUntrustedText: inboundMessages.sanitizeUntrustedText,
            mediaHintFor: inboundMedia.mediaHintFor,
            appendActivity: inboundRuntime.appendActivity,
            isSocialEnabled: inboundSocial.isSocialEnabled,
            appendRecentMessage: inboundSocial.appendRecentMessage,
            socialState: inboundSocial.socialState,
            appendSummary: inboundSocial.appendSummary,
            triggerActiveDurationExit: inboundSocial.triggerActiveDurationExit,
            scheduleSocialReply: inboundSocial.scheduleSocialReply,
            isDirectAddress: inboundSocial.isDirectAddress,
            enterActive: inboundSocial.enterActive,
            buildContextBlock: inboundSocial.buildContextBlock,
            deliverPrompt: inboundDelivery.deliverPrompt,
            sendQueueHintOnce: inboundDelivery.sendQueueHintOnce,
        },
        poke: {
            rejectPoke: createPokeFilter(inboundRuntime.STATE_DIR, inboundMessages.isGroupMutedNow ?? (() => true), inboundDelivery.sendToQQ),
            getSocialV2State: inboundWake.getSocialV2State,
            isOwnerUser: inboundMessages.isOwnerUser ?? null,
            getCurrentMode: inboundRuntime.getCurrentMode,
            saveSocialV2State: inboundWake.saveSocialV2State,
            getSocialV2: inboundSocial.getSocialV2,
            appendActivity: inboundRuntime.appendActivity,
            ignoredSender: inboundMessages.ignoredSender,
            convKey: inboundMessages.convKey,
            modeAllowed: inboundMessages.modeAllowed,
            resolveGroupMemberName: inboundMessages.resolveGroupMemberName,
            appendSocialV2Poke: inboundWake.appendSocialV2Poke,
            isPokeBlockedByOverride: inboundWake.isPokeBlockedByOverride,
            scheduleWakeV2: inboundWake.scheduleWakeV2,
        },
    });
}
function wireSocial(sources, isClear) {
    const { inboundWake, inboundMessages, inboundRuntime, inboundSocial, inboundMedia, inboundKnowledge, inboundDelivery, } = sources;
    const prepareDirectReply = createDirectReply({
        saveSocialV2State: inboundWake.saveSocialV2State,
        sendToQQ: inboundDelivery.sendToQQ,
        recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
        readThroughSeqV2: inboundWake.readThroughSeqV2,
        acknowledgeMessagesV2: inboundWake.acknowledgeMessagesV2,
        lastSendSucceeded: inboundDelivery.lastSendSucceeded,
    });
    return {
        record: {
            getSocialV2State: inboundWake.getSocialV2State,
            ownerContext: inboundMessages.ownerContext ?? null,
            isGroupMutedNow: inboundMessages.isGroupMutedNow,
            resolveSessionWakeOverrideV2: inboundWake.resolveSessionWakeOverrideV2,
            log: inboundRuntime.log,
            saveSocialV2State: inboundWake.saveSocialV2State,
            STATE_DIR: inboundRuntime.STATE_DIR ?? '',
            feedSlangWindow: inboundSocial.feedSlangWindow,
            sanitizeDisplayName: inboundMessages.sanitizeDisplayName,
            appendActivity: inboundRuntime.appendActivity,
            scheduleWakeV2: inboundWake.scheduleWakeV2,
            appendSocialV2Message: inboundWake.appendSocialV2Message,
        },
        state: {
            getSocialV2State: inboundWake.getSocialV2State,
            resolveSessionWakeOverrideV2: inboundWake.resolveSessionWakeOverrideV2,
            log: inboundRuntime.log,
        },
        video: {
            extensionManager: inboundKnowledge.extensionManager,
            STATE_DIR: inboundRuntime.STATE_DIR ?? '',
            ROOT: inboundRuntime.ROOT,
            appendActivity: inboundRuntime.appendActivity,
            getWhaleWechatAdapter: inboundRuntime.getWhaleWechatAdapter ?? null,
            sendExtractedVideoV2: inboundMedia.sendExtractedVideoV2 ?? null,
            socialVideoFetchFn: inboundMedia.socialVideoFetchFn ?? null,
            socialVideoLookupFn: inboundMedia.socialVideoLookupFn ?? null,
            publicVideoResolver: inboundMedia.publicVideoResolver,
            prepareDirectReply,
        },
        idiom: {
            extensionManager: inboundKnowledge.extensionManager,
            saveSocialV2State: inboundWake.saveSocialV2State,
            pendingIdiomByKey: inboundKnowledge.pendingIdiomByKey,
            appendActivity: inboundRuntime.appendActivity,
            scheduleWakeV2: inboundWake.scheduleWakeV2,
            idiomHistoryStore: inboundKnowledge.idiomHistoryStore,
            prepareDirectReply,
        },
        facts: {
            extensionManager: inboundKnowledge.extensionManager,
            log: inboundRuntime.log,
            messageMediaStore: inboundMedia.messageMediaStore,
            saveSocialV2State: inboundWake.saveSocialV2State,
            sendToQQ: inboundDelivery.sendToQQ,
            appendActivity: inboundRuntime.appendActivity,
            factCheckStore: inboundKnowledge.factCheckStore,
            recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
            readThroughSeqV2: inboundWake.readThroughSeqV2,
            acknowledgeMessagesV2: inboundWake.acknowledgeMessagesV2,
            lastSendSucceeded: inboundDelivery.lastSendSucceeded,
            withTimeout: inboundDelivery.withTimeout,
            MAX_MEDIA_COUNT: inboundMedia.MAX_MEDIA_COUNT,
            resolveReplyInfo: inboundMessages.resolveReplyInfo,
            factCheckAutoCooldown: inboundKnowledge.factCheckAutoCooldown,
            pendingFactCheckByKey: inboundKnowledge.pendingFactCheckByKey,
            scheduleWakeV2: inboundWake.scheduleWakeV2,
            pendingFactCheckPrevCooldown: inboundKnowledge.pendingFactCheckPrevCooldown,
        },
        repeat: {
            isGroupMutedNow: inboundMessages.isGroupMutedNow,
            log: inboundRuntime.log,
            hasAtAllWithoutExplicitSelf: inboundMessages.hasAtAllWithoutExplicitSelf,
            sendToQQ: inboundDelivery.sendToQQ,
            appendActivity: inboundRuntime.appendActivity,
            repeatChain: inboundKnowledge.repeatChain,
            recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
            recordExtensionHistoryV2: inboundDelivery.recordExtensionHistoryV2 ?? null,
        },
        wake: {
            log: inboundRuntime.log,
            semanticAux: inboundKnowledge.semanticAux,
            saveSocialV2State: inboundWake.saveSocialV2State,
            getSelfUserId: inboundRuntime.getSelfUserId,
            hasAtAllWithoutExplicitSelf: inboundMessages.hasAtAllWithoutExplicitSelf,
            evaluateWakeTriggerV2: inboundWake.evaluateWakeTriggerV2,
            appendActivity: inboundRuntime.appendActivity,
            scheduleWakeV2: inboundWake.scheduleWakeV2,
            getSelfDisplayName: inboundRuntime.getSelfDisplayName,
            botLoopGuard: inboundMessages.botLoopGuard ?? createBotLoopGuard(),
            silenceJudge: inboundKnowledge.silenceJudge,
            isDirectedWakeReason: inboundWake.isDirectedWakeReason,
            warmIncomingMediaForWake: inboundMedia.warmIncomingMediaForWake ?? null,
            extendPendingMessageMergeV2: inboundWake.extendPendingMessageMergeV2,
            isClear,
        },
    };
}
export function createRuntime(sources, startOrder) {
    const { inboundRuntime, inboundMessages, inboundWake, inboundKnowledge, inboundDelivery, inboundSocial, inboundRoles, bindings, } = sources;
    const { recallIncoming, isClear, preprocessIncomingMessage } = createIntake(sources, startOrder);
    const { handleAdminSlashCommand, routeNonV2IncomingMessage, handlePokeNoticeImpl } = wireLegacy(sources);
    const runTabletop = createTabletopStage({
        trpgStore: inboundKnowledge.trpgStore,
        extensionManager: inboundKnowledge.extensionManager,
        sanitizeDisplayName: inboundMessages.sanitizeDisplayName,
        getBot: inboundRuntime.getBot,
        convKey: inboundMessages.convKey,
        sendToQQ: inboundDelivery.sendToQQ,
        recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
        getSelfDisplayName: inboundRuntime.getSelfDisplayName,
        appendActivity: inboundRuntime.appendActivity,
        isGroupMutedNow: inboundMessages.isGroupMutedNow,
        appendSocialV2Message: inboundWake.appendSocialV2Message,
        lastSendSucceeded: inboundDelivery.lastSendSucceeded,
        getSocialV2State: inboundWake.getSocialV2State,
        saveSocialV2State: inboundWake.saveSocialV2State,
        scheduleWakeV2: inboundWake.scheduleWakeV2,
    });
    const runExtensions = createIncomingExtensions({
        getSelfUserId: inboundRuntime.getSelfUserId,
        getCurrentMode: inboundRuntime.getCurrentMode,
        getSocialV2State: inboundWake.getSocialV2State,
        sanitizeDisplayName: inboundMessages.sanitizeDisplayName,
        wechatHealth: inboundRuntime.wechatHealth,
        getSelfDisplayName: inboundRuntime.getSelfDisplayName,
        extensionManager: inboundKnowledge.extensionManager,
        redactSensitiveText: inboundMessages.redactSensitiveText ?? null,
        recordExtensionHistoryV2: inboundDelivery.recordExtensionHistoryV2 ?? null,
        sqliteMemory: inboundKnowledge.sqliteMemory,
        ownerContext: inboundMessages.ownerContext ?? null,
        recordSentMessagesV2: inboundDelivery.recordSentMessagesV2,
        saveSocialV2State: inboundWake.saveSocialV2State,
        sendToQQ: inboundDelivery.sendToQQ,
        appendActivity: inboundRuntime.appendActivity,
        log: inboundRuntime.log,
    });
    const handlePriorityCommands = createPriorityCommands({
        remoteTaskRunner: bindings.remoteTaskRunner,
        joinRequestManager: bindings.joinRequestManager,
        handleAdminSlashCommand,
    });
    return {
        receiver: {
            ownerControl: bindOwnerControl(sources),
            getBot: inboundRuntime.getBot,
            getSelfUserId: inboundRuntime.getSelfUserId,
            convKey: inboundMessages.convKey,
            resolveSessionWakeOverrideV2: inboundWake.resolveSessionWakeOverrideV2,
            getCfg: inboundRuntime.getCfg,
            preprocessIncomingMessage,
            recallIncoming,
            handleAdminSlashCommand,
            routeNonV2IncomingMessage,
            handlePokeNoticeImpl,
        },
        dispatch: {
            warmSelfGroupCard: inboundMessages.warmSelfGroupCard ?? null,
            getSelfUserId: inboundRuntime.getSelfUserId,
            handlePriorityCommands,
            extensionManager: inboundKnowledge.extensionManager,
            ownerContext: inboundMessages.ownerContext ?? null,
            sqliteMemory: inboundKnowledge.sqliteMemory,
            sendToQQ: inboundDelivery.sendToQQ,
            appendActivity: inboundRuntime.appendActivity,
            STATE_DIR: inboundRuntime.STATE_DIR ?? '',
            log: inboundRuntime.log,
            idiomAdmin: {
                getSelfUserId: inboundRuntime.getSelfUserId,
                ROOT: inboundRuntime.ROOT,
                sendToQQ: inboundDelivery.sendToQQ,
                readConfigObject: inboundRoles.readConfigObject ?? null,
                atomicWriteJson: inboundRoles.atomicWriteJson ?? null,
            },
            conversation: {
                runExtensions,
                getCurrentMode: inboundRuntime.getCurrentMode,
                getSocialV2: inboundSocial.getSocialV2,
                runTabletop,
                routeNonV2IncomingMessage,
                getSelfUserId: inboundRuntime.getSelfUserId,
                log: inboundRuntime.log,
                social: wireSocial(sources, isClear),
            },
        },
    };
}
