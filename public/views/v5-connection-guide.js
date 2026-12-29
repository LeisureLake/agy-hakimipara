function syncOnboardingSectionVisibility() {
    const onPage = typeof currentConsolePage === 'string' && currentConsolePage === 'onboarding';
    const statusSec = document.getElementById('section-onboarding-status');
    const connectSec = document.getElementById('section-onboarding-step2');
    const launcherSec = document.getElementById('section-onboarding-launcher');
    const checkSec = document.getElementById('section-onboarding-checklist');
    const jumpNav = document.getElementById('obJumpNav');
    const editBtn = document.getElementById('obStatusEditBtn');
    // 严禁跨页泄漏：非 onboarding 页时强制保持全部 onboarding 卡片隐藏！
    if (!onPage) {
        for (const el of [jumpNav, statusSec, connectSec, launcherSec, checkSec]) {
            if (el)
                el.hidden = true;
        }
        return;
    }
    const liveConnected = Boolean(obLastConnected || (typeof lastKnownStatus !== 'undefined' && lastKnownStatus?.onebot?.connected));
    const tab = obActiveJumpTarget || 'section-onboarding-status';
    if (jumpNav) {
        jumpNav.hidden = false;
        jumpNav.querySelectorAll('[data-jump-target]').forEach((b) => {
            const active = b.dataset.jumpTarget === tab;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-selected', String(active));
        });
        jumpNav.__lgSeg?.sync?.();
    }
    if (statusSec)
        statusSec.hidden = false;
    const showConnect = tab === 'section-onboarding-step2' ||
        (tab === 'section-onboarding-status' && (!liveConnected || obEditExpanded));
    if (connectSec)
        connectSec.hidden = !showConnect;
    if (launcherSec)
        launcherSec.hidden = tab !== 'section-onboarding-launcher';
    if (checkSec)
        checkSec.hidden = !(tab === 'section-onboarding-checklist' ||
            (tab === 'section-onboarding-status' && liveConnected && !obEditExpanded));
    if (editBtn) {
        editBtn.hidden = !liveConnected;
        editBtn.textContent = showConnect ? '收起连接设置' : '修改连接';
    }
}
window.syncOnboardingSectionVisibility = syncOnboardingSectionVisibility;
window.setOnboardingSubTab = function (targetId, { animate = true } = {}) {
    const obOrder = [
        'section-onboarding-status',
        'section-onboarding-step2',
        'section-onboarding-launcher',
        'section-onboarding-checklist',
    ];
    const prevTab = obActiveJumpTarget || 'section-onboarding-status';
    const nextTab = targetId || 'section-onboarding-status';
    const onObPage = typeof currentConsolePage === 'string' && currentConsolePage === 'onboarding';
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(obOrder, prevTab, nextTab)
        : { dir: 1, span: 1, changed: prevTab !== nextTab };
    const managed = ['section-onboarding-step2', 'section-onboarding-launcher', 'section-onboarding-checklist']
        .map((id) => document.getElementById(id))
        .filter(Boolean);
    const prevVisible = managed.filter((el) => !el.hidden);
    const applyDom = () => {
        obActiveJumpTarget = nextTab;
        if (obActiveJumpTarget === 'section-onboarding-step2') {
            obEditExpanded = true;
        }
        else if (obActiveJumpTarget === 'section-onboarding-status' &&
            (obLastConnected || (typeof lastKnownStatus !== 'undefined' && lastKnownStatus?.onebot?.connected))) {
            obEditExpanded = false;
        }
        syncOnboardingSectionVisibility();
    };
    if (animate && onObPage && motion.changed && typeof window.transitionSubTabPanels === 'function') {
        window.transitionSubTabPanels({
            prevEls: prevVisible,
            nextEls: () => managed.filter((el) => !el.hidden),
            dir: motion.dir,
            span: motion.span,
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
    if (obActiveJumpTarget === 'section-onboarding-step2') {
        requestAnimationFrame(() => document.getElementById('obModeTabs')?.__lgSeg?.sync?.({ immediate: true }));
    }
};
window.notifyOnebotLiveConnected = function (isConn) {
    const nextConn = Boolean(isConn);
    const justConnected = !obLastConnected && nextConn;
    if (nextConn)
        obLastConnected = true;
    if (justConnected) {
        obEditExpanded = false;
        if (obActiveJumpTarget === 'section-onboarding-step2') {
            obActiveJumpTarget = 'section-onboarding-status';
        }
    }
    syncOnboardingSectionVisibility();
};
const OB_MCP_DONE_STORAGE_KEY = 'hakimi.onboarding.mcpAllowDone';
function isObMcpAllowDone() {
    try {
        return window.localStorage?.getItem(OB_MCP_DONE_STORAGE_KEY) === '1';
    }
    catch {
        return false;
    }
}
function setObMcpAllowDone(done) {
    try {
        if (done)
            window.localStorage?.setItem(OB_MCP_DONE_STORAGE_KEY, '1');
        else
            window.localStorage?.removeItem(OB_MCP_DONE_STORAGE_KEY);
    }
    catch {
        globalThis.noteFallback?.('onboarding:cleanup:setObMcpAllowDone.removeItem');
    }
}
function renderObMcpChecklistItem() {
    const mcpItem = document.getElementById('obCheckMcp');
    const mcpTitle = document.getElementById('obCheckMcpTitle');
    const mcpBtn = document.getElementById('obMarkMcpDoneBtn');
    if (!mcpItem)
        return;
    const mcpDone = isObMcpAllowDone();
    if (mcpTitle) {
        mcpTitle.textContent = mcpDone ? '✅ MCP 权限放行规则（3 条）：已确认添加' : '⬜ MCP 权限放行规则（3 条）';
    }
    if (mcpBtn) {
        mcpBtn.textContent = mcpDone ? '↩ 标记为未完成' : '✅ 我已在客户端设置里添加';
    }
    mcpItem.classList.toggle('is-done', mcpDone);
    mcpItem.open = !mcpDone;
}
function renderObAgyChecklistItem(agyInfo) {
    const agyItem = document.getElementById('obCheckAgy');
    const agyTitle = document.getElementById('obCheckAgyTitle');
    const agyDesc = document.getElementById('obCheckAgyDesc');
    if (!agyItem)
        return;
    const bMode = agyInfo?.backendMode || 'auto';
    const ext = agyInfo?.externalApi || {};
    let ready = false;
    let titleTxt = '⬜ AI 引擎：尚未就绪';
    let descTxt = '未检测到运行中的反重力客户端、独立 agy CLI 或外部 API；请保持客户端开启，或前往模型与引擎设置配置。';
    if (bMode === 'openai-compat') {
        ready = Boolean(ext.openaiReady);
        titleTxt = ready
            ? `✅ AI 引擎：OpenAI 兼容 API 已就绪 (${ext.openaiModel || '自定义模型'})`
            : '⬜ AI 引擎：OpenAI 兼容 API 待填写密钥';
        descTxt = ready
            ? `直连 ${ext.openaiBaseUrl || 'OpenAI 兼容接口'}，完整保留角色卡、唤醒词与猫的记忆。`
            : '请前往「模型与思考 -> AI 推理引擎」填写 Base URL、API Key 与默认模型。';
    }
    else if (bMode === 'gemini-api') {
        ready = Boolean(ext.geminiReady);
        titleTxt = ready
            ? `✅ AI 引擎：Google Gemini API 已就绪 (${ext.geminiModel || 'gemini-2.5-flash'})`
            : '⬜ AI 引擎：Google Gemini API 待填写密钥';
        descTxt = ready
            ? `通过 Google Gemini 官方 API 直连（模型 ${ext.geminiModel || 'gemini-2.5-flash'}），完整支持多模态看图与猫的记忆。`
            : '请前往「模型与思考 -> AI 推理引擎」填写 Gemini API Key 与默认模型。';
    }
    else {
        ready = Boolean(agyInfo?.clientLsConnected || agyInfo?.binaryExists || ext.fallbackReady);
        const fbSuffix = ext.fallbackReady
            ? `（已开启 429 自动降级至 ${ext.effectiveFallbackProvider === 'gemini-api' ? 'Gemini API' : 'OpenAI 兼容 API'}）`
            : '';
        if (agyInfo?.clientLsConnected) {
            titleTxt = '✅ AI 引擎：客户端内置引擎已就绪';
            descTxt = `正在使用客户端内置引擎（${agyInfo.clientLsAddress || '本地连接'}），免装 CLI${fbSuffix}。`;
        }
        else if (agyInfo?.binaryExists) {
            titleTxt = '✅ AI 引擎：agy CLI 已就绪';
            descTxt = `已就绪（${agyInfo.resolvedBinaryPath || agyInfo.binaryPath || 'agy'}）${fbSuffix}。`;
        }
        else if (ext.fallbackReady) {
            titleTxt = '✅ AI 引擎：备用外部 API 守护已就绪';
            descTxt = `反重力未开启，但已配置 ${ext.effectiveFallbackProvider === 'gemini-api' ? 'Google Gemini API' : 'OpenAI 兼容 API'} 备用通道。`;
        }
    }
    if (agyTitle)
        agyTitle.textContent = titleTxt;
    if (agyDesc)
        agyDesc.textContent = descTxt;
    agyItem.classList.toggle('is-done', ready);
    agyItem.open = !ready;
}
function renderObChecklist(r, w) {
    renderObAgyChecklistItem(r?.agy);
    renderObMcpChecklistItem();
    const wlItem = document.getElementById('obCheckWhitelist');
    const wlTitle = document.getElementById('obCheckWhitelistTitle');
    const wlDesc = document.getElementById('obCheckWhitelistDesc');
    if (wlItem) {
        const groupsCnt = Array.isArray(w?.allow?.groups) ? w.allow.groups.length : 0;
        const privateCnt = Array.isArray(w?.allow?.private) ? w.allow.private.length : 0;
        const wlDone = groupsCnt > 0 || privateCnt > 0;
        if (wlTitle) {
            wlTitle.textContent = wlDone
                ? `✅ 白名单已配置（${groupsCnt} 个群 · ${privateCnt} 个私聊）`
                : '⬜ 白名单尚未配置（至少勾选 1 个群或好友）';
        }
        if (wlDesc) {
            wlDesc.textContent = wlDone
                ? '只有已勾选的群聊或私聊好友，猫猫才会接收和回复；可随时去白名单页增删。'
                : '默认安全白名单处于空置状态，请前往勾选允许猫猫发言的 QQ 群或好友。';
        }
        wlItem.classList.toggle('is-done', wlDone);
        wlItem.open = !wlDone;
    }
}
function buildObStatusChip(label, value, { warn = false } = {}) {
    const chip = document.createElement('span');
    chip.className = 'ob-status-chip' + (warn ? ' warn' : '');
    const lbl = document.createElement('span');
    lbl.textContent = label + ' ';
    const b = document.createElement('b');
    b.textContent = String(value);
    chip.append(lbl, b);
    return chip;
}
function obStatusNodes() {
    const dotEl = document.getElementById('obStatusDot');
    const titleEl = document.getElementById('obStatusTitle');
    const subEl = document.getElementById('obStatusSub');
    const chipsEl = document.getElementById('obStatusChips');
    const connectSec = document.getElementById('section-onboarding-step2');
    if (!dotEl || !titleEl || !subEl || !chipsEl || !connectSec)
        return;
    return { dotEl, titleEl, subEl, chipsEl };
}
function renderObStatusCard(r, w) {
    const nodes = obStatusNodes();
    if (!nodes)
        return;
    const { dotEl, titleEl, subEl, chipsEl } = nodes;
    const ob = r?.onebot || {};
    const connected = Boolean(r?.health?.connected || (typeof lastKnownStatus !== 'undefined' && lastKnownStatus?.onebot?.connected));
    const isRev = ob.mode === 'ws-reverse';
    if (!obLastConnected && connected) {
        obEditExpanded = false;
        if (obActiveJumpTarget === 'section-onboarding-step2') {
            obActiveJumpTarget = 'section-onboarding-status';
        }
    }
    obLastConnected = connected;
    dotEl.className = 'ob-status-dot ' + (connected ? 'is-ok' : isRev ? 'is-wait' : 'is-err');
    titleEl.textContent = connected ? '机器人已连接' : isRev ? '等待机器人反向连入' : '机器人尚未连接';
    if (r?.self?.user_id != null) {
        subEl.textContent = r.self.nickname ? `${r.self.nickname} (${r.self.user_id})` : String(r.self.user_id);
    }
    else {
        subEl.textContent = connected ? '账号信息读取中' : '请在下方完成连接配置';
    }
    subEl.className = 'meta';
    const chips = [];
    const presetObj = obPresetsCache.find((x) => x.id === ob.preset);
    let fwText = presetObj?.title || ob.preset || '未选择';
    if (r?.implementation?.app_name) {
        const ver = r.implementation.app_version ? ` ${r.implementation.app_version}` : '';
        fwText += ` · ${r.implementation.app_name}${ver}`;
    }
    chips.push(buildObStatusChip('框架', fwText));
    const modeLabel = isRev ? '反向 WS' : ob.mode === 'hybrid' ? '正向 WS + HTTP' : '正向 WS';
    let addrText = isRev ? r?.reverseWsUrl || '' : ob.wsUrl || '未填';
    if (ob.mode === 'hybrid' && ob.httpUrl)
        addrText += ` + ${ob.httpUrl}`;
    chips.push(buildObStatusChip('连接', `${modeLabel} ${addrText}`.trim()));
    chips.push(buildObStatusChip('Token', ob.hasToken ? '已设置' : '未设置', { warn: !ob.hasToken }));
    const groupsCnt = Array.isArray(w?.allow?.groups) ? w.allow.groups.length : 0;
    const privateCnt = Array.isArray(w?.allow?.private) ? w.allow.private.length : 0;
    chips.push(buildObStatusChip('白名单', `${groupsCnt} 个群 · ${privateCnt} 个私聊`, {
        warn: groupsCnt === 0 && privateCnt === 0,
    }));
    let agyText = '未就绪';
    let agyWarn = true;
    const agyModeNow = r?.agy?.backendMode || 'auto';
    const agyExtNow = r?.agy?.externalApi || {};
    if (agyModeNow === 'openai-compat') {
        agyText = agyExtNow.openaiReady ? `OpenAI API (${agyExtNow.openaiModel || '就绪'})` : 'OpenAI API 待配置';
        agyWarn = !agyExtNow.openaiReady;
    }
    else if (agyModeNow === 'gemini-api') {
        agyText = agyExtNow.geminiReady ? `Gemini API (${agyExtNow.geminiModel || '就绪'})` : 'Gemini API 待配置';
        agyWarn = !agyExtNow.geminiReady;
    }
    else if (r?.agy?.quotaFallbackActive) {
        agyText = `429 备用接管 (${r.agy.quotaFallbackBackend === 'gemini-api' ? 'Gemini' : 'OpenAI'})`;
        agyWarn = false;
    }
    else if (r?.agy?.clientLsConnected) {
        agyText = '客户端内置引擎就绪';
        agyWarn = false;
    }
    else if (r?.agy?.binaryExists) {
        agyText = 'agy CLI 就绪';
        agyWarn = false;
    }
    else if (agyExtNow.fallbackReady) {
        agyText = '备用 API 已就绪';
        agyWarn = false;
    }
    chips.push(buildObStatusChip('AI 引擎', agyText, { warn: agyWarn }));
    chipsEl.replaceChildren(...chips);
    const manualDetails = document.getElementById('obManualPresetDetails');
    if (manualDetails) {
        manualDetails.open = !connected;
    }
    syncOnboardingSectionVisibility();
}
function syncObModeVisibility(mode, { animate = false } = {}) {
    const prevMode = obCurrentMode || 'ws-reverse';
    obCurrentMode = mode || 'ws-reverse';
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(['ws-reverse', 'ws-forward', 'hybrid'], prevMode, obCurrentMode)
        : { dir: 1, span: 1, changed: prevMode !== obCurrentMode };
    document.querySelectorAll('#obModeTabs [data-ob-mode]').forEach((btn) => {
        const active = btn.dataset.obMode === obCurrentMode;
        btn.classList.toggle('active', active);
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
    });
    document.getElementById('obModeTabs')?.__lgSeg?.sync();
    const revBox = document.getElementById('obReverseBox');
    const fwdBox = document.getElementById('obForwardBox');
    const httpBox = document.getElementById('obHttpBox');
    const boxes = [revBox, fwdBox, httpBox].filter(Boolean);
    const prevVisible = boxes.filter((b) => !b.hidden);
    const applyDom = () => {
        if (revBox)
            revBox.hidden = obCurrentMode !== 'ws-reverse';
        if (fwdBox)
            fwdBox.hidden = obCurrentMode === 'ws-reverse';
        if (httpBox)
            httpBox.hidden = obCurrentMode !== 'hybrid';
        const copyOqqBtn = document.getElementById('obCopyOpenqqJsonBtn');
        if (copyOqqBtn)
            copyOqqBtn.hidden = !(obCurrentMode === 'ws-reverse' && String(obCurrentPresetId).startsWith('openqq'));
        updateObReverseUrlPreview();
    };
    if (animate && motion.changed && typeof window.transitionSubTabPanels === 'function') {
        window.transitionSubTabPanels({
            prevEls: prevVisible,
            nextEls: () => boxes.filter((b) => !b.hidden),
            dir: motion.dir,
            span: motion.span,
            hostCard: document.getElementById('section-onboarding-step2'),
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
}
function updateObReverseUrlPreview() {
    const rawPath = (document.getElementById('obReversePath').value || '/onebot/v11/ws').trim();
    const normPath = (rawPath.startsWith('/') ? rawPath : '/' + rawPath).replace(/\/+$/, '') || '/onebot/v11/ws';
    document.getElementById('obReverseUrlText').textContent =
        `ws://127.0.0.1:${obBridgePort}${normPath}`;
}
function renderObGuide(preset, { animate = false } = {}) {
    if (!preset)
        return;
    document.getElementById('obGuideTitle').textContent = `📖 ${preset.title} · 配置步骤`;
    const ol = document.getElementById('obGuideSteps');
    ol.replaceChildren();
    const revUrl = document.getElementById('obReverseUrlText').textContent;
    for (const step of preset.steps || []) {
        const li = document.createElement('li');
        li.textContent = String(step)
            .replaceAll('ws://127.0.0.1:3100/onebot/v11/ws', revUrl)
            .replaceAll('ws://127.0.0.1:3120/onebot/v11/ws', revUrl)
            .replaceAll('Port 设为 3100', `Port 设为 ${obBridgePort}`);
        ol.appendChild(li);
    }
    if (animate && typeof window.staggerRevealCards === 'function') {
        if (typeof window.animateSubPanel === 'function')
            window.animateSubPanel(document.getElementById('obGuideBox'));
        window.staggerRevealCards(ol.querySelectorAll('li'), {
            baseDelay: 25,
            stepMs: 36,
            sortVisual: false,
        });
    }
}
function renderObPresets() {
    const grid = document.getElementById('obPresetGrid');
    if (!grid)
        return;
    grid.replaceChildren();
    const visiblePresets = obPresetsCache.filter((p) => p && !p.hiddenInOnebotOnboarding && p.id !== 'wechat-4x-local');
    if (!visiblePresets.some((p) => p.id === obCurrentPresetId) && visiblePresets[0]) {
        obCurrentPresetId = visiblePresets[0].id;
    }
    for (const p of visiblePresets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ob-preset-card' + (p.id === obCurrentPresetId ? ' active' : '');
        btn.innerHTML = `<div class="ob-preset-head"><span class="ob-preset-fw">${esc(p.title)}</span><span class="ob-preset-badge">${esc(p.badge || p.mode)}</span></div><div class="ob-preset-desc">${esc(p.summary || '')}</div>`;
        btn.addEventListener('click', () => {
            obCurrentPresetId = p.id;
            document.getElementById('obWsUrl').value = p.wsUrl || 'ws://127.0.0.1:3001';
            document.getElementById('obHttpUrl').value = p.httpUrl || '';
            document.getElementById('obReversePath').value = p.reversePath || '/onebot/v11/ws';
            syncObModeVisibility(p.mode, { animate: true });
            renderObPresets();
            renderObGuide(p, { animate: true });
        });
        grid.appendChild(btn);
    }
    const active = visiblePresets.find((x) => x.id === obCurrentPresetId) || visiblePresets[0];
    if (active)
        renderObGuide(active);
}
