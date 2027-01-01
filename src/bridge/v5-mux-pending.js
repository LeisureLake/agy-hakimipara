import { imageArchive } from '../generated-image-archive.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { cancelRecalledMessage } from './message-intake.js';
import { createTurnCollector } from '../turn-collector.js';
import { errorMessage } from './v5-mux-contracts.js';
export function createPendingAnswers(ports) {
    const { getApi, withTimeout, log, pending, sendToQQ, APPROVE_WORDS, REJECT_WORDS } = ports;
    async function cancelPendingEntry(entry) {
        if (!entry)
            return;
        const api = getApi();
        try {
            if (entry.kind === 'approval') {
                await withTimeout(api.respond({
                    clientId: entry.clientId,
                    eventId: entry.eventId,
                    outcome: { kind: 'result', value: 'rejected' },
                }), 5000, '取消挂起回执');
                log(`已取消挂起审批（拒绝回执）: ${entry.eventId ?? entry.rpcId}`);
            }
            else if (entry.kind === 'question') {
                await withTimeout(api.respond({
                    clientId: entry.clientId,
                    eventId: entry.eventId,
                    outcome: { kind: 'result', value: { answers: [] } },
                }), 5000, '取消挂起回执');
                log(`已取消挂起提问（空答案回执）: ${entry.eventId ?? entry.rpcId}`);
            }
        }
        catch (error) {
            log('取消挂起请求回执失败:', errorMessage(error) ?? error);
        }
    }
    async function handlePendingAnswer(p, answerText, key, isOwner = false) {
        const api = getApi();
        if (p.kind === 'question') {
            if (!isOwner)
                return false;
            const answers = [];
            for (const q of p.questions) {
                const opts = q.options ?? [];
                const hit = opts.find((o) => o.label.trim().toLowerCase() === answerText.trim().toLowerCase());
                if (hit)
                    answers.push({ id: q.id, selected: [hit.label] });
                else
                    answers.push({ id: q.id, selected: [], custom: answerText });
            }
            try {
                const receipt = await api.respond({
                    clientId: p.clientId,
                    eventId: p.eventId,
                    outcome: { kind: 'result', value: { answers } },
                });
                log(`已回答提问 (${key}):`, receipt);
                if (pending.get(key) === p)
                    pending.delete(key);
            }
            catch (error) {
                log('回答问题失败（保留挂起以便重试）:', errorMessage(error));
                await sendToQQ(key, '⚠️ 回答提交失败，请再回复一次。');
            }
            return;
        }
        if (p.kind === 'approval') {
            if (!isOwner) {
                await sendToQQ(key, '审批仅管理员可操作');
                return;
            }
            const t = answerText.trim().toLowerCase();
            let outcome = null;
            for (const w of APPROVE_WORDS)
                if (t === w)
                    outcome = 'allowed-once';
            for (const w of REJECT_WORDS)
                if (t === w)
                    outcome = 'rejected';
            if (!outcome) {
                await sendToQQ(key, '请回复「通过」或「拒绝」来决定这个审批');
                return;
            }
            try {
                const receipt = await api.respond({
                    clientId: p.clientId,
                    eventId: p.eventId,
                    outcome: { kind: 'result', value: outcome },
                });
                log(`已处理审批 (${key}): ${outcome}`, receipt);
                await sendToQQ(key, outcome === 'allowed-once' ? '✅ 已通过审批' : '❌ 已拒绝审批');
                if (pending.get(key) === p)
                    pending.delete(key);
            }
            catch (error) {
                log('处理审批失败（保留挂起以便重试）:', errorMessage(error));
                await sendToQQ(key, '⚠️ 审批回执提交失败，请再回复一次「通过」或「拒绝」。');
            }
            return;
        }
    }
    return { cancelPendingEntry, handlePendingAnswer };
}
export function createRecall(ports) {
    const { convKey, canonicalV2Key, getSocialV2, replyInfoCache, messageMediaStore, seenForwardIds, saveSocialV2State, log } = ports;
    function handleRecallNotice(event) {
        const type = event?.notice_type;
        if (type !== 'group_recall' && type !== 'friend_recall')
            return false;
        const channel = event?._channel === 'wechat' ? 'wechat' : 'qq';
        const groupId = event?.group_id ?? event?.groupId ?? null;
        const key = groupId != null ? convKey('group', String(groupId), channel) : convKey('private', String(event?.user_id ?? ''), channel);
        const canonical = canonicalV2Key(key);
        const messageId = event?.message_id != null ? String(event.message_id) : '';
        if (!canonical || !messageId)
            return false;
        void imageArchive(messageMediaStore)?.recall(canonical, messageId);
        const st = getSocialV2().conversations.get(canonical);
        if (!st)
            return false;
        const originals = [...(st.recentMessages || []), ...(st.unread || [])].filter((m) => m && String(m.messageId ?? '') === messageId);
        if (!originals.length)
            return false;
        for (const original of originals)
            cancelRecalledMessage(original);
        const placeholder = (m) => ({
            ...m,
            text: '[该消息已被撤回]',
            plain: '[该消息已被撤回]',
            tail: '',
            media: [],
            hasMedia: false,
            forwardIds: [],
            hasForward: false,
            recalled: true,
        });
        for (const field of ['recentMessages', 'unread']) {
            st[field] = (st[field] || []).map((m) => (String(m?.messageId ?? '') === messageId ? placeholder(m) : m));
        }
        for (const cached of replyInfoCache.keys()) {
            if (String(cached).startsWith(`${canonical}:`))
                replyInfoCache.delete(cached);
        }
        const media = messageMediaStore.get(canonical);
        if (media) {
            media.delete(messageId);
            for (const m of originals)
                if (m.seq != null)
                    media.delete(String(m.seq));
        }
        for (const m of originals) {
            for (const fid of m.forwardIds || [])
                seenForwardIds.get(canonical)?.delete(String(fid));
        }
        saveSocialV2State({ key: canonical });
        log(`已处理撤回：${canonical} messageId=${messageId}`);
        return true;
    }
    return { handleRecallNotice };
}
export function createLearner(ports) {
    const { learnerSessions, learnerCollectors, learnerWaiters, cleanupOrphanLearnerSession } = ports;
    function handleLearnerSessionEvent(frame) {
        if (!learnerSessions.has(frame.sessionId))
            return false;
        let learnerCollector = learnerCollectors.get(frame.sessionId) ?? null;
        if (!learnerCollector && frame.event.type === 'turn/start') {
            learnerCollector = createTurnCollector();
            learnerCollectors.set(frame.sessionId, learnerCollector);
            const activeWaiter = learnerWaiters.get(frame.sessionId)?.[0];
            if (activeWaiter)
                activeWaiter._accumText = '';
        }
        if (frame.event.type === 'assistant/text_delta') {
            const activeWaiter = learnerWaiters.get(frame.sessionId)?.[0];
            if (activeWaiter && typeof activeWaiter.onDelta === 'function') {
                const delta = String(frame.event.data?.delta ?? '');
                const fullText = typeof frame.event.data?.fullText === 'string' ? frame.event.data.fullText : `${activeWaiter._accumText || ''}${delta}`;
                activeWaiter._accumText = fullText;
                try {
                    activeWaiter.onDelta({
                        delta,
                        fullText,
                        step: Number.isFinite(Number(frame.event.data?.step)) ? Number(frame.event.data.step) : 0,
                    });
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.mux-pending-and-notices:fallback:handleLearnerSessionEvent.onDelta', cause);
                }
            }
        }
        const learnerEnded = learnerCollector?.push(frame.event);
        if (learnerEnded?.reason && typeof learnerEnded.reason === 'object' && 'kind' in learnerEnded.reason) {
            learnerCollectors.delete(frame.sessionId);
            const waiters = learnerWaiters.get(frame.sessionId) ?? [];
            const waiter = waiters.shift();
            if (waiters.length === 0)
                learnerWaiters.delete(frame.sessionId);
            if (waiter) {
                clearTimeout(waiter.timer);
                if (learnerEnded.reason.kind === 'completed') {
                    const finalText = learnerEnded.text.trim() ? learnerEnded.text : String(waiter._accumText || '');
                    if (finalText.trim()) {
                        waiter.resolve(finalText);
                    }
                    else {
                        waiter.reject(new Error('学习会话已完成但返回空文本'));
                    }
                }
                else {
                    const errDetail = ('error' in learnerEnded.reason && errorMessage(learnerEnded.reason.error)) || learnerEnded.reason.kind;
                    waiter.reject(new Error(`学习会话 turn 未正常完成：${errDetail}`));
                }
            }
            cleanupOrphanLearnerSession?.(frame);
        }
        return true;
    }
    return { handleLearnerSessionEvent };
}
export function createRegistration(ports, cancelPendingEntry) {
    const { pending, log, sendToQQ, getCfg } = ports;
    async function registerPending(key, entry) {
        const existing = pending.get(key);
        if (existing) {
            clearTimeout(existing.timer);
            pending.delete(key);
            log(`新挂起请求覆盖旧请求 (${key})`);
            cancelPendingEntry(existing).catch((cause) => fallbackChannel.publish('bridge.v5-mux-pending:fallback:registerPending.cancelPendingEntry', cause));
        }
        const timer = setTimeout(() => {
            if (pending.get(key) === entry) {
                pending.delete(key);
                log(`挂起请求超时 (${key})`);
                cancelPendingEntry(entry).catch((cause) => fallbackChannel.publish('bridge.v5-mux-pending:fallback:timer.cancelPendingEntry', cause));
                sendToQQ(key, '⏰ 等待回答超时，已取消该请求');
            }
        }, getCfg().questionTimeoutMs);
        entry.timer = timer;
        pending.set(key, entry);
    }
    return { registerPending };
}
