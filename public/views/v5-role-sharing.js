// ── 分享 Markdown 与 agy-soul-cards 投稿包隐私 / 画师署名自检面板 ─────────────
let lastShareAuditCache = null;
function buildSharePatchMetaFromQuickBar() {
    const quick = collectQuickMetaInputsClient();
    const patch = {};
    for (const [k, v] of Object.entries(quick)) {
        if (v)
            patch[k] = v;
    }
    return patch;
}
function renderRoleShareAuditResult(audit) {
    lastShareAuditCache = audit || null;
    const summaryEl = document.getElementById('roleShareAuditSummary');
    const listEl = document.getElementById('roleShareAuditList');
    if (!summaryEl || !listEl)
        return;
    listEl.replaceChildren();
    if (!audit) {
        summaryEl.textContent = '尚未执行自检';
        summaryEl.className = 'meta u-mt-4';
        return;
    }
    const blockers = Array.isArray(audit.blockers) ? audit.blockers : [];
    const warnings = Array.isArray(audit.warnings) ? audit.warnings : [];
    if (blockers.length > 0) {
        summaryEl.textContent = `检出 ${blockers.length} 项高危隐私或密钥风险（勾选「自动脱敏」或手动清理后再公开分享）`;
        summaryEl.className = 'meta err u-mt-4';
    }
    else if (audit.readyForPr) {
        summaryEl.textContent = `自检通过（slug: ${audit.slug}）：未发现隐私泄露，且作者署名、协议与素材来源齐全，可直接复制分享或下载投稿包`;
        summaryEl.className = 'meta ok u-mt-4';
    }
    else {
        summaryEl.textContent = `隐私扫描通过（slug: ${audit.slug}），另有 ${warnings.length} 项投稿建议可按需在上方元数据快捷栏补充`;
        summaryEl.className = 'meta u-mt-4';
    }
    for (const b of blockers) {
        const row = document.createElement('div');
        row.className = 'soul-audit-item is-blocker';
        row.innerHTML = `<span class="pill">阻断项</span><span>${esc(b.message)}</span>`;
        listEl.appendChild(row);
    }
    for (const w of warnings) {
        const row = document.createElement('div');
        row.className = 'soul-audit-item' + (w.severity === 'info' ? '' : ' is-warn');
        row.innerHTML = `<span class="pill ${w.severity === 'info' ? 'g' : ''}">${w.severity === 'info' ? '已脱敏' : '提示'}</span><span>${esc(w.message)}</span>`;
        listEl.appendChild(row);
    }
}
async function runRoleShareInspect() {
    const roleName = document.getElementById('newRoleName')?.value?.trim() ||
        roleEditorState.name ||
        '未命名角色';
    const content = document.getElementById('newRoleContent')?.value || '';
    if (!content.trim()) {
        showConsoleToast('编辑器中还没有角色卡内容');
        return null;
    }
    const autoRedact = Boolean(document.getElementById('roleShareAutoRedactChk')?.checked);
    const r = await api('/api/roles/share-inspect', 'POST', {
        name: roleName,
        content,
        patchMeta: buildSharePatchMetaFromQuickBar(),
        autoRedact,
    });
    if (!r?.ok) {
        showConsoleToast(r?.error || '隐私自检失败');
        return null;
    }
    renderRoleShareAuditResult(r);
    return r;
}
document.getElementById('roleOpenShareBtn')?.addEventListener('click', () => {
    const box = document.getElementById('roleShareDrawerBox');
    if (!box)
        return;
    box.hidden = !box.hidden;
    if (!box.hidden) {
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        void runRoleShareInspect();
    }
});
document.getElementById('roleCloseShareBoxBtn')?.addEventListener('click', () => {
    const box = document.getElementById('roleShareDrawerBox');
    if (box)
        box.hidden = true;
});
document.getElementById('roleShareInspectBtn')?.addEventListener('click', () => {
    void runRoleShareInspect();
});
document.getElementById('roleShareAutoRedactChk')?.addEventListener('change', () => {
    void runRoleShareInspect();
});
document.getElementById('roleCopyShareMdBtn')?.addEventListener('click', async () => {
    const audit = await runRoleShareInspect();
    if (!audit)
        return;
    if (audit.blockers?.length > 0) {
        const proceed = await uiConfirm(`当前卡片仍存在 ${audit.blockers.length} 项隐私/密钥风险，确定仍要复制 Markdown 吗？`);
        if (!proceed)
            return;
    }
    try {
        await navigator.clipboard.writeText(audit.shareMarkdown || '');
        showConsoleToast(`已复制「${audit.displayName}」纯净分享 Markdown`);
    }
    catch {
        showConsoleToast('复制到剪贴板失败');
    }
});
document.getElementById('roleExportPackZipBtn')?.addEventListener('click', async function () {
    const roleName = document.getElementById('newRoleName')?.value?.trim() ||
        roleEditorState.name ||
        '未命名角色';
    const content = document.getElementById('newRoleContent')?.value || '';
    if (!content.trim()) {
        showConsoleToast('请先填写或载入角色卡内容');
        return;
    }
    const lang = document.getElementById('roleShareLangSelect')?.value || 'zh-CN';
    const category = document.getElementById('roleShareCategorySelect')?.value || 'companion';
    const githubHandle = document.getElementById('roleShareGithubInput')?.value?.trim() || '';
    const autoRedact = Boolean(document.getElementById('roleShareAutoRedactChk')?.checked);
    this.disabled = true;
    try {
        const r = await api('/api/roles/export-submission-pack', 'POST', {
            name: roleName,
            content,
            lang,
            category,
            githubHandle,
            patchMeta: buildSharePatchMetaFromQuickBar(),
            autoRedact,
        });
        if (r?.audit)
            renderRoleShareAuditResult(r.audit);
        if (!r?.ok) {
            showConsoleToast(r?.error || '导出投稿包失败');
            return;
        }
        const binStr = atob(r.zipBase64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i += 1)
            bytes[i] = binStr.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'application/zip' });
        const dlUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = r.fileName || `agy-soul-card-${r.slug}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
        showConsoleToast(`已导出投稿包 ${r.fileName}（含 ${r.files?.length || 3} 个标准文件）`);
    }
    catch (err) {
        showConsoleToast('导出失败：' + (err?.message ?? err));
    }
    finally {
        this.disabled = false;
    }
});
// ── 角色专属羁绊印象与第一人称手账（按角色 × 对话伙伴隔离 · 猫的记忆） ──────────
function clearRoleBondDiaryView(hint = '') {
    const cnt = document.getElementById('roleBondDiaryCount');
    const box = document.getElementById('roleDiaryList');
    const msg = document.getElementById('roleBondStatusMsg');
    const nickInp = document.getElementById('roleBondNicknameInput');
    const impInp = document.getElementById('roleBondImpressionInput');
    if (cnt)
        cnt.textContent = '';
    if (nickInp)
        nickInp.value = '';
    if (impInp)
        impInp.value = '';
    if (msg)
        msg.textContent = '选择或保存角色后即可查看/编辑专属羁绊手账';
    if (box)
        box.innerHTML = `<span class="meta">${esc(hint || '暂无专属手账')}</span>`;
}
function renderRoleDiaryListDom(roleName, diaries = []) {
    const box = document.getElementById('roleDiaryList');
    const cnt = document.getElementById('roleBondDiaryCount');
    if (!box)
        return;
    const list = Array.isArray(diaries) ? diaries : [];
    if (cnt)
        cnt.textContent = list.length ? `（${list.length} 篇手账）` : '（暂无手账）';
    if (!list.length) {
        box.innerHTML = `<span class="meta">「${esc(roleName)}」还没有写下与该伙伴的第一人称手账；可在上方手动记一笔，或在聊天满 10 轮后由角色自动记录。</span>`;
        return;
    }
    const frag = typeof document.createDocumentFragment === 'function' ? document.createDocumentFragment() : box;
    if (frag === box)
        box.replaceChildren();
    for (const item of list) {
        const row = document.createElement('div');
        row.className = 'sm-entry-item';
        const left = document.createElement('div');
        left.style.flex = '1';
        left.style.minWidth = '200px';
        const timeStr = item.createdAt ? new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false }) : '';
        const srcLabel = item.source === 'console' ? '控制台手记' : item.source === 'cli' ? 'IDE 共创手记' : '对话自发手记';
        const head = document.createElement('div');
        head.className = 'row';
        head.style.gap = '6px';
        head.style.marginBottom = '3px';
        head.innerHTML = `<span class="pill">${esc(srcLabel)}</span>${item.mood ? `<span class="pill b">${esc(item.mood)}</span>` : ''}<span class="meta">${esc(timeStr)}</span>`;
        const body = document.createElement('div');
        body.style.fontSize = '12.5px';
        body.style.color = 'var(--text)';
        body.textContent = item.entry || '';
        left.append(head, body);
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'small is-subtle-danger';
        delBtn.textContent = '移除';
        delBtn.addEventListener('click', async () => {
            const peerKey = document.getElementById('roleBondPeerSelect')?.value || 'owner';
            const r = await api('/api/roles/bond-diary', 'POST', {
                action: 'delete_diary',
                name: roleName,
                peerKey,
                id: item.id,
            });
            if (!r?.ok) {
                showConsoleToast(r?.error || '移除手账失败');
                return;
            }
            renderRoleDiaryListDom(roleName, r.diaries || []);
            showConsoleToast('已移除该条手账');
        });
        row.append(left, delBtn);
        frag.appendChild(row);
    }
    if (frag !== box) {
        withPreservedScroll(box, () => {
            box.replaceChildren(frag);
        });
    }
}
async function loadRoleBondDiary(name, expectedSeq = roleEditReqSeq, explicitPeer = '') {
    if (!name)
        return;
    const peerSel = document.getElementById('roleBondPeerSelect');
    const peerKey = explicitPeer || peerSel?.value || 'owner';
    try {
        const r = await api(`/api/roles/bond-diary?name=${encodeURIComponent(name)}&peerKey=${encodeURIComponent(peerKey)}`);
        if (expectedSeq !== roleEditReqSeq || (roleEditorState.mode === 'edit' && roleEditorState.name !== name))
            return;
        if (!r?.ok) {
            clearRoleBondDiaryView(r?.error || '读取羁绊手账失败');
            return;
        }
        if (peerSel) {
            const known = new Map([['owner', '主人（QQ / 微信 / 桌宠互通）']]);
            for (const b of Array.isArray(r.bonds) ? r.bonds : []) {
                if (b?.peerKey && !known.has(b.peerKey)) {
                    known.set(b.peerKey, b.peerName ? `${b.peerName} (${b.peerKey})` : b.peerKey);
                }
            }
            peerSel.replaceChildren();
            for (const [k, label] of known.entries()) {
                const opt = document.createElement('option');
                opt.value = k;
                opt.textContent = label;
                peerSel.appendChild(opt);
            }
            peerSel.value = known.has(peerKey) ? peerKey : 'owner';
        }
        const nickInp = document.getElementById('roleBondNicknameInput');
        const impInp = document.getElementById('roleBondImpressionInput');
        const msg = document.getElementById('roleBondStatusMsg');
        if (nickInp)
            nickInp.value = r.bond?.sharedNickname || '';
        if (impInp)
            impInp.value = r.bond?.impression || '';
        if (msg) {
            const turns = Number(r.bond?.turnCount) || 0;
            msg.textContent =
                turns > 0 ? `已以「${name}」身份与该伙伴互动 ${turns} 轮` : `「${name}」与该伙伴的独立羁绊档案已就绪`;
        }
        renderRoleDiaryListDom(name, r.diaries || []);
    }
    catch {
        clearRoleBondDiaryView('读取专属羁绊手账失败');
    }
}
document.getElementById('roleBondPeerSelect')?.addEventListener('change', function () {
    const roleName = roleEditorState.mode === 'edit' && roleEditorState.name ? roleEditorState.name : '';
    if (roleName)
        void loadRoleBondDiary(roleName, roleEditReqSeq, this.value);
});
document.getElementById('roleBondSaveBtn')?.addEventListener('click', async function () {
    const roleName = roleEditorState.mode === 'edit' && roleEditorState.name
        ? roleEditorState.name
        : document.getElementById('newRoleName')?.value?.trim() || '';
    if (!roleName || !roleCache.some((it) => it.name === roleName)) {
        showConsoleToast('请先保存当前角色卡，再记录专属羁绊印象');
        return;
    }
    const peerKey = document.getElementById('roleBondPeerSelect')?.value || 'owner';
    const sharedNickname = document.getElementById('roleBondNicknameInput')?.value?.trim() || '';
    const impression = document.getElementById('roleBondImpressionInput')?.value?.trim() || '';
    this.disabled = true;
    try {
        const r = await api('/api/roles/bond-diary', 'POST', {
            action: 'save_bond',
            name: roleName,
            peerKey,
            sharedNickname,
            impression,
        });
        if (!r?.ok) {
            showConsoleToast(r?.error || '保存羁绊印象失败');
            return;
        }
        const msg = document.getElementById('roleBondStatusMsg');
        if (msg)
            msg.textContent = '已保存该角色的专属羁绊印象（下轮对话自动生效）';
        showConsoleToast(`已保存「${roleName}」的专属羁绊印象`);
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('roleDiaryAddBtn')?.addEventListener('click', async function () {
    const roleName = roleEditorState.mode === 'edit' && roleEditorState.name
        ? roleEditorState.name
        : document.getElementById('newRoleName')?.value?.trim() || '';
    if (!roleName || !roleCache.some((it) => it.name === roleName)) {
        showConsoleToast('请先保存当前角色卡，再添加专属手账');
        return;
    }
    const inp = document.getElementById('roleDiaryEntryInput');
    const entry = inp?.value?.trim() || '';
    if (!entry) {
        showConsoleToast('请先输入第一人称手账内容');
        return;
    }
    const peerKey = document.getElementById('roleBondPeerSelect')?.value || 'owner';
    this.disabled = true;
    try {
        const r = await api('/api/roles/bond-diary', 'POST', {
            action: 'add_diary',
            name: roleName,
            peerKey,
            entry,
        });
        if (!r?.ok) {
            showConsoleToast(r?.error || '添加手账失败');
            return;
        }
        if (inp)
            inp.value = '';
        renderRoleDiaryListDom(roleName, r.diaries || []);
        showConsoleToast(`已为「${roleName}」记下一笔专属手账`);
    }
    finally {
        this.disabled = false;
    }
});
// ── 仿真提示词管理 ──────────────────────────────────────────────────────────
let simPromptOriginal = '';
let simPromptPreset = 'qq-chat-v2';
function setSimMsg(text, ok) {
    const el = document.getElementById('simPromptMsg');
    el.textContent = text;
    el.className = ok === undefined ? 'meta' : ok ? 'meta ok' : 'meta err';
}
function setSimEditing(editing) {
    const area = document.getElementById('simPromptText');
    area.readOnly = !editing;
    area.classList.toggle('editing', editing);
    document.getElementById('simPromptEdit').disabled = editing;
    document.getElementById('simPromptSave').disabled = !editing;
    document.getElementById('simPromptCancel').disabled = !editing;
}
let simPromptReqSeq = 0;
async function refreshSimPrompt() {
    const reqPreset = document.getElementById('simPromptPreset').value || 'qq-chat-v2';
    simPromptPreset = reqPreset;
    const seq = ++simPromptReqSeq;
    setSimMsg('读取中…');
    try {
        const r = await api(('/api/preset/sim-prompt?preset=' + encodeURIComponent(reqPreset)));
        if (seq !== simPromptReqSeq ||
            (document.getElementById('simPromptPreset')?.value || 'qq-chat-v2') !==
                reqPreset)
            return;
        const area = document.getElementById('simPromptText');
        if (!r.ok) {
            area.value = '';
            setSimMsg(r.error || '读取失败', false);
            document.getElementById('simPromptStatus').textContent = '不可用';
            return;
        }
        simPromptOriginal = r.content;
        area.value = r.content;
        setSimEditing(false);
        setSimMsg('');
        const status = r.status || {};
        document.getElementById('simPromptStatus').textContent =
            `${status.label || simPromptPreset} · ${r.chars} 字符${status.installed ? ' · 已同步生效' : ' · 待同步'}`;
        document.getElementById('simPromptWarnings').textContent = (r.warnings || []).length
            ? '⚠️ ' + r.warnings.join('；')
            : '';
        document.getElementById('simPromptRestart').textContent =
            '改动保存后自动同步至隔离工作区提示词；新建会话立即采用新版，正在进行的 QQ 会话重置上下文后即可生效。';
    }
    catch (error) {
        setSimMsg('读取失败：' + (error?.message ?? error), false);
    }
}
