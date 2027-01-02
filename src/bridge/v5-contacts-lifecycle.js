import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { unwrap } from '../turn-collector.js';
import { parsePlatformKey } from '../platform-key.js';
import { REASONING_EFFORT_DEFAULT, REASONING_EFFORT_NONE } from './bootstrap-fs-and-lock.js';
import { isExternalChatBackendMode, normalizeExternalApiConfig } from '../external-chat-backend.js';
function createChatModelResolver({ getCfg, getApi, getModelSelectionEpoch, reverse, modelAppliedSessions, sleep, log, }) {
    function resolveSessionModelOverride(cfg, rawKey) {
        const overrides = cfg?.agy?.backendMode === 'codex-cli' ? cfg.agy.codex?.sessionModelOverrides : cfg?.agy?.sessionModelOverrides;
        if (!overrides || typeof overrides !== 'object')
            return null;
        const key = String(rawKey ?? '').trim();
        if (!key)
            return null;
        const parsed = parsePlatformKey(key);
        const candidates = [key];
        if (parsed) {
            if (parsed.explicit) {
                if (parsed.key && !candidates.includes(parsed.key))
                    candidates.push(parsed.key);
                if (parsed.platform === 'qq' && parsed.bareKey && !candidates.includes(parsed.bareKey)) {
                    candidates.push(parsed.bareKey);
                }
            }
            else {
                const qqCanon = `qq:${parsed.bareKey}`;
                if (!candidates.includes(qqCanon))
                    candidates.push(qqCanon);
            }
        }
        for (const cand of candidates) {
            const entry = overrides[cand];
            if (entry && typeof entry === 'object' && typeof entry.model === 'string' && entry.model.trim()) {
                return {
                    model: entry.model.trim(),
                    effort: typeof entry.effort === 'string' ? entry.effort.trim().toLowerCase() : '',
                };
            }
        }
        return null;
    }
    async function ensureChatModel(sessionId, keyHint = '', learnerModel = '') {
        const cfg = getCfg();
        const api = getApi();
        const selectionEpoch = getModelSelectionEpoch();
        if (modelAppliedSessions.get(sessionId) === selectionEpoch)
            return 'applied';
        const key = String(keyHint || reverse.get(sessionId) || '').trim();
        const override = resolveSessionModelOverride(cfg, key);
        const isAgy = cfg.backend === 'agy-cli';
        const activeBackendMode = isAgy ? String(api?.backendMode || cfg.agy?.backendMode || 'auto') : '';
        const isExtMode = isAgy && isExternalChatBackendMode(activeBackendMode);
        const codex = activeBackendMode === 'codex-cli' ? (cfg.agy.codex || {}) : null;
        const extCfgNow = isExtMode ? api?.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi) : null;
        const provider = (isExtMode || codex) ? activeBackendMode : isAgy ? 'antigravity' : String(cfg.dsh?.provider || 'deepseek-official');
        const defaultGlobalModel = isExtMode
            ? activeBackendMode === 'gemini-api'
                ? extCfgNow.geminiModel
                : extCfgNow.openaiModel
            : String((isAgy ? cfg.agy?.model : cfg.dsh?.model) || cfg.dsh?.model || 'deepseek-flash');
        const model = learnerModel || override?.model || (codex ? codex.model : defaultGlobalModel);
        const configuredEffort = isExtMode
            ? REASONING_EFFORT_NONE
            : codex ? (learnerModel ? '' : override?.effort || codex.effort)
            : override?.effort || String((isAgy ? cfg.agy?.effort : cfg.dsh?.reasoningEffort) || REASONING_EFFORT_DEFAULT);
        const effort = configuredEffort === REASONING_EFFORT_NONE ? '' : configuredEffort;
        const attemptPlans = effort
            ? [
                { effort, label: `reasoningEffort=${effort}` },
                { effort: '', label: '不带 reasoningEffort' },
            ]
            : [{ effort: '', label: '不带 reasoningEffort' }];
        for (const plan of attemptPlans) {
            const payload = { sessionId, provider, model };
            if (plan.effort)
                payload.reasoningEffort = plan.effort;
            for (let attempt = 1; attempt <= 2; attempt += 1) {
                // Never replay a selection captured before a save or an engine switch.
                if (selectionEpoch !== getModelSelectionEpoch() || api !== getApi())
                    return 'failed';
                try {
                    const result = unwrap(await api.sessions.selectModel({ ...payload }), 'session.selectModel');
                    modelAppliedSessions.set(sessionId, selectionEpoch);
                    log(`已设置会话模型 ${sessionId} -> ${result.selected.provider}/${result.selected.model} (${result.selected.reasoningEffort ?? '默认'})`);
                    return 'applied';
                }
                catch (error) {
                    const reason = String(error instanceof Error ? error.message : error);
                    log(`设置会话模型失败 ${sessionId}（${plan.label}，第 ${attempt}/2 次）: ${reason}`);
                    if (reason.includes('session/engine-changed') || selectionEpoch !== getModelSelectionEpoch())
                        return 'failed';
                    if (/not[- ]?found/i.test(reason)) {
                        if (!learnerModel)
                            modelAppliedSessions.set(sessionId, selectionEpoch);
                        return 'not-found';
                    }
                    if (plan.effort && /does not support reasoning effort/i.test(reason))
                        break;
                    if (attempt < 2)
                        await sleep(1000);
                }
            }
        }
        return 'failed';
    }
    return { ensureChatModel };
}
function prepareSession(input, key, slot) {
    const { getCfg, getState, getApi, getDshPresetIds, getSessionEpoch, sessionPolicy, isSessionAllowedInCurrentMode, reverse, saveState } = input;
    const cleanSlot = slot === 'verify' || slot === 'work' ? slot : 'chat';
    const isAuxSlot = cleanSlot !== 'chat';
    const promiseKey = isAuxSlot ? `${key}@@${cleanSlot}` : key;
    const cfg = getCfg();
    const state = getState();
    const api = getApi();
    const dshPresetIds = getDshPresetIds();
    const epoch = getSessionEpoch();
    const policy = sessionPolicy(key);
    if (!isSessionAllowedInCurrentMode(key))
        throw new Error(`当前模式不允许会话 ${key}`);
    const readSlotId = () => (isAuxSlot ? state.sessionSlots?.[key]?.[cleanSlot] : state.sessions[key]);
    const dropAuxSlot = () => {
        const oldAux = state.sessionSlots?.[key]?.[cleanSlot];
        if (oldAux) {
            delete state.sessionSlots[key][cleanSlot];
            reverse.delete(oldAux);
            saveState();
        }
    };
    return { cfg, key, dshPresetIds, api, isAuxSlot, cleanSlot, epoch, policy, state, dropAuxSlot, promiseKey, readSlotId };
}
async function createWorkspaceSession({ getCurrentMode, modePreset, encodeSelfKey, log }, { cfg, key, dshPresetIds, api, isAuxSlot, cleanSlot }, dir) {
    let sessionId;
    let lastError = null;
    const modeNow = getCurrentMode();
    const preset = modePreset(key, modeNow, cfg);
    const strictPreset = modeNow !== 'closed-agent';
    if (strictPreset && !preset) {
        const wanted = modeNow === 'reserved2' ? cfg.socialV2?.agentPreset || cfg.agentPreset : cfg.agentPreset;
        throw new Error(`拒绝为 ${key} 创建会话：模式 ${modeNow} 需要 preset "${wanted}"，但它不在 DSH 可用清单中（${dshPresetIds.join(', ') || '未知'}）。回退到 DSH 默认 preset 会把本地工具暴露给 QQ 群；请先运行 node scripts/setup-dsh.mjs 并重启 DSH。`);
    }
    for (const withPreset of strictPreset ? [true] : [true, false]) {
        try {
            const wsValue = unwrap(await api.workspace.create({ path: dir }), 'workspace.create');
            if (wsValue.created && cfg.workspaceTitle) {
                await api.workspace.rename({
                    workspaceId: wsValue.workspace.workspaceId,
                    title: cfg.workspaceTitle,
                });
            }
            const params = { workspaceId: wsValue.workspace.workspaceId };
            if (withPreset && preset)
                params.agentPreset = preset;
            const boundSessionId = encodeSelfKey(isAuxSlot ? `${key}#slot-${cleanSlot}` : key);
            if (boundSessionId)
                params.sessionId = boundSessionId;
            const value = unwrap(await api.sessions.create(params), 'session.create');
            sessionId = value.sessionId;
            if (withPreset && preset) {
                log(`会话 ${key} 已挂载 preset ${preset}`);
            }
            else if (preset) {
                log(`⚠️ 会话 ${key} 未能挂载 preset ${preset}（${lastError?.message ?? '未知原因'}），已降级为无 preset 会话；请检查 ~/.dsh/.agent-presets/${preset} 后重启 DSH`);
            }
            break;
        }
        catch (error) {
            lastError = error;
        }
    }
    if (!sessionId) {
        throw new Error(`无法为 ${key} 创建 DSH 会话（模式 ${modeNow}，preset ${preset ?? '无'}）：${lastError?.message ?? '未知原因'}。已拒绝退化为 DSH 默认 preset 会话——那会把本地工具暴露给 QQ 群。`);
    }
    return { sessionId, modeNow };
}
async function provisionSession(input, context, ensureChatModel) {
    const { STATE_DIR, modePreset, log, getSessionEpoch, sessionPolicy, isSessionAllowedInCurrentMode, withTimeout, DSH_CONTROL_TIMEOUT_MS, reverse, saveState, isCurrentSession, retireSession, } = input;
    const { cfg, key, api, isAuxSlot, cleanSlot, epoch, policy, state, dropAuxSlot } = context;
    const dir = cfg.sessionCwd ? String(cfg.sessionCwd) : path.join(STATE_DIR, 'agents');
    await fs.promises.mkdir(dir, { recursive: true });
    const canCreate = () => epoch === getSessionEpoch() && policy === sessionPolicy(key) && isSessionAllowedInCurrentMode(key);
    if (!canCreate())
        throw new Error('会话创建期间已重置或权限已变化');
    const { sessionId, modeNow } = await createWorkspaceSession(input, context, dir);
    api.events.follow(sessionId);
    if (!canCreate()) {
        log(`会话创建期间发生 reset，丢弃 ${key} 的新会话（${sessionId}）`);
        try {
            await withTimeout(api.workspace.archiveSession({ sessionId }), DSH_CONTROL_TIMEOUT_MS, 'archiveSession');
        }
        catch (cause) {
            fallbackChannel.publish('bridge.contacts-and-session-runner:fallback:ensureSession.withTimeout', cause);
        }
        throw new Error('会话创建期间已重置，丢弃新会话');
    }
    if (isAuxSlot) {
        if (!state.sessionSlots || typeof state.sessionSlots !== 'object')
            state.sessionSlots = {};
        if (!state.sessionSlots[key] || typeof state.sessionSlots[key] !== 'object')
            state.sessionSlots[key] = {};
        state.sessionSlots[key][cleanSlot] = sessionId;
    }
    else {
        state.sessions[key] = sessionId;
    }
    state.sessionPolicies[key] = policy;
    reverse.set(sessionId, key);
    saveState();
    await ensureChatModel(sessionId, key);
    const stillValidAfter = isAuxSlot
        ? state.sessionSlots?.[key]?.[cleanSlot] === sessionId && isSessionAllowedInCurrentMode(key)
        : isCurrentSession(key, sessionId);
    if (epoch !== getSessionEpoch() || !stillValidAfter) {
        if (isAuxSlot)
            dropAuxSlot();
        else if (state.sessions[key] === sessionId)
            retireSession(key);
        throw new Error('会话创建期间已重置或权限已变化');
    }
    log(`新会话 ${key}(${cleanSlot}) -> ${sessionId}（模式 ${modeNow}，preset: ${modePreset(key, modeNow, cfg) ?? '默认'}）`);
    return sessionId;
}
export function createSessionLifecycle(input) {
    const { ensureChatModel } = createChatModelResolver(input);
    const { BOUND_SESSION_ID_RE, log, retireSession, isSessionAllowedInCurrentMode, isCurrentSession, getSessionEpoch, sessionPromises } = input;
    async function ensureSession(key, { slot = 'chat' } = {}) {
        const context = prepareSession(input, key, slot);
        const { isAuxSlot, cleanSlot, epoch, policy, state, dropAuxSlot, promiseKey, readSlotId } = context;
        let existing = readSlotId();
        if (existing && !BOUND_SESSION_ID_RE.test(String(existing))) {
            log(`会话 ${key}(${cleanSlot}) 的 id 不是执行期绑定形态（${existing}），退役并按新规则重建`);
            if (isAuxSlot)
                dropAuxSlot();
            else
                retireSession(key);
            existing = readSlotId();
        }
        if (existing) {
            const validNow = isAuxSlot ? state.sessionPolicies[key] === policy && isSessionAllowedInCurrentMode(key) : isCurrentSession(key, existing);
            if (!validNow) {
                if (isAuxSlot)
                    dropAuxSlot();
                else
                    retireSession(key);
            }
            else {
                const applied = await ensureChatModel(existing, key);
                if (applied === 'not-found') {
                    log(`会话 ${key}(${cleanSlot}) 在推理引擎侧已不存在，退役本地映射并在本次调用中重建`);
                    if (isAuxSlot)
                        dropAuxSlot();
                    else
                        retireSession(key);
                }
                else {
                    const stillValid = isAuxSlot
                        ? state.sessionSlots?.[key]?.[cleanSlot] === existing && isSessionAllowedInCurrentMode(key)
                        : isCurrentSession(key, existing);
                    if (epoch !== getSessionEpoch() || !stillValid)
                        throw new Error('会话创建期间已重置或权限已变化');
                    return existing;
                }
            }
        }
        if (sessionPromises.has(promiseKey))
            return sessionPromises.get(promiseKey);
        const promise = provisionSession(input, context, ensureChatModel);
        sessionPromises.set(promiseKey, promise);
        try {
            return await promise;
        }
        finally {
            if (sessionPromises.get(promiseKey) === promise)
                sessionPromises.delete(promiseKey);
        }
    }
    return { ensureSession, ensureChatModel };
}
