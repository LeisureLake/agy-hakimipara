function refreshExtensionMarket({ force = false } = {}) {
    const pending = getMarketView().request;
    if (pending && pending.installed === __lastExtensionsPayload && (!force || pending.force)) {
        return pending.promise;
    }
    const request = {
        force,
        installed: __lastExtensionsPayload,
        scheduler: window.__extSchedulerState,
    };
    getMarketView().request = request;
    request.promise = readMarketSnapshot(request);
    return request.promise;
}
async function readMarketSnapshot(request) {
    try {
        let r = await api(request.force ? '/api/extensions/market/list?force=1' : '/api/extensions/market/list');
        if (getMarketView().request !== request)
            return;
        // Refresh installed flags once if a local change raced the catalog read.
        if (request.installed !== __lastExtensionsPayload) {
            request.installed = __lastExtensionsPayload;
            r = await api('/api/extensions/market/list');
            if (getMarketView().request !== request)
                return;
        }
        if (r?.ok) {
            marketLoadError = '';
            marketState = r;
            if (Array.isArray(r.extensions) && request.installed === __lastExtensionsPayload) {
                const snapshot = request.scheduler === window.__extSchedulerState ? r : { ...r, scheduler: window.__extSchedulerState };
                window.syncInstalledExtensionsData?.(snapshot);
            }
            updateSidebarMarketBadge();
        }
        else {
            marketLoadError = r?.error || '读取插件商店失败';
        }
    }
    catch (err) {
        if (getMarketView().request === request)
            marketLoadError = err?.message || String(err);
    }
    finally {
        if (getMarketView().request === request) {
            getMarketView().request = null;
            if (typeof currentConsolePage === 'string' && currentConsolePage === 'market')
                renderMarketPage();
        }
    }
}
function refreshAfterMarketChange(result, changedIds = [], { force = false } = {}) {
    getMarketView().request = null;
    invalidateMarketPanels(changedIds, force);
    for (const id of changedIds)
        extGuideCache.delete(id);
    if (Array.isArray(result?.extensions) && typeof renderExtensionsTable === 'function') {
        renderExtensionsTable(result);
    }
    return refreshExtensionMarket({ force });
}
async function postMarketWithProgress(path, body) {
    const wrap = document.getElementById('marketProgressWrap');
    const textEl = document.getElementById('marketProgressText');
    const pctEl = document.getElementById('marketProgressPct');
    const fillEl = document.getElementById('marketProgressFill');
    if (textEl)
        textEl.textContent = '准备中…';
    if (pctEl)
        pctEl.textContent = '0%';
    if (fillEl)
        fillEl.style.width = '0%';
    if (wrap)
        wrap.hidden = false;
    let active = true;
    let timer;
    const tick = async () => {
        if (!active)
            return;
        try {
            const r = await api('/api/extensions/market/progress');
            const p = r?.progress;
            if (!active || !p)
                return;
            const stageMap = { index: '校验索引', download: '下载安装包', install: '校验并解压', start: '热加载插件' };
            const batchTxt = p.batch ? `(${p.batch.index}/${p.batch.total}) ` : '';
            let pct = p.stage === 'index' ? 15 : p.stage === 'install' ? 75 : p.stage === 'start' ? 92 : 40;
            if (p.stage === 'download' && p.total > 0) {
                pct = Math.max(20, Math.min(70, Math.round((p.received / p.total) * 50) + 20));
            }
            if (textEl)
                textEl.textContent = `${batchTxt}${p.name || p.id} · ${stageMap[p.stage] || '处理中'}…`;
            if (pctEl)
                pctEl.textContent = `${pct}%`;
            if (fillEl)
                fillEl.style.width = `${pct}%`;
        }
        catch {
            // 进度读取失败不应打断安装
            globalThis.noteFallback?.('market-operations:fallback:tick.api');
        }
        finally {
            if (active)
                timer = setTimeout(tick, 350);
        }
    };
    timer = setTimeout(tick, 350);
    try {
        return await api(path, 'POST', body);
    }
    finally {
        active = false;
        clearTimeout(timer);
        if (wrap)
            wrap.hidden = true;
    }
}
async function runMarketOperation(operation) {
    if (marketBusy)
        return;
    marketBusy = true;
    window.HakimiStore?.set('market.busy', true);
    const updateBtn = document.getElementById('marketUpdateAllBtn');
    try {
        if (updateBtn)
            updateBtn.disabled = true;
        renderMarketPage();
        await operation();
    }
    catch (err) {
        await uiAlert(`商店操作异常：${err?.message || String(err)}`);
    }
    finally {
        marketBusy = false;
        window.HakimiStore?.set('market.busy', false);
        if (updateBtn)
            updateBtn.disabled = false;
        renderMarketPage();
    }
}
function setMarketInstallSpinning(id, spinning) {
    if (!id || typeof document === 'undefined')
        return;
    for (const btn of Array.from(document.querySelectorAll(`[data-mkt-install="${cssAttrEsc(id)}"]`))) {
        btn.classList.toggle('is-installing', Boolean(spinning));
        btn.setAttribute('aria-busy', spinning ? 'true' : 'false');
    }
}
async function installMarketExtension(id) {
    if (!id || marketBusy)
        return;
    setMarketInstallSpinning(id, true);
    try {
        await runMarketOperation(async () => {
            const install = (confirmCapabilities, approvalId) => postMarketWithProgress('/api/extensions/market/install', { id, confirmCapabilities, approvalId });
            let r = await install(false);
            if (r?.needConfirm) {
                const caps = (r.capabilityDetails || []).map((c) => `• ${c.label}：${c.description}`).join('\n');
                const ok = await uiConfirm(`插件「${r.name || id}」v${r.version} 声明了以下运行权限：\n\n${caps}\n\n确认信任并安装该插件吗？`);
                if (!ok)
                    return;
                r = await install(true, r.approvalId);
            }
            if (!r?.ok) {
                await uiAlert(r?.error || r?.message || '安装失败');
                return;
            }
            await refreshAfterMarketChange(r, [id]);
            showConsoleToast(r.message || `已安装 ${id}`);
        });
    }
    finally {
        setMarketInstallSpinning(id, false);
    }
}
async function uninstallMarketExtension(id, { purge = false, allowLocal = false } = {}) {
    if (!id)
        return;
    await runMarketOperation(async () => {
        const shouldPurge = Boolean(purge);
        const kindLabel = allowLocal ? '本地扩展' : '商店插件';
        const confirmMsg = shouldPurge
            ? `确认卸载${kindLabel}「${id}」并清除已保存配置？\n\n插件源码将安全归档到 extensions/.trash/，同时清理该插件的配置与启停记录。`
            : `确认卸载${kindLabel}「${id}」？\n\n插件源码将安全归档到 extensions/.trash/，已保存的配置将保留以便日后重装恢复。`;
        if (!(await uiConfirm(confirmMsg)))
            return;
        const reqBody = allowLocal ? { id, purge: shouldPurge, allowLocal: true } : { id, purge: shouldPurge };
        const r = await api('/api/extensions/market/remove', 'POST', reqBody);
        if (!r?.ok) {
            await uiAlert(r?.error || r?.message || '卸载失败');
            return;
        }
        await refreshAfterMarketChange(r, [id]);
        if (typeof currentConsolePage === 'string' &&
            currentConsolePage === `ext:${id}` &&
            typeof setConsolePage === 'function') {
            setConsolePage('market', { focus: true });
        }
        showConsoleToast(r.message || `已卸载 ${id}`);
    });
}
async function updateAllMarketExtensions() {
    await runMarketOperation(async () => {
        const r = await postMarketWithProgress('/api/extensions/market/update-all', {});
        const updatedIds = Array.isArray(r?.updated) ? r.updated.map((item) => item.id) : [];
        await refreshAfterMarketChange(r, updatedIds);
        const summary = r?.message || r?.error || (r?.ok ? '已完成一键更新' : '部分插件更新失败');
        const detail = r?.failed?.[0] || r?.skipped?.[0];
        showConsoleToast(detail ? `${summary} · ${detail.name || detail.id}：${detail.message}` : summary);
    });
}
