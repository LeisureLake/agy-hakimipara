class RangeMotion {
    states = new WeakMap();
    activeSet = new Set();
    pressedSet = new Set();
    rafId = 0;
    lastTs = 0;
    activeDragHost = null;
    lastKeyNavTs = 0;
    // c = 2*sqrt(k) 严格临界阻尼：按下 ~110ms 快速隆起零缩放超调，松手 ~330ms 从容消融
    K_SCALE = 560;
    D_SCALE = 47.3;
    K_PRESS_FORM = 1850;
    D_PRESS_FORM = 86.0;
    K_PRESS_SUB = 210;
    D_PRESS_SUB = 29.0;
    K_GEL = 240;
    D_GEL = 31.0;
    K_SKEW = 255;
    D_SKEW = 14.8;
    K_OVER = 360;
    D_OVER = 23.5;
    MAX_OVER_PX = 8.0;
    OVER_TAU_PX = 32.0;
    isBypassed() {
        const root = document.documentElement;
        if (!root)
            return false;
        if (root.classList?.contains('spring-reduced-motion'))
            return true;
        const variant = root.dataset ? root.dataset.themeVariant : root.getAttribute?.('data-theme-variant');
        if (typeof variant === 'string' && variant.startsWith('google-'))
            return true;
        if (typeof __reducedMotionQuery !== 'undefined' && __reducedMotionQuery && __reducedMotionQuery.matches)
            return true;
        return false;
    }
    isNoMagnetic() {
        const root = document.documentElement;
        return Boolean(root &&
            ((root.dataset && root.dataset.noMagnetic === '1') || root.getAttribute?.('data-no-magnetic') === '1'));
    }
    getHost(target) {
        const input = target?.closest?.('input[type="range"].lg-slider');
        if (!input)
            return null;
        const wrap = input.closest?.('.lg-lens-slider') || input;
        return { input, wrap };
    }
    getState(wrap, input) {
        let st = this.states.get(wrap);
        if (!st) {
            st = {
                sx: 1,
                sy: 1,
                vx: 0,
                vy: 0,
                tx: 1,
                ty: 1,
                skew: 0,
                vSkew: 0,
                tSkew: 0,
                track: 1,
                vTrack: 0,
                tTrack: 1,
                pressP: 0,
                vPress: 0,
                tPress: 0,
                gel: 0,
                vGel: 0,
                tGel: 0,
                overX: 0,
                vOverX: 0,
                tOverX: 0,
                hovered: false,
                active: false,
                lastVal: Number(input?.value) || 0,
                lastCommittedVal: String(input?.value ?? ''),
                pointerId: null,
                mouseHoverNoButtonAt: 0,
                lastInputTs: 0,
                snapRect: null,
                lastSubsiding: false,
                lastVars: Object.create(null),
            };
            this.states.set(wrap, st);
        }
        return st;
    }
    syncTargets(st) {
        const noMag = this.isNoMagnetic();
        if (st.active) {
            const overRatio = Math.min(1, Math.abs(st.tOverX) / this.MAX_OVER_PX);
            st.tPress = 1;
            st.tx = 1.52 + overRatio * 0.16;
            st.ty = 1.46 - overRatio * 0.18;
            st.tTrack = 1.18 - overRatio * 0.06;
            st.tSkew = noMag ? 0 : -(st.tOverX / this.MAX_OVER_PX) * 5.5;
        }
        else if (st.hovered && !noMag) {
            st.tPress = 0;
            st.tOverX = 0;
            st.tSkew = 0;
            st.tx = 1.06;
            st.ty = 1.05;
            st.tTrack = 1.08;
        }
        else {
            st.tPress = 0;
            st.tOverX = 0;
            st.tSkew = 0;
            st.tx = 1;
            st.ty = 1;
            st.tTrack = 1;
        }
    }
    setWrapVar(wrap, st, prop, val) {
        if (st.lastVars[prop] === val)
            return;
        st.lastVars[prop] = val;
        wrap.style.setProperty(prop, val);
    }
    qRangeScale = (v) => Math.abs(v - 1) < 0.0015 ? '1.0000' : (Math.round(v * 500) / 500).toFixed(4);
    qRangeUnit = (v) => v <= 0.002 ? '0.0000' : v >= 0.998 && v <= 1.002 ? '1.0000' : (Math.round(v * 250) / 250).toFixed(4);
    qRangeSkew = (v) => (Math.abs(v) < 0.04 ? '0deg' : (Math.round(v * 20) / 20).toFixed(2) + 'deg');
    qRangePx = (v) => (Math.abs(v) < 0.02 ? '0px' : (Math.round(v * 50) / 50).toFixed(2) + 'px');
    writeWrapVars(wrap, st) {
        const overClamped = Math.max(-12, Math.min(12, st.overX));
        const overRatio = Math.min(1, Math.abs(overClamped) / this.MAX_OVER_PX);
        const pr = Math.max(0, Math.min(1.02, st.pressP));
        const gelClamped = Math.max(0, Math.min(0.24, st.gel));
        const thumbChroma = Math.min(1.45, pr * 0.88 + Math.min(0.62, Math.max(Math.abs(st.skew) / 9, gelClamped * 2.8)) + overRatio * 0.25);
        this.setWrapVar(wrap, st, '--thumb-sx', this.qRangeScale(Math.max(0.76, Math.min(1.85, st.sx))));
        this.setWrapVar(wrap, st, '--thumb-sy', this.qRangeScale(Math.max(0.72, Math.min(1.68, st.sy))));
        this.setWrapVar(wrap, st, '--thumb-skew', this.qRangeSkew(Math.max(-18, Math.min(18, st.skew))));
        this.setWrapVar(wrap, st, '--track-sy', this.qRangeScale(Math.max(0.9, Math.min(1.36, st.track))));
        this.setWrapVar(wrap, st, '--press-p', this.qRangeUnit(pr));
        this.setWrapVar(wrap, st, '--thumb-gel', this.qRangeUnit(gelClamped));
        this.setWrapVar(wrap, st, '--thumb-chroma', thumbChroma <= 0.005 ? '0' : (Math.round(thumbChroma * 100) / 100).toFixed(2));
        if (Math.abs(st.skew) > 0.15)
            this.setWrapVar(wrap, st, '--thumb-dir', st.skew <= 0 ? '1' : '-1');
        this.setWrapVar(wrap, st, '--over-x', this.qRangePx(overClamped));
        this.setWrapVar(wrap, st, '--track-over-x', this.qRangePx(overClamped * 0.36));
        this.setWrapVar(wrap, st, '--track-sx', this.qRangeScale(1 + overRatio * 0.022));
        const nextSubsiding = Boolean(!st.active && pr > 0.015);
        if (st.lastSubsiding !== nextSubsiding) {
            st.lastSubsiding = nextSubsiding;
            wrap.classList?.toggle?.('is-subsiding', nextSubsiding);
        }
    }
    resetWrapNeutral(wrap, st) {
        st.sx = 1;
        st.sy = 1;
        st.tx = 1;
        st.ty = 1;
        st.vx = 0;
        st.vy = 0;
        st.skew = 0;
        st.vSkew = 0;
        st.tSkew = 0;
        st.track = 1;
        st.vTrack = 0;
        st.tTrack = 1;
        st.pressP = 0;
        st.vPress = 0;
        st.tPress = 0;
        st.gel = 0;
        st.vGel = 0;
        st.tGel = 0;
        st.overX = 0;
        st.vOverX = 0;
        st.tOverX = 0;
        wrap.classList?.remove?.('is-subsiding');
        this.writeWrapVars(wrap, st);
    }
    kick(wrap) {
        if (this.isBypassed()) {
            const st = this.states.get(wrap);
            if (st)
                this.resetWrapNeutral(wrap, st);
            return;
        }
        this.activeSet.add(wrap);
        if (!this.rafId) {
            this.lastTs = performance.now();
            this.rafId = requestAnimationFrame(this.step);
        }
    }
    step = (now) => {
        if (this.isBypassed()) {
            for (const wrap of [...this.activeSet]) {
                const st = this.states.get(wrap);
                if (st && wrap.isConnected)
                    this.resetWrapNeutral(wrap, st);
            }
            this.activeSet.clear();
            this.rafId = 0;
            return;
        }
        const dt = Math.min(0.032, Math.max(0.004, (now - this.lastTs) / 1000 || 0.016));
        const sub = dt * 0.25;
        const noMag = this.isNoMagnetic();
        this.lastTs = now;
        for (const wrap of [...this.activeSet]) {
            if (!wrap.isConnected) {
                this.activeSet.delete(wrap);
                continue;
            }
            const st = this.states.get(wrap);
            if (!st) {
                this.activeSet.delete(wrap);
                continue;
            }
            const magneticHover = st.hovered && !noMag;
            const baseSx = magneticHover ? 1.06 : 1;
            const baseSy = magneticHover ? 1.05 : 1;
            const baseTr = magneticHover ? 1.08 : 1;
            for (let i = 0; i < 4; i += 1) {
                const pressing = st.tPress > st.pressP;
                const kPr = pressing ? this.K_PRESS_FORM : this.K_PRESS_SUB;
                const dPr = pressing ? this.D_PRESS_FORM : this.D_PRESS_SUB;
                st.vPress += ((st.tPress - st.pressP) * kPr - st.vPress * dPr) * sub;
                st.pressP += st.vPress * sub;
                st.vGel += ((st.tGel - st.gel) * this.K_GEL - st.vGel * this.D_GEL) * sub;
                st.gel += st.vGel * sub;
                st.tGel *= Math.max(0, 1 - 14 * sub);
                st.vOverX += ((st.tOverX - st.overX) * this.K_OVER - st.vOverX * this.D_OVER) * sub;
                st.overX += st.vOverX * sub;
                const overRatio = Math.min(1, Math.abs(st.overX) / this.MAX_OVER_PX);
                const pr = Math.max(0, Math.min(1.02, st.pressP));
                const gelNow = noMag ? 0 : Math.max(0, Math.min(0.24, st.gel));
                const tsx = baseSx + (1.52 - baseSx) * pr + gelNow + overRatio * 0.16;
                const tsy = baseSy + (1.46 - baseSy) * pr - gelNow * 0.65 - overRatio * 0.18;
                const tTr = baseTr + (1.18 - baseTr) * pr - overRatio * 0.06;
                st.vx += ((tsx - st.sx) * this.K_SCALE - st.vx * this.D_SCALE) * sub;
                st.vy += ((tsy - st.sy) * this.K_SCALE - st.vy * this.D_SCALE) * sub;
                st.vTrack += ((tTr - st.track) * this.K_SCALE - st.vTrack * this.D_SCALE) * sub;
                st.vSkew += ((st.tSkew - st.skew) * this.K_SKEW - st.vSkew * this.D_SKEW) * sub;
                st.sx += st.vx * sub;
                st.sy += st.vy * sub;
                st.track += st.vTrack * sub;
                st.skew += st.vSkew * sub;
            }
            this.syncTargets(st);
            this.writeWrapVars(wrap, st);
            const settled = Math.abs(st.tx - st.sx) < 0.002 &&
                Math.abs(st.vx) < 0.01 &&
                Math.abs(st.ty - st.sy) < 0.002 &&
                Math.abs(st.vy) < 0.01 &&
                Math.abs(st.tSkew - st.skew) < 0.05 &&
                Math.abs(st.vSkew) < 0.12 &&
                Math.abs(st.tTrack - st.track) < 0.002 &&
                Math.abs(st.vTrack) < 0.01 &&
                Math.abs(st.tPress - st.pressP) < 0.003 &&
                Math.abs(st.vPress) < 0.015 &&
                Math.abs(st.gel) < 0.002 &&
                Math.abs(st.vGel) < 0.015 &&
                Math.abs(st.tOverX - st.overX) < 0.04 &&
                Math.abs(st.vOverX) < 0.12;
            if (settled) {
                st.sx = st.tx;
                st.sy = st.ty;
                st.skew = st.tSkew;
                st.track = st.tTrack;
                st.pressP = st.tPress;
                st.gel = 0;
                st.tGel = 0;
                st.overX = st.tOverX;
                st.vx = 0;
                st.vy = 0;
                st.vSkew = 0;
                st.vTrack = 0;
                st.vPress = 0;
                st.vGel = 0;
                st.vOverX = 0;
                this.writeWrapVars(wrap, st);
                this.activeSet.delete(wrap);
            }
        }
        this.rafId = this.activeSet.size > 0 ? requestAnimationFrame(this.step) : 0;
    };
    releaseAllActive = (opts) => {
        const resetNativeDrag = Boolean(opts && typeof opts === 'object' && 'resetNativeDrag' in opts && opts.resetNativeDrag === true);
        if (this.activeDragHost?.input) {
            const stCur = this.states.get(this.activeDragHost.wrap);
            if (stCur && stCur.pointerId !== null) {
                try {
                    this.activeDragHost.input.releasePointerCapture?.(stCur.pointerId);
                }
                catch {
                    globalThis.noteFallback?.('updater-shared:cleanup:releaseAllActive.releasePointerCapture');
                }
                stCur.pointerId = null;
            }
            if (stCur)
                stCur.lastCommittedVal = String(this.activeDragHost.input.value ?? '');
        }
        this.activeDragHost = null;
        if (typeof window !== 'undefined')
            window.__lgRangeDragging = false;
        if (resetNativeDrag && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
            document.querySelectorAll('input[type="range"].lg-slider').forEach((inp) => {
                if (!inp || inp.disabled)
                    return;
                try {
                    inp.disabled = true;
                    inp.disabled = false;
                }
                catch {
                    globalThis.noteFallback?.('updater-shared:fallback:releaseAllActive.access');
                }
                const w = inp.closest?.('.lg-lens-slider');
                const stW = w ? this.states.get(w) : null;
                if (stW) {
                    stW.lastCommittedVal = String(inp.value ?? '');
                    stW.active = false;
                    stW.pointerId = null;
                }
            });
        }
        if (this.pressedSet.size === 0)
            return;
        const list = [...this.pressedSet];
        this.pressedSet.clear();
        for (const wrap of list) {
            const st = this.states.get(wrap);
            wrap.classList.remove('is-active');
            if (!st)
                continue;
            st.active = false;
            st.snapRect = null;
            st.pointerId = null;
            st.tOverX = 0;
            st.tGel = 0;
            this.syncTargets(st);
            this.kick(wrap);
        }
    };
    bindHover() {
        document.addEventListener('mouseover', (e) => {
            const host = this.getHost(e.target);
            if (!host || host.input.disabled || host.wrap.contains(e.relatedTarget))
                return;
            const st = this.getState(host.wrap, host.input);
            st.hovered = true;
            host.wrap.classList.add('is-hovered');
            if (!st.active) {
                this.syncTargets(st);
            }
            this.kick(host.wrap);
        });
        document.addEventListener('mouseout', (e) => {
            const host = this.getHost(e.target);
            if (!host || host.wrap.contains(e.relatedTarget))
                return;
            const st = this.getState(host.wrap, host.input);
            st.hovered = false;
            host.wrap.classList.remove('is-hovered');
            if (!st.active) {
                this.syncTargets(st);
            }
            this.kick(host.wrap);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'ArrowUp' ||
                e.key === 'ArrowDown' ||
                e.key === 'Home' ||
                e.key === 'End' ||
                e.key === 'PageUp' ||
                e.key === 'PageDown') {
                this.lastKeyNavTs = performance.now();
            }
        }, true);
    }
}
document.getElementById('openExternalBrowser').addEventListener('click', async function () {
    const btn = this;
    btn.disabled = true;
    const fallbackPort = Number(window.__CAT_SIDECAR__?.bridgePort) || 3120;
    const fallbackUrl = `http://127.0.0.1:${fallbackPort}/`;
    const runWithHardTimeout = (promise, ms) => new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            reject(new Error(`操作超时，请在浏览器直接访问 ${fallbackUrl}`));
        }, ms);
        Promise.resolve(promise).then((val) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(val);
        }, (err) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(err);
        });
    });
    try {
        if (window.__CAT_MCP_APP__ && typeof window.__catMcpOpenBrowser === 'function') {
            const mcpRes = await runWithHardTimeout(window.__catMcpOpenBrowser(), 4200);
            if (!mcpRes || mcpRes.ok === false) {
                throw new Error(mcpRes?.error || `打开失败，请在浏览器访问 ${mcpRes?.fallbackUrl || fallbackUrl}`);
            }
            if (mcpRes.fallbackOpened) {
                showConsoleToast(`🌐 已尝试在系统浏览器打开 ${mcpRes.url || fallbackUrl}${mcpRes.copied ? '（地址已同步复制到剪贴板）' : ''}`);
            }
            else {
                showConsoleToast('🌐 已在系统默认浏览器免密打开全屏控制台');
            }
        }
        else {
            const r = await runWithHardTimeout(api('/api/open-browser', 'POST', {}), 5000);
            if (!r?.ok)
                throw new Error(r?.error || `打开失败，请在浏览器访问 ${fallbackUrl}`);
            showConsoleToast('🌐 已在系统默认浏览器免密打开全屏控制台');
        }
    }
    catch (err) {
        const msg = String(err?.message ?? err);
        showConsoleToast('⚠️ 打开浏览器失败：' + msg);
    }
    finally {
        btn.disabled = false;
    }
});
// ── 插件在线检查更新与一键无损升级交互 ──────────────────────────────────────
