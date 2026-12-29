class SidebarDragController {
  model;
  selectors;
  prefs;
  layout;
  constructor(e, n, i, t) {
    this.model = e;
    this.selectors = n;
    this.prefs = i;
    this.layout = t;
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
  siblingSprings = /* @__PURE__ */ new Map();
  siblingRafId = 0;
  siblingLastNow = 0;
  stopAllSiblingSprings = () => {
    const { siblingSprings: e } = this;
    const n = this;
    if (n.siblingRafId) {
      cancelAnimationFrame(n.siblingRafId);
      n.siblingRafId = 0;
    }
    e.forEach(function(i, t) {
      t.classList.remove("is-drag-shifting");
      t.style.transform = "";
      t.style.transition = "";
    });
    e.clear();
  };
  stepSiblingSprings = (e) => {
    const { logic: n } = this.model;
    const { prefersReducedMotion: i } = this.selectors;
    const { siblingSprings: t } = this;
    const s = this;
    const r = this.stepSiblingSprings;
    var d = s.siblingLastNow ? (e - s.siblingLastNow) / 1e3 : 0.016;
    s.siblingLastNow = e;
    var a = i();
    t.forEach(function(c, o) {
      if (!o || !o.isConnected) {
        t.delete(o);
        return;
      }
      if (a) {
        o.classList.remove("is-drag-shifting");
        o.style.transform = "";
        t.delete(o);
        return;
      }
      var v = n.stepSpring1D(c.y, c.vy, 0, d, 340, 29);
      c.y = v.value;
      c.vy = v.velocity;
      if (Math.abs(c.y) < 0.12 && Math.abs(c.vy) < 1.2) {
        o.classList.remove("is-drag-shifting");
        o.style.transform = "";
        t.delete(o);
      } else {
        o.style.transform = "translate3d(0," + c.y.toFixed(2) + "px,0)";
      }
    });
    if (t.size > 0) {
      s.siblingRafId = requestAnimationFrame(r);
    } else {
      s.siblingRafId = 0;
      s.siblingLastNow = 0;
    }
  };
  wakeSiblingSprings = () => {
    const { siblingSprings: e, stepSiblingSprings: n } = this;
    const i = this;
    if (i.siblingRafId || e.size === 0)
      return;
    i.siblingLastNow = performance.now();
    i.siblingRafId = requestAnimationFrame(n);
  };
  resetFloatingStyles = (e) => {
    if (!e)
      return;
    e.style.position = "";
    e.style.left = "";
    e.style.top = "";
    e.style.width = "";
    e.style.height = "";
    e.style.margin = "";
    e.style.zIndex = "";
    e.style.pointerEvents = "";
    e.style.transform = "";
    e.style.transition = "";
    e.style.willChange = "";
    e.style.removeProperty("--drag-offset-y");
    e.classList.remove("is-drag-holding", "is-dragging", "is-drag-settling", "is-drag-shifting");
  };
  clearDragVisuals = () => {
    const { sidebarEl: e, navEl: n } = this.model;
    const { stopAllSiblingSprings: i, resetFloatingStyles: t } = this;
    i();
    document.documentElement.removeAttribute("data-sidebar-dragging");
    e.classList.remove("is-reordering");
    n.querySelectorAll(".nav-drag-placeholder").forEach(function(s) {
      if (s.parentNode)
        s.parentNode.removeChild(s);
    });
    n.querySelectorAll(".nav-item").forEach(function(s) {
      t(s);
    });
  };
  triggerLandedPulse = (e) => {
    const { prefersReducedMotion: n } = this.selectors;
    if (!e || n())
      return;
    e.classList.remove("is-drag-landed");
    void e.offsetWidth;
    e.classList.add("is-drag-landed");
    setTimeout(function() {
      e.classList.remove("is-drag-landed");
    }, 260);
  };
  commitGroupOrder = (e, n) => {
    const { state: i } = this.model;
    const { getCapsuleId: t, getGroupCapsules: s } = this.selectors;
    const { persistState: r } = this.prefs;
    const { renderSidebar: d } = this.layout;
    var a = e.dataset.navModule;
    var c = s(e).map(t).filter(Boolean);
    i.orderByModule[a] = c;
    r();
    d();
    if (n && typeof showConsoleToast === "function") {
      showConsoleToast("已更新胶囊顺序");
    }
  };
  getDragSiblings = (e) => {
    const { isBaseHiddenCapsule: n, getGroupCapsules: i } = this.selectors;
    return i(e.groupEl).filter(function(t) {
      return t !== e.btn && !n(t) && !t.hidden;
    });
  };
  animateSiblingSpringFlip = (e, n) => {
    const { prefersReducedMotion: i } = this.selectors;
    const { siblingSprings: t, wakeSiblingSprings: s } = this;
    var r = i();
    var d = false;
    for (var a = 0; a < e.length; a++) {
      e[a].style.transition = "none";
      e[a].style.transform = "";
    }
    const c = /* @__PURE__ */ new Map();
    for (var o = 0; o < e.length; o++) {
      c.set(e[o], e[o].getBoundingClientRect().top);
    }
    for (var v = 0; v < e.length; v++) {
      var g = e[v];
      var l = n.get(g);
      var h = c.get(g);
      if (l === void 0 || h === void 0)
        continue;
      var y = l - h;
      if (!r && Math.abs(y) > 0.5) {
        var p = t.get(g);
        var u = p ? p.vy : 0;
        t.set(g, { y, vy: u });
        g.classList.add("is-drag-shifting");
        g.style.transform = "translate3d(0," + y.toFixed(2) + "px,0)";
        d = true;
      } else if (t.has(g)) {
        var f = t.get(g);
        g.style.transform = "translate3d(0," + f.y.toFixed(2) + "px,0)";
      }
    }
    if (d) {
      s();
    }
  };
  applyFloatingTransform = (e, n, i, t, s) => {
    e.style.transform = "translate3d(" + n.toFixed(2) + "px," + i.toFixed(2) + "px,0) rotate(" + s.toFixed(3) + "deg) scale(" + t.toFixed(4) + ")";
  };
  scrollNearEdge(e) {
    const { navEl: n } = this.model;
    const { AUTO_SCROLL_ZONE_PX: i, AUTO_SCROLL_MAX_STEP: t } = this;
    if (n.scrollHeight > n.clientHeight + 2) {
      var s = n.getBoundingClientRect();
      var r = 0;
      if (e.pointerY < s.top + i) {
        var d = Math.max(0, Math.min(1, (s.top + i - e.pointerY) / i));
        r = -Math.ceil(d * t);
      } else if (e.pointerY > s.bottom - i) {
        var a = Math.max(0, Math.min(1, (e.pointerY - (s.bottom - i)) / i));
        r = Math.ceil(a * t);
      }
      if (r !== 0) {
        n.scrollTop += r;
      }
    }
  }
  stepDragFrame = (e, n) => {
    const { logic: i, state: t, navEl: s } = this.model;
    const { prefersReducedMotion: r } = this.selectors;
    const { HYSTERESIS_PX: d, LIFT_SCALE_TARGET: a, RUBBER_X_MAX: c, TILT_MAX_DEG: o, getDragSiblings: v, animateSiblingSpringFlip: g, applyFloatingTransform: l } = this;
    const h = this.stepDragFrame;
    if (!e || t.drag !== e || !e.active)
      return;
    var y = typeof n === "number" ? n : performance.now();
    var p = e.lastFrameNow ? (y - e.lastFrameNow) / 1e3 : 0.016;
    e.lastFrameNow = y;
    var u = r();
    this.scrollNearEdge(e);
    var f = e.listEl.getBoundingClientRect();
    var m = s.getBoundingClientRect();
    var S = Math.max(m.top - 10, f.top - 14);
    var T = Math.min(m.bottom - e.itemHeight + 10, f.bottom - e.itemHeight + 14);
    if (T < S) {
      S = f.top - 10;
      T = Math.max(S, f.bottom - e.itemHeight + 10);
    }
    var b = e.pointerY - e.grabOffsetY;
    var M = Math.max(S, Math.min(T, b));
    var E = M - e.originTop;
    var _ = u ? 0 : i.computeRubberBandOffset(e.pointerX - e.startX, c);
    if (u) {
      e.springY = E;
      e.velY = 0;
      e.springX = 0;
      e.velX = 0;
      e.springScale = 1.015;
      e.velScale = 0;
      e.springTilt = 0;
      e.velTilt = 0;
    } else {
      var Y = i.stepSpring1D(e.springY, e.velY, E, p, 1080, 62);
      e.springY = Y.value;
      e.velY = Y.velocity;
      var L = i.stepSpring1D(e.springX, e.velX, _, p, 420, 32);
      e.springX = L.value;
      e.velX = L.velocity;
      var A = i.stepSpring1D(e.springScale, e.velScale, a, p, 460, 24);
      e.springScale = A.value;
      e.velScale = A.velocity;
      var I = i.computeDragTiltDeg(e.velY, o);
      var P = i.stepSpring1D(e.springTilt, e.velTilt, I, p, 240, 22);
      e.springTilt = P.value;
      e.velTilt = P.velocity;
    }
    e.currentDy = e.springY;
    l(e.btn, e.springX, e.springY, e.springScale, e.springTilt);
    var B = e.originTop + e.springY + e.itemHeight * 0.5;
    var F = v(e);
    var R = e.placeholder;
    var k = Array.from(e.listEl.children);
    var q = k.indexOf(R);
    var w = null;
    var D = false;
    for (var X = 0; X < F.length; X++) {
      var N = F[X];
      var z = k.indexOf(N);
      var H = N.getBoundingClientRect();
      var G = H.top + H.height * 0.5;
      if (z < q) {
        if (B < G - d) {
          w = N;
          D = true;
          break;
        }
      } else {
        if (B > G + d) {
          w = N.nextSibling;
          D = true;
        } else {
          break;
        }
      }
    }
    if (D) {
      var U = R.previousElementSibling;
      var V = R.nextElementSibling;
      var W = w !== R && w !== V && !(w === null && !V) || U && w === U;
      if (W) {
        const Z = /* @__PURE__ */ new Map();
        for (var O = 0; O < F.length; O++) {
          Z.set(F[O], F[O].getBoundingClientRect().top);
        }
        e.listEl.insertBefore(R, w);
        e.changed = true;
        g(F, Z);
      }
    }
    e.rafId = requestAnimationFrame(function(Z) {
      h(e, Z);
    });
  };
  activateDrag = (e) => {
    const { state: n, sidebarEl: i } = this.model;
    const { applyFloatingTransform: t, stepDragFrame: s } = this;
    if (!e || n.drag !== e || e.active)
      return;
    var r = e.btn;
    var d = e.listEl;
    if (typeof window.__lgCancelSpringFor === "function") {
      window.__lgCancelSpringFor(r);
    }
    r.classList.remove("is-drag-holding", "is-drag-landed");
    r.style.transition = "none";
    r.style.transform = "";
    var a = r.getBoundingClientRect();
    var c = window.getComputedStyle(r);
    var o = document.createElement("div");
    o.className = "nav-drag-placeholder";
    o.setAttribute("aria-hidden", "true");
    o.style.height = a.height.toFixed(2) + "px";
    o.style.marginTop = c.marginTop;
    o.style.marginBottom = c.marginBottom;
    d.insertBefore(o, r);
    e.placeholder = o;
    e.originLeft = a.left;
    e.originTop = a.top;
    e.itemHeight = a.height;
    e.grabOffsetY = e.pointerY - a.top;
    e.currentDy = 0;
    e.springX = 0;
    e.velX = 0;
    e.springY = 0;
    e.velY = 0;
    e.springScale = 1;
    e.velScale = 0.65;
    e.springTilt = 0;
    e.velTilt = 0;
    e.lastFrameNow = performance.now();
    e.active = true;
    document.documentElement.dataset.sidebarDragging = "1";
    i.classList.add("is-reordering");
    r.style.position = "fixed";
    r.style.left = a.left.toFixed(2) + "px";
    r.style.top = a.top.toFixed(2) + "px";
    r.style.width = a.width.toFixed(2) + "px";
    r.style.height = a.height.toFixed(2) + "px";
    r.style.margin = "0";
    r.style.zIndex = "9999";
    r.style.pointerEvents = "none";
    r.style.willChange = "transform";
    r.style.transition = "none";
    r.style.transform = "none";
    var v = r.getBoundingClientRect();
    var g = v.left - a.left;
    var l = v.top - a.top;
    if (Math.abs(g) > 0.25 || Math.abs(l) > 0.25) {
      r.style.left = (a.left - g).toFixed(2) + "px";
      r.style.top = (a.top - l).toFixed(2) + "px";
    }
    t(r, 0, 0, 1, 0);
    r.classList.add("is-dragging");
    try {
      r.setPointerCapture(e.pointerId);
    } catch (h) {
      globalThis.noteFallback?.("sidebar-nav:fallback:activateDrag.setPointerCapture");
    }
    if (navigator.vibrate) {
      try {
        navigator.vibrate(10);
      } catch (h) {
        globalThis.noteFallback?.("sidebar-nav:fallback:activateDrag.vibrate");
      }
    }
    e.rafId = requestAnimationFrame(function(h) {
      s(e, h);
    });
  };
  handlePointerDown = (e) => {
    const { LONG_PRESS_MS: n, state: i } = this.model;
    const { getCapsuleId: t, isBaseHiddenCapsule: s, getGroupListEl: r, getGroupCapsules: d } = this.selectors;
    const { activateDrag: a } = this;
    const c = this;
    if (e.button !== 0 && e.pointerType === "mouse")
      return;
    if (window.matchMedia && window.matchMedia("(max-width: 860px)").matches)
      return;
    if (typeof c.activeSettleCleanup === "function") {
      c.activeSettleCleanup();
      c.activeSettleCleanup = null;
    }
    var o = e.target?.closest ? e.target.closest("#mainNav .nav-item") : null;
    if (!o)
      return;
    var v = o.closest(".nav-module-group[data-nav-module]");
    const g = r(v);
    if (!v || !g)
      return;
    var l = d(v).filter(function(S) {
      return !s(S) && !S.hidden;
    });
    if (l.length < 2)
      return;
    var h = Boolean(e.target?.closest?.(".nav-drag-handle"));
    var y = e.clientX;
    var p = e.clientY;
    var u = e.pointerId;
    var f = d(v).map(t);
    var m = {
      btn: o,
      groupEl: v,
      listEl: g,
      modId: v.dataset.navModule,
      movedId: t(o),
      viaHandle: h,
      startX: y,
      startY: p,
      pointerX: y,
      pointerY: p,
      pointerId: u,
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
      initialOrder: f,
      timer: null
    };
    i.drag = m;
    if (h) {
      e.preventDefault();
      a(m);
      return;
    }
    m.timer = setTimeout(function() {
      a(m);
    }, n);
  };
  handlePointerMove = (e) => {
    const { MOVE_CANCEL_PX: n, state: i } = this.model;
    const t = i.drag;
    if (!t)
      return;
    t.pointerX = e.clientX;
    t.pointerY = e.clientY;
    if (!t.active) {
      var s = Math.hypot(e.clientX - t.startX, e.clientY - t.startY);
      if (s > n) {
        clearTimeout(t.timer ?? void 0);
        t.btn.classList.remove("is-drag-holding");
        i.drag = null;
      }
      return;
    }
    e.preventDefault();
  };
  finishDrag = (e) => {
    const { logic: n, state: i } = this.model;
    const { getCapsuleId: t, getGroupCapsules: s, prefersReducedMotion: r } = this.selectors;
    const { SETTLE_MAX_MS: d, clearDragVisuals: a, triggerLandedPulse: c, commitGroupOrder: o, applyFloatingTransform: v } = this;
    const g = this;
    const l = i.drag;
    if (!l)
      return;
    clearTimeout(l.timer ?? void 0);
    if (l.rafId) {
      cancelAnimationFrame(l.rafId);
      l.rafId = 0;
    }
    i.drag = null;
    var h = l.active;
    var y = l.changed;
    var p = l.groupEl;
    var u = l.listEl;
    var f = l.btn;
    const m = l.placeholder;
    var S = l.movedId;
    if (h && e && e.pointerId !== void 0) {
      try {
        f.releasePointerCapture(e.pointerId);
      } catch (w) {
        globalThis.noteFallback?.("sidebar-nav:cleanup:finishDrag.releasePointerCapture");
      }
    }
    if (!h) {
      a();
      return;
    }
    i.suppressNextClickUntil = Date.now() + 420;
    var T = false;
    var b = 0;
    var M = 0;
    var E = function() {
      if (T)
        return;
      T = true;
      if (b) {
        cancelAnimationFrame(b);
        b = 0;
      }
      if (M) {
        clearTimeout(M);
        M = 0;
      }
      g.activeSettleCleanup = null;
      if (m && m.parentNode === u) {
        u.insertBefore(f, m);
        u.removeChild(m);
      }
      a();
      var w = s(p).map(t);
      var D = y && w.join("|") !== l.initialOrder.join("|");
      if (D) {
        o(p, S);
        c(f);
      }
    };
    if (!m || !m.isConnected || r()) {
      E();
      return;
    }
    f.classList.remove("is-dragging");
    f.classList.add("is-drag-settling");
    f.style.transition = "box-shadow 180ms ease, background 180ms ease";
    var _ = l.springX;
    var Y = l.velX * 0.4;
    var L = l.springY;
    var A = Math.max(-900, Math.min(900, l.velY * 0.45));
    var I = l.springScale;
    var P = l.velScale * 0.35;
    var B = l.springTilt;
    var F = l.velTilt * 0.35;
    var R = performance.now();
    var k = R;
    var q = function(w) {
      if (T)
        return;
      if (!m.isConnected) {
        E();
        return;
      }
      var D = performance.now();
      var X = (D - k) / 1e3;
      k = D;
      var N = m.getBoundingClientRect().top - l.originTop;
      var z = n.stepSpring1D(_, Y, 0, X, 540, 38);
      _ = z.value;
      Y = z.velocity;
      var H = n.stepSpring1D(L, A, N, X, 580, 40);
      L = H.value;
      A = H.velocity;
      var G = n.stepSpring1D(I, P, 1, X, 520, 34);
      I = G.value;
      P = G.velocity;
      var U = n.stepSpring1D(B, F, 0, X, 480, 34);
      B = U.value;
      F = U.velocity;
      v(f, _, L, I, B);
      var V = D - R;
      var W = Math.abs(L - N) < 0.35 && Math.abs(A) < 4 && Math.abs(_) < 0.25;
      var O = Math.abs(I - 1) < 2e-3 && Math.abs(B) < 0.05;
      if (W && O || V >= d) {
        E();
        return;
      }
      b = requestAnimationFrame(q);
    };
    M = setTimeout(E, d + 35);
    b = requestAnimationFrame(q);
    g.activeSettleCleanup = E;
  };
}
function bindSidebarReordering(K, e, n, i) {
  const t = new SidebarDragController(K, e, n, i);
  const { logic: s, state: r, navEl: d } = K;
  const { getCapsuleId: a, isBaseHiddenCapsule: c, getGroupCapsules: o } = e;
  const { persistState: v } = n;
  const { renderSidebar: g } = i;
  const { handlePointerDown: l, handlePointerMove: h, finishDrag: y } = t;
  d.addEventListener("click", function(p) {
    var u = Boolean(p.target?.closest?.(".nav-drag-handle"));
    if (u || Date.now() < r.suppressNextClickUntil) {
      p.preventDefault();
      p.stopImmediatePropagation();
    }
  }, true);
  d.addEventListener("pointerdown", l);
  window.addEventListener("pointermove", h, { passive: false });
  window.addEventListener("pointerup", y);
  window.addEventListener("pointercancel", y);
  d.addEventListener("keydown", function(p) {
    if (!p.altKey || p.key !== "ArrowUp" && p.key !== "ArrowDown")
      return;
    var u = p.target?.closest ? p.target.closest("#mainNav .nav-item") : null;
    if (!u)
      return;
    var f = u.closest(".nav-module-group[data-nav-module]");
    if (!f)
      return;
    p.preventDefault();
    var m = f.dataset.navModule;
    var S = o(f);
    var T = S.filter(function(I) {
      return !c(I) && !I.hidden;
    });
    var b = T.indexOf(u);
    if (b < 0)
      return;
    var M = p.key === "ArrowUp" ? Math.max(0, b - 1) : Math.min(T.length - 1, b + 1);
    if (M === b)
      return;
    var E = S.map(a);
    var _ = a(u);
    var Y = a(T[M]);
    var L = E.indexOf(Y);
    var A = s.reorderItemInList(E, _, L);
    r.orderByModule[m] = A;
    v();
    g();
    u.focus();
  });
}
