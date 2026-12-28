import { fallbackChannel } from '../runtime-error-telemetry.js';
import { fitPromptWithinBudget, summarizePromptForLivePreview } from '../agy-client.js';
import { buildProviderMemoryBlock, buildProviderPersonaBlock } from '../owner-context.js';
import { isGroupSessionKey } from '../platform-key.js';
import {} from './qq-inputs.js';
import {} from './qq-turn.js';
import {} from './qq-wake.js';
function buildDirectText(base, turn) {
    const { buildContextBlock, checkOwnerChat, social, sharedMemory, getCurrentMode, currentMode, getSocialV2State, currentRoleHint, } = base;
    const { providerActive, opts, rotatedReason, key } = turn;
    let { promptText, livePromptPreview } = turn;
    let slangContextQuery = '';
    if (providerActive && !opts.isProviderContinuation && !opts.isSilentSummary) {
        if (!livePromptPreview && typeof summarizePromptForLivePreview === 'function') {
            livePromptPreview = summarizePromptForLivePreview(promptText);
        }
        const personaBlock = buildProviderPersonaBlock(providerActive.context);
        const memoryBlock = buildProviderMemoryBlock(providerActive.context);
        const ctxBlock = rotatedReason && !providerActive.scopeChanged && typeof buildContextBlock === 'function'
            ? buildContextBlock(key)
            : '';
        promptText = [personaBlock, memoryBlock, ctxBlock ? `【前情对话接力】\n${ctxBlock}` : '', promptText]
            .filter(Boolean)
            .join('\n\n');
    }
    else if (!opts.silent) {
        if (!livePromptPreview && typeof summarizePromptForLivePreview === 'function') {
            livePromptPreview = summarizePromptForLivePreview(promptText);
        }
        const isOwnerNow = checkOwnerChat(key);
        const recentPlainQuery = (social.recentMessages?.get?.(key) || [])
            .slice(-5)
            .map((m) => m?.plain || m?.text || '')
            .join(' ');
        slangContextQuery = `${String(promptText || '').slice(0, 600)} ${recentPlainQuery}`.trim();
        const sharedMemBlock = typeof sharedMemory?.buildPromptInjection === 'function'
            ? sharedMemory.buildPromptInjection({
                isOwnerSession: isOwnerNow,
                isGroupSession: typeof isGroupSessionKey === 'function' ? isGroupSessionKey(key) : false,
                contextQuery: `${promptText.slice(0, 300)} ${recentPlainQuery}`.trim(),
            })
            : '';
        const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
        const closedAgentTokLine = curMode === 'closed-agent' && isOwnerNow
            ? `【会话身份与令牌】key="${key}"，token="${getSocialV2State(key).agentToken}"（如需调用 qq_shared_memory_add / qq_shared_memory_list 跨端记录约定，请传入此 key 与 token）\n\n`
            : '';
        if (rotatedReason) {
            const roleHint = currentRoleHint(key);
            const ctxBlock = typeof buildContextBlock === 'function' ? buildContextBlock(key) : '';
            promptText = [
                roleHint || '',
                sharedMemBlock ? sharedMemBlock.trim() : '',
                closedAgentTokLine ? closedAgentTokLine.trim() : '',
                ctxBlock ? `【前情对话接力】\n${ctxBlock}` : '',
                promptText,
            ]
                .filter(Boolean)
                .join('\n\n');
        }
        else if (sharedMemBlock || closedAgentTokLine) {
            promptText = `${sharedMemBlock}${closedAgentTokLine}${promptText}`;
        }
    }
    else if (!livePromptPreview && typeof summarizePromptForLivePreview === 'function') {
        livePromptPreview = summarizePromptForLivePreview(promptText);
    }
    return { promptText, livePromptPreview, slangContextQuery };
}
function applyPromptBudget(base, turn, promptText, slangContextQuery, auditSections) {
    const { getSocialV2State, withSlangContext, isAgyBackend, promptAudit } = base;
    const { key, promptCharBudget, opts } = turn;
    if (!slangContextQuery)
        slangContextQuery = recentSlangQuery(getSocialV2State, key);
    const rawWithSlang = withSlangContext(promptText, key, { contextQuery: slangContextQuery });
    const slangFits = rawWithSlang.length <= promptCharBudget || rawWithSlang.length === promptText.length;
    let preBudgetPrompt = slangFits ? rawWithSlang : promptText;
    // The clock and glossary used to precede even the static role card. Move
    // only a verified prefix and keep the exact snapshot as the final suffix.
    const suffix = auditSections?.snapshot;
    if (isAgyBackend &&
        slangFits &&
        suffix &&
        promptText.endsWith(suffix) &&
        rawWithSlang.length > promptText.length &&
        rawWithSlang.endsWith(promptText)) {
        const dynamic = rawWithSlang.slice(0, -promptText.length);
        preBudgetPrompt = promptText.slice(0, -suffix.length) + '\n\n' + dynamic.trimEnd() + suffix;
        if (preBudgetPrompt.length > promptCharBudget)
            preBudgetPrompt = rawWithSlang;
    }
    const finalPromptWithSlang = isAgyBackend && preBudgetPrompt.length > promptCharBudget && typeof fitPromptWithinBudget === 'function'
        ? fitPromptWithinBudget(preBudgetPrompt, promptCharBudget)
        : preBudgetPrompt;
    if (auditSections) {
        const prefixLen = slangFits ? Math.max(0, rawWithSlang.length - promptText.length) : 0;
        auditSections.slang = prefixLen > 0 ? rawWithSlang.slice(0, prefixLen) : '';
        promptAudit.record({ key, reason: opts.wakeReason || '', sections: auditSections });
    }
    return { finalPromptWithSlang, suffix };
}
function confirmDelivery(base, turn, snapshot, finalPromptWithSlang) {
    const { isCurrentSession, socialV2, canonicalV2Key, sqliteMemory, noteModelMessagesV2, isAgyBackend, cfg, api, } = base;
    const { key, opts, sessionId, dietMeta, activeSessionStats } = turn;
    const { wakeState, auditSections, wakeSnapshot, wakeToken, dietCursor, dietEligible, curRotCount, activeConvId, } = snapshot;
    if (opts.wakeReason &&
        wakeState &&
        auditSections &&
        wakeSnapshot &&
        isCurrentSession(key, sessionId) &&
        socialV2.conversations.get(canonicalV2Key(key) ?? '') === wakeState &&
        wakeState.agentToken === wakeToken) {
        if (!dietMeta.sqliteSkipped)
            dietMeta.confirmMemory?.(finalPromptWithSlang);
        // 直接比较本轮组装的完整快照，避免消息中的伪标记或相似序号导致错误确认。
        const snapshotIntactInPrompt = Boolean(wakeSnapshot && auditSections.snapshot && finalPromptWithSlang.endsWith(auditSections.snapshot));
        const deliveredUnreadMsgs = snapshotIntactInPrompt ? wakeSnapshot.messages : [];
        const deliveredRecentMsgs = snapshotIntactInPrompt ? wakeSnapshot.recent : [];
        const injected = snapshotIntactInPrompt && dietMeta.episode && finalPromptWithSlang.includes(dietMeta.episode.block)
            ? dietMeta.episode
            : null;
        if (injected)
            sqliteMemory.episodes.track(injected);
        const skippedUnreadMsgs = snapshotIntactInPrompt && Array.isArray(wakeSnapshot._skippedUnreadMsgs)
            ? wakeSnapshot._skippedUnreadMsgs
            : [];
        if (snapshotIntactInPrompt)
            noteModelMessagesV2(wakeState, [...skippedUnreadMsgs, ...deliveredUnreadMsgs, ...deliveredRecentMsgs]);
        if (isAgyBackend && cfg.socialV2?.fastPath?.promptDiet !== false) {
            let snapMaxSeq = snapshotIntactInPrompt
                ? Number(wakeSnapshot?.readThroughSeq) || 0
                : Number(dietCursor?.lastDeliveredSeq) || 0;
            for (const list of [deliveredUnreadMsgs, deliveredRecentMsgs]) {
                for (const m of Array.isArray(list) ? list : []) {
                    if (m?.seq !== undefined && Number.isSafeInteger(m.seq) && m.seq > snapMaxSeq)
                        snapMaxSeq = m.seq;
                }
            }
            let nextCursor;
            if (dietEligible && dietCursor) {
                nextCursor = {
                    sessionId,
                    rotationCount: curRotCount,
                    convId: activeConvId,
                    awaitingBind: false,
                    turnsSinceFull: (Number(dietCursor.turnsSinceFull) || 0) + 1,
                    lastDeliveredSeq: Math.max(Number(dietCursor.lastDeliveredSeq) || 0, snapMaxSeq),
                    lastEpisode: injected ? injected.block : dietCursor.lastEpisode,
                    lastSqliteMemSig: dietMeta.sqliteSkipped
                        ? dietCursor.lastSqliteMemSig
                        : dietMeta.sqliteMemSig || '',
                    lastSharedMemSig: dietMeta.sharedSkipped
                        ? dietCursor.lastSharedMemSig
                        : dietMeta.sharedMemSig || '',
                    lastAmbientContextSig: dietMeta.ambientSkipped
                        ? dietCursor.lastAmbientContextSig
                        : dietMeta.ambientContextSig || '',
                    lastCrossGroupSig: dietMeta.crossGroupSkipped
                        ? dietCursor.lastCrossGroupSig
                        : dietMeta.crossGroupSig || '',
                    lastLoreSig: dietMeta.loreSkipped ? dietCursor.lastLoreSig : dietMeta.loreSig || '',
                    sqliteSkipStreak: dietMeta.sqliteSkipped ? (Number(dietCursor.sqliteSkipStreak) || 0) + 1 : 0,
                    sharedSkipStreak: dietMeta.sharedSkipped ? (Number(dietCursor.sharedSkipStreak) || 0) + 1 : 0,
                    ambientSkipStreak: dietMeta.ambientSkipped ? (Number(dietCursor.ambientSkipStreak) || 0) + 1 : 0,
                    crossGroupSkipStreak: dietMeta.crossGroupSkipped
                        ? (Number(dietCursor.crossGroupSkipStreak) || 0) + 1
                        : 0,
                    loreSkipStreak: dietMeta.loreSkipped ? (Number(dietCursor.loreSkipStreak) || 0) + 1 : 0,
                };
            }
            else {
                const postStats = typeof api.getSessionContextStats === 'function'
                    ? api.getSessionContextStats(sessionId)
                    : activeSessionStats;
                const boundConvId = postStats?.conversationId && Number(postStats?.convTurns) > 0
                    ? String(postStats.conversationId).trim()
                    : activeConvId;
                nextCursor = {
                    sessionId,
                    rotationCount: Number(postStats?.rotationCount ?? curRotCount) || 0,
                    convId: boundConvId || '',
                    awaitingBind: !boundConvId,
                    turnsSinceFull: 0,
                    lastDeliveredSeq: snapMaxSeq,
                    lastEpisode: injected ? injected.block : '',
                    lastSqliteMemSig: dietMeta.sqliteMemSig || '',
                    lastSharedMemSig: dietMeta.sharedMemSig || '',
                    lastAmbientContextSig: dietMeta.ambientContextSig || '',
                    lastCrossGroupSig: dietMeta.crossGroupSig || '',
                    lastLoreSig: dietMeta.loreSig || '',
                    sqliteSkipStreak: 0,
                    sharedSkipStreak: 0,
                    ambientSkipStreak: 0,
                    crossGroupSkipStreak: 0,
                    loreSkipStreak: 0,
                };
            }
            nextCursor.lastLegacySig = dietMeta.legacySig || '';
            nextCursor.legacySkips = dietMeta.legacySkipped ? (dietCursor?.legacySkips || 0) + 1 : 0;
            Object.defineProperty(wakeState, '_promptDietCursor', {
                value: dietMeta.budgetTrimmed || (wakeSnapshot && !snapshotIntactInPrompt) ? null : nextCursor,
                writable: true,
                configurable: true,
                enumerable: false,
            });
        }
    }
}
export { applyPromptBudget, buildDirectText, confirmDelivery };
export function recentSlangQuery(getSocialV2State, key) {
    try {
        const v2St = typeof getSocialV2State === 'function' ? getSocialV2State(key) : null;
        const unreadMsgs = Array.isArray(v2St?.unread) ? v2St.unread : [];
        const recentMsgs = Array.isArray(v2St?.recentMessages) ? v2St.recentMessages : [];
        const pool = unreadMsgs.length > 0 ? unreadMsgs.slice(-12) : recentMsgs.slice(-6);
        return pool
            .filter((m) => m && !m.isSelf)
            .map((m) => String(m.plain || m.text || ''))
            .filter(Boolean)
            .join('\n')
            .trim();
    }
    catch (cause) {
        fallbackChannel.publish('bridge.qq-send-chain-and-prompt-queue:fallback:deliverPromptNow.getSocialV2State', cause);
    }
    return '';
}
