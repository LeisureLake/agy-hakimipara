function slangNode(id) {
    return document.getElementById(id);
}
let slangEntriesCache = [];
let slangSelected = new Set();
let slangActiveTab = 'candidate';
let slangModalId = null;
let slangModalMode = 'confirm'; // confirm | edit
function slangStatusLabel(status) {
    return { candidate: '候选', confirmed: '已确认', rejected: '已拒绝' }[status] || esc(status);
}
function slangStatusClass(status) {
    return { candidate: 'pill b', confirmed: 'pill g', rejected: 'pill r' }[status] || 'pill';
}
function slangSourceLabel(e) {
    if (e.source === 'manual')
        return '手动';
    if (Array.isArray(e.evidence) && e.evidence.some((ev) => ev.sender === 'AI提交'))
        return 'AI提交';
    return '自动提取';
}
function slangEvidenceHtml(e) {
    return Array.isArray(e.evidence) && e.evidence.length
        ? e.evidence
            .slice(-2)
            .map((ev) => `<span class="meta">${esc(String(ev.sender || '未知'))}：${esc(String(ev.text || '').slice(0, 30))}</span>`)
            .join('<br>')
        : '<span class="meta">—</span>';
}
function slangSourcesHtml(e) {
    return Array.isArray(e.sources) && e.sources.length
        ? e.sources
            .slice(0, 5)
            .map((s) => `<span class="meta">🔗 ${esc(s)}</span>`)
            .join('<br>')
        : '';
}
function slangSearchFields(e) {
    return [
        e.content,
        e.meaning,
        e.usage,
        e.example,
        e.risk,
        Array.isArray(e.sources) ? e.sources.join(' ') : '',
        Array.isArray(e.evidence) ? e.evidence.map((x) => x.text || '').join(' ') : '',
    ]
        .join(' ')
        .toLowerCase();
}
function getSlangLimit() {
    const id = slangActiveTab === 'candidate'
        ? 'slangLimitCand'
        : slangActiveTab === 'confirmed'
            ? 'slangLimitConfirmed'
            : 'slangLimitRejected';
    return Math.max(10, Number(slangNode(id)?.value) || 100);
}
function getSlangSearch() {
    const id = slangActiveTab === 'candidate'
        ? 'slangSearchCand'
        : slangActiveTab === 'confirmed'
            ? 'slangSearchConfirmed'
            : 'slangSearchRejected';
    return String(slangNode(id)?.value || '')
        .trim()
        .toLowerCase();
}
function selectedIdsForStatus(status) {
    return [...slangSelected].filter((id) => slangEntriesCache.some((e) => e.id === id && e.status === status));
}
function setSlangMsg(text, ok = true) {
    const msg = slangNode('slangMsg');
    if (!msg)
        return;
    msg.textContent = text;
    msg.className = ok ? 'meta ok' : 'meta err';
}
function syncSlangTabIndicator() {
    const bar = document.querySelector('.slang-tabs');
    if (!bar)
        return;
    if (bar.__lgSeg) {
        bar.__lgSeg.sync();
        return;
    }
    const activeBtn = bar.querySelector('.slang-tab.active');
    if (!activeBtn || activeBtn.offsetParent === null)
        return;
    bar.classList.add('has-slider');
    bar.style.setProperty('--slang-x', `${activeBtn.offsetLeft}px`);
    bar.style.setProperty('--slang-w', `${activeBtn.offsetWidth}px`);
}
var __slangTabDeferTimer = 0;
function setSlangTab(tab, { animate = true } = {}) {
    const prevTab = slangActiveTab || 'candidate';
    slangActiveTab = tab;
    if (__slangTabDeferTimer) {
        clearTimeout(__slangTabDeferTimer);
        __slangTabDeferTimer = 0;
    }
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(['candidate', 'confirmed', 'rejected'], prevTab, tab)
        : { dir: 1, span: 1, changed: prevTab !== tab };
    document.querySelectorAll('.slang-tab').forEach((btn) => {
        const on = btn.dataset.slangTab === tab;
        btn.classList.toggle('active', on);
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', String(on));
    });
    // Read-Before-Write：先在面板切换前读取标签布局启动滑块
    syncSlangTabIndicator();
    const allPanels = Array.from(document.querySelectorAll('.slang-panel'));
    const prevPanels = allPanels.filter((p) => p.classList.contains('active'));
    let activePanel = null;
    const onSlangPage = typeof currentConsolePage === 'string' && currentConsolePage === 'slang';
    const shouldAnim = Boolean(animate && onSlangPage && motion.changed && typeof window.transitionSubTabPanels === 'function');
    const applyDom = () => {
        const activeId = 'slangPanel' + tab[0].toUpperCase() + tab.slice(1);
        allPanels.forEach((panel) => {
            const on = panel.id === activeId;
            panel.classList.toggle('active', on);
            if (on)
                activePanel = panel;
        });
        const q = getSlangSearch();
        const limit = getSlangLimit();
        const sig = `${__slangCacheEpoch}|${tab}|${q}|${limit}|${slangEntriesCache.length}`;
        if (shouldAnim && __slangRenderedSig[tab] !== sig && slangEntriesCache.length > 24) {
            __slangTabDeferTimer = setTimeout(() => {
                __slangTabDeferTimer = 0;
                if (slangActiveTab === tab)
                    renderSlangPanel();
            }, 165);
        }
        else {
            renderSlangPanel();
        }
    };
    if (shouldAnim) {
        window.transitionSubTabPanels({
            prevEls: prevPanels,
            nextEls: () => [activePanel].filter((p) => Boolean(p)),
            dir: motion.dir,
            span: motion.span,
            hostCard: null,
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
}
function syncSlangBatchBar(status) {
    const barId = status === 'candidate'
        ? 'slangCandBatchBar'
        : status === 'confirmed'
            ? 'slangConfirmedBatchBar'
            : 'slangRejectedBatchBar';
    const countId = status === 'candidate'
        ? 'slangCandSelCount'
        : status === 'confirmed'
            ? 'slangConfirmedSelCount'
            : 'slangRejectedSelCount';
    const bar = slangNode(barId);
    const cntEl = slangNode(countId);
    const selCount = selectedIdsForStatus(status).length;
    if (cntEl)
        cntEl.textContent = `已选 ${selCount} 项`;
    if (bar)
        bar.hidden = selCount === 0;
}
function updateSlangSelectAll(status) {
    const id = status === 'candidate'
        ? 'slangCandidateSelectAll'
        : status === 'confirmed'
            ? 'slangConfirmedSelectAll'
            : 'slangRejectedSelectAll';
    const el = slangNode(id);
    const list = slangEntriesCache.filter((e) => e.status === status);
    const q = getSlangSearch();
    const filtered = q ? list.filter((e) => slangSearchFields(e).includes(q)) : list;
    if (el) {
        el.checked = filtered.length > 0 && filtered.every((e) => slangSelected.has(e.id));
        el.indeterminate = filtered.some((e) => slangSelected.has(e.id)) && !el.checked;
    }
    syncSlangBatchBar(status);
}
function ensureSlangListDelegation(box) {
    if (!box || box.__catSlangDelegated)
        return;
    box.__catSlangDelegated = true;
    box.addEventListener('change', (ev) => {
        const cb = ev.target?.closest?.('[data-slang-select]');
        if (!cb)
            return;
        const id = cb.dataset.slangSelect;
        if (cb.checked)
            slangSelected.add(id);
        else
            slangSelected.delete(id);
        updateSlangSelectAll(box.dataset.slangStatus || slangActiveTab);
    });
    box.addEventListener('click', async (ev) => {
        const confirmBtn = ev.target?.closest?.('[data-slang-confirm]');
        if (confirmBtn) {
            openSlangModal(confirmBtn.dataset.slangConfirm, 'confirm');
            return;
        }
        const editBtn = ev.target?.closest?.('[data-slang-edit]');
        if (editBtn) {
            openSlangModal(editBtn.dataset.slangEdit, 'edit');
            return;
        }
        const rejectBtn = ev.target?.closest?.('[data-slang-reject]');
        if (rejectBtn) {
            const r2 = await api(('/api/slang/' + rejectBtn.dataset.slangReject + '/reject'), 'POST', {});
            if (!r2.ok)
                uiAlert(r2.error || '拒绝失败');
            setSlangMsg(r2.ok ? '✅ 已拒绝' : '❌ ' + (r2.error || '失败'), r2.ok);
            refreshSlang();
            return;
        }
        const restoreBtn = ev.target?.closest?.('[data-slang-restore]');
        if (restoreBtn) {
            const e = slangEntriesCache.find((x) => x.id === restoreBtn.dataset.slangRestore);
            if (!e)
                return;
            const r2 = await api(('/api/slang/' + e.id), 'PATCH', { status: 'candidate' });
            if (!r2.ok)
                uiAlert(r2.error || '恢复失败');
            setSlangMsg(r2.ok ? '✅ 已恢复为候选' : '❌ ' + (r2.error || '失败'), r2.ok);
            refreshSlang();
            return;
        }
        const delBtn = ev.target?.closest?.('[data-slang-del]');
        if (delBtn) {
            if (!(await uiConfirm('确定删除该黑话？')))
                return;
            const id = delBtn.dataset.slangDel;
            const r2 = await api(('/api/slang/' + id), 'DELETE', {});
            if (!r2.ok)
                uiAlert(r2.error || '删除失败');
            setSlangMsg(r2.ok ? '✅ 已删除' : '❌ ' + (r2.error || '失败'), r2.ok);
            slangSelected.delete(id);
            refreshSlang();
        }
    });
}
var __slangCacheEpoch = 1;
var __slangRenderedSig = { candidate: '', confirmed: '', rejected: '' };
var __slangSearchTimer = 0;
function syncSlangRenderedCheckboxes(box) {
    if (!box || typeof box.querySelectorAll !== 'function')
        return;
    box.querySelectorAll('input[data-slang-select]').forEach((cb) => {
        cb.checked = slangSelected.has(cb.dataset.slangSelect);
    });
}
function renderSlangPanel(opts) {
    const force = Boolean(opts && typeof opts === 'object' && !('target' in opts) && opts.force);
    const status = slangActiveTab;
    const containerId = status === 'candidate'
        ? 'slangCandidateList'
        : status === 'confirmed'
            ? 'slangConfirmedList'
            : 'slangRejectedList';
    const countMetaId = status === 'candidate'
        ? 'slangCandCountMeta'
        : status === 'confirmed'
            ? 'slangConfirmedCountMeta'
            : 'slangRejectedCountMeta';
    const countMetaEl = slangNode(countMetaId);
    const box = slangNode(containerId);
    if (!box)
        return;
    box.dataset.slangStatus = status;
    ensureSlangListDelegation(box);
    const q = getSlangSearch();
    const limit = getSlangLimit();
    const sig = `${__slangCacheEpoch}|${status}|${q}|${limit}|${slangEntriesCache.length}`;
    // 切换标签或点击全选时若该分栏词条表格未发生任何增删改或搜索变化，仅原地同步勾选态，跳过数千节点 innerHTML 重建（<0.05ms 零掉帧）
    if (!force && __slangRenderedSig[status] === sig && box.querySelector?.('.slang-table, .empty-state')) {
        syncSlangRenderedCheckboxes(box);
        updateSlangSelectAll(status);
        return;
    }
    __slangRenderedSig[status] = sig;
    const list = slangEntriesCache.filter((e) => e.status === status);
    const filtered = q ? list.filter((e) => slangSearchFields(e).includes(q)) : list;
    if (!filtered.length) {
        if (countMetaEl)
            countMetaEl.textContent = '共 0 条';
        const emptyTitle = list.length
            ? '没有符合条件的词条'
            : status === 'candidate'
                ? '暂无候选黑话'
                : status === 'confirmed'
                    ? '暂无已确认黑话'
                    : '暂无已拒绝词条';
        const emptyDesc = list.length
            ? '试试清空搜索关键词或切换到其他状态页签。'
            : status === 'candidate'
                ? '等待自动提取、AI 提交，或在下方手动添加黑话词条。'
                : '当前分类还没有记录。';
        const sfBook = '<svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></svg>';
        box.innerHTML = `<div class="empty-state is-compact"><div class="empty-state-icon">${sfBook}</div><strong>${esc(emptyTitle)}</strong><div class="empty-state-desc">${esc(emptyDesc)}</div></div>`;
        updateSlangSelectAll(status);
        return;
    }
    const shown = filtered.slice(0, limit);
    if (countMetaEl) {
        countMetaEl.textContent =
            filtered.length > shown.length ? `显示 ${shown.length} / ${filtered.length} 条` : `共 ${filtered.length} 条`;
    }
    let html = '<table class="slang-table"><thead><tr>' +
        '<th class="slang-col-sel">选择</th>' +
        '<th class="slang-col-term">词条</th>' +
        '<th class="slang-col-count">次数</th>' +
        '<th class="slang-col-source">来源</th>' +
        '<th class="slang-col-meaning">含义 / 用法</th>' +
        '<th class="slang-col-evidence">语境证据</th>' +
        '<th class="slang-col-actions">操作</th>' +
        '</tr></thead><tbody>';
    for (const e of shown) {
        const meaning = e.meaning
            ? esc(e.meaning)
            : status === 'candidate'
                ? '<span class="meta">待研究</span>'
                : '<span class="meta">无</span>';
        const checked = slangSelected.has(e.id) ? ' checked' : '';
        const srcHtml = slangSourcesHtml(e);
        const escapedId = esc(e.id);
        const actions = [];
        if (status === 'candidate') {
            actions.push(`<button type="button" class="small slang-confirm-pill" data-slang-confirm="${escapedId}">确认</button>`);
            actions.push(`<button type="button" class="small" data-slang-edit="${escapedId}">编辑</button>`);
            actions.push(`<button type="button" class="small" data-slang-reject="${escapedId}">拒绝</button>`);
        }
        else if (status === 'confirmed') {
            actions.push(`<button type="button" class="small" data-slang-edit="${escapedId}">编辑</button>`);
        }
        else {
            actions.push(`<button type="button" class="small" data-slang-restore="${escapedId}">恢复候选</button>`);
        }
        actions.push(`<button type="button" class="small is-subtle-danger" data-slang-del="${escapedId}">删</button>`);
        const goodCnt = Number(e.goodCount) || 0;
        const coldCnt = Number(e.coldCount) || 0;
        const isColdDemoted = goodCnt + coldCnt >= 2 && coldCnt >= goodCnt * 1.5 + 1.5;
        const reactionHtml = goodCnt + coldCnt > 0
            ? `<br><span class="meta">接梗 +${goodCnt} / 冷场 ${coldCnt}</span>${isColdDemoted ? ' <span class="pill y" title="连续冷场后日常自动隐藏不硬刷，仅对方主动提起时带出释义">冷场降权</span>' : ''}`
            : '';
        html += `<tr>
      <td class="slang-col-sel"><input type="checkbox" data-slang-select="${escapedId}"${checked}></td>
      <td class="slang-col-term"><b>${esc(e.content)}</b><br><span class="${slangStatusClass(status)}">${slangStatusLabel(status)}</span>${reactionHtml}</td>
      <td class="slang-col-count">${esc(e.count)}</td>
      <td class="slang-col-source">${esc(slangSourceLabel(e))}</td>
      <td class="slang-col-meaning">${meaning}${e.usage ? '<br><span class="meta">用法：' + esc(e.usage) + '</span>' : ''}${e.example ? '<br><span class="meta">例：' + esc(e.example) + '</span>' : ''}${e.risk ? '<br><span class="meta">风险：' + esc(e.risk) + '</span>' : ''}${srcHtml ? '<br>' + srcHtml : ''}</td>
      <td class="slang-col-evidence">${slangEvidenceHtml(e)}</td>
      <td class="slang-col-actions"><div class="slang-actions">${actions.join('')}</div></td>
    </tr>`;
    }
    withPreservedScroll(box, () => {
        box.innerHTML = html + '</tbody></table>';
    });
    updateSlangSelectAll(status);
}
function scheduleDebouncedSlangSearch() {
    if (__slangSearchTimer)
        clearTimeout(__slangSearchTimer);
    __slangSearchTimer = setTimeout(() => {
        __slangSearchTimer = 0;
        renderSlangPanel();
    }, 110);
}
slangNode('slangSearchCand').addEventListener('input', scheduleDebouncedSlangSearch);
slangNode('slangSearchConfirmed').addEventListener('input', scheduleDebouncedSlangSearch);
slangNode('slangSearchRejected').addEventListener('input', scheduleDebouncedSlangSearch);
slangNode('slangLimitCand').addEventListener('change', renderSlangPanel);
slangNode('slangLimitConfirmed').addEventListener('change', renderSlangPanel);
slangNode('slangLimitRejected').addEventListener('change', renderSlangPanel);
function loadSlangConfig() {
    api('/api/slang')
        .then((r) => {
        const c = r.config || {};
        if (Array.isArray(r.packs)) {
            slangPacksCache = r.packs;
            renderSlangBuiltinPacks();
        }
        slangNode('slangEnabled').checked = c.enabled === true;
        const autoExtEl = slangNode('slangAutoExtract');
        if (autoExtEl)
            autoExtEl.checked = c.autoExtract === true;
        slangNode('slangExtractMin').value = String(c.extractMinMessages ?? 30);
        slangNode('slangCooldown').value = String(c.extractCooldownMs ?? 1800000);
        slangNode('slangThresholds').value = (c.inferenceThresholds || [3, 6, 12]).join(', ');
        slangNode('slangInjectMax').value = String(c.injectMax ?? 8);
        const { learnerModel = '' } = c;
        slangNode('slangLearnerModel').value = learnerModel;
        slangNode('slangPruneStale').checked = c.pruneStale === true;
        slangNode('slangLearnerPreset').value = c.learnerPreset || 'qq-chat';
        slangNode('slangWorkspaceTitle').value = c.workspaceTitle || 'QQ 黑话学习';
        slangNode('slangAutoResearch').checked = c.autoResearch === true;
        const autoConfirmEl = slangNode('slangAutoConfirm');
        if (autoConfirmEl)
            autoConfirmEl.checked = c.autoConfirm === true;
        const onlineLookupEl = slangNode('slangOnlineLookup');
        if (onlineLookupEl)
            onlineLookupEl.checked = c.onlineLookup !== false;
        if (typeof window.syncV2HubSlangCfg === 'function')
            window.syncV2HubSlangCfg(c);
        else if (typeof v2HubSlangCfg !== 'undefined') {
            v2HubSlangCfg = c;
            if (typeof renderV2FeatureHub === 'function')
                renderV2FeatureHub();
            else if (typeof renderSlangQuickSwitches === 'function')
                renderSlangQuickSwitches();
        }
    })
        .catch(error => { if (error?.name !== 'AbortError')
        globalThis.noteFallback?.('slang-security:refresh:slangSettings'); });
}
slangNode('slangConfigSave').addEventListener('click', async () => {
    const r = await api('/api/slang/config', 'POST', {
        enabled: slangNode('slangEnabled').checked,
        autoExtract: slangNode('slangAutoExtract')?.checked === true,
        extractMinMessages: Number(slangNode('slangExtractMin').value) || 30,
        extractCooldownMs: Number(slangNode('slangCooldown').value) || 1800000,
        inferenceThresholds: slangNode('slangThresholds')
            .value.split(/[,，\s]+/)
            .map(Number)
            .filter(Boolean),
        injectMax: Number(slangNode('slangInjectMax').value) || 8,
        learnerModel: slangNode('slangLearnerModel').value.trim(),
        pruneStale: slangNode('slangPruneStale').checked,
        learnerPreset: slangNode('slangLearnerPreset').value.trim(),
        workspaceTitle: slangNode('slangWorkspaceTitle').value.trim(),
        autoResearch: slangNode('slangAutoResearch').checked,
        autoConfirm: slangNode('slangAutoConfirm')?.checked === true,
        onlineLookup: slangNode('slangOnlineLookup') ? slangNode('slangOnlineLookup').checked : true,
    });
    const msg = slangNode('slangConfigMsg');
    msg.textContent = r.ok ? '已保存黑话参数' : '保存失败：' + (r.error || '未知错误');
    msg.className = r.ok ? 'meta ok' : 'meta err';
    if (r.ok)
        loadSlangConfig();
});
function loadSecurity() {
    api('/api/security')
        .then((r) => {
        slangNode('secInterceptNotify').checked = r.security?.interceptNotify !== false;
        const ownerNotifyEl = slangNode('secInterceptNotifyOwner');
        if (ownerNotifyEl)
            ownerNotifyEl.checked = r.security?.interceptNotifyOwner !== false;
        const polSel = slangNode('secNormalSessionPolicy');
        if (polSel) {
            polSel.value = r.security?.normalSessionPolicy === 'conservative' ? 'conservative' : 'permissive';
        }
        // state/ 的 ACL 是否收紧（Windows 上需要管理员权限，未提权时会失败）。
        // 明确警示 + 给出可复制的命令，而不是让用户以为已经安全。
        const warn = slangNode('stateDirWarn');
        const hardened = r.stateDir?.hardened;
        if (hardened === false) {
            slangNode('stateDirPath').textContent = r.stateDir?.path || 'state/';
            slangNode('stateDirCmd').textContent = r.stateDir?.manualCommand || '';
            warn.style.display = '';
        }
        else {
            warn.style.display = 'none';
        }
    })
        .catch(error => { if (error?.name !== 'AbortError')
        globalThis.noteFallback?.('slang-security:refresh:securityState'); });
}
slangNode('secSave').addEventListener('click', async () => {
    const polSel = slangNode('secNormalSessionPolicy');
    const ownerNotifyEl = slangNode('secInterceptNotifyOwner');
    const r = await api('/api/security', 'POST', {
        interceptNotify: slangNode('secInterceptNotify').checked,
        ...(ownerNotifyEl ? { interceptNotifyOwner: ownerNotifyEl.checked } : {}),
        ...(polSel ? { normalSessionPolicy: polSel.value } : {}),
    });
    const msg = slangNode('secMsg');
    msg.textContent = r.ok ? '✅ 已保存' : '❌ ' + (r.error || '失败');
    msg.className = r.ok ? 'meta ok' : 'meta err';
    if (r.ok)
        loadSecurity();
});
slangNode('stateDirReharden').addEventListener('click', async () => {
    const msg = slangNode('stateDirMsg');
    msg.textContent = '检测中…';
    const r = await api('/api/security', 'POST', { rehardenStateDir: true });
    msg.textContent =
        r.hardened === true ? '✅ 权限已收紧' : '❌ 仍未收紧（改 ACL 需要管理员权限；请按上面两种做法之一操作后复检）';
    msg.className = r.hardened === true ? 'meta ok' : 'meta err';
    loadSecurity();
});
async function changeConsoleToken(generate) {
    const input = slangNode('consoleTokenInput');
    const msg = slangNode('consoleTokenMsg');
    const token = generate ? '' : input.value.trim();
    if (!generate && token && token.length < 16) {
        msg.textContent = '❌ 令牌至少需要 16 位';
        msg.className = 'meta err';
        return;
    }
    const r = await api('/api/console/token', 'POST', { token });
    if (!r.ok) {
        msg.textContent = '❌ ' + (r.error || '修改失败');
        msg.className = 'meta err';
        return;
    }
    // 保存到安全存储，当前页面继续使用新令牌并同步 401 登录页缓存键
    safeStorageSet('consoleToken', r.token);
    safeStorageSet('qq_bridge_console_token', r.token);
    input.value = r.token;
    msg.textContent = r.generated ? '已生成随机令牌，当前页面已自动使用。可点击显示后复制。' : '已保存新令牌';
    msg.className = 'meta ok';
    if (typeof reconnectLiveStreamNow === 'function')
        reconnectLiveStreamNow();
}
slangNode('consoleTokenSave').addEventListener('click', () => changeConsoleToken(false));
slangNode('consoleTokenRandom').addEventListener('click', () => changeConsoleToken(true));
function renderRemoteTaskStatus(cfg, st) {
    const badge = slangNode('rtStatusBadge');
    const bodyWrap = slangNode('rtConfigBody');
    const listEl = slangNode('rtTaskList');
    const prewarmBtn = slangNode('rtPrewarmBtn');
    if (!badge || !listEl)
        return;
    const enabled = cfg?.enabled === true;
    if (bodyWrap)
        bodyWrap.style.opacity = enabled ? '1' : '0.62';
    if (prewarmBtn)
        prewarmBtn.disabled = !enabled;
    const readyModels = Array.isArray(st?.standbyModelsReady) ? st.standbyModelsReady : [];
    const tasks = Array.isArray(st?.tasks) ? st.tasks : [];
    const pendingDecs = Array.isArray(st?.pendingDecisions) ? st.pendingDecisions : [];
    const runningCnt = tasks.filter((t) => t && t.status === 'running').length;
    if (!enabled) {
        badge.textContent = '物理已断电 · MCP 已卸载';
        badge.className = 'pill b';
    }
    else if (runningCnt > 0) {
        badge.textContent = `运行中 ${runningCnt} · 待拍板 ${pendingDecs.length}`;
        badge.className = 'pill g';
    }
    else {
        badge.textContent =
            readyModels.length > 0
                ? `已开启 · 预热池就绪 (${readyModels.join(',')})`
                : `已开启 · 默认 ${cfg?.model || 'pro'}`;
        badge.className = 'pill g';
    }
    if (!enabled && tasks.length === 0) {
        listEl.textContent =
            '当前处于物理关闭状态（入站 /agy · #agy 不拦截，备用池 0 占用，qq_remote_task 工具已从 MCP 卸载）。';
        return;
    }
    if (tasks.length === 0) {
        listEl.textContent = `暂无近期远程任务记录。主人在 QQ 发「/agy 任务」${cfg?.allowWechat ? '或在微信发「#agy 任务」' : ''}即可派单。`;
        return;
    }
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
    const rowsHtml = tasks
        .slice(0, 8)
        .map((t) => {
        const taintHtml = t.tainted
            ? `<span class="pill y" style="font-size:11px;padding:1px 6px" title="${esc((t.taintReasons || []).join(', '))}">污染保护 (${esc((t.taintReasons || []).slice(0, 2).join(','))})</span>`
            : '<span class="meta">纯净私聊</span>';
        const stPill = t.status === 'running'
            ? '<span class="pill b" style="font-size:11px;padding:1px 6px">执行中</span>'
            : t.status === 'completed'
                ? '<span class="pill g" style="font-size:11px;padding:1px 6px">已完成</span>'
                : t.status === 'cancelled'
                    ? '<span class="pill" style="font-size:11px;padding:1px 6px">已中止</span>'
                    : '<span class="pill r" style="font-size:11px;padding:1px 6px">失败</span>';
        const stopBtn = t.status === 'running'
            ? ` <button type="button" class="small is-subtle-danger" data-rt-cancel="${esc(t.taskId)}" style="padding:1px 7px;font-size:11.5px">中止</button>`
            : '';
        return (`<div class="rt-task-row">` +
            `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap"><b>${esc(t.taskId)}</b> <span class="meta">[${esc(t.model)}]</span> <code>${esc(t.originKey)}</code> ${stPill} ${taintHtml}</span>` +
            `<span>预热:${esc(t.standbySource || '—')}${stopBtn}</span>` +
            `</div>`);
    })
        .join('');
    listEl.innerHTML = rowsHtml;
    listEl.querySelectorAll('[data-rt-cancel]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const tid = btn.getAttribute('data-rt-cancel');
            if (!tid)
                return;
            btn.disabled = true;
            const r = await api('/api/remote-task/cancel', 'POST', { taskId: tid });
            const msg = slangNode('rtSaveMsg');
            if (msg) {
                msg.textContent = r.ok ? `已中止 ${tid}` : r.error || '中止失败';
                msg.className = r.ok ? 'meta ok' : 'meta err';
            }
            void loadRemoteTaskPanel({ fillForm: false });
        });
    });
}
let __rtCachedAvailableModels = [];
function populateRemoteTaskModelSelect(selectedModel = '', incomingModels = null) {
    const modelEl = slangNode('rtModel');
    if (!modelEl)
        return;
    if (Array.isArray(incomingModels) && incomingModels.length > 0) {
        __rtCachedAvailableModels = incomingModels;
    }
    const catalog = (__rtCachedAvailableModels.length > 0 ? __rtCachedAvailableModels : null) ||
        (Array.isArray(window.smhAgyCatalog) ? window.smhAgyCatalog : []);
    const targetVal = String(selectedModel || modelEl.value || 'pro').trim() || 'pro';
    const tierSet = new Set(['pro', 'flash', 'flash_lite']);
    const seen = new Set(tierSet);
    const directItems = [];
    for (const item of catalog) {
        const id = String(item?.id || '').trim();
        if (!id || seen.has(id.toLowerCase()))
            continue;
        seen.add(id.toLowerCase());
        const name = String(item?.name || item?.label || id).trim();
        directItems.push({ id, label: name && name !== id ? `${name} (${id})` : id });
    }
    let html = '<optgroup label="通用预设档位">' +
        '<option value="pro">pro（强推理，推荐改代码与排查）</option>' +
        '<option value="flash">flash（极速响应、省额度）</option>' +
        '<option value="flash_lite">flash_lite（最省额度轻量任务）</option>' +
        '</optgroup>';
    const hasSavedDirect = !tierSet.has(targetVal) && !directItems.some((x) => x.id.toLowerCase() === targetVal.toLowerCase());
    if (directItems.length > 0 || hasSavedDirect) {
        html += '<optgroup label="客户端直选模型">';
        if (hasSavedDirect) {
            html += `<option value="${esc(targetVal)}">${esc(targetVal)}（当前已保存）</option>`;
        }
        for (const m of directItems) {
            html += `<option value="${esc(m.id)}">${esc(m.label)}</option>`;
        }
        html += '</optgroup>';
    }
    modelEl.innerHTML = html;
    const matchedOpt = Array.from(modelEl.options).find((o) => o.value.toLowerCase() === targetVal.toLowerCase());
    modelEl.value = matchedOpt ? matchedOpt.value : 'pro';
}
window.updateRemoteTaskModelCatalog = () => populateRemoteTaskModelSelect();
async function loadRemoteTaskPanel({ fillForm = true } = {}) {
    const enabledEl = slangNode('rtEnabled');
    if (!enabledEl)
        return;
    try {
        const r = await api('/api/remote-task/config');
        if (!r || !r.ok)
            return;
        const cfg = r.config || {};
        if (Array.isArray(r.availableModels) && r.availableModels.length > 0) {
            __rtCachedAvailableModels = r.availableModels;
        }
        if (fillForm) {
            enabledEl.checked = cfg.enabled === true;
            populateRemoteTaskModelSelect(cfg.model || 'pro', r.availableModels);
            const extraEl = slangNode('rtExtraAllowedIds');
            if (extraEl)
                extraEl.value = cfg.extraAllowedIds || '';
            const ackEl = slangNode('rtAckText');
            if (ackEl)
                ackEl.value = cfg.ackText || '';
            const wxEl = slangNode('rtAllowWechat');
            if (wxEl)
                wxEl.checked = cfg.allowWechat === true;
            const streamEl = slangNode('rtStreamFirstBubble');
            if (streamEl)
                streamEl.checked = cfg.streamFirstBubble !== false;
            const prewarmEl = slangNode('rtBootPrewarm');
            if (prewarmEl)
                prewarmEl.checked = cfg.bootPrewarm !== false;
        }
        renderRemoteTaskStatus(cfg, r.status || {});
    }
    catch {
        globalThis.noteFallback?.('slang-security:fallback:loadRemoteTaskPanel.api');
    }
}
window.loadRemoteTaskPanel = loadRemoteTaskPanel;
// Presentation layer: keep every existing control mounted so drafts and API contracts survive navigation.
const consolePages = {
    ownerControl: ['主人私聊总控', '按群授权', '仅在主人主动查询时读取已授权群聊。'],
    onboarding: ['机器人接入', '三步接入 OneBot，在反重力里开始养猫。', '配置 OneBot v11 连接方式与推理引擎。'],
    wechat: [
        '微信接入',
        '微信与 QQ 并行在线，共享人格与记忆。',
        '独立配置并启停桌面微信并发通道、监听名单与跨端记忆互通。',
    ],
    telegram: ['Telegram 接入', '管理 Telegram Bot 和会话。', '设置白名单、语音和发言频率，查看最近会话。'],
    discord: ['Discord 接入', '管理 Discord Bot 和会话。', '设置白名单、语音和发言频率，查看最近会话。'],
    bilibili: ['B站接入', '扫码连上哔哩哔哩，陪你一起看片聊天。', '扫码绑定 B 站账号，开启视频读取与私信评论。'],
    douyin: ['刷抖音', '在专用浏览器里自己刷抖音、看画面、写日报。', '打开专用浏览器自主浏览，并生成兴趣与日报。'],
    ncm: [
        '网易云接入',
        '独立小号扫码一起听歌，高潮试听按 Song ID 零重耗缓存。',
        '扫码绑定网易云小号，同步一起听房间、滚动歌词与听感卡片。',
    ],
    overview: ['运行总览', '让每一次连接，都自然发生。', '实时查看 OneBot 网关、推理引擎与会话状态。'],
    live: ['实时围观', '所思所行，尽收眼底。', '实时查看模型思考流、工具调用，支持随时插话。'],
    sessions: [
        '群聊与权限',
        '一处管理允许发言的群/好友与安全边界。',
        '管理允许发言的群和好友、查看上下文水位与访问权限。',
    ],
    persona: [
        '猫猫形象',
        '赋予伙伴独特灵魂与声音。',
        '配置猫猫的角色设定、语音声线、表情包颜文字，日常心情作息及各群说话画风。',
    ],
    memory: ['长期记忆', '记住每一份默契，也守住边界。', '查看群友画像、事实偏好记录与离线睡眠整理。'],
    'social-v2': ['发言模式', '自主参与，恰到好处。', '一键切换聊天节奏预设，按需开关触发与工具。'],
    slang: ['黑话词库', '读懂群聊里的，言外之意。', '审核与维护群聊黑话，控制候选词自动学习。'],
    usage: ['令牌与花费', '每一次思考，都算得清楚。', '按会话与单轮统计 Token 消耗及估算花费。'],
    access: ['访问与安全', '明确边界，安心连接。', '管理允许对话范围、管理员 QQ 与访问令牌。'],
    operations: ['设置与维护', '让桥接，始终井然有序。', '执行环境体检、在线升级、开发者开关与扩展维护。'],
    market: ['插件商店', '按需扩展，即装即用。', '浏览并一键安装热插拔扩展插件，管理插件胶囊与索引源。'],
    reference: ['工具参考', '每一种能力，都清晰可见。', '查看提供给猫猫的全部内置工具与用途说明。'],
};
