// 通用 Apple iOS 26 液态玻璃分段滑动引擎（自 social-v2-proactive-and-groups.js 拆出）
/**
 * 通用液态玻璃分段滑块（Kyant0 LiquidBottomTabs 物理模型）：
 * 二阶弹簧驱动水滴透镜 thumb，支持连续 pressProgress 按压鼓起、动量速度倾斜与指数橡皮筋边界阻尼。
 * @param {HTMLElement} track 分段容器
 * @param {{ itemSelector: string, activeClass: string, onPick: (item: HTMLElement) => void }} opts
 */
function mountLiquidSegmented(track, { itemSelector, activeClass, onPick }) {
    if (!track || track.__lgSeg)
        return null;
    const model = createSegmentModel(track, itemSelector);
    const graphics = createSegmentGraphics(model);
    const step = createSegmentStep(model, graphics);
    const controller = connectSegmentTrack(model, activeClass, step, graphics.snap);
    const { sync } = controller;
    const { items, st } = model;
    bindSegmentDrag(model, graphics, controller, { itemSelector, activeClass, onPick });
    track.addEventListener('keydown', (ev) => {
        const key = ev.key;
        if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End')
            return;
        const list = items(true).filter((el) => !el.disabled && el.offsetParent !== null);
        if (list.length < 2)
            return;
        const focusedIdx = list.indexOf(document.activeElement);
        const activeIdx = list.findIndex((el) => el.classList.contains(activeClass));
        const curIdx = focusedIdx >= 0 ? focusedIdx : activeIdx >= 0 ? activeIdx : 0;
        let nextIdx = curIdx;
        if (key === 'ArrowRight')
            nextIdx = (curIdx + 1) % list.length;
        else if (key === 'ArrowLeft')
            nextIdx = (curIdx - 1 + list.length) % list.length;
        else if (key === 'Home')
            nextIdx = 0;
        else if (key === 'End')
            nextIdx = list.length - 1;
        const next = list[nextIdx];
        if (!next)
            return;
        ev.preventDefault();
        next.focus();
        onPick(next);
        sync();
    });
    track.__lgSeg = { sync, _state: st };
    return track.__lgSeg;
}
function createSegmentModel(track, itemSelector) {
    const thumb = document.createElement('span');
    thumb.className = 'ms-lg-thumb lg-seg-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    track.prepend(thumb);
    const MAX_OVER_PX = 9.5;
    const OVER_TAU_PX = 38.0;
    const st = {
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        tx: 0,
        ty: 0,
        tw: 0,
        th: 0,
        vx: 0,
        vy: 0,
        vw: 0,
        vh: 0,
        pressP: 0,
        vPress: 0,
        gelX: 0,
        vGelX: 0,
        gelY: 0,
        vGelY: 0,
        skew: 0,
        vSkew: 0,
        overRatio: 0,
        raf: 0,
        lastT: 0,
        pressed: false,
        dragging: false,
        ready: false,
    };
    const isBypassed = () => {
        if (Boolean(typeof __reducedMotionQuery !== 'undefined' && __reducedMotionQuery && __reducedMotionQuery.matches))
            return true;
        const root = document.documentElement;
        if (!root)
            return false;
        if (root.classList?.contains('spring-reduced-motion'))
            return true;
        const variant = root.dataset ? root.dataset.themeVariant : root.getAttribute?.('data-theme-variant');
        return typeof variant === 'string' && variant.startsWith('google-');
    };
    const isNoMag = () => {
        const root = document.documentElement;
        return Boolean(root &&
            ((root.dataset && root.dataset.noMagnetic === '1') || root.getAttribute?.('data-no-magnetic') === '1'));
    };
    let cachedItems = null;
    let cachedChildCount = -1;
    const items = (force = false) => {
        const len = track.children ? track.children.length : 0;
        if (force || !cachedItems || len !== cachedChildCount) {
            cachedItems = Array.from(track.querySelectorAll(itemSelector));
            cachedChildCount = track.children ? track.children.length : 0;
        }
        return cachedItems;
    };
    const resolveCapRadius = (hPx) => track.classList?.contains?.('lg-bottom-dock') ||
        track.id === 'memoryJumpNav' ||
        track.id === 'v2HubTabs' ||
        track.classList?.contains?.('v2-hub-tabs')
        ? hPx * 0.5
        : track.classList?.contains?.('v2-main-tabs')
            ? 14
            : track.classList?.contains?.('sess-filter-tabs')
                ? 11
                : track.classList?.contains?.('v2-op-tabs')
                    ? 9
                    : Math.min(16, hPx * 0.5);
    const pending = {
        lastThumbTf: '',
        pendingFollowFn: null,
        pendingTugDelta: 0,
        hasPendingTug: false,
        lastLiveClass: false,
    };
    return { track, thumb, st, resolveCapRadius, isBypassed, items, isNoMag, MAX_OVER_PX, OVER_TAU_PX, pending };
}
function createSegmentGraphics({ track, thumb, st, resolveCapRadius, isBypassed, items, pending }) {
    // v3.5.0-beta.40: 飞行/拖拽途中将 thumb.style.width/height 锁定为恒定基准尺寸，通过 GPU compositor scale 承载变宽插值，实现动画帧内 0 次 DOM Layout Reflow
    let liveBaseW = 0;
    let liveBaseH = 0;
    let lastPaintW = -1;
    let lastPaintH = -1;
    let lastBorderRadius = '';
    const lastVars = Object.create(null);
    const setThumbTf = (tf) => {
        if (pending.lastThumbTf === tf)
            return;
        pending.lastThumbTf = tf;
        thumb.style.transform = tf;
    };
    const setTrackVar = (prop, val) => {
        if (lastVars[prop] === val)
            return;
        lastVars[prop] = val;
        track.style?.setProperty?.(prop, val);
    };
    const qSegPress = (v) => (v <= 0.004 ? '0' : v >= 0.985 ? '1' : (Math.round(v * 40) / 40).toFixed(3));
    const qSegGel = (v) => (v <= 0.003 ? '0' : (Math.round(v * 60) / 60).toFixed(3));
    const qSegChroma = (v) => (v <= 0.01 ? '0' : (Math.round(v * 32) / 32).toFixed(3));
    const qSegSkew = (v) => (Math.abs(v) < 0.12 ? '0deg' : `${(Math.round(v * 4) / 4).toFixed(2)}deg`);
    const paint = (sx, sy, liftY = 0, skewDeg = 0, liveLens = false, liveTextLens = liveLens) => {
        const curW = Math.max(20, st.w);
        const curH = Math.max(20, st.h);
        const curY = st.y + liftY;
        const capRadius = Math.min(resolveCapRadius(curH), curH * 0.5);
        if (!liveLens) {
            liveBaseW = curW;
            liveBaseH = curH;
            if (Math.abs(curW - lastPaintW) >= 0.05) {
                thumb.style.width = `${curW.toFixed(2)}px`;
                lastPaintW = curW;
            }
            if (Math.abs(curH - lastPaintH) >= 0.05) {
                thumb.style.height = `${curH.toFixed(2)}px`;
                lastPaintH = curH;
            }
            if (lastBorderRadius !== '') {
                thumb.style.borderRadius = '';
                lastBorderRadius = '';
            }
            if (Math.abs(skewDeg) < 0.01 &&
                Math.abs(liftY) < 0.01 &&
                Math.abs(sx - 1) < 0.0005 &&
                Math.abs(sy - 1) < 0.0005) {
                setThumbTf(`translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0) scale(1, 1)`);
            }
            else {
                setThumbTf(`translate3d(${st.x.toFixed(2)}px, ${curY.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)}) skewX(${skewDeg.toFixed(2)}deg)`);
            }
        }
        else {
            if (liveBaseW <= 0)
                liveBaseW = curW;
            if (liveBaseH <= 0)
                liveBaseH = curH;
            if (lastPaintW < 0) {
                thumb.style.width = `${liveBaseW.toFixed(2)}px`;
                lastPaintW = liveBaseW;
            }
            if (lastPaintH < 0) {
                thumb.style.height = `${liveBaseH.toFixed(2)}px`;
                lastPaintH = liveBaseH;
            }
            const ratioX = curW / liveBaseW;
            const ratioY = curH / liveBaseH;
            const effSx = sx * ratioX;
            const effSy = sy * ratioY;
            const tx = st.x + (curW - liveBaseW) * 0.5;
            const ty = curY + (curH - liveBaseH) * 0.5;
            if (Math.abs(ratioX - 1) > 0.025 || Math.abs(ratioY - 1) > 0.025) {
                const br = `${(capRadius / Math.max(0.2, ratioX)).toFixed(1)}px / ${(capRadius / Math.max(0.2, ratioY)).toFixed(1)}px`;
                if (lastBorderRadius !== br) {
                    thumb.style.borderRadius = br;
                    lastBorderRadius = br;
                }
            }
            else if (lastBorderRadius !== '') {
                thumb.style.borderRadius = '';
                lastBorderRadius = '';
            }
            setThumbTf(`translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${effSx.toFixed(4)}, ${effSy.toFixed(4)}) skewX(${skewDeg.toFixed(2)}deg)`);
        }
        if (typeof window.__lgSyncDropletLens === 'function') {
            const lensOn = Boolean(liveTextLens && !isBypassed());
            window.__lgSyncDropletLens(track, {
                active: lensOn,
                items: lensOn ? items() : null,
                x: st.x,
                y: curY,
                w: curW,
                h: curH,
                filterW: curW,
                filterH: curH,
                sx,
                sy,
                skewDeg,
                radiusPx: capRadius,
            });
        }
    };
    const snap = () => {
        st.x = st.tx;
        st.y = st.ty;
        st.w = st.tw;
        st.h = st.th;
        st.vx = 0;
        st.vy = 0;
        st.vw = 0;
        st.vh = 0;
        st.pressP = 0;
        st.vPress = 0;
        st.gelX = 0;
        st.vGelX = 0;
        st.gelY = 0;
        st.vGelY = 0;
        st.skew = 0;
        st.vSkew = 0;
        st.overRatio = 0;
        pending.hasPendingTug = false;
        lastPaintW = -1;
        lastPaintH = -1;
        if (pending.lastLiveClass) {
            pending.lastLiveClass = false;
            track.classList?.remove?.('is-droplet-live');
        }
        else {
            track.classList?.remove?.('is-droplet-live');
        }
        setTrackVar('--seg-press-p', '0');
        setTrackVar('--seg-gel', '0');
        setTrackVar('--seg-skew', '0deg');
        setTrackVar('--seg-chroma', '0');
        paint(1, 1, 0, 0, false, false);
    };
    return { snap, paint, setTrackVar, qSegPress, qSegGel, qSegSkew, qSegChroma };
}
function createSegmentStep({ track, st, isBypassed, isNoMag, pending }, { snap, paint, setTrackVar, qSegPress, qSegGel, qSegSkew, qSegChroma }) {
    const step = (now) => {
        if (typeof pending.pendingFollowFn === 'function') {
            const fn = pending.pendingFollowFn;
            pending.pendingFollowFn = null;
            fn();
        }
        if (track.offsetParent === null) {
            st.raf = 0;
            return;
        }
        if (isBypassed()) {
            pending.lastThumbTf = '';
            snap();
            st.raf = 0;
            return;
        }
        if (pending.hasPendingTug) {
            pending.hasPendingTug = false;
            if (st.dragging && typeof window.applySubTabDragTug === 'function') {
                window.applySubTabDragTug(track, pending.pendingTugDelta, true, false);
            }
        }
        const dt = Math.min(0.032, Math.max(0.001, (now - st.lastT) / 1000 || 0.016));
        st.lastT = now;
        const sub = dt * 0.25;
        // v3.5.0-beta.54: 点选飞行升级为近似临界阻尼弹簧 (k=465, c=37.5, zeta=0.87)，~24 帧干脆落位零尾端回弹拖泥带水
        const k = st.dragging ? 780 : 465;
        const c = st.dragging ? 42 : 37.5;
        const glideSpan = Math.max(28, (st.tw || st.w || 80) * 0.52);
        const glideP = Math.min(0.92, Math.hypot(st.x - st.tx, st.y - st.ty) / glideSpan);
        const tPress = st.pressed || st.dragging ? 1 : glideP > 0.06 ? glideP : 0;
        const noMag = isNoMag();
        // shayann07/liquidglass 非对称成形/消融临界阻尼弹簧 (~110ms form / ~330ms subside, 零 scale-bounce) + 滞后 gelSpring
        for (let i = 0; i < 4; i += 1) {
            st.vx += (-k * (st.x - st.tx) - c * st.vx) * sub;
            st.x += st.vx * sub;
            st.vy += (-k * (st.y - st.ty) - c * st.vy) * sub;
            st.y += st.vy * sub;
            st.vw += (-k * (st.w - st.tw) - c * st.vw) * sub;
            st.w += st.vw * sub;
            st.vh += (-k * (st.h - st.th) - c * st.vh) * sub;
            st.h += st.vh * sub;
            const kPress = tPress > st.pressP ? 1850 : 210;
            const cPress = tPress > st.pressP ? 86.0 : 29.0;
            st.vPress += (-kPress * (st.pressP - tPress) - cPress * st.vPress) * sub;
            st.pressP += st.vPress * sub;
            const tGelX = noMag ? 0 : Math.min(0.145, Math.abs(st.vx) * 0.000125);
            const tGelY = noMag ? 0 : Math.min(0.095, Math.abs(st.vy) * 0.000095);
            st.vGelX += (-240 * (st.gelX - tGelX) - 31.0 * st.vGelX) * sub;
            st.gelX += st.vGelX * sub;
            st.vGelY += (-240 * (st.gelY - tGelY) - 31.0 * st.vGelY) * sub;
            st.gelY += st.vGelY * sub;
            const tSkew = noMag ? 0 : Math.max(-9.5, Math.min(9.5, -st.vx * 0.0062 - st.overRatio * 4.2));
            st.vSkew += (-340 * (st.skew - tSkew) - 21 * st.vSkew) * sub;
            st.skew += st.vSkew * sub;
        }
        const spX = Math.abs(st.vx);
        const spY = Math.abs(st.vy);
        const pClamped = Math.max(0, Math.min(1.02, st.pressP));
        const gelXClamped = Math.max(0, Math.min(0.16, st.gelX));
        const gelYClamped = Math.max(0, Math.min(0.11, st.gelY));
        const absOver = Math.min(1, Math.abs(st.overRatio));
        const pressSx = 1 + 0.088 * pClamped + absOver * 0.075;
        const pressSy = 1 + 0.165 * pClamped - absOver * 0.062;
        const velSx = noMag ? 1 : 1 + gelXClamped - gelYClamped * 0.52;
        const velSy = noMag ? 1 : 1 - gelXClamped * 0.56 + gelYClamped;
        const sx = Math.max(0.82, Math.min(1.44, velSx * pressSx));
        const sy = Math.max(0.8, Math.min(1.38, velSy * pressSy));
        const liftY = -1.55 * pClamped;
        const skewDeg = Math.max(-12, Math.min(12, st.skew));
        const segGel = Math.min(0.25, gelXClamped + gelYClamped);
        const segChroma = Math.min(1.45, pClamped * 0.86 + Math.min(0.68, Math.max(spX / 320, gelXClamped * 4.6)));
        const distRem = Math.hypot(st.x - st.tx, st.y - st.ty) + Math.abs(st.w - st.tw) * 0.5;
        const isLive = Boolean(distRem > 0.65 || pClamped > 0.08 || segChroma > 0.08 || segGel > 0.008 || st.pressed || st.dragging);
        const layoutBottomDock = () => {
            const isBottomDock = Boolean(track.classList?.contains?.('lg-bottom-dock'));
            // 点选飞行进入目标 2.2px 着陆区内即提前卸载软件 SVG feDisplacementMap 透镜；底部胶囊 Dock 仅在主动拖拽时启用曲边文字透镜，普通点击走纯 GPU 合成零卡顿
            const liveTextLens = isBottomDock ? Boolean(st.dragging) : Boolean(st.pressed || st.dragging || distRem > 2.2);
            if (pending.lastLiveClass !== isLive) {
                pending.lastLiveClass = isLive;
                track.classList?.toggle?.('is-droplet-live', isLive);
            }
            setTrackVar('--seg-press-p', qSegPress(pClamped));
            setTrackVar('--seg-gel', qSegGel(segGel));
            setTrackVar('--seg-skew', qSegSkew(skewDeg));
            setTrackVar('--seg-chroma', qSegChroma(segChroma));
            if (spX > 4)
                setTrackVar('--seg-dir', st.vx >= 0 ? '1' : '-1');
            paint(sx, sy, liftY, skewDeg, isLive, liveTextLens);
            const targetSkewNow = noMag ? 0 : Math.max(-9.5, Math.min(9.5, -st.vx * 0.0062 - st.overRatio * 4.2));
            const settled = Math.abs(st.x - st.tx) < 0.15 &&
                Math.abs(st.y - st.ty) < 0.15 &&
                Math.abs(st.w - st.tw) < 0.15 &&
                Math.abs(st.h - st.th) < 0.15 &&
                spX < 0.8 &&
                spY < 0.8 &&
                Math.abs(st.pressP - tPress) < 0.004 &&
                Math.abs(st.vPress) < 0.025 &&
                Math.abs(st.gelX) < 0.0025 &&
                Math.abs(st.vGelX) < 0.018 &&
                Math.abs(st.gelY) < 0.0025 &&
                Math.abs(st.vGelY) < 0.018 &&
                Math.abs(st.skew - targetSkewNow) < 0.06 &&
                Math.abs(st.vSkew) < 0.16;
            if (settled) {
                if (tPress === 0 && Math.abs(targetSkewNow) < 0.01) {
                    snap();
                }
                else {
                    st.x = st.tx;
                    st.y = st.ty;
                    st.w = st.tw;
                    st.h = st.th;
                    st.vx = 0;
                    st.vy = 0;
                    st.vw = 0;
                    st.vh = 0;
                    st.pressP = tPress;
                    st.vPress = 0;
                    st.gelX = 0;
                    st.vGelX = 0;
                    st.gelY = 0;
                    st.vGelY = 0;
                    st.skew = targetSkewNow;
                    st.vSkew = 0;
                    const stillLive = Boolean(tPress > 0.08 || st.pressed || st.dragging);
                    const stillTextLens = isBottomDock ? Boolean(st.dragging) : Boolean(st.pressed || st.dragging);
                    pending.lastLiveClass = stillLive;
                    track.classList?.toggle?.('is-droplet-live', stillLive);
                    setTrackVar('--seg-press-p', qSegPress(tPress));
                    setTrackVar('--seg-gel', '0');
                    setTrackVar('--seg-skew', qSegSkew(targetSkewNow));
                    setTrackVar('--seg-chroma', qSegChroma(tPress * 0.86));
                    paint(sx, sy, liftY, targetSkewNow, stillLive, stillTextLens);
                }
                st.raf = 0;
            }
            else {
                st.raf = requestAnimationFrame(step);
            }
        };
        layoutBottomDock();
    };
    return step;
}
function connectSegmentTrack({ track, st, items, isBypassed }, activeClass, step, snap) {
    const wake = () => {
        if (isBypassed())
            return;
        if (!st.raf) {
            st.lastT = performance.now();
            st.raf = requestAnimationFrame(step);
        }
    };
    const sync = ({ immediate = false } = {}) => {
        const active = items(true).find((el) => el.classList.contains(activeClass));
        if (!active || track.offsetParent === null || active.offsetWidth === 0)
            return;
        st.tx = active.offsetLeft;
        st.ty = active.offsetTop;
        st.tw = active.offsetWidth;
        st.th = active.offsetHeight;
        if (track.classList?.contains('lg-bottom-dock') &&
            (Number(track.scrollWidth) || 0) > (Number(track.clientWidth) || 0) + 6) {
            const cw = Number(track.clientWidth) || 0;
            const curSl = Number(track.scrollLeft) || 0;
            const edgePad = 16;
            // Group the active tab's right edge explicitly for the 4.9.10 dock contract.
            // prettier-ignore
            if (st.tx < curSl + edgePad || (st.tx + st.tw) > curSl + cw - edgePad) {
                const targetLeft = Math.max(0, Math.round(st.tx + st.tw * 0.5 - cw * 0.5));
                if (Math.abs(curSl - targetLeft) > 4) {
                    if (!immediate && !isBypassed() && typeof track.scrollTo === 'function') {
                        track.scrollTo({ left: targetLeft, behavior: 'smooth' });
                    }
                    else {
                        track.scrollLeft = targetLeft;
                    }
                }
            }
            window.__lgHorizontalScrollMask?.syncElement?.(track);
        }
        if (immediate || !st.ready || isBypassed()) {
            st.ready = true;
            track.classList.add('has-lg-thumb');
            snap();
            return;
        }
        if (!st.dragging && Math.hypot(st.tx - st.x, st.ty - st.y) > 8) {
            st.vPress = Math.max(st.vPress, 3.5);
        }
        wake();
    };
    if (typeof ResizeObserver === 'function') {
        let lastObsW = -1;
        let lastObsH = -1;
        new ResizeObserver(() => {
            const cw = Number(track.offsetWidth) || 0;
            const ch = Number(track.offsetHeight) || 0;
            if (cw === lastObsW && ch === lastObsH)
                return;
            lastObsW = cw;
            lastObsH = ch;
            if (st.dragging || st.pressed)
                return;
            // 飞行途中因下方内容增减触发滚动条显隐微调宽度时，仅更新目标终点，严禁 immediate:true 掐断弹簧动画
            sync({ immediate: !st.raf });
        }).observe(track);
    }
    return { sync, wake };
}
function bindSegmentDrag(model, { snap }, { sync, wake }, { itemSelector, activeClass, onPick }) {
    const { track, st, items, isBypassed, isNoMag, pending } = model;
    let suppressClick = false;
    track.addEventListener('click', (ev) => {
        if (suppressClick) {
            suppressClick = false;
            ev.stopImmediatePropagation();
            ev.preventDefault();
        }
    }, true);
    track.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || !st.ready || ev.isPrimary === false)
            return;
        const list = items(true).filter((el) => !el.disabled);
        if (!list.length)
            return;
        const clickedItem = ev.target?.closest?.(itemSelector);
        if (clickedItem && clickedItem.disabled)
            return;
        const startX = ev.clientX;
        const startY = ev.clientY;
        let lastX = ev.clientX;
        let lastY = ev.clientY;
        let lastTs = performance.now();
        let gestureVx = 0;
        let moved = false;
        const gesture = startSegmentGesture(model, list, activeClass, wake, snap);
        const { follow } = gesture;
        const ownsPointer = (event) => event.pointerId === ev.pointerId || (event.pointerId == null && ev.pointerType !== 'touch');
        const onMove = (mv) => {
            if (!ownsPointer(mv) || window.__catTouchCanceled?.(mv))
                return;
            const nowTs = performance.now();
            const dt = Math.max(0.004, (nowTs - lastTs) / 1000);
            gestureVx = gestureVx * 0.45 + ((mv.clientX - lastX) / dt) * 0.55;
            lastX = mv.clientX;
            lastY = mv.clientY;
            lastTs = nowTs;
            if (!moved && Math.hypot(mv.clientX - startX, mv.clientY - startY) > 4) {
                moved = true;
                st.dragging = true;
                track.classList.add('is-dragging');
                try {
                    track.setPointerCapture(ev.pointerId);
                }
                catch {
                    globalThis.noteFallback?.('liquid-segmented:fallback:onMove.setPointerCapture');
                }
            }
            if (moved) {
                if (isBypassed()) {
                    pending.pendingFollowFn = null;
                    follow(mv.clientX, mv.clientY);
                }
                else {
                    const fx = mv.clientX;
                    const fy = mv.clientY;
                    pending.pendingFollowFn = () => follow(fx, fy);
                    wake();
                }
            }
        };
        const onUp = (upEv) => {
            if (!ownsPointer(upEv))
                return;
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            window.__lgSegDragging = false;
            const canceled = upEv.type === 'pointercancel' || window.__catTouchCanceled?.(upEv);
            const followPending = pending.pendingFollowFn;
            pending.pendingFollowFn = null;
            if (!canceled)
                followPending?.();
            st.pressed = false;
            st.overRatio = 0;
            track.classList.remove('is-pressing');
            if (!moved) {
                if (!isBypassed())
                    wake();
                return;
            }
            st.dragging = false;
            pending.hasPendingTug = false;
            track.classList.remove('is-dragging');
            suppressClick = true;
            setTimeout(() => {
                suppressClick = false;
            }, 0);
            // Emil apple-design / gestures: 轻拂动量前向投射（88ms 惯性视野）并将释放速度无缝移交着陆弹簧
            const freshVx = !canceled && performance.now() - lastTs < 90 ? gestureVx : 0;
            if (Math.abs(freshVx) > 140) {
                follow(lastX + freshVx * 0.088, lastY);
                if (!isBypassed() && !isNoMag()) {
                    st.vx += Math.max(-1400, Math.min(1400, freshVx * 0.36));
                }
            }
            pending.hasPendingTug = false;
            const { nearest } = gesture;
            const willSwitch = Boolean(!canceled && nearest && !nearest.classList.contains(activeClass));
            window.applySubTabDragTug?.(track, 0, false, willSwitch);
            if (willSwitch)
                onPick(nearest);
            sync();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    });
}
function startSegmentGesture({ track, st, isBypassed, pending, MAX_OVER_PX, OVER_TAU_PX }, list, activeClass, wake, snap) {
    let nearest = null;
    // 起拖瞬间一次性快照轨道与各标签几何尺寸，240Hz pointermove 全程零 DOM Layout 读取（彻底杜绝强制同步重排掉帧）
    const snapRect = track.getBoundingClientRect();
    const snapScaleX = track.offsetWidth > 0 ? snapRect.width / track.offsetWidth : 1;
    const snapScaleY = track.offsetHeight > 0 ? snapRect.height / track.offsetHeight : 1;
    const snapScrollLeft = Number(track.scrollLeft) || 0;
    const itemBoxes = list.map((it) => ({
        el: it,
        left: it.offsetLeft,
        top: it.offsetTop,
        width: it.offsetWidth,
        height: it.offsetHeight,
    }));
    const startActiveBox = itemBoxes.find((b) => b.el.classList.contains(activeClass)) || itemBoxes[0];
    const startActiveCenter = startActiveBox ? startActiveBox.left + startActiveBox.width * 0.5 : 0;
    if (typeof window !== 'undefined')
        window.__lgSegDragging = true;
    pending.lastThumbTf = '';
    if (!isBypassed()) {
        st.pressed = true;
        st.overRatio = 0;
        track.classList.add('is-pressing');
        wake();
    }
    const follow = (clientX, clientY) => {
        const relX = (clientX - snapRect.left) / (snapScaleX || 1) + snapScrollLeft;
        const relY = (clientY - snapRect.top) / (snapScaleY || 1);
        let rowTop = itemBoxes[0].top;
        let bestDy = Infinity;
        for (const b of itemBoxes) {
            const dy = Math.abs(relY - (b.top + b.height / 2));
            if (dy < bestDy) {
                bestDy = dy;
                rowTop = b.top;
            }
        }
        const row = itemBoxes.filter((b) => Math.abs(b.top - rowTop) <= 10);
        let bestDx = Infinity;
        let minL = Infinity;
        let maxR = -Infinity;
        let nearestBox = row[0] || itemBoxes[0];
        for (const b of row) {
            const dx = Math.abs(relX - (b.left + b.width / 2));
            if (dx < bestDx) {
                bestDx = dx;
                nearestBox = b;
                nearest = b.el;
            }
            minL = Math.min(minL, b.left);
            maxR = Math.max(maxR, b.left + b.width);
        }
        const w = nearestBox.width;
        const rawLeft = relX - w / 2;
        const maxLeft = Math.max(minL, maxR - w);
        let left = rawLeft;
        if (rawLeft < minL) {
            const excess = minL - rawLeft;
            const over = -MAX_OVER_PX * (1 - Math.exp(-excess / OVER_TAU_PX));
            left = minL + over;
            st.overRatio = over / MAX_OVER_PX;
        }
        else if (rawLeft > maxLeft) {
            const excess = rawLeft - maxLeft;
            const over = MAX_OVER_PX * (1 - Math.exp(-excess / OVER_TAU_PX));
            left = maxLeft + over;
            st.overRatio = over / MAX_OVER_PX;
        }
        else {
            st.overRatio = 0;
        }
        st.tx = left;
        st.ty = nearestBox.top;
        st.tw = w;
        st.th = nearestBox.height;
        // 合并高频 240Hz~1000Hz pointermove 面板橡皮筋拖拽位移至 rAF 帧内单次提交
        if (st.dragging && !isBypassed()) {
            pending.pendingTugDelta = left + w * 0.5 - startActiveCenter;
            pending.hasPendingTug = true;
        }
        if (isBypassed())
            snap();
        else
            wake();
    };
    return { follow, get nearest() { return nearest; } };
}
