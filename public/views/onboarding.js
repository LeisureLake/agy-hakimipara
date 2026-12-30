// ── OneBot v11 可视化接入向导逻辑 ──────────────────────────────────────────
let obPresetsCache = [];
let obCurrentPresetId = 'napcat-reverse';
let obCurrentMode = 'ws-reverse';
let obBridgePort = 3120;
let obAutoRedirectDone = false;
var obEditExpanded = false;
var obLastConnected = false;
var obActiveJumpTarget = 'section-onboarding-status';
let obLauncherFormLoaded = false;
let wxDualFormLoaded = false;
let wxWhaleFormLoaded = false;
let wxWhalePlainTokenCache = '';
let obImportedHttpToken = '';
function collectObFormPayload() {
    return {
        preset: obCurrentPresetId,
        mode: obCurrentMode,
        wsUrl: document.getElementById('obWsUrl').value.trim(),
        httpUrl: document.getElementById('obHttpUrl').value.trim(),
        reversePath: document.getElementById('obReversePath').value.trim() || '/onebot/v11/ws',
        accessToken: document.getElementById('obAccessToken').value.trim(),
        httpAccessToken: obImportedHttpToken,
        clearToken: document.getElementById('obClearToken').checked,
        tokenInQuery: document.getElementById('obTokenInQuery').checked,
    };
}
let obDraftDirty = false;
let obDraftRevision = 0;
function markConnectionDraft() {
    obDraftDirty = true;
    obDraftRevision++;
}
const obSetupCard = document.getElementById('section-onboarding-step2');
obSetupCard?.addEventListener('input', markConnectionDraft);
obSetupCard?.addEventListener('click', ev => {
    if (ev.target?.closest?.('#obModeTabs, #obPresetGrid, #obGenTokenBtn'))
        markConnectionDraft();
});
function showSavedConnectionTokens(hasToken, hasHttpToken) {
    const badge = document.getElementById('obTokenSavedBadge');
    const label = hasHttpToken ? 'WS + HTTP 双安全令牌' : '安全令牌';
    badge.textContent = hasToken ? `🔒 当前已配置${label}（不修改请留空）` : '（当前未设密码，本机直连可用）';
    badge.className = hasToken ? 'meta ok' : 'meta';
}
async function loadOnboardingConfig() {
    try {
        const [r, w] = await Promise.all([api('/api/onebot/config'), api('/api/whitelist')]);
        const configReady = r?.ok;
        if (configReady) {
            obBridgePort = Number(r.consolePort) || 3120;
            obPresetsCache = (Array.isArray(r.presets) ? r.presets : []).filter((p) => p && !p.hiddenInOnebotOnboarding && p.id !== 'wechat-4x-local');
            const ob = r.onebot || {};
            if (!obDraftDirty) {
                obCurrentPresetId = !ob.preset || ob.preset === 'wechat-4x-local' ? 'napcat-reverse' : ob.preset;
                document.getElementById('obWsUrl').value = ob.wsUrl || '';
                document.getElementById('obHttpUrl').value = ob.httpUrl || '';
                document.getElementById('obReversePath').value = ob.reversePath || '/onebot/v11/ws';
                document.getElementById('obTokenInQuery').checked = Boolean(ob.tokenInQuery);
                document.getElementById('obClearToken').checked = false;
                document.getElementById('obAccessToken').value = '';
                obImportedHttpToken = '';
                showSavedConnectionTokens(Boolean(ob.hasToken), Boolean(ob.hasHttpToken));
                syncObModeVisibility(ob.mode || 'ws-reverse');
            }
            const hadObPresets = Boolean(document.querySelector('#obPresetGrid .ob-preset-card'));
            renderObPresets();
            if (!hadObPresets &&
                currentConsolePage === 'onboarding' &&
                typeof window.staggerRevealCards === 'function') {
                window.staggerRevealCards(document.querySelectorAll('#obPresetGrid .ob-preset-card'), {
                    baseDelay: 40,
                    stepMs: 32,
                    maxDelay: 380,
                });
            }
            if (r.agy) {
                const modeSel = document.getElementById('obAgyBackendMode');
                const bMode = r.agy.backendMode || 'auto';
                if (modeSel)
                    modeSel.value = bMode;
                const cliRow = document.getElementById('obCliPathRow');
                if (cliRow)
                    cliRow.hidden = bMode !== 'agy-cli';
                document.getElementById('obAgyBinInput').value = r.agy.binaryPath || '';
                renderExternalApiPanel(r.agy);
                renderBotAgyHomePanel(r.agy);
                renderAgyEngineBadge(r.agy);
            }
        }
        if (w) {
            if (typeof applySavedWhitelistSnapshot === 'function') {
                applySavedWhitelistSnapshot(w);
            }
            else {
                document.getElementById('obOwnerQQ').value =
                    w.ownerQQ != null ? String(w.ownerQQ) : '';
                document.getElementById('obAllowGroups').value = (w.allow?.groups || []).join(', ');
                document.getElementById('obAllowPrivate').value = (w.allow?.private || []).join(', ');
            }
            if (typeof evaluateObQuotaRisk === 'function')
                evaluateObQuotaRisk();
            if (typeof syncWlSaveBar === 'function')
                syncWlSaveBar();
            if (typeof renderUnifiedSessionsTable === 'function')
                renderUnifiedSessionsTable();
        }
        if (configReady) {
            renderObStatusCard(r, w);
            renderObChecklist(r, w);
        }
        void loadOneBotLauncherPanel({ fillForm: !obLauncherFormLoaded });
        void loadWechatDualPanel({ fillForm: !wxDualFormLoaded });
    }
    catch (err) {
        // ignore transient load failure
        globalThis.noteFallback?.('onboarding:lookup:loadOnboardingConfig.querySelector');
    }
}
let genericChannelLoaded = false;
let genericChannelLoad = null;
function syncGenericChannelControls() {
    for (const id of ['gcSaveBtn', 'gcRegenTokenBtn']) {
        const btn = document.getElementById(id);
        if (btn)
            btn.disabled = !genericChannelLoaded || Boolean(genericChannelLoad);
    }
    const retry = document.getElementById('gcRetryBtn');
    if (retry)
        retry.hidden = genericChannelLoaded || Boolean(genericChannelLoad);
}
function loadGenericChannelConfig({ ifNeeded = false } = {}) {
    if (!document.getElementById('gcEnabled') || (ifNeeded && genericChannelLoaded))
        return;
    if (genericChannelLoad)
        return genericChannelLoad;
    const status = document.getElementById('gcSaveMsg');
    if (!genericChannelLoaded && status) {
        status.textContent = '正在读取通用桥接设置…';
        status.className = 'meta';
    }
    genericChannelLoad = readGenericChannelConfig().finally(() => {
        genericChannelLoad = null;
        syncGenericChannelControls();
    });
    syncGenericChannelControls();
    return genericChannelLoad;
}
async function readGenericChannelConfig() {
    const status = document.getElementById('gcSaveMsg');
    try {
        const r = await api('/api/generic/admin/config');
        if (!r?.ok || !r.config)
            throw new Error('读取通用桥接设置失败');
        const c = r.config;
        document.getElementById('gcEnabled').checked = c.enabled === true;
        document.getElementById('gcInjectPublicMem').checked =
            c.injectSharedMemoryPublic !== false;
        document.getElementById('gcRateLimit').value = String(c.maxRequestsPerMinute ?? 20);
        document.getElementById('gcAllowChannels').value = Array.isArray(c.allowChannels)
            ? c.allowChannels.join(', ')
            : '';
        const tokInput = document.getElementById('gcTokenInput');
        if (tokInput && !tokInput.value) {
            tokInput.placeholder = c.hasToken
                ? `已配置（${c.tokenPreview}），留空保持不变`
                : '留空开启时自动生成，或填写 16~128 位自定义令牌';
        }
        if (r.httpEndpoint)
            document.getElementById('gcHttpEndpoint').textContent = r.httpEndpoint;
        if (r.wsEndpoint)
            document.getElementById('gcWsEndpoint').textContent = r.wsEndpoint;
        const badge = document.getElementById('gcStatusBadge');
        if (badge) {
            badge.className = 'pill ' + (c.enabled ? 'g' : 'b');
            badge.textContent = `${c.enabled ? '已启用' : '未启用'} · WS 在线 ${Number(r.onlineClients) || 0}`;
        }
        if (!genericChannelLoaded && status)
            status.textContent = '';
        genericChannelLoaded = true;
    }
    catch {
        genericChannelLoaded = false;
        if (status) {
            status.textContent = '读取通用桥接设置失败，请重试。';
            status.className = 'meta err';
        }
    }
}
function renderOneBotLauncher(data, { fillForm = false } = {}) {
    const cfg = data?.config || {};
    const st = data?.status || {};
    const logs = Array.isArray(data?.logs) ? data.logs : [];
    const badge = document.getElementById('obLauncherBadge');
    if (badge) {
        if (st.running) {
            badge.textContent = `后台运行中 (PID ${st.pid || '?'})`;
            badge.className = 'pill g';
        }
        else if (st.lastError) {
            badge.textContent = '启动异常';
            badge.className = 'pill y';
        }
        else {
            badge.textContent = '未运行';
            badge.className = 'pill';
        }
    }
    const logBox = document.getElementById('obLauncherLogs');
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
            logBox.textContent = '暂无协议端输出日志（点击「▶ 后台无窗启动」后实时接管输出）。';
        }
    }
    if (fillForm || !obLauncherFormLoaded) {
        obLauncherFormLoaded = true;
        const setChk = (id, v) => {
            const el = document.getElementById(id);
            if (el)
                el.checked = Boolean(v);
        };
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el && v !== undefined)
                el.value = String(v);
        };
        setChk('obLauncherEnabled', cfg.enabled === true);
        setChk('obLauncherAutoRestart', cfg.autoRestart !== false);
        setVal('obLauncherPath', cfg.executablePath || '');
        setVal('obLauncherArgs', cfg.args || '');
        setVal('obLauncherCwd', cfg.cwd || '');
    }
}
async function loadOneBotLauncherPanel({ fillForm = false } = {}) {
    try {
        const r = await api('/api/onebot/launcher');
        if (r?.ok)
            renderOneBotLauncher(r, { fillForm });
    }
    catch {
        globalThis.noteFallback?.('onboarding:fallback:loadOneBotLauncherPanel.api');
    }
}
async function saveGenericChannelConfig({ regenerateToken = false } = {}) {
    if (!genericChannelLoaded || genericChannelLoad)
        return;
    const msgEl = document.getElementById('gcSaveMsg');
    msgEl.textContent = '保存中…';
    msgEl.className = 'meta';
    const allowRaw = document.getElementById('gcAllowChannels').value.trim();
    const allowChannels = allowRaw
        ? allowRaw
            .split(/[,，\n\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const payload = {
        enabled: document.getElementById('gcEnabled').checked,
        injectSharedMemoryPublic: document.getElementById('gcInjectPublicMem').checked,
        maxRequestsPerMinute: Math.max(1, Number(document.getElementById('gcRateLimit').value) || 20),
        allowChannels,
        allowAllChannels: allowChannels.length === 0,
        ...(regenerateToken ? { regenerateToken: true } : {}),
    };
    const explicitTok = document.getElementById('gcTokenInput').value.trim();
    if (!regenerateToken && explicitTok)
        payload.token = explicitTok;
    const r = await api('/api/generic/admin/config', 'POST', payload);
    if (r && r.ok) {
        if (r.generatedToken) {
            document.getElementById('gcTokenInput').value = r.generatedToken;
            msgEl.textContent = '✅ 已保存并生成新独立令牌（请复制上方输入框中的令牌）';
            showConsoleToast('已生成新的通用桥接 Bearer Token');
        }
        else {
            msgEl.textContent = '✅ 通用标准桥接接口配置已保存';
            showConsoleToast('已保存通用标准桥接接口配置');
        }
        msgEl.className = 'meta ok';
        await loadGenericChannelConfig();
    }
    else {
        msgEl.textContent = '❌ ' + (r?.error || '保存失败');
        msgEl.className = 'meta err';
    }
}
async function copyTextWithFallback(text) {
    const value = String(text ?? '');
    if (!value)
        return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(value);
            return true;
        }
        catch {
            globalThis.noteFallback?.('onboarding:write:copyTextWithFallback.writeText');
        }
    }
    try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, value.length);
        const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
        document.body.removeChild(ta);
        return Boolean(ok);
    }
    catch {
        return false;
    }
}
function selectElementText(el) {
    if (!el || typeof window.getSelection !== 'function')
        return;
    try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
    }
    catch {
        globalThis.noteFallback?.('onboarding:cleanup:selectElementText.removeAllRanges');
    }
}
document.getElementById('gcRetryBtn')?.addEventListener('click', () => void loadGenericChannelConfig());
document.getElementById('gcSaveBtn')?.addEventListener('click', () => void saveGenericChannelConfig({ regenerateToken: false }));
document.getElementById('gcRegenTokenBtn')?.addEventListener('click', () => void saveGenericChannelConfig({ regenerateToken: true }));
document.getElementById('gcCopyHttpBtn')?.addEventListener('click', async () => {
    const txt = document.getElementById('gcHttpEndpoint')?.textContent || '';
    if (await copyTextWithFallback(txt))
        showConsoleToast('已复制 HTTP Webhook 地址');
    else
        showConsoleToast('请直接选中框内地址按 Ctrl+C 复制');
});
document.getElementById('gcCopyWsBtn')?.addEventListener('click', async () => {
    const txt = document.getElementById('gcWsEndpoint')?.textContent || '';
    if (await copyTextWithFallback(txt))
        showConsoleToast('已复制 WebSocket 地址');
    else
        showConsoleToast('请直接选中框内地址按 Ctrl+C 复制');
});
document.querySelectorAll('#obModeTabs [data-ob-mode]').forEach((btn) => {
    btn.addEventListener('click', () => syncObModeVisibility(btn.dataset.obMode, { animate: true }));
});
document.getElementById('obReversePath').addEventListener('input', () => {
    updateObReverseUrlPreview();
    const active = obPresetsCache.find((x) => x.id === obCurrentPresetId);
    if (active)
        renderObGuide(active);
});
document.getElementById('obCopyReverseBtn').addEventListener('click', async () => {
    const urlEl = document.getElementById('obReverseUrlText');
    const urlText = urlEl?.textContent || '';
    if (await copyTextWithFallback(urlText)) {
        showConsoleToast('已复制反向 WebSocket 地址：' + urlText);
    }
    else {
        selectElementText(urlEl);
        showConsoleToast('已为你选中反向 WS 地址，请直接按 Ctrl+C 复制');
    }
});
document.getElementById('obCopyOpenqqJsonBtn').addEventListener('click', async () => {
    const urlText = document.getElementById('obReverseUrlText').textContent;
    const tok = document.getElementById('obAccessToken').value.trim();
    const snippet = JSON.stringify({ enabled: true, url: urlText, token: tok }, null, 2);
    if (await copyTextWithFallback(snippet)) {
        showConsoleToast('已复制 OpenQQ reverseWs 配置项 JSON，可粘贴至 openqq.json 的 reverseWs 数组中');
    }
    else {
        showConsoleToast('复制失败，请手动复制反向 WS 地址');
    }
});
document.getElementById('obAccessToken').addEventListener('input', () => {
    // 手动编辑输入框时重置导入缓存的独立 HTTP 令牌，保持手动输入一致
    obImportedHttpToken = '';
});
document.getElementById('obImportLocalBtn').addEventListener('click', async function () {
    this.disabled = true;
    const msgEl = document.getElementById('obImportMsg');
    const customPath = document.getElementById('obImportPathInput').value.trim();
    msgEl.textContent = '正在扫描配置文件…';
    msgEl.className = 'meta';
    try {
        const r = await api('/api/onebot/import-local', 'POST', { path: customPath, preset: obCurrentPresetId });
        if (r.ok) {
            markConnectionDraft();
            if (r.preset)
                obCurrentPresetId = r.preset;
            if (r.wsUrl)
                document.getElementById('obWsUrl').value = r.wsUrl;
            if (r.httpUrl !== undefined)
                document.getElementById('obHttpUrl').value = r.httpUrl;
            if (r.reversePath)
                document.getElementById('obReversePath').value = r.reversePath;
            obImportedHttpToken = r.httpAccessToken || '';
            if (r.accessToken) {
                document.getElementById('obAccessToken').value = r.accessToken;
                document.getElementById('obClearToken').checked = false;
            }
            syncObModeVisibility(r.mode || obCurrentMode);
            renderObPresets();
            const dualNote = obImportedHttpToken ? '（已同时读取独立的 WS 与 HTTP 双令牌）' : '';
            msgEl.textContent = `✅ 已从 ${r.framework} (${r.fileName}) 读取端口与令牌${dualNote}！请点下方「保存并立即重连」。`;
            msgEl.className = 'meta ok';
            showConsoleToast(`✅ 已导入 ${r.framework} 配置`);
        }
        else {
            msgEl.textContent = '⚠️ ' + (r.error || '未找到配置文件');
            msgEl.className = 'meta err';
        }
    }
    catch (err) {
        msgEl.textContent = '❌ ' + (err?.message ?? err);
        msgEl.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obToggleTokenVis').addEventListener('click', function () {
    const inp = document.getElementById('obAccessToken');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    this.textContent = show ? '隐藏' : '显示';
});
document.getElementById('obGenTokenBtn').addEventListener('click', () => {
    const bytes = new Uint8Array(18);
    crypto.getRandomValues(bytes);
    const tok = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const inp = document.getElementById('obAccessToken');
    inp.type = 'text';
    document.getElementById('obToggleTokenVis').textContent = '隐藏';
    inp.value = tok;
    document.getElementById('obClearToken').checked = false;
    showConsoleToast('已生成随机 Token，请同步粘贴到机器人网络配置并点击「保存并立即重连」');
});
function showObProbeBox(ok, htmlContent) {
    const box = document.getElementById('obProbeResult');
    box.hidden = false;
    box.className = 'ob-probe-result ' + (ok ? 'ok' : 'err');
    box.innerHTML = htmlContent;
}
document.getElementById('obTestConnBtn').addEventListener('click', async function () {
    this.disabled = true;
    const msg = document.getElementById('obSaveMsg');
    msg.textContent = '正在探测 OneBot 连接…';
    msg.className = 'meta';
    try {
        const r = await api('/api/onebot/test', 'POST', collectObFormPayload());
        if (r.ok) {
            const nick = r.self?.nickname
                ? `${esc(r.self.nickname)} (${esc(r.self.user_id)})`
                : esc(r.self?.user_id || '已响应');
            const ver = r.version?.app_name
                ? `${esc(r.version.app_name)} ${esc(r.version.app_version || '')}`
                : 'OneBot v11';
            const warnHtml = r.partialWarning
                ? `<div class="apple-fg-amber" style="margin-top:6px">⚠️ ${esc(r.partialWarning)}</div>`
                : '';
            showObProbeBox(true, `<b>✅ 连接测试成功！</b> 延迟 ${Number(r.latencyMs) || 0}ms · 登录账号：<b>${nick}</b> · 协议端：<code>${ver}</code>${warnHtml}`);
            msg.textContent = '✅ 测试通过';
            msg.className = 'meta ok';
        }
        else {
            showObProbeBox(false, `<b>⏳ 尚未连通：</b>${esc(r.hint || r.error || '请检查机器人客户端是否已启动并开启对应网络服务')}`);
            msg.textContent = '';
        }
    }
    catch (err) {
        showObProbeBox(false, `<b>❌ 测试出错：</b>${esc(err?.message ?? err)}`);
        msg.textContent = '';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obSaveConnectBtn').addEventListener('click', async function () {
    this.disabled = true;
    const msg = document.getElementById('obSaveMsg');
    msg.textContent = '正在保存并热切换连接…';
    msg.className = 'meta';
    try {
        const revision = obDraftRevision;
        const r = await api('/api/onebot/config', 'POST', collectObFormPayload());
        if (r.ok) {
            obDraftDirty = revision !== obDraftRevision;
            const tr = r.transport || {};
            const isRev = (r.onebot && r.onebot.mode) === 'ws-reverse';
            if (tr.connected) {
                obEditExpanded = false;
                const nick = r.self?.nickname
                    ? `${esc(r.self.nickname)} (${esc(r.self.user_id)})`
                    : esc(r.self?.user_id || '在线');
                const ver = r.implementation?.app_name
                    ? `${esc(r.implementation.app_name)} ${esc(r.implementation.app_version || '')}`
                    : 'OneBot v11';
                const autoTip = r.autoImportedFrom
                    ? ` · 已自动从本机 <code>${esc(r.autoImportedFrom)}</code> 同步令牌`
                    : '';
                showObProbeBox(true, `<b>✅ 已保存并成功连上机器人！</b> 登录账号：<b>${nick}</b> · 协议端：<code>${ver}</code>${autoTip}`);
                msg.textContent = '✅ 已连接成功！现在可以往下拉取群列表了';
                msg.className = 'meta ok';
                showConsoleToast('✅ 已成功连上 OneBot 机器人');
            }
            else if (isRev) {
                showObProbeBox(true, `<b>📡 已保存反向 WebSocket 配置：</b>正在监听 <code>${esc(r.reverseWsUrl || '')}</code>，等待机器人主动连入…`);
                msg.textContent = '✅ 配置已保存，等待反向连入';
                msg.className = 'meta ok';
                showConsoleToast('反向 WebSocket 配置已生效');
            }
            else {
                const errDetail = esc(tr.lastError || '目标端口未响应或鉴权不匹配');
                showObProbeBox(false, `<b>⚠️ 配置已保存，但尚未连上机器人：</b>${errDetail}<div style="margin-top:6px">提示：请确认对应机器人已启动，或点击上方「📂 从本机配置文件导入」一键读取正确令牌后再保存。</div>`);
                msg.textContent = '⚠️ 已保存，但连接未成功（见上方原因）';
                msg.className = 'meta err';
                showConsoleToast('⚠️ 配置已保存，但连接未成功，请查看提示');
            }
            await loadOnboardingConfig();
            await refresh();
            if (!tr.connected) {
                setTimeout(() => {
                    void loadOnboardingConfig();
                    void refresh();
                }, 750);
            }
        }
        else {
            msg.textContent = '❌ ' + (r.error || '保存失败') + '。请检查桥接和连接参数后重试，输入仍保留。';
            msg.className = 'meta err';
        }
    }
    catch (err) {
        msg.textContent = '❌ 保存响应中断。请先重新检测连接状态，再决定是否重试，输入仍保留。';
        msg.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obResetConnBtn').addEventListener('click', async function () {
    const confirmed = await uiConfirm('确定要断开当前 OneBot 连接并清空之前保存的连接方式、端口与 Access Token 吗？\n\n（不会影响白名单、AI 引擎、角色卡与聊天记忆）');
    if (!confirmed)
        return;
    this.disabled = true;
    const msg = document.getElementById('obSaveMsg');
    msg.textContent = '正在清理旧连接配置并断开连接…';
    msg.className = 'meta';
    try {
        const r = await api('/api/onebot/reset', 'POST', {});
        if (r.ok) {
            obEditExpanded = true;
            obDraftDirty = false;
            obImportedHttpToken = '';
            document.getElementById('obImportPathInput').value = '';
            document.getElementById('obAccessToken').value = '';
            document.getElementById('obWsUrl').value = '';
            document.getElementById('obHttpUrl').value = '';
            document.getElementById('obClearToken').checked = false;
            document.getElementById('obTokenInQuery').checked = false;
            const importMsg = document.getElementById('obImportMsg');
            if (importMsg) {
                importMsg.textContent = '只读解析端口与 Access Token 填入下方表单，不会修改原程序任何文件。';
                importMsg.className = 'meta';
            }
            showObProbeBox(true, '<b>🧹 已清理之前的连接方式并断开旧连接。</b><div style="margin-top:4px">白名单、AI 引擎与角色记忆均已保留；现在可以重新选择框架或点击上方「📂 读取并自动填入」再保存重连。</div>');
            msg.textContent = '✅ 已清理旧连接方式';
            msg.className = 'meta ok';
            showConsoleToast('🧹 已清理旧 OneBot 连接配置');
            await loadOnboardingConfig();
            await refresh();
        }
        else {
            msg.textContent = '❌ ' + (r.error || '清理失败');
            msg.className = 'meta err';
        }
    }
    catch (err) {
        msg.textContent = '❌ ' + (err?.message ?? err);
        msg.className = 'meta err';
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('obStatusEditBtn')?.addEventListener('click', () => {
    const connectSec = document.getElementById('section-onboarding-step2');
    const currentlyShown = Boolean(connectSec && !connectSec.hidden);
    if (currentlyShown) {
        obEditExpanded = false;
        if (obActiveJumpTarget === 'section-onboarding-step2') {
            obActiveJumpTarget = 'section-onboarding-status';
        }
    }
    else {
        obEditExpanded = true;
        obActiveJumpTarget = 'section-onboarding-step2';
    }
    syncOnboardingSectionVisibility();
    if (connectSec && !connectSec.hidden) {
        requestAnimationFrame(() => document.getElementById('obModeTabs')?.__lgSeg?.sync?.({ immediate: true }));
        if (typeof window.animateSubPanel === 'function')
            window.animateSubPanel(connectSec);
    }
});
document.getElementById('obStatusTestBtn')?.addEventListener('click', async function () {
    this.disabled = true;
    const subEl = document.getElementById('obStatusSub');
    if (subEl) {
        subEl.textContent = '正在探测 OneBot 连接…';
        subEl.className = 'meta';
    }
    try {
        const r = await api('/api/onebot/test', 'POST', {});
        if (r.ok) {
            if (subEl) {
                subEl.textContent = `✅ 连接正常 · 延迟 ${Number(r.latencyMs) || 0}ms`;
                subEl.className = 'meta ok';
            }
            showConsoleToast(`✅ 连接正常（${Number(r.latencyMs) || 0}ms）`);
        }
        else {
            const reason = r.hint || r.error || '请检查机器人客户端是否已启动并开启对应网络服务';
            if (subEl) {
                subEl.textContent = `❌ ${reason}`;
                subEl.className = 'meta err';
            }
            showConsoleToast('❌ 测试未连通');
        }
    }
    catch (err) {
        if (subEl) {
            subEl.textContent = `❌ ${err?.message ?? err}`;
            subEl.className = 'meta err';
        }
    }
    finally {
        this.disabled = false;
    }
});
const obModelSelect = document.getElementById('obOpenaiModelSelect');
const obModelInput = document.getElementById('obOpenaiModel');
const obBaseInput = document.getElementById('obOpenaiBaseUrl');
const obVisionInput = document.getElementById('obExtVisionEnabled');
const obRules = globalThis.HakimiReasoning;
const obEffortChoices = document.getElementById('obEffortChoices');
const obFormat = document.getElementById('obReasoningFormat');
const obBudget = document.getElementById('obThinkingBudget');
const obDrafts = new Map();
const obReported = new Map();
let obLegacyEffort = 'default';
let obActiveTarget = '';
let obPreference = {};
function createObSelectOption(label, value) {
    const option = document.createElement('option');
    option.textContent = label;
    option.value = value;
    return option;
}
obFormat.replaceChildren(...Object.entries(obRules.formats).map(([key, title]) => createObSelectOption(title, key)));
function obTarget() {
    return JSON.stringify([obBaseInput.value.trim().replace(/\/+$/, ''), obModelInput.value.trim()]);
}
function obReasoningOptions() {
    return obRules.resolve({
        openaiBaseUrl: obBaseInput.value.trim(),
        openaiModel: obModelInput.value.trim(),
        deepseekEffort: obLegacyEffort,
        openaiReasoning: obPreference,
    });
}
function normalizeWhitelistDraftToken(raw) {
    const s = String(raw || '').trim();
    if (!s)
        return '';
    if (/^\d+$/.test(s)) {
        const n = Number(s);
        return Number.isSafeInteger(n) && n > 0 ? String(n) : '';
    }
    const m = /^(qq|wechat):(?:(group|private):)?(\d+)$/i.exec(s);
    if (!m)
        return '';
    const n = Number(m[3]);
    if (!Number.isSafeInteger(n) || n <= 0)
        return '';
    const plat = m[1].toLowerCase();
    const kind = m[2] ? m[2].toLowerCase() : '';
    return kind ? `${plat}:${kind}:${n}` : `${plat}:${n}`;
}
function parseCsvIdSet(inputId) {
    const out = new Set();
    for (const part of String(document.getElementById(inputId)?.value || '').split(/[,，\s]+/)) {
        const norm = normalizeWhitelistDraftToken(part);
        if (norm)
            out.add(norm);
    }
    return out;
}
function writeCsvIdSet(inputId, idSet) {
    document.getElementById(inputId).value = [...idSet].join(', ');
    if (inputId === 'obAllowGroups' && typeof evaluateObQuotaRisk === 'function')
        evaluateObQuotaRisk();
}
function evaluateObQuotaRisk() {
    const banner = document.getElementById('obQuotaGuardBanner');
    const titleEl = document.getElementById('obQuotaGuardTitle');
    const descEl = document.getElementById('obQuotaGuardDesc');
    const grpInput = document.getElementById('obAllowGroups');
    if (!banner || !titleEl || !descEl || !grpInput)
        return;
    const ids = [...parseCsvIdSet('obAllowGroups')];
    const bigGroups = [];
    for (const gid of ids) {
        const m = /^(qq|wechat):(?:group:)?(\d+)$/i.exec(gid);
        const lookupKey = m ? `${m[1].toLowerCase()}:${m[2]}` : `qq:${gid}`;
        const meta = obLoadedGroupsMeta.get(lookupKey) || obLoadedGroupsMeta.get(gid);
        if (meta && meta.member_count >= 80) {
            bigGroups.push(`${meta.group_name || gid} (${meta.member_count}人)`);
        }
    }
    const activeMode = lastKnownStatus?.mode || 'reserved2';
    const isChatAllMode = activeMode === 'chat';
    if (isChatAllMode && ids.length > 0) {
        banner.classList.add('is-warn');
        titleEl.textContent = '⚠️ 高频耗额预警：当前处于「聊天模式（每条必回）」，群聊极易吸干周额度！';
        descEl.textContent = `你已勾选 ${ids.length} 个群聊，在「聊天模式」下群友每发一句话都会唤醒模型。强烈建议点击右侧按钮切回「发言模式 + 大群省流保护」！`;
    }
    else if (bigGroups.length > 0 || ids.length >= 3) {
        banner.classList.add('is-warn');
        const detail = bigGroups.length > 0
            ? `检测到已勾选热闹大群：${bigGroups.slice(0, 3).join('、')}${bigGroups.length > 3 ? ' 等' : ''}`
            : `当前已同时开启 ${ids.length} 个白名单群聊`;
        titleEl.textContent = `⚠️ 周额度防吸干提醒：${detail}`;
        descEl.textContent =
            '百人活跃群刷屏极快，强烈建议点击右侧「一键开启大群省流保护」，关闭普通消息随机插话与冷场开话题，仅在被 @、叫名字或拍一拍时才唤醒！';
    }
    else {
        banner.classList.remove('is-warn');
        titleEl.textContent = '🛡️ 群聊额度保护贴士：热闹大群建议开启「大群省流档」';
        descEl.textContent =
            '百人以上活跃水群消息密集，若同时勾选多个大群可能快速消耗周额度；点击右侧按钮可一键设为「仅 @提及 / 叫名字 / 拍一拍才唤醒」，省流 80% 以上。';
    }
}
document.getElementById('obAllowGroups')?.addEventListener('input', evaluateObQuotaRisk);
let v2PresetApplying = false;
let v2PresetEditorState = { mode: 'create', id: '' };
let v2PresetDeleteArmedId = '';
let v2PresetDeleteArmedTimer = null;
