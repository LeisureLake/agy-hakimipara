const consolePageAliases = {
  whitelist: 'sessions',
  roles: 'persona',
  role: 'persona',
  mem: 'memory',
  v2: 'social-v2',
  v1: 'social-v2',
  bili: 'bilibili',
  tg: 'telegram', tele: 'telegram', dc: 'discord',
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

  if (!host.__lgWheelBound && typeof host.addEventListener === 'function') {
    host.__lgWheelBound = true;
    host.addEventListener('wheel', (ev) => {
      const bar = ev.target?.closest?.('.lg-bottom-dock');
      if (!bar || (Number(bar.scrollWidth) || 0) <= (Number(bar.clientWidth) || 0) + 4) return;
      if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && ev.deltaY !== 0) {
        bar.scrollLeft += ev.deltaY;
        window.__lgHorizontalScrollMask?.syncElement?.(bar);
        ev.preventDefault?.();
      }
    }, { passive: false });
  }
  if (!window.__lgBottomDockThemeObsBound && typeof MutationObserver === 'function' && document.documentElement) {
    window.__lgBottomDockThemeObsBound = true;
    new MutationObserver(() => {
      const cur = typeof currentConsolePage === 'string' ? currentConsolePage : 'overview';
      const bar = syncLiquidBottomDock(cur);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (bar) bar.__lgSeg?.sync?.({ immediate: true });
          document.querySelectorAll('.v2-main-tabs.has-lg-thumb').forEach((el) => el?.__lgSeg?.sync?.({ immediate: true }));
        });
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme-variant'] });
  }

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
      try { n.remove(); } catch {}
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
    const pageCreditText = page === 'ncm'
      ? '网易云音乐接入功能致谢：群友嗯嗯'
      : (page === 'market' ? '插件商店功能致谢：管理猫猫修理工' : '');
    footerCreditEl.textContent = pageCreditText;
    footerCreditEl.hidden = !pageCreditText;
  }
  const isExtPage = page.startsWith('ext:');
  const activeExtId = isExtPage ? page.slice(4) : '';
  const activeExt = isExtPage && window.__installedExtensionsMap instanceof Map
    ? window.__installedExtensionsMap.get(activeExtId)
    : null;
  const extPageEl = document.getElementById('extCapsulePage');
  if (extPageEl && isExtPage) {
    extPageEl.dataset.page = page;
  }
  // Keep the first WeChat status/contact render out of the navigation animation.
  const deferWechatBoot = page === 'wechat' && isInteractiveSwitch && (updateHash || focus);
  if (!deferWechatBoot) ensurePageBootLoaded(page);
  document.querySelectorAll('[data-page]').forEach((el) => {
    if (el.id === 'onboardingQuickBanner') {
      el.hidden = page !== 'overview' || el.dataset?.shouldShow !== '1';
      return;
    }
    // Hidden pages have no live position to interpolate from on rapid re-entry.
    if (!el.hidden && el.dataset.page === prevPage && prevPage !== page) {
      pageCascadeCleanup.get(el)?.();
      el.querySelectorAll?.('.is-stagger-pop').forEach(child => pageCascadeCleanup.get(child)?.());
    }
    el.hidden = isExtPage ? el.id !== 'extCapsulePage' : el.dataset.page !== page;
  });
  // 紧跟在全局 [data-page] 切换后同步二级单焦点分栏与已连接自动收起状态，杜绝跨页泄漏与整页长墙堆叠
  if (page !== 'market' && typeof window.__catCloseMarketLightbox === 'function') {
    window.__catCloseMarketLightbox();
  }
  if (typeof window.syncOnboardingSectionVisibility === 'function') {
    window.syncOnboardingSectionVisibility();
  }
  if (page === 'social-v2' && typeof setV2MainTab === 'function') {
    if (target === 'section-v2-factcheck' || target === 'section-v2-trpg' || target === 'section-v2-tabletop' || target === 'section-v2-qzone' || target === 'section-v2-idiom') {
      if (typeof setV2AddonTab === 'function') setV2AddonTab(target, { animate: false });
      setV2MainTab('addons', { animate: false });
    } else if (target === 'v2OwnerProactivePage') {
      setV2MainTab('features', { animate: false });
      if (typeof openOwnerProactivePage === 'function') void openOwnerProactivePage();
    } else if (target === 'v2FriendProactivePage') {
      setV2MainTab('features', { animate: false });
      if (typeof openFriendProactivePage === 'function') void openFriendProactivePage();
    } else if (target === 'v2GroupProactivePage') {
      setV2MainTab('features', { animate: false });
      if (typeof openProactiveGroups === 'function') void openProactiveGroups();
    } else if (target === 'v2FeatureHub') {
      setV2MainTab('features', { animate: false });
    } else {
      setV2MainTab(typeof currentV2MainTab === 'string' ? currentV2MainTab : 'wake', { animate: false });
    }
  } else {
    const addonsNav = document.getElementById('v2AddonsSubTabs');
    const factSec = document.getElementById('section-v2-factcheck');
    const trpgSec = document.getElementById('section-v2-trpg');
    const tabletopSec = document.getElementById('section-v2-tabletop');
    const qzoneSec = document.getElementById('section-v2-qzone');
    const idiomSec = document.getElementById('section-v2-idiom');
    if (addonsNav) addonsNav.hidden = true;
    if (factSec) factSec.hidden = true;
    if (trpgSec) trpgSec.hidden = true;
    if (tabletopSec) tabletopSec.hidden = true;
    if (qzoneSec) qzoneSec.hidden = true;
    if (idiomSec) idiomSec.hidden = true;
  }
  if (page === 'persona' && typeof setPersonaMainTab === 'function') {
    const targetPersonaPanel = target ? document.getElementById(target)?.dataset?.personaPanel : '';
    setPersonaMainTab(targetPersonaPanel || (typeof currentPersonaTab === 'string' ? currentPersonaTab : 'role'), { animate: false });
  }
  if (target && typeof window.revealSectionInSubTabs === 'function') {
    window.revealSectionInSubTabs(page, target);
  } else if (typeof window.syncActivePageSubTabs === 'function') {
    window.syncActivePageSubTabs(page);
  }
  if (target && (page === 'sessions' || page === 'access' || page === 'operations' || page === 'onboarding')) {
    const jumpId = page === 'sessions' ? 'sessionsJumpNav' : (page === 'access' ? 'accessJumpNav' : (page === 'operations' ? 'opsJumpNav' : 'obJumpNav'));
    const jumpNavEl = document.getElementById(jumpId);
    if (jumpNavEl) {
      jumpNavEl.querySelectorAll('[data-jump-target]').forEach((b) => {
        const on = b.dataset.jumpTarget === target;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
    }
  }
  syncLiquidBottomDock(page);
  let activePrimaryNavBtn = null;
  const primaryNavRoot = document.getElementById('mainNav');
  (primaryNavRoot && typeof primaryNavRoot.querySelectorAll === 'function' ? primaryNavRoot.querySelectorAll('[data-view]') : []).forEach(button => {
    const selected = button.dataset.view === page;
    button.classList.toggle('active', selected);
    if (selected) {
      button.setAttribute('aria-current', 'page');
      activePrimaryNavBtn = button;
    } else {
      button.removeAttribute('aria-current');
    }
  });
  if (activePrimaryNavBtn && typeof window !== 'undefined' && Number(window.innerWidth) > 0 && window.innerWidth <= 860) {
    const navEl = document.getElementById('mainNav');
    if (navEl && (Number(navEl.scrollWidth) || 0) > (Number(navEl.clientWidth) || 0) + 4) {
      const targetLeft = Math.max(
        0,
        Math.round((Number(activePrimaryNavBtn.offsetLeft) || 0) + (Number(activePrimaryNavBtn.offsetWidth) || 0) * 0.5 - (Number(navEl.clientWidth) || 0) * 0.5)
      );
      const reduced = Boolean((__reducedMotionQuery && __reducedMotionQuery.matches) || document.documentElement?.classList?.contains('spring-reduced-motion'));
      if (typeof navEl.scrollTo === 'function' && window.__allViewsBootstrapped && !reduced) {
        navEl.scrollTo({ left: targetLeft, behavior: 'smooth' });
      } else {
        navEl.scrollLeft = targetLeft;
      }
      if (window.__lgHorizontalScrollMask?.syncElement) {
        window.__lgHorizontalScrollMask.syncElement(navEl);
      }
    }
  }
  if (typeof window.onConsolePageChangedForSidebar === 'function') {
    window.onConsolePageChangedForSidebar(page);
  }
  const bc = document.getElementById('breadcrumbPage');
  const pageTitleText = isExtPage
    ? (activeExt?.capsuleLabel || activeExt?.name || activeExtId || '扩展插件')
    : consolePages[page][0];
  const pageDescText = isExtPage
    ? (activeExt?.description || `扩展插件 ${activeExtId}`)
    : consolePages[page][2];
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

  // 单帧合并全页所有液态滑块校准回调，杜绝分散多组 rAF 反复读写布局
  if (pageLifecycle.sliderFrame && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(pageLifecycle.sliderFrame);
    pageLifecycle.sliderFrame = 0;
  }
  pageLifecycle.sliderFrame = requestAnimationFrame(() => {
    pageLifecycle.sliderFrame = 0;
    if (currentConsolePage !== page) return;
    document.querySelector(`.page-jump-nav[data-page="${page}"]`)?.__lgSeg?.sync?.({ immediate: true });
    document.querySelectorAll(`[data-page="${page}"].has-lg-thumb, [data-page="${page}"] .has-lg-thumb, [data-page="${page}"] .v2-main-tabs, [data-page="${page}"] .sess-filter-tabs, #lgBottomDockHost .lg-bottom-dock:not([hidden])`).forEach((bar) => {
      bar?.__lgSeg?.sync?.({ immediate: true });
    });
    if (page === 'overview' && typeof syncLiquidEffortThumb === 'function') syncLiquidEffortThumb({ immediate: true });
    if (page === 'slang' && typeof syncSlangTabIndicator === 'function') syncSlangTabIndicator();
    if (page === 'sessions' && typeof syncSessTabIndicators === 'function') syncSessTabIndicators({ immediate: true });
  });

  if (page === 'overview') tickBridgeUptimeDisplay();
  if (page !== 'bilibili' && typeof stopBiliQrPollLoop === 'function') stopBiliQrPollLoop();

  const runPageHydration = () => {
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
  };

  if (page === 'market' && typeof renderMarketPage === 'function') {
    renderMarketPage();
  }

  // 用户主动交互切页期间：
  // 1) 将后台 API 拉取推迟至 340ms（等主卡片弹簧与侧栏水滴完全落稳后再静默执行，彻底消除 155ms 撞在动画半山腰的二次掉帧）；
  // 2) 20 秒热缓存：刚访问过的页面来回切换时 0 请求、0 列表重建，秒切满帧；首屏引导与无哈希程序跳转则同步直发。
  pageLifecycle.hydrate(page, isInteractiveSwitch && (updateHash || focus),
    deferWechatBoot && !pageLifecycle.booted.has(page), runPageHydration);

  // 实时围观仅在 live 页且前台可见时建立 SSE 流，切离页面立即释放连接，杜绝占满 Chromium 同源 6 连接上限。
  if (page === 'live' && !document.hidden && typeof ensureLiveStream === 'function') {
    ensureLiveStream();
    if (typeof scheduleLiveAutoScroll === 'function') scheduleLiveAutoScroll();
  } else if (page !== 'live' && typeof teardownLiveStream === 'function') {
    teardownLiveStream();
  }
  if (focus) {
    document.getElementById('mainContent').focus({ preventScroll: true });
    document.getElementById(target || 'mainContent')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}
const __origSetConsolePage = setConsolePage;
setConsolePage = function wrappedSetConsolePage(page, opts) {
  const res = __origSetConsolePage(page, opts);
  try { window.HakimiPollScheduler?.notifyPageChange?.(currentConsolePage); } catch {}
  return res;
};
window.setConsolePage = setConsolePage;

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

  const st = {
    x: 0, y: 0, y2: 0, w: 0, h: 0,
    tx: 0, ty: 0, ty2: 0, tw: 0, th: 0,
    vx: 0, vy: 0, vy2: 0, vw: 0,
    liftP: 0, vLift: 0,
    ready: false,
    raf: 0,
    lastTs: 0,
    pressing: false,
    dragging: false,
    fromDrag: false,
    travelDir: 1,
  };

  function getActiveBtn() {
    return nav.querySelector?.('.nav-item.active') || null;
  }

  function getNavTrackItems() {
    return Array.from(nav.querySelectorAll?.('.nav-item, .nav-label') || []).filter(
      (el) => el && !el.hidden && el.style?.display !== 'none' && Number(el.offsetHeight) > 0
        && !(el.classList?.contains?.('nav-item') && el.closest?.('.nav-module-group.is-collapsed'))
    );
  }

  let cachedNavBtns = null;
  let lastNavW = -1;
  let lastNavH = -1;
  let lastNavLive = false;
  let lastNavDrag = false;
  const lastNavVars = Object.create(null);
  const setNavVar = (prop, val) => {
    if (lastNavVars[prop] === val) return;
    lastNavVars[prop] = val;
    thumb.style.setProperty?.(prop, val);
  };
  const qNavVal = (v, steps = 40) => (v <= 0.004 ? '0' : (v >= 0.992 ? '1' : (Math.round(v * steps) / steps).toFixed(3)));

  function refreshCachedNavBtns() {
    cachedNavBtns = Array.from(nav.querySelectorAll?.('.nav-item') || [])
      .filter((b) => b && !b.hidden && b.style?.display !== 'none' && Number(b.offsetHeight) > 0)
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
    for (const item of (cachedNavBtns || [])) {
      const ov = Math.max(0, Math.min(curBottom, item.bottom) - Math.max(curTop, item.top));
      const ratio = item.h > 0 ? Math.min(1, ov / item.h) : 0;
      const q = ratio <= 0.02 ? '0' : (ratio >= 0.98 ? '1' : (Math.round(ratio * 20) / 20).toFixed(2));
      if (item.el._lgLastCov !== q) {
        item.el._lgLastCov = q;
        item.el.style.setProperty('--lg-nav-cov', q);
      }
    }
  }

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
    const flight = Math.max(st.pressing || st.dragging ? 0.88 : 0, Math.min(1, Math.max(speedNorm, stretchNorm * 0.9, dist > 2 ? Math.min(0.85, dist / 42) : 0, liftClamped * 0.85)));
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
    const chromaRaw = Math.min(1, Math.max(
      leadSpeed / 260,
      stretchNorm * 1.15,
      dist > 4 ? Math.min(0.95, dist / 28) : 0,
      st.pressing || st.dragging ? 0.92 : 0,
    ));
    setNavVar('--nav-flight', qNavVal(flight, 36));
    setNavVar('--nav-chroma', qNavVal(chromaRaw, 32));
    setNavVar('--nav-lift', qNavVal(liftClamped, 36));
    if (leadSpeed > 8) setNavVar('--nav-dir', (st.vy + st.vy2) >= 0 ? '1' : '-1');

    if (isLive) {
      syncNavOverlapVars(curTop, curTop + curH);
    } else if (lastNavLive) {
      clearNavOverlapVars();
      cachedNavBtns = null;
    }
    if (lastNavLive !== isLive) {
      lastNavLive = isLive;
      nav.classList?.toggle?.('is-nav-live', isLive);
    }
    const dragNow = Boolean(st.dragging);
    if (lastNavDrag !== dragNow) {
      lastNavDrag = dragNow;
      nav.classList?.toggle?.('is-nav-dragging', dragNow);
    }
    if (typeof window.__lgSyncDropletLens === 'function') {
      const lensOn = Boolean(isLive && liveTextLens);
      window.__lgSyncDropletLens(nav, {
        active: lensOn,
        items: lensOn ? getNavTrackItems() : null,
        x: curX,
        y: curTop,
        w: curW,
        h: curH,
        sx: bubbleScale,
        sy: bubbleScale,
        skewDeg: 0,
        radiusPx: 11,
      });
    }
  }

  function stepSpring(ts) {
    st.raf = 0;
    const dt = st.lastTs ? Math.min(0.032, Math.max(0.004, (ts - st.lastTs) / 1000)) : 0.016;
    st.lastTs = ts;
    const sub = dt * 0.25;
    const noMag = Boolean(document.documentElement?.dataset?.noMagnetic === '1');
    // 按触发方式选阻尼：点击 ζ=1.0（零回弹），拖拽松手 ζ=0.80（动量回弹），跟手 1:1 紧随
    const kLead = st.dragging ? 920 : (st.fromDrag ? 520 : 560);
    const cLead = st.dragging ? 60.66 : (st.fromDrag ? 36.49 : 47.33);
    const kTrail = st.dragging ? 920 : (noMag ? kLead : (st.fromDrag ? 300 : 260));
    const cTrail = st.dragging ? 60.66 : (noMag ? cLead : (st.fromDrag ? 27.71 : 32.25));
    const movingDown = st.travelDir >= 0;
    const kTop = movingDown ? kTrail : kLead;
    const cTop = movingDown ? cTrail : cLead;
    const kBot = movingDown ? kLead : kTrail;
    const cBot = movingDown ? cLead : cTrail;
    const kBox = 520;
    const cBox = 45.6;

    const dist = Math.max(Math.abs(st.ty - st.y), Math.abs(st.ty2 - st.y2));
    const tLift = (st.pressing || st.dragging) ? 1 : (dist > 3 ? Math.min(0.85, dist / 46) : 0);
    for (let s = 0; s < 4; s += 1) {
      st.vy += ((st.ty - st.y) * kTop - st.vy * cTop) * sub;
      st.y += st.vy * sub;
      st.vy2 += ((st.ty2 - st.y2) * kBot - st.vy2 * cBot) * sub;
      st.y2 += st.vy2 * sub;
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
      st.x = st.tx; st.y = st.ty; st.y2 = st.ty2; st.w = st.tw; st.h = st.th;
      st.vx = 0; st.vy = 0; st.vy2 = 0; st.vw = 0;
      st.liftP = 0; st.vLift = 0;
      st.fromDrag = false;
      st.lastTs = 0;
      renderThumb();
      return;
    }
    renderThumb();
    if (typeof requestAnimationFrame === 'function') st.raf = requestAnimationFrame(stepSpring);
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

  function sync({ immediate = false, fromDrag = false } = {}) {
    const rawBtn = getActiveBtn();
    const collapsedGroup = rawBtn?.closest?.('.nav-module-group.is-collapsed');
    const collapsedLabel = collapsedGroup && collapsedGroup.querySelector?.(':scope > .nav-label');
    const btn = collapsedLabel || rawBtn;
    const isHidden = !btn
      || Boolean(btn.hidden)
      || Boolean(btn.closest?.('[hidden]'))
      || btn.offsetWidth <= 0
      || btn.offsetHeight <= 0;
    if (isHidden) {
      if (st.raf && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(st.raf); st.raf = 0; }
      st.lastTs = 0;
      clearNavOverlapVars();
      cachedNavBtns = null;
      if (thumb.style.opacity !== '0') thumb.style.opacity = '0';
      st.hiddenWhileInactive = true;
      if (lastNavLive) {
        lastNavLive = false;
        nav.classList?.toggle?.('is-nav-live', false);
      }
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
      const targetW = Math.max(btn.offsetWidth + 16, refItem?.offsetWidth || (nav.clientWidth - 4));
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
      st.x = st.tx; st.y = st.ty; st.y2 = st.ty2; st.w = st.tw; st.h = st.th;
      st.vx = 0; st.vy = 0; st.vy2 = 0; st.vw = 0;
      st.liftP = 0; st.vLift = 0;
      st.pressing = false; st.dragging = false;
      st.fromDrag = false;
      st.ready = true;
      if (st.raf && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(st.raf); st.raf = 0; }
      st.lastTs = 0;
      clearNavOverlapVars();
      cachedNavBtns = null;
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
  window.syncPrimaryNavThumb = sync;
  nav.__lgNav = { sync, _state: st, getNavOffset };

  // 支持按住当前激活导航项上下拖拽轻拂快速掠过选页（按压瞬间化为 Apple 零底影清透水晶透镜，曲边掠过标题实时折射色散）
  let dragPtrId = null;
  let startY = 0;
  let baseThumbY = 0;
  let lastMoveY = 0;
  let lastMoveT = 0;
  let dragVy = 0;
  let dragNavSnapshot = null;
  const abortThumbDragForReorder = () => {
    dragNavSnapshot = null;
    dragPtrId = null;
    window.__lgNavDragging = false;
    st.pressing = false;
    st.dragging = false;
    nav.classList?.remove?.('is-nav-pressing', 'is-nav-dragging');
    sync({ immediate: true });
  };
  nav.addEventListener?.('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    if (ev.target?.closest?.('.nav-drag-handle') || document.documentElement?.dataset?.sidebarDragging === '1') return;
    const btn = ev.target?.closest?.('.nav-item.active');
    if (!btn || window.innerWidth <= 860) return;
    dragPtrId = ev.pointerId;
    startY = ev.clientY;
    baseThumbY = st.y;
    lastMoveY = ev.clientY;
    lastMoveT = Date.now();
    dragVy = 0;
    const visItems = Array.from(nav.querySelectorAll('.nav-item')).filter((b) => !b.hidden && b.offsetHeight > 0 && b.style.display !== 'none');
    const measuredBoxes = visItems.map((b) => {
      const p = getNavOffset(b);
      return { el: b, top: p.y, cy: p.y + b.offsetHeight * 0.5 };
    });
    dragNavSnapshot = measuredBoxes.length ? {
      minY: measuredBoxes[0].top,
      maxY: measuredBoxes[measuredBoxes.length - 1].top,
      boxes: measuredBoxes,
    } : null;
    window.__lgNavDragging = true;
    st.pressing = true;
    st.dragging = false;
    nav.classList?.add?.('is-nav-pressing');
    if (!st.raf && typeof requestAnimationFrame === 'function') {
      st.lastTs = 0;
      st.raf = requestAnimationFrame(stepSpring);
    }
  });
  window.addEventListener?.('pointermove', (ev) => {
    if (dragPtrId == null || (ev.pointerId != null && ev.pointerId !== dragPtrId)) return;
    if (document.documentElement?.dataset?.sidebarDragging === '1') {
      abortThumbDragForReorder();
      return;
    }
    const dy = ev.clientY - startY;
    if (!st.dragging && Math.abs(dy) < 5) return;
    st.dragging = true;
    const now = Date.now();
    const dt = Math.max(4, now - lastMoveT) / 1000;
    const instVy = (ev.clientY - lastMoveY) / dt;
    dragVy = dragVy * 0.35 + instVy * 0.65;
    lastMoveY = ev.clientY;
    lastMoveT = now;
    if (!dragNavSnapshot) return;
    const { minY, maxY } = dragNavSnapshot;
    let targetY = baseThumbY + dy;
    if (targetY < minY) targetY = minY - (1 - Math.exp(-(minY - targetY) / 28)) * 7;
    else if (targetY > maxY) targetY = maxY + (1 - Math.exp(-(targetY - maxY) / 28)) * 7;
    st.ty = targetY;
    st.ty2 = targetY + st.th;
    if (!st.raf && typeof requestAnimationFrame === 'function') st.raf = requestAnimationFrame(stepSpring);
  });
  const finishDrag = (ev) => {
    if (dragPtrId == null || (ev?.pointerId != null && ev.pointerId !== dragPtrId)) return;
    if (document.documentElement?.dataset?.sidebarDragging === '1') {
      abortThumbDragForReorder();
      return;
    }
    const wasDragging = st.dragging;
    const snap = dragNavSnapshot;
    dragNavSnapshot = null;
    dragPtrId = null;
    window.__lgNavDragging = false;
    st.pressing = false;
    st.dragging = false;
    nav.classList?.remove?.('is-nav-pressing', 'is-nav-dragging');
    if (!wasDragging) {
      if (!st.raf && typeof requestAnimationFrame === 'function') {
        st.lastTs = 0;
        st.raf = requestAnimationFrame(stepSpring);
      }
      return;
    }
    const items = snap ? snap.boxes.map((x) => x.el) : Array.from(nav.querySelectorAll('.nav-item')).filter((b) => !b.hidden && b.offsetHeight > 0 && b.style.display !== 'none');
    if (!items.length) { sync({ fromDrag: true }); return; }
    const projectedCenterY = st.y + st.h * 0.5 + Math.max(-180, Math.min(180, dragVy * 0.085));
    let best = items[0];
    let bestDist = Infinity;
    for (const b of items) {
      const p = getNavOffset(b);
      const cY = p.y + b.offsetHeight * 0.5;
      const d = Math.abs(cY - projectedCenterY);
      if (d < bestDist) { bestDist = d; best = b; }
    }
    const handoffVy = Math.max(-960, Math.min(960, dragVy * 0.55));
    st.vy += handoffVy;
    st.vy2 += handoffVy;
    if (best?.dataset?.view) {
      nav.__suppressNextClick = true;
      setTimeout(() => { nav.__suppressNextClick = false; }, 60);
      setConsolePage(best.dataset.view, { focus: false });
      sync({ fromDrag: true });
    } else {
      sync({ fromDrag: true });
    }
  };
  window.addEventListener?.('pointerup', finishDrag);
  window.addEventListener?.('pointercancel', finishDrag);
  // A page switch can change the scrollbar and sidebar width in the first frame.
  // Re-measure the target without cancelling an in-flight spring.
  const syncNavLayout = () => sync({ immediate: !st.raf });
  window.addEventListener?.('resize', syncNavLayout);
  if (typeof ResizeObserver === 'function') {
    try { new ResizeObserver(syncNavLayout).observe(nav); } catch {}
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncNavLayout);
})();

document.querySelectorAll('[data-view]').forEach(button => {
  button.__catViewBound = true;
  button.addEventListener('click', (ev) => {
    const nav = document.getElementById('mainNav');
    if (nav?.__suppressNextClick && button.closest?.('#mainNav')) {
      ev.preventDefault?.();
      return;
    }
    setConsolePage(button.dataset.view, { focus: true, target: button.dataset.target });
  });
});
function decodeConsoleHashRoute(rawHash) {
  const trimmed = String(rawHash || '').replace(/^#/, '').trim();
  if (!trimmed) return '';
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

window.addEventListener('hashchange', () => {
  const raw = decodeConsoleHashRoute(location.hash);
  if (!raw) {
    setConsolePage('overview', { updateHash: false });
    return;
  }
  if (raw.startsWith('ext:')) {
    const extId = raw.slice(4).trim();
    const isInstalled = Boolean(extId && window.__installedExtensionsMap instanceof Map && window.__installedExtensionsMap.has(extId));
    setConsolePage(isInstalled ? `ext:${extId}` : 'market', { updateHash: false });
    return;
  }
  const extAliases = window.__extCapsuleAliases;
  if (extAliases && Object.hasOwn(extAliases, raw)) {
    setConsolePage(raw, { updateHash: false });
    return;
  }
  if (Object.hasOwn(consolePages, raw) || Object.hasOwn(consolePageAliases, raw)) {
    setConsolePage(raw, { updateHash: false });
  }
});
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  document.getElementById('mainContent').focus();
  document.getElementById('mainContent').scrollIntoView({ block: 'start', behavior: 'instant' });
});
function setSidebarMonitorRow(rowId, dotId, nameId, valId, name, state, valText) {
  const row = document.getElementById(rowId);
  const dot = document.getElementById(dotId);
  const nameEl = document.getElementById(nameId);
  const valEl = document.getElementById(valId);
  if (nameEl && name != null) nameEl.textContent = String(name);
  if (valEl && valText != null) valEl.textContent = String(valText);
  if (dot) {
    dot.className = 'sm-ico' + (state ? ' ' + state : '');
  }
  if (row) {
    row.classList.toggle('is-err', state === 'err');
    row.classList.toggle('is-warn', state === 'warn');
  }
}

let bridgeUptimeBaseSec = null;
let bridgeUptimeSyncedAtMs = 0;
let bridgeUptimeTicker = null;

function getLiveBridgeUptimeSec() {
  if (bridgeUptimeBaseSec === null) return null;
  return bridgeUptimeBaseSec + Math.max(0, Math.floor((Date.now() - bridgeUptimeSyncedAtMs) / 1000));
}

function tickBridgeUptimeDisplay() {
  if (document.hidden) return;
  const sec = getLiveBridgeUptimeSec();
  if (sec === null) return;
  const formatted = formatObsUptime(sec);
  const smVal = document.getElementById('smValBridge');
  if (smVal && smVal.textContent !== formatted) smVal.textContent = formatted;
  const obsUp = document.getElementById('obsUptimeText');
  if (obsUp && currentConsolePage === 'overview') {
    if (obsUp.textContent !== formatted) obsUp.textContent = formatted;
  }
}

function syncBridgeUptimeClock(uptimeSec) {
  if (uptimeSec == null || !Number.isFinite(Number(uptimeSec))) {
    bridgeUptimeBaseSec = null;
    if (bridgeUptimeTicker) {
      clearInterval(bridgeUptimeTicker);
      bridgeUptimeTicker = null;
    }
    return;
  }
  bridgeUptimeBaseSec = Math.max(0, Math.floor(Number(uptimeSec)));
  bridgeUptimeSyncedAtMs = Date.now();
  if (!document.hidden && !bridgeUptimeTicker) {
    bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (bridgeUptimeTicker) {
      clearInterval(bridgeUptimeTicker);
      bridgeUptimeTicker = null;
    }
  } else if (bridgeUptimeBaseSec !== null) {
    tickBridgeUptimeDisplay();
    if (!bridgeUptimeTicker) {
      bridgeUptimeTicker = setInterval(tickBridgeUptimeDisplay, 1000);
    }
  }
});

