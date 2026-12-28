function setLiveConnState(state, text) {
    const badge = document.getElementById('liveConnBadge');
    if (!badge)
        return;
    badge.className = 'live-conn-badge' + (state ? ' ' + state : '');
    badge.textContent = text;
}
function appendLiveSystemNotice(text, ts) {
    const box = document.getElementById('liveTimeline');
    if (!box)
        return;
    const row = document.createElement('div');
    row.className = 'live-system-event';
    row.dataset.sessionKey = '*';
    const clock = liveFormatClock(ts);
    row.textContent = (clock ? `[${clock}] ` : '') + text;
    box.appendChild(row);
    pruneLiveTimelineIfNeeded();
    updateLiveEmptyVisibility();
    scheduleLiveAutoScroll();
}
function scheduleLiveReconnect() {
    clearTimeout(liveReconnectTimer ?? undefined);
    const wait = liveReconnectDelay;
    liveReconnectDelay = Math.min(5000, Math.round(liveReconnectDelay * 1.5));
    setLiveConnState('connecting', `重连中 (${(wait / 1000).toFixed(1)}s)…`);
    liveReconnectTimer = setTimeout(() => {
        if (liveStreamStarted)
            connectLiveStream();
    }, wait);
}
async function connectLiveStream() {
    // 客户端内嵌模式（MCP App / Sidecar 面板）统一采用零长连接的轻量轮询，彻底规避 Chromium 同源 6 连接池耗尽风险！
    if (window.__CAT_MCP_APP__ || (window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.embedded)) {
        setLiveConnState('online', window.__CAT_MCP_APP__ ? '已连接 · MCP 实时流' : '已连接 · 内嵌实时流');
        await refreshLiveStatus();
        if (!mcpLivePollTimer) {
            let __catMcpLivePollBusy = false;
            mcpLivePollTimer = window.HakimiPollScheduler
                ? window.HakimiPollScheduler.register('mcp-live-status', () => refreshLiveStatus(), {
                    intervalMs: 1500,
                    pages: ['live'],
                    activePredicate: () => currentActiveTurns > 0,
                })
                : setInterval(() => {
                    if (document.hidden || __catMcpLivePollBusy)
                        return;
                    if (currentConsolePage === 'live' || currentActiveTurns > 0) {
                        __catMcpLivePollBusy = true;
                        Promise.resolve(refreshLiveStatus())
                            .catch(error => { if (error?.name !== 'AbortError')
                            globalThis.noteFallback?.('v5-live-stream:poll:liveStatus'); })
                            .finally(() => {
                            __catMcpLivePollBusy = false;
                        });
                    }
                }, 1500);
        }
        return;
    }
    if (liveStreamAbort) {
        try {
            liveStreamAbort.abort();
        }
        catch {
            globalThis.noteFallback?.('live:cleanup:connectLiveStream.abort');
        }
        liveStreamAbort = null;
    }
    clearTimeout(liveReconnectTimer ?? undefined);
    const controller = new AbortController();
    liveStreamAbort = controller;
    setLiveConnState('connecting', '连接中…');
    try {
        const headers = { accept: 'text/event-stream' };
        const sidecarBoot = window.__CAT_SIDECAR__ || null;
        const token = (sidecarBoot && sidecarBoot.consoleToken) || safeStorageGet('consoleToken');
        if (token)
            headers['x-console-token'] = token;
        const qsSidecarToken = sidecarBoot && sidecarBoot.embedded ? new URLSearchParams(location.search).get('token') || '' : '';
        const sTok = (sidecarBoot && sidecarBoot.sidecarToken) || qsSidecarToken;
        if (sTok)
            headers['x-sidecar-token'] = sTok;
        const fetchFn = window.sidecar && typeof window.sidecar.fetch === 'function'
            ? window.sidecar.fetch.bind(window.sidecar)
            : window.fetch.bind(window);
        const res = await fetchFn('api/live/stream?v=2', {
            method: 'GET',
            headers,
            signal: controller.signal,
            cache: 'no-store',
        });
        if (res.status === 401) {
            setLiveConnState('offline', '未授权（请检查令牌）');
            return;
        }
        if (!res.ok || !res.body) {
            throw new Error(`HTTP ${res.status}`);
        }
        liveReconnectDelay = 1500;
        setLiveConnState('online', '已连接 · 实时流');
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = frames.pop() ?? '';
            for (const frame of frames) {
                let eventName = 'message';
                const dataLines = [];
                for (const rawLine of frame.split(/\r?\n/)) {
                    if (!rawLine || rawLine.startsWith(':'))
                        continue;
                    const idx = rawLine.indexOf(':');
                    const field = idx >= 0 ? rawLine.slice(0, idx) : rawLine;
                    let val = idx >= 0 ? rawLine.slice(idx + 1) : '';
                    if (val.startsWith(' '))
                        val = val.slice(1);
                    if (field === 'event')
                        eventName = val;
                    else if (field === 'data')
                        dataLines.push(val);
                }
                if (dataLines.length)
                    dispatchLiveSseFrame(eventName, dataLines.join('\n'));
            }
        }
        if (liveStreamAbort === controller && liveStreamStarted)
            scheduleLiveReconnect();
    }
    catch (error) {
        if (controller.signal.aborted)
            return;
        if (liveStreamAbort === controller && liveStreamStarted)
            scheduleLiveReconnect();
    }
}
function ensureLiveStream() {
    if (document.hidden || currentConsolePage !== 'live')
        return;
    if (liveStreamStarted)
        return;
    liveStreamStarted = true;
    connectLiveStream();
}
function reconnectLiveStreamNow() {
    if (!liveStreamStarted || document.hidden || currentConsolePage !== 'live')
        return;
    liveReconnectDelay = 1500;
    connectLiveStream();
}
async function submitLiveInjection(btn) {
    const key = document.getElementById('liveInjectKey').value.trim();
    const textEl = document.getElementById('liveInjectText');
    const text = textEl.value.trim();
    const msg = document.getElementById('liveInjectMsg');
    if (!key) {
        msg.textContent = '❌ 请先选择或输入目标会话 key（如 group:123456）';
        msg.className = 'meta err';
        return;
    }
    if (!text) {
        msg.textContent = '❌ 请输入插话指令内容';
        msg.className = 'meta err';
        return;
    }
    btn.disabled = true;
    msg.textContent = '发送中…';
    msg.className = 'meta';
    try {
        const r = await api('/api/live/inject', 'POST', { key, text });
        if (r.ok) {
            textEl.value = '';
            msg.textContent = `✅ 已向 ${r.key || key} 投递管理员插话`;
            msg.className = 'meta ok';
            showConsoleToast(`已插话到 ${r.key || key}`);
        }
        else {
            msg.textContent = '❌ ' + (r.error || '发送失败');
            msg.className = 'meta err';
        }
    }
    catch (error) {
        msg.textContent = '❌ ' + (error?.message ?? error);
        msg.className = 'meta err';
    }
    finally {
        btn.disabled = false;
    }
}
(() => {
    const modeGroup = document.getElementById('liveViewModeGroup');
    if (modeGroup) {
        try {
            const saved = typeof safeStorageGet === 'function' ? safeStorageGet(LIVE_VIEW_MODE_STORAGE_KEY) : '';
            if (saved === 'debug' || saved === 'simple')
                liveViewMode = saved;
        }
        catch {
            globalThis.noteFallback?.('live:fallback:safeStorageGet');
        }
        setLiveViewMode(liveViewMode, { animate: false });
        modeGroup.addEventListener('click', (ev) => {
            const btn = ev.target?.closest?.('[data-live-mode]');
            if (btn)
                setLiveViewMode(btn.dataset.liveMode);
        });
        mountLiveModeSwitcher(modeGroup);
    }
    const outcomeBar = document.getElementById('liveOutcomeBar');
    if (outcomeBar) {
        outcomeBar.addEventListener('click', (ev) => {
            const btn = ev.target?.closest?.('[data-live-outcome]');
            if (!btn)
                return;
            liveOutcomeFilter = btn.dataset.liveOutcome || 'all';
            outcomeBar.querySelectorAll('[data-live-outcome]').forEach((b) => {
                b.classList.toggle('is-active', b === btn);
            });
            applyLiveFilter();
        });
    }
})();
