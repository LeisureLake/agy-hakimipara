// ── AGY 每日日程（全天时间线 · 联动 AGY 生图工作室穿搭/场景） ─────────────────
let agySchActiveDay = 'today';
let agySchLastStatus = null;
let agySchCfgLoaded = false;
function renderAgyDayTypesEditor(dayTypes = []) {
    const wrap = companionNode('agySchDayTypesList');
    if (!wrap)
        return;
    const list = Array.isArray(dayTypes) ? dayTypes : [];
    if (!list.length) {
        wrap.innerHTML = '<span class="meta">加载日程模板中…</span>';
        return;
    }
    const escH = typeof esc === 'function'
        ? esc
        : (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    wrap.innerHTML = list
        .map((dt) => {
        const ap = dt.appliesTo === 'weekday' || dt.appliesTo === 'weekend' ? dt.appliesTo : 'all';
        const wt = Number.isFinite(Number(dt.weight)) ? Number(dt.weight) : 1;
        return `<div data-agy-dt-id="${escH(dt.id)}" class="row" style="gap:6px;flex-wrap:wrap;align-items:center;padding:6px 8px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--surface)">
      <label class="chk" style="min-width:52px"><input type="checkbox" data-agy-dt-field="enabled"${dt.enabled !== false ? ' checked' : ''}><span>启用</span></label>
      <input type="text" data-agy-dt-field="name" value="${escH(dt.name || dt.id)}" placeholder="模板名称" style="width:116px" aria-label="日程模板名称">
      <select data-agy-dt-field="appliesTo" style="width:86px" aria-label="适用日期"><option value="all"${ap === 'all' ? ' selected' : ''}>全周</option><option value="weekday"${ap === 'weekday' ? ' selected' : ''}>工作日</option><option value="weekend"${ap === 'weekend' ? ' selected' : ''}>周末</option></select>
      <label class="meta" style="display:inline-flex;align-items:center;gap:4px">权重<input type="number" min="0" max="20" step="1" data-agy-dt-field="weight" value="${wt}" style="width:52px"></label>
      <input type="text" data-agy-dt-field="outline" value="${escH(dt.outline || '')}" placeholder="全天大纲（贴合角色卡生活节奏与身份）" style="flex:1;min-width:220px" aria-label="日程大纲">
    </div>`;
    })
        .join('');
}
function collectAgyDayTypesFromEditor() {
    const wrap = companionNode('agySchDayTypesList');
    if (!wrap)
        return [];
    return Array.from(wrap.querySelectorAll('[data-agy-dt-id]'))
        .map((row) => ({
        id: (row.getAttribute('data-agy-dt-id') || '').trim(),
        enabled: row.querySelector('[data-agy-dt-field="enabled"]')?.checked !== false,
        name: (row.querySelector('[data-agy-dt-field="name"]')?.value || '').trim(),
        appliesTo: row.querySelector('[data-agy-dt-field="appliesTo"]')?.value || 'all',
        weight: Math.max(0, Math.min(20, Number(row.querySelector('[data-agy-dt-field="weight"]')?.value ?? 1) || 0)),
        outline: (row.querySelector('[data-agy-dt-field="outline"]')?.value || '').trim(),
    }))
        .filter((d) => d.id);
}
function renderAgySchedule(data, { fillForm = false } = {}) {
    if (data)
        agySchLastStatus = data;
    const st = agySchLastStatus;
    if (!st)
        return;
    const cfg = st.config || {};
    if (fillForm || !agySchCfgLoaded) {
        agySchCfgLoaded = true;
        const enEl = companionNode('agySchEnabled');
        if (enEl)
            enEl.checked = cfg.enabled !== false;
        const linkEl = companionNode('agySchLinkStudio');
        if (linkEl)
            linkEl.checked = cfg.linkImageStudio !== false;
        const hourEl = companionNode('agySchGenHour');
        if (hourEl)
            hourEl.value = String(cfg.generateHour ?? 22);
        const bgEl = companionNode('agySchFixedBg');
        if (bgEl && document.activeElement !== bgEl)
            bgEl.value = cfg.fixedBackground || '';
        renderAgyDayTypesEditor(Array.isArray(cfg.dayTypes) ? cfg.dayTypes : []);
    }
    companionNode('agySchTodayBtn')?.classList.toggle('primary', agySchActiveDay === 'today');
    companionNode('agySchTomorrowBtn')?.classList.toggle('primary', agySchActiveDay === 'tomorrow');
    const dayObj = agySchActiveDay === 'tomorrow' ? st.tomorrow : st.today;
    const badgeEl = companionNode('agySchDayTypeBadge');
    if (badgeEl) {
        if (dayObj) {
            badgeEl.textContent = `${dayObj.date} ${dayObj.weekday || ''} · ${dayObj.dayTypeName || '日常'} (${dayObj.source === 'llm' ? 'AI生成' : '本地生成'})`;
        }
        else {
            badgeEl.textContent = agySchActiveDay === 'tomorrow' ? '明日日程尚未生成（可点击重新生成）' : '暂无日程';
        }
    }
    const timelineEl = companionNode('agySchTimeline');
    if (!timelineEl)
        return;
    const slots = Array.isArray(dayObj?.slots) ? dayObj.slots : [];
    if (!slots.length) {
        timelineEl.innerHTML = `<div class="meta" style="grid-column:1/-1;padding:8px 0">${agySchActiveDay === 'tomorrow' ? '明天日程尚未自动生成（每晚定时生成，或直接点上方「✨ 重新生成当前页日程」）。' : '暂无今天日程记录。'}</div>`;
        return;
    }
    const curStart = agySchActiveDay === 'today' ? st.currentSlot?.start : '';
    const escHtml = typeof esc === 'function'
        ? esc
        : (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    timelineEl.innerHTML = slots
        .map((s) => {
        const isNow = Boolean(curStart && s.start === curStart);
        const outfitLine = [s.outfit, s.outfitNote].filter(Boolean).join(' · ');
        return `<div style="padding:10px;border-radius:10px;border:1px solid ${isNow ? 'var(--accent, #60a5fa)' : 'var(--border-subtle)'};background:var(--surface)">
      <div class="row" style="justify-content:space-between;align-items:center;gap:6px">
        <strong style="font-size:12px">${escHtml(s.start)} ~ ${escHtml(s.end)}</strong>
        <div class="row" style="gap:4px">
          ${isNow ? '<span class="pill g" style="font-size:11px">此刻</span>' : ''}
          ${s.adjusted ? '<span class="pill b" style="font-size:11px">已微调</span>' : ''}
          ${s.mood ? `<span class="pill" style="font-size:11px">${escHtml(s.mood)}</span>` : ''}
        </div>
      </div>
      <div style="font-size:12.5px;margin-top:6px;font-weight:500">${escHtml(s.activity)}</div>
      ${s.scene ? `<div class="meta" style="font-size:11px;margin-top:4px">📍 场景：${escHtml(s.scene)}</div>` : ''}
      ${outfitLine ? `<div class="meta" style="font-size:11px">👗 穿搭：${escHtml(outfitLine)}</div>` : ''}
      ${s.props ? `<div class="meta" style="font-size:11px">🎒 手边：${escHtml(s.props)}</div>` : ''}
      ${s.withWhom ? `<div class="meta" style="font-size:11px">👥 同伴：${escHtml(s.withWhom)}</div>` : ''}
    </div>`;
    })
        .join('');
}
async function loadAgySchedule({ fillForm = false } = {}) {
    if (!companionNode('agySchTimeline'))
        return;
    try {
        const r = await api('/api/agy-schedule/status');
        if (r?.ok)
            renderAgySchedule(r, { fillForm });
    }
    catch {
        globalThis.noteFallback?.('persona-companion-and-pet:fallback:loadAgySchedule.api');
    }
}
companionNode('agySchTodayBtn')?.addEventListener('click', () => {
    agySchActiveDay = 'today';
    renderAgySchedule(null);
});
companionNode('agySchTomorrowBtn')?.addEventListener('click', () => {
    agySchActiveDay = 'tomorrow';
    renderAgySchedule(null);
});
companionNode('agySchSaveCfgBtn')?.addEventListener('click', async function () {
    const msgEl = companionNode('agySchMsg');
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '保存中…';
        msgEl.className = 'meta';
    }
    try {
        const dayTypes = collectAgyDayTypesFromEditor();
        const payload = {
            enabled: companionNode('agySchEnabled')?.checked !== false,
            linkImageStudio: companionNode('agySchLinkStudio')?.checked !== false,
            generateHour: Number(companionNode('agySchGenHour')?.value ?? 22),
            fixedBackground: companionNode('agySchFixedBg')?.value?.trim() || '',
            ...(dayTypes.length > 0 ? { dayTypes } : {}),
        };
        const r = await api('/api/agy-schedule/config', 'POST', { config: payload });
        if (r?.ok) {
            if (msgEl) {
                msgEl.textContent = '✅ 已保存';
                msgEl.className = 'meta ok';
            }
            showConsoleToast('✅ AGY 每日日程配置已保存');
            await loadAgySchedule({ fillForm: true });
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
companionNode('agySchResetDayTypesBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const r = await api('/api/agy-schedule/config', 'POST', { config: { dayTypes: [] } });
        if (r?.ok) {
            showConsoleToast('✅ 已恢复默认 6 套日程模板');
            await loadAgySchedule({ fillForm: true });
        }
    }
    finally {
        this.disabled = false;
    }
});
companionNode('agySchRegenBtn')?.addEventListener('click', async function () {
    const msgEl = companionNode('agySchMsg');
    this.disabled = true;
    if (msgEl) {
        msgEl.textContent = '生成中…';
        msgEl.className = 'meta';
    }
    try {
        const reqText = companionNode('agySchSpecialReq')?.value?.trim() || '';
        const r = await api('/api/agy-schedule/generate', 'POST', {
            day: agySchActiveDay,
            specialRequest: reqText,
        });
        if (r?.ok) {
            if (msgEl) {
                msgEl.textContent = `✅ 已生成 ${r.date} 日程`;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(`🗓️ 已生成 ${r.date} 日程`);
            await loadAgySchedule();
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '生成失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
// ── 按群说话风格学习与审核流 ──────────────────────────────────────────────────
const gsUiState = { status: '', scope: '', cfgLoaded: false };
function renderGroupStyles(data) {
    const cfg = data?.config || {};
    const stats = data?.stats || {};
    const items = Array.isArray(data?.items) ? data.items : [];
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    const pendingBadge = companionNode('gsPendingBadge');
    if (pendingBadge) {
        const pCnt = Number(stats.pending) || 0;
        const aCnt = Number(stats.approved) || 0;
        pendingBadge.textContent = `待审 ${pCnt} · 已启用 ${aCnt}`;
        pendingBadge.className = pCnt > 0 ? 'pill y' : 'pill g';
    }
    if (!gsUiState.cfgLoaded) {
        gsUiState.cfgLoaded = true;
        const chk = companionNode('gsEnabled');
        if (chk)
            chk.checked = cfg.enabled !== false;
    }
    const sel = companionNode('gsGroupSelect');
    if (sel && groups.length) {
        const prev = sel.value;
        const opts = ['<option value="">全部白名单群</option>'];
        for (const g of groups) {
            opts.push(`<option value="${esc(g.key)}">${esc(g.label || g.key)}</option>`);
        }
        sel.innerHTML = opts.join('');
        if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
            sel.value = prev;
        }
        else if (!gsUiState.scope && groups[0]?.key) {
            sel.value = groups[0].key;
            gsUiState.scope = groups[0].key;
        }
    }
    const box = companionNode('gsList');
    if (!box)
        return;
    if (!items.length) {
        box.innerHTML =
            '<span class="meta">当前筛选条件下暂无群聊画风条目；可选中一个群点击「✨ 从本群近期聊天学习画风」或手动添加。</span>';
        return;
    }
    withPreservedScroll(box, () => {
        box.innerHTML = items
            .map((it) => {
            const statusPill = it.status === 'approved'
                ? '<span class="pill g">已批准</span>'
                : it.status === 'rejected'
                    ? '<span class="pill r">已拒绝</span>'
                    : '<span class="pill y">待审核</span>';
            const btns = [];
            if (it.status !== 'approved')
                btns.push(`<button type="button" class="small primary" data-gs-act="approve" data-gs-id="${esc(it.id)}">批准</button>`);
            if (it.status !== 'rejected')
                btns.push(`<button type="button" class="small" data-gs-act="reject" data-gs-id="${esc(it.id)}">拒绝</button>`);
            if (it.status !== 'pending')
                btns.push(`<button type="button" class="small" data-gs-act="pending" data-gs-id="${esc(it.id)}">撤回待审</button>`);
            btns.push(`<button type="button" class="small is-subtle-danger" data-gs-act="delete" data-gs-id="${esc(it.id)}">删除</button>`);
            return (`<div class="lg-inset-box" style="padding:10px 12px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center">` +
                `<div style="flex:1;min-width:min(220px,100%)">` +
                `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">${statusPill}<code>${esc(it.scope)}</code><strong>${esc(it.situation)}</strong> → <span>${esc(it.expression)}</span></div>` +
                (it.sample ? `<div class="meta" style="margin-top:4px">群友原话参考：${esc(it.sample)}</div>` : '') +
                `</div>` +
                `<div style="display:flex;gap:6px;flex-wrap:wrap">${btns.join('')}</div>` +
                `</div>`);
        })
            .join('');
    });
    box.querySelectorAll('[data-gs-act]').forEach((btn) => {
        btn.addEventListener('click', async () => {
            const id = btn.dataset.gsId || '';
            const action = btn.dataset.gsAct || '';
            btn.disabled = true;
            try {
                const r = await api('/api/group-styles/review', 'POST', { id, action });
                if (r?.ok) {
                    showConsoleToast(action === 'approve' ? '✅ 已批准并生效于对应群聊' : '已更新审核状态');
                    await refreshGroupStyles();
                }
            }
            finally {
                btn.disabled = false;
            }
        });
    });
}
let gsListReqSeq = 0;
async function refreshGroupStyles() {
    const seq = ++gsListReqSeq;
    const reqScope = gsUiState.scope;
    const reqStatus = gsUiState.status;
    try {
        const q = new URLSearchParams();
        if (reqScope)
            q.set('scope', reqScope);
        if (reqStatus)
            q.set('status', reqStatus);
        const r = await api(`/api/group-styles?${q.toString()}`);
        if (seq !== gsListReqSeq || reqScope !== gsUiState.scope || reqStatus !== gsUiState.status)
            return;
        if (r?.ok)
            renderGroupStyles(r);
    }
    catch {
        globalThis.noteFallback?.('persona-companion-and-pet:lookup:refreshGroupStyles.URLSearchParams');
    }
}
companionNode('gsGroupSelect')?.addEventListener('change', (ev) => {
    gsUiState.scope = ev.target.value || '';
    void refreshGroupStyles();
});
document.querySelectorAll('[data-gs-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
        gsUiState.status = btn.dataset.gsStatus || '';
        document
            .querySelectorAll('[data-gs-status]')
            .forEach((b) => b.classList.toggle('is-active', b === btn));
        void refreshGroupStyles();
    });
});
companionNode('gsRefreshBtn')?.addEventListener('click', () => void refreshGroupStyles());
companionNode('gsSaveCfgBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    try {
        const enabled = Boolean(companionNode('gsEnabled')?.checked);
        const r = await api('/api/group-styles/config', 'POST', { enabled });
        if (r?.ok) {
            showConsoleToast(enabled ? '✅ 已启用按群画风注入' : '已暂停按群画风注入');
            await refreshGroupStyles();
        }
    }
    finally {
        this.disabled = false;
    }
});
companionNode('gsLearnBtn')?.addEventListener('click', async function () {
    const scope = companionNode('gsGroupSelect')?.value || '';
    const msg = companionNode('gsLearnMsg');
    if (!scope) {
        showConsoleToast('请先在下拉框选择一个具体 QQ 群');
        return;
    }
    this.disabled = true;
    if (msg) {
        msg.textContent = '⏳ 正在分析本群近期聊天…';
        msg.className = 'meta';
    }
    try {
        const r = await api('/api/group-styles/learn', 'POST', { scope });
        if (r?.ok) {
            const cnt = Array.isArray(r.added) ? r.added.length : 0;
            if (msg) {
                msg.textContent = `✅ 从 ${r.sampledCount || 0} 条聊天提炼了 ${cnt} 条待审画风`;
                msg.className = 'meta ok';
            }
            showConsoleToast(`✨ 提炼 ${cnt} 条待审群画风`);
            await refreshGroupStyles();
        }
        else {
            if (msg) {
                msg.textContent = '❌ ' + (r?.error || '提取失败');
                msg.className = 'meta err';
            }
            showConsoleToast('❌ ' + (r?.error || '提取失败'));
        }
    }
    finally {
        this.disabled = false;
    }
});
async function submitManualGroupStyle(autoApprove) {
    const scope = companionNode('gsGroupSelect')?.value || '';
    const sitEl = companionNode('gsAddSit');
    const expEl = companionNode('gsAddExp');
    const situation = sitEl?.value?.trim() || '';
    const expression = expEl?.value?.trim() || '';
    if (!scope) {
        showConsoleToast('请先选择一个具体 QQ 群');
        return;
    }
    if (!situation || !expression) {
        showConsoleToast('请填写情境和表达风格');
        return;
    }
    const r = await api('/api/group-styles/add', 'POST', { scope, situation, expression, autoApprove });
    if (r?.ok) {
        if (sitEl)
            sitEl.value = '';
        if (expEl)
            expEl.value = '';
        showConsoleToast(autoApprove ? '⚡ 已添加并批准启用' : '➕ 已加入待审列表');
        await refreshGroupStyles();
    }
    else {
        showConsoleToast('❌ ' + (r?.error || '添加失败'));
    }
}
companionNode('gsAddBtn')?.addEventListener('click', () => void submitManualGroupStyle(false));
companionNode('gsAddApprovedBtn')?.addEventListener('click', () => void submitManualGroupStyle(true));
