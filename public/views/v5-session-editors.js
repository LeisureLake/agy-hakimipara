async function saveRoleEditorForm({ applyAfterSave = false, forceOverwrite = false } = {}) {
    const name = document.getElementById('newRoleName').value.trim();
    const content = document.getElementById('newRoleContent').value.trim();
    if (!name) {
        setRoleMsg('请先填人格名', false);
        return;
    }
    const editing = roleEditorState.mode === 'edit';
    const exists = roleCache.some((role) => role.name === name);
    const sameEditedTarget = editing && roleEditorState.name === name;
    if (editing && roleEditorState.name !== name) {
        const renamed = await api('/api/roles/rename', 'POST', { from: roleEditorState.name, to: name });
        if (!renamed.ok) {
            setRoleMsg('❌ ' + (renamed.error || '重命名失败'), false);
            return;
        }
    }
    const endpoint = editing || exists ? '/api/roles/update' : '/api/roles/create';
    const payload = {
        name,
        content,
    };
    if (endpoint === '/api/roles/update' && sameEditedTarget && roleEditorState.sha256) {
        payload.expectedSha256 = roleEditorState.sha256;
        if (forceOverwrite)
            payload.forceOverwrite = true;
    }
    const r = await api(endpoint, 'POST', payload);
    if (!r.ok && r.conflict && r.code === 'ERR_ROLE_SHA256_MISMATCH') {
        const confirmForce = await uiConfirm(`检测到人格「${name}」在外部（如 IDE CLI 或其他窗口）已被修改。\n\n` +
            '点击「确定」将先自动备份磁盘上的外部版本到历史快照，再保存当前编辑器内容；\n' +
            '点击「取消」则暂不覆盖（您可另存为副本或重新点击角色卡片载入磁盘最新版）。');
        if (confirmForce) {
            await saveRoleEditorForm({ applyAfterSave, forceOverwrite: true });
        }
        else {
            setRoleMsg('已取消覆盖：该角色在磁盘上有外部新版本，可另存为副本或重新点击卡片载入最新版', false);
        }
        return;
    }
    if (!r.ok) {
        setRoleMsg('❌ ' + (r.error || '保存失败'), false);
        showConsoleToast('❌ ' + (r.error || '保存失败'));
        return;
    }
    roleEditorState = { mode: 'edit', name, sha256: r.sha256 || '' };
    updateRoleEditorWarnings();
    if ((r.warnings || []).length) {
        const warnEl = document.getElementById('roleEditorWarnings');
        if (warnEl && !warnEl.textContent)
            warnEl.textContent = '⚠️ ' + r.warnings.join('；');
    }
    if (applyAfterSave) {
        await applyActiveRole(name);
        setRoleMsg(`✅ 已保存并启用「${name}」`, true);
    }
    else {
        setRoleMsg(`✅ 已保存「${name}」`, true);
        showConsoleToast(`✅ 已保存人格「${name}」`);
        await refreshRoles();
    }
    if (typeof loadRoleSnapshots === 'function')
        void loadRoleSnapshots(name);
}
document
    .getElementById('roleCreate')
    .addEventListener('click', () => saveRoleEditorForm({ applyAfterSave: false }));
document
    .getElementById('roleSaveAndApply')
    .addEventListener('click', () => saveRoleEditorForm({ applyAfterSave: true }));
