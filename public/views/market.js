// ── 独立一级「插件商店」页面、本地插件安装与 GitHub MOD 仓库发布台控制器 (public/views/market.js) ─────
var marketViewState;
function getMarketView() {
    return (marketViewState ??= {
        request: null,
        query: '',
        sort: 'default',
        composing: false,
        module: '',
        saves: Promise.resolve(),
    });
}
var marketState;
var marketTab;
var marketLoadError;
var marketBusy;
var marketHighlightPluginId;
var MARKET_TAB_ORDER;
var HIDDEN_PLUGINS_STORAGE_KEY;
var extGuideCache;
var extPanelHtmlCache;
var __extPanelEntries;
var __extPanelMsgBound;
var __lastExtensionsPayload;
var MARKET_FALLBACK_MODULES;
var MKT_ICO;
var modPublishState;
function ensureMarketVarsInit() {
    if (marketState === undefined)
        marketState = null;
    if (!marketTab)
        marketTab = 'browse';
    if (marketLoadError === undefined)
        marketLoadError = '';
    if (marketBusy === undefined)
        marketBusy = false;
    if (marketHighlightPluginId === undefined)
        marketHighlightPluginId = '';
    if (!Array.isArray(MARKET_TAB_ORDER))
        MARKET_TAB_ORDER = ['browse', 'installed', 'source'];
    if (!HIDDEN_PLUGINS_STORAGE_KEY)
        HIDDEN_PLUGINS_STORAGE_KEY = 'agy-hakimipara-hidden-plugins';
    if (!(extGuideCache instanceof Map))
        extGuideCache = new Map();
    if (!(extPanelHtmlCache instanceof Map))
        extPanelHtmlCache = new Map();
    if (!Array.isArray(__extPanelEntries))
        __extPanelEntries = [];
    if (__extPanelMsgBound === undefined)
        __extPanelMsgBound = false;
    if (__lastExtensionsPayload === undefined)
        __lastExtensionsPayload = null;
    if (!modPublishState || typeof modPublishState !== 'object') {
        modPublishState = { currentId: '', lastInspected: null, busy: false };
    }
    if (!(window.__installedExtensionsMap instanceof Map))
        window.__installedExtensionsMap = new Map();
    if (!window.__extSchedulerState)
        window.__extSchedulerState = { enabled: false, allowedExtensions: [], maxAllowed: 8 };
    if (!window.__extCapsuleAliases || typeof window.__extCapsuleAliases !== 'object') {
        window.__extCapsuleAliases = Object.create(null);
    }
    if (!Array.isArray(MARKET_FALLBACK_MODULES)) {
        MARKET_FALLBACK_MODULES = [
            {
                id: 'daily',
                label: '日常工作台',
                description: '运行总览、实时围观、猫猫形象、长期记忆及日常效率类插件胶囊',
            },
            { id: 'behavior', label: '聊天行为', description: '发言模式、黑话词库、接梗互动与聊天节奏类插件胶囊' },
            {
                id: 'channels',
                label: '接入与频道',
                description: '机器人接入、群聊白名单、多平台频道与外部订阅桥接类插件胶囊',
            },
            {
                id: 'ops',
                label: '管理与运维',
                description: '令牌与花费、访问与安全、巡检备份、诊断工具及未归类插件胶囊',
            },
        ];
    }
    if (!MKT_ICO) {
        MKT_ICO = Object.freeze({
            download: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>',
            upload: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16"/></svg>',
            send: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
            package: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="M12 12v9"/><path d="m4 7.5 8 4.5 8-4.5"/></svg>',
            upgrade: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 11.5 3.5-3.5 3.5 3.5M12 8v8"/></svg>',
            refresh: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
            sliders: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></svg>',
            compass: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/></svg>',
            globe: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/></svg>',
            puzzle: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 14v6M14 17h6"/></svg>',
            shield: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.8-3.4 8-8 9-4.6-1-8-4.2-8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
            warn: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/></svg>',
            terminal: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l5.5-5L4 7"/><path d="M12.5 19H20"/></svg>',
            bolt: '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg>',
        });
    }
}
ensureMarketVarsInit();
function isPublishablePluginItem(ext) {
    const id = String(ext?.id || '')
        .trim()
        .toLowerCase();
    if (!id || id.startsWith('test-') || id.startsWith('_') || id.startsWith('.'))
        return false;
    return !ext?.placeholder;
}
function cssAttrEsc(val) {
    const str = String(val ?? '');
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function')
        return CSS.escape(str);
    return str.replace(/["\\]/g, '\\$&');
}
function resolveMarketPluginVisualIcon(ext, fallbackKey = 'puzzle') {
    ensureMarketVarsInit();
    const logic = globalThis.SidebarNavLogic;
    if (logic &&
        typeof logic.resolvePluginIconKey === 'function' &&
        typeof logic.renderPluginIconSvg === 'function') {
        const key = logic.resolvePluginIconKey(ext);
        return {
            key,
            svg: logic.renderPluginIconSvg(key, 'lg-sf-ico'),
        };
    }
    const fb = MKT_ICO[fallbackKey] ? fallbackKey : 'puzzle';
    return { key: fb, svg: MKT_ICO[fb] };
}
function patchMarketHtml(el, nextHtml) {
    if (!el)
        return false;
    if (typeof window.patchHtmlIfChanged === 'function' && el.childNodes) {
        return window.patchHtmlIfChanged(el, nextHtml);
    }
    const html = String(nextHtml ?? '');
    if (el.__mktHtmlSig === html && el.innerHTML !== '')
        return false;
    el.__mktHtmlSig = html;
    el.innerHTML = html;
    return true;
}
function renderMarketEmptyState({ icon = 'tray', title = '暂无插件', hint = '', compact = true } = {}) {
    if (typeof window.renderAppleEmptyState === 'function') {
        return window.renderAppleEmptyState({ icon, title, hint, compact });
    }
    const t = esc(title);
    const h = hint ? `<span class="apple-empty-hint">${esc(hint)}</span>` : '';
    return `<div class="apple-empty-state${compact ? ' is-compact' : ''}" role="status"><div class="apple-empty-copy"><span class="apple-empty-title">${t}</span>${h}</div></div>`;
}
function upgradeMarketDynamicControls(rootEl) {
    if (!rootEl)
        return;
    if (typeof window.scanAuroraSelects === 'function') {
        window.scanAuroraSelects(rootEl);
    }
    else if (typeof window.upgradeAuroraSelect === 'function' && typeof rootEl.querySelectorAll === 'function') {
        for (const sel of Array.from(rootEl.querySelectorAll('select'))) {
            window.upgradeAuroraSelect(sel);
        }
    }
    if (typeof window.__lgMonochromeIcons?.normalizeSubtree === 'function') {
        window.__lgMonochromeIcons.normalizeSubtree(rootEl);
    }
}
function normalizeMarketTabKey(tab) {
    ensureMarketVarsInit();
    const raw = String(tab || '').trim();
    if (raw === 'all' || raw === 'current')
        return 'browse';
    return MARKET_TAB_ORDER.includes(raw) ? raw : 'browse';
}
function getMarketTabButtons(track) {
    const root = track || document.getElementById('marketMainTabs');
    if (!root || typeof root.querySelectorAll !== 'function')
        return [];
    return Array.from(root.querySelectorAll('.v2-main-tab')).filter((btn) => Boolean(btn?.dataset?.marketTab || btn?.getAttribute?.('data-market-tab')));
}
function closestDatasetEl(startEl, stopEl, propName) {
    let cur = startEl;
    while (cur && cur !== stopEl) {
        if (cur.dataset && Object.hasOwn(cur.dataset, propName))
            return cur;
        cur = cur.parentElement || null;
    }
    return null;
}
function ensureMarketTabsMounted() {
    const track = document.getElementById('marketMainTabs');
    if (!track || track.__lgSeg || typeof window.mountLiquidSegmented !== 'function')
        return track;
    window.mountLiquidSegmented(track, {
        itemSelector: '.v2-main-tab',
        activeClass: 'is-active',
        onPick: (btn) => {
            const nextKey = btn?.dataset?.marketTab || btn?.getAttribute?.('data-market-tab') || 'browse';
            setMarketTab(nextKey, { animate: true });
        },
    });
    return track;
}
function readHiddenPluginIds() {
    try {
        const raw = typeof safeStorageGet === 'function'
            ? safeStorageGet(HIDDEN_PLUGINS_STORAGE_KEY)
            : window.localStorage.getItem(HIDDEN_PLUGINS_STORAGE_KEY);
        if (!raw)
            return new Set();
        const parsed = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : []);
    }
    catch {
        return new Set();
    }
}
function writeHiddenPluginIds(setObj) {
    const arr = [...(setObj instanceof Set ? setObj : new Set())].filter(Boolean);
    const val = JSON.stringify(arr);
    try {
        if (typeof safeStorageSet === 'function')
            safeStorageSet(HIDDEN_PLUGINS_STORAGE_KEY, val);
        else
            window.localStorage.setItem(HIDDEN_PLUGINS_STORAGE_KEY, val);
    }
    catch {
        globalThis.noteFallback?.('market:fallback:writeHiddenPluginIds.safeStorageSet');
    }
}
window.readHiddenPluginIds = readHiddenPluginIds;
window.__getExtensionMarketList = function __getExtensionMarketList() {
    ensureMarketVarsInit();
    return Array.isArray(marketState?.list) ? marketState.list : [];
};
window.setPluginCapsuleHidden = function setPluginCapsuleHidden(extId, hidden, opts) {
    const clean = String(extId || '').trim();
    if (!clean)
        return false;
    const set = readHiddenPluginIds();
    if (hidden)
        set.add(clean);
    else
        set.delete(clean);
    writeHiddenPluginIds(set);
    if (!opts || !opts.skipRemoteSync) {
        window.__catSidebarPrefs?.scheduleSync?.(120);
    }
    if (__lastExtensionsPayload && typeof renderExtensionsTable === 'function') {
        renderExtensionsTable(__lastExtensionsPayload);
    }
    else {
        window.syncInstalledExtensionsData?.(__lastExtensionsPayload || { extensions: [...window.__installedExtensionsMap.values()] });
    }
    if (typeof currentConsolePage === 'string' && currentConsolePage === `ext:${clean}`) {
        window.renderExtensionCapsulePage?.(clean);
    }
    if ((!opts || !opts.silent) && typeof showConsoleToast === 'function') {
        showConsoleToast(hidden ? `已将「${clean}」移入侧边栏「已隐藏插件」` : `已恢复显示「${clean}」侧边栏胶囊`);
    }
    return Boolean(hidden);
};
const EXT_SCHED_API = '/api/extensions/scheduler';
const getExtSched = () => window.__extSchedulerState || { enabled: false, allowedExtensions: [], maxAllowed: 8 };
function setExtSched(s) {
    if (!s || typeof s !== 'object')
        return;
    window.__extSchedulerState = {
        enabled: s.enabled === true,
        allowedExtensions: Array.isArray(s.allowedExtensions) ? [...s.allowedExtensions] : [],
        maxAllowed: Number(s.maxAllowed) || 8,
    };
    getMarketView().schedulerLoaded = true;
}
function loadExtSched(cb) {
    const view = getMarketView();
    if (view.schedulerLoaded || typeof api !== 'function')
        return;
    view.schedulerLoading ??= Promise.resolve()
        .then(() => api(EXT_SCHED_API))
        .then((r) => {
        // A save or a newer extensions payload may have populated the state during GET.
        if (view.schedulerLoaded || !r?.ok || !r.scheduler)
            return false;
        setExtSched(r.scheduler);
        return true;
    })
        .catch(() => false)
        .finally(() => {
        view.schedulerLoading = null;
    });
    return view.schedulerLoading.then((ok) => {
        if (ok && typeof cb === 'function')
            cb();
    });
}
async function saveExtSched(el, body, ok, msg, err) {
    el.disabled = true;
    const run = async () => {
        try {
            const r = await api(EXT_SCHED_API, 'POST', body);
            if (!r?.ok) {
                err?.();
                return uiAlert(r?.error || '操作失败');
            }
            setExtSched(r.scheduler);
            ok();
            showConsoleToast(msg);
        }
        catch (e) {
            err?.();
            return uiAlert(e?.message || '操作失败');
        }
        finally {
            el.disabled = false;
        }
    };
    const task = getMarketView().saves.then(run, run);
    getMarketView().saves = task.catch(() => globalThis.noteFallback?.('market:cleanup:advanceSaveQueue'));
    return task;
}
window.syncInstalledExtensionsData = function syncInstalledExtensionsData(data) {
    setExtSched(data?.scheduler);
    if (data && Array.isArray(data.extensions)) {
        __lastExtensionsPayload = data;
    }
    const list = Array.isArray(data?.extensions) ? data.extensions : [...window.__installedExtensionsMap.values()];
    const map = new Map();
    const aliases = Object.create(null);
    const reservedPages = typeof consolePages === 'object' && consolePages ? consolePages : {};
    const reservedAliases = typeof consolePageAliases === 'object' && consolePageAliases ? consolePageAliases : {};
    for (const ext of list) {
        if (!ext || !ext.id)
            continue;
        map.set(ext.id, ext);
        const capId = String(ext.capsuleId || '').trim();
        if (capId && !Object.hasOwn(reservedPages, capId) && !Object.hasOwn(reservedAliases, capId)) {
            aliases[capId] = `ext:${ext.id}`;
        }
    }
    window.__installedExtensionsMap = map;
    window.__extCapsuleAliases = aliases;
    if (typeof window.syncSidebarPluginCapsules === 'function') {
        window.syncSidebarPluginCapsules(list, readHiddenPluginIds());
    }
    if (typeof currentConsolePage === 'string' && currentConsolePage.startsWith('ext:')) {
        const viewingId = currentConsolePage.slice(4);
        if (map.has(viewingId)) {
            window.renderExtensionCapsulePage?.(viewingId);
        }
        else if (typeof setConsolePage === 'function') {
            setConsolePage('overview');
        }
    }
};
function marketSourceText(info) {
    if (!info)
        return '读取中';
    if (info.fallbackUsed || info.origin === 'local' || info.sourceMode === 'local') {
        return info.fallbackUsed ? '本地内置源（自动兜底）' : '本地内置源';
    }
    if (info.sourceMode === 'gitee')
        return 'Gitee 镜像源';
    if (info.sourceMode === 'custom')
        return '自定义索引源';
    return 'GitHub 官方商店源';
}
function updateSidebarMarketBadge() {
    const badge = document.getElementById('marketBadgeCount');
    const updateAllBtn = document.getElementById('marketUpdateAllBtn');
    if (!marketState) {
        if (badge)
            badge.hidden = true;
        if (updateAllBtn)
            updateAllBtn.hidden = true;
        return;
    }
    const updatesTotal = Number(marketState.updatesCount) || 0;
    const installedCount = (Array.isArray(marketState.list) ? marketState.list : []).filter((x) => x.installed).length;
    if (badge) {
        if (updatesTotal > 0) {
            badge.textContent = `${updatesTotal} 更新`;
            badge.classList.add('is-update');
            badge.hidden = false;
        }
        else if (installedCount > 0) {
            badge.textContent = `${installedCount}`;
            badge.classList.remove('is-update');
            badge.hidden = false;
        }
        else {
            badge.hidden = true;
        }
    }
    if (updateAllBtn) {
        updateAllBtn.hidden = updatesTotal === 0;
        updateAllBtn.innerHTML = `${MKT_ICO.upgrade}一键更新 (${updatesTotal})`;
    }
}
function renderMarketPage() {
    const body = document.getElementById('marketBody');
    const pill = document.getElementById('marketSourcePill');
    const revokedEl = document.getElementById('marketRevokedBanner');
    const track = ensureMarketTabsMounted();
    const source = marketState?.sourceInfo;
    if (pill && source) {
        const stale = source.stale === true;
        pill.textContent = marketSourceText(source) + (stale ? ' · 缓存已过期' : '');
        const hint = source.refreshing && !marketLoadError ? '已请求后台更新。' : '';
        pill.title = stale ? `${hint}点「刷新索引」重新获取列表。` : '';
    }
    if (!body)
        return;
    marketTab = normalizeMarketTabKey(marketTab);
    if (revokedEl) {
        const rev = Array.isArray(marketState?.revoked) ? marketState.revoked : [];
        if (rev.length > 0) {
            revokedEl.hidden = false;
            revokedEl.innerHTML = `${MKT_ICO.warn}<b>检测到已安装插件存在安全撤回公告：</b>${rev.map((r) => `${esc(r.name || r.id)} v${esc(r.version)}（${esc(r.reason)}）`).join('；')}，建议立即卸载。`;
        }
        else {
            revokedEl.hidden = true;
            revokedEl.textContent = '';
        }
    }
    for (const btn of getMarketTabButtons(track)) {
        const key = btn.dataset?.marketTab || btn.getAttribute?.('data-market-tab') || '';
        const active = key === marketTab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
    }
    track?.__lgSeg?.sync?.({ immediate: true });
    const sc = ensureMarketBodyScaffold(body);
    renderMarketPanelsContent(sc);
    for (const el of [sc.panelBrowse, sc.panelInstalled, sc.panelSource]) {
        el.hidden = el.dataset?.marketPanel !== marketTab;
    }
    if (marketHighlightPluginId && typeof body.querySelector === 'function') {
        const targetCard = body.querySelector(`[data-mkt-card-id="${cssAttrEsc(marketHighlightPluginId)}"]`);
        if (targetCard && targetCard.scrollIntoView) {
            targetCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
    }
}
function setMarketTab(targetTab, { animate = true, keepHighlight = false } = {}) {
    const nextTab = normalizeMarketTabKey(targetTab);
    const prevTab = normalizeMarketTabKey(marketTab);
    const body = document.getElementById('marketBody');
    const sc = body ? ensureMarketBodyScaffold(body) : null;
    const track = ensureMarketTabsMounted();
    if (!keepHighlight)
        marketHighlightPluginId = '';
    marketTab = nextTab;
    window.HakimiStore?.set('market.tab', nextTab);
    for (const btn of getMarketTabButtons(track)) {
        const key = btn.dataset?.marketTab || btn.getAttribute?.('data-market-tab') || '';
        const active = key === nextTab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
    }
    const fromIdx = MARKET_TAB_ORDER.indexOf(prevTab);
    const toIdx = MARKET_TAB_ORDER.indexOf(nextTab);
    const motion = {
        dir: toIdx >= fromIdx ? 1 : -1,
        span: Math.max(1, Math.abs(toIdx - fromIdx)),
        changed: prevTab !== nextTab,
    };
    const marketSec = document.getElementById('section-market');
    const onMarketPage = (typeof currentConsolePage === 'string' && currentConsolePage === 'market') ||
        Boolean(marketSec && !marketSec.hidden);
    const canAnimate = Boolean(animate && motion.changed && onMarketPage && sc);
    if (!motion.changed && sc) {
        const curPanel = [sc.panelBrowse, sc.panelInstalled, sc.panelSource].find((el) => el.dataset?.marketPanel === nextTab);
        if (curPanel && !curPanel.hidden) {
            renderMarketPanelsContent(sc);
            return;
        }
    }
    if (motion.changed || !track?.__lgSeg) {
        track?.__lgSeg?.sync?.({ immediate: !canAnimate });
    }
    if (!sc)
        return;
    renderMarketPanelsContent(sc);
    const panels = [sc.panelBrowse, sc.panelInstalled, sc.panelSource];
    const prevEls = panels.filter((el) => el.dataset?.marketPanel === prevTab);
    const nextEls = panels.filter((el) => el.dataset?.marketPanel === nextTab);
    const applyVisibility = () => {
        for (const el of panels) {
            el.hidden = el.dataset?.marketPanel !== nextTab;
        }
    };
    if (canAnimate && typeof window.transitionSubTabPanels === 'function') {
        window.transitionSubTabPanels({
            prevEls,
            nextEls,
            dir: motion.dir,
            span: motion.span,
            hostCard: marketSec,
            animate: true,
            applyVisibility,
        });
    }
    else {
        applyVisibility();
    }
}
function syncMarketSectionHeading() {
    const h2 = document.getElementById('marketSectionTitle');
    if (!h2)
        return;
    if (marketTab === 'installed')
        h2.textContent = '更新与已安装';
    else if (marketTab === 'source')
        h2.textContent = '源与开发';
    else if (getMarketView().module === '__zero_token__')
        h2.textContent = '0-Token 省流';
    else
        h2.textContent = '探索';
}
function buildExtensionSettingsHtml(ext, { idPrefix = 'ext_cfg_' } = {}) {
    const id = esc(ext.id);
    const settings = Array.isArray(ext.settings) ? ext.settings : [];
    const cfg = ext.config && typeof ext.config === 'object' ? ext.config : {};
    if (settings.length)
        return renderExtensionFields(settings, id, idPrefix, cfg, ext);
    const rawJsonText = JSON.stringify(cfg || {}, null, 2);
    return `<div class="ext-subpanel">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.sliders}自定义 JSON 配置</strong>
      <button type="button" class="small primary" data-ext-save-json="${id}">保存 JSON 配置</button>
    </div>
    <textarea rows="4" data-ext-json-input="${id}" spellcheck="false" class="ext-json-textarea">${esc(rawJsonText)}</textarea>
  </div>`;
}
function buildExtensionActionsHtml(ext) {
    const id = esc(ext.id);
    const actions = (Array.isArray(ext.actions) ? ext.actions : []).filter((a) => !a?.hidden);
    if (!actions.length)
        return '';
    return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.bolt}快捷调试动作</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      ${actions.map((a) => `<button type="button" class="small" data-ext-action="${id}" data-ext-action-id="${esc(a.id)}" title="${esc(a.description || a.id)}">${esc(a.label || a.id)}</button>`).join('')}
    </div>
  </div>`;
}
function buildExtensionCommandHtml(ext) {
    const id = esc(ext.id);
    const cmds = Array.isArray(ext.commands) ? ext.commands : [];
    if (!cmds.length)
        return '';
    return `<div class="ext-subpanel">
    <div class="ext-subpanel-head"><strong>${MKT_ICO.terminal}试跑斜杠命令</strong></div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <input type="text" data-ext-test-input="${id}" value="${esc(cmds[0])}" placeholder="输入测试指令，例如 ${esc(cmds[0])} 参数" style="flex:1;min-width:200px">
      <button type="button" class="small primary" data-ext-test-run="${id}">试跑</button>
    </div>
  </div>`;
}
function bindExtensionDetailControls(containerEl, { onAfterAction } = {}) {
    if (!containerEl)
        return;
    upgradeMarketDynamicControls(containerEl);
    containerEl.querySelectorAll('[data-ext-save-cfg]').forEach((btn) => btn.addEventListener('click', () => saveExtensionFields(btn, containerEl)));
    containerEl.querySelectorAll('[data-ext-save-json]').forEach((btn) => btn.addEventListener('click', () => saveExtensionJson(btn, containerEl)));
    bindExtensionCommands(containerEl, onAfterAction);
}
function bindExtensionCommands(containerEl, onAfterAction) {
    containerEl.querySelectorAll('[data-ext-action]').forEach((btn) => btn.addEventListener('click', () => executeExtensionAction(btn, containerEl, onAfterAction)));
    containerEl.querySelectorAll('[data-ext-test-run]').forEach((btn) => btn.addEventListener('click', () => testExtensionCommand(btn, containerEl)));
}
window.buildExtensionSettingsHtml = buildExtensionSettingsHtml;
window.buildExtensionActionsHtml = buildExtensionActionsHtml;
window.buildExtensionCommandHtml = buildExtensionCommandHtml;
window.bindExtensionDetailControls = bindExtensionDetailControls;
window.renderExtensionCapsulePage = function renderExtensionCapsulePage(extId, { forceGuide = false } = {}) {
    const pageEl = document.getElementById('extCapsulePage');
    if (!pageEl)
        return;
    const clean = String(extId || '').trim();
    const ext = window.__installedExtensionsMap.get(clean);
    if (!ext) {
        pageEl.innerHTML = `${renderMarketEmptyState({ icon: 'tray', title: `未找到插件「${clean}」`, hint: '该扩展可能已被卸载或移除', compact: true })}
      <div class="row u-mt-10"><button type="button" class="small primary" data-ext-cap-home="1">返回插件商店</button></div>`;
        pageEl.querySelector('[data-ext-cap-home]')?.addEventListener('click', () => setConsolePage?.('market'));
        return;
    }
    const id = esc(ext.id);
    const displayName = esc(ext.capsuleLabel || ext.name || ext.id);
    const hiddenNow = readHiddenPluginIds().has(ext.id);
    const statusPill = ext.loadFailed
        ? '<span class="pill r">加载失败</span>'
        : ext.enabled
            ? '<span class="pill g">已启用</span>'
            : '<span class="pill y">已停用</span>';
    const hasOnTick = Array.isArray(ext.hooks) && ext.hooks.includes('onTick');
    const ss = getExtSched(), inAllow = Boolean(ss.allowedExtensions?.includes(ext.id)), sa = Boolean(ss.enabled && inAllow);
    const schedLabel = sa ? '定时调度已授权' : inAllow ? '定时调度已入白名单（总开关关）' : '定时调度未授权';
    const schedPill = hasOnTick && !ext.loadFailed ? `<span class="pill ${sa ? 'g' : 'y'}">${schedLabel}</span>` : '';
    const schedToggleBtn = hasOnTick && !ext.loadFailed
        ? `<button type="button" class="small${inAllow ? '' : ' primary'}" data-ext-cap-sched="${id}" data-sched-next="${inAllow ? 0 : 1}">${inAllow ? '关闭' : '允许'}定时调度</button>`
        : '';
    const sourcePill = ext.source === 'market' ? '<span class="pill b">商店插件</span>' : '<span class="pill">本地扩展</span>';
    const hiddenPill = hiddenNow ? '<span class="pill y">已隐藏</span>' : '';
    const capsHtml = (Array.isArray(ext.capabilities) ? ext.capabilities : [])
        .map((c) => `<span class="pill">${esc(c)}</span>`)
        .join('');
    const toggleBtnCls = ext.enabled ? 'small' : 'small primary';
    const publishBtn = isPublishablePluginItem(ext)
        ? `<button type="button" class="small" data-ext-cap-publish="${id}" title="打包并提交该插件到 GitHub MOD 仓库">${MKT_ICO.send}提交 MOD</button>`
        : '';
    const uninstallControls = `<label class="apple-check-chip" title="勾选后卸载时一并清除已保存的扩展配置与启停记录"><input type="checkbox" data-ext-cap-purge="${id}"><span>清除配置</span></label>
    <button type="button" class="small is-subtle-danger" data-ext-cap-remove="${id}" data-ext-local="${ext.source === 'market' ? '0' : '1'}">卸载</button>`;
    const guideState = ext.hasSetupGuide ? extGuideCache.get(ext.id) : null;
    const renderCapsuleDetails = () => {
        const showGuide = ext.hasSetupGuide && ext.enabled && !ext.loadFailed;
        const guideHtml = showGuide
            ? `<div data-ext-guide-slot="${id}">${renderSetupGuideHtml(ext, guideState || { loading: true })}</div>`
            : '';
        const bodyControls = ext.loadFailed
            ? `<div class="lg-callout-banner is-warn u-mt-8">加载错误：${esc(ext.lastError || '未知错误')}</div>`
            : ext.enabled
                ? `<div class="ext-capsule-sections">
            ${guideHtml}
            ${buildExtensionSettingsHtml(ext, { idPrefix: 'ext_cap_cfg_' })}
            ${buildExtensionActionsHtml(ext)}
            ${buildExtensionCommandHtml(ext)}
            <div class="meta" data-ext-debug-out="${id}" style="white-space:pre-wrap;word-break:break-word"></div>
          </div>`
                : `<div class="u-mt-10">${renderMarketEmptyState({ icon: 'sparkle', title: '当前扩展处于停用状态', hint: '点击右上角「启用」按钮即可热加载并恢复功能', compact: true })}</div>`;
        const headIcon = resolveMarketPluginVisualIcon(ext, ext.source === 'local' ? 'terminal' : 'puzzle');
        pageEl.innerHTML = `
    <div class="ext-capsule-head">
      <div style="min-width:0;flex:1">
        <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap">
          <span class="ext-capsule-head-icon" data-ext-icon="${esc(headIcon.key)}" aria-hidden="true">${headIcon.svg}</span>
          <h2 class="u-m-0">${displayName}</h2>
          <code style="font-size:11.5px">${id}</code>
          <span class="meta">v${esc(ext.version || '1.0.0')}</span>
          <span class="pill b">${esc(ext.moduleLabel || '管理与运维')}</span>
          ${sourcePill}
          ${statusPill}
          ${schedPill}
          ${hiddenPill}
          ${capsHtml}
        </div>
        <div class="meta u-mt-6">${esc(ext.description || ext.fileName || '')}</div>
        <div class="meta u-mt-4">${ext.author ? `作者：${esc(ext.author)} · ` : ''}${ext.license ? `协议：${esc(ext.license)} · ` : ''}命中 ${Number(ext.hitCount) || 0} · 异常 ${Number(ext.errorCount) || 0}${ext.hookHealth?.runs ? ` · 钩子均耗 ${Number(ext.hookHealth.avgMs || 0)}ms (峰值 ${Number(ext.hookHealth.maxMs || 0)}ms)` : ''}</div>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
        <button type="button" class="small" data-ext-cap-market="1">返回插件商店</button>
        ${publishBtn}
        ${schedToggleBtn}
        <button type="button" class="small" data-ext-cap-hide="${id}" data-next-hidden="${hiddenNow ? '0' : '1'}">${hiddenNow ? '恢复胶囊' : '隐藏胶囊'}</button>
        ${uninstallControls}
        <button type="button" class="${toggleBtnCls}" data-ext-cap-toggle="${id}" data-ext-next="${ext.enabled ? '0' : '1'}" ${ext.loadFailed ? 'disabled' : ''}>${ext.enabled ? '停用' : '启用'}</button>
      </div>
    </div>
    ${bodyControls}`;
        bindExtensionCapsuleActions(pageEl, clean);
        bindExtensionDetailControls(pageEl, {
            onAfterAction: async () => {
                if (ext.hasSetupGuide)
                    await fetchExtensionSetupGuide(ext.id, { force: true });
            },
        });
        if (showGuide) {
            const guideSlot = pageEl.querySelector(`[data-ext-guide-slot="${cssAttrEsc(ext.id)}"]`);
            if (guideSlot)
                bindSetupGuideEvents(guideSlot);
            if (forceGuide || !guideState)
                void fetchExtensionSetupGuide(ext.id, { force: forceGuide });
        }
        if (hasOnTick && !ext.loadFailed)
            loadExtSched(() => {
                if (currentConsolePage === `ext:${clean}`)
                    window.renderExtensionCapsulePage?.(clean);
            });
    };
    renderCapsuleDetails();
};
function bindExtensionCapsuleActions(pageEl, clean) {
    pageEl.querySelector('[data-ext-cap-publish]')?.addEventListener('click', (ev) => {
        void openModPublishModal(ev.currentTarget.dataset.extCapPublish);
    });
    pageEl.querySelector('[data-ext-cap-hide]')?.addEventListener('click', (ev) => {
        const btn = ev.currentTarget;
        window.setPluginCapsuleHidden(btn.dataset.extCapHide, btn.dataset.nextHidden === '1');
    });
    pageEl.querySelector('[data-ext-cap-sched]')?.addEventListener('click', (ev) => {
        const b = ev.currentTarget, a = b.dataset.schedNext === '1';
        return saveExtSched(b, { id: b.dataset.extCapSched, allowed: a }, () => {
            if (typeof currentConsolePage === 'string' && currentConsolePage === `ext:${clean}`)
                window.renderExtensionCapsulePage?.(clean);
        }, `已${a ? '授权' : '取消'} ${clean} 定时调度`);
    });
    pageEl.querySelector('[data-ext-cap-toggle]')?.addEventListener('click', (ev) => toggleCapsule(ev, clean));
    pageEl.querySelector('[data-ext-cap-remove]')?.addEventListener('click', (ev) => removeCapsule(ev, pageEl));
    pageEl.querySelector('[data-ext-cap-market]')?.addEventListener('click', () => {
        setConsolePage?.('market', { focus: true });
    });
}
function renderExtensionSchedulerCard() {
    const s = getExtSched(), al = s.allowedExtensions || [], as = new Set(al), im = window.__installedExtensionsMap;
    const te = im instanceof Map ? [...im.values()].filter((e) => e?.hooks?.includes('onTick')) : [];
    const st = al.filter((id) => !te.some((e) => e.id === id));
    if (!te.length && !st.length)
        return '';
    const chip = (id, lb, ck) => `<label class="apple-check-chip"><input type="checkbox" data-ext-sched-item="${esc(id)}"${ck ? ' checked' : ''}><span>${esc(lb)}</span></label>`;
    const ch = [
        ...te.map((e) => chip(e.id, e.capsuleLabel || e.name || e.id, as.has(e.id))),
        ...st.map((id) => chip(id, `${id}（失效）`, true)),
    ].join('');
    return `<section class="market-diagnostics" data-ext-scheduler-card="1"><div class="row" style="justify-content:space-between;flex-wrap:wrap"><div class="row"><strong>定时调度</strong><span class="pill ${s.enabled ? 'g' : 'y'}">${s.enabled ? '已开启' : '已关闭'}</span></div><button type="button" class="small${s.enabled ? '' : ' primary'}" data-ext-sched-master="1" data-sched-next="${s.enabled ? 0 : 1}">${s.enabled ? '关闭' : '开启'}总开关</button></div><div class="meta u-mt-4">白名单可推主人私聊纯文本（2次/时·6次/天·上限${s.maxAllowed || 8}·即时生效）</div><div class="row u-mt-8" style="gap:8px;flex-wrap:wrap">${ch}</div></section>`;
}
function renderMarketInstalledPanel(sc) {
    if (!sc?.panelInstalled)
        return;
    if (!marketState) {
        const emptyHtml = marketLoadError
            ? renderMarketEmptyState({
                icon: 'shield',
                title: '读取已安装列表失败',
                hint: marketLoadError,
                compact: true,
            })
            : renderMarketEmptyState({ icon: 'clock', title: '正在读取已安装扩展…', compact: true });
        patchMarketHtml(sc.panelInstalled, emptyHtml);
        return;
    }
    const allItems = Array.isArray(marketState.list) ? marketState.list : [];
    const mktInstalled = allItems.filter((it) => Boolean(it.installed));
    const updatable = mktInstalled.filter((it) => Boolean(it.update));
    const upToDate = mktInstalled.filter((it) => !it.update);
    const localExts = Array.isArray(marketState.localExtensions) ? marketState.localExtensions : [];
    syncMarketSectionHeading();
    const htmlParts = [
        renderPluginDiagnostics(marketState.stats),
        renderHookDiagnostics(marketState.stats?.hookDiagnostics),
        renderExtensionSchedulerCard(),
        `<div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <div class="meta">商店已装：<b>${mktInstalled.length}</b> 个${updatable.length ? `（<b>${updatable.length}</b> 个待更新）` : ''} · 本地自有扩展：<b>${localExts.length}</b> 个</div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button type="button" class="small" data-mkt-open-local-modal="1">${MKT_ICO.upload}本地安装自有插件</button>
        <button type="button" class="small" data-mkt-open-publish-hub="1">${MKT_ICO.send}打包提交到 GitHub MOD 仓库</button>
      </div>
    </div>`,
    ];
    if (updatable.length) {
        htmlParts.push(`<div class="market-section"><div class="market-section-head"><h3>待更新 (${updatable.length})</h3><button type="button" class="text-button" data-mkt-update-all-inline="1">全部更新 →</button></div><div class="market-installed-list">${updatable.map((it) => renderInstalledCompactRow(it, { isLocal: false })).join('')}</div></div>`);
    }
    if (upToDate.length || localExts.length) {
        htmlParts.push(`<div class="market-section"><div class="market-section-head"><h3>已安装 (${upToDate.length + localExts.length})</h3><span class="meta">直接拨动开关启停扩展</span></div><div class="market-installed-list">
      ${localExts.map((ext) => renderInstalledCompactRow(ext, { isLocal: true })).join('')}
      ${upToDate.map((it) => renderInstalledCompactRow(it, { isLocal: false })).join('')}
    </div></div>`);
    }
    else if (!updatable.length) {
        htmlParts.push(renderMarketEmptyState({
            icon: 'tray',
            title: '尚未安装任何扩展插件',
            hint: '可点击右上角「本地安装插件」导入你自己的插件，或在「精选插件」一键获取社区扩展',
            compact: true,
        }));
    }
    patchMarketHtml(sc.panelInstalled, htmlParts.join(''));
    window.__catLoadMarketImages?.(sc.panelInstalled);
    sc.panelInstalled
        .querySelector?.('[data-mkt-update-all-inline]')
        ?.addEventListener('click', () => {
        void updateAllMarketExtensions();
    });
    const mb = sc.panelInstalled.querySelector?.('[data-ext-sched-master]');
    if (mb)
        mb.onclick = () => {
            const en = mb.dataset.schedNext === '1';
            return saveExtSched(mb, { enabled: en }, () => renderMarketInstalledPanel(sc), `调度已${en ? '开启' : '关闭'}`);
        };
    for (const c of Array.from(sc.panelInstalled.querySelectorAll?.('[data-ext-sched-item]') || [])) {
        c.onchange = () => {
            const id = c.dataset.extSchedItem, a = !!c.checked;
            return saveExtSched(c, { id, allowed: a }, () => renderMarketInstalledPanel(sc), `已${a ? '授权' : '取消'} ${id}`, () => {
                c.checked = !a;
            });
        };
    }
    const refresh = sc.panelInstalled.querySelector?.('[data-refresh-diagnostics]');
    if (refresh)
        refresh.onclick = async () => {
            const snapshot = marketState;
            refresh.disabled = true;
            try {
                const result = await api('/api/extensions');
                if (!snapshot || snapshot !== marketState)
                    return;
                if (!result?.ok)
                    throw new Error(result?.error || '刷新诊断失败');
                snapshot.stats = result.stats;
                setExtSched(result.scheduler);
                renderMarketInstalledPanel(sc);
            }
            catch (err) {
                showConsoleToast(err.message);
            }
            finally {
                refresh.disabled = false;
            }
        };
    if (window.__installedExtensionsMap?.size)
        loadExtSched(() => {
            if (currentConsolePage === 'market')
                renderMarketInstalledPanel(sc);
        });
}
async function openExtensionMarket({ tab = 'browse', module = '', highlightId = '' } = {}) {
    if (tab)
        marketTab = normalizeMarketTabKey(tab);
    if (module !== undefined)
        getMarketView().module = module;
    marketHighlightPluginId = highlightId || '';
    if (typeof setConsolePage === 'function' && currentConsolePage !== 'market') {
        setConsolePage('market', { focus: true });
    }
    renderMarketPage();
    await refreshExtensionMarket({ force: false });
}
function openDeveloperCenter(submit = false) {
    if (currentConsolePage !== 'market')
        setConsolePage('market', { focus: true });
    const previous = marketTab || 'browse', position = window.scrollY;
    try {
        if (typeof window.showDeveloper !== 'function') {
            showConsoleToast('开发者中心脚本未就绪，请刷新控制台后重试');
            return;
        }
        if (currentConsolePage !== 'market' || document.getElementById('developerCenter'))
            return;
        setMarketTab('source', { animate: false, keepHighlight: true });
        window.showDeveloper(submit, action => {
            setMarketTab(previous, { animate: false, keepHighlight: true });
            window.scrollTo(0, position);
            if (action === 'install')
                openLocalInstallModal();
            if (action === 'publish' && !document.getElementById('modPublishModalOverlay')?.classList.contains('open')) {
                void openModPublishModal('').catch(() => showConsoleToast('投稿工作台暂时无法打开，请重试'));
            }
        });
    }
    catch (error) {
        console.warn('开发者中心初始化失败', error instanceof Error ? error.name : 'UnknownError');
        showConsoleToast('开发者中心初始化失败，请刷新控制台后重试');
    }
}
for (const id of ['marketDeveloperBtn', 'marketDeveloperMobile'])
    document.getElementById(id)?.addEventListener?.('click', () => void openDeveloperCenter());
window.openExtensionMarket = openExtensionMarket;
window.refreshExtensionMarket = refreshExtensionMarket;
window.uninstallMarketExtension = uninstallMarketExtension;
window.renderMarketPage = renderMarketPage;
window.setMarketTab = setMarketTab;
ensureMarketTabsMounted();
document.getElementById('marketRefreshBtn')?.addEventListener?.('click', () => {
    void refreshExtensionMarket({ force: true });
});
document.getElementById('marketUpdateAllBtn')?.addEventListener?.('click', updateAllMarketExtensions);
// 控制台就绪后轻量同步一次商店角标与已安装插件胶囊，不阻塞首屏渲染
setTimeout(() => {
    if (typeof refreshExtensionsPanel === 'function') {
        void refreshExtensionsPanel().then(() => {
            let rawHash = typeof location === 'object' && location.hash ? location.hash.slice(1).trim() : '';
            if (rawHash) {
                try {
                    rawHash = decodeURIComponent(rawHash).trim();
                }
                catch {
                    globalThis.noteFallback?.('market:lookup:decodeURIComponent');
                }
            }
            if (!rawHash || typeof setConsolePage !== 'function')
                return;
            const isExtHash = rawHash.startsWith('ext:') ||
                (window.__extCapsuleAliases && Object.hasOwn(window.__extCapsuleAliases, rawHash));
            if (isExtHash && (!currentConsolePage || currentConsolePage === 'overview')) {
                setConsolePage(rawHash, { updateHash: false });
            }
        });
    }
    void refreshExtensionMarket({ force: false });
}, 500);
