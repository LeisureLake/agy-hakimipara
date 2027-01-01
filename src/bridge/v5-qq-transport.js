import { qqSendOptions } from './config-and-token-guard.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { escapeCqText, sleep, withTimeout } from './bootstrap-fs-and-lock.js';
import { buildLongForwardNodes, isUpstreamQuotaOrAuthError, shouldPackLongForward } from '../group-enhancements.js';
import { splitForQQ } from '../md-to-plain.js';
import { text } from '../onebot-client.js';
import { isGroupSessionKey, parsePlatformKey } from '../platform-key.js';
import { downgradeQqFacesForPlain, isQqFaceEnabled, lookupQqFaceById, normalizeQqFaceConfig, parseQqFaceSegments } from '../qq-faces.js';
import {} from '../v5/qq-context.js';
function createSendChains({ canonicalV2Key, log }, sendChains) {
  const activeSendChainStore = typeof AsyncLocalStorage === 'function' ? new AsyncLocalStorage() : { getStore: () => undefined, run: (_store, fn) => fn() };
  const SEND_CHAIN_SAFETY_TIMEOUT_MS = 90_000;
  const sendChainKey = (key) => (typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '') || String(key);
  const sendChainFor = (key) => {
    const canonical = sendChainKey(key);
    if (activeSendChainStore.getStore() === canonical) {
      return Promise.resolve();
    }
    return sendChains.get(canonical) ?? Promise.resolve();
  };
  function rememberSendChain(key, chain) {
    const canonical = sendChainKey(key);
    if (activeSendChainStore.getStore() === canonical) {
      return chain;
    }
    sendChains.set(canonical, chain);
    let guardTimer = setTimeout(() => {
      guardTimer = null;
      if (sendChains.get(canonical) === chain) {
        sendChains.delete(canonical);
        if (typeof log === 'function') {
          log(`[send-chain] 警告：${canonical} 发送链超过 ${Math.round(SEND_CHAIN_SAFETY_TIMEOUT_MS / 1000)}s 未收口，已自动释放队列锁防止消息阻塞`);
        }
      }
    }, SEND_CHAIN_SAFETY_TIMEOUT_MS);
    guardTimer.unref?.();
    const cleanup = () => {
      if (guardTimer) {
        clearTimeout(guardTimer);
        guardTimer = null;
      }
      if (sendChains.get(canonical) === chain) sendChains.delete(canonical);
    };
    chain.then(cleanup, cleanup);
    return chain;
  }
  function resetSendChain(key) {
    if (!key) return;
    sendChains.delete(sendChainKey(key));
  }
  return { activeSendChainStore, sendChainKey, sendChainFor, rememberSendChain, resetSendChain };
}
function createSendPolicy({
  getBot,
  bot,
  cfg,
  getBotForKey,
  isOwnerChatSessionKey,
  isOwnerQqSessionKey,
  getCurrentMode,
  currentMode,
  getState,
  state,
  sessionPolicy,
  socialV2,
  isSessionAllowedInCurrentMode,
  allowed,
  readRoleState,
}) {
  const checkOwnerChat = (k) => (typeof isOwnerChatSessionKey === 'function' ? Boolean(isOwnerChatSessionKey(k)) : Boolean(isOwnerQqSessionKey?.(k)));
  function shouldAuditKey(key) {
    const liveMode = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
    if (liveMode === 'closed-agent') {
      return !checkOwnerChat(key);
    }
    return true;
  }
  function captureSendGuard(key, { ai = false, explicitAllow = false } = {}) {
    const liveState = typeof getState === 'function' ? getState() : typeof state !== 'undefined' ? state : { sessions: {} };
    const liveBot = typeof getBot === 'function' ? getBot() : bot;
    const policy = sessionPolicy(key);
    const sessionId = liveState.sessions[key];
    const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : liveBot;
    const startEpoch = Number(targetBot?._connectionEpoch ?? 0);
    return () => {
      const curState = typeof getState === 'function' ? getState() : state;
      const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
      const curBot = typeof getBot === 'function' ? getBot() : bot;
      const currentTargetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : curBot;
      if (currentTargetBot && Number(currentTargetBot._connectionEpoch ?? 0) !== startEpoch) {
        const err = new Error('发送已取消：OneBot 连接或账号已切换');
        err.code = 'ONEBOT_RECONFIGURED';
        throw err;
      }
      if (ai && (shouldBlockSilentReply(key) || (curMode === 'reserved2' && (socialV2.paused || cfg.socialV2?.enabled === false)))) {
        throw new Error('发送已取消：AI 已暂停、关闭或进入静默模式');
      }
      if (!isSessionAllowedInCurrentMode(key) || policy !== sessionPolicy(key) || (sessionId && curState.sessions[key] !== sessionId)) {
        throw new Error('发送已取消：会话、模式或白名单已变化');
      }
      if (explicitAllow && curMode === 'closed-agent') {
        const parsedGuard = typeof parsePlatformKey === 'function' ? parsePlatformKey(key) : null;
        const [kind, id] = parsedGuard ? [parsedGuard.kind, parsedGuard.id] : key.split(':');
        const guardPlat = parsedGuard ? parsedGuard.platform : '';
        if (!allowed(kind, id, cfg, guardPlat)) throw new Error('发送已取消：目标已不在白名单');
      }
    };
  }
  function shouldBlockSilentReply(key) {
    const roleState = readRoleState();
    return roleState.mode === 'silent' && !checkOwnerChat(key);
  }
  return { checkOwnerChat, shouldAuditKey, captureSendGuard, shouldBlockSilentReply };
}
function createEncoder({ KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS, hasKnownTokenFragment, cfg }) {
  function redactKnownTokensOnly(textVal) {
    let s = String(textVal ?? '');
    for (const setRef of [KNOWN_AGENT_TOKENS, EXTRA_PROTECTED_TOKENS]) {
      for (const token of setRef) {
        if (token && s.includes(token)) s = s.split(token).join('***');
      }
    }
    return hasKnownTokenFragment(s) ? '***' : s;
  }
  function encode(key, segments) {
    const qqFaceCfg =
      typeof normalizeQqFaceConfig === 'function' ? normalizeQqFaceConfig(cfg.socialV2?.qqFace) : { enabled: true, maxPerBubble: 5, nonQqFallback: 'emoji' };
    const plainFallback = (s) => (typeof downgradeQqFacesForPlain === 'function' ? downgradeQqFacesForPlain(s, qqFaceCfg.nonQqFallback) : s);
    const buildPartSegments = (partText) => {
      const escaped = escapeCqText(partText);
      if (typeof isQqFaceEnabled === 'function' && typeof parseQqFaceSegments === 'function' && isQqFaceEnabled(cfg, key)) {
        const parsed = parseQqFaceSegments(escaped, {
          mode: 'qq',
          maxPerBubble: qqFaceCfg.maxPerBubble,
          nonQqFallback: qqFaceCfg.nonQqFallback === 'strip' ? 'strip' : 'emoji',
        });
        if (parsed.hasFace) return parsed.segments;
        return text(parsed.downgradedCount > 0 || parsed.invalidCount > 0 ? parsed.plainText : escaped);
      }
      return text(plainFallback(escaped));
    };
    const safeSegments = [];
    if (Array.isArray(segments) && segments.length > 0) {
      for (const seg of segments) {
        if (seg?.type === 'text') {
          const cleanTxt = escapeCqText(redactKnownTokensOnly(String(seg.data?.text ?? '')));
          if (cleanTxt) safeSegments.push({ type: 'text', data: { text: cleanTxt } });
        } else if (seg?.type === 'face' && typeof lookupQqFaceById === 'function' && lookupQqFaceById(seg.data?.id)) {
          safeSegments.push({ type: 'face', data: { id: String(lookupQqFaceById(seg.data.id).id) } });
        }
      }
    }
    return { buildPartSegments, plainFallback, safeSegments };
  }
  return { redactKnownTokensOnly, encode };
}
function errorDetail(error) {
  return error && typeof error === 'object' && 'message' in error ? error.message : undefined;
}
// The channel owns per-session receipts. Stop on first failure in both delivery paths.
function createChannel(base, captureSendGuard) {
  const { botPermissions, cfg, log, getBot, bot, getBotForKey, isWechatKey } = base;
  const { getSelfUserId, selfUserId, getSelfDisplayName, selfDisplayName } = base;
  const { SEND_TIMEOUT_MS, rememberSelfSentMessageId, markGroupMuted } = base;
  function canFallbackAfterForwardError(error) {
    if (!error || typeof error !== 'object') return false;
    const err = error;
    const code = String(err.code || '').trim();
    if (['ONEBOT_RECONFIGURED', 'ONEBOT_RESET', 'ONEBOT_CLOSED'].includes(code)) return false;
    if (err._notSentOverWs === true) return true;
    if (err.name !== 'OneBotApiError') return false;
    if (err.retcode === 404 || err.retcode === 1404) return true;
    const textMsg = String(err.wording || '') + ' ' + String(err.message || '');
    return /(?:unsupported|not[_\s-]?(?:support|implement)|unknown[_\s-]?(?:action|api)|invalid[_\s-]?action|does[_\s-]?not[_\s-]?exist|不支持|未实现|未知(?:动作|接口))/i.test(
      textMsg,
    );
  }
  async function trySendGroupForward(groupId, rawText, sessionKey = '', onSentMessageId = null) {
    const fwdKey = sessionKey || `group:${groupId}`;
    if (String(fwdKey).startsWith('wechat:') || (typeof isWechatKey === 'function' && isWechatKey(fwdKey))) return false;
    const pFwd = botPermissions.evaluate({
      action: 'sendForward',
      actorRole: 'autonomous',
      groupId: String(groupId),
      sessionKey: fwdKey,
      commit: true,
    });
    if (!pFwd.allowed) return false;
    const liveSelfUid = typeof getSelfUserId === 'function' ? getSelfUserId() : selfUserId;
    const liveSelfDisp = typeof getSelfDisplayName === 'function' ? getSelfDisplayName() : selfDisplayName;
    const liveBot = typeof getBot === 'function' ? getBot() : bot;
    try {
      const nodes = buildLongForwardNodes(rawText, {
        selfUserId: liveSelfUid || '10000',
        selfNickname: liveSelfDisp || '哈基米',
        ...(cfg.socialV2?.longForward?.chunkMaxChars !== undefined ? { chunkMaxChars: cfg.socialV2.longForward.chunkMaxChars } : {}),
      });
      if (!nodes.length) return false;
      const targetBot = typeof getBotForKey === 'function' ? getBotForKey(fwdKey) : liveBot;
      if (!targetBot) throw new Error('未连接 OneBot');
      const fwdRes = await withTimeout(
        targetBot.call(
          'send_group_forward_msg',
          { group_id: Number(groupId), messages: nodes },
          typeof qqSendOptions === 'function' ? qqSendOptions('forward', SEND_TIMEOUT_MS) : { timeoutMs: SEND_TIMEOUT_MS },
        ),
        SEND_TIMEOUT_MS,
        `QQ合并转发 ${fwdKey}`,
      );
      if (fwdRes?.message_id != null) recordReceipt(rememberSelfSentMessageId, fwdKey, fwdRes.message_id, onSentMessageId);
      log(`[long_forward] 群 ${groupId} 超长回复（${String(rawText || '').length} 字）已打包为合并转发卡片发送`);
      return true;
    } catch (err) {
      const fallback = canFallbackAfterForwardError(err);
      const action = fallback ? '明确未发送或不支持，回落普通分条' : '中止且禁止降级重发';
      log(`[long_forward] 群 ${groupId} 合并转发${action}：${err instanceof Error ? err.message : err}`);
      if (!fallback) throw err;
      return false;
    }
  }
  const sendChains = new Map();
  const lastSendFailed = new Map();
  function sendToQQ(key, msg, options = {}) {
    const { ai = false, targetBot = bot, onSentMessageId, render, segments, forward } = options;
    const policy = captureSendGuard(key, { ai });
    function guard() {
      if (options.checkCurrentTarget && options.checkCurrentTarget() !== true) throw new Error('发送目标已不再获准');
      policy();
    }
    const kind = options.kind ?? key.split(':')[0],
      id = options.id ?? key.split(':')[1];
    const parts = segments?.length ? [null] : splitForQQ(msg);
    if (!parts.length && !forward) return Promise.resolve(false);
    let confirmed = 0;
    function fail(error) {
      lastSendFailed.set(key, true);
      const detail = String(error && typeof error === 'object' && 'message' in error ? (error.message ?? error) : error);
      const progress = parts.length > 1 ? `，已确认 ${confirmed}/${parts.length} 段` : '';
      log(`QQ 发送失败 (${key}${progress}):`, detail);
      if (kind === 'group' && /禁言|shut\s*up|muted|retcode[=:\s]*120\b|result[=:\s]*120\b/i.test(detail)) {
        markGroupMuted(key, 600, '发送触发禁言错误码');
      }
    }
    async function sendPart(part) {
      guard();
      if (!targetBot) throw new Error('未连接 OneBot');
      const body = part === null ? segments : render ? render(part) : text(escapeCqText(part));
      const sendOpts = typeof qqSendOptions === 'function' && !key.startsWith('wechat:') ? qqSendOptions(kind ?? '', SEND_TIMEOUT_MS) : undefined;
      const request = kind === 'private' ? targetBot.sendPrivateMessage(Number(id), body, sendOpts) : targetBot.sendGroupMessage(Number(id), body, sendOpts);
      const sent = await withTimeout(request, SEND_TIMEOUT_MS, `QQ发送 ${kind}:${id}`);
      confirmed++;
      rememberSelfSentMessageId(key, sent?.message_id);
      if (typeof onSentMessageId === 'function' && sent?.message_id != null) notifySent(onSentMessageId, sent.message_id);
    }
    return (options.prior ?? Promise.resolve())
      .then(async () => {
        if (forward) {
          guard();
          if (await forward()) return true;
        }
        for (const [index, part] of parts.entries()) {
          if (index) await sleep(cfg.sendDelayMs);
          await sendPart(part);
        }
        return confirmed > 0;
      })
      .then(
        (ok) => {
          if (ok) lastSendFailed.delete(key);
          else lastSendFailed.set(key, true);
          return ok;
        },
        (error) => {
          fail(error);
          return false;
        },
      );
  }
  function lastSendSucceeded(key) {
    return lastSendFailed.get(key) !== true;
  }
  return {
    sendChains,
    lastSendFailed,
    lastSendSucceeded,
    canFallbackAfterForwardError,
    trySendGroupForward,
    sendToQQ,
  };
}
function notifySent(fn, id) {
  try {
    fn(id);
  } catch (cause) {
    fallbackChannel.publish('bridge.qq-send-chain-and-prompt-queue:fallback:sendToQQ.onSentMessageId', cause);
  }
}
function recordReceipt(remember, key, id, onSent) {
  remember(key, id);
  if (typeof onSent === 'function') notifySent(onSent, id);
}
// Reply references are not an ordinary user-supplied segment. Only accept a
// guarded owner operation targeting the same QQ group at the head of its queue.
function insertOwnerReply(key, id, guard, segments) {
  if (id === undefined) return true;
  if (!/^qq:group:[1-9]\d*$/.test(key) || !/^-?[1-9]\d{0,19}$/.test(id) || !guard?.()) return false;
  if (segments.length !== 1 || segments[0]?.type !== 'text') return false;
  segments.unshift({ type: 'reply', data: { id } });
  return true;
}
function outgoingQqGroup(kind, platform, key) {
  return kind === 'group' && (!platform || platform === 'qq') && !String(key).startsWith('wechat:');
}
function createSender(base, channel, chains, encoder) {
  const { getBot, bot, getBotForKey, cfg, log, beforeAiTextSend } = base;
  const { sendChainFor, rememberSendChain, sendChainKey, activeSendChainStore } = chains;
  const { encode, redactKnownTokensOnly } = encoder;
  function enqueueMessage(
    key,
    msg,
    { ai = false, segments = null, checkCurrentTarget = null, ownerReplyId, forwardMode = 'auto', onSentMessageId = null } = {},
  ) {
    const safeMsg = redactKnownTokensOnly(msg);
    const parsedTarget = typeof parsePlatformKey === 'function' ? parsePlatformKey(key) : null;
    const kind = parsedTarget ? parsedTarget.kind : key.split(':')[0];
    const id = parsedTarget ? parsedTarget.id : key.split(':')[1];
    const liveBot = typeof getBot === 'function' ? getBot() : bot;
    const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : liveBot;
    if (kind === 'group' && ai && /^\s*(?:❌|⚠️|Error[:\s]|\[(?:error|429|403|401)\])/i.test(safeMsg) && isUpstreamQuotaOrAuthError(safeMsg)) {
      log(`[quota_error_hidden] 拦截向群 ${key} 输出疑似上游故障文案: ${safeMsg.slice(0, 120)}`);
      return Promise.resolve(false);
    }
    if (ai && typeof beforeAiTextSend === 'function') {
      try {
        beforeAiTextSend(key);
      } catch (cause) {
        fallbackChannel.publish('bridge.qq-send-chain-and-prompt-queue:fallback:sendToQQ.beforeAiTextSend', cause);
      }
    }
    const sendChain = sendChainFor(key);
    const { safeSegments, plainFallback, buildPartSegments } = encode(key, segments);
    if (!insertOwnerReply(key, ownerReplyId, checkCurrentTarget, safeSegments)) {
      return Promise.resolve(false);
    }
    const isQqGroup = outgoingQqGroup(kind, parsedTarget?.platform, key);
    const fwdMode = String(forwardMode || 'auto')
      .trim()
      .toLowerCase();
    const useForward =
      !safeSegments.length &&
      isQqGroup &&
      (fwdMode === 'force' ? true : fwdMode === 'never' ? false : shouldPackLongForward(safeMsg, cfg.socialV2?.longForward));
    const batch = {
      prior: sendChain,
      ai,
      checkCurrentTarget,
      kind,
      id,
      targetBot,
      render: buildPartSegments,
      segments: safeSegments,
      onSentMessageId,
    };
    if (useForward) batch.forward = () => channel.trySendGroupForward(id, plainFallback(safeMsg), key, onSentMessageId);
    const result = channel.sendToQQ(key, safeMsg, batch);
    if (!safeSegments.length && !useForward && !safeMsg) return rememberSendChain(key, result);
    const paced = result.then(async (ok) => {
      await sleep(cfg.sendDelayMs);
      return ok;
    });
    if (activeSendChainStore.getStore() === sendChainKey(key)) return paced;
    rememberSendChain(key, paced);
    return result;
  }
  return enqueueMessage;
}
export function createTransport(parts) {
  const policy = createSendPolicy(parts.policy);
  const channel = createChannel(parts.delivery, policy.captureSendGuard);
  const chains = createSendChains(parts.delivery, channel.sendChains);
  const encoder = createEncoder(parts.encode);
  const sendToQQ = createSender(parts.delivery, channel, chains, encoder);
  const { redactKnownTokensOnly } = encoder;
  const { shouldBlockSilentReply } = policy;
  const { log, redactSensitiveText, appendActivity, getCurrentMode, currentMode, turnNoticeTimes } = parts.notices;
  async function reportTurnFailure(key, kind, error, notify = true) {
    if (kind === 'error') {
      const detail = redactSensitiveText(redactKnownTokensOnly(String(errorDetail(error) ?? error ?? '未知错误'))).slice(0, 500);
      log(`⚠️ agent 处理出错 (${key})：${detail}`);
      appendActivity(`${key} agent 处理出错：${detail.slice(0, 80)}`);
    } else {
      log(`⏹️ 回合被中止 (${key})`);
    }
    const detailStr = String(errorDetail(error) ?? error ?? '');
    if (isGroupSessionKey(key) || isUpstreamQuotaOrAuthError(detailStr)) return false;
    const liveMode = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
    if (!notify || liveMode === 'reserved2' || shouldBlockSilentReply(key)) return false;
    const now = Date.now();
    if (now - (turnNoticeTimes.get(key) ?? 0) < 5 * 60 * 1000) return false;
    turnNoticeTimes.set(key, now);
    await sendToQQ(key, kind === 'error' ? '⚠️ 暂时无法处理消息，请稍后再试。' : '⏹️ 已停止', {
      ai: true,
    });
    return true;
  }
  return {
    ...chains,
    ...channel,
    ...policy,
    redactKnownTokensOnly,
    sendToQQ,
    reportTurnFailure,
    errorDetail,
  };
}
