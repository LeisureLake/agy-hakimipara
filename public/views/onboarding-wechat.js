function wechatFormControl(id) {
    return document.getElementById(id);
}
// ── 微信双通道与 4.x 外部桥接入面板逻辑（自 onboarding.js 拆分） ──────────────
function renderWechatDualPanel(data, { fillForm = false } = {}) {
    const cfg = data?.config || {};
    const health = data?.health || {};
    const whale = data?.whale || null;
    const st = data?.status || {};
    const logs = Array.isArray(data?.logs) ? data.logs : [];
    const connBadge = wechatFormControl('wxDualConnBadge');
    if (connBadge) {
        if (whale?.online) {
            const kindTag = whale.bridgeKind === 'linux-docker' ? 'Docker 桥' : '4.x 桥';
            connBadge.textContent = `已在线 (${whale.account || kindTag})`;
            connBadge.className = 'pill g';
        }
        else if (health.connected) {
            connBadge.textContent = `已在线 (${health.nickname || cfg.selfName || '微信'})`;
            connBadge.className = 'pill g';
        }
        else if (cfg.enabled || whale?.config?.enabled) {
            connBadge.textContent = whale?.config?.enabled ? '等待微信 4.x 桥心跳' : '等待微信桥连入';
            connBadge.className = 'pill y';
        }
        else {
            connBadge.textContent = '未启用';
            connBadge.className = 'pill';
        }
    }
    const wsUrlEl = wechatFormControl('wxDualWsUrl');
    const nextWsUrl = String(health.wsUrl || cfg.wsUrl || '').trim();
    if (wsUrlEl && nextWsUrl) {
        wsUrlEl.textContent = nextWsUrl;
    }
    const procBadge = wechatFormControl('wxDualProcBadge');
    if (procBadge) {
        if (st.running) {
            procBadge.textContent = `进程运行中 (PID ${st.pid || '?'})`;
            procBadge.className = 'pill g';
        }
        else if (st.lastError) {
            procBadge.textContent = '启动异常';
            procBadge.className = 'pill y';
        }
        else {
            procBadge.textContent = '未启动';
            procBadge.className = 'pill';
        }
    }
    const logBox = wechatFormControl('wxDualLogs');
    if (logBox) {
        if (logs.length) {
            logBox.textContent = logs
                .map((l) => {
                const t = l.ts ? new Date(l.ts).toLocaleTimeString('zh-CN', { hour12: false }) : '';
                return `[${t}][${l.stream || 'out'}] ${l.text}`;
            })
                .join('\n');
            logBox.scrollTop = logBox.scrollHeight;
        }
        else {
            logBox.textContent = '暂无微信 3.9 通道日志（点击「一键启动 3.9 通道」即可在后台接管输出）。';
        }
    }
    const loadDualChannelState = () => {
        const firstDualLoad = !wxDualFormLoaded;
        wxDualFormLoaded = true;
        const enabledEl = wechatFormControl('wxDualEnabled');
        if (enabledEl)
            enabledEl.checked = cfg.enabled === true;
        const autoEl = wechatFormControl('wxDualAutoStart');
        if (autoEl)
            autoEl.checked = cfg.autoStart === true;
        let bridgeChoice = wechatFormControl('wxDesktopBridgeTs');
        const list = autoEl?.closest?.('.setting-list');
        if (!bridgeChoice && list) {
            const row = document.createElement('label');
            row.className = 'setting-row u-pointer';
            const info = document.createElement('div');
            info.className = 'setting-row-info';
            const title = document.createElement('span');
            title.className = 'setting-row-title';
            title.textContent = '使用 5.0 微信桌面桥（试用）';
            const description = document.createElement('div');
            description.className = 'setting-row-desc';
            description.id = 'wxDesktopBridgeInfo';
            info.append(title, description);
            const controls = document.createElement('div');
            controls.className = 'setting-row-ctrl';
            bridgeChoice = document.createElement('input');
            bridgeChoice.id = 'wxDesktopBridgeTs';
            bridgeChoice.type = 'checkbox';
            controls.append(bridgeChoice);
            row.append(info, controls);
            list.append(row);
        }
        if (bridgeChoice) {
            const standalone = data.legacyDesktopAvailable === false;
            bridgeChoice.checked = standalone || cfg.desktopBridge === 'typescript';
            bridgeChoice.disabled = standalone;
            const info = document.getElementById('wxDesktopBridgeInfo');
            if (info)
                info.textContent = standalone
                    ? '独立版使用 5.0 微信桌面桥，收到图片时默认显示占位符。自定义启动器仍优先。'
                    : '支持收发文字。收到图片时默认显示占位符。取消勾选可恢复原版。自定义启动器不受影响。';
        }
        const nameEl = wechatFormControl('wxDualSelfName');
        if (nameEl && cfg.selfName !== undefined)
            nameEl.value = String(cfg.selfName || '');
        const watchEl = wechatFormControl('wxDualWatch');
        if (watchEl && cfg.watch !== undefined)
            watchEl.value = String(cfg.watch || '');
        const ownerWxEl = wechatFormControl('wxDualOwnerId');
        if (ownerWxEl && cfg.ownerWechatId !== undefined)
            ownerWxEl.value = String(cfg.ownerWechatId || '');
        if (firstDualLoad && (cfg.enabled === true || health.connected || st.running)) {
            const legacyDet = wechatFormControl('wxLegacy39BridgeDetails');
            if (legacyDet)
                legacyDet.open = true;
        }
    };
    if (fillForm || !wxDualFormLoaded) {
        loadDualChannelState();
    }
    if (whale) {
        renderWhaleWechatPanel(whale, { fillForm });
    }
}
let wxDiscoveredPage = 1;
let wxDiscoveredRequest = 0;
let wxDiscoveredSearchTimer;
function renderWechatDiscoveredChats({ discoveredChats: discovered, total, page, pageSize }, query) {
    const discBox = wechatFormControl('wxDualDiscoveredBox');
    const discList = wechatFormControl('wxDualDiscoveredList');
    const discSum = wechatFormControl('wxDualDiscoveredSummary');
    if (discBox && discList) {
        discBox.hidden = false;
        const pageCount = Math.max(1, Math.ceil(total / pageSize));
        const prev = wechatFormControl('wxDualDiscoveredPrev');
        const next = wechatFormControl('wxDualDiscoveredNext');
        const pageLabel = wechatFormControl('wxDualDiscoveredPage');
        if (prev)
            prev.disabled = page <= 1;
        if (next)
            next.disabled = page >= pageCount;
        if (pageLabel)
            pageLabel.textContent = `${page} / ${pageCount} 页`;
        if (!discovered.length) {
            if (discSum) {
                discSum.textContent = query ? '没有匹配的微信会话' : '暂无已识别微信会话';
            }
            discList.innerHTML = query
                ? '<div class="meta u-m-0">试试其他名称或 ID。</div>'
                : '<div class="meta u-m-0">同步联系人或收到首条消息后，即可在这里查看和授权。</div>';
        }
        else {
            const wlCount = discovered.filter((c) => c.whitelisted).length;
            if (discSum)
                discSum.textContent = `共 ${total} 个会话 · 本页已放行 ${wlCount} 个`;
            discList.innerHTML = discovered
                .map((c) => {
                const kindTag = c.isGroup ? '群聊' : '私聊';
                const statusCls = c.whitelisted ? (c.isOwner ? 'pill g' : 'pill b') : 'pill';
                const statusTxt = c.isOwner
                    ? c.whitelisted
                        ? '主人 · 已放行'
                        : '主人 · 未放行'
                    : c.whitelisted
                        ? '已放行'
                        : '未放行';
                const wlBtnTxt = c.whitelisted ? '移出白名单' : '加入白名单';
                const ownerBtn = !c.isGroup
                    ? `<button type="button" class="small" data-wx-set-owner="${esc(c.id)}" data-wx-name="${esc(c.name)}" ${c.isOwner ? 'disabled' : ''}>${c.isOwner ? '当前主人' : '设为主人'}</button>`
                    : '';
                return (`<div class="wx-discovered-row">` +
                    `<div class="wx-discovered-meta">` +
                    `<span class="wx-discovered-name" title="${esc(c.name)}">${esc(c.name)}</span>` +
                    `<span class="meta u-m-0">${kindTag} · <code>${esc(c.id)}</code></span>` +
                    `<span class="${statusCls}">${statusTxt}</span>` +
                    `</div>` +
                    `<div class="wx-discovered-actions">` +
                    `<button type="button" class="small${c.whitelisted ? '' : ' primary'}" data-wx-toggle-wl="${esc(c.id)}" data-wx-group="${c.isGroup ? '1' : '0'}" data-wx-allow="${c.whitelisted ? '1' : '0'}" ${c.isOwner ? (c.whitelisted ? 'disabled title="主人自动放行"' : 'disabled title="主人目前未放行，请检查权限设置"') : ''}>${wlBtnTxt}</button>` +
                    ownerBtn +
                    `</div></div>`);
            })
                .join('');
            discList.querySelectorAll('[data-wx-toggle-wl]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const rawId = String(btn.dataset.wxToggleWl || '').trim();
                    const isGroup = btn.dataset.wxGroup === '1';
                    const isOn = btn.dataset.wxAllow === '1';
                    if (!rawId)
                        return;
                    btn.disabled = true;
                    try {
                        const cur = await api('/api/whitelist');
                        const allow = cur?.allow || { groups: [], private: [] };
                        const groups = Array.isArray(allow.groups) ? allow.groups.map(String) : [];
                        const priv = Array.isArray(allow.private) ? allow.private.map(String) : [];
                        const scoped = `wechat:${isGroup ? 'group' : 'private'}:${rawId}`;
                        const matches = (entry) => {
                            const s = String(entry || '').trim();
                            if (s === rawId || s === scoped)
                                return true;
                            const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(s);
                            return Boolean(m && m[1].toLowerCase() === 'wechat' && m[3] === rawId);
                        };
                        const nextGroups = isGroup
                            ? isOn
                                ? groups.filter((x) => !matches(x))
                                : groups.some(matches)
                                    ? groups
                                    : [...groups, scoped]
                            : groups;
                        const nextPriv = !isGroup
                            ? isOn
                                ? priv.filter((x) => !matches(x))
                                : priv.some(matches)
                                    ? priv
                                    : [...priv, scoped]
                            : priv;
                        const saveRes = await api('/api/whitelist', 'POST', {
                            allow: { groups: nextGroups, private: nextPriv },
                        });
                        if (saveRes?.ok) {
                            showConsoleToast(isOn ? `已移出微信白名单 (${rawId})` : `已加入微信白名单 (${rawId})`);
                            await loadWechatDiscoveredChats();
                            if (typeof refresh === 'function')
                                void refresh();
                        }
                    }
                    finally {
                        btn.disabled = false;
                    }
                });
            });
            discList.querySelectorAll('[data-wx-set-owner]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const uid = String(btn.dataset.wxSetOwner || '').trim();
                    const name = String(btn.dataset.wxName || '').trim();
                    if (!uid)
                        return;
                    const ownerEl = wechatFormControl('wxDualOwnerId');
                    if (ownerEl)
                        ownerEl.value = uid;
                    btn.disabled = true;
                    try {
                        const ok = await saveWechatDualConfig({
                            silent: true,
                            forceEnable: Boolean(wechatFormControl('wxDualEnabled')?.checked),
                        });
                        if (ok) {
                            showConsoleToast(`已将「${name || uid}」(${uid}) 设为主人微信 ID`);
                            await loadWechatDiscoveredChats();
                        }
                    }
                    finally {
                        btn.disabled = false;
                    }
                });
            });
        }
    }
}
async function loadWechatDiscoveredChats({ page = wxDiscoveredPage } = {}) {
    const discBox = wechatFormControl('wxDualDiscoveredBox');
    if (!discBox)
        return;
    const query = String(wechatFormControl('wxDualDiscoveredSearch')?.value || '').trim();
    const seq = ++wxDiscoveredRequest;
    try {
        const qs = new URLSearchParams({ page: String(page), q: query });
        const r = await api(('/api/wechat/discovered-chats?' + qs));
        if (seq !== wxDiscoveredRequest || !r?.ok || !Array.isArray(r.discoveredChats))
            return;
        wxDiscoveredPage = r.page;
        renderWechatDiscoveredChats(r, query);
    }
    catch {
        globalThis.noteFallback?.('onboarding-wechat:lookup:loadWechatDiscoveredChats.URLSearchParams');
    }
}
wechatFormControl('wxDualDiscoveredSearch')?.addEventListener('input', () => {
    ++wxDiscoveredRequest;
    clearTimeout(wxDiscoveredSearchTimer);
    wxDiscoveredSearchTimer = setTimeout(() => void loadWechatDiscoveredChats({ page: 1 }), 180);
});
wechatFormControl('wxDualDiscoveredPrev')?.addEventListener('click', () => {
    void loadWechatDiscoveredChats({ page: wxDiscoveredPage - 1 });
});
wechatFormControl('wxDualDiscoveredNext')?.addEventListener('click', () => {
    void loadWechatDiscoveredChats({ page: wxDiscoveredPage + 1 });
});
async function loadWechatDualPanel({ fillForm = false, probeEnv = false, loadContacts = false } = {}) {
    if (loadContacts)
        void loadWechatDiscoveredChats();
    try {
        const qs = probeEnv ? '?probeEnv=1' : '';
        const r = await api(('/api/wechat/status' + qs));
        if (r?.ok) {
            renderWechatDualPanel(r, { fillForm });
            if (probeEnv && r.env) {
                const envBox = wechatFormControl('wxDualEnvBox');
                const env = r.env;
                if (envBox) {
                    envBox.hidden = false;
                    const nodeBadge = `✅ Node ${esc(env.nodeVersion || '22+')}`;
                    const engineLabel = env.nativeEngine === 'dotnet-uia'
                        ? 'Windows .NET UIA'
                        : env.nativeEngine === 'macos-ax'
                            ? 'macOS 辅助功能'
                            : '不支持的系统';
                    const engineBadge = env.nativeReady ? `✅ 原生驱动就绪 (${engineLabel})` : `⚠️ ${engineLabel} 未就绪`;
                    const wxBadge = env.wechatRunning
                        ? env.wechatIs4x
                            ? `⚠️ 检测到 ${esc(env.wechatProcess || '微信 4.x')}（不兼容）`
                            : `✅ 已运行 ${esc(env.wechatProcess || '微信 3.9')}`
                        : '⚠️ 未检测到运行中的桌面微信（需 3.9.x）';
                    envBox.innerHTML = `<div><b>微信并发通道检测：</b>${nodeBadge} · ${engineBadge} · ${wxBadge} · 独立网关 <code>${esc(r.health?.wsUrl || '')}</code></div>`;
                }
            }
        }
    }
    catch {
        globalThis.noteFallback?.('onboarding-wechat:fallback:loadWechatDualPanel.api');
    }
}
async function saveWechatDualConfig({ silent = false, forceEnable = false } = {}) {
    const msgEl = wechatFormControl('wxDualMsg');
    if (msgEl && !silent) {
        msgEl.textContent = '保存中…';
        msgEl.className = 'meta';
    }
    const enabledEl = wechatFormControl('wxDualEnabled');
    const nextEnabled = forceEnable ? true : Boolean(enabledEl ? enabledEl.checked : true);
    if (enabledEl && forceEnable)
        enabledEl.checked = true;
    const payload = {
        enabled: nextEnabled,
        autoStart: Boolean(wechatFormControl('wxDualAutoStart')?.checked),
        selfName: wechatFormControl('wxDualSelfName')?.value?.trim() || '微信哈基米',
        ownerWechatId: wechatFormControl('wxDualOwnerId')?.value?.trim() || '',
        watch: wechatFormControl('wxDualWatch')?.value?.trim() || '',
    };
    const bridgeChoice = wechatFormControl('wxDesktopBridgeTs');
    if (bridgeChoice && !bridgeChoice.disabled)
        payload.desktopBridge = bridgeChoice.checked ? 'typescript' : 'legacy';
    const r = await api('/api/wechat/config', 'POST', { config: payload });
    if (r?.ok) {
        renderWechatDualPanel(r, { fillForm: true });
        if (msgEl && !silent) {
            msgEl.textContent = r.restarted
                ? '✅ 已保存并热重启微信通道使新参数生效'
                : nextEnabled
                    ? '✅ 微信并发通道配置已保存（不覆盖 QQ 配置）'
                    : '⏹ 已保存并停用微信并发通道';
            msgEl.className = 'meta ok';
        }
        if (!silent)
            showConsoleToast(r.restarted ? '已保存并热重启微信通道' : '已保存微信并发通道配置');
        return true;
    }
    if (msgEl) {
        msgEl.textContent = '❌ ' + (r?.error || '保存失败');
        msgEl.className = 'meta err';
    }
    return false;
}
async function runWechatDualAction(action, triggerBtn) {
    const msgEl = wechatFormControl('wxDualMsg');
    if (triggerBtn)
        triggerBtn.disabled = true;
    if (msgEl) {
        const labelMap = {
            start: '正在启动微信并发通道…',
            stop: '正在停止微信并发通道…',
            restart: '正在重启微信并发通道…',
            clear_logs: '清理日志中…',
        };
        msgEl.textContent = labelMap[action] || '执行中…';
        msgEl.className = 'meta';
    }
    try {
        if (action === 'start' || action === 'restart') {
            await saveWechatDualConfig({ silent: true, forceEnable: true });
        }
        const r = await api('/api/wechat/action', 'POST', { action });
        if (r?.ok) {
            renderWechatDualPanel(r, { fillForm: action === 'start' || action === 'restart' });
            const textMap = {
                start: '✅ 微信并发通道已在后台启动，正在扫描桌面微信会话…',
                stop: '⏹ 已停止微信并发通道进程（如需彻底停用请关闭上方总开关）',
                restart: '🔄 已重启微信并发通道',
                clear_logs: '🧹 已清空微信通道日志',
            };
            if (msgEl) {
                msgEl.textContent = textMap[action] || '✅ 已完成';
                msgEl.className = 'meta ok';
            }
            setTimeout(() => void loadWechatDualPanel({ fillForm: false, loadContacts: true }), 1800);
        }
        else if (msgEl) {
            msgEl.textContent = '❌ ' + (r?.error || '操作失败');
            msgEl.className = 'meta err';
        }
    }
    finally {
        if (triggerBtn)
            triggerBtn.disabled = false;
    }
}
wechatFormControl('wxDualEnabled')?.addEventListener('change', () => void saveWechatDualConfig());
wechatFormControl('wxDualGotoWhitelistBtn')?.addEventListener('click', () => {
    if (typeof window.openSessionsForWechatWhitelist === 'function') {
        window.openSessionsForWechatWhitelist();
    }
});
wechatFormControl('wxDualSaveBtn')?.addEventListener('click', () => void saveWechatDualConfig());
wechatFormControl('wxDualStartBtn')?.addEventListener('click', function () {
    void runWechatDualAction('start', this);
});
wechatFormControl('wxDualRestartBtn')?.addEventListener('click', function () {
    void runWechatDualAction('restart', this);
});
wechatFormControl('wxDualStopBtn')?.addEventListener('click', function () {
    void runWechatDualAction('stop', this);
});
wechatFormControl('wxDualRefreshBtn')?.addEventListener('click', () => void loadWechatDualPanel({ fillForm: false, loadContacts: true }));
wechatFormControl('wxDualClearLogBtn')?.addEventListener('click', function () {
    void runWechatDualAction('clear_logs', this);
});
wechatFormControl('wxDualCopyWsBtn')?.addEventListener('click', async () => {
    const urlText = (wechatFormControl('wxDualWsUrl')?.textContent || '').trim();
    if (!urlText)
        return;
    const ok = await copyTextWithFallback(urlText);
    if (ok) {
        showConsoleToast(`✅ 已复制微信反向 WS 接入地址：${urlText}`);
    }
    else {
        showConsoleToast('⚠️ 自动复制失败，请手动选中上方地址复制');
    }
});
wechatFormControl('wxDualCheckEnvBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = wechatFormControl('wxDualMsg');
    if (msgEl) {
        msgEl.textContent = '正在检测本机微信环境…';
        msgEl.className = 'meta';
    }
    try {
        await loadWechatDualPanel({ fillForm: false, probeEnv: true });
        if (msgEl) {
            msgEl.textContent = '已完成本机微信并发环境检测';
            msgEl.className = 'meta ok';
        }
    }
    finally {
        this.disabled = false;
    }
});
