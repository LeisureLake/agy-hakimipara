import { buildWhaleAdapterStatus, handleWhaleSendPermissionHttp } from './whale/send-permission-and-status.js';
/**
 * 微信 4.x / Docker 外部桥接协议兼容网关 + Phase 2 全功能出站与托管启动器集成
 * (src/whale-wechat-adapter.js)
 *
 * 净室（Clean-Room）独立实现，零第三方依赖、零外部代码复制：
 * - 配置与 ID 映射层：`./whale/id-store-and-config.js`
 * - Phase 2 出站队列与隔离群成员虚拟 OneBot 传输层：`./whale/outbox-and-transport.js`
 * - 入站同步/流式首泡推理、并发/直通多模态视觉、0-Token 海豹 TRPG + 短局桌游路由与专属隔离端口：本文件
 */

import { hasSoupReveal } from './tabletop-games.js';
import crypto, { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildEmptyPromiseNudgePrompt,
  detectEmptyToolPromise,
} from './empty-promise-guard.js';
import { truncateText } from './md-to-plain.js';
import {
  expandRoleMacros,
  extractRoleMetadata,
  selectRoleText,
  synthesizeFallbackRoleAnchor,
} from './role-card.js';
import { buildSuspectedMemeTurnHint, detectSuspectedMeme } from './meme-suspect.js';
import { normalizeRepeatChainConfig } from './group-enhancements.js';
import { SENSITIVE_RE } from './sensitive.js';
import { handleTrpgCommand } from './trpg-dice.js';
import { executeHostLookupAsync, extractSafeSentencePrefix, parseV2FastEnvelope } from './v2-hybrid-speedup.js';
import { isExternalChatBackendMode } from './external-chat-backend.js';
import { lookupMemeOnline } from './web-search.js';
import { createWhaleBridgeLauncher } from './whale-bridge-launcher.js';
import {
  DEFAULT_WHALE_WEBHOOK_CONFIG,
  HEARTBEAT_ONLINE_TTL_MS,
  LOOPBACK_VISION_GRACE_MS,
  MAX_SEEN_MSG_IDS,
  MAX_VISION_IMAGE_BYTES,
  WHALE_PROTOCOL_EXACT_PATHS,
  WhaleWeChatIdStore,
  detectImageFormatFromBytes,
  formatEndpointUrl,
  generateWhaleInboundToken,
  isAllowedDockerBridgeHostHeader,
  isWhaleProtocolPath,
  maskWhaleWebhookConfig,
  normalizeWhaleWebhookConfig,
  parseWhaleModelReply,
  timingSafeTokenMatch,
} from './whale/id-store-and-config.js';
import { createWhaleOutboxAndTransport } from './whale/outbox-and-transport.js';
import {
  applyWhaleFollowUpPromptDiet,
  dispatchWhaleExtensionInbound,
  extractInboundWebhookImages,
  handleWhaleVisionDescribeRequest,
  tryHandleWhaleOwnerAdminCommand,
} from './whale/extension-and-admin-dispatch.js';
import {
  collectWechatSelfAliases,
  evaluateWechatGroupFollowup,
  extractAndStageWhaleInboundRichMedia,
  extractWhaleInboundArticle,
  handleWhaleInboundRecallNotice,
  isRawWxidLike,
  ingestWhaleInboundForward,
  mergeWhaleSyncedContactsIntoHost,
  primaryWechatSelfName,
  recordWechatCatchReply,
  resolveWhaleMentionsToWxids,
  stageWhaleLazyImagesToMediaCache,
  syncWhaleContactsBatch,
} from './whale/parity-helpers.js';

export {
  WHALE_PROTOCOL_EXACT_PATHS,
  isWhaleProtocolPath,
  isAllowedDockerBridgeHostHeader,
  DEFAULT_WHALE_WEBHOOK_CONFIG,
  generateWhaleInboundToken,
  normalizeWhaleWebhookConfig,
  maskWhaleWebhookConfig,
  WhaleWeChatIdStore,
  parseWhaleModelReply,
};

