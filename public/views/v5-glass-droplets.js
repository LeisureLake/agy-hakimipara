function glassLensEnabled(s) {
  return !s.reducedMotion && !s.isGoogleDarkTheme() && !s.isReducedTransparencyActive();
}
function bindNavHover(s, n) {
  const f = document.getElementById("mainNav");
  if (!f || !n)
    return;
  let l = null;
  let d;
  let e = 0, u = 0, M = 0;
  function o() {
    if (e)
      cancelAnimationFrame(e);
    e = 0;
    l?.style.removeProperty("--lg-hover-x");
    l?.style.removeProperty("--lg-hover-y");
    l = null;
  }
  function y() {
    e = 0;
    if (!l || !l.isConnected || !d.width || !d.height)
      return o();
    const c = (i, p, v) => {
      const x = Math.max(-1, Math.min(1, p * 2 - 1)) * v;
      const b = Math.round(x * 8) / 8 + "px";
      if (l && l.style.getPropertyValue(i) !== b)
        l.style.setProperty(i, b);
    };
    c("--lg-hover-x", (u - d.left) / d.width, 1.5);
    c("--lg-hover-y", (M - d.top) / d.height, 1.25);
  }
  f.addEventListener("pointermove", (c) => {
    if (c.buttons || c.pointerType !== "mouse" || !n.matches || s.isLowPowerHardware || document.documentElement.dataset.lgPowerMode === "low-power" || s.isMagneticDisabled() || !glassLensEnabled(s) || document.documentElement.classList.contains("spring-reduced-motion") || f.classList.contains("is-nav-live"))
      return o();
    const i = c.target instanceof Element && c.target.closest(".nav-item:not(:disabled)");
    if (!i)
      return o();
    if (l !== i) {
      o();
      l = i;
      d = i.getBoundingClientRect();
    }
    u = c.clientX;
    M = c.clientY;
    if (!e)
      e = requestAnimationFrame(y);
  }, { passive: true });
  f.addEventListener("pointerout", (c) => {
    if (l && (!(c.relatedTarget instanceof Node) || !l.contains(c.relatedTarget)))
      o();
  });
  f.addEventListener("pointerdown", o, { capture: true, passive: true });
  for (const c of ["pointercancel", "pointerleave", "scroll"]) {
    f.addEventListener(c, o, { passive: true });
  }
  window.addEventListener("blur", o);
  window.addEventListener("resize", o);
  document.addEventListener("visibilitychange", o);
  s.reducedMotionMql?.addEventListener?.("change", o);
  new MutationObserver(o).observe(document.documentElement, {
    attributeFilter: ["class", "data-lg-power-mode", "data-no-magnetic", "data-reduced-transparency", "data-theme-variant"]
  });
}
function bindNavLight(s, n) {
  const f = document.getElementById("mainNav");
  if (!f || !n)
    return;
  const l = document.createElement("span");
  l.className = "nav-touch-light";
  let d;
  let e = 0, u = 0, M = -1;
  function o(i) {
    if (d !== i.pointerId)
      return;
    const p = Math.round(Math.max(0, Math.min(u, i.clientX - e)) / 2) * 2;
    if (M === p)
      return;
    M = p;
    l.style.transform = "translateX(" + p + "px)";
  }
  function y() {
    if (d === void 0)
      return;
    d = void 0;
    l.classList.remove("lit");
    window.removeEventListener("pointermove", o);
  }
  f.addEventListener("pointerdown", (i) => {
    if (i.button || !i.isPrimary || !n.matches || !glassLensEnabled(s) || s.isLowPowerHardware || document.documentElement.dataset.lgPowerMode === "low-power")
      return;
    const p = i.target instanceof Element && i.target.closest(".nav-item:not(:disabled)");
    const v = f.querySelector(".lg-nav-thumb");
    if (!p || !v)
      return;
    const x = p.getBoundingClientRect();
    e = x.left;
    u = x.width;
    d = i.pointerId;
    if (!l.isConnected)
      v.appendChild(l);
    o(i);
    l.classList.add("lit");
    window.addEventListener("pointermove", o, { passive: true });
  }, { passive: true });
  const c = (i) => {
    if (i.pointerId === d)
      y();
  };
  window.addEventListener("pointerup", c, true);
  window.addEventListener("pointercancel", c, true);
  window.addEventListener("blur", y);
  document.addEventListener("visibilitychange", y);
}
function bindNavigationLens(s, n, f) {
  const l = window.matchMedia?.("(min-width: 861px)");
  bindNavHover(s, l);
  bindNavLight(s, l);
  const d = typeof CSS !== "undefined" && CSS.supports?.("backdrop-filter", "url(#lg-lens-thumb-filter)");
  let e;
  let u;
  let M = "";
  let o = 0;
  let y = 0;
  function c(i, p) {
    if (!e || !d || s.isEmbeddedClientPanel() || n.svgScale <= 0)
      return;
    const v = f(i, p, p / 2);
    if (!v)
      return;
    const x = [v.key, n.refract, n.disp].join("/");
    if (x === M)
      return;
    if (!u) {
      const r = document.getElementById("lg-lens-thumb-filter");
      if (!r?.parentElement)
        return;
      u = r.cloneNode(true);
      u.id = "lg-navigation-refraction";
      u.querySelectorAll("[id]").forEach((t) => t.removeAttribute("id"));
      u.setAttribute("primitiveUnits", "userSpaceOnUse");
      r.parentElement.appendChild(u);
    }
    const b = u.querySelector("feImage");
    if (!b)
      return;
    b.setAttribute("width", String(v.qw));
    b.setAttribute("height", String(v.qh));
    b.setAttribute("href", v.url);
    const A = Math.min(16, 6 + 4 * n.refract);
    const T = Math.min(5, n.disp * 9);
    u.querySelectorAll("feDisplacementMap").forEach((r, t) => {
      r.setAttribute("scale", String(A + T * (t - 1)));
    });
    M = x;
    o = v.qw;
    y = v.qh;
    e.style.width = o + "px";
    e.style.height = y + "px";
    e.style.backdropFilter = "url(#lg-navigation-refraction) saturate(115%)";
  }
  window.__paintNavLens = (i, p, v, x, b, A, T) => {
    if (!l?.matches || !glassLensEnabled(s) || document.hidden || T <= 0 || x < 1 || b < 1) {
      if (e && !e.hidden) {
        e.hidden = true;
        e.style.opacity = "0";
      }
      return;
    }
    if (!e) {
      e = document.createElement("span");
      e.className = "nav-glass-lens";
      e.setAttribute("aria-hidden", "true");
      e.hidden = true;
      i.appendChild(e);
    }
    if (e.hidden) {
      if (!s.isLowPowerHardware && n.svgScale > 0)
        c(x, b + 4);
      else {
        M = "";
        e.style.backdropFilter = "";
      }
      if (!o) {
        o = Math.round(x);
        y = Math.round(b);
        e.style.width = o + "px";
        e.style.height = y + "px";
      }
      e.hidden = false;
    }
    const r = x * A;
    const t = b * A + 4 * T;
    const h = p + (x - r) / 2;
    const a = v + (b - t) / 2;
    e.style.transform = "translate3d(" + h.toFixed(2) + "px," + a.toFixed(2) + "px,0) scale(" + (r / o).toFixed(4) + "," + (t / y).toFixed(4) + ")";
    e.style.opacity = T.toFixed(3);
  };
}
let setupDropletLens;
{
  let o = function() {
    if (n.svgScale <= 0)
      return { r: 0, g: 0, b: 0, delta: 0 };
    var r = Math.max(0, n.disp / 0.32);
    var t = (10.6 + n.refract * 5) * (0.74 + n.curvature * 0.26);
    var h = Math.min(14.6, 6.1 * r);
    return {
      r: Math.max(0, t - h),
      g: Math.max(0, t),
      b: Math.max(0, t + h),
      delta: h
    };
  }, y = function() {
    var r = o();
    d.forEach(function(t) {
      if (t.elR)
        t.elR.setAttribute("scale", r.r.toFixed(2));
      if (t.elG)
        t.elG.setAttribute("scale", r.g.toFixed(2));
      if (t.elB)
        t.elB.setAttribute("scale", r.b.toFixed(2));
    });
  }, v = function(r, t, h, a, w = false) {
    var S = Math.max(16, Math.round(Number(r) || 96));
    var N = Math.max(14, Math.round(Number(t) || 32));
    var g = i(S, N, h);
    if (!g || !g.url)
      return "";
    var F = g.qw;
    var C = g.qh;
    if (a && typeof a === "object") {
      var m = a.trackFilter;
      if (!m) {
        var q = "lg-droplet-prism-track-" + ++M;
        m = p(q, F, C, g.url, w);
        if (!m)
          return "";
        m.mapKey = g.key;
        a.trackFilter = m;
        d.set(q, m);
      } else {
        if (m.pw !== F || m.ph !== C) {
          m.filterEl.setAttribute("width", String(F));
          m.filterEl.setAttribute("height", String(C));
          m.feImg.setAttribute("width", String(F));
          m.feImg.setAttribute("height", String(C));
          m.pw = F;
          m.ph = C;
        }
        if (m.mapKey !== g.key) {
          m.feImg.setAttribute("href", g.url);
          if (typeof m.feImg.setAttributeNS === "function")
            m.feImg.setAttributeNS("http://www.w3.org/1999/xlink", "href", g.url);
          m.mapKey = g.key;
        }
      }
      return m.id;
    }
    var _ = d.get(g.key);
    if (_)
      return _.id;
    var H = "lg-droplet-prism-" + g.key;
    var L = p(H, F, C, g.url);
    if (!L)
      return "";
    L.mapKey = g.key;
    d.set(g.key, L);
    return H;
  }, x = function(r, t, h) {
    var a = Math.max(32, Math.round((Number(r) || 96) / 16) * 16);
    var w = Math.max(24, Math.round((Number(t) || 32) / 8) * 8);
    var S = Math.max(6, Math.min(Math.floor(Math.min(a, w) * 0.5), Math.round((Number(h) || 14) / 2) * 2));
    var N = a + "x" + w + "r" + S;
    var g = e.get(N);
    if (g)
      return g;
    if (e.size >= 40) {
      e.delete(e.keys().next().value);
    }
    var F = '<svg xmlns="http://www.w3.org/2000/svg" width="' + a + '" height="' + w + '" viewBox="0 0 ' + a + " " + w + '"><rect width="' + a + '" height="' + w + '" rx="' + S + '" ry="' + S + '" fill="#000"/></svg>';
    var C = 'url("data:image/svg+xml,' + encodeURIComponent(F) + '")';
    e.set(N, C);
    return C;
  }, b = function(r) {
    if (!r)
      return;
    if (r.itemBoxes && r.itemBoxes.length) {
      for (var t = 0; t < r.itemBoxes.length; t++) {
        var h = r.itemBoxes[t];
        h.cx = "";
        h.cy = "";
        h.cw = "";
        h.ch = "";
      }
    }
    if (!r.maskedItems || !r.maskedItems.size)
      return;
    r.maskedItems.forEach(function(a) {
      if (!a)
        return;
      if (a.classList && a.classList.remove)
        a.classList.remove("is-lg-under-droplet");
      if (a.style && a.style.removeProperty) {
        a.style.removeProperty("--cut-x");
        a.style.removeProperty("--cut-y");
        a.style.removeProperty("--cut-w");
        a.style.removeProperty("--cut-h");
      }
    });
    r.maskedItems.clear();
  }, A = function(r, t) {
    if (!r || typeof document.createElement !== "function")
      return;
    var h = Boolean(t?.active && glassLensEnabled(s));
    var a = u.get(r);
    if (!h) {
      if (a) {
        a.wasActive = false;
        if (a.isLiveClass) {
          a.isLiveClass = false;
          if (a.lens && a.lens.classList)
            a.lens.classList.remove("is-live");
          if (r.classList && r.classList.remove)
            r.classList.remove("is-rim-lens-active");
        }
        b(a);
      }
      return;
    }
    var w = Number(t.w) || 0;
    var S = Number(t.h) || 0;
    if (w < 16 || S < 14)
      return;
    var N = Number(t.x) || 0;
    var g = Number(t.y) || 0;
    var F = Math.max(0.6, Number(t.sx) || 1);
    var C = Math.max(0.6, Number(t.sy) || 1);
    var m = Number(t.skewDeg) || 0;
    var q = Math.max(6, Math.min(Math.min(w, S) * 0.5, Number(t.radiusPx) || 16));
    var _ = Number(t.filterW) || w;
    var H = Number(t.filterH) || S;
    if (!a) {
      var L = document.createElement("span");
      L.className = "lg-droplet-lens";
      if (L.setAttribute)
        L.setAttribute("aria-hidden", "true");
      var E = document.createElement("span");
      E.className = "lg-droplet-viewport";
      var D = document.createElement("span");
      D.className = "lg-droplet-scene";
      E.appendChild(D);
      L.appendChild(E);
      a = {
        lens: L,
        viewport: E,
        scene: D,
        filterId: "",
        cutoutVar: "",
        wasActive: false,
        layoutSig: "",
        trackW: 0,
        trackH: 0,
        lastW: -1,
        lastH: -1,
        lastR: "",
        lastLensTf: "",
        lastSceneTf: "",
        isLiveClass: false,
        itemCount: 0,
        itemBoxes: [],
        maskedItems: /* @__PURE__ */ new Set()
      };
      u.set(r, a);
    }
    if (a.lens.parentElement !== r && typeof r.appendChild === "function") {
      r.appendChild(a.lens);
    }
    if (!a.wasActive) {
      const I = t.items ?? [];
      var B = Number(r.offsetWidth) || w;
      var R = Number(r.offsetHeight) || S;
      var P = I[0] ? String(I[0].textContent || "").slice(0, 12) : "";
      var W = I.length > 1 ? String(I[I.length - 1].textContent || "").slice(0, 12) : "";
      var k = I.length + ":" + B + "x" + R + ":" + P + ":" + W;
      if (a.layoutSig !== k || !a.itemBoxes.length) {
        a.scene.style.width = B + "px";
        a.scene.style.height = R + "px";
        var V = measureAndRebuildDropletScene(a.scene, I, r);
        a.itemCount = V.count;
        a.itemBoxes = V.boxes;
        a.trackW = B;
        a.trackH = R;
        a.layoutSig = k;
      }
      a.wasActive = true;
    }
    if (a.itemCount <= 0) {
      a.isLiveClass = false;
      a.lens.classList.remove("is-live");
      b(a);
      return;
    }
    T(r, a, w, S, N, g, F, C, _, H, q, m, t.lift ?? 1);
  }, T = function(r, t, h, a, w, S, N, g, F, C, m, q, _) {
    var H = i(F, C, m);
    var L = H ? H.qw : Math.max(16, Math.round(h));
    var E = H ? H.qh : Math.max(14, Math.round(a));
    if (t.lastW !== L) {
      t.lens.style.width = L + "px";
      t.lastW = L;
    }
    if (t.lastH !== E) {
      t.lens.style.height = E + "px";
      t.lastH = E;
    }
    var D = m * L / Math.max(1, h);
    var B = m * E / Math.max(1, a);
    var R = Math.round(D * 5) + ":" + Math.round(B * 5);
    if (t.lastR !== R) {
      t.lens.style.borderRadius = D.toFixed(1) + "px / " + B.toFixed(1) + "px";
      t.lastR = R;
    }
    var P = v(L, E, m, t, r.id === "mainNav");
    if (P) {
      if (t.filterId !== P) {
        t.viewport.style.filter = "url(#" + P + ")";
        t.viewport.classList.remove("is-css-prism-fallback");
        t.filterId = P;
      }
    } else {
      if (t.filterId !== "css-fallback") {
        t.viewport.style.filter = "";
        t.viewport.classList.add("is-css-prism-fallback");
        t.filterId = "css-fallback";
      }
    }
    var W = w + h * 0.5;
    var k = S + a * 0.5;
    var V = h * N / L;
    var I = a * g / E;
    var J = W - L * 0.5;
    var Q = k - E * 0.5;
    var G = "translate3d(" + J.toFixed(2) + "px," + Q.toFixed(2) + "px,0) scale(" + V.toFixed(4) + "," + I.toFixed(4) + ")" + (Math.abs(q) >= 0.02 ? " skewX(" + q.toFixed(2) + "deg)" : "");
    if (t.lastLensTf !== G) {
      t.lastLensTf = G;
      t.lens.style.transform = G;
    }
    var z = 1 + 0.055 * Math.max(0, Math.min(1, _));
    var Y = z / V;
    var j = z / I;
    var Z = L * 0.5 - Y * W;
    var $ = E * 0.5 - j * k;
    var U = (Math.abs(q) >= 0.02 ? "skewX(" + (-q).toFixed(2) + "deg) " : "") + "translate3d(" + Z.toFixed(2) + "px," + $.toFixed(2) + "px,0) scale(" + Y.toFixed(4) + "," + j.toFixed(4) + ")";
    if (t.lastSceneTf !== U) {
      t.lastSceneTf = U;
      t.scene.style.transform = U;
    }
    if (!t.isLiveClass) {
      t.isLiveClass = true;
      t.lens.classList.add("is-live");
      if (r.classList && r.classList.add)
        r.classList.add("is-rim-lens-active");
    }
    var O = h * N;
    var X = a * g;
    var ee = W - O * 0.5;
    var te = k - X * 0.5;
    var ae = m * Math.min(N, g);
    var K = x(O, X, ae);
    if (t.cutoutVar !== K && r.style && r.style.setProperty) {
      r.style.setProperty("--lg-cutout-svg", K);
      t.cutoutVar = K;
    }
    maskGlassItems(t, ee, te, O, X);
  };
  var computeDropletRimTripletScales = o, refreshDropletRimFilterScales = y, ensureDropletRimFilter = v, getDropletCutoutSvgVar = x, clearTrackCutouts = b, syncDropletTextLens = A, positionLens = T;
  let s;
  let n;
  const f = "http://www.w3.org/2000/svg";
  let l = /* @__PURE__ */ new Map();
  let d = /* @__PURE__ */ new Map();
  let e = /* @__PURE__ */ new Map();
  let u = /* @__PURE__ */ new WeakMap();
  let M = 0;
  let c = window.__lgOpticsMath && window.__lgOpticsMath.generateDropletSquircleRimMapUrl;
  let i;
  let p;
  setupDropletLens = function(r, t) {
    s = r;
    n = t;
    ({ ensureDropletRimMap: i, createDropletPrismFilterNode: p } = createDropletFilters({
      SVG_NS: f,
      opts: n,
      dropletRimMapCache: l,
      generateDropletSquircleRimMapUrl: c,
      computeDropletRimTripletScales: o
    }));
    bindNavigationLens(s, n, i);
    if (typeof setTimeout === "function" && glassLensEnabled(s) && !s.isLowPowerHardware) {
      var h = [
        [96, 32, 16],
        [120, 32, 16],
        [144, 32, 16],
        [216, 32, 12],
        [216, 40, 20],
        [168, 32, 16],
        [192, 32, 16],
        [216, 32, 16],
        [240, 32, 16],
        [288, 32, 16],
        [336, 32, 16],
        [384, 32, 16],
        [480, 32, 16]
      ];
      var a = 0;
      var w = function() {
        try {
          if (document.hidden || !glassLensEnabled(s))
            return;
          var S = Math.min(h.length, a + 3);
          for (; a < S; a++) {
            var N = h[a];
            i(N[0], N[1], N[2]);
          }
          if (a < h.length) {
            setTimeout(w, 22);
          }
        } catch (g) {
          globalThis.noteFallback?.("liquid-glass:fallback:pumpPrewarmSlice.isGoogleDarkTheme");
        }
      };
      setTimeout(w, 120);
    }
    window.__lgSyncDropletLens = A;
    window.__lgDropletTextOptics = {
      sync: A,
      ensureFilter: v,
      computeScales: o,
      generateRimMapUrl: c,
      getTrackRecord: function(S) {
        return u.get(S) || null;
      }
    };
    return y;
  };
}
function cloneDropletVisualSubtree(s) {
  if (!s)
    return null;
  if (s.nodeType === 3) {
    return typeof document.createTextNode === "function" ? document.createTextNode(s.textContent || "") : null;
  }
  if (s.nodeType && s.nodeType !== 1)
    return null;
  const n = s;
  let f = String(n.tagName || "").toLowerCase();
  if (!f)
    return null;
  if (f === "svg" || n.namespaceURI === SVG_NS) {
    if (typeof s.cloneNode !== "function")
      return null;
    try {
      var l = s.cloneNode(true);
      if (l && typeof l.removeAttribute === "function")
        l.removeAttribute("id");
      if (l && typeof l.querySelectorAll === "function") {
        l.querySelectorAll("[id]").forEach(function(v) {
          v.removeAttribute("id");
        });
      }
      return l;
    } catch (v) {
      return null;
    }
  }
  if (n.classList && n.classList.contains && (n.classList.contains("ms-check-dot") || n.classList.contains("sidebar-drawer-dot")))
    return null;
  let d = f === "strong" || f === "small" || f === "em" || f === "b" || f === "div" ? f : "span";
  let e = document.createElement(d);
  if (n.classList && n.classList.contains) {
    for (var u = 0; u < SAFE_VISUAL_CHILD_CLASSES.length; u++) {
      var M = SAFE_VISUAL_CHILD_CLASSES[u];
      if (n.classList.contains(M))
        e.classList.add(M);
    }
  }
  let o = s.childNodes;
  if (o && o.length > 0) {
    for (var y = 0; y < o.length; y++) {
      var c = cloneDropletVisualSubtree(o[y]);
      if (c && e.appendChild)
        e.appendChild(c);
    }
  } else if (n.children && n.children.length > 0) {
    for (var i = 0; i < n.children.length; i++) {
      var p = cloneDropletVisualSubtree(n.children[i]);
      if (p && e.appendChild)
        e.appendChild(p);
    }
  } else if (s.textContent) {
    e.textContent = s.textContent;
  }
  return e;
}
function resolveOffsetWithinTrack(s, n) {
  let f = 0;
  let l = 0;
  let d = s;
  let e = 0;
  while (d && d !== n && e < 8) {
    f += Number(d.offsetLeft) || 0;
    l += Number(d.offsetTop) || 0;
    var u = d.offsetParent;
    if (!u || !n || typeof n.contains === "function" && u !== n && !n.contains(u)) {
      break;
    }
    d = u;
    e += 1;
  }
  return { x: f, y: l };
}
function measureAndRebuildDropletScene(s, n, f) {
  if (!s)
    return { count: 0, boxes: [] };
  if (typeof s.replaceChildren === "function")
    s.replaceChildren();
  else
    s.innerHTML = "";
  let l = [];
  for (var d = 0; d < n.length; d++) {
    var e = n[d];
    if (!e || e.hidden || e.style && e.style.display === "none" || e.classList && e.classList.contains("nav-item") && e.closest && e.closest(".nav-module-group.is-collapsed"))
      continue;
    var u = resolveOffsetWithinTrack(e, f);
    var M = u.x;
    var o = u.y;
    var y = Number(e.offsetWidth) || 0;
    var c = Number(e.offsetHeight) || 0;
    if (y <= 0 || c <= 0)
      continue;
    l.push({ el: e, x: M, y: o, w: y, h: c, cx: "", cy: "", cw: "", ch: "" });
    var i = document.createElement("span");
    i.className = "lg-droplet-item";
    if (e.classList && e.classList.contains) {
      if (e.classList.contains("nav-item"))
        i.classList.add("lg-di-nav");
      else if (e.classList.contains("nav-label"))
        i.classList.add("lg-di-nav-label");
      else if (e.classList.contains("ms-effort-pill"))
        i.classList.add("lg-di-effort");
      else if (e.classList.contains("sidebar-drawer-tab"))
        i.classList.add("lg-di-drawer");
      else if (e.classList.contains("sess-filter-tab") || e.classList.contains("v2-op-tab")) {
        i.classList.add("lg-di-seg");
        i.classList.add("lg-di-sess");
      } else if (e.dataset && e.dataset.obMode || typeof e.hasAttribute === "function" && e.hasAttribute("data-ob-mode")) {
        i.classList.add("lg-di-seg");
        i.classList.add("lg-di-ob");
      } else
        i.classList.add("lg-di-seg");
    }
    i.style.left = M + "px";
    i.style.top = o + "px";
    i.style.width = y + "px";
    i.style.height = c + "px";
    var p = e.childNodes;
    var v = false;
    if (p && p.length > 0) {
      for (var x = 0; x < p.length; x++) {
        var b = cloneDropletVisualSubtree(p[x]);
        if (b && i.appendChild) {
          i.appendChild(b);
          v = true;
        }
      }
    } else if (e.children && e.children.length > 0) {
      for (var A = 0; A < e.children.length; A++) {
        var T = cloneDropletVisualSubtree(e.children[A]);
        if (T && i.appendChild) {
          i.appendChild(T);
          v = true;
        }
      }
    }
    if (!v && e.textContent) {
      i.textContent = e.textContent;
    }
    s.appendChild(i);
  }
  return { count: l.length, boxes: l };
}
