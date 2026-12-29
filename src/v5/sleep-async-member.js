import { filterEventsWithAntiFeedbackFirewall, isCleanTagToken, normalizeProfileGroupId, sanitizeDisplayName, STOP_TAGS, } from '../memory/text-and-member-heuristics.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { createMemberWriter } from './sleep-profile.js';
function prepareMember(ports, profiles, options) {
    const { selectProfileForConsolidation, probePrivateBootstrapCandidate } = profiles;
    const { isClosed, isPrivateProfileGroupId, pinProfileDeleteEpoch, getProfileDeleteEpoch = () => 0 } = ports;
    const { groupId = '', userId = '', nowMs = Date.now(), llmConsolidate = null, forceOverwrite = false, recordDlqOnError = true, allowBootstrapPrivate = false, requireLlmEvents = false, expectedProfileGen = '', offThreadSanitizeFn = null, } = options;
    if (isClosed())
        return { ok: false, tagsAdded: 0 };
    const gid = normalizeProfileGroupId(groupId);
    const rawUid = String(userId || '').trim();
    const uid = rawUid.startsWith('name:') ? rawUid : rawUid.replace(/\D/g, '') || rawUid;
    if (!gid || !uid)
        return { ok: false, tagsAdded: 0 };
    const isPrivate = isPrivateProfileGroupId(gid);
    const existingCur = selectProfileForConsolidation(gid, uid);
    // 延迟建档：缺行私聊请求仅做只读预检，待模型完成后才在提交阶段落库，避免中途中断留空行或产生无效死信
    const cur = existingCur || (isPrivate && allowBootstrapPrivate ? probePrivateBootstrapCandidate(gid, uid) : null);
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
        return { ok: false, reason: 'profile_not_found', tagsAdded: 0 };
    }
    const isSyntheticBootstrap = Boolean(cur._syntheticBootstrap);
    const callerExpectedGen = String(expectedProfileGen || '').trim();
    if (!isSyntheticBootstrap &&
        callerExpectedGen &&
        String(cur.profile_gen || '').trim() !== callerExpectedGen) {
        return {
            ok: false,
            reason: 'profile_replaced',
            error: '该成员画像档案已重建，跳过旧任务',
            tagsAdded: 0,
        };
    }
    const commitProfileGen = isSyntheticBootstrap ? '' : String(cur.profile_gen || '').trim();
    const startDeleteEpoch = isSyntheticBootstrap
        ? typeof pinProfileDeleteEpoch === 'function'
            ? Number(pinProfileDeleteEpoch(gid, uid)) || 0
            : Number(getProfileDeleteEpoch(gid, uid)) || 0
        : 0;
    return {
        groupPages: options.drainAllBatches === true,
        batchIndex: options.batchIndex ?? 1,
        llmConsolidate,
        isPrivate,
        gid,
        uid,
        commitProfileGen,
        requireLlmEvents,
        cur,
        offThreadSanitizeFn,
        recordDlqOnError,
        isSyntheticBootstrap,
        nowMs,
        startDeleteEpoch,
        forceOverwrite,
        allowBootstrapPrivate,
    };
}
function requestModel(ports, prepared, llmConsolidate, scopeKey, validOwnEvents, validDialogueEvents, ctxBundle) {
    const { expandQqCompatibleScopes, isWechatGroupId, db, safeParseJsonArray } = ports;
    const { gid, uid, isPrivate, cur } = prepared;
    const compatScopes = expandQqCompatibleScopes(scopeKey);
    const compatHolders = compatScopes.map(() => '?').join(', ');
    const wcFlag = isWechatGroupId(gid) ? 1 : 0;
    const existingFacts = isPrivate
        ? db
            .prepareCached(`
                  SELECT category, fact_key AS factKey, content FROM memory_facts
                  WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
                    AND (owner_uid = ? OR scope IN (${compatHolders}))
                    AND COALESCE(visibility, 'public') = 'dm'
                    AND ((? = 1 AND LOWER(scope) LIKE 'wechat:%') OR (? = 0 AND LOWER(scope) NOT LIKE 'wechat:%'))
                  ORDER BY importance DESC, updated_at DESC LIMIT 20
                `)
            .all(uid, ...compatScopes, wcFlag, wcFlag)
        : db
            .prepareCached(`
                  SELECT category, fact_key AS factKey, content FROM memory_facts
                  WHERE archived = 0 AND NOT (kind = 'habit' AND category = '候选习惯')
                    AND owner_uid = ? AND scope IN (${compatHolders}, 'global')
                    AND COALESCE(visibility, 'public') <> 'dm' AND scope NOT LIKE 'private:%' AND scope NOT LIKE '%:private:%'
                  ORDER BY importance DESC, updated_at DESC LIMIT 20
                `)
            .all(uid, ...compatScopes);
    return llmConsolidate({
        groupId: gid,
        userId: uid,
        nickname: sanitizeDisplayName(cur.nickname, 40) || uid,
        batchMeta: { batchIndex: prepared.batchIndex, ownCount: validOwnEvents.length, dialogueCount: validDialogueEvents.length,
            fromTs: validOwnEvents[0]?.createdAt || 0, toTs: validOwnEvents.at(-1)?.createdAt || 0 },
        messages: validOwnEvents.map((e) => ({ text: e.text, ts: e.createdAt })),
        dialogueEvents: validDialogueEvents,
        peerDirectory: ctxBundle.peerDirectory,
        existingFacts,
        stats: {
            msgCount: Math.max(Number(cur.msg_count) || 0, validOwnEvents.length),
            interactionCount: Number(cur.interaction_count) || 0,
            affinity: Number(cur.affinity) || 0,
        },
        currentProfile: {
            scope: scopeKey,
            relation: isPrivate ? cur.dm_relation : cur.relation,
            summary: isPrivate ? cur.dm_summary : cur.summary,
            aliases: safeParseJsonArray(cur.aliases_json, 8).filter((a) => !STOP_TAGS.has(String(a || '').toLowerCase())),
            tags: safeParseJsonArray(cur.tags_json, 8).filter((t) => isCleanTagToken(t)),
            jokes: safeParseJsonArray(cur.jokes_json, 12),
        },
    });
}
async function inferMember(ports, profiles, queries, prepared) {
    const { collectPrivatePage } = profiles;
    const { collectMemberContextBundle } = queries;
    const { llmConsolidate, isPrivate, gid, uid, commitProfileGen, requireLlmEvents, cur, offThreadSanitizeFn, recordDlqOnError, isSyntheticBootstrap, nowMs, } = prepared;
    const { formatProfileScope, enqueueDlq, log } = ports;
    let llmResult = null;
    let llmFallbackReason = '';
    let dlqId = 0;
    let insufficientEvents = false;
    let page = null;
    if (typeof llmConsolidate === 'function') {
        // Only explicit batch jobs advance the new group cursor. Legacy calls use the full context bundle.
        if (isPrivate)
            page = collectPrivatePage(gid, uid, commitProfileGen);
        else if (prepared.groupPages)
            page = profiles.collectGroupPage(gid, uid, commitProfileGen);
        if ((isPrivate || prepared.groupPages) && !page && requireLlmEvents)
            return {
                ok: true,
                mode: 'skipped',
                noEvents: true,
                insufficientEvents: true,
                tagsAdded: 0,
                factsAdded: 0,
                addedFacts: [],
            };
        const ctxBundle = page?.bundle ||
            collectMemberContextBundle({
                groupId: gid,
                userId: uid,
                nickname: cur.nickname || '',
                ownLimit: 120,
                contextLimit: 160,
            });
        const validOwnEvents = ctxBundle.ownEvents.filter((e) => String(e?.text || '').trim().length > 0);
        if (validOwnEvents.length >= 1 || ctxBundle.dialogueEvents.length >= 2) {
            const scopeKey = formatProfileScope(gid, uid);
            let fwDialogue = null;
            if (typeof offThreadSanitizeFn === 'function') {
                try {
                    const off = await offThreadSanitizeFn(ctxBundle.dialogueEvents);
                    if (Array.isArray(off?.events))
                        fwDialogue = { events: off.events };
                }
                catch (error) {
                    recordOperationFailure('memory.consolidation', 'sanitizeDialogue', error);
                }
            }
            if (!fwDialogue)
                fwDialogue = filterEventsWithAntiFeedbackFirewall(ctxBundle.dialogueEvents);
            const validDialogueEvents = (Array.isArray(fwDialogue?.events) ? fwDialogue.events : []).filter((e) => String(e?.text || '').trim().length > 0);
            if (validOwnEvents.length >= 1 || validDialogueEvents.length >= 2) {
                try {
                    const rawLlm = await requestModel(ports, prepared, llmConsolidate, scopeKey, validOwnEvents, validDialogueEvents, ctxBundle);
                    if (rawLlm && typeof rawLlm === 'object') {
                        if (rawLlm.skipped === true) {
                            insufficientEvents = true;
                        }
                        else {
                            llmResult = rawLlm;
                        }
                    }
                }
                catch (err) {
                    llmFallbackReason = String(err instanceof Error ? err.message : err).slice(0, 160);
                    if (recordDlqOnError && !isSyntheticBootstrap) {
                        const dlqRes = enqueueDlq({
                            taskType: 'member_consolidate_llm',
                            scope: scopeKey,
                            groupId: gid,
                            userId: uid,
                            payload: { groupId: gid, userId: uid, profileGen: commitProfileGen },
                            errorMessage: llmFallbackReason,
                            nowMs,
                        });
                        if (dlqRes.ok && dlqRes.id)
                            dlqId = dlqRes.id;
                    }
                    log(`[memory-sqlite] 单人画像语义归纳降级为本地规则${dlqId ? ` (已入 DLQ #${dlqId})` : ''}: ${llmFallbackReason}`);
                }
            }
            else {
                insufficientEvents = true;
            }
        }
        else {
            insufficientEvents = true;
        }
    }
    return { insufficientEvents, llmFallbackReason, page, llmResult, dlqId };
}
function batchCounters(result, previous) {
    return { count: result.processedGroupEvents ?? result.processedPrivateEvents ?? 0,
        pending: result.pendingGroupEvents ?? result.pendingPrivateEvents ?? previous };
}
function recordPage({ db }, profiles, prepared, inferred, res) {
    const { selectProfileForConsolidation, privatePendingCount } = profiles;
    const { gid, uid } = prepared;
    const { page, llmFallbackReason, insufficientEvents } = inferred;
    // Failed, filtered, hollow and stale results never consume history.
    if (page && res?.ok && res.mode === 'llm' && !llmFallbackReason && !insufficientEvents) {
        const curAfter = selectProfileForConsolidation(gid, uid);
        if (curAfter) {
            db.prepareCached(`INSERT INTO member_consolidation_watermarks(group_id,user_id,profile_gen,last_event_id) VALUES(?,?,?,?)
          ON CONFLICT(group_id,user_id) DO UPDATE SET profile_gen=excluded.profile_gen,last_event_id=excluded.last_event_id`).run(gid, uid, String(curAfter.profile_gen || ''), page.end);
            if (prepared.isPrivate) {
                res.processedPrivateEvents = page.bundle.ownEvents.length;
                res.pendingPrivateEvents = privatePendingCount(gid, uid, page.end);
            }
            else {
                res.processedGroupEvents = page.bundle.ownEvents.length;
                res.pendingGroupEvents = profiles.groupPendingCount(gid, uid, page.end);
            }
        }
    }
    else if (page && res?.ok) {
        if (prepared.isPrivate)
            res.pendingPrivateEvents = privatePendingCount(gid, uid, page.cursor);
        else
            res.pendingGroupEvents = profiles.groupPendingCount(gid, uid, page.cursor);
    }
}
function finishMember(ports, profiles, consolidateMember, prepared, inferred) {
    const { privateCursor } = profiles;
    const { requireLlmEvents, isSyntheticBootstrap, gid, uid, startDeleteEpoch, commitProfileGen, nowMs, forceOverwrite, allowBootstrapPrivate, } = prepared;
    const { insufficientEvents, llmFallbackReason, page, llmResult, dlqId } = inferred;
    const { getProfileDeleteEpoch = () => 0, rebuildWikiPages } = ports;
    if (requireLlmEvents && insufficientEvents) {
        return {
            ok: true,
            mode: 'skipped',
            noEvents: true,
            insufficientEvents: true,
            tagsAdded: 0,
            factsAdded: 0,
            addedFacts: [],
        };
    }
    // 从缺行开始的私聊整理若模型调用异常，不强行落库半成品档案，也不解除好友隐藏
    if (isSyntheticBootstrap && llmFallbackReason) {
        return {
            ok: false,
            reason: 'llm_failed_no_bootstrap',
            error: `AI 整理暂不可用，未新建私聊档案：${llmFallbackReason}`,
            llmFallbackReason,
            tagsAdded: 0,
            factsAdded: 0,
            addedFacts: [],
        };
    }
    // 缺行整理期间若用户显式删除/隐藏了该好友，取消建档，避免撤销删除操作
    if (isSyntheticBootstrap && (Number(getProfileDeleteEpoch(gid, uid)) || 0) !== startDeleteEpoch) {
        return {
            ok: false,
            reason: 'profile_deleted',
            error: '该成员私聊画像档案在整理期间已被删除，已取消建档',
            tagsAdded: 0,
            factsAdded: 0,
            addedFacts: [],
        };
    }
    // 已有行在提交阶段严禁再次补建且校验 profile_gen；缺行请求在提交前亦要求仍为缺行，防止并发新建被旧上下文覆盖
    if (page && !isSyntheticBootstrap && privateCursor(gid, uid, commitProfileGen) !== page.cursor)
        return {
            ok: false,
            reason: 'page_already_processed',
            error: '本批聊天历史已由其他整理请求处理，请重试',
            factsAdded: 0,
            tagsAdded: 0,
        };
    const res = consolidateMember({
        groupId: gid,
        userId: uid,
        nowMs,
        llmResult,
        forceOverwrite,
        allowBootstrapPrivate: isSyntheticBootstrap && allowBootstrapPrivate,
        requireAbsentBeforeBootstrap: isSyntheticBootstrap,
        expectedProfileGen: commitProfileGen,
        pageBundle: page?.bundle || null,
    });
    recordPage(ports, profiles, prepared, inferred, res);
    if (insufficientEvents && res && typeof res === 'object') {
        res.insufficientEvents = true;
    }
    if (llmFallbackReason) {
        res.llmFallbackReason = llmFallbackReason;
        if (dlqId)
            res.dlqId = dlqId;
    }
    if (res?.ok) {
        try {
            rebuildWikiPages({ nowMs, maxPages: 16 });
        }
        catch (error) {
            recordOperationFailure('memory.consolidation', 'rebuildMemberWiki', error);
        }
    }
    return res;
}
export function createMemberConsolidators(ports, profiles, queries) {
    const consolidateMember = createMemberWriter(ports, profiles, queries);
    const { unpinProfileDeleteEpoch = () => { } } = ports;
    /**
     * 异步单人画像整理：自动采集本人发言 + 群聊互动上下文送入 LLM 深度归纳；失败时回退增强版 0 Token 规则。
     */
    async function processPage(options = {}) {
        const prepared = prepareMember(ports, profiles, options);
        if (prepared.ok !== undefined)
            return prepared;
        const { isSyntheticBootstrap, gid, uid } = prepared;
        try {
            const inferred = await inferMember(ports, profiles, queries, prepared);
            if (inferred.ok !== undefined)
                return inferred;
            if (!inferred.page || isSyntheticBootstrap)
                return finishMember(ports, profiles, consolidateMember, prepared, inferred);
            ports.db.exec('SAVEPOINT member_page');
            try {
                const result = finishMember(ports, profiles, consolidateMember, prepared, inferred);
                if (!result.ok)
                    ports.db.exec('ROLLBACK TO member_page');
                ports.db.exec('RELEASE member_page');
                return result;
            }
            catch (error) {
                ports.db.exec('ROLLBACK TO member_page; RELEASE member_page');
                throw error;
            }
        }
        finally {
            if (isSyntheticBootstrap) {
                try {
                    unpinProfileDeleteEpoch(gid, uid);
                }
                catch (error) {
                    recordOperationFailure('memory.consolidation', 'unpinProfileEpoch', error);
                }
            }
        }
    }
    const busy = new Set();
    async function consolidateMemberAsync(options = {}) {
        const gid = normalizeProfileGroupId(options.groupId);
        const raw = String(options.userId || '').trim();
        const uid = raw.startsWith('name:') ? raw : raw.replace(/\D/g, '') || raw;
        if (!gid || !uid || ports.isClosed())
            return { ok: false, tagsAdded: 0 };
        const key = JSON.stringify([gid, uid]);
        if (busy.has(key))
            return { ok: false, reason: 'member_busy', error: '该成员正在整理，请稍后重试', tagsAdded: 0 };
        busy.add(key);
        try {
            const initial = profiles.selectProfileForConsolidation(gid, uid);
            if (options.resetWatermark && options.forceOverwrite && options.llmConsolidate && initial) {
                ports.db.prepareCached('DELETE FROM member_consolidation_watermarks WHERE group_id=? AND user_id=? AND profile_gen=?')
                    .run(gid, uid, initial.profile_gen);
            }
            if (!options.drainAllBatches || !options.llmConsolidate)
                return await processPage(options);
            return await drain(options, gid, uid);
        }
        finally {
            busy.delete(key);
        }
    }
    async function drain(options, gid, uid) {
        let batchesProcessed = 0, totalProcessedEvents = 0, remaining = 0, tagsAdded = 0, factsAdded = 0;
        const addedFacts = [];
        let expectedProfileGen = options.expectedProfileGen || '';
        const limit = Math.max(1, Math.min(25, Math.floor(Number(options.maxBatches) || 25)));
        let result = { ok: false, tagsAdded: 0 };
        for (let i = 1; i <= limit; i++) {
            result = await processPage({ ...options, expectedProfileGen, batchIndex: i, requireLlmEvents: true });
            tagsAdded += result.tagsAdded;
            factsAdded += result.factsAdded || 0;
            addedFacts.push(...result.addedFacts || []);
            const { count, pending } = batchCounters(result, remaining);
            remaining = pending;
            if (!result.ok || !count)
                break;
            totalProcessedEvents += count;
            batchesProcessed++;
            if (!expectedProfileGen)
                expectedProfileGen = profiles.selectProfileForConsolidation(gid, uid)?.profile_gen || '';
            options.onProgress?.({ batchesProcessed, totalProcessedEvents, remaining });
            if (!remaining)
                break;
        }
        return { ...result, tagsAdded, factsAdded, addedFacts, batchesProcessed, totalProcessedEvents, remaining };
    }
    return { consolidateMember, consolidateMemberAsync };
}
