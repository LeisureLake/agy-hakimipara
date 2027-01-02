import { fallbackChannel } from '../runtime-error-telemetry.js';
import { attachRequestDisconnectGuard, waitForSessionActivityOrBudget } from './session-activity.js';
import { looksLikeUnfinished } from '../v2-wait.js';
import { limitMcpWait } from '../v5/inspect-contracts.js';
import { computeTurnReadOnlyLeaseMs } from './turn-access-policy.js';
import { sniffWakePromptIntents, syncWakeImageTaskLease } from './wake-intents.js';
function validateWait({ ctx, req, sendJson }, body) {
    const key = String(body.key ?? '').trim();
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (body.purpose !== undefined && !['messages', 'reply'].includes(body.purpose)) {
        sendJson({ ok: false, error: 'purpose 必须是 messages（等后续消息）或 reply（回复前短静默）' }, 400);
        return true;
    }
    const replyWait = body.purpose === 'reply';
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('waitMessages')) {
        sendJson({ ok: false, error: '工具未启用：qq_wait_for_messages' }, 403);
        return true;
    }
    if (ctx.socialV2.paused) {
        const st = ctx.getSocialV2State(key);
        sendJson({
            ok: true,
            key,
            paused: true,
            arrived: false,
            timeout: false,
            waitedMs: 0,
            newMessages: [],
            readThroughSeq: ctx.readThroughSeqV2(st),
            unreadCount: st.unread.length,
        });
        return true;
    }
    const waitCfg = ctx.cfg.socialV2?.wait ?? {};
    const minNew = Math.max(1, Math.round(Number(body.minNewMessages) || 1));
    const defaultMs = Number(waitCfg.defaultMs) || 30000;
    const minMs = Math.max(100, Number(waitCfg.minMs) || 5000);
    const maxMs = Math.max(minMs, Number(waitCfg.maxMs) || 600000);
    const requestedTimeoutMs = Math.min(maxMs, Math.max(minMs, Math.round(Number(body.timeoutMs) || defaultMs)));
    // Google Antigravity 客户端对单次 MCP 工具调用设有 180s (3m0s) 硬超时：
    // 两个 Antigravity 后端都要为 MCP 返回留出余量。
    const backend = ctx.isAgyBackend && ctx.api.getLiveStatus?.()?.backend;
    const timeoutMs = replyWait ? requestedTimeoutMs : limitMcpWait(backend, requestedTimeoutMs);
    const st = ctx.getSocialV2State(key);
    // 同一会话只允许一个长轮询等待，避免并发挂起耗尽 HTTP handler。
    // 租约按**归一后的** key 记账：`group:0123` 与 `group:123` 是同一个会话，
    // 用原始 key 会给出两个租约槽（同一会话并发多个 5~10 分钟等待、互相踩水位）。
    // 租约过期则视为残留（handler 异常退出没清干净），允许接管而不是永久 429。
    const leaseKey = ctx.canonicalV2Key(key) ?? key;
    if (ctx.activeWaits.has(leaseKey) && Date.now() - ctx.activeWaits.get(leaseKey) < ctx.ACTIVE_WAIT_LEASE_MS) {
        // 带上「还要等多久」和可执行动作：只说「请等待它结束」时，模型只会立刻重试，
        // 十几分钟里把几十万 token 的上下文空转烧掉（2026-10-07 那次事故）。
        const waitUntil = ctx.activeWaits.get(leaseKey) + ctx.ACTIVE_WAIT_LEASE_MS;
        sendJson({
            ok: false,
            error: '该会话已有一个等待中的 qq_wait_for_messages，请等待它结束；不要立刻重试（重试只会再拿到同样的拒绝）。',
            retryAfterMs: Math.max(0, waitUntil - Date.now()),
            hint: '若你只是要完成沉睡前观察：静候即可，观察窗口会随时间自然届满，不需要再发等待。',
        }, 429);
        return true;
    }
    return { key, replyWait, waitCfg, minNew, requestedTimeoutMs, backend, timeoutMs, st, leaseKey };
}
function startWait({ ctx, req, res }, body, { leaseKey, waitCfg, st, key, replyWait }) {
    const leaseStamp = Date.now();
    ctx.activeWaits.set(leaseKey, leaseStamp);
    // 只由「自己那一份租约」负责删除：超时接管后，旧等待结束时不能把新租约删掉。
    let unbindWaitClose = null;
    const finishWait = () => {
        if (ctx.activeWaits.get(leaseKey) === leaseStamp)
            ctx.activeWaits.delete(leaseKey);
        if (typeof unbindWaitClose === 'function') {
            const fn = unbindWaitClose;
            unbindWaitClose = null;
            fn();
        }
    };
    const abortWaitListeners = new Set();
    let aborted = false;
    unbindWaitClose = attachRequestDisconnectGuard(req, res, () => {
        aborted = true;
        finishWait();
        for (const fn of [...abortWaitListeners]) {
            try {
                fn();
            }
            catch (cause) {
                fallbackChannel.publish('routes.social-v2-wait-and-inspect:fallback:postSocialV2Wait.fn', cause);
            }
        }
    });
    res?.on?.('finish', finishWait);
    const minQuietAfterNewMs = Number.isFinite(Number(waitCfg.minQuietAfterNewMs)) ? Math.max(0, Number(waitCfg.minQuietAfterNewMs)) : 10000;
    const suggestedQuietMs = Math.max(ctx.suggestQuietMsV2(st), minQuietAfterNewMs);
    const rawQuietMs = body.quietMs != null ? Number(body.quietMs) : suggestedQuietMs;
    // 收到新消息后至少再等 minQuietAfterNewMs（默认 10 秒），防止抢话；
    // 即使 AI 传了 quietMs=0，也会被抬升到最小静默窗口。
    // 同时给 quietMs 加上限，避免被模型/群友诱导导致 HTTP handler 长时间挂起。
    const maxQuietMs = Math.max(minQuietAfterNewMs, Math.min(120000, Number(waitCfg.maxMs) || 600000));
    const quietMs = Math.min(maxQuietMs, Math.max(minQuietAfterNewMs, Math.round(rawQuietMs) || 0));
    const clearPendingMergeState = () => {
        if (st.pendingWakeTimer) {
            clearTimeout(st.pendingWakeTimer);
            st.pendingWakeTimer = null;
        }
        st.pendingWakeFirstAt = 0;
        st.pendingWakeDeadlineAt = 0;
        st.pendingWakeImmediateDeadlineAt = 0;
        st.pendingWakeReason = null;
        st.pendingDirectSender = '';
    };
    clearPendingMergeState();
    ctx.cancelReplyCheckV2(key); // AI 正在主动等待，取消回复检查定时器避免重复唤醒
    // A reply wait must also include messages received while the model
    // was reading/thinking after its snapshot, before this HTTP request.
    const requestSeq = st.lastUnreadSeq || 0;
    const baseline = replyWait && (ctx.v2ToolEnabled('getUnread') || ctx.v2ToolEnabled('getRecent')) ? ctx.readThroughSeqV2(st) : requestSeq;
    const start = Date.now();
    const registerAbortWake = (fn) => {
        abortWaitListeners.add(fn);
        return () => abortWaitListeners.delete(fn);
    };
    return {
        start,
        quietMs,
        baseline,
        maxQuietMs,
        finishWait,
        clearPendingMergeState,
        suggestedQuietMs,
        registerAbortWake,
        get aborted() {
            return aborted;
        },
    };
}
function updateObservation(ctx, { key, st, backend, replyWait, requestedTimeoutMs }, quietMs, arrived, lastNewAt, waitedMs) {
    const rawPreSleepWaitMs = Math.max(0, Number(ctx.cfg.socialV2?.wake?.preSleepWaitMs) || 300000);
    const preSleepWaitMs = limitMcpWait(backend, rawPreSleepWaitMs);
    const preSleepCountsAsObservation = !replyWait && requestedTimeoutMs >= preSleepWaitMs;
    const quiet = (replyWait || (arrived && quietMs > 0)) && Date.now() - lastNewAt >= quietMs;
    const preSleepAttempt = !replyWait && requestedTimeoutMs >= preSleepWaitMs;
    const preSleepSatisfiedNow = !replyWait && (!arrived ? waitedMs >= preSleepWaitMs - 1000 : quiet && Date.now() - lastNewAt >= preSleepWaitMs);
    if (preSleepSatisfiedNow) {
        st.preSleepWaitSatisfiedAt = Date.now();
        st.preSleepWaitObservedAt = 0;
        st.preSleepWaitAccumMs = 0;
    }
    else if (!replyWait && !arrived) {
        // 短等待不累计：必须单次等满观察窗口（或实际安静时间已足够时由 preSleepWaitBlockedV2 放行）
        st.preSleepWaitAccumMs = 0;
    }
    else if (!replyWait) {
        // 等待期间有新消息：
        // - 如果这是一次沉睡前观察尝试，则标记“已观察”，AI 看过 newMessages 后可自行决定是否参与；
        // - 否则只清空累计，不算完成沉睡前观察。
        if (preSleepAttempt) {
            st.preSleepWaitObservedAt = Date.now();
        }
        st.preSleepWaitAccumMs = 0;
    }
    const preSleepBlocked = ctx.preSleepWaitBlockedV2(st, key);
    const preSleepRemainingMs = preSleepBlocked ? Math.max(0, preSleepWaitMs - (st.lastIncomingAt || 0 ? Date.now() - st.lastIncomingAt : 0)) : 0;
    if (!replyWait)
        ctx.saveSocialV2State();
    return { quiet, preSleepSatisfiedNow, preSleepWaitMs, preSleepRemainingMs, preSleepBlocked, preSleepCountsAsObservation };
}
function sendWaitResult({ ctx, req, sendJson }, { key, replyWait, st, timeoutMs }, { baseline, clearPendingMergeState, finishWait, quietMs, suggestedQuietMs, start }, { quiet, preSleepSatisfiedNow, preSleepWaitMs, preSleepRemainingMs, preSleepBlocked, preSleepCountsAsObservation, }, arrived, waitedMs) {
    // Each buffer is governed by its own tool switch: the unread buffer by
    // getUnread, the recent buffer by getRecent. A disabled switch must not leak
    // through either newMessages or the watermark, so the buffer is dropped
    // before arrival is judged -- not filtered afterwards.
    const history = replyWait
        ? [...(ctx.v2ToolEnabled('getUnread') ? st.unread : []), ...(ctx.v2ToolEnabled('getRecent') ? st.recentMessages : [])]
        : Array.isArray(st.recentMessages)
            ? st.recentMessages
            : [];
    // ── 漏消息窗口（2026-10-18 修）──────────────────────────────────
    //
    // 旧实现按 `seq > baseline` 取"本次等待期间新到的"，而 baseline 对普通等待是
    // **请求开始时的 lastUnreadSeq**。于是「模型思考/发消息那几秒里到达的消息」
    // 永远落在窗口外：本次不返回、下次请求的 baseline 已经越过它们 ⇒ 既没展示给模型，
    // 也没进 readThroughSeq（连续游标）⇒ 水位从此卡死。
    // 实测：会话末段 readThroughSeq 钉在 185，可模型已经看过 205，
    // 之后每次等待都要多读一次 unread 才能收尾；期间有人 @ 也完全没进本回合。
    //
    // 现在按**已读过水位**取：凡是没有进入 readThroughSeq 的消息，一律补给它。
    // `arrived` 仍按 requestSeq 判（"有没有新动静"语义不变），所以等待不会变成忙轮询；
    // 只要这次确实返回了，返回的就是「从水位起连续的一段」，模型据此能正常推进水位。
    const watermarkAtRequest = ctx.readThroughSeqV2(st);
    const pendingFloor = Math.min(baseline, watermarkAtRequest);
    const fullPending = [...new Map(history.filter((m) => m && !m.isSelf && (m.seq || 0) > pendingFloor).map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
    // 有上限：一次倒 30 条旧账会把上下文挤爆。**必须从最老的开始取**（连续，
    // 水位才推得动）；被截断时 partial=true，提示模型用 unread 工具续读。
    const waitCap = Math.min(50, Math.max(12, Number(ctx.cfg.socialV2?.context?.unreadLimit) || 30));
    const pending = fullPending.length > waitCap ? fullPending.slice(0, waitCap) : fullPending;
    const pendingTruncated = fullPending.length > pending.length;
    // `arrived` is recomputed against what this request may actually hand over,
    // so a suppressed buffer cannot report an arrival it is not allowed to show.
    const newMessages = replyWait ? pending : arrived ? pending : [];
    const readThroughSeq = req.headers['x-agent-token'] ? ctx.noteModelMessagesV2(st, newMessages) : ctx.readThroughSeqV2(st);
    const lastNew = newMessages.length
        ? newMessages[newMessages.length - 1]
        : replyWait
            ? [...st.recentMessages].reverse().find((m) => m && !m.isSelf)
            : null;
    const lastMessageUnfinished = lastNew ? looksLikeUnfinished(String(lastNew.tail || lastNew.plain || lastNew.text || '')) : false;
    if (req.headers['x-agent-token'] && ctx.activeTurnReadOnlyLeases instanceof Map) {
        const canonLeaseKey = ctx.canonicalV2Key?.(key) || key;
        const leaseKey = ctx.activeTurnReadOnlyLeases.has(canonLeaseKey)
            ? canonLeaseKey
            : ctx.activeTurnReadOnlyLeases.has(key)
                ? key
                : canonLeaseKey;
        const prevLease = ctx.activeTurnReadOnlyLeases.get(leaseKey);
        const nowLeaseMs = Date.now();
        const nextExpiresAt = Math.max(Number(prevLease?.expiresAt) || 0, nowLeaseMs + computeTurnReadOnlyLeaseMs(ctx.cfg));
        let nextLease = prevLease && Number(prevLease.expiresAt) > 0
            ? { ...prevLease, expiresAt: nextExpiresAt }
            : /(?:^|:)group:/i.test(canonLeaseKey) &&
                ctx.cfg?.socialV2?.wake?.preSleepWaitEnabled === true &&
                ctx.cfg?.socialV2?.fastPath?.scopedReadOnlyMcp !== false &&
                ctx.cfg?.socialV2?.fastPath?.scopedReadOnlyMcp !== true
                ? { mode: 'open', enforceTextReadOnly: false, enforceActionGate: false, allowedCategories: [], expiresAt: nextExpiresAt }
                : null;
        if (newMessages.length > 0) {
            const selfNames = [
                typeof ctx.getSelfDisplayName === 'function' ? ctx.getSelfDisplayName() : '',
                ctx.cfg?.workspaceTitle || '',
            ].filter(Boolean);
            const waitSniff = sniffWakePromptIntents({ unreadMessages: newMessages, directedWake: true, selfNames });
            const imagegenAllowed = typeof ctx.v2ToolEnabled === 'function'
                ? Boolean(ctx.v2ToolEnabled('sendGeneratedImage') || ctx.v2ToolEnabled('codexGenerateImage'))
                : true;
            if (waitSniff.needsImageGen) {
                const imgTask = syncWakeImageTaskLease({
                    key: canonLeaseKey,
                    intentSniff: waitSniff,
                    imagegenAllowed,
                    conversationId: st?.lastConversationId || '',
                    now: nowLeaseMs,
                });
                if (imgTask) {
                    st._activeImageTask = {
                        taskId: imgTask.id,
                        requesterUserIds: [...imgTask.requesterSet],
                        expiresAt: imgTask.expiresAt,
                    };
                    if (nextLease) {
                        const cats = new Set(Array.isArray(nextLease.allowedCategories) ? nextLease.allowedCategories : []);
                        cats.add('imageGen');
                        cats.add('imageSend');
                        nextLease = {
                            ...nextLease,
                            allowedCategories: [...cats],
                            deliveryOnly: false,
                            imageTaskId: imgTask.id,
                            imageGenUserIds: [...imgTask.requesterSet],
                        };
                    }
                }
            }
            else if (waitSniff.needsImageDelivery && nextLease) {
                const cats = new Set(Array.isArray(nextLease.allowedCategories) ? nextLease.allowedCategories : []);
                cats.add('imageSend');
                const mergedDeliveryUids = [
                    ...new Set([
                        ...(Array.isArray(nextLease.imageDeliveryUserIds) ? nextLease.imageDeliveryUserIds : []),
                        ...(Array.isArray(waitSniff.imageDeliveryUserIds) ? waitSniff.imageDeliveryUserIds : []),
                    ]),
                ];
                nextLease = {
                    ...nextLease,
                    allowedCategories: [...cats],
                    ...(!nextLease.imageTaskId ? { deliveryOnly: true } : {}),
                    imageDeliveryUserIds: mergedDeliveryUids,
                };
            }
        }
        if (nextLease) {
            ctx.activeTurnReadOnlyLeases.set(leaseKey, nextLease);
        }
    }
    clearPendingMergeState();
    finishWait();
    sendJson({
        ok: true,
        key,
        purpose: replyWait ? 'reply' : 'messages',
        arrived,
        quiet,
        quietMs,
        suggestedQuietMs,
        speakerLikelyDone: quiet,
        lastMessageUnfinished,
        timeout: replyWait ? !quiet : !arrived || (quietMs > 0 && !quiet && Date.now() - start >= timeoutMs),
        waitedMs,
        preSleepWaitSatisfied: preSleepSatisfiedNow,
        preSleepWaitObserved: !replyWait && !!st.preSleepWaitObservedAt,
        // 补发被上限截断时告诉模型「还有更老的没给」，它才知道要用 unread(afterSeq=readThroughSeq) 续读。
        ...(pendingTruncated ? { partial: true } : {}),
        // A reply check has no sleep countdown; showing one here suggests
        // the model should complete sleep observation before its first reply.
        ...(!replyWait ? { preSleepWaitMs, preSleepWaitRemainingMs: preSleepRemainingMs } : {}),
        // ── 直接说「现在能不能收尾、该怎么收」 ────────────────────────────
        //
        // 为什么不能只给 preSleepWaitRemainingMs 让模型自己解读：实测它会用一次
        // timeoutMs=90000 的等待去凑 180 秒的观察窗口（闸门根本不认），然后再补一次 180 秒，
        // 白花一轮。这里把闸门的判断结果和**该发的参数**直接写给它，
        // 并且**只在闸门真的放行时**才说「可以收尾」——绝不诱导它提前设置潜水
        // （那会被桥接 400 拒绝，反而更慢）。
        ...(!replyWait
            ? {
                canSleepNow: !preSleepBlocked,
                countsAsObservation: preSleepCountsAsObservation,
                hint: preSleepBlocked
                    ? `还不能收尾：还需约 ${Math.ceil(preSleepRemainingMs / 1000)} 秒没有新消息。要完成沉睡前观察，请用 qq_wait_for_messages(timeoutMs=${preSleepWaitMs}) 一次等满——更短的 timeoutMs 不算观察，满足不了闸门（本次 ${Math.round(timeoutMs)}ms ${preSleepCountsAsObservation ? '达标' : '不达标'}）。`
                    : '现在可以直接收尾：qq_mark_read(throughSeq=已读水位) 或 qq_set_wake_config(throughSeq=已读水位, config=…)。不用再等一轮。',
            }
            : {
                hint: newMessages.length > 0
                    ? `等待期间收到 ${newMessages.length} 条补充消息，最新已读水位已推进至 readThroughSeq=${readThroughSeq}；回复或标已读收尾时请务必使用最新 seq=${readThroughSeq}（勿沿用旧快照 seq）。`
                    : `防抢话短静默等待已完成且无新补充消息，请直接处理消息并用 readThroughSeq=${readThroughSeq} 收尾，不要重复调用 qq_wait_for_messages。`,
            }),
        newMessages,
        readThroughSeq,
        unreadCount: st.unread.length,
    });
    return true;
}
export async function postSocialV2Wait(call) {
    const { ctx, req, readBody, sendJson } = call;
    const body = await readBody();
    const plan = validateWait(call, body);
    if (plan === true)
        return true;
    const { st, key, replyWait, timeoutMs, minNew } = plan;
    const lease = startWait(call, body, plan);
    const { start, quietMs, baseline, maxQuietMs, finishWait, registerAbortWake } = lease;
    let arrived = false;
    let lastNewAt = 0;
    if (replyWait) {
        const incomingAt = () => {
            const value = Number(st.lastIncomingAt);
            return Number.isFinite(value) && value > 0 ? Math.min(value, Date.now()) : start;
        };
        lastNewAt = incomingAt();
        let observedSeq = st.lastUnreadSeq || 0;
        while (!lease.aborted && Date.now() - start < timeoutMs) {
            const currentSeq = st.lastUnreadSeq || 0;
            if (currentSeq !== observedSeq) {
                observedSeq = currentSeq;
                lastNewAt = incomingAt();
            }
            const now = Date.now();
            const remaining = quietMs - (now - lastNewAt);
            if (remaining <= 0)
                break;
            const budgetLeft = Math.max(1, Math.min(remaining, timeoutMs - (now - start)));
            await waitForSessionActivityOrBudget(st, budgetLeft, {
                sleepFn: ctx.sleep,
                fallbackTickMs: 200,
                registerAbortWake,
            });
        }
        lastNewAt = incomingAt();
        arrived = (st.lastUnreadSeq || 0) > baseline;
    }
    else
        while (Date.now() - start < timeoutMs && !lease.aborted) {
            let nowSeq = st.lastUnreadSeq || 0;
            if (nowSeq - baseline >= minNew) {
                arrived = true;
                lastNewAt = Date.now();
                while (Date.now() - lastNewAt < quietMs && Date.now() - start < timeoutMs + maxQuietMs + 5000 && !lease.aborted) {
                    const currentSeq = st.lastUnreadSeq || 0;
                    if (currentSeq > nowSeq) {
                        nowSeq = currentSeq;
                        lastNewAt = Date.now();
                    }
                    const quietRemain = Math.max(1, quietMs - (Date.now() - lastNewAt));
                    await waitForSessionActivityOrBudget(st, quietRemain, {
                        sleepFn: ctx.sleep,
                        fallbackTickMs: 250,
                        registerAbortWake,
                    });
                }
                break;
            }
            const waitRemain = Math.max(1, timeoutMs - (Date.now() - start));
            await waitForSessionActivityOrBudget(st, waitRemain, {
                sleepFn: ctx.sleep,
                fallbackTickMs: 300,
                registerAbortWake,
            });
        }
    const waitedMs = Date.now() - start;
    const canonWaitKey = ctx.canonicalV2Key(key) ?? key;
    const sameWaitState = ctx.socialV2.conversations.get(canonWaitKey) === st ||
        ctx.socialV2.conversations.get(`qq:${canonWaitKey}`) === st ||
        ctx.socialV2.conversations.get(`wechat:${canonWaitKey}`) === st;
    if (!sameWaitState ||
        (req.headers['x-agent-token'] &&
            (ctx.currentMode !== 'reserved2' ||
                ctx.socialV2.paused ||
                ctx.cfg.socialV2?.enabled === false ||
                !ctx.agentTokenOk(key, req.headers['x-agent-token']) ||
                !ctx.v2SessionAllowed(key) ||
                !ctx.v2ToolEnabled('waitMessages')))) {
        finishWait();
        sendJson({ ok: false, error: '等待期间会话已重置或权限已变化，请重新读取会话' }, 403);
        return true;
    }
    const observation = updateObservation(ctx, plan, quietMs, arrived, lastNewAt, waitedMs);
    return sendWaitResult(call, plan, lease, observation, arrived, waitedMs);
}
