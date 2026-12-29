/**
 * 猫的记忆 — 群友立体画像与多维好感度关系引擎子模块 (src/memory/affection-and-profiles.js)
 *
 * 从 `src/memory-sqlite.js` 无环拆出，负责：
 * - L2 `member_profiles` 画像增删改查、跨平台身份簇合并与发言人目标消歧；
 * - 好感度变更流水 (`affection_logs`)、阻尼/防刷/情绪印记计算、阶段跃迁与总览聚合。
 */
import { AFFECTION_STAGES, computeAntiSpamMultiplier, computeDampedAffectionDelta, computeMoodMultiplier, getAffectionBeijingDate, resolveAffectionStage, resolveCompositeRelationshipProfile, roundAffectionScore, roundDimensionScore, } from '../affection-system.js';
import { createProfileRecords, createAffectionLog } from '../v5/affection-records.js';
export function createAffectionAndProfileMethods({ db, isClosed, getMoodState, getAffectionConfig, safeParseJsonArray, isPrivateProfileGroupId, isWechatGroupId, formatProfileScope, isMergedOwner, isMergedUser, createIdentitySnapshot, findIdentityLink, getIdentityCluster, buildClusterWhereSql, syncUserAffectionRows, markProfileDeleted = () => 0, writeAudit, }) {
    const ports = {
        db,
        isClosed,
        ...(getMoodState === undefined ? {} : { getMoodState }),
        getAffectionConfig,
        safeParseJsonArray,
        isPrivateProfileGroupId,
        isWechatGroupId,
        formatProfileScope,
        isMergedOwner,
        isMergedUser,
        createIdentitySnapshot,
        findIdentityLink,
        getIdentityCluster,
        buildClusterWhereSql,
        syncUserAffectionRows,
        markProfileDeleted,
        writeAudit,
    };
    const records = createProfileRecords(ports);
    const logs = createAffectionLog(ports);
    const services = { ...ports, ...records, ...logs };
    return {
        ...records,
        ...logs,
        setMemberAffection: createManualScore(services),
        applyAffectionDelta: createDeltaHandler(services),
        getAffectionOverview: createOverview(services),
    };
}
function manualBaseline({ db, isWechatGroupId, isMergedUser, buildClusterWhereSql, getIdentityCluster }, { gid, uid, cur }) {
    const wcFlag = isWechatGroupId(gid) ? 1 : 0;
    const mergedUser = isMergedUser(uid, Boolean(wcFlag));
    const cwSet = mergedUser
        ? buildClusterWhereSql(getIdentityCluster(uid, Boolean(wcFlag)).members, 'user_id', 'group_id')
        : null;
    const authCur = cur ||
        (cwSet
            ? db
                .prepareCached(`
          SELECT * FROM member_profiles
          WHERE ${cwSet.sql}
          ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC LIMIT 1
        `)
                .get(...cwSet.args)
            : null);
    return { wcFlag, mergedUser, authCur };
}
function createManualScore(services) {
    const { db, isClosed, resolveTargetMember, upsertProfile, syncUserAffectionRows, formatProfileScope, insertAffectionLog, writeAudit, isMergedOwner, } = services;
    /**
     * 管理员手动设置好感度分值与锁定状态（WebUI 专用，绕过自动阻尼，立即生效并记入审计账本）。
     */
    return function setMemberAffection({ groupId = '', userId = '', nickname = '', affinity = undefined, trust = undefined, intimacy = undefined, locked = undefined, note = undefined, clearImprint = false, reason = '控制台手动修改', nowMs = Date.now(), } = {}) {
        if (isClosed())
            return { ok: false, error: 'closed' };
        const target = resolveTargetMember({ groupId, userId, nickname });
        if (!target)
            return { ok: false, error: 'missing_target' };
        const { gid, uid } = target;
        const { wcFlag, mergedUser, authCur } = manualBaseline(services, target);
        const beforeScore = roundAffectionScore(authCur?.affinity ?? 0);
        const afterScore = affinity !== undefined && affinity !== null && affinity !== ''
            ? roundAffectionScore(affinity)
            : beforeScore;
        const afterTrust = trust !== undefined && trust !== null && trust !== ''
            ? roundDimensionScore(trust)
            : roundDimensionScore(authCur?.trust ?? 0);
        const afterIntimacy = intimacy !== undefined && intimacy !== null && intimacy !== ''
            ? roundDimensionScore(intimacy)
            : roundDimensionScore(authCur?.intimacy ?? 0);
        const nextLocked = locked !== undefined ? Boolean(locked) : Boolean(authCur?.affinity_locked);
        const nextNote = note !== undefined
            ? String(note || '')
                .trim()
                .slice(0, 120)
            : String(authCur?.affinity_note || '');
        upsertProfile({
            groupId: gid,
            userId: uid,
            nickname: target.nickname,
            affinity: afterScore,
            affinityLocked: nextLocked,
            affinityNote: nextNote,
            nowMs,
        });
        const nextImpJson = clearImprint ? '{}' : String(authCur?.emotion_imprint_json || '{}');
        const nextMsJson = String(authCur?.milestones_json || '[]');
        const nextStreak = Math.max(0, Number(authCur?.streak_days) || 0);
        const nextLastDate = String(authCur?.last_interaction_date || '');
        db.prepareCached(`
      UPDATE member_profiles
      SET trust = ?, intimacy = ?, emotion_imprint_json = ?, milestones_json = ?, streak_days = ?, last_interaction_date = ?
      WHERE group_id = ? AND user_id = ?
    `).run(afterTrust, afterIntimacy, nextImpJson, nextMsJson, nextStreak, nextLastDate, gid, uid);
        if (mergedUser) {
            const syncedRow = db
                .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
                .get(gid, uid);
            if (syncedRow)
                syncUserAffectionRows(uid, syncedRow, gid);
        }
        const stage = resolveAffectionStage(afterScore);
        const scope = formatProfileScope(gid, uid);
        const delta = Math.round((afterScore - beforeScore) * 10) / 10;
        const logSource = affinity !== undefined || trust !== undefined || intimacy !== undefined
            ? 'manual'
            : clearImprint
                ? 'manual'
                : nextLocked
                    ? 'lock'
                    : 'unlock';
        insertAffectionLog({
            scope,
            groupId: gid,
            userId: uid,
            nickname: target.nickname,
            source: logSource,
            rawDelta: delta,
            appliedDelta: delta,
            beforeScore,
            afterScore,
            stageKey: stage.key,
            stageLabel: stage.label,
            damped: false,
            damperNote: nextLocked
                ? '🔒条目已锁定'
                : locked === false
                    ? '🔓已解除锁定'
                    : clearImprint
                        ? '✨已清除情绪印记'
                        : '',
            reason: String(reason || (nextLocked ? '管理员锁定好感度' : '管理员手动设置')).slice(0, 120),
            nowMs,
        });
        writeAudit('affection_manual', 'profile', scope, uid, `手动设置 ${target.nickname}: 好感 ${beforeScore} -> ${afterScore}, 信任 ${afterTrust}, 亲密 ${afterIntimacy} [${stage.label}]${nextLocked ? ' 🔒锁定' : ''}`, nowMs);
        return {
            ok: true,
            groupId: gid,
            userId: uid,
            nickname: target.nickname,
            beforeScore,
            afterScore,
            trust: afterTrust,
            intimacy: afterIntimacy,
            appliedDelta: delta,
            locked: nextLocked,
            note: nextNote,
            stage,
            compositeProfile: resolveCompositeRelationshipProfile({
                affinity: afterScore,
                trust: afterTrust,
                intimacy: afterIntimacy,
            }),
            isOwnerMerged: isMergedOwner(uid, Boolean(wcFlag)),
            isAffectionMerged: mergedUser,
        };
    };
}
function readRelationship({ db, isWechatGroupId, isMergedUser, buildClusterWhereSql, getIdentityCluster }, { gid, uid, cur }) {
    const wcFlag = isWechatGroupId(gid) ? 1 : 0;
    const mergedUser = isMergedUser(uid, Boolean(wcFlag));
    const cwApply = buildClusterWhereSql(mergedUser ? getIdentityCluster(uid, Boolean(wcFlag)).members : [{ uid, wcFlag }], 'user_id', 'group_id');
    const authCur = cur ||
        (mergedUser
            ? db
                .prepareCached(`
          SELECT * FROM member_profiles
          WHERE ${cwApply.sql}
          ORDER BY affinity_locked DESC, affinity DESC, updated_at DESC, rowid ASC LIMIT 1
        `)
                .get(...cwApply.args)
            : null);
    const curScore = roundAffectionScore(authCur?.affinity ?? 0);
    const curTrust = roundDimensionScore(authCur?.trust ?? 0);
    const curIntimacy = roundDimensionScore(authCur?.intimacy ?? 0);
    const curStage = resolveAffectionStage(curScore);
    return { wcFlag, mergedUser, cwApply, authCur, curScore, curTrust, curIntimacy, curStage };
}
function calculateDelta({ db, getMoodState }, { cwApply, curScore }, affCfg, { delta, isFriendlyBanter, reason, nowMs }) {
    const dateStr = getAffectionBeijingDate(nowMs);
    const negRow = db
        .prepareCached(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(ABS(applied_delta)), 0) AS dropSum
      FROM member_affection_logs
      WHERE ${cwApply.sql} AND date_str = ? AND applied_delta < 0 AND source NOT IN ('manual', 'lock', 'unlock', 'decay')
    `)
        .get(...cwApply.args, dateStr);
    const posRow = db
        .prepareCached(`
      SELECT COUNT(*) AS cnt
      FROM member_affection_logs
      WHERE ${cwApply.sql} AND date_str = ? AND applied_delta > 0 AND source NOT IN ('manual', 'lock', 'unlock', 'decay')
    `)
        .get(...cwApply.args, dateStr);
    const moodValence = (() => {
        try {
            return Number(getMoodState?.()?.valence) || 0;
        }
        catch {
            return 0;
        }
    })();
    const moodAdj = computeMoodMultiplier({
        rawDelta: delta,
        moodValence,
        enabled: affCfg.moodLinkEnabled,
    });
    const spamAdj = computeAntiSpamMultiplier({
        rawDelta: delta,
        dailyPositiveCount: Number(posRow?.cnt) || 0,
        enabled: affCfg.antiSpamDiminish,
    });
    const effectiveRaw = Number(delta) * moodAdj.multiplier * spamAdj.multiplier;
    const calc = computeDampedAffectionDelta({
        currentScore: curScore,
        rawDelta: effectiveRaw,
        config: affCfg,
        dailyNegativeCount: Number(negRow?.cnt) || 0,
        dailyNegativeDropUsed: Number(negRow?.dropSum) || 0,
        isFriendlyBanter: Boolean(isFriendlyBanter),
    });
    const rawDisplay = Math.round((Number(delta) || 0) * 10) / 10;
    if (moodAdj.note)
        calc.damperNotes.unshift(moodAdj.note);
    if (spamAdj.note)
        calc.damperNotes.unshift(spamAdj.note);
    const cleanReason = String(reason || '')
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, 120);
    return { spamAdj, calc, rawDisplay, cleanReason };
}
function relationshipDimensions({ curTrust, curIntimacy }, { cleanReason, spamAdj, calc }, { trustDelta, isFriendlyBanter, intimacyDelta }) {
    // 同步计算信任度与亲密度变动（未显式传值时按实际生效好感增量平滑联动，避免重复叠加防刷阻尼）
    const hasExplicitTrust = trustDelta !== undefined &&
        trustDelta !== null &&
        trustDelta !== '' &&
        Number.isFinite(Number(trustDelta));
    const trustKeywordBoost = /守信|靠谱|护短|撑腰|秘密|倾诉|交心|帮忙|兑现|说到做到|保护|救场|安慰|坦诚|偏心|记挂|信任|依赖/.test(cleanReason);
    let effTrustD = 0;
    if (hasExplicitTrust) {
        const clampedTrust = Math.max(-6, Math.min(5, Number(trustDelta)));
        effTrustD = clampedTrust > 0 ? clampedTrust * spamAdj.multiplier : clampedTrust;
    }
    else if (calc.appliedDelta >= 0.25) {
        const trustRatio = trustKeywordBoost ? 0.55 : 0.35;
        effTrustD = Math.min(trustKeywordBoost ? 2.0 : 1.6, Math.max(0.1, calc.appliedDelta * trustRatio));
    }
    else if (calc.appliedDelta <= -1.5 && !isFriendlyBanter) {
        effTrustD = Math.max(-2.5, calc.appliedDelta * 0.35);
    }
    const afterTrust = roundDimensionScore(curTrust + effTrustD);
    const hasExplicitIntimacy = intimacyDelta !== undefined &&
        intimacyDelta !== null &&
        intimacyDelta !== '' &&
        Number.isFinite(Number(intimacyDelta));
    let effIntD = 0;
    if (hasExplicitIntimacy) {
        const clampedInt = Math.max(-5, Math.min(5, Number(intimacyDelta)));
        effIntD = clampedInt > 0 ? clampedInt * spamAdj.multiplier : clampedInt;
    }
    else if (calc.appliedDelta >= 0.2) {
        effIntD = Math.min(1.8, Math.max(0.1, calc.appliedDelta * 0.45));
    }
    else if (calc.appliedDelta <= -2 && !isFriendlyBanter) {
        effIntD = Math.max(-1.5, calc.appliedDelta * 0.25);
    }
    const afterIntimacy = roundDimensionScore(curIntimacy + effIntD);
    return { afterTrust, afterIntimacy };
}
function relationshipMilestones({ safeParseJsonArray }, { authCur }, { calc, cleanReason }, { emotionLabel, emotionTag, emotionHalfLifeHours, nowMs, milestone }) {
    // 短期情绪印记 & 关系里程碑
    const cleanImpLabel = String(emotionLabel || '')
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, 24);
    let nextImpJson = String(authCur?.emotion_imprint_json || '{}');
    if (cleanImpLabel || Math.abs(calc.appliedDelta) >= 2) {
        const impTag = String(emotionTag || (calc.appliedDelta >= 0 ? 'happy' : 'annoyed')).slice(0, 16);
        const fallbackLabel = calc.appliedDelta >= 2
            ? cleanReason.slice(0, 18) || '近期互动很暖心'
            : cleanReason.slice(0, 18) || '对近期态度有点在意';
        nextImpJson = JSON.stringify({
            tag: impTag,
            label: cleanImpLabel || fallbackLabel,
            strength: Math.min(1, Math.max(0.5, Math.abs(calc.appliedDelta) / 4)),
            halfLifeHours: Math.max(1, Math.min(168, Number(emotionHalfLifeHours) || 24)),
            createdAt: nowMs,
        });
    }
    const prevMilestones = safeParseJsonArray(authCur?.milestones_json, 12);
    const cleanMsText = String(milestone || '')
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, 32);
    const autoMsText = cleanMsText ||
        (calc.stageChanged && calc.appliedDelta > 0
            ? `关系升至「${calc.afterStage.label}」${cleanReason ? `：${cleanReason.slice(0, 18)}` : ''}`
            : '') ||
        (Math.abs(calc.appliedDelta) >= 3 && cleanReason ? cleanReason.slice(0, 28) : '');
    let nextMsJson = JSON.stringify(prevMilestones);
    if (autoMsText &&
        !prevMilestones.some((m) => m && typeof m === 'object' && 'text' in m && m.text === autoMsText)) {
        const updatedMs = [
            ...prevMilestones,
            {
                text: autoMsText,
                delta: calc.appliedDelta,
                stage: calc.afterStage.label,
                createdAt: nowMs,
            },
        ].slice(-12);
        nextMsJson = JSON.stringify(updatedMs);
    }
    return { nextImpJson, nextMsJson, cleanImpLabel, autoMsText };
}
function saveRelationship({ upsertProfile, db, syncUserAffectionRows }, target, { curTrust, curIntimacy, mergedUser }, { calc }, { afterTrust, afterIntimacy }, { cleanImpLabel, autoMsText, nextImpJson, nextMsJson }, nowMs) {
    const { gid, uid, cur } = target;
    if (!cur) {
        upsertProfile({
            groupId: gid,
            userId: uid,
            nickname: target.nickname,
            affinity: calc.afterScore,
            nowMs,
        });
    }
    if (!cur ||
        Math.abs(calc.appliedDelta) >= 0.05 ||
        afterTrust !== curTrust ||
        afterIntimacy !== curIntimacy ||
        cleanImpLabel ||
        autoMsText) {
        db.prepareCached(`
        UPDATE member_profiles
        SET affinity = ?, trust = ?, intimacy = ?, emotion_imprint_json = ?, milestones_json = ?,
            affinity_updated_at = ?, nickname = CASE WHEN ? <> '' THEN ? ELSE nickname END, updated_at = ?
        WHERE group_id = ? AND user_id = ?
      `).run(calc.afterScore, afterTrust, afterIntimacy, nextImpJson, nextMsJson, nowMs, target.nickname, target.nickname, nowMs, gid, uid);
        if (mergedUser) {
            const latestRow = db
                .prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`)
                .get(gid, uid);
            if (latestRow)
                syncUserAffectionRows(uid, latestRow, gid);
        }
    }
}
function reportChange({ formatProfileScope, insertAffectionLog, writeAudit, isMergedOwner }, target, { wcFlag, mergedUser }, { calc, rawDisplay, cleanReason }, { afterTrust, afterIntimacy }, { source, nowMs }) {
    const { gid, uid } = target;
    const scope = formatProfileScope(gid, uid);
    const damperNote = calc.damperNotes.join(' + ');
    const dampedAny = calc.damped || Math.abs(calc.appliedDelta - rawDisplay) >= 0.1;
    if (Math.abs(rawDisplay) >= 0.05) {
        insertAffectionLog({
            scope,
            groupId: gid,
            userId: uid,
            nickname: target.nickname,
            source,
            rawDelta: rawDisplay,
            appliedDelta: calc.appliedDelta,
            beforeScore: calc.beforeScore,
            afterScore: calc.afterScore,
            stageKey: calc.afterStage.key,
            stageLabel: calc.afterStage.label,
            damped: dampedAny,
            damperNote,
            reason: cleanReason,
            nowMs,
        });
        if (Math.abs(calc.appliedDelta) >= 0.05 || dampedAny) {
            const sign = calc.appliedDelta > 0 ? '+' : '';
            writeAudit('affection', 'profile', scope, uid, `${target.nickname}: ${calc.beforeScore} -> ${calc.afterScore} (${sign}${calc.appliedDelta}${damperNote ? `, ${damperNote}` : ''}) [${calc.afterStage.label}] ${cleanReason}`.slice(0, 220), nowMs);
        }
    }
    return {
        ok: true,
        groupId: gid,
        userId: uid,
        nickname: target.nickname,
        rawDelta: rawDisplay,
        appliedDelta: calc.appliedDelta,
        beforeScore: calc.beforeScore,
        afterScore: calc.afterScore,
        trust: afterTrust,
        intimacy: afterIntimacy,
        stage: calc.afterStage,
        beforeStage: calc.beforeStage,
        afterStage: calc.afterStage,
        stageChanged: calc.stageChanged,
        compositeProfile: resolveCompositeRelationshipProfile({
            affinity: calc.afterScore,
            trust: afterTrust,
            intimacy: afterIntimacy,
        }),
        damped: dampedAny,
        damperNote,
        reason: cleanReason,
        isOwnerMerged: isMergedOwner(uid, Boolean(wcFlag)),
        isAffectionMerged: mergedUser,
    };
}
function normalizeDelta({ groupId = '', userId = '', nickname = '', delta = 0, trustDelta = undefined, intimacyDelta = undefined, emotionTag = '', emotionLabel = '', emotionHalfLifeHours = 24, milestone = '', reason = '', source = 'llm', isFriendlyBanter = false, nowMs = Date.now(), } = {}) {
    return {
        groupId,
        userId,
        nickname,
        delta,
        trustDelta,
        intimacyDelta,
        emotionTag,
        emotionLabel,
        emotionHalfLifeHours,
        milestone,
        reason,
        source,
        isFriendlyBanter,
        nowMs,
    };
}
function createDeltaHandler(services) {
    const { isClosed, getAffectionConfig, resolveTargetMember } = services;
    /**
     * 动态应用多维好感度加减（心情效价联动 + 同日防刷边际递减 + 高好感阻尼防崩 + 熟人斗嘴免伤 + 里程碑与情绪印记沉淀 + ownerQQ 同步）。
     */
    return function applyAffectionDelta(input = {}) {
        const change = normalizeDelta(input);
        const { groupId, userId, nickname, source } = change;
        if (isClosed())
            return { ok: false, error: 'closed' };
        const affCfg = getAffectionConfig();
        if (!affCfg.enabled)
            return { ok: false, skipped: true, reason: 'affection_disabled' };
        if (source !== 'manual' && !affCfg.llmEvalEnabled) {
            return { ok: false, skipped: true, reason: 'llm_eval_disabled' };
        }
        const target = resolveTargetMember({ groupId, userId, nickname });
        if (!target)
            return { ok: false, error: 'target_not_found' };
        const { gid, uid } = target;
        const baseline = readRelationship(services, target);
        const { authCur, curScore, curTrust, curIntimacy, curStage } = baseline;
        if (authCur?.affinity_locked) {
            return {
                ok: false,
                skipped: true,
                locked: true,
                reason: '该成员好感度条目已被锁定，跳过自动变更',
                groupId: gid,
                userId: uid,
                nickname: target.nickname,
                beforeScore: curScore,
                afterScore: curScore,
                trust: curTrust,
                intimacy: curIntimacy,
                appliedDelta: 0,
                stage: curStage,
            };
        }
        const scored = calculateDelta(services, baseline, affCfg, change);
        const dimensions = relationshipDimensions(baseline, scored, change);
        const milestones = relationshipMilestones(services, baseline, scored, change);
        saveRelationship(services, target, baseline, scored, dimensions, milestones, change.nowMs);
        return reportChange(services, target, baseline, scored, dimensions, change);
    };
}
function createOverview({ isClosed, listProfiles, isWechatGroupId, isPrivateProfileGroupId, getAffectionConfig, listAffectionLogs, }) {
    return function getAffectionOverview({ groupId = '', stage = '', lockedOnly = false, query = '', limit = 120, } = {}) {
        if (isClosed())
            return { ok: false };
        const cleanGid = String(groupId || '').trim();
        const rawProfiles = listProfiles({
            groupId: cleanGid,
            limit: cleanGid ? Math.min(300, Math.max(20, Number(limit) || 120)) : 300,
        });
        // 全部范围视图下，已开启跨群/私聊或跨平台身份绑定的同人条目仅展示一行，避免重复臃肿
        let allProfiles = rawProfiles;
        if (!cleanGid) {
            const deduped = [];
            const mergedByUid = new Map();
            for (const p of rawProfiles) {
                const uid = String(p.userId || '').trim();
                const isMerged = Boolean(p.isOwnerMerged || p.isAffectionMerged);
                if (!isMerged || !uid) {
                    deduped.push(p);
                    continue;
                }
                const gid = String(p.groupId || '').trim();
                const lnk = p.linkedIdentity;
                const mergeKey = lnk
                    ? `link:${lnk.qq}:${lnk.wechat}`
                    : `${isWechatGroupId(gid) ? 'wechat' : 'qq'}:${uid}`;
                const existing = mergedByUid.get(mergeKey);
                if (!existing) {
                    const entry = {
                        ...p,
                        mergedGroupIds: gid ? [gid] : [],
                    };
                    mergedByUid.set(mergeKey, entry);
                    deduped.push(entry);
                }
                else {
                    if (gid && !existing.mergedGroupIds.includes(gid)) {
                        existing.mergedGroupIds.push(gid);
                    }
                    // 若存在 private 行，优先将代表作用域设为 private，同时补全最优昵称与连续天数
                    if (isPrivateProfileGroupId(gid) && !isPrivateProfileGroupId(existing.groupId)) {
                        const keepGroups = existing.mergedGroupIds;
                        const prevNick = existing.nickname;
                        const prevStreak = Number(existing.streakDays) || 0;
                        const prevImprint = existing.activeImprint;
                        Object.assign(existing, p);
                        existing.mergedGroupIds = keepGroups;
                        if ((!existing.nickname || existing.nickname === '私聊') && prevNick && prevNick !== '私聊') {
                            existing.nickname = prevNick;
                        }
                        if (prevStreak > (Number(existing.streakDays) || 0)) {
                            existing.streakDays = prevStreak;
                        }
                        if (!existing.activeImprint && prevImprint) {
                            existing.activeImprint = prevImprint;
                        }
                    }
                    else {
                        if ((!existing.nickname || existing.nickname === '私聊') && p.nickname && p.nickname !== '私聊') {
                            existing.nickname = p.nickname;
                        }
                        const incomingStreak = Number(p.streakDays) || 0;
                        if (incomingStreak > (Number(existing.streakDays) || 0))
                            existing.streakDays = incomingStreak;
                        if (!existing.activeImprint && p.activeImprint) {
                            existing.activeImprint = p.activeImprint;
                        }
                    }
                }
            }
            allProfiles = deduped;
        }
        const stageCounts = {
            dislike: 0,
            normal: 0,
            familiar: 0,
            close: 0,
            intimate: 0,
            yearning: 0,
            locked: 0,
            total: allProfiles.length,
        };
        for (const p of allProfiles) {
            const k = p.affinityStage?.key || resolveAffectionStage(p.affinity).key;
            if (stageCounts[k] !== undefined)
                stageCounts[k] += 1;
            if (p.affinityLocked)
                stageCounts.locked += 1;
        }
        const q = String(query || '')
            .trim()
            .toLowerCase();
        const filtered = allProfiles.filter((p) => {
            if (lockedOnly && !p.affinityLocked)
                return false;
            if (stage && (p.affinityStage?.key || '') !== stage)
                return false;
            if (q) {
                const mergedIdsStr = Array.isArray(p.mergedGroupIds) ? p.mergedGroupIds.join(' ') : '';
                const hay = `${p.nickname || ''} ${p.dmNickname || ''} ${p.userId || ''} ${p.groupId || ''} ${mergedIdsStr} ${p.relation || ''} ${p.affinityNote || ''}`.toLowerCase();
                if (!hay.includes(q))
                    return false;
            }
            return true;
        });
        return {
            ok: true,
            config: getAffectionConfig(),
            stages: AFFECTION_STAGES,
            stageCounts,
            profiles: filtered,
            recentLogs: listAffectionLogs({ groupId: cleanGid, limit: 40 }),
        };
    };
}
