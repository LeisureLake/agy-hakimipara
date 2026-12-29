function buildRefImageSrc(id) {
    const sidecarObj = typeof window !== 'undefined' ? window.__CAT_SIDECAR__ || null : null;
    const token = (sidecarObj && sidecarObj.consoleToken) ||
        (typeof safeStorageGet === 'function' ? safeStorageGet('consoleToken') : '') ||
        '';
    const q = new URLSearchParams({ id: String(id || '') });
    if (token)
        q.set('token', token);
    return `/api/ref-images/image?${q.toString()}`;
}
function attachRefImageThumb(imgEl, id) {
    if (!imgEl || !id)
        return;
    imgEl.dataset.refId = String(id);
    const cached = refImageDataUrlCache.get(id);
    if (cached) {
        imgEl.src = cached;
        return;
    }
    const loadViaApi = () => {
        if (imgEl.dataset.fallbackTried === '1')
            return;
        imgEl.dataset.fallbackTried = '1';
        let task = refImageInflightMap.get(id);
        if (!task) {
            task = fetchChunkedImageDataUrl(`/api/ref-images/image?id=${encodeURIComponent(id)}&format=json`).finally(() => {
                refImageInflightMap.delete(id);
            });
            refImageInflightMap.set(id, task);
        }
        void task
            .then((r) => {
            if (r?.ok && r.dataUrl) {
                if (refImageDataUrlCache.size >= 120) {
                    const oldestKey = refImageDataUrlCache.keys().next().value;
                    if (oldestKey !== undefined)
                        refImageDataUrlCache.delete(oldestKey);
                }
                refImageDataUrlCache.set(id, r.dataUrl);
                if (imgEl.dataset.refId === String(id)) {
                    imgEl.src = r.dataUrl;
                }
            }
        })
            .catch(error => { if (error?.name !== 'AbortError')
            globalThis.noteFallback?.('v5-studio-editor:preview:studioImage'); });
    };
    if (window.__CAT_MCP_APP__) {
        loadViaApi();
        return;
    }
    imgEl.addEventListener('error', loadViaApi, { once: true });
    imgEl.src = buildRefImageSrc(id);
}
function createStudioActions(item, isSelf) {
    const ops = document.createElement('div');
    ops.className = 'row ref-img-ops';
    if ((item.category || 'character') === 'character' && !isSelf && !item.missing) {
        const selfBtn = document.createElement('button');
        selfBtn.type = 'button';
        selfBtn.className = 'small';
        selfBtn.textContent = '⭐ 设为主角';
        selfBtn.title = '设为猫猫本人主设图，看图秒认与自拍均使用此图';
        selfBtn.addEventListener('click', async () => {
            selfBtn.disabled = true;
            try {
                const r = await api('/api/ref-images/set-self', 'POST', { id: item.id });
                if (r?.ok) {
                    showConsoleToast(`⭐ 已将「${item.name}」设为猫猫本人主设图`);
                    void loadRefImages();
                }
                else {
                    showConsoleToast('❌ ' + (r?.error || '设置失败'));
                }
            }
            finally {
                selfBtn.disabled = false;
            }
        });
        ops.appendChild(selfBtn);
    }
    if ((item.category || 'character') !== 'outfit' && !item.missing) {
        const outfitBtn = document.createElement('button');
        outfitBtn.type = 'button';
        outfitBtn.className = 'small';
        outfitBtn.textContent = studioOutfitAction.label;
        outfitBtn.title = '从这张图中剥离人物与背景，单独提取纯白底服饰参考图';
        outfitBtn.addEventListener('click', () => {
            refOutfitSourceRefId = item.id;
            refOutfitPendingDataUrl = '';
            refOutfitPendingFileName = '';
            const srcEl = studioNode('refOutfitSourceLabel');
            const clrBtn = studioNode('refOutfitClearSourceBtn');
            const nameEl = studioNode('refOutfitName');
            const tagsEl = studioNode('refOutfitTags');
            const detailsEl = studioNode('refOutfitExtractDetails');
            if (srcEl)
                srcEl.textContent = `📚 库内原图：${item.name || item.id}`;
            if (clrBtn)
                clrBtn.hidden = false;
            if (nameEl && !nameEl.value.trim())
                nameEl.value = `${item.name || '同款'}·套装`;
            if (tagsEl && !tagsEl.value.trim())
                tagsEl.value = Array.isArray(item.tags) && item.tags.length ? item.tags.slice(0, 3).join(', ') : '';
            if (detailsEl) {
                detailsEl.open = true;
                detailsEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        });
        ops.appendChild(outfitBtn);
    }
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'small';
    toggleBtn.textContent = item.enabled !== false ? '⏸ 停用' : '▶ 启用';
    toggleBtn.addEventListener('click', async () => {
        toggleBtn.disabled = true;
        try {
            const r = await api('/api/ref-images/update', 'POST', { id: item.id, enabled: item.enabled === false });
            if (r?.ok)
                void loadRefImages();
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
    editBtn.textContent = '✎ 改标签';
    editBtn.addEventListener('click', async () => {
        const nextTags = await uiPrompt(`修改「${item.name}」的触发标签（逗号或空格分隔）：`, Array.isArray(item.tags) ? item.tags.join(', ') : '');
        if (nextTags === null)
            return;
        const nextNote = await uiPrompt(`修改「${item.name}」的参考说明（可留空）：`, item.note || '');
        if (nextNote === null)
            return;
        const r = await api('/api/ref-images/update', 'POST', { id: item.id, tags: nextTags, note: nextNote });
        if (r?.ok) {
            showConsoleToast('✅ 参考图信息已更新');
            void loadRefImages();
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '更新失败'));
        }
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'small is-subtle-danger';
    delBtn.textContent = '删除';
    delBtn.title = '删除此参考图';
    delBtn.addEventListener('click', async () => {
        if (!(await uiConfirm(`确定删除画图参考图「${item.name || item.id}」吗？`)))
            return;
        delBtn.disabled = true;
        try {
            const r = await api('/api/ref-images/delete', 'POST', { id: item.id });
            if (r?.ok) {
                refImageDataUrlCache.delete(item.id);
                showConsoleToast('🗑 已删除参考图');
                void loadRefImages();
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
    return ops;
}
async function loadRefImages() {
    const grid = studioNode('refImageGrid');
    if (!grid)
        return;
    void loadAgyStudioConfig();
    try {
        const r = await api('/api/ref-images');
        if (r?.ok) {
            renderRefImages(r.items, { total: r.total, enabledCount: r.enabledCount });
        }
        else {
            grid.innerHTML = `<div class="meta err">加载参考图失败：${esc(r?.error || '未知错误')}</div>`;
        }
    }
    catch (err) {
        grid.innerHTML = `<div class="meta err">加载参考图失败：${esc(err?.message ?? err)}</div>`;
    }
}
studioNode('refImageCatTabs')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-ref-cat]');
    if (!btn)
        return;
    refImageCurrentFilterCat = btn.dataset.refCat || 'all';
    renderRefImages(refImageLastPayload.items, refImageLastPayload);
});
studioNode('refImageResetSelfBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const r = await api('/api/ref-images/set-self', 'POST', { id: '' });
        if (r?.ok) {
            showConsoleToast('✅ 已恢复插件内置默认猫猫形象');
            await loadRefImages();
        }
        else {
            showConsoleToast('❌ ' + (r?.error || '恢复失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
studioNode('studioSaveCfgBtn')?.addEventListener('click', async function () {
    const msgEl = studioNode('studioCfgMsg');
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '保存中…';
        msgEl.className = 'meta';
    }
    try {
        const body = {
            autoSelfRefInImages: studioNode('studioAutoSelfRef')?.checked !== false,
            fallbackCli: studioNode('studioFallbackCli')?.checked === true,
            fallbackApi: studioNode('studioFallbackApi')?.checked === true,
            provider: studioNode('studioProvider')?.value || 'agy-native',
            proactiveStrategy: studioNode('studioProactiveStrategy')?.value || 'on_request',
            apiBaseUrl: studioNode('studioApiBaseUrl')?.value?.trim() || '',
            model: studioNode('studioModel')?.value?.trim() || 'gpt-image-2.6-flare',
            comfyuiBaseUrl: studioNode('studioComfyBaseUrl')?.value?.trim() || 'http://127.0.0.1:8188',
            comfyuiCheckpoint: studioNode('studioComfyCheckpoint')?.value?.trim() || '',
            comfyuiSteps: Number(studioNode('studioComfySteps')?.value || 20),
            comfyuiCfg: Number(studioNode('studioComfyCfg')?.value || 7),
            comfyuiNegativePrompt: studioNode('studioComfyNegPrompt')?.value?.trim() ?? '',
            comfyuiWorkflowJson: studioNode('studioComfyWorkflowJson')?.value?.trim() || '',
            imagegenGuard: {
                whitelistEnabled: studioNode('studioIgWhitelistEnabled')?.checked === true,
                ownerExempt: studioNode('studioIgOwnerExempt')?.checked !== false,
                allowGroups: studioNode('studioIgAllowGroups')?.value || '',
                allowPrivate: studioNode('studioIgAllowPrivate')?.value || '',
                sessionCooldownSec: Number(studioNode('studioIgCooldownSec')?.value || 0),
                sessionHourlyLimit: Number(studioNode('studioIgHourlyLimit')?.value || 0),
                globalDailyLimit: Number(studioNode('studioIgGlobalDailyLimit')?.value || 0),
                groupMemberDailyLimit: Number(studioNode('studioIgMemberDailyLimit')?.value || 0),
                perGroupUserLimits: studioNode('studioIgPerGroupUserLimits')?.value || '',
            },
        };
        const keyInput = studioNode('studioApiKey')?.value?.trim() || '';
        if (keyInput)
            body.apiKey = keyInput;
        const r = await api('/api/ref-images/studio-config', 'POST', body);
        if (r?.ok) {
            if (msgEl) {
                msgEl.textContent = '✅ 工作室设置已保存并生效';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✅ AGY 生图工作室设置已保存');
            await loadAgyStudioConfig();
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
studioNode('refImageRefreshBtn')?.addEventListener('click', () => void loadRefImages());
studioNode('refImagePickBtn')?.addEventListener('click', () => {
    studioNode('refImageFileInput')?.click();
});
studioNode('refImageFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const msgEl = studioNode('refImageMsg');
    const pickedEl = studioNode('refImagePickedName');
    try {
        if (file.size > 8 * 1024 * 1024) {
            if (msgEl) {
                msgEl.textContent = '❌ 单张参考图不能超过 8MB';
                msgEl.className = 'meta err';
            }
            return;
        }
        refImagePendingDataUrl = await readFileAsDataUrl(file);
        refImagePendingFileName = file.name || 'ref.png';
        if (pickedEl)
            pickedEl.textContent = `${refImagePendingFileName} (${Math.max(1, Math.round(file.size / 1024))}KB)`;
        const nameInput = studioNode('refImageName');
        if (nameInput && !nameInput.value.trim()) {
            nameInput.value = refImagePendingFileName.replace(/\.[^.]+$/, '').slice(0, 40);
        }
        if (msgEl) {
            msgEl.textContent = '';
            msgEl.className = 'meta';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ 读取图片失败：' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
studioNode('refImageAddBtn')?.addEventListener('click', async function () {
    const msgEl = studioNode('refImageMsg');
    const nameEl = studioNode('refImageName');
    const tagsEl = studioNode('refImageTags');
    const noteEl = studioNode('refImageNote');
    const catEl = studioNode('refImageCategory');
    const selfEl = studioNode('refImageIsSelf');
    const pickedEl = studioNode('refImagePickedName');
    const fileEl = studioNode('refImageFileInput');
    if (!refImagePendingDataUrl) {
        if (msgEl) {
            msgEl.textContent = '⚠ 请先点击「选择图片」选一张 PNG/JPG/WEBP 参考图';
            msgEl.className = 'meta err';
        }
        return;
    }
    const tags = tagsEl?.value?.trim() || '';
    const name = nameEl?.value?.trim() || '';
    if (!tags && !name) {
        if (msgEl) {
            msgEl.textContent = '⚠ 请至少填写名称或一个触发标签';
            msgEl.className = 'meta err';
        }
        return;
    }
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '上传中…';
        msgEl.className = 'meta';
    }
    try {
        const r = await api('/api/ref-images', 'POST', {
            name,
            category: catEl?.value || 'character',
            isSelf: selfEl?.checked === true,
            tags,
            note: noteEl?.value?.trim() || '',
            dataBase64: refImagePendingDataUrl,
            fileName: refImagePendingFileName,
        });
        if (r?.ok) {
            refImagePendingDataUrl = '';
            refImagePendingFileName = '';
            if (fileEl)
                fileEl.value = '';
            if (pickedEl)
                pickedEl.textContent = '未选文件';
            if (nameEl)
                nameEl.value = '';
            if (tagsEl)
                tagsEl.value = '';
            if (noteEl)
                noteEl.value = '';
            if (selfEl)
                selfEl.checked = false;
            if (msgEl) {
                msgEl.textContent = `✅ 已添加参考图「${r.item?.name || ''}」`;
                msgEl.className = 'meta ok';
            }
            showConsoleToast('🎨 已添加到 AGY 生图工作室');
            await loadRefImages();
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '上传失败');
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
        this.disabled = false;
    }
});
studioNode('refImageTestBtn')?.addEventListener('click', async function () {
    const input = studioNode('refImageTestInput')?.value?.trim() || '';
    const out = studioNode('refImageTestResult');
    if (!input) {
        if (out)
            out.textContent = '请输入测试描述词';
        return;
    }
    this.disabled = true;
    try {
        const r = await api('/api/ref-images/test-match', 'POST', { text: input });
        if (r?.ok) {
            const hits = Array.isArray(r.items) ? r.items : [];
            if (out) {
                out.textContent = hits.length
                    ? '✅ 将自动参考：' + hits.map((h) => `${h.name}(${(h.matchedTags || []).join('/')})`).join('、')
                    : '未命中任何已启用的参考图';
            }
        }
        else if (out) {
            out.textContent = '❌ ' + (r?.error || '试测失败');
        }
    }
    finally {
        this.disabled = false;
    }
});
function clearRefOutfitSourceSelection() {
    refOutfitSourceRefId = '';
    refOutfitPendingDataUrl = '';
    refOutfitPendingFileName = '';
    const fEl = studioNode('refOutfitFileInput');
    const lbl = studioNode('refOutfitSourceLabel');
    const clr = studioNode('refOutfitClearSourceBtn');
    if (fEl)
        fEl.value = '';
    if (lbl)
        lbl.textContent = '未选择源图';
    if (clr)
        clr.hidden = true;
}
studioNode('refOutfitPickBtn')?.addEventListener('click', () => {
    studioNode('refOutfitFileInput')?.click();
});
studioNode('refOutfitClearSourceBtn')?.addEventListener('click', clearRefOutfitSourceSelection);
studioNode('refOutfitFileInput')?.addEventListener('change', async (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const msgEl = studioNode('refOutfitMsg');
    const lblEl = studioNode('refOutfitSourceLabel');
    const clrBtn = studioNode('refOutfitClearSourceBtn');
    try {
        if (file.size > 10 * 1024 * 1024) {
            if (msgEl) {
                msgEl.textContent = '❌ 原图不能超过 10MB';
                msgEl.className = 'meta err';
            }
            return;
        }
        refOutfitPendingDataUrl = await readFileAsDataUrl(file);
        refOutfitPendingFileName = file.name || 'outfit-src.png';
        refOutfitSourceRefId = '';
        if (lblEl)
            lblEl.textContent = `${refOutfitPendingFileName} (${Math.max(1, Math.round(file.size / 1024))}KB)`;
        if (clrBtn)
            clrBtn.hidden = false;
        const nameEl = studioNode('refOutfitName');
        if (nameEl && !nameEl.value.trim()) {
            nameEl.value = `${refOutfitPendingFileName.replace(/\.[^.]+$/, '').slice(0, 32)}·套装`;
        }
        if (msgEl) {
            msgEl.textContent = '';
            msgEl.className = 'meta';
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ 读取图片失败：' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
});
studioNode('refOutfitExtractBtn')?.addEventListener('click', async function () {
    const msgEl = studioNode('refOutfitMsg');
    const wrapEl = studioNode('refOutfitResultWrap');
    const prevImg = studioNode('refOutfitPreviewImg');
    const infoEl = studioNode('refOutfitResultInfo');
    const saveBtn = studioNode('refOutfitSaveBtn');
    if (!refOutfitSourceRefId && !refOutfitPendingDataUrl) {
        if (msgEl) {
            msgEl.textContent = '⚠ 请先选择一张人物穿搭图，或点击下方卡片上的「👗 扒衣」';
            msgEl.className = 'meta err';
        }
        return;
    }
    const style = studioNode('refOutfitStyle')?.value || 'flatlay';
    const name = studioNode('refOutfitName')?.value?.trim() || '';
    const tags = studioNode('refOutfitTags')?.value?.trim() || '';
    const extraHint = studioNode('refOutfitExtraHint')?.value?.trim() || '';
    const includeAccessories = studioNode('refOutfitIncludeAcc')?.checked !== false;
    const autoSave = studioNode('refOutfitAutoSave')?.checked !== false;
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '⏳ 正在剥离人物背景并生成纯白底服饰参考图…';
        msgEl.className = 'meta';
    }
    try {
        const r = await api(studioOutfitAction.endpoint, 'POST', {
            ...(refOutfitSourceRefId
                ? { sourceRefId: refOutfitSourceRefId }
                : { dataBase64: refOutfitPendingDataUrl, fileName: refOutfitPendingFileName }),
            style,
            name,
            tags,
            extraHint,
            includeAccessories,
            autoSave,
            omitLargeInlinePreview: Boolean(window.__CAT_MCP_APP__ && autoSave),
        });
        if (!r?.ok) {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '提取失败');
                msgEl.className = 'meta err';
            }
            return;
        }
        if (wrapEl)
            wrapEl.hidden = false;
        if (prevImg) {
            if (r.previewDataUrl) {
                prevImg.src = r.previewDataUrl;
            }
            else if (r.item?.id) {
                prevImg.dataset.fallbackTried = '';
                attachRefImageThumb(prevImg, r.item.id);
            }
        }
        const engineLabel = r.engineLabel || '';
        if (r.saved) {
            refOutfitPreviewPayload = null;
            if (saveBtn)
                saveBtn.hidden = true;
            const savedTags = Array.isArray(r.item?.tags) ? r.item.tags.join(', ') : '';
            if (infoEl)
                infoEl.textContent = `✅ 已存进「👗 服饰」库：${r.item?.name || ''} · 触发标签：${savedTags || '无'} · 引擎：${engineLabel}`;
            if (msgEl) {
                msgEl.textContent = `✅ 提取并入库完成（${engineLabel}），生图时提到标签即可直接换装调用！`;
                msgEl.className = 'meta ok';
            }
            showConsoleToast('👗 服饰提取完成并已入库');
            clearRefOutfitSourceSelection();
            await loadRefImages();
        }
        else {
            refOutfitPreviewPayload = {
                dataBase64: r.previewDataUrl,
                name: r.suggestedName || name || '提取服饰',
                tags: Array.isArray(r.suggestedTags) ? r.suggestedTags.join(', ') : tags,
                note: r.suggestedNote || '',
            };
            if (saveBtn)
                saveBtn.hidden = false;
            if (infoEl)
                infoEl.textContent = `已生成纯白底服饰预览（引擎：${engineLabel}），确认无误可点右侧按钮存进「👗 服饰」库。`;
            if (msgEl) {
                msgEl.textContent = '✅ 预览已生成，可检查效果后点击保存入库';
                msgEl.className = 'meta ok';
            }
        }
    }
    catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
studioNode('refOutfitSaveBtn')?.addEventListener('click', async function () {
    if (!refOutfitPreviewPayload?.dataBase64)
        return;
    const msgEl = studioNode('refOutfitMsg');
    const infoEl = studioNode('refOutfitResultInfo');
    const name = studioNode('refOutfitName')?.value?.trim() || refOutfitPreviewPayload.name;
    const tags = studioNode('refOutfitTags')?.value?.trim() || refOutfitPreviewPayload.tags;
    this.disabled = true;
    try {
        const r = await api('/api/ref-images', 'POST', {
            name,
            category: 'outfit',
            isSelf: false,
            tags,
            note: refOutfitPreviewPayload.note,
            dataBase64: refOutfitPreviewPayload.dataBase64,
            fileName: 'outfit-extracted.png',
        });
        if (r?.ok) {
            refOutfitPreviewPayload = null;
            this.hidden = true;
            if (infoEl)
                infoEl.textContent = `✅ 已保存为「👗 服饰」：${r.item?.name || ''}`;
            if (msgEl) {
                msgEl.textContent = '✅ 已存入「👗 服饰」库，后续生图提到对应标签即可调用';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('👗 已存入服饰库');
            clearRefOutfitSourceSelection();
            await loadRefImages();
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '保存失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
