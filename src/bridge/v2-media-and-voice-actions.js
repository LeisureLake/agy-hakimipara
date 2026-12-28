import path from 'node:path';
import { recordSmartChimeReply } from '../group-enhancements.js';
import { truncateText } from '../md-to-plain.js';
import { stripHiddenProactiveTags } from '../owner-proactive.js';
import { parsePlatformKey, isGroupSessionKey } from '../platform-key.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { evaluateReplyGuard } from '../v2-hybrid-speedup.js';
import { resolveAudioProcessing } from '../send-voice-lib.js';
import { normalizeTtsConfig, prewarmSpeechSynthesis, stripTtsPerformanceMarkup, synthesizeSpeech } from '../v5/tts-core.js';
import { createAutoVoiceAbortError, hasRecentCrossChannelEcho } from './outbound-reply-pipeline.js';
import { messageOf, errorProperties, resolveMediaPorts } from './v5-media-contracts.js';
import { createMediaSession, registerMediaCleanup } from './v5-media-timeline.js';
import { createImageBudget, createGeneratedSender, createWebSender } from './v5-media-images.js';
import { createSelfImages, createStickerSender } from './v5-media-stickers.js';
import { createQuickPoke, createVideoDelivery } from './v5-media-video.js';
import { createDigestSender } from './v5-media-digest.js';
export { buildBiliDigestForwardNodes } from './v5-media-digest.js';
function createVoiceLedger(ports) {
  const {
    getSocialV2State,
    ownerContext,
    isOwnerChatSessionKey,
    isOwnerQqSessionKey,
    onOwnerPrivateSentV2,
    saveSocialV2State,
    cfg,
    sqliteMemory,
    getBot,
    getBotForKey,
    log,
  } = ports;
  let bot = null;
  function recordVoiceSentV2(key, sent, label) {
    const st = getSocialV2State(key);
    const display = label || `[语音 ${sent.detail}]`;
    const nowVoice = Date.now();
    const activeScopeId = ownerContext?.isTargetKey?.(key) ? ownerContext.getActiveScopeId(key) : '';
    const selfAfterSeq = Math.max(Number(st.lastReadSeq) || 0, Number(st.seq) || 0);
    const entry = {
      messageId: sent.messageId ? String(sent.messageId) : null,
      ...(activeScopeId ? { scopeId: activeScopeId } : {}),
      afterSeq: selfAfterSeq,
      deliveryMode: 'voice',
      sender: '我',
      text: truncateText(display, 200),
      plain: truncateText(display, 200),
      quoteTargetIsSelf: false,
      isOwner: false,
      ownerLabel: '',
      isSelf: true,
      time: nowVoice,
      at: nowVoice,
    };
    st.recentMessages.push(entry);
    st.lastDeliveryFeedback = { mode: 'voice', at: nowVoice };
    if (st.recentMessages.length > 200) st.recentMessages = st.recentMessages.slice(-200);
    st.lastAiReplyAt = entry.at;
    st.lastActionAt = entry.at;
    st.wakeConfig.noActionCount = 0;
    if (isGroupSessionKey(key)) {
      recordSmartChimeReply(st, { count: 1, now: entry.at });
    }
    if ((typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey)(key)) {
      onOwnerPrivateSentV2(key, st, [display]);
    }
    if (ownerContext?.isTargetKey?.(key)) {
      ownerContext.recordDeliveredText(key, [display]);
    }
    saveSocialV2State({ key });
    if (cfg.socialV2?.memoryV2?.enabled !== false && !ownerContext?.isTargetKey?.(key)) {
      sqliteMemory.recordEvent({
        scope: key,
        groupId: isGroupSessionKey(key) ? parsePlatformKey(key)?.id || '' : '',
        userId: '',
        nickname: '我',
        text: entry.text,
        isSelf: true,
        isDirectToBot: false,
        ts: entry.at,
      });
    }
  }
  async function verifyVoiceMessageSent(messageId, key = '') {
    if (!messageId) return null;
    try {
      const liveBot = typeof getBot === 'function' ? getBot() : bot;
      const targetBot = key ? getBotForKey(key) : liveBot;
      if (!targetBot) return null;
      const msgData = await targetBot.call('get_msg', { message_id: Number(messageId) }, { timeoutMs: 30000 });
      const segments = Array.isArray(msgData?.message) ? msgData.message : [];
      const record = segments.find((s) => s?.type === 'record');
      if (!record) return null;
      return {
        confirmed: true,
        duration: record.data?.duration != null ? Number(record.data.duration) : null,
      };
    } catch (error) {
      log(`[voice] 发送后回读校验失败（不影响已发送）：${messageOf(error)}`);
      return null;
    }
  }
  return { recordVoiceSentV2, verifyVoiceMessageSent };
}
function createVoiceFileSender(ports, { recordVoiceSentV2, verifyVoiceMessageSent }) {
  const { voiceCfg, resolveVoicePathForV2, voiceBudgetCheck, sendVoiceV2, voiceBudgetCommit, log, appendActivity, getBotForKey } = ports;
  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {
    const vc = voiceCfg();
    if (!vc.enabled) throw new Error('语音功能已关闭（socialV2.voice.enabled=false）');
    const resolved = resolveVoicePathForV2(voiceRef);
    if (audio)
      resolveAudioProcessing({
        volume: audio.volume ?? vc.defaultVolume,
        normalize: audio.normalize === true,
        loudness: audio.loudness ?? vc.loudness,
      });
    voiceBudgetCheck(key, vc);
    const sent = await sendVoiceV2(key, resolved.path, { guard: true, audit: true, audio });
    voiceBudgetCommit(key);
    recordVoiceSentV2(key, sent, label);
    log(`[voice] ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}, messageId=${sent.messageId ?? '?'})`);
    appendActivity(`${key} [voice] 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
    let readbackText = null;
    const wantReadback = readback === true;
    if (wantReadback && sent.messageId) {
      try {
        const pttData = await getBotForKey(key).call('fetch_ptt_text', { message_id: String(sent.messageId) }, { timeoutMs: 30000 });
        readbackText = pttData?.text ?? '';
      } catch (error) {
        log(`[voice] 语音转写回读失败（不影响已发送）：${messageOf(error)}`);
      }
    }
    const wantVerify = verify === true || (verify !== false && vc.autoReadback);
    const verification = wantVerify ? await verifyVoiceMessageSent(sent.messageId, key) : null;
    return { ...sent, key, file: resolved.path, via: resolved.via, verification, readback: readbackText };
  }
  return sendVoiceForV2;
}
function traceVoiceLimit(key, vLimitErr, safeText) {
  globalThis.__hakimiDecisionTrace?.record?.({
    key,
    category: 'voice',
    outcome: 'blocked',
    stage: 'voice_rate_limit',
    reason: String(messageOf(vLimitErr) ?? '') || '语音发送频率超限',
    detail: safeText.slice(0, 60),
    actionHint: { label: '查看限流与清零冷却', view: 'live', targetId: 'liveActiveOpsBar' },
  });
}
function skipEcho(key, normText, readResEcho, log) {
  log(`[tts] ${key} 检测到 20 秒内已发送相同文字气泡，已拦截重复语音复述: ${normText.slice(0, 40)}`);
  return {
    ok: true,
    key,
    deduplicated: true,
    deduplicatedAgainstText: true,
    skippedEcho: true,
    fallbackText: false,
    markedRead: readResEcho.markedRead,
    markedCount: readResEcho.markedCount,
  };
}
async function fallbackVoice(ports, key, err, signal, avGuard, isAutoVoice, ttsCfg, safeText, runVoiceGuard, advanceSeqIfNeeded, cleanTextForTtsFallback) {
  const { log, sendMessagesV2, recordSentMessagesV2 } = ports;
  const failure = errorProperties(err);
  const isAborted = Boolean(
    signal?.aborted ||
    avGuard?.cancelled ||
    avGuard?.textFallbackCommitted ||
    failure.name === 'AbortError' ||
    failure.code === 'AUTO_VOICE_TIMEOUT' ||
    failure.code === 'AUTO_VOICE_ABORTED' ||
    failure.code === 'ABORT_ERR',
  );
  if (isAborted || isAutoVoice || failure.httpStatus === 403 || failure.code === 'PERMISSION_DENIED' || !ttsCfg.fallbackToText) throw err;
  const reason = failure.message ?? String(err);
  log(`[tts] ${key} 语音合成/发送失败（${reason}），按兜底策略降级改发文字`);
  const fallbackMsg = cleanTextForTtsFallback(safeText);
  if (!fallbackMsg) throw err;
  const fbGuard = runVoiceGuard(fallbackMsg);
  if (!fbGuard.allowed) throw err;
  await sendMessagesV2(key, [fallbackMsg], []);
  recordSentMessagesV2(key, [fallbackMsg]);
  const readRes = advanceSeqIfNeeded();
  return {
    ok: true,
    key,
    fallbackText: true,
    fallbackReason: reason,
    text: fallbackMsg,
    markedRead: readRes.markedRead,
    markedCount: readRes.markedCount,
  };
}
function createSpeechSender(ports, { rememberSelfSentMessageId }, { recordVoiceSentV2 }) {
  const { getState, cfg, voiceCfg, onOwnerRawSleepTagV2, redactKnownTokensOnly, shouldAuditKey, hasKnownTokenFragment, resolveSessionRole } = ports;
  const { log, getSocialV2State, isSleepingConfigV2, preSleepWaitBlockedV2, acknowledgeMessagesV2 } = ports;
  const { ensureWakeableV2, cancelReplyCheckV2, markReadCalledKeys, saveSocialV2State } = ports;
  const { voiceBudgetCheck, STATE_DIR, sendVoiceV2, voiceBudgetCommit, sendToolSucceededSessions, appendActivity } = ports;
  const state = {};
  const recentSpeakDedup = new Map();
  const SPEAK_DEDUP_WINDOW_MS = 30_000;
  async function speakVoiceV2(key, text, options = {}) {
    const { throughSeq = null, instructions = '', signal = null, autoVoiceGuard = null } = options;
    const { isAutoVoice = false, allowRepeatText = false, fetchImpl = undefined, onBeforeSend = null } = options;
    const liveState = typeof getState === 'function' ? getState() : state;
    const ttsCfg = normalizeTtsConfig(cfg.socialV2?.voice?.tts ?? {});
    if (!ttsCfg.enabled) {
      throw new Error('AI 语音合成（TTS）尚未启用，请先在控制台打开「AI 语音条合成」开关');
    }
    const vc = voiceCfg();
    const origVoiceText = String(text ?? '').trim();
    if (/\[sleep\]/i.test(origVoiceText)) {
      onOwnerRawSleepTagV2(key);
    }
    const rawText = stripHiddenProactiveTags(origVoiceText);
    if (!rawText) throw new Error('语音内容不能为空（请勿仅传入 [SKIP]/[SLEEP] 隐藏标记）');
    const safeText = redactKnownTokensOnly(rawText);
    const auditVoice = shouldAuditKey(key);
    const runVoiceGuard = (val) =>
      typeof evaluateReplyGuard === 'function'
        ? evaluateReplyGuard(val, { shouldAudit: auditVoice, hasKnownTokenFragment })
        : { allowed: !auditVoice || !hasKnownTokenFragment(val), reason: 'token_fragment' };
    const textGuard = runVoiceGuard(safeText);
    if (!textGuard.allowed || (auditVoice && SENSITIVE_RE.test(safeText))) {
      throw new Error(`语音内容疑似包含敏感信息或违规标记（${textGuard.reason || 'sensitive_pattern'}），已拒绝合成发送`);
    }
    const rawInst = typeof instructions === 'string' ? instructions.trim().slice(0, 300) : '';
    const safeInst = rawInst ? redactKnownTokensOnly(rawInst) : '';
    if (safeInst) {
      const instGuard = runVoiceGuard(safeInst);
      if (!instGuard.allowed || (auditVoice && SENSITIVE_RE.test(safeInst))) {
        throw new Error(`语音表演指令疑似包含敏感信息或违规标记（${instGuard.reason || 'sensitive_pattern'}），已拒绝合成发送`);
      }
    }
    const activeRoleName = typeof resolveSessionRole === 'function' ? String(resolveSessionRole(key) || '').trim() : '';
    const normText = safeText.replace(/\s+/g, ' ').trim();
    const dedupParts = [normText];
    if (activeRoleName) dedupParts.push(`__role__:${activeRoleName}`);
    if (safeInst) dedupParts.push(`__inst__:${safeInst}`);
    const dedupSig = dedupParts.join('\n');
    const nowMs = Date.now();
    const prevSpeak = recentSpeakDedup.get(key);
    if (prevSpeak && nowMs - prevSpeak.at <= SPEAK_DEDUP_WINDOW_MS && prevSpeak.normText === dedupSig) {
      log(`[tts] ${key} 30 秒内重复请求相同语音（已拦截防重发）: ${normText.slice(0, 40)}`);
      return { ...prevSpeak.result, ok: true, key, deduplicated: true };
    }
    const advanceSeqIfNeeded = () => {
      const seqNum = Number(throughSeq);
      if (!(Number.isSafeInteger(seqNum) && seqNum > 0)) {
        return { markedRead: false, markedCount: 0 };
      }
      try {
        const st = getSocialV2State(key);
        const canAutoFinish = !(isSleepingConfigV2(st.wakeConfig) && preSleepWaitBlockedV2(st, key));
        const markedCount = acknowledgeMessagesV2(st, seqNum);
        if (canAutoFinish) {
          if (!st.wakeConfig.infinite && !st.wakeConfig.sleepUntil) st.wakeConfig.infinite = true;
          ensureWakeableV2(st, { key });
          st.wakeConfig.confirmedAt = Date.now();
          st.wakeConfig.confirmedBy = 'speak_through_seq';
          cancelReplyCheckV2(key);
          markReadCalledKeys.add(key);
        }
        saveSocialV2State({ key });
        return { markedRead: canAutoFinish, markedCount };
      } catch {
        return { markedRead: false, markedCount: 0 };
      }
    };
    const avGuard = autoVoiceGuard || signal?._autoVoiceGuard || null;
    if (!allowRepeatText) {
      const stForEcho = getSocialV2State(key);
      if (hasRecentCrossChannelEcho(stForEcho?.recentMessages, safeText, { targetChannel: 'voice', nowMs })) {
        return skipEcho(key, normText, advanceSeqIfNeeded(), log);
      }
    }
    try {
      if (signal?.aborted || avGuard?.cancelled || avGuard?.textFallbackCommitted) throw createAutoVoiceAbortError(signal);
      try {
        voiceBudgetCheck(key, vc);
      } catch (vLimitErr) {
        traceVoiceLimit(key, vLimitErr, safeText);
        throw vLimitErr;
      }
      if (typeof onBeforeSend === 'function') {
        await onBeforeSend();
      }
      const cacheDir = path.join(STATE_DIR, 'voice-cache');
      const speech = { text: safeText, config: ttsCfg, roleName: activeRoleName, instructions: safeInst };
      const synth = await synthesizeSpeech({ ...speech, cacheDir, ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}), signal, log });
      if (signal?.aborted || avGuard?.cancelled || avGuard?.textFallbackCommitted) throw createAutoVoiceAbortError(signal);
      const sent = await sendVoiceV2(key, synth.filePath, { guard: true, audit: false, signal, autoVoiceGuard: avGuard });
      voiceBudgetCommit(key);
      rememberSelfSentMessageId(key, sent.messageId);
      if (liveState.sessions?.[key]) {
        sendToolSucceededSessions.add(liveState.sessions[key]);
      }
      const spokenLabel = synth.displayText || cleanTextForTtsFallback(synth.cleanText) || synth.cleanText;
      recordVoiceSentV2(key, sent, `[语音] ${spokenLabel}`);
      const readRes = advanceSeqIfNeeded();
      log(
        `[tts] ${key} 已发送 ${synth.engineUsed}${synth.hasRoleBinding ? ` (角色声线:${synth.roleName})` : ''} 语音条 (${sent.detail}, messageId=${sent.messageId ?? '?'})`,
      );
      appendActivity(`${key} [tts:${synth.engineUsed}] ${spokenLabel.slice(0, 60)}`);
      const engine = { engineUsed: synth.engineUsed, roleName: synth.roleName || '', hasRoleBinding: Boolean(synth.hasRoleBinding) };
      const voice = { cleanText: synth.cleanText, displayText: spokenLabel, detail: sent.detail, duration: sent.duration };
      const result = { ok: true, key, messageId: sent.messageId ?? null, ...engine, ...voice, fallbackText: false, ...readRes };
      recentSpeakDedup.set(key, { normText: dedupSig, at: Date.now(), result });
      if (recentSpeakDedup.size > 100) {
        const oldest = recentSpeakDedup.keys().next().value;
        if (oldest) recentSpeakDedup.delete(oldest);
      }
      return result;
    } catch (err) {
      return fallbackVoice(ports, key, err, signal, avGuard, isAutoVoice, ttsCfg, safeText, runVoiceGuard, advanceSeqIfNeeded, cleanTextForTtsFallback);
    }
  }
  function cleanTextForTtsFallback(raw) {
    return stripTtsPerformanceMarkup(raw).slice(0, 220);
  }
  return { recentSpeakDedup, speakVoiceV2, cleanTextForTtsFallback };
}
function createVoicePrewarm(ports) {
  const { cfg, redactKnownTokensOnly, shouldAuditKey, hasKnownTokenFragment, resolveSessionRole, STATE_DIR, log } = ports;
  async function prewarmAutoVoiceV2(key, text, { instructions = '', fetchImpl = undefined } = {}) {
    const ttsCfg = normalizeTtsConfig(cfg.socialV2?.voice?.tts ?? {});
    if (!ttsCfg.enabled) return { ok: false, reason: 'tts_disabled' };
    const rawText = stripHiddenProactiveTags(String(text ?? '').trim());
    if (!rawText) return { ok: false, reason: 'empty_text' };
    const safeText = redactKnownTokensOnly(rawText);
    const auditVoice = shouldAuditKey(key);
    const runVoiceGuard = (val) =>
      typeof evaluateReplyGuard === 'function'
        ? evaluateReplyGuard(val, { shouldAudit: auditVoice, hasKnownTokenFragment })
        : { allowed: !auditVoice || !hasKnownTokenFragment(val), reason: 'token_fragment' };
    const textGuard = runVoiceGuard(safeText);
    if (!textGuard.allowed || (auditVoice && SENSITIVE_RE.test(safeText))) {
      return { ok: false, reason: 'guard_blocked' };
    }
    const rawInst = typeof instructions === 'string' ? instructions.trim().slice(0, 300) : '';
    const safeInst = rawInst ? redactKnownTokensOnly(rawInst) : '';
    if (safeInst && (!runVoiceGuard(safeInst).allowed || (auditVoice && SENSITIVE_RE.test(safeInst)))) {
      return { ok: false, reason: 'inst_guard_blocked' };
    }
    const activeRoleName = typeof resolveSessionRole === 'function' ? String(resolveSessionRole(key) || '').trim() : '';
    const cacheDir = path.join(STATE_DIR, 'voice-cache');
    return prewarmSpeechSynthesis({
      text: safeText,
      config: ttsCfg,
      roleName: activeRoleName,
      instructions: safeInst,
      cacheDir,
      ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
      log,
    });
  }
  return prewarmAutoVoiceV2;
}
import { createSlangResearch } from './v5-media-slang.js';
export function createMediaAndVoiceActions(deps) {
  return assembleMediaAndVoiceActions({
    mediaHost: deps,
    mediaSessions: deps,
    libraryState: deps,
    ownerMessaging: deps,
    voiceDelivery: deps,
    mediaGuard: deps,
    sendActions: deps,
    slangLearning: deps,
  });
}
export function assembleMediaAndVoiceActions(services) {
  const ports = resolveMediaPorts(services);
  const session = createMediaSession(ports);
  const { selfRefShownSessions, genImageSendTimes, rememberSelfSentMessageId, isSelfSentMessageId } = session;
  const ledger = createVoiceLedger(ports);
  const { recordVoiceSentV2, verifyVoiceMessageSent } = ledger;
  const sendVoiceForV2 = createVoiceFileSender(ports, ledger);
  const { recentSpeakDedup, speakVoiceV2, cleanTextForTtsFallback } = createSpeechSender(ports, session, ledger);
  registerMediaCleanup(ports, session, recentSpeakDedup);
  const prewarmAutoVoiceV2 = createVoicePrewarm(ports);
  const sendStickerV2 = createStickerSender(ports, session);
  const { resolveSelfAvatarPath, getSelfAvatarThumbForSession, sendSelfImageV2 } = createSelfImages(ports, session);
  const budget = createImageBudget(ports, session);
  const { checkImageBudget, getRateLimitStatus, resetRateLimits } = budget;
  const sendGeneratedImageV2 = createGeneratedSender(ports, session, budget);
  const sendWebImageV2 = createWebSender(ports, session, budget);
  const { sendExtractedVideoV2 } = createVideoDelivery({
    STATE_DIR: ports.STATE_DIR,
    activeSendChainStore: ports.activeSendChainStore,
    getBotForKey: ports.getBotForKey,
    redactKnownTokensOnly: ports.redactKnownTokensOnly,
    shouldAuditKey: ports.shouldAuditKey,
    hasKnownTokenFragment: ports.hasKnownTokenFragment,
    captureSendGuard: ports.captureSendGuard,
    sendChainKey: ports.sendChainKey,
    sendChainFor: ports.sendChainFor,
    rememberSendChain: ports.rememberSendChain,
    rememberSelfSentMessageId,
  });
  const sendBiliDigestForwardV2 = createDigestSender(ports, session);
  const runSlangResearch = createSlangResearch(ports);
  const { sendFastPokeV2 } = createQuickPoke(ports);
  return {
    recentSpeakDedup,
    selfRefShownSessions,
    genImageSendTimes,
    checkImageBudget,
    getRateLimitStatus,
    resetRateLimits,
    recordVoiceSentV2,
    verifyVoiceMessageSent,
    sendVoiceForV2,
    speakVoiceV2,
    prewarmAutoVoiceV2,
    cleanTextForTtsFallback,
    rememberSelfSentMessageId,
    isSelfSentMessageId,
    sendStickerV2,
    sendFastPokeV2,
    resolveSelfAvatarPath,
    getSelfAvatarThumbForSession,
    sendSelfImageV2,
    sendGeneratedImageV2,
    sendWebImageV2,
    sendExtractedVideoV2,
    sendBiliDigestForwardV2,
    runSlangResearch,
  };
}
