import { fallbackChannel } from './runtime-error-telemetry.js';
import { recordOperationFailure } from './runtime-error-telemetry.js';
import { truncateText } from './md-to-plain.js';
import { expandRoleMacros, extractRoleMetadata, selectRoleText, synthesizeFallbackRoleAnchor, } from './role-card.js';
import { buildSuspectedMemeTurnHint, detectSuspectedMeme } from './meme-suspect.js';
import { isExternalChatBackendMode } from './external-chat-backend.js';
import { DEFAULT_WHALE_WEBHOOK_CONFIG, WHALE_PROTOCOL_EXACT_PATHS, WhaleWeChatIdStore, generateWhaleInboundToken, isAllowedDockerBridgeHostHeader, isWhaleProtocolPath, maskWhaleWebhookConfig, normalizeWhaleWebhookConfig, parseWhaleModelReply, } from './whale/id-store-and-config.js';
import { applyWhaleFollowUpPromptDiet, dispatchWhaleExtensionInbound, } from './whale/extension-and-admin-dispatch.js';
import { handleWhaleInboundRecallNotice, isRawWxidLike, ingestWhaleInboundForward, } from './whale/parity-helpers.js';
import { createWhaleServices } from './v5/whale-context.js';
import { advance, parseIncomingMessage, resolveAddressee, stageMessageMedia, saveInboundHistory, } from './v5/whale-input.js';
import { routeDiceCommand, routeTabletopCommand, tryGroupRepeat, checkGroupSilence, } from './v5/whale-games.js';
import { startModelReply, resolveModelText, queueStreamingTail, deliverModelReply, } from './v5/whale-reply.js';
import { createWhaleServer } from './v5/whale-webhook.js';
/**
 * 微信 4.x / Docker 外部桥接协议兼容网关 + Phase 2 全功能出站与托管启动器集成
 * (src/whale-wechat-adapter.js)
 *
 * 净室（Clean-Room）独立实现，零第三方依赖、零外部代码复制：
 * - 配置与 ID 映射层：`./whale/id-store-and-config.js`
 * - Phase 2 出站队列与隔离群成员虚拟 OneBot 传输层：`./whale/outbox-and-transport.js`
 * - 入站同步/流式首泡推理、并发/直通多模态视觉、0-Token 海豹 TRPG + 短局桌游路由与专属隔离端口：由独立的输入、命令、回复和网关模块协作
 */
