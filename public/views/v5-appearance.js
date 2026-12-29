function appearanceInputs() {
    var root = document.documentElement;
    var button = biliNode('themeToggle');
    var themeHubBtn = biliNode('simpleModeToggle');
    var bgPopover = biliNode('bgSettingsPopover');
    var bgCloseBtn = biliNode('bgSettingsClose');
    var bgStyleTabs = biliNode('bgStyleModeTabs');
    var bgColorToneTabs = biliNode('bgColorToneTabs');
    var themeModeSummary = biliNode('themeModeSummary');
    var frostedCardAlphaWrap = biliNode('frostedCardAlphaWrap');
    var frostedPanelBlurWrap = biliNode('frostedPanelBlurWrap');
    var simpleCardAlphaWrap = biliNode('simpleCardAlphaWrap');
    var ccLiquidTierBar = biliNode('ccLiquidTierBar');
    var ccLiquidSliders = biliNode('ccLiquidSliders');
    const bgFileInput = biliNode('customBgFileInput');
    const bgDropzone = biliNode('customBgDropzone');
    var bgUploadBtn = biliNode('customBgUploadBtn');
    var bgResetBtn = biliNode('customBgResetBtn');
    var bgPreviewWrap = biliNode('customBgPreview');
    var bgPreviewImg = biliNode('customBgPreviewImg');
    var bgEmptyWrap = biliNode('customBgEmpty');
    var bgMetaTag = biliNode('customBgMeta');
    const bgBlurRange = biliNode('customBgBlurRange');
    var bgBlurVal = biliNode('customBgBlurVal');
    var bgBlurResetBtn = biliNode('customBgBlurResetBtn');
    const bgScrimRange = biliNode('customBgScrimRange');
    var bgScrimVal = biliNode('customBgScrimVal');
    var bgScrimResetBtn = biliNode('customBgScrimResetBtn');
    var bgParamsResetBtn = biliNode('customBgParamsResetBtn');
    const cardAlphaRange = biliNode('frostedCardAlphaRange');
    var cardAlphaVal = biliNode('frostedCardAlphaVal');
    const frostedBlurRange = biliNode('frostedPanelBlurRange');
    var frostedBlurVal = biliNode('frostedPanelBlurVal');
    const simpleAlphaRange = biliNode('simpleCardAlphaRange');
    var simpleAlphaVal = biliNode('simpleCardAlphaVal');
    var bgFitTabs = biliNode('customBgFitTabs');
    const { getSavedColorTheme, getCurrentStyleMode, syncUi } = createBiliTheme({ root, button, themeHubBtn, bgPopover, bgStyleTabs, bgColorToneTabs, themeModeSummary, frostedCardAlphaWrap, frostedPanelBlurWrap, simpleCardAlphaWrap, ccLiquidTierBar, ccLiquidSliders });
    var MAX_CUSTOM_BG_BYTES = 8 * 1024 * 1024;
    var ALLOWED_BG_MIMES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
    var uiPrefsSyncTimer = 0;
    var uiPrefsEditGen = 0;
    var uiBgEditGen = 0;
    var BG_PREFS_KEY = 'agy-hakimipara-bg-prefs';
    var BG_FALLBACK_KEY = 'agy-hakimipara-bg-image-fallback';
    var BG_DB_NAME = 'agy-hakimipara-ui-db';
    var BG_STORE_NAME = 'assets';
    var BG_RECORD_KEY = 'custom-wallpaper';
    var currentObjectUrl = null;
    var hasCustomBg = false;
    var DEFAULT_BG_BLUR = 0;
    var DEFAULT_BG_SCRIM = 28;
    var bgPrefs = {
        blur: DEFAULT_BG_BLUR,
        scrim: DEFAULT_BG_SCRIM,
        cardOpacity: 62,
        frostedBlur: 20,
        simpleCardOpacity: 92,
        fit: 'cover',
        fileName: '',
    };
    function hasLegacyLocalAppearanceCache() {
        try {
            return Boolean(localStorage.getItem('agy-hakimipara-theme') !== null ||
                localStorage.getItem('agy-hakimipara-style-mode') !== null ||
                localStorage.getItem('agy-hakimipara-simple-mode') !== null ||
                localStorage.getItem(BG_PREFS_KEY) !== null ||
                localStorage.getItem('agy-hakimi-optics') !== null);
        }
        catch (e) {
            return false;
        }
    }
    const { hasLegacyLocalSidebarCache, collectUiOpticsPayload, collectUiSidebarPayload } = createAppearanceReaders();
    var hadInitialLocalAppearanceCache = hasLegacyLocalAppearanceCache();
    var hadInitialLocalSidebarCache = hasLegacyLocalSidebarCache();
    try {
        var rawPrefs = JSON.parse(localStorage.getItem(BG_PREFS_KEY) || 'null');
        if (rawPrefs && typeof rawPrefs === 'object') {
            if (Number.isFinite(Number(rawPrefs.blur)))
                bgPrefs.blur = Math.max(0, Math.min(24, Math.round(Number(rawPrefs.blur))));
            if (Number.isFinite(Number(rawPrefs.scrim)))
                bgPrefs.scrim = Math.max(0, Math.min(85, Math.round(Number(rawPrefs.scrim))));
            if (Number.isFinite(Number(rawPrefs.cardOpacity)))
                bgPrefs.cardOpacity = Math.max(36, Math.min(90, Math.round(Number(rawPrefs.cardOpacity))));
            if (Number.isFinite(Number(rawPrefs.frostedBlur)))
                bgPrefs.frostedBlur = Math.max(0, Math.min(40, Math.round(Number(rawPrefs.frostedBlur))));
            if (Number.isFinite(Number(rawPrefs.simpleCardOpacity)))
                bgPrefs.simpleCardOpacity = Math.max(20, Math.min(100, Math.round(Number(rawPrefs.simpleCardOpacity))));
            if (rawPrefs.fit === 'contain' || rawPrefs.fit === 'cover')
                bgPrefs.fit = rawPrefs.fit;
            if (typeof rawPrefs.fileName === 'string')
                bgPrefs.fileName = rawPrefs.fileName.slice(0, 120);
        }
    }
    catch (e) {
        globalThis.noteFallback?.('bilibili:lookup:parse');
    }
    return { getCurrentStyleMode, root, bgPrefs, uiPrefsSyncTimer, collectUiOpticsPayload, uiPrefsEditGen, syncUi,
        getSavedColorTheme, button, bgStyleTabs, bgColorToneTabs, BG_PREFS_KEY, ALLOWED_BG_MIMES, bgBlurRange,
        bgBlurVal, bgBlurResetBtn, DEFAULT_BG_BLUR, bgScrimRange, bgScrimVal, bgScrimResetBtn, DEFAULT_BG_SCRIM,
        bgParamsResetBtn, cardAlphaRange, cardAlphaVal, frostedBlurRange, frostedBlurVal, simpleAlphaRange,
        simpleAlphaVal, bgFitTabs, currentObjectUrl, hasCustomBg, bgPreviewImg, bgPreviewWrap, bgEmptyWrap,
        bgMetaTag, bgResetBtn, BG_DB_NAME, BG_STORE_NAME, BG_FALLBACK_KEY, BG_RECORD_KEY, MAX_CUSTOM_BG_BYTES,
        uiBgEditGen, bgPopover, themeHubBtn, bgCloseBtn, bgFileInput, bgUploadBtn, bgDropzone,
        hadInitialLocalSidebarCache, collectUiSidebarPayload, hadInitialLocalAppearanceCache };
}
function appearanceSync(ui) {
    const { bgPrefs } = ui;
    function collectUiPrefsPayload() {
        return {
            styleMode: ui.getCurrentStyleMode(),
            theme: ui.root.dataset.theme === 'dark' ? 'dark' : 'light',
            blur: bgPrefs.blur,
            scrim: bgPrefs.scrim,
            cardOpacity: bgPrefs.cardOpacity,
            frostedBlur: bgPrefs.frostedBlur,
            simpleCardOpacity: bgPrefs.simpleCardOpacity,
            fit: bgPrefs.fit,
            fileName: bgPrefs.fileName || '',
        };
    }
    function syncUiPrefsToBackendNow() {
        if (ui.uiPrefsSyncTimer) {
            clearTimeout(ui.uiPrefsSyncTimer);
            ui.uiPrefsSyncTimer = 0;
        }
        if (typeof api !== 'function')
            return Promise.resolve(null);
        var body = { prefs: collectUiPrefsPayload() };
        var optics = ui.collectUiOpticsPayload();
        if (optics)
            body.optics = optics;
        return api('/api/ui-prefs', 'POST', body).catch(function () {
            return null;
        });
    }
    function scheduleSyncUiPrefsToBackend(delayMs) {
        if (ui.uiPrefsSyncTimer) {
            clearTimeout(ui.uiPrefsSyncTimer);
            ui.uiPrefsSyncTimer = 0;
        }
        if (!delayMs || delayMs <= 0) {
            void syncUiPrefsToBackendNow();
            return;
        }
        ui.uiPrefsSyncTimer = setTimeout(function () {
            ui.uiPrefsSyncTimer = 0;
            void syncUiPrefsToBackendNow();
        }, delayMs);
    }
    return Object.assign(ui, { scheduleSyncUiPrefsToBackend, collectUiPrefsPayload });
}
function applyAppearance(ui) {
    const { root } = ui;
    function applyThemeState(styleMode, theme, persist, opts) {
        var nextTheme = theme === 'dark' ? 'dark' : 'light';
        var nextStyle = styleMode === 'frosted' || styleMode === 'simple' ? styleMode : 'liquid';
        root.dataset.theme = nextTheme;
        root.style.colorScheme = nextTheme;
        if (nextStyle === 'frosted') {
            root.dataset.themeVariant = nextTheme === 'light' ? 'google-frosted-light' : 'google-frosted-dark';
            root.dataset.noMagnetic = '1';
            window.__catUserPickedTheme = root.dataset.themeVariant;
        }
        else if (nextStyle === 'simple') {
            root.dataset.themeVariant = nextTheme === 'light' ? 'google-light' : 'google-dark';
            root.dataset.noMagnetic = '1';
            window.__catUserPickedTheme = root.dataset.themeVariant;
        }
        else {
            delete root.dataset.themeVariant;
            delete root.dataset.noMagnetic;
            window.__catUserPickedTheme = nextTheme;
        }
        if (persist) {
            try {
                localStorage.setItem('agy-hakimipara-theme', nextTheme);
                localStorage.setItem('agy-hakimipara-style-mode', nextStyle);
                localStorage.setItem('agy-hakimipara-simple-mode', nextStyle === 'simple' ? '1' : '0');
            }
            catch (error) {
                globalThis.noteFallback?.('bilibili:fallback:applyThemeState.setItem');
            }
            if (!opts || !opts.skipRemoteSync) {
                ui.uiPrefsEditGen += 1;
                ui.scheduleSyncUiPrefsToBackend(0);
            }
        }
        ui.syncUi();
    }
    applyThemeState(ui.getCurrentStyleMode(), ui.getSavedColorTheme(), false, { skipRemoteSync: true });
    // ── 整页统一柔和过渡（单调旧色调淡出：0ms 响应、零黑屏顿挫、零子模块异步闪烁）──
    return Object.assign(ui, { applyThemeState });
}
function themeFade(ui) {
    const { root } = ui;
    var themeFadeVeil = null;
    var themeFadeTimer = 0;
    var themeFadeRaf = 0;
    var themeFadeGen = 0;
    function ensureThemeFadeVeil() {
        if (themeFadeVeil && themeFadeVeil.parentNode)
            return themeFadeVeil;
        var el = document.createElement('div');
        el.className = 'theme-fade-veil';
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
        themeFadeVeil = el;
        return el;
    }
    function clearThemeFadeTimers() {
        if (themeFadeTimer) {
            clearTimeout(themeFadeTimer);
            themeFadeTimer = 0;
        }
        if (themeFadeRaf) {
            cancelAnimationFrame(themeFadeRaf);
            themeFadeRaf = 0;
        }
    }
    function getAmbientTint(theme, styleMode) {
        if (theme === 'light') {
            return styleMode === 'liquid'
                ? 'linear-gradient(180deg, #edf3fc 0%, #f6f9fe 100%)'
                : 'linear-gradient(180deg, #f4f7fb 0%, #eef2f8 100%)';
        }
        return styleMode === 'liquid'
            ? 'linear-gradient(180deg, #141b2c 0%, #192238 100%)'
            : 'linear-gradient(180deg, #1a1c20 0%, #1e2026 100%)';
    }
    function runUnifiedThemeTransition(nextStyle, nextTheme) {
        var prevTheme = root.dataset.theme === 'dark' ? 'dark' : 'light';
        var prevStyle = ui.getCurrentStyleMode();
        var gen = ++themeFadeGen;
        clearThemeFadeTimers();
        var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        var brightnessChanged = prevTheme !== nextTheme;
        if (reducedMotion || !document.body) {
            root.classList.add('theme-switching');
            ui.applyThemeState(nextStyle, nextTheme, true);
            themeFadeRaf = requestAnimationFrame(function () {
                themeFadeRaf = 0;
                if (gen === themeFadeGen)
                    root.classList.remove('theme-switching');
            });
            return;
        }
        // 1. 先在独立 contain:strict 合成层贴上旧主题柔光幕（不触碰主文档布局，0 全站重排）
        var veil = ensureThemeFadeVeil();
        var startOpacity = brightnessChanged ? 0.52 : 0.14;
        var durationMs = brightnessChanged ? 260 : 160;
        veil.style.transition = 'none';
        veil.style.background = getAmbientTint(prevTheme, prevStyle);
        veil.style.opacity = String(startOpacity);
        veil.classList.add('is-active');
        void veil.offsetWidth;
        // 2. 冻结子模块过渡并切换主题材质属性，不强制同步读取 root.offsetWidth，交由浏览器在帧末一次性合成
        root.classList.add('theme-switching');
        ui.applyThemeState(nextStyle, nextTheme, true);
        var started = false;
        function startDissolve() {
            if (started || gen !== themeFadeGen)
                return;
            started = true;
            if (themeFadeRaf) {
                cancelAnimationFrame(themeFadeRaf);
                themeFadeRaf = 0;
            }
            if (themeFadeTimer) {
                clearTimeout(themeFadeTimer);
                themeFadeTimer = 0;
            }
            veil.style.transition = 'opacity ' + durationMs + 'ms cubic-bezier(0.22, 0.85, 0.32, 1)';
            veil.style.opacity = '0';
            themeFadeTimer = setTimeout(function () {
                themeFadeTimer = 0;
                if (gen !== themeFadeGen)
                    return;
                veil.style.transition = 'none';
                veil.style.opacity = '0';
                veil.classList.remove('is-active');
                root.classList.remove('theme-switching');
            }, durationMs + 24);
        }
        themeFadeRaf = requestAnimationFrame(startDissolve);
        themeFadeTimer = setTimeout(startDissolve, 48);
    }
    function switchStyleMode(targetStyle, showToast) {
        var curTheme = root.dataset.theme === 'dark' ? 'dark' : 'light';
        var curStyle = ui.getCurrentStyleMode();
        if (curStyle === targetStyle)
            return;
        runUnifiedThemeTransition(targetStyle, curTheme);
        if (showToast && typeof showConsoleToast === 'function') {
            requestAnimationFrame(function () {
                var toneLabel = curTheme === 'light' ? '浅色' : '深色';
                if (targetStyle === 'frosted') {
                    showConsoleToast('已开启清透磨砂主题 · ' + toneLabel + '（统一布局 + 半透明磨砂质感）');
                }
                else if (targetStyle === 'simple') {
                    showConsoleToast('已开启省电简洁模式 · ' + toneLabel + '（关闭 WebGL、按键跟随与重动画）');
                }
                else {
                    showConsoleToast('已切换为液态玻璃主题 · ' + toneLabel);
                }
            });
        }
    }
    return Object.assign(ui, { runUnifiedThemeTransition, switchStyleMode });
}
function bindTheme(ui) {
    if (ui.button) {
        ui.button.addEventListener('click', function () {
            var curTheme = ui.root.dataset.theme === 'dark' ? 'dark' : 'light';
            var nextTheme = curTheme === 'dark' ? 'light' : 'dark';
            ui.runUnifiedThemeTransition(ui.getCurrentStyleMode(), nextTheme);
        });
    }
    if (ui.bgStyleTabs) {
        ui.bgStyleTabs.addEventListener('click', function (ev) {
            var targetBtn = ev.target && ev.target.closest
                ? ev.target.closest('[data-style-mode]')
                : null;
            if (!targetBtn)
                return;
            var mode = targetBtn.getAttribute('data-style-mode');
            if (mode === 'frosted' || mode === 'simple' || mode === 'liquid') {
                ui.switchStyleMode(mode, true);
            }
        });
    }
    if (ui.bgColorToneTabs) {
        ui.bgColorToneTabs.addEventListener('click', function (ev) {
            var targetBtn = ev.target && ev.target.closest
                ? ev.target.closest('[data-color-tone]')
                : null;
            if (!targetBtn)
                return;
            var targetTone = targetBtn.getAttribute('data-color-tone');
            var curTone = ui.root.dataset.theme === 'dark' ? 'dark' : 'light';
            if ((targetTone === 'dark' || targetTone === 'light') && targetTone !== curTone) {
                ui.runUnifiedThemeTransition(ui.getCurrentStyleMode(), targetTone);
            }
        });
    }
    if (typeof MutationObserver === 'function') {
        new MutationObserver(function () {
            ui.syncUi();
        }).observe(ui.root, {
            attributes: true,
            attributeFilter: ['data-theme', 'data-theme-variant', 'data-no-magnetic'],
        });
    }
    // ── 自定义上传背景图片管理（后端 STATE_DIR 权威持久化 + IndexedDB / localStorage 首屏零闪烁缓存）──
}
function wallpaperSliders(ui) {
    const { root, bgPrefs } = ui;
    function applyBgPrefsToDom() {
        root.style.setProperty('--custom-bg-blur', bgPrefs.blur + 'px');
        root.style.setProperty('--custom-bg-scrim-alpha', String(bgPrefs.scrim / 100));
        root.style.setProperty('--frosted-card-alpha', String(bgPrefs.cardOpacity / 100));
        root.style.setProperty('--frosted-panel-blur', bgPrefs.frostedBlur + 'px');
        root.style.setProperty('--simple-card-alpha', String(bgPrefs.simpleCardOpacity / 100));
        root.style.setProperty('--custom-bg-fit', bgPrefs.fit);
        root.dataset.customBgFit = bgPrefs.fit;
        if (ui.bgBlurRange) {
            ui.bgBlurRange.value = String(bgPrefs.blur);
            if (typeof setLgSliderPct === 'function')
                setLgSliderPct(ui.bgBlurRange);
        }
        if (ui.bgBlurVal)
            ui.bgBlurVal.textContent = bgPrefs.blur + ' px';
        if (ui.bgBlurResetBtn)
            ui.bgBlurResetBtn.hidden = bgPrefs.blur === ui.DEFAULT_BG_BLUR;
        if (ui.bgScrimRange) {
            ui.bgScrimRange.value = String(bgPrefs.scrim);
            if (typeof setLgSliderPct === 'function')
                setLgSliderPct(ui.bgScrimRange);
        }
        if (ui.bgScrimVal)
            ui.bgScrimVal.textContent = bgPrefs.scrim + '%';
        if (ui.bgScrimResetBtn)
            ui.bgScrimResetBtn.hidden = bgPrefs.scrim === ui.DEFAULT_BG_SCRIM;
        if (ui.bgParamsResetBtn) {
            ui.bgParamsResetBtn.disabled = bgPrefs.blur === ui.DEFAULT_BG_BLUR && bgPrefs.scrim === ui.DEFAULT_BG_SCRIM;
        }
        if (ui.cardAlphaRange)
            ui.cardAlphaRange.value = String(bgPrefs.cardOpacity);
        if (ui.cardAlphaVal)
            ui.cardAlphaVal.textContent = bgPrefs.cardOpacity + '%';
        if (ui.frostedBlurRange)
            ui.frostedBlurRange.value = String(bgPrefs.frostedBlur);
        if (ui.frostedBlurVal)
            ui.frostedBlurVal.textContent = bgPrefs.frostedBlur + ' px';
        if (ui.simpleAlphaRange)
            ui.simpleAlphaRange.value = String(bgPrefs.simpleCardOpacity);
        if (ui.simpleAlphaVal)
            ui.simpleAlphaVal.textContent = bgPrefs.simpleCardOpacity + '%';
        if (ui.bgFitTabs) {
            var fitBtns = ui.bgFitTabs.querySelectorAll('[data-bg-fit]');
            for (var i = 0; i < fitBtns.length; i++) {
                var on = fitBtns[i].getAttribute('data-bg-fit') === bgPrefs.fit;
                fitBtns[i].classList.toggle('is-active', on);
                fitBtns[i].setAttribute('aria-pressed', String(on));
            }
        }
    }
    return Object.assign(ui, { applyBgPrefsToDom });
}
function bindWallpaper(ui) {
    const { bgPopover, themeHubBtn, syncUi, bgFileInput, bgDropzone } = ui;
    function isBgPopoverOpen() {
        return Boolean(bgPopover && !bgPopover.hidden && !(bgPopover.classList && bgPopover.classList.contains('is-pop-closing')));
    }
    function bgContainsNode(rootNode, target) {
        if (!rootNode || !target)
            return false;
        if (rootNode === target)
            return true;
        if (typeof rootNode.contains === 'function')
            return Boolean(rootNode.contains(target));
        var cur = target.parentNode || target.parentElement;
        while (cur) {
            if (cur === rootNode)
                return true;
            cur = cur.parentNode || cur.parentElement;
        }
        return false;
    }
    function setBgPopoverOpen(open) {
        if (!bgPopover || !themeHubBtn)
            return;
        var popCtrl = window.__lgPopover;
        if (open) {
            if (popCtrl && typeof popCtrl.open === 'function') {
                popCtrl.open(bgPopover, themeHubBtn, { exclusiveGroup: 'topbar-pop', onClosed: syncUi });
            }
            else {
                bgPopover.hidden = false;
            }
            syncUi();
        }
        else {
            if (popCtrl && typeof popCtrl.close === 'function') {
                popCtrl.close(bgPopover, themeHubBtn, { onClosed: syncUi });
            }
            else {
                bgPopover.hidden = true;
            }
            syncUi();
        }
    }
    if (themeHubBtn && bgPopover) {
        themeHubBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            setBgPopoverOpen(!isBgPopoverOpen());
        });
        if (ui.bgCloseBtn) {
            ui.bgCloseBtn.addEventListener('click', function () {
                setBgPopoverOpen(false);
            });
        }
        function handleOutsideBgPopDismiss(ev) {
            if (!isBgPopoverOpen())
                return;
            var t = ev && ev.target;
            if (bgContainsNode(bgPopover, t) || bgContainsNode(themeHubBtn, t))
                return;
            setBgPopoverOpen(false);
        }
        document.addEventListener('pointerdown', handleOutsideBgPopDismiss, true);
        document.addEventListener('click', handleOutsideBgPopDismiss, true);
        document.addEventListener('keydown', function (ev) {
            if (ev && ev.key === 'Escape' && isBgPopoverOpen())
                setBgPopoverOpen(false);
        }, true);
    }
    function openBgFilePicker() {
        if (!bgFileInput)
            return;
        bgFileInput.value = '';
        bgFileInput.click();
    }
    if (ui.bgUploadBtn)
        ui.bgUploadBtn.addEventListener('click', openBgFilePicker);
    if (bgDropzone) {
        bgDropzone.addEventListener('click', openBgFilePicker);
        bgDropzone.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                openBgFilePicker();
            }
        });
        ['dragenter', 'dragover'].forEach(function (evtName) {
            bgDropzone.addEventListener(evtName, function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                bgDropzone.classList.add('is-dragover');
            });
        });
        ['dragleave', 'drop'].forEach(function (evtName) {
            bgDropzone.addEventListener(evtName, function (ev) {
                ev.preventDefault();
                ev.stopPropagation();
                bgDropzone.classList.remove('is-dragover');
            });
        });
        bgDropzone.addEventListener('drop', function (ev) {
            var files = ev.dataTransfer && ev.dataTransfer.files;
            if (files && files[0])
                ui.handleBgFile(files[0]);
        });
    }
    if (bgFileInput) {
        bgFileInput.addEventListener('change', function () {
            if (bgFileInput.files && bgFileInput.files[0]) {
                ui.handleBgFile(bgFileInput.files[0]);
            }
        });
    }
    if (ui.bgResetBtn) {
        ui.bgResetBtn.addEventListener('click', function () {
            ui.uiBgEditGen += 1;
            ui.uiPrefsEditGen += 1;
            ui.bgPrefs.fileName = '';
            ui.saveBgPrefs();
            ui.applyCustomBgUrl(null, '');
            ui.clearPersistedBgData();
            if (window.__catWallpaperStage && typeof window.__catWallpaperStage.onResetToDefault === 'function') {
                window.__catWallpaperStage.onResetToDefault();
            }
            if (typeof api === 'function') {
                clearRemoteWallpaper();
            }
            ui.scheduleSyncUiPrefsToBackend(0);
            if (typeof showConsoleToast === 'function') {
                showConsoleToast('已恢复默认背景');
            }
        });
    }
}
function createBiliTheme({ root, button, themeHubBtn, bgPopover, bgStyleTabs, bgColorToneTabs, themeModeSummary, frostedCardAlphaWrap, frostedPanelBlurWrap, simpleCardAlphaWrap, ccLiquidTierBar, ccLiquidSliders, }) {
    const { getSavedColorTheme, getCurrentStyleMode } = createThemeReaders(root);
    function syncUi() {
        var styleMode = getCurrentStyleMode();
        var simple = styleMode === 'simple';
        var frosted = styleMode === 'frosted';
        var dark = root.dataset.theme !== 'light';
        const curTone = dark ? 'dark' : 'light';
        const hideLiquidControls = simple || frosted;
        if (root.style.colorScheme !== curTone)
            root.style.colorScheme = curTone;
        var modeLabel = frosted ? '清透磨砂' : simple ? '省电简洁' : '液态玻璃';
        var toneLabel = dark ? '深色' : '浅色';
        if (button) {
            var ns = 'http://www.w3.org/2000/svg';
            var mk = function (tag) {
                return typeof document.createElementNS === 'function'
                    ? document.createElementNS(ns, tag)
                    : document.createElement(tag);
            };
            var svg = mk('svg');
            if (svg.classList && svg.classList.add)
                svg.classList.add('lg-sf-ico');
            if (svg.setAttribute) {
                svg.setAttribute('viewBox', '0 0 24 24');
                svg.setAttribute('fill', 'none');
                svg.setAttribute('stroke', 'currentColor');
                svg.setAttribute('stroke-width', '1.85');
                svg.setAttribute('stroke-linecap', 'round');
                svg.setAttribute('stroke-linejoin', 'round');
                svg.setAttribute('aria-hidden', 'true');
            }
            if (dark) {
                var sunC = mk('circle');
                if (sunC.setAttribute) {
                    sunC.setAttribute('cx', '12');
                    sunC.setAttribute('cy', '12');
                    sunC.setAttribute('r', '4');
                }
                var sunP = mk('path');
                if (sunP.setAttribute)
                    sunP.setAttribute('d', 'M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6');
                if (svg.appendChild) {
                    svg.appendChild(sunC);
                    svg.appendChild(sunP);
                }
            }
            else {
                var moonP = mk('path');
                if (moonP.setAttribute)
                    moonP.setAttribute('d', 'M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z');
                if (svg.appendChild)
                    svg.appendChild(moonP);
            }
            if (typeof button.replaceChildren === 'function')
                button.replaceChildren(svg);
            else {
                button.textContent = '';
                if (button.appendChild)
                    button.appendChild(svg);
            }
            button.setAttribute('aria-pressed', String(dark));
            button.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式');
            button.title = dark ? '切换到' + modeLabel + '浅色' : '切换到' + modeLabel + '深色';
        }
        if (themeHubBtn) {
            var popOpen = Boolean(bgPopover && !bgPopover.hidden && !(bgPopover.classList && bgPopover.classList.contains('is-pop-closing')));
            themeHubBtn.classList.toggle('is-active', popOpen);
            themeHubBtn.setAttribute('aria-expanded', String(popOpen));
            themeHubBtn.title = '主题与界面设置（当前：' + modeLabel + ' · ' + toneLabel + '）';
        }
        if (themeModeSummary) {
            themeModeSummary.textContent = modeLabel + ' · ' + toneLabel;
        }
        if (frostedCardAlphaWrap) {
            frostedCardAlphaWrap.hidden = !frosted;
        }
        if (frostedPanelBlurWrap) {
            frostedPanelBlurWrap.hidden = !frosted;
        }
        if (simpleCardAlphaWrap) {
            simpleCardAlphaWrap.hidden = !simple;
        }
        if (ccLiquidTierBar) {
            ccLiquidTierBar.hidden = hideLiquidControls;
        }
        if (ccLiquidSliders) {
            ccLiquidSliders.hidden = hideLiquidControls;
        }
        if (bgStyleTabs) {
            var tabs = bgStyleTabs.querySelectorAll('[data-style-mode]');
            for (var i = 0; i < tabs.length; i++) {
                var active = tabs[i].getAttribute('data-style-mode') === styleMode;
                tabs[i].classList.toggle('is-active', active);
                tabs[i].setAttribute('aria-pressed', String(active));
            }
        }
        if (bgColorToneTabs) {
            var toneBtns = bgColorToneTabs.querySelectorAll('[data-color-tone]');
            for (var j = 0; j < toneBtns.length; j++) {
                var toneOn = toneBtns[j].getAttribute('data-color-tone') === curTone;
                toneBtns[j].classList.toggle('is-active', toneOn);
                toneBtns[j].setAttribute('aria-pressed', String(toneOn));
            }
        }
        var lgPanel = biliNode('lgTunerPop');
        if (hideLiquidControls && lgPanel && !lgPanel.hidden) {
            if (window.__lgPopover && typeof window.__lgPopover.close === 'function') {
                window.__lgPopover.close(lgPanel, biliNode('lgTunerBtn'));
            }
            else {
                lgPanel.hidden = true;
            }
        }
    }
    return { getSavedColorTheme, getCurrentStyleMode, syncUi };
}
function createThemeReaders(root) {
    function getSavedColorTheme() {
        try {
            var saved = localStorage.getItem('agy-hakimipara-theme');
            if (saved === 'light' || saved === 'google-light' || saved === 'google-frosted-light')
                return 'light';
            if (saved === 'dark' || saved === 'google-dark' || saved === 'google-frosted-dark')
                return 'dark';
        }
        catch (error) {
            globalThis.noteFallback?.('bilibili:lookup:getSavedColorTheme.getItem');
        }
        return root.dataset.theme === 'dark' ? 'dark' : 'light';
    }
    function getCurrentStyleMode() {
        var v = root.dataset.themeVariant || '';
        if (v === 'google-frosted-dark' || v === 'google-frosted-light')
            return 'frosted';
        if (v === 'google-dark' || v === 'google-light')
            return 'simple';
        return 'liquid';
    }
    return { getSavedColorTheme, getCurrentStyleMode };
}
