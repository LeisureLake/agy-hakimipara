import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { resolveTurnReadOnlyPolicy, computeTurnReadOnlyLeaseMs } from '../v5/turn-access-policy.js';
import { syncWakeImageTaskLease, wakeSpeaker } from '../v5/wake-intents.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { createHash } from 'node:crypto';
import { resolveEffectiveContextGuard } from '../agy-client.js';
import { truncateText } from '../md-to-plain.js';
import { deriveOwnerSleepWindow } from '../owner-proactive.js';
import { isGroupSessionKey } from '../platform-key.js';
import {
  buildThinShellProtocolBlock,
  hasQueryRelevanceOverlap,
  isOnDemandPromptProfile,
  isThinShellPromptProfile,
  resolvePromptProfileFromConfig,
} from '../prompt-profile.js';
import { describeAge, sanitizeUntrustedText } from '../qq-model-view.js';
import { buildProviderMemoryBlock, buildProviderPersonaBlock } from '../owner-context.js';
import { buildWakeCrossSessionMemoryBlock } from './wake-scheduler-runtime.js';
export function resolveWakeIdentity(services, turn) {
  const {
    getSocialV2State,
    ownerContext,
    resolveSessionRole,
    selfRefShownSessions,
    log,
    roleForWake,
    selfIdentityTextV2,
    isCliProcessIdentityBound,
    cfg,
    extractContextQueryV2,
  } = services;
  const { key, providerScopeContext, rotatedReason, dietActive, reason } = turn;
  let { episodeLine } = turn;
  const st = getSocialV2State(key);
  const effectiveMaskCtx = providerScopeContext || (ownerContext?.isTargetKey?.(key) ? ownerContext.getLatestContext(key) : null);
  const providerActive = !!(effectiveMaskCtx && effectiveMaskCtx.scopeId);
  if (providerActive) episodeLine = '';
  const scopedSt = providerActive
    ? {
        ...st,
        recentMessages: ownerContext?.filterMessagesForScope(key, st.recentMessages, effectiveMaskCtx.scopeId) ?? [],
      }
    : st;
  const activeRole = providerActive ? '' : resolveSessionRole(key);
  const isFreshRotation = Boolean(rotatedReason);
  const useDiet = Boolean(dietActive && !isFreshRotation && reason !== 'bootstrap');
  if (isFreshRotation || reason === 'bootstrap') {
    selfRefShownSessions.delete(key);
    if (st && st.loreStickyState) st.loreStickyState = {};
  }
  let roleLine = '';
  let rolePick = null;
  if (providerActive) {
    roleLine = `${buildProviderPersonaBlock(effectiveMaskCtx)}\n\n`;
    log(`[owner-context] 唤醒提示词：注入假面「${effectiveMaskCtx.name}」(${effectiveMaskCtx.scopeId})（${key}）`);
  } else {
    rolePick = roleForWake(key, { forceFull: isFreshRotation });
    if (activeRole) {
      log(`[role] 唤醒提示词：${rolePick?.full ? `全量角色卡（${rolePick.text.length} 字符）` : '一行提醒'}「${activeRole}」（${key}）`);
    }
    roleLine = activeRole
      ? rolePick?.full
        ? `【当前角色】${activeRole}\n【角色卡 —— 以下是你的设定，必须按它说话，不要复述这份卡】\n${rolePick.text || '（角色卡为空，按仿真提示词行动）'}\n【角色卡结束】\n\n`
        : `${rolePick.text}\n\n`
      : '';
  }
  const identityLine = selfIdentityTextV2(key);
  const tokenLine = isCliProcessIdentityBound()
    ? `【目标会话】${key}（会话身份令牌已由 CLI 进程环境变量安全绑定；调用二代工具时参数 key 请填 "${key}"）\n\n`
    : `【目标会话】${key}\n【会话令牌】${st.agentToken}（调用二代状态/发送工具时请在参数中带上 key="${key}" 与此令牌）\n\n`;
  const promptProfile = resolvePromptProfileFromConfig(cfg);
  const onDemandActive = isOnDemandPromptProfile(promptProfile);
  const thinShellActive = isThinShellPromptProfile(promptProfile);
  const contextQuery = extractContextQueryV2(scopedSt);
  return Object.assign(turn, {
    useDiet,
    providerActive,
    st,
    contextQuery,
    onDemandActive,
    isFreshRotation,
    scopedSt,
    activeRole,
    promptProfile,
    effectiveMaskCtx,
    thinShellActive,
    tokenLine,
    roleLine,
    identityLine,
    rolePick,
    episodeLine,
  });
}
function reuseHistory(turn, cfg) {
  // Full role refreshes may share the same active conversation. Rotations may not.
  return (
    cfg.socialV2?.fastPath?.deltaSnapshot !== false &&
    !turn.isFreshRotation &&
    turn.reason !== 'bootstrap' &&
    (turn.useDiet || turn.dietMeta?.sameDietSession === true)
  );
}
function canReuseTopic(turn, keyed, reuse) {
  // 旧记忆提供方缺少稳定话题标识，仍需周期刷新。
  return keyed ? reuse : turn.useDiet && (turn.dietCursor?.legacySkips ?? 0) < 3;
}
function historyDigest(parts, fallback) {
  if (!fallback) return '';
  return createHash('sha256')
    .update(parts.length ? JSON.stringify(parts) : fallback)
    .digest('hex');
}
// 只识别本轮未读中的提问。不能从旧会话、其他发言人或已撤回的消息借用意图。
function explicitGroupQuestion(turn) {
  const rows = turn.st.unread ?? [];
  const seq = turn.triggerSeq || turn.directSeq;
  const index = seq ? rows.findIndex((row) => row.seq === seq) : rows.length - 1;
  const target = rows[index];
  if (!target) return false;
  const speaker = (row) => String(row.userId ?? ('senderId' in row ? row.senderId : '') ?? '').trim();
  const messageText = (row) => String(row.plain || row.text || '').trim();
  const id = speaker(target);
  const sameSpeaker = (row) => row === target || Boolean(id && speaker(row) === id);
  for (let i = index; i >= 0; i--) {
    const row = rows[i];
    if (!row || row.isSelf || row.recalled || !sameSpeaker(row)) break;
    const text = messageText(row);
    if (/(?:别|不用|不要|无需|不想|取消|算了)/.test(text)) break;
    if (
      /(?:查群|看看群|^(?:群近况|群消息)[?？]?$|群(?:里|聊|内|中|最近).{0,24}(?:什么|啥|怎么|如何|咋|吗|[?？])|(?:说说|看看|查查|告诉我).{0,12}群(?:里|聊|内|中|最近|近况|消息))/.test(
        text,
      )
    )
      return true;
    if (!/^(?:说来听听|讲来听听|说说看|详细点|展开说说|接着说|继续说|说一下)[吧呀啊呢嘛。！!？?～~]*$/.test(text)) break;
  }
  return false;
}
export function collectWakeHistory(services, turn, legacyGroupContext = false) {
  const {
    formatMemoryV2,
    isOwnerPrivateSessionKey,
    isOwnerQqSessionKey,
    getOwnerInteropContext,
    cfg,
    socialV2,
    allowed,
    canonicalV2Key,
    resolveLinkedPeer,
    resolveSessionRole,
    ownerContext,
    sharedMemory,
  } = services;
  const { compactHistory, useDiet, directSeq, providerActive, st, contextQuery, onDemandActive, reason, dietMeta, dietCursor, key } = turn;
  const onlyRelevant = onDemandActive && reason !== 'bootstrap';
  function relevantHistory(value, exempt = false) {
    return onlyRelevant && !exempt && value && !hasQueryRelevanceOverlap(value, contextQuery) ? '' : value;
  }
  const direct = Number(directSeq) > 0;
  // 只为可省略的旧条目准备短版，原文仍用于既有指纹去重，完整快照不参与此预算。
  const shortHistory = compactHistory && useDiet && direct ? {} : null;
  const topicIdentity = [];
  const crossIdentity = [];
  const reuse = reuseHistory(turn, cfg);
  const rawMemoryText = providerActive ? '' : formatMemoryV2(st, contextQuery, shortHistory, topicIdentity);
  const memoryText = relevantHistory(rawMemoryText);
  const shownMemory = memoryText && (shortHistory?.text ?? memoryText);
  const legacySig = historyDigest(topicIdentity, memoryText);
  const shownSig = shortHistory?.text != null ? 'short:' + legacySig : legacySig;
  const legacySkipped = Boolean(
    Number.isSafeInteger(directSeq) &&
    direct &&
    legacySig &&
    canReuseTopic(turn, topicIdentity.length > 0, reuse) &&
    (legacySig === dietCursor?.lastLegacySig || shownSig === dietCursor?.lastLegacySig),
  );
  if (dietMeta)
    Object.assign(dietMeta, {
      legacySig: legacySkipped ? dietCursor?.lastLegacySig : shownSig,
      legacySkipped,
    });
  const memoryLine = shownMemory && !legacySkipped ? `${shownMemory}\n\n` : '';
  const isOwnerMemorySession = typeof isOwnerPrivateSessionKey === 'function' ? Boolean(isOwnerPrivateSessionKey(key)) : Boolean(isOwnerQqSessionKey(key));
  const rawOwnerInterop = isOwnerMemorySession && typeof getOwnerInteropContext === 'function' ? getOwnerInteropContext() : null;
  const activeOwnerInterop = rawOwnerInterop && rawOwnerInterop.syncEnabled !== false ? rawOwnerInterop : null;
  const crossExplicit = !providerActive && isOwnerMemorySession && isPrivateSessionKey(key) && reason !== 'bootstrap' && explicitGroupQuestion(turn);
  // 仅旧版纯群上下文可放宽摘要裁剪。默认桥接与关联私聊仍遵循各自的按需过滤。
  const refreshGroups = crossExplicit && legacyGroupContext && !activeOwnerInterop;
  const rawCrossGroupLine = providerActive
    ? ''
    : buildWakeCrossSessionMemoryBlock({
        legacyGroupContext,
        identity: crossIdentity,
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
        resolveSessionRole,
        ownerContext,
        contextQuery,
        shortHistory: refreshGroups ? null : shortHistory,
      });
  const isProactiveOwnerWake = isOwnerMemorySession && /^(?:proactiveCheck|ownerMorningAlarm|ownerEventAlarm|ownerStartupCheck)/i.test(String(reason || ''));
  const crossGroupLine = relevantHistory(rawCrossGroupLine, isProactiveOwnerWake || refreshGroups);
  const sharedMemLine = providerActive
    ? ''
    : sharedMemory.buildPromptInjection({
        isOwnerSession: isOwnerMemorySession,
        isGroupSession: isGroupSessionKey(key),
        contextQuery,
        onlyRelevant,
      });
  const crossGroupSig = historyDigest(crossIdentity, crossGroupLine);
  return Object.assign(turn, { activeOwnerInterop, sharedMemLine, crossGroupLine, crossGroupSig, crossExplicit, reuse, memoryLine });
}
export function selectWakeMemories(services, turn) {
  const { sqliteMemory, consumeSpeculativeWakeBundleV2, cfg, hashDietTextSig, checkOwnerChat } = services;
  const {
    isFreshRotation,
    reason,
    key,
    scopedSt,
    providerActive,
    onDemandActive,
    st,
    contextQuery,
    activeRole,
    useDiet,
    precomputedFacts,
    activeOwnerInterop,
    dietMeta,
    promptProfile,
    effectiveMaskCtx,
    sharedMemLine,
    dietCursor,
  } = turn;
  if (isFreshRotation || reason === 'bootstrap') {
    sqliteMemory.clearRecentInjections?.(key);
  }
  const { lastIncomingMsg, recentHumanLines, speakerId, signature } = wakeSpeaker(scopedSt.recentMessages, providerActive ? [] : st.unread, turn.triggerSeq);
  const specBundle =
    !providerActive && !onDemandActive && !isFreshRotation && reason !== 'bootstrap'
      ? consumeSpeculativeWakeBundleV2(key, st, contextQuery, activeRole, Boolean(useDiet), Boolean(precomputedFacts), activeOwnerInterop, signature)
      : null;
  if (specBundle && dietMeta && typeof dietMeta === 'object') {
    dietMeta.speculativePrebuildHit = true;
    if (specBundle.confirmMemory) dietMeta.confirmMemory = specBundle.confirmMemory;
  }
  const sqliteMemText = providerActive
    ? ''
    : cfg.socialV2?.memoryV2?.enabled !== false
      ? specBundle && typeof specBundle.sqliteMemText === 'string'
        ? specBundle.sqliteMemText
        : sqliteMemory.buildPromptInjection({
            scope: key,
            query: contextQuery,
            speakerId,
            ownerInterop: activeOwnerInterop,
            maxChars: Number(cfg.socialV2?.memoryV2?.injectMaxChars) || 680,
            linkedGroups: cfg.socialV2?.memoryV2?.linkedGroups || [],
            recordTrace: true,
            precomputedFacts,
            delivery: dietMeta,
            recentContext: recentHumanLines,
            promptProfile,
            suppressRecentRepeats: Boolean((useDiet || onDemandActive) && cfg.socialV2?.memoryV2?.suppressRecentRepeats !== false),
          })
      : '';
  const selectMemoryLines = () => {
    const sqliteMemLine = sqliteMemText ? `${sqliteMemText}\n\n` : '';
    const providerMemText = providerActive ? buildProviderMemoryBlock(effectiveMaskCtx) : '';
    const providerMemLine = providerMemText ? `${providerMemText}\n\n` : '';
    const sqliteMemSig = hashDietTextSig(sqliteMemLine);
    const sharedMemSig = hashDietTextSig(sharedMemLine);
    const sqliteSkipped = Boolean(
      useDiet && sqliteMemSig && dietCursor && dietCursor?.lastSqliteMemSig === sqliteMemSig && (Number(dietCursor?.sqliteSkipStreak) || 0) < 3,
    );
    const sharedSkipped = Boolean(
      useDiet && sharedMemSig && dietCursor && dietCursor?.lastSharedMemSig === sharedMemSig && (Number(dietCursor?.sharedSkipStreak) || 0) < 3,
    );
    if (dietMeta && typeof dietMeta === 'object') {
      dietMeta.sqliteMemSig = sqliteMemSig;
      dietMeta.sharedMemSig = sharedMemSig;
      dietMeta.sqliteSkipped = sqliteSkipped;
      dietMeta.sharedSkipped = sharedSkipped;
    }
    const interactionHint =
      !providerActive &&
      cfg.socialV2?.memoryV2?.enabled !== false &&
      lastIncomingMsg &&
      scopedSt.unread?.some((m) => m.seq === lastIncomingMsg.seq && !m.isSelf) &&
      !['proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm', 'timeout', 'replyCheck'].includes(reason)
        ? sqliteMemory.privateInteractionHint?.(key, lastIncomingMsg) ||
          ((checkOwnerChat(key) || isGroupSessionKey(key)) && sqliteMemory.growth?.hint(key, lastIncomingMsg.plain, Date.now(), lastIncomingMsg.time))
        : '';
    const effSqliteMemLine = (sqliteSkipped ? '' : sqliteMemLine) + (interactionHint ? `【本次相处提示】${interactionHint}\n\n` : '');
    const effSharedMemLine = sharedSkipped ? '' : sharedMemLine;
    return Object.assign(turn, {
      specBundle,
      recentHumanLines,
      lastIncomingMsg,
      providerMemLine,
      effSharedMemLine,
      effSqliteMemLine,
      sqliteMemText,
    });
  };
  return selectMemoryLines();
}
export function describeWakeStatus(services, turn) {
  const {
    cfg,
    checkOwnerChat,
    ensureOwnerProactiveState,
    getOwnerProactiveSchedule,
    companionState,
    agyDailySchedule,
    groupStyleManager,
    formatInitialPromptV2,
    buildCarryoverDigestV2,
    buildTimeSenseLine,
  } = services;
  const {
    st,
    lastMsg,
    directText,
    lastMsgUnfinished,
    thinShellActive,
    key,
    reason,
    intentSniff,
    contextQuery,
    providerActive,
    isFreshRotation,
    scopedSt,
    snapshotRecent,
    useDiet,
    onDemandActive,
  } = turn;
  const lastAiMin = st.lastAiReplyAt ? Math.max(0, Math.round((Date.now() - Number(st.lastAiReplyAt)) / 60000)) : null;
  const statusBits = [`未读 ${(st.unread || []).length} 条`];
  if (lastMsg && !directText) {
    const lastAgo = describeAge(lastMsg.time, Date.now());
    statusBits.push(
      `最近一条来自 ${sanitizeUntrustedText(lastMsg.sender || '未知')}${lastAgo ? `（${lastAgo} 前）` : ''}：${truncateText(sanitizeUntrustedText(String(lastMsg.text || lastMsg.plain || '')), 30)}`,
    );
  }
  if (lastMsgUnfinished) statusBits.push('对方可能没说完');
  if (lastAiMin != null) statusBits.push(`你上次发言 ${lastAiMin} 分钟前`);
  const statusLine = thinShellActive ? '' : `【此刻状态】${statusBits.join('；')}\n\n`;
  const isLifeDetailQuery =
    !isGroupSessionKey(key) ||
    reason === 'bootstrap' ||
    reason === 'proactiveCheck' ||
    Boolean(intentSniff?.needsImageGen) ||
    /(?:在干嘛|干啥|忙啥|做什么|在哪|去哪|穿什么|穿搭|衣服|日程|安排|计划|几点|睡了|醒了|心情|状态|累不累|困不困|自拍|照片|昨天|明天|周末)/i.test(contextQuery);
  const useCompactLife = cfg.socialV2?.fastPath?.compactGroupLifePrompt !== false && !isLifeDetailQuery;
  const isOwnerPrivTurn = checkOwnerChat(key);
  const ownerOpForCirc = isOwnerPrivTurn ? ensureOwnerProactiveState(st) : null;
  const ownerCircContext = isOwnerPrivTurn
    ? {
        sleepWindow: deriveOwnerSleepWindow(getOwnerProactiveSchedule()),
        isSleeping: Boolean(ownerOpForCirc?.isSleeping && reason !== 'ownerMorningAlarm'),
        lastWokeUpAt: reason === 'ownerMorningAlarm' ? Date.now() : Number(ownerOpForCirc?.lastWokeUpAt) || 0,
      }
    : null;
  const companionText = providerActive
    ? ''
    : companionState.buildPromptLine(
        undefined,
        ownerCircContext ? { compact: useCompactLife, circadianContext: ownerCircContext } : { compact: useCompactLife },
      );
  const companionLine = companionText ? `${companionText}\n\n` : '';
  const scheduleMeta = {};
  const scheduleText = providerActive ? '' : agyDailySchedule.buildPromptInjection(key, undefined, { compact: useCompactLife, scheduleMeta });
  const scheduleLine = scheduleText ? `${scheduleText}\n\n` : '';
  const groupStyleText = isGroupSessionKey(key) ? groupStyleManager.buildPromptInjection(key) : '';
  const describeGroupActivity = () => {
    const groupStyleLine = groupStyleText ? `${groupStyleText}\n\n` : '';
    const wc = st.wakeConfig || {};
    const wcTr = wc.triggers || {};
    const wcMode = wc.mode === 'active' ? '活跃' : '潜水';
    const wcTime = wc.infinite
      ? '无限'
      : wc.sleepUntil && Number.isFinite(Date.parse(String(wc.sleepUntil)))
        ? `有限至 ${new Date(wc.sleepUntil).toLocaleString()}`
        : '未设时间';
    const wcTriggers = [];
    if (wcTr.atMention) wcTriggers.push('@');
    if (wcTr.nameMention) wcTriggers.push('名字');
    if (Array.isArray(wcTr.keywords) && wcTr.keywords.length) wcTriggers.push('关键词');
    if (wcTr.question) wcTriggers.push('提问');
    if (wcTr.poke) wcTriggers.push('拍一拍');
    if (Array.isArray(wcTr.speakerIds) && wcTr.speakerIds.length) wcTriggers.push(`指定成员(${wcTr.speakerIds.length}:${wcTr.speakerIds.join(',')})`);
    if (wcTr.anyMessage) wcTriggers.push('任意消息');
    if (Number(wcTr.probability) > 0) wcTriggers.push(`概率${wcTr.probability}`);
    const wakeLine = `【当前唤醒】${wcMode}，${wcTime}${wcTriggers.length ? `；触发：${wcTriggers.join('/')}` : ''}\n\n`;
    const initialPromptText = !providerActive && (reason === 'bootstrap' || isFreshRotation) ? formatInitialPromptV2(key) : '';
    const initialPromptLine = initialPromptText ? `${initialPromptText}\n\n` : '';
    const effCgForKey = resolveEffectiveContextGuard(cfg.agy?.contextGuard, key);
    const carryoverLine = isFreshRotation ? buildCarryoverDigestV2(scopedSt, effCgForKey.carryoverMessages ?? 14, snapshotRecent) : '';
    const skipLegacyTimeSense = checkOwnerChat(key) && (reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm');
    const timeSenseLine = skipLegacyTimeSense
      ? ''
      : buildTimeSenseLine(scopedSt, thinShellActive ? { thinShell: true } : useDiet || onDemandActive ? { compact: true } : undefined);
    return Object.assign(turn, {
      wakeLine,
      companionLine,
      scheduleLine,
      scheduleKey: scheduleMeta.slotText || scheduleLine,
      groupStyleLine,
      isLifeDetailQuery,
      initialPromptLine,
      carryoverLine,
      statusLine,
      timeSenseLine,
      ownerCircContext,
    });
  };
  return describeGroupActivity();
}
export function createWakeRequest(
  key,
  reason,
  {
    rotatedReason = '',
    auditSections = null,
    precomputedFacts = null,
    dietActive = false,
    compactHistory = false,
    dietCursor = null,
    dietMeta = null,
    maxPromptChars = Infinity,
    directSeq = null,
    triggerSeq = 0,
    snapshotRecent = [],
    episodeLine = '',
    providerScopeContext = null,
  } = {},
) {
  return {
    key,
    triggerSeq,
    providerScopeContext,
    episodeLine,
    rotatedReason,
    dietActive,
    reason,
    compactHistory,
    directSeq,
    dietMeta,
    dietCursor,
    precomputedFacts,
    snapshotRecent,
    maxPromptChars,
    auditSections,
  };
}
export function resolveReplyPolicy(services, turn) {
  const { cfg, replyTimingV2, checkOwnerChat, v2ToolEnabled, isCliProcessIdentityBound, canonicalV2Key, hostLookupUsedKeys, activeTurnReadOnlyLeases } =
    services;
  const { providerActive, intentSniff, key, scopedSt, st, stickerGate, ttsSpontaneous, unreadImgIds, reason, imagegenAllowedForSession } = turn;
  const lazyToolHintLine = providerActive ? '' : intentSniff.compactLazyHint || '';
  const preSleepEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key);
  const preSleepMs = Math.max(0, Number(cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
  const lastMsg = [...(Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])].reverse().find((m) => m && !m.isSelf);
  const lastMsgUnfinished = Boolean(lastMsg && looksLikeUnfinished(String(lastMsg.tail || lastMsg.plain || lastMsg.text || '')));
  const replyTiming = replyTimingV2(st);
  const stickerStepDesc = stickerGate.allowed
    ? '与可选 `stickerId`，1 次调用同步完成「发文字 + 配表情 + 标已读收尾」'
    : '，1 次调用同步完成「发文字 + 标已读收尾」（本轮不附带表情包）';
  const fastTagEnabled = cfg.socialV2?.fastPath?.enabled !== false;
  const fastStickerAttrDesc = stickerGate.allowed ? ' sticker="可选表情ID"' : '';
  const turnRoPolicy = resolveTurnReadOnlyPolicy({
    isGroup: isGroupSessionKey(key),
    isOwnerSession: checkOwnerChat(key),
    fastPathEnabled: fastTagEnabled,
    preSleepWaitEnabled: preSleepEnabled,
    scopedReadOnlyMcp: cfg.socialV2?.fastPath?.scopedReadOnlyMcp ?? 'auto',
    allowSpontaneousVoice: ttsSpontaneous,
    intentSniff: {
      ...intentSniff,
      needsStickerOp: Boolean(intentSniff.needsStickerOp || unreadImgIds.length > 0),
    },
  });
  const waitToolCallable = Boolean(
    v2ToolEnabled('waitMessages') &&
    !turnRoPolicy.enforceTextReadOnly &&
    (isCliProcessIdentityBound() ||
      isExternalChatBackendMode(cfg.agy?.backendMode || cfg.agy?.mode) ||
      cfg.socialV2?.fastPath?.clientLsSlimMcp === false ||
      cfg.socialV2?.wake?.preSleepWaitEnabled === true),
  );
  const allowReplyWaitNow = Boolean(waitToolCallable && replyTiming.remainingQuietMs > 2000 && (preSleepEnabled || lastMsgUnfinished));
  const replyLine = allowReplyWaitNow
    ? `【首回复节奏】对方话似乎没说完，如需等对方补完可调 qq_wait_for_messages(purpose="reply", quietMs=${replyTiming.quietMs})；若意思已清楚请直接处理。\n\n`
    : lastMsgUnfinished
      ? '【首回复节奏】对方上一句可能未完全说完，宿主已完成唤醒前防抢话合并等待；若语意已够请直接回应，若确需对方补充可自然简短追问并一步收尾。\n\n'
      : '【首回复节奏】无需等待，请直接处理消息并一步收尾！\n\n';
  {
    const canonLeaseKey = canonicalV2Key(key) || key;
    hostLookupUsedKeys.delete(canonLeaseKey);
    const imgTask =
      reason !== 'bootstrap' || intentSniff?.imageGenUserIds?.length > 0
        ? syncWakeImageTaskLease({
            key: canonLeaseKey,
            intentSniff,
            imagegenAllowed: imagegenAllowedForSession,
            conversationId: st?.lastConversationId || '',
            triggerUserId: st?.lastWakeOwnerCtx?.triggerUserId || '',
          })
        : null;
    if (st)
      st._activeImageTask = imgTask
        ? {
            taskId: imgTask.id,
            requesterUserIds: [...imgTask.requesterSet],
            expiresAt: imgTask.expiresAt,
          }
        : null;
    const scopedMcpMode = cfg.socialV2?.fastPath?.scopedReadOnlyMcp ?? 'auto';
    const shouldPersistTurnLease = Boolean(
      turnRoPolicy.enforceTextReadOnly ||
      turnRoPolicy.enforceActionGate ||
      imgTask ||
      (scopedMcpMode !== false && isGroupSessionKey(key)),
    );
    if (shouldPersistTurnLease) {
      activeTurnReadOnlyLeases.set(canonLeaseKey, {
        ...turnRoPolicy,
        ...(imgTask ? { imageTaskId: imgTask.id, imageGenUserIds: [...imgTask.requesterSet] } : {}),
        expiresAt: Date.now() + computeTurnReadOnlyLeaseMs(cfg),
      });
    } else {
      activeTurnReadOnlyLeases.delete(canonLeaseKey);
    }
  }
  return Object.assign(turn, {
    preSleepMs,
    fastTagEnabled,
    preSleepEnabled,
    allowReplyWaitNow,
    turnRoPolicy,
    fastStickerAttrDesc,
    stickerStepDesc,
    lastMsg,
    lastMsgUnfinished,
    lazyToolHintLine,
    replyLine,
  });
}
export function composeSleepGuidance(turn) {
  const {
    preSleepMs,
    fastTagEnabled,
    preSleepEnabled,
    directSeq,
    allowReplyWaitNow,
    hasNativeSearchWeb,
    turnRoPolicy,
    fastStickerAttrDesc,
    stickerStepDesc,
    thinShellActive,
    stickerGate,
  } = turn;
  const preSleepDurationLabel = preSleepMs < 60000 ? `${Math.max(1, Math.round(preSleepMs / 1000))} 秒` : `${Math.round((preSleepMs / 60000) * 10) / 10} 分钟`;
  const directText = fastTagEnabled && !preSleepEnabled && Number.isSafeInteger(directSeq) && Number(directSeq) > 0;
  const waitForbidClause = allowReplyWaitNow
    ? '除上方首回复 `purpose="reply"` 短静默防抢话外，严禁在收尾阶段调用 `qq_wait_for_messages` 长等待蹲守'
    : '**严禁调用 `qq_wait_for_messages` 蹲守**';
  const lookupGuideDirect = hasNativeSearchWeb
    ? '查旧账/群黑话可用 <lookup type="memory|history|wiki|slang" query="关键词"/>；不懂的网络新梗/实时词优先直接调内置 search_web（短词加双引号，勿拼入自身名字）查准后同轮输出标签'
    : '需要查旧账或不懂的新梗/实时词可用 <lookup type="memory|history|wiki|slang|web" query="关键词"/>';
  const lookupGuideRo = hasNativeSearchWeb
    ? '查过往聊天/记忆/群黑话可单轮输出 `<lookup type="memory|history|wiki|slang" query="关键词"/>` 由宿主代查，遇到看不懂的网络新梗/谐音/实时信息**优先直接调内置只读 `search_web`**（短词加双引号如 `"老吴" 是什么梗 表情包 二次元`，勿拼入自身名字）查准后同轮直出 `<cat-reply>`'
    : '遇到过往聊天/记忆或看不懂的新梗/黑话/实时信息，立即单轮输出 `<lookup type="memory|history|wiki|slang|web" query="关键词"/>` 由宿主只读/联网代查';
  const lookupGuideFast = hasNativeSearchWeb
    ? '查旧账/群黑话可输出 `<lookup type="memory|history|slang" query="关键词"/>`；不懂的网络新梗/实时词优先直接调内置 `search_web` 查准后同轮输出 `<cat-reply>`'
    : '需查旧账或不懂的新梗/实时词可输出 `<lookup type="memory|history|slang|web" query="关键词"/>`';
  const stdPreSleepLine = directText
    ? `【文字回复】普通对话直接输出一组标签，由宿主代发并标读。${lookupGuideDirect}。已用工具发送或标读后仅输出「。」。\n\n`
    : preSleepEnabled
      ? `【沉睡前强制等待】这是决定潜水收尾时的步骤，不是首回复的前置条件。除非对方明确说“不聊了/晚安/下了/拜拜”等结束语，否则每次设置潜水/下一次唤醒前，必须先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成一次沉睡前观察；回复前 purpose="reply" 的短静默不能代替这次完整观察。若 ${preSleepDurationLabel}内没人说话，返回 preSleepWaitSatisfied=true，可以设置下一次唤醒并沉睡；若期间有人发新消息，先查看返回的 newMessages——判断不需要你参与就可以直接沉睡，若你选择参与回复，则下次想睡时需要重新等待观察窗口。\n\n`
      : fastTagEnabled && turnRoPolicy.enforceTextReadOnly
        ? `【零写工具极速安全协议】本轮为群聊只读安全回合（已按最小权限锁定 qq_send_message 等发消息写工具）：① 发言必须**单轮直出** \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc} reply="可选引用messageId">短句1||短句2</cat-reply>\`（单条直接写正文，多条用 \`||\` 分隔）由宿主代发；② 决定潜水直出 \`<cat-silent seq="快照readThroughSeq"/>\`；③ ${lookupGuideRo}（严禁长考硬猜、调用 \`qq_wait_for_messages\` 蹲守或输出行动总结）！\n\n`
        : fastTagEnabled
          ? `【一步极速省流协议】① 无需看图/查旧账等工具时，强烈优先**零工具单轮直出** \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc} reply="可选引用messageId">短句1||短句2</cat-reply>\`（单条直接写正文，多条用 \`||\` 分隔）或静默潜水 \`<cat-silent seq="快照readThroughSeq"/>\`（${lookupGuideFast}），省去工具往返秒回！② 若已调用工具或需高级参数，也可在 \`qq_send_message\` 中传入 \`throughSeq\`${stickerStepDesc}，或调 \`qq_mark_read(throughSeq)\` 结束（${waitForbidClause}，且调过发送工具后**严禁再输出 \`<cat-reply>\` 或行动总结**）！\n\n`
          : `【一步极速省流协议】① 发言时必须在 \`qq_send_message\` 中直接传入 \`throughSeq\`（取下方快照的 \`readThroughSeq\`）${stickerStepDesc}，严禁发完后再单独调 \`qq_mark_read\`！② 决定不发言潜水时，直接调 1 次 \`qq_mark_read(throughSeq)\` 即可结束回合（${waitForbidClause}）！③ 工具收尾完成后立即停止输出，**严禁在普通文本中输出任何行动总结或状态汇报**！\n\n`;
  const preSleepLine = thinShellActive
    ? buildThinShellProtocolBlock({
        fastTagEnabled,
        enforceTextReadOnly: Boolean(turnRoPolicy.enforceTextReadOnly),
        stickerAllowed: Boolean(stickerGate.allowed),
        hasNativeSearchWeb,
        preSleepEnabled,
        preSleepLine: stdPreSleepLine,
      })
    : stdPreSleepLine;
  return Object.assign(turn, { directText, preSleepLine });
}
