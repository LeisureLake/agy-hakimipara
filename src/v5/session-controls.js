import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { normalizeContextGuardConfig } from '../agy-client.js';
export async function getContextGuard({ req, sendJson, isAgyBackend, api, cfg, readBody, ROOT, readConfigObject, atomicWriteJson, log, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (req.method === 'GET') {
        sendJson({
            ok: true,
            contextGuard: isAgyBackend && typeof api.getContextGuard === 'function'
                ? api.getContextGuard()
                : normalizeContextGuardConfig(cfg.agy?.contextGuard),
        });
        return true;
    }
    const body = await readBody();
    const incoming = body && typeof body.contextGuard === 'object' && body.contextGuard ? body.contextGuard : body;
    const nextGuard = normalizeContextGuardConfig({ ...(cfg.agy?.contextGuard ?? {}), ...incoming });
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.agy = { ...(file.agy ?? {}), contextGuard: nextGuard };
    atomicWriteJson(configFile, file);
    if (!cfg.agy || typeof cfg.agy !== 'object')
        cfg.agy = {};
    cfg.agy.contextGuard = nextGuard;
    if (isAgyBackend && typeof api.setContextGuard === 'function') {
        api.setContextGuard(nextGuard);
    }
    log(`控制台：已更新 AstrBot 上下文定量换新护栏 (enabled=${nextGuard.enabled}, maxTokens=${nextGuard.maxContextTokens}, maxTurns=${nextGuard.maxTurnsPerConv}, idleMin=${nextGuard.idleResetMinutes})`);
    sendJson({ ok: true, contextGuard: nextGuard });
    return true;
}
async function prepareCompactTargets(api, state, target) {
    const entries = target ? [] : Object.entries(state.sessions);
    if (target) {
        const sid = state.sessions[target] || (target.startsWith('bili-') ? target : '');
        if (!sid)
            return entries;
        entries.push([target, sid]);
        await api.preparePromptTokens?.(sid);
    }
    else {
        for (const ls of api.getLiveStatus?.()?.sessions ?? []) {
            const sid = String(ls?.sessionId || '');
            if (sid.startsWith('bili-'))
                entries.push([sid, sid]);
        }
        if (entries.length)
            await api.preparePromptTokens?.();
    }
    return entries.filter(([key, id]) => state.sessions[key] === id || (key === id && key.startsWith('bili-')));
}
export async function postContextGuardCompact({ req, sendJson, isAgyBackend, api, readBody, state, cfg, log, appendActivity, ctx, }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    if (!isAgyBackend || typeof api.rotateSessionConversation !== 'function') {
        sendJson({ ok: false, error: '当前后端不支持上下文定量换新' }, 400);
        return true;
    }
    const body = await readBody();
    const targetKey = String(body?.key || '').trim();
    const compactAll = body?.all === true || !targetKey;
    const onlyOver = body?.onlyOverThreshold === true;
    const guardCfg = api.getContextGuard();
    const compacted = [];
    const skipped = [];
    const candidates = await prepareCompactTargets(api, state, compactAll ? '' : targetKey);
    for (const [k, sid] of candidates) {
        const stats = api.getSessionContextStats(sid);
        if (onlyOver &&
            stats.lastPromptTokens < guardCfg.maxContextTokens &&
            stats.convTurns < guardCfg.maxTurnsPerConv) {
            skipped.push({ key: k, reason: 'below_threshold' });
            continue;
        }
        if (body?.inPlace === true && typeof api.compactSessionInPlace === 'function') {
            const rIn = await api.compactSessionInPlace(sid, { compactCfg: cfg.agy?.privateCompact ?? {} });
            if (rIn?.ok) {
                compacted.push({
                    key: k,
                    inPlace: true,
                    count: rIn.count,
                    conversationId: rIn.conversationId,
                });
                log(`[context-guard] 🗜️ 管理员手动原地压缩 ${k}（保留原会话 ${rIn.conversationId}，第 ${rIn.count} 次）`);
                appendActivity(`${k} 已原地压缩检查点（不换会话，第 ${rIn.count} 次）`);
            }
            else {
                skipped.push({ key: k, reason: rIn?.reason || rIn?.error || 'in_place_compact_failed' });
            }
            continue;
        }
        const r = api.rotateSessionConversation(sid, '管理员手动无损瘦身');
        if (r.rotated) {
            ctx.pendingCarryoverReasons.set(k, r.reason);
            compacted.push({
                key: k,
                prevTokens: r.prevTokens,
                prevTurns: r.prevTurns,
                rotationCount: r.rotationCount,
            });
            log(`[context-guard] 🧹 管理员手动无损瘦身 ${k} (释放 ${(r.prevTokens / 1000).toFixed(1)}k 上下文，保留长期记忆与角色卡)`);
            appendActivity(`${k} 已无损瘦身换新（释放 ${(r.prevTokens / 1000).toFixed(1)}k 上下文）`);
        }
        else {
            skipped.push({ key: k, reason: r.reason });
        }
    }
    sendJson({ ok: true, compactedCount: compacted.length, compacted, skipped });
    return true;
}
export async function getPending({ ctx, sendJson }) {
    const list = [];
    for (const [key, p] of ctx.pending.entries()) {
        list.push({
            key,
            kind: p.kind,
            sessionId: p.sessionId,
            ...(p.kind === 'approval' ? { toolName: p.toolName, reason: p.reason, approvalId: p.approvalId } : {}),
            ...(p.kind === 'question' ? { questions: p.questions } : {}),
        });
    }
    sendJson({ pending: list });
    return true;
}
export async function postLiveAbort({ readBody, sendJson, ctx, state, isAgyBackend, api, withTimeout, DSH_CONTROL_TIMEOUT_MS, log, }) {
    const body = await readBody();
    const key = String(body.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    ctx.extensionManager?.interruptReplyDelivery?.();
    const altAbortKey = key.startsWith('qq:')
        ? key.slice(3)
        : !key.includes(':')
            ? ''
            : key.startsWith('group:') || key.startsWith('private:')
                ? `qq:${key}`
                : '';
    let sessionId = state.sessions[key] || (altAbortKey ? state.sessions[altAbortKey] : '') || '';
    if (!sessionId && isAgyBackend && typeof api.getLiveStatus === 'function') {
        const match = (api.getLiveStatus()?.sessions ?? []).find((s) => s?.key === key);
        if (match?.sessionId)
            sessionId = String(match.sessionId);
    }
    let stopped = false;
    if (sessionId) {
        try {
            const r = await withTimeout(api.stopSessionWork(sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork');
            if (typeof r === 'boolean')
                stopped = r;
            else if (typeof r?.stopped === 'boolean')
                stopped = r.stopped || (typeof r?.removed === 'number' && r.removed > 0);
            else if (r?.result?.ok)
                stopped = r.result.value?.stopped !== false;
            else if (typeof r?.removed === 'number')
                stopped = r.removed > 0;
            else
                stopped = true;
        }
        catch (failure) {
            const error = failure;
            log(`控制台：中止会话 ${key} (${sessionId}) 失败: ${error?.message ?? error}`);
            sendJson({ ok: false, error: error?.message ?? '中止失败' }, 500);
            return true;
        }
    }
    ctx.pendingWakeKeys?.delete?.(key);
    ctx.disarmPendingWakeLease?.(key);
    ctx.resetSendChain?.(key);
    log(`控制台：请求中止回合 (${key}，stopped=${stopped}，已同步释放唤醒锁与发送链)`);
    sendJson({ ok: true, key, stopped });
    return true;
}
export async function postSessionReset({ readBody, ctx, state, sendJson, withTimeout, api, DSH_CONTROL_TIMEOUT_MS, log, }) {
    const body = await readBody();
    const rawKey = String(body.key ?? '').trim();
    const key = (typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) : '') || rawKey;
    const oldSessionId = (key && state.sessions?.[key]) || (rawKey && state.sessions?.[rawKey]) || '';
    const resetKeys = rawKey && rawKey !== key ? [key, rawKey] : [key];
    const hasV2ConversationForReset = resetKeys.some((candidate) => candidate && ctx.socialV2?.conversations?.has?.(candidate));
    if (!key || (!oldSessionId && !hasV2ConversationForReset)) {
        sendJson({ ok: false, error: '会话不存在' }, 404);
        return true;
    }
    ctx.ownerContext?.resetSession?.(key);
    if (!ctx.__isDomainContextFacade &&
        typeof ctx.setSessionEpoch === 'function' &&
        typeof ctx.getSessionEpoch === 'function') {
        ctx.setSessionEpoch((Number(ctx.getSessionEpoch()) || 0) + 1);
    }
    else {
        ctx.sessionEpoch = (Number(ctx.sessionEpoch) || 0) + 1;
    }
    for (const candidateKey of resetKeys) {
        delete state.sessions?.[candidateKey];
        if (state.sessionPolicies)
            delete state.sessionPolicies[candidateKey];
        const pe = ctx.pending?.get?.(candidateKey);
        if (pe) {
            clearTimeout(pe.timer);
            ctx.cancelPendingEntry?.(pe).catch((cause) => fallbackChannel.publish('v5.session-controls:notify:postSessionReset.cancelPendingEntry', cause));
        }
        ctx.pending?.delete?.(candidateKey);
        ctx.queued?.delete?.(candidateKey);
        ctx.queuedHintAt?.delete?.(candidateKey);
        ctx.sessionPromises?.delete?.(candidateKey);
        ctx.drainPromptQueue?.(candidateKey, '会话已重置');
        ctx.social?.recentMessages?.delete?.(candidateKey);
        ctx.messageMediaStore?.delete?.(candidateKey);
        ctx.social?.pendingSummaries?.delete?.(candidateKey);
        ctx.social?.states?.delete?.(candidateKey);
        ctx.social?.silentContext?.delete?.(candidateKey);
        ctx.slangWindows?.delete?.(candidateKey);
        ctx.slangExtractionCooldowns?.delete?.(candidateKey);
        ctx.slangSubmitTimes?.delete?.(candidateKey);
        ctx.selfRefShownSessions?.delete?.(candidateKey);
        ctx.activeTurnReadOnlyLeases?.delete?.(candidateKey);
        ctx.hostLookupUsedKeys?.delete?.(candidateKey);
        ctx.factCheckAutoCooldown?.delete?.(candidateKey);
        ctx.pendingFactCheckPrevCooldown?.delete?.(candidateKey);
        ctx.pendingFactCheckByKey?.delete?.(candidateKey);
        ctx.pendingCarryoverReasons?.delete?.(candidateKey);
        ctx.feedbackTimes?.delete?.(candidateKey);
        ctx.cancelSocialTimers?.(candidateKey);
        ctx.clearSocialV2Timers?.(candidateKey);
        ctx.pendingWakeKeys?.delete?.(candidateKey);
        ctx.disarmPendingWakeLease?.(candidateKey);
        ctx.resetSendChain?.(candidateKey);
        ctx.wakeConfigUpdatedKeys?.delete?.(candidateKey);
        ctx.markReadCalledKeys?.delete?.(candidateKey);
        ctx.wakeConfigMissCount?.delete?.(candidateKey);
        ctx.forgetAgentToken?.(candidateKey);
        ctx.socialV2?.conversations?.delete?.(candidateKey);
        ctx.seenForwardIds?.delete?.(candidateKey);
        ctx.sessionRegistry?.cleanupSession?.({
            key: candidateKey,
            sessionId: oldSessionId || undefined,
            preserveTransport: true,
        });
    }
    if (oldSessionId) {
        ctx.modelAppliedSessions?.delete?.(oldSessionId);
        ctx.reverse?.delete?.(oldSessionId);
        ctx.forgetDeliveryCursor?.(oldSessionId);
        ctx.collectors?.delete?.(oldSessionId);
        ctx.sendToolSucceededSessions?.delete?.(oldSessionId);
        ctx.pendingSendToolCalls?.delete?.(oldSessionId);
        ctx.v2TurnStartAt?.delete?.(oldSessionId);
        ctx.turnLeaseNoted?.delete?.(oldSessionId);
        ctx.toolCallNames?.delete?.(oldSessionId);
        ctx.social?.silentTurns?.delete?.(oldSessionId);
        ctx.social?.exitingSessions?.delete?.(oldSessionId);
    }
    ctx.sessionRegistry?.sweepBoundedStores?.();
    ctx.saveSocialV2State?.();
    ctx.saveState?.();
    if (oldSessionId) {
        try {
            await withTimeout(api.stopSessionWork(oldSessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork');
        }
        catch (failure) {
            const error = failure;
            log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；请在 DSH 检查旧任务`);
        }
        try {
            await withTimeout(api.workspace.archiveSession({ sessionId: oldSessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.withTimeout', cause);
        }
    }
    log(`控制台：已清除会话上下文 ${key}（旧会话 ${oldSessionId || 'v2-only'} 已清理）`);
    sendJson({ ok: true, key, archived: oldSessionId || null });
    return true;
}
