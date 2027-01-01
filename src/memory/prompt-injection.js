import { mentionedMemberHints } from './mentioned-members.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 长期记忆提示词注入拼装与召回轨迹落盘模块 (src/memory/prompt-injection.js)
 *
 * 从 src/memory-sqlite.js 解耦出的提示词渲染与召回审计层：
 * - renderProfileHint / buildPromptInjection：聚合 L1 事实、联动群记忆、猫猫自述、未了约定、重要日子、多维好感画像与角色手账；
 * - recheckFacts：预热到正式发送之间的二次可见性与归档状态核验；
 * - enqueueTrace / flushTraces / listRecentRecalls：异步微批落盘最近 300 条召回追踪记录。
 */
import { createRecallTraces } from './recall-traces.js';
import { computeMemoryClarity, computeMemoryDecayFactor, isShortTermStateFact, formatFactByClarity, tokenizeMultilingual, } from '../bm25-search.js';
import { buildProactiveMemoryRecallHint, buildConflictConfirmationHint } from './memory-v3-intelligence.js';
import { formatSelfFactLine, isAskingAboutCatSelf, needsContextCorefExpansion } from '../cat-memory-v20.js';
import { getUpcomingMajorFestival } from '../lunar-days.js';
import { appendLinkedGroupInjections } from './linked-groups.js';
import { sanitizeDisplayName } from './text-and-member-heuristics.js';
import { createProfileRenderer, appendProfile } from '../v5/injection-profile.js';
import { createGraphCardSelector } from '../v5/memory-graph-cards.js';
function createFactRecheck({ buildOwnerInteropPlan, prepareRecallStmt, }) {
    return function recheckFacts(candidates, scope, isPrivate, owner, isWechat, interop, nowMs) {
        if (!candidates.length)
            return [];
        const plan = buildOwnerInteropPlan(scope, isPrivate, owner, isWechat, interop);
        // Legacy interop plans lack a knowledge predicate. Never trust precomputed
        // automatic cards without a registered validator.
        const visibleKnowledge = plan.knowledge?.fts ?? "NOT (f.scope='global' AND f.kind='llm_sleep')";
        const ids = candidates.filter((f) => f && !f.no_inject && !f.noInject).map((f) => f.id);
        const placeholders = plan.scopes.map(() => '?').join(',');
        const visibility = isPrivate
            ? '1=1'
            : `COALESCE(f.visibility,'public') <> 'dm'
      AND f.scope NOT LIKE 'private:%' AND f.scope NOT LIKE '%:private:%' AND LOWER(f.scope) <> 'desktop:pet'`;
        return prepareRecallStmt(`SELECT f.* FROM json_each(?) ids JOIN memory_facts f ON f.id=ids.value
      WHERE ${visibleKnowledge} AND f.archived=0 AND COALESCE(f.no_inject,0)=0 AND ${visibility}
      AND NOT (f.kind='habit' AND f.category='候选习惯') AND COALESCE(f.superseded_by,0)=0
      AND (f.scope IN (${placeholders})${plan.crossScopeOwnerFts}) ORDER BY ids.key`)
            .all(JSON.stringify(ids), ...plan.scopes, ...plan.crossOwnerArgs)
            .filter((row) => computeMemoryDecayFactor(row.updated_at || row.created_at, nowMs, {
            isTransient: isShortTermStateFact(row.content),
            importance: row.importance,
        }) > 0);
    };
}
function resolveInjectionServices({ db, isClosed = () => false, getAffectionConfig, getQuerySlangFn = () => null, resolveOwnerQq, resolveFirstOwnerAt, createIdentitySnapshot, findIdentityLink, getIdentityCluster, buildClusterWhereSql, buildOwnerInteropPlan, prepareRecallStmt, recall, trackingScope, recentInjectionTracker, peerInjectionCooldown, expandQqCompatibleScopes, listSelfFacts, listPromises, listUpcomingSpecialDays, buildRoleBondPromptLines, profileHints, metrics, resolveWechatUid = null, getIdentityLinks = null, lookupFriendRemark = null, lookupGroupCard = null, }) {
    const { enqueueTrace, flushTraces, listRecentRecalls } = createRecallTraces({ db, metrics, isClosed });
    const proactiveRecallCooldowns = new Map();
    const conflictHintCooldowns = new Map();
    const graphCardSelector = createGraphCardSelector();
    function markHintDelivered(cache, key, nowMs) {
        cache.delete(key);
        if (cache.size >= 2048)
            cache.delete(cache.keys().next().value);
        cache.set(key, nowMs);
    }
    const renderProfileHint = createProfileRenderer(getAffectionConfig);
    const recheckFacts = createFactRecheck({ buildOwnerInteropPlan, prepareRecallStmt });
    return {
        db,
        isClosed,
        getAffectionConfig,
        getQuerySlangFn,
        resolveOwnerQq,
        resolveFirstOwnerAt,
        createIdentitySnapshot,
        findIdentityLink,
        getIdentityCluster,
        buildClusterWhereSql,
        recall,
        trackingScope,
        recentInjectionTracker,
        peerInjectionCooldown,
        expandQqCompatibleScopes,
        listSelfFacts,
        listPromises,
        listUpcomingSpecialDays,
        buildRoleBondPromptLines,
        profileHints,
        metrics,
        resolveWechatUid,
        getIdentityLinks,
        lookupFriendRemark,
        lookupGroupCard,
        enqueueTrace,
        flushTraces,
        listRecentRecalls,
        proactiveRecallCooldowns,
        conflictHintCooldowns,
        graphCardSelector,
        markHintDelivered,
        renderProfileHint,
        recheckFacts,
    };
}
function prepareRequest({ isClosed, getAffectionConfig, resolveOwnerQq, expandQqCompatibleScopes, db }, { scope = '', query = '', speakerId = '', ownerInterop = null, maxChars = 680, recordTrace = false, precomputedFacts = null, recentContext = null, suppressRecentRepeats = false, delivery = null, roleName = '', promptProfile = 'standard', linkedGroups = null, nowMs = Date.now(), } = {}) {
    if (isClosed())
        return null;
    const affCfg = getAffectionConfig();
    const sc = String(scope || '');
    const gm = /^(?:(?:qq|wechat):)?(group|private):(\d+)$/i.exec(sc);
    const isDesktopPet = /^desktop:pet$/i.test(sc.trim());
    const isWechatScope = !isDesktopPet && /^wechat:/i.test(sc);
    const wcFlag = isWechatScope ? 1 : 0;
    const isPrivate = isDesktopPet || Boolean(gm && gm[1].toLowerCase() === 'private');
    const cleanSpeaker = String(speakerId || '').replace(/\D/g, '');
    const resolvedOwnerUid = cleanSpeaker ||
        (gm && gm[1].toLowerCase() === 'private' ? gm[2] : isDesktopPet ? resolveOwnerQq() : '');
    let effRecentContext = Array.isArray(recentContext) && recentContext.length > 0 ? recentContext : null;
    if (!effRecentContext && !Array.isArray(precomputedFacts) && sc && needsContextCorefExpansion(query)) {
        try {
            const compat = expandQqCompatibleScopes(sc);
            const holders = compat.map(() => '?').join(', ');
            const recentEvs = db
                .prepareCached(`
          SELECT text FROM raw_events
          WHERE scope IN (${holders}) AND is_self = 0 AND created_at >= ?
          ORDER BY id DESC LIMIT 4
        `)
                .all(...compat, (Number(nowMs) || Date.now()) - 30 * 60_000);
            if (recentEvs.length > 0) {
                effRecentContext = recentEvs.reverse().map((r) => r.text);
            }
        }
        catch (cause) {
            fallbackChannel.publish('memory.prompt-injection:fallback:buildPromptInjection.expandQqCompatibleScopes', cause);
        }
    }
    return {
        precomputedFacts,
        sc,
        isPrivate,
        resolvedOwnerUid,
        isWechatScope,
        ownerInterop,
        nowMs,
        query,
        effRecentContext,
        suppressRecentRepeats,
        gm,
        cleanSpeaker,
        linkedGroups,
        maxChars,
        isDesktopPet,
        speakerId,
        wcFlag,
        affCfg,
        promptProfile,
        roleName,
        recordTrace,
        delivery,
    };
}
function collectFacts({ recheckFacts, recall, trackingScope, recentInjectionTracker, metrics }, { precomputedFacts, sc, isPrivate, resolvedOwnerUid, isWechatScope, ownerInterop, nowMs, query, effRecentContext, suppressRecentRepeats, }) {
    // 同一轮预热和发送之间可能发生归档、改写或关闭注入。
    const rawFacts = Array.isArray(precomputedFacts)
        ? recheckFacts(precomputedFacts, sc, isPrivate, resolvedOwnerUid, isWechatScope, ownerInterop, nowMs)
        : recall({
            scope: sc,
            query,
            limit: 4,
            includeDm: isPrivate,
            includeNoInject: false,
            ownerUid: resolvedOwnerUid,
            ownerInterop,
            recentContext: effRecentContext,
            nowMs,
        });
    const canonTrackScope = trackingScope(sc);
    const facts = suppressRecentRepeats
        ? rawFacts.filter((f) => !recentInjectionTracker.isRecentlyInjected(canonTrackScope, f, nowMs))
        : rawFacts;
    const renderedFacts = [];
    metrics.suppressed += rawFacts.length - facts.length;
    return { facts, renderedFacts, canonTrackScope };
}
function resolveSpeakers({ createIdentitySnapshot, findIdentityLink, db, buildClusterWhereSql, getIdentityCluster, }, { facts, resolvedOwnerUid, isWechatScope, gm, isPrivate }) {
    const lookup = createIdentitySnapshot && facts.length ? createIdentitySnapshot() : findIdentityLink;
    const speakerLink = resolvedOwnerUid ? lookup(resolvedOwnerUid, isWechatScope) : null;
    const speakerPeerUid = speakerLink ? (isWechatScope ? speakerLink.qq : speakerLink.wechat) : '';
    const ownerNickCache = new Map();
    // Batch only current-platform profiles. Linked groups and missing names keep the cluster fallback.
    const localGid = gm ? (isWechatScope ? 'wechat:' : '') + (isPrivate ? 'private' : gm[2]) : '';
    const localOwners = new Set();
    if (localGid) {
        for (const fact of facts) {
            const uid = String(fact.owner_uid || '').trim();
            if (uid && /^wechat:/i.test(String(fact.scope || '')) === isWechatScope)
                localOwners.add(uid);
        }
    }
    const localProfiles = new Map();
    if (localOwners.size > 1 && localOwners.size <= 64) {
        const placeholders = Array(localOwners.size).fill('?').join(',');
        const rows = db
            .prepareCached(`SELECT user_id, nickname, dm_nickname FROM member_profiles WHERE group_id = ? AND user_id IN (${placeholders})`)
            .all(localGid, ...localOwners);
        for (const uid of localOwners)
            localProfiles.set(uid, null);
        for (const row of rows)
            localProfiles.set(String(row.user_id), row);
    }
    const resolveFactOwnerLabel = (fOwnerUid, factScope = '') => {
        const u = String(fOwnerUid || '').trim();
        if (!u)
            return '';
        const factIsWc = /^wechat:/i.test(String(factScope || ''));
        const cacheKey = `${factIsWc ? 'wc' : 'qq'}:${u}`;
        if (ownerNickCache.has(cacheKey))
            return ownerNickCache.get(cacheKey);
        const profGid = factIsWc === isWechatScope ? localGid : '';
        let row = profGid && localProfiles.has(u)
            ? localProfiles.get(u)
            : profGid
                ? db
                    .prepareCached(`SELECT nickname, dm_nickname FROM member_profiles WHERE group_id = ? AND user_id = ?`)
                    .get(profGid, u)
                : null;
        if (!row || !row.nickname) {
            const cw = buildClusterWhereSql(getIdentityCluster(u, factIsWc, lookup).members, 'user_id', 'group_id');
            row =
                db
                    .prepareCached(`
          SELECT nickname, dm_nickname FROM member_profiles
          WHERE ${cw.sql} AND (nickname <> '' OR dm_nickname <> '')
          ORDER BY updated_at DESC, rowid ASC LIMIT 1
        `)
                    .get(...cw.args) || row;
        }
        const linkFallback = lookup(u, factIsWc)?.label || '';
        const nick = sanitizeDisplayName((isPrivate ? row?.dm_nickname || row?.nickname : row?.nickname) || linkFallback || '', 30) || u;
        ownerNickCache.set(cacheKey, nick);
        return nick;
    };
    return { resolveFactOwnerLabel, speakerPeerUid, speakerLink, lookup };
}
function formatFacts({ db, recall, peerInjectionCooldown, expandQqCompatibleScopes, getQuerySlangFn, resolveWechatUid, getIdentityLinks, lookupFriendRemark, lookupGroupCard, }, { facts, resolveFactOwnerLabel, cleanSpeaker, speakerPeerUid, isPrivate, nowMs, renderedFacts, sc, linkedGroups, query, maxChars, canonTrackScope, }) {
    const lines = [];
    const clearMemoryFacts = [];
    for (const f of facts) {
        const fOwner = String(f.owner_uid || '').trim();
        const dmTag = f.visibility === 'dm' ? '[私聊] ' : '';
        let ownerTag = '';
        if (fOwner) {
            const nick = resolveFactOwnerLabel(fOwner, f.scope);
            const isCurrentSpeaker = fOwner === cleanSpeaker || Boolean(speakerPeerUid && fOwner === speakerPeerUid);
            ownerTag = !isPrivate && cleanSpeaker && !isCurrentSpeaker ? `[群友 ${nick}] ` : `[${nick}] `;
        }
        const clarity = computeMemoryClarity(f, nowMs);
        const renderedLine = formatFactByClarity(f, clarity, { dmTag, ownerTag });
        if (renderedLine) {
            // A graph card must never reconstruct details hidden by the clarity renderer.
            if (clarity.tier === 'vivid' || clarity.tier === 'clear')
                clearMemoryFacts.push(f);
            lines.push(renderedLine);
            renderedFacts.push({ line: renderedLine, id: f.id, updated_at: f.updated_at, quoted: !!f.quote });
        }
    }
    if (!isPrivate && sc && Array.isArray(linkedGroups) && linkedGroups.length > 0) {
        appendLinkedGroupInjections({
            sc,
            query,
            maxChars,
            lines,
            renderedFacts,
            canonTrackScope,
            linkedGroups,
            nowMs,
        }, {
            db,
            recall,
            peerInjectionCooldown,
            expandQqCompatibleScopes,
            resolveFactOwnerLabel,
            formatFactByClarity,
            sanitizeDisplayName,
            querySlangFn: getQuerySlangFn(),
            resolveWechatUid,
            getIdentityLinks,
            lookupFriendRemark,
            lookupGroupCard,
        });
    }
    return { lines, clearMemoryFacts };
}
function appendPersonalContext({ listSelfFacts, listPromises, listUpcomingSpecialDays }, { query, sc, lines, isPrivate, resolvedOwnerUid, cleanSpeaker, nowMs }) {
    const qTrim = String(query || '').trim();
    if (qTrim) {
        const selfRows = listSelfFacts({ scope: sc || 'global', limit: 24, forPrompt: true });
        if (selfRows.length > 0) {
            const askingSelf = isAskingAboutCatSelf(qTrim);
            const qLow = qTrim.toLowerCase();
            const matchedSelf = selfRows
                .filter((sr) => {
                if (askingSelf)
                    return true;
                const valLow = String(sr.value || '').toLowerCase();
                const subLow = String(sr.subject_key || '').toLowerCase();
                return ((valLow.length >= 2 && qLow.includes(valLow)) ||
                    (subLow.length >= 2 && subLow !== 'origin:single' && qLow.includes(subLow)));
            })
                .slice(0, askingSelf ? 3 : 2);
            for (const sr of matchedSelf) {
                const sfLine = formatSelfFactLine(sr);
                if (sfLine)
                    lines.push(sfLine);
            }
        }
    }
    if (sc) {
        const openPromises = listPromises({
            scope: sc,
            ownerUid: isPrivate ? resolvedOwnerUid : cleanSpeaker,
            status: 'open',
            limit: 8,
        });
        if (openPromises.length > 0) {
            const qToks = qTrim ? new Set(tokenizeMultilingual(qTrim).filter((t) => t.length >= 2)) : new Set();
            let shownPromises = 0;
            const promiseNow = Number(nowMs) || Date.now();
            for (const p of openPromises) {
                const dueAt = Number(p.due_at) || 0;
                const isDueSoon = dueAt > 0 && dueAt <= promiseNow + 12 * 3600_000;
                const hasLexOverlap = qToks.size > 0 && tokenizeMultilingual(p.content).some((t) => t.length >= 2 && qToks.has(t));
                if (!isDueSoon && !hasLexOverlap)
                    continue;
                const actorLabel = p.actor === 'bot' ? '你答应过' : '对方约好';
                const dueNote = dueAt > 0 ? (dueAt <= promiseNow ? '·已到点' : '·即将到期') : '';
                lines.push(`- [未了约定${dueNote}] ${actorLabel}：${p.content}`);
                shownPromises += 1;
                if (shownPromises >= 2)
                    break;
            }
        }
    }
    if (sc) {
        const upcomingSpecial = listUpcomingSpecialDays({
            scope: sc,
            ownerUid: isPrivate ? resolvedOwnerUid : cleanSpeaker,
            withinDays: 3,
            nowMs,
        });
        for (const sd of upcomingSpecial.slice(0, 2)) {
            lines.push(`- [重要日子] ${sd.description}`);
        }
        const fest = getUpcomingMajorFestival(nowMs, isPrivate ? 1 : 0);
        if (fest && fest.label) {
            lines.push(`- [节令时节] ${fest.label}`);
        }
    }
}
function appendRelationshipHints({ buildRoleBondPromptLines, proactiveRecallCooldowns, conflictHintCooldowns, graphCardSelector, db, recheckFacts, }, { promptProfile, roleName, sc, isPrivate, resolvedOwnerUid, cleanSpeaker, ownerInterop, query, lines, clearMemoryFacts, nowMs, isWechatScope, }) {
    const onlyRelBond = promptProfile === 'on_demand' || promptProfile === 'thin_shell';
    let proactiveLine = '', conflictLine = '';
    let diaryReminderLine = '';
    for (const bl of buildRoleBondPromptLines({
        roleName,
        scope: sc,
        userId: isPrivate ? resolvedOwnerUid : cleanSpeaker,
        isPrivate,
        ownerInterop,
        query,
        onlyRelevant: onlyRelBond,
        thinShell: promptProfile === 'thin_shell',
    })) {
        if (bl.startsWith('- [手账小提醒]'))
            diaryReminderLine = bl;
        else
            lines.push(bl);
    }
    const lastProactive = proactiveRecallCooldowns.get(sc) || 0;
    if (clearMemoryFacts.length && nowMs - lastProactive >= 12 * 3600_000) {
        const clearFacts = clearMemoryFacts.filter(r => !/隐约|模糊|淡忘|残影/.test(r.content));
        const proactive = buildProactiveMemoryRecallHint({
            facts: clearFacts.map((r) => ({
                id: r.id,
                content: r.content,
                scope: r.scope,
                visibility: r.visibility === 'dm' ? 'private' : r.visibility,
                importance: r.importance,
                hooks: r.hooks,
                quote: r.quote,
                updatedAt: r.updated_at || r.created_at,
            })),
            currentScope: sc,
            isPrivateSession: isPrivate,
            queryText: query,
            nowMs,
        });
        if (proactive?.hint && proactive.phase === 'future_plan') {
            proactiveLine = `- ${proactive.hint}`;
            lines.push(proactiveLine);
        }
    }
    const conflictKey = JSON.stringify([sc, resolvedOwnerUid]);
    if (sc && resolvedOwnerUid && nowMs - (conflictHintCooldowns.get(conflictKey) || 0) >= 12 * 3600_000) {
        const pair = db
            .prepareCached(`
        SELECT left_fact_id, right_fact_id FROM memory_conflicts
        WHERE scope = ? AND owner_uid = ? AND status = 'pending'
        ORDER BY created_at DESC, id DESC LIMIT 1
      `)
            .get(sc, resolvedOwnerUid);
        if (pair) {
            const ids = [{ id: pair.left_fact_id }, { id: pair.right_fact_id }];
            const visible = recheckFacts(ids, sc, isPrivate, resolvedOwnerUid, isWechatScope, ownerInterop, nowMs);
            if (visible.length === 2 &&
                visible.every((row) => row.scope === sc && row.owner_uid === resolvedOwnerUid)) {
                const hint = buildConflictConfirmationHint({
                    oldContent: visible[0].content,
                    newContent: visible[1].content,
                    newQuote: visible[1].quote || '',
                });
                if (hint) {
                    conflictLine = '- ' + hint;
                    lines.push(conflictLine);
                }
            }
        }
    }
    const cards = graphCardSelector.select({ scope: sc, query, facts: clearMemoryFacts });
    lines.push(...cards.lines);
    return { conflictLine, diaryReminderLine, proactiveLine, conflictKey, cards };
}
function deliverPrompt({ isClosed, markHintDelivered, proactiveRecallCooldowns, conflictHintCooldowns, graphCardSelector, metrics, recentInjectionTracker, enqueueTrace, }, { lines, diaryReminderLine, isPrivate, maxChars, proactiveLine, sc, nowMs, conflictLine, conflictKey, cards, renderedFacts, suppressRecentRepeats, canonTrackScope, recordTrace, speakerId, query, delivery, }) {
    if (!lines.length && !diaryReminderLine)
        return '';
    const header = isPrivate ? '【L1/L2 私聊与跨场景记忆召回】' : '【L1/L2 分层长期记忆召回】';
    const cap = Math.max(150, Math.min(1200, Number(maxChars) || 680));
    let trimmedBody = header;
    if (lines.length) {
        const packed = [];
        let used = header.length;
        for (const line of lines) {
            if (!line)
                continue;
            if (used + 1 + line.length <= cap) {
                packed.push(line);
                used += 1 + line.length;
            }
            else if (!packed.length) {
                const room = cap - used - 2;
                if (room > 8)
                    packed.push(`${line.slice(0, room)}…`);
                break;
            }
        }
        trimmedBody = packed.length ? `${header}\n${packed.join('\n')}` : header;
    }
    const finalText = diaryReminderLine ? `${trimmedBody}\n${diaryReminderLine}` : trimmedBody;
    let confirmed = false;
    const confirm = (prompt) => {
        if (isClosed() || confirmed || !prompt?.includes(finalText))
            return;
        confirmed = true;
        if (proactiveLine && finalText.includes(proactiveLine))
            markHintDelivered(proactiveRecallCooldowns, sc, nowMs);
        if (conflictLine && finalText.includes(conflictLine))
            markHintDelivered(conflictHintCooldowns, conflictKey, nowMs);
        graphCardSelector.markDelivered(sc, cards.ids.filter((_, i) => finalText.includes(cards.lines[i])));
        const shown = renderedFacts.filter((row) => finalText.includes(row.line));
        metrics.delivered += shown.length;
        metrics.quoted += shown.filter((row) => row.quoted).length;
        if (suppressRecentRepeats)
            recentInjectionTracker.markInjected(canonTrackScope, shown, nowMs);
        if (recordTrace)
            enqueueTrace([
                sc.slice(0, 64),
                String(speakerId || '').slice(0, 48),
                String(query || '').slice(0, 120),
                lines.filter((line) => finalText.includes(line)).length,
                finalText.slice(0, 240),
                nowMs,
            ]);
    };
    if (delivery)
        delivery.confirmMemory = confirm;
    else
        confirm(finalText);
    return finalText;
}
export function createPromptInjectionMethods(ports) {
    const services = resolveInjectionServices(ports);
    const { renderProfileHint, recheckFacts, enqueueTrace, flushTraces, listRecentRecalls } = services;
    function buildPromptInjection(options = {}) {
        const request = prepareRequest(services, options);
        if (!request)
            return '';
        const facts = { ...request, ...collectFacts(services, request) };
        const speakers = { ...facts, ...resolveSpeakers(services, facts) };
        const factPack = formatFacts(services, speakers);
        const factLines = factPack.lines;
        const priorityLines = [];
        appendProfile(services, speakers, priorityLines);
        priorityLines.push(...mentionedMemberHints(services.db, speakers));
        const personalLines = [];
        appendPersonalContext(services, { ...speakers, lines: personalLines });
        const relLines = [];
        const prompt = { ...speakers, clearMemoryFacts: factPack.clearMemoryFacts, lines: relLines };
        const hints = appendRelationshipHints(services, prompt);
        const orderedLines = [...priorityLines, ...personalLines, ...factLines, ...relLines];
        return deliverPrompt(services, { ...prompt, lines: orderedLines, ...hints });
    }
    return {
        renderProfileHint,
        recheckFacts,
        buildPromptInjection,
        enqueueTrace,
        flushTraces,
        listRecentRecalls,
    };
}