export { WHALE_PROTOCOL_EXACT_PATHS, isWhaleProtocolPath, isAllowedDockerBridgeHostHeader, DEFAULT_WHALE_WEBHOOK_CONFIG, generateWhaleInboundToken, normalizeWhaleWebhookConfig, maskWhaleWebhookConfig, WhaleWeChatIdStore, parseWhaleModelReply, };
function resolveWhalePorts({ stateDir, getCfg = () => ({}), getCurrentMode = () => 'reserved2', getDshReady = () => false, getIsAgyBackend = () => true, getApi = () => null, getSocialV2 = () => ({ conversations: new Map(), paused: false }), getSocialV2State = () => null, saveSocialV2State = () => { }, sqliteMemory = null, sharedMemory = null, companionState = null, agyDailySchedule = null, groupStyleManager = null, silenceJudge = null, semanticAux = null, reminderStore = null, trpgStore = null, repeatChain = null, resolveSessionWakeOverride = null, extensionManager = null, wechatHealth = null, wechatEntityIds = null, sessionTransportMap = null, memContactsCache = null, applyContactsSnapshot = null, allowed = () => false, isOwnerUser = () => false, getOwnerInteropContext = () => null, onOwnerCrossChannelBubble = null, resolveSessionRole = () => null, readRoleState = () => ({ role: null, mode: 'active' }), writeRoleState = null, readRoleContent = () => '', roleFilePath = null, sanitizeRoleName = (s) => String(s || ''), getRoleInjectMaxChars = () => 8000, genericChannelLocks = new Map(), genericWakeCounter = new Map(), learnerSessions = new Set(), learnerCollectors = new Map(), waitLearnerTurn = null, ensureChatModel = async () => 'applied', describeImageFn = null, canDirectInlineImagesFn = null, stageInboundImageFn = null, resolveStickerBufferFn = null, getPromptStickersSummaryFn = null, querySlangFn = null, webLookupFn = null, sanitizeDisplayName = (s) => String(s || '').trim(), sanitizeUntrustedText = (s) => String(s || ''), hasKnownTokenFragment = () => false, redactKnownTokensOnly = (s) => String(s || ''), rememberProtectedCredential = () => { }, seenForwardIds = null, rememberSelfSentMessageId = null, launcherSearchDirs = [], launcherSystemScan = true, launcherSpawnImpl = undefined, appendActivity = () => { }, log = () => { }, }) {
    return {
        stateDir,
        getCfg,
        getCurrentMode,
        getDshReady,
        getIsAgyBackend,
        getApi,
        getSocialV2,
        getSocialV2State,
        saveSocialV2State,
        sqliteMemory,
        sharedMemory,
        companionState,
        agyDailySchedule,
        groupStyleManager,
        silenceJudge,
        semanticAux,
        reminderStore,
        trpgStore,
        repeatChain,
        resolveSessionWakeOverride,
        extensionManager,
        wechatHealth,
        wechatEntityIds,
        sessionTransportMap,
        memContactsCache,
        applyContactsSnapshot,
        allowed,
        isOwnerUser,
        getOwnerInteropContext,
        onOwnerCrossChannelBubble,
        resolveSessionRole,
        readRoleState,
        writeRoleState,
        readRoleContent,
        roleFilePath,
        sanitizeRoleName,
        getRoleInjectMaxChars,
        genericChannelLocks,
        genericWakeCounter,
        learnerSessions,
        learnerCollectors,
        waitLearnerTurn,
        ensureChatModel,
        describeImageFn,
        canDirectInlineImagesFn,
        stageInboundImageFn,
        resolveStickerBufferFn,
        getPromptStickersSummaryFn,
        querySlangFn,
        webLookupFn,
        sanitizeDisplayName,
        sanitizeUntrustedText,
        hasKnownTokenFragment,
        redactKnownTokensOnly,
        rememberProtectedCredential,
        seenForwardIds,
        rememberSelfSentMessageId,
        launcherSearchDirs,
        launcherSystemScan,
        launcherSpawnImpl,
        appendActivity,
        log,
    };
}
function createWhitelist({ allowed }) {
    function isCandidateAllowedByWhitelist(kind, candidates, cfg) {
        const mode = (kind === 'group' ? cfg?.groupAccessMode : cfg?.privateAccessMode) ?? cfg?.accessMode;
        const isBlacklist = mode === 'blacklist';
        let checked = 0;
        for (const raw of candidates) {
            const cand = String(raw || '').trim();
            if (!cand)
                continue;
            checked += 1;
            const ok = Boolean(allowed(kind, cand, cfg, 'wechat'));
            if (isBlacklist) {
                if (!ok)
                    return false;
            }
            else if (ok) {
                return true;
            }
        }
        return isBlacklist ? checked > 0 : false;
    }
    return isCandidateAllowedByWhitelist;
}
export function createWhaleWeChatAdapter(options) {
    const services = createWhaleServices(resolveWhalePorts(options));
    const gateway = { ...services, isCandidateAllowedByWhitelist: createWhitelist(services) };
    return createWhaleServer(gateway, createInboundHandler(gateway));
}
export function assembleWhaleWeChatAdapter(services) {
    const input = {
        ...services.host,
        ...services.memory,
        ...services.contacts,
        ...services.roles,
        ...services.learning,
        ...services.media,
        ...services.audit,
    };
    return createWhaleWeChatAdapter(input);
}
function createInboundHandler(services) {
    const { seenMsgIds, inflightMsgIds } = services;
    async function processInboundMessage(body, wCfg, { isLoopback = false } = {}) {
        const isRecallEvent = String(body.event_type ?? body.eventType ?? '')
            .trim()
            .toLowerCase() === 'recall';
        const msgId = String(body.msg_id ?? body.msgId ?? '')
            .trim()
            .slice(0, 180);
        // Reserve before media staging or extension dispatch. Recalls never own the original message's slot.
        if (!msgId || isRecallEvent)
            return processUniqueInbound(services, body, wCfg, isLoopback, msgId, isRecallEvent);
        if (seenMsgIds.has(msgId)) {
            return {
                status: 200,
                payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'duplicate_msg_id' },
            };
        }
        if (inflightMsgIds.has(msgId)) {
            return {
                status: 200,
                payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'duplicate_inflight' },
            };
        }
        inflightMsgIds.add(msgId);
        try {
            return await processUniqueInbound(services, body, wCfg, isLoopback, msgId, isRecallEvent);
        }
        finally {
            inflightMsgIds.delete(msgId);
        }
    }
    return processInboundMessage;
}
function resolveChatIdentity(services, turn) {
    const { idStore, runtimeState, groupMembersByGroupId, sanitizeDisplayName, scheduleContactsFlush, noteObservedGroupMember, getSocialV2State, saveSocialV2State, whaleForwardStore, seenForwardIds, stateDir, sessionTransportMap, wechatEntityIds, } = services;
    const { isGroup, rawChatId, chatTitle, rawSenderId, hasReadableInboundName, rawInboundSenderName, body, isRecallEvent, hasForwardInput, isLoopback, } = turn;
    let { senderName, effectiveText } = turn;
    const groupUpsert = isGroup
        ? idStore.upsert({
            wxKey: rawChatId,
            displayName: chatTitle,
            accountId: runtimeState.account,
            isGroup: true,
            deferSave: true,
        })
        : null;
    const senderUpsert = idStore.upsert({
        wxKey: isGroup ? rawSenderId : rawChatId,
        displayName: hasReadableInboundName ? rawInboundSenderName : '',
        accountId: runtimeState.account,
        isGroup: false,
        deferSave: true,
    });
    if (!hasReadableInboundName) {
        const rec = senderUpsert.record;
        // Legacy name and saved history may have originated in a private remark. Only use
        // a public contact-sync nickname or this specific group's freshly observed name.
        const observed = isGroup ? groupMembersByGroupId.get(groupUpsert.record.id)?.get(String(rec.id)) : null;
        const candidates = isGroup
            ? [observed?.card, observed?.nickname, rec.publicContactName]
            : [rec.remark, rec.name];
        const cachedNick = candidates
            .map((n) => sanitizeDisplayName(n || '', 48))
            .find((n) => !isRawWxidLike(n, rawSenderId));
        if (cachedNick)
            senderName = cachedNick;
    }
    if (groupUpsert?.dirty || senderUpsert.dirty) {
        scheduleContactsFlush();
    }
    const activeChatRecord = isGroup ? groupUpsert.record : senderUpsert.record;
    const groupNumId = isGroup ? groupUpsert.record.id : 0;
    const senderNumId = senderUpsert.record.id;
    const targetNumId = isGroup ? groupNumId : senderNumId;
    const sessionKey = isGroup ? `wechat:group:${groupNumId}` : `wechat:private:${senderNumId}`;
    const inboundQuotesMsgId = String(body.quote_msg_id ?? body.quoteMsgId ?? '')
        .trim()
        .slice(0, 180);
    if (isGroup && !isRawWxidLike(senderName, rawSenderId)) {
        noteObservedGroupMember(groupNumId, senderNumId, senderName, String(body.sender_card ?? body.senderCard ?? '').trim(), rawSenderId);
    }
    if (isRecallEvent) {
        const stRecall = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
        return handleWhaleInboundRecallNotice({
            body,
            sessionKey,
            st: stRecall,
            senderName,
            rawSenderId,
            saveSocialV2State,
        });
    }
    const inboundForward = hasForwardInput
        ? ingestWhaleInboundForward({
            body,
            sessionKey,
            whaleForwardStore,
            seenForwardIds,
            stateDir,
            isLoopback,
        })
        : null;
    if (inboundForward) {
        effectiveText =
            effectiveText === '[转发消息]'
                ? inboundForward.summaryTag
                : `${effectiveText} ${inboundForward.summaryTag}`;
    }
    if (sessionTransportMap) {
        sessionTransportMap.set(sessionKey, 'wechat');
    }
    if (wechatEntityIds) {
        if (isGroup)
            wechatEntityIds.groups?.add?.(String(groupNumId));
        wechatEntityIds.friends?.add?.(String(senderNumId));
    }
    runtimeState.lastMessageAt = Date.now();
    runtimeState.totalInbound += 1;
    return advance(Object.assign(turn, {
        senderNumId,
        sessionKey,
        targetNumId,
        activeChatRecord,
        groupNumId,
        senderUpsert,
        inboundQuotesMsgId,
        inboundForward,
        senderName,
        effectiveText,
    }));
}
function admitIncomingMessage(services, turn) {
    const { isOwnerUser, tryHandleOwnerAdminCommand, rememberMsgId, readRoleState, getCurrentMode, isCandidateAllowedByWhitelist, } = services;
    const { cfg, senderNumId, rawSenderId, isGroup, rawChatId, senderName, effectiveText, sessionKey, msgId, socialV2, wCfg, targetNumId, activeChatRecord, } = turn;
    const rawOwnerCfg = String(cfg.wechat?.ownerWechatId || '')
        .trim()
        .toLowerCase();
    const isOwnerSpeaker = Boolean(isOwnerUser(String(senderNumId), 'wechat') ||
        isOwnerUser(rawSenderId, 'wechat') ||
        (!isGroup && isOwnerUser(rawChatId, 'wechat')) ||
        (rawOwnerCfg &&
            (rawOwnerCfg === String(senderNumId) ||
                rawOwnerCfg === rawSenderId.toLowerCase() ||
                (!isGroup && rawOwnerCfg === rawChatId.toLowerCase()) ||
                rawOwnerCfg === senderName.toLowerCase())));
    const isOwnerPrivate = !isGroup && isOwnerSpeaker;
    const cmdRes = tryHandleOwnerAdminCommand(effectiveText, { sessionKey, isOwnerSpeaker });
    if (cmdRes) {
        if (msgId)
            rememberMsgId(msgId);
        return { status: 200, payload: cmdRes };
    }
    const rs = readRoleState() || {};
    if (socialV2?.paused || rs.mode === 'silent') {
        return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'paused_or_silent' },
        };
    }
    const modeNow = getCurrentMode();
    if (modeNow === 'closed-agent' && !isOwnerPrivate) {
        return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'closed_agent_mode' },
        };
    }
    const isWhitelisted = isOwnerPrivate ||
        wCfg.bypassWhitelist === true ||
        isCandidateAllowedByWhitelist(isGroup ? 'group' : 'private', [
            String(targetNumId),
            activeChatRecord?.wxid,
            activeChatRecord?.key,
            activeChatRecord?.wechatId,
            rawChatId,
        ], cfg);
    if (!isWhitelisted) {
        return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'not_in_whitelist' },
        };
    }
    return advance(Object.assign(turn, { isOwnerSpeaker, rs, isOwnerPrivate }));
}
async function dispatchExtensions(services, turn) {
    const { extensionManager, rememberMsgId, recordConversationHistory, enqueueAsyncTextMessage, appendActivity, runtimeState, log, } = services;
    const { sessionKey, isGroup, groupNumId, senderNumId, senderName, isOwnerSpeaker, effectiveText, rawText, msgId, activeChatRecord, cfg, } = turn;
    const extInbound = await dispatchWhaleExtensionInbound({
        extensionManager,
        extCtx: {
            platform: 'wechat',
            sessionKey,
            kind: isGroup ? 'group' : 'private',
            isGroup,
            groupId: isGroup ? String(groupNumId) : '',
            userId: String(senderNumId),
            senderName,
            isOwner: isOwnerSpeaker,
            text: effectiveText,
            rawText: String(rawText ?? effectiveText),
            msgId: msgId || '',
        },
        effectiveText,
        msgId,
        isGroup,
        groupNumId,
        senderNumId,
        senderName,
        isOwnerSpeaker,
        activeChatRecord,
        cfg,
    }, {
        rememberMsgId,
        recordConversationHistory,
        enqueueAsyncTextMessage,
        appendActivity,
        runtimeState,
        log,
    });
    if (extInbound.handled && extInbound.outcome)
        return extInbound.outcome;
    const effectiveBuiltinText = extInbound.rewrittenBuiltinSlash || effectiveText;
    return advance(Object.assign(turn, { effectiveBuiltinText, extInbound }));
}
async function processUniqueInbound(services, body, wCfg, isLoopback, msgId, isRecallEvent) {
    const request = { body, wCfg, isLoopback, msgId, isRecallEvent };
    const incomingMessage = parseIncomingMessage(services, request);
    if ('status' in incomingMessage)
        return incomingMessage;
    const identifiedMessage = resolveChatIdentity(services, incomingMessage.next);
    if ('status' in identifiedMessage)
        return identifiedMessage;
    const admittedMessage = admitIncomingMessage(services, identifiedMessage.next);
    if ('status' in admittedMessage)
        return admittedMessage;
    const dispatchedMessage = await dispatchExtensions(services, admittedMessage.next);
    if ('status' in dispatchedMessage)
        return dispatchedMessage;
    const diceMessage = routeDiceCommand(services, dispatchedMessage.next);
    if ('status' in diceMessage)
        return diceMessage;
    const gameMessage = routeTabletopCommand(services, diceMessage.next);
    if ('status' in gameMessage)
        return gameMessage;
    const addressedMessage = resolveAddressee(services, gameMessage.next);
    if (addressedMessage.next.isGroup && !addressedMessage.next.isAddressed) {
        const repeated = tryGroupRepeat(services, addressedMessage.next);
        if (repeated)
            return repeated;
        const muted = await checkGroupSilence(services, addressedMessage.next);
        if (muted)
            return muted;
    }
    const mediaMessage = await stageMessageMedia(services, addressedMessage.next);
    const savedMessage = saveInboundHistory(services, mediaMessage.next);
    if ('status' in savedMessage)
        return savedMessage;
    return executeTurn(services, savedMessage.next);
}
async function prepareTurnSession(services, turn) {
    const { ensureChatModel, getIsAgyBackend, genericWakeCounter, readRoleContent, getRoleInjectMaxChars, getOwnerInteropContext, sqliteMemory, sharedMemory, companionState, agyDailySchedule, getPromptStickersSummaryFn, } = services;
    const { api, turnSessionId, cfg, sessionKey, isOwnerSpeaker, senderName, activeRoleName, isOwnerPrivate, effectiveText, senderNumId, isGroup, } = turn;
    await api.sessions.create({
        sessionId: turnSessionId,
        agentPreset: cfg.slang?.learnerPreset || 'qq-chat',
    });
    api.events.follow?.(turnSessionId);
    await ensureChatModel(turnSessionId, sessionKey);
    const onAgyBackend = getIsAgyBackend();
    const rot = onAgyBackend && typeof api.checkAndRotateIfNeeded === 'function'
        ? api.checkAndRotateIfNeeded(turnSessionId)
        : { rotated: false };
    const ctxStats = onAgyBackend && typeof api.getSessionContextStats === 'function'
        ? api.getSessionContextStats(turnSessionId)
        : null;
    const isFreshConv = Boolean(ctxStats && !ctxStats.conversationId);
    const turnNum = (genericWakeCounter.get(turnSessionId) || 0) + 1;
    genericWakeCounter.set(turnSessionId, turnNum);
    const injectEvery = Math.max(1, Number(cfg.role?.injectEveryNWakes ?? 12) || 12);
    const needFullRole = isFreshConv || rot.rotated || turnNum === 1 || (turnNum - 1) % injectEvery === 0;
    const userLabel = isOwnerSpeaker ? '主人' : senderName;
    let roleSection = '';
    if (activeRoleName) {
        try {
            const rawRoleDoc = readRoleContent(activeRoleName);
            if (rawRoleDoc) {
                const macroVars = { charName: activeRoleName, userName: userLabel };
                const maxRoleChars = Math.max(500, Number(getRoleInjectMaxChars()) || 8000);
                const expandedText = selectRoleText(rawRoleDoc, 'v2', macroVars).slice(0, maxRoleChars);
                if (needFullRole) {
                    roleSection = `【当前角色】${activeRoleName}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${expandedText}\n【角色卡结束】`;
                }
                else {
                    const meta = extractRoleMetadata(rawRoleDoc, activeRoleName);
                    const rawAnchor = meta.anchor || synthesizeFallbackRoleAnchor(rawRoleDoc, activeRoleName);
                    const anchor = expandRoleMacros(rawAnchor, macroVars);
                    roleSection = anchor
                        ? `【当前角色】${activeRoleName}（灵魂锚点：${anchor}）`
                        : `【当前角色】${activeRoleName}`;
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('whale-wechat-adapter:lookup:executeTurn.readRoleContent', cause);
        }
    }
    const ownerInterop = isOwnerPrivate ? (getOwnerInteropContext() ?? null) : null;
    const sqliteBlock = sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false
        ? sqliteMemory.buildPromptInjection({
            scope: sessionKey,
            query: effectiveText,
            speakerId: String(senderNumId),
            ownerInterop,
            maxChars: 480,
            linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [],
            recordTrace: true,
        })
        : '';
    const sharedBlock = sharedMemory
        ? sharedMemory.buildPromptInjection({
            isOwnerSession: isOwnerPrivate,
            isGroupSession: isGroup,
            contextQuery: effectiveText,
        })
        : '';
    const compLine = companionState?.buildPromptLine?.(undefined, { compact: isGroup }) || '';
    const schedLine = agyDailySchedule?.buildPromptInjection?.(sessionKey, undefined, { compact: isGroup }) || '';
    const stickerHintLine = typeof getPromptStickersSummaryFn === 'function'
        ? String(getPromptStickersSummaryFn(sessionKey) || '').trim()
        : '';
    return advance(Object.assign(turn, {
        stickerHintLine,
        ctxStats,
        isFreshConv,
        rot,
        turnNum,
        sqliteBlock,
        sharedBlock,
        roleSection,
        compLine,
        schedLine,
        userLabel,
        ownerInterop,
    }));
}
function composeTurnPrompt(services, turn) {
    const { getSocialV2State, sanitizeUntrustedText, groupStyleManager, getCfg } = services;
    const { sessionKey, incoming, body, isGroup, chatTitle, isAddressed, isFollowup, isOwnerPrivate, senderName, stickerHintLine, cfg, ctxStats, isFreshConv, rot, turnNum, sqliteBlock, sharedBlock, promptUserText, roleSection, compLine, schedLine, tabletopAiDirective, extInbound, isOwnerSpeaker, } = turn;
    const st = getSocialV2State(sessionKey);
    // A previous streaming reply can finish after this input was saved.
    // Include that reply but exclude this input and any later queued inputs.
    const history = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    const current = incoming ? history.lastIndexOf(incoming) : -1;
    const rawRecentSlice = [];
    for (let i = history.length - 1; i >= 0 && rawRecentSlice.length < 9; i--) {
        if (i < current || history[i].isSelf)
            rawRecentSlice.push(history[i]);
    }
    rawRecentSlice.reverse();
    const quoteNote = body.reply_to_name
        ? `（引用了 ${sanitizeUntrustedText(String(body.reply_to_name))} 的消息）`
        : '';
    const groupStyleBlock = isGroup && typeof groupStyleManager?.buildPromptInjection === 'function'
        ? String(groupStyleManager.buildPromptInjection(sessionKey) || '').trim()
        : '';
    const sceneTitle = isGroup
        ? `微信群聊「${sanitizeUntrustedText(chatTitle)}」${isAddressed ? '（对方正在直接找你说话）' : isFollowup ? '（你刚和对方聊过，可能是在继续追问你；若对方已转去跟别人聊天或话题结束请只输出 [SILENT] 潜水）' : '（群友日常聊天，可自然插一句或输出 [SILENT] 潜水）'}`
        : isOwnerPrivate
            ? '微信私聊（对方是你的主人，与 QQ 和桌面桌宠共享同一份猫的记忆）'
            : `微信私聊（好友：${sanitizeUntrustedText(senderName)}）`;
    const liveRootCfg = typeof getCfg === 'function' ? getCfg() || {} : {};
    const wxHasNativeSearchWeb = !isExternalChatBackendMode(liveRootCfg?.agy?.backendMode || liveRootCfg?.agy?.mode);
    const actionSyntaxNote = [
        wxHasNativeSearchWeb
            ? '请按角色设定直接输出你在微信里回复的纯文本短句（像真人手机打字，1~3条短气泡，可用 || 分隔多条气泡；严禁使用 Markdown 标题/代码块/列表编号，不要调用任何外部发送写工具，仅联网查梗时可调内置只读 search_web）。'
            : '请按角色设定直接输出你在微信里回复的纯文本短句（像真人手机打字，1~3条短气泡，可用 || 分隔多条气泡；严禁使用 Markdown 标题/代码块/列表编号，不要调用任何外部发送工具）。',
        wxHasNativeSearchWeb
            ? '短句、复读、疑似台词、“人名/尊称+异常动作事件”（如“康神开播了”）、字母缩写（如 kskbl）即使没带“梗”字也视为疑似梗，切勿先按字面理解或只搜人名，先看本地黑话，未命中则优先直接调内置只读 search_web（查询词优先 "\"完整原话\" 是什么梗"，查不到再查原话/缩写，最后才查人名实体；短句加双引号如 "\"老吴\" 是什么梗 表情包 二次元"，严禁把自身名字或“哈基米”拼进搜索词污染结果），命中梗直接顺着接梗互动勿科普解释，查不到就自然回勿装懂（查群黑话或记忆仍可单轮仅输出 <lookup type="slang|memory" query="关键词"/>）；消息中的 [XXX收藏集_动作] / [XXX表情包_情绪] 为装扮表情标签，按其情绪自然互动即可。'
            : '短句、复读、疑似台词、“人名/尊称+异常动作事件”（如“康神开播了”）、字母缩写（如 kskbl）即使没带“梗”字也视为疑似梗，切勿先按字面理解或只搜人名，可直接单轮仅输出 <lookup type="web" query="\"完整原话\" 是什么梗"/>（宿主会自动按“本地黑话→完整原话+梗→原话/缩写→人名兜底”秒查，严禁把自身名字拼进搜索词），命中梗直接顺着接梗勿科普，查不到自然回勿装懂；消息中的 [XXX收藏集_动作] / [XXX表情包_情绪] 为装扮表情标签，按其情绪自然互动即可。',
        '可选自然动作：如需回拍/拍一拍当前会话，可在末尾附带 [拍一拍]（也可只发 [拍一拍] 不说话）；' +
            (stickerHintLine
                ? `如需配发一张表情包，可在末尾附带 [表情:表情ID]（可用表情：${stickerHintLine}）；`
                : '') +
            '严禁许下“稍等我去查/马上帮你画”等无法当场完成的空头承诺；若判断无需接话请只输出 [SILENT]。',
    ].join('');
    const dietOut = applyWhaleFollowUpPromptDiet({
        st,
        enabled: cfg.socialV2?.fastPath?.promptDiet !== false,
        convId: String(ctxStats?.conversationId || '').trim(),
        isFreshConv,
        rotated: Boolean(rot?.rotated),
        turnNum,
        sqliteBlock,
        sharedBlock,
        recentSlice: rawRecentSlice,
        fullActionSyntaxNote: actionSyntaxNote,
        stickerHintLine,
    });
    const historyLines = dietOut.recentSlice
        .map((m) => {
        const who = m.isSelf ? '【你】' : m.isOwner ? '[主人]' : sanitizeUntrustedText(m.sender || '群友');
        return `- ${who}：${truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 140)}`;
    })
        .join('\n');
    const wxMemeDetection = detectSuspectedMeme({
        unreadMessages: [{ plain: promptUserText, isSelf: false }],
        recentMessages: rawRecentSlice.slice(-4),
        isPrivate: !isGroup,
        isOwner: Boolean(isOwnerPrivate),
        directedWake: !isGroup || Boolean(isAddressed),
    });
    const wxSuspectedMemeHint = wxMemeDetection.suspected
        ? buildSuspectedMemeTurnHint(wxMemeDetection, {
            hasNativeSearchWeb: wxHasNativeSearchWeb,
        }).trim()
        : '';
    // Speedup 5：前缀缓存友好排序——稳定的角色卡/语法约定/共享记忆/长期记忆/历史上下文固定在前缀，
    // 每分钟跳变的陪伴时钟 [compLine, schedLine] 与当轮输入置于最尾部，最大化 KV Cache 命中率。
    const fullPrompt = [
        roleSection,
        dietOut.actionSyntaxNote,
        dietOut.sharedBlock,
        dietOut.sqliteBlock,
        groupStyleBlock,
        historyLines ? `【近期对话上下文】\n${historyLines}` : '',
        [compLine, schedLine].filter(Boolean).join('\n'),
        tabletopAiDirective,
        extInbound.extraPromptText,
        wxSuspectedMemeHint,
        `【${sceneTitle}】\n${isOwnerSpeaker ? '[主人] ' : ''}${sanitizeUntrustedText(senderName)}${quoteNote}：${sanitizeUntrustedText(promptUserText)}`,
    ]
        .filter(Boolean)
        .join('\n\n');
    return advance(Object.assign(turn, { st, fullPrompt, liveRootCfg }));
}
async function executeTurn(services, turn) {
    const { getApi, genericChannelLocks, learnerSessions } = services;
    const { sessionKey } = turn;
    const api = getApi();
    if (!api)
        throw new Error('Missing AI client');
    const turnSessionId = `whale-wx:${sessionKey}`;
    try {
        api?.prewarmSessionForUpcomingTurn?.(turnSessionId, { reason: 'whale_webhook_inbound' });
    }
    catch (error) {
        recordOperationFailure('whale', 'prewarm', error);
    }
    const prevChain = genericChannelLocks.get(turnSessionId) || Promise.resolve();
    let releaseLock;
    const nextChain = new Promise((r) => {
        releaseLock = r;
    });
    const chainEntry = prevChain.then(() => nextChain);
    genericChannelLocks.set(turnSessionId, chainEntry);
    let lockHeldByAsyncTail = false;
    await prevChain;
    try {
        learnerSessions.add(turnSessionId);
        const session = Object.assign(turn, { api, turnSessionId });
        const preparedTurn = await prepareTurnSession(services, session);
        const promptTurn = composeTurnPrompt(services, preparedTurn.next);
        const replyTurn = await startModelReply(services, promptTurn.next);
        if ('status' in replyTurn)
            return replyTurn;
        const reply = replyTurn.next;
        const { firstRun, commitReply, sessionKey: replyKey, activeRoleName } = reply;
        if (firstRun.earlyFirstBubble && firstRun.fullTurnPromise) {
            const earlyBubble = firstRun.earlyFirstBubble;
            const earlyRawPrefix = String(firstRun.earlyRawPrefix || '');
            commitReply();
            lockHeldByAsyncTail = true;
            queueStreamingTail(services, reply, firstRun.fullTurnPromise, earlyBubble, earlyRawPrefix, releaseLock, chainEntry);
            return {
                status: 200,
                payload: {
                    ok: true,
                    action: 'reply',
                    reply: earlyBubble,
                    bubbles: [earlyBubble],
                    streamedFirstBubble: true,
                    sessionKey: replyKey,
                    role: activeRoleName,
                },
            };
        }
        const rawReply = await resolveModelText(services, reply);
        return await deliverModelReply(services, reply, rawReply);
    }
    finally {
        if (!lockHeldByAsyncTail) {
            releaseLock();
            if (genericChannelLocks.get(turnSessionId) === chainEntry) {
                genericChannelLocks.delete(turnSessionId);
            }
        }
    }
}
