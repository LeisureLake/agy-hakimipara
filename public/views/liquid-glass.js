// ================= True Optical Liquid Glass Engine (WebGL Snell + BK7 Dispersion + SVG SDF Displacement + Jelly Spring) =================
(function initTrueLiquidGlassEngine() {
  var reducedMotionMql = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var reducedMotion = Boolean(reducedMotionMql && reducedMotionMql.matches);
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
  var opts = { refract: 1.20, disp: 0.32, rim: 0.82, mag: 0.28, svgScale: 22 };
  try {
    var savedOpts = JSON.parse(localStorage.getItem('agy-hakimi-optics') || 'null');
    if (savedOpts && typeof savedOpts === 'object') {
      if (Number.isFinite(Number(savedOpts.refract))) opts.refract = Number(savedOpts.refract);
      if (Number.isFinite(Number(savedOpts.disp))) opts.disp = Number(savedOpts.disp);
      if (Number.isFinite(Number(savedOpts.rim))) opts.rim = Number(savedOpts.rim);
      if (Number.isFinite(Number(savedOpts.svgScale))) opts.svgScale = Number(savedOpts.svgScale);
    }
  } catch (e) {}

  // ── 1. 多比例各向同性解析圆角矩形 SDF 位移贴图 + RGB 三通道色散 SVG 滤镜管线（源自 Kyant0 LiquidGlass 光学模型）──
  var cachedSdfMaps = null;
  function generateAnalyticalSdfMapUrl(w, h, rRatio, depthMix) {
    var cvs = document.createElement('canvas');
    cvs.width = w; cvs.height = h;
    var ctx = cvs.getContext('2d');
    if (!ctx) return '';
    var imgData = ctx.createImageData(w, h);
    var data = imgData.data;
    var bx = w * 0.5;
    var by = h * 0.5;
    var minHalf = Math.min(bx, by);
    var inset = Math.max(1.5, minHalf * 0.06);
    var innerMin = Math.max(2.0, minHalf - inset);
    var r = Math.max(1.5, Math.min(innerMin, innerMin * rRatio));
    var hx = (bx - inset) - r;
    var hy = (by - inset) - r;
    var band = Math.max(4.0, innerMin * 0.62);
    var rawDx = new Float32Array(w * h);
    var rawDy = new Float32Array(w * h);
    var maxAbs = 0.001;
    for (var y = 0; y < h; y++) {
      var py = (y + 0.5) - by;
      var sy = py >= 0 ? 1 : -1;
      var qy = Math.abs(py) - hy;
      for (var x = 0; x < w; x++) {
        var px = (x + 0.5) - bx;
        var sx = px >= 0 ? 1 : -1;
        var qx = Math.abs(px) - hx;
        var mx = qx > 0 ? qx : 0;
        var my = qy > 0 ? qy : 0;
        var outL = Math.hypot(mx, my);
        var inMax = Math.min(Math.max(qx, qy), 0);
        var d = outL + inMax - r;
        // 解析 SDF 梯度法线（消除长宽比悬殊时的转角拉伸伪影）
        var gx = 0, gy = 0;
        if (outL > 0.0001) {
          gx = sx * (mx / outL);
          gy = sy * (my / outL);
        } else if (qx > qy) {
          gx = sx;
        } else {
          gy = sy;
        }
        // Kyant circleMap 球面曲率轮廓: 1 - sqrt(1 - u^2)，中心平坦零畸变，边缘强折射弯曲
        var u = Math.max(0, Math.min(1, 1 + d / band));
        var circleFactor = 1 - Math.sqrt(Math.max(0, 1 - u * u));
        var feather = 1;
        if (d > 0) {
          var ft = Math.max(0, Math.min(1, 1 - d / Math.max(inset, 1)));
          feather = ft * ft * (3 - 2 * ft);
        }
        var mag = circleFactor * feather;
        var rx = px / Math.max(bx, 1);
        var ry = py / Math.max(by, 1);
        var dx = -((1 - depthMix) * gx + depthMix * rx) * mag;
        var dy = -((1 - depthMix) * gy + depthMix * ry) * mag;
        var idx = y * w + x;
        rawDx[idx] = dx;
        rawDy[idx] = dy;
        var m = Math.max(Math.abs(dx), Math.abs(dy));
        if (m > maxAbs) maxAbs = m;
      }
    }
    for (var i = 0; i < w * h; i++) {
      var rCh = Math.round(Math.max(0, Math.min(1, (rawDx[i] / maxAbs) * 0.5 + 0.5)) * 255);
      var gCh = Math.round(Math.max(0, Math.min(1, (rawDy[i] / maxAbs) * 0.5 + 0.5)) * 255);
      var p = i * 4;
      data[p] = rCh;
      data[p + 1] = gCh;
      data[p + 2] = 128;
      data[p + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    return cvs.toDataURL('image/png');
  }
  function setFeImageHref(id, url) {
    if (!url) return;
    var el = document.getElementById(id);
    if (!el) return;
    el.setAttribute('href', url);
    el.setAttributeNS('http://www.w3.org/1999/xlink', 'href', url);
  }
  function setChromaticTripletScale(idR, idG, idB, baseScale, chroma) {
    var gVal = Math.max(0, baseScale);
    var rVal = Math.max(0, gVal * (1 - chroma));
    var bVal = Math.max(0, gVal * (1 + chroma));
    var elR = document.getElementById(idR);
    var elG = document.getElementById(idG);
    var elB = document.getElementById(idB);
    if (elR) elR.setAttribute('scale', rVal.toFixed(2));
    if (elG) elG.setAttribute('scale', gVal.toFixed(2));
    if (elB) elB.setAttribute('scale', bVal.toFixed(2));
  }
  function buildCapsuleDisplacementMap(scaleOverride) {
    try {
      var imgEl = document.getElementById('lgDispImg');
      var dispEl = document.getElementById('lgDispNode');
      if (!imgEl || !dispEl) return;
      if (!cachedSdfMaps) {
        cachedSdfMaps = {
          pill: generateAnalyticalSdfMapUrl(192, 96, 0.94, 0.24),
          bar: generateAnalyticalSdfMapUrl(320, 48, 0.94, 0.16),
          card: generateAnalyticalSdfMapUrl(160, 200, 0.24, 0.20)
        };
        setFeImageHref('lgDispImg', cachedSdfMaps.pill);
        setFeImageHref('lgDispImgBar', cachedSdfMaps.bar);
        setFeImageHref('lgDispImgCard', cachedSdfMaps.card);
      }
      var baseScale = Number(scaleOverride !== undefined ? scaleOverride : opts.svgScale);
      if (!Number.isFinite(baseScale)) baseScale = 22;
      var chroma = Math.max(0, Math.min(0.65, opts.disp * 0.68));
      setChromaticTripletScale('lgDispNodeR', 'lgDispNode', 'lgDispNodeB', baseScale * 0.84, chroma);
      setChromaticTripletScale('lgDispBarR', 'lgDispBarG', 'lgDispBarB', baseScale, chroma);
      setChromaticTripletScale('lgDispCardR', 'lgDispCardG', 'lgDispCardB', baseScale * 0.82, chroma);
      // Chromium 支持 url(#id) 复合滤镜；按胶囊、宽横栏、浮层卡片比例分别写入 CSS 光学变量
      if (window.CSS && CSS.supports && CSS.supports('backdrop-filter', 'url(#lg-disp-capsule) blur(4px)')) {
        var rootStyle = document.documentElement.style;
        var active = baseScale > 0;
        rootStyle.setProperty(
          '--lg-capsule-filter',
          active
            ? 'url(#lg-disp-capsule) blur(6px) contrast(1.14) brightness(1.04) saturate(1.55)'
            : 'blur(24px) saturate(190%)'
        );
        rootStyle.setProperty(
          '--lg-pill-filter',
          active
            ? 'url(#lg-disp-capsule) blur(5px) contrast(1.15) brightness(1.06) saturate(1.65)'
            : 'blur(16px) saturate(195%) brightness(1.10)'
        );
        rootStyle.setProperty(
          '--lg-bar-filter',
          active
            ? 'url(#lg-lens-bar) blur(8px) contrast(1.13) brightness(1.04) saturate(1.55)'
            : 'blur(24px) saturate(190%)'
        );
        rootStyle.setProperty(
          '--lg-card-filter',
          active
            ? 'url(#lg-lens-card) blur(16px) contrast(1.10) brightness(1.04) saturate(1.75)'
            : 'blur(22px) saturate(185%) brightness(1.04)'
        );
      }
    } catch (e) {}
  }
  buildCapsuleDisplacementMap(opts.svgScale);

  // ── 2. 轮廓体积光（Volumetric Light）+ 真二阶胡克定律弹簧引擎（2nd-Order Hooke's Law Spring）+ 邻板互照 ──
  if (reducedMotion) {
    document.documentElement.classList.add('spring-reduced-motion');
  }
  var vlWrap = document.getElementById('lgVolumetric');
  function emitVolumetricLight(btn) {
    if (reducedMotion || isGoogleDarkTheme() || !vlWrap || !btn || !btn.getBoundingClientRect) return;
    var r = btn.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    vlWrap.style.left = Math.round(r.left + r.width / 2) + 'px';
    vlWrap.style.top = Math.round(r.top + r.height / 2) + 'px';
    var sx = Math.max(0.18, (r.width * 2.6) / 900).toFixed(3);
    var sy = Math.max(0.14, (r.height * 2.6) / 900).toFixed(3);
    vlWrap.style.transform = 'scale(' + sx + ',' + sy + ')';
    vlWrap.classList.remove('is-playing');
    void vlWrap.offsetWidth;
    vlWrap.classList.add('is-playing');
  }

  // 二阶欠阻尼胡克弹簧求解器：统一赋能左侧导航与右侧全部按钮、模式选择卡、基座模型卡、指标链接卡、预设卡、人格项及开关
  var SPRING_SEL = 'button:not(:disabled):not(.ms-effort-pill):not(.live-tools-summary), .metric-link, .persona-item, .tag, input[type="checkbox"]:not(:disabled)';
  var SPRING_CARD_BTN_SEL = '.mode-row > button, .ms-model-card, .metric-link, .ob-preset-card, .ob-mode-tabs > button, .persona-item';
  var CARD_EASE_OUT_SEL = '.card, .ms-effort-pill, .v2-tool-item';
  function isCardEaseElement(el) {
    return Boolean(el && el.matches && el.matches(CARD_EASE_OUT_SEL));
  }
  var springStates = new WeakMap();
  var activeSprings = new Set();
  var springRaf = 0;
  var springLastT = 0;
  var hoveredSpringEl = null;

  function getSpringProfile(el) {
    if (el.tagName === 'INPUT' && el.type === 'checkbox') {
      return {
        k: 540, c: 16.5,
        hover: { tx: 0, ty: -1.0, sx: 1.07, sy: 1.07, magX: 0, magY: 0 },
        hoverKick: { vy: -18, vsx: 0.25, vsy: 0.25 },
        press: { tx: 0, ty: 0.9, sx: 1.16, sy: 0.84 },
        downVel: { vx: 0, vy: 32, vsx: 1.35, vsy: -1.95 },
        upVel: { vx: 0, vy: -46, vsx: -1.85, vsy: 2.85 }
      };
    }
    if (el.classList && el.classList.contains('nav-item')) {
      return {
        k: 480, c: 17.8,
        hover: { tx: 4.5, ty: 0, sx: 1.025, sy: 1.025, magX: 2.2, magY: 1.4 },
        hoverKick: { vy: -16, vsx: 0.24, vsy: 0.24 },
        press: { tx: 2.0, ty: 1.0, sx: 0.962, sy: 0.930 },
        downVel: { vx: -22, vy: 26, vsx: -0.95, vsy: -1.35 },
        upVel: { vx: 78, vy: -28, vsx: 1.65, vsy: 2.05 }
      };
    }
    if (el.classList && el.classList.contains('aq-select-option')) {
      return {
        k: 520, c: 14.8,
        hover: { tx: 2.0, ty: -0.6, sx: 1.022, sy: 1.036, magX: 1.4, magY: 1.2 },
        hoverKick: { vy: -18, vsx: 0.24, vsy: 0.38 },
        press: { tx: 1.0, ty: 1.4, sx: 1.032, sy: 0.925 },
        downVel: { vx: 0, vy: 46, vsx: 0.72, vsy: -1.95 },
        upVel: { vx: 24, vy: -96, vsx: -0.82, vsy: 2.75 }
      };
    }
    if (el.classList && el.classList.contains('aq-select-trigger')) {
      return {
        k: 510, c: 15.6,
        hover: { tx: 0, ty: -1.2, sx: 1.018, sy: 1.024, magX: 1.5, magY: 1.2 },
        hoverKick: { vy: -20, vsx: 0.22, vsy: 0.30 },
        press: { tx: 0, ty: 1.6, sx: 1.030, sy: 0.928 },
        downVel: { vx: 0, vy: 52, vsx: 0.85, vsy: -1.85 },
        upVel: { vx: 0, vy: -102, vsx: -0.95, vsy: 2.55 }
      };
    }
    if (el.classList && el.classList.contains('mem-member-item')) {
      return {
        k: 490, c: 15.2,
        hover: { tx: 0, ty: -2.0, sx: 1.018, sy: 1.028, magX: 1.6, magY: 1.6 },
        hoverKick: { vy: -26, vsx: 0.22, vsy: 0.34 },
        press: { tx: 0, ty: 1.8, sx: 1.022, sy: 0.938 },
        downVel: { vx: 0, vy: 58, vsx: 0.55, vsy: -1.85 },
        upVel: { vx: 0, vy: -115, vsx: -0.65, vsy: 2.65 }
      };
    }
    if (el.tagName === 'BUTTON' && el.closest && el.closest('.search-results')) {
      return {
        k: 520, c: 15.6,
        hover: { tx: 0, ty: -1.5, sx: 1.014, sy: 1.018, magX: 0.8, magY: 0.8 },
        hoverKick: { vy: -18, vsx: 0.16, vsy: 0.22 },
        press: { tx: 0, ty: 1.2, sx: 0.985, sy: 0.985 },
        downVel: { vx: 0, vy: 42, vsx: -0.45, vsy: -0.45 },
        upVel: { vx: 0, vy: -88, vsx: 0.55, vsy: 0.55 }
      };
    }
    if (el.matches && el.matches(SPRING_CARD_BTN_SEL)) {
      return {
        k: 465, c: 16.0,
        hover: { tx: 0, ty: -3.2, sx: 1.026, sy: 1.026, magX: 3.4, magY: 2.2 },
        hoverKick: { vy: -28, vsx: 0.34, vsy: 0.34 },
        press: { tx: 0, ty: 2.0, sx: 1.034, sy: 0.942 },
        downVel: { vx: 0, vy: 56, vsx: 0.92, vsy: -1.72 },
        upVel: { vx: 0, vy: -122, vsx: -1.55, vsy: 2.55 }
      };
    }
    return {
      k: 500, c: 15.6,
      hover: { tx: 0, ty: -2.4, sx: 1.052, sy: 1.052, magX: 4.0, magY: 2.6 },
      hoverKick: { vy: -30, vsx: 0.38, vsy: 0.38 },
      press: { tx: 0, ty: 2.4, sx: 1.095, sy: 0.865 },
      downVel: { vx: 0, vy: 72, vsx: 1.55, vsy: -2.35 },
      upVel: { vx: 0, vy: -136, vsx: -2.15, vsy: 3.35 }
    };
  }

  function ensureSpring(el) {
    var st = springStates.get(el);
    if (!st) {
      st = {
        el: el,
        prof: getSpringProfile(el),
        tx: 0, ty: 0, sx: 1, sy: 1,
        vx: 0, vy: 0, vsx: 0, vsy: 0,
        ttx: 0, tty: 0, tsx: 1, tsy: 1,
        magOx: 0, magOy: 0,
        hovered: false,
        pressed: false
      };
      springStates.set(el, st);
    } else {
      st.prof = getSpringProfile(el);
    }
    return st;
  }

  function syncSpringTarget(st) {
    var p = st.prof;
    if (st.pressed) {
      st.ttx = p.press.tx + st.magOx * 0.35;
      st.tty = p.press.ty + st.magOy * 0.35;
      st.tsx = p.press.sx;
      st.tsy = p.press.sy;
    } else if (st.hovered) {
      st.ttx = p.hover.tx + st.magOx;
      st.tty = p.hover.ty + st.magOy;
      st.tsx = p.hover.sx;
      st.tsy = p.hover.sy;
    } else {
      st.ttx = 0;
      st.tty = 0;
      st.tsx = 1;
      st.tsy = 1;
    }
  }

  function wakeSpring(st) {
    if (reducedMotion || isMagneticDisabled() || !st || !st.el) return;
    activeSprings.add(st);
    if (!springRaf) {
      springLastT = performance.now();
      springRaf = requestAnimationFrame(stepSprings);
    }
  }

  function resetAllSprings() {
    if (springRaf) {
      cancelAnimationFrame(springRaf);
      springRaf = 0;
    }
    hoveredSpringEl = null;
    activeSprings.forEach(function (st) {
      if (st.el) {
        st.el.style.transform = '';
        st.el.removeAttribute('data-spring-pressed');
      }
      st.tx = 0; st.ty = 0; st.sx = 1; st.sy = 1;
      st.vx = 0; st.vy = 0; st.vsx = 0; st.vsy = 0;
      st.magOx = 0; st.magOy = 0;
      st.hovered = false;
      st.pressed = false;
    });
    activeSprings.clear();
  }

  function stepSprings(now) {
    var rawDt = (now - springLastT) / 1000;
    springLastT = now;
    var dt = Math.min(0.032, Math.max(0.001, rawDt || 0.016));
    var subDt = dt * 0.5;

    activeSprings.forEach(function (st) {
      var el = st.el;
      if (!el || !el.isConnected || el.disabled) {
        if (el) {
          el.style.transform = '';
          el.removeAttribute('data-spring-pressed');
        }
        st.hovered = false;
        st.pressed = false;
        activeSprings.delete(st);
        return;
      }
      var k = st.prof.k;
      var c = st.prof.c;
      for (var step = 0; step < 2; step++) {
        st.vx += (-k * (st.tx - st.ttx) - c * st.vx) * subDt;
        st.tx += st.vx * subDt;
        st.vy += (-k * (st.ty - st.tty) - c * st.vy) * subDt;
        st.ty += st.vy * subDt;
        st.vsx += (-k * (st.sx - st.tsx) - c * st.vsx) * subDt;
        st.sx += st.vsx * subDt;
        st.vsy += (-k * (st.sy - st.tsy) - c * st.vsy) * subDt;
        st.sy += st.vsy * subDt;
      }

      var sxClamped = Math.max(0.72, Math.min(1.28, st.sx));
      var syClamped = Math.max(0.72, Math.min(1.28, st.sy));
      var atRest =
        !st.hovered &&
        !st.pressed &&
        Math.abs(st.tx) < 0.06 &&
        Math.abs(st.ty) < 0.06 &&
        Math.abs(st.sx - 1) < 0.0008 &&
        Math.abs(st.sy - 1) < 0.0008 &&
        Math.abs(st.vx) < 0.4 &&
        Math.abs(st.vy) < 0.4 &&
        Math.abs(st.vsx) < 0.005 &&
        Math.abs(st.vsy) < 0.005;

      if (atRest) {
        st.tx = 0; st.ty = 0; st.sx = 1; st.sy = 1;
        st.vx = 0; st.vy = 0; st.vsx = 0; st.vsy = 0;
        el.style.transform = '';
        activeSprings.delete(st);
      } else {
        el.style.transform =
          'translate3d(' + st.tx.toFixed(2) + 'px,' + st.ty.toFixed(2) + 'px,0) ' +
          'scale(' + sxClamped.toFixed(4) + ',' + syClamped.toFixed(4) + ')';
      }
    });

    if (activeSprings.size > 0) {
      springRaf = requestAnimationFrame(stepSprings);
    } else {
      springRaf = 0;
    }
  }

  document.addEventListener('pointerover', function (ev) {
    if (reducedMotion || isMagneticDisabled() || ev.pointerType === 'touch' || !ev.target || !ev.target.closest) return;
    var btn = ev.target.closest(SPRING_SEL);
    if (!btn || isCardEaseElement(btn)) return;
    if (ev.relatedTarget && btn.contains(ev.relatedTarget)) return;
    hoveredSpringEl = btn;
    btn.classList.remove('is-stagger-pop');
    var st = ensureSpring(btn);
    if (!st.hovered) {
      st.hovered = true;
      // 轻巧悬停果冻起跳微脉冲（按控件各自 profile 注入欠阻尼初速度）
      var hk = st.prof.hoverKick || { vy: -22, vsx: 0.28, vsy: 0.28 };
      st.vy += hk.vy;
      st.vsx += hk.vsx;
      st.vsy += hk.vsy;
    }
    syncSpringTarget(st);
    wakeSpring(st);
  }, { passive: true });

  document.addEventListener('pointerout', function (ev) {
    if (reducedMotion || isMagneticDisabled() || !ev.target || !ev.target.closest) return;
    var btn = ev.target.closest(SPRING_SEL);
    if (!btn || isCardEaseElement(btn)) return;
    if (ev.relatedTarget && btn.contains(ev.relatedTarget)) return;
    if (hoveredSpringEl === btn) hoveredSpringEl = null;
    var st = springStates.get(btn);
    if (!st) return;
    st.hovered = false;
    st.magOx = 0;
    st.magOy = 0;
    syncSpringTarget(st);
    wakeSpring(st);
  }, { passive: true });

  document.addEventListener('pointerdown', function (ev) {
    if (isGoogleDarkTheme() || ev.button !== 0 || !ev.target || !ev.target.closest) return;
    var btn = ev.target.closest(SPRING_SEL);
    if (!btn || isCardEaseElement(btn)) return;
    if (
      btn.classList.contains('primary')
      || btn.id === 'openUpdaterBtn'
      || (btn.matches && btn.matches('.mode-row > button, .ms-model-card, .ob-preset-card'))
    ) {
      emitVolumetricLight(btn);
    }
    if (reducedMotion || isMagneticDisabled()) return;

    btn.classList.remove('is-stagger-pop');
    var st = ensureSpring(btn);
    st.pressed = true;
    btn.setAttribute('data-spring-pressed', '1');
    st.vx += st.prof.downVel.vx;
    st.vy += st.prof.downVel.vy;
    st.vsx += st.prof.downVel.vsx;
    st.vsy += st.prof.downVel.vsy;
    syncSpringTarget(st);
    wakeSpring(st);

    var release = function (upEv) {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      btn.removeAttribute('data-spring-pressed');
      if (!st.pressed) return;
      st.pressed = false;
      if (upEv && upEv.type === 'pointercancel') {
        st.hovered = false;
        st.magOx = 0;
        st.magOy = 0;
      } else {
        // 释放瞬间注入弹簧反向冲量，产生清脆的过冲弹起与 2~3 次阻尼余振
        st.vx += st.prof.upVel.vx;
        st.vy += st.prof.upVel.vy;
        st.vsx += st.prof.upVel.vsx;
        st.vsy += st.prof.upVel.vsy;
      }
      syncSpringTarget(st);
      wakeSpring(st);
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
  }, { passive: true });

  // 键盘 Space / Enter 操作按钮时同步触发弹簧按压与回弹
  document.addEventListener('keydown', function (ev) {
    if (reducedMotion || isMagneticDisabled() || ev.repeat || (ev.key !== 'Enter' && ev.key !== ' ')) return;
    var el = document.activeElement;
    if (!el || !el.matches || !el.matches(SPRING_SEL)) return;
    var st = ensureSpring(el);
    st.pressed = true;
    el.setAttribute('data-spring-pressed', '1');
    st.vy += st.prof.downVel.vy * 0.8;
    st.vsx += st.prof.downVel.vsx * 0.8;
    st.vsy += st.prof.downVel.vsy * 0.8;
    syncSpringTarget(st);
    wakeSpring(st);
  });
  document.addEventListener('keyup', function (ev) {
    if (reducedMotion || isMagneticDisabled() || (ev.key !== 'Enter' && ev.key !== ' ')) return;
    var el = document.activeElement;
    if (!el || !el.matches || !el.matches(SPRING_SEL)) return;
    var st = springStates.get(el);
    if (!st || !st.pressed) return;
    st.pressed = false;
    el.removeAttribute('data-spring-pressed');
    st.vy += st.prof.upVel.vy * 0.85;
    st.vsx += st.prof.upVel.vsx * 0.85;
    st.vsy += st.prof.upVel.vsy * 0.85;
    syncSpringTarget(st);
    wakeSpring(st);
  });

  var ptrClient = { x: window.innerWidth * 0.4, y: window.innerHeight * 0.3, active: 0 };
  var ptrTarget = null;
  var lastLitMetric = null;
  var lastLitCard = null;
  var moveRaf = 0;
  function clearLitHighlights() {
    if (lastLitMetric) {
      lastLitMetric.style.setProperty('--lit-o', '0');
      lastLitMetric = null;
    }
    if (lastLitCard) {
      lastLitCard.style.setProperty('--lit-o', '0');
      lastLitCard = null;
    }
  }
  document.addEventListener('pointerleave', clearLitHighlights);
  window.addEventListener('blur', clearLitHighlights);
  document.addEventListener('pointermove', function (ev) {
    if (isGoogleDarkTheme()) return;
    ptrClient.x = ev.clientX;
    ptrClient.y = ev.clientY;
    ptrClient.active = 1;
    ptrTarget = ev.target;
    if (!reducedMotion && !isMagneticDisabled() && hoveredSpringEl && hoveredSpringEl.isConnected) {
      var hst = springStates.get(hoveredSpringEl);
      if (hst && hst.hovered && (hst.prof.hover.magX || hst.prof.hover.magY)) {
        var hr = hoveredSpringEl.getBoundingClientRect();
        if (hr.width > 0 && hr.height > 0) {
          var nx = Math.max(-1, Math.min(1, ((ev.clientX - hr.left) / hr.width - 0.5) * 2));
          var ny = Math.max(-1, Math.min(1, ((ev.clientY - hr.top) / hr.height - 0.5) * 2));
          hst.magOx = nx * hst.prof.hover.magX;
          hst.magOy = ny * hst.prof.hover.magY;
          syncSpringTarget(hst);
          wakeSpring(hst);
        }
      }
    }
    if (reducedMotion || moveRaf) return;
    moveRaf = requestAnimationFrame(function () {
      moveRaf = 0;
      var curMetric = ptrTarget && ptrTarget.closest ? ptrTarget.closest('.overview-summary .metric') : null;
      if (lastLitMetric && lastLitMetric !== curMetric) {
        lastLitMetric.style.setProperty('--lit-o', '0');
      }
      if (curMetric) {
        var mr = curMetric.getBoundingClientRect();
        curMetric.style.setProperty('--lx', Math.round(ptrClient.x - mr.left) + 'px');
        curMetric.style.setProperty('--ly', Math.round(ptrClient.y - mr.top) + 'px');
        curMetric.style.setProperty('--lit-o', '0.36');
        lastLitMetric = curMetric;
      } else {
        lastLitMetric = null;
      }

      var curCard = !curMetric && ptrTarget && ptrTarget.closest ? ptrTarget.closest('.card, .modal') : null;
      if (lastLitCard && lastLitCard !== curCard) {
        lastLitCard.style.setProperty('--lit-o', '0');
      }
      if (curCard) {
        var cr = curCard.getBoundingClientRect();
        curCard.style.setProperty('--lx', Math.round(ptrClient.x - cr.left) + 'px');
        curCard.style.setProperty('--ly', Math.round(ptrClient.y - cr.top) + 'px');
        curCard.style.setProperty('--lit-o', '0.18');
        lastLitCard = curCard;
      } else {
        lastLitCard = null;
      }
    });
  }, { passive: true });

  // ── 3. 顶栏光学实验室面板交互 ──
  var tunerBtn = document.getElementById('lgTunerBtn');
  var tunerPop = document.getElementById('lgTunerPop');
  if (tunerBtn && tunerPop) {
    var inRef = document.getElementById('lgInRefract');
    var inDisp = document.getElementById('lgInDisp');
    var inRim = document.getElementById('lgInRim');
    var inSvg = document.getElementById('lgInSvg');
    var syncTunerUi = function () {
      inRef.value = String(opts.refract);
      inDisp.value = String(opts.disp);
      inRim.value = String(opts.rim);
      inSvg.value = String(opts.svgScale);
      document.getElementById('lgValRefract').textContent = opts.refract.toFixed(2);
      document.getElementById('lgValDisp').textContent = opts.disp.toFixed(2);
      document.getElementById('lgValRim').textContent = opts.rim.toFixed(2);
      document.getElementById('lgValSvg').textContent = String(opts.svgScale);
    };
    syncTunerUi();
    var saveOpts = function () {
      try { localStorage.setItem('agy-hakimi-optics', JSON.stringify(opts)); } catch (e) {}
    };
    tunerBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      tunerPop.hidden = !tunerPop.hidden;
    });
    document.addEventListener('click', function (ev) {
      if (!tunerPop.hidden && !tunerPop.contains(ev.target) && ev.target !== tunerBtn) {
        tunerPop.hidden = true;
      }
    });
    inRef.addEventListener('input', function () { opts.refract = Number(this.value); syncTunerUi(); saveOpts(); });
    inDisp.addEventListener('input', function () { opts.disp = Number(this.value); syncTunerUi(); buildCapsuleDisplacementMap(opts.svgScale); saveOpts(); });
    inRim.addEventListener('input', function () { opts.rim = Number(this.value); syncTunerUi(); saveOpts(); });
    inSvg.addEventListener('input', function () { opts.svgScale = Number(this.value); syncTunerUi(); buildCapsuleDisplacementMap(opts.svgScale); saveOpts(); });
    document.getElementById('lgTunerReset').addEventListener('click', function () {
      opts.refract = 1.20; opts.disp = 0.32; opts.rim = 0.82; opts.svgScale = 22;
      syncTunerUi(); buildCapsuleDisplacementMap(opts.svgScale); saveOpts();
    });
  }

  // ── 4. WebGL 真光路七步渲染器（Auroraqua 极光流体 FBO + Cyt-56 Snell 折射 & BK7 色散）──
  var canvas = document.getElementById('lgWebglCanvas');
  if (!canvas) return;
  var gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return;
  canvas.addEventListener('webglcontextlost', function (ev) {
    ev.preventDefault();
    document.documentElement.classList.remove('lg-webgl-on');
  }, false);

  // 遵守 Cyt-56 必踩坑铁律：不用 GLSL 保留字 half/filter/input/output，不用逆序 smoothstep，每面板独立 draw call，翻转纹理 Y 轴
  var VS_FULL = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }';
  var FS_AURORA = [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform float uTime;',
    'uniform float uDark;',
    'uniform vec2 uRes;',
    'void main(){',
    '  vec2 uv = vUv;',
    '  float asp = uRes.x / max(uRes.y, 1.0);',
    '  vec2 p = vec2((uv.x - 0.5)*asp, uv.y - 0.5);',
    '  float t = uTime * 0.22;',
    // 三层有机冰岛极光丝绸流体波（提供细腻高频色彩梯度，令上层玻璃折射与棱镜色散肉眼清晰可见）
    '  float w1 = sin(p.x*3.4 + t*1.3 + cos(p.y*2.8 - t*0.9)*1.4);',
    '  float w2 = cos(p.y*3.8 - t*1.1 + sin(p.x*2.6 + t*0.8)*1.5);',
    '  float ribbon = smoothstep(-0.35, 0.85, sin(p.x*4.6 + p.y*3.2 + w1*0.9 - t*1.4));',
    '  float frost  = smoothstep(-0.20, 0.90, cos(p.x*2.9 - p.y*4.4 + w2*0.8 + t*1.1));',
    // Light: Auroraqua Iced Jelly (樱花粉 + 冰岛极光冰蓝 + 薰衣草果冻紫)
    '  vec3 lBase = mix(vec3(0.945, 0.960, 0.995), vec3(0.992, 0.928, 0.960), uv.x*0.6 + uv.y*0.4);',
    '  lBase = mix(lBase, vec3(0.760, 0.885, 1.000), ribbon * 0.52);',
    '  lBase = mix(lBase, vec3(0.895, 0.805, 0.995), frost * 0.44);',
    '  lBase = mix(lBase, vec3(1.000, 0.755, 0.865), smoothstep(0.35, 0.98, w1*w2) * 0.36);',
    // Dark: Iceland Midnight Aurora (深空黑曜石 + 极光青蓝 + 星云霓紫 + 绯樱流光)
    '  vec3 dBase = mix(vec3(0.032, 0.045, 0.088), vec3(0.055, 0.038, 0.110), uv.y);',
    '  dBase = mix(dBase, vec3(0.075, 0.320, 0.620), ribbon * 0.52);',
    '  dBase = mix(dBase, vec3(0.340, 0.145, 0.560), frost * 0.44);',
    '  dBase = mix(dBase, vec3(0.620, 0.160, 0.380), smoothstep(0.38, 0.98, w1*w2) * 0.30);',
    '  vec3 col = mix(lBase, dBase, uDark);',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var VS_LENS = [
    'attribute vec2 aPos;',
    'uniform vec2 uC, uH, uRes;',
    'void main(){',
    '  vec2 cN = (uC / uRes) * 2.0 - 1.0;',
    '  cN.y = -cN.y;',
    '  vec2 hN = ((uH + vec2(4.0)) / uRes) * 2.0;',
    '  gl_Position = vec4(cN + vec2(aPos.x, -aPos.y) * hN, 0.0, 1.0);',
    '}'
  ].join('\n');

  var FS_LENS = [
    'precision highp float;',
    'uniform sampler2D uTex;',
    'uniform vec2 uRes, uC, uH, uPtr;',
    'uniform float uRad, uRefract, uDisp, uRim, uMag, uDark;',
    'float sdRoundBox(vec2 p, vec2 b, float r){',
    '  vec2 q = abs(p) - b + vec2(r);',
    '  return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;',
    '}',
    // Kyant0 解析圆角矩形 SDF 梯度法线：消除狭长面板直边对角扭曲
    'vec2 sdRoundBoxGrad(vec2 p, vec2 b, float r){',
    '  vec2 q = abs(p) - b + vec2(r);',
    '  vec2 s = vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);',
    '  vec2 mq = max(q, vec2(0.0));',
    '  float outL = length(mq);',
    '  if (outL > 0.0001) return s * (mq / outL);',
    '  return (q.x > q.y) ? vec2(s.x, 0.0) : vec2(0.0, s.y);',
    '}',
    'float circleMap(float u){',
    '  float c = clamp(u, 0.0, 1.0);',
    '  return 1.0 - sqrt(max(0.0, 1.0 - c * c));',
    '}',
    'float Hfun(float x){',
    '  float v = 1.0 - clamp(x, 0.0, 1.0);',
    '  return sqrt(max(0.0, 1.0 - v*v));',
    '}',
    'float Hder(float x){',
    '  float v = clamp(1.0 - x, 0.02, 0.9995);',
    '  return v / sqrt(max(0.0025, 1.0 - v*v));',
    '}',
    'float fres(float cosI, float n){',
    '  float st2 = (1.0 - cosI*cosI) / (n*n);',
    '  float ct = sqrt(max(0.0, 1.0 - st2));',
    '  float rs = (cosI - n*ct) / (cosI + n*ct);',
    '  float rp = (n*cosI - ct) / (n*cosI + ct);',
    '  return 0.5 * (rs*rs + rp*rp);',
    '}',
    'void main(){',
    '  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);',
    '  vec2 rel = px - uC;',
    '  float rad = clamp(uRad, 0.0, min(uH.x, uH.y));',
    '  float d = sdRoundBox(rel, uH, rad);',
    '  float aa = smoothstep(-1.0, 1.2, d);',
    '  if (aa > 0.995) discard;',
    '  float mdim = min(uH.x, uH.y);',
    '  float band = max(8.0, mdim * 0.34);',
    '  float x = clamp(-d / band, 0.0, 1.0);',
    '  float uEdge = 1.0 - x;',
    '  vec2 q = rel / max(uH, vec2(1.0));',
    '  vec2 grad = sdRoundBoxGrad(rel, uH, rad);',
    '  vec2 radDir = q / max(length(q), 0.001);',
    // Kyant depthEffect: 融合解析边界法线与三维球体纵深分量
    '  vec2 refractDir = normalize(mix(grad, radDir, 0.22));',
    // Step 1-3: 凸面高度场导数 + circleMap 曲率 -> BK7 玻璃折射率 1.5168
    '  float Hd = Hder(x);',
    '  float sinI = min(Hd / sqrt(1.0 + Hd*Hd), 0.64);',
    '  float thI = asin(sinI);',
    '  float nGlass = 1.5168;',
    '  float thT = asin(clamp(sinI / nGlass, 0.0, 0.995));',
    '  float cosI = 1.0 / sqrt(1.0 + Hd*Hd);',
    '  float R = fres(cosI, nGlass);',
    '  float Tf = 1.0 - R;',
    // Step 4-5: 解析 SDF 斯涅尔折射位移 + circleMap 边缘透镜轮廓
    '  float cProf = circleMap(uEdge);',
    '  float vg = 1.0 + 0.18 * (1.0 - smoothstep(-0.85, 0.35, q.y));',
    '  float tpx = mdim * (0.06 + 0.28 * Hfun(x)) * vg;',
    '  vec2 off = -refractDir * (tan(max(thI - thT, 0.0)) * tpx * Tf + band * 0.26 * cProf) * uRefract;',
    '  off = clamp(off, vec2(-18.0), vec2(18.0));',
    // Step 6: 中心微放大与外折唇 (1-focal 恒正)
    '  float cW = smoothstep(0.12, 0.90, x);',
    '  float eW = 1.0 - smoothstep(0.0, 0.64, x);',
    '  float focal = uMag * (0.42 * cW - 0.32 * eW);',
    '  vec2 sp = clamp(uC + rel * (1.0 - focal) - off, vec2(1.0), uRes - vec2(1.0));',
    // Step 7: 能量守恒 7 波长光谱色散采样 (ROYGCBP 权重严格归一为 vec3(1.0))
    '  vec2 sc = refractDir * uDisp * (5.2 * cProf + 3.4 * eW * eW);',
    '  vec2 uv0 = vec2(sp.x / uRes.x, 1.0 - sp.y / uRes.y);',
    '  vec2 duv = vec2(sc.x / uRes.x, -sc.y / uRes.y);',
    '  vec3 bg = vec3(0.0);',
    '  bg += texture2D(uTex, clamp(uv0 - duv * 1.000, vec2(0.0), vec2(1.0))).rgb * vec3(0.42, 0.00, 0.00);',
    '  bg += texture2D(uTex, clamp(uv0 - duv * 0.667, vec2(0.0), vec2(1.0))).rgb * vec3(0.34, 0.12, 0.00);',
    '  bg += texture2D(uTex, clamp(uv0 - duv * 0.333, vec2(0.0), vec2(1.0))).rgb * vec3(0.20, 0.30, 0.00);',
    '  bg += texture2D(uTex, uv0).rgb * vec3(0.04, 0.42, 0.06);',
    '  bg += texture2D(uTex, clamp(uv0 + duv * 0.333, vec2(0.0), vec2(1.0))).rgb * vec3(0.00, 0.14, 0.26);',
    '  bg += texture2D(uTex, clamp(uv0 + duv * 0.667, vec2(0.0), vec2(1.0))).rgb * vec3(0.00, 0.02, 0.40);',
    '  bg += texture2D(uTex, clamp(uv0 + duv * 1.000, vec2(0.0), vec2(1.0))).rgb * vec3(0.00, 0.00, 0.28);',
    // Step 8: Kyant ColorControls Vibrancy 亮度守恒鲜艳度提振 + 通透冰晶散射
    '  float luma = dot(bg, vec3(0.2126, 0.7152, 0.0722));',
    '  bg = clamp(mix(vec3(luma), bg, mix(1.30, 1.40, uDark)), 0.0, 1.0);',
    '  bg = mix(bg, mix(vec3(0.98, 0.99, 1.0), vec3(0.11, 0.15, 0.25), uDark), 0.13);',
    // Step 9: Kyant Highlight.Default 方向性 SDF 法线夹角高光 + InteractiveHighlight 指针感应
    '  vec2 lightDir = normalize(vec2(-0.62, -0.78));',
    '  float dirSpec = pow(abs(dot(grad, lightDir)), 2.2);',
    '  float bevelDecay = exp(-max(0.0, -d) * 0.34);',
    '  float rimBand = 1.0 - smoothstep(0.0, 0.40, x);',
    '  float botW = smoothstep(0.25, 0.95, q.y);',
    '  float ptrDist = distance(px, uPtr);',
    '  float ptrGlow = 1.0 - smoothstep(0.0, 320.0, ptrDist);',
    '  vec3 rimCol = vec3(1.0) * (bevelDecay * (0.26 + 0.68 * dirSpec) + rimBand * R * 0.45) * uRim * mix(0.86, 0.46, uDark);',
    '  rimCol += mix(vec3(1.0), vec3(0.56, 0.80, 1.0), uDark) * botW * bevelDecay * 0.44 * uRim;',
    '  vec3 gcol = bg + rimCol + vec3(1.0) * ptrGlow * (bevelDecay * 0.30 + rimBand * 0.14) * uRim;',
    '  gl_FragColor = vec4(gcol, 1.0 - aa);',
    '}'
  ].join('\n');

  function compileShader(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      gl.deleteShader(s);
      return null;
    }
    return s;
  }
  function createProg(vsSrc, fsSrc) {
    var vs = compileShader(gl.VERTEX_SHADER, vsSrc);
    var fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    var p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
    return p;
  }

  var progBg = createProg(VS_FULL, FS_AURORA);
  var progLens = createProg(VS_LENS, FS_LENS);
  if (!progBg || !progLens) return;

  document.documentElement.classList.add('lg-webgl-on');

  var quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]), gl.STATIC_DRAW);

  var bgTex = gl.createTexture();
  var bgFbo = gl.createFramebuffer();
  var fboW = 0, fboH = 0, cssW = 0, cssH = 0, dpr = 1;

  var GL_FRAME_INTERVAL_MS = 42;
  var GL_IDLE_FREEZE_MS = 12000;

  function syncCanvasSize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.0);
    var nw = Math.max(1, window.innerWidth);
    var nh = Math.max(1, window.innerHeight);
    var pw = Math.round(nw * dpr);
    var ph = Math.round(nh * dpr);
    if (pw === fboW && ph === fboH) return;
    cssW = nw; cssH = nh; fboW = pw; fboH = ph;
    canvas.width = pw; canvas.height = ph;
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

  var uBgTime = gl.getUniformLocation(progBg, 'uTime');
  var uBgDark = gl.getUniformLocation(progBg, 'uDark');
  var uBgRes  = gl.getUniformLocation(progBg, 'uRes');

  var uLnTex     = gl.getUniformLocation(progLens, 'uTex');
  var uLnRes     = gl.getUniformLocation(progLens, 'uRes');
  var uLnC       = gl.getUniformLocation(progLens, 'uC');
  var uLnH       = gl.getUniformLocation(progLens, 'uH');
  var uLnPtr     = gl.getUniformLocation(progLens, 'uPtr');
  var uLnRad     = gl.getUniformLocation(progLens, 'uRad');
  var uLnRefract = gl.getUniformLocation(progLens, 'uRefract');
  var uLnDisp    = gl.getUniformLocation(progLens, 'uDisp');
  var uLnRim     = gl.getUniformLocation(progLens, 'uRim');
  var uLnMag     = gl.getUniformLocation(progLens, 'uMag');
  var uLnDark    = gl.getUniformLocation(progLens, 'uDark');

  var startT = performance.now();
  var lastGlDraw = 0;
  var glRaf = 0;

  function drawWebglFrame(now) {
    lastGlDraw = now;
    syncCanvasSize();

    var isDark = document.documentElement.dataset.theme === 'dark' ? 1.0 : 0.0;
    var elapsed = reducedMotion ? 2.5 : (now - startT) * 0.001;

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Pass 1: 渲染极光流体至离屏纹理 bgFbo 并同步画到主屏幕底板
    gl.disable(gl.BLEND);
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
    gl.uniform1f(uLnDisp, opts.disp);
    gl.uniform1f(uLnRim, opts.rim);
    gl.uniform1f(uLnDark, isDark);

    var panels = [];
    // 仅对 position: fixed 且不随页面滚动的面板（侧边坞与显式标记 .lg-fixed-lens 的固定浮层，上限 4 块）在底层 WebGL 画布绘制 7 波长光谱折射透镜；
    // sticky 顶栏/底栏与滚动卡片走 Chromium SVG RGB 色散 backdrop-filter，保证滚动零拖影。
    var sb = document.querySelector('.sidebar');
    if (sb && window.getComputedStyle(sb).position === 'fixed' && sb.getClientRects().length > 0) {
      panels.push({ el: sb, rad: 30, mag: 0.16 });
    }
    var extraFixed = document.querySelectorAll ? document.querySelectorAll('.lg-fixed-lens') : [];
    for (var fi = 0; fi < extraFixed.length && panels.length < 4; fi++) {
      var fxEl = extraFixed[fi];
      if (fxEl && fxEl !== sb && !fxEl.hidden && window.getComputedStyle(fxEl).position === 'fixed' && fxEl.getClientRects().length > 0) {
        var fxRad = parseFloat(window.getComputedStyle(fxEl).borderTopLeftRadius) || 24;
        panels.push({ el: fxEl, rad: Math.min(48, Math.max(12, fxRad)), mag: 0.14 });
      }
    }

    for (var j = 0; j < panels.length; j++) {
      var item = panels[j];
      var rect = item.el.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > cssH || rect.right < 0 || rect.left > cssW || rect.width < 12) continue;
      var cx = (rect.left + rect.width * 0.5) * dpr;
      var cy = (rect.top + rect.height * 0.5) * dpr;
      var hx = rect.width * 0.5 * dpr;
      var hy = rect.height * 0.5 * dpr;
      gl.uniform2f(uLnC, cx, cy);
      gl.uniform2f(uLnH, hx, hy);
      gl.uniform1f(uLnRad, item.rad * dpr);
      gl.uniform1f(uLnMag, item.mag);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
  }

  var isWindowFocused = typeof document.hasFocus === 'function' ? Boolean(document.hasFocus()) : true;
  var isContentSkipped = false;
  var isIdleFrozen = false;
  var idleFreezeTimer = 0;
  var hasStaticFrameDrawn = false;
  var lastStaticTheme = '';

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
    if (document.hidden || !isWindowFocused || isGoogleDarkTheme() || hasCustomBgEnabled() || reducedMotion) {
      return;
    }
    idleFreezeTimer = setTimeout(function () {
      idleFreezeTimer = 0;
      isIdleFrozen = true;
      syncEngineWithThemeVariant();
    }, GL_IDLE_FREEZE_MS);
  }

  function isWebglSurfaceHidden() {
    return Boolean(isGoogleDarkTheme() || document.hidden || hasCustomBgEnabled() || isContentSkipped);
  }

  function shouldPauseWebglLoop() {
    return Boolean(isWebglSurfaceHidden() || !isWindowFocused || isIdleFrozen || reducedMotion);
  }

  function ensureStaticFrameIfNeeded() {
    if (isWebglSurfaceHidden()) return;
    var curTheme = String(document.documentElement.dataset.theme || 'dark');
    if (!hasStaticFrameDrawn || lastStaticTheme !== curTheme) {
      drawWebglFrame(performance.now());
      hasStaticFrameDrawn = true;
      lastStaticTheme = curTheme;
    }
  }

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
    if (lastGlDraw > 0 && (now - lastGlDraw) < GL_FRAME_INTERVAL_MS) return;
    drawWebglFrame(now);
    hasStaticFrameDrawn = true;
    lastStaticTheme = String(document.documentElement.dataset.theme || 'dark');
  }

  window.__lgRenderNow = function () {
    if (isWebglSurfaceHidden()) return;
    drawWebglFrame(performance.now());
    hasStaticFrameDrawn = true;
    lastStaticTheme = String(document.documentElement.dataset.theme || 'dark');
  };

  function syncEngineWithThemeVariant() {
    if (isMagneticDisabled()) {
      resetAllSprings();
    }
    syncIdleHtmlClass();
    if (shouldPauseWebglLoop()) {
      if (document.hidden || !isWindowFocused || isGoogleDarkTheme()) {
        clearLitHighlights();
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
    if (wasFrozen) {
      syncEngineWithThemeVariant();
    }
  }

  window.addEventListener('focus', function () {
    isWindowFocused = true;
    isIdleFrozen = false;
    armIdleFreezeTimer();
    syncEngineWithThemeVariant();
  });
  window.addEventListener('blur', function () {
    isWindowFocused = false;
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
      reducedMotion = Boolean(e && e.matches);
      document.documentElement.classList.toggle('spring-reduced-motion', reducedMotion);
      syncEngineWithThemeVariant();
    };
    if (typeof reducedMotionMql.addEventListener === 'function') {
      reducedMotionMql.addEventListener('change', onMotionPrefChange);
    } else if (typeof reducedMotionMql.addListener === 'function') {
      reducedMotionMql.addListener(onMotionPrefChange);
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
  if (typeof MutationObserver === 'function') {
    new MutationObserver(syncEngineWithThemeVariant).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme-variant', 'data-no-magnetic', 'data-has-custom-bg', 'data-theme'],
    });
  }
})();
// ── Auroraqua-UI 冰态果冻自定义下拉升级引擎 (无侵入兼容所有动态/静态 <select>) ──
(function () {
  var activeMenu = null;
  var activeTrigger = null;
  var activeSelect = null;
  var selectValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

  function closeAuroraSelectMenu() {
    if (activeMenu && activeMenu.parentNode) activeMenu.parentNode.removeChild(activeMenu);
    if (activeTrigger) activeTrigger.classList.remove('is-open');
    if (activeTrigger) activeTrigger.setAttribute('aria-expanded', 'false');
    activeMenu = null;
    activeTrigger = null;
    activeSelect = null;
  }

  function syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl) {
    if (!selectEl || !wrapper || !trigger || !labelEl) return;
    var idx = selectEl.selectedIndex;
    var opt = idx >= 0 ? selectEl.options[idx] : selectEl.options[0];
    labelEl.textContent = opt ? opt.textContent : '请选择…';
    trigger.disabled = Boolean(selectEl.disabled);
    wrapper.hidden = Boolean(selectEl.hidden);
    wrapper.style.display = selectEl.style.display === 'none' ? 'none' : '';
  }

  function positionMenu(trigger, menu) {
    var r = trigger.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var w = Math.max(r.width, 164);
    if (w > vw - 16) w = vw - 16;
    var left = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
    menu.style.width = Math.round(w) + 'px';
    menu.style.left = Math.round(left) + 'px';
    var spaceBelow = vh - r.bottom - 10;
    var spaceAbove = r.top - 10;
    var menuH = Math.min(276, menu.scrollHeight || 200);
    if (spaceBelow < Math.min(menuH, 170) && spaceAbove > spaceBelow) {
      menu.style.maxHeight = Math.max(120, Math.min(276, spaceAbove)) + 'px';
      menu.style.top = 'auto';
      menu.style.bottom = Math.round(vh - r.top + 6) + 'px';
      menu.style.transformOrigin = 'bottom center';
    } else {
      menu.style.maxHeight = Math.max(120, Math.min(276, spaceBelow)) + 'px';
      menu.style.bottom = 'auto';
      menu.style.top = Math.round(r.bottom + 6) + 'px';
      menu.style.transformOrigin = 'top center';
    }
  }

  function openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper) {
    if (activeTrigger === trigger) {
      closeAuroraSelectMenu();
      return;
    }
    closeAuroraSelectMenu();
    if (selectEl.disabled) return;

    var menu = document.createElement('div');
    menu.className = 'aq-select-menu';
    menu.setAttribute('role', 'listbox');

    function appendOptionBtn(opt) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'aq-select-option' + (opt.selected ? ' is-selected' : '');
      b.disabled = Boolean(opt.disabled);
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
      b.dataset.optIdx = String(opt.index);
      var txt = document.createElement('span');
      txt.textContent = opt.textContent;
      b.appendChild(txt);
      if (opt.selected) {
        b.insertAdjacentHTML('beforeend', '<svg class="aq-select-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5L6.5 11.5L12.5 4.5"/></svg>');
      }
      b.addEventListener('click', function () {
        if (opt.disabled) return;
        selectEl.selectedIndex = opt.index;
        syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl);
        closeAuroraSelectMenu();
        selectEl.dispatchEvent(new Event('input', { bubbles: true }));
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        trigger.focus();
      });
      menu.appendChild(b);
    }

    Array.from(selectEl.children).forEach(function (child) {
      if (child.tagName === 'OPTGROUP') {
        var gl = document.createElement('div');
        gl.className = 'aq-select-group-label';
        gl.textContent = child.label || '';
        menu.appendChild(gl);
        Array.from(child.children).forEach(function (sub) {
          if (sub.tagName === 'OPTION') appendOptionBtn(sub);
        });
      } else if (child.tagName === 'OPTION') {
        appendOptionBtn(child);
      }
    });

    document.body.appendChild(menu);
    positionMenu(trigger, menu);
    trigger.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    activeMenu = menu;
    activeTrigger = trigger;
    activeSelect = selectEl;

    var selBtn = menu.querySelector('.aq-select-option.is-selected');
    if (selBtn && selBtn.scrollIntoView) selBtn.scrollIntoView({ block: 'nearest' });
  }

  function upgradeAuroraSelect(selectEl) {
    if (!selectEl || selectEl.tagName !== 'SELECT' || selectEl.multiple || selectEl.dataset.aqSkip === '1') return;
    if (selectEl.dataset.aqUpgraded === '1') {
      if (typeof selectEl.__aqSync === 'function') selectEl.__aqSync();
      return;
    }
    if (!selectEl.parentNode) return;
    selectEl.dataset.aqUpgraded = '1';

    var wrapper = document.createElement('div');
    wrapper.className = 'aq-select';
    ['width', 'minWidth', 'maxWidth', 'flex', 'flexGrow', 'flexShrink', 'flexBasis'].forEach(function (k) {
      if (selectEl.style[k]) wrapper.style[k] = selectEl.style[k];
    });
    if (selectEl.style.fontSize) {
      // keep trigger readable
    }

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aq-select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    var ariaLbl = selectEl.getAttribute('aria-label');
    if (ariaLbl) trigger.setAttribute('aria-label', ariaLbl);

    var labelEl = document.createElement('span');
    labelEl.className = 'aq-select-label';
    trigger.appendChild(labelEl);
    trigger.insertAdjacentHTML('beforeend', '<svg class="aq-select-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>');

    selectEl.parentNode.insertBefore(wrapper, selectEl);
    wrapper.appendChild(trigger);
    wrapper.appendChild(selectEl);
    selectEl.classList.add('aq-native-select');
    selectEl.tabIndex = -1;

    var syncFn = function () {
      syncTriggerFromSelect(selectEl, wrapper, trigger, labelEl);
    };
    selectEl.__aqSync = syncFn;
    syncFn();

    if (selectValueDesc && selectValueDesc.configurable) {
      try {
        Object.defineProperty(selectEl, 'value', {
          configurable: true,
          get: function () { return selectValueDesc.get.call(this); },
          set: function (v) {
            selectValueDesc.set.call(this, v);
            syncFn();
          },
        });
      } catch {}
    }

    selectEl.addEventListener('change', syncFn);
    trigger.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper);
    });
    trigger.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (activeTrigger !== trigger) openAuroraSelectMenu(selectEl, trigger, labelEl, wrapper);
        else if (activeMenu) {
          var first = activeMenu.querySelector('.aq-select-option:not(:disabled)');
          if (first) first.focus();
        }
      }
    });

    var selObs = new MutationObserver(function () {
      syncFn();
      if (activeSelect === selectEl && activeMenu) closeAuroraSelectMenu();
    });
    selObs.observe(selectEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style'] });
  }

  function scanAuroraSelects(root) {
    var scope = root || document;
    if (!scope.querySelectorAll) return;
    scope.querySelectorAll('select').forEach(upgradeAuroraSelect);
  }

  document.addEventListener('pointerdown', function (ev) {
    if (!activeMenu) return;
    if (activeMenu.contains(ev.target) || (activeTrigger && activeTrigger.contains(ev.target))) return;
    closeAuroraSelectMenu();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && activeMenu) {
      var tr = activeTrigger;
      closeAuroraSelectMenu();
      if (tr) tr.focus();
    }
  });
  window.addEventListener('resize', closeAuroraSelectMenu, { passive: true });
  document.addEventListener('scroll', function (ev) {
    if (!activeMenu) return;
    if (ev.target && activeMenu.contains(ev.target)) return;
    closeAuroraSelectMenu();
  }, { capture: true, passive: true });

  scanAuroraSelects(document);
  var scanRaf = 0;
  var rootObs = new MutationObserver(function () {
    if (scanRaf) return;
    scanRaf = requestAnimationFrame(function () {
      scanRaf = 0;
      scanAuroraSelects(document);
    });
  });
  if (document.body) {
    rootObs.observe(document.body, { childList: true, subtree: true });
  }
  window.upgradeAuroraSelect = upgradeAuroraSelect;
  window.scanAuroraSelects = scanAuroraSelects;
})();
