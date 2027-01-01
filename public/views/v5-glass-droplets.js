function glassLensEnabled(n) {
  return !n.reducedMotion && !n.isGoogleDarkTheme() && !n.isReducedTransparencyActive();
}
function bindNavHover(n, s) {
  const f = document.getElementById("mainNav");
  if (!f || !s)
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
    const c = (a, p, v) => {
      const x = Math.max(-1, Math.min(1, p * 2 - 1)) * v;
      const b = Math.round(x * 8) / 8 + "px";
      if (l && l.style.getPropertyValue(a) !== b)
        l.style.setProperty(a, b);
    };
    c("--lg-hover-x", (u - d.left) / d.width, 1.5);
    c("--lg-hover-y", (M - d.top) / d.height, 1.25);
  }
  f.addEventListener("pointermove", (c) => {
    if (c.buttons || c.pointerType !== "mouse" || !s.matches || n.isMagneticDisabled() || !glassLensEnabled(n) || document.documentElement.classList.contains("spring-reduced-motion") || f.classList.contains("is-nav-live"))
      return o();
    const a = c.target instanceof Element && c.target.closest(".nav-item:not(:disabled)");
    if (!a)
      return o();
    if (l === a && document.documentElement.dataset.lgPowerMode === "low-power")
      return;
    if (l !== a) {
      o();
      l = a;
      d = a.getBoundingClientRect();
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
  n.reducedMotionMql?.addEventListener?.("change", o);
  new MutationObserver(o).observe(document.documentElement, {
    attributeFilter: ["class", "data-lg-power-mode", "data-no-magnetic", "data-reduced-transparency", "data-theme-variant"]
  });
}
function bindNavLight(n, s) {
  const f = document.getElementById("mainNav");
  if (!f || !s)
    return;
  const l = document.createElement("span");
  l.className = "nav-touch-light";
  let d;
  let e = 0, u = 0, M = -1;
  function o(a) {
    if (d !== a.pointerId)
      return;
    const p = Math.round(Math.max(0, Math.min(u, a.clientX - e)) / 2) * 2;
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
  f.addEventListener("pointerdown", (a) => {
    if (a.button || !a.isPrimary || !s.matches || !glassLensEnabled(n))
      return;
    const p = a.target instanceof Element && a.target.closest(".nav-item:not(:disabled)");
    const v = f.querySelector(".lg-nav-thumb");
    if (!p || !v)
      return;
    const x = p.getBoundingClientRect();
    e = x.left;
    u = x.width;
    d = a.pointerId;
    if (!l.isConnected)
      v.appendChild(l);
    o(a);
    l.classList.add("lit");
    if (document.documentElement.dataset.lgPowerMode !== "low-power") {
      window.addEventListener("pointermove", o, { passive: true });
    }
  }, { passive: true });
  const c = (a) => {
    if (a.pointerId === d)
      y();
  };
  window.addEventListener("pointerup", c, true);
  window.addEventListener("pointercancel", c, true);
  window.addEventListener("blur", y);
  document.addEventListener("visibilitychange", y);
}
function bindNavigationLens(n, s, f) {
  const l = window.matchMedia?.("(min-width: 861px)");
  bindNavHover(n, l);
  bindNavLight(n, l);
  const d = typeof CSS !== "undefined" && CSS.supports?.("backdrop-filter", "url(#lg-lens-thumb-filter)");
  let e;
  let u;
  let M = "";
  let o = 0;
  let y = 0;
  function c(a, p) {
    if (!e || !d || n.isEmbeddedClientPanel() || s.svgScale <= 0)
      return;
    const v = f(a, p, p / 2);
    if (!v)
      return;
    const x = [v.key, s.refract, s.disp].join("/");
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
    const A = Math.min(16, 6 + 4 * s.refract);
    const T = Math.min(5, s.disp * 9);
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
  window.__paintNavLens = (a, p, v, x, b, A, T) => {
    if (!l?.matches || !glassLensEnabled(n) || document.hidden || T <= 0 || x < 1 || b < 1) {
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
      a.appendChild(e);
    }
    if (e.hidden) {
      if (!n.isLowPowerHardware && s.svgScale > 0)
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
    const i = v + (b - t) / 2;
    e.style.transform = "translate3d(" + h.toFixed(2) + "px," + i.toFixed(2) + "px,0) scale(" + (r / o).toFixed(4) + "," + (t / y).toFixed(4) + ")";
    e.style.opacity = T.toFixed(3);
  };
}
let setupDropletLens;
{
  let o = function() {
    if (s.svgScale <= 0)
      return { r: 0, g: 0, b: 0, delta: 0 };
    var r = Math.max(0, s.disp / 0.32);
    var t = (10.6 + s.refract * 5) * (0.74 + s.curvature * 0.26);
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
  }, v = function(r, t, h, i, w = false) {
    var S = Math.max(16, Math.round(Number(r) || 96));
    var N = Math.max(14, Math.round(Number(t) || 32));
    var g = a(S, N, h);
    if (!g || !g.url)
      return "";
    var F = g.qw;
    var C = g.qh;
    if (i && typeof i === "object") {
      var m = i.trackFilter;
      if (!m) {
        var q = "lg-droplet-prism-track-" + ++M;
        m = p(q, F, C, g.url, w);
        if (!m)
          return "";
        m.mapKey = g.key;
        i.trackFilter = m;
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
    var i = Math.max(32, Math.round((Number(r) || 96) / 16) * 16);
    var w = Math.max(24, Math.round((Number(t) || 32) / 8) * 8);
    var S = Math.max(6, Math.min(Math.floor(Math.min(i, w) * 0.5), Math.round((Number(h) || 14) / 2) * 2));
    var N = i + "x" + w + "r" + S;
    var g = e.get(N);
    if (g)
      return g;
    if (e.size >= 40) {
      e.delete(e.keys().next().value);
    }
    var F = '<svg xmlns="http://www.w3.org/2000/svg" width="' + i + '" height="' + w + '" viewBox="0 0 ' + i + " " + w + '"><rect width="' + i + '" height="' + w + '" rx="' + S + '" ry="' + S + '" fill="#000"/></svg>';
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
    r.maskedItems.forEach(function(i) {
      if (!i)
        return;
      if (i.classList && i.classList.remove)
        i.classList.remove("is-lg-under-droplet");
      if (i.style && i.style.removeProperty) {
        i.style.removeProperty("--cut-x");
        i.style.removeProperty("--cut-y");
        i.style.removeProperty("--cut-w");
        i.style.removeProperty("--cut-h");
      }
    });
    r.maskedItems.clear();
  }, A = function(r, t) {
    if (!r || typeof document.createElement !== "function")
      return;
    var h = Boolean(t?.active && glassLensEnabled(n));
    var i = u.get(r);
    if (!h) {
      if (i) {
        i.wasActive = false;
        if (i.isLiveClass) {
          i.isLiveClass = false;
          if (i.lens && i.lens.classList)
            i.lens.classList.remove("is-live");
          if (r.classList && r.classList.remove)
            r.classList.remove("is-rim-lens-active");
        }
        b(i);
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
    if (!i) {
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
      i = {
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
      u.set(r, i);
    }
    if (i.lens.parentElement !== r && typeof r.appendChild === "function") {
      r.appendChild(i.lens);
    }
    if (!i.wasActive) {
      const I = t.items ?? [];
      var B = Number(r.offsetWidth) || w;
      var R = Number(r.offsetHeight) || S;
      var k = I[0] ? String(I[0].textContent || "").slice(0, 12) : "";
      var W = I.length > 1 ? String(I[I.length - 1].textContent || "").slice(0, 12) : "";
      var P = I.length + ":" + B + "x" + R + ":" + k + ":" + W;
      if (i.layoutSig !== P || !i.itemBoxes.length) {
        i.scene.style.width = B + "px";
        i.scene.style.height = R + "px";
        var V = measureAndRebuildDropletScene(i.scene, I, r);
        i.itemCount = V.count;
        i.itemBoxes = V.boxes;
        i.trackW = B;
        i.trackH = R;
        i.layoutSig = P;
      }
      i.wasActive = true;
    }
    if (i.itemCount <= 0) {
      i.isLiveClass = false;
      i.lens.classList.remove("is-live");
      b(i);
      return;
    }
    T(r, i, w, S, N, g, F, C, _, H, q, m, t.lift ?? 1);
  }, T = function(r, t, h, i, w, S, N, g, F, C, m, q, _) {
    var H = a(F, C, m);
    var L = H ? H.qw : Math.max(16, Math.round(h));
    var E = H ? H.qh : Math.max(14, Math.round(i));
    if (t.lastW !== L) {
      t.lens.style.width = L + "px";
      t.lastW = L;
    }
    if (t.lastH !== E) {
      t.lens.style.height = E + "px";
      t.lastH = E;
    }
    var D = m * L / Math.max(1, h);
    var B = m * E / Math.max(1, i);
    var R = Math.round(D * 5) + ":" + Math.round(B * 5);
    if (t.lastR !== R) {
      t.lens.style.borderRadius = D.toFixed(1) + "px / " + B.toFixed(1) + "px";
      t.lastR = R;
    }
    var k = v(L, E, m, t, r.id === "mainNav");
    if (k) {
      if (t.filterId !== k) {
        t.viewport.style.filter = "url(#" + k + ")";
        t.viewport.classList.remove("is-css-prism-fallback");
        t.filterId = k;
      }
    } else {
      if (t.filterId !== "css-fallback") {
        t.viewport.style.filter = "";
        t.viewport.classList.add("is-css-prism-fallback");
        t.filterId = "css-fallback";
      }
    }
    var W = w + h * 0.5;
    var P = S + i * 0.5;
    var V = h * N / L;
    var I = i * g / E;
    var J = W - L * 0.5;
    var Q = P - E * 0.5;
    var G = "translate3d(" + J.toFixed(2) + "px," + Q.toFixed(2) + "px,0) scale(" + V.toFixed(4) + "," + I.toFixed(4) + ")" + (Math.abs(q) >= 0.02 ? " skewX(" + q.toFixed(2) + "deg)" : "");
    if (t.lastLensTf !== G) {
      t.lastLensTf = G;
      t.lens.style.transform = G;
    }
    var z = 1 + 0.055 * Math.max(0, Math.min(1, _));
    var Y = z / V;
    var j = z / I;
    var Z = L * 0.5 - Y * W;
    var $ = E * 0.5 - j * P;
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
    var X = i * g;
    var ee = W - O * 0.5;
    var te = P - X * 0.5;
    var ie = m * Math.min(N, g);
    var K = x(O, X, ie);
    if (t.cutoutVar !== K && r.style && r.style.setProperty) {
      r.style.setProperty("--lg-cutout-svg", K);
      t.cutoutVar = K;
    }
    maskGlassItems(t, ee, te, O, X);
  };
  var computeDropletRimTripletScales = o, refreshDropletRimFilterScales = y, ensureDropletRimFilter = v, getDropletCutoutSvgVar = x, clearTrackCutouts = b, syncDropletTextLens = A, positionLens = T;
  let n;
  let s;
  const f = "http://www.w3.org/2000/svg";
  let l = /* @__PURE__ */ new Map();
  let d = /* @__PURE__ */ new Map();
  let e = /* @__PURE__ */ new Map();
  let u = /* @__PURE__ */ new WeakMap();
  let M = 0;
  let c = window.__lgOpticsMath && window.__lgOpticsMath.generateDropletSquircleRimMapUrl;
  let a;
  let p;
  setupDropletLens = function(r, t) {
    n = r;
    s = t;
    ({ ensureDropletRimMap: a, createDropletPrismFilterNode: p } = createDropletFilters({
      SVG_NS: f,
      opts: s,
      dropletRimMapCache: l,
      generateDropletSquircleRimMapUrl: c,
      computeDropletRimTripletScales: o
    }));
    bindNavigationLens(n, s, a);
    if (typeof setTimeout === "function" && glassLensEnabled(n) && !n.isLowPowerHardware) {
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
      var i = 0;
      var w = function() {
        try {
          if (document.hidden || !glassLensEnabled(n))
            return;
          var S = Math.min(h.length, i + 3);
          for (; i < S; i++) {
            var N = h[i];
            a(N[0], N[1], N[2]);
          }
          if (i < h.length) {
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
function cloneDropletVisualSubtree(n) {
  if (!n)
    return null;
  if (n.nodeType === 3) {
    return typeof document.createTextNode === "function" ? document.createTextNode(n.textContent || "") : null;
  }
  if (n.nodeType && n.nodeType !== 1)
    return null;
  const s = n;
  let f = String(s.tagName || "").toLowerCase();
  if (!f)
    return null;
  if (f === "svg" || s.namespaceURI === SVG_NS) {
    if (typeof n.cloneNode !== "function")
      return null;
    try {
      var l = n.cloneNode(true);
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
  if (s.classList && s.classList.contains && (s.classList.contains("ms-check-dot") || s.classList.contains("sidebar-drawer-dot")))
    return null;
  let d = f === "strong" || f === "small" || f === "em" || f === "b" || f === "div" ? f : "span";
  let e = document.createElement(d);
  if (s.classList && s.classList.contains) {
    for (var u = 0; u < SAFE_VISUAL_CHILD_CLASSES.length; u++) {
      var M = SAFE_VISUAL_CHILD_CLASSES[u];
      if (s.classList.contains(M))
        e.classList.add(M);
    }
  }
  let o = n.childNodes;
  if (o && o.length > 0) {
    for (var y = 0; y < o.length; y++) {
      var c = cloneDropletVisualSubtree(o[y]);
      if (c && e.appendChild)
        e.appendChild(c);
    }
  } else if (s.children && s.children.length > 0) {
    for (var a = 0; a < s.children.length; a++) {
      var p = cloneDropletVisualSubtree(s.children[a]);
      if (p && e.appendChild)
        e.appendChild(p);
    }
  } else if (n.textContent) {
    e.textContent = n.textContent;
  }
  return e;
}
function resolveOffsetWithinTrack(n, s) {
  let f = 0;
  let l = 0;
  let d = n;
  let e = 0;
  while (d && d !== s && e < 8) {
    f += Number(d.offsetLeft) || 0;
    l += Number(d.offsetTop) || 0;
    var u = d.offsetParent;
    if (!u || !s || typeof s.contains === "function" && u !== s && !s.contains(u)) {
      break;
    }
    d = u;
    e += 1;
  }
  return { x: f, y: l };
}
function measureAndRebuildDropletScene(n, s, f) {
  if (!n)
    return { count: 0, boxes: [] };
  if (typeof n.replaceChildren === "function")
    n.replaceChildren();
  else
    n.innerHTML = "";
  let l = [];
  for (var d = 0; d < s.length; d++) {
    var e = s[d];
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
    var a = document.createElement("span");
    a.className = "lg-droplet-item";
    if (e.classList && e.classList.contains) {
      if (e.classList.contains("nav-item"))
        a.classList.add("lg-di-nav");
      else if (e.classList.contains("nav-label"))
        a.classList.add("lg-di-nav-label");
      else if (e.classList.contains("ms-effort-pill"))
        a.classList.add("lg-di-effort");
      else if (e.classList.contains("sidebar-drawer-tab"))
        a.classList.add("lg-di-drawer");
      else if (e.classList.contains("sess-filter-tab") || e.classList.contains("v2-op-tab")) {
        a.classList.add("lg-di-seg");
        a.classList.add("lg-di-sess");
      } else if (e.dataset && e.dataset.obMode || typeof e.hasAttribute === "function" && e.hasAttribute("data-ob-mode")) {
        a.classList.add("lg-di-seg");
        a.classList.add("lg-di-ob");
      } else
        a.classList.add("lg-di-seg");
    }
    a.style.left = M + "px";
    a.style.top = o + "px";
    a.style.width = y + "px";
    a.style.height = c + "px";
    var p = e.childNodes;
    var v = false;
    if (p && p.length > 0) {
      for (var x = 0; x < p.length; x++) {
        var b = cloneDropletVisualSubtree(p[x]);
        if (b && a.appendChild) {
          a.appendChild(b);
          v = true;
        }
      }
    } else if (e.children && e.children.length > 0) {
      for (var A = 0; A < e.children.length; A++) {
        var T = cloneDropletVisualSubtree(e.children[A]);
        if (T && a.appendChild) {
          a.appendChild(T);
          v = true;
        }
      }
    }
    if (!v && e.textContent) {
      a.textContent = e.textContent;
    }
    n.appendChild(a);
  }
  return { count: l.length, boxes: l };
}
