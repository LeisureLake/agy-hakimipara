function syncDrawerWhitelistButton() {
    const btn = document.getElementById('sdToggleWlBtn');
    const key = activeSessionDrawerKey;
    if (!btn || !key)
        return;
    if (key.startsWith('bili-')) {
        btn.hidden = true;
        return;
    }
    const parsed = parseUnifiedSessionKey(key);
    if (!parsed ||
        parsed.isBili ||
        (parsed.platform !== 'qq' && parsed.platform !== 'wechat') ||
        !/^\d+$/.test(parsed.rawId)) {
        btn.hidden = true;
        return;
    }
    btn.hidden = false;
    const isGroup = parsed.kind === 'group';
    const rawId = parsed.rawId;
    const isBl = isBlacklistAccessModeUi(parsed.kind);
    const set = readDraftIdSetSafe(isBl ? (isGroup ? 'obDenyGroups' : 'obDenyPrivate') : isGroup ? 'obAllowGroups' : 'obAllowPrivate');
    const inSet = draftSetHasSessionTarget(set, parsed.platform, parsed.kind, rawId);
    const on = isBl ? !inSet : inSet;
    btn.textContent = isBl ? (on ? '加入黑名单拦截' : '解除黑名单') : on ? '移出白名单' : '+ 加入白名单';
    btn.classList.toggle('primary', !on);
}
function renderDrawerToolLogs(key, entries) {
    const box = document.getElementById('sdToolLogBody');
    if (!box)
        return;
    const filtered = (Array.isArray(entries) ? entries : [])
        .filter((e) => String(e?.key || '') === key)
        .slice(0, 40);
    if (!filtered.length) {
        box.innerHTML =
            '<div class="empty-state is-compact"><div class="empty-state-icon"><svg class="lg-sf-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"/></svg></div><strong>暂无工具调用记录</strong><div class="empty-state-desc">该会话触发 AI 调用工具后将在此展示轨迹。</div></div>';
        return;
    }
    const statusFn = typeof v2ToolLogStatus === 'function'
        ? v2ToolLogStatus
        : (e) => e.type === 'result'
            ? e.ok !== false
                ? '<span class="pill g">成功</span>'
                : '<span class="pill r">失败</span>'
            : '<span class="pill b">调用</span>';
    const cellFn = typeof v2ToolLogCell === 'function'
        ? v2ToolLogCell
        : (val) => `<span class="meta">${esc(String(val ?? '-').slice(0, 80))}</span>`;
    let html = '<table><tr><th>时间</th><th>工具</th><th>状态</th><th>参数 / 报错</th></tr>';
    for (const e of filtered) {
        const time = e.time ? new Date(e.time).toLocaleTimeString('zh-CN', { hour12: false }) : '-';
        const detail = e.type === 'call' ? cellFn(e.args, e.tool) : cellFn(e.error);
        html += `<tr><td>${esc(time)}</td><td><code>${esc(e.tool || '-')}</code></td><td>${statusFn(e)}</td><td>${detail}</td></tr>`;
    }
    box.innerHTML = html + '</table>';
}
function syncDrawerHintSelects(key) {
    const ov = (sessionHintOverridesCache &&
        typeof sessionHintOverridesCache === 'object' &&
        sessionHintOverridesCache[key]) ||
        {};
    const defs = [
        ['sdParticipationHintSelect', 'participationHintEnabled'],
        ['sdProactiveHintSelect', 'proactiveHintEnabled'],
    ];
    for (const [elId, field] of defs) {
        const sel = document.getElementById(elId);
        if (!sel)
            continue;
        const globalOn = globalPromptHintsCache[field] !== false;
        const inheritOpt = sel.querySelector('option[value="inherit"]');
        if (inheritOpt)
            inheritOpt.textContent = `跟随全局（当前：${globalOn ? '开启' : '关闭'}）`;
        if (ov[field] === true)
            sel.value = 'on';
        else if (ov[field] === false)
            sel.value = 'off';
        else
            sel.value = 'inherit';
    }
}
let sessionDrawerLoadSeq = 0;
function setDrawerFormControlsDisabled(disabled) {
    for (const id of [
        'sdWakePresetSelect',
        'sdRoleSelect',
        'sdParticipationHintSelect',
        'sdProactiveHintSelect',
        'sdInitPromptText',
        'sdInitPromptSave',
        'sdInitPromptClear',
    ]) {
        const el = document.getElementById(id);
        if (el)
            el.disabled = Boolean(disabled);
    }
}
async function loadSessionDrawerData(key) {
    if (activeSessionDrawerKey !== key)
        return;
    const seq = ++sessionDrawerLoadSeq;
    renderDrawerContextInfo(key);
    syncDrawerWhitelistButton();
    const wakeBox = document.getElementById('sdWakeBody');
    const roleSel = document.getElementById('sdRoleSelect');
    const roleMsg = document.getElementById('sdRoleMsg');
    const wakePresetMsg = document.getElementById('sdWakePresetMsg');
    const hintMsg = document.getElementById('sdHintMsg');
    const promptEl = document.getElementById('sdInitPromptText');
    const promptMsg = document.getElementById('sdInitPromptMsg');
    const logBox = document.getElementById('sdToolLogBody');
    if (wakeBox)
        wakeBox.textContent = '读取唤醒状态中…';
    if (logBox)
        logBox.textContent = '读取日志中…';
    if (roleMsg) {
        roleMsg.textContent = '';
        roleMsg.className = 'meta';
    }
    if (wakePresetMsg) {
        wakePresetMsg.textContent = '';
        wakePresetMsg.className = 'meta';
    }
    if (hintMsg) {
        hintMsg.textContent = '';
        hintMsg.className = 'meta';
    }
    if (promptMsg) {
        promptMsg.textContent = '';
        promptMsg.className = 'meta';
    }
    setDrawerFormControlsDisabled(true);
    const encodedKey = encodeURIComponent(key);
    const [stRes, prRes, logRes, roleRes, cfgRes] = await Promise.allSettled([
        api(`/api/socialV2/state?key=${encodedKey}`),
        api(`/api/socialV2/initial-prompt?key=${encodedKey}`),
        api('/api/socialV2/tool-log?limit=200'),
        api('/api/roles'),
        api('/api/socialV2/config'),
    ]);
    if (activeSessionDrawerKey !== key || seq !== sessionDrawerLoadSeq)
        return;
    setDrawerFormControlsDisabled(false);
    if (roleRes.status === 'fulfilled' && roleRes.value) {
        allRoleNamesCache = Array.isArray(roleRes.value.roles) ? roleRes.value.roles : [];
        globalRoleNameCache = String(roleRes.value.current || '');
        sessionRoleOverridesCache =
            roleRes.value.overrides && typeof roleRes.value.overrides === 'object' ? roleRes.value.overrides : {};
    }
    if (cfgRes.status === 'fulfilled' && cfgRes.value?.config?.wake) {
        const w = cfgRes.value.config.wake;
        globalPromptHintsCache = {
            participationHintEnabled: w.participationHintEnabled !== false,
            proactiveHintEnabled: w.proactiveHintEnabled !== false,
        };
        sessionHintOverridesCache =
            w.sessionHintOverrides && typeof w.sessionHintOverrides === 'object' ? w.sessionHintOverrides : {};
        sessionWakeOverridesCache =
            w.sessionWakeOverrides && typeof w.sessionWakeOverrides === 'object' ? w.sessionWakeOverrides : {};
    }
    syncDrawerWakePresetSelect(key);
    syncDrawerHintSelects(key);
    if (roleSel) {
        roleSel.replaceChildren();
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = `跟随全局默认${globalRoleNameCache ? ` (${globalRoleNameCache})` : ' (未设)'}`;
        roleSel.appendChild(defOpt);
        for (const rn of allRoleNamesCache) {
            const opt = document.createElement('option');
            opt.value = rn;
            opt.textContent = rn;
            roleSel.appendChild(opt);
        }
        const curOv = sessionRoleOverridesCache[key] || '';
        roleSel.value = curOv && allRoleNamesCache.includes(curOv) ? curOv : '';
    }
    if (wakeBox) {
        if (stRes.status === 'fulfilled' && stRes.value?.ok) {
            wakeBox.innerHTML =
                typeof formatWakeStatus === 'function'
                    ? formatWakeStatus(stRes.value)
                    : `<pre>${esc(JSON.stringify(stRes.value.wakeConfig || {}, null, 2))}</pre>`;
        }
        else {
            wakeBox.innerHTML = '<span class="meta">该会话尚无二代唤醒配置记录（收到首条消息或主动唤醒后生成）。</span>';
        }
    }
    if (promptEl) {
        if (prRes.status === 'fulfilled' && prRes.value?.ok) {
            promptEl.value = prRes.value.text || '';
            if (prRes.value.maxChars)
                promptEl.maxLength = Number(prRes.value.maxChars) || 2000;
        }
        else {
            promptEl.value = '';
        }
    }
    if (logRes.status === 'fulfilled') {
        renderDrawerToolLogs(key, logRes.value?.entries || []);
    }
    else if (logBox) {
        logBox.innerHTML = '<span class="meta err">读取工具日志失败</span>';
    }
}
async function openSessionDetailDrawer(key) {
    activeSessionDrawerKey = key;
    const promptEl = document.getElementById('sdInitPromptText');
    if (promptEl)
        promptEl.value = '';
    setDrawerFormControlsDisabled(true);
    const rows = buildUnifiedTargetRows();
    const row = rows.find((x) => x.key === key);
    const item = row?.session;
    const titleEl = document.getElementById('sdTitle');
    const subEl = document.getElementById('sdSub');
    const msgEl = document.getElementById('sdActionMsg');
    if (titleEl)
        titleEl.textContent = row?.displayName ? row.displayName : key;
    if (subEl)
        subEl.textContent = item?.sessionId ? `${key} · ${item.sessionId}` : key;
    if (msgEl) {
        msgEl.textContent = '';
        msgEl.className = 'meta';
    }
    syncDrawerWhitelistButton();
    document.querySelectorAll('#sessionList tr.sess-row').forEach((tr) => {
        tr.classList.toggle('is-active', tr.dataset.sessionKey === key);
    });
    const drawer = document.getElementById('sessionDetailDrawer');
    const backdrop = document.getElementById('sessionDrawerBackdrop');
    const drawerBody = drawer?.querySelector?.('.sess-drawer-body') || null;
    if (drawer) {
        clearTimeout(sessionDrawerHideTimer);
        if (typeof window.__lgYieldWebglForTransition === 'function')
            window.__lgYieldWebglForTransition(265);
        drawer.hidden = false;
        requestAnimationFrame(() => {
            drawer.classList.add('is-open');
            backdrop?.classList.add('is-open');
            if (drawerBody && window.__lgInternalScrollMask?.syncElement) {
                window.__lgInternalScrollMask.syncElement(drawerBody);
            }
        });
    }
    await loadSessionDrawerData(key);
    if (drawerBody && window.__lgInternalScrollMask?.syncElement) {
        window.__lgInternalScrollMask.syncElement(drawerBody);
    }
}
document.getElementById('sdToggleWlBtn')?.addEventListener('click', () => {
    const key = activeSessionDrawerKey;
    if (!key || key.startsWith('bili-'))
        return;
    toggleKeyInWhitelistDraft(key);
    const msgEl = document.getElementById('sdActionMsg');
    if (msgEl) {
        msgEl.textContent = '已更新白名单状态，请点击页面底部「保存白名单」生效';
        msgEl.className = 'meta';
    }
});
document.getElementById('sdCloseBtn')?.addEventListener('click', closeSessionDetailDrawer);
document.getElementById('sessionDrawerBackdrop')?.addEventListener('click', closeSessionDetailDrawer);
document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && activeSessionDrawerKey)
        closeSessionDetailDrawer();
});
document.getElementById('sdToolLogBody')?.addEventListener('click', (ev) => {
    const cell = ev.target.closest('.tool-log-cell');
    if (!cell)
        return;
    if (cell.classList.contains('expanded')) {
        cell.classList.remove('expanded');
        cell.textContent = cell.dataset.short || '';
    }
    else {
        cell.classList.add('expanded');
        cell.textContent = cell.dataset.full || '';
    }
});
document.getElementById('sdToolLogRefresh')?.addEventListener('click', () => {
    if (activeSessionDrawerKey)
        void loadSessionDrawerData(activeSessionDrawerKey);
});
document.getElementById('sdCompactBtn')?.addEventListener('click', async function () {
    const key = activeSessionDrawerKey;
    if (!key)
        return;
    this.disabled = true;
    const msgEl = document.getElementById('sdActionMsg');
    try {
        const r = await api('/api/context-guard/compact', 'POST', { key });
        if (r.ok) {
            const item = (r.compacted || [])[0];
            const text = item ? `✅ 已无损瘦身（释放 ${fmtCtxTokens(item.prevTokens)}）` : '✨ 当前已是干净新会话';
            showConsoleToast(text);
            await refreshSessions();
            if (activeSessionDrawerKey === key) {
                if (msgEl) {
                    msgEl.textContent = text;
                    msgEl.className = 'meta ok';
                }
                await loadSessionDrawerData(key);
            }
        }
        else if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (r.error || '压缩失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('sdWakeBtn')?.addEventListener('click', async function () {
    const key = activeSessionDrawerKey;
    if (!key)
        return;
    this.disabled = true;
    const msgEl = document.getElementById('sdActionMsg');
    try {
        const r = await api('/api/socialV2/wake', 'POST', { key, reason: 'admin' });
        const text = r.ok ? '✅ 已触发立即唤醒' : '❌ ' + (r.error || '唤醒失败');
        if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = text;
            msgEl.className = 'meta ' + (r.ok ? 'ok' : 'err');
        }
        showConsoleToast(text);
        if (r.ok) {
            await refreshSessions();
            if (activeSessionDrawerKey === key)
                await loadSessionDrawerData(key);
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('sdResetBtn')?.addEventListener('click', async function () {
    const key = activeSessionDrawerKey;
    if (!key)
        return;
    if (!(await uiConfirm(`确定彻底重置 ${key} 的会话映射？若只想清理膨胀上下文并保留衔接，请点「🧹 压缩上下文」。`)))
        return;
    this.disabled = true;
    try {
        const r = await api('/api/session/reset', 'POST', { key });
        showConsoleToast(r.ok ? '✅ 已重置会话' : '❌ ' + (r.error || '重置失败'));
        if (r.ok) {
            closeSessionDetailDrawer();
            await refreshSessions();
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('sdRoleSelect')?.addEventListener('change', async function () {
    const key = activeSessionDrawerKey;
    const msgEl = document.getElementById('sdRoleMsg');
    if (!key)
        return;
    const chosen = String(this.value || '').trim();
    this.disabled = true;
    try {
        const r = await api('/api/roles/session', 'POST', { key, role: chosen });
        if (r?.ok) {
            if (r.overrides && typeof r.overrides === 'object')
                sessionRoleOverridesCache = r.overrides;
            const tip = r.role ? `✅ 本会话已专属绑定「${r.role}」（下轮生效）` : '✅ 已恢复跟随全局默认角色';
            if (activeSessionDrawerKey === key && msgEl) {
                msgEl.textContent = tip;
                msgEl.className = 'meta ok';
            }
            showConsoleToast(tip);
            renderUnifiedSessionsTable();
        }
        else if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '设置失败');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (err?.message ?? err);
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
function bindSessionHintSelectChange(elId, fieldKey, labelText) {
    document.getElementById(elId)?.addEventListener('change', async function () {
        const key = activeSessionDrawerKey;
        const msgEl = document.getElementById('sdHintMsg');
        if (!key)
            return;
        const rawVal = this.value;
        const mapped = rawVal === 'on' ? true : rawVal === 'off' ? false : null;
        this.disabled = true;
        try {
            const r = await api('/api/socialV2/session-hints', 'POST', { key, [fieldKey]: mapped });
            if (r?.ok) {
                if (r.overrides && typeof r.overrides === 'object')
                    sessionHintOverridesCache = r.overrides;
                if (r.global && typeof r.global === 'object')
                    globalPromptHintsCache = r.global;
                const effText = r.effective?.[fieldKey] !== false ? '开启' : '关闭';
                const tip = rawVal === 'inherit'
                    ? `✅ ${labelText}已恢复跟随全局（当前：${effText}）`
                    : `✅ 本会话「${labelText}」已设为${effText}（下轮生效）`;
                if (activeSessionDrawerKey === key) {
                    syncDrawerHintSelects(key);
                    if (msgEl) {
                        msgEl.textContent = tip;
                        msgEl.className = 'meta ok';
                    }
                }
                showConsoleToast(tip);
            }
            else if (activeSessionDrawerKey === key && msgEl) {
                msgEl.textContent = '❌ ' + (r?.error || '设置失败');
                msgEl.className = 'meta err';
            }
        }
        catch (err) {
            if (activeSessionDrawerKey === key && msgEl) {
                msgEl.textContent = '❌ ' + (err?.message ?? err);
                msgEl.className = 'meta err';
            }
        }
        finally {
            this.disabled = false;
        }
    });
}
bindSessionHintSelectChange('sdParticipationHintSelect', 'participationHintEnabled', '参与度劝退');
bindSessionHintSelectChange('sdProactiveHintSelect', 'proactiveHintEnabled', '积极性潜水引导');
document.getElementById('sdInitPromptSave')?.addEventListener('click', async function () {
    const key = activeSessionDrawerKey;
    const promptEl = document.getElementById('sdInitPromptText');
    const msgEl = document.getElementById('sdInitPromptMsg');
    if (!key || !promptEl)
        return;
    this.disabled = true;
    try {
        const textVal = promptEl.value;
        const r = await api('/api/socialV2/initial-prompt', 'POST', { key, text: textVal });
        if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = r.ok
                ? r.deleted
                    ? '✅ 已清空'
                    : `✅ 已保存 (${r.chars} 字)`
                : '❌ ' + (r.error || '保存失败');
            msgEl.className = 'meta ' + (r.ok ? 'ok' : 'err');
        }
        if (r.ok)
            showConsoleToast(r.deleted ? '已清空初始提示词' : '✅ 初始提示词已保存');
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('sdInitPromptClear')?.addEventListener('click', async function () {
    const key = activeSessionDrawerKey;
    const promptEl = document.getElementById('sdInitPromptText');
    const msgEl = document.getElementById('sdInitPromptMsg');
    if (!key || !promptEl)
        return;
    if (!(await uiConfirm(`确定清空 ${key} 的初始提示词？`)))
        return;
    this.disabled = true;
    try {
        const r = await api('/api/socialV2/initial-prompt', 'POST', { key, delete: true });
        if (r.ok) {
            if (activeSessionDrawerKey === key) {
                promptEl.value = '';
                if (msgEl) {
                    msgEl.textContent = '✅ 已清空';
                    msgEl.className = 'meta ok';
                }
            }
            showConsoleToast('已清空初始提示词');
        }
        else if (activeSessionDrawerKey === key && msgEl) {
            msgEl.textContent = '❌ ' + (r.error || '清空失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('roleSet').addEventListener('click', async () => {
    await applyActiveRole(document.getElementById('roleInput').value.trim());
});
document.getElementById('roleClear').addEventListener('click', async () => {
    await applyActiveRole(null);
});
