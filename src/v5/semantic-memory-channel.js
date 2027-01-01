export const memoryDefaults = Object.freeze({
    autoPromoteGlobalKnowledge: false,
    memoryModelBackend: 'inherit', memoryAntigravityModel: '', memoryOpenaiBaseUrl: '',
    memoryOpenaiApiKey: '', memoryOpenaiModel: '', memoryModelFallbackToDefault: true,
    autoMemberConsolidateEnabled: false, autoMemberConsolidateMaxMembers: 5, autoMemberConsolidateMinPending: 5,
});
function channelBase(value) {
    const base = String(value ?? '').trim().replace(/\/+$/, '');
    if (base.length > 300 || !/^https?:\/\/[^/?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(base) || !URL.canParse(base))
        return '';
    const u = new URL(base);
    return u.username || u.password ? '' : base;
}
function capped(value, limit) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(limit, Math.max(1, Math.round(n))) : 5;
}
function memoryCredentials(src, prev, primary) {
    const address = String(src.memoryOpenaiBaseUrl ?? prev.memoryOpenaiBaseUrl ?? '').trim();
    const base = channelBase(address);
    const old = channelBase(prev.memoryOpenaiBaseUrl || prev.openaiBaseUrl);
    const changed = (base || channelBase(primary)) !== old;
    const provided = String(src.memoryOpenaiApiKey || '').trim();
    const invalid = !!address && !base;
    const key = invalid || src.clearMemoryOpenaiApiKey === true ? '' : provided || (changed ? '' : prev.memoryOpenaiApiKey || '');
    return { invalid, base, key };
}
export function normalizeMemoryOptions(src, prev, primary) {
    const backend = src.memoryModelBackend ?? prev.memoryModelBackend;
    const { invalid, base, key } = memoryCredentials(src, prev, primary);
    return {
        autoPromoteGlobalKnowledge: (src.autoPromoteGlobalKnowledge === undefined ? prev : src).autoPromoteGlobalKnowledge === true,
        memoryModelBackend: backend === 'antigravity' || backend === 'openai-compatible' ? backend : 'inherit',
        memoryAntigravityModel: String(src.memoryAntigravityModel ?? prev.memoryAntigravityModel ?? '').trim().slice(0, 80),
        memoryOpenaiBaseUrl: base, memoryOpenaiApiKey: key.slice(0, 240),
        memoryOpenaiModel: invalid ? '' : String(src.memoryOpenaiModel ?? prev.memoryOpenaiModel ?? '').trim().slice(0, 100),
        memoryModelFallbackToDefault: (src.memoryModelFallbackToDefault ?? prev.memoryModelFallbackToDefault) !== false,
        autoMemberConsolidateEnabled: (src.autoMemberConsolidateEnabled ?? prev.autoMemberConsolidateEnabled) === true,
        autoMemberConsolidateMaxMembers: capped(src.autoMemberConsolidateMaxMembers ?? prev.autoMemberConsolidateMaxMembers, 30),
        autoMemberConsolidateMinPending: capped(src.autoMemberConsolidateMinPending ?? prev.autoMemberConsolidateMinPending, 50),
    };
}
export function memoryChannelError(cfg, input) {
    if (String(input?.memoryOpenaiBaseUrl ?? '').trim() && !channelBase(input?.memoryOpenaiBaseUrl))
        return '记忆模型地址格式错误';
    if (cfg.memoryModelBackend === 'antigravity' && !cfg.memoryAntigravityModel)
        return '请填写记忆专用 AGY 模型';
    const base = channelBase(cfg.memoryOpenaiBaseUrl || cfg.openaiBaseUrl);
    if (cfg.memoryModelBackend === 'openai-compatible' && (!base || !cfg.memoryOpenaiModel))
        return '请填写记忆专用模型和有效的 API 地址';
    return remoteChannelError(base, cfg);
}
function remoteChannelError(base, cfg) {
    if (base) {
        const u = new URL(base);
        if (u.protocol === 'http:' && !/^(localhost\.?|127(?:\.\d+){3}|\[::1\])$/.test(u.hostname) &&
            (cfg.memoryOpenaiBaseUrl || cfg.memoryModelBackend === 'openai-compatible'))
            return '记忆专用远端服务必须使用 HTTPS';
    }
    return '';
}
export function memoryReady(cfg) {
    if (cfg.memoryModelBackend === 'antigravity')
        return !!cfg.memoryAntigravityModel;
    if (cfg.memoryModelBackend === 'openai-compatible')
        return !!(cfg.memoryOpenaiModel && (cfg.memoryOpenaiBaseUrl || cfg.openaiBaseUrl));
    return !!cfg.enabled && (cfg.backend !== 'openai-compatible' || !!cfg.openaiBaseUrl);
}
export function memoryPatch(cfg) {
    const error = memoryChannelError(cfg);
    if (error)
        throw Error(error);
    if (cfg.memoryModelBackend === 'antigravity')
        return { backend: 'antigravity', antigravityModel: cfg.memoryAntigravityModel };
    const base = cfg.memoryOpenaiBaseUrl || cfg.openaiBaseUrl;
    const key = cfg.memoryOpenaiApiKey || (base === cfg.openaiBaseUrl ? cfg.openaiApiKey : '');
    return { backend: 'openai-compatible', openaiBaseUrl: base, openaiChatModel: cfg.memoryOpenaiModel,
        openaiApiKey: key, clearOpenaiApiKey: !key, openaiFallbacks: [] };
}
export function createMemoryChat(read, chat, log, trace) {
    return async (options = {}) => {
        const saved = read();
        const inherited = saved.memoryModelBackend === 'inherit';
        const start = performance.now();
        const backend = saved.memoryModelBackend;
        let fallback = false, ok = false;
        try {
            const data = await chat(inherited ? options : { ...options, taskKind: 'memory_override', configOverride: memoryPatch(saved) });
            ok = true;
            return data;
        }
        catch (error) {
            if (inherited)
                throw error;
            const live = read();
            if (!saved.memoryModelFallbackToDefault || !live.memoryModelFallbackToDefault ||
                Object.keys(saved).some(key => key !== 'openaiFallbacks' && saved[key] !== live[key])) {
                throw Error('记忆模型请求失败或授权已变更，未使用默认通道');
            }
            fallback = true;
            log('[semantic-aux] 记忆整理回退默认通道 fallbackFrom=' + backend);
            const data = await chat(options);
            ok = true;
            return data;
        }
        finally {
            trace?.({ taskKind: options.taskKind || 'memory', backend: fallback || inherited ? saved.backend : backend,
                ...(fallback ? { fallbackFrom: 'dedicated' } : {}), ok, latencyMs: Math.round(performance.now() - start) });
        }
    };
}
