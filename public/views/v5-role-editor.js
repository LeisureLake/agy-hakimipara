function highlightRoleLineMatchesHtml(line, cls) {
    const src = String(line ?? '');
    let out = '';
    let last = 0;
    GEN1_ROLE_MATCH_RE.lastIndex = 0;
    for (const m of src.matchAll(GEN1_ROLE_MATCH_RE)) {
        const idx = m.index ?? 0;
        if (idx > last)
            out += esc(src.slice(last, idx));
        out += `<span class="${cls}">${esc(m[0])}</span>`;
        last = idx + m[0].length;
    }
    if (last < src.length)
        out += esc(src.slice(last));
    return out;
}
function syncRoleEditorBackdropScroll() {
    const ta = document.getElementById('newRoleContent');
    const bd = document.getElementById('newRoleBackdrop');
    if (!ta || !bd)
        return;
    bd.scrollTop = ta.scrollTop;
    bd.scrollLeft = ta.scrollLeft;
}
function jumpToRoleEditorLine(lineStart, lineEnd) {
    const ta = document.getElementById('newRoleContent');
    if (!ta)
        return;
    ta.focus({ preventScroll: false });
    ta.setSelectionRange(lineStart, lineEnd);
    const beforeText = ta.value.slice(0, lineStart);
    const lineIndex = beforeText.split('\n').length - 1;
    const approxLineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 21.25;
    ta.scrollTop = Math.max(0, lineIndex * approxLineHeight - ta.clientHeight * 0.35);
    syncRoleEditorBackdropScroll();
}
function renderRoleEditorBackdrop(report) {
    const bd = document.getElementById('newRoleBackdrop');
    if (!bd)
        return;
    const html = report.lines
        .map((item) => {
        if (item.status === 'frontmatter') {
            return item.line ? `<span class="role-hl-frontmatter">${esc(item.line)}</span>` : '';
        }
        if (item.status === 'gen1_directive') {
            return `<span class="role-hl-filtered">${highlightRoleLineMatchesHtml(item.line, 'role-hl-match')}</span>`;
        }
        if (item.status === 'v1_section') {
            return item.line ? `<span class="role-hl-v1sec">${esc(item.line)}</span>` : '';
        }
        if (item.status === 'over_limit') {
            return item.line ? `<span class="role-hl-overlimit">${esc(item.line)}</span>` : '';
        }
        return esc(item.line);
    })
        .join('\n') + '\n';
    bd.innerHTML = html;
    syncRoleEditorBackdropScroll();
}
function renderRoleFilterDetail(report) {
    const panel = document.getElementById('roleFilterDetail');
    if (!panel)
        return;
    if (!report.filteredLines.length) {
        panel.hidden = true;
        panel.className = 'role-filter-panel';
        panel.innerHTML = '';
        return;
    }
    panel.hidden = false;
    const legacyCount = report.gen1DirectiveCount + report.v1SectionLineCount;
    const hasOverLimit = report.overLimitLineCount > 0;
    panel.className = hasOverLimit ? 'role-filter-panel' : 'role-filter-panel is-info';
    const summaryParts = [];
    if (report.v1SectionLineCount)
        summaryParts.push(`${report.v1SectionLineCount} 行旧版小节`);
    if (report.gen1DirectiveCount)
        summaryParts.push(`${report.gen1DirectiveCount} 行旧版指令`);
    if (report.overLimitLineCount)
        summaryParts.push(`${report.overLimitLineCount} 行超出上限被截断`);
    const removeBtnHtml = legacyCount
        ? `<button type="button" class="small ${hasOverLimit ? 'danger' : 'primary'}" id="roleRemoveGen1LinesBtn">🧹 一键清理 ${legacyCount} 行旧版遗留内容</button>`
        : '';
    const listHtml = report.filteredLines
        .map((item) => {
        let badgeText = '旧版指令（已跳过）';
        let badgeCls = '';
        let contentHtml = highlightRoleLineMatchesHtml(item.line.trim(), 'role-filter-kw');
        if (item.status === 'v1_section') {
            badgeText = '旧版小节（已跳过）';
            badgeCls = ' v1sec';
            contentHtml = esc(item.line.trim());
        }
        else if (item.status === 'over_limit') {
            badgeText = '超上限截断';
            badgeCls = ' overlimit';
            contentHtml = esc(item.line.trim());
        }
        return (`<button type="button" class="role-filter-item" data-line-start="${item.lineStart}" data-line-end="${item.lineEnd}">` +
            `<span class="role-filter-lineno">第 ${item.lineNumber} 行</span>` +
            `<span class="role-filter-badge${badgeCls}">${badgeText}</span>` +
            `<span class="role-filter-text">${contentHtml}</span>` +
            `</button>`);
    })
        .join('');
    const headText = hasOverLimit
        ? `🔴 存在不生效/被截断内容（${summaryParts.join('，')}）——点击任意条目可定位修改`
        : `💡 检测到旧版遗留配置（${summaryParts.join('，')}，运行时已自动忽略）——点击可定位或点右侧一键清理`;
    panel.innerHTML =
        `<div class="role-filter-head">` +
            `<span>${esc(headText)}</span>` +
            removeBtnHtml +
            `</div><div class="role-filter-list">${listHtml}</div>`;
    panel.querySelectorAll('.role-filter-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            jumpToRoleEditorLine(Number(btn.dataset.lineStart) || 0, Number(btn.dataset.lineEnd) || 0);
        });
    });
    const removeBtn = document.getElementById('roleRemoveGen1LinesBtn');
    if (removeBtn) {
        removeBtn.addEventListener('click', () => {
            const ta = document.getElementById('newRoleContent');
            if (!ta)
                return;
            const latest = inspectRoleV2FilterClient(ta.value, roleInjectMax);
            const removedCount = latest.gen1DirectiveCount + latest.v1SectionLineCount;
            const nextText = latest.lines
                .filter((item) => item.status !== 'gen1_directive' && item.status !== 'v1_section')
                .map((item) => {
                const hm = /^(#{1,6})\s+(.*)$/.exec(item.line);
                if (!hm)
                    return item.line;
                const cleanHead = stripRoleHeadingTagsClient(hm[2]);
                return cleanHead ? `${hm[1]} ${cleanHead}` : item.line;
            })
                .join('\n')
                .replace(/\n{3,}/g, '\n\n')
                .trimEnd() + '\n';
            ta.value = nextText;
            updateRoleEditorWarnings();
            setRoleMsg(`🧹 已清理 ${removedCount} 行旧版遗留内容，点击「保存修改」或「保存并设为当前人格」生效`, true);
        });
    }
}
function updateRoleEditorWarnings() {
    const ta = document.getElementById('newRoleContent');
    if (!ta)
        return;
    const report = inspectRoleV2FilterClient(ta.value, roleInjectMax);
    const warns = roleEditorWarnings(ta.value, report);
    document.getElementById('roleEditorWarnings').textContent = warns.length ? '⚠️ ' + warns.join('；') : '';
    renderRoleEditorBackdrop(report);
    renderRoleFilterDetail(report);
}
let roleEditReqSeq = 0;
async function openRoleForEdit(name, { scrollToEditor = false } = {}) {
    const seq = ++roleEditReqSeq;
    if (typeof window !== 'undefined' && window.HakimiStore)
        window.HakimiStore.set('editingRole', String(name || ''));
    setRoleMsg('读取中…');
    try {
        const res = await api(('/api/roles/content?name=' + encodeURIComponent(name)));
        if (seq !== roleEditReqSeq)
            return;
        if (!res.ok) {
            setRoleMsg(res.error || '读取失败', false);
            return;
        }
        document.getElementById('newRoleName').value = name;
        document.getElementById('newRoleContent').value = res.content;
        const roleInp = document.getElementById('roleInput');
        if (roleInp)
            roleInp.value = name;
        roleEditorState = { mode: 'edit', name, sha256: res.sha256 || '' };
        renderRoleEditor();
        syncQuickMetaFromEditorText(res.content);
        updateRoleEditorWarnings();
        const details = document.getElementById('roleEditorDetails');
        if (details)
            details.open = true;
        document.querySelectorAll('#roleList .persona-item').forEach((el) => {
            el.classList.toggle('editing', el.dataset.roleName === name);
        });
        setRoleMsg(`已载入「${name}」（${res.chars} 字符），修改后点左侧按钮保存`, true);
        refreshRoleEditorAvatarBar(name);
        refreshRoleTrialSessionBar(name);
        const shareDrawer = document.getElementById('roleShareDrawerBox');
        if (shareDrawer && !shareDrawer.hidden)
            void runRoleShareInspect();
        void loadRoleSnapshots(name, seq);
        void loadRoleBondDiary(name, seq);
        void loadRoleLorebook(name, seq);
        if (scrollToEditor && details) {
            details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            document.getElementById('newRoleContent').focus({ preventScroll: true });
        }
    }
    catch (err) {
        if (seq !== roleEditReqSeq)
            return;
        setRoleMsg('读取失败：' + (err?.message ?? err), false);
    }
}
async function applyActiveRole(name) {
    try {
        const r = await api('/api/role', 'POST', { role: name || null });
        if (!r.ok) {
            setRoleMsg('❌ ' + (r.error || '切换人格失败'), false);
            showConsoleToast('❌ ' + (r.error || '切换人格失败'));
            return false;
        }
        const msg = name ? `✅ 已启用人格「${name}」（下一条消息生效）` : '✅ 已停用角色扮演';
        setRoleMsg(msg, true);
        showConsoleToast(msg);
        await Promise.all([refreshRoles(), refresh()]);
        return true;
    }
    catch (err) {
        setRoleMsg('❌ ' + (err?.message ?? err), false);
        return false;
    }
}
function resetRoleForm() {
    roleEditReqSeq += 1;
    if (typeof window !== 'undefined' && window.HakimiStore) {
        window.HakimiStore.set('editingRole', '');
        window.HakimiStore.markDirty('persona', false);
    }
    document.getElementById('newRoleName').value = '';
    document.getElementById('newRoleContent').value = '';
    roleEditorState = { mode: 'new', name: '', sha256: '' };
    const details = document.getElementById('roleEditorDetails');
    if (details)
        details.open = true;
    document
        .querySelectorAll('#roleList .persona-item')
        .forEach((el) => el.classList.remove('editing'));
    renderRoleEditor();
    syncQuickMetaFromEditorText('');
    updateRoleEditorWarnings();
    refreshRoleEditorAvatarBar('');
    refreshRoleTrialSessionBar('');
    const shareDrawer = document.getElementById('roleShareDrawerBox');
    if (shareDrawer)
        shareDrawer.hidden = true;
    clearRoleSnapshotsView('选择编辑某个人格后查看历史版本（每次保存前自动留档，最多保留 20 份）。');
    clearRoleBondDiaryView('选择编辑某个人格后查看专属第一人称手账。');
    clearRoleLorebookView('选择编辑某个人格后查看专属世界书词条。');
    setRoleMsg('已切回新建人格模式');
}
const SNAPSHOT_REASON_LABELS = {
    before_update: '保存前留档',
    before_delete: '删除前留档',
    before_rollback: '回滚前留档',
    before_cocreate: 'AI 共创前留档',
    before_cli_edit: 'IDE 共创前留档',
    before_force_overwrite: '冲突覆盖前留档',
    before_soul_market_overwrite: '集市重领前留档',
};
function clearRoleSnapshotsView(hint = '') {
    const cnt = document.getElementById('roleSnapshotsCount');
    const box = document.getElementById('roleSnapshotsList');
    if (cnt)
        cnt.textContent = '';
    if (box)
        box.innerHTML = `<span class="meta">${esc(hint || '暂无历史快照')}</span>`;
}
async function loadRoleSnapshots(name, expectedSeq = roleEditReqSeq) {
    const cnt = document.getElementById('roleSnapshotsCount');
    const box = document.getElementById('roleSnapshotsList');
    if (!box || !name)
        return;
    try {
        const r = await api(('/api/roles/snapshots?name=' + encodeURIComponent(name)));
        if (expectedSeq !== roleEditReqSeq || (roleEditorState.mode === 'edit' && roleEditorState.name !== name))
            return;
        if (!r?.ok) {
            clearRoleSnapshotsView('读取历史快照失败');
            return;
        }
        const list = Array.isArray(r.snapshots) ? r.snapshots : [];
        if (cnt)
            cnt.textContent = list.length ? `（${list.length} 份）` : '（暂无）';
        if (!list.length) {
            clearRoleSnapshotsView(`「${name}」暂无历史快照；后续每次保存或修改前会自动留档一份。`);
            return;
        }
        box.replaceChildren();
        for (const snap of list) {
            const row = document.createElement('div');
            row.className = 'sm-entry-item';
            const left = document.createElement('div');
            left.style.flex = '1';
            left.style.minWidth = '200px';
            const timeStr = snap.savedAt
                ? new Date(snap.savedAt).toLocaleString('zh-CN', { hour12: false })
                : '未知时间';
            const reasonStr = SNAPSHOT_REASON_LABELS[snap.reason] || snap.reason || '留档';
            const head = document.createElement('div');
            head.style.display = 'flex';
            head.style.gap = '6px';
            head.style.flexWrap = 'wrap';
            head.style.alignItems = 'center';
            head.style.marginBottom = '3px';
            head.innerHTML = `<span class="pill b">${esc(reasonStr)}</span><span class="meta">${esc(timeStr)} · ${esc(snap.chars)} 字符</span>`;
            const prev = document.createElement('div');
            prev.className = 'meta';
            prev.textContent = snap.preview || '(空)';
            left.append(head, prev);
            const btnWrap = document.createElement('div');
            btnWrap.className = 'row';
            btnWrap.style.gap = '6px';
            const pvBtn = document.createElement('button');
            pvBtn.type = 'button';
            pvBtn.className = 'small';
            pvBtn.textContent = '预览载入对比';
            pvBtn.title = '将该历史快照全文载入编辑器预览，不会立即覆盖磁盘，点保存才正式生效';
            pvBtn.addEventListener('click', async () => {
                const sr = await api(`/api/roles/snapshot-content?name=${encodeURIComponent(name)}&snapshotId=${encodeURIComponent(snap.id)}`);
                if (!sr?.ok || !sr.snapshot) {
                    showConsoleToast(sr?.error || '读取历史快照内容失败');
                    return;
                }
                const ta = document.getElementById('newRoleContent');
                if (ta) {
                    ta.value = sr.snapshot.content || '';
                    syncQuickMetaFromEditorText(ta.value);
                    updateRoleEditorWarnings();
                    ta.focus();
                }
                setRoleMsg(`已载入 ${timeStr} 的历史快照到编辑器预览（尚未覆盖磁盘，点「保存」生效）`, true);
                showConsoleToast('已载入历史快照至编辑器预览');
            });
            const rbBtn = document.createElement('button');
            rbBtn.type = 'button';
            rbBtn.className = 'small';
            rbBtn.textContent = '↩ 恢复此版本';
            rbBtn.addEventListener('click', async () => {
                if (!(await uiConfirm(`确定将「${name}」回滚至 ${timeStr} 的历史快照（当前版本会先自动备份，且保留现有绑定头像）？`)))
                    return;
                const rr = await api('/api/roles/rollback', 'POST', { name, snapshotId: snap.id });
                if (!rr?.ok) {
                    showConsoleToast('❌ ' + (rr?.error || '回滚失败'));
                    return;
                }
                if (roleEditorState.mode === 'edit' && roleEditorState.name === name) {
                    roleEditorState.sha256 = rr.sha256 || roleEditorState.sha256 || '';
                    const ta = document.getElementById('newRoleContent');
                    if (ta)
                        ta.value = rr.content || '';
                    syncQuickMetaFromEditorText(rr.content || '');
                    updateRoleEditorWarnings();
                    setRoleMsg(`✅ 已将「${name}」恢复到 ${timeStr} 的快照（保留当前绑定头像）`, true);
                    void loadRoleSnapshots(name, roleEditReqSeq);
                }
                showConsoleToast(`✅ 已回滚「${name}」至历史快照`);
                if (typeof refreshRoles === 'function')
                    void refreshRoles({ force: true });
            });
            btnWrap.append(pvBtn, rbBtn);
            row.append(left, btnWrap);
            box.appendChild(row);
        }
    }
    catch {
        clearRoleSnapshotsView('读取历史快照失败');
    }
}
async function loadRoleLorebook(name, expectedSeq = roleEditReqSeq) {
    if (!document.getElementById('roleLorebookList') || !name)
        return;
    try {
        const r = await api(('/api/roles/lorebook?role=' + encodeURIComponent(name)));
        if (expectedSeq !== roleEditReqSeq || (roleEditorState.mode === 'edit' && roleEditorState.name !== name))
            return;
        if (!r?.ok) {
            clearRoleLorebookView('读取世界书失败');
            return;
        }
        roleLorebookEntries = Array.isArray(r.entries) ? r.entries : [];
        roleLorebookEditingUid = null;
        const msg = document.getElementById('loreStatusMsg');
        if (msg) {
            msg.textContent = `当前管理角色：${name}`;
            msg.className = 'meta';
        }
        renderRoleLorebookList(name);
    }
    catch {
        clearRoleLorebookView('读取世界书失败');
    }
}
document.getElementById('loreAddEntryBtn')?.addEventListener('click', async function () {
    const roleName = resolveCurrentLoreRoleName();
    if (!roleName) {
        showConsoleToast('请先选择或填写人格名后再添加世界书词条');
        return;
    }
    const rawKeys = document.getElementById('loreKeyInput')?.value?.trim() || '';
    const rawSec = document.getElementById('loreSecKeyInput')?.value?.trim() || '';
    const content = document.getElementById('loreContentInput')?.value?.trim() || '';
    const selectiveLogic = Number(document.getElementById('loreLogicSelect')?.value) || 0;
    const sticky = Math.max(0, Math.min(12, Number(document.getElementById('loreStickyInput')?.value ?? 2)));
    const keys = rawKeys
        .split(/[,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const keysecondary = rawSec
        ? rawSec
            .split(/[,，]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    if (!keys.length || !content) {
        showConsoleToast('请填写触发关键词与唤醒设定正文');
        return;
    }
    this.disabled = true;
    try {
        const next = [...roleLorebookEntries];
        const newItem = {
            uid: roleLorebookEditingUid ?? Date.now() % 1000000,
            key: keys,
            keysecondary,
            selectiveLogic,
            sticky,
            content,
            enabled: true,
            insertion_order: next.length * 10 + 10,
        };
        const existIdx = roleLorebookEditingUid != null ? next.findIndex((x) => x.uid === roleLorebookEditingUid) : -1;
        if (existIdx >= 0)
            next[existIdx] = { ...next[existIdx], ...newItem };
        else
            next.push(newItem);
        const ok = await persistRoleLorebook(roleName, next, existIdx >= 0 ? '已更新世界书词条' : '已添加世界书词条');
        if (ok) {
            roleLorebookEditingUid = null;
            document.getElementById('loreKeyInput').value = '';
            document.getElementById('loreSecKeyInput').value = '';
            document.getElementById('loreContentInput').value = '';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('roleLorebookList')?.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-lore-act]');
    if (!btn)
        return;
    const roleName = resolveCurrentLoreRoleName();
    if (!roleName)
        return;
    const idx = Number(btn.dataset.loreIdx);
    const ent = roleLorebookEntries[idx];
    if (!ent)
        return;
    const act = btn.dataset.loreAct;
    if (act === 'edit') {
        roleLorebookEditingUid = ent.uid;
        document.getElementById('loreKeyInput').value = Array.isArray(ent.key)
            ? ent.key.join(', ')
            : String(ent.key || '');
        document.getElementById('loreSecKeyInput').value = Array.isArray(ent.keysecondary)
            ? ent.keysecondary.join(', ')
            : '';
        document.getElementById('loreLogicSelect').value = String(ent.selectiveLogic ?? 0);
        document.getElementById('loreStickyInput').value = String(ent.sticky ?? 2);
        document.getElementById('loreContentInput').value = ent.content || '';
        document.getElementById('loreContentInput')?.focus();
        return;
    }
    if (act === 'toggle') {
        const next = roleLorebookEntries.map((item, i) => i === idx ? { ...item, enabled: item.enabled === false } : item);
        await persistRoleLorebook(roleName, next, '已切换世界书词条状态');
        return;
    }
    if (act === 'delete') {
        const next = roleLorebookEntries.filter((_, i) => i !== idx);
        await persistRoleLorebook(roleName, next, '已移除该世界书词条');
    }
});
function notifySelfRefSynced() {
    if (typeof __personaTabFetchAt === 'object' && __personaTabFetchAt) {
        __personaTabFetchAt.studio = 0;
    }
    if (typeof loadRefImages === 'function') {
        void loadRefImages();
    }
}
async function syncRoleAvatarToSelfRefAction(roleName) {
    if (!roleName)
        return;
    try {
        const r = await api('/api/roles/sync-self-ref', 'POST', { name: roleName });
        if (!r?.ok) {
            showConsoleToast(r?.error || '同步角色头像失败');
            return;
        }
        notifySelfRefSynced();
        const msg = r.reused
            ? `已将「${roleName}」头像设为生图工作室「本人」主设参考图`
            : `已同步「${roleName}」头像至生图工作室「本人」主设参考图`;
        setRoleMsg(msg, true);
        showConsoleToast(msg);
    }
    catch (err) {
        showConsoleToast('同步失败：' + (err?.message ?? err));
    }
}
function refreshRoleEditorAvatarBar(roleName) {
    const bar = document.getElementById('roleEditorAvatarBar');
    if (!bar)
        return;
    if (!roleName || roleEditorState.mode !== 'edit') {
        bar.hidden = true;
        return;
    }
    bar.hidden = false;
    const info = roleCache.find((it) => it.name === roleName) || null;
    const imgEl = document.getElementById('roleEditorAvatarImg');
    const fbEl = document.getElementById('roleEditorAvatarFallback');
    const titleEl = document.getElementById('roleEditorAvatarTitle');
    const metaEl = document.getElementById('roleEditorAvatarMeta');
    const syncBtn = document.getElementById('roleSyncSelfRefBtn');
    const hasAv = Boolean(info?.hasAvatar && info?.avatar);
    const isSvg = /\.svg$/i.test(String(info?.avatar || ''));
    if (titleEl) {
        titleEl.textContent =
            info?.displayName && info.displayName !== roleName
                ? `${roleName}（${info.displayName}）专属头像`
                : `「${roleName}」专属头像`;
    }
    if (metaEl) {
        if (hasAv) {
            const creditPart = info?.avatarCredit ? ` · ${info.avatarCredit}` : '';
            const syncHint = isSvg
                ? '（SVG 矢量头像仅用于界面展示，上传位图可同步至生图本人）'
                : ' · 可一键同步为生图工作室「本人」参考图';
            metaEl.textContent = `已绑定 ${info.avatar}${creditPart}${syncHint}`;
        }
        else {
            metaEl.textContent = '尚未绑定头像，可上传 PNG / JPG / WebP / SVG 并自动写入 YAML Frontmatter。';
        }
    }
    if (syncBtn) {
        syncBtn.hidden = !(hasAv && !isSvg);
    }
    bindRoleAvatarImg(imgEl, fbEl, roleName, hasAv ? info.avatar : '');
}
document.getElementById('roleUploadAvatarBtn')?.addEventListener('click', () => {
    if (roleEditorState.mode !== 'edit' || !roleEditorState.name) {
        showConsoleToast('请先保存或选择要绑定头像的人格');
        return;
    }
    document.getElementById('roleAvatarUploadInput')?.click();
});
document.getElementById('roleSyncSelfRefBtn')?.addEventListener('click', () => {
    if (roleEditorState.mode === 'edit' && roleEditorState.name) {
        void syncRoleAvatarToSelfRefAction(roleEditorState.name);
    }
});
document.getElementById('roleAvatarUploadInput')?.addEventListener('change', async function () {
    const file = this.files && this.files[0];
    this.value = '';
    if (!file || roleEditorState.mode !== 'edit' || !roleEditorState.name)
        return;
    if (file.size > 3 * 1024 * 1024) {
        showConsoleToast('角色头像文件过大（上限 3MB）');
        return;
    }
    const roleName = roleEditorState.name;
    const uploadBtn = document.getElementById('roleUploadAvatarBtn');
    if (uploadBtn)
        uploadBtn.disabled = true;
    try {
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('读取头像文件失败'));
            reader.readAsDataURL(file);
        });
        const isRaster = !/\.svg$/i.test(file.name) && file.type !== 'image/svg+xml';
        const r = await api('/api/roles/avatar', 'POST', {
            name: roleName,
            fileName: file.name,
            data: dataUrl,
            syncSelfRef: isRaster,
        });
        if (!r?.ok) {
            showConsoleToast(r?.error || '上传角色头像失败');
            return;
        }
        invalidateRoleAvatarCache(roleName);
        if (r.selfRefSync?.synced)
            notifySelfRefSynced();
        await refreshRoles({ force: true });
        await openRoleForEdit(roleName, { scrollToEditor: false });
        showConsoleToast(r.selfRefSync?.synced
            ? `已更新「${roleName}」头像并同步为生图工作室「本人」参考图`
            : `已更新「${roleName}」专属头像`);
    }
    catch (err) {
        showConsoleToast('上传头像失败：' + (err?.message ?? err));
    }
    finally {
        if (uploadBtn)
            uploadBtn.disabled = false;
    }
});
function appendRoleCards(r, activeOverrides, box) {
    for (const role of roleCache) {
        const isCurrent = role.name === r.current;
        const isEditing = roleEditorState.mode === 'edit' && roleEditorState.name === role.name;
        const item = document.createElement('div');
        item.className = 'persona-item' + (isCurrent ? ' active' : '') + (isEditing ? ' editing' : '');
        item.dataset.roleName = role.name;
        const topRow = document.createElement('div');
        topRow.className = 'persona-card-top';
        const avWrap = document.createElement('div');
        avWrap.className = 'persona-avatar-wrap';
        const avImg = document.createElement('img');
        avImg.className = 'persona-avatar-thumb';
        avImg.alt = `${role.name} 头像`;
        avImg.hidden = true;
        const avFallback = document.createElement('span');
        avFallback.className = 'persona-avatar-fallback';
        avFallback.textContent = roleAvatarInitial(role.displayName || role.name);
        avWrap.append(avImg, avFallback);
        if (role.hasAvatar && role.avatar) {
            bindRoleAvatarImg(avImg, avFallback, role.name, role.avatar);
        }
        const headWrap = document.createElement('div');
        headWrap.style.minWidth = '0';
        headWrap.style.flex = '1';
        const head = document.createElement('span');
        head.className = 'persona-item-head';
        const title = document.createElement('strong');
        title.textContent = role.name;
        head.appendChild(title);
        if (isCurrent) {
            const badge = document.createElement('span');
            badge.className = 'persona-badge';
            badge.textContent = '✓ 当前启用中';
            head.appendChild(badge);
        }
        if (role.version) {
            const vBadge = document.createElement('span');
            vBadge.className = 'pill';
            vBadge.style.fontSize = '11px';
            vBadge.textContent = `v${role.version}`;
            head.appendChild(vBadge);
        }
        const boundKeysForCard = Object.entries(activeOverrides)
            .filter(([, rn]) => rn === role.name)
            .map(([k]) => k);
        if (boundKeysForCard.length > 0) {
            const sBadge = document.createElement('span');
            sBadge.className = 'pill b';
            sBadge.style.fontSize = '11px';
            sBadge.title = '专属试聊会话：' + boundKeysForCard.join(', ');
            sBadge.textContent = `试聊绑定 ${boundKeysForCard.length}`;
            head.appendChild(sBadge);
        }
        if (role.truncated) {
            const badge = document.createElement('span');
            badge.className = 'persona-badge warn';
            badge.textContent = '超出上限';
            badge.title = `有效内容 ${role.charsV2 ?? role.chars} 字符，超出上限 ${roleInjectMax}`;
            head.appendChild(badge);
        }
        headWrap.appendChild(head);
        if (Array.isArray(role.tags) && role.tags.length > 0) {
            const tagRow = document.createElement('div');
            tagRow.className = 'persona-tag-row';
            for (const t of role.tags.slice(0, 4)) {
                const chip = document.createElement('span');
                chip.className = 'persona-tag-chip';
                chip.textContent = t;
                tagRow.appendChild(chip);
            }
            headWrap.appendChild(tagRow);
        }
        topRow.append(avWrap, headWrap);
        const meta = document.createElement('small');
        const injection = `注入 ${role.injectedV2 ?? role.chars} 字符`;
        const descLine = role.tagline || role.excerpt || '';
        meta.textContent = `共 ${role.chars} 字符 · ${injection}${descLine ? ' · ' + descLine : ''}`;
        const actions = document.createElement('div');
        actions.className = 'persona-item-actions';
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = isCurrent ? 'small' : 'small primary';
        applyBtn.textContent = isCurrent ? '停用此人格' : '启用此人格';
        applyBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            applyActiveRole(isCurrent ? null : role.name);
        });
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'small';
        editBtn.textContent = '✎\uFE0E 编辑内容';
        editBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            openRoleForEdit(role.name, { scrollToEditor: true });
        });
        actions.append(applyBtn, editBtn);
        if (role.hasAvatar && role.avatar && !/\.svg$/i.test(String(role.avatar))) {
            const syncSelfBtn = document.createElement('button');
            syncSelfBtn.type = 'button';
            syncSelfBtn.className = 'small';
            syncSelfBtn.title = '将此角色卡绑定的头像一键设为 AGY 生图工作室「本人」主设参考图';
            syncSelfBtn.textContent = '同步生图本人';
            syncSelfBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                void syncRoleAvatarToSelfRefAction(role.name);
            });
            actions.appendChild(syncSelfBtn);
        }
        item.append(topRow, meta, actions);
        item.addEventListener('click', () => openRoleForEdit(role.name, { scrollToEditor: true }));
        box.appendChild(item);
    }
}
