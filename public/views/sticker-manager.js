function stickerControl(id) {
    return document.getElementById(id);
}
// ── 表情包可视化管理、官方表情包商店与颜文字设置（自 updater-shared.js 拆分解耦） ──
function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`));
        reader.readAsDataURL(file);
    });
}
async function uploadStickerBatchFiles(fileList) {
    const outEl = stickerControl('stickerOpsResult');
    const rawFiles = Array.from(fileList || [])
        .filter((f) => f && f.size > 0)
        .slice(0, 30);
    if (!rawFiles.length)
        return;
    const pack = (stickerControl('stickerBatchPack')?.value || 'custom').trim() || 'custom';
    if (outEl)
        outEl.innerHTML = `<span class="meta">正在校验并计算 ${rawFiles.length} 张表情的 MD5 + dHash 指纹…</span>`;
    try {
        const payloadFiles = await Promise.all(rawFiles.map(async (f) => ({
            name: f.name,
            dataBase64: await readFileAsBase64(f),
        })));
        const r = await api('/api/stickers/batch-import', 'POST', { pack, files: payloadFiles });
        if (r?.ok) {
            const skippedHtml = (r.skipped || [])
                .map((s) => `<li><code>${esc(s.name)}</code>：${esc(s.reason)}${s.duplicateOf ? ' → 重复于 ' + esc(s.duplicateOf) : ''}</li>`)
                .join('');
            if (outEl) {
                outEl.innerHTML =
                    `<div class="meta ok">✅ 批量入库完成（分组 <b>${esc(r.pack)}</b>）：成功 <b>${r.importedCount}</b> 张，跳过 <b>${r.skippedCount}</b> 张（总库存 ${r.total || 0} 条）</div>` +
                        (skippedHtml ? `<ul style="margin:6px 0 0 18px;font-size:12px">${skippedHtml}</ul>` : '');
            }
            showConsoleToast(`成功入库 ${r.importedCount} 张表情包`);
            if (typeof loadStickerManager === 'function')
                void loadStickerManager({ page: 1 });
        }
        else if (outEl) {
            outEl.innerHTML = `<span class="meta err">❌ ${esc(r?.error || '入库失败')}</span>`;
        }
    }
    catch (err) {
        if (outEl)
            outEl.innerHTML = `<span class="meta err">❌ ${esc(err?.message ?? err)}</span>`;
    }
}
async function runStickerDedup(dryRun) {
    const outEl = stickerControl('stickerOpsResult');
    if (!dryRun &&
        !(await uiConfirm('确认清理检测到的 dHash/MD5 重复表情吗？本地重复文件将删除，QQ 和内置表情仅隐藏，不改动 QQ 端。')))
        return;
    if (outEl)
        outEl.innerHTML = `<span class="meta">${dryRun ? '正在扫描表情包 MD5 与 dHash 相似度…' : '正在清理重复表情…'}</span>`;
    try {
        const r = await api('/api/stickers/dedup-scan', 'POST', { dryRun, maxDistance: 6 });
        if (!r?.ok) {
            if (outEl)
                outEl.innerHTML = `<span class="meta err">❌ ${esc(r?.error || '扫描失败')}</span>`;
            return;
        }
        const groupsHtml = (r.groups || [])
            .slice(0, 12)
            .map((g) => {
            const dups = (g.duplicates || [])
                .map((d) => `<code>${esc(d.id)}</code>(${esc(d.reason)}, d=${d.distance})`)
                .join('、');
            return `<li>保留 <code>${esc(g.keepId)}</code>（${esc(g.keepDesc)}） ← 重复：${dups}</li>`;
        })
            .join('');
        if (outEl) {
            outEl.innerHTML =
                `<div class="meta ok">🔍 扫描 ${r.totalScanned} 条（补算指纹 ${r.hashedCount || 0} 条），检出重复 <b>${r.totalDuplicates}</b> 条` +
                    (dryRun
                        ? '（预检模式，未删文件）'
                        : `，删除本地文件 ${r.removedFiles} 个 / 隐藏 QQ 或内置表情 ${r.hiddenCount} 条`) +
                    `</div>` +
                    (groupsHtml ? `<ul style="margin:6px 0 0 18px;font-size:12px">${groupsHtml}</ul>` : '');
        }
        if (!dryRun && r.removedCount > 0 && typeof loadStickerManager === 'function')
            void loadStickerManager();
    }
    catch (err) {
        if (outEl)
            outEl.innerHTML = `<span class="meta err">❌ ${esc(err?.message ?? err)}</span>`;
    }
}
stickerControl('stickerBatchPickBtn')?.addEventListener('click', () => {
    stickerControl('stickerBatchFileInput')?.click();
});
stickerControl('stickerBatchFileInput')?.addEventListener('change', (ev) => {
    void uploadStickerBatchFiles(ev.target.files);
    ev.target.value = '';
});
(() => {
    const dz = stickerControl('stickerDropZone');
    if (!dz)
        return;
    dz.addEventListener('click', () => stickerControl('stickerBatchFileInput')?.click());
    dz.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        dz.style.borderColor = 'var(--accent)';
    });
    dz.addEventListener('dragleave', () => {
        dz.style.borderColor = 'var(--border-subtle)';
    });
    dz.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dz.style.borderColor = 'var(--border-subtle)';
        if (ev.dataTransfer?.files?.length)
            void uploadStickerBatchFiles(ev.dataTransfer.files);
    });
})();
stickerControl('stickerDedupScanBtn')?.addEventListener('click', () => void runStickerDedup(true));
stickerControl('stickerDedupCleanBtn')?.addEventListener('click', () => void runStickerDedup(false));
stickerControl('stickerVisionTagBtn')?.addEventListener('click', async function () {
    const ids = [...stickerMgrSelectedIds];
    if (!ids.length || ids.length > 5)
        return showConsoleToast('请勾选 1 至 5 张无备注的 QQ 表情');
    if (!await uiConfirm(`将从所选 ${ids.length} 张中，把已启用、无备注且图片和备注均公开的 QQ 表情发送至配置的视觉小模型。是否继续？`))
        return;
    this.disabled = true;
    try {
        const result = await api('/api/stickers/auto-tag', 'POST', { vision: true, ids });
        if (!result?.ok)
            return showConsoleToast(result?.error || '识别失败');
        showConsoleToast(result.updatedCount ? `视觉识别已补标 ${result.updatedCount} 张` :
            '未补标，请检查所选表情是否符合条件、OpenAI 兼容小模型是否启用并支持视觉。');
        if (result.updatedCount)
            await loadStickerManager();
    }
    finally {
        this.disabled = false;
    }
});
stickerControl('stickerAutoTagBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const outEl = stickerControl('stickerOpsResult');
    if (outEl)
        outEl.innerHTML = '<span class="meta">正在批量补全缺少备注/标签的表情…</span>';
    try {
        const r = await api('/api/stickers/auto-tag', 'POST', { limit: 30 });
        if (r?.ok) {
            const sample = (r.updated || [])
                .slice(0, 10)
                .map((u) => `<li><code>${esc(u.id)}</code> → [${esc((u.tags || []).join(', '))}] ${esc(u.localNote)}</li>`)
                .join('');
            if (outEl) {
                outEl.innerHTML =
                    `<div class="meta ok">🏷️ 扫描 ${r.scanned} 条，待补标 ${r.candidates} 条，已自动打标 <b>${r.updatedCount}</b> 条</div>` +
                        (sample ? `<ul style="margin:6px 0 0 18px;font-size:12px">${sample}</ul>` : '');
            }
            showConsoleToast(`已自动打标 ${r.updatedCount} 条表情`);
            if (r.updatedCount > 0 && typeof loadStickerManager === 'function')
                void loadStickerManager();
        }
        else if (outEl) {
            outEl.innerHTML = `<span class="meta err">❌ ${esc(r?.error || '自动打标失败')}</span>`;
        }
    }
    finally {
        this.disabled = false;
    }
});
function attachStickerImageThumb(imgEl, id) {
    if (!imgEl || !id)
        return;
    imgEl.dataset.stickerId = String(id);
    imgEl.dataset.fallbackTried = '';
    const cached = stickerDataUrlCache.get(id);
    if (cached) {
        imgEl.src = cached;
        return;
    }
    const loadViaApi = () => {
        if (imgEl.dataset.fallbackTried === '1')
            return;
        imgEl.dataset.fallbackTried = '1';
        let task = stickerImageInflightMap.get(id);
        if (!task) {
            task = fetchChunkedImageDataUrl(`/api/stickers/image?id=${encodeURIComponent(id)}&format=json`).finally(() => {
                stickerImageInflightMap.delete(id);
            });
            stickerImageInflightMap.set(id, task);
        }
        void task
            .then((r) => {
            if (r?.ok && r.dataUrl) {
                if (stickerDataUrlCache.size >= 200) {
                    const oldestKey = stickerDataUrlCache.keys().next().value;
                    if (oldestKey !== undefined)
                        stickerDataUrlCache.delete(oldestKey);
                }
                stickerDataUrlCache.set(id, r.dataUrl);
                if (imgEl.dataset.stickerId === String(id)) {
                    imgEl.src = r.dataUrl;
                }
            }
        })
            .catch(error => { if (error?.name !== 'AbortError')
            globalThis.noteFallback?.('sticker-manager:preview:sticker'); });
    };
    if (window.__CAT_MCP_APP__ || window.__CAT_SIDECAR__?.embedded) {
        loadViaApi();
        return;
    }
    imgEl.addEventListener('error', loadViaApi, { once: true });
    imgEl.src = buildStickerImageSrc(id);
}
function updateStickerSelBadge() {
    const el = stickerControl('stickerSelCount');
    if (el)
        el.textContent = `已选 ${stickerMgrSelectedIds.size} 张`;
}
function renderStickerPackChips(data) {
    const chipsEl = stickerControl('stickerPackChips');
    const packSel = stickerControl('stickerFilterPack');
    const packs = Array.isArray(data?.packs) ? data.packs : [];
    if (packSel) {
        const prev = packSel.value || 'all';
        packSel.innerHTML =
            '<option value="all">全部分组</option>' +
                packs
                    .map((p) => `<option value="${esc(p.name)}">${esc(p.name)} (${p.enabled}/${p.total})</option>`)
                    .join('');
        if (Array.from(packSel.options).some((o) => o.value === prev))
            packSel.value = prev;
    }
    if (!chipsEl)
        return;
    if (!packs.length) {
        chipsEl.innerHTML = '<span class="meta">暂无分组</span>';
        return;
    }
    chipsEl.replaceChildren();
    for (const p of packs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `small${p.packDisabled ? '' : ' primary'}`;
        btn.title = p.packDisabled ? '点击启用整个分组' : '点击禁用整个分组（不改代码目录，热更新保留）';
        btn.textContent = `${p.packDisabled ? '⏸ ' : '✅ '}${p.name} (${p.enabled}/${p.total})`;
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
                const r = await api('/api/stickers/batch-action', 'POST', {
                    action: 'togglePack',
                    pack: p.name,
                    enabled: p.packDisabled,
                });
                if (r?.ok) {
                    showConsoleToast(`${p.packDisabled ? '✅ 已启用' : '⏸ 已禁用'}分组「${p.name}」`);
                    await loadStickerManager();
                }
                else {
                    showConsoleToast('❌ ' + (r?.error || '切换分组失败'));
                }
            }
            finally {
                btn.disabled = false;
            }
        });
        chipsEl.appendChild(btn);
    }
}
function stickerMetadata(item) {
    const originName = item.origin === 'builtin' ? '内置表情' : item.origin === 'user' ? '用户导入' : 'QQ 收藏';
    return `${originName} · 收藏 ${item.collectedScope || item.imageScope || "global"} · 备注 ${item.noteScope || "global"} · ${item.id} · 已用 ${Number(item.useCount) || 0} 次`;
}
function openStickerEditModal(item) {
    const overlay = stickerControl('stickerEditModalOverlay');
    if (!overlay || !item)
        return;
    overlay.dataset.editId = item.id;
    const publish = stickerControl('stickerPublishImage');
    if (publish)
        publish.hidden = !item.imageScope || item.imageScope === 'global';
    overlay.dataset.origPack = item.pack || '';
    overlay.dataset.origDesc = item.desc || '';
    overlay.dataset.origLocalNote = item.localNote || '';
    overlay.dataset.origTags = Array.isArray(item.tags) ? item.tags.join(', ') : '';
    overlay.dataset.origUsage = item.usage || '';
    const img = stickerControl('stickerEditPreview');
    if (img)
        attachStickerImageThumb(img, item.id);
    const meta = stickerControl('stickerEditMeta');
    if (meta) {
        meta.textContent = stickerMetadata(item);
    }
    const en = stickerControl('stickerEditEnabled');
    if (en) {
        en.checked = item.disabled !== true;
        en.disabled = Boolean(item.hiddenReason);
        en.title = item.hiddenReason ? '请在表情卡片单张确认恢复' : '';
    }
    const pk = stickerControl('stickerEditPack');
    if (pk)
        pk.value = item.pack || '';
    const ds = stickerControl('stickerEditDesc');
    if (ds)
        ds.value = item.desc || '';
    const ln = stickerControl('stickerEditLocalNote');
    if (ln)
        ln.value = item.localNote || '';
    const tg = stickerControl('stickerEditTags');
    if (tg)
        tg.value = Array.isArray(item.tags) ? item.tags.join(', ') : '';
    const us = stickerControl('stickerEditUsage');
    if (us)
        us.value = item.usage || '';
    const resetBtn = stickerControl('stickerEditResetBtn');
    if (resetBtn)
        resetBtn.hidden = item.origin !== 'builtin';
    overlay.classList.add('open');
}
function closeStickerEditModal() {
    const overlay = stickerControl('stickerEditModalOverlay');
    if (!overlay)
        return;
    overlay.classList.remove('open');
    delete overlay.dataset.editId;
    delete overlay.dataset.origPack;
    delete overlay.dataset.origDesc;
    delete overlay.dataset.origLocalNote;
    delete overlay.dataset.origTags;
    delete overlay.dataset.origUsage;
}
var __stickerGridLastSig = '';
function syncStickerGridSelectionInPlace(grid) {
    if (!grid || typeof grid.querySelectorAll !== 'function')
        return;
    grid.querySelectorAll('.sticker-mgr-card').forEach((card) => {
        const sid = card.dataset?.stickerId || '';
        const on = Boolean(sid && stickerMgrSelectedIds.has(sid));
        card.classList.toggle('is-selected', on);
        const chk = card.querySelector('input.sticker-select-check');
        if (chk)
            chk.checked = on;
    });
}
function stickerScopeCounts({ enabled = 0, globalEnabled = 0 }) {
    return `启用 ${enabled}，其中全局 ${globalEnabled} / 会话限定 ${enabled - globalEnabled}`;
}
function stickerCounts(data) {
    const st = data?.stats || {};
    const builtinOffHint = data?.includeBuiltinStickers === false ? ' · ⚠ 全局内置总开关当前已关闭' : '';
    const limitHint = st.maxListCount && (st.qq || 0) >= st.maxListCount
        ? ' · QQ 收藏可能已达拉取上限，请检查 maxListCount（最高 500）' : '';
    return `总计 ${st.total || 0} 张（${stickerScopeCounts(st)} / 禁用 ${st.disabled || 0} · 内置 ${st.builtin || 0} / 用户 ${st.user || 0} / QQ ${st.qq || 0}）${builtinOffHint}${limitHint}${st.available === undefined ? "" : " · 指定会话可用 " + st.available + " 张"}`;
}
function renderStickerManageGrid(data) {
    const grid = stickerControl('stickerManageGrid');
    const pager = stickerControl('stickerManagePager');
    const statsEl = stickerControl('stickerManageStats');
    if (!grid)
        return;
    if (statsEl)
        statsEl.textContent = stickerCounts(data);
    const items = Array.isArray(data?.items) ? data.items : [];
    if (!items.length) {
        __stickerGridLastSig = 'empty';
        grid.innerHTML = `<div style="grid-column:1/-1">${renderAppleEmptyState({ icon: 'photo', title: '当前筛选条件下没有匹配的表情', compact: false })}</div>`;
    }
    else {
        const nextSig = JSON.stringify([
            data?.page || 1,
            data?.total || 0,
            Boolean(data?.includeBuiltinStickers),
            items.map((x) => [
                x.id,
                Boolean(x.disabled), x.hiddenReason,
                Boolean(x.packDisabled),
                Boolean(x.effectiveDisabled),
                x.desc || '',
                x.pack || '',
                Number(x.useCount) || 0,
                (x.tags || []).join(','),
            ]),
        ]);
        // 当数据与分页未变（如全选/取消选择或切回表情包标签），原地同步勾选框，绝不销毁重建 36 张图片节点引发重新解码掉帧
        if (__stickerGridLastSig === nextSig && grid.children && grid.children.length === items.length) {
            syncStickerGridSelectionInPlace(grid);
            updateStickerSelBadge();
            return;
        }
        __stickerGridLastSig = nextSig;
        const frag = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : grid;
        if (frag === grid)
            grid.replaceChildren();
        for (const item of items) {
            frag.appendChild(stickerGridCard(item));
        }
        if (frag !== grid) {
            withPreservedScroll(grid, () => {
                grid.replaceChildren(frag);
            });
        }
    }
    if (pager) {
        const page = Number(data?.page) || 1;
        const totalPages = Number(data?.totalPages) || 1;
        pager.innerHTML =
            `<span class="meta">当前筛选共 ${data?.total || 0} 条 · 第 ${page} / ${totalPages} 页</span>` +
                '<div class="row" style="gap:6px">' +
                `<button type="button" class="small" id="stickerPrevPageBtn"${page <= 1 ? ' disabled' : ''}>上一页</button>` +
                `<button type="button" class="small" id="stickerNextPageBtn"${page >= totalPages ? ' disabled' : ''}>下一页</button>` +
                '</div>';
        stickerControl('stickerPrevPageBtn')?.addEventListener('click', () => void loadStickerManager({ page: Math.max(1, page - 1) }));
        stickerControl('stickerNextPageBtn')?.addEventListener('click', () => void loadStickerManager({ page: Math.min(totalPages, page + 1) }));
    }
    updateStickerSelBadge();
}
let officialPacksReqSeq = 0;
function formatOfficialPackBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0)
        return '';
    if (n >= 1024 * 1024)
        return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024)
        return `${Math.round(n / 1024)} KB`;
    return `${Math.round(n)} B`;
}
function renderOfficialStickerPacks(data) {
    const grid = stickerControl('officialStickerPacksGrid');
    if (!grid)
        return;
    const packs = Array.isArray(data?.packs) ? data.packs : [];
    const installingSet = new Set(Array.isArray(data?.installing) ? data.installing : []);
    if (!packs.length) {
        grid.innerHTML = '<div class="meta">暂无可下载的官方扩展表情包</div>';
        return;
    }
    grid.replaceChildren();
    for (const pack of packs) {
        const card = document.createElement('div');
        card.className = 'official-pack-card';
        card.style.cssText =
            'display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--surface)';
        const top = document.createElement('div');
        top.style.cssText =
            'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap';
        const titleWrap = document.createElement('div');
        titleWrap.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
        const title = document.createElement('strong');
        title.style.fontSize = '13.5px';
        title.textContent = pack.name || pack.id;
        const idCode = document.createElement('code');
        idCode.style.fontSize = '11px';
        idCode.textContent = `${pack.id} · v${pack.version || '1.0.0'}`;
        titleWrap.append(title, idCode);
        const badge = document.createElement('span');
        const isBusy = installingSet.has(pack.id);
        if (isBusy) {
            badge.className = 'pill b';
            badge.textContent = '⏳ 下载中…';
        }
        else if (pack.installed) {
            badge.className = pack.packDisabled ? 'pill y' : 'pill g';
            badge.textContent = pack.packDisabled
                ? `⏸ 已安装 (${pack.installedCount} 张 · 组已禁)`
                : `✅ 已安装 (${pack.installedCount} 张)`;
        }
        else {
            badge.className = 'pill';
            badge.textContent = `未安装 · ${pack.count || 0} 张`;
        }
        top.append(titleWrap, badge);
        const desc = document.createElement('div');
        desc.className = 'meta';
        desc.style.lineHeight = '1.5';
        desc.textContent = pack.description || '';
        const metaLine = document.createElement('div');
        metaLine.className = 'meta';
        metaLine.style.fontSize = '11.5px';
        const sizeText = pack.installed && pack.bytesOnDisk > 0
            ? `本地占用 ${formatOfficialPackBytes(pack.bytesOnDisk)}`
            : pack.archiveBytes > 0
                ? `下载包约 ${formatOfficialPackBytes(pack.archiveBytes)}`
                : '';
        const tagPart = Array.isArray(pack.tags) && pack.tags.length ? `标签：${pack.tags.join(' / ')}` : '';
        metaLine.textContent = [sizeText, tagPart, pack.license ? `许可：${pack.license}` : '']
            .filter(Boolean)
            .join(' · ');
        const actions = officialPackActions(pack, isBusy);
        card.append(top, desc, metaLine, actions);
        grid.appendChild(card);
    }
}
async function loadOfficialStickerPacks({ refreshRemote = false } = {}) {
    const grid = stickerControl('officialStickerPacksGrid');
    if (!grid)
        return;
    const seq = ++officialPacksReqSeq;
    try {
        const qs = refreshRemote ? '?refresh=1' : '';
        const r = await api(`/api/stickers/official-packs${qs}`);
        if (seq !== officialPacksReqSeq || !r?.ok)
            return;
        renderOfficialStickerPacks(r);
    }
    catch (err) {
        if (seq === officialPacksReqSeq) {
            grid.innerHTML = `<div class="meta err">读取官方表情包商店失败：${esc(err?.message ?? err)}</div>`;
        }
    }
}
stickerControl('officialPacksRefreshBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        await loadOfficialStickerPacks({ refreshRemote: true });
        showConsoleToast('📦 已刷新官方扩展表情包商店目录');
    }
    finally {
        this.disabled = false;
    }
});
function stickerManagerQuery() {
    return new URLSearchParams({
        session: stickerControl('stickerScopeKey')?.value.trim() || '',
        source: stickerControl('stickerFilterSource')?.value || 'all',
        pack: stickerControl('stickerFilterPack')?.value || 'all',
        status: stickerControl('stickerFilterStatus')?.value || 'all',
        query: (stickerControl('stickerFilterQuery')?.value || '').trim(),
        page: String(stickerMgrPage),
        pageSize: '36',
    });
}
async function loadStickerManager({ page } = {}) {
    const grid = stickerControl('stickerManageGrid');
    if (!grid)
        return;
    void loadOfficialStickerPacks({ refreshRemote: false });
    if (typeof page === 'number' && page >= 1)
        stickerMgrPage = page;
    const seq = ++stickerMgrReqSeq;
    const q = stickerManagerQuery();
    try {
        const r = await api(`/api/stickers/manage?${q.toString()}`);
        if (seq !== stickerMgrReqSeq || !r?.ok)
            return;
        stickerMgrLastData = r;
        stickerMgrPage = r.page || 1;
        renderStickerPackChips(r);
        renderStickerManageGrid(r);
    }
    catch (err) {
        if (seq === stickerMgrReqSeq) {
            grid.innerHTML = `<div class="meta err">加载表情库失败：${esc(err?.message ?? err)}</div>`;
        }
    }
}
stickerControl('stickerManageRefreshBtn')?.addEventListener('click', () => void loadStickerManager());
for (const id of ['stickerFilterSource', 'stickerFilterPack', 'stickerFilterStatus']) {
    stickerControl(id)?.addEventListener('change', () => void loadStickerManager({ page: 1 }));
}
stickerControl('stickerFilterQuery')?.addEventListener('input', () => {
    if (stickerMgrQueryTimer)
        clearTimeout(stickerMgrQueryTimer);
    stickerMgrQueryTimer = setTimeout(() => void loadStickerManager({ page: 1 }), 220);
});
stickerControl('stickerSelectAllBtn')?.addEventListener('click', () => {
    for (const item of stickerMgrLastData?.items || [])
        stickerMgrSelectedIds.add(item.id);
    if (stickerMgrLastData)
        renderStickerManageGrid(stickerMgrLastData);
});
stickerControl('stickerClearSelBtn')?.addEventListener('click', () => {
    stickerMgrSelectedIds.clear();
    if (stickerMgrLastData)
        renderStickerManageGrid(stickerMgrLastData);
});
async function runStickerBatchManage(action, extra = {}) {
    const ids = [...stickerMgrSelectedIds];
    if (!ids.length) {
        showConsoleToast('请先勾选至少一张表情');
        return;
    }
    const r = await api('/api/stickers/batch-action', 'POST', { action, ids, ...extra });
    if (r?.ok) {
        if (action === 'delete')
            stickerMgrSelectedIds.clear();
        const detail = action === 'delete' ? `，删除本地文件 ${r.removedFiles} 个，隐藏 QQ 或内置 ${r.hiddenCount} 张`
            : r.protectedCount ? `，已跳过隐藏表情 ${r.protectedCount} 张` : '';
        showConsoleToast(`✅ 批量操作完成，共处理 ${r.changedCount ?? ids.length} 张${detail}`);
        await loadStickerManager();
    }
    else {
        showConsoleToast('❌ ' + (r?.error || '批量操作失败'));
    }
}
stickerControl('stickerBatchPublicBtn')?.addEventListener('click', async () => {
    const ids = [...stickerMgrSelectedIds];
    if (!ids.length)
        return showConsoleToast('请先勾选表情');
    if (await uiConfirm(`确认将选中的 ${ids.length} 张图片公开给所有会话？备注保持原有范围，待同步和异常归属图片将跳过。`)) {
        await runStickerBatchManage('makePublic', { ids });
    }
});
stickerControl('stickerBatchEnableBtn')?.addEventListener('click', () => void runStickerBatchManage('enable'));
stickerControl('stickerBatchDisableBtn')?.addEventListener('click', () => void runStickerBatchManage('disable'));
stickerControl('stickerBatchPackBtn')?.addEventListener('click', async () => {
    if (!stickerMgrSelectedIds.size) {
        showConsoleToast('请先勾选至少一张表情');
        return;
    }
    const pack = await uiPrompt('请输入目标分组名称（例如 custom / meme / favorite）：', 'custom');
    if (pack && pack.trim())
        void runStickerBatchManage('setPack', { pack: pack.trim() });
});
stickerControl('stickerBatchDeleteBtn')?.addEventListener('click', async () => {
    if (!stickerMgrSelectedIds.size) {
        showConsoleToast('请先勾选至少一张表情');
        return;
    }
    if (!(await uiConfirm(`确定批量处理已勾选的 ${stickerMgrSelectedIds.size} 张表情吗？本地文件将删除，QQ 收藏和内置表情只隐藏，不删除 QQ 端收藏。`)))
        return;
    void runStickerBatchManage('delete');
});
stickerControl('stickerEditCancelBtn')?.addEventListener('click', closeStickerEditModal);
stickerControl('stickerEditModalOverlay')?.addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget)
        closeStickerEditModal();
});
stickerControl('stickerScopeKey')?.addEventListener('change', () => void loadStickerManager({ page: 1 }));
stickerControl('stickerPublishImage')?.addEventListener('click', async function () {
    const overlay = stickerControl('stickerEditModalOverlay');
    const id = overlay?.dataset.editId;
    if (!id || !(await uiConfirm('将此图片开放给所有会话？备注仍按原范围可见，未保存的修改不会提交。')))
        return;
    if (overlay?.dataset.editId !== id)
        return;
    this.disabled = true;
    try {
        const result = await api('/api/stickers/update', 'POST', { id, makePublic: true });
        if (!result?.ok)
            return showConsoleToast(result?.error || '公开失败');
        closeStickerEditModal();
        await loadStickerManager();
    }
    finally {
        this.disabled = false;
    }
});
stickerControl('stickerEditSaveBtn')?.addEventListener('click', async function () {
    const overlay = stickerControl('stickerEditModalOverlay');
    const id = overlay?.dataset?.editId;
    if (!id)
        return;
    this.disabled = true;
    try {
        const patch = {
            id,
            disabled: !(stickerControl('stickerEditEnabled')?.checked !== false),
        };
        const packVal = stickerControl('stickerEditPack')?.value?.trim() ?? '';
        const descVal = stickerControl('stickerEditDesc')?.value ?? '';
        const localNoteVal = stickerControl('stickerEditLocalNote')?.value ?? '';
        const tagsVal = stickerControl('stickerEditTags')?.value ?? '';
        const usageVal = stickerControl('stickerEditUsage')?.value ?? '';
        if (packVal && packVal !== (overlay.dataset.origPack ?? ''))
            patch.pack = packVal;
        if (descVal !== (overlay.dataset.origDesc ?? ''))
            patch.desc = descVal;
        if (localNoteVal !== (overlay.dataset.origLocalNote ?? ''))
            patch.localNote = localNoteVal;
        if (tagsVal !== (overlay.dataset.origTags ?? ''))
            patch.tags = tagsVal;
        if (usageVal !== (overlay.dataset.origUsage ?? ''))
            patch.usage = usageVal;
        const r = await api('/api/stickers/update', 'POST', patch);
        if (r?.ok) {
            closeStickerEditModal();
            showConsoleToast('✅ 表情信息已更新');
            await loadStickerManager();
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '保存失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
stickerControl('stickerEditResetBtn')?.addEventListener('click', async function () {
    const overlay = stickerControl('stickerEditModalOverlay');
    const id = overlay?.dataset?.editId;
    if (!id)
        return;
    this.disabled = true;
    try {
        const r = await api('/api/stickers/update', 'POST', { id, resetBuiltin: true });
        if (r?.ok) {
            closeStickerEditModal();
            showConsoleToast('↩ 已恢复该内置表情默认设定并启用');
            await loadStickerManager();
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '恢复失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
// ── 颜文字发送开关与频率设置 ──────────────────────────────────────────────
function syncKaomojiProbUi(rawVal) {
    const enabled = stickerControl('kaomojiEnabled')?.checked === true;
    const n = Number(rawVal);
    const prob = Number.isFinite(n) ? Math.min(1, Math.max(0, Math.round(n * 100) / 100)) : 0.3;
    const slider = stickerControl('kaomojiProbSlider');
    const numInput = stickerControl('kaomojiSendProb');
    const hint = stickerControl('kaomojiProbHint');
    if (slider) {
        slider.value = String(Math.round(prob * 100));
        slider.disabled = !enabled;
    }
    if (numInput) {
        numInput.value = String(prob);
        numInput.disabled = !enabled;
    }
    if (hint) {
        hint.textContent = enabled ? `${Math.round(prob * 100)}%` : '已关闭 (0%)';
        hint.className = enabled ? 'pill g' : 'pill';
    }
}
async function loadKaomojiConfig() {
    const chk = stickerControl('kaomojiEnabled');
    if (!chk)
        return;
    try {
        const r = await api('/api/socialV2/config');
        const km = r?.config?.kaomoji || {};
        chk.checked = km.enabled === true;
        syncKaomojiProbUi(km.sendProbability !== undefined ? km.sendProbability : 0.3);
    }
    catch {
        globalThis.noteFallback?.('sticker-manager:fallback:loadKaomojiConfig.api');
    }
}
async function saveKaomojiConfig(btnEl = null) {
    const msgEl = stickerControl('kaomojiSaveMsg');
    if (btnEl)
        btnEl.disabled = true;
    if (msgEl) {
        msgEl.textContent = '保存中…';
        msgEl.className = 'meta';
    }
    try {
        const enabled = stickerControl('kaomojiEnabled')?.checked === true;
        const rawProb = Number(stickerControl('kaomojiSendProb')?.value);
        const sendProbability = Number.isFinite(rawProb)
            ? Math.min(1, Math.max(0, Math.round(rawProb * 100) / 100))
            : 0.3;
        const r = await api('/api/socialV2/config', 'POST', {
            kaomoji: { enabled, sendProbability },
        });
        if (r?.ok) {
            const saved = r.config?.kaomoji || { enabled, sendProbability };
            const chk = stickerControl('kaomojiEnabled');
            if (chk)
                chk.checked = saved.enabled === true;
            syncKaomojiProbUi(saved.sendProbability ?? sendProbability);
            if (msgEl) {
                msgEl.textContent =
                    saved.enabled === true
                        ? `✅ 已保存（开启 · 频率 ${Math.round((saved.sendProbability ?? sendProbability) * 100)}%）`
                        : '✅ 已保存（已关闭颜文字）';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✨ 颜文字设置已保存并热生效');
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (btnEl)
            btnEl.disabled = false;
    }
}
stickerControl('kaomojiEnabled')?.addEventListener('change', () => {
    syncKaomojiProbUi(stickerControl('kaomojiSendProb')?.value);
});
stickerControl('kaomojiProbSlider')?.addEventListener('input', function () {
    const prob = Math.min(1, Math.max(0, Number(this.value) / 100));
    syncKaomojiProbUi(prob);
});
stickerControl('kaomojiSendProb')?.addEventListener('input', function () {
    syncKaomojiProbUi(this.value);
});
stickerControl('kaomojiSaveBtn')?.addEventListener('click', function () {
    void saveKaomojiConfig(this);
});
