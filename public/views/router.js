const consolePageAliases = {
  whitelist: 'sessions',
  roles: 'persona',
  role: 'persona',
  mem: 'memory',
  v2: 'social-v2',
  v1: 'social-v2',
  bili: 'bilibili',
  tg: 'telegram',
  tele: 'telegram',
  dc: 'discord',
  wx: 'wechat',
  weixin: 'wechat',
  dy: 'douyin',
  music: 'ncm',
  netease: 'ncm',
  settings: 'operations',
  store: 'market',
  plugins: 'market',
};
function normalizeConsolePage(page) {
  const raw = String(page || '').trim();
  if (raw.startsWith('ext:')) {
    const extId = raw.slice(4).trim();
    if (extId && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(extId)) {
      return `ext:${extId}`;
    }
    return 'overview';
  }
  const extAliasMap = window.__extCapsuleAliases;
  if (extAliasMap && Object.hasOwn(extAliasMap, raw)) {
    const extView = String(extAliasMap[raw] || '');
    const extId = extView.startsWith('ext:') ? extView.slice(4) : '';
    if (extId && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(extId)) {
      return `ext:${extId}`;
    }
  }
  const mapped = Object.hasOwn(consolePageAliases, raw) ? consolePageAliases[raw] : raw;
  return Object.hasOwn(consolePages, mapped) ? mapped : 'overview';
}
// One lifecycle per console instance, including MCP hot reloads.
function createPageLifecycle() {
  const refreshed = new Map();
  let generation = 0;
  let timer = null;
  function cancel() {
    generation++;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function hydrate(page, deferred, force, run) {
    cancel();
    const last = refreshed.get(page);
    if (deferred && !force && last !== undefined && Date.now() - last < 20000) return;
    const token = generation;
    const execute = () => {
      if (token !== generation) return;
      timer = null;
      run();
      if (token === generation) refreshed.set(page, Date.now());
    };
    if (deferred) timer = setTimeout(execute, 340);
    else execute();
  }
  return { booted: new Set(), contactsFetched: false, sliderFrame: 0, cancel, hydrate };
}
const pageLifecycle = createPageLifecycle();
function ensurePageBootLoaded(page) {
  const rawPage = normalizeConsolePage(page);
  page = rawPage === 'access' ? 'sessions' : rawPage;
  if (!window.__allViewsBootstrapped || pageLifecycle.booted.has(page)) return;
  pageLifecycle.booted.add(page);
  if (page === 'overview') {
    if (typeof refreshSessions === 'function') void refreshSessions();
    if (typeof refreshOverviewLivePreview === 'function') void refreshOverviewLivePreview();
    if (!pageLifecycle.contactsFetched && typeof fetchContactsQuietly === 'function') {
      pageLifecycle.contactsFetched = true;
      void fetchContactsQuietly({ manual: false });
    }
  } else if (page === 'persona') {
    if (typeof refreshRoles === 'function') void refreshRoles();
    if (typeof refreshSharedMemory === 'function') void refreshSharedMemory({ fillForm: true });
    if (typeof refreshSimPrompt === 'function') void refreshSimPrompt();
  } else if (page === 'memory') {
    if (typeof refreshSqliteMemoryOverview === 'function') void refreshSqliteMemoryOverview();
    if (typeof refreshSharedMemory === 'function') void refreshSharedMemory({ fillForm: true });
  } else if (page === 'bilibili') {
    if (typeof refreshBiliAdmin === 'function') void refreshBiliAdmin({ verify: true, fillForm: true });
  } else if (page === 'telegram' || page === 'discord') {
    void loadChatBotSettings(page);
  } else if (page === 'wechat') {
    if (typeof loadWechatDualPanel === 'function') void loadWechatDualPanel({ fillForm: true, loadContacts: true });
  } else if (page === 'ncm') {
    if (typeof refreshNcmAdmin === 'function') void refreshNcmAdmin({ fillForm: true });
  } else if (page === 'sessions') {
    if (typeof refreshSessions === 'function') void refreshSessions();
    if (typeof loadSecurity === 'function') void loadSecurity();
    if (typeof loadRemoteTaskPanel === 'function') void loadRemoteTaskPanel({ fillForm: true });
    if (typeof loadJoinRequestsPanel === 'function') void loadJoinRequestsPanel({ fillForm: true });
  } else if (page === 'social-v2') {
    if (typeof loadV2Config === 'function') void loadV2Config({ preserveFocused: true });
    if (typeof refreshV2Activity === 'function') void refreshV2Activity();
    if (typeof loadV2ToolLog === 'function') void loadV2ToolLog();
    if (typeof loadQzoneStatus === 'function') void loadQzoneStatus({ fillForm: true });
  } else if (page === 'slang') {
    if (typeof refreshSlang === 'function') void refreshSlang();
    if (typeof loadSlangConfig === 'function') void loadSlangConfig();
  } else if (page === 'access') {
    if (typeof loadSecurity === 'function') void loadSecurity();
    if (typeof loadRemoteTaskPanel === 'function') void loadRemoteTaskPanel({ fillForm: true });
    if (typeof loadJoinRequestsPanel === 'function') void loadJoinRequestsPanel({ fillForm: true });
  } else if (page === 'operations') {
    if (typeof refreshPresets === 'function') void refreshPresets();
    if (typeof refreshSimPrompt === 'function') void refreshSimPrompt();
  } else if (page === 'usage') {
    if (typeof refreshUsage === 'function') void refreshUsage();
    if (typeof refreshUsageChart === 'function') void refreshUsageChart();
    if (typeof refreshUsageRecent === 'function') void refreshUsageRecent();
  }
}
window.ensurePageBootLoaded = ensurePageBootLoaded;
var LG_BOTTOM_DOCK_SPECS = [
  { id: 'personaMainTabs', page: 'persona' },
  {
    id: 'memMainTabs',
    page: 'memory',
    isVisible: () => {
      const sec = document.getElementById('section-sqlite-memory');
      return Boolean(!sec || !sec.hidden);
    },
  },
  { id: 'v2MainTabs', page: 'social-v2' },
  { id: 'slangMainTabs', page: 'slang' },
  { id: 'obJumpNav', page: 'onboarding' },
  { id: 'sessionsJumpNav', page: 'sessions' },
  { id: 'biliJumpNav', page: 'bilibili' },
  { id: 'douyinJumpNav', page: 'douyin' },
  { id: 'ncmJumpNav', page: 'ncm' },
  { id: 'accessJumpNav', page: 'access' },
  { id: 'opsJumpNav', page: 'operations' },
  { id: 'marketMainTabs', page: 'market' },
];
function syncLiquidBottomDock(page) {
  const host = document.getElementById('lgBottomDockHost');
  if (!host) return null;
  const activePage = normalizeConsolePage(page || (typeof currentConsolePage === 'string' ? currentConsolePage : 'overview'));
  const useBottomDock = !isStreamlinedMotionTheme();
  bindBottomDockEvents(host);
  const pWrap = document.getElementById('personaSubNavWrap');
  if (pWrap) pWrap.classList?.toggle('is-dock-emptied', useBottomDock);
  let activeDockBar = null;
  if (useBottomDock) {
    for (const spec of LG_BOTTOM_DOCK_SPECS) {
      const bar = document.getElementById(spec.id);
      if (!bar) continue;
      if (!bar.__lgDockHomeAnchor && bar.parentNode && bar.parentNode !== host && typeof document.createComment === 'function') {
        const anchor = document.createComment('lg-dock-home:' + spec.id);
        bar.parentNode.insertBefore(anchor, bar);
        bar.__lgDockHomeAnchor = anchor;
      }
      if (bar.parentNode !== host) {
        host.appendChild(bar);
      }
      bar.classList?.add('lg-bottom-dock');
      const show = spec.page === activePage && (typeof spec.isVisible === 'function' ? spec.isVisible() : true);
      bar.hidden = !show;
      bar.classList?.toggle('is-dock-active', show);
      if (show) activeDockBar = bar;
    }
    host.hidden = !activeDockBar;
    if (document.documentElement?.dataset) {
      document.documentElement.dataset.lgHasBottomDock = activeDockBar ? '1' : '0';
    }
    if (activeDockBar) {
      window.__lgHorizontalScrollMask?.syncElement?.(activeDockBar);
    }
  } else {
    for (const spec of LG_BOTTOM_DOCK_SPECS) {
      const bar = document.getElementById(spec.id);
      if (!bar) continue;
      bar.classList?.remove('lg-bottom-dock', 'is-dock-active');
      if (bar.__lgDockHomeAnchor && bar.__lgDockHomeAnchor.parentNode && bar.parentNode === host) {
        bar.__lgDockHomeAnchor.parentNode.insertBefore(bar, bar.__lgDockHomeAnchor.nextSibling);
      }
      if (bar.dataset?.page) {
        bar.hidden = bar.dataset.page !== activePage;
      } else {
        bar.hidden = false;
      }
      window.__lgHorizontalScrollMask?.syncElement?.(bar);
    }
    host.hidden = true;
    if (document.documentElement?.dataset) {
      document.documentElement.dataset.lgHasBottomDock = '0';
    }
  }
  return activeDockBar;
}
window.syncLiquidBottomDock = syncLiquidBottomDock;
function setConsolePage(page, { updateHash = true, focus = false, target = '' } = {}) {
  flushActiveSubTabExits();
  pageLifecycle.cancel();
  const rawPage = normalizeConsolePage(page);
  if (rawPage === 'access' && !target) target = 'section-remote-task';
  page = rawPage === 'access' ? 'sessions' : rawPage;
  const prevPage = typeof currentConsolePage === 'string' ? currentConsolePage : '';
  const navMotion = resolvePrimaryNavDirection(prevPage, page);
  const isInteractiveSwitch = Boolean(window.__allViewsBootstrapped && navMotion.changed);
  if (isInteractiveSwitch && typeof window.__lgYieldWebglForTransition === 'function') {
    window.__lgYieldWebglForTransition(380);
  }
  const gpPage = document.getElementById('v2GroupProactivePage');
  if (currentConsolePage === 'social-v2' && page !== currentConsolePage && gpPage && !gpPage.hidden) {
    if (typeof closeProactiveGroups === 'function') closeProactiveGroups(false);
  }
  const opPage = document.getElementById('v2OwnerProactivePage');
  if (currentConsolePage === 'social-v2' && page !== currentConsolePage && opPage && !opPage.hidden) {
    if (typeof closeOwnerProactivePage === 'function') closeOwnerProactivePage(false);
  }
  const mcPage = document.getElementById('v2MusicConfigPage');
  if (currentConsolePage === 'social-v2' && page !== currentConsolePage && mcPage && !mcPage.hidden) {
    if (typeof closeMusicConfigPage === 'function') closeMusicConfigPage(false);
  }
  if (isInteractiveSwitch) {
    // 清理可能残留的旧页克隆层，保持与切入第一页一致的清透无重影级联弹簧入场
    document.querySelectorAll?.('.lg-page-exit-ghost')?.forEach((n) => {
      try {
        n.remove();
      } catch {
        globalThis.noteFallback?.('router:cleanup:setConsolePage.remove');
      }
    });
  }
  if (currentConsolePage !== page && (currentConsolePage === 'discord' || currentConsolePage === 'telegram')) {
    leaveChatBotSettings(currentConsolePage);
    pageLifecycle.booted.delete(currentConsolePage);
  }
  currentConsolePage = page;
  if (typeof window !== 'undefined' && window.HakimiStore) window.HakimiStore.set('activePage', page);
  const footerCreditEl = document.getElementById('footerPageCreditLine');
  if (footerCreditEl) {
    const pageCreditText = page === 'ncm' ? '网易云音乐接入功能致谢：群友嗯嗯' : page === 'market' ? '插件商店功能致谢：管理猫猫修理工' : '';
    footerCreditEl.textContent = pageCreditText;
    footerCreditEl.hidden = !pageCreditText;
  }
  const isExtPage = page.startsWith('ext:');
  const activeExtId = isExtPage ? page.slice(4) : '';
  const activeExt = isExtPage && window.__installedExtensionsMap instanceof Map ? window.__installedExtensionsMap.get(activeExtId) : null;
  const extPageEl = document.getElementById('extCapsulePage');
  if (extPageEl && isExtPage) {
    extPageEl.dataset.page = page;
  }
  // Keep the first WeChat status/contact render out of the navigation animation.
  const deferWechatBoot = page === 'wechat' && isInteractiveSwitch && (updateHash || focus);
  if (!deferWechatBoot) ensurePageBootLoaded(page);
  revealConsoleSections(page, prevPage, target, isExtPage);
  markActiveNavigation(page);
  const bc = document.getElementById('breadcrumbPage');
  const pageTitleText = isExtPage ? activeExt?.capsuleLabel || activeExt?.name || activeExtId || '扩展插件' : consolePages[page][0];
  const pageDescText = isExtPage ? activeExt?.description || `扩展插件 ${activeExtId}` : consolePages[page][2];
  if (bc) bc.textContent = pageTitleText;
  document.getElementById('pageTitle').textContent = pageTitleText;
  document.getElementById('pageDescription').textContent = pageDescText;
  document.title = pageTitleText + ' · AGY哈基米控制台';
  if (isExtPage && typeof window.renderExtensionCapsulePage === 'function') {
    window.renderExtensionCapsulePage(activeExtId);
  }
  if (updateHash && location.hash !== '#' + page) history.pushState({}, '', '#' + page);
  closeConsoleSearch();
  // 所有文本与显隐 DOM 写入已全部完成，集中读取侧栏与主画布几何尺寸（全局单次布局计算）
  if (typeof window.syncPrimaryNavThumb === 'function') {
    window.syncPrimaryNavThumb({ immediate: !window.__allViewsBootstrapped });
  }
  // 触发当前页面所有顶层卡片按侧边栏相对上下方向执行纵向空间同频滑移与焦平面凝结
  triggerPageCardCascade(page, { dirY: navMotion.dirY, span: navMotion.span });
  scheduleIndicatorFrame(page);
  if (page === 'overview') tickBridgeUptimeDisplay();
  if (page !== 'bilibili' && typeof stopBiliQrPollLoop === 'function') stopBiliQrPollLoop();
  const runPageHydration = () => hydrateActivePage(page, deferWechatBoot);
  if (page === 'market' && typeof renderMarketPage === 'function') {
    renderMarketPage();
  }
  // 用户主动交互切页期间：
  // 1) 将后台 API 拉取推迟至 340ms（等主卡片弹簧与侧栏水滴完全落稳后再静默执行，彻底消除 155ms 撞在动画半山腰的二次掉帧）；
  // 2) 20 秒热缓存：刚访问过的页面来回切换时 0 请求、0 列表重建，秒切满帧；首屏引导与无哈希程序跳转则同步直发。
  pageLifecycle.hydrate(page, isInteractiveSwitch && (updateHash || focus), deferWechatBoot && !pageLifecycle.booted.has(page), runPageHydration);
  // 实时围观仅在 live 页且前台可见时建立 SSE 流，切离页面立即释放连接，杜绝占满 Chromium 同源 6 连接上限。
  if (page === 'live' && !document.hidden && typeof ensureLiveStream === 'function') {
    ensureLiveStream();
    if (typeof scheduleLiveAutoScroll === 'function') scheduleLiveAutoScroll();
  } else if (page !== 'live' && typeof teardownLiveStream === 'function') {
    teardownLiveStream();
  }
  if (focus) {
    document.getElementById('mainContent').focus({ preventScroll: true });
    document.getElementById(target || 'mainContent')?.scrollIntoView({
      block: 'start',
      behavior: 'instant',
    });
  }
}
const __origSetConsolePage = setConsolePage;
globalThis.setConsolePage = function wrappedSetConsolePage(page, opts) {
  const res = __origSetConsolePage(page, opts);
  try {
    window.HakimiPollScheduler?.notifyPageChange?.(currentConsolePage);
  } catch {
    globalThis.noteFallback?.('router:notify:wrappedSetConsolePage.notifyPageChange');
  }
  return res;
};
window.setConsolePage = setConsolePage;
function hydrateActivePage(page, deferWechatBoot) {
  if (currentConsolePage !== page) return;
  if (deferWechatBoot) ensurePageBootLoaded(page);
  if (page === 'overview') {
    if (typeof loadOnboardingConfig === 'function') void loadOnboardingConfig();
    void refreshOverviewCostMetric();
    void refreshOverviewLivePreview();
    void refreshOverviewExtras(lastKnownStatus, { force: true });
  } else if (page === 'slang') {
    if (typeof refreshSlang === 'function') void refreshSlang();
  } else if (page === 'persona') {
    if (typeof refreshRoles === 'function') void refreshRoles({ force: true });
    if (typeof currentPersonaTab === 'string' && currentPersonaTab === 'studio') {
      if (typeof loadRefImages === 'function') void loadRefImages();
    }
    if (typeof currentPersonaTab === 'string' && currentPersonaTab === 'stickers') {
      if (typeof loadStickerManager === 'function') void loadStickerManager();
      if (typeof loadKaomojiConfig === 'function') void loadKaomojiConfig();
    }
  } else if (page === 'memory') {
    if (typeof refreshSqliteMemoryOverview === 'function') void refreshSqliteMemoryOverview();
    if (typeof refreshSharedMemory === 'function') void refreshSharedMemory({ fillForm: !smFormInitialized });
  } else if (page === 'access') {
    if (typeof loadRemoteTaskPanel === 'function') void loadRemoteTaskPanel({ fillForm: false });
    if (typeof loadJoinRequestsPanel === 'function') void loadJoinRequestsPanel({ fillForm: false });
  } else if (page === 'operations') {
    if (typeof refreshExtensionsPanel === 'function') void refreshExtensionsPanel();
  } else if (page === 'market') {
    if (typeof renderMarketPage === 'function') renderMarketPage();
    if (typeof refreshExtensionMarket === 'function') void refreshExtensionMarket({ force: false });
  } else if (page === 'bilibili') {
    if (typeof refreshBiliAdmin === 'function') void refreshBiliAdmin({ fillForm: !biliFormLoaded });
  } else if (page === 'douyin') {
    if (typeof refreshDouyinAdmin === 'function') void refreshDouyinAdmin({ fillForm: !dyFormLoaded });
  } else if (page === 'ncm') {
    if (typeof refreshNcmAdmin === 'function') void refreshNcmAdmin({ fillForm: !window.__ncmFormLoaded });
  } else if (page === 'sessions') {
    if (typeof loadOnboardingConfig === 'function') void loadOnboardingConfig();
    if (typeof refreshSessions === 'function') void refreshSessions();
    if (!wlContactsAutoFetched && typeof fetchContactsQuietly === 'function') {
      wlContactsAutoFetched = true;
      void fetchContactsQuietly({ manual: false });
    }
  } else if (page === 'social-v2') {
    if (typeof loadV2Config === 'function' && !(typeof v2Dirty !== 'undefined' && v2Dirty && v2Dirty.size > 0)) {
      void loadV2Config({ preserveFocused: true });
    }
    if (typeof loadVoiceLibrary === 'function') loadVoiceLibrary();
    if (typeof renderV2WakeMonitor === 'function') void renderV2WakeMonitor();
    if (typeof loadSilenceJudge === 'function') void loadSilenceJudge();
    if (!cgFormInitialized && typeof refreshSessions === 'function') void refreshSessions();
  } else if (page === 'onboarding') {
    if (typeof loadOnboardingConfig === 'function') loadOnboardingConfig();
  }
}
// ── 左侧一级导航坞 (#mainNav) 液态玻璃二阶弹簧纵向滑动胶囊 + 轻拂动量选页 ──────────
(function mountPrimaryNavLiquidThumb() {
  const nav = document.getElementById('mainNav');
  if (!nav || nav.classList?.contains('has-lg-nav-thumb') || typeof document.createElement !== 'function') return;
  const thumb = document.createElement('span');
  if (!thumb || !thumb.style) return;
  thumb.className = 'lg-nav-thumb';
  thumb.setAttribute?.('aria-hidden', 'true');
  nav.prepend?.(thumb);
  nav.classList?.add('has-lg-nav-thumb');
  const st = initialNavState();
  function getActiveBtn() {
    return nav.querySelector?.('.nav-item.active') || null;
  }
  function getNavOffset(el) {
    let x = 0;
    let y = 0;
    let cur = el;
    let guard = 0;
    while (cur && cur !== nav && guard < 8) {
      x += Number(cur.offsetLeft) || 0;
      y += Number(cur.offsetTop) || 0;
      const nextParent = cur.offsetParent;
      if (!nextParent || (typeof nav.contains === 'function' && nextParent !== nav && !nav.contains(nextParent))) {
        break;
      }
      cur = nextParent;
      guard += 1;
    }
    return { x, y };
  }
  const paint = createNavPainter(nav, thumb, st, getNavOffset);
  const stepSpring = createNavSpring(st, paint.renderThumb);
  const sync = createNavSync(nav, thumb, st, getActiveBtn, getNavOffset, paint, stepSpring);
  window.syncPrimaryNavThumb = sync;
  nav.__lgNav = { sync, _state: st, getNavOffset, stepSpring };
})();
function initialNavState() {
  const st = {
    hiddenWhileInactive: false,
    x: 0,
    y: 0,
    y2: 0,
    w: 0,
    h: 0,
    tx: 0,
    ty: 0,
    ty2: 0,
    tw: 0,
    th: 0,
    vx: 0,
    vy: 0,
    vy2: 0,
    vw: 0,
    liftP: 0,
    vLift: 0,
    ready: false,
    raf: 0,
    lastTs: 0,
    pressing: false,
    dragging: false,
    fromDrag: false,
    travelDir: 1,
  };
  return st;
}
function createNavPainter(nav, thumb, st, getNavOffset) {
  let cachedTrackItems = null;
  function queryNavTrackItems() {
    return Array.from(nav.querySelectorAll?.('.nav-item, .nav-label') || []).filter(
      (el) =>
        el &&
        !el.hidden &&
        el.style?.display !== 'none' &&
        Number(el.offsetHeight) > 0 &&
        !(el.classList?.contains?.('nav-item') && el.closest?.('.nav-module-group.is-collapsed')),
    );
  }
  function getNavTrackItems() {
    if (cachedTrackItems) return cachedTrackItems;
    cachedTrackItems = queryNavTrackItems();
    return cachedTrackItems;
  }
  let cachedNavBtns = null;
  const state = { live: false };
  const lastNavVars = Object.create(null);
  const setNavVar = (prop, val) => {
    if (lastNavVars[prop] === val) return;
    lastNavVars[prop] = val;
    thumb.style.setProperty?.(prop, val);
  };
  const qNavVal = (v, steps = 40) => (v <= 0.004 ? '0' : v >= 0.992 ? '1' : (Math.round(v * steps) / steps).toFixed(3));
  function refreshCachedNavBtns() {
    cachedTrackItems = queryNavTrackItems();
    cachedNavBtns = cachedTrackItems
      .filter((b) => b.classList?.contains?.('nav-item'))
      .map((el) => {
        const p = getNavOffset(el);
        return { el, top: p.y, bottom: p.y + el.offsetHeight, h: el.offsetHeight };
      });
  }
  function clearNavOverlapVars() {
    nav.querySelectorAll?.('.nav-item').forEach((el) => {
      if (el.style?.getPropertyValue?.('--lg-nav-cov')) el.style.removeProperty('--lg-nav-cov');
    });
  }
  function syncNavOverlapVars(curTop, curBottom) {
    if (!cachedNavBtns || !cachedNavBtns.length) refreshCachedNavBtns();
    for (const item of cachedNavBtns || []) {
      const ov = Math.max(0, Math.min(curBottom, item.bottom) - Math.max(curTop, item.top));
      const ratio = item.h > 0 ? Math.min(1, ov / item.h) : 0;
      const q = ratio <= 0.02 ? '0' : ratio >= 0.98 ? '1' : (Math.round(ratio * 20) / 20).toFixed(2);
      if (item.el._lgLastCov !== q) {
        item.el._lgLastCov = q;
        item.el.style.setProperty('--lg-nav-cov', q);
      }
    }
  }
  function resetOverlap() {
    clearNavOverlapVars();
    cachedNavBtns = null;
    cachedTrackItems = null;
  }
  function hideLive() {
    if (state.live) {
      state.live = false;
      nav.classList?.toggle?.('is-nav-live', false);
    }
  }
  const renderThumb = createThumbRenderer(nav, thumb, st, {
    getNavTrackItems,
    setNavVar,
    qNavVal,
    syncNavOverlapVars,
    resetOverlap,
    state,
  });
  return { renderThumb, resetOverlap, hideLive, refreshCachedNavBtns };
}
function createThumbRenderer(nav, thumb, st, paint) {
  const { getNavTrackItems, setNavVar, qNavVal, syncNavOverlapVars, resetOverlap, state } = paint;
  let lastNavW = -1;
  let lastNavH = -1;
  let lastNavDrag = false;
  function renderThumb() {
    const baseH = Math.max(24, st.th || st.h || 36);
    const rawTop = Math.min(st.y, st.y2 - baseH * 0.85);
    const rawBottom = Math.max(st.y2, rawTop + baseH * 0.92);
    const rawSpan = rawBottom - rawTop;
    const maxSpan = baseH * 1.6;
    let curTop = rawTop;
    let curH = rawSpan;
    if (curH > maxSpan) {
      // 跨远距离跳跃时限制液滴最大拉长到 1.6x，锚定在前沿方向
      if (st.travelDir >= 0) curTop = rawBottom - maxSpan;
      curH = maxSpan;
    }
    const stretchRatio = Math.max(1, curH / baseH);
    const squeezePx = Math.min(4, Math.max(0, st.w - st.w / Math.sqrt(stretchRatio)));
    const curW = Math.max(0, st.w - squeezePx);
    const curX = st.x + squeezePx * 0.5;
    const leadSpeed = Math.max(Math.abs(st.vy), Math.abs(st.vy2));
    const dist = Math.max(Math.abs(st.ty - st.y), Math.abs(st.ty2 - st.y2));
    const speedNorm = Math.min(1, leadSpeed / 680);
    const stretchNorm = Math.min(1, (stretchRatio - 1) / 0.45);
    const liftClamped = Math.max(0, Math.min(1, st.liftP));
    const flight = Math.max(
      st.pressing || st.dragging ? 0.88 : 0,
      Math.min(1, Math.max(speedNorm, stretchNorm * 0.9, dist > 2 ? Math.min(0.85, dist / 42) : 0, liftClamped * 0.85)),
    );
    // 等比微起泡（1.0 -> 1.036），不改变宽高比以严格保持 11px 真圆角
    const bubbleScale = 1 + 0.036 * liftClamped;
    const isLive = Boolean(st.pressing || st.dragging || liftClamped > 0.03 || flight > 0.04 || dist > 0.5);
    const liveTextLens = Boolean(st.pressing || st.dragging || flight > 0.12 || dist > 3);
    if (Math.abs(curW - lastNavW) >= 0.1) {
      thumb.style.width = `${curW.toFixed(1)}px`;
      lastNavW = curW;
    }
    if (Math.abs(curH - lastNavH) >= 0.1) {
      thumb.style.height = `${curH.toFixed(1)}px`;
      lastNavH = curH;
    }
    thumb.style.transform = `translate3d(${curX.toFixed(2)}px, ${curTop.toFixed(2)}px, 0) scale(${bubbleScale.toFixed(4)})`;
    const chromaRaw = Math.min(
      1,
      Math.max(leadSpeed / 260, stretchNorm * 1.15, dist > 4 ? Math.min(0.95, dist / 28) : 0, st.pressing || st.dragging ? 0.92 : 0),
    );
    setNavVar('--nav-flight', qNavVal(flight, 36));
    setNavVar('--nav-chroma', qNavVal(chromaRaw, 32));
    setNavVar('--nav-lift', qNavVal(liftClamped, 36));
    if (leadSpeed > 8) setNavVar('--nav-dir', st.vy + st.vy2 >= 0 ? '1' : '-1');
    if (isLive) {
      syncNavOverlapVars(curTop, curTop + curH);
    } else if (state.live) {
      resetOverlap();
    }
    if (state.live !== isLive) {
      state.live = isLive;
      nav.classList?.toggle?.('is-nav-live', isLive);
    }
    const dragNow = Boolean(st.dragging);
    if (lastNavDrag !== dragNow) {
      lastNavDrag = dragNow;
      nav.classList?.toggle?.('is-nav-dragging', dragNow);
    }
    if (typeof window.__lgSyncDropletLens === 'function') {
      const lensOn = Boolean(isLive && liveTextLens);
      // 滤镜贴图尺寸锁定在静止基准桶，长距离拉长全交由 GPU scale 合成，避免动画中途跨桶现场编码 PNG 卡顿
      const filterBaseW = Math.max(24, st.tw || st.w || curW);
      window.__lgSyncDropletLens(nav, {
        active: lensOn,
        items: lensOn ? getNavTrackItems() : null,
        x: curX,
        y: curTop,
        w: curW,
        h: curH,
        filterW: filterBaseW,
        filterH: baseH,
        sx: bubbleScale,
        sy: bubbleScale,
        skewDeg: 0,
        radiusPx: 11,
      });
    }
  }
  return renderThumb;
}
function createNavSpring(st, renderThumb) {
  function stepSpring(ts) {
    st.raf = 0;
    const dt = st.lastTs ? Math.min(0.032, Math.max(0.004, (ts - st.lastTs) / 1000)) : 0.016;
    st.lastTs = ts;
    const sub = dt * 0.25;
    const noMag = Boolean(document.documentElement?.dataset?.noMagnetic === '1');
    // 按触发方式选阻尼：点击 ζ=1.0（零回弹），拖拽松手 ζ=0.80（动量回弹），跟手 1:1 紧随
    const kLead = st.dragging ? 920 : st.fromDrag ? 520 : 560;
    const cLead = st.dragging ? 60.66 : st.fromDrag ? 36.49 : 47.33;
    const kTrail = st.dragging ? 920 : noMag ? kLead : st.fromDrag ? 300 : 260;
    const cTrail = st.dragging ? 60.66 : noMag ? cLead : st.fromDrag ? 27.71 : 32.25;
    const movingDown = st.travelDir >= 0;
    const kTop = movingDown ? kTrail : kLead;
    const cTop = movingDown ? cTrail : cLead;
    const kBot = movingDown ? kLead : kTrail;
    const cBot = movingDown ? cLead : cTrail;
    const kBox = 520;
    const cBox = 45.6;
    const baseH = Math.max(24, st.th || st.h || 36);
    const maxPhysSpan = baseH * 1.55;
    const dist = Math.max(Math.abs(st.ty - st.y), Math.abs(st.ty2 - st.y2));
    const tLift = st.pressing || st.dragging ? 1 : dist > 3 ? Math.min(0.85, dist / 46) : 0;
    for (let s = 0; s < 4; s += 1) {
      st.vy += ((st.ty - st.y) * kTop - st.vy * cTop) * sub;
      st.y += st.vy * sub;
      st.vy2 += ((st.ty2 - st.y2) * kBot - st.vy2 * cBot) * sub;
      st.y2 += st.vy2 * sub;
      // 物理牵引限制最大拉长：跨远距离跳跃时前沿带起后沿同步滑行，消除终点硬截断悬停卡顿
      if (st.y2 - st.y > maxPhysSpan) {
        if (movingDown) {
          st.y = st.y2 - maxPhysSpan;
          if (st.vy < st.vy2) st.vy = st.vy2;
        } else {
          st.y2 = st.y + maxPhysSpan;
          if (st.vy2 > st.vy) st.vy2 = st.vy;
        }
      }
      st.vx += ((st.tx - st.x) * kBox - st.vx * cBox) * sub;
      st.x += st.vx * sub;
      st.vw += ((st.tw - st.w) * kBox - st.vw * cBox) * sub;
      st.w += st.vw * sub;
      const kL = tLift > st.liftP ? 1200 : 240;
      const cL = tLift > st.liftP ? 69.3 : 31.0;
      st.vLift += ((tLift - st.liftP) * kL - st.vLift * cL) * sub;
      st.liftP += st.vLift * sub;
    }
    st.h = Math.max(20, st.y2 - st.y);
    const err = Math.abs(st.tx - st.x) + Math.abs(st.ty - st.y) + Math.abs(st.ty2 - st.y2) + Math.abs(st.tw - st.w);
    const vel = Math.abs(st.vx) + Math.abs(st.vy) + Math.abs(st.vy2) + Math.abs(st.vw);
    const liftSettled = Math.abs(st.liftP - tLift) < 0.005 && Math.abs(st.vLift) < 0.03;
    if (err < 0.22 && vel < 0.8 && liftSettled && !st.dragging && !st.pressing) {
      st.x = st.tx;
      st.y = st.ty;
      st.y2 = st.ty2;
      st.w = st.tw;
      st.h = st.th;
      st.vx = 0;
      st.vy = 0;
      st.vy2 = 0;
      st.vw = 0;
      st.liftP = 0;
      st.vLift = 0;
      st.fromDrag = false;
      st.lastTs = 0;
      renderThumb();
      return;
    }
    renderThumb();
    if (typeof requestAnimationFrame === 'function') st.raf = requestAnimationFrame(stepSpring);
  }
  return stepSpring;
}
function createNavSync(nav, thumb, st, getActiveBtn, getNavOffset, paint, stepSpring) {
  const { renderThumb, resetOverlap, hideLive, refreshCachedNavBtns } = paint;
  function sync({ immediate = false, fromDrag = false } = {}) {
    const rawBtn = getActiveBtn();
    const collapsedGroup = rawBtn?.closest?.('.nav-module-group.is-collapsed');
    const collapsedLabel = collapsedGroup && collapsedGroup.querySelector?.(':scope > .nav-label');
    const btn = collapsedLabel || rawBtn;
    const isHidden = !btn || Boolean(btn.hidden) || Boolean(btn.closest?.('[hidden]')) || btn.offsetWidth <= 0 || btn.offsetHeight <= 0;
    if (isHidden) {
      if (st.raf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(st.raf);
        st.raf = 0;
      }
      st.lastTs = 0;
      resetOverlap();
      if (thumb.style.opacity !== '0') thumb.style.opacity = '0';
      st.hiddenWhileInactive = true;
      hideLive();
      if (typeof window.__lgSyncDropletLens === 'function') {
        window.__lgSyncDropletLens(nav, { active: false, items: null });
      }
      return;
    }
    const wasHidden = Boolean(st.hiddenWhileInactive);
    st.hiddenWhileInactive = false;
    if (thumb.style.opacity === '0') thumb.style.opacity = '';
    const pos = getNavOffset(btn);
    if (collapsedLabel) {
      // 吸附到折叠后的分组标题栏时，保持与标准 .nav-item 一致的舒展尺寸并垂直居中包裹，避免滑块变扁切字
      const refItem = nav.querySelector?.('.nav-item:not([hidden])');
      const targetH = Math.max(36, refItem?.offsetHeight || 38);
      const targetW = Math.max(btn.offsetWidth + 16, refItem?.offsetWidth || nav.clientWidth - 4);
      const padX = refItem ? getNavOffset(refItem).x : Math.max(0, pos.x - 8);
      const padY = Math.round((targetH - btn.offsetHeight) / 2);
      st.tx = padX;
      st.ty = pos.y - padY;
      st.tw = targetW;
      st.th = targetH;
      st.ty2 = st.ty + targetH;
    } else {
      st.tx = pos.x;
      st.ty = pos.y;
      st.tw = btn.offsetWidth;
      st.th = btn.offsetHeight;
      st.ty2 = pos.y + btn.offsetHeight;
    }
    const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) || document.documentElement?.classList?.contains('spring-reduced-motion'));
    if (!st.ready || immediate || wasHidden || reduced) {
      st.x = st.tx;
      st.y = st.ty;
      st.y2 = st.ty2;
      st.w = st.tw;
      st.h = st.th;
      st.vx = 0;
      st.vy = 0;
      st.vy2 = 0;
      st.vw = 0;
      st.liftP = 0;
      st.vLift = 0;
      st.pressing = false;
      st.dragging = false;
      st.fromDrag = false;
      st.ready = true;
      if (st.raf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(st.raf);
        st.raf = 0;
      }
      st.lastTs = 0;
      resetOverlap();
      renderThumb();
      if (typeof window.__lgSyncDropletLens === 'function') {
        window.__lgSyncDropletLens(nav, { active: false, items: null });
      }
      return;
    }
    const deltaY = st.ty - st.y;
    if (Math.abs(deltaY) > 1) st.travelDir = deltaY >= 0 ? 1 : -1;
    st.fromDrag = Boolean(fromDrag);
    refreshCachedNavBtns();
    if (!st.dragging && Math.abs(deltaY) > 8) {
      st.vLift = Math.max(st.vLift, 2.8);
    }
    if (!st.raf && typeof requestAnimationFrame === 'function') {
      st.lastTs = 0;
      st.raf = requestAnimationFrame(stepSpring);
    }
  }
  return sync;
}
(function bindPrimaryNavGestures() {
  const nav = document.getElementById('mainNav');
  if (!nav?.__lgNav?.stepSpring) return;
  const { sync, _state: st, getNavOffset, stepSpring } = nav.__lgNav;
  // 支持按住当前激活导航项上下拖拽轻拂快速掠过选页（按压瞬间化为 Apple 零底影清透水晶透镜，曲边掠过标题实时折射色散）
  bindNavDrag(nav, st, sync, getNavOffset, stepSpring);
  // A page switch can change the scrollbar and sidebar width in the first frame.
  // Re-measure the target without cancelling an in-flight spring.
  const syncNavLayout = () => sync({ immediate: !st.raf });
  window.addEventListener?.('resize', syncNavLayout);
  if (typeof ResizeObserver === 'function') {
    try {
      new ResizeObserver(syncNavLayout).observe(nav);
    } catch {
      globalThis.noteFallback?.('router:fallback:mountPrimaryNavLiquidThumb.observe');
    }
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncNavLayout);
})();
document.getElementById('sidebarServiceMonitor')?.addEventListener('click', () => {
  if (typeof setConsolePage === 'function') setConsolePage('overview');
});
// 全局快捷键：Ctrl+K / / 快速聚焦搜索；Esc 关闭抽屉或弹窗
document.addEventListener('keydown', (event) => {
  const key = String(event.key || '');
  const lowKey = key.toLowerCase();
  const globalSearchInput = document.getElementById('consoleSearch');
  const globalSearchResults = document.getElementById('searchResults');
  if ((event.ctrlKey || event.metaKey) && lowKey === 'k') {
    if (globalSearchInput) {
      event.preventDefault();
      globalSearchInput.focus();
      globalSearchInput.select?.();
    }
    return;
  }
  const activeTag = document.activeElement?.tagName;
  const isEditable = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || document.activeElement?.isContentEditable;
  if (key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !isEditable) {
    if (globalSearchInput) {
      event.preventDefault();
      globalSearchInput.focus();
    }
    return;
  }
  if (key === 'Escape') {
    if (globalSearchResults && !globalSearchResults.hidden && typeof window.closeConsoleSearch === 'function') {
      window.closeConsoleSearch();
      return;
    }
    const drawer = document.getElementById('sessionDetailDrawer');
    if (drawer && drawer.classList.contains('is-open') && typeof closeSessionDetailDrawer === 'function') {
      closeSessionDetailDrawer();
      return;
    }
    const stickerOverlay = document.getElementById('stickerEditModalOverlay');
    if (stickerOverlay && stickerOverlay.classList.contains('open') && typeof closeStickerEditModal === 'function') {
      closeStickerEditModal();
      return;
    }
    for (const overlayId of ['localInstallModalOverlay', 'modPublishModalOverlay', 'feedbackModalOverlay', 'updateModalOverlay']) {
      const ov = document.getElementById(overlayId);
      if (ov && ov.classList.contains('open')) {
        ov.classList.remove('open');
        return;
      }
    }
  }
});
// 独立配置页表单改动微提示
function bindSectionDirtyButton(sectionId, btnId) {
  const btn = document.getElementById(btnId);
  const sec = (sectionId ? document.getElementById(sectionId) : null) || btn?.closest?.('section, [data-page]') || null;
  if (!sec || !btn || btn.__catDirtyBound) return;
  btn.__catDirtyBound = true;
  const markDirty = (ev) => {
    if (!ev.isTrusted) return;
    if (ev.target && ev.target.closest('button')) return;
    btn.classList.add('is-dirty-hint');
  };
  sec.addEventListener('input', markDirty);
  sec.addEventListener('change', markDirty);
  btn.addEventListener('click', () => btn.classList.remove('is-dirty-hint'));
}
bindSectionDirtyButton('section-bili-config', 'biliSaveConfigBtn');
bindSectionDirtyButton('section-douyin-config', 'dySaveCfgBtn');
bindSectionDirtyButton('section-ncm-config', 'ncmSaveCfgBtn');
bindSectionDirtyButton('section-shared-memory', 'smSaveCfgBtn');
bindSectionDirtyButton('section-bot-permissions', 'permSaveBtn');
