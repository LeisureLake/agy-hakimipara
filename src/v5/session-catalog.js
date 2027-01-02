import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { DEFAULT_AGY_MODEL, pickBestAvailableAgyModel } from '../agy-client.js';
import { isExternalChatBackendMode, maskExternalApiConfig, normalizeExternalApiConfig, } from '../external-chat-backend.js';
import { parsePlatformKey, validateRouteSessionTarget } from '../platform-key.js';
export const REASONING_EFFORT_OPTIONS = ['low', 'high', 'max'];
export const REASONING_EFFORT_DEFAULT = 'max';
export const REASONING_EFFORT_NONE = 'none';
export const AGY_DEFAULT_MODEL = DEFAULT_AGY_MODEL;
export const AGY_DEFAULT_EFFORT = 'low';
function createSessionKeys(ctx) {
    function normalizeSessionOverrideKey(rawKey, defaultKind = '') {
        const raw = String(rawKey ?? '').trim();
        if (!raw || raw === '*')
            return { ok: false, error: 'key 不能为空或通配符' };
        let candidate = raw;
        if (/^\d+$/.test(raw) && (defaultKind === 'group' || defaultKind === 'private')) {
            candidate = `${defaultKind}:${raw}`;
        }
        else if (/^(qq|wechat):(\d+)$/i.test(raw) && (defaultKind === 'group' || defaultKind === 'private')) {
            const m = /^(qq|wechat):(\d+)$/i.exec(raw);
            candidate = `${m[1].toLowerCase()}:${defaultKind}:${m[2]}`;
        }
        const parsed = parsePlatformKey(candidate);
        if (!parsed) {
            return {
                ok: false,
                error: 'key 格式应为 qq:group:<id> / qq:private:<id> / wechat:group:<id> / wechat:private:<id>',
            };
        }
        let canonical = parsed.key;
        if (!parsed.explicit) {
            const validated = validateRouteSessionTarget(parsed.key, undefined, ctx);
            if (validated.ok && validated.key) {
                canonical = validated.key;
            }
            else {
                const ck = typeof ctx.canonicalV2Key === 'function' ? String(ctx.canonicalV2Key(parsed.key) || '').trim() : '';
                if (/^(?:qq|wechat):(?:group|private):\d+$/i.test(ck)) {
                    canonical = ck;
                }
                else if (typeof ctx.resolveSessionPlatform !== 'function') {
                    canonical = `qq:${parsed.bareKey}`;
                }
                else {
                    const res = ctx.resolveSessionPlatform(parsed.key);
                    if (res?.status === 'ambiguous') {
                        return {
                            ok: false,
                            error: (!validated.ok && validated.error) || '跨平台 ID 撞号，请指定 qq:/wechat: 前缀',
                        };
                    }
                    canonical = res?.ok && res?.key ? res.key : `qq:${parsed.bareKey}`;
                }
            }
        }
        const finalParsed = parsePlatformKey(canonical) || parsed;
        return { ok: true, key: canonical, bareKey: finalParsed.bareKey, parsed: finalParsed };
    }
    function findSessionModelOverride(overridesMap, key) {
        if (!overridesMap || typeof overridesMap !== 'object')
            return null;
        const norm = normalizeSessionOverrideKey(key);
        const candidates = [];
        const pushCand = (v) => {
            const s = String(v || '').trim();
            if (s && !candidates.includes(s))
                candidates.push(s);
        };
        pushCand(key);
        if (norm.ok) {
            pushCand(norm.key);
            if (norm.parsed?.platform === 'qq')
                pushCand(norm.bareKey);
        }
        for (const c of candidates) {
            const entry = overridesMap[c];
            if (entry && typeof entry === 'object' && typeof entry.model === 'string' && entry.model.trim()) {
                return {
                    model: entry.model.trim(),
                    effort: typeof entry.effort === 'string' ? entry.effort.trim().toLowerCase() : '',
                };
            }
        }
        return null;
    }
    function findLiveSessionIdForKey(key) {
        const sessions = ctx.state?.sessions;
        if (!sessions || typeof sessions !== 'object')
            return '';
        const norm = normalizeSessionOverrideKey(key);
        const candidates = [String(key || '').trim()];
        if (norm.ok) {
            candidates.push(norm.key);
            if (norm.parsed?.platform === 'qq')
                candidates.push(norm.bareKey);
        }
        for (const c of candidates) {
            if (c && typeof sessions[c] === 'string' && sessions[c])
                return sessions[c];
        }
        return '';
    }
    function collectOverriddenSessionIds() {
        const out = new Set();
        const overrides = ctx.cfg?.agy?.sessionModelOverrides;
        const sessions = ctx.state?.sessions;
        if (!overrides || typeof overrides !== 'object' || !sessions || typeof sessions !== 'object')
            return out;
        for (const [sessKey, sid] of Object.entries(sessions)) {
            if (typeof sid !== 'string' || !sid)
                continue;
            if (findSessionModelOverride(overrides, sessKey))
                out.add(sid);
        }
        return out;
    }
    return {
        normalizeSessionOverrideKey,
        findSessionModelOverride,
        collectOverriddenSessionIds,
        findLiveSessionIdForKey,
    };
}
export function createModelState(ctx) {
    const keys = createSessionKeys(ctx);
    const { normalizeSessionOverrideKey, findSessionModelOverride } = keys;
    async function collectConnectedChatTargets(globalModel, globalEffort) {
        const cfgNow = ctx.cfg;
        const stateNow = ctx.state;
        const overrides = (cfgNow.agy?.backendMode === 'codex-cli'
          ? cfgNow.agy.codex?.sessionModelOverrides : cfgNow.agy?.sessionModelOverrides) || {};
        let contacts = ctx.memContactsCache || { friendMap: new Map(), groupMap: new Map() };
        try {
            ctx.seedContactsCacheFromDisk?.();
            const waitContactsMs = Array.isArray(ctx.memContactsCache?.groups) && ctx.memContactsCache.groups.length > 0 ? 600 : 1800;
            contacts = await Promise.race([
                ctx.getMemContactsCached(),
                new Promise((resolve) => setTimeout(() => resolve(ctx.memContactsCache || contacts), waitContactsMs)),
            ]);
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:collectConnectedChatTargets.seedContactsCacheFromDisk', cause);
        }
        const targetsMap = new Map();
        const pushTarget = (raw, defaultKind = '') => {
            const norm = normalizeSessionOverrideKey(raw, defaultKind);
            if (!norm.ok)
                return;
            if (!targetsMap.has(norm.key)) {
                targetsMap.set(norm.key, norm);
            }
        };
        for (const g of Array.isArray(cfgNow.allow?.groups) ? cfgNow.allow.groups : []) {
            pushTarget(g, 'group');
        }
        for (const p of Array.isArray(cfgNow.allow?.private) ? cfgNow.allow.private : []) {
            pushTarget(p, 'private');
        }
        if (cfgNow.ownerQQ) {
            pushTarget(String(cfgNow.ownerQQ), 'private');
        }
        for (const sk of Object.keys(stateNow.sessions || {})) {
            pushTarget(sk);
        }
        if (ctx.socialV2?.conversations instanceof Map) {
            for (const ck of ctx.socialV2.conversations.keys()) {
                pushTarget(ck);
            }
        }
        for (const ok of Object.keys(overrides)) {
            pushTarget(ok);
        }
        try {
            const missingGids = [];
            for (const norm of targetsMap.values()) {
                if (norm.parsed?.kind === 'group' && (!norm.parsed.explicit || norm.parsed.platform === 'qq')) {
                    missingGids.push(norm.parsed.id);
                }
            }
            if (missingGids.length > 0 && typeof ctx.ensureMissingGroupNames === 'function') {
                await Promise.race([
                    ctx.ensureMissingGroupNames(missingGids),
                    new Promise((resolve) => setTimeout(resolve, 1500)),
                ]);
            }
        }
        catch (cause) {
            fallbackChannel.publish('routes.sessions-and-live:fallback:collectConnectedChatTargets.values', cause);
        }
        const overviewCacheRef = { profiles: null };
        const ownerStr = String(cfgNow.ownerQQ ?? '').trim();
        const list = [];
        for (const norm of targetsMap.values()) {
            const { key, parsed } = norm;
            const meta = typeof ctx.resolveSessionDisplayMeta === 'function'
                ? ctx.resolveSessionDisplayMeta(key, contacts, overviewCacheRef) || {}
                : {};
            const ov = findSessionModelOverride(overrides, key);
            const isOwner = parsed.kind === 'private' && Boolean(ownerStr) && parsed.id === ownerStr;
            list.push({
                key,
                kind: parsed.kind,
                platform: parsed.platform || 'qq',
                rawId: parsed.id,
                displayName: String(meta.displayName || '').trim(),
                owner: isOwner,
                override: ov,
                effectiveModel: ov?.model || globalModel,
                effectiveEffort: ov?.effort || globalEffort,
            });
        }
        list.sort((a, b) => {
            if (a.kind !== b.kind)
                return a.kind === 'group' ? -1 : 1;
            if (a.owner !== b.owner)
                return a.owner ? -1 : 1;
            const aOv = a.override ? 0 : 1;
            const bOv = b.override ? 0 : 1;
            if (aOv !== bOv)
                return aOv - bOv;
            const aName = a.displayName || a.rawId;
            const bName = b.displayName || b.rawId;
            return aName.localeCompare(bName, 'zh-CN');
        });
        return list;
    }
    return {
        ...keys,
        collectConnectedChatTargets,
        modelCatalogErrorLogged: new Set(),
        catalog: { inFlight: null },
    };
}
export async function getEngineModel(request) {
    const { url, isAgyBackend } = request;
    const forceRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
    if (isAgyBackend) {
        return getAgyModel(request, forceRefresh);
    }
    return getDshModel(request);
}
async function readModelCatalog({ api, modelCatalogErrorLogged, log }, force, externalMode) {
    let models = [];
    let catalogSource = externalMode ? `${externalMode}-curated` : 'fallback';
    let catalogProbed = false;
    try {
        const fetched = await api.fetchAvailableModels({ force });
        if (Array.isArray(fetched?.models))
            models = fetched.models;
        if (typeof fetched?.source === 'string' && fetched.source)
            catalogSource = fetched.source;
        catalogProbed = fetched?.probed === true || catalogSource === 'agy-cli';
    }
    catch (failure) {
        const error = failure;
        const reason = String(error?.message ?? error);
        if (!modelCatalogErrorLogged.has(reason)) {
            modelCatalogErrorLogged.add(reason);
            log(`读取${externalMode ? '外部 API' : ' AGY CLI'} 模型列表失败：${reason}`);
        }
    }
    return { models, catalogSource, catalogProbed };
}
function sameModel(config, model, effort) {
    return String(config.agy?.model || config.dsh?.model || model) === model &&
        String(config.agy?.effort || config.dsh?.reasoningEffort || effort) === effort;
}
async function getAgyModel(request, forceRefresh) {
    const { api, cfg, log, collectConnectedChatTargets, sendJson, ROOT, readConfigObject, atomicWriteJson, ctx, } = request;
    const activeBackendMode = String(api.backendMode || cfg.agy?.backendMode || 'auto');
    const extMasked = api.getExternalApiConfig?.({ maskSecret: true }) || maskExternalApiConfig(cfg.agy?.externalApi);
    const liveSnap = api.getLiveStatus?.() || {};
    if (activeBackendMode === 'codex-cli') {
      const { models } = await api.fetchAvailableModels({ force: forceRefresh });
      const { model, effort, sessionModelOverrides } = api.codex;
      const selected = models.find(m => m.id === model);
      sendJson({
        backend: cfg.backend, backendMode: activeBackendMode, provider: activeBackendMode,
        model, reasoningEffort: effort, models, options: selected?.efforts || [effort], codex: api.getLiveStatus().codex,
        labels: {}, default: selected?.defaultEffort || effort, providerDefault: selected?.defaultEffort || effort,
        catalogSource: 'codex-cli', quotaFallbackActive: false, globalSideEffect: false,
        sessionModelOverrides, sessionTargets: await collectConnectedChatTargets(model, effort),
      });
      return true;
    }
    if (isExternalChatBackendMode(activeBackendMode)) {
        const extFull = api.getExternalApiConfig?.({ maskSecret: false }) || normalizeExternalApiConfig(cfg.agy?.externalApi);
        const provider = activeBackendMode;
        const model = activeBackendMode === 'gemini-api' ? extFull.geminiModel : extFull.openaiModel;
        const reasoningEffort = REASONING_EFFORT_NONE;
        const { models, catalogSource } = await readModelCatalog(request, forceRefresh, activeBackendMode);
        const sessionTargets = await collectConnectedChatTargets(model, reasoningEffort);
        sendJson({
            backend: cfg.backend,
            backendMode: activeBackendMode,
            provider,
            model,
            agyModel: String(cfg.agy?.model || AGY_DEFAULT_MODEL),
            reasoningEffort,
            models,
            options: [REASONING_EFFORT_NONE],
            labels: {},
            default: REASONING_EFFORT_NONE,
            providerDefault: REASONING_EFFORT_NONE,
            catalogSource,
            externalApi: extMasked,
            quotaFallbackActive: false,
            quotaFallbackBackend: '',
            globalSideEffect: false,
            sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
            sessionTargets,
        });
        return true;
    }
    const provider = 'antigravity';
    let model = String(cfg.agy?.model || AGY_DEFAULT_MODEL);
    let reasoningEffort = String(cfg.agy?.effort || AGY_DEFAULT_EFFORT);
    const initialEffort = reasoningEffort;
    const { models: available, catalogSource, catalogProbed } = await readModelCatalog(request, forceRefresh);
    const models = available.filter((m) => !/^gpt(?:-|_|$)|\bgpt-oss\b/i.test(String(m?.id || m || '').trim()));
    const isRetiredLegacyModel = /^gemini-3\.8-flash/i.test(model) ||
        /^gemini-4-argon-(?:low|medium|high)$/i.test(model) ||
        /^gpt(?:-|_|$)|\bgpt-oss\b/i.test(model);
    if (!sameModel(cfg, model, initialEffort)) {
        model = String(cfg.agy?.model || AGY_DEFAULT_MODEL);
        reasoningEffort = String(cfg.agy?.effort || AGY_DEFAULT_EFFORT);
    }
    else if (models.length > 0 && (catalogProbed || isRetiredLegacyModel)) {
        const adaptedModel = pickBestAvailableAgyModel(model, models);
        if (adaptedModel && adaptedModel !== model) {
            const oldModel = model;
            model = adaptedModel;
            const effTail = adaptedModel.match(/-(low|medium|high|xhigh|max)$/i);
            if (effTail)
                reasoningEffort = effTail[1].toLowerCase();
            cfg.agy = { ...(cfg.agy ?? {}), model, effort: reasoningEffort };
            cfg.dsh = { ...(cfg.dsh ?? {}), model, reasoningEffort };
            api.setDefaultModel?.({ model, effort: reasoningEffort });
            try {
                const configFile = path.join(ROOT, 'config.json');
                const file = readConfigObject(configFile);
                if (sameModel(file, oldModel, initialEffort)) {
                    file.agy = { ...(file.agy ?? {}), model, effort: reasoningEffort };
                    file.dsh = { ...(file.dsh ?? {}), model, reasoningEffort };
                    atomicWriteJson(configFile, file);
                }
            }
            catch (cause) {
                fallbackChannel.publish('routes.sessions-and-live:write:handleSessionsAndLiveRoutes.atomicWriteJson', cause);
            }
            log(`模型自适应：原配置模型 "${oldModel}" 不在当前账号可用列表中，已自动切换为 "${model}"`);
        }
    }
    const options = [...new Set([...ctx.agyEffortOptions(), REASONING_EFFORT_NONE])];
    const sessionTargets = await collectConnectedChatTargets(model, reasoningEffort);
    sendJson({
        backend: cfg.backend,
        backendMode: activeBackendMode,
        provider,
        model,
        reasoningEffort,
        models,
        options,
        labels: {
            low: { name: '低 (low)', description: '快速响应' },
            medium: { name: '中 (medium)', description: '均衡推理（默认）' },
            high: { name: '高 (high)', description: '深度思考' },
            xhigh: { name: '极高 (xhigh)', description: '超深推理' },
            max: { name: '最大 (max)', description: '最大思考预算' },
        },
        default: AGY_DEFAULT_EFFORT,
        providerDefault: AGY_DEFAULT_EFFORT,
        catalogSource,
        externalApi: extMasked,
        quotaFallbackActive: Boolean(liveSnap.quotaFallbackActive),
        quotaFallbackBackend: liveSnap.quotaFallbackBackend || '',
        globalSideEffect: false,
        sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
        sessionTargets,
    });
    return true;
}
async function getDshModel(request) {
    const { cfg, withTimeout, ctx, unwrap, modelCatalogErrorLogged, log, collectConnectedChatTargets, sendJson, } = request;
    const provider = String(cfg.dsh?.provider || 'deepseek-official');
    const model = String(cfg.dsh?.model || 'deepseek-flash');
    let options = REASONING_EFFORT_OPTIONS.slice();
    let labels = {};
    let providerDefault = null;
    let catalogSource = 'fallback';
    let models = [];
    try {
        if (!request.catalog.inFlight) {
            request.catalog.inFlight = withTimeout(ctx.fetchModelCatalog(), 3000, 'session/modelCatalog').finally(() => {
                request.catalog.inFlight = null;
            });
        }
        const catalog = unwrap(await request.catalog.inFlight, 'session.modelCatalog');
        for (const g of catalog?.groups ?? []) {
            const groupLabel = String(g?.name || g?.id || 'DSH');
            for (const m of g?.models ?? []) {
                if (m?.id)
                    models.push({ id: String(m.id), name: String(m.name || m.id), group: groupLabel });
            }
        }
        const group = (catalog?.groups ?? []).find((g) => g?.id === provider);
        const entry = (group?.models ?? []).find((m) => m?.id === model);
        const efforts = entry?.reasoning?.efforts;
        if (entry && (entry.reasoning === undefined || Array.isArray(efforts))) {
            const valid = (efforts ?? []).filter((e) => typeof e?.id === 'string' && e.id.length > 0);
            options = valid.map((e) => e.id);
            labels = Object.fromEntries(valid.map((e) => [e.id, { name: e.name ?? '', description: e.description ?? '' }]));
            providerDefault = entry.reasoning?.defaultEffort ?? null;
            catalogSource = 'dsh';
        }
    }
    catch (failure) {
        const error = failure;
        const reason = String(error?.message ?? error);
        if (!modelCatalogErrorLogged.has(reason)) {
            modelCatalogErrorLogged.add(reason);
            log(`读取 DSH 模型能力失败，思考强度暂用内置清单：${reason}`);
        }
    }
    options = [...new Set([...options, REASONING_EFFORT_NONE])];
    const dshEffort = String(cfg.dsh?.reasoningEffort || REASONING_EFFORT_DEFAULT);
    const sessionTargets = await collectConnectedChatTargets(model, dshEffort);
    sendJson({
        backend: cfg.backend,
        provider,
        model,
        reasoningEffort: dshEffort,
        models,
        options,
        labels,
        default: REASONING_EFFORT_DEFAULT,
        providerDefault,
        catalogSource,
        globalSideEffect: true,
        sessionModelOverrides: cfg.agy?.sessionModelOverrides || {},
        sessionTargets,
    });
    return true;
}
