import { captureWake } from '../v5/wake-ownership.js';
import { createQueueControls } from '../v5/prompt-scheduler.js';
import { MAX_CLIENT_LS_PROMPT_CHARS, summarizePromptForLivePreview } from '../agy-client.js';
import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { mdToPlain } from '../md-to-plain.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import { attachReplyTicket } from './reply-ticket.js';
import { pickServices, waitForWakeInputs } from './send-chain-utils.js';
import { createQueueBase } from '../v5/qq-context.js';
import { createWakeInputs } from '../v5/qq-inputs.js';
import { recentSlangQuery, applyPromptBudget, buildDirectText, confirmDelivery } from '../v5/qq-prompt.js';
import { createSessionTools } from './v5-qq-session.js';
import { createTransport } from './v5-qq-transport.js';
import { ownsWake, beginTurn, checkDelivery, isWake, prepareBudget, prepareProvider } from '../v5/qq-turn.js';
import { buildWakeText, groupWakeContext, finishRecall, previewWake, selectSnapshot, startRecall } from '../v5/qq-wake.js';
function snapshotVision({ isAgyBackend, cfg, api }, external, images) {
  const activeAgyMode = String(api?.getEffectiveBackend?.() || api?.backendMode || cfg?.agy?.backendMode || cfg?.agy?.mode || '')
    .trim()
    .toLowerCase();
  const cliVideo = isAgyBackend && activeAgyMode === 'agy-cli' && !external;
  // A quota fallback can switch providers after the initial prefetch.
  const preCachedImages = cliVideo ? images : images.filter((item) => item.mediaType !== 'animated_gif_video');
  return { activeAgyMode, preCachedImages };
}
function buildGuidance(base, turn, opts, snapshot, tasks, recalled) {
  const { isAgyBackend, cfg } = base;
  const { key } = turn;
  const { wakeState, wakeSnapshot, dietEligible, auditSections } = snapshot;
  const { visionRows } = tasks;
  const external = turn.checkExtBackend();
  const { activeAgyMode, preCachedImages } = snapshotVision(base, external, recalled.preCachedImages);
  // 仅对本轮完整且已说完的文字快照提供具体水位。特殊唤醒、媒体与缺页仍按原协议处理。
  const lastMessage = wakeSnapshot?.messages?.at(-1);
  const externalNativeVisionReady = Boolean(
    external &&
    preCachedImages.length > 0 &&
    Array.isArray(wakeSnapshot?.messages) &&
    !wakeSnapshot.messages.some(
      (msg) =>
        msg.hasForward ||
        msg.forwardIds?.length ||
        (Array.isArray(msg.media) && msg.media.some((it) => it && it.type && it.type !== 'image' && it.type !== 'sticker')),
    ),
  );
  const hasNoBlockingMedia =
    (!preCachedImages.length && !wakeSnapshot?.messages?.some((msg) => msg.hasMedia || msg.media?.length || msg.hasForward || msg.forwardIds?.length)) ||
    externalNativeVisionReady;
  const guidedWake = Boolean(
    (isAgyBackend || external) &&
    cfg.socialV2?.fastPath?.enabled !== false &&
    !(cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key)) &&
    /^(?:atMention|nameMention|private|speaker|question|keyword|probability|anyMessage|direct)(?:[:@]|$)/.test(opts.wakeReason) &&
    lastMessage &&
    wakeSnapshot &&
    wakeSnapshot.partial === false &&
    hasNoBlockingMedia &&
    Number.isSafeInteger(wakeSnapshot.readThroughSeq) &&
    wakeSnapshot.readThroughSeq > 0 &&
    wakeSnapshot.readThroughSeq === lastMessage.seq &&
    wakeState.lastUnreadSeq === lastMessage.seq &&
    !looksLikeUnfinished(String(lastMessage.tail || lastMessage.plain || lastMessage.text || '')),
  );
  let snapBlock = '';
  const describeCachedInputs = (activeWakeSnapshot) => {
    if (preCachedImages.length) {
      activeWakeSnapshot.preCachedImages = preCachedImages;
    }
    const hasImageInSnapshot = visionRows.some((row) =>
      Array.isArray(row.media) && row.media.length
        ? row.media.some((item) => ['image', 'face', 'sticker'].includes(item?.kind || item?.type || ''))
        : row.hasMedia,
    );
    const uncachedImageHint =
      preCachedImages.length === 0 && hasImageInSnapshot && cfg.socialV2?.tools?.getImages !== false
        ? ' 若需看图，请对快照中对应消息调用 qq_get_message_images，传入当前 key 和该消息的 messageId，按本轮只读工具参数说明调用；不要用其他消息或猜测替代。'
        : '';
    const skippedNote =
      Number(activeWakeSnapshot.skippedOlderUnreadCount) > 0
        ? `（已聚焦含触发消息的最新窗口，略过更早 ${activeWakeSnapshot.skippedOlderUnreadCount} 条潜水期未读；如需翻更早上下文可查最近消息/历史）`
        : '';
    if (guidedWake) {
      const visionDirectNote = externalNativeVisionReady ? '图片已作为原生多模态画面直接附带，无需额外调看图工具，可直接流式回复。' : '';
      snapBlock = `\n\n【本次消息快照】\n${JSON.stringify(activeWakeSnapshot)}\n快照已完整${skippedNote}，无需再查未读或等待。${visionDirectNote}仅确认已处理的本地 seq=${activeWakeSnapshot.readThroughSeq}，新消息留待下轮。`;
    } else if (dietEligible && !preCachedImages.length) {
      snapBlock = `\n\n【本次消息快照】\n${JSON.stringify(activeWakeSnapshot)}\n（接续本会话：上方为本轮增量消息${skippedNote}，partial=true 可调 qq_get_unread_messages(afterSeq=readThroughSeq)，收尾请用快照 readThroughSeq）${uncachedImageHint}`;
    } else {
      const waitCallableInSnap = Boolean(
        cfg.socialV2?.tools?.waitMessages !== false &&
        (external || activeAgyMode === 'agy-cli' || cfg.socialV2?.fastPath?.clientLsSlimMcp === false || cfg.socialV2?.wake?.preSleepWaitEnabled === true),
      );
      const waitSnapGuide = waitCallableInSnap
        ? '先处理当前消息；回复前若对方明显话没说完，可用 qq_wait_for_messages(purpose="reply") 补足短静默，已安静够久会立即返回，不要先长等。'
        : '请直接处理当前消息并一步收尾，无需额外等待。';
      const isClientLsVisionMode = Boolean(isAgyBackend && !external && activeAgyMode !== 'agy-cli');
      const imgHint = activeAgyMode === 'codex-cli' && preCachedImages.length
      ? ' 图片已随本轮消息附上；如有缺图，可调用 qq_get_message_images。'
      : preCachedImages.length
        ? preCachedImages.some((item) => item.mediaType === 'animated_gif_video')
          ? ' 对 preCachedImages 中的 animated_gif_video，调用 read_file(Path=filePath, VideoOptions={"ContentLayers":["frames"],"FPS":recommendedFps,"MediaResolution":"low"})，FPS 用各条目给出的数值。其他图片用 read_file(Path=filePath)。'
          : isClientLsVisionMode
            ? ' 消息含图片或动图，请先调 qq_get_message_images(key, messageId, token)；若返回 [Resource offloaded to ...]，该当前会话 media_* 已免弹窗预授权，必须立即调 read_file 读该会话下的 media_* 文件看图（多图也可传 imageIndex=1..N 逐张内联查看；仅禁调 read_file 读 media-cache 本地缓存路径）。'
            : ' 若快照含 preCachedImages，可直接 read_file(Path=filePath) 看图后一步回复，无需再调 qq_get_message_images。'
        : uncachedImageHint;
      snapBlock = `\n\n【本次消息快照】\n${JSON.stringify(activeWakeSnapshot)}\n以上消息已提供${skippedNote}，无需重复查询；partial=true 时用 qq_get_unread_messages(afterSeq=readThroughSeq) 继续读取。${waitSnapGuide}${imgHint}收尾只确认你已处理的 readThroughSeq（本地 seq，非 QQ messageId），传给 qq_mark_read 或 qq_set_wake_config 的 throughSeq；新到消息留待处理。`;
    }
    const hasFoldedInSnapshot = [...(activeWakeSnapshot.messages || []), ...(activeWakeSnapshot.recent || [])].some((m) => m && m.folded === true);
    if (hasFoldedInSnapshot && cfg.socialV2?.tools?.getMessageDetail !== false) {
      snapBlock += '\n提示：快照中含 folded:true 的长消息已自动折叠预览；若需看完整原文再回应，请调用 qq_get_message_detail(key, messageId) 读取全文。';
    }
    auditSections.snapshot = snapBlock;
  };
  if (wakeSnapshot) {
    describeCachedInputs(wakeSnapshot);
  }
  // Use only the displayed unread slice. A later arrival belongs to the next turn.
  return { guidedWake, snapBlock };
}
function createTurnDispatcher(parts) {
  const { ensureSession, errorDetail, enqueueForRetry } = parts.session;
  const { pendingCarryoverReasons, ownerContext, getSocialV2State } = parts.session;
  async function prepareRotation(key, sessionId) {
    if (!parts.provider.api.preparePromptTokens) return;
    await parts.provider.api.preparePromptTokens(sessionId);
    if (!parts.submission.isCurrentSession(key, sessionId)) throw new Error('读取上下文期间会话已失效');
  }
  async function dispatchTurn(key, promptText, opts = {}) {
    const request = { key, promptText, opts };
    const gate = checkDelivery(parts.admission, request);
    if (gate.ok !== undefined) return gate;
    const { wakeBlocked, skipWake } = gate;
    const budget = prepareBudget(parts.provider, request);
    let sessionId;
    try {
      sessionId = await ensureSession(key);
      opts.queueSignal?.throwIfAborted();
    } catch (error) {
      opts.queueSignal?.throwIfAborted();
      if (String(errorDetail(error) ?? error).includes('会话创建期间已重置')) {
        if (opts.noOfflineQueue) {
          return { ok: false, transient: true, reason: 'session_reset' };
        }
        enqueueForRetry(key, promptText, opts);
        return { ok: true, retried: true };
      }
      throw error;
    }
    const sessionReadyAt = Date.now();
    let rotatedReason = pendingCarryoverReasons.get(key) || '';
    if (rotatedReason) pendingCarryoverReasons.delete(key);
    let providerActive = null;
    if (ownerContext?.isTargetKey?.(key) && !opts.skipProvider) {
      const prepared = await prepareProvider(parts.provider, request, sessionId, rotatedReason, ownerContext);
      if (prepared.ok !== undefined) return prepared;
      ({ sessionId, rotatedReason, providerActive } = prepared);
    }
    await prepareRotation(key, sessionId);
    const turn = beginTurn(parts.provider, request, budget, sessionId, sessionReadyAt, rotatedReason, providerActive);
    let snapshot;
    let tasks;
    let livePromptPreview;
    let slangContextQuery;
    if (isWake(opts)) {
      if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
        return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
      }
      if (wakeBlocked()) return skipWake();
      snapshot = selectSnapshot(parts.recall, turn, opts);
      tasks = startRecall(parts.recall, turn, opts, snapshot);
      const { recallTask, preCacheTask, recallSignal } = tasks;
      const { wakeState, wakeToken } = snapshot;
      const prompt = parts.recall.prepareWakePromptV2?.(key, Boolean(providerActive));
      const values = await waitForWakeInputs(recallTask, preCacheTask, recallSignal ?? undefined, prompt);
      if (opts.ownsLease?.() === false || !ownsWake(wakeState, wakeToken, getSocialV2State(key))) return skipWake();
      if (opts.queueSignal?.aborted || recallSignal?.aborted) {
        if (providerActive && !opts.isProviderContinuation) ownerContext?.clearActiveTurn?.(key);
        return skipWake();
      }
      const recalled = finishRecall(parts.recall, turn, tasks, values);
      const guidance = buildGuidance(parts.recall, turn, opts, snapshot, tasks, recalled);
      promptText = buildWakeText(parts.recall, turn, opts, snapshot, tasks, recalled, guidance, values[2]);
      livePromptPreview = previewWake(parts.recall, turn, opts, wakeState, promptText);
      slangContextQuery = tasks.slangContextQuery;
    } else {
      ({ promptText, livePromptPreview, slangContextQuery } = buildDirectText(parts.prompt, turn));
    }
    const text = applyPromptBudget(parts.prompt, turn, promptText, slangContextQuery, snapshot?.auditSections ?? null);
    return submitPrompt(parts.submission, turn, gate, text, livePromptPreview, snapshot, tasks);
  }
  return dispatchTurn;
}
async function submitPrompt(base, turn, gate, text, livePromptPreview, snapshot, tasks) {
  const {
    resolveMediaList,
    isCurrentSession,
    social,
    isOwnerQqSessionKey,
    isSessionAllowedInCurrentMode,
    socialV2,
    canonicalV2Key,
    api,
    isAgyBackend,
    checkOwnerChat,
    ownerContext,
    shouldAuditKey,
    reportTurnFailure,
    getCurrentMode,
    currentMode,
    auditAndSend,
  } = base;
  const { key, opts, sessionId, providerActive, dietMeta } = turn;
  const { skipWake, wakeBlocked } = gate;
  const { finalPromptWithSlang, suffix } = text;
  const wakeState = snapshot?.wakeState,
    wakeSnapshot = snapshot?.wakeSnapshot,
    wakeToken = snapshot?.wakeToken;
  const wakeTiming = tasks?.wakeTiming,
    recallSignal = tasks?.recallSignal;
  let content = [{ type: 'text', text: finalPromptWithSlang }];
  if (Array.isArray(opts.media) && opts.media.length > 0) {
    const imageParts = await resolveMediaList(opts.media, { sessionKey: key });
    // Resolving attachments yields after the recall check. A recalled message or
    // replaced wake must never reach the provider, even if the session ID is unchanged.
    content = [{ type: 'text', text: finalPromptWithSlang }, ...imageParts];
  }
  if (wakeState && (opts.ownsLease?.() === false || !ownsWake(wakeState, wakeToken, base.getSocialV2State(key)))) return skipWake();
  if (wakeState && (recallSignal?.aborted || opts.queueSignal?.aborted)) {
    if (providerActive && !opts.isProviderContinuation) ownerContext?.clearActiveTurn?.(key);
    return skipWake();
  }
  if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
  if (wakeBlocked()) return skipWake();
  if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
    return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
  }
  if (opts.farewell) social.exitingSessions.add(sessionId);
  if (opts.replyDelivery && wakeSnapshot && wakeState && wakeTiming && !opts.silent && !opts.lookupContinuation && !providerActive) {
    const seq = opts.replyDelivery.source.seq;
    attachReplyTicket({
      key,
      sessionId,
      delivery: opts.replyDelivery,
      wakeTiming,
      snapshot: wakeSnapshot,
      st: wakeState,
      intact: !!suffix && finalPromptWithSlang.endsWith(suffix),
      current: () =>
        !wakeBlocked() &&
        isCurrentSession(key, sessionId) &&
        isOwnerQqSessionKey?.(key) &&
        isSessionAllowedInCurrentMode(key) &&
        socialV2.conversations.get(canonicalV2Key(key) ?? '') === wakeState &&
        wakeState.agentToken === wakeToken &&
        wakeState.lastUnreadSeq === seq,
    });
  }
  function releaseFailedSubmission() {
    if (opts.farewell) social.exitingSessions.delete(sessionId);
    if (providerActive && !opts.isProviderContinuation) ownerContext?.clearActiveTurn?.(key);
  }
  async function deliverCommand(commandText) {
    const curModeAfter = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
    if (!opts.silent && curModeAfter !== 'reserved2') {
      if (opts.farewell) social.exitingSessions.delete(sessionId);
      const plainCmd = mdToPlain(commandText);
      const sentCmd = await auditAndSend(key, plainCmd);
      if (sentCmd) {
        ownerContext?.recordDeliveredText?.(key, [plainCmd]);
        ownerContext?.markTurnCompleted?.(key);
      } else {
        ownerContext?.clearActiveTurn?.(key);
      }
    } else if (opts.silent && opts.farewell) {
      social.exitingSessions.delete(sessionId);
    }
  }
  const submitAndTrackPrompt = async () => {
    let accepted;
    try {
      accepted = await api.sessions.prompt({
        consoleControl: opts.consoleControl,
        ...groupWakeContext(base, turn, snapshot, finalPromptWithSlang.length),
        sessionId,
        mode: 'queue',
        content,
        ...(api.backendMode === 'codex-cli' && wakeSnapshot?.preCachedImages?.length && { codexImages: wakeSnapshot.preCachedImages }),
        silent: Boolean(opts.silent),
        ...(isAgyBackend && opts.wakeReason ? { priority: wakeSlotPriority(key, opts.wakeReason, checkOwnerChat(key)) } : {}),
        ...(wakeTiming ? { wakeTiming } : {}),
        ...(isAgyBackend && opts.lookupContinuation
          ? {
              lookupContinuation: true,
              priority: opts.lookupContinuation.priority,
              wakeTiming: opts.lookupContinuation.timing,
            }
          : {}),
        ...(dietMeta.guidedWake ? { guidedWake: true } : {}),
        ...(recallSignal ? { recallSignal } : {}),
        ...(dietMeta.quickModel ? { quickModel: dietMeta.quickModel, quickProvider: dietMeta.quickProvider } : {}),
        ...(livePromptPreview ? { promptPreview: livePromptPreview } : {}),
      });
      opts.queueSignal?.throwIfAborted();
    } catch (error) {
      releaseFailedSubmission();
      throw error;
    }
    if (!accepted.result.ok) {
      releaseFailedSubmission();
      const errText = `${accepted.result.error.code}: ${accepted.result.error.message}`;
      const safeErrText = shouldAuditKey(key) && SENSITIVE_RE.test(errText) ? '（含敏感信息，已隐藏）' : errText;
      await reportTurnFailure(key, 'error', { message: errText }, !opts.silent);
      return { ok: false, error: safeErrText };
    }
    if (snapshot) confirmDelivery(base, turn, snapshot, finalPromptWithSlang);
    if (accepted.result.value.command?.text) await deliverCommand(accepted.result.value.command.text);
    return { ok: true, command: Boolean(accepted.result.value.command) };
  };
  return await submitAndTrackPrompt();
}
// 仅使用桥接层判定的唤醒原因；关键词或消息正文不能自行抬高队列优先级。
export function wakeSlotPriority(key, reason, isOwner) {
  const kind = String(reason || '').split(/[:@]/, 1)[0];
  if (['replyCheck', 'timeout', 'proactiveCheck', 'ncmTrackChange', 'ncm_track_change'].includes(kind)) return 'proactive';
  if (isPrivateSessionKey(key)) {
    return isOwner ? 'owner' : 'direct';
  }
  if (['atMention', 'nameMention', 'question', 'poke', 'quote', 'fact_check', 'admin', 'reminder'].includes(kind)) return 'direct';
  return 'interactive';
}
export function createSendChainAndPromptQueue(deps) {
  return assembleSendChainAndPromptQueue({
    outboundHost: deps,
    promptBacklog: deps,
    botIdentity: deps,
    outboundPolicy: deps,
    conversationFlow: deps,
    wakeContext: deps,
    roleInjection: deps,
    outboundHooks: deps,
  });
}
const transportKeys = {
  policy: [
    'getBot',
    'bot',
    'cfg',
    'getBotForKey',
    'isOwnerChatSessionKey',
    'isOwnerQqSessionKey',
    'getCurrentMode',
    'currentMode',
    'getState',
    'state',
    'sessionPolicy',
    'socialV2',
    'isSessionAllowedInCurrentMode',
    'allowed',
    'readRoleState',
  ],
  encode: ['cfg', 'KNOWN_AGENT_TOKENS', 'EXTRA_PROTECTED_TOKENS', 'hasKnownTokenFragment'],
  delivery: [
    'log',
    'getBot',
    'bot',
    'cfg',
    'getBotForKey',
    'botPermissions',
    'isWechatKey',
    'getSelfUserId',
    'selfUserId',
    'getSelfDisplayName',
    'selfDisplayName',
    'SEND_TIMEOUT_MS',
    'rememberSelfSentMessageId',
    'markGroupMuted',
    'canonicalV2Key',
    'beforeAiTextSend',
  ],
  notices: ['log', 'redactSensitiveText', 'appendActivity', 'getCurrentMode', 'currentMode', 'turnNoticeTimes'],
};
function queueTransport(base) {
  return createTransport({
    policy: pickServices(base, ...transportKeys.policy),
    encode: pickServices(base, ...transportKeys.encode),
    delivery: pickServices(base, ...transportKeys.delivery),
    notices: pickServices(base, ...transportKeys.notices),
  });
}
export function assembleSendChainAndPromptQueue(parts) {
  const base = createQueueBase(parts);
  const { cfg, api } = base;
  function isActiveExternalBackend() {
    return isExternalChatBackendMode(cfg.agy?.backendMode || cfg.agy?.mode || api?.backendMode) || Boolean(api?.isExternalBackendActive?.());
  }
  const transport = queueTransport(base);
  const tools = createSessionTools(base, transport.redactKnownTokensOnly);
  const inputs = createWakeInputs({
    cfg: base.cfg,
    semanticAux: base.semanticAux,
    deps: base.deps,
    isActiveExternalBackend,
    sqliteMemory: base.sqliteMemory,
    preCacheWakeSnapshotImages: base.preCacheWakeSnapshotImages,
    api: base.api,
    getDshReady: base.getDshReady,
    isAgyBackend: base.isAgyBackend,
    extractContextQueryV2: base.extractContextQueryV2,
    ownerContext: base.ownerContext,
    buildWakeSnapshotV2: base.buildWakeSnapshotV2,
    wakeReasonSeq: base.wakeReasonSeq,
  });
  const dispatch = createTurnDispatcher({
    session: {
      ensureSession: base.ensureSession,
      errorDetail: transport.errorDetail,
      enqueueForRetry: base.enqueueForRetry,
      pendingCarryoverReasons: base.pendingCarryoverReasons,
      ownerContext: base.ownerContext,
      getSocialV2State: base.getSocialV2State,
    },
    admission: {
      log: base.log,
      cfg: base.cfg,
      getCurrentMode: base.getCurrentMode,
      currentMode: base.currentMode,
      socialV2: base.socialV2,
      proactiveTargetEnabled: base.proactiveTargetEnabled,
      checkOwnerChat: transport.checkOwnerChat,
      pendingWakeKeys: base.pendingWakeKeys,
      disarmPendingWakeLease: base.disarmPendingWakeLease,
      getDshReady: base.getDshReady,
      dshReady: base.dshReady,
      queued: base.queued,
      QUEUE_MAX: base.QUEUE_MAX,
    },
    provider: {
      cfg: base.cfg,
      isActiveExternalBackend,
      api: base.api,
      isAgyBackend: base.isAgyBackend,
      takeWakeInputs: inputs.takeWakeInputs,
      getSocialV2State: base.getSocialV2State,
      log: base.log,
      appendActivity: base.appendActivity,
      reportTurnFailure: transport.reportTurnFailure,
      social: base.social,
      elasticRollover: base.elasticRollover,
      retireSession: base.retireSession,
      ensureSession: base.ensureSession,
      getState: base.getState,
      state: base.state,
      ownerContext: base.ownerContext,
    },
    recall: {
      cfg: base.cfg,
      getSocialV2State: base.getSocialV2State,
      wakeReasonSeq: base.wakeReasonSeq,
      buildWakeSnapshotV2: base.buildWakeSnapshotV2,
      isAgyBackend: base.isAgyBackend,
      sqliteMemory: base.sqliteMemory,
      extractContextQueryV2: base.extractContextQueryV2,
      inputPlan: inputs.inputPlan,
      recallWakeFacts: inputs.recallWakeFacts,
      preCacheWakeSnapshotImages: base.preCacheWakeSnapshotImages,
      cacheWakeImages: inputs.cacheWakeImages,
      accessKey: inputs.accessKey,
      wakeAccess: inputs.wakeAccess,
      api: base.api,
      prepareWakePromptV2: base.prepareWakePromptV2,
      getSelfUserId: base.getSelfUserId,
      buildWakePromptV2: base.buildWakePromptV2,
    },
    prompt: {
      getCurrentMode: base.getCurrentMode,
      currentMode: base.currentMode,
      checkOwnerChat: transport.checkOwnerChat,
      getSocialV2State: base.getSocialV2State,
      social: base.social,
      buildContextBlock: base.buildContextBlock,
      sharedMemory: base.sharedMemory,
      currentRoleHint: base.currentRoleHint,
      isAgyBackend: base.isAgyBackend,
      withSlangContext: base.withSlangContext,
      promptAudit: base.promptAudit,
    },
    submission: {
      canonicalV2Key: base.canonicalV2Key,
      cfg: base.cfg,
      isOwnerQqSessionKey: base.isOwnerQqSessionKey,
      getCurrentMode: base.getCurrentMode,
      currentMode: base.currentMode,
      socialV2: base.socialV2,
      isSessionAllowedInCurrentMode: base.isSessionAllowedInCurrentMode,
      checkOwnerChat: transport.checkOwnerChat,
      api: base.api,
      isAgyBackend: base.isAgyBackend,
      reportTurnFailure: transport.reportTurnFailure,
      social: base.social,
      ownerContext: base.ownerContext,
      sqliteMemory: base.sqliteMemory,
      resolveMediaList: base.resolveMediaList,
      isCurrentSession: base.isCurrentSession,
      shouldAuditKey: transport.shouldAuditKey,
      auditAndSend: base.auditAndSend,
      groupContext: base.groupContext,
      noteModelMessagesV2: base.noteModelMessagesV2,
      getSocialV2State: base.getSocialV2State,
    },
  });
  const queue = createPromptQueue(
    {
      pendingWakeKeys: base.pendingWakeKeys,
      cfg: base.cfg,
      isSessionAllowedInCurrentMode: base.isSessionAllowedInCurrentMode,
      deps: base.deps,
      getDshReady: base.getDshReady,
      dshReady: base.dshReady,
      api: base.api,
      isAgyBackend: base.isAgyBackend,
      reportTurnFailure: transport.reportTurnFailure,
      elasticRollover: base.elasticRollover,
      ensureSession: base.ensureSession,
      ownerContext: base.ownerContext,
      withSlangContext: (text, key) => base.withSlangContext(text, key, { contextQuery: recentSlangQuery(base.getSocialV2State, key) }),
      isCurrentSession: base.isCurrentSession,
      shouldAuditKey: transport.shouldAuditKey,
      promptQueues: base.promptQueues,
      pendingCarryoverReasons: base.pendingCarryoverReasons,
      enqueueForRetry: base.enqueueForRetry,
    },
    dispatch,
  );
  return exposeQueue(transport, tools, inputs, queue);
}
function exposeQueue(transport, tools, inputs, queue) {
  const { deliverPromptNow } = queue;
  const {
    sendChains,
    activeSendChainStore,
    lastSendFailed,
    sendChainKey,
    sendChainFor,
    rememberSendChain,
    resetSendChain,
    redactKnownTokensOnly,
    canFallbackAfterForwardError,
    trySendGroupForward,
    sendToQQ,
    lastSendSucceeded,
    shouldAuditKey,
    captureSendGuard,
    shouldBlockSilentReply,
    reportTurnFailure,
  } = transport;
  const {
    normalizeSessionHintOverrideEntry,
    resolveSessionPromptHintsV2,
    formatParticipationV2,
    suggestQuietMsV2,
    appendMemoryV2,
    getSelfNickCandidates,
    roleForWake,
    currentRoleHintV2,
  } = tools;
  const { prewarmWakeTransport, prewarmWakeInputs } = inputs;
  const { deliverPrompt, processPromptQueue, scheduleSocialReply, drainPromptQueue, drainAllPromptQueues } = queue;
  return {
    sendChains,
    activeSendChainStore,
    lastSendFailed,
    sendChainKey,
    sendChainFor,
    rememberSendChain,
    resetSendChain,
    redactKnownTokensOnly,
    canFallbackAfterForwardError,
    trySendGroupForward,
    sendToQQ,
    lastSendSucceeded,
    shouldAuditKey,
    captureSendGuard,
    shouldBlockSilentReply,
    reportTurnFailure,
    normalizeSessionHintOverrideEntry,
    resolveSessionPromptHintsV2,
    formatParticipationV2,
    suggestQuietMsV2,
    appendMemoryV2,
    getSelfNickCandidates,
    deliverPromptNow,
    prewarmWakeTransport,
    prewarmWakeInputs,
    deliverPrompt,
    processPromptQueue,
    scheduleSocialReply,
    drainPromptQueue,
    drainAllPromptQueues,
    roleForWake,
    currentRoleHintV2,
  };
}
export function createPromptQueue(base, dispatchTurn) {
  const { deps, promptQueues } = base;
  const { elasticRollover, isSessionAllowedInCurrentMode, getDshReady, dshReady, ownerContext, api, cfg } = base;
  const { ensureSession, pendingCarryoverReasons, withSlangContext, isCurrentSession, reportTurnFailure, shouldAuditKey, isAgyBackend } = base;
  // Keep the queue entry point before its helpers for the v4.9.10 reminder integration.
  async function deliverPromptNow(key, promptText, opts = {}) {
    if (opts.wakeReason && !opts.ownsLease) opts = { ...opts, ownsLease: captureWake(base.pendingWakeKeys, key) };
    if (!isSessionAllowedInCurrentMode(key)) throw new Error(`当前模式不允许会话 ${key}`);
    if (!opts.wakeReason && typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) return { ok: true, skipped: true };
    // Plain silent context updates need neither a wake snapshot nor a provider turn.
    // Keep the session and dispatch checks around the asynchronous handoff.
    if (canQueueSilentContext(opts)) return queueSilentContext(key, promptText, opts);
    return dispatchTurn(key, promptText, opts);
  }
  function canQueueSilentContext(opts) {
    return Boolean(
      opts.silent &&
      !opts.wakeReason &&
      !opts.farewell &&
      !opts.lookupContinuation &&
      !opts.media?.length &&
      !isAgyBackend &&
      !ownerContext &&
      (typeof elasticRollover === 'undefined' || !elasticRollover) &&
      (typeof getDshReady === 'function' ? getDshReady() : dshReady),
    );
  }
  async function queueSilentContext(key, promptText, opts) {
    let sessionId;
    try {
      sessionId = await ensureSession(key);
    } catch (error) {
      opts.queueSignal?.throwIfAborted();
      if (!String(error instanceof Error ? error.message : error).includes('会话创建期间已重置')) throw error;
      if (opts.noOfflineQueue) return { ok: false, transient: true, reason: 'session_reset' };
      base.enqueueForRetry(key, promptText, opts);
      return { ok: true, retried: true };
    }
    opts.queueSignal?.throwIfAborted();
    if (pendingCarryoverReasons.get(key)) pendingCarryoverReasons.delete(key);
    const preview =
      (typeof opts.promptPreview === 'string' ? opts.promptPreview.trim() : '') ||
      (typeof summarizePromptForLivePreview === 'function' ? summarizePromptForLivePreview(promptText) : '');
    const rawWithSlang = withSlangContext(promptText, key, { contextQuery: '' });
    const maxChars = typeof MAX_CLIENT_LS_PROMPT_CHARS === 'number' ? MAX_CLIENT_LS_PROMPT_CHARS : 28000;
    const budget = Math.min(maxChars, Math.max(8000, Number(cfg.agy?.maxPromptChars) || maxChars));
    const text = rawWithSlang.length <= budget || rawWithSlang.length === promptText.length ? rawWithSlang : promptText;
    if (!isCurrentSession(key, sessionId)) throw new Error('投递前会话已重置或权限已变化');
    if (typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) return { ok: true, skipped: true };
    const accepted = await api.sessions.prompt({
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text }],
      silent: true,
      ...(preview ? { promptPreview: preview } : {}),
    });
    opts.queueSignal?.throwIfAborted();
    if (!accepted.result.ok) {
      const detail = accepted.result.error.code + ': ' + accepted.result.error.message;
      const error = shouldAuditKey(key) && SENSITIVE_RE.test(detail) ? '（含敏感信息，已隐藏）' : detail;
      await reportTurnFailure(key, 'error', { message: detail }, false);
      return { ok: false, error };
    }
    return { ok: true, command: Boolean(accepted.result.value.command) };
  }
  // Capacity counts active work globally, and only waiting work per conversation.
  let outstanding = 0;
  function deliverPrompt(key, promptText, opts = {}) {
    if (opts.wakeReason && !opts.ownsLease) opts = { ...opts, ownsLease: captureWake(base.pendingWakeKeys, key) };
    const caller = opts.queueSignal;
    if (caller?.aborted) return Promise.reject(caller.reason);
    const entry = promptQueues.get(key) ?? { queue: [], running: false };
    if (entry.queue.length >= 32 || outstanding >= 512) {
      return Promise.reject(Object.assign(new Error('消息投递队列已满'), { code: 'PROMPT_QUEUE_FULL' }));
    }
    const task = Promise.withResolvers();
    let settled = false;
    function release() {
      if (settled) return;
      settled = true;
      outstanding--;
      caller?.removeEventListener('abort', withdraw);
    }
    function withdraw() {
      const index = entry.queue.indexOf(item);
      if (index < 0) return; // Active work owns the key until dispatch unwinds.
      entry.queue.splice(index, 1);
      item.reject(caller?.reason);
    }
    const item = {
      promptText,
      opts: { ...opts },
      resolve(value) {
        release();
        task.resolve(value);
      },
      reject(error) {
        release();
        task.reject(error);
      },
    };
    promptQueues.set(key, entry);
    outstanding++;
    entry.queue.push(item);
    caller?.addEventListener('abort', withdraw, { once: true });
    if (!entry.running) void processPromptQueue(key);
    return task.promise;
  }
  async function processPromptQueue(key) {
    const entry = promptQueues.get(key);
    if (!entry || entry.running) return;
    entry.running = true;
    try {
      while (entry.queue.length && promptQueues.get(key) === entry) {
        const item = entry.queue.shift();
        const controller = (entry.active = new AbortController());
        const caller = item.opts.queueSignal;
        try {
          const signal = caller ? AbortSignal.any([controller.signal, caller]) : controller.signal;
          signal.throwIfAborted();
          const result = await deliverPromptNow(key, item.promptText, {
            ...item.opts,
            queueSignal: signal,
            beforeDispatch: () => !signal.aborted && item.opts.beforeDispatch?.() !== false,
          });
          signal.throwIfAborted();
          item.resolve(result);
        } catch (error) {
          item.reject(controller.signal.reason ?? caller?.reason ?? error);
        }
      }
    } finally {
      entry.running = false;
      delete entry.active;
      if (promptQueues.get(key) === entry) promptQueues.delete(key);
      for (const item of entry.queue.splice(0)) item.reject(Error('投递队列已替换'));
    }
  }
  function scheduleSocialReply(...args) {
    return deps.scheduleSocialReplyImpl(...args);
  }
  return { ...createQueueControls(promptQueues), deliverPromptNow, processPromptQueue, scheduleSocialReply, deliverPrompt };
}
