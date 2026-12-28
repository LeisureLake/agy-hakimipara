var slangPacksCache = [];
function renderSlangBuiltinPacks() {
    const row = slangNode('slangBuiltinPackRow');
    if (!row)
        return;
    if (!Array.isArray(slangPacksCache) || !slangPacksCache.length) {
        row.innerHTML = '<span class="meta">内置精选梗库加载中…</span>';
        return;
    }
    const packIcon = '<svg class="lg-sf-ico" style="width:13px;height:13px;vertical-align:-2px;margin-right:4px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>';
    row.innerHTML = slangPacksCache
        .map((p) => {
        const installed = Number(p.installedCount) || 0;
        const total = Number(p.count) || 0;
        const allIn = total > 0 && installed >= total;
        const badge = allIn ? `已入库 ${total}` : `${installed}/${total} 条`;
        return `<button type="button" class="small" data-slang-pack-id="${esc(p.id)}" title="${esc(p.description || '')}（示例：${esc((p.sampleTerms || []).join('、'))}）">${packIcon}${esc(p.name)} <span class="meta">(${esc(badge)})</span></button>`;
    })
        .join('');
}
async function refreshSlang() {
    try {
        const r = await api('/api/slang');
        slangEntriesCache = r.entries || [];
        if (Array.isArray(r.packs))
            slangPacksCache = r.packs;
        __slangCacheEpoch += 1;
        __slangRenderedSig = { candidate: '', confirmed: '', rejected: '' };
        renderSlangBuiltinPacks();
        renderSlangPanel({ force: true });
    }
    catch (e) {
        const box = slangNode('slangCandidateList');
        if (box)
            box.innerHTML = '<span class="meta">加载失败</span>';
    }
}
function openSlangModal(id, mode) {
    const e = slangEntriesCache.find((x) => x.id === id);
    if (!e)
        return;
    slangModalId = id;
    slangModalMode = mode;
    slangNode('slangModalTitle').textContent =
        mode === 'confirm' ? `确认黑话：${e.content}` : `编辑黑话：${e.content}`;
    slangNode('slangModalContent').textContent =
        mode === 'confirm'
            ? '你可以直接填写含义/用法并转正，也可以先交由 AI 深度联网考证，考证结果返回后在此处删改再确认。'
            : '修改后保存；候选不会转正，已确认仍保持已确认。';
    slangNode('slangModalMeaning').value = e.meaning || '';
    slangNode('slangModalUsage').value = e.usage || '';
    slangNode('slangModalExample').value = e.example || '';
    slangNode('slangModalRisk').value = e.risk || '';
    slangNode('slangModalSources').value = Array.isArray(e.sources) ? e.sources.join('\n') : '';
    slangNode('slangModalDirectConfirm').textContent = mode === 'confirm' ? '直接确认（转正）' : '保存修改';
    slangNode('slangModalSendResearch').style.display = mode === 'confirm' && e.status === 'candidate' ? '' : 'none';
    slangNode('slangModalOverlay').classList.add('open');
}
function closeSlangModal() {
    slangNode('slangModalOverlay').classList.remove('open');
    slangModalId = null;
}
function readSlangModalPayload() {
    return {
        meaning: slangNode('slangModalMeaning').value.trim(),
        usage: slangNode('slangModalUsage').value.trim(),
        example: slangNode('slangModalExample').value.trim(),
        risk: slangNode('slangModalRisk').value.trim(),
        sources: slangNode('slangModalSources')
            .value.split(/\n/)
            .map((s) => s.trim())
            .filter(Boolean),
    };
}
document
    .querySelectorAll('.slang-tab')
    .forEach((btn) => btn.addEventListener('click', () => setSlangTab(btn.dataset.slangTab)));
