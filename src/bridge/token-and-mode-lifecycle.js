import { releaseWake } from '../v5/wake-ownership.js';
import { setupLifecycle } from './v5-lifecycle-services.js';
import { createUsageLedger, createAccounting } from './v5-lifecycle-accounting.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { unwrap } from '../turn-collector.js';
import { parsePlatformKey, resolveLegacyBareKey } from '../platform-key.js';
function createLeases({ pendingWakeLeaseTimers, getCfg, TURN_BUSY_LEASE_MS, pendingWakeKeys, }) {
    function armPendingWakeLease(key) {
        const old = pendingWakeLeaseTimers.get(key);
        if (old)
            clearTimeout(old);
        const cfg = getCfg();
        const leaseMs = Math.min(TURN_BUSY_LEASE_MS, Math.max(120_000, (Number(cfg.agy?.turnTimeoutMs) || 600_000) + 90_000));
        const timer = setTimeout(() => {
            if (pendingWakeLeaseTimers.get(key) !== timer)
                return;
            releaseWake(pendingWakeKeys, key, disarmPendingWakeLease);
        }, leaseMs);
        timer.unref?.();
        pendingWakeLeaseTimers.set(key, timer);
    }
    function disarmPendingWakeLease(key) {
        const old = pendingWakeLeaseTimers.get(key);
        if (old)
            clearTimeout(old);
        pendingWakeLeaseTimers.delete(key);
    }
    function clearAllPendingWakeLeases() {
        for (const t of pendingWakeLeaseTimers.values())
            clearTimeout(t);
        pendingWakeLeaseTimers.clear();
    }
    return { disarmPendingWakeLease, armPendingWakeLease, clearAllPendingWakeLeases };
}
function createModeState({ getCurrentMode, sendToQQ }) {
    let lastMode = getCurrentMode();
    const getLastMode = () => lastMode;
    const setLastMode = (v) => {
        lastMode = v;
    };
    const queued = new Map();
    const queuedHintAt = new Map();
    const QUEUE_MAX = 50;
    const QUEUE_HINT_COOLDOWN_MS = 30_000;
    const queueRetries = new Map();
    const sendQueueHintOnce = async (key) => {
        const now = Date.now();
        if ((queuedHintAt.get(key) ?? 0) + QUEUE_HINT_COOLDOWN_MS < now) {
            queuedHintAt.set(key, now);
            await sendToQQ(key, '⏳ 系统服务重启中，消息已排队，恢复后自动处理。');
        }
    };
    return { getLastMode, setLastMode, queued, queuedHintAt, QUEUE_MAX, queueRetries, sendQueueHintOnce };
}
function createRefresh({ getCfg, getApi, settingFromDshNamespace, setDshDefaultPreset, normalizeModeInput, setCurrentMode, normalizeOwnerQQ, log, readJsonSafe, STATE_DIR, setClosedAgentPreset, setModeKnown, setDshPresetIds, getDshDefaultPreset, }) {
    async function refreshMode({ requireOnline = false } = {}) {
        const cfg = getCfg();
        const api = getApi();
        try {
            const s = unwrap(await api.settings.describe({}), 'settings.describe');
            const presetNs = s.namespaces.find((n) => n.ns === 'agent-presets');
            const defaultPreset = settingFromDshNamespace(presetNs, 'default');
            if (typeof defaultPreset === 'string' && defaultPreset) {
                setDshDefaultPreset(defaultPreset);
            }
            const ns = s.namespaces.find((n) => n.ns === 'qq-mode');
            const fromDsh = normalizeModeInput(settingFromDshNamespace(ns, 'mode'));
            if (fromDsh) {
                setCurrentMode(fromDsh);
                const rawOwnerValue = settingFromDshNamespace(ns, 'ownerQQ');
                if (rawOwnerValue !== undefined) {
                    const rawOwner = String(rawOwnerValue ?? '').trim();
                    if (rawOwner) {
                        try {
                            cfg.ownerQQ = normalizeOwnerQQ(rawOwner);
                        }
                        catch (error) {
                            log(`DSH settings ownerQQ 无效，已忽略: ${error?.message ?? error}`);
                        }
                    }
                }
                const localPreset = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
                if (typeof localPreset?.closedAgentPreset === 'string') {
                    setClosedAgentPreset(localPreset.closedAgentPreset);
                }
                setModeKnown(true);
                return;
            }
        }
        catch (error) {
            if (requireOnline)
                throw error;
        }
        const local = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
        const fromLocal = local ? normalizeModeInput(local.mode) : null;
        if (fromLocal)
            setCurrentMode(fromLocal);
        if (typeof local?.closedAgentPreset === 'string' && local.closedAgentPreset) {
            setClosedAgentPreset(local.closedAgentPreset);
        }
        setModeKnown(true);
    }
    async function refreshPresetList({ requireOnline = false } = {}) {
        const api = getApi();
        try {
            const { presets: list } = unwrap(await api.agentPresets.list({}), 'agentPresets.list');
            if (requireOnline && list.length === 0)
                throw new Error('DSH preset 清单为空，暂不恢复会话');
            setDshPresetIds(list.map((p) => String(p.id)));
            if (!getDshDefaultPreset()) {
                const marked = list.find((p) => p.isDefault === true);
                if (marked)
                    setDshDefaultPreset(String(marked.id));
            }
        }
        catch (error) {
            if (requireOnline)
                throw error;
            log(`获取 DSH preset 列表失败：${error?.message ?? error}（会话将按配置的 preset 尝试创建）`);
        }
    }
    return { refreshMode, refreshPresetList };
}
function createPolicy({ isOwnerChatSessionKey, isOwnerQqSessionKey, allowed, getDshPresetIds, getDshDefaultPreset, log, getClosedAgentPreset, getCfg, getCurrentMode, getQqEntityIds, getWechatEntityIds, resolveOwnerWechatUid, getState, }) {
    function modeAllowed(key, kind, id, cfg, mode, platform = '') {
        const parsed = parsePlatformKey(key);
        const effPlat = platform || parsed?.platform || '';
        if (mode === 'closed-agent') {
            const checkFn = typeof isOwnerChatSessionKey === 'function' ? isOwnerChatSessionKey : isOwnerQqSessionKey;
            if (checkFn?.(key))
                return true;
            const checkKind = parsed?.kind || kind;
            const checkId = String(parsed?.id ?? id ?? '').trim();
            if (checkKind === 'private' &&
                (!effPlat || effPlat === 'qq') &&
                Array.isArray(cfg?.adminQQs) &&
                cfg.adminQQs.some((a) => String(a).trim() === checkId)) {
                return true;
            }
            return false;
        }
        return allowed(kind, id, cfg, effPlat);
    }
    function resolvePresetName(name, { strict = false } = {}) {
        const dshPresetIds = getDshPresetIds();
        const dshDefaultPreset = getDshDefaultPreset();
        const wanted = String(name ?? '').trim();
        if (!wanted)
            return strict ? '' : dshDefaultPreset || '';
        if (dshPresetIds.length === 0)
            return strict ? '' : wanted;
        if (dshPresetIds.includes(wanted))
            return wanted;
        log(`⚠️ preset "${wanted}" 不在 DSH 可用清单（${dshPresetIds.join(', ')}）中`);
        if (strict) {
            log(`⛔ 群聊/仿真会话缺少 preset "${wanted}"，拒绝回退到 DSH 默认 preset（会把本地工具暴露给 QQ 群）；请运行 node scripts/setup-dsh.mjs 并重启 DSH`);
            return '';
        }
        return dshDefaultPreset || '';
    }
    function modePreset(_key, mode, cfg) {
        if (mode === 'closed-agent') {
            const chosen = resolvePresetName(getClosedAgentPreset());
            if (!chosen)
                log('⚠️ 无法确定 closed-agent 的 preset（DSH preset 清单未知），将按 DSH 默认 preset 建会话');
            return chosen || undefined;
        }
        const wanted = mode === 'reserved2' ? cfg.socialV2?.agentPreset || cfg.agentPreset : cfg.agentPreset;
        return resolvePresetName(wanted, { strict: true }) || undefined;
    }
    function isSessionAllowedInCurrentMode(key) {
        const cfg = getCfg();
        const currentMode = getCurrentMode();
        const parsed = parsePlatformKey(key);
        if (!parsed)
            return false;
        if (!parsed.explicit) {
            const qqIds = getQqEntityIds();
            const wxIds = getWechatEntityIds();
            const res = resolveLegacyBareKey(key, {
                qqGroups: qqIds.groups,
                qqFriends: qqIds.friends,
                wechatGroups: wxIds.groups,
                wechatFriends: wxIds.friends,
            });
            if (res.status === 'ambiguous')
                return false;
            return modeAllowed(key, parsed.kind, parsed.id, cfg, currentMode, res.platform || '');
        }
        return modeAllowed(key, parsed.kind, parsed.id, cfg, currentMode, parsed.platform);
    }
    function sessionPolicy(key) {
        const cfg = getCfg();
        const currentMode = getCurrentMode();
        const adminsSig = Array.isArray(cfg?.adminQQs) && cfg.adminQQs.length ? cfg.adminQQs.map(String).join(',') : '';
        const ownerSig = currentMode === 'closed-agent'
            ? `${cfg.ownerQQ ?? ''}|${adminsSig}|${(typeof resolveOwnerWechatUid === 'function' ? resolveOwnerWechatUid() : '') || cfg.wechat?.ownerWechatId || ''}`
            : null;
        return JSON.stringify([currentMode, modePreset(key, currentMode, cfg) ?? '', ownerSig]);
    }
    function isCurrentSession(key, sessionId) {
        const state = getState();
        return isSessionAllowedInCurrentMode(key) && state.sessions[key] === sessionId && state.sessionPolicies[key] === sessionPolicy(key);
    }
    return { isCurrentSession, modeAllowed, resolvePresetName, modePreset, isSessionAllowedInCurrentMode, sessionPolicy };
}
function createCleanup({ getApi, withTimeout, stopSessionWorkFn, DSH_CONTROL_TIMEOUT_MS, log, getLastSendFailed, activeWaits, slangSubmitTimes, feedbackTimes, turnNoticeTimes, wakeConfigMissCount, wakeConfigUpdatedKeys, markReadCalledKeys, onForgetConversation, }, { queuedHintAt }) {
    function stopRetiredSessionWork(sessionId, key = '') {
        const api = getApi();
        void (async () => {
            try {
                await withTimeout(stopSessionWorkFn(sessionId), DSH_CONTROL_TIMEOUT_MS, 'stopSessionWork');
            }
            catch (error) {
                log(`⚠️ 停止旧会话失败 ${key}：${error?.message ?? error}；本地映射已撤销，请在推理引擎检查旧任务`);
            }
            try {
                await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
            }
            catch (error) {
                log(`归档失效会话失败 ${key}: ${error?.message ?? error}`);
            }
        })();
    }
    function forgetConversationCaches(key) {
        getLastSendFailed().delete(key);
        activeWaits.delete(key);
        queuedHintAt.delete(key);
        slangSubmitTimes.delete(key);
        feedbackTimes.delete(key);
        turnNoticeTimes.delete(key);
        wakeConfigMissCount.delete(key);
        wakeConfigUpdatedKeys.delete(key);
        markReadCalledKeys.delete(key);
        onForgetConversation?.(key);
    }
    return { forgetConversationCaches, stopRetiredSessionWork };
}
function createRetirement({ getState, getApi, getSocial, getSocialV2, reverse, forgetDeliveryCursor, collectors, getModelAppliedSessions, sendToolSucceededSessions, pendingSendToolCalls, v2TurnStartAt, turnLeaseNoted, toolCallNames, getPending, cancelPendingEntry, clearSocialV2Timers, cancelSocialTimers, pendingWakeKeys, rememberAgentToken, saveState, saveSocialV2State, log, getDshPresetIds, }, { sessionModels }, { disarmPendingWakeLease }, { isCurrentSession }, { forgetConversationCaches, stopRetiredSessionWork }) {
    function retireSession(key) {
        const state = getState();
        const api = getApi();
        const social = getSocial();
        const socialV2 = getSocialV2();
        const sessionId = state.sessions[key];
        delete state.sessions[key];
        delete state.sessionPolicies[key];
        forgetConversationCaches(key);
        if (!sessionId)
            return;
        reverse.delete(sessionId);
        forgetDeliveryCursor(sessionId);
        collectors.delete(sessionId);
        sessionModels.delete(sessionId);
        getModelAppliedSessions().delete(sessionId);
        sendToolSucceededSessions.delete(sessionId);
        pendingSendToolCalls.delete(sessionId);
        v2TurnStartAt.delete(sessionId);
        turnLeaseNoted.delete(sessionId);
        toolCallNames.delete(sessionId);
        social?.silentTurns?.delete(sessionId);
        social?.exitingSessions?.delete(sessionId);
        api.events.forget?.(sessionId);
        const pending = getPending();
        const entry = pending.get(key);
        if (entry) {
            clearTimeout(entry.timer);
            void cancelPendingEntry(entry).catch((cause) => fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:retireSession.cancelPendingEntry', cause));
        }
        pending.delete(key);
        clearSocialV2Timers(key);
        cancelSocialTimers(key);
        releaseWake(pendingWakeKeys, key, disarmPendingWakeLease);
        const st = socialV2.conversations.get(key);
        if (st) {
            st.agentToken = crypto.randomBytes(24).toString('hex');
            rememberAgentToken(key, st.agentToken);
            st.bootstrapSent = false;
            st.modelSeenSeqs = new Set();
        }
        saveState();
        saveSocialV2State();
        stopRetiredSessionWork(sessionId, key);
        log(`会话权限已变化，停用旧映射 ${key} -> ${sessionId}`);
    }
    function reconcileSessionPolicies() {
        if (getDshPresetIds().length === 0)
            return;
        const state = getState();
        for (const [key, sessionId] of Object.entries(state.sessions)) {
            if (!isCurrentSession(key, sessionId))
                retireSession(key);
        }
    }
    return { reconcileSessionPolicies, retireSession };
}
function createFlush({ getCfg, getCurrentMode, log, deliverPrompt }, { queued, queueRetries }, { modeAllowed }) {
    let flushingQueue = false;
    let flushQueueAgain = false;
    const flushQueue = async () => {
        if (flushingQueue) {
            flushQueueAgain = true;
            return;
        }
        flushingQueue = true;
        try {
            const cfg = getCfg();
            const entries = [...queued.entries()];
            queued.clear();
            for (const [key, items] of entries) {
                let sent = 0;
                let failed = 0;
                for (let i = 0; i < items.length; i++) {
                    const item = items[i];
                    try {
                        const partsFlush = parsePlatformKey(key);
                        if (!partsFlush)
                            continue;
                        const kind = partsFlush.kind;
                        const id = Number(partsFlush.id);
                        const currentMode = getCurrentMode();
                        if (!modeAllowed(key, kind, id, cfg, currentMode, partsFlush.platform)) {
                            log(`补投跳过未授权会话 ${key}（当前模式 ${currentMode}）`);
                            continue;
                        }
                        const result = await deliverPrompt(key, item.promptText, {
                            farewell: item.farewell,
                            silent: item.silent,
                            media: item.media ?? [],
                            wakeReason: item.wakeReason,
                            promptPreview: item.promptPreview || '',
                            ...(item.eventId ? { eventId: item.eventId } : {}),
                            ...(item.userText !== undefined ? { userText: item.userText } : {}),
                            ...(item.selfUserId ? { selfUserId: item.selfUserId } : {}),
                        });
                        if (!result.ok) {
                            log(`补投失败 ${key}: ${result.error || '未知错误'}`);
                            failed += 1;
                            const rest = items.slice(i);
                            const existing = queued.get(key) ?? [];
                            queued.set(key, rest.concat(existing));
                            break;
                        }
                        queueRetries.delete(key);
                        sent += 1;
                    }
                    catch (error) {
                        log(`补投异常 ${key}: ${error?.message ?? error}`);
                        failed += 1;
                        const rest = items.slice(i);
                        const existing = queued.get(key) ?? [];
                        queued.set(key, rest.concat(existing));
                        break;
                    }
                }
                log(`已补投 ${key}: 成功 ${sent} 条，失败 ${failed} 条`);
                if (failed > 0) {
                    const retries = (queueRetries.get(key) ?? 0) + 1;
                    queueRetries.set(key, retries);
                    if (retries > 5) {
                        log(`补投持续失败，暂停快速重试，队列保留 (${key})，60 秒后恢复一次`);
                        setTimeout(() => {
                            queueRetries.delete(key);
                            void flushQueue();
                        }, 60000);
                    }
                    else {
                        const delay = Math.min(3000 * Math.pow(2, retries - 1), 60000);
                        setTimeout(() => {
                            void flushQueue();
                        }, delay);
                    }
                }
            }
        }
        finally {
            flushingQueue = false;
            if (flushQueueAgain) {
                flushQueueAgain = false;
                if (queued.size > 0)
                    setTimeout(() => {
                        void flushQueue();
                    }, 200);
            }
        }
    };
    return { flushQueue };
}
function createRetry({ log }, { queued, QUEUE_MAX, queueRetries }, { flushQueue }) {
    const enqueueForRetry = (key, promptText, opts = {}) => {
        const items = queued.get(key) ?? [];
        if (!items.some((it) => it.promptText === promptText)) {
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
        }
        queueRetries.delete(key);
        setTimeout(() => {
            void flushQueue();
        }, 3000);
    };
    return { enqueueForRetry };
}
function createEngineProbe() {
    const rediscoverDshBase = async () => false;
    const isAgyEngineReady = (live) => {
        if (!live)
            return false;
        const m = live.backendMode || 'auto';
        if (m === 'codex-cli') return Boolean(live.codex?.ready && live.codex?.isolated);
        if (m === 'openai-compat')
            return Boolean(live.externalApi?.openaiReady);
        if (m === 'gemini-api')
            return Boolean(live.externalApi?.geminiReady);
        if (m === 'client-ls')
            return Boolean(live.clientLsConnected || live.externalApi?.fallbackReady);
        if (m === 'agy-cli')
            return Boolean(live.binaryExists || live.externalApi?.fallbackReady);
        return Boolean(live.clientLsConnected || live.binaryExists || live.externalApi?.fallbackReady);
    };
    async function probeEngine(api, isAgyBackend) {
        let ok = false;
        let agyLive = null;
        if (isAgyBackend) {
            try {
                if (api.backendMode === 'codex-cli') await api.ensureCodexReady();
                else await api.refreshClientLsStatus?.({ force: false });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:runCheckDshOnce.refreshClientLsStatus', cause);
            }
            agyLive = (api.getLiveStatusAsync ? await api.getLiveStatusAsync() : api.getLiveStatus?.()) ?? null;
            ok = isAgyEngineReady(agyLive);
        }
        else {
            try {
                await api.settings.describe({});
                ok = true;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:runCheckDshOnce.describe', cause);
            }
            if (!ok && (await rediscoverDshBase())) {
                try {
                    await api.settings.describe({});
                    ok = true;
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:runCheckDshOnce.describe', cause);
                }
            }
        }
        return { ok, agyLive };
    }
    return { probeEngine, isAgyEngineReady };
}
function createHealth({ getCfg, getApi, getIsAgyBackend, getSocialV2, getDshReady, getDshPresetIds, getCurrentMode, setDshReady, log, setupSleepTimerV2, syncProactiveTimersV2, triggerOwnerStartupProactiveCheckV2, slangWindows, maybeQueueSlangExtraction, cleanupSocialForModeChange, clearAllSocialV2Timers, drainAllPromptQueues, replayDeferredDeliveries, }, { getLastMode, setLastMode }, { refreshMode, refreshPresetList }, { reconcileSessionPolicies }, { flushQueue }, { probeEngine }) {
    const runCheckDshOnce = async () => {
        const cfg = getCfg();
        const api = getApi();
        const isAgyBackend = getIsAgyBackend();
        const socialV2 = getSocialV2();
        const { ok, agyLive } = await probeEngine(api, isAgyBackend);
        if (ok) {
            await refreshMode();
            if (!getDshReady() || getDshPresetIds().length === 0) {
                try {
                    await refreshPresetList();
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:runCheckDshOnce.refreshPresetList', cause);
                }
            }
            reconcileSessionPolicies();
            const currentMode = getCurrentMode();
            if (!getDshReady()) {
                setDshReady(true);
                setLastMode(currentMode);
                if (isAgyBackend) {
                    const engDesc = agyLive?.backend === 'codex-cli' ? 'Codex CLI' : agyLive?.backend === 'openai-compat'
                        ? `OpenAI 兼容 API (${agyLive.externalApi?.openaiBaseUrl || '自定义端点'})`
                        : agyLive?.backend === 'gemini-api'
                            ? 'Google Gemini 官方 API'
                            : agyLive?.backend === 'client-ls'
                                ? `客户端内置引擎 (${agyLive.clientLsAddress || '本地连接'})`
                                : 'AGY CLI';
                    const effMod = agyLive?.defaultModel || cfg.agy.model;
                    log(`推理后端已就绪（引擎: ${engDesc}，模型: ${effMod}，思考强度: ${cfg.agy.effort}，模式: ${currentMode}）`);
                }
                else {
                    log(`DSH 已就绪（模式: ${currentMode}）`);
                }
                if (currentMode === 'reserved2') {
                    for (const key of socialV2.conversations.keys()) {
                        setupSleepTimerV2(key);
                    }
                    syncProactiveTimersV2();
                    triggerOwnerStartupProactiveCheckV2('dsh_ready');
                    log('桥接模式已确定为 reserved2，恢复有限睡眠定时器');
                }
                try {
                    await flushQueue();
                }
                catch (error) {
                    log('补投队列异常:', error?.message ?? error);
                }
                for (const key of [...slangWindows.keys()])
                    maybeQueueSlangExtraction(key);
            }
            else if (currentMode !== getLastMode()) {
                if (getLastMode() === 'reserved' && currentMode !== 'reserved') {
                    cleanupSocialForModeChange();
                    log('桥接模式已离开一代仿真模式，清理社交状态');
                }
                if (getLastMode() === 'reserved2' && currentMode !== 'reserved2') {
                    clearAllSocialV2Timers();
                    drainAllPromptQueues('模式切换，已取消排队中的投递');
                    log('桥接模式已离开二代仿真模式，清理 reserved2 定时器与排队投递');
                }
                if (currentMode === 'reserved2' && getLastMode() !== 'reserved2') {
                    for (const key of socialV2.conversations.keys()) {
                        setupSleepTimerV2(key);
                    }
                    syncProactiveTimersV2();
                    log('桥接模式已进入二代仿真模式，重建有限睡眠定时器');
                }
                log(`桥接模式已切换为: ${currentMode}`);
                setLastMode(currentMode);
            }
            void replayDeferredDeliveries();
        }
        else if (getDshReady()) {
            setDshReady(false);
            if (isAgyBackend) {
                log(api.backendMode === 'codex-cli' ? 'Codex CLI 暂不可用，QQ 消息将入队等待，不切换其他引擎' : '⚠️ 推理引擎暂不可用（请保持反重力客户端开启、配置 agy CLI 或配置 OpenAI 兼容 / Google Gemini API），QQ 消息将入队等待');
            }
            else {
                log('⚠️ DSH 不可用（重启中？），QQ 消息将入队等待');
            }
        }
    };
    return { runCheckDshOnce };
}
function createWatch({ runCheckDshOnce }) {
    let dshCheckStarted = false;
    let dshCheckBusy = false;
    const checkDsh = async () => {
        if (dshCheckBusy)
            return;
        dshCheckBusy = true;
        try {
            await runCheckDshOnce();
        }
        finally {
            dshCheckBusy = false;
        }
    };
    function startDshWatch() {
        if (dshCheckStarted)
            return;
        dshCheckStarted = true;
        void checkDsh().catch((cause) => fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:startDshWatch.checkDsh', cause));
        const timer = setInterval(() => {
            void checkDsh().catch((cause) => fallbackChannel.publish('bridge.token-and-mode-lifecycle:fallback:timer.checkDsh', cause));
        }, 5000);
        timer.unref?.();
    }
    return { checkDsh, startDshWatch };
}
export function createTokenAndModeLifecycle(options) {
    return assembleTokenAndModeLifecycle({
        lifecycleHost: options,
        turnActivity: options,
        interactionState: options,
        modeSettings: options,
        ownerPolicy: options,
        sessionStorage: options,
        dispatchLifecycle: options,
    });
}
export function assembleTokenAndModeLifecycle(services) {
    const input = setupLifecycle(services);
    const usageLedger = createUsageLedger(input);
    const accounting = createAccounting(input, usageLedger);
    const leases = createLeases(input);
    const modeState = createModeState(input);
    const refresh = createRefresh(input);
    const policy = createPolicy(input);
    const cleanup = createCleanup(input, modeState);
    const retirement = createRetirement(input, usageLedger, leases, policy, cleanup);
    const flush = createFlush(input, modeState, policy);
    const retry = createRetry(input, modeState, flush);
    const engineProbe = createEngineProbe();
    const health = createHealth(input, modeState, refresh, retirement, flush, engineProbe);
    const watch = createWatch(health);
    return {
        priceTable: usageLedger.priceTable,
        tokenLedger: usageLedger.tokenLedger,
        sessionModels: usageLedger.sessionModels,
        nominalModel: usageLedger.nominalModel,
        rememberModel: usageLedger.rememberModel,
        recordSessionUsage: accounting.recordSessionUsage,
        recordSessionSnapshot: accounting.recordSessionSnapshot,
        rebuildInFlightCollector: accounting.rebuildInFlightCollector,
        armPendingWakeLease: leases.armPendingWakeLease,
        disarmPendingWakeLease: leases.disarmPendingWakeLease,
        clearAllPendingWakeLeases: leases.clearAllPendingWakeLeases,
        queued: modeState.queued,
        queuedHintAt: modeState.queuedHintAt,
        QUEUE_MAX: modeState.QUEUE_MAX,
        getLastMode: modeState.getLastMode,
        setLastMode: modeState.setLastMode,
        sendQueueHintOnce: modeState.sendQueueHintOnce,
        enqueueForRetry: retry.enqueueForRetry,
        refreshMode: refresh.refreshMode,
        refreshPresetList: refresh.refreshPresetList,
        modeAllowed: policy.modeAllowed,
        resolvePresetName: policy.resolvePresetName,
        modePreset: policy.modePreset,
        isSessionAllowedInCurrentMode: policy.isSessionAllowedInCurrentMode,
        sessionPolicy: policy.sessionPolicy,
        isCurrentSession: policy.isCurrentSession,
        stopRetiredSessionWork: cleanup.stopRetiredSessionWork,
        forgetConversationCaches: cleanup.forgetConversationCaches,
        retireSession: retirement.retireSession,
        reconcileSessionPolicies: retirement.reconcileSessionPolicies,
        flushQueue: flush.flushQueue,
        isAgyEngineReady: engineProbe.isAgyEngineReady,
        checkDsh: watch.checkDsh,
        runCheckDshOnce: health.runCheckDshOnce,
        startDshWatch: watch.startDshWatch,
    };
}
