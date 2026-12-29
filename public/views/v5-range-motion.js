class RangeMotion {
  states = /* @__PURE__ */ new WeakMap();
  activeSet = /* @__PURE__ */ new Set();
  pressedSet = /* @__PURE__ */ new Set();
  rafId = 0;
  lastTs = 0;
  activeDragHost = null;
  lastKeyNavTs = 0;
  // c = 2*sqrt(k) 严格临界阻尼：按下 ~110ms 快速隆起零缩放超调，松手 ~330ms 从容消融
  K_SCALE = 560;
  D_SCALE = 47.3;
  K_PRESS_FORM = 1850;
  D_PRESS_FORM = 86;
  K_PRESS_SUB = 210;
  D_PRESS_SUB = 29;
  K_GEL = 240;
  D_GEL = 31;
  K_SKEW = 255;
  D_SKEW = 14.8;
  K_OVER = 360;
  D_OVER = 23.5;
  MAX_OVER_PX = 8;
  OVER_TAU_PX = 32;
  isBypassed() {
    const e = document.documentElement;
    if (!e)
      return false;
    if (e.classList?.contains("spring-reduced-motion"))
      return true;
    const s = e.dataset ? e.dataset.themeVariant : e.getAttribute?.("data-theme-variant");
    if (typeof s === "string" && s.startsWith("google-"))
      return true;
    if (typeof __reducedMotionQuery !== "undefined" && __reducedMotionQuery && __reducedMotionQuery.matches)
      return true;
    return false;
  }
  isNoMagnetic() {
    const e = document.documentElement;
    return Boolean(e && (e.dataset && e.dataset.noMagnetic === "1" || e.getAttribute?.("data-no-magnetic") === "1"));
  }
  getHost(e) {
    const s = e?.closest?.('input[type="range"].lg-slider');
    if (!s)
      return null;
    const a = s.closest?.(".lg-lens-slider") || s;
    return { input: s, wrap: a };
  }
  getState(e, s) {
    let a = this.states.get(e);
    if (!a) {
      a = {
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
        lastVal: Number(s?.value) || 0,
        lastCommittedVal: String(s?.value ?? ""),
        pointerId: null,
        mouseHoverNoButtonAt: 0,
        lastInputTs: 0,
        snapRect: null,
        lastSubsiding: false,
        lastVars: /* @__PURE__ */ Object.create(null)
      };
      this.states.set(e, a);
    }
    return a;
  }
  syncTargets(e) {
    const s = this.isNoMagnetic();
    if (e.active) {
      const a = Math.min(1, Math.abs(e.tOverX) / this.MAX_OVER_PX);
      e.tPress = 1;
      e.tx = 1.52 + a * 0.16;
      e.ty = 1.46 - a * 0.18;
      e.tTrack = 1.18 - a * 0.06;
      e.tSkew = s ? 0 : -(e.tOverX / this.MAX_OVER_PX) * 5.5;
    } else if (e.hovered && !s) {
      e.tPress = 0;
      e.tOverX = 0;
      e.tSkew = 0;
      e.tx = 1.06;
      e.ty = 1.05;
      e.tTrack = 1.08;
    } else {
      e.tPress = 0;
      e.tOverX = 0;
      e.tSkew = 0;
      e.tx = 1;
      e.ty = 1;
      e.tTrack = 1;
    }
  }
  setWrapVar(e, s, a, r) {
    if (s.lastVars[a] === r)
      return;
    s.lastVars[a] = r;
    e.style.setProperty(a, r);
  }
  qRangeScale = (e) => Math.abs(e - 1) < 15e-4 ? "1.0000" : (Math.round(e * 500) / 500).toFixed(4);
  qRangeUnit = (e) => e <= 2e-3 ? "0.0000" : e >= 0.998 && e <= 1.002 ? "1.0000" : (Math.round(e * 250) / 250).toFixed(4);
  qRangeSkew = (e) => Math.abs(e) < 0.04 ? "0deg" : (Math.round(e * 20) / 20).toFixed(2) + "deg";
  qRangePx = (e) => Math.abs(e) < 0.02 ? "0px" : (Math.round(e * 50) / 50).toFixed(2) + "px";
  writeWrapVars(e, s) {
    const a = Math.max(-12, Math.min(12, s.overX));
    const r = Math.min(1, Math.abs(a) / this.MAX_OVER_PX);
    const i = Math.max(0, Math.min(1.02, s.pressP));
    const t = Math.max(0, Math.min(0.24, s.gel));
    const o = Math.min(1.45, i * 0.88 + Math.min(0.62, Math.max(Math.abs(s.skew) / 9, t * 2.8)) + r * 0.25);
    this.setWrapVar(e, s, "--thumb-sx", this.qRangeScale(Math.max(0.76, Math.min(1.85, s.sx))));
    this.setWrapVar(e, s, "--thumb-sy", this.qRangeScale(Math.max(0.72, Math.min(1.68, s.sy))));
    this.setWrapVar(e, s, "--thumb-skew", this.qRangeSkew(Math.max(-18, Math.min(18, s.skew))));
    this.setWrapVar(e, s, "--track-sy", this.qRangeScale(Math.max(0.9, Math.min(1.36, s.track))));
    this.setWrapVar(e, s, "--press-p", this.qRangeUnit(i));
    this.setWrapVar(e, s, "--thumb-gel", this.qRangeUnit(t));
    this.setWrapVar(e, s, "--thumb-chroma", o <= 5e-3 ? "0" : (Math.round(o * 100) / 100).toFixed(2));
    if (Math.abs(s.skew) > 0.15)
      this.setWrapVar(e, s, "--thumb-dir", s.skew <= 0 ? "1" : "-1");
    this.setWrapVar(e, s, "--over-x", this.qRangePx(a));
    this.setWrapVar(e, s, "--track-over-x", this.qRangePx(a * 0.36));
    this.setWrapVar(e, s, "--track-sx", this.qRangeScale(1 + r * 0.022));
    const n = Boolean(!s.active && i > 0.015);
    if (s.lastSubsiding !== n) {
      s.lastSubsiding = n;
      e.classList?.toggle?.("is-subsiding", n);
    }
  }
  resetWrapNeutral(e, s) {
    s.sx = 1;
    s.sy = 1;
    s.tx = 1;
    s.ty = 1;
    s.vx = 0;
    s.vy = 0;
    s.skew = 0;
    s.vSkew = 0;
    s.tSkew = 0;
    s.track = 1;
    s.vTrack = 0;
    s.tTrack = 1;
    s.pressP = 0;
    s.vPress = 0;
    s.tPress = 0;
    s.gel = 0;
    s.vGel = 0;
    s.tGel = 0;
    s.overX = 0;
    s.vOverX = 0;
    s.tOverX = 0;
    e.classList?.remove?.("is-subsiding");
    this.writeWrapVars(e, s);
  }
  kick(e) {
    if (this.isBypassed()) {
      const s = this.states.get(e);
      if (s)
        this.resetWrapNeutral(e, s);
      return;
    }
    this.activeSet.add(e);
    if (!this.rafId) {
      this.lastTs = performance.now();
      this.rafId = requestAnimationFrame(this.step);
    }
  }
  step = (e) => {
    if (this.isBypassed()) {
      for (const i of [...this.activeSet]) {
        const t = this.states.get(i);
        if (t && i.isConnected)
          this.resetWrapNeutral(i, t);
      }
      this.activeSet.clear();
      this.rafId = 0;
      return;
    }
    const s = Math.min(0.032, Math.max(4e-3, (e - this.lastTs) / 1e3 || 0.016));
    const a = s * 0.25;
    const r = this.isNoMagnetic();
    this.lastTs = e;
    for (const i of [...this.activeSet]) {
      if (!i.isConnected) {
        this.activeSet.delete(i);
        continue;
      }
      const t = this.states.get(i);
      if (!t) {
        this.activeSet.delete(i);
        continue;
      }
      const o = t.hovered && !r;
      const n = o ? 1.06 : 1;
      const l = o ? 1.05 : 1;
      const c = o ? 1.08 : 1;
      for (let v = 0; v < 4; v += 1) {
        const g = t.tPress > t.pressP;
        const S = g ? this.K_PRESS_FORM : this.K_PRESS_SUB;
        const p = g ? this.D_PRESS_FORM : this.D_PRESS_SUB;
        t.vPress += ((t.tPress - t.pressP) * S - t.vPress * p) * a;
        t.pressP += t.vPress * a;
        t.vGel += ((t.tGel - t.gel) * this.K_GEL - t.vGel * this.D_GEL) * a;
        t.gel += t.vGel * a;
        t.tGel *= Math.max(0, 1 - 14 * a);
        t.vOverX += ((t.tOverX - t.overX) * this.K_OVER - t.vOverX * this.D_OVER) * a;
        t.overX += t.vOverX * a;
        const d = Math.min(1, Math.abs(t.overX) / this.MAX_OVER_PX);
        const u = Math.max(0, Math.min(1.02, t.pressP));
        const m = r ? 0 : Math.max(0, Math.min(0.24, t.gel));
        const k = n + (1.52 - n) * u + m + d * 0.16;
        const M = l + (1.46 - l) * u - m * 0.65 - d * 0.18;
        const w = c + (1.18 - c) * u - d * 0.06;
        t.vx += ((k - t.sx) * this.K_SCALE - t.vx * this.D_SCALE) * a;
        t.vy += ((M - t.sy) * this.K_SCALE - t.vy * this.D_SCALE) * a;
        t.vTrack += ((w - t.track) * this.K_SCALE - t.vTrack * this.D_SCALE) * a;
        t.vSkew += ((t.tSkew - t.skew) * this.K_SKEW - t.vSkew * this.D_SKEW) * a;
        t.sx += t.vx * a;
        t.sy += t.vy * a;
        t.track += t.vTrack * a;
        t.skew += t.vSkew * a;
      }
      this.syncTargets(t);
      this.writeWrapVars(i, t);
      const f = Math.abs(t.tx - t.sx) < 2e-3 && Math.abs(t.vx) < 0.01 && Math.abs(t.ty - t.sy) < 2e-3 && Math.abs(t.vy) < 0.01 && Math.abs(t.tSkew - t.skew) < 0.05 && Math.abs(t.vSkew) < 0.12 && Math.abs(t.tTrack - t.track) < 2e-3 && Math.abs(t.vTrack) < 0.01 && Math.abs(t.tPress - t.pressP) < 3e-3 && Math.abs(t.vPress) < 0.015 && Math.abs(t.gel) < 2e-3 && Math.abs(t.vGel) < 0.015 && Math.abs(t.tOverX - t.overX) < 0.04 && Math.abs(t.vOverX) < 0.12;
      if (f) {
        t.sx = t.tx;
        t.sy = t.ty;
        t.skew = t.tSkew;
        t.track = t.tTrack;
        t.pressP = t.tPress;
        t.gel = 0;
        t.tGel = 0;
        t.overX = t.tOverX;
        t.vx = 0;
        t.vy = 0;
        t.vSkew = 0;
        t.vTrack = 0;
        t.vPress = 0;
        t.vGel = 0;
        t.vOverX = 0;
        this.writeWrapVars(i, t);
        this.activeSet.delete(i);
      }
    }
    this.rafId = this.activeSet.size > 0 ? requestAnimationFrame(this.step) : 0;
  };
  releaseAllActive = (e) => {
    const s = Boolean(e && typeof e === "object" && "resetNativeDrag" in e && e.resetNativeDrag === true);
    if (this.activeDragHost?.input) {
      const r = this.states.get(this.activeDragHost.wrap);
      if (r && r.pointerId !== null) {
        try {
          this.activeDragHost.input.releasePointerCapture?.(r.pointerId);
        } catch {
          globalThis.noteFallback?.("updater-shared:cleanup:releaseAllActive.releasePointerCapture");
        }
        r.pointerId = null;
      }
      if (r)
        r.lastCommittedVal = String(this.activeDragHost.input.value ?? "");
    }
    this.activeDragHost = null;
    if (typeof window !== "undefined")
      window.__lgRangeDragging = false;
    if (s && typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      document.querySelectorAll('input[type="range"].lg-slider').forEach((r) => {
        if (!r || r.disabled)
          return;
        try {
          r.disabled = true;
          r.disabled = false;
        } catch {
          globalThis.noteFallback?.("updater-shared:fallback:releaseAllActive.access");
        }
        const i = r.closest?.(".lg-lens-slider");
        const t = i ? this.states.get(i) : null;
        if (t) {
          t.lastCommittedVal = String(r.value ?? "");
          t.active = false;
          t.pointerId = null;
        }
      });
    }
    if (this.pressedSet.size === 0)
      return;
    const a = [...this.pressedSet];
    this.pressedSet.clear();
    for (const r of a) {
      const i = this.states.get(r);
      r.classList.remove("is-active");
      if (!i)
        continue;
      i.active = false;
      i.snapRect = null;
      i.pointerId = null;
      i.tOverX = 0;
      i.tGel = 0;
      this.syncTargets(i);
      this.kick(r);
    }
  };
  bindHover() {
    document.addEventListener("mouseover", (e) => {
      const s = this.getHost(e.target);
      if (!s || s.input.disabled || s.wrap.contains(e.relatedTarget))
        return;
      const a = this.getState(s.wrap, s.input);
      a.hovered = true;
      s.wrap.classList.add("is-hovered");
      if (!a.active) {
        this.syncTargets(a);
      }
      this.kick(s.wrap);
    });
    document.addEventListener("mouseout", (e) => {
      const s = this.getHost(e.target);
      if (!s || s.wrap.contains(e.relatedTarget))
        return;
      const a = this.getState(s.wrap, s.input);
      a.hovered = false;
      s.wrap.classList.remove("is-hovered");
      if (!a.active) {
        this.syncTargets(a);
      }
      this.kick(s.wrap);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Home" || e.key === "End" || e.key === "PageUp" || e.key === "PageDown") {
        this.lastKeyNavTs = performance.now();
      }
    }, true);
  }
}
document.getElementById("openExternalBrowser").addEventListener("click", async function() {
  const h = this;
  h.disabled = true;
  const e = Number(window.__CAT_SIDECAR__?.bridgePort) || 3120;
  const s = `http://127.0.0.1:${e}/`;
  const a = (r, i) => new Promise((t, o) => {
    let n = false;
    const l = setTimeout(() => {
      if (n)
        return;
      n = true;
      o(new Error(`操作超时，请在浏览器直接访问 ${s}`));
    }, i);
    Promise.resolve(r).then((c) => {
      if (n)
        return;
      n = true;
      clearTimeout(l);
      t(c);
    }, (c) => {
      if (n)
        return;
      n = true;
      clearTimeout(l);
      o(c);
    });
  });
  try {
    if (window.__CAT_MCP_APP__ && typeof window.__catMcpOpenBrowser === "function") {
      const r = await a(window.__catMcpOpenBrowser(), 4200);
      if (!r || r.ok === false) {
        throw new Error(r?.error || `打开失败，请在浏览器访问 ${r?.fallbackUrl || s}`);
      }
      if (r.fallbackOpened) {
        showConsoleToast(`🌐 已尝试在系统浏览器打开 ${r.url || s}${r.copied ? "（地址已同步复制到剪贴板）" : ""}`);
      } else {
        showConsoleToast("🌐 已在系统默认浏览器免密打开全屏控制台");
      }
    } else {
      const r = await a(api("/api/open-browser", "POST", {}), 5e3);
      if (!r?.ok)
        throw new Error(r?.error || `打开失败，请在浏览器访问 ${s}`);
      showConsoleToast("🌐 已在系统默认浏览器免密打开全屏控制台");
    }
  } catch (r) {
    const i = String(r?.message ?? r);
    showConsoleToast("⚠️ 打开浏览器失败：" + i);
  } finally {
    h.disabled = false;
  }
});
