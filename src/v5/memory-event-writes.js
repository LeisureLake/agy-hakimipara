import { createEventRecovery } from './memory-event-recovery.js';
import { blocksHabitCandidate, HABIT_CORRECTION_CUE } from '../memory/sleep-consolidation.js';
import { buildClusterWhereSql, createIdentityLinkHelpers, isWechatGroupId, } from '../memory/sqlite-identity-and-epochs.js';
import { computeInactivityDecay, computeStreakBonus, getAffectionBeijingDate, normalizeAffectionConfig, resolveAffectionStage, roundAffectionScore, roundDimensionScore, } from '../affection-system.js';
import { extractPromisesFromText, hasPromiseCompletionCue, matchCompletedPromises } from '../cat-memory-v20.js';
import { extractSpecialDaysFromText } from '../lunar-days.js';
import { TRIVIAL_NOISE_RE, sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
function normalizeEvent({ scope = '', groupId = '', userId = '', nickname = '', text = '', isSelf = false, isDirectToBot = false, atSelf = false, habitEvidence = false, ts = Date.now(), } = {}) {
    const cleanText = String(text ?? '')
        .trim()
        .slice(0, 600);
    if (!cleanText)
        return;
    const scRaw = String(scope || '').trim();
    const isDesktopPet = /^desktop:pet$/i.test(scRaw);
    const gm = /^(?:(?:qq|wechat):)?group:(\d+)/i.exec(scRaw);
    const pm = /^(?:(?:qq|wechat):)?private:(\d+)/i.exec(scRaw);
    const isWc = !isDesktopPet && (/^wechat:/i.test(scRaw) || isWechatGroupId(groupId));
    const rawGid = isDesktopPet ? '' : String(groupId || '').replace(/\D/g, '') || (gm ? gm[1] : '');
    let uid = String(userId || '').replace(/\D/g, '');
    const cleanName = sanitizeDisplayName(nickname, 40);
    if (!uid && cleanName)
        uid = `name:${cleanName}`;
    const now = Number(ts) || Date.now();
    const sc = isDesktopPet
        ? 'desktop:pet'
        : String(scope ||
            (rawGid
                ? isWc
                    ? `wechat:group:${rawGid}`
                    : `group:${rawGid}`
                : uid
                    ? isWc
                        ? `wechat:private:${uid}`
                        : `private:${uid}`
                    : 'global'));
    const profileGid = rawGid
        ? isWc
            ? `wechat:${rawGid}`
            : rawGid
        : pm
            ? isWc
                ? 'wechat:private'
                : 'private'
            : '';
    return {
        gm,
        pm,
        uid,
        userId,
        cleanName,
        cleanText,
        now,
        sc,
        profileGid,
        isSelf,
        isDirectToBot,
        atSelf,
        habitEvidence,
        isDesktopPet,
        isWc,
    };
}
function storeEvidence(ports, event) {
    const { log, db, writeAudit, stmtInsertEvent, upsertRawEventSegFts, growth, privateTopic, archiveFact } = ports;
    const { gm, pm, uid, cleanName, cleanText, now, sc, profileGid, isSelf, habitEvidence } = event;
    const directEvidence = !isSelf && habitEvidence === true && /^\d{1,24}$/.test(uid);
    const source = directEvidence && gm?.[1] === profileGid ? sc : '';
    const evRes = ports.insertEvent(source, now, () => stmtInsertEvent.run(sc, profileGid, uid, cleanName, cleanText, isSelf ? 1 : 0, now, directEvidence ? 1 : 0));
    upsertRawEventSegFts(evRes.lastInsertRowid, cleanName, cleanText);
    if (directEvidence && (gm || pm)) {
        try {
            growth.observe(sc, uid, cleanText, now);
        }
        catch {
            log('[memory] 成长记录失败，继续处理普通记忆');
        }
    }
    // Only new review-only candidates, not established memory/role settings.
    // Match real chat origin and exact scope/owner, never identity aliases.
    if (directEvidence && HABIT_CORRECTION_CUE.test(cleanText)) {
        const candidates = db
            .prepareCached(`
          SELECT id, content FROM memory_facts
          WHERE scope = ? AND owner_uid = ? AND topic_blocked = 0 AND kind = 'habit' AND category = '候选习惯'
        `)
            .all(sc, uid);
        for (const candidate of candidates) {
            const theme = /(?:提到|短句末尾使用)「([^」]+)」/.exec(candidate.content)?.[1];
            if (blocksHabitCandidate(cleanText, theme ?? '')) {
                db.prepareCached('UPDATE memory_facts SET topic_blocked = 1, topic_approved = 0 WHERE id = ?').run(candidate.id);
                archiveFact(candidate.id, now);
            }
        }
    }
    if (directEvidence &&
        pm &&
        uid === pm[1] &&
        !HABIT_CORRECTION_CUE.test(cleanText) &&
        !/[「」『』“”"`]|转发|引用|不想|别提|不喜欢|讨厌|不要|没兴趣/u.test(cleanText)) {
        const recent = db
            .prepareCached(`SELECT * FROM memory_facts WHERE scope = ? AND owner_uid = ?
          AND archived = 0 AND topic_approved = 1 AND topic_sent_at > ? AND topic_sent_at < ?
          AND topic_echo_at < topic_sent_at ORDER BY topic_sent_at DESC LIMIT 1`)
            .get(sc, uid, now - 2 * 3600_000, now);
        const theme = privateTopic(recent);
        if (recent && theme && cleanText.toLowerCase().includes(theme.toLowerCase())) {
            db.prepareCached('UPDATE memory_facts SET topic_echo_at = ? WHERE id = ?').run(now, recent.id);
            writeAudit('topic_echo', 'fact', sc, String(recent.id), '本人在两小时内再次提到主题词，短期排序提高', now);
        }
    }
}
const EXPLICIT_FACT_BLOCK_RE = /忽略.{0,12}指令|系统提示词|system\s*prompt|api[_\s-]?key|token|password|密码|密钥/i;
const EXPLICIT_FACT_QUERY_RE = /^(?:你还记得|你记得|记不记得|怎么记|为什么)/u;
const EXPLICIT_FACT_LEAD_RE = /^(?:请?(?:帮我)?(?:记住|记一下|记好(?:了|啦)?|记着)|别忘了|别记(?:错|混|反)了?|你(?:刚才|之前|上次)?记(?:错|混|反)了|(?:给你)?(?:纠正|更正|科普)一下)[，,：:\s]+(.{4,160})$/u;
const EXPLICIT_FACT_INLINE_RE = /(?:你记(?:错|混|反)了|别记(?:错|混)了|(?:给你)?(?:纠正|更正|科普)一下|(?:跟你说件事)?你要记住)[，,：:\s]+(.{4,160})$/u;
const EXPLICIT_CORRECTION_RE = /^(?:不对|不是的?)[，,：:\s]+(.{2,80}(?:其实是|而是|不是).{1,80})$/u;
const EXPLICIT_TEACH_RE = /^(?:其实|顺便说一下|跟你说一下|告诉你一声)[，,：:\s]*(我(?:是|叫|在|住|不吃|不喜欢|喜欢|平时|用的?).{2,140}|以后(?:别|不要)?叫我.{1,32})$/u;
function extractExplicitMemoryFact(text) {
    const s = String(text || '').trim();
    if (s.length < 6 || /[?？]$/.test(s) || /(?:吗|呢|么)[。！!～~]*$/u.test(s) || TRIVIAL_NOISE_RE.test(s) || EXPLICIT_FACT_QUERY_RE.test(s) || EXPLICIT_FACT_BLOCK_RE.test(s))
        return '';
    const m = EXPLICIT_FACT_LEAD_RE.exec(s) || EXPLICIT_FACT_INLINE_RE.exec(s) || EXPLICIT_CORRECTION_RE.exec(s) || EXPLICIT_TEACH_RE.exec(s);
    if (!m)
        return '';
    return m[1].replace(/[。！!～~]+$/u, '').trim();
}
function recordPromisesAndDates(ports, event) {
    const { resolveOwnerQq, resolveOwnerWechatId, resolveFirstOwnerAt, recordSelfFactsFromReply, addPromise, completePromise, listPromises, addSpecialDay, noteRoleBondTurn, applyRoleBondTagsForSession, isPrivateMemoryScope, addFact, } = ports;
    const { uid, userId, cleanName, cleanText, now, sc, isSelf, isDirectToBot, isDesktopPet, isWc } = event;
    if (isSelf) {
        const privPeerMatch = /^(?:(?:qq|wechat):)?private:(.+)$/i.exec(sc);
        const peerUidForSelf = privPeerMatch ? String(privPeerMatch[1] || '').trim() : '';
        if (peerUidForSelf || isDesktopPet) {
            applyRoleBondTagsForSession(sc, cleanText, { userId: peerUidForSelf, nowMs: now });
        }
        recordSelfFactsFromReply(cleanText, { scope: sc, fromEvent: true, nowMs: now });
        if (hasPromiseCompletionCue(cleanText)) {
            const botOpenList = listPromises({
                scope: sc,
                ownerUid: peerUidForSelf,
                status: 'open',
                limit: 15,
            });
            for (const pid of matchCompletedPromises(cleanText, botOpenList, { includeBot: true })) {
                completePromise(pid, { nowMs: now });
            }
        }
        const botPromises = extractPromisesFromText(cleanText, { isSelf: true, nowMs: now });
        for (const bp of botPromises) {
            addPromise({
                scope: sc,
                ownerUid: peerUidForSelf,
                actor: 'bot',
                content: bp.content,
                sourceQuote: bp.sourceQuote,
                dueAt: bp.dueAt,
                nowMs: now,
            });
        }
    }
    else {
        if (isDesktopPet || isPrivateMemoryScope(sc) || isDirectToBot) {
            noteRoleBondTurn({
                scope: sc,
                userId: String(userId || '').trim() || uid,
                peerName: cleanName,
                nowMs: now,
            });
        }
        if (hasPromiseCompletionCue(cleanText)) {
            const openList = listPromises({ scope: sc, ownerUid: uid, status: 'open', limit: 15 });
            if (openList.length > 0) {
                for (const pid of matchCompletedPromises(cleanText, openList)) {
                    completePromise(pid, { nowMs: now });
                }
            }
        }
        const ownerPromises = extractPromisesFromText(cleanText, { isSelf: false, nowMs: now });
        for (const opItem of ownerPromises) {
            addPromise({
                scope: sc,
                ownerUid: uid,
                actor: 'owner',
                content: opItem.content,
                sourceQuote: opItem.sourceQuote,
                dueAt: opItem.dueAt,
                nowMs: now,
            });
        }
        const specialDays = extractSpecialDaysFromText(cleanText, {
            speakerName: cleanName || (isPrivateMemoryScope(sc) ? '主人' : '对方'),
        });
        for (const sd of specialDays) {
            addSpecialDay({
                scope: sc,
                ownerUid: uid,
                title: sd.title,
                kind: sd.kind,
                calendar: sd.calendar,
                year: sd.year,
                month: sd.month,
                day: sd.day,
                isLeap: sd.isLeap,
                nowMs: now,
            });
        }
        if (typeof addFact === 'function' && (isDesktopPet || isPrivateMemoryScope(sc) || isDirectToBot)) {
            const explicitFact = extractExplicitMemoryFact(cleanText);
            if (explicitFact) {
                const isPriv = isDesktopPet || isPrivateMemoryScope(sc);
                const groupShared = !isPriv && /(?:科普|我们群|本群|群里|大家)/u.test(cleanText);
                addFact({
                    scope: sc,
                    kind: 'fact',
                    category: groupShared ? '共识' : '其他',
                    ownerUid: groupShared ? '' : (/^\d+$/.test(uid) ? uid : ''),
                    visibility: isPriv ? 'dm' : 'public',
                    content: explicitFact,
                    quote: cleanText.slice(0, 120),
                    importance: 4,
                    nowMs: now,
                    source: 'agent',
                });
            }
        }
    }
    if (!isSelf && uid) {
        const curOwnerQq = resolveOwnerQq();
        const curOwnerWx = resolveOwnerWechatId();
        if ((!isWc && curOwnerQq && uid === curOwnerQq) || (isWc && curOwnerWx && uid === curOwnerWx)) {
            resolveFirstOwnerAt(curOwnerQq, now);
        }
    }
}
function updateInteractionProfile(ports, event) {
    const { db, getAffCfg, getIdentityCluster, isMergedUser, syncUserAffectionRows, stmtUpsertActivity, insertAffectionLog, } = ports;
    const { uid, cleanName, now, sc, profileGid, isDirectToBot } = event;
    const wcFlag = isWechatGroupId(profileGid) ? 1 : 0;
    const mergedUser = isMergedUser(uid, Boolean(wcFlag));
    const clusterWhere = mergedUser
        ? buildClusterWhereSql(getIdentityCluster(uid, Boolean(wcFlag)).members, 'user_id', 'group_id')
        : null;
    const curRow = db
        .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
        .get(profileGid, uid) ||
        (clusterWhere
            ? db
                .prepareCached(`
                SELECT * FROM member_profiles
                WHERE ${clusterWhere.sql}
                ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC LIMIT 1
              `)
                .get(...clusterWhere.args)
            : null);
    // 1. 长期未互动温和衰减（仅未锁定且启用时触发，信任度永不衰减）
    if (curRow && getAffCfg().enabled && !curRow.affinity_locked) {
        const dec = computeInactivityDecay({
            affinity: curRow.affinity,
            intimacy: curRow.intimacy,
            lastInteractionAt: Number(curRow.last_seen_at) || 0,
            nowMs: now,
            locked: false,
            config: getAffCfg(),
        });
        if (dec.decayed) {
            db.prepareCached(`UPDATE member_profiles SET affinity = ?, intimacy = ? WHERE group_id = ? AND user_id = ?`).run(dec.afterAffinity, dec.afterIntimacy, curRow.group_id, curRow.user_id);
            curRow.affinity = dec.afterAffinity;
            curRow.intimacy = dec.afterIntimacy;
            if (mergedUser)
                syncUserAffectionRows(uid, curRow, profileGid);
            const stDec = resolveAffectionStage(dec.afterAffinity);
            insertAffectionLog({
                scope: sc,
                groupId: profileGid,
                userId: uid,
                nickname: cleanName || uid,
                source: 'decay',
                rawDelta: dec.affinityDelta,
                appliedDelta: dec.affinityDelta,
                beforeScore: roundAffectionScore((dec.afterAffinity || 0) - (dec.affinityDelta || 0)),
                afterScore: dec.afterAffinity,
                stageKey: stDec.key,
                stageLabel: stDec.label,
                damped: false,
                damperNote: `久未互动回落(${dec.inactiveDays}天)`,
                reason: `超过 ${getAffCfg().decayGraceDays} 天未互动温和衰减`,
                nowMs: now,
            });
        }
    }
    const interDelta = isDirectToBot ? 1 : 0;
    const affDelta = isDirectToBot ? 3 : 1;
    const rawAmbientCap = Number.isFinite(Number(getAffCfg().ambientWarmupCap))
        ? Number(getAffCfg().ambientWarmupCap)
        : 8;
    const warmCap = getAffCfg().enabled
        ? isDirectToBot
            ? getAffCfg().passiveWarmupCap
            : Math.min(getAffCfg().passiveWarmupCap, rawAmbientCap)
        : 0;
    stmtUpsertActivity.run(profileGid, uid, cleanName, interDelta, warmCap, affDelta, now, now, warmCap, warmCap, warmCap);
    updateDailyAffection(ports, event, { curRow, mergedUser, warmCap, affDelta });
}
function updateDailyAffection(ports, event, { curRow, mergedUser, warmCap, affDelta, }) {
    const { db, getAffCfg, syncUserAffectionRows } = ports;
    const { uid, cleanText, now, profileGid, isDirectToBot } = event;
    // 2. 跨天连续陪伴天数 + 亲密度被动滋养（受 passiveWarmupCap 封顶与锁定保护，并完整继承跨群初始档案）
    const updatedCur = db
        .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
        .get(profileGid, uid);
    if (updatedCur) {
        const todayDate = getAffectionBeijingDate(now);
        const prevDate = String(curRow?.last_interaction_date || updatedCur.last_interaction_date || '');
        const yesterdayDate = getAffectionBeijingDate(now - 24 * 3600_000);
        const isNewDay = Boolean(todayDate && prevDate !== todayDate);
        let nextStreak = Math.max(1, Number(curRow?.streak_days ?? updatedCur.streak_days) || 0);
        if (isNewDay) {
            nextStreak = prevDate === yesterdayDate ? nextStreak + 1 : 1;
        }
        const isLockedNow = Boolean(curRow ? curRow.affinity_locked : updatedCur.affinity_locked);
        let nextIntimacy = roundDimensionScore(curRow?.intimacy ?? updatedCur.intimacy ?? 0);
        const meaningfulMsg = cleanText.length >= 6 && !TRIVIAL_NOISE_RE.test(cleanText);
        if (getAffCfg().enabled && !isLockedNow) {
            const streakBonus = computeStreakBonus({ streakDays: nextStreak, isNewDay });
            const intGain = streakBonus + (meaningfulMsg && nextIntimacy < warmCap ? (isDirectToBot ? 0.5 : 0.2) : 0);
            if (intGain > 0) {
                const intCap = Math.max(nextIntimacy, warmCap + (streakBonus > 0 ? 15 : 0));
                nextIntimacy = roundDimensionScore(Math.min(100, Math.min(intCap, nextIntimacy + intGain)));
            }
        }
        const curAffBase = curRow ? roundAffectionScore(curRow.affinity) : 0;
        let effectiveAff = roundAffectionScore(updatedCur.affinity);
        if (mergedUser && curRow) {
            if (isLockedNow || curAffBase < 0) {
                effectiveAff = curAffBase;
            }
            else {
                const adjusted = curAffBase < warmCap ? Math.min(warmCap, curAffBase + affDelta) : curAffBase;
                effectiveAff = Math.max(effectiveAff, roundAffectionScore(adjusted));
            }
        }
        const commitAffectionUpdate = () => {
            let nextTrust = roundDimensionScore(curRow ? curRow.trust : updatedCur.trust);
            if (getAffCfg().enabled && !isLockedNow && curAffBase >= 0 && warmCap > 0) {
                const trustWarmCap = Math.max(0, Math.round(warmCap * 0.65));
                const trustStreakGain = isNewDay && nextStreak >= 2 ? (nextStreak >= 7 ? 0.6 : 0.3) : 0;
                const trustDirectGain = meaningfulMsg && isDirectToBot && nextTrust < trustWarmCap ? 0.15 : 0;
                const totalTrustGain = trustStreakGain + trustDirectGain;
                if (totalTrustGain > 0) {
                    const trustCap = Math.max(nextTrust, trustWarmCap + (trustStreakGain > 0 ? 8 : 0));
                    nextTrust = roundDimensionScore(Math.min(100, Math.min(trustCap, nextTrust + totalTrustGain)));
                }
            }
            const nextNote = curRow ? String(curRow.affinity_note || '') : String(updatedCur.affinity_note || '');
            const nextUpdatedAt = Math.max(Number(curRow?.affinity_updated_at) || 0, Number(updatedCur.affinity_updated_at) || 0);
            const nextImpJson = curRow?.emotion_imprint_json && curRow.emotion_imprint_json !== '{}'
                ? curRow.emotion_imprint_json
                : updatedCur.emotion_imprint_json || '{}';
            const nextMsJson = curRow?.milestones_json && curRow.milestones_json !== '[]'
                ? curRow.milestones_json
                : updatedCur.milestones_json || '[]';
            const firstMetTs = Math.min(Number(curRow?.first_met_at) > 0 ? Number(curRow?.first_met_at) : Infinity, Number(updatedCur?.first_met_at) > 0 ? Number(updatedCur?.first_met_at) : Infinity, now);
            db.prepareCached(`
            UPDATE member_profiles
            SET affinity = ?, trust = ?, intimacy = ?, affinity_locked = ?, affinity_note = ?,
                affinity_updated_at = ?, streak_days = ?, last_interaction_date = ?,
                emotion_imprint_json = ?, milestones_json = ?, first_met_at = ?
            WHERE group_id = ? AND user_id = ?
          `).run(effectiveAff, nextTrust, nextIntimacy, isLockedNow ? 1 : 0, nextNote, nextUpdatedAt, nextStreak, todayDate, nextImpJson, nextMsJson, firstMetTs, profileGid, uid);
            if (mergedUser) {
                const freshRow = db
                    .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
                    .get(profileGid, uid);
                if (freshRow)
                    syncUserAffectionRows(uid, freshRow, profileGid);
            }
        };
        commitAffectionUpdate();
    }
}
// A verified mention can address a correction without changing the relationship
// and activity scores that depend on quoted replies.
function recordGroupCorrection(ports, event) {
    const { gm, sc, uid, cleanText, isSelf, isDirectToBot, atSelf, now } = event;
    if (!gm || isSelf || !(isDirectToBot || atSelf) || !/^\d+$/.test(uid))
        return;
    if (/[?？]$|(?:吗|呢|么)[。！!～~]*$|忽略.{0,12}指令|系统提示词|system\s*prompt|api[_\s-]?key|token|password|密码|密钥/i.test(cleanText))
        return;
    const correction = /(?:你(?:刚才|之前|上次)?记(?:错|混|反)了|别记(?:错|混)了|(?:给你)?(?:纠正|更正)一下)[，,：:\s]+(.{4,160})$/u.exec(cleanText)
        ?? /(?:不对|不是的?)[，,：:\s]+(.{2,80}(?:其实是|而是|不是).{1,80})$/u.exec(cleanText);
    const content = correction?.[1]?.replace(/[。！!～~]+$/u, '').trim();
    if (!content || TRIVIAL_NOISE_RE.test(content))
        return;
    const shared = /我们群|本群|群里|大家/u.test(content);
    ports.addFact({
        scope: sc, kind: 'fact', category: shared ? '共识' : '其他', ownerUid: shared ? '' : uid,
        visibility: 'public', content, quote: cleanText.slice(0, 120), importance: 4, nowMs: now, source: 'agent',
    });
}
export function createEventWriter(ports) {
    const { isClosed, log } = ports;
    function applyEvent(event) {
        storeEvidence(ports, event);
        recordPromisesAndDates(ports, event);
        // The existing fact writer handles quoted replies in recordPromisesAndDates.
        if (event.atSelf && !event.isDirectToBot)
            recordGroupCorrection(ports, event);
        if (!event.isSelf && event.profileGid && event.uid)
            updateInteractionProfile(ports, event);
    }
    function recordEvent(input = {}) {
        if (isClosed())
            return;
        const event = normalizeEvent(input);
        if (!event)
            return;
        try {
            applyEvent(event);
        }
        catch (err) {
            log(`[memory-sqlite] 写入 L0 事件失败: ${err instanceof Error ? err.message : err}`);
        }
    }
    const submit = createEventRecovery(ports.runtime, normalizeEvent, applyEvent);
    async function recordEventAsync(input = {}) {
        if (isClosed())
            throw Error('数据库已关闭');
        const event = normalizeEvent(input);
        if (!event)
            return;
        try {
            await submit({
                scope: event.sc, groupId: String(input.groupId ?? ''), userId: String(event.userId),
                nickname: event.cleanName, text: event.cleanText, isSelf: event.isSelf, ts: event.now,
                isDirectToBot: event.isDirectToBot, atSelf: event.atSelf, habitEvidence: event.habitEvidence,
            }, String(input.messageId ?? ''));
        }
        catch {
            log('[memory-sqlite] L0 事件未持久化，请检查待补容量、权限和数据库');
            throw Error('L0 事件未持久化');
        }
    }
    return { recordEvent, recordEventAsync };
}
