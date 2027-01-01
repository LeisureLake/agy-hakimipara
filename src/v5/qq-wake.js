import { mapWakeReasonToPreviewTag, summarizePromptForLivePreview } from '../agy-client.js';
import { watchWakeMessages } from './message-intake.js';
import { selectWakeWindow, waitForWakeInputs } from './send-chain-utils.js';
import { canBudgetHistory, classifyTurnComplexity } from './simple-question-budget.js';
import { truncateText } from '../md-to-plain.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { wakeInputTrigger } from './qq-inputs.js';
import {} from './qq-turn.js';
// Bind a previously delivered full prompt once its provider conversation ID is known.
// Only confirmDelivery may advance lastDeliveredSeq.
function bindDeliveredCursor(cursor, convId, sessionId, rotation) {
    if (!cursor || cursor.sessionId !== sessionId || cursor.rotationCount !== rotation)
        return false;
    if (convId && !cursor.convId && cursor.awaitingBind) {
        cursor.convId = convId;
        cursor.awaitingBind = false;
    }
    return true;
}
function selectSnapshot(base, turn, opts) {
    const { getSocialV2State, cfg, wakeReasonSeq, buildWakeSnapshotV2 } = base;
    const { key, rotatedReason, activeSessionStats, sessionId, providerActive, snapshotLimit } = turn;
    const wakeState = getSocialV2State(key);
    const wakeToken = wakeState.agentToken;
    const auditSections = {};
    const activeConvId = !rotatedReason && activeSessionStats?.conversationId && Number(activeSessionStats?.convTurns) > 0
        ? String(activeSessionStats.conversationId).trim()
        : '';
    const curRotCount = Number(activeSessionStats?.rotationCount) || 0;
    const dietCursor = wakeState && typeof wakeState === 'object' ? wakeState._promptDietCursor : null;
    const sameGeneration = bindDeliveredCursor(dietCursor, activeConvId, sessionId, curRotCount);
    const sameDietSession = Boolean(cfg.socialV2?.fastPath?.promptDiet !== false &&
        activeConvId &&
        opts.wakeReason !== 'bootstrap' &&
        !rotatedReason &&
        dietCursor &&
        dietCursor.convId === activeConvId &&
        sameGeneration);
    const dietEligible = sameDietSession && (Number(dietCursor?.turnsSinceFull) || 0) < 8;
    const useDeltaSeenFilter = Boolean(!dietEligible &&
        cfg.socialV2?.fastPath?.deltaSnapshot !== false &&
        activeConvId &&
        !rotatedReason &&
        opts.wakeReason !== 'bootstrap' &&
        wakeState?.modelSeenSeqs instanceof Set &&
        wakeState.modelSeenSeqs.size > 0);
    const effectiveWakeTriggerSeq = wakeInputTrigger(opts, wakeReasonSeq);
    let deltaAnchorRecent = 2;
    const only = wakeState.unread?.length === 1 ? wakeState.unread[0] : null;
    const fast = cfg.socialV2?.fastPath;
    const canUseFastSnapshot = () => (fast?.enabled !== false &&
        !providerActive &&
        !opts.retry &&
        !opts.lookupContinuation &&
        !opts.media?.length &&
        opts.wakeReason === 'private' &&
        isPrivateSessionKey(key) &&
        only &&
        !only.isSelf &&
        !only.recalled &&
        !only.replyToMessageId &&
        !only.replyTo &&
        !only.hasForward &&
        !only.forwardIds?.length &&
        !only.hasMedia &&
        !only.media?.length &&
        only.plain &&
        only.plain === only.text &&
        (!only.tail || only.tail === only.text)
        ? classifyTurnComplexity(only.plain)
        : null);
    const privateBudget = canUseFastSnapshot();
    if (privateBudget &&
        useDeltaSeenFilter &&
        fast?.dynamicPromptBudget === true &&
        fast.simpleQuestionCompact !== false) {
        deltaAnchorRecent = Math.min(deltaAnchorRecent, privateBudget.maxRecentMessages);
    }
    const wakeSnapshot = buildWakeSnapshotV2(key, {
        snapshotLimit,
        wakeReason: opts.wakeReason,
        ...(effectiveWakeTriggerSeq > 0 ? { triggerSeq: effectiveWakeTriggerSeq } : {}),
        minRecentAfterSeq: dietEligible ? Number(dietCursor.lastDeliveredSeq) || 0 : 0,
        ...(useDeltaSeenFilter ? { deltaSeenSeqs: wakeState.modelSeenSeqs, deltaAnchorRecent } : {}),
    });
    return {
        effectiveWakeTriggerSeq,
        wakeState,
        wakeToken,
        auditSections,
        activeConvId,
        curRotCount,
        dietCursor,
        sameDietSession,
        dietEligible,
        fast,
        privateBudget,
        wakeSnapshot,
    };
}
function visibleHumans(snapshot) {
    const shown = new Set(snapshot.wakeSnapshot?.messages?.map(m => m.seq));
    return (snapshot.wakeState.unread || []).filter(row => !row.isSelf && shown.has(row.seq));
}
function selectQuestion(rows, trigger) {
    return rows.find(row => row.seq === trigger) ?? rows.findLast(row => /上午|下午|早上|昨天|前天|记得|之前|说过|答应|当时|上次/.test(row.plain || row.text)) ?? rows.at(-1);
}
export function groupWakeContext(base, turn, snapshot, promptLength) {
    const { key, opts, providerActive } = turn;
    if (!base.isAgyBackend || !snapshot?.wakeSnapshot || opts.silent || opts.lookupContinuation || providerActive || !/^qq:group:\d+$/.test(key))
        return {};
    const shown = visibleHumans(snapshot);
    const question = shown.find(row => row.seq === snapshot.effectiveWakeTriggerSeq) ?? shown.at(-1);
    const groupContext = base.groupContext?.(key, question);
    if (!groupContext)
        return {};
    return { groupContext: (session) => {
            const result = groupContext(session);
            return result && result.text.length + promptLength <= turn.promptCharBudget ? result : undefined;
        } };
}
function startRecall(base, turn, opts, snapshot) {
    const { isAgyBackend, cfg, sqliteMemory, extractContextQueryV2, inputPlan, recallWakeFacts, preCacheWakeSnapshotImages, cacheWakeImages, } = base;
    const { key, providerActive, early } = turn;
    const { wakeState, wakeSnapshot, wakeToken } = snapshot;
    const { rows: visionRows, timing } = selectWakeWindow(wakeState.unread, wakeSnapshot, { ...opts, scheduledAt: opts.scheduledAt ?? 0, wakeAt: opts.wakeAt ?? 0 }, isPrivateSessionKey(key), isAgyBackend);
    const wakeTiming = timing;
    const wantRecallAsync = Boolean(!providerActive &&
        cfg.semanticAux?.enabled &&
        cfg.semanticAux?.embeddingEnabled &&
        cfg.socialV2?.memoryV2?.enabled !== false &&
        typeof sqliteMemory?.recallAsync === 'function');
    const wakeContextQuery = (wantRecallAsync || wakeSnapshot) && typeof extractContextQueryV2 === 'function'
        ? extractContextQueryV2(wakeState)
        : '';
    const slangContextQuery = wakeContextQuery || (typeof extractContextQueryV2 === 'function' ? extractContextQueryV2(wakeState) : '');
    const recallSignal = watchWakeMessages(visionRows, snapshot.effectiveWakeTriggerSeq);
    const plan = inputPlan(key, wakeState, wakeContextQuery, opts.wakeReason, visionRows, snapshot.effectiveWakeTriggerSeq);
    const deferVision = !wakeSnapshot || plan.deferVision;
    const reuse = early &&
        early.triggerSeq === snapshot.effectiveWakeTriggerSeq &&
        early.access === plan.access &&
        early.st === wakeState &&
        early.seq === wakeState.lastUnreadSeq &&
        early.token === wakeToken &&
        early.query === wakeContextQuery;
    const recallTask = wantRecallAsync
        ? reuse && early.facts
            ? early.facts
            : recallWakeFacts(key, wakeState, plan, snapshot.effectiveWakeTriggerSeq)
        : null;
    const preCacheTask = !deferVision && wakeSnapshot && typeof preCacheWakeSnapshotImages === 'function'
        ? reuse &&
            early.images &&
            early.messages?.length === wakeSnapshot.messages.length &&
            early.messages.every((msg, i) => msg.seq === wakeSnapshot.messages[i].seq &&
                msg.messageId === wakeSnapshot.messages[i].messageId)
            ? early.images
            : cacheWakeImages(key, wakeSnapshot, plan, snapshot.effectiveWakeTriggerSeq)
        : null;
    return { visionRows, wakeTiming, slangContextQuery, recallSignal, plan, reuse, recallTask, preCacheTask };
}
function finishRecall(base, turn, tasks, values) {
    const { accessKey, wakeAccess } = base;
    const { key, sessionStartAt, sessionReadyAt, early } = turn;
    const { recallTask, preCacheTask, plan, wakeTiming, reuse } = tasks;
    const [facts, rawPreCachedImages] = values;
    const precomputedFacts = recallTask?.current() && plan.access === accessKey(wakeAccess(key)) ? facts : null;
    if (wakeTiming)
        Object.assign(wakeTiming, {
            sessionStartAt,
            sessionReadyAt,
            inputsStartedAt: plan.start,
            inputsReadyAt: Date.now(),
            vectorHits: recallTask?.info.vectorHits,
            vectorReads: recallTask?.info.vectorReads,
            recallMs: recallTask?.info.ms,
            imageMs: preCacheTask?.info.ms,
            recallDeadline: !!recallTask?.info.expired,
            imageDeadline: !!preCacheTask?.info.expired,
            embedCacheHit: !!recallTask?.info.cached,
            embedJoined: !!recallTask?.info.joined,
            embedSkipped: !!recallTask?.info.skipped,
            prewarmReused: !!(reuse &&
                early &&
                ((recallTask && recallTask === early.facts) || (preCacheTask && preCacheTask === early.images))),
        });
    const preCachedImages = Array.isArray(rawPreCachedImages) ? rawPreCachedImages : [];
    return { precomputedFacts, preCachedImages };
}
function buildWakeText(base, turn, opts, snapshot, tasks, recalled, guidance, buildWakePromptV2 = base.buildWakePromptV2) {
    const { cfg, sqliteMemory, getSelfUserId, isAgyBackend } = base;
    const { key, providerActive, rotatedReason, dietMeta, activeSessionStats, promptCharBudget } = turn;
    const { wakeState, wakeSnapshot, dietEligible, dietCursor, auditSections, fast, privateBudget } = snapshot;
    const { guidedWake, snapBlock } = guidance;
    const { precomputedFacts, preCachedImages } = recalled;
    const { wakeTiming } = tasks;
    let episode = null;
    if (!providerActive &&
        cfg.socialV2?.memoryV2?.enabled !== false &&
        cfg.socialV2?.memoryV2?.groupEpisodes !== false &&
        typeof sqliteMemory?.episodes?.recall === 'function') {
        const shownRows = visibleHumans(snapshot);
        const question = selectQuestion(shownRows, snapshot.effectiveWakeTriggerSeq);
        if (question) {
            const hit = sqliteMemory.episodes.recall({
                key,
                query: question.plain || question.text || '',
                speaker: String(question.userId || ''),
                before: Math.min(...shownRows.map((m) => m.time || Date.now())),
                fresh: !!rotatedReason || opts.wakeReason === 'bootstrap',
            });
            if (hit && (hit.explicit || !dietEligible || hit.block !== dietCursor?.lastEpisode))
                episode = hit;
        }
    }
    dietMeta.episode = episode;
    dietMeta.sameDietSession = snapshot.sameDietSession;
    const guidedWithoutExplicitRecall = guidedWake && !episode?.explicit;
    let promptText = buildWakePromptV2(key, opts.wakeReason, {
        providerScopeContext: providerActive ? providerActive.context : null,
        compactHistory: Boolean(cfg.socialV2?.fastPath?.simpleQuestionCompact === true &&
            dietEligible &&
            guidedWithoutExplicitRecall &&
            wakeSnapshot &&
            !activeSessionStats?.running &&
            canBudgetHistory(key, wakeState, wakeSnapshot, dietCursor, {
                ...opts,
                lookupContinuation: !!opts.lookupContinuation,
                wakeReason: opts.wakeReason,
                scheduledAt: opts.scheduledAt ?? 0,
                wakeAt: opts.wakeAt ?? 0,
            }, getSelfUserId?.())),
        triggerSeq: snapshot.effectiveWakeTriggerSeq,
        snapshotRecent: wakeSnapshot?.recent,
        episodeLine: episode?.block || '',
        maxPromptChars: isAgyBackend && snapBlock ? promptCharBudget - snapBlock.length : Infinity,
        rotatedReason,
        auditSections,
        precomputedFacts,
        dietActive: dietEligible,
        directSeq: guidedWake && wakeSnapshot ? wakeSnapshot.readThroughSeq : null,
        dietCursor,
        dietMeta,
    });
    if (isAgyBackend && snapBlock && promptText.length + snapBlock.length > promptCharBudget) {
        throw new Error('消息快照超过投递预算，保留未读');
    }
    dietMeta.guidedWake = guidedWake;
    const activeBackendMode = String(cfg.agy?.backendMode || '').toLowerCase();
    const quick = activeBackendMode === 'gemini-api' ? fast?.geminiQuickModel : fast?.openaiQuickModel;
    const quickModel = typeof quick === 'string' ? quick.trim() : '';
    if (guidedWithoutExplicitRecall &&
        quickModel &&
        !opts.silent &&
        !preCachedImages.length &&
        ['simple_question', 'greeting'].includes(privateBudget?.tier ?? '')) {
        dietMeta.quickModel = quickModel;
        dietMeta.quickProvider = activeBackendMode === 'gemini-api' ? 'gemini-api' : 'openai-compat';
    }
    promptText += snapBlock;
    if (wakeTiming)
        wakeTiming.promptReadyAt = Date.now();
    return promptText;
}
function previewWake(base, turn, opts, wakeState, promptText) {
    const { wakeReasonSeq } = base;
    let { livePromptPreview } = turn;
    if (!livePromptPreview) {
        const tag = typeof mapWakeReasonToPreviewTag === 'function'
            ? mapWakeReasonToPreviewTag(opts.wakeReason)
            : 'message';
        const trigSeq = opts.triggerSeq || opts.retry?.triggerSeq || wakeReasonSeq?.(opts.wakeReason) || 0;
        const unreadIn = (Array.isArray(wakeState?.unread) ? wakeState.unread : []).filter((m) => m && !m.isSelf);
        const recentIn = (Array.isArray(wakeState?.recentMessages) ? wakeState.recentMessages : []).filter((m) => m && !m.isSelf);
        let pickedMsgs = [];
        if (unreadIn.length > 0) {
            if (trigSeq > 0) {
                const hitIdx = unreadIn.findIndex((m) => Number(m.seq) === trigSeq);
                if (hitIdx >= 0) {
                    const start = Math.max(0, Math.min(hitIdx, unreadIn.length - 3));
                    pickedMsgs = unreadIn.slice(start, Math.max(hitIdx + 1, start + 3)).slice(-3);
                }
            }
            if (pickedMsgs.length === 0)
                pickedMsgs = unreadIn.slice(-3);
        }
        else if (recentIn.length > 0 && !['proactive', 'timeout', 'replyCheck', 'alarm', 'ncm'].includes(tag)) {
            pickedMsgs = recentIn.slice(-1);
        }
        const cleanTxt = (s) => typeof sanitizeUntrustedText === 'function' ? sanitizeUntrustedText(s) : s;
        const fmtLine = (m) => {
            const sender = cleanTxt(String(m?.sender || '').trim());
            const body = cleanTxt(String(m?.text || m?.plain || '')
                .replace(/\s+/g, ' ')
                .trim());
            if (!body)
                return '';
            const clipped = typeof truncateText === 'function'
                ? truncateText(body, 110)
                : body.length > 110
                    ? `${body.slice(0, 110)}…`
                    : body;
            if (!sender || sender === '系统' || sender === '私聊' || /^\[(?:拍一拍|新人入群)\]/.test(clipped))
                return clipped;
            return `${sender}：${clipped}`;
        };
        const msgLines = pickedMsgs.map(fmtLine).filter(Boolean);
        if (msgLines.length > 0) {
            const extraCnt = unreadIn.length > pickedMsgs.length ? `（另有 ${unreadIn.length - pickedMsgs.length} 条未读）` : '';
            livePromptPreview = `[${tag}] ${msgLines.join('\n')}${extraCnt}`;
        }
        else if (typeof summarizePromptForLivePreview === 'function') {
            livePromptPreview = summarizePromptForLivePreview(promptText);
        }
    }
    return livePromptPreview;
}
export { buildWakeText, finishRecall, previewWake, selectSnapshot, startRecall };
