// ── Liquid Glass 独立交互增强层（自定义下拉、滚动边缘光罩、浮层圆角追踪、自动保存反馈、Apple 视图过渡）──
// ── Apple WWDC25 / shayann07 ScrollEdge 35px 滚动边缘渐进模糊与亮度溶解观察器（零闲置 rAF · 零 DOM 布局回流）──
(function initLiquidScrollEdge() {
  var SCROLL_RAMP_PX = 35;
  var SCROLL_START_PX = 2;
  var lastProgress = -1;
  var lastScrolled = false;
  function readWindowScrollY() {
    if (typeof window.scrollY === 'number' && Number.isFinite(window.scrollY)) return window.scrollY;
    if (typeof window.pageYOffset === 'number' && Number.isFinite(window.pageYOffset)) return window.pageYOffset;
    var de = document.documentElement;
    return de && Number.isFinite(de.scrollTop) ? de.scrollTop : 0;
  }
  function syncScrollEdge(explicitY) {
    var rawY = explicitY !== undefined ? Number(explicitY) : readWindowScrollY();
    var y = Number.isFinite(rawY) ? Math.max(0, rawY) : 0;
    var p = Math.max(0, Math.min(1, (y - SCROLL_START_PX) / SCROLL_RAMP_PX));
    var qp = Math.round(p * 1000) / 1000;
    var scrolled = qp > 0.02;
    if (qp === lastProgress && scrolled === lastScrolled) return qp;
    lastProgress = qp;
    lastScrolled = scrolled;
    var root = document.documentElement;
    if (root && root.style && typeof root.style.setProperty === 'function') {
      root.style.setProperty('--lg-scroll-edge-o', qp.toFixed(3));
    }
    var veil = document.getElementById('lgScrollEdgeTop');
    if (veil) {
      if (veil.style && typeof veil.style.setProperty === 'function') {
        veil.style.setProperty('--lg-scroll-edge-o', qp.toFixed(3));
      }
      if (veil.classList && typeof veil.classList.toggle === 'function') {
        veil.classList.toggle('is-scrolled', scrolled);
      }
    }
    var topbar = document.querySelector ? document.querySelector('.topbar') : null;
    if (topbar && topbar.classList && typeof topbar.classList.toggle === 'function') {
      topbar.classList.toggle('is-scrolled', scrolled);
    }
    return qp;
  }
  window.addEventListener(
    'scroll',
    function () {
      syncScrollEdge();
    },
    { passive: true },
  );
  window.addEventListener(
    'resize',
    function () {
      syncScrollEdge();
    },
    { passive: true },
  );
  syncScrollEdge();
  window.__lgScrollEdge = {
    sync: syncScrollEdge,
    getProgress: function () {
      return lastProgress < 0 ? 0 : lastProgress;
    },
    isScrolled: function () {
      return lastScrolled;
    },
    rampPx: SCROLL_RAMP_PX,
  };
})();
function initGlassIcons() {
  // 6) v3.5.0-beta.43: 子页面动态渲染按钮与状态徽标单色 SF 矢量图标 + 光学导光状态珠实时归一化引擎
  //    将 JS 动态刷新的 🟢/🟡/🔴 状态球与 ✅/❌/⚠️/🧹/🔄/📂/💾 等功能图标自动提升为 .lg-status-dot 导光珠与 .lg-sf-ico 矢量节点，
  //    保留角色拟人情绪（😌/🤩/😪 等）、记忆清晰度徽章与省电扁平模式原始文案。
  var SF_DYNAMIC_PATHS = {
    '🌱': '<path d="M12 22v-9"/><path d="M7 13c-3.5 0-5-2.5-5-6 3.5 0 6 1.5 7 5"/><path d="M17 11c3.5 0 5-2.5 5-6-3.5 0-6 1.5-7 5"/>',
    '⚖': '<path d="M12 3v18M5 7h14M8 21h8"/><path d="m5 7-3 6h6l-3-6ZM19 7l-3 6h6l-3-6Z"/>',
    '🔥': '<path d="M12 2.5c1.8 3.2 5.5 5.4 5.5 10a5.5 5.5 0 1 1-11 0c0-2.3 1.1-4.3 2.6-5.8.2 1.6 1.1 2.6 2.2 2.8-.4-2.3.3-4.9.7-7Z"/>',
    '🎭': '<circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1"/><circle cx="15" cy="10" r="1"/><path d="M8.5 15c1 .9 2.2 1.4 3.5 1.4s2.5-.5 3.5-1.4"/>',
    '📔': '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
    '🏁': '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
    '⏭': '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/>',
    '🤩': '<path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z"/><path d="M19 16v4M17 18h4"/>',
    '😌': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2 12h2.2M19.8 12H22M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
    '☀': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.2M12 19.8V22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2 12h2.2M19.8 12H22M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
    '😪': '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
    '💤': '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
    '😤': '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
    '💢': '<path d="M12 2.5c1.8 3.2 5.5 5.4 5.5 10a5.5 5.5 0 1 1-11 0c0-2.3 1.1-4.3 2.6-5.8.2 1.6 1.1 2.6 2.2 2.8-.4-2.3.3-4.9.7-7Z"/>',
    '🧳': '<rect x="4" y="7" width="16" height="13" rx="2.4"/><path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M4 12h16"/>',
    '🍌': '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2.5-1 2.5-2.2 0-.6-.2-1.1-.6-1.5-.4-.4-.6-.9-.6-1.5 0-1.2 1-2.3 2.3-2.3H17a4 4 0 0 0 4-4c0-3.6-4-6.5-9-6.5Z"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16" cy="10" r="1"/>',
    '💭': '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5c-1.5 0-2.9-.4-4.1-1L3 20.5l1.6-5.2A8.4 8.4 0 1 1 21 11.5Z"/>',
    '💬': '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5c-1.5 0-2.9-.4-4.1-1L3 20.5l1.6-5.2A8.4 8.4 0 1 1 21 11.5Z"/>',
    '🫳': '<path d="M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12l-1.9-1.9a1.5 1.5 0 0 0-2.1 2.1l4.4 4.8A6 6 0 0 0 13.8 19H15a5 5 0 0 0 5-5v-3a1.5 1.5 0 0 0-3 0"/>',
    '➕': '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
    '✂': '<circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M20 4 8.2 15.8M14.5 14.5 20 20M8.2 8.2 12 12"/>',
    '♻': '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    '✅': '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.3 2.4 2.4 4.8-5"/>',
    '❌': '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
    '⚠': '<path d="m10.3 3.9-8.1 14a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 17h.01"/>',
    '🧹': '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    '🗑': '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    '🔄': '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
    '📂': '<path d="M3 7.5a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    '💾': '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-7H7v7M7 3v5h8"/>',
    '📤': '<path d="M12 15V3m0 0-4 4m4-4 4 4"/><path d="M4 15v3.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V15"/>',
    '📥': '<path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 15v3.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V15"/>',
    '🔑': '<circle cx="8" cy="15" r="4"/><path d="m10.9 12.1 9.1-9.1M17 6l2.5 2.5M14.5 8.5 17 11"/>',
    '🛡': '<path d="M12 2.8 19.5 6v5.7c0 4.9-3.2 8.7-7.5 10.1-4.3-1.4-7.5-5.2-7.5-10.1V6L12 2.8Z"/>',
    '🛠': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
    '📡': '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.2 19.1 19.1"/>',
    '📋': '<rect x="6" y="4.5" width="12" height="16" rx="2.2"/><path d="M9 4.5V3.4h6v1.1M9 10h6M9 14h4"/>',
    '🚀': '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z"/><path d="m12 15-3-3a22 22 0 0 1 3.8-9.4A12.9 12.9 0 0 1 21 3a12.9 12.9 0 0 1-.4 8.2A22 22 0 0 1 12 15Z"/>',
    '⚡': '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
    '⚙': '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    '🔍': '<circle cx="11" cy="11" r="6.8"/><path d="m20 20-3.6-3.6"/>',
    '📌': '<path d="m15 4 5 5-3.5 2.2-.8 4.3L12 11.8 6.5 17.3M9.5 8.3l3.3-1.1L15 4"/>',
    '🔒': '<rect x="4.5" y="11" width="15" height="10" rx="2.2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    '🔓': '<rect x="4.5" y="11" width="15" height="10" rx="2.2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.7"/>',
    '💡': '<path d="M9 18h6M10 22h4"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/>',
    '📺': '<rect x="3" y="6.5" width="18" height="13" rx="2.4"/><path d="m8 2.8 4 3.7 4-3.7"/>',
    '📱': '<rect x="6" y="2.5" width="12" height="19" rx="2.6"/><path d="M10.5 18.2h3"/>',
    '🎵': '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    '🌐': '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18"/>',
    '🪟': '<rect x="3" y="4" width="18" height="14" rx="2.4"/><path d="M3 8.5h18"/>',
    '🔗': '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    '✨': '<path d="m12 3 1.9 4.8L18.8 9.7l-4.9 1.9L12 16.5l-1.9-4.9L5.2 9.7l4.9-1.9Z"/><path d="M18.5 16.5v3.5M16.8 18.2h3.5"/>',
    '📦': '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
    '🔔': '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    '🔕': '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7M10.3 21a1.94 1.94 0 0 0 3.4 0M2 2l20 20"/>',
    '⏳': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    '⏰': '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.4 1.5M5 4.5 3 6.5M19 4.5l2 2"/>',
    '⏸': '<rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/>',
    '⏹': '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    '👗': '<path d="M9 4 7 8l3 3-3.5 9h11L14 11l3-3-2-4-3 1.5Z"/>',
    '🎨': '<path d="M12 3a9 9 0 1 0 0 18c1.5 0 2.5-1 2.5-2.2 0-.6-.2-1.1-.6-1.5-.4-.4-.6-.9-.6-1.5 0-1.2 1-2.3 2.3-2.3H17a4 4 0 0 0 4-4c0-3.6-4-6.5-9-6.5Z"/><circle cx="8" cy="10" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16" cy="10" r="1"/>',
    '👑': '<path d="m3 18 2-10 4.5 4L12 5l2.5 7 4.5-4 2 10H3Z"/>',
    '🐾': '<circle cx="11" cy="5.5" r="1.8"/><circle cx="16.5" cy="7.5" r="1.8"/><circle cx="6" cy="8.5" r="1.8"/><path d="M8 16.5c0-2.4 2-4.5 4.3-4.5s4.2 2.1 4.2 4.5c0 1.8-1.4 2.8-3 2.5-.8-.2-1.7-.2-2.5 0-1.6.3-3-.7-3-2.5Z"/>',
    '📷': '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3"/>',
    '⬜': '<rect x="4" y="4" width="16" height="16" rx="3"/>',
  };
  var STATUS_DOT_MAP = {
    '🟢': 'is-ok',
    '🟡': 'is-warn',
    '🔴': 'is-err',
    '⚪': 'is-idle',
    '⚫': 'is-idle',
  };
  var LEAD_TOKEN_RE =
    /^\s*(🟢|🟡|🔴|⚪|⚫|✅|❌|⚠|🧹|🗑|🔄|📂|💾|📤|📥|🔑|🛡|🛠|📡|📋|🚀|⚡|⚙|🔍|📌|🔒|🔓|💡|📺|📱|🎵|🌐|🪟|🔗|✨|📦|🔔|🔕|⏳|⏰|⏸|⏹|👗|🎨|👑|🐾|📷|💤|⬜)\uFE0F?\s*/u;
  var DYNAMIC_TARGET_SEL =
    'button, .pill, .badge, .tag, .status-pill, .role-filter-head > span, .ob-check-item, summary, #obCheckAgyTitle, #obCheckMcpTitle, #obCheckWhitelistTitle, #petMasterEnableTitle, #dyLiveOverlayPill, .lg-callout-banner, .meta.ok, .meta.err, .mem-filter-pill';
  var EXEMPT_IDS = {
    statusText: 1,
    connectionAlert: 1,
    compMoodBadge: 1,
    petMcpInlineEmotion: 1,
    v2OpNextEventBadge: 1,
    v2OpRecentEventTrail: 1,
  };
  const { isGoogleVariantMode, normalizeElementLeadingGlyph, normalizeSubtreeMonochromeIcons } = createIconNormalization({
    EXEMPT_IDS,
    SF_DYNAMIC_PATHS,
    STATUS_DOT_MAP,
    LEAD_TOKEN_RE,
    DYNAMIC_TARGET_SEL,
  });
  if (typeof MutationObserver === 'function' && document.body) {
    var pendingMonoRoots = new Set();
    var monoRaf = 0;
    var flushMono = function () {
      monoRaf = 0;
      if (isGoogleVariantMode()) {
        pendingMonoRoots.clear();
        return;
      }
      pendingMonoRoots.forEach(function (n) {
        normalizeSubtreeMonochromeIcons(n);
      });
      pendingMonoRoots.clear();
    };
    var monoObs = new MutationObserver(function (records) {
      if (isGoogleVariantMode()) return;
      for (var r = 0; r < records.length; r++) {
        var t = records[r].target;
        if (!t) continue;
        var el = t.nodeType === 1 ? t : t.parentElement;
        if (!el) continue;
        // 液态滑块 thumb / 折射透镜 / 悬停胶囊的高频 DOM 更新绝不触发下一帧全子树图标扫描
        if (
          el.classList &&
          (el.classList.contains('lg-droplet-lens') ||
            el.classList.contains('lg-droplet-scene') ||
            el.classList.contains('lg-seg-thumb') ||
            el.classList.contains('ms-lg-thumb') ||
            el.classList.contains('lg-nav-thumb') ||
            el.classList.contains('lg-capsule-hover'))
        )
          continue;
        if (el.closest && el.closest('.lg-droplet-lens, .lg-seg-thumb, .ms-lg-thumb, .lg-nav-thumb')) continue;
        pendingMonoRoots.add(el);
      }
      if (pendingMonoRoots.size && !monoRaf && typeof requestAnimationFrame === 'function') {
        monoRaf = requestAnimationFrame(flushMono);
      }
    });
    monoObs.observe(document.body, { childList: true, characterData: true, subtree: true });
    normalizeSubtreeMonochromeIcons(document.body);
  }
  window.__lgMonochromeIcons = {
    normalizeElement: normalizeElementLeadingGlyph,
    normalizeSubtree: normalizeSubtreeMonochromeIcons,
    paths: SF_DYNAMIC_PATHS,
  };
  return isGoogleVariantMode;
}
function initGlassShortcuts() {
  // 7) v3.5.0-beta.45: macOS 原生快捷键符号自适应与普通偏好即时自动落盘引擎
  function detectApplePlatform() {
    var nav = typeof navigator !== 'undefined' && navigator ? navigator : {};
    var plat = String(nav.platform || nav.userAgent || '');
    return /Mac|iPhone|iPod|iPad/i.test(plat);
  }
  function applyPlatformShortcutGlyphs(forceMac) {
    var isMac = typeof forceMac === 'boolean' ? forceMac : detectApplePlatform();
    if (typeof document.querySelectorAll === 'function') {
      var kbds = document.querySelectorAll('.topbar kbd, .topbar span, .search-kbd, #searchKbdHint');
      for (var i = 0; i < kbds.length; i++) {
        var k = kbds[i];
        if (k && k.children && k.children.length > 0) continue;
        var txt = String((k && k.textContent) || '').trim();
        if (/^(?:Ctrl\s*\+?\s*K|⌘\s*K)$/i.test(txt)) {
          k.textContent = isMac ? '⌘K' : 'Ctrl K';
        }
      }
    }
    var searchInp = document.getElementById('consoleSearch');
    if (searchInp && typeof searchInp.placeholder === 'string') {
      searchInp.placeholder = isMac ? searchInp.placeholder.replace(/Ctrl\s*\+?\s*K/gi, '⌘K') : searchInp.placeholder.replace(/⌘\s*K/g, 'Ctrl K');
    }
    var petSc = document.getElementById('petShortcutBadge');
    if (petSc && typeof petSc.textContent === 'string') {
      var rawSc = petSc.textContent;
      if (/Ctrl\+Alt\+H|⌃⌥H/i.test(rawSc)) {
        petSc.textContent = isMac ? '⌃⌥H' : 'Ctrl+Alt+H';
      }
    }
    return isMac;
  }
  applyPlatformShortcutGlyphs();
  return applyPlatformShortcutGlyphs;
}
function initGlassPreferences(applyPlatformShortcutGlyphs) {
  // 普通偏好分区「拨动即自动防抖落盘（Instant Auto-Apply v2 · 18 分区全覆盖与精准路由）」
  var AUTO_SAVE_SECTIONS = [
    { sectionId: 'section-security', saveBtnIds: ['secSave'] },
    { sectionId: 'section-desktop-pet', saveBtnIds: ['petSaveConfigBtn'], textChangeIds: ['petCustomNameInput'] },
    { sectionId: 'section-companion-state', saveBtnIds: ['compSaveCfgBtn', 'agySchSaveCfgBtn'] },
    { sectionId: 'section-group-styles', saveBtnIds: ['gsSaveCfgBtn'], allowIds: ['gsEnabled'] },
    { sectionId: 'section-sticker-ops', saveBtnIds: ['kaomojiSaveBtn'], allowPrefix: 'kaomoji' },
    {
      sectionId: 'section-shared-memory',
      saveBtnIds: ['smSaveCfgBtn'],
      allowIds: ['smEnabled', 'smInjectOwner', 'smInjectGroup', 'smAllowCatWrite'],
    },
    { sectionId: 'section-sqlite-memory', saveBtnIds: ['affCfgSaveBtn'], allowPrefix: 'affCfg' },
    { sectionId: 'section-social-v2', saveBtnIds: ['v2ConfigSaveTop', 'v2ConfigSave', 'cgSaveBtn'] },
    { sectionId: 'section-v2-factcheck', saveBtnIds: ['v2FcSaveBtn'] },
    { sectionId: 'section-v2-trpg', saveBtnIds: ['v2TrpgSaveBtn'] },
    { sectionId: 'section-v2-tabletop', saveBtnIds: ['v2TabletopSaveBtn'] },
    { sectionId: 'section-v2-qzone', saveBtnIds: ['qzSaveConfigBtn'] },
    { sectionId: 'section-v2-idiom', saveBtnIds: ['v2IdiomSaveBtn'] },
    {
      sectionId: 'section-slang',
      saveBtnIds: ['slangConfigSave'],
      allowIds: ['slangEnabled', 'slangAutoExtract', 'slangAutoResearch', 'slangAutoConfirm', 'slangOnlineLookup'],
    },
    { sectionId: 'section-remote-task', saveBtnIds: ['rtSaveBtn'], denyIds: ['rtEnabled'] },
    { sectionId: 'section-join-requests', saveBtnIds: ['jrSaveBtn'], denyPrefix: 'jrFilter' },
    { sectionId: 'section-bot-permissions', saveBtnIds: ['permSaveBtn'], denyPrefix: 'permGroup' },
    { sectionId: 'section-bili-config', saveBtnIds: ['biliSaveConfigBtn'] },
    { sectionId: 'section-bili-roam', saveBtnIds: ['biliSaveRoamBtn'], denyIds: ['biliRoamTargetPicker'] },
    { sectionId: 'section-douyin-config', saveBtnIds: ['dySaveCfgBtn'] },
    { sectionId: 'section-ncm-config', saveBtnIds: ['ncmSaveCfgBtn'] },
  ];
  var autoSaveTimers = new Map();
  function resolveAutoSaveButtonId(spec, targetEl) {
    var cid = String((targetEl && targetEl.id) || '');
    if (spec.allowIds && spec.allowIds.indexOf(cid) < 0) return '';
    if (spec.denyIds && spec.denyIds.indexOf(cid) >= 0) return '';
    if (spec.allowPrefix && cid.indexOf(spec.allowPrefix) !== 0) return '';
    if (spec.denyPrefix && cid.indexOf(spec.denyPrefix) === 0) return '';
    if (spec.sectionId === 'section-companion-state') {
      return cid.indexOf('comp') === 0 ? 'compSaveCfgBtn' : 'agySchSaveCfgBtn';
    }
    if (spec.sectionId === 'section-social-v2') {
      if (cid.indexOf('cg') === 0) return 'cgSaveBtn';
      return document.getElementById('v2ConfigSaveTop') ? 'v2ConfigSaveTop' : 'v2ConfigSave';
    }
    for (var i = 0; i < spec.saveBtnIds.length; i++) {
      if (document.getElementById(spec.saveBtnIds[i])) return spec.saveBtnIds[i];
    }
    return spec.saveBtnIds[0] || '';
  }
  function scheduleSectionAutoSave(sectionId, saveBtnId, delayMs) {
    if (!saveBtnId) return false;
    var btn = document.getElementById(saveBtnId);
    if (!btn || btn.disabled) return false;
    var setTimer = typeof window !== 'undefined' && typeof window.__lgSetTimeout === 'function' ? window.__lgSetTimeout : setTimeout;
    var clearTimer = typeof window !== 'undefined' && typeof window.__lgClearTimeout === 'function' ? window.__lgClearTimeout : clearTimeout;
    var prev = autoSaveTimers.get(saveBtnId);
    if (prev) clearTimer(prev);
    var wait = typeof delayMs === 'number' ? delayMs : 320;
    var timer = setTimer(function () {
      autoSaveTimers.delete(saveBtnId);
      var liveBtn = document.getElementById(saveBtnId);
      if (liveBtn && !liveBtn.disabled && typeof liveBtn.click === 'function') {
        window.__lgSilentAutoSaveCtx = {
          sectionId: sectionId,
          saveBtnId: saveBtnId,
          expiresAt: Date.now() + 2200,
        };
        liveBtn.click();
        if (window.__lgAppleMotion && typeof window.__lgAppleMotion.showAutoSaveWhisper === 'function') {
          window.__lgAppleMotion.showAutoSaveWhisper(sectionId);
        }
      }
    }, wait);
    autoSaveTimers.set(saveBtnId, timer);
    return true;
  }
  for (var si = 0; si < AUTO_SAVE_SECTIONS.length; si++) {
    (function (spec) {
      var sec = document.getElementById(spec.sectionId);
      for (var bi = 0; bi < spec.saveBtnIds.length; bi++) {
        var sBtn = document.getElementById(spec.saveBtnIds[bi]);
        if (sBtn && sBtn.classList) sBtn.classList.add('is-lg-autosave-managed');
      }
      if (!sec || typeof sec.addEventListener !== 'function') return;
      sec.addEventListener('change', function (ev) {
        if (ev && ev.__v2AutoSaveHandled) return;
        var t = ev && ev.target;
        if (!t || !t.tagName) return;
        var tag = String(t.tagName).toUpperCase();
        var type = String(t.type || '').toLowerCase();
        var isTrackedText = tag === 'INPUT' && type === 'text' && spec.textChangeIds && spec.textChangeIds.indexOf(String(t.id || '')) >= 0;
        if (tag === 'SELECT' || isTrackedText || (tag === 'INPUT' && (type === 'checkbox' || type === 'range'))) {
          if (t.dataset && t.dataset.noAutosave === '1') return;
          var targetBtnId = resolveAutoSaveButtonId(spec, t);
          if (targetBtnId) scheduleSectionAutoSave(spec.sectionId, targetBtnId, 320);
        }
      });
    })(AUTO_SAVE_SECTIONS[si]);
  }
  window.__lgAppleHig = {
    applyPlatformShortcutGlyphs: applyPlatformShortcutGlyphs,
    scheduleSectionAutoSave: scheduleSectionAutoSave,
    resolveAutoSaveButtonId: resolveAutoSaveButtonId,
    autoSaveSections: AUTO_SAVE_SECTIONS,
  };
}
function initGlassPageMotion(isGoogleVariantMode) {
  var activePageEnterTimer = null;
  var lastEnteredPrimaryPage = '';
  function triggerPrimaryPageFocalEntrance(pageKey) {
    if (isGoogleVariantMode() || !pageKey || pageKey === lastEnteredPrimaryPage) return 0;
    var rootEl = document.documentElement;
    if (rootEl && rootEl.classList && rootEl.classList.contains('spring-reduced-motion')) return 0;
    lastEnteredPrimaryPage = String(pageKey);
    var setTimer = typeof window !== 'undefined' && typeof window.__lgSetTimeout === 'function' ? window.__lgSetTimeout : setTimeout;
    var clearTimer = typeof window !== 'undefined' && typeof window.__lgClearTimeout === 'function' ? window.__lgClearTimeout : clearTimeout;
    if (activePageEnterTimer) {
      clearTimer(activePageEnterTimer);
      activePageEnterTimer = null;
    }
    if (typeof document.querySelectorAll !== 'function') return 0;
    var prevNodes = document.querySelectorAll('.is-lg-page-entering');
    for (var p = 0; p < prevNodes.length; p++) {
      if (prevNodes[p].classList) prevNodes[p].classList.remove('is-lg-page-entering');
    }
    var allCards = document.querySelectorAll('section, .card, [data-page]');
    var cards = [];
    for (var ci = 0; ci < allCards.length; ci++) {
      var cand = allCards[ci];
      var dp = (cand && cand.dataset && cand.dataset.page) || (cand && typeof cand.getAttribute === 'function' && cand.getAttribute('data-page')) || '';
      if (dp === pageKey) cards.push(cand);
    }
    var count = 0;
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      if (!c || c.hidden) continue;
      // prettier-ignore
      if (c.classList && !c.classList.contains("is-stagger-pop")) {
                c.classList.add('is-lg-page-entering');
                count += 1;
            }
    }
    if (count > 0) {
      activePageEnterTimer = setTimer(function () {
        activePageEnterTimer = null;
        var liveNodes = document.querySelectorAll('.is-lg-page-entering');
        for (var j = 0; j < liveNodes.length; j++) {
          if (liveNodes[j].classList) liveNodes[j].classList.remove('is-lg-page-entering');
        }
      }, 150);
    }
    return count;
  }
  if (typeof document.addEventListener === 'function') {
    if (typeof document.querySelector === 'function') {
      var initNav = document.querySelector(
        '.sidebar [data-view].active, .nav-item[data-view].active, .sidebar [data-page].active, .nav-item[data-page].active',
      );
      var initPage = initNav && initNav.dataset ? initNav.dataset.view || initNav.dataset.page || '' : '';
      if (initPage) {
        lastEnteredPrimaryPage = initPage;
      }
    }
    document.addEventListener('click', function (ev) {
      var navBtn =
        ev && ev.target && typeof ev.target.closest === 'function'
          ? ev.target.closest('.sidebar [data-view], .nav-item[data-view], .sidebar [data-page], .nav-item[data-page]')
          : null;
      var targetPage = navBtn && navBtn.dataset ? navBtn.dataset.view || navBtn.dataset.page || '' : '';
      if (!targetPage || targetPage === lastEnteredPrimaryPage) return;
      Promise.resolve().then(function () {
        triggerPrimaryPageFocalEntrance(targetPage);
      });
    });
  }
  return triggerPrimaryPageFocalEntrance;
}
(function initGlassMotion() {
  const isGoogleVariantMode = initGlassIcons();
  initGlassPreferences(initGlassShortcuts());
  // 8) v3.5.0-beta.48: 五项苹果流体动效控制器
  var whisperTimers = new Map();
  function showAutoSaveWhisper(sectionId) {
    if (!sectionId) return false;
    var sec = document.getElementById(sectionId);
    if (!sec || typeof sec.querySelector !== 'function') return false;
    var host = sec.querySelector('h2, h3, .card-head-unified h2, summary') || sec;
    var badge = sec.querySelector('.lg-autosave-whisper');
    if (!badge && typeof document.createElement === 'function') {
      badge = document.createElement('span');
      badge.className = 'lg-autosave-whisper';
      badge.setAttribute('role', 'status');
      badge.setAttribute('aria-live', 'polite');
      badge.innerHTML =
        '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.2 4.2L19 7"/></svg><span>已保存</span>';
      if (host && typeof host.appendChild === 'function') {
        host.appendChild(badge);
      }
    }
    if (!badge) return false;
    if (badge.classList) badge.classList.remove('is-fading');
    var prev = whisperTimers.get(sectionId);
    var setTimer = typeof window !== 'undefined' && typeof window.__lgSetTimeout === 'function' ? window.__lgSetTimeout : setTimeout;
    var clearTimer = typeof window !== 'undefined' && typeof window.__lgClearTimeout === 'function' ? window.__lgClearTimeout : clearTimeout;
    if (prev) {
      if (prev.fadeId) clearTimer(prev.fadeId);
      if (prev.removeId) clearTimer(prev.removeId);
    }
    var fadeId = setTimer(function () {
      if (badge && badge.classList) badge.classList.add('is-fading');
    }, 1050);
    var removeId = setTimer(function () {
      whisperTimers.delete(sectionId);
      if (badge && badge.parentNode && typeof badge.parentNode.removeChild === 'function') {
        badge.parentNode.removeChild(badge);
      }
    }, 1280);
    whisperTimers.set(sectionId, { fadeId: fadeId, removeId: removeId });
    return true;
  }
  function runThemeViewTransition(mutatorFn) {
    if (typeof mutatorFn !== 'function') return false;
    var rootEl = document.documentElement;
    var reduced = Boolean(rootEl && rootEl.classList && rootEl.classList.contains('spring-reduced-motion'));
    var vtFn = !reduced && typeof document.startViewTransition === 'function' ? document.startViewTransition.bind(document) : null;
    if (!vtFn) {
      mutatorFn();
      return false;
    }
    if (rootEl && rootEl.classList) rootEl.classList.add('is-lg-view-transition');
    var cleanUp = function () {
      if (rootEl && rootEl.classList) rootEl.classList.remove('is-lg-view-transition');
    };
    try {
      var vt = vtFn(function () {
        mutatorFn();
      });
      if (vt && vt.finished && typeof vt.finished.then === 'function') {
        vt.finished.then(cleanUp, cleanUp);
      } else {
        setTimeout(cleanUp, 180);
      }
      return true;
    } catch (_) {
      cleanUp();
      mutatorFn();
      return false;
    }
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener(
      'click',
      function (ev) {
        if (!ev || !ev.isTrusted || ev.__lgVtWrapped) return;
        if (typeof document.startViewTransition !== 'function') return;
        const t =
          ev.target && typeof ev.target.closest === 'function'
            ? ev.target.closest('#themeToggle, #bgModeLight, #bgModeDark, [data-bg-variant], [data-lg-preset]')
            : null;
        if (!t) return;
        var rootEl = document.documentElement;
        if (rootEl && rootEl.classList && rootEl.classList.contains('spring-reduced-motion')) return;
        ev.stopImmediatePropagation();
        ev.preventDefault();
        runThemeViewTransition(function () {
          if (typeof MouseEvent === 'function' && typeof t.dispatchEvent === 'function') {
            var synth = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
            synth.__lgVtWrapped = true;
            t.dispatchEvent(synth);
          } else if (typeof t.click === 'function') {
            t.click();
          }
        });
      },
      true,
    );
  }
  const triggerPrimaryPageFocalEntrance = initGlassPageMotion(isGoogleVariantMode);
  window.__lgAppleMotion = {
    showAutoSaveWhisper: showAutoSaveWhisper,
    runThemeViewTransition: runThemeViewTransition,
    triggerPrimaryPageFocalEntrance: triggerPrimaryPageFocalEntrance,
  };
})();
function createIconNormalization({ EXEMPT_IDS, SF_DYNAMIC_PATHS, STATUS_DOT_MAP, LEAD_TOKEN_RE, DYNAMIC_TARGET_SEL }) {
  function isExemptFromMonochrome(el) {
    if (!el || !el.classList) return true;
    if (el.id && EXEMPT_IDS[el.id]) return true;
    if (el.dataset && (el.dataset.compPreset || el.dataset.mcpPose || el.dataset.keepEmoji)) return true;
    if (el.classList.contains('mem-clarity-pill')) return true;
    if (typeof el.closest === 'function' && el.closest('.live-turn-card, #v2OpRecentEventTrail')) return true;
    return false;
  }
  function isGoogleVariantMode() {
    var tv = (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.themeVariant) || '';
    return String(tv).indexOf('google-') === 0;
  }
  function normalizeElementLeadingGlyph(el) {
    if (!el || isGoogleVariantMode() || isExemptFromMonochrome(el)) return false;
    if (el.querySelector && el.querySelector('.lg-sf-ico, .lg-status-dot')) return false;
    var first = el.firstChild || null;
    if (!first || first.nodeType !== 3) {
      if (el.children && el.children.length > 0) return false;
      var rawTxt = typeof el.textContent === 'string' ? el.textContent : '';
      var mTxt = LEAD_TOKEN_RE.exec(rawTxt);
      if (!mTxt || !el.appendChild || typeof document.createElement !== 'function') return false;
      var tok0 = mTxt[1];
      var rest0 = rawTxt.slice(mTxt[0].length);
      if (!rest0) return false;
      el.textContent = rest0;
      if (STATUS_DOT_MAP[tok0]) {
        var dot0 = document.createElement('span');
        dot0.className = 'lg-status-dot ' + STATUS_DOT_MAP[tok0];
        if (dot0.setAttribute) dot0.setAttribute('aria-hidden', 'true');
        if (typeof el.prepend === 'function') el.prepend(dot0);
        else el.appendChild(dot0);
        return true;
      } else if (SF_DYNAMIC_PATHS[tok0]) {
        var svg0 =
          typeof document.createElementNS === 'function' ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : document.createElement('svg');
        if (svg0.setAttribute) {
          svg0.setAttribute('class', 'lg-sf-ico');
          svg0.setAttribute('viewBox', '0 0 24 24');
          svg0.setAttribute('aria-hidden', 'true');
          svg0.setAttribute('fill', 'none');
          svg0.setAttribute('stroke', 'currentColor');
          svg0.setAttribute('stroke-width', '1.8');
          svg0.setAttribute('stroke-linecap', 'round');
          svg0.setAttribute('stroke-linejoin', 'round');
        }
        if (svg0.classList && typeof svg0.classList.add === 'function') {
          svg0.classList.add('lg-sf-ico');
        } else if (typeof svg0.className === 'string') {
          svg0.className = 'lg-sf-ico';
        }
        svg0.innerHTML = SF_DYNAMIC_PATHS[tok0];
        if (typeof el.prepend === 'function') el.prepend(svg0);
        else el.appendChild(svg0);
        return true;
      }
      return false;
    }
    if (typeof first.nodeValue !== 'string') return false;
    var m = LEAD_TOKEN_RE.exec(first.nodeValue);
    if (!m) return false;
    var tok = m[1];
    var rest = first.nodeValue.slice(m[0].length);
    if (!rest && (!el.childNodes || el.childNodes.length <= 1)) return false;
    first.nodeValue = rest;
    if (STATUS_DOT_MAP[tok]) {
      var dot = document.createElement('span');
      dot.className = 'lg-status-dot ' + STATUS_DOT_MAP[tok];
      dot.setAttribute('aria-hidden', 'true');
      el.insertBefore(dot, first);
      return true;
    }
    var svgPath = SF_DYNAMIC_PATHS[tok];
    if (!svgPath) return false;
    var tmp = document.createElement('span');
    tmp.innerHTML =
      '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      svgPath +
      '</svg>';
    if (tmp.firstChild) el.insertBefore(tmp.firstChild, first);
    return true;
  }
  function normalizeSubtreeMonochromeIcons(root) {
    if (!root || isGoogleVariantMode()) return 0;
    var count = 0;
    if ('matches' in root && root.matches(DYNAMIC_TARGET_SEL)) {
      if (normalizeElementLeadingGlyph(root)) count += 1;
    }
    if (typeof root.querySelectorAll === 'function') {
      var list = root.querySelectorAll(DYNAMIC_TARGET_SEL);
      for (var i = 0; i < list.length; i++) {
        if (normalizeElementLeadingGlyph(list[i])) count += 1;
      }
    }
    return count;
  }
  return { isGoogleVariantMode, normalizeElementLeadingGlyph, normalizeSubtreeMonochromeIcons };
}