function setSidebarMonitorPill(state, text) {
  const pill = document.getElementById('smPill');
  const titleEl = document.getElementById('smTitle');
  if (pill) pill.className = 'sm-pill' + (state ? ' ' + state : '');
  if (titleEl) titleEl.textContent = text;
}

function renderSidebarServiceMonitor(status) {
  const leadDot = document.getElementById('smLeadDot');
  const titleEl = document.getElementById('smTitle');
  if (!leadDot || !titleEl) return;

  if (!status || typeof status !== 'object') {
    syncBridgeUptimeClock(null);
    setSidebarMonitorPill('err', '离线');
    setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', 'OneBot', 'err', '未知');
    setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', 'AGY 引擎', 'err', '离线');
    setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'err', '已断开');
    return;
  }

  // 1. OneBot 客户端状态
  const ob = status.onebot || {};
  const obName = ob.implementation?.app_name ? String(ob.implementation.app_name) : 'OneBot';
  const obState = (ob.connected && !ob.degraded) ? 'ok' : (ob.connected && ob.degraded ? 'warn' : 'err');
  const obVal = obState === 'ok' ? '在线' : (obState === 'warn' ? '告警' : '离线');
  setSidebarMonitorRow('smRowOnebot', 'smDotOnebot', 'smNameOnebot', 'smValOnebot', obName, obState, obVal);

  // 2. 推理引擎状态
  const isAgy = (status.backend || currentBackend) === 'agy-cli';
  const agy = status.agy || {};
  const agyMode = String(agy.backend || '').trim();
  const isOpenAi = isAgy && agyMode === 'openai-compat';
  const isGeminiApi = isAgy && agyMode === 'gemini-api';
  const quotaFallback = Boolean(isAgy && agy.quotaFallbackActive);
  const isDirectOpenAi = isOpenAi && !quotaFallback;
  const isDirectGeminiApi = isGeminiApi && !quotaFallback;
  const isThresholdFb = quotaFallback && String(agy.quotaFallbackReason || '') === 'threshold';
  const fbPctSuffix = agy.quotaPercent !== null && agy.quotaPercent !== undefined && Number.isFinite(Number(agy.quotaPercent))
    ? ` (${Number(agy.quotaPercent)}%)`
    : '';
  const useClientLs = isAgy && !quotaFallback && agyMode === 'client-ls';
  const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
  const engineReady = isAgy
    ? (agy.engineReady !== undefined
      ? Boolean(agy.engineReady)
      : (isOpenAi
        ? Boolean(agy.externalApi?.openaiReady ?? agy.externalApi?.hasOpenaiApiKey)
        : (isGeminiApi
          ? Boolean(agy.externalApi?.geminiReady ?? agy.externalApi?.hasGeminiApiKey)
          : (useClientLs ? Boolean(agy.clientLsConnected) : (agy.binaryExists !== undefined ? Boolean(agy.binaryExists) : ready)))))
    : ready;
  const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : 0;
  const engName = isAgy
    ? (isDirectOpenAi
      ? 'OpenAI API'
      : (isDirectGeminiApi
        ? 'Gemini API'
        : (quotaFallback
          ? (agy.quotaFallbackBackend === 'gemini-api' ? 'Gemini API' : 'OpenAI API')
          : (useClientLs ? 'AGY 内置' : 'AGY CLI'))))
    : '推理引擎';
  const engState = engineReady ? 'ok' : 'err';
  const engVal = engineReady
    ? (activeTurns > 0
      ? `${quotaFallback ? (isThresholdFb ? '接管中' : '兜底中') : '思考中'} (${activeTurns})`
      : (quotaFallback ? (isThresholdFb ? `阈值接管${fbPctSuffix}` : '429 兜底中') : '运行中'))
    : '未就绪';
  setSidebarMonitorRow('smRowEngine', 'smDotEngine', 'smNameEngine', 'smValEngine', engName, engState, engVal);

  // 3. Bridge 桥接运行状态与运行时长
  const uptimeSec = status.observability?.uptimeSec;
  syncBridgeUptimeClock(uptimeSec);
  const liveSec = getLiveBridgeUptimeSec();
  const bridgeVal = liveSec != null ? formatObsUptime(liveSec) : '运行中';
  setSidebarMonitorRow('smRowBridge', 'smDotBridge', 'smNameBridge', 'smValBridge', 'Bridge', 'ok', bridgeVal);

  // 顶部总览结论
  const states = [obState, engState, 'ok'];
  if (states.includes('err')) {
    setSidebarMonitorPill('err', '异常');
  } else if (states.includes('warn')) {
    setSidebarMonitorPill('warn', '告警');
  } else {
    setSidebarMonitorPill('ok', '正常');
  }
}

