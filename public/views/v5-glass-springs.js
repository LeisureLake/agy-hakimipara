let bindGlassSprings;
{
    let env;
    const isGoogleDarkTheme = () => env.isGoogleDarkTheme();
    const isMagneticDisabled = () => env.isMagneticDisabled();
    let vlWrap = document.getElementById('lgVolumetric');
    function emitVolumetricLight(btn) {
        if (env.reducedMotion || isGoogleDarkTheme() || !vlWrap || !btn || !btn.getBoundingClientRect)
            return;
        if (document.querySelector &&
            document.querySelector('.modal-overlay.open, .cat-modal-backdrop:not([hidden])'))
            return;
        var r = btn.getBoundingClientRect();
        if (r.width < 10 || r.height < 10)
            return;
        vlWrap.style.left = Math.round(r.left + r.width / 2) + 'px';
        vlWrap.style.top = Math.round(r.top + r.height / 2) + 'px';
        var sx = Math.max(0.18, (r.width * 2.6) / 900).toFixed(3);
        var sy = Math.max(0.14, (r.height * 2.6) / 900).toFixed(3);
        vlWrap.style.transform = 'scale(' + sx + ',' + sy + ')';
        vlWrap.classList.remove('is-playing');
        void vlWrap.offsetWidth;
        vlWrap.classList.add('is-playing');
    }
    // 二阶欠阻尼胡克弹簧求解器：统一赋能右侧全部独立按钮、模式选择卡、基座模型卡、指标链接卡、预设卡与人格项
    // （已挂载液态玻璃滑动胶囊的 #mainNav.has-lg-nav-thumb 与 .has-lg-thumb 轨道内选项不再叠加按钮框按压底影，严格遵循 Apple 无底框水滴滑轨规范）
    let SPRING_CARD_BTN_SEL = '.mode-row > button, .ms-model-card, .ms-scope-item, .ov-live-item, .metric-link, .ob-preset-card, .v2-preset-card, .ob-mode-tabs > button, .persona-item';
    let CARD_EASE_OUT_SEL = '.card, .ms-effort-pill, .v2-tool-item';
    function isSliderTrackManagedButton(el) {
        var p = el && el.parentElement;
        var depth = 0;
        while (p && depth < 4) {
            if (p.classList && typeof p.classList.contains === 'function') {
                if (p.classList.contains('has-lg-nav-thumb') || p.classList.contains('has-lg-thumb'))
                    return true;
            }
            p = p.parentElement;
            depth += 1;
        }
        return false;
    }
    function isCardEaseElement(el) {
        return Boolean((el && el.matches && el.matches(CARD_EASE_OUT_SEL)) || isSliderTrackManagedButton(el));
    }
    let springStates = new WeakMap();
    let activeSprings = new Set();
    let springRaf = 0;
    let springLastT = 0;
    let hoveredSpringEl = null;
    let pressedSpringEl = null;
    let pressedCardGlowEl = null;
    let PRESS_AFTERGLOW_MS = 240;
    let pressAfterglowTimers = new WeakMap();
    let capsuleGlowTimers = new WeakMap();
    let CONCENTRIC_INLINE_BTN_SEL = '.mem-sub-tab, .v2-hub-tabs > button, .v2-hub-filters > button, .mem-filter-pill, .live-outcome-chip, .mem-star-zoom-btn, .mem-star-zoom-readout, .mem-tag-chip > button, .bg-tone-tab, .bg-fit-tab, .text-button, .bg-slider-inline-reset, .lg-media-capsule > button, .lg-seg-pills > button, .lg-tag-seg > button, .sess-detail-chevron, .sess-drawer-close';
    function resolveParentCapsuleGroup(el) {
        var p = el && el.parentElement;
        if (!p || !p.classList || typeof p.classList.contains !== 'function')
            return null;
        if (p.classList.contains('lg-capsule-group') ||
            p.classList.contains('lg-media-capsule') ||
            p.classList.contains('lg-seg-pills') ||
            p.classList.contains('lg-tag-seg')) {
            return p;
        }
        return null;
    }
    function isConcentricInlineControl(el) {
        if (!el)
            return false;
        if (resolveParentCapsuleGroup(el))
            return true;
        return Boolean(el.matches && el.matches(CONCENTRIC_INLINE_BTN_SEL));
    }
    function setPressSpecularCoords(el, clientX, clientY) {
        if (!el || !el.getBoundingClientRect || !el.style)
            return;
        var prevTid = pressAfterglowTimers.get(el);
        if (prevTid) {
            clearTimeout(prevTid);
            pressAfterglowTimers.delete(el);
        }
        if (el.classList)
            el.classList.remove('is-press-afterglow');
        var r = el.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0)
            return;
        var px = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
        var py = Math.max(0, Math.min(100, ((clientY - r.top) / r.height) * 100));
        el.style.setProperty('--press-x', px.toFixed(1) + '%');
        el.style.setProperty('--press-y', py.toFixed(1) + '%');
        el.style.setProperty('--press-boost', '1');
        const capGroup = resolveParentCapsuleGroup(el);
        if (capGroup && capGroup.getBoundingClientRect && capGroup.style) {
            var prevCapTid = capsuleGlowTimers.get(capGroup);
            if (prevCapTid) {
                clearTimeout(prevCapTid);
                capsuleGlowTimers.delete(capGroup);
            }
            var gr = capGroup.getBoundingClientRect();
            if (gr && gr.width > 0 && gr.height > 0) {
                var gx = Math.max(0, Math.min(100, ((clientX - gr.left) / gr.width) * 100));
                var gy = Math.max(0, Math.min(100, ((clientY - gr.top) / gr.height) * 100));
                capGroup.style.setProperty('--cap-press-x', gx.toFixed(1) + '%');
                capGroup.style.setProperty('--cap-press-y', gy.toFixed(1) + '%');
            }
            capGroup.classList.remove('is-capsule-afterglow');
            capGroup.classList.add('is-capsule-pressing');
        }
    }
    function clearPressSpecularCoords(el) {
        if (!el || !el.style)
            return;
        el.style.removeProperty('--press-boost');
        var prevTid = pressAfterglowTimers.get(el);
        if (prevTid) {
            clearTimeout(prevTid);
            pressAfterglowTimers.delete(el);
        }
        const capGroup = resolveParentCapsuleGroup(el);
        if (env.reducedMotion || isGoogleDarkTheme()) {
            if (el.classList)
                el.classList.remove('is-press-afterglow');
            el.style.removeProperty('--press-x');
            el.style.removeProperty('--press-y');
            if (capGroup) {
                capGroup.classList.remove('is-capsule-pressing', 'is-capsule-afterglow');
                if (capGroup.style) {
                    capGroup.style.removeProperty('--cap-press-x');
                    capGroup.style.removeProperty('--cap-press-y');
                }
            }
            return;
        }
        if (el.classList)
            el.classList.add('is-press-afterglow');
        var tid = setTimeout(function () {
            pressAfterglowTimers.delete(el);
            if (el.classList)
                el.classList.remove('is-press-afterglow');
            el.style.removeProperty('--press-x');
            el.style.removeProperty('--press-y');
        }, PRESS_AFTERGLOW_MS);
        pressAfterglowTimers.set(el, tid);
        if (capGroup) {
            var prevCapTid = capsuleGlowTimers.get(capGroup);
            if (prevCapTid)
                clearTimeout(prevCapTid);
            capGroup.classList.remove('is-capsule-pressing');
            capGroup.classList.add('is-capsule-afterglow');
            var ctid = setTimeout(function () {
                capsuleGlowTimers.delete(capGroup);
                capGroup.classList.remove('is-capsule-afterglow');
                if (capGroup.style) {
                    capGroup.style.removeProperty('--cap-press-x');
                    capGroup.style.removeProperty('--cap-press-y');
                }
            }, PRESS_AFTERGLOW_MS);
            capsuleGlowTimers.set(capGroup, ctid);
        }
    }
    function getSpringProfile(el) {
        if (isConcentricInlineControl(el)) {
            return {
                k: 580,
                c: 42.0,
                hover: { tx: 0, ty: 0, sx: 1.0, sy: 1.0, magX: 0, magY: 0 },
                hoverKick: { vy: 0, vsx: 0, vsy: 0 },
                press: { tx: 0, ty: 0, sx: 0.94, sy: 0.94 },
                downVel: { vx: 0, vy: 0, vsx: -0.36, vsy: -0.36 },
                upVel: { vx: 0, vy: 0, vsx: 0.42, vsy: 0.42 },
            };
        }
        if (el.classList && el.classList.contains('nav-item')) {
            return {
                k: 480,
                c: 17.8,
                hover: { tx: 4.5, ty: 0, sx: 1.025, sy: 1.025, magX: 2.2, magY: 1.4 },
                hoverKick: { vy: -16, vsx: 0.24, vsy: 0.24 },
                press: { tx: 2.0, ty: 1.0, sx: 0.962, sy: 0.93 },
                downVel: { vx: -22, vy: 26, vsx: -0.95, vsy: -1.35 },
                upVel: { vx: 78, vy: -28, vsx: 1.65, vsy: 2.05 },
            };
        }
        if (el.classList && el.classList.contains('aq-select-option')) {
            return {
                k: 520,
                c: 14.8,
                hover: { tx: 2.0, ty: -0.6, sx: 1.022, sy: 1.036, magX: 1.4, magY: 1.2 },
                hoverKick: { vy: -18, vsx: 0.24, vsy: 0.38 },
                press: { tx: 1.0, ty: 1.4, sx: 1.032, sy: 0.925 },
                downVel: { vx: 0, vy: 46, vsx: 0.72, vsy: -1.95 },
                upVel: { vx: 24, vy: -96, vsx: -0.82, vsy: 2.75 },
            };
        }
        if (el.classList && el.classList.contains('aq-select-trigger')) {
            return {
                k: 540,
                c: 28.0,
                hover: { tx: 0, ty: -0.6, sx: 1.008, sy: 1.01, magX: 0.4, magY: 0.3 },
                hoverKick: { vy: -8, vsx: 0.08, vsy: 0.1 },
                press: { tx: 0, ty: 0.8, sx: 0.985, sy: 0.976 },
                downVel: { vx: 0, vy: 28, vsx: -0.32, vsy: -0.55 },
                upVel: { vx: 0, vy: -48, vsx: 0.42, vsy: 0.68 },
            };
        }
        if (el.classList && el.classList.contains('mem-member-item')) {
            return {
                k: 520,
                c: 26.5,
                hover: { tx: 0, ty: -1.0, sx: 1.01, sy: 1.012, magX: 0.6, magY: 0.5 },
                hoverKick: { vy: -12, vsx: 0.1, vsy: 0.14 },
                press: { tx: 0, ty: 1.0, sx: 0.984, sy: 0.974 },
                downVel: { vx: 0, vy: 32, vsx: -0.35, vsy: -0.65 },
                upVel: { vx: 0, vy: -56, vsx: 0.45, vsy: 0.78 },
            };
        }
        if (el.tagName === 'BUTTON' && el.closest && el.closest('.search-results')) {
            return {
                k: 540,
                c: 28.0,
                hover: { tx: 0, ty: -1.0, sx: 1.01, sy: 1.012, magX: 0.5, magY: 0.4 },
                hoverKick: { vy: -12, vsx: 0.1, vsy: 0.14 },
                press: { tx: 0, ty: 1.0, sx: 0.985, sy: 0.985 },
                downVel: { vx: 0, vy: 32, vsx: -0.38, vsy: -0.38 },
                upVel: { vx: 0, vy: -58, vsx: 0.44, vsy: 0.44 },
            };
        }
        if (el.classList && el.classList.contains('ov-ch-row')) {
            return {
                k: 520,
                c: 24.5,
                hover: { tx: 0, ty: -1.4, sx: 1.018, sy: 1.022, magX: 1.8, magY: 1.2 },
                hoverKick: { vy: -18, vsx: 0.18, vsy: 0.22 },
                press: { tx: 0, ty: 1.2, sx: 0.978, sy: 0.962 },
                downVel: { vx: 0, vy: 38, vsx: -0.45, vsy: -0.95 },
                upVel: { vx: 0, vy: -76, vsx: 0.58, vsy: 1.15 },
            };
        }
        if (el.matches && el.matches(SPRING_CARD_BTN_SEL)) {
            return {
                k: 490,
                c: 23.5,
                hover: { tx: 0, ty: -2.4, sx: 1.02, sy: 1.02, magX: 2.8, magY: 1.8 },
                hoverKick: { vy: -22, vsx: 0.24, vsy: 0.24 },
                press: { tx: 0, ty: 1.6, sx: 0.982, sy: 0.968 },
                downVel: { vx: 0, vy: 44, vsx: -0.48, vsy: -0.95 },
                upVel: { vx: 0, vy: -88, vsx: 0.62, vsy: 1.18 },
            };
        }
        return {
            k: 500,
            c: 16.5,
            hover: { tx: 0, ty: -2.2, sx: 1.048, sy: 1.048, magX: 4.0, magY: 2.6 },
            hoverKick: { vy: -28, vsx: 0.36, vsy: 0.36 },
            press: { tx: 0, ty: 2.2, sx: 1.075, sy: 0.885 },
            downVel: { vx: 0, vy: 68, vsx: 1.35, vsy: -2.15 },
            upVel: { vx: 0, vy: -128, vsx: -1.85, vsy: 2.95 },
        };
    }
    function ensureSpring(el) {
        var st = springStates.get(el);
        if (!st) {
            st = {
                el: el,
                prof: getSpringProfile(el),
                tx: 0,
                ty: 0,
                sx: 1,
                sy: 1,
                vx: 0,
                vy: 0,
                vsx: 0,
                vsy: 0,
                ttx: 0,
                tty: 0,
                tsx: 1,
                tsy: 1,
                magOx: 0,
                magOy: 0,
                hovered: false,
                pressed: false,
            };
            springStates.set(el, st);
        }
        else {
            st.prof = getSpringProfile(el);
        }
        return st;
    }
    function syncSpringTarget(st) {
        var p = st.prof;
        if (st.pressed) {
            st.ttx = p.press.tx + st.magOx * 0.35;
            st.tty = p.press.ty + st.magOy * 0.35;
            st.tsx = p.press.sx;
            st.tsy = p.press.sy;
        }
        else if (st.hovered) {
            st.ttx = p.hover.tx + st.magOx;
            st.tty = p.hover.ty + st.magOy;
            st.tsx = p.hover.sx;
            st.tsy = p.hover.sy;
        }
        else {
            st.ttx = 0;
            st.tty = 0;
            st.tsx = 1;
            st.tsy = 1;
        }
    }
    function wakeSpring(st) {
        if (env.reducedMotion || isMagneticDisabled() || !st || !st.el)
            return;
        activeSprings.add(st);
        if (!springRaf) {
            springLastT = performance.now();
            springRaf = requestAnimationFrame(stepSprings);
        }
    }
    function resetAllSprings() {
        if (springRaf) {
            cancelAnimationFrame(springRaf);
            springRaf = 0;
        }
        hoveredSpringEl = null;
        pressedSpringEl = null;
        if (pressedCardGlowEl) {
            pressedCardGlowEl.removeAttribute('data-card-pressed');
            pressedCardGlowEl.__lgLastLitO = '0';
            pressedCardGlowEl.style.setProperty('--lit-o', '0');
            pressedCardGlowEl = null;
        }
        activeSprings.forEach(function (st) {
            if (st.el) {
                st.el.style.transform = '';
                st.el.removeAttribute('data-spring-pressed');
                clearPressSpecularCoords(st.el);
            }
            st.tx = 0;
            st.ty = 0;
            st.sx = 1;
            st.sy = 1;
            st.vx = 0;
            st.vy = 0;
            st.vsx = 0;
            st.vsy = 0;
            st.magOx = 0;
            st.magOy = 0;
            st.hovered = false;
            st.pressed = false;
        });
        activeSprings.clear();
    }
    function stepSprings(now) {
        var rawDt = (now - springLastT) / 1000;
        springLastT = now;
        var dt = Math.min(0.032, Math.max(0.001, rawDt || 0.016));
        var subDt = dt * 0.5;
        activeSprings.forEach(function (st) {
            var el = st.el;
            if (!el || !el.isConnected || el.disabled) {
                if (el) {
                    el.style.transform = '';
                    el.removeAttribute('data-spring-pressed');
                }
                st.hovered = false;
                st.pressed = false;
                activeSprings.delete(st);
                return;
            }
            var k = st.prof.k;
            var c = st.prof.c;
            for (var step = 0; step < 2; step++) {
                st.vx += (-k * (st.tx - st.ttx) - c * st.vx) * subDt;
                st.tx += st.vx * subDt;
                st.vy += (-k * (st.ty - st.tty) - c * st.vy) * subDt;
                st.ty += st.vy * subDt;
                st.vsx += (-k * (st.sx - st.tsx) - c * st.vsx) * subDt;
                st.sx += st.vsx * subDt;
                st.vsy += (-k * (st.sy - st.tsy) - c * st.vsy) * subDt;
                st.sy += st.vsy * subDt;
            }
            var sxClamped = Math.max(0.72, Math.min(1.28, st.sx));
            var syClamped = Math.max(0.72, Math.min(1.28, st.sy));
            var atRest = !st.hovered &&
                !st.pressed &&
                Math.abs(st.tx) < 0.06 &&
                Math.abs(st.ty) < 0.06 &&
                Math.abs(st.sx - 1) < 0.0008 &&
                Math.abs(st.sy - 1) < 0.0008 &&
                Math.abs(st.vx) < 0.4 &&
                Math.abs(st.vy) < 0.4 &&
                Math.abs(st.vsx) < 0.005 &&
                Math.abs(st.vsy) < 0.005;
            if (atRest) {
                st.tx = 0;
                st.ty = 0;
                st.sx = 1;
                st.sy = 1;
                st.vx = 0;
                st.vy = 0;
                st.vsx = 0;
                st.vsy = 0;
                el.style.transform = '';
                activeSprings.delete(st);
            }
            else {
                el.style.transform =
                    'translate3d(' +
                        st.tx.toFixed(2) +
                        'px,' +
                        st.ty.toFixed(2) +
                        'px,0) ' +
                        'scale(' +
                        sxClamped.toFixed(4) +
                        ',' +
                        syClamped.toFixed(4) +
                        ')';
            }
        });
        if (activeSprings.size > 0) {
            springRaf = requestAnimationFrame(stepSprings);
        }
        else {
            springRaf = 0;
        }
    }
    function bindSpringHover() {
        document.addEventListener('pointerover', function (ev) {
            if (env.reducedMotion ||
                isMagneticDisabled() ||
                ev.pointerType === 'touch' ||
                !ev.target ||
                !ev.target.closest)
                return;
            const btn = ev.target.closest(SPRING_SEL);
            if (!btn || isCardEaseElement(btn) || isConcentricInlineControl(btn))
                return;
            if (ev.relatedTarget && btn.contains(ev.relatedTarget))
                return;
            hoveredSpringEl = btn;
            btn.classList.remove('is-stagger-pop');
            var st = ensureSpring(btn);
            if (!st.hovered) {
                st.hovered = true;
                // 轻巧悬停果冻起跳微脉冲（按控件各自 profile 注入欠阻尼初速度）
                var hk = st.prof.hoverKick || { vy: -22, vsx: 0.28, vsy: 0.28 };
                st.vy += hk.vy;
                st.vsx += hk.vsx;
                st.vsy += hk.vsy;
            }
            syncSpringTarget(st);
            wakeSpring(st);
        }, { passive: true });
        document.addEventListener('pointerout', function (ev) {
            if (env.reducedMotion ||
                isMagneticDisabled() ||
                !ev.target ||
                !ev.target.closest)
                return;
            const btn = ev.target.closest(SPRING_SEL);
            if (!btn || isCardEaseElement(btn))
                return;
            if (ev.relatedTarget && btn.contains(ev.relatedTarget))
                return;
            if (hoveredSpringEl === btn)
                hoveredSpringEl = null;
            var st = springStates.get(btn);
            if (!st)
                return;
            st.hovered = false;
            st.magOx = 0;
            st.magOy = 0;
            btn.style.removeProperty('--hover-lit');
            syncSpringTarget(st);
            wakeSpring(st);
        }, { passive: true });
    }
    function bindSpringPress() {
        document.addEventListener('pointerdown', function (ev) {
            if (isGoogleDarkTheme() ||
                ev.button !== 0 ||
                !ev.target ||
                !ev.target.closest)
                return;
            var inStarmapCanvas = Boolean(ev.target.closest('.mem-starmap-canvas-wrap'));
            const hitCard = inStarmapCanvas
                ? null
                : ev.target.closest('.overview-summary .metric, .card');
            if (hitCard && !env.reducedMotion) {
                var hcr = hitCard.getBoundingClientRect();
                if (hcr && hcr.width > 0 && hcr.height > 0) {
                    var pressLx = Math.round(ev.clientX - hcr.left) + 'px';
                    var pressLy = Math.round(ev.clientY - hcr.top) + 'px';
                    hitCard.__lgLastLx = pressLx;
                    hitCard.__lgLastLy = pressLy;
                    hitCard.style.setProperty('--lx', pressLx);
                    hitCard.style.setProperty('--ly', pressLy);
                    var isMetricCard = hitCard.matches && hitCard.matches('.overview-summary .metric');
                    var pressLit = isMetricCard ? '0.56' : '0.32';
                    hitCard.__lgLastLitO = pressLit;
                    hitCard.style.setProperty('--lit-o', pressLit);
                    hitCard.setAttribute('data-card-pressed', '1');
                    pressedCardGlowEl = hitCard;
                    var releaseCardGlow = function () {
                        window.removeEventListener('pointerup', releaseCardGlow, true);
                        window.removeEventListener('pointercancel', releaseCardGlow, true);
                        hitCard.removeAttribute('data-card-pressed');
                        if (pressedCardGlowEl === hitCard)
                            pressedCardGlowEl = null;
                        var stillHover = (isMetricCard && lastLitMetric === hitCard) || (!isMetricCard && lastLitCard === hitCard);
                        var nextLit = stillHover ? (isMetricCard ? '0.36' : '0.18') : '0';
                        hitCard.__lgLastLitO = nextLit;
                        hitCard.style.setProperty('--lit-o', nextLit);
                    };
                    window.addEventListener('pointerup', releaseCardGlow, true);
                    window.addEventListener('pointercancel', releaseCardGlow, true);
                }
            }
            const btn = ev.target.closest(SPRING_SEL);
            if (!btn || isCardEaseElement(btn))
                return;
            var opensUpdaterModal = btn.id === 'openUpdaterBtn' ||
                Boolean(btn.dataset && btn.dataset.triggerClick === 'openUpdaterBtn');
            if (!opensUpdaterModal &&
                (btn.classList.contains('primary') ||
                    (btn.matches &&
                        btn.matches('.mode-row > button, .ms-model-card, .ob-preset-card, .v2-preset-card')))) {
                emitVolumetricLight(btn);
            }
            if (!btn.classList || !btn.classList.contains('nav-item')) {
                setPressSpecularCoords(btn, ev.clientX, ev.clientY);
            }
            if (env.reducedMotion || isMagneticDisabled()) {
                btn.setAttribute('data-spring-pressed', '1');
                var simpleRel = function () {
                    window.removeEventListener('pointerup', simpleRel, true);
                    window.removeEventListener('pointercancel', simpleRel, true);
                    btn.removeAttribute('data-spring-pressed');
                    clearPressSpecularCoords(btn);
                };
                window.addEventListener('pointerup', simpleRel, true);
                window.addEventListener('pointercancel', simpleRel, true);
                return;
            }
            btn.classList.remove('is-stagger-pop');
            var st = ensureSpring(btn);
            st.pressed = true;
            pressedSpringEl = btn;
            btn.setAttribute('data-spring-pressed', '1');
            st.vx += st.prof.downVel.vx;
            st.vy += st.prof.downVel.vy;
            st.vsx += st.prof.downVel.vsx;
            st.vsy += st.prof.downVel.vsy;
            syncSpringTarget(st);
            wakeSpring(st);
            var release = function (upEv) {
                window.removeEventListener('pointerup', release, true);
                window.removeEventListener('pointercancel', release, true);
                btn.removeAttribute('data-spring-pressed');
                clearPressSpecularCoords(btn);
                if (pressedSpringEl === btn)
                    pressedSpringEl = null;
                if (!st.pressed)
                    return;
                st.pressed = false;
                if (upEv && upEv.type === 'pointercancel') {
                    st.hovered = false;
                    st.magOx = 0;
                    st.magOy = 0;
                }
                else {
                    st.vx += st.prof.upVel.vx;
                    st.vy += st.prof.upVel.vy;
                    st.vsx += st.prof.upVel.vsx;
                    st.vsy += st.prof.upVel.vsy;
                }
                syncSpringTarget(st);
                wakeSpring(st);
            };
            window.addEventListener('pointerup', release, true);
            window.addEventListener('pointercancel', release, true);
        }, { passive: true });
        // 键盘 Space / Enter 操作按钮时同步触发弹簧按压与回弹
    }
    function bindSpringKeys() {
        document.addEventListener('keydown', function (ev) {
            if (env.reducedMotion || isMagneticDisabled() || ev.repeat || (ev.key !== 'Enter' && ev.key !== ' '))
                return;
            var el = document.activeElement;
            if (!el || !el.matches || !el.matches(SPRING_SEL))
                return;
            var st = ensureSpring(el);
            st.pressed = true;
            el.setAttribute('data-spring-pressed', '1');
            if (el.style) {
                el.style.setProperty('--press-x', '50%');
                el.style.setProperty('--press-y', '20%');
                el.style.setProperty('--press-boost', '1');
            }
            st.vy += st.prof.downVel.vy * 0.8;
            st.vsx += st.prof.downVel.vsx * 0.8;
            st.vsy += st.prof.downVel.vsy * 0.8;
            syncSpringTarget(st);
            wakeSpring(st);
        });
        document.addEventListener('keyup', function (ev) {
            if (env.reducedMotion || isMagneticDisabled() || (ev.key !== 'Enter' && ev.key !== ' '))
                return;
            var el = document.activeElement;
            if (!el || !el.matches || !el.matches(SPRING_SEL))
                return;
            var st = springStates.get(el);
            if (!st || !st.pressed)
                return;
            st.pressed = false;
            el.removeAttribute('data-spring-pressed');
            clearPressSpecularCoords(el);
            st.vy += st.prof.upVel.vy * 0.85;
            st.vsx += st.prof.upVel.vsx * 0.85;
            st.vsy += st.prof.upVel.vsy * 0.85;
            syncSpringTarget(st);
            wakeSpring(st);
        });
    }
    // LiquidToggle 物理引擎已拆至 public/views/liquid-glass-toggle.js
    let ptrClient = { x: window.innerWidth * 0.4, y: window.innerHeight * 0.3, active: 0 };
    let ptrTarget = null;
    let lastLitMetric = null;
    let lastLitCard = null;
    let moveRaf = 0;
    function clearLitHighlights() {
        if (lastLitMetric) {
            lastLitMetric.__lgLastLitO = '0';
            lastLitMetric.style.setProperty('--lit-o', '0');
            lastLitMetric = null;
        }
        if (lastLitCard) {
            lastLitCard.__lgLastLitO = '0';
            lastLitCard.style.setProperty('--lit-o', '0');
            lastLitCard = null;
        }
    }
    function isAnyControlDragging() {
        return Boolean(window.__lgToggleDragging ||
            window.__lgRangeDragging ||
            window.__lgEffortDragging ||
            window.__lgSegDragging ||
            window.__lgNavDragging);
    }
    function bindPointerLight() {
        document.addEventListener('pointermove', function (ev) {
            if (isGoogleDarkTheme())
                return;
            ptrClient.x = ev.clientX;
            ptrClient.y = ev.clientY;
            ptrClient.active = 1;
            ptrTarget = ev.target;
            if (isAnyControlDragging())
                return;
            if (pressedSpringEl && pressedSpringEl.isConnected) {
                setPressSpecularCoords(pressedSpringEl, ev.clientX, ev.clientY);
            }
            if (env.reducedMotion || moveRaf)
                return;
            moveRaf = requestAnimationFrame(function () {
                moveRaf = 0;
                if (isGoogleDarkTheme() || isAnyControlDragging())
                    return;
                if (!isMagneticDisabled() && hoveredSpringEl && hoveredSpringEl.isConnected) {
                    var hst = springStates.get(hoveredSpringEl);
                    if (hst && hst.hovered && (hst.prof.hover.magX || hst.prof.hover.magY)) {
                        var hr = hoveredSpringEl.getBoundingClientRect();
                        if (hr.width > 0 && hr.height > 0) {
                            var nx = Math.max(-1, Math.min(1, ((ptrClient.x - hr.left) / hr.width - 0.5) * 2));
                            var ny = Math.max(-1, Math.min(1, ((ptrClient.y - hr.top) / hr.height - 0.5) * 2));
                            hst.magOx = nx * hst.prof.hover.magX;
                            hst.magOy = ny * hst.prof.hover.magY;
                            hoveredSpringEl.style.setProperty('--mx', Math.round(ptrClient.x - hr.left) + 'px');
                            hoveredSpringEl.style.setProperty('--my', Math.round(ptrClient.y - hr.top) + 'px');
                            hoveredSpringEl.style.setProperty('--hover-lit', '1');
                            syncSpringTarget(hst);
                            wakeSpring(hst);
                        }
                    }
                }
                if (env.reducedMotion || isGlassScrolling())
                    return;
                var curMetric = ptrTarget && ptrTarget.closest
                    ? ptrTarget.closest('.overview-summary .metric')
                    : null;
                if (lastLitMetric && lastLitMetric !== curMetric && lastLitMetric !== pressedCardGlowEl) {
                    lastLitMetric.__lgLastLitO = '0';
                    lastLitMetric.style.setProperty('--lit-o', '0');
                }
                if (curMetric) {
                    var mr = curMetric.getBoundingClientRect();
                    setCardSpotlightIfChanged(curMetric, ptrClient.x - mr.left, ptrClient.y - mr.top, curMetric === pressedCardGlowEl ? '0.56' : '0.36');
                    lastLitMetric = curMetric;
                }
                else {
                    lastLitMetric = null;
                }
                var inStarmapStage = Boolean(ptrTarget && ptrTarget.closest && ptrTarget.closest('.mem-starmap-canvas-wrap'));
                var curCard = !curMetric && !inStarmapStage && ptrTarget && ptrTarget.closest
                    ? ptrTarget.closest('.card')
                    : null;
                if (lastLitCard && lastLitCard !== curCard && lastLitCard !== pressedCardGlowEl) {
                    lastLitCard.__lgLastLitO = '0';
                    lastLitCard.style.setProperty('--lit-o', '0');
                }
                if (curCard) {
                    var cr = curCard.getBoundingClientRect();
                    setCardSpotlightIfChanged(curCard, ptrClient.x - cr.left, ptrClient.y - cr.top, curCard === pressedCardGlowEl ? '0.32' : '0.18');
                    lastLitCard = curCard;
                }
                else {
                    lastLitCard = null;
                }
            });
        }, { passive: true });
    }
    bindGlassSprings = function (settings) {
        env = settings;
        // ── 2. 轮廓体积光（Volumetric Light）+ 真二阶胡克定律弹簧引擎（2nd-Order Hooke's Law Spring）+ 邻板互照 ──
        if (env.reducedMotion) {
            document.documentElement.classList.add('spring-reduced-motion');
        }
        window.__lgGetSpringProfile = getSpringProfile;
        bindSpringHover();
        bindSpringPress();
        bindSpringKeys();
        document.addEventListener('pointerleave', clearLitHighlights);
        window.addEventListener('blur', function () {
            clearLitHighlights();
            if (hoveredSpringEl || pressedSpringEl || activeSprings.size > 0) {
                resetAllSprings();
            }
        });
        window.__lgIsControlDragging = isAnyControlDragging;
        bindPointerLight();
        return {
            ptrClient,
            resetAllSprings,
            clearLitHighlights,
            hasActiveSprings: () => Boolean(hoveredSpringEl || pressedSpringEl || activeSprings.size),
        };
    };
}
