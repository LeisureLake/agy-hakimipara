document.querySelectorAll('[data-view]').forEach((button) => {
    button.__catViewBound = true;
    button.addEventListener('click', (ev) => {
        const nav = document.getElementById('mainNav');
        if (nav?.__suppressNextClick && button.closest?.('#mainNav')) {
            ev.preventDefault?.();
            return;
        }
        setConsolePage(button.dataset.view, { focus: true, target: button.dataset.target });
    });
});
function decodeConsoleHashRoute(rawHash) {
    const trimmed = String(rawHash || '')
        .replace(/^#/, '')
        .trim();
    if (!trimmed)
        return '';
    try {
        return decodeURIComponent(trimmed).trim();
    }
    catch {
        return trimmed;
    }
}
window.addEventListener('hashchange', () => {
    const raw = decodeConsoleHashRoute(location.hash);
    if (!raw) {
        setConsolePage('overview', { updateHash: false });
        return;
    }
    if (raw.startsWith('ext:')) {
        const extId = raw.slice(4).trim();
        const isInstalled = Boolean(extId && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(extId));
        setConsolePage(isInstalled ? `ext:${extId}` : 'market', { updateHash: false });
        return;
    }
    const extAliases = window.__extCapsuleAliases;
    if (extAliases && Object.hasOwn(extAliases, raw)) {
        setConsolePage(raw, { updateHash: false });
        return;
    }
    if (Object.hasOwn(consolePages, raw) || Object.hasOwn(consolePageAliases, raw)) {
        setConsolePage(raw, { updateHash: false });
    }
});
document.querySelector('.skip-link').addEventListener('click', (event) => {
    event.preventDefault();
    document.getElementById('mainContent').focus();
    document.getElementById('mainContent').scrollIntoView({ block: 'start', behavior: 'instant' });
});
document.getElementById('refreshConsole').addEventListener('click', async function () {
    if (!(await uiConfirm('确定重启插件后台服务吗？\n白名单、角色卡与猫猫记忆均会完整保留。')))
        return;
    this.disabled = true;
    if (typeof showConsoleToast === 'function') {
        showConsoleToast('🔄 正在重启插件后台…');
    }
    try {
        let prevBootId = '';
        try {
            const r = await api('/api/restart?recycle=1', 'POST', {});
            prevBootId = String(r?.previousBootId || '');
        }
        catch {
            globalThis.noteFallback?.('router:fallback:api');
        }
        await new Promise((r) => setTimeout(r, 750));
        let restarted = false;
        for (let i = 0; i < 20; i += 1) {
            try {
                const [st, ver] = await Promise.all([
                    api('/api/status'),
                    prevBootId ? api('/api/system/version').catch(() => null) : Promise.resolve(null),
                ]);
                const rotated = !prevBootId || !ver?.bootId || (ver.bootId !== prevBootId && !ver.restarting);
                if (st?.ok !== false && rotated) {
                    restarted = true;
                    break;
                }
            }
            catch {
                globalThis.noteFallback?.('router:fallback:all');
            }
            await new Promise((r) => setTimeout(r, 700));
        }
        if (restarted) {
            if (typeof window.triggerPageCardCascade === 'function') {
                window.triggerPageCardCascade(currentConsolePage);
            }
            const tasks = [
                refresh(),
                refreshSessions(),
                refreshV2Activity(),
                refreshDshModel(false),
                refreshOverviewCostMetric({ force: true }),
            ];
            if (currentConsolePage === 'persona') {
                tasks.push(refreshRoles({ force: true }));
                if (typeof refreshSharedMemory === 'function')
                    tasks.push(refreshSharedMemory({ fillForm: false }));
            }
            if (currentConsolePage === 'memory' && typeof refreshSqliteMemoryOverview === 'function') {
                tasks.push(refreshSqliteMemoryOverview());
            }
            if (currentConsolePage === 'sessions') {
                if (typeof loadOnboardingConfig === 'function')
                    tasks.push(loadOnboardingConfig());
                if (typeof fetchContactsQuietly === 'function')
                    tasks.push(fetchContactsQuietly({ manual: false }));
            }
            if (currentConsolePage === 'bilibili' && typeof refreshBiliAdmin === 'function')
                tasks.push(refreshBiliAdmin({ verify: true, fillForm: false }));
            if (currentConsolePage === 'douyin' && typeof refreshDouyinAdmin === 'function')
                tasks.push(refreshDouyinAdmin({ fillForm: false }));
            if (currentConsolePage === 'live' && typeof refreshLiveStatus === 'function')
                tasks.push(refreshLiveStatus());
            if (typeof loadQzoneStatus === 'function')
                tasks.push(loadQzoneStatus({ fillForm: true }));
            await Promise.allSettled(tasks);
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('✅ 插件已重启完成');
            }
        }
        else if (typeof showConsoleToast === 'function') {
            showConsoleToast('⚠️ 重启指令已发送，后台仍在启动中，请稍候片刻');
        }
    }
    finally {
        this.disabled = false;
    }
});
// Attach real accessible names to the original form controls, including paired min/max inputs.
document.querySelectorAll('input,select,textarea').forEach((input) => {
    if (input.labels?.length || input.hasAttribute('aria-label'))
        return;
    let label = input.previousElementSibling;
    while (label && label.tagName !== 'LABEL')
        label = label.previousElementSibling;
    if (label) {
        const siblings = [];
        let next = label.nextElementSibling;
        while (next && next.tagName !== 'LABEL') {
            if (next.matches('input,select,textarea'))
                siblings.push(next);
            next = next.nextElementSibling;
        }
        input.setAttribute('aria-label', label.textContent.trim() +
            (siblings.length > 1 ? (siblings.indexOf(input) === 0 ? '（下限）' : '（上限）') : ''));
    }
    else {
        const names = {
            consoleTokenInput: '新的控制台访问令牌',
            tsKind: '测试消息目标类型',
            slangLimitCand: '候选词显示数量',
            slangLimitConfirmed: '已确认词显示数量',
            slangLimitRejected: '已拒绝词显示数量',
            dshModelSelect: '模型选择',
            dshEffortSelect: '思考强度',
            liveSessionFilter: '实时围观会话筛选',
            liveInjectSelect: '插话目标会话选择',
            liveInjectKey: '插话目标会话 key',
            liveInjectText: '管理员插话指令',
        };
        input.setAttribute('aria-label', names[input.id] ||
            input.placeholder ||
            input.closest('section')?.querySelector('h2')?.textContent ||
            '设置');
    }
});
const primaryActions = [
    'roleSet',
    'roleCreate',
    'v2ConfigSave',
    'v2ConfigSaveTop',
    'secSave',
    'consoleTokenSave',
    'tsSend',
    'slangAdd',
    'slangConfigSave',
    'slangModalDirectConfirm',
    'liveInjectSend',
];
primaryActions.forEach((id) => document.getElementById(id)?.classList.add('primary'));
document
    .querySelectorAll('.meta[id$="Msg"], .meta[id$="Msg2"]')
    .forEach((el) => el.setAttribute('role', 'status'));
