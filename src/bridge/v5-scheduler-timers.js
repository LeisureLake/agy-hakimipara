import { fallbackChannel } from '../runtime-error-telemetry.js';
import { truncateText } from '../md-to-plain.js';
import { isPrivateSessionKey } from '../platform-key.js';
import { DEFAULT_MESSAGE_MERGE_WAIT_MS, DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS, hasTerminalSentencePunctuation } from '../message-merge.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { boundedTimerDelay } from './bootstrap-fs-and-lock.js';
import {} from './v5-scheduler-contracts.js';
function privateDialogue(st, label) {
    const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
    const readHistory = (Array.isArray(st.recentMessages) ? st.recentMessages : []).filter((m) => m && !unreadSeqs.has(m.seq)).slice(-36);
    if (readHistory.length < 4)
        return [];
    return readHistory
        .map((m) => {
        const who = m.isSelf ? label : m.isOwner ? '管理员' : sanitizeUntrustedText(m.sender || '对方');
        const txt = truncateText(sanitizeUntrustedText(String(m.plain || m.text || '')), 180);
        return txt ? `${who}: ${txt}` : '';
    })
        .filter(Boolean);
}
export function createReplyTimers(ports) {
    const { cfg, semanticAux, socialV2, resolveSessionWakeOverrideV2, getCurrentMode, getSocialV2State, sendWakePromptV2, log } = ports;
    async function compressPrivateSessionSummaryV2(key, st, effCg) {
        if (!st || !effCg?.isPrivateOverride || effCg.compressMode === 'zero_token')
            return '';
        if (!cfg.semanticAux?.enabled || typeof semanticAux?.chatJson !== 'function')
            return '';
        const role = ports.resolveSessionRole?.(key);
        const label = sanitizeUntrustedText(role || '当前角色');
        const dialogLines = privateDialogue(st, label);
        if (dialogLines.length < 4)
            return '';
        try {
            const res = await semanticAux.chatJson({
                systemPrompt: '你是对话上下文压缩助手。请将下方私聊记录浓缩成简洁准确的中文前情摘要，输出 JSON：{"summary":"200字以内摘要，重点保留当前话题、双方约定/待办、对方态度与关键细节"}。禁止编造对话里没有的信息。',
                userPrompt: `会话: ${key}\n对话片段:\n${dialogLines.join('\n')}`,
                timeoutMs: 4000,
            });
            if (ports.resolveSessionRole?.(key) !== role)
                return '';
            const summary = String(res?.summary || '').trim();
            return summary ? truncateText(summary, 600) : '';
        }
        catch {
            return '';
        }
    }
    function cancelReplyCheckV2(key) {
        const st = socialV2.conversations.get(key);
        if (!st || !st.replyCheckTimer)
            return;
        clearTimeout(st.replyCheckTimer);
        st.replyCheckTimer = null;
    }
    function scheduleReplyCheckV2(key) {
        if (cfg.socialV2?.enabled === false)
            return;
        if (resolveSessionWakeOverrideV2(key)?.preset === 'at_only')
            return;
        const curMode = typeof getCurrentMode === 'function' ? getCurrentMode() : typeof currentMode !== 'undefined' ? currentMode : 'chat';
        if (socialV2.paused || curMode !== 'reserved2')
            return;
        if (cfg.socialV2?.wake?.preSleepWaitEnabled !== true || isPrivateSessionKey(key))
            return;
        const rawCheckMs = Number(cfg.socialV2?.autoReplyCheckMs);
        if (Number.isFinite(rawCheckMs) && rawCheckMs <= 0)
            return;
        const st = getSocialV2State(key);
        if (st.pendingWakeTimer || st.sleepTimer || st.replyCheckTimer)
            return;
        let delay = boundedTimerDelay(Number(cfg.socialV2?.autoReplyCheckMs) || 30000, 30000, 1000);
        const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
        const recentSelf = recent.filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 15000);
        const askedQuestion = recentSelf.some((m) => /[?？吗呢怎么有没有能不能]/.test(String(m.text || m.plain || '')));
        if (askedQuestion)
            delay = Math.round(delay * 1.5);
        if (recentSelf.length >= 3)
            delay = Math.round(delay * 1.3);
        delay = boundedTimerDelay(delay, 30000, 1000);
        st.replyCheckTimer = setTimeout(() => {
            st.replyCheckTimer = null;
            void sendWakePromptV2(key, 'replyCheck').catch((error) => log(`[reserved2] replyCheck 唤醒异常 ${key}:`, error?.message ?? error));
        }, delay);
        st.replyCheckTimer.unref?.();
        log(`[reserved2] 已安排回复检查唤醒 ${key}，${Math.round(delay / 1000)}s 后检查`);
    }
    return { compressPrivateSessionSummaryV2, cancelReplyCheckV2, scheduleReplyCheckV2 };
}
export function createMergePreparation(ports, { isConversationBusyV2 }, { prebuildWakePromptBundleV2 }, latestIncomingV2) {
    const { cfg, socialV2, getCurrentMode, isSessionAllowedInCurrentMode, getBotForKey, extensionManager, getSocialV2State, isGroupMutedNow, wakeRateLimitV2, prewarmWakeTransport, prewarmWakeInputs, isIdleAgyGroup, } = ports;
    function maybeNotifyPrivateTypingV2(key, st) {
        if (cfg.socialV2?.send?.typingStatus === false || !/^qq:private:\d+$/.test(key))
            return;
        if (cfg.socialV2?.enabled === false ||
            socialV2.paused ||
            getCurrentMode() !== 'reserved2' ||
            (typeof isSessionAllowedInCurrentMode === 'function' && !isSessionAllowedInCurrentMode(key)))
            return;
        const nowMs = Date.now();
        if (!st._lastTypingStatusAt || nowMs - st._lastTypingStatusAt >= 4000) {
            st._lastTypingStatusAt = nowMs;
            const privUid = key.slice('qq:private:'.length);
            try {
                const targetBot = typeof getBotForKey === 'function' ? getBotForKey(key) : null;
                if (targetBot && typeof targetBot.setInputStatus === 'function') {
                    void Promise.resolve(targetBot.setInputStatus(privUid, 1)).catch((cause) => fallbackChannel.publish('bridge.v5-scheduler-timers:notify:maybeNotifyPrivateTypingV2.resolve', cause));
                }
            }
            catch (cause) {
                fallbackChannel.publish('bridge.wake-scheduler-runtime:fallback:maybeNotifyPrivateTypingV2.getBotForKey', cause);
            }
        }
    }
    async function prepareDuringMerge(key, st, reason, timer, ticket) {
        const gated = extensionManager && (!extensionManager.hasHook || (await extensionManager.hasHook('onBeforeWake')));
        if (timer !== st.pendingWakeTimer ||
            st !== getSocialV2State(key) ||
            cfg.socialV2?.enabled === false ||
            socialV2.paused ||
            getCurrentMode() !== 'reserved2' ||
            !isSessionAllowedInCurrentMode(key) ||
            isGroupMutedNow(key) ||
            isConversationBusyV2(key, st, true) ||
            !st.unread?.length ||
            wakeRateLimitV2(key, reason, st, Date.now()).waitMs)
            return;
        const last = latestIncomingV2(st);
        if (!last)
            return;
        // No transcript, generation or recall before an interception hook. Only
        // establish the connection and refresh the local quota snapshot.
        if (gated) {
            prewarmWakeTransport?.();
            void extensionManager.prewarmWakeQuota?.();
            return;
        }
        if (typeof prewarmWakeInputs === 'function')
            prewarmWakeInputs(key, reason, st, ticket);
        try {
            // Delay lore matching until this wake owns its lease.
            prebuildWakePromptBundleV2(key, reason, st, true);
        }
        catch (cause) {
            fallbackChannel.publish('bridge.wake-scheduler-runtime:fallback:prepareDuringMerge.prebuildWakePromptBundleV2', cause);
        }
        maybeNotifyPrivateTypingV2(key, st);
    }
    function usesDirectAtDefaults() {
        const fp = cfg.socialV2?.fastPath;
        const wake = cfg.socialV2?.wake ?? {};
        return !(fp?.directAtTurbo !== true ||
            fp.enabled === false ||
            fp.punctFastDebounce === false ||
            wake.preSleepWaitEnabled === true ||
            wake.messageMergeEnabled === false ||
            wake.punctFastWaitMs !== undefined ||
            Number(wake.directBatchWindowMs ?? 500) !== 500 ||
            Number(wake.messageMergeWaitMs ?? DEFAULT_MESSAGE_MERGE_WAIT_MS) !== DEFAULT_MESSAGE_MERGE_WAIT_MS ||
            Number(wake.messageMergeMaxWaitMs ?? DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS) !== DEFAULT_MESSAGE_MERGE_MAX_WAIT_MS);
    }
    function canShortenDirectAtV2(key, st, direct) {
        if (!usesDirectAtDefaults() || Number(st.wakeConfig?.directBatchWindowMs ?? 500) !== 500)
            return false;
        const { msg, text } = direct;
        const checkedAt = Date.now();
        if (!/^(?:qq|wechat):group:\d+$/.test(key) ||
            !msg ||
            !msg.messageId ||
            msg.isSelf ||
            msg.recalled ||
            msg.quoteTargetIsSelf ||
            msg.hasMedia ||
            msg.hasForward ||
            msg.media?.length ||
            msg.forwardIds?.length ||
            st.unread?.length !== 1 ||
            st.unread[0] !== msg ||
            st.recentMessages?.at(-1) !== msg ||
            st.lastUnreadSeq !== msg.seq ||
            !(msg.receivedAt && Number(msg.receivedAt) > 0 && msg.receivedAt <= checkedAt) ||
            text.length > 120 ||
            /[\r\n@]|^[/.。]/u.test(text) ||
            !hasTerminalSentencePunctuation(text) ||
            st.pendingWakeReason !== 'atMention' ||
            st.pendingWakeReasons?.length ||
            st.rateLimitRetryTimer)
            return false;
        const previous = st.recentMessages.at(-2);
        if (previous && !(msg.receivedAt - Number(previous.receivedAt || previous.time) >= 2500))
            return false;
        return (isIdleAgyGroup?.(key) === true &&
            getCurrentMode() === 'reserved2' &&
            !isConversationBusyV2(key, st, true) &&
            !isGroupMutedNow(key) &&
            !wakeRateLimitV2(key, 'atMention', st, checkedAt).waitMs);
    }
    return { maybeNotifyPrivateTypingV2, prepareDuringMerge, canShortenDirectAtV2 };
}
export function createPendingTimer(ports, { maybeNotifyPrivateTypingV2, prepareDuringMerge, canShortenDirectAtV2 }) {
    const { sendWakePromptV2, log, extensionManager, getSocialV2State, prewarmWakeInputs, cfg } = ports;
    const pendingPrewarms = new WeakMap();
    function armPendingWakeTimerV2(key, st, delayMs, fallbackReason, direct = null) {
        clearTimeout(pendingPrewarms.get(st));
        pendingPrewarms.delete(st);
        if (st.pendingWakeTimer) {
            clearTimeout(st.pendingWakeTimer);
            st.pendingWakeTimer = null;
        }
        const cleanDelay = Math.max(0, delayMs);
        const scheduledAt = Date.now();
        st.pendingWakeDeadlineAt = scheduledAt + cleanDelay;
        const prepTicket = {};
        const fire = () => {
            st.pendingWakeTimer = null;
            st.pendingWakeFirstAt = 0;
            st.pendingWakeDeadlineAt = 0;
            st.pendingWakeImmediateDeadlineAt = 0;
            const finalReason = st.pendingWakeReason || fallbackReason;
            const triggerSeq = Number(st.pendingWakeTriggerSeq) || 0;
            st.pendingWakeReason = null;
            st.pendingWakeTriggerSeq = 0;
            st.pendingDirectSender = '';
            void sendWakePromptV2(key, finalReason, scheduledAt, null, prepTicket, triggerSeq).catch((error) => log(`[reserved2] 计划唤醒异常 ${key}:`, error?.message ?? error));
        };
        const earlyMs = direct ? Math.max(0, Number(direct.msg.receivedAt) + 120 - scheduledAt) : cleanDelay;
        if (direct && earlyMs < cleanDelay && canShortenDirectAtV2(key, st, direct)) {
            let hooksClear = !extensionManager;
            if (extensionManager) {
                void Promise.resolve()
                    .then(() => extensionManager.hasHook?.('onBeforeWake'))
                    .then((active) => {
                    hooksClear = active === false;
                })
                    .catch((cause) => fallbackChannel.publish('bridge.v5-scheduler-timers:fallback:armPendingWakeTimerV2.then', cause));
            }
            st.pendingWakeTimer = setTimeout(() => {
                const remaining = Math.max(0, scheduledAt + cleanDelay - Date.now());
                if (remaining && !(hooksClear && direct.intakeClear() && st === getSocialV2State(key) && canShortenDirectAtV2(key, st, direct))) {
                    st.pendingWakeTimer = setTimeout(fire, remaining);
                    st.pendingWakeTimer.unref?.();
                    return;
                }
                fire();
            }, earlyMs);
        }
        else {
            st.pendingWakeTimer = setTimeout(fire, cleanDelay);
        }
        st.pendingWakeTimer.unref?.();
        if (/^private(?:[:@]|$)/.test(String(fallbackReason || ''))) {
            maybeNotifyPrivateTypingV2(key, st);
        }
        if (typeof prewarmWakeInputs === 'function' &&
            cfg.socialV2?.fastPath?.enabled !== false &&
            cfg.socialV2?.fastPath?.debouncePrewarm !== false &&
            cleanDelay >= 45 &&
            /^(?:private|atMention|nameMention|direct|poke|question|speaker|keyword|anyMessage)(?:[:@]|$)/.test(fallbackReason)) {
            const timer = st.pendingWakeTimer;
            const prewarmLeadDelay = cleanDelay <= 620 ? 15 : Math.max(45, cleanDelay - 500);
            const prewarmTimer = setTimeout(() => {
                pendingPrewarms.delete(st);
                if (timer === st.pendingWakeTimer)
                    void prepareDuringMerge(key, st, fallbackReason, timer, prepTicket).catch((cause) => fallbackChannel.publish('bridge.v5-scheduler-timers:fallback:prewarmTimer.prepareDuringMerge', cause));
            }, prewarmLeadDelay);
            pendingPrewarms.set(st, prewarmTimer);
            prewarmTimer.unref?.();
        }
    }
    return { armPendingWakeTimerV2 };
}
