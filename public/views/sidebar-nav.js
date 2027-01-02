// Sidebar Navigation Controller:
// 1. Per-module max 5 visible capsules + expand/collapse toggle (plugin-market ready)
// 2. Long-press (~320ms) drag-and-drop capsule reordering with persistence (works in both modes)
// 3. Drawer mode ("抽屉模式") with top 4 module icons revealing all capsules of the selected module below
const readSidebarModel = () => {
    var logic = globalThis.SidebarNavLogic;
    if (!logic)
        return;
    var STORAGE_MODE_KEY = 'agy-hakimipara-sidebar-mode';
    var STORAGE_ORDER_KEY = 'agy-hakimipara-sidebar-order';
    var STORAGE_EXPANDED_KEY = 'agy-hakimipara-sidebar-expanded';
    var STORAGE_DRAWER_MOD_KEY = 'agy-hakimipara-sidebar-drawer-module';
    var STORAGE_HIDDEN_COLLAPSED_KEY = 'agy-hakimipara-hidden-plugins-collapsed';
    var STORAGE_HIDDEN_PLUGINS_KEY = 'agy-hakimipara-hidden-plugins';
    var STORAGE_HIDDEN_VIEWS_KEY = 'agy-hakimipara-hidden-views';
    var STORAGE_DISABLED_FEATURES_KEY = 'agy-hakimipara-disabled-features';
    var LONG_PRESS_MS = 320;
    var MOVE_CANCEL_PX = 8;
    function readStorage(key) {
        if (typeof safeStorageGet === 'function')
            return safeStorageGet(key);
        try {
            return window.localStorage.getItem(key);
        }
        catch (_) {
            return null;
        }
    }
    function writeStorage(key, val) {
        if (typeof safeStorageSet === 'function') {
            safeStorageSet(key, val);
            return;
        }
        try {
            window.localStorage.setItem(key, String(val ?? ''));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:fallback:writeStorage.setItem');
        }
    }
    function readJsonStorage(key, fallback) {
        var raw = readStorage(key);
        if (!raw)
            return fallback;
        try {
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : fallback;
        }
        catch (_) {
            return fallback;
        }
    }
    const hiddenViews = readJsonStorage(STORAGE_HIDDEN_VIEWS_KEY, []);
    const disabledFeatures = readJsonStorage(STORAGE_DISABLED_FEATURES_KEY, []);
    const state = {
        mode: logic.normalizeSidebarMode(readStorage(STORAGE_MODE_KEY) || document.documentElement.dataset.sidebarMode),
        orderByModule: readJsonStorage(STORAGE_ORDER_KEY, {}),
        expandedByModule: Object.assign({ channels: true }, readJsonStorage(STORAGE_EXPANDED_KEY, {})),
        activeDrawerModule: logic.normalizeModuleId(readStorage(STORAGE_DRAWER_MOD_KEY) || 'daily'),
        hiddenPluginsCollapsed: readStorage(STORAGE_HIDDEN_COLLAPSED_KEY) !== '0',
        hiddenViews: Array.isArray(hiddenViews) ? hiddenViews : [],
        disabledFeatures: Array.isArray(disabledFeatures) ? disabledFeatures : [],
        activeView: '',
        dynamicViewToModule: {},
        suppressNextClickUntil: 0,
        drag: null,
    };
    const sidebarEl = document.querySelector('.sidebar');
    const navEl = document.getElementById('mainNav');
    const drawerBarEl = document.getElementById('sidebarDrawerBar');
    var drawerHeaderEl = document.getElementById('sidebarDrawerHeader');
    var drawerTitleEl = document.getElementById('sidebarDrawerTitle');
    var drawerCountEl = document.getElementById('sidebarDrawerCount');
    var hiddenGroupEl = document.getElementById('navHiddenPluginsGroup');
    var hiddenToggleEl = document.getElementById('navHiddenPluginsToggle');
    const hiddenListEl = document.getElementById('navHiddenPluginsList');
    var hiddenCountEl = document.getElementById('navHiddenPluginsCount');
    if (!sidebarEl || !navEl)
        return;
    return {
        logic,
        STORAGE_MODE_KEY,
        STORAGE_ORDER_KEY,
        STORAGE_EXPANDED_KEY,
        STORAGE_DRAWER_MOD_KEY,
        STORAGE_HIDDEN_COLLAPSED_KEY,
        STORAGE_HIDDEN_PLUGINS_KEY,
        STORAGE_HIDDEN_VIEWS_KEY,
        STORAGE_DISABLED_FEATURES_KEY,
        LONG_PRESS_MS,
        MOVE_CANCEL_PX,
        sidebarEditGen: 0,
        sidebarSyncTimer: 0,
        readStorage,
        writeStorage,
        readJsonStorage,
        state,
        sidebarEl,
        navEl,
        drawerBarEl,
        drawerHeaderEl,
        drawerTitleEl,
        drawerCountEl,
        hiddenGroupEl,
        hiddenToggleEl,
        hiddenListEl,
        hiddenCountEl,
    };
};
const createSidebarSelectors = (model) => {
    const { STORAGE_HIDDEN_PLUGINS_KEY, readJsonStorage, navEl } = model;
    function getCapsuleId(btn) {
        if (!btn)
            return '';
        return String(btn.dataset.view || btn.dataset.capsuleId || btn.id || '').trim();
    }
    function isBaseHiddenCapsule(btn) {
        if (!btn)
            return true;
        if (btn.dataset.sidebarBaseHidden === '1')
            return true;
        if (btn.style && btn.style.display === 'none' && btn.dataset.sidebarFolded !== '1') {
            btn.dataset.sidebarBaseHidden = '1';
            return true;
        }
        return false;
    }
    function getModuleGroups() {
        return Array.from(navEl.querySelectorAll('.nav-module-group[data-nav-module]'));
    }
    function getGroupById(moduleId) {
        return navEl.querySelector('.nav-module-group[data-nav-module="' + moduleId + '"]');
    }
    function getGroupListEl(groupEl) {
        return groupEl ? groupEl.querySelector('.nav-module-items') : null;
    }
    function getGroupCapsules(groupEl) {
        const listEl = getGroupListEl(groupEl);
        if (!listEl)
            return [];
        return Array.from(listEl.children).filter(function (el) {
            return el && el.classList && el.classList.contains('nav-item');
        });
    }
    function clonePlainMap(obj) {
        var out = {};
        if (!obj || typeof obj !== 'object' || Array.isArray(obj))
            return out;
        Object.keys(obj).forEach(function (k) {
            var v = obj[k];
            out[k] = (Array.isArray(v) ? v.slice() : v);
        });
        return out;
    }
    function readHiddenPluginsArray() {
        if (typeof window.readHiddenPluginIds === 'function') {
            try {
                return Array.from(window.readHiddenPluginIds())
                    .map(function (x) {
                    return String(x || '').trim();
                })
                    .filter(Boolean);
            }
            catch (_) {
                globalThis.noteFallback?.('sidebar-nav:lookup:readHiddenPluginsArray.readHiddenPluginIds');
            }
        }
        var parsed = readJsonStorage(STORAGE_HIDDEN_PLUGINS_KEY, []);
        return Array.isArray(parsed)
            ? parsed
                .map(function (x) {
                return String(x || '').trim();
            })
                .filter(Boolean)
            : [];
    }
    function collectAllCandidateViewIds() {
        var ids = [];
        getModuleGroups().forEach(function (g) {
            getGroupCapsules(g).forEach(function (btn) {
                if (!isBaseHiddenCapsule(btn)) {
                    var cid = getCapsuleId(btn);
                    if (cid && ids.indexOf(cid) === -1)
                        ids.push(cid);
                }
            });
        });
        return ids;
    }
    function prefersReducedMotion() {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    return {
        getCapsuleId,
        isBaseHiddenCapsule,
        getModuleGroups,
        getGroupById,
        getGroupListEl,
        getGroupCapsules,
        clonePlainMap,
        readHiddenPluginsArray,
        collectAllCandidateViewIds,
        prefersReducedMotion,
    };
};
class SidebarLayout {
    model;
    selectors;
    prefs;
    runtimeLite = false;
    constructor(model, selectors, prefs) {
        this.model = model;
        this.selectors = selectors;
        this.prefs = prefs;
    }
    syncModeButtons = () => {
        const { state, sidebarEl, drawerBarEl, drawerHeaderEl } = this.model;
        document.documentElement.dataset.sidebarMode = state.mode;
        sidebarEl.dataset.sidebarMode = state.mode;
        document.querySelectorAll('[data-sidebar-mode-btn]').forEach(function (btn) {
            var targetMode = btn.dataset.sidebarModeBtn === 'drawer' ? 'drawer' : 'list';
            var isActive = targetMode === state.mode;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
        });
        if (drawerBarEl) {
            drawerBarEl.hidden = state.mode !== 'drawer';
        }
        if (drawerHeaderEl) {
            drawerHeaderEl.hidden = state.mode !== 'drawer';
        }
    };
    ensureDrawerBarSegmented = () => {
        const { drawerBarEl } = this.model;
        const { setDrawerModule } = this;
        if (!drawerBarEl || drawerBarEl.__lgSeg || typeof window.mountLiquidSegmented !== 'function')
            return drawerBarEl;
        window.mountLiquidSegmented(drawerBarEl, {
            itemSelector: '.sidebar-drawer-tab',
            activeClass: 'is-active',
            onPick: function (tab) {
                var modId = tab && (tab.dataset ? tab.dataset.drawerModule : tab.getAttribute('data-drawer-module'));
                if (modId)
                    setDrawerModule(modId);
            },
        });
        return drawerBarEl;
    };
    syncDrawerBar = (opts) => {
        const { logic, state, drawerBarEl, drawerTitleEl, drawerCountEl } = this.model;
        const { isBaseHiddenCapsule, getGroupById, getGroupCapsules } = this.selectors;
        const { ensureDrawerBarSegmented } = this;
        if (!drawerBarEl)
            return;
        var wasMounted = Boolean(drawerBarEl.__lgSeg);
        ensureDrawerBarSegmented();
        var activePageModule = state.activeView
            ? logic.resolveDrawerModuleForView(state.activeView, state.dynamicViewToModule)
            : '';
        drawerBarEl.querySelectorAll('.sidebar-drawer-tab[data-drawer-module]').forEach(function (tab) {
            var modId = tab.dataset.drawerModule;
            var selected = modId === state.activeDrawerModule;
            tab.classList.toggle('is-active', selected);
            tab.classList.toggle('has-active-page', Boolean(activePageModule && modId === activePageModule));
            tab.setAttribute('aria-selected', String(selected));
            tab.setAttribute('tabindex', selected ? '0' : '-1');
        });
        if (state.mode === 'drawer' && drawerBarEl.__lgSeg && typeof drawerBarEl.__lgSeg.sync === 'function') {
            drawerBarEl.__lgSeg.sync({ immediate: Boolean(!wasMounted || (opts && opts.immediate)) });
        }
        if (drawerTitleEl || drawerCountEl) {
            var modMeta = logic.SIDEBAR_MODULES.find(function (m) {
                return m.id === state.activeDrawerModule;
            }) || logic.SIDEBAR_MODULES[0];
            var activeGroup = getGroupById(state.activeDrawerModule);
            var visibleCount = activeGroup
                ? getGroupCapsules(activeGroup).filter(function (c) {
                    return !isBaseHiddenCapsule(c);
                }).length
                : 0;
            if (drawerTitleEl)
                drawerTitleEl.textContent = modMeta.label;
            if (drawerCountEl)
                drawerCountEl.textContent = visibleCount + ' 项';
        }
    };
    applyOrderToGroupDom = (groupEl) => {
        const { logic, state } = this.model;
        const { getCapsuleId, getGroupListEl, getGroupCapsules } = this.selectors;
        var modId = groupEl.dataset.navModule;
        const listEl = getGroupListEl(groupEl);
        if (!listEl)
            return;
        var capsules = getGroupCapsules(groupEl);
        const idToEl = new Map();
        var currentIds = [];
        capsules.forEach(function (btn) {
            var id = getCapsuleId(btn);
            if (!id)
                return;
            state.dynamicViewToModule[id] = modId;
            idToEl.set(id, btn);
            currentIds.push(id);
        });
        var orderedIds = logic.applyModuleOrder(currentIds, state.orderByModule[modId]);
        // Only touch DOM order if it actually differs
        var needsReorder = false;
        for (var i = 0; i < orderedIds.length; i++) {
            if (capsules[i] !== idToEl.get(orderedIds[i])) {
                needsReorder = true;
                break;
            }
        }
        if (needsReorder) {
            orderedIds.forEach(function (id) {
                var el = idToEl.get(id);
                if (el)
                    listEl.appendChild(el);
            });
        }
    };
    ensureExpandButton = (groupEl) => {
        const { state } = this.model;
        const { persistState } = this.prefs;
        const { renderSidebar } = this;
        var btn = groupEl.querySelector('.nav-module-expand-btn');
        if (btn)
            return btn;
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-module-expand-btn';
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML =
            '<span class="nav-expand-label">展开更多</span>' +
                '<svg class="nav-expand-chevron" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
        btn.addEventListener('click', function () {
            var modId = groupEl.dataset.navModule;
            state.expandedByModule[modId] = !Boolean(state.expandedByModule[modId]);
            persistState();
            renderSidebar();
        });
        groupEl.appendChild(btn);
        return btn;
    };
    stripLegacyDragHandle = (btn) => {
        if (!btn || typeof btn.querySelector !== 'function')
            return;
        var staleHandle = btn.querySelector('.nav-drag-handle');
        if (staleHandle && staleHandle.parentNode) {
            staleHandle.parentNode.removeChild(staleHandle);
        }
    };
    isPrimaryNavThumbBusy = () => {
        const { navEl } = this.model;
        var navSt = navEl && navEl.__lgNav && navEl.__lgNav._state;
        return Boolean(navSt && (navSt.raf || navSt.pressing || navSt.dragging));
    };
    renderSidebar = (opts) => {
        const { logic, state, drawerBarEl } = this.model;
        const { getCapsuleId, isBaseHiddenCapsule, getModuleGroups, getGroupById, getGroupCapsules, collectAllCandidateViewIds, } = this.selectors;
        const { syncModeButtons, syncDrawerBar, applyOrderToGroupDom, ensureExpandButton, stripLegacyDragHandle, isPrimaryNavThumbBusy, renderHiddenPluginsSection, } = this;
        syncModeButtons();
        try {
            delete document.documentElement.dataset.prehideSidebar;
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:fallback:renderSidebar.access');
        }
        var groups = getModuleGroups();
        var candidateIds = collectAllCandidateViewIds();
        // 运行模式只过滤本次渲染，不能写入用户的侧栏偏好。
        const temporary = this.runtimeLite
            ? candidateIds.filter(id => !logic.MINIMAL_SIDEBAR_VISIBLE_VIEWS.includes(id))
            : [];
        var sanitizedHidden = logic.sanitizeHiddenViews(state.hiddenViews.concat(temporary), candidateIds);
        var userHiddenSet = new Set(sanitizedHidden);
        var installedTab = drawerBarEl?.querySelector?.('[data-drawer-module="installed"]');
        if (installedTab) {
            var hasInstalled = getGroupCapsules(getGroupById('installed')).some(function (btn) {
                return !isBaseHiddenCapsule(btn) && !userHiddenSet.has(getCapsuleId(btn));
            });
            installedTab.hidden = !hasInstalled;
            if (!hasInstalled && state.activeDrawerModule === 'installed') {
                state.activeDrawerModule = 'ops';
            }
        }
        groups.forEach(function (groupEl) {
            var modId = groupEl.dataset.navModule;
            applyOrderToGroupDom(groupEl);
            var allCapsules = getGroupCapsules(groupEl);
            var enabledCapsules = [];
            allCapsules.forEach(function (btn) {
                if (isBaseHiddenCapsule(btn))
                    return;
                var cid = getCapsuleId(btn);
                if (userHiddenSet.has(cid)) {
                    btn.dataset.sidebarUserHidden = '1';
                    btn.dataset.sidebarFolded = '1';
                    btn.hidden = true;
                    btn.setAttribute('data-nav-draggable', '0');
                    return;
                }
                btn.dataset.sidebarUserHidden = '0';
                enabledCapsules.push(btn);
            });
            var enabledIds = enabledCapsules.map(getCapsuleId);
            var vis = logic.computeModuleVisibility(enabledIds, {
                mode: state.mode,
                maxVisible: 99,
                expanded: true,
                activeId: state.activeView,
            });
            var shownSet = new Set(vis.shownIds);
            var canReorder = vis.shownIds.length >= 2;
            enabledCapsules.forEach(function (btn) {
                var id = getCapsuleId(btn);
                var isFolded = !shownSet.has(id);
                btn.dataset.sidebarFolded = isFolded ? '1' : '0';
                btn.hidden = isFolded;
                btn.setAttribute('data-nav-draggable', canReorder ? '1' : '0');
                stripLegacyDragHandle(btn);
            });
            var expandBtn = ensureExpandButton(groupEl);
            if (expandBtn)
                expandBtn.hidden = true;
            if (state.mode === 'drawer') {
                var isCurrentDrawer = modId === state.activeDrawerModule;
                groupEl.hidden = !isCurrentDrawer;
                groupEl.classList.toggle('is-drawer-open', isCurrentDrawer);
            }
            else {
                groupEl.hidden = enabledCapsules.length === 0;
                groupEl.classList.remove('is-drawer-open');
            }
            var countBadge = groupEl.querySelector('.nav-label-count');
            if (countBadge) {
                countBadge.textContent = String(enabledCapsules.length);
                countBadge.hidden = true;
            }
        });
        syncDrawerBar();
        renderHiddenPluginsSection();
        try {
            window.dispatchEvent(new CustomEvent('cat:sidebar-visibility-changed', {
                detail: {
                    hiddenViews: sanitizedHidden,
                    disabledFeatures: Array.isArray(state.disabledFeatures) ? state.disabledFeatures.slice() : [],
                    activeView: state.activeView,
                },
            }));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:notify:renderSidebar.dispatchEvent');
        }
        if (!(opts && opts.skipThumbSync) && typeof window.syncPrimaryNavThumb === 'function') {
            var wantAnim = Boolean(opts && opts.animateThumb);
            requestAnimationFrame(function () {
                var keepFlight = wantAnim || isPrimaryNavThumbBusy();
                window.syncPrimaryNavThumb({ immediate: !keepFlight });
            });
        }
    };
    renderHiddenPluginsSection = () => {
        const { logic, state, hiddenGroupEl, hiddenToggleEl, hiddenListEl, hiddenCountEl } = this.model;
        if (!hiddenGroupEl || !hiddenListEl)
            return;
        var items = Array.from(hiddenListEl.querySelectorAll('.nav-item[data-plugin-capsule="1"]'));
        var hasActiveHidden = false;
        items.forEach(function (btn) {
            var selected = Boolean(state.activeView && btn.dataset.view === state.activeView);
            btn.classList.toggle('active', selected);
            if (selected) {
                btn.setAttribute('aria-current', 'page');
                hasActiveHidden = true;
            }
            else {
                btn.removeAttribute('aria-current');
            }
        });
        if (hasActiveHidden && state.hiddenPluginsCollapsed) {
            state.hiddenPluginsCollapsed = false;
        }
        var vis = logic.computeHiddenSectionState(items.length, state.hiddenPluginsCollapsed, hasActiveHidden);
        hiddenGroupEl.hidden = !vis.showSection;
        if (hiddenCountEl) {
            hiddenCountEl.textContent = String(vis.count);
        }
        if (!vis.showSection) {
            hiddenListEl.hidden = true;
            if (hiddenToggleEl) {
                hiddenToggleEl.setAttribute('aria-expanded', 'false');
                hiddenToggleEl.classList.remove('is-expanded');
            }
            return;
        }
        hiddenListEl.hidden = vis.isCollapsed;
        if (hiddenToggleEl) {
            var expanded = !vis.isCollapsed;
            hiddenToggleEl.setAttribute('aria-expanded', String(expanded));
            hiddenToggleEl.classList.toggle('is-expanded', expanded);
        }
    };
    setSidebarMode = (nextMode, opts) => {
        const { logic, state, drawerBarEl } = this.model;
        const { persistState } = this.prefs;
        const { ensureDrawerBarSegmented, renderSidebar } = this;
        var normalized = logic.normalizeSidebarMode(nextMode);
        var changed = normalized !== state.mode;
        state.mode = normalized;
        if (normalized === 'drawer' && state.activeView) {
            state.activeDrawerModule = logic.resolveDrawerModuleForView(state.activeView, state.dynamicViewToModule);
        }
        persistState();
        renderSidebar();
        if (normalized === 'drawer' && drawerBarEl && typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(function () {
                ensureDrawerBarSegmented();
                if (drawerBarEl.__lgSeg && typeof drawerBarEl.__lgSeg.sync === 'function') {
                    drawerBarEl.__lgSeg.sync({ immediate: true });
                }
            });
        }
        if (changed && !(opts && opts.silent) && typeof showConsoleToast === 'function') {
            showConsoleToast(normalized === 'drawer'
                ? '已切换至抽屉模式：点击或轻拂顶部滑块切换模块'
                : '已切换至列表模式：每模块最多显示 5 个胶囊');
        }
    };
    setDrawerModule = (moduleId, opts) => {
        const { logic, state, navEl } = this.model;
        const { getGroupById, prefersReducedMotion } = this.selectors;
        const { persistState } = this.prefs;
        const { renderSidebar } = this;
        var prevMod = state.activeDrawerModule;
        var normalized = logic.normalizeModuleId(moduleId);
        var dirX = typeof logic.resolveDrawerSwitchDirection === 'function'
            ? logic.resolveDrawerSwitchDirection(prevMod, normalized)
            : 0;
        state.activeDrawerModule = normalized;
        persistState();
        renderSidebar();
        if (typeof window.syncPrimaryNavThumb === 'function') {
            window.syncPrimaryNavThumb({ immediate: true });
        }
        if (state.mode === 'drawer') {
            navEl.scrollTop = 0;
            const groupEl = getGroupById(normalized);
            if (groupEl && dirX !== 0 && !prefersReducedMotion() && !(opts && opts.noAnim)) {
                groupEl.style.setProperty('--drawer-slide-x', dirX > 0 ? '14px' : '-14px');
                groupEl.dataset.drawerDir = dirX > 0 ? '1' : '-1';
                groupEl.classList.remove('is-drawer-entering');
                void groupEl.offsetWidth;
                groupEl.classList.add('is-drawer-entering');
                groupEl.addEventListener('animationend', function onEnd() {
                    groupEl.classList.remove('is-drawer-entering');
                }, { once: true });
            }
        }
    };
}
const bindSidebarEvents = (model, selectors, prefs, layout) => {
    const { state, drawerBarEl, hiddenToggleEl } = model;
    const { getModuleGroups, getGroupListEl } = selectors;
    const { persistState } = prefs;
    const { renderSidebar, renderHiddenPluginsSection, setSidebarMode, setDrawerModule } = layout;
    // Wire mode toggle buttons (both inside sidebar and inside theme popover)
    document.querySelectorAll('[data-sidebar-mode-btn]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            setSidebarMode(btn.dataset.sidebarModeBtn);
        });
    });
    // Wire drawer top 4 module icon buttons
    if (drawerBarEl) {
        drawerBarEl.querySelectorAll('.sidebar-drawer-tab[data-drawer-module]').forEach(function (tab) {
            tab.addEventListener('click', function () {
                setDrawerModule(tab.dataset.drawerModule);
            });
        });
        drawerBarEl.addEventListener('keydown', function (ev) {
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')
                return;
            var tabs = Array.from(drawerBarEl.querySelectorAll('.sidebar-drawer-tab[data-drawer-module]')).filter((tab) => !tab.hidden);
            var cur = tabs.indexOf(document.activeElement);
            if (cur < 0)
                return;
            ev.preventDefault();
            var next = ev.key === 'ArrowRight' ? (cur + 1) % tabs.length : (cur - 1 + tabs.length) % tabs.length;
            tabs[next].focus();
            setDrawerModule(tabs[next].dataset.drawerModule);
        });
    }
    // Observe dynamic plugin capsules added directly into any module list
    var navObserver = new MutationObserver(function (mutations) {
        if (state.drag && state.drag.active)
            return;
        var relevant = mutations.some(function (m) {
            return m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0);
        });
        if (relevant)
            renderSidebar();
    });
    function observeAllModuleLists() {
        getModuleGroups().forEach(function (g) {
            var listEl = getGroupListEl(g);
            if (listEl)
                navObserver.observe(listEl, { childList: true });
        });
    }
    observeAllModuleLists();
    if (hiddenToggleEl) {
        hiddenToggleEl.addEventListener('click', function () {
            state.hiddenPluginsCollapsed = !Boolean(state.hiddenPluginsCollapsed);
            persistState();
            renderHiddenPluginsSection();
        });
    }
    return { navObserver, observeAllModuleLists };
};
const registerSidebarPlugins = (model, selectors, layout, listeners) => {
    const { logic, state, navEl, hiddenListEl } = model;
    const { getCapsuleId, getGroupById, getGroupListEl } = selectors;
    const { renderSidebar } = layout;
    const { navObserver, observeAllModuleLists } = listeners;
    function createPluginCapsuleButton(ext, opts) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nav-item';
        var viewId = 'ext:' + ext.id;
        var labelText = String(ext.capsuleLabel || ext.name || ext.id).trim();
        var iconKey = typeof logic.resolvePluginIconKey === 'function' ? logic.resolvePluginIconKey(ext) : 'puzzle';
        btn.dataset.view = viewId;
        btn.dataset.capsuleId = ext.id;
        btn.dataset.pluginCapsule = '1';
        btn.dataset.extId = ext.id;
        btn.dataset.extModule = ext.module;
        btn.dataset.extIcon = iconKey;
        btn.title = ext.description ? labelText + ' — ' + ext.description : labelText;
        var ico = document.createElement('span');
        ico.className = 'nav-icon';
        ico.setAttribute('aria-hidden', 'true');
        ico.innerHTML =
            typeof logic.renderPluginIconSvg === 'function'
                ? logic.renderPluginIconSvg(iconKey, 'lg-sf-ico')
                : '<svg class="lg-sf-ico" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 14v6M14 17h6"/></svg>';
        btn.appendChild(ico);
        var textSpan = document.createElement('span');
        textSpan.className = 'nav-plugin-label';
        textSpan.textContent = labelText;
        btn.appendChild(textSpan);
        var badgeText = '';
        if (ext.loadFailed)
            badgeText = '异常';
        else if (ext.enabled === false)
            badgeText = '停用';
        else if (opts && opts.inHiddenSection)
            badgeText = '隐藏';
        if (badgeText) {
            var note = document.createElement('span');
            note.className = 'nav-note';
            note.textContent = badgeText;
            btn.appendChild(note);
        }
        if (state.activeView && state.activeView === viewId) {
            btn.classList.add('active');
            btn.setAttribute('aria-current', 'page');
        }
        btn.addEventListener('click', function () {
            if (typeof window.setConsolePage === 'function') {
                window.setConsolePage(viewId, { focus: true });
            }
        });
        return btn;
    }
    window.syncSidebarPluginCapsules = function syncSidebarPluginCapsules(extensionsList, hiddenIds) {
        navObserver.disconnect();
        try {
            navEl.querySelectorAll('.nav-item[data-plugin-capsule="1"]').forEach(function (el) {
                if (el.parentNode)
                    el.parentNode.removeChild(el);
            });
            Object.keys(state.dynamicViewToModule).forEach(function (k) {
                if (k.startsWith('ext:'))
                    delete state.dynamicViewToModule[k];
            });
            var parted = logic.partitionPluginCapsules(extensionsList, hiddenIds);
            Object.keys(parted.visibleByModule).forEach(function (modId) {
                var groupEl = getGroupById(modId);
                const listEl = getGroupListEl(groupEl);
                if (!listEl)
                    return;
                parted.visibleByModule[modId].forEach(function (ext) {
                    state.dynamicViewToModule['ext:' + ext.id] = modId;
                    listEl.appendChild(createPluginCapsuleButton(ext, { inHiddenSection: false }));
                });
            });
            if (hiddenListEl) {
                parted.hiddenList.forEach(function (ext) {
                    state.dynamicViewToModule['ext:' + ext.id] = ext.module;
                    hiddenListEl.appendChild(createPluginCapsuleButton(ext, { inHiddenSection: true }));
                });
            }
        }
        finally {
            observeAllModuleLists();
        }
        renderSidebar();
    };
    function centerActiveMobileCapsule(viewId) {
        if (!navEl || !viewId || typeof window.matchMedia !== 'function')
            return;
        if (!window.matchMedia('(max-width: 860px)').matches)
            return;
        var activeBtn = typeof navEl.querySelector === 'function'
            ? navEl.querySelector('.nav-item[data-view="' + String(viewId).replace(/"/g, '') + '"]')
            : null;
        if (!activeBtn || activeBtn.hidden || !(navEl.scrollWidth > navEl.clientWidth + 4))
            return;
        var targetLeft = Math.max(0, (Number(activeBtn.offsetLeft) || 0) - ((Number(navEl.clientWidth) || 0) - (Number(activeBtn.offsetWidth) || 0)) / 2);
        try {
            if (typeof navEl.scrollTo === 'function')
                navEl.scrollTo({ left: targetLeft, behavior: 'smooth' });
            else
                navEl.scrollLeft = targetLeft;
        }
        catch (_) {
            navEl.scrollLeft = targetLeft;
        }
    }
    // Public hooks for router.js and future plugin market extensions
    window.onConsolePageChangedForSidebar = function onConsolePageChangedForSidebar(page) {
        var nextView = String(page || '');
        state.activeView = nextView;
        var ownerMod = logic.resolveDrawerModuleForView(state.activeView, state.dynamicViewToModule);
        if (state.mode === 'drawer' && ownerMod) {
            if (state.activeDrawerModule !== ownerMod) {
                state.activeDrawerModule = ownerMod;
                renderSidebar({ skipThumbSync: true });
            }
            centerActiveMobileCapsule(nextView);
            return;
        }
        // list 模式快路径：若目标胶囊已在可见侧栏中（未折叠且不在隐藏插件组），跳过全量 renderSidebar 遍历与 DOM 重写
        if (state.mode === 'list' && navEl && typeof navEl.querySelector === 'function') {
            var targetBtn = null;
            var btns = navEl.querySelectorAll('.nav-item[data-view]');
            for (var i = 0; i < btns.length; i += 1) {
                if (btns[i].dataset && btns[i].dataset.view === nextView) {
                    targetBtn = btns[i];
                    break;
                }
            }
            if (targetBtn &&
                !targetBtn.hidden &&
                (!targetBtn.dataset || targetBtn.dataset.sidebarFolded !== '1') &&
                !(hiddenListEl && typeof hiddenListEl.contains === 'function' && hiddenListEl.contains(targetBtn))) {
                centerActiveMobileCapsule(nextView);
                return;
            }
        }
        renderSidebar({ skipThumbSync: true });
        centerActiveMobileCapsule(nextView);
    };
    window.registerSidebarNavCapsule = function registerSidebarNavCapsule(moduleId, buttonEl) {
        var modId = logic.normalizeModuleId(moduleId);
        var groupEl = getGroupById(modId);
        const listEl = getGroupListEl(groupEl);
        if (!listEl || !buttonEl)
            return false;
        buttonEl.classList.add('nav-item');
        var cid = getCapsuleId(buttonEl);
        if (cid)
            state.dynamicViewToModule[cid] = modId;
        listEl.appendChild(buttonEl);
        renderSidebar();
        return true;
    };
};
const createSidebarVisibilityEditor = (model, selectors, prefs, layout) => {
    const { logic, state, navEl } = model;
    const { collectAllCandidateViewIds } = selectors;
    const { getSidebarPrefsSnapshot, persistState } = prefs;
    const { renderSidebar } = layout;
    function setSidebarHiddenAndDisabled(nextHiddenViews, nextDisabledFeatures, featureToggles) {
        var candidates = collectAllCandidateViewIds();
        state.hiddenViews = logic.sanitizeHiddenViews(nextHiddenViews, candidates);
        if (Array.isArray(nextDisabledFeatures)) {
            state.disabledFeatures = nextDisabledFeatures
                .map(function (x) {
                return String(x || '').trim();
            })
                .filter(Boolean);
        }
        persistState({ skipRemoteSync: true });
        renderSidebar();
        if (state.activeView && state.hiddenViews.indexOf(state.activeView) !== -1) {
            var firstVisible = candidates.find(function (id) {
                return state.hiddenViews.indexOf(id) === -1;
            });
            if (firstVisible && typeof window.setConsolePage === 'function') {
                window.setConsolePage(firstVisible);
            }
            else if (firstVisible) {
                var btn = navEl.querySelector('.nav-item[data-view="' + firstVisible + '"]');
                if (btn && typeof btn.click === 'function')
                    btn.click();
            }
        }
        model.sidebarEditGen += 1;
        if (typeof api === 'function') {
            var payload = {
                sidebar: getSidebarPrefsSnapshot(),
            };
            if (featureToggles && typeof featureToggles === 'object' && Object.keys(featureToggles).length > 0) {
                payload.featureToggles = featureToggles;
            }
            return api('/api/ui-prefs', 'POST', payload).catch(function () {
                return null;
            });
        }
        return Promise.resolve(null);
    }
    return { setSidebarHiddenAndDisabled };
};
const startSidebarSession = (model, selectors, prefs, layout, remote, visibility) => {
    const { logic, STORAGE_DRAWER_MOD_KEY, readStorage, state, navEl } = model;
    const { getCapsuleId, collectAllCandidateViewIds } = selectors;
    const { getSidebarPrefsSnapshot, syncSidebarPrefsToBackendNow, scheduleSidebarPrefsSync } = prefs;
    const { renderSidebar, setSidebarMode, setDrawerModule } = layout;
    const { applySidebarPrefsFromRemote } = remote;
    const { setSidebarHiddenAndDisabled } = visibility;
    window.__catSidebarPrefs = {
        setRuntimeLite(active) {
            if (layout.runtimeLite === active)
                return;
            layout.runtimeLite = active;
            renderSidebar();
        },
        get: getSidebarPrefsSnapshot,
        applyFromRemote: applySidebarPrefsFromRemote,
        scheduleSync: scheduleSidebarPrefsSync,
        syncNow: syncSidebarPrefsToBackendNow,
        getEditGen: function () {
            return model.sidebarEditGen;
        },
        getCandidateViewIds: collectAllCandidateViewIds,
        getActiveView: function () {
            return state.activeView;
        },
        setHiddenAndDisabled: setSidebarHiddenAndDisabled,
    };
    window.setSidebarLayoutMode = setSidebarMode;
    window.setSidebarDrawerModule = setDrawerModule;
    window.syncSidebarNav = renderSidebar;
    // Initial sync based on whichever nav-item is currently active
    var initialActive = navEl.querySelector('.nav-item.active');
    if (initialActive) {
        state.activeView = getCapsuleId(initialActive);
        if (state.mode === 'drawer' && !readStorage(STORAGE_DRAWER_MOD_KEY)) {
            state.activeDrawerModule = logic.resolveDrawerModuleForView(state.activeView, state.dynamicViewToModule);
        }
    }
    renderSidebar();
    if (window.__hydratedUiSidebar && typeof window.__hydratedUiSidebar === 'object' && model.sidebarEditGen === 0) {
        applySidebarPrefsFromRemote(window.__hydratedUiSidebar);
    }
};
(function initSidebarNavController() {
    const model = readSidebarModel();
    if (!model)
        return;
    const selectors = createSidebarSelectors(model);
    const prefs = createSidebarPersistence(model, selectors);
    const layout = new SidebarLayout(model, selectors, prefs);
    if (typeof bindSidebarReordering === 'function')
        bindSidebarReordering(model, selectors, prefs, layout);
    const listeners = bindSidebarEvents(model, selectors, prefs, layout);
    registerSidebarPlugins(model, selectors, layout, listeners);
    const remote = createSidebarRemote(model, selectors, prefs, layout);
    const visibility = createSidebarVisibilityEditor(model, selectors, prefs, layout);
    startSidebarSession(model, selectors, prefs, layout, remote, visibility);
})();
