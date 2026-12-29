import { createLearnerPrompt } from './whale-learner.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { truncateText } from '../md-to-plain.js';
import { createWhaleBridgeLauncher } from '../whale-bridge-launcher.js';
import { HEARTBEAT_ONLINE_TTL_MS, LOOPBACK_VISION_GRACE_MS, MAX_SEEN_MSG_IDS, WhaleWeChatIdStore, formatEndpointUrl, normalizeWhaleWebhookConfig, timingSafeTokenMatch, } from '../whale/id-store-and-config.js';
import { createWhaleOutboxAndTransport } from '../whale/outbox-and-transport.js';
import { tryHandleWhaleOwnerAdminCommand } from '../whale/extension-and-admin-dispatch.js';
import { isRawWxidLike, mergeWhaleSyncedContactsIntoHost, primaryWechatSelfName, } from '../whale/parity-helpers.js';
function createContactWriter(idStore, mergeSyncedWechatContactsIntoHost, log, runtimeState) {
    let contactsFlushTimer = null;
    function flushPendingContactsSync(forceFlush = false) {
        const hadPending = Boolean(contactsFlushTimer);
        if (contactsFlushTimer) {
            clearTimeout(contactsFlushTimer);
            contactsFlushTimer = null;
        }
        if (hadPending || forceFlush) {
            idStore.flush();
        }
        mergeSyncedWechatContactsIntoHost();
    }
    function scheduleContactsFlush(delayMs = 250) {
        if (contactsFlushTimer)
            return;
        contactsFlushTimer = setTimeout(() => {
            contactsFlushTimer = null;
            try {
                idStore.flush();
                mergeSyncedWechatContactsIntoHost();
            }
            catch (flushErr) {
                log(`[whale-wechat] 通讯录异步刷盘异常: ${flushErr instanceof Error ? flushErr.message : flushErr}`);
            }
        }, delayMs);
        contactsFlushTimer.unref?.();
    }
    function requestContactsRefresh() {
        const reqId = `refresh_${Date.now().toString(36)}`;
        runtimeState.pendingContactsRefresh = { id: reqId, requestedAt: Date.now() };
        return runtimeState.pendingContactsRefresh;
    }
    return { scheduleContactsFlush, flushPendingContactsSync, requestContactsRefresh };
}
function createGatewayState(services) {
    const { stateDir, getCfg, rememberProtectedCredential } = services;
    const idMapFile = path.join(stateDir, 'wechat-id-map.json');
    const idStore = new WhaleWeChatIdStore(idMapFile);
    const seenMsgIds = new Map();
    const inflightMsgIds = new Set();
    const whaleForwardStore = new Map();
    const visionRateTimestamps = [];
    const runtimeState = {
        lastHeartbeatAt: 0,
        lastMessageAt: 0,
        lastContactsSyncAt: 0,
        wechatPid: 0,
        windowMode: '',
        bridgeKind: '',
        account: '',
        accountOk: null,
        accountWhy: '',
        local: null,
        totalInbound: 0,
        totalReplied: 0,
        totalStickersSent: 0,
        totalPatsSent: 0,
        totalFilesSent: 0,
        pendingContactsRefresh: null,
        dedicatedServerListening: false,
        dedicatedServerPort: 0,
        dedicatedServerHost: '',
        dedicatedServerError: '',
    };
    function readWhaleConfig() {
        const cfg = getCfg() || {};
        const norm = normalizeWhaleWebhookConfig(cfg.wechat?.whaleWebhook);
        if (norm.inboundToken && norm.inboundToken.length >= 12) {
            rememberProtectedCredential(norm.inboundToken);
        }
        return norm;
    }
    function resolveKnownOwnerWxids() {
        const cfg = getCfg() || {};
        const raw = String(cfg.wechat?.ownerWechatId || '').trim();
        if (!raw)
            return [];
        const out = new Set();
        if (/^\d+$/.test(raw)) {
            const rec = idStore.getByNumericId(Number(raw));
            if (rec?.wxid)
                out.add(rec.wxid);
        }
        else {
            out.add(raw);
            for (const f of idStore.listFriends()) {
                if (f.rawId === raw || f.nickname === raw || f.remark === raw) {
                    if (f.wxid)
                        out.add(f.wxid);
                }
            }
        }
        return [...out];
    }
    function resolveActivePort(consolePort = 3120) {
        const wCfg = readWhaleConfig();
        if (wCfg.dedicatedPort >= 1024 && runtimeState.dedicatedServerListening) {
            return wCfg.dedicatedPort;
        }
        return Number(consolePort) || Number(getCfg()?.consolePort) || 3120;
    }
    function resolveActiveLocalWebhookUrl(consolePort = 3120) {
        const loopbackHost = ['127', '0', '0', '1'].join('.');
        return formatEndpointUrl(loopbackHost, resolveActivePort(consolePort), '/webhook/wechat');
    }
    return {
        readWhaleConfig,
        resolveKnownOwnerWxids,
        resolveActiveLocalWebhookUrl,
        runtimeState,
        idStore,
        whaleForwardStore,
        seenMsgIds,
        inflightMsgIds,
        visionRateTimestamps,
        resolveActivePort,
    };
}
function createGatewaySession(services) {
    const { stateDir, readWhaleConfig, getCfg, resolveKnownOwnerWxids, resolveActiveLocalWebhookUrl, redactKnownTokensOnly, launcherSearchDirs, launcherSystemScan, launcherSpawnImpl, log, runtimeState, } = services;
    const launcher = createWhaleBridgeLauncher({
        stateDir,
        getWhaleConfig: readWhaleConfig,
        getWechatConfig: () => getCfg()?.wechat || {},
        getOwnerWxids: resolveKnownOwnerWxids,
        getBotEndpointUrl: ({ consolePort }) => resolveActiveLocalWebhookUrl(consolePort),
        redactText: redactKnownTokensOnly,
        extraSearchDirs: launcherSearchDirs,
        includeSystemScan: launcherSystemScan,
        ...(launcherSpawnImpl ? { spawnImpl: launcherSpawnImpl } : {}),
        log,
    });
    function isOnline(nowMs = Date.now()) {
        return runtimeState.lastHeartbeatAt > 0 && nowMs - runtimeState.lastHeartbeatAt < HEARTBEAT_ONLINE_TTL_MS;
    }
    function extractSuppliedToken(req, urlObj) {
        const botTok = String(req?.headers?.['x-bot-token'] ?? '').trim();
        if (botTok)
            return botTok;
        const auth = String(req?.headers?.authorization ?? '').trim();
        if (/^Bearer\s+/i.test(auth))
            return auth.replace(/^Bearer\s+/i, '').trim();
        return String(urlObj?.searchParams?.get('token') ?? '').trim();
    }
    function verifyAuth(req, urlObj, { allowRecentLoopbackSession = false, isLoopback = false } = {}) {
        const wCfg = readWhaleConfig();
        if (!wCfg.enabled) {
            return {
                ok: false,
                disabled: true,
                status: 503,
                error: 'Whale 微信 4.x 兼容网关尚未开启',
                config: wCfg,
            };
        }
        if (!wCfg.inboundToken || wCfg.inboundToken.length < 12) {
            return {
                ok: false,
                status: 503,
                error: 'Whale 微信 4.x 兼容网关尚未配置有效的 inboundToken（至少 12 位）',
                config: wCfg,
            };
        }
        const supplied = extractSuppliedToken(req, urlObj);
        if (supplied) {
            if (!timingSafeTokenMatch(supplied, wCfg.inboundToken)) {
                return { ok: false, status: 401, error: '未授权：桥接令牌（x-bot-token）不匹配', config: wCfg };
            }
            return { ok: true, config: wCfg };
        }
        if (allowRecentLoopbackSession &&
            isLoopback &&
            runtimeState.lastHeartbeatAt > 0 &&
            Date.now() - runtimeState.lastHeartbeatAt < LOOPBACK_VISION_GRACE_MS) {
            return { ok: true, config: wCfg, viaLoopbackSession: true };
        }
        return { ok: false, status: 401, error: '未授权：缺少 x-bot-token 请求头', config: wCfg };
    }
    return { launcher, isOnline, verifyAuth };
}
function createHistory(services) {
    const { getCfg, getSocialV2State, idStore, saveSocialV2State, sqliteMemory } = services;
    function recordConversationHistory({ sessionKey, isGroup, groupNumId, senderNumId, senderName, text, isOwner, isDirectToBot, isSelf = false, messageId = '', quotedMessageId = '', media = [], forwardIds = [], articleMarkdown = '', }) {
        const cfg = getCfg() || {};
        const now = Date.now();
        const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
        let entry;
        const historyName = isSelf ? primaryWechatSelfName(cfg.wechat?.selfName) || '我' : senderName;
        const rawFull = String(text ?? '');
        const userId = String(senderNumId || '');
        const st = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
        if (st) {
            if (!isSelf) {
                st.lastUnreadSeq = (Number(st.lastUnreadSeq) || 0) + 1;
                st.lastIncomingAt = now;
            }
            else {
                st.lastAiReplyAt = now;
            }
            if (!Array.isArray(st.recentMessages))
                st.recentMessages = [];
            const cleanMid = String(messageId || '').trim();
            const shortText = truncateText(rawFull, 240);
            entry = {
                seq: st.lastUnreadSeq || 1,
                ...(cleanMid ? { messageId: cleanMid } : {}),
                ...(quotedMessageId ? { quotedMessageId: String(quotedMessageId).trim() } : {}),
                ...(rawFull.length > 200 ? { fullText: rawFull.slice(0, 8000), fullChars: rawFull.length } : {}),
                ...(articleMarkdown ? { articleMarkdown: String(articleMarkdown).slice(0, 8000) } : {}),
                ...(Array.isArray(media) && media.length ? { media, hasMedia: true } : {}),
                ...(Array.isArray(forwardIds) && forwardIds.length ? { forwardIds, hasForward: true } : {}),
                sender: historyName,
                ...(isGroup && !isSelf && !isRawWxidLike(senderName, idStore.getByNumericId(senderNumId)?.key)
                    ? { senderNamePublic: true }
                    : {}),
                userId,
                text: shortText,
                plain: shortText,
                isOwner: Boolean(isOwner && !isSelf),
                isSelf: Boolean(isSelf),
                time: now,
            };
            st.recentMessages.push(entry);
            if (st.recentMessages.length > recentLimit) {
                st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
            }
            try {
                saveSocialV2State({ key: sessionKey });
            }
            catch (error) {
                recordOperationFailure('whale', 'saveSession', error);
            }
        }
        if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
            try {
                sqliteMemory.recordEvent({
                    scope: sessionKey,
                    groupId: isGroup ? String(groupNumId) : '',
                    userId,
                    nickname: historyName,
                    text: rawFull,
                    isSelf: Boolean(isSelf),
                    isDirectToBot: Boolean(isDirectToBot),
                    ts: now,
                });
            }
            catch (error) {
                recordOperationFailure('whale', 'saveHistory', error);
            }
        }
        return entry;
    }
    return { recordConversationHistory };
}
function createTransport(services) {
    const { idStore, launcher, runtimeState, getCfg, readWhaleConfig, getDshReady, getSocialV2State, saveSocialV2State, whaleForwardStore, rememberSelfSentMessageId, reminderStore, isOnline, verifyAuth, recordConversationHistory, log, wechatEntityIds, memContactsCache, applyContactsSnapshot, seenMsgIds, } = services;
    const { stickerJobs, textOutboxQueue, careOutboxQueue, bridgeActionQueue, groupMembersByGroupId, noteObservedGroupMember, unlinkQuietly, toPublicStickerJob, enqueueStickerOrImageBuffer, enqueueAsyncTextMessage, enqueueProactiveCare, enqueuePatAction, enqueueFileSend, findOutboxMatchedRecord, handleOutboxHttpRoutes, closeOutboxWaiters, virtualOneBotTransport, } = createWhaleOutboxAndTransport({
        idStore,
        launcher,
        runtimeState,
        getCfg,
        readWhaleConfig,
        getDshReady,
        getSocialV2State,
        saveSocialV2State,
        whaleForwardStore,
        rememberSelfSentMessageId,
        reminderStore,
        isOnline,
        verifyAuth,
        recordConversationHistory,
        log,
    });
    function mergeSyncedWechatContactsIntoHost() {
        mergeWhaleSyncedContactsIntoHost({
            idStore,
            wechatEntityIds,
            memContactsCache,
            applyContactsSnapshot,
        });
    }
    function rememberMsgId(msgId) {
        if (!msgId)
            return;
        seenMsgIds.set(msgId, Date.now());
        if (seenMsgIds.size > MAX_SEEN_MSG_IDS) {
            const oldest = seenMsgIds.keys().next().value;
            if (oldest !== undefined)
                seenMsgIds.delete(oldest);
        }
    }
    return {
        mergeSyncedWechatContactsIntoHost,
        groupMembersByGroupId,
        noteObservedGroupMember,
        rememberMsgId,
        enqueueAsyncTextMessage,
        enqueueStickerOrImageBuffer,
        enqueuePatAction,
        unlinkQuietly,
        stickerJobs,
        toPublicStickerJob,
        findOutboxMatchedRecord,
        handleOutboxHttpRoutes,
        textOutboxQueue,
        careOutboxQueue,
        bridgeActionQueue,
        closeOutboxWaiters,
        virtualOneBotTransport,
        enqueueProactiveCare,
        enqueueFileSend,
    };
}
function createLocalTools(services) {
    const { idStore, readRoleState, writeRoleState, resolveSessionRole, sanitizeRoleName, roleFilePath, getCurrentMode, isOnline, getApi, genericWakeCounter, learnerCollectors, getSocialV2State, saveSocialV2State, waitLearnerTurn, mergeSyncedWechatContactsIntoHost, log, runtimeState, } = services;
    const tryHandleOwnerAdminCommand = (text, ctxObj) => tryHandleWhaleOwnerAdminCommand(text, ctxObj, {
        idStore,
        readRoleState,
        writeRoleState,
        resolveSessionRole,
        sanitizeRoleName,
        roleFilePath,
        getCurrentMode,
        isOnline,
        getApi,
        genericWakeCounter,
        learnerCollectors,
        getSocialV2State,
        saveSocialV2State,
    });
    const runSingleLearnerPrompt = createLearnerPrompt({ learnerCollectors, waitLearnerTurn });
    const { scheduleContactsFlush, flushPendingContactsSync, requestContactsRefresh } = createContactWriter(idStore, mergeSyncedWechatContactsIntoHost, log, runtimeState);
    return {
        scheduleContactsFlush,
        tryHandleOwnerAdminCommand,
        runSingleLearnerPrompt,
        flushPendingContactsSync,
        requestContactsRefresh,
    };
}
export function createWhaleServices(ports) {
    const state = { ...ports, ...createGatewayState(ports) };
    const history = { ...state, ...createGatewaySession(state), ...createHistory(state) };
    const transport = { ...history, ...createTransport(history) };
    return { ...transport, ...createLocalTools(transport) };
}
