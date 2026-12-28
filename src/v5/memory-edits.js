import { applyAffectionMood } from '../affection-mood.js';
import { normalizeProfileGroupId } from '../memory/text-and-member-heuristics.js';
export async function postMemoryV2Fact({ readBody, sqliteMemory, embedSingleFactQuietly, sendJson, }) {
    const body = await readBody();
    const res = sqliteMemory.addFact({
        scope: String(body?.scope || 'global').trim(),
        kind: String(body?.kind || 'fact').trim(),
        category: String(body?.category || '其他').trim(),
        factKey: String(body?.factKey || '').trim(),
        eventDate: String(body?.eventDate || '').trim(),
        ownerUid: String(body?.ownerUid || '').trim(),
        visibility: String(body?.visibility || 'public').trim(),
        noInject: Boolean(body?.noInject),
        content: String(body?.content || '').trim(),
        importance: Number(body?.importance) || 3,
        source: String(body?.source || '').trim(),
        ...(body?.autoSupersede !== undefined ? { autoSupersede: Boolean(body.autoSupersede) } : {}),
    });
    if (res?.ok && res?.id && typeof embedSingleFactQuietly === 'function') {
        void embedSingleFactQuietly(res.id, String(body?.content || '').trim());
    }
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2FactUpdate({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const res = sqliteMemory.updateFact({
        id: body?.id ?? '',
        ...(body?.content !== undefined ? { content: body.content } : {}),
        ...(body?.category !== undefined ? { category: body.category } : {}),
        ...(body?.kind !== undefined ? { kind: body.kind } : {}),
        ...(body?.importance !== undefined ? { importance: body.importance } : {}),
        ...(body?.factKey !== undefined ? { factKey: body.factKey } : {}),
        ...(body?.eventDate !== undefined ? { eventDate: body.eventDate } : {}),
        ...(body?.visibility !== undefined ? { visibility: body.visibility } : {}),
        ...(body?.noInject !== undefined ? { noInject: Boolean(body.noInject) } : {}),
    });
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2HabitReview({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const ok = typeof body?.id === 'number' &&
        typeof body?.action === 'string' &&
        sqliteMemory.reviewPrivateHabit(body.id, body.action);
    sendJson({ ok }, ok ? 200 : 400);
    return true;
}
export async function postMemoryV2TopicApproval({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const ok = typeof body?.id === 'number' &&
        typeof body?.enabled === 'boolean' &&
        sqliteMemory.setTopicApproval(body.id, body.enabled);
    sendJson({ ok }, ok ? 200 : 400);
    return true;
}
export async function postMemoryV2FactUndoSupersede({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const res = typeof sqliteMemory.undoSupersedeFact === 'function'
        ? sqliteMemory.undoSupersedeFact(body?.id ?? '')
        : { ok: false, reason: 'not_supported' };
    sendJson(res, res?.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2AffectionSet({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const res = sqliteMemory.setMemberAffection({
        groupId: String(body?.groupId || '').trim(),
        userId: String(body?.userId || '').trim(),
        nickname: String(body?.nickname || '').trim(),
        ...(body?.affinity !== undefined ? { affinity: body.affinity } : {}),
        ...(body?.trust !== undefined ? { trust: body.trust } : {}),
        ...(body?.intimacy !== undefined ? { intimacy: body.intimacy } : {}),
        ...(body?.locked !== undefined ? { locked: body.locked } : {}),
        ...(body?.note !== undefined ? { note: body.note } : {}),
        clearImprint: Boolean(body?.clearImprint),
        ...(body?.reason !== undefined ? { reason: body.reason } : {}),
    });
    sendJson(res, res?.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2AffectionEval({ readBody, sendJson, sqliteMemory, semanticAux, formatRouteMemberScope, getRoleName, ctx, }) {
    const body = await readBody();
    const groupId = String(body?.groupId || '').trim();
    const userId = String(body?.userId || '').trim();
    if (!groupId || !userId) {
        sendJson({ ok: false, error: '请指定 groupId 与 userId' }, 400);
        return true;
    }
    const det = sqliteMemory.getMemberDetail({ groupId, userId });
    if (det?.profile?.affinityLocked) {
        sendJson({ ok: false, locked: true, error: '该成员好感度已锁定，请先解锁后再运行 AI 自动评估' }, 409);
        return true;
    }
    if (!semanticAux || typeof semanticAux.evaluateAffectionWithLlm !== 'function') {
        sendJson({ ok: false, error: '语义评估客户端未就绪' }, 503);
        return true;
    }
    const isPrivEval = groupId === 'private' || groupId === 'wechat:private';
    const scope = formatRouteMemberScope(groupId, userId);
    let dialogueEvents = [];
    if (!isPrivEval && typeof sqliteMemory.collectMemberContextBundle === 'function') {
        const bundle = sqliteMemory.collectMemberContextBundle({
            groupId,
            userId,
            nickname: det?.profile?.nickname || '',
            ownLimit: 12,
            contextLimit: 24,
        });
        if (Array.isArray(bundle?.ownEvents) && bundle.ownEvents.length > 0) {
            dialogueEvents = Array.isArray(bundle.dialogueEvents) ? bundle.dialogueEvents : [];
        }
    }
    else {
        const hist = sqliteMemory.listHistoryPage?.({ scope, limit: 24 });
        dialogueEvents =
            Array.isArray(hist?.items) && hist.items.length > 0 ? hist.items : [...(det?.events || [])].reverse();
    }
    if (!dialogueEvents.length) {
        sendJson({ ok: false, error: '该成员近期无有效发言互动记录可供评估' }, 400);
        return true;
    }
    try {
        const evalOut = await semanticAux.evaluateAffectionWithLlm({
            roleName: typeof getRoleName === 'function' ? getRoleName(scope) : '哈基米',
            nickname: det?.profile?.nickname || userId,
            userId,
            currentScore: det?.profile?.affinity ?? 0,
            currentTrust: det?.profile?.trust ?? 0,
            currentIntimacy: det?.profile?.intimacy ?? 0,
            currentStage: det?.profile?.affinityStage?.label || '正常',
            dialogueEvents,
        });
        const applied = sqliteMemory.applyAffectionDelta({
            groupId,
            userId,
            nickname: det?.profile?.nickname || '',
            delta: evalOut.delta,
            trustDelta: evalOut.trustDelta,
            intimacyDelta: evalOut.intimacyDelta,
            emotionTag: evalOut.emotionTag,
            emotionLabel: evalOut.emotionLabel,
            milestone: evalOut.milestone,
            isFriendlyBanter: evalOut.isFriendlyBanter,
            reason: evalOut.reason,
            source: 'llm_webui',
        });
        applyAffectionMood(ctx.companionState, applied, evalOut.isFriendlyBanter);
        sendJson({ ok: true, evaluation: evalOut, result: applied });
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: `AI 好感评估失败：${err?.message ?? err}` }, 502, {
            safeError: true,
        });
    }
    return true;
}
export async function postMemoryV2MemberConsolidate({ readBody, cfg, semanticAux, sqliteMemory, ctx, embedRecentMemberFacts, restorePrivateFriend, sendJson, }) {
    const body = await readBody();
    const sc = cfg?.semanticAux || {};
    // 手动点击「整理画像」默认直接启用 AI 深度归纳（内置 Antigravity 通道零配置即用；若切换为 OpenAI 兼容接口则需已填 Base URL）
    const useSemantic = body?.ruleOnly !== true &&
        typeof semanticAux?.consolidateMemberProfileWithLlm === 'function' &&
        (sc.backend !== 'openai-compatible' || Boolean(String(sc.openaiBaseUrl || '').trim()));
    const targetGroupId = String(body?.groupId || '').trim();
    const targetUserId = String(body?.userId || '').trim();
    const res = await sqliteMemory.consolidateMemberAsync({
        groupId: targetGroupId,
        userId: targetUserId,
        forceOverwrite: body?.forceOverwrite === true,
        allowBootstrapPrivate: true,
        llmConsolidate: useSemantic
            ? (args) => semanticAux.consolidateMemberProfileWithLlm({
                ...args,
                roleName: (typeof ctx.resolveSessionRole === 'function'
                    ? ctx.resolveSessionRole(args?.groupId || targetGroupId)
                    : '') ||
                    (typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '') ||
                    '',
            })
            : null,
    });
    if (res?.ok && Number(res.factsAdded) > 0) {
        embedRecentMemberFacts(targetGroupId, targetUserId, res.addedFacts);
    }
    const warning = res?.ok && restorePrivateFriend(normalizeProfileGroupId(targetGroupId), targetUserId);
    const backlogHint = res?.ok && Number(res.pendingPrivateEvents) > 0
        ? `本批整理${res.mode === 'llm' ? '完成' : '未完成'}，仍有 ${res.pendingPrivateEvents} 条私聊待 AI 整理，可再次点击整理继续。`
        : '';
    sendJson(warning || backlogHint ? { ...res, warning: [warning, backlogHint].filter(Boolean).join('；') } : res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2Relation({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const res = sqliteMemory.upsertRelation({
        scope: String(body?.scope || '').trim(),
        ownerUid: String(body?.ownerUid || '').trim(),
        targetUid: String(body?.targetUid || '').trim(),
        targetName: String(body?.targetName || '').trim(),
        relation: String(body?.relation || '').trim(),
        note: String(body?.note || '').trim(),
    });
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2GroupSummary({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const ok = sqliteMemory.saveGroupMemory({
        scope: String(body?.scope || 'global').trim(),
        summary: String(body?.summary || '').trim(),
    });
    sendJson({ ok }, ok ? 200 : 400);
    return true;
}
export async function postMemoryV2ConflictResolve({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const res = sqliteMemory.resolveConflict({
        id: body?.id ?? '',
        resolution: String(body?.resolution || 'keep_left').trim(),
    });
    sendJson(res, res.ok ? 200 : 400);
    return true;
}
export async function postMemoryV2SelfFactDelete({ readBody, sqliteMemory, sendJson, }) {
    const body = await readBody();
    const ok = typeof sqliteMemory.deleteSelfFact === 'function' ? sqliteMemory.deleteSelfFact(body?.id ?? '') : false;
    sendJson({ ok }, ok ? 200 : 400);
    return true;
}