slangNode('slangCandidateSelectAll').addEventListener('change', (e) => {
    const list = slangEntriesCache.filter((x) => x.status === 'candidate');
    const q = getSlangSearch();
    const filtered = q ? list.filter((x) => slangSearchFields(x).includes(q)) : list;
    for (const x of filtered) {
        if (e.target.checked)
            slangSelected.add(x.id);
        else
            slangSelected.delete(x.id);
    }
    renderSlangPanel();
});
slangNode('slangConfirmedSelectAll').addEventListener('change', (e) => {
    const list = slangEntriesCache.filter((x) => x.status === 'confirmed');
    const q = getSlangSearch();
    const filtered = q ? list.filter((x) => slangSearchFields(x).includes(q)) : list;
    for (const x of filtered) {
        if (e.target.checked)
            slangSelected.add(x.id);
        else
            slangSelected.delete(x.id);
    }
    renderSlangPanel();
});
slangNode('slangRejectedSelectAll').addEventListener('change', (e) => {
    const list = slangEntriesCache.filter((x) => x.status === 'rejected');
    const q = getSlangSearch();
    const filtered = q ? list.filter((x) => slangSearchFields(x).includes(q)) : list;
    for (const x of filtered) {
        if (e.target.checked)
            slangSelected.add(x.id);
        else
            slangSelected.delete(x.id);
    }
    renderSlangPanel();
});
slangNode('slangBatchResearch').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('candidate');
    if (!ids.length) {
        uiAlert('请先勾选要研究的候选词');
        return;
    }
    const r = await api('/api/slang/research', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已提交 ${r.count} 条候选进行 AI 深度联网考证，完成后刷新查看结果` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok)
        refreshSlang();
});
slangNode('slangBatchConfirm').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('candidate');
    if (!ids.length) {
        uiAlert('请先勾选要确认的候选词');
        return;
    }
    if (!(await uiConfirm(`确定批量确认 ${ids.length} 条候选？缺少含义的会被跳过。`)))
        return;
    const r = await api('/api/slang/batch-confirm', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已确认 ${r.confirmedCount} 条，跳过 ${r.skippedCount} 条` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangBatchReject').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('candidate');
    if (!ids.length) {
        uiAlert('请先勾选要拒绝的候选词');
        return;
    }
    if (!(await uiConfirm(`确定拒绝 ${ids.length} 条候选？`)))
        return;
    const r = await api('/api/slang/batch-reject', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已拒绝 ${r.rejectedCount} 条` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangBatchDeleteCand').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('candidate');
    if (!ids.length) {
        uiAlert('请先勾选要删除的候选词');
        return;
    }
    if (!(await uiConfirm(`确定删除 ${ids.length} 条候选？此操作不可恢复！`)))
        return;
    const r = await api('/api/slang/batch-delete', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已删除 ${r.removedCount} 条候选` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangBatchDeleteConfirmed').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('confirmed');
    if (!ids.length) {
        uiAlert('请先勾选要删除的已确认词条');
        return;
    }
    if (!(await uiConfirm(`确定删除 ${ids.length} 条已确认黑话？此操作不可恢复！`)))
        return;
    const r = await api('/api/slang/batch-delete', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已删除 ${r.removedCount} 条已确认` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangBatchDeleteRejected').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('rejected');
    if (!ids.length) {
        uiAlert('请先勾选要删除的已拒绝词条');
        return;
    }
    if (!(await uiConfirm(`确定删除 ${ids.length} 条已拒绝词条？此操作不可恢复！`)))
        return;
    const r = await api('/api/slang/batch-delete', 'POST', { ids });
    setSlangMsg(r.ok ? `✅ 已删除 ${r.removedCount} 条已拒绝` : '❌ ' + (r.error || '失败'), r.ok);
    if (r.ok) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangBatchRestore').addEventListener('click', async () => {
    const ids = selectedIdsForStatus('rejected');
    if (!ids.length) {
        uiAlert('请先勾选要恢复的已拒绝词条');
        return;
    }
    let okCount = 0;
    for (const id of ids) {
        const r = await api(('/api/slang/' + id), 'PATCH', { status: 'candidate' });
        if (r.ok)
            okCount++;
    }
    setSlangMsg(`✅ 已恢复 ${okCount}/${ids.length} 条为候选`);
    if (okCount) {
        slangSelected.clear();
        refreshSlang();
    }
});
slangNode('slangModalDirectConfirm').addEventListener('click', async () => {
    if (!slangModalId)
        return;
    const payload = readSlangModalPayload();
    if (!payload.meaning) {
        uiAlert('请先填写含义，确认后才会注入 AI 上下文');
        return;
    }
    const e = slangEntriesCache.find((x) => x.id === slangModalId);
    if (!e)
        return;
    const path = slangModalMode === 'confirm' ? `/api/slang/${e.id}/confirm` : `/api/slang/${e.id}`;
    const r2 = await api(path, slangModalMode === 'confirm' ? 'POST' : 'PATCH', payload);
    if (!r2.ok)
        uiAlert(r2.error || '保存失败');
    setSlangMsg(r2.ok ? (slangModalMode === 'confirm' ? '✅ 已确认转正' : '✅ 已保存') : '❌ ' + (r2.error || '失败'), r2.ok);
    closeSlangModal();
    refreshSlang();
});
slangNode('slangModalSendResearch').addEventListener('click', async () => {
    if (!slangModalId)
        return;
    const r = await api('/api/slang/research', 'POST', { ids: [slangModalId] });
    setSlangMsg(r.ok
        ? `✅ 已送「${slangEntriesCache.find((x) => x.id === slangModalId)?.content || ''}」到 AGY 深度联网研究，稍后刷新查看结果`
        : '❌ ' + (r.error || '失败'), r.ok);
    closeSlangModal();
    refreshSlang();
});
slangNode('slangModalCancel').addEventListener('click', closeSlangModal);
slangNode('slangModalOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'slangModalOverlay')
        closeSlangModal();
});
slangNode('slangAdd').addEventListener('click', async () => {
    const content = slangNode('slangContent').value.trim();
    const meaning = slangNode('slangMeaning').value.trim();
    const usage = slangNode('slangUsage').value.trim();
    const example = slangNode('slangExample').value.trim();
    if (!content) {
        uiAlert('词条不能为空');
        return;
    }
    const r = await api('/api/slang', 'POST', { content, meaning, usage, example });
    slangNode('slangMsg').textContent = r.ok ? '✅ 已添加' : '❌ ' + (r.error || '失败');
    slangNode('slangMsg').className = r.ok ? 'meta ok' : 'meta err';
    if (r.ok) {
        slangNode('slangContent').value = '';
        slangNode('slangMeaning').value = '';
        slangNode('slangUsage').value = '';
        slangNode('slangExample').value = '';
        refreshSlang();
    }
});
slangNode('slangExtract').addEventListener('click', async () => {
    const r = await api('/api/slang/extract', 'POST', {});
    setSlangMsg(r.ok ? '✅ 已触发提取' : '❌ ' + (r.error || '失败'), r.ok);
});
slangNode('slangResearch').addEventListener('click', async () => {
    const r = await api('/api/slang/research', 'POST', {});
    setSlangMsg(r.ok ? '✅ 已触发研究 ' + r.count + ' 条' : '❌ ' + (r.error || '失败'), r.ok);
});
async function runSlangPackImport(packId, btn) {
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/slang/import', 'POST', { packId, autoEnableSlang: true });
        if (!r || !r.ok) {
            setSlangMsg('导入失败：' + (r?.error || '请稍后重试'), false);
            return;
        }
        if (Array.isArray(r.packs))
            slangPacksCache = r.packs;
        const autoNote = r.autoEnabled ? '（已自动开启黑话注入）' : '';
        setSlangMsg(`已导入${r.source || '精选梗库'}：新增 ${r.added || 0} 条，更新 ${r.updated || 0} 条，跳过已有 ${r.skippedDuplicate || 0} 条${autoNote}`, true);
        setSlangTab('confirmed', { animate: false });
        loadSlangConfig();
        refreshSlang();
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
slangNode('slangBuiltinPackRow')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-slang-pack-id]');
    if (!btn)
        return;
    runSlangPackImport(btn.dataset.slangPackId, btn);
});
slangNode('slangImportAllPacksBtn')?.addEventListener('click', (ev) => {
    runSlangPackImport('all', ev.currentTarget);
});
slangNode('slangEnableFullAutoBtn')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/slang/config', 'POST', {
            enabled: true,
            autoExtract: true,
            autoResearch: true,
            autoConfirm: true,
            onlineLookup: true,
            inferenceThresholds: [1, 3, 6],
        });
        setSlangMsg(r?.ok ? '已开启全自动学梗免审批 + 遇陌生梗自动联网秒查模式' : '开启失败：' + (r?.error || '未知错误'), Boolean(r?.ok));
        if (r?.ok)
            loadSlangConfig();
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
async function handleOnlineSlangQuickLookup(saveDirectly, btn) {
    const input = slangNode('slangOnlineLookupTerm');
    const term = String(input?.value || '').trim();
    if (!term) {
        uiAlert('请先输入要联网查询的新梗或黑话词条');
        return;
    }
    if (btn)
        btn.disabled = true;
    setSlangMsg(`正在联网检索「${term}」的梗释义…`, true);
    try {
        const r = await api('/api/slang/lookup-online', 'POST', { term, save: saveDirectly });
        if (!r || !r.ok) {
            setSlangMsg(r?.error || '暂未检索到明确梗释义，可在下方手动添加', false);
            return;
        }
        if (saveDirectly && r.saved) {
            if (input)
                input.value = '';
            setSlangMsg(`联网查梗成功：「${r.term}」已直接免审入库（${(r.suggestedMeaning || '').slice(0, 60)}）`, true);
            setSlangTab('confirmed', { animate: false });
            loadSlangConfig();
            refreshSlang();
        }
        else {
            const cEl = slangNode('slangContent');
            const mEl = slangNode('slangMeaning');
            if (cEl)
                cEl.value = r.term || term;
            if (mEl)
                mEl.value = r.suggestedMeaning || '';
            setSlangMsg(`已检索到「${r.term}」参考释义并填入下方表单，可核对微调后点添加入库`, true);
        }
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
slangNode('slangOnlineLookupSaveBtn')?.addEventListener('click', (ev) => {
    handleOnlineSlangQuickLookup(true, ev.currentTarget);
});
slangNode('slangOnlineLookupPreviewBtn')?.addEventListener('click', (ev) => {
    handleOnlineSlangQuickLookup(false, ev.currentTarget);
});
slangNode('slangBatchImportFile')?.addEventListener('change', (ev) => {
    const file = ev.target?.files?.[0];
    if (!file)
        return;
    const reader = new FileReader();
    reader.onload = () => {
        const area = slangNode('slangBatchImportText');
        if (area)
            area.value = String(reader.result || '');
    };
    reader.readAsText(file, 'utf-8');
});
slangNode('slangBatchImportSubmitBtn')?.addEventListener('click', async (ev) => {
    const area = slangNode('slangBatchImportText');
    const rawText = String(area?.value || '').trim();
    if (!rawText) {
        uiAlert('请先粘贴或选择要导入的梗库文本 / JSON 内容');
        return;
    }
    const overwrite = slangNode('slangBatchImportOverwrite')?.checked === true;
    const btn = ev.currentTarget;
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/slang/import', 'POST', { rawText, overwrite, autoEnableSlang: true });
        if (!r || !r.ok) {
            setSlangMsg('批量导入失败：' + (r?.error || '未解析出有效词条'), false);
            return;
        }
        if (area)
            area.value = '';
        setSlangMsg(`批量导入完成：新增 ${r.added || 0} 条，更新 ${r.updated || 0} 条，跳过重复 ${r.skippedDuplicate || 0} 条`, true);
        setSlangTab('confirmed', { animate: false });
        loadSlangConfig();
        refreshSlang();
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
slangNode('slangExportJsonBtn')?.addEventListener('click', async () => {
    const r = await api('/api/slang/export?status=confirmed');
    if (!r || !r.ok) {
        setSlangMsg('导出失败：' + (r?.error || '未知错误'), false);
        return;
    }
    const blob = new Blob([JSON.stringify({ entries: r.entries || [] }, null, 2)], {
        type: 'application/json;charset=utf-8',
    });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = `hakimi-slang-pack-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
    setSlangMsg(`已导出 ${r.count || 0} 条已确认梗词条 JSON`, true);
});
