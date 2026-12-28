// ── Apple WWDC25 P2-2 & P2-5：触发源锚定 145ms Popover 收缩溶解、顶栏胶囊簇共享流体高光水滴、内部长滚动列表 16px 渐隐边缘 ──
(function initLiquidP2Enhancements() {
    var POPOVER_CLOSE_MS = 145;
    var closeTimers = new WeakMap();
    function isSimpleOrReducedMode(onlySimple) {
        var root = document.documentElement;
        if (!root)
            return false;
        var variant = (root.dataset && root.dataset.themeVariant) ||
            (root.getAttribute && root.getAttribute('data-theme-variant')) ||
            '';
        if (variant === 'google-dark' || variant === 'google-light')
            return true;
        if (!onlySimple && root.classList && root.classList.contains('spring-reduced-motion'))
            return true;
        return false;
    }
    // 1) P2-2a: 触发源锚定 145ms Popover 收缩溶解控制器
    function cancelPopoverClose(popEl) {
        if (!popEl)
            return;
        var entry = closeTimers.get(popEl);
        if (entry) {
            clearTimeout(entry.tid);
            closeTimers.delete(popEl);
        }
        if (popEl.classList)
            popEl.classList.remove('is-pop-closing');
    }
    function anchorPopoverOrigin(popEl, triggerEl, useCached) {
        if (!popEl || !triggerEl || !popEl.style)
            return;
        if (useCached && popEl.__lgCachedOrigin && popEl.__lgOriginTrigger === triggerEl) {
            if (popEl.style.transformOrigin !== popEl.__lgCachedOrigin) {
                popEl.style.transformOrigin = popEl.__lgCachedOrigin;
            }
            return;
        }
        if (typeof popEl.getBoundingClientRect !== 'function' || typeof triggerEl.getBoundingClientRect !== 'function')
            return;
        var pr = popEl.getBoundingClientRect();
        var tr = triggerEl.getBoundingClientRect();
        if (!(pr && tr && pr.width > 0 && pr.height > 0 && tr.width > 0 && tr.height > 0))
            return;
        var tx = tr.left + tr.width * 0.5 - pr.left;
        var ty = tr.top + tr.height * 0.5 - pr.top;
        var ox = Math.max(-48, Math.min(pr.width + 48, tx));
        var oy = Math.max(-48, Math.min(pr.height + 48, ty));
        var originStr = ox.toFixed(1) + 'px ' + oy.toFixed(1) + 'px';
        popEl.__lgCachedOrigin = originStr;
        popEl.__lgOriginTrigger = triggerEl;
        popEl.style.transformOrigin = originStr;
    }
    var activeExclusivePopovers = new Map();
    var popoverOpenTimestamps = new WeakMap();
    var popoverWaapiMap = new WeakMap();
    const { isPopoverOpen, openPopover, closePopover } = createGlassPopovers({ popoverWaapiMap, isSimpleOrReducedMode, cancelPopoverClose, anchorPopoverOrigin, activeExclusivePopovers, popoverOpenTimestamps, POPOVER_CLOSE_MS, closeTimers });
    window.__lgPopover = {
        closeMs: POPOVER_CLOSE_MS,
        isOpen: isPopoverOpen,
        open: openPopover,
        close: closePopover,
        cancelClose: cancelPopoverClose,
        anchorOrigin: anchorPopoverOrigin,
    };
    // 2) P2-2b: 顶栏 .lg-capsule-group 胶囊簇内部共享流体悬浮高光水滴
    var capsuleBound = new WeakSet();
    var capsuleActiveBtn = new WeakMap();
    const { syncCapsuleHoverButton, clearCapsuleHoverGroup, initCapsuleGroup, scanCapsuleGroups } = createCapsuleInteractions({ isSimpleOrReducedMode, capsuleActiveBtn, capsuleBound });
    scanCapsuleGroups(document);
    window.__lgCapsuleHover = {
        initGroup: initCapsuleGroup,
        scan: scanCapsuleGroups,
        syncButton: syncCapsuleHoverButton,
        clearGroup: clearCapsuleHoverGroup,
        getSpringProfile: function (el) {
            return typeof window.__lgGetSpringProfile === 'function' ? window.__lgGetSpringProfile(el) : null;
        },
    };
    initGlassScrollMasks(isSimpleOrReducedMode);
    bindOverlayScrollbar(isSimpleOrReducedMode);
})();
function initGlassScrollMasks(isSimpleOrReducedMode) {
    // 3) P2-5 & P3-1: 内部可滚动长列表与悬浮会话抽屉体上下缘 16px 渐隐溶解遮罩（严格排除 #mainNav 侧边栏防裁切 outerContour 透镜）
    var INTERNAL_SCROLL_SELECTOR = '#memV2ProfileList, #memGroupScopeList, #memWikiList, .mem-fact-list, .mem-event-timeline, #liveTimeline, .sess-drawer-body';
    function clearScrollMaskAttr(el) {
        if (!el)
            return '';
        if (typeof el.removeAttribute === 'function')
            el.removeAttribute('data-lg-scroll-mask');
        if (el.dataset && 'lgScrollMask' in el.dataset)
            delete el.dataset.lgScrollMask;
        return '';
    }
    function syncInternalScrollElement(el) {
        if (!el || el.id === 'mainNav' || (el.classList && el.classList.contains('nav'))) {
            return clearScrollMaskAttr(el);
        }
        if (isSimpleOrReducedMode(true)) {
            return clearScrollMaskAttr(el);
        }
        var sh = Number(el.scrollHeight) || 0;
        var ch = Number(el.clientHeight) || 0;
        var overflow = sh - ch;
        if (!(overflow > 6)) {
            return clearScrollMaskAttr(el);
        }
        var st = Math.max(0, Number(el.scrollTop) || 0);
        var hasTop = st > 3;
        var hasBottom = overflow - st > 3;
        var maskState = hasTop && hasBottom ? 'both' : hasTop ? 'top' : hasBottom ? 'bottom' : '';
        if (!maskState)
            return clearScrollMaskAttr(el);
        if (typeof el.setAttribute === 'function')
            el.setAttribute('data-lg-scroll-mask', maskState);
        if (el.dataset)
            el.dataset.lgScrollMask = maskState;
        return maskState;
    }
    function scanInternalScrollMasks(root) {
        var scope = root || document;
        if (!scope || typeof scope.querySelectorAll !== 'function')
            return;
        var list = scope.querySelectorAll(INTERNAL_SCROLL_SELECTOR);
        for (var i = 0; i < list.length; i++) {
            syncInternalScrollElement(list[i]);
        }
    }
    document.addEventListener('scroll', function (ev) {
        var t = ev && ev.target;
        if (!t || t === document || t === document.documentElement || t === document.body)
            return;
        if (t.matches && t.matches(HSCROLL_SELECTOR)) {
            syncHorizontalScrollElement(t);
        }
        if (t.id === 'mainNav' || (t.classList && t.classList.contains('nav')))
            return;
        if (t.matches && t.matches(INTERNAL_SCROLL_SELECTOR)) {
            syncInternalScrollElement(t);
        }
    }, { capture: true, passive: true });
    // 4) P4-2: 窄窗口/内嵌侧边面板 (<=860px) 横向一级导航 #mainNav 与 (<=560px) 横向分段轨左右 14px 渐隐遮罩
    //    桌面端 (>860px) 严格清除 #mainNav 水平遮罩，确保纵向一级导航水滴透镜 outerContour 零裁切
    var HSCROLL_SELECTOR = '#mainNav, .v2-main-tabs, .page-jump-nav, .sess-filter-tabs';
    function clearHScrollMaskAttr(el) {
        if (!el)
            return '';
        if (typeof el.removeAttribute === 'function')
            el.removeAttribute('data-lg-hscroll-mask');
        if (el.dataset && 'lgHscrollMask' in el.dataset)
            delete el.dataset.lgHscrollMask;
        return '';
    }
    function isHorizontalCompactEligible(el) {
        if (!el || isSimpleOrReducedMode(true))
            return false;
        if (el.classList && el.classList.contains('lg-bottom-dock')) {
            return true;
        }
        var vw = Number(window.innerWidth) || 1280;
        if (el.id === 'mainNav' || (el.classList && el.classList.contains('nav'))) {
            return vw <= 860;
        }
        return vw <= 560;
    }
    function syncHorizontalScrollElement(el) {
        if (!isHorizontalCompactEligible(el)) {
            return clearHScrollMaskAttr(el);
        }
        var sw = Number(el.scrollWidth) || 0;
        var cw = Number(el.clientWidth) || 0;
        var overflow = sw - cw;
        if (!(overflow > 6)) {
            return clearHScrollMaskAttr(el);
        }
        var sl = Math.max(0, Number(el.scrollLeft) || 0);
        var hasLeft = sl > 3;
        var hasRight = overflow - sl > 3;
        var maskState = hasLeft && hasRight ? 'both' : hasLeft ? 'left' : hasRight ? 'right' : '';
        if (!maskState)
            return clearHScrollMaskAttr(el);
        if (typeof el.setAttribute === 'function')
            el.setAttribute('data-lg-hscroll-mask', maskState);
        if (el.dataset)
            el.dataset.lgHscrollMask = maskState;
        return maskState;
    }
    function scanHorizontalScrollMasks(root) {
        var scope = root || document;
        if (!scope || typeof scope.querySelectorAll !== 'function')
            return;
        var list = scope.querySelectorAll(HSCROLL_SELECTOR);
        for (var i = 0; i < list.length; i++) {
            syncHorizontalScrollElement(list[i]);
        }
    }
    window.addEventListener('resize', function () {
        scanInternalScrollMasks(document);
        scanHorizontalScrollMasks(document);
    }, { passive: true });
    scanInternalScrollMasks(document);
    scanHorizontalScrollMasks(document);
    window.__lgInternalScrollMask = {
        selector: INTERNAL_SCROLL_SELECTOR,
        syncElement: syncInternalScrollElement,
        scanAll: scanInternalScrollMasks,
    };
    window.__lgHorizontalScrollMask = {
        selector: HSCROLL_SELECTOR,
        syncElement: syncHorizontalScrollElement,
        scanAll: scanHorizontalScrollMasks,
    };
}
function bindOverlayScrollbar(isSimpleOrReducedMode) {
    // 5) v3.5.0-beta.41: macOS Tahoe 无槽悬浮滚动条活动显影与 650ms 静默自动隐匿（零 rAF · 零 DOM 布局读取）
    var lgScrollHideTimer = 0;
    function pulseOverlayScrollbarActivity() {
        var root = document.documentElement;
        if (!root || !root.classList || isSimpleOrReducedMode(true))
            return;
        if (!root.classList.contains('is-lg-scrolling')) {
            root.classList.add('is-lg-scrolling');
        }
        if (lgScrollHideTimer)
            clearTimeout(lgScrollHideTimer);
        lgScrollHideTimer = setTimeout(function () {
            lgScrollHideTimer = 0;
            if (root.classList)
                root.classList.remove('is-lg-scrolling');
        }, 650);
    }
    window.addEventListener('scroll', pulseOverlayScrollbarActivity, { passive: true });
    document.addEventListener('scroll', pulseOverlayScrollbarActivity, { capture: true, passive: true });
}
function createGlassPopovers(context) {
    const { popoverWaapiMap, isSimpleOrReducedMode, cancelPopoverClose, anchorPopoverOrigin, activeExclusivePopovers, popoverOpenTimestamps, } = context;
    function clearPopoverWaapi(popEl) {
        if (!popEl)
            return;
        var anim = popoverWaapiMap.get(popEl);
        if (anim) {
            try {
                anim.cancel();
            }
            catch (_) {
                globalThis.noteFallback?.('liquid-glass-enhancers:cleanup:clearPopoverWaapi.cancel');
            }
            popoverWaapiMap.delete(popEl);
        }
        if (popEl.style && popEl.style.animation === 'none') {
            popEl.style.animation = '';
        }
    }
    function isPopoverOpen(popEl) {
        return Boolean(popEl && !popEl.hidden && !(popEl.classList && popEl.classList.contains('is-pop-closing')));
    }
    const closePopover = createPopoverCloser(context, clearPopoverWaapi);
    function openPopover(popEl, triggerEl, opts) {
        if (!popEl)
            return;
        var options = opts || {};
        var group = options.exclusiveGroup || '';
        if (group) {
            activeExclusivePopovers.forEach(function (meta, otherEl) {
                if (otherEl !== popEl && meta && meta.group === group && isPopoverOpen(otherEl)) {
                    closePopover(otherEl, meta.triggerEl, { onClosed: meta.onClosed });
                    if (typeof meta.onClosed === 'function')
                        meta.onClosed();
                }
            });
            activeExclusivePopovers.set(popEl, {
                group: group,
                triggerEl: triggerEl || null,
                onClosed: typeof options.onClosed === 'function' ? options.onClosed : null,
            });
        }
        var wasClosingMidFlight = Boolean(!popEl.hidden && popEl.classList && popEl.classList.contains('is-pop-closing'));
        var snapOp = '';
        var snapTf = '';
        if (wasClosingMidFlight && typeof window.getComputedStyle === 'function') {
            var cs = window.getComputedStyle(popEl);
            snapOp = cs && cs.opacity ? String(cs.opacity) : '';
            snapTf = cs && cs.transform && cs.transform !== 'none' ? String(cs.transform) : '';
        }
        clearPopoverWaapi(popEl);
        cancelPopoverClose(popEl);
        popoverOpenTimestamps.set(popEl, Date.now());
        if (!isSimpleOrReducedMode(false) && typeof window.__lgYieldWebglForTransition === 'function') {
            window.__lgYieldWebglForTransition(390);
        }
        if (wasClosingMidFlight && !isSimpleOrReducedMode(false) && snapTf && typeof popEl.animate === 'function') {
            popEl.hidden = false;
            anchorPopoverOrigin(popEl, triggerEl, true);
            if (popEl.style)
                popEl.style.animation = 'none';
            var anim = popEl.animate([
                { opacity: snapOp || '0.4', transform: snapTf },
                { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            ], { duration: 195, easing: 'cubic-bezier(0.22, 1.02, 0.36, 1)' });
            popoverWaapiMap.set(popEl, anim);
            anim.onfinish = function () {
                if (popoverWaapiMap.get(popEl) === anim)
                    clearPopoverWaapi(popEl);
            };
            return;
        }
        if (popEl.style)
            popEl.style.animationName = 'none';
        popEl.hidden = false;
        anchorPopoverOrigin(popEl, triggerEl, false);
        if (popEl.style) {
            void popEl.offsetWidth;
            popEl.style.animationName = '';
        }
    }
    return { isPopoverOpen, openPopover, closePopover };
}
function createPopoverCloser(context, clearPopoverWaapi) {
    const { popoverWaapiMap, isSimpleOrReducedMode, cancelPopoverClose, anchorPopoverOrigin, popoverOpenTimestamps, POPOVER_CLOSE_MS, closeTimers } = context;
    function closePopover(popEl, triggerEl, opts) {
        if (!popEl)
            return;
        var options = opts || {};
        var removeOnFinish = Boolean(options.removeOnFinish);
        var onClosed = typeof options.onClosed === 'function' ? options.onClosed : null;
        var immediate = Boolean(options.immediate) || isSimpleOrReducedMode(false);
        if (immediate) {
            clearPopoverWaapi(popEl);
            cancelPopoverClose(popEl);
            if (removeOnFinish) {
                if (popEl.parentNode)
                    popEl.parentNode.removeChild(popEl);
            }
            else {
                popEl.hidden = true;
            }
            if (onClosed)
                onClosed();
            return;
        }
        if (popEl.hidden && !removeOnFinish) {
            clearPopoverWaapi(popEl);
            cancelPopoverClose(popEl);
            if (onClosed)
                onClosed();
            return;
        }
        // 若已在收缩关闭途中，合并回调避免重复重置动画
        var existing = closeTimers.get(popEl);
        if (existing && popEl.classList && popEl.classList.contains('is-pop-closing')) {
            if (onClosed)
                existing.callbacks.push(onClosed);
            if (removeOnFinish)
                existing.removeOnFinish = true;
            return;
        }
        var openedAt = popoverOpenTimestamps.get(popEl) || 0;
        var wasOpeningMidFlight = Date.now() - openedAt < 220;
        var snapOp = '';
        var snapTf = '';
        if (wasOpeningMidFlight && typeof window.getComputedStyle === 'function') {
            var csClose = window.getComputedStyle(popEl);
            snapOp = csClose && csClose.opacity ? String(csClose.opacity) : '';
            snapTf = csClose && csClose.transform && csClose.transform !== 'none' ? String(csClose.transform) : '';
        }
        clearPopoverWaapi(popEl);
        if (typeof window.__lgYieldWebglForTransition === 'function') {
            window.__lgYieldWebglForTransition(155);
        }
        anchorPopoverOrigin(popEl, triggerEl, true);
        if (popEl.classList)
            popEl.classList.add('is-pop-closing');
        if (wasOpeningMidFlight && snapTf && typeof popEl.animate === 'function') {
            if (popEl.style)
                popEl.style.animation = 'none';
            var cAnim = popEl.animate([
                { opacity: snapOp || '0.8', transform: snapTf },
                { opacity: 0, transform: 'translate3d(0, -4px, 0) scale(0.95)' },
            ], { duration: POPOVER_CLOSE_MS, easing: 'cubic-bezier(0.32, 0, 0.67, 0)' });
            popoverWaapiMap.set(popEl, cAnim);
        }
        var state = {
            removeOnFinish: removeOnFinish,
            callbacks: onClosed ? [onClosed] : [],
            tid: 0,
        };
        state.tid = setTimeout(function () {
            closeTimers.delete(popEl);
            clearPopoverWaapi(popEl);
            if (popEl.classList)
                popEl.classList.remove('is-pop-closing');
            if (state.removeOnFinish) {
                if (popEl.parentNode)
                    popEl.parentNode.removeChild(popEl);
            }
            else {
                popEl.hidden = true;
            }
            for (var i = 0; i < state.callbacks.length; i++) {
                state.callbacks[i]();
            }
        }, POPOVER_CLOSE_MS);
        closeTimers.set(popEl, state);
    }
    return closePopover;
}
function createCapsuleInteractions({ isSimpleOrReducedMode, capsuleActiveBtn, capsuleBound }) {
    function ensureCapsuleHoverPill(group) {
        if (!group || !group.children)
            return null;
        for (var i = 0; i < group.children.length; i++) {
            var ch = group.children[i];
            if (ch && ch.classList && ch.classList.contains('lg-capsule-hover'))
                return ch;
        }
        var pill = document.createElement('span');
        pill.className = 'lg-capsule-hover';
        pill.setAttribute('aria-hidden', 'true');
        if (typeof group.prepend === 'function')
            group.prepend(pill);
        else if (group.firstChild)
            group.insertBefore(pill, group.firstChild);
        else
            group.appendChild(pill);
        return pill;
    }
    function resolveCapsuleButton(group, target) {
        if (!group || !target)
            return null;
        var cur = target;
        while (cur && cur !== group) {
            if (cur.parentElement === group && cur.matches && cur.matches('.btn, button, a.btn')) {
                if (cur.hidden || cur.disabled)
                    return null;
                return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }
    function syncCapsuleHoverButton(group, btn) {
        if (!group)
            return null;
        var pill = ensureCapsuleHoverPill(group);
        if (!pill)
            return null;
        if (!btn || isSimpleOrReducedMode(true)) {
            pill.classList.remove('is-active', 'is-snap');
            if (group.classList)
                group.classList.remove('is-capsule-hover');
            capsuleActiveBtn.delete(group);
            return pill;
        }
        var w = Number(btn.offsetWidth) || 0;
        var h = Number(btn.offsetHeight) || 0;
        var x = Number(btn.offsetLeft) || 0;
        var y = Number(btn.offsetTop) || 0;
        if ((w <= 0 || h <= 0) &&
            typeof btn.getBoundingClientRect === 'function' &&
            typeof group.getBoundingClientRect === 'function') {
            var br = btn.getBoundingClientRect();
            var gr = group.getBoundingClientRect();
            if (br.width > 0 && br.height > 0) {
                w = br.width;
                h = br.height;
                x = br.left - gr.left;
                y = br.top - gr.top;
            }
        }
        if (w <= 0 || h <= 0)
            return pill;
        var wasActive = pill.classList.contains('is-active');
        var prevBtn = capsuleActiveBtn.get(group) || null;
        if (!wasActive) {
            pill.classList.add('is-snap');
        }
        else if (prevBtn !== btn) {
            pill.classList.remove('is-snap');
        }
        capsuleActiveBtn.set(group, btn);
        pill.style.width = Math.round(w) + 'px';
        pill.style.height = Math.round(h) + 'px';
        pill.style.transform = 'translate3d(' + Math.round(x) + 'px, ' + Math.round(y) + 'px, 0)';
        pill.classList.add('is-active');
        if (group.classList)
            group.classList.add('is-capsule-hover');
        return pill;
    }
    function clearCapsuleHoverGroup(group) {
        if (!group)
            return;
        var pill = ensureCapsuleHoverPill(group);
        if (pill)
            pill.classList.remove('is-active', 'is-snap');
        if (group.classList)
            group.classList.remove('is-capsule-hover');
        capsuleActiveBtn.delete(group);
    }
    function initCapsuleGroup(group) {
        if (!group || capsuleBound.has(group))
            return;
        capsuleBound.add(group);
        if (group.classList)
            group.classList.add('has-lg-capsule-hover');
        ensureCapsuleHoverPill(group);
        var onMoveIn = function (ev) {
            var btn = resolveCapsuleButton(group, ev.target);
            if (btn)
                syncCapsuleHoverButton(group, btn);
        };
        group.addEventListener('pointerover', onMoveIn, { passive: true });
        group.addEventListener('mouseover', onMoveIn, { passive: true });
        group.addEventListener('focusin', onMoveIn);
        group.addEventListener('pointerleave', function () {
            clearCapsuleHoverGroup(group);
        }, { passive: true });
        group.addEventListener('mouseleave', function () {
            clearCapsuleHoverGroup(group);
        }, { passive: true });
        group.addEventListener('focusout', function (ev) {
            if (ev && ev.relatedTarget && group.contains && group.contains(ev.relatedTarget))
                return;
            clearCapsuleHoverGroup(group);
        });
    }
    function scanCapsuleGroups(root) {
        var scope = root || document;
        if (!scope || typeof scope.querySelectorAll !== 'function')
            return;
        var groups = scope.querySelectorAll('.lg-capsule-group');
        for (var i = 0; i < groups.length; i++)
            initCapsuleGroup(groups[i]);
    }
    return { syncCapsuleHoverButton, clearCapsuleHoverGroup, initCapsuleGroup, scanCapsuleGroups };
}
