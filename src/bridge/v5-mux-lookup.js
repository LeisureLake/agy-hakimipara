import { captureWake, releaseWake } from '../v5/wake-ownership.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { computeTurnReadOnlyLeaseMs } from '../v5/turn-access-policy.js';
import { executeHostLookupAsync } from '../v5/host-lookup.js';
import { SLANG_STATUS, slangScopeVisible } from '../slang-learner.js';
import { withTimeout } from '../v5/extension-definition.js';
import { openPolicy } from '../v5/plugin-services.js';
import { lookupMemeOnline } from '../web-search.js';
import { cleanSuspectedMemePhrase } from '../meme-suspect.js';
import { errorMessage } from './v5-mux-contracts.js';
function anonymousCandidates(results) {
    const sites = new Map();
    return results.map((item, index) => {
        const host = URL.parse(item.url ?? '')?.hostname || '#' + index;
        if (!sites.has(host))
            sites.set(host, sites.size);
        return { site: sites.get(host), summary: Boolean(item.snippet?.trim()) };
    });
}
// Accept only a complete permutation. No plugin-supplied content reaches the model.
function validOrder(order, count) {
    return Array.isArray(order) && order.length === count && new Set(order).size === count &&
        Array.from(order).every(i => Number.isInteger(i) && i >= 0 && i < count);
}
export function createRankedWebLookup(manager, getCfg, search) {
    return async (q, opts) => {
        const cfg = getCfg();
        const grant = await openPolicy(manager, 'search-ranking');
        const options = {
            ...opts,
            root: cfg.rootDir || process.cwd(),
            selfNames: [cfg.workspaceTitle, cfg.wechat?.selfName].filter(Boolean),
        };
        const native = search ? await search(q, options) : await lookupMemeOnline(q, options);
        const hits = native.results;
        if (!grant?.current() || hits.length < 2 || hits.length > 8)
            return native;
        try {
            // Ranking is advisory. Don't let a slow sandbox hold the network result for an entire RPC budget.
            const response = await withTimeout(grant.call('rank', { rows: anonymousCandidates(hits) }), 600, 'search-ranking');
            const order = response?.order;
            if (!grant.current() || !validOrder(order, hits.length))
                return native;
            return { ...native, results: order.map(i => hits[i]) };
        }
        catch (cause) {
            fallbackChannel.publish('v5-mux-lookup:search-ranking', cause);
            return native;
        }
    };
}
export function createSlangLookup(ports) {
    const { getSlangEntries, getCfg, getSocialV2State, webLookupFn, readThroughSeqV2, sqliteMemory, getSocialV2, getCurrentMode, v2SessionAllowed, canonicalV2Key, hostLookupUsedKeys, activeTurnReadOnlyLeases, log, } = ports;
    function queryConfirmedSlangForLookup(q, sc) {
        const entries = Array.isArray(getSlangEntries?.()) ? getSlangEntries() : [];
        const cleaned = cleanSuspectedMemePhrase(q).phrase;
        const kw = String(cleaned || q || '')
            .trim()
            .toLowerCase();
        const scoreHit = (e) => {
            if (!kw)
                return 1;
            const c = String(e.content || e.term || '').toLowerCase();
            const m = String(e.meaning || '').toLowerCase();
            const u = String(e.usage || '').toLowerCase();
            const ex = String(e.example || '').toLowerCase();
            if (c === kw)
                return 5;
            if (c.startsWith(kw))
                return 4;
            if (c.includes(kw))
                return 3;
            if (c.length >= 1 && kw.includes(c))
                return 2;
            if (m.includes(kw) || u.includes(kw) || ex.includes(kw))
                return 1;
            return 0;
        };
        return entries
            .filter((e) => e && (!e.status || e.status === SLANG_STATUS.CONFIRMED) && (e.content || e.term) && e.meaning && slangScopeVisible(e.scope, sc))
            .map((e, idx) => ({ e, idx, score: scoreHit(e) }))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score || (Number(b.e.count) || 0) - (Number(a.e.count) || 0) || b.idx - a.idx)
            .slice(0, 6)
            .map((x) => x.e);
    }
    async function runAsyncHostLookupForSession(key, lookupEnv, stFast = null) {
        const cfg = getCfg() || {};
        const st = stFast || getSocialV2State(key);
        const effWebLookupFn = typeof webLookupFn === 'function' ? webLookupFn : createRankedWebLookup(null, () => cfg);
        return executeHostLookupAsync({
            lookupEnv,
            key,
            readThroughSeq: readThroughSeqV2(st),
            sqliteMemory,
            querySlangFn: queryConfirmedSlangForLookup,
            webLookupFn: effWebLookupFn,
            onlineSlangFallback: cfg.slang?.onlineLookup !== false,
            sanitize: sanitizeUntrustedText,
        });
    }
    async function handleInlineHostLookup({ sessionKey, lookupEnv } = {}) {
        const cfg = getCfg();
        const socialV2 = getSocialV2();
        const key = String(sessionKey || '').trim();
        if (!key || !lookupEnv || lookupEnv.kind !== 'lookup')
            return { handled: false };
        if (cfg.socialV2?.fastPath?.inlineExternalLookup === false)
            return { handled: false };
        if (getCurrentMode() !== 'reserved2' || socialV2?.paused || !v2SessionAllowed(key)) {
            return { handled: false };
        }
        const canonFastKey = canonicalV2Key(key) || key;
        if (hostLookupUsedKeys.has(canonFastKey)) {
            return { handled: false, quotaExhausted: true };
        }
        hostLookupUsedKeys.add(canonFastKey);
        const stFast = getSocialV2State(key);
        const lkp = await runAsyncHostLookupForSession(key, lookupEnv, stFast);
        const prevLease = activeTurnReadOnlyLeases.get(canonFastKey);
        if (prevLease) {
            activeTurnReadOnlyLeases.set(canonFastKey, {
                ...prevLease,
                expiresAt: Date.now() + computeTurnReadOnlyLeaseMs(getCfg()),
            });
        }
        log(`[reserved2] ⚡ 同栈原位代查 <lookup type="${lkp.lookupType}" query="${lkp.query}"/> (${key}, 来源=${lkp.source || 'local'}, 命中 ${lkp.hitCount} 条)，0 拆建热续写二跳`);
        return {
            handled: true,
            lookupType: lkp.lookupType,
            query: lkp.query,
            hitCount: lkp.hitCount,
            source: lkp.source || 'local',
            continuationPrompt: lkp.continuationPrompt,
        };
    }
    return { queryConfirmedSlangForLookup, runAsyncHostLookupForSession, handleInlineHostLookup };
}
async function settleSilent(ports, event, fastEnv, socialV2) {
    const { v2SessionAllowed, shouldBlockSilentReply, log, readThroughSeqV2, acknowledgeMessagesV2, ensureWakeableV2, markReadCalledKeys, saveSocialV2State, } = ports;
    const { key, sendFastPokeV2, sendToolSucceededSessions, frame, isSleepingConfigV2, stFast, preSleepWaitBlockedV2, activeRoamTurn, requestedReadThroughSeqV2, nowFast, clock, cancelReplyCheckV2, scheduleReplyCheckV2, } = event;
    let fastPoked = false;
    let fastEnvelopeHandled = false;
    let fastSilentPreBlocked = false;
    if (fastEnv.pokeTarget && v2SessionAllowed(key) && !socialV2.paused && !shouldBlockSilentReply(key) && typeof sendFastPokeV2 === 'function') {
        try {
            const pRes = await sendFastPokeV2(key, fastEnv.pokeTarget);
            if (pRes?.ok) {
                fastPoked = true;
                sendToolSucceededSessions.add(frame.sessionId);
            }
        }
        catch (pokeErr) {
            log(`[reserved2] 极速静默标签顺带拍一拍失败 ${key}: ${errorMessage(pokeErr) ?? pokeErr}`);
        }
    }
    const preBlocked = isSleepingConfigV2(stFast.wakeConfig) && preSleepWaitBlockedV2(stFast, key);
    if (!preBlocked && v2SessionAllowed(key) && !socialV2.paused) {
        const skipUnreadAck = fastEnv.throughSeq === 0 || (Boolean(activeRoamTurn) && fastEnv.throughSeq === null);
        let markedCnt = 0;
        if (!skipUnreadAck) {
            let effSeq = readThroughSeqV2(stFast);
            if (fastEnv.throughSeq !== null) {
                try {
                    effSeq = requestedReadThroughSeqV2(stFast, { throughSeq: fastEnv.throughSeq }, true);
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.mux-pending-and-notices:fallback:handleFastSilentOrLookupEnvelope.requestedReadThroughSeqV2', cause);
                }
            }
            markedCnt = acknowledgeMessagesV2(stFast, effSeq);
        }
        stFast.lastActionAt = nowFast;
        stFast.wakeConfig.noActionCount = 0;
        if (!stFast.wakeConfig.infinite && !stFast.wakeConfig.sleepUntil)
            stFast.wakeConfig.infinite = true;
        ensureWakeableV2(stFast, { key });
        stFast.wakeConfig.confirmedAt = nowFast;
        if (clock && !fastPoked)
            clock.silent = true;
        stFast.wakeConfig.confirmedBy = fastPoked ? 'fast_tag_poke' : 'fast_tag_silent';
        cancelReplyCheckV2(key);
        markReadCalledKeys.add(key);
        saveSocialV2State({ key });
        fastEnvelopeHandled = true;
        log(`[reserved2] ⚡ 单轮极速${fastPoked ? '回拍+' : '静默'}标签收尾 ${key}: 标已读 ${markedCnt} 条`);
    }
    else if (preBlocked) {
        fastSilentPreBlocked = true;
        scheduleReplyCheckV2(key);
        log(`[reserved2] ⏳ 极速静默标签命中沉睡前观察窗口，暂缓收尾 (${key})`);
    }
    return { matched: true, fastEnvelopeHandled, fastSilentPreBlocked, earlyReturn: false };
}
function releaseLookupFrame(event) {
    const { v2TurnStartAt, frame, collectors, turnLeaseNoted, sendToolSucceededSessions, pendingSendToolCalls, toolCallNames, } = event;
    v2TurnStartAt.delete(frame.sessionId);
    collectors.delete(frame.sessionId);
    turnLeaseNoted.delete(frame.sessionId);
    sendToolSucceededSessions.delete(frame.sessionId);
    pendingSendToolCalls.delete(frame.sessionId);
    toolCallNames.delete(frame.sessionId);
}
async function continueLookup(ports, event, fastEnv) {
    const { runAsyncHostLookupForSession, clearPendingRoamCover } = ports;
    const { canonicalV2Key, hostLookupUsedKeys, getCfg, ownerContext, readThroughSeqV2, activeTurnReadOnlyLeases, armPendingWakeLease, log, deliverPrompt, acknowledgeMessagesV2, ensureWakeableV2, markReadCalledKeys, saveSocialV2State, } = ports;
    const { key, stFast, priority, wakeTiming, nowFast, } = event;
    const canonFastKey = canonicalV2Key(key) || key;
    if (!hostLookupUsedKeys.has(canonFastKey)) {
        hostLookupUsedKeys.add(canonFastKey);
        const owns = captureWake(ports.pendingWakeKeys, key);
        const lookupAt = Date.now();
        let lkp;
        if (ownerContext?.isTargetKey?.(key)) {
            const lType = String(fastEnv.lookupType || 'memory')
                .trim()
                .toLowerCase();
            const q = String(fastEnv.query || '')
                .trim()
                .slice(0, 80);
            const activeScopeId = ownerContext.getActiveScopeId(key);
            const lines = [];
            if (lType === 'history') {
                const kw = q.toLowerCase();
                const scoped = ownerContext.filterMessagesForScope(key, stFast.recentMessages, activeScopeId);
                for (const m of scoped.slice(-20).reverse()) {
                    const txt = sanitizeUntrustedText(String(m?.plain || m?.text || ''))
                        .replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 110);
                    if (!txt || (kw && !txt.toLowerCase().includes(kw)))
                        continue;
                    const who = m.isSelf ? '我' : sanitizeUntrustedText(String(m.sender || '对方')).slice(0, 20);
                    lines.push(`- ${who}: ${txt}`);
                    if (lines.length >= 6)
                        break;
                }
            }
            const bodyText = lType === 'history'
                ? lines.length
                    ? lines.reverse().join('\n')
                    : '（当前假面短期对话内未检索到匹配记录）'
                : '（当前主人私聊已启用 外部角色适配，本地长期记忆检索已隔离；请直接使用提示词上方注入的【外部记忆】作答）';
            const seqHint = String(readThroughSeqV2(stFast));
            lkp = {
                lookupType: lType,
                query: q,
                hitCount: lines.length,
                bodyText,
                continuationPrompt: [
                    `<lookup-result type="${lType}" query="${q.replace(/"/g, "'")}" hits="${lines.length}">`,
                    bodyText,
                    '</lookup-result>',
                    `以上为宿主在当前假面作用域内的检索结果（本轮查询配额已用完，严禁再次输出 <lookup/>）。请立即单轮输出 <cat-reply seq="${seqHint}">回复正文</cat-reply> 或 <cat-silent seq="${seqHint}"/> 结束本回合！`,
                ].join('\n'),
            };
        }
        else {
            lkp = await runAsyncHostLookupForSession(key, fastEnv, stFast);
        }
        if (!owns())
            return { matched: true, earlyReturn: true };
        const prevLease = activeTurnReadOnlyLeases.get(canonFastKey);
        if (prevLease) {
            activeTurnReadOnlyLeases.set(canonFastKey, {
                ...prevLease,
                expiresAt: Date.now() + computeTurnReadOnlyLeaseMs(getCfg()),
            });
        }
        armPendingWakeLease(key);
        releaseLookupFrame(event);
        log(`[reserved2] 🔍 宿主只读代查 <lookup type="${lkp.lookupType}" query="${lkp.query}"/> (${key}, 来源=${lkp.source || 'local'}, 命中 ${lkp.hitCount} 条)，投递二轮单飞续写`);
        const lease = activeTurnReadOnlyLeases.get(canonFastKey);
        const failed = () => {
            if (activeTurnReadOnlyLeases.get(canonFastKey) !== lease)
                return;
            if (!releaseWake(ports.pendingWakeKeys, key, ports.disarmPendingWakeLease, owns))
                return;
            activeTurnReadOnlyLeases.delete(canonFastKey);
            hostLookupUsedKeys.delete(canonFastKey);
            clearPendingRoamCover(key);
            log('[reserved2] <lookup/> 续写投递失败，已释放当前轮租约');
        };
        const dispatch = async () => deliverPrompt(key, lkp.continuationPrompt, {
            beforeDispatch: owns,
            silent: true,
            lookupContinuation: priority && priority !== 'background'
                ? {
                    priority,
                    timing: wakeTiming && {
                        ...wakeTiming,
                        originalEnqueuedAt: wakeTiming.enqueuedAt,
                        lookupAt,
                        lookupDoneAt: Date.now(),
                    },
                }
                : undefined,
            isProviderContinuation: true,
            promptPreview: `[lookup:${lkp.lookupType}] ${lkp.query || '(近期记忆)'}`,
        });
        void dispatch().then(result => { if (result?.ok === false)
            failed(); }, failed);
        return { matched: true, keepPendingRoamCover: true, continuingLookup: true, earlyReturn: true };
    }
    acknowledgeMessagesV2(stFast, readThroughSeqV2(stFast));
    stFast.lastActionAt = nowFast;
    stFast.wakeConfig.noActionCount = 0;
    ensureWakeableV2(stFast, { key });
    markReadCalledKeys.add(key);
    saveSocialV2State({ key });
    log(`[reserved2] ⚠️ 会话 ${key} 重复输出 <lookup/> 已触发单次配额熔断并安全收尾`);
    return {
        matched: true,
        fastEnvelopeHandled: true,
        fastSilentPreBlocked: false,
        earlyReturn: false,
    };
}
export async function handleFastSilentOrLookupEnvelope(ports, event) {
    const { getSocialV2, v2SessionAllowed } = ports;
    const { key, fastEnv } = event;
    const socialV2 = getSocialV2();
    if (fastEnv.kind === 'silent')
        return settleSilent(ports, event, fastEnv, socialV2);
    if (fastEnv.kind === 'lookup' && v2SessionAllowed(key) && !socialV2.paused)
        return continueLookup(ports, event, fastEnv);
    return { matched: false };
}
