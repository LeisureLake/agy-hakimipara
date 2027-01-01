let configureGlassOptics;
{
    const glassNode = (id) => document.getElementById(id);
    let opts;
    let isEmbeddedClientPanel;
    let refreshDropletRimFilterScales;
    let hasUserSavedOptics = false;
    let opticsUserEdited = false;
    let opticsRemoteTimer = 0;
    let sdfCurvRebuildTimer = 0;
    let preferences;
    // ── 1. 多比例各向同性解析圆角矩形与 Apple iOS 26 凸水滴 SDF 位移贴图 + objectBoundingBox Retina 自适应 RGB 色散管线 ──
    let cachedSdfMaps = null;
    let cachedSdfCurvature = 1.0;
    let __lgSdf = window.__lgOpticsMath || {};
    let generateSliderDropletMapUrl = __lgSdf.generateSliderDropletMapUrl;
    let generateAnalyticalSdfMapUrl = __lgSdf.generateAnalyticalSdfMapUrl;
    let generateCapsuleSnellMapUrl = __lgSdf.generateCapsuleSnellMapUrl;
    function setFeImageHref(id, url) {
        if (!url)
            return;
        var el = glassNode(id);
        if (!el)
            return;
        el.setAttribute('href', url);
        el.setAttributeNS('http://www.w3.org/1999/xlink', 'href', url);
    }
    let feScaleNodeCache = Object.create(null);
    let lastTripletScales = Object.create(null);
    function setFeNodeScaleCached(id, valStr) {
        if (lastTripletScales[id] === valStr)
            return;
        var el = feScaleNodeCache[id];
        if (!el || !el.isConnected) {
            el = glassNode(id);
            if (el)
                feScaleNodeCache[id] = el;
        }
        if (el) {
            lastTripletScales[id] = valStr;
            el.setAttribute('scale', valStr);
        }
    }
    function setChromaticTripletScale(idR, idG, idB, baseScale, chroma) {
        var gVal = Math.max(0, baseScale);
        var rVal = Math.max(0, gVal * (1 - chroma));
        var bVal = Math.max(0, gVal * (1 + chroma));
        setFeNodeScaleCached(idR, rVal.toFixed(3));
        setFeNodeScaleCached(idG, gVal.toFixed(3));
        setFeNodeScaleCached(idB, bVal.toFixed(3));
    }
    let activeMaterialTier = 'regular';
    let lastOpticsBaseAttr = null;
    function detectActiveOpticsPreset() {
        var keys = ['regular', 'clear', 'prism'];
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var p = OPTICS_PRESETS[k];
            if (Math.abs(opts.frost - p.frost) <= 0.25 &&
                Math.abs(opts.rim - p.rim) <= 0.025 &&
                Math.abs(opts.vibrancy - p.vibrancy) <= 0.025 &&
                Math.abs(opts.cardOpacity - p.cardOpacity) <= 1) {
                return k;
            }
        }
        return '';
    }
    let lastRootOpticsVars = Object.create(null);
    let lastOpticsPresetAttr = null;
    let lastRimFilterSig = '';
    let cachedBackdropSvgSupport = null;
    function setRootOpticVar(rootStyle, prop, val) {
        if (!rootStyle || lastRootOpticsVars[prop] === val)
            return false;
        lastRootOpticsVars[prop] = val;
        rootStyle.setProperty(prop, val);
        return true;
    }
    function syncRootOpticalCssVars() {
        var rootEl = document.documentElement;
        var rootStyle = rootEl && rootEl.style;
        if (!rootStyle)
            return;
        var presetKey = detectActiveOpticsPreset();
        if (presetKey)
            activeMaterialTier = presetKey;
        var nextAttr = presetKey || 'custom';
        if (rootEl.dataset && lastOpticsPresetAttr !== nextAttr) {
            lastOpticsPresetAttr = nextAttr;
            rootEl.dataset.opticsPreset = nextAttr;
        }
        if (rootEl.dataset && lastOpticsBaseAttr !== activeMaterialTier) {
            lastOpticsBaseAttr = activeMaterialTier;
            rootEl.dataset.opticsBase = activeMaterialTier;
        }
        var curvStr = opts.curvature.toFixed(2);
        var vibStr = opts.vibrancy.toFixed(2);
        var dispStr = opts.disp.toFixed(3);
        setRootOpticVar(rootStyle, '--lg-curvature', curvStr);
        setRootOpticVar(rootStyle, '--lg-vibrancy', vibStr);
        setRootOpticVar(rootStyle, '--lg-disp', dispStr);
        setRootOpticVar(rootStyle, '--lg-disp-gain', (opts.disp / 0.42).toFixed(3));
        setRootOpticVar(rootStyle, '--lg-rim-gain', (opts.rim / 0.82).toFixed(3));
        syncGlassOpacity(rootStyle, opts, setRootOpticVar);
        var rimSig = curvStr + '|' + dispStr + '|' + String(opts.svgScale);
        if (lastRimFilterSig !== rimSig) {
            lastRimFilterSig = rimSig;
            refreshDropletRimFilterScales();
        }
    }
    let generateSegmentedDropletMapUrl = window.__lgOpticsMath && window.__lgOpticsMath.generateSegmentedDropletMapUrl;
    function buildCapsuleDisplacementMap(scaleOverride, rebuildMaps) {
        try {
            syncRootOpticalCssVars();
            var embeddedPanel = isEmbeddedClientPanel();
            var presetKey = detectActiveOpticsPreset();
            var baseScale = Number(scaleOverride !== undefined ? scaleOverride : opts.svgScale);
            if (!Number.isFinite(baseScale))
                baseScale = 22;
            var vibRatio = Math.max(0.55, Math.min(1.75, opts.vibrancy / 1.35));
            var satThumb = (2.05 * vibRatio).toFixed(2);
            var satSegDrop = (1.92 * vibRatio).toFixed(2);
            var satCap = (1.68 * vibRatio).toFixed(2);
            var satPill = (1.72 * vibRatio).toFixed(2);
            var satBar = (1.72 * vibRatio).toFixed(2);
            var satCard = (1.75 * vibRatio).toFixed(2);
            var satFallback = Math.round(192 * vibRatio) + '%';
            // 三档材质 + 实时用户雾度滑块（opts.frost 0~16px 直接驱动全站卡片、顶栏、侧边栏与底部 Dock 的模糊半径与饱和度）
            var tierKey = presetKey || activeMaterialTier || 'regular';
            if (tierKey === 'crystal')
                tierKey = 'prism';
            var frostPx = Math.max(0, Math.min(16, Number.isFinite(Number(opts.frost))
                ? Number(opts.frost)
                : tierKey === 'prism'
                    ? 3
                    : tierKey === 'clear'
                        ? 5
                        : 8));
            var cardBlurPx = Math.round(frostPx);
            var barBlurPx = Math.round(Math.max(2, frostPx * 1.75));
            var dockBlurPx = Math.round(Math.max(1.5, frostPx * 0.75) * 10) / 10;
            var satDock = (1.96 * vibRatio).toFixed(2);
            var pillBlurPx = Math.round(Math.max(2, frostPx));
            var capBlurPx = Math.round(Math.max(4, frostPx * 1.6));
            var rootStyleLive = document.documentElement && document.documentElement.style;
            if (rootStyleLive) {
                setRootOpticVar(rootStyleLive, '--lg-card-blur', cardBlurPx + 'px');
                setRootOpticVar(rootStyleLive, '--lg-bar-blur', barBlurPx + 'px');
                setRootOpticVar(rootStyleLive, '--lg-sidebar-blur', Math.round(Math.max(2, frostPx * 1.55) * 10) / 10 + 'px');
                setRootOpticVar(rootStyleLive, '--lg-dock-blur', dockBlurPx + 'px');
                setRootOpticVar(rootStyleLive, '--lg-bar-sat', Math.round(145 * vibRatio) + '%');
                setRootOpticVar(rootStyleLive, '--lg-sidebar-sat', Math.round(168 * vibRatio) + '%');
                setRootOpticVar(rootStyleLive, '--lg-dock-sat', Math.round(210 * vibRatio) + '%');
            }
            var curvBoost = 0.72 + opts.curvature * 0.28;
            var effScale = baseScale * curvBoost;
            var edgeBoost = tierKey === 'crystal' ? 1.64 : tierKey === 'prism' ? 1.46 : tierKey === 'clear' ? 1.3 : 1.14;
            var chroma = Math.max(0, Math.min(0.68, opts.disp * 0.78));
            var snellDockNode = glassNode('lgDispImgSnellDock');
            if (snellDockNode) {
                if (!cachedSdfMaps || !cachedSdfMaps.snellDock || rebuildMaps) {
                    cachedSdfCurvature = opts.curvature;
                    if (!cachedSdfMaps)
                        cachedSdfMaps = {};
                    cachedSdfMaps.snellDock = generateCapsuleSnellMapUrl(160, 44, opts.curvature);
                    setFeImageHref('lgDispImgSnellDock', cachedSdfMaps.snellDock);
                }
                setChromaticTripletScale('lgDispSnellDockR', 'lgDispSnellDockG', 'lgDispSnellDockB', (effScale * edgeBoost) / 360, 0);
            }
            if (cachedBackdropSvgSupport === null) {
                cachedBackdropSvgSupport = Boolean(window.CSS && CSS.supports && CSS.supports('backdrop-filter', 'url(#lg-disp-capsule) blur(4px)'));
            }
            if (!embeddedPanel && !refreshSdfMaps(rebuildMaps, effScale, chroma, edgeBoost))
                return;
            if (embeddedPanel || cachedBackdropSvgSupport) {
                const style = document.documentElement && document.documentElement.style;
                if (style)
                    syncGlassFilters(style, embeddedPanel, {
                        baseScale,
                        satThumb,
                        satFallback,
                        satSegDrop,
                        capBlurPx,
                        satCap,
                        pillBlurPx,
                        satPill,
                        barBlurPx,
                        satBar,
                        cardBlurPx,
                        satCard,
                        dockBlurPx,
                        satDock,
                    }, setRootOpticVar);
            }
        }
        catch (e) {
            globalThis.noteFallback?.('liquid-glass:fallback:buildCapsuleDisplacementMap.syncRootOpticalCssVars');
        }
    }
    function refreshSdfMaps(rebuildMaps, effScale, chroma, edgeBoost) {
        var imgEl = glassNode('lgDispImg');
        var dispEl = glassNode('lgDispNode');
        if (!imgEl || !dispEl)
            return;
        if (!cachedSdfMaps || !cachedSdfMaps.thumb || rebuildMaps) {
            cachedSdfCurvature = opts.curvature;
            cachedSdfMaps = {
                thumb: generateSliderDropletMapUrl(64, 40, opts.curvature),
                pill: generateSegmentedDropletMapUrl(96, 48, 0.82, opts.curvature),
                bar: generateAnalyticalSdfMapUrl(128, 32, 0.94, 0.06, opts.curvature),
                card: generateAnalyticalSdfMapUrl(112, 72, 0.24, 0.08, opts.curvature),
                snellDock: (cachedSdfMaps && cachedSdfMaps.snellDock) ||
                    generateAnalyticalSdfMapUrl(160, 40, 0.96, 0.04, opts.curvature),
            };
            setFeImageHref('lgDispImgThumb', cachedSdfMaps.thumb);
            setFeImageHref('lgDispImg', cachedSdfMaps.pill);
            setFeImageHref('lgDispImgBar', cachedSdfMaps.bar);
            setFeImageHref('lgDispImgCard', cachedSdfMaps.card);
            setFeImageHref('lgDispImgSnellDock', cachedSdfMaps.snellDock);
        }
        setChromaticTripletScale('lgDispThumbR', 'lgDispThumbG', 'lgDispThumbB', (effScale * 0.72) / 32, Math.min(0.72, chroma * 1.15));
        setChromaticTripletScale('lgDispNodeR', 'lgDispNode', 'lgDispNodeB', (effScale * 0.96) / 118, Math.min(0.72, chroma * 1.12));
        setChromaticTripletScale('lgDispBarR', 'lgDispBarG', 'lgDispBarB', (effScale * edgeBoost) / 560, 0);
        setChromaticTripletScale('lgDispCardR', 'lgDispCardG', 'lgDispCardB', (effScale * 0.92 * edgeBoost) / 420, 0);
        return true;
    }
    // ── 3. 顶栏光学实验室面板交互 + /api/ui-prefs 跨端持久化同步 ──
    let syncTunerUiFn = function () { };
    function scheduleRemoteOpticsSync(delayMs) {
        if (opticsRemoteTimer) {
            clearTimeout(opticsRemoteTimer);
            opticsRemoteTimer = 0;
        }
        if (typeof api !== 'function')
            return;
        var sendNow = function () {
            opticsRemoteTimer = 0;
            api('/api/ui-prefs', 'POST', { optics: preferences.getOpticsSnapshot() }).catch(error => { if (error?.name !== 'AbortError')
                globalThis.noteFallback?.('v5-glass-surface:write:opticsPreferences'); });
        };
        if (!delayMs || delayMs <= 0) {
            sendNow();
        }
        else {
            opticsRemoteTimer = setTimeout(sendNow, delayMs);
        }
    }
    function scheduleCurvatureMapRebuild() {
        if (sdfCurvRebuildTimer)
            clearTimeout(sdfCurvRebuildTimer);
        sdfCurvRebuildTimer = setTimeout(function () {
            sdfCurvRebuildTimer = 0;
            if (Math.abs(cachedSdfCurvature - opts.curvature) > 0.005) {
                buildCapsuleDisplacementMap(opts.svgScale, true);
            }
        }, 90);
    }
    let opticsInteractiveRaf = 0;
    let opticsLocalPersistTimer = 0;
    function flushOpticsLocalPersist() {
        if (opticsLocalPersistTimer) {
            clearTimeout(opticsLocalPersistTimer);
            opticsLocalPersistTimer = 0;
        }
        try {
            localStorage.setItem('agy-hakimi-optics', JSON.stringify(preferences.getOpticsSnapshot()));
        }
        catch (e) {
            globalThis.noteFallback?.('liquid-glass:fallback:flushOpticsLocalPersist.setItem');
        }
    }
    function scheduleOpticsLocalPersist(delayMs) {
        if (opticsLocalPersistTimer)
            clearTimeout(opticsLocalPersistTimer);
        opticsLocalPersistTimer = setTimeout(function () {
            opticsLocalPersistTimer = 0;
            try {
                localStorage.setItem('agy-hakimi-optics', JSON.stringify(preferences.getOpticsSnapshot()));
            }
            catch (e) {
                globalThis.noteFallback?.('liquid-glass:fallback:scheduleOpticsLocalPersist.setItem');
            }
        }, delayMs || 180);
    }
    function persistAndRefreshOptics(optsCfg) {
        var cfg = optsCfg || {};
        if (cfg.interactiveInput) {
            buildCapsuleDisplacementMap(opts.svgScale, false);
            syncTunerUiFn(cfg.skipInput || null);
            if (cfg.debounceCurvMap)
                scheduleCurvatureMapRebuild();
            if (cfg.persistLocal !== false)
                scheduleOpticsLocalPersist(180);
            if (!cfg.skipRemote)
                scheduleRemoteOpticsSync(220);
            if (!opticsInteractiveRaf) {
                opticsInteractiveRaf = requestAnimationFrame(function () {
                    opticsInteractiveRaf = 0;
                    if (typeof window.__lgWakeWebglOnce === 'function')
                        window.__lgWakeWebglOnce();
                    else if (typeof window.__lgRenderNow === 'function')
                        window.__lgRenderNow();
                });
            }
            return;
        }
        if (opticsInteractiveRaf) {
            cancelAnimationFrame(opticsInteractiveRaf);
            opticsInteractiveRaf = 0;
        }
        if (cfg.persistLocal !== false) {
            flushOpticsLocalPersist();
        }
        buildCapsuleDisplacementMap(opts.svgScale, Boolean(cfg.rebuildMaps));
        if (cfg.debounceCurvMap)
            scheduleCurvatureMapRebuild();
        syncTunerUiFn(cfg.skipInput || null);
        if (typeof window.__lgRenderNow === 'function')
            window.__lgRenderNow();
        if (!cfg.skipRemote) {
            scheduleRemoteOpticsSync(cfg.immediateRemote ? 0 : 220);
        }
    }
    function bindTuner() {
        window.__lgOptics = {
            presets: OPTICS_PRESETS,
            get: preferences.getOpticsSnapshot,
            getActivePreset: detectActiveOpticsPreset,
            apply: function (nextObj, cfg) {
                preferences.assignNormalizedOptics(nextObj);
                var rebuild = Boolean(cachedSdfMaps && Math.abs(cachedSdfCurvature - opts.curvature) > 0.005);
                persistAndRefreshOptics({
                    persistLocal: !cfg || cfg.persistLocal !== false,
                    skipRemote: Boolean(cfg && cfg.skipRemote),
                    immediateRemote: Boolean(cfg && cfg.immediateRemote),
                    rebuildMaps: rebuild,
                });
            },
            applyPreset: function (presetKey, cfg) {
                var normKey = String(presetKey || '').toLowerCase();
                if (normKey === 'crystal')
                    normKey = 'prism';
                var p = OPTICS_PRESETS[normKey];
                if (!p)
                    return false;
                activeMaterialTier = normKey;
                opticsUserEdited = true;
                window.__lgOptics.apply(p, {
                    persistLocal: !cfg || cfg.persistLocal !== false,
                    skipRemote: Boolean(cfg && cfg.skipRemote),
                    immediateRemote: !cfg || cfg.immediateRemote !== false,
                });
                return true;
            },
            applyFromRemote: function (remoteObj) {
                if (opticsUserEdited || !remoteObj || typeof remoteObj !== 'object')
                    return;
                var rNum = Number(remoteObj.refract);
                if (Number.isFinite(rNum)) {
                    activeMaterialTier = rNum < 1.33 ? 'regular' : rNum < 1.58 ? 'clear' : 'prism';
                }
                window.__lgOptics.apply(remoteObj, { skipRemote: true, persistLocal: true });
            },
            reset: function (cfg) {
                activeMaterialTier = 'regular';
                preferences.assignNormalizedOptics(DEFAULT_OPTICS);
                persistAndRefreshOptics({
                    persistLocal: true,
                    skipRemote: Boolean(cfg && cfg.skipRemote),
                    immediateRemote: true,
                    rebuildMaps: Boolean(cachedSdfMaps && Math.abs(cachedSdfCurvature - opts.curvature) > 0.005),
                });
            },
        };
        initCcVerticalSliders();
        bindGlassInputs();
    }
    function bindGlassInputs() {
        var inOpacity = glassNode('lgInOpacity');
        var inFrost = glassNode('lgInFrost');
        var inRim = glassNode('lgInRim');
        var inVib = glassNode('lgInVib');
        const presetWrap = glassNode('lgTunerPresets');
        var vOpacity = glassNode('lgValOpacity');
        var vFrost = glassNode('lgValFrost');
        var vRim = glassNode('lgValRim');
        var vVib = glassNode('lgValVib');
        var lastUiPreset = null;
        function setLabelIfChanged(el, txt) {
            if (el && el.__lastOptTxt !== txt) {
                el.__lastOptTxt = txt;
                el.textContent = txt;
            }
        }
        syncTunerUiFn = function (skipInput) {
            if (inOpacity && inOpacity !== skipInput)
                inOpacity.value = String(opts.cardOpacity);
            if (inFrost && inFrost !== skipInput)
                inFrost.value = String(opts.frost);
            if (inRim && inRim !== skipInput)
                inRim.value = String(opts.rim);
            if (inVib && inVib !== skipInput)
                inVib.value = String(opts.vibrancy);
            setLabelIfChanged(vOpacity, Math.round(opts.cardOpacity) + '%');
            setLabelIfChanged(vFrost, Math.round(opts.frost * 10) / 10 + 'px');
            setLabelIfChanged(vRim, opts.rim.toFixed(2));
            setLabelIfChanged(vVib, opts.vibrancy.toFixed(2));
            syncCcVSliderVisual(inOpacity);
            syncCcVSliderVisual(inFrost);
            syncCcVSliderVisual(inRim);
            syncCcVSliderVisual(inVib);
            var activePreset = detectActiveOpticsPreset();
            var displayPreset = activePreset || 'custom';
            if (lastUiPreset !== displayPreset && presetWrap && presetWrap.children) {
                lastUiPreset = displayPreset;
                for (var pi = 0; pi < presetWrap.children.length; pi++) {
                    var pb = presetWrap.children[pi];
                    if (!pb || !pb.dataset)
                        continue;
                    var pk = pb.dataset.opticsPreset || (pb.getAttribute && pb.getAttribute('data-optics-preset')) || '';
                    if (!pk)
                        continue;
                    var matched = pk === displayPreset;
                    if (pb.classList)
                        pb.classList.toggle('is-active', matched);
                    if (pb.setAttribute)
                        pb.setAttribute('aria-pressed', matched ? 'true' : 'false');
                }
                if (presetWrap.__lgSeg && typeof presetWrap.__lgSeg.sync === 'function') {
                    presetWrap.__lgSeg.sync({ immediate: false });
                }
            }
        };
        syncTunerUiFn();
        if (presetWrap) {
            var handlePresetSelect = function (btn) {
                if (!btn)
                    return;
                var pk = (btn.dataset && btn.dataset.opticsPreset) ||
                    (btn.getAttribute && btn.getAttribute('data-optics-preset')) ||
                    '';
                if (!pk)
                    return;
                if (pk === 'custom') {
                    lastUiPreset = 'custom';
                    var kids = presetWrap.querySelectorAll
                        ? presetWrap.querySelectorAll('.lg-tuner-preset')
                        : [];
                    for (var ci = 0; ci < kids.length; ci++) {
                        var on = kids[ci] === btn;
                        if (kids[ci].classList)
                            kids[ci].classList.toggle('is-active', on);
                        if (typeof kids[ci].setAttribute === 'function')
                            kids[ci].setAttribute('aria-pressed', on ? 'true' : 'false');
                    }
                    if (presetWrap.__lgSeg && typeof presetWrap.__lgSeg.sync === 'function') {
                        presetWrap.__lgSeg.sync({ immediate: false });
                    }
                    return;
                }
                window.__lgOptics.applyPreset(pk, { immediateRemote: true });
            };
            presetWrap.addEventListener('click', function (ev) {
                var t = ev && ev.target;
                const btn = t && t.closest ? t.closest('.lg-tuner-preset') : t;
                handlePresetSelect(btn);
            });
            if (typeof window.mountLiquidSegmented === 'function' && !presetWrap.__lgSeg) {
                window.mountLiquidSegmented(presetWrap, {
                    itemSelector: '.lg-tuner-preset',
                    activeClass: 'is-active',
                    onPick: handlePresetSelect,
                });
            }
        }
        bindGlassPanel(presetWrap, inOpacity, inFrost, inRim, inVib);
    }
    function bindGlassPanel(presetWrap, inOpacity, inFrost, inRim, inVib) {
        const ccFitTabs = glassNode('customBgFitTabs');
        if (ccFitTabs && typeof window.mountLiquidSegmented === 'function' && !ccFitTabs.__lgSeg) {
            window.mountLiquidSegmented(ccFitTabs, {
                itemSelector: '.bg-fit-tab',
                activeClass: 'is-active',
                onPick: function (btn) {
                    if (btn && typeof btn.click === 'function')
                        btn.click();
                },
            });
            ccFitTabs.addEventListener('click', function () {
                if (ccFitTabs.__lgSeg && typeof ccFitTabs.__lgSeg.sync === 'function') {
                    requestAnimationFrame(function () {
                        ccFitTabs.__lgSeg.sync({ immediate: false });
                    });
                }
            });
        }
        const ccPopEl = glassNode('bgSettingsPopover');
        if (ccPopEl && typeof MutationObserver === 'function') {
            new MutationObserver(function () {
                if (!ccPopEl.hidden) {
                    requestAnimationFrame(function () {
                        if (presetWrap && presetWrap.__lgSeg && typeof presetWrap.__lgSeg.sync === 'function') {
                            presetWrap.__lgSeg.sync({ immediate: true });
                        }
                        if (ccFitTabs && ccFitTabs.__lgSeg && typeof ccFitTabs.__lgSeg.sync === 'function') {
                            ccFitTabs.__lgSeg.sync({ immediate: true });
                        }
                    });
                }
            }).observe(ccPopEl, { attributes: true, attributeFilter: ['hidden'] });
        }
        function bindCcOpticInput(el, handler) {
            if (!el)
                return;
            el.addEventListener('input', function () {
                opticsUserEdited = true;
                handler(this.value);
                persistAndRefreshOptics({ interactiveInput: true, skipInput: this });
            });
            el.addEventListener('change', function () {
                flushOpticsLocalPersist();
            });
        }
        bindCcOpticInput(inOpacity, function (val) {
            preferences.assignNormalizedOptics({ cardOpacity: val });
        });
        bindCcOpticInput(inFrost, function (val) {
            preferences.assignNormalizedOptics({ frost: val });
        });
        bindCcOpticInput(inRim, function (val) {
            var r = preferences.clampOptFloat(val, 0, 1.5, 2, 0.82);
            preferences.assignNormalizedOptics({ rim: r, disp: preferences.clampOptFloat(r * 0.48, 0, 0.85, 2, 0.32) });
        });
        bindCcOpticInput(inVib, function (val) {
            preferences.assignNormalizedOptics({ vibrancy: val });
        });
        var resetBtn = glassNode('lgTunerReset');
        if (resetBtn)
            resetBtn.addEventListener('click', function () {
                opticsUserEdited = true;
                window.__lgOptics.reset({ skipRemote: false });
            });
    }
    configureGlassOptics = function (env) {
        const { isLowPowerHardware } = env;
        isEmbeddedClientPanel = env.isEmbeddedClientPanel;
        opts = { ...DEFAULT_OPTICS };
        preferences = createGlassPreferences(opts);
        try {
            var savedOpts = JSON.parse(localStorage.getItem('agy-hakimi-optics') || 'null');
            if (savedOpts && typeof savedOpts === 'object') {
                hasUserSavedOptics = true;
                preferences.assignNormalizedOptics(savedOpts);
            }
        }
        catch (e) {
            globalThis.noteFallback?.('liquid-glass:lookup:initTrueLiquidGlassEngine.parse');
        }
        if (window.__hydratedUiOptics && typeof window.__hydratedUiOptics === 'object') {
            hasUserSavedOptics = true;
            preferences.assignNormalizedOptics(window.__hydratedUiOptics);
        }
        if (isLowPowerHardware && !hasUserSavedOptics) {
            preferences.assignNormalizedOptics({ svgScale: 10, frost: 6, disp: 0.16 });
            opts.mag = 0;
        }
        refreshDropletRimFilterScales = setupDropletLens(env, opts);
        buildCapsuleDisplacementMap(opts.svgScale, false);
        return { opts, bindTuner };
    };
}
const NAV_CAPTURE_MARGIN = 18;
const NAV_WALLPAPER_SHADER = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D photo;
  uniform vec2 extent;
  uniform vec4 material; // dark theme, scrim, frost spread, curvature
  uniform vec2 finish;   // saturation and dispersion
  vec3 readAt(vec2 point) {
    return texture2D(photo, (point + ${NAV_CAPTURE_MARGIN}.0) / (extent + ${NAV_CAPTURE_MARGIN * 2}.0)).rgb;
  }
  void main() {
    vec2 p = vec2(vUv.x, 1.0-vUv.y) * extent;
    vec2 center = extent * .5;
    float radius = min(26.0, min(center.x,center.y));
    vec2 q = p - center;
    vec2 edge = q - clamp(q, radius-center, center-radius);
    float edgeLength = length(edge);
    float depth = max(0.0, radius-edgeLength);
    float bevel = max(0.,1.-depth/13.);
    float bend = bevel*bevel*(3.-2.*bevel);
    vec2 normal = edge/max(1.0,edgeLength);
    float travel = bevel*bevel*(.72+.28*bevel);
    vec2 sampleAt = p - normal*(travel*10.0*material.w);
    vec2 axis = vec2(material.z,0.0);
    vec3 haze = readAt(sampleAt-axis) + readAt(sampleAt+axis)
              + readAt(sampleAt-axis.yx) + readAt(sampleAt+axis.yx);
    vec3 sharp = readAt(sampleAt);
    if (bend > 0.0 && finish.y != 0.) {
      vec2 split = normal*(finish.y*bend);
      sharp.r = readAt(sampleAt-split).r;
      sharp.b = readAt(sampleAt+split).b;
    }
    vec3 color = mix(haze*.25, sharp, .27+.45*bend);
    vec3 tint = mix(vec3(.96,.98,1.),vec3(.035,.066,.14),material.x);
    color = mix(vec3(dot(color,vec3(.22,.70,.08))),color,finish.x);
    // Compress the brightest wallpaper detail behind light labels and
    // darken the rim slightly on white backgrounds, without GPU readback.
    float light = smoothstep(.60,.98,dot(color,vec3(.22,.70,.08)));
    color = mix(color,tint,min(1.,.43+.51*material.y+.14*material.x*light));
    float key = max(0.,dot(normal,vec2(-.48,-.877)));
    float lip = 1.-smoothstep(.0,1.55,depth);
    float shoulder = 1.-smoothstep(.0,4.8,depth);
    float gleam = lip*(.045+.12*key*key+.04*abs(normal.y))+.026*key*shoulder;
    color *= 1.-.055*(shoulder-lip)*(1.-.55*key);
    gl_FragColor = vec4(mix(color,vec3(1.),gleam*(1.-.42*light)),1.);
  }`;
function createNavWallpaperPainter(surface, strip) {
    const optics = window.__lgOpticsMath;
    const root = document.documentElement;
    const margin = NAV_CAPTURE_MARGIN;
    const gl = surface.getContext('webgl', {
        antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'low-power',
    });
    const crop = strip.getContext('2d', { alpha: false });
    if (!gl || !crop)
        return null;
    const program = optics.createProg(gl, optics.VS_FULL, NAV_WALLPAPER_SHADER);
    if (!program)
        return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const extent = gl.getUniformLocation(program, 'extent');
    const material = gl.getUniformLocation(program, 'material');
    const finish = gl.getUniformLocation(program, 'finish');
    const layout = (box, low) => {
        const scale = low ? .75 : 1;
        const width = Math.round(box.width * scale), height = Math.round(box.height * scale);
        if (surface.width !== width || surface.height !== height || !strip.width) {
            surface.width = width;
            surface.height = height;
            strip.width = Math.ceil((box.width + margin * 2) * scale * .5);
            strip.height = Math.ceil((box.height + margin * 2) * scale * .5);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, strip.width, strip.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        surface.style.width = box.width + 'px';
        surface.style.height = box.height + 'px';
        gl.viewport(0, 0, width, height);
        gl.uniform2f(extent, box.width, box.height);
        const style = getComputedStyle(root);
        const value = (key, fallback) => parseFloat(style.getPropertyValue(key) || String(fallback));
        const dark = root.dataset.theme === 'dark';
        const blur = value('--custom-bg-blur', 0);
        gl.uniform4f(material, +dark, value('--custom-bg-scrim-alpha', .28), 4.5, Math.min(1.4, value('--lg-curvature', 1)));
        gl.uniform2f(finish, Math.min(1.6, value('--lg-vibrancy', 1.2)), value('--lg-disp', .32) * 5);
        crop.fillStyle = dark ? '#0c142a' : '#f7faff';
        crop.filter = blur > 0 ? 'blur(' + blur * scale * .5 + 'px)' : 'none';
    };
    const draw = (src, rect) => {
        const filter = crop.filter;
        if (filter !== 'none')
            crop.filter = 'none';
        crop.fillRect(0, 0, strip.width, strip.height);
        if (filter !== 'none')
            crop.filter = filter;
        crop.drawImage(src, ...rect, 0, 0, strip.width, strip.height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, strip);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (surface.hidden)
            surface.hidden = false;
    };
    return { layout, draw };
}
function navWallpaperCrop(src, box) {
    const margin = NAV_CAPTURE_MARGIN;
    const bounds = src.getBoundingClientRect();
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src.naturalWidth;
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src.naturalHeight;
    const fit = getComputedStyle(src).objectFit;
    const scale = (fit === 'contain' ? Math.min : Math.max)(bounds.width / w, bounds.height / h);
    if (!w || !h || !scale)
        return null;
    return [
        (box.left - margin - bounds.left - bounds.width / 2) / scale + w / 2,
        (box.top - margin - bounds.top - bounds.height / 2) / scale + h / 2,
        (box.width + margin * 2) / scale, (box.height + margin * 2) / scale,
    ];
}
// The dock only needs the strip under its viewport. Crop before upload so a 4K
// wallpaper never requires a second full-size GL texture or a framebuffer read.
(function mountNavWallpaper() {
    const nav = document.getElementById('mainNav');
    const stage = document.getElementById('customBgLayer');
    const optics = window.__lgOpticsMath;
    if (!nav || !stage || !optics?.createProg || typeof ResizeObserver !== 'function')
        return;
    const root = document.documentElement;
    const surface = document.createElement('canvas');
    surface.className = 'nav-glass-base';
    surface.setAttribute('aria-hidden', 'true');
    surface.hidden = true;
    const strip = document.createElement('canvas');
    strip.width = 0;
    function activeMedia() {
        const data = root.dataset;
        if (document.hidden || innerWidth < 861 || data.hasCustomBg !== '1' ||
            data.themeVariant?.startsWith('google-') || data.reducedTransparency === '1' ||
            root.classList.contains('lg-reduced-transparency') || !nav?.isConnected)
            return null;
        if (stage?.querySelector('#customBgWebFrame:not([hidden])'))
            return null;
        return stage?.querySelector('#customBgVideo:not([hidden])') ??
            stage?.querySelector('#customBgImg:not([hidden])');
    }
    let painter;
    let pending = 0, videoFrame = 0;
    let playback = null;
    function cancel() {
        if (pending)
            cancelAnimationFrame(pending);
        if (videoFrame)
            playback?.cancelVideoFrameCallback(videoFrame);
        pending = videoFrame = 0;
        playback = null;
    }
    function anchor() {
        surface.style.transform = 'translateY(' + (nav?.scrollTop || 0) + 'px)';
    }
    function refresh() {
        pending = 0;
        const src = activeMedia();
        if (!src || !nav || !nav.clientWidth || !nav.clientHeight) {
            surface.hidden = true;
            return;
        }
        const box = nav.getBoundingClientRect();
        const rect = navWallpaperCrop(src, box);
        if (!rect) {
            surface.hidden = true;
            return;
        }
        const low = root.dataset.lgPowerMode === 'low-power';
        if (painter === undefined)
            painter = createNavWallpaperPainter(surface, strip);
        if (!painter)
            return;
        if (!surface.isConnected)
            nav.prepend(surface);
        anchor();
        painter.layout(box, low);
        let last = -Infinity;
        function paint(now) {
            if (!src || !rect || !painter)
                return;
            try {
                painter.draw(src, rect);
                last = now;
            }
            catch {
                // A cross-origin resource must never taint the next wallpaper.
                strip.width = strip.width;
                surface.hidden = true;
                cancel();
                globalThis.noteFallback?.('liquid-glass:nav-wallpaper:unreadable');
            }
        }
        paint(performance.now());
        if (surface.hidden || !(src instanceof HTMLVideoElement) || src.paused)
            return;
        playback = src;
        const tick = (now) => {
            if (playback !== src || document.hidden || src.paused)
                return;
            if (now - last >= (low ? 65 : 32))
                paint(now);
            if (playback)
                videoFrame = src.requestVideoFrameCallback(tick);
        };
        if (typeof src.requestVideoFrameCallback === 'function')
            videoFrame = src.requestVideoFrameCallback(tick);
    }
    function queue() {
        cancel();
        if (!document.hidden)
            pending = requestAnimationFrame(refresh);
    }
    surface.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        cancel();
        surface.hidden = true;
        painter = null;
    });
    surface.addEventListener('webglcontextrestored', () => {
        painter = undefined;
        surface.width = 0;
        queue();
    });
    nav.addEventListener('scroll', anchor, { passive: true });
    new ResizeObserver(queue).observe(nav);
    // Optical settings can change without a preset or a new wallpaper.
    const materialKey = () => ['--custom-bg-blur', '--custom-bg-scrim-alpha', '--lg-disp', '--lg-vibrancy', '--lg-curvature']
        .map(key => root.style.getPropertyValue(key)).join('/');
    let previousMaterial = materialKey();
    new MutationObserver(() => {
        if (root.dataset.hasCustomBg !== '1')
            return;
        const next = materialKey();
        if (next !== previousMaterial) {
            previousMaterial = next;
            queue();
        }
    }).observe(root, { attributes: true, attributeFilter: ['style'] });
    new MutationObserver(queue).observe(stage, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'hidden'],
    });
    new MutationObserver(queue).observe(root, { attributes: true, attributeFilter: [
            'data-has-custom-bg', 'data-theme', 'data-theme-variant', 'data-custom-bg-fit',
            'data-reduced-transparency', 'data-lg-power-mode', 'data-optics-preset', 'class',
        ] });
    for (const event of ['load', 'loadeddata', 'playing', 'pause', 'seeked', 'emptied', 'resize']) {
        stage.addEventListener(event, queue, true);
    }
    stage.addEventListener('timeupdate', event => {
        if (event.target instanceof HTMLVideoElement && !('requestVideoFrameCallback' in event.target))
            queue();
    }, true);
    window.addEventListener('resize', queue);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('pageshow', queue);
    document.addEventListener('visibilitychange', queue);
    queue();
})();
