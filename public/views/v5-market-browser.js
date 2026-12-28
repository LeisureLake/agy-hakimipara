function renderMarketCard(item, { showPublish = false, rank = 0 } = {}) {
    const id = esc(item.id);
    const rankBadge = rank > 0
        ? `<span class="market-rank-badge${rank <= 3 ? ` is-top-${rank}` : ''}" aria-label="第 ${rank} 名">${rank}</span>`
        : '';
    // 仅异常/撤回/本地同名显示状态小标，常规状态直接由右下角唯一主按钮表达，消除色彩噪声
    let alertPill = '';
    if (item.revokedReason) {
        alertPill = `<span class="pill r" title="${esc(item.revokedReason)}">已撤回</span>`;
    }
    else if (item.foreign) {
        alertPill = '<span class="pill y">本地同名</span>';
    }
    else if (item.installed && item.installedLoadFailed) {
        alertPill = '<span class="pill r">加载异常</span>';
    }
    else if (item.installed && !item.installedEnabled) {
        alertPill = '<span class="pill y">已停用</span>';
    }
    // Tahoe HIG 单主动作层级：卡片底栏最多 1 个 .primary 按钮并固定压轴居右，次要操作收进详情抽屉
    const actions = [];
    if (item.foreign) {
        actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
    }
    else if (item.blocked) {
        actions.push(`<span class="meta err">${esc(item.blocked)}</span>`);
    }
    else if (!item.installed) {
        actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>获取</button>`);
    }
    else if (item.update) {
        actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>更新</button>`);
    }
    else if (!item.installedEnabled) {
        actions.push(`<button type="button" class="small" data-mkt-toggle="${id}" data-next="1"${marketBusy ? ' disabled' : ''}>启用</button>`);
        actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
    }
    else {
        if (showPublish && isPublishablePluginItem(item)) {
            actions.push(`<button type="button" class="small" data-mkt-publish="${id}">${MKT_ICO.send}提交 MOD</button>`);
        }
        actions.push(`<button type="button" class="small primary market-get-pill" data-mkt-open-capsule="ext:${id}">打开</button>`);
    }
    const subText = String(item.description || [item.moduleLabel || '管理与运维', item.author || ''].filter(Boolean).join(' · '))
        .replace(/\s+/g, ' ')
        .trim();
    const isHighlighted = Boolean(marketHighlightPluginId && marketHighlightPluginId === item.id);
    const cardIcon = resolveMarketPluginVisualIcon(item, 'puzzle');
    const tone = resolveMarketIconTone(item.id);
    const microTag = resolveMarketMicroTag(item);
    return `<article class="market-card is-store-row${item.installed ? ' is-installed' : ''}${isHighlighted ? ' is-highlighted' : ''}" data-mkt-card-id="${id}" data-mkt-detail-id="${id}" tabindex="0" role="group" aria-label="${esc(item.name)}">
    <div class="market-card-icon" data-mkt-icon="${esc(cardIcon.key)}" data-mkt-tone="${tone}" aria-hidden="true">${renderMarketIconInner(item, cardIcon)}</div>
    <div class="market-card-info">
      <div class="market-card-title-row">
        ${rankBadge}<strong class="market-card-title">${esc(item.name)}</strong>
        ${alertPill}
      </div>
      <div class="market-card-sub-row">
        <span class="market-card-subline">${esc(subText)}</span>
      </div>
    </div>
    <div class="market-card-foot">
      <span class="market-foot-actions">${actions.join('')}</span>
      <span class="market-cta-micro">${esc(microTag)}</span>
    </div>
  </article>`;
}
function renderLocalExtCard(ext) {
    const id = esc(ext.id);
    const localIcon = resolveMarketPluginVisualIcon({ ...ext, source: 'local' }, 'terminal');
    const stateBadge = ext.loadFailed
        ? '<span class="pill r">加载失败</span>'
        : ext.enabled
            ? ''
            : '<span class="pill y">已停用</span>';
    const enableBtn = !ext.enabled
        ? `<button type="button" class="small" data-mkt-toggle="${id}" data-next="1"${marketBusy ? ' disabled' : ''}>启用</button>`
        : '';
    const publishBtn = isPublishablePluginItem(ext)
        ? `<button type="button" class="small" data-mkt-publish="${id}"${marketBusy ? ' disabled' : ''}>${MKT_ICO.send}提交 MOD</button>`
        : '';
    const isHighlighted = Boolean(marketHighlightPluginId && marketHighlightPluginId === ext.id);
    return `<article class="market-card is-installed${isHighlighted ? ' is-highlighted' : ''}" data-mkt-card-id="${id}" data-mkt-detail-id="${id}" data-mkt-detail-local="1">
    <div class="market-card-head">
      <div class="market-card-icon" data-mkt-icon="${esc(localIcon.key)}" aria-hidden="true">${renderMarketIconInner(ext, localIcon)}</div>
      <div class="market-card-info">
        <div class="market-card-title-row">
          <strong class="market-card-title">${esc(ext.name)}</strong>
          ${stateBadge}
        </div>
        <div class="market-card-sub-row">
          <span class="market-card-subline">${esc(ext.moduleLabel || '管理与运维')} · 本地安装</span>
        </div>
      </div>
    </div>
    <div class="market-card-desc">${esc(ext.description || ext.fileName || '本地自有扩展')}</div>
    <div class="market-card-foot">
      <span class="market-foot-meta">
        <span class="market-foot-ver">v${esc(ext.version || '1.0.0')}</span>
      </span>
      <span class="market-foot-actions">
        <button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}"${marketBusy ? ' disabled' : ''}>卸载</button>
        ${publishBtn}
        ${enableBtn}
        <button type="button" class="small primary" data-mkt-open-capsule="ext:${id}">打开</button>
      </span>
    </div>
  </article>`;
}
function renderInstalledCompactRow(entry, { isLocal = false } = {}) {
    const id = esc(entry.id);
    const enabled = isLocal ? Boolean(entry.enabled) : Boolean(entry.installedEnabled);
    const failed = isLocal ? Boolean(entry.loadFailed) : Boolean(entry.installedLoadFailed);
    const ver = isLocal ? entry.version || '1.0.0' : entry.installed || entry.version || '1.0.0';
    const icon = resolveMarketPluginVisualIcon(isLocal ? { ...entry, source: 'local' } : entry, isLocal ? 'terminal' : 'puzzle');
    const sourceLabel = isLocal ? '本地' : '商店';
    const statusTag = failed
        ? '<span class="pill r">加载异常</span>'
        : entry.update
            ? `<span class="pill b">可升级 v${esc(entry.version)}</span>`
            : '';
    const primaryBtn = !isLocal && entry.update
        ? `<button type="button" class="small primary" data-mkt-install="${id}"${marketBusy ? ' disabled' : ''}>${MKT_ICO.upgrade}更新</button>`
        : `<button type="button" class="small primary" data-mkt-open-capsule="ext:${id}">打开</button>`;
    const extraBtns = [];
    if (isLocal) {
        extraBtns.push(`<button type="button" class="small is-subtle-danger" data-mkt-remove-local="${id}"${marketBusy ? ' disabled' : ''}>卸载</button>`);
    }
    if (isPublishablePluginItem(entry)) {
        extraBtns.push(`<button type="button" class="small" data-mkt-publish="${id}"${marketBusy ? ' disabled' : ''}>提交 MOD</button>`);
    }
    return `<div class="market-installed-row" data-mkt-card-id="${id}" data-mkt-detail-id="${id}"${isLocal ? ' data-mkt-detail-local="1"' : ''}>
    <div class="market-row-icon" data-mkt-icon="${esc(icon.key)}" data-mkt-tone="${resolveMarketIconTone(entry.id)}" aria-hidden="true">${renderMarketIconInner(entry, icon)}</div>
    <div class="market-row-main">
      <div class="market-row-title-line">
        <strong class="market-row-name">${esc(entry.name || entry.id)}</strong>
        <span class="meta">v${esc(ver)} · ${sourceLabel} · ${esc(entry.moduleLabel || '管理与运维')}</span>
        ${statusTag}
      </div>
      <div class="market-row-desc">${esc(entry.description || entry.fileName || '')}</div>
    </div>
    <div class="market-card-foot">
      <label class="v2-switch market-row-switch" title="${enabled ? '停用插件' : '启用插件'}">
        <input type="checkbox" role="switch" data-mkt-switch="${id}"${enabled ? ' checked' : ''}${marketBusy ? ' disabled' : ''} aria-label="切换 ${esc(entry.name || entry.id)} 启用状态">
        <span></span>
      </label>
      ${extraBtns.join('')}
      ${primaryBtn}
    </div>
  </div>`;
}
function openMarketDetailDrawer(pluginId, opts = {}) {
    if (typeof window.__catOpenMarketDetailDrawer === 'function') {
        window.__catOpenMarketDetailDrawer(pluginId, opts);
    }
}
function ensureMarketBodyScaffold(body) {
    if (!body)
        return null;
    if (body.__mktScaffold && body.__mktScaffold.searchInput?.parentElement) {
        return body.__mktScaffold;
    }
    const panelBrowse = document.createElement('div');
    panelBrowse.className = 'market-subpanel';
    panelBrowse.setAttribute('data-market-panel', 'browse');
    const toolbar = document.createElement('div');
    toolbar.className = 'market-toolbar';
    const chipsEl = document.createElement('div');
    chipsEl.id = 'mktModuleChips';
    chipsEl.className = 'market-module-chips sess-filter-tabs';
    chipsEl.setAttribute('role', 'tablist');
    chipsEl.setAttribute('aria-label', '按模块筛选插件');
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.id = 'mktSearchInput';
    searchInput.className = 'market-search-input';
    searchInput.value = getMarketView().query;
    searchInput.setAttribute('placeholder', '搜索插件名称、胶囊名、ID 或标签…');
    searchInput.setAttribute('aria-label', '搜索插件');
    const sortSelect = document.createElement('select');
    sortSelect.id = 'mktSortSelect';
    sortSelect.className = 'market-sort-select';
    sortSelect.setAttribute('aria-label', '插件排序方式');
    sortSelect.innerHTML =
        '<option value="default">排序：默认分区</option><option value="downloads">排序：按下载量排名</option><option value="updated">排序：最近更新</option><option value="name">排序：名称 A-Z</option>';
    sortSelect.value = getMarketView().sort || 'default';
    sortSelect.addEventListener('change', () => {
        getMarketView().sort = sortSelect.value || 'default';
        if (body.__mktScaffold)
            renderMarketBrowseGrid(body.__mktScaffold);
    });
    const browseGridWrap = document.createElement('div');
    browseGridWrap.id = 'mktBrowseGridWrap';
    browseGridWrap.className = 'market-browse-wrap';
    const controlsEl = document.createElement('div');
    controlsEl.className = 'market-toolbar-controls';
    controlsEl.append(sortSelect, searchInput);
    toolbar.append(chipsEl, controlsEl);
    panelBrowse.append(toolbar, browseGridWrap);
    const panelInstalled = document.createElement('div');
    panelInstalled.id = 'mktInstalledPanel';
    panelInstalled.className = 'market-subpanel';
    panelInstalled.setAttribute('data-market-panel', 'installed');
    panelInstalled.hidden = true;
    const panelSource = document.createElement('div');
    panelSource.id = 'mktSourcePanel';
    panelSource.className = 'market-subpanel';
    panelSource.setAttribute('data-market-panel', 'source');
    panelSource.hidden = true;
    body.replaceChildren(panelBrowse, panelInstalled, panelSource);
    searchInput.addEventListener('compositionstart', () => {
        getMarketView().composing = true;
    });
    searchInput.addEventListener('compositionend', (ev) => {
        getMarketView().composing = false;
        const nextVal = String(ev?.target?.value ?? searchInput.value ?? '');
        if (nextVal !== getMarketView().query) {
            getMarketView().query = nextVal;
            if (body.__mktScaffold)
                renderMarketBrowseGrid(body.__mktScaffold);
        }
    });
    searchInput.addEventListener('input', (ev) => {
        if (ev?.isComposing || getMarketView().composing)
            return;
        getMarketView().query = String(ev?.target?.value ?? searchInput.value ?? '');
        if (body.__mktScaffold)
            renderMarketBrowseGrid(body.__mktScaffold);
    });
    bindMarketNavigation(body);
    const sc = {
        panelBrowse,
        toolbar,
        chipsEl,
        searchInput,
        browseGridWrap,
        panelInstalled,
        panelSource,
    };
    body.__mktScaffold = sc;
    return sc;
}
function bindMarketNavigation(body) {
    if (!body.__mktDelegated) {
        body.__mktDelegated = true;
        body.addEventListener('click', async (ev) => {
            const target = ev?.target;
            if (!target)
                return;
            const sortBtn = closestDatasetEl(target, body, 'mktSetSort');
            if (sortBtn) {
                getMarketView().sort = sortBtn.dataset.mktSetSort || 'default';
                const sel = document.getElementById('mktSortSelect');
                if (sel)
                    sel.value = getMarketView().sort;
                if (body.__mktScaffold)
                    renderMarketBrowseGrid(body.__mktScaffold);
                return;
            }
            const modBtn = closestDatasetEl(target, body, 'mktMod');
            if (modBtn) {
                setMarketModuleFilter(modBtn.dataset.mktMod || '', body.__mktScaffold);
                return;
            }
            const openBtn = closestDatasetEl(target, body, 'mktOpenCapsule');
            if (openBtn) {
                const cid = openBtn.dataset.mktOpenCapsule;
                if (cid && typeof setConsolePage === 'function') {
                    setConsolePage(cid, { focus: true });
                }
                return;
            }
            const publishBtn = closestDatasetEl(target, body, 'mktPublish');
            if (publishBtn && !publishBtn.disabled) {
                void openModPublishModal(publishBtn.dataset.mktPublish);
                return;
            }
            const openLocalModalBtn = closestDatasetEl(target, body, 'mktOpenLocalModal');
            if (openLocalModalBtn && !openLocalModalBtn.disabled) {
                openLocalInstallModal();
                return;
            }
            const openPubHubBtn = closestDatasetEl(target, body, 'mktOpenPublishHub');
            if (openPubHubBtn && !openPubHubBtn.disabled) {
                void openModPublishModal('');
                return;
            }
            const installBtn = closestDatasetEl(target, body, 'mktInstall');
            if (installBtn && !installBtn.disabled) {
                void installMarketExtension(installBtn.dataset.mktInstall);
                return;
            }
            const removeLocalBtn = closestDatasetEl(target, body, 'mktRemoveLocal');
            if (removeLocalBtn && !removeLocalBtn.disabled) {
                void uninstallMarketExtension(removeLocalBtn.dataset.mktRemoveLocal, { allowLocal: true });
                return;
            }
            const removeBtn = closestDatasetEl(target, body, 'mktRemove');
            if (removeBtn && !removeBtn.disabled) {
                void uninstallMarketExtension(removeBtn.dataset.mktRemove);
                return;
            }
            const cfgBtn = closestDatasetEl(target, body, 'mktCfg');
            if (cfgBtn) {
                const id = cfgBtn.dataset.mktCfg;
                if (typeof window.openExtensionSettingsInOps === 'function') {
                    window.openExtensionSettingsInOps(id);
                }
                return;
            }
            return handleMarketAction(body, target);
        });
        body.addEventListener('change', async (ev) => {
            const sw = ev?.target?.closest?.('input[data-mkt-switch]');
            if (!sw || sw.disabled)
                return;
            const id = sw.dataset.mktSwitch;
            const enabled = Boolean(sw.checked);
            sw.disabled = true;
            try {
                const r = await api('/api/extensions/toggle', 'POST', { id, enabled });
                if (r?.ok) {
                    await refreshAfterMarketChange(r, [id]);
                    showConsoleToast(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
                }
                else {
                    sw.checked = !enabled;
                    await uiAlert(r?.error || '操作失败');
                }
            }
            finally {
                sw.disabled = false;
            }
        });
    }
}
async function handleMarketAction(body, target) {
    const toggleBtn = closestDatasetEl(target, body, 'mktToggle');
    if (toggleBtn && !toggleBtn.disabled) {
        const id = toggleBtn.dataset.mktToggle;
        const enabled = toggleBtn.dataset.next === '1';
        toggleBtn.disabled = true;
        try {
            const r = await api('/api/extensions/toggle', 'POST', { id, enabled });
            if (r?.ok) {
                await refreshAfterMarketChange(r, [id]);
                showConsoleToast(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
            }
            else {
                await uiAlert(r?.error || '操作失败');
            }
        }
        finally {
            toggleBtn.disabled = false;
        }
        return;
    }
    const quickPathBtn = (target.id === 'mktQuickLocalInstallBtn' ? target : target.closest?.('#mktQuickLocalInstallBtn'));
    if (quickPathBtn && !quickPathBtn.disabled) {
        const localPath = document.getElementById('mktQuickLocalPath')?.value?.trim() || '';
        if (!localPath) {
            openLocalInstallModal();
            return;
        }
        await installLocalExtension({ localPath });
        return;
    }
    const saveSourceBtn = (target.id === 'mktSaveSourceBtn' ? target : target.closest?.('#mktSaveSourceBtn'));
    if (saveSourceBtn && !saveSourceBtn.disabled) {
        const sourceMode = document.getElementById('mktSourceMode')?.value || 'auto';
        const registryUrl = document.getElementById('mktRegistryUrl')?.value || '';
        const allowRemoteImages = document.getElementById('mktAllowRemoteImages')
            ?.checked;
        const r = await api('/api/extensions/market/config', 'POST', {
            sourceMode,
            registryUrl,
            allowRemoteImages,
        });
        if (!r?.ok) {
            await uiAlert(r?.error || '保存失败');
            return;
        }
        if (body.__mktScaffold?.panelSource)
            body.__mktScaffold.panelSource.__mktSourceSig = '';
        await refreshAfterMarketChange(r, [], { force: true });
        showConsoleToast('已切换插件市场索引源');
        return;
    }
    const scaffoldBtn = (target.id === 'mktCreateScaffoldBtn' ? target : target.closest?.('#mktCreateScaffoldBtn'));
    if (scaffoldBtn && !scaffoldBtn.disabled) {
        const id = document.getElementById('mktNewId')?.value?.trim() || '';
        const name = document.getElementById('mktNewName')?.value?.trim() || '';
        const module = document.getElementById('mktNewModule')?.value || 'ops';
        const description = document.getElementById('mktNewDesc')?.value?.trim() || '';
        const msgEl = document.getElementById('mktScaffoldMsg');
        const r = await api('/api/extensions/scaffold', 'POST', { id, name, module, description });
        if (!r?.ok) {
            if (msgEl) {
                msgEl.textContent = r?.error || '生成失败';
                msgEl.className = 'meta err';
            }
            return;
        }
        marketHighlightPluginId = r.id;
        await refreshAfterMarketChange(r, [r.id]);
        showConsoleToast(`已创建并加载扩展 ${r.id}`);
        setMarketTab('installed', { animate: true });
        return;
    }
    const navEl = closestDatasetEl(target, body, 'mktCarouselDir');
    if (navEl?.dataset?.mktCarouselDir) {
        const wrap = navEl.closest?.('.market-editorial-wrap');
        const track = wrap?.querySelector?.('.market-editorial-track');
        if (track) {
            const dir = Number(navEl.dataset.mktCarouselDir) || 1;
            const cardW = track.querySelector('.market-editorial-card')?.offsetWidth || 420;
            track.scrollBy({ left: dir * (cardW + 18) * 2, behavior: 'smooth' });
        }
        return;
    }
    // 点击卡片或已安装行空白处打开右侧详情抽屉（排除按钮/开关/链接点击）
    if (!target.closest?.('button, input, label, select, a')) {
        const detailHost = closestDatasetEl(target, body, 'mktDetailId');
        if (detailHost?.dataset?.mktDetailId) {
            openMarketDetailDrawer(detailHost.dataset.mktDetailId, {
                isLocal: detailHost.dataset.mktDetailLocal === '1',
            });
        }
    }
}
function getMarketModulesMeta() {
    return Array.isArray(marketState?.modulesMeta) && marketState.modulesMeta.length
        ? marketState.modulesMeta
        : MARKET_FALLBACK_MODULES;
}
function setMarketModuleFilter(nextMod, sc) {
    const normalized = String(nextMod || '').trim();
    const changed = getMarketView().module !== normalized;
    if (!changed)
        return;
    getMarketView().module = normalized;
    const targetSc = sc || document.getElementById('marketBody')?.__mktScaffold;
    if (targetSc) {
        renderMarketBrowseChips(targetSc, { animate: true });
        renderMarketBrowseGrid(targetSc);
        if (typeof window.animateSubPanel === 'function' && targetSc.browseGridWrap) {
            window.animateSubPanel(targetSc.browseGridWrap);
        }
    }
}
function ensureMarketModuleChipsMounted(chipsEl) {
    if (!chipsEl || chipsEl.__lgSeg || typeof window.mountLiquidSegmented !== 'function')
        return chipsEl;
    window.mountLiquidSegmented(chipsEl, {
        itemSelector: '.mkt-mod-tab',
        activeClass: 'is-active',
        onPick: (btn) => {
            const modId = btn?.dataset?.mktMod ?? btn?.getAttribute?.('data-mkt-mod') ?? '';
            setMarketModuleFilter(modId);
        },
    });
    return chipsEl;
}
function isMarketZeroTokenItem(it) {
    const hay = `${it?.name || ''} ${it?.description || ''} ${(it?.tags || []).join(' ')}`.toLowerCase();
    return /0-token|零\s*token|零消耗|纯本地/.test(hay);
}
function renderMarketBrowseChips(sc, { animate = false } = {}) {
    const chipsEl = sc?.chipsEl;
    if (!chipsEl)
        return;
    const allItems = Array.isArray(marketState?.list) ? marketState.list : [];
    const zeroCount = allItems.filter(isMarketZeroTokenItem).length;
    const mods = getMarketModulesMeta();
    const specs = [
        { id: '', label: `全部 (${allItems.length})` },
        ...(zeroCount > 0 ? [{ id: '__zero_token__', label: `0-Token (${zeroCount})` }] : []),
        ...mods.map((m) => ({
            id: String(m.id || ''),
            label: `${m.label} (${marketState?.byModuleCounts?.[m.id]?.total || 0})`,
        })),
    ];
    const existingBtns = Array.from(chipsEl.querySelectorAll('.mkt-mod-tab'));
    const sameShape = existingBtns.length === specs.length &&
        existingBtns.every((b, idx) => (b.dataset?.mktMod ?? '') === specs[idx].id);
    if (!sameShape) {
        for (const oldBtn of existingBtns) {
            try {
                oldBtn.remove();
            }
            catch {
                globalThis.noteFallback?.('market:cleanup:renderMarketBrowseChips.remove');
            }
        }
        for (const sp of specs) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sess-filter-tab mkt-mod-tab';
            btn.dataset.mktMod = sp.id;
            btn.setAttribute('data-mkt-mod', sp.id);
            btn.setAttribute('role', 'tab');
            chipsEl.appendChild(btn);
        }
    }
    const currentBtns = Array.from(chipsEl.querySelectorAll('.mkt-mod-tab'));
    currentBtns.forEach((btn, idx) => {
        const sp = specs[idx];
        if (!sp)
            return;
        if (btn.textContent !== sp.label)
            btn.textContent = sp.label;
        const active = getMarketView().module === sp.id;
        btn.classList.toggle('is-active', active);
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
        btn.setAttribute('tabindex', active ? '0' : '-1');
    });
    const wasMounted = Boolean(chipsEl.__lgSeg);
    ensureMarketModuleChipsMounted(chipsEl);
    chipsEl.__lgSeg?.sync?.({ immediate: Boolean(!wasMounted || !animate) });
}
function renderMarketBrowseGrid(sc) {
    if (!sc?.browseGridWrap)
        return;
    if (!marketState) {
        const emptyHtml = marketLoadError
            ? renderMarketEmptyState({ icon: 'shield', title: '读取插件商店失败', hint: marketLoadError, compact: true })
            : renderMarketSkeletonGrid(6);
        patchMarketHtml(sc.browseGridWrap, emptyHtml);
        return;
    }
    const allItems = Array.isArray(marketState.list) ? marketState.list : [];
    const q = getMarketView().query.trim().toLowerCase();
    syncMarketSectionHeading();
    const filtered = allItems.filter((it) => {
        if (getMarketView().module === '__zero_token__') {
            if (!isMarketZeroTokenItem(it))
                return false;
        }
        else if (getMarketView().module && it.module !== getMarketView().module) {
            return false;
        }
        if (!q)
            return true;
        const hay = `${it.id} ${it.name} ${it.description} ${(it.tags || []).join(' ')} ${it.moduleLabel} ${it.capsuleLabel || ''}`.toLowerCase();
        return hay.includes(q);
    });
    let html = '';
    if (!filtered.length) {
        html = renderMarketEmptyState({
            icon: 'sparkle',
            title: '没有匹配的插件',
            hint: '尝试切换模块筛选或清空搜索关键词',
            compact: true,
        });
    }
    else if (!getMarketView().module && !q && (!getMarketView().sort || getMarketView().sort === 'default')) {
        // 精选浏览模式：Mac App Store 双卡巨幅舞台海报轮播 + 纵向 1-2-3 排行 + 有可用更新 + 无边框三列分区
        const sections = [];
        const pinnedIds = ['hakimi-autostart-launcher', 'anti-prompt-injector', 'hakimi-qq-call', 'media-parser'];
        const featuredList = filtered.filter((it) => it.featured === true && !it.blocked);
        const heroPool = featuredList.length >= 3
            ? featuredList
            : filtered.filter((it) => !it.blocked).length
                ? filtered.filter((it) => !it.blocked)
                : filtered;
        if (heroPool.length) {
            const editorialItems = [];
            const picked = new Set();
            for (const pid of pinnedIds) {
                const hit = filtered.find((it) => it.id === pid && !it.blocked);
                if (hit && !picked.has(hit.id)) {
                    picked.add(hit.id);
                    editorialItems.push(hit);
                }
            }
            const startIdx = Math.floor(Date.now() / 3600000) % heroPool.length;
            for (let i = 0; i < heroPool.length && editorialItems.length < 4; i++) {
                const cand = heroPool[(startIdx + i) % heroPool.length];
                if (!picked.has(cand.id)) {
                    picked.add(cand.id);
                    editorialItems.push(cand);
                }
            }
            const eyebrows = ['编辑精选', '安全必装', '重磅推荐', '0-Token 热门'];
            sections.push(`<div class="market-editorial-wrap"><button type="button" class="market-edge-arrow is-prev" data-mkt-carousel-dir="-1" aria-label="向左滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></button><div class="market-editorial-track" role="region" aria-label="精选推荐海报">${editorialItems.map((it, idx) => renderMarketEditorialCard(it, eyebrows[idx] || '精选扩展')).join('')}</div><button type="button" class="market-edge-arrow is-next" data-mkt-carousel-dir="1" aria-label="向右滑动精选海报"><svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg></button></div>`);
        }
        const topRanked = sortMarketItems(filtered, 'downloads').slice(0, 9);
        if (topRanked.length) {
            sections.push(`<div class="market-section"><div class="market-section-head"><h3>热门下载排行</h3><button type="button" class="text-button" data-mkt-set-sort="downloads">查看全部 →</button></div><div class="market-chart-grid is-top9">${topRanked.map((it, idx) => renderMarketChartRow(it, idx + 1)).join('')}</div></div>`);
        }
        const updatable = filtered.filter((it) => Boolean(it.installed && it.update));
        if (updatable.length) {
            sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>有可用更新</h3><span class="meta">${updatable.length} 个</span></div>
        <div class="market-grid">${updatable.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
        }
        const mods = getMarketModulesMeta();
        const seenIds = new Set(updatable.map((it) => it.id));
        for (const m of mods) {
            const groupItems = filtered.filter((it) => !seenIds.has(it.id) && it.module === m.id);
            if (!groupItems.length)
                continue;
            groupItems.forEach((it) => seenIds.add(it.id));
            sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>${esc(m.label)}</h3><span class="meta">${groupItems.length} 个</span></div>
        <div class="market-grid">${groupItems.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
        }
        const rest = filtered.filter((it) => !seenIds.has(it.id));
        if (rest.length) {
            sections.push(`<div class="market-section">
        <div class="market-section-head"><h3>更多扩展</h3><span class="meta">${rest.length} 个</span></div>
        <div class="market-grid">${rest.map((it) => renderMarketCard(it)).join('')}</div>
      </div>`);
        }
        html = sections.join('');
    }
    else {
        const ordered = sortMarketItems(filtered, getMarketView().sort || 'default');
        html =
            getMarketView().sort === 'downloads'
                ? `<div class="market-section"><div class="market-section-head"><h3>完整下载排行榜</h3><span class="meta">共 ${ordered.length} 个插件</span></div><div class="market-chart-grid">${ordered.map((it, idx) => renderMarketChartRow(it, idx + 1)).join('')}</div></div>`
                : `<div class="market-grid">${ordered.map((it) => renderMarketCard(it)).join('')}</div>`;
    }
    patchMarketHtml(sc.browseGridWrap, html);
    window.__catLoadMarketImages?.(sc.browseGridWrap);
}
