'use strict';
{
    let m = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null, reducedMotion = !!(m && m.matches);
    if (m && m.addEventListener)
        m.addEventListener('change', function (e) {
            reducedMotion = !!(e && e.matches);
        });
    function isGoogleDarkTheme() {
        let v = document.documentElement &&
            document.documentElement.dataset &&
            document.documentElement.dataset.themeVariant;
        return typeof v === 'string' && v.indexOf('google-') === 0;
    }
    // ── 2b. Apple iOS 26 / Kyant0 LiquidToggle 液滴拨杆开关物理引擎（110ms/330ms 非对称临界阻尼弹簧 + 1.68×1.52 扁椭球放大 + 滞后 gelSpring + 内部轨道折射）──
    const EXCLUDED_CHK_SEL = '[data-slang-select], [data-sticker-select], #slangCandidateSelectAll, #slangConfirmedSelectAll, #slangRejectedSelectAll, .sticker-select-check';
    let toggleStates = new WeakMap();
    let activeToggles = new Set();
    let toggleRaf = 0;
    let toggleLastT = 0;
    let activeDrag = null;
    let suppressedClickInput = null;
    let suppressedClickUntil = 0;
    const K_POS = 465;
    const D_POS = 37.5;
    const K_DRAG = 820;
    const D_DRAG = 44.0;
    // Match the effort and segmented controls while retaining the switch’s own scale response.
    const K_PRESS_FORM = 1850;
    const D_PRESS_FORM = 86.0;
    const K_PRESS_SUB = 320;
    const D_PRESS_SUB = 33.0;
    const K_GEL = 465;
    const D_GEL = 37.5;
    const K_SCALE = 560;
    const D_SCALE = 47.3;
    const K_SKEW = 465;
    const D_SKEW = 37.5;
    const MAX_OVER_P = 0.2;
    const OVER_TAU_PX = 22.0;
    const { isToggleBypassed, isNoMag, resolveToggleTarget, ensureToggleState } = (function createToggleSelectors() {
        function isToggleBypassed() {
            if (reducedMotion || isGoogleDarkTheme())
                return true;
            var root = document.documentElement;
            return Boolean(root && root.classList && root.classList.contains('spring-reduced-motion'));
        }
        function isNoMag() {
            return Boolean(document.documentElement &&
                document.documentElement.dataset &&
                document.documentElement.dataset.noMagnetic === '1');
        }
        function resolveToggleTarget(element, allowDisabled) {
            const target = element;
            if (!target || !target.closest)
                return null;
            var v2Wrap = target.closest('label.v2-switch');
            if (v2Wrap) {
                var v2In = v2Wrap.querySelector('input[type="checkbox"]');
                if (!v2In || (!allowDisabled && v2In.disabled))
                    return null;
                return { input: v2In, wrap: v2Wrap, kind: 'v2', travelPx: 18, viaLabelText: false };
            }
            var chk = target.closest('input[type="checkbox"]');
            if (chk) {
                if (!allowDisabled && chk.disabled)
                    return null;
                if (chk.matches && chk.matches(EXCLUDED_CHK_SEL))
                    return null;
                if (chk.closest('.ob-contact-item'))
                    return null;
                var isChip = Boolean(chk.closest('.apple-check-chip'));
                return { input: chk, wrap: chk, kind: 'pill', travelPx: isChip ? 12 : 16, viaLabelText: false };
            }
            // 支持点击包裹式 <label> 文字（如「展开思考 / 思考中译 / 锁定底部 / 芯片开关」）同步触发液滴按压与顺滑滑行
            var wrapLbl = target.closest('label');
            if (wrapLbl &&
                !wrapLbl.closest('.ob-contact-item') &&
                !target.closest('a, button, select, textarea, input:not([type="checkbox"])')) {
                var lblChk = wrapLbl.querySelector('input[type="checkbox"]');
                if (lblChk &&
                    (allowDisabled || !lblChk.disabled) &&
                    !(lblChk.matches && lblChk.matches(EXCLUDED_CHK_SEL))) {
                    var lblIsChip = Boolean(wrapLbl.classList && wrapLbl.classList.contains('apple-check-chip'));
                    return { input: lblChk, wrap: lblChk, kind: 'pill', travelPx: lblIsChip ? 12 : 16, viaLabelText: true };
                }
            }
            return null;
        }
        function ensureToggleLensDom(host, st) {
            if (!host || host.kind !== 'v2' || !host.wrap)
                return;
            if (typeof document.createElement !== 'function' || typeof host.wrap.appendChild !== 'function')
                return;
            if (st.lensEl && st.lensEl.parentElement === host.wrap)
                return;
            var existing = typeof host.wrap.querySelector === 'function'
                ? host.wrap.querySelector('.lg-toggle-lens')
                : null;
            if (existing && existing.tagName && existing.parentElement === host.wrap) {
                st.lensEl = existing;
                return;
            }
            var lens = document.createElement('i');
            if (!lens)
                return;
            lens.className = 'lg-toggle-lens';
            if (typeof lens.setAttribute === 'function')
                lens.setAttribute('aria-hidden', 'true');
            var mirror = document.createElement('i');
            mirror.className = 'lg-toggle-mirror';
            var fill = document.createElement('i');
            fill.className = 'lg-toggle-mirror-fill';
            if (typeof mirror.appendChild === 'function')
                mirror.appendChild(fill);
            if (typeof lens.appendChild === 'function')
                lens.appendChild(mirror);
            // 严格追加在 input + span 之后，100% 保持 .v2-switch input:checked + span 相邻兄弟选择器契约
            host.wrap.appendChild(lens);
            st.lensEl = lens;
        }
        function ensureToggleState(host) {
            var st = toggleStates.get(host.wrap);
            var initP = host.input.checked ? 1 : 0;
            if (!st) {
                st = {
                    input: host.input,
                    wrap: host.wrap,
                    kind: host.kind,
                    travelPx: host.travelPx,
                    p: initP,
                    tp: initP,
                    vp: 0,
                    pressP: 0,
                    tPress: 0,
                    vPress: 0,
                    gel: 0,
                    vGel: 0,
                    sx: 1,
                    sy: 1,
                    vsx: 0,
                    vsy: 0,
                    skew: 0,
                    vSkew: 0,
                    overRatio: 0,
                    pressed: false,
                    dragging: false,
                    lensEl: null,
                };
                toggleStates.set(host.wrap, st);
            }
            else {
                st.input = host.input;
                st.kind = host.kind;
                st.travelPx = host.travelPx;
            }
            ensureToggleLensDom(host, st);
            return st;
        }
        return { isToggleBypassed, isNoMag, resolveToggleTarget, ensureToggleState };
    })();
    function writeToggleVars(st) {
        var w = st.wrap;
        if (!w || !w.style)
            return;
        if (!w.classList.contains('lg-toggle-live'))
            w.classList.add('lg-toggle-live');
        const set = (name, value) => {
            if (w.style.getPropertyValue(name) !== value)
                w.style.setProperty(name, value);
        };
        var pClamped = Math.max(-0.28, Math.min(1.28, st.p));
        var fillPct = Math.max(0, Math.min(100, pClamped * 100));
        var prClamped = Math.max(0, Math.min(1.02, st.pressP));
        var gelClamped = Math.max(0, Math.min(0.24, st.gel));
        var tgChroma = Math.min(1.45, prClamped * 0.85 + Math.min(0.65, Math.max(Math.abs(st.vp) * 0.14, gelClamped * 3.2)));
        set('--tg-p', pClamped.toFixed(4));
        set('--tg-fill-pct', fillPct.toFixed(1) + '%');
        set('--tg-press', prClamped.toFixed(4));
        set('--tg-gel', gelClamped.toFixed(4));
        set('--tg-sx', Math.max(0.78, Math.min(1.92, st.sx)).toFixed(4));
        set('--tg-sy', Math.max(0.76, Math.min(1.76, st.sy)).toFixed(4));
        set('--tg-skew', Math.max(-14, Math.min(14, st.skew)).toFixed(2) + 'deg');
        set('--tg-chroma', tgChroma.toFixed(3));
        if (Math.abs(st.vp) > 0.04)
            set('--tg-dir', st.vp >= 0 ? '1' : '-1');
    }
    function clearToggleVars(st) {
        var w = st.wrap;
        if (!w)
            return;
        w.classList.remove('lg-toggle-live', 'is-toggle-pressing', 'is-toggle-dragging');
        if (w.style) {
            w.style.removeProperty('--tg-p');
            w.style.removeProperty('--tg-fill-pct');
            w.style.removeProperty('--tg-press');
            w.style.removeProperty('--tg-gel');
            w.style.removeProperty('--tg-sx');
            w.style.removeProperty('--tg-sy');
            w.style.removeProperty('--tg-skew');
            w.style.removeProperty('--tg-chroma');
            w.style.removeProperty('--tg-dir');
        }
    }
    const { kickToggle } = (function createToggleAnimation() {
        function stepToggles(now) {
            if (now > toggleLastT && now - toggleLastT < 3.8) {
                toggleRaf = requestAnimationFrame(stepToggles);
                return;
            }
            if (isToggleBypassed()) {
                activeToggles.forEach(function (st) {
                    st.pressed = false;
                    st.dragging = false;
                    st.p = st.input.checked ? 1 : 0;
                    st.tp = st.p;
                    st.vp = 0;
                    st.pressP = 0;
                    st.tPress = 0;
                    st.vPress = 0;
                    st.gel = 0;
                    st.vGel = 0;
                    st.sx = 1;
                    st.sy = 1;
                    st.vsx = 0;
                    st.vsy = 0;
                    st.skew = 0;
                    st.vSkew = 0;
                    clearToggleVars(st);
                });
                activeToggles.clear();
                toggleRaf = 0;
                return;
            }
            var dt = Math.min(0.032, Math.max(0.002, (now - toggleLastT) / 1000 || 0.016));
            toggleLastT = now;
            var sub = dt * 0.25;
            var noMag = isNoMag();
            activeToggles.forEach(function (st) {
                if (!st.wrap?.isConnected) {
                    clearToggleVars(st);
                    activeToggles.delete(st);
                    return;
                }
                var kPos = st.dragging ? K_DRAG : K_POS;
                var dPos = st.dragging ? D_DRAG : D_POS;
                // Let a tap ride the raised lens through mid-travel without a hold timer.
                const glide = noMag ? 0 : Math.min(0.68, Math.max(0, (Math.abs(st.tp - st.p) - 0.1) * 1.7));
                st.tPress = st.pressed || st.dragging ? 1 : glide;
                for (var i = 0; i < 4; i++) {
                    st.vp += ((st.tp - st.p) * kPos - st.vp * dPos) * sub;
                    st.p += st.vp * sub;
                    var kPr = st.tPress > st.pressP ? K_PRESS_FORM : K_PRESS_SUB;
                    var dPr = st.tPress > st.pressP ? D_PRESS_FORM : D_PRESS_SUB;
                    st.vPress += ((st.tPress - st.pressP) * kPr - st.vPress * dPr) * sub;
                    st.pressP += st.vPress * sub;
                    var tGel = noMag ? 0 : Math.min(0.2, Math.abs(st.vp) * 0.024);
                    st.vGel += ((tGel - st.gel) * K_GEL - st.vGel * D_GEL) * sub;
                    st.gel += st.vGel * sub;
                    var absOver = Math.min(1, Math.abs(st.overRatio));
                    var pr = Math.max(0, Math.min(1.02, st.pressP));
                    var gelNow = Math.max(0, Math.min(0.24, st.gel));
                    // iOS 26 Switch 扁椭球凸透镜放大 (1.68 × 1.52)：纵向略高于轨道，结合滞后 gelSpring 沿滑行轴顺滑拉伸
                    var tsx = 1 + 0.68 * pr + gelNow + absOver * 0.14;
                    var tsy = 1 + 0.52 * pr - gelNow * 0.65 - absOver * 0.11;
                    st.vsx += ((tsx - st.sx) * K_SCALE - st.vsx * D_SCALE) * sub;
                    st.sx += st.vsx * sub;
                    st.vsy += ((tsy - st.sy) * K_SCALE - st.vsy * D_SCALE) * sub;
                    st.sy += st.vsy * sub;
                    var tSkew = noMag ? 0 : Math.max(-10, Math.min(10, -st.vp * 0.75 - st.overRatio * 4.5));
                    st.vSkew += ((tSkew - st.skew) * K_SKEW - st.vSkew * D_SKEW) * sub;
                    st.skew += st.vSkew * sub;
                }
                var targetSx = 1 + 0.68 * st.tPress + Math.min(1, Math.abs(st.overRatio)) * 0.14;
                var targetSy = 1 + 0.52 * st.tPress - Math.min(1, Math.abs(st.overRatio)) * 0.11;
                var targetSkew = noMag ? 0 : Math.max(-10, Math.min(10, -st.overRatio * 4.5));
                var settled = Math.abs(st.tp - st.p) < 0.003 &&
                    Math.abs(st.vp) < 0.02 &&
                    Math.abs(st.tPress - st.pressP) < 0.003 &&
                    Math.abs(st.vPress) < 0.02 &&
                    Math.abs(st.gel) < 0.002 &&
                    Math.abs(st.vGel) < 0.015 &&
                    Math.abs(targetSx - st.sx) < 0.003 &&
                    Math.abs(st.vsx) < 0.02 &&
                    Math.abs(targetSy - st.sy) < 0.003 &&
                    Math.abs(st.vsy) < 0.02 &&
                    Math.abs(targetSkew - st.skew) < 0.06 &&
                    Math.abs(st.vSkew) < 0.15;
                if (settled) {
                    st.p = st.tp;
                    st.vp = 0;
                    st.pressP = st.tPress;
                    st.vPress = 0;
                    st.gel = 0;
                    st.vGel = 0;
                    st.sx = targetSx;
                    st.sy = targetSy;
                    st.vsx = 0;
                    st.vsy = 0;
                    st.skew = targetSkew;
                    st.vSkew = 0;
                    activeToggles.delete(st);
                    if (!st.pressed && !st.dragging && (st.tp === 0 || st.tp === 1)) {
                        clearToggleVars(st);
                        return;
                    }
                }
                writeToggleVars(st);
            });
            toggleRaf = activeToggles.size > 0 ? requestAnimationFrame(stepToggles) : 0;
        }
        function kickToggle(st) {
            if (isToggleBypassed()) {
                clearToggleVars(st);
                return;
            }
            activeToggles.add(st);
            if (!toggleRaf) {
                toggleLastT = performance.now();
                toggleRaf = requestAnimationFrame(stepToggles);
            }
        }
        return { kickToggle };
    })();
    (function bindTogglePointers() {
        document.addEventListener('click', function (ev) {
            if (!suppressedClickInput)
                return;
            if (performance.now() <= suppressedClickUntil) {
                var host = resolveToggleTarget(ev.target, true);
                if (host && host.input === suppressedClickInput) {
                    suppressedClickInput = null;
                    ev.preventDefault();
                    ev.stopPropagation();
                    return;
                }
            }
            suppressedClickInput = null;
        }, true);
        document.addEventListener('pointerdown', function (ev) {
            if (ev.isPrimary === false || (ev.button !== undefined && ev.button !== 0))
                return;
            if (isToggleBypassed())
                return;
            var host = resolveToggleTarget(ev.target, false);
            if (!host || host.input.__lgSaving)
                return;
            var st = ensureToggleState(host);
            if (!activeToggles.has(st)) {
                st.p = host.input.checked ? 1 : 0;
                st.tp = st.p;
            }
            st.pressed = true;
            st.dragging = false;
            st.overRatio = 0;
            st.tPress = 1;
            host.wrap.classList.add('lg-toggle-live', 'is-toggle-pressing');
            var nowTs = performance.now();
            activeDrag = {
                pointerId: ev.pointerId,
                host: host,
                st: st,
                snapRect: host.wrap.getBoundingClientRect ? host.wrap.getBoundingClientRect() : null,
                startX: ev.clientX,
                startY: ev.clientY,
                lastX: ev.clientX,
                downTs: nowTs,
                lastTs: nowTs,
                maxAbsDx: 0,
                maxAbsDy: 0,
                vx: 0,
                span: Math.max(12, Number(host.travelPx) || 18),
                moved: false,
            };
            window.__lgToggleDragging = true;
            kickToggle(st);
        }, { passive: true });
        window.addEventListener('pointermove', function (ev) {
            if (!activeDrag || (ev.pointerId ?? activeDrag.pointerId) !== activeDrag.pointerId || window.__catTouchCanceled?.(ev))
                return;
            var d = activeDrag;
            if (d.host.viaLabelText)
                return;
            var st = d.st;
            if (!st.wrap.isConnected || st.input.disabled || st.input.__lgSaving || isToggleBypassed())
                return;
            var nowTs = performance.now();
            var dtMove = Math.max(0.004, (nowTs - d.lastTs) / 1000);
            var instVx = (ev.clientX - d.lastX) / dtMove;
            d.vx = d.vx * 0.45 + instVx * 0.55;
            d.lastX = ev.clientX;
            d.lastTs = nowTs;
            var absDx = Math.abs(ev.clientX - d.startX);
            var absDy = Math.abs(ev.clientY - d.startY);
            d.maxAbsDx = Math.max(d.maxAbsDx, absDx);
            d.maxAbsDy = Math.max(d.maxAbsDy, absDy);
            if (!d.moved && absDx > 6.5 && absDx >= absDy * 0.72) {
                d.moved = true;
                st.dragging = true;
                st.wrap.classList.add('is-toggle-dragging');
            }
            if (!d.moved)
                return;
            var r = d.snapRect || st.wrap.getBoundingClientRect?.();
            if (!r || r.width <= 8)
                return;
            var pad = Math.max(8, Math.min(13, r.width * 0.25));
            var span = Math.max(8, r.width - pad * 2);
            d.span = span;
            var rawX = ev.clientX - (r.left + pad);
            var nextTp;
            if (rawX < 0) {
                var overL = -MAX_OVER_P * (1 - Math.exp(rawX / OVER_TAU_PX));
                nextTp = overL;
                st.overRatio = overL / MAX_OVER_P;
            }
            else if (rawX > span) {
                var overR = MAX_OVER_P * (1 - Math.exp(-(rawX - span) / OVER_TAU_PX));
                nextTp = 1 + overR;
                st.overRatio = overR / MAX_OVER_P;
            }
            else {
                nextTp = rawX / span;
                st.overRatio = 0;
            }
            st.tp = nextTp;
            kickToggle(st);
        }, { passive: true });
    })();
    function releaseActiveToggle(ev) {
        if (!activeDrag)
            return;
        var d = activeDrag;
        if ('pointerId' in ev && ev.pointerId !== d.pointerId)
            return;
        activeDrag = null;
        window.__lgToggleDragging = false;
        var st = d.st;
        var input = d.host.input;
        st.pressed = false;
        st.tPress = 0;
        st.overRatio = 0;
        st.wrap.classList.remove('is-toggle-pressing', 'is-toggle-dragging');
        if (d.moved && st.dragging) {
            st.dragging = false;
            var nowTs = performance.now();
            var canceled = ['pointercancel', 'blur'].includes(ev.type) || window.__catTouchCanceled?.(ev);
            var freshFlick = nowTs - d.lastTs < 90 ? d.vx : 0;
            var normVel = freshFlick / Math.max(12, d.span);
            var projectedTp = st.tp + normVel * 0.095;
            var wantChecked = canceled ? Boolean(input.checked) : projectedTp >= 0.5;
            // 快速轻点伴随轻微手抖 (6.5px < dx < 48% 行程 且 < 260ms)：自动识别为点击切换而非拖拽取消，根除轻点吞 click 的无响应现象
            if (!canceled &&
                Boolean(input.checked) === wantChecked &&
                nowTs - d.downTs < 260 &&
                d.maxAbsDx < Math.max(10.5, d.span * 0.48)) {
                wantChecked = !Boolean(input.checked);
            }
            st.tp = wantChecked ? 1 : 0;
            if (!canceled && !isNoMag()) {
                st.vp += Math.max(-14, Math.min(14, normVel * 0.36));
            }
            suppressedClickInput = input;
            suppressedClickUntil = nowTs + 360;
            if (!canceled && Boolean(input.checked) !== wantChecked) {
                input.checked = wantChecked;
                if (input.hasAttribute && input.hasAttribute('aria-checked')) {
                    input.setAttribute('aria-checked', wantChecked ? 'true' : 'false');
                }
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        kickToggle(st);
    }
    window.addEventListener('pointerup', releaseActiveToggle, true);
    window.addEventListener('pointercancel', releaseActiveToggle, true);
    window.addEventListener('blur', releaseActiveToggle);
    function animateToggleInputSync(targetEl, fromChangeEvent) {
        if (isToggleBypassed())
            return null;
        var host = resolveToggleTarget(targetEl, true);
        if (!host)
            return null;
        var hadState = toggleStates.has(host.wrap);
        var st = ensureToggleState(host);
        var nextP = host.input.checked ? 1 : 0;
        if (fromChangeEvent && !hadState) {
            st.p = nextP ? 0 : 1;
        }
        var dir = nextP > st.p ? 1 : nextP < st.p ? -1 : nextP ? 1 : -1;
        st.tp = nextP;
        st.overRatio = 0;
        host.wrap.classList.add('lg-toggle-live');
        if (!isNoMag()) {
            if (fromChangeEvent && st.pressP < 0.28) {
                st.vPress = Math.max(st.vPress, 8.2);
            }
            if (st.sx < 1.15) {
                st.vsx += 3.2;
                st.vsy -= 1.8;
            }
            st.vSkew += -dir * 42;
        }
        kickToggle(st);
        return st;
    }
    // 捕获阶段监听 change：保证即使业务层在冒泡回调中同步锁住 input，滑块弹簧与轨道液态填充也能第一时间完整起跳
    document.addEventListener('change', function (ev) {
        animateToggleInputSync(ev.target, true);
    }, true);
    window.__lgToggleEngine = {
        getState: function (el) {
            var host = resolveToggleTarget(el, true);
            return host ? toggleStates.get(host.wrap) || ensureToggleState(host) : null;
        },
        syncInput: animateToggleInputSync,
        isRunning: function () {
            return toggleRaf !== 0;
        },
        activeCount: function () {
            return activeToggles.size;
        },
        resolveHost: resolveToggleTarget,
    };
}
