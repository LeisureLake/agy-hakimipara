import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard, sanitizeInterceptPreview, notifyInterceptedReply } from '../v5/reply-output-guard.js';
import { createContactCache } from './v5-contacts-cache.js';
import { createContactRefresh, createDismissalControls } from './v5-contacts-refresh.js';
import { createSessionDisplay } from './v5-contacts-display.js';
import { createSessionLifecycle } from './v5-contacts-lifecycle.js';
import { createTransportHealth, createWechatDispatch } from './v5-contacts-transport.js';
function normalizeOptions(services) {
    const { ROOT, CODE_ROOT, STATE_DIR, CONTACTS_CACHE_FILE, WECHAT_ID_MAP_FILE, DSH_CONTROL_TIMEOUT_MS, BOUND_SESSION_ID_RE, } = services.contactPaths;
    const { getCfg, getState, getApi, getBot, getWechatBot, getWechatLauncher, getWhaleWechatAdapter = () => null, getConsoleServerRef, getCurrentMode, getDshPresetIds, getSessionEpoch, getModelSelectionEpoch, getSocialV2, } = services.contactRuntime;
    const { sqliteMemory, reverse, sessionPromises, modelAppliedSessions, sessionTransportMap, qqEntityIds, wechatEntityIds, wechatHealth, onebotHealth, memContactsCache, } = services.contactState;
    const { readJsonSafe, atomicWriteJson, withTimeout, encodeSelfKey, modePreset, sessionPolicy, isSessionAllowedInCurrentMode, isCurrentSession, retireSession, saveState, hasKnownTokenFragment, redactSensitiveText = null, shouldAuditKey, } = services.contactPolicy;
    const { sendToQQ, handleIncoming, resolveOwnerWechatUid = () => '', onWechatConnected = null, sleep, appendActivity, log, } = services.contactHandlers;
    return {
        ROOT,
        CODE_ROOT,
        STATE_DIR,
        CONTACTS_CACHE_FILE,
        WECHAT_ID_MAP_FILE,
        DSH_CONTROL_TIMEOUT_MS,
        BOUND_SESSION_ID_RE,
        getCfg,
        getState,
        getApi,
        getBot,
        getWechatBot,
        getWechatLauncher,
        getWhaleWechatAdapter,
        getConsoleServerRef,
        getCurrentMode,
        getDshPresetIds,
        getSessionEpoch,
        getModelSelectionEpoch,
        getSocialV2,
        sqliteMemory,
        reverse,
        sessionPromises,
        modelAppliedSessions,
        sessionTransportMap,
        qqEntityIds,
        wechatEntityIds,
        wechatHealth,
        onebotHealth,
        memContactsCache,
        readJsonSafe,
        atomicWriteJson,
        withTimeout,
        encodeSelfKey,
        modePreset,
        sessionPolicy,
        isSessionAllowedInCurrentMode,
        isCurrentSession,
        retireSession,
        saveState,
        hasKnownTokenFragment,
        redactSensitiveText,
        shouldAuditKey,
        sendToQQ,
        handleIncoming,
        resolveOwnerWechatUid,
        onWechatConnected,
        sleep,
        appendActivity,
        log,
    };
}
export function createContactsAndSessionRunner(options) {
    return assembleContactsAndSessionRunner({
        contactPaths: options,
        contactRuntime: options,
        contactState: options,
        contactPolicy: options,
        contactHandlers: options,
    });
}
export function assembleContactsAndSessionRunner(services) {
    const input = normalizeOptions(services);
    const { getCfg, shouldAuditKey, hasKnownTokenFragment, redactSensitiveText, log, appendActivity, sendToQQ } = input;
    const auditInterceptCooldowns = new Map();
    const { resolveSessionPlatform, isWechatKey, getBotForKey, resolveWechatLauncherConfig, wechatHealthSnapshot, noteUpstreamPacket, noteReceiveHealth, } = createTransportHealth(input);
    const cache = createContactCache(input);
    const { seedWechatEntityIdsFromIdMap, persistContactsCacheSnapshot, getContactsCacheControls, setContactsCachePaused, friendsListChanged, applyContactsSnapshotImpl, seedContactsCacheFromDiskImpl, } = cache;
    const { dismissFriendProfile, undismissFriendProfile } = createDismissalControls(input, cache);
    const { getMemContactsCached, ensureMissingGroupNames } = createContactRefresh(input, cache);
    const { resolveSessionDisplayMetaImpl, buildLiveSessionDisplayPayloadImpl, getBiliShareCandidates } = createSessionDisplay(input, cache, resolveSessionPlatform);
    const { ensureChatModel, ensureSession } = createSessionLifecycle(input);
    const { attachWechatBotDispatch } = createWechatDispatch(input);
    async function auditAndSend(key, textContent) {
        const cfg = getCfg();
        const shouldAudit = shouldAuditKey(key);
        const hasKnownToken = hasKnownTokenFragment(textContent);
        const guardRes = evaluateReplyGuard(textContent, { shouldAudit, hasKnownTokenFragment });
        if (!guardRes.allowed || (shouldAudit && (SENSITIVE_RE.test(textContent) || hasKnownToken))) {
            const blockReason = guardRes.reason || `疑似包含敏感信息${hasKnownToken ? '（含会话令牌）' : ''}`;
            const safePrev = sanitizeInterceptPreview(textContent, {
                redactSensitiveText,
                hasKnownTokenFragment,
            });
            log(`⚠️ 回复被安全策略拦截 (${key})，${blockReason}`);
            appendActivity(`${key} agent 回复被拦截（${blockReason}）${safePrev ? `｜摘要：${safePrev}` : ''}`);
            await notifyInterceptedReply({
                key,
                rawText: textContent,
                reason: blockReason,
                cfg: {
                    ...(cfg.ownerQQ != null ? { ownerQQ: cfg.ownerQQ } : {}),
                    ...(cfg.security ? { security: cfg.security } : {}),
                },
                sendToQQ,
                redactSensitiveText,
                hasKnownTokenFragment,
                cooldownMap: auditInterceptCooldowns,
                sendSessionNotice: true,
                log,
            });
            return false;
        }
        await sendToQQ(key, textContent, { ai: true });
        return true;
    }
    return {
        resolveSessionPlatform,
        isWechatKey,
        getBotForKey,
        resolveWechatLauncherConfig,
        wechatHealthSnapshot,
        noteUpstreamPacket,
        noteReceiveHealth,
        seedWechatEntityIdsFromIdMap,
        persistContactsCacheSnapshot,
        getContactsCacheControls,
        setContactsCachePaused,
        friendsListChanged,
        applyContactsSnapshotImpl,
        seedContactsCacheFromDiskImpl,
        dismissFriendProfile,
        undismissFriendProfile,
        getMemContactsCached,
        ensureMissingGroupNames,
        resolveSessionDisplayMetaImpl,
        buildLiveSessionDisplayPayloadImpl,
        getBiliShareCandidates,
        auditAndSend,
        ensureChatModel,
        ensureSession,
        attachWechatBotDispatch,
    };
}
