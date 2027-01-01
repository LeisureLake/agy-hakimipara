let configureGlassOptics;
{
  let A = function(a, i) {
    if (!i)
      return;
    var r = n(a);
    if (!r)
      return;
    r.setAttribute("href", i);
    r.setAttributeNS("http://www.w3.org/1999/xlink", "href", i);
  }, k = function(a, i) {
    if (H[a] === i)
      return;
    var r = S[a];
    if (!r || !r.isConnected) {
      r = n(a);
      if (r)
        S[a] = r;
    }
    if (r) {
      H[a] = i;
      r.setAttribute("scale", i);
    }
  }, I = function(a, i, r, f, o) {
    var s = Math.max(0, f);
    var N = Math.max(0, s * (1 - o));
    var x = Math.max(0, s * (1 + o));
    k(a, N.toFixed(3));
    k(i, s.toFixed(3));
    k(r, x.toFixed(3));
  }, l = function() {
    var a = ["regular", "clear", "prism"];
    for (var i = 0; i < a.length; i++) {
      var r = a[i];
      var f = OPTICS_PRESETS[r];
      if (Math.abs(e.frost - f.frost) <= 0.25 && Math.abs(e.rim - f.rim) <= 0.025 && Math.abs(e.vibrancy - f.vibrancy) <= 0.025 && Math.abs(e.cardOpacity - f.cardOpacity) <= 1) {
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
  }, z = function() {
    var a = document.documentElement;
    var i = a && a.style;
    if (!i)
      return;
    var r = l();
    if (r)
      E = r;
    var f = r || "custom";
    if (a.dataset && O !== f) {
      O = f;
      a.dataset.opticsPreset = f;
    }
    if (a.dataset && P !== E) {
      P = E;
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
      h();
    }
  }, U = function(a, i) {
    try {
      z();
      var r = p();
      var f = l();
      var o = Number(a !== void 0 ? a : e.svgScale);
      if (!Number.isFinite(o))
        o = 22;
      var s = Math.max(0.55, Math.min(1.75, e.vibrancy / 1.35));
      var N = (2.05 * s).toFixed(2);
      var x = (1.92 * s).toFixed(2);
      var Z = (1.68 * s).toFixed(2);
      var y = (1.72 * s).toFixed(2);
      var V = (1.72 * s).toFixed(2);
      var re = (1.75 * s).toFixed(2);
      var w = Math.round(192 * s) + "%";
      var b = f || E || "regular";
      if (b === "crystal")
        b = "prism";
      var _ = Math.max(0, Math.min(16, Number.isFinite(Number(e.frost)) ? Number(e.frost) : b === "prism" ? 3 : b === "clear" ? 5 : 8));
      var R = Math.round(_);
      var M = Math.round(Math.max(2, _ * 1.75));
      var ie = Math.round(Math.max(1.5, _ * 0.75) * 10) / 10;
      var ne = (1.96 * s).toFixed(2);
      var fe = Math.round(Math.max(2, _));
      var me = Math.round(Math.max(4, _ * 1.6));
      var j = document.documentElement && document.documentElement.style;
      if (j) {
        m(j, "--lg-card-blur", R + "px");
        m(j, "--lg-bar-blur", M + "px");
        m(j, "--lg-sidebar-blur", Math.round(Math.max(2, _ * 1.55) * 10) / 10 + "px");
        m(j, "--lg-dock-blur", ie + "px");
        m(j, "--lg-bar-sat", Math.round(145 * s) + "%");
        m(j, "--lg-sidebar-sat", Math.round(168 * s) + "%");
        m(j, "--lg-dock-sat", Math.round(210 * s) + "%");
      }
      var pe = 0.72 + e.curvature * 0.28;
      var ue = o * pe;
      var de = b === "crystal" ? 1.64 : b === "prism" ? 1.46 : b === "clear" ? 1.3 : 1.14;
      var ge = Math.max(0, Math.min(0.68, e.disp * 0.78));
      var he = n("lgDispImgSnellDock");
      if (he) {
        if (!g || !g.snellDock || i) {
          D = e.curvature;
          if (!g)
            g = {};
          g.snellDock = q(160, 44, e.curvature);
          A("lgDispImgSnellDock", g.snellDock);
        }
        I("lgDispSnellDockR", "lgDispSnellDockG", "lgDispSnellDockB", ue * de / 360, 0);
      }
      if (F === null) {
        F = Boolean(window.CSS && CSS.supports && CSS.supports("backdrop-filter", "url(#lg-disp-capsule) blur(4px)"));
      }
      if (!r && !ee(i, ue, ge, de))
        return;
      if (r || F) {
        const le = document.documentElement && document.documentElement.style;
        if (le)
          syncGlassFilters(le, r, {
            baseScale: o,
            satThumb: N,
            satFallback: w,
            satSegDrop: x,
            capBlurPx: me,
            satCap: Z,
            pillBlurPx: fe,
            satPill: y,
            barBlurPx: M,
            satBar: V,
            cardBlurPx: R,
            satCard: re,
            dockBlurPx: ie,
            satDock: ne
          }, m);
      }
    } catch (le) {
      globalThis.noteFallback?.("liquid-glass:fallback:buildCapsuleDisplacementMap.syncRootOpticalCssVars");
    }
  }, ee = function(a, i, r, f) {
    var o = n("lgDispImg");
    var s = n("lgDispNode");
    if (!o || !s)
      return;
    if (!g || !g.thumb || a) {
      D = e.curvature;
      g = {
        thumb: B(64, 40, e.curvature),
        pill: Y(96, 48, 0.82, e.curvature),
        bar: X(128, 32, 0.94, 0.06, e.curvature),
        card: X(112, 72, 0.24, 0.08, e.curvature),
        snellDock: g && g.snellDock || X(160, 40, 0.96, 0.04, e.curvature)
      };
      A("lgDispImgThumb", g.thumb);
      A("lgDispImg", g.pill);
      A("lgDispImgBar", g.bar);
      A("lgDispImgCard", g.card);
      A("lgDispImgSnellDock", g.snellDock);
    }
    I("lgDispThumbR", "lgDispThumbG", "lgDispThumbB", i * 0.72 / 32, Math.min(0.72, r * 1.15));
    I("lgDispNodeR", "lgDispNode", "lgDispNodeB", i * 0.96 / 118, Math.min(0.72, r * 1.12));
    I("lgDispBarR", "lgDispBarG", "lgDispBarB", i * f / 560, 0);
    I("lgDispCardR", "lgDispCardG", "lgDispCardB", i * 0.92 * f / 420, 0);
    return true;
  }, $ = function(a) {
    if (d) {
      clearTimeout(d);
      d = 0;
    }
    if (typeof api !== "function")
      return;
    var i = function() {
      d = 0;
      api("/api/ui-prefs", "POST", { optics: u.getOpticsSnapshot() }).catch((r) => {
        if (r?.name !== "AbortError")
          globalThis.noteFallback?.("v5-glass-surface:write:opticsPreferences");
      });
    };
    if (!a || a <= 0) {
      i();
    } else {
      d = setTimeout(i, a);
    }
  }, K = function() {
    if (c)
      clearTimeout(c);
    c = setTimeout(function() {
      c = 0;
      if (Math.abs(D - e.curvature) > 5e-3) {
        U(e.svgScale, true);
      }
    }, 90);
  }, te = function() {
    if (G) {
      clearTimeout(G);
      G = 0;
    }
    try {
      localStorage.setItem("agy-hakimi-optics", JSON.stringify(u.getOpticsSnapshot()));
    } catch (a) {
      globalThis.noteFallback?.("liquid-glass:fallback:flushOpticsLocalPersist.setItem");
    }
  }, ae = function(a) {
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
  }, Q = function(a) {
    var i = a || {};
    if (i.interactiveInput) {
      U(e.svgScale, false);
      J(i.skipInput || null);
      if (i.debounceCurvMap)
        K();
      if (i.persistLocal !== false)
        ae(180);
      if (!i.skipRemote)
        $(220);
      if (!W) {
        W = requestAnimationFrame(function() {
          W = 0;
          if (typeof window.__lgWakeWebglOnce === "function")
            window.__lgWakeWebglOnce();
          else if (typeof window.__lgRenderNow === "function")
            window.__lgRenderNow();
        });
      }
      return;
    }
    if (W) {
      cancelAnimationFrame(W);
      W = 0;
    }
    if (i.persistLocal !== false) {
      te();
    }
    U(e.svgScale, Boolean(i.rebuildMaps));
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
        var r = Boolean(g && Math.abs(D - e.curvature) > 5e-3);
        Q({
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
        var f = OPTICS_PRESETS[r];
        if (!f)
          return false;
        E = r;
        t = true;
        window.__lgOptics.apply(f, {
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
        Q({
          persistLocal: true,
          skipRemote: Boolean(a && a.skipRemote),
          immediateRemote: true,
          rebuildMaps: Boolean(g && Math.abs(D - e.curvature) > 5e-3)
        });
      }
    };
    initCcVerticalSliders();
    oe();
  }, oe = function() {
    var a = n("lgInOpacity");
    var i = n("lgInFrost");
    var r = n("lgInRim");
    var f = n("lgInVib");
    const o = n("lgTunerPresets");
    var s = n("lgValOpacity");
    var N = n("lgValFrost");
    var x = n("lgValRim");
    var Z = n("lgValVib");
    var y = null;
    function V(w, b) {
      if (w && w.__lastOptTxt !== b) {
        w.__lastOptTxt = b;
        w.textContent = b;
      }
    }
    J = function(w) {
      if (a && a !== w)
        a.value = String(e.cardOpacity);
      if (i && i !== w)
        i.value = String(e.frost);
      if (r && r !== w)
        r.value = String(e.rim);
      if (f && f !== w)
        f.value = String(e.vibrancy);
      V(s, Math.round(e.cardOpacity) + "%");
      V(N, Math.round(e.frost * 10) / 10 + "px");
      V(x, e.rim.toFixed(2));
      V(Z, e.vibrancy.toFixed(2));
      syncCcVSliderVisual(a);
      syncCcVSliderVisual(i);
      syncCcVSliderVisual(r);
      syncCcVSliderVisual(f);
      var b = l();
      var _ = b || "custom";
      if (y !== _ && o && o.children) {
        y = _;
        for (var R = 0; R < o.children.length; R++) {
          var M = o.children[R];
          if (!M || !M.dataset)
            continue;
          var ie = M.dataset.opticsPreset || M.getAttribute && M.getAttribute("data-optics-preset") || "";
          if (!ie)
            continue;
          var ne = ie === _;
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
      var re = function(w) {
        if (!w)
          return;
        var b = w.dataset && w.dataset.opticsPreset || w.getAttribute && w.getAttribute("data-optics-preset") || "";
        if (!b)
          return;
        if (b === "custom") {
          y = "custom";
          var _ = o.querySelectorAll ? o.querySelectorAll(".lg-tuner-preset") : [];
          for (var R = 0; R < _.length; R++) {
            var M = _[R] === w;
            if (_[R].classList)
              _[R].classList.toggle("is-active", M);
            if (typeof _[R].setAttribute === "function")
              _[R].setAttribute("aria-pressed", M ? "true" : "false");
          }
          if (o.__lgSeg && typeof o.__lgSeg.sync === "function") {
            o.__lgSeg.sync({ immediate: false });
          }
          return;
        }
        window.__lgOptics.applyPreset(b, { immediateRemote: true });
      };
      o.addEventListener("click", function(w) {
        var b = w && w.target;
        const _ = b && b.closest ? b.closest(".lg-tuner-preset") : b;
        re(_);
      });
      if (typeof window.mountLiquidSegmented === "function" && !o.__lgSeg) {
        window.mountLiquidSegmented(o, {
          itemSelector: ".lg-tuner-preset",
          activeClass: "is-active",
          onPick: re
        });
      }
    }
    ce(o, a, i, r, f);
  }, ce = function(a, i, r, f, o) {
    const s = n("customBgFitTabs");
    if (s && typeof window.mountLiquidSegmented === "function" && !s.__lgSeg) {
      window.mountLiquidSegmented(s, {
        itemSelector: ".bg-fit-tab",
        activeClass: "is-active",
        onPick: function(y) {
          if (y && typeof y.click === "function")
            y.click();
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
    function x(y, V) {
      if (!y)
        return;
      y.addEventListener("input", function() {
        t = true;
        V(this.value);
        Q({ interactiveInput: true, skipInput: this });
      });
      y.addEventListener("change", function() {
        te();
      });
    }
    x(i, function(y) {
      u.assignNormalizedOptics({ cardOpacity: y });
    });
    x(r, function(y) {
      u.assignNormalizedOptics({ frost: y });
    });
    x(f, function(y) {
      var V = u.clampOptFloat(y, 0, 1.5, 2, 0.82);
      u.assignNormalizedOptics({ rim: V, disp: u.clampOptFloat(V * 0.48, 0, 0.85, 2, 0.32) });
    });
    x(o, function(y) {
      u.assignNormalizedOptics({ vibrancy: y });
    });
    var Z = n("lgTunerReset");
    if (Z)
      Z.addEventListener("click", function() {
        t = true;
        window.__lgOptics.reset({ skipRemote: false });
      });
  };
  var setFeImageHref = A, setFeNodeScaleCached = k, setChromaticTripletScale = I, detectActiveOpticsPreset = l, setRootOpticVar = m, syncRootOpticalCssVars = z, buildCapsuleDisplacementMap = U, refreshSdfMaps = ee, scheduleRemoteOpticsSync = $, scheduleCurvatureMapRebuild = K, flushOpticsLocalPersist = te, scheduleOpticsLocalPersist = ae, persistAndRefreshOptics = Q, bindTuner = se, bindGlassInputs = oe, bindGlassPanel = ce;
  const n = (a) => document.getElementById(a);
  let e;
  let p;
  let h;
  let v = false;
  let t = false;
  let d = 0;
  let c = 0;
  let u;
  let g = null;
  let D = 1;
  let T = window.__lgOpticsMath || {};
  let B = T.generateSliderDropletMapUrl;
  let X = T.generateAnalyticalSdfMapUrl;
  let q = T.generateCapsuleSnellMapUrl;
  let S = /* @__PURE__ */ Object.create(null);
  let H = /* @__PURE__ */ Object.create(null);
  let E = "regular";
  let P = null;
  let L = /* @__PURE__ */ Object.create(null);
  let O = null;
  let C = "";
  let F = null;
  let Y = window.__lgOpticsMath && window.__lgOpticsMath.generateSegmentedDropletMapUrl;
  let J = function() {
  };
  let W = 0;
  let G = 0;
  configureGlassOptics = function(a) {
    const { isLowPowerHardware: i } = a;
    p = a.isEmbeddedClientPanel;
    e = { ...DEFAULT_OPTICS };
    u = createGlassPreferences(e);
    try {
      var r = JSON.parse(localStorage.getItem("agy-hakimi-optics") || "null");
      if (r && typeof r === "object") {
        v = true;
        u.assignNormalizedOptics(r);
      }
    } catch (f) {
      globalThis.noteFallback?.("liquid-glass:lookup:initTrueLiquidGlassEngine.parse");
    }
    if (window.__hydratedUiOptics && typeof window.__hydratedUiOptics === "object") {
      v = true;
      u.assignNormalizedOptics(window.__hydratedUiOptics);
    }
    if (i && !v) {
      u.assignNormalizedOptics({ svgScale: 10, frost: 6, disp: 0.16 });
      e.mag = 0;
    }
    h = setupDropletLens(a, e);
    U(e.svgScale, false);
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
  const p = window.__lgOpticsMath;
  const h = document.documentElement;
  const v = NAV_CAPTURE_MARGIN;
  const t = n.getContext("webgl", {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power"
  });
  const d = e.getContext("2d", { alpha: false });
  if (!t || !d)
    return null;
  const c = p.createProg(t, p.VS_FULL, NAV_WALLPAPER_SHADER);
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
  const g = t.getUniformLocation(c, "material");
  const D = t.getUniformLocation(c, "finish");
  let T = "", B = "";
  const X = (S, H, k, I) => {
    const E = getComputedStyle(h);
    const P = (ae, Q) => parseFloat(E.getPropertyValue(ae) || String(Q));
    const l = h.dataset.theme === "dark";
    const L = P("--custom-bg-blur", 0);
    const O = H ? 0.75 : 1;
    const C = O / navCaptureDivisor(k, L);
    const F = Math.ceil((S.width + v * 2) * C);
    const m = Math.ceil((S.height + v * 2) * C);
    const z = Math.round(S.width * O), Y = Math.round(S.height * O);
    if (n.width !== z || n.height !== Y) {
      n.width = z;
      n.height = Y;
      t.viewport(0, 0, z, Y);
    }
    if (e.width !== F || e.height !== m || !T) {
      e.width = F;
      e.height = m;
      t.texImage2D(t.TEXTURE_2D, 0, t.RGBA, F, m, 0, t.RGBA, t.UNSIGNED_BYTE, null);
    }
    n.style.width = S.width + "px";
    n.style.height = S.height + "px";
    const U = P("--custom-bg-scrim-alpha", 0.28), ee = Math.min(1.4, P("--lg-curvature", 1));
    const J = Math.min(1.6, P("--lg-vibrancy", 1.2)), $ = P("--lg-disp", 0.32) * 5;
    const K = [S.width, S.height, l, U, ee, J, $].join("/");
    const W = B !== K;
    if (W) {
      t.uniform2f(u, S.width, S.height);
      t.uniform4f(g, +l, U, 4.5, ee);
      t.uniform2f(D, J, $);
      B = K;
    }
    d.fillStyle = l ? "#0c142a" : "#f7faff";
    d.filter = L > 0 ? "blur(" + L * C + "px)" : "none";
    const G = [l, L, C, F, m, ...I].join("/");
    const te = T !== G;
    T = G;
    return { recrop: te, redraw: W };
  };
  const q = (S, H) => {
    const k = d.filter;
    if (k !== "none")
      d.filter = "none";
    d.fillRect(0, 0, e.width, e.height);
    if (k !== "none")
      d.filter = k;
    d.drawImage(S, ...H, 0, 0, e.width, e.height);
    t.texSubImage2D(t.TEXTURE_2D, 0, 0, 0, t.RGBA, t.UNSIGNED_BYTE, e);
  };
  const A = () => {
    t.drawArrays(t.TRIANGLES, 0, 3);
    if (n.hidden)
      n.hidden = false;
  };
  return { layout: X, upload: q, draw: A };
}
function navWallpaperCrop(n, e) {
  const p = NAV_CAPTURE_MARGIN;
  const h = n.getBoundingClientRect();
  const v = n instanceof HTMLVideoElement ? n.videoWidth : n.naturalWidth;
  const t = n instanceof HTMLVideoElement ? n.videoHeight : n.naturalHeight;
  const d = getComputedStyle(n).objectFit;
  const c = (d === "contain" ? Math.min : Math.max)(h.width / v, h.height / t);
  if (!v || !t || !c)
    return null;
  return [
    (e.left - p - h.left - h.width / 2) / c + v / 2,
    (e.top - p - h.top - h.height / 2) / c + t / 2,
    (e.width + p * 2) / c,
    (e.height + p * 2) / c
  ];
}
function observeNavWallpaper(n, e, p, h, v) {
  const t = () => ["--custom-bg-blur", "--custom-bg-scrim-alpha", "--lg-disp", "--lg-vibrancy", "--lg-curvature"].map((c) => n.style.getPropertyValue(c)).join("/");
  let d = t();
  new MutationObserver(() => {
    if (n.dataset.hasCustomBg !== "1")
      return;
    const c = t();
    if (c !== d) {
      d = c;
      v();
    }
  }).observe(n, { attributes: true, attributeFilter: ["style"] });
  new MutationObserver(h).observe(e, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "hidden"]
  });
  new MutationObserver(p).observe(n, { attributes: true, attributeFilter: [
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
    e.addEventListener(c, h, true);
  }
  e.addEventListener("timeupdate", (c) => {
    if (c.target instanceof HTMLVideoElement && !("requestVideoFrameCallback" in c.target))
      h();
  }, true);
}
function observeNavVisibility(n, e) {
  let p = true, h = false;
  const v = () => e(p && !h && !document.hidden);
  if (typeof IntersectionObserver === "function") {
    new IntersectionObserver((t) => {
      const d = t[t.length - 1]?.isIntersecting ?? p;
      if (d === p)
        return;
      p = d;
      v();
    }).observe(n);
  }
  window.addEventListener("pagehide", () => {
    h = true;
    v();
  });
  window.addEventListener("pageshow", () => {
    h = false;
    v();
  });
  document.addEventListener("visibilitychange", v);
}
(function n() {
  const e = document.getElementById("mainNav");
  const p = document.getElementById("customBgLayer");
  const h = window.__lgOpticsMath;
  if (!e || !p || !h?.createProg || typeof ResizeObserver !== "function")
    return;
  const v = document.documentElement;
  const t = document.createElement("canvas");
  t.className = "nav-glass-base";
  t.setAttribute("aria-hidden", "true");
  t.hidden = true;
  const d = document.createElement("canvas");
  d.width = 0;
  function c() {
    const l = v.dataset;
    if (document.hidden || innerWidth < 861 || l.hasCustomBg !== "1" || l.themeVariant?.startsWith("google-") || l.reducedTransparency === "1" || v.classList.contains("lg-reduced-transparency") || !e?.isConnected)
      return null;
    if (p?.querySelector("#customBgWebFrame:not([hidden])"))
      return null;
    return p?.querySelector("#customBgVideo:not([hidden])") ?? p?.querySelector("#customBgImg:not([hidden])");
  }
  let u;
  let g = true;
  let D = true;
  let T = 0, B = 0, X = -Infinity;
  let q = null;
  function A() {
    if (T)
      cancelAnimationFrame(T);
    if (B)
      q?.cancelVideoFrameCallback(B);
    T = B = 0;
    q = null;
  }
  function S() {
    t.style.transform = "translateY(" + (e?.scrollTop || 0) + "px)";
  }
  function H() {
    T = 0;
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
    const C = v.dataset.lgPowerMode === "low-power";
    if (u === void 0)
      u = createNavWallpaperPainter(t, d);
    if (!u)
      return;
    if (!t.isConnected)
      e.prepend(t);
    S();
    const { recrop: F, redraw: m } = u.layout(L, C, l instanceof HTMLVideoElement, O);
    function z(Y, U = true) {
      if (!l || !O || !u)
        return;
      try {
        if (U) {
          u.upload(l, O);
          X = Y;
        }
        D = false;
        if (U || m)
          u.draw();
      } catch {
        d.width = d.width;
        t.hidden = true;
        A();
        globalThis.noteFallback?.("liquid-glass:nav-wallpaper:unreadable");
      }
    }
    z(performance.now(), F || D || t.hidden);
    k(l, F, C, z);
  }
  function k(l, L, O, C) {
    if (t.hidden || !(l instanceof HTMLVideoElement) || l.paused)
      return;
    if (q === l && !L)
      return;
    A();
    q = l;
    const F = (m) => {
      if (q !== l || document.hidden || l.paused)
        return;
      if (m - X >= (O ? 65 : 32)) {
        if (T)
          D = true;
        else
          C(m);
      }
      if (q)
        B = l.requestVideoFrameCallback(F);
    };
    if (typeof l.requestVideoFrameCallback === "function")
      B = l.requestVideoFrameCallback(F);
  }
  function I() {
    if (!T && g && !document.hidden)
      T = requestAnimationFrame(H);
  }
  function E() {
    A();
    I();
  }
  function P() {
    D = true;
    E();
  }
  t.addEventListener("webglcontextlost", (l) => {
    l.preventDefault();
    A();
    t.hidden = true;
    u = null;
  });
  t.addEventListener("webglcontextrestored", () => {
    u = void 0;
    t.width = 0;
    E();
  });
  e.addEventListener("scroll", S, { passive: true });
  window.addEventListener("resize", E);
  new ResizeObserver(E).observe(e);
  observeNavWallpaper(v, p, E, P, I);
  observeNavVisibility(e, (l) => {
    g = l;
    P();
  });
  E();
})();