document.getElementById('sidebarServiceMonitor')?.addEventListener('click', () => {
  if (typeof setConsolePage === 'function') setConsolePage('overview');
});

let lastOverviewCostFetchAt = 0;

async function refreshOverviewCostMetric({ force = false } = {}) {
  const costEl = document.getElementById('metricOverviewCost');
  const hintEl = document.getElementById('metricOverviewCostHint');
  if (!costEl || !hintEl) return;
  const now = Date.now();
  if (!force && lastOverviewCostFetchAt > 0 && now - lastOverviewCostFetchAt < 10_000) return;
  lastOverviewCostFetchAt = now;
  try {
    const [sumSettled, seriesSettled] = await Promise.allSettled([
      api('/api/tokens/summary?limit=1'),
      api('/api/tokens/series?hours=24&buckets=48'),
    ]);
    if (sumSettled.status !== 'fulfilled' || !sumSettled.value) {
      throw new Error('summary failed');
    }
    const r = sumSettled.value;
    const t = r?.totals || {};
    const sym = r?.symbol || '$';
    const totalCostText = typeof usageMoney === 'function'
      ? usageMoney(t.cost, sym)
      : `${sym}${Number(t.cost || 0).toFixed(2)}`;

    const seriesRes = seriesSettled.status === 'fulfilled' ? seriesSettled.value : null;
    let todayCost = null;
    if (seriesRes && Array.isArray(seriesRes.buckets)) {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayMs = startOfDay.getTime();
      let sum = 0;
      for (const b of seriesRes.buckets) {
        const bt = Number(b?.t);
        if (Number.isFinite(bt) && bt >= todayMs) {
          sum += Number(b?.cost) || 0;
        }
      }
      todayCost = sum;
    }
    const todaySym = seriesRes?.symbol || sym;
    const todayCostText = todayCost !== null
      ? (typeof usageMoney === 'function' ? usageMoney(todayCost, todaySym) : `${todaySym}${Number(todayCost).toFixed(2)}`)
      : totalCostText;

    costEl.textContent = todayCostText;
    hintEl.textContent = `累计花费 ${totalCostText} ↗`;
  } catch {
    if (costEl.textContent === '—') hintEl.textContent = '查看用量详情 ↗';
  }
}

