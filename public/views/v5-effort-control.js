(function bindLiquidEffortSliderInteractions() {
    const track = modelNode('msEffortTrack');
    if (!track)
        return;
    if (typeof ResizeObserver === 'function') {
        new ResizeObserver(() => {
            if (!__lgSlider.dragging)
                syncLiquidEffortThumb({ immediate: true });
        }).observe(track);
    }
    track.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0)
            return;
        const allPills = getEffortTrackPills(track, true);
        const enabledPills = allPills.filter((p) => !p.disabled);
        if (!enabledPills.length)
            return;
        const clickedPill = ev.target.closest('button.ms-effort-pill');
        if (clickedPill && clickedPill.disabled)
            return;
        const startClientX = ev.clientX;
        const startClientY = ev.clientY;
        let lastClientX = ev.clientX;
        let lastClientY = ev.clientY;
        let lastMoveTs = performance.now();
        let gestureVx = 0;
        let moved = false;
        const updateDragAt = startEffortDrag(track, allPills, enabledPills);
        const onMove = (mv) => {
            const nowTs = performance.now();
            const dt = Math.max(0.004, (nowTs - lastMoveTs) / 1000);
            gestureVx = gestureVx * 0.45 + ((mv.clientX - lastClientX) / dt) * 0.55;
            lastClientX = mv.clientX;
            lastClientY = mv.clientY;
            lastMoveTs = nowTs;
            if (!moved && Math.hypot(mv.clientX - startClientX, mv.clientY - startClientY) > 4) {
                moved = true;
                __lgSlider.dragging = true;
                track.classList.add('is-dragging');
            }
            if (moved) {
                if (__lgSlider.isBypassed()) {
                    __lgSlider.pendingDragFn = null;
                    updateDragAt(mv.clientX, mv.clientY);
                }
                else {
                    const px = mv.clientX;
                    const py = mv.clientY;
                    __lgSlider.pendingDragFn = () => updateDragAt(px, py);
                    wakeLiquidEffortThumb();
                }
            }
        };
        const onUp = (upEv) => {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onUp, true);
            if (typeof window !== 'undefined')
                window.__lgEffortDragging = false;
            if (typeof __lgSlider.pendingDragFn === 'function') {
                const fn = __lgSlider.pendingDragFn;
                __lgSlider.pendingDragFn = null;
                fn();
            }
            __lgSlider.pressed = false;
            __lgSlider.overRatio = 0;
            track.classList.remove('is-pressing');
            if (moved) {
                track.__suppressNextClick = true;
                setTimeout(() => {
                    track.__suppressNextClick = false;
                }, 0);
                __lgSlider.dragging = false;
                track.classList.remove('is-dragging');
                // Emil apple-design / gestures: 释放速度前向动量投射 + 速度无缝注入着陆弹簧
                const freshVx = (!upEv || upEv.type !== 'pointercancel') && performance.now() - lastMoveTs < 90 ? gestureVx : 0;
                if (Math.abs(freshVx) > 140) {
                    updateDragAt(lastClientX + freshVx * 0.088, lastClientY);
                    if (!__lgSlider.isBypassed() && !__lgSlider.isNoMagnetic()) {
                        __lgSlider.vx += Math.max(-1400, Math.min(1400, freshVx * 0.36));
                    }
                }
                syncLiquidEffortThumb({ immediate: false });
                const prevEl = modelNode('msResolvedIdPreview');
                if (prevEl && typeof window.animateSubPanel === 'function')
                    window.animateSubPanel(prevEl);
                if (typeof window.autoSaveModelSelection === 'function')
                    window.autoSaveModelSelection();
            }
            else if (!__lgSlider.isBypassed()) {
                wakeLiquidEffortThumb();
            }
        };
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
    });
})();
function startEffortDrag(track, allPills, enabledPills) {
    const MAX_OVER_PX = 9.5;
    const OVER_TAU_PX = 38.0;
    // v3.5.0-beta.40: 起拖时一次性快照轨道与档位胶囊盒模型，pointermove 全程 0 次 getBoundingClientRect / offsetLeft 读取
    const snapRect = track.getBoundingClientRect();
    const snapScaleX = track.offsetWidth > 0 ? snapRect.width / track.offsetWidth : 1;
    const snapScaleY = track.offsetHeight > 0 ? snapRect.height / track.offsetHeight : 1;
    const pillBoxes = enabledPills.map((p) => ({
        el: p,
        id: p.dataset.effortId,
        left: p.offsetLeft,
        top: p.offsetTop,
        width: p.offsetWidth,
        height: p.offsetHeight,
    }));
    if (typeof window !== 'undefined')
        window.__lgEffortDragging = true;
    if (!__lgSlider.isBypassed()) {
        __lgSlider.pressed = true;
        __lgSlider.overRatio = 0;
        track.classList.add('is-pressing');
        wakeLiquidEffortThumb();
    }
    const updateDragAt = (clientX, clientY) => {
        const relX = (clientX - snapRect.left) / (snapScaleX || 1);
        const relY = (clientY - snapRect.top) / (snapScaleY || 1);
        // 1. 先按指针 Y 坐标锁定最近的可用行（兼容窄屏 <= 680px 侧边栏 2x2 双行网格，防止滑入右侧禁用格时跨行跳回上一行）
        let bestRowTop = pillBoxes[0].top;
        let minRowDistY = Infinity;
        for (const b of pillBoxes) {
            const cy = b.top + b.height * 0.5;
            const dy = Math.abs(relY - cy);
            if (dy < minRowDistY) {
                minRowDistY = dy;
                bestRowTop = b.top;
            }
        }
        const rowPills = pillBoxes.filter((b) => Math.abs(b.top - bestRowTop) <= 10);
        const candidates = rowPills.length > 0 ? rowPills : pillBoxes;
        // 2. 在当前行可用档位内匹配水平最近项，并施加指数渐近橡皮筋边界阻尼与张力形变
        let nearestBox = candidates[0];
        let minDistX = Infinity;
        let rowMinLeft = Infinity;
        let rowMaxRight = -Infinity;
        for (const b of candidates) {
            const cx = b.left + b.width * 0.5;
            const dx = Math.abs(relX - cx);
            if (dx < minDistX) {
                minDistX = dx;
                nearestBox = b;
            }
            if (b.left < rowMinLeft)
                rowMinLeft = b.left;
            if (b.left + b.width > rowMaxRight)
                rowMaxRight = b.left + b.width;
        }
        const targetW = nearestBox.width;
        const targetH = nearestBox.height;
        const rawLeft = relX - targetW * 0.5;
        const maxAllowedLeft = Math.max(rowMinLeft, rowMaxRight - targetW);
        let clampedLeft = rawLeft;
        if (rawLeft < rowMinLeft) {
            const excess = rowMinLeft - rawLeft;
            const over = -MAX_OVER_PX * (1 - Math.exp(-excess / OVER_TAU_PX));
            clampedLeft = rowMinLeft + over;
            __lgSlider.overRatio = over / MAX_OVER_PX;
        }
        else if (rawLeft > maxAllowedLeft) {
            const excess = rawLeft - maxAllowedLeft;
            const over = MAX_OVER_PX * (1 - Math.exp(-excess / OVER_TAU_PX));
            clampedLeft = maxAllowedLeft + over;
            __lgSlider.overRatio = over / MAX_OVER_PX;
        }
        else {
            __lgSlider.overRatio = 0;
        }
        const nearestCenterY = nearestBox.top + targetH * 0.5;
        const rawDy = relY - nearestCenterY;
        const dampedDy = rawDy === 0 ? 0 : Math.sign(rawDy) * 4.5 * (1 - Math.exp(-Math.abs(rawDy) / 28));
        const dampedTop = nearestBox.top + dampedDy;
        __lgSlider.tx = clampedLeft;
        __lgSlider.ty = dampedTop;
        __lgSlider.tw = targetW;
        __lgSlider.th = targetH;
        if (__lgSlider.isBypassed()) {
            syncLiquidEffortThumb({ immediate: true });
        }
        else {
            wakeLiquidEffortThumb();
        }
        const nextId = nearestBox.id;
        if (nextId && nextId !== msSelectedEffort) {
            msSelectedEffort = nextId;
            for (const b of allPills) {
                const isSel = b === nearestBox.el;
                b.classList.toggle('is-selected', isSel);
                b.setAttribute('aria-checked', String(isSel));
            }
            syncResolvedModelInputs();
        }
    };
    return updateDragAt;
}
// 首帧立即预渲染液态玻璃思考强度滑块轨道，避免等待 CLI 模型列表期间空白
renderModelStudioUI({ reason: 'init' });
