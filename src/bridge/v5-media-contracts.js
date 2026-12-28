import { sessionSendConfig } from '../send-limits.js';
import { checkImageRateLimit } from '../image-send-limits.js';
import { recordSmartChimeReply } from '../group-enhancements.js';
import { executeOneBotPoke, resolveGroupPokeTargetUid } from '../onebot-client.js';
import { compressImageForSticker } from '../media-normalize.js';
import { resolveAudioProcessing } from '../send-voice-lib.js';
export function messageOf(error) {
    return error && typeof error === 'object' && 'message' in error ? (error.message ?? error) : error;
}
export function errorProperties(e) {
    return e && typeof e === 'object' ? e : {};
}
function voiceDeliveryPorts(input) {
    const { voiceCfg, resolveVoicePathForV2, voiceBudgetCheck, voiceBudgetCommit, sendVoiceV2, } = input;
    return {
        voiceCfg,
        resolveVoicePathForV2,
        voiceBudgetCheck,
        voiceBudgetCommit,
        sendVoiceV2,
    };
}
export function resolveMediaPorts(services) {
    const { ROOT, CODE_ROOT, STATE_DIR, MAX_MEDIA_BYTES, MAX_MEDIA_PIXELS, MEDIA_FETCH_ALLOW_PORTS, cfg, api, isAgyBackend, sqliteMemory, botPermissions, refImageStore, sessionRegistry = null, } = services.mediaHost;
    const { markReadCalledKeys, sendToolSucceededSessions, slangResearchingIds, activeSendChainStore, getBot, getBotForKey, getState, getDshReady, } = services.mediaSessions;
    const { getStickerEntries, setStickerEntries, getSlangEntries, getSelfDisplayName, getSelfUserId = () => '', } = services.libraryState;
    const { getSocialV2State, saveSocialV2State, isOwnerQqSessionKey, isOwnerChatSessionKey = isOwnerQqSessionKey, onOwnerPrivateSentV2, onOwnerRawSleepTagV2, } = services.ownerMessaging;
    const { redactKnownTokensOnly, shouldAuditKey, hasKnownTokenFragment, isSleepingConfigV2, preSleepWaitBlockedV2, onManualWebImageSent = null, acknowledgeMessagesV2, ensureWakeableV2, cancelReplyCheckV2, } = services.mediaGuard;
    const { sendMessagesV2, recordSentMessagesV2, captureSendGuard, assertGroupMember = null, v2ToolEnabled = null, getStickerImageData, readStickerImageBuffer, saveStickerStoreSafe, sendChainKey, sendChainFor, rememberSendChain, } = services.sendActions;
    const { resolveSessionRole, canonicalV2Key, ensureSlangLearnerSession, waitLearnerTurn, saveSlangStore, invalidateSlangLearnerSession, ownerContext = null, randInt, appendActivity, log, } = services.slangLearning;
    return {
        ROOT,
        CODE_ROOT,
        STATE_DIR,
        MAX_MEDIA_BYTES,
        MAX_MEDIA_PIXELS,
        MEDIA_FETCH_ALLOW_PORTS,
        cfg,
        api,
        isAgyBackend,
        sqliteMemory,
        botPermissions,
        refImageStore,
        markReadCalledKeys,
        sendToolSucceededSessions,
        slangResearchingIds,
        activeSendChainStore,
        getBot,
        getBotForKey,
        getState,
        getDshReady,
        getStickerEntries,
        setStickerEntries,
        getSlangEntries,
        getSelfDisplayName,
        getSelfUserId,
        getSocialV2State,
        saveSocialV2State,
        isOwnerQqSessionKey,
        isOwnerChatSessionKey,
        onOwnerPrivateSentV2,
        onOwnerRawSleepTagV2,
        ...voiceDeliveryPorts(services.voiceDelivery),
        redactKnownTokensOnly,
        shouldAuditKey,
        hasKnownTokenFragment,
        isSleepingConfigV2,
        preSleepWaitBlockedV2,
        onManualWebImageSent,
        acknowledgeMessagesV2,
        ensureWakeableV2,
        cancelReplyCheckV2,
        sendMessagesV2,
        recordSentMessagesV2,
        captureSendGuard,
        assertGroupMember,
        v2ToolEnabled,
        getStickerImageData,
        readStickerImageBuffer,
        saveStickerStoreSafe,
        sendChainKey,
        sendChainFor,
        rememberSendChain,
        resolveSessionRole,
        canonicalV2Key,
        ensureSlangLearnerSession,
        waitLearnerTurn,
        saveSlangStore,
        invalidateSlangLearnerSession,
        ownerContext,
        randInt,
        appendActivity,
        log,
        sessionRegistry,
    };
}
