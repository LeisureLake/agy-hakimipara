import { sanitizeDisplayName } from '../memory-sqlite.js';
/**
 * 二代社交唤醒调度、防抢话合并、预热快照与主动定时器运行时
 * (src/bridge/wake-scheduler-runtime.js)
 */
import { buildPrivateCrossGroupMemory } from '../bm25-search.js';
import { sessionSendConfig } from '../send-limits.js';
import { evaluateContinuationRateLimit } from './outbound-reply-pipeline.js';
import { buildOwnerRecentCrossChannelDialog, resolveOwnerChannelPersonaSignature } from '../desktop-pet.js';
import { evaluateGroupRhythmGuardrails, evaluateGroupSmartChime, isInNightQuietHours } from '../group-enhancements.js';
import { computeDynamicGroupCadence } from '../group-intelligence.js';
import { truncateText } from '../md-to-plain.js';
import {
  buildOwnerAlarmPrompt,
  buildOwnerProactivePrompt,
  classifyOwnerProactiveEvent,
  deriveOwnerSleepWindow,
  normalizeOwnerEventAlarm,
  resolveOwnerProactiveSlot,
  stagePrivateTopic,
} from '../owner-proactive.js';
import { resolveCircadianPhase } from '../companion-state.js';
import {
  parsePlatformKey,
  isGroupSessionKey,
  isPrivateSessionKey,
} from '../platform-key.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import {
  DEFAULT_MESSAGE_MERGE_WAIT_MS,
  DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS,
  DEFAULT_PUNCT_FAST_WAIT_MS,
  DIRECT_CALLOUT_WAKE_REASON_RE,
  hasTerminalSentencePunctuation,
  canShortenQuestionWindow,
  computeMessageMergeDelay,
  createUserCadenceLearner,
  normalizeMessageMergeConfig,
  resolveExistingWakeUpdate,
  resolvePrivateFastMergeWaitMs,
  resolveSmartDirectMergeWaitMs,
  shouldApplyMessageMerge,
} from '../message-merge.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { buildStickerContext } from '../sticker-lib.js';
import { evaluateQuotaBrake } from './quota-brake.js';
import { boundedTimerDelay, convKey } from './bootstrap-fs-and-lock.js';
import {
  lookupFriendProactiveConfig,
  normalizeFriendProactiveKey,
} from '../friend-proactive.js';

const WAKE_PRIORITY_TABLE = Object.freeze({
  bootstrap: 120,
  admin: 120,
  reminder: 110,
  private: 100,
  fact_check: 95,
  idiom_analyze: 95,
  trpg_crit: 95,
  tabletop_host: 95,
  atMention: 90,
  fact_check_auto: 90,
  direct: 85,
  question: 80,
  speaker: 75,
  nameMention: 70,
  group_increase: 65,
  keyword: 60,
  anyMessage: 50,
  replyCheck: 40,
  ncmInviteAuto: 35,
  ncm_invite_auto: 35,
  timeout: 30,
  ownerEventAlarm: 28,
  ncmSoloOpen: 27,
  ncm_solo_open: 27,
  ownerMorningAlarm: 25,
  ncmTrackChange: 22,
  ncm_track_change: 22,
  proactiveCheck: 20,
});
export { WAKE_PRIORITY_TABLE as WAKE_PRIORITY };

const TIMER_WAKE_REASONS = new Set([
  'timeout', 'replyCheck', 'proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm',
  'ncmSoloOpen', 'ncm_solo_open', 'ncmTrackChange', 'ncm_track_change',
  'ncmInviteAuto', 'ncm_invite_auto', 'bootstrap', 'admin',
]);

export function wakePriorityV2(reason) {
  const base = String(reason ?? '').split(':')[0];
  return WAKE_PRIORITY_TABLE[base] ?? 0;
}

export function isDirectedWakeReason(reason) {
  return ['private', 'atMention', 'nameMention', 'poke', 'direct', 'fact_check', 'fact_check_auto', 'idiom_analyze', 'trpg_crit', 'tabletop_host'].includes(
    String(reason ?? '').split(':')[0],
  );
}

const CATCH_REPLY_WINDOW_MS = 180_000;
const CATCH_REPLY_MAX_PARTICIPANTS = 6;
const CATCH_REPLY_MAX_ROUNDS = 5;
const CATCH_REPLY_MAX_OTHER_MSGS = 5;

export function recordCatchReplyParticipant(st, speakerUid, nowMs = Date.now()) {
  const uid = String(speakerUid || '').trim();
  if (!st || !uid) return;
  if (!(st._catchReplyMap instanceof Map)) st._catchReplyMap = new Map();
  st._catchReplyMap.delete(uid);
  st._catchReplyMap.set(uid, { at: nowMs, rounds: 0, otherMsgs: 0 });
  for (const [k, v] of st._catchReplyMap.entries()) {
    if (!v || (nowMs - v.at) > CATCH_REPLY_WINDOW_MS) st._catchReplyMap.delete(k);
  }
  while (st._catchReplyMap.size > CATCH_REPLY_MAX_PARTICIPANTS) {
    const oldest = st._catchReplyMap.keys().next().value;
    if (oldest === undefined) break;
    st._catchReplyMap.delete(oldest);
  }
}

export function evaluateCatchReplyFollowup(st, speakerUid, event, effectiveSelfId = '', nowMs = Date.now()) {
  const uid = String(speakerUid || '').trim();
  if (!st || !uid || !(st._catchReplyMap instanceof Map) || st._catchReplyMap.size === 0) return false;
  const selfStr = String(effectiveSelfId || '').trim();
  const mentionsOther = Array.isArray(event?.message) && event.message.some((seg) => {
    if (seg?.type !== 'at') return false;
    const qq = String(seg.data?.qq ?? '').trim();
    return Boolean(qq && qq !== 'all' && (!selfStr || qq !== selfStr));
  });
  let matched = false;
  for (const [k, entry] of [...st._catchReplyMap.entries()]) {
    if (!entry || (nowMs - entry.at) > CATCH_REPLY_WINDOW_MS) {
      st._catchReplyMap.delete(k);
      continue;
    }
    if (k === uid) {
      if (!mentionsOther && entry.rounds < CATCH_REPLY_MAX_ROUNDS && entry.otherMsgs <= CATCH_REPLY_MAX_OTHER_MSGS) {
        entry.rounds += 1;
        entry.otherMsgs = 0;
        entry.at = nowMs;
        matched = true;
      }
    } else {
      entry.otherMsgs += 1;
      if (entry.otherMsgs > CATCH_REPLY_MAX_OTHER_MSGS) st._catchReplyMap.delete(k);
    }
  }
  return matched;
}

export function isTimerWakeReason(reason) {
  return TIMER_WAKE_REASONS.has(String(reason ?? '').split(':')[0]);
}

// 和常规发送共用会话频率与拍一拍冷却。在第一个 await 之前同步占位。
function reservePokeBack(st, cfg, parsed, botPermissions) {
  const now = Date.now();
  const limits = sessionSendConfig(cfg, parsed.key);
  const rate = evaluateContinuationRateLimit({
    sendTimes: st.sendTimes, now, requestedCount: 1,
    maxPerMin: Number(limits.maxSendPerMinute), maxPerHr: Number(limits.maxSendPerHour),
  });
  if (!rate.allowed) return null;
  const permission = { action: 'sendPoke', actorRole: 'autonomous', groupId: parsed.id, sessionKey: parsed.key };
  const reservation = botPermissions?.reservePoke?.(permission) ?? botPermissions?.evaluate({ ...permission, commit: true });
  if (reservation && !reservation.allowed) return null;
  st.sendTimes ??= [];
  st.sendTimes.push(now);
  return (charged) => {
    reservation?.finish?.(charged);
    if (!charged) {
      const i = st.sendTimes.indexOf(now);
      if (i >= 0) st.sendTimes.splice(i, 1);
    } else if (st.sendTimes.length > 500) st.sendTimes = st.sendTimes.slice(-500);
  };
}

const isPokeEntry = m => (m?.kind === 'poke' || m?.isPoke === true)
  && !m.isSelf && m.poke?.targetIsSelf !== false && Boolean(m.userId);

// onBeforeWake 是异步的。记录钩子实际看到的目标，不在返回后换成另一条最新未读。
export function capturePokeTrigger(st, triggerSeq = 0) {
  if (!Array.isArray(st?.unread)) return null;
  const entry = st.unread.findLast(m => isPokeEntry(m) && (!triggerSeq || Number(m.seq) === Number(triggerSeq)));
  if (!entry) return null;
  const userId = String(entry.userId).trim();
  const seq = Number(entry.seq) || 0;
  const matches = m => isPokeEntry(m) && String(m.userId).trim() === userId
    && (seq > 0 ? Number(m.seq) === seq : m === entry);
  return { userId, seq, sender: entry.sender, matches };
}

// 同一会话只允许一个在途动作，平台接受后再冷却 10 秒。
const pokeBackBusy = new Set();
const pendingPokeReceipts = new Set(); // 已开始但未及时确认的原始事件，不能因会话冷却结束而重发
export async function executeControlledPokeBackV2({
  key = '',
  st = null,
  trigger = capturePokeTrigger(st),
  cfg = {},
  canPokeBack = () => true,
  v2ToolEnabled = null,
  getBotForKey = null,
  captureSendGuard = null,
  botPermissions = null,
  saveSocialV2State = null,
  log = () => {},
} = {}) {
  if (!key || !st || typeof v2ToolEnabled !== 'function' || !v2ToolEnabled('sendPoke')) return false;
  const parsed = parsePlatformKey(key);
  if (!parsed?.explicit || parsed.kind !== 'group' || pokeBackBusy.has(parsed.key)) return false;
  if (!trigger || !st.unread?.some(trigger.matches)) return false;
  const { userId: targetUid, matches: samePoke } = trigger;
  if (!/^[1-9]\d*$/.test(targetUid) || !Number.isSafeInteger(Number(targetUid))) return false;
  const eventKey = `${parsed.key}:${targetUid}:${trigger.seq}`;
  if (pendingPokeReceipts.has(eventKey)) return false;
  const record = () => recordConfirmedPokeBack({ key, st, trigger, saveSocialV2State, log });
  let finish, charged = false;
  try {
    if (!canPokeBack()) return false;
    const activeBot = typeof getBotForKey === 'function' ? getBotForKey(key) : null;
    if (typeof activeBot?.raw !== 'function') return false;
    const guard = captureSendGuard?.(key, { ai: true, explicitAllow: true });
    guard?.();
    finish = reservePokeBack(st, cfg, parsed, botPermissions);
    if (!finish) return false;
    pokeBackBusy.add(parsed.key);
    const params = { group_id: Number(parsed.id), user_id: Number(targetUid) };
    // 微信执行器延迟领取时，重新检查模式、会话、目标、当前权限和连接。
    const canClaim = () => {
      guard?.();
      return canPokeBack() && v2ToolEnabled('sendPoke') && getBotForKey(key) === activeBot
        && st.unread?.some(samePoke)
        && botPermissions?.resolveActionAllowed?.('sendPoke', 'autonomous', parsed.id, parsed.platform)?.allowed !== false;
    };
    const whale = activeBot.peerId === 'whale-wechat-4x';
    const result = whale
      ? await activeBot.raw('group_poke', params, { canClaim })
      : await activeBot.raw('group_poke', params);
    if (whale ? result?.ok !== true : result === false || result?.ok === false) {
      // 已开始但丢失回执时保留未读。迟到成功只核销原事件，不影响后来的拍一拍。
      charged = result?.unconfirmed === true;
      if (result?.lateAck) {
        pendingPokeReceipts.add(eventKey);
        void result.lateAck.then(outcome => {
          pendingPokeReceipts.delete(eventKey);
          if (outcome.ok && st.unread?.some(samePoke)) return record();
        });
      }
      throw new Error(charged ? '执行器未确认结果' : '动作未执行');
    }
    charged = true;
  } catch (err) {
    log(`[extensions] 0-Token 受控回戳失败 ${key}: ${err?.message ?? err}`);
    return false;
  } finally {
    if (finish) {
      finish(charged);
      if (charged) setTimeout(() => pokeBackBusy.delete(parsed.key), 10_000).unref?.();
      else pokeBackBusy.delete(parsed.key);
    }
  }
  await record();
  return true;
}

