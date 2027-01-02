import { createMentionFilter } from '../v5/mention-guard.js';
import { pickServices as pickInbound } from './send-chain-utils.js';
/**
 * 入站消息准入、有界并发昵称/引用解析、语音自动转写与媒体暂存预处理 (src/bridge/incoming-preprocess.js)
 *
 * 从 src/bridge/incoming-command-and-chat-handler.js 解耦出的前置预处理管线：
 * - 平台路由登记、非好友临时会话拦截、模式白名单与忽略名单门控；
 * - 会话 FIFO 入队预留 (reserve) 与同一时间预算内并发 @ 昵称 / 引用消息解析 (readBefore)；
 * - 语音消息早启动转写与排队压力协作取消 (transcribe)；
 * - 轮到本条消息后才提交成员名片缓存、媒体引用映射与主人网易云一起听链接自动进房。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { applyVoiceTranscripts } from '../group-enhancements.js';
import { loadMonitor } from '../load-monitor.js';
import { parseIncomingMessageSegments, segmentsToText as defaultSegmentsToText, } from './bootstrap-fs-and-lock.js';
// 同一条入站消息共用起点；批量 @、整群回退及引用内的 @ 不追加等待窗口。
// 即使底层 WS 切换 HTTP 或第三方适配器忽略 timeoutMs，入站队列也能按时恢复。
export const NAME_BUDGET_MS = 120;
export const QUOTE_BUDGET_MS = 280;
// A file placeholder can look identical to typed text and have no media entry.
export function hasOnlyTextSegments(segments) {
    return (Array.isArray(segments) &&
        segments.length > 0 &&
        segments.every((seg) => seg?.type === 'text' && typeof seg.data?.text === 'string'));
}
export async function readBefore(stage, deadline, current, commits, read) {
    const started = performance.now();
    const remaining = deadline - Date.now();
    if (remaining <= 0 || !current())
        return null;
    let timer;
    let closed = false;
    const expired = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), remaining);
    });
    const active = () => !closed && Date.now() < deadline && current();
    const effects = [];
    try {
        const value = await Promise.race([read({ active, deadline, expired, effects }), expired]);
        if (!active())
            return null;
        commits.push(...effects);
        return value;
    }
    finally {
        closed = true;
        clearTimeout(timer);
        loadMonitor.sample(stage, performance.now() - started);
    }
}
// Snapshot only the requested capabilities at the legacy flat API boundary.
// A missing optional service stays absent, including for exactOptionalPropertyTypes.
export { pickInbound };
function admit(input) {
    const { event, kind, id, cfg, ticket, ports: { admission: { convKey, sessionTransportMap, wechatEntityIds, qqEntityIds, isOwnerUser, matchesPlatformScopedList, log, getCurrentMode, modeAllowed, ignoredSender, extensionManager, }, order: { reserve }, }, } = input;
    const incomingChannel = event?._channel === 'wechat' ? 'wechat' : 'qq';
    const key = convKey(kind, id, incomingChannel);
    sessionTransportMap.set(key, incomingChannel);
    if (incomingChannel === 'wechat') {
        if (kind === 'group')
            wechatEntityIds.groups.add(String(id));
        else
            wechatEntityIds.friends.add(String(id));
    }
    else {
        if (kind === 'group')
            qqEntityIds.groups.add(String(id));
        else
            qqEntityIds.friends.add(String(id));
    }
    const checkOwner = (uid, chan) => typeof isOwnerUser === 'function'
        ? Boolean(isOwnerUser(uid, chan))
        : chan === 'qq' &&
            cfg.ownerQQ != null &&
            String(cfg.ownerQQ).trim() !== '' &&
            String(uid ?? '') === String(cfg.ownerQQ).trim();
    const isOwnerPre = checkOwner(event?.user_id, incomingChannel);
    if (kind === 'private' && !isOwnerPre) {
        const subType = String(event?.sub_type ?? '')
            .trim()
            .toLowerCase();
        const explicitAllowPriv = (cfg.allow?.private ?? cfg.allow?.privates ?? []).map(String);
        if (['group', 'group_self', 'stranger', 'other'].includes(subType) &&
            !matchesPlatformScopedList(explicitAllowPriv, 'private', String(id), incomingChannel)) {
            log(`[guard] 忽略非好友临时会话私聊 ${key} (sub_type=${subType})`);
            return null;
        }
    }
    const currentMode = getCurrentMode();
    if (!modeAllowed(key, kind, id, cfg, currentMode, incomingChannel)) {
        log(`忽略未授权会话 ${key}（当前模式 ${currentMode}，来自 ${event.user_id}）`);
        return null;
    }
    if (ignoredSender(event.user_id, cfg)) {
        log(`忽略名单中的发送者消息 ${key}`);
        return null;
    }
    // Cancel after admission, before an async lookup can race the last ACK.
    if (ticket)
        ticket.admitEpoch = extensionManager?.interruptReplyDelivery?.();
    if (ticket && currentMode === 'reserved2')
        reserve(ticket, key, event);
    const bounded = ticket?.lane &&
        incomingChannel === 'qq' &&
        cfg.socialV2?.fastPath?.enabled !== false &&
        Array.isArray(event.message) &&
        event.message.some((seg) => seg?.type === 'at' || seg?.type === 'reply');
    if (bounded &&
        ticket &&
        Array.isArray(event.message) &&
        event.message.some((seg) => seg?.type === 'reply')) {
        ticket.quotes = new Set(event.message.filter((seg) => seg?.type === 'reply').map((seg) => String(seg.data?.id)));
        ticket.resolvedQuotes = new Set();
    }
    return { ...input, incomingChannel, key, checkOwner, currentMode, bounded };
}
function createNameResolver({ bounded, ticket, key, kind, incomingChannel, cfg, event, ports: { contacts: { getBot, isSessionAllowedInCurrentMode, wechatHealth, getSelfDisplayName, getSelfUserId, resolveGroupMemberName, }, }, }) {
    const start = Date.now();
    const sourceBot = bounded ? getBot?.() : null;
    const epoch = sourceBot?._connectionEpoch;
    const httpEpoch = sourceBot?._httpEpoch;
    const current = () => !ticket?.recalled &&
        !ticket?.staleQuote &&
        (!sourceBot ||
            (getBot() === sourceBot &&
                sourceBot._connectionEpoch === epoch &&
                sourceBot._httpEpoch === httpEpoch)) &&
        isSessionAllowedInCurrentMode(key);
    const commits = [];
    function selfNickname(id) {
        const wechat = incomingChannel === 'wechat';
        const selfId = wechat ? wechatHealth.selfId : getSelfUserId();
        if (id !== String(event.self_id ?? selfId ?? ''))
            return null;
        return wechat ? wechatHealth.nickname || cfg.wechat?.selfName || '' : getSelfDisplayName();
    }
    const atPromiseByQq = new Map();
    const resolveAtName = (qq) => {
        if (kind !== 'group')
            return Promise.resolve(null);
        const qqKey = String(qq ?? '');
        if (atPromiseByQq.has(qqKey))
            return atPromiseByQq.get(qqKey);
        const p = (async () => {
            const fallback = selfNickname(qqKey);
            if (fallback && (!ticket?.liveOneBot || typeof resolveGroupMemberName !== 'function'))
                return fallback;
            if (!bounded)
                return (await resolveGroupMemberName(event.group_id, qq, incomingChannel)) || fallback;
            const name = await readBefore('intakeNameMs', start + NAME_BUDGET_MS, current, commits, (scope) => resolveGroupMemberName(event.group_id, qq, incomingChannel, scope));
            return name || fallback;
        })();
        atPromiseByQq.set(qqKey, p);
        return p;
    };
    return { start, current, commits, atPromiseByQq, resolveAtName };
}
function createQuoteResolver({ currentMode, key, event, current, bounded, start, ticket, commits, kind, id, incomingChannel, resolveAtName, ports: { replies: { getSocialV2State, getSelfUserId, resolveReplyInfo, MAX_MEDIA_COUNT } }, }) {
    const quotedForwardIds = [];
    const quotedMediaList = [];
    const quotedMetaList = [];
    const replyPromiseById = new Map();
    let resolvedReplyInfoCount = 0;
    const lookupLocalRecentReplyInfo = (msgKey) => {
        if (!msgKey || currentMode !== 'reserved2' || typeof getSocialV2State !== 'function')
            return null;
        const stLocal = getSocialV2State(key);
        const pools = [stLocal?.recentMessages, stLocal?.unread];
        for (const pool of pools) {
            if (!Array.isArray(pool))
                continue;
            const hit = pool.findLast((m) => m && !m.recalled && String(m.messageId ?? '') === msgKey);
            if (!hit)
                continue;
            const cleanText = String(hit.plain || hit.text || '')
                .replace(/\s*\[画面:[^\]]*\]/g, '')
                .trim()
                .slice(0, 200);
            const fallbackUid = hit.userId != null
                ? String(hit.userId)
                : hit.isSelf && (event.self_id ?? getSelfUserId?.()) != null
                    ? String(event.self_id ?? getSelfUserId())
                    : null;
            return {
                sender: String(hit.sender || ''),
                text: cleanText,
                userId: fallbackUid,
                forwardIds: Array.isArray(hit.forwardIds) ? [...hit.forwardIds] : [],
                media: Array.isArray(hit.media) ? [...hit.media] : [],
                seq: hit.seq ?? null,
            };
        }
        return null;
    };
    const resolveReply = (messageId) => {
        const msgKey = String(messageId ?? '');
        if (replyPromiseById.has(msgKey))
            return replyPromiseById.get(msgKey);
        const p = (async () => {
            let info = current() ? lookupLocalRecentReplyInfo(msgKey) : null;
            const hasCompleteLocalHit = Boolean(info && info.text && info.userId != null);
            if (!hasCompleteLocalHit) {
                const remoteInfo = bounded
                    ? await readBefore('intakeQuoteMs', start + QUOTE_BUDGET_MS, () => Boolean(ticket?.quotes?.has(msgKey)) && current(), commits, (scope) => resolveReplyInfo(kind, id, messageId, event.self_id, incomingChannel, {
                        ...scope,
                        resolveAtName,
                    }))
                    : await resolveReplyInfo(kind, id, messageId, event.self_id, incomingChannel);
                if (bounded && !ticket?.quotes?.has(msgKey))
                    return null;
                if (remoteInfo)
                    info = remoteInfo;
                else if (!info && current())
                    info = lookupLocalRecentReplyInfo(msgKey);
            }
            else if (bounded && !ticket?.quotes?.has(msgKey)) {
                return null;
            }
            if (info && typeof info === 'object') {
                if (bounded)
                    ticket?.resolvedQuotes?.add(msgKey);
                resolvedReplyInfoCount += 1;
                quotedMetaList.push({
                    messageId: msgKey,
                    seq: info.seq ?? null,
                    sender: String(info.sender || ''),
                    text: String(info.text || ''),
                    userId: info.userId ?? null,
                    forwardIds: Array.isArray(info.forwardIds) ? [...info.forwardIds] : [],
                    media: Array.isArray(info.media) ? [...info.media] : [],
                });
            }
            if (info?.forwardIds?.length) {
                for (const fid of info.forwardIds) {
                    if (!quotedForwardIds.includes(fid))
                        quotedForwardIds.push(fid);
                }
            }
            if (info?.media?.length) {
                for (const m of info.media) {
                    if (quotedMediaList.length < MAX_MEDIA_COUNT)
                        quotedMediaList.push(m);
                }
            }
            return info;
        })();
        replyPromiseById.set(msgKey, p);
        return p;
    };
    return {
        resolveReply,
        replyPromiseById,
        quotedMediaList,
        quotedMetaList,
        quotedForwardIds,
        resolvedCount: () => resolvedReplyInfoCount,
    };
}
function prepareVoice({ event, cfg, incomingChannel, ticket, key, ports: { voice: { extractMediaFromSegments, MAX_MEDIA_COUNT, getWechatBot, getBot, transcribeIncomingVoiceSegments, isSessionAllowedInCurrentMode, fetchOneBotAvBuffer, detectAudioFormat, log, }, }, }) {
    const rawSegments = event.message ?? [];
    const messageRef = String(event.message_id ?? event.msg_id ?? event.message_seq ?? '');
    const directMedia = extractMediaFromSegments(rawSegments).slice(0, MAX_MEDIA_COUNT);
    const autoAsr = cfg.socialV2?.smartChime?.autoAsrEnabled !== false;
    async function transcribe(mediaList, plainContent, textContent) {
        try {
            const started = performance.now();
            const bot = incomingChannel === 'wechat' ? getWechatBot() : getBot();
            const botEpoch = bot?._connectionEpoch;
            const pressure = ticket?.lane &&
                incomingChannel === 'qq' &&
                cfg.socialV2?.fastPath?.enabled !== false &&
                cfg.socialV2?.fastPath?.voiceQueueOverlap !== false &&
                Array.isArray(rawSegments) &&
                !rawSegments.some((seg) => seg?.type === 'reply')
                ? new AbortController()
                : null;
            if (pressure && ticket) {
                ticket.pressure = pressure;
                if (ticket.textWaiting)
                    pressure.abort();
            }
            try {
                return await transcribeIncomingVoiceSegments({
                    segments: event.message ?? [],
                    mediaList,
                    plainContent,
                    textContent,
                    messageId: event.message_id ?? event.msg_id ?? null,
                    sessionKey: key,
                    channel: incomingChannel,
                    bot,
                    queuePressure: pressure?.signal,
                    stillQueued: () => (ticket?.lane?.waiting ?? 0) > 0,
                    canReadVoice: () => !ticket?.recalled &&
                        isSessionAllowedInCurrentMode(key) &&
                        (incomingChannel !== 'qq' || (bot === getBot() && bot?._connectionEpoch === botEpoch)),
                    config: cfg.socialV2?.smartChime,
                    resolveAudioPayload: async (media, idx) => {
                        const av = await fetchOneBotAvBuffer(media, { messageId: messageRef, sessionKey: key });
                        if (!av?.buffer?.length)
                            return null;
                        const ext = detectAudioFormat(av.buffer) || '.mp3';
                        const mimeType = ext === '.wav'
                            ? 'audio/wav'
                            : ext === '.ogg'
                                ? 'audio/ogg'
                                : ext === '.m4a'
                                    ? 'audio/mp4'
                                    : 'audio/mpeg';
                        return { buffer: av.buffer, fileName: `qq_voice_${idx}${ext}`, mimeType };
                    },
                    log,
                });
            }
            finally {
                if (ticket)
                    ticket.pressure = null;
                loadMonitor.sample('voiceMs', performance.now() - started);
            }
        }
        catch (asrErr) {
            log(`[asr] ${key} 语音自动转文字处理异常: ${asrErr?.message ?? asrErr}`);
            return null;
        }
    }
    const earlyVoice = autoAsr &&
        directMedia.some((m) => m?.kind === 'audio') &&
        Array.isArray(rawSegments) &&
        rawSegments.some((s) => s?.type === 'at') &&
        !rawSegments.some((s) => s?.type === 'reply') &&
        isSessionAllowedInCurrentMode(key)
        ? transcribe(directMedia, '', '')
        : null;
    return { rawSegments, messageRef, directMedia, autoAsr, earlyVoice, transcribe };
}
export function createIncomingPreprocess(deps) {
    return assembleIntake(selectIntake(deps), { reserve: deps.reserve, waitForTurn: deps.waitForTurn });
}
export function createOrderedIntake(deps, order) {
    return assembleIntake(selectIntake(deps), order);
}
function selectIntake(deps) {
    return {
        admission: pickInbound(deps, 'convKey', 'sessionTransportMap', 'wechatEntityIds', 'qqEntityIds', 'isOwnerUser', 'matchesPlatformScopedList', 'log', 'getCurrentMode', 'modeAllowed', 'ignoredSender', 'extensionManager'),
        contacts: pickInbound(deps, 'getBot', 'isSessionAllowedInCurrentMode', 'wechatHealth', 'getSelfDisplayName', 'getSelfUserId', 'resolveGroupMemberName'),
        replies: pickInbound(deps, 'getSocialV2State', 'getSelfUserId', 'resolveReplyInfo', 'MAX_MEDIA_COUNT'),
        voice: pickInbound(deps, 'extractMediaFromSegments', 'MAX_MEDIA_COUNT', 'getWechatBot', 'getBot', 'transcribeIncomingVoiceSegments', 'isSessionAllowedInCurrentMode', 'fetchOneBotAvBuffer', 'detectAudioFormat', 'log'),
        message: pickInbound(deps, 'segmentsToText', 'isQuoteTargetSelf', 'MAX_MEDIA_COUNT', 'rememberGroupMemberCard', 'sanitizeDisplayName', 'messageMediaStore', 'MAX_MEDIA_STORE_PER_KEY'),
        control: pickInbound(deps, 'ncmTogether', 'log', 'getSocialV2State', 'readRoleState', 'pending', 'handlePendingAnswer', 'appendActivity', 'sendToQQ')
    };
}
export function assembleIntake(groups, order) {
    const ports = { ...groups, order };
    const rejectFlood = createMentionFilter(order.stateDir, order.muted ?? (() => true), groups.control.sendToQQ);
    return async function preprocessIncomingMessage(kind, id, event, cfg, ticket = null) {
        const admitted = admit({ ports, kind, id, event, cfg, ticket });
        if (!admitted)
            return { handled: true };
        if (kind === 'group' && admitted.incomingChannel === 'qq' && order.stateDir &&
            await rejectFlood(admitted.key, event, admitted.checkOwner(event.user_id, 'qq'), Date.now(), ticket))
            return { handled: true };
        const lookup = Object.assign(admitted, createNameResolver(admitted));
        return parseMessage(Object.assign(lookup, createQuoteResolver(lookup), prepareVoice(admitted)));
    };
}
async function parseMessage(input) {
    const { resolvedCount, rawSegments, resolveAtName, resolveReply, event, bounded, kind, id, incomingChannel, replyPromiseById, directMedia, quotedMediaList, current, checkOwner, autoAsr, earlyVoice, transcribe, ticket, commits, key, ports: { message: { segmentsToText, isQuoteTargetSelf, MAX_MEDIA_COUNT, rememberGroupMemberCard, }, order: { waitForTurn }, }, } = input;
    let textContent = '';
    let plainContent = '';
    let quoteTargetIsSelf = false;
    let quotedMessageId = null;
    if (!segmentsToText || segmentsToText === defaultSegmentsToText) {
        const parsedSegs = await parseIncomingMessageSegments(rawSegments, {
            resolveAtName,
            resolveReply,
            selfId: event.self_id,
        });
        textContent = parsedSegs.textContent;
        plainContent = parsedSegs.plainContent;
        quotedMessageId = parsedSegs.quotedMessageId || null;
        if (parsedSegs.hasReplySegment) {
            quoteTargetIsSelf =
                bounded || resolvedCount() > 0
                    ? parsedSegs.quoteTargetIsSelf
                    : typeof isQuoteTargetSelf === 'function'
                        ? await isQuoteTargetSelf(rawSegments, kind, id, event.self_id, incomingChannel)
                        : false;
        }
    }
    else {
        [textContent, plainContent] = await Promise.all([
            segmentsToText(rawSegments, { resolveAtName, resolveReply }),
            segmentsToText(rawSegments, { resolveAtName, includeReply: false }),
        ]);
        const firstReplySeg = Array.isArray(rawSegments)
            ? rawSegments.find((s) => s?.type === 'reply' && s?.data?.id != null && String(s.data.id).trim() !== '')
            : null;
        if (firstReplySeg) {
            quotedMessageId = String(firstReplySeg.data?.id).trim();
            if (resolvedCount() > 0 && event.self_id != null) {
                const infos = await Promise.all([...replyPromiseById.values()]);
                quoteTargetIsSelf = infos.some((info) => info?.userId != null && String(info.userId) === String(event.self_id));
            }
            else if (!bounded && typeof isQuoteTargetSelf === 'function') {
                quoteTargetIsSelf = await isQuoteTargetSelf(rawSegments, kind, id, event.self_id, incomingChannel);
            }
        }
    }
    const mediaList = [...directMedia, ...quotedMediaList].slice(0, MAX_MEDIA_COUNT);
    if (!current())
        return { handled: true };
    if (!plainContent && !quoteTargetIsSelf)
        return { handled: true };
    const isOwner = checkOwner(event.user_id, incomingChannel);
    if (autoAsr && mediaList.some((m) => m?.kind === 'audio')) {
        const result = await (earlyVoice || transcribe(mediaList, plainContent, textContent));
        if (result?.transcribed) {
            if (earlyVoice) {
                plainContent = applyVoiceTranscripts(plainContent, result.transcripts);
                textContent = applyVoiceTranscripts(textContent, result.transcripts);
            }
            else {
                plainContent = result.plainContent;
                textContent = result.textContent;
            }
        }
    }
    if (ticket?.previous) {
        await waitForTurn(ticket, !mediaList.length && plainContent);
    }
    if (!current())
        return { handled: true };
    for (const commit of commits)
        commit();
    if (kind === 'group' && event?.user_id != null && typeof rememberGroupMemberCard === 'function') {
        rememberGroupMemberCard(key, event.user_id, event.sender?.card, event.sender?.nickname);
    }
    return commitMessage(Object.assign(input, {
        plainContent,
        textContent,
        mediaList,
        isOwner,
        quotedMessageId,
        quoteTargetIsSelf,
    }));
}
async function commitMessage(input) {
    const { atPromiseByQq, ticket, event, messageRef, mediaList, key, ports: { message: { sanitizeDisplayName, messageMediaStore, MAX_MEDIA_STORE_PER_KEY } }, } = input;
    const resolvedAtNames = new Map();
    if (atPromiseByQq.size > 0) {
        await Promise.all([...atPromiseByQq.entries()].map(async ([qqKey, atPromise]) => {
            let timer = null;
            try {
                const rawName = await Promise.race([
                    atPromise,
                    new Promise((resolve) => {
                        timer = setTimeout(() => resolve(''), 1500);
                        timer.unref?.();
                    }),
                ]);
                const settledName = sanitizeDisplayName(rawName || '');
                if (settledName)
                    resolvedAtNames.set(qqKey, settledName);
            }
            catch (cause) {
                fallbackChannel.publish('bridge.incoming-preprocess:fallback:preprocessIncomingMessage.race', cause);
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        }));
    }
    if (ticket)
        ticket.dispatching = true;
    const seqRef = event.message_seq != null ? String(event.message_seq) : '';
    const refsToStore = [...new Set([messageRef, seqRef].filter(Boolean))];
    if (refsToStore.length > 0 && mediaList.length > 0) {
        let mediaByRef = messageMediaStore.get(key);
        if (!mediaByRef) {
            mediaByRef = new Map();
            messageMediaStore.set(key, mediaByRef);
        }
        for (const ref of refsToStore)
            mediaByRef.set(ref, mediaList);
        while (mediaByRef.size > MAX_MEDIA_STORE_PER_KEY) {
            const oldestKey = mediaByRef.keys().next().value;
            if (oldestKey === undefined)
                break;
            mediaByRef.delete(oldestKey);
        }
    }
    return routeMessage(input, resolvedAtNames);
}
async function routeMessage(input, resolvedAtNames) {
    const { kind, isOwner, cfg, plainContent, key, event, textContent, incomingChannel, mediaList, messageRef, quotedForwardIds, quotedMetaList, quoteTargetIsSelf, quotedMessageId, ports: { control: { ncmTogether, log, getSocialV2State, readRoleState, pending, handlePendingAnswer, appendActivity, sendToQQ, }, }, } = input;
    // Claim private orders after admission and FIFO, before links, pending
    // answers or extension hooks can treat the drawing description as chat.
    if (plainContent?.trimStart().startsWith('/') && input.ports.control.startOrder) {
        const order = input.ports.control.startOrder({
            kind, id: input.id, event, ticket: input.ticket,
            prep: { incomingChannel, key, isOwner, plainContent },
            hasPending: pending?.has(key),
        });
        if (order) {
            void order.catch(() => log('[NovelAI] 点单未完成'));
            return { handled: true };
        }
    }
    if (kind === 'private' &&
        isOwner &&
        cfg.ncm?.enabled !== false &&
        cfg.ncm?.autoReactOnLink !== false &&
        plainContent &&
        /(?:listen-together|一起听|roomId=|163cn\.tv\/)/i.test(plainContent)) {
        const autoJoinTask = (async () => {
            try {
                const info = await ncmTogether.resolveLinkFromText(plainContent);
                if (info?.type === 'room' && info.roomId) {
                    const jr = await ncmTogether.createOrJoinRoom({ input: plainContent });
                    if (jr?.ok) {
                        const joinedRoomId = String(jr.roomId || info.roomId);
                        log(`[ncm] 已自动识别主人私聊一起听链接并加入房间 ${joinedRoomId}`);
                        if (typeof getSocialV2State === 'function') {
                            const stNcm = getSocialV2State(key);
                            if (stNcm) {
                                stNcm.lastAutoJoinedNcmRoom = {
                                    at: Date.now(),
                                    roomId: joinedRoomId,
                                    status: String(jr.status || 'joined'),
                                };
                            }
                        }
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.incoming-preprocess:fallback:preprocessIncomingMessage.resolveLinkFromText', cause);
            }
        })();
        let ncmFastTimer = null;
        await Promise.race([
            autoJoinTask,
            new Promise((resolve) => {
                ncmFastTimer = setTimeout(resolve, 250);
                ncmFastTimer.unref?.();
            }),
        ]);
        if (ncmFastTimer)
            clearTimeout(ncmFastTimer);
    }
    const roleState = readRoleState();
    const p = pending.get(key);
    if (p && isOwner) {
        await handlePendingAnswer(p, plainContent, key, isOwner);
        return { handled: true };
    }
    if (roleState.mode === 'silent' && !isOwner) {
        appendActivity(`${key}（静默模式）群友 ${event.user_id}：${textContent.slice(0, 80)}`);
        log(`静默模式，忽略群友消息 ${key}`);
        return { handled: true };
    }
    if (!isOwner &&
        /进入角色扮演|退出角色扮演|切换角色|设置角色|改角色|换角色|关闭角色扮演|开启角色扮演/.test(plainContent)) {
        await sendToQQ(key, '角色切换仅管理员可在管理端操作，群内不支持。');
        return { handled: true };
    }
    return {
        handled: false,
        incomingChannel,
        key,
        textContent,
        plainContent,
        mediaList,
        messageRef,
        quotedForwardIds,
        quotedMetaList,
        quoteTargetIsSelf,
        quotedMessageId,
        isOwner,
        roleState,
        resolvedAtNames,
    };
}
