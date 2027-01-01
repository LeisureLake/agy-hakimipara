let configureGlassOptics;
{
  let T = function(a, i) {
    if (!i)
      return;
    var r = n(a);
    if (!r)
      return;
    r.setAttribute("href", i);
    r.setAttributeNS("http://www.w3.org/1999/xlink", "href", i);
  }, D = function(a, i) {
    if (W[a] === i)
      return;
    var r = _[a];
    if (!r || !r.isConnected) {
      r = n(a);
      if (r)
        _[a] = r;
    }
    if (r) {
      W[a] = i;
      r.setAttribute("scale", i);
    }
  }, P = function(a, i, r, d, o) {
    var s = Math.max(0, d);
    var N = Math.max(0, s * (1 - o));
    var x = Math.max(0, s * (1 + o));
    D(a, N.toFixed(3));
    D(i, s.toFixed(3));
    D(r, x.toFixed(3));
  }, l = function() {
    var a = ["regular", "clear", "prism"];
    for (var i = 0; i < a.length; i++) {
      var r = a[i];
      var d = OPTICS_PRESETS[r];
      if (Math.abs(e.frost - d.frost) <= 0.25 && Math.abs(e.rim - d.rim) <= 0.025 && Math.abs(e.vibrancy - d.vibrancy) <= 0.025 && Math.abs(e.cardOpacity - d.cardOpacity) <= 1) {
        return r;
      }
    }
    return "";
  }, m = function(a, i, r) {
    if (!a || L[i] === r)
      return false;
    L[i] = r;
    a.setProperty(i, r);
    return true;
  }, X = function() {
    var a = document.documentElement;
    var i = a && a.style;
    if (!i)
      return;
    var r = l();
    if (r)
      E = r;
    var d = r || "custom";
    if (a.dataset && O !== d) {
      O = d;
      a.dataset.opticsPreset = d;
    }
    if (a.dataset && k !== E) {
      k = E;
      a.dataset.opticsBase = E;
    }
    var o = e.curvature.toFixed(2);
    var s = e.vibrancy.toFixed(2);
    var N = e.disp.toFixed(3);
    m(i, "--lg-curvature", o);
    m(i, "--lg-vibrancy", s);
    m(i, "--lg-disp", N);
    m(i, "--lg-disp-gain", (e.disp / 0.42).toFixed(3));
    m(i, "--lg-rim-gain", (e.rim / 0.82).toFixed(3));
    syncGlassOpacity(i, e, m);
    var x = o + "|" + N + "|" + String(e.svgScale);
    if (C !== x) {
      C = x;
      w();
    }
  }, H = function(a, i) {
    try {
      X();
      var r = y();
      var d = l();
      var o = Number(a !== void 0 ? a : e.svgScale);
      if (!Number.isFinite(o))
        o = 22;
      var s = Math.max(0.55, Math.min(1.75, e.vibrancy / 1.35));
      var N = (2.05 * s).toFixed(2);
      var x = (1.92 * s).toFixed(2);
      var Q = (1.68 * s).toFixed(2);
      var h = (1.72 * s).toFixed(2);
      var U = (1.72 * s).toFixed(2);
      var re = (1.75 * s).toFixed(2);
      var v = Math.round(192 * s) + "%";
      var g = d || E || "regular";
      if (g === "crystal")
        g = "prism";
      var b = Math.max(0, Math.min(16, Number.isFinite(Number(e.frost)) ? Number(e.frost) : g === "prism" ? 3 : g === "clear" ? 5 : 8));
      var R = Math.round(b);
      var M = Math.round(Math.max(2, b * 1.75));
      var te = Math.round(Math.max(1.5, b * 0.75) * 10) / 10;
      var ne = (1.96 * s).toFixed(2);
      var me = Math.round(Math.max(2, b));
      var pe = Math.round(Math.max(4, b * 1.6));
      var j = document.documentElement && document.documentElement.style;
      if (j) {
        m(j, "--lg-card-blur", R + "px");
        m(j, "--lg-bar-blur", M + "px");
        m(j, "--lg-sidebar-blur", Math.round(Math.max(2, b * 1.55) * 10) / 10 + "px");
        m(j, "--lg-dock-blur", te + "px");
        m(j, "--lg-bar-sat", Math.round(145 * s) + "%");
        m(j, "--lg-sidebar-sat", Math.round(168 * s) + "%");
        m(j, "--lg-dock-sat", Math.round(210 * s) + "%");
      }
      var fe = 0.72 + e.curvature * 0.28;
      var ue = o * fe;
      var de = g === "crystal" ? 1.64 : g === "prism" ? 1.46 : g === "clear" ? 1.3 : 1.14;
      var ge = Math.max(0, Math.min(0.68, e.disp * 0.78));
      var he = n("lgDispImgSnellDock");
      if (he) {
        if (!f || !f.snellDock || i) {
          I = e.curvature;
          if (!f)
            f = {};
          f.snellDock = B(160, 44, e.curvature);
          T("lgDispImgSnellDock", f.snellDock);
        }
        P("lgDispSnellDockR", "lgDispSnellDockG", "lgDispSnellDockB", ue * de / 360, 0);
      }
      if (F === null) {
        F = Boolean(window.CSS && CSS.supports && CSS.supports("backdrop-filter", "url(#lg-disp-capsule) blur(4px)"));
      }
      if (!r && !Z(i, ue, ge, de))
        return;
      if (r || F) {
        const le = document.documentElement && document.documentElement.style;
        if (le)
          syncGlassFilters(le, r, {
            baseScale: o,
            satThumb: N,
            satFallback: v,
            satSegDrop: x,
            capBlurPx: pe,
            satCap: Q,
            pillBlurPx: me,
            satPill: h,
            barBlurPx: M,
            satBar: U,
            cardBlurPx: R,
            satCard: re,
            dockBlurPx: te,
            satDock: ne
          }, m);
      }
    } catch (le) {
      globalThis.noteFallback?.("liquid-glass:fallback:buildCapsuleDisplacementMap.syncRootOpticalCssVars");
    }
  }, Z = function(a, i, r, d) {
    var o = n("lgDispImg");
    var s = n("lgDispNode");
    if (!o || !s)
      return;
    if (!f || !f.thumb || a) {
      I = e.curvature;
      f = {
        thumb: V(64, 40, e.curvature),
        pill: Y(96, 48, 0.82, e.curvature),
        bar: z(128, 32, 0.94, 0.06, e.curvature),
        card: z(112, 72, 0.24, 0.08, e.curvature),
        snellDock: f && f.snellDock || z(160, 40, 0.96, 0.04, e.curvature)
      };
      T("lgDispImgThumb", f.thumb);
      T("lgDispImg", f.pill);
      T("lgDispImgBar", f.bar);
      T("lgDispImgCard", f.card);
      T("lgDispImgSnellDock", f.snellDock);
    }
    P("lgDispThumbR", "lgDispThumbG", "lgDispThumbB", i * 0.72 / 32, Math.min(0.72, r * 1.15));
    P("lgDispNodeR", "lgDispNode", "lgDispNodeB", i * 0.96 / 118, Math.min(0.72, r * 1.12));
    P("lgDispBarR", "lgDispBarG", "lgDispBarB", i * d / 560, 0);
    P("lgDispCardR", "lgDispCardG", "lgDispCardB", i * 0.92 * d / 420, 0);
    return true;
  }, $ = function(a) {
    if (p) {
      clearTimeout(p);
      p = 0;
    }
    if (typeof api !== "function")
      return;
    var i = function() {
      p = 0;
      api("/api/ui-prefs", "POST", { optics: u.getOpticsSnapshot() }).catch((r) => {
        if (r?.name !== "AbortError")
          globalThis.noteFallback?.("v5-glass-surface:write:opticsPreferences");
      });
    };
    if (!a || a <= 0) {
      i();
    } else {
      p = setTimeout(i, a);
    }
  }, K = function() {
    if (c)
      clearTimeout(c);
    c = setTimeout(function() {
      c = 0;
      if (Math.abs(I - e.curvature) > 5e-3) {
        H(e.svgScale, true);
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
      H(e.svgScale, false);
      J(i.skipInput || null);
      if (i.debounceCurvMap)
        K();
      if (i.persistLocal !== false)
        ie(180);
      if (!i.skipRemote)
        $(220);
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
    H(e.svgScale, Boolean(i.rebuildMaps));
    if (i.debounceCurvMap)
      K();
    J(i.skipInput || null);
    if (typeof window.__lgRenderNow === "function")
      window.__lgRenderNow();
    if (!i.skipRemote) {
      $(i.immediateRemote ? 0 : 220);
    }
  }, se = function() {
    window.__lgOptics = {
      presets: OPTICS_PRESETS,
      get: u.getOpticsSnapshot,
      getActivePreset: l,
      apply: function(a, i) {
        u.assignNormalizedOptics(a);
        var r = Boolean(f && Math.abs(I - e.curvature) > 5e-3);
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
        E = r;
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
          E = i < 1.33 ? "regular" : i < 1.58 ? "clear" : "prism";
        }
        window.__lgOptics.apply(a, { skipRemote: true, persistLocal: true });
      },
      reset: function(a) {
        E = "regular";
        u.assignNormalizedOptics(DEFAULT_OPTICS);
        ae({
          persistLocal: true,
          skipRemote: Boolean(a && a.skipRemote),
          immediateRemote: true,
          rebuildMaps: Boolean(f && Math.abs(I - e.curvature) > 5e-3)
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
    var N = n("lgValFrost");
    var x = n("lgValRim");
    var Q = n("lgValVib");
    var h = null;
    function U(v, g) {
      if (v && v.__lastOptTxt !== g) {
        v.__lastOptTxt = g;
        v.textContent = g;
      }
    }
    J = function(v) {
      if (a && a !== v)
        a.value = String(e.cardOpacity);
      if (i && i !== v)
        i.value = String(e.frost);
      if (r && r !== v)
        r.value = String(e.rim);
      if (d && d !== v)
        d.value = String(e.vibrancy);
      U(s, Math.round(e.cardOpacity) + "%");
      U(N, Math.round(e.frost * 10) / 10 + "px");
      U(x, e.rim.toFixed(2));
      U(Q, e.vibrancy.toFixed(2));
      syncCcVSliderVisual(a);
      syncCcVSliderVisual(i);
      syncCcVSliderVisual(r);
      syncCcVSliderVisual(d);
      var g = l();
      var b = g || "custom";
      if (h !== b && o && o.children) {
        h = b;
        for (var R = 0; R < o.children.length; R++) {
          var M = o.children[R];
          if (!M || !M.dataset)
            continue;
          var te = M.dataset.opticsPreset || M.getAttribute && M.getAttribute("data-optics-preset") || "";
          if (!te)
            continue;
          var ne = te === b;
          if (M.classList)
            M.classList.toggle("is-active", ne);
          if (M.setAttribute)
            M.setAttribute("aria-pressed", ne ? "true" : "false");
        }
        if (o.__lgSeg && typeof o.__lgSeg.sync === "function") {
          o.__lgSeg.sync({ immediate: false });
        }
      }
    };
    J();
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
          for (var R = 0; R < b.length; R++) {
            var M = b[R] === v;
            if (b[R].classList)
              b[R].classList.toggle("is-active", M);
            if (typeof b[R].setAttribute === "function")
              b[R].setAttribute("aria-pressed", M ? "true" : "false");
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
    const N = n("bgSettingsPopover");
    if (N && typeof MutationObserver === "function") {
      new MutationObserver(function() {
        if (!N.hidden) {
          requestAnimationFrame(function() {
            if (a && a.__lgSeg && typeof a.__lgSeg.sync === "function") {
              a.__lgSeg.sync({ immediate: true });
            }
            if (s && s.__lgSeg && typeof s.__lgSeg.sync === "function") {
              s.__lgSeg.sync({ immediate: true });
            }
          });
        }
      }).observe(N, { attributes: true, attributeFilter: ["hidden"] });
    }
    function x(h, U) {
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
    x(i, function(h) {
      u.assignNormalizedOptics({ cardOpacity: h });
    });
    x(r, function(h) {
      u.assignNormalizedOptics({ frost: h });
    });
    x(d, function(h) {
      var U = u.clampOptFloat(h, 0, 1.5, 2, 0.82);
      u.assignNormalizedOptics({ rim: U, disp: u.clampOptFloat(U * 0.48, 0, 0.85, 2, 0.32) });
    });
    x(o, function(h) {
      u.assignNormalizedOptics({ vibrancy: h });
    });
    var Q = n("lgTunerReset");
    if (Q)
      Q.addEventListener("click", function() {
        t = true;
        window.__lgOptics.reset({ skipRemote: false });
      });
  };
  var setFeImageHref = T, setFeNodeScaleCached = D, setChromaticTripletScale = P, detectActiveOpticsPreset = l, setRootOpticVar = m, syncRootOpticalCssVars = X, buildCapsuleDisplacementMap = H, refreshSdfMaps = Z, scheduleRemoteOpticsSync = $, scheduleCurvatureMapRebuild = K, flushOpticsLocalPersist = ee, scheduleOpticsLocalPersist = ie, persistAndRefreshOptics = ae, bindTuner = se, bindGlassInputs = oe, bindGlassPanel = ce;
  const n = (a) => document.getElementById(a);
  let e;
  let y;
  let w;
  let S = false;
  let t = false;
  let p = 0;
  let c = 0;
  let u;
  let f = null;
  let I = 1;
  let A = window.__lgOpticsMath || {};
  let V = A.generateSliderDropletMapUrl;
  let z = A.generateAnalyticalSdfMapUrl;
  let B = A.generateCapsuleSnellMapUrl;
  let _ = /* @__PURE__ */ Object.create(null);
  let W = /* @__PURE__ */ Object.create(null);
  let E = "regular";
  let k = null;
  let L = /* @__PURE__ */ Object.create(null);
  let O = null;
  let C = "";
  let F = null;
  let Y = window.__lgOpticsMath && window.__lgOpticsMath.generateSegmentedDropletMapUrl;
  let J = function() {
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
    H(e.svgScale, false);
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
  const p = e.getContext("2d", { alpha: false });
  if (!t || !p)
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
  const f = t.getUniformLocation(c, "material");
  const I = t.getUniformLocation(c, "finish");
  let A = "", V = "";
  const z = (_, W, D, P) => {
    const E = getComputedStyle(w);
    const k = (ee, ie) => parseFloat(E.getPropertyValue(ee) || String(ie));
    const l = w.dataset.theme === "dark";
    const L = k("--custom-bg-blur", 0);
    const O = W ? 0.75 : 1;
    const C = O / navCaptureDivisor(D, L);
    const F = Math.ceil((_.width + S * 2) * C);
    const m = Math.ceil((_.height + S * 2) * C);
    const X = Math.round(_.width * O), Y = Math.round(_.height * O);
    if (n.width !== X || n.height !== Y) {
      n.width = X;
      n.height = Y;
      t.viewport(0, 0, X, Y);
    }
    if (e.width !== F || e.height !== m || !A) {
      e.width = F;
      e.height = m;
      t.texImage2D(t.TEXTURE_2D, 0, t.RGBA, F, m, 0, t.RGBA, t.UNSIGNED_BYTE, null);
    }
    n.style.width = _.width + "px";
    n.style.height = _.height + "px";
    const H = k("--custom-bg-scrim-alpha", 0.28), Z = Math.min(1.4, k("--lg-curvature", 1));
    const J = Math.min(1.6, k("--lg-vibrancy", 1.2)), $ = k("--lg-disp", 0.32) * 5;
    const K = [_.width, _.height, l, H, Z, J, $].join("/");
    if (V !== K) {
      t.uniform2f(u, _.width, _.height);
      t.uniform4f(f, +l, H, 4.5, Z);
      t.uniform2f(I, J, $);
      V = K;
    }
    p.fillStyle = l ? "#0c142a" : "#f7faff";
    p.filter = L > 0 ? "blur(" + L * C + "px)" : "none";
    const q = [l, L, C, F, m, ...P].join("/");
    const G = A !== q;
    A = q;
    return G;
  };
  const B = (_, W) => {
    const D = p.filter;
    if (D !== "none")
      p.filter = "none";
    p.fillRect(0, 0, e.width, e.height);
    if (D !== "none")
      p.filter = D;
    p.drawImage(_, ...W, 0, 0, e.width, e.height);
    t.texSubImage2D(t.TEXTURE_2D, 0, 0, 0, t.RGBA, t.UNSIGNED_BYTE, e);
  };
  const T = () => {
    t.drawArrays(t.TRIANGLES, 0, 3);
    if (n.hidden)
      n.hidden = false;
  };
  return { layout: z, upload: B, draw: T };
}
function navWallpaperCrop(n, e) {
  const y = NAV_CAPTURE_MARGIN;
  const w = n.getBoundingClientRect();
  const S = n instanceof HTMLVideoElement ? n.videoWidth : n.naturalWidth;
  const t = n instanceof HTMLVideoElement ? n.videoHeight : n.naturalHeight;
  const p = getComputedStyle(n).objectFit;
  const c = (p === "contain" ? Math.min : Math.max)(w.width / S, w.height / t);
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
  let p = t();
  new MutationObserver(() => {
    if (n.dataset.hasCustomBg !== "1")
      return;
    const c = t();
    if (c !== p) {
      p = c;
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
  const p = document.createElement("canvas");
  p.width = 0;
  function c() {
    const l = S.dataset;
    if (document.hidden || innerWidth < 861 || l.hasCustomBg !== "1" || l.themeVariant?.startsWith("google-") || l.reducedTransparency === "1" || S.classList.contains("lg-reduced-transparency") || !e?.isConnected)
      return null;
    if (y?.querySelector("#customBgWebFrame:not([hidden])"))
      return null;
    return y?.querySelector("#customBgVideo:not([hidden])") ?? y?.querySelector("#customBgImg:not([hidden])");
  }
  let u;
  let f = false;
  let I = true;
  let A = 0, V = 0, z = -Infinity;
  let B = null;
  function T() {
    if (A)
      cancelAnimationFrame(A);
    if (V)
      B?.cancelVideoFrameCallback(V);
    A = V = 0;
    B = null;
  }
  function _() {
    t.style.transform = "translateY(" + (e?.scrollTop || 0) + "px)";
  }
  function W() {
    A = 0;
    const l = c();
    if (!l || !e || !e.clientWidth || !e.clientHeight) {
      t.hidden = true;
      return;
    }
    const L = e.getBoundingClientRect();
    const O = navWallpaperCrop(l, L);
    if (!O) {
      t.hidden = true;
      return;
    }
    const C = S.dataset.lgPowerMode === "low-power";
    if (u === void 0)
      u = createNavWallpaperPainter(t, p);
    if (!u)
      return;
    if (!t.isConnected)
      e.prepend(t);
    _();
    const F = u.layout(L, C, l instanceof HTMLVideoElement, O);
    function m(X, Y = true) {
      if (!l || !O || !u)
        return;
      try {
        if (Y) {
          u.upload(l, O);
          z = X;
        }
        I = false;
        u.draw();
      } catch {
        p.width = p.width;
        t.hidden = true;
        T();
        globalThis.noteFallback?.("liquid-glass:nav-wallpaper:unreadable");
      }
    }
    m(performance.now(), F || I || t.hidden);
    D(l, F, C, m);
  }
  function D(l, L, O, C) {
    if (t.hidden || !(l instanceof HTMLVideoElement) || l.paused)
      return;
    if (B === l && !L)
      return;
    T();
    B = l;
    const F = (m) => {
      if (B !== l || document.hidden || l.paused)
        return;
      if (m - z >= (O ? 65 : 32))
        C(m);
      if (B)
        V = l.requestVideoFrameCallback(F);
    };
    if (typeof l.requestVideoFrameCallback === "function")
      V = l.requestVideoFrameCallback(F);
  }
  function P() {
    if (!A && !f && !document.hidden)
      A = requestAnimationFrame(W);
  }
  function E() {
    T();
    P();
  }
  function k() {
    I = true;
    E();
  }
  t.addEventListener("webglcontextlost", (l) => {
    l.preventDefault();
    T();
    t.hidden = true;
    u = null;
  });
  t.addEventListener("webglcontextrestored", () => {
    u = void 0;
    t.width = 0;
    E();
  });
  e.addEventListener("scroll", _, { passive: true });
  new ResizeObserver(E).observe(e);
  observeNavWallpaper(S, y, E, k, P);
  window.addEventListener("resize", E);
  window.addEventListener("pagehide", () => {
    f = true;
    T();
  });
  window.addEventListener("pageshow", () => {
    f = false;
    k();
  });
  document.addEventListener("visibilitychange", k);
  E();
})();