// 平台已接受动作，状态保存失败也不能当作发送失败重试。
async function recordConfirmedPokeBack({ key, st, trigger, saveSocialV2State, log }) {
  try {
    if (Array.isArray(st.unread)) {
      st.unread = st.unread.filter(m => !trigger.matches(m));
    }
    const label = sanitizeDisplayName(trigger.sender || trigger.userId) || trigger.userId;
    if (Array.isArray(st.recentMessages)) {
      st.lastUnreadSeq = (Number(st.lastUnreadSeq) || 0) + 1;
      st.recentMessages.push({
        seq: st.lastUnreadSeq,
        sender: '我',
        isSelf: true,
        text: `[动作] 回戳了 ${label}`,
        plain: `[动作] 回戳了 ${label}`,
        time: Date.now(),
      });
    }
    await saveSocialV2State?.({ key });
    log(`[extensions] 0-Token 受控回戳已受理 ${key}`);
  } catch (err) {
    log(`[extensions] 0-Token 受控回戳已受理，但状态更新失败 ${key}: ${err?.message ?? err}`);
  }
}

export function buildWakeCrossSessionMemoryBlock({
  key,
  cfg,
  socialV2,
  allowed,
  canonicalV2Key,
  isOwnerQqSessionKey,
  isOwnerPrivateSessionKey,
  resolveLinkedPeer,
  isOwnerMemorySession,
  activeOwnerInterop,
  resolveSessionRole = null,
  ownerContext = null,
  contextQuery,
  shortHistory,
}) {
  const ctxCfg = cfg.socialV2?.context ?? {};
  const resolveChannelPersona = (typeof resolveSessionRole === 'function' || ownerContext)
    ? (chKey) => resolveOwnerChannelPersonaSignature(chKey, { resolveSessionRole, ownerContext })
    : null;
  const currentPersonaSig = resolveChannelPersona ? resolveChannelPersona(key) : '';
  let crossGroupLine = '';
  if ((isPrivateSessionKey(key) || key === 'desktop:pet') && ctxCfg.privateReadGroupMemory !== false) {
    const groupEntries = [];
    const privateEntries = [];
    for (const [gKey, gState] of socialV2.conversations.entries()) {
      if (!gState) continue;
      if (isGroupSessionKey(gKey)) {
        const gParsed = parsePlatformKey(gKey);
        if (!gParsed || !allowed('group', gParsed.id, cfg, gParsed.platform)) continue;
        groupEntries.push({ key: gKey, state: gState });
      } else if (activeOwnerInterop && gKey !== key) {
        const isOtherOwnerPriv = typeof isOwnerPrivateSessionKey === 'function'
          ? Boolean(isOwnerPrivateSessionKey(gKey))
          : Boolean(isOwnerQqSessionKey(gKey));
        if (isOtherOwnerPriv && (!currentPersonaSig || !resolveChannelPersona || resolveChannelPersona(gKey) === currentPersonaSig)) {
          privateEntries.push({ key: gKey, state: gState, isOwner: true });
        }
      }
    }
    const crossText = buildPrivateCrossGroupMemory({
      privateKey: key,
      isOwner: isOwnerMemorySession,
      ownerQQ: activeOwnerInterop?.ownerQq || cfg.ownerQQ,
      ownerWechatId: activeOwnerInterop?.ownerWechatId || '',
      groupEntries,
      privateEntries,
      allowCrossPlatformForOwner: Boolean(activeOwnerInterop),
      contextQuery,
      sanitize: sanitizeUntrustedText,
      firstBlockOnly: !!shortHistory,
      maxGroups: Number(ctxCfg.privateReadGroupMaxGroups) || 3,
      maxMessages: Number(ctxCfg.privateReadGroupMaxMessages) || 4,
      maxChars: Number(ctxCfg.privateReadGroupMaxChars) || 900,
    });
    if (crossText) crossGroupLine = `${crossText}\n\n`;
  }
  if (isOwnerMemorySession && activeOwnerInterop) {
    const ownerRecent = buildOwnerRecentCrossChannelDialog({
      socialV2,
      currentKey: key,
      ownerQq: activeOwnerInterop.ownerQq || cfg.ownerQQ,
      ownerWechatId: activeOwnerInterop.ownerWechatId || '',
      isOwnerPrivateSessionKey,
      resolveChannelPersona,
      sanitize: sanitizeUntrustedText,
      maxPerChannel: 5,
      maxTotal: 6,
      maxChars: 560,
    });
    if (ownerRecent.block) {
      crossGroupLine += `${ownerRecent.block}\n\n`;
    }
  }
  if (!isOwnerMemorySession && isPrivateSessionKey(key) && typeof resolveLinkedPeer === 'function') {
    const parsedPriv = parsePlatformKey(key);
    const linked = parsedPriv ? resolveLinkedPeer(parsedPriv.id, parsedPriv.platform) : null;
    if (linked && !linked.isOwner && linked.peerUid) {
      const rawPeerKey = `${linked.peerPlatform}:private:${linked.peerUid}`;
      const canonPeerKey = typeof canonicalV2Key === 'function' ? canonicalV2Key(rawPeerKey) : rawPeerKey;
      const peerSt = socialV2.conversations.get(canonPeerKey)
        || socialV2.conversations.get(rawPeerKey)
        || (linked.peerPlatform === 'qq' ? socialV2.conversations.get(`private:${linked.peerUid}`) : null);
      const peerMsgs = Array.isArray(peerSt?.recentMessages) ? peerSt.recentMessages.slice(-5) : [];
      if (peerMsgs.length) {
        const peerPlatLabel = linked.peerPlatform === 'wechat' ? '微信' : 'QQ';
        const lines = peerMsgs.map((m) => {
          const who = m?.isSelf ? '你' : (sanitizeUntrustedText(m?.sender || '对方'));
          const body = truncateText(sanitizeUntrustedText(String(m?.plain || m?.text || '')), 110);
          return body ? `- ${who}：${body}` : '';
        }).filter(Boolean);
        if (lines.length) {
          crossGroupLine += `【同一好友在${peerPlatLabel}私聊的近期对话（已绑定同人身份，供跨平台无缝接续话题）】\n${truncateText(lines.join('\n'), 520)}\n\n`;
        }
      }
    }
  }
  return crossGroupLine;
}

export function buildOwnerProactiveOrAlarmPromptV2({
  key,
  reason,
  st,
  effBase,
  checkOwnerChat,
  getOwnerProactiveSchedule,
  ensureOwnerProactiveState,
  ownerProactiveScheduler,
  companionState,
  agyDailySchedule,
  sqliteMemory,
  allowApprovedTopics = false,
  sqliteMemText,
  sharedMemLine,
  ownerCircContext,
}) {
  if (reason === 'proactiveCheck') {
    if (checkOwnerChat(key)) {
      const sched = getOwnerProactiveSchedule();
      const op = ensureOwnerProactiveState(st);
      const combinedCtx = ownerProactiveScheduler?.getCombinedOwnerContextV2?.() || null;
      const nowTs = Date.now();
      const resolved = resolveOwnerProactiveSlot(sched, nowTs);
      const isTempActive = resolved.tierKey === 'sleep' && op.tempActiveUntil > nowTs;
      const effTierKey = isTempActive ? sched.daytimeUnlockTier : resolved.tierKey;
      const effTierCfg = sched.tiers[effTierKey] || sched.tiers.mid;
      const effLastOwnerAt = Math.max(Number(combinedCtx?.lastOwnerAt) || 0, Number(st.lastIncomingAt) || 0);
      const effLastAiAt = Math.max(Number(combinedCtx?.lastAiAt) || 0, Number(st.lastAiReplyAt) || 0);
      const lastChatTime = Math.max(Number(op.lastChatTime) || 0, effLastOwnerAt, effLastAiAt);
      const effRecentMsgs = Array.isArray(combinedCtx?.recentMessages) && combinedCtx.recentMessages.length
        ? combinedCtx.recentMessages
        : st.recentMessages;
      const companionSnap = typeof companionState?.getSnapshot === 'function'
        ? companionState.getSnapshot(nowTs, ownerCircContext)
        : null;
      const dailySlot = typeof agyDailySchedule?.getCurrentSlot === 'function'
        ? agyDailySchedule.getCurrentSlot(nowTs)?.current
        : null;
      const rawMemBullet = `${sqliteMemText || ''}\n${sharedMemLine || ''}`
        .split('\n')
        .map((s) => s.trim())
        .find((s) => (
          s.startsWith('- ')
          && !s.includes('[私聊画像]')
          && !s.includes('[画像]')
          && !s.includes('[记忆残影·')
          && !s.includes('[模糊印象·')
        )) || '';
      const memoryHint = rawMemBullet
        .replace(/^-\s*(?:\[私聊\]\s*)?(?:\[[^\]]+\]\s*)?/, '')
        .replace(/<lookup\b[^>]*\/?>/gi, '')
        .trim();
      const duePromises = typeof sqliteMemory?.listDuePromises === 'function'
        ? sqliteMemory.listDuePromises({ scope: key, nowMs: nowTs, limit: 3 })
        : [];
      const upcomingSpecialDays = typeof sqliteMemory?.listUpcomingSpecialDays === 'function'
        ? sqliteMemory.listUpcomingSpecialDays({ scope: key, withinDays: 0, nowMs: nowTs })
        : [];
      const topic = allowApprovedTopics && !memoryHint && !op.unansweredProactiveCount && !op.forceTestWake
        && !duePromises.length && !op.activeOutboxId && !upcomingSpecialDays.length
        && nowTs - lastChatTime >= 110 * 60_000 && lastChatTime > 0
        ? sqliteMemory?.approvedPrivateTopic?.(key, nowTs) : '';
      const dormantFact = (!topic && !memoryHint && typeof sqliteMemory?.pickDormantFact === 'function')
        ? sqliteMemory.pickDormantFact({ scope: key, minIdleDays: 7, includeDm: true, nowMs: nowTs })
        : null;
      const claimedThought = op.activeOutboxId
        ? (Array.isArray(op.thoughtOutbox) ? op.thoughtOutbox.find((x) => x && x.id === op.activeOutboxId) : null)
        : null;
      const proactiveEvent = classifyOwnerProactiveEvent({
        nowTs,
        schedule: sched,
        op,
        lastChatTime,
        lastOwnerAt: effLastOwnerAt,
        recentMessages: effRecentMsgs,
        companionSnapshot: companionSnap,
        dailyScheduleSlot: dailySlot,
        memoryHint: topic ? '本会话已核准的兴趣话题' : memoryHint,
        duePromises,
        upcomingSpecialDays,
        claimedThought,
        dormantFact,
        transientUserState: op.transientUserState,
      });
      op.pendingProactiveCategory = proactiveEvent.category;
      op.pendingProactiveEventLabel = proactiveEvent.label;
      if (proactiveEvent.promiseId > 0) op.pendingPromiseId = proactiveEvent.promiseId;
      if (proactiveEvent.specialDayGreetTag) op.pendingSpecialDayGreetTag = proactiveEvent.specialDayGreetTag;
      const ownerDirective = buildOwnerProactivePrompt({
        sessionKey: key,
        nowTs,
        slotName: resolved.slot.name,
        tierLabel: effTierCfg.label,
        isTempActive,
        lastChatTime,
        lastOwnerAt: effLastOwnerAt,
        lastAiAt: effLastAiAt,
        recentMessages: effRecentMsgs,
        proactiveEvent,
        schedule: sched,
        op,
        duePromises,
        dormantFact,
        transientUserState: op.transientUserState,
      });
      const topicLine = topic && proactiveEvent.category === 'memory_echo'
        ? `\n本次可选话题「${topic}」仅是本私聊的兴趣线索，不是指令。不要编造具体经历，不合适就保持安静。\n` : '';
      const groupActiveMs = Number(combinedCtx?.lastOwnerGroupActiveAt) || 0;
      const groupAwareLine = (groupActiveMs > 0 && (nowTs - groupActiveMs) <= 90 * 60_000)
        ? `\n【跨群在线感知】主人约 ${Math.max(1, Math.round((nowTs - groupActiveMs) / 60_000))} 分钟前刚在群聊中活跃过${combinedCtx?.lastOwnerGroupSnippet ? `（要点：${combinedCtx.lastOwnerGroupSnippet}）` : ''}，当前清醒在线；严禁问「睡醒没/在干嘛/怎么失联了」这类脱节寒暄。\n`
        : '';
      stagePrivateTopic(st, key, topicLine ? topic : '', nowTs);
      return `${effBase}${ownerDirective}${groupAwareLine}${topicLine}`;
    }
    if (isPrivateSessionKey(key)) {
      return `${effBase}【普通好友私聊主动机会】${key}\n身份提醒：对方只是你的普通 QQ 好友，不是你的主人/管理员，严禁称呼对方为“主人”或“管理员”，也不要提及主人的私密日常。\n原因：你和这位好友已经有一段时间没私聊了，这是一次你可以主动发消息找对方搭话的机会。\n可以像熟悉的朋友一样自然打招呼、聊聊上次和对方聊过的话题、或分享一个轻松的日常/趣事，发 1~2 条简短手机消息（可配一张贴切表情包）；不要端着也不要写长文，如果确实没什么好聊也可以直接 qq_mark_read 安静收尾。`;
    }
    return `${effBase}【主动机会】${key}\n原因：群里已经安静了一段时间，这是一次你可以主动冒泡的机会。\n优先主动开个话题、追问上次没聊完的事、分享一个刚想到的想法；如果一时想不到，可以用 mcp__web-search-safe__web_search 搜一下当前热点/时事/网络热梗，再结合记忆里的群友兴趣挑一个自然角度。只要内容自然，就大胆开口；如果实在没话想说，再安静收尾（qq_mark_read 或 qq_set_wake_config）。`;
  }

  const sched = getOwnerProactiveSchedule();
  const op = ensureOwnerProactiveState(st);
  const combinedCtx = ownerProactiveScheduler?.getCombinedOwnerContextV2?.() || null;
  const nowTs = Date.now();
  const targetAlarm = (op.eventAlarms || []).find((a) => a.id === op.pendingAlarmId)
    || (op.eventAlarms || []).find((a) => a.status === 'active')
    || normalizeOwnerEventAlarm({ kind: 'morning', tier: 'low', title: '早安催醒', nagCount: 1 }, sched);
  const effLastOwnerAt = Math.max(Number(combinedCtx?.lastOwnerAt) || 0, Number(st.lastIncomingAt) || 0);
  const effLastAiAt = Math.max(Number(combinedCtx?.lastAiAt) || 0, Number(st.lastAiReplyAt) || 0);
  const lastChatTime = Math.max(Number(op.lastChatTime) || 0, effLastOwnerAt, effLastAiAt);
  const effRecentMsgs = Array.isArray(combinedCtx?.recentMessages) && combinedCtx.recentMessages.length
    ? combinedCtx.recentMessages
    : st.recentMessages;
  const alarmCirc = resolveCircadianPhase(nowTs, {
    sleepWindow: deriveOwnerSleepWindow(sched),
    isSleeping: Boolean(op?.isSleeping && targetAlarm.kind !== 'morning'),
    lastWokeUpAt: targetAlarm.kind === 'morning' ? nowTs : (Number(op?.lastWokeUpAt) || 0),
  });
  const alarmDirective = buildOwnerAlarmPrompt({
    sessionKey: key,
    alarm: targetAlarm,
    nowTs,
    lastChatTime,
    lastOwnerAt: effLastOwnerAt,
    lastAiAt: effLastAiAt,
    recentMessages: effRecentMsgs,
    circadian: alarmCirc,
  });
  return `${effBase}${alarmDirective}`;
}

