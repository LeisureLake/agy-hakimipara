import { releaseWake } from './wake-ownership.js';
import { MAX_CLIENT_LS_PROMPT_CHARS } from '../agy-client.js';
import { isGroupSessionKey } from '../platform-key.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import {} from './qq-inputs.js';
export function wakeDecision(mode, paused, enabled, reason) {
    if (mode !== 'reserved2' || paused || !enabled)
        return 'skip';
    return ['proactiveCheck', 'ownerEventAlarm', 'ownerMorningAlarm'].includes(reason) ? 'check-target' : 'allow';
}
export function ownsWake(state, token, current) {
    return state === current && state.agentToken === token;
}
function checkDelivery(base, { key, opts, promptText }) {
    const { getCurrentMode, currentMode, socialV2, cfg, proactiveTargetEnabled, checkOwnerChat, pendingWakeKeys, disarmPendingWakeLease, getDshReady, dshReady, queued, QUEUE_MAX, log, } = base;
    const wakeBlocked = () => {
        const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : currentMode;
        if (!opts.wakeReason)
            return false;
        if (opts.ownsLease?.() === false)
            return true;
        const decision = wakeDecision(curMode, !!socialV2.paused, cfg.socialV2?.enabled !== false, opts.wakeReason);
        if (decision !== 'check-target')
            return decision === 'skip';
        return typeof proactiveTargetEnabled === 'function' && !proactiveTargetEnabled(key) &&
            !(checkOwnerChat(key) && socialV2.conversations?.get?.(key)?.ownerProactive?.forceTestWake);
    };
    const skipWake = () => {
        if (opts.ownsLease?.() === false)
            return { ok: true, skipped: true };
        releaseWake(pendingWakeKeys, key, disarmPendingWakeLease);
        return { ok: true, skipped: true };
    };
    if (opts.wakeReason && typeof opts.beforeDispatch === 'function' && opts.beforeDispatch() === false) {
        return opts.wakeReason ? skipWake() : { ok: true, skipped: true };
    }
    if (wakeBlocked())
        return skipWake();
    const liveReady = typeof getDshReady === 'function' ? getDshReady() : dshReady;
    if (!liveReady) {
        if (opts.noOfflineQueue) {
            return { ok: false, transient: true, reason: 'engine_not_ready' };
        }
        const items = queued.get(key) ?? [];
        if (items.length >= QUEUE_MAX) {
            items.shift();
            log(`队列满（${QUEUE_MAX}），丢弃最旧消息 (${key})`);
        }
        items.push({
            promptText,
            farewell: !!opts.farewell,
            silent: !!opts.silent,
            media: opts.media ?? [],
            wakeReason: opts.wakeReason,
            promptPreview: opts.promptPreview || '',
            ...(opts.eventId ? { eventId: opts.eventId } : {}),
            ...(opts.userText !== undefined ? { userText: opts.userText } : {}),
            ...(opts.selfUserId ? { selfUserId: opts.selfUserId } : {}),
        });
        queued.set(key, items);
        return { ok: true, queued: true };
    }
    return { wakeBlocked, skipWake };
}
function prepareBudget(base, { key, opts }) {
    const { isActiveExternalBackend, cfg, api, isAgyBackend, takeWakeInputs, getSocialV2State } = base;
    const checkExtBackend = () => typeof isActiveExternalBackend === 'function'
        ? isActiveExternalBackend()
        : ['openai-compatible', 'gemini'].includes(String(cfg?.agy?.backendMode || cfg?.agy?.mode || api?.backendMode || '')
            .trim()
            .toLowerCase()) || Boolean(api?.isExternalBackendActive?.());
    const defaultPromptBudget = typeof MAX_CLIENT_LS_PROMPT_CHARS === 'number' ? MAX_CLIENT_LS_PROMPT_CHARS : 28000;
    const promptCharBudget = Math.min(defaultPromptBudget, Math.max(8000, Number(cfg.agy?.maxPromptChars) || defaultPromptBudget));
    const snapshotLimit = isAgyBackend || checkExtBackend() ? promptCharBudget - 2400 : Infinity;
    const sessionStartAt = Date.now();
    const early = opts.wakeReason && opts.wakeAt && cfg.socialV2?.fastPath?.debouncePrewarm !== false
        ? takeWakeInputs(key, opts, getSocialV2State(key), snapshotLimit)
        : null;
    return { checkExtBackend, promptCharBudget, snapshotLimit, sessionStartAt, early };
}
async function prepareProvider(base, { key, opts }, sessionId, rotatedReason, ownerContext) {
    const { log, appendActivity, reportTurnFailure, getSocialV2State, social, elasticRollover, isAgyBackend, api, retireSession, ensureSession, } = base;
    let providerTurn = null;
    if (opts.isProviderContinuation) {
        const activeTurn = ownerContext.getActiveTurn?.(key);
        const latestCtx = activeTurn?.context || ownerContext.getLatestContext?.(key);
        if (!latestCtx) {
            return { ok: false, error: '外部角色续写上下文已失效' };
        }
        providerTurn = {
            active: true,
            ok: true,
            context: latestCtx,
            scopeChanged: false,
            turn: activeTurn || null,
        };
    }
    else {
        providerTurn = await ownerContext.prepareTurnForPrompt(key, {
            sessionId,
            wakeReason: opts.wakeReason || '',
            eventId: opts.eventId || '',
            userText: opts.userText || '',
            selfUserId: opts.selfUserId || '',
        });
        if (providerTurn.active && !providerTurn.ok) {
            log(`[owner-context] ${key} 获取假面上下文失败（已阻止降级到其他人格）: ${providerTurn.error}`);
            appendActivity(`${key} [owner-context] 假面上下文不可用，已安全中止本轮`);
            if (!opts.silent) {
                await reportTurnFailure(key, 'error', { message: '假面上下文暂不可用' }, true);
            }
            return { ok: false, error: providerTurn.error || '外部角色上下文不可用' };
        }
        if (providerTurn.active && providerTurn.ok && providerTurn.scopeChanged) {
            const stSwitch = getSocialV2State(key);
            if (stSwitch) {
                stSwitch.carryoverSummary = '';
                delete stSwitch._promptDietCursor;
            }
            social.silentContext?.delete?.(key);
            social.pendingSummaries?.delete?.(key);
            if (social.recentMessages?.has?.(key)) {
                const curMsgId = opts.eventId ? String(opts.eventId) : '';
                const curList = social.recentMessages.get(key) || [];
                const kept = curMsgId ? curList.filter((m) => m && String(m.messageId || '') === curMsgId) : [];
                if (kept.length > 0)
                    social.recentMessages.set(key, kept);
                else
                    social.recentMessages.delete(key);
            }
            if (typeof elasticRollover?.clearPreWashedSummary === 'function') {
                elasticRollover.clearPreWashedSummary(key);
            }
            if (isAgyBackend && typeof api.rotateSessionConversation === 'function') {
                const rot = api.rotateSessionConversation(sessionId, 'provider_scope_switch');
                if (rot?.rotated) {
                    rotatedReason = 'provider_scope_switch';
                }
                else if (rot?.queued && typeof retireSession === 'function') {
                    retireSession(key);
                    sessionId = await ensureSession(key);
                    rotatedReason = 'provider_scope_switch';
                }
            }
            else if (typeof retireSession === 'function') {
                retireSession(key);
                sessionId = await ensureSession(key);
                rotatedReason = 'provider_scope_switch';
            }
            if (providerTurn.turn)
                providerTurn.turn.sessionId = sessionId;
            log(`[owner-context] ${key} 假面切换 -> ${providerTurn.context.scopeId}，已隔离旧会话与本地上下文`);
        }
    }
    const providerActive = providerTurn?.active && providerTurn.ok ? providerTurn : null;
    return { providerActive, sessionId, rotatedReason };
}
function rotateSession(base, key, sessionId, rotatedReason, providerActive) {
    const { getState, state, elasticRollover, isAgyBackend, api, getSocialV2State, ownerContext, log, appendActivity, } = base;
    const liveState = typeof getState === 'function' ? getState() : typeof state !== 'undefined' ? state : { sessions: {} };
    if (typeof elasticRollover !== 'undefined' && elasticRollover && typeof isGroupSessionKey === 'function') {
        elasticRollover.touchGroupActivity(key, {
            isGroup: isGroupSessionKey(key),
            isBusy: (candKey) => {
                const candSid = liveState?.sessions?.[candKey];
                return Boolean(candSid &&
                    isAgyBackend &&
                    typeof api.getSessionContextStats === 'function' &&
                    api.getSessionContextStats(candSid)?.running);
            },
        });
    }
    if (isAgyBackend && typeof api.checkAndRotateIfNeeded === 'function') {
        const autoRot = api.checkAndRotateIfNeeded(sessionId);
        if (autoRot.rotated) {
            rotatedReason = autoRot.reason;
            const stPre = getSocialV2State(key);
            const stPreForSummary = providerActive
                ? {
                    ...stPre,
                    recentMessages: ownerContext.filterMessagesForScope(key, stPre.recentMessages, providerActive.context.scopeId),
                }
                : stPre;
            const preWarmed = typeof elasticRollover !== 'undefined' && elasticRollover
                ? elasticRollover.consumePreWashedSummary(key, stPreForSummary, {
                    rotationEpoch: Number.isInteger(autoRot.rotationCount) ? autoRot.rotationCount - 1 : undefined,
                    sanitize: typeof sanitizeUntrustedText === 'function' ? sanitizeUntrustedText : (s) => String(s ?? ''),
                })
                : null;
            // 后台摘要未完成时直接使用本地摘要与已读原文，不在发车路径上再次调用模型。
            stPre.carryoverSummary = preWarmed?.summary || '';
            log(`[context-guard] 🧹 会话 ${key} 触发定量换新 (${autoRot.reason})，已归档旧上下文并无缝接力（第 ${autoRot.rotationCount} 次瘦身${stPre.carryoverSummary ? (preWarmed?.preWarmed ? '，0ms 挂载后台预洗白摘要' : '，已挂载前情摘要') : ''}）`);
            appendActivity(`${key} 上下文定量换新瘦身（${autoRot.reason}${stPre.carryoverSummary ? ' · 已生成压缩摘要' : ''}）`);
        }
    }
    let activeSessionStats = null;
    if (isAgyBackend && typeof api.getSessionContextStats === 'function') {
        activeSessionStats = api.getSessionContextStats(sessionId);
        if (!rotatedReason &&
            activeSessionStats &&
            (!activeSessionStats.conversationId ||
                (activeSessionStats.rotationCount > 0 && activeSessionStats.convTurns === 0))) {
            rotatedReason =
                activeSessionStats.rotationCount > 0
                    ? activeSessionStats.lastRotationReason || 'persisted_compact'
                    : 'fresh_underlying_conversation';
        }
    }
    return { activeSessionStats, rotatedReason };
}
export function beginTurn(base, request, budget, sessionId, sessionReadyAt, reason, providerActive) {
    const { opts } = request;
    const rotation = rotateSession(base, request.key, sessionId, reason, providerActive);
    const dietMeta = {
        sqliteMemSig: '',
        sharedMemSig: '',
        sqliteSkipped: false,
        sharedSkipped: false,
    };
    const livePromptPreview = typeof opts.promptPreview === 'string' ? opts.promptPreview.trim() : '';
    return {
        ...request,
        ...budget,
        ...rotation,
        sessionId,
        sessionReadyAt,
        providerActive,
        dietMeta,
        livePromptPreview,
    };
}
export function isWake(opts) {
    return Boolean(opts.wakeReason);
}
export { checkDelivery, prepareBudget, prepareProvider };
