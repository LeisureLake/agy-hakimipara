import { buildStickerContext } from '../sticker-lib.js';
import {} from './v5-scheduler-contracts.js';
export function createBusyChecks(ports) {
    const { activeWaits, canonicalV2Key, ACTIVE_WAIT_LEASE_MS, pendingWakeKeys, promptQueues, getState, v2TurnStartAt, TURN_BUSY_LEASE_MS, collectors, turnLeaseNoted, log, } = ports;
    function hasActiveWaitLeaseV2(key) {
        if (!(activeWaits instanceof Map) || activeWaits.size === 0)
            return false;
        const canon = (typeof canonicalV2Key === 'function' ? canonicalV2Key(key) : '') || key;
        const leaseMs = Number(ACTIVE_WAIT_LEASE_MS) > 0 ? Number(ACTIVE_WAIT_LEASE_MS) : 900_000;
        const now = Date.now();
        for (const cand of [canon, key]) {
            if (!cand || !activeWaits.has(cand))
                continue;
            const stamp = Number(activeWaits.get(cand));
            if (Number.isFinite(stamp) && stamp > 0 && now - stamp < leaseMs)
                return true;
        }
        return false;
    }
    function busyReasonV2(key, st) {
        if (hasActiveWaitLeaseV2(key))
            return 'activeWait';
        if (st?.pendingWakeTimer)
            return 'pendingWakeTimer';
        if (pendingWakeKeys.has(key))
            return 'pendingWakeKey';
        const q = promptQueues.get(key);
        if (q?.running)
            return 'promptRunning';
        if (q && q.queue.length > 0)
            return 'promptQueued';
        const liveState = typeof getState === 'function' ? getState() : { sessions: {} };
        const sid = liveState.sessions[key];
        if (sid) {
            const startedAt = Number(v2TurnStartAt.get(sid));
            if (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < TURN_BUSY_LEASE_MS)
                return 'turn';
        }
        return 'unknown';
    }
    function isConversationBusyV2(key, st, ignorePendingTimer = false) {
        if (hasActiveWaitLeaseV2(key))
            return true;
        if (!ignorePendingTimer && st?.pendingWakeTimer)
            return true;
        if (pendingWakeKeys.has(key))
            return true;
        const q = promptQueues.get(key);
        if (q && (q.running || q.queue.length > 0))
            return true;
        const liveState = typeof getState === 'function' ? getState() : { sessions: {} };
        const sid = liveState.sessions[key];
        if (!sid)
            return false;
        const startedAt = Number(v2TurnStartAt.get(sid));
        const hasTurn = Number.isFinite(startedAt) && startedAt > 0;
        const collector = collectors.has(sid);
        if (!hasTurn)
            return false;
        if (Date.now() - startedAt < TURN_BUSY_LEASE_MS)
            return true;
        if (collector && !turnLeaseNoted.has(sid)) {
            turnLeaseNoted.add(sid);
            log(`[reserved2] 回合判忙租约已过期（${sid}，起始 ${Math.round((Date.now() - startedAt) / 60000)} 分钟前），解除忙碌；collector 保留，迟到回复仍会 flush`);
        }
        return false;
    }
    return { busyReasonV2, isConversationBusyV2 };
}
function createPromptBuilder(ports, cache) {
    const { speculativePromptBundles, bundleSources, bundleContext } = cache;
    const { ownerContext, cfg, getSocialV2State, resolveSessionRole, extractContextQueryV2, isOwnerPrivateSessionKey, isOwnerQqSessionKey, getOwnerInteropContext, sqliteMemory, getStickerEntries, getVisibleStickerEntries, stickerVectorIndex, lorebookManager, checkOwnerChat, } = ports;
    function prebuildWakePromptBundleV2(key, _reason, stInput = null, deferLore = false) {
        if (ownerContext?.isTargetKey?.(key))
            return null;
        if (cfg.socialV2?.fastPath?.enabled === false || cfg.socialV2?.fastPath?.speculativePromptPrebuild === false) {
            return null;
        }
        const st = stInput || getSocialV2State(key);
        if (!st || !Array.isArray(st.unread) || st.unread.length === 0)
            return null;
        const activeRole = resolveSessionRole(key);
        const contextQuery = extractContextQueryV2(st);
        const isOwnerMemorySession = typeof isOwnerPrivateSessionKey === 'function' ? Boolean(isOwnerPrivateSessionKey(key)) : Boolean(isOwnerQqSessionKey(key));
        const rawOwnerInterop = isOwnerMemorySession && typeof getOwnerInteropContext === 'function' ? getOwnerInteropContext() : null;
        const activeOwnerInterop = rawOwnerInterop && rawOwnerInterop.syncEnabled !== false ? rawOwnerInterop : null;
        const recentHumanMessages = () => {
            const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
            const result = [];
            for (let i = recent.length - 1; i >= 0 && result.length < 4; i--) {
                const message = recent[i];
                if (message && !message.isSelf)
                    result.push(message);
            }
            return result;
        };
        const humanMessages = recentHumanMessages();
        const lastIncomingMsg = humanMessages[0];
        const recentHumanLines = humanMessages.reverse().map((m) => String(m.plain || m.text || ''));
        const useDietGuess = Boolean(cfg.socialV2?.fastPath?.promptDiet !== false &&
            st._promptDietCursor?.convId &&
            (Number(st._promptDietCursor.turnsSinceFull) || 0) < 8);
        const memory = cfg.socialV2?.memoryV2;
        const memoryEnabled = memory?.enabled !== false;
        const wantAsyncEmbed = Boolean(cfg.semanticAux?.enabled &&
            cfg.semanticAux?.embeddingEnabled &&
            memoryEnabled &&
            typeof sqliteMemory?.recallAsync === 'function');
        const delivery = {};
        const revision = wantAsyncEmbed ? null : sqliteMemory?.getRecallRevision?.();
        const sqliteMemText = !wantAsyncEmbed && memoryEnabled && typeof sqliteMemory?.buildPromptInjection === 'function'
            ? sqliteMemory.buildPromptInjection({
                scope: key,
                query: contextQuery,
                speakerId: String(lastIncomingMsg?.userId ?? lastIncomingMsg?.senderId ?? ''),
                ownerInterop: activeOwnerInterop,
                maxChars: Number(memory?.injectMaxChars) || 420,
                linkedGroups: memory?.linkedGroups || [],
                recordTrace: false,
                delivery,
                promptProfile: useDietGuess ? 'on_demand' : 'full',
                recentContext: recentHumanLines,
                suppressRecentRepeats: Boolean(useDietGuess && memory?.suppressRecentRepeats !== false),
            })
            : null;
        const stickerCfg = cfg.socialV2?.sticker ?? {};
        const liveStickers = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
        const stickerCtxText = stickerCfg.enabled !== false && stickerCfg.includeInPrompt !== false
            ? buildStickerContext(getVisibleStickerEntries(liveStickers, key), stickerCfg.promptMaxStickers ?? 8, key, {
                contextQuery,
                includeBuiltin: stickerCfg.includeBuiltinStickers !== false,
                disabledPacks: stickerCfg.disabledPacks ?? [],
                shareCollectedAcrossGroups: stickerCfg.collect?.shareAcrossGroups === true,
                vectorScores: stickerVectorIndex?.getStickerVectorScoresSync?.(contextQuery) || null,
            })
            : '';
        const loreText = deferLore ? undefined : lorebookManager
            ? lorebookManager.buildPromptInjection({
                roleName: activeRole,
                sessionState: st,
                query: contextQuery,
                recentTexts: recentHumanLines,
                charName: activeRole || '我',
                userLabel: checkOwnerChat(key) ? '主人' : lastIncomingMsg?.sender || '对方',
                maxChars: 460,
            })
            : '';
        const bundle = {
            seq: st.lastUnreadSeq,
            unreadLen: st.unread.length,
            query: contextQuery,
            roleName: activeRole,
            useDietGuess,
            computedAt: Date.now(),
            sqliteMemText,
            stickerCtxText,
            loreText,
        };
        if (speculativePromptBundles.size >= 128) {
            const oldestKey = speculativePromptBundles.keys().next().value;
            if (oldestKey !== undefined)
                speculativePromptBundles.delete(oldestKey);
        }
        bundleSources.set(bundle, {
            state: new WeakRef(st),
            context: bundleContext(st, activeOwnerInterop),
            asyncRecall: wantAsyncEmbed,
            revision,
            delivery,
        });
        speculativePromptBundles.set(key, bundle);
        cache.builds += 1;
        return bundle;
    }
    return prebuildWakePromptBundleV2;
}
function createPromptCache(ports) {
    const { cfg } = ports;
    const SPECULATIVE_PREBUILD_TTL_MS = 1500;
    const speculativePromptBundles = new Map();
    const bundleSources = new WeakMap();
    function bundleContext(st, owner) {
        return JSON.stringify([
            st.agentToken,
            !!owner,
            owner?.ownerQq ?? owner?.ownerQQ,
            owner?.ownerWechatId,
            cfg.socialV2?.memoryV2?.enabled,
            st.recentMessages?.slice(-8).map((m) => [m?.seq, m?.messageId, m?.userId, m?.recalled, m?.plain || m?.text]),
            cfg.socialV2?.sticker,
            cfg.socialV2?.memoryV2?.linkedGroups,
            cfg.socialV2?.memoryV2?.injectMaxChars,
        ]);
    }
    return { SPECULATIVE_PREBUILD_TTL_MS, speculativePromptBundles, bundleSources, bundleContext, builds: 0, hits: 0 };
}
export function createSpeculativePrompts(ports) {
    const { sqliteMemory } = ports;
    const cache = createPromptCache(ports);
    const { SPECULATIVE_PREBUILD_TTL_MS, speculativePromptBundles, bundleSources, bundleContext } = cache;
    const prebuildWakePromptBundleV2 = createPromptBuilder(ports, cache);
    function consumeSpeculativeWakeBundleV2(key, st, contextQuery, activeRole, useDiet, hasFacts = false, owner = null) {
        const bundle = speculativePromptBundles.get(key);
        if (!bundle)
            return null;
        speculativePromptBundles.delete(key);
        if (Date.now() - bundle.computedAt > SPECULATIVE_PREBUILD_TTL_MS)
            return null;
        if (bundle.seq !== st?.lastUnreadSeq || bundle.unreadLen !== (st?.unread?.length || 0))
            return null;
        if (bundle.query !== contextQuery || bundle.roleName !== activeRole)
            return null;
        if (bundle.useDietGuess !== Boolean(useDiet))
            return null;
        const source = bundleSources.get(bundle);
        if (!source || source.state.deref() !== st || source.context !== bundleContext(st, owner))
            return null;
        // Async prebuild never contains authoritative SQLite text, even on timeout.
        if (source.asyncRecall || hasFacts || source.revision !== sqliteMemory?.getRecallRevision?.()) {
            bundle.sqliteMemText = null;
        }
        else {
            bundle.confirmMemory = source.delivery.confirmMemory;
        }
        cache.hits += 1;
        return bundle;
    }
    function getSpeculativePrebuildStats() {
        return {
            builds: cache.builds,
            hits: cache.hits,
            cachedKeys: speculativePromptBundles.size,
            ttlMs: SPECULATIVE_PREBUILD_TTL_MS,
        };
    }
    return { prebuildWakePromptBundleV2, consumeSpeculativeWakeBundleV2, getSpeculativePrebuildStats };
}