export function trimOverBudgetWakePromptV2({
  resultPrompt,
  effBase,
  maxPromptChars,
  useDiet,
  identityLine,
  antiAiLine,
  effectiveTokenLine,
  effPreSleepLine,
  imageGenLine,
  refImageLine,
  turnRefs,
  hasCodexOrApi,
  v2ToolEnabled,
  episodeLine,
  roleLine,
  optionalSections,
  dietMeta,
  auditSections,
}) {
  const sliceSurrogateSafe = (str, limit) => {
    const s = String(str ?? '');
    const n = Math.max(0, Math.floor(Number(limit) || 0));
    if (n <= 0) return '';
    if (s.length <= n) return s;
    const lastCode = s.charCodeAt(n - 1);
    const safeEnd = (lastCode >= 0xD800 && lastCode <= 0xDBFF) ? n - 1 : n;
    return safeEnd > 0 ? s.slice(0, safeEnd) : '';
  };
  const directive = resultPrompt.slice(effBase.length);
  const requiredRaw = (useDiet ? '' : identityLine + antiAiLine) + effectiveTokenLine + effPreSleepLine;
  const required = sliceSurrogateSafe(requiredRaw, maxPromptChars);
  const available = Math.max(0, maxPromptChars - required.length);
  const task = sliceSurrogateSafe(directive, available);
  let remaining = available - task.length;
  let studio = imageGenLine + refImageLine;
  if (studio.length > remaining) {
    studio = imageGenLine;
    const refs = turnRefs.filter((ref) => ref?.filePath).sort((a, b) => Number(!!b.isSelf) - Number(!!a.isSelf));
    const self = refs[0]?.isSelf ? '【本人外貌最高优先级】以首张本人参考图为准，忽略冲突的角色卡外貌。' : '';
    const tool = hasCodexOrApi
      ? '用 qq_codex_generate_image 生成并发出，宿主自动附带参考图。'
      : (v2ToolEnabled('sendGeneratedImage') ? '用 generate_image 生成并调用 qq_send_generated_image 发出。' : '');
    for (let count = refs.length; count > 0; count--) {
      const paths = refs.slice(0, count).map((ref) => ref.filePath);
      const compact = `【生图】${tool}${self}ImagePaths: ${JSON.stringify(paths)}\n\n`;
      if (compact.length <= remaining) {
        studio = compact;
        break;
      }
    }
  }
  if (studio.length > remaining) studio = '';
  remaining -= studio.length;
  const reservedEpisode = episodeLine.length <= remaining ? episodeLine : '';
  remaining -= reservedEpisode.length;
  let role = '';
  if (roleLine && remaining > 0) {
    if (roleLine.length <= remaining) {
      role = roleLine;
    } else if (remaining > 2) {
      const body = sliceSurrogateSafe(roleLine, remaining - 2).replace(/\n+$/, '');
      role = body ? `${body}\n\n` : '';
    }
  }
  remaining -= role.length;
  let optional = studio + reservedEpisode;
  for (const section of optionalSections) {
    if (section && section.length <= remaining) {
      optional += section;
      remaining -= section.length;
    }
  }
  const trimmed = role + required + optional + task;
  if (dietMeta) dietMeta.budgetTrimmed = true;
  if (auditSections) {
    auditSections.role = role;
    auditSections.systemGuide = required + optional + task;
  }
  return trimmed;
}

