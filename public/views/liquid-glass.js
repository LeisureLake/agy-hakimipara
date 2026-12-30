// ================= True Optical Liquid Glass Engine (WebGL Snell + BK7 Dispersion + SVG SDF Displacement + Jelly Spring) =================
const SAFE_VISUAL_CHILD_CLASSES = [
  'nav-icon',
  'nav-count',
  'nav-note',
  'ms-effort-head',
  'ms-effort-badge',
  'ob-mode-head',
  'lg-sf-ico',
  'mem-tab-badge',
  'v2-op-tab-pill',
  'pill',
  'meta',
];
// Normalize both local settings and imported 4.x preferences against the active defaults.
function createGlassPreferences(opts) {
  function clampOptFloat(v, lo, hi, digits, fb) {
    var n = Number(v);
    if (!Number.isFinite(n)) return fb;
    var c = Math.max(lo, Math.min(hi, n));
    var f = Math.pow(10, digits);
    return Math.round(c * f) / f;
  }
  function assignNormalizedOptics(src) {
    if (!src || typeof src !== 'object') return;
    if (src.refract !== undefined) opts.refract = clampOptFloat(src.refract, 0, 2.2, 2, opts.refract);
    if (src.disp !== undefined) opts.disp = clampOptFloat(src.disp, 0, 1.0, 2, opts.disp);
    if (src.rim !== undefined) opts.rim = clampOptFloat(src.rim, 0.0, 1.5, 2, opts.rim);
    if (src.svgScale !== undefined && Number.isFinite(Number(src.svgScale))) {
      opts.svgScale = Math.max(0, Math.min(48, Math.round(Number(src.svgScale))));
    }
    if (src.curvature !== undefined) opts.curvature = clampOptFloat(src.curvature, 0.4, 1.8, 2, opts.curvature);
    if (src.vibrancy !== undefined) opts.vibrancy = clampOptFloat(src.vibrancy, 0.8, 2.2, 2, opts.vibrancy);
    var rInfer = Number(src.refract);
    if (src.frost !== undefined) opts.frost = clampOptFloat(src.frost, 0, 16, 1, opts.frost);
    else if (src.refract !== undefined && Number.isFinite(rInfer)) opts.frost = rInfer < 1.33 ? 8 : rInfer < 1.58 ? 5 : 3;
    if (src.cardOpacity !== undefined && Number.isFinite(Number(src.cardOpacity))) {
      opts.cardOpacity = Math.max(10, Math.min(92, Math.round(Number(src.cardOpacity))));
    } else if (src.refract !== undefined && Number.isFinite(rInfer)) {
      opts.cardOpacity = rInfer < 1.33 ? 64 : rInfer < 1.58 ? 38 : 22;
    }
  }
  function getOpticsSnapshot() {
    return {
      refract: opts.refract,
      disp: opts.disp,
      rim: opts.rim,
      svgScale: opts.svgScale,
      curvature: opts.curvature,
      vibrancy: opts.vibrancy,
      frost: opts.frost,
      cardOpacity: opts.cardOpacity,
    };
  }
  return { clampOptFloat, assignNormalizedOptics, getOpticsSnapshot };
}
function readGlassEnvironment() {
  let reducedMotionMql = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reducedMotion = Boolean(reducedMotionMql && reducedMotionMql.matches);
  let reducedTransparencyMql = window.matchMedia ? window.matchMedia('(prefers-reduced-transparency: reduce)') : null;
  let reducedTransparency = Boolean(reducedTransparencyMql && reducedTransparencyMql.matches);
  if (reducedTransparency) document.documentElement.classList.add('lg-reduced-transparency');
  const env = { reducedMotion, reducedTransparency };
  function isReducedTransparencyActive() {
    return Boolean(env.reducedTransparency || document.documentElement.dataset.reducedTransparency === '1');
  }
  function isGoogleDarkTheme() {
    var v = document.documentElement.dataset.themeVariant;
    return typeof v === 'string' && v.startsWith('google-');
  }
  function hasCustomBgEnabled() {
    return document.documentElement.dataset.hasCustomBg === '1';
  }
  function isMagneticDisabled() {
    return isGoogleDarkTheme() || document.documentElement.dataset.noMagnetic === '1';
  }
  function isEmbeddedClientPanel() {
    return Boolean(window.__CAT_MCP_APP__ || (window.__CAT_SIDECAR__ && window.__CAT_SIDECAR__.embedded));
  }
  let hardwareConcurrency = (typeof navigator !== 'undefined' && Number(navigator.hardwareConcurrency)) || 0;
  let deviceMemory = (typeof navigator !== 'undefined' && Number(navigator.deviceMemory)) || 0;
  let isLowPowerHardware = Boolean(reducedMotion || (hardwareConcurrency > 0 && hardwareConcurrency <= 4) || (deviceMemory > 0 && deviceMemory <= 4));
  let powerMode = isLowPowerHardware ? 'low-power' : 'standard';
  if (isLowPowerHardware && document.documentElement && document.documentElement.dataset) {
    document.documentElement.dataset.lgPowerMode = 'low-power';
  }
  return Object.assign(env, {
    reducedMotionMql,
    reducedTransparencyMql,
    isReducedTransparencyActive,
    isGoogleDarkTheme,
    hasCustomBgEnabled,
    isMagneticDisabled,
    isEmbeddedClientPanel,
    hardwareConcurrency,
    deviceMemory,
    isLowPowerHardware,
    powerMode,
  });
}
const DEFAULT_OPTICS = {
  refract: 1.2,
  disp: 0.32,
  rim: 0.82,
  mag: 0.28,
  svgScale: 22,
  curvature: 1.0,
  vibrancy: 1.35,
  frost: 8,
  cardOpacity: 64,
};
// 三档实用液态玻璃阶梯（1. 标准 regular -> 2. 清透 clear -> 3. 棱镜 prism；移除不实用的全透 crystal 档，历史 crystal 自动平滑迁移至 prism）
const OPTICS_PRESETS = {
  regular: {
    refract: 1.2,
    disp: 0.32,
    rim: 0.82,
    svgScale: 22,
    curvature: 1.0,
    vibrancy: 1.35,
    frost: 8,
    cardOpacity: 64,
  },
  clear: {
    refract: 1.45,
    disp: 0.46,
    rim: 0.98,
    svgScale: 28,
    curvature: 1.18,
    vibrancy: 1.52,
    frost: 5,
    cardOpacity: 38,
  },
  prism: {
    refract: 1.72,
    disp: 0.64,
    rim: 1.16,
    svgScale: 34,
    curvature: 1.38,
    vibrancy: 1.72,
    frost: 3,
    cardOpacity: 22,
  },
};
const SPRING_SEL = 'button:not(:disabled):not(.ms-effort-pill):not(.live-tools-summary), .metric-link, .persona-item, .v2-preset-card, .tag';
function setCardSpotlightIfChanged(el, lx, ly, litO) {
  if (!el || !el.style) return;
  var qx = Math.round(lx / 6) * 6 + 'px';
  var qy = Math.round(ly / 6) * 6 + 'px';
  if (el.__lgLastLx !== qx) {
    el.__lgLastLx = qx;
    el.style.setProperty('--lx', qx);
  }
  if (el.__lgLastLy !== qy) {
    el.__lgLastLy = qy;
    el.style.setProperty('--ly', qy);
  }
  if (el.__lgLastLitO !== litO) {
    el.__lgLastLitO = litO;
    el.style.setProperty('--lit-o', litO);
  }
}
function isGlassScrolling() {
  return document.documentElement.classList && document.documentElement.classList.contains('is-lg-scrolling');
}
function syncGlassOpacity(rootStyle, opts, setRootOpticVar) {
  var surfAlpha = Math.max(0.1, Math.min(0.92, (Number(opts.cardOpacity) || 64) / 100));
  setRootOpticVar(rootStyle, '--lg-surface-alpha', surfAlpha.toFixed(3));
  setRootOpticVar(rootStyle, '--lg-surface-alpha-hi', Math.min(0.95, surfAlpha + 0.04).toFixed(3));
  setRootOpticVar(rootStyle, '--lg-surface-alpha-lo', Math.max(0.06, surfAlpha - 0.04).toFixed(3));
  setRootOpticVar(rootStyle, '--lg-surface-nested-alpha', Math.max(0.08, Math.min(0.62, surfAlpha * 0.56)).toFixed(3));
  setRootOpticVar(rootStyle, '--lg-popover-alpha', Math.max(0.28, Math.min(0.94, surfAlpha + 0.1)).toFixed(3));
}
function syncGlassFilters(
  rootStyle,
  embedded,
  { baseScale, satThumb, satFallback, satSegDrop, capBlurPx, satCap, pillBlurPx, satPill, barBlurPx, satBar, cardBlurPx, satCard, dockBlurPx, satDock },
  setRootOpticVar,
) {
  // v3.5.0-beta.73: 严禁在顶栏/底栏大胶囊 backdrop-filter 中挂载含 <feImage> 的 url(#lg-capsule-snell)（Chromium Skia 合成线程在输入框光标闪烁或点击局部重绘时会输出全黑底纹理导致胶囊变灰黑）；统一采用 100% 纯硬件 GPU Dual-Kawase + ::after 弧面折光环 + WebGL 7 波长折射
  var dockBaseChain = 'blur(' + dockBlurPx + 'px) saturate(' + (baseScale > 0 ? satDock : satFallback) + ')';
  var dockSnellChain = dockBaseChain;
  const active = baseScale > 0;
  if (embedded) {
    setRootOpticVar(rootStyle, '--lg-thumb-filter', active ? 'contrast(1.10) brightness(1.05) saturate(' + satThumb + ')' : 'saturate(' + satFallback + ')');
  } else {
    setRootOpticVar(
      rootStyle,
      '--lg-thumb-filter',
      active
        ? 'url(#lg-lens-thumb-filter) contrast(1.14) brightness(1.05) saturate(' + satThumb + ')'
        : 'contrast(1.08) brightness(1.04) saturate(' + satFallback + ')',
    );
  }
  setRootOpticVar(
    rootStyle,
    '--lg-seg-droplet-filter',
    active ? 'contrast(1.09) brightness(1.06) saturate(' + satSegDrop + ')' : 'saturate(' + satFallback + ')',
  );
  setRootOpticVar(rootStyle, '--lg-capsule-filter', 'blur(' + capBlurPx + 'px) saturate(' + (active ? satCap : satFallback) + ')');
  setRootOpticVar(rootStyle, '--lg-pill-filter', 'blur(' + pillBlurPx + 'px) saturate(' + (active ? satPill : satFallback) + ')');
  setRootOpticVar(rootStyle, '--lg-bar-filter', 'blur(' + barBlurPx + 'px) saturate(' + (active ? satBar : satFallback) + ')');
  setRootOpticVar(rootStyle, '--lg-dock-filter', dockBaseChain);
  setRootOpticVar(rootStyle, '--lg-snell-dock-filter', dockSnellChain);
  setRootOpticVar(rootStyle, '--lg-card-saturation', 'saturate(' + (active ? satCard : satFallback) + ')');
  setRootOpticVar(rootStyle, '--lg-card-filter', 'blur(' + cardBlurPx + 'px) saturate(' + (active ? satCard : satFallback) + ')');
}
function maskGlassItems(rec, visX, visY, visW, visH) {
  var nextMasked = new Set();
  var boxes = rec.itemBoxes;
  var cutWStr = Math.round(visW) + 'px';
  var cutHStr = Math.round(visH) + 'px';
  for (var ii = 0; ii < boxes.length; ii++) {
    var b = boxes[ii];
    var item = b.el;
    var overlaps = b.x < visX + visW - 0.5 && b.x + b.w > visX + 0.5 && b.y < visY + visH - 0.5 && b.y + b.h > visY + 0.5;
    if (overlaps) {
      nextMasked.add(item);
      if (!rec.maskedItems.has(item)) {
        rec.maskedItems.add(item);
        if (item.classList && item.classList.add) item.classList.add('is-lg-under-droplet');
      }
      if (item.style && item.style.setProperty) {
        var cutXStr = Math.round(visX - b.x) + 'px';
        var cutYStr = Math.round(visY - b.y) + 'px';
        if (b.cx !== cutXStr) {
          item.style.setProperty('--cut-x', cutXStr);
          b.cx = cutXStr;
        }
        if (b.cy !== cutYStr) {
          item.style.setProperty('--cut-y', cutYStr);
          b.cy = cutYStr;
        }
        if (b.cw !== cutWStr) {
          item.style.setProperty('--cut-w', cutWStr);
          b.cw = cutWStr;
        }
        if (b.ch !== cutHStr) {
          item.style.setProperty('--cut-h', cutHStr);
          b.ch = cutHStr;
        }
      }
    } else if (b.cx) {
      b.cx = '';
      b.cy = '';
      b.cw = '';
      b.ch = '';
    }
  }
  rec.maskedItems.forEach(function (oldIt) {
    if (!nextMasked.has(oldIt)) {
      if (oldIt.classList && oldIt.classList.remove) oldIt.classList.remove('is-lg-under-droplet');
      if (oldIt.style && oldIt.style.removeProperty) {
        oldIt.style.removeProperty('--cut-x');
        oldIt.style.removeProperty('--cut-y');
        oldIt.style.removeProperty('--cut-w');
        oldIt.style.removeProperty('--cut-h');
      }
      rec.maskedItems.delete(oldIt);
    }
  });
}
{
  const env = readGlassEnvironment();
  const optics = typeof configureGlassOptics === 'function' ? configureGlassOptics(env) : null;
  const opts = optics?.opts ?? DEFAULT_OPTICS;
  const springs = typeof bindGlassSprings === 'function' ? bindGlassSprings(env) : null;
  optics?.bindTuner();
  const ptrClient = springs?.ptrClient ?? {
    x: window.innerWidth * 0.4,
    y: window.innerHeight * 0.3,
    active: 0,
  };
  const {
    reducedMotionMql,
    reducedTransparencyMql,
    isReducedTransparencyActive,
    isGoogleDarkTheme,
    hasCustomBgEnabled,
    isMagneticDisabled,
    hardwareConcurrency,
    deviceMemory,
    isLowPowerHardware,
    powerMode,
  } = env;
  // ── 4. WebGL 真光路七步渲染器（Auroraqua 极光流体 FBO + Cyt-56 Snell 折射 & BK7 色散）──
  const candidate = document.getElementById('lgWebglCanvas');
  if (candidate) {
    const canvas = candidate;
    const context = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (context) {
      const gl = context;
      canvas.addEventListener(
        'webglcontextlost',
        function (ev) {
          ev.preventDefault();
          document.documentElement.classList.remove('lg-webgl-on');
        },
        false,
      );
      let __lgShaders = window.__lgOpticsMath || {};
      let VS_FULL = __lgShaders.VS_FULL;
      let FS_AURORA = __lgShaders.FS_AURORA;
      let VS_LENS = __lgShaders.VS_LENS;
      let FS_LENS = __lgShaders.FS_LENS;
      let FS_WALLPAPER = __lgShaders.FS_WALLPAPER;
      let createProg = function (vsSrc, fsSrc) {
        return __lgShaders.createProg ? __lgShaders.createProg(gl, vsSrc, fsSrc) : null;
      };
      const progBg = createProg(VS_FULL, FS_AURORA);
      const progWp = createProg(VS_FULL, FS_WALLPAPER);
      const progLens = createProg(VS_LENS, FS_LENS);
      if (progBg && progLens) {
        document.documentElement.classList.add('lg-webgl-on');
        let quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
        let bgTex = gl.createTexture();
        let wpTex = gl.createTexture();
        let bgFbo = gl.createFramebuffer();
        let fboW = 0,
          fboH = 0,
          cssW = 0,
          cssH = 0,
          dpr = 1;
        let wpLoadedSrc = '';
        let wpNatW = 0,
          wpNatH = 0,
          wpTexReady = false;
        let uWpTex = progWp ? gl.getUniformLocation(progWp, 'uWpTex') : null;
        let uWpRes = progWp ? gl.getUniformLocation(progWp, 'uRes') : null;
        let uWpSize = progWp ? gl.getUniformLocation(progWp, 'uWpSize') : null;
        let uWpFitContain = progWp ? gl.getUniformLocation(progWp, 'uFitContain') : null;
        let uWpScrim = progWp ? gl.getUniformLocation(progWp, 'uScrim') : null;
        let uWpDark = progWp ? gl.getUniformLocation(progWp, 'uDark') : null;
        function syncCustomWallpaperTexture() {
          const rootEl = document.documentElement;
          const rootData = rootEl?.dataset;
          if (!progWp || !hasCustomBgEnabled() || isGoogleDarkTheme() || isReducedTransparencyActive()) {
            if (rootData?.lgWebglWp) delete rootData.lgWebglWp;
            return false;
          }
          var bgVideo = document.getElementById('customBgVideo');
          var bgWeb = document.getElementById('customBgWebFrame');
          if ((bgVideo && !bgVideo.hidden) || (bgWeb && !bgWeb.hidden)) {
            wpTexReady = false;
            wpLoadedSrc = '';
            if (rootData?.lgWebglWp) delete rootData.lgWebglWp;
            return false;
          }
          var bgImg = document.getElementById('customBgImg');
          var src = bgImg ? String(bgImg.currentSrc || (bgImg.getAttribute && bgImg.getAttribute('src')) || bgImg.src || '') : '';
          if (!bgImg || bgImg.hidden || !src || !bgImg.complete || !(bgImg.naturalWidth > 0) || !(bgImg.naturalHeight > 0)) {
            if (rootData?.lgWebglWp) delete rootData.lgWebglWp;
            return false;
          }
          if (src !== wpLoadedSrc || !wpTexReady) {
            try {
              gl.bindTexture(gl.TEXTURE_2D, wpTex);
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bgImg);
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              wpLoadedSrc = src;
              wpNatW = bgImg.naturalWidth;
              wpNatH = bgImg.naturalHeight;
              wpTexReady = true;
            } catch (_wpErr) {
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
              wpTexReady = false;
              if (rootData?.lgWebglWp) delete rootData.lgWebglWp;
              return false;
            }
          }
          if (rootData && rootData.lgWebglWp !== '1') {
            rootEl.dataset.lgWebglWp = '1';
          }
          return true;
        }
        let GL_FRAME_INTERVAL_MS = 42;
        let GL_IDLE_FREEZE_MS = 12000;
        let wpCanvasCleared = false;
        function syncCanvasSize() {
          dpr = Math.min(window.devicePixelRatio || 1, 1.0);
          var nw = Math.max(1, window.innerWidth);
          var nh = Math.max(1, window.innerHeight);
          var pw = Math.round(nw * dpr);
          var ph = Math.round(nh * dpr);
          if (pw === fboW && ph === fboH) return;
          cssW = nw;
          cssH = nh;
          fboW = pw;
          fboH = ph;
          wpCanvasCleared = false;
          canvas.width = pw;
          canvas.height = ph;
          gl.bindTexture(gl.TEXTURE_2D, bgTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.bindFramebuffer(gl.FRAMEBUFFER, bgFbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bgTex, 0);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        syncCanvasSize();
        window.addEventListener('resize', syncCanvasSize, { passive: true });
        let uBgTime = gl.getUniformLocation(progBg, 'uTime');
        let uBgDark = gl.getUniformLocation(progBg, 'uDark');
        let uBgRes = gl.getUniformLocation(progBg, 'uRes');
        let uLnTex = gl.getUniformLocation(progLens, 'uTex');
        let uLnRes = gl.getUniformLocation(progLens, 'uRes');
        let uLnC = gl.getUniformLocation(progLens, 'uC');
        let uLnH = gl.getUniformLocation(progLens, 'uH');
        let uLnPtr = gl.getUniformLocation(progLens, 'uPtr');
        let uLnRad = gl.getUniformLocation(progLens, 'uRad');
        let uLnRefract = gl.getUniformLocation(progLens, 'uRefract');
        let uLnDisp = gl.getUniformLocation(progLens, 'uDisp');
        let uLnRim = gl.getUniformLocation(progLens, 'uRim');
        let uLnMag = gl.getUniformLocation(progLens, 'uMag');
        let uLnDark = gl.getUniformLocation(progLens, 'uDark');
        let uLnCurv = gl.getUniformLocation(progLens, 'uCurvature');
        let uLnVib = gl.getUniformLocation(progLens, 'uVibrancy');
        let startT = performance.now();
        let lastGlDraw = 0;
        let glRaf = 0;
        function drawWebglFrame(now) {
          lastGlDraw = now;
          syncCanvasSize();
          var isDark = document.documentElement.dataset.theme === 'dark' ? 1.0 : 0.0;
          var elapsed = env.reducedMotion ? 2.5 : (now - startT) * 0.001;
          var useCustomWp = syncCustomWallpaperTexture();
          var panels = [];
          // 仅对 position: fixed 且不随页面滚动的面板（侧边坞与显式标记 .lg-fixed-lens 的固定浮层，上限 4 块）在底层 WebGL 画布绘制 7 波长光谱折射透镜；
          // sticky 顶栏/底栏与滚动卡片走 Chromium SVG RGB 色散 backdrop-filter，保证滚动零拖影。
          var sb = document.querySelector('.sidebar');
          var extraFixed = document.querySelectorAll ? document.querySelectorAll('.lg-fixed-lens') : [];
          for (var fi = 0; fi < extraFixed.length && panels.length < 4; fi++) {
            var fxEl = extraFixed[fi];
            if (fxEl && fxEl !== sb && !fxEl.hidden && window.getComputedStyle(fxEl).position === 'fixed' && fxEl.getClientRects().length > 0) {
              var fxRad = parseFloat(window.getComputedStyle(fxEl).borderTopLeftRadius) || 24;
              panels.push({ el: fxEl, rad: Math.min(48, Math.max(12, fxRad)), mag: 0.14 });
            }
          }
          if (useCustomWp && panels.length === 0) {
            if (!wpCanvasCleared) {
              gl.bindFramebuffer(gl.FRAMEBUFFER, null);
              gl.viewport(0, 0, fboW, fboH);
              gl.clearColor(0.0, 0.0, 0.0, 0.0);
              gl.clear(gl.COLOR_BUFFER_BIT);
              wpCanvasCleared = true;
            }
            return;
          }
          wpCanvasCleared = false;
          gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          // Pass 1: 默认渲染 Tahoe 高色度丝绸极光至 bgFbo 与屏幕；自定义壁纸模式下将 #customBgImg 按 cover/contain + scrim 采样进 bgFbo，主屏清空为全透明透出底层高清壁纸
          gl.disable(gl.BLEND);
          if (useCustomWp) {
            var rootDs = document.documentElement.dataset || {};
            var fitContain = rootDs.customBgFit === 'contain' ? 1.0 : 0.0;
            var rawScrim = parseFloat(
              (document.documentElement.style && document.documentElement.style.getPropertyValue('--custom-bg-scrim-alpha')) ||
                (window.getComputedStyle ? window.getComputedStyle(document.documentElement).getPropertyValue('--custom-bg-scrim-alpha') : ''),
            );
            var scrimVal = Number.isFinite(rawScrim) ? rawScrim : 0.28;
            gl.useProgram(progWp);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, wpTex);
            gl.uniform1i(uWpTex, 0);
            gl.uniform2f(uWpRes, fboW, fboH);
            gl.uniform2f(uWpSize, wpNatW, wpNatH);
            gl.uniform1f(uWpFitContain, fitContain);
            gl.uniform1f(uWpScrim, scrimVal);
            gl.uniform1f(uWpDark, isDark);
            gl.bindFramebuffer(gl.FRAMEBUFFER, bgFbo);
            gl.viewport(0, 0, fboW, fboH);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, fboW, fboH);
            gl.clearColor(0.0, 0.0, 0.0, 0.0);
            gl.clear(gl.COLOR_BUFFER_BIT);
          } else {
            gl.useProgram(progBg);
            gl.uniform1f(uBgTime, elapsed);
            gl.uniform1f(uBgDark, isDark);
            gl.uniform2f(uBgRes, fboW, fboH);
            gl.bindFramebuffer(gl.FRAMEBUFFER, bgFbo);
            gl.viewport(0, 0, fboW, fboH);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, fboW, fboH);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
          }
          if (panels.length === 0) return;
          // Pass 2: 采集关键导航与指标透镜面板（最多 8 块，严格守住 60fps 预算），逐块执行 Snell 折射 + BK7 色散绘制
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.useProgram(progLens);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, bgTex);
          gl.uniform1i(uLnTex, 0);
          gl.uniform2f(uLnRes, fboW, fboH);
          gl.uniform2f(uLnPtr, ptrClient.x * dpr, ptrClient.y * dpr);
          gl.uniform1f(uLnRefract, opts.refract);
          gl.uniform1f(uLnDisp, 0.0);
          gl.uniform1f(uLnRim, opts.rim);
          gl.uniform1f(uLnDark, isDark);
          gl.uniform1f(uLnCurv, opts.curvature);
          gl.uniform1f(uLnVib, opts.vibrancy);
          for (var j = 0; j < panels.length; j++) {
            var item = panels[j];
            var rect = item.el.getBoundingClientRect();
            if (rect.bottom < 0 || rect.top > cssH || rect.right < 0 || rect.left > cssW || rect.width < 12) continue;
            var cx = (rect.left + rect.width * 0.5) * dpr;
            var cy = (rect.top + rect.height * 0.5) * dpr;
            var hx = rect.width * 0.5 * dpr;
            var hy = rect.height * 0.5 * dpr;
            gl.uniform1f(uLnRefract, opts.refract * (item.refractGain || 1.0));
            gl.uniform1f(uLnDisp, 0.0);
            gl.uniform2f(uLnC, cx, cy);
            gl.uniform2f(uLnH, hx, hy);
            gl.uniform1f(uLnRad, item.rad * dpr);
            gl.uniform1f(uLnMag, item.mag);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
          }
        }
        let isWindowFocused = typeof document.hasFocus === 'function' ? Boolean(document.hasFocus()) : true;
        let isContentSkipped = false;
        let isIdleFrozen = false;
        let idleFreezeTimer = 0;
        let hasStaticFrameDrawn = false;
        let lastStaticTheme = '';
        function syncIdleHtmlClass() {
          var shouldMarkIdle = Boolean(document.hidden || !isWindowFocused || isIdleFrozen);
          document.documentElement.classList.toggle('cat-window-idle', shouldMarkIdle);
        }
        function clearIdleFreezeTimer() {
          if (idleFreezeTimer) {
            clearTimeout(idleFreezeTimer);
            idleFreezeTimer = 0;
          }
        }
        function armIdleFreezeTimer() {
          clearIdleFreezeTimer();
          if (document.hidden || !isWindowFocused || isGoogleDarkTheme() || hasCustomBgEnabled() || isReducedTransparencyActive() || env.reducedMotion) {
            return;
          }
          idleFreezeTimer = setTimeout(function () {
            idleFreezeTimer = 0;
            isIdleFrozen = true;
            syncEngineWithThemeVariant();
          }, GL_IDLE_FREEZE_MS);
        }
        function isWebglSurfaceHidden() {
          if (isGoogleDarkTheme() || document.hidden || isReducedTransparencyActive() || isContentSkipped) return true;
          if (hasCustomBgEnabled()) {
            return !syncCustomWallpaperTexture();
          }
          if (document.documentElement.dataset && document.documentElement.dataset.lgWebglWp) {
            delete document.documentElement.dataset.lgWebglWp;
          }
          return false;
        }
        function shouldPauseWebglLoop() {
          // 自定义静态壁纸无需 24fps 持续时间循环（空闲 rAF 严格为 0），仅在图片加载/窗口缩放/指针掠过玻璃坞/参数变更时单帧同步重绘
          return Boolean(isWebglSurfaceHidden() || hasCustomBgEnabled() || !isWindowFocused || isIdleFrozen || env.reducedMotion);
        }
        let lastCustomWpDrawTs = 0;
        // Keep the last composited background while the sidebar moves. The existing
        // frame loop stays scheduled so cancellation and spring settling resume it.
        function sidebarInMotion() {
          return (
            window.__lgNavDragging ||
            document.documentElement.dataset.sidebarDragging === '1' ||
            document.getElementById('mainNav')?.classList.contains('is-nav-live')
          );
        }
        function drawCustomWpLensNow(force) {
          if (!hasCustomBgEnabled() || isWebglSurfaceHidden()) return;
          var nowTs = performance.now();
          if (!force && (sidebarInMotion() || (lastCustomWpDrawTs > 0 && nowTs - lastCustomWpDrawTs < 28))) return;
          lastCustomWpDrawTs = nowTs;
          drawWebglFrame(nowTs);
          hasStaticFrameDrawn = true;
          lastStaticTheme = String(document.documentElement.dataset.theme || 'light') + '|wp:' + wpLoadedSrc;
        }
        function ensureStaticFrameIfNeeded() {
          if (isWebglSurfaceHidden()) return;
          if (hasCustomBgEnabled()) {
            drawCustomWpLensNow(true);
            return;
          }
          var curTheme = String(document.documentElement.dataset.theme || 'light');
          if (!hasStaticFrameDrawn || lastStaticTheme !== curTheme) {
            drawWebglFrame(performance.now());
            hasStaticFrameDrawn = true;
            lastStaticTheme = curTheme;
          }
        }
        let webglYieldUntil = 0;
        window.__lgYieldWebglForTransition = function (ms) {
          var dur = Math.max(0, Math.min(600, Number(ms) || 210));
          var nowTs = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
          var until = nowTs + dur;
          if (until > webglYieldUntil) webglYieldUntil = until;
        };
        function renderFrame(now) {
          if (isGoogleDarkTheme() || document.hidden) {
            glRaf = 0;
            return;
          }
          if (shouldPauseWebglLoop()) {
            glRaf = 0;
            return;
          }
          glRaf = requestAnimationFrame(renderFrame);
          if (webglYieldUntil > 0 && now < webglYieldUntil) return;
          if (lastGlDraw > 0 && now - lastGlDraw < GL_FRAME_INTERVAL_MS) return;
          if (hasStaticFrameDrawn && sidebarInMotion()) return;
          drawWebglFrame(now);
          hasStaticFrameDrawn = true;
          lastStaticTheme = String(document.documentElement.dataset.theme || 'light');
        }
        window.__lgRenderNow = function () {
          if (isWebglSurfaceHidden()) return;
          drawWebglFrame(performance.now());
          hasStaticFrameDrawn = true;
          lastStaticTheme = String(document.documentElement.dataset.theme || 'light');
        };
        window.__lgWakeWebglOnce = function () {
          if (isWebglSurfaceHidden() || isGoogleDarkTheme() || document.hidden) return;
          if (hasCustomBgEnabled()) {
            drawCustomWpLensNow(true);
            return;
          }
          lastGlDraw = 0;
          if (!glRaf) glRaf = requestAnimationFrame(renderFrame);
        };
        function syncEngineWithThemeVariant() {
          if (isMagneticDisabled()) {
            springs?.resetAllSprings();
          }
          syncIdleHtmlClass();
          if (shouldPauseWebglLoop()) {
            if (document.hidden || !isWindowFocused || isGoogleDarkTheme()) {
              springs?.clearLitHighlights();
            }
            if (glRaf) {
              cancelAnimationFrame(glRaf);
              glRaf = 0;
            }
            clearIdleFreezeTimer();
            ensureStaticFrameIfNeeded();
          } else {
            if (!idleFreezeTimer) armIdleFreezeTimer();
            if (!glRaf) {
              glRaf = requestAnimationFrame(renderFrame);
            }
          }
        }
        function onUserInteraction(ev) {
          var evtType = ev && ev.type ? String(ev.type) : '';
          if (!isWindowFocused && (evtType === 'pointermove' || evtType === 'wheel' || evtType === 'scroll')) {
            return;
          }
          if (!isWindowFocused && (evtType === 'pointerdown' || evtType === 'keydown' || evtType === 'touchstart')) {
            isWindowFocused = true;
          }
          if (!isWindowFocused || document.hidden) return;
          var wasFrozen = isIdleFrozen;
          isIdleFrozen = false;
          armIdleFreezeTimer();
          if (hasCustomBgEnabled() && evtType === 'pointermove') {
            if (document.querySelector && document.querySelector('.lg-fixed-lens')) {
              drawCustomWpLensNow(false);
            }
          }
          if (wasFrozen) {
            syncEngineWithThemeVariant();
          }
        }
        window.__lgSyncWallpaperSurface = syncEngineWithThemeVariant;
        window.addEventListener('focus', function () {
          isWindowFocused = true;
          isIdleFrozen = false;
          armIdleFreezeTimer();
          syncEngineWithThemeVariant();
        });
        window.addEventListener('blur', function () {
          isWindowFocused = false;
          if (springs?.hasActiveSprings()) {
            springs?.resetAllSprings();
          }
          syncEngineWithThemeVariant();
        });
        ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(function (evt) {
          window.addEventListener(evt, onUserInteraction, { passive: true });
        });
        if (canvas && typeof canvas.addEventListener === 'function') {
          canvas.addEventListener('contentvisibilityautostatechange', function (ev) {
            isContentSkipped = Boolean(ev && ev.skipped);
            syncEngineWithThemeVariant();
          });
        }
        if (reducedMotionMql) {
          var onMotionPrefChange = function (e) {
            env.reducedMotion = Boolean(e && e.matches);
            document.documentElement.classList.toggle('spring-reduced-motion', env.reducedMotion);
            syncEngineWithThemeVariant();
          };
          if (typeof reducedMotionMql.addEventListener === 'function') {
            reducedMotionMql.addEventListener('change', onMotionPrefChange);
          } else if (typeof reducedMotionMql.addListener === 'function') {
            reducedMotionMql.addListener(onMotionPrefChange);
          }
        }
        if (reducedTransparencyMql) {
          var onTransPrefChange = function (e) {
            env.reducedTransparency = Boolean(e && e.matches);
            document.documentElement.classList.toggle('lg-reduced-transparency', env.reducedTransparency);
            syncEngineWithThemeVariant();
          };
          if (typeof reducedTransparencyMql.addEventListener === 'function') {
            reducedTransparencyMql.addEventListener('change', onTransPrefChange);
          } else if (typeof reducedTransparencyMql.addListener === 'function') {
            reducedTransparencyMql.addListener(onTransPrefChange);
          }
        }
        armIdleFreezeTimer();
        syncEngineWithThemeVariant();
        document.addEventListener('visibilitychange', function () {
          if (!document.hidden && isWindowFocused) {
            isIdleFrozen = false;
            armIdleFreezeTimer();
          }
          syncEngineWithThemeVariant();
        });
        let customBgImgNode = document.getElementById('customBgImg');
        if (customBgImgNode && typeof customBgImgNode.addEventListener === 'function') {
          customBgImgNode.addEventListener('load', function () {
            wpLoadedSrc = '';
            syncEngineWithThemeVariant();
            drawCustomWpLensNow(true);
          });
        }
        window.addEventListener(
          'resize',
          function () {
            if (hasCustomBgEnabled()) drawCustomWpLensNow(true);
          },
          { passive: true },
        );
        if (typeof MutationObserver === 'function') {
          new MutationObserver(syncEngineWithThemeVariant).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme-variant', 'data-no-magnetic', 'data-has-custom-bg', 'data-custom-bg-fit', 'data-reduced-transparency', 'data-theme'],
          });
        }
        window.HakimiLiquidGlass = Object.assign(window.HakimiLiquidGlass || {}, {
          getPowerProfile: function () {
            return {
              lowPower: isLowPowerHardware,
              hardwareConcurrency: hardwareConcurrency,
              deviceMemory: deviceMemory,
              reducedMotion: env.reducedMotion,
              powerMode: powerMode,
            };
          },
        });
      }
    }
  }
}
