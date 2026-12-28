class SidebarDragController {
    model;
    selectors;
    prefs;
    layout;
    constructor(model, selectors, prefs, layout) {
        this.model = model;
        this.selectors = selectors;
        this.prefs = prefs;
        this.layout = layout;
    }
    // ── Silky Spring Drag Reorder Engine (Instant Grip Handle + Long-Press + Interruptible Spring FLIP) ──
    HYSTERESIS_PX = 4;
    AUTO_SCROLL_ZONE_PX = 44;
    AUTO_SCROLL_MAX_STEP = 9;
    LIFT_SCALE_TARGET = 1.03;
    RUBBER_X_MAX = 6.5;
    TILT_MAX_DEG = 1.65;
    SETTLE_MAX_MS = 320;
    activeSettleCleanup = null;
    siblingSprings = new Map();
    siblingRafId = 0;
    siblingLastNow = 0;
    stopAllSiblingSprings = () => {
        const { siblingSprings } = this;
        const drag = this;
        if (drag.siblingRafId) {
            cancelAnimationFrame(drag.siblingRafId);
            drag.siblingRafId = 0;
        }
        siblingSprings.forEach(function (_, el) {
            el.classList.remove('is-drag-shifting');
            el.style.transform = '';
            el.style.transition = '';
        });
        siblingSprings.clear();
    };
    stepSiblingSprings = (now) => {
        const { logic } = this.model;
        const { prefersReducedMotion } = this.selectors;
        const { siblingSprings } = this;
        const drag = this;
        const stepSiblingSprings = this.stepSiblingSprings;
        var dt = drag.siblingLastNow ? (now - drag.siblingLastNow) / 1000 : 0.016;
        drag.siblingLastNow = now;
        var reduced = prefersReducedMotion();
        siblingSprings.forEach(function (st, el) {
            if (!el || !el.isConnected) {
                siblingSprings.delete(el);
                return;
            }
            if (reduced) {
                el.classList.remove('is-drag-shifting');
                el.style.transform = '';
                siblingSprings.delete(el);
                return;
            }
            var next = logic.stepSpring1D(st.y, st.vy, 0, dt, 340, 29);
            st.y = next.value;
            st.vy = next.velocity;
            if (Math.abs(st.y) < 0.12 && Math.abs(st.vy) < 1.2) {
                el.classList.remove('is-drag-shifting');
                el.style.transform = '';
                siblingSprings.delete(el);
            }
            else {
                el.style.transform = 'translate3d(0,' + st.y.toFixed(2) + 'px,0)';
            }
        });
        if (siblingSprings.size > 0) {
            drag.siblingRafId = requestAnimationFrame(stepSiblingSprings);
        }
        else {
            drag.siblingRafId = 0;
            drag.siblingLastNow = 0;
        }
    };
    wakeSiblingSprings = () => {
        const { siblingSprings, stepSiblingSprings } = this;
        const drag = this;
        if (drag.siblingRafId || siblingSprings.size === 0)
            return;
        drag.siblingLastNow = performance.now();
        drag.siblingRafId = requestAnimationFrame(stepSiblingSprings);
    };
    resetFloatingStyles = (el) => {
        if (!el)
            return;
        el.style.position = '';
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        el.style.margin = '';
        el.style.zIndex = '';
        el.style.pointerEvents = '';
        el.style.transform = '';
        el.style.transition = '';
        el.style.willChange = '';
        el.style.removeProperty('--drag-offset-y');
        el.classList.remove('is-drag-holding', 'is-dragging', 'is-drag-settling', 'is-drag-shifting');
    };
    clearDragVisuals = () => {
        const { sidebarEl, navEl } = this.model;
        const { stopAllSiblingSprings, resetFloatingStyles } = this;
        stopAllSiblingSprings();
        document.documentElement.removeAttribute('data-sidebar-dragging');
        sidebarEl.classList.remove('is-reordering');
        navEl.querySelectorAll('.nav-drag-placeholder').forEach(function (ph) {
            if (ph.parentNode)
                ph.parentNode.removeChild(ph);
        });
        navEl.querySelectorAll('.nav-item').forEach(function (el) {
            resetFloatingStyles(el);
        });
    };
    triggerLandedPulse = (btn) => {
        const { prefersReducedMotion } = this.selectors;
        if (!btn || prefersReducedMotion())
            return;
        btn.classList.remove('is-drag-landed');
        void btn.offsetWidth;
        btn.classList.add('is-drag-landed');
        setTimeout(function () {
            btn.classList.remove('is-drag-landed');
        }, 260);
    };
    commitGroupOrder = (groupEl, movedId) => {
        const { state } = this.model;
        const { getCapsuleId, getGroupCapsules } = this.selectors;
        const { persistState } = this.prefs;
        const { renderSidebar } = this.layout;
        var modId = groupEl.dataset.navModule;
        var orderedIds = getGroupCapsules(groupEl).map(getCapsuleId).filter(Boolean);
        state.orderByModule[modId] = orderedIds;
        persistState();
        renderSidebar();
        if (movedId && typeof showConsoleToast === 'function') {
            showConsoleToast('已更新胶囊顺序');
        }
    };
    getDragSiblings = (dragCtx) => {
        const { isBaseHiddenCapsule, getGroupCapsules } = this.selectors;
        return getGroupCapsules(dragCtx.groupEl).filter(function (el) {
            return el !== dragCtx.btn && !isBaseHiddenCapsule(el) && !el.hidden;
        });
    };
    animateSiblingSpringFlip = (siblings, beforeVisualTops) => {
        const { prefersReducedMotion } = this.selectors;
        const { siblingSprings, wakeSiblingSprings } = this;
        var reduced = prefersReducedMotion();
        var anyMoved = false;
        // Clear transforms briefly to measure exact target layout tops in one batch
        for (var i = 0; i < siblings.length; i++) {
            siblings[i].style.transition = 'none';
            siblings[i].style.transform = '';
        }
        const afterLayoutTops = new Map();
        for (var j = 0; j < siblings.length; j++) {
            afterLayoutTops.set(siblings[j], siblings[j].getBoundingClientRect().top);
        }
        for (var k = 0; k < siblings.length; k++) {
            var sib = siblings[k];
            var prevVisualTop = beforeVisualTops.get(sib);
            var nextLayoutTop = afterLayoutTops.get(sib);
            if (prevVisualTop === undefined || nextLayoutTop === undefined)
                continue;
            var delta = prevVisualTop - nextLayoutTop;
            if (!reduced && Math.abs(delta) > 0.5) {
                var existing = siblingSprings.get(sib);
                var carryVel = existing ? existing.vy : 0;
                siblingSprings.set(sib, { y: delta, vy: carryVel });
                sib.classList.add('is-drag-shifting');
                sib.style.transform = 'translate3d(0,' + delta.toFixed(2) + 'px,0)';
                anyMoved = true;
            }
            else if (siblingSprings.has(sib)) {
                // Restore ongoing spring offset if this sibling did not change slot
                var st = siblingSprings.get(sib);
                sib.style.transform = 'translate3d(0,' + st.y.toFixed(2) + 'px,0)';
            }
        }
        if (anyMoved) {
            wakeSiblingSprings();
        }
    };
    applyFloatingTransform = (btn, x, y, scale, tiltDeg) => {
        btn.style.transform =
            'translate3d(' +
                x.toFixed(2) +
                'px,' +
                y.toFixed(2) +
                'px,0) ' +
                'rotate(' +
                tiltDeg.toFixed(3) +
                'deg) ' +
                'scale(' +
                scale.toFixed(4) +
                ')';
    };
    scrollNearEdge(dragCtx) {
        const { navEl } = this.model;
        const { AUTO_SCROLL_ZONE_PX, AUTO_SCROLL_MAX_STEP } = this;
        // Gentle auto-scroll when dragging near top/bottom edge of #mainNav
        if (navEl.scrollHeight > navEl.clientHeight + 2) {
            var navRect = navEl.getBoundingClientRect();
            var scrollDelta = 0;
            if (dragCtx.pointerY < navRect.top + AUTO_SCROLL_ZONE_PX) {
                var topRatio = Math.max(0, Math.min(1, (navRect.top + AUTO_SCROLL_ZONE_PX - dragCtx.pointerY) / AUTO_SCROLL_ZONE_PX));
                scrollDelta = -Math.ceil(topRatio * AUTO_SCROLL_MAX_STEP);
            }
            else if (dragCtx.pointerY > navRect.bottom - AUTO_SCROLL_ZONE_PX) {
                var botRatio = Math.max(0, Math.min(1, (dragCtx.pointerY - (navRect.bottom - AUTO_SCROLL_ZONE_PX)) / AUTO_SCROLL_ZONE_PX));
                scrollDelta = Math.ceil(botRatio * AUTO_SCROLL_MAX_STEP);
            }
            if (scrollDelta !== 0) {
                navEl.scrollTop += scrollDelta;
            }
        }
    }
    stepDragFrame = (dragCtx, now) => {
        const { logic, state, navEl } = this.model;
        const { prefersReducedMotion } = this.selectors;
        const { HYSTERESIS_PX, LIFT_SCALE_TARGET, RUBBER_X_MAX, TILT_MAX_DEG, getDragSiblings, animateSiblingSpringFlip, applyFloatingTransform, } = this;
        const stepDragFrame = this.stepDragFrame;
        if (!dragCtx || state.drag !== dragCtx || !dragCtx.active)
            return;
        var frameNow = typeof now === 'number' ? now : performance.now();
        var dt = dragCtx.lastFrameNow ? (frameNow - dragCtx.lastFrameNow) / 1000 : 0.016;
        dragCtx.lastFrameNow = frameNow;
        var reduced = prefersReducedMotion();
        this.scrollNearEdge(dragCtx);
        var listRect = dragCtx.listEl.getBoundingClientRect();
        var navViewport = navEl.getBoundingClientRect();
        var minTop = Math.max(navViewport.top - 10, listRect.top - 14);
        var maxTop = Math.min(navViewport.bottom - dragCtx.itemHeight + 10, listRect.bottom - dragCtx.itemHeight + 14);
        if (maxTop < minTop) {
            minTop = listRect.top - 10;
            maxTop = Math.max(minTop, listRect.bottom - dragCtx.itemHeight + 10);
        }
        var desiredTop = dragCtx.pointerY - dragCtx.grabOffsetY;
        var clampedTop = Math.max(minTop, Math.min(maxTop, desiredTop));
        var targetDy = clampedTop - dragCtx.originTop;
        var targetDx = reduced ? 0 : logic.computeRubberBandOffset(dragCtx.pointerX - dragCtx.startX, RUBBER_X_MAX);
        if (reduced) {
            dragCtx.springY = targetDy;
            dragCtx.velY = 0;
            dragCtx.springX = 0;
            dragCtx.velX = 0;
            dragCtx.springScale = 1.015;
            dragCtx.velScale = 0;
            dragCtx.springTilt = 0;
            dragCtx.velTilt = 0;
        }
        else {
            // High-stiffness silky vertical follow (tight 1:1 tracking with micro-jitter smoothing)
            var nextY = logic.stepSpring1D(dragCtx.springY, dragCtx.velY, targetDy, dt, 1080, 62);
            dragCtx.springY = nextY.value;
            dragCtx.velY = nextY.velocity;
            // Soft horizontal rubber-band excursion
            var nextX = logic.stepSpring1D(dragCtx.springX, dragCtx.velX, targetDx, dt, 420, 32);
            dragCtx.springX = nextX.value;
            dragCtx.velX = nextX.velocity;
            // Organic lift scale pop
            var nextScale = logic.stepSpring1D(dragCtx.springScale, dragCtx.velScale, LIFT_SCALE_TARGET, dt, 460, 24);
            dragCtx.springScale = nextScale.value;
            dragCtx.velScale = nextScale.velocity;
            // Subtle velocity-reactive tilt that gracefully returns to 0deg at rest
            var targetTilt = logic.computeDragTiltDeg(dragCtx.velY, TILT_MAX_DEG);
            var nextTilt = logic.stepSpring1D(dragCtx.springTilt, dragCtx.velTilt, targetTilt, dt, 240, 22);
            dragCtx.springTilt = nextTilt.value;
            dragCtx.velTilt = nextTilt.velocity;
        }
        dragCtx.currentDy = dragCtx.springY;
        applyFloatingTransform(dragCtx.btn, dragCtx.springX, dragCtx.springY, dragCtx.springScale, dragCtx.springTilt);
        // Determine target placeholder slot among visible siblings using midpoint + hysteresis
        var dragCenterY = dragCtx.originTop + dragCtx.springY + dragCtx.itemHeight * 0.5;
        var siblings = getDragSiblings(dragCtx);
        var ph = dragCtx.placeholder;
        var children = Array.from(dragCtx.listEl.children);
        var phDomIdx = children.indexOf(ph);
        var targetInsertBefore = null;
        var shouldMove = false;
        for (var i = 0; i < siblings.length; i++) {
            var sib = siblings[i];
            var sibDomIdx = children.indexOf(sib);
            var r = sib.getBoundingClientRect();
            var mid = r.top + r.height * 0.5;
            if (sibDomIdx < phDomIdx) {
                if (dragCenterY < mid - HYSTERESIS_PX) {
                    targetInsertBefore = sib;
                    shouldMove = true;
                    break;
                }
            }
            else {
                if (dragCenterY > mid + HYSTERESIS_PX) {
                    targetInsertBefore = sib.nextSibling;
                    shouldMove = true;
                }
                else {
                    break;
                }
            }
        }
        if (shouldMove) {
            var prevSibling = ph.previousElementSibling;
            var nextSibling = ph.nextElementSibling;
            var canSwap = (targetInsertBefore !== ph &&
                targetInsertBefore !== nextSibling &&
                !(targetInsertBefore === null && !nextSibling)) ||
                (prevSibling && targetInsertBefore === prevSibling);
            if (canSwap) {
                const beforeTops = new Map();
                for (var s = 0; s < siblings.length; s++) {
                    beforeTops.set(siblings[s], siblings[s].getBoundingClientRect().top);
                }
                dragCtx.listEl.insertBefore(ph, targetInsertBefore);
                dragCtx.changed = true;
                animateSiblingSpringFlip(siblings, beforeTops);
            }
        }
        dragCtx.rafId = requestAnimationFrame(function (ts) {
            stepDragFrame(dragCtx, ts);
        });
    };
    activateDrag = (dragCtx) => {
        const { state, sidebarEl } = this.model;
        const { applyFloatingTransform, stepDragFrame } = this;
        if (!dragCtx || state.drag !== dragCtx || dragCtx.active)
            return;
        var btn = dragCtx.btn;
        var listEl = dragCtx.listEl;
        if (typeof window.__lgCancelSpringFor === 'function') {
            window.__lgCancelSpringFor(btn);
        }
        // Clear any residual transform before measuring anchor geometry
        btn.classList.remove('is-drag-holding', 'is-drag-landed');
        btn.style.transition = 'none';
        btn.style.transform = '';
        var rect = btn.getBoundingClientRect();
        var cs = window.getComputedStyle(btn);
        var ph = document.createElement('div');
        ph.className = 'nav-drag-placeholder';
        ph.setAttribute('aria-hidden', 'true');
        ph.style.height = rect.height.toFixed(2) + 'px';
        ph.style.marginTop = cs.marginTop;
        ph.style.marginBottom = cs.marginBottom;
        listEl.insertBefore(ph, btn);
        dragCtx.placeholder = ph;
        dragCtx.originLeft = rect.left;
        dragCtx.originTop = rect.top;
        dragCtx.itemHeight = rect.height;
        dragCtx.grabOffsetY = dragCtx.pointerY - rect.top;
        dragCtx.currentDy = 0;
        dragCtx.springX = 0;
        dragCtx.velX = 0;
        dragCtx.springY = 0;
        dragCtx.velY = 0;
        dragCtx.springScale = 1;
        dragCtx.velScale = 0.65;
        dragCtx.springTilt = 0;
        dragCtx.velTilt = 0;
        dragCtx.lastFrameNow = performance.now();
        dragCtx.active = true;
        document.documentElement.dataset.sidebarDragging = '1';
        sidebarEl.classList.add('is-reordering');
        btn.style.position = 'fixed';
        btn.style.left = rect.left.toFixed(2) + 'px';
        btn.style.top = rect.top.toFixed(2) + 'px';
        btn.style.width = rect.width.toFixed(2) + 'px';
        btn.style.height = rect.height.toFixed(2) + 'px';
        btn.style.margin = '0';
        btn.style.zIndex = '9999';
        btn.style.pointerEvents = 'none';
        btn.style.willChange = 'transform';
        btn.style.transition = 'none';
        btn.style.transform = 'none';
        // Compensate when an ancestor (.sidebar with backdrop-filter) creates a fixed containing block
        var placedRect = btn.getBoundingClientRect();
        var cbLeft = placedRect.left - rect.left;
        var cbTop = placedRect.top - rect.top;
        if (Math.abs(cbLeft) > 0.25 || Math.abs(cbTop) > 0.25) {
            btn.style.left = (rect.left - cbLeft).toFixed(2) + 'px';
            btn.style.top = (rect.top - cbTop).toFixed(2) + 'px';
        }
        applyFloatingTransform(btn, 0, 0, 1, 0);
        btn.classList.add('is-dragging');
        try {
            btn.setPointerCapture(dragCtx.pointerId);
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:fallback:activateDrag.setPointerCapture');
        }
        if (navigator.vibrate) {
            try {
                navigator.vibrate(10);
            }
            catch (_) {
                globalThis.noteFallback?.('sidebar-nav:fallback:activateDrag.vibrate');
            }
        }
        dragCtx.rafId = requestAnimationFrame(function (ts) {
            stepDragFrame(dragCtx, ts);
        });
    };
    handlePointerDown = (ev) => {
        const { LONG_PRESS_MS, state } = this.model;
        const { getCapsuleId, isBaseHiddenCapsule, getGroupListEl, getGroupCapsules } = this.selectors;
        const { activateDrag } = this;
        const drag = this;
        if (ev.button !== 0 && ev.pointerType === 'mouse')
            return;
        if (window.matchMedia && window.matchMedia('(max-width: 860px)').matches)
            return;
        if (typeof drag.activeSettleCleanup === 'function') {
            drag.activeSettleCleanup();
            drag.activeSettleCleanup = null;
        }
        var btn = ev.target?.closest
            ? ev.target.closest('#mainNav .nav-item')
            : null;
        if (!btn)
            return;
        var groupEl = btn.closest('.nav-module-group[data-nav-module]');
        const listEl = getGroupListEl(groupEl);
        if (!groupEl || !listEl)
            return;
        var visibleSiblings = getGroupCapsules(groupEl).filter(function (el) {
            return !isBaseHiddenCapsule(el) && !el.hidden;
        });
        if (visibleSiblings.length < 2)
            return;
        var isHandle = Boolean(ev.target?.closest?.('.nav-drag-handle'));
        var startX = ev.clientX;
        var startY = ev.clientY;
        var pointerId = ev.pointerId;
        var initialOrder = getGroupCapsules(groupEl).map(getCapsuleId);
        var dragCtx = {
            btn: btn,
            groupEl: groupEl,
            listEl: listEl,
            modId: groupEl.dataset.navModule,
            movedId: getCapsuleId(btn),
            viaHandle: isHandle,
            startX: startX,
            startY: startY,
            pointerX: startX,
            pointerY: startY,
            pointerId: pointerId,
            originLeft: 0,
            originTop: 0,
            itemHeight: 0,
            grabOffsetY: 0,
            currentDy: 0,
            springX: 0,
            velX: 0,
            springY: 0,
            velY: 0,
            springScale: 1,
            velScale: 0,
            springTilt: 0,
            velTilt: 0,
            lastFrameNow: 0,
            placeholder: null,
            rafId: 0,
            active: false,
            changed: false,
            initialOrder: initialOrder,
            timer: null,
        };
        state.drag = dragCtx;
        if (isHandle) {
            ev.preventDefault();
            activateDrag(dragCtx);
            return;
        }
        dragCtx.timer = setTimeout(function () {
            activateDrag(dragCtx);
        }, LONG_PRESS_MS);
    };
    handlePointerMove = (ev) => {
        const { MOVE_CANCEL_PX, state } = this.model;
        const dragCtx = state.drag;
        if (!dragCtx)
            return;
        dragCtx.pointerX = ev.clientX;
        dragCtx.pointerY = ev.clientY;
        if (!dragCtx.active) {
            var dist = Math.hypot(ev.clientX - dragCtx.startX, ev.clientY - dragCtx.startY);
            if (dist > MOVE_CANCEL_PX) {
                clearTimeout(dragCtx.timer ?? undefined);
                dragCtx.btn.classList.remove('is-drag-holding');
                state.drag = null;
            }
            return;
        }
        ev.preventDefault();
    };
    finishDrag = (ev) => {
        const { logic, state } = this.model;
        const { getCapsuleId, getGroupCapsules, prefersReducedMotion } = this.selectors;
        const { SETTLE_MAX_MS, clearDragVisuals, triggerLandedPulse, commitGroupOrder, applyFloatingTransform } = this;
        const drag = this;
        const dragCtx = state.drag;
        if (!dragCtx)
            return;
        clearTimeout(dragCtx.timer ?? undefined);
        if (dragCtx.rafId) {
            cancelAnimationFrame(dragCtx.rafId);
            dragCtx.rafId = 0;
        }
        state.drag = null;
        var wasActive = dragCtx.active;
        var didChange = dragCtx.changed;
        var groupEl = dragCtx.groupEl;
        var listEl = dragCtx.listEl;
        var btn = dragCtx.btn;
        const ph = dragCtx.placeholder;
        var movedId = dragCtx.movedId;
        if (wasActive && ev && ev.pointerId !== undefined) {
            try {
                btn.releasePointerCapture(ev.pointerId);
            }
            catch (_) {
                globalThis.noteFallback?.('sidebar-nav:cleanup:finishDrag.releasePointerCapture');
            }
        }
        if (!wasActive) {
            clearDragVisuals();
            return;
        }
        state.suppressNextClickUntil = Date.now() + 420;
        var settled = false;
        var settleRaf = 0;
        var settleFallbackTimer = 0;
        var finalize = function () {
            if (settled)
                return;
            settled = true;
            if (settleRaf) {
                cancelAnimationFrame(settleRaf);
                settleRaf = 0;
            }
            if (settleFallbackTimer) {
                clearTimeout(settleFallbackTimer);
                settleFallbackTimer = 0;
            }
            drag.activeSettleCleanup = null;
            if (ph && ph.parentNode === listEl) {
                listEl.insertBefore(btn, ph);
                listEl.removeChild(ph);
            }
            clearDragVisuals();
            var nextOrder = getGroupCapsules(groupEl).map(getCapsuleId);
            var actuallyChanged = didChange && nextOrder.join('|') !== dragCtx.initialOrder.join('|');
            if (actuallyChanged) {
                commitGroupOrder(groupEl, movedId);
                triggerLandedPulse(btn);
            }
        };
        if (!ph || !ph.isConnected || prefersReducedMotion()) {
            finalize();
            return;
        }
        // Spring-powered drop settle: carries release velocity smoothly into the live placeholder slot
        btn.classList.remove('is-dragging');
        btn.classList.add('is-drag-settling');
        btn.style.transition = 'box-shadow 180ms ease, background 180ms ease';
        var sx = dragCtx.springX;
        var vx = dragCtx.velX * 0.4;
        var sy = dragCtx.springY;
        var vy = Math.max(-900, Math.min(900, dragCtx.velY * 0.45));
        var sc = dragCtx.springScale;
        var vsc = dragCtx.velScale * 0.35;
        var tl = dragCtx.springTilt;
        var vtl = dragCtx.velTilt * 0.35;
        var startSettle = performance.now();
        var lastSettle = startSettle;
        var stepSettle = function (_now) {
            if (settled)
                return;
            if (!ph.isConnected) {
                finalize();
                return;
            }
            var currentNow = performance.now();
            var dt = (currentNow - lastSettle) / 1000;
            lastSettle = currentNow;
            var targetDy = ph.getBoundingClientRect().top - dragCtx.originTop;
            var nx = logic.stepSpring1D(sx, vx, 0, dt, 540, 38);
            sx = nx.value;
            vx = nx.velocity;
            var ny = logic.stepSpring1D(sy, vy, targetDy, dt, 580, 40);
            sy = ny.value;
            vy = ny.velocity;
            var nsc = logic.stepSpring1D(sc, vsc, 1, dt, 520, 34);
            sc = nsc.value;
            vsc = nsc.velocity;
            var ntl = logic.stepSpring1D(tl, vtl, 0, dt, 480, 34);
            tl = ntl.value;
            vtl = ntl.velocity;
            applyFloatingTransform(btn, sx, sy, sc, tl);
            var elapsed = currentNow - startSettle;
            var donePos = Math.abs(sy - targetDy) < 0.35 && Math.abs(vy) < 4 && Math.abs(sx) < 0.25;
            var doneShape = Math.abs(sc - 1) < 0.002 && Math.abs(tl) < 0.05;
            if ((donePos && doneShape) || elapsed >= SETTLE_MAX_MS) {
                finalize();
                return;
            }
            settleRaf = requestAnimationFrame(stepSettle);
        };
        settleFallbackTimer = setTimeout(finalize, SETTLE_MAX_MS + 35);
        settleRaf = requestAnimationFrame(stepSettle);
        drag.activeSettleCleanup = finalize;
    };
}
function bindSidebarReordering(model, selectors, prefs, layout) {
    const drag = new SidebarDragController(model, selectors, prefs, layout);
    const { logic, state, navEl } = model;
    const { getCapsuleId, isBaseHiddenCapsule, getGroupCapsules } = selectors;
    const { persistState } = prefs;
    const { renderSidebar } = layout;
    const { handlePointerDown, handlePointerMove, finishDrag } = drag;
    // Suppress click navigation on drag-handle taps or right after a drag completes
    navEl.addEventListener('click', function (ev) {
        var onHandle = Boolean(ev.target?.closest?.('.nav-drag-handle'));
        if (onHandle || Date.now() < state.suppressNextClickUntil) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
        }
    }, true);
    navEl.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    // Keyboard accessibility: Alt + ArrowUp / ArrowDown reorders focused capsule within its module
    navEl.addEventListener('keydown', function (ev) {
        if (!ev.altKey || (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown'))
            return;
        var btn = ev.target?.closest
            ? ev.target.closest('#mainNav .nav-item')
            : null;
        if (!btn)
            return;
        var groupEl = btn.closest('.nav-module-group[data-nav-module]');
        if (!groupEl)
            return;
        ev.preventDefault();
        var modId = groupEl.dataset.navModule;
        var allCapsules = getGroupCapsules(groupEl);
        var visibleCapsules = allCapsules.filter(function (el) {
            return !isBaseHiddenCapsule(el) && !el.hidden;
        });
        var visIdx = visibleCapsules.indexOf(btn);
        if (visIdx < 0)
            return;
        var nextVisIdx = ev.key === 'ArrowUp' ? Math.max(0, visIdx - 1) : Math.min(visibleCapsules.length - 1, visIdx + 1);
        if (nextVisIdx === visIdx)
            return;
        var allIds = allCapsules.map(getCapsuleId);
        var movedId = getCapsuleId(btn);
        var targetId = getCapsuleId(visibleCapsules[nextVisIdx]);
        var targetAllIdx = allIds.indexOf(targetId);
        var reordered = logic.reorderItemInList(allIds, movedId, targetAllIdx);
        state.orderByModule[modId] = reordered;
        persistState();
        renderSidebar();
        btn.focus();
    });
}
