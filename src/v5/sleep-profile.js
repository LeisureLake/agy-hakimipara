import { groundSleepFact } from '../cat-memory-v20.js';
import { blockedProfileText, memoryTextDigest } from '../memory/erasure-guards.js';
import { AUTO_RULE_RELATIONS, extractInterestTagsFromTexts, extractMemberAliasesFromContext, extractMemberFactsFromTexts, isCleanTagToken, jaccardBigram, normalizeProfileGroupId, sanitizeDisplayName, STOP_TAGS, summarizeActiveTimeSlot, } from '../memory/text-and-member-heuristics.js';
function mergeTraits(ports, context) {
    const { safeParseJsonArray, db } = ports;
    const { ctxBundle, cur, llmResult, gid, uid } = context;
    const events = ctxBundle.ownEvents;
    const msgs = events.map((m) => m.text);
    const timestamps = events.map((m) => m.createdAt || ('ts' in m ? Number(m.ts) : 0));
    // 1. 清洗旧标签 + 合并 LLM / 规则提取出的兴趣标签（LLM 有结果时优先采用 LLM 标签，避免机械分词喧宾夺主）
    const oldTags = safeParseJsonArray(cur.tags_json, 8);
    const cleanOldTags = oldTags.filter((t) => isCleanTagToken(t));
    const dirtyTagsRemoved = oldTags.length - cleanOldTags.length;
    const llmTags = Array.isArray(llmResult?.tags)
        ? llmResult.tags.map((t) => String(t || '').trim()).filter((t) => isCleanTagToken(t))
        : [];
    const ruleTags = extractInterestTagsFromTexts(msgs, 5);
    const tagPool = llmTags.length >= 2
        ? [...llmTags, ...cleanOldTags, ...ruleTags.slice(0, 2)]
        : [...cleanOldTags, ...llmTags, ...ruleTags];
    const dedupedTags = [];
    const blockedTags = blockedProfileText(db, gid, uid, 'tag');
    for (const t of tagPool) {
        if (blockedTags.has(memoryTextDigest(t)))
            continue;
        const low = t.toLowerCase();
        if (dedupedTags.some((x) => x.toLowerCase() === low))
            continue;
        // 若已有更具体完整标签包含该短词（如已有「IMAX观影」则跳过孤立旧词「imax」），避免同义冗余
        if (dedupedTags.some((x) => x.length > t.length && x.toLowerCase().includes(low)))
            continue;
        // 若新词本身比已入列短词更完整，替换掉短词
        const subIdx = dedupedTags.findIndex((x) => t.length > x.length && low.includes(x.toLowerCase()));
        if (subIdx >= 0) {
            dedupedTags[subIdx] = t;
        }
        else {
            dedupedTags.push(t);
        }
    }
    const mergedTags = dedupedTags.slice(0, 8);
    const oldTagSet = new Set(cleanOldTags);
    const tagsAdded = mergedTags.filter((t) => !oldTagSet.has(t)).length;
    // 2. 合并别名/称呼（结合 LLM 识别 + 群聊上下文高频称呼如「圣哥」「大圣」）与共同梗
    const cleanNick = sanitizeDisplayName(cur.nickname, 40);
    const oldAliases = safeParseJsonArray(cur.aliases_json, 8)
        .map((a) => String(a || '').trim())
        .filter((a) => a && a !== cleanNick && !STOP_TAGS.has(a.toLowerCase()));
    const llmAliases = Array.isArray(llmResult?.aliases)
        ? llmResult.aliases
            .map((a) => String(a || '')
            .trim()
            .slice(0, 24))
            .filter((a) => a && a !== cleanNick && !/^(?:哈基米|猫猫|猫娘|机器人)$/.test(a))
        : [];
    const ruleAliases = extractMemberAliasesFromContext({
        nickname: cleanNick,
        ownTexts: msgs,
        contextEvents: ctxBundle.dialogueEvents.filter((e) => e.userId !== uid),
        limit: 5,
    });
    const mergedAliases = [...new Set([...oldAliases, ...llmAliases, ...ruleAliases])].slice(0, 8);
    const oldAliasSet = new Set(oldAliases);
    const aliasesAdded = mergedAliases.filter((a) => !oldAliasSet.has(a)).length;
    const oldJokes = safeParseJsonArray(cur.jokes_json, 12);
    const archivedJokes = safeParseJsonArray(cur.archived_jokes_json, 30);
    const isNearJoke = (cand, pool) => pool.some((ex) => ex === cand || jaccardBigram(ex, cand) >= 0.62);
    const blockedJokes = blockedProfileText(db, gid, uid, 'joke');
    const llmJokes = Array.isArray(llmResult?.jokes)
        ? llmResult.jokes
            .map((j) => String(j || '')
            .trim()
            .slice(0, 80))
            .filter((j) => j.length >= 2 && !blockedJokes.has(memoryTextDigest(j)) && !isNearJoke(j, archivedJokes))
        : [];
    const mergedJokes = [...oldJokes];
    for (const j of llmJokes) {
        if (mergedJokes.length >= 12)
            break;
        if (!isNearJoke(j, mergedJokes))
            mergedJokes.push(j);
    }
    const jokesAdded = Math.max(0, mergedJokes.length - oldJokes.length);
    return {
        ...context,
        msgs,
        events,
        tagsAdded,
        aliasesAdded,
        dirtyTagsRemoved,
        jokesAdded,
        mergedTags,
        timestamps,
        mergedAliases,
        llmTags,
        llmAliases,
        llmJokes,
        mergedJokes,
    };
}
function groundFacts(ports, context) {
    const { formatProfileScope, expandQqCompatibleScopes, db, writeAudit, addFact } = ports;
    const { gid, uid, isPrivate, llmResult, msgs, ctxBundle, events, nowMs } = context;
    // 3. 客观事实与偏好（支持长期特征 fact 与短期事件 episodic）：LLM 提炼优先 + 0 Token 自述兜底
    const scope = formatProfileScope(gid, uid);
    const visibility = isPrivate ? 'dm' : 'public';
    const llmFactList = Array.isArray(llmResult?.facts) ? llmResult.facts : [];
    const llmFactSet = new Set(llmFactList);
    const candidateFacts = [...llmFactList, ...extractMemberFactsFromTexts(msgs, 4)];
    let factsAdded = 0;
    let llmFactsAdded = 0;
    const addedFacts = [];
    let groundingDropped = 0;
    const groundingCorpus = ctxBundle.dialogueEvents.length ? ctxBundle.dialogueEvents : events;
    const seenFactContent = new Set();
    const archivedScopes = expandQqCompatibleScopes(scope);
    const archivedFactContents = db
        .prepareCached(`
      SELECT content FROM memory_facts WHERE scope IN (${archivedScopes.map(() => '?').join(',')})
      AND owner_uid=? AND archived=1 AND superseded_by=0 AND visibility=?
    `)
        .all(...archivedScopes, uid, visibility)
        .map((r) => String(r.content || '').trim())
        .filter(Boolean);
    for (const f of candidateFacts) {
        if (factsAdded >= 8)
            break;
        const content = String(f?.content || '')
            .trim()
            .slice(0, 180);
        if (!content || seenFactContent.has(content))
            continue;
        if (archivedFactContents.some((ac) => memoryTextDigest(ac) === memoryTextDigest(content)))
            continue;
        seenFactContent.add(content);
        const isLlmFact = llmFactSet.has(f);
        let factQuote = '';
        if (isLlmFact) {
            const gCheck = groundSleepFact(content, groundingCorpus);
            if (!gCheck.ok) {
                groundingDropped += 1;
                writeAudit('ground_reject', 'fact', scope, uid, `${gCheck.reason}: ${content.slice(0, 72)}`, nowMs);
                continue;
            }
            factQuote = gCheck.quote;
        }
        const rawKind = String(f?.kind || 'fact')
            .trim()
            .toLowerCase();
        const factKind = rawKind === 'episodic' ? 'episodic' : 'fact';
        const added = addFact({
            scope,
            kind: factKind,
            category: String(f?.category || '喜好')
                .trim()
                .slice(0, 16) || '喜好',
            factKey: String(f?.factKey || '')
                .trim()
                .slice(0, 40),
            eventDate: String(f?.eventDate || f?.occurredAt || '')
                .trim()
                .slice(0, 24),
            ownerUid: uid,
            visibility,
            content,
            hooks: f?.hooks,
            quote: factQuote,
            importance: Math.min(5, Math.max(1, Math.round(Number(f?.importance) || 3))),
            nowMs,
            source: isLlmFact ? 'member_llm' : 'member_rule',
        });
        if (added?.ok && added?.id && !added?.merged) {
            factsAdded += 1;
            if (isLlmFact)
                llmFactsAdded += 1;
            addedFacts.push({ id: added.id, content });
        }
    }
    return { ...context, factsAdded, scope, llmFactList, llmFactsAdded, addedFacts, groundingDropped };
}
function inferProfile(context) {
    const { isPrivate, cur, llmResult, forceOverwrite, msgs, tagsAdded, aliasesAdded, dirtyTagsRemoved, factsAdded, jokesAdded, mergedTags, timestamps, mergedAliases, } = context;
    // 4. 关系与立体画像摘要：AI 生成与规则模板在后续整理时自动随最新偏好/标签/事实/梗刷新，严格保留主人手工填写内容
    const existingRelation = String(isPrivate ? cur.dm_relation || '' : cur.relation || '').trim();
    const existingSummary = String(isPrivate ? cur.dm_summary || '' : cur.summary || '').trim();
    const existingRelationSource = String(isPrivate ? cur.dm_relation_source || '' : cur.relation_source || '').trim();
    const existingSummarySource = String(isPrivate ? cur.dm_summary_source || '' : cur.summary_source || '').trim();
    const isAutoRuleRelation = AUTO_RULE_RELATIONS.has(existingRelation) || existingRelationSource === 'rule';
    const llmRelationText = String(llmResult?.relation || '')
        .trim()
        .slice(0, 40);
    const canOverwriteRelation = forceOverwrite ||
        !existingRelation ||
        (Boolean(llmRelationText) && (isAutoRuleRelation || existingRelationSource !== 'manual'));
    let inferredRelation = canOverwriteRelation ? llmRelationText : '';
    let nextRelationSource = existingRelationSource;
    if (inferredRelation) {
        nextRelationSource = 'llm';
    }
    else if (!existingRelation) {
        const msgCnt = Math.max(Number(cur.msg_count) || 0, msgs.length);
        const interCnt = Number(cur.interaction_count) || 0;
        if (isPrivate) {
            inferredRelation = interCnt >= 5 || msgCnt >= 20 ? '私聊常联系好友' : '私聊认识的好友';
        }
        else if (interCnt >= 5 || msgCnt >= 40) {
            inferredRelation = '高频互动活跃群友';
        }
        else if (msgCnt >= 10) {
            inferredRelation = '熟识群友';
        }
        else if (msgCnt > 0) {
            inferredRelation = '群里冒泡群友';
        }
        if (inferredRelation)
            nextRelationSource = 'rule';
    }
    const applyProfileUpdate = () => {
        const finalRelation = canOverwriteRelation ? inferredRelation || existingRelation : existingRelation;
        const relationUpdated = Boolean(finalRelation) && finalRelation !== existingRelation;
        const AUTO_RULE_SUMMARY_RE = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
        const isAutoRuleSummary = AUTO_RULE_SUMMARY_RE.test(existingSummary) || existingSummarySource === 'rule';
        const llmSummaryText = String(llmResult?.summary || '')
            .trim()
            .slice(0, 240);
        const ruleSummaryNeedsRefresh = isAutoRuleSummary &&
            (tagsAdded > 0 || aliasesAdded > 0 || dirtyTagsRemoved > 0 || factsAdded > 0 || jokesAdded > 0);
        const canOverwriteSummary = forceOverwrite ||
            !existingSummary ||
            (Boolean(llmSummaryText) && (isAutoRuleSummary || existingSummarySource !== 'manual')) ||
            ruleSummaryNeedsRefresh;
        let inferredSummary = canOverwriteSummary ? llmSummaryText : '';
        let nextSummarySource = existingSummarySource;
        const storedMessageCount = Number(cur.msg_count);
        if (inferredSummary) {
            nextSummarySource = 'llm';
        }
        else if (canOverwriteSummary && (msgs.length > 0 || mergedTags.length > 0 || storedMessageCount > 0)) {
            const msgCnt = Math.max(storedMessageCount || 0, msgs.length);
            const slot = summarizeActiveTimeSlot(timestamps);
            const slotPart = slot ? `，多在${slot}活跃` : '';
            const aliasPart = mergedAliases.length ? `（群内常称「${mergedAliases.slice(0, 2).join(' / ')}」）` : '';
            const topicPart = mergedTags.length ? `，近期常聊 ${mergedTags.slice(0, 4).join('、')}` : '';
            const prefix = isPrivate ? '私聊好友' : finalRelation || '群聊成员';
            inferredSummary = `${prefix}${aliasPart}（累计 ${msgCnt} 条发言${slotPart}）${topicPart}。`.slice(0, 240);
            if (inferredSummary)
                nextSummarySource = 'rule';
        }
        const finalSummary = canOverwriteSummary ? inferredSummary || existingSummary : existingSummary;
        const summaryUpdated = Boolean(inferredSummary) && finalSummary !== existingSummary;
        return {
            ...context,
            llmSummaryText,
            llmRelationText,
            existingSummarySource,
            relationUpdated,
            finalRelation,
            nextRelationSource,
            finalSummary,
            nextSummarySource,
            summaryUpdated,
        };
    };
    return applyProfileUpdate();
}
function connectPeers(ports, context) {
    const { db, upsertRelation } = ports;
    const { isPrivate, llmResult, ctxBundle, uid, scope, nowMs } = context;
    // 5. 人物关系图谱（群友之间的高频互动关系，去重更新）
    let relationsAdded = 0;
    if (!isPrivate && Array.isArray(llmResult?.relations) && llmResult.relations.length > 0) {
        const validPeerMap = new Map(ctxBundle.peerDirectory.map((p) => [p.userId, p.nickname]));
        const existingRels = db
            .prepareCached(`SELECT id, target_uid, target_name, relation FROM member_relations WHERE owner_uid = ? AND scope = ?`)
            .all(uid, scope);
        for (const rel of llmResult.relations.slice(0, 4)) {
            const tUid = String(rel?.targetUid || '').replace(/\D/g, '');
            const tName = sanitizeDisplayName(rel?.targetName || validPeerMap.get(tUid) || '', 40);
            const relLabel = String(rel?.relation || '')
                .trim()
                .slice(0, 32);
            const relNote = String(rel?.note || '')
                .trim()
                .slice(0, 120);
            if (!relLabel || (!tUid && !tName))
                continue;
            if (tUid === uid)
                continue;
            // 若提供了数字 QQ，必须在真实群友目录中存在，严防模型编造 QQ 号
            if (tUid && validPeerMap.size > 0 && !validPeerMap.has(tUid))
                continue;
            if (/^(?:哈基米|猫猫|猫娘|bot)$/i.test(tName))
                continue;
            const dup = existingRels.find((er) => (tUid && er.target_uid === tUid) || (tName && er.target_name === tName));
            if (dup) {
                db.prepareCached(`UPDATE member_relations SET relation = ?, note = CASE WHEN ? <> '' THEN ? ELSE note END, updated_at = ? WHERE id = ?`).run(relLabel, relNote, relNote, nowMs, dup.id);
            }
            else {
                const rAdd = upsertRelation({
                    scope,
                    ownerUid: uid,
                    targetUid: tUid,
                    targetName: tName,
                    relation: relLabel,
                    note: relNote,
                    nowMs,
                });
                if (rAdd?.ok) {
                    relationsAdded += 1;
                    existingRels.push({ id: rAdd.id, target_uid: tUid, target_name: tName, relation: relLabel });
                }
            }
        }
    }
    return { ...context, relationsAdded };
}
function classifyProfileUpdate(context) {
    const { llmSummaryText, llmRelationText, llmTags, llmAliases, llmFactList, llmJokes, relationsAdded, llmResult, existingSummarySource, relationUpdated, llmFactsAdded, jokesAdded, nowMs, cur, } = context;
    const llmHasAnyField = Boolean(llmSummaryText ||
        llmRelationText ||
        llmTags.length > 0 ||
        llmAliases.length > 0 ||
        llmFactList.length > 0 ||
        llmJokes.length > 0 ||
        relationsAdded > 0);
    const hasUsableLlmOutput = Boolean(llmResult &&
        llmResult.skipped !== true &&
        llmHasAnyField &&
        (Boolean(llmSummaryText) ||
            existingSummarySource === 'manual' ||
            (Boolean(llmRelationText) && relationUpdated) ||
            llmFactsAdded > 0 ||
            (llmJokes.length > 0 && jokesAdded > 0) ||
            relationsAdded > 0));
    const isLlmMode = hasUsableLlmOutput;
    const nextConsolidatedAt = isLlmMode ? nowMs : Number(cur.consolidated_at) || 0;
    return { ...context, nextConsolidatedAt, isLlmMode };
}
function commitProfile(ports, context) {
    const { db, isWechatGroupId, writeAudit } = ports;
    const { isPrivate, mergedTags, mergedAliases, mergedJokes, finalRelation, nextRelationSource, finalSummary, nextSummarySource, nowMs, nextConsolidatedAt, gid, uid, curGen, isLlmMode, scope, tagsAdded, dirtyTagsRemoved, aliasesAdded, factsAdded, jokesAdded, relationsAdded, events, ctxBundle, addedFacts, groundingDropped, relationUpdated, summaryUpdated, } = context;
    const updRes = isPrivate
        ? db
            .prepareCached(`
          UPDATE member_profiles
          SET tags_json = ?, aliases_json = ?, jokes_json = ?, dm_relation = ?, dm_relation_source = ?, dm_summary = ?, dm_summary_source = ?, updated_at = ?, consolidated_at = ?
          WHERE group_id = ? AND user_id = ? AND profile_gen = ?
        `)
            .run(JSON.stringify(mergedTags), JSON.stringify(mergedAliases), JSON.stringify(mergedJokes), finalRelation, nextRelationSource, finalSummary, nextSummarySource, nowMs, nextConsolidatedAt, gid, uid, curGen)
        : db
            .prepareCached(`
          UPDATE member_profiles
          SET tags_json = ?, aliases_json = ?, jokes_json = ?, relation = ?, relation_source = ?, summary = ?, summary_source = ?, updated_at = ?, consolidated_at = ?
          WHERE group_id = ? AND user_id = ? AND profile_gen = ?
        `)
            .run(JSON.stringify(mergedTags), JSON.stringify(mergedAliases), JSON.stringify(mergedJokes), finalRelation, nextRelationSource, finalSummary, nextSummarySource, nowMs, nextConsolidatedAt, gid, uid, curGen);
    if (Number(updRes?.changes) === 0) {
        return {
            ok: false,
            reason: 'profile_replaced',
            error: '该成员画像档案已变更，已取消写入',
            tagsAdded: 0,
        };
    }
    if (isPrivate) {
        const platformFilter = isWechatGroupId(gid)
            ? "LOWER(group_id) LIKE 'wechat:%'"
            : "LOWER(group_id) NOT LIKE 'wechat:%'";
        db.prepareCached(`UPDATE member_profiles SET dm_relation=?, dm_relation_source=?, dm_summary=?, dm_summary_source=?
        WHERE user_id=? AND group_id<>? AND (${platformFilter})`).run(finalRelation, nextRelationSource, finalSummary, nextSummarySource, uid, gid);
    }
    const mode = isLlmMode ? 'llm' : 'rule';
    writeAudit('consolidate', 'profile', scope, uid, `单人画像整理(${mode})：标签+${tagsAdded}(清脏${dirtyTagsRemoved})，称呼+${aliasesAdded}，事实+${factsAdded}，梗+${jokesAdded}，关系+${relationsAdded}`, nowMs);
    return {
        ok: true,
        mode,
        noEvents: events.length === 0 && ctxBundle.dialogueEvents.length === 0,
        consolidatedAt: nextConsolidatedAt,
        tagsAdded,
        dirtyTagsRemoved,
        aliasesAdded,
        jokesAdded,
        factsAdded,
        addedFacts,
        groundingDropped,
        relationsAdded,
        relationUpdated,
        summaryUpdated,
        tags: mergedTags,
        aliases: mergedAliases,
        jokes: mergedJokes,
        relation: finalRelation,
        summary: finalSummary,
    };
}
export function createMemberWriter(ports, profiles, queries) {
    const { isClosed, isPrivateProfileGroupId } = ports;
    const { selectProfileForConsolidation, ensurePrivateProfileForConsolidation } = profiles;
    const { collectMemberContextBundle } = queries;
    function consolidateMember({ groupId = '', userId = '', nowMs = Date.now(), llmResult = null, forceOverwrite = false, allowBootstrapPrivate = false, requireAbsentBeforeBootstrap = false, expectedProfileGen = '', pageBundle = null, } = {}) {
        if (isClosed())
            return { ok: false, tagsAdded: 0 };
        const gid = normalizeProfileGroupId(groupId);
        const rawUid = String(userId || '').trim();
        const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '') || rawUid;
        if (!gid || !uid)
            return { ok: false, tagsAdded: 0 };
        const isPrivate = isPrivateProfileGroupId(gid);
        let cur = null;
        if (isPrivate && allowBootstrapPrivate) {
            if (requireAbsentBeforeBootstrap && selectProfileForConsolidation(gid, uid)) {
                return {
                    ok: false,
                    reason: 'profile_replaced',
                    error: '该成员私聊画像档案在整理期间已由其他操作创建，已取消覆盖',
                    tagsAdded: 0,
                };
            }
            cur = ensurePrivateProfileForConsolidation(gid, uid, nowMs);
        }
        else {
            cur = selectProfileForConsolidation(gid, uid);
        }
        if (!cur) {
            if (isPrivate) {
                return allowBootstrapPrivate
                    ? {
                        ok: false,
                        reason: 'no_private_history',
                        error: '该成员暂无私聊互动记录，无法整理私聊画像',
                        tagsAdded: 0,
                    }
                    : {
                        ok: false,
                        reason: 'profile_not_found',
                        error: '该成员私聊画像档案已不存在，已取消写入',
                        tagsAdded: 0,
                    };
            }
            return { ok: false, tagsAdded: 0 };
        }
        const wantGen = String(expectedProfileGen || '').trim();
        const curGen = String(cur.profile_gen || '').trim();
        if (wantGen && curGen !== wantGen) {
            return {
                ok: false,
                reason: 'profile_replaced',
                error: '该成员画像档案在整理期间已被重建，已取消旧结果写入',
                tagsAdded: 0,
            };
        }
        const ctxBundle = pageBundle ||
            collectMemberContextBundle({
                groupId: gid,
                userId: uid,
                nickname: cur.nickname || '',
                ownLimit: 80,
                contextLimit: 85,
            });
        const input = { ctxBundle, cur, llmResult, gid, uid, isPrivate, nowMs, forceOverwrite, curGen };
        const traits = mergeTraits(ports, input);
        const facts = groundFacts(ports, traits);
        const profile = inferProfile(facts);
        const connected = connectPeers(ports, profile);
        return commitProfile(ports, classifyProfileUpdate(connected));
    }
    return consolidateMember;
}
