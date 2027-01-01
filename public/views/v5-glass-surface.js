let configureGlassOptics;
{
  let L = function(a, i) {
    if (!i)
      return;
    var r = n(a);
    if (!r)
      return;
    r.setAttribute("href", i);
    r.setAttributeNS("http://www.w3.org/1999/xlink", "href", i);
  }, E = function(a, i) {
    if (z[a] === i)
      return;
    var r = _[a];
    if (!r || !r.isConnected) {
      r = n(a);
      if (r)
        _[a] = r;
    }
    if (r) {
      z[a] = i;
      r.setAttribute("scale", i);
    }
  }, C = function(a, i, r, d, o) {
    var s = Math.max(0, d);
    var P = Math.max(0, s * (1 - o));
    var D = Math.max(0, s * (1 + o));
    E(a, P.toFixed(3));
    E(i, s.toFixed(3));
    E(r, D.toFixed(3));
  }, T = function() {
    var a = ["regular", "clear", "prism"];
    for (var i = 0; i < a.length; i++) {
      var r = a[i];
      var d = OPTICS_PRESETS[r];
      if (Math.abs(e.frost - d.frost) <= 0.25 && Math.abs(e.rim - d.rim) <= 0.025 && Math.abs(e.vibrancy - d.vibrancy) <= 0.025 && Math.abs(e.cardOpacity - d.cardOpacity) <= 1) {
        return r;
      }
    }
    return "";
  }, f = function(a, i, r) {
    if (!a || N[i] === r)
      return false;
    N[i] = r;
    a.setProperty(i, r);
    return true;
  }, Y = function() {
    var a = document.documentElement;
    var i = a && a.style;
    if (!i)
      return;
    var r = T();
    if (r)
      l = r;
    var d = r || "custom";
    if (a.dataset && I !== d) {
      I = d;
      a.dataset.opticsPreset = d;
    }
    if (a.dataset && O !== l) {
      O = l;
      a.dataset.opticsBase = l;
    }
    var o = e.curvature.toFixed(2);
    var s = e.vibrancy.toFixed(2);
    var P = e.disp.toFixed(3);
    f(i, "--lg-curvature", o);
    f(i, "--lg-vibrancy", s);
    f(i, "--lg-disp", P);
    f(i, "--lg-disp-gain", (e.disp / 0.42).toFixed(3));
    f(i, "--lg-rim-gain", (e.rim / 0.82).toFixed(3));
    syncGlassOpacity(i, e, f);
    var D = o + "|" + P + "|" + String(e.svgScale);
    if (x !== D) {
      x = D;
      w();
    }
  }, W = function(a, i) {
    try {
      Y();
      var r = y();
      var d = T();
      var o = Number(a !== void 0 ? a : e.svgScale);
      if (!Number.isFinite(o))
        o = 22;
      var s = Math.max(0.55, Math.min(1.75, e.vibrancy / 1.35));
      var P = (2.05 * s).toFixed(2);
      var D = (1.92 * s).toFixed(2);
      var K = (1.68 * s).toFixed(2);
      var h = (1.72 * s).toFixed(2);
      var U = (1.72 * s).toFixed(2);
      var re = (1.75 * s).toFixed(2);
      var v = Math.round(192 * s) + "%";
      var g = d || l || "regular";
      if (g === "crystal")
        g = "prism";
      var b = Math.max(0, Math.min(16, Number.isFinite(Number(e.frost)) ? Number(e.frost) : g === "prism" ? 3 : g === "clear" ? 5 : 8));
      var F = Math.round(b);
      var A = Math.round(Math.max(2, b * 1.75));
      var te = Math.round(Math.max(1.5, b * 0.75) * 10) / 10;
      var ne = (1.96 * s).toFixed(2);
      var me = Math.round(Math.max(2, b));
      var pe = Math.round(Math.max(4, b * 1.6));
      var X = document.documentElement && document.documentElement.style;
      if (X) {
        f(X, "--lg-card-blur", F + "px");
        f(X, "--lg-bar-blur", A + "px");
        f(X, "--lg-sidebar-blur", Math.round(Math.max(2, b * 1.55) * 10) / 10 + "px");
        f(X, "--lg-dock-blur", te + "px");
        f(X, "--lg-bar-sat", Math.round(145 * s) + "%");
        f(X, "--lg-sidebar-sat", Math.round(168 * s) + "%");
        f(X, "--lg-dock-sat", Math.round(210 * s) + "%");
      }
      var fe = 0.72 + e.curvature * 0.28;
      var ue = o * fe;
      var de = g === "crystal" ? 1.64 : g === "prism" ? 1.46 : g === "clear" ? 1.3 : 1.14;
      var ge = Math.max(0, Math.min(0.68, e.disp * 0.78));
      var he = n("lgDispImgSnellDock");
      if (he) {
        if (!p || !p.snellDock || i) {
          M = e.curvature;
          if (!p)
            p = {};
          p.snellDock = B(160, 44, e.curvature);
          L("lgDispImgSnellDock", p.snellDock);
        }
        C("lgDispSnellDockR", "lgDispSnellDockG", "lgDispSnellDockB", ue * de / 360, 0);
      }
      if (V === null) {
        V = Boolean(window.CSS && CSS.supports && CSS.supports("backdrop-filter", "url(#lg-disp-capsule) blur(4px)"));
      }
      if (!r && !Z(i, ue, ge, de))
        return;
      if (r || V) {
        const le = document.documentElement && document.documentElement.style;
        if (le)
          syncGlassFilters(le, r, {
            baseScale: o,
            satThumb: P,
            satFallback: v,
            satSegDrop: D,
            capBlurPx: pe,
            satCap: K,
            pillBlurPx: me,
            satPill: h,
            barBlurPx: A,
            satBar: U,
            cardBlurPx: F,
            satCard: re,
            dockBlurPx: te,
            satDock: ne
          }, f);
      }
    } catch (le) {
      globalThis.noteFallback?.("liquid-glass:fallback:buildCapsuleDisplacementMap.syncRootOpticalCssVars");
    }
  }, Z = function(a, i, r, d) {
    var o = n("lgDispImg");
    var s = n("lgDispNode");
    if (!o || !s)
      return;
    if (!p || !p.thumb || a) {
      M = e.curvature;
      p = {
        thumb: H(64, 40, e.curvature),
        pill: Q(96, 48, 0.82, e.curvature),
        bar: k(128, 32, 0.94, 0.06, e.curvature),
        card: k(112, 72, 0.24, 0.08, e.curvature),
        snellDock: p && p.snellDock || k(160, 40, 0.96, 0.04, e.curvature)
      };
      L("lgDispImgThumb", p.thumb);
      L("lgDispImg", p.pill);
      L("lgDispImgBar", p.bar);
      L("lgDispImgCard", p.card);
      L("lgDispImgSnellDock", p.snellDock);
    }
    C("lgDispThumbR", "lgDispThumbG", "lgDispThumbB", i * 0.72 / 32, Math.min(0.72, r * 1.15));
    C("lgDispNodeR", "lgDispNode", "lgDispNodeB", i * 0.96 / 118, Math.min(0.72, r * 1.12));
    C("lgDispBarR", "lgDispBarG", "lgDispBarB", i * d / 560, 0);
    C("lgDispCardR", "lgDispCardG", "lgDispCardB", i * 0.92 * d / 420, 0);
    return true;
  }, J = function(a) {
    if (m) {
      clearTimeout(m);
      m = 0;
    }
    if (typeof api !== "function")
      return;
    var i = function() {
      m = 0;
      api("/api/ui-prefs", "POST", { optics: u.getOpticsSnapshot() }).catch((r) => {
        if (r?.name !== "AbortError")
          globalThis.noteFallback?.("v5-glass-surface:write:opticsPreferences");
      });
    };
    if (!a || a <= 0) {
      i();
    } else {
      m = setTimeout(i, a);
    }
  }, $ = function() {
    if (c)
      clearTimeout(c);
    c = setTimeout(function() {
      c = 0;
      if (Math.abs(M - e.curvature) > 5e-3) {
        W(e.svgScale, true);
      }
    }, 90);
  }, ee = function() {
    if (G) {
      clearTimeout(G);
      G = 0;
    }
    try {
      localStorage.setItem("agy-hakimi-optics", JSON.stringify(u.getOpticsSnapshot()));
    } catch (a) {
      globalThis.noteFallback?.("liquid-glass:fallback:flushOpticsLocalPersist.setItem");
    }
  }, ie = function(a) {
    if (G)
      clearTimeout(G);
    G = setTimeout(function() {
      G = 0;
      try {
        localStorage.setItem("agy-hakimi-optics", JSON.stringify(u.getOpticsSnapshot()));
      } catch (i) {
        globalThis.noteFallback?.("liquid-glass:fallback:scheduleOpticsLocalPersist.setItem");
      }
    }, a || 180);
  }, ae = function(a) {
    var i = a || {};
    if (i.interactiveInput) {
      W(e.svgScale, false);
      j(i.skipInput || null);
      if (i.debounceCurvMap)
        $();
      if (i.persistLocal !== false)
        ie(180);
      if (!i.skipRemote)
        J(220);
      if (!q) {
        q = requestAnimationFrame(function() {
          q = 0;
          if (typeof window.__lgWakeWebglOnce === "function")
            window.__lgWakeWebglOnce();
          else if (typeof window.__lgRenderNow === "function")
            window.__lgRenderNow();
        });
      }
      return;
    }
    if (q) {
      cancelAnimationFrame(q);
      q = 0;
    }
    if (i.persistLocal !== false) {
      ee();
    }
    W(e.svgScale, Boolean(i.rebuildMaps));
    if (i.debounceCurvMap)
      $();
    j(i.skipInput || null);
    if (typeof window.__lgRenderNow === "function")
      window.__lgRenderNow();
    if (!i.skipRemote) {
      J(i.immediateRemote ? 0 : 220);
    }
  }, se = function() {
    window.__lgOptics = {
      presets: OPTICS_PRESETS,
      get: u.getOpticsSnapshot,
      getActivePreset: T,
      apply: function(a, i) {
        u.assignNormalizedOptics(a);
        var r = Boolean(p && Math.abs(M - e.curvature) > 5e-3);
        ae({
          persistLocal: !i || i.persistLocal !== false,
          skipRemote: Boolean(i && i.skipRemote),
          immediateRemote: Boolean(i && i.immediateRemote),
          rebuildMaps: r
        });
      },
      applyPreset: function(a, i) {
        var r = String(a || "").toLowerCase();
        if (r === "crystal")
          r = "prism";
        var d = OPTICS_PRESETS[r];
        if (!d)
          return false;
        l = r;
        t = true;
        window.__lgOptics.apply(d, {
          persistLocal: !i || i.persistLocal !== false,
          skipRemote: Boolean(i && i.skipRemote),
          immediateRemote: !i || i.immediateRemote !== false
        });
        return true;
      },
      applyFromRemote: function(a) {
        if (t || !a || typeof a !== "object")
          return;
        var i = Number(a.refract);
        if (Number.isFinite(i)) {
          l = i < 1.33 ? "regular" : i < 1.58 ? "clear" : "prism";
        }
        window.__lgOptics.apply(a, { skipRemote: true, persistLocal: true });
      },
      reset: function(a) {
        l = "regular";
        u.assignNormalizedOptics(DEFAULT_OPTICS);
        ae({
          persistLocal: true,
          skipRemote: Boolean(a && a.skipRemote),
          immediateRemote: true,
          rebuildMaps: Boolean(p && Math.abs(M - e.curvature) > 5e-3)
        });
      }
    };
    initCcVerticalSliders();
    oe();
  }, oe = function() {
    var a = n("lgInOpacity");
    var i = n("lgInFrost");
    var r = n("lgInRim");
    var d = n("lgInVib");
    const o = n("lgTunerPresets");
    var s = n("lgValOpacity");
    var P = n("lgValFrost");
    var D = n("lgValRim");
    var K = n("lgValVib");
    var h = null;
    function U(v, g) {
      if (v && v.__lastOptTxt !== g) {
        v.__lastOptTxt = g;
        v.textContent = g;
      }
    }
    j = function(v) {
      if (a && a !== v)
        a.value = String(e.cardOpacity);
      if (i && i !== v)
        i.value = String(e.frost);
      if (r && r !== v)
        r.value = String(e.rim);
      if (d && d !== v)
        d.value = String(e.vibrancy);
      U(s, Math.round(e.cardOpacity) + "%");
      U(P, Math.round(e.frost * 10) / 10 + "px");
      U(D, e.rim.toFixed(2));
      U(K, e.vibrancy.toFixed(2));
      syncCcVSliderVisual(a);
      syncCcVSliderVisual(i);
      syncCcVSliderVisual(r);
      syncCcVSliderVisual(d);
      var g = T();
      var b = g || "custom";
      if (h !== b && o && o.children) {
        h = b;
        for (var F = 0; F < o.children.length; F++) {
          var A = o.children[F];
          if (!A || !A.dataset)
            continue;
          var te = A.dataset.opticsPreset || A.getAttribute && A.getAttribute("data-optics-preset") || "";
          if (!te)
            continue;
          var ne = te === b;
          if (A.classList)
            A.classList.toggle("is-active", ne);
          if (A.setAttribute)
            A.setAttribute("aria-pressed", ne ? "true" : "false");
        }
        if (o.__lgSeg && typeof o.__lgSeg.sync === "function") {
          o.__lgSeg.sync({ immediate: false });
        }
      }
    };
    j();
    if (o) {
      var re = function(v) {
        if (!v)
          return;
        var g = v.dataset && v.dataset.opticsPreset || v.getAttribute && v.getAttribute("data-optics-preset") || "";
        if (!g)
          return;
        if (g === "custom") {
          h = "custom";
          var b = o.querySelectorAll ? o.querySelectorAll(".lg-tuner-preset") : [];
          for (var F = 0; F < b.length; F++) {
            var A = b[F] === v;
            if (b[F].classList)
              b[F].classList.toggle("is-active", A);
            if (typeof b[F].setAttribute === "function")
              b[F].setAttribute("aria-pressed", A ? "true" : "false");
          }
          if (o.__lgSeg && typeof o.__lgSeg.sync === "function") {
            o.__lgSeg.sync({ immediate: false });
          }
          return;
        }
        window.__lgOptics.applyPreset(g, { immediateRemote: true });
      };
      o.addEventListener("click", function(v) {
        var g = v && v.target;
        const b = g && g.closest ? g.closest(".lg-tuner-preset") : g;
        re(b);
      });
      if (typeof window.mountLiquidSegmented === "function" && !o.__lgSeg) {
        window.mountLiquidSegmented(o, {
          itemSelector: ".lg-tuner-preset",
          activeClass: "is-active",
          onPick: re
        });
      }
    }
    ce(o, a, i, r, d);
  }, ce = function(a, i, r, d, o) {
    const s = n("customBgFitTabs");
    if (s && typeof window.mountLiquidSegmented === "function" && !s.__lgSeg) {
      window.mountLiquidSegmented(s, {
        itemSelector: ".bg-fit-tab",
        activeClass: "is-active",
        onPick: function(h) {
          if (h && typeof h.click === "function")
            h.click();
        }
      });
      s.addEventListener("click", function() {
        if (s.__lgSeg && typeof s.__lgSeg.sync === "function") {
          requestAnimationFrame(function() {
            s.__lgSeg.sync({ immediate: false });
          });
        }
      });
    }
    const P = n("bgSettingsPopover");
    if (P && typeof MutationObserver === "function") {
      new MutationObserver(function() {
        if (!P.hidden) {
          requestAnimationFrame(function() {
            if (a && a.__lgSeg && typeof a.__lgSeg.sync === "function") {
              a.__lgSeg.sync({ immediate: true });
            }
            if (s && s.__lgSeg && typeof s.__lgSeg.sync === "function") {
              s.__lgSeg.sync({ immediate: true });
            }
          });
        }
      }).observe(P, { attributes: true, attributeFilter: ["hidden"] });
    }
    function D(h, U) {
      if (!h)
        return;
      h.addEventListener("input", function() {
        t = true;
        U(this.value);
        ae({ interactiveInput: true, skipInput: this });
      });
      h.addEventListener("change", function() {
        ee();
      });
    }
    D(i, function(h) {
      u.assignNormalizedOptics({ cardOpacity: h });
    });
    D(r, function(h) {
      u.assignNormalizedOptics({ frost: h });
    });
    D(d, function(h) {
      var U = u.clampOptFloat(h, 0, 1.5, 2, 0.82);
      u.assignNormalizedOptics({ rim: U, disp: u.clampOptFloat(U * 0.48, 0, 0.85, 2, 0.32) });
    });
    D(o, function(h) {
      u.assignNormalizedOptics({ vibrancy: h });
    });
    var K = n("lgTunerReset");
    if (K)
      K.addEventListener("click", function() {
        t = true;
        window.__lgOptics.reset({ skipRemote: false });
      });
  };
  var setFeImageHref = L, setFeNodeScaleCached = E, setChromaticTripletScale = C, detectActiveOpticsPreset = T, setRootOpticVar = f, syncRootOpticalCssVars = Y, buildCapsuleDisplacementMap = W, refreshSdfMaps = Z, scheduleRemoteOpticsSync = J, scheduleCurvatureMapRebuild = $, flushOpticsLocalPersist = ee, scheduleOpticsLocalPersist = ie, persistAndRefreshOptics = ae, bindTuner = se, bindGlassInputs = oe, bindGlassPanel = ce;
  const n = (a) => document.getElementById(a);
  let e;
  let y;
  let w;
  let S = false;
  let t = false;
  let m = 0;
  let c = 0;
  let u;
  let p = null;
  let M = 1;
  let R = window.__lgOpticsMath || {};
  let H = R.generateSliderDropletMapUrl;
  let k = R.generateAnalyticalSdfMapUrl;
  let B = R.generateCapsuleSnellMapUrl;
  let _ = /* @__PURE__ */ Object.create(null);
  let z = /* @__PURE__ */ Object.create(null);
  let l = "regular";
  let O = null;
  let N = /* @__PURE__ */ Object.create(null);
  let I = null;
  let x = "";
  let V = null;
  let Q = window.__lgOpticsMath && window.__lgOpticsMath.generateSegmentedDropletMapUrl;
  let j = function() {
  };
  let q = 0;
  let G = 0;
  configureGlassOptics = function(a) {
    const { isLowPowerHardware: i } = a;
    y = a.isEmbeddedClientPanel;
    e = { ...DEFAULT_OPTICS };
    u = createGlassPreferences(e);
    try {
      var r = JSON.parse(localStorage.getItem("agy-hakimi-optics") || "null");
      if (r && typeof r === "object") {
        S = true;
        u.assignNormalizedOptics(r);
      }
    } catch (d) {
      globalThis.noteFallback?.("liquid-glass:lookup:initTrueLiquidGlassEngine.parse");
    }
    if (window.__hydratedUiOptics && typeof window.__hydratedUiOptics === "object") {
      S = true;
      u.assignNormalizedOptics(window.__hydratedUiOptics);
    }
    if (i && !S) {
      u.assignNormalizedOptics({ svgScale: 10, frost: 6, disp: 0.16 });
      e.mag = 0;
    }
    w = setupDropletLens(a, e);
    W(e.svgScale, false);
    return { opts: e, bindTuner: se };
  };
}
const NAV_CAPTURE_MARGIN = 18;
const NAV_WALLPAPER_SHADER = `
  precision mediump float;
  varying vec2 vUv;
  uniform sampler2D photo;
  uniform vec2 extent;
  uniform vec4 material; // dark theme, scrim, frost spread, curvature
  uniform vec2 finish;   // saturation and dispersion
  vec3 readAt(vec2 point) {
    return texture2D(photo, (point + ${NAV_CAPTURE_MARGIN}.0) / (extent + ${NAV_CAPTURE_MARGIN * 2}.0)).rgb;
  }
  void main() {
    vec2 p = vec2(vUv.x, 1.0-vUv.y) * extent;
    vec2 center = extent * .5;
    float radius = min(26.0, min(center.x,center.y));
    vec2 q = p - center;
    vec2 edge = q - clamp(q, radius-center, center-radius);
    float edgeLength = length(edge);
    float depth = max(0.0, radius-edgeLength);
    float bevel = max(0.,1.-depth/13.);
    float bend = bevel*bevel*(3.-2.*bevel);
    vec2 normal = edge/max(1.0,edgeLength);
    float travel = bevel*bevel*(.72+.28*bevel);
    vec2 sampleAt = p - normal*(travel*10.0*material.w);
    vec2 axis = vec2(material.z,0.0);
    vec3 haze = readAt(sampleAt-axis) + readAt(sampleAt+axis)
              + readAt(sampleAt-axis.yx) + readAt(sampleAt+axis.yx);
    vec3 sharp = readAt(sampleAt);
    if (bend > 0.0 && finish.y != 0.) {
      vec2 split = normal*(finish.y*bend);
      sharp.r = readAt(sampleAt-split).r;
      sharp.b = readAt(sampleAt+split).b;
    }
    vec3 color = mix(haze*.25, sharp, .27+.45*bend);
    vec3 tint = mix(vec3(.96,.98,1.),vec3(.035,.066,.14),material.x);
    color = mix(vec3(dot(color,vec3(.22,.70,.08))),color,finish.x);
    // Compress the brightest wallpaper detail behind light labels and
    // darken the rim slightly on white backgrounds, without GPU readback.
    float light = smoothstep(.60,.98,dot(color,vec3(.22,.70,.08)));
    color = mix(color,tint,min(1.,.43+.51*material.y+.14*material.x*light));
    float key = max(0.,dot(normal,vec2(-.48,-.877)));
    float lip = 1.-smoothstep(.0,1.55,depth);
    float shoulder = 1.-smoothstep(.0,4.8,depth);
    float gleam = lip*(.045+.12*key*key+.04*abs(normal.y))+.026*key*shoulder;
    color *= 1.-.055*(shoulder-lip)*(1.-.55*key);
    gl_FragColor = vec4(mix(color,vec3(1.),gleam*(1.-.42*light)),1.);
  }`;
