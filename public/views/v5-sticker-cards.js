function stickerGridCard(item) {
    const card = document.createElement('div');
    const isOff = item.effectiveDisabled === true;
    const isSelected = stickerMgrSelectedIds.has(item.id);
    card.className = `sticker-mgr-card${isSelected ? ' is-selected' : ''}`;
    card.dataset.stickerId = String(item.id || '');
    card.style.cssText = `display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:12px;border:1px solid var(--border-subtle);background:var(--surface-sunken);opacity:${isOff ? '0.62' : '1'}`;
    const topRow = document.createElement('div');
    topRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:6px';
    const chkLabel = document.createElement('label');
    chkLabel.style.cssText =
        'display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;font-size:11.5px';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'sticker-select-check';
    chk.dataset.stickerSelect = '1';
    chk.title = '勾选以批量操作';
    chk.setAttribute('aria-label', `勾选表情 ${item.desc || item.id}`);
    chk.checked = isSelected;
    chk.addEventListener('change', () => {
        if (chk.checked)
            stickerMgrSelectedIds.add(item.id);
        else
            stickerMgrSelectedIds.delete(item.id);
        card.classList.toggle('is-selected', chk.checked);
        updateStickerSelBadge();
    });
    const originLabel = item.origin === 'builtin' ? '内置' : item.origin === 'user' ? '导入' : 'QQ';
    chkLabel.append(chk, document.createTextNode(`${originLabel} · ${item.pack || '-'}`));
    const statusBadge = document.createElement('span');
    statusBadge.className = `pill ${isOff ? '' : 'g'}`;
    statusBadge.style.fontSize = '11px';
    statusBadge.textContent = item.packDisabled ? '组禁' : item.disabled ? '已禁' : '启用';
    topRow.append(chkLabel, statusBadge);
    const imgBox = document.createElement('div');
    imgBox.style.cssText =
        'height:92px;display:flex;align-items:center;justify-content:center;background:var(--surface);border-radius:8px;overflow:hidden;cursor:pointer';
    imgBox.title = '点击编辑此表情';
    imgBox.addEventListener('click', () => openStickerEditModal(item));
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    attachStickerImageThumb(img, item.id);
    img.alt = item.desc || item.id;
    img.style.cssText = 'max-width:100%;max-height:88px;object-fit:contain';
    imgBox.appendChild(img);
    const title = document.createElement('div');
    title.style.cssText =
        'font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    title.title = item.desc || item.localNote || item.id;
    title.textContent = item.desc || item.localNote || item.id;
    const sub = document.createElement('div');
    sub.className = 'meta';
    sub.style.cssText =
        'font-size:11px;min-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    const tagTxt = Array.isArray(item.tags) && item.tags.length ? item.tags.slice(0, 4).join(' / ') : '无标签';
    sub.textContent = `${tagTxt} · 用${Number(item.useCount) || 0}次`;
    const ops = document.createElement('div');
    ops.className = 'row';
    ops.style.cssText = 'gap:4px;margin-top:auto';
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'small';
    toggleBtn.textContent = item.disabled ? '▶ 启用' : '⏸ 禁用';
    toggleBtn.addEventListener('click', async () => {
        toggleBtn.disabled = true;
        try {
            const r = await api('/api/stickers/update', 'POST', { id: item.id, disabled: !item.disabled });
            if (r?.ok)
                void loadStickerManager();
            else
                showConsoleToast('❌ ' + (r?.error || '操作失败'));
        }
        finally {
            toggleBtn.disabled = false;
        }
    });
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'small';
    editBtn.textContent = '✎ 编辑';
    editBtn.addEventListener('click', () => openStickerEditModal(item));
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'small is-subtle-danger';
    delBtn.textContent = item.origin === 'builtin' ? '隐藏' : '删除';
    delBtn.title = item.origin === 'builtin' ? '内置表情不可删源文件，点击转为持久化隐藏' : '删除此表情';
    delBtn.addEventListener('click', async () => {
        const msg = item.origin === 'builtin'
            ? `确定隐藏内置表情「${item.desc || item.id}」吗？可在已禁用列表随时恢复，热更新不会丢失。`
            : `确定删除表情「${item.desc || item.id}」吗？`;
        if (!(await uiConfirm(msg)))
            return;
        delBtn.disabled = true;
        try {
            const r = await api('/api/stickers/delete', 'POST', { id: item.id });
            if (r?.ok) {
                stickerMgrSelectedIds.delete(item.id);
                showConsoleToast(r.message || '已处理该表情');
                void loadStickerManager();
            }
            else {
                showConsoleToast('❌ ' + (r?.error || '删除失败'));
            }
        }
        finally {
            delBtn.disabled = false;
        }
    });
    ops.append(toggleBtn, editBtn, delBtn);
    card.append(topRow, imgBox, title, sub, ops);
    return card;
}
function officialPackActions(pack, isBusy) {
    const actions = document.createElement('div');
    actions.className = 'row';
    actions.style.cssText = 'gap:8px;margin-top:auto;flex-wrap:wrap;align-items:center';
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = pack.installed && !pack.hasUpdate ? 'small' : 'small primary';
    dlBtn.disabled = isBusy;
    dlBtn.textContent = isBusy
        ? '⏳ 正在下载解压…'
        : pack.installed
            ? pack.hasUpdate
                ? `⬆ 更新至 v${pack.version}`
                : '🔄 重新下载覆盖'
            : `⬇ 一键下载安装 (${pack.count || 0}张)`;
    dlBtn.addEventListener('click', async () => {
        const msgEl = stickerControl('officialStickerPacksMsg');
        dlBtn.disabled = true;
        const origText = dlBtn.textContent;
        dlBtn.textContent = '⏳ 正在从 GitHub 下载并校验解压…';
        if (msgEl) {
            msgEl.textContent = `⏳ 正在下载官方扩展表情包「${pack.name}」（约 ${formatOfficialPackBytes(pack.archiveBytes) || '数 MB'}，受系统代理自动加速），请稍候…`;
            msgEl.className = 'meta';
        }
        try {
            const r = await api('/api/stickers/official-packs/install', 'POST', { packId: pack.id });
            if (r?.ok) {
                if (msgEl) {
                    msgEl.textContent = `✅ 已安装「${r.name || pack.name}」共 ${r.installedCount} 张表情（含精修情绪标签），已存入独立数据目录永久保留！`;
                    msgEl.className = 'meta ok';
                }
                showConsoleToast(`🎉 已安装「${r.name || pack.name}」（${r.installedCount} 张）`);
                if (Array.isArray(r.packs))
                    renderOfficialStickerPacks({ packs: r.packs });
                else
                    void loadOfficialStickerPacks();
                await loadStickerManager({ page: 1 });
            }
            else {
                if (msgEl) {
                    msgEl.textContent = `❌ 安装「${pack.name}」失败：${r?.error || '未知错误'}`;
                    msgEl.className = 'meta err';
                }
                showConsoleToast('❌ ' + (r?.error || '下载安装失败'));
                dlBtn.disabled = false;
                dlBtn.textContent = origText;
            }
        }
        catch (err) {
            if (msgEl) {
                msgEl.textContent = `❌ 安装「${pack.name}」失败：${err?.message ?? err}`;
                msgEl.className = 'meta err';
            }
            showConsoleToast('❌ ' + (err?.message ?? err));
            dlBtn.disabled = false;
            dlBtn.textContent = origText;
        }
    });
    actions.appendChild(dlBtn);
    if (pack.installed) {
        const filterBtn = document.createElement('button');
        filterBtn.type = 'button';
        filterBtn.className = 'small';
        filterBtn.textContent = '🔍 查看此包表情';
        filterBtn.addEventListener('click', () => {
            const packSel = stickerControl('stickerFilterPack');
            const srcSel = stickerControl('stickerFilterSource');
            if (srcSel)
                srcSel.value = 'all';
            if (packSel && Array.from(packSel.options).some((o) => o.value === pack.id)) {
                packSel.value = pack.id;
            }
            void loadStickerManager({ page: 1 });
        });
        actions.appendChild(filterBtn);
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'small is-subtle-danger';
        rmBtn.disabled = isBusy;
        rmBtn.textContent = '卸载扩展包';
        rmBtn.addEventListener('click', async () => {
            if (!(await uiConfirm(`确定从本地独立数据目录卸载扩展表情包「${pack.name} (${pack.installedCount} 张)」吗？卸载后随时可重新一键下载。`)))
                return;
            rmBtn.disabled = true;
            const msgEl = stickerControl('officialStickerPacksMsg');
            try {
                const r = await api('/api/stickers/official-packs/uninstall', 'POST', { packId: pack.id });
                if (r?.ok) {
                    const packSel = stickerControl('stickerFilterPack');
                    if (packSel && packSel.value === pack.id)
                        packSel.value = 'all';
                    if (msgEl) {
                        msgEl.textContent = `🗑 已卸载「${pack.name}」，释放本地空间 ${formatOfficialPackBytes(r.freedBytes) || '0 B'}`;
                        msgEl.className = 'meta ok';
                    }
                    showConsoleToast(`🗑 已卸载扩展包「${pack.name}」`);
                    if (Array.isArray(r.packs))
                        renderOfficialStickerPacks({ packs: r.packs });
                    else
                        void loadOfficialStickerPacks();
                    await loadStickerManager({ page: 1 });
                }
                else {
                    if (msgEl) {
                        msgEl.textContent = '❌ ' + (r?.error || '卸载失败');
                        msgEl.className = 'meta err';
                    }
                    showConsoleToast('❌ ' + (r?.error || '卸载失败'));
                }
            }
            finally {
                rmBtn.disabled = false;
            }
        });
        actions.appendChild(rmBtn);
    }
    return actions;
}