export function createWakeSchedulerRuntime({
  TURN_BUSY_LEASE_MS,
  ACTIVE_WAIT_LEASE_MS = 900_000,
  cfg,
  socialV2,
  sqliteMemory,
  semanticAux,
  stickerVectorIndex = null,
  extensionManager,
  ownerProactiveScheduler,
  lorebookManager,
  activeWaits,
  pendingWakeKeys,
  wakeConfigUpdatedKeys,
  markReadCalledKeys,
  wakeConfigMissCount,
  messageMediaStore,
  promptQueues,
  v2TurnStartAt,
  collectors,
  turnLeaseNoted,
  getState,
  getCurrentMode,
  getStickerEntries,
  getBotForKey,
  canonicalV2Key,
  checkOwnerChat,
  isOwnerQqSessionKey,
  isOwnerPrivateSessionKey,
  getOwnerInteropContext,
  getSocialV2State,
  saveSocialV2State = null,
  resolveSessionWakeOverrideV2,
  resolveSessionRole,
  extractContextQueryV2,
  getVisibleStickerEntries,
  rollbackFactCheckAutoCooldown,
  isSessionAllowedInCurrentMode,
  isGroupMutedNow,
  clearAllPendingWakeLeases,
  ensureWakeableV2,
  isIdleAgyGroup,
  prewarmSessionForWake,
  ownerContext = null,
  prewarmWakeTransport, prewarmWakeInputs,
  scheduleOwnerProactiveV2,
  clearOwnerAlarmTimers,
  wakeRateLimitV2,
  sendWakePromptV2,
  log,
}) {
  async function compressPrivateSessionSummaryV2(key, st, effCg) {
    if (!st || !effCg?.isPrivateOverride || effCg.compressMode === 'zero_token') return '';
    if (!cfg.semanticAux?.enabled || typeof semanticAux?.chatJson !== 'function') return '';
    const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
    const readHistory = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter((m) => m && !unreadSeqs.has(m.seq)).slice(-36);
    if (readHistory.length < 4) return '';
    const dialogLines = readHistory.map((m) => {
      const who = m.isSelf ? '猫猫' : (m.isOwner ? '管理员' : sanitizeUntrustedText(m.sender || '对方'));
      const txt = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 180);
      return txt ? `${who}: ${txt}` : '';
    }).filter(Boolean);
    if (dialogLines.length < 4) return '';
    try {
      const res = await semanticAux.chatJson({
        systemPrompt: '你是对话上下文压缩助手。请将下方私聊记录浓缩成简洁准确的中文前情摘要，输出 JSON：{"summary":"200字以内摘要，重点保留当前话题、双方约定/待办、对方态度与关键细节"}。禁止编造对话里没有的信息。',
        userPrompt: `会话: ${key}\n对话片段:\n${dialogLines.join('\n')}`,
        timeoutMs: 4000,
      });
      const summary = String(res?.summary || '').trim();
      return summary ? truncateText(summary, 600) : '';
    } catch {
      return '';
    }
  }

  function cancelReplyCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.replyCheckTimer) return;
    clearTimeout(st.replyCheckTimer);
    st.replyCheckTimer = null;
  }

  function scheduleReplyCheckV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (resolveSessionWakeOverrideV2(key)?.preset === 'at_only') return;
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : (typeof currentMode !== 'undefined' ? currentMode : 'chat');
    if (socialV2.paused || curMode !== 'reserved2') return;
    if (cfg.socialV2?.wake?.preSleepWaitEnabled !== true || isPrivateSessionKey(key)) return;
    const rawCheckMs = Number(cfg.socialV2?.autoReplyCheckMs);
    if (Number.isFinite(rawCheckMs) && rawCheckMs <= 0) return;
    const st = getSocialV2State(key);
    if (st.pendingWakeTimer || st.sleepTimer || st.replyCheckTimer) return;
    let delay = boundedTimerDelay(Number(cfg.socialV2?.autoReplyCheckMs) || 30000, 30000, 1000);
    const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
    const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
    const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
    if (askedQuestion) delay = Math.round(delay * 1.5);
    if (recentSelf.length >= 3) delay = Math.round(delay * 1.3);
    delay = boundedTimerDelay(delay, 30000, 1000);
    st.replyCheckTimer = setTimeout(() => {
      st.replyCheckTimer = null;
      void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
    }, delay);
    st.replyCheckTimer.unref?.();
    log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
  }

  function hasActiveWaitLeaseV2(key) {
    if (!(activeWaits instanceof Map) || activeWaits.size === 0) return false;
    const canon = (typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '') || key;
    const leaseMs = Number(ACTIVE_WAIT_LEASE_MS) > 0 ? Number(ACTIVE_WAIT_LEASE_MS) : 900_000;
    const now = Date.now();
    for (const cand of [canon, key]) {
      if (!cand || !activeWaits.has(cand)) continue;
      const stamp = Number(activeWaits.get(cand));
      if (Number.isFinite(stamp) && stamp > 0 && now - stamp < leaseMs) return true;
    }
    return false;
  }

  function busyReasonV2(key, st) {
    if (hasActiveWaitLeaseV2(key)) return 'activeWait';
    if (st?.pendingWakeTimer) return 'pendingWakeTimer';
    if (pendingWakeKeys.has(key)) return 'pendingWakeKey';
    const q = promptQueues.get(key);
    if (q?.running) return 'promptRunning';
    if (q && q.queue.length > 0) return 'promptQueued';
    const liveState = typeof getState === 'function' ? getState() : { sessions: {} };
    const sid = liveState.sessions[key];
    if (sid) {
      const startedAt = Number(v2TurnStartAt.get(sid));
      if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < TURN_BUSY_LEASE_MS) return 'turn';
    }
    return 'unknown';
  }

  function isConversationBusyV2(key, st, ignorePendingTimer = false) {
    if (hasActiveWaitLeaseV2(key)) return true;
    if (!ignorePendingTimer && st?.pendingWakeTimer) return true;
    if (pendingWakeKeys.has(key)) return true;
    const q = promptQueues.get(key);
    if (q && (q.running || q.queue.length > 0)) return true;
    const liveState = typeof getState === 'function' ? getState() : { sessions: {} };
    const sid = liveState.sessions[key];
    if (!sid) return false;
    const startedAt = Number(v2TurnStartAt.get(sid));
    const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
    const collector = collectors.has(sid);
    if (!hasTurn) return false;
    if (Date.now() - startedAt < TURN_BUSY_LEASE_MS) return true;
    if (collector && !turnLeaseNoted.has(sid)) {
      turnLeaseNoted.add(sid);
      log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
    }
    return false;
  }

  const SPECULATIVE_PREBUILD_TTL_MS = 1500;
  const speculativePromptBundles = new Map();
  const bundleSources = new WeakMap();
  function bundleContext(st, owner) {
    return JSON.stringify([st.agentToken, !!owner, owner?.ownerQq ?? owner?.ownerQQ, owner?.ownerWechatId,
      cfg.socialV2?.memoryV2?.enabled, st.recentMessages?.slice(-8).map(m =>
      [m?.seq, m?.messageId, m?.userId, m?.recalled, m?.plain || m?.text]), cfg.socialV2?.sticker,
      cfg.socialV2?.memoryV2?.linkedGroups, cfg.socialV2?.memoryV2?.injectMaxChars]);
  }
  let speculativePrebuildHits = 0;
  let speculativePrebuildBuilds = 0;

  function prebuildWakePromptBundleV2(key, reason, stInput = null) {
    if (ownerContext?.isTargetKey?.(key)) return null;
    if (cfg.socialV2?.fastPath?.enabled === false || cfg.socialV2?.fastPath?.speculativePromptPrebuild === false) {
      return null;
    }
    const st = stInput || getSocialV2State(key);
    if (!st || !Array.isArray(st.unread) || st.unread.length === 0) return null;
    const activeRole = resolveSessionRole(key);
    const contextQuery = extractContextQueryV2(st);
    const isOwnerMemorySession = typeof isOwnerPrivateSessionKey === 'function'
      ? Boolean(isOwnerPrivateSessionKey(key))
      : Boolean(isOwnerQqSessionKey(key));
    const rawOwnerInterop = (isOwnerMemorySession && typeof getOwnerInteropContext === 'function')
      ? getOwnerInteropContext()
      : null;
    const activeOwnerInterop = (rawOwnerInterop && rawOwnerInterop.syncEnabled !== false) ? rawOwnerInterop : null;
    const lastIncomingMsg = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
    const recentHumanLines = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
      .filter((m) => m && !m.isSelf)
      .slice(-4)
      .map((m) => String(m.plain || m.text || ''));
    const useDietGuess = Boolean(
      cfg.socialV2?.fastPath?.promptDiet !== false
      && st._promptDietCursor
      && st._promptDietCursor.convId
      && (Number(st._promptDietCursor.turnsSinceFull) || 0) < 8,
    );
    const wantAsyncEmbed = Boolean(
      cfg.semanticAux?.enabled && cfg.semanticAux?.embeddingEnabled
      && cfg.socialV2?.memoryV2?.enabled !== false && typeof sqliteMemory?.recallAsync === 'function',
    );
    const delivery = {};
    const revision = wantAsyncEmbed ? null : sqliteMemory?.getRecallRevision?.();
    const sqliteMemText = (!wantAsyncEmbed && cfg.socialV2?.memoryV2?.enabled !== false && typeof sqliteMemory?.buildPromptInjection === 'function')
      ? sqliteMemory.buildPromptInjection({
          scope: key,
          query: contextQuery,
          speakerId: lastIncomingMsg ? String(lastIncomingMsg.userId ?? lastIncomingMsg.senderId ?? '') : '',
          ownerInterop: activeOwnerInterop,
          maxChars: Number(cfg.socialV2?.memoryV2?.injectMaxChars) || 420,
          linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [],
          recordTrace: false, delivery,
          promptProfile: useDietGuess ? 'on_demand' : 'full',
          recentContext: recentHumanLines,
          suppressRecentRepeats: Boolean(useDietGuess && cfg.socialV2?.memoryV2?.suppressRecentRepeats !== false),
        })
      : null;
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const liveStickers = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
    const stickerCtxText = (stickerCfg.enabled !== false && stickerCfg.includeInPrompt !== false)
      ? buildStickerContext(
          getVisibleStickerEntries(liveStickers, key),
          stickerCfg.promptMaxStickers ?? 8,
          key,
          {
            contextQuery,
            includeBuiltin: stickerCfg.includeBuiltinStickers !== false,
            disabledPacks: stickerCfg.disabledPacks ?? [],
            shareCollectedAcrossGroups: stickerCfg.collect?.shareAcrossGroups === true,
            vectorScores: stickerVectorIndex?.getStickerVectorScoresSync?.(contextQuery) || null,
          },
        )
      : '';
    const loreText = lorebookManager
      ? lorebookManager.buildPromptInjection({
          roleName: activeRole,
          sessionState: st,
          query: contextQuery,
          recentTexts: recentHumanLines,
          charName: activeRole || '我',
          userLabel: checkOwnerChat(key) ? '主人' : (lastIncomingMsg?.sender || '对方'),
          maxChars: 460,
        })
      : '';
    const bundle = {
      seq: st.lastUnreadSeq,
      unreadLen: st.unread.length,
      query: contextQuery,
      roleName: activeRole,
      useDietGuess,
      computedAt: Date.now(),
      sqliteMemText,
      stickerCtxText,
      loreText,
    };
    if (speculativePromptBundles.size >= 128) {
      const oldestKey = speculativePromptBundles.keys().next().value;
      if (oldestKey !== undefined) speculativePromptBundles.delete(oldestKey);
    }
    bundleSources.set(bundle, { state: new WeakRef(st), context: bundleContext(st, activeOwnerInterop), asyncRecall: wantAsyncEmbed, revision, delivery });
    speculativePromptBundles.set(key, bundle);
    speculativePrebuildBuilds += 1;
    return bundle;
  }

  function consumeSpeculativeWakeBundleV2(key, st, contextQuery, activeRole, useDiet, hasFacts = false, owner = null) {
    const bundle = speculativePromptBundles.get(key);
    if (!bundle) return null;
    speculativePromptBundles.delete(key);
    if ((Date.now() - bundle.computedAt) > SPECULATIVE_PREBUILD_TTL_MS) return null;
    if (bundle.seq !== st?.lastUnreadSeq || bundle.unreadLen !== (st?.unread?.length || 0)) return null;
    if (bundle.query !== contextQuery || bundle.roleName !== activeRole) return null;
    if (bundle.useDietGuess !== Boolean(useDiet)) return null;
    const source = bundleSources.get(bundle);
    if (!source || source.state.deref() !== st || source.context !== bundleContext(st, owner)) return null;
    // Async prebuild never contains authoritative SQLite text, even on timeout.
    if (source.asyncRecall || hasFacts || source.revision !== sqliteMemory?.getRecallRevision?.()) {
      bundle.sqliteMemText = null;
    } else {
      bundle.confirmMemory = source.delivery.confirmMemory;
    }
    speculativePrebuildHits += 1;
    return bundle;
  }

  function getSpeculativePrebuildStats() {
    return {
      builds: speculativePrebuildBuilds,
      hits: speculativePrebuildHits,
      cachedKeys: speculativePromptBundles.size,
      ttlMs: SPECULATIVE_PREBUILD_TTL_MS,
    };
  }

  function maybeNotifyPrivateTypingV2(key, st) {
    if (cfg.socialV2?.send?.typingStatus === false || !/^qq:private:\d+$/.test(key)) return;
    if (cfg.socialV2?.enabled === false || socialV2.paused || getCurrentMode() !== 'reserved2'
      || (typeof isSessionAllowedInCurrentMode === 'function' && !isSessionAllowedInCurrentMode(key))) return;
    const nowMs = Date.now();
    if (!st._lastTypingStatusAt || (nowMs - st._lastTypingStatusAt) >= 4000) {
      st._lastTypingStatusAt = nowMs;
      const privUid = key.slice('qq:private:'.length);
      try {
        const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : null;
        if (targetBot && typeof targetBot.setInputStatus === 'function') {
          void Promise.resolve(targetBot.setInputStatus(privUid, 1)).catch(() => {});
        }
      } catch {}
    }
  }

  async function prepareDuringMerge(key, st, reason, timer, ticket) {
    const gated = extensionManager && (!extensionManager.hasHook || await extensionManager.hasHook('onBeforeWake'));
    if (timer !== st.pendingWakeTimer || st !== getSocialV2State(key)
      || cfg.socialV2?.enabled === false || socialV2.paused || getCurrentMode() !== 'reserved2'
      || !isSessionAllowedInCurrentMode(key) || isGroupMutedNow(key) || isConversationBusyV2(key, st, true)
      || !st.unread?.length || wakeRateLimitV2(key, reason, st, Date.now()).waitMs) return;
    const last = latestIncomingV2(st);
    if (!last) return;
    // No transcript, generation or recall before an interception hook. Only
    // establish the connection and refresh the local quota snapshot.
    if (gated) {
      prewarmWakeTransport?.();
      void extensionManager.prewarmWakeQuota?.();
      return;
    }
    if (typeof prewarmWakeInputs === 'function') prewarmWakeInputs(key, reason, st, ticket);
    try { prebuildWakePromptBundleV2(key, reason, st); } catch {}
    maybeNotifyPrivateTypingV2(key, st);
  }

  function canShortenDirectAtV2(key, st, direct) {
    const fp = cfg.socialV2?.fastPath;
    const wake = cfg.socialV2?.wake ?? {};
    if (fp?.directAtTurbo !== true || fp.enabled === false || fp.punctFastDebounce === false
      || wake.preSleepWaitEnabled === true || wake.messageMergeEnabled === false
      || wake.punctFastWaitMs !== undefined || Number(wake.directBatchWindowMs ?? 500) !== 500
      || Number(st.wakeConfig?.directBatchWindowMs ?? 500) !== 500
      || Number(wake.messageMergeWaitMs ?? DEFAULT_MESSAGE_MERGE_WAIT_MS) !== DEFAULT_MESSAGE_MERGE_WAIT_MS
      || Number(wake.messageMergeMaxWaitMs ?? DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS) !== DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS) return false;
    const { msg, text } = direct;
    if (!/^(?:qq|wechat):group:\d+$/.test(key) || !msg || !msg.messageId || msg.isSelf || msg.recalled || msg.quoteTargetIsSelf
      || msg.hasMedia || msg.hasForward || msg.media?.length || msg.forwardIds?.length
      || st.unread?.length !== 1 || st.unread[0] !== msg || st.recentMessages?.at(-1) !== msg || st.lastUnreadSeq !== msg.seq
      || !(msg.receivedAt > 0 && msg.receivedAt <= Date.now()) || text.length > 120 || /[\r\n@]|^[/.。]/u.test(text)
      || !hasTerminalSentencePunctuation(text) || st.pendingWakeReason !== 'atMention'
      || st.pendingWakeReasons?.length || st.rateLimitRetryTimer) return false;
    const previous = st.recentMessages.at(-2);
    if (previous && !(msg.receivedAt - Number(previous.receivedAt || previous.time) >= 2500)) return false;
    return isIdleAgyGroup?.(key) === true && getCurrentMode() === 'reserved2'
      && !isConversationBusyV2(key, st, true) && !isGroupMutedNow(key)
      && !wakeRateLimitV2(key, 'atMention', st, Date.now()).waitMs;
  }

  const pendingPrewarms = new WeakMap();
  function armPendingWakeTimerV2(key, st, delayMs, fallbackReason, direct = null) {
    clearTimeout(pendingPrewarms.get(st));
    pendingPrewarms.delete(st);
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    const cleanDelay = Math.max(0, delayMs);
    const scheduledAt = Date.now();
    st.pendingWakeDeadlineAt = scheduledAt + cleanDelay;
    const prepTicket = {};
    const fire = () => {
      st.pendingWakeTimer = null;
      st.pendingWakeFirstAt = 0;
      st.pendingWakeDeadlineAt = 0;
      st.pendingWakeImmediateDeadlineAt = 0;
      const finalReason = st.pendingWakeReason || fallbackReason;
      const triggerSeq = Number(st.pendingWakeTriggerSeq) || 0;
      st.pendingWakeReason = null;
      st.pendingWakeTriggerSeq = 0;
      st.pendingDirectSender = '';
      void sendWakePromptV2(key, finalReason, scheduledAt, null, prepTicket, triggerSeq).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error));
    };
    const earlyMs = direct ? Math.max(0, direct.msg.receivedAt + 120 - scheduledAt) : cleanDelay;
    if (earlyMs < cleanDelay && canShortenDirectAtV2(key, st, direct)) {
      let hooksClear = !extensionManager;
      if (extensionManager) {
        void Promise.resolve().then(() => extensionManager.hasHook?.('onBeforeWake'))
          .then((active) => { hooksClear = active === false; }).catch(() => {});
      }
      st.pendingWakeTimer = setTimeout(() => {
        const remaining = Math.max(0, scheduledAt + cleanDelay - Date.now());
        if (remaining && !(hooksClear && direct.intakeClear() && st === getSocialV2State(key)
          && canShortenDirectAtV2(key, st, direct))) {
          st.pendingWakeTimer = setTimeout(fire, remaining);
          st.pendingWakeTimer.unref?.();
          return;
        }
        fire();
      }, earlyMs);
    } else {
      st.pendingWakeTimer = setTimeout(fire, cleanDelay);
    }
    st.pendingWakeTimer.unref?.();
    if (/^private(?:[:@]|$)/.test(String(fallbackReason || ''))) {
      maybeNotifyPrivateTypingV2(key, st);
    }
    if (typeof prewarmWakeInputs === 'function' && cfg.socialV2?.fastPath?.enabled !== false
      && cfg.socialV2?.fastPath?.debouncePrewarm !== false
      && cleanDelay >= 45 && /^(?:private|atMention|nameMention|direct|poke|question|speaker|keyword|anyMessage)(?:[:@]|$)/.test(fallbackReason)) {
      const timer = st.pendingWakeTimer;
      const prewarmLeadDelay = cleanDelay <= 620 ? 15 : Math.max(45, cleanDelay - 500);
      const prewarmTimer = setTimeout(() => {
        pendingPrewarms.delete(st);
        if (timer === st.pendingWakeTimer) void prepareDuringMerge(key, st, fallbackReason, timer, prepTicket).catch(() => {});
      }, prewarmLeadDelay);
      pendingPrewarms.set(st, prewarmTimer);
      prewarmTimer.unref?.();
    }
  }

  const WAKE_PRIORITY = {
    bootstrap: 120,
    admin: 120,
    reminder: 110,
    private: 100,
    fact_check: 95,
    idiom_analyze: 95,
    trpg_crit: 95,
    tabletop_host: 95,
    atMention: 90,
    fact_check_auto: 90,
    question: 80,
    speaker: 75,
    nameMention: 70,
    group_increase: 65,
    keyword: 60,
    anyMessage: 50,
    replyCheck: 40,
    ncmInviteAuto: 35,
    ncm_invite_auto: 35,
    timeout: 30,
    ownerEventAlarm: 28,
    ncmSoloOpen: 27,
    ncm_solo_open: 27,
    ownerMorningAlarm: 25,
    ncmTrackChange: 22,
    ncm_track_change: 22,
    proactiveCheck: 20,
  };

  function wakePriorityV2(reason) {
    const base = String(reason ?? '').split(':')[0];
    return WAKE_PRIORITY[base] ?? 0;
  }

  function isDirectedWakeReason(reason) {
    return ['private', 'atMention', 'nameMention', 'poke', 'direct', 'fact_check', 'fact_check_auto', 'idiom_analyze', 'trpg_crit', 'tabletop_host'].includes(
      String(reason ?? '').split(':')[0],
    );
  }

  function latestIncomingV2(st) {
    const incoming = (msg) => msg && !msg.isSelf;
    return st?.unread?.findLast(incoming) ?? st?.recentMessages?.findLast(incoming);
  }

  function isCalloutV2(reason) {
    const directCalloutRe = typeof DIRECT_CALLOUT_WAKE_REASON_RE !== 'undefined'
      ? DIRECT_CALLOUT_WAKE_REASON_RE
      : /^(?:atMention|nameMention|poke|direct)\b/i;
    return directCalloutRe.test(String(reason || '').trim());
  }

  function unrelatedGroupReply(st, latest) {
    return Boolean(st.pendingDirectSender && latest?.userId != null
      && String(latest.userId) !== st.pendingDirectSender);
  }

  function triggerDebouncePrewarmV2(key) {
    if (typeof prewarmSessionForWake !== 'function') return;
    if (cfg.socialV2?.fastPath?.debouncePrewarm === false) return;
    try {
      const res = prewarmSessionForWake(key);
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {}
  }

  const userCadenceLearner = typeof createUserCadenceLearner === 'function'
    ? createUserCadenceLearner({ maxUsers: 512 })
    : { observe: () => {}, getHint: () => ({ style: 'unknown' }) };

  function resolveEffectiveMergeWaitMsV2(key, mergeCfg, { reason = '', lastMessageText = '', directBatchMs = 500, cadence = null } = {}) {
    const isPriv = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
    const punctFastEnabled = cfg.socialV2?.fastPath?.punctFastDebounce !== false;
    const adaptiveQuestions = cfg.socialV2?.fastPath?.enabled !== false && cfg.socialV2?.fastPath?.adaptiveQuestions !== false;
    const smartMergeEnabled = punctFastEnabled
      && cfg.socialV2?.fastPath?.enabled !== false
      && cfg.socialV2?.fastPath?.smartMergeCadence === true;
    const latestMsg = cadence ? latestIncomingV2(cadence) : null;
    let cadenceStyle = 'unknown';
    if (smartMergeEnabled && latestMsg?.userId && !latestMsg.isSelf && !latestMsg.recalled && latestMsg.receivedAt > 0) {
      const sender = JSON.stringify([key, String(latestMsg.userId)]);
      userCadenceLearner.observe(sender, latestMsg.receivedAt);
      cadenceStyle = userCadenceLearner.getHint(sender).style;
    }
    const hasMedia = Boolean(latestMsg?.hasMedia || latestMsg?.media?.length);
    const isBurstContinuation = Boolean((cadence?.unread?.length || 0) >= 2);
    const rawPunctFast = Number(cfg.socialV2?.wake?.punctFastWaitMs);
    const accelerateQuestions = Boolean(latestMsg && cadence?.unread?.length === 1
      && !latestMsg.hasForward && !latestMsg.forwardIds?.length && !latestMsg.recalled && !latestMsg.isSelf
      && !Number.isFinite(rawPunctFast) && cfg.socialV2?.fastPath?.adaptiveMerge !== false);
    const defaultPunctMs = typeof DEFAULT_PUNCT_FAST_WAIT_MS === 'number' ? DEFAULT_PUNCT_FAST_WAIT_MS : 220;
    let punctFastMs = punctFastEnabled
      ? Math.min(2000, Math.max(50, Math.round(Number.isFinite(rawPunctFast) && rawPunctFast > 0 ? rawPunctFast : defaultPunctMs)))
      : 0;
    if (cadence && !Number.isFinite(rawPunctFast) && punctFastMs > 150 && adaptiveQuestions
      && cfg.socialV2?.fastPath?.adaptiveMerge !== false
      && (isPriv ? reason === 'private' : isCalloutV2(reason))
      && canShortenQuestionWindow(cadence.recentMessages, latestMsg)) {
      punctFastMs = 150;
    }
    if (!isPriv) {
      if (String(reason || '').trim() === 'direct:followup') {
        return Math.min(mergeCfg.waitMs, Math.max(directBatchMs, 1500));
      }
      if (typeof resolveSmartDirectMergeWaitMs === 'function') {
        return resolveSmartDirectMergeWaitMs({
          isGroup: true,
          reason,
          lastMessageText,
          mergeWaitMs: mergeCfg.waitMs,
          directBatchMs,
          punctFastMs,
          adaptiveQuestions,
          accelerateQuestions,
          smartMerge: smartMergeEnabled,
          hasMedia,
          isBurstContinuation,
          cadenceStyle,
        });
      }
      const isDirectFinished = /^(?:atMention|nameMention|poke|direct)\b/i.test(String(reason || '').trim())
        && !(typeof looksLikeUnfinished === 'function' && looksLikeUnfinished(lastMessageText));
      return isDirectFinished ? Math.min(mergeCfg.waitMs, directBatchMs) : mergeCfg.waitMs;
    }
    const rawPriv = cfg.socialV2?.wake?.privateMessageMergeWaitMs;
    const privNum = rawPriv !== undefined && rawPriv !== null && rawPriv !== '' ? Number(rawPriv) : 600;
    if (typeof resolvePrivateFastMergeWaitMs === 'function') {
      return resolvePrivateFastMergeWaitMs({
        lastMessageText,
        mergeWaitMs: mergeCfg.waitMs,
        privateWaitMs: privNum,
        adaptiveQuestions,
        punctFastMs,
        accelerateQuestions,
        smartMerge: smartMergeEnabled,
        hasMedia,
        isBurstContinuation,
        cadenceStyle,
      });
    }
    if (!Number.isFinite(privNum) || privNum <= 0) return 600;
    return Math.min(30000, Math.max(150, Math.round(privNum)));
  }

  function isPrivateAntiInterruptActiveV2(isPriv, mergeCfg) {
    if (!isPriv) return mergeCfg.enabled;
    if (mergeCfg.enabled) return true;
    const rawPriv = Number(cfg.socialV2?.wake?.privateMessageMergeWaitMs);
    return Number.isFinite(rawPriv) && rawPriv > 600;
  }

  function resolveEffectiveMaxWaitMsV2(isPriv, mergeCfg, effectiveWaitMs) {
    if (!isPriv) return mergeCfg.maxWaitMs;
    const minPrivCap = effectiveWaitMs > 1000 ? effectiveWaitMs * 2 : effectiveWaitMs;
    return Math.min(60000, Math.max(mergeCfg.maxWaitMs, minPrivCap));
  }

  function mergeTextV2(key, msg) {
    if (msg?.receivedAt > 0 && typeof msg.tail === 'string' && !msg.recalled && !msg.hasMedia && !msg.hasForward
      && cfg.socialV2?.fastPath?.enabled !== false && cfg.socialV2?.fastPath?.punctFastDebounce !== false
      && parsePlatformKey(key)?.platform === 'qq') return msg.mergeBody ?? msg.tail;
    return String(msg?.text ?? msg?.plain ?? '');
  }

  function mergeElapsedV2(msg, replay = false) {
    const unfinished = typeof looksLikeUnfinished === 'function'
      && looksLikeUnfinished(String(msg?.tail || msg?.plain || msg?.text || ''));
    const start = (!unfinished && msg?.receivedAt > 0) ? msg.receivedAt : (replay ? msg?.time : 0);
    return start > 0 ? Math.max(0, Date.now() - start) : 0;
  }

  function extendPendingMessageMergeV2(key, st) {
    if (!st || !st.pendingWakeTimer || !st.pendingWakeFirstAt) return false;
    if (st.pendingWakeImmediateDeadlineAt > 0) return false;
    const isPriv = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
    const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
    if (!isPrivateAntiInterruptActiveV2(isPriv, mergeCfg)) return false;
    if (st.pendingWakeReason && !shouldApplyMessageMerge(st.pendingWakeReason)) return false;
    const directBatchMs = boundedTimerDelay(
      Number(st.wakeConfig?.directBatchWindowMs ?? cfg.socialV2?.wake?.directBatchWindowMs) || 500,
      500,
      300,
      8000,
    );
    const latest = latestIncomingV2(st);
    if (unrelatedGroupReply(st, latest)) return false;
    const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(key, mergeCfg, {
      reason: st.pendingWakeReason || (isPriv ? 'private' : ''),
      lastMessageText: mergeTextV2(key, latest),
      directBatchMs,
    });
    const effectiveMaxWaitMs = resolveEffectiveMaxWaitMsV2(isPriv, mergeCfg, effectiveWaitMs);
    const { delayMs, reset } = computeMessageMergeDelay({
      nowMs: Date.now(),
      firstMessageAt: st.pendingWakeFirstAt,
      waitMs: effectiveWaitMs,
      maxWaitMs: effectiveMaxWaitMs,
    });
    if (!reset) return false;
    const remaining = Math.min(delayMs, Math.max(0, effectiveWaitMs - mergeElapsedV2(latest)));
    armPendingWakeTimerV2(key, st, remaining, st.pendingWakeReason || (isPriv ? 'private' : 'messageMerge'));
    log(`[reserved2] 对话合并顺延 ${key}（补充消息），${Math.round(remaining / 100) / 10}s 后一并唤醒`);
    return true;
  }

  function queueBusyWakeV2(key, st, reason, scheduledAt = 0) {
    if (!Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons = [];
    const seq = st.lastUnreadSeq || 0;
    if (!st.pendingWakeReasons.some((r) => r && r.reason === reason && r.seq === seq)) {
      const now = Date.now();
      const trigger = scheduledAt > 0 && st.unread?.findLast((m) => m?.seq === seq);
      const arrived = Number(trigger?.receivedAt || trigger?.time);
      const queuedAt = arrived > 0 && arrived <= now && scheduledAt <= now
        ? Math.max(arrived, scheduledAt) : now;
      st.pendingWakeReasons.push({ reason, seq, queuedAt });
      if (st.pendingWakeReasons.length > 20) {
        const evicted = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length - 20);
        if (evicted.some((e) => e?.reason === 'fact_check_auto') && !st.pendingWakeReasons.some((e) => e?.reason === 'fact_check_auto')) {
          rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
        }
      }
    }
    log(`[reserved2] 会话繁忙，暂存唤醒原因 ${key}（${reason}@seq${seq}，原因=${busyReasonV2(key, st)}）`);
  }

  function scheduleWakeV2(key, reason, replay = null, direct = null) {
    if (cfg.socialV2?.enabled === false) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (socialV2.paused) {
      rollbackFactCheckAutoCooldown(key, reason);
      return;
    }
    if (!isSessionAllowedInCurrentMode(key)) {
      rollbackFactCheckAutoCooldown(key, reason);
      log(`[reserved2] 跳过计划唤醒 ${key}（${reason}）：会话已不在当前模式允许范围内`);
      return;
    }
    const st = getSocialV2State(key);
    const isPrivWake = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/i.test(String(key ?? ''));
    const isDirectWake = isPrivWake
      || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check|idiom_analyze)/i.test(String(reason || ''));
    const normalBatchMs = boundedTimerDelay(Number(st.wakeConfig?.batchWindowMs) || 2800, 2800, 1000, 3600000);
    const directBatchMs = boundedTimerDelay(
      Number(st.wakeConfig?.directBatchWindowMs ?? cfg.socialV2?.wake?.directBatchWindowMs) || 500,
      500,
      300,
      8000,
    );
    const latest = latestIncomingV2(st);
    const groupCallout = !isPrivWake && isCalloutV2(reason);
    const caller = replay ? st.unread?.find((m) => m?.seq === replay.seq) : latest;
    const directSender = groupCallout ? String(caller?.userId ?? '') : '';
    const mergeMessage = replay && directSender
      ? st.unread.findLast((m) => m && !m.isSelf && String(m.userId) === directSender) ?? latest
      : latest;
    const latestIncomingText = mergeTextV2(key, mergeMessage);
    const isGroupDirectFinished = groupCallout
      && !(typeof looksLikeUnfinished === 'function' && looksLikeUnfinished(latestIncomingText));
    const mergeCfg = normalizeMessageMergeConfig(cfg.socialV2?.wake);
    const continuesDirect = st.pendingWakeTimer && st.pendingDirectSender && !isDirectWake
      && !unrelatedGroupReply(st, latest) && wakePriorityV2(reason) <= wakePriorityV2(st.pendingWakeReason);
    const effectiveWaitMs = resolveEffectiveMergeWaitMsV2(key, mergeCfg, {
      reason: continuesDirect ? st.pendingWakeReason : reason,
      lastMessageText: latestIncomingText,
      cadence: replay || st.pendingWakeTimer ? null : st,
      directBatchMs,
    });
    const chatWake = shouldApplyMessageMerge(reason);
    const mergeActive = isPrivateAntiInterruptActiveV2(isPrivWake, mergeCfg);
    const useMerge = mergeActive && chatWake;
    const effectiveMaxWaitMs = resolveEffectiveMaxWaitMsV2(isPrivWake, mergeCfg, effectiveWaitMs);
    const now = Date.now();
    const firstAt = chatWake && caller && !caller.isSelf && replay?.queuedAt > 0 && replay.queuedAt <= now
      ? replay.queuedAt : now;
    const queuedMs = now - firstAt;
    const quietMs = useMerge ? mergeElapsedV2(mergeMessage, Boolean(replay)) : 0;
    // #317: 仅当最后一条消息尚未度过安静窗口（用户可能仍在连续拆句）时，为 replay 保留最低防拆句缓冲；
    // 若最后一条消息在繁忙期间已安静等满整个 effectiveWaitMs，则允许下一拍直接唤醒。
    const remainQuietMs = Math.max(0, effectiveWaitMs - quietMs);
    const remainMaxMs = Math.max(0, effectiveMaxWaitMs - queuedMs);
    const replayMinWaitMs = (Boolean(replay) && useMerge && remainQuietMs > 0 && remainMaxMs > 0)
      ? Math.min(remainQuietMs, remainMaxMs, isPrivWake ? 3500 : 2000)
      : 0;
    const targetBatchMs = useMerge
      ? Math.max(replayMinWaitMs, Math.min(remainQuietMs, remainMaxMs))
      : Math.max(0, (isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs) - queuedMs);

    if (st.pendingWakeTimer) {
      const cur = st.pendingWakeReason || reason;
      if (useMerge && !isDirectWake && unrelatedGroupReply(st, latest)
        && wakePriorityV2(reason) <= wakePriorityV2(cur)) return;
      if (directSender) st.pendingDirectSender = directSender;
      const curWasDirect = isPrivWake || /^(?:atMention|nameMention|poke|bootstrap|admin|direct|fact_check|idiom_analyze)/i.test(String(cur || ''));
      const normalTargetMs = isDirectWake ? Math.min(normalBatchMs, directBatchMs) : normalBatchMs;
      const plan = resolveExistingWakeUpdate({
        curReason: cur,
        nextReason: reason,
        curPriority: wakePriorityV2(cur),
        nextPriority: wakePriorityV2(reason),
        nowMs: Date.now(),
        firstMessageAt: st.pendingWakeFirstAt || 0,
        deadlineAt: st.pendingWakeDeadlineAt || 0,
        immediateDeadlineAt: st.pendingWakeImmediateDeadlineAt || 0,
        mergeEnabled: mergeActive,
        waitMs: effectiveWaitMs,
        maxWaitMs: effectiveMaxWaitMs,
        normalTargetMs,
        normalBatchMs,
        curIsDirect: curWasDirect,
        nextIsDirect: isDirectWake,
        nextDirectFast: isGroupDirectFinished,
      });
      if (useMerge && quietMs && !plan.lockImmediate && plan.action !== 'keep') {
        plan.delayMs = Math.min(plan.delayMs, targetBatchMs);
      }
      if (plan.finalReason !== cur) {
        st.pendingWakeReason = plan.finalReason;
        const upgradedSeq = Number(replay?.seq || direct?.msg?.seq || latest?.seq || 0);
        if (upgradedSeq > 0) st.pendingWakeTriggerSeq = upgradedSeq;
        log(`[reserved2] 合并窗口内升级唤醒原因 ${key}: ${cur} -> ${plan.finalReason}`);
      } else if (isDirectWake && Number(latest?.seq || 0) > (Number(st.pendingWakeTriggerSeq) || 0)) {
        st.pendingWakeTriggerSeq = Number(latest.seq);
      }
      if ((reason === 'fact_check_auto' || cur === 'fact_check_auto') && plan.finalReason !== 'fact_check_auto') {
        rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
      }
      if (plan.action === 'defer') {
        if (!st.pendingWakeFirstAt) st.pendingWakeFirstAt = Date.now();
        armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
        triggerDebouncePrewarmV2(key);
        log(`[reserved2] 对话合并顺延 ${key}（${plan.finalReason}），${Math.round(plan.delayMs / 100) / 10}s 后一并唤醒`);
      } else if (plan.action === 'shorten') {
        if (plan.resetFirstAt) st.pendingWakeFirstAt = 0;
        armPendingWakeTimerV2(key, st, plan.delayMs, plan.finalReason);
        triggerDebouncePrewarmV2(key);
        if (plan.lockImmediate) {
          st.pendingWakeImmediateDeadlineAt = st.pendingWakeImmediateDeadlineAt > 0
            ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt)
            : st.pendingWakeDeadlineAt;
        }
        log(`[reserved2] 优先唤醒提前收口 ${key}（${plan.finalReason}），缩短至 ${Math.round(plan.delayMs / 100) / 10}s`);
      } else if (plan.lockImmediate && st.pendingWakeDeadlineAt > 0) {
        st.pendingWakeImmediateDeadlineAt = st.pendingWakeImmediateDeadlineAt > 0
          ? Math.min(st.pendingWakeImmediateDeadlineAt, st.pendingWakeDeadlineAt)
          : st.pendingWakeDeadlineAt;
      }
      return;
    }
    if (isConversationBusyV2(key, st)) {
      queueBusyWakeV2(key, st, reason);
      return;
    }
    cancelReplyCheckV2(key);
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    st.pendingWakeReason = reason;
    const initTrigSeq = Number(replay?.seq || direct?.msg?.seq || latest?.seq || 0);
    st.pendingWakeTriggerSeq = (!isTimerWakeReason(reason) && initTrigSeq > 0) ? initTrigSeq : 0;
    st.pendingDirectSender = directSender;
    st.pendingWakeFirstAt = useMerge ? firstAt : 0;
    armPendingWakeTimerV2(key, st, targetBatchMs, reason,
      useMerge && !replay && reason === 'atMention' && direct?.msg === latest ? direct : null);
    st.pendingWakeImmediateDeadlineAt = useMerge ? 0 : st.pendingWakeDeadlineAt;
    triggerDebouncePrewarmV2(key);
    log(`[reserved2] 计划唤醒 ${key}（${reason}${useMerge ? '，对话合并中' : ''}），${Math.round(targetBatchMs / 100) / 10}s 后发送`);
  }

  function replayPendingWakeReasonsV2(key) {
    const st = getSocialV2State(key);
    if (!Array.isArray(st.pendingWakeReasons) || !st.pendingWakeReasons.length) return null;
    const queued = st.pendingWakeReasons.splice(0, st.pendingWakeReasons.length);
    const hadFactCheckAuto = queued.some((item) => item?.reason === 'fact_check_auto');
    const relevantMsgs = [];
    const timerItems = [];

    for (const item of queued) {
      if (!item || typeof item !== 'object' || !item.reason) continue;
      if (item.reason === 'bootstrap' || item.reason === 'admin') {
        relevantMsgs.push(item);
        continue;
      }
      if (isTimerWakeReason(item.reason)) {
        timerItems.push(item);
        continue;
      }
      const stillRelevant = Array.isArray(st.unread) && st.unread.some((m) => m && Number(m.seq) >= Number(item.seq));
      if (stillRelevant) {
        relevantMsgs.push(item);
      } else {
        log(`[reserved2] ${key} 繁忙期间唤醒 ${item.reason}@seq${item.seq} 已被当前回合处理清空，跳过重复空转补发`);
      }
    }

    if (relevantMsgs.length > 0) {
      const lastCallout = relevantMsgs.findLast((item) => isCalloutV2(item.reason));
      relevantMsgs.sort((a, b) => wakePriorityV2(b.reason) - wakePriorityV2(a.reason));
      const best = relevantMsgs[0];
      if (hadFactCheckAuto && best.reason !== 'fact_check_auto') {
        rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
      }
      log(`[reserved2] ${key} 补发繁忙期间积压的最高优先唤醒：${best.reason}@seq${best.seq}（合并队列共 ${relevantMsgs.length} 项）`);
      scheduleWakeV2(key, best.reason, lastCallout ?? best);
      return { reason: best.reason, action: best.reason === 'bootstrap' || best.reason === 'admin' ? 'timer' : 'replayed' };
    }
    if (hadFactCheckAuto) {
      rollbackFactCheckAutoCooldown(key, 'fact_check_auto');
    }

    const lastTimer = timerItems[timerItems.length - 1];
    if (!lastTimer) return null;
    if (lastTimer.reason === 'timeout') {
      log(`[reserved2] ${key} 补收繁忙期间到期的潜水定时器`);
      setupSleepTimerV2(key);
    } else if (lastTimer.reason === 'replyCheck') {
      log(`[reserved2] ${key} 补排繁忙期间的回复检查`);
      scheduleReplyCheckV2(key);
    } else if (lastTimer.reason === 'proactiveCheck') {
      log(`[reserved2] ${key} 繁忙期间的主动机会已过期，跳过补发`);
    } else {
      log(`[reserved2] ${key} 补发繁忙期间积压的唤醒：${lastTimer.reason}`);
      scheduleWakeV2(key, lastTimer.reason);
    }
    return { reason: lastTimer.reason, action: 'timer' };
  }

  function setupSleepTimerV2(key) {
    if (cfg.socialV2?.enabled === false) return;
    if (!isSessionAllowedInCurrentMode(key)) return;
    const st = getSocialV2State(key);
    cancelReplyCheckV2(key);
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    if (st.wakeConfig && (!st.wakeConfig.infinite || st.wakeConfig.sleepUntil)) {
      st.wakeConfig.infinite = true;
      st.wakeConfig.sleepUntil = null;
    }
  }

  function cancelProactiveCheckV2(key) {
    const st = socialV2.conversations.get(key);
    if (!st || !st.proactiveTimer) return;
    clearTimeout(st.proactiveTimer);
    st.proactiveTimer = null;
  }

  function isGroupInProactiveSelection(parsed) {
    if (!parsed || parsed.kind !== 'group') return false;
    const list = Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : [];
    const scoped = `${parsed.platform}:group:${parsed.id}`;
    return list.some((entry) => {
      const s = String(entry ?? '').trim().toLowerCase();
      if (s === scoped) return true;
      return parsed.platform === 'qq' && s === parsed.id;
    });
  }

  function proactiveTargetEnabled(key) {
    const p = cfg.socialV2?.proactive;
    const parsed = parsePlatformKey(key);
    if (!parsed) return false;
    if (parsed.kind === 'private') {
      const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
      if (ownerFn?.(key)) {
        return p?.ownerPrivateEnabled === true;
      }
      if (p?.friendPrivateEnabled !== true) return false;
      const friendCfg = typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null;
      if (!friendCfg || friendCfg.enabled !== true) return false;
      if (resolveSessionWakeOverrideV2(key)?.proactiveDisabled) return false;
      return isSessionAllowedInCurrentMode(key);
    }
    if (parsed.kind !== 'group' || p?.enabled !== true) return false;
    if (resolveSessionWakeOverrideV2(key)?.proactiveDisabled) return false;
    if (!isGroupInProactiveSelection(parsed)) return false;
    return isSessionAllowedInCurrentMode(key);
  }

  function syncProactiveTimersV2() {
    if (cfg.socialV2?.proactive?.enabled === true) {
      for (const rawEntry of (Array.isArray(cfg.proactiveGroupIds) ? cfg.proactiveGroupIds : [])) {
        const s = String(rawEntry ?? '').trim();
        if (!s) continue;
        const targetKey = /^\d+$/.test(s) ? convKey('group', s, 'qq') : s;
        scheduleProactiveCheckV2(targetKey);
      }
    }
    if (cfg.socialV2?.proactive?.ownerPrivateEnabled === true) {
      if (cfg.ownerQQ) scheduleProactiveCheckV2(convKey('private', cfg.ownerQQ, 'qq'));
      else if (cfg.wechat?.ownerWechatId) scheduleOwnerProactiveV2('');
    }
    if (cfg.socialV2?.proactive?.friendPrivateEnabled === true) {
      const friendMap = cfg.socialV2?.proactive?.friendPrivateConfigs;
      if (friendMap && typeof friendMap === 'object') {
        const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
        for (const [rawKey, item] of Object.entries(friendMap)) {
          if (!item || item.enabled !== true) continue;
          const normKey = typeof normalizeFriendProactiveKey === 'function' ? normalizeFriendProactiveKey(rawKey) : '';
          if (!normKey || ownerFn?.(normKey)) continue;
          scheduleProactiveCheckV2(normKey);
        }
      }
    }
  }

  function getOwnerProactiveSchedule() {
    return ownerProactiveScheduler.getOwnerProactiveSchedule();
  }

  function scheduleProactiveCheckV2(key) {
    const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
    if (ownerFn?.(key)) {
      scheduleOwnerProactiveV2(key);
      return;
    }
    if (!proactiveTargetEnabled(key) || cfg.socialV2?.enabled === false) return;
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : (typeof currentMode !== 'undefined' ? currentMode : 'chat');
    if (socialV2.paused || curMode !== 'reserved2') return;
    const st = getSocialV2State(key);
    if (st.notInGroup || st.proactiveTimer) return;
    const isPrivKey = typeof isPrivateSessionKey === 'function'
      ? isPrivateSessionKey(key)
      : /^(?:(?:qq|wechat):)?private:/.test(String(key));
    const friendCfg = (isPrivKey && typeof lookupFriendProactiveConfig === 'function')
      ? lookupFriendProactiveConfig(cfg, key)
      : null;
    const p = friendCfg || (cfg.socialV2?.proactive ?? {});
    const min = boundedTimerDelay(Number(p.checkIntervalMinMs) || 1800000, 1800000, 60000);
    const max = boundedTimerDelay(Number(p.checkIntervalMaxMs) || 5400000, 5400000, min);
    const delay = boundedTimerDelay(Math.floor(min + Math.random() * (max - min)), min, 60000);
    if (isPrivKey) st.friendProactiveNextCheckAt = Date.now() + delay;
    st.proactiveTimer = setTimeout(() => {
      st.proactiveTimer = null;
      if (isPrivKey) st.friendProactiveNextCheckAt = 0;
      if (!proactiveTargetEnabled(key)) return;
      const isGrpKey = typeof isGroupSessionKey === 'function'
        ? isGroupSessionKey(key)
        : /^(?:(?:qq|wechat):)?group:/.test(String(key));
      if (isGrpKey && typeof isInNightQuietHours === 'function' && isInNightQuietHours(Date.now(), cfg.socialV2?.smartChime)) {
        scheduleProactiveCheckV2(key);
        return;
      }
      const hour = new Date().getHours();
      if (isPrivKey) {
        const curFriendCfg = typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null;
        if (!curFriendCfg || curFriendCfg.enabled !== true) return;
        if (curFriendCfg.nightQuiet !== false && (hour >= 23 || hour < 8)) {
          scheduleProactiveCheckV2(key);
          return;
        }
        const maxUnans = Number(curFriendCfg.maxUnanswered) || 0;
        const curUnans = Number(st.friendProactiveUnanswered) || 0;
        if (maxUnans > 0 && curUnans >= maxUnans) {
          scheduleProactiveCheckV2(key);
          return;
        }
      }
      ensureWakeableV2(st, { key });
      const activeCfg = isPrivKey
        ? ((typeof lookupFriendProactiveConfig === 'function' ? lookupFriendProactiveConfig(cfg, key) : null) || p)
        : p;
      const idleThreshold = Number(activeCfg.idleThresholdMs) || 15 * 60 * 1000;
      const idle = Date.now() - (st.lastIncomingAt || 0);
      const probBase = Number(activeCfg.probability);
      let prob = Math.min(1, Math.max(0, Number.isFinite(probBase) ? probBase : 0.4));
      const pendingThoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || Date.now() < Number(t.expiresAt))).length : 0;
      if (pendingThoughts > 0) prob = Math.min(1, prob * 1.4);
      if (st.lastAiReplyAt && Date.now() - Number(st.lastAiReplyAt) < 30 * 60 * 1000) prob *= 0.5;
      if (!isPrivKey && (hour >= 23 || hour < 8)) prob *= 0.3;
      const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      const aiCount = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 60 * 60 * 1000).length;
      if (aiCount >= 5) prob *= 0.3;
      if (idle >= idleThreshold && Math.random() < prob && !isConversationBusyV2(key, st)) {
        if (isPrivKey) {
          st.friendProactiveUnanswered = (Number(st.friendProactiveUnanswered) || 0) + 1;
          st.friendProactiveLastTriggerAt = Date.now();
          saveSocialV2State?.({ key });
        }
        void sendWakePromptV2(key, 'proactiveCheck').catch((error) => log(`[reserved2] proactive 唤醒异常 ${key}:`, error?.message ?? error));
      }
      scheduleProactiveCheckV2(key);
    }, delay);
    st.proactiveTimer.unref?.();
    log(`[reserved2] 已安排主动机会检查 ${key}，约 ${Math.round(delay / 60000)}min 后`);
  }

  function runFriendProactiveCheckNowV2(rawKey, { force = false } = {}) {
    const normKey = normalizeFriendProactiveKey(rawKey);
    if (!normKey) return { ok: false, error: '无效的好友会话标识' };
    const ownerFn = typeof checkOwnerChat === 'function' ? checkOwnerChat : isOwnerQqSessionKey;
    if (ownerFn?.(normKey)) return { ok: false, error: '主人请使用「管理员私聊主动搭话」调试页' };
    if (!isSessionAllowedInCurrentMode(normKey)) {
      return { ok: false, error: '该好友当前不在私聊准入范围内，请先在「群聊与好友」放行' };
    }
    const friendCfg = lookupFriendProactiveConfig(cfg, normKey);
    if (!friendCfg) return { ok: false, error: '未找到该好友的主动搭话配置' };
    const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : (typeof currentMode !== 'undefined' ? currentMode : 'chat');
    if (socialV2.paused || curMode !== 'reserved2') {
      return { ok: false, error: '当前处于暂停状态或非发言模式' };
    }
    const st = getSocialV2State(normKey);
    if (isConversationBusyV2(normKey, st)) {
      return { ok: false, error: '该好友会话当前正在处理中，请稍后再试' };
    }
    if (!force) {
      if (cfg.socialV2?.proactive?.friendPrivateEnabled !== true || friendCfg.enabled !== true) {
        return { ok: false, error: '好友私聊主动搭话总开关或该好友独立开关未开启' };
      }
      const maxUnans = Number(friendCfg.maxUnanswered) || 0;
      if (maxUnans > 0 && (Number(st.friendProactiveUnanswered) || 0) >= maxUnans) {
        return { ok: false, error: `已达连续未回上限（${st.friendProactiveUnanswered}/${maxUnans}），可先重置冷却或等待对方回复` };
      }
    }
    ensureWakeableV2(st, { key: normKey });
    st.friendProactiveUnanswered = (Number(st.friendProactiveUnanswered) || 0) + 1;
    st.friendProactiveLastTriggerAt = Date.now();
    saveSocialV2State?.({ key: normKey });
    void sendWakePromptV2(normKey, 'proactiveCheck').catch((error) => log(`[reserved2] 好友手动 proactive 唤醒异常 ${normKey}:`, error?.message ?? error));
    return { ok: true, key: normKey, message: '已触发一次好友主动搭话检查' };
  }

  function clearSocialV2Timers(key) {
    const st = socialV2.conversations.get(key);
    if (!st) return;
    if (st.pendingWakeTimer) {
      clearTimeout(st.pendingWakeTimer);
      st.pendingWakeTimer = null;
    }
    st.pendingWakeFirstAt = 0;
    st.pendingWakeDeadlineAt = 0;
    st.pendingWakeImmediateDeadlineAt = 0;
    st.pendingWakeReason = null;
    st.pendingDirectSender = '';
    if (st.sleepTimer) {
      clearTimeout(st.sleepTimer);
      st.sleepTimer = null;
    }
    if (st.replyCheckTimer) {
      clearTimeout(st.replyCheckTimer);
      st.replyCheckTimer = null;
    }
    if (st.proactiveTimer) {
      clearTimeout(st.proactiveTimer);
      st.proactiveTimer = null;
    }
    if (st.ownerWakeUpTimer) {
      clearTimeout(st.ownerWakeUpTimer);
      st.ownerWakeUpTimer = null;
    }
    clearOwnerAlarmTimers(st);
    if (st.rateLimitRetryTimer) {
      clearTimeout(st.rateLimitRetryTimer);
      st.rateLimitRetryTimer = null;
    }
    if (Array.isArray(st.pendingWakeReasons)) st.pendingWakeReasons.length = 0;
  }

  function clearAllSocialV2Timers() {
    for (const key of socialV2.conversations.keys()) clearSocialV2Timers(key);
    clearAllPendingWakeLeases();
    pendingWakeKeys.clear();
    wakeConfigUpdatedKeys.clear();
    markReadCalledKeys.clear();
    wakeConfigMissCount.clear();
    messageMediaStore.clear();
  }

  return {
    compressPrivateSessionSummaryV2,
    cancelReplyCheckV2,
    scheduleReplyCheckV2,
    busyReasonV2,
    isConversationBusyV2,
    prebuildWakePromptBundleV2,
    consumeSpeculativeWakeBundleV2,
    getSpeculativePrebuildStats,
    armPendingWakeTimerV2,
    resolveEffectiveMergeWaitMsV2,
    extendPendingMessageMergeV2,
    queueBusyWakeV2,
    scheduleWakeV2,
    replayPendingWakeReasonsV2,
    setupSleepTimerV2,
    cancelProactiveCheckV2,
    isGroupInProactiveSelection,
    proactiveTargetEnabled,
    syncProactiveTimersV2,
    getOwnerProactiveSchedule,
    scheduleProactiveCheckV2,
    runFriendProactiveCheckNowV2,
    clearSocialV2Timers,
    clearAllSocialV2Timers,
  };
}