function navCaptureDivisor(n, e) {
  if (!n || e < 6)
    return 2;
  return e >= 10 ? 4 : 3;
}
function createNavWallpaperPainter(n, e) {
  const y = window.__lgOpticsMath;
  const w = document.documentElement;
  const S = NAV_CAPTURE_MARGIN;
  const t = n.getContext("webgl", {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power"
  });
  const m = e.getContext("2d", { alpha: false });
  if (!t || !m)
    return null;
  const c = y.createProg(t, y.VS_FULL, NAV_WALLPAPER_SHADER);
  if (!c)
    return null;
  t.useProgram(c);
  t.bindBuffer(t.ARRAY_BUFFER, t.createBuffer());
  t.bufferData(t.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), t.STATIC_DRAW);
  t.enableVertexAttribArray(0);
  t.vertexAttribPointer(0, 2, t.FLOAT, false, 0, 0);
  t.bindTexture(t.TEXTURE_2D, t.createTexture());
  t.texParameteri(t.TEXTURE_2D, t.TEXTURE_MIN_FILTER, t.LINEAR);
  t.texParameteri(t.TEXTURE_2D, t.TEXTURE_MAG_FILTER, t.LINEAR);
  t.texParameteri(t.TEXTURE_2D, t.TEXTURE_WRAP_S, t.CLAMP_TO_EDGE);
  t.texParameteri(t.TEXTURE_2D, t.TEXTURE_WRAP_T, t.CLAMP_TO_EDGE);
  const u = t.getUniformLocation(c, "extent");
  const p = t.getUniformLocation(c, "material");
  const M = t.getUniformLocation(c, "finish");
  let R = "", H = "";
  const k = (_, z, E, C) => {
    const l = getComputedStyle(w);
    const O = (ee, ie) => parseFloat(l.getPropertyValue(ee) || String(ie));
    const T = w.dataset.theme === "dark";
    const N = O("--custom-bg-blur", 0);
    const I = z ? 0.75 : 1;
    const x = I / navCaptureDivisor(E, N);
    const V = Math.ceil((_.width + S * 2) * x);
    const f = Math.ceil((_.height + S * 2) * x);
    const Y = Math.round(_.width * I), Q = Math.round(_.height * I);
    if (n.width !== Y || n.height !== Q) {
      n.width = Y;
      n.height = Q;
      t.viewport(0, 0, Y, Q);
    }
    if (e.width !== V || e.height !== f || !R) {
      e.width = V;
      e.height = f;
      t.texImage2D(t.TEXTURE_2D, 0, t.RGBA, V, f, 0, t.RGBA, t.UNSIGNED_BYTE, null);
    }
    n.style.width = _.width + "px";
    n.style.height = _.height + "px";
    const W = O("--custom-bg-scrim-alpha", 0.28), Z = Math.min(1.4, O("--lg-curvature", 1));
    const j = Math.min(1.6, O("--lg-vibrancy", 1.2)), J = O("--lg-disp", 0.32) * 5;
    const $ = [_.width, _.height, T, W, Z, j, J].join("/");
    if (H !== $) {
      t.uniform2f(u, _.width, _.height);
      t.uniform4f(p, +T, W, 4.5, Z);
      t.uniform2f(M, j, J);
      H = $;
    }
    m.fillStyle = T ? "#0c142a" : "#f7faff";
    m.filter = N > 0 ? "blur(" + N * x + "px)" : "none";
    const q = [T, N, x, V, f, ...C].join("/");
    const G = R !== q;
    R = q;
    return G;
  };
  const B = (_, z) => {
    const E = m.filter;
    if (E !== "none")
      m.filter = "none";
    m.fillRect(0, 0, e.width, e.height);
    if (E !== "none")
      m.filter = E;
    m.drawImage(_, ...z, 0, 0, e.width, e.height);
    t.texSubImage2D(t.TEXTURE_2D, 0, 0, 0, t.RGBA, t.UNSIGNED_BYTE, e);
  };
  const L = () => {
    t.drawArrays(t.TRIANGLES, 0, 3);
    if (n.hidden)
      n.hidden = false;
  };
  return { layout: k, upload: B, draw: L };
}
function navWallpaperCrop(n, e) {
  const y = NAV_CAPTURE_MARGIN;
  const w = n.getBoundingClientRect();
  const S = n instanceof HTMLVideoElement ? n.videoWidth : n.naturalWidth;
  const t = n instanceof HTMLVideoElement ? n.videoHeight : n.naturalHeight;
  const m = getComputedStyle(n).objectFit;
  const c = (m === "contain" ? Math.min : Math.max)(w.width / S, w.height / t);
  if (!S || !t || !c)
    return null;
  return [
    (e.left - y - w.left - w.width / 2) / c + S / 2,
    (e.top - y - w.top - w.height / 2) / c + t / 2,
    (e.width + y * 2) / c,
    (e.height + y * 2) / c
  ];
}
function observeNavWallpaper(n, e, y, w, S) {
  const t = () => ["--custom-bg-blur", "--custom-bg-scrim-alpha", "--lg-disp", "--lg-vibrancy", "--lg-curvature"].map((c) => n.style.getPropertyValue(c)).join("/");
  let m = t();
  new MutationObserver(() => {
    if (n.dataset.hasCustomBg !== "1")
      return;
    const c = t();
    if (c !== m) {
      m = c;
      S();
    }
  }).observe(n, { attributes: true, attributeFilter: ["style"] });
  new MutationObserver(w).observe(e, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "hidden"]
  });
  new MutationObserver(y).observe(n, { attributes: true, attributeFilter: [
    "data-has-custom-bg",
    "data-theme",
    "data-theme-variant",
    "data-custom-bg-fit",
    "data-reduced-transparency",
    "data-lg-power-mode",
    "data-optics-preset",
    "class"
  ] });
  for (const c of ["load", "loadeddata", "playing", "pause", "seeked", "emptied", "resize"]) {
    e.addEventListener(c, w, true);
  }
  e.addEventListener("timeupdate", (c) => {
    if (c.target instanceof HTMLVideoElement && !("requestVideoFrameCallback" in c.target))
      w();
  }, true);
}
(function n() {
  const e = document.getElementById("mainNav");
  const y = document.getElementById("customBgLayer");
  const w = window.__lgOpticsMath;
  if (!e || !y || !w?.createProg || typeof ResizeObserver !== "function")
    return;
  const S = document.documentElement;
  const t = document.createElement("canvas");
  t.className = "nav-glass-base";
  t.setAttribute("aria-hidden", "true");
  t.hidden = true;
  const m = document.createElement("canvas");
  m.width = 0;
  function c() {
    const l = S.dataset;
    if (document.hidden || innerWidth < 861 || l.hasCustomBg !== "1" || l.themeVariant?.startsWith("google-") || l.reducedTransparency === "1" || S.classList.contains("lg-reduced-transparency") || !e?.isConnected)
      return null;
    if (y?.querySelector("#customBgWebFrame:not([hidden])"))
      return null;
    return y?.querySelector("#customBgVideo:not([hidden])") ?? y?.querySelector("#customBgImg:not([hidden])");
  }
  let u;
  let p = true;
  let M = 0, R = 0, H = -Infinity;
  let k = null;
  function B() {
    if (M)
      cancelAnimationFrame(M);
    if (R)
      k?.cancelVideoFrameCallback(R);
    M = R = 0;
    k = null;
  }
  function L() {
    t.style.transform = "translateY(" + (e?.scrollTop || 0) + "px)";
  }
  function _() {
    M = 0;
    const l = c();
    if (!l || !e || !e.clientWidth || !e.clientHeight) {
      t.hidden = true;
      return;
    }
    const O = e.getBoundingClientRect();
    const T = navWallpaperCrop(l, O);
    if (!T) {
      t.hidden = true;
      return;
    }
    const N = S.dataset.lgPowerMode === "low-power";
    if (u === void 0)
      u = createNavWallpaperPainter(t, m);
    if (!u)
      return;
    if (!t.isConnected)
      e.prepend(t);
    L();
    const I = u.layout(O, N, l instanceof HTMLVideoElement, T);
    function x(V, f = true) {
      if (!l || !T || !u)
        return;
      try {
        if (f) {
          u.upload(l, T);
          H = V;
        }
        p = false;
        u.draw();
      } catch {
        m.width = m.width;
        t.hidden = true;
        B();
        globalThis.noteFallback?.("liquid-glass:nav-wallpaper:unreadable");
      }
    }
    x(performance.now(), I || p || t.hidden);
    z(l, I, N, x);
  }
  function z(l, O, T, N) {
    if (t.hidden || !(l instanceof HTMLVideoElement) || l.paused)
      return;
    if (k === l && !O)
      return;
    B();
    k = l;
    const I = (x) => {
      if (k !== l || document.hidden || l.paused)
        return;
      if (x - H >= (T ? 65 : 32))
        N(x);
      if (k)
        R = l.requestVideoFrameCallback(I);
    };
    if (typeof l.requestVideoFrameCallback === "function")
      R = l.requestVideoFrameCallback(I);
  }
  function E() {
    B();
    if (!document.hidden)
      M = requestAnimationFrame(_);
  }
  function C() {
    p = true;
    E();
  }
  t.addEventListener("webglcontextlost", (l) => {
    l.preventDefault();
    B();
    t.hidden = true;
    u = null;
  });
  t.addEventListener("webglcontextrestored", () => {
    u = void 0;
    t.width = 0;
    E();
  });
  e.addEventListener("scroll", L, { passive: true });
  new ResizeObserver(E).observe(e);
  observeNavWallpaper(S, y, E, C, () => {
    if (!M && !document.hidden)
      M = requestAnimationFrame(_);
  });
  window.addEventListener("resize", E);
  window.addEventListener("pagehide", B);
  window.addEventListener("pageshow", C);
  document.addEventListener("visibilitychange", C);
  E();
})();
