function glassLensEnabled(n) {
  return !n.reducedMotion && !n.isGoogleDarkTheme() && !n.isReducedTransparencyActive();
}
function bindNavHover(n, r) {
  const f = document.getElementById("mainNav");
  if (!f || !r)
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
    const c = Math.max(-1, Math.min(1, (M - d.top) / d.height * 2 - 1));
    const a = 1 - c * c;
    const h = (p, x, b) => {
      const N = Math.max(-1, Math.min(1, x)) * b * a;
      const C = Math.round(N * 8) / 8 + "px";
      if (l && l.style.getPropertyValue(p) !== C)
        l.style.setProperty(p, C);
    };
    h("--lg-hover-x", (u - d.left) / d.width * 2 - 1, 1.5);
    h("--lg-hover-y", c, 3);
  }
  f.addEventListener("pointermove", (c) => {
    if (c.buttons || c.pointerType !== "mouse" || !r.matches || n.isMagneticDisabled() || !glassLensEnabled(n) || document.documentElement.classList.contains("spring-reduced-motion") || f.classList.contains("is-nav-live"))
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
function bindNavLight(n, r) {
  const f = document.getElementById("mainNav");
  if (!f || !r)
    return;
  const l = document.createElement("span");
  l.className = "nav-touch-light";
  let d;
  let e = 0, u = 0, M = -1;
  function o(a) {
    if (d !== a.pointerId)
      return;
    const h = Math.round(Math.max(0, Math.min(u, a.clientX - e)) / 2) * 2;
    if (M === h)
      return;
    M = h;
    l.style.transform = "translateX(" + h + "px)";
  }
  function y() {
    if (d === void 0)
      return;
    d = void 0;
    l.classList.remove("lit");
    window.removeEventListener("pointermove", o);
  }
  f.addEventListener("pointerdown", (a) => {
    if (a.button || !a.isPrimary || !r.matches || !glassLensEnabled(n))
      return;
    const h = a.target instanceof Element && a.target.closest(".nav-item:not(:disabled)");
    const p = f.querySelector(".lg-nav-thumb");
    if (!h || !p)
      return;
    const x = h.getBoundingClientRect();
    e = x.left;
    u = x.width;
    d = a.pointerId;
    if (!l.isConnected)
      p.appendChild(l);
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
function bindNavigationLens(n, r, f) {
  const l = window.matchMedia?.("(min-width: 861px)");
  bindNavHover(n, l);
  bindNavLight(n, l);
  const d = typeof CSS !== "undefined" && CSS.supports?.("backdrop-filter", "url(#lg-lens-thumb-filter)");
  let e;
  let u;
  let M = "";
  let o = 0;
  let y = 0;
  function c(a, h) {
    if (!e || !d || n.isEmbeddedClientPanel() || r.svgScale <= 0)
      return;
    const p = f(a, h, h / 2);
    if (!p)
      return;
    const x = [p.key, r.refract, r.disp].join("/");
    if (x === M)
      return;
    if (!u) {
      const s = document.getElementById("lg-lens-thumb-filter");
      if (!s?.parentElement)
        return;
      u = s.cloneNode(true);
      u.id = "lg-navigation-refraction";
      u.querySelectorAll("[id]").forEach((t) => t.removeAttribute("id"));
      u.setAttribute("primitiveUnits", "userSpaceOnUse");
      s.parentElement.appendChild(u);
    }
    const b = u.querySelector("feImage");
    if (!b)
      return;
    b.setAttribute("width", String(p.qw));
    b.setAttribute("height", String(p.qh));
    b.setAttribute("href", p.url);
    const N = Math.min(16, 6 + 4 * r.refract);
    const C = Math.min(5, r.disp * 9);
    u.querySelectorAll("feDisplacementMap").forEach((s, t) => {
      s.setAttribute("scale", String(N + C * (t - 1)));
    });
    M = x;
    o = p.qw;
    y = p.qh;
    e.style.width = o + "px";
    e.style.height = y + "px";
    e.style.backdropFilter = "url(#lg-navigation-refraction) saturate(115%)";
  }
  window.__paintNavLens = (a, h, p, x, b, N, C) => {
    if (!l?.matches || !glassLensEnabled(n) || document.hidden || C <= 0 || x < 1 || b < 1) {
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
      if (!n.isLowPowerHardware && r.svgScale > 0)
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
    const s = x * N;
    const t = b * N + 4 * C;
    const v = h + (x - s) / 2;
    const i = p + (b - t) / 2;
    e.style.transform = "translate3d(" + v.toFixed(2) + "px," + i.toFixed(2) + "px,0) scale(" + (s / o).toFixed(4) + "," + (t / y).toFixed(4) + ")";
    e.style.opacity = C.toFixed(3);
  };
}
let setupDropletLens;
{
  let o = function() {
    if (r.svgScale <= 0)
      return { r: 0, g: 0, b: 0, delta: 0 };
    var s = Math.max(0, r.disp / 0.32);
    var t = (10.6 + r.refract * 5) * (0.74 + r.curvature * 0.26);
    var v = Math.min(14.6, 6.1 * s);
    return {
      r: Math.max(0, t - v),
      g: Math.max(0, t),
      b: Math.max(0, t + v),
      delta: v
    };
  }, y = function() {
    var s = o();
    d.forEach(function(t) {
      if (t.elR)
        t.elR.setAttribute("scale", s.r.toFixed(2));
      if (t.elG)
        t.elG.setAttribute("scale", s.g.toFixed(2));
      if (t.elB)
        t.elB.setAttribute("scale", s.b.toFixed(2));
    });
  }, p = function(s, t, v, i, w = false) {
    var S = Math.max(16, Math.round(Number(s) || 96));
    var E = Math.max(14, Math.round(Number(t) || 32));
    var g = a(S, E, v);
    if (!g || !g.url)
      return "";
    var T = g.qw;
    var A = g.qh;
    if (i && typeof i === "object") {
      var m = i.trackFilter;
      if (!m) {
        var q = "lg-droplet-prism-track-" + ++M;
        m = h(q, T, A, g.url, w);
        if (!m)
          return "";
        m.mapKey = g.key;
        i.trackFilter = m;
        d.set(q, m);
      } else {
        if (m.pw !== T || m.ph !== A) {
          m.filterEl.setAttribute("width", String(T));
          m.filterEl.setAttribute("height", String(A));
          m.feImg.setAttribute("width", String(T));
          m.feImg.setAttribute("height", String(A));
          m.pw = T;
          m.ph = A;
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
    var L = h(H, T, A, g.url);
    if (!L)
      return "";
    L.mapKey = g.key;
    d.set(g.key, L);
    return H;
  }, x = function(s, t, v) {
    var i = Math.max(32, Math.round((Number(s) || 96) / 16) * 16);
    var w = Math.max(24, Math.round((Number(t) || 32) / 8) * 8);
    var S = Math.max(6, Math.min(Math.floor(Math.min(i, w) * 0.5), Math.round((Number(v) || 14) / 2) * 2));
    var E = i + "x" + w + "r" + S;
    var g = e.get(E);
    if (g)
      return g;
    if (e.size >= 40) {
      e.delete(e.keys().next().value);
    }
    var T = '<svg xmlns="http://www.w3.org/2000/svg" width="' + i + '" height="' + w + '" viewBox="0 0 ' + i + " " + w + '"><rect width="' + i + '" height="' + w + '" rx="' + S + '" ry="' + S + '" fill="#000"/></svg>';
    var A = 'url("data:image/svg+xml,' + encodeURIComponent(T) + '")';
    e.set(E, A);
    return A;
  }, b = function(s) {
    if (!s)
      return;
    if (s.itemBoxes && s.itemBoxes.length) {
      for (var t = 0; t < s.itemBoxes.length; t++) {
        var v = s.itemBoxes[t];
        v.cx = "";
        v.cy = "";
        v.cw = "";
        v.ch = "";
      }
    }
    if (!s.maskedItems || !s.maskedItems.size)
      return;
    s.maskedItems.forEach(function(i) {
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
    s.maskedItems.clear();
  }, N = function(s, t) {
    if (!s || typeof document.createElement !== "function")
      return;
    var v = Boolean(t?.active && glassLensEnabled(n));
    var i = u.get(s);
    if (!v) {
      if (i) {
        i.wasActive = false;
        if (i.isLiveClass) {
          i.isLiveClass = false;
          if (i.lens && i.lens.classList)
            i.lens.classList.remove("is-live");
          if (s.classList && s.classList.remove)
            s.classList.remove("is-rim-lens-active");
        }
        b(i);
      }
      return;
    }
    var w = Number(t.w) || 0;
    var S = Number(t.h) || 0;
    if (w < 16 || S < 14)
      return;
    var E = Number(t.x) || 0;
    var g = Number(t.y) || 0;
    var T = Math.max(0.6, Number(t.sx) || 1);
    var A = Math.max(0.6, Number(t.sy) || 1);
    var m = Number(t.skewDeg) || 0;
    var q = Math.max(6, Math.min(Math.min(w, S) * 0.5, Number(t.radiusPx) || 16));
    var _ = Number(t.filterW) || w;
    var H = Number(t.filterH) || S;
    if (!i) {
      var L = document.createElement("span");
      L.className = "lg-droplet-lens";
      if (L.setAttribute)
        L.setAttribute("aria-hidden", "true");
      var F = document.createElement("span");
      F.className = "lg-droplet-viewport";
      var D = document.createElement("span");
      D.className = "lg-droplet-scene";
      F.appendChild(D);
      L.appendChild(F);
      i = {
        lens: L,
        viewport: F,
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
      u.set(s, i);
    }
    if (i.lens.parentElement !== s && typeof s.appendChild === "function") {
      s.appendChild(i.lens);
    }
    if (!i.wasActive) {
      const I = t.items ?? [];
      var B = Number(s.offsetWidth) || w;
      var R = Number(s.offsetHeight) || S;
      var k = I[0] ? String(I[0].textContent || "").slice(0, 12) : "";
      var W = I.length > 1 ? String(I[I.length - 1].textContent || "").slice(0, 12) : "";
      var P = I.length + ":" + B + "x" + R + ":" + k + ":" + W;
      if (i.layoutSig !== P || !i.itemBoxes.length) {
        i.scene.style.width = B + "px";
        i.scene.style.height = R + "px";
        var V = measureAndRebuildDropletScene(i.scene, I, s);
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
    C(s, i, w, S, E, g, T, A, _, H, q, m, t.lift ?? 1);
  }, C = function(s, t, v, i, w, S, E, g, T, A, m, q, _) {
    var H = a(T, A, m);
    var L = H ? H.qw : Math.max(16, Math.round(v));
    var F = H ? H.qh : Math.max(14, Math.round(i));
    if (t.lastW !== L) {
      t.lens.style.width = L + "px";
      t.lastW = L;
    }
    if (t.lastH !== F) {
      t.lens.style.height = F + "px";
      t.lastH = F;
    }
    var D = m * L / Math.max(1, v);
    var B = m * F / Math.max(1, i);
    var R = Math.round(D * 5) + ":" + Math.round(B * 5);
    if (t.lastR !== R) {
      t.lens.style.borderRadius = D.toFixed(1) + "px / " + B.toFixed(1) + "px";
      t.lastR = R;
    }
    var k = p(L, F, m, t, s.id === "mainNav");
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
    var W = w + v * 0.5;
    var P = S + i * 0.5;
    var V = v * E / L;
    var I = i * g / F;
    var J = W - L * 0.5;
    var Q = P - F * 0.5;
    var G = "translate3d(" + J.toFixed(2) + "px," + Q.toFixed(2) + "px,0) scale(" + V.toFixed(4) + "," + I.toFixed(4) + ")" + (Math.abs(q) >= 0.02 ? " skewX(" + q.toFixed(2) + "deg)" : "");
    if (t.lastLensTf !== G) {
      t.lastLensTf = G;
      t.lens.style.transform = G;
    }
    var z = 1 + 0.055 * Math.max(0, Math.min(1, _));
    var Y = z / V;
    var j = z / I;
    var Z = L * 0.5 - Y * W;
    var $ = F * 0.5 - j * P;
    var U = (Math.abs(q) >= 0.02 ? "skewX(" + (-q).toFixed(2) + "deg) " : "") + "translate3d(" + Z.toFixed(2) + "px," + $.toFixed(2) + "px,0) scale(" + Y.toFixed(4) + "," + j.toFixed(4) + ")";
    if (t.lastSceneTf !== U) {
      t.lastSceneTf = U;
      t.scene.style.transform = U;
    }
    if (!t.isLiveClass) {
      t.isLiveClass = true;
      t.lens.classList.add("is-live");
      if (s.classList && s.classList.add)
        s.classList.add("is-rim-lens-active");
    }
    var O = v * E;
    var X = i * g;
    var ee = W - O * 0.5;
    var te = P - X * 0.5;
    var ie = m * Math.min(E, g);
    var K = x(O, X, ie);
    if (t.cutoutVar !== K && s.style && s.style.setProperty) {
      s.style.setProperty("--lg-cutout-svg", K);
      t.cutoutVar = K;
    }
    maskGlassItems(t, ee, te, O, X);
  };
  var computeDropletRimTripletScales = o, refreshDropletRimFilterScales = y, ensureDropletRimFilter = p, getDropletCutoutSvgVar = x, clearTrackCutouts = b, syncDropletTextLens = N, positionLens = C;
  let n;
  let r;
  const f = "http://www.w3.org/2000/svg";
  let l = /* @__PURE__ */ new Map();
  let d = /* @__PURE__ */ new Map();
  let e = /* @__PURE__ */ new Map();
  let u = /* @__PURE__ */ new WeakMap();
  let M = 0;
  let c = window.__lgOpticsMath && window.__lgOpticsMath.generateDropletSquircleRimMapUrl;
  let a;
  let h;
  setupDropletLens = function(s, t) {
    n = s;
    r = t;
    ({ ensureDropletRimMap: a, createDropletPrismFilterNode: h } = createDropletFilters({
      SVG_NS: f,
      opts: r,
      dropletRimMapCache: l,
      generateDropletSquircleRimMapUrl: c,
      computeDropletRimTripletScales: o
    }));
    bindNavigationLens(n, r, a);
    if (typeof setTimeout === "function" && glassLensEnabled(n) && !n.isLowPowerHardware) {
      var v = [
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
          var S = Math.min(v.length, i + 3);
          for (; i < S; i++) {
            var E = v[i];
            a(E[0], E[1], E[2]);
          }
          if (i < v.length) {
            setTimeout(w, 22);
          }
        } catch (g) {
          globalThis.noteFallback?.("liquid-glass:fallback:pumpPrewarmSlice.isGoogleDarkTheme");
        }
      };
      setTimeout(w, 120);
    }
    window.__lgSyncDropletLens = N;
    window.__lgDropletTextOptics = {
      sync: N,
      ensureFilter: p,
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
  const r = n;
  let f = String(r.tagName || "").toLowerCase();
  if (!f)
    return null;
  if (f === "svg" || r.namespaceURI === SVG_NS) {
    if (typeof n.cloneNode !== "function")
      return null;
    try {
      var l = n.cloneNode(true);
      if (l && typeof l.removeAttribute === "function")
        l.removeAttribute("id");
      if (l && typeof l.querySelectorAll === "function") {
        l.querySelectorAll("[id]").forEach(function(p) {
          p.removeAttribute("id");
        });
      }
      return l;
    } catch (p) {
      return null;
    }
  }
  if (r.classList && r.classList.contains && (r.classList.contains("ms-check-dot") || r.classList.contains("sidebar-drawer-dot")))
    return null;
  let d = f === "strong" || f === "small" || f === "em" || f === "b" || f === "div" ? f : "span";
  let e = document.createElement(d);
  if (r.classList && r.classList.contains) {
    for (var u = 0; u < SAFE_VISUAL_CHILD_CLASSES.length; u++) {
      var M = SAFE_VISUAL_CHILD_CLASSES[u];
      if (r.classList.contains(M))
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
  } else if (r.children && r.children.length > 0) {
    for (var a = 0; a < r.children.length; a++) {
      var h = cloneDropletVisualSubtree(r.children[a]);
      if (h && e.appendChild)
        e.appendChild(h);
    }
  } else if (n.textContent) {
    e.textContent = n.textContent;
  }
  return e;
}
function resolveOffsetWithinTrack(n, r) {
  let f = 0;
  let l = 0;
  let d = n;
  let e = 0;
  while (d && d !== r && e < 8) {
    f += Number(d.offsetLeft) || 0;
    l += Number(d.offsetTop) || 0;
    var u = d.offsetParent;
    if (!u || !r || typeof r.contains === "function" && u !== r && !r.contains(u)) {
      break;
    }
    d = u;
    e += 1;
  }
  return { x: f, y: l };
}
function measureAndRebuildDropletScene(n, r, f) {
  if (!n)
    return { count: 0, boxes: [] };
  if (typeof n.replaceChildren === "function")
    n.replaceChildren();
  else
    n.innerHTML = "";
  let l = [];
  for (var d = 0; d < r.length; d++) {
    var e = r[d];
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
    var h = e.childNodes;
    var p = false;
    if (h && h.length > 0) {
      for (var x = 0; x < h.length; x++) {
        var b = cloneDropletVisualSubtree(h[x]);
        if (b && a.appendChild) {
          a.appendChild(b);
          p = true;
        }
      }
    } else if (e.children && e.children.length > 0) {
      for (var N = 0; N < e.children.length; N++) {
        var C = cloneDropletVisualSubtree(e.children[N]);
        if (C && a.appendChild) {
          a.appendChild(C);
          p = true;
        }
      }
    }
    if (!p && e.textContent) {
      a.textContent = e.textContent;
    }
    n.appendChild(a);
  }
  return { count: l.length, boxes: l };
}
