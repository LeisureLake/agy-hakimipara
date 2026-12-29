(function a() {
  const i = modelNode("msEffortTrack");
  if (!i)
    return;
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (!__lgSlider.dragging)
        syncLiquidEffortThumb({ immediate: true });
    }).observe(i);
  }
  i.addEventListener("pointerdown", (r) => {
    if (r.button !== 0)
      return;
    const c = getEffortTrackPills(i, true);
    const w = c.filter((t) => !t.disabled);
    if (!w.length)
      return;
    const g = r.target.closest("button.ms-effort-pill");
    if (g && g.disabled)
      return;
    const E = r.clientX;
    const M = r.clientY;
    let d = r.clientX;
    let y = r.clientY;
    let n = performance.now();
    let h = 0;
    let _ = false;
    const u = startEffortDrag(i, c, w);
    const S = (t) => {
      const l = performance.now();
      const o = Math.max(4e-3, (l - n) / 1e3);
      h = h * 0.45 + (t.clientX - d) / o * 0.55;
      d = t.clientX;
      y = t.clientY;
      n = l;
      if (!_ && Math.hypot(t.clientX - E, t.clientY - M) > 4) {
        _ = true;
        __lgSlider.dragging = true;
        i.classList.add("is-dragging");
      }
      if (_) {
        if (__lgSlider.isBypassed()) {
          __lgSlider.pendingDragFn = null;
          u(t.clientX, t.clientY);
        } else {
          const L = t.clientX;
          const f = t.clientY;
          __lgSlider.pendingDragFn = () => u(L, f);
          wakeLiquidEffortThumb();
        }
      }
    };
    const p = (t) => {
      window.removeEventListener("pointermove", S, true);
      window.removeEventListener("pointerup", p, true);
      window.removeEventListener("pointercancel", p, true);
      if (typeof window !== "undefined")
        window.__lgEffortDragging = false;
      if (typeof __lgSlider.pendingDragFn === "function") {
        const l = __lgSlider.pendingDragFn;
        __lgSlider.pendingDragFn = null;
        l();
      }
      __lgSlider.pressed = false;
      __lgSlider.overRatio = 0;
      i.classList.remove("is-pressing");
      if (_) {
        i.__suppressNextClick = true;
        setTimeout(() => {
          i.__suppressNextClick = false;
        }, 0);
        __lgSlider.dragging = false;
        i.classList.remove("is-dragging");
        const l = (!t || t.type !== "pointercancel") && performance.now() - n < 90 ? h : 0;
        if (Math.abs(l) > 140) {
          u(d + l * 0.088, y);
          if (!__lgSlider.isBypassed() && !__lgSlider.isNoMagnetic()) {
            __lgSlider.vx += Math.max(-1400, Math.min(1400, l * 0.36));
          }
        }
        syncLiquidEffortThumb({ immediate: false });
        const o = modelNode("msResolvedIdPreview");
        if (o && typeof window.animateSubPanel === "function")
          window.animateSubPanel(o);
        if (typeof window.autoSaveModelSelection === "function")
          window.autoSaveModelSelection();
      } else if (!__lgSlider.isBypassed()) {
        wakeLiquidEffortThumb();
      }
    };
    window.addEventListener("pointermove", S, true);
    window.addEventListener("pointerup", p, true);
    window.addEventListener("pointercancel", p, true);
  });
})();
function startEffortDrag(a, i, r) {
  const c = 9.5;
  const w = 38;
  const g = a.getBoundingClientRect();
  const E = a.offsetWidth > 0 ? g.width / a.offsetWidth : 1;
  const M = a.offsetHeight > 0 ? g.height / a.offsetHeight : 1;
  const d = r.map((n) => ({
    el: n,
    id: n.dataset.effortId,
    left: n.offsetLeft,
    top: n.offsetTop,
    width: n.offsetWidth,
    height: n.offsetHeight
  }));
  if (typeof window !== "undefined")
    window.__lgEffortDragging = true;
  if (!__lgSlider.isBypassed()) {
    __lgSlider.pressed = true;
    __lgSlider.overRatio = 0;
    a.classList.add("is-pressing");
    wakeLiquidEffortThumb();
  }
  const y = (n, h) => {
    const _ = (n - g.left) / (E || 1);
    const u = (h - g.top) / (M || 1);
    let S = d[0].top;
    let p = Infinity;
    for (const e of d) {
      const s = e.top + e.height * 0.5;
      const b = Math.abs(u - s);
      if (b < p) {
        p = b;
        S = e.top;
      }
    }
    const t = d.filter((e) => Math.abs(e.top - S) <= 10);
    const l = t.length > 0 ? t : d;
    let o = l[0];
    let L = Infinity;
    let f = Infinity;
    let x = -Infinity;
    for (const e of l) {
      const s = e.left + e.width * 0.5;
      const b = Math.abs(_ - s);
      if (b < L) {
        L = b;
        o = e;
      }
      if (e.left < f)
        f = e.left;
      if (e.left + e.width > x)
        x = e.left + e.width;
    }
    const v = o.width;
    const Y = o.height;
    const m = _ - v * 0.5;
    const R = Math.max(f, x - v);
    let T = m;
    if (m < f) {
      const e = f - m;
      const s = -c * (1 - Math.exp(-e / w));
      T = f + s;
      __lgSlider.overRatio = s / c;
    } else if (m > R) {
      const e = m - R;
      const s = c * (1 - Math.exp(-e / w));
      T = R + s;
      __lgSlider.overRatio = s / c;
    } else {
      __lgSlider.overRatio = 0;
    }
    const I = o.top + Y * 0.5;
    const X = u - I;
    const P = X === 0 ? 0 : Math.sign(X) * 4.5 * (1 - Math.exp(-Math.abs(X) / 28));
    const q = o.top + P;
    __lgSlider.tx = T;
    __lgSlider.ty = q;
    __lgSlider.tw = v;
    __lgSlider.th = Y;
    if (__lgSlider.isBypassed()) {
      syncLiquidEffortThumb({ immediate: true });
    } else {
      wakeLiquidEffortThumb();
    }
    const D = o.id;
    if (D && D !== msSelectedEffort) {
      msSelectedEffort = D;
      for (const e of i) {
        const s = e === o.el;
        e.classList.toggle("is-selected", s);
        e.setAttribute("aria-checked", String(s));
      }
      syncResolvedModelInputs();
    }
  };
  return y;
}
renderModelStudioUI({ reason: "init" });
