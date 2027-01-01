(function f() {
  const i = modelNode("msEffortTrack");
  if (!i)
    return;
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (!__lgSlider.dragging && !__lgSlider.pressed)
        syncLiquidEffortThumb({ immediate: !__lgSlider.raf });
    }).observe(i);
  }
  i.addEventListener("pointerdown", (o) => {
    if (o.button !== 0 || o.isPrimary === false)
      return;
    const p = msSelectedEffort;
    const S = getEffortTrackPills(i, true);
    const c = S.filter((e) => !e.disabled);
    if (!c.length)
      return;
    const x = o.target.closest("button.ms-effort-pill");
    if (x && x.disabled)
      return;
    const T = o.clientX;
    const u = o.clientY;
    let m = o.clientX;
    let s = o.clientY;
    let b = performance.now();
    let w = 0;
    let g = false;
    const h = startEffortDrag(i, S, c);
    const y = (e) => e.pointerId === o.pointerId || e.pointerId == null && o.pointerType !== "touch";
    const M = (e) => {
      if (!y(e) || window.__catTouchCanceled?.(e))
        return;
      const d = performance.now();
      const l = Math.max(4e-3, (d - b) / 1e3);
      w = w * 0.45 + (e.clientX - m) / l * 0.55;
      m = e.clientX;
      s = e.clientY;
      b = d;
      if (!g && Math.hypot(e.clientX - T, e.clientY - u) > 4) {
        g = true;
        __lgSlider.dragging = true;
        i.classList.add("is-dragging");
      }
      if (g) {
        if (__lgSlider.isBypassed()) {
          __lgSlider.pendingDragFn = null;
          h(e.clientX, e.clientY);
        } else {
          const r = e.clientX;
          const a = e.clientY;
          __lgSlider.pendingDragFn = () => h(r, a);
          wakeLiquidEffortThumb();
        }
      }
    };
    const _ = (e) => {
      if (!y(e))
        return;
      window.removeEventListener("pointermove", M, true);
      window.removeEventListener("pointerup", _, true);
      window.removeEventListener("pointercancel", _, true);
      window.__lgEffortDragging = false;
      const d = e.type === "pointercancel" || window.__catTouchCanceled?.(e);
      const l = __lgSlider.pendingDragFn;
      __lgSlider.pendingDragFn = null;
      if (!d)
        l?.();
      __lgSlider.pressed = false;
      __lgSlider.overRatio = 0;
      i.classList.remove("is-pressing");
      if (g) {
        i.__suppressNextClick = true;
        setTimeout(() => {
          i.__suppressNextClick = false;
        }, 0);
        __lgSlider.dragging = false;
        i.classList.remove("is-dragging");
        if (d) {
          msSelectedEffort = p;
          syncResolvedModelInputs();
          renderModelStudioUI({ reason: "effort-cancel" });
          return;
        }
        const r = w * Math.max(0, 1 - (performance.now() - b) / 90) ** 2;
        if (Math.abs(r) > 140) {
          h(m + r * 0.088, s);
          if (!__lgSlider.isBypassed() && !__lgSlider.isNoMagnetic()) {
            __lgSlider.vx += Math.max(-1400, Math.min(1400, r * 0.36));
          }
        }
        syncLiquidEffortThumb({ immediate: false });
        const a = modelNode("msResolvedIdPreview");
        if (a && typeof window.animateSubPanel === "function")
          window.animateSubPanel(a);
        if (typeof window.autoSaveModelSelection === "function")
          window.autoSaveModelSelection();
      } else if (!__lgSlider.isBypassed()) {
        wakeLiquidEffortThumb();
      }
    };
    window.addEventListener("pointermove", M, true);
    window.addEventListener("pointerup", _, true);
    window.addEventListener("pointercancel", _, true);
  });
})();
function startEffortDrag(f, i, o) {
  const p = 9.5;
  const S = 38;
  const c = f.getBoundingClientRect();
  const x = f.offsetWidth > 0 ? c.width / f.offsetWidth : 1;
  const T = f.offsetHeight > 0 ? c.height / f.offsetHeight : 1;
  const u = o.map((s) => ({
    el: s,
    id: s.dataset.effortId,
    left: s.offsetLeft,
    top: s.offsetTop,
    width: s.offsetWidth,
    height: s.offsetHeight
  }));
  if (typeof window !== "undefined")
    window.__lgEffortDragging = true;
  if (!__lgSlider.isBypassed()) {
    __lgSlider.pressed = true;
    __lgSlider.overRatio = 0;
    f.classList.add("is-pressing");
    wakeLiquidEffortThumb();
  }
  const m = (s, b) => {
    const w = (s - c.left) / (x || 1);
    const g = (b - c.top) / (T || 1);
    let h = u[0].top;
    let y = Infinity;
    for (const t of u) {
      const n = t.top + t.height * 0.5;
      const L = Math.abs(g - n);
      if (L < y) {
        y = L;
        h = t.top;
      }
    }
    const M = u.filter((t) => Math.abs(t.top - h) <= 10);
    const _ = M.length > 0 ? M : u;
    let e = _[0];
    let d = Infinity;
    let l = Infinity;
    let r = -Infinity;
    for (const t of _) {
      const n = t.left + t.width * 0.5;
      const L = Math.abs(w - n);
      if (L < d) {
        d = L;
        e = t;
      }
      if (t.left < l)
        l = t.left;
      if (t.left + t.width > r)
        r = t.left + t.width;
    }
    const a = e.width;
    const D = e.height;
    const E = w - a * 0.5;
    const R = Math.max(l, r - a);
    let I = E;
    if (E < l) {
      const t = l - E;
      const n = -p * (1 - Math.exp(-t / S));
      I = l + n;
      __lgSlider.overRatio = n / p;
    } else if (E > R) {
      const t = E - R;
      const n = p * (1 - Math.exp(-t / S));
      I = R + n;
      __lgSlider.overRatio = n / p;
    } else {
      __lgSlider.overRatio = 0;
    }
    const P = e.top + D * 0.5;
    const X = g - P;
    const Y = X === 0 ? 0 : Math.sign(X) * 4.5 * (1 - Math.exp(-Math.abs(X) / 28));
    const C = e.top + Y;
    __lgSlider.tx = I;
    __lgSlider.ty = C;
    __lgSlider.tw = a;
    __lgSlider.th = D;
    if (__lgSlider.isBypassed()) {
      syncLiquidEffortThumb({ immediate: true });
    } else {
      wakeLiquidEffortThumb();
    }
    const v = e.id;
    if (v && v !== msSelectedEffort) {
      msSelectedEffort = v;
      for (const t of i) {
        const n = t === e.el;
        t.classList.toggle("is-selected", n);
        t.setAttribute("aria-checked", String(n));
      }
      syncResolvedModelInputs();
    }
  };
  return m;
}
renderModelStudioUI({ reason: "init" });
