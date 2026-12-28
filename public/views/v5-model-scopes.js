function resolveChatTargetMetaInfo(targetOrKey) {
    const target = targetOrKey && typeof targetOrKey === 'object'
        ? targetOrKey
        : msSessionTargets.find((t) => t.key === targetOrKey) || null;
    const key = String(target?.key || targetOrKey || '').trim();
    const parsed = /^(qq|wechat):(group|private):(\d+)$/i.exec(key);
    const platform = target?.platform || (parsed ? parsed[1].toLowerCase() : 'qq');
    const kind = target?.kind || (parsed ? parsed[2].toLowerCase() : /group/i.test(key) ? 'group' : 'private');
    const rawId = target?.rawId || (parsed ? parsed[3] : key.replace(/^(?:qq|wechat):(?:group|private):/i, ''));
    let displayName = String(target?.displayName || '').trim();
    if (!displayName && typeof getLiveSessionDisplayName === 'function') {
        displayName = String(getLiveSessionDisplayName(key) || '').trim();
    }
    if (!displayName &&
        kind === 'group' &&
        typeof obLoadedGroupsMeta !== 'undefined' &&
        obLoadedGroupsMeta instanceof Map) {
        const gm = obLoadedGroupsMeta.get(`${platform}:${rawId}`) || obLoadedGroupsMeta.get(rawId);
        if (gm?.group_name)
            displayName = String(gm.group_name).trim();
    }
    if (!displayName &&
        kind === 'private' &&
        typeof obLoadedFriendsMeta !== 'undefined' &&
        obLoadedFriendsMeta instanceof Map) {
        const fm = obLoadedFriendsMeta.get(`${platform}:${rawId}`) || obLoadedFriendsMeta.get(rawId);
        if (fm)
            displayName = String(fm.remark || fm.nickname || '').trim();
    }
    return {
        key,
        platform,
        kind,
        rawId,
        owner: Boolean(target?.owner),
        displayName: displayName || (kind === 'group' ? `群 ${rawId}` : `好友 ${rawId}`),
        hasName: Boolean(displayName),
    };
}
function renderModelScopeSidebar() {
    const listEl = modelNode('msScopeTargetList');
    const countEl = modelNode('msScopeCount');
    if (!listEl)
        return;
    const mergedMap = new Map();
    for (const t of msSessionTargets) {
        if (t && t.key)
            mergedMap.set(t.key, t);
    }
    for (const ok of Object.keys(msSessionModelOverrides || {})) {
        if (!mergedMap.has(ok) && /^(?:(?:qq|wechat):)?(?:group|private):\d+$/i.test(ok)) {
            mergedMap.set(ok, { key: ok });
        }
    }
    const targets = [...mergedMap.values()];
    if (countEl)
        countEl.textContent = `${targets.length} 个聊天`;
    const globalParts = getModelDisplayParts(msGlobalModelState.model, msGlobalModelState.effort);
    const itemsHtml = [];
    itemsHtml.push(`<button type="button" class="ms-scope-item${!msSelectedScopeKey ? ' is-active' : ''}" data-ms-scope-key="" role="option" aria-selected="${!msSelectedScopeKey ? 'true' : 'false'}">` +
        `<div class="ms-scope-item-top"><span class="ms-scope-name"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>全局默认</span></div>` +
        `<div class="ms-scope-sub"><span class="ms-scope-meta">默认基线</span><span class="ms-scope-model" title="${esc(globalParts.summary)}">${esc(globalParts.shortSummary)}</span></div>` +
        `</button>`);
    if (!targets.length) {
        itemsHtml.push(`<div class="meta ms-scope-empty">暂无白名单群聊或私聊</div>`);
    }
    else {
        for (const t of targets) {
            const info = resolveChatTargetMetaInfo(t);
            const eff = getEffectiveModelForKey(info.key, t.override);
            const isActive = msSelectedScopeKey === info.key;
            const typeLabel = info.kind === 'group' ? '群聊' : info.owner ? '主人' : '私聊';
            const platPrefix = info.platform === 'wechat' ? '微信' : '';
            const scopeTypeShort = platPrefix ? `${platPrefix}${typeLabel}` : typeLabel;
            const scopeTypeFull = `${scopeTypeShort} · ${info.rawId}`;
            const badgeHtml = eff.isCustom
                ? '<span class="ms-scope-badge is-custom">独立</span>'
                : '<span class="ms-scope-badge is-follow">跟随</span>';
            itemsHtml.push(`<button type="button" class="ms-scope-item${isActive ? ' is-active' : ''}" data-ms-scope-key="${esc(info.key)}" role="option" aria-selected="${isActive ? 'true' : 'false'}">` +
                `<div class="ms-scope-item-top"><span class="ms-scope-name" title="${esc(info.displayName)} (${esc(scopeTypeFull)})">${esc(info.displayName)}</span>` +
                `${badgeHtml}</div>` +
                `<div class="ms-scope-sub"><span class="ms-scope-meta" title="${esc(scopeTypeFull)}">${esc(scopeTypeShort)}</span>${eff.isCustom ? `<span class="ms-scope-model" title="${esc(eff.summary)}">${esc(eff.shortSummary)}</span>` : ''}<span hidden aria-hidden="true"></span></div>` +
                `</button>`);
        }
    }
    listEl.innerHTML = itemsHtml.join('');
    listEl.querySelectorAll('[data-ms-scope-key]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const nextKey = String(btn.dataset.msScopeKey || '');
            selectModelStudioScope(nextKey, { animate: true });
        });
    });
}
function selectModelStudioScope(scopeKey, { animate = true } = {}) {
    const key = String(scopeKey || '').trim();
    msSelectedScopeKey = key;
    const scopeBadge = modelNode('msScopeActiveBadge');
    const resetBtn = modelNode('msScopeResetGlobal');
    const modelTextEl = modelNode('dshModelText');
    const effChipEl = modelNode('msActiveEffortChip');
    let activeModel = msGlobalModelState.model || '';
    let activeEffort = msGlobalModelState.effort || 'medium';
    if (key) {
        const info = resolveChatTargetMetaInfo(key);
        const eff = getEffectiveModelForKey(key);
        activeModel = eff.model || activeModel;
        activeEffort = eff.effort || activeEffort;
        if (scopeBadge) {
            const idText = info.kind === 'group' ? `群 ${info.rawId}` : `QQ ${info.rawId}`;
            scopeBadge.textContent = info.hasName ? info.displayName : idText;
            scopeBadge.title = `${idText} · ${eff.isCustom ? '已独立指定模型' : '当前跟随全局默认，修改后自动独立保存'}`;
            scopeBadge.className = `ms-scope-current-name${eff.isCustom ? ' is-custom' : ''}`;
            scopeBadge.hidden = false;
        }
        if (resetBtn)
            resetBtn.hidden = !eff.isCustom;
    }
    else {
        if (scopeBadge) {
            scopeBadge.textContent = '全局默认';
            scopeBadge.title = '未单独指定模型的会话都将使用此配置';
            scopeBadge.className = 'ms-scope-current-name';
            scopeBadge.hidden = false;
        }
        if (resetBtn)
            resetBtn.hidden = true;
    }
    const parts = getModelDisplayParts(activeModel, activeEffort);
    if (modelTextEl)
        modelTextEl.textContent = parts.cleanName || activeModel || '-';
    if (effChipEl) {
        effChipEl.textContent = isExternalEngineActive()
            ? getEffectiveEngineMode() === 'gemini-api'
                ? '直连：Gemini API'
                : '直连：OpenAI API'
            : `思考：${parts.effortTitle}`;
    }
    const sp = splitModelAndEffort(activeModel, activeModel);
    const hasMatchedBase = Boolean(sp.baseId && msFamilies.some((f) => f.baseId === sp.baseId));
    if (hasMatchedBase)
        msSelectedBaseId = sp.baseId;
    else if (!msSelectedBaseId && msFamilies[0]?.baseId)
        msSelectedBaseId = msFamilies[0].baseId;
    msSelectedEffort = parts.effort || 'medium';
    document.querySelectorAll('#msScopeTargetList [data-ms-scope-key]').forEach((el) => {
        const active = String(el.dataset.msScopeKey || '') === msSelectedScopeKey;
        el.classList.toggle('is-active', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    renderModelStudioUI({ reason: animate ? 'select-model' : 'init' });
}
function refreshModelScopeNamesOnly() {
    renderModelScopeSidebar();
    if (!msSelectedScopeKey)
        return;
    const scopeBadge = modelNode('msScopeActiveBadge');
    if (!scopeBadge)
        return;
    const info = resolveChatTargetMetaInfo(msSelectedScopeKey);
    const eff = getEffectiveModelForKey(msSelectedScopeKey);
    const idText = info.kind === 'group' ? `群 ${info.rawId}` : `QQ ${info.rawId}`;
    scopeBadge.textContent = info.hasName ? info.displayName : idText;
    scopeBadge.title = `${idText} · ${eff.isCustom ? '已独立指定模型' : '当前跟随全局默认，修改后自动独立保存'}`;
}
function syncAllModelViews({ refreshWake = true } = {}) {
    renderModelScopeSidebar();
    selectModelStudioScope(msSelectedScopeKey, { animate: false });
    if (refreshWake && typeof renderV2WakeMonitor === 'function') {
        void renderV2WakeMonitor();
    }
}
async function saveSessionModelOverride(key, { model = '', effort = '', inherit = false } = {}) {
    const payload = inherit ? { key, inherit: true } : { key, model, reasoningEffort: effort };
    const r = await api('/api/engine/session-model', 'POST', payload);
    if (!r || !r.ok) {
        throw new Error(r?.error || '保存单聊模型失败');
    }
    if (r.sessionModelOverrides && typeof r.sessionModelOverrides === 'object') {
        msSessionModelOverrides = r.sessionModelOverrides;
    }
    else {
        if (inherit)
            delete msSessionModelOverrides[key];
        else
            msSessionModelOverrides[key] = { model: r.model || model, effort: r.reasoningEffort || effort };
    }
    const target = msSessionTargets.find((t) => t.key === (r.key || key));
    if (target) {
        target.override = inherit ? null : { model: r.model || model, effort: r.reasoningEffort || effort };
        target.effectiveModel = r.model || msGlobalModelState.model;
        target.effectiveEffort = r.reasoningEffort || msGlobalModelState.effort;
    }
    syncAllModelViews({ refreshWake: true });
    return r;
}
modelNode('msScopeResetGlobal')?.addEventListener('click', async function () {
    if (!msSelectedScopeKey)
        return;
    const msg = modelNode('dshEffortMsg');
    this.disabled = true;
    if (msg) {
        msg.textContent = '正在恢复跟随全局…';
        msg.className = 'meta';
    }
    try {
        const info = resolveChatTargetMetaInfo(msSelectedScopeKey);
        await saveSessionModelOverride(msSelectedScopeKey, { inherit: true });
        if (msg) {
            msg.textContent = `✅ 「${info.displayName}」已恢复跟随全局默认模型`;
            msg.className = 'meta ok';
        }
        if (typeof showConsoleToast === 'function') {
            showConsoleToast(`已将 ${info.displayName} 恢复跟随全局默认`);
        }
        pulseElementClass(modelNode('dshModelText'), 'is-ms-chip-pulse', 600);
        pulseElementClass(modelNode('msActiveEffortChip'), 'is-ms-chip-pulse', 600);
    }
    catch (err) {
        if (msg) {
            msg.textContent = '❌ ' + (err?.message || err);
            msg.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
function populateDshModelSelect(models, currentModel, { stagger = false } = {}) {
    window.__msCatalogLoaded = true;
    msFamilies = buildModelFamilies(models, currentModel);
    const familyIds = new Set(msFamilies.map((f) => f.baseId));
    window.smhAgyCatalog =
        isExternalEngineActive() || !Array.isArray(models)
            ? []
            : models.filter((item) => item?.id && familyIds.has(splitModelAndEffort(item.id, item.name).baseId));
    window.updateSmallModelCatalog?.();
    window.updateRemoteTaskModelCatalog?.();
    const sp = splitModelAndEffort(currentModel, currentModel);
    const hasMatchedBase = Boolean(sp.baseId && msFamilies.some((f) => f.baseId === sp.baseId));
    msSelectedBaseId = hasMatchedBase ? sp.baseId : msFamilies[0]?.baseId || '';
    if (sp.suffixEffort) {
        msSelectedEffort = sp.suffixEffort;
    }
    renderModelScopeSidebar();
    selectModelStudioScope(msSelectedScopeKey, { animate: false });
    if ((stagger || !window.__msInitialStaggered) &&
        currentConsolePage === 'overview' &&
        typeof window.staggerRevealCards === 'function') {
        window.__msInitialStaggered = true;
        window.staggerRevealCards(document.querySelectorAll('#msModelGrid .ms-model-card, #msEffortTrack'), { baseDelay: 20, stepMs: 36, maxDelay: 400 });
    }
}
function formatProviderDisplayLabel(provider, backend) {
    const fb = getQuotaFallbackMeta();
    if (fb.active) {
        const tag = fb.reason === 'threshold' ? '阈值接管' : '429 兜底';
        return fb.model ? `${tag} · ${fb.model}` : `${tag} · ${fb.providerLabel}`;
    }
    const effMode = (typeof getEffectiveEngineMode === 'function' ? getEffectiveEngineMode() : '').toLowerCase();
    const p = String(provider || '')
        .trim()
        .toLowerCase();
    const b = String(backend || '')
        .trim()
        .toLowerCase();
    const mode = effMode || (p === 'gemini-api' || p === 'openai-compat' ? p : b);
    if (mode === 'gemini-api' || p === 'gemini-api')
        return 'Gemini API';
    if (mode === 'openai-compat' || p === 'openai-compat')
        return 'OpenAI API';
    if (mode === 'agy-cli')
        return 'AGY CLI';
    if (!mode || mode === 'client-ls' || mode === 'auto' || p === 'antigravity')
        return '客户端引擎';
    return String(provider || backend || '-').trim();
}
async function refreshDshModel(force = false, opts = {}) {
    const msgEl = modelNode('dshEffortMsg');
    try {
        const r = await api(force ? '/api/engine/model?refresh=1' : '/api/engine/model');
        if (r.backend)
            currentBackend = String(r.backend);
        msActiveProvider = String(r.provider || '').trim();
        const isAgy = currentBackend === 'agy-cli';
        applyBackendBranding(lastKnownStatus
            ? { ...lastKnownStatus, backend: currentBackend }
            : { backend: currentBackend, agy: { backend: msActiveProvider } });
        const spActive = splitModelAndEffort(r.model || '', r.model || '');
        const activeEffort = spActive.suffixEffort || String(r.reasoningEffort || 'medium');
        const providerEl = modelNode('dshProviderText');
        if (providerEl) {
            const rawProvider = r.provider || (isAgy ? 'antigravity' : '-');
            providerEl.textContent = formatProviderDisplayLabel(rawProvider, currentBackend);
            providerEl.title = `引擎提供方：${rawProvider}`;
        }
        const models = Array.isArray(r.models) ? r.models : [];
        msAdvertisedEfforts =
            Array.isArray(r.options) && r.options.length ? r.options : ['low', 'medium', 'high', 'xhigh'];
        const normalizedEff = !activeEffort || activeEffort === 'none' ? 'medium' : activeEffort;
        msGlobalModelState = {
            model: String(r.model || ''),
            effort: normalizedEff,
            provider: r.provider || (isAgy ? 'antigravity' : '-'),
        };
        msSessionModelOverrides =
            r.sessionModelOverrides && typeof r.sessionModelOverrides === 'object' ? r.sessionModelOverrides : {};
        msSessionTargets = Array.isArray(r.sessionTargets) ? r.sessionTargets : [];
        if (msSelectedScopeKey &&
            !msSessionTargets.some((t) => t.key === msSelectedScopeKey) &&
            !findSessionModelOverrideClient(msSelectedScopeKey)) {
            msSelectedScopeKey = '';
        }
        msSelectedEffort = normalizedEff;
        populateDshModelSelect(models, r.model);
        updateLiveModelChip(r.model || '', normalizedEff);
        const sideEffectEl = modelNode('dshEffortSideEffect');
        if (sideEffectEl)
            sideEffectEl.textContent = '';
        if (!opts.keepMsg && msgEl) {
            msgEl.textContent = force ? `已刷新模型库（${msFamilies.length} 款基座模型）` : '';
            msgEl.className = force ? 'meta ok' : 'meta';
        }
        if (isAgy && currentConsolePage === 'live' && !document.hidden && typeof ensureLiveStream === 'function')
            ensureLiveStream();
        return r;
    }
    catch (error) {
        if (msgEl) {
            msgEl.textContent = '读取失败：' + (error?.message ?? error);
            msgEl.className = 'meta err';
        }
        return null;
    }
}
