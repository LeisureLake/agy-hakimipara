function appearanceInputs() {
  var e = document.documentElement;
  var t = biliNode("themeToggle");
  var a = biliNode("simpleModeToggle");
  var r = biliNode("bgSettingsPopover");
  var l = biliNode("bgSettingsClose");
  var o = biliNode("bgStyleModeTabs");
  var s = biliNode("bgColorToneTabs");
  var m = biliNode("themeModeSummary");
  var p = biliNode("frostedCardAlphaWrap");
  var h = biliNode("frostedPanelBlurWrap");
  var S = biliNode("simpleCardAlphaWrap");
  var i = biliNode("ccLiquidTierBar");
  var n = biliNode("ccLiquidSliders");
  const c = biliNode("customBgFileInput");
  const T = biliNode("customBgDropzone");
  var u = biliNode("customBgUploadBtn");
  var C = biliNode("customBgResetBtn");
  var b = biliNode("customBgPreview");
  var f = biliNode("customBgPreviewImg");
  var k = biliNode("customBgEmpty");
  var y = biliNode("customBgMeta");
  const v = biliNode("customBgBlurRange");
  var A = biliNode("customBgBlurVal");
  var G = biliNode("customBgBlurResetBtn");
  const M = biliNode("customBgScrimRange");
  var d = biliNode("customBgScrimVal");
  var L = biliNode("customBgScrimResetBtn");
  var F = biliNode("customBgParamsResetBtn");
  const w = biliNode("frostedCardAlphaRange");
  var U = biliNode("frostedCardAlphaVal");
  const E = biliNode("frostedPanelBlurRange");
  var N = biliNode("frostedPanelBlurVal");
  const O = biliNode("simpleCardAlphaRange");
  var P = biliNode("simpleCardAlphaVal");
  var R = biliNode("customBgFitTabs");
  const { getSavedColorTheme: V, getCurrentStyleMode: _, syncUi: I } = createBiliTheme({ root: e, button: t, themeHubBtn: a, bgPopover: r, bgStyleTabs: o, bgColorToneTabs: s, themeModeSummary: m, frostedCardAlphaWrap: p, frostedPanelBlurWrap: h, simpleCardAlphaWrap: S, ccLiquidTierBar: i, ccLiquidSliders: n });
  var W = 8 * 1024 * 1024;
  var j = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
  var z = 0;
  var K = 0;
  var Y = 0;
  var x = "agy-hakimipara-bg-prefs";
  var J = "agy-hakimipara-bg-image-fallback";
  var X = "agy-hakimipara-ui-db";
  var Z = "assets";
  var Q = "custom-wallpaper";
  var $ = null;
  var H = false;
  var D = 0;
  var q = 28;
  var B = {
    blur: D,
    scrim: q,
    cardOpacity: 62,
    frostedBlur: 20,
    simpleCardOpacity: 92,
    fit: "cover",
    fileName: ""
  };
  function ee() {
    try {
      return Boolean(localStorage.getItem("agy-hakimipara-theme") !== null || localStorage.getItem("agy-hakimipara-style-mode") !== null || localStorage.getItem("agy-hakimipara-simple-mode") !== null || localStorage.getItem(x) !== null || localStorage.getItem("agy-hakimi-optics") !== null);
    } catch (le) {
      return false;
    }
  }
  const { hasLegacyLocalSidebarCache: te, collectUiOpticsPayload: ae, collectUiSidebarPayload: re } = createAppearanceReaders();
  var ie = ee();
  var ne = te();
  try {
    var g = JSON.parse(localStorage.getItem(x) || "null");
    if (g && typeof g === "object") {
      if (Number.isFinite(Number(g.blur)))
        B.blur = Math.max(0, Math.min(24, Math.round(Number(g.blur))));
      if (Number.isFinite(Number(g.scrim)))
        B.scrim = Math.max(0, Math.min(85, Math.round(Number(g.scrim))));
      if (Number.isFinite(Number(g.cardOpacity)))
        B.cardOpacity = Math.max(36, Math.min(90, Math.round(Number(g.cardOpacity))));
      if (Number.isFinite(Number(g.frostedBlur)))
        B.frostedBlur = Math.max(0, Math.min(40, Math.round(Number(g.frostedBlur))));
      if (Number.isFinite(Number(g.simpleCardOpacity)))
        B.simpleCardOpacity = Math.max(20, Math.min(100, Math.round(Number(g.simpleCardOpacity))));
      if (g.fit === "contain" || g.fit === "cover")
        B.fit = g.fit;
      if (typeof g.fileName === "string")
        B.fileName = g.fileName.slice(0, 120);
    }
  } catch (le) {
    globalThis.noteFallback?.("bilibili:lookup:parse");
  }
  return {
    getCurrentStyleMode: _,
    root: e,
    bgPrefs: B,
    uiPrefsSyncTimer: z,
    collectUiOpticsPayload: ae,
    uiPrefsEditGen: K,
    syncUi: I,
    getSavedColorTheme: V,
    button: t,
    bgStyleTabs: o,
    bgColorToneTabs: s,
    BG_PREFS_KEY: x,
    ALLOWED_BG_MIMES: j,
    bgBlurRange: v,
    bgBlurVal: A,
    bgBlurResetBtn: G,
    DEFAULT_BG_BLUR: D,
    bgScrimRange: M,
    bgScrimVal: d,
    bgScrimResetBtn: L,
    DEFAULT_BG_SCRIM: q,
    bgParamsResetBtn: F,
    cardAlphaRange: w,
    cardAlphaVal: U,
    frostedBlurRange: E,
    frostedBlurVal: N,
    simpleAlphaRange: O,
    simpleAlphaVal: P,
    bgFitTabs: R,
    currentObjectUrl: $,
    hasCustomBg: H,
    bgPreviewImg: f,
    bgPreviewWrap: b,
    bgEmptyWrap: k,
    bgMetaTag: y,
    bgResetBtn: C,
    BG_DB_NAME: X,
    BG_STORE_NAME: Z,
    BG_FALLBACK_KEY: J,
    BG_RECORD_KEY: Q,
    MAX_CUSTOM_BG_BYTES: W,
    uiBgEditGen: Y,
    bgPopover: r,
    themeHubBtn: a,
    bgCloseBtn: l,
    bgFileInput: c,
    bgUploadBtn: u,
    bgDropzone: T,
    hadInitialLocalSidebarCache: ne,
    collectUiSidebarPayload: re,
    hadInitialLocalAppearanceCache: ie
  };
}
function appearanceSync(e) {
  const { bgPrefs: t } = e;
  function a() {
    return {
      styleMode: e.getCurrentStyleMode(),
      theme: e.root.dataset.theme === "dark" ? "dark" : "light",
      blur: t.blur,
      scrim: t.scrim,
      cardOpacity: t.cardOpacity,
      frostedBlur: t.frostedBlur,
      simpleCardOpacity: t.simpleCardOpacity,
      fit: t.fit,
      fileName: t.fileName || ""
    };
  }
  function r() {
    if (e.uiPrefsSyncTimer) {
      clearTimeout(e.uiPrefsSyncTimer);
      e.uiPrefsSyncTimer = 0;
    }
    if (typeof api !== "function")
      return Promise.resolve(null);
    var o = { prefs: a() };
    var s = e.collectUiOpticsPayload();
    if (s)
      o.optics = s;
    return api("/api/ui-prefs", "POST", o).catch(function() {
      return null;
    });
  }
  function l(o) {
    if (e.uiPrefsSyncTimer) {
      clearTimeout(e.uiPrefsSyncTimer);
      e.uiPrefsSyncTimer = 0;
    }
    if (!o || o <= 0) {
      void r();
      return;
    }
    e.uiPrefsSyncTimer = setTimeout(function() {
      e.uiPrefsSyncTimer = 0;
      void r();
    }, o);
  }
  return Object.assign(e, { scheduleSyncUiPrefsToBackend: l, collectUiPrefsPayload: a });
}
function applyAppearance(e) {
  const { root: t } = e;
  function a(r, l, o, s) {
    var m = l === "dark" ? "dark" : "light";
    var p = r === "frosted" || r === "simple" ? r : "liquid";
    t.dataset.theme = m;
    t.style.colorScheme = m;
    if (p === "frosted") {
      t.dataset.themeVariant = m === "light" ? "google-frosted-light" : "google-frosted-dark";
      t.dataset.noMagnetic = "1";
      window.__catUserPickedTheme = t.dataset.themeVariant;
    } else if (p === "simple") {
      t.dataset.themeVariant = m === "light" ? "google-light" : "google-dark";
      t.dataset.noMagnetic = "1";
      window.__catUserPickedTheme = t.dataset.themeVariant;
    } else {
      delete t.dataset.themeVariant;
      delete t.dataset.noMagnetic;
      window.__catUserPickedTheme = m;
    }
    if (o) {
      try {
        localStorage.setItem("agy-hakimipara-theme", m);
        localStorage.setItem("agy-hakimipara-style-mode", p);
        localStorage.setItem("agy-hakimipara-simple-mode", p === "simple" ? "1" : "0");
      } catch (h) {
        globalThis.noteFallback?.("bilibili:fallback:applyThemeState.setItem");
      }
      if (!s || !s.skipRemoteSync) {
        e.uiPrefsEditGen += 1;
        e.scheduleSyncUiPrefsToBackend(0);
      }
    }
    e.syncUi();
  }
  a(e.getCurrentStyleMode(), e.getSavedColorTheme(), false, { skipRemoteSync: true });
  return Object.assign(e, { applyThemeState: a });
}
function themeFade(e) {
  const { root: t } = e;
  var a = null;
  var r = 0;
  var l = 0;
  var o = 0;
  function s() {
    if (a && a.parentNode)
      return a;
    var i = document.createElement("div");
    i.className = "theme-fade-veil";
    i.setAttribute("aria-hidden", "true");
    document.body.appendChild(i);
    a = i;
    return i;
  }
  function m() {
    if (r) {
      clearTimeout(r);
      r = 0;
    }
    if (l) {
      cancelAnimationFrame(l);
      l = 0;
    }
  }
  function p(i, n) {
    if (i === "light") {
      return n === "liquid" ? "linear-gradient(180deg, #edf3fc 0%, #f6f9fe 100%)" : "linear-gradient(180deg, #f4f7fb 0%, #eef2f8 100%)";
    }
    return n === "liquid" ? "linear-gradient(180deg, #141b2c 0%, #192238 100%)" : "linear-gradient(180deg, #1a1c20 0%, #1e2026 100%)";
  }
  function h(i, n) {
    var c = t.dataset.theme === "dark" ? "dark" : "light";
    var T = e.getCurrentStyleMode();
    var u = ++o;
    m();
    var C = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var b = c !== n;
    if (C || !document.body) {
      t.classList.add("theme-switching");
      e.applyThemeState(i, n, true);
      l = requestAnimationFrame(function() {
        l = 0;
        if (u === o)
          t.classList.remove("theme-switching");
      });
      return;
    }
    var f = s();
    var k = b ? 0.52 : 0.14;
    var y = b ? 260 : 160;
    f.style.transition = "none";
    f.style.background = p(c, T);
    f.style.opacity = String(k);
    f.classList.add("is-active");
    void f.offsetWidth;
    t.classList.add("theme-switching");
    e.applyThemeState(i, n, true);
    var v = false;
    function A() {
      if (v || u !== o)
        return;
      v = true;
      if (l) {
        cancelAnimationFrame(l);
        l = 0;
      }
      if (r) {
        clearTimeout(r);
        r = 0;
      }
      f.style.transition = "opacity " + y + "ms cubic-bezier(0.22, 0.85, 0.32, 1)";
      f.style.opacity = "0";
      r = setTimeout(function() {
        r = 0;
        if (u !== o)
          return;
        f.style.transition = "none";
        f.style.opacity = "0";
        f.classList.remove("is-active");
        t.classList.remove("theme-switching");
      }, y + 24);
    }
    l = requestAnimationFrame(A);
    r = setTimeout(A, 48);
  }
  function S(i, n) {
    var c = t.dataset.theme === "dark" ? "dark" : "light";
    var T = e.getCurrentStyleMode();
    if (T === i)
      return;
    h(i, c);
    if (n && typeof showConsoleToast === "function") {
      requestAnimationFrame(function() {
        var u = c === "light" ? "浅色" : "深色";
        if (i === "frosted") {
          showConsoleToast("已开启清透磨砂主题 · " + u + "（统一布局 + 半透明磨砂质感）");
        } else if (i === "simple") {
          showConsoleToast("已开启省电简洁模式 · " + u + "（关闭 WebGL、按键跟随与重动画）");
        } else {
          showConsoleToast("已切换为液态玻璃主题 · " + u);
        }
      });
    }
  }
  return Object.assign(e, { runUnifiedThemeTransition: h, switchStyleMode: S });
}
function bindTheme(e) {
  if (e.button) {
    e.button.addEventListener("click", function() {
      var t = e.root.dataset.theme === "dark" ? "dark" : "light";
      var a = t === "dark" ? "light" : "dark";
      e.runUnifiedThemeTransition(e.getCurrentStyleMode(), a);
    });
  }
  if (e.bgStyleTabs) {
    e.bgStyleTabs.addEventListener("click", function(t) {
      var a = t.target && t.target.closest ? t.target.closest("[data-style-mode]") : null;
      if (!a)
        return;
      var r = a.getAttribute("data-style-mode");
      if (r === "frosted" || r === "simple" || r === "liquid") {
        e.switchStyleMode(r, true);
      }
    });
  }
  if (e.bgColorToneTabs) {
    e.bgColorToneTabs.addEventListener("click", function(t) {
      var a = t.target && t.target.closest ? t.target.closest("[data-color-tone]") : null;
      if (!a)
        return;
      var r = a.getAttribute("data-color-tone");
      var l = e.root.dataset.theme === "dark" ? "dark" : "light";
      if ((r === "dark" || r === "light") && r !== l) {
        e.runUnifiedThemeTransition(e.getCurrentStyleMode(), r);
      }
    });
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(function() {
      e.syncUi();
    }).observe(e.root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-variant", "data-no-magnetic"]
    });
  }
}
function wallpaperSliders(e) {
  const { root: t, bgPrefs: a } = e;
  function r() {
    t.style.setProperty("--custom-bg-blur", a.blur + "px");
    t.style.setProperty("--custom-bg-scrim-alpha", String(a.scrim / 100));
    t.style.setProperty("--frosted-card-alpha", String(a.cardOpacity / 100));
    t.style.setProperty("--frosted-panel-blur", a.frostedBlur + "px");
    t.style.setProperty("--simple-card-alpha", String(a.simpleCardOpacity / 100));
    t.style.setProperty("--custom-bg-fit", a.fit);
    t.dataset.customBgFit = a.fit;
    if (e.bgBlurRange) {
      e.bgBlurRange.value = String(a.blur);
      if (typeof setLgSliderPct === "function")
        setLgSliderPct(e.bgBlurRange);
    }
    if (e.bgBlurVal)
      e.bgBlurVal.textContent = a.blur + " px";
    if (e.bgBlurResetBtn)
      e.bgBlurResetBtn.hidden = a.blur === e.DEFAULT_BG_BLUR;
    if (e.bgScrimRange) {
      e.bgScrimRange.value = String(a.scrim);
      if (typeof setLgSliderPct === "function")
        setLgSliderPct(e.bgScrimRange);
    }
    if (e.bgScrimVal)
      e.bgScrimVal.textContent = a.scrim + "%";
    if (e.bgScrimResetBtn)
      e.bgScrimResetBtn.hidden = a.scrim === e.DEFAULT_BG_SCRIM;
    if (e.bgParamsResetBtn) {
      e.bgParamsResetBtn.disabled = a.blur === e.DEFAULT_BG_BLUR && a.scrim === e.DEFAULT_BG_SCRIM;
    }
    if (e.cardAlphaRange)
      e.cardAlphaRange.value = String(a.cardOpacity);
    if (e.cardAlphaVal)
      e.cardAlphaVal.textContent = a.cardOpacity + "%";
    if (e.frostedBlurRange)
      e.frostedBlurRange.value = String(a.frostedBlur);
    if (e.frostedBlurVal)
      e.frostedBlurVal.textContent = a.frostedBlur + " px";
    if (e.simpleAlphaRange)
      e.simpleAlphaRange.value = String(a.simpleCardOpacity);
    if (e.simpleAlphaVal)
      e.simpleAlphaVal.textContent = a.simpleCardOpacity + "%";
    if (e.bgFitTabs) {
      var l = e.bgFitTabs.querySelectorAll("[data-bg-fit]");
      for (var o = 0; o < l.length; o++) {
        var s = l[o].getAttribute("data-bg-fit") === a.fit;
        l[o].classList.toggle("is-active", s);
        l[o].setAttribute("aria-pressed", String(s));
      }
    }
  }
  return Object.assign(e, { applyBgPrefsToDom: r });
}
function bindWallpaper(e) {
  const { bgPopover: t, themeHubBtn: a, syncUi: r, bgFileInput: l, bgDropzone: o } = e;
  function s() {
    return Boolean(t && !t.hidden && !(t.classList && t.classList.contains("is-pop-closing")));
  }
  function m(i, n) {
    if (!i || !n)
      return false;
    if (i === n)
      return true;
    if (typeof i.contains === "function")
      return Boolean(i.contains(n));
    var c = n.parentNode || n.parentElement;
    while (c) {
      if (c === i)
        return true;
      c = c.parentNode || c.parentElement;
    }
    return false;
  }
  function p(i) {
    if (!t || !a)
      return;
    var n = window.__lgPopover;
    if (i) {
      if (n && typeof n.open === "function") {
        n.open(t, a, { exclusiveGroup: "topbar-pop", onClosed: r });
      } else {
        t.hidden = false;
      }
      r();
    } else {
      if (n && typeof n.close === "function") {
        n.close(t, a, { onClosed: r });
      } else {
        t.hidden = true;
      }
      r();
    }
  }
  if (a && t) {
    let i = function(n) {
      if (!s())
        return;
      var c = n && n.target;
      if (m(t, c) || m(a, c))
        return;
      p(false);
    };
    var S = i;
    a.addEventListener("click", function(n) {
      n.stopPropagation();
      p(!s());
    });
    if (e.bgCloseBtn) {
      e.bgCloseBtn.addEventListener("click", function() {
        p(false);
      });
    }
    document.addEventListener("pointerdown", i, true);
    document.addEventListener("click", i, true);
    document.addEventListener("keydown", function(n) {
      if (n && n.key === "Escape" && s())
        p(false);
    }, true);
  }
  function h() {
    if (!l)
      return;
    l.value = "";
    l.click();
  }
  if (e.bgUploadBtn)
    e.bgUploadBtn.addEventListener("click", h);
  if (o) {
    o.addEventListener("click", h);
    o.addEventListener("keydown", function(i) {
      if (i.key === "Enter" || i.key === " ") {
        i.preventDefault();
        h();
      }
    });
    ["dragenter", "dragover"].forEach(function(i) {
      o.addEventListener(i, function(n) {
        n.preventDefault();
        n.stopPropagation();
        o.classList.add("is-dragover");
      });
    });
    ["dragleave", "drop"].forEach(function(i) {
      o.addEventListener(i, function(n) {
        n.preventDefault();
        n.stopPropagation();
        o.classList.remove("is-dragover");
      });
    });
    o.addEventListener("drop", function(i) {
      var n = i.dataTransfer && i.dataTransfer.files;
      if (n && n[0])
        e.handleBgFile(n[0]);
    });
  }
  if (l) {
    l.addEventListener("change", function() {
      if (l.files && l.files[0]) {
        e.handleBgFile(l.files[0]);
      }
    });
  }
  if (e.bgResetBtn) {
    e.bgResetBtn.addEventListener("click", function() {
      e.uiBgEditGen += 1;
      e.uiPrefsEditGen += 1;
      e.bgPrefs.fileName = "";
      e.saveBgPrefs();
      e.applyCustomBgUrl(null, "");
      e.clearPersistedBgData();
      if (window.__catWallpaperStage && typeof window.__catWallpaperStage.onResetToDefault === "function") {
        window.__catWallpaperStage.onResetToDefault();
      }
      if (typeof api === "function") {
        clearRemoteWallpaper();
      }
      e.scheduleSyncUiPrefsToBackend(0);
      if (typeof showConsoleToast === "function") {
        showConsoleToast("已恢复默认背景");
      }
    });
  }
}
function createBiliTheme({ root: e, button: t, themeHubBtn: a, bgPopover: r, bgStyleTabs: l, bgColorToneTabs: o, themeModeSummary: s, frostedCardAlphaWrap: m, frostedPanelBlurWrap: p, simpleCardAlphaWrap: h, ccLiquidTierBar: S, ccLiquidSliders: i }) {
  const { getSavedColorTheme: n, getCurrentStyleMode: c } = createThemeReaders(e);
  function T() {
    var u = c();
    var C = u === "simple";
    var b = u === "frosted";
    var f = e.dataset.theme !== "light";
    const k = f ? "dark" : "light";
    const y = C || b;
    if (e.style.colorScheme !== k)
      e.style.colorScheme = k;
    var v = b ? "清透磨砂" : C ? "省电简洁" : "液态玻璃";
    var A = f ? "深色" : "浅色";
    if (t) {
      var G = "http://www.w3.org/2000/svg";
      var M = function(I) {
        return typeof document.createElementNS === "function" ? document.createElementNS(G, I) : document.createElement(I);
      };
      var d = M("svg");
      if (d.classList && d.classList.add)
        d.classList.add("lg-sf-ico");
      if (d.setAttribute) {
        d.setAttribute("viewBox", "0 0 24 24");
        d.setAttribute("fill", "none");
        d.setAttribute("stroke", "currentColor");
        d.setAttribute("stroke-width", "1.85");
        d.setAttribute("stroke-linecap", "round");
        d.setAttribute("stroke-linejoin", "round");
        d.setAttribute("aria-hidden", "true");
      }
      if (f) {
        var L = M("circle");
        if (L.setAttribute) {
          L.setAttribute("cx", "12");
          L.setAttribute("cy", "12");
          L.setAttribute("r", "4");
        }
        var F = M("path");
        if (F.setAttribute)
          F.setAttribute("d", "M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6");
        if (d.appendChild) {
          d.appendChild(L);
          d.appendChild(F);
        }
      } else {
        var w = M("path");
        if (w.setAttribute)
          w.setAttribute("d", "M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z");
        if (d.appendChild)
          d.appendChild(w);
      }
      if (typeof t.replaceChildren === "function")
        t.replaceChildren(d);
      else {
        t.textContent = "";
        if (t.appendChild)
          t.appendChild(d);
      }
      t.setAttribute("aria-pressed", String(f));
      t.setAttribute("aria-label", f ? "切换浅色模式" : "切换深色模式");
      t.title = f ? "切换到" + v + "浅色" : "切换到" + v + "深色";
    }
    if (a) {
      var U = Boolean(r && !r.hidden && !(r.classList && r.classList.contains("is-pop-closing")));
      a.classList.toggle("is-active", U);
      a.setAttribute("aria-expanded", String(U));
      a.title = "主题与界面设置（当前：" + v + " · " + A + "）";
    }
    if (s) {
      s.textContent = v + " · " + A;
    }
    if (m) {
      m.hidden = !b;
    }
    if (p) {
      p.hidden = !b;
    }
    if (h) {
      h.hidden = !C;
    }
    if (S) {
      S.hidden = y;
    }
    if (i) {
      i.hidden = y;
    }
    if (l) {
      var E = l.querySelectorAll("[data-style-mode]");
      for (var N = 0; N < E.length; N++) {
        var O = E[N].getAttribute("data-style-mode") === u;
        E[N].classList.toggle("is-active", O);
        E[N].setAttribute("aria-pressed", String(O));
      }
    }
    if (o) {
      var P = o.querySelectorAll("[data-color-tone]");
      for (var R = 0; R < P.length; R++) {
        var V = P[R].getAttribute("data-color-tone") === k;
        P[R].classList.toggle("is-active", V);
        P[R].setAttribute("aria-pressed", String(V));
      }
    }
    var _ = biliNode("lgTunerPop");
    if (y && _ && !_.hidden) {
      if (window.__lgPopover && typeof window.__lgPopover.close === "function") {
        window.__lgPopover.close(_, biliNode("lgTunerBtn"));
      } else {
        _.hidden = true;
      }
    }
  }
  return { getSavedColorTheme: n, getCurrentStyleMode: c, syncUi: T };
}
function createThemeReaders(e) {
  function t() {
    try {
      var r = localStorage.getItem("agy-hakimipara-theme");
      if (r === "light" || r === "google-light" || r === "google-frosted-light")
        return "light";
      if (r === "dark" || r === "google-dark" || r === "google-frosted-dark")
        return "dark";
    } catch (l) {
      globalThis.noteFallback?.("bilibili:lookup:getSavedColorTheme.getItem");
    }
    return e.dataset.theme === "dark" ? "dark" : "light";
  }
  function a() {
    var r = e.dataset.themeVariant || "";
    if (r === "google-frosted-dark" || r === "google-frosted-light")
      return "frosted";
    if (r === "google-dark" || r === "google-light")
      return "simple";
    return "liquid";
  }
  return { getSavedColorTheme: t, getCurrentStyleMode: a };
}