document.getElementById('section-activity').querySelector('h2').dataset.note =
    '每 3 秒自动同步';
const CON_SEARCH_SYNONYMS = [
    ['表情', '贴图 sticker emoji 斗图'],
    ['颜文字', 'kaomoji 表情符号'],
    ['静默', '静音 闭嘴 暂停 勿扰 silent'],
    ['微信', 'wechat wx 并发通道'],
    ['b站', 'bilibili 哔哩哔哩 b站视频'],
    ['抖音', 'douyin 短视频 刷抖音'],
    ['网易云', 'ncm 音乐 听歌 歌单'],
    ['语音', 'tts asr sensevoice 声音 说话'],
    ['生图', '画图 codex imagegen 绘图 形象'],
    ['冒泡', '主动 插话 暖场 proactive'],
    ['黑话', 'slang 梗 词库'],
    ['白名单', '群聊 准入 好友 会话'],
    ['模型', '思考 effort gemini claude'],
    ['开发者', '调试 webhook 令牌 token 测试发送 dev'],
];
function buildSearchSynonyms(text) {
    const low = String(text || '').toLowerCase();
    if (!low)
        return '';
    const extra = [];
    for (const [k, syn] of CON_SEARCH_SYNONYMS) {
        if (low.includes(k))
            extra.push(syn);
    }
    return extra.join(' ');
}
function isDevModeActive() {
    return document.documentElement?.dataset?.devMode === '1';
}
window.setConsoleDevMode = function setConsoleDevMode(enabled, opts = {}) {
    const on = Boolean(enabled);
    try {
        localStorage.setItem('hakimi_dev_mode', on ? '1' : '0');
    }
    catch {
        globalThis.noteFallback?.('router:fallback:setConsoleDevMode.setItem');
    }
    if (document.documentElement)
        document.documentElement.dataset.devMode = on ? '1' : '0';
    const toggleEl = document.getElementById('devModeToggle');
    if (toggleEl && toggleEl.checked !== on) {
        toggleEl.checked = on;
        toggleEl.setAttribute('aria-checked', String(on));
        window.__lgToggleEngine?.syncInput?.(toggleEl);
    }
    if (!on && typeof currentConsolePage === 'string') {
        if (currentConsolePage === 'social-v2' &&
            typeof currentV2MainTab === 'string' &&
            currentV2MainTab === 'advanced' &&
            typeof setV2MainTab === 'function') {
            setV2MainTab('wake', { animate: false });
        }
        const jumpMap = {
            access: ['accessJumpNav', 'section-remote-task'],
            operations: ['opsJumpNav', 'section-doctor'],
            sessions: ['sessionsJumpNav', 'section-sessions'],
        };
        const jumpEntry = jumpMap[currentConsolePage];
        if (jumpEntry) {
            const jumpNav = document.getElementById(jumpEntry[0]);
            const activeBtn = jumpNav?.querySelector('.v2-main-tab.is-active');
            if (activeBtn && activeBtn.dataset?.devOnly === '1') {
                if (typeof window.revealSectionInSubTabs === 'function')
                    window.revealSectionInSubTabs(currentConsolePage, jumpEntry[1]);
            }
            jumpNav?.__lgSeg?.sync?.({ immediate: true });
        }
    }
    else if (on && typeof currentConsolePage === 'string') {
        const jumpId = currentConsolePage === 'access'
            ? 'accessJumpNav'
            : currentConsolePage === 'operations'
                ? 'opsJumpNav'
                : currentConsolePage === 'sessions'
                    ? 'sessionsJumpNav'
                    : '';
        if (jumpId)
            document.getElementById(jumpId)?.__lgSeg?.sync?.({ immediate: true });
    }
    if (typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2') {
        document.getElementById('v2MainTabs')?.__lgSeg?.sync?.({ immediate: true });
    }
    if (!opts.silent && typeof showConsoleToast === 'function') {
        showConsoleToast(on ? '🔧 已开启开发者模式（已显示底层调试与参数）' : '已关闭开发者模式');
    }
    return on;
};
(function initConsoleDevMode() {
    let saved = false;
    try {
        saved = localStorage.getItem('hakimi_dev_mode') === '1';
    }
    catch {
        globalThis.noteFallback?.('router:lookup:initConsoleDevMode.getItem');
    }
    if (document.documentElement)
        document.documentElement.dataset.devMode = saved ? '1' : '0';
    const toggleEl = document.getElementById('devModeToggle');
    if (toggleEl) {
        toggleEl.checked = saved;
        toggleEl.setAttribute('aria-checked', String(saved));
        toggleEl.addEventListener('change', function () {
            window.setConsoleDevMode(this.checked);
        });
    }
})();
// Keyboard support for the existing editor dialog without replacing its save flow.
let modalPreviousFocus;
const slangOverlay = document.getElementById('slangModalOverlay');
new MutationObserver(() => {
    if (slangOverlay.classList.contains('open')) {
        modalPreviousFocus = document.activeElement;
        document.getElementById('slangModalMeaning').focus();
    }
    else
        modalPreviousFocus?.focus();
}).observe(slangOverlay, { attributes: true, attributeFilter: ['class'] });
slangOverlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        event.preventDefault();
        closeSlangModal();
    }
    if (event.key === 'Tab') {
        const controls = Array.from(slangOverlay.querySelectorAll('button,input,textarea,select')).filter((el) => !el.disabled && el.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        }
        else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }
});
const tokenToggle = document.createElement('button');
tokenToggle.id = 'consoleTokenToggle';
tokenToggle.className = 'small';
tokenToggle.textContent = '显示令牌';
tokenToggle.type = 'button';
tokenToggle.setAttribute('aria-pressed', 'false');
tokenToggle.addEventListener('click', () => {
    const input = document.getElementById('consoleTokenInput');
    const visible = input.type === 'password';
    input.type = visible ? 'text' : 'password';
    tokenToggle.textContent = visible ? '隐藏令牌' : '显示令牌';
    tokenToggle.setAttribute('aria-pressed', String(visible));
});
document.addEventListener('click', async (event) => {
    const triggerBtn = event.target?.closest?.('[data-trigger-click]');
    if (triggerBtn) {
        const target = document.getElementById(triggerBtn.dataset.triggerClick || '');
        if (target)
            target.click();
        return;
    }
    const btn = event.target?.closest?.('button.console-log-copy[data-copy-pre]');
    if (!btn)
        return;
    const targetId = btn.dataset.copyPre || '';
    const pre = targetId ? document.getElementById(targetId) : null;
    const text = (pre?.textContent || '').trim();
    if (!text)
        return;
    let copied = false;
    if (typeof copyTextWithFallback === 'function') {
        copied = await copyTextWithFallback(text);
    }
    else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
        catch {
            globalThis.noteFallback?.('router:write:writeText');
        }
    }
    if (copied) {
        const prev = btn.textContent;
        btn.textContent = '已复制';
        if (typeof showConsoleToast === 'function')
            showConsoleToast('✅ 已复制日志内容');
        setTimeout(() => {
            if (btn.textContent === '已复制')
                btn.textContent = prev || '复制';
        }, 1500);
    }
    else if (typeof showConsoleToast === 'function') {
        showConsoleToast('⚠️ 复制失败，请手动选中复制');
    }
});
document.getElementById('consoleTokenInput').after(tokenToggle);
if (typeof window !== 'undefined' && window.HakimiViews && typeof window.HakimiViews.register === 'function') {
    window.HakimiViews.register('router', {
        loadedAt: Date.now(),
    }, { allowOverride: true });
}