function updateOverview(status, modeLabel) {
  lastKnownStatus = status;
  const pv = status?.pluginVersion && typeof status.pluginVersion === 'object' ? status.pluginVersion : null;
  const dispVer = String(pv?.displayVersion || status?.version || pv?.version || '').trim();
  if (dispVer) {
    const isBetaLoc = pv?.channel === 'beta' || /-(?:beta|alpha|rc|preview)\b/i.test(String(pv?.version || dispVer));
    const verTxt = isBetaLoc && !dispVer.toLowerCase().includes('beta') ? `v${dispVer}·β` : `v${dispVer}`;
    const brandBadge = document.getElementById('brandVerBadge');
    if (brandBadge) brandBadge.textContent = verTxt;
    const footerBadge = document.getElementById('footerVerBadge');
    if (footerBadge) footerBadge.textContent = verTxt;
    const updLabel = document.getElementById('updateBtnLabel');
    const openUpdBtn = document.getElementById('openUpdaterBtn');
    if (updLabel && !openUpdBtn?.classList.contains('has-update')) {
      updLabel.textContent = verTxt;
    }
  }
  if (status.backend) currentBackend = String(status.backend);
  const isAgy = currentBackend === 'agy-cli';
  applyBackendBranding(status);
  const connection = document.getElementById('statusText');
  const ready = status.dshReady !== undefined ? Boolean(status.dshReady) : Boolean(status.dshConnected);
  if (isAgy) {
    const agy = status.agy || {};
    const agyMode = String(agy.backend || '').trim();
    const isOpenAi = agyMode === 'openai-compat';
    const isGeminiApi = agyMode === 'gemini-api';
    const quotaFallback = Boolean(agy.quotaFallbackActive);
    const isDirectOpenAi = isOpenAi && !quotaFallback;
    const isDirectGeminiApi = isGeminiApi && !quotaFallback;
    const isThresholdFb = quotaFallback && String(agy.quotaFallbackReason || '') === 'threshold';
    const useClientLs = !quotaFallback && agyMode === 'client-ls';
    const extCfg = agy.externalApi || {};
    const activeModelDisplay = isOpenAi
      ? (extCfg.openaiModel || agy.defaultModel || currentLiveModel || 'OpenAI API')
      : (isGeminiApi
        ? (extCfg.geminiModel || agy.defaultModel || currentLiveModel || 'Gemini API')
        : (agy.defaultModel || currentLiveModel || 'Antigravity'));
    const agyReady = agy.engineReady !== undefined
      ? Boolean(agy.engineReady)
      : (isOpenAi
        ? Boolean(extCfg.openaiReady ?? extCfg.hasOpenaiApiKey)
        : (isGeminiApi
          ? Boolean(extCfg.geminiReady ?? extCfg.hasGeminiApiKey)
          : (useClientLs ? Boolean(agy.clientLsConnected) : (agy.binaryExists !== undefined ? Boolean(agy.binaryExists) : ready))));
    const activeTurns = Number.isFinite(Number(agy.activeTurns)) ? Number(agy.activeTurns) : currentActiveTurns;
    updateLiveActiveBadge(activeTurns);
    const fallbackEffort = quotaFallback && isOpenAi ? externalEffortLabel(extCfg) : '';
    if (activeModelDisplay) updateLiveModelChip(activeModelDisplay, fallbackEffort || ((isOpenAi || isGeminiApi) ? 'none' : agy.defaultEffort));
    const activeEngineShort = isDirectOpenAi
      ? 'OpenAI API'
      : (isDirectGeminiApi
        ? 'Gemini API'
        : (quotaFallback
          ? `${isThresholdFb ? '阈值接管' : '429 兜底'} · ${activeModelDisplay}`
          : (useClientLs ? '客户端引擎' : 'AGY CLI')));
    const provEl = document.getElementById('dshProviderText');
    if (provEl) provEl.textContent = activeEngineShort;
    if (!agyReady) {
      connection.textContent = isOpenAi
        ? 'OpenAI API 未配置'
        : (isGeminiApi
          ? 'Gemini API 未配置'
          : (useClientLs ? '客户端引擎未连接' : 'AGY CLI 未就绪'));
      connection.className = 'status-badge offline';
    } else if (activeTurns > 0) {
      connection.textContent = `${activeEngineShort} 思考中 (${activeTurns})`;
      connection.className = 'status-badge online';
    } else {
      const pctText = (agy.quotaPercent !== null && agy.quotaPercent !== undefined && Number.isFinite(Number(agy.quotaPercent)) && Number(agy.quotaThresholdPercent) > 0)
        ? ` (剩余 ${Number(agy.quotaPercent)}% · 阈值 ${Number(agy.quotaThresholdPercent)}%)`
        : '';
      connection.textContent = isDirectOpenAi
        ? 'OpenAI 兼容 API 就绪'
        : (isDirectGeminiApi
          ? 'Gemini 官方 API 就绪'
          : (quotaFallback
            ? (isThresholdFb ? `阈值接管中 · ${activeModelDisplay}${pctText}` : `额度兜底中 · ${activeModelDisplay}`)
            : (useClientLs ? '客户端引擎就绪' : 'AGY CLI (Ultra) 就绪')));
      connection.className = 'status-badge online';
    }
    if (currentConsolePage === 'live' && !document.hidden && typeof ensureLiveStream === 'function') ensureLiveStream();
  } else {
    connection.textContent = ready ? '推理引擎已连接' : '推理引擎未连接';
    connection.className = 'status-badge ' + (ready ? 'online' : 'offline');
  }
  if (typeof syncLiveInjectWhitelist === 'function') {
    syncLiveInjectWhitelist(status.allowGroups || [], status.allowPrivate || []);
  }
  const obStatus = status.onebot || status.onebot;
  renderOnebotHealth(obStatus);
  renderObservabilityCard(status.observability);
  if (status.ffmpeg && typeof status.ffmpeg === 'object') {
    renderFfmpegCapabilityStatus(status.ffmpeg);
  }
  if (typeof renderBiliNavBadge === 'function') renderBiliNavBadge(status.bilibili);
  const wxWsEl = document.getElementById('wxDualWsUrl');
  if (wxWsEl && status.wechat?.wsUrl) {
    wxWsEl.textContent = String(status.wechat.wsUrl);
  }
  if (typeof evaluateObQuotaRisk === 'function') evaluateObQuotaRisk();
  const banner = document.getElementById('onboardingQuickBanner');
  if (banner) {
    const hasAllow = ((status.allowGroups || []).length > 0) || ((status.allowPrivate || []).length > 0) || Boolean(status.ownerQQ);
    const obConn = Boolean(obStatus && obStatus.connected);
    const needGuide = !(obConn && hasAllow);
    if (banner.dataset) banner.dataset.shouldShow = needGuide ? '1' : '0';
    banner.hidden = currentConsolePage !== 'overview' || !needGuide;
    const bannerBtn = document.getElementById('onboardingBannerBtn');
    if (!obConn) {
      document.getElementById('onboardingBannerTitle').textContent = '🔌 第一步：接入你的 OneBot v11 机器人（NapCat / LLOneBot / Lagrange）';
      document.getElementById('onboardingBannerDesc').textContent = status.reverseWsUrl
        ? `推荐直接在机器人客户端添加反向 WebSocket 地址：${status.reverseWsUrl}，或点击右侧按钮进入向导配置。`
        : '点击右侧按钮打开可视化接入向导，支持反向/正向 WebSocket 热切换与一键测试。';
      if (bannerBtn) {
        bannerBtn.dataset.view = 'onboarding';
        bannerBtn.textContent = '打开接入向导 →';
      }
    } else if (!hasAllow) {
      document.getElementById('onboardingBannerTitle').textContent = '✅ OneBot 机器人已连上！还差最后一步：勾选白名单群或管理员 QQ';
      document.getElementById('onboardingBannerDesc').textContent = '为安全起见默认不响应未授权群聊，点击右侧按钮直接勾选要让猫猫进驻的 QQ 群。';
      if (bannerBtn) {
        bannerBtn.dataset.view = 'sessions';
        bannerBtn.dataset.target = 'section-sessions';
        bannerBtn.textContent = '前往勾选白名单 →';
      }
    }
  }
  const ovRole = document.getElementById('metricOverviewRole');
  const ovRoleHint = document.getElementById('metricOverviewRoleHint');
  if (ovRole) ovRole.textContent = status.role || '默认人格';
  if (ovRoleHint) {
    const stateText = status.roleMode === 'silent' ? '已静默' : '发言中';
    ovRoleHint.textContent = `${stateText} · 切换角色 ↗`;
  }
  if (currentConsolePage === 'overview' || lastOverviewCostFetchAt === 0) {
    void refreshOverviewCostMetric();
  }
  if (currentConsolePage === 'overview' || __ovExtrasFetchAt === 0) {
    void refreshOverviewExtras(status);
  }
  document.getElementById('accessSummary').textContent = '管理员 ' + (status.ownerQQ || '未设置') + ' · ' + (status.allowGroups || []).length + ' 个白名单群 · ' + (status.allowPrivate || []).length + ' 位白名单好友';
  document.getElementById('lastUpdated').textContent = '状态同步于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
  document.getElementById('connectionAlert').hidden = true;
  const silent = status.roleMode === 'silent';
  const silentToggle = document.getElementById('silentToggle');
  if (silentToggle) silentToggle.checked = silent;
  const silentSeg = document.getElementById('ovSilentSeg');
  if (silentSeg) {
    const mode = silent ? 'silent' : 'active';
    silentSeg.querySelectorAll('[data-silent-mode]').forEach((btn) => {
      const on = btn.getAttribute('data-silent-mode') === mode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (typeof window.mountLiquidSegmented === 'function' && !silentSeg.__lgSeg) {
      window.mountLiquidSegmented(silentSeg, {
        itemSelector: '[data-silent-mode]',
        activeClass: 'is-active',
        onPick: (btn) => { if (btn && !btn.classList.contains('is-active')) btn.click(); },
      });
    }
    silentSeg.__lgSeg?.sync?.();
  }
  const silentStateText = document.getElementById('silentStateText');
  if (silentStateText) {
    silentStateText.textContent = silent ? '已静默' : '正常接话';
    silentStateText.classList.toggle('is-silent', silent);
  }
  renderSidebarServiceMonitor(status);
}
function setConnectionError(error) {
  document.getElementById('statusText').className = 'status-badge offline';
  // 上游健康与首屏静态占位文字同步降级，避免通道异常时界面仍停留在「读取中 / 检测中」
  const isMcpChannelErr = Boolean(window.__CAT_MCP_APP__ && (error?.isMcpChannelError || /内嵌|MCP|握手超时/i.test(String(error?.message || ''))));
  document.getElementById('metricOnebot').textContent = '未知';
  document.getElementById('metricOnebot').className = '';
  document.getElementById('metricOnebotHint').textContent = isMcpChannelErr ? '点击右上角 🌐 在浏览器打开控制台' : '当前状态可能已过期';
  const roleHint = document.getElementById('metricOverviewRoleHint');
  if (roleHint && /读取中/.test(roleHint.textContent || '')) roleHint.textContent = '等待连接恢复';
  const costHint = document.getElementById('metricOverviewCostHint');
  if (costHint && /读取中/.test(costHint.textContent || '')) costHint.textContent = '等待连接恢复';
  const ffmpegEl = document.getElementById('ovStatFfmpeg');
  if (ffmpegEl && /检测中/.test(ffmpegEl.textContent || '')) ffmpegEl.textContent = '未知';
  document.getElementById('onebotWarn').style.display = 'none';
  const alert = document.getElementById('connectionAlert');
  if (error?.message === '未授权') {
    alert.textContent = '访问令牌无效或已取消输入。请使用启动日志中的控制台链接重新打开。';
  } else if (isMcpChannelErr) {
    const port = Number(window.__CAT_SIDECAR__?.bridgePort) || 3120;
    alert.textContent = `客户端内嵌通道未响应，请点击右上角 🌐 在浏览器打开（http://127.0.0.1:${port}/），或关闭并重开左侧「AGY哈基米控制台」标签页。`;
  } else {
    alert.textContent = '无法连接桥接服务，当前显示的是上次同步结果。请检查桥接是否运行，或刷新页面重试。';
  }
  alert.hidden = false;
  renderSidebarServiceMonitor(null);
}
document.getElementById('refreshConsole').addEventListener('click', async function () {
  if (!(await uiConfirm('确定重启插件后台服务吗？\n白名单、角色卡与猫猫记忆均会完整保留。'))) return;
  this.disabled = true;
  if (typeof showConsoleToast === 'function') {
    showConsoleToast('🔄 正在重启插件后台…');
  }
  try {
    let prevBootId = '';
    try {
      const r = await api('/api/restart?recycle=1', 'POST', {});
      prevBootId = String(r?.previousBootId || '');
    } catch {}
    await new Promise((r) => setTimeout(r, 750));
    let restarted = false;
    for (let i = 0; i < 20; i += 1) {
      try {
        const [st, ver] = await Promise.all([
          api('/api/status'),
          prevBootId ? api('/api/system/version').catch(() => null) : Promise.resolve(null),
        ]);
        const rotated = !prevBootId || !ver?.bootId || (ver.bootId !== prevBootId && !ver.restarting);
        if (st?.ok !== false && rotated) {
          restarted = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 700));
    }
    if (restarted) {
      if (typeof window.triggerPageCardCascade === 'function') {
        window.triggerPageCardCascade(currentConsolePage);
      }
      const tasks = [refresh(), refreshSessions(), refreshV2Activity(), refreshDshModel(false), refreshOverviewCostMetric({ force: true })];
      if (currentConsolePage === 'persona') {
        tasks.push(refreshRoles({ force: true }));
        if (typeof refreshSharedMemory === 'function') tasks.push(refreshSharedMemory({ fillForm: false }));
      }
      if (currentConsolePage === 'memory' && typeof refreshSqliteMemoryOverview === 'function') {
        tasks.push(refreshSqliteMemoryOverview());
      }
      if (currentConsolePage === 'sessions') {
        if (typeof loadOnboardingConfig === 'function') tasks.push(loadOnboardingConfig());
        if (typeof fetchContactsQuietly === 'function') tasks.push(fetchContactsQuietly({ manual: false }));
      }
      if (currentConsolePage === 'bilibili' && typeof refreshBiliAdmin === 'function') tasks.push(refreshBiliAdmin({ verify: true, fillForm: false }));
      if (currentConsolePage === 'douyin' && typeof refreshDouyinAdmin === 'function') tasks.push(refreshDouyinAdmin({ fillForm: false }));
      if (currentConsolePage === 'live' && typeof refreshLiveStatus === 'function') tasks.push(refreshLiveStatus());
      if (typeof loadQzoneStatus === 'function') tasks.push(loadQzoneStatus({ fillForm: true }));
      await Promise.allSettled(tasks);
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('✅ 插件已重启完成');
      }
    } else if (typeof showConsoleToast === 'function') {
      showConsoleToast('⚠️ 重启指令已发送，后台仍在启动中，请稍候片刻');
    }
  } finally {
    this.disabled = false;
  }
});

// Attach real accessible names to the original form controls, including paired min/max inputs.
document.querySelectorAll('input,select,textarea').forEach(input => {
  if (input.labels?.length || input.hasAttribute('aria-label')) return;
  let label = input.previousElementSibling;
  while (label && label.tagName !== 'LABEL') label = label.previousElementSibling;
  if (label) {
    const siblings = [];
    let next = label.nextElementSibling;
    while (next && next.tagName !== 'LABEL') {
      if (next.matches('input,select,textarea')) siblings.push(next);
      next = next.nextElementSibling;
    }
    input.setAttribute('aria-label', label.textContent.trim() + (siblings.length > 1 ? (siblings.indexOf(input) === 0 ? '（下限）' : '（上限）') : ''));
  } else {
    const names = { consoleTokenInput: '新的控制台访问令牌', tsKind: '测试消息目标类型', slangLimitCand: '候选词显示数量', slangLimitConfirmed: '已确认词显示数量', slangLimitRejected: '已拒绝词显示数量', dshModelSelect: '模型选择', dshEffortSelect: '思考强度', liveSessionFilter: '实时围观会话筛选', liveInjectSelect: '插话目标会话选择', liveInjectKey: '插话目标会话 key', liveInjectText: '管理员插话指令' };
    input.setAttribute('aria-label', names[input.id] || input.placeholder || input.closest('section')?.querySelector('h2')?.textContent || '设置');
  }
});
const primaryActions = ['roleSet','roleCreate','v2ConfigSave','v2ConfigSaveTop','secSave','consoleTokenSave','tsSend','slangAdd','slangConfigSave','slangModalDirectConfirm','liveInjectSend'];
primaryActions.forEach(id => document.getElementById(id)?.classList.add('primary'));
document.querySelectorAll('.meta[id$="Msg"], .meta[id$="Msg2"]').forEach(el => el.setAttribute('role','status'));
document.getElementById('section-activity').querySelector('h2').dataset.note = '每 3 秒自动同步';

const CON_SEARCH_SYNONYMS = [
  ['表情', '贴图 sticker emoji 斗图'],
  ['颜文字', 'kaomoji 表情符号'],
  ['静默', '静音 闭嘴 暂停 勿扰 silent'],
  ['微信', 'wechat wx 并发通道'],
  ['b站', 'bilibili 哔哩哔哩 b站视频'],
  ['抖音', 'douyin 短视频 刷抖音'],
  ['网易云', 'ncm 音乐 听歌 歌单'],
  ['语音', 'tts asr sensevoice 声音 说话'],
  ['生图', '画图 codex imagegen 绘图 形象'],
  ['冒泡', '主动 插话 暖场 proactive'],
  ['黑话', 'slang 梗 词库'],
  ['白名单', '群聊 准入 好友 会话'],
  ['模型', '思考 effort gemini claude'],
  ['开发者', '调试 webhook 令牌 token 测试发送 dev'],
];
function buildSearchSynonyms(text) {
  const low = String(text || '').toLowerCase();
  if (!low) return '';
  const extra = [];
  for (const [k, syn] of CON_SEARCH_SYNONYMS) {
    if (low.includes(k)) extra.push(syn);
  }
  return extra.join(' ');
}
function isDevModeActive() {
  return document.documentElement?.dataset?.devMode === '1';
}
window.setConsoleDevMode = function setConsoleDevMode(enabled, opts = {}) {
  const on = Boolean(enabled);
  try { localStorage.setItem('hakimi_dev_mode', on ? '1' : '0'); } catch {}
  if (document.documentElement) document.documentElement.dataset.devMode = on ? '1' : '0';
  const toggleEl = document.getElementById('devModeToggle');
  if (toggleEl && toggleEl.checked !== on) {
    toggleEl.checked = on;
    toggleEl.setAttribute('aria-checked', String(on));
    window.__lgToggleEngine?.syncInput?.(toggleEl);
  }
  if (!on && typeof currentConsolePage === 'string') {
    if (currentConsolePage === 'social-v2' && typeof currentV2MainTab === 'string' && currentV2MainTab === 'advanced' && typeof setV2MainTab === 'function') {
      setV2MainTab('wake', { animate: false });
    }
    const jumpMap = {
      access: ['accessJumpNav', 'section-remote-task'],
      operations: ['opsJumpNav', 'section-doctor'],
      sessions: ['sessionsJumpNav', 'section-sessions'],
    };
    const jumpEntry = jumpMap[currentConsolePage];
    if (jumpEntry) {
      const jumpNav = document.getElementById(jumpEntry[0]);
      const activeBtn = jumpNav?.querySelector('.v2-main-tab.is-active');
      if (activeBtn && activeBtn.dataset?.devOnly === '1') {
        if (typeof window.revealSectionInSubTabs === 'function') window.revealSectionInSubTabs(currentConsolePage, jumpEntry[1]);
      }
      jumpNav?.__lgSeg?.sync?.({ immediate: true });
    }
  } else if (on && typeof currentConsolePage === 'string') {
    const jumpId = currentConsolePage === 'access' ? 'accessJumpNav' : (currentConsolePage === 'operations' ? 'opsJumpNav' : (currentConsolePage === 'sessions' ? 'sessionsJumpNav' : ''));
    if (jumpId) document.getElementById(jumpId)?.__lgSeg?.sync?.({ immediate: true });
  }
  if (typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2') {
    document.getElementById('v2MainTabs')?.__lgSeg?.sync?.({ immediate: true });
  }
  if (!opts.silent && typeof showConsoleToast === 'function') {
    showConsoleToast(on ? '🔧 已开启开发者模式（已显示底层调试与参数）' : '已关闭开发者模式');
  }
  return on;
};
(function initConsoleDevMode() {
  let saved = false;
  try { saved = localStorage.getItem('hakimi_dev_mode') === '1'; } catch {}
  if (document.documentElement) document.documentElement.dataset.devMode = saved ? '1' : '0';
  const toggleEl = document.getElementById('devModeToggle');
  if (toggleEl) {
    toggleEl.checked = saved;
    toggleEl.setAttribute('aria-checked', String(saved));
    toggleEl.addEventListener('change', function () {
      window.setConsoleDevMode(this.checked);
    });
  }
})();

// Keyboard support for the existing editor dialog without replacing its save flow.
let modalPreviousFocus;
const slangOverlay = document.getElementById('slangModalOverlay');
new MutationObserver(() => {
  if (slangOverlay.classList.contains('open')) {
    modalPreviousFocus = document.activeElement;
    document.getElementById('slangModalMeaning').focus();
  } else modalPreviousFocus?.focus();
}).observe(slangOverlay, { attributes:true, attributeFilter:['class'] });
slangOverlay.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeSlangModal(); }
  if (event.key === 'Tab') {
    const controls = [...slangOverlay.querySelectorAll('button,input,textarea,select')].filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
const tokenToggle = document.createElement('button');
tokenToggle.id = 'consoleTokenToggle'; tokenToggle.className = 'small'; tokenToggle.textContent = '显示令牌'; tokenToggle.type = 'button'; tokenToggle.setAttribute('aria-pressed','false');
tokenToggle.addEventListener('click', () => {
  const input = document.getElementById('consoleTokenInput');
  const visible = input.type === 'password';
  input.type = visible ? 'text' : 'password';
  tokenToggle.textContent = visible ? '隐藏令牌' : '显示令牌';
  tokenToggle.setAttribute('aria-pressed',String(visible));
});

document.addEventListener('click', async (event) => {
  const triggerBtn = event.target?.closest?.('[data-trigger-click]');
  if (triggerBtn) {
    const target = document.getElementById(triggerBtn.dataset.triggerClick || '');
    if (target) target.click();
    return;
  }
  const btn = event.target?.closest?.('button.console-log-copy[data-copy-pre]');
  if (!btn) return;
  const targetId = btn.dataset.copyPre || '';
  const pre = targetId ? document.getElementById(targetId) : null;
  const text = (pre?.textContent || '').trim();
  if (!text) return;
  let copied = false;
  if (typeof copyTextWithFallback === 'function') {
    copied = await copyTextWithFallback(text);
  } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {}
  }
  if (copied) {
    const prev = btn.textContent;
    btn.textContent = '已复制';
    if (typeof showConsoleToast === 'function') showConsoleToast('✅ 已复制日志内容');
    setTimeout(() => {
      if (btn.textContent === '已复制') btn.textContent = prev || '复制';
    }, 1500);
  } else if (typeof showConsoleToast === 'function') {
    showConsoleToast('⚠️ 复制失败，请手动选中复制');
  }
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

document.getElementById('consoleTokenInput').after(tokenToggle);

if (typeof window !== 'undefined' && window.HakimiViews && typeof window.HakimiViews.register === 'function') {
  window.HakimiViews.register('router', {
    loadedAt: Date.now(),
  }, { allowOverride: true });
}