export function createWhaleWeChatAdapter({
  stateDir,
  getCfg = () => ({}),
  getCurrentMode = () => 'reserved2',
  getDshReady = () => false,
  getIsAgyBackend = () => true,
  getApi = () => null,
  getSocialV2 = () => ({ conversations: new Map(), paused: false }),
  getSocialV2State = () => null,
  saveSocialV2State = () => {},
  sqliteMemory = null,
  sharedMemory = null,
  companionState = null,
  agyDailySchedule = null,
  groupStyleManager = null,
  silenceJudge = null,
  semanticAux = null,
  reminderStore = null,
  trpgStore = null,
  repeatChain = null,
  resolveSessionWakeOverride = null,
  extensionManager = null,
  wechatHealth = null,
  wechatEntityIds = null,
  sessionTransportMap = null,
  memContactsCache = null,
  applyContactsSnapshot = null,
  allowed = () => false,
  isOwnerUser = () => false,
  getOwnerInteropContext = () => null,
  onOwnerCrossChannelBubble = null,
  resolveSessionRole = () => null,
  readRoleState = () => ({ role: null, mode: 'active' }),
  writeRoleState = null,
  readRoleContent = () => '',
  roleFilePath = null,
  sanitizeRoleName = (s) => String(s || ''),
  getRoleInjectMaxChars = () => 8000,
  genericChannelLocks = new Map(),
  genericWakeCounter = new Map(),
  learnerSessions = new Set(),
  learnerCollectors = new Map(),
  waitLearnerTurn = null,
  ensureChatModel = async () => 'applied',
  describeImageFn = null,
  canDirectInlineImagesFn = null,
  stageInboundImageFn = null,
  resolveStickerBufferFn = null,
  getPromptStickersSummaryFn = null,
  querySlangFn = null,
  webLookupFn = null,
  sanitizeDisplayName = (s) => String(s || '').trim(),
  sanitizeUntrustedText = (s) => String(s || ''),
  hasKnownTokenFragment = () => false,
  redactKnownTokensOnly = (s) => String(s || ''),
  rememberProtectedCredential = () => {},
  seenForwardIds = null,
  rememberSelfSentMessageId = null,
  launcherSearchDirs = [],
  launcherSystemScan = true,
  launcherSpawnImpl = undefined,
  appendActivity = () => {},
  log = () => {},
} = {}) {
  const idMapFile = path.join(stateDir, 'wechat-id-map.json');
  const idStore = new WhaleWeChatIdStore(idMapFile);

  const seenMsgIds = new Map();
  const inflightMsgIds = new Map();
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

  let dedicatedServer = null;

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
    if (!raw) return [];
    const out = new Set();
    if (/^\d+$/.test(raw)) {
      const rec = idStore.getByNumericId(Number(raw));
      if (rec?.wxid) out.add(rec.wxid);
    } else {
      out.add(raw);
      for (const f of idStore.listFriends()) {
        if (f.rawId === raw || f.nickname === raw || f.remark === raw) {
          if (f.wxid) out.add(f.wxid);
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

  const launcher = createWhaleBridgeLauncher({
    stateDir,
    getWhaleConfig: readWhaleConfig,
    getWechatConfig: () => getCfg()?.wechat || {},
    getOwnerWxids: resolveKnownOwnerWxids,
    getBotEndpointUrl: ({ consolePort } = {}) => resolveActiveLocalWebhookUrl(consolePort),
    redactText: redactKnownTokensOnly,
    extraSearchDirs: launcherSearchDirs,
    includeSystemScan: launcherSystemScan,
    ...(launcherSpawnImpl ? { spawnImpl: launcherSpawnImpl } : {}),
    log,
  });

  function isOnline(nowMs = Date.now()) {
    return runtimeState.lastHeartbeatAt > 0 && (nowMs - runtimeState.lastHeartbeatAt) < HEARTBEAT_ONLINE_TTL_MS;
  }

  function extractSuppliedToken(req, urlObj) {
    const botTok = String(req?.headers?.['x-bot-token'] ?? '').trim();
    if (botTok) return botTok;
    const auth = String(req?.headers?.authorization ?? '').trim();
    if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
    return String(urlObj?.searchParams?.get('token') ?? '').trim();
  }

  function verifyAuth(req, urlObj, { allowRecentLoopbackSession = false, isLoopback = false } = {}) {
    const wCfg = readWhaleConfig();
    if (!wCfg.enabled) {
      return { ok: false, disabled: true, status: 503, error: 'Whale 微信 4.x 兼容网关尚未开启', config: wCfg };
    }
    if (!wCfg.inboundToken || wCfg.inboundToken.length < 12) {
      return { ok: false, status: 503, error: 'Whale 微信 4.x 兼容网关尚未配置有效的 inboundToken（至少 12 位）', config: wCfg };
    }
    const supplied = extractSuppliedToken(req, urlObj);
    if (supplied) {
      if (!timingSafeTokenMatch(supplied, wCfg.inboundToken)) {
        return { ok: false, status: 401, error: '未授权：桥接令牌（x-bot-token）不匹配', config: wCfg };
      }
      return { ok: true, config: wCfg };
    }
    if (
      allowRecentLoopbackSession
      && isLoopback
      && runtimeState.lastHeartbeatAt > 0
      && (Date.now() - runtimeState.lastHeartbeatAt) < LOOPBACK_VISION_GRACE_MS
    ) {
      return { ok: true, config: wCfg, viaLoopbackSession: true };
    }
    return { ok: false, status: 401, error: '未授权：缺少 x-bot-token 请求头', config: wCfg };
  }

  function recordConversationHistory({
    sessionKey,
    isGroup,
    groupNumId,
    senderNumId,
    senderName,
    text,
    isOwner,
    isDirectToBot,
    isSelf = false,
    messageId = '',
    quotedMessageId = '',
    media = [],
    forwardIds = [],
    articleMarkdown = '',
  }) {
    const cfg = getCfg() || {};
    const now = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    const rawFull = String(text ?? '');
    const st = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
    if (st) {
      if (!isSelf) {
        st.lastUnreadSeq = (Number(st.lastUnreadSeq) || 0) + 1;
        st.lastIncomingAt = now;
      } else {
        st.lastAiReplyAt = now;
      }
      if (!Array.isArray(st.recentMessages)) st.recentMessages = [];
      const cleanMid = String(messageId || '').trim();
      st.recentMessages.push({
        seq: st.lastUnreadSeq || 1,
        ...(cleanMid ? { messageId: cleanMid } : {}),
        ...(quotedMessageId ? { quotedMessageId: String(quotedMessageId).trim() } : {}),
        ...(rawFull.length > 200 ? { fullText: rawFull.slice(0, 8000), fullChars: rawFull.length } : {}),
        ...(articleMarkdown ? { articleMarkdown: String(articleMarkdown).slice(0, 8000) } : {}),
        ...(Array.isArray(media) && media.length ? { media, hasMedia: true } : {}),
        ...(Array.isArray(forwardIds) && forwardIds.length ? { forwardIds, hasForward: true } : {}),
        sender: isSelf ? (cfg.wechat?.selfName || '我') : senderName,
        ...(isGroup && !isSelf && !isRawWxidLike(senderName, idStore.getByNumericId(senderNumId)?.key) ? { senderNamePublic: true } : {}),
        userId: String(senderNumId || ''),
        text: truncateText(rawFull, 240),
        plain: truncateText(rawFull, 240),
        isOwner: Boolean(isOwner && !isSelf),
        isSelf: Boolean(isSelf),
        time: now,
      });
      if (st.recentMessages.length > recentLimit) {
        st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
      }
      try { saveSocialV2State({ key: sessionKey }); } catch {}
    }
    if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
      try {
        sqliteMemory.recordEvent({
          scope: sessionKey,
          groupId: isGroup ? String(groupNumId) : '',
          userId: String(senderNumId || ''),
          nickname: isSelf ? (cfg.wechat?.selfName || '我') : senderName,
          text: rawFull,
          isSelf: Boolean(isSelf),
          isDirectToBot: Boolean(isDirectToBot),
          ts: now,
        });
      } catch {}
    }
  }

  const {
    stickerJobs,
    textOutboxQueue,
    careOutboxQueue,
    bridgeActionQueue,
    groupMembersByGroupId,
    noteObservedGroupMember,
    unlinkQuietly,
    toPublicStickerJob,
    enqueueStickerOrImageBuffer,
    enqueueAsyncTextMessage,
    enqueueProactiveCare,
    enqueuePatAction,
    enqueueRecallAction,
    enqueueShareCardAction,
    enqueueFileSend,
    findOutboxMatchedRecord,
    handleOutboxHttpRoutes,
    closeOutboxWaiters,
    virtualOneBotTransport,
  } = createWhaleOutboxAndTransport({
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
    mergeWhaleSyncedContactsIntoHost({ idStore, wechatEntityIds, memContactsCache, applyContactsSnapshot });
  }

  function rememberMsgId(msgId) {
    if (!msgId) return;
    seenMsgIds.set(msgId, Date.now());
    if (seenMsgIds.size > MAX_SEEN_MSG_IDS) {
      const oldest = seenMsgIds.keys().next().value;
      if (oldest !== undefined) seenMsgIds.delete(oldest);
    }
  }

  function isCandidateAllowedByWhitelist(kind, candidates, cfg) {
    const mode = (kind === 'group' ? cfg?.groupAccessMode : cfg?.privateAccessMode) ?? cfg?.accessMode;
    const isBlacklist = mode === 'blacklist';
    let checked = 0;
    for (const raw of candidates) {
      const cand = String(raw || '').trim();
      if (!cand) continue;
      checked += 1;
      const ok = Boolean(allowed(kind, cand, cfg, 'wechat'));
      if (isBlacklist) {
        if (!ok) return false;
      } else if (ok) {
        return true;
      }
    }
    return isBlacklist ? checked > 0 : false;
  }

  const tryHandleOwnerAdminCommand = (text, ctxObj) => tryHandleWhaleOwnerAdminCommand(text, ctxObj, {
    idStore, readRoleState, writeRoleState, resolveSessionRole, sanitizeRoleName, roleFilePath,
    getCurrentMode, isOnline, getApi, genericWakeCounter, learnerCollectors, getSocialV2State, saveSocialV2State,
  });

  async function runSingleLearnerPrompt(api, turnSessionId, promptText, timeoutMs, previewText = '', opts = {}) {
    learnerCollectors.delete(turnSessionId);
    const onFirstBubble = typeof opts?.onFirstBubble === 'function' ? opts.onFirstBubble : null;
    let earlyResolved = false;
    let resolveEarly = null;
    const earlyPromise = onFirstBubble
      ? new Promise((resolve) => { resolveEarly = resolve; })
      : null;
    const waitOpts = onFirstBubble
      ? {
          onDelta: ({ fullText }) => {
            if (earlyResolved || !fullText) return;
            const delimIdx = fullText.indexOf('||');
            let rawPrefix = '';
            let firstRaw = '';
            if (delimIdx > 0) {
              rawPrefix = fullText.slice(0, delimIdx);
              firstRaw = rawPrefix.trim();
            } else if (opts?.allowSentenceSplit !== false) {
              const trimmedLead = fullText.trimStart();
              if (!trimmedLead || trimmedLead.startsWith('<') || /^\[silent\]/i.test(trimmedLead)) return;
              const sentPrefix = extractSafeSentencePrefix(trimmedLead, { minFirstChars: 8, minTrailingChars: 6 });
              if (!sentPrefix || !trimmedLead.startsWith(sentPrefix)) return;
              const leadWsLen = fullText.length - trimmedLead.length;
              rawPrefix = fullText.slice(0, leadWsLen + sentPrefix.length);
              firstRaw = sentPrefix;
            }
            if (!firstRaw) return;
            const acceptedBubble = onFirstBubble(firstRaw);
            if (acceptedBubble) {
              earlyResolved = true;
              resolveEarly?.({ text: acceptedBubble, rawPrefix });
            }
          },
        }
      : undefined;
    const waitP = waitOpts
      ? waitLearnerTurn(turnSessionId, timeoutMs, waitOpts)
      : waitLearnerTurn(turnSessionId, timeoutMs);
    let needStop = true;
    try {
      const accepted = await api.sessions.prompt({
        sessionId: turnSessionId,
        mode: 'queue',
        content: [{ type: 'text', text: promptText }],
        ...(previewText ? { promptPreview: previewText } : {}),
      });
      if (!accepted?.result?.ok) {
        waitP.cancel?.('whale webhook prompt rejected');
        waitP.catch(() => {});
        needStop = false;
        return { ok: false, error: accepted?.result?.error?.message || '推理请求被拒绝' };
      }
      if (earlyPromise) {
        const winner = await Promise.race([
          waitP.then((raw) => ({ kind: 'full', raw })),
          earlyPromise.then((first) => ({ kind: 'early', first })),
        ]);
        if (winner.kind === 'early') {
          needStop = false;
          const safeFullTurnPromise = waitP.then((r) => String(r || ''));
          safeFullTurnPromise.catch(() => {});
          return {
            ok: true,
            earlyFirstBubble: winner.first.text,
            earlyRawPrefix: winner.first.rawPrefix,
            fullTurnPromise: safeFullTurnPromise,
          };
        }
        needStop = false;
        return { ok: true, rawReply: String(winner.raw || '') };
      }
      const rawReply = await waitP;
      needStop = false;
      return { ok: true, rawReply: String(rawReply || '') };
    } catch (err) {
      waitP.cancel?.('whale webhook turn failed');
      waitP.catch(() => {});
      if (needStop) {
        try { await api.stopSessionWork?.(turnSessionId); } catch {}
      }
      throw err;
    }
  }

  async function processInboundMessage(body, wCfg, { isLoopback = false } = {}) {
    const cfg = getCfg() || {};
    const socialV2 = getSocialV2();
    const rawChatId = String(body.chat_id ?? body.chatId ?? '').trim();
    if (!rawChatId) {
      return { status: 400, payload: { ok: false, error: 'chat_id 不能为空' } };
    }

    const rawChatType = String(body.chat_type ?? body.chatType ?? '').trim().toLowerCase();
    const isGroup = rawChatType === 'group' || /@chatroom$/i.test(rawChatId);
    const rawSenderId = String(
      body.sender_id ?? body.senderId ?? body.user_id ?? (isGroup ? 'wx_member' : rawChatId),
    ).trim() || (isGroup ? 'wx_member' : rawChatId);

    const rawInboundSenderName = sanitizeDisplayName(body.senderName ?? body.nickname ?? '', 48);
    const hasReadableInboundName = !isRawWxidLike(rawInboundSenderName, rawSenderId);
    let senderName = hasReadableInboundName ? rawInboundSenderName : (sanitizeDisplayName(rawSenderId, 48) || '微信用户');
    const chatTitle = isGroup
      ? (sanitizeDisplayName(body.chat_title ?? body.chatTitle ?? rawChatId, 60) || rawChatId)
      : senderName;

    const isRecallEvent = String(body.event_type ?? body.eventType ?? '').trim().toLowerCase() === 'recall';
    const rawText = String(body.text ?? '')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .trim();
    const isPat = body.pat === true;
    const inboundImages = extractInboundWebhookImages(body, { isLoopback, maxCount: 3 });
    const inboundRich = extractAndStageWhaleInboundRichMedia({ body, stateDir, isLoopback });
    const inboundArticle = extractWhaleInboundArticle(body);
    const hasForwardInput = (Array.isArray(body?.forward?.messages) && body.forward.messages.length > 0)
      || (Array.isArray(body?.forward?.items) && body.forward.items.length > 0)
      || (Array.isArray(body?.forward_messages) && body.forward_messages.length > 0);
    const extraSummaryParts = [
      ...inboundRich.summaryTags,
      inboundArticle ? inboundArticle.summaryTag : '',
    ].filter(Boolean);
    let effectiveText = [rawText, ...extraSummaryParts].filter(Boolean).join(' ').trim()
      || (inboundImages.length > 0 ? '[图片]' : (isPat ? '[拍了拍你]' : (hasForwardInput ? '[转发消息]' : '')));
    if (!effectiveText && !isRecallEvent) {
      return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'empty_text' } };
    }

    const msgId = String(body.msg_id ?? body.msgId ?? '').trim().slice(0, 180);
    if (msgId && !isRecallEvent) {
      if (seenMsgIds.has(msgId)) {
        return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'duplicate_msg_id' } };
      }
      if (inflightMsgIds.has(msgId)) {
        return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'duplicate_inflight' } };
      }
    }

    const groupUpsert = isGroup
      ? idStore.upsert({ wxKey: rawChatId, displayName: chatTitle, accountId: runtimeState.account, isGroup: true, deferSave: true })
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
      const cachedNick = candidates.map(n => sanitizeDisplayName(n || '', 48))
        .find(n => !isRawWxidLike(n, rawSenderId));
      if (cachedNick) senderName = cachedNick;
    }
    if (groupUpsert?.dirty || senderUpsert.dirty) {
      scheduleContactsFlush();
    }

    const activeChatRecord = isGroup ? groupUpsert.record : senderUpsert.record;
    const groupNumId = isGroup ? groupUpsert.record.id : 0;
    const senderNumId = senderUpsert.record.id;
    const targetNumId = isGroup ? groupNumId : senderNumId;
    const sessionKey = isGroup ? `wechat:group:${groupNumId}` : `wechat:private:${senderNumId}`;
    const inboundQuotesMsgId = String(body.quote_msg_id ?? body.quoteMsgId ?? '').trim().slice(0, 180);

    if (isGroup && !isRawWxidLike(senderName, rawSenderId)) {
      noteObservedGroupMember(groupNumId, senderNumId, senderName, String(body.sender_card ?? body.senderCard ?? '').trim(), rawSenderId);
    }
    if (isRecallEvent) {
      const stRecall = typeof getSocialV2State === 'function' ? getSocialV2State(sessionKey) : null;
      return handleWhaleInboundRecallNotice({ body, sessionKey, st: stRecall, senderName, rawSenderId, saveSocialV2State });
    }
    const inboundForward = hasForwardInput
      ? ingestWhaleInboundForward({ body, sessionKey, whaleForwardStore, seenForwardIds, stateDir, isLoopback })
      : null;
    if (inboundForward) {
      effectiveText = effectiveText === '[转发消息]' ? inboundForward.summaryTag : `${effectiveText} ${inboundForward.summaryTag}`;
    }
    if (sessionTransportMap) {
      sessionTransportMap.set(sessionKey, 'wechat');
    }
    if (wechatEntityIds) {
      if (isGroup) wechatEntityIds.groups?.add?.(String(groupNumId));
      wechatEntityIds.friends?.add?.(String(senderNumId));
    }

    runtimeState.lastMessageAt = Date.now();
    runtimeState.totalInbound += 1;

    const rawOwnerCfg = String(cfg.wechat?.ownerWechatId || '').trim().toLowerCase();
    const isOwnerSpeaker = Boolean(
      isOwnerUser(String(senderNumId), 'wechat')
      || isOwnerUser(rawSenderId, 'wechat')
      || (!isGroup && isOwnerUser(rawChatId, 'wechat'))
      || (rawOwnerCfg && (
        rawOwnerCfg === String(senderNumId)
        || rawOwnerCfg === rawSenderId.toLowerCase()
        || (!isGroup && rawOwnerCfg === rawChatId.toLowerCase())
        || rawOwnerCfg === senderName.toLowerCase()
      )),
    );
    const isOwnerPrivate = !isGroup && isOwnerSpeaker;

    const cmdRes = tryHandleOwnerAdminCommand(effectiveText, { sessionKey, isOwnerSpeaker });
    if (cmdRes) {
      if (msgId) rememberMsgId(msgId);
      return { status: 200, payload: cmdRes };
    }

    const rs = readRoleState() || {};
    if (socialV2?.paused || rs.mode === 'silent') {
      return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'paused_or_silent' } };
    }

    const modeNow = getCurrentMode();
    if (modeNow === 'closed-agent' && !isOwnerPrivate) {
      return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'closed_agent_mode' } };
    }

    const isWhitelisted = isOwnerPrivate
      || wCfg.bypassWhitelist === true
      || isCandidateAllowedByWhitelist(
        isGroup ? 'group' : 'private',
        [
          String(targetNumId),
          activeChatRecord?.wxid,
          activeChatRecord?.key,
          activeChatRecord?.wechatId,
          rawChatId,
        ],
        cfg,
      );
    if (!isWhitelisted) {
      return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'not_in_whitelist' } };
    }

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
    if (extInbound.handled) return extInbound.outcome;
    const effectiveBuiltinText = extInbound.rewrittenBuiltinSlash || effectiveText;

    // ── 微信 4.x 0-Token 海豹（SealDice）跑团指令与短局桌游双端同权路由 ─────────
    const explicitAtSelf = Boolean(body.at_me === true || body.atMe === true);
    if (trpgStore?.logs?.getActiveLog?.(sessionKey) && !/^[.。]\s*log\b/i.test(effectiveBuiltinText)) {
      try {
        trpgStore.logs.appendLine(sessionKey, {
          senderName,
          userId: String(senderNumId),
          text: effectiveText,
          isSelf: false,
        });
      } catch {}
    }

    if (trpgStore && (effectiveBuiltinText.startsWith('.') || effectiveBuiltinText.startsWith('。') || (explicitAtSelf && /[.。]/.test(effectiveBuiltinText)))) {
      const trpgRes = handleTrpgCommand({
        text: effectiveBuiltinText,
        sessionKey,
        userId: String(senderNumId),
        senderName,
        store: trpgStore,
        config: cfg.socialV2?.trpg,
        explicitAtSelf,
        isOwner: isOwnerSpeaker,
      });
      if (trpgRes?.handled) {
        recordConversationHistory({
          sessionKey,
          isGroup,
          groupNumId,
          senderNumId,
          senderName,
          text: effectiveText,
          isOwner: isOwnerSpeaker,
          isDirectToBot: true,
          isSelf: false,
        });
        if (trpgRes.privateReply && isGroup) {
          try { enqueueAsyncTextMessage({ target: senderUpsert.record, text: trpgRes.privateReply }); } catch {}
        }
        const pubText = String((!isGroup && trpgRes.privateReply) ? trpgRes.privateReply : (trpgRes.publicReply || '')).trim();
        if (pubText) {
          recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId: 'self',
            senderName: primaryWechatSelfName(cfg.wechat?.selfName) || '我',
            text: pubText,
            isOwner: false,
            isDirectToBot: false,
            isSelf: true,
          });
          if (trpgStore?.logs?.getActiveLog?.(sessionKey) && !/^[.。]\s*log\b/i.test(effectiveBuiltinText)) {
            try {
              trpgStore.logs.appendLine(sessionKey, {
                senderName: cfg.wechat?.selfName || '骰娘',
                userId: 'self',
                text: pubText,
                isSelf: true,
              });
            } catch {}
          }
          runtimeState.totalReplied += 1;
        }
        if (msgId) rememberMsgId(msgId);
        return {
          status: 200,
          payload: {
            ok: true,
            action: pubText ? 'reply' : 'ignore',
            reply: pubText,
            bubbles: pubText ? [pubText] : [],
            commandType: 'trpg',
          },
        };
      }
    }

    let tabletopAiDirective = '';
    if (trpgStore?.tabletop) {
      const ttRes = trpgStore.tabletop.handleIncomingMessage({
        text: effectiveBuiltinText,
        sessionKey,
        kind: isGroup ? 'group' : 'private',
        userId: String(senderNumId),
        senderName,
        isOwner: isOwnerSpeaker,
        config: cfg.socialV2?.tabletop,
        aiHostAvailable: Boolean(getDshReady() && cfg.socialV2?.tabletop?.aiHost !== false),
      });
      if (ttRes?.handled) {
        if (Array.isArray(ttRes.privateReplies) && ttRes.privateReplies.length > 0) {
          for (const pr of ttRes.privateReplies) {
            if (!pr?.userId || !pr?.text) continue;
            if (!isGroup && String(pr.userId) === String(senderNumId) && ttRes.targetSessionKey && ttRes.targetSessionKey !== sessionKey) {
              continue;
            }
            try {
              enqueueAsyncTextMessage({
                target: `wechat:private:${pr.userId}`,
                text: pr.text,
              });
            } catch {}
          }
        }
        if (ttRes.targetSessionKey && ttRes.targetSessionKey !== sessionKey && ttRes.publicReply) {
          try {
            enqueueAsyncTextMessage({
              target: ttRes.targetSessionKey,
              text: ttRes.publicReply,
            });
          } catch {}
          const dmAck = Array.isArray(ttRes.privateReplies)
            ? ttRes.privateReplies.find((p) => String(p?.userId) === String(senderNumId))?.text || ''
            : '';
          if (msgId) rememberMsgId(msgId);
          if (dmAck) runtimeState.totalReplied += 1;
          return {
            status: 200,
            payload: {
              ok: true,
              action: dmAck ? 'reply' : 'ignore',
              reply: dmAck,
              bubbles: dmAck ? [dmAck] : [],
              commandType: 'tabletop',
            },
          };
        }
        if (ttRes.aiHostDirective) {
          tabletopAiDirective = String(ttRes.aiHostDirective);
        } else {
          recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId,
            senderName,
            text: effectiveText,
            isOwner: isOwnerSpeaker,
            isDirectToBot: true,
            isSelf: false,
          });
          const pubText = String(ttRes.publicReply || '').trim();
          if (pubText) {
            recordConversationHistory({
              sessionKey,
              isGroup,
              groupNumId,
              senderNumId: 'self',
              senderName: primaryWechatSelfName(cfg.wechat?.selfName) || '我',
              text: pubText,
              isOwner: false,
              isDirectToBot: false,
              isSelf: true,
            });
            runtimeState.totalReplied += 1;
          }
          if (msgId) rememberMsgId(msgId);
          return {
            status: 200,
            payload: {
              ok: true,
              action: pubText ? 'reply' : 'ignore',
              reply: pubText,
              bubbles: pubText ? [pubText] : [],
              commandType: 'tabletop',
            },
          };
        }
      }
    }

    if (extInbound.rewrittenBuiltinSlash && !tabletopAiDirective && !isOwnerSpeaker) {
      if (msgId) rememberMsgId(msgId);
      return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'non_owner_slash_ignored' } };
    }

    const activeRoleName = resolveSessionRole(sessionKey) || rs.role || '';
    const displaySelfName = primaryWechatSelfName(cfg.wechat?.selfName) || '我';
    const selfNames = collectWechatSelfAliases({ selfName: cfg.wechat?.selfName, activeRoleName, bodySelfNames: body.self_names, wakeKeywords: cfg.socialV2?.wake?.triggers?.keywords });
    const lowerText = effectiveText.toLowerCase();
    const nameCalled = [...selfNames].some((n) => lowerText.includes(n));
    const isAddressed = !isGroup || Boolean(tabletopAiDirective) || explicitAtSelf || body.reply_to_bot === true || body.replyToBot === true || isPat || nameCalled;
    const wxSpeakerKey = String(senderNumId || rawSenderId || senderName || '').trim();
    const followupRes = (isGroup && !isAddressed) ? evaluateWechatGroupFollowup(getSocialV2State(sessionKey), wxSpeakerKey, { text: effectiveText, explicitAtSelf }) : { isFollowup: false };
    const isFollowup = Boolean(followupRes?.isFollowup);

    if (isGroup && !isAddressed) {
      const rcCfg = normalizeRepeatChainConfig(cfg.socialV2?.repeatChain);
      const sessionWakeOv = typeof resolveSessionWakeOverride === 'function'
        ? resolveSessionWakeOverride(sessionKey)
        : null;
      const isWechatMutedOrSilent = sessionWakeOv?.preset === 'muted' || sessionWakeOv?.preset === 'silent';
      const isWechatAtOnly = (wCfg.groupRequireAt !== false && !(wCfg.freeChatChance > 0))
        || sessionWakeOv?.preset === 'at_only';
      if (repeatChain && rcCfg.enabled && !isWechatMutedOrSilent && (!isWechatAtOnly || rcCfg.allowInAtOnly)) {
        const hasInboundMedia = inboundImages.length > 0
          || (Array.isArray(inboundRich?.mediaItems) && inboundRich.mediaItems.length > 0);
        const repeatSampleText = hasInboundMedia ? '' : effectiveText;
        if (msgId) rememberMsgId(msgId);
        const hit = repeatChain.observe(
          sessionKey,
          String(senderNumId || rawSenderId || senderName || '').trim(),
          repeatSampleText,
          rcCfg,
          Date.now(),
        );
        if (hit?.shouldRepeat && hit.text) {
          recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId,
            senderName,
            text: effectiveText,
            isOwner: isOwnerSpeaker,
            isDirectToBot: false,
            isSelf: false,
          });
          recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId: 'self',
            senderName: displaySelfName,
            text: hit.text,
            isOwner: false,
            isDirectToBot: false,
            isSelf: true,
          });
          runtimeState.totalReplied += 1;
          if (msgId) rememberMsgId(msgId);
          appendActivity(`${sessionKey} [repeat_chain] 微信群 0 Token 跟风复读：${hit.text}`);
          log(`[repeat_chain] ${sessionKey} 微信群触发 0 Token 跟风复读: ${hit.text}`);
          return {
            status: 200,
            payload: {
              ok: true,
              action: 'reply',
              reply: hit.text,
              bubbles: [hit.text],
              commandType: 'repeat_chain',
            },
          };
        }
      }
      let ignoreReason = '';
      if (wCfg.groupRequireAt !== false && !isFollowup) {
        if (!(wCfg.freeChatChance > 0 && Math.random() < wCfg.freeChatChance)) {
          ignoreReason = 'group_require_at';
        }
      }
      if (!ignoreReason && silenceJudge) {
        const liveCfg = typeof getCfg === 'function' ? getCfg() : {};
        const sjDriver = liveCfg?.socialV2?.silenceJudge?.judgeDriver || 'hybrid';
        const useLlmSj = Boolean(
          sjDriver !== 'rule-only'
          && liveCfg?.semanticAux?.enabled
          && (liveCfg?.semanticAux?.llmSilenceJudgeEnabled || sjDriver === 'llm-all')
          && typeof semanticAux?.judgeSilenceWithLlm === 'function'
        );
        const sj = typeof silenceJudge.evaluateAsync === 'function'
          ? await silenceJudge.evaluateAsync({
              backgroundShadow: true,
              key: sessionKey,
              reason: 'wechat_free_chat',
              text: effectiveText,
              isDirect: false,
              llmJudge: useLlmSj ? (args) => semanticAux.judgeSilenceWithLlm(args) : null,
            })
          : silenceJudge.evaluate?.({ key: sessionKey, reason: 'wechat_free_chat', text: effectiveText, isDirect: false });
        if (sj?.blocked || sj?.shouldSilence) {
          ignoreReason = 'silence_judge';
        }
      }
      if (ignoreReason) {
        recordConversationHistory({
          sessionKey,
          isGroup,
          groupNumId,
          senderNumId,
          senderName,
          text: effectiveText,
          isOwner: isOwnerSpeaker,
          isDirectToBot: false,
          isSelf: false,
        });
        if (msgId) rememberMsgId(msgId);
        return { status: 200, payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: ignoreReason } };
      }
    }

    // Speedup 2 & Issue #238：支持 lazyInboundMedia 懒加载落盘（0 额外 describeImageFn 回合）与外部多模态直通
    let promptUserText = effectiveText;
    const recordedMediaItems = [...inboundRich.mediaItems];
    if (inboundImages.length > 0) {
      const useLazyMedia = wCfg.lazyInboundMedia === true && Boolean(stateDir);
      const useDirectMultimodal = !useLazyMedia
        && typeof canDirectInlineImagesFn === 'function'
        && typeof stageInboundImageFn === 'function'
        && Boolean(canDirectInlineImagesFn());
      if (useLazyMedia) {
        const lazyImgs = stageWhaleLazyImagesToMediaCache({ inboundImages, stateDir });
        recordedMediaItems.push(...lazyImgs);
        const refHint = msgId ? ` (messageId=${msgId}，需看原图可调 qq_get_message_images)` : '';
        promptUserText = `${effectiveText}${refHint}`;
      } else if (useDirectMultimodal) {
        const stagedNames = (await Promise.all(
          inboundImages.map(async (img) => {
            try {
              const sha = createHash('sha256').update(img.buf).digest('hex');
              const fp = await stageInboundImageFn({ buf: img.buf, mimeType: img.fmt.mime, sha256: sha });
              return fp ? path.basename(fp) : '';
            } catch {
              return '';
            }
          }),
        )).filter(Boolean);
        if (stagedNames.length > 0) {
          const inlineTag = `[已内联微信图片画面: ${stagedNames.join(', ')}]`;
          promptUserText = (!rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText))
            ? inlineTag
            : `${rawText} ${inlineTag}`;
          effectiveText = (!rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText))
            ? '[图片]'
            : `${rawText} [图片]`;
        }
      } else if (typeof describeImageFn === 'function') {
        const visionPrompt = rawText && !/^\[(?:图片|动画表情|表情)\]$/.test(rawText)
          ? `用户附带文字「${rawText.slice(0, 120)}」，请客观描述这张微信图片或表情包的主体、情绪与文字细节。`
          : '简短描述这张微信图片或表情包的主体、情绪和文字，看不清请直说。';
        const descs = (await Promise.all(
          inboundImages.map(async (img) => {
            try {
              const desc = await describeImageFn({
                base64: img.buf.toString('base64'),
                mimeType: img.fmt.mime,
                prompt: visionPrompt,
                sha256: createHash('sha256').update(img.buf).digest('hex'),
              });
              return String(desc || '').trim().slice(0, 600);
            } catch {
              return '';
            }
          }),
        )).filter(Boolean);
        if (descs.length > 0) {
          const visionBlock = descs.map((d, idx) => (descs.length > 1 ? `[图片${idx + 1}: ${d}]` : `[图片: ${d}]`)).join(' ');
          effectiveText = (!rawText || /^\[(?:图片|动画表情|表情)\]$/.test(rawText))
            ? visionBlock
            : `${rawText} ${visionBlock}`;
          promptUserText = effectiveText;
        }
      }
    }
    if (inboundArticle?.articleMarkdown && msgId) {
      promptUserText = `${promptUserText}（如需阅读完整文章正文可调 qq_get_message_detail(messageId="${msgId}")）`;
    }

    recordConversationHistory({
      sessionKey,
      isGroup,
      groupNumId,
      senderNumId,
      senderName,
      text: effectiveText,
      isOwner: isOwnerSpeaker,
      isDirectToBot: isAddressed,
      isSelf: false,
      messageId: msgId,
      quotedMessageId: inboundQuotesMsgId,
      media: recordedMediaItems,
      forwardIds: inboundForward ? [inboundForward.forwardId] : [],
      articleMarkdown: inboundArticle?.articleMarkdown || '',
    });

    if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
      try { onOwnerCrossChannelBubble(sessionKey, 'in', effectiveText); } catch {}
    }

    if (!getDshReady() || typeof waitLearnerTurn !== 'function') {
      return { status: 503, payload: { ok: false, error: 'AI 推理引擎尚未就绪，请先打开 Antigravity 客户端或检查外部 API 配置' } };
    }

    const maybeSettleTabletopSoup = (replyStr) => {
      if (tabletopAiDirective && trpgStore?.tabletop && hasSoupReveal(replyStr)) {
        try {
          const settled = trpgStore.tabletop.settleSolvedSoup?.(sessionKey);
          if (settled?.closingNotice) {
            enqueueAsyncTextMessage({ target: activeChatRecord, text: settled.closingNotice });
          }
        } catch {}
      }
    };

    const executeTurn = async () => {
      const api = getApi();
      const turnSessionId = `whale-wx:${sessionKey}`;
      try {
        api?.prewarmSessionForUpcomingTurn?.(turnSessionId, { reason: 'whale_webhook_inbound' });
      } catch {}
      const prevChain = genericChannelLocks.get(turnSessionId) || Promise.resolve();
      let releaseLock;
      const nextChain = new Promise((r) => { releaseLock = r; });
      const chainEntry = prevChain.then(() => nextChain);
      genericChannelLocks.set(turnSessionId, chainEntry);
      let lockHeldByAsyncTail = false;
      await prevChain;

      try {
        learnerSessions.add(turnSessionId);
        await api.sessions.create({ sessionId: turnSessionId, agentPreset: cfg.slang?.learnerPreset || 'qq-chat' });
        api.events.follow?.(turnSessionId);
        await ensureChatModel(turnSessionId, sessionKey);

        const rot = (getIsAgyBackend() && typeof api.checkAndRotateIfNeeded === 'function')
          ? api.checkAndRotateIfNeeded(turnSessionId)
          : { rotated: false };
        const ctxStats = (getIsAgyBackend() && typeof api.getSessionContextStats === 'function')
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
              } else {
                const meta = extractRoleMetadata(rawRoleDoc, activeRoleName);
                const rawAnchor = meta.anchor || synthesizeFallbackRoleAnchor(rawRoleDoc, activeRoleName);
                const anchor = expandRoleMacros(rawAnchor, macroVars);
                roleSection = anchor ? `【当前角色】${activeRoleName}（灵魂锚点：${anchor}）` : `【当前角色】${activeRoleName}`;
              }
            }
          } catch {}
        }

        const ownerInterop = isOwnerPrivate ? getOwnerInteropContext() : null;
        const sqliteBlock = (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false)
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

        const st = getSocialV2State(sessionKey);
        const rawRecentSlice = Array.isArray(st?.recentMessages) ? st.recentMessages.slice(-10, -1) : [];

        const quoteNote = body.reply_to_name
          ? `（引用了 ${sanitizeUntrustedText(String(body.reply_to_name))} 的消息）`
          : '';
        const groupStyleBlock = (isGroup && typeof groupStyleManager?.buildPromptInjection === 'function') ? String(groupStyleManager.buildPromptInjection(sessionKey) || '').trim() : '';
        const sceneTitle = isGroup
          ? `微信群聊「${sanitizeUntrustedText(chatTitle)}」${isAddressed ? '（对方正在直接找你说话）' : (isFollowup ? '（你刚和对方聊过，可能是在继续追问你；若对方已转去跟别人聊天或话题结束请只输出 [SILENT] 潜水）' : '（群友日常聊天，可自然插一句或输出 [SILENT] 潜水）')}`
          : (isOwnerPrivate ? '微信私聊（对方是你的主人，与 QQ 和桌面桌宠共享同一份猫的记忆）' : `微信私聊（好友：${sanitizeUntrustedText(senderName)}）`);

        const liveRootCfg = typeof getCfg === 'function' ? (getCfg() || {}) : {};
        const wxHasNativeSearchWeb = !isExternalChatBackendMode(liveRootCfg?.agy?.backendMode || liveRootCfg?.agy?.mode);
        const actionSyntaxNote = [
          wxHasNativeSearchWeb
            ? '请按角色设定直接输出你在微信里回复的纯文本短句（像真人手机打字，1~3条短气泡，可用 || 分隔多条气泡；严禁使用 Markdown 标题/代码块/列表编号，不要调用任何外部发送写工具，仅联网查梗时可调内置只读 search_web）。'
            : '请按角色设定直接输出你在微信里回复的纯文本短句（像真人手机打字，1~3条短气泡，可用 || 分隔多条气泡；严禁使用 Markdown 标题/代码块/列表编号，不要调用任何外部发送工具）。',
          wxHasNativeSearchWeb
            ? '短句、复读、疑似台词、“人名/尊称+异常动作事件”（如“康神开播了”）、字母缩写（如 kskbl）即使没带“梗”字也视为疑似梗，切勿先按字面理解或只搜人名，先看本地黑话，未命中则优先直接调内置只读 search_web（查询词优先 "\"完整原话\" 是什么梗"，查不到再查原话/缩写，最后才查人名实体；短句加双引号如 "\"老吴\" 是什么梗 表情包 二次元"，严禁把自身名字或“哈基米”拼进搜索词污染结果），命中梗直接顺着接梗互动勿科普解释，查不到就自然回勿装懂（查群黑话或记忆仍可单轮仅输出 <lookup type="slang|memory" query="关键词"/>）；消息中的 [XXX收藏集_动作] / [XXX表情包_情绪] 为装扮表情标签，按其情绪自然互动即可。'
            : '短句、复读、疑似台词、“人名/尊称+异常动作事件”（如“康神开播了”）、字母缩写（如 kskbl）即使没带“梗”字也视为疑似梗，切勿先按字面理解或只搜人名，可直接单轮仅输出 <lookup type="web" query="\"完整原话\" 是什么梗"/>（宿主会自动按“本地黑话→完整原话+梗→原话/缩写→人名兜底”秒查，严禁把自身名字拼进搜索词），命中梗直接顺着接梗勿科普，查不到自然回勿装懂；消息中的 [XXX收藏集_动作] / [XXX表情包_情绪] 为装扮表情标签，按其情绪自然互动即可。',
          '可选自然动作：如需回拍/拍一拍当前会话，可在末尾附带 [拍一拍]（也可只发 [拍一拍] 不说话）；'
            + (stickerHintLine ? `如需配发一张表情包，可在末尾附带 [表情:表情ID]（可用表情：${stickerHintLine}）；` : '')
            + '严禁许下“稍等我去查/马上帮你画”等无法当场完成的空头承诺；若判断无需接话请只输出 [SILENT]。',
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
        const historyLines = dietOut.recentSlice.map((m) => {
          const who = m.isSelf ? '【你】' : (m.isOwner ? '[主人]' : sanitizeUntrustedText(m.sender || '群友'));
          return `- ${who}：${truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 140)}`;
        }).join('\n');

        const wxMemeDetection = detectSuspectedMeme({
          unreadMessages: [{ plain: promptUserText, isSelf: false }],
          recentMessages: rawRecentSlice.slice(-4),
          isPrivate: !isGroup,
          isOwner: Boolean(isOwnerPrivate),
          directedWake: !isGroup || Boolean(isAddressed),
        });
        const wxSuspectedMemeHint = wxMemeDetection.suspected
          ? buildSuspectedMemeTurnHint(wxMemeDetection, { hasNativeSearchWeb: wxHasNativeSearchWeb }).trim()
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
        ].filter(Boolean).join('\n\n');

        const enableStreamFirstBubble = Boolean(wCfg.streamFirstBubble === true || body.stream_async === true);
        const isTextSensitive = (txt) => {
          if (!txt) return false;
          const tokPrefixLeak = Boolean(
            wCfg.inboundToken && wCfg.inboundToken.length >= 12 && txt.includes(wCfg.inboundToken.slice(0, 12)),
          );
          return SENSITIVE_RE.test(txt) || hasKnownTokenFragment(txt) || tokPrefixLeak;
        };

        const firstRun = await runSingleLearnerPrompt(
          api,
          turnSessionId,
          fullPrompt,
          wCfg.replyTimeoutMs || 120_000,
          `[微信4.x] ${senderName}：${effectiveText.slice(0, 60)}`,
          enableStreamFirstBubble
            ? {
                onFirstBubble: (candidateRaw) => {
                  if (detectEmptyToolPromise(candidateRaw, { nonSendToolCount: 0, alreadyRetried: false }).matched) {
                    return '';
                  }
                  const candParsed = parseWhaleModelReply(candidateRaw);
                  if (candParsed.silent || candParsed.bubbles.length === 0) return '';
                  const firstText = redactKnownTokensOnly(candParsed.bubbles[0] || '').trim();
                  if (!firstText || isTextSensitive(firstText)) return '';
                  return firstText;
                },
              }
            : undefined,
        );
        if (!firstRun.ok) {
          return { status: 500, payload: { ok: false, error: firstRun.error } };
        }
        if (firstRun.earlyFirstBubble && firstRun.fullTurnPromise) {
          const earlyBubble = firstRun.earlyFirstBubble;
          const earlyRawPrefix = String(firstRun.earlyRawPrefix || '');
          lockHeldByAsyncTail = true;
          if (msgId) rememberMsgId(msgId);
          runtimeState.totalReplied += 1;
          void firstRun.fullTurnPromise
            .then(async (completedRaw) => {
              const rawStr = String(completedRaw || '');
              const fullParsed = parseWhaleModelReply(rawStr);
              // Bug 1b 修复：优先按首泡流式消费的原始前缀与 `||` 分隔符精确截取未消费尾部，
              // 彻底杜绝因末尾手账/表情/拍一拍标签剥离或 splitForQQ 断句导致首泡被重复入队发送。
              let tailBubbles = [];
              let slicedByDelimiter = false;
              if (earlyRawPrefix && rawStr.startsWith(earlyRawPrefix)) {
                const afterPrefix = rawStr.slice(earlyRawPrefix.length);
                const tailSource = afterPrefix.replace(/^\s*\|\|/, '').trim();
                slicedByDelimiter = true;
                if (tailSource) {
                  const tailParsed = parseWhaleModelReply(tailSource);
                  tailBubbles = tailParsed.bubbles
                    .map((b) => redactKnownTokensOnly(b).trim())
                    .filter((b) => Boolean(b && !isTextSensitive(b)));
                }
              }
              if (!slicedByDelimiter) {
                const allSafe = fullParsed.bubbles.map((b) => redactKnownTokensOnly(b).trim()).filter(Boolean);
                let skippedFirst = false;
                for (let i = 0; i < allSafe.length; i += 1) {
                  const cur = allSafe[i];
                  if (!skippedFirst && (cur === earlyBubble || cur.startsWith(earlyBubble) || earlyBubble.startsWith(cur))) {
                    skippedFirst = true;
                    const rem = cur.length > earlyBubble.length && cur.startsWith(earlyBubble)
                      ? cur.slice(earlyBubble.length).trim()
                      : '';
                    if (rem && !isTextSensitive(rem)) tailBubbles.push(rem);
                    continue;
                  }
                  if (!isTextSensitive(cur)) tailBubbles.push(cur);
                }
              }
              for (const tb of tailBubbles) {
                try { enqueueAsyncTextMessage({ target: activeChatRecord, text: tb }); } catch {}
              }
              let tailSticker = false;
              if (fullParsed.stickerRef && typeof resolveStickerBufferFn === 'function') {
                try {
                  const stkData = await resolveStickerBufferFn(fullParsed.stickerRef, sessionKey);
                  if (stkData?.buffer) {
                    enqueueStickerOrImageBuffer({
                      target: activeChatRecord,
                      buffer: stkData.buffer,
                      hintId: stkData.id || fullParsed.stickerRef,
                      initialStatus: 'pending',
                    });
                    tailSticker = true;
                  }
                } catch {}
              }
              if (fullParsed.pat) {
                try {
                  enqueuePatAction(activeChatRecord);
                  runtimeState.totalPatsSent += 1;
                } catch {}
              }
              if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
                try {
                  sqliteMemory.applyRoleBondTagsForSession?.(sessionKey, rawStr, { roleName: activeRoleName, userId: String(senderNumId), peerName: userLabel, ownerInterop });
                } catch {}
              }
              const joinedAllText = [earlyBubble, ...tailBubbles].join('\n');
              maybeSettleTabletopSoup(joinedAllText);
              const summaryParts = [joinedAllText, tailSticker ? `[表情包:${fullParsed.stickerRef}]` : '', fullParsed.pat ? '[拍一拍]' : ''].filter(Boolean).join(' ');
              recordConversationHistory({ sessionKey, isGroup, groupNumId, senderNumId: 'self', senderName: cfg.wechat?.selfName || '我', text: summaryParts, isOwner: false, isDirectToBot: false, isSelf: true });
              if (trpgStore?.logs?.getActiveLog?.(sessionKey)) {
                try {
                  trpgStore.logs.appendLine(sessionKey, {
                    senderName: displaySelfName,
                    userId: 'self',
                    text: summaryParts,
                    isSelf: true,
                  });
                } catch {}
              }
              if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
                try { onOwnerCrossChannelBubble(sessionKey, 'out', summaryParts); } catch {}
              }
              appendActivity(`[微信4.x·流式首泡] ${chatTitle} · ${senderName} -> ${summaryParts.slice(0, 50)}`);
            })
            .catch(() => {})
            .finally(() => {
              releaseLock?.();
              if (genericChannelLocks.get(turnSessionId) === chainEntry) genericChannelLocks.delete(turnSessionId);
            });
          return {
            status: 200,
            payload: {
              ok: true,
              action: 'reply',
              reply: earlyBubble,
              bubbles: [earlyBubble],
              streamedFirstBubble: true,
              sessionKey,
              role: activeRoleName,
            },
          };
        }
        let rawReply = firstRun.rawReply;

        const wxLookupEnv = parseV2FastEnvelope(rawReply);
        if (wxLookupEnv?.kind === 'lookup') {
          const effWebLookupFn = typeof webLookupFn === 'function'
            ? webLookupFn
            : (q, opts) => lookupMemeOnline(q, { ...opts, root: path.resolve(stateDir, '..'), selfNames: [wCfg.selfName, liveRootCfg?.wechat?.selfName, liveRootCfg?.workspaceTitle].filter(Boolean) });
          const lkp = await executeHostLookupAsync({
            lookupEnv: wxLookupEnv,
            key: sessionKey,
            sqliteMemory,
            querySlangFn,
            webLookupFn: effWebLookupFn,
            onlineSlangFallback: cfg.slang?.onlineLookup !== false,
            sanitize: sanitizeUntrustedText,
          });
          log(`[whale-wechat] 🔍 微信 4.x 原位代查 <lookup type="${lkp.lookupType}" query="${lkp.query}"/> (${sessionKey}, 来源=${lkp.source || 'local'}, 命中 ${lkp.hitCount} 条)`);
          const wxLookupPrompt = [
            `<lookup-result type="${lkp.lookupType}" query="${String(lkp.query || '').replace(/"/g, "'")}" hits="${lkp.hitCount}" source="${lkp.source || 'local'}">`,
            lkp.bodyText,
            '</lookup-result>',
            '以上为宿主为你实时检索到的梗/记忆参考（严禁再次输出 <lookup/> 或任何 XML 标签，不要贴网址）。请立即按角色设定直接输出你在微信里回复的纯文本短句（可用 || 分隔多条短气泡，无需接话只输出 [SILENT]）：',
          ].join('\n');
          const hop2Run = await runSingleLearnerPrompt(
            api,
            turnSessionId,
            wxLookupPrompt,
            Math.min(45_000, wCfg.replyTimeoutMs || 60_000),
            `[微信4.x·查梗续写] ${lkp.query || senderName}`,
          ).catch(() => null);
          if (hop2Run?.ok && hop2Run.rawReply.trim()) {
            rawReply = hop2Run.rawReply;
          }
        }

        const emptyCheck = detectEmptyToolPromise(rawReply, { nonSendToolCount: 0, alreadyRetried: false });
        if (emptyCheck.matched) {
          log(`[whale-wechat] 拦截疑似空头承诺 (${sessionKey}: "${emptyCheck.matchedPhrase}")，发起单次当场修正`);
          const nudgePrompt = buildEmptyPromiseNudgePrompt({
            matchedPhrase: emptyCheck.matchedPhrase,
            mode: 'whale-sync',
          });
          const retryRun = await runSingleLearnerPrompt(
            api,
            turnSessionId,
            nudgePrompt,
            Math.min(35_000, wCfg.replyTimeoutMs || 60_000),
            `[微信4.x·防空头承诺修正] ${senderName}`,
          ).catch(() => null);
          if (retryRun?.ok && retryRun.rawReply.trim()) {
            rawReply = retryRun.rawReply;
          }
        }

        if (sqliteMemory && cfg.socialV2?.memoryV2?.enabled !== false) {
          try {
            sqliteMemory.applyRoleBondTagsForSession?.(sessionKey, String(rawReply || ''), {
              roleName: activeRoleName,
              userId: String(senderNumId),
              peerName: userLabel,
              ownerInterop,
            });
          } catch {}
        }

        const parsed = parseWhaleModelReply(String(rawReply || ''));
        let stagedStickerJob = null;
        if (parsed.stickerRef && typeof resolveStickerBufferFn === 'function') {
          try {
            const stkData = await resolveStickerBufferFn(parsed.stickerRef, sessionKey);
            if (stkData?.buffer) {
              stagedStickerJob = enqueueStickerOrImageBuffer({
                target: activeChatRecord,
                buffer: stkData.buffer,
                hintId: stkData.id || parsed.stickerRef,
                initialStatus: 'pending',
              });
            }
          } catch (stkErr) {
            log(`[whale-wechat] 解析同步表情包 "${parsed.stickerRef}" 失败: ${stkErr?.message ?? stkErr}`);
          }
        }

        let stickerCommitted = false;
        try {
        const wantPat = Boolean(parsed.pat);
        const patId = wantPat ? `pat_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}` : '';

        if (parsed.silent && !wantPat && !stagedStickerJob) {
          if (msgId) rememberMsgId(msgId);
          return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'model_silent' },
          };
        }

        const joined = parsed.bubbles.join('\n');
        const tokPrefixLeak = Boolean(wCfg.inboundToken && wCfg.inboundToken.length >= 12 && joined.includes(wCfg.inboundToken.slice(0, 12)));
        if (joined && (SENSITIVE_RE.test(joined) || hasKnownTokenFragment(joined) || tokPrefixLeak)) {
          log(`[whale-wechat] 拦截疑似含敏感信息的出站回复 (${sessionKey})`);
          if (stagedStickerJob?.cleanupOnFinish) {
            unlinkQuietly(stagedStickerJob.stagedFilePath);
            stickerJobs.delete(stagedStickerJob.id);
          }
          return {
            status: 200,
            payload: { ok: true, action: 'ignore', reply: '', bubbles: [], reason: 'sensitive_guard_blocked' },
          };
        }

        const safeBubbles = parsed.bubbles.map((b) => redactKnownTokensOnly(b).trim()).filter(Boolean);
        const hasTextBubbles = safeBubbles.length > 0;
        const stickerOnly = !hasTextBubbles && Boolean(stagedStickerJob);
        const joinedSafeText = hasTextBubbles ? safeBubbles.join('\n') : '';
        if (joinedSafeText) maybeSettleTabletopSoup(joinedSafeText);
        const historySummary = [
          joinedSafeText,
          stagedStickerJob ? `[表情包:${parsed.stickerRef}]` : '',
          wantPat ? '[拍一拍]' : '',
        ].filter(Boolean).join(' ');

        if (historySummary) {
          recordConversationHistory({
            sessionKey,
            isGroup,
            groupNumId,
            senderNumId: 'self',
            senderName: displaySelfName,
            text: historySummary,
            isOwner: false,
            isDirectToBot: false,
            isSelf: true,
          });
          if (trpgStore?.logs?.getActiveLog?.(sessionKey)) {
            try {
              trpgStore.logs.appendLine(sessionKey, {
                senderName: displaySelfName,
                userId: 'self',
                text: historySummary,
                isSelf: true,
              });
            } catch {}
          }
          if (isOwnerPrivate && typeof onOwnerCrossChannelBubble === 'function') {
            try { onOwnerCrossChannelBubble(sessionKey, 'out', historySummary); } catch {}
          }
        }
        if (msgId) rememberMsgId(msgId);
        if (isGroup && wxSpeakerKey) recordWechatCatchReply(st, wxSpeakerKey);
        runtimeState.totalReplied += 1;
        if (wantPat) runtimeState.totalPatsSent += 1;
        appendActivity(`[微信4.x] ${chatTitle} · ${senderName} -> ${historySummary.slice(0, 50)}`);

        if (!hasTextBubbles && !stagedStickerJob && wantPat) {
          return {
            status: 200,
            payload: {
              ok: true,
              action: 'ignore',
              reply: '',
              bubbles: [],
              pat: true,
              patId,
              reason: 'pat_only',
            },
          };
        }

        const finalReply = hasTextBubbles ? joinedSafeText : '[表情]';
        const resolvedMentions = isGroup && Array.isArray(parsed.mentionsRaw) && parsed.mentionsRaw.length
          ? resolveWhaleMentionsToWxids({ mentionsInput: parsed.mentionsRaw, groupNumId, idStore, groupMembersByGroupId })
          : { wxids: [], atName: '' };
        const replyRes = {
          status: 200,
          payload: {
            ok: true,
            action: 'reply',
            reply: finalReply,
            bubbles: safeBubbles,
            mention: resolvedMentions.atName || '',
            ...(resolvedMentions.wxids.length ? { mentions: resolvedMentions.wxids } : {}),
            ...(parsed.quoteMsgId ? { quote_msg_id: parsed.quoteMsgId } : {}),
            ...(wantPat ? { pat: true, patId } : {}),
            ...(stickerOnly ? { stickerOnly: true } : {}),
            ...(stagedStickerJob ? { sticker: toPublicStickerJob(stagedStickerJob) } : {}),
          },
        };
        stickerCommitted = true;
        return replyRes;
        } finally {
          if (stagedStickerJob?.cleanupOnFinish && !stickerCommitted) {
            unlinkQuietly(stagedStickerJob.stagedFilePath);
            stickerJobs.delete(stagedStickerJob.id);
          }
        }
      } finally {
        if (!lockHeldByAsyncTail) {
          releaseLock();
          if (genericChannelLocks.get(turnSessionId) === chainEntry) {
            genericChannelLocks.delete(turnSessionId);
          }
        }
      }
    };

    const runPromise = executeTurn();
    if (msgId) inflightMsgIds.set(msgId, runPromise);
    try {
      return await runPromise;
    } finally {
      if (msgId) inflightMsgIds.delete(msgId);
    }
  }

  const handleVisionRequest = (body, { isLoopback = false } = {}) =>
    handleWhaleVisionDescribeRequest(body, { isLoopback, visionRateTimestamps, describeImageFn });

  async function handleHttpRequest(req, res, urlObj, { readBody, sendJson, isLoopback = false }) {
    const pathname = String(urlObj?.pathname || '').replace(/\/+$/, '') || '/';
    if (!isWhaleProtocolPath(pathname)) return false;

    const wCfg = readWhaleConfig();

    if (req.method === 'GET' && pathname === '/healthz') {
      if (!wCfg.enabled) {
        sendJson({ ok: false, up: false, service: 'agy-hakimipara', error: 'Whale 微信 4.x 兼容网关未开启' }, 503);
        return true;
      }
      sendJson({
        ok: true,
        up: true,
        service: 'whale-girl',
        compatHost: 'agy-hakimipara',
        pid: process.pid,
      }, 200);
      return true;
    }

    if (req.method === 'GET' && pathname === '/webhook/wechat') {
      if (!wCfg.enabled) {
        sendJson({ ok: true, skipped: 'adapter_disabled' }, 200);
        return true;
      }
      const auth = verifyAuth(req, urlObj, { isLoopback });
      if (!auth.ok) {
        sendJson({ ok: false, error: auth.error }, auth.status || 401);
        return true;
      }
      sendJson({ ok: true, ready: true, service: 'agy-hakimipara' }, 200);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/bridge/heartbeat') {
      const auth = verifyAuth(req, urlObj, { isLoopback });
      if (!auth.ok) {
        sendJson({ ok: false, error: auth.error }, auth.status || 401);
        return true;
      }
      const body = await readBody();
      const now = Date.now();
      runtimeState.lastHeartbeatAt = now;
      runtimeState.wechatPid = Number(body?.wechat_pid ?? body?.wechatPid) || 0;
      runtimeState.windowMode = String(body?.window ?? body?.windowMode ?? '').trim().slice(0, 64);
      runtimeState.account = String(body?.account ?? '').trim().slice(0, 80);
      runtimeState.accountOk = body?.account_ok !== undefined ? Boolean(body.account_ok) : true;
      runtimeState.accountWhy = String(body?.account_why ?? '').trim().slice(0, 120);
      runtimeState.local = body?.local !== undefined ? Boolean(body.local) : null;
      runtimeState.bridgeKind = (
        runtimeState.windowMode.includes('atspi')
        || runtimeState.windowMode.includes('x11')
        || body?.platform === 'linux'
      ) ? 'linux-docker' : 'windows-4x';

      if (wechatHealth) {
        wechatHealth.lastPacketAt = now;
        wechatHealth.accountOnline = runtimeState.accountOk !== false;
        if (!wechatHealth.nickname) {
          wechatHealth.nickname = String(body?.self_nick || getCfg()?.wechat?.selfName || '微信 4.x').trim();
        }
      }

      const refreshCmd = runtimeState.pendingContactsRefresh;
      runtimeState.pendingContactsRefresh = null;
      sendJson({
        ok: true,
        contactsRefresh: refreshCmd || null,
        serverTime: now,
      }, 200);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/wechat/contacts/sync') {
      const auth = verifyAuth(req, urlObj, { isLoopback });
      if (!auth.ok) {
        sendJson({ ok: false, error: auth.error }, auth.status || 401);
        return true;
      }
      const body = await readBody({ maxBytes: 4_000_000 });
      const syncRes = syncWhaleContactsBatch({
        body,
        runtimeState,
        idStore,
        noteObservedGroupMember,
        sanitizeDisplayName,
        flushPendingContactsSync,
        log,
      });
      sendJson(syncRes, 200);
      return true;
    }

    if (req.method === 'POST' && pathname === '/webhook/wechat') {
      if (!wCfg.enabled) {
        sendJson({ ok: true, skipped: 'adapter_disabled' }, 200);
        return true;
      }
      const auth = verifyAuth(req, urlObj, { isLoopback });
      if (!auth.ok) {
        sendJson({ ok: false, error: auth.error }, auth.status || 401);
        return true;
      }
      const body = await readBody({ maxBytes: 18_000_000 });
      const outcome = await processInboundMessage(body, wCfg, { isLoopback });
      sendJson(outcome.payload, outcome.status || 200, { safeError: true });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/vision') {
      const auth = verifyAuth(req, urlObj, { allowRecentLoopbackSession: true, isLoopback });
      if (!auth.ok) {
        sendJson({ ok: false, error: auth.error }, auth.status || 401);
        return true;
      }
      const body = await readBody({ maxBytes: 18_000_000 });
      const outcome = await handleVisionRequest(body, { isLoopback });
      sendJson(outcome.payload, outcome.status || 200, { safeError: true });
      return true;
    }

    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/api/wechat/send-permission') {
      return handleWhaleSendPermissionHttp({
        req,
        urlObj,
        wCfg,
        isLoopback,
        verifyAuth,
        readBody,
        sendJson,
        idStore,
        findOutboxMatchedRecord,
        getCfg,
        getSocialV2,
        readRoleState,
        getCurrentMode,
        isOwnerUser,
        isCandidateAllowedByWhitelist,
      });
    }

    return handleOutboxHttpRoutes(req, urlObj, pathname, wCfg, { res, readBody, sendJson, isLoopback });
  }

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
    if (contactsFlushTimer) return;
    contactsFlushTimer = setTimeout(() => {
      contactsFlushTimer = null;
      try {
        idStore.flush();
        mergeSyncedWechatContactsIntoHost();
      } catch (flushErr) {
        log(`[whale-wechat] 通讯录异步刷盘异常: ${flushErr?.message ?? flushErr}`);
      }
    }, delayMs);
    contactsFlushTimer.unref?.();
  }

  function requestContactsRefresh() {
    const reqId = `refresh_${Date.now().toString(36)}`;
    runtimeState.pendingContactsRefresh = { id: reqId, requestedAt: Date.now() };
    return runtimeState.pendingContactsRefresh;
  }

  function getStatus({ consolePort = 3120, probeInstalls = false } = {}) {
    return buildWhaleAdapterStatus({
      consolePort,
      probeInstalls,
      wCfg: readWhaleConfig(),
      idStore,
      resolveActivePort,
      formatEndpointUrl,
      maskWhaleWebhookConfig,
      isOnline,
      runtimeState,
      textOutboxQueue,
      stickerJobs,
      careOutboxQueue,
      bridgeActionQueue,
      launcher,
    });
  }

  async function stopDedicatedServer() {
    const srv = dedicatedServer;
    dedicatedServer = null;
    runtimeState.dedicatedServerListening = false;
    runtimeState.dedicatedServerPort = 0;
    runtimeState.dedicatedServerHost = '';
    if (!srv) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(forceTimer);
        resolve();
      };
      const forceTimer = setTimeout(() => {
        try { srv.closeAllConnections?.(); } catch {}
        finish();
      }, 2000);
      forceTimer.unref?.();
      try {
        srv.closeIdleConnections?.();
        srv.close(() => finish());
      } catch {
        finish();
      }
    });
  }

  async function stopAll() {
    try { flushPendingContactsSync(); } catch {}
    try { closeOutboxWaiters(); } catch {}
    await Promise.allSettled([
      launcher.stop(),
      stopDedicatedServer(),
    ]);
  }

  async function handleDedicatedHttpRequest(req, res, targetPort = 3121) {
    const secHeaders = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };
    const sendJson = (obj, status = 200) => {
      if (res.headersSent || res.writableEnded || res.destroyed) return;
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...secHeaders });
      res.end(JSON.stringify(obj));
    };
    let urlObj;
    try {
      urlObj = new URL(req.url ?? '/', formatEndpointUrl('localhost', targetPort, '/'));
    } catch {
      sendJson({ ok: false, error: '无效请求地址' }, 400);
      return;
    }
    if (!isWhaleProtocolPath(urlObj.pathname)) {
      sendJson({ ok: false, error: '该专属端口仅开放微信桥接 Webhook 协议端点' }, 404);
      return;
    }
    if (req.headers?.origin) {
      sendJson({ ok: false, error: '拒绝浏览器跨域请求访问桥接网关' }, 403);
      return;
    }
    const remoteAddr = String(req.socket?.remoteAddress || '').trim().toLowerCase();
    const loopbackIp = ['127', '0', '0', '1'].join('.');
    const isLoopback = remoteAddr === loopbackIp || remoteAddr === '::1' || remoteAddr === `::ffff:${loopbackIp}`;
    const readBody = (opts = undefined) => new Promise((resolve, reject) => {
      const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts.maxBytes) : 1_500_000;
      const chunks = [];
      let total = 0;
      let done = false;
      const fail = (code, msg) => {
        if (done) return;
        done = true;
        const e = new Error(msg);
        e.statusCode = code;
        reject(e);
      };
      req.on('data', (c) => {
        if (done) return;
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
        total += b.length;
        if (total > maxBytes) {
          try { req.destroy?.(); } catch {}
          fail(413, '请求体过大');
          return;
        }
        chunks.push(b);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) { resolve({}); return; }
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            const e = new Error('请求体必须是 JSON 对象');
            e.statusCode = 400;
            reject(e);
            return;
          }
          resolve(parsed);
        } catch {
          const e = new Error('非法 JSON');
          e.statusCode = 400;
          reject(e);
        }
      });
      req.on('error', () => fail(400, '读取请求体失败'));
    });

    try {
      const handled = await handleHttpRequest(req, res, urlObj, { readBody, sendJson, isLoopback });
      if (!handled) sendJson({ ok: false, error: 'not found' }, 404);
    } catch (err) {
      sendJson({ ok: false, error: err?.message ?? '内部处理异常' }, Number(err?.statusCode) || 500);
    }
  }

  async function syncDedicatedServer() {
    const wCfg = readWhaleConfig();
    const targetPort = wCfg.enabled ? wCfg.dedicatedPort : 0;
    const targetHost = wCfg.dockerBindAll ? ['0', '0', '0', '0'].join('.') : ['127', '0', '0', '1'].join('.');

    if (!targetPort) {
      runtimeState.dedicatedServerError = '';
      await stopDedicatedServer();
      return { listening: false, port: 0 };
    }
    if (
      dedicatedServer
      && runtimeState.dedicatedServerListening
      && runtimeState.dedicatedServerPort === targetPort
      && runtimeState.dedicatedServerHost === targetHost
    ) {
      return { listening: true, port: targetPort, host: targetHost };
    }

    await stopDedicatedServer();
    runtimeState.dedicatedServerError = '';

    const srv = http.createServer((req, res) => {
      void handleDedicatedHttpRequest(req, res, targetPort);
    });

    return new Promise((resolve) => {
      srv.once('error', (err) => {
        runtimeState.dedicatedServerError = err?.message ?? String(err);
        runtimeState.dedicatedServerListening = false;
        log(`[whale-wechat] 专属监听端口 ${targetHost}:${targetPort} 启动失败: ${runtimeState.dedicatedServerError}`);
        resolve({ listening: false, port: targetPort, error: runtimeState.dedicatedServerError });
      });
      srv.listen(targetPort, targetHost, () => {
        dedicatedServer = srv;
        const actualPort = srv.address()?.port ?? targetPort;
        runtimeState.dedicatedServerListening = true;
        runtimeState.dedicatedServerPort = actualPort;
        runtimeState.dedicatedServerHost = targetHost;
        runtimeState.dedicatedServerError = '';
        log(`[whale-wechat] 已启动微信 4.x / Docker 专属隔离监听端口 ${formatEndpointUrl(targetHost, actualPort, '/webhook/wechat')}`);
        resolve({ listening: true, port: actualPort, host: targetHost });
      });
    });
  }

  return {
    idStore,
    launcher,
    isWhaleProtocolPath,
    readConfig: readWhaleConfig,
    isOnline,
    isTransportReady: () => Boolean(readWhaleConfig().enabled && (isOnline() || idStore.counts().total > 0)),
    asOneBotTransport: () => virtualOneBotTransport,
    hasMappedContacts: () => idStore.counts().total > 0,
    listGroups: () => idStore.listGroups(),
    listFriends: () => idStore.listFriends(),
    enqueueStickerOrImageBuffer,
    enqueueAsyncTextMessage,
    enqueueProactiveCare,
    enqueuePatAction,
    enqueueFileSend,
    getStatus,
    requestContactsRefresh,
    handleHttpRequest,
    handleDedicatedHttpRequest,
    syncDedicatedServer,
    stopDedicatedServer,
    stopAll,
  };
}
