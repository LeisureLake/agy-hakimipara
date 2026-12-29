import { normalizeProfileGroupId, memberRoleScope, memoryRoleName } from '../memory/text-and-member-heuristics.js';
import { postMemoryV2Fact, postMemoryV2FactUpdate, postMemoryV2HabitReview, postMemoryV2TopicApproval, postMemoryV2FactUndoSupersede, postMemoryV2AffectionSet, postMemoryV2AffectionEval, postMemoryV2MemberConsolidate, memberJobStatus, postMemoryV2Relation, postMemoryV2GroupSummary, postMemoryV2ConflictResolve, postMemoryV2SelfFactDelete, } from '../v5/memory-edits.js';
import { getMemoryV2Events, getMemoryV2Dlq, postMemoryV2DlqReplay, postMemoryV2DlqDiscard, getMemoryV2Wiki, getMemoryV2Recalls, getMemoryV2Preview, getMemoryV2V20Hub, postMemoryV2Promise, postMemoryV2SpecialDay, postMemoryV2WordGraphRebuild, } from '../v5/memory-recall-tools.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * SQLite 分层记忆、三维权限矩阵与沉默判官 HTTP 路由模块 (src/routes/memory-v2.js)
 */
import { maskSemanticAuxConfig as maskSemanticConfig, normalizeSemanticAuxConfig as normalizeSemanticConfig } from '../semantic-backend.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
import path from 'node:path';
import { normalizeAffectionConfig } from '../affection-system.js';
import { contactCompositeKey } from '../platform-key.js';
import { createModelEdits, handleSettings, handleModelHub, handleSemanticAux, } from '../v5/memory-model-routes.js';
import { handleMemoryLinks } from '../v5/memory-link-routes.js';
import { isPrivateProfile, profilePlatform, getMemoryV2Overview, handleMemoryV2Growth, isDismissedFriend, getMemoryV2Affection, postMemoryV2ProfileDelete, getMemoryV2MemberDetail, getMemoryV2Starmap, } from '../v5/memory-contact-routes.js';
async function postMemoryV2Profile({ readBody, ctx, getMemContactsCached, sendJson, sqliteMemory, restorePrivateFriend, }) {
    const body = await readBody();
    const targetGroupId = normalizeProfileGroupId(body?.groupId);
    const targetUserId = String(body?.userId || '').trim();
    // 群成员的 dm_* 字段也会同步写入同平台私聊行，检查必须早于整次 upsert。
    const writesDm = isPrivateProfile(targetGroupId) ||
        ['dmNickname', 'dmRelation', 'dmSummary'].some((key) => body?.[key] !== undefined);
    const platform = profilePlatform(targetGroupId);
    let restore = false;
    if (writesDm) {
        const contacts = ctx.memContactsCache;
        const cached = contacts?.hydrated ? contacts : await getMemContactsCached?.();
        if (isDismissedFriend(cached?.dismissedFriendUids, platform, targetUserId)) {
            // 旧版 QQ 手动重建只提交昵称和摘要。缺少 autoSave 的单字段编辑不代表恢复。
            const legacyQq = targetGroupId === 'private' &&
                body.nickname &&
                body.summary &&
                Object.keys(body).every((key) => ['groupId', 'userId', 'nickname', 'summary'].includes(key));
            restore = body.autoSave !== true && (body.restorePrivate === true || Boolean(legacyQq));
            if (!restore) {
                sendJson({ ok: false, restoreRequired: true, error: '该私聊档案已隐藏，请刷新后再编辑' }, 409);
                return true;
            }
        }
    }
    const ok = sqliteMemory.upsertProfile({
        groupId: targetGroupId,
        userId: targetUserId,
        nickname: body?.nickname !== undefined ? String(body.nickname || '').trim() : undefined,
        summary: body?.summary !== undefined ? String(body.summary || '').trim() : undefined,
        tags: Array.isArray(body?.tags) ? body.tags : null,
        aliases: Array.isArray(body?.aliases) ? body.aliases : null,
        ...(body?.relation !== undefined ? { relation: body.relation } : {}),
        ...(body?.dmNickname !== undefined ? { dmNickname: body.dmNickname } : {}),
        ...(body?.dmRelation !== undefined ? { dmRelation: body.dmRelation } : {}),
        ...(body?.dmSummary !== undefined ? { dmSummary: body.dmSummary } : {}),
        jokes: Array.isArray(body?.jokes) ? body.jokes : null,
        archivedJokes: Array.isArray(body?.archivedJokes) ? body.archivedJokes : null,
        ...(body?.affinity !== undefined ? { affinity: body.affinity } : {}),
        ...(body?.affinityLocked !== undefined ? { affinityLocked: body.affinityLocked } : {}),
        ...(body?.affinityNote !== undefined ? { affinityNote: body.affinityNote } : {}),
    });
    const warning = ok && restore
        ? restorePrivateFriend(platform === 'wechat' ? 'wechat:private' : 'private', targetUserId)
        : undefined;
    sendJson({ ok, ...(warning && { warning }) }, ok ? 200 : 400);
    return true;
}
function createFlushQueue(sqliteMemory) {
    // 进程内记录 /api/memory-v2/flush 的无可用语料跳过状态、瞬时失败退避与轮转游标，避免坏候选长期霸占前 3 槽位饿死其他成员
    const FLUSH_ERROR_BACKOFF_MS = 5 * 60_000;
    const FLUSH_NO_EVENTS_TTL_MS = 30 * 60_000;
    const FLUSH_CACHE_LIMIT = 500;
    const flushNoEventsState = new Map();
    const flushErrorBackoff = new Map();
    let flushNextScanKey = '';
    const putBoundedMap = (map, key, val) => {
        map.delete(key);
        map.set(key, val);
        if (map.size > FLUSH_CACHE_LIMIT) {
            const oldestKey = map.keys().next().value;
            if (oldestKey !== undefined)
                map.delete(oldestKey);
        }
    };
    const autoSummaryRe = /^(?:私聊好友|私聊常联系好友|私聊认识的好友|高频互动活跃群友|熟识群友|群里冒泡群友|群聊成员)(?:（群内常称[^）]*）)?（累计 \d+ 条发言/;
    const isPrioritySummary = (p) => {
        const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
        const sum = String((isPriv ? p?.dmSummary : p?.summary) || '').trim();
        return !sum || autoSummaryRe.test(sum);
    };
    const isNeedsUpgrade = (p) => {
        const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
        const src = String((isPriv ? p?.dmSummarySource : p?.summarySource) || '');
        return src !== 'llm';
    };
    const profileKeyOf = (p) => `${String(p?.groupId || '')}:${String(p?.userId || '')}`;
    const isErrorBackedOff = (p, nowTs) => {
        const entry = flushErrorBackoff.get(profileKeyOf(p));
        if (!entry)
            return false;
        const curSeen = Number(p?.lastSeenAt) || 0;
        if (curSeen > entry.lastSeenAt || nowTs - entry.attemptedAt >= FLUSH_ERROR_BACKOFF_MS) {
            flushErrorBackoff.delete(profileKeyOf(p));
            return false;
        }
        return true;
    };
    const isNoEventsCached = (p, nowTs) => {
        const key = profileKeyOf(p);
        const skipEntry = flushNoEventsState.get(key);
        if (!skipEntry)
            return false;
        const curSeen = Number(p?.lastSeenAt) || 0;
        if (curSeen <= skipEntry.lastSeenAt && nowTs - skipEntry.attemptedAt < FLUSH_NO_EVENTS_TTL_MS) {
            return true;
        }
        flushNoEventsState.delete(key);
        return false;
    };
    // 返回不因无语料缓存而删元素的稳定队列，避免缓存淘汰引发游标坐标漂移
    const collectStableFlushQueue = (nowTs) => {
        const rawList = typeof sqliteMemory.listStaleProfilesForConsolidation === 'function'
            ? sqliteMemory.listStaleProfilesForConsolidation({ minMsgCount: 5 })
            : sqliteMemory.listProfiles({ limit: 300 }).filter((p) => {
                if ((Number(p?.msgCount) || 0) < 5)
                    return false;
                const isPriv = p?.groupId === 'private' || p?.groupId === 'wechat:private';
                const src = String((isPriv ? p?.dmSummarySource : p?.summarySource) || '');
                if (src === 'manual')
                    return false;
                const lastSeenAt = Number(p?.lastSeenAt) || 0;
                const consolidatedAt = Number(p?.consolidatedAt) || 0;
                return isPrioritySummary(p) || src !== 'llm' || (lastSeenAt > 0 && lastSeenAt > consolidatedAt);
            });
        return rawList.sort((a, b) => Number(isErrorBackedOff(a, nowTs)) - Number(isErrorBackedOff(b, nowTs)) ||
            Number(isPrioritySummary(b)) - Number(isPrioritySummary(a)) ||
            Number(isNeedsUpgrade(b)) - Number(isNeedsUpgrade(a)) ||
            (Number(a?.consolidatedAt) || 0) - (Number(b?.consolidatedAt) || 0) ||
            (Number(b?.lastSeenAt) || 0) - (Number(a?.lastSeenAt) || 0) ||
            profileKeyOf(a).localeCompare(profileKeyOf(b)));
    };
    return {
        flushErrorBackoff,
        flushNoEventsState,
        putBoundedMap,
        profileKeyOf,
        isNoEventsCached,
        collectStableFlushQueue,
        isErrorBackedOff,
        get cursor() {
            return flushNextScanKey;
        },
        set cursor(value) {
            flushNextScanKey = value;
        },
    };
}
async function handleFlush({ cfg, ctx, sqliteMemory, semanticAux, embedRecentMemberFacts, sendJson, queue, }) {
    const { flushErrorBackoff, flushNoEventsState, putBoundedMap, profileKeyOf, isNoEventsCached, collectStableFlushQueue, isErrorBackedOff, } = queue;
    const base = typeof sqliteMemory.flushBacklogAsync === 'function'
        ? await sqliteMemory.flushBacklogAsync()
        : sqliteMemory.flushBacklog();
    const sc = cfg?.semanticAux || {};
    const canUseLlm = typeof semanticAux?.consolidateMemberProfileWithLlm === 'function' &&
        (sc.backend !== 'openai-compatible' || Boolean(String(sc.openaiBaseUrl || '').trim()));
    const canScanProfiles = typeof sqliteMemory.listStaleProfilesForConsolidation === 'function' ||
        typeof sqliteMemory.listProfiles === 'function';
    const deepChecked = Boolean(base?.ok && canUseLlm && canScanProfiles);
    let deepConsolidated = 0;
    let deepPendingProfiles = 0;
    if (deepChecked) {
        const scanNow = Date.now();
        const stableQueue = collectStableFlushQueue(scanNow);
        const MAX_LLM_ATTEMPTS = 3;
        const MAX_PROBES = 200;
        let startIdx = 0;
        if (queue.cursor && stableQueue.length > 0) {
            const nextIdx = stableQueue.findIndex((x) => profileKeyOf(x) === queue.cursor);
            if (nextIdx >= 0 &&
                !(isErrorBackedOff(stableQueue[nextIdx], scanNow) && !isErrorBackedOff(stableQueue[0], scanNow))) {
                startIdx = nextIdx;
            }
        }
        let llmAttempts = 0;
        let probes = 0;
        let visited = 0;
        for (; visited < stableQueue.length && probes < MAX_PROBES && llmAttempts < MAX_LLM_ATTEMPTS; visited += 1) {
            const idx = (startIdx + visited) % stableQueue.length;
            const p = stableQueue[idx];
            const key = profileKeyOf(p);
            if (isNoEventsCached(p, scanNow))
                continue;
            probes += 1;
            const lastSeenAt = Number(p.lastSeenAt) || 0;
            try {
                const cr = await sqliteMemory.consolidateMemberAsync({
                    groupId: p.groupId,
                    userId: p.userId,
                    // Flush owns one page per member so the next scan sees the committed cursor.
                    drainAllBatches: true,
                    maxBatches: 1,
                    requireLlmEvents: true,
                    llmConsolidate: (args) => semanticAux.consolidateMemberProfileWithLlm({
                        ...args,
                        roleName: memoryRoleName(ctx, memberRoleScope(args, p.groupId, p.userId)),
                    }),
                });
                if (cr?.insufficientEvents) {
                    putBoundedMap(flushNoEventsState, key, {
                        attemptedAt: Date.now(),
                        lastSeenAt,
                    });
                    continue;
                }
                llmAttempts += 1;
                if (cr?.ok && Number(cr.factsAdded) > 0) {
                    embedRecentMemberFacts(p.groupId, p.userId, cr.addedFacts);
                }
                if (cr?.ok && cr.mode === 'llm') {
                    deepConsolidated += 1;
                    flushNoEventsState.delete(key);
                    flushErrorBackoff.delete(key);
                }
                else {
                    putBoundedMap(flushErrorBackoff, key, {
                        attemptedAt: Date.now(),
                        lastSeenAt,
                    });
                }
            }
            catch {
                llmAttempts += 1;
                putBoundedMap(flushErrorBackoff, key, {
                    attemptedAt: Date.now(),
                    lastSeenAt,
                });
            }
        }
        if (visited >= stableQueue.length || stableQueue.length === 0) {
            queue.cursor = '';
        }
        else {
            const resumeItem = stableQueue[(startIdx + visited) % stableQueue.length];
            queue.cursor = resumeItem ? profileKeyOf(resumeItem) : '';
        }
        const afterNow = Date.now();
        deepPendingProfiles = collectStableFlushQueue(afterNow).filter((p) => !isNoEventsCached(p, afterNow)).length;
    }
    if (base?.sleep && deepConsolidated > 0) {
        base.sleep.updatedProfiles = (Number(base.sleep.updatedProfiles) || 0) + deepConsolidated;
    }
    if (base && typeof base === 'object') {
        Object.assign(base, { deepChecked, deepConsolidated, deepPendingProfiles });
    }
    sendJson(base);
    return true;
}
function resolveRoutePorts(ctx) {
    const { getCfg, ROOT, readConfigObject, atomicWriteJson, botPermissions, silenceJudge, sqliteMemory, semanticAux, normalizeSemanticAuxConfig: normFn = normalizeSemanticConfig, maskSemanticAuxConfig: maskFn = maskSemanticConfig, runSleepWithSemantic, embedSingleFactQuietly, currentEmbeddingModelLabel, getMemContactsCached, dismissFriendProfile = () => false, undismissFriendProfile = () => false, sanitizeDisplayName, getRoleName = (key) => memoryRoleName(ctx, key), log = () => { }, } = ctx;
    function restorePrivateFriend(gid, uid) {
        if (!uid || !isPrivateProfile(gid))
            return;
        try {
            // 兼容仅支持裸号的旧版通讯录实现。
            if (gid === 'private' && /^\d+$/.test(uid))
                undismissFriendProfile(uid);
            undismissFriendProfile(contactCompositeKey(profilePlatform(gid), uid));
        }
        catch {
            return '档案已写入，但未能解除隐藏。请检查通讯录快照写权限后重试。';
        }
    }
    const formatRouteMemberScope = (gid, uid) => {
        const cleanGid = String(gid || '').trim();
        const cleanUid = String(uid || '').trim();
        if (cleanGid === 'wechat:private')
            return `wechat:private:${cleanUid}`;
        if (cleanGid === 'private')
            return `private:${cleanUid}`;
        if (/^wechat:/i.test(cleanGid))
            return `wechat:group:${cleanGid.slice('wechat:'.length)}`;
        return `group:${cleanGid}`;
    };
    const embedRecentMemberFacts = (gid, uid, addedFacts = null) => {
        if (typeof embedSingleFactQuietly !== 'function')
            return;
        try {
            const seenIds = new Set();
            if (Array.isArray(addedFacts) && addedFacts.length > 0) {
                for (const f of addedFacts) {
                    if (f?.id && f?.content && !seenIds.has(f.id)) {
                        seenIds.add(f.id);
                        void embedSingleFactQuietly(f.id, f.content);
                    }
                }
            }
            const cleanGid = String(gid || '').trim();
            const cleanUid = String(uid || '').trim();
            const scopeNow = formatRouteMemberScope(cleanGid, cleanUid);
            const isPriv = cleanGid === 'private' || cleanGid === 'wechat:private';
            const validScopes = new Set([scopeNow, ...(!/^wechat:/i.test(scopeNow) ? [`qq:${scopeNow}`] : [])]);
            const det = sqliteMemory.getMemberDetail({ groupId: cleanGid, userId: cleanUid });
            const list = isPriv ? det?.dmFacts || [] : det?.publicFacts || [];
            for (const f of list
                .filter((x) => x?.id && x?.content && validScopes.has(String(x.scope || '')))
                .slice(0, 8)) {
                if (!seenIds.has(f.id)) {
                    seenIds.add(f.id);
                    void embedSingleFactQuietly(f.id, f.content);
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.memory-v2:fallback:embedRecentMemberFacts.Set', cause);
        }
    };
    return {
        ctx,
        getCfg,
        ROOT,
        readConfigObject,
        atomicWriteJson,
        botPermissions,
        silenceJudge,
        sqliteMemory,
        semanticAux,
        normFn,
        runSleepWithSemantic,
        embedSingleFactQuietly,
        currentEmbeddingModelLabel,
        getMemContactsCached,
        dismissFriendProfile,
        sanitizeDisplayName,
        getRoleName,
        log,
        restorePrivateFriend,
        formatRouteMemberScope,
        embedRecentMemberFacts,
        queue: createFlushQueue(sqliteMemory),
        ...createModelEdits(normFn, maskFn),
    };
}
/**
 * 创建权限矩阵 / 沉默判官 / SQLite 记忆路由处理器。
 * @param {object} ctx
 */
export function createMemoryV2Routes(ctx) {
    const ports = resolveRoutePorts(ctx);
    const { getCfg, ROOT } = ports;
    return async function handleMemoryV2Routes(req, _res, url, { readBody, sendJson }) {
        const cfg = getCfg();
        const input = { ...ports, req, url, readBody, sendJson, cfg };
        if (url.pathname === '/api/permissions' || url.pathname === '/api/silence-judge')
            return handleSettings(input);
        if (url.pathname === '/api/small-model-hub')
            return handleModelHub(input);
        if (url.pathname === '/api/semantic-aux' || url.pathname.startsWith('/api/semantic-aux/'))
            return handleSemanticAux(input);
        if (url.pathname.startsWith('/api/hakimi-heart/'))
            return handleHakimiHeart({ req, sendJson, ctx, ROOT, url, readBody });
        if (!url.pathname.startsWith('/api/memory-v2/'))
            return false;
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
            return true;
        }
        if (url.pathname === '/api/memory-v2/identity-links' || url.pathname === '/api/memory-v2/linked-groups')
            return handleMemoryLinks(input);
        if (req.method === 'POST' && url.pathname === '/api/memory-v2/flush')
            return handleFlush(input);
        return handleFacts(input);
    };
}
async function handleFacts(input) {
    const { req, url, sqliteMemory, getMemContactsCached, sanitizeDisplayName, ctx, sendJson, cfg, readBody, embedSingleFactQuietly, runSleepWithSemantic, } = input;
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/overview')
        return getMemoryV2Overview({
            url,
            sqliteMemory,
            getMemContactsCached,
            sanitizeDisplayName,
            ctx,
            sendJson,
            cfg,
        });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact')
        return postMemoryV2Fact({ readBody, sqliteMemory, embedSingleFactQuietly, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-update')
        return postMemoryV2FactUpdate({ readBody, sqliteMemory, sendJson });
    if (url.pathname === '/api/memory-v2/growth' && ['GET', 'POST'].includes(req.method ?? ''))
        return handleMemoryV2Growth({ sqliteMemory, sendJson, req, readBody, cfg });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/habit-review')
        return postMemoryV2HabitReview({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/topic-approval')
        return postMemoryV2TopicApproval({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-archive') {
        const body = await readBody();
        sendJson({ ok: sqliteMemory.archiveFact(body?.id ?? '') });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-restore') {
        const body = await readBody();
        sendJson({ ok: sqliteMemory.restoreFact(body?.id ?? '') });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-undo-supersede')
        return postMemoryV2FactUndoSupersede({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/fact-delete') {
        const body = await readBody();
        sendJson({ ok: sqliteMemory.deleteFact(body?.id ?? '') });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/sleep') {
        const result = typeof runSleepWithSemantic === 'function'
            ? await runSleepWithSemantic()
            : sqliteMemory.runSleepConsolidation();
        sendJson({ ok: true, result });
        return true;
    }
    return handleProfiles(input);
}
async function handleProfiles(input) {
    const { req, url, readBody, ctx, getMemContactsCached, sendJson, sqliteMemory, restorePrivateFriend, sanitizeDisplayName, cfg, ROOT, readConfigObject, atomicWriteJson, log, semanticAux, formatRouteMemberScope, getRoleName, dismissFriendProfile, embedRecentMemberFacts, } = input;
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/profile')
        return postMemoryV2Profile({
            readBody,
            ctx,
            getMemContactsCached,
            sendJson,
            sqliteMemory,
            restorePrivateFriend,
        });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/affection')
        return getMemoryV2Affection({
            url,
            sqliteMemory,
            getMemContactsCached,
            sanitizeDisplayName,
            sendJson,
            cfg,
        });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/config') {
        const body = await readBody();
        const next = normalizeAffectionConfig(body && typeof body === 'object' ? body : {}, cfg.socialV2?.affection);
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.socialV2 = { ...(file.socialV2 ?? {}), affection: next };
        atomicWriteJson(configFile, file);
        if (!cfg.socialV2 || typeof cfg.socialV2 !== 'object')
            cfg.socialV2 = {};
        cfg.socialV2.affection = next;
        sqliteMemory.setAffectionConfig?.(next);
        if (next.mergeAllUserAffection !== false) {
            try {
                sqliteMemory.mergeAllUsersAffectionNow?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.memory-v2:fallback:handleMemoryV2Routes.mergeAllUsersAffectionNow', cause);
            }
        }
        else if (next.mergeOwnerAffection !== false) {
            try {
                sqliteMemory.mergeOwnerAffectionNow?.();
            }
            catch (cause) {
                fallbackChannel.publish('routes.memory-v2:fallback:handleMemoryV2Routes.mergeOwnerAffectionNow', cause);
            }
        }
        log(`控制台：好感度系统参数已更新 (enabled=${next.enabled}, llm=${next.llmEvalEnabled}, damper>=${next.highDamperThreshold}×${next.highDamperMultiplier}, dailyMaxDrop=${next.dailyMaxDrop})`);
        sendJson({ ok: true, config: next });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/set')
        return postMemoryV2AffectionSet({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/affection/eval')
        return postMemoryV2AffectionEval({
            readBody,
            sendJson,
            sqliteMemory,
            semanticAux,
            formatRouteMemberScope,
            getRoleName,
            ctx,
        });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/profile-delete')
        return postMemoryV2ProfileDelete({ readBody, sqliteMemory, dismissFriendProfile, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/member-consolidate/status')
        return memberJobStatus(sqliteMemory, url.searchParams.get('taskId'), sendJson);
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/member-consolidate')
        return postMemoryV2MemberConsolidate({
            readBody,
            cfg,
            semanticAux,
            sqliteMemory,
            ctx,
            embedRecentMemberFacts,
            restorePrivateFriend,
            sendJson,
        });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/member-detail')
        return getMemoryV2MemberDetail({ url, sqliteMemory, getMemContactsCached, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/relation')
        return postMemoryV2Relation({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/relation-delete') {
        const body = await readBody();
        sendJson({ ok: sqliteMemory.deleteRelation(body?.id ?? '') });
        return true;
    }
    return handleGroupAndRecall(input);
}
async function handleGroupAndRecall(input) {
    const { url, req, sqliteMemory, ctx, cfg, sendJson, readBody, semanticAux, getMemContactsCached, sanitizeDisplayName, } = input;
    if (url.pathname === '/api/memory-v2/episodes') {
        if (req.method === 'GET') {
            const scope = url.searchParams.get('scope') || '';
            const page = sqliteMemory.episodes.timeline(scope, url.searchParams.get('q') || '', Number(url.searchParams.get('offset')));
            if (page.ok) {
                const key = scope.replace(/^qq:/, '');
                const bills = [key, 'qq:' + key].map((sessionKey) => ctx.runtimeDb?.queryDailyBill?.({ days: 1, sessionKey })?.totals);
                page.input = bills.reduce((sum, b) => sum + (b?.inputTokens || 0), 0);
                page.cached = bills.reduce((sum, b) => sum + (b?.cacheReadTokens || 0), 0);
                page.enabled =
                    cfg.socialV2?.memoryV2?.enabled !== false && cfg.socialV2?.memoryV2?.groupEpisodes !== false;
            }
            sendJson(page);
            return true;
        }
        if (req.method === 'POST') {
            const entry = await readBody();
            sendJson(sqliteMemory.episodes.manage({
                ...entry,
                id: typeof entry.id === 'number' ? entry.id : NaN,
                scope: entry.scope ?? '',
                action: entry.action ?? '',
            }));
            return true;
        }
    }
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/group-detail') {
        const scope = String(url.searchParams.get('scope') ?? 'global').trim();
        sendJson(sqliteMemory.getGroupDetail(scope));
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/group-summary')
        return postMemoryV2GroupSummary({ readBody, sqliteMemory, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/conflicts') {
        const status = String(url.searchParams.get('status') ?? 'pending').trim();
        sendJson({ ok: true, conflicts: sqliteMemory.listConflicts({ status }) });
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/conflict-resolve')
        return postMemoryV2ConflictResolve({ readBody, sqliteMemory, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/events')
        return getMemoryV2Events({ url, sendJson, sqliteMemory });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/dlq')
        return getMemoryV2Dlq({ url, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/dlq-replay')
        return postMemoryV2DlqReplay({ readBody, ctx, semanticAux, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/dlq-discard')
        return postMemoryV2DlqDiscard({ readBody, sqliteMemory, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/wiki')
        return getMemoryV2Wiki({ url, sqliteMemory, sendJson });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/starmap')
        return getMemoryV2Starmap({
            url,
            sqliteMemory,
            getMemContactsCached,
            sanitizeDisplayName,
            cfg,
            ctx,
            sendJson,
        });
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/recalls')
        return getMemoryV2Recalls({ url, sqliteMemory, sendJson });
    return handleRecallTools(input);
}
function handleRecallTools({ req, url, sqliteMemory, cfg, sendJson, readBody }) {
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/preview')
        return getMemoryV2Preview({ url, sqliteMemory, cfg, sendJson });
    function summarizeWordGraph(sc = '', wgQuery = '') {
        const targetSc = String(sc || '').trim();
        const wg = targetSc && typeof sqliteMemory.getWordGraph === 'function'
            ? sqliteMemory.getWordGraph(targetSc)
            : null;
        if (!wg) {
            return {
                scope: targetSc,
                hasGraph: false,
                wordCount: 0,
                edgeCount: 0,
                builtAt: 0,
                topEdges: [],
                expanded: [],
            };
        }
        const snap = wg.toSnapshot();
        const edges = Array.isArray(snap.edges) ? snap.edges : [];
        const q = String(wgQuery || '').trim();
        return {
            scope: targetSc,
            hasGraph: edges.length > 0,
            wordCount: wg.adj instanceof Map ? wg.adj.size : 0,
            edgeCount: edges.length,
            builtAt: Number(snap.builtAt) || 0,
            topEdges: edges.slice(0, 16).map((e) => ({
                a: e.a,
                b: e.b,
                co: e.co,
                dayCount: Array.isArray(e.days) ? e.days.length : 0,
                weight: e.weight,
            })),
            expanded: q ? wg.expandQuery(q, { topKPerWord: 5, maxTotal: 8, minWeight: 0.04 }) : [],
        };
    }
    if (req.method === 'GET' && url.pathname === '/api/memory-v2/v20-hub')
        return getMemoryV2V20Hub({ url, sqliteMemory, sendJson, summarizeWordGraph });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/self-fact-delete')
        return postMemoryV2SelfFactDelete({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/promise')
        return postMemoryV2Promise({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/special-day')
        return postMemoryV2SpecialDay({ readBody, sqliteMemory, sendJson });
    if (req.method === 'POST' && url.pathname === '/api/memory-v2/word-graph-rebuild')
        return postMemoryV2WordGraphRebuild({ readBody, sendJson, sqliteMemory, summarizeWordGraph });
    return false;
}
async function handleHakimiHeart({ req, sendJson, ctx, ROOT, url, readBody, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const builtinHeart = getOrCreateBuiltinHakimiHeart({
        stateDir: ctx.STATE_DIR || ROOT || '',
        log: ctx.log,
    });
    if (req.method === 'GET' && url.pathname === '/api/hakimi-heart/state') {
        sendJson(builtinHeart.getUiSnapshot({ id: String(url.searchParams.get('id') || '') }));
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/hakimi-heart/action') {
        const body = (await readBody()) || {};
        sendJson(builtinHeart.performUiAction({
            id: String(body.id || ''),
            action: String(body.action || ''),
            k: String(body.k || ''),
        }));
        return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/hakimi-heart/settings') {
        const body = (await readBody()) || {};
        sendJson({ ok: true, config: builtinHeart.updateConfig(body) });
        return true;
    }
    return false;
}
