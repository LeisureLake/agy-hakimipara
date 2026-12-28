function collectPageInnerCascadeItems(page, visibleSections) {
    if (!Array.isArray(visibleSections) || !visibleSections.length)
        return [];
    const collected = [];
    const seen = new Set(visibleSections);
    const pushValid = (el, cap = 10) => {
        if (!el || seen.has(el) || collected.length >= cap)
            return;
        if (el.hidden || el.offsetParent === null)
            return;
        if (el.classList?.contains('has-lg-thumb') ||
            el.classList?.contains('ms-effort-track') ||
            el.classList?.contains('lg-bottom-dock'))
            return;
        seen.add(el);
        collected.push(el);
    };
    if (page === 'overview') {
        document
            .querySelectorAll('#section-observability:not([hidden]) .ov-live-item')
            .forEach((el) => pushValid(el, 12));
        document
            .querySelectorAll('#section-engine:not([hidden]) #msModelGrid > .ms-model-card, #section-engine:not([hidden]) .ms-scope-sidebar')
            .forEach((el) => pushValid(el, 12));
        return collected;
    }
    for (const sec of visibleSections) {
        if (!sec || typeof sec.querySelectorAll !== 'function')
            continue;
        const beforeCount = collected.length;
        sec.querySelectorAll(primaryCascadeSelectors).forEach((el) => pushValid(el, 10));
        if (collected.length === beforeCount) {
            sec
                .querySelectorAll(':scope > .setting-list, :scope > .bili-switch-grid, :scope > .lg-inset-group, :scope > details.settings-group, :scope > .tool-log-table, #liveToolbar, #liveSplitLayout > *')
                .forEach((el) => pushValid(el, 8));
        }
        if (collected.length >= 10)
            break;
    }
    return collected;
}
function triggerPageCardCascade(page, { dirY = 1, span = 1 } = {}) {
    if (__reducedMotionQuery && __reducedMotionQuery.matches)
        return;
    const streamlined = isStreamlinedMotionTheme();
    const sign = dirY < 0 ? -1 : 1;
    const shiftY = Math.round(sign * Math.min(26, 18 + Math.max(0, (Number(span) || 1) - 1) * 1.3));
    const heading = document.querySelector('.page-heading');
    const dockHost = document.getElementById('lgBottomDockHost');
    const showDockPop = Boolean(dockHost && !dockHost.hidden && !streamlined);
    const topCards = [];
    const visibleSections = [];
    const jumpNav = document.querySelector(`.page-jump-nav[data-page="${page}"]:not([hidden])`);
    if (jumpNav && !jumpNav.classList?.contains('lg-bottom-dock'))
        topCards.push(jumpNav);
    if (page === 'persona') {
        const pWrap = document.getElementById('personaSubNavWrap');
        if (pWrap && !pWrap.hidden && !pWrap.classList?.contains('is-dock-emptied'))
            topCards.push(pWrap);
    }
    if (page === 'overview') {
        const banner = document.getElementById('onboardingQuickBanner');
        if (banner && !banner.hidden)
            topCards.push(banner);
        document
            .querySelectorAll('#overviewSummary:not([hidden]) > .metric')
            .forEach((m) => topCards.push(m));
    }
    document.querySelectorAll(`section.card[data-page="${page}"]:not([hidden])`).forEach((sec) => {
        if (!sec.classList?.contains('persona-tab-hidden')) {
            topCards.push(sec);
            visibleSections.push(sec);
        }
    });
    // FastDOM 读写分离：先一次性批量读取所有主卡与子卡的几何位置（仅 1 次布局计算），再统一写入样式与动画重置
    const measuredTop = topCards
        .filter((el) => el.offsetParent !== null)
        .map((el) => {
        const r = el.getBoundingClientRect();
        return { el, row: Math.round(r.top / 24), left: r.left };
    })
        .sort((a, b) => (a.row !== b.row ? a.row - b.row : a.left - b.left));
    const rawInnerItems = collectPageInnerCascadeItems(page, visibleSections);
    const measuredInner = rawInnerItems.length > 1
        ? rawInnerItems
            .map((el) => {
            const r = el.getBoundingClientRect();
            return { el, row: Math.round(r.top / 24), left: r.left };
        })
            .sort((a, b) => (a.row !== b.row ? a.row - b.row : a.left - b.left))
            .map((x) => x.el)
        : rawInnerItems;
    // 批量清理上一轮残留类名后再做单次重排刷新
    if (heading) {
        heading.style.setProperty('--lg-page-shift-y', `${Math.round(sign * 12)}px`);
        heading.style.animation = 'none';
    }
    if (showDockPop) {
        if (__dockPopTimer)
            clearTimeout(__dockPopTimer);
        dockHost.classList.remove('is-dock-page-pop');
    }
    if (heading || showDockPop) {
        void (heading || dockHost).offsetWidth;
    }
    if (heading) {
        heading.style.animation = '';
    }
    staggerRevealCards(measuredTop.map((x) => x.el), pageCascadeTiming(streamlined, shiftY));
    if (measuredInner.length) {
        const innerShiftY = Math.round(sign * Math.min(20, 14 + Math.max(0, (Number(span) || 1) - 1) * 1.1));
        staggerRevealCards(measuredInner, streamlined
            ? { baseDelay: 16, stepMs: 18, maxDelay: 110, sortVisual: false, shiftY: innerShiftY }
            : { baseDelay: 20, stepMs: 24, maxDelay: 165, sortVisual: false, shiftY: innerShiftY });
    }
    if (showDockPop) {
        dockHost.classList.add('is-dock-page-pop');
        __dockPopTimer = setTimeout(() => {
            __dockPopTimer = 0;
            dockHost.classList.remove('is-dock-page-pop');
        }, 560);
    }
}
window.triggerPageCardCascade = triggerPageCardCascade;
function resolveDetailsBodyContainer(det) {
    let content = det.querySelector?.(':scope > .settings-content, :scope > .live-block-thinking-body, :scope > .live-tool-detail, :scope > .lg-details-body');
    if (content)
        return content;
    const kids = Array.from(det.children || []).filter((c) => c.tagName !== 'SUMMARY');
    if (kids.length === 1 && kids[0].tagName === 'DIV')
        return kids[0];
    if (kids.length > 0 && typeof document.createElement === 'function') {
        const wrap = document.createElement('div');
        wrap.className = 'lg-details-body';
        kids.forEach((k) => wrap.appendChild(k));
        det.appendChild(wrap);
        return wrap;
    }
    return null;
}
document.addEventListener('click', (ev) => {
    if ((__reducedMotionQuery && __reducedMotionQuery.matches) ||
        document.documentElement?.classList?.contains('spring-reduced-motion'))
        return;
    const target = ev.target;
    const summary = target && target.closest ? target.closest('details > summary') : null;
    if (!summary)
        return;
    const det = summary.parentElement;
    if (!det || det.tagName !== 'DETAILS')
        return;
    const content = resolveDetailsBodyContainer(det);
    if (!content)
        return;
    ev.preventDefault();
    const prev = __detailsState.get(det);
    const wasInFlight = Boolean(prev && prev.timer);
    if (prev && prev.timer)
        clearTimeout(prev.timer);
    const isClosing = det.open && !det.classList.contains('is-closing');
    const clearInline = () => {
        content.style.transition = '';
        content.style.height = '';
        content.style.opacity = '';
        content.style.transform = '';
        content.style.overflow = '';
        det.classList.remove('is-drawer-opening');
    };
    let liveOpacity = '';
    let liveTransform = '';
    if (wasInFlight && typeof window.getComputedStyle === 'function') {
        const cs = window.getComputedStyle(content);
        liveOpacity = cs && cs.opacity ? String(cs.opacity) : '';
        liveTransform = cs && cs.transform && cs.transform !== 'none' ? String(cs.transform) : '';
    }
    const fastMotion = isStreamlinedMotionTheme();
    if (isClosing) {
        const startH = content.offsetHeight;
        det.classList.remove('is-drawer-opening');
        det.classList.add('is-closing');
        content.style.overflow = 'hidden';
        content.style.transition = 'none';
        content.style.height = `${startH}px`;
        content.style.opacity = liveOpacity || '1';
        content.style.transform = liveTransform || 'translate3d(0, 0, 0)';
        void content.offsetHeight;
        const dur = fastMotion ? 115 : 170;
        content.style.transition = fastMotion
            ? `height ${dur}ms cubic-bezier(0.2, 0, 0, 1), opacity ${dur}ms ease`
            : 'height 0.17s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.15s ease, transform 0.17s cubic-bezier(0.32, 0.72, 0, 1)';
        content.style.height = '0px';
        content.style.opacity = '0';
        if (!fastMotion)
            content.style.transform = 'translate3d(0, -5px, 0)';
        const timer = setTimeout(() => {
            det.open = false;
            det.classList.remove('is-closing');
            clearInline();
            __detailsState.delete(det);
        }, dur + 14);
        __detailsState.set(det, { timer });
    }
    else {
        const curH = det.open ? content.offsetHeight : 0;
        det.classList.remove('is-closing');
        det.classList.add('is-drawer-opening');
        det.open = true;
        content.style.transition = 'none';
        content.style.height = 'auto';
        const endH = content.scrollHeight;
        content.style.overflow = 'hidden';
        content.style.height = `${curH}px`;
        content.style.opacity = liveOpacity || (curH > 0 ? '0.78' : '0');
        if (!fastMotion) {
            content.style.transform =
                liveTransform || (curH > 0 ? 'translate3d(0, -2px, 0)' : 'translate3d(0, -6px, 0)');
        }
        void content.offsetHeight;
        const dur = fastMotion ? 130 : 230;
        content.style.transition = fastMotion
            ? `height ${dur}ms cubic-bezier(0.2, 0, 0, 1), opacity ${dur}ms ease`
            : 'height 0.23s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.19s ease, transform 0.23s cubic-bezier(0.22, 1, 0.36, 1)';
        content.style.height = `${endH}px`;
        content.style.opacity = '1';
        content.style.transform = 'translate3d(0, 0, 0)';
        const timer = setTimeout(() => {
            clearInline();
            __detailsState.delete(det);
        }, dur + 16);
        __detailsState.set(det, { timer });
        if (!fastMotion && !wasInFlight) {
            const innerCards = det.querySelectorAll('.v2-tool-item');
            if (innerCards.length > 0) {
                staggerRevealCards(Array.from(innerCards).slice(0, 32), {
                    baseDelay: 8,
                    stepMs: 14,
                    maxDelay: 84,
                    sortVisual: true,
                });
            }
            else if (det.classList.contains('settings-group')) {
                const rows = det.querySelectorAll(':scope > .settings-content > .row, :scope > .settings-content > pre, :scope > .settings-content > .tool-log-table');
                staggerRevealCards(Array.from(rows).slice(0, 14), {
                    baseDelay: 8,
                    stepMs: 16,
                    maxDelay: 84,
                    sortVisual: false,
                });
            }
        }
    }
});
// ── 全站模态弹窗 (.modal-overlay) 触发点锚定苹果弹簧绽放与可打断速度继承离场引擎 ─────────
(function mountAppleModalChoreography() {
    if (typeof MutationObserver !== 'function')
        return;
    let lastTriggerX = 0;
    let lastTriggerY = 0;
    let lastTriggerAt = 0;
    document.addEventListener?.('pointerdown', (ev) => {
        if (typeof ev?.clientX === 'number' && typeof ev?.clientY === 'number') {
            lastTriggerX = ev.clientX;
            lastTriggerY = ev.clientY;
            lastTriggerAt = Date.now();
        }
    }, { passive: true, capture: true });
    const modalCloseTimers = new WeakMap();
    const modalOpenTimestamps = new WeakMap();
    const modalWaapiMap = new WeakMap();
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
        if (!overlay || overlay.classList?.contains('lg-modal-bound'))
            return;
        overlay.classList?.add('lg-modal-bound');
        let wasOpen = overlay.classList.contains('open');
        new MutationObserver(() => {
            const isOpen = overlay.classList.contains('open');
            if (isOpen === wasOpen)
                return;
            wasOpen = isOpen;
            const modalEl = overlay.querySelector?.(':scope > .modal') || null;
            const prevTimer = modalCloseTimers.get(overlay);
            const wasClosingMidFlight = Boolean(prevTimer);
            const openedAt = modalOpenTimestamps.get(overlay) || 0;
            const wasOpeningMidFlight = !isOpen && Date.now() - openedAt < 250;
            let snapOp = '';
            let snapTf = '';
            if (modalEl &&
                (wasClosingMidFlight || wasOpeningMidFlight) &&
                typeof window.getComputedStyle === 'function') {
                const cs = window.getComputedStyle(modalEl);
                snapOp = cs && cs.opacity ? String(cs.opacity) : '';
                snapTf = cs && cs.transform && cs.transform !== 'none' ? String(cs.transform) : '';
            }
            const prevAnim = modalEl ? modalWaapiMap.get(modalEl) : null;
            if (prevAnim) {
                try {
                    prevAnim.cancel();
                }
                catch (_) {
                    globalThis.noteFallback?.('navigation-motion:cleanup:mountAppleModalChoreography.cancel');
                }
                modalWaapiMap.delete(modalEl);
                if (modalEl && modalEl.style)
                    modalEl.style.animation = '';
            }
            if (prevTimer) {
                clearTimeout(prevTimer);
                modalCloseTimers.delete(overlay);
            }
            const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) ||
                document.documentElement?.classList?.contains('spring-reduced-motion'));
            yieldForModalTransition(isOpen, reduced);
            if (isOpen) {
                modalOpenTimestamps.set(overlay, Date.now());
                document.getElementById('lgVolumetric')?.classList?.remove('is-playing');
                overlay.classList.remove('is-closing');
                if (!reduced && Date.now() - lastTriggerAt < 900 && window.innerWidth > 0 && window.innerHeight > 0) {
                    const dx = Math.max(-44, Math.min(44, (lastTriggerX - window.innerWidth * 0.5) * 0.12));
                    const dy = Math.max(-32, Math.min(32, (lastTriggerY - window.innerHeight * 0.5) * 0.12));
                    overlay.style?.setProperty('--modal-ox', `${Math.round(dx)}px`);
                    overlay.style?.setProperty('--modal-oy', `${Math.round(dy)}px`);
                }
                else {
                    overlay.style?.setProperty('--modal-ox', '0px');
                    overlay.style?.setProperty('--modal-oy', '12px');
                }
                if (!reduced && wasClosingMidFlight && modalEl && snapTf && typeof modalEl.animate === 'function') {
                    modalEl.style.animation = 'none';
                    const anim = modalEl.animate([
                        { opacity: snapOp || '0.5', transform: snapTf },
                        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
                    ], { duration: 210, easing: 'cubic-bezier(0.22, 1.02, 0.36, 1)' });
                    modalWaapiMap.set(modalEl, anim);
                    anim.onfinish = () => {
                        if (modalWaapiMap.get(modalEl) === anim) {
                            modalWaapiMap.delete(modalEl);
                            modalEl.style.animation = '';
                        }
                    };
                }
            }
            else if (!reduced) {
                overlay.classList.add('is-closing');
                if (wasOpeningMidFlight && modalEl && snapTf && typeof modalEl.animate === 'function') {
                    modalEl.style.animation = 'none';
                    const anim = modalEl.animate([
                        { opacity: snapOp || '0.85', transform: snapTf },
                        { opacity: 0, transform: 'translate3d(0, 6px, 0) scale(0.96)' },
                    ], { duration: 155, easing: 'cubic-bezier(0.32, 0, 0.67, 0)' });
                    modalWaapiMap.set(modalEl, anim);
                }
                const t = setTimeout(() => {
                    overlay.classList.remove('is-closing');
                    modalCloseTimers.delete(overlay);
                    if (modalEl) {
                        const curA = modalWaapiMap.get(modalEl);
                        if (curA) {
                            try {
                                curA.cancel();
                            }
                            catch (_) {
                                globalThis.noteFallback?.('navigation-motion:cleanup:mountAppleModalChoreography.cancel');
                            }
                            modalWaapiMap.delete(modalEl);
                        }
                        if (modalEl.style)
                            modalEl.style.animation = '';
                    }
                }, 172);
                modalCloseTimers.set(overlay, t);
            }
        }).observe(overlay, { attributes: true, attributeFilter: ['class'] });
    });
})();
function createModalFocusStack() {
    // ── Apple macOS 模态层与抽屉焦点闭环管理（Focus Trap + inert 背景隔离 + 触发源焦点归还）──
    const FOCUSABLE_SEL = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
    const activeDialogStack = [];
    const returnFocusMap = new WeakMap();
    let lastFocusedTrigger = null;
    document.addEventListener?.('pointerdown', (ev) => {
        const btn = ev?.target?.closest?.('button, a[href], summary, [role="button"], [tabindex]');
        if (btn)
            lastFocusedTrigger = btn;
    }, { passive: true, capture: true });
    function getBackgroundShellNodes() {
        return [
            document.querySelector?.('.sidebar'),
            document.querySelector?.('.workspace'),
            document.getElementById?.('lgBottomDockHost'),
        ].filter((node) => Boolean(node));
    }
    function syncBackgroundInertState() {
        const shouldInert = activeDialogStack.length > 0;
        for (const node of getBackgroundShellNodes()) {
            if (shouldInert) {
                node.inert = true;
                node.setAttribute?.('aria-hidden', 'true');
            }
            else {
                node.inert = false;
                node.removeAttribute?.('aria-hidden');
            }
        }
    }
    function isElementVisibleForFocus(el) {
        if (!el || el.hidden || el.disabled)
            return false;
        if (typeof el.closest === 'function' && el.closest('[hidden]'))
            return false;
        if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0)
            return false;
        return true;
    }
    function getFocusableWithin(container) {
        if (!container || typeof container.querySelectorAll !== 'function')
            return [];
        return Array.from(container.querySelectorAll(FOCUSABLE_SEL)).filter(isElementVisibleForFocus);
    }
    function pushActiveDialog(hostEl, dialogContainer) {
        if (!hostEl)
            return;
        const prevIdx = activeDialogStack.findIndex((x) => x.host === hostEl);
        if (prevIdx !== -1)
            activeDialogStack.splice(prevIdx, 1);
        const activeEl = document.activeElement;
        const opener = activeEl &&
            activeEl !== document.body &&
            activeEl !== document.documentElement &&
            !hostEl.contains?.(activeEl)
            ? activeEl
            : lastFocusedTrigger;
        if (opener)
            returnFocusMap.set(hostEl, opener);
        activeDialogStack.push({ host: hostEl, container: dialogContainer || hostEl });
        syncBackgroundInertState();
        setTimeout(() => {
            if (!activeDialogStack.some((x) => x.host === hostEl))
                return;
            const box = dialogContainer || hostEl;
            if (document.activeElement && box.contains?.(document.activeElement))
                return;
            const focusables = getFocusableWithin(box);
            const preferred = box.querySelector?.('[autofocus]') || focusables[0] || box;
            if (preferred && typeof preferred.focus === 'function') {
                try {
                    preferred.focus({ preventScroll: true });
                }
                catch {
                    preferred.focus();
                }
            }
        }, 18);
    }
    function popActiveDialog(hostEl) {
        if (!hostEl)
            return;
        const idx = activeDialogStack.findIndex((x) => x.host === hostEl);
        if (idx === -1)
            return;
        activeDialogStack.splice(idx, 1);
        syncBackgroundInertState();
        const opener = returnFocusMap.get(hostEl);
        returnFocusMap.delete(hostEl);
        if (activeDialogStack.length === 0 &&
            opener &&
            opener.isConnected &&
            typeof opener.focus === 'function') {
            setTimeout(() => {
                if (activeDialogStack.length > 0)
                    return;
                try {
                    opener.focus({ preventScroll: true });
                }
                catch {
                    opener.focus();
                }
            }, 16);
        }
    }
    return { activeDialogStack, pushActiveDialog, popActiveDialog, getFocusableWithin };
}
(function mountDialogFocus() {
    if (typeof MutationObserver !== 'function')
        return;
    const { activeDialogStack, pushActiveDialog, popActiveDialog, getFocusableWithin } = createModalFocusStack();
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
        const dialogBox = overlay.querySelector?.(':scope > .modal') || overlay;
        let openState = overlay.classList.contains('open');
        if (openState)
            pushActiveDialog(overlay, dialogBox);
        new MutationObserver(() => {
            const nextOpen = overlay.classList.contains('open') && !overlay.classList.contains('is-closing');
            if (nextOpen === openState)
                return;
            openState = nextOpen;
            if (nextOpen)
                pushActiveDialog(overlay, dialogBox);
            else
                popActiveDialog(overlay);
        }).observe(overlay, { attributes: true, attributeFilter: ['class'] });
    });
    for (const extraId of ['sessionDetailDrawer', 'wpGalleryModal']) {
        const extraEl = document.getElementById(extraId);
        if (!extraEl)
            continue;
        let extraOpen = !extraEl.hidden && !extraEl.classList.contains('is-closing');
        if (extraOpen)
            pushActiveDialog(extraEl, extraEl);
        new MutationObserver(() => {
            const nextOpen = !extraEl.hidden && !extraEl.classList.contains('is-closing');
            if (nextOpen === extraOpen)
                return;
            extraOpen = nextOpen;
            if (nextOpen)
                pushActiveDialog(extraEl, extraEl);
            else
                popActiveDialog(extraEl);
        }).observe(extraEl, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
    document.addEventListener?.('keydown', (ev) => {
        if (activeDialogStack.length === 0)
            return;
        const top = activeDialogStack[activeDialogStack.length - 1];
        if (!top || !top.container)
            return;
        if (ev.key === 'Escape') {
            if (top.host.id === 'sessionDetailDrawer') {
                const closeBtn = document.getElementById('sdCloseBtn');
                if (closeBtn) {
                    ev.preventDefault();
                    closeBtn.click();
                }
            }
            else if (top.host.classList?.contains('modal-overlay')) {
                const closeTrigger = top.container.querySelector?.('[id$="CloseBtn"], [id$="Cancel"], .modal-close, button[aria-label*="关闭"]');
                ev.preventDefault();
                if (closeTrigger)
                    closeTrigger.click();
                else
                    top.host.classList.remove('open');
            }
            return;
        }
        if (ev.key !== 'Tab')
            return;
        const list = getFocusableWithin(top.container);
        if (list.length === 0) {
            ev.preventDefault();
            if (typeof top.container.focus === 'function')
                top.container.focus();
            return;
        }
        const first = list[0];
        const last = list[list.length - 1];
        const cur = document.activeElement;
        if (ev.shiftKey) {
            if (cur === first || !top.container.contains?.(cur)) {
                ev.preventDefault();
                last.focus();
            }
        }
        else if (cur === last || !top.container.contains?.(cur)) {
            ev.preventDefault();
            first.focus();
        }
    }, true);
    window.__appleModalFocusController = {
        getStackSize: () => activeDialogStack.length,
        getFocusableWithin,
    };
})();
