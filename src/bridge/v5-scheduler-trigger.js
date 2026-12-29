import { sanitizeDisplayName } from '../memory-sqlite.js';
import { evaluateGroupRhythmGuardrails, evaluateGroupSmartChime, isInNightQuietHours } from '../group-enhancements.js';
import { computeDynamicGroupCadence } from '../group-intelligence.js';
import { evaluateQuotaBrake } from '../v5/quota-brake.js';
import { isDirectedWakeReason, recordCatchReplyParticipant, evaluateCatchReplyFollowup } from './wake-scheduler-helpers.js';
import {} from '../v5/scheduler-contracts.js';
function buildMatchers(tr, activeNicks, lowerPlain) {
    const matchNameMention = () => Boolean(tr.nameMention && activeNicks.length > 0 && activeNicks.some((nick) => lowerPlain.includes('@' + nick) || lowerPlain.includes(nick)));
    const matchKeyword = () => {
        if (!Array.isArray(tr.keywords) || !tr.keywords.length)
            return '';
        for (const kw of tr.keywords) {
            const kwStr = String(kw ?? '').toLowerCase();
            if (!kwStr)
                continue;
            if (/^[a-z0-9]+$/.test(kwStr) && kwStr.length <= 4) {
                if (new RegExp(`\\b${kwStr}\\b`, 'i').test(lowerPlain))
                    return `keyword:${kw}`;
            }
            else if (lowerPlain.includes(kwStr)) {
                return `keyword:${kw}`;
            }
        }
        return '';
    };
    return { matchNameMention, matchKeyword };
}
function chimeChance(ports, key, st, tr, plainContent, nowMs, isOwnerSpeaker, sessionOv, scCfg, hasSmartChime) {
    const { cfg, confirmedSlangListV2, saveSocialV2State } = ports;
    const cadence = computeDynamicGroupCadence(st.recentMessages, nowMs);
    if (hasSmartChime && scCfg) {
        const ecoZeroed = (sessionOv?.preset === 'eco' || cfg.socialV2?.activePreset === 'eco') && Number(tr.probability) <= 0;
        const slangTerms = typeof confirmedSlangListV2 === 'function'
            ? confirmedSlangListV2(key, { query: '', limit: 200 })
                .map((e) => e?.content)
                .filter(Boolean)
            : [];
        const effScCfg = !ecoZeroed && scCfg?.dynamicCadence !== false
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
            keywords: tr.keywords ?? [],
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
    if (effProb > 0 && Math.random() < effProb)
        return 'probability';
    return null;
}
function createTriggerEvaluator(ports) {
    const { cfg, isGroupMutedNow, getSelfUserId, hasAtAllWithoutExplicitSelf, saveSocialV2State, log, resolveSessionWakeOverrideV2, getSelfNickCandidates, STATE_DIR = '', parsePlatformKey, isOwnerUser, isDirectedAtAi, } = ports;
    function evaluateWakeTriggerV2(key, st, event, kind, _textContent, plainContent, quoteTargetIsSelf) {
        if (kind === 'private')
            return 'private';
        if (isGroupMutedNow(key))
            return null;
        const liveSelfUid = typeof getSelfUserId === 'function' ? getSelfUserId() : '';
        const effectiveSelfId = String(event?.self_id ?? liveSelfUid ?? '');
        if (hasAtAllWithoutExplicitSelf(event?.message, effectiveSelfId))
            return null;
        const explicitAtSelf = Array.isArray(event?.message) && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === effectiveSelfId);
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
            // prettier-ignore
            return (explicitAtSelf || quoteTargetIsSelf) ? 'atMention' : null;
        }
        const speakerUid = String(event?.user_id ?? event?.sender?.user_id ?? '');
        const tr = st.wakeConfig?.triggers ?? {};
        if (tr.atMention && (explicitAtSelf || quoteTargetIsSelf)) {
            recordCatchReplyParticipant(st, speakerUid);
            return 'atMention';
        }
        const scCfg = cfg.socialV2?.smartChime;
        const hasSmartChime = !!scCfg && typeof scCfg === 'object' && !Array.isArray(scCfg);
        const evaluateMessageTriggers = () => {
            const nowMs = Date.now();
            if (hasSmartChime && isInNightQuietHours(nowMs, scCfg))
                return null;
            const lowerPlain = String(plainContent ?? '').toLowerCase();
            const activeNicks = getSelfNickCandidates(key);
            const { matchNameMention, matchKeyword } = buildMatchers(tr, activeNicks, lowerPlain);
            const quotaBrakeState = evaluateQuotaBrake({
                stateDir: STATE_DIR || cfg?.stateDir || '',
                config: cfg?.socialV2?.wake?.quotaBrake ?? null,
                nowMs,
            });
            if (tr.anyMessage) {
                if (matchNameMention()) {
                    recordCatchReplyParticipant(st, speakerUid, nowMs);
                    return 'nameMention';
                }
                const kwReason = matchKeyword();
                if (kwReason)
                    return kwReason;
                if (quotaBrakeState.active)
                    return null;
                return 'anyMessage';
            }
            const parsedGrp = parsePlatformKey(key);
            const isOwnerSpeaker = typeof isOwnerUser === 'function'
                ? Boolean(isOwnerUser(speakerUid, parsedGrp?.platform || 'qq'))
                : cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' && speakerUid === String(cfg.ownerQQ).trim();
            const rhythmGuard = hasSmartChime
                ? evaluateGroupRhythmGuardrails({
                    st,
                    config: scCfg,
                    isOwner: isOwnerSpeaker,
                    isChimeAttempt: false,
                    now: nowMs,
                })
                : { allowed: true, blockedReason: null };
            if (rhythmGuard.blockedReason !== 'burst_cap') {
                if (matchNameMention()) {
                    recordCatchReplyParticipant(st, speakerUid, nowMs);
                    return 'nameMention';
                }
                if (evaluateCatchReplyFollowup(st, speakerUid, event, effectiveSelfId, nowMs))
                    return 'direct:followup';
            }
            if (!rhythmGuard.allowed)
                return null;
            const kwReason = matchKeyword();
            if (kwReason)
                return kwReason;
            if (tr.question && isDirectedAtAi(plainContent))
                return 'question';
            if (Array.isArray(tr.speakerIds) && speakerUid && tr.speakerIds.some((id) => String(id) === speakerUid)) {
                const senderLabel = sanitizeDisplayName(event?.sender?.card || event?.sender?.nickname) || speakerUid;
                return `speaker:${senderLabel}`;
            }
            if (quotaBrakeState.active)
                return null;
            return chimeChance(ports, key, st, tr, plainContent, nowMs, isOwnerSpeaker, sessionOv, scCfg, hasSmartChime);
        };
        return evaluateMessageTriggers();
    }
    return evaluateWakeTriggerV2;
}
export function createWakeTriggerAndDigestHelpers(ports) {
    const { ownerContext, resolveSessionRole, selfIdentityTextV2, getSocialV2State, buildV2TargetTokenHeader, cfg, isPrivateSessionKey, isOwnerPrivateSessionKey, checkOwnerChat, } = ports;
    const evaluateWakeTriggerV2 = createTriggerEvaluator(ports);
    function hashDietTextSig(str) {
        const s = String(str || '');
        if (!s)
            return '';
        let h = 2166136261;
        for (let i = 0; i < s.length; i += 1) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return `${s.length}:${(h >>> 0).toString(36)}`;
    }
    function buildWakeReminderPromptV2(key) {
        const maskCtx = ownerContext?.isTargetKey?.(key) ? ownerContext.getLatestContext(key) : null;
        const activeRole = maskCtx ? maskCtx.name : ownerContext?.isTargetKey?.(key) ? '' : resolveSessionRole(key);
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
        const maxPerHour = groupMaxHour > 0 ? groupMaxHour : Number(cfg.socialV2?.wake?.maxWakePerHour) || 0;
        const isPrivateWake = isPrivateSessionKey(key);
        const isOwnerDirectWake = isPrivateWake &&
            Boolean((typeof isOwnerPrivateSessionKey === 'function' && isOwnerPrivateSessionKey(key)) ||
                (typeof checkOwnerChat === 'function' && checkOwnerChat(key)));
        const isDirectWake = isPrivateWake || isDirectedWakeReason(reason) || /^(?:quote|bootstrap)\b/i.test(String(reason || ''));
        const directMinuteFloor = isOwnerDirectWake ? 6 : 5;
        const effMaxPerMinute = isDirectWake ? (maxPerMinute > 0 ? Math.max(maxPerMinute, directMinuteFloor) : 0) : maxPerMinute;
        const effMaxPerHour = isDirectWake ? (maxPerHour > 0 ? Math.max(maxPerHour * 3, 60) : 0) : maxPerHour;
        if (!(effMaxPerMinute > 0 || effMaxPerHour > 0))
            return { waitMs: 0, isDirectWake };
        let minuteCount = 0, hourCount = 0;
        let oldestMinuteAge = 0, oldestHourAge = 0;
        for (const t of st.wakeTimes || []) {
            const age = now - t;
            if (age < 3600000) {
                hourCount++;
                oldestHourAge = Math.max(oldestHourAge, age);
            }
            if (age < 60000) {
                minuteCount++;
                oldestMinuteAge = Math.max(oldestMinuteAge, age);
            }
        }
        const minuteRetry = effMaxPerMinute > 0 && minuteCount >= effMaxPerMinute ? 60500 - oldestMinuteAge : 0;
        const hourRetry = effMaxPerHour > 0 && hourCount >= effMaxPerHour ? 3600500 - oldestHourAge : 0;
        const retryAfterMs = Math.max(minuteRetry, hourRetry);
        const waitMs = retryAfterMs ? Math.min(60000, Math.max(1000, Math.round(retryAfterMs))) : 0;
        return { waitMs, isDirectWake };
    }
    return {
        evaluateWakeTriggerV2,
        hashDietTextSig,
        buildWakeReminderPromptV2,
        wakeRateLimitV2,
    };
}
