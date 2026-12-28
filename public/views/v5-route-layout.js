function bindBottomDockEvents(host) {
    if (!host.__lgWheelBound && typeof host.addEventListener === 'function') {
        host.__lgWheelBound = true;
        host.addEventListener('wheel', (ev) => {
            const bar = ev.target?.closest?.('.lg-bottom-dock');
            if (!bar || (Number(bar.scrollWidth) || 0) <= (Number(bar.clientWidth) || 0) + 4)
                return;
            if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && ev.deltaY !== 0) {
                bar.scrollLeft += ev.deltaY;
                window.__lgHorizontalScrollMask?.syncElement?.(bar);
                ev.preventDefault?.();
            }
        }, { passive: false });
    }
    if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === 'function' && document.documentElement) {
        window.__lgBottomDockThemeObsBound = true;
        new MutationObserver(() => {
            const cur = typeof currentConsolePage === 'string' ? currentConsolePage : 'overview';
            const bar = syncLiquidBottomDock(cur);
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => {
                    if (bar)
                        bar.__lgSeg?.sync?.({ immediate: true });
                    document
                        .querySelectorAll('.v2-main-tabs.has-lg-thumb')
                        .forEach((el) => el?.__lgSeg?.sync?.({ immediate: true }));
                });
            }
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-variant'] });
    }
}
function revealConsoleSections(page, prevPage, target, isExtPage) {
    document.querySelectorAll('[data-page]').forEach((el) => {
        if (el.id === 'onboardingQuickBanner') {
            el.hidden = page !== 'overview' || el.dataset?.shouldShow !== '1';
            return;
        }
        // Hidden pages have no live position to interpolate from on rapid re-entry.
        if (!el.hidden && el.dataset.page === prevPage && prevPage !== page) {
            pageCascadeCleanup.get(el)?.();
            el.querySelectorAll?.('.is-stagger-pop').forEach((child) => pageCascadeCleanup.get(child)?.());
        }
        el.hidden = isExtPage ? el.id !== 'extCapsulePage' : el.dataset.page !== page;
    });
    // 紧跟在全局 [data-page] 切换后同步二级单焦点分栏与已连接自动收起状态，杜绝跨页泄漏与整页长墙堆叠
    if (typeof window.syncOnboardingSectionVisibility === 'function') {
        window.syncOnboardingSectionVisibility();
    }
    if (page === 'social-v2' && typeof setV2MainTab === 'function') {
        if (target === 'section-v2-factcheck' ||
            target === 'section-v2-trpg' ||
            target === 'section-v2-tabletop' ||
            target === 'section-v2-qzone' ||
            target === 'section-v2-idiom') {
            if (typeof setV2AddonTab === 'function')
                setV2AddonTab(target, { animate: false });
            setV2MainTab('addons', { animate: false });
        }
        else if (target === 'v2OwnerProactivePage') {
            setV2MainTab('features', { animate: false });
            if (typeof openOwnerProactivePage === 'function')
                void openOwnerProactivePage();
        }
        else if (target === 'v2FriendProactivePage') {
            setV2MainTab('features', { animate: false });
            if (typeof openFriendProactivePage === 'function')
                void openFriendProactivePage();
        }
        else if (target === 'v2GroupProactivePage') {
            setV2MainTab('features', { animate: false });
            if (typeof openProactiveGroups === 'function')
                void openProactiveGroups();
        }
        else if (target === 'v2FeatureHub') {
            setV2MainTab('features', { animate: false });
        }
        else {
            setV2MainTab(typeof currentV2MainTab === 'string' ? currentV2MainTab : 'wake', { animate: false });
        }
    }
    else {
        const addonsNav = document.getElementById('v2AddonsSubTabs');
        const factSec = document.getElementById('section-v2-factcheck');
        const trpgSec = document.getElementById('section-v2-trpg');
        const tabletopSec = document.getElementById('section-v2-tabletop');
        const qzoneSec = document.getElementById('section-v2-qzone');
        const idiomSec = document.getElementById('section-v2-idiom');
        if (addonsNav)
            addonsNav.hidden = true;
        if (factSec)
            factSec.hidden = true;
        if (trpgSec)
            trpgSec.hidden = true;
        if (tabletopSec)
            tabletopSec.hidden = true;
        if (qzoneSec)
            qzoneSec.hidden = true;
        if (idiomSec)
            idiomSec.hidden = true;
    }
    if (page === 'persona' && typeof setPersonaMainTab === 'function') {
        const targetPersonaPanel = target
            ? document.getElementById(target)?.dataset?.personaPanel
            : '';
        setPersonaMainTab(targetPersonaPanel || (typeof currentPersonaTab === 'string' ? currentPersonaTab : 'role'), {
            animate: false,
        });
    }
    if (target && typeof window.revealSectionInSubTabs === 'function') {
        window.revealSectionInSubTabs(page, target);
    }
    else if (typeof window.syncActivePageSubTabs === 'function') {
        window.syncActivePageSubTabs(page);
    }
    if (target && (page === 'sessions' || page === 'access' || page === 'operations' || page === 'onboarding')) {
        const jumpId = page === 'sessions'
            ? 'sessionsJumpNav'
            : page === 'access'
                ? 'accessJumpNav'
                : page === 'operations'
                    ? 'opsJumpNav'
                    : 'obJumpNav';
        const jumpNavEl = document.getElementById(jumpId);
        if (jumpNavEl) {
            jumpNavEl.querySelectorAll('[data-jump-target]').forEach((b) => {
                const on = b.dataset.jumpTarget === target;
                b.classList.toggle('is-active', on);
                b.setAttribute('aria-selected', String(on));
            });
        }
    }
}
function markActiveNavigation(page) {
    syncLiquidBottomDock(page);
    const activeNav = { button: null };
    const primaryNavRoot = document.getElementById('mainNav');
    (primaryNavRoot && typeof primaryNavRoot.querySelectorAll === 'function'
        ? primaryNavRoot.querySelectorAll('[data-view]')
        : []).forEach((button) => {
        const selected = button.dataset.view === page;
        button.classList.toggle('active', selected);
        if (selected) {
            button.setAttribute('aria-current', 'page');
            activeNav.button = button;
        }
        else {
            button.removeAttribute('aria-current');
        }
    });
    const activePrimaryNavBtn = activeNav.button;
    if (activePrimaryNavBtn &&
        typeof window !== 'undefined' &&
        Number(window.innerWidth) > 0 &&
        window.innerWidth <= 860) {
        const navEl = document.getElementById('mainNav');
        if (navEl && (Number(navEl.scrollWidth) || 0) > (Number(navEl.clientWidth) || 0) + 4) {
            const targetLeft = Math.max(0, Math.round((Number(activePrimaryNavBtn.offsetLeft) || 0) +
                (Number(activePrimaryNavBtn.offsetWidth) || 0) * 0.5 -
                (Number(navEl.clientWidth) || 0) * 0.5));
            const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) ||
                document.documentElement?.classList?.contains('spring-reduced-motion'));
            if (typeof navEl.scrollTo === 'function' && window.__allViewsBootstrapped && !reduced) {
                navEl.scrollTo({ left: targetLeft, behavior: 'smooth' });
            }
            else {
                navEl.scrollLeft = targetLeft;
            }
            if (window.__lgHorizontalScrollMask?.syncElement) {
                window.__lgHorizontalScrollMask.syncElement(navEl);
            }
        }
    }
    if (typeof window.onConsolePageChangedForSidebar === 'function') {
        window.onConsolePageChangedForSidebar(page);
    }
}
function scheduleIndicatorFrame(page) {
    // 单帧合并全页所有液态滑块校准回调，杜绝分散多组 rAF 反复读写布局
    if (pageLifecycle.sliderFrame && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pageLifecycle.sliderFrame);
        pageLifecycle.sliderFrame = 0;
    }
    pageLifecycle.sliderFrame = requestAnimationFrame(() => {
        pageLifecycle.sliderFrame = 0;
        if (currentConsolePage !== page)
            return;
        document
            .querySelector(`.page-jump-nav[data-page="${page}"]`)
            ?.__lgSeg?.sync?.({ immediate: true });
        document
            .querySelectorAll(`[data-page="${page}"].has-lg-thumb, [data-page="${page}"] .has-lg-thumb, [data-page="${page}"] .v2-main-tabs, [data-page="${page}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`)
            .forEach((bar) => {
            bar?.__lgSeg?.sync?.({ immediate: true });
        });
        if (page === 'overview' && typeof syncLiquidEffortThumb === 'function')
            syncLiquidEffortThumb({ immediate: true });
        if (page === 'slang' && typeof syncSlangTabIndicator === 'function')
            syncSlangTabIndicator();
        if (page === 'sessions' && typeof syncSessTabIndicators === 'function')
            syncSessTabIndicators({ immediate: true });
    });
}
function bindNavDrag(nav, st, sync, getNavOffset, stepSpring) {
    let dragPtrId = null;
    let startY = 0;
    let baseThumbY = 0;
    let lastMoveY = 0;
    let lastMoveT = 0;
    let dragVy = 0;
    let dragNavSnapshot = null;
    const abortThumbDragForReorder = () => {
        dragNavSnapshot = null;
        dragPtrId = null;
        window.__lgNavDragging = false;
        st.pressing = false;
        st.dragging = false;
        nav.classList?.remove?.('is-nav-pressing', 'is-nav-dragging');
        sync({ immediate: true });
    };
    nav.addEventListener?.('pointerdown', (ev) => {
        if (ev.button !== 0)
            return;
        if (ev.target?.closest?.('.nav-drag-handle') ||
            document.documentElement?.dataset?.sidebarDragging === '1')
            return;
        const btn = ev.target?.closest?.('.nav-item.active');
        if (!btn || window.innerWidth <= 860)
            return;
        dragPtrId = ev.pointerId;
        startY = ev.clientY;
        baseThumbY = st.y;
        lastMoveY = ev.clientY;
        lastMoveT = Date.now();
        dragVy = 0;
        const visItems = Array.from(nav.querySelectorAll('.nav-item')).filter((b) => !b.hidden && b.offsetHeight > 0 && b.style.display !== 'none');
        const measuredBoxes = visItems.map((b) => {
            const p = getNavOffset(b);
            return { el: b, top: p.y, cy: p.y + b.offsetHeight * 0.5 };
        });
        dragNavSnapshot = measuredBoxes.length
            ? {
                minY: measuredBoxes[0].top,
                maxY: measuredBoxes[measuredBoxes.length - 1].top,
                boxes: measuredBoxes,
            }
            : null;
        window.__lgNavDragging = true;
        st.pressing = true;
        st.dragging = false;
        nav.classList?.add?.('is-nav-pressing');
        if (!st.raf && typeof requestAnimationFrame === 'function') {
            st.lastTs = 0;
            st.raf = requestAnimationFrame(stepSpring);
        }
    });
    window.addEventListener?.('pointermove', (ev) => {
        if (dragPtrId == null || (ev.pointerId != null && ev.pointerId !== dragPtrId))
            return;
        if (document.documentElement?.dataset?.sidebarDragging === '1') {
            abortThumbDragForReorder();
            return;
        }
        const dy = ev.clientY - startY;
        if (!st.dragging && Math.abs(dy) < 5)
            return;
        st.dragging = true;
        const now = Date.now();
        const dt = Math.max(4, now - lastMoveT) / 1000;
        const instVy = (ev.clientY - lastMoveY) / dt;
        dragVy = dragVy * 0.35 + instVy * 0.65;
        lastMoveY = ev.clientY;
        lastMoveT = now;
        if (!dragNavSnapshot)
            return;
        const { minY, maxY } = dragNavSnapshot;
        let targetY = baseThumbY + dy;
        if (targetY < minY)
            targetY = minY - (1 - Math.exp(-(minY - targetY) / 28)) * 7;
        else if (targetY > maxY)
            targetY = maxY + (1 - Math.exp(-(targetY - maxY) / 28)) * 7;
        st.ty = targetY;
        st.ty2 = targetY + st.th;
        if (!st.raf && typeof requestAnimationFrame === 'function')
            st.raf = requestAnimationFrame(stepSpring);
    });
    const finishDrag = (ev) => {
        if (dragPtrId == null || (ev?.pointerId != null && ev.pointerId !== dragPtrId))
            return;
        if (document.documentElement?.dataset?.sidebarDragging === '1') {
            abortThumbDragForReorder();
            return;
        }
        const wasDragging = st.dragging;
        const snap = dragNavSnapshot;
        dragNavSnapshot = null;
        dragPtrId = null;
        window.__lgNavDragging = false;
        st.pressing = false;
        st.dragging = false;
        nav.classList?.remove?.('is-nav-pressing', 'is-nav-dragging');
        if (!wasDragging) {
            if (!st.raf && typeof requestAnimationFrame === 'function') {
                st.lastTs = 0;
                st.raf = requestAnimationFrame(stepSpring);
            }
            return;
        }
        const items = snap
            ? snap.boxes.map((x) => x.el)
            : Array.from(nav.querySelectorAll('.nav-item')).filter((b) => !b.hidden && b.offsetHeight > 0 && b.style.display !== 'none');
        if (!items.length) {
            sync({ fromDrag: true });
            return;
        }
        const projectedCenterY = st.y + st.h * 0.5 + Math.max(-180, Math.min(180, dragVy * 0.085));
        let best = items[0];
        let bestDist = Infinity;
        for (const b of items) {
            const p = getNavOffset(b);
            const cY = p.y + b.offsetHeight * 0.5;
            const d = Math.abs(cY - projectedCenterY);
            if (d < bestDist) {
                bestDist = d;
                best = b;
            }
        }
        const handoffVy = Math.max(-960, Math.min(960, dragVy * 0.55));
        st.vy += handoffVy;
        st.vy2 += handoffVy;
        if (best?.dataset?.view) {
            nav.__suppressNextClick = true;
            setTimeout(() => {
                nav.__suppressNextClick = false;
            }, 60);
            setConsolePage(best.dataset.view, { focus: false });
            sync({ fromDrag: true });
        }
        else {
            sync({ fromDrag: true });
        }
    };
    window.addEventListener?.('pointerup', finishDrag);
    window.addEventListener?.('pointercancel', finishDrag);
}