document.getElementById('roleDuplicate').addEventListener('click', async () => {
    const source = document.getElementById('newRoleName').value.trim();
    const content = document.getElementById('newRoleContent').value.trim();
    const rawTarget = await uiPrompt('把当前内容另存为新的人格，请输入名称：', source ? source + '-副本' : '');
    const target = (rawTarget || '').trim();
    if (!target)
        return;
    const r = await api('/api/roles/create', 'POST', { name: target, content });
    if (!r.ok) {
        setRoleMsg('❌ ' + (r.error || '另存失败'), false);
        return;
    }
    document.getElementById('newRoleName').value = target;
    roleEditorState = { mode: 'edit', name: target, sha256: r.sha256 || '' };
    renderRoleEditor();
    setRoleMsg(`✅ 已另存为「${target}」`, true);
    showConsoleToast(`✅ 已另存为「${target}」`);
    refreshRoles();
});
document.getElementById('roleDelete').addEventListener('click', async () => {
    const name = document.getElementById('newRoleName').value.trim();
    if (!name) {
        setRoleMsg('请先选择或填写要删除的人格名', false);
        return;
    }
    if (!(await uiConfirm(`确定删除人格「${name}」？该操作不可撤销（roles/${name}.md）。`)))
        return;
    const r = await api('/api/roles/delete', 'POST', { name });
    if (!r.ok) {
        setRoleMsg('❌ ' + (r.error || '删除失败'), false);
        return;
    }
    resetRoleForm();
    const msg = r.clearedCurrent ? `已删除「${name}」，并停用了该人格` : `已删除「${name}」`;
    setRoleMsg(msg, true);
    showConsoleToast(msg);
    refreshRoles();
    refresh();
});
document.getElementById('roleFormReset').addEventListener('click', () => resetRoleForm());
document.getElementById('newRoleContent').addEventListener('input', updateRoleEditorWarnings);
document.getElementById('newRoleContent').addEventListener('scroll', syncRoleEditorBackdropScroll);
// ── 仿真提示词 ──────────────────────────────────────────────────────────────
document.getElementById('simPromptEdit').addEventListener('click', () => {
    setSimEditing(true);
    setSimMsg('编辑中：改完点「保存沙箱提示词」。保存前会自动备份到 state/preset-backups/。');
});
document.getElementById('simPromptCancel').addEventListener('click', () => {
    document.getElementById('simPromptText').value = simPromptOriginal;
    setSimEditing(false);
    setSimMsg('已放弃修改');
});
document.getElementById('simPromptPreset').addEventListener('change', async () => {
    await refreshSimPrompt();
    if (typeof window.animateSubPanel === 'function') {
        window.animateSubPanel(document.getElementById('simPromptText'));
    }
});
document.getElementById('simPromptSave').addEventListener('click', async () => {
    const content = document.getElementById('simPromptText').value;
    if (!(await uiConfirm('确定保存猫猫沙箱提示词（cat-workspace/AGENTS.md）？保存前会自动备份原文件，下一轮对话即生效。')))
        return;
    setSimMsg('保存中…');
    const r = await api('/api/preset/sim-prompt', 'POST', { preset: simPromptPreset, content });
    if (!r.ok) {
        setSimMsg('❌ ' + (r.error || '保存失败'), false);
        return;
    }
    if (r.unchanged) {
        simPromptOriginal = content;
        setSimEditing(false);
        setSimMsg('内容没有变化，未重复写入文件', true);
        return;
    }
    simPromptOriginal = content;
    setSimEditing(false);
    setSimMsg('✅ 已保存猫猫沙箱提示词（下一轮生效）', true);
    showConsoleToast('✅ 沙箱提示词已保存');
    document.getElementById('simPromptWarnings').textContent = (r.warnings || []).length
        ? '⚠️ ' + r.warnings.join('；')
        : '';
    document.getElementById('simPromptStatus').textContent =
        `${r.status?.label || simPromptPreset} · ${content.length} 字符 · 已保存`;
});
document.getElementById('simPromptRestore').addEventListener('click', async () => {
    if (!(await uiConfirm('确定还原到上一次保存前的备份？当前改动会先自动备份。')))
        return;
    const r = await api('/api/preset/sim-prompt/restore', 'POST', { preset: simPromptPreset });
    if (!r.ok) {
        setSimMsg('❌ ' + (r.error || '还原失败'), false);
        return;
    }
    setSimMsg(`✅ 已还原（${r.restoredFrom}）`, true);
    showConsoleToast('✅ 已还原上次备份');
    refreshSimPrompt();
});
// ── 人格注入上限 ────────────────────────────────────────────────────────────
document.getElementById('roleInjectMaxSave').addEventListener('click', async () => {
    const msg = document.getElementById('roleInjectMaxMsg');
    const value = Number(document.getElementById('roleInjectMax').value);
    if (!Number.isFinite(value) || value < 1000 || value > 20000) {
        msg.textContent = '请输入 1000~20000 之间的整数';
        msg.className = 'meta err';
        return;
    }
    const r = await api('/api/roles/limit', 'POST', { maxInjectChars: value });
    msg.textContent = r.ok ? `✅ 已设为 ${r.maxInjectChars} 字符，下一条消息生效` : '❌ ' + (r.error || '保存失败');
    msg.className = r.ok ? 'meta ok' : 'meta err';
    if (r.ok) {
        roleInjectMax = r.maxInjectChars;
        updateRoleEditorWarnings();
        refreshRoles();
    }
});
// ── 模型与思考强度保存 / 刷新 ───────────────────────────────────────────────
document.getElementById('dshModelRefresh').addEventListener('click', async function () {
    const msg = document.getElementById('dshEffortMsg');
    this.disabled = true;
    msg.textContent = '正在刷新模型列表…';
    msg.className = 'meta';
    try {
        const r = await refreshDshModel(true);
        if (typeof window.staggerRevealCards === 'function') {
            window.staggerRevealCards(document.querySelectorAll('#msModelGrid .ms-model-card, #msEffortTrack'), { baseDelay: 0, stepMs: 36, maxDelay: 380 });
        }
        if (r && typeof showConsoleToast === 'function') {
            showConsoleToast(`已刷新模型列表（共 ${(r.models || []).length} 个）`);
        }
    }
    finally {
        this.disabled = false;
    }
});
let __msAutoSaveTimer = 0;
let __msSaveSeq = 0;
async function saveModelAndEffortNow() {
    const modelSel = document.getElementById('dshModelSelect');
    const model = modelSel ? modelSel.value.trim() : '';
    const effort = document.getElementById('dshEffortSelect')?.value || 'medium';
    const msg = document.getElementById('dshEffortMsg');
    const scopeKey = typeof msSelectedScopeKey === 'string' ? msSelectedScopeKey.trim() : '';
    const seq = ++__msSaveSeq;
    if (msg) {
        msg.textContent = '自动保存中…';
        msg.className = 'meta';
    }
    try {
        if (scopeKey && typeof saveSessionModelOverride === 'function') {
            const r = await saveSessionModelOverride(scopeKey, { model, effort });
            if (seq !== __msSaveSeq)
                return;
            const savedModel = r.model || model || '-';
            const savedEffort = r.reasoningEffort === 'none' ? '不指定（跟随模型）' : r.reasoningEffort || effort;
            const info = typeof resolveChatTargetMetaInfo === 'function'
                ? resolveChatTargetMetaInfo(scopeKey)
                : { displayName: scopeKey };
            if (msg) {
                msg.textContent = `已自动保存 · 「${info.displayName}」${savedModel} (${savedEffort})`;
                msg.className = 'meta ok';
            }
            if (typeof showConsoleToast === 'function')
                showConsoleToast(`已为 ${info.displayName} 切换为 ${savedModel}`);
            await refreshDshModel(false, { keepMsg: true });
            pulseElementClass(document.getElementById('dshModelText'), 'is-ms-chip-pulse', 600);
            pulseElementClass(document.getElementById('msActiveEffortChip'), 'is-ms-chip-pulse', 600);
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            refresh();
            return;
        }
        const payload = { reasoningEffort: effort };
        if (model)
            payload.model = model;
        const r = await api('/api/engine/model', 'POST', payload);
        if (seq !== __msSaveSeq)
            return;
        const savedModel = r.model || model || '-';
        if (r.ok) {
            if (msg) {
                msg.textContent = '已自动保存 · 下一条消息生效';
                msg.className = 'meta ok';
            }
            updateLiveModelChip(savedModel, r.reasoningEffort || effort);
            if (typeof showConsoleToast === 'function')
                showConsoleToast(`全局模型已自动保存为 ${savedModel}`);
            await refreshDshModel(false, { keepMsg: true });
            pulseElementClass(document.getElementById('dshModelText'), 'is-ms-chip-pulse', 600);
            pulseElementClass(document.getElementById('msActiveEffortChip'), 'is-ms-chip-pulse', 600);
            if (typeof renderV2WakeMonitor === 'function')
                void renderV2WakeMonitor();
            refresh();
        }
        else if (msg) {
            msg.textContent = '保存失败：' + (r.error || '未知错误');
            msg.className = 'meta err';
        }
    }
    catch (error) {
        if (seq === __msSaveSeq && msg) {
            msg.textContent = '保存失败：' + (error?.message ?? error);
            msg.className = 'meta err';
        }
    }
}
window.autoSaveModelSelection = function autoSaveModelSelection({ delayMs = 160 } = {}) {
    if (__msAutoSaveTimer)
        clearTimeout(__msAutoSaveTimer);
    const msg = document.getElementById('dshEffortMsg');
    if (msg) {
        msg.textContent = '即将自动保存…';
        msg.className = 'meta';
    }
    __msAutoSaveTimer = setTimeout(() => {
        __msAutoSaveTimer = 0;
        void saveModelAndEffortNow();
    }, Math.max(0, Number(delayMs) || 0));
};
const __ovSilentSeg = document.getElementById('ovSilentSeg');
async function setOverviewSilentMode(next) {
    const mode = next === 'silent' ? 'silent' : 'active';
    const toggle = document.getElementById('silentToggle');
    if (toggle) {
        toggle.checked = mode === 'silent';
        toggle.disabled = true;
    }
    if (__ovSilentSeg) {
        __ovSilentSeg.classList.add('is-busy');
        __ovSilentSeg.querySelectorAll('[data-silent-mode]').forEach((btn) => {
            const on = btn.getAttribute('data-silent-mode') === mode;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        __ovSilentSeg.__lgSeg?.sync?.();
    }
    try {
        await api('/api/role-mode', 'POST', { mode });
        await refresh();
    }
    finally {
        if (toggle)
            toggle.disabled = false;
        if (__ovSilentSeg)
            __ovSilentSeg.classList.remove('is-busy');
    }
}
if (__ovSilentSeg) {
    if (typeof window.mountLiquidSegmented === 'function' && !__ovSilentSeg.__lgSeg) {
        window.mountLiquidSegmented(__ovSilentSeg, {
            itemSelector: '[data-silent-mode]',
            activeClass: 'is-active',
            onPick: (btn) => {
                if (btn && !btn.classList.contains('is-active'))
                    btn.click();
            },
        });
    }
    __ovSilentSeg.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('[data-silent-mode]');
        if (!btn || btn.classList.contains('is-active'))
            return;
        void setOverviewSilentMode(btn.getAttribute('data-silent-mode'));
    });
}
document.getElementById('silentToggle')?.addEventListener('change', function () {
    void setOverviewSilentMode(this.checked ? 'silent' : 'active');
});
document.getElementById('tsSend').addEventListener('click', async () => {
    const r = await api('/api/test-send', 'POST', {
        kind: document.getElementById('tsKind').value,
        id: document.getElementById('tsId').value.trim(),
        message: document.getElementById('tsMsg').value,
    });
    document.getElementById('tsMsg2').textContent = r.ok
        ? '✅ 已发送 message_id=' + r.message_id
        : '❌ ' + (r.error || '失败');
    document.getElementById('tsMsg2').className = r.ok ? 'meta ok' : 'meta err';
});
document.getElementById('restartBtn').addEventListener('click', async () => {
    if (!(await uiConfirm('确定重启桥接？')))
        return;
    const msgEl = document.getElementById('restartMsg');
    let prevBootId = '';
    try {
        const r = await api('/api/restart?recycle=1', 'POST', {});
        prevBootId = String(r?.previousBootId || '');
        msgEl.textContent = r?.message || '正在重启…';
    }
    catch {
        msgEl.textContent = '正在重启…';
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
    for (let i = 0; i < 20; i += 1) {
        try {
            const [st, ver] = await Promise.all([
                api('/api/status'),
                prevBootId ? api('/api/system/version').catch(() => null) : Promise.resolve(null),
            ]);
            const rotated = !prevBootId || !ver?.bootId || (ver.bootId !== prevBootId && !ver.restarting);
            if (st && st.mode && rotated) {
                if (window.__CAT_MCP_APP__) {
                    msgEl.textContent = '桥接已重启完成';
                    if (typeof refresh === 'function')
                        await refresh();
                    if (typeof showConsoleToast === 'function')
                        showConsoleToast('桥接后台已重启完成');
                    return;
                }
                try {
                    window.location.reload();
                }
                catch {
                    if (typeof showUiStaleBanner === 'function')
                        showUiStaleBanner();
                }
                return;
            }
        }
        catch {
            globalThis.noteFallback?.('sessions:fallback:all');
        }
        await new Promise((resolve) => setTimeout(resolve, 750));
    }
});
document.getElementById('clearWsBtn').addEventListener('click', async () => {
    if (!(await uiConfirm('确定清空整个「QQ 聊天」工作区？\n将归档全部 QQ 会话、清除所有上下文映射、清空活动日志。\n此操作不可撤销。')))
        return;
    const r = await api('/api/workspace/reset', 'POST', {});
    document.getElementById('clearWsMsg').textContent = r.ok
        ? `✅ 已归档 ${r.archivedCount} 个会话，工作区已清空`
        : '❌ ' + (r.error || '失败');
    document.getElementById('clearWsMsg').className = r.ok ? 'meta ok' : 'meta err';
    refreshSessions();
    refresh();
});
// ── 语音库与语音发送（调试面板） ───────────────────────────────────────────
