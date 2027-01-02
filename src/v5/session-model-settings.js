import { saveCodexSettings } from './agy-settings.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { isExternalChatBackendMode, maskExternalApiConfig, normalizeExternalApiConfig, } from '../external-chat-backend.js';
import { REASONING_EFFORT_DEFAULT, REASONING_EFFORT_NONE, AGY_DEFAULT_MODEL, AGY_DEFAULT_EFFORT, } from './session-catalog.js';
export async function postEngineModel({ req, readBody, sendJson, isAgyBackend, api, cfg, ROOT, readConfigObject, atomicWriteJson, ctx, log, collectOverriddenSessionIds, }) {
    const body = await readBody();
    const hasModel = body.model !== undefined;
    const rawEffort = body.reasoningEffort !== undefined ? body.reasoningEffort : body.effort;
    const hasEffort = rawEffort !== undefined;
    if (!hasModel && !hasEffort) {
        sendJson({ ok: false, error: '请至少提供 model 或 reasoningEffort 之一' }, 400);
        return true;
    }
    const activeBackendMode = isAgyBackend ? String(api.backendMode || cfg.agy?.backendMode || 'auto') : '';
    if (activeBackendMode === 'codex-cli') return saveCodexSettings(ctx, req, sendJson, { model: body.model, effort: rawEffort });
    if (isAgyBackend && isExternalChatBackendMode(activeBackendMode)) {
        const prevExt = api.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi);
        let extModel = activeBackendMode === 'gemini-api' ? prevExt.geminiModel : prevExt.openaiModel;
        if (hasModel) {
            const m = String(body.model ?? '').trim();
            if (!m || m.length > 160 || /\p{Cc}/u.test(m)) {
                sendJson({ ok: false, error: 'model 不能为空、过长或包含控制字符' }, 400);
                return true;
            }
            extModel = activeBackendMode === 'gemini-api' ? m.replace(/^models\//i, '') : m;
        }
        const nextExt = normalizeExternalApiConfig(activeBackendMode === 'gemini-api' ? { geminiModel: extModel } : { openaiModel: extModel }, prevExt);
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        file.agy = { ...(file.agy ?? {}), externalApi: nextExt };
        file.dsh = { ...(file.dsh ?? {}), provider: activeBackendMode, model: extModel };
        atomicWriteJson(configFile, file);
        cfg.agy = { ...(cfg.agy ?? {}), externalApi: nextExt };
        cfg.dsh = { ...(cfg.dsh ?? {}), provider: activeBackendMode, model: extModel };
        api.setExternalApiConfig?.(nextExt, { replace: true });
        ctx.modelSelectionEpoch += 1;
        log(`控制台：外部推理模型已更新（backendMode=${activeBackendMode}, model=${extModel}，对已有会话于下一轮生效）`);
        sendJson({
            ok: true,
            backend: cfg.backend,
            backendMode: activeBackendMode,
            provider: activeBackendMode,
            model: extModel,
            reasoningEffort: REASONING_EFFORT_NONE,
            rotatedSessions: 0,
            externalApi: maskExternalApiConfig(nextExt),
            sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
        });
        return true;
    }
    const applyModelSelection = () => {
        let nextModel = String((isAgyBackend ? cfg.agy?.model : cfg.dsh?.model) || cfg.dsh?.model || AGY_DEFAULT_MODEL);
        if (hasModel) {
            const m = String(body.model ?? '').trim();
            if (!m || m.length > 160 || /\p{Cc}/u.test(m)) {
                sendJson({ ok: false, error: 'model 不能为空、过长或包含控制字符' }, 400);
                return true;
            }
            nextModel = m;
        }
        let nextEffort = String((isAgyBackend ? cfg.agy?.effort : cfg.dsh?.reasoningEffort) ||
            (isAgyBackend ? AGY_DEFAULT_EFFORT : REASONING_EFFORT_DEFAULT));
        if (hasEffort) {
            try {
                nextEffort = ctx.normalizeReasoningEffort(rawEffort);
            }
            catch (failure) {
                const error = failure;
                sendJson({ ok: false, error: error?.message ?? '思考强度无效' }, 400);
                return true;
            }
            if (isAgyBackend) {
                const allowedEfforts = [...ctx.agyEffortOptions(), REASONING_EFFORT_NONE];
                if (!allowedEfforts.includes(nextEffort)) {
                    sendJson({ ok: false, error: `AGY CLI 思考强度必须是 ${allowedEfforts.join(' / ')}` }, 400);
                    return true;
                }
            }
        }
        const configFile = path.join(ROOT, 'config.json');
        const file = readConfigObject(configFile);
        const nextProvider = isAgyBackend
            ? 'antigravity'
            : String(cfg.dsh?.provider || file.dsh?.provider || 'deepseek-official');
        file.dsh = {
            ...(file.dsh ?? {}),
            provider: nextProvider,
            model: nextModel,
            reasoningEffort: nextEffort,
        };
        if (isAgyBackend) {
            file.agy = { ...(file.agy ?? {}), model: nextModel, effort: nextEffort };
        }
        atomicWriteJson(configFile, file);
        cfg.dsh = {
            ...(cfg.dsh ?? {}),
            provider: nextProvider,
            model: nextModel,
            reasoningEffort: nextEffort,
        };
        let rotatedSessions = 0;
        const skipSessionIds = collectOverriddenSessionIds();
        if (isAgyBackend) {
            cfg.agy = { ...(cfg.agy ?? {}), model: nextModel, effort: nextEffort };
            if (typeof api.setDefaultModel === 'function') {
                const modelRes = api.setDefaultModel({ model: nextModel, effort: nextEffort, skipSessionIds });
                rotatedSessions = Number(modelRes?.rotatedCount) || 0;
            }
        }
        ctx.modelSelectionEpoch += 1;
        log(`控制台：模型配置已更新（backend=${cfg.backend}, model=${nextModel}, reasoningEffort=${nextEffort}${rotatedSessions > 0 ? `, 已自动解绑 ${rotatedSessions} 个旧模型会话将在下轮新建` : '，对已有会话于下一轮生效'}）`);
        sendJson({
            ok: true,
            backend: cfg.backend,
            provider: nextProvider,
            model: nextModel,
            reasoningEffort: nextEffort,
            rotatedSessions,
            sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
        });
        return true;
    };
    return applyModelSelection();
}
export async function postEngineEffort({ req, readBody, ctx, sendJson, isAgyBackend, ROOT, readConfigObject, atomicWriteJson, cfg, collectOverriddenSessionIds, api, log, }) {
    const body = await readBody();
    if (api.backendMode === 'codex-cli') return saveCodexSettings(ctx, req, sendJson, { effort: body.reasoningEffort });
    let effort;
    try {
        effort = ctx.normalizeReasoningEffort(body.reasoningEffort);
    }
    catch (failure) {
        const error = failure;
        sendJson({ ok: false, error: error?.message ?? '思考强度无效' }, 400);
        return true;
    }
    if (isAgyBackend) {
        const allowedEfforts = [...ctx.agyEffortOptions(), REASONING_EFFORT_NONE];
        if (!allowedEfforts.includes(effort)) {
            sendJson({ ok: false, error: `AGY CLI 思考强度必须是 ${allowedEfforts.join(' / ')}` }, 400);
            return true;
        }
    }
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    file.dsh = { ...(file.dsh ?? {}), reasoningEffort: effort };
    if (isAgyBackend) {
        file.agy = { ...(file.agy ?? {}), effort };
    }
    atomicWriteJson(configFile, file);
    cfg.dsh = { ...(cfg.dsh ?? {}), reasoningEffort: effort };
    const skipSessionIds = collectOverriddenSessionIds();
    if (isAgyBackend) {
        cfg.agy = { ...(cfg.agy ?? {}), effort };
        if (typeof api.setDefaultModel === 'function') {
            api.setDefaultModel({ effort, skipSessionIds });
        }
    }
    ctx.modelSelectionEpoch += 1;
    log(`控制台：${isAgyBackend ? 'AGY CLI' : 'DSH'} 思考强度已设为 ${effort}（对已有会话于下一条消息生效）`);
    sendJson({
        ok: true,
        reasoningEffort: effort,
        sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
    });
    return true;
}
function sessionDefaults({ api, cfg, isAgyBackend }) {
    const activeModeForSession = isAgyBackend ? String(api.backendMode || cfg.agy?.backendMode || 'auto') : '';
    const extActiveForSession = isAgyBackend && isExternalChatBackendMode(activeModeForSession);
    const extFullForSession = extActiveForSession
        ? api.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi)
        : null;
    const globalModel = extActiveForSession
        ? activeModeForSession === 'gemini-api'
            ? extFullForSession.geminiModel
            : extFullForSession.openaiModel
        : String((isAgyBackend ? cfg.agy?.model : cfg.dsh?.model) || cfg.dsh?.model || AGY_DEFAULT_MODEL);
    const globalEffort = extActiveForSession
        ? REASONING_EFFORT_NONE
        : String((isAgyBackend ? cfg.agy?.effort : cfg.dsh?.reasoningEffort) ||
            (isAgyBackend ? AGY_DEFAULT_EFFORT : REASONING_EFFORT_DEFAULT));
    const provider = extActiveForSession
        ? activeModeForSession
        : isAgyBackend
            ? 'antigravity'
            : String(cfg.dsh?.provider || 'deepseek-official');
    return { globalModel, globalEffort, provider };
}
export async function saveSessionModel(request) {
    const { req, sendJson, readBody, normalizeSessionOverrideKey, isAgyBackend, api, cfg, ROOT, readConfigObject, atomicWriteJson, findLiveSessionIdForKey, ctx, log, } = request;
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const norm = normalizeSessionOverrideKey(body?.key);
    if (!norm.ok) {
        sendJson({ ok: false, error: norm.error || '会话 key 无效' }, 400);
        return true;
    }
    const canonicalKey = norm.key;
    const bareKey = norm.bareKey;
    const inherit = body?.inherit === true || !String(body?.model ?? '').trim();
    if (isAgyBackend && (api.backendMode || cfg.agy?.backendMode) === 'codex-cli') {
      return saveCodexSettings(ctx, req, sendJson, {
        model: body.model, effort: body.reasoningEffort ?? body.effort,
      }, { key: canonicalKey, bareKey, inherit });
    }
    const { globalModel, globalEffort, provider } = sessionDefaults(request);
    const configFile = path.join(ROOT, 'config.json');
    const file = readConfigObject(configFile);
    if (!file.agy || typeof file.agy !== 'object' || Array.isArray(file.agy))
        file.agy = {};
    if (!file.agy.sessionModelOverrides ||
        typeof file.agy.sessionModelOverrides !== 'object' ||
        Array.isArray(file.agy.sessionModelOverrides)) {
        file.agy.sessionModelOverrides = {};
    }
    if (!cfg.agy || typeof cfg.agy !== 'object')
        cfg.agy = {};
    if (!cfg.agy.sessionModelOverrides || typeof cfg.agy.sessionModelOverrides !== 'object') {
        cfg.agy.sessionModelOverrides = {};
    }
    const persisted = file.agy.sessionModelOverrides;
    const active = cfg.agy.sessionModelOverrides;
    const removeLegacyOverride = () => {
        if (bareKey && bareKey !== canonicalKey) {
            delete persisted[bareKey];
            delete active[bareKey];
        }
    };
    if (inherit) {
        delete persisted[canonicalKey];
        delete active[canonicalKey];
        removeLegacyOverride();
        atomicWriteJson(configFile, file);
        const sessionId = findLiveSessionIdForKey(canonicalKey);
        if (sessionId) {
            ctx.modelAppliedSessions?.delete?.(sessionId);
            if (typeof api?.sessions?.selectModel === 'function') {
                try {
                    await api.sessions.selectModel({
                        sessionId,
                        provider,
                        model: globalModel,
                        ...(globalEffort && globalEffort !== REASONING_EFFORT_NONE
                            ? { reasoningEffort: globalEffort }
                            : { reasoningEffort: REASONING_EFFORT_NONE }),
                    });
                }
                catch (cause) {
                    fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.selectModel', cause);
                }
            }
        }
        log(`控制台：会话 ${canonicalKey} 已恢复跟随全局模型 (${globalModel}, effort=${globalEffort})`);
        sendJson({
            ok: true,
            key: canonicalKey,
            inherit: true,
            model: globalModel,
            reasoningEffort: globalEffort,
            sessionModelOverrides: cfg.agy.sessionModelOverrides,
        });
        return true;
    }
    const nextModel = String(body.model ?? '').trim();
    if (!nextModel || nextModel.length > 160 || /\p{Cc}/u.test(nextModel)) {
        sendJson({ ok: false, error: 'model 不能为空、过长或包含控制字符' }, 400);
        return true;
    }
    const rawEffort = body.reasoningEffort !== undefined ? body.reasoningEffort : body.effort;
    const tailMatch = nextModel.match(/-(low|medium|high|xhigh|max)$/i);
    let nextEffort = tailMatch ? tailMatch[1].toLowerCase() : globalEffort;
    if (rawEffort !== undefined) {
        try {
            nextEffort = ctx.normalizeReasoningEffort(rawEffort);
        }
        catch (failure) {
            const error = failure;
            sendJson({ ok: false, error: error?.message ?? '思考强度无效' }, 400);
            return true;
        }
        if (isAgyBackend) {
            const allowedEfforts = [...ctx.agyEffortOptions(), REASONING_EFFORT_NONE];
            if (!allowedEfforts.includes(nextEffort)) {
                sendJson({ ok: false, error: `AGY CLI 思考强度必须是 ${allowedEfforts.join(' / ')}` }, 400);
                return true;
            }
        }
    }
    const nextEntry = { model: nextModel, effort: nextEffort };
    removeLegacyOverride();
    persisted[canonicalKey] = nextEntry;
    active[canonicalKey] = { ...nextEntry };
    atomicWriteJson(configFile, file);
    const sessionId = findLiveSessionIdForKey(canonicalKey);
    if (sessionId) {
        ctx.modelAppliedSessions?.delete?.(sessionId);
        if (typeof api?.sessions?.selectModel === 'function') {
            try {
                await api.sessions.selectModel({
                    sessionId,
                    provider,
                    model: nextModel,
                    reasoningEffort: nextEffort,
                });
            }
            catch (cause) {
                fallbackChannel.publish('routes.sessions-and-live:fallback:handleSessionsAndLiveRoutes.selectModel', cause);
            }
        }
    }
    log(`控制台：会话 ${canonicalKey} 已独立设置模型（model=${nextModel}, reasoningEffort=${nextEffort}）`);
    sendJson({
        ok: true,
        key: canonicalKey,
        inherit: false,
        model: nextModel,
        reasoningEffort: nextEffort,
        sessionModelOverrides: cfg.agy.sessionModelOverrides,
    });
    return true;
}