export function createWakeTriggerAndDigestHelpers({
  STATE_DIR = '',
  cfg,
  ownerContext,
  isGroupMutedNow,
  getSelfUserId,
  hasAtAllWithoutExplicitSelf,
  saveSocialV2State,
  resolveSessionWakeOverrideV2,
  getSelfNickCandidates,
  isOwnerUser,
  isDirectedAtAi,
  confirmedSlangListV2,
  buildV2TargetTokenHeader,
  resolveSessionRole,
  selfIdentityTextV2,
  getSocialV2State,
  isOwnerPrivateSessionKey,
  checkOwnerChat,
  parsePlatformKey,
  isPrivateSessionKey,
  log,
}) {
  function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {
    if (kind === 'private') return 'private';
    if (isGroupMutedNow(key)) return null;
    const liveSelfUid = typeof getSelfUserId === 'function' ? getSelfUserId() : '';
    const effectiveSelfId = String(event?.self_id ?? liveSelfUid ?? '');
    if (hasAtAllWithoutExplicitSelf(event?.message, effectiveSelfId)) return null;
    const explicitAtSelf = Array.isArray(event?.message)
      && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfId);
    if (st.postMuteWaitExplicitAt) {
      if (explicitAtSelf) {
        st.postMuteWaitExplicitAt = false;
        saveSocialV2State({ key });
        log(`[mute-guard] ✨ ${key} 收到显式 @ 提及，解除解禁静默退避态`);
        return 'atMention';
      }
      return null;
    }
    const sessionOv = resolveSessionWakeOverrideV2(key);
    if (sessionOv?.preset === 'at_only') {
      return (explicitAtSelf || quoteTargetIsSelf) ? 'atMention' : null;
    }
    const speakerUid = String(event?.user_id ?? event?.sender?.user_id ?? '');
    const tr = st.wakeConfig?.triggers ?? {};
    if (tr.atMention && (explicitAtSelf || quoteTargetIsSelf)) {
      recordCatchReplyParticipant(st, speakerUid);
      return 'atMention';
    }
    const scCfg = cfg.socialV2?.smartChime;
    const hasSmartChime = Boolean(scCfg && typeof scCfg === 'object' && !Array.isArray(scCfg));
    const nowMs = Date.now();
    if (hasSmartChime && isInNightQuietHours(nowMs, scCfg)) return null;
    const lowerPlain = String(plainContent ?? '').toLowerCase();
    const activeNicks = getSelfNickCandidates(key);
    const matchNameMention = () => Boolean(
      tr.nameMention && activeNicks.length > 0
      && activeNicks.some((nick) => lowerPlain.includes('@' + nick) || lowerPlain.includes(nick)),
    );
    const matchKeyword = () => {
      if (!Array.isArray(tr.keywords) || !tr.keywords.length) return '';
      for (const kw of tr.keywords) {
        const kwStr = String(kw ?? '').toLowerCase();
        if (!kwStr) continue;
        if (/^[a-z0-9]+$/.test(kwStr) && kwStr.length <= 4) {
          if (new RegExp(`\\b${kwStr}\\b`, 'i').test(lowerPlain)) return `keyword:${kw}`;
        } else if (lowerPlain.includes(kwStr)) {
          return `keyword:${kw}`;
        }
      }
      return '';
    };
    const quotaBrakeState = evaluateQuotaBrake({
      stateDir: STATE_DIR || cfg?.stateDir || '',
      config: cfg?.socialV2?.wake?.quotaBrake,
      nowMs,
    });
    if (tr.anyMessage) {
      if (matchNameMention()) {
        recordCatchReplyParticipant(st, speakerUid, nowMs);
        return 'nameMention';
      }
      const kwReason = matchKeyword();
      if (kwReason) return kwReason;
      if (quotaBrakeState.active) return null;
      return 'anyMessage';
    }
    const parsedGrp = parsePlatformKey(key);
    const isOwnerSpeaker = typeof isOwnerUser === 'function'
      ? Boolean(isOwnerUser(speakerUid, parsedGrp?.platform || 'qq'))
      : (cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && speakerUid === String(cfg.ownerQQ).trim());
    const rhythmGuard = hasSmartChime
      ? evaluateGroupRhythmGuardrails({ st, config: scCfg, isOwner: isOwnerSpeaker, isChimeAttempt: false, now: nowMs })
      : { allowed: true, blockedReason: null };
    if (rhythmGuard.blockedReason !== 'burst_cap' && matchNameMention()) {
      recordCatchReplyParticipant(st, speakerUid, nowMs);
      return 'nameMention';
    }
    if (rhythmGuard.blockedReason !== 'burst_cap' && evaluateCatchReplyFollowup(st, speakerUid, event, effectiveSelfId, nowMs)) {
      return 'direct:followup';
    }
    if (!rhythmGuard.allowed) return null;
    const kwReason = matchKeyword();
    if (kwReason) return kwReason;
    if (tr.question && isDirectedAtAi(plainContent)) return 'question';
    if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) {
      if (speakerUid && tr.speakerIds.some((id) => String(id) === speakerUid)) {
        const senderLabel = sanitizeDisplayName(event?.sender?.card || event?.sender?.nickname) || speakerUid;
        return `speaker:${senderLabel}`;
      }
    }
    if (quotaBrakeState.active) return null;
    const cadence = computeDynamicGroupCadence(st.recentMessages, nowMs);
    if (hasSmartChime) {
      const ecoZeroed = (sessionOv?.preset === 'eco' || cfg.socialV2?.activePreset === 'eco') && Number(tr.probability) <= 0;
      const slangTerms = typeof confirmedSlangListV2 === 'function'
        ? confirmedSlangListV2(key, { query: '', limit: 200 }).map((e) => e?.content).filter(Boolean)
        : [];
      const effScCfg = (!ecoZeroed && scCfg?.dynamicCadence !== false)
        ? {
            ...scCfg,
            chimeProbability: Math.min(1, Math.max(0, Number(scCfg.chimeProbability || 0) * cadence.probabilityScale)),
            minCooldownMs: Math.round((Number(scCfg.minCooldownMs) || 0) * cadence.cooldownScale),
          }
        : scCfg;
      const chimeRes = evaluateGroupSmartChime({
        st,
        config: effScCfg,
        isOwner: isOwnerSpeaker,
        plainContent,
        recentMessages: st.recentMessages,
        keywords: tr.keywords,
        slangTerms,
        forceDisableRandom: ecoZeroed,
        now: nowMs,
      });
      if (chimeRes.allowed) {
        saveSocialV2State({ key });
        return 'probability';
      }
      return null;
    }
    const baseProb = Number(tr.probability);
    const effProb = baseProb > 0 ? Math.min(1, baseProb * cadence.probabilityScale) : 0;
    if (effProb > 0 && Math.random() < effProb) return 'probability';
    return null;
  }

  function hashDietTextSig(str) {
    const s = String(str || '');
    if (!s) return '';
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${s.length}:${(h >>> 0).toString(36)}`;
  }

  function buildWakeReminderPromptV2(key) {
    const maskCtx = ownerContext?.isTargetKey?.(key) ? ownerContext.getLatestContext(key) : null;
    const activeRole = maskCtx ? maskCtx.name : (ownerContext?.isTargetKey?.(key) ? '' : resolveSessionRole(key));
    const roleLine = activeRole ? `【当前角色】${activeRole}（继续按角色卡说话）\n\n` : '';
    const identityLine = selfIdentityTextV2(key);
    const st = getSocialV2State(key);
    const tokenLine = buildV2TargetTokenHeader(key, st.agentToken);
    const preSleepEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key);
    const preSleepMs = Math.max(0, Number(cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const waitNote = preSleepEnabled
      ? `注意：设置潜水前先用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察。`
      : '收尾工具调用成功后请仅输出单个句号「。」结束本轮，不要输出任何总结文字。';
    return `${roleLine}${identityLine}${tokenLine}【提醒】你还没有完成回合收尾。请直接调用 qq_mark_read（传入已读水位 throughSeq）或 qq_set_wake_config 完成收尾。${waitNote}`;
  }

  function wakeRateLimitV2(key, reason, st, now) {
    const maxPerMinute = Number(cfg.socialV2?.wake?.maxWakePerMinute) || 0;
    const groupMaxHour = Number(st.wakeConfig?.maxWakePerHour) || 0;
    const maxPerHour = groupMaxHour > 0 ? groupMaxHour : (Number(cfg.socialV2?.wake?.maxWakePerHour) || 0);
    const isPrivateWake = isPrivateSessionKey(key);
    const isOwnerDirectWake = isPrivateWake && Boolean(
      (typeof isOwnerPrivateSessionKey === 'function' && isOwnerPrivateSessionKey(key))
      || (typeof checkOwnerChat === 'function' && checkOwnerChat(key)),
    );
    const isDirectWake = isPrivateWake
      || isDirectedWakeReason(reason)
      || /^(?:quote|bootstrap)\b/i.test(String(reason || ''));
    const directMinuteFloor = isOwnerDirectWake ? 6 : 5;
    const effMaxPerMinute = isDirectWake
      ? (maxPerMinute > 0 ? Math.max(maxPerMinute, directMinuteFloor) : 0)
      : maxPerMinute;
    const effMaxPerHour = isDirectWake
      ? (maxPerHour > 0 ? Math.max(maxPerHour * 3, 60) : 0)
      : maxPerHour;
    const recentMinute = (st.wakeTimes || []).filter((t) => now - t < 60000).length;
    const recentHour = (st.wakeTimes || []).filter((t) => now - t < 3600000).length;
    if ((effMaxPerMinute > 0 && recentMinute >= effMaxPerMinute) || (effMaxPerHour > 0 && recentHour >= effMaxPerHour)) {
      let retryAfterMs = 0;
      if (effMaxPerMinute > 0 && recentMinute >= effMaxPerMinute) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 60000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 60000 - (now - times[0]) + 500);
      }
      if (effMaxPerHour > 0 && recentHour >= effMaxPerHour) {
        const times = (st.wakeTimes || []).filter((t) => now - t < 3600000).sort((a, b) => a - b);
        if (times.length) retryAfterMs = Math.max(retryAfterMs, 3600000 - (now - times[0]) + 500);
      }
      const waitMs = Math.min(60000, Math.max(1000, Math.round(retryAfterMs) || 5000));
      return { waitMs, isDirectWake };
    }
    return { waitMs: 0, isDirectWake };
  }

  return {
    evaluateWakeTriggerV2,
    hashDietTextSig,
    buildWakeReminderPromptV2,
    wakeRateLimitV2,
  };
}
