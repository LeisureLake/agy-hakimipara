// ── 热插拔扩展插件 & 表情包批量运维面板（operations 页签 · 设置/调试统一收口至 ext:<id> 专属胶囊页）──
function renderExtensionsTable(data) {
    window.syncInstalledExtensionsData?.(data);
    const listEl = studioNode('extList');
    const dirEl = studioNode('extDirHint');
    if (dirEl && data?.stats?.extensionsDir) {
        const sbTag = data.stats.sandboxed
            ? ` · 无密钥子进程沙箱${data.stats.sandboxPid ? ` (PID ${data.stats.sandboxPid})` : '（按需唤醒）'}`
            : '';
        dirEl.textContent = `目录：${data.stats.extensionsDir}${sbTag}`;
    }
    if (!listEl)
        return;
    const list = Array.isArray(data?.extensions) ? data.extensions : [];
    if (!list.length) {
        listEl.innerHTML =
            '<div class="meta">当前未加载活动扩展；可在「插件商店」一键获取，或在数据目录 <code>extensions/</code> 放入 <code>.mjs</code> 扩展热加载。</div>';
        return;
    }
    const hiddenSet = typeof window.readHiddenPluginIds === 'function' ? window.readHiddenPluginIds() : new Set();
    let html = '<table><tr><th>扩展名 / ID</th><th>归属模块</th><th>版本</th><th>能力</th><th>状态</th><th>统计 / 错误</th><th>操作</th></tr>';
    for (const ext of list) {
        const escapedId = esc(ext.id);
        const caps = [
            ...(ext.commands || []).map((c) => `<code>${esc(c)}</code>`),
            ...(ext.hooks || []).map((h) => `<span class="pill b">${esc(h)}</span>`),
            ...((ext.actions || []).length ? [`<span class="pill">${ext.actions.length} 动作</span>`] : []),
            ...((ext.settings || []).length ? [`<span class="pill">${ext.settings.length} 配置项</span>`] : []),
            ...(ext.hasSetupGuide ? ['<span class="pill g">交互引导</span>'] : []),
        ].join(' ') || '<span class="meta">无</span>';
        const isManualHidden = hiddenSet.has(ext.id);
        const stateBadge = ext.loadFailed
            ? '<span class="pill r">加载失败</span>'
            : ext.enabled
                ? `<span class="pill g">已启用</span>${isManualHidden ? ' <span class="pill y">已隐藏</span>' : ''}`
                : '<span class="pill y">已停用</span>';
        const sourceBadge = ext.source === 'market' ? '<span class="pill b">商店</span>' : '<span class="pill">本地</span>';
        const modBadge = `<span class="pill">${esc(ext.moduleLabel || '管理与运维')}</span>`;
        const statLine = `命中 ${Number(ext.hitCount) || 0} · 异常 ${Number(ext.errorCount) || 0}` +
            (ext.lastError ? `<div class="meta err">${esc(ext.lastError)}</div>` : '');
        const isTestPlaceholder = Boolean(ext.placeholder || String(ext.id || '').startsWith('test-'));
        const publishBtn = !isTestPlaceholder
            ? `<button type="button" class="small" data-ext-publish="${escapedId}" title="打包并提交到 GitHub MOD 仓库">提交 MOD</button>`
            : '';
        const uninstallBtn = `<button type="button" class="small is-subtle-danger" data-ext-remove="${escapedId}" data-ext-local="${ext.source === 'market' ? '0' : '1'}">卸载</button>`;
        html +=
            '<tr>' +
                `<td><b>${esc(ext.name)}</b> <code class="u-fs-11">${escapedId}</code> ${sourceBadge}<div class="meta">${esc(ext.description || ext.fileName || '')}</div></td>` +
                `<td>${modBadge}</td>` +
                `<td>${esc(ext.version || '1.0.0')}</td>` +
                `<td>${caps}</td>` +
                `<td>${stateBadge}</td>` +
                `<td class="meta">${statLine}</td>` +
                `<td class="u-nowrap"><div class="row" style="gap:6px;flex-wrap:nowrap">` +
                `<button type="button" class="small" data-ext-open-cap="${escapedId}" title="打开专属插件胶囊页进行设置、环境引导与动作调试">设置 / 调试</button>` +
                publishBtn +
                `<button type="button" class="small" data-ext-hide="${escapedId}" data-next-hidden="${isManualHidden ? '0' : '1'}" title="${isManualHidden ? '恢复到所属模块显示' : '移入左侧已隐藏插件折叠栏'}">${isManualHidden ? '显示' : '隐藏'}</button>` +
                `<button type="button" class="small" data-ext-toggle="${escapedId}" data-ext-next="${ext.enabled ? '0' : '1'}" ${ext.loadFailed ? 'disabled' : ''}>${ext.enabled ? '停用' : '启用'}</button>` +
                uninstallBtn +
                `</div></td>` +
                '</tr>';
    }
    listEl.innerHTML = html + '</table>';
    listEl.querySelectorAll('[data-ext-open-cap]').forEach((btn) => btn.addEventListener('click', () => {
        const id = btn.dataset.extOpenCap;
        if (id && typeof setConsolePage === 'function') {
            setConsolePage(`ext:${id}`, { focus: true });
        }
    }));
    listEl.querySelectorAll('[data-ext-publish]').forEach((btn) => btn.addEventListener('click', () => {
        const id = btn.dataset.extPublish;
        if (id && typeof window.openModPublishModal === 'function') {
            void window.openModPublishModal(id);
        }
    }));
    listEl.querySelectorAll('[data-ext-hide]').forEach((btn) => btn.addEventListener('click', () => {
        window.setPluginCapsuleHidden?.(btn.dataset.extHide, btn.dataset.nextHidden === '1');
    }));
    listEl.querySelectorAll('[data-ext-toggle]').forEach((btn) => btn.addEventListener('click', async () => {
        const id = btn.dataset.extToggle;
        const enabled = btn.dataset.extNext === '1';
        btn.disabled = true;
        try {
            const r = await api('/api/extensions/toggle', 'POST', { id, enabled });
            if (r?.ok) {
                renderExtensionsTable(r);
                if (typeof window.refreshExtensionMarket === 'function')
                    void window.refreshExtensionMarket({ force: false });
                showConsoleToast(`扩展 ${id} 已${enabled ? '启用' : '停用'}`);
            }
            else {
                uiAlert(r?.error || '操作失败');
            }
        }
        finally {
            btn.disabled = false;
        }
    }));
    listEl.querySelectorAll('[data-ext-remove]').forEach((btn) => btn.addEventListener('click', async () => {
        const id = btn.dataset.extRemove;
        const allowLocal = btn.dataset.extLocal === '1';
        if (id && typeof window.uninstallMarketExtension === 'function') {
            await window.uninstallMarketExtension(id, { allowLocal });
        }
    }));
}
async function refreshExtensionsPanel() {
    try {
        const r = await api('/api/extensions');
        if (r?.ok)
            renderExtensionsTable(r);
        return r;
    }
    catch {
        return null;
    }
}
window.openExtensionSettingsInOps = function openExtensionSettingsInOps(id) {
    const clean = String(id || '').trim();
    if (clean &&
        typeof setConsolePage === 'function' &&
        window.__installedExtensionsMap instanceof Map &&
        window.__installedExtensionsMap.has(clean)) {
        setConsolePage(`ext:${clean}`, { focus: true });
        return;
    }
    if (typeof setConsolePage === 'function') {
        setConsolePage('operations', { focus: true, target: 'section-extensions' });
    }
    void refreshExtensionsPanel();
};
studioNode('extReloadBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const r = await api('/api/extensions/reload', 'POST', {});
        if (r?.ok) {
            renderExtensionsTable(r);
            showConsoleToast(`已热重载扩展目录（当前 ${r.extensions?.length || 0} 个）`);
        }
        else {
            uiAlert('❌ ' + (r?.error || '重载失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
