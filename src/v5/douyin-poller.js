import { allowsBackground } from './lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { classifyDouyinConversationId, extractDouyinSecUid } from '../douyin-cdp.js';
import { normalizeDouyinConfig, cleanShortText } from './douyin-policy.js';
function createContactLearning({ state, getConfig, saveState }) {
    function collectActiveAllowedSecUids(cfg) {
        const set = new Set();
        if (cfg.ownerSecUid)
            set.add(cfg.ownerSecUid);
        const bindings = state.friendBindings || {};
        for (const friendKey of cfg.allowedFriends) {
            const directUid = extractDouyinSecUid(friendKey);
            if (directUid)
                set.add(directUid);
            const b = bindings[friendKey];
            if (b?.secUid)
                set.add(b.secUid);
        }
        if (bindings.__owner__?.secUid && bindings.__owner__.secUid === cfg.ownerSecUid) {
            set.add(bindings.__owner__.secUid);
        }
        return [...set];
    }
    function learnFriendBinding({ whitelistKey = '', currentName = '', secUid = '', conversationId = '', convType = '' } = {}, nowMs = Date.now()) {
        const key = cleanShortText(whitelistKey, 60);
        const cleanUid = extractDouyinSecUid(secUid);
        const cleanConv = cleanShortText(conversationId, 80);
        const cleanCur = cleanShortText(currentName, 40);
        if (!key || (!cleanUid && !cleanConv && !cleanCur))
            return;
        if (!state.friendBindings || typeof state.friendBindings !== 'object')
            state.friendBindings = {};
        const prev = state.friendBindings[key] || {};
        state.friendBindings[key] = {
            secUid: cleanUid || prev.secUid || '',
            currentName: cleanCur || prev.currentName || key,
            conversationId: cleanConv || prev.conversationId || '',
            convType: classifyDouyinConversationId(cleanConv) || convType || prev.convType || '',
            updatedAt: nowMs,
        };
    }
    function learnFromContactProfiles(profiles = [], nowMs = Date.now()) {
        if (!Array.isArray(profiles) || !profiles.length)
            return;
        const cfg = normalizeDouyinConfig(getConfig());
        let changed = false;
        for (const p of profiles) {
            if (!p || typeof p !== 'object')
                continue;
            const pName = cleanShortText(p.name, 40);
            const pUid = extractDouyinSecUid(p.secUid);
            if (cfg.ownerSecUid && pUid && pUid === cfg.ownerSecUid) {
                learnFriendBinding({
                    whitelistKey: '__owner__',
                    currentName: pName,
                    secUid: pUid,
                    conversationId: p.conversationId,
                    convType: p.convType,
                }, nowMs);
                changed = true;
            }
            if (pName && cfg.allowedFriends.includes(pName) && (pUid || p.conversationId)) {
                learnFriendBinding({
                    whitelistKey: pName,
                    currentName: pName,
                    secUid: pUid,
                    conversationId: p.conversationId,
                    convType: p.convType,
                }, nowMs);
                changed = true;
            }
        }
        if (changed)
            saveState();
    }
    return { collectActiveAllowedSecUids, learnFriendBinding, learnFromContactProfiles };
}
function createContactResolver({ state }) {
    function resolveWhitelistedTarget(cfg, { recipientName = '', secUid = '', conversationId = '' } = {}) {
        const target = cleanShortText(recipientName, 40);
        const cleanUid = extractDouyinSecUid(secUid) || extractDouyinSecUid(recipientName);
        const cleanConv = cleanShortText(conversationId, 80);
        const bindings = state.friendBindings || {};
        if (target && cfg.allowedFriends.includes(target)) {
            const b = bindings[target];
            return {
                allowed: true,
                whitelistKey: target,
                targetName: b?.currentName || target,
                secUid: cleanUid || b?.secUid || '',
                conversationId: cleanConv || b?.conversationId || '',
                convType: classifyDouyinConversationId(cleanConv || b?.conversationId) || b?.convType || '',
            };
        }
        if (cfg.ownerSecUid) {
            const ob = bindings.__owner__;
            const matchesOwner = (cleanUid && cleanUid === cfg.ownerSecUid) ||
                (target && ob?.currentName === target && ob?.secUid === cfg.ownerSecUid) ||
                (cleanConv && ob?.conversationId === cleanConv && ob?.secUid === cfg.ownerSecUid);
            if (matchesOwner) {
                return {
                    allowed: true,
                    whitelistKey: '__owner__',
                    targetName: target || ob?.currentName || '',
                    secUid: cfg.ownerSecUid,
                    conversationId: cleanConv || ob?.conversationId || '',
                    convType: classifyDouyinConversationId(cleanConv || ob?.conversationId) || ob?.convType || '',
                };
            }
        }
        const resolveFriendTarget = () => {
            for (const friendKey of cfg.allowedFriends) {
                const keyUid = extractDouyinSecUid(friendKey);
                if (keyUid && cleanUid && keyUid === cleanUid) {
                    return {
                        allowed: true,
                        whitelistKey: friendKey,
                        targetName: target || '',
                        secUid: keyUid,
                        conversationId: cleanConv,
                        convType: classifyDouyinConversationId(cleanConv),
                    };
                }
                const b = bindings[friendKey];
                if (!b)
                    continue;
                if ((cleanUid && b.secUid && cleanUid === b.secUid) ||
                    (target && b.currentName && target === b.currentName) ||
                    (cleanConv && b.conversationId && cleanConv === b.conversationId)) {
                    return {
                        allowed: true,
                        whitelistKey: friendKey,
                        targetName: target || b.currentName || friendKey,
                        secUid: cleanUid || b.secUid || '',
                        conversationId: cleanConv || b.conversationId || '',
                        convType: classifyDouyinConversationId(cleanConv || b.conversationId) || b.convType || '',
                    };
                }
            }
            return {
                allowed: false,
                whitelistKey: '',
                targetName: target,
                secUid: cleanUid,
                conversationId: cleanConv,
                convType: '',
            };
        };
        return resolveFriendTarget();
    }
    return resolveWhitelistedTarget;
}
function preparePoll({ chatPoller, getConfig, ensureLedgerToday, cdp }, force, nowMs) {
    if (chatPoller.busy) {
        return { ok: true, skipped: true, reason: 'busy', handled: 0, items: [] };
    }
    const cfg = normalizeDouyinConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    const hasWhitelist = cfg.allowedFriends.length > 0 || Boolean(cfg.ownerSecUid);
    if (!force) {
        if (!cfg.enabled || !cfg.allowAutoReply) {
            return { ok: true, skipped: true, reason: 'switch_off', handled: 0, items: [] };
        }
        if (!hasWhitelist) {
            return { ok: true, skipped: true, reason: 'no_whitelisted_friends', handled: 0, items: [] };
        }
        if (ledger.pausedReason) {
            return {
                ok: false,
                paused: true,
                reason: 'circuit_breaker',
                pausedReason: ledger.pausedReason,
                handled: 0,
                items: [],
            };
        }
    }
    else if (!hasWhitelist) {
        return {
            ok: false,
            reason: 'no_whitelisted_friends',
            error: '请先在许可好友白名单或主人永久 sec_uid 中填写需要监听的好友/群聊',
            handled: 0,
            items: [],
        };
    }
    if (!cdp || typeof cdp.readUnreadDirectMessages !== 'function') {
        return { ok: true, skipped: true, reason: 'cdp_unavailable', handled: 0, items: [] };
    }
    return { cfg, ledger, cdp };
}
async function watchSharedVideo(cdp, videoId, isCurrent, log) {
    if (!/^\d{15,24}$/.test(videoId) || !cdp.openVideo || !cdp.observeVideo)
        return;
    const url = `https://www.douyin.com/video/${videoId}`;
    try {
        await cdp.openVideo({ url });
        if (!isCurrent())
            return;
        const { state } = await cdp.observeVideo({ seconds: 2, frames: 4 });
        if (!state || state.captchaDetected || state.loginRequired)
            return;
        const video = {
            videoId, url,
            title: cleanShortText(state.title || state.pageTitle, 140),
            author: cleanShortText(state.author, 50),
            danmaku: Array.isArray(state.danmaku) ? state.danmaku.slice(0, 6) : [],
        };
        return { state, video };
    }
    catch (err) {
        if (isCurrent())
            log(`[douyin-chat] 自动观看好友分享视频 (${videoId}) 跳过: ${err?.message ?? err}`);
        return;
    }
}
function createUnreadPoll(session, { collectActiveAllowedSecUids, learnFriendBinding }, resolveWhitelistedTarget, stopChatPoller, getEpoch) {
    const { chatPoller, getRoleName, runtime, saveState, state, recordObservation, log, onIncomingChat } = session;
    async function pollChatOnce({ force = false } = {}, nowMs = Date.now()) {
        const prepared = preparePoll(session, force, nowMs);
        if ('ok' in prepared)
            return prepared;
        const { cfg, ledger, cdp } = prepared;
        const epoch = getEpoch();
        const isCurrent = () => epoch === getEpoch() && allowsBackground();
        const cancelled = { ok: true, skipped: true, reason: 'cancelled', handled: 0, items: [] };
        if (!isCurrent())
            return cancelled;
        chatPoller.busy = true;
        chatPoller.lastPollAt = nowMs;
        try {
            const allowedSecUids = collectActiveAllowedSecUids(cfg);
            const res = await cdp.readUnreadDirectMessages({
                allowedNames: cfg.allowedFriends,
                ...(allowedSecUids.length ? { allowedSecUids } : {}),
                selfName: getRoleName(),
                maxOpen: 2,
            });
            if (!isCurrent())
                return cancelled;
            if (res?.state)
                runtime.lastState = res.state;
            if (res?.blocked) {
                ledger.pausedReason = cleanShortText(res.error || '私信巡检遇到登录或验证弹窗，已自动熔断停止', 200);
                chatPoller.lastError = ledger.pausedReason;
                saveState();
                stopChatPoller();
                return {
                    ok: false,
                    blocked: true,
                    paused: true,
                    pausedReason: ledger.pausedReason,
                    error: ledger.pausedReason,
                    handled: 0,
                    items: [],
                };
            }
            if (res?.connected === false) {
                chatPoller.lastError = '';
                return { ok: true, connected: false, handled: 0, items: [] };
            }
            const items = Array.isArray(res?.items) ? res.items : [];
            chatPoller.unreadHits += items.length;
            const fpSet = new Set(Array.isArray(state.repliedFingerprints) ? state.repliedFingerprints : []);
            const freshItems = items.filter((it) => it && it.fingerprint && !fpSet.has(it.fingerprint));
            let handled = 0;
            for (const item of freshItems) {
                fpSet.add(item.fingerprint);
                if (!Array.isArray(state.repliedFingerprints))
                    state.repliedFingerprints = [];
                state.repliedFingerprints.push(item.fingerprint);
                if (state.repliedFingerprints.length > 300) {
                    state.repliedFingerprints = state.repliedFingerprints.slice(-300);
                }
                const matchedTarget = resolveWhitelistedTarget(cfg, {
                    recipientName: item.recipientName,
                    secUid: item.secUid,
                    conversationId: item.conversationId,
                });
                if (matchedTarget.allowed && matchedTarget.whitelistKey && (item.secUid || item.conversationId)) {
                    learnFriendBinding({
                        whitelistKey: matchedTarget.whitelistKey,
                        currentName: item.recipientName,
                        secUid: item.secUid,
                        conversationId: item.conversationId,
                        convType: item.convType,
                    }, nowMs);
                }
                saveState();
                if (!matchedTarget.allowed)
                    continue;
                const itemConvType = classifyDouyinConversationId(item.conversationId) || item.convType || '';
                if (itemConvType === 'group' && cfg.groupAtOnly !== false && !item.mentionsSelf) {
                    chatPoller.skippedGroupNoAt = (Number(chatPoller.skippedGroupNoAt) || 0) + 1;
                    continue;
                }
                if (item.sharedVideoId && cfg.autoWatchSharedVideo) {
                    const watched = await watchSharedVideo(cdp, item.sharedVideoId, isCurrent, log);
                    if (!isCurrent())
                        return cancelled;
                    if (watched) {
                        runtime.lastState = watched.state;
                        item.watchedSharedVideo = watched.video;
                        recordObservation({ ...watched.video, topic: '好友分享', signal: 'like' });
                    }
                }
                if (typeof onIncomingChat === 'function') {
                    await onIncomingChat({ ...item, convType: itemConvType }, { cfg, roleName: getRoleName(), isCurrent });
                    if (!isCurrent())
                        return cancelled;
                }
                chatPoller.handledCount += 1;
                handled += 1;
            }
            chatPoller.lastError = '';
            return {
                ok: true,
                connected: true,
                scanned: items.length,
                handled,
                items: freshItems,
                state: res?.state || null,
            };
        }
        catch (err) {
            if (!isCurrent())
                return cancelled;
            chatPoller.lastError = cleanShortText(err?.message ?? err, 180);
            log(`[douyin-chat] 巡检未读私信异常: ${chatPoller.lastError}`);
            return { ok: false, error: chatPoller.lastError, handled: 0, items: [] };
        }
        finally {
            chatPoller.busy = false;
        }
    }
    return pollChatOnce;
}
export function createChatPoller(session) {
    const { getConfig, saveState, ensureLedgerToday, getLedgerSummary, chatPoller } = session;
    const learning = createContactLearning(session);
    const resolveWhitelistedTarget = createContactResolver(session);
    let chatPollTimer = null;
    let chatPollEpoch = 0;
    function clearOutboundPause() {
        const ledger = ensureLedgerToday();
        ledger.pausedReason = '';
        saveState();
        syncChatPoller();
        return { ok: true, ledger: getLedgerSummary() };
    }
    function stopChatPoller() {
        chatPollEpoch++;
        if (chatPollTimer) {
            clearTimeout(chatPollTimer);
            chatPollTimer = null;
        }
        chatPoller.running = false;
        return { running: false };
    }
    const pollChatOnce = createUnreadPoll(session, learning, resolveWhitelistedTarget, stopChatPoller, () => chatPollEpoch);
    function syncChatPoller() {
        const stopped = stopChatPoller();
        if (!allowsBackground())
            return stopped;
        const myEpoch = chatPollEpoch;
        const cfg = normalizeDouyinConfig(getConfig());
        const hasWhitelist = cfg.allowedFriends.length > 0 || Boolean(cfg.ownerSecUid);
        if (!cfg.enabled || !cfg.allowAutoReply || !hasWhitelist || ensureLedgerToday().pausedReason)
            return stopped;
        chatPoller.running = true;
        const scheduleNext = () => {
            if (myEpoch !== chatPollEpoch || !chatPoller.running)
                return;
            const latest = normalizeDouyinConfig(getConfig());
            const delayMs = Math.max(15, latest.replyPollIntervalSec || 25) * 1000;
            chatPollTimer = setTimeout(async () => {
                chatPollTimer = null;
                if (myEpoch !== chatPollEpoch || !chatPoller.running)
                    return;
                await pollChatOnce({ force: false }).catch((cause) => fallbackChannel.publish('v5.douyin-poller:fallback:scheduleNext.pollChatOnce', cause));
                if (myEpoch !== chatPollEpoch || !allowsBackground())
                    return;
                const curCfg = normalizeDouyinConfig(getConfig());
                const curLedger = ensureLedgerToday();
                const curHasWhitelist = curCfg.allowedFriends.length > 0 || Boolean(curCfg.ownerSecUid);
                if (chatPoller.running && curCfg.enabled && curCfg.allowAutoReply && curHasWhitelist && !curLedger.pausedReason) {
                    scheduleNext();
                }
                else {
                    chatPoller.running = false;
                }
            }, delayMs);
            chatPollTimer.unref?.();
        };
        scheduleNext();
        return { running: true, intervalSec: cfg.replyPollIntervalSec };
    }
    return { ...learning, resolveWhitelistedTarget, pollChatOnce, syncChatPoller, stopChatPoller, clearOutboundPause };
}
