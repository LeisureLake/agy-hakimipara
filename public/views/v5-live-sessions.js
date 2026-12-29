function isOrphanIdleAgySession(s) {
    if (!s)
        return false;
    const k = typeof s === 'string' ? s : String(s.key || s.sessionId || '');
    if (!k.startsWith('agy-session-'))
        return false;
    if (typeof s === 'string')
        return true;
    return !s.running && !(Number(s.queued) > 0);
}
function applyLiveFilter() {
    const box = document.getElementById('liveTimeline');
    if (box) {
        for (const child of Array.from(box.children)) {
            if (child.id === 'liveEmptyState')
                continue;
            child.hidden = shouldHideLiveNode(child);
        }
    }
    updateLiveOutcomeCounts();
    updateLiveEmptyVisibility();
    renderLiveSessionChips();
    scheduleLiveAutoScroll();
}
function syncLiveInjectWhitelist(groups, privates) {
    const list = [];
    for (const g of Array.isArray(groups) ? groups : [])
        list.push('group:' + g);
    for (const p of Array.isArray(privates) ? privates : [])
        list.push('private:' + p);
    liveWhitelistKeys = list;
    syncLiveSessionSelects();
}
function syncLiveSessionSelects() {
    const filterSel = document.getElementById('liveSessionFilter');
    const injectSel = document.getElementById('liveInjectSelect');
    const sessionKeys = [...liveSessionsMap.entries()]
        .filter(([k, s]) => Boolean(k) && !isOrphanIdleAgySession(s))
        .map(([k]) => k)
        .sort();
    if (filterSel) {
        const sig = sessionKeys.map((k) => `${k}=${getLiveSessionDisplayName(k)}`).join('\u0000');
        if (filterSel.dataset.sig !== sig) {
            filterSel.dataset.sig = sig;
            const prev = liveFilterKey;
            filterSel.replaceChildren();
            const allOpt = document.createElement('option');
            allOpt.value = '';
            allOpt.textContent = '全部会话';
            filterSel.appendChild(allOpt);
            for (const key of sessionKeys) {
                const opt = document.createElement('option');
                opt.value = key;
                opt.textContent = formatLiveSessionOption(key);
                filterSel.appendChild(opt);
            }
            if (prev && !sessionKeys.includes(prev)) {
                const extra = document.createElement('option');
                extra.value = prev;
                extra.textContent = formatLiveSessionOption(prev);
                filterSel.appendChild(extra);
            }
            if (document.activeElement !== filterSel)
                filterSel.value = prev;
        }
    }
    if (injectSel) {
        const combined = [...new Set([...sessionKeys, ...liveWhitelistKeys])];
        const sig2 = combined
            .map((k) => `${k}=${getLiveSessionDisplayName(k)}:${liveSessionsMap.has(k) ? 1 : 0}`)
            .join('\u0000');
        if (injectSel.dataset.sig !== sig2) {
            injectSel.dataset.sig = sig2;
            const prev = injectSel.value;
            injectSel.replaceChildren();
            const ph = document.createElement('option');
            ph.value = '';
            ph.textContent = '选择目标会话…';
            injectSel.appendChild(ph);
            for (const key of combined) {
                const opt = document.createElement('option');
                opt.value = key;
                const active = liveSessionsMap.has(key);
                const label = formatLiveSessionOption(key);
                opt.textContent = active ? `${label}（活跃）` : label;
                injectSel.appendChild(opt);
            }
            const customOpt = document.createElement('option');
            customOpt.value = '__custom__';
            customOpt.textContent = '手动输入会话 key…';
            injectSel.appendChild(customOpt);
            if (prev === '__custom__' || (prev && combined.includes(prev))) {
                if (document.activeElement !== injectSel)
                    injectSel.value = prev;
            }
            else if (!prev && combined.length && document.activeElement !== injectSel) {
                injectSel.value = liveFilterKey && combined.includes(liveFilterKey) ? liveFilterKey : combined[0];
            }
        }
        const keyInput = document.getElementById('liveInjectKey');
        if (keyInput) {
            if (!keyInput.value.trim() && document.activeElement !== keyInput && combined.length) {
                keyInput.value = liveFilterKey || combined[0];
            }
            keyInput.hidden = Boolean(injectSel && injectSel.value !== '__custom__' && combined.length > 0);
        }
    }
}
function renderLiveSessionChips() {
    const bar = document.getElementById('liveSessionChips');
    if (!bar)
        return;
    const sessions = [...liveSessionsMap.values()]
        .filter((s) => !isOrphanIdleAgySession(s))
        .sort((a, b) => Number(b.running) - Number(a.running) || (b.updatedAt || 0) - (a.updatedAt || 0));
    bar.replaceChildren();
    if (!sessions.length) {
        const hint = document.createElement('span');
        hint.className = 'meta';
        hint.textContent = '暂无活跃会话，等待 QQ 消息或下方管理员插话…';
        bar.appendChild(hint);
        return;
    }
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'live-session-chip' + (liveFilterKey === '' ? ' active' : '');
    allBtn.textContent = `全部 (${sessions.length})`;
    allBtn.addEventListener('click', () => {
        liveFilterKey = '';
        const sel = document.getElementById('liveSessionFilter');
        if (sel)
            sel.value = '';
        applyLiveFilter();
        if (typeof window.staggerRevealCards === 'function') {
            window.staggerRevealCards(Array.from(document.querySelectorAll('#liveTimeline .live-turn:not([hidden])')).slice(-10), { baseDelay: 0, stepMs: 28, maxDelay: 240, sortVisual: false });
        }
    });
    bar.appendChild(allBtn);
    for (const s of sessions) {
        const key = String(s.key || s.sessionId || '');
        if (!key)
            continue;
        if (isOrphanIdleAgySession(s)) {
            liveSessionsMap.delete(key);
            continue;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'live-session-chip' + (s.running ? ' running' : '') + (liveFilterKey === key ? ' active' : '');
        const displayName = getLiveSessionDisplayName(key);
        const statusText = s.running && s.currentTool
            ? `${translateLiveToolName(s.currentTool)}`
            : s.running
                ? '思考中'
                : Number(s.queued) > 0
                    ? `排队 ${s.queued}`
                    : '空闲';
        const modelText = s.model || currentLiveModel || '';
        const titleParts = [displayName || key];
        if (displayName)
            titleParts.push(key);
        titleParts.push(statusText);
        if (modelText)
            titleParts.push(modelText);
        btn.title = titleParts.join(' · ');
        const dot = document.createElement('span');
        dot.className = 'live-chip-dot';
        const keyEl = document.createElement('strong');
        keyEl.textContent = displayName || key;
        btn.append(dot, keyEl);
        if (s.running) {
            const stateEl = document.createElement('span');
            stateEl.className = 'live-chip-state';
            stateEl.textContent = s.currentTool ? s.currentTool : '思考中';
            btn.appendChild(stateEl);
        }
        btn.addEventListener('click', () => {
            liveFilterKey = liveFilterKey === key ? '' : key;
            const sel = document.getElementById('liveSessionFilter');
            if (sel)
                sel.value = liveFilterKey;
            if (liveFilterKey) {
                const injectKey = document.getElementById('liveInjectKey');
                if (injectKey)
                    injectKey.value = liveFilterKey;
            }
            applyLiveFilter();
            if (typeof window.staggerRevealCards === 'function') {
                window.staggerRevealCards(Array.from(document.querySelectorAll('#liveTimeline .live-turn:not([hidden])')).slice(-10), { baseDelay: 0, stepMs: 28, maxDelay: 240, sortVisual: false });
            }
        });
        bar.appendChild(btn);
    }
}
function applyLiveStatusSnapshot(status) {
    if (!status || typeof status !== 'object')
        return;
    if (status.backend)
        currentBackend = String(status.backend);
    if (status.defaultModel || status.defaultEffort) {
        const external = status.quotaFallbackBackend || status.backend;
        const externalEffort = external === 'openai-compat' && status.externalApi ? externalEffortLabel(status.externalApi) : '';
        const effort = status.quotaFallbackActive
            ? externalEffort || 'none'
            : (status.defaultEffort ?? currentLiveEffort);
        updateLiveModelChip(status.defaultModel || currentLiveModel, effort);
    }
    const sessions = Array.isArray(status.sessions) ? status.sessions : [];
    const activeSessionKeys = new Set();
    let runningCount = 0;
    for (const s of sessions) {
        const key = String(s.key || s.sessionId || '');
        if (!key)
            continue;
        if (isOrphanIdleAgySession(s)) {
            liveSessionsMap.delete(key);
            continue;
        }
        activeSessionKeys.add(key);
        if (s.running)
            runningCount += 1;
        const dn = String(s.displayName || '').trim();
        if (dn)
            liveSessionNames.set(key, dn);
        liveSessionsMap.set(key, {
            sessionId: s.sessionId || '',
            key,
            conversationId: s.conversationId || '',
            model: s.model || status.defaultModel || '',
            effort: s.effort || status.defaultEffort || '',
            running: Boolean(s.running),
            queued: Number(s.queued) || 0,
            currentTool: s.currentTool || '',
            updatedAt: Number(s.updatedAt) || Date.now(),
            displayName: dn || getLiveSessionDisplayName(key),
        });
    }
    for (const existingKey of [...liveSessionsMap.keys()]) {
        if (!activeSessionKeys.has(existingKey))
            liveSessionsMap.delete(existingKey);
    }
    const reportedTurns = Number(status.activeTurns);
    const activeTurns = Number.isFinite(reportedTurns) ? reportedTurns : runningCount;
    updateLiveActiveBadge(activeTurns);
    syncLiveSessionSelects();
    renderLiveSessionChips();
}
function updateLiveSessionFromEvent(ev) {
    const key = String(ev.key || ev.sessionId || '');
    if (!key)
        return;
    const prev = liveSessionsMap.get(key) || {
        sessionId: ev.sessionId || '',
        key,
        conversationId: '',
        model: currentLiveModel || '',
        effort: currentLiveEffort || '',
        running: false,
        queued: 0,
        currentTool: '',
        updatedAt: Date.now(),
    };
    if (ev.sessionId)
        prev.sessionId = ev.sessionId;
    if (ev.conversationId)
        prev.conversationId = ev.conversationId;
    if (ev.model)
        prev.model = ev.model;
    if (ev.effort)
        prev.effort = ev.effort;
    prev.updatedAt = Number(ev.ts) || Date.now();
    if (ev.type === 'turn_start' || ev.type === 'init' || ev.type === 'text_delta' || ev.type === 'thinking_delta') {
        prev.running = true;
    }
    else if (ev.type === 'tool_call') {
        prev.running = true;
        prev.currentTool = ev.toolName || 'tool';
    }
    else if (ev.type === 'tool_result') {
        prev.currentTool = '';
    }
    else if (ev.type === 'turn_end' || ev.type === 'turn_error' || ev.type === 'turn_aborted') {
        prev.running = false;
        prev.currentTool = '';
    }
    liveSessionsMap.set(key, prev);
    let active = 0;
    for (const s of liveSessionsMap.values())
        if (s.running)
            active += 1;
    updateLiveActiveBadge(active);
    syncLiveSessionSelects();
    renderLiveSessionChips();
}
onLiveEventSession = updateLiveSessionFromEvent;
document.getElementById('liveAutoScroll').addEventListener('change', () => {
    scheduleLiveAutoScroll();
});
(() => {
    const expandEl = document.getElementById('liveExpandThinking');
    if (!expandEl)
        return;
    try {
        const saved = typeof safeStorageGet === 'function' ? safeStorageGet(LIVE_EXPAND_THINKING_STORAGE_KEY) : '';
        if (saved === '0')
            expandEl.checked = false;
        else if (saved === '1')
            expandEl.checked = true;
    }
    catch {
        globalThis.noteFallback?.('live:fallback:safeStorageGet');
    }
    expandEl.addEventListener('change', () => {
        const open = Boolean(expandEl.checked);
        try {
            if (typeof safeStorageSet === 'function')
                safeStorageSet(LIVE_EXPAND_THINKING_STORAGE_KEY, open ? '1' : '0');
        }
        catch {
            globalThis.noteFallback?.('live:fallback:safeStorageSet');
        }
        document
            .querySelectorAll('#liveTimeline details.live-block-thinking')
            .forEach((details) => {
            details.open = open;
        });
    });
    const translateEl = document.getElementById('liveTranslateThinking');
    if (translateEl) {
        try {
            const savedTr = typeof safeStorageGet === 'function' ? safeStorageGet(LIVE_TRANSLATE_THINKING_STORAGE_KEY) : '';
            if (savedTr === '0')
                translateEl.checked = false;
            else if (savedTr === '1')
                translateEl.checked = true;
        }
        catch {
            globalThis.noteFallback?.('live:fallback:safeStorageGet');
        }
        translateEl.addEventListener('change', () => {
            const enabled = Boolean(translateEl.checked);
            try {
                if (typeof safeStorageSet === 'function')
                    safeStorageSet(LIVE_TRANSLATE_THINKING_STORAGE_KEY, enabled ? '1' : '0');
            }
            catch {
                globalThis.noteFallback?.('live:fallback:safeStorageSet');
            }
            document
                .querySelectorAll('#liveTimeline details.live-block-thinking')
                .forEach((details) => {
                const body = details.querySelector('.live-block-thinking-body');
                const preview = details.querySelector('.live-thinking-preview');
                if (!body)
                    return;
                if (!body.dataset.origText)
                    body.dataset.origText = body.textContent || '';
                applyThinkingBlockDisplay(body, preview);
                if (enabled && !body.dataset.zhText) {
                    requestThinkingBlockTranslate(body, preview, { immediate: true });
                }
            });
        });
    }
})();
document.getElementById('liveClearBtn').addEventListener('click', () => {
    clearLiveTimelineDom();
    showConsoleToast('已清空实时时间线');
});
document.getElementById('liveAbortBtn').addEventListener('click', async function () {
    let targetKey = liveFilterKey;
    if (!targetKey) {
        const running = [...liveSessionsMap.values()].find((s) => s.running);
        targetKey = running
            ? running.key
            : document.getElementById('liveInjectKey').value.trim();
    }
    const msg = document.getElementById('liveInjectMsg');
    if (!targetKey) {
        msg.textContent = '请先筛选或选择一个会话再中止回合';
        msg.className = 'meta err';
        showConsoleToast('没有可中止的会话');
        return;
    }
    this.disabled = true;
    try {
        const r = await api('/api/live/abort', 'POST', { key: targetKey });
        if (r.ok) {
            const tip = r.stopped ? `✅ 已中止 ${targetKey} 当前回合` : `${targetKey} 当前没有正在运行的回合`;
            msg.textContent = tip;
            msg.className = 'meta ok';
            showConsoleToast(tip);
        }
        else {
            msg.textContent = '❌ ' + (r.error || '中止失败');
            msg.className = 'meta err';
        }
    }
    catch (error) {
        msg.textContent = '❌ ' + (error?.message ?? error);
        msg.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('liveInjectSelect').addEventListener('change', (ev) => {
    const key = ev.target.value;
    const keyInput = document.getElementById('liveInjectKey');
    if (!keyInput)
        return;
    if (key === '__custom__') {
        keyInput.hidden = false;
        keyInput.focus?.();
    }
    else {
        keyInput.hidden = true;
        if (key)
            keyInput.value = key;
    }
});
document.getElementById('liveInjectSend').addEventListener('click', sendLiveInject);
document.getElementById('liveInjectText').addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey || (!ev.shiftKey && !ev.isComposing)) && ev.key === 'Enter') {
        ev.preventDefault();
        sendLiveInject();
    }
});
function setLiveViewMode(mode, { animate = true } = {}) {
    const prevMode = liveViewMode === 'debug' ? 'debug' : 'simple';
    liveViewMode = mode === 'debug' ? 'debug' : 'simple';
    try {
        if (typeof safeStorageSet === 'function')
            safeStorageSet(LIVE_VIEW_MODE_STORAGE_KEY, liveViewMode);
    }
    catch {
        globalThis.noteFallback?.('live:fallback:setLiveViewMode.safeStorageSet');
    }
    const tl = document.getElementById('liveTimeline');
    if (tl) {
        tl.dataset.viewMode = liveViewMode;
        if (animate &&
            prevMode !== liveViewMode &&
            typeof currentConsolePage === 'string' &&
            currentConsolePage === 'live') {
            const dir = liveViewMode === 'debug' ? 1 : -1;
            tl.classList.remove('is-lg-tab-enter');
            void tl.offsetWidth;
            tl.style.setProperty('--lg-tab-shift', `${dir * 13}px`);
            tl.style.setProperty('--lg-tab-dir', String(dir));
            tl.classList.add('is-lg-tab-enter');
            tl.addEventListener('animationend', () => {
                tl.classList.remove('is-lg-tab-enter');
                tl.style.removeProperty('--lg-tab-shift');
                tl.style.removeProperty('--lg-tab-dir');
            }, { once: true });
        }
    }
    document.querySelectorAll('#liveViewModeGroup [data-live-mode]').forEach((btn) => {
        const active = btn.dataset.liveMode === liveViewMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
    });
    const seg = document.getElementById('liveViewModeGroup')?.__lgSeg;
    if (seg && typeof seg.sync === 'function') {
        requestAnimationFrame(() => seg.sync());
    }
}
window.setLiveViewMode = setLiveViewMode;
