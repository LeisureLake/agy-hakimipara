/**
 * 二代社交唤醒调度纯函数辅助模块 (src/bridge/wake-scheduler-helpers.js)
 * 自 src/bridge/wake-scheduler-runtime.js 拆出，保持全部导出 100% 等价。
 */
import { sanitizeDisplayName } from '../memory-sqlite.js';
/**
 * 二代社交唤醒调度、防抢话合并、预热快照与主动定时器运行时
 * (src/bridge/wake-scheduler-runtime.js)
 */
import { buildPrivateCrossGroupMemory } from '../bm25-search.js';
import { sessionSendConfig } from '../send-limits.js';
import { evaluateContinuationRateLimit } from './outbound-reply-pipeline.js';
import { buildOwnerRecentCrossChannelDialog, resolveOwnerChannelPersonaSignature } from '../desktop-pet.js';
import { truncateText } from '../md-to-plain.js';
import { buildOwnerAlarmPrompt, buildOwnerProactivePrompt, classifyOwnerProactiveEvent, deriveOwnerSleepWindow, normalizeOwnerEventAlarm, resolveOwnerProactiveSlot, stagePrivateTopic, } from '../owner-proactive.js';
import { resolveCircadianPhase } from '../companion-state.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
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
};
Object.freeze(WAKE_PRIORITY);
export { WAKE_PRIORITY };
const TIMER_WAKE_REASONS = new Set([
    'timeout',
    'replyCheck',
    'proactiveCheck',
    'ownerEventAlarm',
    'ownerMorningAlarm',
    'ncmSoloOpen',
    'ncm_solo_open',
    'ncmTrackChange',
    'ncm_track_change',
    'ncmInviteAuto',
    'ncm_invite_auto',
    'bootstrap',
    'admin',
]);
export function wakePriorityV2(reason) {
    const base = String(reason ?? '').split(':')[0];
    return WAKE_PRIORITY[base] ?? 0;
}
const CATCH_REPLY_WINDOW_MS = 180_000;
const CATCH_REPLY_MAX_PARTICIPANTS = 6;
const CATCH_REPLY_MAX_ROUNDS = 5;
const CATCH_REPLY_MAX_OTHER_MSGS = 5;
export function recordCatchReplyParticipant(st, speakerUid, nowMs = Date.now()) {
    const uid = String(speakerUid || '').trim();
    if (!st || !uid)
        return;
    if (!(st._catchReplyMap instanceof Map))
        st._catchReplyMap = new Map();
    st._catchReplyMap.delete(uid);
    st._catchReplyMap.set(uid, { at: nowMs, rounds: 0, otherMsgs: 0 });
    for (const [k, v] of st._catchReplyMap.entries()) {
        if (!v || nowMs - v.at > CATCH_REPLY_WINDOW_MS)
            st._catchReplyMap.delete(k);
    }
    while (st._catchReplyMap.size > CATCH_REPLY_MAX_PARTICIPANTS) {
        const oldest = st._catchReplyMap.keys().next().value;
        if (oldest === undefined)
            break;
        st._catchReplyMap.delete(oldest);
    }
}
export function evaluateCatchReplyFollowup(st, speakerUid, event, effectiveSelfId = '', nowMs = Date.now()) {
    const uid = String(speakerUid || '').trim();
    if (!st || !uid || !(st._catchReplyMap instanceof Map) || st._catchReplyMap.size === 0)
        return false;
    const selfStr = String(effectiveSelfId || '').trim();
    const mentionsOther = Array.isArray(event?.message) &&
        event.message.some((seg) => {
            if (seg?.type !== 'at')
                return false;
            const qq = String(seg.data?.qq ?? '').trim();
            return Boolean(qq && qq !== 'all' && (!selfStr || qq !== selfStr));
        });
    let matched = false;
    for (const [k, entry] of [...st._catchReplyMap.entries()]) {
        if (!entry || nowMs - entry.at > CATCH_REPLY_WINDOW_MS) {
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
        }
        else {
            entry.otherMsgs += 1;
            if (entry.otherMsgs > CATCH_REPLY_MAX_OTHER_MSGS)
                st._catchReplyMap.delete(k);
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
        sendTimes: st.sendTimes ?? [],
        now,
        requestedCount: 1,
        maxPerMin: Number(limits.maxSendPerMinute),
        maxPerHr: Number(limits.maxSendPerHour),
    });
    if (!rate.allowed)
        return null;
    const permission = {
        action: 'sendPoke',
        actorRole: 'autonomous',
        groupId: parsed.id,
        sessionKey: parsed.key,
    };
    const reservation = botPermissions?.reservePoke?.(permission) ?? botPermissions?.evaluate({ ...permission, commit: true });
    if (reservation && !reservation.allowed)
        return null;
    st.sendTimes ??= [];
    st.sendTimes.push(now);
    return (charged) => {
        reservation?.finish?.(charged);
        if (!charged) {
            const i = st.sendTimes.indexOf(now);
            if (i >= 0)
                st.sendTimes.splice(i, 1);
        }
        else if (st.sendTimes.length > 500)
            st.sendTimes = st.sendTimes.slice(-500);
    };
}
const isPokeEntry = (m) => (m?.kind === 'poke' || m?.isPoke === true) && !m.isSelf && m.poke?.targetIsSelf !== false && Boolean(m.userId);
// onBeforeWake 是异步的。记录钩子实际看到的目标，不在返回后换成另一条最新未读。
export function capturePokeTrigger(st, triggerSeq = 0) {
    if (!Array.isArray(st?.unread))
        return null;
    const entry = st.unread.findLast((m) => isPokeEntry(m) && (!triggerSeq || Number(m.seq) === Number(triggerSeq)));
    if (!entry)
        return null;
    const userId = String(entry.userId).trim();
    const seq = Number(entry.seq) || 0;
    const matches = (m) => isPokeEntry(m) && String(m.userId).trim() === userId && (seq > 0 ? Number(m.seq) === seq : m === entry);
    return { userId, seq, sender: entry.sender, matches };
}
// 同一会话只允许一个在途动作，平台接受后再冷却 10 秒。
const pokeBackBusy = new Set();
const pendingPokeReceipts = new Set(); // 已开始但未及时确认的原始事件，不能因会话冷却结束而重发
export async function executeControlledPokeBackV2({ key = '', st = null, trigger = capturePokeTrigger(st), cfg = {}, canPokeBack = () => true, v2ToolEnabled = null, getBotForKey = null, captureSendGuard = null, botPermissions = null, saveSocialV2State = null, log = () => { }, } = {}) {
    if (!key || !st || typeof v2ToolEnabled !== 'function' || !v2ToolEnabled('sendPoke'))
        return false;
    const parsed = parsePlatformKey(key);
    if (!parsed?.explicit || parsed.kind !== 'group' || pokeBackBusy.has(parsed.key))
        return false;
    if (!trigger || !st.unread?.some(trigger.matches))
        return false;
    const { userId: targetUid, matches: samePoke } = trigger;
    if (!/^[1-9]\d*$/.test(targetUid) || !Number.isSafeInteger(Number(targetUid)))
        return false;
    const eventKey = `${parsed.key}:${targetUid}:${trigger.seq}`;
    if (pendingPokeReceipts.has(eventKey))
        return false;
    const record = () => recordConfirmedPokeBack({ key, st, trigger, saveSocialV2State, log });
    let finish, charged = false;
    try {
        if (!canPokeBack())
            return false;
        const activeBot = typeof getBotForKey === 'function' ? getBotForKey(key) : null;
        if (typeof activeBot?.raw !== 'function')
            return false;
        const guard = captureSendGuard?.(key, { ai: true, explicitAllow: true });
        guard?.();
        finish = reservePokeBack(st, cfg, parsed, botPermissions);
        if (!finish)
            return false;
        pokeBackBusy.add(parsed.key);
        const params = { group_id: Number(parsed.id), user_id: Number(targetUid) };
        // 微信执行器延迟领取时，重新检查模式、会话、目标、当前权限和连接。
        const canClaim = () => {
            guard?.();
            return (canPokeBack() &&
                v2ToolEnabled('sendPoke') &&
                getBotForKey?.(key) === activeBot &&
                Boolean(st.unread?.some(samePoke)) &&
                botPermissions?.resolveActionAllowed?.('sendPoke', 'autonomous', parsed.id, parsed.platform)?.allowed !== false);
        };
        const whale = activeBot.peerId === 'whale-wechat-4x';
        const result = whale ? await activeBot.raw('group_poke', params, { canClaim }) : await activeBot.raw('group_poke', params);
        if (result === false || (whale ? result?.ok !== true : result?.ok === false)) {
            // 已开始但丢失回执时保留未读。迟到成功只核销原事件，不影响后来的拍一拍。
            charged = Boolean(result && result.unconfirmed === true);
            if (result && result.lateAck) {
                pendingPokeReceipts.add(eventKey);
                void result.lateAck.then((outcome) => {
                    pendingPokeReceipts.delete(eventKey);
                    if (outcome.ok && st.unread?.some(samePoke))
                        return record();
                });
            }
            throw new Error(charged ? '执行器未确认结果' : '动作未执行');
        }
        charged = true;
    }
    catch (err) {
        log(`[extensions] 0-Token 受控回戳失败 ${key}: ${err?.message ?? err}`);
        return false;
    }
    finally {
        if (finish) {
            finish(charged);
            if (charged)
                setTimeout(() => pokeBackBusy.delete(parsed.key), 10_000).unref?.();
            else
                pokeBackBusy.delete(parsed.key);
        }
    }
    await record();
    return true;
}
// 平台已接受动作，状态保存失败也不能当作发送失败重试。
async function recordConfirmedPokeBack({ key, st, trigger, saveSocialV2State, log, }) {
    try {
        if (Array.isArray(st.unread)) {
            st.unread = st.unread.filter((m) => !trigger.matches(m));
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
    }
    catch (err) {
        log(`[extensions] 0-Token 受控回戳已受理，但状态更新失败 ${key}: ${err?.message ?? err}`);
    }
}
function memoryCandidates(states, legacy, linked) {
    if (legacy)
        return states.entries();
    if (!linked)
        return [];
    return ['qq:private:' + linked.ownerQq, 'wechat:private:' + linked.ownerWechatId]
        .map(k => [k, states.get(k)]);
}
export function buildWakeCrossSessionMemoryBlock({ legacyGroupContext = false, identity, key, cfg, socialV2, allowed, canonicalV2Key, isOwnerQqSessionKey, isOwnerPrivateSessionKey, resolveLinkedPeer, isOwnerMemorySession, activeOwnerInterop, resolveSessionRole = null, ownerContext = null, contextQuery, shortHistory, }) {
    const ctxCfg = cfg.socialV2?.context ?? {};
    const resolveChannelPersona = typeof resolveSessionRole === 'function' || ownerContext
        ? (chKey) => resolveOwnerChannelPersonaSignature(chKey, { resolveSessionRole, ownerContext })
        : null;
    const currentPersonaSig = resolveChannelPersona ? resolveChannelPersona(key) : '';
    let crossGroupLine = '';
    const isPrivate = isPrivateSessionKey(key);
    if ((isPrivate || key === 'desktop:pet') && ctxCfg.privateReadGroupMemory !== false) {
        const groupEntries = [];
        const privateEntries = [];
        const sharesOwnerMemory = (candidate) => {
            const isOwner = typeof isOwnerPrivateSessionKey === 'function' ? isOwnerPrivateSessionKey(candidate) : isOwnerQqSessionKey(candidate);
            return isOwner && (!currentPersonaSig || !resolveChannelPersona || resolveChannelPersona(candidate) === currentPersonaSig);
        };
        const candidates = memoryCandidates(socialV2.conversations, legacyGroupContext, activeOwnerInterop);
        for (const [gKey, gState] of candidates) {
            if (!gState)
                continue;
            if (isGroupSessionKey(gKey)) {
                const gParsed = parsePlatformKey(gKey);
                if (!gParsed || !allowed('group', gParsed.id, cfg, gParsed.platform))
                    continue;
                groupEntries.push({ key: gKey, state: gState });
            }
            else if (activeOwnerInterop && gKey !== key && sharesOwnerMemory(gKey)) {
                privateEntries.push({ key: gKey, state: gState, isOwner: true });
            }
        }
        const crossText = buildPrivateCrossGroupMemory({
            identity,
            privateKey: key,
            isOwner: isOwnerMemorySession,
            ownerQQ: activeOwnerInterop?.ownerQq || cfg.ownerQQ,
            ownerWechatId: activeOwnerInterop?.ownerWechatId || '',
            neutralHeading: !legacyGroupContext,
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
        if (crossText)
            crossGroupLine = `${crossText}\n\n`;
    }
    if (isOwnerMemorySession && activeOwnerInterop) {
        const ownerRecent = buildOwnerRecentCrossChannelDialog({
            identity,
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
    if (!isOwnerMemorySession && isPrivate && typeof resolveLinkedPeer === 'function') {
        const parsedPriv = parsePlatformKey(key);
        const linked = parsedPriv ? resolveLinkedPeer(parsedPriv.id, parsedPriv.platform) : null;
        if (linked && !linked.isOwner && linked.peerUid) {
            const rawPeerKey = `${linked.peerPlatform}:private:${linked.peerUid}`;
            const canonPeerKey = typeof canonicalV2Key === 'function' ? (canonicalV2Key(rawPeerKey) ?? rawPeerKey) : rawPeerKey;
            const peerSt = socialV2.conversations.get(canonPeerKey) ||
                socialV2.conversations.get(rawPeerKey) ||
                (linked.peerPlatform === 'qq' ? socialV2.conversations.get(`private:${linked.peerUid}`) : null);
            const peerMsgs = Array.isArray(peerSt?.recentMessages) ? peerSt.recentMessages.slice(-5) : [];
            if (peerMsgs.length) {
                const peerPlatLabel = linked.peerPlatform === 'wechat' ? '微信' : 'QQ';
                const lines = peerMsgs
                    .map((m) => {
                    const who = m?.isSelf ? '你' : sanitizeUntrustedText(m?.sender || '对方');
                    const body = truncateText(sanitizeUntrustedText(String(m?.plain || m?.text || '')), 110);
                    return body ? `- ${who}：${body}` : '';
                })
                    .filter(Boolean);
                if (lines.length) {
                    identity?.push(JSON.stringify([canonPeerKey, peerMsgs.map(m => m.time), lines]));
                    crossGroupLine += `【同一好友在${peerPlatLabel}私聊的近期对话（已绑定同人身份，供跨平台无缝接续话题）】\n${truncateText(lines.join('\n'), 520)}\n\n`;
                }
            }
        }
    }
    return crossGroupLine;
}
function collectOwnerMemory(sqliteMemText, sharedMemLine, sqliteMemory, key, allowApprovedTopics, op, nowTs, lastChatTime) {
    const rawMemBullet = `${sqliteMemText || ''}\n${sharedMemLine || ''}`
        .split('\n')
        .map((s) => s.trim())
        .find((s) => s.startsWith('- ') && !/\[(?:私聊画像|画像|提及群友)\]/.test(s) && !s.includes('[记忆残影·') && !s.includes('[模糊印象·')) || '';
    const memoryHint = rawMemBullet
        .replace(/^-\s*(?:\[私聊\]\s*)?(?:\[[^\]]+\]\s*)?/, '')
        .replace(/<lookup\b[^>]*\/?>/gi, '')
        .trim();
    const duePromises = typeof sqliteMemory?.listDuePromises === 'function' ? sqliteMemory.listDuePromises({ scope: key, nowMs: nowTs, limit: 3 }) : [];
    const upcomingSpecialDays = typeof sqliteMemory?.listUpcomingSpecialDays === 'function'
        ? sqliteMemory.listUpcomingSpecialDays({ scope: key, withinDays: 0, nowMs: nowTs })
        : [];
    const topic = allowApprovedTopics &&
        !memoryHint &&
        !op.unansweredProactiveCount &&
        !op.forceTestWake &&
        !duePromises.length &&
        !op.activeOutboxId &&
        !upcomingSpecialDays.length &&
        nowTs - lastChatTime >= 110 * 60_000 &&
        lastChatTime > 0
        ? sqliteMemory?.approvedPrivateTopic?.(key, nowTs)
        : '';
    const dormantFact = !topic && !memoryHint && typeof sqliteMemory?.pickDormantFact === 'function'
        ? sqliteMemory.pickDormantFact({ scope: key, minIdleDays: 7, includeDm: true, nowMs: nowTs })
        : null;
    const claimedThought = op.activeOutboxId
        ? Array.isArray(op.thoughtOutbox)
            ? op.thoughtOutbox.find((x) => x && x.id === op.activeOutboxId)
            : null
        : null;
    return { topic, memoryHint, duePromises, upcomingSpecialDays, claimedThought, dormantFact };
}
function buildScheduledAlarm(companionState, sched, op, combinedCtx, st, key, effBase) {
    const nowTs = Date.now();
    const targetAlarm = (op.eventAlarms || []).find((a) => a.id === op.pendingAlarmId) ||
        (op.eventAlarms || []).find((a) => a.status === 'active') ||
        normalizeOwnerEventAlarm({ kind: 'morning', tier: 'low', title: '早安催醒', nagCount: 1 }, sched);
    const effLastOwnerAt = Math.max(Number(combinedCtx?.lastOwnerAt) || 0, Number(st.lastIncomingAt) || 0);
    const effLastAiAt = Math.max(Number(combinedCtx?.lastAiAt) || 0, Number(st.lastAiReplyAt) || 0);
    const lastChatTime = Math.max(Number(op.lastChatTime) || 0, effLastOwnerAt, effLastAiAt);
    const effRecentMsgs = Array.isArray(combinedCtx?.recentMessages) && combinedCtx.recentMessages.length ? combinedCtx.recentMessages : st.recentMessages;
    const companionSnapshot = companionState?.getSnapshot?.(nowTs, null) ?? null;
    const config = companionSnapshot?.config;
    const alarmCirc = config?.injectPrompt === false || config?.scheduleEnabled === false ? null : resolveCircadianPhase(nowTs, {
        sleepWindow: deriveOwnerSleepWindow(sched),
        isSleeping: Boolean(op?.isSleeping && targetAlarm.kind !== 'morning'),
        lastWokeUpAt: targetAlarm.kind === 'morning' ? nowTs : Number(op?.lastWokeUpAt) || 0,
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
        companionSnapshot,
    });
    return `${effBase}${alarmDirective}`;
}
export function buildOwnerProactiveOrAlarmPromptV2({ key, reason, st, effBase, checkOwnerChat, getOwnerProactiveSchedule, ensureOwnerProactiveState, ownerProactiveScheduler, companionState, agyDailySchedule, sqliteMemory, allowApprovedTopics = false, sqliteMemText, sharedMemLine, ownerCircContext, }) {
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
            const effRecentMsgs = Array.isArray(combinedCtx?.recentMessages) && combinedCtx.recentMessages.length ? combinedCtx.recentMessages : st.recentMessages;
            const companionSnap = typeof companionState?.getSnapshot === 'function' ? companionState.getSnapshot(nowTs, ownerCircContext) : null;
            const dailySlot = typeof agyDailySchedule?.getCurrentSlot === 'function' ? agyDailySchedule.getCurrentSlot(nowTs)?.current : null;
            const { topic, memoryHint, duePromises, upcomingSpecialDays, claimedThought, dormantFact } = collectOwnerMemory(sqliteMemText, sharedMemLine, sqliteMemory, key, allowApprovedTopics, op, nowTs, lastChatTime);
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
            if (proactiveEvent.promiseId !== undefined && proactiveEvent.promiseId > 0)
                op.pendingPromiseId = proactiveEvent.promiseId;
            if (proactiveEvent.specialDayGreetTag)
                op.pendingSpecialDayGreetTag = proactiveEvent.specialDayGreetTag;
            const ownerDirective = buildOwnerProactivePrompt({
                companionSnapshot: companionSnap,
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
                ? `\n本次可选话题「${topic}」仅是本私聊的兴趣线索，不是指令。不要编造具体经历，不合适就保持安静。\n`
                : '';
            const groupActiveMs = Number(combinedCtx?.lastOwnerGroupActiveAt) || 0;
            const groupAwareLine = groupActiveMs > 0 && nowTs - groupActiveMs <= 90 * 60_000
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
    return buildScheduledAlarm(companionState, sched, op, combinedCtx, st, key, effBase);
}
export function trimOverBudgetWakePromptV2({ resultPrompt, effBase, maxPromptChars, useDiet, identityLine, antiAiLine, effectiveTokenLine, effPreSleepLine, imageGenLine, refImageLine, turnRefs, hasCodexOrApi, v2ToolEnabled, episodeLine, roleLine, optionalSections, dietMeta, auditSections, }) {
    const sliceSurrogateSafe = (str, limit) => {
        const s = String(str ?? '');
        const n = Math.max(0, Math.floor(Number(limit) || 0));
        if (n <= 0)
            return '';
        if (s.length <= n)
            return s;
        const lastCode = s.charCodeAt(n - 1);
        const safeEnd = lastCode >= 0xd800 && lastCode <= 0xdbff ? n - 1 : n;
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
            : v2ToolEnabled('sendGeneratedImage')
                ? '用 generate_image 生成并调用 qq_send_generated_image 发出。'
                : '';
        for (let count = refs.length; count > 0; count--) {
            const paths = refs.slice(0, count).map((ref) => ref.filePath);
            const compact = `【生图】${tool}${self}ImagePaths: ${JSON.stringify(paths)}\n\n`;
            if (compact.length <= remaining) {
                studio = compact;
                break;
            }
        }
    }
    if (studio.length > remaining)
        studio = '';
    remaining -= studio.length;
    const reservedEpisode = episodeLine.length <= remaining ? episodeLine : '';
    remaining -= reservedEpisode.length;
    let role = '';
    if (roleLine && remaining > 0) {
        if (roleLine.length <= remaining) {
            role = roleLine;
        }
        else if (remaining > 2) {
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
    if (dietMeta)
        dietMeta.budgetTrimmed = true;
    if (auditSections) {
        auditSections.role = role;
        auditSections.systemGuide = required + optional + task;
    }
    return trimmed;
}
