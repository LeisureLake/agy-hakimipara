import { safeParseJsonArray, safeParseJsonObj } from '../memory/profile-json.js';
import { sanitizeDisplayName } from '../memory/text-and-member-heuristics.js';
import { computeMetMilestoneLine } from '../lunar-days.js';
import { formatMultiDimAffectionPrompt, roundAffectionScore, roundDimensionScore, } from '../affection-system.js';
export function createProfileRenderer(getAffectionConfig) {
    return function renderProfileHint(prof, isPrivate, uid) {
        const affCfg = getAffectionConfig();
        const aliases = safeParseJsonArray(prof.aliases_json, 6);
        const tags = safeParseJsonArray(prof.tags_json, 8);
        const jokes = safeParseJsonArray(prof.jokes_json, 4);
        const affScore = roundAffectionScore(prof.affinity);
        const affTrust = roundDimensionScore(prof.trust);
        const affIntimacy = roundDimensionScore(prof.intimacy);
        const affImprint = safeParseJsonObj(prof.emotion_imprint_json);
        const affMilestones = safeParseJsonArray(prof.milestones_json, 12);
        const affLine = affCfg.enabled
            ? formatMultiDimAffectionPrompt({
                affinity: affScore,
                trust: affTrust,
                intimacy: affIntimacy,
                locked: Boolean(prof.affinity_locked),
                imprint: affImprint,
                milestones: affMilestones,
                streakDays: Number(prof.streak_days) || 0,
                includeHint: affCfg.injectPromptStyle,
            })
            : `互动好感=${affScore}`;
        const hasMeaningfulAffection = affScore < 0 || affScore >= 10 || affTrust >= 15 || affIntimacy >= 15 || Boolean(prof.affinity_locked);
        if (isPrivate) {
            const nick = prof.dm_nickname || prof.nickname || uid;
            const rel = prof.dm_relation || prof.relation;
            const sum = prof.dm_summary || prof.summary;
            if (sum || rel || hasMeaningfulAffection || tags.length || aliases.length) {
                const desc = [
                    nick,
                    aliases.length ? `称呼:${aliases.slice(0, 4).join('/')}` : '',
                    rel ? `关系:${rel}` : '',
                    affLine,
                    tags.length ? `兴趣:${tags.slice(0, 3).join('/')}` : '',
                    sum || '',
                ]
                    .filter(Boolean)
                    .join(' · ');
                return `- [私聊画像] ${desc}`;
            }
        }
        else if (prof.summary ||
            prof.relation ||
            hasMeaningfulAffection ||
            tags.length ||
            jokes.length ||
            aliases.length) {
            const desc = [
                prof.nickname || uid,
                aliases.length ? `称呼:${aliases.slice(0, 4).join('/')}` : '',
                prof.relation ? `关系:${prof.relation}` : '',
                affLine,
                tags.length ? `兴趣:${tags.slice(0, 3).join('/')}` : '',
                prof.summary || '',
                jokes.length ? `梗:${jokes.slice(0, 2).join('/')}` : '',
            ]
                .filter(Boolean)
                .join(' · ');
            return `- [画像] ${desc}`;
        }
        return '';
    };
}
function readLocalProfile({ resolveOwnerQq, db }, { isDesktopPet, isWechatScope, isPrivate, gm, cleanSpeaker, wcFlag }) {
    const profGid = isDesktopPet
        ? 'private'
        : isWechatScope
            ? isPrivate
                ? 'wechat:private'
                : `wechat:${gm[2]}`
            : isPrivate
                ? 'private'
                : gm[2];
    const uid = cleanSpeaker || (isPrivate && gm ? gm[2] : isDesktopPet ? resolveOwnerQq() : '');
    let prof = uid && profGid
        ? db.prepareCached(`SELECT * FROM member_profiles WHERE group_id = ? AND user_id = ?`).get(profGid, uid)
        : null;
    if (isPrivate && uid && (!prof || (!prof.dm_nickname && !prof.dm_relation && !prof.dm_summary))) {
        const crossProf = db
            .prepareCached(`
          SELECT * FROM member_profiles WHERE user_id = ?
            AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
          ORDER BY (CASE WHEN dm_summary <> '' OR dm_nickname <> '' OR dm_relation <> '' THEN 0 ELSE 1 END), updated_at DESC, rowid ASC
          LIMIT 1
        `)
            .get(uid, wcFlag, wcFlag);
        if (crossProf) {
            prof = prof
                ? {
                    ...prof,
                    dm_nickname: prof.dm_nickname || crossProf.dm_nickname || '',
                    dm_relation: prof.dm_relation || crossProf.dm_relation || '',
                    dm_summary: prof.dm_summary || crossProf.dm_summary || '',
                    summary: prof.summary || crossProf.summary || '',
                    relation: prof.relation || crossProf.relation || '',
                    tags_json: JSON.stringify([
                        ...new Set([
                            ...safeParseJsonArray(prof.tags_json, 8),
                            ...safeParseJsonArray(crossProf.tags_json, 8),
                        ]),
                    ].slice(0, 8)),
                    aliases_json: JSON.stringify([
                        ...new Set([
                            ...safeParseJsonArray(prof.aliases_json, 8),
                            ...safeParseJsonArray(crossProf.aliases_json, 8),
                        ]),
                    ].slice(0, 8)),
                }
                : crossProf;
        }
    }
    return { prof, uid };
}
function mergePeerProfile({ db }, { resolvedOwnerUid, speakerLink, lookup, isWechatScope, isPrivate }, { uid, prof }) {
    const profLink = uid === resolvedOwnerUid ? speakerLink : uid ? lookup(uid, isWechatScope) : null;
    const peerUid = profLink ? (isWechatScope ? profLink.qq : profLink.wechat) : '';
    if (peerUid) {
        const peerWcFlag = isWechatScope ? 0 : 1;
        const peerProf = db
            .prepareCached(`
          SELECT * FROM member_profiles
          WHERE user_id = ?
            AND ((? = 1 AND LOWER(group_id) LIKE 'wechat:%') OR (? = 0 AND LOWER(group_id) NOT LIKE 'wechat:%'))
          ORDER BY (CASE WHEN group_id IN ('private', 'wechat:private') THEN 0 ELSE 1 END), affinity DESC, updated_at DESC, rowid ASC
          LIMIT 1
        `)
            .get(peerUid, peerWcFlag, peerWcFlag);
        if (peerProf) {
            if (!prof) {
                prof = {
                    ...peerProf,
                    nickname: peerProf.nickname || profLink?.label || uid,
                    dm_nickname: isPrivate ? peerProf.dm_nickname || '' : '',
                    dm_relation: isPrivate ? peerProf.dm_relation || '' : '',
                    dm_summary: isPrivate ? peerProf.dm_summary || '' : '',
                };
            }
            else {
                const useLocked = prof.affinity_locked ? prof : peerProf.affinity_locked ? peerProf : null;
                prof = {
                    ...prof,
                    nickname: prof.nickname || peerProf.nickname || profLink?.label || uid,
                    summary: prof.summary || peerProf.summary || '',
                    relation: prof.relation || peerProf.relation || '',
                    dm_nickname: isPrivate ? prof.dm_nickname || peerProf.dm_nickname || '' : '',
                    dm_relation: isPrivate ? prof.dm_relation || peerProf.dm_relation || '' : '',
                    dm_summary: isPrivate ? prof.dm_summary || peerProf.dm_summary || '' : '',
                    affinity: useLocked
                        ? useLocked.affinity
                        : Math.max(Number(prof.affinity) || 0, Number(peerProf.affinity) || 0),
                    trust: Math.max(Number(prof.trust) || 0, Number(peerProf.trust) || 0),
                    intimacy: Math.max(Number(prof.intimacy) || 0, Number(peerProf.intimacy) || 0),
                    affinity_locked: Boolean(prof.affinity_locked || peerProf.affinity_locked),
                    streak_days: Math.max(Number(prof.streak_days) || 0, Number(peerProf.streak_days) || 0),
                    tags_json: JSON.stringify([
                        ...new Set([
                            ...safeParseJsonArray(prof.tags_json, 8),
                            ...safeParseJsonArray(peerProf.tags_json, 8),
                        ]),
                    ].slice(0, 8)),
                    aliases_json: JSON.stringify([
                        ...new Set([
                            ...safeParseJsonArray(prof.aliases_json, 8),
                            ...safeParseJsonArray(peerProf.aliases_json, 8),
                        ]),
                    ].slice(0, 8)),
                    jokes_json: JSON.stringify([
                        ...new Set([
                            ...safeParseJsonArray(prof.jokes_json, 8),
                            ...safeParseJsonArray(peerProf.jokes_json, 8),
                        ]),
                    ].slice(0, 8)),
                    milestones_json: !prof.milestones_json || prof.milestones_json === '[]'
                        ? peerProf.milestones_json || '[]'
                        : prof.milestones_json,
                    emotion_imprint_json: !prof.emotion_imprint_json || prof.emotion_imprint_json === '{}'
                        ? peerProf.emotion_imprint_json || '{}'
                        : prof.emotion_imprint_json,
                };
            }
        }
    }
    return prof;
}
export function appendProfile(services, turn, lines) {
    const { profileHints, renderProfileHint, resolveOwnerQq, resolveFirstOwnerAt } = services;
    const { gm, isDesktopPet, speakerId, isPrivate, sc, affCfg, nowMs } = turn;
    if ((gm || isDesktopPet) && (speakerId || isPrivate)) {
        const local = readLocalProfile(services, turn);
        const { uid } = local;
        const prof = mergePeerProfile(services, turn, local);
        if (prof) {
            // Re-read the profile before reuse, including external edits and DM overrides.
            const hintKey = JSON.stringify([sc, uid, isPrivate, affCfg.enabled, affCfg.injectPromptStyle, prof]);
            let hint = profileHints.get(hintKey);
            if (hint === undefined) {
                hint = renderProfileHint(prof, isPrivate, uid);
                if (hintKey.length < 16384) {
                    profileHints.set(hintKey, hint);
                    if (profileHints.size > 64)
                        profileHints.delete(profileHints.keys().next().value);
                }
            }
            if (hint)
                lines.push(hint);
            const metBaseTs = isPrivate && uid && uid === resolveOwnerQq()
                ? resolveFirstOwnerAt(uid) || Number(prof.first_met_at) || 0
                : Number(prof.first_met_at) || 0;
            if (metBaseTs > 0) {
                const whoLabel = sanitizeDisplayName(prof.dm_nickname || prof.nickname, 20) || (isPrivate ? '对方' : uid);
                const metLine = computeMetMilestoneLine(metBaseTs, nowMs, whoLabel);
                if (metLine)
                    lines.push(`- [相识纪念] ${metLine}`);
            }
        }
    }
}
